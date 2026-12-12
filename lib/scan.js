import { METHODS, METHOD_LABELS, dedupe, detect, enrich } from './adapters.js';
import { sendProduct, sendSummary, sendText, escapeHtml } from './telegram.js';
import { addRecent, addSeen, filterUnseen, listSites, saveState, withLock } from './store.js';

const BASELINE_PAGES = 3;
const MAX_PAGES = 5;
const MAX_SINGLE_MESSAGES = 10;
const ALERT_AFTER_FAILS = 5;
const PAUSE_MS = () => Number(process.env.MESSAGE_PAUSE_MS ?? 1100);

/** Telegram lỗi không được làm hỏng lượt quét */
const notify = (text) => sendText(text).catch((error) => console.error(error.message));

async function baseline(site) {
  const { method, items } = await detect(site);
  const all = [...items];
  for (let page = 2; page <= BASELINE_PAGES; page++) {
    const more = await METHODS[method](site, page).catch(() => []);
    if (!more.length) break;
    all.push(...more);
  }
  const unique = dedupe(all);
  await addSeen(site.id, unique.map((p) => p.key));
  await notify(
    `👀 Bắt đầu theo dõi <b>${escapeHtml(site.name)}</b>\nĐã ghi nhận ${unique.length} sản phẩm hiện có (${METHOD_LABELS[method]}). Từ giờ có sản phẩm mới sẽ báo.`,
  );
  return { method, baselineAt: new Date().toISOString(), total: unique.length, found: [] };
}

async function findNew(site) {
  const fetchPage = METHODS[site.state.method];
  const fresh = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    let items;
    try {
      items = await fetchPage(site, page);
    } catch (error) {
      if (page === 1) throw error;
      break;
    }
    if (page === 1 && !items.length) throw new Error('Không còn thấy sản phẩm nào (web đổi giao diện hoặc chặn truy cập?)');
    if (!items.length) break;
    const unseen = await filterUnseen(site.id, items);
    fresh.push(...unseen);
    // Chỉ lật trang tiếp khi cả trang đều mới (đăng hàng loạt)
    if (unseen.length < items.length) break;
  }
  return dedupe(fresh);
}

async function announce(site, fresh) {
  const sent = [];
  const remember = async (products) => {
    await addSeen(site.id, products.map((p) => p.key));
    const at = new Date().toISOString();
    await addRecent(products.map((p) => ({ site: site.name, title: p.title || p.url, url: p.url, image: p.image, at })));
    sent.push(...products);
  };
  // Chỉ đánh dấu "đã thấy" sau khi gửi thành công, lỗi thì lượt sau gửi lại
  if (fresh.length > MAX_SINGLE_MESSAGES) {
    await sendSummary(site.name, fresh);
    await remember(fresh);
  } else {
    // Nguồn xếp mới nhất trước, gửi ngược lại để tin mới nhất nằm cuối chat
    for (const product of [...fresh].reverse()) {
      const full = await enrich(product);
      await sendProduct(site.name, full);
      await remember([full]);
      if (PAUSE_MS()) await new Promise((resolve) => setTimeout(resolve, PAUSE_MS()));
    }
  }
  return sent;
}

export async function scanSite(site) {
  const state = { ...site.state };
  const now = new Date().toISOString();
  try {
    let found = [];
    if (!state.method) {
      Object.assign(state, await baseline(site));
    } else {
      found = await announce(site, await findNew(site));
      state.total = (state.total || 0) + found.length;
      if (found.length) state.lastNewAt = now;
    }
    if ((state.failCount || 0) >= ALERT_AFTER_FAILS) await notify(`✅ <b>${escapeHtml(site.name)}</b> đã đọc lại được.`);
    Object.assign(state, { lastCheckedAt: now, lastError: '', failCount: 0 });
    delete state.found;
    await saveState(site.id, state);
    return { id: site.id, name: site.name, ok: true, method: state.method, new: found.length };
  } catch (error) {
    Object.assign(state, { lastCheckedAt: now, lastError: error.message, failCount: (state.failCount || 0) + 1 });
    delete state.found;
    await saveState(site.id, state);
    if (state.failCount === ALERT_AFTER_FAILS) {
      await notify(`⚠️ Không đọc được <b>${escapeHtml(site.name)}</b> ${ALERT_AFTER_FAILS} lần liên tiếp:\n${escapeHtml(error.message.slice(0, 500))}`);
    }
    return { id: site.id, name: site.name, ok: false, error: error.message };
  }
}

/** Quét tất cả (hoặc một) website. Web lâu chưa quét được ưu tiên trước. */
export function runScan({ onlyId, budgetMs = 220_000, concurrency = 4 } = {}) {
  return withLock(async () => {
    const started = Date.now();
    const queue = (await listSites())
      .filter((s) => (onlyId ? s.id === onlyId : s.enabled))
      .sort((a, b) => (a.state.lastCheckedAt || '').localeCompare(b.state.lastCheckedAt || ''));
    const results = [];
    const worker = async () => {
      while (queue.length && Date.now() - started < budgetMs) {
        results.push(await scanSite(queue.shift()));
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
    return { results, leftForNextRun: queue.length };
  });
}
