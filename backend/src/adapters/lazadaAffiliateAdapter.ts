import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { AppConfig } from '../config.js';
import { IncomingVoucher } from '../types.js';
import { extractDiscountMeta } from '../utils/vnTime.js';
import { VoucherAdapter } from './types.js';

export const lazadaAffiliateAdapter: VoucherAdapter = {
  name: 'lazada_affiliate',
  label: 'Lazada Open Platform API',
  isConfigured(config: AppConfig): boolean {
    return config.lazadaAppKey.trim().length > 0 && config.lazadaAppSecret.trim().length > 0;
  },
  async fetchVouchers(config: AppConfig, _db: DatabaseSync, now: Date): Promise<IncomingVoucher[]> {
    if (!this.isConfigured(config, _db)) return [];

    const apiPath = '/marketing/voucher/list';
    const params: Record<string, string> = {
      app_key: config.lazadaAppKey.trim(),
      sign_method: 'sha256',
      timestamp: String(Date.now()),
    };

    const sortedKeys = Object.keys(params).sort();
    const baseString = apiPath + sortedKeys.map((k) => `${k}${params[k]}`).join('');
    const sign = crypto
      .createHmac('sha256', config.lazadaAppSecret.trim())
      .update(baseString)
      .digest('hex')
      .toUpperCase();

    const qs = new URLSearchParams({ ...params, sign }).toString();
    const res = await fetch(`https://api.lazada.vn/rest${apiPath}?${qs}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      throw new Error(`Lazada Open API returned HTTP ${res.status}`);
    }

    const payload = (await res.json()) as { result?: { data?: Array<Record<string, unknown>> } };
    const rows = Array.isArray(payload.result?.data) ? payload.result.data : [];
    const results: IncomingVoucher[] = [];

    for (const row of rows) {
      const title = String(row.voucher_name ?? row.title ?? 'Ưu đãi Lazada');
      const desc = String(row.description ?? '');
      const meta = extractDiscountMeta(`${title} ${desc}`);
      const discountPercent =
        Number(row.discount_percentage ?? 0) > 0 ? Number(row.discount_percentage) : meta.discountPercent;
      if (discountPercent <= 0) continue;

      results.push({
        externalId: `laz_${String(row.voucher_id ?? title)}`,
        platform: 'lazada',
        code: String(row.voucher_code ?? meta.code),
        title,
        description: desc || 'Ưu đãi từ Lazada Open Platform',
        discountPercent,
        maxDiscountVnd: meta.maxDiscountVnd,
        minOrderVnd: meta.minOrderVnd,
        category: String(row.category_name ?? 'Lazada'),
        affiliateUrl: String(row.promotion_link ?? 'https://www.lazada.vn'),
        sourceName: 'Lazada Affiliate API',
        isDemo: false,
        isFlashHour: meta.isFlashHour,
        flashSlot: meta.flashSlot,
        startsAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + 12 * 3600 * 1000).toISOString(),
        remainingRatio: null,
      });
    }

    return results;
  },
};
