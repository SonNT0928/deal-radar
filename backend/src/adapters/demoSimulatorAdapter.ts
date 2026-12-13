import { DatabaseSync } from 'node:sqlite';
import { AppConfig } from '../config.js';
import { IncomingVoucher } from '../types.js';
import { DEFAULT_FLASH_SLOTS, getIctParts, makeIctIso } from '../utils/vnTime.js';
import { VoucherAdapter } from './types.js';

function pickUpcomingFlashSlots(now: Date): Array<{ slot: string; startsAt: Date; endsAt: Date }> {
  const parts = getIctParts(now);
  const candidates: Array<{ slot: string; startsAt: Date; endsAt: Date }> = [];

  for (const slot of DEFAULT_FLASH_SLOTS) {
    const hour = Number.parseInt(slot.split(':')[0], 10);
    const startsAt = new Date(makeIctIso(parts.year, parts.month, parts.day, hour, 0, 0));
    const endsAt = new Date(startsAt.getTime() + 45 * 60 * 1000);
    if (endsAt.getTime() > now.getTime()) {
      candidates.push({ slot, startsAt, endsAt });
    }
  }

  // Ensure at least two upcoming slots even late at night (22:30+ ICT)
  if (candidates.length < 2) {
    const tomorrow = new Date(now.getTime() + 24 * 3600 * 1000);
    const tParts = getIctParts(tomorrow);
    for (const slot of ['00:00', '09:00', '12:00']) {
      const hour = Number.parseInt(slot.split(':')[0], 10);
      const startsAt = new Date(makeIctIso(tParts.year, tParts.month, tParts.day, hour, 0, 0));
      const endsAt = new Date(startsAt.getTime() + 45 * 60 * 1000);
      candidates.push({ slot, startsAt, endsAt });
    }
  }

  return candidates;
}

export const demoSimulatorAdapter: VoucherAdapter = {
  name: 'demo_simulator',
  label: 'Demo Simulator (Dữ liệu mẫu VN)',
  isDemo: true,
  isConfigured(config: AppConfig): boolean {
    return config.enableDemoSource;
  },
  async fetchVouchers(config: AppConfig, _db: DatabaseSync, now: Date): Promise<IncomingVoucher[]> {
    if (!config.enableDemoSource) return [];

    const parts = getIctParts(now);
    const dayTag = `${String(parts.day).padStart(2, '0')}${String(parts.month).padStart(2, '0')}`;
    const slots = pickUpcomingFlashSlots(now);
    const nearSlot = slots[0];
    const laterSlot = slots[1] ?? slots[0];

    // Also include a flash slot starting in 5 minutes so alert detector & live countdown feel immediate
    const imminentStart = new Date(now.getTime() + 5 * 60 * 1000);
    const imminentEnd = new Date(imminentStart.getTime() + 30 * 60 * 1000);
    const nearStartIso = nearSlot.startsAt.toISOString();
    const nearEndIso = nearSlot.endsAt.toISOString();

    const endOfDay = new Date(now.getTime() + 14 * 3600 * 1000).toISOString();

    return [
      {
        externalId: `demo_shp_30_${dayTag}`,
        platform: 'shopee',
        code: `SHPVIP30${dayTag}`,
        title: '[Demo] Shopee Mall giảm 30% tối đa 300K (Đột biến ngày thường)',
        description: 'Áp dụng đơn từ 500K ngành Điện tử, Mỹ phẩm, Thời trang Mall.',
        discountPercent: 30,
        maxDiscountVnd: 300_000,
        minOrderVnd: 500_000,
        category: 'Shopee Mall',
        affiliateUrl: 'https://shopee.vn/m/ma-giam-gia',
        sourceName: 'Demo Simulator',
        isDemo: true,
        isFlashHour: false,
        flashSlot: null,
        startsAt: now.toISOString(),
        expiresAt: endOfDay,
        remainingRatio: 0.42,
      },
      {
        externalId: `demo_laz_25_${dayTag}`,
        platform: 'lazada',
        code: `LAZ25EXTRA${dayTag}`,
        title: '[Demo] Lazada LazMall giảm 25% tối đa 200K toàn sàn',
        description: 'Tự động cộng dồn Freeship Max, áp dụng đơn từ 350K.',
        discountPercent: 25,
        maxDiscountVnd: 200_000,
        minOrderVnd: 350_000,
        category: 'LazMall',
        affiliateUrl: 'https://www.lazada.vn/voucher',
        sourceName: 'Demo Simulator',
        isDemo: true,
        isFlashHour: false,
        flashSlot: null,
        startsAt: now.toISOString(),
        expiresAt: endOfDay,
        remainingRatio: 0.65,
      },
      {
        externalId: `demo_shp_20_${dayTag}`,
        platform: 'shopee',
        code: `SHP20LIVE${dayTag}`,
        title: '[Demo] Shopee Live giảm 20% tối đa 100K đơn từ 150K',
        description: 'Áp dụng sản phẩm gắn tag Shopee Live, số lượng có hạn trong ngày.',
        discountPercent: 20,
        maxDiscountVnd: 100_000,
        minOrderVnd: 150_000,
        category: 'Shopee Live',
        affiliateUrl: 'https://shopee.vn/m/shopee-live',
        sourceName: 'Demo Simulator',
        isDemo: true,
        isFlashHour: false,
        flashSlot: null,
        startsAt: now.toISOString(),
        expiresAt: endOfDay,
        remainingRatio: 0.58,
      },
      {
        externalId: `demo_tiktok_25_${dayTag}`,
        platform: 'tiktok',
        code: `TT25MEGA${dayTag}`,
        title: '[Demo] TikTok Shop Mega Voucher giảm 25% tối đa 150K',
        description: 'Áp dụng giỏ hàng Video & Livestream cho đơn từ 250K.',
        discountPercent: 25,
        maxDiscountVnd: 150_000,
        minOrderVnd: 250_000,
        category: 'TikTok Shop',
        affiliateUrl: 'https://www.tiktok.com/shop',
        sourceName: 'Demo Simulator',
        isDemo: true,
        isFlashHour: false,
        flashSlot: null,
        startsAt: now.toISOString(),
        expiresAt: endOfDay,
        remainingRatio: 0.51,
      },
      {
        externalId: `demo_flash_imminent_${dayTag}`,
        platform: 'shopee',
        code: `FLASH35NOW`,
        title: `[Demo] Mã Giờ Vàng Shopee giảm 35% tối đa 250K — Hết trong 30 phút`,
        description: `Khung ${nearSlot.slot} ICT — Lưu và dùng ngay vì lượt sử dụng hết rất nhanh.`,
        discountPercent: 35,
        maxDiscountVnd: 250_000,
        minOrderVnd: 300_000,
        category: 'Giờ Vàng Săn Mã',
        affiliateUrl: 'https://shopee.vn/flash_sale',
        sourceName: 'Demo Simulator',
        isDemo: true,
        isFlashHour: true,
        flashSlot: nearSlot.slot,
        startsAt: imminentStart.toISOString(),
        expiresAt: imminentEnd.toISOString(),
        remainingRatio: 0.18,
      },
      {
        externalId: `demo_laz_flash_${dayTag}`,
        platform: 'lazada',
        code: `LAZFLASH30`,
        title: `[Demo] Lazada Giờ Vàng ${laterSlot.slot} giảm 30% tối đa 180K`,
        description: `Tung đúng khung ${laterSlot.slot} ICT, áp dụng đơn từ 299K.`,
        discountPercent: 30,
        maxDiscountVnd: 180_000,
        minOrderVnd: 299_000,
        category: 'Giờ Vàng Săn Mã',
        affiliateUrl: 'https://www.lazada.vn/flash-sale',
        sourceName: 'Demo Simulator',
        isDemo: true,
        isFlashHour: true,
        flashSlot: laterSlot.slot,
        startsAt: nearStartIso,
        expiresAt: laterSlot.endsAt.toISOString(),
        remainingRatio: 0.25,
      },
      {
        externalId: `demo_tiki_22_${dayTag}`,
        platform: 'tiki',
        code: `TIKI22BOOK${dayTag}`,
        title: `[Demo] Tiki Trading & Sách giảm 22% tối đa 120K khung ${nearSlot.slot}`,
        description: 'Giao nhanh 2h, áp dụng đơn từ 200K.',
        discountPercent: 22,
        maxDiscountVnd: 120_000,
        minOrderVnd: 200_000,
        category: 'TikiNow',
        affiliateUrl: 'https://tiki.vn/khuyen-mai',
        sourceName: 'Demo Simulator',
        isDemo: true,
        isFlashHour: true,
        flashSlot: nearSlot.slot,
        startsAt: nearStartIso,
        expiresAt: nearEndIso,
        remainingRatio: 0.37,
      },
      {
        externalId: `demo_tiktok_live_30_${dayTag}`,
        platform: 'tiktok',
        code: `TTLIVE30${dayTag}`,
        title: `[Demo] TikTok Shop Mega Live giảm 30% tối đa 250K khung ${nearSlot.slot}`,
        description: 'Áp dụng đơn từ 300K trong phiên Live giờ vàng, số lượng cực hạn.',
        discountPercent: 30,
        maxDiscountVnd: 250_000,
        minOrderVnd: 300_000,
        category: 'TikTok Mega Live',
        affiliateUrl: 'https://www.tiktok.com/shop',
        sourceName: 'Demo Simulator',
        isDemo: true,
        isFlashHour: true,
        flashSlot: nearSlot.slot,
        startsAt: imminentStart.toISOString(),
        expiresAt: imminentEnd.toISOString(),
        remainingRatio: 0.16,
      },
      {
        externalId: `demo_tiktok_xtra_35_${dayTag}`,
        platform: 'tiktok',
        code: `TTXTRA35${dayTag}`,
        title: '[Demo] Voucher Xtra TikTok Shop giảm 35% tối đa 100K (Ngày thường)',
        description: 'Áp dụng sản phẩm gắn nhãn Voucher Xtra cho đơn từ 150K.',
        discountPercent: 35,
        maxDiscountVnd: 100_000,
        minOrderVnd: 150_000,
        category: 'Voucher Xtra TikTok',
        affiliateUrl: 'https://www.tiktok.com/shop',
        sourceName: 'Demo Simulator',
        isDemo: true,
        isFlashHour: false,
        flashSlot: null,
        startsAt: now.toISOString(),
        expiresAt: endOfDay,
        remainingRatio: 0.22,
      },
      {
        externalId: `demo_tiktok_mall_20_${dayTag}`,
        platform: 'tiktok',
        code: `TTMALL20${dayTag}`,
        title: `[Demo] TikTok Shop Mall giảm 20% tối đa 120K khung ${laterSlot.slot}`,
        description: `Áp dụng gian hàng chính hãng TikTok Shop Mall đơn từ 199K.`,
        discountPercent: 20,
        maxDiscountVnd: 120_000,
        minOrderVnd: 199_000,
        category: 'TikTok Shop Mall',
        affiliateUrl: 'https://www.tiktok.com/shop',
        sourceName: 'Demo Simulator',
        isDemo: true,
        isFlashHour: true,
        flashSlot: laterSlot.slot,
        startsAt: nearStartIso,
        expiresAt: laterSlot.endsAt.toISOString(),
        remainingRatio: 0.32,
      },
    ];
  },
};
