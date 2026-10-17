import { createNoteLink } from './note-links.js';
import { matchesSearch } from './search-utils.js';

export function createEditorNoteLinks({ getCards, getEditorId, folderPath }) {
  const body = document.getElementById('body-input');
  const editor = document.getElementById('editor-dialog');
  const fields = document.getElementById('editor-fields');
  const trigger = document.createElement('button');
  trigger.id = 'insert-note-link'; trigger.type = 'button';
  trigger.className = 'secondary-button editor-note-link-trigger'; trigger.textContent = '添加笔记链接';
  const toolbar = document.createElement('div'); toolbar.className = 'editor-body-tools';
  const hint = document.createElement('span'); hint.textContent = '选中文字，链接到另一篇笔记';
  toolbar.append(trigger, hint); body.before(toolbar);

  const dialog = document.createElement('dialog');
  dialog.id = 'note-link-dialog'; dialog.className = 'small-dialog note-link-dialog';
  dialog.setAttribute('aria-labelledby', 'note-link-heading');
  dialog.innerHTML = '<div class="note-link-form"><div class="dialog-heading"><h2 id="note-link-heading">选择要链接的笔记</h2><button id="close-note-link" class="icon-button" type="button" aria-label="取消插入笔记链接">×</button></div><div class="note-link-content"><label class="sr-only" for="note-link-search">搜索目标笔记</label><input id="note-link-search" type="search" placeholder="搜索笔记标题或文件夹…" autocomplete="off" aria-describedby="note-link-context note-link-results"><p id="note-link-context" class="note-link-hint"></p><ul id="note-link-candidates" class="note-link-candidates" aria-label="选择笔记并插入链接"></ul><p id="note-link-results" class="note-link-hint" role="status"></p><details id="note-link-options" class="note-link-options"><summary>修改显示文字（可选）</summary><label class="setting-field" for="note-link-label">显示文字<input id="note-link-label" type="text" autocomplete="off" aria-describedby="note-link-label-hint"></label><p id="note-link-label-hint" class="note-link-hint">填写单行文字，再选择目标笔记插入。</p></details><p id="note-link-error" class="form-message" role="alert" hidden></p></div><div class="dialog-actions"><button id="cancel-note-link" class="quiet-button" type="button">取消</button></div></div>';
  document.body.append(dialog);
  const $ = id => dialog.querySelector(`#${id}`);
  const label = $('note-link-label'), search = $('note-link-search'), options = $('note-link-options');
  let captured = null, labelEdited = false, composing = false;
  const multiline = value => /[\r\n\u2028\u2029]/u.test(value);

  function error(text) { $('note-link-error').textContent = text; $('note-link-error').hidden = !text; }
  function renderCandidates() {
    const cards = getCards().filter(card => card.id !== getEditorId());
    const matches = cards.filter(card => matchesSearch({ title: card.question, body: folderPath(card.chapterId) }, search.value));
    const list = $('note-link-candidates'); list.replaceChildren();
    for (const card of matches.slice(0, 6)) {
      const item = document.createElement('li');
      const button = document.createElement('button'); button.type = 'button'; button.className = 'note-link-candidate';
      button.dataset.noteId = String(card.id);
      const title = document.createElement('span'); title.textContent = card.question;
      const location = document.createElement('small'); location.textContent = folderPath(card.chapterId);
      button.append(title, location); button.addEventListener('click', () => insert(card)); item.append(button); list.append(item);
    }
    $('note-link-results').textContent = !cards.length ? '还没有其他笔记可链接，先创建另一篇笔记。'
      : !matches.length ? '没有匹配的笔记，试试标题或文件夹名称。'
        : matches.length > 6 ? `匹配 ${matches.length} 篇，显示前 6 篇；可继续输入缩小范围。` : `找到 ${matches.length} 篇笔记，点击即可插入。`;
  }
  function open() {
    if (!editor.open || trigger.matches(':disabled') || dialog.open) return;
    const start = body.selectionStart, end = body.selectionEnd;
    captured = { start, end, direction: body.selectionDirection, value: body.value, selected: body.value.slice(start, end), scroll: body.scrollTop, fieldsScroll: fields.scrollTop };
    labelEdited = false; composing = false; search.value = '';
    label.value = multiline(captured.selected) ? '' : captured.selected;
    options.open = Boolean(captured.selected) && (!captured.selected.trim() || multiline(captured.selected));
    $('note-link-context').textContent = options.open
      ? '选区不是有效的单行文字，请先自定义显示文字；插入后会替换整个选区。'
      : captured.selected ? '点击一篇笔记，将选中文字链接到它。' : '点击一篇笔记，用它的标题插入链接。';
    error(''); renderCandidates();
    dialog.showModal(); search.focus();
  }
  function close(selection = captured) {
    const previous = captured;
    captured = null; composing = false; dialog.close();
    if (!previous || !editor.open || fields.disabled) return;
    body.focus({ preventScroll: true });
    body.setSelectionRange(selection.start, selection.end, selection.direction);
    body.scrollTop = previous.scroll; fields.scrollTop = previous.fieldsScroll;
  }
  function insert(card) {
    if (!captured || trigger.matches(':disabled') || composing) return;
    if (card.id === getEditorId()) return;
    const text = labelEdited ? label.value : captured.selected || card.question;
    if (!text.trim() || multiline(text)) {
      options.open = true; error('请填写单行显示文字，再选择目标笔记。'); label.focus(); return;
    }
    if (body.value !== captured.value) { error('正文已发生变化，请取消后重新选择要链接的文字。'); return; }
    try {
      body.setRangeText(createNoteLink(text, card.id), captured.start, captured.end, 'end');
      // The editor's existing input listeners update draft storage and the size indicator.
      body.dispatchEvent(new Event('input', { bubbles: true }));
      close({ start: body.selectionStart, end: body.selectionEnd, direction: body.selectionDirection });
    } catch { error('暂时无法插入链接，请检查显示文字和目标笔记后重试。'); }
  }
  trigger.addEventListener('click', open);
  $('close-note-link').addEventListener('click', () => close());
  $('cancel-note-link').addEventListener('click', () => close());
  dialog.addEventListener('compositionstart', () => { composing = true; });
  dialog.addEventListener('compositionend', () => { composing = false; });
  dialog.addEventListener('cancel', event => { event.preventDefault(); if (!composing) close(); });
  dialog.addEventListener('keydown', event => {
    if (event.isComposing || composing || event.keyCode === 229) {
      if (event.key === 'Escape' || event.target.closest('.note-link-candidate')) event.preventDefault();
      event.stopPropagation(); return;
    }
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation(); close();
    } else if ((event.key === 'Enter' || event.key === 'ArrowDown') && (event.target === search || event.target === label)) {
      event.preventDefault(); $('note-link-candidates').querySelector('button')?.focus();
    }
  });
  search.addEventListener('input', () => { error(''); renderCandidates(); });
  label.addEventListener('input', () => { labelEdited = true; error(''); });
  return { open };
}
