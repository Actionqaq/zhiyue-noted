import { appendSearchHighlights, searchSnippet, searchTerms } from './search-utils.js';

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function symbol(kind) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.7');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const shapes = {
    search: ['M21 21l-5-5', 'M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0'],
    folder: ['M3 8V6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8Z', 'M3 9h18'],
    note: ['M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z', 'M14 3v6h6', 'M8 13h8M8 17h5']
  };
  for (const d of shapes[kind]) {
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

export function createGraphExplorer({ onQuery, onPick, onClosePreview, onOpenNote }) {
  const listeners = new AbortController();
  const listen = (target, name, callback) => target.addEventListener(name, callback, { signal: listeners.signal });
  const searchElement = element('div', 'graph-search');
  const searchField = element('label', 'graph-search-field');
  const searchLabel = element('span', 'sr-only', '查找文件夹或笔记');
  const input = element('input', 'graph-search-input');
  input.type = 'search';
  input.placeholder = '查找文件夹或笔记';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.maxLength = 1000;
  searchField.append(symbol('search'), searchLabel, input);
  const dropdown = element('div', 'graph-search-dropdown');
  dropdown.hidden = true;
  const status = element('p', 'graph-search-status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const results = element('ul', 'graph-search-results');
  results.setAttribute('aria-label', '关系图搜索结果');
  const filters = element('div', 'graph-search-filters');
  function filter(label, className, options) {
    const field = element('label', 'graph-search-filter');
    const select = element('select', className);
    select.setAttribute('aria-label', `关系图搜索${label}`);
    for (const [value, text] of options) select.add(new Option(text, value));
    field.append(element('span', '', label), select); filters.append(field);
    return select;
  }
  const kindFilter = filter('类型', 'graph-search-kind', [['all', '全部类型'], ['note', '笔记'], ['folder', '文件夹']]);
  const fieldFilter = filter('匹配位置', 'graph-search-match-field', [['all', '标题与正文'], ['title', '仅标题'], ['body', '仅正文']]);
  const categoryFilter = filter('分类', 'graph-search-category', [['', '全部分类']]);
  const filterActions = element('div', 'graph-search-filter-actions');
  const resetFilters = element('button', 'graph-search-reset', '重置筛选');
  resetFilters.type = 'button'; resetFilters.disabled = true;
  filterActions.append(resetFilters);
  dropdown.append(filters, filterActions, status, results);
  searchElement.append(searchField, dropdown);

  const previewElement = element('aside', 'graph-preview');
  previewElement.hidden = true;
  previewElement.setAttribute('aria-label', '关系图内容预览');
  const previewHeader = element('div', 'graph-preview-header');
  const previewType = element('span', 'graph-preview-type');
  const close = element('button', 'graph-preview-close', '×');
  close.type = 'button';
  close.setAttribute('aria-label', '关闭预览');
  close.title = '关闭预览';
  previewHeader.append(previewType, close);
  const previewScroll = element('div', 'graph-preview-scroll');
  const path = element('p', 'graph-preview-path');
  const title = element('h3', 'graph-preview-title');
  title.tabIndex = -1;
  const category = element('p', 'graph-preview-category');
  const body = element('div', 'graph-preview-body');
  const childrenSection = element('section', 'graph-preview-section');
  const relatedSection = element('section', 'graph-preview-section');
  previewScroll.append(path, title, category, body, childrenSection, relatedSection);
  const previewFooter = element('div', 'graph-preview-footer');
  const open = element('button', 'graph-preview-open', '打开全文');
  open.type = 'button';
  previewFooter.append(open);
  previewElement.append(previewHeader, previewScroll, previewFooter);

  let rows = [];
  let selectedIndex = -1;
  let previewKey = null;
  let resultButtons = [];
  let categoryValues = '';

  function searchOptions() { return { kind: kindFilter.value, field: fieldFilter.value, category: categoryFilter.value }; }
  function hasActiveFilters() { return kindFilter.value !== 'all' || fieldFilter.value !== 'all' || Boolean(categoryFilter.value); }
  function hasActiveSearch() { return searchTerms(input.value).length > 0 || hasActiveFilters(); }
  function queryChanged() {
    dropdown.hidden = false;
    resetFilters.disabled = !hasActiveFilters();
    onQuery(input.value, searchOptions());
  }

  function closeResults() {
    dropdown.hidden = true;
    selectedIndex = -1;
    for (const button of resultButtons) button.classList.remove('is-current');
  }

  function pick(key) {
    closeResults();
    onPick(key);
    if (!previewElement.hidden) title.focus({ preventScroll: true });
  }

  function selectResult(index, focus = false) {
    if (!resultButtons.length) return;
    selectedIndex = (index + resultButtons.length) % resultButtons.length;
    resultButtons.forEach((button, buttonIndex) => button.classList.toggle('is-current', buttonIndex === selectedIndex));
    const button = resultButtons[selectedIndex];
    button.scrollIntoView({ block: 'nearest' });
    if (focus) button.focus({ preventScroll: true });
  }

  function setResults(nextRows, total) {
    rows = nextRows;
    selectedIndex = -1;
    resultButtons = [];
    results.replaceChildren();
    const query = input.value.trim();
    resetFilters.disabled = !hasActiveFilters();
    if (!hasActiveSearch()) {
      status.textContent = '输入关键词或选择筛选。空格分词需同时命中，不区分大小写；文件夹匹配名称和简介。';
      return;
    }
    status.textContent = !total ? '没有找到匹配的文件夹或笔记' : total > rows.length
      ? `找到 ${total} 项，显示前 ${rows.length} 项。可继续输入缩小范围。`
      : `找到 ${total} 项 · 选择后定位，保留完整关系图`;
    for (const [index, row] of rows.entries()) {
      const item = element('li');
      const button = element('button', 'graph-search-result');
      button.type = 'button';
      button.dataset.nodeKey = row.key;
      const icon = element('span', `graph-explorer-icon is-${row.kind}`);
      icon.append(symbol(row.kind === 'folder' ? 'folder' : 'note'));
      const text = element('span', 'graph-explorer-item-text');
      const title = element('span', 'graph-explorer-item-title graph-search-result-title');
      appendSearchHighlights(title, row.label, fieldFilter.value === 'body' ? '' : query);
      text.append(title, element('span', 'graph-explorer-item-path', row.path));
      if (row.body) {
        const snippet = element('span', 'graph-search-result-snippet');
        const bodyQuery = fieldFilter.value === 'title' ? '' : query;
        snippet.append(document.createTextNode(row.kind === 'folder' ? '简介：' : '正文：'));
        appendSearchHighlights(snippet, searchSnippet(row.body, bodyQuery, 125), bodyQuery);
        text.append(snippet);
      }
      button.append(icon, text);
      button.title = `${row.label}\n${row.path}`;
      button.addEventListener('click', () => pick(row.key));
      button.addEventListener('focus', () => selectResult(index));
      item.append(button);
      results.append(item);
      resultButtons.push(button);
    }
  }

  function showCollection(section, heading, items, emptyText) {
    section.replaceChildren(element('h4', 'graph-preview-section-title', heading));
    if (!items.length) {
      section.append(element('p', 'graph-preview-empty', emptyText));
      return;
    }
    const list = element('ul', 'graph-preview-items');
    for (const item of items) {
      const row = element('li');
      const button = element('button', 'graph-preview-item');
      button.type = 'button';
      button.dataset.nodeKey = item.key;
      const icon = element('span', `graph-explorer-icon is-${item.kind || 'note'}`);
      icon.append(symbol(item.kind === 'folder' ? 'folder' : 'note'));
      const text = element('span', 'graph-explorer-item-text');
      text.append(element('span', 'graph-explorer-item-title', item.label), element('span', 'graph-explorer-item-path', item.path));
      button.append(icon, text);
      button.title = `${item.label}\n${item.path}`;
      button.addEventListener('click', () => pick(item.key));
      row.append(button);
      list.append(row);
    }
    section.append(list);
  }

  function showPreview(model) {
    if (!model) {
      previewElement.hidden = true;
      previewKey = null;
      return;
    }
    const changed = previewKey !== model.key;
    previewKey = model.key;
    const folder = model.kind === 'folder';
    previewElement.dataset.nodeKey = model.key;
    previewType.textContent = folder ? '文件夹概览' : '笔记预览';
    path.textContent = model.path;
    title.textContent = model.title;
    category.textContent = model.category ? `分类：${model.category}` : '';
    category.hidden = folder || !model.category;
    body.textContent = model.body || (folder ? '还没有文件夹简介。' : '这篇笔记还没有正文。');
    body.hidden = false;
    body.classList.toggle('is-folder-description', folder);
    childrenSection.hidden = !folder;
    relatedSection.hidden = folder;
    if (folder) {
      showCollection(childrenSection, `直接子项 · ${model.children.length}`, model.children, '文件夹里还没有子项。');
    } else if (model.relationsReady) {
      showCollection(relatedSection, `相关笔记 · ${model.related.length}`, model.related, '暂无相关笔记，可通过金色连接点建立关联。');
    } else {
      showCollection(relatedSection, '相关笔记', [], '关联数据尚未就绪。');
    }
    previewFooter.hidden = folder;
    previewElement.hidden = false;
    if (changed) previewScroll.scrollTop = 0;
  }

  listen(input, 'input', queryChanged);
  for (const select of [kindFilter, fieldFilter, categoryFilter]) listen(select, 'change', queryChanged);
  listen(resetFilters, 'click', () => {
    kindFilter.value = 'all'; fieldFilter.value = 'all'; categoryFilter.value = '';
    queryChanged();
    input.focus({ preventScroll: true });
  });
  listen(resetFilters, 'keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
  });
  listen(input, 'focus', () => { dropdown.hidden = false; });
  listen(searchElement, 'keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (results.contains(document.activeElement)) input.focus({ preventScroll: true });
      closeResults();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (event.target instanceof HTMLSelectElement || !hasActiveSearch() || !resultButtons.length) return;
      event.preventDefault();
      event.stopPropagation();
      dropdown.hidden = false;
      const index = selectedIndex < 0 ? (event.key === 'ArrowDown' ? 0 : resultButtons.length - 1)
        : selectedIndex + (event.key === 'ArrowDown' ? 1 : -1);
      selectResult(index, true);
    } else if (event.key === 'Enter' && event.target === input && hasActiveSearch() && rows.length) {
      event.preventDefault();
      event.stopPropagation();
      pick(rows[selectedIndex < 0 ? 0 : selectedIndex].key);
    }
  });
  listen(document, 'pointerdown', event => { if (!searchElement.contains(event.target)) closeResults(); });
  listen(document, 'focusin', event => { if (!searchElement.contains(event.target)) closeResults(); });
  listen(close, 'click', onClosePreview);
  listen(open, 'click', () => { if (previewKey) onOpenNote(previewKey); });
  listen(previewElement, 'keydown', event => {
    if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      event.stopPropagation();
      onClosePreview();
    }
  });

  return {
    searchElement, previewElement, setResults, showPreview, closeResults,
    setCategories(values) {
      const selected = categoryFilter.value;
      const categories = [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
      const missingCategory = selected && !categories.includes(selected) ? selected : '';
      const serialized = JSON.stringify([categories, missingCategory]);
      if (serialized === categoryValues) return;
      categoryValues = serialized;
      categoryFilter.replaceChildren(new Option('全部分类', ''), ...categories.map(category => new Option(category, category)));
      if (missingCategory) categoryFilter.add(new Option(`${selected}（暂无笔记）`, selected));
      categoryFilter.value = selected;
    },
    hasActiveSearch,
    focusSearch() {
      input.focus();
      input.select();
      dropdown.hidden = false;
    },
    clearSearch() {
      input.value = '';
      kindFilter.value = 'all'; fieldFilter.value = 'all'; categoryFilter.value = '';
      closeResults();
      onQuery('', searchOptions());
    },
    destroy() {
      listeners.abort();
      searchElement.remove();
      previewElement.remove();
    }
  };
}
