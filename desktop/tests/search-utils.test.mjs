import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('../www/search-utils.js', import.meta.url), 'utf8');
const search = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

test('tokens retain English and Chinese quoted phrases, normalize case and width, and deduplicate', () => {
  assert.deepEqual(search.searchTerms(' Java   集合 "Array List" “线程 安全” java ＪＡＶＡ '), ['java', '集合', 'array list', '线程 安全']);
  assert.deepEqual(search.searchTerms('＂Ａ Ｂ＂'), ['a b']);
  assert.deepEqual(search.searchTerms('alpha "beta gamma'), ['alpha', 'beta gamma']);
  assert.deepEqual(search.searchTerms('"" “ ” \t'), []);
});

test('all tokens are required, can span fields, and quoted phrases remain contiguous in one field', () => {
  const note = { title: 'Java 内存', body: '可见性和线程 安全的关系' };
  assert.equal(search.matchesSearch(note, 'java “线程 安全”'), true);
  assert.equal(search.matchesSearch(note, 'java 不存在'), false);
  assert.equal(search.matchesSearch({ title: 'Array', body: 'List' }, '"array list"'), false);
  assert.equal(search.matchesSearch({ title: 'Array useful List' }, '"array list"'), false);
});

test('field restrictions apply to all tokens, including phrases', () => {
  const note = { title: 'Java List', body: '线程 安全' };
  assert.equal(search.matchesSearch(note, 'java', 'title'), true);
  assert.equal(search.matchesSearch(note, 'java', 'body'), false);
  assert.equal(search.matchesSearch(note, '“线程 安全”', 'body'), true);
  assert.equal(search.matchesSearch(note, 'java 安全', 'title'), false);
});

test('ranking is exact title, title prefix, all title tokens, mixed fields, then body only', () => {
  const notes = [
    { title: 'Ｊａｖａ Ｌｉｓｔ', body: '' },
    { title: 'Java List 基础', body: '' },
    { title: 'List 与 Java', body: '' },
    { title: 'Java', body: 'List' },
    { title: '集合', body: 'Java List' }
  ];
  assert.deepEqual(notes.map(note => search.searchRank(note, 'java list')), [0, 1, 2, 3, 4]);
  assert.equal(search.searchRank({ title: 'Java List', body: 'Java List' }, '"java list"', 'body'), 4);
  assert.equal(search.searchRank({ title: 'Java List' }, '“java list”'), 0);
  assert.equal(search.searchRank({ title: 'List Java' }, '“java list”'), null);
});

test('empty queries match without highlights, and absent terms do not match', () => {
  assert.deepEqual(search.searchTerms(null), []);
  assert.equal(search.matchesSearch({ title: '', body: '' }, ''), true);
  assert.equal(search.searchRank({ title: 'Java' }, '  '), 0);
  assert.deepEqual(search.searchRanges('Java', ''), { ranges: [], total: 0 });
  assert.deepEqual(search.searchRanges('', 'Java'), { ranges: [], total: 0 });
  assert.deepEqual(search.searchRanges('Java', 'Python'), { ranges: [], total: 0 });
});

test('matching treats punctuation as literal text', () => {
  assert.equal(search.matchesSearch({ title: 'a+b [x].*' }, '"a+b" "[x].*"'), true);
  assert.deepEqual(search.searchRanges('a+b aab', 'a+b'), { ranges: [{ start: 0, end: 3 }], total: 1 });
});

test('Unicode case expansion, full-width characters, and emoji retain original UTF-16 offsets', () => {
  const value = 'İ😀ＡＢＣ １２';
  assert.deepEqual(search.searchRanges(value, 'abc'), { ranges: [{ start: 3, end: 6 }], total: 1 });
  assert.deepEqual(search.searchRanges(value, '12'), { ranges: [{ start: 7, end: 9 }], total: 1 });
  assert.deepEqual(search.searchRanges(value, 'i'), { ranges: [{ start: 0, end: 1 }], total: 1 });
  assert.deepEqual(search.searchRanges(value, 'i\u0307'), { ranges: [{ start: 0, end: 1 }], total: 1 });
  assert.deepEqual(search.searchRanges(value, '😀'), { ranges: [{ start: 1, end: 3 }], total: 1 });
  assert.deepEqual(search.searchRanges('İ', 'i \u0307'), { ranges: [{ start: 0, end: 1 }], total: 1 });
});

test('Chinese phrases highlight the original contiguous phrase', () => {
  assert.deepEqual(search.searchRanges('线程 安全与线程调度', '“线程 安全”'), { ranges: [{ start: 0, end: 5 }], total: 1 });
});

test('local find keeps spaces and quotes literal and navigates distinct occurrences', () => {
  const find = (text, query) => search.searchRanges(text, query, 500, { literal: true });
  assert.deepEqual(find('Ａ B "a b" A  B', 'a b'), { ranges: [{ start: 0, end: 3 }, { start: 5, end: 8 }], total: 2 });
  assert.deepEqual(find('Ａ B "a b"', '"a b"'), { ranges: [{ start: 4, end: 9 }], total: 1 });
  assert.deepEqual(find('人人人人', '人人'), { ranges: [{ start: 0, end: 2 }, { start: 2, end: 4 }], total: 2 });
  assert.deepEqual(find('İ📝问 答', '问 答'), { ranges: [{ start: 3, end: 6 }], total: 1 });
});

test('overlapping occurrences merge, while adjacent independent occurrences remain navigable', () => {
  assert.deepEqual(search.searchRanges('banana', 'ana na'), { ranges: [{ start: 1, end: 6 }], total: 1 });
  assert.deepEqual(search.searchRanges('aaaa', 'aa'), { ranges: [{ start: 0, end: 4 }], total: 1 });
  assert.deepEqual(search.searchRanges('aaaa', 'a', 2), { ranges: [{ start: 0, end: 1 }, { start: 1, end: 2 }], total: 4 });
});

test('a zero highlight limit still returns the true merged count', () => {
  assert.deepEqual(search.searchRanges('java java Java', 'java', 0), { ranges: [], total: 3 });
  assert.deepEqual(search.searchRanges('banana banana', 'ana', 1), { ranges: [{ start: 1, end: 6 }], total: 2 });
  assert.deepEqual(search.searchRanges('a a', 'a', -2), { ranges: [], total: 2 });
});

test('large repeated bodies return bounded ranges with a complete count', () => {
  const body = 'a '.repeat(524288);
  const result = search.searchRanges(body, 'a', 3);
  assert.equal(result.total, 524288);
  assert.deepEqual(result.ranges, [{ start: 0, end: 1 }, { start: 2, end: 3 }, { start: 4, end: 5 }]);
});

function highlightNodes(text, query, className) {
  const previousDocument = globalThis.document;
  const nodes = [];
  globalThis.document = {
    createTextNode: value => ({ type: 'text', textContent: value }),
    createElement: tag => ({ type: tag, textContent: '', className: '', set innerHTML(_) { throw new Error('HTML parsing is not allowed'); } })
  };
  try { search.appendSearchHighlights({ append: (...items) => nodes.push(...items) }, text, query, className); }
  finally { globalThis.document = previousDocument; }
  return nodes;
}

test('highlight rendering preserves literal content and uses the caller class name', () => {
  const text = '<img src=x onerror=alert(1)>ＪＡＶＡ & Java';
  const nodes = highlightNodes(text, 'java', 'custom-hit');
  assert.equal(nodes.map(node => node.textContent).join(''), text);
  assert.deepEqual(nodes.filter(node => node.type === 'mark').map(node => [node.textContent, node.className]), [['ＪＡＶＡ', 'custom-hit'], ['Java', 'custom-hit']]);
});

test('highlight rendering never creates unbounded marks for a 1 MiB repeated body', () => {
  const text = 'a '.repeat(524288);
  const nodes = highlightNodes(text, 'a');
  assert.equal(nodes.filter(node => node.type === 'mark').length, 500);
  assert.ok(nodes.length <= 1001);
  assert.equal(nodes.map(node => node.textContent).join(''), text);
});

test('snippets use original offsets after normalization and avoid splitting surrogate pairs', () => {
  const text = `İ😀${'前'.repeat(30)}Ｊａｖａ${'后'.repeat(200)}`;
  const start = text.indexOf('Ｊ') - 18;
  assert.equal(search.searchSnippet(text, 'java', 42), `…${text.slice(start, start + 42)}…`);
  const snippet = search.searchSnippet(`😀${'x'.repeat(100)}`, '', 1);
  assert.equal(snippet, '😀…');
});
