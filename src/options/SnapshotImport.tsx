import styles from './OptionsApp.module.css';
import { SettingSwitch } from './SettingSwitch';
import type { useSnapshotTransfer } from './useSnapshotTransfer';

interface SnapshotImportProps {
  transfer: ReturnType<typeof useSnapshotTransfer>;
}

export function SnapshotImport({ transfer }: SnapshotImportProps) {
  return (
    <>
      {transfer.exportedJson && (
        <div className={styles.subSection}>
          <label htmlFor="nt-exported-json" className={styles.subTitle}>
            Exported snapshot JSON
          </label>
          <textarea
            id="nt-exported-json"
            readOnly
            rows={6}
            className={styles.jsonTextarea}
            value={transfer.exportedJson}
          />
        </div>
      )}

      <div className={styles.subSection}>
        <label htmlFor="nt-import-json" className={styles.subTitle}>
          Snapshot JSON payload
        </label>
        <textarea
          id="nt-import-json"
          rows={5}
          className={styles.jsonTextarea}
          placeholder='{"format":"nested-tabs-snapshot","version":1,...}'
          value={transfer.importJsonText}
          onChange={(e) => transfer.setImportJsonText(e.target.value)}
        />
        <div className={styles.snapControlsRow}>
          <input
            type="file"
            accept="application/json,.json"
            aria-label="Import snapshot JSON file"
            onChange={(e) => {
              const inputEl = e.currentTarget;
              const file = inputEl.files?.[0];
              inputEl.value = '';
              transfer.handleImportFile(file);
            }}
          />
          <SettingSwitch
            name="Import bundled grouping rules"
            label="Import bundled rules"
            checked={transfer.importRulesOnImport}
            onToggle={transfer.toggleImportRulesOnImport}
          />
          <SettingSwitch
            name="Import settings"
            label="Replace my settings"
            checked={transfer.importSettingsOnImport}
            onToggle={transfer.toggleImportSettingsOnImport}
          />
          <button
            type="button"
            className={styles.primaryBtn}
            onClick={() => void transfer.handleImportSnapshot()}
          >
            Import Snapshot
          </button>
        </div>
      </div>
    </>
  );
}
