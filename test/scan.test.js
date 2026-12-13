import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setRedis, getRedis as getRedisForTest } from '../lib/redis.js';
import { localStore } from '../lib/local-store.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addSite, addSeen, saveState, listRecent, listSites, getSite, removeSite, withLock, DEFAULT_URLS } from '../lib/store.js';
import { runScan, scanSite } from '../lib/scan.js';
import { detect, keyOf, parseListing } from '../lib/adapters.js';
import { fakeRedis } from './fake-redis.js';

let sent, routes, telegramDown;
process.env.TELEGRAM_BOT_TOKEN = 't';
process.env.TELEGRAM_CHAT_ID = '1';
process.env.MESSAGE_PAUSE_MS = '0';
process.env.PAGE_PAUSE_MS = '0';

globalThis.fetch = async (url, options) => {
  url = String(url);
  if (url.includes('api.telegram.org')) {
    if (telegramDown) return Response.json({ ok: false, description: 'down' }, { status: 500 });
    sent.push(JSON.parse(options.body));
    return Response.json({ ok: true });
  }
  const hit = Object.entries(routes).find(([part]) => url.includes(part) && !(part.endsWith('page=1') && /&page=1\d/.test(url)));
  if (!hit && /wc\/store.*&page=([2-9]|\d\d)/.test(url) && Object.keys(routes).some((k) => k.includes('page=1'))) return Response.json([]);
  return hit ? new Response(typeof hit[1] === 'string' ? hit[1] : JSON.stringify(hit[1])) : new Response('no', { status: 404 });
};

const woo = (...ids) => ids.map((id) => ({ permalink: `https://shop.test/product/p${id}/`, name: `Tee &amp; ${id}`, images: [{ src: `https://shop.test/${id}.jpg` }], prices: { price: '1999', currency_minor_unit: 2, currency_prefix: '$' } }));
const range = (from, to) => Array.from({ length: from - to + 1 }, (_, i) => from - i);
const text = () => sent.map((m) => m.text || m.caption);

async function setup() {
  const redis = fakeRedis();
  setRedis(redis);
  await redis.set('seeded', '1');
  return addSite({ url: 'https://shop.test/shop/' });
}

beforeEach(() => { sent = []; routes = {}; telegramDown = false; });

test('lần đầu chỉ lấy mốc, sau đó chỉ báo sản phẩm mới đúng một lần', async () => {
  const site = await setup();
  routes = { 'wc/store/v1/products?orderby=date&order=desc&per_page=100&page=1': woo(2, 1) };
  await runScan();
  assert.equal(sent.length, 1);
  assert.match(text()[0], /Đang theo dõi/);
  assert.equal((await getSite(site.id)).state.method, 'woo');

  await runScan();
  assert.equal(sent.length, 1);

  routes = { '&page=1': woo(3, 2, 1) };
  await runScan();
  await runScan();
  assert.equal(sent.length, 2);
  assert.match(sent[1].caption, /Tee &amp; 3/);
  assert.match(sent[1].caption, /\$19\.99/);
  assert.equal((await listRecent()).length, 1);
});

test('Telegram lỗi thì lượt sau gửi lại, không mất thông báo', async () => {
  await setup();
  routes = { '&page=1': woo(1) };
  await runScan();
  routes = { '&page=1': woo(2, 1) };
  telegramDown = true;
  const failed = await runScan();
  assert.equal(failed.results[0].ok, false);
  telegramDown = false;
  sent = [];
  await runScan();
  assert.equal(sent.length, 1);
});

test('đăng hàng loạt hơn một trang: gom thành một tin và không sót', async () => {
  await setup();
  routes = { '&page=1': woo(1) };
  await runScan();
  sent = [];
  routes = { '&page=1': woo(...range(151, 52)), '&page=2': woo(...range(51, 1)) };
  const out = await runScan();
  assert.equal(out.results[0].new, 150);
  assert.equal(sent.length, 1);
  assert.match(text()[0], /150 sản phẩm mới/);
});

test('web bị chặn: không xoá mốc, cảnh báo một lần sau 5 lần lỗi', async () => {
  const site = await setup();
  routes = { '&page=1': woo(1) };
  await runScan();
  sent = [];
  routes = {};
  for (let i = 0; i < 7; i++) await runScan();
  assert.equal(sent.length, 1);
  assert.match(text()[0], /Không đọc được/);
  assert.match((await getSite(site.id)).state.lastError, /404/);
  routes = { '&page=1': woo(1) };
  await runScan();
  assert.match(text()[1], /đọc lại được/);
  assert.equal(sent.length, 2);
});

test('không có API thì dùng sitemap, lấy tên và ảnh từ trang sản phẩm', async () => {
  await setup();
  const map = (...ids) => `<urlset>${['https://shop.test/shop/', ...ids.map((i) => `https://shop.test/custom-slug-${i}/`)].map((u) => `<url><loc>${u}</loc></url>`).join('')}</urlset>`;
  const index = '<sitemapindex><sitemap><loc>https://shop.test/product-sitemap.xml</loc></sitemap><sitemap><loc>https://shop.test/post-sitemap.xml</loc></sitemap></sitemapindex>';
  routes = { '/sitemap_index.xml': index, '/product-sitemap.xml': map(1) };
  await runScan();
  assert.equal((await listSites())[0].state.method, 'sitemap');
  sent = [];
  routes = { '/sitemap_index.xml': index, '/product-sitemap.xml': map(1, 2), '/custom-slug-2/': '<meta property="og:title" content="New Jersey"><meta property="og:image" content="https://shop.test/n.jpg">' };
  await runScan();
  assert.equal(sent.length, 1);
  assert.match(sent[0].caption, /New Jersey/);
  assert.equal(sent[0].photo, 'https://shop.test/n.jpg');
});

test('Shopify và HTML cũng đọc được', async () => {
  const site = { url: 'https://shop.test/catalog', linkPattern: '' };
  routes = { '/products.json': { products: [{ handle: 'a', title: 'A', variants: [{ price: '5.00' }], images: [] }] } };
  assert.equal((await detect(site)).method, 'shopify');
  routes = { '/catalog': '<a href="/catalog/item-1"><img alt="One" src="/1.png"></a><a href="/catalog/item-1">Add to cart</a><a href="/about">x</a><a href="https://other.test/product/z">z</a>' };
  const out = await detect(site);
  assert.equal(out.method, 'html');
  assert.deepEqual(out.items.map((p) => [p.title, p.url]), [['One', 'https://shop.test/catalog/item-1']]);
});

test('mẫu link tuỳ chỉnh và khoá chống trùng URL', () => {
  const { items } = parseListing('<a href="/x/abc">Abc</a><a href="/product/q">q</a>', 'https://shop.test/shop/', { url: 'https://shop.test/shop/', linkPattern: '/x/' });
  assert.equal(items.length, 1);
  assert.equal(keyOf('https://www.a.com/product/x/?utm=1#t'), keyOf('https://a.com/product/x'));
  assert.notEqual(keyOf('https://a.com/?product=1'), keyOf('https://a.com/?product=2'));
});

test('danh sách mặc định, xoá, và khoá chống quét chồng', async () => {
  setRedis(fakeRedis());
  const sites = await listSites();
  assert.equal(sites.length, DEFAULT_URLS.length);
  await removeSite(sites[0].id);
  assert.equal((await listSites()).length, DEFAULT_URLS.length - 1);
  await withLock(async () => assert.ok((await withLock(async () => 1)).skipped));
});

test('chạy local không có Redis: dữ liệu lưu vào file và vẫn còn sau khi mở lại', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'pm-')), 'db.json');
  setRedis(localStore(file));
  await getRedisForTest().set('seeded', '1');
  await addSite({ url: 'https://shop.test/shop/' });
  routes = { '&page=1': woo(1) };
  await runScan();
  setRedis(localStore(file));
  routes = { '&page=1': woo(2, 1) };
  const out = await runScan();
  assert.equal(out.results[0].new, 1);
  assert.equal((await listRecent()).length, 1);
});

const pagedShop = (pages) => Object.fromEntries(pages.map((ids, i) => [`&page=${i + 1}`, woo(...ids)]));
const catalog = Array.from({ length: 12 }, (_, p) => range(1200 - p * 100, 1101 - p * 100));

test('lấy mốc đọc hết mọi trang, không dừng ở 300', async () => {
  const site = await setup();
  routes = pagedShop(catalog);
  await runScan();
  const { state } = await getSite(site.id);
  assert.equal(state.total, 1200);
  assert.equal(state.full, true);
  assert.equal(sent.length, 1);
  assert.match(text()[0], /1200 sản phẩm/);
});

test('web lớn: hết giờ thì lượt sau đọc tiếp, xong mới báo', async () => {
  const site = await setup();
  routes = pagedShop(catalog);
  await scanSite(await getSite(site.id), 0);
  await scanSite(await getSite(site.id), 0);
  assert.equal((await getSite(site.id)).state.total, 200);
  assert.equal(sent.length, 0);
  await runScan();
  assert.equal((await getSite(site.id)).state.total, 1200);
  assert.equal(sent.length, 1);
});

test('bản đã deploy (mới lấy mốc một phần) tự đọc nốt, không báo hàng cũ là mới', async () => {
  const site = await setup();
  await saveState(site.id, { method: 'woo', baselineAt: '2026-12-12T00:00:00Z', total: 100 });
  await addSeen(site.id, catalog[0].map((i) => `shop.test/product/p${i}`));
  routes = pagedShop(catalog.slice(0, 3));
  await runScan();
  await runScan();
  assert.equal((await getSite(site.id)).state.total, 300);
  assert.equal(sent.length, 1);
  assert.equal((await listRecent()).length, 0);
});

test('HTML: theo link trang sau đến trang cuối, quá 10 trang', async () => {
  const site = await setup();
  const page = (n) => `<a href="/product/h${n}">H${n}</a>${n < 25 ? `<a class="next" href="/shop/page/${n + 1}/">next</a>` : ''}`;
  routes = Object.fromEntries([...range(25, 2).map((n) => [`/shop/page/${n}/`, page(n)]), ['/shop/?orderby=date', page(1)]]);
  await runScan();
  assert.equal((await getSite(site.id)).state.total, 25);
});

// Giống 2ezeapparel/teeminder: 12 sản phẩm một trang, link đánh số, không có class "next"
const numbered = (total) => {
  const last = Math.ceil(total / 12);
  const page = (n) => {
    const ids = Array.from({ length: n < last ? 12 : total - 12 * (last - 1) }, (_, i) => (n - 1) * 12 + i);
    const links = ids.map((i) => `<a href="https://shop.test/products/item-${i}/"><img alt="I${i}"></a>`).join('');
    const pager = [1, n + 1, last].filter((p) => p !== n && p <= last).map((p) => `<a class="page-numbers" href="https://shop.test/shop/${p > 1 ? `page/${p}/` : ''}">${p}</a>`).join('');
    const from = (n - 1) * 12 + 1;
    return `<p>Showing ${from}&ndash;${from + ids.length - 1} of ${total} results</p>${links}${pager}`;
  };
  return Object.fromEntries([...range(last, 2).map((n) => [`/shop/page/${n}/`, page(n)]), ['/shop/?orderby=date', page(1)]]);
};

test('phân trang đánh số: đọc đủ 714 sản phẩm', async () => {
  const site = await setup();
  routes = numbered(714);
  await runScan();
  const { state } = await getSite(site.id);
  assert.equal(state.total, 714);
  assert.equal(state.expected, 714);
});

test('API chỉ trả 10 sản phẩm: tự chuyển sang đọc trang shop, không báo hàng cũ', async () => {
  const site = await setup();
  await saveState(site.id, { method: 'woo', full: true, total: 10, baselineAt: '2026-12-13T00:00:00Z' });
  await addSeen(site.id, range(9, 0).map((i) => `shop.test/products/item-${i}`));
  routes = { ...numbered(186), '&page=1': range(9, 0).map((i) => ({ permalink: `https://shop.test/products/item-${i}/` })) };
  await runScan();
  await runScan();
  const { state } = await getSite(site.id);
  assert.equal(state.method, 'html');
  assert.equal(state.total, 186);
  assert.equal(sent.length, 1);
  assert.equal((await listRecent()).length, 0);
});
