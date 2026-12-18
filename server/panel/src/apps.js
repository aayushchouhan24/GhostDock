import { spawn, execFile } from 'node:child_process';
import crypto from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import yauzl from 'yauzl';
import { isAdminId } from './auth.js';
import { config } from './config.js';
import * as github from './github.js';
import { allPrivate, savePrivateNow } from './userdata.js';

const exec = promisify(execFile);
const RELEASE = '/usr/local/sbin/deadshot-release';
const NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const RESERVED = new Set(['www', 'panel', 'api']);
const STATIC_DIRS = ['dist', 'build', 'out'];
const HIDDEN_DIRS = new Set(['node_modules', '.git', '.next', '.cache', 'dist', 'build', 'out', '.turbo', '.venv', '__pycache__', 'target', '.bin', '.gradle']);
const BUILD_TIMEOUT_SECONDS = 1800;
const MAX_USER_APPS = 3;
const MAX_FILES = 2000;
const MAX_EDIT_BYTES = 1024 * 1024;
const building = new Set();
const records = new Map();

const appDir = (name) => path.join(config.appsDir, name);

export function validName(name) {
  return NAME_RE.test(name) && !RESERVED.has(name);
}

// App routing reads this on every request, so it is served from memory
export function loadApps() {
  for (const [, data] of allPrivate()) {
    for (const meta of Object.values(data.apps ?? {})) records.set(meta.name, meta);
  }
}

async function saveOwnerApps(owner) {
  const owned = [...records.values()].filter((meta) => meta.owner === owner);
  await savePrivateNow(owner, 'apps', Object.fromEntries(owned.map((meta) => [meta.name, meta])));
}

async function readMeta(name) {
  const meta = validName(name) ? records.get(name) : null;
  if (!meta) throw Object.assign(new Error('app not found'), { status: 404 });
  return structuredClone(meta);
}

async function writeMeta(meta) {
  records.set(meta.name, structuredClone(meta));
  await saveOwnerApps(meta.owner);
}

const systemctl = (action, name) => exec('sudo', ['-n', RELEASE, action, name]);

const isActive = (meta) =>
  exec('systemctl', ['is-active', `${meta.mode && meta.mode !== 'host' ? 'deadshot-dock' : 'deadshot-app'}@${meta.name}.service`]).then(
    ({ stdout }) => stdout.trim(),
    (err) => err.stdout?.trim() || 'unknown',
  );

const ownerOf = (meta) => meta.owner ?? null;

export async function assertOwner(name, user) {
  const meta = await readMeta(name);
  if (user.role !== 'admin' && String(ownerOf(meta)) !== String(user.id)) {
    throw Object.assign(new Error('app not found'), { status: 404 });
  }
  return meta;
}

async function describe(meta) {
  return {
    name: meta.name,
    port: meta.containerPort ?? meta.port,
    owner: ownerOf(meta),
    mode: meta.mode ?? 'host',
    installCmd: meta.installCmd,
    buildCmd: meta.buildCmd,
    startCmd: meta.startCmd,
    runtime: meta.runtime ?? null,
    source: meta.source ? { ...meta.source, webhookSecret: undefined } : { type: 'zip' },
    autoDeploy: Boolean(meta.source?.autoDeploy || meta.source?.webhookSecret),
    env: Object.keys(meta.env),
    createdAt: meta.createdAt,
    lastDeploy: meta.lastDeploy,
    status: building.has(meta.name) ? 'building' : await isActive(meta),
    url: `https://${meta.name}.${config.host}`,
  };
}

const allMetas = async () => [...records.values()].map((meta) => structuredClone(meta));

export async function listApps(user) {
  const metas = (await allMetas()).filter((meta) => user.role === 'admin' || String(ownerOf(meta)) === String(user.id));
  const apps = await Promise.all(metas.map(describe));
  return apps.sort((a, b) => a.name.localeCompare(b.name));
}

export async function stopAppsOf(userId) {
  const owned = (await allMetas()).filter((meta) => String(ownerOf(meta)) === String(userId));
  await Promise.all(owned.map((meta) => systemctl('stop', meta.name).catch(() => {})));
}

export const getApp = async (name) => describe(await readMeta(name));

export const portForApp = (name) => readMeta(name).then((meta) => meta.port, () => null);

async function nextPort() {
  const used = new Set((await allMetas()).map((meta) => meta.port));
  let port = config.firstAppPort;
  while (used.has(port)) port += 1;
  return port;
}

async function unzip(zipPath, dest) {
  const zip = await new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, file) => (err ? reject(err) : resolve(file)));
  });
  const root = path.resolve(dest);
  await new Promise((resolve, reject) => {
    zip.on('error', reject);
    zip.on('end', resolve);
    zip.on('entry', async (entry) => {
      try {
        const target = path.resolve(root, entry.fileName);
        if (target !== root && !target.startsWith(root + path.sep)) throw new Error(`unsafe path ${entry.fileName}`);
        const unixMode = entry.externalFileAttributes >>> 16;
        const isSymlink = (unixMode & 0o170000) === 0o120000;
        if (isSymlink || entry.fileName.startsWith('__MACOSX/')) {
          zip.readEntry();
          return;
        }
        if (entry.fileName.endsWith('/')) {
          await fs.mkdir(target, { recursive: true });
          zip.readEntry();
          return;
        }
        await fs.mkdir(path.dirname(target), { recursive: true });
        const stream = await new Promise((res, rej) => {
          zip.openReadStream(entry, (err, s) => (err ? rej(err) : res(s)));
        });
        await pipeline(stream, createWriteStream(target, { mode: unixMode & 0o111 ? 0o755 : 0o644 }));
        zip.readEntry();
      } catch (err) {
        zip.close();
        reject(err);
      }
    });
    zip.readEntry();
  });
}

// A zip of a folder has one wrapper directory; the project is inside it
async function projectRoot(dir) {
  const entries = (await fs.readdir(dir, { withFileTypes: true })).filter((e) => e.name !== '.DS_Store');
  if (entries.length === 1 && entries[0].isDirectory()) return path.join(dir, entries[0].name);
  return dir;
}

const readText = (root, file) => fs.readFile(path.join(root, file), 'utf8').catch(() => '');

async function detectNode(root, has) {
  const pkg = await readText(root, 'package.json').then(JSON.parse).catch(() => null);
  const manager = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : 'npm';
  const start = pkg?.scripts?.start ? `${manager} run start` : pkg?.main ? `node ${pkg.main}` : '';
  return {
    runtime: 'node',
    install: manager === 'npm' && has('package-lock.json') ? 'npm ci' : `${manager} install`,
    build: pkg?.scripts?.build ? `${manager} run build` : '',
    start,
  };
}

async function detectPython(root, has) {
  const py = '.venv/bin/python';
  const deps = (await Promise.all(['requirements.txt', 'pyproject.toml', 'Pipfile'].map((f) => readText(root, f)))).join('\n').toLowerCase();
  const entry = ['main.py', 'app.py', 'server.py', 'asgi.py', 'wsgi.py', 'run.py'].find(has) ?? 'main.py';
  const module = entry.replace(/\.py$/, '');
  const extra = [];
  let build = '';
  let start = `${py} ${entry}`;
  if (has('manage.py')) {
    const wsgi = (await fs.readdir(root, { withFileTypes: true })).find((e) => e.isDirectory() && has(`${e.name}/wsgi.py`));
    extra.push('gunicorn');
    build = `${py} manage.py collectstatic --noinput || true`;
    start = `${py} -m gunicorn ${wsgi?.name ?? 'config'}.wsgi --bind $HOST:$PORT`;
  } else if (/\b(fastapi|starlette)\b/.test(deps)) {
    extra.push('uvicorn');
    start = `${py} -m uvicorn ${module}:app --host $HOST --port $PORT`;
  } else if (/\bflask\b/.test(deps)) {
    extra.push('gunicorn');
    start = `${py} -m gunicorn ${module}:app --bind $HOST:$PORT`;
  } else if (/\bstreamlit\b/.test(deps)) {
    start = `${py} -m streamlit run ${entry} --server.port $PORT --server.address $HOST --server.headless true`;
  }
  const source = has('requirements.txt') ? '-r requirements.txt' : has('pyproject.toml') ? '.' : '';
  const install = [
    'python3 -m venv .venv',
    `${py} -m pip install --quiet --upgrade pip`,
    has('Pipfile') && !source ? `${py} -m pip install --quiet pipenv && ${py} -m pipenv requirements > requirements.txt && ${py} -m pip install -r requirements.txt` : '',
    source ? `${py} -m pip install ${source}` : '',
    extra.length ? `${py} -m pip install --quiet ${extra.join(' ')}` : '',
  ].filter(Boolean).join(' && ');
  return { runtime: 'python', install, build, start };
}

async function detectGo(root, has) {
  let target = '.';
  if (!has('main.go') && has('cmd')) {
    const commands = await fs.readdir(path.join(root, 'cmd'), { withFileTypes: true });
    const first = commands.find((e) => e.isDirectory());
    if (first) target = `./cmd/${first.name}`;
  }
  return { runtime: 'go', install: 'go mod download', build: `go build -o .bin/app ${target}`, start: './.bin/app' };
}

async function detectRust(root) {
  const manifest = await readText(root, 'Cargo.toml');
  const bin = /\[\[bin\]\][^[]*?name\s*=\s*"([^"]+)"/s.exec(manifest);
  const pkg = /\[package\][^[]*?name\s*=\s*"([^"]+)"/s.exec(manifest);
  return { runtime: 'rust', install: '', build: 'cargo build --release', start: `./target/release/${(bin ?? pkg)?.[1] ?? 'app'}` };
}

function detectJava(has) {
  if (has('pom.xml')) {
    const mvn = has('mvnw') ? 'chmod +x mvnw && ./mvnw' : 'mvn';
    return {
      runtime: 'java',
      install: '',
      build: `${mvn} -q -DskipTests package`,
      start: 'java -Xmx1400m -Dserver.port=$PORT -jar "$(ls target/*.jar | grep -v -e original -e sources -e javadoc | head -1)"',
    };
  }
  return {
    runtime: 'java',
    install: '',
    build: has('gradlew') ? 'chmod +x gradlew && ./gradlew build -x test --no-daemon' : 'echo "this Gradle project has no gradlew wrapper; add one or set a build command" >&2; exit 1',
    start: 'java -Xmx1400m -Dserver.port=$PORT -jar "$(ls build/libs/*.jar | grep -v -e plain -e sources -e javadoc | head -1)"',
  };
}

async function detect(root, meta) {
  const has = (file) => existsSync(path.join(root, file));
  let found = { runtime: null, install: '', build: '', start: '' };
  if (has('Cargo.toml')) found = await detectRust(root);
  else if (has('go.mod')) found = await detectGo(root, has);
  else if (has('pom.xml') || has('build.gradle') || has('build.gradle.kts')) found = detectJava(has);
  else if (has('requirements.txt') || has('pyproject.toml') || has('Pipfile') || has('manage.py')) found = await detectPython(root, has);
  else if (has('package.json')) found = await detectNode(root, has);
  const procfile = /^web:\s*(.+)$/m.exec(await readText(root, 'Procfile'));
  return {
    runtime: found.runtime,
    installCmd: meta.overrides?.installCmd || found.install,
    buildCmd: meta.overrides?.buildCmd || found.build,
    startCmd: meta.overrides?.startCmd || procfile?.[1]?.trim() || found.start,
  };
}

function staticStart(root) {
  const dir = STATIC_DIRS.find((d) => existsSync(path.join(root, d, 'index.html')));
  if (dir) return `serve -s ${dir} -l $PORT`;
  return existsSync(path.join(root, 'index.html')) ? 'serve -s . -l $PORT' : null;
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

// Bedrock is billed to the server's AWS account, so only the admin's apps get the keys. An app's own AWS settings win
function bedrockVars(meta) {
  const { bedrock } = config;
  if (!bedrock || !isAdminId(ownerOf(meta))) return {};
  return {
    AWS_ACCESS_KEY_ID: bedrock.accessKeyId,
    AWS_SECRET_ACCESS_KEY: bedrock.secretAccessKey,
    AWS_REGION: bedrock.region,
    AWS_DEFAULT_REGION: bedrock.region,
  };
}

function runtimeVars(meta) {
  const contained = meta.mode && meta.mode !== 'host';
  return { ...bedrockVars(meta), ...meta.env, PORT: meta.containerPort ?? meta.port, HOST: contained ? '0.0.0.0' : '127.0.0.1', NODE_ENV: 'production' };
}

function envFile(meta) {
  return `${Object.entries(runtimeVars(meta)).map(([k, v]) => `export ${k}=${shellQuote(v)}`).join('\n')}\n`;
}

// Docker's format has no quoting, so values are written raw and can't span lines
function dockerEnvFile(meta) {
  return `${Object.entries(runtimeVars(meta)).map(([k, v]) => `${k}=${String(v).replace(/[\r\n]/g, ' ')}`).join('\n')}\n`;
}

export function parseEnv(text) {
  const env = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (match) env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return env;
}

function logged(label, command, args, options, log) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options });
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${label} failed with exit code ${code}`));
    });
  });
}

// Devdependencies are needed to build, so NODE_ENV only applies when the app runs
function runStep(meta, label, command, stage, log) {
  log.write(`\n$ ${command}\n`);
  const dir = appDir(meta.name);
  const envPath = path.join(dir, 'env');
  const script = `. '${envPath}'; unset NODE_ENV; exec nice -n 10 timeout ${BUILD_TIMEOUT_SECONDS} bash -c ${shellQuote(command)}`;
  if (meta.mode === 'container') return logged(label, 'sudo', ['-n', RELEASE, 'docker-step', meta.name, stage, command], {}, log);
  return logged(label, 'sudo', ['-n', '-H', '-u', 'apprunner', '/usr/bin/env', 'bash', '-lc', script], { cwd: path.join(dir, stage) }, log);
}

async function buildProject(meta, stage, log) {
  if (meta.mode === 'dockerfile') {
    log.write('\n$ docker build\n');
    return logged('docker build', 'sudo', ['-n', RELEASE, 'docker-build', meta.name, stage], {}, log);
  }
  if (meta.installCmd) await runStep(meta, 'install', meta.installCmd, stage, log);
  if (meta.buildCmd) await runStep(meta, 'build', meta.buildCmd, stage, log);
}

async function writeRunFiles(meta) {
  const dir = appDir(meta.name);
  await fs.writeFile(path.join(dir, 'env'), envFile(meta));
  await fs.writeFile(path.join(dir, 'env.docker'), dockerEnvFile(meta));
  await fs.writeFile(path.join(dir, 'start.sh'), `#!/bin/bash\n. '${path.join(dir, 'env')}'\n${meta.startCmd}\n`);
  await fs.writeFile(path.join(dir, 'start.cmd'), `${meta.startCmd}\n`);
  await fs.writeFile(path.join(dir, 'port'), `${meta.port}:${meta.containerPort ?? meta.port}\n`);
}

async function build(meta, zipPath, repo) {
  const { name } = meta;
  const dir = appDir(name);
  const staging = path.join(config.uploadsDir, `${name}-${Date.now()}`);
  const log = createWriteStream(path.join(dir, 'build.log'));
  try {
    await fs.mkdir(staging, { recursive: true });
    let src;
    if (repo) {
      log.write(`[deploy] cloning ${repo.repo}${repo.branch ? ` (${repo.branch})` : ''}\n`);
      const checkout = path.join(staging, 'repo');
      const commit = await github.clone(repo.repo, repo.branch, checkout, log, ownerOf(meta));
      log.write(`[deploy] ${commit.sha} ${commit.message}\n`);
      Object.assign(meta.source, { branch: commit.branch, commit: commit.sha, message: commit.message });
      // Like Vercel, a repo the GitHub App can see deploys on push unless switched off
      meta.source.autoDeploy ??= commit.connected;
      src = path.resolve(checkout, repo.rootDir || '.');
      if (src !== checkout && !src.startsWith(checkout + path.sep)) throw new Error('root directory is outside the repo');
      if (!existsSync(src)) throw new Error(`the repo has no ${repo.rootDir} folder`);
    } else {
      log.write(`[deploy] unpacking ${name}\n`);
      await unzip(zipPath, staging);
      src = await projectRoot(staging);
    }
    // Anything not from the admin runs in a locked-down container, Dockerfile or not
    const dockerfile = existsSync(path.join(src, 'Dockerfile'));
    meta.mode = dockerfile ? 'dockerfile' : isAdminId(ownerOf(meta)) ? 'host' : 'container';
    await exec('sudo', ['-n', RELEASE, 'prepare', name, src, meta.mode]);

    const root = path.join(dir, 'next');
    if (dockerfile) {
      meta.runtime = 'docker';
      Object.assign(meta, { installCmd: '', buildCmd: '', startCmd: '' });
      const exposed = /^\s*EXPOSE\s+(\d+)/im.exec(await readText(root, 'Dockerfile'));
      meta.containerPort ??= exposed ? Number(exposed[1]) : meta.port;
    } else {
      Object.assign(meta, await detect(root, meta));
    }
    await writeRunFiles(meta);
    await buildProject(meta, 'next', log);
    if (!dockerfile) {
      meta.startCmd ||= staticStart(root);
      if (!meta.startCmd) throw new Error('no start command: set one, or add a start script to package.json');
    }
    await writeRunFiles(meta);
    await exec('sudo', ['-n', RELEASE, 'activate', name, meta.mode]);
    await systemctl('restart', name);
    log.write(`\n[deploy] running on https://${name}.${config.host}\n`);
    meta.lastDeploy = { at: new Date().toISOString(), ok: true };
  } catch (err) {
    log.write(`\n[deploy] FAILED: ${err.message}\n`);
    meta.lastDeploy = { at: new Date().toISOString(), ok: false, error: err.message };
  } finally {
    building.delete(name);
    log.end();
    await writeMeta(meta).catch(() => {});
    await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
    if (zipPath) await fs.rm(zipPath, { force: true }).catch(() => {});
  }
}

export async function deploy({ owner, name, zipPath, repo, installCmd, buildCmd, startCmd, port, env }) {
  if (!validName(name)) {
    throw Object.assign(new Error('name must be lowercase letters, digits and dashes'), { status: 400 });
  }
  const existing = await readMeta(name).catch(() => null);
  const admin = isAdminId(owner);
  if (existing && !admin && String(ownerOf(existing)) !== String(owner)) {
    throw Object.assign(new Error('that app name is taken'), { status: 409 });
  }
  if (!existing && !admin) {
    const owned = (await allMetas()).filter((meta) => String(ownerOf(meta)) === String(owner));
    if (owned.length >= MAX_USER_APPS) throw Object.assign(new Error(`You can have ${MAX_USER_APPS} apps. Delete one first.`), { status: 400 });
  }
  if (building.has(name)) throw Object.assign(new Error('a deploy is already running'), { status: 409 });
  building.add(name);
  try {
    const previous = await readMeta(name).catch(() => null);
    await fs.mkdir(appDir(name), { recursive: true });
    // Only commands the user typed carry over; detected ones are worked out fresh each deploy
    const overrides = {
      installCmd: installCmd || previous?.overrides?.installCmd || '',
      buildCmd: buildCmd || previous?.overrides?.buildCmd || '',
      startCmd: startCmd || previous?.overrides?.startCmd || '',
    };
    const meta = {
      name,
      owner: previous?.owner ?? owner,
      // A chosen port is the one inside the container; the host side is always assigned here
      port: (admin && Number(port)) || previous?.port || (await nextPort()),
      containerPort: Number(port) || previous?.containerPort,
      mode: previous?.mode,
      ...overrides,
      overrides,
      env: { ...previous?.env, ...env },
      source: repo
        ? { type: 'github', repo: repo.repo, branch: repo.branch || '', rootDir: repo.rootDir || '', webhookSecret: previous?.source?.webhookSecret, autoDeploy: previous?.source?.autoDeploy }
        : { type: 'zip' },
      createdAt: previous?.createdAt || new Date().toISOString(),
      lastDeploy: previous?.lastDeploy || null,
    };
    await writeMeta(meta);
    build(meta, zipPath, repo).catch((err) => console.error('deploy failed', name, err));
    return await describe(meta);
  } catch (err) {
    building.delete(name);
    throw err;
  }
}

// Re-runs install and build on the code already on the server, then restarts
async function rebuildInPlace(meta) {
  const { name } = meta;
  const dir = appDir(name);
  const log = createWriteStream(path.join(dir, 'build.log'));
  try {
    await buildProject(meta, 'current', log);
    await systemctl('restart', name);
    log.write(`\n[deploy] running on https://${name}.${config.host}\n`);
    meta.lastDeploy = { at: new Date().toISOString(), ok: true };
  } catch (err) {
    log.write(`\n[deploy] FAILED: ${err.message}\n`);
    meta.lastDeploy = { at: new Date().toISOString(), ok: false, error: err.message };
  } finally {
    building.delete(name);
    log.end();
    await writeMeta(meta).catch(() => {});
  }
}

export async function rebuild(name) {
  const meta = await readMeta(name);
  if (building.has(name)) throw Object.assign(new Error('a deploy is already running'), { status: 409 });
  building.add(name);
  rebuildInPlace(meta).catch((err) => console.error('rebuild failed', name, err));
  return describe(meta);
}

export async function getEnv(name) {
  const meta = await readMeta(name);
  return Object.entries(meta.env).map(([key, value]) => `${key}=${value}`).join('\n');
}

export async function updateApp(name, { installCmd, buildCmd, startCmd, port, env }) {
  const meta = await readMeta(name);
  if (building.has(name)) throw Object.assign(new Error('a deploy is already running'), { status: 409 });
  const buildChanged = installCmd !== meta.installCmd || buildCmd !== meta.buildCmd;
  const overrides = { ...meta.overrides };
  // A field left as it was stays auto-detected; a cleared one goes back to detection
  for (const [key, value] of Object.entries({ installCmd, buildCmd, startCmd })) {
    if (value !== meta[key]) overrides[key] = value;
  }
  const root = path.join(appDir(name), 'current');
  Object.assign(meta, overrides, { overrides });
  Object.assign(meta, await detect(root, meta));
  meta.startCmd ||= staticStart(root) ?? '';
  if (!meta.startCmd && meta.mode !== 'dockerfile') throw Object.assign(new Error('a start command is required'), { status: 400 });
  if (port && isAdminId(ownerOf(meta)) && (meta.mode ?? 'host') === 'host') meta.port = Number(port);
  else if (port) meta.containerPort = Number(port);
  meta.env = parseEnv(env);
  await writeRunFiles(meta);
  await writeMeta(meta);
  if (buildChanged) return rebuild(name);
  await systemctl('restart', name);
  return describe(meta);
}

function safePath(name, relative) {
  const root = path.join(appDir(name), 'current');
  const target = path.resolve(root, String(relative || ''));
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw Object.assign(new Error('path is outside the app'), { status: 400 });
  }
  return { root, target };
}

export async function listFiles(name) {
  await readMeta(name);
  const { root } = safePath(name, '');
  const files = [];
  const walk = async (dir) => {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= MAX_FILES) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!HIDDEN_DIRS.has(entry.name)) await walk(full);
      } else if (entry.isFile()) {
        files.push(path.relative(root, full).split(path.sep).join('/'));
      }
    }
  };
  await walk(root);
  return files;
}

export async function readFile(name, relative) {
  await readMeta(name);
  const { root, target } = safePath(name, relative);
  const real = await fs.realpath(target).catch(() => {
    throw Object.assign(new Error('file not found'), { status: 404 });
  });
  if (!real.startsWith(root + path.sep)) throw Object.assign(new Error('path is outside the app'), { status: 400 });
  const { size } = await fs.stat(real);
  if (size > MAX_EDIT_BYTES) throw Object.assign(new Error('this file is too large to edit here'), { status: 413 });
  const bytes = await fs.readFile(real);
  if (bytes.includes(0)) throw Object.assign(new Error('this is a binary file and can\'t be edited here'), { status: 415 });
  return bytes.toString('utf8');
}

// Written as apprunner, so saved files keep the same owner as the rest of the app
export async function writeFile(name, relative, content) {
  const meta = await readMeta(name);
  const { root, target } = safePath(name, relative);
  if (target === root) throw Object.assign(new Error('a file path is required'), { status: 400 });
  const real = await fs.realpath(target).catch(() => null);
  if (real && !real.startsWith(root + path.sep)) throw Object.assign(new Error('path is outside the app'), { status: 400 });
  const writer = meta.mode === 'container'
    ? [RELEASE, 'write', name, path.relative(root, target)]
    : ['-H', '-u', 'apprunner', '/usr/bin/env', `TARGET=${target}`, 'bash', '-c', 'mkdir -p "$(dirname "$TARGET")" && cat > "$TARGET"'];
  await new Promise((resolve, reject) => {
    const child = spawn('sudo', ['-n', ...writer], { stdio: ['pipe', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(stderr.trim() || 'could not save the file'))));
    child.stdin.end(content);
  });
}

export async function pullLatest(name) {
  const meta = await readMeta(name);
  if (meta.source?.type !== 'github') throw Object.assign(new Error('this app was not deployed from GitHub'), { status: 400 });
  const { repo, branch, rootDir } = meta.source;
  return deploy({ owner: ownerOf(meta), name, repo: { repo, branch, rootDir } });
}

export async function enableAutoDeploy(name) {
  const meta = await readMeta(name);
  if (meta.source?.type !== 'github') throw Object.assign(new Error('this app was not deployed from GitHub'), { status: 400 });
  const owner = ownerOf(meta);
  if (await github.appCovers(meta.source.repo, owner)) {
    meta.source.autoDeploy = true;
    await writeMeta(meta);
    return { created: true };
  }
  // Without the GitHub App each repo needs its own webhook, added for you when sign-in allows it
  const secret = meta.source.webhookSecret ?? crypto.randomBytes(24).toString('hex');
  const url = hookUrl(name);
  const created = await github.createWebhook(meta.source.repo, url, secret, owner).then(() => true, () => false);
  meta.source.webhookSecret = secret;
  await writeMeta(meta);
  return { created, url, secret };
}

export async function disableAutoDeploy(name) {
  const meta = await readMeta(name);
  // A webhook left behind on GitHub would keep its old secret and block turning this on again
  if (meta.source?.webhookSecret) {
    await github.deleteWebhook(meta.source.repo, hookUrl(name), ownerOf(meta)).catch((err) => console.error('remove webhook', name, err.message));
  }
  if (meta.source) {
    meta.source.autoDeploy = false;
    delete meta.source.webhookSecret;
  }
  await writeMeta(meta);
}

export async function onRepoPush(repo, branch) {
  const metas = await allMetas();
  const matching = metas.filter((meta) => meta.source?.repo === repo && meta.source.autoDeploy && meta.source.branch === branch);
  for (const meta of matching) await pullLatest(meta.name).catch((err) => console.error('push deploy', meta.name, err.message));
  return { deployed: matching.map((meta) => meta.name) };
}

const hookUrl = (name) => `${config.origin}/api/hooks/github/${name}`;
const RESYNC_MS = 10 * 60 * 1000;
const lastResync = new Map();

export async function onGithubPush(name, rawBody, signature) {
  const meta = await readMeta(name);
  const secret = meta.source?.webhookSecret;
  if (!secret || !github.verifySignature(secret, rawBody, signature)) {
    // A webhook made before the secret changed signs with the old one, so GitHub is given the current secret again.
    // This only ever sends our own secret to GitHub, and at most every ten minutes, so a forged request gains nothing
    if (secret && Date.now() - (lastResync.get(name) ?? 0) > RESYNC_MS) {
      lastResync.set(name, Date.now());
      github.createWebhook(meta.source.repo, hookUrl(name), secret, ownerOf(meta))
        .then(() => console.log('webhook secret synced again', name), (err) => console.error('webhook resync', name, err.message));
    }
    throw Object.assign(new Error('bad signature'), { status: 401 });
  }
  const event = JSON.parse(rawBody.toString('utf8'));
  const branch = String(event.ref ?? '').replace('refs/heads/', '');
  if (!event.ref || (meta.source.branch && branch !== meta.source.branch)) return { skipped: true };
  await pullLatest(name);
  return { deploying: true };
}

export async function appAction(name, action) {
  await readMeta(name);
  await systemctl(action, name);
  return getApp(name);
}

export async function deleteApp(name) {
  const meta = await readMeta(name);
  await systemctl('stop', name).catch(() => {});
  await exec('sudo', ['-n', RELEASE, 'remove', name]);
  records.delete(name);
  await saveOwnerApps(meta.owner);
}

export async function logs(name, kind, lines) {
  await readMeta(name);
  const file = path.join(appDir(name), kind === 'build' ? 'build.log' : 'app.log');
  const count = String(Math.min(Math.max(Number(lines) || 400, 1), 5000));
  const { stdout } = await exec('tail', ['-n', count, file], { maxBuffer: 10 * 1024 * 1024 }).catch(() => ({ stdout: '' }));
  return stdout;
}
