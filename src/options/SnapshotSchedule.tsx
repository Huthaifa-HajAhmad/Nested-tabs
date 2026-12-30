import type { PartialPreferences, Preferences } from '../core/types';
import styles from './OptionsApp.module.css';
import { SettingSwitch } from './SettingSwitch';

const INTERVALS = [
  { hours: 6, label: 'every 6 hours' },
  { hours: 12, label: 'every 12 hours' },
  { hours: 24, label: 'every day' },
  { hours: 168, label: 'every week' },
];

interface SnapshotScheduleProps {
  settings: Preferences['snapshots'];
  updatePrefs: (patch: PartialPreferences) => void;
}

export function SnapshotSchedule({ settings, updatePrefs }: SnapshotScheduleProps) {
  const { scheduleEnabled, intervalHours } = settings;
  return (
    <div className={styles.subSection}>
      <h2 className={styles.subTitle}>Automatic Snapshots</h2>
      <div className={styles.snapControlsRow}>
        <SettingSwitch
          name="Save snapshots automatically"
          label="Keep the 7 newest automatic snapshots on this computer"
          checked={scheduleEnabled}
          onToggle={() => updatePrefs({ snapshots: { scheduleEnabled: !scheduleEnabled } })}
        />
        <div className={styles.formField}>
          <label htmlFor="nt-snapshot-interval">Save a snapshot</label>
          <select
            id="nt-snapshot-interval"
            className={styles.selectInput}
            disabled={!scheduleEnabled}
            value={intervalHours}
            onChange={(e) => updatePrefs({ snapshots: { intervalHours: Number(e.target.value) } })}
          >
            {!INTERVALS.some((i) => i.hours === intervalHours) && (
              <option value={intervalHours}>every {intervalHours} hours</option>
            )}
            {INTERVALS.map(({ hours, label }) => (
              <option key={hours} value={hours}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </div>
    </div>
  );
}
