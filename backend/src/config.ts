import dotenv from 'dotenv';
import path from 'node:path';
import { EmailMode } from './types.js';

dotenv.config();

export interface AppConfig {
  port: number;
  dbPath: string;
  timezone: string;
  enableDemoSource: boolean;
  accessTradeApiKey: string;
  shopeeAppId: string;
  shopeeAppSecret: string;
  lazadaAppKey: string;
  lazadaAppSecret: string;
  tiktokAppKey: string;
  tiktokAppSecret: string;
  tiktokAccessToken: string;
  tiktokApiBase: string;
  webhookSecret: string;
  resendApiKey: string;
  resendFrom: string;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpPass: string;
  smtpFrom: string;
  defaultAlertEmail: string;
  previewDir: string;
  cronSecret: string;
  disableInternalCron: boolean;
  defaultMinDiscountPercent: number;
  defaultMegaDiscountPercent: number;
  defaultNormalDaySurgeCount: number;
  defaultAutoSaveEnabled: boolean;
  defaultAutoSaveMinScore: number;
  defaultAccountLabel: string;
  nodeRole: 'primary' | 'backup';
  backupCloudUrl: string;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const dbPath = overrides.dbPath ?? process.env.DB_PATH ?? './data/dealradar.sqlite';
  const previewDir =
    overrides.previewDir ??
    path.resolve(path.dirname(dbPath === ':memory:' ? './data/dealradar.sqlite' : dbPath), 'email_previews');

  return {
    port: overrides.port ?? Number(process.env.PORT || 4000),
    dbPath,
    timezone: overrides.timezone ?? process.env.TIMEZONE ?? 'Asia/Ho_Chi_Minh',
    enableDemoSource:
      overrides.enableDemoSource ?? (process.env.ENABLE_DEMO_SOURCE ?? 'true').toLowerCase() !== 'false',
    accessTradeApiKey: overrides.accessTradeApiKey ?? process.env.ACCESSTRADE_API_KEY ?? '',
    shopeeAppId: overrides.shopeeAppId ?? process.env.SHOPEE_APP_ID ?? '',
    shopeeAppSecret: overrides.shopeeAppSecret ?? process.env.SHOPEE_APP_SECRET ?? '',
    lazadaAppKey: overrides.lazadaAppKey ?? process.env.LAZADA_APP_KEY ?? '',
    lazadaAppSecret: overrides.lazadaAppSecret ?? process.env.LAZADA_APP_SECRET ?? '',
    tiktokAppKey: overrides.tiktokAppKey ?? process.env.TIKTOK_APP_KEY ?? '',
    tiktokAppSecret: overrides.tiktokAppSecret ?? process.env.TIKTOK_APP_SECRET ?? '',
    tiktokAccessToken: overrides.tiktokAccessToken ?? process.env.TIKTOK_ACCESS_TOKEN ?? '',
    tiktokApiBase:
      overrides.tiktokApiBase ?? process.env.TIKTOK_SHOP_API_BASE ?? 'https://open-api.tiktokglobalshop.com',
    webhookSecret: overrides.webhookSecret ?? process.env.WEBHOOK_SECRET ?? '',
    resendApiKey: overrides.resendApiKey ?? process.env.RESEND_API_KEY ?? '',
    resendFrom: overrides.resendFrom ?? process.env.RESEND_FROM ?? 'DealRadar <onboarding@resend.dev>',
    smtpHost: overrides.smtpHost ?? process.env.SMTP_HOST ?? 'smtp.gmail.com',
    smtpPort: overrides.smtpPort ?? Number(process.env.SMTP_PORT || 465),
    smtpUser: overrides.smtpUser ?? process.env.SMTP_USER ?? '',
    smtpPass: overrides.smtpPass ?? process.env.SMTP_PASS ?? '',
    smtpFrom:
      overrides.smtpFrom ??
      process.env.SMTP_FROM ??
      (process.env.SMTP_USER ? `DealRadar <${process.env.SMTP_USER}>` : 'DealRadar <noreply@dealradar.local>'),
    defaultAlertEmail: overrides.defaultAlertEmail ?? process.env.DEFAULT_ALERT_EMAIL ?? '',
    previewDir,
    cronSecret: overrides.cronSecret ?? process.env.CRON_SECRET ?? '',
    disableInternalCron:
      overrides.disableInternalCron ?? (process.env.DISABLE_INTERNAL_CRON ?? 'false').toLowerCase() === 'true',
    defaultMinDiscountPercent:
      overrides.defaultMinDiscountPercent ?? Number(process.env.MIN_DISCOUNT_PERCENT || 20),
    defaultMegaDiscountPercent:
      overrides.defaultMegaDiscountPercent ?? Number(process.env.MEGA_DISCOUNT_PERCENT || 30),
    defaultNormalDaySurgeCount:
      overrides.defaultNormalDaySurgeCount ?? Number(process.env.NORMAL_DAY_SURGE_COUNT || 3),
    defaultAutoSaveEnabled:
      overrides.defaultAutoSaveEnabled ?? (process.env.AUTO_SAVE_ENABLED ?? 'true').toLowerCase() !== 'false',
    defaultAutoSaveMinScore:
      overrides.defaultAutoSaveMinScore ?? Number(process.env.AUTO_SAVE_MIN_SCORE || 70),
    defaultAccountLabel: overrides.defaultAccountLabel ?? process.env.ACCOUNT_LABEL ?? 'Tài khoản của tôi',
    nodeRole:
      overrides.nodeRole ??
      ((process.env.NODE_ROLE ?? 'primary').toLowerCase() === 'backup' ? 'backup' : 'primary'),
    backupCloudUrl: (overrides.backupCloudUrl ?? process.env.BACKUP_CLOUD_URL ?? '').replace(/\/+$/, ''),
  };
}

export function resolveEmailMode(config: AppConfig): EmailMode {
  if (config.resendApiKey.trim().length > 0) return 'resend';
  if (config.smtpUser.trim().length > 0 && config.smtpPass.trim().length > 0) return 'gmail_smtp';
  return 'preview';
}
