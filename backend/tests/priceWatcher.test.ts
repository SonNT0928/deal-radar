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
  extractTikiProductId,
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

  try {
    await fn(baseUrl, ctx);
  } finally {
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

    // Backup export / import round-trip into fresh DB
    const snapshot = exportStateSnapshot(ctx.db);
    assert.equal(snapshot.watchedProducts?.length, 1);
    assert.equal(snapshot.watchedProducts?.[0]?.history.length, 2);

    const freshDb = initDatabase(':memory:', 'tester@example.com');
    try {
      const imp = importStateSnapshot(freshDb.db, snapshot);
      assert.equal(imp.importedWatchedProducts, 1);
      const snapshot2 = exportStateSnapshot(freshDb.db);
      assert.equal(snapshot2.watchedProducts?.length, 1);
      assert.equal(snapshot2.watchedProducts?.[0]?.history.length, 2);
    } finally {
      freshDb.close();
    }

    // Delete
    const delRes = await fetch(`${baseUrl}/api/watchlist/${prodId}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    const emptyList = await (await fetch(`${baseUrl}/api/watchlist`)).json() as { count: number };
    assert.equal(emptyList.count, 0);
  });
});
