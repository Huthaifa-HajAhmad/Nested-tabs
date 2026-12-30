import { SCHEDULED_SNAPSHOT_ALARM_NAME } from '../core/protocol';
import type { ControllerContext } from './controller-context';
import { saveWorkspaceSnapshot } from './snapshot-store';

/**
 * The alarm runs more often than snapshots are due. The time of the last snapshot decides, so
 * a computer that is off at the planned time still gets its snapshot soon after it starts.
 */
const CHECK_PERIOD_MINUTES = 30;
const HOUR_MS = 60 * 60 * 1000;

export function createScheduledSnapshots(ctx: ControllerContext) {
  async function syncAlarm(): Promise<void> {
    if (ctx.data.state.preferences.snapshots.scheduleEnabled) {
      await ctx.adapter.setPeriodicAlarm?.(SCHEDULED_SNAPSHOT_ALARM_NAME, CHECK_PERIOD_MINUTES);
    } else {
      await ctx.adapter.clearAlarm?.(SCHEDULED_SNAPSHOT_ALARM_NAME);
    }
  }

  async function saveIfDue(): Promise<void> {
    const { preferences, windows, recoverySnapshots } = ctx.data.state;
    if (!preferences.snapshots.scheduleEnabled || windows.length === 0) return;
    const lastSavedAt = Math.max(
      0,
      ...(recoverySnapshots ?? []).filter((m) => m.reason === 'scheduled').map((m) => m.createdAt),
    );
    const intervalMs = preferences.snapshots.intervalHours * HOUR_MS;
    if (ctx.adapter.now() - lastSavedAt < intervalMs) return;
    const saved = await saveWorkspaceSnapshot(ctx, {
      reason: 'scheduled',
      label: 'Scheduled snapshot',
    });
    if (saved) await ctx.publishState({});
  }

  return { syncAlarm, saveIfDue };
}

export type ScheduledSnapshots = ReturnType<typeof createScheduledSnapshots>;
