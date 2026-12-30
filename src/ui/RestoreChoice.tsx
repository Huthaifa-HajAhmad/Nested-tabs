import type { RestorePreview } from '../core/types';
import styles from './RestoreChoice.module.css';
import type { RecoveryActions } from './useRecoveryActions';

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

function describe({ allTabs, missingTabs, blockedTabs }: RestorePreview): string {
  const open =
    allTabs === 0
      ? 'This snapshot has no tabs that can be opened.'
      : missingTabs === 0
        ? `All ${plural(allTabs, 'tab')} are open already.`
        : `${missingTabs} of ${plural(allTabs, 'tab')} are not open now.`;
  const blocked =
    blockedTabs > 0 ? ` ${plural(blockedTabs, 'page')} cannot be opened by an extension.` : '';
  return open + blocked;
}

/** Shows what a restore would open and lets the user pick. Tabs open in new windows. */
export function RestoreChoice({
  snapshotId,
  recovery,
}: {
  snapshotId: string;
  recovery: RecoveryActions;
}) {
  const { choice, busySnapshotId, restore, cancelRestore } = recovery;
  if (choice?.snapshotId !== snapshotId) return null;
  const { allTabs, missingTabs } = choice.preview;
  const isBusy = busySnapshotId !== null;
  const offersMissing = missingTabs > 0 && missingTabs < allTabs;

  return (
    <div className={styles.choice} role="group" aria-label="Choose what to restore">
      <span className={styles.text} role="status">
        {describe(choice.preview)}
      </span>
      <span className={styles.buttons}>
        {offersMissing && (
          <button
            type="button"
            className={`${styles.button} ${styles.primary}`}
            disabled={isBusy}
            onClick={() => void restore(snapshotId, 'missing')}
          >
            Open {plural(missingTabs, 'missing tab')}
          </button>
        )}
        {allTabs > 0 && (
          <button
            type="button"
            className={`${styles.button} ${offersMissing ? '' : styles.primary}`}
            disabled={isBusy}
            onClick={() => void restore(snapshotId, 'all')}
          >
            Open all {plural(allTabs, 'tab')}
          </button>
        )}
        <button type="button" className={styles.button} disabled={isBusy} onClick={cancelRestore}>
          Cancel
        </button>
      </span>
    </div>
  );
}
