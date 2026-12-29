import { useState } from 'react';
import type { WorkspaceClientStore } from './client-store';

export type RecoverySnapshotCommand =
  | { type: 'restoreRecoverySnapshot'; snapshotId: string }
  | { type: 'dismissRecoverySnapshot'; snapshotId: string };

export function useRecoveryActions(store: WorkspaceClientStore) {
  const [busySnapshotId, setBusySnapshotId] = useState<string | null>(null);

  async function runSnapshotCommand(snapshotId: string, command: RecoverySnapshotCommand) {
    if (busySnapshotId !== null) return;
    setBusySnapshotId(snapshotId);
    try {
      await store.sendCommand(command);
    } finally {
      setBusySnapshotId(null);
    }
  }

  return { busySnapshotId, runSnapshotCommand };
}
