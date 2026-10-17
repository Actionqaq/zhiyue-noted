import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const noteLinks = await readFile(new URL('../www/note-links.js', import.meta.url), 'utf8');
const linksUrl = `data:text/javascript;base64,${Buffer.from(noteLinks).toString('base64')}`;
const source = (await readFile(new URL('../www/rich-body.js', import.meta.url), 'utf8')).replace('./note-links.js', linksUrl);
const { normalizeRichBody: normalize, richBodyToAnswer: answer, richBodyToText: text, legacyToDelta: legacy } =
  await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const imageId = 'body-0123456789abcdef0123456789abcdef.png';

test('legacy note links migrate to visible text and stable internal ids', () => {
  const value = '先看[集合](note:8)，再看[数组\\[下标\\]](note:2)。';
  const delta = legacy(value);
  assert.equal(answer(delta), value);
  assert.equal(text(delta), '先看集合，再看数组[下标]。');
  assert.deepEqual(delta.ops.filter(op => op.attributes?.noteLink).map(op => op.attributes.noteLink), [8, 2]);
});

test('legacy trailing blank lines survive the editor sentinel round trip', () => {
  for (const value of ['', 'a', 'a\n', 'a\n\n', 'a\n\n\n']) {
    assert.equal(answer(legacy(value)), value);
    assert.equal(text(legacy(value)), value);
  }
});

test('large legacy documents remain readable even when migration exceeds the rich operation limit', () => {
  const value = '[词](note:1) '.repeat(10001);
  const delta = legacy(value);
  assert.ok(delta);
  assert.ok(delta.ops.length > 20000);
  assert.equal(answer(delta), value);
  assert.equal(text(delta), '词 '.repeat(10001));
  assert.equal(normalize(delta), null);
});

test('formatting preserves visible text and paragraph boundaries', () => {
  const delta = { ops: [{ insert: '标题', attributes: { bold: true, color: '#AbC' } }, { insert: '\n', attributes: { header: 2 } }, { insert: '正文\n\n' }] };
  assert.equal(answer(delta), '标题\n正文\n');
  assert.equal(text(delta), '标题\n正文\n');
  assert.equal(normalize(delta).ops[0].attributes.color, '#aabbcc');
  assert.deepEqual(normalize(normalize(delta)), normalize(delta));
});

test('linked words spanning styles retain one compatibility link', () => {
  const delta = { ops: [{ insert: 'Array', attributes: { noteLink: 15, bold: true } }, { insert: 'List', attributes: { noteLink: 15, italic: true } }, { insert: '\n' }] };
  assert.equal(answer(delta), '[ArrayList](note:15)');
  assert.equal(text(delta), 'ArrayList');
});

test('literal link-like text remains literal in rich text search', () => {
  const delta = { ops: [{ insert: '[不要跳转](note:8)\n' }] };
  assert.equal(text(delta), '[不要跳转](note:8)');
  assert.equal(normalize(delta).ops.some(op => op.attributes?.noteLink), false);
});

test('local images survive formatting and have a useful plain text placeholder', () => {
  const delta = { ops: [{ insert: '图片前\n' }, { insert: { image: imageId }, attributes: { width: '75%', height: '200', bold: true } }, { insert: '\n', attributes: { align: 'center' } }, { insert: '图片后\n' }] };
  assert.equal(answer(delta), '图片前\n[图片]\n图片后');
  assert.deepEqual(normalize(delta).ops[1], { insert: { image: imageId }, attributes: { width: '75%' } });
  assert.equal(text(delta), '图片前\n[图片]\n图片后');
});

test('normalization never accepts arbitrary image sources, scripts, or patch operations', () => {
  for (const image of ['https://example.com/a.png', 'data:image/png;base64,YQ==', '../secret.png', 'body-not-a-guid.png']) assert.equal(normalize({ ops: [{ insert: { image } }] }), null);
  assert.equal(normalize({ ops: [{ insert: { video: 'javascript:alert(1)' } }] }), null);
  assert.equal(normalize({ ops: [{ retain: 2 }, { insert: 'x' }] }), null);
  assert.equal(normalize('{bad json'), null);
  assert.deepEqual(normalize({ ops: [{ insert: '<script>literal</script>', attributes: { onclick: 'alert(1)', color: 'url(http://x)', size: '1000px', bold: false, noteLink: -1 } }] }), { ops: [{ insert: '<script>literal</script>' }, { insert: '\n' }] });
});

test('oversized rich documents are rejected for rendering without truncating the editor projection', () => {
  const content = '甲'.repeat(1500000);
  const delta = { ops: [{ insert: content + '\n' }] };
  assert.equal(normalize(delta), null);
  assert.equal(text(delta), content);
  assert.equal(answer(delta), content);
  assert.equal(normalize({ ops: Array.from({ length: 20001 }, () => ({ insert: '\n' })) }), null);
});

test('normalization does not mutate source operations and strips only unsupported formatting', () => {
  const delta = { ops: [{ insert: 'a', attributes: { noteLink: 1, background: '#FFAA22', font: 'serif' } }, { insert: 'b', attributes: { noteLink: 1, background: '#FFAA22' } }] };
  const before = JSON.stringify(delta);
  assert.equal(answer(delta), '[ab](note:1)');
  assert.equal(JSON.stringify(delta), before);
  assert.equal(normalize(delta).ops[0].insert, 'ab');
});
