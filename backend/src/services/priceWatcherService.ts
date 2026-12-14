import { DatabaseSync } from 'node:sqlite';
import { AppConfig } from '../config.js';
import { insertAlertLog, listPushTokens } from '../db.js';
import {
  AlertLog,
  AutoTrackMode,
  BestVoucherEstimate,
  EmailMode,
  Platform,
  PriceHistoryPoint,
  PriceSignal,
  PriceSource,
  WatchedProduct,
} from '../types.js';
import { getIctParts, unwrapAffiliateUrl } from '../utils/vnTime.js';
import { renderPriceDropEmail } from './emailTemplate.js';
import { sendEmailAlert, sendExpoPushAlert } from './notifier.js';

const PRICE_ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const AUTO_CHECK_INTERVAL_MS = 60 * 60 * 1000;
const MIN_HTML_PRICE_VND = 1_000;
const MAX_HTML_PRICE_VND = 500_000_000_000;

export class PriceRequiredError extends Error {
  suggestedName: string;
  platform: Platform;

  constructor(suggestedName: string, platform: Platform) {
    super('PRICE_REQUIRED');
    this.name = 'PriceRequiredError';
    this.suggestedName = suggestedName;
    this.platform = platform;
  }
}

export function isPublicHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }

    const host = parsed.hostname.toLowerCase();
    const cleanHost = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;

    if (
      !cleanHost ||
      cleanHost === 'localhost' ||
      cleanHost.endsWith('.local') ||
      cleanHost.endsWith('.internal') ||
      cleanHost.endsWith('.localhost')
    ) {
      return false;
    }

    if (
      cleanHost === '::1' ||
      cleanHost === '::' ||
      cleanHost.startsWith('fe80:') ||
      cleanHost.startsWith('fc') ||
      cleanHost.startsWith('fd')
    ) {
      return false;
    }

    const ipv4 = cleanHost.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (ipv4) {
      const a = Number(ipv4[1]);
      const b = Number(ipv4[2]);
      if (
        a === 127 ||
        a === 10 ||
        a === 0 ||
        (a === 192 && b === 168) ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31)
      ) {
        return false;
      }
    }

    return true;
  } catch {
    return false;
  }
}

export function detectPlatformFromUrl(rawUrl: string): Platform {
  const unwrapped = unwrapAffiliateUrl(rawUrl);
  try {
    const host = new URL(unwrapped).hostname.toLowerCase();
    if (host === 'tiki.vn' || host.endsWith('.tiki.vn')) return 'tiki';
    if (
      host === 'shopee.vn' ||
      host.endsWith('.shopee.vn') ||
      host === 'shp.ee' ||
      host.endsWith('.shp.ee')
    ) {
      return 'shopee';
    }
    if (host === 'lazada.vn' || host.endsWith('.lazada.vn')) return 'lazada';
    if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) return 'tiktok';
  } catch {
    // Fallback to other
  }
  return 'other';
}

export function extractTikiProductId(rawUrl: string): string | null {
  const unwrapped = unwrapAffiliateUrl(rawUrl);
  try {
    const parsed = new URL(unwrapped);
    const host = parsed.hostname.toLowerCase();
    if (host !== 'tiki.vn' && !host.endsWith('.tiki.vn')) {
      return null;
    }
    const pathMatch = parsed.pathname.match(/-p(\d+)\.html/i);
    if (pathMatch?.[1]) {
      return pathMatch[1];
    }
    const spid = parsed.searchParams.get('spid');
    if (spid && /^\d+$/.test(spid)) {
      return spid;
    }
  } catch {
    return null;
  }
  return null;
}

const VOLATILE_TRACKING_PARAMS = [
  'sp_atk',
  'xptdk',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_term',
  'fbclid',
  'gclid',
  'ref',
  'af_siteid',
];

export function extractProductMetaFromUrl(rawUrl: string): {
  normalizedUrl: string;
  platform: Platform;
  externalProductId: string | null;
  suggestedName: string;
} {
  const unwrapped = unwrapAffiliateUrl(rawUrl.trim());
  let normalizedUrl = unwrapped;
  const platform = detectPlatformFromUrl(unwrapped);
  let externalProductId: string | null = null;
  let suggestedName = '';

  try {
    const parsed = new URL(unwrapped);
    for (const key of VOLATILE_TRACKING_PARAMS) {
      parsed.searchParams.delete(key);
    }
    normalizedUrl = parsed.toString();
    const pathname = parsed.pathname;

    if (platform === 'tiki') {
      externalProductId = extractTikiProductId(unwrapped);
    } else if (platform === 'shopee') {
      const m1 = pathname.match(/-i\.(\d+)\.(\d+)/i);
      const m2 = pathname.match(/\/product\/(\d+)\/(\d+)/i);
      externalProductId = m1?.[2] ?? m2?.[2] ?? null;
    } else if (platform === 'lazada') {
      const m = pathname.match(/-i(\d+)(?:-s\d+)?\.html/i);
      externalProductId = m?.[1] ?? null;
    } else if (platform === 'tiktok') {
      const m = pathname.match(/\/product\/(\d+)/i);
      externalProductId = m?.[1] ?? null;
    }

    let decodedPath = pathname;
    try {
      decodedPath = decodeURIComponent(pathname);
    } catch {
      decodedPath = pathname;
    }

    const segments = decodedPath
      .split('/')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    let candidateSlug = segments.length > 0 ? segments[segments.length - 1] : '';
    if (
      (/^\d+$/.test(candidateSlug) || /^(product|view)$/i.test(candidateSlug)) &&
      segments.length >= 2
    ) {
      for (let idx = segments.length - 2; idx >= 0; idx -= 1) {
        const seg = segments[idx];
        if (!/^\d+$/.test(seg) && !/^(product|view|shop|p|products)$/i.test(seg)) {
          candidateSlug = seg;
          break;
        }
      }
    }

    if (candidateSlug && !/^\d+$/.test(candidateSlug)) {
      const cleaned = candidateSlug
        .replace(/-i\.\d+\.\d+$/i, '')
        .replace(/-p\d+\.html?$/i, '')
        .replace(/-i\d+(?:-s\d+)?\.html?$/i, '')
        .replace(/\.(html?|php|aspx)$/i, '')
        .replace(/[-_]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      if (cleaned.length >= 3 && !/^\d+$/.test(cleaned)) {
        suggestedName = cleaned.slice(0, 180);
      }
    }
  } catch {
    // Ignore malformed URL details
  }

  return {
    normalizedUrl,
    platform,
    externalProductId,
    suggestedName,
  };
}

export function parseHtmlPriceVnd(raw: unknown): number | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    const rounded = Math.round(raw);
    return rounded >= MIN_HTML_PRICE_VND && rounded <= MAX_HTML_PRICE_VND ? rounded : null;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Strip fractional .00 or ,00 (1-2 zeros) before removing thousand separators (.000)
  const withoutDecimals = trimmed.replace(/([.,]0{1,2})\s*(?:₫|đ|vnd|d)?$/i, '');
  const tokenMatch = withoutDecimals.match(/[\d.,]+/);
  if (!tokenMatch) return null;

  const digits = tokenMatch[0].replace(/[^\d]/g, '');
  if (!digits) return null;
  const num = Number(digits);
  if (!Number.isFinite(num)) return null;
  const rounded = Math.round(num);
  return rounded >= MIN_HTML_PRICE_VND && rounded <= MAX_HTML_PRICE_VND ? rounded : null;
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => String.fromCodePoint(Number.parseInt(hex, 16)));
}

function collectJsonLdProducts(node: unknown, out: Array<Record<string, unknown>>): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectJsonLdProducts(item, out);
    return;
  }
  const obj = node as Record<string, unknown>;
  const rawType = obj['@type'];
  const isProduct =
    rawType === 'Product' ||
    (Array.isArray(rawType) && rawType.some((t) => String(t).toLowerCase() === 'product'));
  if (isProduct) {
    out.push(obj);
  }
  if (Array.isArray(obj['@graph'])) {
    collectJsonLdProducts(obj['@graph'], out);
  }
}

function extractOfferPrices(offersRaw: unknown): { priceVnd: number | null; listPriceVnd: number | null } {
  const offers = Array.isArray(offersRaw) ? offersRaw : [offersRaw];
  let bestPrice: number | null = null;
  let highPrice: number | null = null;

  for (const offer of offers) {
    if (!offer || typeof offer !== 'object') continue;
    const o = offer as Record<string, unknown>;
    const p = parseHtmlPriceVnd(o.price ?? o.lowPrice);
    if (p !== null && (bestPrice === null || p < bestPrice)) {
      bestPrice = p;
    }
    const h = parseHtmlPriceVnd(o.highPrice);
    if (h !== null && (highPrice === null || h > highPrice)) {
      highPrice = h;
    }
  }

  return {
    priceVnd: bestPrice,
    listPriceVnd: bestPrice !== null && highPrice !== null && highPrice > bestPrice ? highPrice : null,
  };
}

function parseMetaTags(html: string): Map<string, string> {
  const map = new Map<string, string>();
  const metaRegex = /<meta\b([^>]+)>/gi;
  let match: RegExpExecArray | null;

  while ((match = metaRegex.exec(html)) !== null) {
    const attrsText = match[1];
    const keyMatch = attrsText.match(/\b(?:property|name|itemprop)\s*=\s*["']([^"']+)["']/i);
    const valMatch = attrsText.match(/\bcontent\s*=\s*["']([^"']*)["']/i);
    if (keyMatch?.[1] && valMatch?.[1] !== undefined) {
      const key = keyMatch[1].trim().toLowerCase();
      if (!map.has(key) && valMatch[1].trim()) {
        map.set(key, decodeHtmlEntities(valMatch[1].trim()));
      }
    }
  }
  return map;
}

export function parseProductMetadataFromHtml(html: string): {
  name: string | null;
  priceVnd: number | null;
  listPriceVnd: number | null;
  imageUrl: string | null;
} {
  let name: string | null = null;
  let priceVnd: number | null = null;
  let listPriceVnd: number | null = null;
  let imageUrl: string | null = null;

  const ldRegex = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let ldMatch: RegExpExecArray | null;
  while ((ldMatch = ldRegex.exec(html)) !== null) {
    const rawJson = ldMatch[1].trim();
    if (!rawJson) continue;
    try {
      const parsed = JSON.parse(rawJson);
      const products: Array<Record<string, unknown>> = [];
      collectJsonLdProducts(parsed, products);
      for (const prod of products) {
        if (!name && typeof prod.name === 'string' && prod.name.trim()) {
          name = decodeHtmlEntities(prod.name.trim()).slice(0, 200);
        }
        if (!imageUrl) {
          const img = prod.image;
          if (typeof img === 'string' && img.startsWith('http')) {
            imageUrl = img;
          } else if (Array.isArray(img) && typeof img[0] === 'string' && img[0].startsWith('http')) {
            imageUrl = img[0];
          } else if (img && typeof img === 'object' && typeof (img as Record<string, unknown>).url === 'string') {
            const u = String((img as Record<string, unknown>).url);
            if (u.startsWith('http')) imageUrl = u;
          }
        }
        if (priceVnd === null && prod.offers) {
          const offerRes = extractOfferPrices(prod.offers);
          if (offerRes.priceVnd !== null) {
            priceVnd = offerRes.priceVnd;
            listPriceVnd = offerRes.listPriceVnd;
          }
        }
      }
    } catch {
      // Ignore invalid JSON-LD blocks
    }
  }

  const meta = parseMetaTags(html);

  if (priceVnd === null) {
    const candidates = [
      meta.get('product:price:amount'),
      meta.get('og:price:amount'),
      meta.get('price'),
      meta.get('twitter:data1'),
    ];
    for (const c of candidates) {
      const parsedPrice = parseHtmlPriceVnd(c);
      if (parsedPrice !== null) {
        priceVnd = parsedPrice;
        break;
      }
    }
  }

  if (!name) {
    const titleCandidate = meta.get('og:title') ?? meta.get('twitter:title');
    if (titleCandidate) {
      name = titleCandidate.slice(0, 200);
    } else {
      const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      if (titleMatch?.[1]) {
        const cleanedTitle = decodeHtmlEntities(titleMatch[1].replace(/\s+/g, ' ').trim());
        if (cleanedTitle) {
          name = cleanedTitle.slice(0, 200);
        }
      }
    }
  }

  if (!imageUrl) {
    const imgCandidate = meta.get('og:image') ?? meta.get('twitter:image');
    if (imgCandidate && imgCandidate.startsWith('http')) {
      imageUrl = imgCandidate;
    }
  }

  return { name, priceVnd, listPriceVnd, imageUrl };
}

export async function fetchTikiProductInfo(productId: string): Promise<{
  name: string;
  priceVnd: number;
  listPriceVnd: number | null;
  imageUrl: string | null;
} | null> {
  if (!/^\d+$/.test(productId)) return null;
  try {
    const res = await fetch(`https://tiki.vn/api/v2/products/${productId}`, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Mozilla/5.0 (compatible; DealRadarBot/1.0)',
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      name?: unknown;
      price?: unknown;
      list_price?: unknown;
      original_price?: unknown;
      thumbnail_url?: unknown;
    };
    const priceNum = Math.round(Number(data.price));
    if (!Number.isFinite(priceNum) || priceNum <= 0) return null;

    const rawList = Number(data.original_price ?? data.list_price ?? 0);
    const listPriceVnd = Number.isFinite(rawList) && rawList > priceNum ? Math.round(rawList) : null;
    const name =
      typeof data.name === 'string' && data.name.trim()
        ? data.name.trim().slice(0, 200)
        : `Sản phẩm Tiki #${productId}`;
    const imageUrl =
      typeof data.thumbnail_url === 'string' && data.thumbnail_url.startsWith('http')
        ? data.thumbnail_url
        : null;

    return { name, priceVnd: priceNum, listPriceVnd, imageUrl };
  } catch {
    return null;
  }
}

export async function fetchAccessTradeProductInfo(
  platform: Platform,
  itemId: string,
  apiKey: string
): Promise<{
  name: string;
  priceVnd: number;
  listPriceVnd: number | null;
  imageUrl: string | null;
} | null> {
  const cleanKey = apiKey.trim();
  if (!cleanKey || !itemId) return null;

  const domainMap: Partial<Record<Platform, string>> = {
    shopee: 'shopee.vn',
    lazada: 'lazada.vn',
    tiki: 'tiki.vn',
  };
  const domain = domainMap[platform];
  if (!domain) return null;

  try {
    const url = `https://api.accesstrade.vn/v1/datafeeds?domain=${encodeURIComponent(domain)}&sku=${encodeURIComponent(itemId)}&limit=5`;
    const res = await fetch(url, {
      headers: {
        Authorization: `Token ${cleanKey}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return null;

    const payload = (await res.json()) as { data?: Array<Record<string, unknown>> };
    const rows = Array.isArray(payload.data) ? payload.data : [];
    if (rows.length === 0) return null;

    const matched =
      rows.find(
        (r) =>
          String(r.sku ?? '').includes(itemId) ||
          String(r.product_id ?? '').includes(itemId) ||
          String(r.url ?? '').includes(itemId)
      ) ?? rows[0];

    const discounted = parseHtmlPriceVnd(matched.discount);
    const original = parseHtmlPriceVnd(matched.price);
    const priceVnd = discounted ?? original;
    if (!priceVnd) return null;

    const listPriceVnd = original && original > priceVnd ? original : null;
    const name =
      typeof matched.name === 'string' && matched.name.trim()
        ? matched.name.trim().slice(0, 200)
        : `Sản phẩm ${platform.toUpperCase()} #${itemId}`;
    const imageUrl =
      typeof matched.image === 'string' && matched.image.startsWith('http') ? matched.image : null;

    return { name, priceVnd, listPriceVnd, imageUrl };
  } catch {
    return null;
  }
}

export async function fetchWebMetaProductInfo(url: string): Promise<{
  name: string;
  priceVnd: number;
  listPriceVnd: number | null;
  imageUrl: string | null;
} | null> {
  if (!isPublicHttpUrl(url)) return null;
  try {
    const res = await fetch(url, {
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        'User-Agent': 'Mozilla/5.0 (compatible; DealRadarBot/1.0)',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return null;

    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    if (contentType && !contentType.includes('html') && !contentType.includes('xml')) {
      return null;
    }

    const rawText = await res.text();
    const html = rawText.length > 1_500_000 ? rawText.slice(0, 1_500_000) : rawText;
    const meta = parseProductMetadataFromHtml(html);
    if (!meta.priceVnd) return null;

    return {
      name: meta.name ?? 'Sản phẩm theo dõi',
      priceVnd: meta.priceVnd,
      listPriceVnd: meta.listPriceVnd,
      imageUrl: meta.imageUrl,
    };
  } catch {
    return null;
  }
}

export async function fetchProductPriceAuto(
  rawUrl: string,
  config?: AppConfig
): Promise<{
  platform: Platform;
  normalizedUrl: string;
  suggestedName: string;
  name: string | null;
  priceVnd: number | null;
  listPriceVnd: number | null;
  imageUrl: string | null;
  autoTrackMode: AutoTrackMode;
  source: PriceSource;
  note: string;
}> {
  const urlMeta = extractProductMetaFromUrl(rawUrl);

  // 1. Tiki public product API
  if (urlMeta.platform === 'tiki' && urlMeta.externalProductId) {
    const tiki = await fetchTikiProductInfo(urlMeta.externalProductId);
    if (tiki) {
      return {
        platform: urlMeta.platform,
        normalizedUrl: urlMeta.normalizedUrl,
        suggestedName: urlMeta.suggestedName,
        name: tiki.name,
        priceVnd: tiki.priceVnd,
        listPriceVnd: tiki.listPriceVnd,
        imageUrl: tiki.imageUrl,
        autoTrackMode: 'tiki_api',
        source: 'tiki_api',
        note: 'Đã tự động lấy tên & giá từ Tiki Public API (theo dõi tự động 24/7).',
      };
    }
  }

  // 2. AccessTrade Datafeeds API (when configured)
  const atKey = config?.accessTradeApiKey?.trim() ?? '';
  if (atKey && urlMeta.externalProductId) {
    const atInfo = await fetchAccessTradeProductInfo(urlMeta.platform, urlMeta.externalProductId, atKey);
    if (atInfo) {
      return {
        platform: urlMeta.platform,
        normalizedUrl: urlMeta.normalizedUrl,
        suggestedName: urlMeta.suggestedName,
        name: atInfo.name,
        priceVnd: atInfo.priceVnd,
        listPriceVnd: atInfo.listPriceVnd,
        imageUrl: atInfo.imageUrl,
        autoTrackMode: 'accesstrade_api',
        source: 'accesstrade_api',
        note: 'Đã lấy tên & giá qua AccessTrade Datafeeds API (theo dõi tự động 24/7).',
      };
    }
  }

  // 3. Universal public HTML metadata (JSON-LD / OpenGraph)
  const webMeta = await fetchWebMetaProductInfo(urlMeta.normalizedUrl);
  if (webMeta) {
    return {
      platform: urlMeta.platform,
      normalizedUrl: urlMeta.normalizedUrl,
      suggestedName: urlMeta.suggestedName,
      name: webMeta.name || urlMeta.suggestedName || null,
      priceVnd: webMeta.priceVnd,
      listPriceVnd: webMeta.listPriceVnd,
      imageUrl: webMeta.imageUrl,
      autoTrackMode: 'web_meta',
      source: 'web_meta',
      note: 'Đã đọc giá tự động từ trang web công khai (JSON-LD / OpenGraph, theo dõi tự động 24/7).',
    };
  }

  // 4. Graceful manual fallback with decoded URL slug
  const isBlockedPlatform =
    urlMeta.platform === 'shopee' || urlMeta.platform === 'tiktok' || urlMeta.platform === 'lazada';
  return {
    platform: urlMeta.platform,
    normalizedUrl: urlMeta.normalizedUrl,
    suggestedName: urlMeta.suggestedName,
    name: urlMeta.suggestedName || null,
    priceVnd: null,
    listPriceVnd: null,
    imageUrl: null,
    autoTrackMode: 'manual',
    source: 'manual',
    note: isBlockedPlatform
      ? 'Sàn này ẩn giá với máy chủ Cloud để chống bot (không đụng tài khoản cá nhân để giữ an toàn). Đã gợi ý tên từ link — bạn nhập Giá hiện tại để theo dõi.'
      : 'Trang web này tải giá động bằng JavaScript hoặc hạn chế bot. Đã gợi ý tên từ link — bạn nhập Giá hiện tại để theo dõi.',
  };
}

export function analyzePriceSeries(
  currentPriceVnd: number,
  targetPriceVnd: number | null,
  historyAsc: Array<{ priceVnd: number; recordedDate: string }>
): {
  lowestPriceVnd: number;
  highestPriceVnd: number;
  averagePriceVnd: number;
  lastChangeVnd: number | null;
  lastChangePercent: number | null;
  signal: PriceSignal;
  signalReason: string;
} {
  const series =
    historyAsc.length > 0 ? historyAsc : [{ priceVnd: currentPriceVnd, recordedDate: '' }];
  const prices = series.map((p) => p.priceVnd);

  const lowestPriceVnd = Math.min(...prices, currentPriceVnd);
  const highestPriceVnd = Math.max(...prices, currentPriceVnd);
  const recent14 = prices.slice(-14);
  const averagePriceVnd = Math.round(recent14.reduce((sum, v) => sum + v, 0) / recent14.length);

  let lastChangeVnd: number | null = null;
  let lastChangePercent: number | null = null;
  if (prices.length >= 2) {
    const prev = prices[prices.length - 2];
    const curr = prices[prices.length - 1];
    lastChangeVnd = curr - prev;
    lastChangePercent = prev > 0 ? Math.round(((curr - prev) / prev) * 10_000) / 100 : null;
  }

  const priorPrices = prices.length >= 2 ? prices.slice(0, -1) : prices;
  const priorAvg = priorPrices.reduce((sum, v) => sum + v, 0) / priorPrices.length;

  const last7 = prices.slice(-7);
  const minOfLast7 = Math.min(...last7);
  const maxOfLast7 = Math.max(...last7);
  const earlierWindow = prices.length > 7 ? prices.slice(0, prices.length - 7) : priorPrices;
  const earlierMin = earlierWindow.length > 0 ? Math.min(...earlierWindow) : minOfLast7;

  let signal: PriceSignal = 'STABLE';
  let signalReason =
    prices.length < 2
      ? 'Mới bắt đầu theo dõi, cần thêm dữ liệu các ngày tiếp theo.'
      : 'Giá đang đi ngang so với lịch sử gần đây.';

  const pumpedFromRecentFloor = prices.length >= 2 && currentPriceVnd >= minOfLast7 * 1.1;
  const pumpedThenFakeCut =
    prices.length >= 3 && maxOfLast7 >= earlierMin * 1.12 && currentPriceVnd >= earlierMin * 1.05;

  if (pumpedFromRecentFloor || pumpedThenFakeCut) {
    const baseRef = Math.min(minOfLast7, earlierMin);
    const pctAbove = baseRef > 0 ? Math.round(((currentPriceVnd - baseRef) / baseRef) * 100) : 0;
    signal = 'FAKE_SALE_RISK';
    signalReason = `Nguy cơ Sale ảo: giá đang cao hơn ${pctAbove}% so với đáy gần đây (${Math.round(baseRef / 1000)}K).`;
  } else if (targetPriceVnd !== null && currentPriceVnd <= targetPriceVnd) {
    signal = 'TARGET_REACHED';
    signalReason = `Đã chạm mức giá mục tiêu ≤ ${Math.round(targetPriceVnd / 1000)}K.`;
  } else if (prices.length >= 2 && currentPriceVnd <= lowestPriceVnd && currentPriceVnd <= priorAvg * 0.92) {
    const dropVsAvg = Math.round(((priorAvg - currentPriceVnd) / priorAvg) * 100);
    signal = 'ALL_TIME_LOW';
    signalReason = `Chạm đáy lịch sử: rẻ hơn ${dropVsAvg}% so với trung bình trước đó.`;
  } else if (
    prices.length >= 2 &&
    lastChangePercent !== null &&
    lastChangePercent <= -5 &&
    currentPriceVnd < priorAvg * 0.95
  ) {
    signal = 'REAL_DROP';
    signalReason = `Giảm thật ${Math.abs(lastChangePercent)}% so với phiên trước & thấp hơn trung bình.`;
  }

  return {
    lowestPriceVnd,
    highestPriceVnd,
    averagePriceVnd,
    lastChangeVnd,
    lastChangePercent,
    signal,
    signalReason,
  };
}

export function findBestVoucherForProduct(
  db: DatabaseSync,
  platform: Platform,
  priceVnd: number,
  now: Date = new Date()
): BestVoucherEstimate | null {
  if (priceVnd <= 0) return null;
  const rows = db
    .prepare(
      `SELECT id, code, title, discount_percent, max_discount_vnd, min_order_vnd, affiliate_url, hot_score
       FROM vouchers
       WHERE platform = ?
         AND expires_at > ?
         AND availability_status != 'exhausted'
         AND (min_order_vnd IS NULL OR min_order_vnd <= ?)
       ORDER BY hot_score DESC, discount_percent DESC
       LIMIT 40`
    )
    .all(platform, now.toISOString(), priceVnd) as Array<Record<string, unknown>>;

  let best: (BestVoucherEstimate & { hotScore: number }) | null = null;

  for (const r of rows) {
    const discountPercent = Number(r.discount_percent ?? 0);
    if (discountPercent <= 0) continue;
    const maxDiscountVnd = r.max_discount_vnd === null ? null : Number(r.max_discount_vnd);
    let estDiscount = Math.round((priceVnd * discountPercent) / 100);
    if (maxDiscountVnd !== null && maxDiscountVnd > 0) {
      estDiscount = Math.min(estDiscount, maxDiscountVnd);
    }
    estDiscount = Math.min(estDiscount, priceVnd);
    if (estDiscount <= 0) continue;

    const hotScore = Number(r.hot_score ?? 0);
    if (
      !best ||
      estDiscount > best.estimatedDiscountVnd ||
      (estDiscount === best.estimatedDiscountVnd && hotScore > best.hotScore)
    ) {
      best = {
        voucherId: Number(r.id),
        code: String(r.code),
        title: String(r.title),
        discountPercent,
        estimatedDiscountVnd: estDiscount,
        estimatedFinalPriceVnd: Math.max(0, priceVnd - estDiscount),
        affiliateUrl: String(r.affiliate_url),
        hotScore,
      };
    }
  }

  if (!best) return null;
  const { hotScore: _ignored, ...result } = best;
  return result;
}

function normalizeAutoTrackMode(raw: unknown): AutoTrackMode {
  const mode = String(raw || '').trim();
  if (mode === 'tiki_api' || mode === 'accesstrade_api' || mode === 'web_meta') {
    return mode;
  }
  return 'manual';
}

export function hydrateWatchedProduct(
  db: DatabaseSync,
  row: Record<string, unknown>,
  now: Date = new Date()
): WatchedProduct {
  const id = Number(row.id);
  const platform = String(row.platform) as Platform;
  const currentPriceVnd = Number(row.current_price_vnd);
  const targetPriceVnd = row.target_price_vnd === null ? null : Number(row.target_price_vnd);

  const histRows = db
    .prepare(
      `SELECT id, product_id, price_vnd, list_price_vnd, recorded_date, recorded_at, source
       FROM price_history
       WHERE product_id = ?
       ORDER BY recorded_date ASC, id ASC`
    )
    .all(id) as Array<Record<string, unknown>>;

  const historyAsc: PriceHistoryPoint[] = histRows.map((h, idx) => {
    const priceVnd = Number(h.price_vnd);
    const prevPrice = idx > 0 ? Number(histRows[idx - 1].price_vnd) : null;
    const deltaVnd = prevPrice !== null ? priceVnd - prevPrice : null;
    const deltaPercent =
      prevPrice !== null && prevPrice > 0
        ? Math.round(((priceVnd - prevPrice) / prevPrice) * 10_000) / 100
        : null;

    return {
      id: Number(h.id),
      productId: Number(h.product_id),
      priceVnd,
      listPriceVnd: h.list_price_vnd === null ? null : Number(h.list_price_vnd),
      recordedDate: String(h.recorded_date),
      recordedAt: String(h.recorded_at),
      source: String(h.source || 'manual') as PriceSource,
      deltaVnd,
      deltaPercent,
    };
  });

  const analysis = analyzePriceSeries(
    currentPriceVnd,
    targetPriceVnd,
    historyAsc.map((h) => ({ priceVnd: h.priceVnd, recordedDate: h.recordedDate }))
  );

  const historyDesc = [...historyAsc].reverse().slice(0, 60);

  return {
    id,
    name: String(row.name),
    productUrl: String(row.product_url),
    platform,
    categoryTag: String(row.category_tag ?? 'Quan tâm'),
    imageUrl: row.image_url === null ? null : String(row.image_url),
    externalProductId: row.external_product_id === null ? null : String(row.external_product_id),
    currentPriceVnd,
    targetPriceVnd,
    lowestPriceVnd: analysis.lowestPriceVnd,
    highestPriceVnd: analysis.highestPriceVnd,
    averagePriceVnd: analysis.averagePriceVnd,
    lastChangeVnd: analysis.lastChangeVnd,
    lastChangePercent: analysis.lastChangePercent,
    signal: analysis.signal,
    signalReason: analysis.signalReason,
    autoTrackMode: normalizeAutoTrackMode(row.auto_track_mode),
    lastCheckedAt: row.last_checked_at === null ? null : String(row.last_checked_at),
    lastAlertedAt: row.last_alerted_at === null ? null : String(row.last_alerted_at),
    createdAt: String(row.created_at),
    history: historyDesc,
    bestVoucher: findBestVoucherForProduct(db, platform, currentPriceVnd, now),
  };
}

export function getWatchedProductById(
  db: DatabaseSync,
  id: number,
  now: Date = new Date()
): WatchedProduct | null {
  const row = db.prepare('SELECT * FROM watched_products WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? hydrateWatchedProduct(db, row, now) : null;
}

export function findWatchedProductByUrl(
  db: DatabaseSync,
  rawUrl: string,
  now: Date = new Date()
): WatchedProduct | null {
  const meta = extractProductMetaFromUrl(rawUrl);
  let row = db
    .prepare('SELECT * FROM watched_products WHERE product_url = ? LIMIT 1')
    .get(meta.normalizedUrl) as Record<string, unknown> | undefined;

  if (!row && meta.externalProductId) {
    row = db
      .prepare('SELECT * FROM watched_products WHERE platform = ? AND external_product_id = ? LIMIT 1')
      .get(meta.platform, meta.externalProductId) as Record<string, unknown> | undefined;
  }

  return row ? hydrateWatchedProduct(db, row, now) : null;
}

export function listWatchedProducts(
  db: DatabaseSync,
  filters: { platform?: Platform | 'all'; tag?: string } = {},
  now: Date = new Date()
): {
  items: WatchedProduct[];
  tags: string[];
  summary: {
    total: number;
    realDropCount: number;
    fakeSaleCount: number;
    targetReachedCount: number;
  };
} {
  const allRows = db
    .prepare('SELECT * FROM watched_products ORDER BY id DESC')
    .all() as Array<Record<string, unknown>>;

  const hydratedAll = allRows.map((r) => hydrateWatchedProduct(db, r, now));
  const tags = [...new Set(hydratedAll.map((i) => i.categoryTag).filter(Boolean))];

  const summary = {
    total: hydratedAll.length,
    realDropCount: hydratedAll.filter((i) => i.signal === 'REAL_DROP' || i.signal === 'ALL_TIME_LOW').length,
    fakeSaleCount: hydratedAll.filter((i) => i.signal === 'FAKE_SALE_RISK').length,
    targetReachedCount: hydratedAll.filter((i) => i.signal === 'TARGET_REACHED').length,
  };

  const filtered = hydratedAll.filter((item) => {
    if (filters.platform && filters.platform !== 'all' && item.platform !== filters.platform) {
      return false;
    }
    if (filters.tag && filters.tag.trim() && item.categoryTag !== filters.tag.trim()) {
      return false;
    }
    return true;
  });

  return { items: filtered, tags, summary };
}

export async function addWatchedProduct(
  db: DatabaseSync,
  input: {
    productUrl: string;
    name?: string;
    currentPriceVnd?: number;
    targetPriceVnd?: number | null;
    categoryTag?: string;
    autoTrackMode?: AutoTrackMode;
  },
  config?: AppConfig,
  now: Date = new Date()
): Promise<{ item: WatchedProduct; autoFetched: boolean }> {
  const urlMeta = extractProductMetaFromUrl(input.productUrl);
  if (!isPublicHttpUrl(urlMeta.normalizedUrl)) {
    throw new Error('INVALID_URL');
  }

  const normalizedUrl = new URL(urlMeta.normalizedUrl).toString();
  const existing = db.prepare('SELECT id FROM watched_products WHERE product_url = ?').get(normalizedUrl);
  if (existing) {
    throw new Error('DUPLICATE_URL');
  }

  const platform = urlMeta.platform;
  const externalProductId = urlMeta.externalProductId;

  let resolvedName = (input.name ?? '').trim();
  let resolvedPrice =
    typeof input.currentPriceVnd === 'number' && Number.isFinite(input.currentPriceVnd) && input.currentPriceVnd > 0
      ? Math.round(input.currentPriceVnd)
      : 0;
  let listPriceVnd: number | null = null;
  let imageUrl: string | null = null;
  let autoFetched = false;
  let autoTrackMode: AutoTrackMode =
    input.autoTrackMode ??
    (platform === 'tiki' && externalProductId
      ? 'tiki_api'
      : platform === 'other'
        ? 'web_meta'
        : 'manual');
  let initialSource: PriceSource = 'manual';

  if (!resolvedName || resolvedPrice <= 0) {
    const autoRes = await fetchProductPriceAuto(normalizedUrl, config);
    if (!resolvedName && autoRes.name) {
      resolvedName = autoRes.name;
    }
    if (resolvedPrice <= 0 && autoRes.priceVnd && autoRes.priceVnd > 0) {
      resolvedPrice = autoRes.priceVnd;
      listPriceVnd = autoRes.listPriceVnd;
      imageUrl = autoRes.imageUrl;
      autoFetched = true;
      autoTrackMode = autoRes.autoTrackMode;
      initialSource = autoRes.source;
    } else if (!input.autoTrackMode && autoRes.autoTrackMode !== 'manual') {
      autoTrackMode = autoRes.autoTrackMode;
    }
  }

  if (resolvedPrice <= 0) {
    throw new PriceRequiredError(resolvedName || urlMeta.suggestedName, platform);
  }
  if (!resolvedName) {
    resolvedName = urlMeta.suggestedName || `Sản phẩm ${platform.toUpperCase()}`;
  }

  const nowIso = now.toISOString();
  const dateStr = getIctParts(now).dateStr;
  const categoryTag = (input.categoryTag ?? '').trim() || 'Quan tâm';
  const targetPriceVnd =
    typeof input.targetPriceVnd === 'number' && Number.isFinite(input.targetPriceVnd) && input.targetPriceVnd > 0
      ? Math.round(input.targetPriceVnd)
      : null;

  const insertProd = db
    .prepare(
      `INSERT INTO watched_products (
        name, product_url, platform, category_tag, image_url, external_product_id,
        current_price_vnd, target_price_vnd, auto_track_mode, last_checked_at, last_alerted_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`
    )
    .run(
      resolvedName,
      normalizedUrl,
      platform,
      categoryTag,
      imageUrl,
      externalProductId,
      resolvedPrice,
      targetPriceVnd,
      autoTrackMode,
      nowIso,
      nowIso
    );

  const productId = Number(insertProd.lastInsertRowid);
  db.prepare(
    `INSERT INTO price_history (
      product_id, price_vnd, list_price_vnd, recorded_date, recorded_at, source
    ) VALUES (?, ?, ?, ?, ?, ?)`
  ).run(productId, resolvedPrice, listPriceVnd, dateStr, nowIso, initialSource);

  const created = getWatchedProductById(db, productId, now);
  if (!created) {
    throw new Error('CREATE_FAILED');
  }

  return { item: created, autoFetched };
}

export function recordWatchedPrice(
  db: DatabaseSync,
  productId: number,
  priceVnd: number,
  listPriceVnd: number | null = null,
  source: PriceSource = 'manual',
  now: Date = new Date()
): WatchedProduct | null {
  const existing = db.prepare('SELECT id FROM watched_products WHERE id = ?').get(productId);
  if (!existing) return null;

  const cleanPrice = Math.round(priceVnd);
  const cleanList = listPriceVnd && listPriceVnd > cleanPrice ? Math.round(listPriceVnd) : null;
  const nowIso = now.toISOString();
  const dateStr = getIctParts(now).dateStr;

  const latestRow = db
    .prepare(
      'SELECT id, price_vnd, recorded_date FROM price_history WHERE product_id = ? ORDER BY recorded_date DESC, id DESC LIMIT 1'
    )
    .get(productId) as { id: number; price_vnd: number; recorded_date: string } | undefined;

  if (latestRow && latestRow.recorded_date === dateStr && Number(latestRow.price_vnd) === cleanPrice) {
    db.prepare('UPDATE price_history SET recorded_at = ?, list_price_vnd = COALESCE(?, list_price_vnd) WHERE id = ?').run(
      nowIso,
      cleanList,
      latestRow.id
    );
  } else {
    db.prepare(
      `INSERT INTO price_history (
        product_id, price_vnd, list_price_vnd, recorded_date, recorded_at, source
      ) VALUES (?, ?, ?, ?, ?, ?)`
    ).run(productId, cleanPrice, cleanList, dateStr, nowIso, source);
  }

  db.prepare('UPDATE watched_products SET current_price_vnd = ?, last_checked_at = ? WHERE id = ?').run(
    cleanPrice,
    nowIso,
    productId
  );

  return getWatchedProductById(db, productId, now);
}

export function updateWatchedProduct(
  db: DatabaseSync,
  productId: number,
  patch: { name?: string; targetPriceVnd?: number | null; categoryTag?: string },
  now: Date = new Date()
): WatchedProduct | null {
  const current = db.prepare('SELECT * FROM watched_products WHERE id = ?').get(productId) as
    | Record<string, unknown>
    | undefined;
  if (!current) return null;

  const nextName = patch.name !== undefined && patch.name.trim() ? patch.name.trim() : String(current.name);
  const nextTarget =
    patch.targetPriceVnd === undefined
      ? current.target_price_vnd === null
        ? null
        : Number(current.target_price_vnd)
      : patch.targetPriceVnd;
  const nextTag =
    patch.categoryTag !== undefined && patch.categoryTag.trim()
      ? patch.categoryTag.trim()
      : String(current.category_tag ?? 'Quan tâm');

  db.prepare('UPDATE watched_products SET name = ?, target_price_vnd = ?, category_tag = ? WHERE id = ?').run(
    nextName,
    nextTarget,
    nextTag,
    productId
  );

  return getWatchedProductById(db, productId, now);
}

export function deleteWatchedProduct(db: DatabaseSync, productId: number): boolean {
  const res = db.prepare('DELETE FROM watched_products WHERE id = ?').run(productId);
  return Number(res.changes) > 0;
}

export async function evaluateAndNotifyPriceDrops(
  db: DatabaseSync,
  config: AppConfig,
  productIds?: number[],
  now: Date = new Date()
): Promise<AlertLog | null> {
  const { items } = listWatchedProducts(db, {}, now);
  const idFilter = productIds && productIds.length > 0 ? new Set(productIds) : null;

  const qualifying = items.filter((item) => {
    if (idFilter && !idFilter.has(item.id)) return false;
    if (item.signal !== 'TARGET_REACHED' && item.signal !== 'ALL_TIME_LOW' && item.signal !== 'REAL_DROP') {
      return false;
    }
    if (item.lastAlertedAt) {
      const elapsed = now.getTime() - new Date(item.lastAlertedAt).getTime();
      if (Number.isFinite(elapsed) && elapsed < PRICE_ALERT_COOLDOWN_MS) {
        return false;
      }
    }
    return true;
  });

  if (qualifying.length === 0) return null;

  const rulesRow = db.prepare('SELECT email_recipients, email_enabled, push_enabled FROM alert_rules WHERE id = 1').get() as
    | { email_recipients: string; email_enabled: number; push_enabled: number }
    | undefined;

  const recipients: string[] = rulesRow ? JSON.parse(String(rulesRow.email_recipients || '[]')) : [];
  const emailEnabled = rulesRow ? Boolean(rulesRow.email_enabled) : true;
  const pushEnabled = rulesRow ? Boolean(rulesRow.push_enabled) : true;

  const top = qualifying[0];
  const subject =
    qualifying.length === 1
      ? `📉 [DealRadar] Giá tốt: ${top.name.slice(0, 48)} còn ${Math.round(top.currentPriceVnd / 1000)}K`
      : `📉 [DealRadar] ${qualifying.length} sản phẩm đang giảm thật / chạm giá mục tiêu`;

  const headline =
    qualifying.length === 1
      ? `${top.name} vừa giảm xuống ${new Intl.NumberFormat('vi-VN').format(top.currentPriceVnd)}đ`
      : `Phát hiện ${qualifying.length} sản phẩm trong Watchlist có kèo giá hời`;

  const reason =
    qualifying.length === 1
      ? `${top.signalReason}${top.bestVoucher ? ` Kết hợp mã ${top.bestVoucher.code} (-${top.bestVoucher.discountPercent}%) ước tính còn ${new Intl.NumberFormat('vi-VN').format(top.bestVoucher.estimatedFinalPriceVnd)}đ khi chốt đơn trên Mobile.` : ''}`
      : 'Dữ liệu lịch sử giá xác nhận giảm thật (không phải đôn giá sale ảo). Kiểm tra chốt đơn ngay trên app di động để hưởng thêm voucher.';

  const { html, text } = renderPriceDropEmail({
    headline,
    reason,
    products: qualifying,
  });

  let sendRes = {
    provider: 'preview' as EmailMode,
    status: 'SKIPPED' as 'SENT' | 'PREVIEW' | 'FAILED' | 'SKIPPED',
    errorMessage: 'Email đang tắt trong Cài đặt.' as string | null,
    previewPath: null as string | null,
  };

  if (emailEnabled) {
    const res = await sendEmailAlert(config, recipients, subject, html, text);
    sendRes = {
      provider: res.provider,
      status: res.status,
      errorMessage: res.errorMessage,
      previewPath: res.previewPath,
    };
  }

  const log = insertAlertLog(db, {
    alertType: 'PRICE_DROP',
    subject,
    recipients,
    voucherIds: qualifying.map((p) => p.bestVoucher?.voucherId ?? p.id),
    provider: sendRes.provider,
    status: sendRes.status,
    errorMessage: sendRes.errorMessage,
    previewPath: sendRes.previewPath,
    createdAt: now.toISOString(),
  });

  if (sendRes.status === 'SENT' || sendRes.status === 'PREVIEW') {
    const nowIso = now.toISOString();
    const stmt = db.prepare('UPDATE watched_products SET last_alerted_at = ? WHERE id = ?');
    for (const prod of qualifying) {
      stmt.run(nowIso, prod.id);
    }
  }

  if (pushEnabled) {
    const tokens = listPushTokens(db).map((t) => t.token);
    if (tokens.length > 0) {
      await sendExpoPushAlert(tokens, subject, reason, {
        alertType: 'PRICE_DROP',
        productCount: qualifying.length,
      });
    }
  }

  return log;
}

export async function runPriceWatchScan(
  db: DatabaseSync,
  config: AppConfig,
  now: Date = new Date(),
  force = false
): Promise<{ checkedCount: number; updatedCount: number; alertLog: AlertLog | null }> {
  const rows = db
    .prepare(
      "SELECT id, product_url, auto_track_mode, last_checked_at FROM watched_products WHERE auto_track_mode IN ('tiki_api', 'accesstrade_api', 'web_meta')"
    )
    .all() as Array<{
    id: number;
    product_url: string;
    auto_track_mode: string;
    last_checked_at: string | null;
  }>;

  let checkedCount = 0;
  let updatedCount = 0;

  for (const r of rows) {
    if (!force && r.last_checked_at) {
      const elapsed = now.getTime() - new Date(r.last_checked_at).getTime();
      if (Number.isFinite(elapsed) && elapsed < AUTO_CHECK_INTERVAL_MS) {
        continue;
      }
    }

    checkedCount += 1;
    const autoRes = await fetchProductPriceAuto(r.product_url, config);
    if (autoRes.priceVnd && autoRes.priceVnd > 0) {
      recordWatchedPrice(db, r.id, autoRes.priceVnd, autoRes.listPriceVnd, autoRes.source, now);
      updatedCount += 1;
    } else {
      db.prepare('UPDATE watched_products SET last_checked_at = ? WHERE id = ?').run(now.toISOString(), r.id);
    }
  }

  const alertLog = await evaluateAndNotifyPriceDrops(db, config, undefined, now);
  return { checkedCount, updatedCount, alertLog };
}
