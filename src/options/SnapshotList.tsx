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

function formatDate(createdAt: number, timeStyle: 'short' | 'medium' = 'short'): string {
  return new Date(createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle });
}

function SnapshotRow({
  snapshot,
  name,
  buttonName,
  recovery,
  onExportSnapshot,
}: Omit<SnapshotListProps, 'snapshots'> & {
  snapshot: RecoverySnapshotMeta;
  name: string;
  buttonName: string;
}) {
  const isBusy = recovery.busySnapshotId !== null;
  return (
    <div className={`${styles.keepOpenRow} ${styles.snapshotRow}`}>
      <div className={styles.keepOpenMeta}>
        <strong>{name}</strong>
        <span className={styles.phaseTag}>{REASON_LABELS[snapshot.reason]}</span>
        {snapshot.scrubbedQueryParams && <span className={styles.badgeOk}>Scrubbed</span>}
        <span className={styles.subtitle}>{formatDate(snapshot.createdAt)}</span>
        <span className={styles.subtitle}>
          {snapshot.tabCount} tabs · {snapshot.folderCount} folders
        </span>
      </div>
      <div className={styles.rowBtnGroup}>
        <button
          type="button"
          className={styles.smallBtn}
          aria-label={`Restore ${buttonName}`}
          disabled={isBusy}
          onClick={() => void recovery.askRestore(snapshot.id)}
        >
          Restore
        </button>
        <button
          type="button"
          className={styles.smallBtn}
          aria-label={`Export ${buttonName} JSON`}
          onClick={() => void onExportSnapshot(snapshot.id)}
        >
          Export
        </button>
        <button
          type="button"
          className={styles.smallBtn}
          aria-label={`Delete ${buttonName}`}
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
  const names = snapshots.map((snapshot, idx) => snapshot.label || `Snapshot ${idx + 1}`);
  /** Snapshots can share a name. The date then tells their buttons apart in a screen reader. */
  const buttonNameOf = (name: string, createdAt: number) =>
    names.filter((n) => n === name).length > 1
      ? `${name}, ${formatDate(createdAt, 'medium')}`
      : name;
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
              name={names[idx]!}
              buttonName={buttonNameOf(names[idx]!, snapshot.createdAt)}
              {...rowProps}
            />
          ))}
        </div>
      )}
    </div>
  );
}
