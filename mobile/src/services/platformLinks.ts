import * as Clipboard from 'expo-clipboard';
import * as Linking from 'expo-linking';
import { Voucher } from '../types';
import { api } from './api';

function resolveDirectOfferUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const isWrapper =
      host === 'isclix.com' ||
      host.endsWith('.isclix.com') ||
      host === 'accesstrade.com.vn' ||
      host.endsWith('.accesstrade.com.vn') ||
      host === 'accesstrade.vn' ||
      host.endsWith('.accesstrade.vn');
    if (isWrapper) {
      const inner = parsed.searchParams.get('url') ?? parsed.searchParams.get('redirect');
      if (inner) {
        const innerUrl = new URL(inner);
        if (innerUrl.protocol === 'http:' || innerUrl.protocol === 'https:') {
          return innerUrl.toString();
        }
      }
    }
  } catch {
    // Keep original URL if parsing fails
  }
  return rawUrl;
}

export async function claimVoucherOneTap(
  voucher: Pick<Voucher, 'id' | 'code' | 'affiliateUrl'>
): Promise<{ copiedCode: boolean; opened: boolean }> {
  let copiedCode = false;
  if (voucher.code && voucher.code !== 'AUTO_APPLY') {
    try {
      await Clipboard.setStringAsync(voucher.code);
      copiedCode = true;
    } catch {
      copiedCode = false;
    }
  }

  // Best-effort vault tracking without blocking the 1-tap jump to Shopee/Lazada
  try {
    await api.saveToVault(voucher.id, 'peak_quick');
    await api.updateVaultStatus(voucher.id, 'claimed_on_platform');
  } catch {
    // Non-blocking
  }

  let opened = false;
  try {
    const targetUrl = resolveDirectOfferUrl(voucher.affiliateUrl);
    await Linking.openURL(targetUrl);
    opened = true;
  } catch {
    opened = false;
  }

  return { copiedCode, opened };
}
