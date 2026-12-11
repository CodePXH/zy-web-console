import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// No installation or live data is needed. Override this path for another host.
const live = process.env.WEB_CONSOLE_TEST_DEPENDENCIES || '/home/zylos-cm/zylos/.claude/skills/web-console';
const require = createRequire(path.join(live, 'package.json'));
const Database = require('better-sqlite3');
const WebSocket = require('ws');
const source = fileURLToPath(new URL('../plugins/zylos-project-workspaces/overrides/web-console/', import.meta.url));
const password = 'Integration-fixture-password-728!';

async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}
async function eventually(check, description, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await delay(40);
  }
  assert.fail(`Timed out: ${description}`);
}

for (const configured of [true, false]) test(configured ? 'restricted console keeps authentication, projects, turns, media and sockets isolated' : 'unconfigured restricted route rejects without shared-agent fallback', { timeout: 90000 }, async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'restricted-console-integration-'));
  const home = path.join(temp, 'home');
  const root = path.join(home, 'zylos');
  const skills = path.join(root, '.claude', 'skills');
  const consoleDir = path.join(skills, 'web-console');
  let child;
  let logs = '';
  const sockets = [];
  const requests = [];
  const mock = http.createServer(async (req, res) => {
    try {
      assert.equal(req.url, '/v1/chat/completions');
      assert.equal(req.headers.authorization, 'Bearer fixture-api-key');
      let text = '';
      for await (const chunk of req) text += chunk;
      const body = JSON.parse(text);
      assert.equal(body.model, 'fixture-model');
      requests.push(body);
      const prompt = body.messages.filter(m => m.role === 'user').at(-1).content;
      const last = body.messages.at(-1);
      const message = prompt === 'check-shell' && last.role !== 'tool'
        ? { role: 'assistant', content: null, tool_calls: [{ id: 'fixture-shell', type: 'function', function: { name: 'shell', arguments: JSON.stringify({ command: 'pwd; printf own-workspace > integration-marker.txt; cat integration-marker.txt' }) } }] }
        : { role: 'assistant', content: last.role === 'tool' ? `shell:${last.content}` : `echo:${prompt}` };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message }] }));
    } catch (error) {
      res.writeHead(500); res.end(String(error));
    }
  });
  t.after(async () => {
    for (const socket of sockets) socket.terminate();
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([new Promise(resolve => child.once('exit', resolve)), delay(2000)]);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    mock.closeAllConnections();
    await new Promise(resolve => mock.close(resolve));
    await fs.rm(temp, { recursive: true, force: true });
  });
  const modelPort = await listen(mock);
  await fs.mkdir(path.join(consoleDir, 'scripts'), { recursive: true });
  // Only helper source and dependencies come from the installation; never its config/data.
  for (const name of ['attachment-utils.js', 'migrations.js', 'schema.js']) {
    await fs.copyFile(path.join(live, 'scripts', name), path.join(consoleDir, 'scripts', name));
  }
  await fs.cp(path.join(source, 'scripts'), path.join(consoleDir, 'scripts'), { recursive: true });
  await fs.cp(path.join(source, 'public'), path.join(consoleDir, 'public'), { recursive: true });
  await fs.symlink(path.join(live, 'node_modules'), path.join(consoleDir, 'node_modules'), 'dir');
  await fs.writeFile(path.join(consoleDir, 'package.json'), '{"type":"module"}');
  await fs.writeFile(path.join(root, '.env'), `ZYLOS_WEB_PASSWORD=${password}\n`, { mode: 0o600 });
  await fs.mkdir(path.join(root, 'comm-bridge'), { recursive: true });
  const c4 = new Database(path.join(root, 'comm-bridge', 'c4.db'));
  c4.exec('CREATE TABLE conversations (id INTEGER PRIMARY KEY, direction TEXT, channel TEXT, endpoint_id TEXT, content TEXT, timestamp INTEGER)');
  c4.prepare('INSERT INTO conversations VALUES (1, ?, ?, ?, ?, ?)').run('out', 'web-console', 'fixture-other-owner', 'C4-PRIVATE-SENTINEL', Date.now());
  c4.close();
  // A C4 routing regression is recorded and rejected, never sent to a real bridge.
  await fs.mkdir(path.join(skills, 'comm-bridge', 'scripts'), { recursive: true });
  await fs.writeFile(path.join(skills, 'comm-bridge', 'scripts', 'c4-send.js'), "require('node:fs').writeFileSync(process.env.ZYLOS_DIR + '/c4-was-called', 'yes'); process.exit(91);\n");
  // Empty PATH prevents accidental tmux/host-agent launch; Node uses an absolute path.
  const bin = path.join(temp, 'bin');
  await fs.mkdir(bin);
  await fs.symlink(process.execPath, path.join(bin, 'node'));
  const reserve = http.createServer();
  const port = await listen(reserve);
  await new Promise(resolve => reserve.close(resolve));
  child = spawn(process.execPath, [path.join(consoleDir, 'scripts', 'server.js')], {
    cwd: consoleDir,
    env: { HOME: home, PATH: bin, LANG: 'C.UTF-8', ZYLOS_DIR: root, WEB_CONSOLE_SKILLS_DIR: skills,
      WEB_CONSOLE_PORT: String(port), WEB_CONSOLE_BIND: '127.0.0.1', RESTRICTED_API_KEY: configured ? 'fixture-api-key' : '',
      RESTRICTED_MODEL: 'fixture-model', RESTRICTED_BASE_URL: `http://127.0.0.1:${modelPort}/v1`, RESTRICTED_ALLOW_LOOPBACK_HTTP: 'true' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', chunk => { logs += chunk; });
  child.stderr.on('data', chunk => { logs += chunk; });
  const base = `http://127.0.0.1:${port}`;
  async function api(url, cookie, body, method = body === undefined ? 'GET' : 'POST') {
    const res = await fetch(base + url, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000) });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, cookie: res.headers.get('set-cookie')?.split(';')[0] };
  }
  await eventually(async () => {
    assert.equal(child.exitCode, null, `Server exited: ${logs}`);
    try { return (await api('/api/auth')).status === 200; } catch { return false; }
  }, 'server startup');
  const admin = await api('/api/auth', null, { username: 'admin', password });
  assert.equal(admin.status, 200);
  const users = [];
  for (const username of ['restricted-a', 'restricted-b']) {
    const created = await api('/api/users', admin.cookie, { username, password, role: 'restricted' });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    assert.equal(created.data.role, 'restricted');
    const login = await api('/api/auth', null, { username, password });
    assert.equal(login.status, 200);
    const project = await api('/api/projects', login.cookie, { title: username });
    assert.equal(project.status, 201);
    assert.equal(project.data.runner_status, 'restricted');
    assert.equal(project.data.runner_session, null);
    const conversation = await api('/api/conversations', login.cookie, { projectId: project.data.id });
    assert.equal(conversation.status, 201);
    users.push({ ...created.data, cookie: login.cookie, project: project.data, conversation: conversation.data });
  }
  const [a, b] = users;
  const query = (project, conversation) => `project_id=${project.id}&conversation_id=${conversation.id}`;
  const send = (user, conversation, message) => api('/api/send', user.cookie, { projectId: user.project.id, conversationId: conversation.id, message });
  const history = (user, conversation = user.conversation) => api(`/api/conversations?${query(user.project, conversation)}`, user.cookie);
  assert.equal((await api('/api/users', a.cookie)).status, 403);
  assert.equal((await api('/api/admin/nodes', a.cookie)).status, 403);
  assert.equal((await api(`/api/conversations?${query(b.project, b.conversation)}`, a.cookie)).status, 404);
  assert.equal((await api('/api/send', a.cookie, { projectId: b.project.id, conversationId: b.conversation.id, message: 'cross-owner' })).status, 404);
  assert.equal((await api(`/api/media/1?${query(b.project, b.conversation)}`, a.cookie)).status, 404);
  assert.deepEqual((await history(a)).data, []);
  const aProjects = (await api('/api/projects', a.cookie)).data;
  assert.equal(aProjects.some(p => p.id === a.project.id), true);
  assert.equal(aProjects.some(p => p.id === b.project.id), false);
  if (!configured) {
    const status = (await api('/api/status', a.cookie)).data;
    assert.equal(status.ready, false);
    assert.equal(status.state, 'unavailable');
    const rejected = await send(a, a.conversation, 'MUST-NOT-REACH-SHARED-AGENT');
    assert.equal(rejected.status, 503);
    assert.deepEqual((await history(a)).data, []);
    assert.equal(requests.length, 0);
    await assert.rejects(fs.access(path.join(root, 'c4-was-called')));
    return;
  }
  assert.equal((await api('/api/status', a.cookie)).data.ready, true);
  const second = (await api('/api/conversations', a.cookie, { projectId: a.project.id })).data;
  async function socket(user, conversation) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`, { headers: { Cookie: user.cookie } });
    sockets.push(ws);
    const events = [];
    ws.on('message', raw => events.push(JSON.parse(String(raw))));
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    ws.send(JSON.stringify({ type: 'select_conversation', projectId: user.project.id, conversationId: conversation.id }));
    return { ws, events };
  }
  // Login's delayed stale-session revocation must have completed before connecting.
  await delay(150);
  const aSocket = await socket(a, a.conversation);
  const aSecondSocket = await socket(a, second);
  const bSocket = await socket(b, b.conversation);
  await delay(80);
  assert.equal((await send(a, a.conversation, 'A-PRIVATE-MARKER')).status, 200);
  await eventually(async () => (await history(a)).data.some?.(m => m.content === 'echo:A-PRIVATE-MARKER'), 'first restricted completion');
  await eventually(() => aSocket.events.some(e => e.type === 'messages' && e.data.some(m => m.content === 'echo:A-PRIVATE-MARKER')), 'scoped websocket delivery');
  assert.equal(aSecondSocket.events.some(e => e.type === 'messages'), false);
  assert.equal(bSocket.events.some(e => e.type === 'messages'), false);
  assert.deepEqual((await history(a, second)).data, []);
  assert.deepEqual((await history(b)).data, []);
  assert.equal((await send(a, second, 'SECOND-CONVERSATION')).status, 200);
  await eventually(async () => (await history(a, second)).data.some?.(m => m.content === 'echo:SECOND-CONVERSATION'), 'second conversation completion');
  const secondRequest = requests.find(r => r.messages.some(m => m.content === 'SECOND-CONVERSATION'));
  assert.equal(JSON.stringify(secondRequest).includes('A-PRIVATE-MARKER'), false);
  assert.equal((await send(b, b.conversation, 'B-PRIVATE-MARKER')).status, 200);
  await eventually(async () => (await history(b)).data.some?.(m => m.content === 'echo:B-PRIVATE-MARKER'), 'other owner completion');
  assert.equal(JSON.stringify((await history(a)).data).includes('B-PRIVATE-MARKER'), false);
  assert.equal(JSON.stringify(requests.find(r => r.messages.some(m => m.content === 'B-PRIVATE-MARKER'))).includes('A-PRIVATE-MARKER'), false);
  assert.equal((await api(`/api/poll?${query(a.project, a.conversation)}&since_id=1`, a.cookie)).data.length, 1);
  assert.equal((await send(a, a.conversation, 'check-shell')).status, 200);
  await eventually(async () => (await history(a)).data.some?.(m => m.direction === 'out' && m.content.startsWith('shell:')), 'sandbox tool completion');
  assert.equal(await fs.readFile(path.join(root, 'web-console', 'restricted', a.id, 'workspace', 'integration-marker.txt'), 'utf8'), 'own-workspace');
  await assert.rejects(fs.access(path.join(root, 'web-console', 'restricted', b.id, 'workspace', 'integration-marker.txt')));
  await assert.rejects(fs.access(path.join(root, 'c4-was-called')));
  const checkC4 = new Database(path.join(root, 'comm-bridge', 'c4.db'), { readonly: true });
  assert.equal(checkC4.prepare('SELECT COUNT(*) AS count FROM conversations').get().count, 1);
  checkC4.close();
  assert.equal((await api(`/api/users/${a.id}`, admin.cookie, undefined, 'DELETE')).status, 200);
  assert.equal((await history(a)).status, 401);
  assert.equal((await send(a, a.conversation, 'after-disable')).status, 401);
  assert.equal((await api('/api/auth', null, { username: a.username, password })).status, 401);
  await eventually(() => aSocket.ws.readyState === WebSocket.CLOSED, 'disabled websocket revocation');
  assert.equal((await history(b)).status, 200);
});
