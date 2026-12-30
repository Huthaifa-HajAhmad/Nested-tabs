import type { RecoverySnapshotMeta } from '../core/types';
import { RestoreChoice } from '../ui/RestoreChoice';
import type { RecoveryActions } from '../ui/useRecoveryActions';
import styles from './PopupApp.module.css';

interface RecoveryBannerProps {
  latestRecovery: RecoverySnapshotMeta | null;
  totalCount: number;
  recovery: RecoveryActions;
}

export function RecoveryBanner({ latestRecovery, totalCount, recovery }: RecoveryBannerProps) {
  if (!latestRecovery) return null;
  const { id, tabCount, folderCount } = latestRecovery;
  const isBusy = recovery.busySnapshotId !== null;

  return (
    <div className={styles.recoveryBanner}>
      <span role="status">
        Snapshot available{totalCount > 1 ? ` (1 of ${totalCount})` : ''} ({tabCount} tabs,{' '}
        {folderCount} folders)
      </span>
      <span className={styles.bannerBtns}>
        <button
          type="button"
          className={`${styles.bannerBtn} ${styles.bannerBtnPrimary}`}
          aria-label="Restore snapshot"
          disabled={isBusy}
          onClick={() => void recovery.askRestore(id)}
        >
          Restore
        </button>
        <button
          type="button"
          className={styles.bannerBtn}
          aria-label="Dismiss snapshot"
          disabled={isBusy}
          onClick={() => void recovery.dismiss(id)}
        >
          Dismiss
        </button>
      </span>
      <RestoreChoice snapshotId={id} recovery={recovery} />
    </div>
  );
}
