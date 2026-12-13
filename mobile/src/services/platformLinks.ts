import * as Clipboard from 'expo-clipboard';
import * as Linking from 'expo-linking';
import { Voucher } from '../types';
import { api } from './api';

export async function claimVoucherOneTap(
  voucher: Pick<Voucher, 'id' | 'code' | 'affiliateUrl'>
): Promise<{ copiedCode: boolean; opened: boolean }> {
  let copiedCode = false;
  if (voucher.code && voucher.code !== 'AUTO_APPLY') {
    await Clipboard.setStringAsync(voucher.code);
    copiedCode = true;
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
    await Linking.openURL(voucher.affiliateUrl);
    opened = true;
  } catch {
    opened = false;
  }

  return { copiedCode, opened };
}
