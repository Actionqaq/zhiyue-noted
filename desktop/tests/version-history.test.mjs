import assert from 'node:assert/strict';
import test from 'node:test';
import { checkHistory } from '../../.github/scripts/check-version.mjs';

const history = '## v0.2.9 · 2026-12-11\n\n- 旧功能\n\n**回归检查** 重开旧库\n';
const notes = '### 编辑器\n\n- 新功能\n\n**升级提示** 备份';
const entry = '## v0.2.10 · 2026-12-12\n\n' + notes + '\n\n**回归检查** 保存后重开\n\n';
const check = (text, annotation) => checkHistory('v0.2.10', text, ['v0.2.9'], history, annotation);

test('version check accepts numeric order, subheadings, CRLF and extra tag download links', () => {
  check((entry + history).replaceAll('\n', '\r\n'), notes + '\n\n[下载](link)');
});

test('version check rejects rollback and mismatched, missing or repeated versions', () => {
  assert.throws(() => checkHistory('v0.2.9', history, ['v0.2.10']), /must be newer/);
  for (const text of [entry, entry + history + history, history + entry, entry.replace('10', '11') + history]) {
    assert.throws(() => check(text), /Expected CHANGELOG/);
  }
});

test('version check preserves the full previous release record', () => {
  assert.throws(() => check(entry + history.replace('旧功能', '其他内容')), /unchanged/);
});

test('version check requires changes, regression checks and matching annotated notes', () => {
  assert.throws(() => check(entry.replace('- 新功能', '') + history), /Invalid CHANGELOG/);
  assert.throws(() => check(entry.replace('**回归检查**', '') + history), /回归检查/);
  assert.throws(() => check(entry + history, '过期的说明'), /annotated tag/);
});
