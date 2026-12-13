export function fakeRedis() {
  const db = new Map();
  const get = (key, make) => db.get(key) ?? (db.set(key, make()), db.get(key));
  const copy = (v) => (v == null ? null : structuredClone(v));
  return {
    async set(key, value, options = {}) {
      if (options.nx && db.has(key)) return null;
      db.set(key, value);
      return 'OK';
    },
    async get(key) { return copy(db.get(key)); },
    async del(key) { db.delete(key); },
    async hset(key, obj) { Object.assign(get(key, () => ({})), structuredClone(obj)); },
    async hget(key, field) { return copy(db.get(key)?.[field]); },
    async hgetall(key) { return copy(db.get(key)); },
    async hdel(key, field) { delete db.get(key)?.[field]; },
    async sadd(key, ...members) { members.forEach((m) => get(key, () => new Set()).add(m)); },
    async scard(key) { return db.get(key)?.size || 0; },
    async smismember(key, members) { return members.map((m) => (db.get(key)?.has(m) ? 1 : 0)); },
    async lpush(key, ...values) { get(key, () => []).unshift(...values.reverse()); },
    async ltrim(key, start, end) { db.set(key, (db.get(key) || []).slice(start, end + 1)); },
    async lrange(key, start, end) { return copy((db.get(key) || []).slice(start, end + 1)); },
  };
}
