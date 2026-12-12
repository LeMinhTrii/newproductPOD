import { admin } from '../../../lib/auth.js';
import { addSite, listRecent, listSites } from '../../../lib/store.js';

export const dynamic = 'force-dynamic';

export const GET = admin(async () => ({ sites: await listSites(), recent: await listRecent() }));
export const POST = admin(async (request) => ({ site: await addSite(await request.json()) }));
