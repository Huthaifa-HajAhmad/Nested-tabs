import { useState } from 'react';
import type { WorkspaceCommand } from '../core/protocol';
import type { RestoreMode, RestorePreview } from '../core/types';
import type { WorkspaceClientStore } from './client-store';

/** Restoring takes two steps: first ask what would open, then open what the user chose. */
export function useRecoveryActions(store: WorkspaceClientStore) {
  const [busySnapshotId, setBusySnapshotId] = useState<string | null>(null);
  const [choice, setChoice] = useState<{ snapshotId: string; preview: RestorePreview } | null>(
    null,
  );

  async function run(snapshotId: string, command: WorkspaceCommand) {
    if (busySnapshotId !== null) return null;
    setBusySnapshotId(snapshotId);
    try {
      return await store.sendCommand(command);
    } finally {
      setBusySnapshotId(null);
    }
  }

  return {
    busySnapshotId,
    choice,
    async askRestore(snapshotId: string) {
      const res = await run(snapshotId, { type: 'previewSnapshotRestore', snapshotId });
      if (res?.ok && res.restorePreview) setChoice({ snapshotId, preview: res.restorePreview });
    },
    async restore(snapshotId: string, mode: RestoreMode) {
      await run(snapshotId, { type: 'restoreRecoverySnapshot', snapshotId, mode });
      setChoice(null);
    },
    cancelRestore: () => setChoice(null),
    async dismiss(snapshotId: string) {
      await run(snapshotId, { type: 'dismissRecoverySnapshot', snapshotId });
      setChoice(null);
    },
  };
}

export type RecoveryActions = ReturnType<typeof useRecoveryActions>;
