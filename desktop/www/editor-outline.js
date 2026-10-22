export function createEditorOutline({ quill, dialog, fields, toolbar, canEdit = () => true }) {
  const listeners = new AbortController();
  const toggle = document.createElement('button');
  toggle.type = 'button'; toggle.id = 'editor-outline-toggle'; toggle.className = 'rich-tool editor-outline-toggle';
  toggle.setAttribute('aria-controls', 'editor-outline-panel'); toggle.setAttribute('aria-expanded', 'false');
  const label = document.createElement('span'); label.textContent = '大纲';
  const count = document.createElement('span'); count.className = 'editor-outline-count'; count.textContent = '0';
  toggle.append(label, count); toolbar.append(toggle);

  const panel = document.createElement('aside');
  panel.id = 'editor-outline-panel'; panel.className = 'editor-outline-panel'; panel.hidden = true;
  panel.setAttribute('aria-label', '笔记大纲');
  const heading = document.createElement('div'); heading.className = 'editor-outline-heading';
  const title = document.createElement('strong'); title.textContent = '笔记大纲';
  const caption = document.createElement('span'); caption.className = 'editor-outline-caption';
  const close = document.createElement('button');
  close.type = 'button'; close.className = 'editor-outline-close'; close.textContent = '×';
  close.title = '收起大纲'; close.setAttribute('aria-label', '收起大纲');
  heading.append(title, caption, close);
  const navigation = document.createElement('nav'); navigation.className = 'editor-outline-scroll';
  navigation.setAttribute('aria-label', '按标题跳转');
  const list = document.createElement('ol'); list.className = 'editor-outline-list';
  const empty = document.createElement('p'); empty.className = 'editor-outline-empty';
  empty.textContent = '还没有标题。把段落设为“标题一、二、三”，即可在这里快速跳转。';
  navigation.append(list, empty); panel.append(heading, navigation); dialog.append(panel);

  let entries = [], expanded = false, pending = 0, needsScan = true, destroyed = false, active = null, caretLocation = null;

  function highlight(entry) {
    if (active === entry) return;
    active?.button.removeAttribute('aria-current');
    active = entry;
    active?.button.setAttribute('aria-current', 'location');
  }

  function readingTop() {
    const viewport = fields.getBoundingClientRect();
    const bar = toolbar.closest('.rich-toolbar')?.getBoundingClientRect() || toolbar.getBoundingClientRect();
    return Math.max(viewport.top, bar.top <= viewport.top + 10 ? bar.bottom : viewport.top) + 14;
  }

  function highlightScroll() {
    const top = readingTop();
    let current = entries[0] || null;
    for (const entry of entries) {
      if (entry.line.domNode.getBoundingClientRect().top > top) break;
      current = entry;
    }
    highlight(current);
  }

  function highlightLocation() {
    // The last heading may never reach the toolbar because scrolling stops at the document bottom.
    if (caretLocation && entries.includes(caretLocation.entry) && caretLocation.scrollTop === fields.scrollTop) {
      highlight(caretLocation.entry);
    } else {
      caretLocation = null; highlightScroll();
    }
  }

  function position() {
    const area = fields.getBoundingClientRect();
    const bar = toolbar.closest('.rich-toolbar')?.getBoundingClientRect() || toolbar.getBoundingClientRect();
    const width = Math.max(0, Math.min(276, area.width - 24, innerWidth - 24));
    const left = Math.max(12, Math.min(area.right - width - 12, innerWidth - width - 12));
    const bottom = Math.min(innerHeight - 12, area.bottom - 10);
    const top = Math.min(Math.max(area.top + 10, bar.bottom + 8), Math.max(area.top + 10, bottom - 140));
    panel.style.left = `${left}px`; panel.style.top = `${Math.max(12, top)}px`;
    panel.style.width = `${width}px`; panel.style.maxHeight = `${Math.max(60, bottom - Math.max(12, top))}px`;
  }

  function navigate(entry) {
    if (!canEdit() || !quill.root.contains(entry.line.domNode)) return;
    const index = quill.getIndex(entry.line);
    quill.focus({ preventScroll: true });
    quill.setSelection(index, 0, 'user');
    const area = fields.getBoundingClientRect();
    const bar = toolbar.closest('.rich-toolbar')?.getBoundingClientRect() || toolbar.getBoundingClientRect();
    const inset = Math.max(0, bar.height) + 14;
    fields.scrollTop += entry.line.domNode.getBoundingClientRect().top - area.top - inset;
    caretLocation = { entry, scrollTop: fields.scrollTop };
    highlight(entry);
  }

  function scan() {
    const previous = new Map(entries.map(entry => [entry.line.domNode, entry]));
    const next = [];
    for (const line of quill.getLines(0, quill.getLength())) {
      const level = Number(line.formats().header);
      if (![1, 2, 3].includes(level)) continue;
      const text = line.domNode.textContent.trim() || '未命名标题';
      let entry = previous.get(line.domNode);
      if (!entry) {
        const item = document.createElement('li');
        const button = document.createElement('button'); button.type = 'button'; button.className = 'editor-outline-item';
        item.append(button); entry = { line, item, button };
        button.addEventListener('click', () => navigate(entry), { signal: listeners.signal });
      }
      entry.line = line; entry.item.dataset.level = String(level);
      if (entry.button.textContent !== text) entry.button.textContent = text;
      entry.button.title = `标题${level} · ${text}`; entry.button.disabled = !canEdit();
      next.push(entry);
    }
    if (entries.length !== next.length || entries.some((entry, index) => entry !== next[index])) {
      list.replaceChildren(...next.map(entry => entry.item));
      if (!next.includes(active)) highlight(null);
    }
    entries = next;
    count.textContent = String(entries.length); caption.textContent = `${entries.length} 个标题`;
    empty.hidden = entries.length > 0;
    toggle.disabled = !canEdit();
  }

  function tick() {
    pending = 0;
    if (destroyed) return;
    if (needsScan) { needsScan = false; scan(); }
    if (expanded && dialog.open) { position(); highlightLocation(); }
  }

  function queue() { if (!pending && !destroyed) pending = requestAnimationFrame(tick); }
  function refresh() { needsScan = true; queue(); }
  function setExpanded(value, returnFocus = false) {
    expanded = Boolean(value);
    panel.hidden = !expanded; toggle.setAttribute('aria-expanded', String(expanded));
    toggle.title = expanded ? '收起笔记大纲' : '展开笔记大纲';
    toggle.setAttribute('aria-label', toggle.title);
    if (expanded) { scan(); needsScan = false; position(); highlightLocation(); }
    else {
      caretLocation = null;
      if (returnFocus) toggle.focus({ preventScroll: true });
    }
  }

  function selectionChanged(range) {
    if (!expanded || !range || !quill.hasFocus()) return;
    let current = entries[0] || null;
    for (const entry of entries) {
      if (quill.getIndex(entry.line) > range.index) break;
      current = entry;
    }
    caretLocation = current ? { entry: current, scrollTop: fields.scrollTop } : null;
    highlight(current);
  }

  toggle.addEventListener('click', () => setExpanded(!expanded), { signal: listeners.signal });
  close.addEventListener('click', () => setExpanded(false, true), { signal: listeners.signal });
  function escape(event) {
    if (event.key !== 'Escape' || event.isComposing || !expanded) return;
    event.preventDefault(); event.stopPropagation(); setExpanded(false, true);
  }
  panel.addEventListener('keydown', escape, { signal: listeners.signal });
  toggle.addEventListener('keydown', escape, { signal: listeners.signal });
  fields.addEventListener('scroll', queue, { passive: true, signal: listeners.signal });
  dialog.addEventListener('close', () => setExpanded(false), { signal: listeners.signal });
  window.addEventListener('resize', queue, { signal: listeners.signal });
  const size = new ResizeObserver(queue); size.observe(fields); size.observe(toolbar);
  quill.on('selection-change', selectionChanged);
  setExpanded(false); refresh();

  return {
    refresh,
    reset() { setExpanded(false); highlight(null); refresh(); },
    getViewState() { return { expanded }; },
    restoreViewState(view) { setExpanded(view?.expanded === true); },
    destroy() {
      destroyed = true; cancelAnimationFrame(pending); listeners.abort(); size.disconnect();
      quill.off('selection-change', selectionChanged); toggle.remove(); panel.remove(); entries = [];
    }
  };
}
