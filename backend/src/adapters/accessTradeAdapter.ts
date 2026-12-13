import { DatabaseSync } from 'node:sqlite';
import { AppConfig } from '../config.js';
import { IncomingVoucher, Platform } from '../types.js';
import { extractDiscountMeta, unwrapAffiliateUrl } from '../utils/vnTime.js';
import { VoucherAdapter } from './types.js';

const TARGET_PLATFORMS: Array<{ platform: Platform; keywords: string[]; fallbackSlug: string }> = [
  { platform: 'shopee', keywords: ['shopee'], fallbackSlug: 'shopee' },
  { platform: 'lazada', keywords: ['lazada'], fallbackSlug: 'lazada' },
  { platform: 'tiki', keywords: ['tiki'], fallbackSlug: 'tiki' },
  { platform: 'tiktok', keywords: ['tiktok', 'tik tok'], fallbackSlug: 'tiktok' },
];

interface MerchantTarget {
  platform: Platform;
  merchantParam: string;
}

const MERCHANT_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
let cachedMerchants: { expiresAt: number; targets: MerchantTarget[] } | null = null;

function mapMerchantToPlatform(text: string, fallbackHint?: Platform): Platform {
  const lower = text.toLowerCase();
  if (lower.includes('shopee')) return 'shopee';
  if (lower.includes('lazada')) return 'lazada';
  if (lower.includes('tiki')) return 'tiki';
  if (lower.includes('tiktok') || lower.includes('tik tok')) return 'tiktok';
  return fallbackHint ?? 'other';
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

async function resolveTargetMerchants(apiKey: string): Promise<MerchantTarget[]> {
  if (cachedMerchants && Date.now() < cachedMerchants.expiresAt) {
    return cachedMerchants.targets;
  }

  const resolved: MerchantTarget[] = [];
  try {
    const merchants = await fetchEndpointRows(
      'https://api.accesstrade.vn/v1/offers_informations/merchant_list',
      apiKey
    );

    for (const target of TARGET_PLATFORMS) {
      const matched = merchants.filter((m) => {
        const hay = `${String(m.display_name ?? '')} ${String(m.login_name ?? '')}`.toLowerCase();
        return target.keywords.some((kw) => hay.includes(kw));
      });

      if (matched.length > 0) {
        for (const m of matched.slice(0, 2)) {
          const merchantParam = String(m.login_name ?? m.id ?? target.fallbackSlug).trim();
          if (merchantParam) {
            resolved.push({ platform: target.platform, merchantParam });
          }
        }
      } else {
        resolved.push({ platform: target.platform, merchantParam: target.fallbackSlug });
      }
    }
  } catch {
    for (const target of TARGET_PLATFORMS) {
      resolved.push({ platform: target.platform, merchantParam: target.fallbackSlug });
    }
  }

  cachedMerchants = {
    expiresAt: Date.now() + MERCHANT_CACHE_TTL_MS,
    targets: resolved,
  };
  return resolved;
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
    const merchantTargets = await resolveTargetMerchants(apiKey);

    const requests: Array<{ url: string; hint?: Platform }> = [
      { url: 'https://api.accesstrade.vn/v1/offers_informations/coupon_hot?limit=60' },
      { url: 'https://api.accesstrade.vn/v1/offers_informations?status=1&limit=60' },
      ...merchantTargets.map((t) => ({
        url: `https://api.accesstrade.vn/v1/offers_informations?status=1&limit=40&merchant=${encodeURIComponent(
          t.merchantParam
        )}`,
        hint: t.platform,
      })),
    ];

    const settled = await Promise.allSettled(requests.map((r) => fetchEndpointRows(r.url, apiKey)));
    const allRows: Array<{ row: Record<string, unknown>; hint?: Platform }> = [];
    const errors: string[] = [];

    for (let i = 0; i < settled.length; i += 1) {
      const s = settled[i];
      if (s.status === 'fulfilled') {
        for (const row of s.value) {
          allRows.push({ row, hint: requests[i].hint });
        }
      } else {
        errors.push(s.reason instanceof Error ? s.reason.message : String(s.reason));
      }
    }

    if (allRows.length === 0 && errors.length === requests.length) {
      throw new Error(errors.join('; '));
    }

    const results: IncomingVoucher[] = [];
    const seenExtIds = new Set<string>();

    for (const { row: item, hint } of allRows) {
      const baseTitle = String(item.name ?? item.title ?? 'Ưu đãi AccessTrade');
      const baseDesc = String(item.content ?? item.description ?? '');
      const merchant = String(item.merchant ?? item.campaign ?? '');
      const domain = String(item.domain ?? '');
      const affLink = unwrapAffiliateUrl(String(item.link || item.aff_link || 'https://shopee.vn'));
      const startsAt = item.start_time ? new Date(String(item.start_time)).toISOString() : now.toISOString();
      const expiresAt = item.end_time
        ? new Date(String(item.end_time)).toISOString()
        : new Date(now.getTime() + 12 * 3600 * 1000).toISOString();
      const remainingRatio = parseRemainingRatio(item);

      const platform = mapMerchantToPlatform(`${merchant} ${domain} ${baseTitle} ${affLink}`, hint);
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
          platform,
          code,
          title: couponDesc ? `${baseTitle} — ${couponDesc}`.slice(0, 180) : baseTitle,
          description: [couponSave, baseDesc].filter(Boolean).join(' • ').slice(0, 400),
          discountPercent,
          maxDiscountVnd: meta.maxDiscountVnd,
          minOrderVnd: meta.minOrderVnd,
          category: String(item.category ?? 'Toàn sàn'),
          affiliateUrl: affLink,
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
