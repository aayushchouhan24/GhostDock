import crypto from 'node:crypto';
import { config } from './config.js';
import { col, inBackground } from './db.js';
import { forgetPrivate } from './userdata.js';

const SESSION_COOKIE = '__Host-testhub_session';
const OAUTH_COOKIE = '__Host-testhub_oauth';
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const OAUTH_MS = 10 * 60 * 1000;
const AUDIT_LIMIT = 1000;
const MAX_KEYS_AT_ONCE = 20;
const MAX_API_KEYS = 10;
const LAST_USED_WRITE_MS = 60 * 1000;
const USER_SYNC_MS = 10 * 1000;
const KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const LIMITS = {
  login: { max: 20, windowMs: 60 * 1000 },
  activate: { max: 5, windowMs: 10 * 60 * 1000 },
};

const state = { users: {}, keys: [], sessions: {}, audit: [], apiKeys: [] };
const pendingOauth = new Map();
const attempts = new Map();
const revokeListeners = new Set();
const roleListeners = new Set();

// Lookups stay in memory, so they cost nothing per request; every change is written through.
// Fields here are the readable part of a user's document; userdata.js owns the encrypted part.
function userWrite({ id, role, isAdmin, ...fields }) {
  return col('users').updateOne({ _id: id }, { $set: fields }, { upsert: true });
}

const saveUser = (user) => inBackground(userWrite(user));
const saveKey = (key) => inBackground(col('keys').replaceOne({ _id: key.id }, key, { upsert: true }));

function saveSessions(userId) {
  const sessions = Object.entries(state.sessions)
    .filter(([, session]) => session.userId === userId)
    .map(([hash, { userId: _owner, ...session }]) => ({ hash, ...session }));
  inBackground(col('users').updateOne({ _id: userId }, { $set: { sessions } }));
}

function saveApiKeys(userId) {
  const apiKeys = state.apiKeys.filter((key) => key.userId === userId).map(({ userId: _owner, ...key }) => key);
  inBackground(col('users').updateOne({ _id: userId }, { $set: { apiKeys } }));
}

function hydrate({ _id, sessions, apiKeys, private: _sealed, ...doc }) {
  const admin = doc.isAdmin === true;
  return { ...doc, id: _id, role: admin ? 'admin' : 'user', status: admin ? 'active' : doc.status };
}

// Picks up changes made directly in the database, such as setting isAdmin
async function syncUsers() {
  const docs = await col('users').find({}, { projection: { private: 0, sessions: 0, apiKeys: 0 } }).toArray();
  const seen = new Set();
  for (const doc of docs) {
    const next = hydrate(doc);
    const current = state.users[next.id];
    seen.add(next.id);
    state.users[next.id] = { ...current, ...next };
    if (!current) continue;
    if (next.status === 'disabled' && current.status !== 'disabled') revoke(next.id);
    else if (next.role !== current.role) for (const listener of roleListeners) listener(next.id);
  }
  for (const id of Object.keys(state.users)) {
    if (seen.has(id)) continue;
    delete state.users[id];
    revoke(id);
    state.apiKeys = state.apiKeys.filter((key) => key.userId !== id);
    forgetPrivate(id);
  }
}

export async function loadAuth() {
  for (const doc of await col('users').find({}, { projection: { private: 0 } }).toArray()) {
    state.users[doc._id] = hydrate(doc);
    for (const { hash, ...session } of doc.sessions ?? []) {
      if (session.expires > Date.now()) state.sessions[hash] = { ...session, userId: doc._id };
    }
    for (const key of doc.apiKeys ?? []) state.apiKeys.push({ ...key, userId: doc._id });
  }
  state.keys = (await col('keys').find().sort({ createdAt: -1 }).toArray()).map(({ _id, ...key }) => ({ ...key, id: _id }));
  state.audit = await col('audit').find({}, { projection: { _id: 0, date: 0 } }).sort({ at: -1 }).limit(AUDIT_LIMIT).toArray();
  setInterval(() => syncUsers().catch((err) => console.error('user sync failed:', err.message)), USER_SYNC_MS);
}

const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

function safeEqual(a, b) {
  return crypto.timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));
}

export function clientIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
  return forwarded || req.socket.remoteAddress || 'unknown';
}

function cookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const index = part.indexOf('=');
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return null;
}

export function audit(event, actor, detail, req) {
  const entry = { at: Date.now(), event, actor: actor ?? null, detail: detail ?? null, ip: req ? clientIp(req) : null };
  state.audit.unshift(entry);
  if (state.audit.length > AUDIT_LIMIT) state.audit.length = AUDIT_LIMIT;
  inBackground(col('audit').insertOne({ ...entry, date: new Date(entry.at) }));
}

export function rateLimited(kind, key) {
  const { max, windowMs } = LIMITS[kind];
  const id = `${kind}:${key}`;
  const now = Date.now();
  const recent = (attempts.get(id) ?? []).filter((at) => now - at < windowMs);
  recent.push(now);
  attempts.set(id, recent);
  return recent.length > max;
}

function publicUser(user) {
  const { id, login, name, email, avatar, role, status } = user;
  return { id, login, name, email: email ?? '', avatar, role, status };
}

export const isAdminId = (id) => state.users[id]?.role === 'admin';

function userForApiKey(value) {
  const hash = sha256(value);
  const key = state.apiKeys.find((k) => safeEqual(k.hash, hash));
  if (!key || (key.expires && key.expires < Date.now())) return null;
  const user = state.users[key.userId];
  if (!user || user.status !== 'active') return null;
  if (Date.now() - (key.lastUsed ?? 0) > LAST_USED_WRITE_MS) {
    key.lastUsed = Date.now();
    saveApiKeys(key.userId);
  }
  return user;
}

// Only requests from our own pages may use the cookie to change anything
export function sameOrigin(req) {
  const fetchSite = req.headers['sec-fetch-site'];
  if (fetchSite && fetchSite !== 'same-origin') return false;
  return req.headers.origin === config.origin;
}

export function identify(req) {
  const bearer = /^Bearer (.+)$/.exec(req.headers.authorization || '');
  if (bearer) return { user: userForApiKey(bearer[1]), viaCookie: false };
  const raw = cookie(req, SESSION_COOKIE);
  if (!raw) return { user: null, viaCookie: false };
  const key = sha256(raw);
  const session = state.sessions[key];
  if (!session) return { user: null, viaCookie: true };
  const user = state.users[session.userId];
  if (session.expires < Date.now() || !user || user.status === 'disabled') {
    delete state.sessions[key];
    saveSessions(session.userId);
    return { user: null, viaCookie: true };
  }
  return { user, viaCookie: true };
}

function sessionCookie(value, maxAge) {
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}

function createSession(user, req) {
  const value = crypto.randomBytes(32).toString('base64url');
  const hash = sha256(value);
  state.sessions[hash] = {
    userId: user.id,
    created: Date.now(),
    expires: Date.now() + SESSION_MS,
    ip: clientIp(req),
    agent: String(req.headers['user-agent'] || '').slice(0, 200),
  };
  saveSessions(user.id);
  return sessionCookie(value, SESSION_MS / 1000);
}

export function endSession(req) {
  const raw = cookie(req, SESSION_COOKIE);
  const session = raw ? state.sessions[sha256(raw)] : null;
  if (session) {
    delete state.sessions[sha256(raw)];
    saveSessions(session.userId);
  }
  return sessionCookie('', 0);
}

function endSessionsFor(userId) {
  for (const [key, session] of Object.entries(state.sessions)) {
    if (session.userId === userId) delete state.sessions[key];
  }
  saveSessions(userId);
}

export function onRevoke(listener) {
  revokeListeners.add(listener);
}

export function onRoleChange(listener) {
  roleListeners.add(listener);
}

function revoke(id) {
  endSessionsFor(id);
  for (const listener of revokeListeners) listener(id);
}

// The state lives in a cookie as well, so a sign-in can only finish in the browser that started it
export function startOauth(purpose, userId) {
  const value = crypto.randomBytes(32).toString('hex');
  pendingOauth.set(value, { purpose, userId, expires: Date.now() + OAUTH_MS });
  return {
    state: value,
    setCookie: `${OAUTH_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${OAUTH_MS / 1000}`,
  };
}

export function takeOauth(req, stateValue) {
  const pending = pendingOauth.get(stateValue);
  pendingOauth.delete(stateValue);
  const bound = cookie(req, OAUTH_COOKIE);
  if (!pending || pending.expires < Date.now() || !bound || !safeEqual(bound, stateValue)) {
    throw Object.assign(new Error('that sign-in link has expired, try again'), { status: 400 });
  }
  return pending;
}

export const clearOauthCookie = () => `${OAUTH_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;

export async function signIn(profile, req) {
  const id = String(profile.id);
  const doc = await col('users').findOne({ _id: id });
  const existing = doc ? hydrate(doc) : undefined;
  if (existing?.status === 'disabled') throw Object.assign(new Error('this account is disabled'), { status: 403 });
  const user = {
    createdAt: Date.now(),
    status: 'pending',
    role: 'user',
    ...existing,
    id,
    login: profile.login,
    name: existing?.name || profile.name || profile.login,
    avatar: profile.avatar_url,
    lastLogin: Date.now(),
  };
  state.users[id] = user;
  await userWrite(user);
  audit('sign-in', user.login, null, req);
  return { user: publicUser(user), setCookie: createSession(user, req) };
}

function newKey() {
  const bytes = crypto.randomBytes(24);
  const chars = [...bytes].map((byte) => KEY_ALPHABET[byte % KEY_ALPHABET.length]).join('');
  return `TH-${chars.match(/.{6}/g).join('-')}`;
}

const normalizeKey = (value) => String(value || '').trim().toUpperCase().replace(/\s+/g, '');

// Every failure reads the same, so the answer reveals nothing about which keys exist
export async function activate(user, value, req) {
  const denied = () => Object.assign(new Error('That key is not valid. Check it, or ask for a new one.'), { status: 400 });
  if (rateLimited('activate', user.id) || rateLimited('activate', clientIp(req))) {
    audit('activation-throttled', user.login, null, req);
    throw Object.assign(new Error('Too many attempts. Try again in a few minutes.'), { status: 429 });
  }
  const hash = sha256(normalizeKey(value));
  const key = state.keys.find((k) => safeEqual(k.hash, hash));
  if (!key || key.usedBy || key.revoked || (key.expires && key.expires < Date.now())) {
    audit('activation-failed', user.login, key?.id ?? null, req);
    throw denied();
  }
  // The database decides who wins, so one key can't activate two accounts, even across a crash
  const use = { usedBy: user.id, usedByLogin: user.login, usedAt: Date.now() };
  const claimed = await col('keys').updateOne({ _id: key.id, usedBy: { $exists: false }, revoked: { $ne: true } }, { $set: use });
  if (!claimed.modifiedCount) {
    audit('activation-failed', user.login, key.id, req);
    throw denied();
  }
  Object.assign(key, use);
  Object.assign(state.users[user.id], { status: 'active', activatedAt: Date.now(), keyId: key.id });
  saveUser(state.users[user.id]);
  // A new session id on activation, so one captured before it gains nothing
  endSessionsFor(user.id);
  audit('activated', user.login, key.id, req);
  return { user: publicUser(state.users[user.id]), setCookie: createSession(state.users[user.id], req) };
}

export async function createKeys(admin, { label, days, count }, req) {
  const total = Math.min(Math.max(Number(count) || 1, 1), MAX_KEYS_AT_ONCE);
  const expires = Number(days) > 0 ? Date.now() + Number(days) * 24 * 60 * 60 * 1000 : null;
  const created = [];
  for (let i = 0; i < total; i++) {
    const value = newKey();
    const id = crypto.randomBytes(6).toString('hex');
    const record = { id, hash: sha256(normalizeKey(value)), hint: value.slice(-4), label: String(label || '').slice(0, 80), createdAt: Date.now(), expires, createdBy: admin.login };
    await col('keys').replaceOne({ _id: id }, record, { upsert: true });
    state.keys.unshift(record);
    created.push({ id, key: value });
  }
  audit('keys-created', admin.login, `${total} key(s)`, req);
  return created;
}

export function revokeKey(admin, id, req) {
  const key = state.keys.find((k) => k.id === id);
  if (!key) throw Object.assign(new Error('key not found'), { status: 404 });
  if (key.usedBy) throw Object.assign(new Error('that key has already been used'), { status: 409 });
  key.revoked = true;
  saveKey(key);
  audit('key-revoked', admin.login, id, req);
}

export function setUserStatus(admin, id, status, req) {
  const user = state.users[id];
  if (!user) throw Object.assign(new Error('user not found'), { status: 404 });
  if (isAdminId(id)) throw Object.assign(new Error('the admin account can\'t be changed'), { status: 400 });
  if (!['active', 'disabled'].includes(status)) throw Object.assign(new Error('unknown status'), { status: 400 });
  user.status = status;
  if (status === 'active') user.activatedAt ??= Date.now();
  saveUser(user);
  if (status === 'disabled') revoke(id);
  audit(`user-${status}`, admin.login, user.login, req);
  return publicUser(user);
}

export function updateProfile(user, { name, email }, req) {
  const cleanName = String(name ?? '').trim().slice(0, 60);
  const cleanEmail = String(email ?? '').trim().slice(0, 120);
  if (!cleanName) throw Object.assign(new Error('a display name is required'), { status: 400 });
  if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw Object.assign(new Error('that email address doesn\'t look right'), { status: 400 });
  }
  Object.assign(state.users[user.id], { name: cleanName, email: cleanEmail });
  saveUser(state.users[user.id]);
  audit('profile-updated', user.login, null, req);
  return publicUser(state.users[user.id]);
}

export function profile(user, req) {
  const raw = cookie(req, SESSION_COOKIE);
  const currentHash = raw ? sha256(raw) : null;
  return {
    name: user.name,
    email: user.email ?? '',
    joined: user.createdAt,
    devices: Object.entries(state.sessions)
      .filter(([, s]) => s.userId === user.id && s.expires > Date.now())
      .map(([hash, s]) => ({ id: hash.slice(0, 12), current: hash === currentHash, ip: s.ip, agent: s.agent, created: s.created }))
      .sort((a, b) => Number(b.current) - Number(a.current) || b.created - a.created),
    keys: state.apiKeys
      .filter((k) => k.userId === user.id)
      .map(({ hash, userId, ...key }) => ({ ...key, lastUsed: key.lastUsed ?? null })),
  };
}

export function endOtherSessions(user, req) {
  const raw = cookie(req, SESSION_COOKIE);
  const keep = raw ? sha256(raw) : null;
  for (const [hash, session] of Object.entries(state.sessions)) {
    if (session.userId === user.id && hash !== keep) {
      delete state.sessions[hash];
    }
  }
  saveSessions(user.id);
  audit('sessions-ended', user.login, null, req);
}

export function createApiKey(user, { name, days }, req) {
  const label = String(name ?? '').trim().slice(0, 60);
  if (!label) throw Object.assign(new Error('give the key a name'), { status: 400 });
  if (state.apiKeys.filter((k) => k.userId === user.id).length >= MAX_API_KEYS) {
    throw Object.assign(new Error(`You can have ${MAX_API_KEYS} API keys. Revoke one first.`), { status: 400 });
  }
  const value = `thk_${crypto.randomBytes(32).toString('base64url')}`;
  const record = {
    id: crypto.randomBytes(6).toString('hex'),
    userId: user.id,
    hash: sha256(value),
    hint: value.slice(-4),
    name: label,
    createdAt: Date.now(),
    expires: Number(days) > 0 ? Date.now() + Number(days) * 24 * 60 * 60 * 1000 : null,
  };
  state.apiKeys.push(record);
  saveApiKeys(user.id);
  audit('api-key-created', user.login, label, req);
  return value;
}

export function revokeApiKey(user, id, req) {
  const index = state.apiKeys.findIndex((k) => k.id === id && k.userId === user.id);
  if (index < 0) throw Object.assign(new Error('key not found'), { status: 404 });
  const [key] = state.apiKeys.splice(index, 1);
  saveApiKeys(user.id);
  audit('api-key-revoked', user.login, key.name, req);
}

export function overview() {
  const openSessions = {};
  for (const session of Object.values(state.sessions)) {
    if (session.expires > Date.now()) openSessions[session.userId] = (openSessions[session.userId] ?? 0) + 1;
  }
  return {
    users: Object.values(state.users)
      .map((u) => ({ ...publicUser(u), createdAt: u.createdAt, activatedAt: u.activatedAt, lastLogin: u.lastLogin, sessions: openSessions[u.id] ?? 0 }))
      .sort((a, b) => (b.lastLogin ?? 0) - (a.lastLogin ?? 0)),
    keys: state.keys.map(({ hash, ...key }) => key),
    audit: state.audit.slice(0, 200),
  };
}

export const me = (user) => (user ? publicUser(user) : null);
