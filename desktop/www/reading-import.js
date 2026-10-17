import { request } from './bridge.js';

export function createReadingImport({ isBusy, notify, onImported }) {
  const trigger = document.createElement('button');
  trigger.id = 'import-reading-button'; trigger.type = 'button';
  trigger.className = 'secondary-button reading-import-trigger'; trigger.textContent = '导入';
  trigger.title = '导入知页 HTML'; trigger.setAttribute('aria-haspopup', 'dialog');
  document.getElementById('export-reading-button').before(trigger);

  const dialog = document.createElement('dialog');
  dialog.id = 'reading-import-dialog'; dialog.className = 'small-dialog reading-import-dialog';
  dialog.setAttribute('aria-labelledby', 'reading-import-heading');
  dialog.innerHTML = '<div class="reading-import-layout"><div class="dialog-heading"><h2 id="reading-import-heading">导入知页笔记</h2><button id="close-reading-import" class="icon-button" type="button" aria-label="关闭导入窗口">×</button></div><div class="reading-import-content"><p class="reading-import-description">仅支持新版知页导出的 HTML；导入为新文件夹，不覆盖现有笔记。</p><button id="choose-reading-import" class="secondary-button" type="button">选择 HTML 文件</button><section id="reading-import-preview" class="reading-import-preview" aria-label="导入预览" hidden><dl><dt>文件</dt><dd id="reading-import-file"></dd><dt>标题</dt><dd id="reading-import-title"></dd></dl><ul class="reading-import-counts"><li id="reading-import-notes"></li><li id="reading-import-folders"></li><li id="reading-import-relations"></li><li id="reading-import-covers"></li></ul></section><p id="reading-import-message" class="reading-import-message" role="status" hidden></p></div><div class="dialog-actions"><button id="cancel-reading-import" class="quiet-button" type="button">取消</button><button id="confirm-reading-import" class="primary-button" type="button" disabled>确认导入</button></div></div>';
  document.body.append(dialog);
  const bodyImages = document.createElement('li');
  dialog.querySelector('.reading-import-counts').append(bodyImages);
  const $ = id => dialog.querySelector(`#${id}`);
  const choose = $('choose-reading-import'), confirm = $('confirm-reading-import');
  let pending = '', preview = null, token = null, uncertain = false, previousFocus = null;

  function status(text = '', failed = false) {
    const message = $('reading-import-message');
    message.textContent = text; message.hidden = !text; message.classList.toggle('error', failed);
    message.setAttribute('role', failed ? 'alert' : 'status');
  }
  function controls() {
    dialog.setAttribute('aria-busy', String(Boolean(pending)));
    choose.disabled = Boolean(pending) || uncertain;
    confirm.disabled = Boolean(pending) || !preview || uncertain;
    for (const id of ['close-reading-import', 'cancel-reading-import']) $(id).disabled = Boolean(pending);
    trigger.disabled = Boolean(pending) || isBusy();
    choose.textContent = pending === 'preview' ? '正在读取…' : preview ? '重新选择文件' : '选择 HTML 文件';
    confirm.textContent = pending === 'commit' ? '正在导入…' : '确认导入';
  }
  function available() {
    if (pending || !dialog.open) return false;
    if (isBusy()) { status('请等待当前操作完成后再导入。', true); return false; }
    if (document.querySelector('dialog[open]:not(#reading-import-dialog)')) { status('请先关闭其它弹窗，再继续导入。', true); return false; }
    return true;
  }
  async function releasePreview() {
    if (!token) return;
    const response = await request('/import-reading/cancel', { method: 'POST', body: JSON.stringify({ token }) });
    if (!response.ok) throw new Error('暂时未能取消文件预览，请重试。');
    token = null; preview = null; $('reading-import-preview').hidden = true;
  }
  function close() {
    dialog.close();
    const focus = previousFocus && previousFocus !== document.body && previousFocus.isConnected
      && previousFocus.getClientRects().length && !previousFocus.matches(':disabled') ? previousFocus : trigger;
    focus.focus({ preventScroll: true });
  }
  function open() {
    if (dialog.open || pending) return false;
    if (isBusy()) { notify('请等待当前操作完成后再导入。', true); return false; }
    if (document.querySelector('dialog[open]')) { notify('请先关闭当前弹窗，再导入笔记。', true); return false; }
    previousFocus = document.activeElement;
    preview = null; token = null; uncertain = false;
    $('reading-import-preview').hidden = true; status(); controls();
    dialog.showModal(); choose.focus();
    return true;
  }
  async function selectFile() {
    if (!available() || uncertain) return;
    pending = 'preview'; controls(); status('请选择新版知页导出的 HTML 文件。');
    try {
      await releasePreview();
      const response = await request('/import-reading/preview', { method: 'POST', timeoutMs: null });
      const result = await response.json();
      if (!response.ok) throw new Error(typeof result?.message === 'string' ? result.message : '文件无法导入，请检查是否为新版知页导出的 HTML。');
      if (result?.cancelled === true) { status('已取消选择，尚未导入任何内容。'); return; }
      if (!result || typeof result.token !== 'string' || !result.token) throw new Error('未能读取导入预览，请重新选择文件。');
      preview = result; token = result.token;
      $('reading-import-file').textContent = result.fileName;
      $('reading-import-title').textContent = result.title;
      $('reading-import-notes').textContent = `${result.noteCount} 篇笔记`;
      $('reading-import-folders').textContent = `${result.folderCount} 个文件夹`;
      $('reading-import-relations').textContent = `${result.relationCount} 条关联`;
      $('reading-import-covers').textContent = `${result.coverCount} 张封面`;
      bodyImages.textContent = `${result.bodyImageCount || 0} 张正文图片`;
      $('reading-import-preview').hidden = false;
      status('预览已就绪，确认后才会追加到知识库。');
    } catch (error) { status(error.message || '读取文件失败，请重新选择。', true); }
    finally { pending = ''; controls(); }
    if (preview) confirm.focus({ preventScroll: true });
  }
  async function cancel() {
    if (pending) return;
    pending = 'cancel'; controls();
    let released = false;
    try { await releasePreview(); released = true; }
    catch (error) { status(error.message || '暂时未能取消文件预览，请重试。', true); }
    finally { pending = ''; controls(); }
    if (released) close();
  }
  async function commit() {
    if (!available() || !preview || uncertain) return;
    const noteCount = preview.noteCount;
    pending = 'commit'; controls(); status('正在追加到新文件夹，请稍候…');
    let imported = false, refreshed = false, result = null;
    try {
      let response;
      try { response = await request('/import-reading/commit', { method: 'POST', body: JSON.stringify({ token }), timeoutMs: null }); }
      catch {
        uncertain = true;
        status('暂时无法确认导入结果，请先重新读取知识库核对。本次确认已停用，避免重复导入。', true);
        return;
      }
      imported = response.status === 201;
      if (imported) { token = null; preview = null; }
      result = await response.json().catch(() => null);
      if (!imported) { status(typeof result?.message === 'string' ? result.message : '导入未完成，请检查后重试。', true); return; }
      status('笔记已导入，正在更新列表…');
      if (result) {
        try { refreshed = await onImported(result) !== false; }
        catch { /* A refresh failure must never turn a completed import into a retryable write. */ }
      }
    } finally { pending = ''; controls(); }
    if (imported) {
      close();
      notify(refreshed ? `已导入 ${result.noteCount} 篇笔记，保存在新文件夹中。`
        : `已导入 ${noteCount} 篇笔记，但列表暂未更新。请重新读取，无需再次导入。`, !refreshed);
    }
  }
  trigger.addEventListener('click', open);
  choose.addEventListener('click', selectFile);
  confirm.addEventListener('click', commit);
  $('cancel-reading-import').addEventListener('click', cancel);
  $('close-reading-import').addEventListener('click', cancel);
  dialog.addEventListener('cancel', event => { event.preventDefault(); cancel(); });
  return { open, hasPendingImport: () => Boolean(pending) };
}
