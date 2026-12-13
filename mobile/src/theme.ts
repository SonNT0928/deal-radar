import { Platform } from './types';

export const COLORS = {
  bg: '#F4F5F8',
  surface: '#FFFFFF',
  surfaceMuted: '#F9FAFB',
  border: '#E5E7EB',
  textPrimary: '#111827',
  textSecondary: '#4B5563',
  textMuted: '#6B7280',
  primary: '#EE4D2D',
  primarySoft: '#FFF1EE',
  gold: '#D97706',
  goldSoft: '#FEF3C7',
  success: '#059669',
  successSoft: '#ECFDF5',
  danger: '#DC2626',
  dangerSoft: '#FEF2F2',
  indigo: '#4F46E5',
  indigoSoft: '#EEF2FF',
};

export const PLATFORM_STYLES: Record<Platform, { name: string; color: string; bg: string }> = {
  shopee: { name: 'Shopee', color: '#EE4D2D', bg: '#FFF1EE' },
  lazada: { name: 'Lazada', color: '#0F146D', bg: '#EEF2FF' },
  tiki: { name: 'Tiki', color: '#1A94FF', bg: '#EFF6FF' },
  tiktok: { name: 'TikTok Shop', color: '#111827', bg: '#F3F4F6' },
  other: { name: 'Sàn khác', color: '#4B5563', bg: '#F3F4F6' },
};

export function formatVndShort(amount: number | null): string {
  if (!amount || amount <= 0) return 'Không giới hạn';
  if (amount >= 1_000_000) {
    const tr = amount / 1_000_000;
    return `${Number.isInteger(tr) ? tr : tr.toFixed(1)}tr`;
  }
  return `${Math.round(amount / 1000)}K`;
}

export function formatCountdown(seconds: number): string {
  if (seconds <= 0) return '00:00:00';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}
