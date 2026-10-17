import { request } from './bridge.js';
import { createGraphView } from './graph.js';
import { graphScopes, scopeForFolder, scopedGraphData } from './graph-scopes.js';

// Each top-level folder is a canvas; notes and relationships remain shared data.
export function createGraphCanvases(container, options = {}) {
  const shell = document.createElement('div');
  shell.className = 'graph-canvases';
  const bar = document.createElement('div');
  bar.className = 'graph-canvas-bar';
  const label = document.createElement('label');
  label.htmlFor = 'graph-canvas-select'; label.textContent = '当前画布';
  const select = document.createElement('select');
  select.id = 'graph-canvas-select';
  select.setAttribute('aria-describedby', 'graph-canvas-hint');
  const hint = document.createElement('span');
  hint.id = 'graph-canvas-hint'; hint.className = 'graph-canvas-hint';
  const slot = document.createElement('div');
  slot.className = 'graph-canvas-slot';
  bar.append(label, select, hint); shell.append(bar, slot); container.append(shell);
  let data = { cards: [], chapters: [] }, scopes = [], active = null, scope = null;
  let visible = false, switching = false, busy = false, pendingScope = null;
  let preferenceKey = null, initialization = null, lastContext;

  function controls() {
    select.disabled = switching || busy || !scopes.length;
    select.value = scope || '';
    select.title = scopes.find(item => item.key === scope)?.label || '';
    hint.textContent = scope === 'all' ? '全局画布 · 独立保存排布' : '仅此范围 · 排布与视野独立保存';
  }
  function defaultScope() { return scopes[0]?.key || 'unfiled'; }
  function validScope(value) { return scopes.some(item => item.key === value); }
  function remember() {
    if (preferenceKey && scope) try { localStorage.setItem(preferenceKey, JSON.stringify({ scope, context: lastContext })); } catch { /* Optional viewing preference. */ }
  }
  async function initialize() {
    if (!initialization) initialization = (async () => {
      try {
        const response = await request('/workspace-info');
        if (!response.ok) return;
        const info = await response.json();
        if (typeof info?.dataDirectory !== 'string') return;
        const directory = info.dataDirectory.trim().replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase();
        preferenceKey = `zhiyue.graph-active-canvas.v1:${directory}`;
        const saved = JSON.parse(localStorage.getItem(preferenceKey));
        if (!scope && validScope(saved?.scope)) {
          scope = saved.scope;
          lastContext = saved.context;
        }
      } catch { /* A missing preference must not prevent opening a canvas. */ }
    })();
    await initialization;
  }
  function onBusyChange(value) {
    busy = value; controls();
    schedulePendingSwitch();
  }
  function schedulePendingSwitch() {
    queueMicrotask(() => {
      if (!busy && !switching && visible && pendingScope) switchTo(pendingScope);
    });
  }
  async function switchTo(next) {
    if (!validScope(next)) next = defaultScope();
    if (switching || busy) { pendingScope = next; controls(); return false; }
    pendingScope = null;
    if (active && scope === next) { await active.setVisible(visible); return true; }
    switching = true; controls();
    try {
      if (active && !await active.prepareToLeave()) return false;
      active?.destroy();
      scope = next;
      active = createGraphView(slot, { ...options, scope, onBusyChange });
      active.update(scopedGraphData(scope, data.cards, data.chapters));
      remember(); controls();
      await active.setVisible(visible);
      return true;
    } finally {
      switching = false; controls();
      schedulePendingSwitch();
    }
  }
  select.addEventListener('change', () => switchTo(select.value));
  return {
    update(next) {
      data = next;
      scopes = graphScopes(data.cards, data.chapters);
      select.replaceChildren(...scopes.map(item => new Option(item.label, item.key)));
      if (scope && !validScope(scope)) {
        const previousRoot = scope.startsWith('folder:') ? Number(scope.slice(7)) : 'all';
        pendingScope = scopeForFolder(previousRoot, data.chapters) || defaultScope();
        schedulePendingSwitch();
      }
      controls();
      return active?.update(scopedGraphData(scope, data.cards, data.chapters));
    },
    async setVisible(next) {
      visible = Boolean(next);
      if (!visible) { active?.setVisible(false); return; }
      await initialize();
      if (!visible) return;
      const context = options.getCurrentFolder ? options.getCurrentFolder() : 'all';
      const inferred = context !== lastContext ? scopeForFolder(context, data.chapters) : null;
      lastContext = context;
      const target = inferred || pendingScope || (validScope(scope) ? scope : defaultScope());
      await switchTo(target);
    },
    focusSearch() { active?.focusSearch(); },
    hasUnsavedChanges() { return switching || Boolean(active?.hasUnsavedChanges()); }
  };
}
