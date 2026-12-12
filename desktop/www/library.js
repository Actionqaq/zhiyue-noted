import { appendSearchHighlights, searchRank, searchSnippet } from './search-utils.js';

const $ = id => document.getElementById(id);
export const collections = { all: '全部笔记', favorites: '我的收藏', recent: '最近打开' };

export function createLibrary({ getCards, noteText, folderPath, onOpen, onChange, notify }) {
  const dialog = $('quick-dialog'), input = $('quick-query'), list = $('quick-results');
  let key, favorites = new Set(), recent = [], matches = [], active = 0, composing = false, timer;
  function restore(directory) {
    key = 'zhiyue.library.v1:' + directory;
    try {
      const saved = JSON.parse(localStorage.getItem(key));
      if (Array.isArray(saved?.favorites)) favorites = new Set(saved.favorites.filter(Number.isSafeInteger));
      if (Array.isArray(saved?.recent)) recent = [...new Set(saved.recent.filter(Number.isSafeInteger))].slice(0, 30);
    } catch { /* A damaged preference must not block access to notes. */ }
    refresh();
  }
  function remember() {
    if (!key) return;
    try { localStorage.setItem(key, JSON.stringify({ favorites: [...favorites], recent })); }
    catch { notify('本机未能记住收藏和阅读历史。笔记内容不受影响。', true); }
  }
  function visit(id) {
    if (recent[0] === id) return;
    recent = [id, ...recent.filter(item => item !== id)].slice(0, 30);
    remember();
  }
  function toggle(id) {
    if (favorites.has(id)) favorites.delete(id); else favorites.add(id);
    remember();
    onChange();
  }
  function cardsFor(name) {
    const cards = getCards();
    if (name === 'favorites') return cards.filter(card => favorites.has(card.id));
    const byId = new Map(cards.map(card => [card.id, card]));
    return recent.map(id => byId.get(id)).filter(Boolean);
  }
  function refresh(scope, selected) {
    for (const name of ['favorites', 'recent']) {
      $(name).classList.toggle('selected', scope === name);
      $(name).setAttribute('aria-pressed', String(scope === name));
      $(name + '-count').textContent = cardsFor(name).length;
    }
    const button = $('favorite-note'), marked = favorites.has(selected);
    button.setAttribute('aria-pressed', String(marked));
    button.textContent = marked ? '★ 已收藏' : '☆ 收藏';
    button.title = marked ? '取消收藏' : '收藏这篇笔记';
  }
  function activate(index) {
    list.children[active]?.setAttribute('aria-selected', 'false');
    active = index;
    const option = list.children[active];
    if (!option) { input.removeAttribute('aria-activedescendant'); return; }
    input.setAttribute('aria-activedescendant', option.id);
    option.setAttribute('aria-selected', 'true');
    option.scrollIntoView({ block: 'nearest' });
  }
  let renderedQuery = '';
  function open(index) {
    const card = matches[index];
    if (!card) return;
    dialog.close();
    onOpen(card.id, renderedQuery);
  }
  function render() {
    clearTimeout(timer); timer = null;
    const query = input.value.trim(), all = getCards();
    renderedQuery = query;
    const history = new Map(recent.map((id, i) => [id, i]));
    const priority = card => history.get(card.id) ?? (favorites.has(card.id) ? 30 : 31);
    const result = all.map(card => ({ card, rank: query ? searchRank({ title: card.question, body: noteText(card) }, query) : 0 }))
      .filter(entry => entry.rank !== null)
      .sort((a, b) => a.rank - b.rank || priority(a.card) - priority(b.card) || b.card.id - a.card.id);
    matches = result.slice(0, 30).map(item => item.card);
    $('quick-summary').textContent = !all.length ? '知识库还是空的，按 Ctrl + N 新建笔记。'
      : !query ? '最近打开和收藏的笔记优先' : !matches.length ? '没有匹配的笔记，试试更短的关键词。'
      : '找到 ' + result.length + ' 篇' + (result.length > 30 ? '，显示前 30 篇' : '');
    list.replaceChildren();
    matches.forEach((card, index) => {
      const button = document.createElement('button');
      button.type = 'button'; button.id = 'quick-result-' + index; button.tabIndex = -1;
      button.setAttribute('role', 'option');
      const title = document.createElement('strong'), path = document.createElement('small');
      appendSearchHighlights(title, card.question, query);
      path.textContent = (favorites.has(card.id) ? '★  ' : '') + folderPath(card.chapterId);
      button.append(title, path);
      if (query) {
        const snippet = document.createElement('span');
        appendSearchHighlights(snippet, searchSnippet(noteText(card), query), query);
        button.append(snippet);
      }
      button.addEventListener('click', () => open(index));
      list.append(button);
    });
    list.scrollTop = 0;
    activate(0);
  }
  function show(query = '') {
    if (dialog.open) return;
    input.value = query; composing = false;
    dialog.showModal(); render(); input.focus(); input.select();
  }
  $('quick-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => clearTimeout(timer));
  input.addEventListener('compositionstart', () => { composing = true; clearTimeout(timer); });
  input.addEventListener('compositionend', () => { composing = false; render(); });
  input.addEventListener('input', event => {
    if (composing || event.isComposing) return;
    clearTimeout(timer); timer = setTimeout(() => { timer = null; render(); }, 90);
  });
  input.addEventListener('keydown', event => {
    if (composing || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') { event.preventDefault(); dialog.close(); return; }
    if (!['Enter', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    if (timer) { render(); timer = null; }
    if (event.key === 'Enter') open(active);
    else if (matches.length) activate((active + (event.key === 'ArrowUp' ? -1 : 1) + matches.length) % matches.length);
  });
  return { restore, visit, toggle, cardsFor, refresh, show, isFavorite: id => favorites.has(id) };
}
