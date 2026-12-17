import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import {
  initDatabase,
  listVouchers,
  reconcileMissingSourceVouchers,
  reportVoucherFeedback,
  upsertVouchers,
} from '../src/db.js';

async function withTestServer(
  fn: (baseUrl: string, previewDir: string) => Promise<void>,
  webhookSecret = '',
  cronSecret = ''
) {
  const previewDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dealradar-test-'));
  const ctx = initDatabase(':memory:', 'tester@example.com');
  const config = loadConfig({
    dbPath: ':memory:',
    previewDir,
    enableDemoSource: true,
    webhookSecret,
    cronSecret,
  });

  const app = createApp(ctx.db, config);
  const server = http.createServer(app);

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await fn(baseUrl, previewDir);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    ctx.close();
    fs.rmSync(previewDir, { recursive: true, force: true });
  }
}

test('GET /api/health, POST /api/scan, GET /api/vouchers, GET /api/flash-schedule work end-to-end', async () => {
  await withTestServer(async (baseUrl) => {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as {
      ok: boolean;
      emailMode: string;
      activeSources: Array<{ name: string }>;
    };
    assert.equal(health.ok, true);
    assert.equal(health.emailMode, 'preview');
    assert.ok(health.activeSources.some((s) => s.name === 'tiktok_shop_affiliate'));

    const scanRes = await fetch(`${baseUrl}/api/scan`, { method: 'POST' });
    assert.equal(scanRes.status, 200);
    const scan = (await scanRes.json()) as { fetched: number; inserted: number; alertsTriggered: unknown[] };
    assert.ok(scan.fetched >= 5);
    assert.ok(scan.inserted >= 5);
    assert.ok(scan.alertsTriggered.length >= 1);

    const vRes = await fetch(`${baseUrl}/api/vouchers?minDiscount=25`);
    assert.equal(vRes.status, 200);
    const vData = (await vRes.json()) as { count: number; vouchers: Array<{ discountPercent: number }> };
    assert.ok(vData.count >= 3);
    assert.ok(vData.vouchers.every((v) => v.discountPercent >= 25));

    const ttRes = await fetch(`${baseUrl}/api/vouchers?platform=tiktok`);
    assert.equal(ttRes.status, 200);
    const ttData = (await ttRes.json()) as {
      count: number;
      vouchers: Array<{ platform: string; isFlashHour: boolean; hotScore: number }>;
    };
    assert.ok(ttData.count >= 3);
    assert.ok(ttData.vouchers.every((v) => v.platform === 'tiktok'));
    assert.ok(ttData.vouchers.some((v) => v.isFlashHour));
    assert.ok(ttData.vouchers.some((v) => v.hotScore >= 70));

    const flashRes = await fetch(`${baseUrl}/api/flash-schedule`);
    assert.equal(flashRes.status, 200);
    const flashData = (await flashRes.json()) as { slots: Array<{ slot: string }> };
    assert.ok(flashData.slots.length >= 8);
  });
});

test('PUT /api/settings, POST /api/alerts/test-email, GET /api/alerts, feeds, and webhook secret work', async () => {
  await withTestServer(async (baseUrl, previewDir) => {
    const putRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        emailRecipients: ['alice@example.com'],
        minDiscountPercent: 25,
        normalDaySurgeCount: 2,
      }),
    });
    assert.equal(putRes.status, 200);
    const putJson = (await putRes.json()) as { rules: { minDiscountPercent: number; emailRecipients: string[] } };
    assert.equal(putJson.rules.minDiscountPercent, 25);
    assert.deepEqual(putJson.rules.emailRecipients, ['alice@example.com']);

    const testEmailRes = await fetch(`${baseUrl}/api/alerts/test-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(testEmailRes.status, 200);
    const testEmailJson = (await testEmailRes.json()) as {
      log: { status: string; previewPath: string | null };
    };
    assert.equal(testEmailJson.log.status, 'PREVIEW');
    assert.ok(testEmailJson.log.previewPath && fs.existsSync(testEmailJson.log.previewPath));
    assert.ok(testEmailJson.log.previewPath.startsWith(previewDir));

    const alertsRes = await fetch(`${baseUrl}/api/alerts`);
    assert.equal(alertsRes.status, 200);
    const alertsJson = (await alertsRes.json()) as { alerts: Array<{ alertType: string }> };
    assert.ok(alertsJson.alerts.some((a) => a.alertType === 'TEST_EMAIL'));

    // Feed CRUD
    const addFeedRes = await fetch(`${baseUrl}/api/feeds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Blog Săn Sale',
        url: 'https://example.com/deals.rss',
        kind: 'rss',
        platformHint: 'shopee',
      }),
    });
    assert.equal(addFeedRes.status, 201);
    const feedJson = (await addFeedRes.json()) as { feed: { id: number } };

    const delFeedRes = await fetch(`${baseUrl}/api/feeds/${feedJson.feed.id}`, { method: 'DELETE' });
    assert.equal(delFeedRes.status, 200);

    // Webhook secret rejection & success
    const badWh = await fetch(`${baseUrl}/api/webhooks/vouchers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Shopee 30%', discountPercent: 30, platform: 'shopee' }),
    });
    assert.equal(badWh.status, 401);

    const goodWh = await fetch(`${baseUrl}/api/webhooks/vouchers`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': 'my-secret',
      },
      body: JSON.stringify({
        platform: 'lazada',
        code: 'LAZWH35',
        title: 'Lazada Webhook giảm 35% tối đa 150K',
        discountPercent: 35,
      }),
    });
    assert.equal(goodWh.status, 201);
    const whJson = (await goodWh.json()) as { inserted: number; alertsTriggered: Array<{ alertType: string }> };
    assert.equal(whJson.inserted, 1);
    assert.ok(whJson.alertsTriggered.length >= 1);
  }, 'my-secret');
});

test('Auto-vault, toggle-mode, quick-save-all, status update, and delete work end-to-end', async () => {
  await withTestServer(async (baseUrl) => {
    const scanRes = await fetch(`${baseUrl}/api/scan`, { method: 'POST' });
    assert.equal(scanRes.status, 200);
    const scan = (await scanRes.json()) as { autoSavedCount: number };
    assert.ok(scan.autoSavedCount >= 1);

    const vaultRes = await fetch(`${baseUrl}/api/vault`);
    assert.equal(vaultRes.status, 200);
    const vault = (await vaultRes.json()) as {
      items: Array<{ id: number; hotScore: number; claimStatus: string }>;
      stats: { totalSaved: number; pendingClaim: number };
      autoSaveEnabled: boolean;
      peakModeEnabled: boolean;
    };
    assert.ok(vault.items.length >= 1);
    assert.equal(vault.autoSaveEnabled, true);
    assert.equal(vault.peakModeEnabled, false);
    assert.ok(vault.items.every((item) => item.hotScore >= 70));

    // Toggle Peak Mode ON and lower autoSaveMinScore
    const toggleRes = await fetch(`${baseUrl}/api/vault/toggle-mode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        peakModeEnabled: true,
        autoSaveEnabled: true,
        autoSaveMinScore: 55,
      }),
    });
    assert.equal(toggleRes.status, 200);
    const toggleJson = (await toggleRes.json()) as {
      rules: { peakModeEnabled: boolean; autoSaveMinScore: number };
    };
    assert.equal(toggleJson.rules.peakModeEnabled, true);
    assert.equal(toggleJson.rules.autoSaveMinScore, 55);

    // Quick-save all with explicit voucherIds (including non-existent ID negative case) & minScore=55
    const allVouchersRes = await fetch(`${baseUrl}/api/vouchers`);
    const allVouchersJson = (await allVouchersRes.json()) as {
      vouchers: Array<{ id: number; hotScore: number }>;
    };
    const allIds = allVouchersJson.vouchers.map((v) => v.id);

    const quickRes = await fetch(`${baseUrl}/api/vault/quick-save-all`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ minScore: 55 }),
    });
    assert.equal(quickRes.status, 200);
    const quickJson = (await quickRes.json()) as { autoSavedCount: number; stats: { totalSaved: number } };
    const hotOrGoodCount = allVouchersJson.vouchers.filter((v) => v.hotScore >= 55).length;
    assert.equal(quickJson.stats.totalSaved, hotOrGoodCount);

    const quickIdsRes = await fetch(`${baseUrl}/api/vault/quick-save-all`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ voucherIds: [...allIds, 999999] }),
    });
    assert.equal(quickIdsRes.status, 200);
    const quickIdsJson = (await quickIdsRes.json()) as {
      autoSavedCount: number;
      stats: { totalSaved: number };
    };
    assert.ok(quickIdsJson.autoSavedCount >= 1);
    assert.equal(quickIdsJson.stats.totalSaved, allIds.length);

    const firstId = vault.items[0].id;
    const patchRes = await fetch(`${baseUrl}/api/vault/${firstId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ claimStatus: 'claimed_on_platform' }),
    });
    assert.equal(patchRes.status, 200);
    const patchJson = (await patchRes.json()) as { stats: { claimedCount: number } };
    assert.ok(patchJson.stats.claimedCount >= 1);

    const delRes = await fetch(`${baseUrl}/api/vault/${firstId}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
  });
});

test('Cloud /api/ping, /api/cron/scan secret protection, /api/backup export/import, and InitialRuleSeed work', async () => {
  await withTestServer(
    async (baseUrl) => {
      const pingRes = await fetch(`${baseUrl}/api/ping`);
      assert.equal(pingRes.status, 200);
      const pingJson = (await pingRes.json()) as { ok: boolean };
      assert.equal(pingJson.ok, true);

      const unauthCron = await fetch(`${baseUrl}/api/cron/scan`, { method: 'POST' });
      assert.equal(unauthCron.status, 401);

      const authCronPost = await fetch(`${baseUrl}/api/cron/scan`, {
        method: 'POST',
        headers: { 'x-cron-secret': 'cloud-cron-123' },
      });
      assert.equal(authCronPost.status, 200);
      const cronJson = (await authCronPost.json()) as { ok: boolean; fetched: number; autoSavedCount: number };
      assert.equal(cronJson.ok, true);
      assert.ok(cronJson.fetched >= 5);

      const authCronQuery = await fetch(`${baseUrl}/api/cron/scan?secret=cloud-cron-123`);
      assert.equal(authCronQuery.status, 200);

      // Export & import backup
      await fetch(`${baseUrl}/api/feeds`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Backup Feed',
          url: 'https://example.com/backup.rss',
          kind: 'rss',
          platformHint: 'tiktok',
        }),
      });

      const exportRes = await fetch(`${baseUrl}/api/backup/export`, {
        headers: { Authorization: 'Bearer cloud-cron-123' },
      });
      assert.equal(exportRes.status, 200);
      const snapshot = (await exportRes.json()) as {
        rules: { minDiscountPercent: number };
        customFeeds: Array<{ url: string }>;
      };
      assert.ok(snapshot.customFeeds.some((f) => f.url === 'https://example.com/backup.rss'));

      const importRes = await fetch(`${baseUrl}/api/backup/import`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-cron-secret': 'cloud-cron-123',
        },
        body: JSON.stringify(snapshot),
      });
      assert.equal(importRes.status, 200);
    },
    '',
    'cloud-cron-123'
  );

  // Verify InitialRuleSeed with comma-separated emails
  const seeded = initDatabase(':memory:', {
    defaultAlertEmail: 'one@example.com, two@example.com',
    minDiscountPercent: 25,
    megaDiscountPercent: 35,
    autoSaveMinScore: 80,
    accountLabel: 'Ví Cloud',
  });
  const rulesRes = seeded.db.prepare('SELECT * FROM alert_rules WHERE id = 1').get() as Record<string, unknown>;
  assert.deepEqual(JSON.parse(String(rulesRes.email_recipients)), ['one@example.com', 'two@example.com']);
  assert.equal(Number(rulesRes.min_discount_percent), 25);
  assert.equal(Number(rulesRes.auto_save_min_score), 80);
  assert.equal(String(rulesRes.account_label), 'Ví Cloud');
  seeded.close();
});

test('Dual-server Primary <-> Backup HA sync-to and failover cron scan work live', async () => {
  const dir1 = fs.mkdtempSync(path.join(os.tmpdir(), 'dealradar-ha1-'));
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'dealradar-ha2-'));
  const ctx1 = initDatabase(':memory:', 'primary@example.com');
  const ctx2 = initDatabase(':memory:', '');

  const primaryApp = createApp(
    ctx1.db,
    loadConfig({
      dbPath: ':memory:',
      previewDir: dir1,
      cronSecret: 'ha-secret',
      nodeRole: 'primary',
      enableDemoSource: true,
    })
  );
  const backupApp = createApp(
    ctx2.db,
    loadConfig({
      dbPath: ':memory:',
      previewDir: dir2,
      cronSecret: 'ha-secret',
      nodeRole: 'backup',
      enableDemoSource: true,
    })
  );

  const server1 = http.createServer(primaryApp);
  const server2 = http.createServer(backupApp);
  await new Promise<void>((resolve) => server1.listen(0, '127.0.0.1', resolve));
  await new Promise<void>((resolve) => server2.listen(0, '127.0.0.1', resolve));

  const pPort = (server1.address() as { port: number }).port;
  const bPort = (server2.address() as { port: number }).port;
  const primaryUrl = `http://127.0.0.1:${pPort}`;
  const backupUrl = `http://127.0.0.1:${bPort}`;

  try {
    const h1 = (await (await fetch(`${primaryUrl}/api/health`)).json()) as { nodeRole: string };
    const h2 = (await (await fetch(`${backupUrl}/api/health`)).json()) as { nodeRole: string };
    assert.equal(h1.nodeRole, 'primary');
    assert.equal(h2.nodeRole, 'backup');

    await fetch(`${primaryUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ minDiscountPercent: 25, autoSaveMinScore: 75 }),
    });
    await fetch(`${primaryUrl}/api/feeds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'HA TikTok Feed',
        url: 'https://example.com/ha-tiktok.rss',
        kind: 'rss',
        platformHint: 'tiktok',
      }),
    });

    const syncRes = await fetch(`${primaryUrl}/api/backup/sync-to`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-cron-secret': 'ha-secret' },
      body: JSON.stringify({ targetUrl: backupUrl }),
    });
    assert.equal(syncRes.status, 200);
    const syncJson = (await syncRes.json()) as { ok: boolean; syncedFeeds: number };
    assert.equal(syncJson.ok, true);
    assert.equal(syncJson.syncedFeeds, 1);

    const backupSettings = (await (await fetch(`${backupUrl}/api/settings`)).json()) as {
      rules: { emailRecipients: string[]; minDiscountPercent: number; autoSaveMinScore: number };
    };
    assert.deepEqual(backupSettings.rules.emailRecipients, ['primary@example.com']);
    assert.equal(backupSettings.rules.minDiscountPercent, 25);
    assert.equal(backupSettings.rules.autoSaveMinScore, 75);

    const backupFeeds = (await (await fetch(`${backupUrl}/api/feeds`)).json()) as {
      feeds: Array<{ url: string }>;
    };
    assert.equal(backupFeeds.feeds.length, 1);
    assert.equal(backupFeeds.feeds[0].url, 'https://example.com/ha-tiktok.rss');

    // Simulate Failover triggering Backup's /api/cron/scan when Primary is down/quota-limited
    const failoverCron = await fetch(`${backupUrl}/api/cron/scan`, {
      method: 'POST',
      headers: { 'x-cron-secret': 'ha-secret' },
    });
    assert.equal(failoverCron.status, 200);
    const failoverJson = (await failoverCron.json()) as { ok: boolean; fetched: number; autoSavedCount: number };
    assert.equal(failoverJson.ok, true);
    assert.ok(failoverJson.fetched >= 5);
    assert.ok(failoverJson.autoSavedCount >= 1);
  } finally {
    await new Promise<void>((resolve) => server1.close(() => resolve()));
    await new Promise<void>((resolve) => server2.close(() => resolve()));
    ctx1.close();
    ctx2.close();
    fs.rmSync(dir1, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});

test('4-layer availability: feedback working/exhausted, hideDemo, negative 400/404, and missing-source reconciliation', async () => {
  await withTestServer(async (baseUrl) => {
    const scanRes = await fetch(`${baseUrl}/api/scan`, { method: 'POST' });
    assert.equal(scanRes.status, 200);

    const healthJson = (await (await fetch(`${baseUrl}/api/health`)).json()) as { hasRealSource: boolean };
    assert.equal(healthJson.hasRealSource, false);

    // hideDemo=true excludes demo vouchers
    const noDemo = (await (await fetch(`${baseUrl}/api/vouchers?hideDemo=true`)).json()) as { count: number };
    assert.equal(noDemo.count, 0);

    const listJson = (await (await fetch(`${baseUrl}/api/vouchers`)).json()) as {
      vouchers: Array<{ id: number }>;
    };
    const id1 = listJson.vouchers[0].id;
    const id2 = listJson.vouchers[1].id;

    // Feedback working
    const workRes = await fetch(`${baseUrl}/api/vouchers/${id1}/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'working' }),
    });
    assert.equal(workRes.status, 200);
    const workJson = (await workRes.json()) as {
      voucher: { availabilityStatus: string; verifiedWorkingCount: number };
    };
    assert.equal(workJson.voucher.availabilityStatus, 'verified_working');
    assert.equal(workJson.voucher.verifiedWorkingCount, 1);

    // Feedback exhausted hides voucher from default GET /api/vouchers
    const exhRes = await fetch(`${baseUrl}/api/vouchers/${id2}/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'exhausted' }),
    });
    assert.equal(exhRes.status, 200);

    const afterExh = (await (await fetch(`${baseUrl}/api/vouchers`)).json()) as {
      vouchers: Array<{ id: number }>;
    };
    assert.equal(afterExh.vouchers.some((v) => v.id === id2), false);

    const withExh = (await (await fetch(`${baseUrl}/api/vouchers?includeExhausted=true`)).json()) as {
      vouchers: Array<{ id: number }>;
    };
    assert.equal(withExh.vouchers.some((v) => v.id === id2), true);

    // Negative tests: invalid status (400) & non-existent voucher (404)
    const badStatus = await fetch(`${baseUrl}/api/vouchers/${id1}/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'invalid_state' }),
    });
    assert.equal(badStatus.status, 400);

    const missingVoucher = await fetch(`${baseUrl}/api/vouchers/999999/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'exhausted' }),
    });
    assert.equal(missingVoucher.status, 404);
  });

  // Unit check for reconcileMissingSourceVouchers: 1 missed -> likely_exhausted, 2 missed -> exhausted
  const ctx = initDatabase(':memory:');
  const now = new Date('2026-05-01T10:00:00+07:00');
  const expiresAt = new Date(now.getTime() + 6 * 3600 * 1000).toISOString();
  const up1 = upsertVouchers(
    ctx.db,
    [
      {
        externalId: 'at_keep',
        platform: 'shopee',
        code: 'KEEP20',
        title: 'Shopee Keep 20%',
        description: '',
        discountPercent: 20,
        maxDiscountVnd: 100_000,
        minOrderVnd: 200_000,
        category: 'Mall',
        affiliateUrl: 'https://shopee.vn',
        sourceName: 'AccessTrade VN',
        isDemo: false,
        isFlashHour: false,
        flashSlot: null,
        startsAt: now.toISOString(),
        expiresAt,
        remainingRatio: null,
      },
      {
        externalId: 'at_drop',
        platform: 'lazada',
        code: 'DROP30',
        title: 'Lazada Drop 30%',
        description: '',
        discountPercent: 30,
        maxDiscountVnd: 200_000,
        minOrderVnd: 300_000,
        category: 'LazMall',
        affiliateUrl: 'https://lazada.vn',
        sourceName: 'AccessTrade VN',
        isDemo: false,
        isFlashHour: false,
        flashSlot: null,
        startsAt: now.toISOString(),
        expiresAt,
        remainingRatio: null,
      },
    ],
    now
  );

  const keepFp = up1.seenFingerprintsBySource['AccessTrade VN'][0];
  // 1st scan missing DROP30 -> marked likely_exhausted
  const rec1 = reconcileMissingSourceVouchers(ctx.db, { 'AccessTrade VN': [keepFp] }, now);
  assert.equal(rec1.markedLikelyExhausted, 1);
  assert.equal(rec1.markedExhausted, 0);

  const list1 = listVouchers(ctx.db, {}, now);
  assert.equal(list1.find((v) => v.code === 'DROP30')?.availabilityStatus, 'likely_exhausted');

  // 2nd scan still missing DROP30 -> marked exhausted and hidden by default
  const rec2 = reconcileMissingSourceVouchers(ctx.db, { 'AccessTrade VN': [keepFp] }, now);
  assert.equal(rec2.markedExhausted, 1);

  const list2 = listVouchers(ctx.db, {}, now);
  assert.equal(list2.some((v) => v.code === 'DROP30'), false);

  // Returning in a subsequent scan (reported_exhausted_count === 0) recovers DROP30 back to active
  const dropVoucherInput = {
    externalId: 'at_drop',
    platform: 'lazada' as const,
    code: 'DROP30',
    title: 'Lazada Drop 30%',
    description: '',
    discountPercent: 30,
    maxDiscountVnd: 200_000,
    minOrderVnd: 300_000,
    category: 'LazMall',
    affiliateUrl: 'https://lazada.vn',
    sourceName: 'AccessTrade VN',
    isDemo: false,
    isFlashHour: false,
    flashSlot: null,
    startsAt: now.toISOString(),
    expiresAt,
    remainingRatio: null,
  };
  upsertVouchers(ctx.db, [dropVoucherInput], now);
  const listRecovered = listVouchers(ctx.db, {}, now);
  const recoveredDrop = listRecovered.find((v) => v.code === 'DROP30');
  assert.ok(recoveredDrop);
  assert.equal(recoveredDrop.availabilityStatus, 'active');

  // If user explicitly reported DROP30 as exhausted (reported_exhausted_count > 0), keep it exhausted
  reportVoucherFeedback(ctx.db, recoveredDrop.id, 'exhausted', now);
  upsertVouchers(ctx.db, [dropVoucherInput], now);
  const listAfterUserReport = listVouchers(ctx.db, {}, now);
  assert.equal(listAfterUserReport.some((v) => v.code === 'DROP30'), false);
  ctx.close();
});
