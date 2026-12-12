import { request } from './bridge.js';
import { createGraphCanvases } from './graph-canvases.js';
import { createLibrary, collections } from './library.js';
import { createTrash } from './trash.js';
import { createEditorDrafts } from './editor-drafts.js';
import { createShortcutHelp, matchShortcut, moveRowFocus } from './shortcuts.js';
import { createAppearance } from './appearance.js';
import { createWorkspaceMemory } from './workspace-memory.js';
import { createEditorRelations } from './editor-relations.js';
import { createFolderProperties } from './folder-properties.js';
import { matchesSearch, searchRank, appendSearchHighlights, searchSnippet } from './search-utils.js';
import { createReadingSearch } from './reading-search.js';
import { parseNoteLinks } from './note-links.js';
import { createEditorNoteLinks } from './editor-note-links.js';
import { createReadingExport } from './reading-export.js';
import { createReadingImport } from './reading-import.js';
import { createRichEditor } from './rich-editor.js';
import { renderRichBody, normalizeRichBody, richBodyToText } from './rich-body.js';
import { createPanelSizing } from './panel-sizing.js';
import { createDialogSizing } from './dialog-sizing.js';
import { createEditorPositions } from './editor-position.js';
import { ReviewRound } from './review-round.js';

const $ = id => document.getElementById(id);
const noteBodyLimitBytes = 1024 * 1024;
const textEncoder = new TextEncoder();
const state = { cards: [], chapters: [], folder: 'all', note: null, busy: false, loaded: false, view: 'files', collapsed: new Set(), read: 0, detailRead: 0, editorVersion: 0, editor: null, drag: null };
let reviewRound = new ReviewRound([]);
let reviewScopeKey = '';
let reviewingWeakNotes = false;
let pendingReviewRound = null;
let objectUrl = null;
let searchTimer = null;
let searchComposing = false;
let messageTimer = null;
let relatedRead = 0;
const readingPane = document.querySelector('.reading-pane');
const readingPositions = new Map();
const readingSearch = createReadingSearch({ getCards: () => state.cards, onOpenLink: openInlineNote });
const noteTextCache = new WeakMap();
const noteLinkHistory = [];
let navigatingLink = false;
let linkInteraction = 0;
for (const event of ['pointerdown', 'wheel', 'keydown']) document.addEventListener(event, () => { if (navigatingLink) linkInteraction++; }, { passive: true });
let renderedSearchQuery = '';
let readingInteraction = 0;
for (const event of ['pointerdown', 'wheel', 'keydown']) readingPane.addEventListener(event, () => { readingInteraction++; }, { passive: true });
const folderAnimations = new Map();
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
let workspaceMemory;
const editorRelations = createEditorRelations({ getCards: () => state.cards, folderPath, onChange: () => {
  if (state.editor) state.editor.saveFailed = false;
  editorMessage('关联已修改，点击“保存”后生效；正文草稿不包含关联修改。');
} });
const folderProperties = createFolderProperties();
const bodyEditor = createRichEditor({ host: $('body-input'), isBusy: () => state.busy,
  onChange: () => { updateBodySize(); editorChanged(); }, onMessage: editorMessage });
const editorPositions = createEditorPositions({ bodyEditor, getEditor: () => state.editor });
createEditorNoteLinks({ bodyEditor, getCards: () => state.cards, getEditorId: () => state.editor?.id ?? null, folderPath });
const readingExport = createReadingExport({ getCards: () => state.cards, getFolders: () => state.chapters,
  getCurrentNoteId: () => state.note?.id ?? null, getCurrentFolder: () => isCollection() ? 'all' : state.folder,
  isBusy: () => state.busy || !state.loaded, notify: message });
const readingImport = createReadingImport({ isBusy: () => state.busy || !state.loaded,
  notify: message, onImported: showImportedFolder });
const drafts = createEditorDrafts({ getEditor: () => state.editor, getValues: editorValues,
  getCards: () => state.cards, getFolders: () => state.chapters, isBusy: () => state.busy,
  openEditor, openSavedNote: openNoteInFolder, status: editorMessage, notify: message });
const trash = createTrash({ isBusy: () => state.busy || !state.loaded, setBusy,
  onRestore: id => reloadAll(id, { revealPreferred: true }), notify: message });
const library = createLibrary({ getCards: () => state.cards, noteText, folderPath,
  onOpen: async (id, query) => {
    if (state.busy || (state.editor && !await closeEditor())) return;
    clearTimeout(searchTimer);
    $('search-input').value = ''; $('category-filter').value = '';
    if (await openNoteInFolder(id) && state.note?.id === id && state.view === 'files') {
      $('note-title').focus({ preventScroll: true });
      readingSearch.showQuickHits(query);
    }
  },
  onChange: renderNotes, notify: message });
const graph = createGraphCanvases($('graph-view'), {
  getCurrentFolder: () => isCollection() ? 'all' : state.folder,
  onOpenNote: openNoteInFolder,
  onEditNote: editNoteProperties,
  getFolderActions: graphFolderActions,
  onChanged: () => reloadAll(),
  onMessage: (text, isError) => message(text, isError)
});
const contextMenu = node('div', 'workspace-context-menu');
contextMenu.id = 'workspace-context-menu';
contextMenu.hidden = true;
contextMenu.setAttribute('role', 'menu');
document.body.append(contextMenu);
let contextTrigger = null;

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}
function treeIcon(kind, className) {
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('class', className);
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('fill', 'none');
  icon.setAttribute('stroke', 'currentColor');
  icon.setAttribute('stroke-width', '1.6');
  icon.setAttribute('stroke-linecap', 'round');
  icon.setAttribute('stroke-linejoin', 'round');
  icon.setAttribute('aria-hidden', 'true');
  const paths = kind === 'folder'
    ? ['M3 7V5a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z', 'M3 9h18']
    : kind === 'note' ? ['M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z', 'M14 3v6h6', 'M8 13h8M8 17h5']
      : ['m9 5 7 7-7 7'];
  for (const d of paths) {
    const path = document.createElementNS(icon.namespaceURI, 'path');
    path.setAttribute('d', d); icon.append(path);
  }
  return icon;
}
function positiveId(value) { return Number.isSafeInteger(value) && value > 0; }
function message(text, isError = false) {
  clearTimeout(messageTimer);
  $('workspace-message').textContent = text;
  $('workspace-message').classList.toggle('error', isError);
  $('workspace-message').hidden = !text;
  if (text && !isError) messageTimer = setTimeout(() => { $('workspace-message').hidden = true; }, 6500);
}
function editorMessage(text, isError = false) {
  if (!isError && state.editor && (state.editor.coverAction !== 'none' || editorRelations.dirty()) &&
      (text.startsWith('正文草稿已保留') || text === '正文与已保存内容一致。')) text += ' 封面或关联还有修改，请点击保存。';
  $('editor-message').textContent = text;
  $('editor-message').classList.toggle('error', isError);
  refreshEditorSaveState();
}
function refreshEditorSaveState() {
  const editor = state.editor;
  if (!editor) return;
  const draftSaved = $('editor-message').textContent.startsWith('正文草稿已保留');
  const status = editor.saving || editor.pending ? 'saving' : editor.saveFailed ? 'error' : draftSaved ? 'draft' : (!editor.id || editorDirty()) ? 'unsaved' : 'saved';
  const indicator = $('editor-save-state');
  indicator.dataset.state = status;
  const label = { saving: '保存中…', error: '保存未完成', draft: '草稿已保留', unsaved: '未保存', saved: '已保存' }[status];
  if (indicator.textContent !== label) indicator.textContent = label;
  indicator.title = status === 'saved' ? '笔记内容、封面和关联修改均已保存到本机。' : '正文草稿不等于正式保存，点击保存会应用全部修改。';
}
let autoTimer, composing = false;
function acceptSavedNote(editor, saved) {
  const index = state.cards.findIndex(item => item.id === saved.id);
  if (index === -1) state.cards.push(saved);
  else state.cards[index] = saved;
  if (state.note?.id === saved.id) state.note = saved;
  editor.refreshOnClose = true;
}
function editorChanged() {
  const editor = state.editor;
  if (!editor) return;
  editor.saveFailed = false;
  drafts.changed();
  clearTimeout(autoTimer);
  if (editor.id) autoTimer = setTimeout(() => autoSave(editor), 1800);
}
$('note-form').addEventListener('compositionstart', () => { composing = true; clearTimeout(autoTimer); });
$('note-form').addEventListener('compositionend', () => { composing = false; editorChanged(); });

// Saving a snapshot never disables the input or restores a stale cursor. A newer edit gets its own draft.
async function autoSave(editor, leaving = false) {
  if (editor.pending) await editor.pending;
  if (state.editor !== editor || !editor.id || editor.saving || composing || bodyEditor.isUploading() || (!leaving && state.busy)) return;
  const values = editorValues(), serialized = JSON.stringify(values);
  if (serialized === editor.baseline || !values.question.trim() || !values.answer.trim() || !values.category.trim() || !updateBodySize()) return;
  editor.pending = (async () => {
    try {
      editorMessage('正在自动保存…');
      const saved = await jsonRequest('/cards/' + editor.id, { ...writeOptions('PUT', values), timeoutMs: null });
      if (saved?.id !== editor.id) throw new Error('未能确认保存结果。');
      editor.contentSaved = editor.baseline = serialized;
      editor.saveFailed = false;
      acceptSavedNote(editor, saved);
      if (await drafts.flush() && JSON.stringify(editorValues()) === serialized) {
        editorMessage(editorRelations.dirty() || editor.coverAction !== 'none' ? '正文已保存。封面和关联需点击保存。' : '已自动保存到本机。');
      }
      if (editor.inline && !leaving) { renderTree(); renderNotes(); }
    } catch (error) {
      editor.saveFailed = true;
      editorMessage('自动保存未完成。' + error.message + ' 请重试保存。', true);
    }
  })();
  refreshEditorSaveState();
  await editor.pending;
  editor.pending = null;
  refreshEditorSaveState();
}
function updateBodySize() {
  const body = bodyEditor.getValue();
  const bytes = textEncoder.encode(body.answer).length;
  const richBytes = textEncoder.encode(body.richBody || '').length;
  const tooManySegments = body.richBody && JSON.parse(body.richBody).ops.length > 20000;
  const excess = bytes - noteBodyLimitBytes;
  $('body-size').textContent = excess > 0
    ? `正文超过 1 MiB 上限，多出 ${excess.toLocaleString('zh-CN')} 字节；请拆分为多篇笔记。`
    : richBytes > 4 * noteBodyLimitBytes ? '排版内容超过 4 MiB，请拆分笔记或清除部分格式。'
      : tooManySegments ? '排版片段超过 20,000 个，请拆分笔记或清除部分格式。'
      : `正文容量 ${(bytes / 1024).toLocaleString('zh-CN', { maximumFractionDigits: 1 })} / 1,024 KiB · 图片单独保存在本机`;
  const valid = excess <= 0 && richBytes <= 4 * noteBodyLimitBytes && !tooManySegments;
  $('body-size').classList.toggle('error', !valid);
  $('body-input').setAttribute('aria-invalid', String(!valid));
  return valid;
}
function reason(response, fallback = '本地数据读写未完成，请重新读取后核对。') {
  if (response.status === 400) return '输入内容不符合要求，请检查名称、正文或所选图片。';
  if (response.status === 404) return '这条笔记或文件夹已不存在，请重新读取后选择。';
  if (response.status === 409) return '该操作与已有关系冲突，原有内容已保留。';
  if (response.status === 413) return '图片太大，请选择不超过 5 MB 的图片。';
  if (response.status === 415) return '请选择 PNG 或 JPG 图片。';
  return fallback;
}
async function jsonRequest(path, options) {
  const response = await request(path, options);
  if (!response.ok) throw new Error(reason(response));
  return response.json();
}
function writeOptions(method, value) {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) };
}
function setBusy(value) {
  state.busy = value;
  folderProperties.setBusy(value);
  if (value) closeContextMenu();
  $('editor-fields').disabled = value;
  bodyEditor.setEnabled(!value);
  for (const id of ['new-note', 'empty-create', 'new-folder', 'save-note', 'finish-edit', 'close-editor', 'insert-note-link', 'import-reading-button', 'export-reading-button', 'save-folder', 'close-folder', 'cancel-folder', 'folder-name', 'locate-note', 'edit-note', 'delete-note', 'folder-up', 'folder-down', 'rename-folder', 'delete-folder']) $(id).disabled = value;
  document.querySelectorAll('.tree-note-button, .folder-row, .note-button').forEach(element => { element.draggable = !value; });
  for (const id of ['note-form', 'folder-form', 'move-form']) $(id).setAttribute('aria-busy', String(value));
  if (!value) renderFolderTools();
  updateLinkBack();
}
function noteText(card) {
  if (!card) return '';
  let cached = noteTextCache.get(card);
  if (!cached || cached.answer !== card.answer || cached.richBody !== card.richBody) {
    const rich = normalizeRichBody(card.richBody);
    cached = { answer: card.answer, richBody: card.richBody, text: rich ? richBodyToText(rich) : parseNoteLinks(card.answer).text };
    noteTextCache.set(card, cached);
  }
  return cached.text;
}
function folderPath(id) {
  if (id === null || id === undefined) return '未归类';
  const parts = [];
  const visited = new Set();
  let current = id;
  while (current !== null && !visited.has(current)) {
    visited.add(current);
    const chapter = state.chapters.find(item => item.id === current);
    if (!chapter) { parts.unshift(`文件夹 #${current}`); break; }
    parts.unshift(chapter.name);
    current = chapter.parentId;
  }
  return parts.join(' / ');
}
function siblings(parentId) {
  return state.chapters.filter(item => (item.parentId ?? null) === (parentId ?? null)).sort((a, b) => a.position - b.position || a.id - b.id);
}
function isCollection(folder = state.folder) { return folder === 'favorites' || folder === 'recent'; }
function currentParent() { return typeof state.folder === 'number' ? state.folder : null; }
function toggleFolder(chapter, toggle, contents) {
  const collapsed = !state.collapsed.has(chapter.id);
  const fromHeight = contents.hidden ? 0 : contents.getBoundingClientRect().height;
  const fromOpacity = contents.hidden ? 0 : Number(getComputedStyle(contents).opacity);
  folderAnimations.get(chapter.id)?.cancel();
  folderAnimations.delete(chapter.id);
  if (collapsed) state.collapsed.add(chapter.id); else state.collapsed.delete(chapter.id);
  workspaceMemory?.remember();
  toggle.setAttribute('aria-expanded', String(!collapsed));
  toggle.setAttribute('aria-label', `${collapsed ? '展开' : '收起'} ${chapter.name}`);
  contents.inert = collapsed;
  if (reducedMotion.matches) {
    contents.hidden = collapsed;
    contents.classList.remove('animating');
    return;
  }
  contents.hidden = false;
  contents.classList.add('animating');
  const animation = contents.animate([
    { height: `${fromHeight}px`, opacity: fromOpacity },
    { height: `${collapsed ? 0 : contents.scrollHeight}px`, opacity: collapsed ? 0 : 1 }
  ], { duration: 240, easing: 'cubic-bezier(.2, .7, .2, 1)', fill: 'both' });
  folderAnimations.set(chapter.id, animation);
  animation.onfinish = () => {
    if (folderAnimations.get(chapter.id) !== animation) return;
    contents.hidden = collapsed;
    contents.classList.remove('animating');
    folderAnimations.delete(chapter.id);
    animation.cancel();
  };
}
function renderTree() {
  closeContextMenu();
  for (const animation of folderAnimations.values()) animation.cancel();
  folderAnimations.clear();
  const tree = $('folder-tree');
  const focused = document.activeElement;
  const focusedRow = tree.contains(focused) ? focused.closest('.folder-row, .tree-note-button') : null;
  const focusSelector = focusedRow?.matches('.tree-note-button') ? `.tree-note-button[data-id="${focusedRow.dataset.id}"]`
    : focusedRow ? `.folder-row[data-id="${focusedRow.dataset.id}"] .${focused.matches('.folder-toggle') ? 'folder-toggle' : 'folder-open'}` : null;
  tree.replaceChildren();
  const visited = new Set();
  function renderTreeNote(card, depth, parent) {
    const row = node('li', 'tree-note-row');
    row.dataset.depth = String(depth);
    row.style.setProperty('--indent', `${Math.min(depth, 8) * 16}px`);
    const button = node('button', 'tree-note-button');
    button.type = 'button';
    button.dataset.id = String(card.id);
    button.setAttribute('aria-haspopup', 'menu');
    button.classList.toggle('selected', state.note?.id === card.id);
    button.setAttribute('aria-pressed', String(state.note?.id === card.id));
    button.title = `${card.question}\n${folderPath(card.chapterId)} · 点击阅读；右键操作；拖动归档`;
    button.draggable = !state.busy;
    const icon = treeIcon('note', 'tree-note-icon');
    button.append(icon, node('span', 'tree-note-name', card.question));
    button.addEventListener('click', () => openNoteInFolder(card.id));
    button.addEventListener('dragstart', event => startDrag(event, 'note', card.id));
    row.append(button);
    parent.append(row);
  }
  function renderBranch(chapter, depth, parent) {
    if (visited.has(chapter.id)) return;
    visited.add(chapter.id);
    const children = siblings(chapter.id);
    const cards = state.cards.filter(card => card.chapterId === chapter.id);
    const expandable = children.length > 0 || cards.length > 0;
    const branch = node('li', 'folder-branch');
    branch.dataset.id = String(chapter.id);
    const row = node('div', 'folder-row');
    const contents = node('ul', 'folder-children');
    contents.style.setProperty('--parent-indent', `${Math.min(depth, 8) * 16}px`);
    contents.hidden = !expandable || state.collapsed.has(chapter.id);
    contents.inert = contents.hidden;
    row.dataset.id = String(chapter.id);
    row.dataset.depth = String(depth);
    row.style.setProperty('--indent', `${Math.min(depth, 8) * 16}px`);
    row.classList.toggle('selected', state.folder === chapter.id);
    row.draggable = !state.busy;
    const toggle = node('button', 'folder-toggle');
    const chevron = treeIcon('chevron', 'folder-chevron');
    toggle.append(chevron);
    toggle.type = 'button';
    toggle.title = expandable ? '展开或收起笔记与子文件夹' : '空文件夹';
    toggle.setAttribute('aria-label', `${state.collapsed.has(chapter.id) ? '展开' : '收起'} ${chapter.name}`);
    if (expandable) toggle.setAttribute('aria-expanded', String(!state.collapsed.has(chapter.id)));
    toggle.disabled = !expandable;
    toggle.addEventListener('click', () => toggleFolder(chapter, toggle, contents));
    const button = node('button', 'folder-open');
    button.type = 'button';
    button.title = folderPath(chapter.id);
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-pressed', String(state.folder === chapter.id));
    const count = cards.length;
    const countLabel = node('span', 'folder-count', String(count));
    countLabel.hidden = count === 0;
    countLabel.title = `此文件夹直接收纳 ${count} 篇笔记，不受搜索和分类筛选影响`;
    button.setAttribute('aria-label', `${chapter.name}，直属笔记 ${count} 篇`);
    button.append(treeIcon('folder', 'folder-icon'), node('span', 'folder-name', chapter.name), countLabel);
    button.addEventListener('click', () => chooseFolder(chapter.id));
    row.append(toggle, button);
    row.addEventListener('dragstart', event => startDrag(event, 'folder', chapter.id));
    row.addEventListener('dragover', event => folderDragOver(event, row));
    row.addEventListener('dragleave', event => { if (!row.contains(event.relatedTarget)) clearDropClasses(row); });
    row.addEventListener('drop', event => dropOnFolder(event, chapter, row));
    branch.append(row, contents);
    parent.append(branch);
    for (const child of children) renderBranch(child, depth + 1, contents);
    for (const card of cards) renderTreeNote(card, depth + 1, contents);
  }
  for (const root of siblings(null)) renderBranch(root, 0, tree);
  for (const chapter of state.chapters) if (!visited.has(chapter.id)) renderBranch(chapter, 0, tree);
  for (const card of state.cards) if (card.chapterId == null) renderTreeNote(card, 0, tree);
  $('folder-empty').hidden = state.chapters.length !== 0 || state.cards.length !== 0;
  $('all-notes').classList.toggle('selected', state.folder === 'all');
  $('all-notes').setAttribute('aria-pressed', String(state.folder === 'all'));
  $('unfiled-notes').classList.toggle('selected', state.folder === null);
  $('unfiled-notes').setAttribute('aria-pressed', String(state.folder === null));
  $('total-count').textContent = String(state.cards.length);
  $('total-count').title = `全部 ${state.cards.length} 篇笔记，不受搜索和分类筛选影响`;
  const unfiledCount = state.cards.filter(card => card.chapterId == null).length;
  $('unfiled-count').textContent = String(unfiledCount);
  $('unfiled-count').title = `未放入文件夹的 ${unfiledCount} 篇笔记，不受搜索和分类筛选影响`;
  renderFolderTools();
  if (focusSelector && !focused.isConnected && document.activeElement === document.body) {
    const replacement = tree.querySelector(focusSelector);
    (replacement && !replacement.disabled ? replacement : tree).focus({ preventScroll: true });
  }
}
function renderFolderTools() {
  const selected = state.chapters.find(chapter => chapter.id === state.folder);
  $('folder-tools').hidden = !selected;
  if (!selected) return;
  const family = siblings(selected.parentId);
  const index = family.findIndex(chapter => chapter.id === selected.id);
  $('selected-folder-label').textContent = selected.name;
  $('folder-up').disabled = state.busy || index <= 0;
  $('folder-down').disabled = state.busy || index >= family.length - 1;
  $('rename-folder').disabled = state.busy;
  $('delete-folder').disabled = state.busy;
}
function chooseFolder(id, showList = true) {
  const changed = id !== state.folder;
  rememberReadingPosition();
  state.detailRead++;
  state.folder = id;
  if (state.view !== 'review') setView('files');
  $('files-view').classList.remove('reading');
  if (showList) workspaceMemory?.setListHidden(false);
  if (changed && showList) $('note-library').scrollTop = 0;
  renderTree();
  renderNotes();
}
function renderCategories() {
  const selected = $('category-filter').value;
  const candidates = notesInCurrentFolder().filter(card => matchesSearch({ title: card.question, body: noteText(card) }, $('search-input').value, $('search-field').value));
  const counts = new Map();
  for (const card of candidates) counts.set(card.category, (counts.get(card.category) || 0) + 1);
  const values = [...new Set(state.cards.map(card => card.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  $('category-filter').replaceChildren(new Option(`全部分类 · ${candidates.length}`, ''));
  for (const value of values) $('category-filter').add(new Option(`${value} · ${counts.get(value) || 0}`, value));
  if (selected && !values.includes(selected)) $('category-filter').add(new Option(`${selected}（暂无笔记）`, selected));
  $('category-filter').value = selected;
}
function notesInCurrentFolder(includeDescendants = $('search-descendants').checked) {
  if (isCollection()) return library.cardsFor(state.folder);
  const folders = new Set([state.folder]);
  if (typeof state.folder === 'number' && includeDescendants) {
    const pending = [state.folder];
    while (pending.length) {
      const parent = pending.pop();
      for (const folder of state.chapters) if (folder.parentId === parent && !folders.has(folder.id)) { folders.add(folder.id); pending.push(folder.id); }
    }
  }
  return state.cards.filter(card => state.folder === 'all' || folders.has(card.chapterId ?? null));
}
function filteredNotes(candidates = notesInCurrentFolder()) {
  const keyword = $('search-input').value.trim();
  const category = $('category-filter').value;
  const field = $('search-field').value;
  return candidates.filter(card => !category || card.category === category)
    .map(card => ({ card, rank: searchRank({ title: card.question, body: noteText(card) }, keyword, field) }))
    .filter(item => item.rank !== null)
    .sort((a, b) => a.rank - b.rank || (state.folder === 'recent' ? 0 : a.card.id - b.card.id)).map(item => item.card);
}
function childNoteCounts(cards) {
  if (cards.length || typeof state.folder !== 'number' || $('search-descendants').checked || notesInCurrentFolder(false).length) return null;
  const children = notesInCurrentFolder(true);
  if (!children.length) return null;
  return { total: children.length, matching: filteredNotes(children).length };
}
function childNoteHint(counts) {
  const hasFilters = $('category-filter').value || $('search-input').value.trim();
  return `子文件夹中共有 ${counts.total} 篇笔记。${hasFilters ? `当前条件匹配 ${counts.matching} 篇。` : ''}`;
}
function renderSearchControls(cards) {
  const keyword = $('search-input').value.trim();
  const category = $('category-filter').value;
  const folder = state.chapters.find(item => item.id === state.folder);
  const scope = folder ? folderPath(folder.id) : collections[state.folder] ?? '未归类';
  $('search-scope-label').textContent = `范围：${scope}${folder && $('search-descendants').checked ? '（含子文件夹）' : ''}`;
  $('search-scope-label').title = $('search-scope-label').textContent;
  $('search-all').hidden = state.folder === 'all';
  $('clear-search').hidden = !keyword;
  const chips = $('active-filters');
  const focusedKey = chips.contains(document.activeElement) ? document.activeElement.dataset.filter : null;
  chips.replaceChildren();
  function chip(key, label, reset) {
    const button = node('button', 'filter-chip', `${label} ×`);
    button.type = 'button'; button.dataset.filter = key;
    button.title = `清除${label}`; button.setAttribute('aria-label', button.title);
    button.addEventListener('click', () => { reset(); refreshFilteredSelection(); $('search-input').focus({ preventScroll: true }); });
    chips.append(button);
  }
  if (category) chip('category', `分类：${category}`, () => { $('category-filter').value = ''; });
  if ($('search-field').value !== 'all') chip('field', $('search-field').selectedOptions[0].textContent, () => { $('search-field').value = 'all'; });
  if (folder && $('search-descendants').checked) chip('descendants', '含子文件夹', () => { $('search-descendants').checked = false; });
  chips.hidden = !chips.childElementCount;
  if (focusedKey && document.activeElement === document.body) chips.querySelector(`[data-filter="${focusedKey}"]`)?.focus({ preventScroll: true });
  const globalCount = state.folder === 'all' ? 0 : state.cards.filter(card => (!category || card.category === category) && matchesSearch({ title: card.question, body: noteText(card) }, keyword, $('search-field').value)).length;
  $('empty-search-all').hidden = cards.length > 0 || !globalCount;
  $('empty-search-all').textContent = `搜索全部笔记 · ${globalCount} 篇`;
  $('empty-clear-filters').hidden = cards.length > 0 || !Boolean(keyword || category || $('search-field').value !== 'all');
}
function clearBlockingFilters(card) {
  const keyword = $('search-input').value.trim();
  if (!matchesSearch({ title: card.question, body: noteText(card) }, keyword, $('search-field').value)) $('search-input').value = '';
  if ($('category-filter').value && $('category-filter').value !== card.category) $('category-filter').value = '';
}
function expandFolderAncestors(id) {
  const visited = new Set();
  while (id != null && !visited.has(id)) {
    visited.add(id);
    state.collapsed.delete(id);
    id = state.chapters.find(chapter => chapter.id === id)?.parentId ?? null;
  }
}
async function openNoteInFolder(id, position) {
  const card = state.cards.find(item => item.id === id);
  if (!card) return false;
  clearBlockingFilters(card);
  expandFolderAncestors(card.chapterId);
  setView('files');
  chooseFolder(card.chapterId ?? null, false);
  const opened = await selectNote(id, true, position);
  return opened;
}
async function locateCurrentNote() {
  if (!state.note || state.busy) return;
  const id = state.note.id;
  expandFolderAncestors(state.note.chapterId);
  workspaceMemory?.setSidebarHidden(false);
  renderTree();
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  if (state.note?.id !== id) return;
  const target = $('folder-tree').querySelector(`.tree-note-button[data-id="${id}"]`);
  if (!target) return;
  const sidebar = document.querySelector('.sidebar');
  const bounds = sidebar.getBoundingClientRect();
  const row = target.getBoundingClientRect();
  const stickyHeight = document.querySelector('.sidebar-nav').getBoundingClientRect().height
    + (state.note.chapterId == null ? 0 : target.closest('.folder-branch')?.querySelector('.folder-row')?.getBoundingClientRect().height || 0);
  const available = Math.max(row.height, bounds.height - stickyHeight);
  sidebar.scrollTo({ top: Math.max(0, sidebar.scrollTop + row.top - bounds.top - stickyHeight - (available - row.height) / 2),
    behavior: reducedMotion.matches ? 'instant' : 'smooth' });
  target.focus({ preventScroll: true });
  workspaceMemory?.remember();
}
function linkContext() {
  return state.note ? { id: state.note.id, folder: state.folder, query: $('search-input').value,
    category: $('category-filter').value, field: $('search-field').value, descendants: $('search-descendants').checked,
    scroll: readingPane.scrollTop, listScroll: $('note-library').scrollTop } : null;
}
function updateLinkBack() {
  const source = noteLinkHistory.at(-1);
  $('back-note-link').hidden = !source || !state.note;
  $('back-note-link').disabled = navigatingLink || state.busy;
  $('back-note-link').title = source ? `Alt+← 返回：${state.cards.find(card => card.id === source.id)?.question || '来源笔记'}` : '';
}
async function restoreLinkContext(context) {
  const card = state.cards.find(item => item.id === context.id);
  if (!card) { message('来源笔记已被删除。', true); return false; }
  $('search-input').value = context.query; $('search-field').value = context.field;
  $('search-descendants').checked = context.descendants;
  renderCategories(); $('category-filter').value = context.category;
  const folder = context.folder === 'all' || isCollection(context.folder) || context.folder === null || state.chapters.some(item => item.id === context.folder) ? context.folder : 'all';
  chooseFolder(folder, false);
  if (!filteredNotes().some(item => item.id === card.id)) { clearBlockingFilters(card); chooseFolder(card.chapterId ?? null, false); }
  const interaction = linkInteraction;
  const opened = await selectNote(card.id, false, context.scroll);
  if (opened && state.note?.id === card.id && interaction === linkInteraction && state.view === 'files') {
    $('files-view').classList.add('reading');
    $('note-library').scrollTop = context.listScroll;
    readingPane.scrollTo({ top: context.scroll, behavior: 'instant' });
    $('note-title').focus({ preventScroll: true }); workspaceMemory?.remember();
  }
  return opened;
}
async function openInlineNote(id) {
  if (state.busy || navigatingLink || id === state.note?.id) return;
  if (!state.cards.some(card => card.id === id)) { message('这条链接的目标笔记已被删除。', true); return; }
  const source = linkContext();
  if (!source) return;
  navigatingLink = true; updateLinkBack(); clearTimeout(searchTimer);
  rememberReadingPosition();
  $('search-input').value = ''; $('category-filter').value = ''; $('search-field').value = 'all';
  try {
    const interaction = linkInteraction;
    const pending = openNoteInFolder(id, 0), requestVersion = state.detailRead;
    const opened = await pending;
    if (requestVersion !== state.detailRead) return;
    if (opened && state.note?.id === id) {
      noteLinkHistory.push(source);
      if (noteLinkHistory.length > 50) noteLinkHistory.shift();
      if (interaction === linkInteraction && state.view === 'files' && $('files-view').classList.contains('reading')) {
        readingPane.scrollTo({ top: 0, behavior: 'instant' }); $('note-title').focus({ preventScroll: true });
      }
      workspaceMemory?.remember();
    } else await restoreLinkContext(source);
  } finally { navigatingLink = false; updateLinkBack(); }
}
$('back-note-link').addEventListener('click', async () => {
  if (state.busy || navigatingLink || !noteLinkHistory.length) return;
  navigatingLink = true; updateLinkBack(); clearTimeout(searchTimer);
  const source = noteLinkHistory.at(-1);
  const fallback = linkContext(), interaction = linkInteraction;
  try {
    const pending = restoreLinkContext(source), requestVersion = state.detailRead;
    const opened = await pending;
    if (opened || !state.cards.some(card => card.id === source.id)) noteLinkHistory.pop();
    else if (fallback && requestVersion === state.detailRead && interaction === linkInteraction) await restoreLinkContext(fallback);
  }
  finally { navigatingLink = false; updateLinkBack(); }
});
function renderNotes() {
  closeContextMenu();
  const keyword = $('search-input').value.trim();
  const leavingSearch = Boolean(renderedSearchQuery) && !keyword;
  if (!renderedSearchQuery && keyword) rememberReadingPosition();
  renderCategories();
  const cards = filteredNotes();
  if (state.note && !cards.some(card => card.id === state.note.id)) clearDetail(false);
  const folder = state.chapters.find(chapter => chapter.id === state.folder);
  library.refresh(state.folder, state.note?.id);
  const firstRun = !state.cards.length && !state.chapters.length && state.folder === 'all' && !keyword;
  $('files-view').classList.toggle('first-run', firstRun);
  $('start-heading').textContent = firstRun ? '写下第一篇笔记' : '选择一篇笔记开始阅读';
  $('start-hint').textContent = firstRun ? '笔记保存在这台电脑上，无需注册。已有知页阅读版也可以直接导入。' : '按 Ctrl + P 可以在整个知识库里快速查找。';
  $('empty-import').hidden = !firstRun;
  document.querySelector('.first-steps').hidden = !firstRun;
  $('list-heading').textContent = folder ? folder.name : collections[state.folder] ?? '未归类';
  $('list-heading').title = $('list-heading').textContent;
  const category = $('category-filter').value;
  const hasFilters = Boolean(keyword || category);
  $('list-count').textContent = hasFilters ? `${cards.length} / ${notesInCurrentFolder().length} 篇` : `${cards.length} 篇`;
  $('list-count').title = hasFilters ? '匹配笔记数 / 当前文件夹范围内的笔记总数' : '当前文件夹范围内的笔记总数';
  $('search-descendants').disabled = !folder;
  $('list-context').textContent = keyword ? `找到 ${cards.length} 篇 · 标题更贴近的优先` : category ? `此分类下 ${cards.length} 篇笔记` : isCollection() ? (state.folder === 'recent' ? '按最近打开时间排列，最多显示 30 篇。' : '按 Ctrl+D 收藏或取消收藏。') : '';
  $('filter-active').textContent = category || $('search-field').value !== 'all' || folder && $('search-descendants').checked ? '· 已设置' : '';
  renderSearchControls(cards);
  const list = $('note-list');
  const focused = document.activeElement;
  const focusedId = list.contains(focused) ? focused.closest('.note-button')?.dataset.id : null;
  list.replaceChildren();
  for (const card of cards) {
    const item = node('li', 'note-item');
    const button = node('button', 'note-button');
    button.setAttribute('aria-haspopup', 'menu');
    button.type = 'button';
    button.dataset.id = String(card.id);
    button.classList.toggle('selected', state.note?.id === card.id);
    button.setAttribute('aria-pressed', String(state.note?.id === card.id));
    button.draggable = !state.busy;
    button.title = '点击阅读；右键可编辑、移动或删除；拖到文件夹可归档';
    const title = node('span', 'note-list-title');
    const excerpt = node('span', 'note-list-excerpt');
    appendSearchHighlights(title, card.question, $('search-field').value === 'body' ? '' : keyword);
    const bodyQuery = $('search-field').value === 'title' ? '' : keyword;
    appendSearchHighlights(excerpt, searchSnippet(noteText(card), bodyQuery), bodyQuery);
    if (library.isFavorite(card.id)) title.prepend(node('span', 'list-star', '★ '));
    button.append(title, excerpt);
    const meta = node('span', 'note-list-meta');
    const path = folderPath(card.chapterId);
    meta.title = path + ' · ' + card.category + ' · #' + card.id;
    meta.append(node('span', '', path), node('span', '', card.category === '未分类' ? '' : card.category));
    button.append(meta);
    button.addEventListener('click', () => {
      button.focus({ preventScroll: true });
      selectNote(card.id);
    });
    button.addEventListener('dragstart', event => startDrag(event, 'note', card.id));
    item.append(button); list.append(item);
  }
  $('list-empty').hidden = cards.length > 0;
  const children = childNoteCounts(cards);
  $('empty-title').textContent = children ? '此文件夹没有直属笔记' : hasFilters ? '没有匹配的笔记' : '这里还没有笔记';
  $('empty-hint').textContent = children ? childNoteHint(children) : hasFilters ? '试试其他关键词，或清除筛选。' : '点击“新建笔记”，写下第一个想法。';
  if (!hasFilters && isCollection()) {
    $('empty-title').textContent = state.folder === 'recent' ? '还没有阅读记录' : '还没有收藏';
    $('empty-hint').textContent = state.folder === 'recent' ? '打开笔记后会在这里留下记录。' : '右键单击笔记，选择「收藏笔记」。';
  }
  $('empty-include-descendants').hidden = !children?.matching;
  if (children?.matching) $('empty-include-descendants').textContent = `查看子文件夹中的 ${children.matching} 篇笔记`;
  if (state.note) {
    readingSearch.render(state.note, keyword, $('search-field').value);
    if (leavingSearch) readingPane.scrollTop = readingPositions.get(state.note.id) ?? 0;
  }
  renderedSearchQuery = keyword;
  updateLinkBack();
  document.querySelectorAll('.tree-note-button').forEach(button => {
    const selected = Number(button.dataset.id) === state.note?.id;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
  if (state.view === 'review') renderReview(cards);
  if (focusedId && !focused.isConnected && document.activeElement === document.body) {
    const replacement = list.querySelector(`.note-button[data-id="${focusedId}"]`);
    const target = replacement?.getClientRects().length ? replacement : list.getClientRects().length ? list : $('note-title');
    target.focus({ preventScroll: true });
  }
  workspaceMemory?.remember();
}
function renderReview(cards = filteredNotes()) {
  const keyword = $('search-input').value.trim(), category = $('category-filter').value;
  const includeChildren = typeof state.folder === 'number' && $('search-descendants').checked;
  const field = $('search-field').value;
  const ids = cards.map(card => card.id);
  const scopeKey = JSON.stringify([state.folder, includeChildren, keyword, field, category, ids]);
  if (reviewScopeKey !== scopeKey) {
    reviewScopeKey = scopeKey;
    reviewRound = new ReviewRound(ids);
    reviewingWeakNotes = false;
  }
  const path = collections[state.folder] ?? folderPath(state.folder);
  $('review-scope').textContent = [path, includeChildren && '含子文件夹', category && `分类：${category}`,
    keyword && `关键词：${keyword}`, field !== 'all' && $('search-field').selectedOptions[0].textContent,
    reviewingWeakNotes && '只练待巩固'].filter(Boolean).join(' · ');
  $('review-empty').hidden = ids.length > 0;
  $('review-content').hidden = !ids.length || reviewRound.complete;
  $('review-summary').hidden = !reviewRound.complete;
  if (!ids.length) {
    const children = childNoteCounts(cards);
    $('review-empty-hint').textContent = children ? `此文件夹没有直属笔记。${childNoteHint(children)}` : '调整文件夹或筛选条件，选一组想回顾的内容。';
    $('review-include-descendants').hidden = !children?.matching;
    if (children?.matching) $('review-include-descendants').textContent = `复习子文件夹中的 ${children.matching} 篇笔记`;
    return;
  }
  if (reviewRound.complete) {
    const total = reviewRound.ids.length, weak = reviewRound.retryIds.length;
    $('review-summary-counts').textContent = `已复习 ${total} 篇，记住了 ${total - weak} 篇，待巩固 ${weak} 篇。`;
    $('review-retry').hidden = !weak;
    $('review-retry').textContent = `只练待巩固的 ${weak} 篇`;
    return;
  }
  const card = cards.find(item => item.id === reviewRound.currentId);
  $('review-question').textContent = card.question;
  $('review-category').textContent = card.category;
  $('review-progress').textContent = `第 ${reviewRound.index + 1} / ${reviewRound.ids.length} 篇 · 已复习 ${reviewRound.results.size} 篇`;
  if (!renderRichBody($('review-answer'), card, { getNoteTitle: id => state.cards.find(note => note.id === id)?.question ?? null })) $('review-answer').textContent = noteText(card);
  renderReviewActions();
}
function renderReviewActions() {
  const { index, ids, revealed, saving, results, currentId } = reviewRound;
  $('review-previous').disabled = saving || index === 0;
  $('review-next').disabled = saving || index >= ids.length - 1;
  $('review-reveal').disabled = saving;
  $('review-reveal').textContent = revealed ? '收起正文' : '展开正文';
  $('review-reveal').setAttribute('aria-expanded', String(revealed));
  $('review-answer').hidden = !revealed;
  $('review-rating').hidden = !revealed || results.has(currentId);
  $('review-remembered').disabled = $('review-again').disabled = Boolean(pendingReviewRound);
  $('review-feedback').textContent = reviewRound.error || (pendingReviewRound ? '正在保存复习记录…'
    : results.has(currentId) ? `本轮已记录：${results.get(currentId) ? '记住了' : '待巩固'}` : '');
}
function focusReview() {
  $('review-view').scrollTop = 0;
  $(reviewRound.complete ? 'review-summary-title' : 'review-question').focus({ preventScroll: true });
}
async function rateReview(remembered) {
  if (pendingReviewRound) return;
  const round = reviewRound;
  const title = $('review-question').textContent;
  pendingReviewRound = round;
  const saving = round.rate(remembered, (id, value) => jsonRequest(`/cards/${id}/reviews`,
    { ...writeOptions('POST', { remembered: value }), timeoutMs: null }));
  renderReviewActions();
  const advanced = await saving;
  pendingReviewRound = null;
  if (state.view !== 'review' || round !== reviewRound) {
    if (round.error) message(`「${title}」的复习记录未保存。${round.error}`, true);
    if (state.view === 'review') renderReviewActions();
    return;
  }
  if (advanced) { renderReview(); focusReview(); }
  else renderReviewActions();
}
function moveReview(direction) {
  if (reviewRound.move(direction)) { renderReview(); focusReview(); }
}
async function reloadAll(preferredId = state.note?.id ?? null, { revealPreferred = false } = {}) {
  const version = ++state.read;
  const selectionVersion = state.detailRead;
  try {
    const [cards, chapters] = await Promise.all([jsonRequest('/cards'), jsonRequest('/chapters/all')]);
    if (version !== state.read) return false;
    if (!Array.isArray(cards) || !Array.isArray(chapters)) throw new Error('本地文件的内容格式不正确，请检查知识库文件。');
    state.cards = cards; state.chapters = chapters; state.loaded = true;
    void trash.refresh();
    if (typeof state.folder === 'number' && !chapters.some(chapter => chapter.id === state.folder)) state.folder = 'all';
    const preferred = cards.find(card => card.id === preferredId);
    if (revealPreferred && selectionVersion === state.detailRead && preferred) {
      if (state.folder !== 'all' && (!isCollection() || !notesInCurrentFolder().some(item => item.id === preferredId))) state.folder = preferred.chapterId ?? null;
      clearBlockingFilters(preferred);
      if (state.folder !== 'all') expandFolderAncestors(state.folder);
    }
    renderTree(); renderNotes();
    graph.update({ cards, chapters });
    if (selectionVersion === state.detailRead && preferredId && filteredNotes().some(card => card.id === preferredId)) await selectNote(preferredId, false);
    return true;
  } catch (error) {
    if (version === state.read) message(error.message || '暂时无法读取本地笔记，请重新读取。', true);
    return false;
  }
}
async function showImportedFolder(result) {
  if (!await reloadAll(null) || !state.chapters.some(folder => folder.id === result.folderId)) return false;
  clearTimeout(searchTimer);
  $('search-input').value = '';
  $('category-filter').value = '';
  $('search-field').value = 'all';
  $('search-descendants').checked = true;
  expandFolderAncestors(result.folderId);
  setView('files');
  chooseFolder(result.folderId);
  const first = filteredNotes()[0];
  return first ? selectNote(first.id) : true;
}
function clearDetail(cancelPending = true) {
  readingSearch.clear();
  rememberReadingPosition();
  if (cancelPending) state.detailRead++;
  relatedRead++;
  state.note = null;
  $('note-detail').hidden = true; $('reading-empty').hidden = false;
  $('files-view').classList.remove('reading');
}
function rememberReadingPosition() {
  if (!renderedSearchQuery && state.note && readingPane.getClientRects().length) readingPositions.set(state.note.id, readingPane.scrollTop);
}
async function selectNote(id, reveal = true, positionOverride) {
  if (!positiveId(Number(id)) || !filteredNotes().some(card => card.id === Number(id))) return false;
  const version = ++state.detailRead;
  state.loadingNote = version;
  try {
    const response = await request(`/cards/${id}`);
    if (version !== state.detailRead) return false;
    if (!response.ok) {
      if (response.status === 404 && state.note?.id === Number(id)) { clearDetail(); renderNotes(); }
      throw new Error(reason(response));
    }
    const card = await response.json();
    if (version !== state.detailRead || !filteredNotes().some(item => item.id === card.id)) return false;
    rememberReadingPosition();
    const position = positionOverride ?? readingPositions.get(card.id) ?? 0;
    const interaction = readingInteraction;
    state.note = card;
    state.loadingNote = null;
    if (reveal) library.visit(card.id);
    $('note-detail').hidden = false; $('reading-empty').hidden = true;
    $('note-breadcrumb').textContent = folderPath(card.chapterId);
    $('note-breadcrumb').title = $('note-breadcrumb').textContent;
    $('note-category').textContent = card.category;
    $('note-information').textContent = `笔记 #${card.id} · ${folderPath(card.chapterId)}`;
    $('note-cover').hidden = true; $('note-cover').removeAttribute('src');
    if (reveal) $('files-view').classList.add('reading');
    readingPane.scrollTop = position;
    renderNotes();
    await Promise.all([loadCover(card.id, version), loadRelatedNotes(card.id)]);
    if (version !== state.detailRead || state.note?.id !== card.id) return false;
    const cover = $('note-cover');
    if (!cover.hidden && !cover.complete) await cover.decode().catch(() => {});
    if (version !== state.detailRead || state.note?.id !== card.id) return false;
    if (interaction === readingInteraction) {
      if (!(reveal && $('search-input').value.trim() && readingSearch.jumpToFirst())) readingPane.scrollTop = position;
    }
    workspaceMemory?.remember();
    return true;
  } catch (error) {
    if (version === state.detailRead) message(error.message || '笔记读取失败，请重新读取。', true);
    return false;
  } finally {
    if (state.loadingNote === version) state.loadingNote = null;
  }
}
async function loadCover(id, version) {
  try {
    const response = await request(`/cards/${id}/cover`);
    if (version !== state.detailRead || state.note?.id !== id) return;
    if (response.status === 204) return;
    if (!response.ok) throw new Error(reason(response, '封面暂时无法读取。正文仍可阅读。'));
    const cover = await response.json();
    if (version !== state.detailRead || state.note?.id !== id) return;
    if (typeof cover.dataUrl === 'string' && /^data:image\/(png|jpeg);base64,/i.test(cover.dataUrl)) {
      $('note-cover').src = cover.dataUrl; $('note-cover').hidden = false;
    }
  } catch (error) { if (version === state.detailRead) message(error.message || '封面暂时无法读取。', true); }
}
async function loadRelatedNotes(id) {
  const version = ++relatedRead;
  const isCurrent = () => version === relatedRead && state.note?.id === id;
  const list = $('related-notes-list');
  list.replaceChildren();
  $('related-notes-count').textContent = '';
  $('related-notes-status').textContent = '正在读取关联…';
  $('related-notes-status').hidden = false;
  $('related-notes-retry').hidden = true;
  try {
    const relations = await jsonRequest('/note-relations');
    if (!isCurrent()) return;
    if (!Array.isArray(relations)) throw new Error('关联内容格式不正确。');
    const ids = new Set(relations.flatMap(relation => relation.sourceId === id ? [relation.targetId] : relation.targetId === id ? [relation.sourceId] : []));
    const cards = state.cards.filter(card => card.id !== id && ids.has(card.id));
    cards.sort((a, b) => a.question.localeCompare(b.question, 'zh-CN') || a.id - b.id);
    for (const card of cards) {
      const item = node('li');
      const button = node('button', 'related-note-button');
      button.type = 'button'; button.dataset.noteId = card.id;
      const text = node('span', 'related-note-text');
      text.append(node('span', 'related-note-title', card.question), node('span', 'related-note-path', folderPath(card.chapterId)));
      const arrow = node('span', 'related-note-arrow', '↗'); arrow.setAttribute('aria-hidden', 'true');
      button.append(text, arrow);
      button.addEventListener('click', () => openInlineNote(card.id));
      item.append(button); list.append(item);
    }
    $('related-notes-count').textContent = String(cards.length);
    $('related-notes-status').textContent = cards.length ? '' : '还没有相关笔记。可在笔记属性中添加，或在关系图连接“关联”点。';
    $('related-notes-status').hidden = cards.length > 0;
  } catch {
    if (!isCurrent()) return;
    $('related-notes-status').textContent = '暂时无法读取关联，正文仍可阅读。';
    $('related-notes-retry').hidden = false;
  }
}
async function deleteNote(id = state.note?.id) {
  const card = state.cards.find(item => item.id === id);
  if (state.busy || !card) return;
  const { question } = card;
  setBusy(true);
  try {
    const response = await request(`/cards/${id}`, { method: 'DELETE' });
    if (response.status !== 204) throw new Error(reason(response));
    if (state.note?.id === id) { clearDetail(); renderNotes(); }
    const refreshed = await reloadAll();
    message(refreshed ? '已移入回收站。' : '已移入回收站，列表读取失败。请重新读取。', !refreshed);
    const undo = node('button', 'undo-trash', '撤销 (Ctrl+Z)');
    undo.setAttribute('aria-keyshortcuts', 'Control+Z');
    undo.type = 'button'; undo.title = `恢复「${question}」`;
    undo.addEventListener('click', () => trash.restore(id));
    $('workspace-message').append(undo);
  } catch (error) { message(`${error.message || '无法确认删除结果。'} 请重新读取后核对。`, true); }
  finally { setBusy(false); }
}
function editorValues() {
  return { question: $('title-input').value, ...bodyEditor.getValue(), category: $('category-input').value };
}
function refreshCategoryOptions(value) {
  const selected = $('category-select').value;
  const categories = [...new Set(['未分类', ...state.cards.map(card => card.category), value].filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'zh-CN'));
  $('category-select').replaceChildren(...categories.map(category => new Option(category, category)), new Option('＋新建分类…', ''));
  $('category-select').value = selected;
}
function prepareCategoryPicker(value) {
  refreshCategoryOptions(value);
  $('category-select').value = value;
  $('category-input').value = value;
  setNewCategoryMode(!value);
}
function setNewCategoryMode(creating) {
  $('new-category-field').hidden = !creating;
  $('category-input').required = creating;
  $('category-hint').textContent = creating ? '保存笔记后，这个分类可供其他笔记选择。' : '用于筛选笔记，不改变文件夹归属。';
}
function chooseCategory() {
  const selected = $('category-select').value;
  $('category-input').value = selected;
  setNewCategoryMode(!selected);
  if (!selected) $('category-input').focus();
  editorChanged();
}
function editorDirty() {
  return Boolean(state.editor && (JSON.stringify(editorValues()) !== state.editor.baseline || editorRelations.dirty() || state.editor.coverAction !== 'none' || state.editor.id && !state.editor.membershipDone));
}
function releasePreview() { if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = null; } }
async function closeEditor(force = false) {
  if (state.busy && !force) return false;
  if (bodyEditor.isUploading()) { editorMessage('图片正在保存，请稍后再关闭编辑器。'); return false; }
  const editor = state.editor;
  if (!editor) return true;
  clearTimeout(autoTimer);
  const returnPosition = force ? null : editorPositions.captureReturn(editor);
  if (!force) {
    if ((editor.coverAction !== 'none' || editorRelations.dirty() || (editor.id && !editor.membershipDone)) &&
        !window.confirm('封面、关联或归档尚未保存。要放弃这些修改并关闭吗？正文会保留。')) return false;
    setBusy(true);
    try {
      if (editor.pending) await editor.pending;
      if (editor.id) await autoSave(editor, true);
      if (!await drafts.flush()) return false;
      if (JSON.stringify(editorValues()) !== editor.baseline) message('已保留在草稿箱，之后可以继续写。');
    } finally { setBusy(false); }
  }
  editorPositions.remember(state.editor);
  state.editorVersion++; state.editor = null; releasePreview(); editorRelations.clear();
  $('editor-dialog').close();
  leaveInline();
  if (!force && editor.refreshOnClose) {
    renderTree(); renderNotes(); graph.update({ cards: state.cards, chapters: state.chapters });
  }
  if (returnPosition && state.note) {
    readingPane.focus({ preventScroll: true });
    editorPositions.restoreReading(returnPosition, state.note);
  }
  drafts.refresh();
  return true;
}
async function editNote(id, options = {}) {
  if (state.busy) return;
  let card;
  setBusy(true);
  try { card = await jsonRequest(`/cards/${id}`); }
  catch (error) { message(error.message || '笔记读取失败，请重新读取后再编辑。', true); }
  finally { setBusy(false); }
  if (options.selection !== undefined && (state.detailRead !== options.selection || state.note?.id !== id)) return;
  if (card) openEditor(card, options);
}
function editNoteProperties(id) { return editNote(id, { properties: true, returnView: 'graph' }); }
function graphFolderActions(id) {
  const folder = state.chapters.find(item => item.id === id);
  if (!folder || state.busy) return [];
  const items = [
    { label: '在此新建笔记', action: () => openEditor(null, { folderId: id, returnView: 'graph' }) },
    { label: '新建子文件夹', action: () => openFolderDialog(null, id) },
    { label: '编辑属性', action: () => openFolderDialog(folder) }
  ];
  if (folder.parentId != null) items.push({ label: '移至顶层', action: () => moveFolder(id, null, null) });
  items.push({ label: '删除空文件夹', action: () => deleteFolder(id), danger: true,
    disabled: state.cards.some(card => card.chapterId === id) || state.chapters.some(item => item.parentId === id) });
  return items;
}
async function openEditor(card = null, { properties = false, rename = false, returnView = 'files', folderId = currentParent(), draft = null, reading = null } = {}) {
  if (state.busy) return;
  if (!state.loaded) { message('请先点击目录旁的“重新读取”，再打开编辑器。', true); return; }
  closeContextMenu();
  if (state.editor && !await closeEditor()) return;
  if (!drafts.allowOpen(card?.id)) return;
  state.detailRead++;
  const version = ++state.editorVersion;
  const values = card ? { question: card.question, answer: card.answer, richBody: card.richBody ?? null, category: card.category } : { question: '', answer: '', richBody: null, category: '未分类' };
  const targetFolder = card ? card.chapterId ?? null : folderId;
  state.editor = { draftKey: draft?.key, id: card?.id ?? null, targetFolder, returnView, properties, baseline: JSON.stringify(values), contentSaved: card ? JSON.stringify(values) : null, membershipDone: !!card || targetFolder === null, coverAction: 'none', coverFile: null, unknownCreate: false };
  editorRelations.prepare(card?.id ?? null);
  const initialValues = draft || values;
  $('title-input').value = initialValues.question; bodyEditor.setValue(initialValues); prepareCategoryPicker(initialValues.category);
  updateBodySize();
  $('cover-input').value = ''; $('editor-cover').hidden = true; $('editor-cover').removeAttribute('src'); $('editor-more').open = properties || !initialValues.category;
  $('editor-heading').textContent = rename ? '编辑标题 · 停笔后自动保存' : properties ? '编辑笔记属性' : card ? '编辑笔记' : '新建笔记';
  $('editor-location').textContent = folderPath(targetFolder);
  $('save-note').textContent = '保存';
  editorMessage(card ? '停止输入后自动保存正文 · Ctrl+S 保存全部修改' : '自动保留草稿 · Ctrl+S 保存为笔记');
  if (!$('workspace-message').classList.contains('error')) message('');
  const dialog = $('editor-dialog');
  const inline = state.view === 'files' && returnView === 'files' && !properties && !draft && card && state.note?.id === card.id;
  state.editor.inline = Boolean(inline);
  $('expand-editor').hidden = !inline;
  if (inline) {
    $('files-view').classList.add('editing', 'reading');
    $('files-view').append(dialog);
    dialog.show();
  } else dialog.showModal();
  $('title-input').focus(); resizeTitle();
  editorPositions.restore(state.editor, initialValues, { properties, draft, reading, rename });
  drafts.refresh();
  if (draft) {
    drafts.changed();
    if (draft.noteId && !card) $('editor-heading').textContent = '从草稿恢复为新笔记';
    editorMessage(draft.noteId && !card
      ? '原笔记已改变或不存在，草稿已恢复为新笔记，原内容不会被覆盖。'
      : '已恢复正文草稿，请核对后保存；未保存的封面需重新选择。');
  }
  if (card) {
    try {
      const response = await request(`/cards/${card.id}/cover`);
      if (version !== state.editorVersion || state.editor?.coverAction !== 'none') return;
      if (response.status === 200) {
        const cover = await response.json();
        if (version !== state.editorVersion || state.editor?.coverAction !== 'none') return;
        if (/^data:image\/(png|jpeg);base64,/i.test(cover.dataUrl)) { $('editor-cover').src = cover.dataUrl; $('editor-cover').hidden = false; }
      } else if (response.status !== 204) editorMessage('原有封面暂时无法读取；保存正文不会改变封面。', true);
    } catch { if (version === state.editorVersion) editorMessage('原有封面暂时无法读取；保存正文不会改变封面。', true); }
  }
}
function leaveInline() {
  $('files-view').classList.remove('editing');
  composing = false;
  const dialog = $('editor-dialog');
  if (dialog.parentElement !== document.body) document.body.append(dialog);
}
$('expand-editor').addEventListener('click', () => {
  if (state.busy || !state.editor?.inline) return;
  const range = bodyEditor.captureSelection(), dialog = $('editor-dialog');
  state.editor.inline = false;
  dialog.close(); leaveInline();
  $('expand-editor').hidden = true;
  dialog.showModal(); resizeTitle(); bodyEditor.restoreSelection(range);
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || event.isComposing || composing || event.keyCode === 229 || !state.editor?.inline ||
      !event.target.closest('#editor-dialog') ||
      document.querySelector('dialog[open]:not(#editor-dialog)')) return;
  event.preventDefault(); closeEditor();
});
// Finish an inline edit before a navigation changes the selected note or the workspace.
document.addEventListener('click', async event => {
  if (!state.editor?.inline || document.querySelector('dialog[open]:not(#editor-dialog)')) return;
  const target = event.target.closest('button, .brand');
  if (!target || target.closest('dialog') || !target.closest('.sidebar, .app-header, .note-library') ||
      target.matches('.pane-toggle,.folder-toggle,#theme-toggle,#appearance-button,#shortcut-help,#quick-open,#hide-note-list,#clear-search,#clear-filters')) return;
  event.preventDefault(); event.stopImmediatePropagation();
  if (state.busy) return;
  const note = target.matches('.note-button, .tree-note-button') && Number(target.dataset.id);
  const folder = target.matches('.folder-open') && Number(target.closest('.folder-row').dataset.id);
  if (!await closeEditor()) return;
  if (note) {
    if (target.matches('.tree-note-button')) await openNoteInFolder(note); else await selectNote(note);
  } else if (folder) chooseFolder(folder);
  else if (target.isConnected) target.click();
}, true);
function resizeTitle() { $('title-input').style.height = 'auto'; $('title-input').style.height = `${$('title-input').scrollHeight}px`; }
function chooseCover() {
  if (!state.editor || state.busy) return;
  const file = $('cover-input').files[0];
  if (!file) return;
  if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 5 * 1024 * 1024) {
    $('cover-input').value = ''; editorMessage('请选择不超过 5 MB 的 PNG 或 JPG 图片。', true); return;
  }
  state.editor.coverAction = 'upload'; state.editor.coverFile = file;
  state.editor.saveFailed = false;
  releasePreview(); objectUrl = URL.createObjectURL(file);
  $('editor-cover').src = objectUrl; $('editor-cover').hidden = false;
  editorMessage('封面已选择，将与笔记一起保存。');
}
function removeCover() {
  if (!state.editor || state.busy) return;
  state.editor.coverAction = 'remove'; state.editor.coverFile = null;
  state.editor.saveFailed = false;
  releasePreview(); $('cover-input').value = ''; $('editor-cover').hidden = true; $('editor-cover').removeAttribute('src');
  editorMessage('保存后将移除封面。');
}
async function saveNote(event, { keepOpen = false } = {}) {
  event.preventDefault();
  const editor = state.editor;
  if (!editor || state.busy) return;
  // Keyboard saves, unlike a pointer click, don't blur the image width field first.
  if (document.activeElement.matches('.rich-image-width input')) document.activeElement.blur();
  if (editor.pending) await editor.pending;
  if (state.editor !== editor || state.busy) return;
  if (bodyEditor.isUploading()) { editorMessage('图片正在保存，请完成后再保存笔记。'); return; }
  clearTimeout(autoTimer);
  const values = editorValues();
  if (!updateBodySize()) {
    editor.saveFailed = true;
    editorMessage('正文超限，尚未保存；输入仍保留在编辑器中。', true); return;
  }
  if (!values.question.trim() || !values.answer.trim() || !values.category.trim()) {
    editor.saveFailed = true;
    editorMessage('请填写标题和正文；分类也不能仅包含空格。', true); return;
  }
  if (editor.unknownCreate && !window.confirm('上次新增的保存结果尚未确认。请先确认笔记列表中没有相同笔记，再重试，避免重复创建。是否仍要重试？')) return;
  const focused = keepOpen ? (document.activeElement === $('save-note') ? $('body-input').querySelector('.ql-editor') : document.activeElement) : null;
  const richCaret = focused && $('body-input').contains(focused) ? bodyEditor.captureSelection() : null;
  const caret = typeof focused?.selectionStart === 'number' && typeof focused?.selectionEnd === 'number' ? { start: focused.selectionStart, end: focused.selectionEnd, direction: focused.selectionDirection, scroll: focused.scrollTop } : null;
  const editorScroll = $('editor-fields').scrollTop;
  const returnPosition = keepOpen ? null : editorPositions.captureReturn(editor);
  editor.saving = true; editor.saveFailed = false;
  setBusy(true); $('save-note').textContent = '保存中…';
  editorMessage('正在保存到本地…');
  let creating = false, writesComplete = false;
  try {
    await drafts.flush();
    const serialized = JSON.stringify(values);
    if (!editor.id || editor.contentSaved !== serialized) {
      creating = !editor.id;
      const response = await request(editor.id ? `/cards/${editor.id}` : '/cards', writeOptions(editor.id ? 'PUT' : 'POST', values));
      if (!response.ok) {
        creating = false;
        const failure = await response.json().catch(() => null);
        throw new Error(typeof failure?.message === 'string' ? failure.message : reason(response));
      }
      const saved = await response.json();
      if (!positiveId(saved.id)) throw new Error('保存结果无法确认，请重新读取笔记列表后核对。');
      editor.id = saved.id; editor.contentSaved = serialized; editor.baseline = serialized; editor.unknownCreate = false; creating = false;
      acceptSavedNote(editor, saved);
      $('editor-heading').textContent = '编辑笔记';
    }
    if (!editor.membershipDone) {
      const response = await request(`/cards/${editor.id}/chapter`, writeOptions('PUT', { chapterId: editor.targetFolder }));
      if (!response.ok) throw new Error(`笔记已保存为 #${editor.id}，放入文件夹未完成。${reason(response)} ${response.status === 404 ? '可关闭编辑器，再把这篇笔记拖入其他文件夹。' : '再次保存将继续完成此笔记。'}`);
      editor.membershipDone = true;
      acceptSavedNote(editor, await response.json());
    }
    await editorRelations.save(editor.id);
    if (editor.coverAction !== 'none') {
      let options;
      if (editor.coverAction === 'upload') { const form = new FormData(); form.append('file', editor.coverFile); options = { method: 'PUT', body: form }; }
      else options = { method: 'DELETE' };
      const response = await request(`/cards/${editor.id}/cover`, options);
      if (!response.ok) throw new Error(`笔记已保存为 #${editor.id}，封面尚未保存。${reason(response)} 可以再次保存重试封面。`);
      state.editorVersion++;
      editor.coverAction = 'none'; editor.coverFile = null;
    }
    const savedId = editor.id;
    if (editor.returnView === 'files') library.visit(savedId);
    writesComplete = true;
    await drafts.clear();
    if (!keepOpen) await closeEditor(true);
    const refreshed = editor.returnView === 'files'
      ? await reloadAll(savedId, { revealPreferred: true })
      : await reloadAll();
    if (!keepOpen && refreshed && editor.returnView === 'files') {
      setView('files'); $('files-view').classList.add('reading');
      readingPane.focus({ preventScroll: true });
      if (returnPosition && state.note?.id === savedId) editorPositions.restoreReading(returnPosition, state.note);
    }
    const notice = refreshed ? '已保存。' : `笔记 #${savedId} 已保存，列表暂时读取失败。重新读取即可，无需再次创建。`;
    editor.saving = false;
    if (refreshed) editor.refreshOnClose = false;
    if (keepOpen) { prepareCategoryPicker(values.category); editorMessage(notice, !refreshed); }
    else if (!refreshed) message(notice, true);
  } catch (error) {
    if (creating) editor.unknownCreate = true;
    if (editor.id && !writesComplete) {
      await drafts.flush();
      await reloadAll();
    }
    const prefix = writesComplete ? `笔记 #${editor.id} 的全部修改已保存，正文草稿清理未完成。可重试保存以清理草稿。`
      : editor.id ? `已保存的笔记编号为 #${editor.id}。` : creating ? '无法确认是否已新增，请先读取列表核对，避免重复创建。' : '';
    editor.saving = false; editor.saveFailed = !writesComplete;
    editorMessage(`${prefix}${error.message || '本地保存未完成，输入已保留。'}`, true);
  } finally {
    editor.saving = false;
    setBusy(false);
    $('save-note').textContent = '保存';
    refreshEditorSaveState();
    if (keepOpen && state.editor === editor && $('editor-dialog').open && focused?.isConnected) {
      const target = focused.getClientRects().length ? focused : $('category-select');
      target.focus({ preventScroll: true });
      if (caret && target === focused) { focused.setSelectionRange(caret.start, caret.end, caret.direction); focused.scrollTop = caret.scroll; }
      if (richCaret) bodyEditor.restoreSelection(richCaret);
      $('editor-fields').scrollTop = editorScroll;
    }
  }
}
function openFolderDialog(folder = null, parentId = currentParent()) {
  if (state.busy) return;
  closeContextMenu();
  if (folder) parentId = folder.parentId;
  $('folder-name').value = folder?.name ?? ''; $('folder-message').textContent = '';
  folderProperties.prepare(folder);
  $('folder-dialog').dataset.id = folder?.id ?? '';
  $('folder-dialog').dataset.baseline = $('folder-name').value;
  $('folder-dialog').dataset.parent = parentId ?? '';
  $('folder-heading').textContent = folder ? '编辑文件夹属性' : '新建文件夹';
  $('save-folder').textContent = folder ? '保存属性' : '创建文件夹';
  $('close-folder').setAttribute('aria-label', folder ? '取消编辑文件夹' : '取消新建文件夹');
  $('folder-location').textContent = folder ? `当前路径：${folderPath(folder.id)}` : parentId ? `创建于 ${folderPath(parentId)}` : '创建于知识库顶层';
  $('folder-dialog').showModal(); $('folder-name').focus();
  if (folder) $('folder-name').select();
}
function folderDirty() { return $('folder-dialog').open && ($('folder-name').value !== $('folder-dialog').dataset.baseline || folderProperties.hasChanges()); }
function closeFolderDialog() {
  if (state.busy) return;
  if (folderDirty() && !window.confirm($('folder-dialog').dataset.id ? '放弃修改这个文件夹的属性吗？' : '放弃新建这个文件夹吗？')) return;
  $('folder-dialog').close();
}
async function saveFolder(event) {
  event.preventDefault();
  if (state.busy) return;
  const name = $('folder-name').value;
  const description = folderProperties.value();
  if (!name.trim()) { $('folder-message').textContent = '请输入文件夹名称。'; return; }
  const parentId = $('folder-dialog').dataset.parent ? Number($('folder-dialog').dataset.parent) : null;
  const id = Number($('folder-dialog').dataset.id) || null;
  const action = id ? '更新' : '创建';
  setBusy(true); $('folder-message').textContent = `正在${action}…`;
  let saved = false;
  try {
    const chapter = await jsonRequest(id ? `/chapters/${id}` : '/chapters', writeOptions(id ? 'PUT' : 'POST', id ? { name, description } : { name, parentId, description }));
    saved = true;
    $('folder-dialog').close(); state.detailRead++; state.folder = chapter.id;
    expandFolderAncestors(parentId);
    const refreshed = await reloadAll();
    message(refreshed ? `文件夹已${action}。` : `文件夹已${action}，目录暂时读取失败。重新读取即可。`, !refreshed);
  } catch (error) {
    $('folder-message').textContent = saved ? `文件夹已${action}，请重新读取目录。` : `${error.message || `${action}结果无法确认。`} 请先重新读取目录核对，再决定是否重试。`;
  } finally { setBusy(false); }
}
async function deleteFolder(id = state.folder) {
  const folder = state.chapters.find(item => item.id === id);
  if (!folder || state.busy) return;
  if (state.cards.some(card => card.chapterId === folder.id) || state.chapters.some(item => item.parentId === folder.id)) {
    message('此文件夹包含笔记或子文件夹，不能删除。请先移动其中的内容。', true); return;
  }
  if (!window.confirm(`删除空文件夹「${folder.name}」？\n\n仅移除这个空文件夹及其画布位置。此操作无法撤销。`)) return;
  setBusy(true);
  try {
    const response = await request(`/chapters/${folder.id}`, { method: 'DELETE' });
    if (response.status === 409) throw new Error('此文件夹包含笔记或子文件夹，不能删除。请重新读取后核对。');
    if (response.status !== 204 && response.status !== 404) throw new Error(reason(response));
    state.collapsed.delete(folder.id);
    if (state.folder === folder.id) { state.detailRead++; state.folder = folder.parentId ?? 'all'; }
    const refreshed = await reloadAll();
    message(refreshed ? '空文件夹已删除。' : '文件夹已删除，目录暂时读取失败，请重新读取。', !refreshed);
  } catch (error) { message(`${error.message || '删除结果无法确认。'} 请重新读取后核对。`, true); }
  finally { setBusy(false); }
}
function startDrag(event, type, id) {
  closeContextMenu();
  if (state.busy || state.editor || !event.dataTransfer) { event.preventDefault(); return; }
  state.drag = { type, id };
  event.dataTransfer.setData('application/x-zhiyue-item', JSON.stringify(state.drag));
  event.dataTransfer.effectAllowed = 'move';
  document.querySelector('.sidebar').classList.add('dragging');
}
function clearDropClasses(element) { element.classList.remove('drag-above', 'drag-below', 'drag-inside'); }
function endDrag() {
  state.drag = null;
  document.querySelector('.sidebar').classList.remove('dragging');
  document.querySelectorAll('.drag-above,.drag-below,.drag-inside').forEach(clearDropClasses);
}
function dropZone(event, row) {
  if (state.drag?.type !== 'folder') return 'inside';
  const rect = row.getBoundingClientRect();
  const ratio = (event.clientY - rect.top) / rect.height;
  return ratio < .25 ? 'above' : ratio > .75 ? 'below' : 'inside';
}
function folderDragOver(event, row) {
  if (!state.drag || state.busy) return;
  event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move';
  clearDropClasses(row); row.classList.add(`drag-${dropZone(event, row)}`);
  row.title = state.drag.type === 'note' ? '松开：笔记放入此文件夹' : '松开：中间放入文件夹，上下边缘调整同级顺序';
}
async function dropOnFolder(event, target, row) {
  if (!state.drag || state.busy) return;
  event.preventDefault(); event.stopPropagation();
  const { type, id } = state.drag;
  const zone = dropZone(event, row);
  endDrag();
  if (type === 'note') { await moveNote(id, target.id); return; }
  if (id === target.id) return;
  if (zone === 'inside') await moveFolder(id, target.id, null);
  else {
    const family = siblings(target.parentId).filter(chapter => chapter.id !== id);
    const index = family.findIndex(chapter => chapter.id === target.id);
    const beforeId = zone === 'above' ? target.id : family[index + 1]?.id ?? null;
    await moveFolder(id, target.parentId ?? null, beforeId);
  }
}
async function moveNote(id, chapterId) {
  if (state.busy) return false;
  if (state.cards.find(card => card.id === id)?.chapterId === chapterId) return true;
  setBusy(true);
  try {
    const response = await request(`/cards/${id}/chapter`, writeOptions('PUT', { chapterId }));
    if (!response.ok) throw new Error(reason(response));
    if (chapterId) state.collapsed.delete(chapterId);
    const refreshed = await reloadAll();
    message(refreshed ? `笔记已移至 ${folderPath(chapterId)}。` : '笔记归属已保存，目录暂时读取失败，请重新读取。', !refreshed);
    return true;
  } catch (error) { message(`${error.message || '移动结果未能确认。'} 请重新读取后核对。`, true); return false; }
  finally { setBusy(false); }
}
async function moveFolder(id, parentId, beforeId) {
  if (state.busy) return;
  let ancestor = parentId;
  const visited = new Set();
  while (ancestor !== null && !visited.has(ancestor)) {
    if (ancestor === id) { message('不能把文件夹放进它自己或它的子文件夹里。', true); return; }
    visited.add(ancestor); ancestor = state.chapters.find(chapter => chapter.id === ancestor)?.parentId ?? null;
  }
  setBusy(true);
  try {
    const response = await request(`/chapters/${id}/placement`, writeOptions('PUT', { parentId, beforeId }));
    if (!response.ok) throw new Error(reason(response));
    if (parentId) state.collapsed.delete(parentId);
    const refreshed = await reloadAll();
    message(refreshed ? '文件夹位置已保存。' : '文件夹位置已保存，目录暂时读取失败，请重新读取。', !refreshed);
  } catch (error) { message(`${error.message || '文件夹移动结果未能确认。'} 请重新读取后核对。`, true); }
  finally { setBusy(false); }
}
async function nudgeFolder(direction, id = state.folder) {
  const selected = state.chapters.find(chapter => chapter.id === id);
  if (!selected || state.busy) return;
  const family = siblings(selected.parentId);
  const index = family.findIndex(chapter => chapter.id === selected.id);
  if (direction < 0 && index > 0) await moveFolder(selected.id, selected.parentId ?? null, family[index - 1].id);
  if (direction > 0 && index < family.length - 1) await moveFolder(selected.id, selected.parentId ?? null, family[index + 2]?.id ?? null);
}
function setView(view) {
  if (state.view === 'files' && view !== 'files') rememberReadingPosition();
  closeContextMenu();
  state.view = view;
  for (const name of ['files', 'graph', 'review']) {
    $(`${name}-view`).hidden = view !== name;
    $(`${name}-tab`).classList.toggle('active', view === name);
    $(`${name}-tab`).setAttribute('aria-pressed', String(view === name));
  }
  graph.setVisible(view === 'graph');
  if (view === 'review') renderReview();
}
async function openSettings() {
  closeContextMenu();
  $('settings-dialog').showModal(); $('data-directory').textContent = '正在读取…';
  try { const info = await jsonRequest('/workspace-info'); $('data-directory').textContent = info.dataDirectory || '数据位置暂时无法读取'; }
  catch (error) { $('data-directory').textContent = error.message || '数据位置暂时无法读取'; }
}

function closeContextMenu(restoreFocus = false) {
  contextMenu.hidden = true;
  if (contextTrigger) {
    contextTrigger.classList.remove('context-target');
    if (restoreFocus && contextTrigger.isConnected) contextTrigger.focus({ preventScroll: true });
  }
  contextTrigger = null;
}
function showContextMenu(event, keyboard = false) {
  if (!state.loaded || state.busy || state.drag || document.querySelector('dialog[open]')) return;
  const target = event.target;
  if (!(target instanceof Element) || target.closest('input,textarea,select,[contenteditable],form')) return;
  if (state.view !== 'files' && !target.closest('.sidebar,.app-header')) return;
  const noteButton = target.closest('.note-button, .tree-note-button');
  const folderRow = target.closest('.folder-row');
  const shortcut = target.closest('#all-notes,#unfiled-notes,#root-drop');
  const blankSidebar = target.closest('.sidebar') && !target.closest('button');
  const blankLibrary = target.closest('.note-library') && !target.closest('button,summary');
  const blankReading = target.closest('.reading-pane') && !target.closest('button,a,summary');
  const blankHeader = target.closest('.app-header') && !target.closest('button,a');
  if (!noteButton && !folderRow && !shortcut && !blankSidebar && !blankLibrary && !blankReading && !blankHeader) return;
  const items = [];
  let title;
  let trigger;
  const returnView = state.view;
  const add = (label, action, { disabled = false, danger = false } = {}) => items.push({ label, action, disabled, danger });
  if (noteButton) {
    const id = Number(noteButton.dataset.id);
    const card = state.cards.find(item => item.id === id);
    if (!card) return;
    title = card.question; trigger = noteButton;
    add('打开笔记', () => noteButton.matches('.tree-note-button') ? openNoteInFolder(id) : selectNote(id));
    add('编辑笔记', () => editNote(id, { returnView }));
    add('编辑属性', () => editNote(id, { properties: true, returnView }));
    add('移动到…', () => openMoveDialog(id));
    add(library.isFavorite(id) ? '取消收藏' : '收藏笔记', () => library.toggle(id));
    add('移入回收站', () => deleteNote(id), { danger: true });
  } else if (folderRow) {
    const id = Number(folderRow.dataset.id);
    const folder = state.chapters.find(item => item.id === id);
    if (!folder) return;
    title = folder.name; trigger = folderRow.querySelector('.folder-open');
    const family = siblings(folder.parentId);
    const index = family.findIndex(item => item.id === id);
    add('在此新建笔记', () => openEditor(null, { folderId: id, returnView }));
    add('新建子文件夹', () => openFolderDialog(null, id));
    add('编辑属性', () => openFolderDialog(folder));
    add('上移', () => nudgeFolder(-1, id), { disabled: index <= 0 });
    add('下移', () => nudgeFolder(1, id), { disabled: index >= family.length - 1 });
    if (folder.parentId != null) add('移至顶层', () => moveFolder(id, null, null));
    add('删除空文件夹', () => deleteFolder(id), { danger: true });
  } else if (blankReading && state.note) {
    const id = state.note.id;
    const reading = editorPositions.captureReading(state.note);
    title = state.note.question; trigger = $('note-title');
    add('编辑笔记', () => editNote(id, { reading }));
    add('编辑属性', () => editNote(id, { properties: true }));
    add('在目录中定位', () => locateCurrentNote());
  } else {
    const parentId = blankLibrary || blankReading || blankHeader ? currentParent() : null;
    title = blankHeader ? '知页' : blankReading ? '笔记' : blankLibrary ? $('list-heading').textContent : shortcut?.id === 'unfiled-notes' ? '未归类' : '知识库顶层';
    trigger = blankHeader ? $('files-tab') : blankReading ? $('empty-create') : shortcut || (blankLibrary ? $('note-list') : $('folder-tree'));
    add('新建笔记', () => openEditor(null, { folderId: parentId, returnView }));
    if (shortcut?.id !== 'unfiled-notes') add('新建文件夹', () => openFolderDialog(null, parentId));
    add('重新读取', () => reloadAll());
  }
  if (blankHeader || blankReading) {
    add(document.querySelector('.app-shell').classList.contains('sidebar-hidden') ? '展开目录' : '收起目录', () => $('toggle-sidebar').click());
    if (state.view === 'files' && window.matchMedia('(min-width: 981px)').matches) {
      add($('files-view').classList.contains('list-hidden') ? '展开笔记列表' : '收起笔记列表', () => $('toggle-note-list').click());
    }
  }
  event.preventDefault();
  closeContextMenu();
  contextTrigger = trigger;
  trigger.classList.add('context-target');
  contextMenu.replaceChildren(node('div', 'context-menu-heading', title));
  contextMenu.setAttribute('aria-label', `${title}的操作`);
  for (const item of items) {
    const button = node('button', `context-menu-action${item.danger ? ' danger' : ''}`, item.label);
    button.type = 'button'; button.disabled = item.disabled;
    button.setAttribute('role', 'menuitem');
    button.addEventListener('click', () => {
      if (state.busy) return;
      closeContextMenu(true);
      item.action();
    });
    contextMenu.append(button);
  }
  contextMenu.hidden = false;
  const anchor = trigger.getBoundingClientRect();
  const bounds = contextMenu.getBoundingClientRect();
  const x = keyboard ? anchor.left + 12 : event.clientX;
  const y = keyboard ? anchor.bottom : event.clientY;
  contextMenu.style.left = `${Math.max(8, Math.min(x, innerWidth - bounds.width - 8))}px`;
  contextMenu.style.top = `${Math.max(8, Math.min(y, innerHeight - bounds.height - 8))}px`;
  contextMenu.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
}
function openMoveDialog(id) {
  const card = state.cards.find(item => item.id === id);
  if (!card || state.busy) return;
  $('move-dialog').dataset.id = String(id);
  $('move-note-name').textContent = card.question;
  $('move-current').textContent = `当前位置：${folderPath(card.chapterId)}`;
  $('move-message').textContent = '';
  $('move-destination').replaceChildren(new Option('未归类', ''));
  const folders = [...state.chapters].sort((a, b) => folderPath(a.id).localeCompare(folderPath(b.id), 'zh-CN'));
  for (const folder of folders) $('move-destination').add(new Option(folderPath(folder.id), String(folder.id)));
  $('move-destination').value = card.chapterId == null ? '' : String(card.chapterId);
  $('move-dialog').showModal(); $('move-destination').focus();
}
function closeMoveDialog() { if (!state.busy) $('move-dialog').close(); }
async function submitMove(event) {
  event.preventDefault();
  if (state.busy) return;
  const id = Number($('move-dialog').dataset.id);
  const destination = $('move-destination').value ? Number($('move-destination').value) : null;
  $('move-message').textContent = '正在移动…';
  for (const name of ['move-destination', 'confirm-move', 'cancel-move', 'close-move']) $(name).disabled = true;
  try {
    if (await moveNote(id, destination)) $('move-dialog').close();
    else $('move-message').textContent = $('workspace-message').textContent;
  } finally {
    for (const name of ['move-destination', 'confirm-move', 'cancel-move', 'close-move']) $(name).disabled = false;
  }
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
function allowNativeContextMenu(event, keyboard = false) {
  const target = event.target;
  if (!(target instanceof Element)) return false;
  if (target.closest('input,textarea,select') || target.isContentEditable) return true;
  if (target.matches('img') && target.closest('.note-body,.note-cover,.review-answer')) return true;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return false;
  for (let index = 0; index < selection.rangeCount; index++) {
    const range = selection.getRangeAt(index);
    if (keyboard && range.intersectsNode(target)) return true;
    // Element rectangles include blank margins; only selected text should keep its native menu.
    for (const text of keyboard ? [] : target.childNodes) {
      if (text.nodeType !== Node.TEXT_NODE || !range.intersectsNode(text)) continue;
      const textRange = document.createRange();
      textRange.selectNodeContents(text);
      if (range.startContainer === text) textRange.setStart(text, range.startOffset);
      if (range.endContainer === text) textRange.setEnd(text, range.endOffset);
      if ([...textRange.getClientRects()].some(rect => event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom)) return true;
    }
  }
  return false;
}
document.addEventListener('contextmenu', event => {
  if (event.defaultPrevented) return;
  if (contextMenu.contains(event.target)) { event.preventDefault(); return; }
  closeContextMenu();
  if (allowNativeContextMenu(event)) return;
  event.preventDefault();
  showContextMenu(event);
});
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || !(event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey)) return;
  if (allowNativeContextMenu(event, true)) return;
  event.preventDefault();
  showContextMenu(event, true);
});
document.addEventListener('pointerdown', event => { if (!contextMenu.contains(event.target)) closeContextMenu(); }, true);
document.addEventListener('scroll', event => { if (!contextMenu.contains(event.target)) closeContextMenu(); }, true);
window.addEventListener('resize', () => closeContextMenu());
window.addEventListener('blur', () => closeContextMenu());
$('move-form').addEventListener('submit', submitMove);
$('cancel-move').addEventListener('click', closeMoveDialog);
$('close-move').addEventListener('click', closeMoveDialog);
$('move-dialog').addEventListener('cancel', event => { event.preventDefault(); closeMoveDialog(); });

$('new-note').addEventListener('click', () => openEditor());
$('empty-create').addEventListener('click', () => openEditor());
let readingBeforeEdit = null;
$('edit-note').addEventListener('pointerdown', event => {
  if (event.button === 0 && state.note) readingBeforeEdit = editorPositions.captureReading(state.note);
});
$('edit-note').addEventListener('click', event => {
  if (state.note && state.loadingNote !== state.detailRead) {
    const reading = (event.detail ? readingBeforeEdit : null) ?? editorPositions.captureReading(state.note);
    editNote(state.note.id, { reading, selection: state.detailRead });
  }
  readingBeforeEdit = null;
});
$('locate-note').addEventListener('click', locateCurrentNote);
$('favorite-note').addEventListener('click', () => { if (state.note && !state.busy) library.toggle(state.note.id); });
for (const name of ['favorites', 'recent']) $(name).addEventListener('click', () => chooseFolder(name));
$('empty-import').addEventListener('click', () => readingImport.open());
$('note-body').addEventListener('dblclick', event => {
  if (!state.busy && state.note && !event.target.closest('a,img,button')) $('edit-note').click();
});
$('quick-open').addEventListener('click', () => { if (state.loaded && !state.busy) library.show(); });
$('delete-note').addEventListener('click', () => deleteNote());
$('close-editor').addEventListener('click', () => closeEditor());
$('editor-dialog').addEventListener('cancel', event => { event.preventDefault(); closeEditor(); });
$('note-form').addEventListener('submit', event => saveNote(event, { keepOpen: true }));
$('finish-edit').addEventListener('click', event => { if ($('note-form').reportValidity()) saveNote(event); });
$('title-input').addEventListener('input', resizeTitle);
$('category-select').addEventListener('change', chooseCategory);
for (const id of ['title-input', 'category-input']) $(id).addEventListener('input', editorChanged);
$('related-notes-retry').addEventListener('click', () => { if (state.note) loadRelatedNotes(state.note.id); });
$('review-answer').addEventListener('click', event => {
  const link = event.target.closest('a.note-inline-link');
  if (!link) return;
  event.preventDefault();
  if (!state.busy) openNoteInFolder(Number(link.dataset.noteId));
});
$('cover-input').addEventListener('change', chooseCover);
$('remove-cover').addEventListener('click', removeCover);
$('reload-button').addEventListener('click', () => reloadAll());
$('all-notes').addEventListener('click', () => chooseFolder('all'));
$('unfiled-notes').addEventListener('click', () => chooseFolder(null));
$('new-folder').addEventListener('click', () => openFolderDialog());
$('rename-folder').addEventListener('click', () => {
  const folder = state.chapters.find(item => item.id === state.folder);
  if (folder) openFolderDialog(folder);
});
$('delete-folder').addEventListener('click', () => deleteFolder());
$('folder-form').addEventListener('submit', saveFolder);
$('close-folder').addEventListener('click', closeFolderDialog);
$('cancel-folder').addEventListener('click', closeFolderDialog);
$('folder-dialog').addEventListener('cancel', event => { event.preventDefault(); closeFolderDialog(); });
$('folder-up').addEventListener('click', () => nudgeFolder(-1));
$('folder-down').addEventListener('click', () => nudgeFolder(1));
function refreshFilteredSelection() {
  clearTimeout(searchTimer);
  state.detailRead++;
  renderNotes();
}
function clearSearchFilters() {
  $('search-input').value = ''; $('category-filter').value = ''; $('search-field').value = 'all'; $('search-descendants').checked = false;
  refreshFilteredSelection(); $('search-input').focus({ preventScroll: true });
}
$('filter-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (searchComposing || (state.editor && !await closeEditor())) return;
  refreshFilteredSelection();
  const first = filteredNotes()[0];
  if (!$('search-input').value.trim() || !first) return;
  const focused = document.activeElement;
  if (await selectNote(first.id) && (document.activeElement === focused || document.activeElement === document.body)) $('note-title').focus({ preventScroll: true });
});
function scheduleSearch(event) {
  if (searchComposing || event?.isComposing) return;
  state.detailRead++;
  clearTimeout(searchTimer); searchTimer = setTimeout(renderNotes, 120);
}
$('search-input').addEventListener('compositionstart', () => { searchComposing = true; clearTimeout(searchTimer); });
$('search-input').addEventListener('compositionend', () => { searchComposing = false; scheduleSearch(); });
$('search-input').addEventListener('input', scheduleSearch);
$('search-input').addEventListener('keydown', event => {
  if (event.isComposing || searchComposing || event.keyCode === 229) return;
  if (event.key === 'ArrowDown') {
    event.preventDefault(); refreshFilteredSelection(); $('note-list').querySelector('.note-button')?.focus();
  } else if (event.key === 'Escape') {
    event.preventDefault(); $('search-input').value = ''; refreshFilteredSelection();
  }
});
$('clear-search').addEventListener('click', () => {
  $('search-input').value = ''; refreshFilteredSelection(); $('search-input').focus({ preventScroll: true });
});
$('category-filter').addEventListener('change', refreshFilteredSelection);
$('search-field').addEventListener('change', refreshFilteredSelection);
$('search-descendants').addEventListener('change', refreshFilteredSelection);
$('clear-filters').addEventListener('click', clearSearchFilters);
$('empty-clear-filters').addEventListener('click', clearSearchFilters);
for (const id of ['empty-include-descendants', 'review-include-descendants']) $(id).addEventListener('click', () => {
  $('search-descendants').checked = true;
  refreshFilteredSelection();
  if (state.view === 'review') focusReview();
  else $('note-list').querySelector('.note-button')?.focus({ preventScroll: true });
});
for (const id of ['search-all', 'empty-search-all']) $(id).addEventListener('click', () => {
  clearTimeout(searchTimer); chooseFolder('all'); $('search-input').focus({ preventScroll: true });
});
$('files-tab').addEventListener('click', () => setView('files'));
$('graph-tab').addEventListener('click', () => setView('graph'));
$('review-tab').addEventListener('click', () => setView('review'));
$('review-reveal').addEventListener('click', () => {
  if (reviewRound.saving) return;
  reviewRound.revealed = !reviewRound.revealed;
  renderReviewActions();
});
$('review-remembered').addEventListener('click', () => rateReview(true));
$('review-again').addEventListener('click', () => rateReview(false));
$('review-retry').addEventListener('click', () => {
  reviewRound = new ReviewRound(reviewRound.retryIds);
  reviewingWeakNotes = true;
  renderReview(); focusReview();
});
$('review-restart').addEventListener('click', () => {
  reviewScopeKey = '';
  renderReview(); focusReview();
});
$('review-previous').addEventListener('click', () => moveReview(-1));
$('review-next').addEventListener('click', () => moveReview(1));
$('review-open').addEventListener('click', () => {
  if (reviewRound.currentId) { setView('files'); selectNote(reviewRound.currentId); }
});
for (const id of ['review-back-filters', 'review-empty-adjust']) $(id).addEventListener('click', () => {
  setView('files');
  $('files-view').classList.remove('reading');
  workspaceMemory?.setListHidden(false);
  document.querySelector('.filter-options').open = true;
  $('search-input').focus();
});
$('back-to-list').addEventListener('click', () => { rememberReadingPosition(); $('files-view').classList.remove('reading'); });
$('note-title').addEventListener('keydown', event => {
  if (event.key === 'Tab' && !event.shiftKey) {
    event.preventDefault(); $('edit-note').focus({ preventScroll: true });
  }
});
$('settings-button').addEventListener('click', openSettings);
$('close-settings').addEventListener('click', () => $('settings-dialog').close());
const openShortcuts = createShortcutHelp();
for (const list of [$('note-list'), $('folder-tree')]) list.addEventListener('keydown', moveRowFocus);

function cyclePane(target, direction) {
  const folder = $('folder-tree').querySelector('.folder-row.selected .folder-open');
  const panes = [
    [document.querySelector('.app-header'), $(state.view + '-tab')],
    [$('app-sidebar'), folder?.getClientRects().length ? folder : $('quick-open')],
    [$('note-library'), $('note-list').querySelector('.note-button.selected') || $('search-input')],
    [readingPane, state.note ? $('note-title') : $('empty-create')],
    [$('graph-view'), $('graph-view').querySelector('input[type="search"]')],
    [$('review-view'), $('review-back-filters')]
  ].filter(([pane, focus]) => focus && !pane.inert && pane.getClientRects().length && focus.getClientRects().length);
  if (!panes.length) return;
  const current = panes.findIndex(([pane]) => pane.contains(target));
  const [pane, focus] = panes[(current + direction + panes.length) % panes.length];
  focus.focus({ preventScroll: pane === readingPane });
}

function noteShortcut(command, target) {
  if (state.loadingNote === state.detailRead || navigatingLink) return;
  const folder = target.closest('.folder-row');
  if (folder && command === 'rename') {
    const item = state.chapters.find(c => c.id === Number(folder.dataset.id));
    if (item) openFolderDialog(item);
    return;
  }
  const row = target.closest('.note-button, .tree-note-button');
  if (!row && (command === 'delete' || target.closest('.sidebar') || !$('note-detail').getClientRects().length)) return;
  const id = row ? Number(row.dataset.id) : state.note?.id;
  if (!id) return;
  if (command === 'delete') return deleteNote(id);
  if (command === 'favorite') {
    library.toggle(id);
    message(library.isFavorite(id) ? '已加入我的收藏。' : '已取消收藏。');
    return;
  }
  if (command === 'edit' && id === state.note?.id) $('edit-note').click();
  else editNote(id, { rename: command === 'rename' });
}

// Quill consumes Enter before the workspace sees it, even with Ctrl held.
$('note-form').addEventListener('keydown', event => {
  if (matchShortcut(event) !== 'finish' || composing || !state.editor ||
      document.querySelector('dialog[open]:not(#editor-dialog)')) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat && !state.busy) $('finish-edit').click();
}, true);

// Let the active text field, menu or modal own its keys. A Ctrl+Z in text must never restore a deleted note.
document.addEventListener('keydown', async event => {
  const { target } = event;
  const command = matchShortcut(event);
  const editing = Boolean(state.editor);
  if (event.key === 'Escape' && editing && (composing || event.repeat || event.isComposing || event.keyCode === 229)) {
    event.preventDefault();
    return;
  }
  if (event.key === 'F5' || (event.ctrlKey && event.key.toLowerCase() === 'r')) {
    if (editing || document.querySelector('dialog[open]')) event.preventDefault();
    return;
  }
  if (!command || composing || searchComposing) return;
  const typing = target.closest('input, textarea, select, [contenteditable="true"]');
  const modal = document.querySelector('dialog[open]:not(#editor-dialog)');
  if (command === 'restore' && (typing || editing || modal || $('workspace-message').hidden)) return;
  if (command === 'delete' && !target.closest('.note-button, .tree-note-button')) return;
  if (command === 'link' && !target.closest('#body-input .ql-editor')) return;
  if (command === 'finish') return;
  if (command === 'find' && (editing || modal)) return;
  event.preventDefault();
  if (event.repeat || state.busy || !state.loaded || state.drag || !contextMenu.hidden ||
      document.querySelector('.graph-context-menu:not([hidden])')) return;
  if (modal && !(modal === $('quick-dialog') && command === 'newNote')) return;
  if (command === 'help') return openShortcuts();
  if (command === 'quick') return library.show();
  if (command === 'globalFind') {
    const selection = window.getSelection();
    const text = selection.anchorNode?.parentElement?.closest('#note-body,.ql-editor,#review-answer') ? selection.toString().trim() : '';
    return library.show(text.slice(0, 1000));
  }
  if (command === 'newNote') {
    if ($('quick-dialog').open) $('quick-dialog').close();
    return openEditor();
  }
  if (editing) {
    if (command === 'save' && $('note-form').reportValidity()) await saveNote(event, { keepOpen: true });
    else if (command === 'link') $('insert-note-link').click();
    else if (command === 'appearance' && state.editor.inline) $('appearance-button').click();
    return;
  }
  if (command === 'appearance') return $('appearance-button').click();
  if (command === 'restore') return $('workspace-message').querySelector('.undo-trash')?.click();
  if (command === 'newFolder') {
    const folder = target.closest('.folder-row');
    return openFolderDialog(null, folder ? Number(folder.dataset.id) : currentParent());
  }
  if (['files', 'graph', 'review'].includes(command)) {
    const tab = $(command + '-tab');
    if (!tab.hidden) { tab.click(); tab.focus(); }
    return;
  }
  if (command === 'forwardPane' || command === 'backwardPane') return cyclePane(target, command === 'forwardPane' ? 1 : -1);
  if (command === 'find') {
    if (state.view === 'graph') return graph.focusSearch();
    if (state.view === 'files' && readingPane.contains(target) && readingSearch.openFind()) return;
    rememberReadingPosition(); setView('files'); $('files-view').classList.remove('reading');
    workspaceMemory?.setListHidden(false);
    $('search-input').focus(); $('search-input').select();
    return;
  }
  if (state.view !== 'files') return;
  if (command === 'next' || command === 'previous') return readingSearch.step(command === 'next' ? 1 : -1);
  if (typing) return;
  if (command === 'back' && !$('back-note-link').hidden) $('back-note-link').click();
  if (['rename', 'edit', 'favorite', 'delete'].includes(command)) noteShortcut(command, target);
});

document.querySelector('.brand').addEventListener('click', event => { event.preventDefault(); chooseFolder('all'); });
document.addEventListener('dragend', endDrag);
for (const id of ['root-drop', 'unfiled-notes']) {
  const target = $(id);
  target.addEventListener('dragover', event => {
    if (!state.drag || state.busy || id === 'unfiled-notes' && state.drag.type !== 'note') return;
    event.preventDefault(); target.classList.add('drag-inside'); event.dataTransfer.dropEffect = 'move';
  });
  target.addEventListener('dragleave', () => clearDropClasses(target));
  target.addEventListener('drop', event => {
    if (!state.drag || state.busy || id === 'unfiled-notes' && state.drag.type !== 'note') return;
    event.preventDefault(); const item = state.drag; endDrag();
    if (item.type === 'note') moveNote(item.id, null); else moveFolder(item.id, null, null);
  });
}
window.addEventListener('beforeunload', event => {
  workspaceMemory?.remember();
  if (hasUnsavedChanges()) { event.preventDefault(); event.returnValue = ''; }
});
function hasUnsavedChanges() { return state.busy || Boolean(pendingReviewRound) || bodyEditor.isUploading() || editorDirty() || folderDirty() || Boolean(graph.hasUnsavedChanges?.()); }
function beginAiEdit() {
  if (!state.loaded || state.editor || document.querySelector('dialog[open]') || hasUnsavedChanges()) return false;
  setBusy(true);
  return true;
}
async function finishAiEdit(applied) {
  try {
    if (applied) {
      const selected = state.note?.id ?? null;
      clearDetail();
      state.loaded = false;
      if (await reloadAll(selected)) message('已将所选 AI 建议写入笔记。');
      else message('建议已写入。请点击目录旁的“重新读取”查看最新正文。', true);
    }
  } finally { setBusy(false); }
}
function prepareClose() {
  const editor = state.editor;
  clearTimeout(autoTimer);
  if (state.busy || pendingReviewRound || bodyEditor.isUploading()) return 'busy';
  const dirty = folderDirty() || graph.hasUnsavedChanges() || editorRelations.dirty() ||
    (editor && (editor.coverAction !== 'none' || (editor.id && !editor.membershipDone)));
  const status = dirty ? 'dirty' : 'clean';
  if (!editor) return status;
  window.workspace.closeStatus = 'pending';
  Promise.resolve(editor.pending).then(() => drafts.flush()).then(ok => {
    window.workspace.closeStatus = ok ? status : 'failed';
  }).catch(() => { window.workspace.closeStatus = 'failed'; });
  return 'pending';
}
function aiNoteId() {
  if (!state.loaded || state.busy || state.editor || state.loadingNote === state.detailRead || state.view !== 'files' || document.querySelector('dialog[open]') ||
      !$('note-detail').getClientRects().length) return null;
  return state.note?.id ?? null;
}
window.workspace = { openShortcuts, aiNoteId, prepareClose, reload: reloadAll, selectNote, openEditor, chooseFolder, setView, hasUnsavedChanges, beginAiEdit, finishAiEdit, openReadingExport: () => readingExport.open(), openReadingImport: () => readingImport.open() };
const sidebarNav = document.querySelector('.sidebar-nav');
new ResizeObserver(() => {
  document.querySelector('.sidebar').style.setProperty('--sidebar-nav-height', `${sidebarNav.getBoundingClientRect().height}px`);
}).observe(sidebarNav);
const panelSizing = createPanelSizing();
const dialogSizing = createDialogSizing();
const appearance = createAppearance({ getView: () => state.view, setView, notify: message,
  remember: () => workspaceMemory.remember() });
workspaceMemory = createWorkspaceMemory(state, { renderTree, renderCategories, renderNotes, selectNote, setView,
  restoreAppearance: appearance.restore, restoreLibrary: library.restore,
  restoreSizes: directory => { panelSizing.restore(directory); dialogSizing.restore(directory); } });
async function initializeWorkspace() {
  if (await reloadAll()) await workspaceMemory.restore();
  $('appearance-button').disabled = false;
  await drafts.initialize();
}
initializeWorkspace();
