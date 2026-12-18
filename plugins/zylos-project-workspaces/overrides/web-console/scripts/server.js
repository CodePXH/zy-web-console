#!/usr/bin/env node
/**
 * Web Console Server with WebSocket
 * Provides HTTP API + WebSocket for real-time browser-based Claude communication
 *
 * Run with PM2: pm2 start server.js --name web-console
 * Default port: 3456
 */

import express from 'express';
import http from 'http';
import { WebSocketServer } from 'ws';
import multer from 'multer';
import crypto from 'crypto';
import path from 'path';
import os from 'os';
import fs from 'fs';
import { spawn, spawnSync } from 'child_process';
import Database from 'better-sqlite3';
import { fileURLToPath } from 'url';
import {
  MAX_ATTACHMENTS,
  buildAnnotatedContent,
  classifyConversationMessage,
  contentDisposition,
  generateStoredFileName,
  parseMediaContent,
  resolveAllowedPathSync,
  sanitizeDisplayName,
  sniffImage,
  splitContentAndAttachments,
  uploadKind
} from './attachment-utils.js';
import { groupForEndpoint } from './session-group.js';
import { RestrictedEngine } from './restricted-engine.js';
import { openDb, SessionStore, PersistentUploadRegistry, UserStore, UsageAuditStore, NodeControlStore } from './db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const server = http.createServer(app);
// Upgrade routing keeps browser sessions and machine agents on distinct
// protocols. Node agents never enter the browser-cookie WebSocket handler.
const wss = new WebSocketServer({ noServer: true });
const nodeWss = new WebSocketServer({ noServer: true });

const PORT = process.env.WEB_CONSOLE_PORT || 3456;

// Paths
const ZYLOS_DIR = process.env.ZYLOS_DIR || path.join(os.homedir(), 'zylos');
const SKILLS_DIR = process.env.WEB_CONSOLE_SKILLS_DIR || path.join(os.homedir(), 'zylos', '.claude', 'skills');
const DB_DIR = path.join(ZYLOS_DIR, 'comm-bridge');
const DB_PATH = path.join(DB_DIR, 'c4.db');
const STATUS_FILE = path.join(ZYLOS_DIR, 'activity-monitor', 'agent-status.json');
const CODEX_CONFIG_FILE = path.join(os.homedir(), '.codex', 'config.toml');
const MEDIA_DIR = path.join(ZYLOS_DIR, 'web-console', 'media');
const PROJECT_WORKSPACE_ROOT = path.join(ZYLOS_DIR, 'workspace', 'web-console-projects');
const MAX_UPLOAD_MB = Number.parseInt(process.env.WEB_CONSOLE_MAX_UPLOAD_MB || '20', 10);
const MAX_UPLOAD_BYTES = Math.max(1, MAX_UPLOAD_MB) * 1024 * 1024;
const C4_SCRIPT_DIR = path.join(SKILLS_DIR, 'comm-bridge', 'scripts');

const USER_CAPABILITIES = [
  {
    id: 'projects', title: '项目工作区', category: 'Zylos',
    description: '每个项目有独立工作目录和会话；切换会话时未发送草稿会自动保留。',
    how: '使用左侧 + New project 创建项目，再在项目下创建会话即可。'
  },
  {
    id: 'attachments', title: '文件与图片附件', category: 'Zylos',
    description: '上传图片或文件后与当前会话绑定，可让助手分析、总结或基于资料完成工作。',
    how: '点击输入框左侧 Attach，上传后直接说明希望助手如何处理。'
  },
  {
    id: 'cangjie', title: '仓颉语言开发', category: '专业技能', skillPath: path.join(os.homedir(), '.codex', 'skills', 'cangjie-lang-skill', 'SKILL.md'),
    description: '生成、分析、审查和调试仓颉语言代码，并覆盖常见语法陷阱。',
    how: '直接提问：帮我用仓颉实现一个带单元测试的 LRU 缓存。'
  },
  {
    id: 'document-style', title: '文档风格复刻与技能包', category: '专业技能', skillPath: path.join(os.homedir(), '.codex', 'skills', 'style-distiller', 'SKILL.md'),
    description: '从你上传的参考文档中提取结构、语气和写作技巧，生成可复用的风格技能包。',
    how: '上传 2–5 份参考文档后说：根据这些文档生成一个写作风格技能，并用它写一份新需求文档。'
  },
  {
    id: 'writing-style-builder', title: '写作风格构建与审计', category: '专业技能', skillPath: path.join(os.homedir(), '.codex', 'skills', 'style-skill-builder', 'SKILL.md'),
    description: '将文章、品牌规范或访谈材料转为中性的写作规范，也可审查现有风格指南。',
    how: '直接提问：分析这些样稿，提炼可执行的品牌写作规范，并指出缺失的约束。'
  },
  {
    id: 'personal-style', title: '个人写作风格学习', category: '专业技能', skillPath: path.join(os.homedir(), '.codex', 'skills', 'docwriter-style-generator', 'SKILL.md'),
    description: '分析个人文章的用词、句式和段落习惯，生成可持续更新的个人风格能力。',
    how: '上传自己的文章后说：学习我的写作风格，之后用这个风格帮我写周报。'
  },
  {
    id: 'imagegen', title: '图片生成与编辑', category: '创作', skillPath: path.join(os.homedir(), '.codex', 'skills', '.system', 'imagegen', 'SKILL.md'),
    description: '根据文字生成图片，或基于上传图片进行修改、扩图和风格转换。',
    how: '直接提问：生成一张深色科技风的产品封面图；或上传图片后说明要修改的部分。'
  },
  {
    id: 'scheduler', title: '定时任务', category: 'Zylos', skillPath: path.join(SKILLS_DIR, 'scheduler', 'SKILL.md'),
    description: '创建一次性、定期或 Cron 定时任务，在指定时间执行后续工作。',
    how: '直接提问：每周一上午 9 点提醒我整理本周项目进度。'
  },
  {
    id: 'github', title: 'GitHub 集成', category: '已安装集成',
    description: '已安装 GitHub 插件；连接授权后可基于你的 GitHub 权限处理仓库、Issue 和代码协作。',
    how: '先完成 GitHub 授权，然后说明：查看这个仓库的未解决 Issue 并给出优先级建议。',
    connectionRequired: true
  },
  {
    id: 'gmail', title: 'Gmail 集成', category: '已安装集成',
    description: '已安装 Gmail 插件；连接授权后可基于你的 Gmail 权限检索和处理邮件。',
    how: '先完成 Gmail 授权，然后说明：汇总我今天未读邮件中的待办事项。',
    connectionRequired: true
  },
  {
    id: 'usage', title: '个人使用监控', category: 'Zylos',
    description: '查看自己项目、会话、消息、附件和近期活动的使用情况。',
    how: '点击左侧 My usage。仅展示当前登录用户自己的数据。'
  },
  {
    id: 'admin-audit', title: '用户使用审计', category: '管理员', adminOnly: true,
    description: '查看全体用户汇总、最后活动时间和操作元数据审计记录。',
    how: '管理员登录后点击左侧 Usage audit。不会显示消息正文或凭据。'
  },
  {
    id: 'admin-dashboard', title: '运行驾驶舱', category: '管理员', adminOnly: true,
    description: '总览全体用户的估算 Token、请求趋势、活跃度、工作区和既有操作监控。',
    how: '管理员登录后点击左侧 Operations dashboard。Token 为本地消息文本估算值，不是模型供应商账单。'
  },
  {
    id: 'node-control-p0', title: '节点控制（P0）', category: '管理员', adminOnly: true,
    description: '创建一次性配对码，查看 macOS、Linux 或 Windows 节点的安全连接和心跳状态。P0 不执行命令、不读取文件。',
    how: '管理员登录后点击左侧 Nodes，创建配对码后在目标设备运行 zylos-node enroll。'
  },
  {
    id: 'account-management', title: '账号管理', category: '管理员', adminOnly: true,
    description: '创建普通用户或管理员账号，并停用普通用户账号。',
    how: '管理员登录后点击左侧 Manage accounts。'
  }
];

// Paths - __dirname is scripts/, public/ is one level up
const SKILL_ROOT = path.join(__dirname, '..');

// --- Authentication ---
import { parse as parseDotenv } from 'dotenv';

function readEnv() {
  const envPath = path.join(ZYLOS_DIR, '.env');
  try {
    return parseDotenv(fs.readFileSync(envPath, 'utf8'));
  } catch {
    return {};
  }
}

const ENV = readEnv();

const wcDb = openDb();
const sessionStore = new SessionStore(wcDb);
const userStore = new UserStore(wcDb);
const restrictedEngine = new RestrictedEngine({
  rootDir: path.join(ZYLOS_DIR, 'web-console', 'restricted'),
  allowLoopbackHttp: (ENV.RESTRICTED_ALLOW_LOOPBACK_HTTP || process.env.RESTRICTED_ALLOW_LOOPBACK_HTTP) === 'true',
  apiKey: ENV.RESTRICTED_API_KEY || process.env.RESTRICTED_API_KEY,
  baseUrl: ENV.RESTRICTED_BASE_URL || process.env.RESTRICTED_BASE_URL,
  model: ENV.RESTRICTED_MODEL || process.env.RESTRICTED_MODEL,
  getUser: (id) => userStore.get(id),
  getConversation: ({ userId, projectId, conversationId }) => getConversation(userId, projectId, conversationId),
  onMessage: (scope, message) => {
    broadcast('messages', [message], (client) => validClient(client)
      && client.identity.user.role === 'restricted'
      && client.identity.user.id === scope.userId
      && client.conversation?.id === scope.conversationId
      && client.conversation?.project_id === scope.projectId);
  }
});
function restrictedScope(userId, conversation) {
  return { userId, projectId: conversation.project_id, conversationId: conversation.id };
}
function validClient(client) {
  const session = sessionStore.get(client.identity.sessionId);
  const user = session?.user_id && userStore.get(session.user_id);
  if (!user || user.id !== client.identity.user.id) return false;
  client.identity.user = user;
  return true;
}
function statusForUser(user) {
  if (user?.role !== 'restricted') return readStatus();
  const status = restrictedEngine.status(user.id);
  return { state: status.busy ? 'busy' : status.ready ? 'idle' : 'unavailable',
    modelInfo: { model: ENV.RESTRICTED_MODEL || process.env.RESTRICTED_MODEL || null },
    restricted: true, ready: status.ready };
}

const uploadRegistry = new PersistentUploadRegistry(wcDb);
const usageAudit = new UsageAuditStore(wcDb);
const nodeControl = new NodeControlStore(wcDb);

wcDb.exec(`
  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    title TEXT NOT NULL,
    workspace_path TEXT,
    runner_session TEXT,
    runner_status TEXT NOT NULL DEFAULT 'pending',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_projects_owner_updated ON projects(owner_id, updated_at DESC);
  CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    project_id TEXT,
    title TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_conversations_owner_updated ON conversations(owner_id, updated_at DESC);
`);
const projectColumns = wcDb.prepare("PRAGMA table_info(projects)").all().map((column) => column.name);
if (!projectColumns.includes('node_id')) wcDb.exec('ALTER TABLE projects ADD COLUMN node_id TEXT');
if (!projectColumns.includes('workspace_path')) wcDb.exec('ALTER TABLE projects ADD COLUMN workspace_path TEXT');
if (!projectColumns.includes('runner_session')) wcDb.exec('ALTER TABLE projects ADD COLUMN runner_session TEXT');
if (!projectColumns.includes('runner_status')) wcDb.exec("ALTER TABLE projects ADD COLUMN runner_status TEXT NOT NULL DEFAULT 'pending'");
const conversationColumns = wcDb.prepare("PRAGMA table_info(conversations)").all().map((column) => column.name);
if (!conversationColumns.includes('project_id')) wcDb.exec('ALTER TABLE conversations ADD COLUMN project_id TEXT');
const legacyOwners = wcDb.prepare('SELECT DISTINCT owner_id FROM conversations WHERE project_id IS NULL').all();
for (const { owner_id: ownerId } of legacyOwners) {
  const projectId = crypto.randomUUID();
  const now = Date.now();
  wcDb.prepare('INSERT INTO projects (id, owner_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(projectId, ownerId, 'Legacy conversations', now, now);
  wcDb.prepare('UPDATE conversations SET project_id = ? WHERE owner_id = ? AND project_id IS NULL').run(projectId, ownerId);
}
wcDb.exec('CREATE INDEX IF NOT EXISTS idx_conversations_project_updated ON conversations(project_id, updated_at DESC)');
wcDb.exec(`
  CREATE TABLE IF NOT EXISTS node_sessions (
    id TEXT PRIMARY KEY,
    node_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    project_id TEXT,
    conversation_id TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    closed_at INTEGER,
    goal TEXT,
    risk_level TEXT NOT NULL DEFAULT 'low',
    plan_json TEXT,
    confirmation_required INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_node_sessions_user_updated ON node_sessions(user_id, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_node_sessions_node_updated ON node_sessions(node_id, updated_at DESC);
  CREATE TABLE IF NOT EXISTS node_session_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    task_id TEXT,
    status TEXT,
    details_json TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_node_session_events_session_created ON node_session_events(session_id, created_at ASC);
`);
// Node projects are private implementation details of the node-control page,
// not ordinary user projects. Backfill the marker for sessions created before
// the node_id column existed so they disappear from the normal project list.
wcDb.prepare(`UPDATE projects SET node_id = (
  SELECT ns.node_id FROM node_sessions ns
  WHERE ns.project_id = projects.id ORDER BY ns.updated_at DESC LIMIT 1
) WHERE node_id IS NULL AND EXISTS (SELECT 1 FROM node_sessions ns WHERE ns.project_id = projects.id)`).run();
// Do not resurrect sessions whose project was removed by an older console
// version; the next node entry will create one clean persistent session.
wcDb.prepare(`UPDATE node_sessions SET status = 'closed', closed_at = COALESCE(closed_at, ?)
  WHERE status != 'closed' AND (project_id IS NULL OR NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = node_sessions.project_id)
    OR conversation_id IS NULL OR NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = node_sessions.conversation_id))`).run(Date.now());
const nodeSessionColumns = wcDb.prepare("PRAGMA table_info(node_sessions)").all().map((column) => column.name);
if (!nodeSessionColumns.includes('goal')) wcDb.exec('ALTER TABLE node_sessions ADD COLUMN goal TEXT');
if (!nodeSessionColumns.includes('risk_level')) wcDb.exec("ALTER TABLE node_sessions ADD COLUMN risk_level TEXT NOT NULL DEFAULT 'low'");
if (!nodeSessionColumns.includes('plan_json')) wcDb.exec('ALTER TABLE node_sessions ADD COLUMN plan_json TEXT');
if (!nodeSessionColumns.includes('confirmation_required')) wcDb.exec('ALTER TABLE node_sessions ADD COLUMN confirmation_required INTEGER NOT NULL DEFAULT 0');

// Preserve access on upgrade: the existing console password becomes the initial admin password.
if (userStore.count() === 0) {
  const legacyPassword = ENV.ZYLOS_WEB_PASSWORD || ENV.WEB_CONSOLE_PASSWORD || '';
  if (!legacyPassword) throw new Error('Web Console needs ZYLOS_WEB_PASSWORD to create the initial administrator');
  userStore.create({ username: ENV.WEB_CONSOLE_ADMIN_USERNAME || 'admin', password: legacyPassword, role: 'admin' });
}

fs.mkdirSync(MEDIA_DIR, { recursive: true });
fs.mkdirSync(PROJECT_WORKSPACE_ROOT, { recursive: true });

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;
  for (const pair of cookieHeader.split(';')) {
    const [name, ...rest] = pair.trim().split('=');
    if (name) cookies[name] = rest.join('=');
  }
  return cookies;
}

function isAuthenticated(req) {
  const cookies = parseCookies(req.headers.cookie);
  if (!cookies.wc_session || !sessionStore.has(cookies.wc_session)) return false;
  const session = sessionStore.get(cookies.wc_session);
  if (!session?.user_id || !userStore.get(session.user_id)) return false;
  sessionStore.touch(cookies.wc_session);
  return true;
}

function getIdentity(req) {
  const cookies = parseCookies(req.headers.cookie);
  if (!cookies.wc_session) return null;
  const session = sessionStore.get(cookies.wc_session);
  if (!session?.user_id) return null;
  const user = userStore.get(session.user_id);
  return user ? { sessionId: cookies.wc_session, user } : null;
}

function authMiddleware(req, res, next) {
  // Auth endpoints are always accessible
  if (req.path === '/auth' || req.path === '/node-control/enroll') return next();
  if (!isAuthenticated(req)) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  next();
}

// Middleware
app.use(express.json());
app.use(express.static(path.join(SKILL_ROOT, 'public')));
app.use('/api', authMiddleware);

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, MEDIA_DIR),
    filename: (_req, file, cb) => cb(null, generateStoredFileName(file.originalname))
  }),
  limits: {
    fileSize: MAX_UPLOAD_BYTES,
    files: 1
  }
});

// Initialize database connection
let db;
try {
  // Verify database file exists
  if (!fs.existsSync(DB_PATH)) {
    console.error(`Database not found: ${DB_PATH}`);
    console.error('Make sure comm-bridge is initialized first (run c4-db.js init)');
    process.exit(1);
  }

  db = new Database(DB_PATH, { readonly: false });

  // Verify schema exists
  const tableCheck = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='conversations'").get();
  if (!tableCheck) {
    console.error('Database schema not initialized');
    console.error('Run: node ~/zylos/.claude/skills/comm-bridge/scripts/c4-db.js init');
    process.exit(1);
  }
} catch (err) {
  console.error(`Failed to open database: ${err.message}`);
  console.error('Make sure comm-bridge is initialized first');
  process.exit(1);
}

// Track connected WebSocket clients
const clients = new Set();
const nodeClients = new Map();
const nodeTasks = new Map();
const nodeHistoryRequests = new Map();

function requestNodeHistory(nodeId, sessionId, cursor = 0, limit = 500) {
  const client = nodeClients.get(nodeId);
  if (!client || client.readyState !== 1) return Promise.reject(new Error('Node is offline'));
  const requestId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { nodeHistoryRequests.delete(requestId); reject(new Error('Node history request timed out')); }, 10_000);
    nodeHistoryRequests.set(requestId, { resolve, reject, timer });
    client.send(JSON.stringify({ type: 'node.session_history', data: { requestId, sessionId, cursor, limit } }));
  });
}

function requestNodeContext(nodeId, sessionId) {
  const client = nodeClients.get(nodeId);
  if (!client || client.readyState !== 1) return Promise.reject(new Error('Node is offline'));
  const requestId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { nodeHistoryRequests.delete(requestId); reject(new Error('Node context request timed out')); }, 10_000);
    nodeHistoryRequests.set(requestId, { resolve, reject, timer });
    client.send(JSON.stringify({ type: 'node.session_context', data: { requestId, sessionId, cursor: 0, limit: 0 } }));
  });
}

function createNodeSession({ userId, nodeId, projectId = null, conversationId = null }) {
  const node = nodeControl.list().find((item) => item.id === nodeId);
  if (!node) throw new Error('Node not found');
  const existing = wcDb.prepare(`SELECT * FROM node_sessions
    WHERE user_id = ? AND node_id = ? AND status != 'closed'
    ORDER BY updated_at DESC LIMIT 1`).get(userId, nodeId);
  if (existing) {
    wcDb.prepare("UPDATE node_sessions SET status = 'active', closed_at = NULL, updated_at = ? WHERE id = ?").run(Date.now(), existing.id);
    return wcDb.prepare('SELECT * FROM node_sessions WHERE id = ?').get(existing.id);
  }
  if (!projectId || !conversationId) {
    const project = createProject(userId, `Node · ${node.name}`);
    const conversation = createConversation(userId, project.id, `Node · ${node.name}`);
    projectId = project.id;
    conversationId = conversation.id;
    wcDb.prepare('UPDATE projects SET node_id = ? WHERE id = ? AND owner_id = ?').run(nodeId, projectId, userId);
  }
  const id = crypto.randomUUID();
  const now = Date.now();
  wcDb.prepare(`INSERT INTO node_sessions (id, node_id, user_id, project_id, conversation_id, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`).run(id, nodeId, userId, projectId, conversationId, now, now);
  recordNodeSessionEvent({ sessionId: id, nodeId, eventType: 'session_created', status: 'active' });
  return wcDb.prepare('SELECT * FROM node_sessions WHERE id = ?').get(id);
}

function getNodeSession(userId, sessionId) {
  return wcDb.prepare('SELECT * FROM node_sessions WHERE id = ? AND user_id = ?').get(sessionId, userId) || null;
}

function recordNodeSessionEvent({ sessionId, nodeId, eventType, taskId = null, status = null, details = null }) {
  if (!sessionId) return;
  wcDb.prepare(`INSERT INTO node_session_events (session_id, node_id, event_type, task_id, status, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(sessionId, nodeId, eventType, taskId, status, details ? JSON.stringify(details) : null, Date.now());
  wcDb.prepare('UPDATE node_sessions SET updated_at = ? WHERE id = ?').run(Date.now(), sessionId);
}

function buildNodePlan(goal) {
  const text = String(goal || '').trim().slice(0, 4000);
  const highRisk = /(^|\s)(sudo|rm\s+-rf|kill|shutdown|reboot|chmod\s+777)(\s|$)/i.test(text)
    || /(删除|清理|修改系统|安装|卸载|写入配置|执行命令|提权)/.test(text);
  const riskLevel = highRisk ? 'high' : /读取|查看|查询|状态|信息|列出|分析/.test(text) ? 'low' : 'medium';
  const steps = riskLevel === 'high'
    ? ['解析目标并确认影响范围', '等待用户确认高风险操作', '在目标节点沙箱中执行', '回传结果并记录审计']
    : ['解析目标和所需能力', '在目标节点执行受控操作', '回传结果并由云端总结'];
  return { goal: text, risk_level: riskLevel, confirmation_required: highRisk, steps, generated_at: Date.now(), generator: 'zylos-policy-planner-v1' };
}
const NODE_COMMANDS = new Set(['system_info', 'working_directory', 'whoami']);
const MCP_NODE_TOOLS = [
  { name: 'zylos_node_command', description: 'Run one allowlisted read-only diagnostic command on an enrolled node.', inputSchema: { type: 'object', required: ['node_id', 'command'], properties: { node_id: { type: 'string' }, command: { type: 'string', enum: [...NODE_COMMANDS] } } } },
  { name: 'zylos_node_file_list', description: 'List entries inside an enrolled node sandbox.', inputSchema: { type: 'object', required: ['node_id'], properties: { node_id: { type: 'string' }, path: { type: 'string' } } } },
  { name: 'zylos_node_file_read', description: 'Read a file inside an enrolled node sandbox as base64.', inputSchema: { type: 'object', required: ['node_id', 'path'], properties: { node_id: { type: 'string' }, path: { type: 'string' } } } },
  { name: 'zylos_node_file_write', description: 'Write base64 content to a file inside an enrolled node sandbox.', inputSchema: { type: 'object', required: ['node_id', 'path', 'content'], properties: { node_id: { type: 'string' }, path: { type: 'string' }, content: { type: 'string' } } } }
];

function revokeUserClients(userId) {
  for (const client of clients) {
    if (client.identity?.user?.id !== userId) continue;
    try { client.ws.close(4001, 'Session replaced'); } catch { /* socket already closed */ }
  }
}

// Last known state for change detection
let lastStatus = null;
let lastMessageId = 0;

function availableCodexModels() {
  try {
    const cache = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.codex', 'models_cache.json'), 'utf8'));
    return (Array.isArray(cache.models) ? cache.models : [])
      .filter(item => item.visibility === 'list' && typeof item.slug === 'string')
      .map(item => ({ id: item.slug, name: item.display_name || item.slug,
        efforts: (item.supported_reasoning_levels || []).map(level => level.effort).filter(effort => ['low', 'medium', 'high'].includes(effort)) }));
  } catch { return []; }
}

function readModelInfo() {
  try {
    const config = fs.readFileSync(CODEX_CONFIG_FILE, 'utf8');
    const model = config.match(/^\s*model\s*=\s*"([^"]+)"/m)?.[1];
    const reasoningEffort = config.match(/^\s*model_reasoning_effort\s*=\s*"([^"]+)"/m)?.[1];
    return { model: model || 'Not configured', reasoningEffort: reasoningEffort || 'Default' };
  } catch {
    return { model: 'Unavailable', reasoningEffort: 'Unavailable' };
  }
}

/**
 * Read current Claude status together with the configured Codex model.
 */
function readStatus() {
  try {
    if (fs.existsSync(STATUS_FILE)) {
      return { ...JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8')), modelInfo: readModelInfo() };
    }
    return { state: 'unknown', message: 'Status file not found', modelInfo: readModelInfo() };
  } catch (err) {
    return { state: 'error', message: err.message, modelInfo: readModelInfo() };
  }
}

/**
 * Strip internal routing info from message content for display
 */
function stripReplyVia(content) {
  // Remove "---- reply via: ..." suffix
  const idx = content.indexOf(' ---- reply via:');
  if (idx !== -1) {
    return content.substring(0, idx);
  }
  return content;
}

/**
 * Clean message for display (strip internal routing info)
 */
function cleanMessageForDisplay(msg, conversation = null) {
  const cleaned = {
    ...msg,
    content: stripReplyVia(msg.content)
  };
  const classified = classifyConversationMessage(cleaned);
  if (classified.kind === 'media') return classified;
  if (cleaned.direction === 'in') {
    const parsed = splitContentAndAttachments(cleaned.content);
    if (parsed.attachments.length > 0) {
      return {
        ...cleaned,
        content: parsed.content,
        attachments: parsed.attachments.map((attachment) => {
          const result = {
            kind: attachment.kind,
            name: attachment.name,
            size_label: attachment.sizeLabel
          };
          const basename = path.basename(attachment.path || '');
          if (conversation && basename && attachment.path === path.join(MEDIA_DIR, basename)) {
            result.href = `/api/inbound-media/${encodeURIComponent(basename)}?project_id=${encodeURIComponent(conversation.project_id)}&conversation_id=${encodeURIComponent(conversation.id)}`;
          }
          return result;
        })
      };
    }
  }
  return cleaned;
}

/**
 * Get new messages since given ID
 */
function endpointFor(conversation) {
  if (userStore.get(conversation.owner_id)?.role === 'restricted') return `restricted-${conversation.owner_id}-${conversation.id}`;
  const project = wcDb.prepare('SELECT id, runner_status FROM projects WHERE id = ? AND owner_id = ?').get(conversation.project_id, conversation.owner_id);
  if (project?.runner_status === 'running') return `wcp-${project.id}-${conversation.owner_id}-${conversation.id}`;
  return `wc-${conversation.owner_id}-${conversation.id}`;
}

function getConversation(userId, projectId, conversationId) {
  return wcDb.prepare('SELECT * FROM conversations WHERE id = ? AND owner_id = ? AND project_id = ?').get(conversationId, userId, projectId) || null;
}

function ensureConversationGroup(conversation) {
  if (userStore.get(conversation.owner_id)?.role === 'restricted') return;
  const binding = db.prepare('SELECT namespace FROM channel_namespaces WHERE component_name = ?').get('project-console');
  if (!binding) throw new Error('Project console session namespace is unavailable');
  const group = `${binding.namespace}:${groupForEndpoint(endpointFor(conversation))}`;
  db.prepare('INSERT OR IGNORE INTO group_heads (session_group, head_id) VALUES (?, 0)').run(group);
}

function conversationModelConfig(conversation, action, model, effort, kind = 'model') {
  ensureConversationGroup(conversation);
  const args = [path.join(C4_SCRIPT_DIR, kind === 'runtime' ? 'c4-runtime-config.js' : 'c4-model-config.js'), action,
    '--channel', 'project-console', '--session-group', groupForEndpoint(endpointFor(conversation)),
    '--json'];
  if (kind === 'model') args.push('--runtime', 'codex');
  if (action === 'set') args.push('--model', model, '--effort', effort, '--yes');
  if (action === 'reset') args.push('--yes');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { stdio: 'pipe' });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.on('error', reject);
    child.on('close', () => {
      try {
        const result = JSON.parse(output.trim());
        if (!result.ok) throw new Error(result.error?.message || 'Model configuration failed');
        resolve(result.data);
      } catch (error) { reject(error); }
    });
  });
}

function createConversation(userId, projectId, title = 'New conversation') {
  const conversation = { id: crypto.randomUUID(), owner_id: userId, project_id: projectId, title: String(title).trim().slice(0, 80) || 'New conversation', created_at: Date.now(), updated_at: Date.now() };
  wcDb.prepare('INSERT INTO conversations (id, owner_id, project_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(conversation.id, conversation.owner_id, conversation.project_id, conversation.title, conversation.created_at, conversation.updated_at);
  return conversation;
}

function getProject(userId, projectId) {
  return wcDb.prepare('SELECT * FROM projects WHERE id = ? AND owner_id = ?').get(projectId, userId) || null;
}

function workspacePathForProject(ownerId, projectId) {
  return path.join(PROJECT_WORKSPACE_ROOT, ownerId, projectId);
}

function ensureProjectWorkspace(project) {
  if (userStore.get(project.owner_id)?.role === 'restricted') {
    return project;
  }
  const workspacePath = project.workspace_path || workspacePathForProject(project.owner_id, project.id);
  const root = path.resolve(PROJECT_WORKSPACE_ROOT);
  const resolved = path.resolve(workspacePath);
  if (!resolved.startsWith(`${root}${path.sep}`)) throw new Error('Invalid project workspace path');
  fs.mkdirSync(resolved, { recursive: true });
  if (project.workspace_path !== resolved) {
    wcDb.prepare('UPDATE projects SET workspace_path = ? WHERE id = ? AND owner_id = ?').run(resolved, project.id, project.owner_id);
    project.workspace_path = resolved;
  }
  return project;
}

function projectRunnerSession(project) {
  return `codex-project-${project.id}`;
}

function startProjectRunner(project) {
  const owner = userStore.get(project.owner_id);
  if (!owner) throw new Error('Project owner is unavailable');
  if (owner.role === 'restricted') {
    wcDb.prepare("UPDATE projects SET runner_session = NULL, runner_status = 'restricted' WHERE id = ? AND owner_id = ?").run(project.id, owner.id);
    return { ...project, runner_session: null, runner_status: 'restricted' };
  }
  const session = project.runner_session || projectRunnerSession(project);
  const workspacePath = ensureProjectWorkspace(project).workspace_path;
  const exists = spawnSync('tmux', ['has-session', '-t', session], { stdio: 'ignore' }).status === 0;
  if (!exists) {
    const runnerPath = '/home/zylos-cm/.nvm/versions/node/v22.22.3/bin:/usr/local/bin:/usr/bin:/bin';
    const launched = spawnSync('tmux', ['new-session', '-d', '-s', session, '-c', workspacePath, `exec env -u CODEX_CI PATH=${JSON.stringify(runnerPath)} codex --dangerously-bypass-approvals-and-sandbox --no-alt-screen`], { stdio: 'ignore' });
    if (launched.status !== 0) {
      wcDb.prepare("UPDATE projects SET runner_session = ?, runner_status = 'failed' WHERE id = ? AND owner_id = ?").run(session, project.id, project.owner_id);
      return { ...project, runner_session: session, runner_status: 'failed' };
    }
    // A fresh Codex workspace asks once whether to trust its local contents.
    // Project directories are created by this service and contain no user-supplied
    // bootstrap code, so accepting the initial prompt is safe and prevents the
    // first routed message from being stuck behind it.
    const confirmTrust = setTimeout(() => {
      spawnSync('tmux', ['send-keys', '-t', session, 'Enter'], { stdio: 'ignore' });
    }, 750);
    confirmTrust.unref();
    spawnSync('tmux', ['set-option', '-t', session, 'remain-on-exit', 'on'], { stdio: 'ignore' });
  }
  wcDb.prepare("UPDATE projects SET runner_session = ?, runner_status = 'running' WHERE id = ? AND owner_id = ?").run(session, project.id, project.owner_id);
  return { ...project, runner_session: session, runner_status: 'running' };
}

function createProject(userId, title = 'New project', nodeId = null) {
  const project = { id: crypto.randomUUID(), owner_id: userId, title: String(title).trim().slice(0, 80) || 'New project', node_id: nodeId, created_at: Date.now(), updated_at: Date.now() };
  project.workspace_path = workspacePathForProject(project.owner_id, project.id);
  wcDb.prepare('INSERT INTO projects (id, owner_id, title, node_id, workspace_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(project.id, project.owner_id, project.title, project.node_id, project.workspace_path, project.created_at, project.updated_at);
  return startProjectRunner(project);
}

function deleteProject(userId, projectId) {
  const project = getProject(userId, projectId);
  if (!project) return false;

  // Delete only the canonical owner/project directory, never a path persisted
  // in the database, so a project cannot reach outside the workspace root.
  const root = path.resolve(PROJECT_WORKSPACE_ROOT);
  const workspacePath = path.resolve(workspacePathForProject(project.owner_id, project.id));
  if (!workspacePath.startsWith(`${root}${path.sep}`)) throw new Error('Invalid project workspace path');

  // Stop the project's own runner before its working directory is removed.
  spawnSync('tmux', ['kill-session', '-t', projectRunnerSession(project)], { stdio: 'ignore' });
  fs.rmSync(workspacePath, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });

  wcDb.transaction(() => {
    wcDb.prepare('DELETE FROM conversations WHERE project_id = ? AND owner_id = ?').run(project.id, project.owner_id);
    wcDb.prepare('DELETE FROM projects WHERE id = ? AND owner_id = ?').run(project.id, project.owner_id);
  })();
  return true;
}

function titleFromFirstMessage(content) {
  const text = String(content || '').replace(/\s+/g, ' ').trim();
  if (!text) return 'New conversation';
  return text.length > 48 ? `${text.slice(0, 48)}…` : text;
}

function getOrCreateConversation(userId, projectId) {
  const existing = wcDb.prepare('SELECT * FROM conversations WHERE owner_id = ? AND project_id = ? ORDER BY updated_at DESC LIMIT 1').get(userId, projectId);
  return existing || createConversation(userId, projectId);
}

function getNewMessages(sinceId, endpoint, conversation) {
  try {
    const stmt = db.prepare(`
      SELECT id, direction, channel, endpoint_id, content, timestamp
      FROM conversations
      WHERE channel = 'web-console' AND endpoint_id = ? AND id > ?
      ORDER BY timestamp ASC
    `);
    return stmt.all(endpoint, sinceId).map((message) => cleanMessageForDisplay(message, conversation));
  } catch (err) {
    return [];
  }
}

/**
 * Broadcast message to all connected clients
 */
function broadcast(type, data, predicate = () => true) {
  const message = JSON.stringify({ type, data });
  for (const client of clients) {
    if (client.ws.readyState === 1 && predicate(client)) {
      client.ws.send(message);
    }
  }
}

function normalizeAttachmentIds(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((id) => typeof id === 'string' && id.length > 0);
}

function validateSendPayload(content, attachmentIds) {
  if (attachmentIds.length > MAX_ATTACHMENTS) {
    const err = new Error(`Maximum ${MAX_ATTACHMENTS} attachments per message`);
    err.status = 400;
    err.code = 'too_many_attachments';
    throw err;
  }

  if (!String(content || '').trim() && attachmentIds.length === 0) {
    const err = new Error('Message is required');
    err.status = 400;
    err.code = 'message_required';
    throw err;
  }
}

function buildSendContent(content, attachmentEntries) {
  const message = buildAnnotatedContent(content, attachmentEntries);
  if (!message.trim()) {
    const err = new Error('Message is required');
    err.status = 400;
    err.code = 'message_required';
    throw err;
  }
  return message;
}

function sendToC4(content, endpoint) {
  const c4Receive = path.join(C4_SCRIPT_DIR, 'c4-receive.js');

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      c4Receive,
      '--channel', 'web-console',
      '--endpoint', endpoint,
      '--content', content
    ], { stdio: 'pipe' });

    let stderr = '';
    child.stderr.on('data', (data) => { stderr += data; });
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        const err = new Error(stderr || 'Failed to send message');
        err.status = 500;
        err.code = 'send_failed';
        reject(err);
      }
    });
    child.on('error', (err) => {
      err.status = 500;
      err.code = 'send_failed';
      reject(err);
    });
  });
}

async function sendConsoleMessage({ content, attachmentIds, sessionId, userId, conversation }) {
  const ids = normalizeAttachmentIds(attachmentIds);
  validateSendPayload(content, ids);

  let attachmentEntries = [];
  if (ids.length > 0) {
    attachmentEntries = uploadRegistry.getMany(ids, sessionId, userId);
    if (attachmentEntries.length !== ids.length) {
      const err = new Error('Attachment upload id is invalid or expired');
      err.status = 400;
      err.code = 'invalid_attachment';
      throw err;
    }
  }

  const actor = userStore.get(userId);
  if (!actor || sessionStore.get(sessionId)?.user_id !== userId) {
    const err = new Error('Authentication required'); err.status = 401; throw err;
  }
  if (actor.role === 'restricted') {
    const scope = restrictedScope(userId, conversation);
    const attachments = attachmentEntries.map((entry) => {
      const safePath = resolveAllowedPathSync(entry.path, [MEDIA_DIR]);
      if (!safePath) throw new Error('Invalid attachment path');
      const fd = fs.openSync(safePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || stat.size > MAX_UPLOAD_BYTES) throw new Error('Invalid attachment');
        return { id: entry.id, name: entry.name, data: fs.readFileSync(fd) };
      } finally { fs.closeSync(fd); }
    });
    await restrictedEngine.start({ ...scope, content, attachments });
    if (ids.length) uploadRegistry.consumeMany(ids, sessionId, userId, conversation.id);
    wcDb.prepare('UPDATE conversations SET updated_at = ? WHERE id = ? AND owner_id = ?')
      .run(Date.now(), conversation.id, userId);
    if (conversation.title === 'New conversation') wcDb.prepare('UPDATE conversations SET title = ? WHERE id = ? AND owner_id = ?')
      .run(titleFromFirstMessage(content), conversation.id, userId);
    usageAudit.log({ userId, eventType: 'message_sent', projectId: conversation.project_id, conversationId: conversation.id });
    return;
  }
  const combined = buildSendContent(content, attachmentEntries);
  if (ids.length > 0) {
    attachmentEntries = uploadRegistry.consumeMany(ids, sessionId, userId, conversation.id);
    if (!attachmentEntries) {
      const err = new Error('Attachment upload id is invalid or expired');
      err.status = 400;
      err.code = 'invalid_attachment';
      throw err;
    }
  }
  try {
    await sendToC4(combined, endpointFor(conversation));
  } catch (err) {
    uploadRegistry.restoreMany(attachmentEntries);
    throw err;
  }
  wcDb.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(Date.now(), conversation.id);
  if (conversation.title === 'New conversation') {
    wcDb.prepare('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?')
      .run(titleFromFirstMessage(content), Date.now(), conversation.id);
  }
  usageAudit.log({
    userId,
    eventType: 'message_sent',
    projectId: conversation.project_id,
    conversationId: conversation.id,
    details: { characters: String(content || '').length, attachments: attachmentEntries.length }
  });
  return {
    content: combined,
    attachments: attachmentEntries.map((entry) => ({
      kind: entry.kind,
      name: entry.name,
      size_label: entry.sizeLabel || null
    }))
  };
}

function jsonError(res, err) {
  return res.status(err.status || 500).json({
    success: false,
    error: err.code || err.message || 'request_failed',
    message: err.message
  });
}

function getMediaRow(messageId, endpoint) {
  const row = db.prepare(`
    SELECT id, direction, channel, endpoint_id, content, timestamp
    FROM conversations
    WHERE id = ?
  `).get(messageId);

  if (!row || row.direction !== 'out' || row.channel !== 'web-console' || row.endpoint_id !== endpoint) {
    return null;
  }

  const media = parseMediaContent(row.content);
  if (!media) return null;
  return { row, media };
}

/**
 * Check for status changes and new messages
 */
function checkUpdates() {
  // Check status changes
  const currentStatus = readStatus();
  if (!lastStatus || currentStatus.state !== lastStatus.state || currentStatus.modelInfo?.model !== lastStatus.modelInfo?.model || currentStatus.modelInfo?.reasoningEffort !== lastStatus.modelInfo?.reasoningEffort) {
    lastStatus = currentStatus;
    broadcast('status', currentStatus, (client) => validClient(client) && client.identity.user.role !== 'restricted');
  }

  for (const client of clients) {
    if (!validClient(client)) { client.ws.close(4001, 'Authentication required'); continue; }
    if (client.identity.user.role === 'restricted') broadcast('status', statusForUser(client.identity.user), (candidate) => candidate === client);
  }

  // Check for new messages
  const newMessages = (() => {
    try {
      return db.prepare(`SELECT id, direction, channel, endpoint_id, content, timestamp FROM conversations WHERE channel = 'web-console' AND id > ? ORDER BY timestamp ASC`).all(lastMessageId);
    } catch { return []; }
  })();
  if (newMessages.length > 0) {
    lastMessageId = Math.max(...newMessages.map(m => m.id));
    for (const client of clients) {
      if (!validClient(client) || client.identity.user.role === 'restricted') continue;
      const scoped = newMessages
        .filter((message) => message.endpoint_id === client.endpoint)
        .map((message) => cleanMessageForDisplay(message, client.conversation));
      if (scoped.length > 0) broadcast('messages', scoped, (candidate) => candidate === client);
    }
  }
}

// Start update checker (every 500ms for responsiveness)
setInterval(checkUpdates, 500);

// Initialize lastMessageId
try {
  const stmt = db.prepare(`SELECT MAX(id) as maxId FROM conversations WHERE channel = 'web-console'`);
  const result = stmt.get();
  lastMessageId = result?.maxId || 0;
} catch (err) {
  // Ignore
}

/**
 * WebSocket connection handler
 */
wss.on('connection', (ws, req) => {
  if (!isAuthenticated(req)) {
    ws.close(4001, 'Authentication required');
    return;
  }

  const identity = getIdentity(req);
  const client = { ws, identity, endpoint: null, conversation: null };

  clients.add(client);
  console.log(`WebSocket client connected (${clients.size} total)`);

  // Send current status immediately
  const status = statusForUser(identity.user);
  ws.send(JSON.stringify({ type: 'status', data: status }));

  // Handle client messages
  ws.on('message', async (data) => {
    try {
      if (!validClient(client)) { ws.close(4001, 'Authentication required'); return; }
      const msg = JSON.parse(data);

      if (msg.type === 'send') {
        const tempId = msg.tempId; // Track client's temp ID
        try {
          const conversation = getConversation(identity.user.id, msg.projectId, msg.conversationId);
          if (!conversation) throw new Error('Conversation not found');
          await sendConsoleMessage({
            content: msg.content || '',
            attachmentIds: msg.attachments,
            sessionId: identity.sessionId,
            userId: identity.user.id,
            conversation
          });
          ws.send(JSON.stringify({ type: 'sent', success: true, tempId }));
        } catch (err) {
          ws.send(JSON.stringify({
            type: 'sent',
            success: false,
            error: err.code || err.message,
            message: err.message,
            tempId
          }));
        }
      }
      if (msg.type === 'select_conversation') {
        const conversation = getConversation(identity.user.id, msg.projectId, msg.conversationId);
        if (!conversation) throw new Error('Conversation not found');
          client.endpoint = endpointFor(conversation);
          client.conversation = conversation;
      }
    } catch (err) {
      // Ignore invalid messages
    }
  });

  ws.on('close', () => {
    clients.delete(client);
    console.log(`WebSocket client disconnected (${clients.size} remaining)`);
  });

  ws.on('error', (err) => {
    console.error('WebSocket error:', err.message);
    clients.delete(client);
  });
});

/**
 * Node Control channel. A connecting agent must prove possession of its
 * per-node secret in an explicit hello message before it receives an online
 * state. P0 deliberately accepts heartbeats only: no command/file/MCP event
 * is implemented on this socket. P1.1 adds diagnostics and task-state
 * envelopes, but does not execute tasks yet.
 */
nodeWss.on('connection', (ws) => {
  let nodeId = null;
  const helloDeadline = setTimeout(() => {
    if (!nodeId) ws.close(4003, 'Node hello required');
  }, 10_000);

  const reject = (reason) => {
    if (nodeId) nodeControl.recordError(nodeId, reason);
    try { ws.send(JSON.stringify({ type: 'node.error', error: reason })); } catch { /* socket closed */ }
    ws.close(4003, reason);
  };
  const acceptHeartbeat = (payload = {}) => {
    if (!nodeControl.heartbeat(nodeId, payload)) return reject('Node is unavailable');
    ws.send(JSON.stringify({ type: 'node.heartbeat_ack', at: Date.now() }));
  };

  ws.on('message', (raw) => {
    let message;
    try { message = JSON.parse(String(raw)); } catch { return reject('Invalid node message'); }
    if (!nodeId) {
  if (message?.type !== 'node.hello' || ![1, 2, 3].includes(message?.protocolVersion)) return reject('Unsupported node protocol');
      const node = nodeControl.authenticate(message.nodeId, message.token);
      if (!node) return reject('Node authentication failed');
      nodeId = node.id;
      clearTimeout(helloDeadline);
      const previous = nodeClients.get(nodeId);
      if (previous && previous !== ws) previous.close(4002, 'Node connection replaced');
      nodeClients.set(nodeId, ws);
      acceptHeartbeat(message.data || {});
      nodeControl.connected(nodeId, { protocolVersion: message.protocolVersion, capabilities: message.data?.capabilities });
      ws.send(JSON.stringify({ type: 'node.ready', protocolVersion: 3, heartbeatIntervalMs: 30_000, serverCapabilities: ['heartbeat', 'diagnostics', 'task-state', 'file-list', 'file-read', 'file-write'] }));
      return;
    }
    if (message?.type === 'node.heartbeat') return acceptHeartbeat(message.data || {});
    if (message?.type === 'node.command_result') {
      const task = nodeTasks.get(String(message.taskId || ''));
      if (!task || task.node_id !== nodeId) return reject('Unknown command task');
      task.status = message.status === 'completed' ? 'completed' : 'failed';
      task.output = String(message.output || '').slice(0, 32 * 1024);
      // `system_info` is the authoritative runtime identity. Older nodes can
      // keep a stale enrollment/heartbeat version, so reconcile it whenever
      // the diagnostic command reports the actual agent binary version.
      const reportedAgentVersion = /(?:^|\n)agent=([^\s\r\n]+)/i.exec(task.output)?.[1];
      if (reportedAgentVersion) wcDb.prepare('UPDATE nodes SET agent_version = ?, last_seen_at = ? WHERE id = ?').run(reportedAgentVersion.slice(0, 40), Date.now(), nodeId);
      task.error = message.error ? String(message.error).slice(0, 300) : null;
      task.finished_at = Date.now();
      nodeControl.audit({ nodeId, eventType: 'node_command_result', details: { task_id: task.id, status: task.status, output_bytes: Buffer.byteLength(task.output), error: task.error } });
      recordNodeSessionEvent({ sessionId: task.session_id, nodeId, eventType: 'task_result', taskId: task.id, status: task.status, details: { command: task.command, output: task.output, error: task.error } });
      if (task.session_id) wcDb.prepare('UPDATE node_sessions SET status = ?, updated_at = ? WHERE id = ?').run('active', Date.now(), task.session_id);
      return;
    }
    if (message?.type === 'node.file_result') {
      const task = nodeTasks.get(String(message.taskId || ''));
      if (!task || task.node_id !== nodeId || task.kind !== 'file') return reject('Unknown file task');
      task.status = message.status === 'completed' ? 'completed' : 'failed';
      task.data = message.data || null;
      task.error = message.error ? String(message.error).slice(0, 300) : null;
      task.finished_at = Date.now();
      nodeControl.audit({ nodeId, eventType: 'node_file_result', details: { task_id: task.id, operation: task.operation, status: task.status, error: task.error } });
      recordNodeSessionEvent({ sessionId: task.session_id, nodeId, eventType: 'task_result', taskId: task.id, status: task.status, details: { operation: task.operation, data: task.data, error: task.error } });
      if (task.session_id) wcDb.prepare('UPDATE node_sessions SET status = ?, updated_at = ? WHERE id = ?').run('active', Date.now(), task.session_id);
      return;
    }
    if (message?.type === 'node.session_history_result') {
      const pending = nodeHistoryRequests.get(String(message.requestId || ''));
      if (!pending) return;
      nodeHistoryRequests.delete(String(message.requestId));
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(String(message.error)));
      else pending.resolve({
        session_id: message.sessionId,
        cursor: Number(message.cursor) || 0,
        events: Array.isArray(message.events) ? message.events : [],
        summary: typeof message.summary === 'string' ? message.summary : ''
      });
      return;
    }
    if (message?.type === 'node.diagnostic') {
      nodeControl.audit({ nodeId, eventType: 'node_diagnostic', details: message.data || {} });
      return ws.send(JSON.stringify({ type: 'node.diagnostic_ack', at: Date.now() }));
    }
    if (message?.type === 'node.task_state') {
      nodeControl.audit({ nodeId, eventType: 'node_task_state', details: message.data || {} });
      return ws.send(JSON.stringify({ type: 'node.task_state_ack', at: Date.now() }));
    }
    reject('Unsupported node message');
  });

  ws.on('close', () => {
    clearTimeout(helloDeadline);
    if (nodeId && nodeClients.get(nodeId) === ws) {
      nodeClients.delete(nodeId);
      nodeControl.markOffline(nodeId);
      nodeControl.audit({ nodeId, eventType: 'node_disconnected' });
    }
  });
  ws.on('error', () => { /* close handler owns cleanup */ });
});

server.on('upgrade', (req, socket, head) => {
  let pathname = '';
  try { pathname = new URL(req.url, 'http://localhost').pathname; } catch { socket.destroy(); return; }
  const target = pathname === '/api/node-control/socket' ? nodeWss : pathname === '/' || pathname === '/console/' || pathname === '/console' ? wss : null;
  if (!target) return socket.destroy();
  target.handleUpgrade(req, socket, head, (ws) => target.emit('connection', ws, req));
});

/**
 * Get Claude status (HTTP fallback)
 */
app.get('/api/status', (req, res) => {
  res.json(statusForUser(getIdentity(req).user));
});

/**
 * Get conversation history
 */
app.get('/api/conversations', async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 50;
    const identity = getIdentity(req);
    const conversation = getConversation(identity.user.id, req.query.project_id, req.query.conversation_id);
    if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
    if (identity.user.role === 'restricted') return res.json(await restrictedEngine.history(restrictedScope(identity.user.id, conversation), { limit }));

    // channel is caller-controlled; 'void' is the internal record-only
    // channel (#689) and must never reach a display surface.
    const stmt = db.prepare(`
      SELECT id, direction, channel, endpoint_id, content, timestamp
      FROM conversations
      WHERE channel = 'web-console' AND endpoint_id = ?
      ORDER BY timestamp DESC
      LIMIT ?
    `);

    const conversations = stmt.all(endpointFor(conversation), limit).map((message) => cleanMessageForDisplay(message, conversation));
    const nodeSession = identity.user.role === 'restricted' ? null : wcDb.prepare("SELECT * FROM node_sessions WHERE user_id = ? AND project_id = ? AND conversation_id = ? AND status != 'closed' ORDER BY updated_at DESC LIMIT 1")
      .get(identity.user.id, conversation.project_id, conversation.id);
    if (nodeSession) {
      const pending = wcDb.prepare("SELECT * FROM node_session_events WHERE session_id = ? AND event_type = 'task_dispatched' ORDER BY created_at DESC, id DESC LIMIT 1").get(nodeSession.id);
      if (pending) {
        const finished = wcDb.prepare("SELECT 1 FROM node_session_events WHERE session_id = ? AND task_id = ? AND event_type = 'task_result' LIMIT 1").get(nodeSession.id, pending.task_id);
        const response = db.prepare("SELECT id, timestamp, content FROM conversations WHERE channel = 'web-console' AND endpoint_id = ? AND direction = 'out' AND timestamp >= ? ORDER BY timestamp ASC LIMIT 1")
          .get(endpointFor(conversation), pending.created_at);
        if (!finished && response) {
          const nodeClient = nodeClients.get(nodeSession.node_id);
          if (nodeClient?.readyState === 1) nodeClient.send(JSON.stringify({ type: 'node.session_message', data: { sessionId: nodeSession.id, role: 'assistant', content: String(response.content || '').slice(0, 32 * 1024) } }));
          recordNodeSessionEvent({ sessionId: nodeSession.id, nodeId: nodeSession.node_id, eventType: 'task_result', taskId: pending.task_id, status: 'completed', details: { message_id: response.id, response_characters: String(response.content || '').length } });
          wcDb.prepare('UPDATE node_sessions SET status = ?, updated_at = ? WHERE id = ?').run('active', Date.now(), nodeSession.id);
        }
      }
    }
    res.json(conversations.reverse());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Get all recent conversations (for display)
 */
app.get('/api/conversations/recent', (req, res) => {
  req.query.conversation_id = req.query.conversation_id || '';
  return res.redirect(307, `/api/conversations?conversation_id=${encodeURIComponent(req.query.conversation_id)}&limit=${encodeURIComponent(req.query.limit || 100)}`);
});

/**
 * Upload one attachment for a later send call
 */
app.post('/api/upload', (req, res) => {
  upload.single('file')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          success: false,
          error: 'upload_too_large',
          message: `File exceeds ${MAX_UPLOAD_MB}MB limit`
        });
      }
      return res.status(400).json({ success: false, error: 'upload_failed', message: err.message });
    }

    if (!req.file) {
      return res.status(400).json({ success: false, error: 'file_required' });
    }

    const identity = getIdentity(req);
    const name = sanitizeDisplayName(req.file.originalname, 'attachment');
    const entry = uploadRegistry.add({
      sessionId: identity.sessionId,
      userId: identity.user.id,
      path: req.file.path,
      name,
      size: req.file.size,
      sizeLabel: req.file.size < 1024 ? `${req.file.size}B`
        : req.file.size < 1024 * 1024 ? `${(req.file.size / 1024).toFixed(1)}KB`
          : `${(req.file.size / (1024 * 1024)).toFixed(1)}MB`,
      mime: req.file.mimetype || 'application/octet-stream',
      kind: uploadKind(req.file)
    });
    usageAudit.log({
      userId: identity.user.id,
      eventType: 'attachment_uploaded',
      details: { bytes: req.file.size, kind: entry.kind }
    });

    return res.json({
      id: entry.id,
      name: entry.name,
      size: entry.size,
      mime: entry.mime,
      kind: entry.kind
    });
  });
});

/**
 * Send message to Claude (HTTP fallback)
 */
app.post('/api/send', (req, res) => {
  const identity = getIdentity(req);
  const conversation = getConversation(identity.user.id, req.body.projectId, req.body.conversationId);
  console.error('[node-session-debug] send', { user: identity.user.id, project: req.body.projectId, conversation: req.body.conversationId, found: Boolean(conversation) });
  if (!conversation) return res.status(404).json({ success: false, error: 'conversation_not_found' });
  const nodeSession = identity.user.role === 'restricted' ? null : wcDb.prepare("SELECT * FROM node_sessions WHERE user_id = ? AND project_id = ? AND conversation_id = ? AND status != 'closed' ORDER BY updated_at DESC LIMIT 1")
    .get(identity.user.id, conversation.project_id, conversation.id);
  const taskId = nodeSession ? crypto.randomUUID() : null;
  if (nodeSession) {
    recordNodeSessionEvent({ sessionId: nodeSession.id, nodeId: nodeSession.node_id, eventType: 'task_requested', taskId, status: 'queued', details: { goal: String(req.body.message || '').slice(0, 4000), source: 'conversation' } });
    wcDb.prepare('UPDATE node_sessions SET status = ?, updated_at = ? WHERE id = ?').run('running', Date.now(), nodeSession.id);
    const nodeClient = nodeClients.get(nodeSession.node_id);
    if (nodeClient?.readyState === 1) {
      nodeClient.send(JSON.stringify({ type: 'node.session_message', data: { sessionId: nodeSession.id, role: 'user', content: String(req.body.message || '').slice(0, 32 * 1024) } }));
    }
  }
  sendConsoleMessage({
    content: req.body.message || '',
    attachmentIds: req.body.attachments,
    sessionId: identity.sessionId,
    userId: identity.user.id,
    conversation
  }).then(() => {
    console.error('[node-session-debug] send-ok', { task: taskId, nodeSession: Boolean(nodeSession) });
    if (nodeSession) recordNodeSessionEvent({ sessionId: nodeSession.id, nodeId: nodeSession.node_id, eventType: 'task_dispatched', taskId, status: 'running', details: { conversation_id: conversation.id } });
    res.json({ success: true, message: 'Message sent to Claude', task_id: taskId });
  }).catch((err) => { console.error('[node-session-debug] send-failed', err.stack || err.message); jsonError(res, err); });
});

app.get('/api/me', (req, res) => {
  const identity = getIdentity(req);
  res.json({ user: identity.user });
});

app.get('/api/capabilities', (req, res) => {
  const identity = getIdentity(req);
  const capabilities = USER_CAPABILITIES
    .filter((capability) => identity.user.role !== 'restricted' || ['projects', 'attachments', 'usage'].includes(capability.id))
    .filter((capability) => !capability.adminOnly || identity.user.role === 'admin')
    .filter((capability) => !capability.skillPath || fs.existsSync(capability.skillPath))
    .map(({ skillPath: _skillPath, adminOnly: _adminOnly, ...capability }) => capability);
  res.json({ capabilities });
});

app.get('/api/usage/me', (req, res) => {
  const identity = getIdentity(req);
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 20, 1), 50);
  res.json(usageAudit.personalUsage(identity.user.id, limit));
});

app.get('/api/projects', (req, res) => {
  const identity = getIdentity(req);
  const projects = wcDb.prepare('SELECT * FROM projects WHERE owner_id = ? AND node_id IS NULL ORDER BY updated_at DESC').all(identity.user.id)
    .map(ensureProjectWorkspace)
    .map((project) => project.runner_status === 'running' ? startProjectRunner(project) : project);
  res.json(projects.map(({ id, title, created_at, updated_at }) => ({ id, title, created_at, updated_at })));
});

app.post('/api/projects', (req, res) => {
  const identity = getIdentity(req);
  const project = createProject(identity.user.id, req.body.title);
  usageAudit.log({ userId: identity.user.id, eventType: 'project_created', projectId: project.id });
  res.status(201).json(project);
});

app.patch('/api/projects/:id', (req, res) => {
  const identity = getIdentity(req);
  const project = getProject(identity.user.id, req.params.id);
  const title = String(req.body.title || '').trim().slice(0, 80);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  if (!title) return res.status(400).json({ error: 'Project name is required' });
  const updatedAt = Date.now();
  wcDb.prepare('UPDATE projects SET title = ?, updated_at = ? WHERE id = ? AND owner_id = ?').run(title, updatedAt, project.id, identity.user.id);
  res.json({ ...project, title, updated_at: updatedAt });
});

app.delete('/api/projects/:id', (req, res) => {
  const identity = getIdentity(req);
  try {
    if (!deleteProject(identity.user.id, req.params.id)) return res.status(404).json({ error: 'Project not found' });
    usageAudit.log({ userId: identity.user.id, eventType: 'project_deleted', projectId: req.params.id });
    res.json({ success: true });
  } catch (err) {
    console.error('Failed to delete project:', err);
    res.status(500).json({ error: 'Could not delete project' });
  }
});

app.get('/api/conversation-list', (req, res) => {
  const identity = getIdentity(req);
  const project = getProject(identity.user.id, req.query.project_id);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  const conversations = wcDb.prepare('SELECT id, title, created_at, updated_at FROM conversations WHERE owner_id = ? AND project_id = ? ORDER BY updated_at DESC').all(identity.user.id, project.id);
  res.json(conversations);
});

app.post('/api/conversations', (req, res) => {
  const identity = getIdentity(req);
  const project = getProject(identity.user.id, req.body.projectId);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  const conversation = createConversation(identity.user.id, project.id, req.body.title);
  usageAudit.log({ userId: identity.user.id, eventType: 'conversation_created', projectId: project.id, conversationId: conversation.id });
  res.status(201).json(conversation);
});

app.get('/api/models', (req, res) => {
  const identity = getIdentity(req);
  if (identity.user.role === 'restricted') return res.status(403).json({ error: 'Model is administrator managed' });
  res.json(availableCodexModels());
});

app.get('/api/conversations/:id/model', async (req, res) => {
  const identity = getIdentity(req);
  const conversation = getConversation(identity.user.id, req.query.project_id, req.params.id);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  if (identity.user.role === 'restricted') return res.status(403).json({ error: 'Model is administrator managed' });
  try { res.json(await conversationModelConfig(conversation, 'get')); }
  catch (error) { res.status(500).json({ error: error.message }); }
});

app.put('/api/conversations/:id/model', async (req, res) => {
  const identity = getIdentity(req);
  const conversation = getConversation(identity.user.id, req.body.projectId, req.params.id);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  if (identity.user.role === 'restricted') return res.status(403).json({ error: 'Model is administrator managed' });
  const reset = req.body.inherit === true;
  const model = typeof req.body.model === 'string' ? req.body.model.trim() : '';
  const effort = typeof req.body.effort === 'string' ? req.body.effort.trim() : '';
  const selected = availableCodexModels().find(item => item.id === model);
  if (!reset && (!selected || !selected.efforts.includes(effort)))
    return res.status(400).json({ error: 'Invalid model or reasoning effort' });
  try {
    if (reset) {
      await conversationModelConfig(conversation, 'reset');
      await conversationModelConfig(conversation, 'reset', null, null, 'runtime');
      res.json(await conversationModelConfig(conversation, 'get'));
    } else res.json(await conversationModelConfig(conversation, 'set', model, effort));
  }
  catch (error) { res.status(400).json({ error: error.message }); }
});

app.patch('/api/conversations/:id', (req, res) => {
  const identity = getIdentity(req);
  const conversation = getConversation(identity.user.id, req.body.projectId, req.params.id);
  const title = String(req.body.title || '').trim().slice(0, 80);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  if (!title) return res.status(400).json({ error: 'Conversation name is required' });
  wcDb.prepare('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?').run(title, Date.now(), conversation.id);
  res.json({ ...conversation, title, updated_at: Date.now() });
});

app.delete('/api/conversations/:id', (req, res) => {
  const identity = getIdentity(req);
  const conversation = getConversation(identity.user.id, req.query.project_id, req.params.id);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  // C4 messages remain retained for audit; removing this index entry only removes it from this user's workspace.
  wcDb.prepare('DELETE FROM conversations WHERE id = ? AND owner_id = ?').run(conversation.id, identity.user.id);
  usageAudit.log({ userId: identity.user.id, eventType: 'conversation_deleted', projectId: conversation.project_id, conversationId: conversation.id });
  res.json({ success: true });
});

function requireAdmin(req, res, next) {
  const identity = getIdentity(req);
  if (identity?.user.role !== 'admin') return res.status(403).json({ error: 'Administrator access required' });
  next();
}

// Enrollment is intentionally the only unauthenticated Node Control HTTP
// endpoint. Codes are high-entropy, single-use and short-lived; this small
// in-memory limiter makes blind remote guessing unattractive without keeping
// source IP data in the audit database.
const enrollmentAttempts = new Map();
function allowEnrollmentAttempt(req) {
  const address = String(req.ip || req.socket?.remoteAddress || 'unknown');
  const now = Date.now();
  const windowMs = 60_000;
  const entry = enrollmentAttempts.get(address) || { startedAt: now, count: 0 };
  if (now - entry.startedAt >= windowMs) { entry.startedAt = now; entry.count = 0; }
  entry.count += 1;
  enrollmentAttempts.set(address, entry);
  return entry.count <= 8;
}

app.post('/api/node-control/enroll', (req, res) => {
  if (!allowEnrollmentAttempt(req)) return res.status(429).json({ error: 'Too many enrollment attempts; retry shortly' });
  try {
    const node = nodeControl.enroll({
      code: req.body?.code,
      name: req.body?.name,
      platform: req.body?.platform,
      architecture: req.body?.architecture,
      agentVersion: req.body?.agent_version
    });
    res.status(201).json({ node_id: node.nodeId, node_token: node.nodeToken, protocol_version: 1 });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/admin/node-enrollment-tokens', requireAdmin, (req, res) => {
  const requested = Number.parseInt(req.body?.expires_minutes, 10);
  const minutes = Number.isFinite(requested) ? Math.min(Math.max(requested, 1), 60) : 15;
  const enrollment = nodeControl.createEnrollment({
    createdBy: getIdentity(req).user.id,
    label: req.body?.label,
    ttlMs: minutes * 60_000
  });
  res.status(201).json({ id: enrollment.id, code: enrollment.code, expires_at: enrollment.expiresAt });
});

app.get('/api/admin/nodes', requireAdmin, (_req, res) => res.json({ nodes: nodeControl.list() }));

app.post('/api/admin/node-sessions', requireAdmin, (req, res) => {
  try {
    const identity = getIdentity(req);
    console.error('[node-session-debug] create', { user: identity.user.id, node: req.body?.node_id });
    const session = createNodeSession({
      userId: identity.user.id,
      nodeId: String(req.body?.node_id || ''),
      projectId: req.body?.project_id || null,
      conversationId: req.body?.conversation_id || null
    });
    console.error('[node-session-debug] created', { id: session.id, project: session.project_id, conversation: session.conversation_id });
    res.status(201).json({ session });
  } catch (error) {
    console.error('[node-session-debug] create-failed', error.stack || error.message);
    res.status(400).json({ error: error.message });
  }
});

app.get('/api/admin/node-sessions', requireAdmin, (req, res) => {
  const identity = getIdentity(req);
  const nodeId = req.query.node_id ? String(req.query.node_id) : null;
  const sessions = wcDb.prepare(`SELECT * FROM node_sessions WHERE user_id = ? AND (? IS NULL OR node_id = ?)
    ORDER BY updated_at DESC LIMIT 50`).all(identity.user.id, nodeId, nodeId);
  res.json({ sessions });
});

app.get('/api/admin/node-sessions/:id/events', requireAdmin, (req, res) => {
  const identity = getIdentity(req);
  const session = getNodeSession(identity.user.id, req.params.id);
  if (!session) return res.status(404).json({ error: 'Node session not found' });
  const events = wcDb.prepare(`SELECT id, session_id, node_id, event_type, task_id, status, details_json, created_at
    FROM node_session_events WHERE session_id = ? ORDER BY created_at ASC, id ASC`).all(session.id)
    .map((event) => ({ ...event, details: event.details_json ? JSON.parse(event.details_json) : null }));
  res.json({ session, events });
});

app.get('/api/admin/node-sessions/:id/local-events', requireAdmin, async (req, res) => {
  const identity = getIdentity(req);
  const session = getNodeSession(identity.user.id, req.params.id);
  if (!session) return res.status(404).json({ error: 'Node session not found' });
  const cursor = Math.max(Number.parseInt(req.query.cursor, 10) || 0, 0);
  try {
    const result = await requestNodeHistory(session.node_id, session.id, cursor, 500);
    res.json(result);
  } catch (error) {
    res.status(409).json({ error: error.message, cursor });
  }
});

app.get('/api/admin/node-sessions/:id/local-context', requireAdmin, async (req, res) => {
  const identity = getIdentity(req);
  const session = getNodeSession(identity.user.id, req.params.id);
  if (!session) return res.status(404).json({ error: 'Node session not found' });
  try {
    const result = await requestNodeContext(session.node_id, session.id);
    res.json({ session_id: session.id, summary: result.summary || '', cursor: result.cursor || 0 });
  } catch (error) {
    res.status(409).json({ error: error.message });
  }
});

app.post('/api/admin/node-sessions/:id/plan', requireAdmin, async (req, res) => {
  const identity = getIdentity(req);
  const session = getNodeSession(identity.user.id, req.params.id);
  if (!session) return res.status(404).json({ error: 'Node session not found' });
  const plan = buildNodePlan(req.body?.goal);
  // The node is the source of truth for conversation context. Planning should
  // remain available when a node is offline, so context retrieval is best effort
  // and its availability is recorded in the plan/audit metadata.
  let localContext = '';
  let localContextCursor = 0;
  let localContextStatus = 'unavailable';
  try {
    const context = await requestNodeContext(session.node_id, session.id);
    localContext = String(context?.summary || '').slice(0, 12_000);
    localContextCursor = Number(context?.cursor || 0);
    localContextStatus = localContext ? 'available' : 'empty';
  } catch (error) {
    localContextStatus = 'unavailable';
    recordNodeSessionEvent({ sessionId: session.id, nodeId: session.node_id, eventType: 'local_context_unavailable', status: 'offline', details: { error: error.message } });
  }
  plan.local_context = localContext;
  plan.local_context_cursor = localContextCursor;
  plan.local_context_status = localContextStatus;
  wcDb.prepare(`UPDATE node_sessions SET goal = ?, risk_level = ?, plan_json = ?, confirmation_required = ?, status = ?, updated_at = ? WHERE id = ?`)
    .run(plan.goal, plan.risk_level, JSON.stringify(plan), plan.confirmation_required ? 1 : 0, plan.confirmation_required ? 'waiting_confirmation' : 'active', Date.now(), session.id);
  recordNodeSessionEvent({ sessionId: session.id, nodeId: session.node_id, eventType: 'plan_generated', status: plan.risk_level, details: { ...plan, local_context: undefined } });
  res.status(201).json({ plan, session: wcDb.prepare('SELECT * FROM node_sessions WHERE id = ?').get(session.id) });
});

app.patch('/api/admin/node-sessions/:id', requireAdmin, (req, res) => {
  const identity = getIdentity(req);
  const session = getNodeSession(identity.user.id, req.params.id);
  if (!session) return res.status(404).json({ error: 'Node session not found' });
  const status = String(req.body?.status || 'closed');
  if (!['active', 'waiting_confirmation', 'running', 'offline', 'closed'].includes(status)) return res.status(400).json({ error: 'Invalid session status' });
  const closedAt = status === 'closed' ? Date.now() : null;
  wcDb.prepare('UPDATE node_sessions SET status = ?, updated_at = ?, closed_at = ? WHERE id = ?').run(status, Date.now(), closedAt, session.id);
  recordNodeSessionEvent({ sessionId: session.id, nodeId: session.node_id, eventType: 'session_status', status });
  res.json({ session: wcDb.prepare('SELECT * FROM node_sessions WHERE id = ?').get(session.id) });
});

function runNodeTask({ nodeId, kind, command, operation, filePath, content, actorUserId }) {
  const client = nodeClients.get(nodeId);
  if (!client || client.readyState !== 1) return Promise.reject(new Error('Node is offline'));
  const taskId = crypto.randomUUID();
  const task = { id: taskId, kind, node_id: nodeId, command, operation, path: filePath, status: 'queued', output: '', data: null, error: null, created_at: Date.now(), finished_at: null, actor_user_id: actorUserId };
  nodeTasks.set(taskId, task);
  const payload = kind === 'command' ? { taskId, command, timeoutMs: 30_000 } : { taskId, operation, path: filePath || '.', content };
  nodeControl.audit({ nodeId, actorUserId, eventType: kind === 'command' ? 'node_command_requested' : 'node_file_requested', details: { task_id: taskId, command, operation, path: filePath } });
  client.send(JSON.stringify({ type: kind === 'command' ? 'node.command' : 'node.file_request', taskId, data: payload }));
  task.status = 'running';
  return new Promise((resolve) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const current = nodeTasks.get(taskId);
      if (!current || ['completed', 'failed', 'cancelled'].includes(current.status) || Date.now() - started > 30_000) {
        clearInterval(timer);
        if (current && current.status === 'running' && Date.now() - started > 30_000) { current.status = 'failed'; current.error = 'Task timed out'; current.finished_at = Date.now(); }
        resolve(current || task);
      }
    }, 100);
  });
}

app.post('/api/mcp', requireAdmin, async (req, res) => {
  const request = req.body || {};
  const jsonrpc = request.jsonrpc || '2.0';
  const id = request.id ?? null;
  const reply = (result) => res.json({ jsonrpc, id, result });
  const error = (code, message) => res.json({ jsonrpc, id, error: { code, message } });
  if (request.method === 'tools/list') return reply({ tools: MCP_NODE_TOOLS });
  if (request.method !== 'tools/call') return error(-32601, 'Only tools/list and tools/call are supported');
  const name = request.params?.name;
  const args = request.params?.arguments || {};
  if (!MCP_NODE_TOOLS.some((tool) => tool.name === name)) return error(-32602, 'Unknown tool');
  const nodeId = String(args.node_id || '');
  if (!nodeId) return error(-32602, 'node_id is required');
  try {
    let task;
    if (name === 'zylos_node_command') {
      if (!NODE_COMMANDS.has(String(args.command))) return error(-32602, 'Command is not allowed');
      task = await runNodeTask({ nodeId, kind: 'command', command: String(args.command), actorUserId: getIdentity(req).user.id });
    } else {
      const operation = name.endsWith('_list') ? 'list' : name.endsWith('_read') ? 'read' : 'write';
      const filePath = String(args.path || '.');
      if (filePath.startsWith('/') || filePath.includes('..')) return error(-32602, 'Path must stay inside the node sandbox');
      task = await runNodeTask({ nodeId, kind: 'file', operation, filePath, content: operation === 'write' ? String(args.content || '') : undefined, actorUserId: getIdentity(req).user.id });
    }
    if (task.status !== 'completed') return error(-32001, task.error || 'Node task failed');
    return reply({ content: [{ type: 'text', text: JSON.stringify(task.data ?? task.output ?? '') }], isError: false });
  } catch (taskError) { return error(-32000, taskError.message); }
});

app.post('/api/admin/nodes/:id/commands', requireAdmin, (req, res) => {
  const nodeId = req.params.id;
  const command = String(req.body?.command || '').trim();
  if (!NODE_COMMANDS.has(command)) return res.status(400).json({ error: 'Command is not allowed', allowed_commands: [...NODE_COMMANDS] });
  const client = nodeClients.get(nodeId);
  if (!client || client.readyState !== 1) return res.status(409).json({ error: 'Node is offline' });
  const taskId = crypto.randomUUID();
  const sessionId = req.body?.session_id ? String(req.body.session_id) : null;
  if (sessionId && !getNodeSession(getIdentity(req).user.id, sessionId)) return res.status(404).json({ error: 'Node session not found' });
  const timeoutMs = Math.min(Math.max(Number.parseInt(req.body?.timeout_ms, 10) || 30_000, 1_000), 30_000);
  const task = { id: taskId, node_id: nodeId, session_id: sessionId, command, status: 'queued', output: '', error: null, created_at: Date.now(), finished_at: null, actor_user_id: getIdentity(req).user.id };
  nodeTasks.set(taskId, task);
  nodeControl.audit({ nodeId, actorUserId: task.actor_user_id, eventType: 'node_command_requested', details: { task_id: taskId, command, timeout_ms: timeoutMs } });
  recordNodeSessionEvent({ sessionId, nodeId, eventType: 'task_requested', taskId, status: 'running', details: { command } });
  if (sessionId) wcDb.prepare('UPDATE node_sessions SET status = ?, updated_at = ? WHERE id = ?').run('running', Date.now(), sessionId);
  client.send(JSON.stringify({ type: 'node.command', taskId, data: { taskId, sessionId, command, timeoutMs } }));
  task.status = 'running';
  res.status(202).json({ task });
});

app.get('/api/admin/node-tasks/:id', requireAdmin, (req, res) => {
  const task = nodeTasks.get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Task not found' });
  res.json({ task });
});

app.post('/api/admin/node-tasks/:id/cancel', requireAdmin, (req, res) => {
  const task = nodeTasks.get(req.params.id);
  if (!task) return res.status(404).json({ error: 'Task not found' });
  if (['completed', 'failed', 'cancelled'].includes(task.status)) return res.json({ task });
  const client = nodeClients.get(task.node_id);
  if (client?.readyState === 1) client.send(JSON.stringify({ type: 'node.command_cancel', taskId: task.id }));
  task.status = 'cancelled'; task.finished_at = Date.now();
  nodeControl.audit({ nodeId: task.node_id, actorUserId: getIdentity(req).user.id, eventType: 'node_command_cancelled', details: { task_id: task.id } });
  res.json({ task });
});

function queueNodeFileTask(req, res, operation) {
  const nodeId = req.params.id;
  const client = nodeClients.get(nodeId);
  if (!client || client.readyState !== 1) return res.status(409).json({ error: 'Node is offline' });
  const requestedPath = String(req.body?.path || req.query?.path || '.');
  if (requestedPath.startsWith('/') || requestedPath.includes('..')) return res.status(400).json({ error: 'Path must stay inside the node sandbox' });
  const content = operation === 'write' ? String(req.body?.content || '') : undefined;
  if (operation === 'write' && content.length > 1_400_000) return res.status(413).json({ error: 'Encoded content is too large' });
  const taskId = crypto.randomUUID();
  const task = { id: taskId, kind: 'file', node_id: nodeId, operation, path: requestedPath, status: 'queued', data: null, error: null, created_at: Date.now(), finished_at: null, actor_user_id: getIdentity(req).user.id };
  nodeTasks.set(taskId, task);
  nodeControl.audit({ nodeId, actorUserId: task.actor_user_id, eventType: 'node_file_requested', details: { task_id: taskId, operation, path: requestedPath } });
  client.send(JSON.stringify({ type: 'node.file_request', taskId, data: { taskId, operation, path: requestedPath, content } }));
  task.status = 'running';
  res.status(202).json({ task });
}
app.get('/api/admin/nodes/:id/files', requireAdmin, (req, res) => queueNodeFileTask(req, res, 'list'));
app.post('/api/admin/nodes/:id/files', requireAdmin, (req, res) => queueNodeFileTask(req, res, 'list'));
app.post('/api/admin/nodes/:id/files/read', requireAdmin, (req, res) => queueNodeFileTask(req, res, 'read'));
app.put('/api/admin/nodes/:id/files', requireAdmin, (req, res) => queueNodeFileTask(req, res, 'write'));

app.post('/api/admin/nodes/:id/revoke', requireAdmin, (req, res) => {
  const nodeId = req.params.id;
  if (!nodeControl.revoke(nodeId, getIdentity(req).user.id)) return res.status(404).json({ error: 'Node not found or already revoked' });
  const client = nodeClients.get(nodeId);
  if (client) client.close(4004, 'Node revoked');
  res.json({ success: true });
});

let nativeUsageCache = { expiresAt: 0, records: [] };

function collectNativeTokenUsage(days) {
  const now = Date.now();
  if (nativeUsageCache.expiresAt > now) return nativeUsageCache.records;
  const cutoff = now - days * 86400000;
  const workspaceOwners = new Map(wcDb.prepare('SELECT owner_id, workspace_path FROM projects WHERE workspace_path IS NOT NULL').all()
    .map((project) => [path.resolve(project.workspace_path), project.owner_id]));
  const endpointOwners = new Map();
  for (const conversation of wcDb.prepare('SELECT id, owner_id, project_id FROM conversations').all()) {
    endpointOwners.set(`wc-${conversation.owner_id}-${conversation.id}`, conversation.owner_id);
    if (conversation.project_id) endpointOwners.set(`wcp-${conversation.project_id}-${conversation.owner_id}-${conversation.id}`, conversation.owner_id);
  }
  const root = path.join(os.homedir(), '.codex', 'sessions');
  const files = [];
  const walk = (directory) => {
    let entries = [];
    try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const candidate = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(candidate);
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        try { if (fs.statSync(candidate).mtimeMs >= cutoff) files.push(candidate); } catch { /* file rotated */ }
      }
    }
  };
  walk(root);
  const records = [];
  const seen = new Set();
  for (const file of files) {
    let cwd = null;
    let routedUserId = null;
    let lines = [];
    try { lines = fs.readFileSync(file, 'utf8').split('\n'); } catch { continue; }
    for (const line of lines) {
      if (!line) continue;
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      const contextCwd = event.type === 'turn_context' ? event.payload?.cwd : event.payload?.thread_settings?.cwd;
      if (contextCwd) cwd = path.resolve(contextCwd);
      // C4 fetch output records the exact web-console endpoint that a Codex
      // turn is handling. It lets the native CLI usage log be attributed to
      // the owning user even when the runner is the shared root session.
      const eventText = event.payload?.output?.map?.((item) => item?.text || '').join('\n') || event.payload?.item?.aggregated_output || '';
      if (eventText) {
        const endpoints = [...new Set([...String(eventText).matchAll(/web-console:(wcp?-[A-Za-z0-9-]+)/g)].map((match) => match[1]))];
        routedUserId = endpoints.length === 1 ? endpointOwners.get(endpoints[0]) || null : null;
      }
      const ownerId = workspaceOwners.get(cwd) || routedUserId;
      if (event.type !== 'token_usage_record' || !ownerId) continue;
      const usage = event.payload?.usage;
      const responseId = event.payload?.response_id;
      const timestamp = Date.parse(event.timestamp);
      if (!usage || !responseId || !Number.isFinite(timestamp) || timestamp < cutoff) continue;
      const key = `${cwd}:${responseId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      records.push({
        response_id: responseId, user_id: ownerId, date: new Date(timestamp).toISOString().slice(0, 10), occurred_at: timestamp, requests: 1,
        input_tokens: usage.input_tokens || 0, cached_input_tokens: usage.cached_input_tokens || 0,
        output_tokens: usage.output_tokens || 0, reasoning_output_tokens: usage.reasoning_output_tokens || 0,
        total_tokens: usage.total_tokens || 0
      });
    }
  }
  nativeUsageCache = { expiresAt: now + 60000, records };
  return records;
}

app.get('/api/users', requireAdmin, (_req, res) => res.json(userStore.list()));

app.get('/api/admin/usage', requireAdmin, (req, res) => {
  const userId = typeof req.query.user_id === 'string' && req.query.user_id ? req.query.user_id : null;
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 100, 1), 250);
  res.json(usageAudit.adminUsage({ userId, limit }));
});

app.get('/api/admin/dashboard', requireAdmin, (req, res) => {
  const days = Math.min(Math.max(Number.parseInt(req.query.days, 10) || 14, 1), 90);
  const nativeUsage = collectNativeTokenUsage(days);
  const insertNativeUsage = wcDb.prepare(`INSERT OR IGNORE INTO native_token_usage
    (response_id, user_id, usage_date, occurred_at, input_tokens, cached_input_tokens, output_tokens, reasoning_output_tokens, total_tokens)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const persistNativeUsage = wcDb.transaction((records) => records.forEach((record) => insertNativeUsage.run(
    record.response_id, record.user_id, record.date, record.occurred_at, record.input_tokens,
    record.cached_input_tokens, record.output_tokens, record.reasoning_output_tokens, record.total_tokens
  )));
  persistNativeUsage(nativeUsage);
  res.json(usageAudit.dashboardUsage(db, { days, nativeUsage }));
});

app.post('/api/users', requireAdmin, (req, res) => {
  try {
    const user = userStore.create({ username: req.body.username, password: req.body.password, role: req.body.role || 'user' });
    res.status(201).json(user);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/users/:id', requireAdmin, (req, res) => {
  try {
    userStore.disable(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/**
 * Serve an outbound media row by message id
 */
app.get('/api/media/:messageId', (req, res) => {
  try {
    const messageId = Number.parseInt(req.params.messageId, 10);
    if (!Number.isSafeInteger(messageId)) return res.sendStatus(404);

    const identity = getIdentity(req);
    if (identity.user.role === 'restricted') return res.sendStatus(404);
    const conversation = getConversation(identity.user.id, req.query.project_id, req.query.conversation_id);
    if (!conversation) return res.sendStatus(404);
    const result = getMediaRow(messageId, endpointFor(conversation));
    if (!result) return res.sendStatus(404);

    const allowedPath = resolveAllowedPathSync(result.media.path, [ZYLOS_DIR, '/tmp']);
    if (!allowedPath) {
      console.warn(`Blocked web-console media path outside allowlist: ${result.media.path}`);
      return res.sendStatus(404);
    }

    let stat;
    try {
      stat = fs.statSync(allowedPath);
    } catch {
      return res.sendStatus(404);
    }
    if (!stat.isFile()) return res.sendStatus(404);

    const fd = fs.openSync(allowedPath, 'r');
    const head = Buffer.alloc(Math.min(16, stat.size));
    fs.readSync(fd, head, 0, head.length, 0);
    fs.closeSync(fd);

    const image = result.media.media_type === 'image' ? sniffImage(head) : null;
    const disposition = image ? 'inline' : 'attachment';
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', image?.mime || 'application/octet-stream');
    res.setHeader('Content-Disposition', contentDisposition(disposition, result.media.name));
    res.sendFile(allowedPath);
  } catch {
    res.sendStatus(404);
  }
});

/**
 * Serve a user-uploaded inbound media file by filename
 */
app.get('/api/inbound-media/:filename', (req, res) => {
  try {
    const identity = getIdentity(req);
    const conversation = getConversation(identity.user.id, req.query.project_id, req.query.conversation_id);
    if (!conversation) return res.sendStatus(404);
    const filename = path.basename(req.params.filename);
    if (!filename || filename === '.' || filename === '..') return res.sendStatus(404);
    const target = path.join(MEDIA_DIR, filename);

    const allowedPath = resolveAllowedPathSync(target, [MEDIA_DIR]);
    if (!allowedPath || !uploadRegistry.isAccessible(allowedPath, identity.user.id, conversation.id)) return res.sendStatus(404);

    let stat;
    try {
      stat = fs.statSync(allowedPath);
    } catch {
      return res.sendStatus(404);
    }
    if (!stat.isFile()) return res.sendStatus(404);

    const fd = fs.openSync(allowedPath, 'r');
    const head = Buffer.alloc(Math.min(16, stat.size));
    fs.readSync(fd, head, 0, head.length, 0);
    fs.closeSync(fd);

    const image = sniffImage(head);
    const disposition = image ? 'inline' : 'attachment';
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', image?.mime || 'application/octet-stream');
    res.setHeader('Content-Disposition', contentDisposition(disposition, filename));
    res.sendFile(allowedPath);
  } catch {
    res.sendStatus(404);
  }
});

/**
 * Poll for new messages since given ID (HTTP fallback)
 */
app.get('/api/poll', async (req, res) => {
  try {
    const sinceId = parseInt(req.query.since_id) || 0;
    const identity = getIdentity(req);
    const conversation = getConversation(identity.user.id, req.query.project_id, req.query.conversation_id);
    if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
    if (identity.user.role === 'restricted') return res.json(await restrictedEngine.history(restrictedScope(identity.user.id, conversation), { since: sinceId }));
    res.json(getNewMessages(sinceId, endpointFor(conversation), conversation));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Check auth status
 */
app.get('/api/auth', (req, res) => {
  const identity = isAuthenticated(req) ? getIdentity(req) : null;
  res.json({
    required: true,
    authenticated: Boolean(identity),
    timezone: ENV.TZ || null,
    user: identity?.user || null
  });
});

/**
 * Login
 */
app.post('/api/auth', (req, res) => {
  const { username, password, remember } = req.body;
  const user = userStore.authenticate(username, password);
  if (!user) {
    return res.status(401).json({ success: false, error: 'Incorrect username or password' });
  }

  const token = sessionStore.replaceForUser(user.id);
  usageAudit.log({ userId: user.id, eventType: 'login_success' });
  const maxAge = remember !== false ? `; Max-Age=${sessionStore.maxAgeSec}` : '';
  res.setHeader('Set-Cookie', `wc_session=${token}; Path=/; HttpOnly; SameSite=Strict${maxAge}`);
  res.on('finish', () => setTimeout(() => revokeUserClients(user.id), 100));
  res.json({ success: true, timezone: ENV.TZ || null, user });
});

/**
 * Change the current user's password and rotate their exclusive session.
 */
app.post('/api/auth/password', (req, res) => {
  const identity = getIdentity(req);
  if (!identity) return res.status(401).json({ success: false, error: 'Authentication required' });
  try {
    const user = userStore.changePassword(identity.user.id, req.body.currentPassword, req.body.newPassword);
    const token = sessionStore.replaceForUser(user.id);
    usageAudit.log({ userId: user.id, eventType: 'password_changed' });
    res.setHeader('Set-Cookie', `wc_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${sessionStore.maxAgeSec}`);
    res.on('finish', () => setTimeout(() => revokeUserClients(user.id), 100));
    res.json({ success: true, user });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

/**
 * Logout
 */
app.post('/api/logout', (req, res) => {
  const cookies = parseCookies(req.headers.cookie);
  if (cookies.wc_session) sessionStore.delete(cookies.wc_session);
  res.setHeader('Set-Cookie', 'wc_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
  res.json({ success: true });
});

/**
 * Health check
 */
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    websocket_clients: clients.size
  });
});

// Serve index.html for root and the direct administrator node-management entry.
app.get(['/nodeControl', '/nodeControl/', '/nodeControl/session/:nodeId'], (req, res) => {
  res.sendFile(path.join(SKILL_ROOT, 'public', 'index.html'));
});

app.get('/', (req, res) => {
  res.sendFile(path.join(SKILL_ROOT, 'public', 'index.html'));
});

// Allow the persistent instance configuration to control the bind address.
// `process.env` keeps command-line/PM2 overrides highest priority, while
// `.env` preserves the setting across managed restarts.
const BIND_HOST = process.env.WEB_CONSOLE_BIND || ENV.WEB_CONSOLE_BIND || ENV.WEB_CONSOLE_HOST || '127.0.0.1';
server.listen(PORT, BIND_HOST, () => {
  console.log(`Web Console server running on http://${BIND_HOST}:${PORT}`);
  console.log(`WebSocket available at ws://${BIND_HOST}:${PORT}`);
  console.log('Authentication: multi-user enabled');
  console.log(`Database: ${DB_PATH}`);
});

// Graceful shutdown
function shutdown() {
  console.log('Shutting down...');
  wss.close();
  if (db) db.close();
  if (wcDb) wcDb.close();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
