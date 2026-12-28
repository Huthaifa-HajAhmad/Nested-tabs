import {
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  analyzeRuleDiagnostics,
  compileGroupingRules,
  evaluateUrlAgainstRules,
  parseRuleTargetInput,
  sortGroupingRules,
  TRANSIT_HOSTS,
} from '../core/rules';
import { DEFAULT_PREFERENCES } from '../core/schemas';
import { MAX_IMPORT_JSON_BYTES } from '../core/snapshots';
import { countTabsInWindow } from '../core/tree';
import type {
  ActiveRowStyle,
  CloseParentPolicy,
  PartialPreferences,
  RowActionMode,
  TabGroupColor,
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

const GROUP_COLORS: TabGroupColor[] = [
  'grey',
  'blue',
  'red',
  'yellow',
  'green',
  'pink',
  'purple',
  'cyan',
  'orange',
];

const GROUP_COLOR_VARS: Record<TabGroupColor, string> = {
  grey: 'var(--nt-grp-grey)',
  blue: 'var(--nt-grp-blue)',
  red: 'var(--nt-grp-red)',
  yellow: 'var(--nt-grp-yellow)',
  green: 'var(--nt-grp-green)',
  pink: 'var(--nt-grp-pink)',
  purple: 'var(--nt-grp-purple)',
  cyan: 'var(--nt-grp-cyan)',
  orange: 'var(--nt-grp-orange)',
};

const STUDIO_TABS: Array<{ id: StudioTabId; label: string; phase?: string; description?: string }> = [
  { id: 'appearance', label: 'Appearance' },
  { id: 'tree', label: 'Tree & Worker' },
  { id: 'focus', label: 'Focus Mode' },
  { id: 'rules', label: 'Grouping Rules' },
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
  },
];

function triggerJsonDownload(filename: string, content: string) {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return;
  try {
    const blob = new Blob([content], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch {
    // Headless / jsdom fallback keeps JSON preview textarea populated
  }
}

export function OptionsApp({ store }: OptionsAppProps) {
  const { state, connectionState, lastError } = useWorkspaceStore(store);
  const [activeTab, setActiveTab] = useState<StudioTabId>('appearance');
  const [busySnapshotId, setBusySnapshotId] = useState<string | null>(null);
  const [rulePattern, setRulePattern] = useState('');
  const [ruleTarget, setRuleTarget] = useState('');
  const [ruleColor, setRuleColor] = useState<TabGroupColor>('blue');
  const [rulePriority, setRulePriority] = useState('');
  const [ruleFormError, setRuleFormError] = useState<string | null>(null);
  const [testUrl, setTestUrl] = useState('');
  const [applyStatus, setApplyStatus] = useState<string | null>(null);
  const [snapLabel, setSnapLabel] = useState('');
  const [scrubQueryParams, setScrubQueryParams] = useState(false);
  const [includeRulesOnExport, setIncludeRulesOnExport] = useState(true);
  const [exportedJson, setExportedJson] = useState('');
  const [importJsonText, setImportJsonText] = useState('');
  const [importRulesOnImport, setImportRulesOnImport] = useState(true);
  const [snapStatus, setSnapStatus] = useState<string | null>(null);
  const tabRefs = useRef(new Map<StudioTabId, HTMLButtonElement>());

  const preferences = state?.preferences ?? DEFAULT_PREFERENCES;
  const { appearance, behavior, focus } = preferences;
  const densityMeta = DENSITY_CONFIG[appearance.density];
  const groupingRules = state?.groupingRules ?? [];
  const autoRecoverySnapshots = useMemo(
    () => (state?.recoverySnapshots ?? []).filter((s) => s.reason === 'ambiguous_restart'),
    [state?.recoverySnapshots],
  );

  const sortedRules = useMemo(() => sortGroupingRules(groupingRules), [groupingRules]);

  const ruleDiagnostics = useMemo(() => analyzeRuleDiagnostics(sortedRules), [sortedRules]);
  const compiledEnabledRules = useMemo(() => compileGroupingRules(sortedRules), [sortedRules]);
  const testUrlEvaluation = useMemo(() => {
    if (!testUrl.trim()) return null;
    const res = evaluateUrlAgainstRules(testUrl, compiledEnabledRules);
    if (res.kind === 'match') {
      const idx = sortedRules.findIndex((r) => r.id === res.rule.id) + 1;
      const target = res.rule.folderTitle
        ? `${res.rule.groupTitle} › ${res.rule.folderTitle}`
        : res.rule.groupTitle;
      return { kind: 'match' as const, text: `Matches #${idx}: ${target}` };
    }
    if (res.kind === 'excluded') {
      return {
        kind: 'excluded' as const,
        text:
          res.reason === 'transit_host'
            ? 'Excluded (OAuth/SSO transit host)'
            : res.reason === 'protected_scheme'
              ? 'Excluded (protected browser scheme)'
              : 'Excluded (invalid URL)',
      };
    }
    return { kind: 'no_match' as const, text: 'No rule match (remains ungrouped)' };
  }, [testUrl, compiledEnabledRules, sortedRules]);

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

  async function handleAddRule(event: FormEvent) {
    event.preventDefault();
    const pattern = rulePattern.trim();
    if (!pattern) {
      setRuleFormError('Rule URL pattern is required.');
      return;
    }
    const parsedTarget = parseRuleTargetInput(ruleTarget);
    if (!parsedTarget.ok) {
      setRuleFormError(parsedTarget.message);
      return;
    }
    const parsedPriority = rulePriority.trim() ? Number(rulePriority.trim()) : undefined;
    if (
      parsedPriority !== undefined &&
      (!Number.isInteger(parsedPriority) || parsedPriority < 1 || parsedPriority > 9999)
    ) {
      setRuleFormError('Priority must be an integer between 1 and 9999.');
      return;
    }
    setRuleFormError(null);
    const res = await store.sendCommand({
      type: 'addGroupingRule',
      pattern,
      groupTitle: parsedTarget.groupTitle,
      ...(parsedTarget.folderTitle ? { folderTitle: parsedTarget.folderTitle } : {}),
      color: ruleColor,
      ...(parsedPriority !== undefined ? { priority: parsedPriority } : {}),
      enabled: true,
    });
    if (res.ok) {
      setRulePattern('');
      setRuleTarget('');
      setRulePriority('');
    }
  }

  function moveRule(idx: number, delta: -1 | 1) {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= sortedRules.length) return;
    const ids = sortedRules.map((r) => r.id);
    const [moved] = ids.splice(idx, 1);
    ids.splice(nextIdx, 0, moved!);
    void store.sendCommand({ type: 'reorderGroupingRules', orderedRuleIds: ids });
  }

  async function handleRunRules() {
    setApplyStatus(null);
    const res = await store.sendCommand({ type: 'applyGroupingRules', scope: 'ungrouped' });
    if (res.ok) {
      const count = res.affectedCount ?? 0;
      setApplyStatus(
        count === 0
          ? 'No ungrouped tabs matched active rules.'
          : `Grouped ${count} tab${count === 1 ? '' : 's'} (undoable from Popup).`,
      );
    }
  }

  async function handleSaveManualSnapshot() {
    setSnapStatus(null);
    const res = await store.sendCommand({
      type: 'createManualSnapshot',
      ...(snapLabel.trim() ? { label: snapLabel.trim() } : {}),
      scrubQueryParams,
    });
    if (res.ok) {
      setSnapLabel('');
      setSnapStatus(
        scrubQueryParams
          ? 'Saved privacy-scrubbed manual snapshot to IndexedDB.'
          : 'Saved manual snapshot to IndexedDB.',
      );
    }
  }

  async function handleExportSnapshot(snapshotId?: string) {
    setSnapStatus(null);
    const res = await store.sendCommand({
      type: 'exportSnapshotJson',
      ...(snapshotId ? { snapshotId } : {}),
      scrubQueryParams,
      includeRules: includeRulesOnExport,
    });
    if (res.ok && res.exportedJson) {
      setExportedJson(res.exportedJson);
      triggerJsonDownload(
        snapshotId ? `nested-tabs-${snapshotId}.json` : 'nested-tabs-workspace.json',
        res.exportedJson,
      );
      setSnapStatus(
        scrubQueryParams
          ? 'Exported privacy-scrubbed snapshot JSON.'
          : 'Exported snapshot JSON.',
      );
    }
  }

  async function handleImportSnapshot() {
    setSnapStatus(null);
    const trimmed = importJsonText.trim();
    if (!trimmed) {
      setSnapStatus('Paste snapshot JSON or choose a file first.');
      return;
    }
    const res = await store.sendCommand({
      type: 'importSnapshotJson',
      json: trimmed,
      label: snapLabel.trim() || undefined,
      scrubQueryParams,
      importRules: importRulesOnImport,
    });
    if (res.ok) {
      setImportJsonText('');
      setSnapLabel('');
      setSnapStatus('Imported snapshot into IndexedDB.');
    }
  }

  const roadmapTab = STUDIO_TABS.find((t) => t.id === activeTab && t.phase);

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
          v1.0 · {connectionState === 'connected' ? 'Worker live' : connectionState}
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
              tabIndex={-1}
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
              tabIndex={-1}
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

              {autoRecoverySnapshots.length > 0 && (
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
                    {autoRecoverySnapshots.map((snap, idx) => (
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

          {activeTab === 'focus' && (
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
                  Automatically collapse unfocused native Chrome tab groups on tab-group switches
                  while staying non-fighting when you manually peek a group open.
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
                  <button
                    type="button"
                    className={styles.actionBtn}
                    onClick={() => void store.sendCommand({ type: 'applyFocusMode' })}
                  >
                    Apply Focus Now
                  </button>
                </div>
              </div>

              <div className={styles.safetyBox}>
                <strong>Safety Protections</strong>
                <span>
                  Always skips <code>TabGroup.shared</code> collaborative groups, groups containing
                  any Chrome Split View tab, and pinned tab activations.
                </span>
              </div>

              <div className={styles.subSection}>
                {(() => {
                  const liveGroupNodeIds = new Set(
                    (state?.windows ?? []).flatMap((w) => w.groups.map((g) => g.nodeId)),
                  );
                  const livePins = focus.keepOpenGroupIds.filter((id) => liveGroupNodeIds.has(id));
                  const staleCount = focus.keepOpenGroupIds.length - livePins.length;
                  return (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <h2 className={styles.subTitle}>Keep Open Group Pins</h2>
                      {staleCount > 0 && (
                        <button
                          type="button"
                          className={styles.smallBtn}
                          onClick={() =>
                            updatePrefs({ focus: { keepOpenGroupIds: livePins } })
                          }
                        >
                          Clear stale pins ({staleCount})
                        </button>
                      )}
                    </div>
                  );
                })()}
                {!state || state.windows.every((w) => w.groups.length === 0) ? (
                  <p className={styles.subtitle}>No open Chrome tab groups found.</p>
                ) : (
                  <div className={styles.keepOpenList}>
                    {state.windows.flatMap((win, wIdx) =>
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
                              {state.windows.length > 1 && (
                                <span className={styles.phaseTag}>W{wIdx + 1}</span>
                              )}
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
                                onClick={() =>
                                  void store.sendCommand({
                                    type: 'toggleGroupKeepOpen',
                                    groupNodeId: grp.nodeId,
                                    keepOpen: !isPinned,
                                  })
                                }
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
          )}

          {activeTab === 'rules' && (
            <section
              id="studio-panel-rules"
              tabIndex={-1}
              className={styles.card}
              role="tabpanel"
              aria-labelledby="studio-tab-rules"
            >
              <div className={styles.rulesHeader}>
                <div>
                  <h1 className={styles.title}>Grouping Rules</h1>
                  <p className={styles.subtitle}>
                    Deterministic zero-AI rules sorted by priority, specificity, and ID. Validated
                    in the Service Worker with <code>tldts</code> (private suffixes enabled).
                  </p>
                </div>
                <button
                  type="button"
                  className={styles.primaryBtn}
                  onClick={() => void handleRunRules()}
                >
                  Run Rules on Ungrouped Tabs
                </button>
              </div>

              {applyStatus && (
                <div className={styles.statusNote} role="status">
                  {applyStatus}
                </div>
              )}

              <div className={styles.tableWrap}>
                <table className={styles.rulesTable} aria-label="Explicit grouping rules">
                  <thead>
                    <tr>
                      <th scope="col">#</th>
                      <th scope="col">Pattern</th>
                      <th scope="col">Target</th>
                      <th scope="col">Status</th>
                      <th scope="col">On</th>
                      <th scope="col">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedRules.length === 0 ? (
                      <tr>
                        <td colSpan={6} className={styles.emptyCell}>
                          No rules yet. Add a pattern like <code>github.com/acme/nested-tabs/*</code>{' '}
                          below.
                        </td>
                      </tr>
                    ) : (
                      sortedRules.map((rule, idx) => {
                        const diag = ruleDiagnostics.get(rule.id);
                        const badgeClass =
                          diag?.kind === 'shadowed' || diag?.kind === 'duplicate' || diag?.kind === 'invalid'
                            ? styles.badgeWarn
                            : styles.phaseTag;
                        return (
                          <tr key={rule.id}>
                            <td className={styles.monoCell}>{idx + 1}</td>
                            <td>
                              <code className={styles.codeChip}>{rule.pattern}</code>
                            </td>
                            <td>
                              <span className={styles.targetCell}>
                                <span
                                  className={styles.groupDot}
                                  style={{ background: GROUP_COLOR_VARS[rule.color] }}
                                  aria-hidden="true"
                                />
                                <span>
                                  {rule.folderTitle
                                    ? `${rule.groupTitle} › ${rule.folderTitle}`
                                    : rule.groupTitle}
                                </span>
                              </span>
                            </td>
                            <td>
                              <span className={badgeClass}>{diag?.message ?? 'OK'}</span>
                            </td>
                            <td>
                              <button
                                type="button"
                                role="switch"
                                aria-checked={rule.enabled}
                                aria-label={`Toggle rule ${idx + 1}`}
                                className={`${styles.switchBtn} ${rule.enabled ? styles.switchOn : ''}`}
                                onClick={() =>
                                  void store.sendCommand({
                                    type: 'updateGroupingRule',
                                    ruleId: rule.id,
                                    patch: { enabled: !rule.enabled },
                                  })
                                }
                              >
                                <span className={styles.switchThumb} />
                              </button>
                            </td>
                            <td>
                              <div className={styles.rowBtnGroup}>
                                <button
                                  type="button"
                                  className={styles.smallBtn}
                                  aria-label={`Move rule ${idx + 1} up`}
                                  disabled={idx === 0}
                                  onClick={() => moveRule(idx, -1)}
                                >
                                  Up
                                </button>
                                <button
                                  type="button"
                                  className={styles.smallBtn}
                                  aria-label={`Move rule ${idx + 1} down`}
                                  disabled={idx === sortedRules.length - 1}
                                  onClick={() => moveRule(idx, 1)}
                                >
                                  Down
                                </button>
                                <button
                                  type="button"
                                  className={styles.smallBtn}
                                  aria-label={`Delete rule ${idx + 1}`}
                                  onClick={() =>
                                    void store.sendCommand({
                                      type: 'deleteGroupingRule',
                                      ruleId: rule.id,
                                    })
                                  }
                                >
                                  Delete
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              <form className={styles.ruleForm} noValidate onSubmit={(e) => void handleAddRule(e)}>
                <div className={styles.formField}>
                  <label htmlFor="nt-rule-pattern">Rule URL pattern</label>
                  <input
                    id="nt-rule-pattern"
                    type="text"
                    className={styles.textInput}
                    placeholder="figma.com/file/*"
                    value={rulePattern}
                    onChange={(e) => setRulePattern(e.target.value)}
                  />
                </div>
                <div className={styles.formField}>
                  <label htmlFor="nt-rule-target">Target group or folder</label>
                  <input
                    id="nt-rule-target"
                    type="text"
                    className={styles.textInput}
                    placeholder="Development › PR #42"
                    value={ruleTarget}
                    onChange={(e) => setRuleTarget(e.target.value)}
                  />
                </div>
                <div className={styles.formField}>
                  <label htmlFor="nt-rule-color">Target group color</label>
                  <select
                    id="nt-rule-color"
                    className={styles.selectInput}
                    value={ruleColor}
                    onChange={(e) => setRuleColor(e.target.value as TabGroupColor)}
                  >
                    {GROUP_COLORS.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div className={styles.formField}>
                  <label htmlFor="nt-rule-priority">Rule priority</label>
                  <input
                    id="nt-rule-priority"
                    type="number"
                    min={1}
                    max={9999}
                    step={1}
                    className={styles.textInput}
                    placeholder="Auto"
                    value={rulePriority}
                    onChange={(e) => setRulePriority(e.target.value)}
                  />
                </div>
                <button type="submit" className={styles.primaryBtn}>
                  Add Rule
                </button>
              </form>
              {ruleFormError && (
                <div className={styles.errorBanner} role="alert">
                  <span>{ruleFormError}</span>
                </div>
              )}

              <div className={styles.subSection}>
                <label htmlFor="nt-test-url" className={styles.subTitle}>
                  Test URL against rules
                </label>
                <div className={styles.testUrlRow}>
                  <input
                    id="nt-test-url"
                    type="url"
                    className={styles.textInput}
                    placeholder="https://github.com/acme/nested-tabs/issues/51"
                    value={testUrl}
                    onChange={(e) => setTestUrl(e.target.value)}
                  />
                  {testUrlEvaluation && (
                    <span
                      className={
                        testUrlEvaluation.kind === 'match'
                          ? styles.badgeOk
                          : testUrlEvaluation.kind === 'excluded'
                            ? styles.badgeWarn
                            : styles.phaseTag
                      }
                    >
                      {testUrlEvaluation.text}
                    </span>
                  )}
                </div>
              </div>

              <div className={styles.exclusionsBox}>
                <span className={styles.subTitle}>Transit &amp; Protected Exclusions</span>
                <div className={styles.exclusionsList}>
                  {TRANSIT_HOSTS.map((h) => (
                    <code key={h} className={styles.codeChip}>
                      {h}/*
                    </code>
                  ))}
                  <code className={styles.codeChip}>chrome://*</code>
                  <code className={styles.codeChip}>chrome-extension://*</code>
                </div>
              </div>
            </section>
          )}

          {activeTab === 'snapshots' && (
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
                  Save reusable IndexedDB workspace backups, export/import validated JSON bundles,
                  and optionally scrub URL query parameters, hash fragments, and credentials.
                </p>
              </div>

              {snapStatus && (
                <div className={styles.statusNote} role="status">
                  {snapStatus}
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
                      value={snapLabel}
                      onChange={(e) => setSnapLabel(e.target.value)}
                    />
                  </div>
                  <div className={styles.snapSwitchGroup}>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={scrubQueryParams}
                      aria-label="Scrub URL query parameters"
                      className={`${styles.switchBtn} ${scrubQueryParams ? styles.switchOn : ''}`}
                      onClick={() => setScrubQueryParams((v) => !v)}
                    >
                      <span className={styles.switchThumb} />
                    </button>
                    <span className={styles.snapSwitchLabel}>Scrub query params &amp; hashes</span>
                  </div>
                  <div className={styles.snapSwitchGroup}>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={includeRulesOnExport}
                      aria-label="Include grouping rules on export"
                      className={`${styles.switchBtn} ${includeRulesOnExport ? styles.switchOn : ''}`}
                      onClick={() => setIncludeRulesOnExport((v) => !v)}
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
                    onClick={() => void handleSaveManualSnapshot()}
                  >
                    Save Manual Snapshot
                  </button>
                  <button
                    type="button"
                    className={styles.actionBtn}
                    onClick={() => void handleExportSnapshot()}
                  >
                    Export Current Workspace JSON
                  </button>
                </div>
              </div>

              <div className={styles.subSection}>
                <h2 className={styles.subTitle}>Saved Snapshots</h2>
                {(state?.recoverySnapshots?.length ?? 0) === 0 ? (
                  <p className={styles.subtitle}>No snapshots stored yet.</p>
                ) : (
                  <div className={styles.keepOpenList}>
                    {state!.recoverySnapshots!.map((snap, idx) => {
                      const badgeText =
                        snap.reason === 'manual'
                          ? 'Manual'
                          : snap.reason === 'imported'
                            ? 'Imported'
                            : 'Auto Recovery';
                      const labelText = snap.label || `Snapshot ${idx + 1}`;
                      return (
                        <div key={snap.id} className={styles.keepOpenRow}>
                          <div className={styles.keepOpenMeta}>
                            <strong>{labelText}</strong>
                            <span className={styles.phaseTag}>{badgeText}</span>
                            {snap.scrubbedQueryParams && (
                              <span className={styles.badgeOk}>Scrubbed</span>
                            )}
                            <span className={styles.subtitle}>
                              {snap.tabCount} tabs · {snap.folderCount} folders
                            </span>
                          </div>
                          <div className={styles.rowBtnGroup}>
                            <button
                              type="button"
                              className={styles.smallBtn}
                              aria-label={`Restore ${labelText}`}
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
                              className={styles.smallBtn}
                              aria-label={`Export ${labelText} JSON`}
                              onClick={() => void handleExportSnapshot(snap.id)}
                            >
                              Export
                            </button>
                            <button
                              type="button"
                              className={styles.smallBtn}
                              aria-label={`Delete ${labelText}`}
                              disabled={busySnapshotId !== null}
                              onClick={() =>
                                void runSnapshotCommand(snap.id, {
                                  type: 'dismissRecoverySnapshot',
                                  snapshotId: snap.id,
                                })
                              }
                            >
                              Delete
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {exportedJson && (
                <div className={styles.subSection}>
                  <label htmlFor="nt-exported-json" className={styles.subTitle}>
                    Exported snapshot JSON
                  </label>
                  <textarea
                    id="nt-exported-json"
                    readOnly
                    rows={6}
                    className={styles.jsonTextarea}
                    value={exportedJson}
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
                  value={importJsonText}
                  onChange={(e) => setImportJsonText(e.target.value)}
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
                      if (!file) return;
                      if (file.size > MAX_IMPORT_JSON_BYTES) {
                        setSnapStatus(
                          `Selected file exceeds maximum size (${MAX_IMPORT_JSON_BYTES} bytes).`,
                        );
                        return;
                      }
                      void file
                        .text()
                        .then((text) => {
                          setImportJsonText(text);
                          setSnapStatus(null);
                        })
                        .catch(() => {
                          setSnapStatus('Failed to read selected JSON file.');
                        });
                    }}
                  />
                  <div className={styles.snapSwitchGroup}>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={importRulesOnImport}
                      aria-label="Import bundled grouping rules"
                      className={`${styles.switchBtn} ${importRulesOnImport ? styles.switchOn : ''}`}
                      onClick={() => setImportRulesOnImport((v) => !v)}
                    >
                      <span className={styles.switchThumb} />
                    </button>
                    <span className={styles.snapSwitchLabel}>Import bundled rules</span>
                  </div>
                  <button
                    type="button"
                    className={styles.primaryBtn}
                    onClick={() => void handleImportSnapshot()}
                  >
                    Import Snapshot
                  </button>
                </div>
              </div>
            </section>
          )}

          {roadmapTab && (
            <section
              id={`studio-panel-${roadmapTab.id}`}
              tabIndex={-1}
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
