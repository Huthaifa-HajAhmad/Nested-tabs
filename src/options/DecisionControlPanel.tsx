import { DEFAULT_PREFERENCES } from '../core/schemas';
import type {
  AssistedSuggestion,
  GroupingSettings,
  PartialPreferences,
  Preferences,
  RulePromotionCandidate,
  TabNode,
} from '../core/types';
import { LifecycleControls } from './LifecycleControls';
import { LockedTabs } from './LockedTabs';
import styles from './OptionsApp.module.css';
import { PromotionList } from './PromotionList';
import { SignalReference } from './SignalReference';
import { SuggestionList } from './SuggestionList';
import type { useDecisionActions } from './useDecisionActions';

interface DecisionControlPanelProps {
  grouping: GroupingSettings;
  lifecycle: Preferences['lifecycle'];
  updatePrefs: (patch: PartialPreferences) => void;
  pendingSuggestions: AssistedSuggestion[];
  rulePromotions: RulePromotionCandidate[];
  lockedTabNodeIds: string[];
  allTabsByNodeId: Map<string, TabNode>;
  decisionActions: ReturnType<typeof useDecisionActions>;
}

export function DecisionControlPanel({
  grouping,
  lifecycle,
  updatePrefs,
  pendingSuggestions,
  rulePromotions,
  lockedTabNodeIds,
  allTabsByNodeId,
  decisionActions,
}: DecisionControlPanelProps) {
  return (
    <section
      id="studio-panel-control"
      tabIndex={-1}
      className={styles.card}
      role="tabpanel"
      aria-labelledby="studio-tab-control"
    >
      <div>
        <h1 className={styles.title}>Decision Control</h1>
        <p className={styles.subtitle}>
          Transparent deterministic zero-AI scoring (0–100) and runner-up margin gating. Assisted
          mode shows explainable cards and never moves tabs without approval.
        </p>
      </div>

      <div className={styles.modeGrid} role="group" aria-label="Grouping automation mode">
        <button
          type="button"
          className={`${styles.modeCard} ${grouping.mode === 'manual' ? styles.modeCardActive : ''}`}
          aria-pressed={grouping.mode === 'manual'}
          onClick={() => updatePrefs({ grouping: { mode: 'manual' } })}
        >
          <strong>Manual Only</strong>
          <span>Pure tree &amp; Focus Mode. Rules run on explicit command.</span>
        </button>
        <button
          type="button"
          className={`${styles.modeCard} ${grouping.mode === 'assisted' ? styles.modeCardActive : ''}`}
          aria-pressed={grouping.mode === 'assisted'}
          onClick={() => updatePrefs({ grouping: { mode: 'assisted' } })}
        >
          <strong>Assisted (Recommended)</strong>
          <span>Shows explainable suggestion cards; never moves tabs silently.</span>
        </button>
        <button
          type="button"
          className={`${styles.modeCard} ${grouping.mode === 'auto' ? styles.modeCardActive : ''}`}
          aria-pressed={grouping.mode === 'auto'}
          onClick={() => updatePrefs({ grouping: { mode: 'auto' } })}
        >
          <strong>Smart Auto (New Only)</strong>
          <span>
            Opt-in auto-grouping for new ungrouped background tabs only. Undo or manual drag locks
            the tab out.
          </span>
        </button>
      </div>

      <div className={styles.subSection}>
        <div className={styles.sliderRow}>
          <div className={styles.sliderHead}>
            <label htmlFor="nt-gate-auto">Auto-assign score gate</label>
            <span>{grouping.autoThreshold}</span>
          </div>
          <input
            id="nt-gate-auto"
            type="range"
            min={55}
            max={95}
            step={1}
            value={grouping.autoThreshold}
            onChange={(e) => updatePrefs({ grouping: { autoThreshold: Number(e.target.value) } })}
          />
        </div>
        <div className={styles.sliderRow}>
          <div className={styles.sliderHead}>
            <label htmlFor="nt-gate-margin">Minimum margin vs runner-up</label>
            <span>{grouping.minMargin}</span>
          </div>
          <input
            id="nt-gate-margin"
            type="range"
            min={5}
            max={40}
            step={1}
            value={grouping.minMargin}
            onChange={(e) => updatePrefs({ grouping: { minMargin: Number(e.target.value) } })}
          />
        </div>
        <div className={styles.sliderRow}>
          <div className={styles.sliderHead}>
            <label htmlFor="nt-gate-suggest">Assisted suggestion gate</label>
            <span>
              {grouping.suggestThreshold}
              {grouping.autoThreshold < 70 ? ` (capped by Auto ${grouping.autoThreshold})` : ''}
            </span>
          </div>
          <input
            id="nt-gate-suggest"
            type="range"
            min={20}
            max={Math.min(70, grouping.autoThreshold)}
            step={1}
            value={grouping.suggestThreshold}
            onChange={(e) =>
              updatePrefs({ grouping: { suggestThreshold: Number(e.target.value) } })
            }
          />
        </div>
        <div className={styles.sliderRow}>
          <div className={styles.sliderHead}>
            <label htmlFor="nt-settle-debounce">Navigation settle debounce</label>
            <span>{grouping.settleDebounceMs} ms</span>
          </div>
          <input
            id="nt-settle-debounce"
            type="range"
            min={250}
            max={2000}
            step={50}
            value={grouping.settleDebounceMs}
            onChange={(e) =>
              updatePrefs({ grouping: { settleDebounceMs: Number(e.target.value) } })
            }
          />
        </div>
        <div className={styles.snapSwitchGroup}>
          <button
            type="button"
            role="switch"
            aria-checked={grouping.rulePromotionPrompts}
            aria-label="Enable rule promotion prompts"
            className={`${styles.switchBtn} ${grouping.rulePromotionPrompts ? styles.switchOn : ''}`}
            onClick={() =>
              updatePrefs({
                grouping: { rulePromotionPrompts: !grouping.rulePromotionPrompts },
              })
            }
          >
            <span className={styles.switchThumb} />
          </button>
          <span className={styles.snapSwitchLabel}>
            Suggest rule promotion after repeated explicit feedback
          </span>
        </div>
        <div>
          <button
            type="button"
            className={styles.smallBtn}
            onClick={() =>
              updatePrefs({
                grouping: {
                  autoThreshold: DEFAULT_PREFERENCES.grouping.autoThreshold,
                  minMargin: DEFAULT_PREFERENCES.grouping.minMargin,
                  suggestThreshold: DEFAULT_PREFERENCES.grouping.suggestThreshold,
                  settleDebounceMs: DEFAULT_PREFERENCES.grouping.settleDebounceMs,
                  rulePromotionPrompts: DEFAULT_PREFERENCES.grouping.rulePromotionPrompts,
                },
              })
            }
          >
            Reset thresholds
          </button>
        </div>
      </div>

      <LifecycleControls
        lifecycle={lifecycle}
        updatePrefs={updatePrefs}
        lifecycleStatus={decisionActions.lifecycleStatus}
        onDiscardIdleTabsNow={decisionActions.discardIdleTabsNow}
      />

      <SignalReference />

      <SuggestionList
        suggestions={pendingSuggestions}
        busySuggestionId={decisionActions.busySuggestionId}
        onAccept={decisionActions.acceptSuggestion}
        onDismiss={decisionActions.dismissSuggestion}
      />

      <PromotionList
        promotions={rulePromotions}
        busyPromotionId={decisionActions.busyPromotionId}
        onPromote={decisionActions.promoteRule}
        onDismiss={decisionActions.dismissPromotion}
      />

      <LockedTabs
        lockedTabNodeIds={lockedTabNodeIds}
        allTabsByNodeId={allTabsByNodeId}
        onUnlock={decisionActions.unlockTab}
      />
    </section>
  );
}
