# DealRadar — Technical Specification (`SPEC.md`)

**Version:** 1.0.0  
**Project Root:** `C:\Users\SonNT\.gemini\antigravity\scratch\deal-radar`  
**Stack:**
- **Backend:** Node.js 24 + TypeScript + Express + `node:sqlite` (`DatabaseSync`) + `node-cron` + `nodemailer` + `fast-xml-parser` + `zod`
- **Mobile App (Android & iOS):** React Native + Expo (TypeScript)

---

## 1. Core Goal & Business Rules

DealRadar continuously monitors legal voucher/coupon sources for Vietnam e-commerce platforms (**Shopee**, **Lazada**, **Tiki**, **TikTok Shop**) and alerts the user via **Email** (Gmail SMTP / Resend API / local HTML Preview fallback) and **App Notifications** when:
1. **Large discounts appear** (`>= 20%`, `>= 25%`, `>= 30%+`).
2. **Normal-day surges happen** (not just `1/1`, `2/2`, ..., `12/12`, `15th`, `25th` — whenever a regular day unexpectedly has multiple big vouchers `>= minDiscountPercent` within a sliding time window).
3. **Fast-expiring Flash-Hour drops** (`00:00`, `09:00`, `12:00`, `15:00`, `18:00`, `20:00`, `21:00`, `22:00` ICT) are active or about to open within `notifyFlashBeforeMinutes`.

---

## 2. Timezone & Special Sale Day Classification

All date/hour calculations run in `Asia/Ho_Chi_Minh` (`UTC+7`) via `Intl.DateTimeFormat`, independent of the host OS timezone.

- **Special Sale Days (`SPECIAL_SALE_DAY`):**
  - Double-days: `day === month` (e.g. `1/1`, `2/2`, ..., `12/12`)
  - Mid-month sale: `day === 15`
  - Payday sale: `day === 25`
- **Normal Days (`NORMAL_DAY`):**
  - Every other calendar date in `Asia/Ho_Chi_Minh`.

---

## 3. Data Models

### 3.1 `Voucher`
| Field | Type | Description |
| :--- | :--- | :--- |
| `id` | `number` | SQLite auto-increment primary key |
| `externalId` | `string` | Source-specific ID |
| `platform` | `'shopee' \| 'lazada' \| 'tiki' \| 'tiktok' \| 'other'` | E-commerce platform |
| `code` | `string` | Voucher code or `'AUTO_APPLY'` |
| `title` | `string` | Short headline |
| `description` | `string` | Conditions & details |
| `discountPercent` | `number` | Discount percentage (`0..100`) |
| `maxDiscountVnd` | `number \| null` | Maximum cap in VND |
| `minOrderVnd` | `number \| null` | Minimum spend in VND |
| `category` | `string` | Category label |
| `affiliateUrl` | `string` | Deep link / offer URL |
| `sourceName` | `string` | Adapter label (`AccessTrade`, `Shopee Affiliate`, `Lazada Affiliate`, `Custom Feed`, `Webhook`, `Demo Simulator`) |
| `isDemo` | `boolean` | `true` for simulated demo deals |
| `isFlashHour` | `boolean` | `true` for time-boxed fast-expiring codes |
| `flashSlot` | `string \| null` | `"HH:00"` ICT slot (e.g. `"12:00"`, `"20:00"`) |
| `isSpecialSaleDay` | `boolean` | Whether detected on a special sale day |
| `startsAt` | `string` | ISO timestamp |
| `expiresAt` | `string` | ISO timestamp |
| `remainingRatio` | `number \| null` | Remaining quota ratio `0..1` if provided |
| `fingerprint` | `string` | Unique SHA-256 of `platform\|code\|discountPercent\|flashSlot\|ictDate` |
| `firstSeenAt` | `string` | ISO timestamp |
| `lastSeenAt` | `string` | ISO timestamp |
| `notifiedEmail` | `boolean` | `true` once included in an email alert |
| `hotScore` | `number` | Smart Hot-Deal score (`0..100`) |
| `hotTier` | `'SUPER_HOT' \| 'HOT' \| 'GOOD' \| 'NORMAL'` | Computed deal quality tier |
| `hotReasons` | `string[]` | Human-readable scoring reasons |
| `savedStatus` | `'saved' \| 'claimed_on_platform' \| 'used' \| null` | Current user vault status |

### 3.2 `AlertRule`
| Field | Type | Default |
| :--- | :--- | :--- |
| `emailRecipients` | `string[]` | `[]` |
| `minDiscountPercent` | `number` | `20` |
| `megaDiscountPercent` | `number` | `30` |
| `normalDaySurgeCount` | `number` | `3` |
| `surgeWindowMinutes` | `number` | `60` |
| `platforms` | `Platform[]` | `["shopee", "lazada", "tiki", "tiktok"]` |
| `flashSlots` | `string[]` | `["00:00","09:00","12:00","15:00","18:00","20:00","21:00","22:00"]` |
| `notifyFlashBeforeMinutes` | `number` | `10` |
| `cooldownMinutes` | `number` | `180` |
| `emailEnabled` | `boolean` | `true` |
| `pushEnabled` | `boolean` | `true` |
| `autoSaveEnabled` | `boolean` | `true` |
| `autoSaveMinScore` | `number` | `70` |
| `peakModeEnabled` | `boolean` | `false` |
| `accountLabel` | `string` | `'Tài khoản của tôi'` |

### 3.3 `SavedVoucher` (`saved_vouchers` table)
| Field | Type | Description |
| :--- | :--- | :--- |
| `voucher_id` | `number` | Foreign key (`UNIQUE`) referencing `vouchers(id)` (`ON DELETE CASCADE`) |
| `account_label` | `string` | User profile label |
| `save_mode` | `'auto' \| 'manual' \| 'peak_quick'` | How the voucher entered the vault |
| `claim_status` | `'saved' \| 'claimed_on_platform' \| 'used'` | Lifecycle status |
| `hot_score` | `number` | Score snapshot at save time |
| `saved_at` | `string` | ISO timestamp |
| `claimed_at` | `string \| null` | ISO timestamp when claimed on Shopee/Lazada |

---

## 4. Alert Detection Rules (`detector.ts`)

Only active (`expiresAt > now`), un-notified (`notifiedEmail === false`), platform-allowed vouchers with `discountPercent >= minDiscountPercent` are evaluated:
1. **`MEGA_VOUCHER`:** Any qualifying voucher with `discountPercent >= megaDiscountPercent` (default `30%`), regardless of normal or special day.
2. **`FLASH_HOUR_DROP`:** Any qualifying voucher with `isFlashHour === true` whose `startsAt` is already active (`startsAt <= now`) or begins within `notifyFlashBeforeMinutes` (default `10` min).
3. **`NORMAL_DAY_SURGE`:** When today is `NORMAL_DAY` and there are `>= normalDaySurgeCount` (default `3`) qualifying vouchers discovered within `surgeWindowMinutes` (default `60` min) — respecting `cooldownMinutes` since the previous surge alert unless new mega/flash alerts apply.
4. **`SPECIAL_DAY_DIGEST`:** When today is `SPECIAL_SALE_DAY` and un-notified qualifying vouchers exist (not already covered by `MEGA_VOUCHER` or `FLASH_HOUR_DROP`).

After dispatching an alert, matched vouchers are marked `notified_email = 1` so duplicates are never re-emailed.

---

## 5. REST API Contract

Base path: `/api`
- `GET /api/health` — Returns `{ ok, serverTime, ictDate, isSpecialSaleDay, specialSaleLabel, emailMode, activeSources, nextFlashSlot, lastScanAt, totalVouchers, autoSaveEnabled, autoSaveMinScore, peakModeEnabled, vaultPendingCount, vaultTotalCount }`.
- `GET /api/vouchers` — Query params: `platform`, `minDiscount`, `onlyFlash`, `onlyHot`, `onlyNormalDaySurge`, `search`, `limit`.
- `GET /api/flash-schedule` — Returns today's golden slots (`00:00`, `09:00`, `12:00`, `15:00`, `18:00`, `20:00`, `21:00`, `22:00` ICT) with countdown seconds, status (`upcoming` | `active` | `passed`), and grouped vouchers.
- `POST /api/scan` — Triggers immediate adapter fetch + DB upsert + auto-save hot deals + alert evaluation + email/push dispatch.
- `GET /api/vault` — Query params: `status` (`all` | `saved` | `claimed_on_platform` | `used`). Returns `{ items, stats }`.
- `POST /api/vault/save` — Body `{ voucherId, saveMode? }`. Saves a voucher into the user's DealRadar Vault.
- `POST /api/vault/quick-save-all` — Body `{ minScore? }`. Bulk-saves all active hot vouchers matching `minScore`.
- `PATCH /api/vault/:voucherId/status` — Body `{ claimStatus }`. Updates status (`saved` | `claimed_on_platform` | `used`).
- `DELETE /api/vault/:voucherId` — Removes a voucher from the user's vault.
- `POST /api/vault/toggle-mode` — Body `{ autoSaveEnabled?, peakModeEnabled?, autoSaveMinScore?, accountLabel? }`. Instantly toggles Auto-Save / Peak Mode.
- `GET /api/settings` — Returns current `AlertRule`.
- `PUT /api/settings` — Validates and persists `AlertRule` with Zod.
- `GET /api/alerts` — Returns recent `alert_logs`.
- `POST /api/alerts/test-email` — Optional `{ email?: string }`, sends test Vietnamese HTML email and logs it.
- `GET /api/feeds`, `POST /api/feeds`, `DELETE /api/feeds/:id` — Manage custom RSS/Atom/JSON feeds (`http:` / `https:` URLs only).
- `POST /api/webhooks/vouchers` — Accepts `{ vouchers: [...] }` or single voucher payload; checks `x-webhook-secret` if `WEBHOOK_SECRET` is configured.
- `POST /api/devices/push-token` — Registers `{ token, platform }` for Expo Push notifications.
- `GET /api/ping` — Fast keep-alive probe returning `{ ok: true, serverTime }`.
- `GET|POST /api/cron/scan` — External scheduler / anti-sleep scan endpoint (protected by `CRON_SECRET` via `x-cron-secret`, `Authorization: Bearer`, or `?secret=`).
- `GET /api/backup/export` & `POST /api/backup/import` — Export/restore `AlertRule` and `CustomFeed` config across ephemeral Cloud containers.

---

## 6. Legal, Privacy & Security Guardrails
- Official affiliate APIs (`AccessTrade`, `Shopee Affiliate Open API`, `Lazada Open Platform`, `TikTok Shop Open API`) and user-configured public RSS/JSON/Webhook feeds only.
- Zero CAPTCHA solving, anti-bot bypass, or unauthorized scraping of protected web pages.
- Credentials live strictly in `.env` (never committed or echoed in responses/logs).
- User email recipients and push tokens are stored locally in SQLite and can be cleared/updated anytime from the **Cài Đặt** tab.
