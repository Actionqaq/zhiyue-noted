import { request } from './bridge.js';
import { matchesSearch } from './search-utils.js';

// Relationships stay staged until the note is saved, just like its cover.
export function createEditorRelations({ getCards, folderPath, onChange = () => {} }) {
  const root = document.createElement('section');
  root.className = 'editor-relations';
  root.setAttribute('aria-labelledby', 'editor-relations-heading');
  root.innerHTML = '<div class="editor-relations-heading"><h3 id="editor-relations-heading">相关笔记</h3><span id="editor-relations-count"></span></div><p class="muted">双向关联，与关系图同步；不改变分类或文件夹归属。</p><ul id="editor-relations-selected" class="editor-relations-list"></ul><label class="setting-field" for="editor-relations-search">添加关联<input id="editor-relations-search" type="search" placeholder="按标题或路径查找其他笔记" autocomplete="off"></label><ul id="editor-relations-candidates" class="editor-relations-list"></ul><p id="editor-relations-status" class="muted" role="status" aria-live="polite"></p><button id="editor-relations-retry" class="quiet-button" type="button" hidden>重新读取关联</button>';
  document.getElementById('editor-more').append(root);
  const $ = id => root.querySelector(`#${id}`);
  const search = $('editor-relations-search');
  const status = $('editor-relations-status');
  let noteId = null, selected = new Set(), baseline = new Set(), revision = 0, loading = null, available = false;
  function dirty() { return selected.size !== baseline.size || [...selected].some(id => !baseline.has(id)); }
  function row(card, removing) {
    const item = document.createElement('li');
    const text = document.createElement('span'); text.className = 'editor-relation-text';
    const title = document.createElement('span'); title.textContent = card.question;
    const path = document.createElement('small'); path.textContent = `${folderPath(card.chapterId)} · #${card.id}`;
    text.append(title, path);
    const button = document.createElement('button'); button.type = 'button'; button.className = 'quiet-button';
    button.textContent = removing ? '解除' : '添加';
    button.setAttribute('aria-label', `${removing ? '解除与' : '关联'} ${card.question}${removing ? ' 的关联' : ''}`);
    button.addEventListener('click', () => {
      if (!available) return;
      if (removing) selected.delete(card.id); else selected.add(card.id);
      render(); onChange(); search.focus({ preventScroll: true });
    });
    item.dataset.noteId = String(card.id); item.append(text, button); return item;
  }
  function render() {
    search.disabled = !available;
    const cards = getCards().filter(card => card.id !== noteId);
    const linked = cards.filter(card => selected.has(card.id));
    $('editor-relations-count').textContent = `${linked.length} 篇`;
    $('editor-relations-selected').replaceChildren(...linked.map(card => row(card, true)));
    const candidates = available ? cards.filter(card => !selected.has(card.id) && matchesSearch({ title: card.question, body: folderPath(card.chapterId) }, search.value)) : [];
    $('editor-relations-candidates').replaceChildren(...candidates.slice(0, 6).map(card => row(card, false)));
    if (!available) return;
    const hint = dirty() ? '关联有未保存的修改，点击“保存”后生效；这些修改不包含在文字草稿中。' : '关联随笔记一起保存。';
    status.textContent = hint + (candidates.length > 6 ? ` 匹配 ${candidates.length} 篇，显示前 6 篇，可继续输入缩小范围。` : search.value.trim() && !candidates.length ? ' 没有可添加的匹配笔记。' : '');
  }
  async function load(version) {
    available = !noteId; render();
    $('editor-relations-retry').hidden = true;
    if (!noteId) return;
    status.textContent = '正在读取关联…';
    try {
      const response = await request('/note-relations');
      if (!response.ok) throw new Error();
      const relations = await response.json();
      if (revision !== version) return;
      if (!Array.isArray(relations)) throw new Error();
      selected = new Set(relations.flatMap(link => link.sourceId === noteId ? [link.targetId] : link.targetId === noteId ? [link.sourceId] : []));
      baseline = new Set(selected); available = true; render();
    } catch {
      if (revision !== version) return;
      status.textContent = '关联读取失败，原有关系保留。可重试；仍可保存正文。';
      $('editor-relations-retry').hidden = false;
    }
  }
  search.addEventListener('input', render);
  search.addEventListener('keydown', event => { if (event.key === 'Enter') event.preventDefault(); });
  $('editor-relations-retry').addEventListener('click', () => { loading = load(++revision); });
  return {
    prepare(id) {
      noteId = id; selected = new Set(); baseline = new Set(); search.value = '';
      loading = load(++revision);
    },
    dirty,
    clear() { revision++; available = false; selected.clear(); baseline.clear(); },
    async save(id) {
      await loading;
      noteId = id;
      // A failed read never means "remove all". Untouched relationships are preserved.
      if (!available || !dirty()) return;
      const operations = [...[...baseline].filter(other => !selected.has(other)).map(other => [other, 'DELETE']),
        ...[...selected].filter(other => !baseline.has(other)).map(other => [other, 'PUT'])];
      for (const [other, method] of operations) {
        const response = await request(`/cards/${id}/relations/${other}`, { method });
        if (!response.ok) throw new Error('部分关联尚未保存，已完成的操作已保留。请重试保存剩余关联。');
        if (method === 'PUT') baseline.add(other); else baseline.delete(other);
      }
      render();
    }
  };
}
