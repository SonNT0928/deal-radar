import { HotTier } from '../types.js';

export interface ScoreInput {
  discountPercent: number;
  maxDiscountVnd: number | null;
  minOrderVnd: number | null;
  isFlashHour: boolean;
  remainingRatio: number | null;
  isSpecialSaleDay: boolean;
}

export interface ScoreResult {
  score: number;
  tier: HotTier;
  reasons: string[];
}

export function scoreVoucher(input: ScoreInput): ScoreResult {
  let score = 0;
  const reasons: string[] = [];

  // 1. Discount percentage weight (max 40)
  if (input.discountPercent >= 40) {
    score += 40;
    reasons.push(`Giảm cực sâu ${input.discountPercent}%`);
  } else if (input.discountPercent >= 30) {
    score += 34;
    reasons.push(`Giảm sâu ${input.discountPercent}%`);
  } else if (input.discountPercent >= 25) {
    score += 27;
    reasons.push(`Giảm cao ${input.discountPercent}%`);
  } else if (input.discountPercent >= 20) {
    score += 20;
    reasons.push(`Giảm tốt ${input.discountPercent}%`);
  } else if (input.discountPercent >= 15) {
    score += 10;
  }

  // 2. Max discount cap in VND (max 20)
  if (input.maxDiscountVnd === null) {
    score += 20;
    reasons.push('Không giới hạn trần giảm');
  } else if (input.maxDiscountVnd >= 300_000) {
    score += 20;
    reasons.push(`Giảm tối đa ${Math.round(input.maxDiscountVnd / 1000)}K`);
  } else if (input.maxDiscountVnd >= 150_000) {
    score += 15;
    reasons.push(`Giảm tối đa ${Math.round(input.maxDiscountVnd / 1000)}K`);
  } else if (input.maxDiscountVnd >= 80_000) {
    score += 10;
  } else if (input.maxDiscountVnd >= 30_000) {
    score += 5;
  }

  // 3. Value ratio: maxDiscount / minOrder (max 15)
  if (input.minOrderVnd === null || input.minOrderVnd <= 0) {
    score += 15;
    reasons.push('Đơn tối thiểu 0đ');
  } else {
    const effectiveMax = input.maxDiscountVnd ?? input.minOrderVnd * (input.discountPercent / 100);
    const ratio = effectiveMax / input.minOrderVnd;
    if (ratio >= 0.4) {
      score += 12;
      reasons.push('Tỷ lệ hoàn/giảm rất hời');
    } else if (ratio >= 0.25) {
      score += 8;
    } else if (input.minOrderVnd <= 200_000) {
      score += 6;
      reasons.push('Dễ đạt đơn tối thiểu');
    }
  }

  // 4. Urgency / Flash Hour & scarcity (max 15)
  if (input.isFlashHour) {
    score += 10;
    reasons.push('Mã Giờ Vàng nhanh hết');
  }
  if (input.remainingRatio !== null) {
    if (input.remainingRatio <= 0.25) {
      score += 5;
      reasons.push('Sắp hết lượt');
    } else if (input.remainingRatio <= 0.5) {
      score += 3;
    }
  }

  // 5. Normal-day rarity bonus (max 10)
  if (!input.isSpecialSaleDay && input.discountPercent >= 20) {
    score += 10;
    reasons.push('Hiếm có ngày thường');
  }

  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  let tier: HotTier = 'NORMAL';
  if (clamped >= 82) tier = 'SUPER_HOT';
  else if (clamped >= 70) tier = 'HOT';
  else if (clamped >= 55) tier = 'GOOD';

  return {
    score: clamped,
    tier,
    reasons: reasons.slice(0, 4),
  };
}
