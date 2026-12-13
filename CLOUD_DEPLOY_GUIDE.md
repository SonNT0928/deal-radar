# Kiến trúc Cloud 24/7 Dự Phòng Kép (Primary #1 Google Cloud Run + Backup #2 Render Free)

Hệ thống được thiết kế theo mô hình **Active–Passive Failover** để vừa nhanh nhất về Việt Nam, vừa tự động chuyển sang Cloud #2 khi Cloud #1 hết request hoặc gặp sự cố, mà **không bao giờ gửi trùng 2 email**.

```
                   ┌──────────────────────────────────────────┐
                   │   App Mobile (Android & iOS)             │
                   │   • Gọi Cloud #1 (Chính)                 │
                   │   • Lỗi / 429 / Timeout -> Tự chuyển #2  │
                   └──────────────┬───────────────┬───────────┘
                                  │               │ (Failover 5p)
                                  ▼               ▼
 ┌───────────────────┐    ┌───────────────┐   ┌───────────────┐
 │ Cloud #1 (Chính)  │    │ Google Cloud  │   │ Render Free   │
 │ Google Cloud Run  │◄───│  Scheduler    │   │ (Dự phòng #2) │
 │ Singapore (~40ms) │    └───────────────┘   │ NODE_ROLE=    │
 │ NODE_ROLE=primary │                        │   backup      │
 └────────┬──────────┘                        └───────▲───────┘
          │                                           │
          │    ┌──────────────────────────────────────┘
          └────► GitHub Actions Watchdog (15 phút/lần):
                 • Cloud #1 OK  -> chỉ /api/ping giữ Cloud #2 ấm + sync cài đặt
                 • Cloud #1 429/5xx -> tự kích hoạt Cloud #2 /api/cron/scan
```

---

## Bước 1: Setup Cloud #2 Dự phòng (Render Free — 0đ, Không cần thẻ)

1. Đưa thư mục dự án lên GitHub:
   ```powershell
   cd C:\Users\SonNT\.gemini\antigravity\scratch\deal-radar
   git init
   git add .
   git commit -m "DealRadar HA Cloud"
   git branch -M main
   git remote add origin https://github.com/<username>/deal-radar.git
   git push -u origin main
   ```
2. Đăng nhập **https://render.com** bằng GitHub → **New + → Blueprint** → chọn repo `deal-radar`.
3. File [render.yaml](file:///C:/Users/SonNT/.gemini/antigravity/scratch/deal-radar/render.yaml) đã cấu hình sẵn **`NODE_ROLE=backup`** và **`DISABLE_INTERNAL_CRON=true`** (ở chế độ chờ dự phòng nên không gửi trùng email khi Cloud #1 đang chạy bình thường).
4. Trong Dashboard Render, điền thêm `DEFAULT_ALERT_EMAIL`, `RESEND_API_KEY` (hoặc `SMTP_USER` / `SMTP_PASS`), và đặt `CRON_SECRET` giống với giá trị `CRON_SECRET` trong `backend\.env`.
5. Ghi lại URL Render (ví dụ `https://dealradar-backend.onrender.com`).

---

## Bước 2: Setup Cloud #1 Chính (Google Cloud Run Singapore — Ít delay nhất)

1. Cài Google Cloud CLI trên Windows và đăng nhập (chỉ cần làm 1 lần):
   ```powershell
   winget install Google.CloudSDK
   gcloud auth login
   ```
2. Chạy script tự động hóa [setup-ha-cloud.ps1](file:///C:/Users/SonNT/.gemini/antigravity/scratch/deal-radar/deploy/setup-ha-cloud.ps1):
   ```powershell
   cd C:\Users\SonNT\.gemini\antigravity\scratch\deal-radar
   .\deploy\setup-ha-cloud.ps1 -ProjectId "YOUR_GCP_PROJECT_ID" -DefaultAlertEmail "email_cua_ban@gmail.com" -BackupUrl "https://dealradar-backend.onrender.com"
   ```
   Script tự động đọc `CRON_SECRET` từ `backend\.env`, deploy lên **Google Cloud Run Singapore**, tạo 2 job **Google Cloud Scheduler** quét 24/7, và đồng bộ cài đặt sang Render Backup.
3. Trong **Google Cloud Console → Cloud Run → `dealradar-backend`**, bổ sung `RESEND_API_KEY` (hoặc `SMTP_USER`/`SMTP_PASS`) và `ACCESSTRADE_API_KEY` (nếu có).

---

## Bước 3: Bật Watchdog Tự Động Chuyển Mạch (GitHub Actions)

Trong repo GitHub của bạn → **Settings → Secrets and variables → Actions** → thêm 3 secrets:
- `DEALRADAR_PRIMARY_URL` = URL Google Cloud Run ở Bước 2
- `DEALRADAR_BACKUP_URL` = URL Render Backup ở Bước 1
- `DEALRADAR_CRON_SECRET` = giá trị `CRON_SECRET` trong `backend\.env`

Từ lúc này, workflow [cloud-cron-scan.yml](file:///C:/Users/SonNT/.gemini/antigravity/scratch/deal-radar/.github/workflows/cloud-cron-scan.yml) tự kiểm tra Cloud #1 mỗi 15 phút (và trước Giờ Vàng): nếu Cloud #1 bình thường thì đồng bộ cài đặt sang Cloud #2; nếu Cloud #1 hết request (`429`) hoặc lỗi (`5xx`), hệ thống tự chạy quét & gửi Email trên Cloud #2 ngay!

---

## Bước 4: Gắn cả 2 Cloud vào App Android & iOS

Mở App → tab **Cài Đặt → mục 1**:
- **Cloud #1 (Chính):** Dán URL Google Cloud Run (`https://...a.run.app`)
- **Cloud #2 (Dự phòng):** Dán URL Render (`https://...onrender.com`)
- Bấm **Lưu & Kiểm tra cả 2 Cloud**. Khi Cloud #1 lỗi hoặc hết request, App tự chuyển sang Cloud #2 trong 5 phút rồi tự hồi phục về Cloud #1.

---

## Bước 5: Mở App 24/7 không cần PC (Web App / PWA cho cả iPhone & Android)

File [render.yaml](file:///C:/Users/SonNT/.gemini/antigravity/scratch/deal-radar/render.yaml) đã khai báo thêm static site **`dealradar-app`** (miễn phí 0đ, gắn sẵn sẵn Cloud #1 & Cloud #2):
1. Sau khi `git push` lên GitHub, vào **Render Dashboard → Blueprints → `deal-radar` → Sync / Apply** để Render tự tạo thêm `dealradar-app`.
2. Render build xong sẽ cấp 1 URL cố định (dạng `https://dealradar-app.onrender.com`).
3. Mở link này trên điện thoại rồi ghim thành icon App (chạy 24/7 không cần mở PC):
   - **iPhone (Safari):** Bấm nút **Chia sẻ (Share)** → **Thêm vào Màn hình chính (Add to Home Screen)**.
   - **Android (Chrome):** Bấm menu **⋮** → **Thêm vào màn hình chính / Cài đặt ứng dụng**.
