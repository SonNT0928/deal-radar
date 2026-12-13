import assert from 'node:assert/strict';
import test from 'node:test';
import { autoSaveHotVouchers, initDatabase, listSavedVouchers, upsertVouchers } from '../src/db.js';
import { scoreVoucher } from '../src/services/dealScorer.js';
import { IncomingVoucher } from '../src/types.js';

test('scoreVoucher classifies SUPER_HOT, HOT, GOOD, and NORMAL accurately', () => {
  const superHot = scoreVoucher({
    discountPercent: 35,
    maxDiscountVnd: 250_000,
    minOrderVnd: 300_000,
    isFlashHour: true,
    remainingRatio: 0.18,
    isSpecialSaleDay: false,
  });
  assert.ok(superHot.score >= 82, `expected >=82, got ${superHot.score}`);
  assert.equal(superHot.tier, 'SUPER_HOT');

  const hotNormalDay = scoreVoucher({
    discountPercent: 30,
    maxDiscountVnd: 200_000,
    minOrderVnd: 350_000,
    isFlashHour: false,
    remainingRatio: 0.65,
    isSpecialSaleDay: false,
  });
  assert.ok(hotNormalDay.score >= 70 && hotNormalDay.score < 82, `got ${hotNormalDay.score}`);
  assert.equal(hotNormalDay.tier, 'HOT');

  const goodDeal = scoreVoucher({
    discountPercent: 25,
    maxDiscountVnd: 200_000,
    minOrderVnd: 350_000,
    isFlashHour: false,
    remainingRatio: 0.65,
    isSpecialSaleDay: false,
  });
  assert.ok(goodDeal.score >= 55 && goodDeal.score < 70, `got ${goodDeal.score}`);
  assert.equal(goodDeal.tier, 'GOOD');

  const weakDeal = scoreVoucher({
    discountPercent: 10,
    maxDiscountVnd: 15_000,
    minOrderVnd: 500_000,
    isFlashHour: false,
    remainingRatio: null,
    isSpecialSaleDay: true,
  });
  assert.ok(weakDeal.score < 55, `got ${weakDeal.score}`);
  assert.equal(weakDeal.tier, 'NORMAL');
});

test('autoSaveHotVouchers respects autoSaveEnabled toggle and deduplicates repeats', () => {
  const ctx = initDatabase(':memory:');
  const now = new Date('2026-04-08T10:00:00+07:00'); // Normal day

  const items: IncomingVoucher[] = [
    {
      externalId: 'hot1',
      platform: 'shopee',
      code: 'HOT35',
      title: 'Shopee 35% Flash',
      description: 'Hot deal',
      discountPercent: 35,
      maxDiscountVnd: 250_000,
      minOrderVnd: 300_000,
      category: 'Mall',
      affiliateUrl: 'https://shopee.vn',
      sourceName: 'Test',
      isDemo: false,
      isFlashHour: true,
      flashSlot: '12:00',
      startsAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 6 * 3600 * 1000).toISOString(),
      remainingRatio: 0.15,
    },
    {
      externalId: 'weak1',
      platform: 'lazada',
      code: 'WEAK10',
      title: 'Lazada 10%',
      description: 'Small deal',
      discountPercent: 10,
      maxDiscountVnd: 20_000,
      minOrderVnd: 500_000,
      category: 'All',
      affiliateUrl: 'https://lazada.vn',
      sourceName: 'Test',
      isDemo: false,
      isFlashHour: false,
      flashSlot: null,
      startsAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 6 * 3600 * 1000).toISOString(),
      remainingRatio: null,
    },
  ];

  upsertVouchers(ctx.db, items, now);

  const disabledRes = autoSaveHotVouchers(
    ctx.db,
    {
      emailRecipients: [],
      minDiscountPercent: 20,
      megaDiscountPercent: 30,
      normalDaySurgeCount: 3,
      surgeWindowMinutes: 60,
      platforms: ['shopee', 'lazada'],
      flashSlots: [],
      notifyFlashBeforeMinutes: 10,
      cooldownMinutes: 180,
      emailEnabled: true,
      pushEnabled: true,
      autoSaveEnabled: false,
      autoSaveMinScore: 70,
      peakModeEnabled: false,
      accountLabel: 'Tài khoản Test',
    },
    now
  );
  assert.equal(disabledRes.autoSavedCount, 0);

  const enabledRules = {
    emailRecipients: [],
    minDiscountPercent: 20,
    megaDiscountPercent: 30,
    normalDaySurgeCount: 3,
    surgeWindowMinutes: 60,
    platforms: ['shopee', 'lazada'] as Array<'shopee' | 'lazada'>,
    flashSlots: [],
    notifyFlashBeforeMinutes: 10,
    cooldownMinutes: 180,
    emailEnabled: true,
    pushEnabled: true,
    autoSaveEnabled: true,
    autoSaveMinScore: 70,
    peakModeEnabled: false,
    accountLabel: 'Tài khoản Test',
  };

  const firstRun = autoSaveHotVouchers(ctx.db, enabledRules, now);
  assert.equal(firstRun.autoSavedCount, 1);

  const secondRun = autoSaveHotVouchers(ctx.db, enabledRules, now);
  assert.equal(secondRun.autoSavedCount, 0);

  const vault = listSavedVouchers(ctx.db, 'all', now);
  assert.equal(vault.items.length, 1);
  assert.equal(vault.items[0].code, 'HOT35');
  assert.equal(vault.stats.pendingClaim, 1);

  ctx.close();
});
