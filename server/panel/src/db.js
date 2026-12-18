import crypto from 'node:crypto';
import { MongoClient } from 'mongodb';
import { config } from './config.js';

const RETRY_MS = 5000;
const AUDIT_DAYS = 365;

const client = new MongoClient(config.mongoUrl, { serverSelectionTimeoutMS: 10000 });
const key = crypto.createHash('sha256').update(config.secretKey).digest();
let database = null;

export async function connectDb() {
  for (;;) {
    try {
      await client.connect();
      database = client.db();
      await col('audit').createIndex({ date: 1 }, { expireAfterSeconds: AUDIT_DAYS * 24 * 60 * 60 });
      return;
    } catch (err) {
      // Nobody gets in without the accounts, so the panel waits instead of starting empty
      console.error('database unavailable, retrying:', err.name);
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  }
}

export const col = (name) => database.collection(name);

// Sensitive documents are encrypted here, so the database only ever holds ciphertext
export function seal(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}

export function unseal(box) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(box.tag, 'base64'));
  const plain = Buffer.concat([decipher.update(Buffer.from(box.data, 'base64')), decipher.final()]);
  return JSON.parse(plain.toString('utf8'));
}

export function inBackground(write) {
  write.catch((err) => console.error('database write failed:', err.message));
}
