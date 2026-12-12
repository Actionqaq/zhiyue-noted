import { createNoteLink, parseNoteLinks } from './note-links.js';
import { normalizeImageAttributes, applyImageLayout, observeImageLayout } from './image-layout.js';

export const BODY_IMAGE_ORIGIN = 'https://assets.study.local/';
export const BODY_IMAGE_ID = /^body-[a-f0-9]{32}\.(?:png|jpg)$/;
const sizes = new Set(['14px', '16px', '20px', '24px', '32px']);
const color = /^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/i;
const attributeNames = ['bold', 'italic', 'underline', 'strike', 'code', 'color', 'background', 'size', 'noteLink', 'header', 'list', 'align', 'blockquote', 'code-block', 'table'];
const imageLayoutObservers = new WeakMap();

export function validFormula(value) {
  return typeof value === 'string' && value.length <= 2048 && Boolean(value.trim()) && !/[\x00-\x1f\u2028\u2029]/u.test(value);
}

export function renderFormula(element, value) {
  try {
    window.katex.render(value, element, { trust: false, throwOnError: true, maxSize: 20, maxExpand: 200, strict: 'ignore' });
    return true;
  } catch {
    element.textContent = '$' + value + '$';
    return false;
  }
}

function attributesOf(value, image = false) {
  if (image) return normalizeImageAttributes(value);
  const result = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  for (const name of attributeNames) {
    const item = value[name];
    if (['bold', 'italic', 'underline', 'strike', 'code', 'blockquote', 'code-block'].includes(name)) {
      if (item === true || name === 'code-block' && item === 'plain') result[name] = true;
    } else if ((name === 'color' || name === 'background') && typeof item === 'string' && color.test(item)) result[name] = item.length === 4 ? '#' + [...item.slice(1).toLowerCase()].map(character => character + character).join('') : item.toLowerCase();
    else if (name === 'size' && sizes.has(item)) result.size = item;
    else if (name === 'noteLink' && Number.isSafeInteger(item) && item > 0) result.noteLink = item;
    else if (name === 'header' && [1, 2, 3].includes(item)) result.header = item;
    else if (name === 'list' && ['ordered', 'bullet'].includes(item)) result.list = item;
    else if (name === 'table' && typeof item === 'string' && /^row-[a-z0-9]{1,32}$/.test(item)) result.table = item;
    else if (name === 'align' && ['center', 'right', 'justify'].includes(item)) result.align = item;
  }
  return result;
}

// Stored data is a small allowlisted Delta, never executable HTML or remote image URLs.
export function normalizeRichBody(value, { enforceLimits = true } = {}) {
  try {
    if (!value) return null;
    if (enforceLimits && typeof value === 'string' && new TextEncoder().encode(value).length > 4 * 1024 * 1024) return null;
    const document = typeof value === 'string' ? JSON.parse(value) : value;
    if (!document || !Array.isArray(document.ops) || enforceLimits && document.ops.length > 20000) return null;
    const ops = [];
    let rowId = null, rows = 0, columns = 0, protectedInline = false;
    for (const input of document.ops) {
      if (!input || typeof input !== 'object' || Array.isArray(input) || 'delete' in input || 'retain' in input) return null;
      const insert = input.insert, text = typeof insert === 'string';
      if (!text && (!insert || typeof insert !== 'object' || Array.isArray(insert) || Object.keys(insert).length !== 1)) return null;
      if (text && !insert.length) continue;
      const formula = !text && validFormula(insert.formula);
      if (!text && !formula && !(typeof insert.image === 'string' && BODY_IMAGE_ID.test(insert.image))) return null;
      const attributes = formula ? {} : attributesOf(input.attributes, !text);
      if (attributes['code-block'] && protectedInline) return null;
      if (attributes.table || attributes['code-block']) {
        if (!text || /[^\n]/.test(insert) || Object.keys(attributes).some(key => key !== 'align' && key !== (attributes.table ? 'table' : 'code-block'))) return null;
        if (attributes.table) {
          if (rowId !== attributes.table) { rowId = attributes.table; rows++; columns = 0; }
          columns += insert.length;
          if (enforceLimits && (rows > 512 || columns > 64)) return null;
        }
      }
      if (text && insert.includes('\n')) {
        if (!attributes.table) { rowId = null; rows = 0; }
        protectedInline = attributes.noteLink && !insert.endsWith('\n');
      } else if (!text || attributes.noteLink) protectedInline = true;
      const op = { insert: text ? insert : { ...insert } };
      if (Object.keys(attributes).length) op.attributes = attributes;
      const previous = ops[ops.length - 1];
      if (text && typeof previous?.insert === 'string' && JSON.stringify(previous.attributes) === JSON.stringify(op.attributes)) previous.insert += op.insert;
      else ops.push(op);
    }
    if (!ops.length || typeof ops[ops.length - 1].insert !== 'string' || !ops[ops.length - 1].insert.endsWith('\n')) ops.push({ insert: '\n' });
    if (enforceLimits && ops.length > 20000) return null;
    const result = { ops };
    return !enforceLimits || new TextEncoder().encode(JSON.stringify(result)).length <= 4 * 1024 * 1024 ? result : null;
  } catch { return null; }
}

export function legacyToDelta(answer) {
  const parsed = parseNoteLinks(String(answer ?? '').replace(/\r\n?/g, '\n'));
  const ops = [];
  let cursor = 0;
  for (const link of parsed.links) {
    if (link.start > cursor) ops.push({ insert: parsed.text.slice(cursor, link.start) });
    ops.push({ insert: link.label, attributes: { noteLink: link.targetId } });
    cursor = link.end;
  }
  if (cursor < parsed.text.length) ops.push({ insert: parsed.text.slice(cursor) });
  // The last newline belongs to Quill; retain any newlines that belonged to the old note.
  ops.push({ insert: '\n' });
  return normalizeRichBody({ ops }, { enforceLimits: false });
}

const projection = insert => typeof insert === 'string' ? insert : insert.formula ? '$' + insert.formula + '$' : '[图片]';

export function richBodyToAnswer(value) {
  const document = normalizeRichBody(value, { enforceLimits: false });
  if (!document) return '';
  let result = '', pending = '', target = null;
  function flush() {
    if (pending) result += target && pending.trim() ? createNoteLink(pending, target) : pending;
    pending = ''; target = null;
  }
  for (const op of document.ops) {
    if (typeof op.insert !== 'string') { flush(); result += projection(op.insert); continue; }
    const segments = op.insert.split('\n');
    for (let index = 0; index < segments.length; index++) {
      const id = op.attributes?.noteLink ?? null;
      if (id !== target) flush();
      target = id; pending += segments[index];
      if (index < segments.length - 1) { flush(); result += '\n'; }
    }
  }
  flush();
  return result.endsWith('\n') ? result.slice(0, -1) : result;
}

export function richBodyToText(value) {
  const rich = normalizeRichBody(value, { enforceLimits: false });
  if (!rich) return '';
  const text = rich.ops.map(op => projection(op.insert)).join('');
  return text.endsWith('\n') ? text.slice(0, -1) : text;
}

export function renderRichBody(container, note, { getNoteTitle = () => undefined } = {}) {
  imageLayoutObservers.get(container)?.destroy();
  imageLayoutObservers.delete(container);
  const rich = normalizeRichBody(note?.richBody);
  container.classList.toggle('rich-body', Boolean(rich));
  if (!rich) return false;
  const fragment = document.createDocumentFragment();
  let line = [], list = null, listKind = null, table = null, row = null, rowId = null, code = null;
  function inline(text, attributes = {}) {
    let element = document.createTextNode(text);
    for (const [name, tag] of [['code', 'code'], ['bold', 'strong'], ['italic', 'em'], ['underline', 'u'], ['strike', 's']]) {
      if (attributes[name]) { const wrapper = document.createElement(tag); wrapper.append(element); element = wrapper; }
    }
    if (attributes.color || attributes.background || attributes.size) {
      const span = document.createElement('span');
      if (attributes.color) span.style.color = attributes.color;
      if (attributes.background) span.style.backgroundColor = attributes.background;
      if (attributes.size) span.style.fontSize = attributes.size;
      span.append(element); element = span;
    }
    if (attributes.noteLink) {
      const title = getNoteTitle(attributes.noteLink);
      const link = document.createElement(title === null ? 'span' : 'a');
      link.className = title === null ? 'note-link-missing' : 'note-inline-link';
      link.title = title === null ? `目标笔记已不存在（#${attributes.noteLink}）` : `打开笔记：${title ?? text}`;
      if (title !== null) { link.href = '#'; link.dataset.noteId = String(attributes.noteLink); }
      link.append(element); element = link;
    }
    return element;
  }
  function finishLine(attributes = {}) {
    const kind = attributes.list;
    const isCode = attributes['code-block'];
    const block = document.createElement(attributes.table ? 'td' : isCode ? 'div' : kind ? 'li' : attributes.header ? `h${attributes.header}` : attributes.blockquote ? 'blockquote' : 'p');
    if (attributes.align) block.style.textAlign = attributes.align;
    block.append(...line);
    if (!line.length) block.append(document.createElement('br'));
    if (!attributes.table) { table = null; rowId = null; }
    if (!isCode) code = null;
    if (!kind) { list = null; listKind = null; }
    if (attributes.table) {
      if (!table) { table = document.createElement('table'); fragment.append(table); }
      if (attributes.table !== rowId) { row = table.insertRow(); rowId = attributes.table; }
      row.append(block);
    } else if (isCode) {
      if (!code) { code = document.createElement('pre'); fragment.append(code); }
      block.className = 'ql-code-block'; code.append(block);
    } else if (kind) {
      if (!list || listKind !== kind) { list = document.createElement(kind === 'ordered' ? 'ol' : 'ul'); fragment.append(list); listKind = kind; }
      list.append(block);
    } else fragment.append(block);
    line = [];
  }
  for (const op of rich.ops) {
    if (typeof op.insert !== 'string') {
      if (op.insert.formula) {
        const formula = document.createElement('span');
        formula.className = 'ql-formula';
        formula.dataset.value = formula.title = op.insert.formula;
        renderFormula(formula, op.insert.formula);
        line.push(formula); continue;
      }
      const image = document.createElement('img');
      image.src = BODY_IMAGE_ORIGIN + op.insert.image;
      image.alt = '笔记图片'; image.loading = 'lazy'; image.draggable = false;
      applyImageLayout(image, op.attributes);
      image.addEventListener('error', () => { image.alt = '图片暂时无法读取'; image.classList.add('image-unavailable'); }, { once: true });
      line.push(image); continue;
    }
    const segments = op.insert.split('\n');
    for (let index = 0; index < segments.length; index++) {
      if (segments[index]) line.push(inline(segments[index], op.attributes));
      if (index < segments.length - 1) finishLine(op.attributes);
    }
  }
  if (line.length) finishLine();
  if (rich.ops.some(op => typeof op.insert !== 'string' && op.attributes?.imageLayout)) {
    const content = document.createElement('div');
    content.className = 'rich-body-content';
    content.append(fragment);
    container.replaceChildren(content);
    imageLayoutObservers.set(container, observeImageLayout(content));
  } else container.replaceChildren(fragment);
  return true;
}
