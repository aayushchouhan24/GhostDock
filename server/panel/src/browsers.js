import { RemoteBrowser } from './browser.js';

const TITLE_POLL_MS = 2500;
const LOCK_POLL_MS = 250;
const IDLE_CHECK_MS = 60 * 1000;

const instances = new Map();

// One Chrome process, with a private browser profile for each user
export function forUser(user) {
  let browser = instances.get(user.id);
  if (!browser || browser.isAdmin !== (user.role === 'admin')) {
    browser = new RemoteBrowser(user);
    instances.set(user.id, browser);
  }
  return browser;
}

export async function closeFor(userId) {
  const browser = instances.get(userId);
  if (!browser) return;
  instances.delete(userId);
  await browser.release().catch(() => {});
}

function everyBrowser(interval, method) {
  setInterval(() => {
    for (const browser of instances.values()) browser[method]().catch(() => {});
  }, interval);
}

everyBrowser(TITLE_POLL_MS, 'pollTitles');
everyBrowser(LOCK_POLL_MS, 'pollLock');
everyBrowser(IDLE_CHECK_MS, 'tidy');
