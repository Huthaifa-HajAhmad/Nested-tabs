import { useMemo, useState } from 'react';
import { DEFAULT_PREFERENCES } from '../core/schemas';
import { countTabsInWindow } from '../core/tree';
import type { PartialPreferences, TabNode } from '../core/types';
import { useWorkspaceStore, type WorkspaceClientStore } from '../ui/client-store';
import { useDocumentTheme } from '../ui/useDocumentTheme';
import { useRecoveryActions } from '../ui/useRecoveryActions';
import { AppearancePanel } from './AppearancePanel';
import { collectTabsInNodes } from './collect-tabs';
import { DecisionControlPanel } from './DecisionControlPanel';
import { FocusPanel } from './FocusPanel';
import styles from './OptionsApp.module.css';
import { RulesPanel } from './RulesPanel';
import { SimulatorPanel } from './SimulatorPanel';
import { SnapshotsPanel } from './SnapshotsPanel';
import type { StudioTabId } from './studio-tabs';
import { StudioNavigation } from './StudioNavigation';
import { TreePanel } from './TreePanel';
import { useDecisionActions } from './useDecisionActions';
import { useGroupingRules } from './useGroupingRules';
import { useSessionDiagnostics } from './useSessionDiagnostics';
import { useSimulator } from './useSimulator';
import { useSnapshotTransfer } from './useSnapshotTransfer';
import { WelcomePanel } from './WelcomePanel';

export interface OptionsAppProps {
  store: WorkspaceClientStore;
}

export function OptionsApp({ store }: OptionsAppProps) {
  const { state, connectionState, lastError } = useWorkspaceStore(store);
  const [activeTab, setActiveTab] = useState<StudioTabId>('appearance');
  const [showWelcome, setShowWelcome] = useState(() => window.location.hash === '#welcome');

  const preferences = state?.preferences ?? DEFAULT_PREFERENCES;
  const { appearance, behavior, focus, grouping, lifecycle } = preferences;
  const windows = useMemo(() => state?.windows ?? [], [state?.windows]);
  const groupingRules = useMemo(() => state?.groupingRules ?? [], [state?.groupingRules]);
  const pendingSuggestions = state?.suggestions ?? [];
  const rulePromotions = state?.rulePromotions ?? [];
  const lockedTabNodeIds = state?.lockedTabNodeIds ?? [];

  useDocumentTheme(appearance.theme);
  const recovery = useRecoveryActions(store);
  const diagnostics = useSessionDiagnostics(store, activeTab === 'tree');
  const rules = useGroupingRules(store, groupingRules);
  const decisionActions = useDecisionActions(store);
  const simulator = useSimulator(store, windows);
  const snapshotTransfer = useSnapshotTransfer(store);

  const allTabsByNodeId = useMemo(() => {
    const map = new Map<string, TabNode>();
    for (const win of windows) {
      const list: TabNode[] = [];
      for (const grp of win.groups) collectTabsInNodes(grp.children, list);
      collectTabsInNodes(win.ungrouped, list);
      for (const tab of list) map.set(tab.nodeId, tab);
    }
    return map;
  }, [windows]);

  const autoRecoverySnapshots = useMemo(
    () => (state?.recoverySnapshots ?? []).filter((s) => s.reason === 'ambiguous_restart'),
    [state?.recoverySnapshots],
  );

  const totalTabs = useMemo(
    () => windows.reduce((acc, win) => acc + countTabsInWindow(win), 0),
    [windows],
  );

  function updatePrefs(patch: PartialPreferences) {
    void store.sendCommand({ type: 'updatePreferences', patch });
  }

  function closeWelcome() {
    window.history.replaceState(null, '', window.location.pathname);
    setShowWelcome(false);
  }

  return (
    <div
      className={styles.shell}
      data-theme={appearance.theme === 'auto' ? undefined : appearance.theme}
    >
      <a href={`#studio-panel-${activeTab}`} className={styles.skipLink}>
        Skip to active panel
      </a>
      <header className={styles.header}>
        <div className={styles.brand}>
          <span className={styles.mark} aria-hidden="true">
            NT
          </span>
          <span>Nested Tabs — Options &amp; Decision Studio</span>
        </div>
        <span className={styles.badge}>
          v{store.getExtensionVersion()} ·{' '}
          {connectionState === 'connected' ? 'Worker live' : connectionState}
        </span>
      </header>

      <div className={styles.layout}>
        <StudioNavigation activeTab={activeTab} onSelect={setActiveTab} />

        <main className={styles.main}>
          {lastError && (
            <div className={styles.errorBanner} role="alert">
              <span>{lastError}</span>
              <button
                type="button"
                className={styles.dismissBtn}
                aria-label="Dismiss error"
                onClick={() => store.clearError()}
              >
                Dismiss
              </button>
            </div>
          )}

          {showWelcome && (
            <WelcomePanel
              onClose={closeWelcome}
              onShowSnapshots={() => {
                closeWelcome();
                setActiveTab('snapshots');
              }}
            />
          )}

          {activeTab === 'appearance' && (
            <AppearancePanel appearance={appearance} updatePrefs={updatePrefs} />
          )}

          {activeTab === 'tree' && (
            <TreePanel
              behavior={behavior}
              updatePrefs={updatePrefs}
              revision={state?.revision ?? 0}
              windowCount={windows.length}
              totalTabs={totalTabs}
              autoRecoverySnapshots={autoRecoverySnapshots}
              recovery={recovery}
              diagnostics={diagnostics}
            />
          )}

          {activeTab === 'focus' && (
            <FocusPanel
              focus={focus}
              windows={windows}
              updatePrefs={updatePrefs}
              onApplyFocusNow={() => void store.sendCommand({ type: 'applyFocusMode' })}
              onToggleKeepOpen={(groupNodeId, keepOpen) =>
                void store.sendCommand({ type: 'toggleGroupKeepOpen', groupNodeId, keepOpen })
              }
            />
          )}

          {activeTab === 'rules' && <RulesPanel rules={rules} />}

          {activeTab === 'control' && (
            <DecisionControlPanel
              grouping={grouping}
              lifecycle={lifecycle}
              updatePrefs={updatePrefs}
              pendingSuggestions={pendingSuggestions}
              rulePromotions={rulePromotions}
              lockedTabNodeIds={lockedTabNodeIds}
              allTabsByNodeId={allTabsByNodeId}
              decisionActions={decisionActions}
            />
          )}

          {activeTab === 'simulator' && <SimulatorPanel windows={windows} simulator={simulator} />}

          {activeTab === 'snapshots' && (
            <SnapshotsPanel
              snapshots={state?.recoverySnapshots ?? []}
              settings={preferences.snapshots}
              updatePrefs={updatePrefs}
              recovery={recovery}
              transfer={snapshotTransfer}
            />
          )}
        </main>
      </div>
    </div>
  );
}
