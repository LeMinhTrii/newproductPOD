import { gunzipSync } from 'node:zlib';

const HEADERS = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36',
  'accept-language': 'en-US,en;q=0.9',
  'cache-control': 'no-cache',
};

export class HttpError extends Error {
  constructor(status, url) {
    super(`HTTP ${status} tại ${url}`);
    this.status = status;
  }
}

export async function getText(url, accept = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8') {
  const res = await fetch(url, {
    headers: { ...HEADERS, accept },
    cache: 'no-store',
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new HttpError(res.status, url);
  const buf = Buffer.from(await res.arrayBuffer());
  // sitemap .xml.gz
  return (buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf) : buf).toString('utf8');
}

export async function getJson(url) {
  return JSON.parse(await getText(url, 'application/json'));
}
