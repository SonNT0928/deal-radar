import { DatabaseSync } from 'node:sqlite';
import { XMLParser } from 'fast-xml-parser';
import { AppConfig } from '../config.js';
import { listCustomFeeds } from '../db.js';
import { IncomingVoucher, Platform } from '../types.js';
import { extractDiscountMeta } from '../utils/vnTime.js';
import { VoucherAdapter } from './types.js';

const xmlParser = new XMLParser({ ignoreAttributes: false });

function isSafeHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function asArray<T>(val: T | T[] | undefined): T[] {
  if (!val) return [];
  return Array.isArray(val) ? val : [val];
}

export const customFeedAdapter: VoucherAdapter = {
  name: 'custom_feeds',
  label: 'Custom RSS / JSON Feeds',
  isConfigured(_config: AppConfig, db: DatabaseSync): boolean {
    return listCustomFeeds(db).some((f) => f.enabled);
  },
  async fetchVouchers(_config: AppConfig, db: DatabaseSync, now: Date): Promise<IncomingVoucher[]> {
    const feeds = listCustomFeeds(db).filter((f) => f.enabled && isSafeHttpUrl(f.url));
    if (feeds.length === 0) return [];

    const results: IncomingVoucher[] = [];

    for (const feed of feeds) {
      try {
        const res = await fetch(feed.url, {
          headers: { Accept: 'application/json, application/rss+xml, application/xml, text/xml' },
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) continue;

        const text = await res.text();
        if (feed.kind === 'json') {
          const parsed = JSON.parse(text) as unknown;
          const items = Array.isArray(parsed)
            ? parsed
            : Array.isArray((parsed as Record<string, unknown>)?.items)
              ? ((parsed as Record<string, unknown>).items as Array<Record<string, unknown>>)
              : Array.isArray((parsed as Record<string, unknown>)?.vouchers)
                ? ((parsed as Record<string, unknown>).vouchers as Array<Record<string, unknown>>)
                : [];

          for (let idx = 0; idx < items.length; idx += 1) {
            const raw = items[idx] as Record<string, unknown>;
            const title = String(raw.title ?? raw.name ?? '');
            const desc = String(raw.description ?? raw.content ?? '');
            if (!title) continue;
            const meta = extractDiscountMeta(`${title} ${desc}`);
            const discountPercent = Number(raw.discountPercent ?? raw.discount ?? meta.discountPercent);
            if (!Number.isFinite(discountPercent) || discountPercent <= 0) continue;

            results.push({
              externalId: String(raw.id ?? `feed_${feed.id}_${idx}`),
              platform: (raw.platform as Platform) || meta.platform || feed.platformHint || 'other',
              code: String(raw.code ?? meta.code),
              title,
              description: desc,
              discountPercent,
              maxDiscountVnd:
                raw.maxDiscountVnd !== undefined ? Number(raw.maxDiscountVnd) : meta.maxDiscountVnd,
              minOrderVnd: raw.minOrderVnd !== undefined ? Number(raw.minOrderVnd) : meta.minOrderVnd,
              category: String(raw.category ?? 'Custom Feed'),
              affiliateUrl: String(raw.url ?? raw.link ?? feed.url),
              sourceName: feed.name,
              isDemo: false,
              isFlashHour: Boolean(raw.isFlashHour ?? meta.isFlashHour),
              flashSlot: raw.flashSlot ? String(raw.flashSlot) : meta.flashSlot,
              startsAt: raw.startsAt ? new Date(String(raw.startsAt)).toISOString() : now.toISOString(),
              expiresAt: raw.expiresAt
                ? new Date(String(raw.expiresAt)).toISOString()
                : new Date(now.getTime() + 6 * 3600 * 1000).toISOString(),
              remainingRatio: null,
            });
          }
        } else {
          const parsedXml = xmlParser.parse(text) as Record<string, unknown>;
          const rssItems = asArray(
            ((parsedXml.rss as Record<string, unknown> | undefined)?.channel as Record<string, unknown> | undefined)
              ?.item as Record<string, unknown> | Array<Record<string, unknown>> | undefined
          );
          const atomEntries = asArray(
            (parsedXml.feed as Record<string, unknown> | undefined)?.entry as
              | Record<string, unknown>
              | Array<Record<string, unknown>>
              | undefined
          );
          const allEntries = [...rssItems, ...atomEntries];

          for (let idx = 0; idx < allEntries.length; idx += 1) {
            const entry = allEntries[idx];
            const title = String(entry.title ?? '');
            const desc = String(entry.description ?? entry.summary ?? '');
            if (!title) continue;
            const meta = extractDiscountMeta(`${title} ${desc}`);
            if (meta.discountPercent <= 0) continue;

            const linkVal =
              typeof entry.link === 'string'
                ? entry.link
                : String((entry.link as Record<string, unknown> | undefined)?.['@_href'] ?? feed.url);

            results.push({
              externalId: String(entry.guid ?? entry.id ?? `rss_${feed.id}_${idx}`),
              platform: meta.platform ?? feed.platformHint ?? 'other',
              code: meta.code,
              title,
              description: desc.replace(/<[^>]*>/g, '').slice(0, 280),
              discountPercent: meta.discountPercent,
              maxDiscountVnd: meta.maxDiscountVnd,
              minOrderVnd: meta.minOrderVnd,
              category: feed.name,
              affiliateUrl: linkVal,
              sourceName: feed.name,
              isDemo: false,
              isFlashHour: meta.isFlashHour,
              flashSlot: meta.flashSlot,
              startsAt: now.toISOString(),
              expiresAt: new Date(now.getTime() + 8 * 3600 * 1000).toISOString(),
              remainingRatio: null,
            });
          }
        }
      } catch {
        // Isolate individual broken feed without failing entire scan
      }
    }

    return results;
  },
};
