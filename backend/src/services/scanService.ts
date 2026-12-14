import { DatabaseSync } from 'node:sqlite';
import { fetchAllAdapters } from '../adapters/index.js';
import { AppConfig } from '../config.js';
import {
  autoSaveHotVouchers,
  getAlertRules,
  getLastSurgeAlertTime,
  getUnnotifiedActiveVouchers,
  insertAlertLog,
  listPushTokens,
  markVouchersNotified,
  reconcileMissingSourceVouchers,
  upsertVouchers,
} from '../db.js';
import { AlertLog, EmailMode } from '../types.js';
import { evaluateAlerts } from './detector.js';
import { renderAlertEmail } from './emailTemplate.js';
import { sendEmailAlert, sendExpoPushAlert } from './notifier.js';
import { runPriceWatchScan } from './priceWatcherService.js';

export interface ScanCycleResult {
  scannedAt: string;
  fetched: number;
  inserted: number;
  updated: number;
  autoSavedCount: number;
  reconciledExhausted: number;
  adapterErrors: Array<{ source: string; message: string }>;
  alertsTriggered: AlertLog[];
}

export function runAutoSaveForCurrentRules(db: DatabaseSync, now: Date = new Date()) {
  const rules = getAlertRules(db);
  return autoSaveHotVouchers(db, rules, now);
}

export async function runDetectionAndNotify(
  db: DatabaseSync,
  config: AppConfig,
  now: Date = new Date()
): Promise<AlertLog[]> {
  const rules = getAlertRules(db);
  const unnotified = getUnnotifiedActiveVouchers(db, now);
  const lastSurge = getLastSurgeAlertTime(db);
  const pendingAlerts = evaluateAlerts(unnotified, rules, now, lastSurge);

  const triggeredLogs: AlertLog[] = [];
  const pushTokens = rules.pushEnabled ? listPushTokens(db).map((t) => t.token) : [];

  for (const alert of pendingAlerts) {
    const voucherIds = alert.vouchers.map((v) => v.id);
    const { html, text } = renderAlertEmail({
      alertType: alert.alertType,
      headline: alert.headline,
      reason: alert.reason,
      vouchers: alert.vouchers,
    });

    let sendRes = {
      provider: 'preview' as EmailMode,
      status: 'SKIPPED' as 'SENT' | 'PREVIEW' | 'FAILED' | 'SKIPPED',
      errorMessage: 'Email đang tắt trong Cài đặt.' as string | null,
      previewPath: null as string | null,
    };

    if (rules.emailEnabled) {
      const result = await sendEmailAlert(config, rules.emailRecipients, alert.subject, html, text);
      sendRes = {
        provider: result.provider,
        status: result.status,
        errorMessage: result.errorMessage,
        previewPath: result.previewPath,
      };
    }

    const log = insertAlertLog(db, {
      alertType: alert.alertType,
      subject: alert.subject,
      recipients: rules.emailRecipients,
      voucherIds,
      provider: sendRes.provider,
      status: sendRes.status,
      errorMessage: sendRes.errorMessage,
      previewPath: sendRes.previewPath,
      createdAt: now.toISOString(),
    });
    triggeredLogs.push(log);

    if (sendRes.status === 'SENT' || sendRes.status === 'PREVIEW') {
      markVouchersNotified(db, voucherIds);
    }

    if (pushTokens.length > 0) {
      await sendExpoPushAlert(pushTokens, alert.subject, alert.reason, {
        alertType: alert.alertType,
        voucherCount: voucherIds.length,
      });
    }
  }

  return triggeredLogs;
}

export async function runScanCycle(
  db: DatabaseSync,
  config: AppConfig,
  now: Date = new Date()
): Promise<ScanCycleResult> {
  const { vouchers, errors } = await fetchAllAdapters(config, db, now);
  const upsertRes = upsertVouchers(db, vouchers, now);
  const reconcileRes = reconcileMissingSourceVouchers(db, upsertRes.seenFingerprintsBySource, now);
  const saveRes = runAutoSaveForCurrentRules(db, now);
  const alertsTriggered = await runDetectionAndNotify(db, config, now);

  try {
    const priceWatchRes = await runPriceWatchScan(db, config, now, false);
    if (priceWatchRes.alertLog) {
      alertsTriggered.push(priceWatchRes.alertLog);
    }
  } catch {
    // Non-blocking price watch scan
  }

  return {
    scannedAt: now.toISOString(),
    fetched: vouchers.length,
    inserted: upsertRes.inserted,
    updated: upsertRes.updated,
    autoSavedCount: saveRes.autoSavedCount,
    reconciledExhausted: reconcileRes.markedExhausted,
    adapterErrors: errors,
    alertsTriggered,
  };
}
