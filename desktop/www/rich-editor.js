import { request } from './bridge.js';
import { BODY_IMAGE_ID, BODY_IMAGE_ORIGIN, legacyToDelta, normalizeRichBody, richBodyToAnswer } from './rich-body.js';
import { normalizeImageWidth, normalizeImageAttributes, applyImageLayout, observeImageLayout } from './image-layout.js';
import { createImageManipulation } from './editor-image-controls.js';
import { createHeadingPicker, createColorPicker } from './editor-format-pickers.js';
import { createEditorOutline } from './editor-outline.js';
import { createSelectionTools } from './editor-selection-tools.js';
import { createEditorBlocks, registerFormula, clipboardOps } from './editor-blocks.js';

const imageFormats = ['width', 'imageLayout', 'imageX', 'imageY'];
const inlineFormats = ['bold', 'italic', 'underline', 'strike', 'code', 'color', 'background', 'size'];
const blockFormats = ['header', 'list', 'align', 'blockquote', 'code-block'];
let registered = false;

function registerFormats(Quill) {
  if (registered) return;
  registerFormula(Quill);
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
    static formats(node) {
      return normalizeImageAttributes({ width: node.style.width, imageLayout: node.dataset.imageLayout,
        imageX: node.dataset.imageX === undefined ? undefined : Number(node.dataset.imageX),
        imageY: node.dataset.imageY === undefined ? undefined : Number(node.dataset.imageY) });
    }
    format(name, value) {
      if (imageFormats.includes(name)) {
        const attributes = BodyImage.formats(this.domNode);
        if (value === false || value === null || value === undefined) delete attributes[name];
        else attributes[name] = value;
        applyImageLayout(this.domNode, attributes);
        if (!attributes.width) this.domNode.style.removeProperty('width');
      }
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
  let initialDocument = '', cachedValue = null;
  let pickerRange = null, pickerSession = 0;
  let imageManipulation, outline, selectionTools, blocks;
  const dialog = host.closest('dialog'), fields = host.closest('#editor-fields');
  const toolbar = document.createElement('div'); toolbar.className = 'rich-toolbar';
  toolbar.setAttribute('role', 'group'); toolbar.setAttribute('aria-label', '正文格式');
  const mainRow = document.createElement('div'); mainRow.className = 'rich-toolbar-row rich-toolbar-main';
  const moreFormats = document.createElement('div'); moreFormats.id = 'rich-more-formats'; moreFormats.className = 'rich-toolbar-row rich-more-formats'; moreFormats.hidden = true;
  moreFormats.setAttribute('role', 'group'); moreFormats.setAttribute('aria-label', '更多正文格式');
  toolbar.append(mainRow, moreFormats); host.before(toolbar); host.classList.add('rich-editor');
  const imageBar = document.createElement('div'); imageBar.className = 'rich-image-tools'; imageBar.hidden = true;
  imageBar.setAttribute('role', 'group'); imageBar.setAttribute('aria-label', '图片设置');
  const imageLabel = document.createElement('span'); imageLabel.textContent = '图片'; imageBar.append(imageLabel);
  toolbar.append(imageBar);
  const picker = document.createElement('input'); picker.type = 'file'; picker.accept = 'image/png,image/jpeg'; picker.multiple = true; picker.hidden = true;
  host.after(picker);
  const quill = new Quill(host, {
    theme: null,
    placeholder: '从这里开始写，也可以直接粘贴图片……',
    formats: [...inlineFormats, ...blockFormats, 'noteLink', 'image', 'formula', 'table'],
    modules: { toolbar: false, table: true, history: { delay: 600, maxStack: 100, userOnly: true }, uploader: { mimetypes: ['image/png', 'image/jpeg'], handler(range, files) { uploadImages(files, range); } } }
  });
  quill.root.setAttribute('aria-label', '笔记正文');
  quill.root.setAttribute('aria-multiline', 'true'); quill.root.setAttribute('role', 'textbox');
  quill.root.setAttribute('spellcheck', 'false');
  const imageLayout = observeImageLayout(quill.root);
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
    if (blockFormats.includes(name) && name !== 'align' && quill.getLines(lastRange.index, Math.max(1, lastRange.length)).some(line => line.statics.blotName === 'table')) {
      onMessage('表格内可设置文字样式或段落对齐。', true); return;
    }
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
  const heading = createHeadingPicker({ parent: mainRow, canEdit, onCapture: () => { lastRange = captureSelection(); }, onChange: value => apply('header', value ? Number(value) : false) });
  const size = select(moreFormats, '字号', [['', '默认字号'], ['14px', '14'], ['16px', '16'], ['20px', '20'], ['24px', '24'], ['32px', '32']], value => apply('size', value || false));
  for (const [name, label, text] of [['bold', '加粗（Ctrl+B）', 'B'], ['italic', '斜体（Ctrl+I）', 'I'], ['underline', '下划线（Ctrl+U）', 'U'], ['strike', '删除线', 'S'], ['code', '行内代码', '</>']]) {
    button(['strike', 'code'].includes(name) ? moreFormats : mainRow, label, text, () => apply(name, !quill.getFormat(lastRange)[name]), name);
  }
  function colorPicker(name, label, text, initial) {
    return createColorPicker({ parent: moreFormats, label, text, initial, background: name === 'background', canEdit,
      onCapture: () => { lastRange = captureSelection(); }, onChange: value => apply(name, value) });
  }
  const textColor = colorPicker('color', '文字颜色', '字', '#2d674a');
  const background = colorPicker('background', '文字底色', '底', '#f5df97');
  for (const [value, label, text] of [['bullet', '无序列表', '• 列表'], ['ordered', '有序列表', '1. 列表']]) button(value === 'bullet' ? mainRow : moreFormats, label, text, () => apply('list', quill.getFormat(lastRange).list === value ? false : value), `list-${value}`);
  const align = select(moreFormats, '段落对齐', [['', '左对齐'], ['center', '居中'], ['right', '右对齐'], ['justify', '两端对齐']], value => apply('align', value || false));
  button(moreFormats, '引用段落', '引用', () => apply('blockquote', !quill.getFormat(lastRange).blockquote), 'blockquote');
  button(moreFormats, '清除文字格式（保留图片与笔记链接）', '清格式', () => {
    restoreSelection();
    quill.history.cutoff();
    for (const name of inlineFormats) quill.format(name, false, 'user');
    for (const name of blockFormats) quill.formatLine(lastRange.index, lastRange.length, name, false, 'user');
    quill.history.cutoff(); syncToolbar();
  });
  button(mainRow, '撤销（Ctrl+Z）', '↶', () => { quill.history.undo(); quill.focus(); }, 'undo');
  button(mainRow, '重做（Ctrl+Shift+Z）', '↷', () => { quill.history.redo(); quill.focus(); }, 'redo');
  blocks = createEditorBlocks({ quill, toolbar, moreFormats, button, canEdit, captureSelection, restoreSelection, onMessage });
  const imageButton = button(mainRow, '插入图片，也可以在正文按 Ctrl+V 粘贴', '＋ 图片', () => { pickerRange = captureSelection(); pickerSession = session; picker.click(); });
  imageButton.classList.add('rich-insert-image');
  const moreToggle = button(mainRow, '展开更多正文格式', '更多格式', () => setMoreFormats(moreFormats.hidden));
  moreToggle.id = 'rich-more-format-toggle'; moreToggle.classList.add('rich-more-toggle');
  moreToggle.setAttribute('aria-controls', moreFormats.id); moreToggle.setAttribute('aria-expanded', 'false');
  function setMoreFormats(expanded, returnFocus = true) {
    const open = Boolean(expanded);
    if (!open && returnFocus && moreFormats.contains(document.activeElement)) moreToggle.focus({ preventScroll: true });
    moreFormats.hidden = !open;
    moreToggle.setAttribute('aria-expanded', String(open));
    moreToggle.textContent = open ? '收起格式' : '更多格式';
    moreToggle.title = open ? '收起更多正文格式（Esc）' : '展开更多正文格式';
    moreToggle.setAttribute('aria-label', moreToggle.title);
  }
  // Pointer clicks leave focus in the text so the selection survives formatting.
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const menu = toolbar.querySelector('.editor-format-menu:popover-open');
    if (!menu && moreFormats.hidden) return;
    event.preventDefault(); event.stopPropagation();
    if (menu) menu.hidePopover();
    else setMoreFormats(false);
  });
  function imageIndex() {
    const blot = selectedImage?.isConnected ? Quill.find(selectedImage) : null;
    return blot ? quill.getIndex(blot) : null;
  }
  function commitImage(image, attributes) {
    if (!canEdit() || !image?.isConnected) return;
    const moveFocus = document.activeElement?.closest('.editor-image-move');
    selectedImage = image;
    const index = imageIndex(); if (index === null) return;
    quill.history.cutoff(); quill.formatText(index, 1, attributes, 'user'); quill.history.cutoff();
    restoreSelection({ index, length: 1 }); imageLayout.refresh(); syncToolbar();
    moveFocus?.focus({ preventScroll: true });
  }
  const widthLabel = document.createElement('label'); widthLabel.className = 'rich-image-width';
  widthLabel.append('宽度 ');
  const imageSize = document.createElement('input'); imageSize.type = 'number'; imageSize.min = '5'; imageSize.max = '100'; imageSize.step = '.1';
  imageSize.setAttribute('aria-label', '图片宽度百分比'); imageSize.title = '正文宽度的 5%–100%，也可以直接拖动图片四角';
  widthLabel.append(imageSize, '%'); imageBar.append(widthLabel);
  function resizeImage() {
    const width = normalizeImageWidth(`${imageSize.value}%`);
    if (!width) { imageSize.reportValidity(); return; }
    const attributes = { width };
    if (selectedImage?.dataset.imageLayout === 'overlay') attributes.imageX = Math.min(Number(selectedImage.dataset.imageX || 0), 100 - Number(width.slice(0, -1)));
    commitImage(selectedImage, attributes);
  }
  imageSize.addEventListener('change', resizeImage);
  imageSize.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); resizeImage(); } });
  const imageMode = select(imageBar, '图片排版方式', [['inline', '嵌入正文'], ['wrap-left', '靠左环绕'], ['wrap-right', '靠右环绕'], ['overlay', '自由摆放']], value => {
    if (!selectedImage) return;
    const attributes = { imageLayout: value === 'inline' ? null : value, imageX: null, imageY: null };
    if (value === 'overlay') {
      const body = quill.root.getBoundingClientRect(), rect = selectedImage.getBoundingClientRect();
      const width = Number((selectedImage.style.width || '100%').slice(0, -1));
      attributes.imageX = Math.round(Math.max(0, Math.min(100 - width, (rect.left - body.left) / body.width * 100)) * 10) / 10;
      attributes.imageY = Math.round(Math.max(0, Math.min(100000, rect.top - body.top)) * 10) / 10;
    }
    commitImage(selectedImage, attributes);
  });
  for (const [value, label] of [['', '靠左'], ['center', '居中'], ['right', '靠右']]) button(imageBar, `图片${label}`, label, () => {
    const index = imageIndex(); if (index === null) return;
    if (selectedImage.dataset.imageLayout === 'overlay') {
      const space = 100 - Number((selectedImage.style.width || '100%').slice(0, -1));
      commitImage(selectedImage, { imageX: value === 'right' ? space : value === 'center' ? space / 2 : 0 });
    } else if (selectedImage.dataset.imageLayout && value !== 'center') {
      commitImage(selectedImage, { imageLayout: value === 'right' ? 'wrap-right' : 'wrap-left', imageX: null, imageY: null });
    } else {
      quill.history.cutoff();
      if (selectedImage.dataset.imageLayout) quill.formatText(index, 1, { imageLayout: null, imageX: null, imageY: null }, 'user');
      quill.formatLine(index, 1, 'align', value || false, 'user'); quill.history.cutoff();
      restoreSelection({ index, length: 1 }); syncToolbar();
    }
  });
  button(imageBar, '移除选中的图片', '移除图片', () => {
    const index = imageIndex(); if (index === null) return;
    quill.deleteText(index, 1, 'user'); selectedImage = null; restoreSelection({ index, length: 0 }); syncToolbar();
  });
  const imageHelp = document.createElement('small'); imageHelp.className = 'rich-image-help'; imageBar.append(imageHelp);
  function syncToolbar() {
    const range = captureSelection(), formats = quill.getFormat(range);
    blocks?.sync(formats);
    heading.setValue(formats.header || ''); size.value = typeof formats.size === 'string' ? formats.size : '';
    align.value = typeof formats.align === 'string' ? formats.align : '';
    textColor.setValue(formats.color); background.setValue(formats.background);
    for (const [name, control] of buttons) {
      const pressed = name.startsWith('list-') ? formats.list === name.slice(5) : Boolean(formats[name]);
      control.setAttribute('aria-pressed', String(pressed));
    }
    const index = imageIndex();
    imageBar.hidden = index === null;
    if (index !== null) {
      if (document.activeElement !== imageSize) imageSize.value = (selectedImage.style.width || '100%').slice(0, -1);
      imageMode.value = selectedImage.dataset.imageLayout || 'inline';
      imageHelp.textContent = imageMode.value === 'overlay'
        ? '拖动图片自由摆放，四角等比缩放；位置固定于正文，可覆盖文字。Esc 取消拖动。'
        : '拖动四角等比缩放；选择“自由摆放”可拖动图片位置，左右环绕可让文字排在图片旁。';
    }
    imageManipulation?.select(index === null ? null : selectedImage);
    selectionTools?.refresh();
    for (const control of toolbar.querySelectorAll('button,input,select')) control.disabled = !canEdit();
    buttons.get('undo').disabled ||= !quill.history.stack.undo.length;
    buttons.get('redo').disabled ||= !quill.history.stack.redo.length;
  }
  function updateEnabled() {
    if (!canEdit()) { imageManipulation?.clear(); selectionTools?.reset(); }
    outline?.refresh();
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
    if (quill.getFormat(range.index)['code-block'] || quill.getFormat(range.index).table) { onMessage('请在表格和代码块外插入图片。', true); return; }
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
    const attributes = Quill.import('formats/image').formats(node);
    return BODY_IMAGE_ID.test(id) ? new Delta().insert({ image: id }, { ...attributes, width: attributes.width || '75%' }) : new Delta();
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
    if (quill.getFormat(captureSelection().index)['code-block']) return;
    event.preventDefault(); event.stopImmediatePropagation();
    try {
      const converted = quill.clipboard.convert({ html, text: data.getData('text/plain') });
      const safe = normalizeRichBody({ ops: clipboardOps(converted.ops) });
      if (!safe) { onMessage('内容过大或格式不受支持，请分段粘贴或使用 Ctrl+Shift+V 粘贴纯文字。', true); return; }
      const tail = converted.ops[converted.ops.length - 1]?.insert;
      if (typeof tail !== 'string' || !tail.endsWith('\n')) safe.ops.pop();
      if (!safe.ops.length) { onMessage('这次粘贴没有可用的文字或本地图片；请复制图片本身或选择本地 PNG / JPG。', true); return; }
      const paste = new Delta(safe.ops), range = captureSelection();
      quill.history.cutoff(); quill.updateContents(new Delta().retain(range.index).delete(range.length).concat(paste), 'user'); quill.history.cutoff();
      restoreSelection({ index: range.index + paste.length(), length: 0 });
      if (/<img\b/i.test(html) && !safe.ops.some(op => op.insert.image)) onMessage('文字格式已粘贴；网页图片请单独复制图片本身，或选择本地 PNG / JPG 插入。');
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
    changed = true; cachedValue = null; imageLayout.refresh(); outline?.refresh(); syncToolbar(); onChange();
  });
  imageManipulation = createImageManipulation({ root: quill.root, dialog, fields, canEdit,
    onSelect(image) { selectedImage = image; const index = imageIndex(); if (index !== null) restoreSelection({ index, length: 1 }); syncToolbar(); },
    onCommit: commitImage });
  outline = createEditorOutline({ quill, dialog, fields, toolbar: mainRow, canEdit });
  selectionTools = createSelectionTools({ quill, dialog, fields, canEdit,
    onFormat(name, value, range) {
      if (!canEdit()) return;
      restoreSelection(range); quill.history.cutoff(); quill.formatText(range.index, range.length, name, value, 'user'); quill.history.cutoff();
      restoreSelection(range); syncToolbar();
    },
    onLink(range) { if (canEdit()) { restoreSelection(range); document.getElementById('insert-note-link')?.click(); } } });
  return {
    toolbar: mainRow,
    getViewState() { return { expanded: !moreFormats.hidden, outline: outline.getViewState() }; },
    restoreViewState(view) { setMoreFormats(Boolean(view?.expanded), false); outline.restoreViewState(view?.outline); },
    setValue(value = {}) {
      heading.reset(); textColor.reset(); background.reset();
      selectionTools.reset(); outline.reset();
      imageManipulation.clear(); session++; uploading = false; initializing = true; selectedImage = null; cachedValue = null;
      setMoreFormats(false, false);
      original = { answer: String(value.answer ?? ''), richBody: value.richBody || null };
      const rich = normalizeRichBody(original.richBody);
      quill.setContents(rich || legacyToDelta(original.answer), 'silent'); quill.history.clear();
      initialDocument = JSON.stringify(normalizeRichBody(quill.getContents(), { enforceLimits: false }));
      lastRange = { index: 0, length: 0 }; changed = false; initializing = false; imageLayout.refresh(); updateEnabled();
    },
    getValue() {
      if (!changed) return { ...original };
      if (!cachedValue) {
        const rich = normalizeRichBody(quill.getContents(), { enforceLimits: false });
        const richBody = JSON.stringify(rich);
        cachedValue = richBody === initialDocument ? original : { answer: richBodyToAnswer(rich), richBody };
      }
      return { ...cachedValue };
    },
    setEnabled(value) { enabled = Boolean(value); updateEnabled(); },
    captureSelection, restoreSelection,
    getSelectedText(range = captureSelection()) { return quill.getText(range.index, range.length); },
    insertNoteLink(label, id, range = captureSelection()) {
      if (!canEdit()) throw new Error('请等待当前操作完成。');
      if (quill.getFormat(range.index)['code-block']) throw new Error('请在代码块外插入笔记链接。');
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
