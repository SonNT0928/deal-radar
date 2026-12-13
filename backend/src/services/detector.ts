import { AlertRule, AlertType, Voucher } from '../types.js';
import { getIctParts, isSpecialSaleDay } from '../utils/vnTime.js';

export interface PendingAlert {
  alertType: AlertType;
  subject: string;
  headline: string;
  reason: string;
  vouchers: Voucher[];
}

export function evaluateAlerts(
  unnotifiedVouchers: Voucher[],
  rules: AlertRule,
  now: Date = new Date(),
  lastSurgeSentAt: Date | null = null
): PendingAlert[] {
  const nowMs = now.getTime();
  const allowedPlatforms = new Set(rules.platforms);

  const eligible = unnotifiedVouchers.filter((v) => {
    if (v.notifiedEmail) return false;
    if (!allowedPlatforms.has(v.platform)) return false;
    if (v.discountPercent < rules.minDiscountPercent) return false;
    const expiresMs = new Date(v.expiresAt).getTime();
    return Number.isFinite(expiresMs) && expiresMs > nowMs;
  });

  if (eligible.length === 0) return [];

  const alerts: PendingAlert[] = [];
  const assignedIds = new Set<number>();
  const specialInfo = isSpecialSaleDay(now);
  const ict = getIctParts(now);
  const dateLabel = `${String(ict.day).padStart(2, '0')}/${String(ict.month).padStart(2, '0')}`;

  // 1. FLASH_HOUR_DROP: urgent time-boxed codes active now or dropping within notifyFlashBeforeMinutes
  const flashLeadMs = Math.max(1, rules.notifyFlashBeforeMinutes) * 60 * 1000;
  const flashCandidates = eligible.filter((v) => {
    if (!v.isFlashHour) return false;
    const startsMs = new Date(v.startsAt).getTime();
    if (!Number.isFinite(startsMs)) return false;
    return startsMs <= nowMs + flashLeadMs;
  });

  if (flashCandidates.length > 0) {
    for (const v of flashCandidates) assignedIds.add(v.id);
    const maxPct = Math.max(...flashCandidates.map((v) => v.discountPercent));
    const slots = [...new Set(flashCandidates.map((v) => v.flashSlot).filter(Boolean))].join(', ');
    alerts.push({
      alertType: 'FLASH_HOUR_DROP',
      subject: `⚡ [Giờ Vàng ${slots || 'Sắp Mở'}] ${flashCandidates.length} mã giảm tới ${maxPct}% (nhanh hết!)`,
      headline: `Mã Giờ Vàng sắp tung / đang mở (${slots || 'Khung đặc biệt'})`,
      reason: `Các mã này chỉ xuất hiện theo khung giờ nhất định và hết lượt rất nhanh. Hãy lưu và áp dụng ngay!`,
      vouchers: flashCandidates,
    });
  }

  const remainingAfterFlash = eligible.filter((v) => !assignedIds.has(v.id));
  const cooldownMs = Math.max(1, rules.cooldownMinutes) * 60 * 1000;
  const surgeCooldownReady = !lastSurgeSentAt || nowMs - lastSurgeSentAt.getTime() >= cooldownMs;

  // 2. NORMAL_DAY_SURGE: Multiple big vouchers on a regular (non-double/15/25) day
  if (!specialInfo.isSpecial && surgeCooldownReady) {
    const windowMs = Math.max(5, rules.surgeWindowMinutes) * 60 * 1000;
    const windowDeals = remainingAfterFlash.filter((v) => {
      const seenMs = new Date(v.firstSeenAt).getTime();
      return !Number.isFinite(seenMs) || nowMs - seenMs <= windowMs;
    });

    if (windowDeals.length >= rules.normalDaySurgeCount) {
      for (const v of windowDeals) assignedIds.add(v.id);
      const maxPct = Math.max(...windowDeals.map((v) => v.discountPercent));
      alerts.push({
        alertType: 'NORMAL_DAY_SURGE',
        subject: `🔥 [Ngày thường ${dateLabel}] Đột biến ${windowDeals.length} mã giảm ${rules.minDiscountPercent}%–${maxPct}%!`,
        headline: `Phát hiện đột biến mã giảm lớn ngày thường (${dateLabel})`,
        reason: `Hôm nay không phải ngày siêu sale nhưng hệ thống vừa bắt được ${windowDeals.length} mã giảm từ ${rules.minDiscountPercent}% trở lên trong ${rules.surgeWindowMinutes} phút gần đây.`,
        vouchers: windowDeals,
      });
    }
  }

  // 3. MEGA_VOUCHER: Any single voucher >= megaDiscountPercent (default 30%) not already alerted
  const megaDeals = eligible.filter((v) => !assignedIds.has(v.id) && v.discountPercent >= rules.megaDiscountPercent);
  if (megaDeals.length > 0) {
    for (const v of megaDeals) assignedIds.add(v.id);
    const maxPct = Math.max(...megaDeals.map((v) => v.discountPercent));
    alerts.push({
      alertType: 'MEGA_VOUCHER',
      subject: `💥 [Siêu Mã ${maxPct}%] Xuất hiện ${megaDeals.length} ưu đãi giảm cực sâu (>=${rules.megaDiscountPercent}%)`,
      headline: `Mã giảm giá siêu khủng từ ${rules.megaDiscountPercent}% trở lên`,
      reason: `Phát hiện ${megaDeals.length} mã giảm sâu đạt ngưỡng ưu tiên (>=${rules.megaDiscountPercent}%).`,
      vouchers: megaDeals,
    });
  }

  // 4. SPECIAL_DAY_DIGEST: Batch remaining qualifying vouchers on special sale days (1/1, 2/2, ..., 12/12, 15, 25)
  const remainingSpecial = eligible.filter((v) => !assignedIds.has(v.id));
  if (specialInfo.isSpecial && remainingSpecial.length > 0 && surgeCooldownReady) {
    for (const v of remainingSpecial) assignedIds.add(v.id);
    const maxPct = Math.max(...remainingSpecial.map((v) => v.discountPercent));
    alerts.push({
      alertType: 'SPECIAL_DAY_DIGEST',
      subject: `🎉 [${specialInfo.label}] Tổng hợp ${remainingSpecial.length} mã giảm tới ${maxPct}%`,
      headline: `${specialInfo.label} — Tổng hợp mã lớn`,
      reason: `Hôm nay là ${specialInfo.label}. Dưới đây là ${remainingSpecial.length} mã giảm từ ${rules.minDiscountPercent}% trở lên vừa cập nhật.`,
      vouchers: remainingSpecial,
    });
  }

  return alerts;
}
