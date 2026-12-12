import { renderFormula, validFormula } from './rich-body.js';

export function registerFormula(Quill) {
  const Embed = Quill.import('blots/embed');
  class Formula extends Embed {
    static blotName = 'formula';
    static className = 'ql-formula';
    static tagName = 'SPAN';
    static create(value) {
      const node = super.create();
      node.dataset.value = value;
      node.title = '双击编辑公式 · ' + value;
      renderFormula(node, value);
      return node;
    }
    static value(node) { return node.dataset.value; }
    html() {
      // Preserve the source on copy, never place unescaped TeX or rendered HTML on the clipboard.
      const span = document.createElement('span');
      span.className = 'ql-formula';
      span.dataset.value = this.domNode.dataset.value;
      span.textContent = '$' + span.dataset.value + '$';
      return span.outerHTML;
    }
  }
  Quill.register('formats/formula', Formula, true);
}

const markdownBlocks = new Map([
  ['#', ['header', 1]], ['##', ['header', 2]], ['###', ['header', 3]],
  ['>', ['blockquote', true]], ['-', ['list', 'bullet']], ['*', ['list', 'bullet']],
  ['1.', ['list', 'ordered']], ['~~~', ['code-block', true]], ['```', ['code-block', true]]
]);

export function markdownShortcut(prefix) {
  if (markdownBlocks.has(prefix)) return { block: markdownBlocks.get(prefix) };
  const match = /(?:^|[^\\*`$])(\*\*([^*\n]+)\*\*|`([^`\n]+)`|\$([^$\n]+)\$)$/.exec(prefix);
  if (!match) return null;
  const content = match[2] || match[3] || match[4];
  if (!content.trim() || match[4] && !validFormula(content)) return null;
  return { format: match[2] ? 'bold' : match[3] ? 'code' : 'formula', content, length: match[1].length };
}

// Quill's HTML converter applies row and code styles to entire text runs.
// Persist them only on line endings, as in the editor's document Delta.
export function clipboardOps(ops) {
  const result = [];
  for (const op of ops) {
    const { table, 'code-block': code, ...attributes } = op.attributes || {};
    if (!table && !code) { result.push(op); continue; }
    if (typeof op.insert !== 'string') { result.push({ insert: op.insert, attributes }); continue; }
    const parts = op.insert.split('\n');
    for (let i = 0; i < parts.length; i++) {
      if (parts[i]) result.push({ insert: parts[i], attributes: table ? attributes : {} });
      if (i + 1 < parts.length) {
        const row = Number.isInteger(table) ? 'row-' + table : table;
        result.push({ insert: '\n', attributes: table ? { table: row } : { 'code-block': true } });
      }
    }
  }
  return result;
}

export function createEditorBlocks({ quill, toolbar, moreFormats, button, canEdit, captureSelection, restoreSelection, onMessage }) {
  const Quill = window.Quill, Delta = Quill.import('delta');
  const table = quill.getModule('table');
  const warn = text => onMessage(text, true);
  function change(range, delta, length) {
    quill.history.cutoff();
    quill.updateContents(new Delta().retain(range.index).delete(range.length).concat(delta), 'user');
    quill.history.cutoff();
    restoreSelection({ index: range.index + length, length: 0 });
  }

  function editFormula(range) {
    const selected = quill.getContents(range.index, range.length).ops;
    const current = selected.length === 1 && selected[0].insert.formula;
    if (quill.getFormat(range)['code-block'] || (!current && selected.some(op => typeof op.insert !== 'string' || op.insert.includes('\n') || op.attributes?.noteLink))) {
      warn('请在代码块外选择一行普通文字，或将光标移至要插入公式的位置。'); return;
    }
    const dialog = document.createElement('dialog');
    dialog.className = 'small-dialog formula-dialog';
    dialog.setAttribute('aria-labelledby', 'formula-heading');
    dialog.innerHTML = '<form><div class="dialog-heading"><h2 id="formula-heading"></h2></div>' +
      '<label>LaTeX 公式<input required maxlength="2048" autocomplete="off" spellcheck="false" placeholder="例如 \\frac{a}{b} + x^2"></label>' +
      '<div class="formula-preview" aria-label="公式预览"></div><p class="form-message" role="status"></p>' +
      '<div class="dialog-actions"><button type="button" class="quiet-button">取消</button><button type="submit" class="primary-button">确定</button></div></form>';
    document.body.append(dialog);
    dialog.querySelector('h2').textContent = current ? '编辑公式' : '插入公式';
    const input = dialog.querySelector('input'), preview = dialog.querySelector('.formula-preview');
    const confirm = dialog.querySelector('button[type="submit"]');
    input.value = current || quill.getText(range.index, range.length);
    function update() {
      const value = input.value.trim();
      preview.replaceChildren();
      confirm.disabled = !validFormula(value) || !renderFormula(preview, value);
      dialog.querySelector('.form-message').textContent = !value || !confirm.disabled ? '' : '请检查公式语法，使用单行 LaTeX，无需加 $。';
    }
    input.addEventListener('input', update);
    dialog.querySelector('button').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.querySelector('form').addEventListener('submit', event => {
      event.preventDefault();
      if (confirm.disabled || !canEdit()) return;
      dialog.close();
      change(range, new Delta().insert({ formula: input.value.trim() }), 1);
    });
    update(); dialog.showModal(); input.select();
  }
  button(moreFormats, '插入或编辑 LaTeX 公式', '公式', () => editFormula(captureSelection()));
  quill.root.addEventListener('dblclick', event => {
    const formula = event.target.closest('.ql-formula');
    if (!formula || !canEdit()) return;
    event.preventDefault();
    editFormula({ index: quill.getIndex(Quill.find(formula)), length: 1 });
  });

  button(moreFormats, '代码块（保留换行和缩进）', '代码块', () => {
    const range = captureSelection();
    const lines = quill.getLines(range.index, Math.max(1, range.length));
    if (lines.some(line => line.statics.blotName === 'table' || line.domNode.querySelector('a,img,.ql-formula'))) {
      warn('表格、链接、图片或公式所在行无法切换为代码块。'); return;
    }
    restoreSelection(range);
    quill.history.cutoff();
    quill.formatLine(range.index, range.length, 'code-block', !quill.getFormat(range)['code-block'], 'user');
    quill.history.cutoff();
  }, 'code-block');

  button(moreFormats, '在当前段落前插入 3 行 3 列的表格', '表格', () => {
    const range = captureSelection();
    if (quill.getFormat(range.index).table) { warn('请在表格外插入新表格。'); return; }
    const [, offset] = quill.getLine(range.index);
    const start = range.index - offset;
    restoreSelection({ index: start, length: 0 });
    quill.history.cutoff(); table.insertTable(3, 3); quill.history.cutoff();
    restoreSelection({ index: start, length: 0 });
    sync();
  });
  const bar = document.createElement('div');
  bar.className = 'rich-toolbar-row rich-table-tools'; bar.hidden = true;
  toolbar.append(bar);
  for (const [label, method] of [['下方加行', 'insertRowBelow'], ['右侧加列', 'insertColumnRight'], ['删行', 'deleteRow'], ['删列', 'deleteColumn'], ['删除表格', 'deleteTable']]) {
    button(bar, label, label, () => {
      restoreSelection();
      const [grid, row] = table.getTable();
      if (!grid) return;
      if (method === 'insertRowBelow' && grid.domNode.rows.length >= 512 || method === 'insertColumnRight' && row.domNode.cells.length >= 64) {
        warn('单张表格最多支持 512 行、64 列。'); return;
      }
      quill.history.cutoff(); table[method](); quill.history.cutoff();
      restoreSelection(captureSelection()); sync();
    });
  }
  function sync(formats = quill.getFormat(captureSelection().index)) { bar.hidden = !formats.table; }

  const help = document.createElement('small');
  help.className = 'rich-markdown-help';
  help.textContent = '输入后按空格　# 标题　> 引用　- 列表　``` 代码块　**粗体**　`代码`　$公式$';
  moreFormats.append(help);
  quill.root.addEventListener('keydown', event => {
    if (!canEdit() || event.isComposing || event.key !== ' ' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const range = captureSelection();
    if (range.length) return;
    const [line, offset] = quill.getLine(range.index);
    if (!offset || line.statics.blotName === 'code-block') return;
    const size = Math.min(offset, 2052);
    const prefix = quill.getContents(range.index - size, size).ops.map(op => typeof op.insert === 'string' ? op.insert : '\uFFFC').join('');
    const shortcut = markdownShortcut(prefix);
    if (!shortcut) return;
    const stop = () => { event.preventDefault(); event.stopImmediatePropagation(); };
    if (shortcut.block) {
      if (line.statics.blotName !== 'block' || line.length() !== offset + 1) return;
      stop();
      const [name, value] = shortcut.block;
      change({ index: range.index - offset, length: offset }, new Delta().retain(1, { [name]: value }), 0);
    } else {
      const { format, content, length } = shortcut;
      const index = range.index - length;
      if (quill.getContents(index, length).ops.some(op => typeof op.insert !== 'string' || op.attributes?.noteLink || op.attributes?.code)) return;
      const formula = format === 'formula';
      if (formula && !renderFormula(document.createElement('span'), content)) return;
      stop();
      const delta = formula ? new Delta().insert({ formula: content }) : new Delta().insert(content, { [format]: true });
      delta.insert(' ');
      change({ index, length }, delta, delta.length());
    }
  }, true);
  return { sync };
}
