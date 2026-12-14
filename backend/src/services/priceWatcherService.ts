import { DatabaseSync } from 'node:sqlite';
import { AppConfig } from '../config.js';
import { insertAlertLog, listPushTokens } from '../db.js';
import {
  AlertLog,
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
    const name = typeof data.name === 'string' && data.name.trim() ? data.name.trim() : `Sản phẩm Tiki #${productId}`;
    const imageUrl = typeof data.thumbnail_url === 'string' && data.thumbnail_url.startsWith('http') ? data.thumbnail_url : null;

    return { name, priceVnd: priceNum, listPriceVnd, imageUrl };
  } catch {
    return null;
  }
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
    autoTrackMode: String(row.auto_track_mode) === 'tiki_api' ? 'tiki_api' : 'manual',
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
  },
  now: Date = new Date()
): Promise<{ item: WatchedProduct; autoFetched: boolean }> {
  const cleanedUrl = unwrapAffiliateUrl(input.productUrl.trim());
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(cleanedUrl);
  } catch {
    throw new Error('INVALID_URL');
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error('INVALID_URL');
  }

  const normalizedUrl = parsedUrl.toString();
  const existing = db.prepare('SELECT id FROM watched_products WHERE product_url = ?').get(normalizedUrl);
  if (existing) {
    throw new Error('DUPLICATE_URL');
  }

  const platform = detectPlatformFromUrl(normalizedUrl);
  const tikiId = platform === 'tiki' ? extractTikiProductId(normalizedUrl) : null;

  let resolvedName = (input.name ?? '').trim();
  let resolvedPrice =
    typeof input.currentPriceVnd === 'number' && Number.isFinite(input.currentPriceVnd) && input.currentPriceVnd > 0
      ? Math.round(input.currentPriceVnd)
      : 0;
  let listPriceVnd: number | null = null;
  let imageUrl: string | null = null;
  let autoFetched = false;
  let autoTrackMode: 'tiki_api' | 'manual' = 'manual';
  let initialSource: PriceSource = 'manual';

  if (tikiId) {
    autoTrackMode = 'tiki_api';
    if (!resolvedName || resolvedPrice <= 0) {
      const tikiInfo = await fetchTikiProductInfo(tikiId);
      if (tikiInfo) {
        if (!resolvedName) resolvedName = tikiInfo.name;
        if (resolvedPrice <= 0) resolvedPrice = tikiInfo.priceVnd;
        listPriceVnd = tikiInfo.listPriceVnd;
        imageUrl = tikiInfo.imageUrl;
        autoFetched = true;
        initialSource = 'tiki_api';
      }
    }
  }

  if (resolvedPrice <= 0) {
    throw new Error('PRICE_REQUIRED');
  }
  if (!resolvedName) {
    resolvedName = `Sản phẩm ${platform.toUpperCase()}`;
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
      tikiId,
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
    .prepare("SELECT id, external_product_id, last_checked_at FROM watched_products WHERE auto_track_mode = 'tiki_api'")
    .all() as Array<{ id: number; external_product_id: string | null; last_checked_at: string | null }>;

  let checkedCount = 0;
  let updatedCount = 0;

  for (const r of rows) {
    if (!r.external_product_id) continue;
    if (!force && r.last_checked_at) {
      const elapsed = now.getTime() - new Date(r.last_checked_at).getTime();
      if (Number.isFinite(elapsed) && elapsed < AUTO_CHECK_INTERVAL_MS) {
        continue;
      }
    }

    checkedCount += 1;
    const info = await fetchTikiProductInfo(r.external_product_id);
    if (info) {
      recordWatchedPrice(db, r.id, info.priceVnd, info.listPriceVnd, 'tiki_api', now);
      updatedCount += 1;
    } else {
      db.prepare('UPDATE watched_products SET last_checked_at = ? WHERE id = ?').run(now.toISOString(), r.id);
    }
  }

  const alertLog = await evaluateAndNotifyPriceDrops(db, config, undefined, now);
  return { checkedCount, updatedCount, alertLog };
}
