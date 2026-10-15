export function searchTerms(query) {
  return [...new Set(String(query ?? '').trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean))];
}

export function searchRank({ title = '', body = '' }, query, field = 'all') {
  const terms = searchTerms(query);
  if (!terms.length) return 0;
  const titleText = String(title).toLocaleLowerCase(), bodyText = String(body).toLocaleLowerCase();
  const titleAllowed = field !== 'body', bodyAllowed = field !== 'title';
  if (!terms.every(term => titleAllowed && titleText.includes(term) || bodyAllowed && bodyText.includes(term))) return null;
  if (titleAllowed && terms.every(term => titleText.includes(term))) return 0;
  return titleAllowed && terms.some(term => titleText.includes(term)) ? 1 : 2;
}

export function matchesSearch(text, query, field = 'all') {
  return searchRank(text, query, field) !== null;
}

export function appendSearchHighlights(target, text, query, className = 'search-hit') {
  const value = String(text ?? ''), folded = value.toLocaleLowerCase(), ranges = [];
  for (const term of searchTerms(query)) {
    for (let start = folded.indexOf(term); start !== -1; start = folded.indexOf(term, start + Math.max(1, term.length))) {
      ranges.push({ start, end: start + term.length });
    }
  }
  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged = [];
  for (const range of ranges) {
    const previous = merged[merged.length - 1];
    if (previous && range.start <= previous.end) previous.end = Math.max(previous.end, range.end);
    else merged.push({ ...range });
  }
  let cursor = 0;
  for (const { start, end } of merged) {
    if (start > cursor) target.append(document.createTextNode(value.slice(cursor, start)));
    const mark = document.createElement('mark');
    mark.className = className; mark.textContent = value.slice(start, end);
    target.append(mark); cursor = end;
  }
  if (cursor < value.length) target.append(document.createTextNode(value.slice(cursor)));
}

export function searchSnippet(text, query, maxLength = 140) {
  const value = String(text ?? ''), folded = value.toLocaleLowerCase();
  const hits = searchTerms(query).map(term => folded.indexOf(term)).filter(index => index >= 0);
  let start = hits.length ? Math.max(0, Math.min(...hits) - 18) : 0;
  let end = Math.min(value.length, start + maxLength);
  if (start > 0 && /[\uDC00-\uDFFF]/u.test(value[start])) start--;
  if (end < value.length && /[\uDC00-\uDFFF]/u.test(value[end])) end++;
  return (start ? '…' : '') + value.slice(start, end) + (end < value.length ? '…' : '');
}
