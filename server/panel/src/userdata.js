import { col, inBackground, seal, unseal } from './db.js';

const SAVE_DELAY_MS = 800;
const records = new Map();
const timers = new Map();

// The encrypted part of a user's document: browser data, GitHub access and apps
export async function loadPrivate() {
  for (const { _id, private: box } of await col('users').find({ private: { $exists: true } }, { projection: { private: 1 } }).toArray()) {
    records.set(_id, unseal(box));
  }
}

export function getPrivate(userId) {
  const id = String(userId);
  if (!records.has(id)) records.set(id, {});
  return records.get(id);
}

export const allPrivate = () => [...records.entries()];

export const forgetPrivate = (userId) => records.delete(String(userId));

function write(userId) {
  const id = String(userId);
  return col('users').updateOne({ _id: id }, { $set: { private: seal(getPrivate(id)) } }, { upsert: true });
}

export function savePrivate(userId, field, value) {
  const id = String(userId);
  getPrivate(id)[field] = value;
  clearTimeout(timers.get(id));
  timers.set(id, setTimeout(() => inBackground(write(id)), SAVE_DELAY_MS));
}

// For changes that must be on record before the caller carries on
export async function savePrivateNow(userId, field, value) {
  const id = String(userId);
  getPrivate(id)[field] = value;
  clearTimeout(timers.get(id));
  await write(id);
}
