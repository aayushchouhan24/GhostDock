import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import busboy from 'busboy';
import httpProxy from 'http-proxy';
import { WebSocket, WebSocketServer } from 'ws';
import * as apps from './apps.js';
import { audioStream } from './audio.js';
import * as auth from './auth.js';
import * as browsers from './browsers.js';
import { config } from './config.js';
import { connectDb } from './db.js';
import * as github from './github.js';
import { loadPrivate } from './userdata.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};
// A long round trip keeps several hundred KB in flight normally, so frames are only dropped well past that
const MAX_BUFFERED = 2 * 1024 * 1024;
const KEYFRAME_RETRY_MS = 1000;
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' https: data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self' https://github.com",
  "frame-ancestors 'none'",
].join('; ');

const proxy = httpProxy.createProxyServer({ xfwd: true, ws: true });
proxy.on('error', (err, req, res) => {
  if (res?.writeHead && !res.headersSent) {
    res.writeHead(502, { 'content-type': 'text/plain' });
    res.end('App is not responding. Check its logs in the panel.\n');
  } else {
    res?.destroy?.();
  }
});

function securityHeaders(res) {
  res.setHeader('strict-transport-security', 'max-age=63072000; includeSubDomains');
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('cross-origin-opener-policy', 'same-origin');
  res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('content-security-policy', CSP);
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

// Inline scripts are off everywhere; the few pages that need one carry a one-time nonce
function html(res, render) {
  const nonce = randomBytes(16).toString('base64');
  res.setHeader('content-security-policy', CSP.replace("script-src 'self'", `script-src 'nonce-${nonce}'`));
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(render(nonce));
}

// A cross-site redirect would drop the SameSite=Strict cookie, so these hop through a same-site page
function hop(res, target) {
  html(res, (nonce) => `<!doctype html><meta charset="utf-8"><script nonce="${nonce}">location.replace(${JSON.stringify(target)})</script>`);
}

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('body too large'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  const body = await readBody(req, 2 * 1024 * 1024);
  if (!body.length) return {};
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    throw Object.assign(new Error('invalid JSON'), { status: 400 });
  }
}

async function serveStatic(res, pathname) {
  const file = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
  const full = path.resolve(PUBLIC_DIR, file);
  if (!full.startsWith(PUBLIC_DIR + path.sep)) return json(res, 404, { error: 'not found' });
  try {
    const body = await fs.readFile(full);
    res.writeHead(200, {
      'content-type': MIME[path.extname(full)] || 'application/octet-stream',
      // Vite hashes everything under assets/, so those files can never go stale
      'cache-control': file.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    res.end(body);
  } catch {
    json(res, 404, { error: 'not found' });
  }
}

function receiveDeploy(req) {
  return new Promise((resolve, reject) => {
    const fields = {};
    let zipPath = null;
    let tooLarge = false;
    let writing = Promise.resolve();
    const form = busboy({
      headers: req.headers,
      limits: { fileSize: config.maxUploadBytes, files: 1, fieldSize: 256 * 1024 },
    });
    form.on('field', (name, value) => {
      fields[name] = value;
    });
    form.on('file', (_field, stream) => {
      zipPath = path.join(config.uploadsDir, `${randomUUID()}.zip`);
      const out = createWriteStream(zipPath);
      stream.on('limit', () => {
        tooLarge = true;
      });
      writing = new Promise((res, rej) => {
        out.on('finish', res);
        out.on('error', rej);
      });
      stream.pipe(out);
    });
    form.on('error', reject);
    form.on('close', async () => {
      try {
        await writing;
        if (tooLarge) throw Object.assign(new Error('zip is larger than 500 MB'), { status: 413 });
        if (!zipPath) throw Object.assign(new Error('zip file is required'), { status: 400 });
        resolve({ ...fields, zipPath, env: apps.parseEnv(fields.env) });
      } catch (err) {
        if (zipPath) await fs.rm(zipPath, { force: true }).catch(() => {});
        reject(err);
      }
    });
    req.pipe(form);
  });
}

function receiveChooserFiles(req) {
  return new Promise((resolve, reject) => {
    const dir = path.join(config.uploadsDir, randomUUID());
    const files = [];
    const writes = [];
    fs.mkdir(dir, { recursive: true }).then(() => {
      const form = busboy({ headers: req.headers, limits: { fileSize: config.maxUploadBytes, files: 20 } });
      form.on('file', (_field, stream, info) => {
        const target = path.join(dir, path.basename(info.filename || 'upload'));
        files.push(target);
        const out = createWriteStream(target);
        writes.push(new Promise((res, rej) => {
          out.on('finish', res);
          out.on('error', rej);
        }));
        stream.pipe(out);
      });
      form.on('error', reject);
      form.on('close', () => Promise.all(writes).then(() => resolve({ dir, files }), reject));
      req.pipe(form);
    }, reject);
  });
}

const browserPost = {
  navigate: (rb, b) => rb.navigate(b.url),
  back: (rb) => rb.back(),
  forward: (rb) => rb.forward(),
  reload: (rb) => rb.reload(),
  stop: (rb) => rb.stop(),
  click: (rb, b) => rb.click(b.x, b.y, b.button),
  type: (rb, b) => rb.insertText(String(b.text ?? '')),
  key: (rb, b) => rb.pressKey(String(b.key)),
  scroll: (rb, b) => rb.wheel({ x: b.x ?? 400, y: b.y ?? 300, deltaX: b.deltaX, deltaY: b.deltaY }),
  viewport: (rb, b) => rb.setViewport(b.width, b.height),
  zoom: async (rb, b) => ({ zoom: await rb.setZoom(b.direction) }),
  find: (rb, b) => rb.find(b.text, b.backwards),
  pdf: async (rb) => ({ id: await rb.saveAsPdf() }),
  capture: async (rb) => ({ id: await rb.saveScreenshot() }),
  'clear-data': (rb, b) => rb.clearData(b),
  eval: async (rb, b) => ({ result: await rb.evaluate(String(b.expression)) }),
};

async function finishGithub(req, res, url) {
  const purposeFailed = (target) => hop(res, target);
  res.setHeader('set-cookie', auth.clearOauthCookie());
  let pending;
  try {
    pending = auth.takeOauth(req, url.searchParams.get('state'));
    const { token, scopes, profile } = await github.exchangeCode(url.searchParams.get('code'));
    if (pending.purpose === 'login') {
      const { setCookie } = await auth.signIn(profile, req);
      // GitHub keeps only ten tokens per account and set of scopes, and a sign-in after repo access carries those scopes.
      // Keeping the newest one means the token in use is never the one GitHub retires
      if (scopes.includes('repo') && scopes.includes('admin:repo_hook')) await github.saveRepoAccess(String(profile.id), token, profile.login);
      res.setHeader('set-cookie', [auth.clearOauthCookie(), setCookie]);
      return hop(res, '/');
    }
    // Repo access must come from the same GitHub account as the signed-in user
    if (String(profile.id) !== String(pending.userId)) throw new Error('that is a different GitHub account');
    await github.saveRepoAccess(pending.userId, token, profile.login);
    return hop(res, '/#apps');
  } catch (err) {
    console.error('github sign-in', err.message);
    auth.audit('sign-in-failed', null, err.message.slice(0, 120), req);
    return purposeFailed(pending?.purpose === 'repo' ? '/?github=failed#apps' : '/?signin=failed');
  }
}

async function handleAuth(req, res, url, parts) {
  const { method } = req;
  const action = parts[1];
  const { user, viaCookie } = auth.identify(req);
  if (action === 'me' && method === 'GET') return json(res, 200, { user: auth.me(user), host: config.host });
  if (action === 'login' && method === 'GET') {
    if (auth.rateLimited('login', auth.clientIp(req))) return json(res, 429, { error: 'Too many attempts. Try again in a minute.' });
    const { state, setCookie } = auth.startOauth('login');
    res.writeHead(302, { location: github.authorizeUrl('login', state), 'set-cookie': setCookie });
    return res.end();
  }
  if (method !== 'POST') return json(res, 404, { error: 'not found' });
  if (viaCookie && !auth.sameOrigin(req)) return json(res, 403, { error: 'forbidden' });
  if (action === 'logout') {
    res.setHeader('set-cookie', auth.endSession(req));
    return json(res, 200, { ok: true });
  }
  if (action === 'activate') {
    if (!user) return json(res, 401, { error: 'unauthorized' });
    if (user.status === 'active') return json(res, 200, { user: auth.me(user) });
    const body = await readJson(req);
    const activated = await auth.activate(user, body.key, req);
    res.setHeader('set-cookie', activated.setCookie);
    return json(res, 200, { user: activated.user });
  }
  return json(res, 404, { error: 'not found' });
}

async function handleAdmin(req, res, url, parts, user) {
  const { method } = req;
  const [, section, id] = parts;
  if (section === 'overview' && method === 'GET') return json(res, 200, auth.overview());
  if (section === 'keys' && !id && method === 'POST') return json(res, 200, { keys: await auth.createKeys(user, await readJson(req), req) });
  if (section === 'keys' && id && method === 'DELETE') {
    auth.revokeKey(user, id, req);
    return json(res, 200, { ok: true });
  }
  if (section === 'users' && id && method === 'PATCH') {
    const updated = auth.setUserStatus(user, id, (await readJson(req)).status, req);
    return json(res, 200, updated);
  }
  return json(res, 404, { error: 'not found' });
}

async function handleApi(req, res, url) {
  const { pathname } = url;
  const { method } = req;
  const parts = pathname.split('/').filter(Boolean).slice(1);

  if (parts[0] === 'auth') return handleAuth(req, res, url, parts);

  // GitHub signs these calls, so they carry no session
  if (parts[0] === 'hooks' && parts[1] === 'github' && parts[2] && method === 'POST') {
    const body = await readBody(req, 26 * 1024 * 1024);
    if (req.headers['x-github-event'] === 'ping') return json(res, 200, { ok: true });
    return json(res, 202, await apps.onGithubPush(parts[2], body, req.headers['x-hub-signature-256']));
  }
  if (pathname === '/api/github/manifest' && method === 'GET') {
    try {
      res.writeHead(302, { location: await github.finishManifest(url.searchParams.get('code'), url.searchParams.get('state')) });
      return res.end();
    } catch (err) {
      console.error('github app setup', err.message);
      return hop(res, '/?github=failed#apps');
    }
  }
  if (pathname === '/api/github/installed' && method === 'GET') return hop(res, '/#apps');
  if (pathname === '/api/github/callback' && method === 'GET') return finishGithub(req, res, url);
  if (pathname === '/api/github/webhook' && method === 'POST') {
    const body = await readBody(req, 26 * 1024 * 1024);
    if (!(await github.verifyAppWebhook(body, req.headers['x-hub-signature-256']))) return json(res, 401, { error: 'bad signature' });
    if (req.headers['x-github-event'] !== 'push') return json(res, 200, { ok: true });
    const event = JSON.parse(body.toString('utf8'));
    const branch = String(event.ref ?? '').replace('refs/heads/', '');
    return json(res, 202, await apps.onRepoPush(event.repository?.full_name, branch));
  }

  const { user, viaCookie } = auth.identify(req);
  if (!user) return json(res, 401, { error: 'unauthorized' });
  if (user.status !== 'active') return json(res, 403, { error: 'this account is not activated' });
  if (viaCookie && !['GET', 'HEAD'].includes(method) && !auth.sameOrigin(req)) return json(res, 403, { error: 'forbidden' });

  if (parts[0] === 'profile') {
    const [, section, id, sub] = parts;
    if (!section && method === 'GET') return json(res, 200, auth.profile(user, req));
    if (!section && method === 'PATCH') return json(res, 200, auth.updateProfile(user, await readJson(req), req));
    // Keys and sessions are only managed from a signed-in page, so a leaked key can't make more keys
    if (!viaCookie) return json(res, 403, { error: 'this needs a signed-in session' });
    if (section === 'keys' && !id && method === 'POST') return json(res, 200, { key: auth.createApiKey(user, await readJson(req), req) });
    if (section === 'keys' && id && method === 'DELETE') {
      auth.revokeApiKey(user, id, req);
      return json(res, 200, { ok: true });
    }
    if (section === 'sessions' && id === 'end-others' && !sub && method === 'POST') {
      auth.endOtherSessions(user, req);
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { error: 'not found' });
  }

  if (parts[0] === 'admin') {
    if (user.role !== 'admin') return json(res, 403, { error: 'forbidden' });
    // Accounts and activation keys stay with a person at a browser
    if (!viaCookie) return json(res, 403, { error: 'this needs a signed-in session' });
    return handleAdmin(req, res, url, parts, user);
  }

  const rb = browsers.forUser(user);

  if (parts[0] === 'browser') {
    const [, action, id, sub] = parts;
    if (!action && method === 'GET') return json(res, 200, await rb.state());
    if (action === 'screenshot' && method === 'GET') {
      const type = url.searchParams.get('type') === 'jpeg' ? 'jpeg' : 'png';
      const image = await rb.screenshot(type);
      res.writeHead(200, { 'content-type': `image/${type}` });
      return res.end(image);
    }
    if (action === 'content' && method === 'GET') {
      const format = url.searchParams.get('format') === 'text' ? 'text' : 'html';
      res.writeHead(200, { 'content-type': `text/${format === 'text' ? 'plain' : 'html'}; charset=utf-8` });
      return res.end(await rb.content(format));
    }
    if (action === 'tabs') {
      if (!id && method === 'GET') return json(res, 200, (await rb.state()).tabs);
      if (!id && method === 'POST') return json(res, 200, { id: await rb.newTab(await readJson(req)) });
      if (id && sub === 'select' && method === 'POST') {
        await rb.selectTab(id);
        return json(res, 200, { ok: true });
      }
      if (id && sub === 'background' && method === 'POST') {
        await rb.sendToBackground(id);
        return json(res, 200, { ok: true });
      }
      if (id && method === 'DELETE') {
        await rb.closeTab(id);
        return json(res, 200, { ok: true });
      }
    }
    if (action === 'suggest' && method === 'GET') {
      return json(res, 200, rb.store.suggest(url.searchParams.get('q') || ''));
    }
    if (action === 'history') {
      if (method === 'GET') return json(res, 200, rb.store.data.history.slice(0, 500));
      if (method === 'DELETE') {
        const at = Number(url.searchParams.get('at'));
        const target = url.searchParams.get('url');
        rb.store.data.history = target ? rb.store.data.history.filter((h) => h.url !== target || (at && h.at !== at)) : [];
        rb.store.save();
        rb.pushState();
        return json(res, 200, { ok: true, remaining: rb.store.data.history.length });
      }
    }
    if (action === 'bookmarks') {
      if (method === 'GET') return json(res, 200, rb.store.data.bookmarks);
      if (method === 'POST') {
        const body = await readJson(req);
        return json(res, 200, { bookmarked: rb.toggleBookmark(body.url, body.title) });
      }
    }
    if (action === 'settings') {
      if (method === 'GET') return json(res, 200, rb.store.data.settings);
      if (method === 'PATCH') return json(res, 200, await rb.updateSettings(await readJson(req)));
    }
    if (action === 'downloads') {
      if (!id && method === 'GET') return json(res, 200, rb.store.data.downloads);
      if (id && method === 'DELETE') {
        await rb.deleteDownload(id);
        return json(res, 200, { ok: true });
      }
      if (id && sub === 'file' && method === 'GET') {
        const { record, file } = rb.downloadPath(id);
        await fs.access(file).catch(() => {
          throw Object.assign(new Error('file is gone'), { status: 404 });
        });
        res.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(record.name)}`,
        });
        return createReadStream(file).pipe(res);
      }
    }
    if (action === 'filechooser' && id && method === 'POST') {
      const { dir, files } = await receiveChooserFiles(req);
      try {
        await rb.fulfilFileChooser(id, files);
      } finally {
        setTimeout(() => fs.rm(dir, { recursive: true, force: true }).catch(() => {}), 120000);
      }
      return json(res, 200, { ok: true });
    }
    if (action === 'live') {
      if (method === 'GET') return json(res, 200, rb.snapshot().live);
      if (method === 'POST') return json(res, 200, await rb.startLive(await readJson(req)));
      if (method === 'DELETE' && id === 'key') return json(res, 200, rb.forgetStreamKey() ?? { ok: true });
      if (method === 'DELETE') return json(res, 200, rb.stopLive());
    }
    if (method === 'POST' && browserPost[action]) {
      const result = await browserPost[action](rb, await readJson(req));
      return json(res, 200, result ?? { ok: true });
    }
  }

  if (parts[0] === 'github') {
    const [, action] = parts;
    if (!action && method === 'GET') return json(res, 200, await github.status(user.id));
    if (!action && method === 'DELETE') {
      await github.disconnect(user.id);
      return json(res, 200, { ok: true });
    }
    if (action === 'login' && method === 'GET') {
      const { state, setCookie } = auth.startOauth('repo', user.id);
      res.writeHead(302, { location: github.authorizeUrl('repo', state), 'set-cookie': setCookie });
      return res.end();
    }
    if (action === 'connect' && method === 'GET') {
      if (user.role !== 'admin') return json(res, 403, { error: 'forbidden' });
      return html(res, (nonce) => github.manifestPage(nonce, user.id));
    }
    if (action === 'repos' && method === 'GET') return json(res, 200, await github.listRepos(user.id));
    if (action === 'repo' && method === 'GET') {
      return json(res, 200, await github.repoInfo(github.parseRepo(url.searchParams.get('name')), user.id));
    }
  }

  if (parts[0] === 'apps') {
    const [, name, action] = parts;
    if (name === 'github' && !action && method === 'POST') {
      const body = await readJson(req);
      const repo = { repo: github.parseRepo(body.repo), branch: String(body.branch || ''), rootDir: String(body.rootDir || '') };
      return json(res, 202, await apps.deploy({ ...body, owner: user.id, repo, env: apps.parseEnv(body.env) }));
    }
    if (!name && method === 'GET') return json(res, 200, await apps.listApps(user));
    if (!name && method === 'POST') {
      const upload = await receiveDeploy(req);
      try {
        return json(res, 202, await apps.deploy({ ...upload, owner: user.id }));
      } catch (err) {
        await fs.rm(upload.zipPath, { force: true }).catch(() => {});
        throw err;
      }
    }
    if (name) await apps.assertOwner(name, user);
    if (name && !action && method === 'GET') return json(res, 200, await apps.getApp(name));
    if (name && !action && method === 'DELETE') {
      await apps.deleteApp(name);
      return json(res, 200, { ok: true });
    }
    if (name && ['start', 'stop', 'restart'].includes(action) && method === 'POST') {
      return json(res, 200, await apps.appAction(name, action));
    }
    if (name && !action && method === 'PATCH') {
      return json(res, 200, await apps.updateApp(name, await readJson(req)));
    }
    if (name && action === 'rebuild' && method === 'POST') return json(res, 202, await apps.rebuild(name));
    if (name && action === 'pull' && method === 'POST') return json(res, 202, await apps.pullLatest(name));
    if (name && action === 'autodeploy' && method === 'POST') return json(res, 200, await apps.enableAutoDeploy(name));
    if (name && action === 'autodeploy' && method === 'DELETE') {
      await apps.disableAutoDeploy(name);
      return json(res, 200, { ok: true });
    }
    if (name && action === 'env' && method === 'GET') {
      const env = await apps.getEnv(name);
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end(env);
    }
    if (name && action === 'files' && method === 'GET') {
      const file = url.searchParams.get('path');
      if (!file) return json(res, 200, await apps.listFiles(name));
      const content = await apps.readFile(name, file);
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end(content);
    }
    if (name && action === 'files' && method === 'PUT') {
      const body = await readJson(req);
      await apps.writeFile(name, body.path, String(body.content ?? ''));
      return json(res, 200, { ok: true });
    }
    if (name && action === 'logs' && method === 'GET') {
      const text = await apps.logs(name, url.searchParams.get('kind'), url.searchParams.get('lines'));
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end(text);
    }
  }

  return json(res, 404, { error: 'not found' });
}

function appFromHost(hostHeader) {
  const host = String(hostHeader || '').split(':')[0].toLowerCase();
  if (!host.endsWith(`.${config.host}`)) return null;
  return host.slice(0, -(config.host.length + 1));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `https://${config.host}`);
  try {
    if (url.pathname === '/internal/tls-ask') {
      if (req.headers['x-forwarded-for']) return json(res, 404, { error: 'not found' });
      const name = appFromHost(url.searchParams.get('domain'));
      const allowed = name && (await apps.portForApp(name));
      res.writeHead(allowed ? 200 : 404);
      return res.end();
    }
    const appName = appFromHost(req.headers.host);
    if (appName) {
      const port = await apps.portForApp(appName);
      if (!port) return json(res, 404, { error: 'no such app' });
      return proxy.web(req, res, { target: `http://127.0.0.1:${port}` });
    }
    securityHeaders(res);
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    return await serveStatic(res, url.pathname);
  } catch (err) {
    console.error(req.method, url.pathname, err);
    if (!res.headersSent) json(res, err.status || 500, { error: err.status ? err.message : 'Something went wrong.' });
    else res.end();
  }
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024, perMessageDeflate: false });

// Disabling an account has to cut live connections, not only future requests
const userSockets = new Map();
function trackSocket(user, socket) {
  const sockets = userSockets.get(user.id) ?? new Set();
  sockets.add(socket);
  userSockets.set(user.id, sockets);
  socket.on('close', () => sockets.delete(socket));
}

// A changed role reaches the browser and sockets too, so old rights can't linger on an open page
auth.onRoleChange((userId) => {
  for (const socket of userSockets.get(userId) ?? []) socket.close(4401, 'role changed');
  browsers.closeFor(userId).catch(() => {});
});

auth.onRevoke((userId) => {
  for (const socket of userSockets.get(userId) ?? []) socket.close(4401, 'account disabled');
  browsers.closeFor(userId).catch(() => {});
  apps.stopAppsOf(userId).catch(() => {});
});

function ignoreAborted(err) {
  if (!/interrupted by another navigation|ERR_ABORTED/.test(err.message)) throw err;
}

async function handleClientMessage(rb, socket, msg) {
  const reply = (obj) => socket.send(JSON.stringify(obj));
  switch (msg.t) {
    case 'mouse': return rb.mouse(msg);
    case 'wheel': return rb.wheel(msg);
    case 'key': return rb.keyEvent(msg);
    case 'text': return rb.insertText(String(msg.text ?? ''));
    case 'ping': return reply({ t: 'pong', id: msg.id });
    case 'nav': return rb.navigate(msg.url).catch(ignoreAborted);
    case 'back': return rb.back();
    case 'forward': return rb.forward();
    case 'reload': return rb.reload(msg.id).catch(ignoreAborted);
    case 'stop': return rb.stop();
    case 'tab-new': return rb.newTab(msg);
    case 'tab-select': return rb.selectTab(msg.id);
    case 'tab-close': return rb.closeTab(msg.id);
    case 'tab-close-others': return rb.closeOthers(msg.id);
    case 'tab-duplicate': return rb.duplicateTab(msg.id);
    case 'tab-reopen': return rb.reopenClosed();
    case 'tab-background': return rb.sendToBackground(msg.id);
    case 'viewport': return rb.setViewport(msg.width, msg.height);
    case 'quality': return rb.setQuality(msg.quality);
    case 'keyframe': return rb.restartCast();
    case 'game': return rb.setGameMode(msg.width);
    case 'lock-exit': return rb.exitLock();
    case 'settings': return rb.updateSettings(msg);
    case 'zoom': return rb.setZoom(msg.direction);
    case 'bookmark': return rb.toggleBookmark(msg.url, msg.title);
    case 'copy': return reply({ t: 'copied', text: await rb.selection() });
    case 'find': return reply({ t: 'found', ...(await rb.find(msg.text, msg.backwards)) });
    case 'find-clear': return rb.clearFind();
    case 'inspect': return reply({ t: 'inspected', reqId: msg.reqId, ...(await rb.inspectPoint(msg.x, msg.y)) });
    case 'dialog-answer': return rb.answerDialog(msg.id, msg);
    case 'save-pdf': return rb.saveAsPdf();
    case 'save-screenshot': return rb.saveScreenshot();
    case 'clear-data': return rb.clearData(msg);
    default: return undefined;
  }
}

async function attachViewer(socket, user) {
  const rb = browsers.forUser(user);
  rb.sockets.add(socket);
  const send = (obj) => socket.readyState === WebSocket.OPEN && socket.send(JSON.stringify(obj));
  // Video frames build on each other, so after dropping one the viewer needs a full frame.
  // A still page sends no more frames, so a fresh one has to be asked for
  let waitingForKey = true;
  let keyTimer = null;
  const askForKey = () => {
    keyTimer ??= setTimeout(() => {
      keyTimer = null;
      if (waitingForKey && socket.readyState === WebSocket.OPEN) rb.restartCast();
    }, KEYFRAME_RETRY_MS);
  };
  const onFrame = (frame) => {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > MAX_BUFFERED) {
      waitingForKey = true;
      askForKey();
      return;
    }
    if (frame[0] === 1) waitingForKey = false;
    if (!waitingForKey) socket.send(frame);
  };
  const pushState = () => send({ t: 'state', ...rb.snapshot() });
  const forwarded = {
    notice: (text) => send({ t: 'notice', text }),
    dialog: (dialog) => send({ t: 'dialog', ...dialog }),
    'dialog-closed': (id) => send({ t: 'dialog-closed', id }),
    filechooser: (chooser) => send({ t: 'filechooser', ...chooser }),
    lock: (locked) => send({ t: 'lock', locked }),
  };

  rb.on('frame', onFrame);
  rb.on('state', pushState);
  for (const [name, fn] of Object.entries(forwarded)) rb.on(name, fn);
  socket.on('close', () => {
    clearTimeout(keyTimer);
    rb.sockets.delete(socket);
    rb.off('frame', onFrame);
    rb.off('state', pushState);
    for (const [name, fn] of Object.entries(forwarded)) rb.off(name, fn);
    rb.removeViewer();
  });
  socket.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    handleClientMessage(rb, socket, msg).catch((err) => send({ t: 'error', text: err.message }));
  });

  try {
    await rb.addViewer();
    pushState();
  } catch (err) {
    send({ t: 'error', text: `Browser unavailable: ${err.message}` });
  }
}

async function attachCdp(client) {
  const queue = [];
  const version = await (await fetch(`http://127.0.0.1:${config.cdpPort}/json/version`)).json();
  const upstream = new WebSocket(version.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 });
  client.on('message', (data, isBinary) => {
    if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary });
    else queue.push([data, isBinary]);
  });
  upstream.on('open', () => {
    for (const [data, isBinary] of queue.splice(0)) upstream.send(data, { binary: isBinary });
  });
  upstream.on('message', (data, isBinary) => {
    if (client.readyState === WebSocket.OPEN) client.send(data, { binary: isBinary });
  });
  upstream.on('close', () => client.close());
  upstream.on('error', () => client.close());
  client.on('close', () => upstream.close());
  client.on('error', () => upstream.close());
}

const cdpWss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 });

server.on('upgrade', async (req, socket, head) => {
  const url = new URL(req.url, `https://${config.host}`);
  const reject = (status) => {
    socket.write(`HTTP/1.1 ${status} Rejected\r\n\r\n`);
    socket.destroy();
  };
  const appName = appFromHost(req.headers.host);
  if (appName) {
    const port = await apps.portForApp(appName);
    if (!port) return reject(404);
    return proxy.ws(req, socket, head, { target: `http://127.0.0.1:${port}` });
  }
  const { user, viaCookie } = auth.identify(req);
  if (!user || user.status !== 'active') return reject(401);
  // Browsers attach cookies to any site's WebSocket, so the origin has to be ours
  if (viaCookie && req.headers.origin !== config.origin) return reject(403);
  if (url.pathname === '/ws') {
    return wss.handleUpgrade(req, socket, head, (ws) => {
      trackSocket(user, ws);
      attachViewer(ws, user).catch(console.error);
    });
  }
  // Sound and the raw debug port span every profile, so only the admin gets them
  if (user.role !== 'admin') return reject(403);
  if (url.pathname === '/ws/audio') {
    return wss.handleUpgrade(req, socket, head, (ws) => audioStream.add(ws));
  }
  if (url.pathname === '/cdp') {
    return cdpWss.handleUpgrade(req, socket, head, (ws) => attachCdp(ws).catch((err) => {
      console.error('cdp', err);
      ws.close();
    }));
  }
  return reject(404);
});

await connectDb();
await loadPrivate();
await auth.loadAuth();
apps.loadApps();

server.listen(config.port, '127.0.0.1', () => {
  console.log(`panel on 127.0.0.1:${config.port} for ${config.host}`);
});
