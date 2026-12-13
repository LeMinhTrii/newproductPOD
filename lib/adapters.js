// Mỗi "cách lấy" là một hàm (site, trang) -> [{ key, url, title, image, price }]
import * as cheerio from 'cheerio';
import { getJson, getText } from './http.js';

const PRODUCT_PATH = /\/(product|products|item|items|listing|listings|catalog|design|designs|p)\/[^/]+\/?$/i;
const SHOP_CHILD_PATH = /\/shop\/(?!page\/?$)[^/]+\/?$/i;
const NOT_PRODUCT = /\/(product-category|product-tag|category|categories|tag|collections?\/?$|cart|checkout|my-account|page\/\d+)(\/|$)/i;

export function keyOf(href) {
  const url = new URL(href);
  const keep = ['product', 'p', 'id', 'product_id']
    .filter((name) => url.searchParams.has(name))
    .map((name) => `${name}=${url.searchParams.get(name)}`)
    .join('&');
  const path = url.pathname.replace(/\/+$/, '');
  return `${url.hostname.replace(/^www\./, '')}${path}${keep ? `?${keep}` : ''}`;
}

export function decodeEntities(text = '') {
  return cheerio.load(`<i>${String(text).replace(/</g, '&lt;')}</i>`)('i').text().trim();
}

const item = (url, title = '', image = '', price = '') => ({
  key: keyOf(url),
  url,
  title: decodeEntities(title),
  image: image || '',
  price: price || '',
});

const originOf = (site) => new URL(site.url).origin;

/* ---------- WooCommerce Store API ---------- */
async function woo(site, page) {
  const data = await getJson(
    `${originOf(site)}/wp-json/wc/store/v1/products?orderby=date&order=desc&per_page=100&page=${page}`,
  );
  if (!Array.isArray(data)) return [];
  return data.map((p) => {
    const prices = p.prices || {};
    const unit = prices.currency_minor_unit ?? 2;
    const price = prices.price
      ? `${decodeEntities(prices.currency_prefix || '')}${(Number(prices.price) / 10 ** unit).toFixed(unit)}${decodeEntities(prices.currency_suffix || '')}`
      : '';
    return item(p.permalink, p.name, p.images?.[0]?.src, price);
  });
}

/* ---------- Shopify ---------- */
async function shopify(site, page) {
  const data = await getJson(`${originOf(site)}/products.json?limit=250&page=${page}`);
  return (data.products || []).map((p) =>
    item(`${originOf(site)}/products/${p.handle}`, p.title, p.images?.[0]?.src, p.variants?.[0]?.price),
  );
}

/* ---------- WordPress REST (khi Store API bị tắt) ---------- */
async function wordpress(site, page) {
  const data = await getJson(`${originOf(site)}/wp-json/wp/v2/product?orderby=date&order=desc&per_page=100&page=${page}`);
  if (!Array.isArray(data)) return [];
  return data.map((p) => item(p.link, p.title?.rendered));
}

/* ---------- Sitemap ---------- */
const locOf = (block, tag = 'loc') => {
  const m = block.match(new RegExp(`<${tag}>\\s*(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?\\s*</${tag}>`, 'i'));
  return m ? m[1].trim().replace(/&amp;/g, '&') : '';
};

function matches(href, site) {
  const url = new URL(href);
  if (url.hostname.replace(/^www\./, '') !== new URL(site.url).hostname.replace(/^www\./, '')) return false;
  if (site.linkPattern) return href.includes(site.linkPattern) && keyOf(href) !== keyOf(site.url);
  return !NOT_PRODUCT.test(url.pathname) && PRODUCT_PATH.test(url.pathname);
}

async function readSitemap(site, url, budget, depth = 0) {
  if (budget.left-- <= 0) return [];
  const xml = await getText(url);
  if (/<sitemapindex/i.test(xml)) {
    if (depth > 2) return [];
    const children = (xml.match(/<sitemap>[\s\S]*?<\/sitemap>/gi) || []).map((b) => locOf(b)).filter(Boolean);
    const productOnes = children.filter((c) => /product(?!.*(cat|tag|brand|attr|taxonom))/i.test(new URL(c).pathname));
    const found = [];
    // Lỗi ở một sitemap con sẽ làm hỏng cả lượt: thà báo lỗi còn hơn lấy thiếu
    for (const child of productOnes.length ? productOnes : children) {
      found.push(...(await readSitemap(site, child, budget, depth + 1)));
    }
    return found;
  }
  const isProductMap = /product(?!.*(cat|tag|brand|attr|taxonom))/i.test(new URL(url).pathname);
  return (xml.match(/<url>[\s\S]*?<\/url>/gi) || []).flatMap((block) => {
    const loc = locOf(block);
    if (!loc) return [];
    const path = new URL(loc).pathname.replace(/\/+$/, '');
    const isArchive = path === '' || path === '/shop' || keyOf(loc) === keyOf(site.url);
    const ok = isProductMap && !site.linkPattern ? !isArchive : matches(loc, site);
    return ok ? [item(loc, '', locOf(block, 'image:loc'))] : [];
  });
}

async function sitemap(site, page) {
  if (page > 1) return [];
  const origin = originOf(site);
  let fromRobots = [];
  try {
    const robots = await getText(`${origin}/robots.txt`);
    fromRobots = [...robots.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map((m) => m[1]);
  } catch {
    // không có robots.txt cũng không sao
  }
  const candidates = [...new Set([...fromRobots, `${origin}/sitemap_index.xml`, `${origin}/wp-sitemap.xml`, `${origin}/sitemap.xml`])];
  let lastError;
  for (const candidate of candidates) {
    try {
      const found = await readSitemap(site, candidate, { left: 300 });
      if (found.length) return dedupe(found);
    } catch (error) {
      lastError = error;
    }
  }
  if (lastError) throw lastError;
  return [];
}

/* ---------- Đọc trực tiếp HTML trang shop ---------- */
export function parseListing(html, pageUrl, site) {
  const $ = cheerio.load(html);
  const links = [];
  $('a[href]').each((_, a) => {
    let href;
    try {
      href = new URL($(a).attr('href'), pageUrl);
    } catch {
      return;
    }
    href.hash = '';
    if (/add-to-cart/.test(href.search)) return;
    links.push({ href: href.href, a });
  });

  let chosen = links.filter((l) => matches(l.href, site));
  if (!chosen.length && !site.linkPattern) {
    chosen = links.filter((l) => {
      const url = new URL(l.href);
      return (
        url.hostname.replace(/^www\./, '') === new URL(site.url).hostname.replace(/^www\./, '') &&
        SHOP_CHILD_PATH.test(url.pathname) &&
        !NOT_PRODUCT.test(url.pathname)
      );
    });
  }

  const byKey = new Map();
  for (const { href, a } of chosen) {
    const el = $(a);
    const img = el.find('img').first();
    const src = img.attr('data-src') || img.attr('data-lazy-src') || img.attr('src') || '';
    const image = src && !src.startsWith('data:') ? new URL(src, pageUrl).href : '';
    const heading = el.find('h1,h2,h3,h4,[class*="title"],[class*="name"]').first().text();
    const text = el.text().replace(/\s+/g, ' ').trim();
    const title = (heading || img.attr('alt') || (/add to cart|select options|quick view|read more/i.test(text) ? '' : text)).trim().slice(0, 200);
    const found = item(href, title, image);
    const old = byKey.get(found.key);
    if (old) {
      old.title ||= found.title;
      old.image ||= found.image;
    } else byKey.set(found.key, found);
  }

  const count = $('body').text().match(/Showing\s+(?:all\s+|[\d,]+\s*[–—-]\s*[\d,]+\s+of\s+)([\d,]+)\s+results/i);
  return {
    items: [...byKey.values()],
    next: nextPage($, pageUrl),
    expected: count ? Number(count[1].replace(/,/g, '')) : 0,
  };
}

/** Link trang kế: ưu tiên link đánh số (/page/N/), rồi mới đến nút "Next" */
function nextPage($, pageUrl) {
  const current = new URL(pageUrl);
  const paged = current.pathname.match(/^(.*?)\/page\/(\d+)\/?$/);
  const base = (paged ? paged[1] : current.pathname).replace(/\/+$/, '');
  const number = Number(paged?.[2] || current.searchParams.get('paged') || current.searchParams.get('product-page') || 1) + 1;

  const resolve = (href) => {
    try {
      return new URL(href, pageUrl);
    } catch {
      return null;
    }
  };
  const numbered = $('a[href]')
    .toArray()
    .map((a) => resolve($(a).attr('href')))
    .find((url) => {
      if (!url || url.hostname !== current.hostname) return false;
      const path = url.pathname.replace(/\/+$/, '');
      if (path === `${base}/page/${number}`) return true;
      return path === base && ['paged', 'product-page'].some((p) => url.searchParams.get(p) === String(number));
    });
  const fallback = $('a.next, a[rel="next"], link[rel="next"]').first().attr('href');
  const next = numbered || (fallback ? resolve(fallback) : null);
  if (!next) return '';
  next.hash = '';
  // Giữ cách sắp xếp mới nhất khi web không tự mang theo sang trang sau
  const order = current.searchParams.get('orderby');
  if (order && !next.searchParams.has('orderby')) next.searchParams.set('orderby', order);
  return next.href;
}

function startUrl(site) {
  const url = new URL(site.url);
  // Trang shop WooCommerce: ép sắp xếp mới nhất lên đầu
  if (/\/shop\/?$/.test(url.pathname) && !url.searchParams.has('orderby')) url.searchParams.set('orderby', 'date');
  return url.href;
}

async function html(site, page) {
  if (page > 1) return [];
  let next = startUrl(site);
  const visited = new Set();
  const all = [];
  // Đi qua tối đa 10 trang, phòng khi shop không xếp sản phẩm mới lên đầu
  while (next && !visited.has(next) && visited.size < 10) {
    visited.add(next);
    const result = parseListing(await getText(next), next, site);
    all.push(...result.items);
    next = result.next;
  }
  return dedupe(all);
}

export function dedupe(items) {
  return [...new Map(items.map((p) => [p.key, p])).values()];
}

export const METHODS = { woo, shopify, wordpress, sitemap, html };

export const METHOD_LABELS = {
  woo: 'WooCommerce API',
  shopify: 'Shopify API',
  wordpress: 'WordPress API',
  sitemap: 'Sitemap',
  html: 'Đọc trang HTML',
};

/** Số sản phẩm trang shop tự công bố ("Showing 1–12 of 714 results"), 0 nếu không có */
export async function expectedCount(site) {
  try {
    const url = startUrl(site);
    return parseListing(await getText(url), url, site).expected;
  } catch {
    return 0;
  }
}

/** Đọc từng phần khi lấy mốc toàn bộ. cursor = số trang (API) hoặc URL trang (HTML) */
export async function readChunk(site, method, cursor) {
  if (method === 'html') {
    const url = cursor || startUrl(site);
    const result = parseListing(await getText(url), url, site);
    return { items: result.items, next: result.next !== url ? result.next || null : null };
  }
  const page = cursor || 1;
  let items;
  try {
    items = await METHODS[method](site, page);
  } catch (error) {
    // WordPress trả 400 khi đã qua trang cuối
    if (page === 1 || error.status !== 400) throw error;
    items = [];
  }
  return { items, next: method === 'sitemap' || !items.length ? null : page + 1 };
}

/** Thử lần lượt các cách, trả về cách đầu tiên lấy được sản phẩm */
export async function detect(site) {
  const order = site.linkPattern ? ['sitemap', 'html'] : ['woo', 'shopify', 'wordpress', 'sitemap', 'html'];
  const errors = [];
  for (const method of order) {
    try {
      const items = await METHODS[method](site, 1);
      if (items.length) return { method, items };
      errors.push(`${method}: không thấy sản phẩm`);
    } catch (error) {
      errors.push(`${method}: ${error.status ? `HTTP ${error.status}` : error.message.slice(0, 80)}`);
    }
  }
  throw new Error(`Không lấy được sản phẩm (${errors.join('; ')})`);
}

/** Bổ sung tên/ảnh/giá từ trang sản phẩm khi nguồn chỉ cho link */
export async function enrich(product) {
  if (product.title && product.image) return product;
  try {
    const $ = cheerio.load(await getText(product.url));
    const meta = (name) => $(`meta[property="${name}"], meta[name="${name}"]`).attr('content') || '';
    const amount = meta('product:price:amount') || meta('og:price:amount');
    return {
      ...product,
      title: product.title || meta('og:title') || $('h1').first().text().trim(),
      image: product.image || meta('og:image'),
      price: product.price || (amount ? `${amount} ${meta('product:price:currency') || meta('og:price:currency')}`.trim() : ''),
    };
  } catch {
    return product;
  }
}
