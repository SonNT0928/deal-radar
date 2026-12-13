# DealRadar — App Săn Mã Giảm Giá Lớn (Android & iOS) + Email Cảnh Báo 24/7

**DealRadar** giúp bạn theo dõi các mã giảm giá/ưu đãi lớn (**≥ 20%, 25%, 30%+**) từ **Shopee, Lazada, Tiki, TikTok Shop** thông qua các nguồn API & feed hợp pháp, phát hiện **đột biến mã lớn vào ngày bình thường** (không chỉ riêng ngày đôi 1/1, 2/2, ..., 12/12, 15, 25) và **mã Giờ Vàng nhanh hết** để tự động gửi **Email tiếng Việt** kèm thông báo trực tiếp trên điện thoại **Android & iOS**.

---

## 1. Cấu trúc dự án

- `SPEC.md` — Đặc tả kiến trúc, mô hình dữ liệu và API contract.
- `backend/` — Server Node.js 24 + TypeScript + Express + `node:sqlite` + `node-cron` + `nodemailer` (chạy 24/7, chấm điểm Mã Ngon `0–100`, tự lưu vào Ví, quét định kỳ 10 phút/lần và quét dày đặc quanh các khung Giờ Vàng `0h, 9h, 12h, 15h, 18h, 20h, 21h, 22h` giờ Việt Nam `Asia/Ho_Chi_Minh`).
- `mobile/` — Ứng dụng **React Native + Expo (TypeScript)** chạy trên cả **Android** và **iOS** với 5 tab (**Săn Mã**, **Giờ Vàng**, **Ví Mã**, **Cảnh Báo**, **Cài Đặt**).
- `render.yaml` & `backend/Dockerfile` — Cấu hình triển khai Cloud 24/7 (Render / VPS / Docker).

### Tính năng Tự nhận diện Mã Ngon & Chế độ Cao Điểm (An toàn 100% cho tài khoản)
- **Smart Deal Scorer (`0–100 điểm`):** Tự động chấm điểm mọi mã dựa trên `% giảm`, `mức giảm tối đa (VND)`, `tỷ lệ đơn tối thiểu`, `Giờ Vàng` và `độ hiếm ngày thường` (`💎 Siêu Ngon ≥82đ`, `🔥 Mã Ngon ≥70đ`).
- **Tự lưu về Ví cá nhân (Nút Bật/Tắt):** Khi bật, mọi mã đạt ngưỡng (mặc định `≥ 70 điểm`) sẽ tự động lưu sẵn vào tab **Ví Mã** để bạn quản lý tập trung (`Chờ lưu sàn` / `Đã lưu sàn` / `Đã dùng`).
- **⚡ Chế độ Cao Điểm (Nút Bật/Tắt):** Khi vào giờ cao điểm / flash sale, bật nút này để app tự động quét làm mới mỗi **15 giây**, hiển thị nút **Gom hết mã ngon** và nút **⚡ Copy & Lưu nhanh lên Shopee/Lazada** (1 chạm tự copy mã + mở thẳng ứng dụng sàn hợp lệ, không dùng cookie ngầm hay bot tự login gây rủi ro khóa tài khoản).

---

## 2. Chạy thử ngay trên máy tính & điện thoại (2 bước)

### Bước A — Khởi động Backend
Mở PowerShell tại `C:\Users\SonNT\.gemini\antigravity\scratch\deal-radar\backend`:

```powershell
Copy-Item .env.example .env
npm run dev
```

Mặc định Backend bật sẵn `ENABLE_DEMO_SOURCE=true` để bạn thấy ngay dữ liệu mẫu ngày thường (20%–35%) và khung giờ vàng, đồng thời hoạt động ở chế độ Email `PREVIEW` (lưu file HTML vào `backend/data/email_previews/`) nếu chưa điền SMTP/Resend.

### Bước B — Mở App trên iPhone / Android bằng Expo Go
1. Cài ứng dụng **Expo Go** từ App Store (iOS) hoặc CH Play (Android).
2. Mở một cửa sổ PowerShell thứ 2 tại `C:\Users\SonNT\.gemini\antigravity\scratch\deal-radar\mobile`:
   ```powershell
   npx expo start
   ```
3. Dùng Camera (iPhone) hoặc Expo Go (Android) quét mã QR trên màn hình.
4. Nếu test bằng **điện thoại thật cùng Wi-Fi** với máy tính:
   - Trên Windows, chạy `ipconfig` để lấy địa chỉ **IPv4 Address** (ví dụ `192.168.1.15`).
   - Mở tab **Cài Đặt** trong app → mục **1. Kết nối Backend Server** → nhập `http://192.168.1.15:4000` → nhấn **Lưu & Kiểm tra kết nối**.

---

## 3. Cấu hình gửi Email tự động (Gmail SMTP hoặc Resend API)

Mở `backend/.env` và chọn **một trong hai** cách:

### Cách 1: Gmail SMTP (App Password)
1. Vào Tài khoản Google → **Bảo mật (Security)** → Bật **Xác minh 2 bước (2-Step Verification)**.
2. Tìm mục **Mật khẩu ứng dụng (App passwords)** → Tạo mật khẩu 16 ký tự cho tên `DealRadar`.
3. Điền vào `backend/.env`:
   ```env
   SMTP_HOST=smtp.gmail.com
   SMTP_PORT=465
   SMTP_USER=email_cua_ban@gmail.com
   SMTP_PASS=xxxx_xxxx_xxxx_xxxx
   SMTP_FROM=DealRadar <email_cua_ban@gmail.com>
   DEFAULT_ALERT_EMAIL=email_nhan_canh_bao@gmail.com
   ```

### Cách 2: Resend API (Khuyên dùng khi deploy Cloud — miễn phí 3.000 email/tháng)
1. Tạo API Key tại https://resend.com.
2. Điền vào `backend/.env`:
   ```env
   RESEND_API_KEY=re_xxxxxxxxx
   RESEND_FROM=DealRadar <onboarding@resend.dev>
   DEFAULT_ALERT_EMAIL=email_nhan_canh_bao@gmail.com
   ```

Sau đó mở tab **Cảnh Báo** trên app → nhấn **Gửi Email Test** để kiểm tra ngay.

---

## 4. Kết nối nguồn mã giảm giá thật hợp pháp

1. **AccessTrade Vietnam API** *(gợi ý nhanh nhất, 1 API gom Shopee, Lazada, Tiki, TikTok Shop)*:
   - Đăng ký tài khoản Publisher tại AccessTrade → lấy API Key → điền `ACCESSTRADE_API_KEY=...` vào `backend/.env`.
2. **Shopee Affiliate, Lazada Open Platform & TikTok Shop Open API**:
   - Điền `SHOPEE_APP_ID` + `SHOPEE_APP_SECRET`, `LAZADA_APP_KEY` + `LAZADA_APP_SECRET`, và/hoặc `TIKTOK_APP_KEY` + `TIKTOK_APP_SECRET` (`TIKTOK_ACCESS_TOKEN` nếu cần) trong `backend/.env`.
3. **RSS / JSON Feed cộng đồng**:
   - Thêm trực tiếp ngay trong app ở tab **Cài Đặt → 4. Thêm nguồn RSS / JSON tùy chỉnh**.
4. **Webhook từ n8n / Telegram / Zapier**:
   - Gửi `POST /api/webhooks/vouchers` (kèm header `x-webhook-secret` nếu đặt `WEBHOOK_SECRET` trong `.env`):
   ```json
   {
     "platform": "shopee",
     "code": "SHP30VIP",
     "title": "Shopee giảm 30% tối đa 200K",
     "discountPercent": 30,
     "maxDiscountVnd": 200000,
     "minOrderVnd": 400000,
     "isFlashHour": true,
     "flashSlot": "12:00",
     "affiliateUrl": "https://shopee.vn"
   }
   ```

---

## 5. Chạy 24/7 trên Cloud miễn phí (không cần bật máy tính)

Xem hướng dẫn chi tiết từng bước tại **[CLOUD_DEPLOY_GUIDE.md](./CLOUD_DEPLOY_GUIDE.md)** (so sánh độ trễ các Cloud, hướng dẫn **Google Cloud Run Singapore** ít delay nhất và **Render Free + Cron chống ngủ 24/7**).
