export function graphScopes(cards, chapters) {
  const roots = chapters.filter(folder => folder.parentId == null)
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.id - b.id);
  return [
    ...roots.map(folder => ({ key: `folder:${folder.id}`, label: folder.name })),
    { key: 'unfiled', label: '未归类' },
    { key: 'all', label: '全部内容（全局）' }
  ];
}

export function scopeForFolder(folderId, chapters) {
  if (folderId === 'all') return null;
  if (folderId == null) return 'unfiled';
  const byId = new Map(chapters.map(folder => [folder.id, folder]));
  const visited = new Set();
  let folder = byId.get(Number(folderId));
  while (folder && !visited.has(folder.id)) {
    if (folder.parentId == null) return `folder:${folder.id}`;
    visited.add(folder.id);
    folder = byId.get(folder.parentId);
  }
  return null;
}

export function scopedGraphData(scope, cards, chapters) {
  if (scope === 'all') return { cards, chapters };
  if (scope === 'unfiled') return { cards: cards.filter(card => card.chapterId == null), chapters: [] };
  const root = chapters.find(folder => folder.parentId == null && scope === `folder:${folder.id}`);
  if (!root) return { cards: [], chapters: [] };
  const children = new Map();
  for (const folder of chapters) {
    if (!children.has(folder.parentId)) children.set(folder.parentId, []);
    children.get(folder.parentId).push(folder.id);
  }
  const members = new Set([root.id]), pending = [root.id];
  for (let index = 0; index < pending.length; index++) {
    for (const id of children.get(pending[index]) || []) {
      if (!members.has(id)) { members.add(id); pending.push(id); }
    }
  }
  return {
    cards: cards.filter(card => members.has(card.chapterId)),
    chapters: chapters.filter(folder => members.has(folder.id))
  };
}
