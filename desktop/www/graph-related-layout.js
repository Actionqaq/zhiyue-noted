const TAU = Math.PI * 2;
const compare = (a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0)
  || (a.position ?? 0) - (b.position ?? 0) || a.itemId - b.itemId || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

function components(ids, neighbors) {
  const visited = new Set(), result = [];
  for (const start of ids) {
    if (visited.has(start)) continue;
    const group = [start]; visited.add(start);
    for (let i = 0; i < group.length; i++) for (const next of neighbors[group[i]].keys()) {
      if (!visited.has(next)) { visited.add(next); group.push(next); }
    }
    result.push(group.sort((a, b) => a - b));
  }
  return result.sort((a, b) => b.length - a.length || a[0] - b[0]);
}

function centered(points) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of points.values()) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
  let radius = 0;
  for (const p of points.values()) { p.x -= (minX + maxX) / 2; p.y -= (minY + maxY) / 2; radius = Math.max(radius, Math.hypot(p.x, p.y)); }
  return { points, radius: radius + .75 };
}

// Separate groups occupy free space around one another, not rows of grid cells.
function radialGroups(groups) {
  const result = new Map();
  if (!groups.length) return result;
  const gap = groups.every(group => group.points.size === 1) ? .4 : 1.1;
  groups.sort((a, b) => b.radius - a.radius);
  for (const [id, point] of groups[0].points) result.set(id, { ...point });
  let inside = groups[0].radius, index = 1;
  while (index < groups.length) {
    const largest = groups[index].radius, radius = inside + largest + gap * 2 + .2;
    let angle = -Math.PI / 2, used = 0;
    while (index < groups.length) {
      const group = groups[index], arc = 2 * Math.asin(Math.min(1, (group.radius + gap) / radius));
      if (used && used + arc > TAU) break;
      const x = Math.cos(angle + arc / 2) * radius, y = Math.sin(angle + arc / 2) * radius;
      for (const [id, p] of group.points) result.set(id, { x: p.x + x, y: p.y + y });
      angle += arc; used += arc; index++;
    }
    inside = radius + largest;
  }
  return result;
}

// Pack disconnected components by their card footprints. A long thin chain can
// share a shelf with other components without reserving an empty circular halo.
function packComponents(groups) {
  const gap = .75;
  const boxes = groups.map(({ points }) => {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of points.values()) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    }
    return { points, minX, minY, width: maxX - minX + 1, height: maxY - minY + 1 };
  }).sort((a, b) => b.height - a.height || b.width - a.width);
  const area = boxes.reduce((sum, box) => sum + (box.width + gap) * (box.height + gap), 0);
  const shelves = [], targetWidth = Math.sqrt(area);
  const result = new Map();
  let totalHeight = 0;
  for (const box of boxes) {
    let shelf = shelves.find(row => row.used + box.width <= targetWidth);
    if (!shelf) {
      shelf = { y: totalHeight, used: 0 }; shelves.push(shelf);
      totalHeight += box.height + gap;
    }
    for (const [id, point] of box.points) result.set(id, {
      x: shelf.used + point.x - box.minX,
      y: shelf.y + point.y - box.minY
    });
    shelf.used += box.width + gap;
  }
  return result;
}

function shortChain(ids, related) {
  if (ids.length > 32 || ids.some(id => related[id].size > 2)) return null;
  const start = ids.find(id => related[id].size === 1);
  if (start === undefined) return null;
  const points = new Map();
  let previous, id = start;
  while (id !== undefined) {
    points.set(id, { x: points.size * 1.05, y: 0 });
    const next = [...related[id].keys()].find(other => other !== previous);
    previous = id; id = next;
  }
  return points.size === ids.length ? points : null;
}

// With only membership edges, keep parent and child on the sides used by their
// output and input ports. Place siblings in tree order and center each parent.
function folderTree(ids, nodes, neighbors, nodeWidth, nodeHeight) {
  const root = ids.find(id => ![...neighbors[id].keys()].some(other =>
    nodes[other].kind === 'folder' && nodes[other].itemId === nodes[id].parentId));
  if (root === undefined) return null;
  const order = [], stack = [root], depth = new Map([[root, 0]]), children = new Map();
  let maxDepth = 0;
  while (stack.length) {
    const id = stack.pop(), branch = [...neighbors[id].keys()].filter(other => !depth.has(other));
    order.push(id); children.set(id, branch);
    for (const child of branch.toReversed()) {
      depth.set(child, depth.get(id) + 1); stack.push(child);
      maxDepth = Math.max(maxDepth, depth.get(child));
    }
  }
  const points = new Map();
  let leaf = 0;
  for (const id of order.toReversed()) {
    const branch = children.get(id);
    const x = branch.length ? (points.get(branch[0]).x + points.get(branch.at(-1)).x) / 2 : -(leaf++);
    points.set(id, { x, y: depth.get(id) * 1.25 });
  }
  const maxGap = Math.max(nodeWidth + 52, nodeHeight + 60);
  if (Math.max(leaf - 1, maxDepth * 1.25) * maxGap > 195000) return null;
  return points;
}

function radialSeed(ids, neighbors) {
  if (ids.length > 2 && ids.every(id => neighbors[id].size === 2)) {
    const order = [ids[0]], seen = new Set(order);
    while (order.length < ids.length) {
      const next = [...neighbors[order.at(-1)].keys()].find(id => !seen.has(id));
      order.push(next); seen.add(next);
    }
    const radius = Math.max(1.5, ids.length * 1.45 / TAU);
    return centered(new Map(order.map((id, i) => [id, { x: Math.cos(TAU * i / order.length) * radius, y: Math.sin(TAU * i / order.length) * radius }])));
  }
  function walk(start) {
    const order = [start], parent = new Map([[start, null]]);
    for (let i = 0; i < order.length; i++) for (const next of neighbors[order[i]].keys()) {
      if (!parent.has(next)) { parent.set(next, order[i]); order.push(next); }
    }
    return { order, parent };
  }
  let root = ids.reduce((a, b) => neighbors[b].size > neighbors[a].size ? b : a);
  // A path starts at its middle; a hub starts at its most connected note.
  if (neighbors[root].size <= 2 && ids.length > 2) {
    const a = walk(ids[0]).order.at(-1), traversal = walk(a), path = [];
    for (let id = traversal.order.at(-1); id != null; id = traversal.parent.get(id)) path.push(id);
    root = path[Math.floor(path.length / 2)];
  }
  const { order, parent } = walk(root), children = new Map(order.map(id => [id, []]));
  for (const id of order.slice(1)) children.get(parent.get(id)).push(id);
  const leaves = new Map();
  for (const id of order.toReversed()) leaves.set(id, Math.max(1, children.get(id).reduce((sum, child) => sum + leaves.get(child), 0)));
  const points = new Map([[root, { x: 0, y: 0 }]]), sectors = new Map([[root, { start: -Math.PI / 2, span: TAU, depth: 0 }]]);
  for (const id of order) {
    const sector = sectors.get(id); let start = sector.start;
    for (const child of children.get(id)) {
      const span = sector.span * leaves.get(child) / leaves.get(id), depth = sector.depth + 1;
      // Long branches bend gradually instead of growing beyond the saved-coordinate limit.
      const turn = Math.sqrt(Math.max(0, depth - 12) + 16) - 4;
      const angle = start + span / 2 + turn * 1.2, radius = depth <= 12 ? depth * 1.8 : 21.6 + turn * 3;
      points.set(child, { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius });
      sectors.set(child, { start, span, depth }); start += span;
    }
  }
  return centered(points);
}

function relax(points, edges) {
  const ids = [...points.keys()].sort((a, b) => a - b), n = ids.length;
  if (n < 2) return;
  const index = new Map(ids.map((id, i) => [id, i]));
  const xy = ids.map(id => points.get(id)), forces = ids.map(() => ({ x: 0, y: 0 }));
  const links = edges.map(([a, b, strength]) => [index.get(a), index.get(b), strength]);
  const gravity = .02 / Math.max(1, Math.sqrt(n / 64));
  // Bounded, deterministic calculation: the canvas is still after the transition.
  const passes = Math.max(40, Math.min(150, Math.floor(90000 / (n + links.length))));
  for (let pass = 0; pass < passes; pass++) {
    // Gentle gravity limits empty space without forcing nodes into a bounding box.
    for (let i = 0; i < n; i++) { forces[i].x = -xy[i].x * gravity; forces[i].y = -xy[i].y * gravity; }
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      let dx = xy[j].x - xy[i].x, dy = xy[j].y - xy[i].y, d2 = dx * dx + dy * dy;
      if (d2 < .0001) { const angle = (i * 17 + j * 31) * 2.399963; dx = Math.cos(angle) * .01; dy = Math.sin(angle) * .01; d2 = .0001; }
      const distance = Math.sqrt(d2), push = .15 / Math.max(.1, d2);
      const x = dx / distance * push, y = dy / distance * push;
      forces[i].x -= x; forces[i].y -= y; forces[j].x += x; forces[j].y += y;
    }
    for (const [a, b, strength] of links) {
      const dx = xy[b].x - xy[a].x, dy = xy[b].y - xy[a].y, distance = Math.hypot(dx, dy) || .01;
      const pull = (distance - 1.25) * strength * .14;
      const x = dx / distance * pull, y = dy / distance * pull;
      forces[a].x += x; forces[a].y += y; forces[b].x -= x; forces[b].y -= y;
    }
    const limit = .45 * (1 - pass / passes) + .015;
    for (let i = 0; i < n; i++) {
      const f = forces[i], length = Math.hypot(f.x, f.y), scale = length > limit ? limit / length : 1;
      xy[i].x += f.x * scale; xy[i].y += f.y * scale;
    }
  }
}

// Resolve the rectangles themselves; force convergence alone cannot guarantee gaps.
function separate(points, order) {
  const buckets = new Map();
  const stepSize = points.size > 128 ? .45 : .18;
  function free(p) {
    const x = Math.floor(p.x), y = Math.floor(p.y);
    for (let dx = -1; dx <= 1; dx++) {
      const column = buckets.get(x + dx);
      if (!column) continue;
      for (let dy = -1; dy <= 1; dy++) {
        for (const other of column.get(y + dy) || []) {
          if (Math.abs(p.x - other.x) < 1.001 && Math.abs(p.y - other.y) < 1.001) return false;
        }
      }
    }
    return true;
  }
  for (const id of order) {
    const origin = points.get(id); let point = origin;
    for (let ring = 1; !free(point); ring++) {
      const radius = ring * stepSize, count = Math.ceil(TAU * radius / stepSize);
      for (let step = 0; step < count; step++) {
        const angle = TAU * step / count + id * 2.399963;
        const candidate = { x: origin.x + Math.cos(angle) * radius, y: origin.y + Math.sin(angle) * radius };
        if (free(candidate)) { point = candidate; break; }
      }
    }
    points.set(id, point);
    const x = Math.floor(point.x), y = Math.floor(point.y);
    if (!buckets.has(x)) buckets.set(x, new Map());
    const column = buckets.get(x);
    if (!column.has(y)) column.set(y, []);
    column.get(y).push(point);
  }
}

// Small canvases only: exchange occupied positions without enlarging their bounds.
// Larger graphs keep the fast force layout; this extra search is capped at two swaps.
function refinePositions(points, edges, nodes, nodeWidth, nodeHeight) {
  const ids = [...points.keys()].sort((a, b) => a - b);
  if (ids.length < 3 || ids.length > 32 || edges.length > 64 || !edges.some(([, , strength]) => strength === 1) || !ids.some(id => nodes[id].kind === 'folder')) return;
  const local = new Map(ids.map((id, index) => [id, index]));
  const links = edges.map(([a, b, strength]) => {
    // The weak edge is undirected in the force model, but the rendered arrow is parent -> child.
    if (strength < 1 && nodes[a].parentId === nodes[b].itemId && nodes[b].kind === 'folder') [a, b] = [b, a];
    return { a: local.get(a), b: local.get(b), related: strength === 1 };
  });
  const width = nodeWidth, height = nodeHeight, gapX = width + 52, gapY = height + 60;
  const positions = [
    ids.map(id => ({ x: points.get(id).x * gapX, y: points.get(id).y * gapY })),
    ids.map(id => ({ x: points.get(id).y * gapX, y: points.get(id).x * gapY }))
  ];

  function segmentIntersects(a, b, box) {
    let enter = 0, leave = 1;
    for (const axis of ['x', 'y']) {
      const delta = b[axis] - a[axis], min = box[axis], max = min + (axis === 'x' ? width : height);
      if (delta === 0) { if (a[axis] < min || a[axis] > max) return false; continue; }
      const first = (min - a[axis]) / delta, last = (max - a[axis]) / delta;
      enter = Math.max(enter, Math.min(first, last)); leave = Math.min(leave, Math.max(first, last));
      if (enter > leave) return false;
    }
    return true;
  }
  function intersects(curve, box) {
    if (curve.maxX < box.x || curve.minX > box.x + width || curve.maxY < box.y || curve.minY > box.y + height) return false;
    for (let i = 1; i < curve.samples.length; i++) if (segmentIntersects(curve.samples[i - 1], curve.samples[i], box)) return true;
    return false;
  }
  function trace(link, positions, horizontal) {
    const a = positions[link.a], b = positions[link.b];
    let from, to, side;
    if (!link.related) {
      from = horizontal ? { x: a.x + width, y: a.y + height / 2 } : { x: a.x + width / 2, y: a.y + height };
      to = horizontal ? { x: b.x, y: b.y + height / 2 } : { x: b.x + width / 2, y: b.y };
      side = horizontal ? 'right' : 'bottom';
    } else {
      const forward = horizontal ? a.y <= b.y : a.x <= b.x;
      side = horizontal ? (forward ? 'bottom' : 'top') : (forward ? 'right' : 'left');
      from = horizontal ? { x: a.x + width / 2, y: a.y + (forward ? height : 0) } : { x: a.x + (forward ? width : 0), y: a.y + height / 2 };
      to = horizontal ? { x: b.x + width / 2, y: b.y + (forward ? 0 : height) } : { x: b.x + (forward ? 0 : width), y: b.y + height / 2 };
    }
    // Match graph.js port selection and curvePath; 24 chords approximate its cubic.
    const vertical = side === 'top' || side === 'bottom', sign = side === 'top' || side === 'left' ? -1 : 1;
    const distance = Math.min(180, Math.max(vertical ? 40 : 55, Math.abs(vertical ? to.y - from.y : to.x - from.x) * .45));
    const control1 = { x: from.x + (vertical ? 0 : sign * distance), y: from.y + (vertical ? sign * distance : 0) };
    const control2 = { x: to.x - (vertical ? 0 : sign * distance), y: to.y - (vertical ? sign * distance : 0) };
    const samples = []; let length = 0;
    for (let step = 0; step <= 24; step++) {
      const t = step / 24, u = 1 - t;
      const point = {
        x: u ** 3 * from.x + 3 * u * u * t * control1.x + 3 * u * t * t * control2.x + t ** 3 * to.x,
        y: u ** 3 * from.y + 3 * u * u * t * control1.y + 3 * u * t * t * control2.y + t ** 3 * to.y
      };
      if (step) length += Math.hypot(point.x - samples[step - 1].x, point.y - samples[step - 1].y);
      samples.push(point);
    }
    return { samples, length,
      minX: Math.min(from.x, control1.x, control2.x, to.x), maxX: Math.max(from.x, control1.x, control2.x, to.x),
      minY: Math.min(from.y, control1.y, control2.y, to.y), maxY: Math.max(from.y, control1.y, control2.y, to.y) };
  }
  function cache() {
    return positions.map((positions, direction) => links.map(link => {
      const curve = trace(link, positions, direction === 1);
      curve.hits = positions.map((box, index) => index !== link.a && index !== link.b && intersects(curve, box));
      curve.count = curve.hits.filter(Boolean).length;
      return curve;
    }));
  }
  function totals(curves) {
    return curves.map(curves => curves.reduce((score, curve, index) => {
      score.hits += curve.count; score.length += curve.length;
      if (links[index].related) { score.related += curve.count; score.relatedLength += curve.length; }
      return score;
    }, { hits: 0, related: 0, length: 0, relatedLength: 0 }));
  }
  function swap(a, b) {
    for (const positionsForDirection of positions) [positionsForDirection[a], positionsForDirection[b]] = [positionsForDirection[b], positionsForDirection[a]];
  }

  let curves = cache(), current = totals(curves);
  const original = current;
  if (current.every(score => score.hits === 0)) return;
  for (let round = 0; round < 2; round++) {
    let best = null;
    for (let a = 0; a < ids.length; a++) for (let b = a + 1; b < ids.length; b++) {
      if (nodes[ids[a]].kind !== 'folder' && nodes[ids[b]].kind !== 'folder') continue;
      const scores = current.map(score => ({ ...score }));
      swap(a, b);
      for (let direction = 0; direction < 2; direction++) {
        const shown = positions[direction];
        for (let index = 0; index < links.length; index++) {
          const link = links[index], old = curves[direction][index];
          let hitChange, lengthChange = 0;
          if (link.a === a || link.a === b || link.b === a || link.b === b) {
            const next = trace(link, shown, direction === 1); let count = 0;
            for (let k = 0; k < ids.length; k++) if (k !== link.a && k !== link.b && intersects(next, shown[k])) count++;
            hitChange = count - old.count; lengthChange = next.length - old.length;
          } else {
            hitChange = Number(intersects(old, shown[a])) + Number(intersects(old, shown[b])) - Number(old.hits[a]) - Number(old.hits[b]);
          }
          scores[direction].hits += hitChange; scores[direction].length += lengthChange;
          if (link.related) { scores[direction].related += hitChange; scores[direction].relatedLength += lengthChange; }
        }
      }
      swap(a, b);
      // Neither orientation may become more obstructed. Keep association groups compact.
      if (scores.some((score, direction) => score.hits > current[direction].hits || score.related > original[direction].related
        || score.length > original[direction].length * 1.1 || score.relatedLength > original[direction].relatedLength * 1.05)) continue;
      const hits = scores[0].hits + scores[1].hits, length = scores[0].length + scores[1].length;
      if (hits >= current[0].hits + current[1].hits) continue;
      if (!best || hits < best.hits || (hits === best.hits && length < best.length)) best = { a, b, hits, length };
    }
    if (!best) break;
    swap(best.a, best.b);
    const before = points.get(ids[best.a]); points.set(ids[best.a], points.get(ids[best.b])); points.set(ids[best.b], before);
    curves = cache(); current = totals(curves);
    if (current.every(score => score.hits === 0)) break;
  }
}

export function arrangeRelatedNodes(items, relations, { direction = 'vertical', nodeWidth = 212, nodeHeight = 76 } = {}) {
  const nodes = [...items].sort(compare), ids = nodes.map((_, i) => i), byKey = new Map(nodes.map((node, i) => [node.key, i]));
  const neighbors = ids.map(() => new Map()), related = ids.map(() => new Map());
  function edge(a, b, weight) {
    if (a === undefined || b === undefined || a === b) return;
    neighbors[a].set(b, weight); neighbors[b].set(a, weight);
    if (weight === 1) { related[a].set(b, weight); related[b].set(a, weight); }
  }
  for (const node of nodes) if (node.parentId != null) edge(byKey.get(node.key), byKey.get(`folder:${node.parentId}`), .2);
  for (const relation of relations) edge(byKey.get(`note:${relation.sourceId}`), byKey.get(`note:${relation.targetId}`), 1);
  // Stable accumulation order also makes reversed/duplicate input edges identical.
  for (const list of [neighbors, related]) for (let i = 0; i < list.length; i++) list[i] = new Map([...list[i]].sort((a, b) => a[0] - b[0]));
  const groups = components(ids, neighbors).map(component => {
    const edges = component.flatMap(a => [...neighbors[a]].filter(([b]) => a < b).map(([b, weight]) => [a, b, weight]));
    const hierarchyOnly = edges.length && edges.every(([, , weight]) => weight < 1);
    if (hierarchyOnly) {
      const tree = folderTree(component, nodes, neighbors, nodeWidth, nodeHeight);
      if (tree) return centered(tree);
    } else if (edges.every(([, , weight]) => weight === 1)) {
      const chain = shortChain(component, related);
      if (chain) return centered(chain);
    } else {
      // A folder canvas often contains exactly one note chain. Its membership
      // edges can fan out from above without bending the chain back on itself.
      const [folder, ...notes] = component;
      if (nodes[folder].kind === 'folder' && notes.every(id => nodes[id].kind === 'note' && nodes[id].parentId === nodes[folder].itemId)) {
        const chain = shortChain(notes, related);
        if (chain) {
          chain.set(folder, { x: (notes.length - 1) * 1.05 / 2, y: -1.25 });
          return centered(chain);
        }
      }
    }
    const points = radialGroups(components(component, related).map(group => radialSeed(group, related)));
    relax(points, edges);
    separate(points, [...component].sort((a, b) => related[b].size - related[a].size || a - b));
    refinePositions(points, edges, nodes, nodeWidth, nodeHeight);
    return centered(points);
  });
  const packed = packComponents(groups);
  if (packed.size) centered(packed);
  return new Map(ids.map(id => {
    const point = packed.get(id), x = direction === 'horizontal' ? point.y : point.x, y = direction === 'horizontal' ? point.x : point.y;
    return [nodes[id].key, { x: x * (nodeWidth + 52), y: y * (nodeHeight + 60) }];
  }));
}
