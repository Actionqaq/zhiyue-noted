function createMenu({ parent, label, className, canEdit, onCapture }) {
  const trigger = document.createElement('button');
  trigger.type = 'button'; trigger.className = `rich-tool editor-format-trigger ${className}`;
  trigger.setAttribute('aria-label', label); trigger.setAttribute('aria-haspopup', 'menu'); trigger.setAttribute('aria-expanded', 'false');
  const panel = document.createElement('div'); panel.className = `editor-format-menu ${className}-menu`;
  panel.setAttribute('popover', 'auto'); panel.setAttribute('role', 'menu'); panel.setAttribute('aria-label', label);
  parent.append(trigger, panel);
  const fields = parent.closest('#editor-fields');
  function position() {
    if (!panel.matches(':popover-open')) return;
    const anchor = trigger.getBoundingClientRect(), size = panel.getBoundingClientRect();
    const area = fields.getBoundingClientRect();
    const left = Math.max(8, Math.min(anchor.left, innerWidth - size.width - 8));
    const below = anchor.bottom + 7;
    const top = below + size.height <= Math.min(innerHeight - 12, area.bottom) ? below : Math.max(8, anchor.top - size.height - 7);
    panel.style.left = `${left}px`; panel.style.top = `${top}px`;
  }
  function close(returnFocus = false) {
    if (panel.matches(':popover-open')) panel.hidePopover();
    if (returnFocus) trigger.focus({ preventScroll: true });
  }
  trigger.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    onCapture(); event.preventDefault();
  });
  trigger.addEventListener('click', event => {
    if (!canEdit()) return;
    if (panel.matches(':popover-open')) close();
    else {
      onCapture(); panel.showPopover(); position();
      if (event.detail === 0) (panel.querySelector('[aria-checked="true"]') || panel.querySelector('button'))?.focus();
    }
  });
  panel.addEventListener('pointerdown', event => {
    if (event.target.closest('button')) event.preventDefault();
  });
  panel.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); }
    else if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      const items = Array.from(panel.querySelectorAll('button:not(:disabled)'));
      if (!items.length) return;
      event.preventDefault();
      const index = items.indexOf(document.activeElement);
      const target = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
        : (index + (['ArrowUp', 'ArrowLeft'].includes(event.key) ? -1 : 1) + items.length) % items.length;
      items[target].focus();
    }
  });
  panel.addEventListener('toggle', () => trigger.setAttribute('aria-expanded', String(panel.matches(':popover-open'))));
  fields.addEventListener('scroll', () => close(), { passive: true });
  window.addEventListener('resize', () => close());
  parent.closest('dialog').addEventListener('close', () => close());
  return { trigger, panel, close, refresh() { trigger.disabled = !canEdit(); if (!canEdit()) close(); } };
}

export function createHeadingPicker({ parent, canEdit, onCapture, onChange }) {
  const menu = createMenu({ parent, label: '段落样式', className: 'editor-heading-picker', canEdit, onCapture });
  menu.trigger.id = 'editor-heading-picker';
  const labels = new Map([['', '正文'], ['1', '标题一'], ['2', '标题二'], ['3', '标题三']]);
  const caption = document.createElement('span'); menu.trigger.append(caption);
  for (const [value, label] of labels) {
    const item = document.createElement('button'); item.type = 'button'; item.className = 'editor-heading-option'; item.dataset.level = value;
    item.setAttribute('role', 'menuitemradio'); item.setAttribute('aria-checked', 'false');
    const preview = document.createElement('span'); preview.className = 'editor-heading-preview'; preview.textContent = label;
    const hint = document.createElement('small'); hint.textContent = value ? `H${value}` : '普通段落';
    item.append(preview, hint); menu.panel.append(item);
    item.addEventListener('click', () => { if (!canEdit()) return; menu.close(); onChange(value); });
  }
  return { reset: menu.close, setValue(value) {
    const key = labels.has(String(value)) ? String(value) : '';
    caption.textContent = labels.get(key); menu.trigger.dataset.level = key;
    for (const item of menu.panel.querySelectorAll('[data-level]')) item.setAttribute('aria-checked', String(item.dataset.level === key));
    menu.refresh();
  } };
}

export function createColorPicker({ parent, label, text, initial, background = false, canEdit, onCapture, onChange }) {
  const menu = createMenu({ parent, label, className: background ? 'editor-highlight-picker' : 'editor-color-picker', canEdit, onCapture });
  const mark = document.createElement('span'); mark.className = 'editor-color-mark'; mark.textContent = text;
  menu.trigger.append(mark); menu.trigger.title = label;
  menu.panel.classList.add('editor-color-palette');
  const heading = document.createElement('p'); heading.className = 'editor-palette-label'; heading.textContent = label;
  const grid = document.createElement('div'); grid.className = 'editor-color-grid';
  const palette = background
    ? [['#f5df97', '浅黄'], ['#cce7ce', '浅绿'], ['#cce3f5', '浅蓝'], ['#ddd3ef', '浅紫'], ['#f5cddd', '浅粉'], ['#e2e7e4', '浅灰']]
    : [['#263d31', '墨绿'], ['#2d674a', '绿色'], ['#2367a5', '蓝色'], ['#8057ac', '紫色'], ['#b14467', '玫红'], ['#a65e25', '棕色']];
  for (const [color, name] of palette) {
    const item = document.createElement('button'); item.type = 'button'; item.className = 'editor-color-swatch'; item.dataset.color = color;
    item.style.setProperty('--swatch', color); item.setAttribute('aria-label', `${label}：${name}`); item.title = name;
    item.setAttribute('role', 'menuitemradio'); item.setAttribute('aria-checked', 'false');
    item.addEventListener('click', () => { if (!canEdit()) return; menu.close(); onChange(color); }); grid.append(item);
  }
  const reset = document.createElement('button'); reset.type = 'button'; reset.className = 'editor-color-reset'; reset.setAttribute('role', 'menuitem');
  reset.textContent = background ? '无底色' : '默认文字颜色';
  reset.addEventListener('click', () => { if (!canEdit()) return; menu.close(); onChange(false); });
  const custom = document.createElement('label'); custom.className = 'editor-custom-color'; custom.append('自定义颜色');
  const input = document.createElement('input'); input.type = 'color'; input.value = initial; input.setAttribute('aria-label', `自定义${label}`);
  input.addEventListener('pointerdown', onCapture);
  input.addEventListener('input', () => { if (canEdit()) onChange(input.value); });
  input.addEventListener('change', () => menu.close());
  custom.append(input); menu.panel.append(heading, grid, reset, custom);
  return { reset: menu.close, setValue(value) {
    const valid = typeof value === 'string' && /^#[a-f0-9]{6}$/i.test(value);
    if (valid) input.value = value;
    mark.style.setProperty('--chosen-color', valid ? value : 'currentColor');
    mark.classList.toggle('has-background', background && valid);
    if (background) mark.style.setProperty('--chosen-background', valid ? value : 'transparent');
    for (const item of grid.children) item.setAttribute('aria-checked', String(valid && item.dataset.color === value.toLowerCase()));
    menu.trigger.title = valid ? `${label}：${value}` : `${label}：默认`;
    menu.refresh();
  } };
}
