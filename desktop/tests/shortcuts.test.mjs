import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('../www/shortcuts.js', import.meta.url), 'utf8');
const { matchShortcut } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

test('Windows shortcuts distinguish direction, modifiers and letter case', () => {
  const ctrl = { ctrlKey: true };
  const shift = { shiftKey: true };
  for (const [key, modifiers, expected] of [
    ['n', ctrl, 'newNote'], ['N', { ...ctrl, ...shift }, 'newFolder'],
    ['F', { ...ctrl, ...shift }, 'globalFind'], ['f', ctrl, 'find'],
    ['F1', {}, 'help'], ['F2', {}, 'rename'], ['F3', {}, 'next'], ['F3', shift, 'previous'],
    ['F6', {}, 'forwardPane'], ['F6', shift, 'backwardPane'], ['ArrowLeft', { altKey: true }, 'back'],
    ['Enter', ctrl, 'finish'], ['K', ctrl, 'link'], ['D', ctrl, 'favorite'], [',', ctrl, 'appearance'],
    ['Delete', {}, 'delete'], ['z', ctrl, 'restore']
  ]) assert.equal(matchShortcut({ key, ...modifiers }), expected, key);
});

test('IME, reserved key combinations and already handled events stay with their owner', () => {
  for (const extra of [{ metaKey: true }, { keyCode: 229 }, { isComposing: true }, { defaultPrevented: true }, { altKey: true }]) {
    assert.equal(matchShortcut({ key: 'n', ctrlKey: true, ...extra }), undefined);
  }
  for (const key of ['a', 'c', 'v', 'x', 'b', 'i', 'u', 'y', 'Delete', 'ArrowLeft', 'Home']) {
    assert.equal(matchShortcut({ key, ctrlKey: true }), undefined);
  }
  assert.equal(matchShortcut({ key: 'Delete', shiftKey: true }), undefined);
  assert.equal(matchShortcut({ key: 'z', ctrlKey: true, shiftKey: true }), undefined);
});
