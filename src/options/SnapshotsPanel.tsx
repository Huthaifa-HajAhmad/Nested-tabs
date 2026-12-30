import type { PartialPreferences, Preferences, RecoverySnapshotMeta } from '../core/types';
import type { RecoveryActions } from '../ui/useRecoveryActions';
import styles from './OptionsApp.module.css';
import { SettingSwitch } from './SettingSwitch';
import { SnapshotImport } from './SnapshotImport';
import { SnapshotList } from './SnapshotList';
import { SnapshotSchedule } from './SnapshotSchedule';
import type { useSnapshotTransfer } from './useSnapshotTransfer';

interface SnapshotsPanelProps {
  snapshots: RecoverySnapshotMeta[];
  settings: Preferences['snapshots'];
  updatePrefs: (patch: PartialPreferences) => void;
  recovery: RecoveryActions;
  transfer: ReturnType<typeof useSnapshotTransfer>;
}

export function SnapshotsPanel({
  snapshots,
  settings,
  updatePrefs,
  recovery,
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
          <SettingSwitch
            name="Scrub URL query parameters"
            label="Scrub query params & hashes"
            checked={transfer.scrubQueryParams}
            onToggle={transfer.toggleScrubQueryParams}
          />
          <SettingSwitch
            name="Include grouping rules on export"
            label="Include rules"
            checked={transfer.includeRulesOnExport}
            onToggle={transfer.toggleIncludeRulesOnExport}
          />
          <SettingSwitch
            name="Include settings on export"
            label="Include settings"
            checked={transfer.includeSettingsOnExport}
            onToggle={transfer.toggleIncludeSettingsOnExport}
          />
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

      <SnapshotSchedule settings={settings} updatePrefs={updatePrefs} />

      <SnapshotList
        snapshots={snapshots}
        recovery={recovery}
        onExportSnapshot={transfer.handleExportSnapshot}
      />

      <SnapshotImport transfer={transfer} />
    </section>
  );
}
