import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform as RNPlatform } from 'react-native';
import {
  AlertLog,
  AlertRule,
  AutoTrackMode,
  ClaimStatus,
  CustomFeed,
  FlashSlotSchedule,
  HealthResponse,
  Platform,
  SaveMode,
  VaultResponse,
  VaultStats,
  Voucher,
  WatchedProduct,
  WatchlistInspectResponse,
  WatchlistResponse,
} from '../types';

const STORAGE_BASE_URL_KEY = '@dealradar_api_base_url';
const STORAGE_BACKUP_URL_KEY = '@dealradar_backup_api_base_url';
const FAILOVER_WINDOW_MS = 5 * 60 * 1000;

export const DEFAULT_PRIMARY_CLOUD_URL =
  (process.env.EXPO_PUBLIC_PRIMARY_API_URL ?? '').trim() ||
  'https://dealradar-backend-e3jsrtii4q-as.a.run.app';

export const DEFAULT_BACKUP_CLOUD_URL =
  (process.env.EXPO_PUBLIC_BACKUP_API_URL ?? '').trim() ||
  'https://dealradar-backend-08t3.onrender.com';

let activeRole: 'primary' | 'backup' = 'primary';
let failoverUntilMs = 0;
let lastFailoverReason: string | null = null;

export function getDefaultBaseUrl(): string {
  return DEFAULT_PRIMARY_CLOUD_URL.replace(/\/+$/, '');
}

export async function getApiBaseUrl(): Promise<string> {
  const saved = await AsyncStorage.getItem(STORAGE_BASE_URL_KEY);
  return saved && saved.trim().length > 0 ? saved.trim().replace(/\/+$/, '') : getDefaultBaseUrl();
}

export async function setApiBaseUrl(url: string): Promise<string> {
  const cleaned = url.trim().replace(/\/+$/, '');
  await AsyncStorage.setItem(STORAGE_BASE_URL_KEY, cleaned);
  failoverUntilMs = 0;
  activeRole = 'primary';
  lastFailoverReason = null;
  return cleaned;
}

export async function getBackupBaseUrl(): Promise<string> {
  const saved = await AsyncStorage.getItem(STORAGE_BACKUP_URL_KEY);
  if (saved === null) {
    return DEFAULT_BACKUP_CLOUD_URL.replace(/\/+$/, '');
  }
  return saved.trim().replace(/\/+$/, '');
}

export async function setBackupBaseUrl(url: string): Promise<string> {
  const cleaned = url.trim().replace(/\/+$/, '');
  await AsyncStorage.setItem(STORAGE_BACKUP_URL_KEY, cleaned);
  return cleaned;
}

export function getActiveCloudStatus(): {
  activeRole: 'primary' | 'backup';
  lastFailoverReason: string | null;
} {
  if (Date.now() > failoverUntilMs) {
    return { activeRole: 'primary', lastFailoverReason: null };
  }
  return { activeRole, lastFailoverReason };
}

class HttpStatusError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function fetchFromHost<T>(baseUrl: string, path: string, init?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new HttpStatusError(res.status, `Lỗi máy chủ (${res.status}): ${errText.slice(0, 140)}`);
    }

    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

function isFailoverEligible(err: unknown): boolean {
  if (err instanceof HttpStatusError) {
    return err.status === 429 || err.status >= 500;
  }
  // Network / DNS / Abort timeout errors are eligible for failover
  return true;
}

export async function checkServerHealth(
  url: string
): Promise<{ ok: boolean; nodeRole?: string; latencyMs: number; error?: string }> {
  const clean = url.trim().replace(/\/+$/, '');
  if (!clean) return { ok: false, latencyMs: 0, error: 'Chưa nhập URL' };
  const started = Date.now();
  try {
    const res = await fetchFromHost<{ ok: boolean; nodeRole?: string }>(clean, '/api/ping');
    return { ok: Boolean(res.ok), nodeRole: res.nodeRole, latencyMs: Date.now() - started };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      error: err instanceof Error ? err.message : 'Không kết nối được',
    };
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const [primaryUrl, backupUrl] = await Promise.all([getApiBaseUrl(), getBackupBaseUrl()]);
  const inFailoverWindow = Boolean(backupUrl) && Date.now() < failoverUntilMs;

  if (inFailoverWindow) {
    try {
      const res = await fetchFromHost<T>(backupUrl, path, init);
      activeRole = 'backup';
      return res;
    } catch {
      // Backup failed; try Primary again
    }
  }

  try {
    const res = await fetchFromHost<T>(primaryUrl, path, init);
    activeRole = 'primary';
    failoverUntilMs = 0;
    lastFailoverReason = null;
    return res;
  } catch (primaryErr) {
    if (backupUrl && isFailoverEligible(primaryErr)) {
      try {
        const res = await fetchFromHost<T>(backupUrl, path, init);
        activeRole = 'backup';
        failoverUntilMs = Date.now() + FAILOVER_WINDOW_MS;
        lastFailoverReason =
          primaryErr instanceof Error ? primaryErr.message : 'Cloud #1 tạm gián đoạn';
        return res;
      } catch {
        // Fall through to report primary error
      }
    }

    if (primaryErr instanceof Error && primaryErr.name === 'AbortError') {
      throw new Error(
        `Quá thời gian kết nối tới ${primaryUrl}. Kiểm tra Backend hoặc IP/Cloud URL trong Cài Đặt.`
      );
    }
    throw primaryErr instanceof Error ? primaryErr : new Error(`Không thể kết nối tới ${primaryUrl}`);
  }
}

export const api = {
  getHealth: () => requestJson<HealthResponse>('/api/health'),

  getVouchers: (params: {
    platform?: Platform | 'all';
    minDiscount?: number;
    onlyFlash?: boolean;
    onlyHot?: boolean;
    hideDemo?: boolean;
    search?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params.platform && params.platform !== 'all') qs.set('platform', params.platform);
    if (params.minDiscount && params.minDiscount > 0) qs.set('minDiscount', String(params.minDiscount));
    if (params.onlyFlash) qs.set('onlyFlash', 'true');
    if (params.onlyHot) qs.set('onlyHot', 'true');
    if (params.hideDemo) qs.set('hideDemo', 'true');
    if (params.search && params.search.trim()) qs.set('search', params.search.trim());
    const qStr = qs.toString();
    return requestJson<{ count: number; vouchers: Voucher[] }>(`/api/vouchers${qStr ? `?${qStr}` : ''}`);
  },

  getFlashSchedule: () =>
    requestJson<{ ictDate: string; slots: FlashSlotSchedule[] }>('/api/flash-schedule'),

  triggerScan: () =>
    requestJson<{
      scannedAt: string;
      fetched: number;
      inserted: number;
      updated: number;
      autoSavedCount: number;
      alertsTriggered: AlertLog[];
    }>('/api/scan', { method: 'POST' }),

  getSettings: () =>
    requestJson<{ rules: AlertRule; emailMode: string }>('/api/settings'),

  updateSettings: (patch: Partial<AlertRule>) =>
    requestJson<{ rules: AlertRule; emailMode: string }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  getAlerts: () => requestJson<{ alerts: AlertLog[] }>('/api/alerts'),

  sendTestEmail: (email?: string) =>
    requestJson<{ log: AlertLog }>('/api/alerts/test-email', {
      method: 'POST',
      body: JSON.stringify(email ? { email } : {}),
    }),

  getFeeds: () => requestJson<{ feeds: CustomFeed[] }>('/api/feeds'),

  addFeed: (input: { name: string; url: string; kind: 'rss' | 'json'; platformHint: Platform }) =>
    requestJson<{ feed: CustomFeed }>('/api/feeds', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  deleteFeed: (id: number) =>
    requestJson<{ ok: boolean }>(`/api/feeds/${id}`, { method: 'DELETE' }),

  registerPushToken: (token: string, platform: string) =>
    requestJson<{ ok: boolean }>('/api/devices/push-token', {
      method: 'POST',
      body: JSON.stringify({ token, platform }),
    }),

  getVault: (status: ClaimStatus | 'all' = 'all', hideDemo = false) =>
    requestJson<VaultResponse>(`/api/vault?status=${status}${hideDemo ? '&hideDemo=true' : ''}`),

  reportVoucherFeedback: (voucherId: number, status: 'working' | 'exhausted') =>
    requestJson<{ ok: boolean; voucher: Voucher }>(`/api/vouchers/${voucherId}/feedback`, {
      method: 'POST',
      body: JSON.stringify({ status }),
    }),

  saveToVault: (voucherId: number, saveMode: SaveMode = 'manual') =>
    requestJson<{ ok: boolean; saved: boolean; stats: VaultStats }>('/api/vault/save', {
      method: 'POST',
      body: JSON.stringify({ voucherId, saveMode }),
    }),

  quickSaveAllHot: (options?: number | { minScore?: number; voucherIds?: number[] }) => {
    const body =
      typeof options === 'number'
        ? { minScore: options }
        : options
          ? options
          : {};
    return requestJson<{ autoSavedCount: number; stats: VaultStats }>('/api/vault/quick-save-all', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updateVaultStatus: (voucherId: number, claimStatus: ClaimStatus) =>
    requestJson<{ ok: boolean; stats: VaultStats }>(`/api/vault/${voucherId}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ claimStatus }),
    }),

  removeFromVault: (voucherId: number) =>
    requestJson<{ ok: boolean; stats: VaultStats }>(`/api/vault/${voucherId}`, {
      method: 'DELETE',
    }),

  toggleVaultMode: (patch: {
    autoSaveEnabled?: boolean;
    peakModeEnabled?: boolean;
    autoSaveMinScore?: number;
    accountLabel?: string;
  }) =>
    requestJson<{ rules: AlertRule; newlyAutoSaved: number; stats: VaultStats }>('/api/vault/toggle-mode', {
      method: 'POST',
      body: JSON.stringify(patch),
    }),

  getWatchlist: (params?: { platform?: Platform | 'all'; tag?: string }) => {
    const qs = new URLSearchParams();
    if (params?.platform && params.platform !== 'all') qs.set('platform', params.platform);
    if (params?.tag && params.tag.trim()) qs.set('tag', params.tag.trim());
    const qStr = qs.toString();
    return requestJson<WatchlistResponse>(`/api/watchlist${qStr ? `?${qStr}` : ''}`);
  },

  inspectWatchlistUrl: (productUrl: string) =>
    requestJson<WatchlistInspectResponse>('/api/watchlist/inspect', {
      method: 'POST',
      body: JSON.stringify({ productUrl }),
    }),

  addWatchedProduct: (input: {
    productUrl: string;
    name?: string;
    currentPriceVnd?: number;
    targetPriceVnd?: number | null;
    categoryTag?: string;
    autoTrackMode?: AutoTrackMode;
  }) =>
    requestJson<{ item: WatchedProduct; autoFetched: boolean }>('/api/watchlist', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  recordWatchedPrice: (id: number, priceVnd: number, listPriceVnd?: number | null) =>
    requestJson<{ item: WatchedProduct; alertTriggered: boolean }>(`/api/watchlist/${id}/price`, {
      method: 'POST',
      body: JSON.stringify({ priceVnd, listPriceVnd }),
    }),

  updateWatchedProduct: (
    id: number,
    patch: { name?: string; targetPriceVnd?: number | null; categoryTag?: string }
  ) =>
    requestJson<{ item: WatchedProduct }>(`/api/watchlist/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteWatchedProduct: (id: number) =>
    requestJson<{ ok: boolean }>(`/api/watchlist/${id}`, {
      method: 'DELETE',
    }),

  checkWatchlistNow: () =>
    requestJson<{ ok: boolean; checkedCount: number; updatedCount: number; alertTriggered: boolean }>(
      '/api/watchlist/check-now',
      { method: 'POST' }
    ),
};
