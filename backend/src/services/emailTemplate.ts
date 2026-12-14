import { AlertType, Platform, Voucher, WatchedProduct } from '../types.js';

const PLATFORM_META: Record<Platform, { label: string; color: string }> = {
  shopee: { label: 'SHOPEE', color: '#EE4D2D' },
  lazada: { label: 'LAZADA', color: '#0F146D' },
  tiki: { label: 'TIKI', color: '#1A94FF' },
  tiktok: { label: 'TIKTOK SHOP', color: '#111827' },
  other: { label: 'ƯU ĐÃI', color: '#4B5563' },
};

const BADGE_LABEL: Record<AlertType, { text: string; bg: string }> = {
  NORMAL_DAY_SURGE: { text: '🔥 ĐỘT BIẾN NGÀY THƯỜNG', bg: '#DC2626' },
  FLASH_HOUR_DROP: { text: '⚡ KHUNG GIỜ VÀNG — NHANH HẾT', bg: '#D97706' },
  MEGA_VOUCHER: { text: '💥 SIÊU MÃ GIẢM SÂU', bg: '#7C3AED' },
  SPECIAL_DAY_DIGEST: { text: '🎉 NGÀY SIÊU SALE', bg: '#059669' },
  PRICE_DROP: { text: '📉 GIÁ CHẠM ĐÁY / ĐẠT MỤC TIÊU', bg: '#059669' },
  TEST_EMAIL: { text: '✉️ EMAIL KIỂM THỬ HỆ THỐNG', bg: '#2563EB' },
};

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatVnd(amount: number | null): string {
  if (!amount || amount <= 0) return 'Không giới hạn';
  if (amount >= 1_000_000) {
    const tr = amount / 1_000_000;
    return `${Number.isInteger(tr) ? tr : tr.toFixed(1)} triệu đ`;
  }
  return `${Math.round(amount / 1000)}K đ`;
}

function formatTimeVn(iso: string): string {
  try {
    return new Intl.DateTimeFormat('vi-VN', {
      timeZone: 'Asia/Ho_Chi_Minh',
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function renderAlertEmail(input: {
  alertType: AlertType;
  headline: string;
  reason: string;
  vouchers: Voucher[];
}): { html: string; text: string } {
  const badge = BADGE_LABEL[input.alertType];

  const cardsHtml = input.vouchers
    .map((v) => {
      const p = PLATFORM_META[v.platform] ?? PLATFORM_META.other;
      const slotTag = v.flashSlot ? ` • Khung ${escapeHtml(v.flashSlot)} ICT` : '';
      const demoTag = v.isDemo ? ' [DEMO]' : '';
      return `
      <div style="border:1px solid #E5E7EB;border-radius:12px;padding:16px;margin-bottom:14px;background:#FFFFFF;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <span style="display:inline-block;background:${p.color};color:#FFFFFF;font-size:11px;font-weight:700;padding:4px 10px;border-radius:999px;">
            ${p.label}${slotTag}${demoTag}
          </span>
          <span style="display:inline-block;background:#FEF2F2;color:#DC2626;font-size:16px;font-weight:800;padding:4px 10px;border-radius:8px;">
            -${v.discountPercent}%
          </span>
        </div>
        <h3 style="margin:6px 0 6px;font-size:15px;color:#111827;line-height:1.4;">${escapeHtml(v.title)}</h3>
        ${v.description ? `<p style="margin:0 0 10px;font-size:13px;color:#4B5563;line-height:1.45;">${escapeHtml(v.description)}</p>` : ''}
        <div style="background:#F9FAFB;border:1px dashed #D1D5DB;border-radius:8px;padding:10px 12px;margin-bottom:10px;">
          <span style="font-size:12px;color:#6B7280;">Mã giảm giá: </span>
          <strong style="font-family:monospace;font-size:15px;color:#111827;letter-spacing:0.5px;">${escapeHtml(v.code)}</strong>
        </div>
        <div style="font-size:12px;color:#374151;margin-bottom:12px;">
          Giảm tối đa: <strong>${formatVnd(v.maxDiscountVnd)}</strong> &nbsp;|&nbsp;
          Đơn tối thiểu: <strong>${v.minOrderVnd ? formatVnd(v.minOrderVnd) : '0đ'}</strong> &nbsp;|&nbsp;
          Hết hạn: <strong>${formatTimeVn(v.expiresAt)}</strong>
        </div>
        <a href="${escapeHtml(v.affiliateUrl)}" style="display:inline-block;background:${p.color};color:#FFFFFF;text-decoration:none;font-weight:700;font-size:13px;padding:9px 16px;border-radius:8px;">
          Mở sàn săn ngay →
        </a>
      </div>`;
    })
    .join('\n');

  const html = `<!DOCTYPE html>
<html lang="vi">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#F3F4F6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <div style="max-width:600px;margin:20px auto;background:#F9FAFB;border-radius:16px;overflow:hidden;border:1px solid #E5E7EB;">
    <div style="background:#111827;color:#FFFFFF;padding:20px 24px;">
      <div style="display:inline-block;background:${badge.bg};color:#FFFFFF;font-size:11px;font-weight:700;padding:4px 10px;border-radius:999px;margin-bottom:10px;">
        ${badge.text}
      </div>
      <h1 style="margin:0;font-size:20px;line-height:1.35;">${escapeHtml(input.headline)}</h1>
      <p style="margin:8px 0 0;font-size:13px;color:#D1D5DB;line-height:1.5;">${escapeHtml(input.reason)}</p>
    </div>
    <div style="padding:20px 20px 8px;">
      ${cardsHtml || '<p style="color:#4B5563;font-size:14px;">Hệ thống gửi email DealRadar đang hoạt động ổn định.</p>'}
    </div>
    <div style="padding:14px 20px;background:#F3F4F6;border-top:1px solid #E5E7EB;font-size:11px;color:#6B7280;text-align:center;">
      DealRadar — Trợ lý săn mã giảm giá tự động Shopee, Lazada, Tiki, TikTok Shop (Giờ Việt Nam UTC+7)
    </div>
  </div>
</body>
</html>`;

  const textLines = [
    `[DealRadar] ${input.headline}`,
    input.reason,
    '',
    ...input.vouchers.map(
      (v) =>
        `- [${v.platform.toUpperCase()} -${v.discountPercent}%] ${v.title} | Mã: ${v.code} | Tối đa: ${formatVnd(v.maxDiscountVnd)} | Link: ${v.affiliateUrl}`
    ),
  ];

  return { html, text: textLines.join('\n') };
}

function formatFullVnd(amount: number): string {
  return `${new Intl.NumberFormat('vi-VN').format(Math.round(amount))}đ`;
}

export function renderPriceDropEmail(input: {
  headline: string;
  reason: string;
  products: WatchedProduct[];
}): { html: string; text: string } {
  const badge = BADGE_LABEL.PRICE_DROP;

  const cardsHtml = input.products
    .map((prod) => {
      const p = PLATFORM_META[prod.platform] ?? PLATFORM_META.other;
      const changeText =
        prod.lastChangePercent !== null
          ? `${prod.lastChangePercent > 0 ? '+' : ''}${prod.lastChangePercent}%`
          : 'Mới ghi nhận';
      const voucherHtml = prod.bestVoucher
        ? `<div style="background:#ECFDF5;border:1px dashed #10B981;border-radius:8px;padding:10px 12px;margin:10px 0 12px;">
             <div style="font-size:12px;color:#065F46;font-weight:700;">
               🎟️ Combo Voucher gợi ý: <span style="font-family:monospace;background:#FFFFFF;padding:2px 6px;border-radius:4px;">${escapeHtml(prod.bestVoucher.code)}</span> (-${prod.bestVoucher.discountPercent}%)
             </div>
             <div style="font-size:13px;color:#047857;margin-top:4px;">
               Ước tính sau áp mã trên Mobile: <strong>${formatFullVnd(prod.bestVoucher.estimatedFinalPriceVnd)}</strong> (tiết kiệm thêm ~${formatFullVnd(prod.bestVoucher.estimatedDiscountVnd)})
             </div>
           </div>`
        : '';

      return `
      <div style="border:1px solid #E5E7EB;border-radius:12px;padding:16px;margin-bottom:14px;background:#FFFFFF;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <span style="display:inline-block;background:${p.color};color:#FFFFFF;font-size:11px;font-weight:700;padding:4px 10px;border-radius:999px;">
            ${p.label} • ${escapeHtml(prod.categoryTag)}
          </span>
          <span style="display:inline-block;background:#ECFDF5;color:#059669;font-size:13px;font-weight:800;padding:4px 10px;border-radius:8px;">
            ${changeText}
          </span>
        </div>
        <h3 style="margin:6px 0;font-size:15px;color:#111827;line-height:1.4;">${escapeHtml(prod.name)}</h3>
        <p style="margin:0 0 10px;font-size:13px;color:#059669;font-weight:600;">${escapeHtml(prod.signalReason)}</p>
        <div style="font-size:13px;color:#374151;margin-bottom:10px;">
          Giá hiện tại: <strong style="font-size:16px;color:#DC2626;">${formatFullVnd(prod.currentPriceVnd)}</strong> &nbsp;|&nbsp;
          TB lịch sử: <strong>${formatFullVnd(prod.averagePriceVnd)}</strong> &nbsp;|&nbsp;
          Đáy: <strong>${formatFullVnd(prod.lowestPriceVnd)}</strong>
        </div>
        ${voucherHtml}
        <a href="${escapeHtml(prod.productUrl)}" style="display:inline-block;background:${p.color};color:#FFFFFF;text-decoration:none;font-weight:700;font-size:13px;padding:9px 16px;border-radius:8px;">
          Mở sản phẩm săn ngay →
        </a>
      </div>`;
    })
    .join('\n');

  const html = `<!DOCTYPE html>
<html lang="vi">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#F3F4F6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <div style="max-width:600px;margin:20px auto;background:#F9FAFB;border-radius:16px;overflow:hidden;border:1px solid #E5E7EB;">
    <div style="background:#111827;color:#FFFFFF;padding:20px 24px;">
      <div style="display:inline-block;background:${badge.bg};color:#FFFFFF;font-size:11px;font-weight:700;padding:4px 10px;border-radius:999px;margin-bottom:10px;">
        ${badge.text}
      </div>
      <h1 style="margin:0;font-size:20px;line-height:1.35;">${escapeHtml(input.headline)}</h1>
      <p style="margin:8px 0 0;font-size:13px;color:#D1D5DB;line-height:1.5;">${escapeHtml(input.reason)}</p>
    </div>
    <div style="padding:20px 20px 8px;">
      ${cardsHtml}
    </div>
    <div style="padding:14px 20px;background:#F3F4F6;border-top:1px solid #E5E7EB;font-size:11px;color:#6B7280;text-align:center;">
      DealRadar Price Watcher — Theo dõi giá thật & ghép mã giảm giá (UTC+7)
    </div>
  </div>
</body>
</html>`;

  const textLines = [
    `[DealRadar Price Watcher] ${input.headline}`,
    input.reason,
    '',
    ...input.products.map((prod) => {
      const voucherLine = prod.bestVoucher
        ? ` | Voucher ${prod.bestVoucher.code} (-${prod.bestVoucher.discountPercent}%) -> còn ~${formatFullVnd(prod.bestVoucher.estimatedFinalPriceVnd)}`
        : '';
      return `- [${prod.platform.toUpperCase()}] ${prod.name}: ${formatFullVnd(prod.currentPriceVnd)} (Đáy ${formatFullVnd(prod.lowestPriceVnd)})${voucherLine} | ${prod.productUrl}`;
    }),
  ];

  return { html, text: textLines.join('\n') };
}
