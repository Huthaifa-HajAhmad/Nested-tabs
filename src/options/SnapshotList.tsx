import type { RecoverySnapshotMeta } from '../core/types';
import type { RecoverySnapshotCommand } from '../ui/useRecoveryActions';
import styles from './OptionsApp.module.css';

interface SnapshotListProps {
  snapshots: RecoverySnapshotMeta[];
  busySnapshotId: string | null;
  runSnapshotCommand: (snapshotId: string, command: RecoverySnapshotCommand) => Promise<void>;
  onExportSnapshot: (snapshotId: string) => Promise<void>;
}

export function SnapshotList({
  snapshots,
  busySnapshotId,
  runSnapshotCommand,
  onExportSnapshot,
}: SnapshotListProps) {
  return (
    <div className={styles.subSection}>
      <h2 className={styles.subTitle}>Saved Snapshots</h2>
      {snapshots.length === 0 ? (
        <p className={styles.subtitle}>No snapshots stored yet.</p>
      ) : (
        <div className={styles.keepOpenList}>
          {snapshots.map((snap, idx) => {
            const badgeText =
              snap.reason === 'manual'
                ? 'Manual'
                : snap.reason === 'imported'
                  ? 'Imported'
                  : 'Auto Recovery';
            const labelText = snap.label || `Snapshot ${idx + 1}`;
            return (
              <div key={snap.id} className={styles.keepOpenRow}>
                <div className={styles.keepOpenMeta}>
                  <strong>{labelText}</strong>
                  <span className={styles.phaseTag}>{badgeText}</span>
                  {snap.scrubbedQueryParams && <span className={styles.badgeOk}>Scrubbed</span>}
                  <span className={styles.subtitle}>
                    {snap.tabCount} tabs · {snap.folderCount} folders
                  </span>
                </div>
                <div className={styles.rowBtnGroup}>
                  <button
                    type="button"
                    className={styles.smallBtn}
                    aria-label={`Restore ${labelText}`}
                    disabled={busySnapshotId !== null}
                    onClick={() =>
                      void runSnapshotCommand(snap.id, {
                        type: 'restoreRecoverySnapshot',
                        snapshotId: snap.id,
                      })
                    }
                  >
                    Restore
                  </button>
                  <button
                    type="button"
                    className={styles.smallBtn}
                    aria-label={`Export ${labelText} JSON`}
                    onClick={() => void onExportSnapshot(snap.id)}
                  >
                    Export
                  </button>
                  <button
                    type="button"
                    className={styles.smallBtn}
                    aria-label={`Delete ${labelText}`}
                    disabled={busySnapshotId !== null}
                    onClick={() =>
                      void runSnapshotCommand(snap.id, {
                        type: 'dismissRecoverySnapshot',
                        snapshotId: snap.id,
                      })
                    }
                  >
                    Delete
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
