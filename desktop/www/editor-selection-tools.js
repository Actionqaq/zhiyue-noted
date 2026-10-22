export function createSelectionTools({ quill, dialog, fields, canEdit, onFormat, onLink }) {
  const root = quill.root;
  const listeners = new AbortController();
  const toolbar = document.createElement('div');
  toolbar.id = 'editor-selection-tools'; toolbar.className = 'editor-selection-tools'; toolbar.hidden = true;
  toolbar.setAttribute('role', 'group'); toolbar.setAttribute('aria-label', '所选文字格式');
  dialog.append(toolbar);
  const controls = new Map();
  let currentRange = null, dismissed = '', composing = false, selecting = false, pending = 0, destroyed = false;
  const keyOf = range => range ? `${range.index}:${range.length}` : '';
  const sameHighlight = value => typeof value === 'string' && ['#f5df97', 'rgb(245, 223, 151)'].includes(value.toLowerCase());

  function hide() { toolbar.hidden = true; }
  function otherSurfaceOpen() {
    return document.querySelector('dialog[open]:not(#editor-dialog)') ||
      dialog.querySelector('.editor-format-menu:popover-open') || dialog.classList.contains('is-image-manipulating');
  }
  function rangeIsText(range) {
    if (!range || range.length < 1) return false;
    const ops = quill.getContents(range.index, range.length).ops || [];
    return ops.length > 0 && ops.every(op => typeof op.insert === 'string') && ops.some(op => op.insert.trim());
  }
  function nativeRange() {
    const selection = window.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed || !root.contains(selection.anchorNode) || !root.contains(selection.focusNode)) return null;
    return selection.getRangeAt(0);
  }
  function render() {
    pending = 0;
    if (destroyed || !dialog.open || !canEdit() || composing || selecting) { hide(); return; }
    const range = quill.getSelection();
    const active = document.activeElement;
    if (otherSurfaceOpen()) { dismissed = keyOf(range); hide(); return; }
    if (!(root.contains(active) || toolbar.contains(active))) { hide(); return; }
    const selection = nativeRange();
    if (!rangeIsText(range) || !selection || dismissed === keyOf(range)) { hide(); return; }
    const bounds = fields.getBoundingClientRect();
    const main = fields.querySelector('.rich-toolbar');
    const sticky = main?.getBoundingClientRect();
    const left = Math.max(8, bounds.left + fields.clientLeft + 5);
    const right = Math.min(innerWidth - 8, bounds.left + fields.clientLeft + fields.clientWidth - 5);
    const top = Math.max(8, bounds.top + fields.clientTop + 5, sticky && sticky.bottom > bounds.top && sticky.top < bounds.bottom ? sticky.bottom + 5 : 0);
    const bottom = Math.min(innerHeight - 8, bounds.top + fields.clientTop + fields.clientHeight - 5);
    const rects = [...selection.getClientRects()].filter(rect => rect.width && rect.height && rect.right > left && rect.left < right && rect.bottom > top && rect.top < bottom);
    if (!rects.length || right - left < 190) { hide(); return; }
    currentRange = { index: range.index, length: range.length };
    const formats = quill.getFormat(currentRange);
    for (const [name, control] of controls) control.setAttribute('aria-pressed', String(name === 'background' ? sameHighlight(formats[name]) : formats[name] === true));
    toolbar.hidden = false;
    const size = toolbar.getBoundingClientRect(), first = rects[0], last = rects[rects.length - 1];
    let y = first.top - size.height - 8;
    if (y < top) y = last.bottom + 8;
    if (y + size.height > bottom) { hide(); return; }
    const anchor = y < first.top ? first : last;
    toolbar.style.left = `${Math.max(left, Math.min(right - size.width, anchor.left + anchor.width / 2 - size.width / 2))}px`;
    toolbar.style.top = `${y}px`;
  }
  function refresh() { if (!pending && !destroyed) pending = requestAnimationFrame(render); }
  function reset() { dismissed = keyOf(quill.getSelection()); currentRange = null; hide(); }
  function add(name, label, text) {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'editor-selection-tool';
    button.dataset.format = name; button.textContent = text; button.title = label; button.setAttribute('aria-label', label);
    if (name !== 'link') { button.setAttribute('aria-pressed', 'false'); controls.set(name, button); }
    button.addEventListener('pointerdown', event => { if (event.button === 0) event.preventDefault(); }, { signal: listeners.signal });
    button.addEventListener('click', () => {
      if (!currentRange || toolbar.hidden || !canEdit() || composing || otherSurfaceOpen()) return;
      const range = { ...currentRange };
      if (name === 'link') { dismissed = keyOf(range); hide(); onLink(range); return; }
      const formats = quill.getFormat(range);
      onFormat(name, name === 'background' ? sameHighlight(formats.background) ? false : '#f5df97' : formats[name] !== true, range);
      refresh();
    }, { signal: listeners.signal });
    toolbar.append(button);
  }
  add('bold', '所选文字加粗（Ctrl+B）', 'B');
  add('italic', '所选文字斜体（Ctrl+I）', 'I');
  add('underline', '所选文字下划线（Ctrl+U）', 'U');
  add('background', '高亮所选文字', '高亮');
  add('link', '将所选文字链接到笔记', '链接笔记');
  const selectionChanged = () => { dismissed = ''; refresh(); };
  quill.on('selection-change', selectionChanged); quill.on('text-change', refresh);
  root.addEventListener('compositionstart', () => { composing = true; hide(); }, { signal: listeners.signal });
  root.addEventListener('compositionend', () => { composing = false; refresh(); }, { signal: listeners.signal });
  root.addEventListener('pointerdown', event => { if (event.button === 0) { selecting = true; dismissed = ''; hide(); } }, { signal: listeners.signal });
  document.addEventListener('pointerup', () => { selecting = false; refresh(); }, { signal: listeners.signal });
  document.addEventListener('pointercancel', () => { selecting = false; refresh(); }, { signal: listeners.signal });
  document.addEventListener('selectionchange', refresh, { signal: listeners.signal });
  document.addEventListener('focusin', refresh, { signal: listeners.signal });
  document.addEventListener('toggle', refresh, { capture: true, signal: listeners.signal });
  document.addEventListener('scroll', refresh, { capture: true, passive: true, signal: listeners.signal });
  window.addEventListener('resize', refresh, { signal: listeners.signal });
  window.addEventListener('blur', hide, { signal: listeners.signal });
  dialog.addEventListener('close', reset, { signal: listeners.signal });
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing || composing || toolbar.hidden || otherSurfaceOpen()) return;
    event.preventDefault(); event.stopPropagation(); reset();
  }, { capture: true, signal: listeners.signal });
  const resize = new ResizeObserver(refresh); resize.observe(fields); resize.observe(root);
  const surfaces = new MutationObserver(refresh);
  surfaces.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open', 'disabled', 'contenteditable'] });
  const imageState = new MutationObserver(refresh); imageState.observe(dialog, { attributes: true, attributeFilter: ['class'] });
  return {
    refresh, reset,
    destroy() {
      destroyed = true; cancelAnimationFrame(pending); listeners.abort(); resize.disconnect(); surfaces.disconnect(); imageState.disconnect();
      quill.off('selection-change', selectionChanged); quill.off('text-change', refresh); toolbar.remove();
    }
  };
}
