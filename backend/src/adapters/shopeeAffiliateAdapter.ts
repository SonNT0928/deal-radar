import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { AppConfig } from '../config.js';
import { IncomingVoucher } from '../types.js';
import { extractDiscountMeta } from '../utils/vnTime.js';
import { VoucherAdapter } from './types.js';

export const shopeeAffiliateAdapter: VoucherAdapter = {
  name: 'shopee_affiliate',
  label: 'Shopee Affiliate Open API',
  isConfigured(config: AppConfig): boolean {
    return config.shopeeAppId.trim().length > 0 && config.shopeeAppSecret.trim().length > 0;
  },
  async fetchVouchers(config: AppConfig, _db: DatabaseSync, now: Date): Promise<IncomingVoucher[]> {
    if (!this.isConfigured(config, _db)) return [];

    const query = `
      query {
        shopeeOfferV2(page: 1, limit: 30) {
          nodes {
            offerName
            commissionRate
            offerLink
            periodStartTime
            periodEndTime
            imageUrl
          }
        }
      }
    `;

    const body = JSON.stringify({ query });
    const timestamp = Math.floor(Date.now() / 1000);
    const factor = `${config.shopeeAppId.trim()}${timestamp}${body}${config.shopeeAppSecret.trim()}`;
    const signature = crypto.createHash('sha256').update(factor).digest('hex');

    const res = await fetch('https://open-api.affiliate.shopee.vn/graphql', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `SHA256 Credential=${config.shopeeAppId.trim()}, Timestamp=${timestamp}, Signature=${signature}`,
      },
      body,
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      throw new Error(`Shopee Affiliate API returned HTTP ${res.status}`);
    }

    const json = (await res.json()) as {
      data?: { shopeeOfferV2?: { nodes?: Array<Record<string, unknown>> } };
    };
    const nodes = json.data?.shopeeOfferV2?.nodes ?? [];
    const results: IncomingVoucher[] = [];

    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      const title = String(node.offerName ?? '');
      if (!title) continue;
      const meta = extractDiscountMeta(title);
      if (meta.discountPercent <= 0) continue;

      const startsAt = node.periodStartTime
        ? new Date(Number(node.periodStartTime) * 1000).toISOString()
        : now.toISOString();
      const expiresAt = node.periodEndTime
        ? new Date(Number(node.periodEndTime) * 1000).toISOString()
        : new Date(now.getTime() + 12 * 3600 * 1000).toISOString();

      results.push({
        externalId: `shp_${i}_${meta.code}_${meta.discountPercent}`,
        platform: 'shopee',
        code: meta.code,
        title,
        description: 'Ưu đãi chính thức từ Shopee Affiliate Open API',
        discountPercent: meta.discountPercent,
        maxDiscountVnd: meta.maxDiscountVnd,
        minOrderVnd: meta.minOrderVnd,
        category: 'Shopee Offer',
        affiliateUrl: String(node.offerLink ?? 'https://shopee.vn'),
        sourceName: 'Shopee Affiliate API',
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
