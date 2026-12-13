import { createApp, AppRuntimeState } from './app.js';
import { loadConfig, resolveEmailMode } from './config.js';
import { countVouchers, initDatabase } from './db.js';
import { runScanCycle } from './services/scanService.js';
import { SchedulerHandle, startScheduler } from './services/scheduler.js';

async function main() {
  const config = loadConfig();
  const ctx = initDatabase(config.dbPath, {
    defaultAlertEmail: config.defaultAlertEmail,
    minDiscountPercent: config.defaultMinDiscountPercent,
    megaDiscountPercent: config.defaultMegaDiscountPercent,
    normalDaySurgeCount: config.defaultNormalDaySurgeCount,
    autoSaveEnabled: config.defaultAutoSaveEnabled,
    autoSaveMinScore: config.defaultAutoSaveMinScore,
    accountLabel: config.defaultAccountLabel,
  });
  const runtimeState: AppRuntimeState = { lastScanAt: null };
  const app = createApp(ctx.db, config, runtimeState);

  if (countVouchers(ctx.db) === 0) {
    const initial = await runScanCycle(ctx.db, config, new Date());
    runtimeState.lastScanAt = initial.scannedAt;
    console.log(
      `[DealRadar] Initial scan: fetched=${initial.fetched} inserted=${initial.inserted} alerts=${initial.alertsTriggered.length}`
    );
  }

  let scheduler: SchedulerHandle | null = null;
  if (!config.disableInternalCron) {
    scheduler = startScheduler(ctx.db, config, (scannedAt) => {
      runtimeState.lastScanAt = scannedAt;
    });
  } else {
    console.log('[DealRadar] Internal cron disabled (external Cloud Scheduler / Cron mode)');
  }

  const server = app.listen(config.port, '0.0.0.0', () => {
    console.log(`[DealRadar Backend] Listening on http://0.0.0.0:${config.port}`);
    console.log(`[DealRadar Backend] Email mode: ${resolveEmailMode(config)} | Timezone: ${config.timezone}`);
  });

  const shutdown = () => {
    scheduler?.stop();
    server.close(() => {
      ctx.close();
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[DealRadar Backend] Fatal startup error:', err);
  process.exit(1);
});
