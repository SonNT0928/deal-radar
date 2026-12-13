import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateAlerts } from '../src/services/detector.js';
import { AlertRule, Voucher } from '../src/types.js';
import { extractDiscountMeta, isSpecialSaleDay, unwrapAffiliateUrl } from '../src/utils/vnTime.js';

const DEFAULT_RULES: AlertRule = {
  emailRecipients: ['buyer@example.com'],
  minDiscountPercent: 20,
  megaDiscountPercent: 30,
  normalDaySurgeCount: 3,
  surgeWindowMinutes: 60,
  platforms: ['shopee', 'lazada', 'tiki', 'tiktok'],
  flashSlots: ['00:00', '09:00', '12:00', '15:00', '18:00', '20:00', '21:00', '22:00'],
  notifyFlashBeforeMinutes: 10,
  cooldownMinutes: 180,
  emailEnabled: true,
  pushEnabled: true,
};

function makeVoucher(overrides: Partial<Voucher> & { id: number }): Voucher {
  const now = new Date('2026-04-08T10:00:00+07:00'); // Normal day (April 8)
  return {
    externalId: `ext_${overrides.id}`,
    platform: 'shopee',
    code: `CODE${overrides.id}`,
    title: `Voucher ${overrides.id}`,
    description: 'Chi tiết ưu đãi',
    discountPercent: 20,
    maxDiscountVnd: 100_000,
    minOrderVnd: 200_000,
    category: 'Toàn sàn',
    affiliateUrl: 'https://shopee.vn',
    sourceName: 'Test',
    isDemo: false,
    isFlashHour: false,
    flashSlot: null,
    isSpecialSaleDay: false,
    startsAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 6 * 3600 * 1000).toISOString(),
    remainingRatio: 0.5,
    fingerprint: `fp_${overrides.id}`,
    firstSeenAt: now.toISOString(),
    lastSeenAt: now.toISOString(),
    notifiedEmail: false,
    ...overrides,
  };
}

test('isSpecialSaleDay detects double-days, 15th, 25th and normal days accurately in ICT', () => {
  assert.equal(isSpecialSaleDay(new Date('2026-12-12T10:00:00+07:00')).isSpecial, true);
  assert.equal(isSpecialSaleDay(new Date('2026-01-01T00:05:00+07:00')).isSpecial, true);
  assert.equal(isSpecialSaleDay(new Date('2026-02-02T15:00:00+07:00')).isSpecial, true);
  assert.equal(isSpecialSaleDay(new Date('2026-05-15T12:00:00+07:00')).isSpecial, true);
  assert.equal(isSpecialSaleDay(new Date('2026-08-25T20:00:00+07:00')).isSpecial, true);

  // Normal days
  assert.equal(isSpecialSaleDay(new Date('2026-12-13T15:00:00+07:00')).isSpecial, false);
  assert.equal(isSpecialSaleDay(new Date('2026-03-17T09:00:00+07:00')).isSpecial, false);
});

test('NORMAL_DAY_SURGE triggers when >=3 big vouchers (>=20%) appear on a normal day', () => {
  const now = new Date('2026-04-08T10:15:00+07:00');
  const vouchers: Voucher[] = [
    makeVoucher({ id: 1, platform: 'shopee', discountPercent: 20, firstSeenAt: '2026-04-08T10:00:00+07:00' }),
    makeVoucher({ id: 2, platform: 'lazada', discountPercent: 25, firstSeenAt: '2026-04-08T10:05:00+07:00' }),
    makeVoucher({ id: 3, platform: 'tiktok', discountPercent: 30, firstSeenAt: '2026-04-08T10:10:00+07:00' }),
  ];

  const alerts = evaluateAlerts(vouchers, DEFAULT_RULES, now, null);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].alertType, 'NORMAL_DAY_SURGE');
  assert.equal(alerts[0].vouchers.length, 3);
});

test('Only 2 vouchers under 30% on a normal day do not trigger surge or mega alert', () => {
  const now = new Date('2026-04-08T10:15:00+07:00');
  const vouchers: Voucher[] = [
    makeVoucher({ id: 1, platform: 'shopee', discountPercent: 20 }),
    makeVoucher({ id: 2, platform: 'lazada', discountPercent: 25 }),
  ];

  const alerts = evaluateAlerts(vouchers, DEFAULT_RULES, now, null);
  assert.equal(alerts.length, 0);
});

test('Single 30% voucher triggers MEGA_VOUCHER even on a normal day', () => {
  const now = new Date('2026-04-08T10:15:00+07:00');
  const vouchers: Voucher[] = [makeVoucher({ id: 1, platform: 'lazada', discountPercent: 30 })];

  const alerts = evaluateAlerts(vouchers, DEFAULT_RULES, now, null);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].alertType, 'MEGA_VOUCHER');
});

test('FLASH_HOUR_DROP triggers when drop starts within notifyFlashBeforeMinutes, ignores distant drops', () => {
  const now = new Date('2026-04-08T11:52:00+07:00');
  const vouchers: Voucher[] = [
    makeVoucher({
      id: 10,
      isFlashHour: true,
      flashSlot: '12:00',
      discountPercent: 25,
      startsAt: '2026-04-08T12:00:00+07:00',
      expiresAt: '2026-04-08T12:30:00+07:00',
    }),
    makeVoucher({
      id: 11,
      isFlashHour: true,
      flashSlot: '20:00',
      discountPercent: 25,
      startsAt: '2026-04-08T20:00:00+07:00',
      expiresAt: '2026-04-08T20:30:00+07:00',
    }),
  ];

  const alerts = evaluateAlerts(vouchers, DEFAULT_RULES, now, null);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].alertType, 'FLASH_HOUR_DROP');
  assert.deepEqual(
    alerts[0].vouchers.map((v) => v.id),
    [10]
  );
});

test('extractDiscountMeta parses Vietnamese voucher headlines accurately', () => {
  const meta = extractDiscountMeta(
    'Shopee giảm 25% tối đa 100K đơn từ 200K mã SHP25VIP khung 12h'
  );
  assert.equal(meta.platform, 'shopee');
  assert.equal(meta.discountPercent, 25);
  assert.equal(meta.maxDiscountVnd, 100_000);
  assert.equal(meta.minOrderVnd, 200_000);
  assert.equal(meta.code, 'SHP25VIP');
  assert.equal(meta.flashSlot, '12:00');
  assert.equal(meta.isFlashHour, true);

  const ttMeta = extractDiscountMeta(
    'TikTok Shop Mega Live giảm 30% tối đa 250K đơn từ 300K mã TTLIVE30 khung 20h'
  );
  assert.equal(ttMeta.platform, 'tiktok');
  assert.equal(ttMeta.discountPercent, 30);
  assert.equal(ttMeta.maxDiscountVnd, 250_000);
  assert.equal(ttMeta.minOrderVnd, 300_000);
  assert.equal(ttMeta.code, 'TTLIVE30');
  assert.equal(ttMeta.flashSlot, '20:00');
  assert.equal(ttMeta.isFlashHour, true);

  const ttAlias = extractDiscountMeta('ttshop giảm 25% live giờ vàng mã TT25LIVE');
  assert.equal(ttAlias.platform, 'tiktok');
  assert.equal(ttAlias.isFlashHour, true);

  // Real AccessTrade VNĐ formatting with thousands separators
  const at1 = extractDiscountMeta(
    '[ZEE Store Vietnam]-Giảm 20%-tối đa 30,000 VNĐ cho đơn tối thiểu 100,000 VNĐ'
  );
  assert.equal(at1.discountPercent, 20);
  assert.equal(at1.maxDiscountVnd, 30_000);
  assert.equal(at1.minOrderVnd, 100_000);

  const at2 = extractDiscountMeta(
    '[Lazada Mall]-Giảm 25%-tối đa 1,000,000 VNĐ cho đơn tối thiểu 2,000,000 VNĐ'
  );
  assert.equal(at2.platform, 'lazada');
  assert.equal(at2.discountPercent, 25);
  assert.equal(at2.maxDiscountVnd, 1_000_000);
  assert.equal(at2.minOrderVnd, 2_000_000);

  const atZero = extractDiscountMeta('[VIFON ]-Giảm 42%-tối đa 0 VNĐ cho đơn tối thiểu 0 VNĐ');
  assert.equal(atZero.discountPercent, 42);
  assert.equal(atZero.maxDiscountVnd, null);
  assert.equal(atZero.minOrderVnd, null);
});

test('unwrapAffiliateUrl extracts direct Shopee URL from go.isclix.com wrapper and rejects unsafe schemes', () => {
  const wrapped =
    'https://go.isclix.com/deep_link/7134283207981432914?url=https%3A%2F%2Fshopee.vn%2Fsearch%3FpromotionId%3D1573776971960320%26voucherCode%3DVIFOVCFR3';
  assert.equal(
    unwrapAffiliateUrl(wrapped),
    'https://shopee.vn/search?promotionId=1573776971960320&voucherCode=VIFOVCFR3'
  );

  const direct = 'https://shopee.vn/m/ma-giam-gia';
  assert.equal(unwrapAffiliateUrl(direct), direct);

  const unsafe = 'https://go.isclix.com/deep_link/123?url=javascript:alert(1)';
  assert.equal(unwrapAffiliateUrl(unsafe), unsafe);
});
