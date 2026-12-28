import { type CSSProperties, type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_PREFERENCES } from '../core/schemas';
import { countTabsInWindow } from '../core/tree';
import type {
  ActiveRowStyle,
  CloseParentPolicy,
  PartialPreferences,
  RowActionMode,
  ThemePreference,
} from '../core/types';
import { useWorkspaceStore, type WorkspaceClientStore } from '../ui/client-store';
import { DENSITY_CONFIG, DENSITY_OPTIONS } from '../ui/density';
import styles from './OptionsApp.module.css';

export interface OptionsAppProps {
  store: WorkspaceClientStore;
}

type StudioTabId =
  | 'appearance'
  | 'tree'
  | 'focus'
  | 'rules'
  | 'control'
  | 'simulator'
  | 'snapshots';

const STUDIO_TABS: Array<{ id: StudioTabId; label: string; phase?: string; description?: string }> = [
  { id: 'appearance', label: 'Appearance' },
  { id: 'tree', label: 'Tree & Worker' },
  {
    id: 'focus',
    label: 'Focus Mode',
    phase: 'v0.4',
    description:
      'Auto-collapse unfocused native tab groups while preserving Keep Open pins and protecting shared/split-view groups.',
  },
  {
    id: 'rules',
    label: 'Grouping Rules',
    phase: 'v0.4',
    description:
      'Ordered deterministic rules compiled with tldts private suffixes, exact/suffix hosts, path prefixes, and conflict detection.',
  },
  {
    id: 'control',
    label: 'Decision Control',
    phase: 'v1.1',
    description:
      'Zero-AI 0–100 score & margin gating (Auto >= 75 / +20 margin, Assisted >= 45, No Action < 45) with manual-override locks.',
  },
  {
    id: 'simulator',
    label: 'Simulator',
    phase: 'v1.2',
    description:
      'Paste any URL and opener context to inspect rule hits, signal weights, OAuth transit filtering, and final placement.',
  },
  {
    id: 'snapshots',
    label: 'Snapshots',
    phase: 'v1.0',
    description:
      'IndexedDB workspace snapshots and JSON export/import with optional query-parameter scrubbing for privacy.',
  },
];

export function OptionsApp({ store }: OptionsAppProps) {
  const { state, connectionState, lastError } = useWorkspaceStore(store);
  const [activeTab, setActiveTab] = useState<StudioTabId>('appearance');
  const [busySnapshotId, setBusySnapshotId] = useState<string | null>(null);
  const tabRefs = useRef(new Map<StudioTabId, HTMLButtonElement>());

  const preferences = state?.preferences ?? DEFAULT_PREFERENCES;
  const { appearance, behavior } = preferences;
  const densityMeta = DENSITY_CONFIG[appearance.density];

  useEffect(() => {
    const rootEl = document.documentElement;
    if (appearance.theme === 'auto') {
      delete rootEl.dataset.theme;
    } else {
      rootEl.dataset.theme = appearance.theme;
    }
  }, [appearance.theme]);

  const totalTabs = useMemo(() => {
    if (!state) return 0;
    return state.windows.reduce((acc, win) => acc + countTabsInWindow(win), 0);
  }, [state]);

  function updatePrefs(patch: PartialPreferences) {
    void store.sendCommand({ type: 'updatePreferences', patch });
  }

  async function runSnapshotCommand(
    snapshotId: string,
    command:
      | { type: 'restoreRecoverySnapshot'; snapshotId: string }
      | { type: 'dismissRecoverySnapshot'; snapshotId: string },
  ) {
    if (busySnapshotId !== null) return;
    setBusySnapshotId(snapshotId);
    try {
      await store.sendCommand(command);
    } finally {
      setBusySnapshotId(null);
    }
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIdx = -1;
    if (event.key === 'ArrowDown') {
      nextIdx = (index + 1) % STUDIO_TABS.length;
    } else if (event.key === 'ArrowUp') {
      nextIdx = (index - 1 + STUDIO_TABS.length) % STUDIO_TABS.length;
    } else if (event.key === 'Home') {
      nextIdx = 0;
    } else if (event.key === 'End') {
      nextIdx = STUDIO_TABS.length - 1;
    }
    if (nextIdx >= 0) {
      event.preventDefault();
      const targetTab = STUDIO_TABS[nextIdx]!;
      setActiveTab(targetTab.id);
      tabRefs.current.get(targetTab.id)?.focus();
    }
  }

  const previewStyle = {
    '--nt-row-h': `${densityMeta.rowH}px`,
    '--nt-indent': `${densityMeta.indent}px`,
    '--nt-font-size': densityMeta.fontSize,
  } as CSSProperties;

  const roadmapTab = STUDIO_TABS.find((t) => t.id === activeTab && t.phase);

  return (
    <div
      className={styles.shell}
      data-theme={appearance.theme === 'auto' ? undefined : appearance.theme}
    >
      <header className={styles.header}>
        <div className={styles.brand}>
          <span className={styles.mark} aria-hidden="true">
            NT
          </span>
          <span>Nested Tabs — Options &amp; Decision Studio</span>
        </div>
        <span className={styles.badge}>
          v0.3 · {connectionState === 'connected' ? 'Worker live' : connectionState}
        </span>
      </header>

      <div className={styles.layout}>
        <nav
          className={styles.nav}
          role="tablist"
          aria-orientation="vertical"
          aria-label="Decision Studio sections"
        >
          {STUDIO_TABS.map((tab, idx) => {
            const isSelected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  if (el) tabRefs.current.set(tab.id, el);
                  else tabRefs.current.delete(tab.id);
                }}
                id={`studio-tab-${tab.id}`}
                type="button"
                role="tab"
                tabIndex={isSelected ? 0 : -1}
                aria-selected={isSelected}
                aria-controls={`studio-panel-${tab.id}`}
                className={`${styles.navTab} ${isSelected ? styles.navTabActive : ''}`}
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
              >
                <span>{tab.label}</span>
                {tab.phase && <span className={styles.phaseTag}>{tab.phase}</span>}
              </button>
            );
          })}
        </nav>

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

          {activeTab === 'appearance' && (
            <section
              id="studio-panel-appearance"
              className={styles.card}
              role="tabpanel"
              aria-labelledby="studio-tab-appearance"
            >
              <div>
                <h1 className={styles.title}>Appearance</h1>
                <p className={styles.subtitle}>
                  Preferences sync instantly to the Toolbar Popup over the revisioned Service Worker
                  port and persist in chrome.storage.local.
                </p>
              </div>

              <div className={styles.fieldRow}>
                <div className={styles.fieldLabel}>
                  <strong>Row Density</strong>
                  <span>Height and indentation step for virtualized tree rows</span>
                </div>
                <div className={styles.seg} role="group" aria-label="Row density">
                  {DENSITY_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={`${styles.segBtn} ${appearance.density === opt.value ? styles.segBtnActive : ''}`}
                      aria-pressed={appearance.density === opt.value}
                      onClick={() => updatePrefs({ appearance: { density: opt.value } })}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className={styles.fieldRow}>
                <div className={styles.fieldLabel}>
                  <strong>Tree Connectors</strong>
                  <span>Show subtle vertical hierarchy guide lines</span>
                </div>
                <div className={styles.seg} role="group" aria-label="Tree connectors">
                  {([true, false] as const).map((show) => (
                    <button
                      key={String(show)}
                      type="button"
                      className={`${styles.segBtn} ${appearance.showConnectors === show ? styles.segBtnActive : ''}`}
                      aria-pressed={appearance.showConnectors === show}
                      onClick={() => updatePrefs({ appearance: { showConnectors: show } })}
                    >
                      {show ? 'On' : 'Off'}
                    </button>
                  ))}
                </div>
              </div>

              <div className={styles.fieldRow}>
                <div className={styles.fieldLabel}>
                  <strong>Row Actions</strong>
                  <span>Show tab close action on hover or always</span>
                </div>
                <div className={styles.seg} role="group" aria-label="Row actions">
                  {(['hover', 'always'] as RowActionMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      className={`${styles.segBtn} ${appearance.rowActions === mode ? styles.segBtnActive : ''}`}
                      aria-pressed={appearance.rowActions === mode}
                      onClick={() => updatePrefs({ appearance: { rowActions: mode } })}
                    >
                      {mode === 'hover' ? 'Hover' : 'Always'}
                    </button>
                  ))}
                </div>
              </div>

              <div className={styles.fieldRow}>
                <div className={styles.fieldLabel}>
                  <strong>Active Row Style</strong>
                  <span>Highlight active tab with a soft pill or left accent bar</span>
                </div>
                <div className={styles.seg} role="group" aria-label="Active row style">
                  {(['pill', 'accent-bar'] as ActiveRowStyle[]).map((style) => (
                    <button
                      key={style}
                      type="button"
                      className={`${styles.segBtn} ${appearance.activeRowStyle === style ? styles.segBtnActive : ''}`}
                      aria-pressed={appearance.activeRowStyle === style}
                      onClick={() => updatePrefs({ appearance: { activeRowStyle: style } })}
                    >
                      {style === 'pill' ? 'Pill' : 'Accent Bar'}
                    </button>
                  ))}
                </div>
              </div>

              <div className={styles.fieldRow}>
                <div className={styles.fieldLabel}>
                  <strong>Theme</strong>
                  <span>Follow browser color scheme or override explicitly</span>
                </div>
                <div className={styles.seg} role="group" aria-label="Theme">
                  {(['auto', 'dark', 'light'] as ThemePreference[]).map((theme) => (
                    <button
                      key={theme}
                      type="button"
                      className={`${styles.segBtn} ${appearance.theme === theme ? styles.segBtnActive : ''}`}
                      aria-pressed={appearance.theme === theme}
                      onClick={() => updatePrefs({ appearance: { theme } })}
                    >
                      {theme.charAt(0).toUpperCase() + theme.slice(1)}
                    </button>
                  ))}
                </div>
              </div>

              <div className={styles.previewBox} style={previewStyle} aria-label="Live row preview">
                <div className={styles.previewRow}>
                  <span style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--nt-grp-cyan)' }} />
                  <strong>Research</strong>
                </div>
                <div
                  className={`${styles.previewRow} ${styles.previewRowActive} ${
                    appearance.activeRowStyle === 'accent-bar' ? styles.previewRowBar : ''
                  }`}
                >
                  {appearance.showConnectors && <span className={styles.guide} aria-hidden="true" />}
                  <span>Active nested tab ({densityMeta.label})</span>
                </div>
                <div className={styles.previewRow}>
                  {appearance.showConnectors && <span className={styles.guide} aria-hidden="true" />}
                  <span style={{ color: 'var(--nt-muted-fg)' }}>Sibling reference tab</span>
                </div>
              </div>
            </section>
          )}

          {activeTab === 'tree' && (
            <section
              id="studio-panel-tree"
              className={styles.card}
              role="tabpanel"
              aria-labelledby="studio-tab-tree"
            >
              <div>
                <h1 className={styles.title}>Tree &amp; Worker</h1>
                <p className={styles.subtitle}>
                  Single authoritative virtual tree inside native Chrome groups, owned by the MV3
                  Service Worker with zero content scripts, LIS minimal strip projection, and a
                  durable 100-op / 7-day IndexedDB Undo/Redo journal.
                </p>
              </div>

              <div className={styles.fieldRow}>
                <div className={styles.fieldLabel}>
                  <strong>Close Parent Policy</strong>
                  <span>Default behavior when closing a tab with nested descendants</span>
                </div>
                <div className={styles.seg} role="group" aria-label="Close parent policy">
                  {([
                    { value: 'promote', label: 'Promote Children' },
                    { value: 'close-subtree', label: 'Close Entire Subtree' },
                  ] as Array<{ value: CloseParentPolicy; label: string }>).map((opt) => (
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
                  {([
                    { value: true, label: 'Nest under opener' },
                    { value: false, label: 'Flat' },
                  ] as Array<{ value: boolean; label: string }>).map((opt) => (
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

              {(state?.recoverySnapshots?.length ?? 0) > 0 && (
                <div className={styles.fieldRow}>
                  <div className={styles.fieldLabel}>
                    <strong>Recoverable Restart Snapshots</strong>
                    <span>
                      Saved when duplicate URLs could not be unambiguously matched after restart.
                      Restore recreates grouped and ungrouped tabs and virtual folders into the
                      focused window without duplicating pinned tabs.
                    </span>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {state!.recoverySnapshots!.map((snap, idx) => (
                      <div key={snap.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontSize: 12 }}>
                          {snap.tabCount} tabs · {snap.folderCount} folders
                        </span>
                        <button
                          type="button"
                          className={styles.segBtn}
                          aria-label={`Restore snapshot ${idx + 1} (${snap.tabCount} tabs, ${snap.folderCount} folders)`}
                          disabled={busySnapshotId !== null}
                          onClick={() =>
                            void runSnapshotCommand(snap.id, {
                              type: 'restoreRecoverySnapshot',
                              snapshotId: snap.id,
                            })
                          }
                        >
                          Restore
                        </button>
                        <button
                          type="button"
                          className={styles.segBtn}
                          aria-label={`Dismiss snapshot ${idx + 1}`}
                          disabled={busySnapshotId !== null}
                          onClick={() =>
                            void runSnapshotCommand(snap.id, {
                              type: 'dismissRecoverySnapshot',
                              snapshotId: snap.id,
                            })
                          }
                        >
                          Dismiss
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className={styles.metricsGrid}>
                <div className={styles.metricCard}>
                  <span className={styles.metricValue}>{state?.revision ?? 0}</span>
                  <span className={styles.metricLabel}>State Revision</span>
                </div>
                <div className={styles.metricCard}>
                  <span className={styles.metricValue}>{state?.windows.length ?? 0}</span>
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
            </section>
          )}

          {roadmapTab && (
            <section
              id={`studio-panel-${roadmapTab.id}`}
              className={styles.card}
              role="tabpanel"
              aria-labelledby={`studio-tab-${roadmapTab.id}`}
            >
              <div>
                <h1 className={styles.title}>
                  {roadmapTab.label}{' '}
                  <span className={styles.phaseTag}>Planned for {roadmapTab.phase}</span>
                </h1>
                <p className={styles.subtitle}>{roadmapTab.description}</p>
              </div>
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
