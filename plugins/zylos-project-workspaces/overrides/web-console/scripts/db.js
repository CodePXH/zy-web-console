import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const ZYLOS_DIR = process.env.ZYLOS_DIR || path.join(os.homedir(), 'zylos');
const WC_DATA_DIR = path.join(ZYLOS_DIR, 'web-console');
const DB_PATH = path.join(WC_DATA_DIR, 'web-console.db');

const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const UPLOAD_TTL_MS = 30 * 60 * 1000;

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return {
    salt,
    hash: crypto.scryptSync(String(password), salt, 64).toString('hex')
  };
}

function openDb(dbPath = DB_PATH) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT,
      created_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      created_at INTEGER NOT NULL,
      disabled_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS uploads (
      id TEXT PRIMARY KEY,
      session_token TEXT,
      path TEXT NOT NULL,
      name TEXT NOT NULL,
      size INTEGER NOT NULL,
      size_label TEXT,
      mime TEXT,
      kind TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      consumed INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS usage_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      project_id TEXT,
      conversation_id TEXT,
      details_json TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS native_token_usage (
      response_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      usage_date TEXT NOT NULL,
      occurred_at INTEGER NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      cached_input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      reasoning_output_tokens INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS node_enrollment_tokens (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      created_by TEXT NOT NULL,
      label TEXT,
      expires_at INTEGER NOT NULL,
      used_at INTEGER,
      node_id TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS nodes (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      platform TEXT NOT NULL,
      architecture TEXT NOT NULL,
      agent_version TEXT NOT NULL,
      capabilities_json TEXT NOT NULL DEFAULT '[]',
      secret_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'offline',
      enrolled_at INTEGER NOT NULL,
      last_seen_at INTEGER,
      last_connected_at INTEGER,
      connection_count INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      revoked_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS node_audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      node_id TEXT,
      actor_user_id TEXT,
      event_type TEXT NOT NULL,
      details_json TEXT,
      created_at INTEGER NOT NULL
    );
  `);
  const sessionColumns = db.prepare("PRAGMA table_info(sessions)").all().map((column) => column.name);
  if (!sessionColumns.includes('user_id')) db.exec('ALTER TABLE sessions ADD COLUMN user_id TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id)');
  const uploadColumns = db.prepare("PRAGMA table_info(uploads)").all().map((column) => column.name);
  if (!uploadColumns.includes('user_id')) db.exec('ALTER TABLE uploads ADD COLUMN user_id TEXT');
  if (!uploadColumns.includes('conversation_id')) db.exec('ALTER TABLE uploads ADD COLUMN conversation_id TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_uploads_access ON uploads(path, user_id, conversation_id, consumed)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_usage_events_user_created ON usage_events(user_id, created_at DESC)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_usage_events_created ON usage_events(created_at DESC)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_native_token_usage_user_date ON native_token_usage(user_id, usage_date DESC)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_nodes_owner_seen ON nodes(owner_user_id, last_seen_at DESC)');
  const nodeColumns = db.prepare("PRAGMA table_info(nodes)").all().map((column) => column.name);
  if (!nodeColumns.includes('capabilities_json')) db.exec("ALTER TABLE nodes ADD COLUMN capabilities_json TEXT NOT NULL DEFAULT '[]'");
  if (!nodeColumns.includes('last_connected_at')) db.exec('ALTER TABLE nodes ADD COLUMN last_connected_at INTEGER');
  if (!nodeColumns.includes('connection_count')) db.exec('ALTER TABLE nodes ADD COLUMN connection_count INTEGER NOT NULL DEFAULT 0');
  if (!nodeColumns.includes('last_error')) db.exec('ALTER TABLE nodes ADD COLUMN last_error TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_node_audit_events_node_created ON node_audit_events(node_id, created_at DESC)');
  return db;
}

export class SessionStore {
  constructor(db, { maxAgeMs = SESSION_MAX_AGE_MS } = {}) {
    this.db = db;
    this.maxAgeMs = maxAgeMs;
    this._stmts = {
      get: db.prepare('SELECT token, user_id FROM sessions WHERE token = ? AND last_seen_at >= ?'),
      add: db.prepare('INSERT OR REPLACE INTO sessions (token, user_id, created_at, last_seen_at) VALUES (?, ?, ?, ?)'),
      del: db.prepare('DELETE FROM sessions WHERE token = ?'),
      delByUser: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
      delStale: db.prepare('DELETE FROM sessions WHERE token = ? AND last_seen_at < ?'),
      touch: db.prepare('UPDATE sessions SET last_seen_at = ? WHERE token = ?'),
      cleanup: db.prepare('DELETE FROM sessions WHERE last_seen_at < ?'),
    };
    this.cleanup();
  }

  get(token) {
    const cutoff = Date.now() - this.maxAgeMs;
    const session = this._stmts.get.get(token, cutoff);
    if (session) return session;
    this._stmts.delStale.run(token, cutoff);
    return null;
  }

  has(token) {
    return Boolean(this.get(token));
  }

  add(token, userId) {
    const now = Date.now();
    this._stmts.add.run(token, userId || null, now, now);
  }

  create(userId) {
    const token = crypto.randomBytes(32).toString('hex');
    this.add(token, userId);
    return token;
  }

  replaceForUser(userId) {
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    this.db.transaction(() => {
      this._stmts.delByUser.run(userId);
      this._stmts.add.run(token, userId || null, now, now);
    })();
    return token;
  }

  delete(token) {
    this._stmts.del.run(token);
  }

  touch(token) {
    this._stmts.touch.run(Date.now(), token);
  }

  cleanup() {
    this._stmts.cleanup.run(Date.now() - this.maxAgeMs);
  }

  get maxAgeSec() {
    return Math.floor(this.maxAgeMs / 1000);
  }
}

export class UserStore {
  constructor(db) {
    this.db = db;
    this._stmts = {
      byUsername: db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE AND disabled_at IS NULL'),
      byId: db.prepare('SELECT id, username, role, created_at FROM users WHERE id = ? AND disabled_at IS NULL'),
      credentialsById: db.prepare('SELECT * FROM users WHERE id = ? AND disabled_at IS NULL'),
      count: db.prepare('SELECT COUNT(*) AS count FROM users WHERE disabled_at IS NULL'),
      list: db.prepare('SELECT id, username, role, created_at FROM users WHERE disabled_at IS NULL ORDER BY created_at ASC'),
      insert: db.prepare('INSERT INTO users (id, username, password_hash, password_salt, role, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
      disable: db.prepare("UPDATE users SET disabled_at = ? WHERE id = ? AND role != 'admin'"),
      deleteSessions: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
      updatePassword: db.prepare('UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ? AND disabled_at IS NULL'),
    };
  }

  static validateUsername(username) {
    const value = String(username || '').trim();
    if (!/^[A-Za-z0-9_.-]{3,48}$/.test(value)) throw new Error('Username must be 3–48 characters: letters, numbers, dot, underscore, or hyphen');
    return value;
  }

  static validatePassword(password) {
    const value = String(password || '');
    if (value.length < 10) throw new Error('Password must contain at least 10 characters');
    return value;
  }

  create({ username, password, role = 'user' }) {
    const safeUsername = UserStore.validateUsername(username);
    const safePassword = UserStore.validatePassword(password);
    if (!['admin', 'user', 'restricted'].includes(role)) throw new Error('Invalid role');
    const { salt, hash } = hashPassword(safePassword);
    const user = { id: crypto.randomUUID(), username: safeUsername, role, created_at: Date.now() };
    try {
      this._stmts.insert.run(user.id, user.username, hash, salt, user.role, user.created_at);
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) throw new Error('Username already exists');
      throw err;
    }
    return user;
  }

  authenticate(username, password) {
    const user = this._stmts.byUsername.get(String(username || '').trim());
    if (!user) return null;
    const candidate = hashPassword(password, user.password_salt).hash;
    if (candidate.length !== user.password_hash.length || !crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(user.password_hash))) return null;
    return { id: user.id, username: user.username, role: user.role, created_at: user.created_at };
  }

  changePassword(id, currentPassword, nextPassword) {
    const user = this._stmts.credentialsById.get(id);
    if (!user) throw new Error('User not found');
    const candidate = hashPassword(currentPassword, user.password_salt).hash;
    if (candidate.length !== user.password_hash.length || !crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(user.password_hash))) {
      throw new Error('Current password is incorrect');
    }
    const safePassword = UserStore.validatePassword(nextPassword);
    const { salt, hash } = hashPassword(safePassword);
    this._stmts.updatePassword.run(hash, salt, id);
    return { id: user.id, username: user.username, role: user.role, created_at: user.created_at };
  }

  get(id) { return this._stmts.byId.get(id) || null; }
  list() { return this._stmts.list.all(); }
  count() { return this._stmts.count.get().count; }

  disable(id) {
    const user = this.get(id);
    if (!user) throw new Error('User not found');
    if (user.role === 'admin') throw new Error('Administrator accounts cannot be removed');
    this._stmts.disable.run(Date.now(), id);
    this._stmts.deleteSessions.run(id);
  }
}

export class PersistentUploadRegistry {
  constructor(db, { ttlMs = UPLOAD_TTL_MS } = {}) {
    this.db = db;
    this.ttlMs = ttlMs;
    this._stmts = {
      add: db.prepare(`INSERT INTO uploads (id, session_token, user_id, path, name, size, size_label, mime, kind, created_at, consumed)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`),
      get: db.prepare('SELECT * FROM uploads WHERE id = ? AND consumed = 0 AND user_id = ?'),
      consume: db.prepare('UPDATE uploads SET consumed = 1, conversation_id = ? WHERE id = ? AND consumed = 0 AND user_id = ?'),
      restore: db.prepare('UPDATE uploads SET consumed = 0, conversation_id = NULL WHERE id = ?'),
      accessible: db.prepare('SELECT id FROM uploads WHERE path = ? AND user_id = ? AND conversation_id = ? AND consumed = 1'),
      cleanup: db.prepare('DELETE FROM uploads WHERE consumed = 0 AND created_at < ?'),
    };
  }

  add(entry) {
    const id = crypto.randomUUID();
    const now = Date.now();
    this._stmts.add.run(
      id, entry.sessionId || null, entry.userId || null, entry.path, entry.name,
      entry.size, entry.sizeLabel || null, entry.mime || null,
      entry.kind, now
    );
    return { ...entry, id };
  }

  cleanup() {
    this._stmts.cleanup.run(Date.now() - this.ttlMs);
  }

  getMany(ids, sessionId, userId) {
    this.cleanup();
    if (!Array.isArray(ids)) return [];
    if (new Set(ids).size !== ids.length) return [];
    const results = [];
    for (const id of ids) {
      const row = this._stmts.get.get(id, userId);
      if (!row || row.session_token !== sessionId) return [];
      results.push({
        id: row.id,
        sessionId: row.session_token,
        path: row.path,
        name: row.name,
        size: row.size,
        sizeLabel: row.size_label,
        mime: row.mime,
        kind: row.kind,
      });
    }
    return results;
  }

  consumeMany(ids, sessionId, userId, conversationId) {
    const entries = this.getMany(ids, sessionId, userId);
    if (entries.length !== ids.length) return null;
    for (const id of ids) {
      if (this._stmts.consume.run(conversationId, id, userId).changes !== 1) return null;
    }
    return entries;
  }

  restoreMany(entries) {
    for (const entry of entries || []) {
      if (entry?.id) this._stmts.restore.run(entry.id);
    }
  }

  isAccessible(filePath, userId, conversationId) {
    return Boolean(this._stmts.accessible.get(filePath, userId, conversationId));
  }
}

export class UsageAuditStore {
  constructor(db) {
    this.db = db;
    this._insert = db.prepare(`INSERT INTO usage_events
      (user_id, event_type, project_id, conversation_id, details_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`);
  }

  log({ userId, eventType, projectId = null, conversationId = null, details = null }) {
    if (!userId || !eventType) return;
    const safeDetails = details && typeof details === 'object' ? JSON.stringify(details) : null;
    this._insert.run(userId, eventType, projectId || null, conversationId || null, safeDetails, Date.now());
  }

  personalUsage(userId, limit = 20) {
    const summary = this.db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM projects WHERE owner_id = ?) AS projects,
        (SELECT COUNT(*) FROM conversations WHERE owner_id = ?) AS conversations,
        (SELECT COUNT(*) FROM usage_events WHERE user_id = ? AND event_type = 'message_sent') AS messages_sent,
        (SELECT COUNT(*) FROM usage_events WHERE user_id = ? AND event_type = 'attachment_uploaded') AS attachments_uploaded
    `).get(userId, userId, userId, userId);
    const events = this.db.prepare(`
      SELECT event_type, project_id, conversation_id, details_json, created_at
      FROM usage_events WHERE user_id = ? ORDER BY created_at DESC LIMIT ?
    `).all(userId, limit);
    const normalizedEvents = events.map(normalizeEvent);
    summary.uploaded_bytes = normalizedEvents
      .filter((event) => event.event_type === 'attachment_uploaded')
      .reduce((sum, event) => sum + (Number.isFinite(event.details?.bytes) ? event.details.bytes : 0), 0);
    return { summary, events: normalizedEvents };
  }

  adminUsage({ userId = null, limit = 100 } = {}) {
    const users = this.db.prepare(`
      SELECT u.id, u.username, u.role, u.created_at,
        (SELECT COUNT(*) FROM projects p WHERE p.owner_id = u.id) AS projects,
        (SELECT COUNT(*) FROM conversations c WHERE c.owner_id = u.id) AS conversations,
        (SELECT COUNT(*) FROM usage_events e WHERE e.user_id = u.id AND e.event_type = 'message_sent') AS messages_sent,
        (SELECT COUNT(*) FROM usage_events e WHERE e.user_id = u.id AND e.event_type = 'attachment_uploaded') AS attachments_uploaded,
        (SELECT MAX(e.created_at) FROM usage_events e WHERE e.user_id = u.id) AS last_active_at
      FROM users u WHERE u.disabled_at IS NULL ORDER BY last_active_at DESC, u.username COLLATE NOCASE
    `).all();
    const events = this.db.prepare(`
      SELECT e.event_type, e.project_id, e.conversation_id, e.details_json, e.created_at,
        u.id AS user_id, u.username
      FROM usage_events e JOIN users u ON u.id = e.user_id
      WHERE (? IS NULL OR e.user_id = ?) AND u.disabled_at IS NULL
      ORDER BY e.created_at DESC LIMIT ?
    `).all(userId, userId, limit);
    return { users, events: events.map(normalizeEvent) };
  }

  /**
   * Build an administrator-only dashboard from the local workspace index and
   * the C4 message journal. C4 does not expose provider billing usage, so the
   * token value here is intentionally an estimate based on visible message
   * text. Raw message text never leaves this method.
   */
  dashboardUsage(c4Db, { days = 14, nativeUsage = [] } = {}) {
    const now = Date.now();
    const cutoff = now - Math.max(1, Math.min(Number(days) || 14, 90)) * 24 * 60 * 60 * 1000;
    const users = this.db.prepare(`
      SELECT id, username, role, created_at FROM users
      WHERE disabled_at IS NULL ORDER BY username COLLATE NOCASE
    `).all();
    const conversations = this.db.prepare(`
      SELECT id, owner_id, project_id FROM conversations
    `).all();
    const endpointOwners = new Map();
    for (const conversation of conversations) {
      endpointOwners.set(`wc-${conversation.owner_id}-${conversation.id}`, conversation.owner_id);
      if (conversation.project_id) endpointOwners.set(`wcp-${conversation.project_id}-${conversation.owner_id}-${conversation.id}`, conversation.owner_id);
    }

    const totals = new Map(users.map((user) => [user.id, emptyTokenTotals()]));
    const daily = new Map();
    const rows = c4Db.prepare(`
      SELECT direction, endpoint_id, content, timestamp
      FROM conversations
      WHERE channel = 'web-console' AND timestamp >= datetime(?, 'unixepoch')
      ORDER BY timestamp ASC
    `).all(Math.floor(cutoff / 1000));
    for (const row of rows) {
      const userId = endpointOwners.get(row.endpoint_id);
      if (!userId || !totals.has(userId)) continue;
      const estimate = estimateTokens(row.content);
      const summary = totals.get(userId);
      const day = String(row.timestamp || '').slice(0, 10);
      if (!day) continue;
      const daySummary = daily.get(day) || emptyTokenTotals();
      const isInput = row.direction === 'in';
      summary.requests += isInput ? 1 : 0;
      summary.input_tokens += isInput ? estimate : 0;
      summary.output_tokens += isInput ? 0 : estimate;
      summary.total_tokens += estimate;
      daySummary.requests += isInput ? 1 : 0;
      daySummary.input_tokens += isInput ? estimate : 0;
      daySummary.output_tokens += isInput ? 0 : estimate;
      daySummary.total_tokens += estimate;
      daily.set(day, daySummary);
    }

    const monitoring = this.db.prepare(`
      SELECT
        COUNT(*) AS events,
        SUM(CASE WHEN event_type = 'message_sent' THEN 1 ELSE 0 END) AS messages_sent,
        SUM(CASE WHEN event_type = 'attachment_uploaded' THEN 1 ELSE 0 END) AS attachments_uploaded,
        COUNT(DISTINCT CASE WHEN created_at >= ? THEN user_id END) AS active_users
      FROM usage_events
    `).get(cutoff);
    const projectCount = this.db.prepare('SELECT COUNT(*) AS count FROM projects').get().count;
    const conversationCount = this.db.prepare('SELECT COUNT(*) AS count FROM conversations').get().count;
    let usageSource = 'estimated_text';
    if (nativeUsage.length > 0) {
      usageSource = 'native';
      const nativeTotals = new Map(users.map((user) => [user.id, emptyTokenTotals()]));
      const nativeDaily = new Map();
      for (const record of nativeUsage) {
        if (!nativeTotals.has(record.user_id)) continue;
        const values = nativeTotals.get(record.user_id);
        const dayValues = nativeDaily.get(record.date) || emptyTokenTotals();
        for (const key of ['requests', 'input_tokens', 'cached_input_tokens', 'output_tokens', 'reasoning_output_tokens', 'total_tokens']) {
          values[key] = (values[key] || 0) + (Number(record[key]) || 0);
          dayValues[key] = (dayValues[key] || 0) + (Number(record[key]) || 0);
        }
        nativeDaily.set(record.date, dayValues);
      }
      totals.clear();
      for (const [userId, values] of nativeTotals) totals.set(userId, values);
      daily.clear();
      for (const [date, values] of nativeDaily) daily.set(date, values);
    }
    const userRows = users.map((user) => ({ ...user, ...totals.get(user.id) }))
      .sort((a, b) => b.total_tokens - a.total_tokens || b.requests - a.requests || a.username.localeCompare(b.username));
    const allTotals = userRows.reduce((sum, user) => ({
      requests: sum.requests + user.requests,
      input_tokens: sum.input_tokens + user.input_tokens,
      output_tokens: sum.output_tokens + user.output_tokens,
      total_tokens: sum.total_tokens + user.total_tokens
    }), emptyTokenTotals());
    return {
      usage_source: usageSource,
      estimated: usageSource !== 'native',
      period_days: Math.round((now - cutoff) / 86400000),
      generated_at: now,
      summary: {
        users: users.length,
        active_users: monitoring.active_users || 0,
        projects: projectCount,
        conversations: conversationCount,
        monitoring_events: monitoring.events || 0,
        messages_sent: monitoring.messages_sent || 0,
        attachments_uploaded: monitoring.attachments_uploaded || 0,
        ...allTotals
      },
      users: userRows,
      // Always return consecutive days so the visual timeline does not hide
      // inactive dates or make the x-axis appear incomplete.
      trend: Array.from({ length: Math.round((now - cutoff) / 86400000) }, (_unused, index) => {
        const date = new Date(cutoff + index * 86400000).toISOString().slice(0, 10);
        return { date, ...(daily.get(date) || emptyTokenTotals()) };
      })
    };
  }
}

/**
 * P0 node registry. Secrets are accepted only at enrollment/handshake time and
 * are stored as SHA-256 digests; list and audit APIs never return them.
 */
export class NodeControlStore {
  constructor(db) {
    this.db = db;
    this._createEnrollment = db.prepare(`INSERT INTO node_enrollment_tokens
      (id, token_hash, created_by, label, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)`);
    this._findEnrollment = db.prepare('SELECT * FROM node_enrollment_tokens WHERE token_hash = ?');
    this._consumeEnrollment = db.prepare('UPDATE node_enrollment_tokens SET used_at = ?, node_id = ? WHERE id = ? AND used_at IS NULL AND expires_at > ?');
    this._insertNode = db.prepare(`INSERT INTO nodes
      (id, owner_user_id, name, platform, architecture, agent_version, capabilities_json, secret_hash, status, enrolled_at, last_seen_at)
      VALUES (?, ?, ?, ?, ?, ?, '[]', ?, 'offline', ?, ?)`);
    this._findNode = db.prepare('SELECT * FROM nodes WHERE id = ?');
    this._listNodes = db.prepare(`SELECT id, owner_user_id, name, platform, architecture, agent_version, capabilities_json, status, enrolled_at, last_seen_at, last_connected_at, connection_count, last_error, revoked_at
      FROM nodes WHERE revoked_at IS NULL ORDER BY last_seen_at DESC, enrolled_at DESC`);
    this._touchNode = db.prepare(`UPDATE nodes SET status = 'online', last_seen_at = ?, platform = ?, architecture = ?, agent_version = ?, capabilities_json = ?, last_error = NULL
      WHERE id = ? AND revoked_at IS NULL`);
    this._connectNode = db.prepare('UPDATE nodes SET status = \'online\', last_connected_at = ?, connection_count = connection_count + 1, last_error = NULL WHERE id = ? AND revoked_at IS NULL');
    this._errorNode = db.prepare('UPDATE nodes SET last_error = ? WHERE id = ? AND revoked_at IS NULL');
    this._offlineNode = db.prepare(`UPDATE nodes SET status = 'offline' WHERE id = ? AND revoked_at IS NULL`);
    this._revokeNode = db.prepare(`UPDATE nodes SET status = 'revoked', revoked_at = ? WHERE id = ? AND revoked_at IS NULL`);
    this._audit = db.prepare(`INSERT INTO node_audit_events (node_id, actor_user_id, event_type, details_json, created_at)
      VALUES (?, ?, ?, ?, ?)`);
  }

  static hashSecret(value) {
    return crypto.createHash('sha256').update(String(value)).digest('hex');
  }

  createEnrollment({ createdBy, label = null, ttlMs = 15 * 60 * 1000 }) {
    const code = crypto.randomBytes(24).toString('base64url');
    const now = Date.now();
    const entry = { id: crypto.randomUUID(), createdBy, label: String(label || '').trim().slice(0, 80) || null, expiresAt: now + ttlMs, createdAt: now };
    this._createEnrollment.run(entry.id, NodeControlStore.hashSecret(code), entry.createdBy, entry.label, entry.expiresAt, entry.createdAt);
    this.audit({ actorUserId: createdBy, eventType: 'node_enrollment_created', details: { expires_at: entry.expiresAt } });
    return { ...entry, code };
  }

  enroll({ code, name, platform, architecture, agentVersion }) {
    const now = Date.now();
    const enrollment = this._findEnrollment.get(NodeControlStore.hashSecret(code));
    if (!enrollment || enrollment.used_at || enrollment.expires_at <= now) throw new Error('Enrollment code is invalid or expired');
    const safeName = String(name || '').trim().slice(0, 80);
    if (!safeName) throw new Error('Node name is required');
    const safePlatform = String(platform || '').trim().toLowerCase();
    const safeArchitecture = String(architecture || '').trim().toLowerCase();
    const safeVersion = String(agentVersion || '').trim().slice(0, 40);
    if (!['darwin', 'linux', 'win32'].includes(safePlatform) || !safeArchitecture || !safeVersion) throw new Error('Invalid node platform metadata');
    const nodeId = crypto.randomUUID();
    const nodeToken = crypto.randomBytes(32).toString('base64url');
    const commit = this.db.transaction(() => {
      if (this._consumeEnrollment.run(now, nodeId, enrollment.id, now).changes !== 1) throw new Error('Enrollment code is already used or expired');
      this._insertNode.run(nodeId, enrollment.created_by, safeName, safePlatform, safeArchitecture, safeVersion, NodeControlStore.hashSecret(nodeToken), now, now);
      this.audit({ nodeId, actorUserId: enrollment.created_by, eventType: 'node_enrolled', details: { platform: safePlatform, architecture: safeArchitecture, agent_version: safeVersion } });
    });
    commit();
    return { nodeId, nodeToken, ownerUserId: enrollment.created_by };
  }

  authenticate(nodeId, token) {
    const node = this._findNode.get(String(nodeId || ''));
    if (!node || node.revoked_at || !token) return null;
    const supplied = Buffer.from(NodeControlStore.hashSecret(token));
    const expected = Buffer.from(node.secret_hash);
    if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) return null;
    return node;
  }

  heartbeat(nodeId, { platform, architecture, agentVersion, capabilities } = {}) {
    const node = this._findNode.get(nodeId);
    if (!node || node.revoked_at) return false;
    const safeCapabilities = Array.isArray(capabilities) ? capabilities.filter((item) => typeof item === 'string').map((item) => item.slice(0, 60)).slice(0, 32) : [];
    const updated = this._touchNode.run(Date.now(), String(platform || node.platform).toLowerCase(), String(architecture || node.architecture).toLowerCase(), String(agentVersion || node.agent_version).slice(0, 40), JSON.stringify(safeCapabilities), nodeId);
    return updated.changes === 1;
  }

  connected(nodeId, details = {}) {
    const now = Date.now();
    this._connectNode.run(now, nodeId);
    this.audit({ nodeId, eventType: 'node_connected', details: { protocol_version: details.protocolVersion, capabilities: details.capabilities || [] } });
  }
  recordError(nodeId, error) {
    this._errorNode.run(String(error || 'Unknown node error').slice(0, 300), nodeId);
  }

  markOffline(nodeId) { this._offlineNode.run(nodeId); }
  revoke(nodeId, actorUserId) {
    if (this._revokeNode.run(Date.now(), nodeId).changes !== 1) return false;
    this.audit({ nodeId, actorUserId, eventType: 'node_revoked' });
    return true;
  }
  list() {
    const staleBefore = Date.now() - 90 * 1000;
    return this._listNodes.all().map((node) => ({
      ...node,
      capabilities: (() => { try { return JSON.parse(node.capabilities_json || '[]'); } catch { return []; } })(),
      status: node.status === 'online' && (!node.last_seen_at || node.last_seen_at < staleBefore) ? 'offline' : node.status
    }));
  }
  audit({ nodeId = null, actorUserId = null, eventType, details = null }) {
    this._audit.run(nodeId, actorUserId, eventType, details ? JSON.stringify(details) : null, Date.now());
  }
}

function emptyTokenTotals() {
  return { requests: 0, input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: 0 };
}

function estimateTokens(content) {
  const text = String(content || '');
  // CJK characters commonly consume about one token; prose in Latin scripts
  // averages roughly four characters per token. This is an aggregate estimate.
  const cjk = (text.match(/[\u3400-\u9fff\uf900-\ufaff]/g) || []).length;
  const remaining = Math.max(0, text.length - cjk);
  return Math.max(0, Math.ceil(cjk * 1.2 + remaining / 4));
}

function normalizeEvent(event) {
  let details = null;
  try { details = event.details_json ? JSON.parse(event.details_json) : null; } catch { /* Legacy malformed details are ignored. */ }
  const { details_json: _details, ...rest } = event;
  return { ...rest, details };
}

export { openDb, DB_PATH, SESSION_MAX_AGE_MS, UPLOAD_TTL_MS };
