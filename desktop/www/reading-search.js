import { searchRanges } from './search-utils.js';
import { parseNoteLinks } from './note-links.js';
import { renderRichBody, normalizeRichBody } from './rich-body.js';

export function createReadingSearch({ getCards = () => [], onOpenLink = () => {} } = {}) {
  const title = document.getElementById('note-title');
  const body = document.getElementById('note-body');
  const pane = document.querySelector('.reading-pane');
  const detail = document.getElementById('note-detail');
  const toolbar = document.querySelector('.reading-toolbar');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const limit = 500;
  const linkLimit = 2000;
  let rendered = null, marks = [], current = -1, total = 0;
  let parsedAnswer = null, parsed = null, linkTargets = new Map(), dismissed = false;
  let findOpen = false, composing = false, listHit = 0, quickQuery = '';
  const linkNotice = document.createElement('p');
  linkNotice.className = 'muted'; linkNotice.hidden = true;
  linkNotice.textContent = '链接较多，仅前 2,000 处支持跳转。';
  body.after(linkNotice);

  const bar = document.createElement('div');
  bar.className = 'reading-search'; bar.hidden = true;
  bar.setAttribute('role', 'group'); bar.setAttribute('aria-label', '笔记内搜索命中');
  const back = document.createElement('button');
  back.type = 'button'; back.className = 'quiet-button reading-search-back'; back.textContent = '← 结果';
  back.setAttribute('aria-label', '返回搜索结果');
  back.addEventListener('click', () => {
    document.getElementById('back-to-list').click();
    document.getElementById('search-input').focus({ preventScroll: true });
  });
  const count = document.createElement('span');
  const input = document.createElement('input');
  input.id = 'reading-find-input'; input.type = 'text'; input.maxLength = 1000;
  input.placeholder = '在本篇笔记内查找'; input.autocomplete = 'off'; input.hidden = true;
  input.setAttribute('aria-label', input.placeholder);
  count.className = 'reading-search-count';
  count.setAttribute('role', 'status'); count.setAttribute('aria-live', 'polite'); count.setAttribute('aria-atomic', 'true');
  const controls = document.createElement('div'); controls.className = 'reading-search-controls';
  function button(text, label, action) {
    const element = document.createElement('button');
    element.type = 'button'; element.className = 'quiet-button'; element.textContent = text;
    element.title = label; element.setAttribute('aria-label', label); element.addEventListener('click', action);
    controls.append(element); return element;
  }
  const previous = button('↑', '上一处命中（Shift+F3）', () => move(-1));
  const next = button('↓', '下一处命中（F3）', () => move(1));
  button('关闭', '关闭正文搜索高亮（Esc）', dismiss);
  const notice = document.createElement('span'); notice.className = 'reading-search-limit'; notice.hidden = true;
  bar.append(back, input, count, controls, notice);
  toolbar.after(bar);
  let toolbarHeight = 0;
  function measureToolbar() {
    const height = toolbar.getBoundingClientRect().height;
    // Hidden views report zero; keep the last visible height until they reopen.
    if (height > 0 && height !== toolbarHeight) {
      toolbarHeight = height;
      pane.style.setProperty('--reading-toolbar-height', `${height}px`);
    }
    return toolbarHeight;
  }
  new ResizeObserver(measureToolbar).observe(toolbar);
  measureToolbar();

  function select(index) {
    for (const mark of marks[current] || []) {
      mark.classList.remove('is-current');
      mark.removeAttribute('aria-current');
    }
    current = index;
    for (const mark of marks[current] || []) {
      mark.classList.add('is-current');
      mark.setAttribute('aria-current', 'true');
    }
    count.textContent = total ? `命中 ${current + 1} / ${total.toLocaleString('zh-CN')} 处` : findOpen && !input.value ? '' : '本文没有匹配内容';
    previous.disabled = next.disabled = marks.length < 2;
  }

  function jump(index) {
    if (!marks.length || detail.hidden || !pane.getClientRects().length) return false;
    select(index);
    const top = pane.scrollTop + marks[index][0].getBoundingClientRect().top - pane.getBoundingClientRect().top - measureToolbar() - bar.getBoundingClientRect().height - 16;
    pane.scrollTo({ top: Math.max(0, top), behavior: reducedMotion.matches ? 'auto' : 'smooth' });
    return true;
  }
  function move(direction) { if (marks.length) jump((current + direction + marks.length) % marks.length); }

  function removeHighlights() {
    if (marks.length) {
      for (const group of marks) for (const mark of group) mark.replaceWith(...mark.childNodes);
      title.normalize(); body.normalize();
    }
    marks = []; current = -1; total = 0;
  }
  function resetFind() {
    findOpen = false; composing = false; input.value = ''; input.hidden = true; back.hidden = false;
  }
  function clear() {
    resetFind(); removeHighlights(); quickQuery = ''; rendered = null; dismissed = false; bar.hidden = true;
  }
  function dismiss() {
    const restoreFocus = bar.contains(document.activeElement);
    const position = pane.scrollTop;
    if (findOpen) {
      resetFind();
      updateHighlights(listHit);
    } else {
      dismissed = true; removeHighlights(); bar.hidden = true;
    }
    pane.scrollTop = position;
    if (restoreFocus && title.getClientRects().length) title.focus({ preventScroll: true });
  }

  function renderPlainBody(text, links) {
    const fragment = document.createDocumentFragment();
    let cursor = 0;
    for (const link of links) {
      fragment.append(text.slice(cursor, link.start));
      const targetTitle = linkTargets.get(link.targetId);
      const element = document.createElement(targetTitle === null ? 'span' : 'a');
      element.className = targetTitle === null ? 'note-link-missing' : 'note-inline-link';
      element.title = targetTitle === null ? `目标笔记已不存在（#${link.targetId}）` : `打开笔记：${targetTitle}`;
      if (targetTitle !== null) { element.href = '#'; element.dataset.noteId = String(link.targetId); }
      element.textContent = text.slice(link.start, link.end); fragment.append(element); cursor = link.end;
    }
    fragment.append(text.slice(cursor));
    body.replaceChildren(fragment);
  }

  // Keep formatted nodes and links intact; one search hit can span several text styles.
  function highlight(element, query) {
    if (!query) return;
    let text = '';
    const runs = [];
    function collect(element) {
      if (element.nodeType === Node.TEXT_NODE) {
        runs.push({ node: element, start: text.length, end: text.length + element.data.length });
        text += element.data; return;
      }
      if (element.nodeType !== Node.ELEMENT_NODE) return;
      if (element.tagName === 'IMG' || element.tagName === 'BR') { text += '\n'; return; }
      if (element.classList.contains('ql-formula')) {
        const formula = '$' + element.dataset.value + '$';
        runs.push({ node: element, start: text.length, end: text.length + formula.length, formula: true });
        text += formula; return;
      }
      for (const child of element.childNodes) collect(child);
      if (/^(P|DIV|H[1-6]|LI|BLOCKQUOTE|PRE|TD)$/.test(element.tagName) && !text.endsWith('\n')) text += '\n';
    }
    for (const child of element.childNodes) collect(child);
    const result = searchRanges(text, query, limit - marks.length, { literal: findOpen });
    const groups = result.ranges.map(() => []);
    let rangeIndex = 0;
    for (const run of runs) {
      while (result.ranges[rangeIndex]?.end <= run.start) rangeIndex++;
      if (!result.ranges[rangeIndex] || result.ranges[rangeIndex].start >= run.end) continue;
      if (run.formula) {
        // Keep KaTeX markup intact even when the query matches part of the source.
        const mark = document.createElement('mark');
        mark.className = 'search-hit reading-search-hit';
        run.node.replaceWith(mark); mark.append(run.node);
        for (let i = rangeIndex; result.ranges[i]?.start < run.end; i++) groups[i].push(mark);
        continue;
      }
      const fragment = document.createDocumentFragment();
      let cursor = run.start;
      while (cursor < run.end) {
        while (result.ranges[rangeIndex]?.end <= cursor) rangeIndex++;
        const range = result.ranges[rangeIndex];
        if (!range || range.start >= run.end) { fragment.append(text.slice(cursor, run.end)); break; }
        if (cursor < range.start) { fragment.append(text.slice(cursor, range.start)); cursor = range.start; }
        const end = Math.min(run.end, range.end);
        const mark = document.createElement('mark');
        mark.className = 'search-hit reading-search-hit'; mark.textContent = text.slice(cursor, end);
        fragment.append(mark); groups[rangeIndex].push(mark); cursor = end;
      }
      run.node.replaceWith(fragment);
    }
    marks.push(...groups.filter(group => group.length));
    total += result.total;
  }

  function updateHighlights(index = 0) {
    const position = pane.scrollTop;
    removeHighlights();
    const query = findOpen ? input.value : dismissed ? '' : quickQuery || rendered.query;
    if (findOpen || quickQuery || rendered.field !== 'body') highlight(title, query);
    if (findOpen || quickQuery || rendered.field !== 'title') highlight(body, query);
    bar.hidden = !findOpen && !query;
    notice.hidden = total <= marks.length;
    notice.textContent = notice.hidden ? '' : `仅显示前 ${marks.length} 处，请缩小关键词范围。`;
    select(marks.length ? Math.min(Math.max(0, index), marks.length - 1) : -1);
    pane.scrollTop = position;
  }

  // A global search may span several keywords. Keep the folder list unfiltered.
  function showQuickHits(query) {
    if (!rendered) return;
    resetFind();
    quickQuery = query;
    dismissed = false;
    updateHighlights();
    if (query) jump(0);
  }
  function step(direction) {
    if (bar.hidden || !marks.length) return openFind();
    move(direction);
  }
  function openFind() {
    if (!rendered || detail.hidden || !pane.getClientRects().length) return false;
    if (!findOpen) {
      listHit = current; findOpen = true; input.hidden = false; back.hidden = true;
      updateHighlights();
    }
    input.focus({ preventScroll: true }); input.select();
    return true;
  }
  function find() {
    if (!findOpen || composing) return;
    updateHighlights(); jump(0);
  }
  input.addEventListener('compositionstart', () => { composing = true; });
  input.addEventListener('compositionend', () => { composing = false; find(); });
  input.addEventListener('input', event => { if (!event.isComposing) find(); });
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !composing && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault(); move(event.shiftKey ? -1 : 1);
    }
  });

  body.addEventListener('click', event => {
    const link = event.target.closest('a.note-inline-link');
    if (!link || !body.contains(link)) return;
    event.preventDefault();
    onOpenLink(Number(link.dataset.noteId));
  });

  function render(card, query, field = 'all') {
    const values = { id: card.id, question: String(card.question ?? ''), answer: String(card.answer ?? ''), richBody: card.richBody ?? null, query: String(query ?? '').trim(), field };
    if (parsedAnswer !== values.answer) { parsedAnswer = values.answer; parsed = parseNoteLinks(values.answer); }
    const rich = normalizeRichBody(values.richBody);
    const visibleLinks = parsed.links.slice(0, linkLimit);
    const targets = new Map(rich ? rich.ops.filter(op => op.attributes?.noteLink).map(op => [op.attributes.noteLink, null]) : visibleLinks.map(link => [link.targetId, null]));
    for (const target of getCards()) if (targets.has(target.id)) targets.set(target.id, String(target.question ?? ''));
    const unchanged = rendered && Object.keys(values).every(key => values[key] === rendered[key]);
    if (unchanged && targets.size === linkTargets.size && [...targets].every(([id, label]) => linkTargets.get(id) === label)) return;
    if (!unchanged) { dismissed = false; listHit = 0; }
    if (rendered?.id !== card.id || rendered?.query !== values.query) quickQuery = '';
    if (rendered?.id !== card.id) resetFind();
    const position = pane.scrollTop;
    linkTargets = targets;
    rendered = values; marks = []; current = -1; total = 0;
    title.textContent = values.question;
    if (!renderRichBody(body, values, { getNoteTitle: id => linkTargets.get(id) ?? null })) renderPlainBody(parsed.text, visibleLinks);
    linkNotice.hidden = Boolean(rich) || parsed.links.length <= linkLimit;
    updateHighlights();
    pane.scrollTop = position;
  }

  function jumpToFirst() {
    if (findOpen) return false;
    if (bar.hidden && rendered?.query) { dismissed = false; updateHighlights(); }
    return jump(0);
  }

  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || composing || event.keyCode === 229 || bar.hidden || detail.hidden || !pane.getClientRects().length || document.querySelector('dialog[open]')) return;
    if (findOpen && !pane.contains(event.target)) return;
    event.preventDefault(); dismiss();
  });
  return { render, jumpToFirst, clear, openFind, showQuickHits, step };
}
