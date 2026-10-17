const directions = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const cellKey = point => `${point.x},${point.y}`;
const distance = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

function spiral(count) {
  const points = [{ x: 0, y: 0 }];
  let x = 0, y = 0, length = 1, side = 0;
  while (points.length < count) {
    for (let repeat = 0; repeat < 2 && points.length < count; repeat++, side++) {
      const [dx, dy] = directions[side % 4];
      for (let step = 0; step < length && points.length < count; step++) points.push({ x: x += dx, y: y += dy });
    }
    length++;
  }
  return points;
}

function improve(order, points, neighbors) {
  const occupied = new Map([...points].map(([id, point]) => [cellKey(point), id]));
  function swapCost(a, b) {
    const from = points.get(a), to = points.get(b);
    let change = 0;
    for (const [other, weight] of neighbors.get(a)) if (other !== b) change += weight * (distance(to, points.get(other)) - distance(from, points.get(other)));
    for (const [other, weight] of neighbors.get(b)) if (other !== a) change += weight * (distance(from, points.get(other)) - distance(to, points.get(other)));
    return change;
  }
  // A fixed number of local swaps shortens real edges without an ongoing simulation.
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    for (const id of order) {
      const point = points.get(id);
      let best = null, bestCost = 0;
      for (const [dx, dy] of directions) {
        const candidate = occupied.get(`${point.x + dx},${point.y + dy}`);
        if (candidate === undefined) continue;
        const cost = swapCost(id, candidate);
        if (cost < bestCost) { best = candidate; bestCost = cost; }
      }
      if (best !== null) {
        const other = points.get(best);
        points.set(id, other); points.set(best, point);
        occupied.set(cellKey(point), best); occupied.set(cellKey(other), id);
        changed = true;
      }
    }
    if (!changed) break;
  }
}

export function arrangeRelatedNodes(items, relations, { direction = 'vertical', nodeWidth = 212, nodeHeight = 76 } = {}) {
  const compare = (a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0)
    || (a.position ?? 0) - (b.position ?? 0) || a.itemId - b.itemId || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  const nodes = new Map([...items].sort(compare).map(node => [node.key, node]));
  const neighbors = new Map([...nodes.keys()].map(id => [id, new Map()]));
  function edge(a, b, weight) {
    if (a === b || !nodes.has(a) || !nodes.has(b)) return;
    neighbors.get(a).set(b, weight); neighbors.get(b).set(a, weight);
  }
  for (const node of nodes.values()) if (node.parentId != null) edge(node.key, `folder:${node.parentId}`, 1);
  for (const relation of relations) edge(`note:${relation.sourceId}`, `note:${relation.targetId}`, 3);
  const degree = new Map([...neighbors].map(([id, edges]) => [id, [...edges.values()].reduce((sum, weight) => sum + weight, 0)]));
  const strongest = (a, b) => degree.get(b) - degree.get(a) || compare(nodes.get(a), nodes.get(b));
  const adjacent = new Map([...neighbors].map(([id, edges]) => [id, [...edges.keys()].sort((a, b) => edges.get(b) - edges.get(a) || strongest(a, b))]));
  const visited = new Set(), blocks = [];
  for (const start of nodes.keys()) {
    if (visited.has(start)) continue;
    const component = [start]; visited.add(start);
    for (let index = 0; index < component.length; index++) for (const neighbor of adjacent.get(component[index])) {
      if (!visited.has(neighbor)) { visited.add(neighbor); component.push(neighbor); }
    }
    component.sort(strongest);
    const order = [component[0]], queued = new Set(order);
    for (let index = 0; index < order.length; index++) for (const neighbor of adjacent.get(order[index])) {
      if (!queued.has(neighbor)) { queued.add(neighbor); order.push(neighbor); }
    }
    const cells = spiral(order.length);
    const points = new Map(order.map((id, index) => [id, cells[index]]));
    improve(order, points, neighbors);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const point of points.values()) {
      minX = Math.min(minX, point.x); minY = Math.min(minY, point.y);
      maxX = Math.max(maxX, point.x); maxY = Math.max(maxY, point.y);
    }
    for (const point of points.values()) { point.x -= minX; point.y -= minY; }
    const first = component.reduce((a, b) => compare(nodes.get(a), nodes.get(b)) <= 0 ? a : b);
    blocks.push({ points, width: maxX - minX + 1, height: maxY - minY + 1, first: nodes.get(first) });
  }
  blocks.sort((a, b) => b.points.size - a.points.size || compare(a.first, b.first));
  const area = blocks.reduce((sum, block) => sum + (block.width + 2) * (block.height + 2), 0);
  let columns = Math.max(1, Math.ceil(Math.sqrt(area)));
  for (const block of blocks) columns = Math.max(columns, block.width);
  const packed = new Map();
  let x = 0, y = 0, shelfHeight = 0, maxX = 0, maxY = 0;
  for (const block of blocks) {
    if (x && x + block.width > columns) { x = 0; y += shelfHeight + 2; shelfHeight = 0; }
    for (const [id, point] of block.points) packed.set(id, { x: x + point.x, y: y + point.y });
    maxX = Math.max(maxX, x + block.width - 1); maxY = Math.max(maxY, y + block.height - 1);
    x += block.width + 2; shelfHeight = Math.max(shelfHeight, block.height);
  }
  // Each node owns a different grid cell; no clamping can collapse distinct cells.
  const result = new Map();
  for (const [id, point] of packed) {
    const cross = point.x - maxX / 2, main = point.y - maxY / 2;
    result.set(id, direction === 'horizontal'
      ? { x: main * (nodeWidth + 52), y: cross * (nodeHeight + 60) }
      : { x: cross * (nodeWidth + 52), y: main * (nodeHeight + 60) });
  }
  return result;
}
