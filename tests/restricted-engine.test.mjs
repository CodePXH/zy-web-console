import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { RestrictedEngine } from '../plugins/zylos-project-workspaces/overrides/web-console/scripts/restricted-engine.js';

async function fixture(t, options = {}) {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'restricted-engine-test-'));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  const users = [0, 1].map(() => ({ id: randomUUID(), role: 'restricted' }));
  const scopes = [0, 0, 1].map(i => ({ userId: users[i].id, projectId: randomUUID(), conversationId: randomUUID() }));
  const modelCalls = [], shellCalls = [], broadcasts = [];
  const engine = new RestrictedEngine({ rootDir,
    getUser: id => users.find(u => u.id === id),
    getConversation: scope => scopes.some(s => JSON.stringify(s) === JSON.stringify(scope)) ? { id: scope.conversationId, owner_id: scope.userId, project_id: scope.projectId } : null,
    modelCall: async arg => { modelCalls.push(arg); return { role: 'assistant', content: 'Done' }; },
    shellCall: async arg => { shellCalls.push(arg); return { stdout: 'ok', exit_code: 0 }; },
    onMessage: async (scope, row) => broadcasts.push({ scope, row }), ...options });
  return { engine, users, scopes, modelCalls, shellCalls, broadcasts, rootDir };
}

test('separate user workspaces and separate conversations retain private monotonic histories', async t => {
  const f = await fixture(t);
  for (let i = 0; i < f.scopes.length; i++) await f.engine.send({ ...f.scopes[i], content: `private-${i}` });
  await f.engine.send({ ...f.scopes[0], content: 'follow up' });
  for (let i = 0; i < 3; i++) {
    const rows = await f.engine.history(f.scopes[i]);
    assert.equal(rows[0].content, `private-${i}`);
    assert.deepEqual(rows.map(m => m.id), i ? [1, 2] : [1, 2, 3, 4]);
    assert.ok(rows.every(m => Number.isSafeInteger(m.timestamp)));
  }
  assert.equal((await f.engine.history(f.scopes[0], { since: 2, limit: 1 }))[0].id, 3);
  assert.equal(f.broadcasts.length, 8);
  assert.equal(f.modelCalls[1].messages.some(m => m.content === 'private-0'), false);
  const a = await f.engine.provision(f.users[0].id), b = await f.engine.provision(f.users[1].id);
  assert.notEqual(a.workspace, b.workspace);
  assert.equal(path.relative(a.workspace, a.state).startsWith('..'), true);
  assert.deepEqual(await fs.readdir(a.workspace), []);
});

test('reject invalid IDs, other owners/projects, disabled users and non-restricted roles', async t => {
  const f = await fixture(t), scope = f.scopes[0];
  for (const change of [{ userId: '../escape' }, { conversationId: '../escape' }, { projectId: randomUUID() }, { userId: f.users[1].id }]) {
    await assert.rejects(f.engine.send({ ...scope, ...change, content: 'test' }));
  }
  for (const role of ['admin', 'user', undefined]) {
    f.users[0].role = role;
    await assert.rejects(f.engine.history(scope), /ACCESS_DENIED/);
  }
  f.users[0].role = 'restricted'; f.users[0].disabled_at = 1;
  await assert.rejects(f.engine.send({ ...scope, content: 'test' }), /ACCESS_DENIED/);
  assert.equal(f.modelCalls.length, 0);
});

test('missing config fails closed and HTTP credentials cannot go to arbitrary origins', async t => {
  const f = await fixture(t, { modelCall: undefined, apiKey: 'secret', model: 'test', baseUrl: 'http://example.com' });
  assert.equal(f.engine.status().ready, false);
  await assert.rejects(f.engine.send({ ...f.scopes[0], content: 'hello' }), /UNAVAILABLE/);
});

test('per-user lock applies across conversations, but another user runs concurrently', async t => {
  let unblock;
  const gate = new Promise(resolve => { unblock = resolve; });
  const f = await fixture(t, { modelCall: async () => { await gate; return { content: 'Done' }; } });
  assert.equal((await f.engine.start({ ...f.scopes[0], content: 'hello' })).accepted, true);
  await assert.rejects(f.engine.start({ ...f.scopes[1], content: 'second' }), /BUSY/);
  const other = f.engine.send({ ...f.scopes[2], content: 'other user' });
  const first = f.engine.active.get(f.users[0].id).task;
  unblock(); await Promise.all([first, other]);
  assert.equal(f.engine.status(f.users[0].id).busy, false);
});

test('shell tools are explicitly selected and receive only the owning workspace', async t => {
  let count = 0;
  const f = await fixture(t, { apiKey: 'NEVER_FORWARD', modelCall: async () => ++count === 1 ? { tool_calls: [{ id: 'one', type: 'function', function: { name: 'shell', arguments: JSON.stringify({ command: 'cat /other-user/private/history.json', timeout_ms: 1000 }) } }] } : { content: 'Done' } });
  await f.engine.send({ ...f.scopes[2], content: 'read' });
  assert.equal(f.shellCalls.length, 1);
  assert.equal(f.shellCalls[0].root, path.join(f.rootDir, f.users[1].id, 'workspace'));
  assert.deepEqual(Object.keys(f.shellCalls[0]).sort(), ['command', 'root', 'timeout_ms']);
  assert.equal(JSON.stringify(f.shellCalls).includes('NEVER_FORWARD'), false);
});

test('unknown functions and invalid shell timeout never execute', async t => {
  for (const fn of [{ name: 'host_exec', arguments: '{}' }, { name: 'shell', arguments: '{"command":"pwd","timeout_ms":999999}' }]) {
    const f = await fixture(t, { modelCall: async () => ({ tool_calls: [{ id: 'bad', type: 'function', function: fn }] }) });
    const row = await f.engine.send({ ...f.scopes[0], content: 'test' });
    assert.match(row.content, /could not be completed/);
    assert.equal(f.shellCalls.length, 0);
    assert.equal((await f.engine.history(f.scopes[0])).length, 2);
  }
});

test('fresh authorization prevents a subsequent tool from executing after role revocation', async t => {
  let f;
  f = await fixture(t, { modelCall: async () => { f.users[0].role = 'user'; return { tool_calls: [{ id: 'one', type: 'function', function: { name: 'shell', arguments: '{"command":"pwd"}' } }] }; } });
  await f.engine.send({ ...f.scopes[0], content: 'test' });
  assert.equal(f.shellCalls.length, 0);
});

test('symlink memory is not read and attachment uploads reject symlink directories', async t => {
  const f = await fixture(t), dirs = await f.engine.provision(f.users[0].id);
  const outside = path.join(f.rootDir, 'secret'); await fs.writeFile(outside, 'HOST_SECRET');
  await fs.symlink(outside, path.join(dirs.workspace, 'memory.md'));
  await f.engine.send({ ...f.scopes[0], content: 'hello' });
  assert.equal(JSON.stringify(f.modelCalls).includes('HOST_SECRET'), false);
  await fs.symlink(f.rootDir, path.join(dirs.workspace, 'uploads'));
  await assert.rejects(f.engine.send({ ...f.scopes[0], content: 'file', attachments: [{ id: randomUUID(), name: 'a.txt', data: Buffer.from('test') }] }), /UNSAFE_UPLOAD/);
  assert.equal(f.engine.status(f.users[0].id).busy, false);
});

test('initial history shows latest rows while explicit since pages forward from oldest matching row', async t => {
  const f = await fixture(t), scope = f.scopes[0];
  for (const content of ['first', 'second', 'third']) await f.engine.send({ ...scope, content });
  assert.deepEqual((await f.engine.history(scope, { limit: 2 })).map(m => m.id), [5, 6]);
  assert.deepEqual((await f.engine.history(scope, { since: 0, limit: 2 })).map(m => m.id), [1, 2]);
  assert.deepEqual((await f.engine.history(scope, { since: 2, limit: 2 })).map(m => m.id), [3, 4]);
});

test('attachment-only requests import bytes and supply a bounded prompt', async t => {
  const f = await fixture(t), scope = f.scopes[0];
  await f.engine.send({ ...scope, content: '', attachments: [{ id: randomUUID(), name: 'notes.txt', data: Buffer.from('uploaded notes') }] });
  const rows = await f.engine.history(scope);
  assert.equal(rows[0].content, 'Please inspect the attached files.');
  const modelPrompt = f.modelCalls[0].messages.find(m => m.role === 'user').content;
  assert.match(modelPrompt, /Please inspect/);
  assert.match(modelPrompt, /notes.txt/);
  const filename = modelPrompt.match(/\/workspace\/uploads\/([^\n]+)/)[1];
  const dirs = await f.engine.provision(scope.userId);
  assert.equal(await fs.readFile(path.join(dirs.workspace, 'uploads', filename), 'utf8'), 'uploaded notes');
});

test('engine restart preserves private histories and loads only the current user memory', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 2; i++) {
    const dirs = await f.engine.provision(f.users[i].id);
    await fs.writeFile(path.join(dirs.workspace, 'memory.md'), `private-memory-${i}`);
  }
  await f.engine.send({ ...f.scopes[0], content: 'old-turn' });
  const calls = [];
  const restarted = new RestrictedEngine({ rootDir: f.rootDir, getUser: f.engine.getUser, getConversation: f.engine.getConversation, shellCall: f.engine.shellCall, modelCall: async arg => { calls.push(arg); return { content: 'After restart' }; } });
  assert.deepEqual((await restarted.history(f.scopes[0])).map(m => m.id), [1, 2]);
  await restarted.send({ ...f.scopes[2], content: 'other user after restart' });
  assert.equal(JSON.stringify(calls[0]).includes('private-memory-0'), false);
  assert.equal(JSON.stringify(calls[0]).includes('old-turn'), false);
  assert.equal(JSON.stringify(calls[0]).includes('private-memory-1'), true);
  await restarted.send({ ...f.scopes[0], content: 'continue' });
  assert.equal(JSON.stringify(calls[1]).includes('old-turn'), true);
  assert.deepEqual((await restarted.history(f.scopes[0])).map(m => m.id), [1, 2, 3, 4]);
});
