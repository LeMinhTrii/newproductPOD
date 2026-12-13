import { randomUUID } from 'node:crypto';
import { getRedis } from './redis.js';

export const DEFAULT_URLS = [
  'https://2ezeapparel.com/shop/',
  'https://www.mprclothingco.com/shop/',
  'https://fanzonethreads.com/shop/',
  'https://alfirindesignstudio.com/catalog',
  'https://teeminder.com/shop/',
  'https://frenzyjerseycustom.com/shop/',
  'https://naholidaymerch.com/shop/',
];

export function parseSiteUrl(input) {
  let text = String(input || '').trim();
  if (!text) throw new Error('Thiếu URL');
  if (!/^https?:\/\//i.test(text)) text = `https://${text}`;
  const url = new URL(text);
  if (!url.hostname.includes('.')) throw new Error('URL không hợp lệ');
  return url.href;
}

const nameOf = (url) => new URL(url).hostname.replace(/^www\./, '');

export async function listSites() {
  const redis = getRedis();
  // Lần chạy đầu tiên: nạp sẵn danh sách mặc định (id cố định nên chạy trùng cũng không nhân đôi)
  if (await redis.set('seeded', '1', { nx: true })) {
    const seed = {};
    DEFAULT_URLS.forEach((url, i) => {
      const id = `default-${i + 1}`;
      seed[id] = { id, url, name: nameOf(url), enabled: true, linkPattern: '' };
    });
    await redis.hset('sites', seed);
  }
  const [sites, states] = await Promise.all([redis.hgetall('sites'), redis.hgetall('state')]);
  return Object.values(sites || {})
    .map((site) => ({ ...site, state: states?.[site.id] || {} }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function getSite(id) {
  const redis = getRedis();
  const site = await redis.hget('sites', id);
  if (!site) return null;
  return { ...site, state: (await redis.hget('state', id)) || {} };
}

export async function addSite({ url, linkPattern = '' }) {
  const href = parseSiteUrl(url);
  const existing = await listSites();
  if (existing.some((s) => s.url.replace(/\/$/, '') === href.replace(/\/$/, ''))) {
    throw new Error('Website này đã có trong danh sách');
  }
  const site = { id: randomUUID().slice(0, 8), url: href, name: nameOf(href), enabled: true, linkPattern: String(linkPattern).trim() };
  await getRedis().hset('sites', { [site.id]: site });
  return site;
}

export async function updateSite(id, patch) {
  const site = await getSite(id);
  if (!site) throw new Error('Không tìm thấy website');
  const { state, ...config } = site;
  if (typeof patch.enabled === 'boolean') config.enabled = patch.enabled;
  if (typeof patch.linkPattern === 'string') config.linkPattern = patch.linkPattern.trim();
  await getRedis().hset('sites', { [id]: config });
  // Đổi cách lọc link thì phải lấy mốc lại, nếu không sẽ báo nhầm hàng loạt
  if (typeof patch.linkPattern === 'string' && config.linkPattern !== site.linkPattern) await resetSite(id);
  return config;
}

export async function removeSite(id) {
  const redis = getRedis();
  await Promise.all([redis.hdel('sites', id), redis.hdel('state', id), redis.del(`seen:${id}`)]);
}

export async function resetSite(id) {
  const redis = getRedis();
  await Promise.all([redis.hdel('state', id), redis.del(`seen:${id}`)]);
}

export async function saveState(id, state) {
  const redis = getRedis();
  // Website có thể vừa bị xoá trong lúc đang quét
  if (await redis.hget('sites', id)) await redis.hset('state', { [id]: state });
}

export async function addSeen(id, keys) {
  for (let i = 0; i < keys.length; i += 500) {
    await getRedis().sadd(`seen:${id}`, ...keys.slice(i, i + 500));
  }
}

export async function countSeen(id) {
  return getRedis().scard(`seen:${id}`);
}

export async function filterUnseen(id, items) {
  const unseen = [];
  for (let i = 0; i < items.length; i += 500) {
    const chunk = items.slice(i, i + 500);
    const flags = await getRedis().smismember(`seen:${id}`, chunk.map((p) => p.key));
    chunk.forEach((item, j) => {
      if (!Number(flags[j])) unseen.push(item);
    });
  }
  return unseen;
}

export async function addRecent(entries) {
  if (!entries.length) return;
  const redis = getRedis();
  await redis.lpush('recent', ...entries);
  await redis.ltrim('recent', 0, 99);
}

export async function listRecent() {
  return (await getRedis().lrange('recent', 0, 49)) || [];
}

export async function withLock(fn) {
  const redis = getRedis();
  const token = randomUUID();
  if (!(await redis.set('lock', token, { nx: true, ex: 300 }))) return { skipped: 'Đang có một lượt quét khác chạy' };
  try {
    return await fn();
  } finally {
    if ((await redis.get('lock')) === token) await redis.del('lock');
  }
}
