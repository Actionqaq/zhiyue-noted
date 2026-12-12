import { indexBody, viewportOffset } from './body-position.js';
import { legacyToDelta, normalizeRichBody } from './rich-body.js';

export function createEditorPositions({ bodyEditor, getEditor }) {
  const dialog = document.getElementById('editor-dialog');
  const fields = document.getElementById('editor-fields');
  const title = document.getElementById('title-input');
  const body = document.getElementById('body-input');
  const more = document.getElementById('editor-more');
  const reader = document.getElementById('note-body');
  const pane = reader.closest('.reading-pane');
  const editorRoot = body.querySelector('.ql-editor');
  const bookmarks = new Map();
  const sessions = new WeakMap();
  let restoreVersion = 0;

  dialog.addEventListener('focusin', event => {
    const editor = getEditor();
    const session = editor && sessions.get(editor);
    if (!session || session.properties) return;
    if (event.target === title) session.focus = 'title';
    else if (body.contains(event.target)) session.focus = 'body';
  });

  function fingerprint(value) {
    const text = typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value);
    let first = 2166136261;
    let second = 5381;
    for (let index = 0; index < text.length; index++) {
      const code = text.charCodeAt(index);
      first = Math.imul(first ^ code, 16777619);
      second = Math.imul(second, 33) ^ code;
    }
    return `${text.length}:${first >>> 0}:${second >>> 0}`;
  }

  function bodyFingerprint(values) {
    return `${fingerprint(values.answer)}|${fingerprint(values.richBody)}`;
  }

  // Storage may reserialize rich attributes. Only the text and embed offsets
  // determine whether the same reading anchor still identifies the same place.
  function positionFingerprint(values) {
    const delta = normalizeRichBody(values.richBody) || legacyToDelta(values.answer);
    return fingerprint(delta.ops.map(op => typeof op.insert === 'string' ? op.insert : '\ufffc').join(''));
  }

  function viewport(scroller) {
    const box = scroller.getBoundingClientRect();
    const bars = scroller === pane ? '.reading-toolbar, .reading-search' : '.rich-toolbar';
    let top = box.top;
    for (const bar of scroller.querySelectorAll(bars)) {
      if (getComputedStyle(bar).position !== 'static') top += bar.getBoundingClientRect().height;
    }
    return { top, bottom: box.bottom };
  }

  function visible(rect, area) {
    return rect.bottom > area.top && rect.top < area.bottom;
  }

  function reveal(scroller, rect) {
    const area = viewport(scroller);
    if (rect.top < area.top || rect.bottom > area.bottom) {
      scroller.scrollTop += rect.top - area.top - Math.max(0, area.bottom - area.top) * 0.25;
    }
  }

  function captureReading(note) {
    if (!note?.id || !reader.getClientRects().length) return null;
    const area = viewport(pane);
    const selection = window.getSelection();
    const index = indexBody(reader);
    let range = null;
    if (selection.rangeCount && !selection.isCollapsed) {
      const domRange = selection.getRangeAt(0);
      if (reader.contains(domRange.commonAncestorContainer) && visible(domRange.getBoundingClientRect(), area)) {
        const start = index.offset(domRange.startContainer, domRange.startOffset);
        const end = index.offset(domRange.endContainer, domRange.endOffset);
        if (start != null && end > start) range = { index: start, length: end - start };
      }
    }
    if (!range && pane.scrollTop > 0) {
      const offset = viewportOffset(reader, index, area.top, area.bottom);
      if (offset != null) range = { index: offset, length: 0 };
    }
    return { id: note.id, body: positionFingerprint(note), range };
  }

  function captureReturn(editor) {
    const session = editor && sessions.get(editor);
    if (!session?.reading) return null;
    if (session.focus !== 'body') return session.reading;
    const index = indexBody(editorRoot);
    const area = viewport(fields);
    let range = bodyEditor.captureSelection();
    if (!visible(index.rect(range.index), area)) {
      const offset = viewportOffset(editorRoot, index, area.top, area.bottom);
      if (offset != null) range = { index: offset, length: 0 };
    }
    return { id: editor.id, body: positionFingerprint(bodyEditor.getValue()), range, original: session.reading };
  }

  function restoreReading(anchor, note) {
    if (!anchor || anchor.id !== note?.id || !reader.getClientRects().length || dialog.open) return false;
    const signature = positionFingerprint(note);
    if (anchor.body !== signature) anchor = anchor.original;
    if (!anchor?.range || anchor.body !== signature) return false;
    const index = indexBody(reader);
    const { index: start, length } = anchor.range;
    if (length) {
      const range = document.createRange();
      range.setStart(...index.point(start)); range.setEnd(...index.point(start + length));
      const selection = window.getSelection();
      selection.removeAllRanges(); selection.addRange(range);
    }
    reveal(pane, index.rect(start));
    return true;
  }

  function remember(editor) {
    restoreVersion++;
    const session = editor && sessions.get(editor);
    if (!editor?.id || !session || session.properties) return;
    bookmarks.set(editor.id, {
      body: bodyFingerprint(bodyEditor.getValue()),
      title: fingerprint(title.value),
      range: bodyEditor.captureSelection(),
      titleRange: { start: title.selectionStart, end: title.selectionEnd, direction: title.selectionDirection },
      scroll: fields.scrollTop,
      more: more.open,
      formats: bodyEditor.getViewState?.(),
      focus: session.focus
    });
  }

  function restore(editor, values, { properties = false, draft = null, reading = null, rename = false } = {}) {
    const version = ++restoreVersion;
    const bookmark = editor.id && !draft ? bookmarks.get(editor.id) : null;
    const bodyMatches = Boolean(bookmark && bookmark.body === bodyFingerprint(values));
    const titleMatches = Boolean(bookmark && bookmark.title === fingerprint(values.question));
    if (properties || draft || !reading || reading.id !== editor.id || reading.body !== positionFingerprint(values)) reading = null;
    const session = { properties, reading, focus: editor.id ? 'body' : 'title' };
    sessions.set(editor, session);
    requestAnimationFrame(() => {
      if (version !== restoreVersion || getEditor() !== editor || !dialog.open) return;
      if (rename) {
        fields.scrollTop = 0;
        title.focus({ preventScroll: true });
        title.select();
        session.focus = 'title';
        return;
      }
      if (properties) {
        more.open = true;
        const category = document.getElementById('category-select');
        if (category && !category.disabled && category.getClientRects().length) category.focus({ preventScroll: true });
        more.scrollIntoView({ block: 'nearest' });
        return;
      }
      if (bodyMatches) {
        more.open = bookmark.more;
        bodyEditor.restoreViewState?.(bookmark.formats);
      }
      if (reading?.range) {
        bodyEditor.restoreSelection(reading.range);
        reveal(fields, indexBody(editorRoot).rect(reading.range.index));
        session.focus = 'body';
        return;
      }
      if (!editor.id || titleMatches && bookmark.focus === 'title') {
        title.focus({ preventScroll: true });
        if (titleMatches) title.setSelectionRange(bookmark.titleRange.start, bookmark.titleRange.end, bookmark.titleRange.direction);
        else title.setSelectionRange(title.value.length, title.value.length);
        session.focus = 'title';
      } else {
        bodyEditor.restoreSelection(bodyMatches ? bookmark.range : { index: 0, length: 0 });
        session.focus = 'body';
      }
      fields.scrollTop = bodyMatches ? bookmark.scroll : 0;
    });
  }

  return { remember, restore, captureReading, captureReturn, restoreReading };
}
