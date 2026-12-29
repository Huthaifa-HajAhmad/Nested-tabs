import type { PartialPreferences, Preferences } from '../core/types';
import styles from './OptionsApp.module.css';

interface LifecycleControlsProps {
  lifecycle: Preferences['lifecycle'];
  updatePrefs: (patch: PartialPreferences) => void;
  lifecycleStatus: string | null;
  onDiscardIdleTabsNow: () => void;
}

export function LifecycleControls({
  lifecycle,
  updatePrefs,
  lifecycleStatus,
  onDiscardIdleTabsNow,
}: LifecycleControlsProps) {
  return (
    <div className={styles.subSection}>
      <h2 className={styles.subTitle}>Tab Lifecycle &amp; Duplicate Hygiene</h2>
      <div className={styles.lifecycleGrid}>
        <div className={styles.snapSwitchGroup}>
          <button
            type="button"
            role="switch"
            aria-checked={lifecycle.idleDiscardEnabled}
            aria-label="Enable idle tab discard"
            className={`${styles.switchBtn} ${lifecycle.idleDiscardEnabled ? styles.switchOn : ''}`}
            onClick={() =>
              updatePrefs({
                lifecycle: { idleDiscardEnabled: !lifecycle.idleDiscardEnabled },
              })
            }
          >
            <span className={styles.switchThumb} />
          </button>
          <span className={styles.snapSwitchLabel}>
            Opt-in periodic idle tabs.discard() (never discards active, pinned, audible, shared, or
            Split View tabs)
          </span>
        </div>
        <div className={styles.sliderRow}>
          <div className={styles.sliderHead}>
            <label htmlFor="nt-idle-minutes">Idle discard threshold</label>
            <span>{lifecycle.idleDiscardMinutes} min</span>
          </div>
          <input
            id="nt-idle-minutes"
            type="range"
            min={5}
            max={240}
            step={5}
            value={lifecycle.idleDiscardMinutes}
            onChange={(e) =>
              updatePrefs({
                lifecycle: { idleDiscardMinutes: Number(e.target.value) },
              })
            }
          />
        </div>
        <div className={styles.rowBtnGroup}>
          <button type="button" className={styles.smallBtn} onClick={onDiscardIdleTabsNow}>
            Discard idle tabs now
          </button>
          {lifecycleStatus && (
            <span className={styles.subtitle} role="status">
              {lifecycleStatus}
            </span>
          )}
        </div>
        <div className={styles.snapSwitchGroup}>
          <button
            type="button"
            role="switch"
            aria-checked={lifecycle.showDuplicateBadges}
            aria-label="Show duplicate URL badges"
            className={`${styles.switchBtn} ${lifecycle.showDuplicateBadges ? styles.switchOn : ''}`}
            onClick={() =>
              updatePrefs({
                lifecycle: { showDuplicateBadges: !lifecycle.showDuplicateBadges },
              })
            }
          >
            <span className={styles.switchThumb} />
          </button>
          <span className={styles.snapSwitchLabel}>
            Show canonical duplicate URL badges (dup ×N) in Popup
          </span>
        </div>
      </div>
    </div>
  );
}
