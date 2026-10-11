import { request } from './bridge.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const NODE_WIDTH = 212;
const NODE_HEIGHT = 76;
let graphNumber = 0;

function element(tag, className, text) {
  const result = document.createElement(tag);
  if (className) result.className = className;
  if (text !== undefined) result.textContent = text;
  return result;
}

function svgElement(tag, attributes = {}) {
  const result = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attributes)) result.setAttribute(name, value);
  return result;
}

function key(kind, id) { return `${kind}:${id}`; }
function validId(id) { return Number.isSafeInteger(id) && id > 0; }
function samePoint(a, b) { return a && b && a.x === b.x && a.y === b.y; }
function bounded(value) { return Math.max(-100000, Math.min(100000, Math.round(value))); }

export function createGraphView(container, options = {}) {
  const { onOpenNote = () => {}, onEditNote = () => {}, onChanged = async () => {}, onMessage = () => {} } = options;
  const markerId = `graph-arrow-${++graphNumber}`;
  const root = element('section', 'knowledge-graph');
  root.setAttribute('aria-label', '笔记关系视图');
  root.hidden = true;
  const toolbar = element('div', 'graph-toolbar');
  const intro = element('div', 'graph-intro');
  intro.append(element('h2', '', '让知识彼此相连'), element('p', '', '拖动文件调整位置，双击笔记打开正文，右键编辑属性。'));
  const tools = element('div', 'graph-tools');
  function tool(text, title, action) {
    const button = element('button', 'graph-tool', text);
    button.type = 'button';
    button.title = title;
    button.addEventListener('click', action);
    tools.append(button);
    return button;
  }
  const arrangeButton = tool('按层级整理', '重新排列节点，并保存新的位置', arrangeAndSave);
  const fitButton = tool('显示全部', '让所有文件和文件夹进入视野', fitToView);
  tool('−', '缩小视图', () => zoomAtCenter(1 / 1.2));
  const zoomLabel = element('span', 'graph-zoom', '100%');
  tools.append(zoomLabel);
  tool('+', '放大视图', () => zoomAtCenter(1.2));
  const reloadButton = tool('重新读取', '重新读取文件、关系与已保存的位置', refreshWorkspace);
  toolbar.append(intro, tools);
  const legend = element('div', 'graph-legend');
  legend.append(element('span', 'graph-hierarchy-key', '实线箭头 · 文件夹归属'), element('span', 'graph-related-key', '虚线 · 相关笔记'));
  const help = element('p', 'graph-help', '从文件夹下方“子项”连接点连到目标上方“归属”；从笔记侧面的“关联”点连接另一篇笔记。也可以依次点击两个连接点。');
  const stage = element('div', 'graph-stage');
  stage.tabIndex = 0;
  stage.setAttribute('aria-label', '关系画布；拖动空白处平移，滚轮缩放，Escape 取消连线');
  const world = element('div', 'graph-world');
  const svg = svgElement('svg', { class: 'graph-lines', width: 1, height: 1, 'aria-hidden': 'true' });
  const defs = svgElement('defs');
  const marker = svgElement('marker', { id: markerId, markerWidth: 8, markerHeight: 8, refX: 7, refY: 4, orient: 'auto', markerUnits: 'strokeWidth' });
  marker.append(svgElement('path', { d: 'M 0 0 L 8 4 L 0 8 z', fill: '#78897e' }));
  defs.append(marker);
  const edgeLayer = svgElement('g');
  const preview = svgElement('path', { class: 'graph-connection-preview', d: '' });
  svg.append(defs, edgeLayer, preview);
  const nodesLayer = element('div', 'graph-nodes');
  world.append(svg, nodesLayer);
  const empty = element('div', 'graph-empty', '创建文件夹或笔记后，它们会出现在这里。');
  stage.append(world, empty);
  const footer = element('div', 'graph-footer');
  const status = element('p', 'graph-status', '位置会保存在本机。');
  status.setAttribute('role', 'status');
  const retryButton = element('button', 'graph-tool', '保存待保存的位置');
  retryButton.type = 'button';
  retryButton.hidden = true;
  retryButton.addEventListener('click', () => savePositions());
  const selectedText = element('span', 'graph-selected-text');
  const removeButton = element('button', 'graph-tool graph-remove', '解除关系');
  removeButton.type = 'button';
  removeButton.hidden = true;
  removeButton.addEventListener('click', removeSelectedEdge);
  const cancelButton = element('button', 'graph-tool', '取消连线');
  cancelButton.type = 'button';
  cancelButton.hidden = true;
  cancelButton.addEventListener('click', cancelConnection);
  footer.append(status, retryButton, selectedText, removeButton, cancelButton);
  root.append(toolbar, legend, help, stage, footer);
  const contextMenu = element('div', 'graph-context-menu');
  contextMenu.hidden = true;
  contextMenu.setAttribute('role', 'menu');
  contextMenu.setAttribute('aria-label', '笔记操作');
  const editProperties = element('button', 'graph-context-action', '编辑属性');
  editProperties.type = 'button';
  editProperties.setAttribute('role', 'menuitem');
  contextMenu.append(editProperties);
  root.append(contextMenu);
  container.append(root);

  let cards = [];
  let chapters = [];
  let nodes = new Map();
  let positions = new Map();
  let dirtyPositions = new Map();
  let relations = [];
  let selectedEdge = null;
  let connection = null;
  let gesture = null;
  let visible = false;
  let disposed = false;
  let layoutReady = false;
  let relationsReady = false;
  let loading = false;
  let mutating = false;
  let saving = false;
  let readSequence = 0;
  let positionRevision = 0;
  let view = { x: 50, y: 55, scale: 1 };
  let fitted = false;
  let suppressedClick = false;
  let edges = [];
  let contextNote = null;
  let contextTrigger = null;

  function closeContextMenu(restoreFocus = false) {
    const trigger = contextTrigger;
    contextMenu.hidden = true;
    contextNote = null;
    contextTrigger = null;
    if (restoreFocus && trigger?.isConnected) trigger.focus({ preventScroll: true });
  }

  function openContextMenu(node, trigger, x, y) {
    if (loading || mutating || saving || gesture) return;
    cancelConnection(false);
    contextNote = node.itemId;
    contextTrigger = trigger;
    contextMenu.hidden = false;
    const bounds = contextMenu.getBoundingClientRect();
    contextMenu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - bounds.width - 8))}px`;
    contextMenu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - bounds.height - 8))}px`;
    editProperties.focus({ preventScroll: true });
  }

  editProperties.addEventListener('click', () => {
    const id = contextNote;
    closeContextMenu(true);
    if (id !== null && !loading && !mutating && !saving) onEditNote(id);
  });
  contextMenu.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeContextMenu(true); }
    else if (event.key === 'Tab') closeContextMenu(true);
    else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) { event.preventDefault(); editProperties.focus(); }
  });
  function dismissContextMenu(event) {
    if (!contextMenu.hidden && !contextMenu.contains(event.target)) closeContextMenu();
  }
  function dismissOnViewportChange() { closeContextMenu(); }
  document.addEventListener('pointerdown', dismissContextMenu, true);
  document.addEventListener('scroll', dismissOnViewportChange, true);
  window.addEventListener('resize', dismissOnViewportChange);
  window.addEventListener('blur', dismissOnViewportChange);
  stage.addEventListener('contextmenu', event => {
    const item = event.target.closest('.graph-node-note');
    if (!item || !nodesLayer.contains(item)) return;
    event.preventDefault();
    const node = nodes.get(item.dataset.nodeKey);
    if (node) openContextMenu(node, item.querySelector('.graph-node-body'), event.clientX, event.clientY);
  });

  function message(text, isError = false) {
    if (disposed) return;
    status.textContent = text;
    status.classList.toggle('is-error', isError);
    onMessage(text, isError);
  }

  function controls() {
    arrangeButton.disabled = !layoutReady || loading || saving || mutating || !nodes.size;
    fitButton.disabled = !nodes.size;
    reloadButton.disabled = loading || mutating || saving;
    retryButton.hidden = !dirtyPositions.size;
    retryButton.disabled = !layoutReady || loading || saving || mutating;
    removeButton.disabled = mutating || saving || (selectedEdge?.type === 'related' && !relationsReady);
    root.classList.toggle('graph-busy', mutating);
    cancelButton.hidden = !connection;
  }

  function applyView() {
    world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
    zoomLabel.textContent = `${Math.round(view.scale * 100)}%`;
  }

  function graphPoint(clientX, clientY) {
    const box = stage.getBoundingClientRect();
    return { x: (clientX - box.left - view.x) / view.scale, y: (clientY - box.top - view.y) / view.scale };
  }

  function arrangePositions() {
    const children = new Map();
    const roots = [];
    for (const node of nodes.values()) {
      const parent = node.parentId == null ? null : key('folder', node.parentId);
      if (parent && nodes.has(parent) && parent !== node.key) {
        if (!children.has(parent)) children.set(parent, []);
        children.get(parent).push(node);
      } else roots.push(node);
    }
    const compare = (a, b) => a.kind.localeCompare(b.kind) || (a.position ?? 0) - (b.position ?? 0) || a.itemId - b.itemId;
    roots.sort(compare);
    for (const siblings of children.values()) siblings.sort(compare);
    const result = new Map();
    const visiting = new Set();
    let leaf = 0;
    function visit(node, depth) {
      if (visiting.has(node.key)) return null;
      visiting.add(node.key);
      const childPoints = (children.get(node.key) || []).map(child => visit(child, depth + 1)).filter(Boolean);
      const x = childPoints.length ? (childPoints[0].x + childPoints[childPoints.length - 1].x) / 2 : leaf++ * 264;
      const point = { x: bounded(x), y: bounded(depth * 170) };
      result.set(node.key, point);
      return point;
    }
    for (const node of roots) visit(node, 0);
    for (const node of nodes.values()) if (!visiting.has(node.key)) visit(node, 0);
    return result;
  }

  function fitToView() {
    if (!nodes.size || !stage.clientWidth || !stage.clientHeight) return;
    const points = [...nodes.keys()].map(id => positions.get(id)).filter(Boolean);
    const minX = Math.min(...points.map(p => p.x));
    const minY = Math.min(...points.map(p => p.y));
    const width = Math.max(...points.map(p => p.x)) - minX + NODE_WIDTH;
    const height = Math.max(...points.map(p => p.y)) - minY + NODE_HEIGHT;
    const scale = Math.max(.2, Math.min(1, (stage.clientWidth - 100) / width, (stage.clientHeight - 100) / height));
    view = { scale, x: (stage.clientWidth - width * scale) / 2 - minX * scale, y: (stage.clientHeight - height * scale) / 2 - minY * scale };
    fitted = true;
    applyView();
  }

  function zoomAt(factor, x, y) {
    const old = view.scale;
    const next = Math.max(.2, Math.min(2, old * factor));
    view.x = x - (x - view.x) * next / old;
    view.y = y - (y - view.y) * next / old;
    view.scale = next;
    applyView();
  }
  function zoomAtCenter(factor) { zoomAt(factor, stage.clientWidth / 2, stage.clientHeight / 2); }

  function portPoint(nodeKey, port) {
    const point = positions.get(nodeKey);
    if (!point) return { x: 0, y: 0 };
    if (port === 'out') return { x: point.x + NODE_WIDTH / 2, y: point.y + NODE_HEIGHT };
    if (port === 'in') return { x: point.x + NODE_WIDTH / 2, y: point.y };
    return { x: point.x + (port === 'left' ? 0 : NODE_WIDTH), y: point.y + NODE_HEIGHT / 2 };
  }

  function edgePath(edge) {
    if (edge.type === 'hierarchy') {
      const a = portPoint(edge.source, 'out');
      const b = portPoint(edge.target, 'in');
      const distance = Math.max(40, Math.abs(b.y - a.y) * .45);
      return `M ${a.x} ${a.y} C ${a.x} ${a.y + distance}, ${b.x} ${b.y - distance}, ${b.x} ${b.y}`;
    }
    const leftToRight = positions.get(edge.source).x <= positions.get(edge.target).x;
    const a = portPoint(edge.source, leftToRight ? 'right' : 'left');
    const b = portPoint(edge.target, leftToRight ? 'left' : 'right');
    const distance = Math.max(55, Math.abs(b.x - a.x) * .4);
    const direction = leftToRight ? 1 : -1;
    return `M ${a.x} ${a.y} C ${a.x + distance * direction} ${a.y}, ${b.x - distance * direction} ${b.y}, ${b.x} ${b.y}`;
  }

  function buildEdges() {
    const result = [];
    for (const node of nodes.values()) {
      const parent = key('folder', node.parentId);
      if (node.parentId != null && nodes.has(parent)) result.push({ id: `hierarchy:${node.key}`, type: 'hierarchy', source: parent, target: node.key });
    }
    for (const relation of relations) {
      const source = key('note', relation.sourceId);
      const target = key('note', relation.targetId);
      if (nodes.has(source) && nodes.has(target)) result.push({ id: `related:${Math.min(relation.sourceId, relation.targetId)}:${Math.max(relation.sourceId, relation.targetId)}`, type: 'related', source, target });
    }
    return result;
  }

  function selectEdge(edge) {
    cancelConnection(false);
    selectedEdge = edge;
    selectedText.textContent = edge ? `${nodes.get(edge.source)?.label} ${edge.type === 'related' ? '—' : '→'} ${nodes.get(edge.target)?.label}` : '';
    removeButton.hidden = !edge;
    removeButton.textContent = edge?.type === 'related' ? '解除笔记关联' : '移出当前文件夹';
    renderEdges();
    controls();
  }

  function renderEdges() {
    edges = buildEdges();
    if (selectedEdge && !edges.some(edge => edge.id === selectedEdge.id && edge.source === selectedEdge.source && edge.target === selectedEdge.target)) {
      selectedEdge = null;
      selectedText.textContent = '';
      removeButton.hidden = true;
    }
    edgeLayer.replaceChildren();
    for (const edge of edges) {
      const group = svgElement('g', { class: `graph-edge ${edge.type}${selectedEdge?.id === edge.id ? ' selected' : ''}` });
      const path = edgePath(edge);
      const hit = svgElement('path', { d: path, class: 'graph-edge-hit' });
      const line = svgElement('path', { d: path, class: 'graph-edge-visible' });
      if (edge.type === 'hierarchy') line.setAttribute('marker-end', `url(#${markerId})`);
      const title = svgElement('title');
      title.textContent = `${edge.type === 'hierarchy' ? '文件夹归属' : '相关笔记'}：${nodes.get(edge.source).label} ${edge.type === 'related' ? '—' : '→'} ${nodes.get(edge.target).label}；点击选择关系`;
      group.append(title, hit, line);
      group.addEventListener('click', event => { event.stopPropagation(); if (!mutating && !suppressedClick) selectEdge(edge); });
      edgeLayer.append(group);
    }
    drawPreview();
  }

  function drawPreview(point) {
    if (!connection) { preview.setAttribute('d', ''); return; }
    if (point) connection.point = point;
    const a = portPoint(connection.source, connection.port);
    const b = connection.point || { x: a.x + 36, y: a.y + 36 };
    preview.setAttribute('d', `M ${a.x} ${a.y} L ${b.x} ${b.y}`);
    preview.classList.toggle('related', connection.type === 'related');
  }

  function nodePort(node, port, text, title) {
    const button = element('button', `graph-port graph-port-${port}`, text);
    button.type = 'button';
    button.dataset.nodeKey = node.key;
    button.dataset.port = port;
    button.title = title;
    button.setAttribute('aria-label', `${node.label}：${title}`);
    button.addEventListener('pointerdown', event => {
      if (event.button !== 0 || gesture || loading || mutating || saving) return;
      event.stopPropagation();
      if (!connection && port !== 'in') beginConnection(node, port);
      gesture = { type: 'port', nodeKey: node.key, port, startX: event.clientX, startY: event.clientY, moved: false };
      button.setPointerCapture(event.pointerId);
    });
    button.addEventListener('click', event => {
      event.stopPropagation();
      if (suppressedClick || loading || mutating || saving) return;
      if (connection && !(connection.source === node.key && connection.port === port)) finishConnection(node, port);
      else if (!connection && port !== 'in') beginConnection(node, port);
      else if (!connection) message('先点击文件夹下方的“子项”连接点，再选择这个归属点。');
    });
    return button;
  }

  function renderNodes() {
    closeContextMenu();
    nodesLayer.replaceChildren();
    for (const node of nodes.values()) {
      const item = element('article', `graph-node graph-node-${node.kind}`);
      item.dataset.nodeKey = node.key;
      item.style.left = `${positions.get(node.key).x}px`;
      item.style.top = `${positions.get(node.key).y}px`;
      const header = element('button', 'graph-node-body');
      header.type = 'button';
      header.title = node.kind === 'note' ? `${node.label} · 双击打开，右键编辑属性，拖动调整位置` : `${node.label} · 拖动调整位置`;
      const icon = element('span', 'graph-node-icon', node.kind === 'folder' ? '▱' : '▤');
      icon.setAttribute('aria-hidden', 'true');
      const content = element('span', 'graph-node-content');
      content.append(element('span', 'graph-node-label', node.label), element('span', 'graph-node-meta', node.kind === 'folder' ? '文件夹' : (node.category || '笔记')));
      header.append(icon, content);
      header.addEventListener('pointerdown', event => {
        if (event.button !== 0 || gesture || loading || mutating || saving || connection) return;
        if (!layoutReady) { message('已保存的位置尚未读取成功，请先重新读取，避免覆盖原布局。', true); return; }
        event.stopPropagation();
        gesture = { type: 'node', nodeKey: node.key, startX: event.clientX, startY: event.clientY, origin: { ...positions.get(node.key) }, moved: false };
        header.setPointerCapture(event.pointerId);
      });
      header.addEventListener('click', event => {
        event.stopPropagation();
        if (suppressedClick || loading || mutating || saving) return;
        if (connection) finishConnection(node, connection.type === 'hierarchy' ? 'in' : 'right');
        else selectEdge(null);
      });
      header.addEventListener('dblclick', () => { if (node.kind === 'note' && !connection && !mutating) onOpenNote(node.itemId); });
      header.addEventListener('keydown', event => {
        if (node.kind === 'note' && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
          event.preventDefault();
          const bounds = header.getBoundingClientRect();
          openContextMenu(node, header, bounds.left + 20, bounds.top + 20);
        } else if (event.key === 'Enter' && node.kind === 'note' && !connection) { event.preventDefault(); onOpenNote(node.itemId); }
      });
      item.append(header, nodePort(node, 'in', '归属', '归属连接点：接受文件夹连线'));
      if (node.kind === 'folder') item.append(nodePort(node, 'out', '子项', '子项连接点：连接文件夹或笔记'));
      else {
        item.append(nodePort(node, 'left', '关联', '相关知识连接点：连接另一篇笔记'));
        item.append(nodePort(node, 'right', '关联', '相关知识连接点：连接另一篇笔记'));
      }
      nodesLayer.append(item);
    }
    empty.hidden = nodes.size > 0;
    controls();
  }

  function render() { renderNodes(); renderEdges(); applyView(); }

  function beginConnection(node, port) {
    const type = port === 'out' ? 'hierarchy' : 'related';
    if (type === 'related' && !relationsReady) { message('关联关系尚未读取成功，请先重新读取。', true); return; }
    selectedEdge = null;
    selectedText.textContent = '';
    removeButton.hidden = true;
    connection = { source: node.key, port, type };
    message(type === 'hierarchy' ? `从“${node.label}”连出：请选择子文件夹或笔记的“归属”点。` : `从“${node.label}”连出：请选择另一篇笔记的“关联”点。`);
    renderEdges();
    controls();
  }

  function cancelConnection(announce = true) {
    connection = null;
    preview.setAttribute('d', '');
    controls();
    if (announce) message('已取消连线。');
  }

  async function finishConnection(target, port) {
    if (!connection || loading || mutating || saving) return;
    const source = nodes.get(connection.source);
    const type = connection.type;
    if (!source || source.key === target.key) { message('不能将项目连接到自己。', true); return; }
    if (type === 'hierarchy' && (source.kind !== 'folder' || port !== 'in')) { message('归属连线需要从文件夹“子项”点连到目标的“归属”点。', true); return; }
    if (type === 'related' && (source.kind !== 'note' || target.kind !== 'note' || !['left', 'right'].includes(port))) { message('相关知识只能连接两篇笔记的侧面“关联”点。', true); return; }
    if (type === 'hierarchy' && target.kind === 'folder') {
      let ancestor = source;
      const seen = new Set();
      while (ancestor && !seen.has(ancestor.key)) {
        if (ancestor.key === target.key) { message('不能把文件夹放进自己的下级，这会形成循环。', true); return; }
        seen.add(ancestor.key);
        ancestor = ancestor.parentId == null ? null : nodes.get(key('folder', ancestor.parentId));
      }
    }
    cancelConnection(false);
    if (type === 'related') {
      await changeRelation(`/cards/${source.itemId}/relations/${target.itemId}`, 'PUT', null, 204, () => {
        if (!relations.some(r => (r.sourceId === source.itemId && r.targetId === target.itemId) || (r.sourceId === target.itemId && r.targetId === source.itemId))) relations.push({ sourceId: source.itemId, targetId: target.itemId });
      }, '笔记关联已保存。');
    } else if (target.kind === 'folder') {
      await changeRelation(`/chapters/${target.itemId}/placement`, 'PUT', { parentId: source.itemId, beforeId: null }, 200, () => { target.parentId = source.itemId; }, '文件夹归属已保存。');
    } else {
      await changeRelation(`/cards/${target.itemId}/chapter`, 'PUT', { chapterId: source.itemId }, 200, () => { target.parentId = source.itemId; }, '笔记已移入文件夹。');
    }
  }

  async function changeRelation(path, method, body, expectedStatus, apply, successText) {
    mutating = true;
    controls();
    try {
      let response;
      try {
        response = await request(path, { method, ...(body === null ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
      } catch {
        await readAfterUnknownWrite();
        message('未收到保存结果，已尝试重新读取，请查看关系后再决定是否重试。', true);
        return;
      }
      if (response.status !== expectedStatus) {
        const reason = response.status === 409 ? '该关系会形成循环或与现有数据冲突。' : response.status === 404 ? '其中一个文件或文件夹已不存在，请重新读取。' : '关系未能保存，请重新读取后重试。';
        message(reason, true);
        return;
      }
      apply();
      selectedEdge = null;
      selectedText.textContent = '';
      removeButton.hidden = true;
      renderEdges();
      try {
        const workspaceRefreshed = await onChanged();
        const refreshed = await loadRemote();
        if (workspaceRefreshed !== false && refreshed !== false) message(successText);
        else message('关系已保存，但重新读取失败。请点击“重新读取”。', true);
      }
      catch { message('关系已保存，但列表刷新失败，请重新读取。', true); }
    } finally { mutating = false; controls(); }
  }

  async function readAfterUnknownWrite() {
    try { await onChanged(); await loadRemote(); } catch { /* Keep the current view and the explicit uncertain-save message. */ }
  }

  async function refreshWorkspace() {
    if (mutating || saving || loading) return;
    try {
      const workspaceRefreshed = await onChanged();
      const refreshed = await loadRemote();
      if (workspaceRefreshed === false || refreshed === false) message('部分内容未能重新读取，当前画布已保留，请稍后重试。', true);
      else if (!dirtyPositions.size) message('文件与关系已重新读取。');
    } catch { message('未能重新读取，当前画布已保留，请稍后重试。', true); }
  }

  async function removeSelectedEdge() {
    if (!selectedEdge || mutating || saving) return;
    const edge = selectedEdge;
    const source = nodes.get(edge.source);
    const target = nodes.get(edge.target);
    if (!source || !target) return;
    if (edge.type === 'related') {
      await changeRelation(`/cards/${source.itemId}/relations/${target.itemId}`, 'DELETE', null, 204, () => {
        relations = relations.filter(r => !((r.sourceId === source.itemId && r.targetId === target.itemId) || (r.sourceId === target.itemId && r.targetId === source.itemId)));
      }, '已解除关联，两篇笔记都已保留。');
    } else {
      const path = target.kind === 'folder' ? `/chapters/${target.itemId}/placement` : `/cards/${target.itemId}/chapter`;
      const body = target.kind === 'folder' ? { parentId: null, beforeId: null } : { chapterId: null };
      await changeRelation(path, 'PUT', body, 200, () => { target.parentId = null; }, '已移到顶层，内容完整保留。');
    }
  }

  async function loadRemote() {
    if (!visible || disposed) return;
    const sequence = ++readSequence;
    loading = true;
    controls();
    const results = await Promise.allSettled([
      readArray('/note-relations'), readArray('/workspace-layout')
    ]);
    if (disposed || sequence !== readSequence) return;
    loading = false;
    if (results[0].status === 'fulfilled') {
      relations = results[0].value.filter(r => validId(r.sourceId) && validId(r.targetId) && r.sourceId !== r.targetId);
      relationsReady = true;
    } else relationsReady = false;
    if (results[1].status === 'fulfilled') {
      for (const item of results[1].value) {
        const itemKey = key(item.kind, item.itemId);
        if (nodes.has(itemKey) && !dirtyPositions.has(itemKey) && Number.isFinite(item.x) && Number.isFinite(item.y) && Math.abs(item.x) <= 100000 && Math.abs(item.y) <= 100000) positions.set(itemKey, { x: item.x, y: item.y });
      }
      layoutReady = true;
    } else layoutReady = false;
    render();
    if (!fitted && visible) fitToView();
    if (!layoutReady) message('布局读取失败，暂不保存位置，避免覆盖原布局。请点击“重新读取”。', true);
    else if (!relationsReady) message('笔记关联读取失败，显示的关联可能是上次结果。请重新读取后再编辑关联。', true);
    else if (dirtyPositions.size) message('可见位置尚未全部保存，可以点击“保存待保存的位置”重试。', true);
    return layoutReady && relationsReady;
  }

  async function readArray(path) {
    const response = await request(path);
    if (!response.ok) throw new Error(`读取失败：${response.status}`);
    const data = await response.json();
    if (!Array.isArray(data)) throw new Error('读取结果格式不正确');
    return data;
  }

  function markPosition(nodeKey, point) {
    positions.set(nodeKey, point);
    dirtyPositions.set(nodeKey, { ...point, revision: ++positionRevision });
  }

  async function savePositions() {
    if (disposed || loading || saving || mutating || !layoutReady || !dirtyPositions.size) return;
    const batch = [...dirtyPositions].filter(([nodeKey]) => nodes.has(nodeKey));
    const payload = batch.map(([nodeKey, point]) => ({ kind: nodes.get(nodeKey).kind, itemId: nodes.get(nodeKey).itemId, x: point.x, y: point.y }));
    if (!payload.length) return;
    saving = true;
    controls();
    let confirmed = false;
    try {
      try {
        const response = await request('/workspace-layout', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nodes: payload }) });
        confirmed = response.status === 204;
        if (!confirmed) message('位置未能保存，画布保留你的调整；请重新读取或点击保存重试。', true);
      } catch {
        try {
          const saved = await readArray('/workspace-layout');
          const stored = new Map(saved.map(item => [key(item.kind, item.itemId), item]));
          confirmed = payload.every(item => samePoint(stored.get(key(item.kind, item.itemId)), item));
        } catch { /* An unknown result must not trigger another write automatically. */ }
        if (!confirmed) message('未收到位置保存结果。已保留画布位置；可重新读取后再决定是否重试。', true);
      }
      if (confirmed) {
        for (const [nodeKey, point] of batch) if (dirtyPositions.get(nodeKey)?.revision === point.revision) dirtyPositions.delete(nodeKey);
        message('');
      }
    } finally { saving = false; controls(); }
  }

  async function arrangeAndSave() {
    if (!layoutReady || loading || saving || mutating) return;
    cancelConnection(false);
    for (const [nodeKey, point] of arrangePositions()) markPosition(nodeKey, point);
    render();
    fitToView();
    await savePositions();
  }

  function onPointerMove(event) {
    if (disposed) return;
    if (connection) drawPreview(graphPoint(event.clientX, event.clientY));
    if (!gesture) return;
    const dx = event.clientX - gesture.startX;
    const dy = event.clientY - gesture.startY;
    if (Math.hypot(dx, dy) > 4) gesture.moved = true;
    if (gesture.type === 'node' && gesture.moved) {
      const point = { x: bounded(gesture.origin.x + dx / view.scale), y: bounded(gesture.origin.y + dy / view.scale) };
      positions.set(gesture.nodeKey, point);
      const item = [...nodesLayer.children].find(node => node.dataset.nodeKey === gesture.nodeKey);
      if (item) { item.style.left = `${point.x}px`; item.style.top = `${point.y}px`; }
      renderEdges();
    } else if (gesture.type === 'pan') {
      view.x = gesture.origin.x + dx;
      view.y = gesture.origin.y + dy;
      applyView();
    }
  }

  function onPointerUp(event) {
    if (!gesture) return;
    const finished = gesture;
    gesture = null;
    stage.classList.remove('is-panning');
    if (!finished.moved) return;
    suppressedClick = true;
    setTimeout(() => { suppressedClick = false; }, 0);
    if (finished.type === 'node') {
      markPosition(finished.nodeKey, positions.get(finished.nodeKey));
      savePositions();
    } else if (finished.type === 'port' && connection) {
      const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest('.graph-port');
      if (hit && root.contains(hit)) {
        const target = nodes.get(hit.dataset.nodeKey);
        if (target) finishConnection(target, hit.dataset.port);
      }
    }
  }

  function onPointerCancel() {
    if (gesture?.type === 'node') {
      positions.set(gesture.nodeKey, gesture.origin);
      render();
    }
    gesture = null;
    stage.classList.remove('is-panning');
    cancelConnection(false);
  }

  stage.addEventListener('pointerdown', event => {
    if (event.button !== 0 || gesture || event.target.closest('.graph-node, .graph-edge')) return;
    if (connection) { cancelConnection(); return; }
    selectEdge(null);
    gesture = { type: 'pan', startX: event.clientX, startY: event.clientY, origin: { x: view.x, y: view.y }, moved: false };
    stage.setPointerCapture(event.pointerId);
    stage.classList.add('is-panning');
  });
  stage.addEventListener('pointermove', onPointerMove);
  stage.addEventListener('pointerup', onPointerUp);
  stage.addEventListener('pointercancel', onPointerCancel);
  stage.addEventListener('wheel', event => {
    event.preventDefault();
    closeContextMenu();
    const box = stage.getBoundingClientRect();
    zoomAt(event.deltaY < 0 ? 1.1 : 1 / 1.1, event.clientX - box.left, event.clientY - box.top);
  }, { passive: false });
  root.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); cancelConnection(); selectEdge(null); }
  });
  const resizeObserver = new ResizeObserver(() => { if (visible && !fitted && nodes.size) fitToView(); });
  resizeObserver.observe(stage);

  function update(data) {
    if (disposed) return;
    if (gesture) onPointerCancel();
    cards = Array.isArray(data.cards) ? data.cards : [];
    chapters = Array.isArray(data.chapters) ? data.chapters : [];
    nodes = new Map();
    for (const chapter of chapters) if (validId(chapter.id)) {
      const nodeKey = key('folder', chapter.id);
      nodes.set(nodeKey, { key: nodeKey, kind: 'folder', itemId: chapter.id, parentId: chapter.parentId, position: chapter.position, label: chapter.name || '未命名文件夹' });
    }
    for (const card of cards) if (validId(card.id)) {
      const nodeKey = key('note', card.id);
      nodes.set(nodeKey, { key: nodeKey, kind: 'note', itemId: card.id, parentId: card.chapterId, position: card.id, label: card.question || '未命名笔记', category: card.category });
    }
    for (const nodeKey of positions.keys()) if (!nodes.has(nodeKey)) positions.delete(nodeKey);
    for (const nodeKey of dirtyPositions.keys()) if (!nodes.has(nodeKey)) dirtyPositions.delete(nodeKey);
    const defaults = arrangePositions();
    for (const nodeKey of nodes.keys()) if (!positions.has(nodeKey)) positions.set(nodeKey, defaults.get(nodeKey));
    if (connection && !nodes.has(connection.source)) cancelConnection(false);
    if (selectedEdge && (!nodes.has(selectedEdge.source) || !nodes.has(selectedEdge.target))) selectEdge(null);
    render();
    if (visible) return loadRemote();
  }

  return {
    update,
    hasUnsavedChanges() {
      return saving || mutating || dirtyPositions.size > 0 || Boolean(gesture?.type === 'node' && gesture.moved);
    },
    setVisible(next) {
      if (disposed) return;
      closeContextMenu();
      visible = Boolean(next);
      root.hidden = !visible;
      if (visible) return loadRemote();
      onPointerCancel();
      ++readSequence;
      loading = false;
    },
    destroy() {
      disposed = true;
      ++readSequence;
      document.removeEventListener('pointerdown', dismissContextMenu, true);
      document.removeEventListener('scroll', dismissOnViewportChange, true);
      window.removeEventListener('resize', dismissOnViewportChange);
      window.removeEventListener('blur', dismissOnViewportChange);
      resizeObserver.disconnect();
      root.remove();
    }
  };
}
