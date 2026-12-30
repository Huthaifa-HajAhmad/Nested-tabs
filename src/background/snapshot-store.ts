import { computeSnapshotCounts, serializeWorkspaceForPersistence } from '../core/recovery';
import { scrubSnapshotUrls } from '../core/snapshots';
import type { RecoverySnapshotMeta } from '../core/types';
import type { ControllerContext } from './controller-context';

/**
 * Saves the current windows as a snapshot. Returns null when the browser could not store it, so
 * callers never report a backup that does not exist.
 */
export async function saveWorkspaceSnapshot(
  ctx: ControllerContext,
  options: { reason: 'manual' | 'baseline' | 'scheduled'; label: string; scrub?: boolean },
): Promise<RecoverySnapshotMeta | null> {
  if (!ctx.persistence) return null;
  const now = ctx.adapter.now();
  const scrubbedQueryParams = options.scrub ?? false;
  const snapshot = scrubSnapshotUrls(
    serializeWorkspaceForPersistence(ctx.data.state.windows, ctx.data.collapsedNodeIds, now),
    scrubbedQueryParams,
  );
  const id = ctx.nextId(() => `snap-${now}`);
  const recoverySnapshots = await ctx.persistence.saveRecoverySnapshot({
    meta: {
      id,
      createdAt: now,
      reason: options.reason,
      label: options.label,
      scrubbedQueryParams,
      ...computeSnapshotCounts(snapshot),
    },
    snapshot,
  });
  ctx.data.state = { ...ctx.data.state, recoverySnapshots };
  return recoverySnapshots.find((meta) => meta.id === id) ?? null;
}
