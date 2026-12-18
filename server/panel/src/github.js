import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isAdminId as isAdmin } from './auth.js';
import { config } from './config.js';
import { allPrivate, getPrivate, savePrivateNow } from './userdata.js';

const API = 'https://api.github.com';
const REPO_RE = /^(?:https:\/\/github\.com\/|git@github\.com:)?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/;
const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_REPO_PAGES = 5;
const SCOPES = { login: 'read:user', repo: 'repo admin:repo_hook read:user' };

const pendingStates = new Map();
const tokens = new Map();

const access = (userId) => getPrivate(userId).github ?? null;

// The GitHub App sits in the document of the admin who created it
function findApp() {
  for (const [, data] of allPrivate()) if (data.githubApp) return data.githubApp;
  return null;
}

async function request(apiPath, { token, jwt, ...options } = {}) {
  const auth = jwt ? `Bearer ${jwt}` : token ? `token ${token}` : null;
  const res = await fetch(`${API}${apiPath}`, {
    ...options,
    headers: {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'ghostdock',
      ...(auth ? { authorization: auth } : {}),
      ...options.headers,
    },
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw Object.assign(new Error(body?.message || `GitHub returned ${res.status}`), {
      status: res.status === 401 ? 502 : res.status,
      unauthorized: res.status === 401,
    });
  }
  return body;
}

export function parseRepo(input) {
  const match = REPO_RE.exec(String(input || '').trim());
  if (!match) throw Object.assign(new Error('use a GitHub repo, like owner/name or its https URL'), { status: 400 });
  return `${match[1]}/${match[2]}`;
}

// Signed with the app's private key; proves we are the app, and only lasts minutes
function appJwt(app) {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iat: now - 60, exp: now + 540, iss: String(app.id) })}`;
  return `${body}.${crypto.sign('RSA-SHA256', Buffer.from(body), app.pem).toString('base64url')}`;
}

// Each token lives an hour and only reaches the repos chosen when installing the app
async function installationToken(app, installationId) {
  const cached = tokens.get(installationId);
  if (cached && cached.expires > Date.now() + 60000) return cached.token;
  const body = await request(`/app/installations/${installationId}/access_tokens`, { method: 'POST', jwt: appJwt(app) });
  tokens.set(installationId, { token: body.token, expires: new Date(body.expires_at).getTime() });
  return body.token;
}

async function installations(app) {
  return request('/app/installations?per_page=100', { jwt: appJwt(app) });
}

// GitHub can revoke a token at any time, so a dead one has to read as signed out, not as an empty repo list
async function forgetIfRevoked(userId, err) {
  if (!err.unauthorized) return;
  await savePrivateNow(userId, 'github', undefined);
}

const userToken = (userId) => access(userId)?.token ?? null;

export async function status(userId) {
  const token = userToken(userId);
  if (token) await request('/user', { token }).catch((err) => forgetIfRevoked(userId, err));
  const app = findApp();
  const signIn = { oauthConfigured: Boolean(config.githubClientId), oauthLogin: access(userId)?.login ?? null };
  if (!app || !isAdmin(userId)) return { ...signIn, configured: false, installations: [] };
  const list = await installations(app).catch(() => []);
  return {
    ...signIn,
    configured: true,
    slug: app.slug,
    installUrl: `https://github.com/apps/${app.slug}/installations/new`,
    installations: list.map((i) => ({ id: i.id, account: i.account?.login, selection: i.repository_selection })),
  };
}

// GitHub's manifest flow creates the app from one click, with no keys to copy by hand
export function manifestPage(nonce, userId) {
  const state = crypto.randomBytes(24).toString('hex');
  pendingStates.set(state, { expires: Date.now() + STATE_TTL_MS, userId });
  const manifest = {
    name: `GhostDock-${crypto.randomBytes(3).toString('hex')}`,
    url: config.origin,
    hook_attributes: { url: `${config.origin}/api/github/webhook`, active: true },
    redirect_url: `${config.origin}/api/github/manifest`,
    setup_url: `${config.origin}/api/github/installed`,
    setup_on_update: true,
    public: true,
    default_permissions: { contents: 'read', metadata: 'read' },
    default_events: ['push'],
  };
  const value = JSON.stringify(manifest).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  return `<!doctype html><meta charset="utf-8"><title>Connecting GitHub</title>
<form id="f" method="post" action="https://github.com/settings/apps/new?state=${state}"><input type="hidden" name="manifest" value="${value}"></form>
<script nonce="${nonce}">document.getElementById('f').submit()</script>`;
}

export async function finishManifest(code, state) {
  const pending = pendingStates.get(state);
  pendingStates.delete(state);
  if (!pending || pending.expires < Date.now()) throw Object.assign(new Error('that link has expired, try again'), { status: 400 });
  const app = await request(`/app-manifests/${encodeURIComponent(code)}/conversions`, { method: 'POST' });
  await savePrivateNow(pending.userId, 'githubApp', { id: app.id, slug: app.slug, pem: app.pem, webhookSecret: app.webhook_secret });
  return `https://github.com/apps/${app.slug}/installations/new`;
}

const oauthCallback = () => `${config.origin}/api/github/callback`;

export function authorizeUrl(purpose, state) {
  if (!config.githubClientId) throw Object.assign(new Error('GitHub sign-in is not set up on this server'), { status: 400 });
  const params = new URLSearchParams({ client_id: config.githubClientId, redirect_uri: oauthCallback(), scope: SCOPES[purpose], state });
  return `https://github.com/login/oauth/authorize?${params}`;
}

export async function exchangeCode(code) {
  const res = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ client_id: config.githubClientId, client_secret: config.githubClientSecret, code, redirect_uri: oauthCallback() }),
  });
  const body = await res.json().catch(() => ({}));
  if (!body.access_token) throw Object.assign(new Error(body.error_description || 'GitHub did not approve the sign-in'), { status: 400 });
  const scopes = String(body.scope ?? '').split(/[,\s]+/).filter(Boolean);
  return { token: body.access_token, scopes, profile: await request('/user', { token: body.access_token }) };
}

export async function saveRepoAccess(userId, token, login) {
  await savePrivateNow(userId, 'github', { token, login });
}

export async function disconnect(userId) {
  await savePrivateNow(userId, 'github', undefined);
  if (isAdmin(userId) && getPrivate(userId).githubApp) {
    tokens.clear();
    await savePrivateNow(userId, 'githubApp', undefined);
  }
}

export async function listRepos(userId) {
  const app = isAdmin(userId) ? findApp() : null;
  const oauth = access(userId);
  const repos = [];
  if (oauth) {
    for (let page = 1; page <= MAX_REPO_PAGES; page++) {
      const list = await request(`/user/repos?per_page=100&page=${page}&sort=pushed&affiliation=owner,collaborator,organization_member`, { token: oauth.token })
        .catch(async (err) => {
          await forgetIfRevoked(userId, err);
          throw err.unauthorized ? Object.assign(new Error('GitHub sign-in has expired, connect again'), { status: 409 }) : err;
        });
      repos.push(...list);
      if (list.length < 100) break;
    }
  }
  for (const installation of app ? await installations(app) : []) {
    const token = await installationToken(app, installation.id);
    for (let page = 1; page <= MAX_REPO_PAGES; page++) {
      const { repositories } = await request(`/installation/repositories?per_page=100&page=${page}`, { token });
      repos.push(...repositories);
      if (repositories.length < 100) break;
    }
  }
  const unique = [...new Map(repos.map((r) => [r.full_name, r])).values()];
  unique.sort((a, b) => new Date(b.pushed_at) - new Date(a.pushed_at));
  return unique.map((r) => ({
    fullName: r.full_name,
    private: r.private,
    defaultBranch: r.default_branch,
    pushedAt: r.pushed_at,
    language: r.language,
  }));
}

// The GitHub App belongs to the admin, so nobody else can borrow its access
async function appTokenForRepo(repo, userId) {
  const app = findApp();
  if (!app || !isAdmin(userId)) return null;
  const installation = await request(`/repos/${repo}/installation`, { jwt: appJwt(app) }).catch(() => null);
  return installation ? installationToken(app, installation.id) : null;
}

// Null when nothing connected reaches this repo, which is fine for a public one
async function tokenForRepo(repo, userId) {
  return (await appTokenForRepo(repo, userId)) ?? userToken(userId);
}

export async function repoInfo(repo, userId) {
  const token = await tokenForRepo(repo, userId);
  const r = await request(`/repos/${repo}`, { token });
  const branches = await request(`/repos/${repo}/branches?per_page=100`, { token });
  return { fullName: r.full_name, private: r.private, defaultBranch: r.default_branch, branches: branches.map((b) => b.name), connected: Boolean(token) };
}

export const appCovers = async (repo, userId) => Boolean(await appTokenForRepo(repo, userId));

async function findWebhook(repo, url, token) {
  const hooks = await request(`/repos/${repo}/hooks?per_page=100`, { token });
  return hooks.find((hook) => hook.config?.url === url) ?? null;
}

// GitHub allows one webhook per address, so one left from before gets the current secret instead of a duplicate
export async function createWebhook(repo, url, secret, userId) {
  const token = userToken(userId);
  if (!token) throw new Error('GitHub is not connected');
  const body = JSON.stringify({ active: true, events: ['push'], config: { url, secret, content_type: 'json', insecure_ssl: '0' } });
  const existing = await findWebhook(repo, url, token).catch(async (err) => {
    await forgetIfRevoked(userId, err);
    throw err;
  });
  if (existing) await request(`/repos/${repo}/hooks/${existing.id}`, { method: 'PATCH', token, body });
  else await request(`/repos/${repo}/hooks`, { method: 'POST', token, body: JSON.stringify({ name: 'web', ...JSON.parse(body) }) });
}

export async function deleteWebhook(repo, url, userId) {
  const token = userToken(userId);
  if (!token) return;
  const existing = await findWebhook(repo, url, token);
  if (existing) await request(`/repos/${repo}/hooks/${existing.id}`, { method: 'DELETE', token });
}

// The token reaches git through its environment, so it never appears in the process list or in .git/config
export async function clone(repo, branch, dest, log, userId) {
  const token = await tokenForRepo(repo, userId);
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  if (token) {
    const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
    env.GIT_CONFIG_COUNT = '1';
    env.GIT_CONFIG_KEY_0 = 'http.https://github.com/.extraheader';
    env.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${basic}`;
  }
  const args = ['clone', '--depth', '1', '--progress', ...(branch ? ['--branch', branch] : []), `https://github.com/${repo}.git`, dest];
  await new Promise((resolve, reject) => {
    const child = spawn('git', args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error('could not clone that repo. Check its name and branch, and that GhostDock has access to it on GitHub'));
    });
  });
  const git = (...more) => new Promise((resolve) => {
    const child = spawn('git', ['-C', dest, ...more], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.on('close', () => resolve(out.trim()));
  });
  const commit = { sha: await git('rev-parse', '--short', 'HEAD'), message: await git('log', '-1', '--format=%s'), branch: await git('rev-parse', '--abbrev-ref', 'HEAD') };
  await fs.rm(path.join(dest, '.git'), { recursive: true, force: true });
  return { ...commit, connected: await appCovers(repo, userId) };
}

export function verifySignature(secret, body, signature) {
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function verifyAppWebhook(body, signature) {
  const app = findApp();
  return Boolean(app?.webhookSecret) && verifySignature(app.webhookSecret, body, signature);
}
