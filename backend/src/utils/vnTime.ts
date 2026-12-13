import crypto from 'node:crypto';
import { Platform } from '../types.js';

export const ICT_TIMEZONE = 'Asia/Ho_Chi_Minh';
export const DEFAULT_FLASH_SLOTS = ['00:00', '09:00', '12:00', '15:00', '18:00', '20:00', '21:00', '22:00'];

export interface IctDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  dateStr: string;
}

export function getIctParts(date: Date = new Date()): IctDateParts {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: ICT_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  const parts = formatter.formatToParts(date);
  const getNum = (type: Intl.DateTimeFormatPartTypes): number => {
    const found = parts.find((p) => p.type === type)?.value ?? '0';
    return Number.parseInt(found, 10);
  };

  const year = getNum('year');
  const month = getNum('month');
  const day = getNum('day');
  let hour = getNum('hour');
  if (hour === 24) hour = 0;
  const minute = getNum('minute');
  const second = getNum('second');

  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    dateStr: `${year}-${pad(month)}-${pad(day)}`,
  };
}

export function makeIctIso(year: number, month: number, day: number, hour: number, minute = 0, second = 0): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const d = new Date(`${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}+07:00`);
  return d.toISOString();
}

export function isSpecialSaleDay(date: Date = new Date()): { isSpecial: boolean; label: string | null } {
  const { month, day } = getIctParts(date);
  if (day === month) {
    return { isSpecial: true, label: `Siêu Sale ${day}/${month}` };
  }
  if (day === 15) {
    return { isSpecial: true, label: 'Sale Giữa Tháng (Ngày 15)' };
  }
  if (day === 25) {
    return { isSpecial: true, label: 'Sale Lương Về (Ngày 25)' };
  }
  return { isSpecial: false, label: null };
}

export function computeVoucherFingerprint(input: {
  platform: Platform;
  code: string;
  discountPercent: number;
  flashSlot: string | null;
  startsAt: string;
}): string {
  const ictDate = getIctParts(new Date(input.startsAt)).dateStr;
  const raw = [
    input.platform.toLowerCase(),
    input.code.trim().toUpperCase(),
    String(Math.round(input.discountPercent)),
    input.flashSlot ?? 'ALL_DAY',
    ictDate,
  ].join('|');
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32);
}

export function getSlotBounds(
  slot: string,
  now: Date = new Date()
): { startsAt: Date; endsAt: Date; status: 'passed' | 'active' | 'upcoming' } {
  const [hhStr, mmStr] = slot.split(':');
  const hour = Number.parseInt(hhStr || '0', 10);
  const minute = Number.parseInt(mmStr || '0', 10);
  const parts = getIctParts(now);

  const startsAt = new Date(makeIctIso(parts.year, parts.month, parts.day, hour, minute, 0));
  const endsAt = new Date(startsAt.getTime() + 45 * 60 * 1000);

  if (now.getTime() >= startsAt.getTime() && now.getTime() <= endsAt.getTime()) {
    return { startsAt, endsAt, status: 'active' };
  }
  if (now.getTime() < startsAt.getTime()) {
    return { startsAt, endsAt, status: 'upcoming' };
  }
  return { startsAt, endsAt, status: 'passed' };
}

export interface ParsedVoucherMeta {
  discountPercent: number;
  maxDiscountVnd: number | null;
  minOrderVnd: number | null;
  code: string;
  platform: Platform | null;
  flashSlot: string | null;
  isFlashHour: boolean;
}

function parseVietnameseMoney(numRaw: string, unitRaw: string | undefined): number {
  const unit = (unitRaw ?? '').toLowerCase();
  const isGroupedThousands = /^\d{1,3}(?:[.,]\d{3})+$/.test(numRaw);

  let val: number;
  if (isGroupedThousands && unit !== 'tr' && unit !== 'triệu' && unit !== 'm') {
    val = Number.parseInt(numRaw.replace(/[.,]/g, ''), 10);
  } else {
    val = Number.parseFloat(numRaw.replace(',', '.'));
  }

  if (!Number.isFinite(val) || val <= 0) return 0;
  if (unit === 'tr' || unit === 'triệu' || unit === 'm') return Math.round(val * 1_000_000);
  if (unit === 'k' || unit === 'nghìn') return Math.round(val * 1_000);
  if (val < 1000 && unit !== 'vnđ' && unit !== 'vnd' && unit !== 'đ') {
    return Math.round(val * 1_000);
  }
  return Math.round(val);
}

export function extractDiscountMeta(text: string): ParsedVoucherMeta {
  const lower = text.toLowerCase();

  let platform: Platform | null = null;
  if (lower.includes('shopee')) platform = 'shopee';
  else if (lower.includes('lazada')) platform = 'lazada';
  else if (lower.includes('tiki')) platform = 'tiki';
  else if (
    lower.includes('tiktok') ||
    lower.includes('tik tok') ||
    lower.includes('ttshop') ||
    lower.includes('tokshop')
  ) {
    platform = 'tiktok';
  }

  // Extract discount percentage e.g. "25%", "giảm 30%", "hoàn xu 20%"
  let discountPercent = 0;
  const pctMatches = [...text.matchAll(/(\d{1,2})\s*%/g)];
  for (const m of pctMatches) {
    const val = Number.parseInt(m[1], 10);
    if (val > discountPercent && val <= 95) {
      discountPercent = val;
    }
  }

  // Max discount e.g. "tối đa 100K", "tối đa 1,000,000 VNĐ", "giảm tối đa 1tr"
  let maxDiscountVnd: number | null = null;
  const maxMatch = text.match(
    /(?:tối đa|toi da|max|đến)\s*(\d{1,3}(?:[.,]\d{3})+|\d+(?:[.,]\d+)?)\s*(tr|triệu|k|nghìn|vnđ|vnd|đ)?/i
  );
  if (maxMatch) {
    const parsed = parseVietnameseMoney(maxMatch[1], maxMatch[2]);
    if (parsed > 0) maxDiscountVnd = parsed;
  }

  // Min order e.g. "đơn từ 200K", "đơn tối thiểu 2,000,000 VNĐ"
  let minOrderVnd: number | null = null;
  const minMatch = text.match(
    /(?:đơn từ|don tu|đơn tối thiểu|tối thiểu|toi thieu|cho đơn|từ)\s*(\d{1,3}(?:[.,]\d{3})+|\d+(?:[.,]\d+)?)\s*(tr|triệu|k|nghìn|vnđ|vnd|đ)?/i
  );
  if (minMatch) {
    const parsed = parseVietnameseMoney(minMatch[1], minMatch[2]);
    if (parsed > 0) minOrderVnd = parsed;
  }

  // Voucher code e.g. "mã SHP25VIP", "code: LAZ30FLASH"
  let code = 'AUTO_APPLY';
  const codeMatch = text.match(/(?:mã|ma|code|voucher)\s*[:\-]?\s*([A-Z0-9]{4,20})\b/i);
  if (codeMatch) {
    code = codeMatch[1].toUpperCase();
  }

  // Flash hour e.g. "khung 12h", "lúc 20:00", "0h", "flash"
  let flashSlot: string | null = null;
  const slotMatch = text.match(/(?:khung|lúc|luc|giờ|gio|vào)\s*(\d{1,2})(?:h|:00)?\b/i);
  if (slotMatch) {
    const hr = Number.parseInt(slotMatch[1], 10);
    if (hr >= 0 && hr <= 23) {
      flashSlot = `${String(hr).padStart(2, '0')}:00`;
    }
  }

  const isFlashHour =
    flashSlot !== null ||
    lower.includes('flash') ||
    lower.includes('giờ vàng') ||
    lower.includes('gio vang') ||
    lower.includes('mega live') ||
    lower.includes('live giờ vàng') ||
    lower.includes('nhanh hết');

  return {
    discountPercent,
    maxDiscountVnd,
    minOrderVnd,
    code,
    platform,
    flashSlot,
    isFlashHour,
  };
}

/**
 * Unwrap AccessTrade/isclix deep-link wrappers to the direct merchant URL
 * when the inner URL uses a safe http/https scheme.
 */
export function unwrapAffiliateUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const isWrapper =
      host === 'isclix.com' ||
      host.endsWith('.isclix.com') ||
      host === 'accesstrade.com.vn' ||
      host.endsWith('.accesstrade.com.vn') ||
      host === 'accesstrade.vn' ||
      host.endsWith('.accesstrade.vn');
    if (isWrapper) {
      const inner = parsed.searchParams.get('url') ?? parsed.searchParams.get('redirect');
      if (inner) {
        const innerUrl = new URL(inner);
        if (innerUrl.protocol === 'http:' || innerUrl.protocol === 'https:') {
          return innerUrl.toString();
        }
      }
    }
  } catch {
    // Keep original URL if parsing fails
  }
  return rawUrl;
}
