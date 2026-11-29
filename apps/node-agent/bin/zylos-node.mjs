#!/usr/bin/env node
/**
 * Zylos Node Agent P0. Enrollment and heartbeats only: no command, file,
 * process, or MCP capability is present in this release.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const AGENT_VERSION = '0.1.0-p0';
const DEFAULT_HEARTBEAT_MS = 30_000;
const args = process.argv.slice(2);
const command = args[0] || 'help';
const option = (name) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : null; };

function configDir() {
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'ZylosNode');
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'zylos-node');
}
function configPath() { return path.join(configDir(), 'config.json'); }
function readConfig() { try { return JSON.parse(fs.readFileSync(configPath(), 'utf8')); } catch { return null; } }
function writeConfig(config) {
  fs.mkdirSync(configDir(), { recursive: true, mode: 0o700 });
  const target = configPath(); const temporary = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, target);
  try { fs.chmodSync(target, 0o600); } catch { /* Windows ACLs own access control. */ }
}
function normalizeServerUrl(raw) {
  const url = new URL(String(raw || ''));
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Server URL must use http or https');
  url.hash = ''; url.search = ''; url.pathname = url.pathname.replace(/\/$/, '');
  return url.toString().replace(/\/$/, '');
}
const apiUrl = (serverUrl, suffix) => `${normalizeServerUrl(serverUrl)}${suffix}`;
function socketUrl(serverUrl) {
  const url = new URL(normalizeServerUrl(serverUrl));
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = `${url.pathname}/api/node-control/socket`.replace(/\/+/g, '/');
  return url.toString();
}
function nodeMetadata(name) {
  return { name: String(name || os.hostname()).trim().slice(0, 80), platform: process.platform, architecture: process.arch, agent_version: AGENT_VERSION };
}
async function enroll() {
  const serverUrl = option('--server'); const code = option('--code'); const name = option('--name') || os.hostname();
  if (!serverUrl || !code) throw new Error('Usage: zylos-node enroll --server https://zylos.example --code <one-time-code> [--name <name>]');
  const response = await fetch(apiUrl(serverUrl, '/api/node-control/enroll'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, ...nodeMetadata(name) }) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Enrollment failed (${response.status})`);
  writeConfig({ protocolVersion: data.protocol_version, serverUrl: normalizeServerUrl(serverUrl), nodeId: data.node_id, nodeToken: data.node_token, name: nodeMetadata(name).name, enrolledAt: new Date().toISOString() });
  console.log(`Enrolled node ${data.node_id}. Run \`zylos-node run\` to connect.`);
}
function safeStatus(config) {
  if (!config) return { enrolled: false, config_path: configPath() };
  return { enrolled: true, config_path: configPath(), node_id: config.nodeId, name: config.name, server_url: config.serverUrl, enrolled_at: config.enrolledAt, agent_version: AGENT_VERSION };
}
function run() {
  const config = readConfig();
  if (!config?.nodeId || !config?.nodeToken || !config?.serverUrl) throw new Error('This device is not enrolled. Run `zylos-node enroll` first.');
  if (typeof WebSocket !== 'function') throw new Error('Node.js 22 or later with WebSocket support is required');
  let socket = null; let heartbeat = null; let retryMs = 1_000; let stopping = false;
  const stop = () => { stopping = true; if (heartbeat) clearInterval(heartbeat); try { socket?.close(1000, 'Agent stopped'); } catch { /* already closed */ } };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  const connect = () => {
    if (stopping) return;
    try { socket = new WebSocket(socketUrl(config.serverUrl)); }
    catch (error) { console.error(`Connection setup failed: ${error.message}`); return setTimeout(connect, retryMs); }
    socket.addEventListener('open', () => { retryMs = 1_000; socket.send(JSON.stringify({ type: 'node.hello', protocolVersion: 1, nodeId: config.nodeId, token: config.nodeToken, data: nodeMetadata(config.name) })); });
    socket.addEventListener('message', (event) => {
      let message; try { message = JSON.parse(String(event.data)); } catch { return; }
      if (message.type === 'node.ready') {
        if (heartbeat) clearInterval(heartbeat);
        const interval = Math.max(10_000, Number(message.heartbeatIntervalMs) || DEFAULT_HEARTBEAT_MS);
        heartbeat = setInterval(() => { if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'node.heartbeat', data: nodeMetadata(config.name) })); }, interval);
        console.log(`Connected to Zylos Node Control as ${config.nodeId}`);
      }
      if (message.type === 'node.error') console.error(`Server rejected node: ${message.error}`);
    });
    socket.addEventListener('close', () => {
      if (heartbeat) { clearInterval(heartbeat); heartbeat = null; }
      if (stopping) return;
      const delay = retryMs; retryMs = Math.min(retryMs * 2, 30_000);
      console.error(`Disconnected; reconnecting in ${Math.round(delay / 1000)}s`); setTimeout(connect, delay);
    });
    socket.addEventListener('error', () => { /* close schedules reconnect */ });
  };
  connect();
}
function diagnose() { console.log(JSON.stringify({ ...safeStatus(readConfig()), runtime: { node: process.version, platform: process.platform, architecture: process.arch, websocket: typeof WebSocket === 'function' } }, null, 2)); }
function help() { console.log(`Zylos Node Agent ${AGENT_VERSION}\n\nCommands:\n  enroll --server <URL> --code <one-time-code> [--name <name>]\n  run\n  status\n  diagnose\n\nP0 only establishes identity and heartbeats. It cannot execute commands or access files.`); }
try {
  if (command === 'enroll') await enroll(); else if (command === 'run') run(); else if (command === 'status') console.log(JSON.stringify(safeStatus(readConfig()), null, 2)); else if (command === 'diagnose') diagnose(); else help();
} catch (error) { console.error(`zylos-node: ${error.message}`); process.exitCode = 1; }
