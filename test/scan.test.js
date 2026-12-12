import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setRedis, getRedis as getRedisForTest } from '../lib/redis.js';
import { localStore } from '../lib/local-store.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addSite, listRecent, listSites, getSite, removeSite, withLock, DEFAULT_URLS } from '../lib/store.js';
import { runScan } from '../lib/scan.js';
import { detect, keyOf, parseListing } from '../lib/adapters.js';
import { fakeRedis } from './fake-redis.js';

let sent, routes, telegramDown;
process.env.TELEGRAM_BOT_TOKEN = 't';
process.env.TELEGRAM_CHAT_ID = '1';
process.env.MESSAGE_PAUSE_MS = '0';

globalThis.fetch = async (url, options) => {
  url = String(url);
  if (url.includes('api.telegram.org')) {
    if (telegramDown) return Response.json({ ok: false, description: 'down' }, { status: 500 });
    sent.push(JSON.parse(options.body));
    return Response.json({ ok: true });
  }
  const hit = Object.entries(routes).find(([part]) => url.includes(part));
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
  assert.match(text()[0], /Bắt đầu theo dõi/);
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
