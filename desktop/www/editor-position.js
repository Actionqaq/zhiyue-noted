export function createEditorPositions({ bodyEditor, getEditor }) {
  const dialog = document.getElementById('editor-dialog');
  const fields = document.getElementById('editor-fields');
  const title = document.getElementById('title-input');
  const body = document.getElementById('body-input');
  const more = document.getElementById('editor-more');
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

  function restore(editor, values, { properties = false, draft = null } = {}) {
    const version = ++restoreVersion;
    const bookmark = editor.id && !draft ? bookmarks.get(editor.id) : null;
    const bodyMatches = Boolean(bookmark && bookmark.body === bodyFingerprint(values));
    const titleMatches = Boolean(bookmark && bookmark.title === fingerprint(values.question));
    const session = { properties, focus: editor.id ? 'body' : 'title' };
    sessions.set(editor, session);
    requestAnimationFrame(() => {
      if (version !== restoreVersion || getEditor() !== editor || !dialog.open) return;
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

  return { remember, restore };
}
