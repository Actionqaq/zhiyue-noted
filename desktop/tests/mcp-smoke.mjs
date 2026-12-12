import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, readdir, realpath, unlink, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import test from 'node:test';

const executable = process.argv[2] || fileURLToPath(new URL('../bin/Release/net48/StudyReview.exe', import.meta.url));

test('external AI reads saved notes, queues an edit and respects revocation', { timeout: 25000 }, async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), '知页 MCP ')));
  const storePath = path.join(root, 'workspace.json');
  const inbox = path.join(root, '.zhiyue-ai');
  const body = '二分查找\n' + 'a'.repeat(5994) + '🔎第二段';
  const data = { version: 1, notes: [{ id: 1, question: '算法', answer: body, category: '复习' }],
    folders: [], reviews: [], relations: [], layout: [], covers: [], nextIds: { note: 2, folder: 1, review: 1 } };
  await writeFile(storePath, JSON.stringify(data));
  await writeFile(path.join(root, 'editor-draft.json'), JSON.stringify({ question: '尚未保存的题目' }));
  const proc = spawn(executable, ['--mcp', '--data-dir', root], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const closed = once(proc, 'close');
  const timer = setTimeout(() => proc.kill(), 20000);
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  let id = 0;
  function send(message) { proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n'); }
  async function request(method, params) {
    send({ id: ++id, method, params });
    const line = await lines.next();
    assert.equal(line.done, false, 'expected a JSON-RPC response');
    const message = JSON.parse(line.value);
    assert.equal(message.id, id);
    assert.ok(!message.error, JSON.stringify(message.error));
    return message.result;
  }
  const call = (name, args) => request('tools/call', { name, arguments: args });
  const value = res => { assert.ok(!res.isError, res.content[0].text); return JSON.parse(res.content[0].text); };
  try {
    const hello = await request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } });
    assert.equal(hello.protocolVersion, '2025-11-25');
    send({ method: 'notifications/initialized' });
    const tools = await request('tools/list', {});
    assert.deepEqual(tools.tools.map(tool => tool.name).sort(), ['propose_edit', 'read_note', 'search_notes']);
    assert.equal((await call('search_notes', {})).isError, true);
    assert.deepEqual((await readdir(root)).sort(), ['editor-draft.json', 'workspace.json']);
    await mkdir(inbox);
    const marker = path.join(inbox, 'enabled');
    await writeFile(marker, 'read-only\n' + root);
    assert.deepEqual((await request('tools/list', {})).tools.map(tool => tool.name).sort(), ['read_note', 'search_notes']);
    const readOnly = value(await call('read_note', { noteId: 1 }));
    const add = { noteId: 1, revision: readOnly.revision, mode: 'append', newText: '新内容' };
    assert.equal((await call('propose_edit', add)).isError, true);
    assert.deepEqual(await readdir(inbox), ['enabled']);
    await writeFile(marker, root);
    const search = value(await call('search_notes', { query: '二分' }));
    assert.equal(search.notes[0].title, '算法');
    assert.equal(value(await call('search_notes', { query: '尚未保存的题目' })).notes.length, 0);
    const first = value(await call('read_note', { noteId: 1 }));
    const last = value(await call('read_note', { noteId: 1, offset: first.nextOffset }));
    assert.equal(first.body + last.body, body);
    assert.ok(!first.body.endsWith('\ud83d'));
    assert.equal(last.nextOffset, null);
    const edit = { noteId: 1, revision: first.revision, mode: 'replace', oldText: '第二段', newText: '边界处理' };
    const suggestion = value(await call('propose_edit', edit));
    assert.equal(suggestion.status, 'pending');
    assert.equal(value(await call('propose_edit', edit)).proposalId, suggestion.proposalId);
    assert.deepEqual((await readdir(inbox)).sort(), [suggestion.proposalId + '.json', 'enabled'].sort());
    const another = value(await call('propose_edit', add));
    assert.notEqual(another.proposalId, suggestion.proposalId);
    assert.equal((await readdir(inbox)).length, 3);
    await writeFile(marker, 'read-only\n' + root);
    assert.equal((await call('propose_edit', edit)).isError, true);
    assert.equal(value(await call('read_note', { noteId: 1 })).revision, first.revision);
    await writeFile(marker, root);
    assert.equal(JSON.parse(await readFile(storePath, 'utf8')).notes[0].answer, body);
    data.notes[0].answer = '读完以后，用户自己改了正文';
    await writeFile(storePath, JSON.stringify(data));
    assert.equal((await call('propose_edit', edit)).isError, true);
    await unlink(marker);
    assert.equal((await call('read_note', { noteId: 1 })).isError, true);
    proc.stdin.end();
    assert.equal((await closed)[0], 0);
  } finally {
    clearTimeout(timer);
    if (proc.exitCode === null && !proc.killed) proc.kill();
    await closed.catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});
