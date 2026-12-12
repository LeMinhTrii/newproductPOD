import { admin } from '../../../../lib/auth.js';
import { METHOD_LABELS, detect } from '../../../../lib/adapters.js';
import { getSite, removeSite, resetSite, updateSite } from '../../../../lib/store.js';
import { runScan } from '../../../../lib/scan.js';

export const maxDuration = 300;
export const dynamic = 'force-dynamic';

export const PATCH = admin(async (request, { params }) => ({ site: await updateSite((await params).id, await request.json()) }));

export const DELETE = admin(async (request, { params }) => {
  await removeSite((await params).id);
  return { ok: true };
});

export const POST = admin(async (request, { params }) => {
  const { id } = await params;
  const { action } = await request.json();
  const site = await getSite(id);
  if (!site) throw new Error('Không tìm thấy website');
  if (action === 'preview') {
    // Chỉ đọc thử, không lưu gì, không gửi Telegram
    const { method, items } = await detect(site);
    return { method: METHOD_LABELS[method], count: items.length, sample: items.slice(0, 5) };
  }
  if (action === 'reset') await resetSite(id);
  return runScan({ onlyId: id });
});
