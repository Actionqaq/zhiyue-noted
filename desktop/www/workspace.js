import { request } from './bridge.js';
import { createGraphView } from './graph.js';

const $ = id => document.getElementById(id);
const state = { cards: [], chapters: [], folder: 'all', note: null, busy: false, loaded: false, view: 'files', reviewId: null, collapsed: new Set(), read: 0, detailRead: 0, editorVersion: 0, editor: null, drag: null };
let objectUrl = null;
let searchTimer = null;
let messageTimer = null;
const graph = createGraphView($('graph-view'), {
  onOpenNote: openNoteInFolder,
  onEditNote: editNoteProperties,
  onChanged: () => reloadAll(),
  onMessage: (text, isError) => message(text, isError)
});

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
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
  $('editor-message').textContent = text;
  $('editor-message').classList.toggle('error', isError);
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
  $('editor-fields').disabled = value;
  for (const id of ['new-note', 'empty-create', 'new-folder', 'save-note', 'close-editor', 'save-folder', 'close-folder', 'cancel-folder', 'folder-name', 'edit-note', 'delete-note', 'folder-up', 'folder-down']) $(id).disabled = value;
  document.querySelectorAll('[draggable]').forEach(element => { element.draggable = !value; });
  $('note-form').setAttribute('aria-busy', String(value));
  if (!value) renderFolderTools();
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
function currentParent() { return typeof state.folder === 'number' ? state.folder : null; }
function renderTree() {
  const tree = $('folder-tree');
  tree.replaceChildren();
  const visited = new Set();
  function renderBranch(chapter, depth, hiddenByParent = false) {
    if (visited.has(chapter.id)) return;
    visited.add(chapter.id);
    const children = siblings(chapter.id);
    const row = node('li', 'folder-row');
    row.dataset.id = String(chapter.id);
    row.dataset.depth = String(depth);
    row.style.setProperty('--indent', `${Math.min(depth, 8) * 12}px`);
    row.classList.toggle('selected', state.folder === chapter.id);
    row.hidden = hiddenByParent;
    row.draggable = !state.busy;
    const toggle = node('button', 'folder-toggle', children.length ? state.collapsed.has(chapter.id) ? '›' : '⌄' : '·');
    toggle.type = 'button';
    toggle.title = children.length ? '展开或收起子文件夹' : '没有子文件夹';
    toggle.setAttribute('aria-label', `${state.collapsed.has(chapter.id) ? '展开' : '收起'} ${chapter.name}`);
    toggle.setAttribute('aria-expanded', String(!state.collapsed.has(chapter.id)));
    toggle.disabled = !children.length;
    toggle.addEventListener('click', () => {
      if (state.collapsed.has(chapter.id)) state.collapsed.delete(chapter.id); else state.collapsed.add(chapter.id);
      renderTree();
    });
    const button = node('button', 'folder-open');
    button.type = 'button';
    button.title = folderPath(chapter.id);
    button.setAttribute('aria-pressed', String(state.folder === chapter.id));
    const count = state.cards.filter(card => card.chapterId === chapter.id).length;
    const countLabel = node('span', 'folder-count', String(count));
    countLabel.title = `此文件夹直接收纳 ${count} 篇笔记，不受搜索和分类筛选影响`;
    button.append(node('span', 'folder-icon', '▱'), node('span', 'folder-name', chapter.name), countLabel);
    button.addEventListener('click', () => chooseFolder(chapter.id));
    row.append(toggle, button);
    row.addEventListener('dragstart', event => startDrag(event, 'folder', chapter.id));
    row.addEventListener('dragover', event => folderDragOver(event, row));
    row.addEventListener('dragleave', event => { if (!row.contains(event.relatedTarget)) clearDropClasses(row); });
    row.addEventListener('drop', event => dropOnFolder(event, chapter, row));
    tree.append(row);
    for (const child of children) renderBranch(child, depth + 1, hiddenByParent || state.collapsed.has(chapter.id));
  }
  for (const root of siblings(null)) renderBranch(root, 0);
  for (const chapter of state.chapters) if (!visited.has(chapter.id)) renderBranch(chapter, 0);
  $('folder-empty').hidden = state.chapters.length !== 0;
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
}
function chooseFolder(id) {
  state.detailRead++;
  state.folder = id;
  state.reviewId = null;
  if (state.view !== 'review') setView('files');
  $('files-view').classList.remove('reading');
  renderTree();
  renderNotes();
}
function renderCategories() {
  const selected = $('category-filter').value;
  const values = [...new Set(state.cards.map(card => card.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  $('category-filter').replaceChildren(new Option('全部分类', ''));
  for (const value of values) $('category-filter').add(new Option(value, value));
  if (selected && !values.includes(selected)) $('category-filter').add(new Option(`${selected}（暂无笔记）`, selected));
  $('category-filter').value = selected;
}
function notesInCurrentFolder() {
  return state.cards.filter(card => state.folder === 'all' || (card.chapterId ?? null) === state.folder);
}
function filteredNotes() {
  const keyword = $('search-input').value.trim().toLocaleLowerCase();
  const category = $('category-filter').value;
  return notesInCurrentFolder().filter(card => (!category || card.category === category)
    && (!keyword || `${card.question}\n${card.answer}`.toLocaleLowerCase().includes(keyword)));
}
function clearBlockingFilters(card) {
  const keyword = $('search-input').value.trim().toLocaleLowerCase();
  if (keyword && !`${card.question}\n${card.answer}`.toLocaleLowerCase().includes(keyword)) $('search-input').value = '';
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
function openNoteInFolder(id) {
  const card = state.cards.find(item => item.id === id);
  if (!card) return false;
  clearBlockingFilters(card);
  expandFolderAncestors(card.chapterId);
  chooseFolder(card.chapterId ?? null);
  return selectNote(id);
}
function renderNotes() {
  const cards = filteredNotes();
  if (state.note && !cards.some(card => card.id === state.note.id)) clearDetail(false);
  const folder = state.chapters.find(chapter => chapter.id === state.folder);
  $('list-heading').textContent = folder ? folder.name : state.folder === null ? '未归类' : '全部笔记';
  const keyword = $('search-input').value.trim();
  const category = $('category-filter').value;
  const hasFilters = Boolean(keyword || category);
  $('list-count').textContent = hasFilters ? `${cards.length} / ${notesInCurrentFolder().length} 篇` : `${cards.length} 篇`;
  $('list-count').title = hasFilters ? '匹配笔记数 / 当前文件夹范围内的笔记总数' : '当前文件夹范围内的笔记总数';
  const scopeText = folder ? '显示直接存放于此文件夹的笔记。' : state.folder === null ? '还没有放入文件夹的笔记。' : '所有值得留下的想法。';
  const filters = [category ? `分类：${category}` : '', keyword ? `关键词：${keyword}` : ''].filter(Boolean);
  $('list-context').textContent = scopeText + (filters.length ? ` 当前筛选：${filters.join('；')}。` : '');
  $('filter-active').textContent = $('category-filter').value ? '· 已筛选' : '';
  const list = $('note-list');
  list.replaceChildren();
  for (const card of cards) {
    const item = node('li', 'note-item');
    const button = node('button', 'note-button');
    button.type = 'button';
    button.dataset.id = String(card.id);
    button.classList.toggle('selected', state.note?.id === card.id);
    button.setAttribute('aria-pressed', String(state.note?.id === card.id));
    button.draggable = !state.busy;
    button.title = '点击阅读；拖到文件夹可移动笔记';
    button.append(node('span', 'note-list-title', card.question), node('span', 'note-list-excerpt', card.answer));
    const location = node('span', 'note-list-location', `文件夹：${folderPath(card.chapterId)}`);
    location.title = location.textContent;
    button.append(location);
    const meta = node('span', 'note-list-meta');
    meta.append(node('span', '', `分类：${card.category}`), node('span', '', `#${card.id}`));
    button.append(meta);
    button.addEventListener('click', () => selectNote(card.id));
    button.addEventListener('dragstart', event => startDrag(event, 'note', card.id));
    item.append(button); list.append(item);
  }
  $('list-empty').hidden = cards.length > 0;
  $('empty-hint').textContent = $('search-input').value.trim() || $('category-filter').value ? '试试其他关键词，或清除筛选。' : '点击“新建笔记”，写下第一个想法。';
  if (state.view === 'review') renderReview();
}
function renderReview() {
  const cards = filteredNotes();
  const index = Math.max(0, cards.findIndex(card => card.id === state.reviewId));
  const card = cards[index];
  state.reviewId = card?.id ?? null;
  const filters = [$('list-heading').textContent, $('category-filter').value, $('search-input').value.trim() ? `关键词：${$('search-input').value.trim()}` : ''].filter(Boolean);
  $('review-scope').textContent = filters.join(' · ');
  $('review-progress').textContent = cards.length ? `${index + 1} / ${cards.length} 篇` : '0 篇';
  $('review-empty').hidden = Boolean(card);
  $('review-content').hidden = !card;
  $('review-answer').hidden = true;
  $('review-reveal').textContent = '展开正文';
  $('review-reveal').setAttribute('aria-expanded', 'false');
  $('review-question').textContent = card?.question ?? '';
  $('review-category').textContent = card?.category ?? '';
  $('review-answer').textContent = card?.answer ?? '';
  $('review-previous').disabled = index === 0;
  $('review-next').disabled = index >= cards.length - 1;
}
function moveReview(direction) {
  const cards = filteredNotes();
  const index = cards.findIndex(card => card.id === state.reviewId);
  const next = cards[index + direction];
  if (next) { state.reviewId = next.id; renderReview(); }
}
async function reloadAll(preferredId = state.note?.id ?? null, { revealPreferred = false } = {}) {
  const version = ++state.read;
  const selectionVersion = state.detailRead;
  try {
    const [cards, chapters] = await Promise.all([jsonRequest('/cards'), jsonRequest('/chapters/all')]);
    if (version !== state.read) return false;
    if (!Array.isArray(cards) || !Array.isArray(chapters)) throw new Error('本地文件的内容格式不正确，请检查知识库文件。');
    state.cards = cards; state.chapters = chapters; state.loaded = true;
    if (typeof state.folder === 'number' && !chapters.some(chapter => chapter.id === state.folder)) state.folder = 'all';
    const preferred = cards.find(card => card.id === preferredId);
    if (revealPreferred && selectionVersion === state.detailRead && preferred) {
      if (state.folder !== 'all') state.folder = preferred.chapterId ?? null;
      clearBlockingFilters(preferred);
      if (state.folder !== 'all') expandFolderAncestors(state.folder);
    }
    renderTree(); renderCategories(); renderNotes();
    graph.update({ cards, chapters });
    if (selectionVersion === state.detailRead && preferredId && filteredNotes().some(card => card.id === preferredId)) await selectNote(preferredId, false);
    return true;
  } catch (error) {
    if (version === state.read) message(error.message || '暂时无法读取本地笔记，请重新读取。', true);
    return false;
  }
}
function clearDetail(cancelPending = true) {
  if (cancelPending) state.detailRead++;
  state.note = null;
  $('note-detail').hidden = true; $('reading-empty').hidden = false;
  $('files-view').classList.remove('reading');
}
async function selectNote(id, reveal = true) {
  if (!positiveId(Number(id)) || !filteredNotes().some(card => card.id === Number(id))) return false;
  const version = ++state.detailRead;
  try {
    const response = await request(`/cards/${id}`);
    if (version !== state.detailRead) return false;
    if (!response.ok) {
      if (response.status === 404 && state.note?.id === Number(id)) { clearDetail(); renderNotes(); }
      throw new Error(reason(response));
    }
    const card = await response.json();
    if (version !== state.detailRead || !filteredNotes().some(item => item.id === card.id)) return false;
    state.note = card;
    $('note-detail').hidden = false; $('reading-empty').hidden = true;
    $('note-breadcrumb').textContent = folderPath(card.chapterId);
    $('note-category').textContent = card.category;
    $('note-title').textContent = card.question;
    $('note-body').textContent = card.answer;
    $('note-information').textContent = `笔记 #${card.id} · ${folderPath(card.chapterId)}`;
    $('note-cover').hidden = true; $('note-cover').removeAttribute('src');
    if (reveal) $('files-view').classList.add('reading');
    renderNotes();
    await loadCover(card.id, version);
    return true;
  } catch (error) {
    if (version === state.detailRead) message(error.message || '笔记读取失败，请重新读取。', true);
    return false;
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
async function deleteNote() {
  if (state.busy || !state.note) return;
  const { id, question } = state.note;
  setBusy(true);
  try {
    const reviews = await jsonRequest(`/cards/${id}/reviews`);
    if (!Array.isArray(reviews)) throw new Error('暂时无法确认复习记录，请重新读取后再试。');
    const reviewNotice = reviews.length ? `同时删除它的 ${reviews.length} 条复习记录。` : '这篇笔记没有复习记录。';
    if (!window.confirm(`删除「${question}」？\n\n${reviewNotice}\n将清理它的关系连线、画布位置和封面引用。其他笔记和它们的记录会保留。\n\n此操作无法撤销。`)) return;
    const response = await request(`/cards/${id}`, { method: 'DELETE' });
    if (response.status !== 204 && response.status !== 404) throw new Error(reason(response));
    if (state.note?.id === id) { clearDetail(); renderNotes(); }
    const refreshed = await reloadAll();
    message(refreshed ? '笔记已删除。' : '笔记已删除，列表暂时读取失败。重新读取即可。', !refreshed);
  } catch (error) { message(`${error.message || '无法确认删除结果。'} 请重新读取后核对。`, true); }
  finally { setBusy(false); }
}
function editorValues() {
  return { question: $('title-input').value, answer: $('body-input').value, category: $('category-input').value };
}
function editorDirty() {
  return Boolean(state.editor && (JSON.stringify(editorValues()) !== state.editor.baseline || state.editor.coverAction !== 'none' || state.editor.id && !state.editor.membershipDone));
}
function releasePreview() { if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = null; } }
function closeEditor(force = false) {
  if (state.busy && !force) return false;
  if (!force && editorDirty() && !window.confirm('有尚未保存的内容，确定放弃这些修改吗？')) return false;
  state.editorVersion++; state.editor = null; releasePreview();
  $('editor-dialog').close();
  return true;
}
async function editNoteProperties(id) {
  if (state.busy) return;
  let card;
  setBusy(true);
  try { card = await jsonRequest(`/cards/${id}`); }
  catch (error) { message(error.message || '笔记读取失败，请重新读取后再编辑。', true); }
  finally { setBusy(false); }
  if (card) openEditor(card, { properties: true, returnView: 'graph' });
}
async function openEditor(card = null, { properties = false, returnView = 'files' } = {}) {
  if (state.busy) return;
  if (state.editor && !closeEditor()) return;
  const version = ++state.editorVersion;
  const values = card ? { question: card.question, answer: card.answer, category: card.category } : { question: '', answer: '', category: '未分类' };
  const targetFolder = card ? card.chapterId ?? null : currentParent();
  state.editor = { id: card?.id ?? null, targetFolder, returnView, baseline: JSON.stringify(values), contentSaved: card ? JSON.stringify(values) : null, membershipDone: !!card || targetFolder === null, coverAction: 'none', coverFile: null, unknownCreate: false };
  $('title-input').value = values.question; $('body-input').value = values.answer; $('category-input').value = values.category;
  $('cover-input').value = ''; $('editor-cover').hidden = true; $('editor-cover').removeAttribute('src'); $('editor-more').open = properties;
  $('editor-heading').textContent = properties ? '编辑笔记属性' : card ? '编辑笔记' : '新建笔记';
  $('editor-location').textContent = folderPath(targetFolder);
  $('save-note').textContent = card ? '保存修改' : '保存笔记';
  editorMessage('内容保存在这台电脑上。');
  $('editor-dialog').showModal(); $('title-input').focus(); resizeTitle();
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
function resizeTitle() { $('title-input').style.height = 'auto'; $('title-input').style.height = `${$('title-input').scrollHeight}px`; }
function chooseCover() {
  if (!state.editor || state.busy) return;
  const file = $('cover-input').files[0];
  if (!file) return;
  if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 5 * 1024 * 1024) {
    $('cover-input').value = ''; editorMessage('请选择不超过 5 MB 的 PNG 或 JPG 图片。', true); return;
  }
  state.editor.coverAction = 'upload'; state.editor.coverFile = file;
  releasePreview(); objectUrl = URL.createObjectURL(file);
  $('editor-cover').src = objectUrl; $('editor-cover').hidden = false;
  editorMessage('封面已选择，将与笔记一起保存。');
}
function removeCover() {
  if (!state.editor || state.busy) return;
  state.editor.coverAction = 'remove'; state.editor.coverFile = null;
  releasePreview(); $('cover-input').value = ''; $('editor-cover').hidden = true; $('editor-cover').removeAttribute('src');
  editorMessage('保存后将移除封面。');
}
async function saveNote(event) {
  event.preventDefault();
  const editor = state.editor;
  if (!editor || state.busy) return;
  const values = editorValues();
  if (!values.question.trim() || !values.answer.trim() || !values.category.trim()) {
    editorMessage('请填写标题和正文；分类也不能仅包含空格。', true); return;
  }
  if (editor.unknownCreate && !window.confirm('上次新增的保存结果尚未确认。请先确认笔记列表中没有相同笔记，再重试，避免重复创建。是否仍要重试？')) return;
  setBusy(true); $('save-note').textContent = '正在保存…';
  editorMessage('正在保存到本地…');
  let creating = false;
  try {
    const serialized = JSON.stringify(values);
    if (!editor.id || editor.contentSaved !== serialized) {
      creating = !editor.id;
      const response = await request(editor.id ? `/cards/${editor.id}` : '/cards', writeOptions(editor.id ? 'PUT' : 'POST', values));
      if (!response.ok) { creating = false; throw new Error(reason(response)); }
      const saved = await response.json();
      if (!positiveId(saved.id)) throw new Error('保存结果无法确认，请重新读取笔记列表后核对。');
      editor.id = saved.id; editor.contentSaved = serialized; editor.baseline = serialized; editor.unknownCreate = false; creating = false;
      $('editor-heading').textContent = '编辑笔记';
    }
    if (!editor.membershipDone) {
      const response = await request(`/cards/${editor.id}/chapter`, writeOptions('PUT', { chapterId: editor.targetFolder }));
      if (!response.ok) throw new Error(`笔记已保存为 #${editor.id}，放入文件夹未完成。${reason(response)} ${response.status === 404 ? '可关闭编辑器，再把这篇笔记拖入其他文件夹。' : '再次保存将继续完成此笔记。'}`);
      editor.membershipDone = true;
    }
    if (editor.coverAction !== 'none') {
      let options;
      if (editor.coverAction === 'upload') { const form = new FormData(); form.append('file', editor.coverFile); options = { method: 'PUT', body: form }; }
      else options = { method: 'DELETE' };
      const response = await request(`/cards/${editor.id}/cover`, options);
      if (!response.ok) throw new Error(`笔记已保存为 #${editor.id}，封面尚未保存。${reason(response)} 可以再次保存重试封面。`);
      editor.coverAction = 'none'; editor.coverFile = null;
    }
    const savedId = editor.id;
    closeEditor(true);
    const refreshed = editor.returnView === 'files'
      ? await reloadAll(savedId, { revealPreferred: true })
      : await reloadAll();
    if (refreshed && editor.returnView === 'files') { setView('files'); $('files-view').classList.add('reading'); }
    message(refreshed ? '笔记已保存。' : `笔记 #${savedId} 已保存，列表暂时读取失败。重新读取即可，无需再次创建。`, !refreshed);
  } catch (error) {
    if (creating) editor.unknownCreate = true;
    const prefix = editor.id ? `已保存的笔记编号为 #${editor.id}。` : creating ? '无法确认是否已新增，请先读取列表核对，避免重复创建。' : '';
    editorMessage(`${prefix}${error.message || '本地保存未完成，输入已保留。'}`, true);
  } finally {
    setBusy(false);
    $('save-note').textContent = state.editor?.id ? '继续保存' : '保存笔记';
  }
}
function openFolderDialog() {
  if (state.busy) return;
  $('folder-name').value = ''; $('folder-message').textContent = '';
  $('folder-dialog').dataset.parent = currentParent() ?? '';
  $('folder-location').textContent = currentParent() ? `创建于 ${folderPath(currentParent())}` : '创建于知识库顶层';
  $('folder-dialog').showModal(); $('folder-name').focus();
}
function folderDirty() { return $('folder-dialog').open && Boolean($('folder-name').value.trim()); }
function closeFolderDialog() {
  if (state.busy) return;
  if (folderDirty() && !window.confirm('放弃新建这个文件夹吗？')) return;
  $('folder-dialog').close();
}
async function saveFolder(event) {
  event.preventDefault();
  if (state.busy) return;
  const name = $('folder-name').value;
  if (!name.trim()) { $('folder-message').textContent = '请输入文件夹名称。'; return; }
  const parentId = $('folder-dialog').dataset.parent ? Number($('folder-dialog').dataset.parent) : null;
  setBusy(true); $('folder-message').textContent = '正在创建…';
  let saved = false;
  try {
    const chapter = await jsonRequest('/chapters', writeOptions('POST', { name, parentId }));
    saved = true;
    $('folder-dialog').close(); state.detailRead++; state.folder = chapter.id;
    expandFolderAncestors(parentId);
    const refreshed = await reloadAll();
    message(refreshed ? '文件夹已创建。' : '文件夹已创建，目录暂时读取失败。重新读取即可，无需再次创建。', !refreshed);
  } catch (error) {
    $('folder-message').textContent = saved ? '文件夹已创建，请重新读取目录。' : `${error.message || '创建结果无法确认。'} 请先重新读取目录核对，再决定是否重试。`;
  } finally { setBusy(false); }
}
function startDrag(event, type, id) {
  if (state.busy || !event.dataTransfer) { event.preventDefault(); return; }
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
  if (state.busy) return;
  if (state.cards.find(card => card.id === id)?.chapterId === chapterId) return;
  setBusy(true);
  try {
    const response = await request(`/cards/${id}/chapter`, writeOptions('PUT', { chapterId }));
    if (!response.ok) throw new Error(reason(response));
    if (chapterId) state.collapsed.delete(chapterId);
    const refreshed = await reloadAll();
    message(refreshed ? `笔记已移至 ${folderPath(chapterId)}。` : '笔记归属已保存，目录暂时读取失败，请重新读取。', !refreshed);
  } catch (error) { message(`${error.message || '移动结果未能确认。'} 请重新读取后核对。`, true); }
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
async function nudgeFolder(direction) {
  const selected = state.chapters.find(chapter => chapter.id === state.folder);
  if (!selected || state.busy) return;
  const family = siblings(selected.parentId);
  const index = family.findIndex(chapter => chapter.id === selected.id);
  if (direction < 0 && index > 0) await moveFolder(selected.id, selected.parentId ?? null, family[index - 1].id);
  if (direction > 0 && index < family.length - 1) await moveFolder(selected.id, selected.parentId ?? null, family[index + 2]?.id ?? null);
}
function setView(view) {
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
  $('settings-dialog').showModal(); $('data-directory').textContent = '正在读取…';
  try { const info = await jsonRequest('/workspace-info'); $('data-directory').textContent = info.dataDirectory || '数据位置暂时无法读取'; }
  catch (error) { $('data-directory').textContent = error.message || '数据位置暂时无法读取'; }
}

$('new-note').addEventListener('click', () => openEditor());
$('empty-create').addEventListener('click', () => openEditor());
$('edit-note').addEventListener('click', () => { if (state.note) openEditor(state.note); });
$('delete-note').addEventListener('click', deleteNote);
$('close-editor').addEventListener('click', () => closeEditor());
$('editor-dialog').addEventListener('cancel', event => { event.preventDefault(); closeEditor(); });
$('note-form').addEventListener('submit', saveNote);
$('title-input').addEventListener('input', resizeTitle);
$('cover-input').addEventListener('change', chooseCover);
$('remove-cover').addEventListener('click', removeCover);
$('reload-button').addEventListener('click', () => reloadAll());
$('all-notes').addEventListener('click', () => chooseFolder('all'));
$('unfiled-notes').addEventListener('click', () => chooseFolder(null));
$('new-folder').addEventListener('click', openFolderDialog);
$('folder-form').addEventListener('submit', saveFolder);
$('close-folder').addEventListener('click', closeFolderDialog);
$('cancel-folder').addEventListener('click', closeFolderDialog);
$('folder-dialog').addEventListener('cancel', event => { event.preventDefault(); closeFolderDialog(); });
$('folder-up').addEventListener('click', () => nudgeFolder(-1));
$('folder-down').addEventListener('click', () => nudgeFolder(1));
function refreshFilteredSelection() {
  state.detailRead++;
  state.reviewId = null;
  renderNotes();
}
$('filter-form').addEventListener('submit', event => { event.preventDefault(); clearTimeout(searchTimer); refreshFilteredSelection(); });
$('search-input').addEventListener('input', () => {
  state.detailRead++; state.reviewId = null;
  clearTimeout(searchTimer); searchTimer = setTimeout(renderNotes, 120);
});
$('category-filter').addEventListener('change', refreshFilteredSelection);
$('clear-filters').addEventListener('click', () => {
  clearTimeout(searchTimer); $('search-input').value = ''; $('category-filter').value = ''; refreshFilteredSelection();
});
$('files-tab').addEventListener('click', () => setView('files'));
$('graph-tab').addEventListener('click', () => setView('graph'));
$('review-tab').addEventListener('click', () => setView('review'));
$('review-reveal').addEventListener('click', () => {
  const hidden = !$('review-answer').hidden;
  $('review-answer').hidden = hidden;
  $('review-reveal').textContent = hidden ? '展开正文' : '收起正文';
  $('review-reveal').setAttribute('aria-expanded', String(!hidden));
});
$('review-previous').addEventListener('click', () => moveReview(-1));
$('review-next').addEventListener('click', () => moveReview(1));
$('review-open').addEventListener('click', () => { if (state.reviewId) { setView('files'); selectNote(state.reviewId); } });
$('review-back-filters').addEventListener('click', () => setView('files'));
$('back-to-list').addEventListener('click', () => $('files-view').classList.remove('reading'));
$('settings-button').addEventListener('click', openSettings);
$('close-settings').addEventListener('click', () => $('settings-dialog').close());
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
  if (hasUnsavedChanges()) { event.preventDefault(); event.returnValue = ''; }
});
function hasUnsavedChanges() { return state.busy || editorDirty() || folderDirty() || Boolean(graph.hasUnsavedChanges?.()); }
window.workspace = { reload: reloadAll, selectNote, openEditor, chooseFolder, setView, hasUnsavedChanges };
reloadAll();
