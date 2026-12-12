import { request } from './bridge.js';

// These are per-directory viewing preferences, never the notes or their backup.
export function createWorkspaceMemory(state, actions) {
  const $ = id => document.getElementById(id);
  const panes = { sidebar: document.querySelector('.sidebar'), list: $('note-library'), reading: document.querySelector('.reading-pane') };
  let key = null;
  let ready = false;
  let restoring = false;
  let listHidden = false;
  let sidebarHidden = false;
  const shell = document.querySelector('.app-shell');
  const wideLayout = window.matchMedia('(min-width: 981px)');
  const listButtons = ['toggle-note-list', 'hide-note-list', 'show-note-list'].map($);
  shell.classList.add('sidebar-restoring');
  let scrollTimer = null;
  let scroll = { sidebar: 0, list: 0, reading: 0 };

  function remember() {
    if (!ready || restoring || !key || $('appearance-dialog').open) return;
    for (const [name, pane] of Object.entries(panes)) {
      if (pane.getClientRects().length && !(name === 'sidebar' && sidebarHidden) && !(name === 'list' && listHidden && wideLayout.matches)) scroll[name] = pane.scrollTop;
    }
    try {
      localStorage.setItem(key, JSON.stringify({
        version: 1, folder: state.folder, noteId: state.note?.id ?? null,
        collapsed: [...state.collapsed], keyword: $('search-input').value,
        category: $('category-filter').value, searchField: $('search-field').value,
        searchDescendants: $('search-descendants').checked, listHidden, sidebarHidden, scroll
      }));
    } catch { /* Viewing and saving notes must work even when preferences cannot be saved. */ }
  }

  function applyListVisibility() {
    const hidden = listHidden && wideLayout.matches;
    $('files-view').classList.toggle('list-hidden', listHidden);
    if (hidden && panes.list.contains(document.activeElement)) $('show-note-list').focus({ preventScroll: true });
    panes.list.inert = hidden;
    panes.list.setAttribute('aria-hidden', String(hidden));
    const label = listHidden ? '展开笔记列表' : '收起笔记列表';
    for (const button of listButtons) {
      button.title = label;
      button.setAttribute('aria-label', label);
      button.setAttribute('aria-expanded', String(!listHidden));
      const text = button.querySelector('.pane-toggle-label');
      if (text) text.textContent = listHidden ? '展开列表' : '收起列表';
    }
    if (!hidden && document.activeElement === $('show-note-list')) panes.list.focus({ preventScroll: true });
  }

  function setListHidden(hidden) {
    if (ready && !restoring) remember();
    listHidden = Boolean(hidden);
    applyListVisibility();
    if (!listHidden && ready && !restoring) panes.list.scrollTop = scroll.list;
    remember();
  }

  function setSidebarHidden(hidden) {
    if (ready && !restoring) remember();
    sidebarHidden = Boolean(hidden);
    const button = $('toggle-sidebar');
    if (sidebarHidden && panes.sidebar.contains(document.activeElement)) button.focus({ preventScroll: true });
    panes.sidebar.inert = sidebarHidden;
    panes.sidebar.setAttribute('aria-hidden', String(sidebarHidden));
    shell.classList.toggle('sidebar-hidden', sidebarHidden);
    const label = sidebarHidden ? '展开目录' : '收起目录';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-expanded', String(!sidebarHidden));
    button.querySelector('.pane-toggle-label').textContent = label;
    if (!sidebarHidden && ready && !restoring) panes.sidebar.scrollTop = scroll.sidebar;
    remember();
  }

  async function restore() {
    if (ready || restoring) return;
    restoring = true;
    try {
      const response = await request('/workspace-info');
      if (!response.ok) return;
      const info = await response.json();
      if (typeof info?.dataDirectory !== 'string' || !info.dataDirectory.trim()) return;
      const directory = info.dataDirectory.trim().replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase();
      key = `zhiyue.workspace-ui.v1:${directory}`;
      actions.restoreSizes?.(directory);
      actions.restoreLibrary?.(directory);
      actions.restoreAppearance?.(directory);
      const saved = JSON.parse(localStorage.getItem(key));
      if (!saved || typeof saved !== 'object' || Array.isArray(saved) || saved.version !== 1) return;

      state.folder = saved.folder === null || ['all', 'favorites', 'recent'].includes(saved.folder) || state.chapters.some(folder => folder.id === saved.folder) ? saved.folder : 'all';
      state.collapsed = new Set(Array.isArray(saved.collapsed) ? saved.collapsed.filter(id => state.chapters.some(folder => folder.id === id)) : []);
      $('search-input').value = typeof saved.keyword === 'string' && saved.keyword.length <= 1000 ? saved.keyword : '';
      $('search-field').value = ['all', 'title', 'body'].includes(saved.searchField) ? saved.searchField : 'all';
      $('search-descendants').checked = saved.searchDescendants === true;
      actions.renderCategories();
      const category = typeof saved.category === 'string' && saved.category.length <= 100 ? saved.category : '';
      if (category && ![...$('category-filter').options].some(option => option.value === category)) $('category-filter').add(new Option(`${category}（暂无笔记）`, category));
      $('category-filter').value = category;
      actions.setView('files');
      setListHidden(saved.listHidden === true);
      setSidebarHidden(saved.sidebarHidden === true);
      actions.renderTree();
      actions.renderNotes();
      if (Number.isSafeInteger(saved.noteId) && saved.noteId > 0) await actions.selectNote(saved.noteId);

      const cover = $('note-cover');
      if (!cover.hidden && cover.src && !cover.complete) await cover.decode().catch(() => {});
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      for (const [name, pane] of Object.entries(panes)) {
        const position = saved.scroll?.[name];
        scroll[name] = Number.isFinite(position) && position >= 0 ? position : 0;
        if (pane.getClientRects().length) pane.scrollTop = scroll[name];
      }
    } catch { /* Missing, outdated or damaged UI preferences do not block the workspace. */ }
    finally {
      // Apply the restored layout before enabling transitions for later user toggles.
      void panes.sidebar.offsetWidth;
      shell.classList.remove('sidebar-restoring');
      restoring = false; ready = true; remember();
    }
  }

  for (const button of listButtons) button.addEventListener('click', () => {
    actions.setView('files');
    setListHidden(!listHidden);
  });
  wideLayout.addEventListener('change', applyListVisibility);
  $('toggle-sidebar').addEventListener('click', () => setSidebarHidden(!sidebarHidden));
  for (const pane of Object.values(panes)) {
    pane.addEventListener('scroll', () => {
      if (!ready || restoring) return;
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(remember, 100);
    }, { passive: true });
  }
  window.addEventListener('pagehide', remember);
  return { restore, remember, setListHidden, setSidebarHidden };
}
