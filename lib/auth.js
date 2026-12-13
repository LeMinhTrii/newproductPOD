import { createHash, timingSafeEqual } from 'node:crypto';

const hash = (text) => createHash('sha256').update(String(text)).digest();
const same = (a, b) => Boolean(b) && timingSafeEqual(hash(a), hash(b));

export function isAdmin(request) {
  const header = request.headers.get('x-admin-password');
  if (!header) return false;
  return same(decodeURIComponent(header), process.env.ADMIN_PASSWORD);
}

export function isCron(request) {
  const bearer = (request.headers.get('authorization') || '').replace(/^Bearer /, '');
  const key = new URL(request.url).searchParams.get('key') || '';
  return same(bearer || key, process.env.CRON_SECRET);
}

/** Bọc route: kiểm tra mật khẩu và trả lỗi dạng JSON */
export function admin(handler) {
  return async (request, context) => {
    if (!process.env.ADMIN_PASSWORD) return Response.json({ error: 'Chưa đặt biến ADMIN_PASSWORD trên Vercel' }, { status: 500 });
    if (!isAdmin(request)) return Response.json({ error: 'Sai mật khẩu' }, { status: 401 });
    try {
      return Response.json(await handler(request, context));
    } catch (error) {
      return Response.json({ error: error.message }, { status: 400 });
    }
  };
}
