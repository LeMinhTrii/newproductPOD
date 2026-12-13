# Tool theo dõi sản phẩm mới → báo Telegram

Cài một lần khoảng 4 phần: Telegram → Vercel → Redis → hẹn giờ quét.

## 1. Tạo bot Telegram
1. Chat với **@BotFather** → gửi `/newbot` → đặt tên → copy **token**.
2. Mở bot vừa tạo, bấm **Start** và gửi một tin bất kỳ.
3. Mở `https://api.telegram.org/bot<TOKEN>/getUpdates` trên trình duyệt, tìm `"chat":{"id":123456789` → đó là **chat id**.
   Muốn nhận trong nhóm: thêm bot vào nhóm, gửi `/start@tenbot`, mở lại link trên; id nhóm là số âm.

## 2. Đưa code lên Vercel
Giải nén file zip, rồi chọn **một** trong hai cách:

- **Qua GitHub:** tạo repo (nên để Private), tải toàn bộ file lên, vào vercel.com → **Add New → Project** → Import repo → Deploy.
- **Qua dòng lệnh** (cần cài Node.js): mở terminal trong thư mục code, chạy `npx vercel --prod`.

Sau đó vào **Settings → Environment Variables**, thêm:

| Tên | Giá trị |
|---|---|
| `ADMIN_PASSWORD` | mật khẩu đăng nhập trang quản lý |
| `CRON_SECRET` | chuỗi ngẫu nhiên dài, chỉ gồm chữ và số |
| `TELEGRAM_BOT_TOKEN` | token ở bước 1 |
| `TELEGRAM_CHAT_ID` | chat id ở bước 1 |

## 3. Gắn database Redis (miễn phí)
Trong project: **Storage → Create Database → Upstash → Redis → gói Free → Connect to Project** (giữ nguyên tên biến mặc định).
Xong vào **Deployments → ⋯ → Redeploy** để nhận các biến mới.

## 4. Hẹn giờ quét tự động
Gói Hobby của Vercel chỉ cho cron chạy **1 lần/ngày** (đã cài sẵn làm dự phòng). Muốn quét thường xuyên, dùng **cron-job.org** (miễn phí):

1. Tạo tài khoản → **Create cronjob**.
2. URL: `https://TEN-PROJECT.vercel.app/api/scan` (dùng domain chính, không dùng link preview).
3. Lịch: mỗi **10 phút**.
4. Phần **Advanced → Headers**: thêm `Authorization` = `Bearer <CRON_SECRET>`.
5. Bấm **Test run**, kết quả đúng là mã **202**.

## 5. Kiểm tra lần đầu
1. Mở `https://TEN-PROJECT.vercel.app`, đăng nhập bằng `ADMIN_PASSWORD`.
2. Bấm **Gửi thử Telegram**.
3. Bấm **Đọc thử** ở từng website: phải thấy đúng tên sản phẩm của web đó.
4. Bấm **Quét ngay** để lấy mốc. Lần đầu chỉ ghi nhận sản phẩm đang có, **không** báo từng cái.

## Thêm website mới
Dán URL trang shop vào ô **Thêm website** → **Đọc thử**. Không cần sửa code.

## Khi một website không đọc được
| Hiện tượng | Cách xử lý |
|---|---|
| Đọc ra không phải sản phẩm, hoặc "không thấy sản phẩm" | Mở một sản phẩm trên web, xem link có đoạn chung gì (vd `/item/`), xoá web rồi thêm lại với **Mẫu link sản phẩm** đó |
| Lỗi `HTTP 403` / `429` / `503` | Website đang chặn máy chủ truy cập tự động. Tool không vượt chặn; thử giãn lịch quét, hoặc xin chủ web cho phép |
| Web dựng hoàn toàn bằng JavaScript, không có sitemap | Tool hiện không đọc được, cần viết thêm cách lấy riêng cho web đó |

## Cách tool phát hiện sản phẩm mới
Tự thử theo thứ tự: WooCommerce API → Shopify API → WordPress API → Sitemap → đọc HTML.
Link sản phẩm chưa từng thấy được coi là mới. Sau 5 lần đọc lỗi liên tiếp sẽ có tin cảnh báo.

Hạn chế:
- Lần đầu tool đọc **toàn bộ** sản phẩm (web lớn thì đọc dần qua nhiều lượt). Các lượt sau chỉ đọc phần mới nhất; riêng cách **Đọc HTML** xem tối đa 10 trang đầu.
- Cách **Sitemap** phụ thuộc web cập nhật sitemap, nên có thể báo trễ.
- Sản phẩm đổi đường link sẽ bị tính là mới.

## Lưu ý
Gói Hobby của Vercel chỉ dành cho **mục đích cá nhân, phi thương mại**. Nếu dùng cho công việc kinh doanh, hãy dùng gói Pro.

## Chạy thử trên máy (không cần Redis)
```
npm install
cp .env.example .env.local      # Windows: copy .env.example .env.local
# điền ADMIN_PASSWORD, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID vào .env.local
npm run dev                     # mở http://localhost:3000
```
Dữ liệu chạy thử lưu trong `.data/local.json` (xoá file này để làm lại từ đầu). Trên máy không tự quét, phải bấm **Quét ngay**.
