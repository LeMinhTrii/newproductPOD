const escapeHtml = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function call(method, body, attempt = 0) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) throw new Error('Thiếu TELEGRAM_BOT_TOKEN hoặc TELEGRAM_CHAT_ID');
  const base = process.env.TELEGRAM_API_BASE || 'https://api.telegram.org';
  const res = await fetch(`${base}/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, parse_mode: 'HTML', ...body }),
    signal: AbortSignal.timeout(20_000),
  });
  const data = await res.json().catch(() => ({}));
  if (res.ok && data.ok) return data;
  const wait = data.parameters?.retry_after;
  if (wait && wait <= 40 && attempt < 2) {
    await sleep((wait + 1) * 1000);
    return call(method, body, attempt + 1);
  }
  throw new Error(`Telegram: ${data.description || res.status}`);
}

export function sendText(html) {
  return call('sendMessage', { text: html });
}

export async function sendProduct(siteName, product) {
  const caption = [
    `🆕 <b>Sản phẩm mới</b> tại <b>${escapeHtml(siteName)}</b>`,
    escapeHtml((product.title || 'Không rõ tên').slice(0, 300)),
    product.price ? `💲 ${escapeHtml(product.price)}` : '',
    `<a href="${escapeHtml(product.url).replace(/"/g, '&quot;')}">Xem sản phẩm</a>`,
  ].filter(Boolean).join('\n');

  if (product.image) {
    try {
      return await call('sendPhoto', { photo: product.image, caption });
    } catch {
      // Telegram không tải được ảnh thì gửi dạng chữ
    }
  }
  return call('sendMessage', { text: caption });
}

export function sendSummary(siteName, products) {
  const lines = products.slice(0, 20).map(
    (p) => `• <a href="${escapeHtml(p.url).replace(/"/g, '&quot;')}">${escapeHtml((p.title || p.url).slice(0, 90))}</a>`,
  );
  const more = products.length > 20 ? `\n… và ${products.length - 20} sản phẩm khác` : '';
  return sendText(`🆕 <b>${products.length} sản phẩm mới</b> tại <b>${escapeHtml(siteName)}</b>\n${lines.join('\n')}${more}`);
}

export { escapeHtml };
