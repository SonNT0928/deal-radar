export type Platform = 'shopee' | 'lazada' | 'tiki' | 'tiktok' | 'other';

export type HotTier = 'SUPER_HOT' | 'HOT' | 'GOOD' | 'NORMAL';
export type SaveMode = 'auto' | 'manual' | 'peak_quick';
export type ClaimStatus = 'saved' | 'claimed_on_platform' | 'used';
export type AvailabilityStatus = 'active' | 'verified_working' | 'likely_exhausted' | 'exhausted';

export type AlertType =
  | 'MEGA_VOUCHER'
  | 'NORMAL_DAY_SURGE'
  | 'FLASH_HOUR_DROP'
  | 'SPECIAL_DAY_DIGEST'
  | 'PRICE_DROP'
  | 'TEST_EMAIL';

export type EmailMode = 'resend' | 'gmail_smtp' | 'preview';

export interface Voucher {
  id: number;
  externalId: string;
  platform: Platform;
  code: string;
  title: string;
  description: string;
  discountPercent: number;
  maxDiscountVnd: number | null;
  minOrderVnd: number | null;
  category: string;
  affiliateUrl: string;
  sourceName: string;
  isDemo: boolean;
  isFlashHour: boolean;
  flashSlot: string | null;
  isSpecialSaleDay: boolean;
  startsAt: string;
  expiresAt: string;
  remainingRatio: number | null;
  fingerprint: string;
  firstSeenAt: string;
  lastSeenAt: string;
  notifiedEmail: boolean;
  hotScore: number;
  hotTier: HotTier;
  hotReasons: string[];
  savedStatus?: ClaimStatus | null;
  availabilityStatus?: AvailabilityStatus;
  missedScans?: number;
  verifiedWorkingCount?: number;
  reportedExhaustedCount?: number;
  lastVerifiedAt?: string | null;
}

export interface SavedVoucherItem extends Voucher {
  saveMode: SaveMode;
  claimStatus: ClaimStatus;
  savedAt: string;
  claimedAt: string | null;
  accountLabel: string;
}

export interface VaultStats {
  totalSaved: number;
  pendingClaim: number;
  claimedCount: number;
  usedCount: number;
  estimatedMaxSavingsVnd: number;
}

export interface VaultResponse {
  items: SavedVoucherItem[];
  stats: VaultStats;
  autoSaveEnabled: boolean;
  autoSaveMinScore: number;
  peakModeEnabled: boolean;
  accountLabel: string;
}

export interface AlertRule {
  emailRecipients: string[];
  minDiscountPercent: number;
  megaDiscountPercent: number;
  normalDaySurgeCount: number;
  surgeWindowMinutes: number;
  platforms: Platform[];
  flashSlots: string[];
  notifyFlashBeforeMinutes: number;
  cooldownMinutes: number;
  emailEnabled: boolean;
  pushEnabled: boolean;
  autoSaveEnabled: boolean;
  autoSaveMinScore: number;
  peakModeEnabled: boolean;
  accountLabel: string;
}

export interface AlertLog {
  id: number;
  alertType: AlertType;
  subject: string;
  recipients: string[];
  voucherIds: number[];
  voucherCount: number;
  provider: EmailMode;
  status: 'SENT' | 'PREVIEW' | 'FAILED' | 'SKIPPED';
  errorMessage: string | null;
  previewPath: string | null;
  createdAt: string;
}

export interface FlashSlotSchedule {
  slot: string;
  startsAt: string;
  endsAt: string;
  status: 'passed' | 'active' | 'upcoming';
  secondsUntilStart: number;
  secondsUntilEnd: number;
  vouchers: Voucher[];
}

export interface CustomFeed {
  id: number;
  name: string;
  url: string;
  kind: 'rss' | 'json';
  platformHint: Platform;
  enabled: boolean;
  createdAt: string;
}

export interface AdapterSourceStatus {
  name: string;
  label: string;
  configured: boolean;
  isDemo?: boolean;
}

export interface HealthResponse {
  ok: boolean;
  nodeRole?: 'primary' | 'backup';
  serverTime: string;
  ictDate: string;
  isSpecialSaleDay: boolean;
  specialSaleLabel: string | null;
  emailMode: EmailMode;
  activeSources: AdapterSourceStatus[];
  hasRealSource?: boolean;
  nextFlashSlot: {
    slot: string;
    startsAt: string;
    status: 'passed' | 'active' | 'upcoming';
    secondsUntilStart: number;
  } | null;
  lastScanAt: string | null;
  totalVouchers: number;
  autoSaveEnabled: boolean;
  autoSaveMinScore: number;
  peakModeEnabled: boolean;
  vaultPendingCount: number;
  vaultTotalCount: number;
  watchlistCount?: number;
  watchlistDealCount?: number;
}

export type PriceSignal = 'REAL_DROP' | 'ALL_TIME_LOW' | 'FAKE_SALE_RISK' | 'TARGET_REACHED' | 'STABLE';
export type PriceSource = 'tiki_api' | 'accesstrade_api' | 'web_meta' | 'custom_json' | 'manual';
export type AutoTrackMode = 'tiki_api' | 'accesstrade_api' | 'web_meta' | 'manual';

export interface PriceHistoryPoint {
  id: number;
  productId: number;
  priceVnd: number;
  listPriceVnd: number | null;
  recordedDate: string;
  recordedAt: string;
  source: PriceSource;
  deltaVnd: number | null;
  deltaPercent: number | null;
}

export interface BestVoucherEstimate {
  voucherId: number;
  code: string;
  title: string;
  discountPercent: number;
  estimatedDiscountVnd: number;
  estimatedFinalPriceVnd: number;
  affiliateUrl: string;
}

export interface WatchedProduct {
  id: number;
  name: string;
  productUrl: string;
  platform: Platform;
  categoryTag: string;
  imageUrl: string | null;
  externalProductId: string | null;
  currentPriceVnd: number;
  targetPriceVnd: number | null;
  lowestPriceVnd: number;
  highestPriceVnd: number;
  averagePriceVnd: number;
  lastChangeVnd: number | null;
  lastChangePercent: number | null;
  signal: PriceSignal;
  signalReason: string;
  autoTrackMode: AutoTrackMode;
  lastCheckedAt: string | null;
  lastAlertedAt: string | null;
  createdAt: string;
  history: PriceHistoryPoint[];
  bestVoucher: BestVoucherEstimate | null;
}

export interface WatchlistResponse {
  count: number;
  items: WatchedProduct[];
  tags: string[];
  summary: {
    total: number;
    realDropCount: number;
    fakeSaleCount: number;
    targetReachedCount: number;
  };
}

export interface WatchlistInspectResponse {
  platform: Platform;
  normalizedUrl: string;
  suggestedName: string;
  name: string | null;
  priceVnd: number | null;
  listPriceVnd: number | null;
  imageUrl: string | null;
  autoTrackMode: AutoTrackMode;
  source: PriceSource;
  autoFetched: boolean;
  note: string;
}
