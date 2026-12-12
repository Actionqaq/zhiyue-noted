import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const moduleUrl = code => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
const bridge = moduleUrl('export const request = (...args) => globalThis.send(...args);');
const source = async name => (await readFile(new URL(`../www/${name}.js`, import.meta.url), 'utf8')).replace('./bridge.js', bridge);
const draftsUrl = moduleUrl(await source('editor-drafts'));
const { createEditorDrafts } = await import(draftsUrl);
const { createTrash } = await import(moduleUrl((await source('trash')).replace('./editor-drafts.js', draftsUrl)));

// Minimal dialog surface. The test exercises the production queue, click handlers and bridge paths.
class Element {
  children = [];
  fields = {};
  append(child) { this.children.push(child); }
  before() {}
  replaceChildren() { this.children = []; }
  setAttribute(name, value) { this[name] = value; }
  removeAttribute(name) { delete this[name]; }
  querySelector(key) { return this.fields[key] ??= new Element(); }
  querySelectorAll() { return []; }
  addEventListener(name, handler) { this[name] = handler; }
  showModal() { this.open = true; }
  close() { this.open = false; }
}

const empty = { question: '', answer: '', richBody: null, category: '未分类' };
const response = (body, status = 200) => ({ status, ok: status < 400, json: async () => body });
function fixture() {
  const body = new Element(), shortcuts = new Element();
  globalThis.document = { body, createElement: () => new Element(), querySelector: () => shortcuts };
  globalThis.window = { confirm: () => true };
  const records = new Map();
  globalThis.send = async (path, { method, body }) => {
    if (path === '/editor-drafts') return response([...records].map(([key, draft]) => ({ ...draft, key })));
    assert.match(path, /^\/editor-drafts\/(legacy|[a-f0-9]{32})$/);
    const key = path.split('/').at(-1);
    if (method === 'DELETE') { records.delete(key); return response(null, 204); }
    if (method === 'PUT') records.set(key, { ...body, savedAt: new Date().toISOString() });
    return response(records.get(key));
  };
  const state = { records, cards: [], editor: null, values: null, errors: [] };
  const actions = {
    getEditor: () => state.editor, getValues: () => state.values, isBusy: () => false,
    getCards: () => state.cards, getFolders: () => [], openEditor: (card, options) => { state.opened = { card, ...options }; },
    notify: message => state.errors.push(message), status: (message, error) => { if (error) state.errors.push(message); }
  };
  const controls = () => body.children.at(-1).querySelector('ul').children[0].querySelector('.recovery-actions').children;
  return { state, actions, shortcuts, controls };
}

test('new-note drafts survive a switch and saving the next note removes only its own draft', async () => {
  const { state, actions, shortcuts, controls } = fixture();
  const drafts = createEditorDrafts(actions);
  await drafts.initialize();
  for (const answer of ['alpha', 'beta']) {
    state.editor = { id: null, baseline: JSON.stringify(empty), targetFolder: null };
    state.values = { ...empty, answer };
    assert.equal(await drafts.flush(), true);
  }
  assert.equal(state.records.size, 2);
  await drafts.clear();
  assert.equal(state.records.size, 1);
  state.editor = null;
  await shortcuts.children[0].click();
  await controls()[0].click();
  assert.equal(state.opened.draft.answer, 'alpha');
  assert.equal(state.opened.draft.key, [...state.records.keys()][0]);
  assert.deepEqual(state.errors, []);
});

test('a legacy draft only prompts for its own note and changed originals recover as a copy', async () => {
  const { state, actions, controls, shortcuts } = fixture();
  state.cards = [{ ...empty, id: 8, question: '标题', answer: 'changed outside the editor' }];
  state.records.set('legacy', { ...empty, noteId: 8, answer: 'old draft', baseline: JSON.stringify(empty) });
  const drafts = createEditorDrafts(actions);
  await drafts.initialize();
  assert.equal(drafts.allowOpen(null), true);
  assert.equal(drafts.allowOpen(9), true);
  assert.equal(drafts.allowOpen(8), false);
  await controls()[0].click();
  assert.equal(state.opened.card, null);
  assert.equal(state.opened.draft.answer, 'old draft');
  await shortcuts.children[0].click();
  window.confirm = () => false;
  await controls()[1].click();
  assert.equal(state.records.size, 1);
  window.confirm = () => true;
  await controls()[1].click();
  assert.equal(state.records.size, 0);
  assert.equal(drafts.allowOpen(8), true);
});

test('continuous edits write after 600 ms and pending writes cannot resurrect a cleared draft', async () => {
  const { state, actions } = fixture();
  state.editor = { id: null, baseline: JSON.stringify(empty), targetFolder: null };
  state.values = { ...empty, answer: 'start' };
  const drafts = createEditorDrafts(actions);
  await drafts.initialize();
  const send = globalThis.send;
  let release, started;
  const waiting = new Promise(resolve => { release = resolve; });
  const writing = new Promise(resolve => { started = resolve; });
  globalThis.send = async (path, options) => {
    if (options.method === 'PUT') { started(options.body.answer); await waiting; }
    return send(path, options);
  };
  drafts.changed();
  state.values.answer = 'latest';
  drafts.changed();
  assert.equal(await writing, 'latest');
  const cleanup = drafts.clear();
  release();
  await cleanup;
  assert.equal(state.records.size, 0);
  globalThis.send = async () => response({ message: 'write failed' }, 500);
  assert.equal(await drafts.flush(), false);
  assert.equal(state.values.answer, 'latest');
  assert.match(state.errors.at(-1), /write failed/);
});

test('undo restores one note, handles stale IDs and always releases the busy flag', async () => {
  const { actions, state } = fixture();
  let busy = false, restored;
  const trash = createTrash({ ...actions, setBusy: value => { busy = value; }, onRestore: id => { restored = id; return true; } });
  globalThis.send = async (path, options) => {
    assert.equal(busy, true);
    assert.equal(path, '/trash/7/restore');
    assert.equal(options.method, 'POST');
    return response({ id: 7, question: 'title' });
  };
  assert.equal(await trash.restore(7), true);
  assert.equal(restored, 7);
  assert.equal(busy, false);
  globalThis.send = async () => response({ message: 'already restored' }, 404);
  assert.equal(await trash.restore(7), false);
  assert.equal(state.errors.at(-1), 'already restored');
  assert.equal(busy, false);
});
