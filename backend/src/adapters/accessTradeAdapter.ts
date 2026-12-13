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
  if (lower.includes('tiktok') || lower.includes('tik tok')) return 'tiktok';
  return 'other';
}

function parseRemainingRatio(item: Record<string, unknown>): number | null {
  const pct = Number(item.remaining_percentage ?? item.remain_percent ?? NaN);
  if (Number.isFinite(pct) && pct >= 0 && pct <= 100) {
    return Math.max(0, Math.min(1, pct / 100));
  }
  const remain = Number(item.remain ?? item.remaining ?? NaN);
  const total = Number(item.total ?? item.quantity ?? NaN);
  if (Number.isFinite(remain) && Number.isFinite(total) && total > 0 && remain >= 0) {
    return Math.max(0, Math.min(1, remain / total));
  }
  return null;
}

async function fetchEndpointRows(url: string, apiKey: string): Promise<Array<Record<string, unknown>>> {
  const res = await fetch(url, {
    headers: {
      Authorization: `Token ${apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(10_000),
  });

  if (!res.ok) {
    throw new Error(`AccessTrade API (${url}) returned HTTP ${res.status}`);
  }

  const payload = (await res.json()) as { data?: Array<Record<string, unknown>> };
  return Array.isArray(payload.data) ? payload.data : [];
}

export const accessTradeAdapter: VoucherAdapter = {
  name: 'accesstrade',
  label: 'AccessTrade VN API',
  isConfigured(config: AppConfig): boolean {
    return config.accessTradeApiKey.trim().length > 0;
  },
  async fetchVouchers(config: AppConfig, _db: DatabaseSync, now: Date): Promise<IncomingVoucher[]> {
    if (!this.isConfigured(config, _db)) return [];

    const apiKey = config.accessTradeApiKey.trim();
    const endpoints = [
      'https://api.accesstrade.vn/v1/offers_informations/coupon_hot?limit=60',
      'https://api.accesstrade.vn/v1/offers_informations?status=1&limit=60',
    ];

    const settled = await Promise.allSettled(endpoints.map((u) => fetchEndpointRows(u, apiKey)));
    const allRows: Array<Record<string, unknown>> = [];
    const errors: string[] = [];

    for (const s of settled) {
      if (s.status === 'fulfilled') allRows.push(...s.value);
      else errors.push(s.reason instanceof Error ? s.reason.message : String(s.reason));
    }

    if (allRows.length === 0 && errors.length === endpoints.length) {
      throw new Error(errors.join('; '));
    }

    const results: IncomingVoucher[] = [];
    const seenExtIds = new Set<string>();

    for (const item of allRows) {
      const baseTitle = String(item.name ?? item.title ?? 'Ưu đãi AccessTrade');
      const baseDesc = String(item.content ?? item.description ?? '');
      const merchant = String(item.merchant ?? item.campaign ?? '');
      const startsAt = item.start_time ? new Date(String(item.start_time)).toISOString() : now.toISOString();
      const expiresAt = item.end_time
        ? new Date(String(item.end_time)).toISOString()
        : new Date(now.getTime() + 12 * 3600 * 1000).toISOString();
      const remainingRatio = parseRemainingRatio(item);

      const couponArr = Array.isArray(item.coupons) && item.coupons.length > 0 ? item.coupons : [null];
      for (let idx = 0; idx < couponArr.length; idx += 1) {
        const coupon = (couponArr[idx] as Record<string, unknown> | null) ?? {};
        const couponDesc = String(coupon.coupon_desc ?? '');
        const couponSave = String(coupon.coupon_save ?? '');
        const combinedText = `${baseTitle} ${couponDesc} ${couponSave} ${baseDesc} ${merchant}`;
        const meta = extractDiscountMeta(combinedText);

        const explicitCode = String(coupon.coupon_code ?? item.coupon_code ?? '').trim();
        const code = explicitCode || meta.code;
        const discountPercent =
          Number(item.discount_percentage ?? 0) > 0 ? Number(item.discount_percentage) : meta.discountPercent;
        if (discountPercent <= 0) continue;

        const extId = `at_${String(item.id ?? merchant)}_${code}_${idx}`;
        if (seenExtIds.has(extId)) continue;
        seenExtIds.add(extId);

        results.push({
          externalId: extId,
          platform: mapMerchantToPlatform(merchant || baseTitle),
          code,
          title: couponDesc ? `${baseTitle} — ${couponDesc}`.slice(0, 180) : baseTitle,
          description: [couponSave, baseDesc].filter(Boolean).join(' • ').slice(0, 400),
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
          remainingRatio,
        });
      }
    }

    return results;
  },
};
