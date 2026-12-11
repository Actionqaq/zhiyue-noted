import { request } from './bridge.js';

export function createReadingExport({ getCards, getFolders, getCurrentNoteId, getCurrentFolder, isBusy, notify }) {
  const trigger = document.createElement('button');
  trigger.id = 'export-reading-button'; trigger.type = 'button';
  trigger.className = 'secondary-button reading-export-trigger'; trigger.textContent = '导出阅读版';
  trigger.title = '导出阅读版'; trigger.setAttribute('aria-haspopup', 'dialog');
  document.getElementById('settings-button').before(trigger);

  const dialog = document.createElement('dialog');
  dialog.id = 'reading-export-dialog'; dialog.className = 'small-dialog reading-export-dialog';
  dialog.setAttribute('aria-labelledby', 'reading-export-heading');
  dialog.innerHTML = '<div class="reading-export-layout"><div class="dialog-heading"><h2 id="reading-export-heading">导出阅读版</h2><button id="close-reading-export" class="icon-button" type="button" aria-label="关闭导出窗口">×</button></div><div class="reading-export-content"><p class="reading-export-description">生成 HTML 文件，别人可直接用浏览器打开，无需安装知页。</p><label class="setting-field" for="reading-export-scope">导出范围<select id="reading-export-scope" aria-describedby="reading-export-count"><option value="note">当前笔记</option><option value="folder">当前文件夹（含子文件夹）</option><option value="all">整个知识库</option></select></label><p id="reading-export-count" class="reading-export-count" role="status"></p><p class="reading-export-hint">仅导出已保存内容；搜索和筛选不会限制导出范围。</p><p id="reading-export-message" class="reading-export-message" role="status" hidden></p></div><div class="dialog-actions"><button id="cancel-reading-export" class="quiet-button" type="button">取消</button><button id="confirm-reading-export" class="primary-button" type="button">选择位置并导出</button></div></div>';
  document.body.append(dialog);
  const $ = id => dialog.querySelector(`#${id}`);
  const scope = $('reading-export-scope'), confirm = $('confirm-reading-export');
  const settings = document.getElementById('settings-dialog');
  const settingsExport = document.getElementById('settings-export-reading');
  const settingsBackup = document.getElementById('settings-backup');
  const settingsStatus = document.getElementById('settings-action-status');
  let saving = false, noteId = null, folderId = 'all', previousFocus = null;
  let backingUp = false, returnToSettings = false;

  function selection() {
    const cards = getCards();
    if (scope.value === 'note') {
      const card = cards.find(item => item.id === noteId);
      return { body: { scope: 'note', noteId }, count: card ? 1 : 0, label: card?.question || '当前笔记' };
    }
    if (scope.value === 'folder') {
      const folders = getFolders();
      const descendants = new Set([folderId]);
      if (typeof folderId === 'number') {
        const children = new Map();
        for (const folder of folders) {
          if (!children.has(folder.parentId)) children.set(folder.parentId, []);
          children.get(folder.parentId).push(folder.id);
        }
        for (const id of descendants) {
          for (const child of children.get(id) || []) descendants.add(child);
        }
      }
      return { body: { scope: 'folder', folderId },
        count: cards.filter(card => descendants.has(card.chapterId ?? null)).length,
        label: folderId === null ? '未归类' : folders.find(folder => folder.id === folderId)?.name || '当前文件夹' };
    }
    return { body: { scope: 'all' }, count: cards.length, label: '整个知识库' };
  }
  function status(text = '', failed = false) {
    const message = $('reading-export-message');
    message.textContent = text; message.hidden = !text; message.classList.toggle('error', failed);
    message.setAttribute('role', failed ? 'alert' : 'status');
  }
  function preview() {
    const selected = selection();
    const count = document.createElement('span');
    count.textContent = `${selected.count} 篇笔记${selected.count ? '' : '，此范围暂无可导出的内容'}`;
    const name = document.createElement('span'); name.className = 'reading-export-scope-name';
    name.textContent = selected.label; name.title = selected.label;
    $('reading-export-count').replaceChildren(count, name);
    confirm.disabled = saving || selected.count === 0;
    return selected;
  }
  function setSaving(value) {
    saving = value;
    dialog.setAttribute('aria-busy', String(value));
    for (const control of [scope, $('close-reading-export'), $('cancel-reading-export')]) control.disabled = value;
    trigger.disabled = value || isBusy();
    confirm.textContent = value ? '正在导出…' : '选择位置并导出';
    preview();
  }
  function settingsMessage(text, failed = false) {
    settingsStatus.textContent = text;
    settingsStatus.classList.toggle('error', failed);
    if (!settings.open) notify(text, failed);
  }
  function open(fromSettings = false) {
    if (dialog.open || saving || backingUp) return false;
    if (isBusy()) {
      (fromSettings ? settingsMessage : notify)('请等待当前操作完成后再导出。', true);
      return false;
    }
    const currentDialog = document.querySelector('dialog[open]');
    if (currentDialog && !(fromSettings && currentDialog === settings)) {
      notify('请先关闭当前弹窗，再导出已保存的笔记。', true);
      return false;
    }
    returnToSettings = fromSettings && settings.open;
    previousFocus = returnToSettings ? settingsExport : document.activeElement;
    if (returnToSettings) { settingsStatus.textContent = ''; settings.close(); }
    noteId = getCurrentNoteId(); folderId = getCurrentFolder();
    const hasNote = getCards().some(card => card.id === noteId);
    scope.querySelector('[value="note"]').disabled = !hasNote;
    scope.querySelector('[value="folder"]').disabled = folderId === 'all';
    scope.value = hasNote ? 'note' : folderId !== 'all' ? 'folder' : 'all';
    status(); setSaving(false); dialog.showModal(); scope.focus();
    return true;
  }
  function close() {
    if (saving) return;
    dialog.close();
    if (returnToSettings) { returnToSettings = false; settings.showModal(); }
    const focus = previousFocus && previousFocus !== document.body && previousFocus.isConnected
      && previousFocus.getClientRects().length && !previousFocus.matches(':disabled') ? previousFocus : trigger;
    focus.focus({ preventScroll: true });
  }
  async function exportReading() {
    if (saving) return;
    if (isBusy()) { status('请等待当前操作完成后再导出。', true); return; }
    if (document.querySelector('dialog[open]:not(#reading-export-dialog)')) { status('请先关闭其它弹窗，再继续导出。', true); return; }
    const selected = preview();
    if (!selected.count) return;
    setSaving(true); status('请选择保存位置，完成后会生成阅读版。');
    let exported = null;
    try {
      const response = await request('/export-reading', { method: 'POST', body: JSON.stringify(selected.body), timeoutMs: null });
      const result = await response.json();
      if (!response.ok) throw new Error(typeof result?.message === 'string' ? result.message : '导出失败，请重试。');
      if (result?.cancelled === true) status('已取消保存，可修改范围后重新导出。');
      else if (result?.cancelled === false) exported = result;
      else throw new Error('暂时无法确认导出结果，请重试。');
    } catch (error) { status(error.message || '导出失败，请重试。', true); }
    finally { setSaving(false); }
    if (exported) {
      close();
      (settings.open ? settingsMessage : notify)(`已导出 ${exported.noteCount} 篇笔记：${exported.fileName}`);
    }
  }
  async function backup() {
    if (backingUp) return;
    backingUp = true;
    settingsBackup.disabled = true;
    settingsExport.disabled = true;
    settingsMessage('请选择备份文件夹的保存位置。');
    try {
      const response = await request('/backup', { method: 'POST', timeoutMs: null });
      const result = await response.json();
      if (!response.ok) throw new Error(result?.message || '备份失败，请重试。');
      if (result?.cancelled === true) settingsMessage('已取消备份。');
      else if (result?.cancelled === false && result.directory) settingsMessage(`整库备份已保存到 ${result.directory}`);
      else throw new Error('暂时无法确认备份结果，请检查保存位置。');
    } catch (error) { settingsMessage(error.message || '备份失败，请重试。', true); }
    finally {
      backingUp = false;
      settingsBackup.disabled = false;
      settingsExport.disabled = false;
      if (settings.open && [settings, document.body].includes(document.activeElement)) settingsBackup.focus();
    }
  }
  settingsBackup.addEventListener('click', backup);
  settingsExport.addEventListener('click', () => open(true));
  trigger.addEventListener('click', () => open());
  scope.addEventListener('change', () => { status(); preview(); });
  $('close-reading-export').addEventListener('click', close);
  $('cancel-reading-export').addEventListener('click', close);
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  confirm.addEventListener('click', exportReading);
  return { open, hasPendingExport: () => saving };
}
