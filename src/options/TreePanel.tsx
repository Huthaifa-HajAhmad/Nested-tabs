import type {
  CloseParentPolicy,
  PartialPreferences,
  Preferences,
  RecoverySnapshotMeta,
} from '../core/types';
import { RestoreChoice } from '../ui/RestoreChoice';
import type { RecoveryActions } from '../ui/useRecoveryActions';
import styles from './OptionsApp.module.css';
import { SessionDiagnostics } from './SessionDiagnostics';
import type { useSessionDiagnostics } from './useSessionDiagnostics';

interface TreePanelProps {
  behavior: Preferences['behavior'];
  updatePrefs: (patch: PartialPreferences) => void;
  revision: number;
  windowCount: number;
  totalTabs: number;
  autoRecoverySnapshots: RecoverySnapshotMeta[];
  recovery: RecoveryActions;
  diagnostics: ReturnType<typeof useSessionDiagnostics>;
}

export function TreePanel({
  behavior,
  updatePrefs,
  revision,
  windowCount,
  totalTabs,
  autoRecoverySnapshots,
  recovery,
  diagnostics,
}: TreePanelProps) {
  return (
    <section
      id="studio-panel-tree"
      tabIndex={-1}
      className={styles.card}
      role="tabpanel"
      aria-labelledby="studio-tab-tree"
    >
      <div>
        <h1 className={styles.title}>Tree &amp; Worker</h1>
        <p className={styles.subtitle}>
          Single authoritative virtual tree inside native Chrome groups, owned by the MV3 Service
          Worker with zero content scripts, LIS minimal strip projection, and a durable 100-op /
          7-day IndexedDB Undo/Redo journal.
        </p>
      </div>

      <div className={styles.fieldRow}>
        <div className={styles.fieldLabel}>
          <strong>Close Parent Policy</strong>
          <span>Default behavior when closing a tab with nested descendants</span>
        </div>
        <div className={styles.seg} role="group" aria-label="Close parent policy">
          {(
            [
              { value: 'promote', label: 'Promote Children' },
              { value: 'close-subtree', label: 'Close Entire Subtree' },
            ] as Array<{ value: CloseParentPolicy; label: string }>
          ).map((opt) => (
            <button
              key={opt.value}
              type="button"
              className={`${styles.segBtn} ${
                behavior.closeParentPolicy === opt.value ? styles.segBtnActive : ''
              }`}
              aria-pressed={behavior.closeParentPolicy === opt.value}
              onClick={() => updatePrefs({ behavior: { closeParentPolicy: opt.value } })}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div className={styles.fieldRow}>
        <div className={styles.fieldLabel}>
          <strong>Opener Link Nesting</strong>
          <span>Automatically nest tabs opened from an existing tab beneath their opener</span>
        </div>
        <div className={styles.seg} role="group" aria-label="Opener link nesting">
          {(
            [
              { value: true, label: 'Nest under opener' },
              { value: false, label: 'Flat' },
            ] as Array<{ value: boolean; label: string }>
          ).map((opt) => (
            <button
              key={String(opt.value)}
              type="button"
              className={`${styles.segBtn} ${
                behavior.nestUnderOpener === opt.value ? styles.segBtnActive : ''
              }`}
              aria-pressed={behavior.nestUnderOpener === opt.value}
              onClick={() => updatePrefs({ behavior: { nestUnderOpener: opt.value } })}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div className={styles.fieldRow}>
        <div className={styles.fieldLabel}>
          <strong>New Tabs</strong>
          <span>Where a new tab goes when it was not opened from a grouped tab</span>
        </div>
        <div className={styles.seg} role="group" aria-label="New tabs">
          {[
            { value: true, label: 'Join last used group' },
            { value: false, label: 'Stay ungrouped' },
          ].map((opt) => (
            <button
              key={opt.label}
              type="button"
              className={`${styles.segBtn} ${
                behavior.groupNewTabs === opt.value ? styles.segBtnActive : ''
              }`}
              aria-pressed={behavior.groupNewTabs === opt.value}
              onClick={() => updatePrefs({ behavior: { groupNewTabs: opt.value } })}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {autoRecoverySnapshots.length > 0 && (
        <div className={styles.fieldRow}>
          <div className={styles.fieldLabel}>
            <strong>Recoverable Restart Snapshots</strong>
            <span>
              Saved when tabs could not be matched with certainty after a restart. Restore opens
              each saved window again in a new window and leaves your open windows alone.
            </span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {autoRecoverySnapshots.map((snap, idx) => (
              <div
                key={snap.id}
                style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}
              >
                <span style={{ fontSize: 12 }}>
                  {snap.tabCount} tabs · {snap.folderCount} folders
                </span>
                <button
                  type="button"
                  className={styles.segBtn}
                  aria-label={`Restore snapshot ${idx + 1} (${snap.tabCount} tabs, ${snap.folderCount} folders)`}
                  disabled={recovery.busySnapshotId !== null}
                  onClick={() => void recovery.askRestore(snap.id)}
                >
                  Restore
                </button>
                <button
                  type="button"
                  className={styles.segBtn}
                  aria-label={`Dismiss snapshot ${idx + 1}`}
                  disabled={recovery.busySnapshotId !== null}
                  onClick={() => void recovery.dismiss(snap.id)}
                >
                  Dismiss
                </button>
                <RestoreChoice snapshotId={snap.id} recovery={recovery} />
              </div>
            ))}
          </div>
        </div>
      )}

      <div className={styles.metricsGrid}>
        <div className={styles.metricCard}>
          <span className={styles.metricValue}>{revision}</span>
          <span className={styles.metricLabel}>State Revision</span>
        </div>
        <div className={styles.metricCard}>
          <span className={styles.metricValue}>{windowCount}</span>
          <span className={styles.metricLabel}>Open Windows</span>
        </div>
        <div className={styles.metricCard}>
          <span className={styles.metricValue}>{totalTabs}</span>
          <span className={styles.metricLabel}>Tracked Tabs</span>
        </div>
        <div className={styles.metricCard}>
          <span className={styles.metricValue}>0</span>
          <span className={styles.metricLabel}>Content Scripts</span>
        </div>
      </div>

      <SessionDiagnostics diagnostics={diagnostics} />
    </section>
  );
}
