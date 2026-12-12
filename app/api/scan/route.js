import { after } from 'next/server';
import { admin, isCron } from '../../../lib/auth.js';
import { runScan } from '../../../lib/scan.js';

export const maxDuration = 300;
export const dynamic = 'force-dynamic';

// Dành cho cron: trả lời ngay rồi quét nền (cron-job.org chỉ chờ 30 giây)
export async function GET(request) {
  if (!isCron(request)) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  if (new URL(request.url).searchParams.has('wait')) return Response.json(await runScan());
  after(() => runScan().catch((error) => console.error(error)));
  return Response.json({ started: true }, { status: 202 });
}

// Nút "Quét ngay" trên trang quản lý
export const POST = admin(() => runScan());
