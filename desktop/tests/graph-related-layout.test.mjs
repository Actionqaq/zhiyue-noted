import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('../www/graph-related-layout.js', import.meta.url), 'utf8');
const { arrangeRelatedNodes: arrange } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const note = id => ({ key: `note:${id}`, kind: 'note', itemId: id, position: id, parentId: null });
const relation = (sourceId, targetId) => ({ sourceId, targetId });
function assertSeparated(points, width = 212, height = 76) {
  const values = [...points.values()];
  for (let i = 0; i < values.length; i++) {
    assert.ok(Number.isFinite(values[i].x) && Number.isFinite(values[i].y));
    assert.ok(Math.abs(values[i].x) <= 100000 && Math.abs(values[i].y) <= 100000);
    for (let j = i + 1; j < values.length; j++) {
      assert.ok(Math.abs(values[i].x - values[j].x) >= width + 52 || Math.abs(values[i].y - values[j].y) >= height + 60,
        `rectangles ${i} and ${j} need visible space between them`);
    }
  }
}
const gridDistance = (points, a, b) => Math.abs(points.get(a).x - points.get(b).x) / 264 + Math.abs(points.get(a).y - points.get(b).y) / 136;

test('an isolated related pair stays adjacent despite distant ids', () => {
  const points = arrange([note(999), note(1)], [relation(1, 999)]);
  assert.equal(points.size, 2);
  assert.equal(gridDistance(points, 'note:1', 'note:999'), 1);
  assertSeparated(points);
});

test('a chain follows its connections rather than numeric id order', () => {
  const path = [8, 1, 14, 3, 12, 5, 10, 7, 9, 2, 13, 4, 11, 6, 15];
  const relations = path.slice(1).map((id, index) => relation(path[index], id));
  const points = arrange(path.map(note), relations);
  const lengths = relations.map(edge => gridDistance(points, `note:${edge.sourceId}`, `note:${edge.targetId}`));
  assert.ok(Math.max(...lengths) <= 4);
  assert.ok(lengths.reduce((sum, value) => sum + value, 0) / lengths.length <= 2.5);
  assertSeparated(points);
});

test('a star keeps its hub near its eight neighbors in a compact block', () => {
  const nodes = Array.from({ length: 9 }, (_, index) => note(index + 1));
  const relations = nodes.slice(1).map(node => relation(1, node.itemId));
  const points = arrange(nodes, relations);
  const total = nodes.slice(1).reduce((sum, node) => sum + gridDistance(points, 'note:1', node.key), 0);
  assert.ok(total <= 12);
  assertSeparated(points);
});

test('separate connected components occupy distinct blocks while their own pairs stay close', () => {
  const nodes = Array.from({ length: 24 }, (_, index) => note(index + 1));
  const relations = Array.from({ length: 12 }, (_, index) => relation(index + 1, index + 13));
  const points = arrange(nodes, relations);
  for (const edge of relations) assert.equal(gridDistance(points, `note:${edge.sourceId}`, `note:${edge.targetId}`), 1);
  assertSeparated(points);
});

test('without relations, all notes still receive compact distinct positions', () => {
  const points = arrange(Array.from({ length: 49 }, (_, index) => note(index + 1)), []);
  assert.equal(points.size, 49);
  assertSeparated(points);
  const values = [...points.values()];
  assert.ok(Math.max(...values.map(point => point.x)) - Math.min(...values.map(point => point.x)) < 264 * 20);
});

test('folder membership contributes real proximity without mutating parent ids or relation data', () => {
  const folder = { key: 'folder:3', kind: 'folder', itemId: 3, position: 0, parentId: null };
  const nodes = Object.freeze([Object.freeze(folder), Object.freeze({ ...note(19), parentId: 3 })]);
  const relations = Object.freeze([]);
  const points = arrange(nodes, relations);
  assert.equal(gridDistance(points, 'folder:3', 'note:19'), 1);
  assert.equal(nodes[1].parentId, 3);
  assert.deepEqual(relations, []);
  assertSeparated(points);
});

test('node and relation input order, duplicate edges, and undirected endpoints do not change the layout', () => {
  const nodes = Array.from({ length: 12 }, (_, index) => note(index + 1));
  const relations = [relation(1, 4), relation(4, 9), relation(9, 2), relation(3, 7), relation(3, 8)];
  const first = arrange(nodes, relations);
  const reversed = relations.toReversed().map(edge => relation(edge.targetId, edge.sourceId));
  assert.deepEqual(arrange(nodes.toReversed(), [...reversed, relation(1, 4)]), first);
  assert.deepEqual(arrange(nodes, relations), first);
});

test('horizontal layout turns the grid axes without changing the vertical result or its inputs', () => {
  const nodes = [note(1), note(2), note(3), note(4), note(5), note(6)];
  const relations = [relation(1, 2), relation(2, 3), relation(2, 4)];
  const vertical = arrange(nodes, relations), snapshot = structuredClone(vertical);
  const horizontal = arrange(nodes, relations, { direction: 'horizontal' });
  assert.deepEqual(vertical, snapshot);
  for (const [key, point] of horizontal) {
    assert.equal(point.x / 264, vertical.get(key).y / 136);
    assert.equal(point.y / 136, vertical.get(key).x / 264);
  }
  assertSeparated(horizontal);
});

test('empty graphs and dangling relations do not manufacture nodes or edges', () => {
  assert.deepEqual(arrange([], [relation(1, 2)]), new Map());
  const nodes = [note(1), note(2)];
  assert.deepEqual(arrange(nodes, [relation(1, 1), relation(1, 999), relation(555, 2)]), arrange(nodes, []));
});

test('inline note links do not create manual relationships for the layout', () => {
  const nodes = Array.from({ length: 8 }, (_, index) => note(index + 1));
  const withBodyLinks = nodes.map(node => ({ ...node, body: '[引用](note:8)', answer: '[引用](note:8)' }));
  assert.deepEqual(arrange(withBodyLinks, []), arrange(nodes, []));
});

test('a thousand nodes including dense stars, cycles, and disconnected notes do not overlap', () => {
  const nodes = Array.from({ length: 1000 }, (_, index) => note(index + 1));
  const relations = [];
  for (let id = 2; id <= 400; id++) relations.push(relation(1, id));
  for (let id = 401; id <= 799; id++) relations.push(relation(id, id + 1));
  relations.push(relation(800, 401));
  const points = arrange(nodes, relations);
  assert.equal(points.size, 1000);
  assertSeparated(points);
});
