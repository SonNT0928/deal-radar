# Hướng dẫn lấy Key AccessTrade Vietnam API Miễn Phí (Để lấy Mã Thật 4 Sàn)

**AccessTrade Vietnam** là mạng Affiliate lớn nhất Việt Nam. Tài khoản Publisher hoàn toàn **miễn phí 0đ** và cung cấp sẵn API chính thức gom mã giảm giá thật của **Shopee, Lazada, Tiki, TikTok Shop** chỉ qua **1 key duy nhất** (`ACCESSTRADE_API_KEY`).

---

## Bước 1: Đăng ký tài khoản Publisher miễn phí
1. Truy cập **https://pub.accesstrade.vn** → bấm **Đăng ký** (có thể đăng nhập nhanh bằng Google).
2. Điền thông tin cơ bản:
   - **Loại tài khoản:** Cá nhân (Individual).
   - **Nguồn traffic (Website/Mạng xã hội):** Bạn có thể nhập link trang cá nhân Facebook/TikTok hoặc blog của bạn (mục đích chỉ để chia sẻ/mua sắm).
3. Xác nhận Email kích hoạt tài khoản.

---

## Bước 2: Đăng ký các chiến dịch Shopee, Lazada, Tiki, TikTok Shop
1. Sau khi vào trang quản trị Publisher (`pub.accesstrade.vn`) → chọn mục **Chiến dịch (Campaigns)** ở thanh menu trái.
2. Tìm lần lượt các chiến dịch **Shopee**, **Lazada**, **Tiki**, **TikTok Shop** → bấm **Đăng ký (Apply)**.
   *(Một số chiến dịch duyệt tự động ngay lập tức, một số duyệt trong vài giờ).*

---

## Bước 3: Lấy `Access Key` (Miễn phí)
1. Ở góc trên bên phải màn hình quản trị Publisher → bấm vào tên tài khoản của bạn → chọn **Thông tin cá nhân (Profile)** hoặc mục **Công cụ (Tools) → API → Access Key**.
2. Copy chuỗi **`Access Key`** hiện ra *(không chia sẻ khóa này lên mạng công khai)*.

---

## Bước 4: Gắn `ACCESSTRADE_API_KEY` vào DealRadar (và tắt mã Demo)

### A. Trên PC (chạy thử cục bộ)
Mở `C:\Users\SonNT\.gemini\antigravity\scratch\deal-radar\backend\.env` và sửa 2 dòng:
```env
ENABLE_DEMO_SOURCE=false
ACCESSTRADE_API_KEY=<dan_access_key_cua_ban_vao_day>
```
Sau đó khởi động lại Backend (`npm run dev`).

### B. Trên Cloud #1 (Google Cloud Run Singapore)
Chạy 1 lệnh PowerShell sau (thay `<ACCESS_KEY>` bằng key thật của bạn):
```powershell
gcloud run services update dealradar-backend `
  --region asia-southeast1 `
  --project gen-lang-client-0436353977 `
  --update-env-vars "ACCESSTRADE_API_KEY=<ACCESS_KEY>,ENABLE_DEMO_SOURCE=false"
```

### C. Trên Cloud #2 Dự phòng (Render Free)
1. Mở Dashboard Render của service `dealradar-backend` → mục **Environment**.
2. Cập nhật `ACCESSTRADE_API_KEY` = key của bạn và đổi `ENABLE_DEMO_SOURCE` = `false` → bấm **Save Changes**.

---

## Bước 5: Kiểm tra mã thật đã về App chưa
1. Vào tab **Cài Đặt → mục 3 (Nguồn dữ liệu hợp pháp đang kết nối)** → mục **`AccessTrade VN API`** sẽ đổi sang màu xanh **`Đang bật`**.
2. Quay lại tab **Săn Mã** → bấm **Quét ngay** → toàn bộ mã thật từ AccessTrade sẽ tự động đổ về (không còn chữ `[Demo]`).
3. Khi thử nhập mã trên sàn, nếu thấy mã hết lượt, bấm **`❌ Báo hết lượt`** ngay trên thẻ mã để app ẩn đi ngay lập tức!
