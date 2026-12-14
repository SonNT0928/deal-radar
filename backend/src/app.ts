import cors from 'cors';
import express, { Express, Request, Response } from 'express';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { getAdapterStatuses } from './adapters/index.js';
import { AppConfig, resolveEmailMode } from './config.js';
import {
  addCustomFeed,
  countVouchers,
  deleteCustomFeed,
  exportStateSnapshot,
  getAlertRules,
  getVaultStats,
  importStateSnapshot,
  insertAlertLog,
  listAlertLogs,
  listCustomFeeds,
  listSavedVouchers,
  listVouchers,
  quickSaveAllHot,
  quickSaveVoucherIds,
  removeSavedVoucher,
  reportVoucherFeedback,
  saveVoucherToVault,
  updateAlertRules,
  updateSavedVoucherStatus,
  upsertPushToken,
  upsertVouchers,
} from './db.js';
import { renderAlertEmail } from './services/emailTemplate.js';
import { sendEmailAlert } from './services/notifier.js';
import {
  addWatchedProduct,
  deleteWatchedProduct,
  evaluateAndNotifyPriceDrops,
  extractProductMetaFromUrl,
  fetchProductPriceAuto,
  findBestVoucherForProduct,
  findWatchedProductByUrl,
  isPublicHttpUrl,
  listWatchedProducts,
  PriceRequiredError,
  recordWatchedPrice,
  runPriceWatchScan,
  updateWatchedProduct,
} from './services/priceWatcherService.js';
import { runAutoSaveForCurrentRules, runDetectionAndNotify, runScanCycle } from './services/scanService.js';
import { ClaimStatus, FlashSlotSchedule, IncomingVoucher, Platform, PriceSource, SaveMode } from './types.js';
import { DEFAULT_FLASH_SLOTS, getIctParts, getSlotBounds, isSpecialSaleDay } from './utils/vnTime.js';

const platformEnum = z.enum(['shopee', 'lazada', 'tiki', 'tiktok', 'other']);

const updateSettingsSchema = z.object({
  emailRecipients: z.array(z.string().email('Email không hợp lệ')).max(20).optional(),
  minDiscountPercent: z.number().int().min(5).max(90).optional(),
  megaDiscountPercent: z.number().int().min(10).max(95).optional(),
  normalDaySurgeCount: z.number().int().min(1).max(20).optional(),
  surgeWindowMinutes: z.number().int().min(5).max(720).optional(),
  platforms: z.array(platformEnum).min(1).optional(),
  flashSlots: z.array(z.string().regex(/^\d{2}:\d{2}$/)).optional(),
  notifyFlashBeforeMinutes: z.number().int().min(1).max(60).optional(),
  cooldownMinutes: z.number().int().min(5).max(1440).optional(),
  emailEnabled: z.boolean().optional(),
  pushEnabled: z.boolean().optional(),
  autoSaveEnabled: z.boolean().optional(),
  autoSaveMinScore: z.number().int().min(40).max(95).optional(),
  peakModeEnabled: z.boolean().optional(),
  accountLabel: z.string().min(1).max(60).optional(),
});

const toggleModeSchema = z.object({
  autoSaveEnabled: z.boolean().optional(),
  peakModeEnabled: z.boolean().optional(),
  autoSaveMinScore: z.number().int().min(40).max(95).optional(),
  accountLabel: z.string().min(1).max(60).optional(),
});

const createFeedSchema = z.object({
  name: z.string().min(1).max(80),
  url: z
    .string()
    .url()
    .refine((val) => val.startsWith('http://') || val.startsWith('https://'), 'Chỉ hỗ trợ URL http/https'),
  kind: z.enum(['rss', 'json']).default('rss'),
  platformHint: platformEnum.default('other'),
});

const webhookItemSchema = z.object({
  externalId: z.string().optional(),
  platform: platformEnum.default('other'),
  code: z.string().min(1).max(40).default('AUTO_APPLY'),
  title: z.string().min(2).max(200),
  description: z.string().max(1000).default(''),
  discountPercent: z.number().min(1).max(95),
  maxDiscountVnd: z.number().nonnegative().nullable().optional(),
  minOrderVnd: z.number().nonnegative().nullable().optional(),
  category: z.string().max(60).default('Webhook'),
  affiliateUrl: z.string().url().default('https://shopee.vn'),
  sourceName: z.string().max(60).default('Webhook'),
  isFlashHour: z.boolean().default(false),
  flashSlot: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
  startsAt: z.string().optional(),
  expiresAt: z.string().optional(),
});

export interface AppRuntimeState {
  lastScanAt: string | null;
}

function verifyCronSecret(req: Request, config: AppConfig): boolean {
  const expected = config.cronSecret.trim();
  if (!expected) return true;
  const headerSecret = String(req.headers['x-cron-secret'] ?? '').trim();
  const bearer = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '').trim();
  const querySecret = typeof req.query.secret === 'string' ? req.query.secret.trim() : '';
  return headerSecret === expected || bearer === expected || querySecret === expected;
}

export function createApp(
  db: DatabaseSync,
  config: AppConfig,
  runtimeState: AppRuntimeState = { lastScanAt: null }
): Express {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/ping', (_req: Request, res: Response) => {
    res.json({ ok: true, nodeRole: config.nodeRole, serverTime: new Date().toISOString() });
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    const now = new Date();
    const ict = getIctParts(now);
    const special = isSpecialSaleDay(now);
    const rules = getAlertRules(db);
    const slots = (rules.flashSlots.length > 0 ? rules.flashSlots : DEFAULT_FLASH_SLOTS).map((slot) => {
      const bounds = getSlotBounds(slot, now);
      return {
        slot,
        startsAt: bounds.startsAt.toISOString(),
        status: bounds.status,
        secondsUntilStart: Math.max(0, Math.floor((bounds.startsAt.getTime() - now.getTime()) / 1000)),
      };
    });
    const nextFlashSlot = slots.find((s) => s.status === 'active') ?? slots.find((s) => s.status === 'upcoming') ?? null;

    const vaultStats = getVaultStats(db, now);
    const activeSources = getAdapterStatuses(config, db);
    const hasRealSource = activeSources.some((s) => s.configured && !s.isDemo);
    const watchlistInfo = listWatchedProducts(db, {}, now);
    const watchlistDealCount = watchlistInfo.items.filter(
      (i) => i.signal === 'TARGET_REACHED' || i.signal === 'ALL_TIME_LOW' || i.signal === 'REAL_DROP'
    ).length;

    res.json({
      ok: true,
      nodeRole: config.nodeRole,
      serverTime: now.toISOString(),
      ictDate: ict.dateStr,
      isSpecialSaleDay: special.isSpecial,
      specialSaleLabel: special.label,
      emailMode: resolveEmailMode(config),
      activeSources,
      hasRealSource,
      nextFlashSlot,
      lastScanAt: runtimeState.lastScanAt,
      totalVouchers: countVouchers(db),
      autoSaveEnabled: rules.autoSaveEnabled,
      autoSaveMinScore: rules.autoSaveMinScore,
      peakModeEnabled: rules.peakModeEnabled,
      vaultPendingCount: vaultStats.pendingClaim,
      vaultTotalCount: vaultStats.totalSaved,
      watchlistCount: watchlistInfo.summary.total,
      watchlistDealCount,
    });
  });

  app.get('/api/vouchers', (req: Request, res: Response) => {
    const platformParam = typeof req.query.platform === 'string' ? req.query.platform : 'all';
    const minDiscount = req.query.minDiscount ? Number(req.query.minDiscount) : 0;
    const onlyFlash = req.query.onlyFlash === 'true';
    const onlyHot = req.query.onlyHot === 'true';
    const onlyNormalDaySurge = req.query.onlyNormalDaySurge === 'true';
    const hideDemo = req.query.hideDemo === 'true';
    const includeExhausted = req.query.includeExhausted === 'true';
    const search = typeof req.query.search === 'string' ? req.query.search : '';
    const limit = req.query.limit ? Number(req.query.limit) : 100;
    const rules = getAlertRules(db);

    const vouchers = listVouchers(db, {
      platform: platformParam as Platform | 'all',
      minDiscount: Number.isFinite(minDiscount) ? minDiscount : 0,
      onlyFlash,
      onlyHot,
      minHotScore: rules.autoSaveMinScore,
      onlyNormalDaySurge,
      hideDemo,
      includeExhausted,
      search,
      limit: Number.isFinite(limit) ? limit : 100,
    });

    res.json({
      count: vouchers.length,
      vouchers,
    });
  });

  app.post('/api/vouchers/:id/feedback', (req: Request, res: Response) => {
    const voucherId = Number(req.params.id);
    if (!Number.isInteger(voucherId) || voucherId <= 0) {
      res.status(400).json({ error: 'ID mã không hợp lệ' });
      return;
    }
    const parsed = z
      .object({
        status: z.enum(['working', 'exhausted']),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Trạng thái phản hồi không hợp lệ (working | exhausted)' });
      return;
    }
    const updated = reportVoucherFeedback(db, voucherId, parsed.data.status, new Date());
    if (!updated) {
      res.status(404).json({ error: 'Không tìm thấy mã giảm giá' });
      return;
    }
    res.json({ ok: true, voucher: updated });
  });

  app.get('/api/flash-schedule', (_req: Request, res: Response) => {
    const now = new Date();
    const rules = getAlertRules(db);
    const configuredSlots = rules.flashSlots.length > 0 ? rules.flashSlots : DEFAULT_FLASH_SLOTS;
    const activeVouchers = listVouchers(db, { onlyFlash: true, limit: 200 }, now);

    const slots: FlashSlotSchedule[] = configuredSlots.map((slot) => {
      const bounds = getSlotBounds(slot, now);
      return {
        slot,
        startsAt: bounds.startsAt.toISOString(),
        endsAt: bounds.endsAt.toISOString(),
        status: bounds.status,
        secondsUntilStart: Math.max(0, Math.floor((bounds.startsAt.getTime() - now.getTime()) / 1000)),
        secondsUntilEnd: Math.max(0, Math.floor((bounds.endsAt.getTime() - now.getTime()) / 1000)),
        vouchers: activeVouchers.filter((v) => v.flashSlot === slot),
      };
    });

    res.json({
      ictDate: getIctParts(now).dateStr,
      slots,
    });
  });

  app.post('/api/scan', async (_req: Request, res: Response) => {
    try {
      const result = await runScanCycle(db, config, new Date());
      runtimeState.lastScanAt = result.scannedAt;
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Scan failed' });
    }
  });

  app.get('/api/settings', (_req: Request, res: Response) => {
    res.json({
      rules: getAlertRules(db),
      emailMode: resolveEmailMode(config),
    });
  });

  app.put('/api/settings', (req: Request, res: Response) => {
    const parsed = updateSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Dữ liệu cài đặt không hợp lệ', details: parsed.error.flatten() });
      return;
    }
    const updated = updateAlertRules(db, parsed.data);
    res.json({
      rules: updated,
      emailMode: resolveEmailMode(config),
    });
  });

  app.get('/api/alerts', (req: Request, res: Response) => {
    const limit = req.query.limit ? Number(req.query.limit) : 50;
    const alerts = listAlertLogs(db, Number.isFinite(limit) ? limit : 50);
    res.json({ alerts });
  });

  app.post('/api/alerts/test-email', async (req: Request, res: Response) => {
    const rules = getAlertRules(db);
    const bodyEmail = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
    const recipients = bodyEmail ? [bodyEmail] : rules.emailRecipients;

    const sampleVouchers = listVouchers(db, { minDiscount: 20, limit: 3 });
    const subject = '✉️ [DealRadar] Email kiểm thử hệ thống săn mã giảm giá';
    const { html, text } = renderAlertEmail({
      alertType: 'TEST_EMAIL',
      headline: 'Kiểm tra kết nối thông báo Email DealRadar',
      reason:
        'Nếu bạn đọc được email này, hệ thống cảnh báo mã giảm giá lớn ngày thường & khung giờ vàng đã sẵn sàng hoạt động.',
      vouchers: sampleVouchers,
    });

    const sendRes = await sendEmailAlert(config, recipients, subject, html, text);
    const log = insertAlertLog(db, {
      alertType: 'TEST_EMAIL',
      subject,
      recipients,
      voucherIds: sampleVouchers.map((v) => v.id),
      provider: sendRes.provider,
      status: sendRes.status,
      errorMessage: sendRes.errorMessage,
      previewPath: sendRes.previewPath,
    });

    res.json({ log });
  });

  app.get('/api/feeds', (_req: Request, res: Response) => {
    res.json({ feeds: listCustomFeeds(db) });
  });

  app.post('/api/feeds', (req: Request, res: Response) => {
    const parsed = createFeedSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Nguồn RSS/JSON không hợp lệ', details: parsed.error.flatten() });
      return;
    }
    try {
      const feed = addCustomFeed(db, parsed.data);
      res.status(201).json({ feed });
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : 'Feed đã tồn tại' });
    }
  });

  app.delete('/api/feeds/:id', (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'ID nguồn không hợp lệ' });
      return;
    }
    const deleted = deleteCustomFeed(db, id);
    if (!deleted) {
      res.status(404).json({ error: 'Không tìm thấy nguồn này' });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/webhooks/vouchers', async (req: Request, res: Response) => {
    if (config.webhookSecret.trim().length > 0) {
      const provided = String(req.headers['x-webhook-secret'] ?? '');
      if (provided !== config.webhookSecret.trim()) {
        res.status(401).json({ error: 'Invalid webhook secret' });
        return;
      }
    }

    const rawList = Array.isArray(req.body?.vouchers)
      ? req.body.vouchers
      : Array.isArray(req.body)
        ? req.body
        : [req.body];

    const parsedList = z.array(webhookItemSchema).min(1).max(100).safeParse(rawList);
    if (!parsedList.success) {
      res.status(400).json({ error: 'Webhook payload không hợp lệ', details: parsedList.error.flatten() });
      return;
    }

    const now = new Date();
    const incoming: IncomingVoucher[] = parsedList.data.map((item, idx) => ({
      externalId: item.externalId ?? `wh_${now.getTime()}_${idx}`,
      platform: item.platform,
      code: item.code,
      title: item.title,
      description: item.description,
      discountPercent: item.discountPercent,
      maxDiscountVnd: item.maxDiscountVnd ?? null,
      minOrderVnd: item.minOrderVnd ?? null,
      category: item.category,
      affiliateUrl: item.affiliateUrl,
      sourceName: item.sourceName,
      isDemo: false,
      isFlashHour: item.isFlashHour,
      flashSlot: item.flashSlot ?? null,
      startsAt: item.startsAt ?? now.toISOString(),
      expiresAt: item.expiresAt ?? new Date(now.getTime() + 6 * 3600 * 1000).toISOString(),
      remainingRatio: null,
    }));

    const upsertRes = upsertVouchers(db, incoming, now);
    const saveRes = runAutoSaveForCurrentRules(db, now);
    const alertsTriggered = await runDetectionAndNotify(db, config, now);

    res.status(201).json({
      ...upsertRes,
      autoSavedCount: saveRes.autoSavedCount,
      alertsTriggered,
    });
  });

  // --- Vault & Peak Mode Routes ---
  app.get('/api/vault', (req: Request, res: Response) => {
    const statusParam = typeof req.query.status === 'string' ? req.query.status : 'all';
    const hideDemo = req.query.hideDemo === 'true';
    const validStatus: ClaimStatus | 'all' =
      statusParam === 'saved' || statusParam === 'claimed_on_platform' || statusParam === 'used'
        ? statusParam
        : 'all';
    const data = listSavedVouchers(db, validStatus, new Date(), hideDemo);
    const rules = getAlertRules(db);
    res.json({
      ...data,
      autoSaveEnabled: rules.autoSaveEnabled,
      autoSaveMinScore: rules.autoSaveMinScore,
      peakModeEnabled: rules.peakModeEnabled,
      accountLabel: rules.accountLabel,
    });
  });

  app.post('/api/vault/save', (req: Request, res: Response) => {
    const parsed = z
      .object({
        voucherId: z.number().int().positive(),
        saveMode: z.enum(['auto', 'manual', 'peak_quick']).default('manual'),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'voucherId không hợp lệ' });
      return;
    }
    const rules = getAlertRules(db);
    const result = saveVoucherToVault(
      db,
      parsed.data.voucherId,
      parsed.data.saveMode as SaveMode,
      rules.accountLabel
    );
    if (!result.ok) {
      res.status(404).json({ error: 'Không tìm thấy mã giảm giá này' });
      return;
    }
    res.status(201).json({ ...result, stats: getVaultStats(db) });
  });

  app.post('/api/vault/quick-save-all', (req: Request, res: Response) => {
    const rules = getAlertRules(db);
    const parsedIds = Array.isArray(req.body?.voucherIds)
      ? req.body.voucherIds.filter((id: unknown): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0)
      : [];

    if (parsedIds.length > 0) {
      const result = quickSaveVoucherIds(db, parsedIds, rules.accountLabel, new Date(), 'peak_quick');
      res.json({
        ...result,
        stats: getVaultStats(db),
      });
      return;
    }

    const bodyScore = typeof req.body?.minScore === 'number' ? req.body.minScore : rules.autoSaveMinScore;
    const minScore = Math.max(0, Math.min(95, Math.round(bodyScore)));
    const result = quickSaveAllHot(db, minScore, rules.platforms, rules.accountLabel, new Date(), 'peak_quick');
    res.json({
      ...result,
      stats: getVaultStats(db),
    });
  });

  app.patch('/api/vault/:voucherId/status', (req: Request, res: Response) => {
    const voucherId = Number(req.params.voucherId);
    if (!Number.isInteger(voucherId) || voucherId <= 0) {
      res.status(400).json({ error: 'voucherId không hợp lệ' });
      return;
    }
    const parsed = z
      .object({
        claimStatus: z.enum(['saved', 'claimed_on_platform', 'used']),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'claimStatus không hợp lệ' });
      return;
    }
    const ok = updateSavedVoucherStatus(db, voucherId, parsed.data.claimStatus);
    if (!ok) {
      res.status(404).json({ error: 'Mã này chưa có trong Ví' });
      return;
    }
    res.json({ ok: true, stats: getVaultStats(db) });
  });

  app.delete('/api/vault/:voucherId', (req: Request, res: Response) => {
    const voucherId = Number(req.params.voucherId);
    if (!Number.isInteger(voucherId) || voucherId <= 0) {
      res.status(400).json({ error: 'voucherId không hợp lệ' });
      return;
    }
    const deleted = removeSavedVoucher(db, voucherId);
    if (!deleted) {
      res.status(404).json({ error: 'Không tìm thấy mã trong Ví' });
      return;
    }
    res.json({ ok: true, stats: getVaultStats(db) });
  });

  app.post('/api/vault/toggle-mode', (req: Request, res: Response) => {
    const parsed = toggleModeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Dữ liệu chế độ không hợp lệ', details: parsed.error.flatten() });
      return;
    }
    const rules = updateAlertRules(db, parsed.data);
    let newlyAutoSaved = 0;
    if (parsed.data.autoSaveEnabled === true) {
      newlyAutoSaved = runAutoSaveForCurrentRules(db, new Date()).autoSavedCount;
    }
    res.json({
      rules,
      newlyAutoSaved,
      stats: getVaultStats(db),
    });
  });

  app.post('/api/devices/push-token', (req: Request, res: Response) => {
    const parsed = z
      .object({
        token: z.string().min(10).max(200),
        platform: z.string().max(20).default('unknown'),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Token không hợp lệ' });
      return;
    }
    upsertPushToken(db, parsed.data.token, parsed.data.platform);
    res.json({ ok: true });
  });

  // --- Price Watcher (Watchlist) Routes ---
  const createWatchlistSchema = z.object({
    productUrl: z
      .string()
      .trim()
      .url('URL sản phẩm không hợp lệ')
      .refine((v) => isPublicHttpUrl(v), 'Chỉ hỗ trợ URL công khai http/https'),
    name: z.string().trim().max(200).optional(),
    currentPriceVnd: z.number().int().positive().optional(),
    targetPriceVnd: z.number().int().positive().nullable().optional(),
    categoryTag: z.string().trim().max(40).default('Quan tâm'),
    autoTrackMode: z.enum(['tiki_api', 'accesstrade_api', 'web_meta', 'manual']).optional(),
  });

  const inspectWatchlistSchema = z.object({
    productUrl: z
      .string()
      .trim()
      .url('URL sản phẩm không hợp lệ')
      .refine((v) => isPublicHttpUrl(v), 'Chỉ hỗ trợ URL công khai http/https'),
  });

  const matchWatchlistSchema = z.object({
    productUrl: z
      .string()
      .trim()
      .url('URL sản phẩm không hợp lệ')
      .refine((v) => isPublicHttpUrl(v), 'Chỉ hỗ trợ URL công khai http/https'),
    priceVnd: z.number().int().min(1000).optional(),
    autoSync: z.boolean().default(false),
  });

  const recordPriceSchema = z.object({
    priceVnd: z.number().int().min(1000, 'Giá phải từ 1.000đ trở lên'),
    listPriceVnd: z.number().int().min(1000).nullable().optional(),
    source: z.enum(['tiki_api', 'accesstrade_api', 'web_meta', 'custom_json', 'manual']).default('manual'),
  });

  const updateWatchlistSchema = z.object({
    name: z.string().trim().min(1).max(200).optional(),
    targetPriceVnd: z.number().int().positive().nullable().optional(),
    categoryTag: z.string().trim().min(1).max(40).optional(),
  });

  app.post('/api/watchlist/inspect', async (req: Request, res: Response) => {
    const parsed = inspectWatchlistSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'URL sản phẩm không hợp lệ', details: parsed.error.flatten() });
      return;
    }
    try {
      const inspected = await fetchProductPriceAuto(parsed.data.productUrl, config);
      res.json({
        ...inspected,
        autoFetched: Boolean(inspected.priceVnd),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Không kiểm tra được đường dẫn' });
    }
  });

  app.post('/api/watchlist/match', async (req: Request, res: Response) => {
    const parsed = matchWatchlistSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Dữ liệu kiểm tra không hợp lệ', details: parsed.error.flatten() });
      return;
    }

    const now = new Date();
    const urlMeta = extractProductMetaFromUrl(parsed.data.productUrl);
    let item = findWatchedProductByUrl(db, parsed.data.productUrl, now);
    let alertTriggered = false;

    if (item && parsed.data.autoSync && parsed.data.priceVnd) {
      const recorded = recordWatchedPrice(db, item.id, parsed.data.priceVnd, null, 'web_meta', now);
      if (recorded) {
        item = recorded;
      }
      const alertLog = await evaluateAndNotifyPriceDrops(db, config, [item.id], now);
      alertTriggered = Boolean(alertLog);
      item = findWatchedProductByUrl(db, parsed.data.productUrl, now) ?? item;
    }

    const refPrice = item?.currentPriceVnd ?? parsed.data.priceVnd ?? 0;
    const bestVoucher =
      item?.bestVoucher ?? (refPrice > 0 ? findBestVoucherForProduct(db, urlMeta.platform, refPrice, now) : null);

    res.json({
      matched: Boolean(item),
      item,
      platform: urlMeta.platform,
      suggestedName: urlMeta.suggestedName,
      bestVoucher,
      alertTriggered,
    });
  });

  app.get('/api/watchlist', (req: Request, res: Response) => {
    const platformParam = typeof req.query.platform === 'string' ? req.query.platform : 'all';
    const tag = typeof req.query.tag === 'string' ? req.query.tag : undefined;
    const data = listWatchedProducts(
      db,
      {
        platform: platformParam as Platform | 'all',
        tag,
      },
      new Date()
    );
    res.json({
      count: data.items.length,
      ...data,
    });
  });

  app.post('/api/watchlist', async (req: Request, res: Response) => {
    const parsed = createWatchlistSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Dữ liệu sản phẩm không hợp lệ', details: parsed.error.flatten() });
      return;
    }
    try {
      const result = await addWatchedProduct(db, parsed.data, config, new Date());
      res.status(201).json(result);
    } catch (err) {
      if (err instanceof PriceRequiredError) {
        res.status(400).json({
          error:
            'Sàn hoặc trang này ẩn giá với máy chủ Cloud để chống bot. Đã gợi ý tên từ link — bạn chỉ cần nhập Giá hiện tại (VNĐ) để bắt đầu theo dõi.',
          suggestedName: err.suggestedName,
          platform: err.platform,
        });
        return;
      }
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'DUPLICATE_URL') {
        res.status(409).json({ error: 'Sản phẩm này đã có trong danh sách theo dõi.' });
        return;
      }
      if (msg === 'PRICE_REQUIRED') {
        res.status(400).json({
          error: 'Vui lòng nhập thêm Giá hiện tại (VNĐ) để bắt đầu theo dõi.',
        });
        return;
      }
      if (msg === 'INVALID_URL') {
        res.status(400).json({ error: 'URL sản phẩm không hợp lệ.' });
        return;
      }
      res.status(500).json({ error: msg || 'Không thể thêm sản phẩm theo dõi.' });
    }
  });

  app.post('/api/watchlist/check-now', async (_req: Request, res: Response) => {
    try {
      const scanRes = await runPriceWatchScan(db, config, new Date(), true);
      res.json({
        ok: true,
        checkedCount: scanRes.checkedCount,
        updatedCount: scanRes.updatedCount,
        alertTriggered: Boolean(scanRes.alertLog),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Kiểm tra giá thất bại' });
    }
  });

  app.post('/api/watchlist/:id/price', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'ID sản phẩm không hợp lệ' });
      return;
    }
    const parsed = recordPriceSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Giá ghi nhận không hợp lệ', details: parsed.error.flatten() });
      return;
    }
    const now = new Date();
    const updated = recordWatchedPrice(
      db,
      id,
      parsed.data.priceVnd,
      parsed.data.listPriceVnd ?? null,
      parsed.data.source as PriceSource,
      now
    );
    if (!updated) {
      res.status(404).json({ error: 'Không tìm thấy sản phẩm trong danh sách theo dõi' });
      return;
    }
    const alertLog = await evaluateAndNotifyPriceDrops(db, config, [id], now);
    const refreshed = listWatchedProducts(db, {}, now).items.find((i) => i.id === id) ?? updated;
    res.json({
      item: refreshed,
      alertTriggered: Boolean(alertLog),
    });
  });

  app.patch('/api/watchlist/:id', (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'ID sản phẩm không hợp lệ' });
      return;
    }
    const parsed = updateWatchlistSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Dữ liệu cập nhật không hợp lệ', details: parsed.error.flatten() });
      return;
    }
    const updated = updateWatchedProduct(db, id, parsed.data, new Date());
    if (!updated) {
      res.status(404).json({ error: 'Không tìm thấy sản phẩm trong danh sách theo dõi' });
      return;
    }
    res.json({ item: updated });
  });

  app.delete('/api/watchlist/:id', (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'ID sản phẩm không hợp lệ' });
      return;
    }
    const deleted = deleteWatchedProduct(db, id);
    if (!deleted) {
      res.status(404).json({ error: 'Không tìm thấy sản phẩm trong danh sách theo dõi' });
      return;
    }
    res.json({ ok: true });
  });

  // --- Cloud 24/7 External Cron & State Backup ---
  const handleCronScan = async (req: Request, res: Response) => {
    if (!verifyCronSecret(req, config)) {
      res.status(401).json({ error: 'Invalid cron secret' });
      return;
    }
    try {
      const result = await runScanCycle(db, config, new Date());
      runtimeState.lastScanAt = result.scannedAt;
      res.json({
        ok: true,
        scannedAt: result.scannedAt,
        fetched: result.fetched,
        inserted: result.inserted,
        updated: result.updated,
        autoSavedCount: result.autoSavedCount,
        alertsTriggered: result.alertsTriggered.length,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Cron scan failed' });
    }
  };

  app.get('/api/cron/scan', handleCronScan);
  app.post('/api/cron/scan', handleCronScan);

  app.get('/api/backup/export', (req: Request, res: Response) => {
    if (!verifyCronSecret(req, config)) {
      res.status(401).json({ error: 'Invalid cron secret' });
      return;
    }
    res.json(exportStateSnapshot(db));
  });

  app.post('/api/backup/import', (req: Request, res: Response) => {
    if (!verifyCronSecret(req, config)) {
      res.status(401).json({ error: 'Invalid cron secret' });
      return;
    }
    const result = importStateSnapshot(db, req.body ?? {});
    res.json({ ok: true, ...result });
  });

  app.post('/api/backup/sync-to', async (req: Request, res: Response) => {
    if (!verifyCronSecret(req, config)) {
      res.status(401).json({ error: 'Invalid cron secret' });
      return;
    }
    const rawTarget =
      typeof req.body?.targetUrl === 'string' && req.body.targetUrl.trim()
        ? req.body.targetUrl.trim()
        : config.backupCloudUrl;
    const targetUrl = rawTarget.replace(/\/+$/, '');

    if (!targetUrl.startsWith('http://') && !targetUrl.startsWith('https://')) {
      res.status(400).json({ error: 'targetUrl không hợp lệ (phải là http:// hoặc https://)' });
      return;
    }

    const secret =
      typeof req.body?.secret === 'string' && req.body.secret.trim()
        ? req.body.secret.trim()
        : config.cronSecret;

    try {
      const snapshot = exportStateSnapshot(db);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (secret) headers['x-cron-secret'] = secret;

      const syncRes = await fetch(`${targetUrl}/api/backup/import`, {
        method: 'POST',
        headers,
        body: JSON.stringify(snapshot),
        signal: AbortSignal.timeout(10_000),
      });

      if (!syncRes.ok) {
        const errBody = await syncRes.text().catch(() => '');
        res.status(502).json({ error: `Backup server returned HTTP ${syncRes.status}: ${errBody.slice(0, 150)}` });
        return;
      }

      const importResult = (await syncRes.json()) as { importedFeeds?: number };
      res.json({
        ok: true,
        targetUrl,
        syncedFeeds: snapshot.customFeeds.length,
        importedFeeds: importResult.importedFeeds ?? 0,
        syncedAt: new Date().toISOString(),
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Không kết nối được Backup server',
      });
    }
  });

  return app;
}
