import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  AlertLog,
  AlertRule,
  AlertType,
  AutoTrackMode,
  AvailabilityStatus,
  ClaimStatus,
  CustomFeed,
  EmailMode,
  HotTier,
  IncomingVoucher,
  Platform,
  PriceSource,
  PushTokenRecord,
  SavedVoucherItem,
  SaveMode,
  VaultStats,
  Voucher,
} from './types.js';
import { scoreVoucher } from './services/dealScorer.js';
import { computeVoucherFingerprint, DEFAULT_FLASH_SLOTS, isSpecialSaleDay } from './utils/vnTime.js';

export interface DbContext {
  db: DatabaseSync;
  close(): void;
}

function ensureColumnExists(db: DatabaseSync, table: string, column: string, definition: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export interface InitialRuleSeed {
  defaultAlertEmail?: string;
  minDiscountPercent?: number;
  megaDiscountPercent?: number;
  normalDaySurgeCount?: number;
  autoSaveEnabled?: boolean;
  autoSaveMinScore?: number;
  accountLabel?: string;
}

export function initDatabase(dbPath: string, seedOrEmail: string | InitialRuleSeed = ''): DbContext {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(path.resolve(dbPath));
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS vouchers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      external_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      code TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      discount_percent INTEGER NOT NULL,
      max_discount_vnd INTEGER,
      min_order_vnd INTEGER,
      category TEXT NOT NULL DEFAULT 'Toàn sàn',
      affiliate_url TEXT NOT NULL,
      source_name TEXT NOT NULL,
      is_demo INTEGER NOT NULL DEFAULT 0,
      is_flash_hour INTEGER NOT NULL DEFAULT 0,
      flash_slot TEXT,
      is_special_sale_day INTEGER NOT NULL DEFAULT 0,
      starts_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      remaining_ratio REAL,
      fingerprint TEXT NOT NULL UNIQUE,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      notified_email INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_vouchers_platform ON vouchers(platform);
    CREATE INDEX IF NOT EXISTS idx_vouchers_discount ON vouchers(discount_percent);
    CREATE INDEX IF NOT EXISTS idx_vouchers_flash ON vouchers(is_flash_hour, flash_slot);
    CREATE INDEX IF NOT EXISTS idx_vouchers_seen ON vouchers(first_seen_at);

    CREATE TABLE IF NOT EXISTS alert_rules (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      email_recipients TEXT NOT NULL DEFAULT '[]',
      min_discount_percent INTEGER NOT NULL DEFAULT 20,
      mega_discount_percent INTEGER NOT NULL DEFAULT 30,
      normal_day_surge_count INTEGER NOT NULL DEFAULT 3,
      surge_window_minutes INTEGER NOT NULL DEFAULT 60,
      platforms TEXT NOT NULL DEFAULT '["shopee","lazada","tiki","tiktok"]',
      flash_slots TEXT NOT NULL DEFAULT '${JSON.stringify(DEFAULT_FLASH_SLOTS)}',
      notify_flash_before_minutes INTEGER NOT NULL DEFAULT 10,
      cooldown_minutes INTEGER NOT NULL DEFAULT 180,
      email_enabled INTEGER NOT NULL DEFAULT 1,
      push_enabled INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS alert_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      alert_type TEXT NOT NULL,
      subject TEXT NOT NULL,
      recipients TEXT NOT NULL,
      voucher_ids TEXT NOT NULL,
      voucher_count INTEGER NOT NULL DEFAULT 0,
      provider TEXT NOT NULL,
      status TEXT NOT NULL,
      error_message TEXT,
      preview_path TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS custom_feeds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      url TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL DEFAULT 'rss',
      platform_hint TEXT NOT NULL DEFAULT 'other',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS push_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token TEXT NOT NULL UNIQUE,
      device_platform TEXT NOT NULL DEFAULT 'unknown',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS saved_vouchers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      voucher_id INTEGER NOT NULL UNIQUE REFERENCES vouchers(id) ON DELETE CASCADE,
      account_label TEXT NOT NULL DEFAULT 'Tài khoản của tôi',
      save_mode TEXT NOT NULL DEFAULT 'auto',
      claim_status TEXT NOT NULL DEFAULT 'saved',
      hot_score INTEGER NOT NULL DEFAULT 0,
      saved_at TEXT NOT NULL,
      claimed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_saved_vouchers_status ON saved_vouchers(claim_status);

    CREATE TABLE IF NOT EXISTS watched_products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      product_url TEXT NOT NULL UNIQUE,
      platform TEXT NOT NULL DEFAULT 'other',
      category_tag TEXT NOT NULL DEFAULT 'Quan tâm',
      image_url TEXT,
      external_product_id TEXT,
      current_price_vnd INTEGER NOT NULL,
      target_price_vnd INTEGER,
      auto_track_mode TEXT NOT NULL DEFAULT 'manual',
      last_checked_at TEXT,
      last_alerted_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_watched_platform ON watched_products(platform);

    CREATE TABLE IF NOT EXISTS price_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES watched_products(id) ON DELETE CASCADE,
      price_vnd INTEGER NOT NULL,
      list_price_vnd INTEGER,
      recorded_date TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'manual'
    );
    CREATE INDEX IF NOT EXISTS idx_price_history_prod_date ON price_history(product_id, recorded_date DESC, id DESC);
  `);

  ensureColumnExists(db, 'vouchers', 'hot_score', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumnExists(db, 'vouchers', 'hot_tier', "TEXT NOT NULL DEFAULT 'NORMAL'");
  ensureColumnExists(db, 'vouchers', 'hot_reasons', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumnExists(db, 'vouchers', 'availability_status', "TEXT NOT NULL DEFAULT 'active'");
  ensureColumnExists(db, 'vouchers', 'missed_scans', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumnExists(db, 'vouchers', 'verified_working_count', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumnExists(db, 'vouchers', 'reported_exhausted_count', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumnExists(db, 'vouchers', 'last_verified_at', 'TEXT');

  ensureColumnExists(db, 'alert_rules', 'auto_save_enabled', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumnExists(db, 'alert_rules', 'auto_save_min_score', 'INTEGER NOT NULL DEFAULT 70');
  ensureColumnExists(db, 'alert_rules', 'peak_mode_enabled', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumnExists(db, 'alert_rules', 'account_label', "TEXT NOT NULL DEFAULT 'Tài khoản của tôi'");

  const seed: InitialRuleSeed =
    typeof seedOrEmail === 'string' ? { defaultAlertEmail: seedOrEmail } : seedOrEmail;

  const existingRule = db.prepare('SELECT id FROM alert_rules WHERE id = 1').get();
  if (!existingRule) {
    const initialEmails = (seed.defaultAlertEmail ?? '')
      .split(',')
      .map((e) => e.trim())
      .filter((e) => e.includes('@'));

    db.prepare(
      `INSERT INTO alert_rules (
        id, email_recipients, min_discount_percent, mega_discount_percent,
        normal_day_surge_count, surge_window_minutes, platforms, flash_slots,
        notify_flash_before_minutes, cooldown_minutes, email_enabled, push_enabled,
        auto_save_enabled, auto_save_min_score, peak_mode_enabled, account_label
      ) VALUES (1, ?, ?, ?, ?, 60, ?, ?, 10, 180, 1, 1, ?, ?, 0, ?)`
    ).run(
      JSON.stringify(initialEmails),
      seed.minDiscountPercent ?? 20,
      seed.megaDiscountPercent ?? 30,
      seed.normalDaySurgeCount ?? 3,
      JSON.stringify(['shopee', 'lazada', 'tiki', 'tiktok']),
      JSON.stringify(DEFAULT_FLASH_SLOTS),
      seed.autoSaveEnabled === false ? 0 : 1,
      seed.autoSaveMinScore ?? 70,
      seed.accountLabel ?? 'Tài khoản của tôi'
    );
  }

  return {
    db,
    close: () => db.close(),
  };
}

function mapVoucherRow(row: Record<string, unknown>, now: Date = new Date()): Voucher {
  let hotReasons: string[] = [];
  try {
    hotReasons = JSON.parse(String(row.hot_reasons || '[]'));
  } catch {
    hotReasons = [];
  }

  let availabilityStatus = String(row.availability_status || 'active') as AvailabilityStatus;
  const isFlashHour = Boolean(row.is_flash_hour);
  const startsAtStr = String(row.starts_at);
  const remainingRatio = row.remaining_ratio === null ? null : Number(row.remaining_ratio);

  if (availabilityStatus === 'active') {
    const startsMs = new Date(startsAtStr).getTime();
    const elapsedAfterStartMs = now.getTime() - startsMs;
    if (
      (isFlashHour && Number.isFinite(startsMs) && elapsedAfterStartMs > 15 * 60 * 1000) ||
      (remainingRatio !== null && remainingRatio <= 0.12)
    ) {
      availabilityStatus = 'likely_exhausted';
    }
  }

  return {
    id: Number(row.id),
    externalId: String(row.external_id),
    platform: String(row.platform) as Platform,
    code: String(row.code),
    title: String(row.title),
    description: String(row.description ?? ''),
    discountPercent: Number(row.discount_percent),
    maxDiscountVnd: row.max_discount_vnd === null ? null : Number(row.max_discount_vnd),
    minOrderVnd: row.min_order_vnd === null ? null : Number(row.min_order_vnd),
    category: String(row.category ?? 'Toàn sàn'),
    affiliateUrl: String(row.affiliate_url),
    sourceName: String(row.source_name),
    isDemo: Boolean(row.is_demo),
    isFlashHour,
    flashSlot: row.flash_slot === null ? null : String(row.flash_slot),
    isSpecialSaleDay: Boolean(row.is_special_sale_day),
    startsAt: startsAtStr,
    expiresAt: String(row.expires_at),
    remainingRatio,
    fingerprint: String(row.fingerprint),
    firstSeenAt: String(row.first_seen_at),
    lastSeenAt: String(row.last_seen_at),
    notifiedEmail: Boolean(row.notified_email),
    hotScore: Number(row.hot_score ?? 0),
    hotTier: String(row.hot_tier || 'NORMAL') as HotTier,
    hotReasons,
    savedStatus: row.saved_status ? (String(row.saved_status) as ClaimStatus) : null,
    availabilityStatus,
    missedScans: Number(row.missed_scans ?? 0),
    verifiedWorkingCount: Number(row.verified_working_count ?? 0),
    reportedExhaustedCount: Number(row.reported_exhausted_count ?? 0),
    lastVerifiedAt: row.last_verified_at ? String(row.last_verified_at) : null,
  };
}

export function upsertVouchers(
  db: DatabaseSync,
  items: IncomingVoucher[],
  now: Date = new Date()
): {
  inserted: number;
  updated: number;
  totalProcessed: number;
  seenFingerprintsBySource: Record<string, string[]>;
} {
  const nowIso = now.toISOString();
  const specialInfo = isSpecialSaleDay(now);

  const selectStmt = db.prepare(
    'SELECT id, is_special_sale_day, availability_status, reported_exhausted_count FROM vouchers WHERE fingerprint = ?'
  );
  const insertStmt = db.prepare(`
    INSERT INTO vouchers (
      external_id, platform, code, title, description, discount_percent,
      max_discount_vnd, min_order_vnd, category, affiliate_url, source_name,
      is_demo, is_flash_hour, flash_slot, is_special_sale_day,
      starts_at, expires_at, remaining_ratio, fingerprint,
      first_seen_at, last_seen_at, notified_email,
      hot_score, hot_tier, hot_reasons, availability_status, missed_scans
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 'active', 0)
  `);
  const updateStmt = db.prepare(`
    UPDATE vouchers SET
      title = ?,
      description = ?,
      max_discount_vnd = ?,
      min_order_vnd = ?,
      affiliate_url = ?,
      expires_at = ?,
      remaining_ratio = ?,
      last_seen_at = ?,
      hot_score = ?,
      hot_tier = ?,
      hot_reasons = ?,
      missed_scans = 0,
      availability_status = ?
    WHERE id = ?
  `);

  let inserted = 0;
  let updated = 0;
  const seenFingerprintsBySource: Record<string, string[]> = {};

  for (const item of items) {
    const fingerprint = computeVoucherFingerprint({
      platform: item.platform,
      code: item.code,
      discountPercent: item.discountPercent,
      flashSlot: item.flashSlot,
      startsAt: item.startsAt,
    });

    if (!seenFingerprintsBySource[item.sourceName]) {
      seenFingerprintsBySource[item.sourceName] = [];
    }
    seenFingerprintsBySource[item.sourceName].push(fingerprint);

    const existing = selectStmt.get(fingerprint) as
      | { id: number; is_special_sale_day: number; availability_status: string; reported_exhausted_count: number }
      | undefined;
    const isSpecialFlag = existing ? Boolean(existing.is_special_sale_day) : specialInfo.isSpecial;
    const scored = scoreVoucher({
      discountPercent: Math.round(item.discountPercent),
      maxDiscountVnd: item.maxDiscountVnd,
      minOrderVnd: item.minOrderVnd,
      isFlashHour: item.isFlashHour,
      remainingRatio: item.remainingRatio,
      isSpecialSaleDay: isSpecialFlag,
    });

    if (existing) {
      const wasUserReportedExhausted = Number(existing.reported_exhausted_count ?? 0) > 0;
      const nextAvailability =
        existing.availability_status === 'likely_exhausted' ||
        (existing.availability_status === 'exhausted' && !wasUserReportedExhausted)
          ? 'active'
          : existing.availability_status || 'active';
      updateStmt.run(
        item.title,
        item.description,
        item.maxDiscountVnd,
        item.minOrderVnd,
        item.affiliateUrl,
        item.expiresAt,
        item.remainingRatio,
        nowIso,
        scored.score,
        scored.tier,
        JSON.stringify(scored.reasons),
        nextAvailability,
        existing.id
      );
      updated += 1;
    } else {
      insertStmt.run(
        item.externalId,
        item.platform,
        item.code.trim().toUpperCase(),
        item.title,
        item.description,
        Math.round(item.discountPercent),
        item.maxDiscountVnd,
        item.minOrderVnd,
        item.category,
        item.affiliateUrl,
        item.sourceName,
        item.isDemo ? 1 : 0,
        item.isFlashHour ? 1 : 0,
        item.flashSlot,
        specialInfo.isSpecial ? 1 : 0,
        item.startsAt,
        item.expiresAt,
        item.remainingRatio,
        fingerprint,
        nowIso,
        nowIso,
        scored.score,
        scored.tier,
        JSON.stringify(scored.reasons)
      );
      inserted += 1;
    }
  }

  return { inserted, updated, totalProcessed: items.length, seenFingerprintsBySource };
}

export function reconcileMissingSourceVouchers(
  db: DatabaseSync,
  seenFingerprintsBySource: Record<string, string[]>,
  now: Date = new Date()
): { markedLikelyExhausted: number; markedExhausted: number } {
  let markedLikelyExhausted = 0;
  let markedExhausted = 0;
  const nowIso = now.toISOString();

  for (const [sourceName, fps] of Object.entries(seenFingerprintsBySource)) {
    if (fps.length === 0) continue;
    const placeholders = fps.map(() => '?').join(', ');
    const missingRows = db
      .prepare(
        `SELECT id, missed_scans, availability_status
         FROM vouchers
         WHERE source_name = ?
           AND expires_at > ?
           AND availability_status != 'exhausted'
           AND fingerprint NOT IN (${placeholders})`
      )
      .all(sourceName, nowIso, ...fps) as Array<{
      id: number;
      missed_scans: number;
      availability_status: string;
    }>;

    for (const row of missingRows) {
      const nextMiss = Number(row.missed_scans ?? 0) + 1;
      const nextStatus: AvailabilityStatus = nextMiss >= 2 ? 'exhausted' : 'likely_exhausted';
      db.prepare('UPDATE vouchers SET missed_scans = ?, availability_status = ? WHERE id = ?').run(
        nextMiss,
        nextStatus,
        row.id
      );
      if (nextStatus === 'exhausted') markedExhausted += 1;
      else markedLikelyExhausted += 1;
    }
  }

  return { markedLikelyExhausted, markedExhausted };
}

export function reportVoucherFeedback(
  db: DatabaseSync,
  voucherId: number,
  status: 'working' | 'exhausted',
  now: Date = new Date()
): Voucher | null {
  const existing = db.prepare('SELECT id FROM vouchers WHERE id = ?').get(voucherId) as
    | { id: number }
    | undefined;
  if (!existing) return null;

  const nowIso = now.toISOString();
  if (status === 'working') {
    db.prepare(
      `UPDATE vouchers
       SET verified_working_count = verified_working_count + 1,
           availability_status = 'verified_working',
           missed_scans = 0,
           last_verified_at = ?
       WHERE id = ?`
    ).run(nowIso, voucherId);
  } else {
    db.prepare(
      `UPDATE vouchers
       SET reported_exhausted_count = reported_exhausted_count + 1,
           availability_status = 'exhausted',
           last_verified_at = ?
       WHERE id = ?`
    ).run(nowIso, voucherId);
  }

  const row = db
    .prepare(
      `SELECT v.*, sv.claim_status AS saved_status
       FROM vouchers v
       LEFT JOIN saved_vouchers sv ON sv.voucher_id = v.id
       WHERE v.id = ?`
    )
    .get(voucherId) as Record<string, unknown>;
  return mapVoucherRow(row, now);
}

export interface VoucherQuery {
  platform?: Platform | 'all';
  minDiscount?: number;
  onlyFlash?: boolean;
  onlyHot?: boolean;
  minHotScore?: number;
  onlyNormalDaySurge?: boolean;
  hideDemo?: boolean;
  includeExhausted?: boolean;
  search?: string;
  limit?: number;
  includeExpired?: boolean;
}

export function listVouchers(db: DatabaseSync, query: VoucherQuery = {}, now: Date = new Date()): Voucher[] {
  const conditions: string[] = [];
  const params: Array<string | number> = [];

  if (!query.includeExpired) {
    conditions.push('v.expires_at > ?');
    params.push(now.toISOString());
  }
  if (!query.includeExhausted) {
    conditions.push("v.availability_status != 'exhausted'");
  }
  if (query.hideDemo) {
    conditions.push('v.is_demo = 0');
  }
  if (query.platform && query.platform !== 'all') {
    conditions.push('v.platform = ?');
    params.push(query.platform);
  }
  if (typeof query.minDiscount === 'number' && query.minDiscount > 0) {
    conditions.push('v.discount_percent >= ?');
    params.push(query.minDiscount);
  }
  if (query.onlyFlash) {
    conditions.push('v.is_flash_hour = 1');
  }
  if (query.onlyHot) {
    const threshold = query.minHotScore ?? 70;
    conditions.push('v.hot_score >= ?');
    params.push(threshold);
  }
  if (query.onlyNormalDaySurge) {
    conditions.push('v.is_special_sale_day = 0');
  }
  if (query.search && query.search.trim().length > 0) {
    conditions.push(
      '(LOWER(v.title) LIKE ? OR LOWER(v.code) LIKE ? OR LOWER(v.description) LIKE ? OR LOWER(v.category) LIKE ?)'
    );
    const q = `%${query.search.trim().toLowerCase()}%`;
    params.push(q, q, q, q);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const limit = Math.min(Math.max(query.limit ?? 100, 1), 300);
  params.push(limit);

  const rows = db
    .prepare(
      `SELECT v.*, sv.claim_status AS saved_status
       FROM vouchers v
       LEFT JOIN saved_vouchers sv ON sv.voucher_id = v.id
       ${where}
       ORDER BY v.hot_score DESC, v.discount_percent DESC, v.is_flash_hour DESC, v.first_seen_at DESC
       LIMIT ?`
    )
    .all(...params) as Array<Record<string, unknown>>;

  return rows.map((r) => mapVoucherRow(r, now));
}

export function getUnnotifiedActiveVouchers(db: DatabaseSync, now: Date = new Date()): Voucher[] {
  const rows = db
    .prepare(
      `SELECT * FROM vouchers
       WHERE notified_email = 0
         AND expires_at > ?
         AND availability_status != 'exhausted'
       ORDER BY discount_percent DESC, first_seen_at DESC`
    )
    .all(now.toISOString()) as Array<Record<string, unknown>>;

  return rows.map((r) => mapVoucherRow(r, now));
}

export function markVouchersNotified(db: DatabaseSync, voucherIds: number[]): void {
  if (voucherIds.length === 0) return;
  const placeholders = voucherIds.map(() => '?').join(', ');
  db.prepare(`UPDATE vouchers SET notified_email = 1 WHERE id IN (${placeholders})`).run(...voucherIds);
}

export function getAlertRules(db: DatabaseSync): AlertRule {
  const row = db.prepare('SELECT * FROM alert_rules WHERE id = 1').get() as Record<string, unknown>;
  return {
    emailRecipients: JSON.parse(String(row.email_recipients || '[]')),
    minDiscountPercent: Number(row.min_discount_percent),
    megaDiscountPercent: Number(row.mega_discount_percent),
    normalDaySurgeCount: Number(row.normal_day_surge_count),
    surgeWindowMinutes: Number(row.surge_window_minutes),
    platforms: JSON.parse(String(row.platforms || '[]')),
    flashSlots: JSON.parse(String(row.flash_slots || '[]')),
    notifyFlashBeforeMinutes: Number(row.notify_flash_before_minutes),
    cooldownMinutes: Number(row.cooldown_minutes),
    emailEnabled: Boolean(row.email_enabled),
    pushEnabled: Boolean(row.push_enabled),
    autoSaveEnabled: row.auto_save_enabled === undefined ? true : Boolean(row.auto_save_enabled),
    autoSaveMinScore: row.auto_save_min_score === undefined ? 70 : Number(row.auto_save_min_score),
    peakModeEnabled: row.peak_mode_enabled === undefined ? false : Boolean(row.peak_mode_enabled),
    accountLabel: row.account_label ? String(row.account_label) : 'Tài khoản của tôi',
  };
}

export function updateAlertRules(db: DatabaseSync, patch: Partial<AlertRule>): AlertRule {
  const current = getAlertRules(db);
  const next: AlertRule = {
    ...current,
    ...patch,
  };

  db.prepare(
    `UPDATE alert_rules SET
      email_recipients = ?,
      min_discount_percent = ?,
      mega_discount_percent = ?,
      normal_day_surge_count = ?,
      surge_window_minutes = ?,
      platforms = ?,
      flash_slots = ?,
      notify_flash_before_minutes = ?,
      cooldown_minutes = ?,
      email_enabled = ?,
      push_enabled = ?,
      auto_save_enabled = ?,
      auto_save_min_score = ?,
      peak_mode_enabled = ?,
      account_label = ?
     WHERE id = 1`
  ).run(
    JSON.stringify(next.emailRecipients),
    next.minDiscountPercent,
    next.megaDiscountPercent,
    next.normalDaySurgeCount,
    next.surgeWindowMinutes,
    JSON.stringify(next.platforms),
    JSON.stringify(next.flashSlots),
    next.notifyFlashBeforeMinutes,
    next.cooldownMinutes,
    next.emailEnabled ? 1 : 0,
    next.pushEnabled ? 1 : 0,
    next.autoSaveEnabled ? 1 : 0,
    next.autoSaveMinScore,
    next.peakModeEnabled ? 1 : 0,
    next.accountLabel
  );

  return getAlertRules(db);
}

export function getLastSurgeAlertTime(db: DatabaseSync): Date | null {
  const row = db
    .prepare(
      `SELECT created_at FROM alert_logs
       WHERE alert_type IN ('NORMAL_DAY_SURGE', 'SPECIAL_DAY_DIGEST')
         AND status IN ('SENT', 'PREVIEW')
       ORDER BY id DESC LIMIT 1`
    )
    .get() as { created_at: string } | undefined;

  return row ? new Date(row.created_at) : null;
}

export function insertAlertLog(
  db: DatabaseSync,
  input: {
    alertType: AlertType;
    subject: string;
    recipients: string[];
    voucherIds: number[];
    provider: EmailMode;
    status: 'SENT' | 'PREVIEW' | 'FAILED' | 'SKIPPED';
    errorMessage?: string | null;
    previewPath?: string | null;
    createdAt?: string;
  }
): AlertLog {
  const createdAt = input.createdAt ?? new Date().toISOString();
  const res = db
    .prepare(
      `INSERT INTO alert_logs (
        alert_type, subject, recipients, voucher_ids, voucher_count,
        provider, status, error_message, preview_path, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.alertType,
      input.subject,
      JSON.stringify(input.recipients),
      JSON.stringify(input.voucherIds),
      input.voucherIds.length,
      input.provider,
      input.status,
      input.errorMessage ?? null,
      input.previewPath ?? null,
      createdAt
    );

  const id = Number(res.lastInsertRowid);
  return {
    id,
    alertType: input.alertType,
    subject: input.subject,
    recipients: input.recipients,
    voucherIds: input.voucherIds,
    voucherCount: input.voucherIds.length,
    provider: input.provider,
    status: input.status,
    errorMessage: input.errorMessage ?? null,
    previewPath: input.previewPath ?? null,
    createdAt,
  };
}

export function listAlertLogs(db: DatabaseSync, limit = 50): AlertLog[] {
  const rows = db
    .prepare('SELECT * FROM alert_logs ORDER BY id DESC LIMIT ?')
    .all(Math.min(Math.max(limit, 1), 200)) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: Number(r.id),
    alertType: String(r.alert_type) as AlertType,
    subject: String(r.subject),
    recipients: JSON.parse(String(r.recipients || '[]')),
    voucherIds: JSON.parse(String(r.voucher_ids || '[]')),
    voucherCount: Number(r.voucher_count),
    provider: String(r.provider) as EmailMode,
    status: String(r.status) as AlertLog['status'],
    errorMessage: r.error_message === null ? null : String(r.error_message),
    previewPath: r.preview_path === null ? null : String(r.preview_path),
    createdAt: String(r.created_at),
  }));
}

export function listCustomFeeds(db: DatabaseSync): CustomFeed[] {
  const rows = db.prepare('SELECT * FROM custom_feeds ORDER BY id DESC').all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: Number(r.id),
    name: String(r.name),
    url: String(r.url),
    kind: String(r.kind) as 'rss' | 'json',
    platformHint: String(r.platform_hint) as Platform,
    enabled: Boolean(r.enabled),
    createdAt: String(r.created_at),
  }));
}

export function addCustomFeed(
  db: DatabaseSync,
  input: { name: string; url: string; kind: 'rss' | 'json'; platformHint: Platform }
): CustomFeed {
  const createdAt = new Date().toISOString();
  const res = db
    .prepare(
      `INSERT INTO custom_feeds (name, url, kind, platform_hint, enabled, created_at)
       VALUES (?, ?, ?, ?, 1, ?)`
    )
    .run(input.name, input.url, input.kind, input.platformHint, createdAt);

  return {
    id: Number(res.lastInsertRowid),
    name: input.name,
    url: input.url,
    kind: input.kind,
    platformHint: input.platformHint,
    enabled: true,
    createdAt,
  };
}

export function deleteCustomFeed(db: DatabaseSync, id: number): boolean {
  const res = db.prepare('DELETE FROM custom_feeds WHERE id = ?').run(id);
  return Number(res.changes) > 0;
}

export function upsertPushToken(db: DatabaseSync, token: string, devicePlatform: string): void {
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT INTO push_tokens (token, device_platform, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(token) DO UPDATE SET device_platform = excluded.device_platform, updated_at = excluded.updated_at`
  ).run(token, devicePlatform, nowIso);
}

export function listPushTokens(db: DatabaseSync): PushTokenRecord[] {
  const rows = db.prepare('SELECT * FROM push_tokens ORDER BY id DESC').all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: Number(r.id),
    token: String(r.token),
    devicePlatform: String(r.device_platform),
    updatedAt: String(r.updated_at),
  }));
}

export function countVouchers(db: DatabaseSync): number {
  const row = db.prepare('SELECT COUNT(*) as cnt FROM vouchers').get() as { cnt: number };
  return Number(row.cnt);
}

export function autoSaveHotVouchers(
  db: DatabaseSync,
  rules: AlertRule,
  now: Date = new Date()
): { autoSavedCount: number; savedVoucherIds: number[] } {
  if (!rules.autoSaveEnabled) {
    return { autoSavedCount: 0, savedVoucherIds: [] };
  }
  return quickSaveAllHot(db, rules.autoSaveMinScore, rules.platforms, rules.accountLabel, now, 'auto');
}

function insertVaultCandidates(
  db: DatabaseSync,
  candidates: Array<{ id: number; hot_score: number }>,
  accountLabel: string,
  now: Date,
  saveMode: SaveMode
): { autoSavedCount: number; savedVoucherIds: number[] } {
  if (candidates.length === 0) {
    return { autoSavedCount: 0, savedVoucherIds: [] };
  }

  const nowIso = now.toISOString();
  const insertStmt = db.prepare(
    `INSERT OR IGNORE INTO saved_vouchers (
      voucher_id, account_label, save_mode, claim_status, hot_score, saved_at, claimed_at
    ) VALUES (?, ?, ?, 'saved', ?, ?, NULL)`
  );

  const savedIds: number[] = [];
  for (const row of candidates) {
    const res = insertStmt.run(row.id, accountLabel, saveMode, row.hot_score, nowIso);
    if (Number(res.changes) > 0) {
      savedIds.push(row.id);
    }
  }

  return { autoSavedCount: savedIds.length, savedVoucherIds: savedIds };
}

export function quickSaveAllHot(
  db: DatabaseSync,
  minScore: number,
  platforms: Platform[],
  accountLabel: string,
  now: Date = new Date(),
  saveMode: SaveMode = 'peak_quick'
): { autoSavedCount: number; savedVoucherIds: number[] } {
  if (platforms.length === 0) return { autoSavedCount: 0, savedVoucherIds: [] };

  const placeholders = platforms.map(() => '?').join(', ');
  const candidates = db
    .prepare(
      `SELECT v.id, v.hot_score
       FROM vouchers v
       LEFT JOIN saved_vouchers sv ON sv.voucher_id = v.id
       WHERE sv.id IS NULL
         AND v.expires_at > ?
         AND v.availability_status != 'exhausted'
         AND v.hot_score >= ?
         AND v.platform IN (${placeholders})`
    )
    .all(now.toISOString(), minScore, ...platforms) as Array<{ id: number; hot_score: number }>;

  return insertVaultCandidates(db, candidates, accountLabel, now, saveMode);
}

export function quickSaveVoucherIds(
  db: DatabaseSync,
  voucherIds: number[],
  accountLabel: string,
  now: Date = new Date(),
  saveMode: SaveMode = 'peak_quick'
): { autoSavedCount: number; savedVoucherIds: number[] } {
  const uniqueIds = [...new Set(voucherIds.filter((id) => Number.isInteger(id) && id > 0))].slice(0, 200);
  if (uniqueIds.length === 0) return { autoSavedCount: 0, savedVoucherIds: [] };

  const placeholders = uniqueIds.map(() => '?').join(', ');
  const candidates = db
    .prepare(
      `SELECT v.id, v.hot_score
       FROM vouchers v
       LEFT JOIN saved_vouchers sv ON sv.voucher_id = v.id
       WHERE sv.id IS NULL
         AND v.expires_at > ?
         AND v.availability_status != 'exhausted'
         AND v.id IN (${placeholders})`
    )
    .all(now.toISOString(), ...uniqueIds) as Array<{ id: number; hot_score: number }>;

  return insertVaultCandidates(db, candidates, accountLabel, now, saveMode);
}

export function saveVoucherToVault(
  db: DatabaseSync,
  voucherId: number,
  saveMode: SaveMode = 'manual',
  accountLabel = 'Tài khoản của tôi',
  now: Date = new Date()
): { ok: boolean; saved: boolean } {
  const voucher = db
    .prepare('SELECT id, hot_score FROM vouchers WHERE id = ?')
    .get(voucherId) as { id: number; hot_score: number } | undefined;
  if (!voucher) return { ok: false, saved: false };

  const res = db
    .prepare(
      `INSERT OR IGNORE INTO saved_vouchers (
        voucher_id, account_label, save_mode, claim_status, hot_score, saved_at, claimed_at
      ) VALUES (?, ?, ?, 'saved', ?, ?, NULL)`
    )
    .run(voucher.id, accountLabel, saveMode, voucher.hot_score, now.toISOString());

  return { ok: true, saved: Number(res.changes) > 0 };
}

export function updateSavedVoucherStatus(
  db: DatabaseSync,
  voucherId: number,
  claimStatus: ClaimStatus,
  now: Date = new Date()
): boolean {
  const claimedAt = claimStatus === 'claimed_on_platform' || claimStatus === 'used' ? now.toISOString() : null;
  const res = db
    .prepare(
      `UPDATE saved_vouchers
       SET claim_status = ?, claimed_at = COALESCE(?, claimed_at)
       WHERE voucher_id = ?`
    )
    .run(claimStatus, claimedAt, voucherId);
  return Number(res.changes) > 0;
}

export function removeSavedVoucher(db: DatabaseSync, voucherId: number): boolean {
  const res = db.prepare('DELETE FROM saved_vouchers WHERE voucher_id = ?').run(voucherId);
  return Number(res.changes) > 0;
}

export function getVaultStats(db: DatabaseSync, now: Date = new Date(), hideDemo = false): VaultStats {
  const demoFilter = hideDemo ? 'AND v.is_demo = 0' : '';
  const rows = db
    .prepare(
      `SELECT sv.claim_status, v.max_discount_vnd
       FROM saved_vouchers sv
       JOIN vouchers v ON v.id = sv.voucher_id
       WHERE v.expires_at > ? AND v.availability_status != 'exhausted' ${demoFilter}`
    )
    .all(now.toISOString()) as Array<{ claim_status: ClaimStatus; max_discount_vnd: number | null }>;

  let pendingClaim = 0;
  let claimedCount = 0;
  let usedCount = 0;
  let estimatedMaxSavingsVnd = 0;

  for (const r of rows) {
    if (r.claim_status === 'saved') pendingClaim += 1;
    else if (r.claim_status === 'claimed_on_platform') claimedCount += 1;
    else if (r.claim_status === 'used') usedCount += 1;
    if (r.max_discount_vnd && r.max_discount_vnd > 0) {
      estimatedMaxSavingsVnd += r.max_discount_vnd;
    }
  }

  return {
    totalSaved: rows.length,
    pendingClaim,
    claimedCount,
    usedCount,
    estimatedMaxSavingsVnd,
  };
}

export function listSavedVouchers(
  db: DatabaseSync,
  status: ClaimStatus | 'all' = 'all',
  now: Date = new Date(),
  hideDemo = false
): { items: SavedVoucherItem[]; stats: VaultStats } {
  const conditions = ['v.expires_at > ?', "v.availability_status != 'exhausted'"];
  const params: Array<string | number> = [now.toISOString()];

  if (hideDemo) {
    conditions.push('v.is_demo = 0');
  }
  if (status !== 'all') {
    conditions.push('sv.claim_status = ?');
    params.push(status);
  }

  const rows = db
    .prepare(
      `SELECT v.*, sv.save_mode, sv.claim_status, sv.saved_at, sv.claimed_at, sv.account_label,
              sv.claim_status AS saved_status
       FROM saved_vouchers sv
       JOIN vouchers v ON v.id = sv.voucher_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY
         CASE sv.claim_status WHEN 'saved' THEN 0 WHEN 'claimed_on_platform' THEN 1 ELSE 2 END,
         v.hot_score DESC,
         sv.saved_at DESC`
    )
    .all(...params) as Array<Record<string, unknown>>;

  const items: SavedVoucherItem[] = rows.map((row) => ({
    ...mapVoucherRow(row, now),
    saveMode: String(row.save_mode) as SaveMode,
    claimStatus: String(row.claim_status) as ClaimStatus,
    savedAt: String(row.saved_at),
    claimedAt: row.claimed_at === null ? null : String(row.claimed_at),
    accountLabel: String(row.account_label),
  }));

  return {
    items,
    stats: getVaultStats(db, now, hideDemo),
  };
}

export interface WatchedProductSnapshot {
  name: string;
  productUrl: string;
  platform: Platform;
  categoryTag: string;
  imageUrl: string | null;
  externalProductId: string | null;
  currentPriceVnd: number;
  targetPriceVnd: number | null;
  autoTrackMode: AutoTrackMode;
  history: Array<{
    priceVnd: number;
    listPriceVnd: number | null;
    recordedDate: string;
    recordedAt: string;
    source: PriceSource;
  }>;
}

function normalizeAutoTrackMode(raw: unknown): AutoTrackMode {
  const mode = String(raw || '').trim();
  if (mode === 'tiki_api' || mode === 'accesstrade_api' || mode === 'web_meta') {
    return mode;
  }
  return 'manual';
}

export interface StateSnapshot {
  exportedAt: string;
  rules: AlertRule;
  customFeeds: Array<{
    name: string;
    url: string;
    kind: 'rss' | 'json';
    platformHint: Platform;
    enabled: boolean;
  }>;
  watchedProducts?: WatchedProductSnapshot[];
}

export function exportStateSnapshot(db: DatabaseSync): StateSnapshot {
  const feeds = listCustomFeeds(db).map((f) => ({
    name: f.name,
    url: f.url,
    kind: f.kind,
    platformHint: f.platformHint,
    enabled: f.enabled,
  }));

  const watchedRows = db
    .prepare('SELECT * FROM watched_products ORDER BY id ASC')
    .all() as Array<Record<string, unknown>>;

  const historyStmt = db.prepare(
    'SELECT price_vnd, list_price_vnd, recorded_date, recorded_at, source FROM price_history WHERE product_id = ? ORDER BY recorded_date ASC, id ASC'
  );

  const watchedProducts: WatchedProductSnapshot[] = watchedRows.map((r) => {
    const historyRows = historyStmt.all(Number(r.id)) as Array<Record<string, unknown>>;
    return {
      name: String(r.name),
      productUrl: String(r.product_url),
      platform: String(r.platform) as Platform,
      categoryTag: String(r.category_tag ?? 'Quan tâm'),
      imageUrl: r.image_url === null ? null : String(r.image_url),
      externalProductId: r.external_product_id === null ? null : String(r.external_product_id),
      currentPriceVnd: Number(r.current_price_vnd),
      targetPriceVnd: r.target_price_vnd === null ? null : Number(r.target_price_vnd),
      autoTrackMode: normalizeAutoTrackMode(r.auto_track_mode),
      history: historyRows.map((h) => ({
        priceVnd: Number(h.price_vnd),
        listPriceVnd: h.list_price_vnd === null ? null : Number(h.list_price_vnd),
        recordedDate: String(h.recorded_date),
        recordedAt: String(h.recorded_at),
        source: String(h.source || 'manual') as PriceSource,
      })),
    };
  });

  return {
    exportedAt: new Date().toISOString(),
    rules: getAlertRules(db),
    customFeeds: feeds,
    watchedProducts,
  };
}

export function importStateSnapshot(
  db: DatabaseSync,
  snapshot: Partial<StateSnapshot>
): { rules: AlertRule; importedFeeds: number; importedWatchedProducts: number } {
  const updatedRules = snapshot.rules ? updateAlertRules(db, snapshot.rules) : getAlertRules(db);
  let importedFeeds = 0;
  let importedWatchedProducts = 0;

  if (Array.isArray(snapshot.customFeeds)) {
    const stmt = db.prepare(
      `INSERT OR IGNORE INTO custom_feeds (name, url, kind, platform_hint, enabled, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    const nowIso = new Date().toISOString();
    for (const f of snapshot.customFeeds) {
      if (!f.url || (!f.url.startsWith('http://') && !f.url.startsWith('https://'))) continue;
      const res = stmt.run(
        f.name || 'Custom Feed',
        f.url,
        f.kind === 'json' ? 'json' : 'rss',
        f.platformHint || 'other',
        f.enabled === false ? 0 : 1,
        nowIso
      );
      if (Number(res.changes) > 0) importedFeeds += 1;
    }
  }

  if (Array.isArray(snapshot.watchedProducts)) {
    const insertProductStmt = db.prepare(
      `INSERT OR IGNORE INTO watched_products (
        name, product_url, platform, category_tag, image_url, external_product_id,
        current_price_vnd, target_price_vnd, auto_track_mode, last_checked_at, last_alerted_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`
    );
    const findProductStmt = db.prepare('SELECT id FROM watched_products WHERE product_url = ?');
    const existsHistoryStmt = db.prepare(
      'SELECT 1 FROM price_history WHERE product_id = ? AND recorded_date = ? AND price_vnd = ? LIMIT 1'
    );
    const insertHistoryStmt = db.prepare(
      `INSERT INTO price_history (
        product_id, price_vnd, list_price_vnd, recorded_date, recorded_at, source
      ) VALUES (?, ?, ?, ?, ?, ?)`
    );
    const nowIso = new Date().toISOString();

    for (const wp of snapshot.watchedProducts) {
      if (!wp.productUrl || (!wp.productUrl.startsWith('http://') && !wp.productUrl.startsWith('https://'))) {
        continue;
      }
      if (!Number.isFinite(wp.currentPriceVnd) || wp.currentPriceVnd <= 0) {
        continue;
      }
      const res = insertProductStmt.run(
        wp.name || 'Sản phẩm theo dõi',
        wp.productUrl,
        wp.platform || 'other',
        wp.categoryTag || 'Quan tâm',
        wp.imageUrl ?? null,
        wp.externalProductId ?? null,
        Math.round(wp.currentPriceVnd),
        wp.targetPriceVnd && wp.targetPriceVnd > 0 ? Math.round(wp.targetPriceVnd) : null,
        normalizeAutoTrackMode(wp.autoTrackMode),
        nowIso
      );
      if (Number(res.changes) > 0) importedWatchedProducts += 1;

      const row = findProductStmt.get(wp.productUrl) as { id: number } | undefined;
      if (row && Array.isArray(wp.history)) {
        for (const h of wp.history) {
          if (!Number.isFinite(h.priceVnd) || h.priceVnd <= 0 || !h.recordedDate) continue;
          const dup = existsHistoryStmt.get(row.id, h.recordedDate, Math.round(h.priceVnd));
          if (!dup) {
            insertHistoryStmt.run(
              row.id,
              Math.round(h.priceVnd),
              h.listPriceVnd && h.listPriceVnd > 0 ? Math.round(h.listPriceVnd) : null,
              h.recordedDate,
              h.recordedAt || nowIso,
              h.source || 'manual'
            );
          }
        }
      }
    }
  }

  return { rules: updatedRules, importedFeeds, importedWatchedProducts };
}
