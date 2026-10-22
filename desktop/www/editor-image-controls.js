const clamp = (value, minimum, maximum) => Math.min(Math.max(value, minimum), maximum);
const round = value => Math.round(value * 10) / 10;

export function createImageManipulation({ root, dialog, fields, canEdit, onSelect = () => {}, onCommit = () => {} }) {
  const listeners = new AbortController();
  const layer = document.createElement('div');
  layer.id = 'editor-image-controls'; layer.className = 'editor-image-controls'; layer.hidden = true;
  const frame = document.createElement('div');
  frame.className = 'editor-image-selection';
  const sizeLabel = document.createElement('span');
  sizeLabel.className = 'editor-image-dimensions'; sizeLabel.setAttribute('aria-hidden', 'true');
  const move = document.createElement('button');
  move.type = 'button'; move.className = 'editor-image-move'; move.textContent = '✥ 拖动图片';
  move.setAttribute('aria-label', '移动浮动图片，方向键微调，Shift 加快');
  move.title = '拖动自由摆放；方向键微调，Shift 加快';
  frame.append(sizeLabel, move); layer.append(frame); dialog.append(layer);
  for (const corner of ['nw', 'ne', 'sw', 'se']) {
    const handle = document.createElement('button');
    handle.type = 'button'; handle.className = `editor-image-resize editor-image-resize-${corner}`;
    handle.dataset.corner = corner; handle.setAttribute('aria-label', `等比例调整图片大小（${{ nw: '左上', ne: '右上', sw: '左下', se: '右下' }[corner]}角）`);
    handle.title = '拖动角点，等比例调整图片大小';
    frame.append(handle);
    handle.addEventListener('pointerdown', event => begin(event, 'resize', corner), { signal: listeners.signal });
  }
  let selected = null, gesture = null, pending = 0, destroyed = false, directClickImage = null;
  const valid = image => image instanceof HTMLImageElement && image.isConnected && root.contains(image);
  const layoutOf = image => image.dataset.imageLayout || 'inline';

  function crop() {
    const rect = fields.getBoundingClientRect();
    const top = Math.max(0, rect.top + fields.clientTop);
    const left = Math.max(0, rect.left + fields.clientLeft);
    const right = Math.min(innerWidth, rect.left + fields.clientLeft + fields.clientWidth);
    const bottom = Math.min(innerHeight, rect.top + fields.clientTop + fields.clientHeight);
    layer.style.clipPath = `inset(${top}px ${Math.max(0, innerWidth - right)}px ${Math.max(0, innerHeight - bottom)}px ${left}px)`;
  }

  function paint(rect, width) {
    crop();
    frame.style.left = `${rect.left}px`; frame.style.top = `${rect.top}px`;
    frame.style.width = `${rect.width}px`; frame.style.height = `${rect.height}px`;
    sizeLabel.textContent = `${width || parseFloat(selected.style.width) || 100}% · ${Math.round(rect.width)} × ${Math.round(rect.height)}`;
    move.hidden = layoutOf(selected) !== 'overlay';
    if (gesture?.ghost) {
      const ghost = gesture.ghost;
      ghost.style.left = `${rect.left}px`; ghost.style.top = `${rect.top}px`;
      ghost.style.width = `${rect.width}px`; ghost.style.height = `${rect.height}px`;
    }
  }

  function queue() {
    if (!pending && !destroyed) pending = requestAnimationFrame(tick);
  }

  function preview() {
    const current = gesture;
    const body = root.getBoundingClientRect();
    if (!current || !body.width) return null;
    const basis = current.layout === 'overlay' ? body.width : current.basis;
    let width = current.width, left = current.left, top = current.top;
    if (current.kind === 'move') {
      left = current.clientX - body.left - current.grabX;
      top = current.clientY - body.top - current.grabY;
    } else {
      const horizontal = current.corner.includes('w') ? -1 : 1;
      const vertical = current.corner.includes('n') ? -1 : 1;
      const dx = current.clientX - current.startX + current.rootLeft - body.left;
      const dy = current.clientY - current.startY + current.rootTop - body.top;
      const delta = (horizontal * dx + vertical * dy / current.ratio) / (1 + 1 / (current.ratio * current.ratio));
      width = clamp(current.width + delta, basis * .05, basis);
      if (current.layout === 'overlay') {
        if (horizontal < 0) left += current.width - width;
        if (vertical < 0) top += current.height - width / current.ratio;
      } else if (current.anchor === 'right') left += current.width - width;
      else if (current.anchor === 'center') left += (current.width - width) / 2;
    }
    const percent = round(clamp(width / basis * 100, 5, 100));
    width = percent / 100 * basis;
    if (current.layout === 'overlay') {
      left = clamp(left, 0, Math.max(0, body.width - width)); top = clamp(top, 0, 100000);
    }
    const attributes = { width: `${percent}%` };
    if (current.layout === 'overlay') { attributes.imageX = round(left / body.width * 100); attributes.imageY = round(top); }
    return { attributes, rect: { left: body.left + left, top: body.top + top, width, height: width / current.ratio }, percent };
  }

  function autoScroll() {
    if (!gesture?.moved) return false;
    const rect = fields.getBoundingClientRect();
    const edge = 42, y = gesture.clientY;
    const distance = y < rect.top + edge ? y - rect.top - edge : y > rect.bottom - edge ? y - rect.bottom + edge : 0;
    if (!distance) return false;
    const before = fields.scrollTop;
    fields.scrollTop += clamp(distance / edge * 14, -20, 20);
    if (before !== fields.scrollTop) { gesture.moved = true; return true; }
    return false;
  }

  function tick() {
    pending = 0;
    if (destroyed) return;
    if (!valid(selected) || !dialog.open || !canEdit()) { cancel(); layer.hidden = true; return; }
    layer.hidden = false;
    if (gesture) {
      const scrolling = autoScroll();
      const next = preview(); if (next) paint(next.rect, next.percent);
      if (scrolling) queue();
    } else paint(selected.getBoundingClientRect());
  }

  function begin(event, kind, corner = '') {
    if (event.button !== 0 || !valid(selected) || !canEdit() || gesture) return;
    if (kind === 'move' && layoutOf(selected) !== 'overlay') return;
    const rect = selected.getBoundingClientRect(), body = root.getBoundingClientRect();
    if (!rect.width || !rect.height || !body.width) return;
    event.preventDefault(); event.stopPropagation();
    const ghost = document.createElement('img'); ghost.className = 'editor-image-ghost'; ghost.src = selected.currentSrc || selected.src;
    ghost.alt = ''; ghost.draggable = false; ghost.setAttribute('aria-hidden', 'true'); layer.prepend(ghost);
    const alignment = getComputedStyle(selected.parentElement).textAlign;
    const layout = layoutOf(selected);
    gesture = {
      image: selected, kind, corner, layout, ghost, target: event.currentTarget, pointerId: event.pointerId,
      width: rect.width, height: rect.height, ratio: rect.width / rect.height,
      basis: rect.width / ((parseFloat(selected.style.width) || 100) / 100),
      left: rect.left - body.left, top: rect.top - body.top,
      rootLeft: body.left, rootTop: body.top,
      startX: event.clientX, startY: event.clientY, clientX: event.clientX, clientY: event.clientY,
      grabX: event.clientX - rect.left, grabY: event.clientY - rect.top,
      anchor: layout === 'wrap-right' || alignment === 'right' ? 'right' : alignment === 'center' ? 'center' : 'left', moved: false
    };
    dialog.classList.add('is-image-manipulating'); layer.classList.add('is-dragging');
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Window listeners still finish the gesture. */ }
    paint(rect); queue();
  }

  function cancel() {
    const current = gesture; gesture = null;
    if (pending) { cancelAnimationFrame(pending); pending = 0; }
    current?.ghost.remove(); dialog.classList.remove('is-image-manipulating'); layer.classList.remove('is-dragging');
    if (current) { try { current.target.releasePointerCapture(current.pointerId); } catch { /* Capture may already be released. */ } }
    if (valid(selected) && dialog.open && canEdit()) { layer.hidden = false; paint(selected.getBoundingClientRect()); }
    else layer.hidden = true;
  }

  function select(image) {
    const next = valid(image) ? image : null;
    if (selected !== next) cancel();
    selected = next; queue();
  }

  function clear() { cancel(); selected = null; layer.hidden = true; }

  move.addEventListener('pointerdown', event => begin(event, 'move'), { signal: listeners.signal });
  move.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key) || !valid(selected) || layoutOf(selected) !== 'overlay' || !canEdit()) return;
    event.preventDefault(); event.stopPropagation();
    const body = root.getBoundingClientRect(), rect = selected.getBoundingClientRect(), step = event.shiftKey ? 10 : 1;
    const left = clamp(rect.left - body.left + (event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0), 0, Math.max(0, body.width - rect.width));
    const top = clamp(rect.top - body.top + (event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0), 0, 100000);
    onCommit(selected, { imageX: round(left / body.width * 100), imageY: round(top) }); queue();
  }, { signal: listeners.signal });
  root.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !valid(event.target) || layoutOf(event.target) !== 'overlay' || !canEdit()) return;
    directClickImage = event.target;
    onSelect(event.target); select(event.target); begin(event, 'move');
  }, { signal: listeners.signal });
  window.addEventListener('pointerdown', () => { directClickImage = null; }, { capture: true, signal: listeners.signal });
  root.addEventListener('click', event => {
    // Pointer capture retargets the following click to the body root. Keep the
    // image selected instead of treating that click as empty document space.
    if (!valid(directClickImage)) return;
    const image = directClickImage; directClickImage = null;
    event.preventDefault(); event.stopImmediatePropagation(); onSelect(image); select(image);
  }, { capture: true, signal: listeners.signal });
  window.addEventListener('pointermove', event => {
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    if (!canEdit() || !valid(gesture.image)) { cancel(); return; }
    event.preventDefault();
    gesture.clientX = event.clientX; gesture.clientY = event.clientY;
    gesture.moved ||= Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY) > 1;
    queue();
  }, { signal: listeners.signal, passive: false });
  window.addEventListener('pointerup', event => {
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    gesture.clientX = event.clientX; gesture.clientY = event.clientY;
    const current = gesture, next = preview(), commit = current.moved && canEdit() && valid(current.image);
    cancel();
    if (commit && next) onCommit(current.image, next.attributes);
    queue();
  }, { signal: listeners.signal });
  for (const name of ['pointercancel', 'lostpointercapture']) window.addEventListener(name, event => {
    if (gesture && event.pointerId === gesture.pointerId) cancel();
  }, { signal: listeners.signal });
  window.addEventListener('blur', cancel, { signal: listeners.signal });
  window.addEventListener('keydown', event => {
    if (gesture && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel(); }
  }, { capture: true, signal: listeners.signal });
  window.addEventListener('resize', () => { cancel(); queue(); }, { signal: listeners.signal });
  fields.addEventListener('scroll', queue, { passive: true, signal: listeners.signal });
  root.addEventListener('load', queue, { capture: true, signal: listeners.signal });
  dialog.addEventListener('close', clear, { signal: listeners.signal });
  const observer = new ResizeObserver(queue); observer.observe(root); observer.observe(dialog); observer.observe(fields);
  return { select, refresh: queue, cancel, clear, destroy() { clear(); destroyed = true; listeners.abort(); observer.disconnect(); layer.remove(); } };
}
