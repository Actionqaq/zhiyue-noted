import { request } from './bridge.js';

// One editor is open at a time. Draft writes are serialized so a late PUT cannot undo a DELETE.
export function createEditorDrafts(actions) {
  const $ = id => document.getElementById(id);
  let stored = null, ready = false, unreadable = false, recovering = false, timer = null;
  let queue = Promise.resolve();
  const button = document.createElement('button');
  button.id = 'recover-draft'; button.className = 'folder-shortcut'; button.type = 'button';
  button.textContent = '↺ 恢复正文草稿'; button.hidden = true;
  document.querySelector('.folder-section-heading').before(button);
  const dialog = document.createElement('dialog');
  dialog.id = 'draft-dialog'; dialog.className = 'small-dialog';
  dialog.setAttribute('aria-labelledby', 'draft-heading');
  dialog.innerHTML = '<div class="dialog-heading"><h2 id="draft-heading">未保存的正文草稿</h2><button id="close-draft" class="icon-button" type="button" aria-label="稍后处理草稿">×</button></div><p id="draft-description" class="muted"></p><p class="muted">草稿包含文字、格式和正文图片；恢复后仍需点击保存。未保存的封面图片需要重新选择。</p><p id="draft-error" class="form-message" role="status"></p><div class="dialog-actions"><button id="discard-draft" class="quiet-button danger" type="button">丢弃草稿</button><button id="use-saved-note" class="secondary-button" type="button" hidden>使用已保存笔记</button><button id="restore-draft" class="primary-button" type="button">恢复草稿</button></div>';
  document.body.append(dialog);
  function refresh() { button.hidden = Boolean(actions.getEditor()) || !(stored || unreadable); }
  function enqueue(method, body) {
    const operation = queue.then(async () => {
      const response = await request('/editor-draft', { method, body });
      if (!response.ok) throw new Error('正文草稿未能保存或清理，请保留当前内容后重试。');
      return response.status === 204 ? null : response.json();
    });
    queue = operation.catch(() => {});
    return operation;
  }
  function snapshot(editor, values) {
    return { noteId: editor.id, folderId: editor.targetFolder, ...contentValues(values), baseline: editor.baseline };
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
  async function clear() {
    clearTimeout(timer); timer = null;
    await enqueue('DELETE');
    stored = null; unreadable = false; refresh();
  }
  async function flush() {
    clearTimeout(timer); timer = null;
    const editor = actions.getEditor();
    if (!editor || !ready) return true;
    const values = actions.getValues(), data = snapshot(editor, values);
    try {
      if (matchesBaseline(values, editor.baseline)) await clear();
      else { stored = await enqueue('PUT', data); refresh(); }
      if (actions.getEditor() === editor && sameContent(actions.getValues(), values) && !actions.isBusy()) {
        actions.status(stored ? '正文草稿已保留 · Ctrl+S 正式保存' : '正文与已保存内容一致。');
      }
      return true;
    } catch (error) {
      if (actions.getEditor() === editor) actions.status(error.message, true);
      return false;
    }
  }
  function changed() {
    if (!actions.getEditor()) return;
    actions.status('正文尚未正式保存 · 正在保留草稿…');
    // A bounded delay also saves during continuous typing, rather than waiting for typing to stop.
    if (!timer) timer = setTimeout(flush, 600);
  }
  function showRecovery() {
    if (dialog.open) return;
    const match = savedMatch();
    $('draft-description').textContent = unreadable
      ? '草稿文件暂时无法读取，原文件已保留。可以稍后再试；丢弃草稿不会删除已保存的笔记。'
      : `「${stored?.question || '未命名笔记'}」有一份未正式保存的正文，可恢复继续编辑，或丢弃草稿。`;
    if (match) $('draft-description').textContent = `笔记 #${match.id} 已保存了与草稿相同的内容和格式。可以使用已有笔记并清理草稿；仅在需要另一篇副本时选择“恢复为副本”。`;
    $('use-saved-note').hidden = !match;
    $('restore-draft').textContent = match ? '恢复为副本' : '恢复草稿';
    $('draft-error').textContent = '';
    $('restore-draft').disabled = !stored;
    dialog.showModal();
  }
  function savedMatch() {
    if (!stored || stored.noteId) return null;
    return actions.getCards().find(card => sameContent(card, stored));
  }
  function allowOpen() {
    if (recovering || actions.getEditor()) return true;
    if (!ready) { actions.notify('正在检查本地草稿，请稍后再打开编辑器。'); return false; }
    if (stored || unreadable) { showRecovery(); return false; }
    return true;
  }
  button.addEventListener('click', showRecovery);
  $('close-draft').addEventListener('click', () => dialog.close());
  $('use-saved-note').addEventListener('click', async () => {
    const match = savedMatch();
    if (!match) return;
    $('use-saved-note').disabled = true;
    try { await clear(); dialog.close(); await actions.openSavedNote(match.id); }
    catch (error) { $('draft-error').textContent = error.message; }
    finally { $('use-saved-note').disabled = false; }
  });
  $('discard-draft').addEventListener('click', async () => {
    $('discard-draft').disabled = true; $('restore-draft').disabled = true;
    try { await clear(); dialog.close(); }
    catch (error) { $('draft-error').textContent = error.message; }
    finally { $('discard-draft').disabled = false; $('restore-draft').disabled = !stored; }
  });
  $('restore-draft').addEventListener('click', async () => {
    if (!stored || recovering) return;
    const draft = stored;
    const card = actions.getCards().find(card => card.id === draft.noteId);
    const sameOriginal = card && (matchesBaseline(card, draft.baseline) || sameContent(card, draft));
    const folderId = actions.getFolders().some(folder => folder.id === draft.folderId) ? draft.folderId : null;
    recovering = true; dialog.close();
    try {
      await actions.openEditor(sameOriginal ? card : null, { folderId, draft });
      refresh();
    } catch (error) { actions.notify(error.message || '草稿恢复失败，原草稿已保留。', true); }
    finally { recovering = false; }
  });
  return {
    allowOpen, changed, flush, clear, refresh,
    async initialize() {
      try {
        const response = await request('/editor-draft');
        if (!response.ok) throw new Error('本地草稿暂时无法读取，已保存的笔记仍可阅读。');
        stored = response.status === 204 ? null : await response.json();
      } catch (error) { unreadable = true; actions.notify(error.message, true); }
      finally { ready = true; refresh(); }
    }
  };
}
