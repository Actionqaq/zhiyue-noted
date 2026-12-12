const ranges = {
  size: { label: '正文字号', min: 13, max: 26, step: 1, unit: 'px' },
  spacing: { label: '行距', min: 1.4, max: 2.6, step: 0.05, unit: '倍' },
  width: { label: '最大宽度', min: 480, max: 1240, step: 20, unit: 'px' }
};
const headerTools = { 'theme-toggle': '深浅色', 'import-reading-button': '导入', 'export-reading-button': '导出阅读版', 'settings-button': '本地保存' };
const noteTools = { 'favorite-note': '收藏', 'locate-note': '定位', 'delete-note': '删除' };
const tools = ['review-tab', ...Object.keys(headerTools), ...Object.keys(noteTools)];

// An absent override keeps the original rich/plain text and narrow-window defaults.
export function readAppearance(raw) {
  let saved;
  try { saved = JSON.parse(raw); } catch { saved = null; }
  const result = { hidden: tools.filter(id => Array.isArray(saved?.hidden) && saved.hidden.includes(id)) };
  for (const [key, { min, max, step }] of Object.entries(ranges)) {
    const value = saved?.[key];
    if (!Number.isFinite(value) || value < min || value > max) continue;
    // Avoid floating point drift for 0.05 increments.
    if (Math.abs(value / step - Math.round(value / step)) < 1e-8) result[key] = value;
  }
  return result;
}

export function createAppearance({ getView, setView, notify, remember }) {
  const $ = id => document.getElementById(id);
  const dialog = $('appearance-dialog');
  let pane, originalTop, progress;
  let storageKey, saved = readAppearance(null), draft, defaults;
  for (const [key, { label, min, max, step }] of Object.entries(ranges)) {
    $('reading-options').insertAdjacentHTML('beforeend', `
      <div class="appearance-range">
        <label for="reading-${key}">${label}</label>
        <input id="reading-${key}" type="range" min="${min}" max="${max}" step="${step}">
        <output for="reading-${key}" id="reading-${key}-value"></output>
      </div>`);
  }
  for (const [group, items] of [['header-options', headerTools], ['note-options', noteTools]]) {
    for (const [id, label] of Object.entries(items)) {
      $(group).insertAdjacentHTML('beforeend', `<label><input type="checkbox" data-tool="${id}">${label}</label>`);
    }
  }
  const switches = dialog.querySelectorAll('[data-tool]');
  const sample = dialog.querySelector('.appearance-sample');
  const documentArea = document.querySelector('.document-content');
  const reviewArea = document.querySelector('.review-document');

  function render(options) {
    for (const id of tools) $(id).hidden = options.hidden.includes(id);
    for (const area of [$('note-body'), $('review-answer')]) {
      area.style.fontSize = options.size ? options.size + 'px' : '';
      area.style.lineHeight = options.spacing || '';
    }
    documentArea.style.maxWidth = options.width ? options.width + 'px' : '';
    reviewArea.style.width = options.width ? `min(100%, ${options.width}px)` : '';
  }

  function startPreview(options) {
    draft = { ...options };
    // Plain notes, small windows and the review page have different native sizes.
    render(draft);
    const reviewing = getView() === 'review';
    const body = $(reviewing ? 'review-answer' : 'note-body');
    const style = getComputedStyle(body);
    const size = parseFloat(style.fontSize);
    defaults = {
      size,
      spacing: body.textContent ? +(parseFloat(style.lineHeight) / size).toFixed(2) : 1.9,
      width: reviewing ? 880 : 820
    };
    preview();
  }

  function preview() {
    for (const input of switches) input.checked = !draft.hidden.includes(input.dataset.tool);
    for (const [key, { unit }] of Object.entries(ranges)) {
      const value = draft[key] ?? defaults[key];
      $('reading-' + key).value = value;
      const text = (key === 'spacing' ? value.toFixed(2) : value) + ' ' + unit;
      $('reading-' + key + '-value').value = text;
      $('reading-' + key).setAttribute('aria-valuetext', text);
    }
    sample.style.fontSize = (draft.size ?? defaults.size) + 'px';
    sample.style.lineHeight = draft.spacing ?? defaults.spacing;
    render(draft);
    if (progress) pane.scrollTop = progress * (pane.scrollHeight - pane.clientHeight);
  }

  $('appearance-button').addEventListener('click', () => {
    remember();
    pane = getView() === 'review' ? $('review-view') : document.querySelector('.reading-pane');
    originalTop = pane.scrollTop;
    progress = originalTop / Math.max(1, pane.scrollHeight - pane.clientHeight);
    startPreview(saved);
    dialog.showModal();
    dialog.querySelector('.appearance-content').scrollTop = 0;
  });
  dialog.addEventListener('input', ({ target }) => {
    if (target.type === 'range') draft[target.id.slice('reading-'.length)] = target.valueAsNumber;
    else if (target.dataset.tool) draft.hidden = [...switches].filter(input => !input.checked).map(input => input.dataset.tool);
    preview();
  });
  $('reset-appearance').addEventListener('click', () => startPreview(readAppearance(null)));
  for (const id of ['cancel-appearance', 'close-appearance']) $(id).addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    if (draft !== saved) {
      render(saved);
      pane.scrollTop = originalTop;
    }
    remember();
  });
  $('apply-appearance').addEventListener('click', () => {
    saved = draft;
    if ($('review-tab').hidden && getView() === 'review') setView('files');
    dialog.close();
    try {
      if (!storageKey) throw new Error();
      localStorage.setItem(storageKey, JSON.stringify(saved));
    } catch { notify('外观仅在本次打开时生效，本机未能保存设置。', true); }
  });

  function restore(directory) {
    storageKey = 'zhiyue.appearance.v1:' + directory;
    try { saved = readAppearance(localStorage.getItem(storageKey)); }
    catch { saved = readAppearance(null); }
    render(saved);
  }
  return { restore };
}
