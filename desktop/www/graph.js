import { request } from './bridge.js';
import { createGraphExplorer } from './graph-explorer.js';
import { searchRank } from './search-utils.js';
import { parseNoteLinks } from './note-links.js';
import { normalizeRichBody, richBodyToText } from './rich-body.js';
import { arrangeRelatedNodes } from './graph-related-layout.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const NODE_WIDTH = 212;
const NODE_HEIGHT = 76;
const SNAP_DISTANCE = 24; // Screen pixels, independent of canvas zoom.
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

function graphSymbol(type, className = 'graph-symbol') {
  const icon = svgElement('svg', { class: className, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' });
  const paths = {
    folder: ['M3 8V6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8Z', 'M3 9h18'],
    note: ['M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z', 'M14 3v6h6', 'M8 13h8M8 17h5'],
    direction: ['M12 5v14', 'm7 14 5 5 5-5'],
    related: ['M10 13a5 5 0 0 0 7.1 0l3-3a5 5 0 0 0-7.1-7.1l-1.7 1.7', 'M14 11a5 5 0 0 0-7.1 0l-3 3a5 5 0 0 0 7.1 7.1l1.7-1.7']
  };
  for (const d of paths[type]) icon.append(svgElement('path', { d }));
  return icon;
}

function key(kind, id) { return `${kind}:${id}`; }
function validId(id) { return Number.isSafeInteger(id) && id > 0; }
function samePoint(a, b) { return a && b && a.x === b.x && a.y === b.y; }
function bounded(value) { return Math.max(-100000, Math.min(100000, Math.round(value))); }
function curvePath(a, b, fromPort, toPort, bend = { x: 0, y: 0 }) {
  const vertical = fromPort === 'bottom' || fromPort === 'top';
  const distance = Math.min(180, Math.max(vertical ? 40 : 55, Math.abs(vertical ? b.y - a.y : b.x - a.x) * .45));
  const direction = port => port === 'bottom' ? [0, 1] : port === 'top' ? [0, -1] : port === 'left' ? [-1, 0] : [1, 0];
  const opposite = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
  const from = direction(fromPort), to = direction(toPort || opposite[fromPort]);
  return `M ${a.x} ${a.y} C ${a.x + from[0] * distance + bend.x} ${a.y + from[1] * distance + bend.y}, ${b.x + to[0] * distance + bend.x} ${b.y + to[1] * distance + bend.y}, ${b.x} ${b.y}`;
}

export function createGraphView(container, options = {}) {
  const { onOpenNote = () => {}, onEditNote = () => {}, getFolderActions = () => [], onChanged = async () => {}, onMessage = () => {}, onBusyChange = () => {}, scope = 'all' } = options;
  const scopedPath = path => `${path}?scope=${encodeURIComponent(scope)}`;
  const markerId = `graph-arrow-${++graphNumber}`;
  const root = element('section', 'knowledge-graph');
  root.setAttribute('aria-label', '笔记关系视图');
  root.hidden = true;
  const toolbar = element('div', 'graph-toolbar');
  const intro = element('div', 'graph-intro');
  intro.append(element('h2', '', '知识关系'));
  const tools = element('div', 'graph-tools');
  function tool(text, title, action) {
    const button = element('button', 'graph-tool', text);
    button.type = 'button';
    button.title = title;
    button.addEventListener('click', action);
    tools.append(button);
    return button;
  }
  const directionSwitch = element('div', 'graph-direction-switch');
  directionSwitch.setAttribute('role', 'group'); directionSwitch.setAttribute('aria-label', '关系树整理方向');
  const directionButtons = new Map();
  for (const [direction, label] of [['vertical', '纵向'], ['horizontal', '横向']]) {
    const button = element('button', 'graph-tool graph-direction-button', label);
    button.type = 'button'; button.dataset.direction = direction;
    button.title = `切换到${label}布局，恢复上次位置；首次使用时自动整理`;
    button.addEventListener('click', () => switchDirection(direction));
    directionButtons.set(direction, button); directionSwitch.append(button);
  }
  tools.append(directionSwitch);
  const arrangeButton = tool('按层级整理', '仅重新排列当前方向的全部节点，并保存新的位置', () => arrangeAndSave());
  const relatedHint = '把相连的笔记排在一起；图太大时先看关联笔记，可用“居中全部”查看全图';
  const relatedArrangeButton = tool('按关联整理', relatedHint, () => arrangeAndSave('related'));
  const restoreArrangeButton = tool('恢复整理前', '恢复本方向上一次整理前的位置；拖动、切换方向、重新读取或离开关系视图后失效', restoreArrangement);
  restoreArrangeButton.hidden = true;
  const expandButton = tool('全部展开', '展开关系视图中所有收起的文件夹，保留节点位置', expandAllFolders);
  const fitButton = tool('居中全部', '自动缩放并居中当前展开的节点，保留位置和收起状态', () => {
    onPointerCancel(); closeContextMenu(); explorer.closeResults(); fitToView(true);
  });
  tool('−', '缩小视图', () => zoomAtCenter(1 / 1.2));
  const zoomLabel = element('span', 'graph-zoom', '100%');
  tools.append(zoomLabel);
  tool('+', '放大视图', () => zoomAtCenter(1.2));
  const reloadButton = tool('重新读取', '重新读取文件、关系与已保存的位置', refreshWorkspace);
  toolbar.append(intro, tools);
  const legend = element('div', 'graph-legend');
  legend.append(element('span', 'graph-hierarchy-key', '实线箭头 · 文件夹归属'), element('span', 'graph-related-key', '虚线 · 相关笔记'));
  const help = element('p', 'graph-help', '从文件夹下方“子项”连接点连到目标上方“归属”；从笔记侧面的“关联”点连接另一篇笔记。也可以依次点击两个连接点。');
  const guide = element('details', 'graph-guide');
  const guideToggle = element('summary', '', '?');
  guideToggle.title = '操作说明'; guideToggle.setAttribute('aria-label', '操作说明');
  const guideContent = element('div', 'graph-guide-content');
  guideContent.append(element('h3', '', '操作说明'), legend, help,
    element('p', '', '单击预览，双击打开正文。拖动文件夹带动整条分支，右键打开操作菜单。'),
    element('p', '', '右键连线可解除笔记关联，或将子项移出当前文件夹。也可以单击连线，再使用底部按钮；笔记内容都会保留。'),
    element('p', '', '找不到节点时，使用右下角“居中全部”自动适配视野；“查找节点”或 Ctrl+F 可按名称和正文查找并定位。'),
    element('p', '', '每个顶层文件夹是一个独立画布。搜索、整理与居中仅作用于当前画布；跨画布的关联会保留，可切换“全部内容（全局）”查看。'));
  guide.append(guideToggle, guideContent);
  tools.append(guide);
  const stage = element('div', 'graph-stage');
  stage.tabIndex = 0;
  stage.setAttribute('aria-label', '关系画布；拖动空白处平移，滚轮缩放，Escape 取消连线');
  // Native text dragging would cancel pointer capture and interrupt canvas gestures.
  stage.addEventListener('dragstart', event => event.preventDefault());
  const world = element('div', 'graph-world');
  const svg = svgElement('svg', { class: 'graph-lines', width: 1, height: 1, 'aria-hidden': 'true' });
  const defs = svgElement('defs');
  const marker = svgElement('marker', { id: markerId, markerWidth: 8, markerHeight: 8, refX: 7, refY: 4, orient: 'auto', markerUnits: 'strokeWidth' });
  marker.append(svgElement('path', { d: 'M 0 0 L 8 4 L 0 8 z', fill: '#78897e' }));
  defs.append(marker);
  const edgeLayer = svgElement('g');
  const preview = svgElement('path', { class: 'graph-connection-preview', d: '' });
  const previewTip = svgElement('circle', { class: 'graph-connection-tip', r: 0 });
  svg.append(defs, edgeLayer, preview, previewTip);
  const nodesLayer = element('div', 'graph-nodes');
  world.append(svg, nodesLayer);
  const empty = element('div', 'graph-empty', '创建文件夹或笔记后，它们会出现在这里。');
  stage.append(world, empty);
  const chromeToggle = element('button', 'graph-tool graph-chrome-toggle', '收起工具栏');
  chromeToggle.type = 'button';
  chromeToggle.setAttribute('aria-expanded', 'true');
  chromeToggle.setAttribute('aria-controls', `${markerId}-toolbar`);
  toolbar.id = `${markerId}-toolbar`;
  chromeToggle.addEventListener('pointerdown', event => event.stopPropagation());
  chromeToggle.addEventListener('click', event => { event.stopPropagation(); setToolsCollapsed(!toolsCollapsed); });
  stage.append(chromeToggle);
  const explorer = createGraphExplorer({
    onQuery: searchGraph,
    onPick: nodeKey => inspectNode(nodeKey, true),
    onClosePreview: () => clearInspection(true),
    onOpenNote: nodeKey => { const node = nodes.get(nodeKey); if (node?.kind === 'note') onOpenNote(node.itemId); }
  });
  const navigation = element('div', 'graph-navigation');
  navigation.setAttribute('role', 'group');
  navigation.setAttribute('aria-label', '查找与居中视图');
  const findButton = element('button', 'graph-tool', '查找节点');
  findButton.type = 'button'; findButton.title = '查找文件夹或笔记并定位（Ctrl+F）';
  findButton.addEventListener('click', focusSearch);
  navigation.addEventListener('pointerdown', event => event.stopPropagation());
  navigation.addEventListener('click', event => event.stopPropagation());
  navigation.append(findButton, fitButton);
  stage.append(navigation);
  const content = element('div', 'graph-content');
  content.append(stage, explorer.previewElement);
  const footer = element('div', 'graph-footer');
  const status = element('p', 'graph-status', '');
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
  cancelButton.addEventListener('click', () => cancelConnection(true, true));
  footer.append(status, retryButton, selectedText, removeButton, cancelButton);
  toolbar.replaceChildren(intro, explorer.searchElement, tools);
  root.append(toolbar, content, footer);
  root.addEventListener('pointerdown', event => { if (!guide.contains(event.target)) guide.open = false; });
  guide.addEventListener('keydown', event => {
    if (event.key === 'Escape' && guide.open) { event.preventDefault(); event.stopPropagation(); guide.open = false; guideToggle.focus(); }
  });
  const contextMenu = element('div', 'graph-context-menu');
  contextMenu.hidden = true;
  contextMenu.setAttribute('role', 'menu');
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
  let arrangementSnapshot = null;
  const relationEmphasis = new Set();
  let view = { x: 50, y: 55, scale: 1 };
  let fitted = false;
  let viewportTimer = 0;
  let suppressedClick = false;
  let edges = [];
  let contextTrigger = null;
  const edgeElements = new Map();
  const nodeElements = new Map();
  const portElements = new Map();
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let pointerFrame = 0, pendingPointer = null, retractFrame = 0;
  let dragMotion = null;
  const feedbackTimers = new Set();
  const feedbackAnimations = new Set();
  let layoutDirection = 'vertical';
  let savedLayoutDirection = 'vertical';
  let dataReady = false;
  let collapsedFolders = new Set();
  const visibleNodeKeys = new Set();
  const descendantCounts = new Map();
  let preferencesKey = null, preferencesPromise = null;
  let preferenceTimer = null;
  let toolsCollapsed = false;
  let savedLayouts = { vertical: null, horizontal: null };
  const directionViews = new Map();
  const layoutAnimations = new Set();
  const layoutGhosts = new Set();
  let layoutAnimationRevision = 0;
  const foldAnimations = new Set();
  const foldNodes = new Map();
  const foldEdges = new Map();
  let foldAnimationRevision = 0;
  let searchQuery = '', focusedNodeKey = null, inspectionTimer = null;
  let searchFilters = { kind: 'all', field: 'all', category: '' };
  const searchMatches = new Set();
  const revealedFolders = new Set(); // Temporary navigation visibility, never saved as a fold preference.

  function nodePath(node) {
    const parts = [], seen = new Set([node.key]);
    let parent = node.parentId;
    while (parent != null) {
      const ancestor = nodes.get(key('folder', parent));
      if (!ancestor || seen.has(ancestor.key)) break;
      seen.add(ancestor.key); parts.unshift(ancestor.label); parent = ancestor.parentId;
    }
    return parts.length ? parts.join(' / ') : node.kind === 'folder' ? '知识库顶层' : '未归类';
  }

  function explorerRow(node) { return { key: node.key, label: node.label, kind: node.kind, path: nodePath(node) }; }

  function renderExplorer() {
    searchMatches.clear();
    explorer.setCategories(cards.map(card => card.category));
    const matches = explorer.hasActiveSearch() ? [...nodes.values()].flatMap(node => {
      if (searchFilters.kind !== 'all' && node.kind !== searchFilters.kind) return [];
      if (searchFilters.category && (node.kind !== 'note' || node.category !== searchFilters.category)) return [];
      const body = node.body;
      const rank = searchRank({ title: node.label, body }, searchQuery, searchFilters.field);
      return rank === null ? [] : [{ ...explorerRow(node), body, rank }];
    }).sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label, 'zh-CN') || a.key.localeCompare(b.key)) : [];
    for (const row of matches) searchMatches.add(row.key);
    explorer.setResults(matches.slice(0, 30), matches.length);
    if (focusedNodeKey && !visibleNodeKeys.has(focusedNodeKey)) focusedNodeKey = null;
    const selected = nodes.get(focusedNodeKey);
    if (!selected) explorer.showPreview(null);
    else {
      const related = new Set();
      if (selected.kind === 'note' && relationsReady) for (const relation of relations) {
        if (relation.sourceId === selected.itemId) related.add(key('note', relation.targetId));
        if (relation.targetId === selected.itemId) related.add(key('note', relation.sourceId));
      }
      explorer.showPreview({
        key: selected.key, kind: selected.kind, title: selected.label, path: nodePath(selected), category: selected.category,
        body: selected.body,
        related: [...related].map(id => nodes.get(id)).filter(Boolean).map(explorerRow),
        children: selected.kind === 'folder' ? [...nodes.values()].filter(node => node.parentId === selected.itemId).map(explorerRow) : [],
        relationsReady
      });
    }
    emphasizeNodes();
  }

  function emphasizeNodes() {
    const primary = new Set(connection ? [] : focusedNodeKey ? [focusedNodeKey] : [...searchMatches].filter(id => visibleNodeKeys.has(id)));
    const neighbors = new Set(primary), highlightedEdges = new Set();
    for (const edge of edges) if (primary.has(edge.source) || primary.has(edge.target)) {
      neighbors.add(edge.source); neighbors.add(edge.target); highlightedEdges.add(edge.id);
    }
    const active = primary.size > 0;
    for (const [id, item] of nodeElements) {
      item.classList.toggle('is-inspected', id === focusedNodeKey && !connection);
      item.classList.toggle('is-search-match', !focusedNodeKey && primary.has(id));
      item.classList.toggle('is-neighbor', neighbors.has(id) && !primary.has(id));
      item.classList.toggle('is-dimmed', active && !neighbors.has(id));
      item.querySelector('.graph-node-body').setAttribute('aria-pressed', String(id === focusedNodeKey));
    }
    for (const [id, entry] of edgeElements) {
      entry.group.classList.toggle('is-highlighted', highlightedEdges.has(id));
      entry.group.classList.toggle('is-dimmed', active && !highlightedEdges.has(id));
    }
  }

  function clearInspection(restoreFocus = false) {
    clearTimeout(inspectionTimer);
    const previous = focusedNodeKey, needsRender = revealedFolders.size > 0;
    focusedNodeKey = null; revealedFolders.clear();
    if (needsRender) render();
    else renderExplorer();
    if (restoreFocus) (nodeElements.get(previous)?.querySelector('.graph-node-body') || stage).focus({ preventScroll: true });
  }

  function searchGraph(value, filters = searchFilters) {
    onPointerCancel(); clearFeedback();
    searchQuery = value; searchFilters = filters;
    clearInspection();
  }

  function inspectNode(nodeKey, locate = false) {
    clearTimeout(inspectionTimer);
    if (!visible || loading || saving || mutating || !nodes.has(nodeKey)) return;
    onPointerCancel(); stopFoldAnimation(); stopLayoutAnimation(); clearFeedback();
    selectedEdge = null; selectedText.textContent = ''; removeButton.hidden = true;
    focusedNodeKey = nodeKey;
    // Reveal only the ancestors needed for navigation, retaining the user's saved collapsed set.
    if (locate) {
      revealedFolders.clear();
      let parent = nodes.get(nodeKey).parentId;
      const seen = new Set([nodeKey]);
      while (parent != null) {
        const ancestor = nodes.get(key('folder', parent));
        if (!ancestor || seen.has(ancestor.key)) break;
        seen.add(ancestor.key); revealedFolders.add(parent); parent = ancestor.parentId;
      }
      render();
    } else { renderEdges(); renderExplorer(); }
    const point = positions.get(nodeKey), padding = 28;
    const left = point.x * view.scale + view.x, top = point.y * view.scale + view.y;
    const right = left + NODE_WIDTH * view.scale, bottom = top + NODE_HEIGHT * view.scale;
    const dx = right > stage.clientWidth - padding ? stage.clientWidth - padding - right : left < padding ? padding - left : 0;
    const dy = bottom > stage.clientHeight - padding ? stage.clientHeight - padding - bottom : top < padding ? padding - top : 0;
    if (locate || dx || dy) {
      const before = { transform: getComputedStyle(world).transform, nodes: new Map(), ports: new Map(), edges: new Map() };
      const scale = Math.max(.75, Math.min(1.1, view.scale));
      view = locate ? { scale, x: stage.clientWidth / 2 - (point.x + NODE_WIDTH / 2) * scale, y: stage.clientHeight / 2 - (point.y + NODE_HEIGHT / 2) * scale }
        : { ...view, x: view.x + dx, y: view.y + dy };
      applyView(); animateLayout(before);
    }
  }

  function stopFoldAnimation() {
    ++foldAnimationRevision;
    for (const animation of foldAnimations) animation.cancel();
    foldAnimations.clear();
    for (const { item, ghost } of foldNodes.values()) {
      if (ghost) item.remove();
      else item.inert = false;
    }
    for (const { entry, ghost } of foldEdges.values()) if (ghost) entry.group.remove();
    foldNodes.clear(); foldEdges.clear();
    root.classList.remove('is-fold-transitioning');
  }

  function captureFoldScene() {
    const items = new Map([...foldNodes].map(([id, state]) => [id, state.item]));
    for (const entry of nodeElements) items.set(...entry);
    const lines = new Map([...foldEdges].map(([id, state]) => [id, state.entry]));
    for (const entry of edgeElements) lines.set(...entry);
    return {
      nodes: new Map([...items].map(([id, item]) => {
        const style = getComputedStyle(item), chevron = item.querySelector('.graph-fold-chevron');
        return [id, { item, x: parseFloat(style.left), y: parseFloat(style.top), opacity: Number(style.opacity), chevron: chevron ? getComputedStyle(chevron).transform : null }];
      })),
      edges: new Map([...lines].map(([id, entry]) => [id, { entry, d: getComputedStyle(entry.line).d, opacity: Number(getComputedStyle(entry.group).opacity) }]))
    };
  }

  function animateFold(before) {
    if (reducedMotion.matches || !visible || disposed) return;
    const revision = ++foldAnimationRevision;
    const expanding = [...visibleNodeKeys].some(id => !before.nodes.has(id) || before.nodes.get(id).opacity < 1);
    const timing = { duration: expanding ? 280 : 230, easing: 'cubic-bezier(.22, .8, .3, 1)' };
    const finished = [], starts = new Map(), ends = new Map();
    const animate = (item, frames) => {
      const animation = item.animate(frames, timing);
      foldAnimations.add(animation);
      finished.push(animation.finished.catch(() => {}));
    };
    const tuckedPoint = (id, visibleKeys) => {
      const point = positions.get(id);
      let parent = nodes.get(id)?.parentId;
      const seen = new Set([id]);
      while (parent != null) {
        const parentKey = key('folder', parent);
        if (seen.has(parentKey) || !nodes.has(parentKey)) break;
        seen.add(parentKey);
        if (visibleKeys.has(parentKey)) {
          const origin = positions.get(parentKey), dx = origin.x - point.x, dy = origin.y - point.y;
          const ratio = Math.min(1, 48 / Math.max(1, Math.hypot(dx, dy)));
          return { x: point.x + dx * ratio, y: point.y + dy * ratio, opacity: 0 };
        }
        parent = nodes.get(parentKey).parentId;
      }
      return { ...point, opacity: 0 };
    };
    // Only presentation coordinates move; saved layouts and hidden descendants stay untouched.
    for (const id of new Set([...before.nodes.keys(), ...nodeElements.keys()])) {
      const previous = before.nodes.get(id), ghost = !nodeElements.has(id);
      const item = nodeElements.get(id) || previous.item;
      const from = previous || tuckedPoint(id, before.nodes);
      const to = ghost ? tuckedPoint(id, visibleNodeKeys) : { ...positions.get(id), opacity: 1 };
      starts.set(id, from); ends.set(id, to);
      if (ghost) { item.classList.add('is-fold-ghost'); item.setAttribute('aria-hidden', 'true'); nodesLayer.append(item); }
      if (ghost || from.x !== to.x || from.y !== to.y || from.opacity !== to.opacity) {
        item.inert = true;
        foldNodes.set(id, { item, ghost });
        animate(item, [
          { left: `${from.x}px`, top: `${from.y}px`, opacity: from.opacity },
          { left: `${to.x}px`, top: `${to.y}px`, opacity: to.opacity }
        ]);
      }
      const chevron = item.querySelector('.graph-fold-chevron');
      if (!ghost && previous?.chevron && chevron) {
        const transform = getComputedStyle(chevron).transform;
        if (previous.chevron !== transform) animate(chevron, [{ transform: previous.chevron }, { transform }]);
      }
    }
    const pathAt = (edge, points) => {
      const [from, to] = edgePorts(edge);
      return `path("${curvePath(portPoint(edge.source, from, points.get(edge.source)), portPoint(edge.target, to, points.get(edge.target)), physicalPort(from), physicalPort(to))}")`;
    };
    for (const id of new Set([...before.edges.keys(), ...edgeElements.keys()])) {
      const previous = before.edges.get(id), ghost = !edgeElements.has(id);
      const entry = edgeElements.get(id) || previous.entry;
      if (!foldNodes.has(entry.edge.source) && !foldNodes.has(entry.edge.target) && !ghost) continue;
      if (ghost) { entry.group.classList.add('is-fold-ghost'); edgeLayer.append(entry.group); }
      foldEdges.set(id, { entry, ghost });
      const from = previous?.d || pathAt(entry.edge, starts), to = pathAt(entry.edge, ends);
      for (const path of [entry.line, entry.halo, entry.hit]) animate(path, [{ d: from }, { d: to }]);
      animate(entry.group, [{ opacity: previous?.opacity ?? 0 }, { opacity: ghost ? 0 : 1 }]);
    }
    if (!finished.length) return;
    root.classList.add('is-fold-transitioning');
    Promise.all(finished).then(() => {
      if (revision === foldAnimationRevision) stopFoldAnimation();
    });
  }

  function stopLayoutAnimation() {
    ++layoutAnimationRevision;
    for (const animation of layoutAnimations) animation.cancel();
    layoutAnimations.clear();
    for (const ghost of layoutGhosts) ghost.remove();
    layoutGhosts.clear();
    root.classList.remove('is-layout-transitioning');
    stage.inert = false;
  }

  function captureLayoutScene() {
    return {
      transform: getComputedStyle(world).transform,
      nodes: new Map([...nodeElements].map(([id, item]) => {
        const style = getComputedStyle(item);
        return [id, { left: style.left, top: style.top }];
      })),
      ports: new Map([...portElements].map(([id, button]) => {
        const port = button.getBoundingClientRect(), node = button.parentElement.getBoundingClientRect();
        const scale = node.width / NODE_WIDTH || 1;
        return [id, { left: `${(port.x + port.width / 2 - node.x) / scale}px`, top: `${(port.y + port.height / 2 - node.y) / scale}px` }];
      })),
      direction: layoutDirection,
      edges: new Map([...edgeElements].map(([id, entry]) => [id, { d: getComputedStyle(entry.line).d, ports: edgePorts(entry.edge) }]))
    };
  }

  function animateLayout(before) {
    if (!before || reducedMotion.matches || !visible || disposed) return;
    const revision = ++layoutAnimationRevision;
    const timing = { duration: 420, easing: 'cubic-bezier(.22, 1, .36, 1)' };
    const animate = (item, frames) => {
      const animation = item.animate(frames, timing);
      layoutAnimations.add(animation);
      return animation.finished.catch(() => {});
    };
    const finished = [];
    root.classList.add('is-layout-transitioning');
    stage.inert = true;
    for (const [id, item] of nodeElements) {
      const previous = before.nodes.get(id);
      if (previous) finished.push(animate(item, [previous, { left: item.style.left, top: item.style.top }]));
    }
    for (const [id, button] of portElements) {
      const previous = before.ports.get(id);
      if (!previous) continue;
      const point = portPoint(button.dataset.nodeKey, button.dataset.port), origin = positions.get(button.dataset.nodeKey);
      const anchor = { right: 'auto', bottom: 'auto', transform: 'translate(-50%, -50%)', transition: 'none' };
      finished.push(animate(button, [{ ...anchor, ...previous }, { ...anchor, left: `${point.x - origin.x}px`, top: `${point.y - origin.y}px` }]));
    }
    for (const [id, entry] of edgeElements) {
      const previous = before.edges.get(id);
      if (!previous || previous.d === 'none') continue;
      const ports = edgePorts(entry.edge);
      let from = previous.d;
      if (entry.edge.type === 'related' && ports[0] !== previous.ports[0]) {
        // Each fading curve stays attached to its own moving ports when the facing side changes.
        const snapshotPoint = (nodeKey, port) => {
          const node = before.nodes.get(nodeKey), offset = before.ports.get(`${nodeKey}:${port}`);
          return { x: parseFloat(node.left) + parseFloat(offset.left), y: parseFloat(node.top) + parseFloat(offset.top) };
        };
        const { source, target } = entry.edge;
        from = `path("${curvePath(snapshotPoint(source, ports[0]), snapshotPoint(target, ports[1]), physicalPort(ports[0], before.direction), physicalPort(ports[1], before.direction))}")`;
        const ghost = entry.line.cloneNode(false);
        entry.group.append(ghost); layoutGhosts.add(ghost);
        const ghostEnd = curvePath(portPoint(source, previous.ports[0]), portPoint(target, previous.ports[1]), physicalPort(previous.ports[0]), physicalPort(previous.ports[1]));
        finished.push(animate(ghost, [{ d: previous.d, opacity: 1 }, { d: `path("${ghostEnd}")`, opacity: 0 }]));
        finished.push(animate(entry.line, [{ opacity: 0 }, { opacity: 1 }]));
      }
      for (const path of [entry.hit, entry.line, entry.halo])
        finished.push(animate(path, [{ d: from }, { d: `path("${entry.line.getAttribute('d')}")` }]));
    }
    finished.push(animate(world, [{ transform: before.transform }, { transform: world.style.transform }]));
    Promise.all(finished).then(() => {
      if (revision === layoutAnimationRevision) stopLayoutAnimation();
    });
  }

  function rememberGraphPreferences() {
    clearTimeout(preferenceTimer);
    if (!preferencesKey || disposed) return;
    if (fitted) directionViews.set(layoutDirection, { ...view });
    try { localStorage.setItem(preferencesKey, JSON.stringify({ version: 1, direction: savedLayoutDirection, collapsedFolders: [...collapsedFolders], toolsCollapsed, views: Object.fromEntries(directionViews), relationEmphasis: [...relationEmphasis] })); }
    catch { /* Display preferences must not prevent editing notes or saving their positions. */ }
  }

  function setToolsCollapsed(collapsed, remember = true) {
    toolsCollapsed = Boolean(collapsed);
    root.classList.toggle('tools-collapsed', toolsCollapsed);
    chromeToggle.textContent = toolsCollapsed ? '显示工具栏' : '收起工具栏';
    chromeToggle.setAttribute('aria-expanded', String(!toolsCollapsed));
    guide.open = false; explorer.closeResults();
    if (remember) rememberGraphPreferences();
  }

  function focusSearch() {
    if (!visible) return;
    setToolsCollapsed(false);
    explorer.focusSearch();
  }

  function restoreGraphPreferences() {
    if (!preferencesPromise) preferencesPromise = (async () => {
      try {
        const response = await request('/workspace-info');
        if (!response.ok) return;
        const info = await response.json();
        if (typeof info?.dataDirectory !== 'string' || !info.dataDirectory.trim()) return;
        const directory = info.dataDirectory.trim().replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase();
        if (disposed) return;
        const legacyKey = `zhiyue.graph-ui.v1:${directory}`;
        preferencesKey = scope === 'all' ? legacyKey : `${legacyKey}:canvas:${scope}`;
        const saved = JSON.parse(localStorage.getItem(preferencesKey));
        if (!saved || saved.version !== 1) return;
        layoutDirection = saved.direction === 'horizontal' ? 'horizontal' : 'vertical';
        savedLayoutDirection = layoutDirection;
        setToolsCollapsed(saved.toolsCollapsed === true, false);
        if (Array.isArray(saved.relationEmphasis)) {
          for (const direction of ['vertical', 'horizontal']) if (saved.relationEmphasis.includes(direction)) relationEmphasis.add(direction);
        }
        collapsedFolders = new Set(Array.isArray(saved.collapsedFolders) ? saved.collapsedFolders.filter(id => validId(id) && (!dataReady || nodes.has(key('folder', id)))) : []);
        for (const direction of ['vertical', 'horizontal']) {
          const camera = saved.views?.[direction];
          if (camera && Number.isFinite(camera.x) && Number.isFinite(camera.y) && Number.isFinite(camera.scale) && camera.scale > 0 && camera.scale <= 3)
            directionViews.set(direction, { x: camera.x, y: camera.y, scale: camera.scale });
        }
        if (directionViews.has(layoutDirection)) { view = { ...directionViews.get(layoutDirection) }; fitted = true; }
      } catch { /* Missing or damaged preferences use the normal expanded view. */ }
    })();
    return preferencesPromise;
  }

  function refreshVisibility() {
    visibleNodeKeys.clear(); descendantCounts.clear();
    for (const node of nodes.values()) {
      let hidden = false, parent = node.parentId;
      const seen = new Set([node.key]);
      while (parent != null) {
        const parentKey = key('folder', parent);
        if (seen.has(parentKey) || !nodes.has(parentKey)) break;
        seen.add(parentKey);
        descendantCounts.set(parent, (descendantCounts.get(parent) || 0) + 1);
        if (collapsedFolders.has(parent) && !revealedFolders.has(parent)) hidden = true;
        parent = nodes.get(parentKey).parentId;
      }
      if (!hidden) visibleNodeKeys.add(node.key);
    }
  }

  function changeFold(apply, focusFolder = null) {
    if (loading || saving || mutating) return;
    onPointerCancel(); clearFeedback();
    stopLayoutAnimation();
    const before = captureFoldScene();
    apply(); rememberGraphPreferences(); render();
    animateFold(before);
    if (focusFolder !== null) nodeElements.get(key('folder', focusFolder))?.querySelector('.graph-folder-toggle')?.focus({ preventScroll: true });
    status.textContent = '收起仅影响当前画布，笔记、关系和位置都会保留。'; status.classList.remove('is-error'); onMessage('');
  }

  function toggleFolder(id) {
    changeFold(() => {
      if (revealedFolders.delete(id)) collapsedFolders.add(id);
      else if (collapsedFolders.has(id)) collapsedFolders.delete(id);
      else collapsedFolders.add(id);
    }, id);
  }

  function expandAllFolders() { changeFold(() => { collapsedFolders.clear(); revealedFolders.clear(); }); }

  function closeContextMenu(restoreFocus = false) {
    const trigger = contextTrigger;
    contextMenu.hidden = true;
    contextTrigger = null;
    if (restoreFocus && trigger?.isConnected) trigger.focus({ preventScroll: true });
  }

  function openContextMenu(node, trigger, x, y) {
    if (loading || mutating || saving || gesture) return;
    stopFoldAnimation();
    cancelConnection(false);
    const items = node.kind === 'folder' ? getFolderActions(node.itemId) : [{ label: '编辑属性', action: () => onEditNote(node.itemId) }];
    if (node.kind === 'folder' && descendantCounts.get(node.itemId)) {
      const folded = collapsedFolders.has(node.itemId) && !revealedFolders.has(node.itemId);
      items.unshift({ label: folded ? '展开子项' : '收起子项', action: () => toggleFolder(node.itemId) });
    }
    showContextMenu(items, `${node.label}的操作`, trigger, x, y);
  }

  function openEdgeContextMenu(edge, x, y) {
    if (loading || mutating || saving || gesture) return;
    selectEdge(edge);
    const related = edge.type === 'related';
    const source = nodes.get(edge.source), target = nodes.get(edge.target);
    if (!source || !target) return;
    showContextMenu([{
      label: related ? '解除笔记关联' : '移出当前文件夹',
      disabled: related && !relationsReady,
      action: removeSelectedEdge
    }], '连线操作', stage, x, y, {
      title: `${source.label} ${related ? '—' : '→'} ${target.label}`,
      detail: related ? '仅解除关联，两篇笔记都会保留。' : '将子项移至知识库顶层，内容保留。'
    });
  }

  function showContextMenu(items, label, trigger, x, y, description) {
    contextMenu.replaceChildren();
    contextMenu.setAttribute('aria-label', label);
    if (description) {
      const heading = element('div', 'graph-context-heading');
      heading.setAttribute('role', 'presentation');
      heading.title = description.title;
      heading.append(element('strong', '', description.title), element('span', '', description.detail));
      contextMenu.append(heading);
    }
    for (const item of items) {
      const button = element('button', `graph-context-action${item.danger ? ' danger' : ''}`, item.label);
      button.type = 'button'; button.disabled = Boolean(item.disabled);
      button.setAttribute('role', 'menuitem');
      button.addEventListener('click', () => {
        if (loading || mutating || saving || gesture) return;
        closeContextMenu(true);
        item.action();
      });
      contextMenu.append(button);
    }
    if (!items.length) { closeContextMenu(); return; }
    contextTrigger = trigger;
    contextMenu.hidden = false;
    const bounds = contextMenu.getBoundingClientRect();
    contextMenu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - bounds.width - 8))}px`;
    contextMenu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - bounds.height - 8))}px`;
    contextMenu.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
  }

  contextMenu.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeContextMenu(true); }
    else if (event.key === 'Tab') closeContextMenu(true);
    else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const buttons = [...contextMenu.querySelectorAll('button:not(:disabled)')];
      const index = buttons.indexOf(document.activeElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus({ preventScroll: true });
    }
  });
  function dismissContextMenu(event) {
    if (!contextMenu.hidden && !contextMenu.contains(event.target)) closeContextMenu();
  }
  function dismissOnViewportChange() { closeContextMenu(); }
  document.addEventListener('pointerdown', dismissContextMenu, true);
  document.addEventListener('scroll', dismissOnViewportChange, true);
  window.addEventListener('resize', dismissOnViewportChange);
  window.addEventListener('blur', dismissOnViewportChange);
  root.addEventListener('contextmenu', event => {
    if (event.target.closest('input, textarea, [contenteditable="true"]')) { closeContextMenu(); return; }
    event.preventDefault();
    if (contextMenu.contains(event.target)) return;
    closeContextMenu();
    const edgeItem = event.target.closest('.graph-edge');
    if (edgeItem && edgeLayer.contains(edgeItem)) {
      const edge = edges.find(candidate => candidate.id === edgeItem.dataset.edgeId);
      if (edge) openEdgeContextMenu(edge, event.clientX, event.clientY);
      return;
    }
    const item = event.target.closest('.graph-node');
    if (!item || !nodesLayer.contains(item)) return;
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
    onBusyChange(loading || saving || mutating);
    arrangeButton.disabled = !layoutReady || loading || saving || mutating || !nodes.size;
    const hasVisibleRelation = edges.some(edge => edge.type === 'related');
    relatedArrangeButton.disabled = !relationsReady || arrangeButton.disabled || !hasVisibleRelation;
    relatedArrangeButton.title = hasVisibleRelation ? relatedHint : '当前展开的笔记之间没有关联可整理';
    root.classList.toggle('graph-emphasize-relations', relationEmphasis.has(layoutDirection) && hasVisibleRelation);
    restoreArrangeButton.hidden = !arrangementSnapshot || arrangementSnapshot.direction !== layoutDirection;
    restoreArrangeButton.disabled = !layoutReady || loading || saving || mutating;
    fitButton.disabled = loading || saving || mutating || !nodes.size;
    findButton.disabled = loading || !nodes.size;
    reloadButton.disabled = loading || mutating || saving;
    retryButton.hidden = saving || !dirtyPositions.size;
    retryButton.disabled = !layoutReady || loading || saving || mutating;
    removeButton.disabled = loading || mutating || saving || (selectedEdge?.type === 'related' && !relationsReady);
    root.classList.toggle('graph-busy', mutating);
    cancelButton.hidden = !connection;
    root.dataset.layoutDirection = layoutDirection;
    for (const [direction, button] of directionButtons) {
      button.setAttribute('aria-pressed', String(layoutDirection === direction));
      button.disabled = !layoutReady || loading || saving || mutating || !nodes.size;
    }
    expandButton.disabled = loading || saving || mutating || !collapsedFolders.size;
    for (const button of nodesLayer.querySelectorAll('.graph-folder-toggle')) button.disabled = loading || saving || mutating;
    help.textContent = layoutDirection === 'horizontal'
      ? '从文件夹右侧“子项”连到目标左侧“归属”；笔记上下的“关联”点连接相关知识。文件夹上的箭头可收起子项。'
      : '从文件夹下方“子项”连到目标上方“归属”；笔记侧面的“关联”点连接相关知识。文件夹上的箭头可收起子项。';
  }

  function applyView() {
    world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
    const percent = view.scale * 100;
    zoomLabel.textContent = `${Number(percent.toFixed(percent < 1 ? 2 : percent < 10 ? 1 : 0))}%`;
    if (connection?.client) updateConnectionPointer(connection.client);
    if (visible && fitted && preferencesKey) {
      clearTimeout(preferenceTimer);
      preferenceTimer = setTimeout(rememberGraphPreferences, 150);
    }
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
      const axis = layoutDirection === 'horizontal' ? 'y' : 'x';
      const breadth = childPoints.length ? (childPoints[0][axis] + childPoints[childPoints.length - 1][axis]) / 2 : leaf++ * (axis === 'y' ? 136 : 264);
      const point = layoutDirection === 'horizontal' ? { x: bounded(depth * 330), y: bounded(breadth) } : { x: bounded(breadth), y: bounded(depth * 170) };
      result.set(node.key, point);
      return point;
    }
    for (const node of roots) visit(node, 0);
    for (const node of nodes.values()) if (!visiting.has(node.key)) visit(node, 0);
    return result;
  }

  function hasVisibleNodes() {
    const width = stage.clientWidth, height = stage.clientHeight;
    return [...visibleNodeKeys].some(id => {
      const point = positions.get(id);
      if (!point) return false;
      const x = (point.x + NODE_WIDTH / 2) * view.scale + view.x;
      const y = (point.y + NODE_HEIGHT / 2) * view.scale + view.y;
      return x >= 24 && x <= width - 24 && y >= 24 && y <= height - 24;
    });
  }

  function recoverViewport() {
    if (disposed || !visible || loading || !layoutReady || saving || mutating || gesture || connection || !nodes.size) return;
    if (!fitted || !hasVisibleNodes()) fitToView();
  }

  function fitToView(animate = false, preferRelated = false) {
    if (gesture?.type === 'node') return;
    stopDragMotion();
    const before = animate ? { transform: getComputedStyle(world).transform, nodes: new Map(), ports: new Map(), edges: new Map() } : null;
    stopLayoutAnimation();
    if (!nodes.size || !stage.clientWidth || !stage.clientHeight) return;
    const points = [...visibleNodeKeys].map(id => positions.get(id)).filter(Boolean);
    if (!points.length) return;
    const verticalPadding = Math.max(50, navigation.offsetHeight + 24);
    const cameraFor = group => {
      const minX = Math.min(...group.map(p => p.x)), minY = Math.min(...group.map(p => p.y));
      const width = Math.max(...group.map(p => p.x)) - minX + NODE_WIDTH;
      const height = Math.max(...group.map(p => p.y)) - minY + NODE_HEIGHT;
      const scale = Math.min(1, Math.max(1, stage.clientWidth - 100) / width, Math.max(1, stage.clientHeight - verticalPadding * 2) / height);
      return { scale, x: (stage.clientWidth - width * scale) / 2 - minX * scale, y: (stage.clientHeight - height * scale) / 2 - minY * scale };
    };
    view = cameraFor(points);
    // Keep a 14px title at about 12px or larger after arranging. Explicit "fit all" always shows every card.
    if (preferRelated && view.scale < .85) {
      const neighbors = new Map();
      for (const { type, source, target } of edges) if (type === 'related') {
        if (!neighbors.has(source)) neighbors.set(source, []);
        if (!neighbors.has(target)) neighbors.set(target, []);
        neighbors.get(source).push(target); neighbors.get(target).push(source);
      }
      if (neighbors.size) {
        view = cameraFor([...neighbors.keys()].map(id => positions.get(id)));
        if (view.scale < .85) {
          let anchor = focusedNodeKey;
          if (!neighbors.has(anchor)) {
            anchor = [...neighbors.keys()].reduce((best, id) => neighbors.get(id).length > neighbors.get(best).length ? id : best);
          }
          const point = positions.get(anchor);
          view = cameraFor([point, ...neighbors.get(anchor).map(id => positions.get(id))]);
          if (view.scale < .85) view = { scale: .85, x: stage.clientWidth / 2 - (point.x + NODE_WIDTH / 2) * .85, y: stage.clientHeight / 2 - (point.y + NODE_HEIGHT / 2) * .85 };
        }
      }
    }
    fitted = true;
    applyView();
    if (animate) animateLayout(before);
  }

  function zoomAt(factor, x, y) {
    if (gesture?.type === 'node') return;
    stopDragMotion();
    stopLayoutAnimation();
    const old = view.scale;
    const next = Math.max(.0001, Math.min(2, old * factor));
    view.x = x - (x - view.x) * next / old;
    view.y = y - (y - view.y) * next / old;
    view.scale = next;
    applyView();
  }
  function zoomAtCenter(factor) { zoomAt(factor, stage.clientWidth / 2, stage.clientHeight / 2); }

  function physicalPort(port, direction = layoutDirection) {
    return direction === 'horizontal' ? { in: 'left', out: 'right', left: 'top', right: 'bottom' }[port] : { in: 'top', out: 'bottom', left: 'left', right: 'right' }[port];
  }

  function displayPoint(nodeKey) { return dragMotion?.points.get(nodeKey) || positions.get(nodeKey); }

  function portPoint(nodeKey, port, point = displayPoint(nodeKey)) {
    if (!point) return { x: 0, y: 0 };
    const side = physicalPort(port);
    if (side === 'bottom') return { x: point.x + NODE_WIDTH / 2, y: point.y + NODE_HEIGHT };
    if (side === 'top') return { x: point.x + NODE_WIDTH / 2, y: point.y };
    return { x: point.x + (side === 'left' ? 0 : NODE_WIDTH), y: point.y + NODE_HEIGHT / 2 };
  }

  function edgePorts(edge) {
    if (edge.type === 'hierarchy') return ['out', 'in'];
    const axis = layoutDirection === 'horizontal' ? 'y' : 'x';
    const leftToRight = displayPoint(edge.source)[axis] <= displayPoint(edge.target)[axis];
    return leftToRight ? ['right', 'left'] : ['left', 'right'];
  }

  function edgePath(edge) {
    const [from, to] = edgePorts(edge);
    const bend = { x: 0, y: 0 };
    for (const id of [edge.source, edge.target]) {
      const shown = dragMotion?.points.get(id), target = positions.get(id);
      if (shown && target) { bend.x += (shown.x - target.x) * .35; bend.y += (shown.y - target.y) * .35; }
    }
    return curvePath(portPoint(edge.source, from), portPoint(edge.target, to), physicalPort(from), physicalPort(to), bend);
  }

  function buildEdges() {
    const result = [];
    for (const node of nodes.values()) {
      if (!visibleNodeKeys.has(node.key)) continue;
      const parent = key('folder', node.parentId);
      if (node.parentId != null && nodes.has(parent)) result.push({ id: `hierarchy:${node.key}`, type: 'hierarchy', source: parent, target: node.key });
    }
    for (const relation of relations) {
      const source = key('note', relation.sourceId);
      const target = key('note', relation.targetId);
      if (visibleNodeKeys.has(source) && visibleNodeKeys.has(target)) result.push({ id: `related:${Math.min(relation.sourceId, relation.targetId)}:${Math.max(relation.sourceId, relation.targetId)}`, type: 'related', source, target });
    }
    return result;
  }

  function selectEdge(edge) {
    stopFoldAnimation();
    cancelConnection(false);
    if (edge) { focusedNodeKey = null; renderExplorer(); }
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
    const currentIds = new Set(edges.map(edge => edge.id));
    for (const [id, entry] of edgeElements) if (!currentIds.has(id)) { entry.group.remove(); edgeElements.delete(id); }
    for (const edge of edges) {
      let entry = edgeElements.get(edge.id);
      if (!entry) {
        const group = svgElement('g', { class: `graph-edge ${edge.type}`, 'data-edge-id': edge.id });
        const title = svgElement('title');
        const hit = svgElement('path', { class: 'graph-edge-hit' });
        const halo = svgElement('path', { class: 'graph-edge-halo' });
        const line = svgElement('path', { class: 'graph-edge-visible' });
        if (edge.type === 'hierarchy') line.setAttribute('marker-end', `url(#${markerId})`);
        entry = { group, title, hit, halo, line, edge };
        group.append(title, hit, halo, line);
        group.addEventListener('click', event => { event.stopPropagation(); if (!loading && !mutating && !saving && !suppressedClick) selectEdge(entry.edge); });
        edgeElements.set(edge.id, entry); edgeLayer.append(group);
      }
      entry.edge = edge;
      entry.group.classList.toggle('selected', selectedEdge?.id === edge.id);
      entry.title.textContent = `${edge.type === 'hierarchy' ? '文件夹归属' : '相关笔记'}：${nodes.get(edge.source).label} ${edge.type === 'related' ? '—' : '→'} ${nodes.get(edge.target).label}；单击选择，右键${edge.type === 'related' ? '解除关联' : '移出当前文件夹'}`;
      updateEdgePath(entry);
    }
    drawPreview();
    emphasizeNodes();
    controls();
  }

  function updateEdgePath(entry) {
    const path = edgePath(entry.edge);
    for (const item of [entry.hit, entry.halo, entry.line]) item.setAttribute('d', path);
  }

  function stopRetraction() {
    cancelAnimationFrame(retractFrame); retractFrame = 0;
    preview.style.opacity = ''; previewTip.style.opacity = '';
  }

  function paintPreview(a, b, port, targetPort, type) {
    preview.setAttribute('d', curvePath(a, b, physicalPort(port), physicalPort(targetPort)));
    preview.classList.toggle('related', type === 'related');
    previewTip.classList.toggle('related', type === 'related');
    previewTip.setAttribute('cx', b.x); previewTip.setAttribute('cy', b.y);
    previewTip.setAttribute('r', 3.5 / view.scale);
  }

  function drawPreview() {
    if (!connection) {
      if (!retractFrame) { preview.setAttribute('d', ''); previewTip.setAttribute('r', 0); }
      return;
    }
    const a = portPoint(connection.source, connection.port);
    const b = connection.target ? portPoint(connection.target.node.key, connection.target.port) : connection.point || a;
    paintPreview(a, b, connection.port, connection.target?.port, connection.type);
  }

  function updateConnectionPointer(event) {
    if (!connection) return;
    connection.client = { clientX: event.clientX, clientY: event.clientY };
    connection.point = graphPoint(event.clientX, event.clientY);
    const bounds = stage.getBoundingClientRect();
    const inside = event.clientX >= bounds.left && event.clientX <= bounds.right && event.clientY >= bounds.top && event.clientY <= bounds.bottom;
    let closest = null, distance = SNAP_DISTANCE;
    if (inside) for (const target of connection.candidates) {
      const point = portPoint(target.node.key, target.port);
      const next = Math.hypot(point.x - connection.point.x, point.y - connection.point.y) * view.scale;
      if (next <= distance) { distance = next; closest = target; }
    }
    if (connection.target !== closest) {
      const previous = connection.target;
      if (previous) { previous.button.classList.remove('is-target'); nodeElements.get(previous.node.key)?.classList.remove('is-connect-target'); }
      connection.target = closest;
      if (closest) { closest.button.classList.add('is-target'); nodeElements.get(closest.node.key)?.classList.add('is-connect-target'); }
    }
    drawPreview();
  }

  function markConnectionPorts() {
    root.classList.toggle('is-connecting', Boolean(connection));
    root.dataset.connectionType = connection?.type || '';
    for (const item of nodeElements.values()) item.classList.remove('is-connect-target');
    for (const button of portElements.values()) button.classList.remove('is-source', 'is-target', 'is-compatible');
    emphasizeNodes();
    if (!connection) return;
    connection.target = null; connection.candidates = [];
    for (const node of nodes.values()) for (const port of node.kind === 'folder' ? ['in', 'out'] : ['in', 'left', 'right']) {
      if (!visibleNodeKeys.has(node.key)) continue;
      const button = portElements.get(`${node.key}:${port}`);
      if (node.key === connection.source && port === connection.port) button.classList.add('is-source');
      else if (!connectionError(node, port)) { button.classList.add('is-compatible'); connection.candidates.push({ node, port, button }); }
    }
  }

  function nodePort(node, port, text, title) {
    const button = element('button', `graph-port graph-port-${port}`);
    const label = element('span', 'graph-port-label', text);
    label.setAttribute('aria-hidden', 'true');
    button.append(graphSymbol(port === 'in' || port === 'out' ? 'direction' : 'related', 'graph-port-symbol'), label);
    button.type = 'button';
    button.dataset.nodeKey = node.key;
    button.dataset.port = port;
    portElements.set(`${node.key}:${port}`, button);
    button.title = title;
    button.setAttribute('aria-label', `${node.label}：${title}`);
    button.addEventListener('pointerdown', event => {
      if (event.button !== 0 || gesture || loading || mutating || saving) return;
      event.preventDefault();
      button.focus({ preventScroll: true });
      stopDragMotion();
      event.stopPropagation();
      if (!connection && port !== 'in') beginConnection(node, port);
      gesture = { type: 'port', nodeKey: node.key, port, startX: event.clientX, startY: event.clientY, moved: false, pointerId: event.pointerId, capture: button };
      button.setPointerCapture(event.pointerId);
    });
    button.addEventListener('click', event => {
      event.stopPropagation();
      if (suppressedClick || loading || mutating || saving) return;
      if (connection && !(connection.source === node.key && connection.port === port)) finishConnection(node, port);
      else if (!connection && port !== 'in') beginConnection(node, port);
      else if (!connection) message('先点击文件夹的“子项”连接点，再选择这个归属点。');
    });
    return button;
  }

  function renderNodes() {
    closeContextMenu();
    nodesLayer.replaceChildren();
    nodeElements.clear(); portElements.clear();
    for (const node of nodes.values()) {
      if (!visibleNodeKeys.has(node.key)) continue;
      const item = element('article', `graph-node graph-node-${node.kind}`);
      item.dataset.nodeKey = node.key;
      nodeElements.set(node.key, item);
      item.style.left = `${positions.get(node.key).x}px`;
      item.style.top = `${positions.get(node.key).y}px`;
      const header = element('button', 'graph-node-body');
      header.type = 'button';
      header.title = node.kind === 'note' ? `${node.label} · 单击预览，双击打开，右键编辑属性，拖动调整位置` : `${node.label} · 单击查看子项，右键管理文件夹，拖动整个分支（含收起的子项）`;
      const icon = element('span', 'graph-node-icon');
      icon.setAttribute('aria-hidden', 'true');
      icon.append(graphSymbol(node.kind));
      const content = element('span', 'graph-node-content');
      const childCount = descendantCounts.get(node.itemId) || 0;
      const folded = node.kind === 'folder' && collapsedFolders.has(node.itemId) && !revealedFolders.has(node.itemId);
      item.classList.toggle('is-collapsed', folded);
      content.append(element('span', 'graph-node-label', node.label), element('span', 'graph-node-meta', node.kind === 'folder' ? folded ? `已收起 ${childCount} 项` : '文件夹' : (node.category || '笔记')));
      header.append(icon, content);
      header.addEventListener('pointerdown', event => {
        if (event.button !== 0 || gesture || loading || mutating || saving || connection) return;
        if (!layoutReady) { message('已保存的位置尚未读取成功，请先重新读取，避免覆盖原布局。', true); return; }
        event.preventDefault();
        header.focus({ preventScroll: true });
        clearTimeout(inspectionTimer);
        stopDragMotion(); stopFoldAnimation(); clearFeedback();
        event.stopPropagation();
        gesture = { type: 'node', nodeKey: node.key, startX: event.clientX, startY: event.clientY, ...dragBranch(node), moved: false, pointerId: event.pointerId, capture: header };
        header.setPointerCapture(event.pointerId);
      });
      header.addEventListener('click', event => {
        event.stopPropagation();
        if (suppressedClick || loading || mutating || saving) return;
        if (connection) finishConnection(node, connection.type === 'hierarchy' ? 'in' : 'right');
        else if (!event.detail) inspectNode(node.key);
        else { clearTimeout(inspectionTimer); inspectionTimer = setTimeout(() => inspectNode(node.key), 220); }
      });
      header.addEventListener('dblclick', () => { clearTimeout(inspectionTimer); if (node.kind === 'note' && !connection && !mutating && !saving) onOpenNote(node.itemId); });
      header.addEventListener('keydown', event => {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault();
          const bounds = header.getBoundingClientRect();
          openContextMenu(node, header, bounds.left + 20, bounds.top + 20);
        } else if (event.key === 'Enter' && node.kind === 'note' && !connection) { event.preventDefault(); onOpenNote(node.itemId); }
      });
      item.append(header, nodePort(node, 'in', '归属', '归属连接点：接受文件夹连线'));
      if (node.kind === 'folder') {
        item.append(nodePort(node, 'out', '子项', '子项连接点：连接文件夹或笔记'));
        if (childCount) {
          const toggle = element('button', 'graph-folder-toggle');
          toggle.type = 'button'; toggle.setAttribute('aria-expanded', String(!folded));
          toggle.title = `${folded ? '展开' : '收起'} ${childCount} 个子项（包含下级文件夹与笔记）`;
          toggle.setAttribute('aria-label', `${node.label}：${toggle.title}`);
          const chevron = element('span', 'graph-fold-chevron', '›'); chevron.setAttribute('aria-hidden', 'true');
          toggle.append(chevron, element('span', 'graph-fold-count', String(childCount)));
          toggle.addEventListener('pointerdown', event => event.stopPropagation());
          toggle.addEventListener('click', event => { event.stopPropagation(); toggleFolder(node.itemId); });
          item.append(toggle);
        }
      }
      else {
        item.append(nodePort(node, 'left', '关联', '相关知识连接点：连接另一篇笔记'));
        item.append(nodePort(node, 'right', '关联', '相关知识连接点：连接另一篇笔记'));
      }
      nodesLayer.append(item);
    }
    empty.hidden = nodes.size > 0;
    markConnectionPorts();
  }

  function render() { stopDragMotion(); stopFoldAnimation(); stopLayoutAnimation(); refreshVisibility(); renderNodes(); renderEdges(); applyView(); renderExplorer(); }

  function beginConnection(node, port) {
    clearTimeout(inspectionTimer);
    stopDragMotion();
    stopFoldAnimation();
    const type = port === 'out' ? 'hierarchy' : 'related';
    if (type === 'related' && !relationsReady) { message('关联关系尚未读取成功，请先重新读取。', true); return; }
    selectedEdge = null;
    selectedText.textContent = '';
    removeButton.hidden = true;
    stopRetraction();
    clearFeedback();
    connection = { source: node.key, port, type };
    markConnectionPorts();
    status.textContent = type === 'hierarchy' ? '靠近高亮的“归属”点松开，或依次点击两个连接点。' : '靠近另一篇笔记的“关联”点松开，或依次点击两个连接点。';
    status.classList.remove('is-error');
    onMessage('');
    renderEdges();
    controls();
  }

  function cancelConnection(announce = true, retract = false) {
    const previous = connection;
    stopRetraction();
    connection = null;
    markConnectionPorts();
    drawPreview();
    if (retract && previous && !reducedMotion.matches) {
      const a = portPoint(previous.source, previous.port);
      const b = previous.target ? portPoint(previous.target.node.key, previous.target.port) : previous.point || a;
      const start = performance.now();
      function step(now) {
        const t = Math.min(1, (now - start) / 180), remaining = (1 - t) ** 3;
        paintPreview(a, { x: a.x + (b.x - a.x) * remaining, y: a.y + (b.y - a.y) * remaining }, previous.port, previous.target?.port, previous.type);
        preview.style.opacity = previewTip.style.opacity = String(1 - t);
        if (t < 1) retractFrame = requestAnimationFrame(step);
        else { stopRetraction(); drawPreview(); }
      }
      retractFrame = requestAnimationFrame(step);
    }
    controls();
    if (announce) { status.textContent = '已取消连线。'; status.classList.remove('is-error'); }
  }

  function connectionError(target, port) {
    const source = nodes.get(connection.source);
    const type = connection.type;
    if (!source || source.key === target.key) return '不能将项目连接到自己。';
    if (type === 'hierarchy' && (source.kind !== 'folder' || port !== 'in')) return '归属连线需要从文件夹“子项”点连到目标的“归属”点。';
    if (type === 'related' && (source.kind !== 'note' || target.kind !== 'note' || !['left', 'right'].includes(port))) return '相关知识只能连接两篇笔记的“关联”点。';
    if (type === 'hierarchy' && target.kind === 'folder') {
      let ancestor = source;
      const seen = new Set();
      while (ancestor && !seen.has(ancestor.key)) {
        if (ancestor.key === target.key) return '不能把文件夹放进自己的下级，这会形成循环。';
        seen.add(ancestor.key);
        ancestor = ancestor.parentId == null ? null : nodes.get(key('folder', ancestor.parentId));
      }
    }
    return '';
  }

  function trackFeedback(animation) {
    if (!animation) return;
    feedbackAnimations.add(animation);
    animation.finished.catch(() => {}).finally(() => feedbackAnimations.delete(animation));
  }

  function clearFeedback() {
    for (const animation of feedbackAnimations) animation.cancel();
    feedbackAnimations.clear();
    for (const timer of feedbackTimers) clearTimeout(timer);
    feedbackTimers.clear();
    for (const entry of edgeElements.values()) entry.group.classList.remove('is-new');
  }

  function confirmConnection(edgeId, targetKey, port, fromPath) {
    const entry = edgeElements.get(edgeId);
    if (!entry || reducedMotion.matches || !visible || disposed) return;
    const { group, line, halo } = entry;
    group.classList.add('is-new');
    // Related edges use facing ports after layout; ease a same-side gesture into that final curve.
    if (fromPath && fromPath !== line.getAttribute('d')) {
      for (const path of [line, halo]) trackFeedback(path.animate([{ d: `path("${fromPath}")` }, { d: `path("${line.getAttribute('d')}")` }], { duration: 260, easing: 'cubic-bezier(.2,.8,.3,1)' }));
    }
    trackFeedback(portElements.get(`${targetKey}:${port}`)?.animate([{ scale: 1 }, { scale: 1.2, offset: .3 }, { scale: .97, offset: .65 }, { scale: 1 }], { duration: 420, easing: 'ease-out' }));
    const timer = setTimeout(() => { group.classList.remove('is-new'); feedbackTimers.delete(timer); }, 500);
    feedbackTimers.add(timer);
  }

  async function finishConnection(target, port) {
    if (!connection || loading || mutating || saving) return;
    const error = connectionError(target, port);
    if (error) { message(error, true); return; }
    const source = nodes.get(connection.source), type = connection.type;
    const fromPath = preview.getAttribute('d');
    cancelConnection(false);
    let saved;
    if (type === 'related') {
      saved = await changeRelation(`/cards/${source.itemId}/relations/${target.itemId}`, 'PUT', null, 204, () => {
        if (!relations.some(r => (r.sourceId === source.itemId && r.targetId === target.itemId) || (r.sourceId === target.itemId && r.targetId === source.itemId))) relations.push({ sourceId: source.itemId, targetId: target.itemId });
      }, '笔记关联已保存。');
    } else if (target.kind === 'folder') {
      saved = await changeRelation(`/chapters/${target.itemId}/placement`, 'PUT', { parentId: source.itemId, beforeId: null }, 200, () => { target.parentId = source.itemId; }, '文件夹归属已保存。');
    } else {
      saved = await changeRelation(`/cards/${target.itemId}/chapter`, 'PUT', { chapterId: source.itemId }, 200, () => { target.parentId = source.itemId; }, '笔记已移入文件夹。');
    }
    if (saved) confirmConnection(type === 'related' ? `related:${Math.min(source.itemId, target.itemId)}:${Math.max(source.itemId, target.itemId)}` : `hierarchy:${target.key}`, target.key, port, fromPath);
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
      clearArrangementSnapshot();
      selectedEdge = null;
      selectedText.textContent = '';
      removeButton.hidden = true;
      renderEdges();
      try {
        const workspaceRefreshed = await onChanged();
        const refreshed = await loadRemote();
        if (workspaceRefreshed !== false && refreshed !== false) {
          status.textContent = successText; status.classList.remove('is-error'); onMessage('');
        }
        else message('关系已保存，但重新读取失败。请点击“重新读取”。', true);
      }
      catch { message('关系已保存，但列表刷新失败，请重新读取。', true); }
      return true;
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
    if (!selectedEdge || loading || mutating || saving || (selectedEdge.type === 'related' && !relationsReady)) return;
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
    clearArrangementSnapshot();
    stopLayoutAnimation();
    const sequence = ++readSequence;
    loading = true;
    controls();
    await restoreGraphPreferences();
    if (disposed || sequence !== readSequence) return;
    const results = await Promise.allSettled([
      readArray('/note-relations'), readLayouts()
    ]);
    if (disposed || sequence !== readSequence) return;
    loading = false;
    if (results[0].status === 'fulfilled') {
      relations = results[0].value.filter(r => validId(r.sourceId) && validId(r.targetId) && r.sourceId !== r.targetId);
      relationsReady = true;
    } else relationsReady = false;
    if (results[1].status === 'fulfilled') {
      savedLayouts = results[1].value.layouts;
      const defaults = arrangePositions();
      for (const [nodeKey, point] of defaults) if (!dirtyPositions.has(nodeKey)) positions.set(nodeKey, point);
      for (const item of savedLayouts[layoutDirection] ?? results[1].value.legacy ?? []) {
        const itemKey = key(item.kind, item.itemId);
        if (nodes.has(itemKey) && !dirtyPositions.has(itemKey) && Number.isFinite(item.x) && Number.isFinite(item.y) && Math.abs(item.x) <= 100000 && Math.abs(item.y) <= 100000) positions.set(itemKey, { x: item.x, y: item.y });
      }
      layoutReady = true;
    } else layoutReady = false;
    render();
    recoverViewport();
    if (!layoutReady) message('布局读取失败，暂不保存位置，避免覆盖原布局。请点击“重新读取”。', true);
    else if (!relationsReady) message('笔记关联读取失败，显示的关联可能是上次结果。请重新读取后再编辑关联。', true);
    else if (dirtyPositions.size) message('可见位置尚未全部保存，可以点击“保存待保存的位置”重试。', true);
    return layoutReady && relationsReady;
  }

  async function readLayouts() {
    const response = await request(scopedPath('/workspace-layouts'));
    if (!response.ok) throw new Error(`布局读取失败：${response.status}`);
    const layouts = await response.json();
    if (!layouts || !['vertical', 'horizontal'].every(direction => layouts[direction] === null || Array.isArray(layouts[direction]))) throw new Error('布局格式不正确');
    const legacy = layouts.vertical === null && layouts.horizontal === null ? await readArray(scopedPath('/workspace-layout')) : null;
    return { layouts, legacy };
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
    const direction = layoutDirection;
    const entries = savedLayouts[direction] === null ? [...positions].filter(([nodeKey]) => nodes.has(nodeKey)) : batch;
    const payload = entries.map(([nodeKey, point]) => ({ kind: nodes.get(nodeKey).kind, itemId: nodes.get(nodeKey).itemId, x: point.x, y: point.y }));
    if (!payload.length) return;
    saving = true;
    controls();
    let confirmed = false;
    try {
      try {
        const response = await request(scopedPath(`/workspace-layouts/${direction}`), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nodes: payload }) });
        confirmed = response.status === 204;
        if (!confirmed) message('位置未能保存，画布保留你的调整；请重新读取或点击保存重试。', true);
      } catch {
        try {
          const saved = (await readLayouts()).layouts[direction] ?? [];
          const stored = new Map(saved.map(item => [key(item.kind, item.itemId), item]));
          confirmed = payload.every(item => samePoint(stored.get(key(item.kind, item.itemId)), item));
        } catch { /* An unknown result must not trigger another write automatically. */ }
        if (!confirmed) message('未收到位置保存结果。已保留画布位置；可重新读取后再决定是否重试。', true);
      }
      if (confirmed) {
        for (const [nodeKey, point] of batch) if (dirtyPositions.get(nodeKey)?.revision === point.revision) dirtyPositions.delete(nodeKey);
        const merged = new Map((savedLayouts[direction] ?? []).map(item => [key(item.kind, item.itemId), item]));
        for (const item of payload) merged.set(key(item.kind, item.itemId), item);
        savedLayouts[direction] = [...merged.values()];
        savedLayoutDirection = direction;
        rememberGraphPreferences();
        message('');
      }
    } finally { saving = false; controls(); }
  }

  async function switchDirection(direction) {
    if (direction === layoutDirection || !layoutReady || loading || saving || mutating || !nodes.size) return;
    onPointerCancel(); clearFeedback();
    // Preserve every legacy/default position before leaving this direction for the first time.
    if (savedLayouts[layoutDirection] === null) for (const [nodeKey, point] of positions) markPosition(nodeKey, point);
    if (dirtyPositions.size) await savePositions();
    if (dirtyPositions.size || disposed || !visible) return;
    const before = captureLayoutScene();
    directionViews.set(layoutDirection, { ...view });
    clearArrangementSnapshot();
    layoutDirection = direction;
    positions = arrangePositions();
    for (const item of savedLayouts[direction] ?? []) if (nodes.has(key(item.kind, item.itemId))) positions.set(key(item.kind, item.itemId), { x: item.x, y: item.y });
    render();
    if (directionViews.has(direction)) { view = { ...directionViews.get(direction) }; applyView(); if (!hasVisibleNodes()) fitToView(); }
    else fitToView();
    animateLayout(before);
    if (savedLayouts[direction] === null) {
      for (const [nodeKey, point] of positions) markPosition(nodeKey, point);
      await savePositions();
    } else { savedLayoutDirection = direction; rememberGraphPreferences(); }
  }

  function clearArrangementSnapshot() {
    arrangementSnapshot = null;
    restoreArrangeButton.hidden = true;
  }

  async function arrangeAndSave(mode = 'hierarchy') {
    const related = mode === 'related';
    if (!layoutReady || loading || saving || mutating || !nodes.size || related && (!relationsReady || !edges.some(edge => edge.type === 'related'))) return;
    onPointerCancel(); clearFeedback();
    const next = mode === 'related'
      ? arrangeRelatedNodes([...nodes.values()], relations, { direction: layoutDirection, nodeWidth: NODE_WIDTH, nodeHeight: NODE_HEIGHT })
      : arrangePositions();
    if ([...next.values()].some(point => !Number.isFinite(point.x) || !Number.isFinite(point.y) || Math.abs(point.x) > 100000 || Math.abs(point.y) > 100000)) {
      message('当前节点数量超出可保存的整理范围，原位置已保留。', true); return;
    }
    const before = captureLayoutScene();
    const moved = [...next].filter(([id, point]) => !samePoint(point, positions.get(id)));
    const previouslyRelated = relationEmphasis.has(layoutDirection);
    if (moved.length || related !== previouslyRelated) {
      arrangementSnapshot = { direction: layoutDirection, positions: new Map(positions), view: { ...view }, related: previouslyRelated };
      if (related) relationEmphasis.add(layoutDirection); else relationEmphasis.delete(layoutDirection);
      for (const [id, point] of moved) markPosition(id, point);
      render();
    }
    // A pending retry or fold notice would shrink the stage until the save completes.
    if (dirtyPositions.size) message('');
    const pendingSave = savePositions();
    fitToView(false, related);
    animateLayout(before);
    await pendingSave;
  }

  async function restoreArrangement() {
    if (!arrangementSnapshot || arrangementSnapshot.direction !== layoutDirection || !layoutReady || loading || saving || mutating) return;
    onPointerCancel(); clearFeedback();
    const snapshot = arrangementSnapshot;
    if (snapshot.positions.size !== nodes.size || [...nodes.keys()].some(id => !snapshot.positions.has(id))) { clearArrangementSnapshot(); return; }
    const before = captureLayoutScene();
    clearArrangementSnapshot();
    if (snapshot.related) relationEmphasis.add(layoutDirection); else relationEmphasis.delete(layoutDirection);
    for (const [id, point] of snapshot.positions) markPosition(id, { ...point });
    render();
    view = { ...snapshot.view }; applyView();
    if (!hasVisibleNodes()) fitToView();
    animateLayout(before);
    await savePositions();
  }

  function dragBranch(node) {
    const children = new Map();
    if (node.kind === 'folder') for (const item of nodes.values()) {
      if (item.parentId == null) continue;
      const parent = key('folder', item.parentId);
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(item.key);
    }
    const origins = new Map(), queue = [{ id: node.key, depth: 0 }];
    let minX = -Infinity, maxX = Infinity, minY = -Infinity, maxY = Infinity;
    for (let i = 0; i < queue.length; i++) {
      const { id, depth } = queue[i];
      if (origins.has(id)) continue;
      const point = positions.get(id);
      if (!point) continue;
      origins.set(id, { ...point, depth });
      minX = Math.max(minX, -100000 - point.x); maxX = Math.min(maxX, 100000 - point.x);
      minY = Math.max(minY, -100000 - point.y); maxY = Math.min(maxY, 100000 - point.y);
      for (const child of children.get(id) || []) queue.push({ id: child, depth: depth + 1 });
    }
    // Hidden descendants belong to the move as well; related notes outside the branch do not.
    const movingEdges = [...edgeElements.values()].filter(entry => origins.has(entry.edge.source) || origins.has(entry.edge.target));
    return { origins, movingEdges, minX, maxX, minY, maxY };
  }

  function paintMovedNodes(ids, movingEdges) {
    for (const id of ids) {
      const item = nodeElements.get(id), point = displayPoint(id);
      if (item && point) { item.style.left = `${point.x}px`; item.style.top = `${point.y}px`; }
    }
    for (const entry of movingEdges) updateEdgePath(entry);
  }

  function stopDragMotion() {
    const previous = dragMotion;
    if (!previous) return;
    cancelAnimationFrame(previous.frame);
    dragMotion = null;
    root.classList.remove('is-drag-settling');
    for (const id of previous.points.keys()) nodeElements.get(id)?.classList.remove('is-drag-following');
    paintMovedNodes(previous.points.keys(), previous.edges);
  }

  function ensureDragMotion() {
    if (dragMotion || reducedMotion.matches) return;
    const points = new Map();
    for (const [id, origin] of gesture.origins) if (nodeElements.has(id)) {
      points.set(id, { ...positions.get(id), vx: 0, vy: 0, depth: Math.min(origin.depth, 2) });
      if (id !== gesture.nodeKey) nodeElements.get(id).classList.add('is-drag-following');
    }
    dragMotion = { points, edges: gesture.movingEdges, frame: 0, time: performance.now(), releasedAt: null };
  }

  function boundDragLag(point, target) {
    const dx = point.x - target.x, dy = point.y - target.y, distance = Math.hypot(dx, dy);
    const limit = (point.depth ? 12 : 8) / view.scale;
    if (distance > limit) {
      point.x = target.x + dx * limit / distance; point.y = target.y + dy * limit / distance;
      point.vx = 0; point.vy = 0;
    }
  }

  function scheduleDragMotion() {
    if (dragMotion && !dragMotion.frame) dragMotion.frame = requestAnimationFrame(stepDragMotion);
  }

  function stepDragMotion(now) {
    const motion = dragMotion;
    if (!motion) return;
    motion.frame = 0;
    if (motion.releasedAt !== null && now - motion.releasedAt >= 180) { stopDragMotion(); return; }
    const elapsed = Math.min(.032, Math.max(0, (now - motion.time) / 1000));
    motion.time = now;
    const steps = Math.max(1, Math.ceil(elapsed / (1 / 120))), dt = elapsed / steps;
    let settled = true;
    for (const [id, point] of motion.points) {
      const target = positions.get(id), frequency = point.depth ? 27 - point.depth * 3 : 36;
      for (let i = 0; i < steps; i++) {
        point.vx += ((target.x - point.x) * frequency * frequency - 1.6 * frequency * point.vx) * dt;
        point.vy += ((target.y - point.y) * frequency * frequency - 1.6 * frequency * point.vy) * dt;
        point.x += point.vx * dt; point.y += point.vy * dt;
      }
      boundDragLag(point, target);
      const atRest = Math.hypot(point.x - target.x, point.y - target.y) * view.scale < .12 && Math.hypot(point.vx, point.vy) * view.scale < 2;
      if (atRest) { point.x = target.x; point.y = target.y; point.vx = point.vy = 0; }
      else settled = false;
    }
    paintMovedNodes(motion.points.keys(), motion.edges);
    if (settled && motion.releasedAt !== null) stopDragMotion();
    else if (!settled) scheduleDragMotion();
  }

  function processPointer(event) {
    if (disposed) return;
    if (connection) updateConnectionPointer(event);
    if (!gesture) return;
    const dx = event.clientX - gesture.startX;
    const dy = event.clientY - gesture.startY;
    if (Math.hypot(dx, dy) > 4) gesture.moved = true;
    if (gesture.type === 'node' && gesture.moved) {
      clearArrangementSnapshot();
      ensureDragMotion();
      const moveX = Math.max(gesture.minX, Math.min(gesture.maxX, Math.round(dx / view.scale)));
      const moveY = Math.max(gesture.minY, Math.min(gesture.maxY, Math.round(dy / view.scale)));
      for (const [id, origin] of gesture.origins) {
        const point = { x: origin.x + moveX, y: origin.y + moveY };
        positions.set(id, point);
        const shown = dragMotion?.points.get(id);
        if (shown) boundDragLag(shown, point);
      }
      nodeElements.get(gesture.nodeKey)?.classList.add('is-dragging');
      paintMovedNodes(gesture.origins.keys(), gesture.movingEdges);
      scheduleDragMotion();
    } else if (gesture.type === 'pan') {
      view.x = gesture.origin.x + dx;
      view.y = gesture.origin.y + dy;
      applyView();
    }
  }

  function onPointerMove(event) {
    if (disposed || (!gesture && !connection) || (gesture && event.pointerId !== gesture.pointerId)) return;
    pendingPointer = { clientX: event.clientX, clientY: event.clientY };
    if (!pointerFrame) pointerFrame = requestAnimationFrame(() => {
      pointerFrame = 0;
      const latest = pendingPointer; pendingPointer = null;
      if (latest) processPointer(latest);
    });
  }

  function releaseGesture() {
    const previous = gesture;
    gesture = null;
    if (previous?.capture.hasPointerCapture(previous.pointerId)) previous.capture.releasePointerCapture(previous.pointerId);
    nodeElements.get(previous?.nodeKey)?.classList.remove('is-dragging');
    stage.classList.remove('is-panning');
    return previous;
  }

  function onPointerUp(event) {
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    cancelAnimationFrame(pointerFrame); pointerFrame = 0; pendingPointer = null;
    processPointer(event); // Commit the release coordinates even if its animation frame has not run.
    const finished = releaseGesture();
    if (!finished.moved) return;
    suppressedClick = true;
    setTimeout(() => { suppressedClick = false; }, 0);
    if (finished.type === 'node') {
      if (dragMotion) {
        dragMotion.releasedAt = performance.now();
        root.classList.add('is-drag-settling');
        scheduleDragMotion();
      }
      for (const [id, origin] of finished.origins) if (!samePoint(origin, positions.get(id))) markPosition(id, positions.get(id));
      savePositions();
    } else if (finished.type === 'port' && connection) {
      const target = connection.target;
      if (target) finishConnection(target.node, target.port);
      else cancelConnection(true, true);
    }
  }

  function onPointerCancel() {
    cancelAnimationFrame(pointerFrame); pointerFrame = 0; pendingPointer = null;
    if (gesture?.type === 'node') {
      for (const [id, origin] of gesture.origins) positions.set(id, { x: origin.x, y: origin.y });
    }
    const previous = releaseGesture();
    stopDragMotion();
    if (previous?.type === 'node') render();
    cancelConnection(false);
  }

  stage.addEventListener('pointerdown', event => {
    if (event.button !== 0 || gesture || event.target.closest('.graph-node, .graph-edge')) return;
    event.preventDefault();
    stage.focus({ preventScroll: true });
    if (connection) { cancelConnection(true, true); return; }
    stopDragMotion();
    selectEdge(null);
    gesture = { type: 'pan', startX: event.clientX, startY: event.clientY, origin: { x: view.x, y: view.y }, moved: false, pointerId: event.pointerId, capture: stage };
    stage.setPointerCapture(event.pointerId);
    stage.classList.add('is-panning');
  });
  stage.addEventListener('pointermove', onPointerMove);
  stage.addEventListener('click', event => {
    if (!suppressedClick && !connection && !event.target.closest('.graph-node, .graph-edge')) clearInspection();
  });
  stage.addEventListener('pointerup', onPointerUp);
  stage.addEventListener('pointercancel', onPointerCancel);
  stage.addEventListener('lostpointercapture', () => { if (gesture) onPointerCancel(); });
  window.addEventListener('blur', onPointerCancel);
  function motionPreferenceChanged() { stopDragMotion(); stopFoldAnimation(); stopLayoutAnimation(); clearFeedback(); stopRetraction(); drawPreview(); }
  reducedMotion.addEventListener('change', motionPreferenceChanged);
  stage.addEventListener('wheel', event => {
    event.preventDefault();
    closeContextMenu();
    const box = stage.getBoundingClientRect();
    zoomAt(event.deltaY < 0 ? 1.1 : 1 / 1.1, event.clientX - box.left, event.clientY - box.top);
  }, { passive: false });
  root.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (!connection && !gesture && (focusedNodeKey || explorer.hasActiveSearch())) { explorer.clearSearch(); clearInspection(true); return; }
      onPointerCancel(); selectEdge(null);
      status.textContent = '已取消操作。'; status.classList.remove('is-error');
    }
  });
  const resizeObserver = new ResizeObserver(() => {
    clearTimeout(viewportTimer);
    // Wait for sidebar/preview resizing to settle; do not fit before saved positions arrive.
    if (visible) viewportTimer = setTimeout(recoverViewport, 180);
  });
  resizeObserver.observe(stage);

  function update(data) {
    if (disposed) return;
    clearArrangementSnapshot();
    if (gesture) onPointerCancel();
    stopDragMotion();
    dataReady = true;
    cards = Array.isArray(data.cards) ? data.cards : [];
    chapters = Array.isArray(data.chapters) ? data.chapters : [];
    nodes = new Map();
    for (const chapter of chapters) if (validId(chapter.id)) {
      const nodeKey = key('folder', chapter.id);
      nodes.set(nodeKey, { key: nodeKey, kind: 'folder', itemId: chapter.id, parentId: chapter.parentId, position: chapter.position, label: chapter.name || '未命名文件夹', body: chapter.description ?? '' });
    }
    for (const card of cards) if (validId(card.id)) {
      const nodeKey = key('note', card.id);
      const rich = normalizeRichBody(card.richBody);
      nodes.set(nodeKey, { key: nodeKey, kind: 'note', itemId: card.id, parentId: card.chapterId, position: card.id, label: card.question || '未命名笔记', category: card.category, body: rich ? richBodyToText(rich) : parseNoteLinks(card.answer).text });
    }
    if (!nodes.size) fitted = false;
    for (const nodeKey of positions.keys()) if (!nodes.has(nodeKey)) positions.delete(nodeKey);
    for (const nodeKey of dirtyPositions.keys()) if (!nodes.has(nodeKey)) dirtyPositions.delete(nodeKey);
    for (const id of collapsedFolders) if (!nodes.has(key('folder', id))) collapsedFolders.delete(id);
    const defaults = arrangePositions();
    for (const nodeKey of nodes.keys()) if (!positions.has(nodeKey)) positions.set(nodeKey, defaults.get(nodeKey));
    if (connection && !nodes.has(connection.source)) cancelConnection(false);
    if (selectedEdge && (!nodes.has(selectedEdge.source) || !nodes.has(selectedEdge.target))) selectEdge(null);
    render();
    if (visible) return loadRemote();
  }

  return {
    update,
    focusSearch,
    async prepareToLeave() {
      if (saving || mutating || loading) return false;
      onPointerCancel();
      if (dirtyPositions.size) await savePositions();
      if (dirtyPositions.size) { message('当前画布还有未保存的位置，请先重试保存，再切换画布。', true); return false; }
      rememberGraphPreferences();
      return true;
    },
    hasUnsavedChanges() {
      return saving || mutating || dirtyPositions.size > 0 || Boolean(gesture?.type === 'node' && gesture.moved);
    },
    setVisible(next) {
      if (disposed) return;
      const nextVisible = Boolean(next);
      if (visible === nextVisible) return;
      if (!nextVisible) rememberGraphPreferences();
      closeContextMenu();
      visible = nextVisible;
      root.hidden = !visible;
      if (visible) return loadRemote();
      clearTimeout(viewportTimer);
      clearTimeout(inspectionTimer); explorer.closeResults();
      onPointerCancel();
      stopFoldAnimation();
      stopLayoutAnimation();
      clearFeedback();
      ++readSequence;
      loading = false;
      controls();
    },
    destroy() {
      onPointerCancel();
      rememberGraphPreferences();
      disposed = true;
      clearTimeout(preferenceTimer);
      clearTimeout(viewportTimer);
      clearTimeout(inspectionTimer); explorer.destroy();
      stopFoldAnimation();
      stopLayoutAnimation();
      clearFeedback();
      ++readSequence;
      document.removeEventListener('pointerdown', dismissContextMenu, true);
      document.removeEventListener('scroll', dismissOnViewportChange, true);
      window.removeEventListener('resize', dismissOnViewportChange);
      window.removeEventListener('blur', dismissOnViewportChange);
      window.removeEventListener('blur', onPointerCancel);
      reducedMotion.removeEventListener('change', motionPreferenceChanged);
      resizeObserver.disconnect();
      root.remove();
    }
  };
}
