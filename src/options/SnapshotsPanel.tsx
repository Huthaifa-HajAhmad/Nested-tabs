import type { RecoverySnapshotMeta } from '../core/types';
import type { RecoverySnapshotCommand } from '../ui/useRecoveryActions';
import styles from './OptionsApp.module.css';
import { SnapshotImport } from './SnapshotImport';
import { SnapshotList } from './SnapshotList';
import type { useSnapshotTransfer } from './useSnapshotTransfer';

interface SnapshotsPanelProps {
  snapshots: RecoverySnapshotMeta[];
  busySnapshotId: string | null;
  runSnapshotCommand: (snapshotId: string, command: RecoverySnapshotCommand) => Promise<void>;
  transfer: ReturnType<typeof useSnapshotTransfer>;
}

export function SnapshotsPanel({
  snapshots,
  busySnapshotId,
  runSnapshotCommand,
  transfer,
}: SnapshotsPanelProps) {
  return (
    <section
      id="studio-panel-snapshots"
      tabIndex={-1}
      className={styles.card}
      role="tabpanel"
      aria-labelledby="studio-tab-snapshots"
    >
      <div>
        <h1 className={styles.title}>Snapshots &amp; Portable Export</h1>
        <p className={styles.subtitle}>
          Save reusable IndexedDB workspace backups, export/import validated JSON bundles, and
          optionally scrub URL query parameters, hash fragments, and credentials.
        </p>
      </div>

      {transfer.snapStatus && (
        <div className={styles.statusNote} role="status">
          {transfer.snapStatus}
        </div>
      )}

      <div className={styles.subSection}>
        <div className={styles.snapControlsRow}>
          <div className={styles.formField} style={{ flex: 1 }}>
            <label htmlFor="nt-snapshot-label">Snapshot label</label>
            <input
              id="nt-snapshot-label"
              type="text"
              className={styles.textInput}
              placeholder="e.g. Q4 Clean"
              value={transfer.snapLabel}
              onChange={(e) => transfer.setSnapLabel(e.target.value)}
            />
          </div>
          <div className={styles.snapSwitchGroup}>
            <button
              type="button"
              role="switch"
              aria-checked={transfer.scrubQueryParams}
              aria-label="Scrub URL query parameters"
              className={`${styles.switchBtn} ${transfer.scrubQueryParams ? styles.switchOn : ''}`}
              onClick={transfer.toggleScrubQueryParams}
            >
              <span className={styles.switchThumb} />
            </button>
            <span className={styles.snapSwitchLabel}>Scrub query params &amp; hashes</span>
          </div>
          <div className={styles.snapSwitchGroup}>
            <button
              type="button"
              role="switch"
              aria-checked={transfer.includeRulesOnExport}
              aria-label="Include grouping rules on export"
              className={`${styles.switchBtn} ${transfer.includeRulesOnExport ? styles.switchOn : ''}`}
              onClick={transfer.toggleIncludeRulesOnExport}
            >
              <span className={styles.switchThumb} />
            </button>
            <span className={styles.snapSwitchLabel}>Include rules</span>
          </div>
        </div>
        <div className={styles.rowBtnGroup}>
          <button
            type="button"
            className={styles.primaryBtn}
            onClick={() => void transfer.handleSaveManualSnapshot()}
          >
            Save Manual Snapshot
          </button>
          <button
            type="button"
            className={styles.actionBtn}
            onClick={() => void transfer.handleExportSnapshot()}
          >
            Export Current Workspace JSON
          </button>
        </div>
      </div>

      <SnapshotList
        snapshots={snapshots}
        busySnapshotId={busySnapshotId}
        runSnapshotCommand={runSnapshotCommand}
        onExportSnapshot={transfer.handleExportSnapshot}
      />

      <SnapshotImport transfer={transfer} />
    </section>
  );
}
