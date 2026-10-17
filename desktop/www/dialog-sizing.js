// Dialog sizes are view preferences; resizing never changes form values.
export function createDialogSizing() {
  const small = window.matchMedia('(max-width: 500px)');
  const entries = [
    { name: 'editor', id: 'editor-dialog', label: '笔记编辑窗口', minWidth: 480, minHeight: 520 },
    { name: 'folder', id: 'folder-dialog', label: '文件夹属性窗口', minWidth: 320, minHeight: 420 }
  ].map(entry => ({ ...entry, dialog: document.getElementById(entry.id) }));
  let preferred = {}, storageKey = null, drag = null, frame = 0;
  const clamp = (value, min, max) => Math.min(Math.max(value, Math.min(min, max)), max);

  function bounds(entry, anchor = null) {
    return {
      minWidth: entry.minWidth, minHeight: entry.minHeight,
      maxWidth: Math.max(1, window.innerWidth - (anchor?.left ?? 12) - 12),
      maxHeight: Math.max(1, window.innerHeight - (anchor?.top ?? 12) - 12)
    };
  }
  function clearPosition(entry) {
    entry.dialog.classList.remove('dialog-size-anchored');
    entry.dialog.style.removeProperty('--dialog-left');
    entry.dialog.style.removeProperty('--dialog-top');
  }
  function anchorAt(entry, rect) {
    entry.dialog.style.setProperty('--dialog-left', `${rect.left}px`);
    entry.dialog.style.setProperty('--dialog-top', `${rect.top}px`);
    entry.dialog.classList.add('dialog-size-anchored');
  }
  function apply(entry, anchor = null) {
    const { dialog, handle, name } = entry;
    const handleFocused = document.activeElement === handle;
    handle.hidden = small.matches;
    const size = small.matches ? null : preferred[name];
    dialog.classList.toggle('dialog-custom-size', Boolean(size));
    if (size) {
      const range = bounds(entry, anchor);
      dialog.style.setProperty('--dialog-width', `${clamp(size.width, range.minWidth, range.maxWidth)}px`);
      dialog.style.setProperty('--dialog-height', `${clamp(size.height, range.minHeight, range.maxHeight)}px`);
    } else {
      dialog.style.removeProperty('--dialog-width');
      dialog.style.removeProperty('--dialog-height');
      clearPosition(entry);
    }
    if (!dialog.open) return;
    const rect = dialog.getBoundingClientRect();
    dialog.classList.toggle('dialog-size-compact', Boolean(size) && rect.width <= 720);
    dialog.classList.toggle('dialog-size-short', Boolean(size) && rect.height <= 600);
    handle.setAttribute('aria-label', `调整${entry.label}大小，当前宽 ${Math.round(rect.width)}、高 ${Math.round(rect.height)} 像素`);
    if (handle.hidden && handleFocused) dialog.querySelector('input, textarea, button')?.focus({ preventScroll: true });
  }
  function remember() {
    if (storageKey) try { localStorage.setItem(storageKey, JSON.stringify(preferred)); } catch { /* Local resizing still works when storage is unavailable. */ }
  }
  function reset(entry) {
    if (drag) finish(true);
    delete preferred[entry.name];
    clearPosition(entry); apply(entry); remember();
  }
  function move(clientX, clientY) {
    if (!drag) return;
    if (!drag.moved && Math.abs(clientX - drag.startX) < 3 && Math.abs(clientY - drag.startY) < 3) return;
    drag.moved = true;
    const range = bounds(drag.entry, drag.rect);
    preferred[drag.entry.name] = {
      width: Math.round(clamp(drag.rect.width + clientX - drag.startX, range.minWidth, range.maxWidth)),
      height: Math.round(clamp(drag.rect.height + clientY - drag.startY, range.minHeight, range.maxHeight))
    };
    apply(drag.entry, drag.rect);
  }
  function finish(cancel = false) {
    if (!drag) return;
    cancelAnimationFrame(frame); frame = 0;
    const current = drag;
    if (!cancel) move(current.lastX, current.lastY);
    cancel ||= !current.moved;
    if (cancel) preferred = current.before;
    drag = null;
    if (current.entry.handle.hasPointerCapture(current.pointerId)) current.entry.handle.releasePointerCapture(current.pointerId);
    document.documentElement.classList.remove('is-dialog-resizing');
    if (cancel) {
      clearPosition(current.entry);
      if (current.anchor) anchorAt(current.entry, current.anchor);
    }
    apply(current.entry, cancel ? current.anchor : current.rect);
    if (!cancel) remember();
  }
  for (const entry of entries) {
    const { dialog } = entry;
    const handle = document.createElement('button');
    entry.handle = handle;
    handle.type = 'button'; handle.id = `${entry.id}-resize-handle`; handle.className = 'dialog-resize-handle';
    handle.setAttribute('aria-controls', entry.id);
    handle.setAttribute('aria-label', `调整${entry.label}大小`);
    handle.title = '拖动调整窗口大小；方向键微调，Shift + 方向键加大步长；双击或 Enter 恢复默认。';
    dialog.append(handle);
    handle.addEventListener('pointerdown', event => {
      if (event.button !== 0 || drag || handle.hidden) return;
      event.preventDefault(); event.stopPropagation();
      handle.focus({ preventScroll: true });
      const rect = dialog.getBoundingClientRect();
      const anchor = dialog.classList.contains('dialog-size-anchored') ? rect : null;
      drag = { entry, pointerId: event.pointerId, rect, anchor, startX: event.clientX, startY: event.clientY, lastX: event.clientX, lastY: event.clientY, moved: false, before: { ...preferred } };
      anchorAt(entry, rect);
      document.documentElement.classList.add('is-dialog-resizing');
      handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener('pointermove', event => {
      if (drag?.entry !== entry || drag.pointerId !== event.pointerId) return;
      drag.lastX = event.clientX; drag.lastY = event.clientY;
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; if (drag) move(drag.lastX, drag.lastY); });
    });
    handle.addEventListener('pointerup', event => {
      if (drag?.entry !== entry || drag.pointerId !== event.pointerId) return;
      drag.lastX = event.clientX; drag.lastY = event.clientY; finish();
    });
    handle.addEventListener('pointercancel', () => { if (drag?.entry === entry) finish(true); });
    handle.addEventListener('lostpointercapture', () => { if (drag?.entry === entry) finish(true); });
    handle.addEventListener('dblclick', event => { event.preventDefault(); event.stopPropagation(); reset(entry); });
    handle.addEventListener('keydown', event => {
      if (event.isComposing || drag || handle.hidden) return;
      if (event.key === 'Enter' || event.key === 'Home') { event.preventDefault(); event.stopPropagation(); reset(entry); return; }
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation();
      const rect = dialog.getBoundingClientRect(), range = bounds(entry, rect), step = event.shiftKey ? 40 : 10;
      preferred[entry.name] = {
        width: clamp(rect.width + (event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0), range.minWidth, range.maxWidth),
        height: clamp(rect.height + (event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0), range.minHeight, range.maxHeight)
      };
      anchorAt(entry, rect); apply(entry, rect); remember();
    });
    const visibility = new MutationObserver(() => {
      if (drag?.entry === entry) finish(true);
      clearPosition(entry); apply(entry);
    });
    visibility.observe(dialog, { attributes: true, attributeFilter: ['open'] });
    apply(entry);
  }
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && drag) { event.preventDefault(); event.stopImmediatePropagation(); finish(true); }
  }, true);
  window.addEventListener('blur', () => finish(true));
  window.addEventListener('resize', () => {
    finish(true);
    for (const entry of entries) { clearPosition(entry); apply(entry); }
  });
  return {
    restore(directory) {
      finish(true);
      preferred = {};
      storageKey = `zhiyue.dialog-sizes.v1:${directory}`;
      try {
        const saved = JSON.parse(localStorage.getItem(storageKey));
        for (const { name } of entries) {
          const size = saved?.[name];
          if (Number.isFinite(size?.width) && size.width > 0 && Number.isFinite(size?.height) && size.height > 0) preferred[name] = { width: size.width, height: size.height };
        }
      } catch { /* Missing or damaged preferences retain the original defaults. */ }
      for (const entry of entries) { clearPosition(entry); apply(entry); }
    }
  };
}
