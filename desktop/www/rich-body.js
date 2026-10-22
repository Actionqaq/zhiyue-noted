import { createNoteLink, parseNoteLinks } from './note-links.js';
import { normalizeImageAttributes, applyImageLayout, observeImageLayout } from './image-layout.js';

export const BODY_IMAGE_ORIGIN = 'https://assets.study.local/';
export const BODY_IMAGE_ID = /^body-[a-f0-9]{32}\.(?:png|jpg)$/;
const sizes = new Set(['14px', '16px', '20px', '24px', '32px']);
const color = /^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/i;
const attributeNames = ['bold', 'italic', 'underline', 'strike', 'code', 'color', 'background', 'size', 'noteLink', 'header', 'list', 'align', 'blockquote'];
const imageLayoutObservers = new WeakMap();

function attributesOf(value, image = false) {
  if (image) return normalizeImageAttributes(value);
  const result = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  for (const name of attributeNames) {
    const item = value[name];
    if (['bold', 'italic', 'underline', 'strike', 'code', 'blockquote'].includes(name)) {
      if (item === true) result[name] = true;
    } else if ((name === 'color' || name === 'background') && typeof item === 'string' && color.test(item)) result[name] = item.length === 4 ? '#' + [...item.slice(1).toLowerCase()].map(character => character + character).join('') : item.toLowerCase();
    else if (name === 'size' && sizes.has(item)) result.size = item;
    else if (name === 'noteLink' && Number.isSafeInteger(item) && item > 0) result.noteLink = item;
    else if (name === 'header' && [1, 2, 3].includes(item)) result.header = item;
    else if (name === 'list' && ['ordered', 'bullet'].includes(item)) result.list = item;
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
    for (const input of document.ops) {
      if (!input || typeof input !== 'object' || Array.isArray(input) || 'delete' in input || 'retain' in input) return null;
      const image = typeof input.insert !== 'string';
      if (image && (!input.insert || typeof input.insert !== 'object' || !BODY_IMAGE_ID.test(input.insert.image) || Object.keys(input.insert).length !== 1)) return null;
      if (!image && !input.insert.length) continue;
      const attributes = attributesOf(input.attributes, image);
      const op = { insert: image ? { image: input.insert.image } : input.insert };
      if (Object.keys(attributes).length) op.attributes = attributes;
      const previous = ops[ops.length - 1];
      if (!image && typeof previous?.insert === 'string' && JSON.stringify(previous.attributes) === JSON.stringify(op.attributes)) previous.insert += op.insert;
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

export function richBodyToAnswer(value) {
  const document = normalizeRichBody(value, { enforceLimits: false });
  if (!document) return '';
  let result = '', pending = '', target = null;
  function flush() {
    if (pending) result += target && pending.trim() ? createNoteLink(pending, target) : pending;
    pending = ''; target = null;
  }
  for (const op of document.ops) {
    if (typeof op.insert !== 'string') { flush(); result += '[图片]'; continue; }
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
  const text = rich.ops.map(op => typeof op.insert === 'string' ? op.insert : '[图片]').join('');
  return text.endsWith('\n') ? text.slice(0, -1) : text;
}

export function renderRichBody(container, note, { getNoteTitle = () => undefined } = {}) {
  imageLayoutObservers.get(container)?.destroy();
  imageLayoutObservers.delete(container);
  const rich = normalizeRichBody(note?.richBody);
  container.classList.toggle('rich-body', Boolean(rich));
  if (!rich) return false;
  const fragment = document.createDocumentFragment();
  let line = [], list = null, listKind = null;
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
    const block = document.createElement(kind ? 'li' : attributes.header ? `h${attributes.header}` : attributes.blockquote ? 'blockquote' : 'p');
    if (attributes.align) block.style.textAlign = attributes.align;
    block.append(...line);
    if (!line.length) block.append(document.createElement('br'));
    if (kind) {
      if (!list || listKind !== kind) { list = document.createElement(kind === 'ordered' ? 'ol' : 'ul'); fragment.append(list); listKind = kind; }
      list.append(block);
    } else { fragment.append(block); list = null; listKind = null; }
    line = [];
  }
  for (const op of rich.ops) {
    if (typeof op.insert !== 'string') {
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
