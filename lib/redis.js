import { Redis } from '@upstash/redis';
import { localStore } from './local-store.js';

let client;

export function getRedis() {
  if (client) return client;
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    // Trên máy cá nhân thì dùng file .data/local.json
    if (!process.env.VERCEL) return (client = localStore());
    throw new Error('Chưa kết nối Redis: hãy thêm Upstash Redis trong tab Storage của Vercel rồi Redeploy.');
  }
  client = new Redis({ url, token });
  return client;
}

/** Chỉ dùng cho test */
export function setRedis(fake) {
  client = fake;
}
