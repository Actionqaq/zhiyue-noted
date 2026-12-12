import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const noteLinks = await readFile(new URL('../www/note-links.js', import.meta.url), 'utf8');
const linksUrl = `data:text/javascript;base64,${Buffer.from(noteLinks).toString('base64')}`;
const imageLayout = await readFile(new URL('../www/image-layout.js', import.meta.url), 'utf8');
const imageLayoutUrl = `data:text/javascript;base64,${Buffer.from(imageLayout).toString('base64')}`;
const { normalizeImageWidth, normalizeImageAttributes, applyImageLayout } = await import(imageLayoutUrl);
const source = (await readFile(new URL('../www/rich-body.js', import.meta.url), 'utf8')).replace('./note-links.js', linksUrl).replace('./image-layout.js', imageLayoutUrl);
const bodyUrl = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const { normalizeRichBody: normalize, richBodyToAnswer: answer, richBodyToText: text, legacyToDelta: legacy } = await import(bodyUrl);
const blocks = (await readFile(new URL('../www/editor-blocks.js', import.meta.url), 'utf8')).replace('./rich-body.js', bodyUrl);
const { markdownShortcut, clipboardOps } = await import(`data:text/javascript;base64,${Buffer.from(blocks).toString('base64')}`);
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

test('image widths retain arbitrary safe percentages without rounding invalid inputs', () => {
  for (const [input, output] of [['5%', '5%'], ['37.5%', '37.5%'], ['075.0%', '75%'], ['100%', '100%']]) assert.equal(normalizeImageWidth(input), output);
  for (const input of ['4.9%', '100.1%', '37.55%', '50px', ' 50%', '50% ', 'calc(50%)', 50, null]) assert.equal(normalizeImageWidth(input), undefined);
});

test('floating image attributes survive storage with finite bounded coordinates only', () => {
  const attributes = { width: '37.5%', imageLayout: 'overlay', imageX: 96, imageY: 125.25 };
  const delta = normalize({ ops: [{ insert: { image: imageId }, attributes }] });
  assert.deepEqual(delta.ops[0].attributes, attributes);
  assert.deepEqual(normalize(delta), delta);
  for (const invalid of [NaN, Infinity, -1, '12', null]) {
    assert.deepEqual(normalizeImageAttributes({ imageLayout: 'overlay', imageX: invalid, imageY: invalid }), { imageLayout: 'overlay' });
  }
  assert.deepEqual(normalizeImageAttributes({ imageLayout: 'overlay', imageX: 100, imageY: 100000 }), { imageLayout: 'overlay', imageX: 100, imageY: 100000 });
  assert.deepEqual(normalizeImageAttributes({ imageLayout: 'overlay', imageX: 100.1, imageY: 100001 }), { imageLayout: 'overlay' });
  for (const imageLayout of ['inline', 'wrap-left', 'wrap-right', 'fixed', 'url(javascript:x)']) {
    const result = normalizeImageAttributes({ width: '50%', imageLayout, imageX: 10, imageY: 20, style: 'position:fixed', height: '200px' });
    assert.deepEqual(result, ['wrap-left', 'wrap-right'].includes(imageLayout) ? { width: '50%', imageLayout } : { width: '50%' });
  }
});

test('rendered overlay coordinates stay inside the text width and stale positioning is removed', () => {
  const properties = new Map();
  const image = { dataset: {}, style: { removeProperty: name => properties.delete(name), setProperty: (name, value) => properties.set(name, value), set width(value) { properties.set('width', value); }, set left(value) { properties.set('left', value); }, set top(value) { properties.set('top', value); }, set cssFloat(value) { properties.set('float', value); } } };
  applyImageLayout(image, { width: '37.5%', imageLayout: 'overlay', imageX: 95, imageY: 80 });
  assert.equal(properties.get('left'), '62.5%');
  assert.equal(properties.get('top'), '80px');
  assert.equal(image.dataset.imageX, '95');
  applyImageLayout(image, { width: '50%', imageLayout: 'wrap-right', imageX: 80, imageY: 100 });
  assert.equal(properties.get('float'), 'right');
  assert.equal(properties.has('left'), false);
  assert.equal(image.dataset.imageX, undefined);
  applyImageLayout(image, {});
  assert.equal(properties.get('width'), '100%');
  assert.equal(properties.has('float'), false);
  assert.deepEqual(image.dataset, {});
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

test('formulas, table cells and code blocks keep their source on round trip', () => {
  const value = { ops: [
    { insert: { formula: '\\frac{x}{2}' } }, { insert: '\nif (x < y)' }, { insert: '\n', attributes: { 'code-block': 'plain' } },
    { insert: '  return;' }, { insert: '\n', attributes: { 'code-block': true } },
    { insert: '甲' }, { insert: '\n', attributes: { table: 'row-a' } }, { insert: '乙' }, { insert: '\n', attributes: { table: 'row-a' } },
    { insert: '\n\n', attributes: { table: 'row-b' } }, { insert: '末\n' }
  ] };
  const saved = normalize(value);
  assert.deepEqual(normalize(JSON.stringify(saved)), saved);
  assert.deepEqual(saved.ops[2].attributes, { 'code-block': true });
  assert.equal(text(saved), '$\\frac{x}{2}$\nif (x < y)\n  return;\n甲\n乙\n\n\n末');
  assert.equal(answer(saved), text(saved));
  assert.equal(answer(legacy('$x$ **literal**')), '$x$ **literal**');
});

test('formula input and table dimensions are bounded', () => {
  for (const formula of ['', ' ', 'x'.repeat(2049), '\n', 'a\u2028b', ['foo'], 0, null, {}]) {
    assert.equal(normalize({ ops: [{ insert: { formula } }] }), null);
  }
  assert.equal(normalize({ ops: [{ insert: { formula: 'a', image: imageId } }] }), null);
  assert.equal(normalize({ ops: [{ insert: 'text', attributes: { 'code-block': true } }] }), null);
  for (const op of [{ insert: { formula: 'x' } }, { insert: { image: imageId } }, { insert: 'link', attributes: { noteLink: 1 } }]) {
    assert.equal(normalize({ ops: [op, { insert: '\n', attributes: { 'code-block': true } }] }), null);
  }
  assert.equal(normalize({ ops: [{ insert: '\n', attributes: { table: 'row-a', 'code-block': true } }] }), null);
  assert.equal(normalize({ ops: [{ insert: '\n'.repeat(65), attributes: { table: 'row-a' } }] }), null);
  assert.equal(normalize({ ops: Array.from({ length: 513 }, (_, i) => ({ insert: '\n', attributes: { table: 'row-' + i } })) }), null);
  assert.deepEqual(normalize({ ops: [{ insert: '\n', attributes: { table: '../x' } }] }), { ops: [{ insert: '\n' }] });
});

test('Markdown shortcuts match complete triggers only', () => {
  assert.deepEqual(markdownShortcut('##'), { block: ['header', 2] });
  assert.deepEqual(markdownShortcut('>'), { block: ['blockquote', true] });
  assert.deepEqual(markdownShortcut('1.'), { block: ['list', 'ordered'] });
  assert.deepEqual(markdownShortcut('```'), { block: ['code-block', true] });
  assert.deepEqual(markdownShortcut('是**重点**'), { format: 'bold', content: '重点', length: 6 });
  assert.deepEqual(markdownShortcut('`int`'), { format: 'code', content: 'int', length: 5 });
  assert.deepEqual(markdownShortcut('$x+1$'), { format: 'formula', content: 'x+1', length: 5 });
  for (const literal of ['####', 'a#', '->', '$$', 'x$incomplete', '\\$5$', '*a', '** **']) assert.equal(markdownShortcut(literal), null);
});

test('pasted HTML table and code styles apply only to newlines', () => {
  const saved = normalize({ ops: clipboardOps([
    { insert: 'a\nb\n', attributes: { table: 1 } },
    { insert: 'x', attributes: { table: 2, bold: true } },
    { insert: '\ny\n', attributes: { table: 2 } },
    { insert: 'a\n  b\n', attributes: { 'code-block': 'plain' } }
  ]) });
  assert.equal(text(saved), 'a\nb\nx\ny\na\n  b');
  assert.deepEqual(saved.ops[1], { insert: '\n', attributes: { table: 'row-1' } });
  assert.deepEqual(saved.ops[4], { insert: 'x', attributes: { bold: true } });
  assert.deepEqual(saved.ops.at(-1), { insert: '\n', attributes: { 'code-block': true } });
});
