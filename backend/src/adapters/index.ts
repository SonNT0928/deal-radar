import { DatabaseSync } from 'node:sqlite';
import { AppConfig } from '../config.js';
import { AdapterSourceStatus, IncomingVoucher } from '../types.js';
import { accessTradeAdapter } from './accessTradeAdapter.js';
import { customFeedAdapter } from './customFeedAdapter.js';
import { demoSimulatorAdapter } from './demoSimulatorAdapter.js';
import { lazadaAffiliateAdapter } from './lazadaAffiliateAdapter.js';
import { shopeeAffiliateAdapter } from './shopeeAffiliateAdapter.js';
import { tiktokShopAdapter } from './tiktokShopAdapter.js';
import { VoucherAdapter } from './types.js';

const ALL_ADAPTERS: VoucherAdapter[] = [
  accessTradeAdapter,
  shopeeAffiliateAdapter,
  lazadaAffiliateAdapter,
  tiktokShopAdapter,
  customFeedAdapter,
  demoSimulatorAdapter,
];

export function getAdapterStatuses(config: AppConfig, db: DatabaseSync): AdapterSourceStatus[] {
  return ALL_ADAPTERS.map((a) => ({
    name: a.name,
    label: a.label,
    configured: a.isConfigured(config, db),
    isDemo: a.isDemo,
  }));
}

export async function fetchAllAdapters(
  config: AppConfig,
  db: DatabaseSync,
  now: Date = new Date()
): Promise<{ vouchers: IncomingVoucher[]; errors: Array<{ source: string; message: string }> }> {
  const active = ALL_ADAPTERS.filter((a) => a.isConfigured(config, db));
  const settled = await Promise.allSettled(active.map((a) => a.fetchVouchers(config, db, now)));

  const vouchers: IncomingVoucher[] = [];
  const errors: Array<{ source: string; message: string }> = [];

  for (let i = 0; i < settled.length; i += 1) {
    const item = settled[i];
    const adapter = active[i];
    if (item.status === 'fulfilled') {
      vouchers.push(...item.value);
    } else {
      errors.push({
        source: adapter.label,
        message: item.reason instanceof Error ? item.reason.message : String(item.reason),
      });
    }
  }

  return { vouchers, errors };
}
