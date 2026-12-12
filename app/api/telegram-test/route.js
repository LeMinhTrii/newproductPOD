import { admin } from '../../../lib/auth.js';
import { sendText } from '../../../lib/telegram.js';

export const POST = admin(async () => {
  await sendText('✅ Kết nối Telegram thành công. Tool theo dõi sản phẩm đã sẵn sàng.');
  return { ok: true };
});
