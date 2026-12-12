import { request } from './bridge.js';
import { createRecoveryList } from './editor-drafts.js';

export function createTrash(actions) {
  const ui = createRecoveryList('trash', '回收站', 'open-trash', 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7');
  let rows = [], version = 0;

  async function send(path, method) {
    const response = await request(path, { method });
    const result = response.status === 204 ? null : await response.json();
    if (!response.ok) throw new Error(result?.message || '回收站操作未完成，请稍后重试。');
    return result;
  }
  async function refresh() {
    const current = ++version;
    try {
      const items = await send('/trash', 'GET');
      if (current !== version) return;
      rows = items;
      ui.count(rows.length);
      if (ui.dialog.open) render();
    } catch (error) {
      if (current !== version) return;
      ui.count('!');
      if (ui.dialog.open) ui.error.textContent = error.message;
    }
  }
  function render() {
    ui.show(rows.length ? '恢复时会一并找回复习记录、封面、画布位置和仍然有效的关联。' : '回收站是空的。');
    for (const row of rows) {
      const detail = ['#' + row.id, new Date(row.deletedAt).toLocaleString('zh-CN') + ' 删除', `${row.reviewCount} 条复习记录`];
      if (row.folderMissing) detail.push('原文件夹已移除，将恢复到未归类');
      ui.item(row.question, detail.join(' · '), '', [
        { text: '恢复', run: () => restore(row.id) },
        { text: '永久删除', danger: true, run: () => remove(row) }
      ]);
    }
  }
  async function restore(id) {
    if (actions.isBusy()) return false;
    actions.setBusy(true);
    try {
      const restored = await send(`/trash/${id}/restore`, 'POST');
      ui.dialog.close();
      const refreshed = await actions.onRestore(restored.id);
      actions.notify(refreshed ? `已恢复「${restored.question}」。` : '笔记已恢复，请重新读取列表。', !refreshed);
      return true;
    } catch (error) {
      if (ui.dialog.open) ui.error.textContent = error.message;
      else actions.notify(error.message, true);
      return false;
    } finally { actions.setBusy(false); }
  }
  async function remove(row) {
    if (actions.isBusy() || !window.confirm(`永久删除「${row.question}」（#${row.id}）及其 ${row.reviewCount} 条复习记录？\n\n删除后无法从回收站找回。`)) return;
    actions.setBusy(true);
    try {
      await send(`/trash/${row.id}`, 'DELETE');
      await refresh();
    } catch (error) {
      if (ui.dialog.open) ui.error.textContent = error.message;
      else actions.notify(error.message, true);
    } finally { actions.setBusy(false); }
  }
  ui.button.addEventListener('click', () => {
    if (actions.isBusy()) return;
    ui.show('正在读取回收站…');
    void refresh();
  });
  return { refresh, restore };
}
