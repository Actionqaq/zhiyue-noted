// Optional per-workspace widths; note data and the existing hide/show preferences stay separate.
export function createPanelSizing() {
  const shell = document.querySelector('.app-shell');
  const files = document.getElementById('files-view');
  const wide = window.matchMedia('(min-width: 981px)');
  let preferred = {}, storageKey = null, drag = null, frame = 0;
  const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));
  const handles = {};

  function geometry() {
    const width = shell.clientWidth;
    const sidebarHidden = shell.classList.contains('sidebar-hidden');
    const listVisible = wide.matches && !files.hidden && !files.classList.contains('list-hidden');
    const defaultSidebar = parseFloat(getComputedStyle(shell).getPropertyValue('--sidebar-default-width'));
    const defaultList = parseFloat(getComputedStyle(files).getPropertyValue('--note-list-default-width'));
    const minSidebar = width <= 500 ? 104 : wide.matches ? 180 : 140;
    const readingMin = width <= 500 ? 200 : 320;
    const sidebar = clamp(preferred.sidebar ?? defaultSidebar, minSidebar, Math.min(420, width - readingMin - (listVisible ? 240 : 0)));
    const list = clamp(preferred.list ?? defaultList, 240, Math.min(520, width - (sidebarHidden ? 0 : sidebar) - readingMin));
    return { width, sidebar, list, sidebarHidden, listVisible, defaultSidebar, defaultList, minSidebar, readingMin };
  }
  function bounds(name, value = geometry()) {
    return name === 'sidebar'
      ? { min: value.minSidebar, max: Math.max(value.minSidebar, Math.min(420, value.width - value.readingMin - (value.listVisible ? value.list : 0))) }
      : { min: 240, max: Math.max(240, Math.min(520, value.width - value.readingMin - (value.sidebarHidden ? 0 : value.sidebar))) };
  }
  function apply() {
    const value = geometry();
    shell.style.setProperty('--sidebar-custom-width', `${value.sidebar}px`);
    files.style.setProperty('--list-custom-width', `${value.list}px`);
    for (const [name, handle] of Object.entries(handles)) {
      const range = bounds(name, value);
      const focused = document.activeElement === handle;
      handle.hidden = value.width <= 500 || (name === 'sidebar' ? value.sidebarHidden : !value.listVisible);
      handle.setAttribute('aria-valuemin', String(Math.round(range.min)));
      handle.setAttribute('aria-valuemax', String(Math.round(range.max)));
      handle.setAttribute('aria-valuenow', String(Math.round(value[name])));
      handle.setAttribute('aria-valuetext', `${Math.round(value[name])} 像素`);
      if (handle.hidden && focused) {
        const targets = name === 'list' ? ['back-to-list', 'search-input', 'toggle-sidebar'] : ['toggle-sidebar'];
        targets.map(id => document.getElementById(id)).find(element => element.getClientRects().length && !element.closest('[inert]'))?.focus({ preventScroll: true });
      }
    }
  }
  function remember() {
    if (storageKey) try { localStorage.setItem(storageKey, JSON.stringify(preferred)); } catch { /* Resizing still works without preference storage. */ }
  }
  function reset(name) { delete preferred[name]; apply(); remember(); }
  function move(clientX) {
    if (!drag) return;
    if (Math.abs(clientX - drag.startX) < 1) { preferred = { ...drag.before }; apply(); return; }
    const range = bounds(drag.name);
    preferred[drag.name] = Math.round(clamp(drag.width + clientX - drag.startX, range.min, range.max));
    apply();
  }
  function finish(cancel = false) {
    if (!drag) return;
    cancelAnimationFrame(frame); frame = 0;
    const current = drag;
    if (cancel) preferred = current.before;
    else move(current.lastX);
    drag = null;
    if (current.handle.hasPointerCapture(current.pointerId)) current.handle.releasePointerCapture(current.pointerId);
    document.documentElement.classList.remove('is-panel-resizing');
    apply();
    if (!cancel) remember();
  }
  for (const [name, parent, controls, label] of [
    ['sidebar', shell, 'app-sidebar', '目录宽度'], ['list', files, 'note-library', '笔记列表宽度']
  ]) {
    const handle = document.createElement('div');
    handle.id = `${name}-resize-handle`; handle.className = `panel-resize-handle panel-resize-${name}`;
    handle.tabIndex = 0; handle.setAttribute('role', 'separator'); handle.setAttribute('aria-orientation', 'vertical');
    handle.setAttribute('aria-controls', controls); handle.setAttribute('aria-label', `调整${label}`);
    handle.title = `拖动调整${label}；双击恢复默认。也可用左右键微调，Enter 恢复默认。`;
    parent.append(handle); handles[name] = handle;
    handle.addEventListener('pointerdown', event => {
      if (event.button !== 0 || drag || handle.hidden) return;
      event.preventDefault(); event.stopPropagation();
      handle.focus({ preventScroll: true });
      document.documentElement.classList.add('is-panel-resizing');
      const value = geometry();
      drag = { name, handle, pointerId: event.pointerId, startX: event.clientX, lastX: event.clientX, width: value[name], before: { ...preferred } };
      handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener('pointermove', event => {
      if (!drag || drag.handle !== handle || drag.pointerId !== event.pointerId) return;
      drag.lastX = event.clientX;
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; if (drag) move(drag.lastX); });
    });
    handle.addEventListener('pointerup', event => {
      if (drag?.handle === handle && drag.pointerId === event.pointerId) { drag.lastX = event.clientX; finish(); }
    });
    handle.addEventListener('pointercancel', () => finish(true));
    handle.addEventListener('lostpointercapture', () => finish(true));
    handle.addEventListener('dblclick', event => { event.preventDefault(); reset(name); });
    handle.addEventListener('keydown', event => {
      if (event.isComposing || drag) return;
      if (event.key === 'Enter' || event.key === 'Home') { event.preventDefault(); reset(name); return; }
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation();
      const range = bounds(name), step = event.shiftKey ? 40 : 10;
      preferred[name] = clamp(geometry()[name] + (event.key === 'ArrowRight' ? step : -step), range.min, range.max);
      apply(); remember();
    });
  }
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && drag) { event.preventDefault(); event.stopImmediatePropagation(); finish(true); }
  }, true);
  window.addEventListener('blur', () => finish(true));
  window.addEventListener('resize', () => { finish(true); apply(); });
  const visibility = new MutationObserver(() => { if (drag) finish(true); apply(); });
  visibility.observe(shell, { attributes: true, attributeFilter: ['class'] });
  visibility.observe(files, { attributes: true, attributeFilter: ['class', 'hidden'] });
  apply();
  return {
    restore(directory) {
      storageKey = `zhiyue.panel-sizes.v1:${directory}`;
      preferred = {};
      try {
        const saved = JSON.parse(localStorage.getItem(storageKey));
        for (const name of ['sidebar', 'list']) if (Number.isFinite(saved?.[name]) && saved[name] > 0) preferred[name] = saved[name];
      } catch { /* Missing or damaged preferences use the responsive defaults. */ }
      apply();
    }
  };
}
