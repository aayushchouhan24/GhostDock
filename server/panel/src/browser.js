import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { config } from './config.js';
import { openStore, userDir } from './store.js';
import { LIVE_FIT, LIVE_QUALITY, LIVE_SHAPE, LiveStream, validStreamKey } from './live.js';
import { getPrivate, savePrivate } from './userdata.js';
import { VideoStream } from './video.js';

const IDLE_RELEASE_MS = 15 * 60 * 1000;
const MAX_USER_TABS = 8;
// Invited users must not reach this server or the private network through the browser
const PRIVATE_URLS = [
  '*://localhost*', '*://127.*', '*://0.0.0.0*', '*://[::1]*', '*://169.254.*', '*://10.*', '*://192.168.*',
  ...Array.from({ length: 16 }, (_, i) => `*://172.${16 + i}.*`),
  'file:*', 'view-source:*', 'chrome:*', 'chrome-extension:*',
].map((urlPattern) => ({ urlPattern, requestStage: 'Request' }));

// Each user's window gets its own section of one wide virtual screen, and only that section is filmed.
// New windows open at the left edge before they are moved, so nobody is ever given section 0
const SECTION_WIDTH = 2560;
const SECTIONS = 12;
const SCREEN_HEIGHT = 1600;
// Video needs even sizes, and the window has to fit inside one section of the screen
const even = (value, min, max) => Math.round(Math.min(Math.max(Number(value) || 0, min), max) / 2) * 2;
const cleanSize = ({ width, height }) => ({ width: even(width, 320, SECTION_WIDTH), height: even(height, 240, SCREEN_HEIGHT) });
const TOOLBAR_HEIGHT = 87;
// Chrome's own right-click menu would open on the server, where nobody can reach it
const NO_NATIVE_MENU = "addEventListener('contextmenu', (e) => e.preventDefault())";
const DROPDOWN_OPEN = "Boolean(document.activeElement?.matches?.('select:open'))";

let sharedChrome = null;
const takenSections = new Set();

function takeSection() {
  for (let section = 1; section < SECTIONS; section += 1) {
    if (!takenSections.has(section)) {
      takenSections.add(section);
      return section;
    }
  }
  throw Object.assign(new Error('Every browser is in use right now. Try again in a few minutes.'), { status: 503 });
}

// All users share one Chrome connection; privacy comes from each having a separate browser context
function chrome() {
  sharedChrome ??= chromium.connectOverCDP(`http://127.0.0.1:${config.cdpPort}`).then((browser) => {
    browser.on('disconnected', () => {
      sharedChrome = null;
    });
    return browser;
  }, (err) => {
    sharedChrome = null;
    throw err;
  });
  return sharedChrome;
}

const QUALITY = {
  fast: { fps: 30, crf: 33, maxrate: '3000k' },
  auto: { fps: 60, crf: 27, maxrate: '10000k' },
  sharp: { fps: 60, crf: 21, maxrate: '20000k' },
  game: { fps: 60, crf: 28, maxrate: '10000k' },
};
const SEARCH = {
  duckduckgo: 'https://duckduckgo.com/?q=',
  bing: 'https://www.bing.com/search?q=',
  google: 'https://www.google.com/search?q=',
};
const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
const MAX_LOCK_FRAMES = 12;
const STREAM_RETRY_MS = 1000;
const DIALOG_TIMEOUT_MS = 120000;
const MAX_RESTORED_TABS = 15;

function modifierMask({ alt, ctrl, meta, shift }) {
  return (alt ? 1 : 0) | (ctrl ? 2 : 0) | (meta ? 4 : 0) | (shift ? 8 : 0);
}

const NAMED_KEYS = {
  Enter: { keyCode: 13, code: 'Enter', text: '\r' },
  Tab: { keyCode: 9, code: 'Tab' },
  Escape: { keyCode: 27, code: 'Escape' },
  Backspace: { keyCode: 8, code: 'Backspace' },
  Delete: { keyCode: 46, code: 'Delete' },
  ArrowUp: { keyCode: 38, code: 'ArrowUp' },
  ArrowDown: { keyCode: 40, code: 'ArrowDown' },
  ArrowLeft: { keyCode: 37, code: 'ArrowLeft' },
  ArrowRight: { keyCode: 39, code: 'ArrowRight' },
  Home: { keyCode: 36, code: 'Home' },
  End: { keyCode: 35, code: 'End' },
  PageUp: { keyCode: 33, code: 'PageUp' },
  PageDown: { keyCode: 34, code: 'PageDown' },
  ' ': { keyCode: 32, code: 'Space', text: ' ' },
};

const isWeb = (url) => /^https?:/i.test(url);

export class RemoteBrowser extends EventEmitter {
  browser = null;
  browserCdp = null;
  context = null;
  incognito = null;
  tabs = new Map();
  active = null;
  recent = [];
  nextTabId = 1;
  connecting = null;
  viewers = 0;
  casting = false;
  viewport = { ...config.defaultViewport };
  section = null;
  releaseHandled = false;
  press = Promise.resolve();
  dialogs = new Map();
  choosers = new Map();
  closedTabs = [];
  downloads = new Map();
  stateTimer = null;
  sockets = new Set();
  watchedContexts = new Set();
  lastUsed = Date.now();
  game = null;
  locked = false;
  lockBusy = false;

  constructor(user) {
    super();
    this.user = user;
    this.isAdmin = user.role === 'admin';
    this.store = openStore(user.id);
    this.downloadsDir = path.join(this.isAdmin ? config.dataDir : userDir(user.id), 'downloads');
    this.storageFile = this.isAdmin ? null : path.join(userDir(user.id), 'storage.json');
    this.live = new LiveStream(() => ({ x: this.section * SECTION_WIDTH, ...this.viewport }));
    this.live.on('change', () => this.pushState());
    this.video = new VideoStream();
    this.video.on('frame', (frame) => this.emit('frame', frame));
    this.video.on('exit', () => {
      if (!this.casting) return;
      this.casting = false;
      setTimeout(() => this.startCast(), STREAM_RETRY_MS);
    });
  }

  get quality() {
    if (this.game) return QUALITY.game;
    return QUALITY[this.store.data.settings.quality] ?? QUALITY.auto;
  }

  async ensure() {
    if (this.browser?.isConnected() && this.active) return;
    this.connecting ??= this.connect().finally(() => {
      this.connecting = null;
    });
    await this.connecting;
  }

  async connect() {
    await fs.mkdir(this.downloadsDir, { recursive: true, mode: 0o700 });
    this.section ??= takeSection();
    this.browser = await chrome();
    this.browser.once('disconnected', () => this.onDisconnected());
    this.browserCdp = await this.browser.newBrowserCDPSession();
    this.browserCdp.on('Browser.downloadWillBegin', (e) => this.onDownloadBegin(e));
    this.browserCdp.on('Browser.downloadProgress', (e) => this.onDownloadProgress(e));
    if (this.isAdmin) {
      this.context = this.browser.contexts()[0];
      await this.watchDownloads();
    } else {
      this.context = await this.browser.newContext({
        viewport: null,
        storageState: existsSync(this.storageFile) ? this.storageFile : undefined,
      });
    }
    await this.context.addInitScript(NO_NATIVE_MENU);
    this.context.on('page', (page) => this.adopt(page, false, true));
    for (const page of this.context.pages()) await this.adopt(page, false, false);
    await this.restoreSession();
    // A panel restart must not change what the user was looking at
    const open = [...this.tabs.values()].filter((t) => !t.background);
    const web = open.filter((t) => isWeb(t.url));
    const saved = this.store.data.session.find((t) => t.active);
    await this.activate(web.find((t) => t.url === saved?.url) ?? web.at(-1) ?? open[0] ?? (await this.createTab({})));
    if (web.length) await Promise.all(open.filter((t) => !isWeb(t.url)).map((t) => t.page.close().catch(() => {})));
  }

  onDisconnected() {
    this.browser = null;
    this.browserCdp = null;
    this.context = null;
    this.incognito = null;
    this.tabs.clear();
    this.active = null;
    this.stopCast();
    this.pushState();
    if (this.isAdmin || this.viewers > 0) setTimeout(() => this.ensure().catch(() => {}), 1500);
  }

  async watchDownloads(browserContextId) {
    await this.browserCdp.send('Browser.setDownloadBehavior', {
      behavior: 'allowAndName',
      downloadPath: this.downloadsDir,
      eventsEnabled: true,
      ...(browserContextId ? { browserContextId } : {}),
    });
  }

  async restoreSession() {
    const saved = this.store.data.session.filter((t) => isWeb(t.url)).slice(0, MAX_RESTORED_TABS);
    const onlyBlank = [...this.tabs.values()].every((t) => !isWeb(t.page.url()));
    if (!saved.length || !onlyBlank) return;
    const blank = [...this.tabs.values()];
    for (const item of saved) {
      const tab = await this.createTab({ background: item.background });
      tab.page.goto(item.url, { waitUntil: 'commit' }).catch(() => {});
      if (item.active) this.pendingActive = tab;
    }
    for (const tab of blank) await tab.page.close().catch(() => {});
    if (this.pendingActive) {
      await this.activate(this.pendingActive);
      this.pendingActive = null;
    }
  }

  async adopt(page, incognito, focus) {
    if ([...this.tabs.values()].some((t) => t.page === page)) return null;
    const tab = {
      id: String(this.nextTabId++),
      page,
      incognito,
      cdp: null,
      title: '',
      url: page.url(),
      favicon: '',
      loading: false,
      background: false,
      zoom: 1,
      canGoBack: false,
      canGoForward: false,
      mainFrameId: null,
      toolbar: TOOLBAR_HEIGHT,
      ready: null,
    };
    this.tabs.set(page, tab);
    tab.ready = this.prepare(tab).catch((err) => console.error('tab setup', err.message));
    this.wire(tab);
    await tab.ready;
    if (focus) await this.activate(tab);
    this.pushState();
    return tab;
  }

  async prepare(tab) {
    const cdp = await tab.page.context().newCDPSession(tab.page);
    tab.cdp = cdp;
    cdp.on('Page.frameStartedLoading', ({ frameId }) => {
      if (frameId === tab.mainFrameId) this.setLoading(tab, true);
    });
    cdp.on('Page.frameStoppedLoading', ({ frameId }) => {
      if (frameId === tab.mainFrameId) this.setLoading(tab, false);
    });
    await cdp.send('Page.enable');
    if (!this.isAdmin) {
      // Only matching requests pause here, so normal browsing pays nothing for it
      cdp.on('Fetch.requestPaused', ({ requestId }) => {
        cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).catch(() => {});
      });
      await cdp.send('Fetch.enable', { patterns: PRIVATE_URLS });
    }
    const { frameTree } = await cdp.send('Page.getFrameTree');
    tab.mainFrameId = frameTree.frame.id;
    // Keeps pages behaving as if focused, so background tabs and videos do not pause themselves
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
    await cdp.send('Runtime.evaluate', { expression: NO_NATIVE_MENU }).catch(() => {});
    const { result } = await cdp.send('Runtime.evaluate', { expression: 'outerHeight - innerHeight', returnByValue: true });
    // Popups have a shorter toolbar than normal windows
    if (result.value > 0 && result.value < 2 * TOOLBAR_HEIGHT) tab.toolbar = result.value;
    await this.applyMetrics(tab);
    const { targetInfo } = await cdp.send('Target.getTargetInfo');
    if (targetInfo.browserContextId && !this.watchedContexts.has(targetInfo.browserContextId) && (tab.incognito || !this.isAdmin)) {
      this.watchedContexts.add(targetInfo.browserContextId);
      await this.watchDownloads(targetInfo.browserContextId).catch(() => {});
    }
  }

  wire(tab) {
    const { page } = tab;
    page.on('dialog', (dialog) => this.onDialog(tab, dialog));
    page.on('filechooser', (chooser) => this.onFileChooser(tab, chooser));
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) this.onNavigated(tab);
    });
    page.on('load', () => this.onLoaded(tab));
    page.on('close', () => this.onClosed(tab));
  }

  setLoading(tab, loading) {
    tab.loading = loading;
    this.pushState();
  }

  async onNavigated(tab) {
    tab.url = tab.page.url();
    tab.favicon = isWeb(tab.url) ? `${new URL(tab.url).origin}/favicon.ico` : '';
    tab.title = (await tab.page.title().catch(() => tab.title)) || tab.title;
    await this.refreshHistoryFlags(tab);
    this.pushState();
  }

  async onLoaded(tab) {
    tab.title = (await tab.page.title().catch(() => tab.title)) || tab.title;
    tab.favicon = (await tab.page.evaluate(() => document.querySelector('link[rel~="icon"]')?.href).catch(() => '')) || tab.favicon;
    if (isWeb(tab.url) && !tab.incognito) this.store.addHistory(tab.url, tab.title);
    await this.refreshHistoryFlags(tab);
    this.saveSession();
    this.pushState();
  }

  async refreshHistoryFlags(tab) {
    const history = await tab.cdp?.send('Page.getNavigationHistory').catch(() => null);
    if (!history) return;
    tab.canGoBack = history.currentIndex > 0;
    tab.canGoForward = history.currentIndex < history.entries.length - 1;
  }

  onClosed(tab) {
    this.tabs.delete(tab.page);
    if (isWeb(tab.url) && !tab.incognito) {
      this.closedTabs.push({ url: tab.url, title: tab.title });
      if (this.closedTabs.length > 25) this.closedTabs.shift();
    }
    if (tab === this.active) {
      this.active = null;
      this.recent = this.recent.filter((t) => this.tabs.has(t.page) && !t.background);
      const next = this.recent.at(-1) ?? [...this.tabs.values()].filter((t) => !t.background).at(-1);
      if (next) this.activate(next).catch(() => {});
      else if (this.browser?.isConnected()) this.createTab({}).then((t) => this.activate(t)).catch(() => {});
    }
    if (tab.incognito && ![...this.tabs.values()].some((t) => t.incognito)) this.closeIncognito();
    this.saveSession();
    this.pushState();
  }

  // Closing the last incognito tab destroys its cookies and storage
  closeIncognito() {
    const context = this.incognito;
    this.incognito = null;
    context?.close().catch(() => {});
  }

  saveSession() {
    this.store.data.session = [...this.tabs.values()]
      .filter((t) => !t.incognito && isWeb(t.url))
      .map((t) => ({ url: t.url, background: t.background, active: t === this.active }));
    this.store.save();
  }

  async createTab({ incognito = false, background = false }) {
    if (!this.isAdmin && this.tabs.size >= MAX_USER_TABS) {
      throw Object.assign(new Error(`You can have ${MAX_USER_TABS} tabs open at once. Close one first.`), { status: 400 });
    }
    let context = this.context;
    if (incognito) {
      if (!this.incognito) {
        this.incognito = await this.browser.newContext({ viewport: null });
        await this.incognito.addInitScript(NO_NATIVE_MENU);
        this.incognito.on('page', (page) => this.adopt(page, true, true));
      }
      context = this.incognito;
    }
    const page = await context.newPage();
    const tab = this.tabs.get(page) ?? (await this.adopt(page, incognito, false));
    await tab.ready;
    tab.background = background;
    return tab;
  }

  // The toolbar sits above the top of the screen, so the window shows nothing but the page
  async placeWindow(tab) {
    const { windowId } = await tab.cdp.send('Browser.getWindowForTarget');
    const { width, height } = this.viewport;
    await this.browserCdp.send('Browser.setWindowBounds', {
      windowId,
      bounds: { left: this.section * SECTION_WIDTH, top: -tab.toolbar, width, height: height + tab.toolbar },
    });
  }

  async applyMetrics(tab) {
    if (!tab.cdp) return;
    await this.placeWindow(tab);
    const { width, height } = this.viewport;
    await tab.cdp.send('Emulation.setDeviceMetricsOverride', {
      width: Math.round(width / tab.zoom),
      height: Math.round(height / tab.zoom),
      deviceScaleFactor: tab.zoom,
      scale: tab.zoom,
      dontSetVisibleSize: true,
      screenWidth: width,
      screenHeight: height,
      mobile: false,
    });
  }

  async activate(tab) {
    await tab.ready;
    this.active = tab;
    this.recent = [...this.recent.filter((t) => t !== tab), tab];
    tab.background = false;
    await tab.page.bringToFront().catch(() => {});
    await this.applyMetrics(tab);
    if (this.viewers > 0) this.startCast();
    this.saveSession();
    this.pushState();
  }

  startCast() {
    if (this.casting || !this.viewers || !this.section) return;
    this.casting = true;
    this.video.start({ x: this.section * SECTION_WIDTH, ...this.viewport }, this.quality);
  }

  stopCast() {
    this.casting = false;
    this.video.stop();
  }

  // A fresh encoder starts with a full frame, which is also what a new viewer needs
  restartCast() {
    this.stopCast();
    this.startCast();
  }

  async saveStorage() {
    if (this.storageFile && this.context) await this.context.storageState({ path: this.storageFile });
  }

  // Keeps an invited user's logins, and frees their memory once they have gone
  async tidy() {
    if (this.isAdmin || !this.context) return;
    await this.saveStorage().catch(() => {});
    const busy = this.viewers > 0 || this.live.running || [...this.tabs.values()].some((t) => t.background);
    if (!busy && Date.now() - this.lastUsed > IDLE_RELEASE_MS) await this.release();
  }

  async release() {
    if (this.isAdmin) return;
    await this.saveStorage().catch(() => {});
    this.live.stop();
    for (const socket of this.sockets) socket.close(4401, 'signed out');
    const contexts = [this.context, this.incognito];
    this.context = null;
    this.incognito = null;
    this.active = null;
    this.stopCast();
    this.tabs.clear();
    this.watchedContexts.clear();
    await Promise.all(contexts.map((c) => c?.close().catch(() => {})));
    takenSections.delete(this.section);
    this.section = null;
  }

  async addViewer() {
    this.lastUsed = Date.now();
    this.viewers += 1;
    await this.ensure();
    this.restartCast();
  }

  // The browser keeps running with nobody connected; only the stream stops
  removeViewer() {
    this.viewers = Math.max(0, this.viewers - 1);
    this.lastUsed = Date.now();
    if (this.viewers === 0) {
      this.game = null;
      this.stopCast();
    }
  }

  pushState() {
    if (this.stateTimer) return;
    this.stateTimer = setTimeout(() => {
      this.stateTimer = null;
      this.emit('state');
    }, 40);
  }

  async pollTitles() {
    if (this.viewers === 0) return;
    let changed = false;
    for (const tab of this.tabs.values()) {
      const title = await tab.page.title().catch(() => tab.title);
      if (title !== tab.title) {
        tab.title = title;
        changed = true;
      }
    }
    if (changed) this.pushState();
  }

  snapshot() {
    return {
      connected: Boolean(this.browser?.isConnected()),
      viewport: this.viewport,
      viewers: this.viewers,
      game: this.game?.width ?? null,
      locked: this.locked,
      live: { ...this.live.snapshot(), savedKey: Boolean(getPrivate(this.user.id).youtube?.key) },
      tabs: [...this.tabs.values()].map((tab) => ({
        id: tab.id,
        url: tab.page.url(),
        title: tab.title,
        favicon: tab.favicon,
        loading: tab.loading,
        incognito: tab.incognito,
        background: tab.background,
        active: tab === this.active,
        zoom: tab.zoom,
        canGoBack: tab.canGoBack,
        canGoForward: tab.canGoForward,
      })),
      settings: this.store.data.settings,
      bookmarks: this.store.data.bookmarks,
      downloads: this.store.data.downloads.slice(0, 40),
      topSites: this.store.topSites(),
      canReopen: this.closedTabs.length > 0,
    };
  }

  async state() {
    await this.ensure();
    return this.snapshot();
  }

  tabById(id) {
    const tab = [...this.tabs.values()].find((t) => t.id === String(id));
    if (!tab) throw Object.assign(new Error('tab not found'), { status: 404 });
    return tab;
  }

  normalizeUrl(input) {
    const url = String(input || '').trim();
    if (!url) throw Object.assign(new Error('url is required'), { status: 400 });
    if (/^[a-z][a-z0-9+.-]*:(\/\/|[^0-9])/i.test(url)) {
      if (!this.isAdmin && !/^(https?:|about:blank$)/i.test(url)) {
        throw Object.assign(new Error('Only web pages can be opened here.'), { status: 400 });
      }
      return url;
    }
    if (/^(localhost|\d+\.\d+\.\d+\.\d+)(:\d+)?(\/|$)/i.test(url)) return `http://${url}`;
    if (/\s/.test(url) || !/^[^\s/]+\.[^\s/]{2,}/.test(url)) {
      const engine = SEARCH[this.store.data.settings.searchEngine] ?? SEARCH.duckduckgo;
      return `${engine}${encodeURIComponent(url)}`;
    }
    return `https://${url}`;
  }

  async navigate(url, tab) {
    await this.ensure();
    const target = tab ?? this.active;
    await target.page.goto(this.normalizeUrl(url), { waitUntil: 'domcontentloaded', timeout: 45000 });
    return { url: target.page.url(), title: await target.page.title() };
  }

  async back() {
    await this.ensure();
    await this.active.page.goBack({ timeout: 15000 }).catch(() => {});
  }

  async forward() {
    await this.ensure();
    await this.active.page.goForward({ timeout: 15000 }).catch(() => {});
  }

  async reload(id) {
    await this.ensure();
    const tab = id ? this.tabById(id) : this.active;
    await tab.page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 });
  }

  async stop() {
    await this.ensure();
    await this.active.cdp.send('Page.stopLoading');
  }

  async newTab({ url, incognito, background } = {}) {
    await this.ensure();
    const tab = await this.createTab({ incognito, background });
    if (!background) await this.activate(tab);
    if (url) {
      const target = this.normalizeUrl(url);
      tab.page.goto(target, { waitUntil: 'commit', timeout: 45000 }).catch((err) => this.emit('notice', err.message));
    } else if (this.store.data.settings.homepage && !incognito) {
      tab.page.goto(this.normalizeUrl(this.store.data.settings.homepage), { waitUntil: 'commit' }).catch(() => {});
    }
    this.pushState();
    return tab.id;
  }

  async selectTab(id) {
    await this.ensure();
    await this.activate(this.tabById(id));
  }

  async closeTab(id) {
    await this.ensure();
    await this.tabById(id).page.close({ runBeforeUnload: false });
  }

  async closeOthers(id) {
    await this.ensure();
    const keep = this.tabById(id);
    await this.activate(keep);
    for (const tab of [...this.tabs.values()]) {
      if (tab !== keep && !tab.background) await tab.page.close().catch(() => {});
    }
  }

  async duplicateTab(id) {
    await this.ensure();
    const source = this.tabById(id);
    return this.newTab({ url: source.page.url(), incognito: source.incognito });
  }

  async reopenClosed() {
    await this.ensure();
    const last = this.closedTabs.pop();
    if (last) await this.newTab({ url: last.url });
  }

  // A background tab leaves the tab strip but keeps running at full speed, even with no one connected
  async sendToBackground(id) {
    await this.ensure();
    const tab = this.tabById(id);
    tab.background = true;
    if (tab === this.active) {
      this.active = null;
      const next = [...this.tabs.values()].find((t) => !t.background);
      await this.activate(next ?? (await this.createTab({})));
    }
    this.saveSession();
    this.pushState();
  }

  async setViewport(width, height) {
    await this.ensure();
    // A size picked in the settings wins over the window's, except in game mode which renders smaller on purpose
    const fixed = !this.game && this.store.data.settings.size;
    const { width: w, height: h } = cleanSize(fixed || { width, height });
    if (w === this.viewport.width && h === this.viewport.height) return this.viewport;
    this.viewport = { width: w, height: h };
    await Promise.all([...this.tabs.values()].map((tab) => this.applyMetrics(tab).catch(() => {})));
    if (this.casting) this.restartCast();
    this.live.restart();
    this.pushState();
    return this.viewport;
  }

  // Only YouTube is allowed as a destination, so the server cannot be used to send video anywhere else
  async startLive({ key, quality = '1080p30', sound = false, remember = false, fit = 'fit', shape = 'landscape' }) {
    await this.ensure();
    if (!LIVE_QUALITY[quality]) throw Object.assign(new Error(`Pick one of ${Object.keys(LIVE_QUALITY).join(', ')}.`), { status: 400 });
    if (!LIVE_FIT.includes(fit) || !LIVE_SHAPE.includes(shape)) throw Object.assign(new Error('Unknown layout.'), { status: 400 });
    const saved = getPrivate(this.user.id).youtube?.key;
    // Changing the layout while live keeps the key the stream already uses, even if it was not saved
    const streamKey = String(key || saved || this.live.key || '').trim();
    if (!validStreamKey(streamKey)) throw Object.assign(new Error('That does not look like a YouTube stream key.'), { status: 400 });
    if (remember) savePrivate(this.user.id, 'youtube', { key: streamKey });
    // Sound comes from the one shared sound card, which only the admin may hear
    this.live.start({ key: streamKey, quality, fit, shape, sound: Boolean(sound) && this.isAdmin });
    return this.live.snapshot();
  }

  stopLive() {
    this.live.stop();
    return this.live.snapshot();
  }

  forgetStreamKey() {
    savePrivate(this.user.id, 'youtube', null);
    this.pushState();
  }

  async setGameMode(width) {
    await this.ensure();
    this.game = width ? { width: Number(width) } : null;
    if (this.casting) this.restartCast();
    this.pushState();
  }

  // Games lock the pointer themselves, possibly inside an iframe, and the panel has to follow
  async pollLock() {
    const tab = this.active;
    if (!this.viewers || !tab || this.lockBusy) return;
    this.lockBusy = true;
    try {
      const frames = tab.page.frames().slice(0, MAX_LOCK_FRAMES);
      const states = await Promise.all(
        frames.map((f) => f.evaluate(() => Boolean(document.pointerLockElement)).catch(() => false)),
      );
      const locked = states.some(Boolean);
      if (locked !== this.locked) {
        this.locked = locked;
        this.emit('lock', locked);
        this.pushState();
      }
    } finally {
      this.lockBusy = false;
    }
  }

  async exitLock() {
    await this.ensure();
    await Promise.all(this.active.page.frames().slice(0, MAX_LOCK_FRAMES).map((f) => f.evaluate(() => document.exitPointerLock()).catch(() => {})));
  }

  async setQuality(quality) {
    if (!QUALITY[quality]) throw Object.assign(new Error('unknown quality'), { status: 400 });
    this.store.data.settings.quality = quality;
    this.store.save();
    await this.ensure();
    if (this.casting) this.restartCast();
    this.pushState();
  }

  async updateSettings(patch) {
    const { searchEngine, homepage, quality, size } = patch;
    if (searchEngine && SEARCH[searchEngine]) this.store.data.settings.searchEngine = searchEngine;
    if (typeof homepage === 'string') this.store.data.settings.homepage = homepage.trim();
    if (size !== undefined) this.store.data.settings.size = size ? cleanSize(size) : null;
    this.store.save();
    if (quality) await this.setQuality(quality);
    if (size) await this.setViewport(size.width, size.height);
    this.pushState();
    return this.store.data.settings;
  }

  async setZoom(direction) {
    await this.ensure();
    const tab = this.active;
    const index = ZOOM_STEPS.findIndex((z) => z >= tab.zoom);
    if (direction === 'reset') tab.zoom = 1;
    if (direction === 'in') tab.zoom = ZOOM_STEPS[Math.min(index + 1, ZOOM_STEPS.length - 1)];
    if (direction === 'out') tab.zoom = ZOOM_STEPS[Math.max(index - 1, 0)];
    await this.applyMetrics(tab);
    this.pushState();
    return tab.zoom;
  }

  toggleBookmark(url, title) {
    const index = this.store.data.bookmarks.findIndex((b) => b.url === url);
    if (index >= 0) this.store.data.bookmarks.splice(index, 1);
    else this.store.data.bookmarks.push({ url, title: title || url, at: Date.now() });
    this.store.save();
    this.pushState();
    return index < 0;
  }

  async clearData({ history, cookies, cache }) {
    await this.ensure();
    if (history) {
      this.store.data.history = [];
      this.closedTabs = [];
      this.store.save();
    }
    if (cookies) await this.active.cdp.send('Network.clearBrowserCookies');
    if (cache) await this.active.cdp.send('Network.clearBrowserCache');
    this.pushState();
  }

  async screenshot(type = 'png') {
    await this.ensure();
    return this.active.page.screenshot({ type });
  }

  async content(format) {
    await this.ensure();
    if (format === 'text') return this.active.page.evaluate(() => document.body?.innerText ?? '');
    return this.active.page.content();
  }

  async evaluate(expression) {
    await this.ensure();
    const { result, exceptionDetails } = await this.active.cdp.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails) {
      throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    }
    return result.value;
  }

  async selection() {
    return (await this.evaluate('String(window.getSelection())')) ?? '';
  }

  async find(text, backwards) {
    const q = JSON.stringify(String(text));
    return this.evaluate(`(() => {
      const q = ${q};
      const escaped = q.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&');
      const count = q ? (document.body.innerText.match(new RegExp(escaped, 'gi')) || []).length : 0;
      const found = q ? window.find(q, false, ${Boolean(backwards)}, true) : false;
      return { found, count };
    })()`);
  }

  async clearFind() {
    await this.evaluate('window.getSelection().removeAllRanges()');
  }

  // What sits under the pointer, so the panel can offer the right context menu
  async inspectPoint(x, y) {
    const zoom = this.active?.zoom ?? 1;
    return this.evaluate(`(() => {
      const el = document.elementFromPoint(${x / zoom}, ${y / zoom});
      const link = el?.closest?.('a[href]');
      const img = el?.closest?.('img');
      const media = el?.closest?.('video,audio');
      return {
        link: link?.href ?? null,
        image: img?.currentSrc || img?.src || null,
        media: media?.currentSrc || null,
        editable: Boolean(el?.isContentEditable || el?.matches?.('input,textarea,select')),
        selection: String(window.getSelection()),
      };
    })()`);
  }

  async dropdownOpen(tab) {
    const { result } = await tab.cdp.send('Runtime.evaluate', { expression: DROPDOWN_OPEN, returnByValue: true });
    return result.value;
  }

  // An open dropdown is a window of its own, so only a real click on the screen reaches it
  clickScreen(x, y) {
    const left = this.section * SECTION_WIDTH + Math.round(x);
    return new Promise((resolve) => {
      execFile('xdotool', ['mousemove', String(left), String(Math.round(y)), 'click', '1'], () => resolve());
    });
  }

  // Movement is never queued: a busy game confirms events far slower than a mouse sends them
  mouse(event) {
    if (event.type === 'mousePressed' && event.button === 'left') {
      this.press = this.sendPress(event);
      return this.press;
    }
    if (event.type === 'mouseReleased') return this.press.then(() => this.sendRelease(event));
    return this.dispatchMouse(event);
  }

  // Checking for a dropdown waits on the page, which would delay every shot in a game
  async sendPress(event) {
    const tab = this.active;
    if (!tab?.cdp) return;
    if (!this.locked && !this.game && await this.dropdownOpen(tab).catch(() => false)) {
      this.releaseHandled = true;
      await this.clickScreen(event.x, event.y);
      return;
    }
    this.dispatchMouse(event).catch(() => {});
  }

  sendRelease(event) {
    if (!this.releaseHandled) return this.dispatchMouse(event);
    this.releaseHandled = false;
    return undefined;
  }

  dispatchMouse({ type, x, y, button = 'none', buttons = 0, clickCount = 0, ...mods }) {
    const tab = this.active;
    if (!tab?.cdp) return Promise.resolve();
    return tab.cdp.send('Input.dispatchMouseEvent', {
      type,
      x: x / tab.zoom,
      y: y / tab.zoom,
      button,
      buttons,
      clickCount,
      modifiers: modifierMask(mods),
    });
  }

  wheel({ x, y, deltaX = 0, deltaY = 0, ...mods }) {
    const tab = this.active;
    if (!tab?.cdp) return Promise.resolve();
    return tab.cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: x / tab.zoom,
      y: y / tab.zoom,
      deltaX,
      deltaY,
      modifiers: modifierMask(mods),
    });
  }

  keyEvent({ type, key, code, keyCode, text, ...mods }) {
    const tab = this.active;
    if (!tab?.cdp) return Promise.resolve();
    return tab.cdp.send('Input.dispatchKeyEvent', {
      type,
      key,
      code,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
      text,
      unmodifiedText: text,
      modifiers: modifierMask(mods),
    });
  }

  async click(x, y, button = 'left') {
    await this.ensure();
    await this.mouse({ type: 'mouseMoved', x, y });
    await this.mouse({ type: 'mousePressed', x, y, button, buttons: 1, clickCount: 1 });
    await this.mouse({ type: 'mouseReleased', x, y, button, clickCount: 1 });
  }

  async insertText(text) {
    await this.ensure();
    await this.active.cdp.send('Input.insertText', { text });
  }

  async pressKey(key) {
    await this.ensure();
    const named = NAMED_KEYS[key] ?? { keyCode: key.toUpperCase().charCodeAt(0), code: '', text: key };
    await this.keyEvent({ type: named.text ? 'keyDown' : 'rawKeyDown', key, ...named });
    await this.keyEvent({ type: 'keyUp', key, code: named.code, keyCode: named.keyCode });
  }

  onDialog(tab, dialog) {
    if (dialog.type() === 'beforeunload' || this.viewers === 0) {
      dialog.accept().catch(() => {});
      return;
    }
    const id = randomUUID();
    const timeout = setTimeout(() => this.answerDialog(id, { accept: false }), DIALOG_TIMEOUT_MS);
    this.dialogs.set(id, { dialog, timeout });
    this.emit('dialog', {
      id,
      kind: dialog.type(),
      message: dialog.message(),
      defaultValue: dialog.defaultValue(),
      tabTitle: tab.title,
    });
  }

  answerDialog(id, { accept, text }) {
    const entry = this.dialogs.get(id);
    if (!entry) return;
    this.dialogs.delete(id);
    clearTimeout(entry.timeout);
    (accept ? entry.dialog.accept(text) : entry.dialog.dismiss()).catch(() => {});
    this.emit('dialog-closed', id);
  }

  onFileChooser(tab, chooser) {
    if (this.viewers === 0) return;
    const id = randomUUID();
    this.choosers.set(id, chooser);
    this.emit('filechooser', { id, multiple: chooser.isMultiple(), tabTitle: tab.title });
  }

  async fulfilFileChooser(id, files) {
    const chooser = this.choosers.get(id);
    if (!chooser) throw Object.assign(new Error('that file picker has closed'), { status: 404 });
    this.choosers.delete(id);
    await chooser.setFiles(files);
  }

  onDownloadBegin({ guid, url, suggestedFilename }) {
    const record = {
      id: guid,
      name: suggestedFilename,
      url,
      status: 'downloading',
      received: 0,
      total: 0,
      at: Date.now(),
    };
    this.downloads.set(guid, record);
    this.store.data.downloads.unshift(record);
    this.store.save();
    this.emit('notice', `Downloading ${suggestedFilename}`);
    this.pushState();
  }

  onDownloadProgress({ guid, receivedBytes, totalBytes, state }) {
    const record = this.downloads.get(guid);
    if (!record) return;
    record.received = receivedBytes;
    record.total = totalBytes;
    if (state !== 'inProgress') {
      record.status = state === 'completed' ? 'complete' : 'failed';
      this.downloads.delete(guid);
      this.store.save();
    }
    const now = Date.now();
    if (state !== 'inProgress' || now - (record.pushedAt ?? 0) > 400) {
      record.pushedAt = now;
      this.pushState();
    }
  }

  async savedFile(name, bytes, kind) {
    const id = randomUUID();
    await fs.writeFile(path.join(this.downloadsDir, id), bytes);
    this.store.data.downloads.unshift({
      id,
      name,
      url: this.active?.page.url() ?? '',
      status: 'complete',
      received: bytes.length,
      total: bytes.length,
      kind,
      at: Date.now(),
    });
    this.store.save();
    this.pushState();
    return id;
  }

  fileStem() {
    return (this.active?.title || 'page').replace(/[^\w\- ]+/g, '').trim().slice(0, 60) || 'page';
  }

  async saveAsPdf() {
    await this.ensure();
    const { data: base64 } = await this.active.cdp.send('Page.printToPDF', { printBackground: true });
    return this.savedFile(`${this.fileStem()}.pdf`, Buffer.from(base64, 'base64'), 'pdf');
  }

  async saveScreenshot() {
    await this.ensure();
    const bytes = await this.active.page.screenshot({ type: 'png' });
    return this.savedFile(`${this.fileStem()}.png`, bytes, 'image');
  }

  downloadPath(id) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw Object.assign(new Error('not found'), { status: 404 });
    const record = this.store.data.downloads.find((d) => d.id === id);
    if (!record) throw Object.assign(new Error('not found'), { status: 404 });
    return { record, file: path.join(this.downloadsDir, id) };
  }

  async deleteDownload(id) {
    const { file } = this.downloadPath(id);
    await fs.rm(file, { force: true });
    this.store.data.downloads = this.store.data.downloads.filter((d) => d.id !== id);
    this.store.save();
    this.pushState();
  }
}
