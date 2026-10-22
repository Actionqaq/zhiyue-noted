const imageLayouts = new Set(['wrap-left', 'wrap-right', 'overlay']);

export function normalizeImageWidth(value) {
  if (typeof value !== 'string' || !/^\d{1,3}(?:\.\d)?%$/.test(value)) return undefined;
  const width = Number(value.slice(0, -1));
  return width >= 5 && width <= 100 ? `${width}%` : undefined;
}

export function normalizeImageAttributes(value) {
  const result = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  const width = normalizeImageWidth(value.width);
  if (width) result.width = width;
  if (imageLayouts.has(value.imageLayout)) result.imageLayout = value.imageLayout;
  if (result.imageLayout === 'overlay') {
    if (typeof value.imageX === 'number' && Number.isFinite(value.imageX) && value.imageX >= 0 && value.imageX <= 100) result.imageX = value.imageX;
    if (typeof value.imageY === 'number' && Number.isFinite(value.imageY) && value.imageY >= 0 && value.imageY <= 100000) result.imageY = value.imageY;
  }
  return result;
}

export function applyImageLayout(image, attributes) {
  const safe = normalizeImageAttributes(attributes);
  image.style.width = safe.width || '100%';
  for (const name of ['imageLayout', 'imageX', 'imageY']) delete image.dataset[name];
  for (const name of ['left', 'top', 'float', 'position']) image.style.removeProperty(name);
  image.style.removeProperty('--image-wrap-gap');
  if (safe.imageLayout) image.dataset.imageLayout = safe.imageLayout;
  if (safe.imageLayout === 'overlay') {
    const x = safe.imageX ?? 0, y = safe.imageY ?? 0;
    image.dataset.imageX = String(x);
    image.dataset.imageY = String(y);
    image.style.left = `${Math.min(x, 100 - Number((safe.width || '100%').slice(0, -1)))}%`;
    image.style.top = `${y}px`;
  } else if (safe.imageLayout === 'wrap-left' || safe.imageLayout === 'wrap-right') {
    image.style.cssFloat = safe.imageLayout === 'wrap-left' ? 'left' : 'right';
    image.style.setProperty('--image-wrap-gap', `min(14px, ${100 - Number((safe.width || '100%').slice(0, -1))}%)`);
  }
  return safe;
}

// Floating images do not contribute to normal document flow. Keep their lower
// edge inside the editable/readable body so following controls remain reachable.
export function observeImageLayout(root, { minHeight = 0 } = {}) {
  let frame = 0, destroyed = false;
  const images = new Set();
  const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
  const floor = Number.isFinite(minHeight) ? Math.max(0, minHeight) : 0;

  function syncImages() {
    const current = new Set(root.querySelectorAll('img'));
    for (const image of images) if (!current.has(image)) { resize?.unobserve(image); images.delete(image); }
    for (const image of current) if (!images.has(image)) { images.add(image); resize?.observe(image); }
  }

  function refresh() {
    if (destroyed) return;
    syncImages();
    let bottom = floor;
    for (const image of images) {
      if (image.dataset.imageLayout !== 'overlay') continue;
      const y = Number(image.dataset.imageY);
      if (!Number.isFinite(y) || y < 0 || y > 100000) continue;
      // offsetHeight is in document pixels even when the view itself is scaled.
      // Natural dimensions also let a newly loaded image establish its floor
      // before its next layout measurement has been delivered.
      const ratioHeight = image.naturalWidth > 0 ? image.clientWidth * image.naturalHeight / image.naturalWidth : 0;
      bottom = Math.max(bottom, y + Math.max(image.offsetHeight, ratioHeight));
    }
    const value = `${Math.ceil(bottom)}px`;
    if (root.style.getPropertyValue('--floating-image-bottom') !== value) root.style.setProperty('--floating-image-bottom', value);
  }

  function schedule() {
    if (!destroyed && !frame) frame = requestAnimationFrame(() => { frame = 0; refresh(); });
  }

  const mutations = new MutationObserver(records => {
    if (records.some(record => record.type === 'childList' || record.target.tagName === 'IMG')) schedule();
  });
  mutations.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['src', 'style', 'data-image-layout', 'data-image-x', 'data-image-y'] });
  resize?.observe(root);
  root.addEventListener('load', schedule, true);
  window.addEventListener('resize', schedule);
  refresh();

  return {
    refresh,
    destroy() {
      destroyed = true;
      if (frame) cancelAnimationFrame(frame);
      mutations.disconnect(); resize?.disconnect(); images.clear();
      root.removeEventListener('load', schedule, true);
      window.removeEventListener('resize', schedule);
      root.style.removeProperty('--floating-image-bottom');
    }
  };
}
