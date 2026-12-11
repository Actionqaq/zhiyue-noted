import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('../www/review-round.js', import.meta.url), 'utf8');
const { ReviewRound } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

test('browsing skips grading, and a round finishes after every note has an answer', async () => {
  const round = new ReviewRound([4, 5, 6]);
  const writes = [];
  const save = (id, value) => writes.push([id, value]);
  assert.equal(await round.rate(false, save), false);
  assert.equal(round.move(-1), false);
  round.move(1);
  round.revealed = true;
  await round.rate(false, save);
  assert.equal(round.currentId, 6);
  assert.equal(round.revealed, false);
  round.move(-1);
  round.revealed = true;
  assert.equal(await round.rate(true, save), false);
  round.move(1);
  round.revealed = true;
  await round.rate(true, save);
  assert.equal(round.currentId, 4);
  assert.equal(round.complete, false);
  round.revealed = true;
  await round.rate(true, save);
  assert.deepEqual(writes, [[5, false], [6, true], [4, true]]);
  assert.equal(round.complete, true);
  assert.deepEqual(round.retryIds, [5]);
  const retry = new ReviewRound(round.retryIds);
  retry.revealed = true;
  await retry.rate(true, save);
  assert.equal(retry.complete, true);
  assert.deepEqual(retry.retryIds, []);
});

test('a pending write blocks duplicate ratings and movement and stays in its own round', async () => {
  const original = new ReviewRound([1, 2]);
  const nextScope = new ReviewRound([2, 3]);
  let finish, writes = 0;
  const save = () => new Promise(resolve => { writes++; finish = resolve; });
  original.revealed = true;
  const first = original.rate(false, save);
  assert.equal(original.saving, true);
  assert.equal(await original.rate(true, save), false);
  assert.equal(original.move(1), false);
  assert.equal(original.results.size, 0);
  finish();
  assert.equal(await first, true);
  assert.equal(writes, 1);
  assert.equal(original.saving, false);
  assert.equal(nextScope.results.size, 0);
});

test('a write error keeps the answer open and allows a retry on the same note', async () => {
  const round = new ReviewRound([7]);
  round.revealed = true;
  const failed = await round.rate(false, () => { throw new Error('保存失败'); });
  assert.equal(failed, false);
  assert.equal(round.error, '保存失败');
  assert.equal(round.revealed, true);
  assert.equal(round.complete, false);
  assert.equal(round.results.size, 0);
  await round.rate(true, () => {});
  assert.equal(round.error, '');
  assert.equal(round.complete, true);
});
