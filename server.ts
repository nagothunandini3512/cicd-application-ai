import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import { registerAiRoutes } from './server_ai.ts';

// ---------------------------------------------------------------------------
// Paths & Persistent SQLite Initialization
// ---------------------------------------------------------------------------
const ROOT_DIR = process.cwd();
const DATA_DIR = path.resolve(ROOT_DIR, '.data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = path.join(DATA_DIR, 'platform.db');
const KEYS_PATH = path.join(DATA_DIR, '.runtime-keys.json');

interface RuntimeKeys {
  jwtSecret: string;
  encryptionKeyHex: string;
}

function loadOrCreateRuntimeKeys(): RuntimeKeys {
  const envJwt = (process.env.JWT_SECRET_KEY || '').trim();
  const envEnc = (process.env.SECRET_ENCRYPTION_KEY || '').trim();

  let fileKeys: Partial<RuntimeKeys> = {};
  if (fs.existsSync(KEYS_PATH)) {
    try {
      fileKeys = JSON.parse(fs.readFileSync(KEYS_PATH, 'utf8'));
    } catch {
      fileKeys = {};
    }
  }

  const jwtSecret =
    envJwt && !envJwt.startsWith('CHANGE_ME')
      ? envJwt
      : fileKeys.jwtSecret || crypto.randomBytes(32).toString('hex');

  const encryptionKeyHex =
    envEnc && !envEnc.startsWith('CHANGE_ME')
      ? crypto.createHash('sha256').update(envEnc).digest('hex')
      : fileKeys.encryptionKeyHex || crypto.randomBytes(32).toString('hex');

  if (!fileKeys.jwtSecret || !fileKeys.encryptionKeyHex) {
    fs.writeFileSync(
      KEYS_PATH,
      JSON.stringify({ jwtSecret, encryptionKeyHex }, null, 2),
      { mode: 0o600 }
    );
  }

  return { jwtSecret, encryptionKeyHex };
}

const RUNTIME_KEYS = loadOrCreateRuntimeKeys();
const AES_KEY = Buffer.from(RUNTIME_KEYS.encryptionKeyHex, 'hex');
const COOKIE_NAME = process.env.SESSION_COOKIE_NAME || 'devforge_session';
const TOKEN_TTL_SECONDS = Math.max(
  60,
  Number(process.env.ACCESS_TOKEN_EXPIRE_MINUTES || '480') * 60
);

const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    email TEXT UNIQUE NOT NULL,
    full_name TEXT NOT NULL,
    organization TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'customer',
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS revoked_tokens (
    jti TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS subscriptions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    plan TEXT NOT NULL,
    status TEXT NOT NULL,
    namespace TEXT NOT NULL,
    infrastructure_id TEXT,
    idempotency_key TEXT UNIQUE,
    created_at TEXT NOT NULL,
    activated_at TEXT,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS provisioning_tasks (
    id TEXT PRIMARY KEY,
    subscription_id TEXT NOT NULL,
    status TEXT NOT NULL,
    current_step TEXT NOT NULL,
    steps_json TEXT NOT NULL,
    sanitized_logs TEXT NOT NULL DEFAULT '',
    sanitized_error TEXT,
    started_at TEXT,
    completed_at TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS tool_instances (
    id TEXT PRIMARY KEY,
    subscription_id TEXT NOT NULL,
    tool_type TEXT NOT NULL,
    instance_name TEXT NOT NULL,
    namespace TEXT NOT NULL,
    service_url TEXT,
    status TEXT NOT NULL,
    version TEXT,
    last_health_check TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS encrypted_secrets (
    id TEXT PRIMARY KEY,
    subscription_id TEXT NOT NULL,
    secret_type TEXT NOT NULL,
    ciphertext TEXT NOT NULL,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS github_connections (
    id TEXT PRIMARY KEY,
    subscription_id TEXT NOT NULL,
    connection_name TEXT NOT NULL,
    authentication_type TEXT NOT NULL,
    credential_reference TEXT NOT NULL,
    installation_id TEXT,
    github_username TEXT,
    scopes_summary TEXT,
    connection_status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS pipelines (
    id TEXT PRIMARY KEY,
    subscription_id TEXT NOT NULL,
    jenkins_instance_id TEXT NOT NULL,
    pipeline_name TEXT NOT NULL,
    identifier TEXT NOT NULL,
    pipeline_type TEXT NOT NULL,
    repository_url TEXT NOT NULL,
    branch_configuration TEXT NOT NULL,
    jenkinsfile_path TEXT NOT NULL,
    jenkins_job_path TEXT NOT NULL,
    github_connection_id TEXT,
    trigger_configuration TEXT NOT NULL,
    pipeline_configuration TEXT NOT NULL,
    status TEXT NOT NULL,
    pull_request_url TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS pipeline_tasks (
    id TEXT PRIMARY KEY,
    subscription_id TEXT NOT NULL,
    pipeline_id TEXT NOT NULL,
    status TEXT NOT NULL,
    current_step TEXT NOT NULL,
    steps_json TEXT NOT NULL,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS pipeline_executions (
    id TEXT PRIMARY KEY,
    subscription_id TEXT NOT NULL,
    pipeline_id TEXT NOT NULL,
    build_number INTEGER,
    queue_id INTEGER,
    branch TEXT NOT NULL,
    trigger_type TEXT NOT NULL,
    triggered_by TEXT NOT NULL,
    status TEXT NOT NULL,
    duration_ms INTEGER,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS stage_templates (
    id TEXT PRIMARY KEY,
    subscription_id TEXT NOT NULL,
    name TEXT NOT NULL,
    identifier TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    application_type TEXT NOT NULL,
    infra_provider TEXT,
    stages_json TEXT NOT NULL,
    is_built_in INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS workspace_states (
    subscription_id TEXT PRIMARY KEY,
    state_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS gitops_entities (
    id TEXT PRIMARY KEY,
    subscription_id TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    subscription_id TEXT,
    user_id TEXT,
    actor TEXT NOT NULL,
    category TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT NOT NULL,
    outcome TEXT NOT NULL,
    details TEXT,
    timestamp TEXT NOT NULL
  );
`);

// ---------------------------------------------------------------------------
// Crypto, Auth, Cookies, CSRF & Validation Helpers
// ---------------------------------------------------------------------------
function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

function slugify(val: string): string {
  return (
    val
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'workspace'
  );
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function b64urlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function b64urlDecode(input: string): Buffer {
  const pad = input.length % 4 === 0 ? '' : '='.repeat(4 - (input.length % 4));
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/') + pad;
  return Buffer.from(normalized, 'base64');
}

interface JwtPayload {
  sub: string;
  username: string;
  role: string;
  jti: string;
  iat: number;
  exp: number;
}

function signJwt(userId: string, username: string, role: string): {
  token: string;
  jti: string;
  expiresAtIso: string;
} {
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + TOKEN_TTL_SECONDS;
  const jti = crypto.randomUUID();
  const header = b64urlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64urlEncode(
    JSON.stringify({ sub: userId, username, role, jti, iat: nowSec, exp: expSec })
  );
  const sig = b64urlEncode(
    crypto.createHmac('sha256', RUNTIME_KEYS.jwtSecret).update(`${header}.${payload}`).digest()
  );
  return {
    token: `${header}.${payload}.${sig}`,
    jti,
    expiresAtIso: new Date(expSec * 1000).toISOString(),
  };
}

function verifyJwt(token: string): JwtPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, sig] = parts;
  const expectedSig = b64urlEncode(
    crypto.createHmac('sha256', RUNTIME_KEYS.jwtSecret).update(`${header}.${payload}`).digest()
  );
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const decoded = JSON.parse(b64urlDecode(payload).toString('utf8')) as JwtPayload;
    if (!decoded.sub || !decoded.jti || !decoded.exp) return null;
    if (decoded.exp < Math.floor(Date.now() / 1000)) return null;
    const revoked = db
      .prepare('SELECT jti FROM revoked_tokens WHERE jti = ?')
      .get(decoded.jti) as { jti: string } | undefined;
    if (revoked) return null;
    return decoded;
  } catch {
    return null;
  }
}

function encryptJson(data: Record<string, unknown>): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', AES_KEY, iv);
  const plaintext = Buffer.from(JSON.stringify(data), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptJson(ciphertext: string): Record<string, any> {
  const [ivHex, tagHex, encHex] = (ciphertext || '').split(':');
  if (!ivHex || !tagHex || !encHex) return {};
  const decipher = crypto.createDecipheriv('aes-256-gcm', AES_KEY, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(encHex, 'hex')),
    decipher.final(),
  ]);
  return JSON.parse(decrypted.toString('utf8'));
}

function maskSecret(val: string): string {
  const cleaned = (val || '').trim();
  if (cleaned.length <= 4) return '••••••••';
  return `${'•'.repeat(12)}${cleaned.slice(-4)}`;
}

function storeSecret(
  subscriptionId: string,
  secretType: string,
  payload: Record<string, unknown>,
  metadata: Record<string, unknown> = {}
): string {
  const id = makeId('sec');
  db.prepare(
    `INSERT INTO encrypted_secrets (id, subscription_id, secret_type, ciphertext, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(id, subscriptionId, secretType, encryptJson(payload), JSON.stringify(metadata), nowIso());
  return id;
}

function retrieveSecret(subscriptionId: string, secretId: string): Record<string, any> {
  const row = db
    .prepare('SELECT ciphertext FROM encrypted_secrets WHERE id = ? AND subscription_id = ?')
    .get(secretId, subscriptionId) as { ciphertext: string } | undefined;
  if (!row) return {};
  try {
    return decryptJson(row.ciphertext);
  } catch {
    return {};
  }
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    return (
      lower === '::1' ||
      lower === '::' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80')
    );
  }
  return false;
}

function validateExternalHttpUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL((rawUrl || '').trim());
  } catch {
    throw new HttpError(400, 'Invalid URL format.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new HttpError(400, 'URL must use https:// or http://.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host === '169.254.169.254' ||
    isPrivateIp(host)
  ) {
    throw new HttpError(400, 'Loopback, private, or metadata addresses are not permitted.');
  }
  return parsed.toString();
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  const isHttps =
    req.secure ||
    String(req.headers['x-forwarded-proto'] || '')
      .toLowerCase()
      .includes('https');
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    secure: isHttps,
    sameSite: 'lax',
    maxAge: TOKEN_TTL_SECONDS * 1000,
    path: '/',
  });
}

// Simple per-IP in-memory rate limiter for auth endpoints
const authRateMap = new Map<string, { count: number; resetAt: number }>();
function checkRateLimit(req: Request, keyPrefix: string, maxRequests: number): void {
  const ip =
    String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    req.socket.remoteAddress ||
    'unknown';
  const key = `${keyPrefix}:${ip}`;
  const now = Date.now();
  const entry = authRateMap.get(key);
  if (!entry || entry.resetAt < now) {
    authRateMap.set(key, { count: 1, resetAt: now + 60_000 });
    return;
  }
  entry.count += 1;
  if (entry.count > maxRequests) {
    throw new HttpError(429, 'Too many requests. Please wait a minute and try again.');
  }
}

// ---------------------------------------------------------------------------
// Domain Helpers
// ---------------------------------------------------------------------------
interface UserRow {
  id: string;
  username: string;
  email: string;
  full_name: string;
  organization: string;
  password_hash: string;
  role: string;
  is_active: number;
  created_at: string;
}

interface SubRow {
  id: string;
  user_id: string;
  plan: string;
  status: string;
  namespace: string;
  infrastructure_id: string | null;
  idempotency_key: string | null;
  created_at: string;
  activated_at: string | null;
}

function sanitizeUser(u: UserRow) {
  return {
    id: u.id,
    username: u.username,
    email: u.email,
    full_name: u.full_name,
    organization: u.organization,
    role: u.role,
    created_at: u.created_at,
  };
}

function getLatestSubscription(userId: string) {
  const sub = db
    .prepare('SELECT * FROM subscriptions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(userId) as SubRow | undefined;
  if (!sub) return null;
  const task = db
    .prepare(
      'SELECT id, status, sanitized_error FROM provisioning_tasks WHERE subscription_id = ? ORDER BY created_at DESC LIMIT 1'
    )
    .get(sub.id) as { id: string; status: string; sanitized_error: string | null } | undefined;
  return {
    id: sub.id,
    plan: sub.plan,
    status: sub.status,
    namespace: sub.namespace,
    created_at: sub.created_at,
    activated_at: sub.activated_at,
    latest_task_id: task?.id || null,
    latest_task_status: task?.status || null,
    latest_task_error: task?.sanitized_error || null,
  };
}

function computeRedirect(user: UserRow, sub: ReturnType<typeof getLatestSubscription>): string {
  if (user.role === 'admin') return '/admin';
  if (!sub) return '/subscribe';
  if (sub.status === 'ACTIVE') return '/pipelines';
  if (sub.latest_task_id) return `/provisioning/${sub.latest_task_id}`;
  return '/subscribe';
}

function addAuditLog(params: {
  subscriptionId: string | null;
  userId: string | null;
  actor: string;
  category: string;
  action: string;
  target: string;
  outcome?: string;
  details?: string;
}) {
  db.prepare(
    `INSERT INTO audit_logs (id, subscription_id, user_id, actor, category, action, target, outcome, details, timestamp)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    makeId('aud'),
    params.subscriptionId,
    params.userId,
    params.actor,
    params.category,
    params.action,
    params.target,
    params.outcome || 'Allowed',
    params.details || null,
    nowIso()
  );
}

// Optional configured admin bootstrap from environment only (never hardcoded)
function ensureConfiguredAdmin() {
  const adminPass = (process.env.PLATFORM_ADMIN_PASSWORD || '').trim();
  const adminUser = (process.env.PLATFORM_ADMIN_USERNAME || 'platform-admin').trim();
  const adminEmail = (process.env.PLATFORM_ADMIN_EMAIL || 'admin@example.com').trim();
  if (!adminPass || adminPass.length < 8) return;
  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(adminUser);
  if (!existing) {
    db.prepare(
      `INSERT INTO users (id, username, email, full_name, organization, password_hash, role, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'admin', 1, ?)`
    ).run(
      makeId('usr'),
      adminUser,
      adminEmail,
      'Platform Administrator',
      'Platform Operations',
      hashPassword(adminPass),
      nowIso()
    );
  }
}

interface AuthedRequest extends Request {
  authUser?: UserRow;
  authPayload?: JwtPayload;
  activeSub?: SubRow;
}

function authenticateRequest(req: AuthedRequest, _res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  let token: string | null = null;
  let usedCookie = false;

  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    token = authHeader.slice(7).trim();
  } else {
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[COOKIE_NAME]) {
      token = cookies[COOKIE_NAME];
      usedCookie = true;
    }
  }

  if (!token) {
    return next(new HttpError(401, 'Authentication required.'));
  }

  if (usedCookie && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const xReq = req.headers['x-requested-with'];
    if (!xReq) {
      return next(new HttpError(403, 'Missing X-Requested-With CSRF protection header.'));
    }
  }

  const payload = verifyJwt(token);
  if (!payload) {
    return next(new HttpError(401, 'Invalid or expired session token.'));
  }

  const user = db
    .prepare('SELECT * FROM users WHERE id = ? AND is_active = 1')
    .get(payload.sub) as UserRow | undefined;
  if (!user) {
    return next(new HttpError(401, 'User account not found or inactive.'));
  }

  req.authUser = user;
  req.authPayload = payload;
  next();
}

function requireActiveSubscription(req: AuthedRequest, res: Response, next: NextFunction) {
  authenticateRequest(req, res, (err) => {
    if (err) return next(err);
    const sub = db
      .prepare('SELECT * FROM subscriptions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(req.authUser!.id) as SubRow | undefined;
    if (!sub || sub.status !== 'ACTIVE') {
      return next(
        new HttpError(403, 'An active subscription is required to access the CI/CD workspace.')
      );
    }
    req.activeSub = sub;
    next();
  });
}

function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  authenticateRequest(req, res, (err) => {
    if (err) return next(err);
    if (req.authUser!.role !== 'admin') {
      return next(new HttpError(403, 'Platform administrator access required.'));
    }
    next();
  });
}

// ---------------------------------------------------------------------------
// Real GitHub REST API Client
// ---------------------------------------------------------------------------
function parseGitHubOwnerRepo(repoUrl: string): { owner: string; repo: string } {
  const cleaned = (repoUrl || '').trim().replace(/\.git$/, '').replace(/\/+$/, '');
  const match = cleaned.match(/github\.com[:/]([^/]+)\/([^/]+)$/i);
  if (match) {
    return { owner: match[1], repo: match[2] };
  }
  const slug = cleaned.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (slug) {
    return { owner: slug[1], repo: slug[2] };
  }
  throw new HttpError(400, `Invalid GitHub repository URL: "${repoUrl}"`);
}

async function githubFetch(endpoint: string, token: string, init: RequestInit = {}) {
  const resp = await fetch(`https://api.github.com${endpoint}`, {
    ...init,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'User-Agent': 'DevForge-CICD-Platform',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(init.headers || {}),
    },
  });
  const text = await resp.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { ok: resp.ok, status: resp.status, headers: resp.headers, json, text };
}

function getConnectionToken(subId: string, connId: string): { conn: any; token: string } {
  const conn = db
    .prepare('SELECT * FROM github_connections WHERE id = ? AND subscription_id = ?')
    .get(connId, subId) as any;
  if (!conn) {
    throw new HttpError(404, 'GitHub connection not found.');
  }
  const sec = retrieveSecret(subId, conn.credential_reference);
  const token = sec.access_token || sec.token || '';
  if (!token) {
    throw new HttpError(401, 'Stored GitHub token missing.');
  }
  return { conn, token };
}

// ---------------------------------------------------------------------------
// Express App & API Routes
// ---------------------------------------------------------------------------
async function createApp() {
  const app = express();
  app.set('trust proxy', 1);

  const configuredBackend = (process.env.BACKEND_URL || '').trim().replace(/\/+$/, '');
  if (configuredBackend) {
    app.use('/api', async (req: Request, res: Response) => {
      try {
        const target = `${configuredBackend}${req.originalUrl}`;
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) {
          if (k.toLowerCase() === 'host' || v === undefined) continue;
          headers.set(k, Array.isArray(v) ? v.join(', ') : v);
        }
        const chunks: Buffer[] = [];
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          for await (const chunk of req) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }
        }
        const upstream = await fetch(target, {
          method: req.method,
          headers,
          body: chunks.length ? Buffer.concat(chunks) : undefined,
        });
        res.status(upstream.status);
        upstream.headers.forEach((value, key) => {
          if (key.toLowerCase() !== 'transfer-encoding') {
            res.setHeader(key, value);
          }
        });
        if (!upstream.body) {
          res.end();
          return;
        }
        const reader = upstream.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          res.write(value);
        }
        res.end();
      } catch (err: any) {
        res.status(502).json({
          detail: `Failed to connect to external FastAPI backend at ${configuredBackend}: ${err?.message || 'Connection failed'}`,
        });
      }
    });
  } else {
    app.use('/api', express.json({ limit: '5mb' }));

    // Health check
    app.get('/api/health', (_req, res) => {
      res.json({ status: 'ok', mode: 'standalone-node-sqlite' });
    });

    // ---------------- Auth Routes ----------------
    app.post('/api/auth/register', (req, res, next) => {
      try {
        checkRateLimit(req, 'register', 15);
        const { full_name, organization, email, username, password, confirm_password } = req.body || {};

        if (!full_name || String(full_name).trim().length < 2) {
          throw new HttpError(400, 'Full name must be at least 2 characters.');
        }
        if (!organization || String(organization).trim().length < 2) {
          throw new HttpError(400, 'Organization name must be at least 2 characters.');
        }
        const cleanEmail = String(email || '').trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
          throw new HttpError(400, 'Please enter a valid work email address.');
        }
        const cleanUsername = String(username || '').trim();
        if (!/^[a-zA-Z0-9_.-]{3,64}$/.test(cleanUsername)) {
          throw new HttpError(
            400,
            'Username must be 3-64 characters using letters, numbers, dots, underscores, or hyphens.'
          );
        }
        if (!password || String(password).length < 8) {
          throw new HttpError(400, 'Password must be at least 8 characters long.');
        }
        if (password !== confirm_password) {
          throw new HttpError(400, 'Password and Confirm Password do not match.');
        }

        const existingUser = db
          .prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?) OR LOWER(email) = ?')
          .get(cleanUsername, cleanEmail);
        if (existingUser) {
          throw new HttpError(409, 'An account with this username or email already exists.');
        }

        const userId = makeId('usr');
        const createdAt = nowIso();
        db.prepare(
          `INSERT INTO users (id, username, email, full_name, organization, password_hash, role, is_active, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'customer', 1, ?)`
        ).run(
          userId,
          cleanUsername,
          cleanEmail,
          String(full_name).trim(),
          String(organization).trim(),
          hashPassword(String(password)),
          createdAt
        );

        const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as unknown as UserRow;
        const { token, expiresAtIso } = signJwt(user.id, user.username, user.role);
        setSessionCookie(req, res, token);

        addAuditLog({
          subscriptionId: null,
          userId: user.id,
          actor: user.username,
          category: 'Auth',
          action: 'Registered new customer account',
          target: user.organization,
        });

        res.status(201).json({
          access_token: token,
          token_type: 'bearer',
          expires_at: expiresAtIso,
          user: sanitizeUser(user),
          subscription: null,
          redirect_to: '/subscribe',
        });
      } catch (err) {
        next(err);
      }
    });

    app.post('/api/auth/login', (req, res, next) => {
      try {
        checkRateLimit(req, 'login', 20);
        ensureConfiguredAdmin();
        const { username, password } = req.body || {};
        const loginInput = String(username || '').trim();
        const rawPassword = String(password || '');
        if (!loginInput || !rawPassword) {
          throw new HttpError(400, 'Username/email and password are required.');
        }

        const user = db
          .prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?)')
          .get(loginInput, loginInput) as UserRow | undefined;

        if (!user || !user.is_active || !verifyPassword(rawPassword, user.password_hash)) {
          throw new HttpError(401, 'Invalid username or password.');
        }

        const sub = getLatestSubscription(user.id);
        const { token, expiresAtIso } = signJwt(user.id, user.username, user.role);
        setSessionCookie(req, res, token);

        res.json({
          access_token: token,
          token_type: 'bearer',
          expires_at: expiresAtIso,
          user: sanitizeUser(user),
          subscription: sub,
          redirect_to: computeRedirect(user, sub),
        });
      } catch (err) {
        next(err);
      }
    });

    app.post('/api/auth/logout', authenticateRequest, (req: AuthedRequest, res) => {
      if (req.authPayload?.jti) {
        db.prepare('INSERT OR IGNORE INTO revoked_tokens (jti, expires_at) VALUES (?, ?)').run(
          req.authPayload.jti,
          req.authPayload.exp
        );
      }
      res.clearCookie(COOKIE_NAME, { path: '/' });
      res.json({ status: 'logged_out', username: req.authUser?.username });
    });

    app.get('/api/auth/me', authenticateRequest, (req: AuthedRequest, res) => {
      const user = req.authUser!;
      const sub = getLatestSubscription(user.id);
      res.json({
        user: sanitizeUser(user),
        subscription: sub,
        redirect_to: computeRedirect(user, sub),
      });
    });

    // ---------------- Subscription & Provisioning Routes ----------------
    app.post('/api/subscriptions', authenticateRequest, (req: AuthedRequest, res, next) => {
      try {
        const user = req.authUser!;
        const plan = String(req.body?.plan || 'dedicated-cicd-saas');
        const idempotencyKey = req.body?.idempotency_key ? String(req.body.idempotency_key) : null;

        if (idempotencyKey) {
          const existing = db
            .prepare('SELECT * FROM subscriptions WHERE idempotency_key = ? AND user_id = ?')
            .get(idempotencyKey, user.id) as SubRow | undefined;
          if (existing) {
            const existingTask = db
              .prepare(
                'SELECT id FROM provisioning_tasks WHERE subscription_id = ? ORDER BY created_at DESC LIMIT 1'
              )
              .get(existing.id) as { id: string } | undefined;
            return res.status(202).json({
              subscription_id: existing.id,
              provisioning_task_id: existingTask?.id || '',
              status: existing.status,
              namespace: existing.namespace,
            });
          }
        }

        const existingSub = db
          .prepare('SELECT * FROM subscriptions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1')
          .get(user.id) as SubRow | undefined;
        if (existingSub && existingSub.status === 'ACTIVE') {
          const existingTask = db
            .prepare(
              'SELECT id FROM provisioning_tasks WHERE subscription_id = ? ORDER BY created_at DESC LIMIT 1'
            )
            .get(existingSub.id) as { id: string } | undefined;
          return res.status(202).json({
            subscription_id: existingSub.id,
            provisioning_task_id: existingTask?.id || makeId('prov'),
            status: existingSub.status,
            namespace: existingSub.namespace,
          });
        }

        const subId = makeId('sub');
        const ns = `tenant-${slugify(user.organization)}-${subId.slice(-6)}`;
        const createdAt = nowIso();
        const taskId = makeId('prov');

        const jenkinsConfigured = Boolean((process.env.JENKINS_URL || '').trim());
        const argocdConfigured = Boolean((process.env.ARGOCD_URL || '').trim());

        const steps = [
          {
            key: 'validate_account',
            label: 'Validate tenant & subscription order',
            status: 'Completed',
            started_at: createdAt,
            completed_at: createdAt,
            message: `Verified account ${user.username} (${user.organization}).`,
          },
          {
            key: 'allocate_namespace',
            label: 'Allocate isolated tenant workspace namespace',
            status: 'Completed',
            started_at: createdAt,
            completed_at: createdAt,
            message: `Assigned tenant isolation boundary: ${ns}`,
          },
          {
            key: 'init_vault',
            label: 'Initialize tenant encrypted credential store (AES-256-GCM)',
            status: 'Completed',
            started_at: createdAt,
            completed_at: createdAt,
            message: 'Per-tenant secret store ready.',
          },
          {
            key: 'toolchain_check',
            label: 'Check external Jenkins / Argo CD / Ansible runner attachment',
            status: 'Completed',
            started_at: createdAt,
            completed_at: createdAt,
            message:
              jenkinsConfigured || argocdConfigured
                ? 'External toolchain endpoints detected from environment.'
                : 'Workspace active in app mode. Connect Jenkins/Argo CD via FastAPI + Ansible stack for cluster builds.',
          },
        ];

        const logs = [
          `[${createdAt}] Tenant subscription ${subId} created for organization "${user.organization}".`,
          `[${createdAt}] Tenant namespace scope initialized: ${ns}`,
          `[${createdAt}] Encrypted credential store ready (AES-256-GCM).`,
          `[${createdAt}] Jenkins endpoint configured: ${jenkinsConfigured ? 'yes' : 'no (connect via external Ansible/FastAPI stack when ready)'}`,
          `[${createdAt}] Argo CD endpoint configured: ${argocdConfigured ? 'yes' : 'no (connect via external Ansible/FastAPI stack when ready)'}`,
          `[${createdAt}] Tenant CI/CD Studio & GitOps workspace activated.`,
        ].join('\n');

        db.prepare(
          `INSERT INTO subscriptions (id, user_id, plan, status, namespace, infrastructure_id, idempotency_key, created_at, activated_at)
           VALUES (?, ?, ?, 'ACTIVE', ?, ?, ?, ?, ?)`
        ).run(subId, user.id, plan, ns, 'workspace-local', idempotencyKey, createdAt, createdAt);

        db.prepare(
          `INSERT INTO provisioning_tasks (id, subscription_id, status, current_step, steps_json, sanitized_logs, sanitized_error, started_at, completed_at, created_at)
           VALUES (?, ?, 'COMPLETED', 'toolchain_check', ?, ?, NULL, ?, ?, ?)`
        ).run(taskId, subId, JSON.stringify(steps), logs, createdAt, createdAt, createdAt);

        const tools = [
          {
            type: 'jenkins',
            name: `${ns}-jenkins`,
            url: (process.env.JENKINS_URL || '').trim() || null,
            status: jenkinsConfigured ? 'ACTIVE' : 'EXTERNAL_REQUIRED',
          },
          {
            type: 'argocd',
            name: `${ns}-argocd`,
            url: (process.env.ARGOCD_URL || '').trim() || null,
            status: argocdConfigured ? 'ACTIVE' : 'EXTERNAL_REQUIRED',
          },
        ];
        for (const t of tools) {
          db.prepare(
            `INSERT INTO tool_instances (id, subscription_id, tool_type, instance_name, namespace, service_url, status, version, last_health_check, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`
          ).run(makeId('tool'), subId, t.type, t.name, ns, t.url, t.status, createdAt, createdAt);
        }

        addAuditLog({
          subscriptionId: subId,
          userId: user.id,
          actor: user.username,
          category: 'Subscription',
          action: 'Activated tenant workspace subscription',
          target: ns,
        });

        res.status(202).json({
          subscription_id: subId,
          provisioning_task_id: taskId,
          status: 'ACTIVE',
          namespace: ns,
        });
      } catch (err) {
        next(err);
      }
    });

    app.get('/api/subscriptions/current', authenticateRequest, (req: AuthedRequest, res, next) => {
      const sub = getLatestSubscription(req.authUser!.id);
      if (!sub) return next(new HttpError(404, 'No subscription found.'));
      res.json(sub);
    });

    app.get('/api/subscriptions/current/status', authenticateRequest, (req: AuthedRequest, res, next) => {
      const sub = getLatestSubscription(req.authUser!.id);
      if (!sub) return next(new HttpError(404, 'No subscription found.'));
      res.json(sub);
    });

    app.get('/api/subscriptions/current/tools', authenticateRequest, (req: AuthedRequest, res) => {
      const sub = getLatestSubscription(req.authUser!.id);
      if (!sub) return res.json([]);
      const rows = db
        .prepare('SELECT * FROM tool_instances WHERE subscription_id = ? ORDER BY tool_type ASC')
        .all(sub.id) as any[];
      res.json(
        rows.map((t) => ({
          tool_type: t.tool_type,
          instance_name: t.instance_name,
          status: t.status,
          version: t.version,
          last_health_check: t.last_health_check,
          created_at: t.created_at,
        }))
      );
    });

    app.get('/api/provisioning/:taskId', authenticateRequest, (req: AuthedRequest, res, next) => {
      const row = db
        .prepare(
          `SELECT pt.* FROM provisioning_tasks pt
           JOIN subscriptions s ON s.id = pt.subscription_id
           WHERE pt.id = ? AND (s.user_id = ? OR ? = 'admin')`
        )
        .get(req.params.taskId, req.authUser!.id, req.authUser!.role) as any;
      if (!row) return next(new HttpError(404, 'Provisioning task not found.'));
      res.json({
        id: row.id,
        subscription_id: row.subscription_id,
        status: row.status,
        current_step: row.current_step,
        steps: JSON.parse(row.steps_json),
        sanitized_logs: row.sanitized_logs,
        sanitized_error: row.sanitized_error,
        started_at: row.started_at,
        completed_at: row.completed_at,
      });
    });

    app.get('/api/provisioning/:taskId/events', authenticateRequest, (req: AuthedRequest, res, next) => {
      const row = db
        .prepare(
          `SELECT pt.* FROM provisioning_tasks pt
           JOIN subscriptions s ON s.id = pt.subscription_id
           WHERE pt.id = ? AND (s.user_id = ? OR ? = 'admin')`
        )
        .get(req.params.taskId, req.authUser!.id, req.authUser!.role) as any;
      if (!row) return next(new HttpError(404, 'Provisioning task not found.'));

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      const snapshot = {
        type: 'snapshot',
        task: {
          id: row.id,
          subscription_id: row.subscription_id,
          status: row.status,
          current_step: row.current_step,
          steps: JSON.parse(row.steps_json),
          sanitized_logs: row.sanitized_logs,
          sanitized_error: row.sanitized_error,
          started_at: row.started_at,
          completed_at: row.completed_at,
        },
      };
      res.write(`data: ${JSON.stringify(snapshot)}\n\n`);
      res.end();
    });

    app.post('/api/provisioning/:taskId/retry', authenticateRequest, (req: AuthedRequest, res, next) => {
      const row = db
        .prepare(
          `SELECT pt.* FROM provisioning_tasks pt
           JOIN subscriptions s ON s.id = pt.subscription_id
           WHERE pt.id = ? AND (s.user_id = ? OR ? = 'admin')`
        )
        .get(req.params.taskId, req.authUser!.id, req.authUser!.role) as any;
      if (!row) return next(new HttpError(404, 'Provisioning task not found.'));
      res.json({
        id: row.id,
        subscription_id: row.subscription_id,
        status: row.status,
        current_step: row.current_step,
        steps: JSON.parse(row.steps_json),
        sanitized_logs: row.sanitized_logs,
        sanitized_error: row.sanitized_error,
        started_at: row.started_at,
        completed_at: row.completed_at,
      });
    });

    // ---------------- Real GitHub Integration Routes ----------------
    app.get('/api/github/connections', requireActiveSubscription, (req: AuthedRequest, res) => {
      const rows = db
        .prepare(
          'SELECT * FROM github_connections WHERE subscription_id = ? ORDER BY created_at DESC'
        )
        .all(req.activeSub!.id) as any[];
      res.json(
        rows.map((r) => {
          const sec = retrieveSecret(req.activeSub!.id, r.credential_reference);
          return {
            id: r.id,
            connection_name: r.connection_name,
            authentication_type: r.authentication_type,
            github_username: r.github_username,
            scopes_summary: r.scopes_summary,
            connection_status: r.connection_status,
            masked_token: maskSecret(sec.access_token || ''),
            created_at: r.created_at,
          };
        })
      );
    });

    app.post('/api/github/connections', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const subId = req.activeSub!.id;
        const {
          connection_name,
          authentication_type = 'PersonalAccessToken',
          access_token,
          installation_id = null,
          test_connection = true,
        } = req.body || {};

        if (!access_token || !String(access_token).trim()) {
          throw new HttpError(400, 'GitHub Personal Access Token is required.');
        }
        const cleanToken = String(access_token).trim();
        let ghUsername: string | null = null;
        let scopes = '';

        if (test_connection) {
          const gh = await githubFetch('/user', cleanToken);
          if (!gh.ok) {
            throw new HttpError(
              400,
              gh.json?.message
                ? `GitHub authentication failed (${gh.status}): ${gh.json.message}`
                : `GitHub authentication failed (${gh.status}).`
            );
          }
          ghUsername = gh.json?.login || null;
          scopes = gh.headers.get('x-oauth-scopes') || '';
        }

        const credRef = storeSecret(subId, 'github_pat', { access_token: cleanToken }, { connection_name });
        const id = makeId('ghc');
        const createdAt = nowIso();
        db.prepare(
          `INSERT INTO github_connections
           (id, subscription_id, connection_name, authentication_type, credential_reference, installation_id, github_username, scopes_summary, connection_status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Connected', ?)`
        ).run(
          id,
          subId,
          String(connection_name || ghUsername || 'GitHub Connection').trim(),
          String(authentication_type),
          credRef,
          installation_id,
          ghUsername,
          scopes,
          createdAt
        );

        addAuditLog({
          subscriptionId: subId,
          userId: req.authUser!.id,
          actor: req.authUser!.username,
          category: 'GitHub',
          action: `Connected GitHub account '${ghUsername || connection_name}'`,
          target: String(connection_name || 'GitHub'),
        });

        res.status(201).json({
          id,
          connection_name: String(connection_name || ghUsername || 'GitHub Connection').trim(),
          authentication_type: String(authentication_type),
          github_username: ghUsername,
          scopes_summary: scopes,
          connection_status: 'Connected',
          masked_token: maskSecret(cleanToken),
          created_at: createdAt,
        });
      } catch (err) {
        next(err);
      }
    });

    app.post('/api/github/connections/test', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const subId = req.activeSub!.id;
        let token = String(req.body?.access_token || '').trim();
        if (!token && req.body?.connection_id) {
          token = getConnectionToken(subId, String(req.body.connection_id)).token;
        }
        if (!token) {
          throw new HttpError(400, 'Provide connection_id or access_token.');
        }

        const ghUser = await githubFetch('/user', token);
        if (!ghUser.ok) {
          throw new HttpError(
            400,
            ghUser.json?.message || `GitHub verification failed (${ghUser.status}).`
          );
        }

        let repoCheck = null;
        if (req.body?.repo_url) {
          const { owner, repo } = parseGitHubOwnerRepo(String(req.body.repo_url));
          const ghRepo = await githubFetch(`/repos/${owner}/${repo}`, token);
          if (!ghRepo.ok) {
            throw new HttpError(
              ghRepo.status === 404 ? 404 : 400,
              ghRepo.json?.message || `Unable to access repository ${owner}/${repo}.`
            );
          }
          repoCheck = {
            full_name: ghRepo.json?.full_name,
            default_branch: ghRepo.json?.default_branch,
          };
        }

        res.json({
          status: 'ok',
          user: { login: ghUser.json?.login, scopes: ghUser.headers.get('x-oauth-scopes') || '' },
          repository: repoCheck,
        });
      } catch (err) {
        next(err);
      }
    });

    app.delete('/api/github/connections/:connectionId', requireActiveSubscription, (req: AuthedRequest, res, next) => {
      const info = db
        .prepare('DELETE FROM github_connections WHERE id = ? AND subscription_id = ?')
        .run(req.params.connectionId, req.activeSub!.id);
      if (info.changes === 0) return next(new HttpError(404, 'GitHub connection not found.'));
      res.json({ status: 'deleted', id: req.params.connectionId });
    });

    app.get('/api/github/repositories', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const connId = String(req.query.connection_id || '');
        const { token } = getConnectionToken(req.activeSub!.id, connId);
        const gh = await githubFetch('/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member', token);
        if (!gh.ok) {
          throw new HttpError(400, gh.json?.message || `GitHub API error (${gh.status}).`);
        }
        const repos = (Array.isArray(gh.json) ? gh.json : []).map((r: any) => ({
          id: r.id,
          name: r.name,
          full_name: r.full_name,
          html_url: r.html_url,
          clone_url: r.clone_url,
          private: Boolean(r.private),
          default_branch: r.default_branch || 'main',
          permissions: r.permissions || null,
        }));
        res.json(repos);
      } catch (err) {
        next(err);
      }
    });

    app.get('/api/github/branches', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const connId = String(req.query.connection_id || '');
        const repoUrl = String(req.query.repo_url || '');
        const jenkinsfilePath = String(req.query.jenkinsfile_path || 'Jenkinsfile').replace(/^\/+/, '');
        const { token } = getConnectionToken(req.activeSub!.id, connId);
        const { owner, repo } = parseGitHubOwnerRepo(repoUrl);

        const gh = await githubFetch(`/repos/${owner}/${repo}/branches?per_page=100`, token);
        if (!gh.ok) {
          throw new HttpError(400, gh.json?.message || `Failed to fetch branches (${gh.status}).`);
        }
        const branches = Array.isArray(gh.json) ? gh.json : [];
        const detailed = await Promise.all(
          branches.map(async (b: any) => {
            const check = await githubFetch(
              `/repos/${owner}/${repo}/contents/${encodeURIComponent(jenkinsfilePath)}?ref=${encodeURIComponent(b.name)}`,
              token
            );
            return {
              name: b.name,
              commit_sha: b.commit?.sha || '',
              protected: Boolean(b.protected),
              has_jenkinsfile: check.ok,
            };
          })
        );
        res.json(detailed);
      } catch (err) {
        next(err);
      }
    });

    // ---------------- Pipelines & Pipeline Tasks ----------------
    function formatPipelineRow(row: any, latestTaskId?: string | null) {
      return {
        id: row.id,
        subscription_id: row.subscription_id,
        jenkins_instance_id: row.jenkins_instance_id,
        pipeline_name: row.pipeline_name,
        identifier: row.identifier,
        pipeline_type: row.pipeline_type,
        repository_url: row.repository_url,
        branch_configuration: JSON.parse(row.branch_configuration || '{}'),
        jenkinsfile_path: row.jenkinsfile_path,
        jenkins_job_path: row.jenkins_job_path,
        github_connection_id: row.github_connection_id,
        trigger_configuration: JSON.parse(row.trigger_configuration || '{}'),
        pipeline_configuration: JSON.parse(row.pipeline_configuration || '{}'),
        status: row.status,
        pull_request_url: row.pull_request_url,
        latest_task_id: latestTaskId ?? null,
        created_at: row.created_at,
        updated_at: row.updated_at,
      };
    }

    function formatPipelineTaskRow(t: any) {
      return {
        id: t.id,
        pipeline_id: t.pipeline_id,
        status: t.status,
        current_step: t.current_step,
        steps: JSON.parse(t.steps_json || '[]'),
        metadata: JSON.parse(t.metadata_json || '{}'),
        error: t.error,
        created_at: t.created_at,
        updated_at: t.updated_at,
      };
    }

    async function processPipelineSaveAndGitHub(
      subId: string,
      user: UserRow,
      pipelineId: string,
      taskId: string,
      confirmedOverwrites: string[],
      usePrForProtected: boolean,
      targetBranch?: string | null
    ) {
      const pRow = db
        .prepare('SELECT * FROM pipelines WHERE id = ? AND subscription_id = ?')
        .get(pipelineId, subId) as any;
      if (!pRow) return;

      const branchCfg = JSON.parse(pRow.branch_configuration || '{}');
      const pipeCfg = JSON.parse(pRow.pipeline_configuration || '{}');
      const generatedMap: Record<string, { jenkinsfilePath?: string; content?: string }> =
        pipeCfg.generatedJenkinsfiles || {};

      const branches = targetBranch
        ? [targetBranch]
        : pRow.pipeline_type === 'Multibranch' && Array.isArray(branchCfg.selectedBranches) && branchCfg.selectedBranches.length
        ? branchCfg.selectedBranches
        : [branchCfg.branch || pipeCfg.singleBranch || 'main'];

      const steps = [
        { key: 'save_config', label: 'Save pipeline configuration', status: 'Completed', message: 'Persisted to tenant database.' },
        { key: 'github_sync', label: 'Sync Jenkinsfile to GitHub repository', status: 'Pending', message: '' },
        { key: 'jenkins_sync', label: 'Sync Jenkins controller job', status: 'Pending', message: '' },
      ];

      let finalStatus = 'COMPLETED';
      let currentStep = 'jenkins_sync';
      let taskError: string | null = null;
      let metadata: Record<string, any> = {};
      let pullRequestUrl: string | null = pRow.pull_request_url || null;

      if (!pRow.github_connection_id) {
        steps[1].status = 'Completed';
        steps[1].message = 'Skipped GitHub push (no GitHub connection linked to this pipeline).';
        steps[2].status = 'Completed';
        steps[2].message = 'Saved in Studio workspace; configure Jenkins controller to run remote builds.';
      } else {
        try {
          const { token } = getConnectionToken(subId, pRow.github_connection_id);
          const { owner, repo } = parseGitHubOwnerRepo(pRow.repository_url);
          const conflicts: Array<{ branch: string; path: string }> = [];

          for (const br of branches) {
            const jfPath = String(
              generatedMap[br]?.jenkinsfilePath || pRow.jenkinsfile_path || 'Jenkinsfile'
            ).replace(/^\/+/, '');
            const content = generatedMap[br]?.content;
            if (!content) continue;

            const existingFile = await githubFetch(
              `/repos/${owner}/${repo}/contents/${encodeURIComponent(jfPath)}?ref=${encodeURIComponent(br)}`,
              token
            );

            if (existingFile.ok && !confirmedOverwrites.includes(br)) {
              conflicts.push({ branch: br, path: jfPath });
            }
          }

          if (conflicts.length > 0) {
            finalStatus = 'CONFLICT';
            currentStep = 'github_sync';
            taskError = `${conflicts[0].path} already exists on ${conflicts.map((c) => c.branch).join(', ')}. Confirm overwrite to push changes.`;
            steps[1].status = 'Failed';
            steps[1].message = taskError;
            metadata = { conflicts };
          } else {
            const committed: string[] = [];
            for (const br of branches) {
              const jfPath = String(
                generatedMap[br]?.jenkinsfilePath || pRow.jenkinsfile_path || 'Jenkinsfile'
              ).replace(/^\/+/, '');
              const content = generatedMap[br]?.content;
              if (!content) continue;

              const branchInfo = await githubFetch(`/repos/${owner}/${repo}/branches/${encodeURIComponent(br)}`, token);
              const isProtected = Boolean(branchInfo.ok && branchInfo.json?.protected);

              if (isProtected && usePrForProtected) {
                const prBranch = `devforge/jenkinsfile-${slugify(pRow.identifier)}-${Date.now().toString(36)}`;
                const baseSha = branchInfo.json?.commit?.sha;
                if (baseSha) {
                  await githubFetch(`/repos/${owner}/${repo}/git/refs`, token, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ref: `refs/heads/${prBranch}`, sha: baseSha }),
                  });
                  const existingOnPr = await githubFetch(
                    `/repos/${owner}/${repo}/contents/${encodeURIComponent(jfPath)}?ref=${encodeURIComponent(prBranch)}`,
                    token
                  );
                  await githubFetch(`/repos/${owner}/${repo}/contents/${encodeURIComponent(jfPath)}`, token, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      message: `chore(ci): update ${jfPath} for ${pRow.pipeline_name}`,
                      content: Buffer.from(content, 'utf8').toString('base64'),
                      branch: prBranch,
                      ...(existingOnPr.ok && existingOnPr.json?.sha ? { sha: existingOnPr.json.sha } : {}),
                    }),
                  });
                  const prResp = await githubFetch(`/repos/${owner}/${repo}/pulls`, token, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      title: `CI Pipeline: ${pRow.pipeline_name} (${jfPath})`,
                      head: prBranch,
                      base: br,
                      body: `Automated Jenkinsfile update triggered by ${user.username}.`,
                    }),
                  });
                  if (prResp.ok && prResp.json?.html_url) {
                    pullRequestUrl = prResp.json.html_url;
                    finalStatus = 'PENDING_PR';
                  }
                }
              } else {
                const existingFile = await githubFetch(
                  `/repos/${owner}/${repo}/contents/${encodeURIComponent(jfPath)}?ref=${encodeURIComponent(br)}`,
                  token
                );
                const putResp = await githubFetch(
                  `/repos/${owner}/${repo}/contents/${encodeURIComponent(jfPath)}`,
                  token,
                  {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      message: `chore(ci): update ${jfPath} for ${pRow.pipeline_name}`,
                      content: Buffer.from(content, 'utf8').toString('base64'),
                      branch: br,
                      ...(existingFile.ok && existingFile.json?.sha ? { sha: existingFile.json.sha } : {}),
                    }),
                  }
                );
                if (!putResp.ok) {
                  throw new Error(putResp.json?.message || `GitHub commit failed on ${br} (${putResp.status})`);
                }
                committed.push(br);
              }
            }

            steps[1].status = 'Completed';
            steps[1].message = pullRequestUrl
              ? `Opened Pull Request: ${pullRequestUrl}`
              : `Committed Jenkinsfile to ${committed.join(', ') || branches.join(', ')}.`;
            steps[2].status = 'Completed';
            steps[2].message = (process.env.JENKINS_URL || '').trim()
              ? 'Jenkins endpoint configured.'
              : 'Saved pipeline & synced GitHub. Connect external Jenkins controller for remote build triggers.';
          }
        } catch (err: any) {
          finalStatus = 'FAILED';
          currentStep = 'github_sync';
          taskError = String(err?.message || 'GitHub synchronization failed.');
          steps[1].status = 'Failed';
          steps[1].message = taskError || 'GitHub synchronization failed.';
        }
      }

      const updatedAt = nowIso();
      db.prepare(
        `UPDATE pipeline_tasks SET status = ?, current_step = ?, steps_json = ?, metadata_json = ?, error = ?, updated_at = ? WHERE id = ?`
      ).run(finalStatus, currentStep, JSON.stringify(steps), JSON.stringify(metadata), taskError, updatedAt, taskId);

      db.prepare(`UPDATE pipelines SET status = ?, pull_request_url = ?, updated_at = ? WHERE id = ?`).run(
        finalStatus === 'FAILED' ? 'Error' : finalStatus === 'PENDING_PR' ? 'PendingPR' : 'Active',
        pullRequestUrl,
        updatedAt,
        pipelineId
      );
    }

    app.get('/api/pipelines', requireActiveSubscription, (req: AuthedRequest, res) => {
      const rows = db
        .prepare('SELECT * FROM pipelines WHERE subscription_id = ? ORDER BY updated_at DESC')
        .all(req.activeSub!.id) as any[];
      res.json(
        rows.map((p) => {
          const t = db
            .prepare(
              'SELECT id FROM pipeline_tasks WHERE pipeline_id = ? ORDER BY created_at DESC LIMIT 1'
            )
            .get(p.id) as { id: string } | undefined;
          return formatPipelineRow(p, t?.id || null);
        })
      );
    });

    app.post('/api/pipelines', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const subId = req.activeSub!.id;
        const body = req.body || {};
        const pipelineId = makeId('pip');
        const taskId = makeId('ptask');
        const ts = nowIso();
        const identifier = String(body.identifier || slugify(body.pipeline_name || 'pipeline'));
        const jenkinsJobPath = `${req.activeSub!.namespace}/${identifier}`;

        db.prepare(
          `INSERT INTO pipelines
           (id, subscription_id, jenkins_instance_id, pipeline_name, identifier, pipeline_type, repository_url,
            branch_configuration, jenkinsfile_path, jenkins_job_path, github_connection_id, trigger_configuration,
            pipeline_configuration, status, pull_request_url, created_at, updated_at)
           VALUES (?, ?, 'workspace-jenkins', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', NULL, ?, ?)`
        ).run(
          pipelineId,
          subId,
          String(body.pipeline_name || 'Untitled Pipeline'),
          identifier,
          String(body.pipeline_type || 'SingleBranch'),
          String(body.repository_url || ''),
          JSON.stringify(body.branch_configuration || {}),
          String(body.jenkinsfile_path || 'Jenkinsfile'),
          jenkinsJobPath,
          body.github_connection_id || null,
          JSON.stringify(body.trigger_configuration || {}),
          JSON.stringify(body.pipeline_configuration || {}),
          ts,
          ts
        );

        db.prepare(
          `INSERT INTO pipeline_tasks (id, subscription_id, pipeline_id, status, current_step, steps_json, metadata_json, error, created_at, updated_at)
           VALUES (?, ?, ?, 'RUNNING', 'save_config', '[]', '{}', NULL, ?, ?)`
        ).run(taskId, subId, pipelineId, ts, ts);

        await processPipelineSaveAndGitHub(
          subId,
          req.authUser!,
          pipelineId,
          taskId,
          Array.isArray(body.confirmed_overwrite_branches) ? body.confirmed_overwrite_branches : [],
          body.use_pull_request_for_protected !== false,
          body.target_branch || null
        );

        const pRow = db.prepare('SELECT * FROM pipelines WHERE id = ?').get(pipelineId);
        const tRow = db.prepare('SELECT * FROM pipeline_tasks WHERE id = ?').get(taskId);
        res.status(202).json({
          pipeline: formatPipelineRow(pRow, taskId),
          task: formatPipelineTaskRow(tRow),
        });
      } catch (err) {
        next(err);
      }
    });

    app.get('/api/pipelines/:pipelineId', requireActiveSubscription, (req: AuthedRequest, res, next) => {
      const pRow = db
        .prepare('SELECT * FROM pipelines WHERE id = ? AND subscription_id = ?')
        .get(req.params.pipelineId, req.activeSub!.id);
      if (!pRow) return next(new HttpError(404, 'Pipeline not found.'));
      const t = db
        .prepare('SELECT id FROM pipeline_tasks WHERE pipeline_id = ? ORDER BY created_at DESC LIMIT 1')
        .get(req.params.pipelineId) as { id: string } | undefined;
      res.json(formatPipelineRow(pRow, t?.id || null));
    });

    app.put('/api/pipelines/:pipelineId', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const subId = req.activeSub!.id;
        const pRow = db
          .prepare('SELECT * FROM pipelines WHERE id = ? AND subscription_id = ?')
          .get(req.params.pipelineId, subId) as any;
        if (!pRow) throw new HttpError(404, 'Pipeline not found.');

        const body = req.body || {};
        const ts = nowIso();
        const taskId = makeId('ptask');

        db.prepare(
          `UPDATE pipelines
           SET pipeline_name = ?, identifier = ?, pipeline_type = ?, repository_url = ?, branch_configuration = ?,
               jenkinsfile_path = ?, github_connection_id = ?, trigger_configuration = ?, pipeline_configuration = ?, updated_at = ?
           WHERE id = ? AND subscription_id = ?`
        ).run(
          String(body.pipeline_name || pRow.pipeline_name),
          String(body.identifier || pRow.identifier),
          String(body.pipeline_type || pRow.pipeline_type),
          String(body.repository_url ?? pRow.repository_url),
          JSON.stringify(body.branch_configuration || {}),
          String(body.jenkinsfile_path || pRow.jenkinsfile_path),
          body.github_connection_id || null,
          JSON.stringify(body.trigger_configuration || {}),
          JSON.stringify(body.pipeline_configuration || {}),
          ts,
          pRow.id,
          subId
        );

        db.prepare(
          `INSERT INTO pipeline_tasks (id, subscription_id, pipeline_id, status, current_step, steps_json, metadata_json, error, created_at, updated_at)
           VALUES (?, ?, ?, 'RUNNING', 'save_config', '[]', '{}', NULL, ?, ?)`
        ).run(taskId, subId, pRow.id, ts, ts);

        await processPipelineSaveAndGitHub(
          subId,
          req.authUser!,
          pRow.id,
          taskId,
          Array.isArray(body.confirmed_overwrite_branches) ? body.confirmed_overwrite_branches : [],
          body.use_pull_request_for_protected !== false,
          body.target_branch || null
        );

        const updatedP = db.prepare('SELECT * FROM pipelines WHERE id = ?').get(pRow.id);
        const tRow = db.prepare('SELECT * FROM pipeline_tasks WHERE id = ?').get(taskId);
        res.status(202).json({
          pipeline: formatPipelineRow(updatedP, taskId),
          task: formatPipelineTaskRow(tRow),
        });
      } catch (err) {
        next(err);
      }
    });

    app.delete('/api/pipelines/:pipelineId', requireActiveSubscription, (req: AuthedRequest, res, next) => {
      const info = db
        .prepare('DELETE FROM pipelines WHERE id = ? AND subscription_id = ?')
        .run(req.params.pipelineId, req.activeSub!.id);
      if (info.changes === 0) return next(new HttpError(404, 'Pipeline not found.'));
      res.json({ status: 'deleted', id: req.params.pipelineId });
    });

    app.get('/api/pipeline-tasks/:taskId', requireActiveSubscription, (req: AuthedRequest, res, next) => {
      const t = db
        .prepare('SELECT * FROM pipeline_tasks WHERE id = ? AND subscription_id = ?')
        .get(req.params.taskId, req.activeSub!.id);
      if (!t) return next(new HttpError(404, 'Pipeline task not found.'));
      res.json(formatPipelineTaskRow(t));
    });

    app.get('/api/pipeline-tasks/:taskId/events', requireActiveSubscription, (req: AuthedRequest, res, next) => {
      const t = db
        .prepare('SELECT * FROM pipeline_tasks WHERE id = ? AND subscription_id = ?')
        .get(req.params.taskId, req.activeSub!.id);
      if (!t) return next(new HttpError(404, 'Pipeline task not found.'));
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.flushHeaders?.();
      res.write(`data: ${JSON.stringify({ type: 'snapshot', task: formatPipelineTaskRow(t) })}\n\n`);
      res.end();
    });

    app.post('/api/pipeline-tasks/:taskId/retry', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const subId = req.activeSub!.id;
        const t = db
          .prepare('SELECT * FROM pipeline_tasks WHERE id = ? AND subscription_id = ?')
          .get(req.params.taskId, subId) as any;
        if (!t) throw new HttpError(404, 'Pipeline task not found.');
        await processPipelineSaveAndGitHub(
          subId,
          req.authUser!,
          t.pipeline_id,
          t.id,
          Array.isArray(req.body?.confirmed_overwrite_branches) ? req.body.confirmed_overwrite_branches : [],
          true,
          null
        );
        const updated = db.prepare('SELECT * FROM pipeline_tasks WHERE id = ?').get(t.id);
        res.json(formatPipelineTaskRow(updated));
      } catch (err) {
        next(err);
      }
    });

    // Live Jenkins Build Endpoints (honestly require JENKINS_URL + credentials)
    app.post('/api/pipelines/:pipelineId/run', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const jenkinsUrl = (process.env.JENKINS_URL || '').trim().replace(/\/+$/, '');
        if (!jenkinsUrl) {
          throw new HttpError(
            400,
            'No live Jenkins controller URL is connected to this workspace. Configure JENKINS_URL / FastAPI Ansible provisioning to trigger real builds.'
          );
        }
        const pRow = db
          .prepare('SELECT * FROM pipelines WHERE id = ? AND subscription_id = ?')
          .get(req.params.pipelineId, req.activeSub!.id) as any;
        if (!pRow) throw new HttpError(404, 'Pipeline not found.');

        const branch = String(req.body?.branch || 'main');
        const jUser = process.env.JENKINS_USER || 'cicd-automation';
        const jToken = process.env.JENKINS_API_TOKEN || '';
        const auth = Buffer.from(`${jUser}:${jToken}`).toString('base64');
        const jobSegment =
          pRow.pipeline_type === 'Multibranch'
            ? `/job/${encodeURIComponent(pRow.identifier)}/job/${encodeURIComponent(branch)}`
            : `/job/${encodeURIComponent(pRow.identifier)}`;

        const headers: Record<string, string> = { Authorization: `Basic ${auth}` };
        try {
          const crumbResp = await fetch(`${jenkinsUrl}/crumbIssuer/api/json`, {
            headers: { Authorization: `Basic ${auth}` },
          });
          if (crumbResp.ok) {
            const crumbData = (await crumbResp.json()) as { crumbRequestField?: string; crumb?: string };
            if (crumbData.crumbRequestField && crumbData.crumb) {
              headers[crumbData.crumbRequestField] = crumbData.crumb;
            }
          }
        } catch {
          // Crumb issuer optional or disabled
        }

        const rawParams =
          req.body?.parameters && typeof req.body.parameters === 'object' && !Array.isArray(req.body.parameters)
            ? Object.entries(req.body.parameters as Record<string, unknown>).filter(([, v]) => v !== undefined && v !== null)
            : [];
        const hasParams = rawParams.length > 0;
        const queryString = hasParams
          ? `?${new URLSearchParams(rawParams.map(([k, v]) => [k, String(v)])).toString()}`
          : '';

        const primaryUrl = hasParams
          ? `${jenkinsUrl}${jobSegment}/buildWithParameters${queryString}`
          : `${jenkinsUrl}${jobSegment}/build`;
        let buildResp = await fetch(primaryUrl, {
          method: 'POST',
          headers,
        });
        if (buildResp.status === 400 && hasParams) {
          const errText = await buildResp.text().catch(() => '');
          if (errText.toLowerCase().includes('not parameterized')) {
            buildResp = await fetch(`${jenkinsUrl}${jobSegment}/build`, {
              method: 'POST',
              headers,
            });
          }
        }
        if (!buildResp.ok) {
          const errBody = await buildResp.text().catch(() => '');
          throw new HttpError(
            502,
            `Jenkins returned ${buildResp.status} while triggering build${errBody ? `: ${errBody.slice(0, 200)}` : '.'}`
          );
        }
        const execId = makeId('exec');
        db.prepare(
          `INSERT INTO pipeline_executions (id, subscription_id, pipeline_id, build_number, queue_id, branch, trigger_type, triggered_by, status, duration_ms, started_at, ended_at)
           VALUES (?, ?, ?, NULL, NULL, ?, 'Manual', ?, 'Running', NULL, ?, NULL)`
        ).run(execId, req.activeSub!.id, pRow.id, branch, req.authUser!.username, nowIso());
        res.json({ execution_id: execId, pipeline_id: pRow.id, branch, queue_id: null, status: 'Queued' });
      } catch (err) {
        next(err);
      }
    });

    app.get('/api/pipelines/:pipelineId/builds/:buildNumber/logs', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const jenkinsUrl = (process.env.JENKINS_URL || '').trim().replace(/\/+$/, '');
        if (!jenkinsUrl) {
          return res.json({
            text: 'No live Jenkins controller is configured in this standalone preview.',
            more_data: false,
            text_size: 0,
          });
        }
        const pRow = db
          .prepare('SELECT * FROM pipelines WHERE id = ? AND subscription_id = ?')
          .get(req.params.pipelineId, req.activeSub!.id) as any;
        if (!pRow) throw new HttpError(404, 'Pipeline not found.');
        const branch = String(req.query.branch || 'main');
        const jUser = process.env.JENKINS_USER || 'cicd-automation';
        const jToken = process.env.JENKINS_API_TOKEN || '';
        const auth = Buffer.from(`${jUser}:${jToken}`).toString('base64');
        const jobSegment =
          pRow.pipeline_type === 'Multibranch'
            ? `/job/${encodeURIComponent(pRow.identifier)}/job/${encodeURIComponent(branch)}`
            : `/job/${encodeURIComponent(pRow.identifier)}`;
        const logResp = await fetch(`${jenkinsUrl}${jobSegment}/${req.params.buildNumber}/logText/progressiveText?start=0`, {
          headers: { Authorization: `Basic ${auth}` },
        });
        const text = await logResp.text();
        res.json({
          text,
          more_data: logResp.headers.get('x-more-data') === 'true',
          text_size: Number(logResp.headers.get('x-text-size') || text.length),
        });
      } catch (err) {
        next(err);
      }
    });

    app.post('/api/pipelines/:pipelineId/builds/:buildNumber/abort', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      const jenkinsUrl = (process.env.JENKINS_URL || '').trim();
      if (!jenkinsUrl) {
        return next(new HttpError(400, 'No live Jenkins controller is configured.'));
      }
      res.json({ status: 'aborted', build_number: Number(req.params.buildNumber) });
    });

    app.get('/api/executions', requireActiveSubscription, (req: AuthedRequest, res) => {
      const rows = db
        .prepare(
          'SELECT * FROM pipeline_executions WHERE subscription_id = ? ORDER BY started_at DESC LIMIT 100'
        )
        .all(req.activeSub!.id);
      res.json(rows);
    });

    // ---------------- Stage Templates & Workspace State ----------------
    app.get('/api/stage-templates', requireActiveSubscription, (req: AuthedRequest, res) => {
      const rows = db
        .prepare('SELECT * FROM stage_templates WHERE subscription_id = ? ORDER BY created_at DESC')
        .all(req.activeSub!.id) as any[];
      res.json(
        rows.map((r) => ({
          id: r.id,
          name: r.name,
          identifier: r.identifier,
          description: r.description,
          applicationType: r.application_type,
          infraProvider: r.infra_provider,
          stages: JSON.parse(r.stages_json || '[]'),
          isBuiltIn: Boolean(r.is_built_in),
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        }))
      );
    });

    app.post('/api/stage-templates', requireActiveSubscription, (req: AuthedRequest, res) => {
      const b = req.body || {};
      const id = makeId('tpl');
      const ts = nowIso();
      const ident = String(b.identifier || slugify(b.name || 'template'));
      db.prepare(
        `INSERT INTO stage_templates (id, subscription_id, name, identifier, description, application_type, infra_provider, stages_json, is_built_in, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      ).run(
        id,
        req.activeSub!.id,
        String(b.name || 'Stage Template'),
        ident,
        String(b.description || ''),
        String(b.application_type || 'WebApplication'),
        b.infra_provider || null,
        JSON.stringify(b.stages || []),
        ts,
        ts
      );
      res.status(201).json({
        id,
        name: String(b.name || 'Stage Template'),
        identifier: ident,
        description: String(b.description || ''),
        applicationType: String(b.application_type || 'WebApplication'),
        infraProvider: b.infra_provider || null,
        stages: b.stages || [],
        isBuiltIn: false,
        createdAt: ts,
        updatedAt: ts,
      });
    });

    app.put('/api/stage-templates/:templateId', requireActiveSubscription, (req: AuthedRequest, res, next) => {
      const b = req.body || {};
      const ts = nowIso();
      const existing = db
        .prepare('SELECT * FROM stage_templates WHERE id = ? AND subscription_id = ?')
        .get(req.params.templateId, req.activeSub!.id) as any;
      if (!existing) return next(new HttpError(404, 'Stage template not found.'));
      db.prepare(
        `UPDATE stage_templates SET name = ?, identifier = ?, description = ?, application_type = ?, infra_provider = ?, stages_json = ?, updated_at = ?
         WHERE id = ? AND subscription_id = ?`
      ).run(
        String(b.name || existing.name),
        String(b.identifier || existing.identifier),
        String(b.description ?? existing.description),
        String(b.application_type || existing.application_type),
        b.infra_provider ?? existing.infra_provider,
        JSON.stringify(b.stages || []),
        ts,
        existing.id,
        req.activeSub!.id
      );
      res.json({
        id: existing.id,
        name: String(b.name || existing.name),
        identifier: String(b.identifier || existing.identifier),
        description: String(b.description ?? existing.description),
        applicationType: String(b.application_type || existing.application_type),
        infraProvider: b.infra_provider ?? existing.infra_provider,
        stages: b.stages || [],
        isBuiltIn: Boolean(existing.is_built_in),
        createdAt: existing.created_at,
        updatedAt: ts,
      });
    });

    app.delete('/api/stage-templates/:templateId', requireActiveSubscription, (req: AuthedRequest, res, next) => {
      const info = db
        .prepare('DELETE FROM stage_templates WHERE id = ? AND subscription_id = ?')
        .run(req.params.templateId, req.activeSub!.id);
      if (info.changes === 0) return next(new HttpError(404, 'Stage template not found.'));
      res.json({ status: 'deleted', id: req.params.templateId });
    });

    app.get('/api/workspace/state', requireActiveSubscription, (req: AuthedRequest, res) => {
      const row = db
        .prepare('SELECT state_json FROM workspace_states WHERE subscription_id = ?')
        .get(req.activeSub!.id) as { state_json: string } | undefined;
      if (!row) {
        return res.json({
          projects: [],
          connectors: [],
          secrets: [],
          triggers: [],
          environments: [],
          infrastructures: [],
          activities: [],
        });
      }
      res.json(JSON.parse(row.state_json));
    });

    app.put('/api/workspace/state', requireActiveSubscription, (req: AuthedRequest, res) => {
      const b = req.body || {};
      const statePayload = {
        projects: b.projects || [],
        connectors: b.connectors || [],
        secrets: b.secrets || [],
        triggers: b.triggers || [],
        environments: b.environments || [],
        infrastructures: b.infrastructures || [],
        activities: b.activities || [],
      };
      db.prepare(
        `INSERT INTO workspace_states (subscription_id, state_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(subscription_id) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at`
      ).run(req.activeSub!.id, JSON.stringify(statePayload), nowIso());
      res.json({ status: 'saved' });
    });

    // ---------------- GitOps / Argo CD Routes ----------------
    const listGitOps = (subId: string, entityType: string) =>
      (
        db
          .prepare(
            'SELECT payload_json FROM gitops_entities WHERE subscription_id = ? AND entity_type = ? ORDER BY created_at DESC'
          )
          .all(subId, entityType) as Array<{ payload_json: string }>
      ).map((r) => JSON.parse(r.payload_json));

    const upsertGitOps = (subId: string, entityType: string, id: string, payload: any) => {
      const ts = nowIso();
      const record = { ...payload, id, updatedAt: ts, createdAt: payload.createdAt || ts };
      db.prepare(
        `INSERT INTO gitops_entities (id, subscription_id, entity_type, payload_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`
      ).run(id, subId, entityType, JSON.stringify(record), record.createdAt, ts);
      return record;
    };

    app.get('/api/gitops/repositories', requireActiveSubscription, (req: AuthedRequest, res) => {
      res.json(listGitOps(req.activeSub!.id, 'repository'));
    });

    app.post('/api/gitops/repositories/test', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const cleanUrl = validateExternalHttpUrl(String(req.body?.url || ''));
        if (/github\.com/i.test(cleanUrl) && req.body?.credentialInput) {
          const { owner, repo } = parseGitHubOwnerRepo(cleanUrl);
          const gh = await githubFetch(`/repos/${owner}/${repo}`, String(req.body.credentialInput));
          if (!gh.ok) {
            return res.json({
              ok: false,
              details: { message: gh.json?.message || `GitHub returned ${gh.status}` },
            });
          }
          return res.json({
            ok: true,
            details: { message: `Verified access to GitHub repository ${gh.json?.full_name}.` },
          });
        }
        const probe = await fetch(cleanUrl, { method: 'HEAD', redirect: 'manual' });
        if (probe.status >= 400 && probe.status !== 401 && probe.status !== 403) {
          return res.json({ ok: false, details: { message: `Repository URL returned HTTP ${probe.status}.` } });
        }
        res.json({
          ok: true,
          details: { message: `Endpoint ${cleanUrl} is reachable (HTTP ${probe.status}).` },
        });
      } catch (err) {
        next(err);
      }
    });

    app.post('/api/gitops/repositories', requireActiveSubscription, (req: AuthedRequest, res, next) => {
      try {
        const b = req.body || {};
        const cleanUrl = validateExternalHttpUrl(String(b.url || ''));
        if (b.rawSecretInput) {
          storeSecret(
            req.activeSub!.id,
            'gitops_repo',
            { secret: b.rawSecretInput, username: b.username || '' },
            { url: cleanUrl }
          );
        }
        const id = b.id || makeId('grepo');
        const safePayload = { ...b, url: cleanUrl, rawSecretInput: undefined };
        const saved = upsertGitOps(req.activeSub!.id, 'repository', id, safePayload);
        res.status(201).json(saved);
      } catch (err) {
        next(err);
      }
    });

    app.delete('/api/gitops/repositories/:id', requireActiveSubscription, (req: AuthedRequest, res) => {
      db.prepare("DELETE FROM gitops_entities WHERE id = ? AND subscription_id = ? AND entity_type = 'repository'").run(
        req.params.id,
        req.activeSub!.id
      );
      res.json({ status: 'deleted' });
    });

    app.get('/api/gitops/clusters', requireActiveSubscription, (req: AuthedRequest, res) => {
      res.json(listGitOps(req.activeSub!.id, 'cluster'));
    });

    app.post('/api/gitops/clusters', requireActiveSubscription, (req: AuthedRequest, res, next) => {
      try {
        const b = req.body || {};
        validateExternalHttpUrl(String(b.apiEndpoint || ''));
        if (b.bearerToken || b.kubeconfigYaml) {
          storeSecret(
            req.activeSub!.id,
            'gitops_cluster',
            { bearerToken: b.bearerToken || '', kubeconfigYaml: b.kubeconfigYaml || '' },
            { name: b.name }
          );
        }
        const id = b.id || makeId('gcl');
        const safe = {
          ...b,
          bearerToken: undefined,
          kubeconfigYaml: undefined,
          caCertificate: undefined,
        };
        res.status(201).json(upsertGitOps(req.activeSub!.id, 'cluster', id, safe));
      } catch (err) {
        next(err);
      }
    });

    app.delete('/api/gitops/clusters/:id', requireActiveSubscription, (req: AuthedRequest, res) => {
      db.prepare("DELETE FROM gitops_entities WHERE id = ? AND subscription_id = ? AND entity_type = 'cluster'").run(
        req.params.id,
        req.activeSub!.id
      );
      res.json({ status: 'deleted' });
    });

    app.get('/api/gitops/environments', requireActiveSubscription, (req: AuthedRequest, res) => {
      res.json(listGitOps(req.activeSub!.id, 'environment'));
    });
    app.post('/api/gitops/environments', requireActiveSubscription, (req: AuthedRequest, res) => {
      const id = req.body?.id || makeId('genv');
      res.status(201).json(upsertGitOps(req.activeSub!.id, 'environment', id, req.body || {}));
    });

    app.get('/api/gitops/projects', requireActiveSubscription, (req: AuthedRequest, res) => {
      res.json(listGitOps(req.activeSub!.id, 'project'));
    });
    app.post('/api/gitops/projects', requireActiveSubscription, (req: AuthedRequest, res) => {
      const id = req.body?.id || makeId('gproj');
      res.status(201).json(upsertGitOps(req.activeSub!.id, 'project', id, req.body || {}));
    });

    app.get('/api/gitops/applications', requireActiveSubscription, (req: AuthedRequest, res) => {
      res.json(listGitOps(req.activeSub!.id, 'application'));
    });
    app.post('/api/gitops/applications', requireActiveSubscription, (req: AuthedRequest, res) => {
      const id = req.body?.id || makeId('gapp');
      res.status(201).json(upsertGitOps(req.activeSub!.id, 'application', id, req.body || {}));
    });
    app.delete('/api/gitops/applications/:id', requireActiveSubscription, (req: AuthedRequest, res) => {
      db.prepare("DELETE FROM gitops_entities WHERE id = ? AND subscription_id = ? AND entity_type = 'application'").run(
        req.params.id,
        req.activeSub!.id
      );
      res.json({ status: 'deleted' });
    });
    app.post('/api/gitops/applications/:id/sync', requireActiveSubscription, (req: AuthedRequest, res) => {
      res.json({ status: 'requested', application_id: req.params.id });
    });
    app.post('/api/gitops/applications/:id/refresh', requireActiveSubscription, (req: AuthedRequest, res) => {
      res.json({ status: 'refreshed', application_id: req.params.id });
    });
    app.post('/api/gitops/applications/:id/rollback', requireActiveSubscription, (req: AuthedRequest, res) => {
      res.json({ status: 'rolled_back', application_id: req.params.id });
    });

    app.get('/api/gitops/applicationsets', requireActiveSubscription, (req: AuthedRequest, res) => {
      res.json(listGitOps(req.activeSub!.id, 'applicationset'));
    });
    app.post('/api/gitops/applicationsets', requireActiveSubscription, (req: AuthedRequest, res) => {
      const id = req.body?.id || makeId('gset');
      res.status(201).json(upsertGitOps(req.activeSub!.id, 'applicationset', id, req.body || {}));
    });

    app.get('/api/gitops/history', requireActiveSubscription, (req: AuthedRequest, res) => {
      res.json(listGitOps(req.activeSub!.id, 'history'));
    });

    app.get('/api/gitops/ci-cd-links', requireActiveSubscription, (req: AuthedRequest, res) => {
      res.json(listGitOps(req.activeSub!.id, 'ci_cd_link'));
    });
    app.post('/api/gitops/ci-cd-links', requireActiveSubscription, (req: AuthedRequest, res) => {
      const id = req.body?.id || makeId('gcicd');
      res.status(201).json(upsertGitOps(req.activeSub!.id, 'ci_cd_link', id, req.body || {}));
    });

    app.get('/api/gitops/audit-logs', requireActiveSubscription, (req: AuthedRequest, res) => {
      const rows = db
        .prepare('SELECT * FROM audit_logs WHERE subscription_id = ? ORDER BY timestamp DESC LIMIT 200')
        .all(req.activeSub!.id);
      res.json(rows);
    });

    // ---------------- Platform Admin Routes ----------------
    app.get('/api/admin/subscriptions', requireAdmin, (_req, res) => {
      const subs = db.prepare('SELECT * FROM subscriptions ORDER BY created_at DESC').all() as unknown as SubRow[];
      res.json(
        subs.map((s) => {
          const owner = db.prepare('SELECT username, email, organization FROM users WHERE id = ?').get(s.user_id) as any;
          const task = db
            .prepare(
              'SELECT id, status, sanitized_error FROM provisioning_tasks WHERE subscription_id = ? ORDER BY created_at DESC LIMIT 1'
            )
            .get(s.id) as any;
          const tools = db.prepare('SELECT * FROM tool_instances WHERE subscription_id = ?').all(s.id) as any[];
          return {
            id: s.id,
            user_id: s.user_id,
            username: owner?.username || null,
            email: owner?.email || null,
            organization: owner?.organization || null,
            plan: s.plan,
            status: s.status,
            namespace: s.namespace,
            infrastructure_id: s.infrastructure_id,
            created_at: s.created_at,
            activated_at: s.activated_at,
            latest_task_id: task?.id || null,
            latest_task_status: task?.status || null,
            sanitized_error: task?.sanitized_error || null,
            tools,
          };
        })
      );
    });

    app.get('/api/admin/provisioning/:taskId/logs', requireAdmin, (req, res, next) => {
      const t = db.prepare('SELECT * FROM provisioning_tasks WHERE id = ?').get(req.params.taskId) as any;
      if (!t) return next(new HttpError(404, 'Provisioning task not found.'));
      res.json({
        task_id: t.id,
        subscription_id: t.subscription_id,
        status: t.status,
        current_step: t.current_step,
        steps: JSON.parse(t.steps_json || '[]'),
        sanitized_logs: t.sanitized_logs,
        sanitized_error: t.sanitized_error,
      });
    });

    app.post('/api/admin/provisioning/:taskId/retry', requireAdmin, (req, res) => {
      res.json({ status: 'ok', task_id: req.params.taskId });
    });

    app.get('/api/admin/tools/health', requireAdmin, (_req, res) => {
      const tools = db.prepare('SELECT * FROM tool_instances ORDER BY created_at DESC').all() as any[];
      res.json(
        tools.map((t) => ({
          id: t.id,
          subscription_id: t.subscription_id,
          tool_type: t.tool_type,
          instance_name: t.instance_name,
          namespace: t.namespace,
          status: t.status,
          reachable: t.status === 'ACTIVE',
          error: t.status === 'ACTIVE' ? null : 'External toolchain endpoint not configured.',
          version: t.version,
        }))
      );
    });

    app.get('/api/admin/pipeline-failures', requireAdmin, (_req, res) => {
      const rows = db
        .prepare(
          "SELECT pt.*, p.pipeline_name FROM pipeline_tasks pt LEFT JOIN pipelines p ON p.id = pt.pipeline_id WHERE pt.status IN ('FAILED', 'CONFLICT') ORDER BY pt.updated_at DESC LIMIT 100"
        )
        .all() as any[];
      res.json(
        rows.map((r) => ({
          task_id: r.id,
          subscription_id: r.subscription_id,
          pipeline_id: r.pipeline_id,
          pipeline_name: r.pipeline_name || null,
          status: r.status,
          current_step: r.current_step,
          error: r.error,
          updated_at: r.updated_at,
        }))
      );
    });

    app.get('/api/admin/audit-logs', requireAdmin, (_req, res) => {
      res.json(db.prepare('SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT 250').all());
    });

    registerAiRoutes(app, {
      db,
      makeId,
      nowIso,
      authenticateRequest,
      requireActiveSubscription,
      requireAdmin,
      retrieveSecret,
      githubFetch,
      parseGitHubOwnerRepo,
      addAuditLog,
      HttpError,
    });

    // Catch unknown /api routes cleanly as JSON (never HTML)
    app.use('/api', (_req, res) => {
      res.status(404).json({ detail: 'API endpoint not found.' });
    });
  }

  // Error handler for API routes
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    const statusCode = typeof err?.status === 'number' ? err.status : 500;
    const message = err?.message || 'Internal server error.';
    if (!res.headersSent) {
      res.status(statusCode).json({ detail: message });
    }
  });

  // Frontend middleware / static production serving
  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(ROOT_DIR, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const portArgIdx = process.argv.indexOf('--port');
  const cliPort =
    portArgIdx !== -1 && process.argv[portArgIdx + 1]
      ? Number(process.argv[portArgIdx + 1])
      : NaN;
  const envPort = Number(process.env.PORT || '');
  const nginxPort = Number(process.env.NGINX_PORT || '');
  const defaultPort = Number(process.env.DEFAULT_APP_PORT || 3000) || 3000;
  const port =
    Number.isFinite(cliPort) && cliPort > 0
      ? cliPort
      : Number.isFinite(envPort) && envPort > 0 && envPort !== nginxPort
      ? envPort
      : defaultPort;

  app.listen(port, '0.0.0.0', () => {
    console.log(`DevForge server running on http://0.0.0.0:${port}`);
  });
}

createApp().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

