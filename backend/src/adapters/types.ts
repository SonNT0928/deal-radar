import { DatabaseSync } from 'node:sqlite';
import { AppConfig } from '../config.js';
import { IncomingVoucher } from '../types.js';

export interface VoucherAdapter {
  readonly name: string;
  readonly label: string;
  readonly isDemo?: boolean;
  isConfigured(config: AppConfig, db: DatabaseSync): boolean;
  fetchVouchers(config: AppConfig, db: DatabaseSync, now: Date): Promise<IncomingVoucher[]>;
}
