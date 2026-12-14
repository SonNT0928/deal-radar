import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { exportStateSnapshot, importStateSnapshot, initDatabase, upsertVouchers } from '../src/db.js';
import {
  analyzePriceSeries,
  detectPlatformFromUrl,
  extractProductMetaFromUrl,
  extractTikiProductId,
  isPublicHttpUrl,
  parseHtmlPriceVnd,
  parseProductMetadataFromHtml,
} from '../src/services/priceWatcherService.js';

async function withTestServer(
  fn: (baseUrl: string, ctx: ReturnType<typeof initDatabase>) => Promise<void>,
  cronSecret = 'test-secret'
) {
  const previewDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dealradar-pw-test-'));
  const ctx = initDatabase(':memory:', 'tester@example.com');
  const config = loadConfig({
    dbPath: ':memory:',
    previewDir,
    enableDemoSource: false,
    cronSecret,
  });

  const app = createApp(ctx.db, config);
  const server = http.createServer(app);

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!url.startsWith('http://127.0.0.1')) {
      return new Response('<html><title>Blocked</title></html>', {
        status: 403,
        headers: { 'content-type': 'text/html' },
      });
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  try {
    await fn(baseUrl, ctx);
  } finally {
    globalThis.fetch = originalFetch;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    ctx.close();
    fs.rmSync(previewDir, { recursive: true, force: true });
  }
}

test('analyzePriceSeries detects FAKE_SALE_RISK, ALL_TIME_LOW, TARGET_REACHED, and STABLE', () => {
  const fakeSale = analyzePriceSeries(806_014, null, [
    { priceVnd: 636_751, recordedDate: '2026-12-07' },
    { priceVnd: 751_014, recordedDate: '2026-12-08' },
    { priceVnd: 806_014, recordedDate: '2026-12-10' },
    { priceVnd: 807_014, recordedDate: '2026-12-11' },
    { priceVnd: 806_014, recordedDate: '2026-12-12' },
  ]);
  assert.equal(fakeSale.signal, 'FAKE_SALE_RISK');
  assert.equal(fakeSale.lowestPriceVnd, 636_751);
  assert.equal(fakeSale.highestPriceVnd, 807_014);

  const allTimeLow = analyzePriceSeries(3_799_000, null, [
    { priceVnd: 4_299_000, recordedDate: '2026-12-10' },
    { priceVnd: 4_299_000, recordedDate: '2026-12-11' },
    { priceVnd: 3_799_000, recordedDate: '2026-12-12' },
  ]);
  assert.equal(allTimeLow.signal, 'ALL_TIME_LOW');
  assert.ok(allTimeLow.lastChangePercent !== null && allTimeLow.lastChangePercent < -11);

  const targetReached = analyzePriceSeries(3_799_000, 3_800_000, [
    { priceVnd: 4_299_000, recordedDate: '2026-12-10' },
    { priceVnd: 3_799_000, recordedDate: '2026-12-12' },
  ]);
  assert.equal(targetReached.signal, 'TARGET_REACHED');

  const stable = analyzePriceSeries(1_000_000, 900_000, [
    { priceVnd: 1_000_000, recordedDate: '2026-12-13' },
  ]);
  assert.equal(stable.signal, 'STABLE');
});

test('detectPlatformFromUrl and extractTikiProductId parse direct and wrapped URLs', () => {
  const tikiUrl = 'https://tiki.vn/tai-nghe-khong-day-apple-airpods-p273456789.html?spid=273456790';
  assert.equal(detectPlatformFromUrl(tikiUrl), 'tiki');
  assert.equal(extractTikiProductId(tikiUrl), '273456789');

  const wrappedShopee =
    'https://go.isclix.com/deep_link/7134283207981432914?url=https%3A%2F%2Fshopee.vn%2Fproduct%2F123%2F456';
  assert.equal(detectPlatformFromUrl(wrappedShopee), 'shopee');
  assert.equal(extractTikiProductId(wrappedShopee), null);

  assert.equal(detectPlatformFromUrl('https://www.lazada.vn/products/abc-i123.html'), 'lazada');
  assert.equal(detectPlatformFromUrl('https://shop.tiktok.com/view/product/123'), 'tiktok');
});

test('Watchlist REST API lifecycle, bestVoucher combo, PRICE_DROP alert, and backup round-trip', async () => {
  await withTestServer(async (baseUrl, ctx) => {
    const now = new Date();
    upsertVouchers(
      ctx.db,
      [
        {
          externalId: 'sp-combo-1',
          platform: 'shopee',
          code: 'SHOPEE200K',
          title: 'Giảm 20% tối đa 200K đơn từ 500K',
          description: 'Áp dụng Mobile',
          discountPercent: 20,
          maxDiscountVnd: 200_000,
          minOrderVnd: 500_000,
          category: 'Công nghệ',
          affiliateUrl: 'https://shopee.vn/m/ma-giam-gia',
          sourceName: 'TestFeed',
          isDemo: false,
          isFlashHour: false,
          flashSlot: null,
          startsAt: new Date(now.getTime() - 3600_000).toISOString(),
          expiresAt: new Date(now.getTime() + 24 * 3600_000).toISOString(),
          remainingRatio: 0.6,
        },
      ],
      now
    );

    // Negative cases
    const badScheme = await fetch(`${baseUrl}/api/watchlist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productUrl: 'javascript:alert(1)',
        name: 'Bad URL',
        currentPriceVnd: 100_000,
      }),
    });
    assert.equal(badScheme.status, 400);

    const missingPriceShopee = await fetch(`${baseUrl}/api/watchlist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productUrl: 'https://shopee.vn/airpods-i.11.22',
        name: 'No Price',
      }),
    });
    assert.equal(missingPriceShopee.status, 400);

    const notFoundPrice = await fetch(`${baseUrl}/api/watchlist/9999/price`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ priceVnd: 100_000 }),
    });
    assert.equal(notFoundPrice.status, 404);

    // Positive create
    const createRes = await fetch(`${baseUrl}/api/watchlist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productUrl: 'https://shopee.vn/apple-airpods-5-i.123.456',
        name: 'Apple AirPods 5',
        currentPriceVnd: 4_299_000,
        targetPriceVnd: 3_850_000,
        categoryTag: 'Công nghệ',
      }),
    });
    assert.equal(createRes.status, 201);
    const createdBody = (await createRes.json()) as {
      item: {
        id: number;
        bestVoucher: { code: string; estimatedDiscountVnd: number; estimatedFinalPriceVnd: number } | null;
      };
    };
    assert.equal(createdBody.item.bestVoucher?.code, 'SHOPEE200K');
    assert.equal(createdBody.item.bestVoucher?.estimatedDiscountVnd, 200_000);
    assert.equal(createdBody.item.bestVoucher?.estimatedFinalPriceVnd, 4_099_000);

    const prodId = createdBody.item.id;

    // Record real drop below target -> triggers PRICE_DROP alert
    const dropRes = await fetch(`${baseUrl}/api/watchlist/${prodId}/price`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ priceVnd: 3_799_000 }),
    });
    assert.equal(dropRes.status, 200);
    const dropBody = (await dropRes.json()) as {
      item: { signal: string; bestVoucher: { estimatedFinalPriceVnd: number } | null };
      alertTriggered: boolean;
    };
    assert.equal(dropBody.item.signal, 'TARGET_REACHED');
    assert.equal(dropBody.item.bestVoucher?.estimatedFinalPriceVnd, 3_599_000);
    assert.equal(dropBody.alertTriggered, true);

    const alertsRes = await fetch(`${baseUrl}/api/alerts`);
    const alertsBody = (await alertsRes.json()) as { alerts: Array<{ alertType: string }> };
    assert.ok(alertsBody.alerts.some((a) => a.alertType === 'PRICE_DROP'));

    // List + filter + patch
    const listRes = await fetch(`${baseUrl}/api/watchlist?tag=${encodeURIComponent('Công nghệ')}`);
    const listBody = (await listRes.json()) as { count: number; items: Array<{ id: number }> };
    assert.equal(listBody.count, 1);

    const patchRes = await fetch(`${baseUrl}/api/watchlist/${prodId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ categoryTag: 'Đồ cho vợ', targetPriceVnd: 3_500_000 }),
    });
    assert.equal(patchRes.status, 200);
    const patchBody = (await patchRes.json()) as { item: { categoryTag: string; targetPriceVnd: number } };
    assert.equal(patchBody.item.categoryTag, 'Đồ cho vợ');
    assert.equal(patchBody.item.targetPriceVnd, 3_500_000);

    // Health includes watchlist counters
    const healthRes = await fetch(`${baseUrl}/api/health`);
    const healthBody = (await healthRes.json()) as { watchlistCount: number; watchlistDealCount: number };
    assert.equal(healthBody.watchlistCount, 1);

    // Backup export / import round-trip into fresh DB (including external web_meta product)
    const extRes = await fetch(`${baseUrl}/api/watchlist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productUrl: 'https://cellphones.com.vn/iphone-16-pro-max.html',
        name: 'iPhone 16 Pro Max 256GB',
        currentPriceVnd: 29_990_000,
        categoryTag: 'Công nghệ',
      }),
    });
    assert.equal(extRes.status, 201);
    const extBody = (await extRes.json()) as { item: { id: number; autoTrackMode: string } };
    assert.equal(extBody.item.autoTrackMode, 'web_meta');

    const snapshot = exportStateSnapshot(ctx.db);
    assert.equal(snapshot.watchedProducts?.length, 2);
    assert.equal(snapshot.watchedProducts?.[0]?.history.length, 2);
    assert.equal(snapshot.watchedProducts?.[1]?.autoTrackMode, 'web_meta');

    const freshDb = initDatabase(':memory:', 'tester@example.com');
    try {
      const imp = importStateSnapshot(freshDb.db, snapshot);
      assert.equal(imp.importedWatchedProducts, 2);
      const snapshot2 = exportStateSnapshot(freshDb.db);
      assert.equal(snapshot2.watchedProducts?.length, 2);
      assert.equal(snapshot2.watchedProducts?.[1]?.autoTrackMode, 'web_meta');
    } finally {
      freshDb.close();
    }

    // Delete
    await fetch(`${baseUrl}/api/watchlist/${extBody.item.id}`, { method: 'DELETE' });
    const delRes = await fetch(`${baseUrl}/api/watchlist/${prodId}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    const emptyList = await (await fetch(`${baseUrl}/api/watchlist`)).json() as { count: number };
    assert.equal(emptyList.count, 0);
  });
});

test('parseProductMetadataFromHtml extracts JSON-LD Product, @graph, OpenGraph, and VND formats', () => {
  const jsonLdHtml = `
    <html><head><title>Ignored Title</title>
    <script type="application/ld+json">
      {"@context":"https://schema.org","@type":"Product","name":"Tai nghe Sony WH-1000XM5","image":"https://cdn.example.com/xm5.jpg","offers":{"@type":"Offer","price":"6.490.000","highPrice":"7.990.000"}}
    </script></head></html>
  `;
  const parsedLd = parseProductMetadataFromHtml(jsonLdHtml);
  assert.equal(parsedLd.name, 'Tai nghe Sony WH-1000XM5');
  assert.equal(parsedLd.priceVnd, 6_490_000);
  assert.equal(parsedLd.listPriceVnd, 7_990_000);
  assert.equal(parsedLd.imageUrl, 'https://cdn.example.com/xm5.jpg');

  const graphHtml = `
    <html><head>
    <script type="application/ld+json">
      {"@graph":[{"@type":"WebSite","name":"Shop"},{"@type":"Product","name":"Laptop Gaming &amp; AI","offers":{"@type":"AggregateOffer","lowPrice":"21.990.000 ₫"}}]}
    </script></head></html>
  `;
  const parsedGraph = parseProductMetadataFromHtml(graphHtml);
  assert.equal(parsedGraph.name, 'Laptop Gaming & AI');
  assert.equal(parsedGraph.priceVnd, 21_990_000);

  const ogHtml = `
    <html><head>
      <meta property="og:title" content="Áo Thun Coolmate Cotton" />
      <meta content="3,799,000.00" property="product:price:amount" />
      <meta property="og:image" content="https://cdn.example.com/shirt.jpg" />
    </head></html>
  `;
  const parsedOg = parseProductMetadataFromHtml(ogHtml);
  assert.equal(parsedOg.name, 'Áo Thun Coolmate Cotton');
  assert.equal(parsedOg.priceVnd, 3_799_000);
  assert.equal(parsedOg.imageUrl, 'https://cdn.example.com/shirt.jpg');

  const emptyHtml = '<html><body>Please verify captcha</body></html>';
  assert.equal(parseProductMetadataFromHtml(emptyHtml).priceVnd, null);
  assert.equal(parseHtmlPriceVnd('3.799.000 ₫'), 3_799_000);
  assert.equal(parseHtmlPriceVnd('3,799,000.00'), 3_799_000);
});

test('extractProductMetaFromUrl decodes slugs across Shopee, Lazada, TikTok, Tiki, and external stores', () => {
  const shopee = extractProductMetaFromUrl(
    'https://shopee.vn/%C4%90i%E1%BB%87n-tho%E1%BA%A1i-di-%C4%91%E1%BB%99ng-i.11.22'
  );
  assert.equal(shopee.platform, 'shopee');
  assert.equal(shopee.externalProductId, '22');
  assert.equal(shopee.suggestedName, 'Điện thoại di động');

  const lazada = extractProductMetaFromUrl('https://www.lazada.vn/products/chuot-khong-day-logitech-i123456.html');
  assert.equal(lazada.platform, 'lazada');
  assert.equal(lazada.externalProductId, '123456');
  assert.equal(lazada.suggestedName, 'chuot khong day logitech');

  const tiktok = extractProductMetaFromUrl('https://shop.tiktok.com/view/product/999888777');
  assert.equal(tiktok.platform, 'tiktok');
  assert.equal(tiktok.externalProductId, '999888777');

  const tiki = extractProductMetaFromUrl('https://tiki.vn/sach-hay-p273456789.html');
  assert.equal(tiki.platform, 'tiki');
  assert.equal(tiki.externalProductId, '273456789');

  const ext = extractProductMetaFromUrl('https://cellphones.com.vn/iphone-16-pro-max.html');
  assert.equal(ext.platform, 'other');
  assert.equal(ext.suggestedName, 'iphone 16 pro max');

  const noisyShopee = extractProductMetaFromUrl(
    'https://shopee.vn/tai-nghe-sony-i.123.456?sp_atk=abc&xptdk=xyz&utm_source=fb&color=black'
  );
  assert.equal(noisyShopee.normalizedUrl, 'https://shopee.vn/tai-nghe-sony-i.123.456?color=black');
});

test('POST /api/watchlist/match matches canonical URLs, passive syncs DOM price, and previews bestVoucher', async () => {
  await withTestServer(async (baseUrl, ctx) => {
    const now = new Date();
    upsertVouchers(
      ctx.db,
      [
        {
          externalId: 'sp-match-1',
          platform: 'shopee',
          code: 'SHOPEE200K',
          title: 'Giảm 20% tối đa 200K',
          description: 'Áp dụng Mobile',
          discountPercent: 20,
          maxDiscountVnd: 200_000,
          minOrderVnd: 500_000,
          category: 'Công nghệ',
          affiliateUrl: 'https://shopee.vn/m/ma-giam-gia',
          sourceName: 'TestFeed',
          isDemo: false,
          isFlashHour: false,
          flashSlot: null,
          startsAt: new Date(now.getTime() - 3600_000).toISOString(),
          expiresAt: new Date(now.getTime() + 24 * 3600_000).toISOString(),
          remainingRatio: 0.7,
        },
      ],
      now
    );

    // Untracked URL still returns bestVoucher preview
    const untrackedRes = await fetch(`${baseUrl}/api/watchlist/match`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productUrl: 'https://shopee.vn/ban-phim-co-i.888.999?sp_atk=ref1',
        priceVnd: 1_500_000,
      }),
    });
    assert.equal(untrackedRes.status, 200);
    const untrackedBody = (await untrackedRes.json()) as {
      matched: boolean;
      bestVoucher: { code: string; estimatedFinalPriceVnd: number } | null;
    };
    assert.equal(untrackedBody.matched, false);
    assert.equal(untrackedBody.bestVoucher?.code, 'SHOPEE200K');
    assert.equal(untrackedBody.bestVoucher?.estimatedFinalPriceVnd, 1_300_000);

    // Create item, then match with different tracking query params + passive autoSync drop
    const createRes = await fetch(`${baseUrl}/api/watchlist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productUrl: 'https://shopee.vn/loa-bluetooth-i.100.200?sp_atk=orig',
        name: 'Loa Bluetooth',
        currentPriceVnd: 2_000_000,
        targetPriceVnd: 1_750_000,
      }),
    });
    assert.equal(createRes.status, 201);

    const matchedRes = await fetch(`${baseUrl}/api/watchlist/match`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productUrl: 'https://shopee.vn/loa-bluetooth-i.100.200?sp_atk=other123&utm_source=ads',
        priceVnd: 1_690_000,
        autoSync: true,
      }),
    });
    assert.equal(matchedRes.status, 200);
    const matchedBody = (await matchedRes.json()) as {
      matched: boolean;
      alertTriggered: boolean;
      item: { currentPriceVnd: number; signal: string; history: Array<unknown> } | null;
    };
    assert.equal(matchedBody.matched, true);
    assert.equal(matchedBody.item?.currentPriceVnd, 1_690_000);
    assert.equal(matchedBody.item?.signal, 'TARGET_REACHED');
    assert.equal(matchedBody.item?.history.length, 2);
    assert.equal(matchedBody.alertTriggered, true);
  });
});

test('isPublicHttpUrl blocks private/loopback/unsafe targets and allows public web URLs', () => {
  assert.equal(isPublicHttpUrl('https://cellphones.com.vn/sp'), true);
  assert.equal(isPublicHttpUrl('http://example.com/product'), true);
  assert.equal(isPublicHttpUrl('http://127.0.0.1:4000/api'), false);
  assert.equal(isPublicHttpUrl('http://localhost/test'), false);
  assert.equal(isPublicHttpUrl('http://169.254.169.254/latest/meta-data'), false);
  assert.equal(isPublicHttpUrl('http://192.168.1.1/admin'), false);
  assert.equal(isPublicHttpUrl('http://10.0.0.1'), false);
  assert.equal(isPublicHttpUrl('http://172.16.0.5'), false);
  assert.equal(isPublicHttpUrl('javascript:alert(1)'), false);
});
