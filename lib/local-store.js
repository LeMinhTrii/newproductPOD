// Chỉ dùng khi chạy trên máy: lưu dữ liệu vào file thay cho Redis
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export function localStore(file = resolve(/* turbopackIgnore: true */ process.cwd(), '.data/local.json')) {
  const read = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {});
  const write = (db) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(db));
  };
  const change = (fn) => {
    const db = read();
    const result = fn(db);
    write(db);
    return result;
  };
  const alive = (db, key) => !db.expires?.[key] || db.expires[key] > Date.now();
  const value = (key) => {
    const db = read();
    return alive(db, key) ? (db[key] ?? null) : null;
  };

  return {
    async set(key, val, { nx, ex } = {}) {
      return change((db) => {
        if (nx && key in db && alive(db, key)) return null;
        db[key] = val;
        db.expires ||= {};
        if (ex) db.expires[key] = Date.now() + ex * 1000;
        else delete db.expires[key];
        return 'OK';
      });
    },
    async get(key) { return value(key); },
    async del(key) { change((db) => { delete db[key]; }); },
    async hset(key, obj) { change((db) => { db[key] = { ...db[key], ...obj }; }); },
    async hget(key, field) { return value(key)?.[field] ?? null; },
    async hgetall(key) { return value(key); },
    async hdel(key, field) { change((db) => { delete db[key]?.[field]; }); },
    async sadd(key, ...members) { change((db) => { db[key] = [...new Set([...(db[key] || []), ...members])]; }); },
    async scard(key) { return (value(key) || []).length; },
    async smismember(key, members) {
      const set = new Set(value(key) || []);
      return members.map((m) => (set.has(m) ? 1 : 0));
    },
    async lpush(key, ...values) { change((db) => { db[key] = [...values.reverse(), ...(db[key] || [])]; }); },
    async ltrim(key, start, end) { change((db) => { db[key] = (db[key] || []).slice(start, end + 1); }); },
    async lrange(key, start, end) { return (value(key) || []).slice(start, end + 1); },
  };
}
