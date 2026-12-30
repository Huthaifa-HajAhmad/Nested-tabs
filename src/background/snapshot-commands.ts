import type { CommandOutcome, WorkspaceCommand } from '../core/protocol';
import { serializeWorkspaceForPersistence } from '../core/recovery';
import { previewSnapshotRestore } from '../core/restore-plan';
import { buildExportWorkspaceBundle } from '../core/snapshots';
import type { ControllerContext } from './controller-context';
import { saveWorkspaceSnapshot } from './snapshot-store';

export function createSnapshotCommands(ctx: ControllerContext) {
  const fail = (code: string, message: string): CommandOutcome => ({
    ok: false,
    revision: ctx.data.state.revision,
    error: { code, message },
  });

  async function handleDismissRecoverySnapshot(
    command: Extract<WorkspaceCommand, { type: 'dismissRecoverySnapshot' }>,
  ): Promise<CommandOutcome> {
    if (!ctx.persistence) return { ok: true, revision: ctx.data.state.revision };
    const recoverySnapshots = await ctx.persistence.deleteRecoverySnapshot(command.snapshotId);
    if (recoverySnapshots.some((meta) => meta.id === command.snapshotId)) {
      return fail('STORAGE_WRITE_FAILED', 'The snapshot could not be deleted.');
    }
    await ctx.publishState({ recoverySnapshots });
    return { ok: true, revision: ctx.data.state.revision };
  }

  async function handleCreateManualSnapshot(
    command: Extract<WorkspaceCommand, { type: 'createManualSnapshot' }>,
  ): Promise<CommandOutcome> {
    if (!ctx.persistence) return fail('UNSUPPORTED', 'Snapshot persistence is unavailable.');
    const saved = await saveWorkspaceSnapshot(ctx, {
      reason: 'manual',
      label: command.label?.trim() || 'Manual snapshot',
      scrub: Boolean(command.scrubQueryParams),
    });
    if (!saved) {
      return fail('STORAGE_WRITE_FAILED', 'The snapshot could not be saved. Export JSON instead.');
    }
    await ctx.publishState({});
    return {
      ok: true,
      revision: ctx.data.state.revision,
      snapshotId: saved.id,
      affectedCount: saved.tabCount,
    };
  }

  async function handleExportSnapshotJson(
    command: Extract<WorkspaceCommand, { type: 'exportSnapshotJson' }>,
  ): Promise<CommandOutcome> {
    if (command.snapshotId && !ctx.persistence) {
      return fail('UNSUPPORTED', 'Snapshot persistence is unavailable.');
    }
    const now = ctx.adapter.now();
    const { windows, groupingRules, preferences } = ctx.data.state;
    const stored = command.snapshotId
      ? await ctx.persistence!.getRecoverySnapshot(command.snapshotId)
      : {
          meta: { label: undefined },
          snapshot: serializeWorkspaceForPersistence(windows, ctx.data.collapsedNodeIds, now),
        };
    if (!stored) return fail('SNAPSHOT_NOT_FOUND', 'Snapshot not found.');
    const bundle = buildExportWorkspaceBundle({
      snapshot: stored.snapshot,
      groupingRules: command.includeRules === false ? [] : (groupingRules ?? []),
      ...(command.includePreferences ? { preferences } : {}),
      ...(stored.meta.label ? { label: stored.meta.label } : {}),
      scrubQueryParams: Boolean(command.scrubQueryParams),
      exportedAt: now,
    });
    return {
      ok: true,
      revision: ctx.data.state.revision,
      exportedJson: JSON.stringify(bundle, null, 2),
    };
  }

  async function handlePreviewSnapshotRestore(
    command: Extract<WorkspaceCommand, { type: 'previewSnapshotRestore' }>,
  ): Promise<CommandOutcome> {
    const stored = await ctx.persistence?.getRecoverySnapshot(command.snapshotId);
    if (!stored) return fail('SNAPSHOT_NOT_FOUND', 'Recovery snapshot no longer exists.');
    const openUrls = (await ctx.adapter.getTabs()).map((t) => t.url);
    return {
      ok: true,
      revision: ctx.data.state.revision,
      restorePreview: previewSnapshotRestore(stored.snapshot, openUrls),
    };
  }

  return {
    handleDismissRecoverySnapshot,
    handleCreateManualSnapshot,
    handleExportSnapshotJson,
    handlePreviewSnapshotRestore,
  };
}
