import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('../www/note-links.js', import.meta.url), 'utf8');
const { parseNoteLinks: parse, createNoteLink: create } =
  await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

test('multiple note links become visible labels with ordered target ids and offsets', () => {
  assert.deepEqual(parse('先看[Java 集合](note:12)，再看[线程](note:8)。'), {
    text: '先看Java 集合，再看线程。',
    links: [
      { start: 2, end: 9, targetId: 12, label: 'Java 集合' },
      { start: 12, end: 14, targetId: 8, label: '线程' }
    ]
  });
});

test('adjacent links have separate nonoverlapping ranges', () => {
  assert.deepEqual(parse('[甲](note:1)[乙](note:2)'), {
    text: '甲乙',
    links: [
      { start: 0, end: 1, targetId: 1, label: '甲' },
      { start: 1, end: 2, targetId: 2, label: '乙' }
    ]
  });
});

test('label escaping decodes brackets and backslashes but preserves unknown escapes', () => {
  assert.deepEqual(parse(String.raw`前[数组\[下标\]与\\路径\q](note:3)后`), {
    text: String.raw`前数组[下标]与\路径\q后`,
    links: [{ start: 1, end: 13, targetId: 3, label: String.raw`数组[下标]与\路径\q` }]
  });
});

test('offsets count original UTF-16 code units in visible text, including supplementary characters', () => {
  assert.deepEqual(parse('😀前[🧠概念](note:7)和[𠮷](note:9)'), {
    text: '😀前🧠概念和𠮷',
    links: [
      { start: 3, end: 7, targetId: 7, label: '🧠概念' },
      { start: 8, end: 10, targetId: 9, label: '𠮷' }
    ]
  });
});

test('only positive safe integer targets become links, while leading zeros retain numeric identity', () => {
  assert.deepEqual(parse('[最大](note:9007199254740991) [编号](note:00012)'), {
    text: '最大 编号',
    links: [
      { start: 0, end: 2, targetId: 9007199254740991, label: '最大' },
      { start: 3, end: 5, targetId: 12, label: '编号' }
    ]
  });
  for (const id of ['0', '-1', '+1', '1.2', '1e2', '１２', '9007199254740992', '999999999999999999999999999']) {
    const value = `[原文](note:${id})`;
    assert.deepEqual(parse(value), { text: value, links: [] }, id);
  }
});

test('external urls and unsupported target syntax remain literal', () => {
  for (const value of [
    '[网站](https://example.com)', '[笔记](NOTE:1)', '[笔记](note: 1)',
    '[笔记](note:1 )', '[笔记] (note:1)', '[笔记](note:)', '[笔记](note:1/)',
    '[笔记](note:1#section)', '[笔记]( note:1)'
  ]) assert.deepEqual(parse(value), { text: value, links: [] }, value);
});

test('plain brackets and incomplete link syntax are not removed or unescaped', () => {
  for (const value of ['普通[文本]', '[缺少结束', '[名称](note:1', '[名称](note:', '[名称](', String.raw`[名称\](note:1)`]) {
    assert.deepEqual(parse(value), { text: value, links: [] }, value);
  }
});

test('escaped opening brackets remain literal and later complete links are still found', () => {
  assert.deepEqual(parse(String.raw`\[原样](note:1) [链接](note:2)`), {
    text: String.raw`\[原样](note:1) 链接`,
    links: [{ start: 14, end: 16, targetId: 2, label: '链接' }]
  });
});

test('invalid earlier candidates do not swallow a later complete link', () => {
  assert.deepEqual(parse('[未闭合 [有效](note:4) [坏](note:0) [好](note:5)'), {
    text: '[未闭合 有效 [坏](note:0) 好',
    links: [
      { start: 5, end: 7, targetId: 4, label: '有效' },
      { start: 20, end: 21, targetId: 5, label: '好' }
    ]
  });
});

test('empty or whitespace-only labels are left literal', () => {
  for (const value of ['[](note:1)', '[  ](note:2)', '[\t\n](note:3)']) {
    assert.deepEqual(parse(value), { text: value, links: [] });
  }
});

test('empty or null text has no links', () => {
  assert.deepEqual(parse(''), { text: '', links: [] });
  assert.deepEqual(parse(null), { text: '', links: [] });
  assert.deepEqual(parse(undefined), { text: '', links: [] });
});

test('creation escapes markup characters while preserving label spelling and spaces', () => {
  assert.equal(create(String.raw` 数组[下标]\路径 `, 12), String.raw`[ 数组\[下标\]\\路径 ](note:12)`);
  assert.equal(create('😀概念', 9007199254740991), '[😀概念](note:9007199254740991)');
});

test('creation and parsing round trip labels with each special character and Unicode', () => {
  for (const label of ['概念', 'a[b]c', String.raw`[\]`, '😀e\u0301', ' 前后空格 ', '首行\n次行']) {
    assert.deepEqual(parse(create(label, 42)), {
      text: label,
      links: [{ start: 0, end: label.length, targetId: 42, label }]
    });
  }
});

test('creation rejects missing labels and invalid target ids instead of inventing data', () => {
  for (const label of ['', ' \t\n ', null, undefined, 3, {}]) {
    assert.throws(() => create(label, 1));
  }
  for (const id of [0, -1, 1.5, NaN, Infinity, 9007199254740992, '12', null, undefined]) {
    assert.throws(() => create('概念', id));
  }
});

test('target identity depends on id rather than the displayed label', () => {
  assert.deepEqual(parse('[旧名称](note:42) [新名称](note:42) [新名称](note:43)'), {
    text: '旧名称 新名称 新名称',
    links: [
      { start: 0, end: 3, targetId: 42, label: '旧名称' },
      { start: 4, end: 7, targetId: 42, label: '新名称' },
      { start: 8, end: 11, targetId: 43, label: '新名称' }
    ]
  });
});

test('large malformed bodies retain all text and do not hide a valid trailing link', () => {
  const prefix = '['.repeat(524288) + '[坏](note:' + '9'.repeat(524288) + ') ';
  const result = parse(prefix + '[结尾](note:6)');
  assert.equal(result.text, prefix + '结尾');
  assert.deepEqual(result.links, [{ start: prefix.length, end: prefix.length + 2, targetId: 6, label: '结尾' }]);
});
