import type { RecoverySnapshotMeta } from '../core/types';
import type { RecoverySnapshotCommand } from '../ui/useRecoveryActions';
import styles from './PopupApp.module.css';

interface RecoveryBannerProps {
  latestRecovery: RecoverySnapshotMeta | null;
  totalCount: number;
  busySnapshotId: string | null;
  runSnapshotCommand: (snapshotId: string, command: RecoverySnapshotCommand) => Promise<void>;
}

export function RecoveryBanner({
  latestRecovery,
  totalCount,
  busySnapshotId,
  runSnapshotCommand,
}: RecoveryBannerProps) {
  if (!latestRecovery) return null;

  return (
    <div className={styles.recoveryBanner} role="status">
      <span>
        Snapshot available{totalCount > 1 ? ` (1 of ${totalCount})` : ''} ({latestRecovery.tabCount}{' '}
        tabs, {latestRecovery.folderCount} folders)
      </span>
      <span className={styles.bannerBtns}>
        <button
          type="button"
          className={`${styles.bannerBtn} ${styles.bannerBtnPrimary}`}
          aria-label="Restore snapshot"
          disabled={busySnapshotId !== null}
          onClick={() =>
            void runSnapshotCommand(latestRecovery.id, {
              type: 'restoreRecoverySnapshot',
              snapshotId: latestRecovery.id,
            })
          }
        >
          Restore
        </button>
        <button
          type="button"
          className={styles.bannerBtn}
          aria-label="Dismiss snapshot"
          disabled={busySnapshotId !== null}
          onClick={() =>
            void runSnapshotCommand(latestRecovery.id, {
              type: 'dismissRecoverySnapshot',
              snapshotId: latestRecovery.id,
            })
          }
        >
          Dismiss
        </button>
      </span>
    </div>
  );
}
