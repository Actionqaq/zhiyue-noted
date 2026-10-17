import { request } from './bridge.js';
import { BODY_IMAGE_ID, BODY_IMAGE_ORIGIN, legacyToDelta, normalizeRichBody, richBodyToAnswer } from './rich-body.js';

const allowedWidths = ['50%', '75%', '100%'];
const inlineFormats = ['bold', 'italic', 'underline', 'strike', 'code', 'color', 'background', 'size'];
const blockFormats = ['header', 'list', 'align', 'blockquote'];
let registered = false;

function registerFormats(Quill) {
  if (registered) return;
  const Inline = Quill.import('blots/inline');
  class NoteLink extends Inline {
    static blotName = 'noteLink';
    static tagName = 'A';
    static className = 'note-inline-link';
    static create(value) {
      const node = super.create();
      const id = Number(value);
      if (Number.isSafeInteger(id) && id > 0) { node.dataset.noteId = String(id); node.href = '#'; }
      return node;
    }
    static formats(node) {
      const id = Number(node.dataset.noteId);
      return Number.isSafeInteger(id) && id > 0 ? id : undefined;
    }
    format(name, value) {
      if (name === 'noteLink' && value) {
        const id = Number(value);
        if (Number.isSafeInteger(id) && id > 0) this.domNode.dataset.noteId = String(id);
      } else super.format(name, value);
    }
  }
  const Image = Quill.import('formats/image');
  class BodyImage extends Image {
    static create(value) {
      const valid = typeof value === 'string' && BODY_IMAGE_ID.test(value);
      const node = super.create(valid ? BODY_IMAGE_ORIGIN + value : 'about:blank');
      if (valid) node.dataset.bodyImage = value;
      node.alt = '笔记图片'; node.draggable = false;
      return node;
    }
    static value(node) { return node.dataset.bodyImage || ''; }
    static formats(node) { return allowedWidths.includes(node.style.width) ? { width: node.style.width } : {}; }
    format(name, value) {
      if (name === 'width') this.domNode.style.width = allowedWidths.includes(value) ? value : '';
      else if (!['height', 'alt'].includes(name)) super.format(name, value);
    }
  }
  const Size = Quill.import('attributors/style/size');
  Size.whitelist = ['14px', '16px', '20px', '24px', '32px'];
  const Header = Quill.import('formats/header');
  Header.tagName = ['H1', 'H2', 'H3'];
  Quill.register({ 'formats/noteLink': NoteLink, 'formats/image': BodyImage, 'formats/size': Size, 'formats/header': Header }, true);
  registered = true;
}

export function createRichEditor({ host, onChange = () => {}, onMessage = () => {}, isBusy = () => false }) {
  const Quill = window.Quill;
  if (!Quill) throw new Error('正文编辑器未能加载，请重新打开程序。');
  registerFormats(Quill);
  const Delta = Quill.import('delta');
  let enabled = true, uploading = false, session = 0, changed = false, initializing = false;
  let original = { answer: '', richBody: null }, lastRange = { index: 0, length: 0 }, selectedImage = null;
  let initialDocument = '';
  let pickerRange = null, pickerSession = 0;
  const toolbar = document.createElement('div'); toolbar.className = 'rich-toolbar';
  toolbar.setAttribute('role', 'group'); toolbar.setAttribute('aria-label', '正文格式');
  const firstRow = document.createElement('div'); firstRow.className = 'rich-toolbar-row';
  const secondRow = document.createElement('div'); secondRow.className = 'rich-toolbar-row';
  toolbar.append(firstRow, secondRow); host.before(toolbar); host.classList.add('rich-editor');
  const imageBar = document.createElement('div'); imageBar.className = 'rich-image-tools'; imageBar.hidden = true;
  imageBar.setAttribute('role', 'group'); imageBar.setAttribute('aria-label', '图片设置');
  const imageLabel = document.createElement('span'); imageLabel.textContent = '图片'; imageBar.append(imageLabel);
  toolbar.append(imageBar);
  const picker = document.createElement('input'); picker.type = 'file'; picker.accept = 'image/png,image/jpeg'; picker.multiple = true; picker.hidden = true;
  host.after(picker);
  const quill = new Quill(host, {
    theme: null,
    placeholder: '从这里开始写，也可以直接粘贴图片……',
    formats: [...inlineFormats, ...blockFormats, 'noteLink', 'image'],
    modules: { toolbar: false, history: { delay: 600, maxStack: 100, userOnly: true }, uploader: { mimetypes: ['image/png', 'image/jpeg'], handler(range, files) { uploadImages(files, range); } } }
  });
  quill.root.setAttribute('aria-label', '笔记正文');
  quill.root.setAttribute('aria-multiline', 'true'); quill.root.setAttribute('role', 'textbox');
  quill.root.setAttribute('spellcheck', 'false');
  const buttons = new Map();
  function canEdit() { return enabled && !uploading && !isBusy(); }
  function captureSelection() {
    const range = quill.getSelection() || lastRange;
    const index = Math.min(Math.max(0, range.index), quill.getLength() - 1);
    return { index, length: Math.min(Math.max(0, range.length), quill.getLength() - index - 1) };
  }
  function restoreSelection(range = lastRange) {
    if (!range) return;
    const index = Math.min(Math.max(0, range.index), quill.getLength() - 1);
    const length = Math.min(Math.max(0, range.length), quill.getLength() - index - 1);
    quill.focus({ preventScroll: true }); quill.setSelection(index, length, 'silent'); lastRange = { index, length };
  }
  function apply(name, value) {
    if (!canEdit()) return;
    restoreSelection(); quill.format(name, value, 'user'); syncToolbar();
  }
  function button(parent, label, text, action, name) {
    const control = document.createElement('button'); control.type = 'button'; control.className = 'rich-tool';
    control.title = label; control.setAttribute('aria-label', label); control.textContent = text;
    control.addEventListener('pointerdown', event => { if (event.button === 0) { lastRange = captureSelection(); event.preventDefault(); } });
    control.addEventListener('click', () => { if (canEdit()) action(); });
    if (name) { control.dataset.format = name; control.setAttribute('aria-pressed', 'false'); buttons.set(name, control); }
    parent.append(control); return control;
  }
  function select(parent, label, options, action) {
    const control = document.createElement('select'); control.className = 'rich-select'; control.setAttribute('aria-label', label); control.title = label;
    for (const [value, text] of options) control.add(new Option(text, value));
    control.addEventListener('pointerdown', () => { lastRange = captureSelection(); });
    control.addEventListener('change', () => { if (canEdit()) action(control.value); }); parent.append(control); return control;
  }
  const heading = select(firstRow, '段落样式', [['', '正文'], ['1', '标题一'], ['2', '标题二'], ['3', '标题三']], value => apply('header', value ? Number(value) : false));
  const size = select(firstRow, '字号', [['', '默认字号'], ['14px', '14'], ['16px', '16'], ['20px', '20'], ['24px', '24'], ['32px', '32']], value => apply('size', value || false));
  for (const [name, label, text] of [['bold', '加粗（Ctrl+B）', 'B'], ['italic', '斜体（Ctrl+I）', 'I'], ['underline', '下划线（Ctrl+U）', 'U'], ['strike', '删除线', 'S'], ['code', '行内代码', '</>']]) {
    button(firstRow, label, text, () => apply(name, !quill.getFormat(lastRange)[name]), name);
  }
  function colorPicker(name, label, text, initial) {
    const wrapper = document.createElement('label'); wrapper.className = 'rich-color'; wrapper.title = label;
    const caption = document.createElement('span'); caption.textContent = text;
    const input = document.createElement('input'); input.type = 'color'; input.value = initial; input.setAttribute('aria-label', label);
    input.addEventListener('pointerdown', () => { lastRange = captureSelection(); });
    input.addEventListener('input', () => apply(name, input.value)); wrapper.append(caption, input); firstRow.append(wrapper); return input;
  }
  const textColor = colorPicker('color', '文字颜色', '字', '#2d674a');
  const background = colorPicker('background', '文字底色', '底', '#f5df97');
  for (const [value, label, text] of [['bullet', '无序列表', '• 列表'], ['ordered', '有序列表', '1. 列表']]) button(secondRow, label, text, () => apply('list', quill.getFormat(lastRange).list === value ? false : value), `list-${value}`);
  const align = select(secondRow, '段落对齐', [['', '左对齐'], ['center', '居中'], ['right', '右对齐'], ['justify', '两端对齐']], value => apply('align', value || false));
  button(secondRow, '引用段落', '引用', () => apply('blockquote', !quill.getFormat(lastRange).blockquote), 'blockquote');
  button(secondRow, '清除文字格式（保留图片与笔记链接）', '清格式', () => {
    restoreSelection();
    quill.history.cutoff();
    for (const name of inlineFormats) quill.format(name, false, 'user');
    for (const name of blockFormats) quill.formatLine(lastRange.index, lastRange.length, name, false, 'user');
    quill.history.cutoff(); syncToolbar();
  });
  button(secondRow, '撤销（Ctrl+Z）', '↶', () => { quill.history.undo(); quill.focus(); }, 'undo');
  button(secondRow, '重做（Ctrl+Shift+Z）', '↷', () => { quill.history.redo(); quill.focus(); }, 'redo');
  const imageButton = button(secondRow, '插入图片，也可以在正文按 Ctrl+V 粘贴', '＋ 图片', () => { pickerRange = captureSelection(); pickerSession = session; picker.click(); });
  imageButton.classList.add('rich-insert-image');
  function imageIndex() {
    const blot = selectedImage?.isConnected ? Quill.find(selectedImage) : null;
    return blot ? quill.getIndex(blot) : null;
  }
  const imageSize = select(imageBar, '图片大小', allowedWidths.map(value => [value, value === '100%' ? '全宽' : value]), value => {
    const index = imageIndex(); if (index === null) return;
    quill.formatText(index, 1, 'width', value, 'user'); restoreSelection({ index, length: 1 }); syncToolbar();
  });
  for (const [value, label] of [['', '靠左'], ['center', '居中'], ['right', '靠右']]) button(imageBar, `图片${label}`, label, () => {
    const index = imageIndex(); if (index === null) return;
    quill.formatLine(index, 1, 'align', value || false, 'user'); restoreSelection({ index, length: 1 }); syncToolbar();
  });
  button(imageBar, '移除选中的图片', '移除图片', () => {
    const index = imageIndex(); if (index === null) return;
    quill.deleteText(index, 1, 'user'); selectedImage = null; restoreSelection({ index, length: 0 }); syncToolbar();
  });
  function syncToolbar() {
    const range = captureSelection(), formats = quill.getFormat(range);
    heading.value = String(formats.header || ''); size.value = typeof formats.size === 'string' ? formats.size : '';
    align.value = typeof formats.align === 'string' ? formats.align : '';
    if (typeof formats.color === 'string' && /^#[a-f0-9]{6}$/i.test(formats.color)) textColor.value = formats.color;
    if (typeof formats.background === 'string' && /^#[a-f0-9]{6}$/i.test(formats.background)) background.value = formats.background;
    for (const [name, control] of buttons) {
      const pressed = name.startsWith('list-') ? formats.list === name.slice(5) : Boolean(formats[name]);
      control.setAttribute('aria-pressed', String(pressed));
    }
    const index = imageIndex();
    imageBar.hidden = index === null;
    if (index !== null) imageSize.value = selectedImage.style.width || '100%';
    for (const control of toolbar.querySelectorAll('button,input,select')) control.disabled = !canEdit();
    buttons.get('undo').disabled ||= !quill.history.stack.undo.length;
    buttons.get('redo').disabled ||= !quill.history.stack.redo.length;
  }
  function updateEnabled() {
    quill.enable(enabled && !uploading);
    host.classList.toggle('is-uploading', uploading); host.setAttribute('aria-busy', String(uploading)); syncToolbar();
  }
  function fileData(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error('无法读取这张图片，请重新选择。')); reader.readAsDataURL(file);
    });
  }
  async function uploadImages(files, range = captureSelection()) {
    if (!canEdit()) return;
    const images = Array.from(files);
    if (!images.length) return;
    if (images.some(file => !['image/png', 'image/jpeg'].includes(file.type) || file.size > 5 * 1024 * 1024)) { onMessage('请选择或粘贴不超过 5 MB 的 PNG / JPG 图片。', true); return; }
    const currentSession = session;
    uploading = true; updateEnabled(); onMessage('正在保存正文图片，请稍候…');
    try {
      const ids = [];
      for (const file of images) {
        const response = await request('/body-images', { method: 'POST', body: { dataUrl: await fileData(file) } });
        const body = await response.json();
        if (!response.ok || !BODY_IMAGE_ID.test(body?.id)) throw new Error(body?.message || '图片未能保存，请重新粘贴或选择。');
        ids.push(body.id);
        if (session !== currentSession) return;
      }
      // Keep the original cursor and content unchanged until every upload has succeeded.
      uploading = false; updateEnabled(); restoreSelection(range); quill.history.cutoff();
      let delta = new Delta().retain(range.index).delete(range.length), added = 0;
      if (range.index && quill.getText(range.index - 1, 1) !== '\n') { delta = delta.insert('\n'); added++; }
      for (const id of ids) { delta = delta.insert({ image: id }, { width: '75%' }).insert('\n', { align: 'center' }); added += 2; }
      quill.updateContents(delta, 'user'); quill.history.cutoff();
      restoreSelection({ index: range.index + added, length: 0 });
      onMessage('图片已插入正文；点击图片可调整大小和对齐，保存笔记后生效。');
    } catch (error) {
      if (session === currentSession) onMessage(error.message || '图片插入失败，原有正文已保留。', true);
    } finally {
      if (session === currentSession) { uploading = false; updateEnabled(); }
    }
  }
  picker.addEventListener('change', () => {
    const files = Array.from(picker.files || []); picker.value = '';
    if (pickerSession === session) uploadImages(files, pickerRange || captureSelection());
  });
  quill.clipboard.addMatcher('IMG', node => {
    const id = node.dataset.bodyImage || (node.getAttribute('src')?.startsWith(BODY_IMAGE_ORIGIN) ? node.getAttribute('src').slice(BODY_IMAGE_ORIGIN.length) : '');
    return BODY_IMAGE_ID.test(id) ? new Delta().insert({ image: id }, { width: allowedWidths.includes(node.style.width) ? node.style.width : '75%' }) : new Delta();
  });
  quill.root.addEventListener('paste', event => {
    if (!canEdit()) { event.preventDefault(); event.stopImmediatePropagation(); return; }
    const data = event.clipboardData;
    const files = Array.from(data?.files || []);
    if (files.length) {
      event.preventDefault(); event.stopImmediatePropagation(); uploadImages(files, captureSelection()); return;
    }
    const html = data?.getData('text/html');
    if (!html) return;
    event.preventDefault(); event.stopImmediatePropagation();
    try {
      const converted = quill.clipboard.convert({ html, text: data.getData('text/plain') });
      const safe = normalizeRichBody({ ops: converted.ops });
      if (!safe) { onMessage('粘贴内容过大，请分段粘贴。', true); return; }
      const tail = converted.ops[converted.ops.length - 1]?.insert;
      if (typeof tail !== 'string' || !tail.endsWith('\n')) safe.ops.pop();
      if (!safe.ops.length) { onMessage('这次粘贴没有可用的文字或本地图片；请复制图片本身或选择本地 PNG / JPG。', true); return; }
      const paste = new Delta(safe.ops), range = captureSelection();
      quill.history.cutoff(); quill.updateContents(new Delta().retain(range.index).delete(range.length).concat(paste), 'user'); quill.history.cutoff();
      restoreSelection({ index: range.index + paste.length(), length: 0 });
      if (/<img\b/i.test(html) && !safe.ops.some(op => typeof op.insert === 'object')) onMessage('文字格式已粘贴；网页图片请单独复制图片本身，或选择本地 PNG / JPG 插入。');
    } catch { onMessage('暂时无法粘贴这段格式，请使用 Ctrl+Shift+V 粘贴纯文字后重试。', true); }
  }, true);
  quill.root.addEventListener('click', event => {
    if (event.target.closest('a')) event.preventDefault();
    if (event.target instanceof HTMLImageElement && canEdit()) {
      selectedImage = event.target;
      const index = imageIndex(); if (index !== null) restoreSelection({ index, length: 1 });
    } else selectedImage = null;
    syncToolbar();
  });
  quill.root.addEventListener('dragstart', event => { if (event.target instanceof HTMLImageElement) event.preventDefault(); });
  quill.on('selection-change', range => {
    if (range) {
      lastRange = { index: range.index, length: range.length };
      const leaf = range.length === 1 ? quill.getLeaf(range.index)[0]?.domNode : null;
      selectedImage = leaf instanceof HTMLImageElement ? leaf : null;
    }
    syncToolbar();
  });
  quill.on('text-change', () => {
    if (initializing) return;
    changed = true; syncToolbar(); onChange();
  });
  return {
    toolbar: secondRow,
    setValue(value = {}) {
      session++; uploading = false; initializing = true; selectedImage = null;
      original = { answer: String(value.answer ?? ''), richBody: value.richBody || null };
      const rich = normalizeRichBody(original.richBody);
      quill.setContents(rich || legacyToDelta(original.answer), 'silent'); quill.history.clear();
      initialDocument = JSON.stringify(normalizeRichBody(quill.getContents(), { enforceLimits: false }));
      lastRange = { index: 0, length: 0 }; changed = false; initializing = false; updateEnabled();
    },
    getValue() {
      if (!changed) return { ...original };
      const rich = normalizeRichBody(quill.getContents(), { enforceLimits: false });
      const richBody = JSON.stringify(rich);
      return richBody === initialDocument ? { ...original } : { answer: richBodyToAnswer(rich), richBody };
    },
    setEnabled(value) { enabled = Boolean(value); updateEnabled(); },
    captureSelection, restoreSelection,
    getSelectedText(range = captureSelection()) { return quill.getText(range.index, range.length); },
    insertNoteLink(label, id, range = captureSelection()) {
      if (!canEdit()) throw new Error('请等待当前操作完成。');
      if (!Number.isSafeInteger(id) || id <= 0 || typeof label !== 'string' || !label.trim() || /[\r\n\u2028\u2029]/u.test(label)) throw new Error('请选择有效的笔记和单行链接文字。');
      quill.history.cutoff();
      if (range.length && quill.getText(range.index, range.length) === label) quill.formatText(range.index, range.length, 'noteLink', id, 'user');
      else quill.updateContents(new Delta().retain(range.index).delete(range.length).insert(label, { noteLink: id }), 'user');
      quill.history.cutoff();
      const selection = { index: range.index + label.length, length: 0 }; restoreSelection(selection); quill.format('noteLink', false, 'silent'); return selection;
    },
    focus() { quill.focus(); },
    hasContent() { return quill.getText().trim().length > 0 || quill.getContents().ops.some(op => typeof op.insert !== 'string'); },
    isUploading() { return uploading; }
  };
}
