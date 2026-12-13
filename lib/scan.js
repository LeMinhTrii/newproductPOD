import { METHODS, METHOD_LABELS, dedupe, detect, enrich, expectedCount, readChunk } from './adapters.js';
import { sendProduct, sendSummary, sendText, escapeHtml } from './telegram.js';
import { addRecent, addSeen, countSeen, filterUnseen, listSites, saveState, withLock } from './store.js';

// Thời gian tối đa mỗi lượt dành cho việc đọc toàn bộ một website
const BASELINE_SLICE_MS = 100_000;
const MAX_PAGE_FAILS = 3;
// Tăng số này khi sửa cách đọc: web đã theo dõi sẽ tự đọc lại toàn bộ (không báo hàng cũ)
const READ_VERSION = 2;
const MAX_PAGES = 5;
const MAX_SINGLE_MESSAGES = 10;
const ALERT_AFTER_FAILS = 5;
const PAUSE_MS = () => Number(process.env.MESSAGE_PAUSE_MS ?? 1100);
const PAGE_PAUSE_MS = () => Number(process.env.PAGE_PAUSE_MS ?? 300);

/** Telegram lỗi không được làm hỏng lượt quét */
const notify = (text) => sendText(text).catch((error) => console.error(error.message));

/**
 * Đọc TOÀN BỘ sản phẩm đang có. Hết giờ thì dừng, lượt sau đọc tiếp từ state.cursor.
 * Ghi tiến độ thẳng vào state để lỗi giữa chừng cũng không mất.
 */
async function baseline(site, state, deadline) {
  if (!state.method) state.method = (await detect(site)).method;
  while (true) {
    let chunk;
    try {
      chunk = await readChunk(site, state.method, state.cursor);
      state.pageFails = 0;
    } catch (error) {
      state.pageFails = (state.pageFails || 0) + 1;
      // Một trang sâu hỏng mãi thì chốt với phần đã đọc, để còn theo dõi hàng mới
      if (!state.cursor || state.pageFails < MAX_PAGE_FAILS) throw error;
      state.partial = true;
      break;
    }
    const keys = chunk.items.map((p) => p.key);
    let next = chunk.next;
    // Web lờ tham số trang và trả lại y hệt trang trước thì dừng
    const signature = `${keys.length}|${keys[0]}|${keys.at(-1)}`;
    if (!keys.length || signature === state.signature) next = null;
    else {
      state.signature = signature;
      await addSeen(site.id, keys);
      state.total = await countSeen(site.id);
      state.cursor = next;
    }
    if (!next) {
      // Đối chiếu với con số web công bố; thiếu nhiều thì chuyển sang đọc lần lượt các trang shop
      state.expected = await expectedCount(site);
      if (state.method === 'html' || (state.total || 0) >= state.expected * 0.9) break;
      state.method = 'html';
      delete state.cursor;
      delete state.signature;
    }
    if (Date.now() >= deadline) return false;
    if (PAGE_PAUSE_MS()) await new Promise((resolve) => setTimeout(resolve, PAGE_PAUSE_MS()));
  }
  state.full = true;
  state.baselineAt ||= new Date().toISOString();
  delete state.cursor;
  delete state.signature;
  delete state.pageFails;
  await notify(
    `👀 Đang theo dõi <b>${escapeHtml(site.name)}</b>\nĐã ghi nhận ${state.total || 0} sản phẩm hiện có${state.expected ? ` (web ghi ${state.expected})` : ''} (${METHOD_LABELS[state.method]})${state.partial ? ', một số trang cũ không đọc được' : ''}. Từ giờ có sản phẩm mới sẽ báo.`,
  );
  return true;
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

export async function scanSite(site, deadline = Date.now() + BASELINE_SLICE_MS) {
  const state = { ...site.state };
  const now = new Date().toISOString();
  try {
    let found = [];
    if (state.readVersion !== READ_VERSION) {
      Object.assign(state, { readVersion: READ_VERSION, full: false, partial: false });
      delete state.cursor;
      delete state.signature;
    }
    let reading = false;
    if (!state.full) {
      reading = !(await baseline(site, state, Math.min(deadline, Date.now() + BASELINE_SLICE_MS)));
    } else {
      found = await announce(site, await findNew(site));
      state.total = (state.total || 0) + found.length;
      if (found.length) state.lastNewAt = now;
    }
    if ((state.failCount || 0) >= ALERT_AFTER_FAILS) await notify(`✅ <b>${escapeHtml(site.name)}</b> đã đọc lại được.`);
    Object.assign(state, { lastCheckedAt: now, lastError: '', failCount: 0 });
    await saveState(site.id, state);
    return { id: site.id, name: site.name, ok: true, method: state.method, new: found.length, reading, total: state.total || 0 };
  } catch (error) {
    Object.assign(state, { lastCheckedAt: now, lastError: error.message, failCount: (state.failCount || 0) + 1 });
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
        results.push(await scanSite(queue.shift(), started + budgetMs));
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
    return { results, leftForNextRun: queue.length };
  });
}
