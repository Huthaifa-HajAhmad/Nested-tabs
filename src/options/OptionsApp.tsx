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
  buildDiagnosticExportPayload,
  formatDiagnosticsJson,
  MAX_DIAGNOSTIC_RECORDS,
  sanitizeExtensionVersion,
  type DiagnosticRecord,
} from '../core/diagnostics';
import {
  analyzeRuleDiagnostics,
  compileGroupingRules,
  evaluateUrlAgainstRules,
  parseRuleTargetInput,
  sortGroupingRules,
} from '../core/rules';
import { DEFERRED_OAUTH_HOSTS, TRANSIT_HOSTS } from '../core/url-policy';
import { DEFAULT_PREFERENCES } from '../core/schemas';
import { MAX_IMPORT_JSON_BYTES } from '../core/snapshots';
import { countTabsInWindow } from '../core/tree';
import type {
  ActiveRowStyle,
  CloseParentPolicy,
  PartialPreferences,
  RowActionMode,
  SimulatedUrlDecision,
  TabGroupColor,
  TabNode,
  ThemePreference,
  TreeNode,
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

const STUDIO_TABS: Array<{ id: StudioTabId; label: string }> = [
  { id: 'appearance', label: 'Appearance' },
  { id: 'tree', label: 'Tree & Worker' },
  { id: 'focus', label: 'Focus Mode' },
  { id: 'rules', label: 'Grouping Rules' },
  {
    id: 'control',
    label: 'Decision Control',
  },
  {
    id: 'simulator',
    label: 'Simulator',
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

function collectTabsInNodes(nodes: TreeNode[], out: TabNode[]): void {
  for (const node of nodes) {
    if (node.kind === 'tab') {
      out.push(node);
    }
    collectTabsInNodes(node.children, out);
  }
}

export function OptionsApp({ store }: OptionsAppProps) {
  const { state, connectionState, lastError } = useWorkspaceStore(store);
  const [activeTab, setActiveTab] = useState<StudioTabId>('appearance');
  const [busySnapshotId, setBusySnapshotId] = useState<string | null>(null);
  const [busySuggestionId, setBusySuggestionId] = useState<string | null>(null);
  const [busyPromotionId, setBusyPromotionId] = useState<string | null>(null);
  const [lifecycleStatus, setLifecycleStatus] = useState<string | null>(null);
  const [simUrl, setSimUrl] = useState('https://github.com/acme/nested-tabs/issues/77');
  const [simWindowId, setSimWindowId] = useState<number | null>(null);
  const [simOpenerTabId, setSimOpenerTabId] = useState('');
  const [simResult, setSimResult] = useState<SimulatedUrlDecision | null>(null);
  const [simBusy, setSimBusy] = useState(false);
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
  const [diagnosticRecords, setDiagnosticRecords] = useState<DiagnosticRecord[]>([]);
  const [diagPreviewOpen, setDiagPreviewOpen] = useState(false);
  const [diagPreviewJson, setDiagPreviewJson] = useState('');
  const [diagStatus, setDiagStatus] = useState<string | null>(null);
  const diagnosticRecordsRef = useRef<DiagnosticRecord[]>([]);
  const mountedRef = useRef(true);
  const diagReqSeqRef = useRef(0);
  const tabRefs = useRef(new Map<StudioTabId, HTMLButtonElement>());

  const preferences = state?.preferences ?? DEFAULT_PREFERENCES;
  const { appearance, behavior, focus, grouping, lifecycle } = preferences;
  const extensionVersion = useMemo(
    () => sanitizeExtensionVersion(store.getExtensionVersion()),
    [store],
  );
  const diagnosticErrorCount = useMemo(
    () => diagnosticRecords.reduce((sum, rec) => sum + (rec.outcome === 'error' ? 1 : 0), 0),
    [diagnosticRecords],
  );
  const recentDiagnostics = useMemo(
    () => [...diagnosticRecords].reverse().slice(0, 25),
    [diagnosticRecords],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    diagnosticRecordsRef.current = diagnosticRecords;
  }, [diagnosticRecords]);

  useEffect(() => {
    if (activeTab !== 'tree') return;
    let cancelled = false;
    const reqId = ++diagReqSeqRef.current;
    void store.getDiagnostics().then((fresh) => {
      if (cancelled || !mountedRef.current || reqId !== diagReqSeqRef.current) return;
      if (fresh.length === 0 && diagnosticRecordsRef.current.length === 0) return;
      setDiagnosticRecords(fresh);
      setDiagPreviewJson(
        formatDiagnosticsJson(
          buildDiagnosticExportPayload({
            records: fresh,
            extensionVersion: store.getExtensionVersion(),
            nowMs: Date.now(),
          }),
        ),
      );
    });
    return () => {
      cancelled = true;
    };
  }, [activeTab, store]);

  function buildDiagnosticsJsonFrom(records: DiagnosticRecord[]): string {
    return formatDiagnosticsJson(
      buildDiagnosticExportPayload({
        records,
        extensionVersion: store.getExtensionVersion(),
        nowMs: Date.now(),
      }),
    );
  }

  async function handleRefreshDiagnostics() {
    const reqId = ++diagReqSeqRef.current;
    const fresh = await store.getDiagnostics();
    if (!mountedRef.current || reqId !== diagReqSeqRef.current) return;
    setDiagnosticRecords(fresh);
    setDiagPreviewJson(buildDiagnosticsJsonFrom(fresh));
    setDiagStatus(`Refreshed ${fresh.length} diagnostic events from storage.session.`);
  }

  async function handleCopyDiagnostics() {
    const reqId = ++diagReqSeqRef.current;
    const fresh = await store.getDiagnostics();
    if (!mountedRef.current || reqId !== diagReqSeqRef.current) return;
    const json = buildDiagnosticsJsonFrom(fresh);
    setDiagnosticRecords(fresh);
    setDiagPreviewJson(json);
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (!clipboard?.writeText) {
      setDiagPreviewOpen(true);
      setDiagStatus('Clipboard unavailable — copy the JSON from the preview below.');
      return;
    }
    try {
      await clipboard.writeText(json);
      if (!mountedRef.current || reqId !== diagReqSeqRef.current) return;
      setDiagStatus(`Copied ${fresh.length} diagnostic events (zero URLs or titles).`);
    } catch {
      if (!mountedRef.current || reqId !== diagReqSeqRef.current) return;
      setDiagPreviewOpen(true);
      setDiagStatus('Clipboard unavailable — copy the JSON from the preview below.');
    }
  }

  function handleToggleDiagPreview() {
    const nextOpen = !diagPreviewOpen;
    if (nextOpen && !diagPreviewJson) {
      setDiagPreviewJson(buildDiagnosticsJsonFrom(diagnosticRecords));
    }
    setDiagPreviewOpen(nextOpen);
  }
  const densityMeta = DENSITY_CONFIG[appearance.density];
  const groupingRules = useMemo(() => state?.groupingRules ?? [], [state?.groupingRules]);
  const pendingSuggestions = state?.suggestions ?? [];
  const rulePromotions = state?.rulePromotions ?? [];
  const lockedTabNodeIds = state?.lockedTabNodeIds ?? [];
  const allTabsByNodeId = useMemo(() => {
    const map = new Map<string, TabNode>();
    for (const win of state?.windows ?? []) {
      const list: TabNode[] = [];
      for (const grp of win.groups) collectTabsInNodes(grp.children, list);
      collectTabsInNodes(win.ungrouped, list);
      for (const tab of list) map.set(tab.nodeId, tab);
    }
    return map;
  }, [state?.windows]);
  const simTargetWindow = useMemo(() => {
    const wins = state?.windows ?? [];
    if (wins.length === 0) return null;
    if (simWindowId !== null) {
      const found = wins.find((w) => w.windowId === simWindowId);
      if (found) return found;
    }
    return wins.find((w) => w.focused) ?? wins[0] ?? null;
  }, [state?.windows, simWindowId]);
  const simWindowTabs = useMemo(() => {
    if (!simTargetWindow) return [];
    const list: TabNode[] = [];
    for (const grp of simTargetWindow.groups) collectTabsInNodes(grp.children, list);
    collectTabsInNodes(simTargetWindow.ungrouped, list);
    return list;
  }, [simTargetWindow]);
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
    const trimmedLabel = snapLabel.trim();
    const res = await store.sendCommand({
      type: 'importSnapshotJson',
      json: trimmed,
      ...(trimmedLabel ? { label: trimmedLabel } : {}),
      scrubQueryParams,
      importRules: importRulesOnImport,
    });
    if (res.ok) {
      setImportJsonText('');
      setSnapLabel('');
      setSnapStatus('Imported snapshot into IndexedDB.');
    }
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
          v1.2 · {connectionState === 'connected' ? 'Worker live' : connectionState}
        </span>
      </header>

      <div className={styles.layout}>
        <div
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
              </button>
            );
          })}
        </div>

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

              <section className={styles.diagSection} aria-labelledby="nt-diag-title">
                <div className={styles.diagHeader}>
                  <div>
                    <h2 id="nt-diag-title" className={styles.subTitle}>
                      Session Diagnostics
                    </h2>
                    <p className={styles.diagSubtitle}>
                      Strict allowlist telemetry stored in RAM-only{' '}
                      <code>chrome.storage.session</code>. Never records URLs, domains, tab titles,
                      node IDs, or stack traces.
                    </p>
                  </div>
                  <span className={styles.diagPrivacyPill}>
                    RAM-only · Zero URLs · Zero titles · Max {MAX_DIAGNOSTIC_RECORDS}
                  </span>
                </div>

                <div className={styles.diagStatsGrid}>
                  <div className={styles.diagStatCard}>
                    <span className={styles.diagStatValue}>
                      {diagnosticRecords.length} / {MAX_DIAGNOSTIC_RECORDS}
                    </span>
                    <span className={styles.diagStatLabel}>Buffered Events</span>
                  </div>
                  <div className={styles.diagStatCard}>
                    <span className={styles.diagStatValue}>{diagnosticErrorCount}</span>
                    <span className={styles.diagStatLabel}>Error Events</span>
                  </div>
                  <div className={styles.diagStatCard}>
                    <span className={styles.diagStatValue}>storage.session</span>
                    <span className={styles.diagStatLabel}>Backing Store</span>
                  </div>
                  <div className={styles.diagStatCard}>
                    <span className={styles.diagStatValue}>
                      {extensionVersion === 'unknown' ? 'unknown' : `v${extensionVersion}`}
                    </span>
                    <span className={styles.diagStatLabel}>Extension Version</span>
                  </div>
                </div>

                <div className={styles.diagToolbar}>
                  <button
                    type="button"
                    className={styles.smallBtn}
                    onClick={() => void handleRefreshDiagnostics()}
                  >
                    Refresh
                  </button>
                  <button
                    type="button"
                    className={styles.primaryBtn}
                    onClick={() => void handleCopyDiagnostics()}
                  >
                    Copy Diagnostics
                  </button>
                  <button
                    type="button"
                    className={styles.smallBtn}
                    aria-expanded={diagPreviewOpen}
                    aria-controls={diagPreviewOpen ? 'nt-diag-json-preview' : undefined}
                    onClick={handleToggleDiagPreview}
                  >
                    {diagPreviewOpen ? 'Hide JSON Preview' : 'Show JSON Preview'}
                  </button>
                  <span className={styles.diagStatus} role="status" aria-live="polite">
                    {diagStatus ?? 'Ready — zero PII collected'}
                  </span>
                </div>

                <div className={styles.diagTableWrap}>
                  <table className={styles.diagTable}>
                    <thead>
                      <tr>
                        <th scope="col">Seq</th>
                        <th scope="col">Time (UTC)</th>
                        <th scope="col">Kind</th>
                        <th scope="col">Outcome</th>
                        <th scope="col">Detail</th>
                        <th scope="col">Duration</th>
                        <th scope="col">Counts</th>
                        <th scope="col">Code</th>
                      </tr>
                    </thead>
                    <tbody>
                      {recentDiagnostics.length === 0 ? (
                        <tr>
                          <td colSpan={8} className={styles.diagEmptyCell}>
                            No buffered diagnostic events yet.
                          </td>
                        </tr>
                      ) : (
                        recentDiagnostics.map((rec) => {
                          const countsParts: string[] = [];
                          if (rec.windowCount !== undefined) countsParts.push(`${rec.windowCount}w`);
                          if (rec.tabCount !== undefined) countsParts.push(`${rec.tabCount}t`);
                          if (rec.groupCount !== undefined) countsParts.push(`${rec.groupCount}g`);
                          if (rec.eventCount !== undefined) countsParts.push(`${rec.eventCount} ev`);
                          if (rec.retryAttempts !== undefined) {
                            countsParts.push(`${rec.retryAttempts} try`);
                          }
                          const badgeClass =
                            rec.outcome === 'error'
                              ? styles.diagBadgeErr
                              : rec.outcome === 'skipped' || rec.outcome === 'deferred'
                                ? styles.diagBadgeSkip
                                : styles.diagBadgeOk;
                          return (
                            <tr key={rec.seq}>
                              <td className={styles.diagMono}>{rec.seq}</td>
                              <td className={styles.diagMono}>
                                {new Date(rec.tsSec * 1000).toISOString().slice(11, 19)}
                              </td>
                              <td className={styles.diagMono}>{rec.kind}</td>
                              <td>
                                <span className={`${styles.diagBadge} ${badgeClass}`}>
                                  {rec.outcome}
                                </span>
                              </td>
                              <td className={styles.diagMono}>{rec.command ?? '—'}</td>
                              <td className={styles.diagMono}>
                                {rec.durationMs !== undefined ? `${rec.durationMs} ms` : '—'}
                              </td>
                              <td className={styles.diagMono}>
                                {countsParts.length > 0 ? countsParts.join(' · ') : '—'}
                              </td>
                              <td className={styles.diagMono}>{rec.errorCode ?? '—'}</td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>

                {diagPreviewOpen && (
                  <textarea
                    id="nt-diag-json-preview"
                    readOnly
                    rows={7}
                    className={styles.jsonTextarea}
                    aria-label="Diagnostics JSON preview"
                    value={diagPreviewJson}
                  />
                )}
              </section>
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

          {activeTab === 'control' && (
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
                  Transparent deterministic zero-AI scoring (0–100) and runner-up margin gating.
                  Assisted mode shows explainable cards and never moves tabs without approval.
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
                    Opt-in auto-grouping for new ungrouped background tabs only. Undo or manual
                    drag locks the tab out.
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
                    onChange={(e) =>
                      updatePrefs({ grouping: { autoThreshold: Number(e.target.value) } })
                    }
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
                    onChange={(e) =>
                      updatePrefs({ grouping: { minMargin: Number(e.target.value) } })
                    }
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
                      Opt-in periodic idle tabs.discard() (never discards active, pinned, audible,
                      shared, or Split View tabs)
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
                    <button
                      type="button"
                      className={styles.smallBtn}
                      onClick={() => {
                        setLifecycleStatus(null);
                        void store.sendCommand({ type: 'discardIdleTabs' }).then((res) => {
                          if (res.ok) {
                            setLifecycleStatus(
                              `Discarded ${res.affectedCount ?? 0} idle tab(s).`,
                            );
                          }
                        });
                      }}
                    >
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

              <div className={styles.subSection}>
                <h2 className={styles.subTitle}>Signal Weight Reference</h2>
                <table className={styles.rulesTable} aria-label="Zero-AI scoring signals">
                  <thead>
                    <tr>
                      <th scope="col">Signal</th>
                      <th scope="col">Weight</th>
                      <th scope="col">Purpose</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>Explicit Rule</td>
                      <td>95</td>
                      <td>Priority-compiled host/path rule match (highest precedence)</td>
                    </tr>
                    <tr>
                      <td>Structured Workspace</td>
                      <td>+35</td>
                      <td>Repo owner/repo, localhost:port, or ticket prefix (Jira/Linear)</td>
                    </tr>
                    <tr>
                      <td>Opener Lineage</td>
                      <td>+25</td>
                      <td>Tab opened from an existing tab in the candidate group</td>
                    </tr>
                    <tr>
                      <td>eTLD+1 Domain</td>
                      <td>+15</td>
                      <td>Registrable domain match (multi-purpose domains require stronger context)</td>
                    </tr>
                    <tr>
                      <td>Path / Title Lexical</td>
                      <td>+15</td>
                      <td>Shared non-stopword tokens across title and path</td>
                    </tr>
                    <tr>
                      <td>Feedback Affinity</td>
                      <td>-10..+10</td>
                      <td>Beta-smoothed explicit accept/reject/move feedback (never trains on auto)</td>
                    </tr>
                    <tr>
                      <td>Conflicting Workspace</td>
                      <td>-25</td>
                      <td>Penalizes matching domain when repo, port, or ticket conflicts</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div className={styles.exclusionsBox}>
                <span className={styles.subTitle}>OAuth / SSO Redirect Deferral</span>
                <div className={styles.exclusionsList}>
                  {DEFERRED_OAUTH_HOSTS.map((h) => (
                    <code key={h} className={styles.codeChip}>
                      {h}/*
                    </code>
                  ))}
                  <code className={styles.codeChip}>sso.*/*</code>
                  <code className={styles.codeChip}>*/oauth/authorize</code>
                  <code className={styles.codeChip}>*/oauth2/v*/authorize</code>
                  <code className={styles.codeChip}>*/saml*</code>
                </div>
              </div>

              <div className={styles.subSection}>
                <h2 className={styles.subTitle}>
                  Pending Suggestions ({pendingSuggestions.length})
                </h2>
                {pendingSuggestions.length === 0 ? (
                  <p className={styles.subtitle}>No pending grouping suggestions right now.</p>
                ) : (
                  <div className={styles.keepOpenList}>
                    {pendingSuggestions.map((sug) => {
                      const dest = sug.targetFolderTitle
                        ? `${sug.targetGroupTitle} › ${sug.targetFolderTitle}`
                        : sug.targetGroupTitle;
                      return (
                        <div key={sug.id} className={styles.keepOpenRow}>
                          <div className={styles.keepOpenMeta}>
                            <strong>{sug.tabTitle || sug.tabUrl}</strong>
                            <span className={styles.badgeOk}>
                              {sug.score} · +{sug.margin}
                            </span>
                            <span className={styles.subtitle}>
                              → {dest} ({sug.reasons.join(', ')})
                            </span>
                          </div>
                          <div className={styles.rowBtnGroup}>
                            <button
                              type="button"
                              className={styles.smallBtn}
                              disabled={busySuggestionId !== null}
                              aria-label={`Accept ${sug.tabTitle || sug.tabUrl}`}
                              onClick={() => {
                                if (busySuggestionId !== null) return;
                                setBusySuggestionId(sug.id);
                                void store
                                  .sendCommand({
                                    type: 'acceptSuggestion',
                                    suggestionId: sug.id,
                                  })
                                  .finally(() => setBusySuggestionId(null));
                              }}
                            >
                              Accept
                            </button>
                            <button
                              type="button"
                              className={styles.smallBtn}
                              disabled={busySuggestionId !== null}
                              aria-label={`Dismiss ${sug.tabTitle || sug.tabUrl}`}
                              onClick={() => {
                                if (busySuggestionId !== null) return;
                                setBusySuggestionId(sug.id);
                                void store
                                  .sendCommand({
                                    type: 'dismissSuggestion',
                                    suggestionId: sug.id,
                                  })
                                  .finally(() => setBusySuggestionId(null));
                              }}
                            >
                              Dismiss
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className={styles.subSection}>
                <h2 className={styles.subTitle}>Rule Promotions ({rulePromotions.length})</h2>
                {rulePromotions.length === 0 ? (
                  <p className={styles.subtitle}>
                    Repeated explicit accept/move actions surface promotion prompts here.
                  </p>
                ) : (
                  <div className={styles.keepOpenList}>
                    {rulePromotions.map((promo) => (
                      <div key={promo.id} className={styles.keepOpenRow}>
                        <div className={styles.keepOpenMeta}>
                          <code className={styles.codeChip}>{promo.pattern}</code>
                          <span>→ {promo.groupTitle}</span>
                          <span className={styles.badgeOk}>
                            {promo.accepted} accepted · {Math.round(promo.ratio * 100)}%
                          </span>
                        </div>
                        <div className={styles.rowBtnGroup}>
                          <button
                            type="button"
                            className={styles.smallBtn}
                            aria-label={`Promote to Rule: ${promo.pattern} → ${promo.groupTitle}`}
                            disabled={busyPromotionId !== null}
                            onClick={() => {
                              setBusyPromotionId(promo.id);
                              void store
                                .sendCommand({
                                  type: 'promoteAffinityToRule',
                                  promotionId: promo.id,
                                })
                                .finally(() => setBusyPromotionId(null));
                            }}
                          >
                            Promote to Rule
                          </button>
                          <button
                            type="button"
                            className={styles.smallBtn}
                            aria-label={`Dismiss promotion ${promo.pattern} → ${promo.groupTitle}`}
                            disabled={busyPromotionId !== null}
                            onClick={() => {
                              setBusyPromotionId(promo.id);
                              void store
                                .sendCommand({
                                  type: 'dismissRulePromotion',
                                  promotionId: promo.id,
                                })
                                .finally(() => setBusyPromotionId(null));
                            }}
                          >
                            Dismiss
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className={styles.subSection}>
                <h2 className={styles.subTitle}>
                  Manual Override Locks ({lockedTabNodeIds.length})
                </h2>
                {lockedTabNodeIds.length === 0 ? (
                  <p className={styles.subtitle}>
                    Tabs undone or dragged to Ungrouped are locked out of Smart Auto.
                  </p>
                ) : (
                  <div className={styles.keepOpenList}>
                    {lockedTabNodeIds.map((nodeId) => {
                      const tab = allTabsByNodeId.get(nodeId);
                      return (
                        <div key={nodeId} className={styles.keepOpenRow}>
                          <div className={styles.keepOpenMeta}>
                            <strong>{tab?.title || nodeId}</strong>
                            {tab?.url && <span className={styles.subtitle}>{tab.url}</span>}
                          </div>
                          <button
                            type="button"
                            className={styles.smallBtn}
                            aria-label={`Unlock ${tab?.title || nodeId}`}
                            onClick={() =>
                              void store.sendCommand({
                                type: 'toggleTabManualLock',
                                nodeId,
                                locked: false,
                              })
                            }
                          >
                            Unlock
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </section>
          )}

          {activeTab === 'simulator' && (
            <section
              id="studio-panel-simulator"
              tabIndex={-1}
              className={styles.card}
              role="tabpanel"
              aria-labelledby="studio-tab-simulator"
            >
              <div>
                <h1 className={styles.title}>Live URL Decision Simulator</h1>
                <p className={styles.subtitle}>
                  Dry-run any candidate URL against the live window state, compiled rules,
                  opener lineage, OAuth/SSO transit exclusions, and explicit feedback affinity.
                </p>
              </div>

              <div className={styles.simPresets} role="group" aria-label="Simulator presets">
                <button
                  type="button"
                  className={styles.smallBtn}
                  onClick={() => setSimUrl('https://github.com/acme/nested-tabs/issues/77')}
                >
                  GitHub issue link
                </button>
                <button
                  type="button"
                  className={styles.smallBtn}
                  onClick={() =>
                    setSimUrl('https://accounts.google.com/o/oauth2/v2/auth?client_id=demo')
                  }
                >
                  OAuth redirect
                </button>
                <button
                  type="button"
                  className={styles.smallBtn}
                  onClick={() => setSimUrl('https://docs.google.com/document/d/demo/edit')}
                >
                  Google Docs
                </button>
                <button
                  type="button"
                  className={styles.smallBtn}
                  onClick={() => setSimUrl('http://localhost:5173/dashboard')}
                >
                  Localhost dev server
                </button>
              </div>

              <form
                className={styles.simForm}
                onSubmit={(e) => {
                  e.preventDefault();
                  const url = simUrl.trim();
                  if (!url) return;
                  setSimBusy(true);
                  const openerTabId = simOpenerTabId ? Number(simOpenerTabId) : undefined;
                  void store
                    .sendCommand({
                      type: 'simulateUrlDecision',
                      url,
                      ...(simTargetWindow ? { windowId: simTargetWindow.windowId } : {}),
                      ...(openerTabId !== undefined && Number.isFinite(openerTabId)
                        ? { openerTabId }
                        : {}),
                    })
                    .then((res) => {
                      if (res.ok && res.simulation) {
                        setSimResult(res.simulation);
                      } else {
                        setSimResult(null);
                      }
                    })
                    .catch(() => setSimResult(null))
                    .finally(() => setSimBusy(false));
                }}
              >
                <div className={styles.formField}>
                  <label htmlFor="nt-sim-url">Candidate URL</label>
                  <input
                    id="nt-sim-url"
                    type="text"
                    className={styles.textInput}
                    value={simUrl}
                    onChange={(e) => setSimUrl(e.target.value)}
                    placeholder="https://github.com/acme/repo/issues/1"
                  />
                </div>
                <div className={styles.simMetaRow}>
                  {(state?.windows.length ?? 0) > 1 && (
                    <div className={styles.formField}>
                      <label htmlFor="nt-sim-window">Window</label>
                      <select
                        id="nt-sim-window"
                        className={styles.selectInput}
                        value={simTargetWindow?.windowId ?? ''}
                        onChange={(e) => setSimWindowId(Number(e.target.value))}
                      >
                        {(state?.windows ?? []).map((w, i) => (
                          <option key={w.windowId} value={w.windowId}>
                            Window {i + 1} ({countTabsInWindow(w)} tabs)
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div className={styles.formField} style={{ flex: 1 }}>
                    <label htmlFor="nt-sim-opener">Opener tab (optional)</label>
                    <select
                      id="nt-sim-opener"
                      className={styles.selectInput}
                      value={simOpenerTabId}
                      onChange={(e) => setSimOpenerTabId(e.target.value)}
                    >
                      <option value="">None</option>
                      {simWindowTabs.map((t) => (
                        <option key={t.nodeId} value={String(t.tabId)}>
                          {t.title || t.url}
                        </option>
                      ))}
                    </select>
                  </div>
                  <button type="submit" className={styles.primaryBtn} disabled={simBusy}>
                    Evaluate URL
                  </button>
                </div>
              </form>

              {simResult && (
                <div className={styles.simResultCard} role="region" aria-label="Simulation result">
                  <div className={styles.simScoreRow}>
                    <div className={styles.keepOpenMeta}>
                      <span className={styles.verdictPill}>{simResult.verdict}</span>
                      {'targetGroupTitle' in simResult && simResult.targetGroupTitle && (
                        <strong>
                          →{' '}
                          {simResult.targetFolderTitle
                            ? `${simResult.targetGroupTitle} › ${simResult.targetFolderTitle}`
                            : simResult.targetGroupTitle}
                        </strong>
                      )}
                    </div>
                    <div className={styles.simScoreReadout}>
                      <span className={styles.simScoreValue}>{simResult.score}</span>
                      <span className={styles.subtitle}>
                        / 100 · runner-up {simResult.runnerUpScore} (margin +{simResult.margin})
                      </span>
                    </div>
                  </div>
                  <div className={styles.simBar} aria-hidden="true">
                    <div
                      className={styles.simBarFill}
                      style={{ width: `${Math.max(0, Math.min(100, simResult.score))}%` }}
                    />
                  </div>
                  {simResult.note && <p className={styles.subtitle}>{simResult.note}</p>}
                  {simResult.reasons.length > 0 && (
                    <div className={styles.exclusionsList}>
                      {simResult.reasons.map((r) => (
                        <span key={r} className={styles.codeChip}>
                          {r}
                        </span>
                      ))}
                    </div>
                  )}
                  {simResult.signals.length > 0 && (
                    <table className={styles.rulesTable} aria-label="Simulated signal breakdown">
                      <thead>
                        <tr>
                          <th scope="col">Signal</th>
                          <th scope="col">Points</th>
                          <th scope="col">Max</th>
                        </tr>
                      </thead>
                      <tbody>
                        {simResult.signals.map((sig) => (
                          <tr key={`${sig.id}-${sig.label}`}>
                            <td>{sig.label}</td>
                            <td>
                              {sig.points > 0 ? `+${sig.points}` : sig.points}
                            </td>
                            <td>{sig.max}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}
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
        </main>
      </div>
    </div>
  );
}
