import type { ClosedWindows } from './closed-windows';
import type { ControllerContext } from './controller-context';
import { createSnapshotCommands } from './snapshot-commands';
import { createSnapshotImport, type SnapshotImportHooks } from './snapshot-import';
import { createSnapshotRestore } from './snapshot-restore';
import { createUndoCommands } from './undo-commands';
import type { WorkspaceProjection } from './workspace-projection';
import type { WorkspaceReconcile } from './workspace-reconcile';

/** Everything that brings an earlier state back: Undo, Redo and snapshots. */
export function createHistoryCommands(
  ctx: ControllerContext,
  projection: WorkspaceProjection,
  reconcile: WorkspaceReconcile,
  closedWindows: ClosedWindows,
  hooks: SnapshotImportHooks,
) {
  return {
    ...createUndoCommands(ctx, projection, reconcile),
    ...createSnapshotCommands(ctx),
    handleRestoreRecoverySnapshot: createSnapshotRestore(ctx, reconcile, closedWindows),
    handleImportSnapshotJson: createSnapshotImport(ctx, reconcile, hooks),
  };
}

export type HistoryCommands = ReturnType<typeof createHistoryCommands>;
