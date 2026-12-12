import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('../www/appearance.js', import.meta.url), 'utf8');
const { readAppearance } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const restore = prefs => readAppearance(JSON.stringify(prefs));

test('missing or invalid preferences preserve the original layout', () => {
  for (const raw of [null, '', '{', 'null', '[]', '{"hidden":"review-tab"}']) {
    assert.deepEqual(readAppearance(raw), { hidden: [] });
  }
});

test('reading limits persist independently of toolbar and review visibility', () => {
  for (const values of [[13, 1.4, 480], [18, 1.95, 760], [26, 2.6, 1240]]) {
    const [size, spacing, width] = values;
    const prefs = { size, spacing, width, hidden: ['review-tab', 'theme-toggle', 'favorite-note'] };
    assert.deepEqual(restore(prefs), prefs);
  }
});

test('invalid overrides never hide the way back or discard valid preferences', () => {
  assert.deepEqual(restore({ size: 96, spacing: 1.42, width: 800,
    hidden: ['appearance-button', 'review-tab', 'review-tab', 'edit-note', 'new-note', 'files-tab', 'unknown'] }),
    { width: 800, hidden: ['review-tab'] });
  assert.deepEqual(restore({ size: 19, spacing: '2', width: -1 }), { size: 19, hidden: [] });
});
