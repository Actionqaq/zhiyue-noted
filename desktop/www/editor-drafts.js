import { request } from './bridge.js';

// Both lists share a compact sidebar row, keyboard-accessible dialog and per-item actions.
export function createRecoveryList(id, label, buttonId, path) {
  let shortcuts = document.querySelector('.recovery-shortcuts');
  if (!shortcuts) {
    shortcuts = document.createElement('div');
    shortcuts.className = 'recovery-shortcuts';
    document.querySelector('.folder-section-heading').before(shortcuts);
  }
  const button = document.createElement('button');
  button.id = buttonId; button.type = 'button'; button.className = 'folder-shortcut';
  button.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>${label}<span class="item-count"></span>`;
  shortcuts.append(button);
  const dialog = document.createElement('dialog');
  dialog.id = `${id}-dialog`; dialog.className = 'small-dialog recovery-dialog';
  dialog.setAttribute('aria-labelledby', `${id}-heading`);
  dialog.innerHTML = `<div class="dialog-heading"><h2 id="${id}-heading">${label}</h2><button id="close-${id}" class="icon-button" type="button" aria-label="关闭${label}">×</button></div>
    <p class="muted" id="${id}-description"></p><ul class="recovery-list"></ul><p class="form-message" role="status"></p>`;
  document.body.append(dialog);
  const list = dialog.querySelector('ul'), error = dialog.querySelector('.form-message');
  dialog.querySelector('.icon-button').addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (dialog.hasAttribute('aria-busy')) event.preventDefault(); });
  function busy(value) {
    if (value) dialog.setAttribute('aria-busy', 'true'); else dialog.removeAttribute('aria-busy');
    for (const control of dialog.querySelectorAll('button')) control.disabled = value;
  }
  function show(hint) {
    error.textContent = '';
    list.replaceChildren();
    dialog.querySelector('.muted').textContent = hint;
    if (!dialog.open) dialog.showModal();
  }
  function item(title, detail, excerpt, actions) {
    const row = document.createElement('li');
    row.innerHTML = '<div class="recovery-content"><strong></strong><small></small><p></p></div><div class="recovery-actions"></div>';
    row.querySelector('strong').textContent = title;
    row.querySelector('small').textContent = detail;
    row.querySelector('p').textContent = excerpt || '';
    for (const { text, run, danger } of actions) {
      const action = document.createElement('button');
      action.type = 'button'; action.textContent = text;
      action.className = danger ? 'quiet-button danger' : 'secondary-button';
      action.setAttribute('aria-label', `${text}「${title}」`);
      action.addEventListener('click', async () => {
        busy(true); error.textContent = '';
        try { await run(); }
        catch (e) { error.textContent = e.message; }
        finally { busy(false); }
      });
      row.querySelector('.recovery-actions').append(action);
    }
    list.append(row);
  }
  return { button, dialog, show, item, error, count: value => { button.querySelector('.item-count').textContent = value; } };
}

function contentValues(values) {
  return { question: values.question, answer: values.answer, category: values.category, richBody: values.richBody ?? null };
}
function sameContent(left, right) {
  return Boolean(left && right) && JSON.stringify(contentValues(left)) === JSON.stringify(contentValues(right));
}
function matchesBaseline(values, baseline) {
  try { return sameContent(values, JSON.parse(baseline)); }
  catch { return false; }
}

export function createEditorDrafts(actions) {
  const ui = createRecoveryList('draft', '草稿箱', 'recover-draft', 'M13 5H5v15h15v-8M10 14l1-4 8-8 3 3-8 8-4 1Z');
  const entries = new Map();
  let timer = null, recovering = false, ready = false;
  let queue = Promise.resolve();
  function refresh() { ui.count(ready ? entries.size : '…'); }

  // Serialize writes and cleanup so a delayed PUT cannot recreate a discarded draft.
  function enqueue(method, key, body) {
    const operation = queue.then(async () => {
      const response = await request(key ? `/editor-drafts/${key}` : '/editor-drafts', { method, body });
      const result = response.status === 204 ? null : await response.json();
      if (!response.ok) throw new Error(result?.message || '草稿操作未完成，请稍后重试。');
      if (method === 'PUT') {
        const { noteId, question, answer, savedAt } = result;
        entries.set(key, { key, noteId, question, excerpt: answer.slice(0, 80), savedAt });
      } else if (method === 'DELETE') entries.delete(key);
      else if (!key) {
        entries.clear();
        for (const item of result) entries.set(item.key, item);
        ready = true;
      }
      refresh();
      return result;
    });
    queue = operation.catch(() => {});
    return operation;
  }
  async function clear() {
    clearTimeout(timer); timer = null;
    const key = actions.getEditor()?.draftKey;
    if (key) await enqueue('DELETE', key);
  }
  async function flush() {
    clearTimeout(timer); timer = null;
    const editor = actions.getEditor();
    if (!editor) return true;
    const values = actions.getValues();
    const clean = matchesBaseline(values, editor.baseline);
    try {
      if (clean) await clear();
      else {
        editor.draftKey ??= crypto.randomUUID().replaceAll('-', '');
        await enqueue('PUT', editor.draftKey, { noteId: editor.id, folderId: editor.targetFolder, ...contentValues(values), baseline: editor.baseline });
      }
      if (actions.getEditor() === editor && sameContent(actions.getValues(), values) && !actions.isBusy()) {
        actions.status(clean ? '正文与已保存内容一致。' : editor.id ? '正文草稿已保留。' : '正文草稿已保留 · Ctrl+S 保存为笔记');
      }
      return true;
    } catch (error) {
      if (actions.getEditor() === editor) actions.status(`草稿未能保存或清理。${error.message}`, true);
      return false;
    }
  }
  function changed() {
    if (!actions.getEditor()) return;
    actions.status('正在保留正文草稿…');
    if (!timer) timer = setTimeout(flush, 600);
  }
  async function restore(key) {
    const draft = await enqueue('GET', key);
    if (!draft) throw new Error('草稿已不存在，请重新打开草稿箱。');
    const card = actions.getCards().find(item => item.id === draft.noteId);
    const sameOriginal = card && (matchesBaseline(card, draft.baseline) || sameContent(card, draft));
    const folderId = actions.getFolders().some(folder => folder.id === draft.folderId) ? draft.folderId : null;
    const match = !draft.noteId && actions.getCards().find(item => sameContent(item, draft));
    if (match && window.confirm(`「${match.question}」的内容和格式与草稿完全相同。是否打开已保存的笔记并清理这份草稿？\n\n选择“取消”将恢复为副本。`)) {
      await enqueue('DELETE', key);
      ui.dialog.close();
      return actions.openSavedNote(match.id);
    }
    recovering = true; ui.dialog.close();
    try { await actions.openEditor(sameOriginal ? card : null, { folderId, draft: { ...draft, key } }); }
    catch (error) { actions.notify(error.message || '草稿恢复失败，原草稿已保留。', true); }
    finally { recovering = false; }
  }
  function show(noteId) {
    const rows = [...entries.values()].filter(entry => !noteId || entry.noteId === noteId);
    ui.show(!rows.length ? '目前没有草稿。' : noteId ? '这篇笔记有未保存的草稿，可以继续编辑或丢弃草稿。'
      : '草稿保留标题、分类、正文格式和图片。封面与关联需要单独保存。');
    for (const entry of rows.sort((a, b) => (b.savedAt || '').localeCompare(a.savedAt || ''))) {
      const title = entry.unreadable ? '暂时无法读取的草稿' : entry.question.trim() || '未命名笔记';
      const controls = [];
      if (!entry.unreadable) controls.push({ text: '继续编辑', run: () => restore(entry.key) });
      controls.push({ text: '丢弃', danger: true, run: async () => {
        if (!window.confirm(`丢弃「${title}」的草稿？此操作无法撤销，已保存的笔记不受影响。`)) return;
        await enqueue('DELETE', entry.key);
        if (noteId && ![...entries.values()].some(item => item.noteId === noteId)) ui.dialog.close();
        else show(noteId);
      } });
      const detail = entry.unreadable ? '原文件已保留，可以稍后重试。' :
        `${entry.noteId ? '已有笔记' : '新笔记'} · ${new Date(entry.savedAt).toLocaleString('zh-CN')}`;
      ui.item(title, detail, entry.excerpt, controls);
    }
  }
  function allowOpen(noteId) {
    if (recovering || !noteId || actions.getEditor()) return true;
    if ([...entries.values()].some(item => item.noteId === noteId)) { show(noteId); return false; }
    return true;
  }
  ui.button.addEventListener('click', async () => {
    if (actions.isBusy() || actions.getEditor() || ui.button.disabled) return;
    ui.button.disabled = true;
    try { await enqueue('GET'); if (!actions.getEditor() && !actions.isBusy()) show(); }
    catch (error) { actions.notify(error.message, true); }
    finally { ui.button.disabled = false; }
  });
  return {
    allowOpen, changed, flush, clear, refresh,
    async initialize() {
      try { await enqueue('GET'); }
      catch (error) { ui.count('!'); actions.notify(`草稿箱暂时无法读取。${error.message}`, true); }
    }
  };
}
