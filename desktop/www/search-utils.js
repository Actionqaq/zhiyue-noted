function normalizeWidth(value) {
  return value.replace(/[\uFF01-\uFF5E\u3000]/gu, character => character === '\u3000' ? ' ' : String.fromCharCode(character.charCodeAt(0) - 0xFEE0));
}

function fold(value) { return normalizeWidth(String(value ?? '')).toLowerCase(); }

export function searchTerms(query) {
  const terms = [];
  // An unfinished quote remains a phrase while the user is still typing.
  for (const match of fold(query).matchAll(/"([^"]*)(?:"|$)|“([^”]*)(?:”|$)|([^\s"“”]+)/gu)) {
    const term = (match[1] ?? match[2] ?? match[3]).trim();
    if (term) terms.push(term);
  }
  return [...new Set(terms)];
}

export function searchRank({ title = '', body = '' }, query, field = 'all') {
  const terms = searchTerms(query);
  if (!terms.length) return 0;
  const titleAllowed = field !== 'body', bodyAllowed = field !== 'title';
  const titleText = titleAllowed ? fold(title) : '';
  const inTitle = terms.map(term => titleAllowed && titleText.includes(term));
  if (inTitle.every(Boolean)) {
    const phrase = terms.join(' '), trimmedTitle = titleText.trim();
    return trimmedTitle === phrase ? 0 : trimmedTitle.startsWith(phrase) ? 1 : 2;
  }
  if (!bodyAllowed) return null;
  const bodyText = fold(body);
  if (!terms.every((term, index) => inTitle[index] || bodyText.includes(term))) return null;
  return inTitle.some(Boolean) ? 3 : 4;
}

export function matchesSearch(text, query, field = 'all') {
  return searchRank(text, query, field) !== null;
}

function foldedOffsets(value) {
  const width = normalizeWidth(value), text = width.toLowerCase();
  if (text.length === value.length) return { text };
  // Width folding is length-preserving; Unicode lowercasing can expand a character (e.g. İ).
  const starts = new Uint32Array(text.length), ends = new Uint32Array(text.length);
  let original = 0, normalized = 0;
  for (const character of width) {
    const length = character.toLowerCase().length;
    for (let index = 0; index < length; index++) { starts[normalized] = original; ends[normalized++] = original + character.length; }
    original += character.length;
  }
  return { text, starts, ends };
}

function pushMatch(heap, match) {
  let index = heap.length;
  heap.push(match);
  while (index > 0) {
    const parent = (index - 1) >> 1;
    if (heap[parent].index <= match.index) break;
    heap[index] = heap[parent]; index = parent;
  }
  heap[index] = match;
}

function pullMatch(heap) {
  const first = heap[0], last = heap.pop();
  if (heap.length) {
    let index = 0;
    while (index * 2 + 1 < heap.length) {
      let child = index * 2 + 1;
      if (child + 1 < heap.length && heap[child + 1].index < heap[child].index) child++;
      if (heap[child].index >= last.index) break;
      heap[index] = heap[child]; index = child;
    }
    heap[index] = last;
  }
  return first;
}

export function searchRanges(text, query, limit = 500, { literal = false } = {}) {
  const value = String(text ?? ''), terms = literal && query ? [fold(query)] : searchTerms(query), ranges = [];
  if (!value.length || !terms.length) return { ranges, total: 0 };
  const folded = foldedOffsets(value), heap = [];
  const maximum = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 500;
  for (const term of terms) {
    const index = folded.text.indexOf(term);
    if (index !== -1) pushMatch(heap, { term, index });
  }
  let total = 0, start = -1, end = -1;
  function finishRange() {
    if (start === -1) return;
    total++;
    if (ranges.length < maximum) ranges.push({ start, end });
  }
  // Merge ordered match streams, retaining only the requested ranges rather than every hit.
  while (heap.length) {
    const match = pullMatch(heap), normalizedEnd = match.index + match.term.length;
    const nextStart = folded.starts ? folded.starts[match.index] : match.index;
    const nextEnd = folded.ends ? folded.ends[normalizedEnd - 1] : normalizedEnd;
    if (start !== -1 && nextStart < end) end = Math.max(end, nextEnd);
    else { finishRange(); start = nextStart; end = nextEnd; }
    match.index = folded.text.indexOf(match.term, literal ? normalizedEnd : match.index + 1);
    if (match.index !== -1) pushMatch(heap, match);
  }
  finishRange();
  return { ranges, total };
}

export function appendSearchHighlights(target, text, query, className = 'search-hit') {
  const value = String(text ?? ''), { ranges } = searchRanges(value, query);
  let cursor = 0;
  for (const { start, end } of ranges) {
    if (start > cursor) target.append(document.createTextNode(value.slice(cursor, start)));
    const mark = document.createElement('mark');
    mark.className = className; mark.textContent = value.slice(start, end);
    target.append(mark); cursor = end;
  }
  if (cursor < value.length) target.append(document.createTextNode(value.slice(cursor)));
}

export function searchSnippet(text, query, maxLength = 140) {
  const value = String(text ?? ''), folded = foldedOffsets(value);
  const hits = searchTerms(query).map(term => folded.text.indexOf(term)).filter(index => index >= 0);
  const first = hits.length ? Math.min(...hits) : -1;
  let start = first === -1 ? 0 : Math.max(0, (folded.starts ? folded.starts[first] : first) - 18);
  let end = Math.min(value.length, start + maxLength);
  if (start > 0 && /[\uDC00-\uDFFF]/u.test(value[start])) start--;
  if (end < value.length && /[\uDC00-\uDFFF]/u.test(value[end])) end++;
  return (start ? '…' : '') + value.slice(start, end) + (end < value.length ? '…' : '');
}
