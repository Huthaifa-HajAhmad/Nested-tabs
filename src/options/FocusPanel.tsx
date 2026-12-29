import type { FocusSettings, PartialPreferences, WindowTreeSnapshot } from '../core/types';
import { GROUP_COLOR_VARS } from '../ui/group-colors';
import styles from './OptionsApp.module.css';

interface FocusPanelProps {
  focus: FocusSettings;
  windows: WindowTreeSnapshot[];
  updatePrefs: (patch: PartialPreferences) => void;
  onApplyFocusNow: () => void;
  onToggleKeepOpen: (groupNodeId: string, keepOpen: boolean) => void;
}

export function FocusPanel({
  focus,
  windows,
  updatePrefs,
  onApplyFocusNow,
  onToggleKeepOpen,
}: FocusPanelProps) {
  const liveGroupNodeIds = new Set(windows.flatMap((w) => w.groups.map((g) => g.nodeId)));
  const livePins = focus.keepOpenGroupIds.filter((id) => liveGroupNodeIds.has(id));
  const staleCount = focus.keepOpenGroupIds.length - livePins.length;

  return (
    <section
      id="studio-panel-focus"
      tabIndex={-1}
      className={styles.card}
      role="tabpanel"
      aria-labelledby="studio-tab-focus"
    >
      <div>
        <h1 className={styles.title}>Focus Mode</h1>
        <p className={styles.subtitle}>
          Automatically collapse unfocused native Chrome tab groups on tab-group switches while
          staying non-fighting when you manually peek a group open.
        </p>
      </div>

      <div className={styles.fieldRow}>
        <div className={styles.fieldLabel}>
          <strong>Focus Mode</strong>
          <span>Collapse unfocused unpinned mutable groups when switching active groups</span>
        </div>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <div className={styles.seg} role="group" aria-label="Focus Mode">
            <button
              type="button"
              className={`${styles.segBtn} ${focus.enabled ? styles.segBtnActive : ''}`}
              aria-pressed={focus.enabled}
              onClick={() => updatePrefs({ focus: { enabled: true } })}
            >
              On
            </button>
            <button
              type="button"
              className={`${styles.segBtn} ${!focus.enabled ? styles.segBtnActive : ''}`}
              aria-pressed={!focus.enabled}
              onClick={() => updatePrefs({ focus: { enabled: false } })}
            >
              Off
            </button>
          </div>
          <button type="button" className={styles.actionBtn} onClick={onApplyFocusNow}>
            Apply Focus Now
          </button>
        </div>
      </div>

      <div className={styles.safetyBox}>
        <strong>Safety Protections</strong>
        <span>
          Always skips <code>TabGroup.shared</code> collaborative groups, groups containing any
          Chrome Split View tab, and pinned tab activations.
        </span>
      </div>

      <div className={styles.subSection}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
          }}
        >
          <h2 className={styles.subTitle}>Keep Open Group Pins</h2>
          {staleCount > 0 && (
            <button
              type="button"
              className={styles.smallBtn}
              onClick={() => updatePrefs({ focus: { keepOpenGroupIds: livePins } })}
            >
              Clear stale pins ({staleCount})
            </button>
          )}
        </div>
        {windows.length === 0 || windows.every((w) => w.groups.length === 0) ? (
          <p className={styles.subtitle}>No open Chrome tab groups found.</p>
        ) : (
          <div className={styles.keepOpenList}>
            {windows.flatMap((win, wIdx) =>
              win.groups.map((grp) => {
                const isPinned = focus.keepOpenGroupIds.includes(grp.nodeId);
                const labelName = grp.title || 'Untitled group';
                return (
                  <div key={grp.nodeId} className={styles.keepOpenRow}>
                    <div className={styles.keepOpenMeta}>
                      <span
                        className={styles.groupDot}
                        style={{ background: GROUP_COLOR_VARS[grp.color] }}
                        aria-hidden="true"
                      />
                      <strong>{labelName}</strong>
                      {windows.length > 1 && <span className={styles.phaseTag}>W{wIdx + 1}</span>}
                    </div>
                    {grp.shared ? (
                      <span className={styles.phaseTag}>Protected (Shared)</span>
                    ) : (
                      <button
                        type="button"
                        className={`${styles.segBtn} ${isPinned ? styles.segBtnActive : styles.actionBtn}`}
                        aria-pressed={isPinned}
                        aria-label={
                          isPinned
                            ? `Unpin Keep Open for ${labelName}`
                            : `Keep ${labelName} open in Focus Mode`
                        }
                        onClick={() => onToggleKeepOpen(grp.nodeId, !isPinned)}
                      >
                        {isPinned ? 'Pinned Open' : 'Keep Open'}
                      </button>
                    )}
                  </div>
                );
              }),
            )}
          </div>
        )}
      </div>
    </section>
  );
}
