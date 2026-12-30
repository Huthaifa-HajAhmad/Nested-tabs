import type { RecoverySnapshotMeta } from '../core/types';
import { RestoreChoice } from '../ui/RestoreChoice';
import type { RecoveryActions } from '../ui/useRecoveryActions';
import styles from './OptionsApp.module.css';

const REASON_LABELS: Record<RecoverySnapshotMeta['reason'], string> = {
  manual: 'Manual',
  imported: 'Imported',
  ambiguous_restart: 'Auto Recovery',
  baseline: 'First install',
  scheduled: 'Automatic',
};

interface SnapshotListProps {
  snapshots: RecoverySnapshotMeta[];
  recovery: RecoveryActions;
  onExportSnapshot: (snapshotId: string) => Promise<void>;
}

function SnapshotRow({
  snapshot,
  name,
  recovery,
  onExportSnapshot,
}: Omit<SnapshotListProps, 'snapshots'> & { snapshot: RecoverySnapshotMeta; name: string }) {
  const isBusy = recovery.busySnapshotId !== null;
  return (
    <div className={`${styles.keepOpenRow} ${styles.snapshotRow}`}>
      <div className={styles.keepOpenMeta}>
        <strong>{name}</strong>
        <span className={styles.phaseTag}>{REASON_LABELS[snapshot.reason]}</span>
        {snapshot.scrubbedQueryParams && <span className={styles.badgeOk}>Scrubbed</span>}
        <span className={styles.subtitle}>
          {new Date(snapshot.createdAt).toLocaleString(undefined, {
            dateStyle: 'medium',
            timeStyle: 'short',
          })}
        </span>
        <span className={styles.subtitle}>
          {snapshot.tabCount} tabs · {snapshot.folderCount} folders
        </span>
      </div>
      <div className={styles.rowBtnGroup}>
        <button
          type="button"
          className={styles.smallBtn}
          aria-label={`Restore ${name}`}
          disabled={isBusy}
          onClick={() => void recovery.askRestore(snapshot.id)}
        >
          Restore
        </button>
        <button
          type="button"
          className={styles.smallBtn}
          aria-label={`Export ${name} JSON`}
          onClick={() => void onExportSnapshot(snapshot.id)}
        >
          Export
        </button>
        <button
          type="button"
          className={styles.smallBtn}
          aria-label={`Delete ${name}`}
          disabled={isBusy}
          onClick={() => void recovery.dismiss(snapshot.id)}
        >
          Delete
        </button>
      </div>
      <RestoreChoice snapshotId={snapshot.id} recovery={recovery} />
    </div>
  );
}

export function SnapshotList({ snapshots, ...rowProps }: SnapshotListProps) {
  return (
    <div className={styles.subSection}>
      <h2 className={styles.subTitle}>Saved Snapshots</h2>
      {snapshots.length === 0 ? (
        <p className={styles.subtitle}>No snapshots stored yet.</p>
      ) : (
        <div className={styles.keepOpenList}>
          {snapshots.map((snapshot, idx) => (
            <SnapshotRow
              key={snapshot.id}
              snapshot={snapshot}
              name={snapshot.label || `Snapshot ${idx + 1}`}
              {...rowProps}
            />
          ))}
        </div>
      )}
    </div>
  );
}
