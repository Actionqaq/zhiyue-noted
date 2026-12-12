import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('../www/graph-related-layout.js', import.meta.url), 'utf8');
const { arrangeRelatedNodes: arrange } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const note = id => ({ key: `note:${id}`, kind: 'note', itemId: id, position: id, parentId: null });
const folder = (id, parentId = null) => ({ key: `folder:${id}`, kind: 'folder', itemId: id, position: id, parentId });
const relation = (sourceId, targetId) => ({ sourceId, targetId });
const average = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const normalizedDistance = (points, a, b, width = 212, height = 76) => Math.hypot(
  (points.get(a).x - points.get(b).x) / (width + 52),
  (points.get(a).y - points.get(b).y) / (height + 60));

function assertSeparated(points, width = 212, height = 76) {
  const entries = [...points];
  for (let i = 0; i < entries.length; i++) {
    const [key, point] = entries[i];
    assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y), `${key} needs finite coordinates`);
    assert.ok(Math.abs(point.x) <= 100000 && Math.abs(point.y) <= 100000);
    for (let j = i + 1; j < entries.length; j++) {
      const [otherKey, other] = entries[j];
      assert.ok(Math.abs(point.x - other.x) >= width + 24 - 1e-6 || Math.abs(point.y - other.y) >= height + 24 - 1e-6,
        `${key} and ${otherKey} need at least 24px of visible space between their rectangles`);
    }
  }
}

test('an isolated related pair stays close despite distant ids', () => {
  const points = arrange([note(999), note(1)], [relation(1, 999)]);
  assert.equal(points.size, 2);
  assert.ok(normalizedDistance(points, 'note:1', 'note:999') <= 3);
  assertSeparated(points);
});

test('a long chain follows its connections and spreads its distant ends apart', () => {
  const path = [8, 1, 14, 3, 12, 5, 10, 7, 9, 2, 13, 4, 11, 6, 15];
  const relations = path.slice(1).map((id, index) => relation(path[index], id));
  const points = arrange(path.map(note), relations);
  const lengths = relations.map(edge => normalizedDistance(points, `note:${edge.sourceId}`, `note:${edge.targetId}`));
  assert.ok(Math.max(...lengths) <= 2.5 * average(lengths), 'a chain should not hide a single very long connection');
  assert.ok(normalizedDistance(points, `note:${path[0]}`, `note:${path.at(-1)}`) >= 4 * average(lengths),
    'unrelated ends of a long chain must not fold back into the same filled block');
  assertSeparated(points);
});

test('short and medium chains follow opposite association ports, including inside a folder', () => {
  const path = [11, 5, 18, 1, 20, 8, 13, 2, 12, 3, 15, 4, 7, 9, 19];
  const relations = path.slice(1).map((id, index) => relation(path[index], id));
  for (const parentId of [null, 1]) for (const direction of ['vertical', 'horizontal']) {
    const nodes = path.map(id => ({ ...note(id), parentId }));
    if (parentId !== null) nodes.push(folder(parentId));
    const points = arrange(nodes, relations, { direction });
    const [along, across] = direction === 'vertical' ? ['x', 'y'] : ['y', 'x'];
    const ordered = path.map(id => points.get(`note:${id}`));
    const sign = Math.sign(ordered[1][along] - ordered[0][along]);
    for (let i = 1; i < ordered.length; i++) {
      assert.equal(ordered[i][across], ordered[0][across]);
      assert.ok((ordered[i][along] - ordered[i - 1][along]) * sign > 0);
    }
    assert.equal(countCurveObstructions(nodes, relations, points, direction), 0);
    assertSeparated(points);
  }
});

test('a star has a central hub and distinct outward branches rather than stacked spokes', () => {
  const nodes = Array.from({ length: 13 }, (_, index) => note(index + 1));
  const relations = nodes.slice(1).map(node => relation(1, node.itemId));
  const points = arrange(nodes, relations), hub = points.get('note:1');
  const branches = nodes.slice(1).map(node => ({
    x: (points.get(node.key).x - hub.x) / 264,
    y: (points.get(node.key).y - hub.y) / 136
  }));
  const radius = average(branches.map(point => Math.hypot(point.x, point.y)));
  const centroidOffset = Math.hypot(average(branches.map(point => point.x)), average(branches.map(point => point.y)));
  assert.ok(centroidOffset < radius * 0.3, 'the hub should remain near the center of its leaves');
  const angles = branches.map(point => Math.atan2(point.y, point.x)).sort((a, b) => a - b);
  const gaps = angles.map((angle, index) => (angles[(index + 1) % angles.length] - angle + Math.PI * 2) % (Math.PI * 2));
  assert.ok(Math.min(...gaps) >= Math.PI / 24, 'spokes should not share the same direction and conceal one another');
  assert.ok(Math.max(...gaps) <= Math.PI / 2, 'branches should surround the hub rather than collect on one side');
  assertSeparated(points);
});

test('separate connected components leave more distance between groups than within their pairs', () => {
  const nodes = Array.from({ length: 24 }, (_, index) => note(index + 1));
  const relations = Array.from({ length: 12 }, (_, index) => relation(index + 1, index + 13));
  const points = arrange(nodes, relations);
  for (const edge of relations) {
    const own = normalizedDistance(points, `note:${edge.sourceId}`, `note:${edge.targetId}`);
    const outsiders = nodes.filter(node => node.itemId !== edge.sourceId && node.itemId !== edge.targetId);
    const nearestOther = Math.min(...outsiders.map(node => Math.min(
      normalizedDistance(points, `note:${edge.sourceId}`, node.key),
      normalizedDistance(points, `note:${edge.targetId}`, node.key))));
    assert.ok(own < nearestOther, 'connected pairs should be identifiable as separate groups');
  }
  assertSeparated(points);
});

test('ten disconnected pairs pack compactly in either direction', () => {
  const nodes = Array.from({ length: 20 }, (_, i) => note(i + 1));
  const relations = nodes.slice(0, 10).map(node => relation(node.itemId, node.itemId + 10));
  for (const direction of ['vertical', 'horizontal']) {
    const points = arrange(nodes, relations, { direction });
    const xs = [...points.values()].map(p => p.x), ys = [...points.values()].map(p => p.y);
    const area = (Math.max(...xs) - Math.min(...xs) + 212) * (Math.max(...ys) - Math.min(...ys) + 76);
    assert.ok(nodes.length * 212 * 76 / area > .18, 'cards should fill a substantial part of the fitted bounds');
    assertSeparated(points);
  }
});

test('an uneven folder tree keeps each child beyond its parent port without obstructing other cards', () => {
  const nodes = [folder(1), folder(2, 1), folder(3, 1), folder(4, 2),
    ...Array.from({ length: 13 }, (_, i) => ({ ...note(i + 1), parentId: [1, 2, 3, 4][i % 4] }))];
  for (const direction of ['vertical', 'horizontal']) {
    const points = arrange(nodes, [], { direction });
    const [axis, size] = direction === 'vertical' ? ['y', 76] : ['x', 212];
    for (const node of nodes.filter(node => node.parentId !== null)) {
      assert.ok(points.get(node.key)[axis] > points.get(`folder:${node.parentId}`)[axis] + size);
    }
    assert.equal(countCurveObstructions(nodes, [], points, direction), 0);
    assertSeparated(points);
  }
});

test('without relations, all notes still receive compact distinct positions', () => {
  const points = arrange(Array.from({ length: 49 }, (_, index) => note(index + 1)), []);
  assert.equal(points.size, 49);
  assertSeparated(points);
  const values = [...points.values()];
  assert.ok(Math.max(...values.map(point => point.x)) - Math.min(...values.map(point => point.x)) < 264 * 20);
});

test('folder membership contributes proximity without mutating inputs', () => {
  const folder = { key: 'folder:3', kind: 'folder', itemId: 3, position: 0, parentId: null };
  const nodes = Object.freeze([Object.freeze(folder), Object.freeze({ ...note(19), parentId: 3 })]);
  const relations = Object.freeze([]);
  const points = arrange(nodes, relations);
  assert.ok(normalizedDistance(points, 'folder:3', 'note:19') <= 4);
  assert.equal(nodes[1].parentId, 3);
  assert.deepEqual(relations, []);
  assertSeparated(points);
});

test('manual relationship groups remain recognizable inside one shared folder', () => {
  const folder = { key: 'folder:1', kind: 'folder', itemId: 1, position: 0, parentId: null };
  const notes = Array.from({ length: 12 }, (_, index) => ({ ...note(index + 1), parentId: 1 }));
  const groups = [[1, 4, 7, 10], [2, 5, 8, 11], [3, 6, 9, 12]];
  const relations = groups.flatMap(group => group.flatMap((id, index) => group.slice(index + 1).map(other => relation(id, other))));
  const points = arrange([folder, ...notes], relations);
  for (const group of groups) {
    const inside = group.flatMap((id, index) => group.slice(index + 1).map(other => normalizedDistance(points, `note:${id}`, `note:${other}`)));
    const outside = group.flatMap(id => notes.filter(other => !group.includes(other.itemId)).map(other => normalizedDistance(points, `note:${id}`, other.key)));
    assert.ok(average(inside) < 0.7 * average(outside),
      `manual group ${group.join(',')} should be noticeably tighter than its weak shared-folder connections`);
  }
  assertSeparated(points);
});

test('unlinked siblings leave the three related chains recognizable within their shared folder', () => {
  const notes = Array.from({ length: 24 }, (_, i) => ({ ...note(i + 1), parentId: 1 }));
  const nodes = [folder(1), ...notes];
  const chains = [[1, 4, 7, 10], [2, 5, 8, 11], [3, 6, 9, 12]];
  const relations = chains.flatMap(chain => chain.slice(1).map((id, i) => relation(chain[i], id)));
  for (const direction of ['vertical', 'horizontal']) {
    const points = arrange(nodes, relations, { direction });
    for (const chain of chains) {
      const others = chains.flat().filter(id => !chain.includes(id));
      const distance = (a, b) => normalizedDistance(points, `note:${a}`, `note:${b}`);
      const inside = chain.flatMap((a, i) => chain.slice(i + 1).map(b => distance(a, b)));
      const outside = chain.flatMap(a => others.map(b => distance(a, b)));
      assert.ok(average(inside) < .65 * average(outside));
    }
    assert.ok(countCurveObstructions(nodes, relations, points, direction) <= 5);
    assertSeparated(points);
  }
});

test('node and relation input order, duplicate edges, and undirected endpoints do not change the layout', () => {
  const nodes = Array.from({ length: 12 }, (_, index) => note(index + 1));
  const relations = [relation(1, 4), relation(4, 9), relation(9, 2), relation(3, 7), relation(3, 8)];
  const snapshot = structuredClone({ nodes, relations });
  const first = arrange(nodes, relations);
  const reversed = relations.toReversed().map(edge => relation(edge.targetId, edge.sourceId));
  assert.deepEqual(arrange(nodes.toReversed(), [...reversed, relation(1, 4)]), first);
  assert.deepEqual(arrange(nodes, relations), first);
  assert.deepEqual({ nodes, relations }, snapshot);
});

test('horizontal layout turns normalized axes without changing the vertical result or its inputs', () => {
  const nodes = [note(1), note(2), note(3), note(4), note(5), note(6)];
  const relations = [relation(1, 2), relation(2, 3), relation(2, 4)];
  const vertical = arrange(nodes, relations), snapshot = structuredClone(vertical);
  const horizontal = arrange(nodes, relations, { direction: 'horizontal' });
  assert.deepEqual(vertical, snapshot);
  for (const [key, point] of horizontal) {
    assert.ok(Math.abs(point.x / 264 - vertical.get(key).y / 136) < 1e-8);
    assert.ok(Math.abs(point.y / 136 - vertical.get(key).x / 264) < 1e-8);
  }
  assertSeparated(horizontal);
});

test('custom note dimensions still leave visible room in both orientations', () => {
  const nodes = Array.from({ length: 20 }, (_, index) => note(index + 1));
  const relations = nodes.slice(1).map(node => relation(1, node.itemId));
  for (const direction of ['vertical', 'horizontal']) {
    assertSeparated(arrange(nodes, relations, { direction, nodeWidth: 280, nodeHeight: 110 }), 280, 110);
  }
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

test('many independent folder graphs stay deterministic when sharing the refinement budget', () => {
  const nodes = [], links = [];
  for (let group = 0; group < 16; group++) {
    const parentId = group + 1, first = 63 * group + 1;
    nodes.push(folder(parentId), ...Array.from({ length: 63 }, (_, i) => ({ ...note(first + i), parentId })));
    links.push(relation(first, first + 1));
  }
  const points = arrange(nodes, links);
  assert.equal(points.size, 1024);
  assert.deepEqual(arrange(nodes.toReversed(), links.toReversed()), points);
  assertSeparated(points);
});

test('a thousand-node chain and closed ring remain finite, within canvas bounds, and separated', () => {
  const nodes = Array.from({ length: 1000 }, (_, index) => note(index + 1));
  const chain = nodes.slice(1).map(node => relation(node.itemId - 1, node.itemId));
  for (const relations of [chain, [...chain, relation(1000, 1)]]) {
    const points = arrange(nodes, relations);
    assert.equal(points.size, nodes.length);
    assertSeparated(points);
  }
});

// An imported library's structure only: no note titles, bodies, or saved coordinates.
const libraryNodes = [
  ...[[3, null, 2], [4, 3, 1], [5, 3, 2], [6, 3, 3], [7, 3, 4], [8, 7, 1], [9, 3, 5]]
    .map(([itemId, parentId, position]) => ({ key: `folder:${itemId}`, kind: 'folder', itemId, parentId, position })),
  ...[[12, 4], [13, 5], [14, 5], [15, 5], [16, 5], [17, 6], [18, 6], [19, 6], [20, 7], [21, 7],
    [22, 8], [23, 8], [24, 8], [25, 8], [26, 9], [27, 9], [28, 9], [29, 9], [30, 4], [31, 4]]
    .map(([id, parentId]) => ({ ...note(id), parentId }))
];
const libraryRelations = [[13, 14], [13, 15], [15, 20], [16, 21], [17, 18], [18, 19], [19, 25], [20, 21],
  [20, 29], [21, 22], [22, 23], [23, 28], [24, 28], [26, 27], [28, 29]].map(([a, b]) => relation(a, b));

// Independently sample the SVG's settled cubic curves, including folder and note-link ports.
function countCurveObstructions(nodes, relations, points, direction, curves) {
  const width = 212, height = 76;
  const side = port => direction === 'horizontal'
    ? { in: 'left', out: 'right', left: 'top', right: 'bottom' }[port]
    : { in: 'top', out: 'bottom', left: 'left', right: 'right' }[port];
  const offset = { top: [width / 2, 0], bottom: [width / 2, height], left: [0, height / 2], right: [width, height / 2] };
  const vector = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] };
  const edges = nodes.filter(node => node.parentId != null)
    .map(node => ({ source: `folder:${node.parentId}`, target: node.key, hierarchy: true }))
    .concat(relations.map(edge => ({ source: `note:${edge.sourceId}`, target: `note:${edge.targetId}` })));
  let count = 0;
  for (const edge of edges) {
    const source = points.get(edge.source), target = points.get(edge.target);
    const axis = direction === 'horizontal' ? 'y' : 'x';
    const ports = edge.hierarchy ? ['out', 'in'] : source[axis] <= target[axis] ? ['right', 'left'] : ['left', 'right'];
    const from = side(ports[0]), to = side(ports[1]);
    const a = { x: source.x + offset[from][0], y: source.y + offset[from][1] };
    const b = { x: target.x + offset[to][0], y: target.y + offset[to][1] };
    const vertical = from === 'bottom' || from === 'top';
    const distance = Math.min(180, Math.max(vertical ? 40 : 55, Math.abs(vertical ? b.y - a.y : b.x - a.x) * .45));
    const c = { x: a.x + vector[from][0] * distance, y: a.y + vector[from][1] * distance };
    const d = { x: b.x + vector[to][0] * distance, y: b.y + vector[to][1] * distance };
    const samples = Array.from({ length: 383 }, (_, i) => {
      const t = (i + 1) / 384, u = 1 - t;
      return { x: u ** 3 * a.x + 3 * u ** 2 * t * c.x + 3 * u * t ** 2 * d.x + t ** 3 * b.x,
        y: u ** 3 * a.y + 3 * u ** 2 * t * c.y + 3 * u * t ** 2 * d.y + t ** 3 * b.y };
    });
    curves?.push({ ...edge, path: [a, ...samples.filter((_, i) => (i + 1) % 8 === 0), b] });
    for (const node of nodes) {
      if (node.key === edge.source || node.key === edge.target) continue;
      const rect = points.get(node.key);
      if (samples.some(p => p.x > rect.x && p.x < rect.x + width && p.y > rect.y && p.y < rect.y + height)) count++;
    }
  }
  return count;
}

// Count intersecting pairs, ignoring edges with a shared endpoint. Use a finer
// polyline than the layout search and an independent orientation test.
function crossingPairs(curves) {
  const side = (a, b, p) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
  function cross(u, v) {
    if (u.source === v.source || u.source === v.target || u.target === v.source || u.target === v.target) return false;
    for (let i = 1; i < u.path.length; i++) {
      const a = u.path[i - 1], b = u.path[i];
      for (let j = 1; j < v.path.length; j++) {
        const c = v.path[j - 1], d = v.path[j];
        if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
      }
    }
    return false;
  }
  let count = 0;
  for (let i = 0; i < curves.length; i++) for (let j = 0; j < i; j++) if (cross(curves[i], curves[j])) count++;
  return count;
}

for (const direction of ['vertical', 'horizontal']) {
  test(`mixed chains, cycle, hub and unlinked notes stay legible beyond 32 nodes (${direction})`, () => {
    const nodes = [folder(1), ...Array.from({ length: 5 }, (_, i) => folder(i + 2, 1)),
      ...Array.from({ length: 36 }, (_, i) => ({ ...note(i + 1), parentId: 2 + i % 5 }))];
    const chain = ids => ids.slice(1).map((id, i) => relation(ids[i], id));
    const links = [
      ...chain([1, 6, 11, 16, 21, 26]), ...chain([2, 3, 4, 5, 7, 2]),
      ...[12, 13, 14, 15, 17].map(id => relation(8, id)),
      ...chain([9, 10, 18, 19, 20, 22, 23, 24, 25, 27, 28]),
      relation(6, 7), relation(13, 22), relation(17, 26)
    ];
    const points = arrange(nodes, links, { direction });
    const curves = [];
    const hits = countCurveObstructions(nodes, links, points, direction, curves);
    const pairs = crossingPairs(curves);
    // v0.2.2 produced 24–25 obstructions and 67–68 intersecting pairs here.
    assert.ok(hits <= 14, `found ${hits} obstructions`);
    assert.ok(pairs <= 56, `found ${pairs} intersecting pairs`);
    assertSeparated(points);
  });
}

for (const direction of ['vertical', 'horizontal']) {
  test(`mixed folder and note relationships limit curves crossing unrelated cards (${direction})`, () => {
    const points = arrange(libraryNodes, libraryRelations, { direction });
    const obstructions = countCurveObstructions(libraryNodes, libraryRelations, points, direction);
    assert.ok(obstructions <= 3, `expected at most 3 curve/node obstructions, found ${obstructions}`);
    assertSeparated(points);
  });
}

test('adding disconnected notes preserves the geometry of a small mixed component on a larger canvas', () => {
  const nodes = [folder(1), ...Array.from({ length: 10 }, (_, i) => folder(i + 2, 1)),
    ...Array.from({ length: 20 }, (_, i) => ({ ...note(i + 1), parentId: 2 + i % 10 }))];
  const links = Array.from({ length: 10 }, (_, i) => relation(i + 1, i + 11));
  const first = arrange(nodes, links), expanded = arrange([...nodes, note(101), note(102)], links);
  const anchor = nodes[0].key;
  for (const node of nodes) for (const axis of ['x', 'y']) {
    const relative = points => points.get(node.key)[axis] - points.get(anchor)[axis];
    assert.ok(Math.abs(relative(first) - relative(expanded)) < 1e-7);
  }
});

test('mixed-library refinement keeps deterministic inputs and normalized direction transposition', () => {
  const original = structuredClone({ nodes: libraryNodes, relations: libraryRelations });
  const reversed = libraryRelations.toReversed().map(edge => relation(edge.targetId, edge.sourceId));
  const vertical = arrange(libraryNodes, libraryRelations);
  assert.deepEqual(arrange(libraryNodes.toReversed(), [...reversed, ...libraryRelations]), vertical);
  const horizontal = arrange(libraryNodes, libraryRelations, { direction: 'horizontal' });
  for (const [key, point] of horizontal) {
    assert.ok(Math.abs(point.x / 264 - vertical.get(key).y / 136) < 1e-8);
    assert.ok(Math.abs(point.y / 136 - vertical.get(key).x / 264) < 1e-8);
  }
  assert.deepEqual({ nodes: libraryNodes, relations: libraryRelations }, original);
  assertSeparated(vertical);
  assertSeparated(horizontal);
});
