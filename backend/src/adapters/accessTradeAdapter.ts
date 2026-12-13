import { DatabaseSync } from 'node:sqlite';
import { AppConfig } from '../config.js';
import { IncomingVoucher, Platform } from '../types.js';
import { extractDiscountMeta } from '../utils/vnTime.js';
import { VoucherAdapter } from './types.js';

function mapMerchantToPlatform(merchant: string): Platform {
  const lower = merchant.toLowerCase();
  if (lower.includes('shopee')) return 'shopee';
  if (lower.includes('lazada')) return 'lazada';
  if (lower.includes('tiki')) return 'tiki';
  if (lower.includes('tiktok')) return 'tiktok';
  return 'other';
}

export const accessTradeAdapter: VoucherAdapter = {
  name: 'accesstrade',
  label: 'AccessTrade VN API',
  isConfigured(config: AppConfig): boolean {
    return config.accessTradeApiKey.trim().length > 0;
  },
  async fetchVouchers(config: AppConfig, _db: DatabaseSync, now: Date): Promise<IncomingVoucher[]> {
    if (!this.isConfigured(config, _db)) return [];

    const url = 'https://api.accesstrade.vn/v1/offers_informations/coupon?limit=60&is_hot=1';
    const res = await fetch(url, {
      headers: {
        Authorization: `Token ${config.accessTradeApiKey.trim()}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      throw new Error(`AccessTrade API returned HTTP ${res.status}`);
    }

    const payload = (await res.json()) as { data?: Array<Record<string, unknown>> };
    const rows = Array.isArray(payload.data) ? payload.data : [];
    const results: IncomingVoucher[] = [];

    for (const item of rows) {
      const title = String(item.name ?? item.title ?? 'Ưu đãi AccessTrade');
      const desc = String(item.content ?? item.description ?? '');
      const merchant = String(item.merchant ?? item.campaign ?? '');
      const meta = extractDiscountMeta(`${title} ${desc} ${merchant}`);
      const couponArr = Array.isArray(item.coupons) ? item.coupons : [];
      const firstCoupon = (couponArr[0] as Record<string, unknown> | undefined) ?? {};
      const explicitCode = String(firstCoupon.coupon_code ?? item.coupon_code ?? '').trim();
      const code = explicitCode || meta.code;

      const discountPercent =
        Number(item.discount_percentage ?? 0) > 0 ? Number(item.discount_percentage) : meta.discountPercent;
      if (discountPercent <= 0) continue;

      const startsAt = item.start_time ? new Date(String(item.start_time)).toISOString() : now.toISOString();
      const expiresAt = item.end_time
        ? new Date(String(item.end_time)).toISOString()
        : new Date(now.getTime() + 12 * 3600 * 1000).toISOString();

      results.push({
        externalId: `at_${String(item.id ?? `${merchant}_${code}`)}`,
        platform: mapMerchantToPlatform(merchant || title),
        code,
        title,
        description: desc,
        discountPercent,
        maxDiscountVnd: meta.maxDiscountVnd,
        minOrderVnd: meta.minOrderVnd,
        category: String(item.category ?? 'Toàn sàn'),
        affiliateUrl: String(item.aff_link ?? item.link ?? 'https://accesstrade.vn'),
        sourceName: 'AccessTrade VN',
        isDemo: false,
        isFlashHour: meta.isFlashHour,
        flashSlot: meta.flashSlot,
        startsAt,
        expiresAt,
        remainingRatio: null,
      });
    }

    return results;
  },
};
