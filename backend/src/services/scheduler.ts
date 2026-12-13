import cron, { ScheduledTask } from 'node-cron';
import { DatabaseSync } from 'node:sqlite';
import { AppConfig } from '../config.js';
import { runScanCycle } from './scanService.js';

export interface SchedulerHandle {
  stop(): void;
}

export function startScheduler(
  db: DatabaseSync,
  config: AppConfig,
  onScanComplete?: (scannedAt: string) => void
): SchedulerHandle {
  let running = false;

  const trigger = async (label: string) => {
    if (running) return;
    running = true;
    try {
      const res = await runScanCycle(db, config, new Date());
      onScanComplete?.(res.scannedAt);
      console.log(
        `[DealRadar Cron:${label}] fetched=${res.fetched} inserted=${res.inserted} alerts=${res.alertsTriggered.length}`
      );
    } catch (err) {
      console.error(`[DealRadar Cron:${label}] error:`, err);
    } finally {
      running = false;
    }
  };

  const tasks: ScheduledTask[] = [
    // Regular 10-minute background scan for normal-day surges & new mega vouchers
    cron.schedule(
      '*/10 * * * *',
      () => {
        void trigger('regular-10m');
      },
      { timezone: config.timezone }
    ),
    // Burst scan 10 minutes before golden hours (0h, 9h, 12h, 15h, 18h, 20h, 21h, 22h ICT)
    cron.schedule(
      '50,52,54,56,58 8,11,14,17,19,20,21,23 * * *',
      () => {
        void trigger('flash-pre');
      },
      { timezone: config.timezone }
    ),
    // Burst scan during first 10 minutes of golden hours
    cron.schedule(
      '0,2,4,6,8,10 0,9,12,15,18,20,21,22 * * *',
      () => {
        void trigger('flash-live');
      },
      { timezone: config.timezone }
    ),
  ];

  return {
    stop() {
      for (const t of tasks) t.stop();
    },
  };
}
