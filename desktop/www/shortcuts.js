// The same table drives key matching, button hints and the F1 reference.
const groups = {
  '查找与阅读': [
    ['quick', 'Ctrl+P', '全库快速查找', 'quick-open'],
    ['globalFind', 'Ctrl+Shift+F', '搜索全库（可带入选中文字）'],
    ['find', 'Ctrl+F', '查找当前正文、列表或关系图'],
    ['next', 'F3', '下一处命中'],
    ['previous', 'Shift+F3', '上一处命中'],
    ['back', 'Alt+←', '返回来源笔记', 'back-note-link'],
    ['favorite', 'Ctrl+D', '收藏或取消收藏', 'favorite-note']
  ],
  '笔记与文件夹': [
    ['newNote', 'Ctrl+N', '新建笔记', 'new-note'],
    ['newFolder', 'Ctrl+Shift+N', '新建文件夹', 'new-folder'],
    ['edit', 'Ctrl+E', '编辑笔记', 'edit-note'],
    ['rename', 'F2', '编辑标题（自动保存）或文件夹名称'],
    ['delete', 'Delete', '移入回收站（仅笔记行）'],
    ['restore', 'Ctrl+Z', '撤销移入回收站（提示期间）']
  ],
  '写作': [
    ['save', 'Ctrl+S', '保存并继续写', 'save-note'],
    ['finish', 'Ctrl+Enter', '保存并返回', 'finish-edit'],
    ['link', 'Ctrl+K', '在正文中插入笔记链接', 'insert-note-link'],
    [null, 'Ctrl+Z', '撤销文字编辑'],
    [null, 'Ctrl+Y / Ctrl+Shift+Z', '重做正文编辑'],
    [null, 'Esc', '收起浮层或退出编辑']
  ],
  '界面与导航': [
    ['appearance', 'Ctrl+,', '界面与阅读', 'appearance-button'],
    ['files', 'Ctrl+1', '笔记', 'files-tab'],
    ['graph', 'Ctrl+2', '关系', 'graph-tab'],
    ['review', 'Ctrl+3', '复习（入口显示时）', 'review-tab'],
    ['forwardPane', 'F6', '下一个分栏'],
    ['backwardPane', 'Shift+F6', '上一个分栏'],
    ['help', 'F1', '查看键盘快捷键', 'shortcut-help']
  ]
};
const commands = new Map(Object.values(groups).flat().filter(([id]) => id).map(([id, keys]) => [keys, id]));

export function matchShortcut(event) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.metaKey) return;
  const key = event.key === 'ArrowLeft' ? '←' : event.key.length === 1 ? event.key.toUpperCase() : event.key;
  return commands.get((event.ctrlKey ? 'Ctrl+' : '') + (event.altKey ? 'Alt+' : '') + (event.shiftKey ? 'Shift+' : '') + key);
}

export function createShortcutHelp() {
  const dialog = document.getElementById('shortcuts-dialog');
  const grid = dialog.querySelector('.shortcut-groups');
  for (const [section, rows] of Object.entries(groups)) {
    const group = document.createElement('section');
    const heading = document.createElement('h3');
    heading.textContent = section;
    group.append(heading);
    for (const [, keys, label, target] of rows) {
      const row = document.createElement('div');
      const key = document.createElement('kbd');
      key.textContent = keys;
      row.append(label, key);
      group.append(row);
      if (target) {
        const button = document.getElementById(target);
        button.setAttribute('aria-keyshortcuts', keys.replace('Ctrl', 'Control').replace('←', 'ArrowLeft'));
        if (!button.title.includes(keys)) button.title = (button.title || label) + '（' + keys + '）';
      }
    }
    grid.append(group);
  }
  const open = () => {
    if (dialog.open || document.querySelector('dialog[open]:not(#editor-dialog)')) return;
    dialog.showModal();
    grid.scrollTop = 0;
    if (grid.scrollHeight > grid.clientHeight) grid.focus({ preventScroll: true });
  };
  document.getElementById('shortcut-help').addEventListener('click', open);
  document.getElementById('close-shortcuts').addEventListener('click', () => dialog.close());
  return open;
}

// Only plain navigation keys on a list row move focus. Enter keeps native button activation.
export function moveRowFocus(event) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
  const selector = '.note-button, .tree-note-button, .folder-open';
  const row = event.target.closest(selector);
  if (!row) return;
  const rows = [...event.currentTarget.querySelectorAll(selector)].filter(item =>
    !item.disabled && !item.closest('[inert]') && item.getClientRects().length);
  const index = rows.indexOf(row);
  if (index < 0) return;
  event.preventDefault();
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1
    : Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowUp' ? -1 : 1)));
  rows[next].focus({ preventScroll: true });
  rows[next].scrollIntoView({ block: 'nearest' });
}
