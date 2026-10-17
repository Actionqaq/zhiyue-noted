import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('../www/graph-scopes.js', import.meta.url), 'utf8');
const { graphScopes, scopeForFolder, scopedGraphData } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const chapters = [
  { id: 20, name: '另一份知识库', parentId: null, position: 2 },
  { id: 13, name: '深层目录', parentId: 12, position: 1 },
  { id: 10, name: 'Java 知识库', parentId: null, position: 1 },
  { id: 12, name: '集合', parentId: 10, position: 1 },
  { id: 21, name: '算法', parentId: 20, position: 1 }
];
const cards = [
  { id: 1, chapterId: 10 }, { id: 2, chapterId: 12 },
  { id: 3, chapterId: 13 }, { id: 4, chapterId: 21 },
  { id: 5, chapterId: null }, { id: 6, chapterId: null }
];
const ids = items => items.map(item => item.id).sort((a, b) => a - b);

test('canvas choices contain ordered roots, unfiled and explicit global scope', () => {
  assert.deepEqual(graphScopes(cards, chapters), [
    { key: 'folder:10', label: 'Java 知识库' },
    { key: 'folder:20', label: '另一份知识库' },
    { key: 'unfiled', label: '未归类' },
    { key: 'all', label: '全部内容（全局）' }
  ]);
});

test('equal positions use root id, and renames update labels without changing keys', () => {
  const folders = [
    { id: 8, parentId: null, position: 1, name: '后者' },
    { id: 3, parentId: null, position: 1, name: '改名后' }
  ];
  assert.deepEqual(graphScopes([], folders).slice(0, 2), [
    { key: 'folder:3', label: '改名后' }, { key: 'folder:8', label: '后者' }
  ]);
});

test('folder canvas includes its root, all descendants and only their notes', () => {
  const result = scopedGraphData('folder:10', cards, chapters);
  assert.deepEqual(ids(result.chapters), [10, 12, 13]);
  assert.deepEqual(ids(result.cards), [1, 2, 3]);
  assert.deepEqual(ids(scopedGraphData('folder:20', cards, chapters).cards), [4]);
});

test('folder context resolves any depth to its own top-level canvas', () => {
  assert.equal(scopeForFolder(10, chapters), 'folder:10');
  assert.equal(scopeForFolder(13, chapters), 'folder:10');
  assert.equal(scopeForFolder('21', chapters), 'folder:20');
  assert.equal(scopeForFolder(null, chapters), 'unfiled');
  assert.equal(scopeForFolder('all', chapters), null);
});

test('unfiled excludes every filed note and contains no folders', () => {
  const result = scopedGraphData('unfiled', cards, chapters);
  assert.deepEqual(ids(result.cards), [5, 6]);
  assert.deepEqual(result.chapters, []);
});

test('global includes every folder and note, including empty folders', () => {
  assert.deepEqual(scopedGraphData('all', cards, chapters), { cards, chapters });
  assert.equal(graphScopes([], []).at(-2).key, 'unfiled');
  assert.deepEqual(scopedGraphData('all', [], []), { cards: [], chapters: [] });
});

test('moving a note or folder changes membership on the next evaluation', () => {
  const movedCards = cards.map(card => card.id === 1 ? { ...card, chapterId: 21 } : card);
  const movedChapters = chapters.map(folder => folder.id === 12 ? { ...folder, parentId: 20 } : folder);
  assert.deepEqual(ids(scopedGraphData('folder:10', movedCards, movedChapters).cards), []);
  assert.deepEqual(ids(scopedGraphData('folder:20', movedCards, movedChapters).cards), [1, 2, 3, 4]);
  assert.equal(scopeForFolder(13, movedChapters), 'folder:20');
});

test('a former root moved below another root no longer creates a separate canvas', () => {
  const moved = chapters.map(folder => folder.id === 10 ? { ...folder, parentId: 20 } : folder);
  assert.equal(scopeForFolder(10, moved), 'folder:20');
  assert.deepEqual(graphScopes(cards, moved).map(scope => scope.key), ['folder:20', 'unfiled', 'all']);
  assert.deepEqual(scopedGraphData('folder:10', cards, moved), { cards: [], chapters: [] });
});

test('unknown and non-root scope keys never fall back to global content', () => {
  for (const scope of [null, undefined, '', 'folder:999', 'folder:12', 'folder:10x', 'arbitrary']) {
    assert.deepEqual(scopedGraphData(scope, cards, chapters), { cards: [], chapters: [] });
  }
  assert.equal(scopeForFolder(999, chapters), null);
});

test('malformed parent cycles and missing parents cannot hang or invent roots', () => {
  const malformed = [
    { id: 1, parentId: 2, name: 'A' }, { id: 2, parentId: 1, name: 'B' },
    { id: 3, parentId: 999, name: 'Lost' }, { id: 4, parentId: 4, name: 'Self' },
    { id: 5, parentId: 2, name: 'Inside cycle' }
  ];
  for (const folder of malformed) assert.equal(scopeForFolder(folder.id, malformed), null);
  assert.deepEqual(graphScopes([], malformed).map(scope => scope.key), ['unfiled', 'all']);
  assert.deepEqual(scopedGraphData('folder:1', [{ id: 1, chapterId: 1 }], malformed), { cards: [], chapters: [] });
});

test('helpers do not mutate data or array order', () => {
  const frozenCards = Object.freeze(cards.map(card => Object.freeze({ ...card })));
  const frozenChapters = Object.freeze(chapters.map(folder => Object.freeze({ ...folder })));
  const before = JSON.stringify({ cards: frozenCards, chapters: frozenChapters });
  graphScopes(frozenCards, frozenChapters);
  scopeForFolder(13, frozenChapters);
  scopedGraphData('folder:10', frozenCards, frozenChapters);
  scopedGraphData('all', frozenCards, frozenChapters);
  assert.equal(JSON.stringify({ cards: frozenCards, chapters: frozenChapters }), before);
});
