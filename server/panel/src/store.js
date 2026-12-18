import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { getPrivate, savePrivate } from './userdata.js';

const MAX_HISTORY = 5000;

const defaults = {
  bookmarks: [],
  history: [],
  downloads: [],
  session: [],
  settings: { searchEngine: 'duckduckgo', quality: 'auto', homepage: '', size: null },
};

class BrowserStore {
  constructor(id) {
    this.id = id;
    const saved = getPrivate(id).browser;
    this.data = saved
      ? { ...defaults, ...saved, settings: { ...defaults.settings, ...saved.settings } }
      : structuredClone(defaults);
  }

  save() {
    savePrivate(this.id, 'browser', this.data);
  }

  addHistory(url, title) {
    const last = this.data.history[0];
    if (last?.url === url) {
      last.title = title || last.title;
      last.at = Date.now();
    } else {
      this.data.history.unshift({ url, title, at: Date.now() });
      if (this.data.history.length > MAX_HISTORY) this.data.history.length = MAX_HISTORY;
    }
    this.save();
  }

  // Ranks by how often and how recently a URL was opened, like an address bar
  suggest(query, limit = 7) {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const seen = new Map();
    for (const b of this.data.bookmarks) {
      if (b.url.toLowerCase().includes(q) || b.title?.toLowerCase().includes(q)) {
        seen.set(b.url, { url: b.url, title: b.title, bookmarked: true, score: 1000 });
      }
    }
    for (const h of this.data.history) {
      const url = h.url.toLowerCase();
      const host = url.replace(/^https?:\/\/(www\.)?/, '');
      if (!url.includes(q) && !h.title?.toLowerCase().includes(q)) continue;
      const entry = seen.get(h.url) ?? { url: h.url, title: h.title, score: 0 };
      entry.score += host.startsWith(q) ? 30 : 10;
      entry.title ||= h.title;
      seen.set(h.url, entry);
    }
    return [...seen.values()].sort((a, b) => b.score - a.score).slice(0, limit);
  }

  topSites(limit = 8) {
    const counts = new Map();
    for (const h of this.data.history) {
      let origin;
      try {
        origin = new URL(h.url).origin;
      } catch {
        continue;
      }
      const entry = counts.get(origin) ?? { url: h.url, title: h.title, count: 0 };
      entry.count += 1;
      counts.set(origin, entry);
    }
    return [...counts.values()].sort((a, b) => b.count - a.count).slice(0, limit);
  }
}

export function userDir(userId) {
  if (!/^\d+$/.test(String(userId))) throw new Error('bad user id');
  return path.join(config.dataDir, 'users', String(userId));
}

export function openStore(userId) {
  fs.mkdirSync(userDir(userId), { recursive: true, mode: 0o700 });
  return new BrowserStore(String(userId));
}
