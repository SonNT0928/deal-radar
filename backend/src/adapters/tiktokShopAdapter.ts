import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { AppConfig } from '../config.js';
import { IncomingVoucher } from '../types.js';
import { extractDiscountMeta } from '../utils/vnTime.js';
import { VoucherAdapter } from './types.js';

function signTikTokRequest(
  appSecret: string,
  apiPath: string,
  params: Record<string, string>
): string {
  const sortedKeys = Object.keys(params).sort();
  const paramStr = sortedKeys.map((k) => `${k}${params[k]}`).join('');
  const input = `${appSecret}${apiPath}${paramStr}${appSecret}`;
  return crypto.createHmac('sha256', appSecret).update(input).digest('hex');
}

export const tiktokShopAdapter: VoucherAdapter = {
  name: 'tiktok_shop_affiliate',
  label: 'TikTok Shop Open API',
  isConfigured(config: AppConfig): boolean {
    return config.tiktokAppKey.trim().length > 0 && config.tiktokAppSecret.trim().length > 0;
  },
  async fetchVouchers(config: AppConfig, _db: DatabaseSync, now: Date): Promise<IncomingVoucher[]> {
    if (!this.isConfigured(config, _db)) return [];

    const apiPath = '/promotion/202309/activities/search';
    const timestamp = String(Math.floor(Date.now() / 1000));
    const params: Record<string, string> = {
      app_key: config.tiktokAppKey.trim(),
      timestamp,
    };
    const sign = signTikTokRequest(config.tiktokAppSecret.trim(), apiPath, params);
    const qs = new URLSearchParams({ ...params, sign }).toString();
    const base = config.tiktokApiBase.replace(/\/+$/, '');

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
    if (config.tiktokAccessToken.trim().length > 0) {
      headers['x-tts-access-token'] = config.tiktokAccessToken.trim();
    }

    const res = await fetch(`${base}${apiPath}?${qs}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ status: 'ONGOING', page_size: 40 }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      throw new Error(`TikTok Shop Open API returned HTTP ${res.status}`);
    }

    const payload = (await res.json()) as {
      data?: { activities?: Array<Record<string, unknown>>; vouchers?: Array<Record<string, unknown>> };
    };
    const rows = payload.data?.vouchers ?? payload.data?.activities ?? [];
    const results: IncomingVoucher[] = [];

    for (const row of rows) {
      const title = String(row.title ?? row.activity_name ?? 'Ưu đãi TikTok Shop');
      const desc = String(row.description ?? 'Ưu đãi chính thức từ TikTok Shop Open API');
      const meta = extractDiscountMeta(`${title} ${desc}`);
      const discountPercent =
        Number(row.discount_percentage ?? row.discount_rate ?? 0) > 0
          ? Number(row.discount_percentage ?? row.discount_rate)
          : meta.discountPercent;
      if (discountPercent <= 0) continue;

      const startsAt = row.begin_time
        ? new Date(Number(row.begin_time) * 1000).toISOString()
        : now.toISOString();
      const expiresAt = row.end_time
        ? new Date(Number(row.end_time) * 1000).toISOString()
        : new Date(now.getTime() + 8 * 3600 * 1000).toISOString();

      results.push({
        externalId: `tt_${String(row.id ?? row.activity_id ?? title)}`,
        platform: 'tiktok',
        code: String(row.voucher_code ?? row.code ?? meta.code),
        title,
        description: desc,
        discountPercent,
        maxDiscountVnd: meta.maxDiscountVnd,
        minOrderVnd: meta.minOrderVnd,
        category: String(row.activity_type ?? 'TikTok Shop'),
        affiliateUrl: String(row.promotion_url ?? 'https://www.tiktok.com/shop'),
        sourceName: 'TikTok Shop Open API',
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
