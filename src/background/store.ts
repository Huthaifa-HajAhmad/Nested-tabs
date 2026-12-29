import {
  appendDiagnosticRecord,
  createDiagnosticRecord,
  MAX_DIAGNOSTIC_RECORDS,
  parseDiagnosticBuffer,
  type DiagnosticRecord,
  type DiagnosticRecordInput,
} from '../core/diagnostics';
import { hasSplitViewTab } from '../core/dnd';
import { canonicalizeDuplicateUrl, planSafeDuplicateTabClosures } from '../core/duplicates';
import {
  findFocusedRootContainer,
  groupHasSplitViewTab,
  planFocusModeGroupUpdates,
} from '../core/focus';
import {
  computeRulePromotions,
  evaluateWindowSuggestions,
  recordExplicitUserAffinity,
  simulateUrlDecision,
  type TabRuntimeHint,
} from '../core/grouping-intelligence';
import { assertWorkspaceInvariants } from '../core/invariants';
import {
  buildAckMessage,
  IDLE_DISCARD_ALARM_NAME,
  LOCAL_AFFINITY_KEY,
  LOCAL_PREFERENCES_KEY,
  LOCAL_RULES_KEY,
  parseClientMessage,
  PORT_NAME,
  SESSION_BINDINGS_KEY,
  SESSION_COLLAPSED_KEY,
  SESSION_DIAGNOSTICS_KEY,
  SESSION_DISMISSED_PROMOTIONS_KEY,
  SESSION_DISMISSED_SUGGESTIONS_KEY,
  SESSION_FOCUS_ROOTS_KEY,
  SESSION_MANUAL_LOCKS_KEY,
  SESSION_SUMMARY_KEY,
  SESSION_TAB_ACTIVITY_KEY,
  type CommandError,
  type CommandOutcome,
  type ServerMessage,
  type WorkspaceCommand,
} from '../core/protocol';
import {
  computeSnapshotCounts,
  persistedSnapshotHasStructure,
  recoverWorkspaceAfterRestart,
  serializeWorkspaceForPersistence,
  type PersistedNodeRecord,
  type PersistedWorkspaceSnapshot,
} from '../core/recovery';
import {
  compileGroupingRule,
  compileGroupingRules,
  evaluateUrlAgainstRules,
} from '../core/rules';
import {
  DEFAULT_PREFERENCES,
  mergePreferences,
  parseAffinityRecords,
  parseGroupingRules,
} from '../core/schemas';
import { normalizeSplitViewId, ungroupedSectionNodeId } from '../core/url-policy';
import {
  buildExportWorkspaceBundle,
  MAX_GROUPING_RULES,
  parseImportedWorkspaceBundle,
  scrubSnapshotUrls,
} from '../core/snapshots';
import { planMinimalContiguousMoves, computeLisKeepSet } from '../core/lis';
import {
  closeSubtreeInWindow,
  createFolderInWindow,
  deleteFolderInWindow,
  indentNodeInWindow,
  moveNodeInWindow,
  nestNewTabUnderOpener,
  outdentNodeInWindow,
  rebindReplacedTab,
  reconcileWindowFromChrome,
  renameFolderInWindow,
  transferNodeAcrossWindows,
} from '../core/tree';
import {
  applyScopedCollapsedDiff,
  captureUndoCheckpoint,
  emptyUndoJournal,
  popRedoEntry,
  popUndoEntry,
  pruneUndoJournal,
  pushUndoEntry,
  summarizeUndoJournal,
  undoCheckpointsStructurallyEqual,
  type PersistedUndoJournal,
  type UndoTreeNodeRecord,
  type UndoWorkspaceCheckpoint,
} from '../core/undo';
import type {
  AffinityRecord,
  AssistedSuggestion,
  ChromeGroupSnapshot,
  ChromeTabSnapshot,
  FolderNode,
  GroupingRule,
  GroupNode,
  LiveBindingMap,
  Preferences,
  RecoverySnapshotMeta,
  TabGroupColor,
  TabNode,
  TreeMutationResult,
  TreeNode,
  WindowTreeSnapshot,
  WorkspaceState,
} from '../core/types';
import type { ChromePlatformAdapter, ChromePortLike } from './chrome-adapter';
import { canMutateChromeGroup, runChromeTabOpWithRetry, type RetryOptions } from './chrome-retry';
import type { WorkspacePersistence } from './persistence';
import {
  extractRegistrableDomainWithTldts,
  validateDomainWithTldts,
} from './tldts-parser';

export type ChromeWorkspaceEvent =
  | { type: 'tabs.created' }
  | { type: 'tabs.removed' }
  | { type: 'tabs.moved' }
  | { type: 'tabs.attached' }
  | { type: 'tabs.detached' }
  | { type: 'tabs.activated'; windowId?: number }
  | { type: 'tabs.updated'; changeInfo: Record<string, unknown> }
  | { type: 'tabs.replaced'; addedTabId: number; removedTabId: number }
  | { type: 'navigation.createdTarget'; sourceTabId: number; tabId: number }
  | { type: 'navigation.committed'; tabId?: number; url?: string }
  | { type: 'groups.changed' }
  | { type: 'windows.changed' }
  | { type: 'preferences.changed'; value: unknown }
  | { type: 'rules.changed'; value: unknown }
  | { type: 'alarm.fired'; name: string };

export interface ControllerTimers {
  setTimeout(fn: () => void, ms: number): () => void;
}

export interface WorkspaceControllerOptions {
  coalesceMs?: number;
  maxCoalesceMs?: number;
  durableSaveDebounceMs?: number;
  autoSettleMsOverride?: number;
  persistence?: WorkspacePersistence;
  createId?: () => string;
  retryOptions?: RetryOptions;
  timers?: ControllerTimers;
}

const RELEVANT_TAB_UPDATE_KEYS = new Set([
  'title',
  'url',
  'pendingUrl',
  'favIconUrl',
  'pinned',
  'groupId',
  'audible',
  'mutedInfo',
  'discarded',
  'status',
]);

const MAX_SESSION_FAVICON_LENGTH = 256;
const ECHO_TTL_MS = 5_000;
const OPENER_TTL_MS = 15_000;
const MAX_PENDING_OPENERS = 256;

export function hasRelevantTabUpdate(changeInfo: Record<string, unknown>): boolean {
  for (const key of Object.keys(changeInfo)) {
    if (RELEVANT_TAB_UPDATE_KEYS.has(key)) return true;
  }
  return false;
}

function preferencesSignature(prefs: Preferences): string {
  return JSON.stringify([
    prefs.appearance.density,
    prefs.appearance.showConnectors,
    prefs.appearance.rowActions,
    prefs.appearance.activeRowStyle,
    prefs.appearance.theme,
    prefs.behavior.closeParentPolicy,
    prefs.behavior.nestUnderOpener,
    prefs.focus.enabled,
    prefs.focus.keepOpenGroupIds,
    prefs.grouping.mode,
    prefs.grouping.autoThreshold,
    prefs.grouping.minMargin,
    prefs.grouping.suggestThreshold,
    prefs.grouping.settleDebounceMs,
    prefs.grouping.rulePromotionPrompts,
    prefs.lifecycle.idleDiscardEnabled,
    prefs.lifecycle.idleDiscardMinutes,
    prefs.lifecycle.showDuplicateBadges,
  ]);
}

function verifyDevWorkspaceInvariants(
  nextState: WorkspaceState,
  nextBindings: LiveBindingMap,
  liveTabs: readonly ChromeTabSnapshot[],
  liveGroups: readonly ChromeGroupSnapshot[],
): void {
  if (import.meta.env.DEV) {
    assertWorkspaceInvariants(nextState, nextBindings, {
      tabs: liveTabs,
      groups: liveGroups,
    });
  }
}

function parseTabActivityMap(raw: unknown): Map<number, number> {
  const out = new Map<number, number>();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const tid = Number(k);
    if (Number.isInteger(tid) && typeof v === 'number' && Number.isFinite(v)) {
      out.set(tid, v);
    }
  }
  return out;
}

function preferencesEqual(a: Preferences, b: Preferences): boolean {
  return preferencesSignature(a) === preferencesSignature(b);
}

function parseBindings(raw: unknown): LiveBindingMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { tabToNodeId: {}, groupToNodeId: {} };
  }
  const obj = raw as Record<string, unknown>;
  const tabToNodeId: Record<string, string> = {};
  const groupToNodeId: Record<string, string> = {};

  if (obj.tabToNodeId && typeof obj.tabToNodeId === 'object') {
    for (const [k, v] of Object.entries(obj.tabToNodeId as Record<string, unknown>)) {
      if (typeof v === 'string') tabToNodeId[k] = v;
    }
  }
  if (obj.groupToNodeId && typeof obj.groupToNodeId === 'object') {
    for (const [k, v] of Object.entries(obj.groupToNodeId as Record<string, unknown>)) {
      if (typeof v === 'string') groupToNodeId[k] = v;
    }
  }
  return { tabToNodeId, groupToNodeId };
}

function parseCollapsedIds(raw: unknown): Set<string> {
  if (!Array.isArray(raw)) return new Set();
  return new Set(raw.filter((item): item is string => typeof item === 'string'));
}

function parseFocusRoots(raw: unknown): Map<number, string> {
  const out = new Map<number, string>();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const winId = Number(k);
    if (Number.isInteger(winId) && typeof v === 'string' && v.length > 0) {
      out.set(winId, v);
    }
  }
  return out;
}

function validateRulePriority(
  raw: number | undefined,
): { ok: true } | { ok: false; message: string } {
  if (raw === undefined) return { ok: true };
  if (!Number.isFinite(raw) || !Number.isInteger(raw) || raw < 1 || raw > 9999) {
    return { ok: false, message: 'Rule priority must be an integer between 1 and 9999.' };
  }
  return { ok: true };
}

function stripIconForSummary(url: string | undefined): string | undefined {
  if (!url) return undefined;
  if (url.startsWith('data:')) return undefined;
  if (url.length > MAX_SESSION_FAVICON_LENGTH) return undefined;
  return url;
}

function stripNodesForSummary(nodes: TreeNode[]): TreeNode[] {
  return nodes.map((node) => {
    const children = stripNodesForSummary(node.children);
    if (node.kind === 'folder') {
      return { ...node, children };
    }
    const cleanIcon = stripIconForSummary(node.favIconUrl);
    if (cleanIcon !== undefined) {
      return { ...node, favIconUrl: cleanIcon, children };
    }
    const { favIconUrl: _dropped, ...rest } = node;
    return { ...rest, children };
  });
}

function buildSessionSummary(state: WorkspaceState): WorkspaceState {
  return {
    ...state,
    windows: state.windows.map((win) => ({
      ...win,
      pinnedTabs: win.pinnedTabs.map((p) => {
        const cleanIcon = stripIconForSummary(p.favIconUrl);
        if (cleanIcon !== undefined) return { ...p, favIconUrl: cleanIcon };
        const { favIconUrl: _dropped, ...rest } = p;
        return rest;
      }),
      groups: win.groups.map((g) => ({
        ...g,
        children: stripNodesForSummary(g.children),
      })),
      ungrouped: stripNodesForSummary(win.ungrouped),
    })),
    ...(state.recoverySnapshots && state.recoverySnapshots.length > 0
      ? { recoverySnapshots: state.recoverySnapshots }
      : {}),
  };
}

function updateNodeCollapsed(
  nodes: TreeNode[],
  nodeId: string,
  collapsed: boolean,
): { nodes: TreeNode[]; changed: boolean; found: boolean } {
  let changed = false;
  let found = false;
  const next = nodes.map((node) => {
    const childResult = updateNodeCollapsed(node.children, nodeId, collapsed);
    if (childResult.found) found = true;
    if (node.nodeId === nodeId) {
      found = true;
      if (node.collapsed !== collapsed || childResult.changed) {
        changed = true;
        return { ...node, collapsed, children: childResult.nodes };
      }
      return node;
    }
    if (childResult.changed) {
      changed = true;
      return { ...node, children: childResult.nodes };
    }
    return node;
  });
  return { nodes: changed ? next : nodes, changed, found };
}

function collectLiveNodeIds(windows: WindowTreeSnapshot[]): Set<string> {
  const ids = new Set<string>();
  const walk = (nodes: TreeNode[]) => {
    for (const node of nodes) {
      ids.add(node.nodeId);
      walk(node.children);
    }
  };
  for (const win of windows) {
    for (const p of win.pinnedTabs) ids.add(p.nodeId);
    for (const g of win.groups) {
      ids.add(g.nodeId);
      walk(g.children);
    }
    walk(win.ungrouped);
    if (win.ungrouped.length > 0) {
      ids.add(ungroupedSectionNodeId(win.windowId));
    }
  }
  return ids;
}

function collectWindowTabIds(win: WindowTreeSnapshot): Set<number> {
  const ids = new Set<number>(win.pinnedTabs.map((p) => p.tabId));
  const walk = (nodes: TreeNode[]) => {
    for (const n of nodes) {
      if (n.kind === 'tab') ids.add(n.tabId);
      walk(n.children);
    }
  };
  for (const g of win.groups) walk(g.children);
  walk(win.ungrouped);
  return ids;
}

function buildWarmSnapshotsFromDurable(
  persisted: PersistedWorkspaceSnapshot,
  bindings: LiveBindingMap,
  liveWindows: Array<{ windowId: number; focused: boolean; tabs: ChromeTabSnapshot[]; groups: ChromeGroupSnapshot[] }>,
): WindowTreeSnapshot[] {
  const nodeIdToTabId = new Map<string, number>();
  for (const [tid, nid] of Object.entries(bindings.tabToNodeId)) {
    nodeIdToTabId.set(nid, Number(tid));
  }
  const nodeIdToGroupId = new Map<string, number>();
  for (const [gid, nid] of Object.entries(bindings.groupToNodeId)) {
    nodeIdToGroupId.set(nid, Number(gid));
  }

  const liveGroupById = new Map<number, ChromeGroupSnapshot>();
  const liveTabById = new Map<number, ChromeTabSnapshot>();
  for (const w of liveWindows) {
    for (const g of w.groups) liveGroupById.set(g.id, g);
    for (const t of w.tabs) liveTabById.set(t.id, t);
  }

  const convertNodes = (nodes: PersistedNodeRecord[]): TreeNode[] => {
    const out: TreeNode[] = [];
    for (const node of nodes) {
      const children = convertNodes(node.children);
      if (node.kind === 'folder') {
        out.push({
          nodeId: node.nodeId,
          kind: 'folder',
          title: node.title,
          collapsed: node.collapsed,
          children,
        });
      } else {
        const liveTabId = nodeIdToTabId.get(node.nodeId);
        const liveTab = liveTabId !== undefined ? liveTabById.get(liveTabId) : undefined;
        if (liveTab) {
          out.push({
            nodeId: node.nodeId,
            kind: 'tab',
            tabId: liveTab.id,
            title: liveTab.title || node.title,
            url: liveTab.url || node.rawUrl,
            active: liveTab.active,
            audible: liveTab.audible,
            muted: liveTab.muted,
            discarded: liveTab.discarded,
            collapsed: node.collapsed,
            ...(liveTab.favIconUrl ? { favIconUrl: liveTab.favIconUrl } : {}),
            ...((() => {
              const sv = normalizeSplitViewId(liveTab.splitViewId);
              return sv !== undefined ? { splitViewId: sv } : {};
            })()),
            children,
          });
        } else {
          out.push(...children);
        }
      }
    }
    return out;
  };

  const prevByWindow = new Map<number, WindowTreeSnapshot>();
  for (const pw of persisted.windows) {
    let winId: number | undefined;
    for (const pg of pw.groups) {
      const gid = nodeIdToGroupId.get(pg.nodeId);
      const lg = gid !== undefined ? liveGroupById.get(gid) : undefined;
      if (lg) {
        winId = lg.windowId;
        break;
      }
    }
    if (winId === undefined) {
      const stack = [...pw.ungrouped];
      while (stack.length > 0 && winId === undefined) {
        const item = stack.pop()!;
        if (item.kind === 'tab') {
          const tid = nodeIdToTabId.get(item.nodeId);
          const lt = tid !== undefined ? liveTabById.get(tid) : undefined;
          if (lt) winId = lt.windowId;
        }
        for (const c of item.children) stack.push(c);
      }
    }
    if (winId === undefined) continue;

    const existing = prevByWindow.get(winId) ?? {
      windowId: winId,
      focused: false,
      pinnedTabs: [],
      groups: [],
      ungrouped: [],
      ...(pw.ungroupedCollapsed ? { ungroupedCollapsed: true } : {}),
    };

    for (const pg of pw.groups) {
      const gid = nodeIdToGroupId.get(pg.nodeId);
      const lg = gid !== undefined ? liveGroupById.get(gid) : undefined;
      if (lg && lg.windowId === winId) {
        existing.groups.push({
          nodeId: pg.nodeId,
          kind: 'group',
          chromeGroupId: lg.id,
          title: lg.title || pg.title,
          color: lg.color,
          collapsed: lg.collapsed,
          shared: Boolean(lg.shared),
          children: convertNodes(pg.children),
        });
      }
    }
    existing.ungrouped.push(...convertNodes(pw.ungrouped));
    prevByWindow.set(winId, existing);
  }

  return Array.from(prevByWindow.values());
}

export interface WorkspaceController {
  hydrate(): Promise<WorkspaceState>;
  ensureHydrated(): Promise<WorkspaceState>;
  isHydrated(): boolean;
  onHydrated(listener: () => void): () => void;
  getState(): WorkspaceState;
  handlePortConnect(port: ChromePortLike): void;
  handleExternalEvent(event: ChromeWorkspaceEvent): void;
  executeCommand(command: WorkspaceCommand): Promise<CommandOutcome>;
  flushPendingReconcile(): Promise<void>;
}

interface PortClient {
  port: ChromePortLike;
  disconnected: boolean;
  send(msg: ServerMessage): void;
}

export function createWorkspaceController(
  adapter: ChromePlatformAdapter,
  options: WorkspaceControllerOptions = {},
): WorkspaceController {
  const coalesceMs = options.coalesceMs ?? 75;
  const maxCoalesceMs = options.maxCoalesceMs ?? 300;
  const durableSaveDebounceMs = options.durableSaveDebounceMs ?? 150;
  const autoSettleMsOverride = options.autoSettleMsOverride;
  const persistence = options.persistence;
  const scheduleTimer = (fn: () => void, ms: number): (() => void) => {
    if (options.timers) {
      return options.timers.setTimeout(fn, ms);
    }
    const id = setTimeout(fn, ms);
    return () => clearTimeout(id);
  };
  const nextId = (fallback: () => string): string =>
    options.createId
      ? options.createId()
      : typeof globalThis.crypto?.randomUUID === 'function'
        ? globalThis.crypto.randomUUID()
        : fallback();
  const runTabOp = <T>(op: () => Promise<T>) =>
    options.retryOptions
      ? runChromeTabOpWithRetry(op, options.retryOptions)
      : runChromeTabOpWithRetry(op);

  let state: WorkspaceState = {
    revision: 0,
    windows: [],
    preferences: mergePreferences(DEFAULT_PREFERENCES),
    lastUpdatedAt: 0,
    groupingRules: [],
  };
  let bindings: LiveBindingMap = { tabToNodeId: {}, groupToNodeId: {} };
  let collapsedNodeIds = new Set<string>();
  let undoJournal: PersistedUndoJournal = emptyUndoJournal();
  let diagnosticRecords: DiagnosticRecord[] = [];
  let diagnosticSeq = 0;
  let diagnosticsHydrated = false;
  const pendingDiagnostics: Array<Omit<DiagnosticRecordInput, 'seq' | 'nowMs'> & { nowMs: number }> =
    [];
  let diagWriteChain: Promise<void> = Promise.resolve();
  let pendingEventCount = 0;
  const clients = new Set<PortClient>();

  let hydrationState: 'idle' | 'hydrating' | 'ready' | 'failed' = 'idle';
  let hydrationInFlight: Promise<WorkspaceState> | null = null;
  const hydrationListeners = new Set<() => void>();
  const pendingReplacements: Array<{ addedTabId: number; removedTabId: number }> = [];
  const pendingNavigationOpeners = new Map<number, { openerTabId: number; expiresAt: number }>();
  const pendingLocalPrefEchoes = new Map<string, { count: number; expiresAt: number }>();
  const pendingLocalRuleEchoes = new Map<string, { count: number; expiresAt: number }>();
  const lastFocusedRootByWindow = new Map<number, string>();
  const pendingFocusWindowIds = new Set<number>();
  let pendingFocusAllWindows = false;
  let dismissedSuggestions = new Set<string>();
  let dismissedPromotions = new Set<string>();
  let manualLockedNodeIds = new Set<string>();
  let affinityRecords: AffinityRecord[] = [];
  const tabLastActiveAt = new Map<number, number>();
  const eligibleNewTabIds = new Map<number, number>();
  const autoSettleTimers = new Map<number, () => void>();
  const lastAutoMovedAtByNodeId = new Map<string, number>();
  const tabAutoDiscardableById = new Map<number, boolean>();
  const knownOpenerByTabId = new Map<number, number>();
  const tabRuntimeById = new Map<number, TabRuntimeHint>();

  let coalesceTimer: (() => void) | null = null;
  let firstPendingAt: number | null = null;
  let durableSaveTimer: (() => void) | null = null;
  let mutationChain: Promise<unknown> = Promise.resolve();

  function notifyHydrated() {
    for (const listener of hydrationListeners) {
      listener();
    }
  }

  function enqueueMutation<T>(task: () => Promise<T>): Promise<T> {
    const run = mutationChain.then(task, task);
    mutationChain = run.catch(() => {});
    return run;
  }

  function broadcast(msg: ServerMessage) {
    for (const client of clients) {
      if (!client.disconnected) {
        client.send(msg);
      }
    }
  }

  function broadcastPatch(baseRevision: number) {
    broadcast({
      type: 'patch',
      baseRevision,
      revision: state.revision,
      windows: state.windows,
      preferences: state.preferences,
      lastUpdatedAt: state.lastUpdatedAt,
      ...(state.recoverySnapshots ? { recoverySnapshots: state.recoverySnapshots } : {}),
      ...(state.undoSummary ? { undoSummary: state.undoSummary } : {}),
      ...(state.groupingRules !== undefined ? { groupingRules: state.groupingRules } : {}),
      ...(state.suggestions !== undefined ? { suggestions: state.suggestions } : {}),
      ...(state.rulePromotions !== undefined ? { rulePromotions: state.rulePromotions } : {}),
      ...(state.lockedTabNodeIds !== undefined ? { lockedTabNodeIds: state.lockedTabNodeIds } : {}),
    });
  }

  function enqueueDiagnosticsWrite(): void {
    const snapshot = { version: 1 as const, records: diagnosticRecords.slice() };
    diagWriteChain = diagWriteChain
      .then(() => adapter.setSessionStorage(SESSION_DIAGNOSTICS_KEY, snapshot))
      .catch(() => {
        // Diagnostics are best-effort RAM-only telemetry and must never interrupt commands.
      });
  }

  function finishDiagnosticHydration(rawDiagnostics: unknown): void {
    if (diagnosticsHydrated) return;
    diagnosticsHydrated = true;
    diagnosticRecords = parseDiagnosticBuffer(rawDiagnostics);
    diagnosticSeq = diagnosticRecords.reduce((max, r) => Math.max(max, r.seq), 0);
    if (pendingDiagnostics.length === 0) return;
    const toDrain = pendingDiagnostics.splice(0, pendingDiagnostics.length);
    for (const entry of toDrain) {
      diagnosticSeq += 1;
      const rec = createDiagnosticRecord({
        ...entry,
        seq: diagnosticSeq,
      });
      diagnosticRecords = appendDiagnosticRecord(diagnosticRecords, rec);
    }
    enqueueDiagnosticsWrite();
  }

  function recordDiagnostic(input: Omit<DiagnosticRecordInput, 'seq' | 'nowMs'>): void {
    try {
      const nowMs = adapter.now();
      if (!diagnosticsHydrated) {
        if (pendingDiagnostics.length >= MAX_DIAGNOSTIC_RECORDS) {
          pendingDiagnostics.shift();
        }
        pendingDiagnostics.push({ ...input, nowMs });
        return;
      }
      diagnosticSeq += 1;
      const rec = createDiagnosticRecord({
        ...input,
        seq: diagnosticSeq,
        nowMs,
      });
      diagnosticRecords = appendDiagnosticRecord(diagnosticRecords, rec);
      enqueueDiagnosticsWrite();
    } catch {
      // Never throw from diagnostic collection.
    }
  }

  async function safeSetSession(key: string, value: unknown): Promise<void> {
    try {
      await adapter.setSessionStorage(key, value);
    } catch (err) {
      console.warn(`[nested-tabs] Failed to write session key "${key}":`, err);
    }
  }

  async function persistSessionSummary(): Promise<void> {
    await safeSetSession(SESSION_SUMMARY_KEY, buildSessionSummary(state));
  }

  async function persistBindings(): Promise<void> {
    await safeSetSession(SESSION_BINDINGS_KEY, bindings);
  }

  async function persistCollapsed(): Promise<void> {
    await safeSetSession(SESSION_COLLAPSED_KEY, Array.from(collapsedNodeIds));
  }

  async function persistFocusRoots(): Promise<void> {
    await safeSetSession(
      SESSION_FOCUS_ROOTS_KEY,
      Object.fromEntries(lastFocusedRootByWindow.entries()),
    );
  }

  async function persistDismissedSuggestions(): Promise<void> {
    await safeSetSession(SESSION_DISMISSED_SUGGESTIONS_KEY, Array.from(dismissedSuggestions));
  }

  async function persistManualLocks(): Promise<void> {
    await safeSetSession(SESSION_MANUAL_LOCKS_KEY, Array.from(manualLockedNodeIds));
  }

  async function persistDismissedPromotions(): Promise<void> {
    await safeSetSession(SESSION_DISMISSED_PROMOTIONS_KEY, Array.from(dismissedPromotions));
  }

  async function persistTabActivity(): Promise<void> {
    await safeSetSession(
      SESSION_TAB_ACTIVITY_KEY,
      Object.fromEntries(tabLastActiveAt.entries()),
    );
  }

  async function persistAffinityRecords(): Promise<void> {
    try {
      await adapter.setLocalStorage(LOCAL_AFFINITY_KEY, affinityRecords);
    } catch (err) {
      console.warn('[nested-tabs] Failed to persist affinity records:', err);
    }
  }

  async function syncIdleDiscardAlarm(): Promise<void> {
    if (state.preferences.lifecycle.idleDiscardEnabled) {
      if (adapter.setPeriodicAlarm) {
        await adapter.setPeriodicAlarm(
          IDLE_DISCARD_ALARM_NAME,
          Math.max(1, Math.min(state.preferences.lifecycle.idleDiscardMinutes, 15)),
        );
      }
    } else if (adapter.clearAlarm) {
      await adapter.clearAlarm(IDLE_DISCARD_ALARM_NAME);
    }
  }

  function computePromotions(rules: GroupingRule[], prefs: Preferences) {
    if (!prefs.grouping.rulePromotionPrompts) return [];
    return computeRulePromotions(affinityRecords, rules, dismissedPromotions);
  }

  function computeWorkspaceSuggestions(
    windows: WindowTreeSnapshot[],
    preferences: Preferences,
    rules: GroupingRule[],
  ): AssistedSuggestion[] {
    if (preferences.grouping.mode === 'manual') return [];
    const compiledRules = compileGroupingRules(rules, validateDomainWithTldts);
    const out: AssistedSuggestion[] = [];
    for (const win of windows) {
      const evaluated = evaluateWindowSuggestions({
        window: win,
        settings: preferences.grouping,
        compiledRules,
        extractDomain: extractRegistrableDomainWithTldts,
        domainExtractorTag: 'tldts',
        openerByTabId: knownOpenerByTabId,
        tabRuntimeById,
        dismissedKeys: dismissedSuggestions,
        affinityRecords,
        lockedTabNodeIds: manualLockedNodeIds,
      });
      if (preferences.grouping.mode === 'auto') {
        for (const s of evaluated) {
          if (
            eligibleNewTabIds.has(s.tabId) &&
            (s.band === 'would-auto' || s.band === 'rule-match')
          ) {
            continue;
          }
          out.push(s);
        }
      } else {
        out.push(...evaluated);
      }
    }
    return out;
  }

  function clearSmartAutoTimersAndEligibility(): void {
    for (const cancel of autoSettleTimers.values()) {
      cancel();
    }
    autoSettleTimers.clear();
    eligibleNewTabIds.clear();
  }

  function scheduleSmartAutoForTab(tabId: number, reset = false) {
    if (state.preferences.grouping.mode !== 'auto') return;
    const existing = autoSettleTimers.get(tabId);
    if (existing !== undefined) {
      if (!reset) return;
      existing();
      autoSettleTimers.delete(tabId);
    }
    const delay = autoSettleMsOverride ?? state.preferences.grouping.settleDebounceMs;
    const cancel = scheduleTimer(() => {
      autoSettleTimers.delete(tabId);
      void enqueueMutation(() => runSmartAutoForTabLocked(tabId)).catch((err) => {
        console.warn('[nested-tabs] Smart Auto failed:', err);
      });
    }, delay);
    autoSettleTimers.set(tabId, cancel);
  }

  async function runSmartAutoForTabLocked(tabId: number): Promise<void> {
    if (state.preferences.grouping.mode !== 'auto') return;
    const exp = eligibleNewTabIds.get(tabId);
    if (exp === undefined || exp <= adapter.now()) {
      eligibleNewTabIds.delete(tabId);
      return;
    }

    const liveTabs = await adapter.getTabs();
    const lt = liveTabs.find((t) => t.id === tabId);
    if (
      !lt ||
      lt.pinned ||
      lt.active ||
      lt.audible ||
      lt.groupId !== -1 ||
      lt.autoDiscardable === false ||
      normalizeSplitViewId(lt.splitViewId) !== undefined
    ) {
      return;
    }

    const win = state.windows.find((w) => w.windowId === lt.windowId);
    if (!win) return;
    const tabNode = win.ungrouped.find((n) => n.kind === 'tab' && n.tabId === tabId);
    if (!tabNode || tabNode.kind !== 'tab') return;
    const subtreeTabNodes: TabNode[] = [];
    collectTabNodesInSubtree(tabNode, subtreeTabNodes);
    const liveTabById = new Map(liveTabs.map((t) => [t.id, t]));
    if (hasSplitViewTab(tabNode)) return;
    for (const tn of subtreeTabNodes) {
      if (manualLockedNodeIds.has(tn.nodeId)) return;
      const liveSub = liveTabById.get(tn.tabId);
      if (
        !liveSub ||
        liveSub.pinned ||
        liveSub.active ||
        liveSub.audible ||
        liveSub.groupId !== -1 ||
        liveSub.autoDiscardable === false ||
        normalizeSplitViewId(liveSub.splitViewId) !== undefined
      ) {
        return;
      }
    }
    const lastMoved = lastAutoMovedAtByNodeId.get(tabNode.nodeId) ?? 0;
    if (adapter.now() - lastMoved < 30_000) return;

    const compiledRules = compileGroupingRules(
      state.groupingRules ?? [],
      validateDomainWithTldts,
    );
    const candidates = evaluateWindowSuggestions({
      window: win,
      settings: { ...state.preferences.grouping, mode: 'auto' },
      compiledRules,
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
      openerByTabId: knownOpenerByTabId,
      tabRuntimeById,
      dismissedKeys: dismissedSuggestions,
      affinityRecords,
      lockedTabNodeIds: manualLockedNodeIds,
    });
    const pick = candidates.find(
      (s) => s.tabId === tabId && (s.band === 'would-auto' || s.band === 'rule-match'),
    );
    if (!pick) return;

    eligibleNewTabIds.delete(tabId);
    lastAutoMovedAtByNodeId.set(tabNode.nodeId, adapter.now());
    const smartAutoOutcome = await runUndoable(`Smart Auto: ${pick.targetGroupTitle}`, async () => {
      if (pick.targetGroupNodeId) {
        const grp = win.groups.find((g) => g.nodeId === pick.targetGroupNodeId);
        if (!grp || grp.shared) {
          return {
            ok: false,
            revision: state.revision,
            error: {
              code: 'GROUP_UNAVAILABLE',
              message: 'Target group is missing or shared.',
            },
          };
        }
        const mutability = await resolveGroupMutability(grp.chromeGroupId, grp);
        if (mutability !== 'mutable') {
          return {
            ok: false,
            revision: state.revision,
            error: {
              code: 'GROUP_NOT_MUTABLE',
              message: 'Target group cannot be modified.',
            },
          };
        }
        const targetFolder = pick.targetFolderNodeId
          ? findFolderByIdInTree(grp.children, pick.targetFolderNodeId)
          : undefined;
        const moveRes = moveNodeInWindow(win, {
          nodeId: tabNode.nodeId,
          targetParentId: targetFolder ? targetFolder.nodeId : grp.nodeId,
          moveMode: 'subtree',
        });
        return commitWindowMutation(moveRes, true);
      }
      if (!adapter.groupTabs) {
        return {
          ok: false,
          revision: state.revision,
          error: {
            code: 'GROUP_API_UNAVAILABLE',
            message: 'Tab grouping API is unavailable.',
          },
        };
      }
      const subtreeTabIds = collectDfsTabIds([tabNode]);
      const groupRes = await runTabOp(() => adapter.groupTabs!(subtreeTabIds));
      if (!groupRes.ok || groupRes.value === -1) {
        return {
          ok: false,
          revision: state.revision,
          error: {
            code: 'GROUP_CREATE_FAILED',
            message: 'Could not create a new tab group.',
          },
        };
      }
      const newGroupId = groupRes.value;
      const rollbackNewGroup = async () => {
        if (adapter.ungroupTabs) {
          await runTabOp(() => adapter.ungroupTabs!(subtreeTabIds));
        }
        await reconcileFromChromeLocked(undefined, false);
      };
      if (adapter.updateTabGroupMeta) {
        const metaRes = await runTabOp(() =>
          adapter.updateTabGroupMeta!(newGroupId, {
            title: pick.targetGroupTitle,
            color: pick.targetGroupColor,
          }),
        );
        if (!metaRes.ok) {
          await rollbackNewGroup();
          return {
            ok: false,
            revision: state.revision,
            error: {
              code: 'GROUP_META_FAILED',
              message: 'Could not update title or color on the new group.',
            },
          };
        }
      }
      await reconcileFromChromeLocked(undefined, false);
      const updatedWin = state.windows.find((w) => w.windowId === win.windowId);
      const newGrp = updatedWin?.groups.find((g) => g.chromeGroupId === newGroupId);
      if (!updatedWin || !newGrp) {
        await rollbackNewGroup();
        return {
          ok: false,
          revision: state.revision,
          error: {
            code: 'GROUP_SYNC_FAILED',
            message: 'New tab group could not be found after syncing.',
          },
        };
      }
      if (pick.targetFolderTitle) {
        const created = createFolderInWindow(updatedWin, {
          parentId: newGrp.nodeId,
          title: pick.targetFolderTitle.trim(),
          ...(options.createId ? { createId: options.createId } : {}),
        });
        if (!created.ok || !created.createdNodeId) {
          await rollbackNewGroup();
          return {
            ok: false,
            revision: state.revision,
            error: {
              code: 'FOLDER_CREATE_FAILED',
              message: 'Could not create target folder inside the new group.',
            },
          };
        }
        const moved = moveNodeInWindow(created.window, {
          nodeId: tabNode.nodeId,
          targetParentId: created.createdNodeId,
          moveMode: 'subtree',
        });
        const commitRes = await commitWindowMutation(moved, true);
        if (!commitRes.ok) {
          await rollbackNewGroup();
          return commitRes;
        }
        return commitRes;
      }
      return { ok: true, revision: state.revision };
    });
    if (!smartAutoOutcome.ok) {
      recordDiagnostic({
        kind: 'sw.smart_auto',
        outcome: 'error',
        errorCode: smartAutoOutcome.error.code,
      });
      console.warn(
        '[nested-tabs] Smart Auto skipped:',
        smartAutoOutcome.error.code,
        smartAutoOutcome.error.message,
      );
    } else {
      recordDiagnostic({ kind: 'sw.smart_auto', outcome: 'ok' });
    }
  }

  async function runIdleDiscardLocked(windowId?: number): Promise<number> {
    if (!adapter.discardTab) return 0;
    const now = adapter.now();
    const minIdleMs = state.preferences.lifecycle.idleDiscardMinutes * 60_000;
    const [liveTabs, liveGroups] = await Promise.all([
      adapter.getTabs(),
      adapter.getTabGroups(),
    ]);
    const sharedGroupIds = new Set(liveGroups.filter((g) => g.shared).map((g) => g.id));
    let discardedCount = 0;

    for (const t of liveTabs) {
      if (windowId !== undefined && t.windowId !== windowId) continue;
      if (
        t.active ||
        t.pinned ||
        t.audible ||
        t.discarded ||
        t.autoDiscardable === false ||
        normalizeSplitViewId(t.splitViewId) !== undefined ||
        (t.groupId !== -1 && sharedGroupIds.has(t.groupId))
      ) {
        continue;
      }
      const nodeId = bindings.tabToNodeId[String(t.id)];
      if (nodeId && manualLockedNodeIds.has(nodeId)) continue;
      const lastSeen = t.lastAccessed ?? tabLastActiveAt.get(t.id) ?? now;
      if (now - lastSeen < minIdleMs) continue;
      const res = await runTabOp(() => adapter.discardTab!(t.id));
      if (res.ok) discardedCount += 1;
    }

    if (discardedCount > 0) {
      await reconcileFromChromeLocked(undefined, false);
    }
    return discardedCount;
  }

  async function saveDurableNow(): Promise<void> {
    if (!persistence) return;
    if (durableSaveTimer !== null) {
      durableSaveTimer();
      durableSaveTimer = null;
    }
    const snapshot = serializeWorkspaceForPersistence(
      state.windows,
      collapsedNodeIds,
      adapter.now(),
    );
    await persistence.saveLatest(snapshot);
  }

  function scheduleDurableSave() {
    if (!persistence) return;
    if (durableSaveTimer !== null) {
      durableSaveTimer();
    }
    durableSaveTimer = scheduleTimer(() => {
      durableSaveTimer = null;
      void saveDurableNow().catch((err) => {
        console.warn('[nested-tabs] Debounced durable save failed:', err);
      });
    }, durableSaveDebounceMs);
  }

  function recordNavigationOpener(tabId: number, sourceTabId: number) {
    const now = adapter.now();
    for (const [k, entry] of pendingNavigationOpeners) {
      if (entry.expiresAt <= now) pendingNavigationOpeners.delete(k);
    }
    if (pendingNavigationOpeners.size >= MAX_PENDING_OPENERS) {
      const oldestKey = pendingNavigationOpeners.keys().next().value;
      if (oldestKey !== undefined) pendingNavigationOpeners.delete(oldestKey);
    }
    pendingNavigationOpeners.set(tabId, {
      openerTabId: sourceTabId,
      expiresAt: now + OPENER_TTL_MS,
    });
    knownOpenerByTabId.set(tabId, sourceTabId);
  }

  function consumeNavigationOpener(tabId: number): number | undefined {
    const entry = pendingNavigationOpeners.get(tabId);
    if (!entry) return undefined;
    pendingNavigationOpeners.delete(tabId);
    if (entry.expiresAt <= adapter.now()) return undefined;
    return entry.openerTabId;
  }

  function rebindOpenerMapsOnReplace(addedTabId: number, removedTabId: number) {
    const oldKnownOpener = knownOpenerByTabId.get(removedTabId);
    if (oldKnownOpener !== undefined) {
      knownOpenerByTabId.delete(removedTabId);
      knownOpenerByTabId.set(addedTabId, oldKnownOpener);
    }
    for (const [childId, openerId] of Array.from(knownOpenerByTabId.entries())) {
      if (openerId === removedTabId) {
        knownOpenerByTabId.set(childId, addedTabId);
      }
    }
    const oldPending = pendingNavigationOpeners.get(removedTabId);
    if (oldPending !== undefined) {
      pendingNavigationOpeners.delete(removedTabId);
      pendingNavigationOpeners.set(addedTabId, oldPending);
    }
    for (const [childId, entry] of Array.from(pendingNavigationOpeners.entries())) {
      if (entry.openerTabId === removedTabId) {
        pendingNavigationOpeners.set(childId, {
          openerTabId: addedTabId,
          expiresAt: entry.expiresAt,
        });
      }
    }
  }

  function findNodeInSubtreeList(nodes: TreeNode[], nodeId: string): TreeNode | undefined {
    const stack: TreeNode[] = [];
    for (let i = nodes.length - 1; i >= 0; i--) stack.push(nodes[i]!);
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (node.nodeId === nodeId) return node;
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!);
    }
    return undefined;
  }

  function findEnclosingGroupInWindow(
    win: WindowTreeSnapshot,
    nodeId: string,
  ): GroupNode | undefined {
    return win.groups.find(
      (g) => g.nodeId === nodeId || findNodeInSubtreeList(g.children, nodeId) !== undefined,
    );
  }

  function findNodeInWindow(win: WindowTreeSnapshot, nodeId: string): TreeNode | undefined {
    for (const grp of win.groups) {
      const found = findNodeInSubtreeList(grp.children, nodeId);
      if (found) return found;
    }
    return findNodeInSubtreeList(win.ungrouped, nodeId);
  }

  function collectTabNodesInSubtree(node: TreeNode, out: TabNode[]): void {
    if (node.kind === 'tab') {
      out.push(node);
    }
    for (const child of node.children) {
      collectTabNodesInSubtree(child, out);
    }
  }

  function findFolderByIdInTree(nodes: TreeNode[], nodeId: string): FolderNode | undefined {
    const stack: TreeNode[] = [];
    for (let i = nodes.length - 1; i >= 0; i--) stack.push(nodes[i]!);
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (node.kind === 'folder' && node.nodeId === nodeId) return node;
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!);
    }
    return undefined;
  }

  function findFolderByTitleInTree(nodes: TreeNode[], lowerTitle: string): FolderNode | undefined {
    const stack: TreeNode[] = [];
    for (let i = nodes.length - 1; i >= 0; i--) stack.push(nodes[i]!);
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (node.kind === 'folder' && node.title.trim().toLowerCase() === lowerTitle) return node;
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!);
    }
    return undefined;
  }

  function collectDfsTabIds(nodes: TreeNode[]): number[] {
    const ids: number[] = [];
    const walk = (list: TreeNode[]) => {
      for (const node of list) {
        if (node.kind === 'tab') ids.push(node.tabId);
        walk(node.children);
      }
    };
    walk(nodes);
    return ids;
  }

  function sanitizeRestorableUrl(raw: string): string {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.toString();
      }
    } catch {
      // fall through to about:blank
    }
    return 'about:blank';
  }

  function allocateNodeId(preferred: string, usedIds: Set<string>): string {
    if (preferred && !usedIds.has(preferred)) {
      usedIds.add(preferred);
      return preferred;
    }
    const base = nextId(() => `rec-${adapter.now()}-${usedIds.size}`);
    let generated = base;
    let suffix = usedIds.size;
    while (usedIds.has(generated)) {
      generated = `${base}-${suffix++}`;
    }
    usedIds.add(generated);
    return generated;
  }

  async function resolveGroupMutability(
    chromeGroupId: number,
    fallbackGroup?: { shared?: boolean },
  ): Promise<'mutable' | 'shared' | 'missing'> {
    if (adapter.getTabGroup) {
      const liveGroup = await adapter.getTabGroup(chromeGroupId);
      if (!liveGroup) {
        return fallbackGroup?.shared ? 'shared' : 'missing';
      }
      return canMutateChromeGroup(liveGroup) ? 'mutable' : 'shared';
    }
    return fallbackGroup?.shared ? 'shared' : 'mutable';
  }

  async function syncPhysicalTabProjection(
    win: WindowTreeSnapshot,
    movedTabIds: number[] | undefined,
    targetChromeGroupId: number | null | undefined,
  ): Promise<{ ok: true } | { ok: false; error: CommandError }> {
    const protectedTabIds = new Set<number>();
    for (const g of win.groups) {
      if (g.shared) {
        for (const tid of collectDfsTabIds(g.children)) protectedTabIds.add(tid);
      }
    }
    const markSplit = (nodes: TreeNode[]) => {
      for (const n of nodes) {
        if (n.kind === 'tab' && n.splitViewId !== undefined) protectedTabIds.add(n.tabId);
        markSplit(n.children);
      }
    };
    for (const g of win.groups) markSplit(g.children);
    markSplit(win.ungrouped);

    const eligibleMovedIds = (movedTabIds ?? []).filter((id) => !protectedTabIds.has(id));
    if (eligibleMovedIds.length > 0 && targetChromeGroupId !== undefined) {
      if (targetChromeGroupId !== null && adapter.groupTabs) {
        const mutability = await resolveGroupMutability(
          targetChromeGroupId,
          win.groups.find((g) => g.chromeGroupId === targetChromeGroupId),
        );
        if (mutability === 'shared') {
          return {
            ok: false,
            error: {
              code: 'SHARED_GROUP',
              message: 'Shared tab groups are read-only for automated moves.',
            },
          };
        }
        if (mutability === 'missing') {
          return {
            ok: false,
            error: {
              code: 'GROUP_NOT_FOUND',
              message: `Tab group ${targetChromeGroupId} no longer exists.`,
            },
          };
        }
        const groupRes = await runTabOp(() =>
          adapter.groupTabs!(eligibleMovedIds, targetChromeGroupId),
        );
        if (!groupRes.ok) {
          console.warn(
            `[nested-tabs] Failed to group tabs into ${targetChromeGroupId}:`,
            groupRes.message,
          );
          return {
            ok: false,
            error: { code: groupRes.code, message: groupRes.message },
          };
        }
      } else if (targetChromeGroupId === null && adapter.ungroupTabs) {
        const ungroupRes = await runTabOp(() =>
          adapter.ungroupTabs!(eligibleMovedIds),
        );
        if (!ungroupRes.ok) {
          console.warn('[nested-tabs] Failed to ungroup tabs:', ungroupRes.message);
          return {
            ok: false,
            error: { code: ungroupRes.code, message: ungroupRes.message },
          };
        }
      }
    }

    if (!adapter.moveTab) return { ok: true };

    const allTabs = await adapter.getTabs();
    for (const t of allTabs) {
      if (t.windowId === win.windowId && normalizeSplitViewId(t.splitViewId) !== undefined) {
        protectedTabIds.add(t.id);
      }
    }
    const pinnedCount = allTabs.filter((t) => t.windowId === win.windowId && t.pinned).length;
    const strip = allTabs
      .filter((t) => t.windowId === win.windowId && !t.pinned)
      .sort((a, b) => a.index - b.index);

    const moveInStrip = async (tabId: number, targetPos: number) => {
      const curPos = strip.findIndex((t) => t.id === tabId);
      if (curPos === -1 || curPos === targetPos) return;
      const clamped = Math.max(0, Math.min(strip.length - 1, targetPos));
      if (curPos === clamped) return;
      const moveRes = await runTabOp(() =>
        adapter.moveTab!(tabId, pinnedCount + clamped),
      );
      if (moveRes.ok) {
        const [moved] = strip.splice(curPos, 1);
        strip.splice(clamped, 0, moved!);
      } else {
        console.warn(`[nested-tabs] Failed to move tab ${tabId}:`, moveRes.message);
      }
    };

    // Reorder tabs strictly inside each native group's existing contiguous slot.
    for (const g of win.groups) {
      if (g.shared) continue;
      const desiredGroupIds = collectDfsTabIds(g.children);
      if (desiredGroupIds.some((id) => protectedTabIds.has(id))) continue;

      const groupPositions: number[] = [];
      const liveGroupTabIds = new Set<number>();
      for (let i = 0; i < strip.length; i++) {
        const t = strip[i]!;
        if (t.groupId === g.chromeGroupId) {
          groupPositions.push(i);
          liveGroupTabIds.add(t.id);
        }
      }
      if (groupPositions.length < 2) continue;
      if (groupPositions.some((pos) => protectedTabIds.has(strip[pos]!.id))) continue;
      const firstPos = groupPositions[0]!;
      const lastPos = groupPositions[groupPositions.length - 1]!;
      if (lastPos - firstPos + 1 !== groupPositions.length) continue;

      const orderedIds = desiredGroupIds.filter((id) => liveGroupTabIds.has(id));
      const currentGroupIds = groupPositions.map((pos) => strip[pos]!.id);
      if (currentGroupIds.length === orderedIds.length) {
        const plannedMoves = planMinimalContiguousMoves(currentGroupIds, orderedIds);
        for (const step of plannedMoves) {
          await moveInStrip(step.tabId, firstPos + step.toOffset);
        }
      } else if (orderedIds.length >= 2) {
        const desiredSet = new Set(orderedIds);
        const presentCurrent = currentGroupIds.filter((id) => desiredSet.has(id));
        if (presentCurrent.some((id, i) => id !== orderedIds[i])) {
          await applyAnchorMoves(orderedIds, computeLisKeepSet(presentCurrent, orderedIds));
        }
      }
    }

    async function applyAnchorMoves(orderedIds: number[], keepSet: Set<number>) {
      for (let r = 0; r < orderedIds.length; r++) {
        const curId = orderedIds[r]!;
        if (keepSet.has(curId)) continue;
        const curPos = strip.findIndex((t) => t.id === curId);
        if (curPos === -1) continue;
        let targetPos: number;
        if (r === 0) {
          const firstKept = orderedIds.find((id) => keepSet.has(id));
          const anchorPos = firstKept !== undefined ? strip.findIndex((t) => t.id === firstKept) : 0;
          if (anchorPos === -1) continue;
          targetPos = curPos < anchorPos ? anchorPos - 1 : anchorPos;
        } else {
          const prevId = orderedIds[r - 1]!;
          const anchorPos = strip.findIndex((t) => t.id === prevId);
          if (anchorPos === -1) continue;
          targetPos = curPos < anchorPos ? anchorPos : anchorPos + 1;
        }
        await moveInStrip(curId, targetPos);
      }
    }

    // Reorder ungrouped tabs safely without moving into any group's interior.
    const rawDesiredUngrouped = collectDfsTabIds(win.ungrouped);
    if (
      !rawDesiredUngrouped.some((id) => protectedTabIds.has(id)) &&
      !strip.some((t) => t.groupId === -1 && protectedTabIds.has(t.id))
    ) {
      const liveUngroupedIds = new Set(strip.filter((t) => t.groupId === -1).map((t) => t.id));
      const desiredUngrouped = rawDesiredUngrouped.filter((id) => liveUngroupedIds.has(id));
      const curUngrouped = strip.filter((t) => t.groupId === -1).map((t) => t.id);
      if (
        curUngrouped.length === desiredUngrouped.length &&
        curUngrouped.some((id, i) => id !== desiredUngrouped[i])
      ) {
        await applyAnchorMoves(desiredUngrouped, computeLisKeepSet(curUngrouped, desiredUngrouped));
      }
    }
    return { ok: true };
  }

  async function reconcileFromChromeLocked(
    prevWindowsOverride?: WindowTreeSnapshot[],
    allowOpenerNesting = true,
  ): Promise<WorkspaceState> {
    const reconcileStartMs = adapter.now();
    const [windowsRaw, tabsAll, groupsAll] = await Promise.all([
      adapter.getWindows(),
      adapter.getTabs(),
      adapter.getTabGroups(),
    ]);

    const normalWindowIds = new Set(windowsRaw.map((w) => w.id));
    const tabs = tabsAll.filter((t) => normalWindowIds.has(t.windowId));
    const groups = groupsAll.filter((g) => normalWindowIds.has(g.windowId));

    const prevList = prevWindowsOverride ?? state.windows;
    const prevByWindow = new Map<number, WindowTreeSnapshot>();
    const prevGroupsByChromeId = new Map<number, GroupNode>();
    const prevTabIds = new Set<number>();
    for (const w of prevList) {
      prevByWindow.set(w.windowId, w);
      for (const g of w.groups) prevGroupsByChromeId.set(g.chromeGroupId, g);
      for (const tid of collectWindowTabIds(w)) prevTabIds.add(tid);
    }

    const tabsByWindow = new Map<number, ChromeTabSnapshot[]>();
    for (const tab of tabs) {
      let bucket = tabsByWindow.get(tab.windowId);
      if (!bucket) {
        bucket = [];
        tabsByWindow.set(tab.windowId, bucket);
      }
      bucket.push(tab);
    }

    const groupsByWindow = new Map<number, ChromeGroupSnapshot[]>();
    for (const group of groups) {
      let bucket = groupsByWindow.get(group.windowId);
      if (!bucket) {
        bucket = [];
        groupsByWindow.set(group.windowId, bucket);
      }
      bucket.push(group);
    }

    let nextBindings: LiveBindingMap = {
      tabToNodeId: { ...bindings.tabToNodeId },
      groupToNodeId: { ...bindings.groupToNodeId },
    };

    const groupsToAssign: Array<{ tabId: number; groupId: number }> = [];
    const projectedWindowIds = new Set<number>();
    const openerPlansByWin = new Map<
      number,
      Array<{
        tabId: number;
        openerTabId: number;
        targetChromeGroupId: number | null;
        expandedNodeIds: string[];
      }>
    >();
    let collapsedPruned = false;
    const nextWindows: WindowTreeSnapshot[] = windowsRaw.map((win) => {
      const winTabs = tabsByWindow.get(win.id) ?? [];
      const winGroups = groupsByWindow.get(win.id) ?? [];
      const prevForWin = prevByWindow.get(win.id);
      const crossWindowGroups = winGroups
        .filter(
          (g) =>
            prevGroupsByChromeId.has(g.id) &&
            !prevForWin?.groups.some((pg) => pg.chromeGroupId === g.id),
        )
        .map((g) => prevGroupsByChromeId.get(g.id)!);
      const effectivePrev: WindowTreeSnapshot | undefined =
        crossWindowGroups.length > 0
          ? {
              windowId: win.id,
              focused: win.focused,
              pinnedTabs: prevForWin?.pinnedTabs ?? [],
              groups: [...(prevForWin?.groups ?? []), ...crossWindowGroups],
              ungrouped: prevForWin?.ungrouped ?? [],
              ...(prevForWin?.ungroupedCollapsed ? { ungroupedCollapsed: true } : {}),
            }
          : prevForWin;

      const reconciled = reconcileWindowFromChrome({
        windowId: win.id,
        focused: win.focused,
        tabs: winTabs,
        groups: winGroups,
        ...(effectivePrev !== undefined ? { previousSnapshot: effectivePrev } : {}),
        bindings: nextBindings,
        collapsedNodeIds,
        pruneStaleBindings: false,
        ...(options.createId ? { createId: options.createId } : {}),
      });
      nextBindings = reconciled.bindings;
      let snap = reconciled.snapshot;

      if (allowOpenerNesting && state.preferences.behavior.nestUnderOpener) {
        const winPlans: Array<{
          tabId: number;
          openerTabId: number;
          targetChromeGroupId: number | null;
          expandedNodeIds: string[];
        }> = [];
        for (const tab of winTabs) {
          if (tab.pinned) continue;
          const navOpener = consumeNavigationOpener(tab.id);
          const isNewTab = !prevTabIds.has(tab.id);
          const openerTabId = navOpener ?? (isNewTab ? tab.openerTabId : undefined);
          if (openerTabId === undefined) continue;
          const nestRes = nestNewTabUnderOpener(snap, tab.id, openerTabId);
          if (nestRes.nested) {
            snap = nestRes.window;
            winPlans.push({
              tabId: tab.id,
              openerTabId,
              targetChromeGroupId: nestRes.targetChromeGroupId,
              expandedNodeIds: nestRes.expandedNodeIds,
            });
            projectedWindowIds.add(win.id);
            if (nestRes.targetChromeGroupId !== null && tab.groupId !== nestRes.targetChromeGroupId) {
              groupsToAssign.push({ tabId: tab.id, groupId: nestRes.targetChromeGroupId });
            }
          }
        }
        if (winPlans.length > 0) {
          openerPlansByWin.set(win.id, winPlans);
        }
      }

      return snap;
    });

    // Sync any newly auto-nested tabs into their opener's native Chrome tab group, then project once per window
    const failedGroupIds = new Set<number>();
    if (adapter.groupTabs && groupsToAssign.length > 0) {
      const byGroup = new Map<number, number[]>();
      for (const assign of groupsToAssign) {
        const list = byGroup.get(assign.groupId) ?? [];
        if (!list.includes(assign.tabId)) list.push(assign.tabId);
        byGroup.set(assign.groupId, list);
      }
      for (const [groupId, tabIds] of byGroup) {
        const targetWin = nextWindows.find((w) =>
          w.groups.some((g) => g.chromeGroupId === groupId),
        );
        const mutability = await resolveGroupMutability(
          groupId,
          targetWin?.groups.find((g) => g.chromeGroupId === groupId),
        );
        if (mutability !== 'mutable') {
          failedGroupIds.add(groupId);
          continue;
        }
        const res = await runTabOp(() => adapter.groupTabs!(tabIds, groupId));
        if (!res.ok) {
          console.warn(
            `[nested-tabs] Failed to assign opener tabs to group ${groupId}:`,
            res.message,
          );
          failedGroupIds.add(groupId);
        }
      }
    }

    let liveTabsForCleanup = tabs;
    let liveGroupsForCleanup = groups;
    if (failedGroupIds.size === 0) {
      for (const plans of openerPlansByWin.values()) {
        for (const plan of plans) {
          for (const expandedId of plan.expandedNodeIds) {
            if (collapsedNodeIds.delete(expandedId)) collapsedPruned = true;
          }
        }
      }
    } else {
      const [freshTabsAll, freshGroupsAll] = await Promise.all([
        adapter.getTabs(),
        adapter.getTabGroups(),
      ]);
      const freshTabs = freshTabsAll.filter((t) => normalWindowIds.has(t.windowId));
      const freshGroups = freshGroupsAll.filter((g) => normalWindowIds.has(g.windowId));
      liveTabsForCleanup = freshTabs;
      liveGroupsForCleanup = freshGroups;

      for (let i = 0; i < nextWindows.length; i++) {
        const winId = nextWindows[i]!.windowId;
        const plans = openerPlansByWin.get(winId) ?? [];
        const hasFailedPlan = plans.some(
          (p) => p.targetChromeGroupId !== null && failedGroupIds.has(p.targetChromeGroupId),
        );
        if (!hasFailedPlan) {
          for (const plan of plans) {
            for (const expandedId of plan.expandedNodeIds) {
              if (collapsedNodeIds.delete(expandedId)) collapsedPruned = true;
            }
          }
          const winRaw = windowsRaw.find((w) => w.id === winId);
          if (winRaw) {
            const synced = reconcileWindowFromChrome({
              windowId: winRaw.id,
              focused: winRaw.focused,
              tabs: freshTabs.filter((t) => t.windowId === winRaw.id),
              groups: freshGroups.filter((g) => g.windowId === winRaw.id),
              previousSnapshot: nextWindows[i]!,
              bindings: nextBindings,
              collapsedNodeIds,
              pruneStaleBindings: false,
              ...(options.createId ? { createId: options.createId } : {}),
            });
            nextBindings = synced.bindings;
            nextWindows[i] = synced.snapshot;
          }
          continue;
        }

        const winRaw = windowsRaw.find((w) => w.id === winId);
        if (!winRaw) {
          projectedWindowIds.delete(winId);
          continue;
        }
        const prevForWinRaw = prevByWindow.get(winRaw.id);
        const fallback = reconcileWindowFromChrome({
          windowId: winRaw.id,
          focused: winRaw.focused,
          tabs: freshTabs.filter((t) => t.windowId === winRaw.id),
          groups: freshGroups.filter((g) => g.windowId === winRaw.id),
          ...(prevForWinRaw !== undefined ? { previousSnapshot: prevForWinRaw } : {}),
          bindings: nextBindings,
          collapsedNodeIds,
          pruneStaleBindings: false,
          ...(options.createId ? { createId: options.createId } : {}),
        });
        nextBindings = fallback.bindings;
        let rebuiltSnap = fallback.snapshot;
        let anySucceeded = false;

        for (const plan of plans) {
          if (plan.targetChromeGroupId !== null && failedGroupIds.has(plan.targetChromeGroupId)) {
            continue;
          }
          const replayed = nestNewTabUnderOpener(rebuiltSnap, plan.tabId, plan.openerTabId);
          if (replayed.nested) {
            rebuiltSnap = replayed.window;
            anySucceeded = true;
            for (const expandedId of replayed.expandedNodeIds) {
              if (collapsedNodeIds.delete(expandedId)) collapsedPruned = true;
            }
          }
        }
        nextWindows[i] = rebuiltSnap;
        if (anySucceeded) {
          projectedWindowIds.add(winId);
        } else {
          projectedWindowIds.delete(winId);
        }
      }
    }

    for (const winId of projectedWindowIds) {
      const targetWin = nextWindows.find((w) => w.windowId === winId);
      if (targetWin) {
        await syncPhysicalTabProjection(targetWin, undefined, undefined);
      }
    }

    // Global cleanup after ALL windows are reconciled so cross-window moves keep nodeIds
    const liveTabKeys = new Set(liveTabsForCleanup.map((t) => String(t.id)));
    const liveGroupKeys = new Set(liveGroupsForCleanup.map((g) => String(g.id)));
    for (const key of Object.keys(nextBindings.tabToNodeId)) {
      if (!liveTabKeys.has(key)) delete nextBindings.tabToNodeId[key];
    }
    for (const key of Object.keys(nextBindings.groupToNodeId)) {
      if (!liveGroupKeys.has(key)) delete nextBindings.groupToNodeId[key];
    }

    // Prune stale collapsedNodeIds that no longer exist in any normal window
    const liveNodeIds = collectLiveNodeIds(nextWindows);
    for (const id of Array.from(collapsedNodeIds)) {
      if (!liveNodeIds.has(id)) {
        collapsedNodeIds.delete(id);
        collapsedPruned = true;
      }
    }

    // Track live opener links & pendingUrl/status runtime hints for v1.1 Assisted Grouping
    const nowTs = adapter.now();
    const liveNumericTabIds = new Set<number>();
    tabRuntimeById.clear();
    tabAutoDiscardableById.clear();
    let locksPruned = false;
    let tabActivityChanged = false;
    for (const t of liveTabsForCleanup) {
      liveNumericTabIds.add(t.id);
      if (t.openerTabId !== undefined) knownOpenerByTabId.set(t.id, t.openerTabId);
      if (t.status || t.pendingUrl) {
        tabRuntimeById.set(t.id, {
          ...(t.status ? { status: t.status } : {}),
          ...(t.pendingUrl ? { pendingUrl: t.pendingUrl } : {}),
        });
      }
      if (t.autoDiscardable !== undefined) {
        tabAutoDiscardableById.set(t.id, t.autoDiscardable);
      }
      if (t.active) {
        const prev = tabLastActiveAt.get(t.id);
        if (prev === undefined || nowTs - prev >= 30_000) {
          tabLastActiveAt.set(t.id, nowTs);
          tabActivityChanged = true;
        }
      } else if (!tabLastActiveAt.has(t.id)) {
        tabLastActiveAt.set(t.id, t.lastAccessed ?? nowTs);
        tabActivityChanged = true;
      }
      if (
        hydrationState === 'ready' &&
        state.preferences.grouping.mode === 'auto' &&
        !prevTabIds.has(t.id) &&
        !t.pinned &&
        t.groupId === -1
      ) {
        eligibleNewTabIds.set(t.id, nowTs + 120_000);
      }
    }
    for (const tabId of Array.from(tabLastActiveAt.keys())) {
      if (!liveNumericTabIds.has(tabId)) {
        tabLastActiveAt.delete(tabId);
        tabActivityChanged = true;
      }
    }
    for (const [tabId, exp] of Array.from(eligibleNewTabIds.entries())) {
      if (!liveNumericTabIds.has(tabId) || exp <= nowTs) eligibleNewTabIds.delete(tabId);
    }
    for (const lockId of Array.from(manualLockedNodeIds)) {
      if (!liveNodeIds.has(lockId)) {
        manualLockedNodeIds.delete(lockId);
        locksPruned = true;
      }
    }
    for (const [tabId, openerId] of Array.from(knownOpenerByTabId.entries())) {
      if (!liveNumericTabIds.has(tabId) || !liveNumericTabIds.has(openerId)) {
        knownOpenerByTabId.delete(tabId);
      }
    }

    let dismissedPruned = false;
    for (const key of Array.from(dismissedSuggestions)) {
      const tabNodeId = key.split('|')[0] ?? '';
      if (!liveNodeIds.has(tabNodeId)) {
        dismissedSuggestions.delete(key);
        dismissedPruned = true;
      }
    }

    const enforceAll = pendingFocusAllWindows;
    const enforceWinIds = new Set(pendingFocusWindowIds);
    pendingFocusAllWindows = false;
    pendingFocusWindowIds.clear();
    let focusRootsChanged = false;
    for (const win of nextWindows) {
      const focused = findFocusedRootContainer(win);
      const nextKey =
        focused.kind === 'group' ? `group:${focused.groupNodeId}` : focused.kind;
      const prevKey = lastFocusedRootByWindow.get(win.windowId);
      if (prevKey !== nextKey) {
        lastFocusedRootByWindow.set(win.windowId, nextKey);
        focusRootsChanged = true;
      }
      if (
        (enforceAll || enforceWinIds.has(win.windowId)) &&
        state.preferences.focus.enabled &&
        (prevKey === undefined || prevKey !== nextKey)
      ) {
        const updates = planFocusModeGroupUpdates(win, state.preferences.focus);
        for (const upd of updates) {
          const grp = win.groups.find((g) => g.chromeGroupId === upd.chromeGroupId);
          const mutability = await resolveGroupMutability(upd.chromeGroupId, grp);
          if (mutability !== 'mutable') continue;
          const res = await runTabOp(() =>
            adapter.updateTabGroup(upd.chromeGroupId, { collapsed: upd.collapsed }),
          );
          if (res.ok && grp) {
            grp.collapsed = upd.collapsed;
          }
        }
      }
    }
    for (const winId of Array.from(lastFocusedRootByWindow.keys())) {
      if (!normalWindowIds.has(winId)) {
        lastFocusedRootByWindow.delete(winId);
        focusRootsChanged = true;
      }
    }

    const baseRevision = state.revision;
    const nextRevision = baseRevision + 1;
    const lastUpdatedAt = adapter.now();

    bindings = nextBindings;
    const nextSuggestions = computeWorkspaceSuggestions(
      nextWindows,
      state.preferences,
      state.groupingRules ?? [],
    );
    const nextState: WorkspaceState = {
      ...state,
      revision: nextRevision,
      windows: nextWindows,
      preferences: state.preferences,
      suggestions: nextSuggestions,
      rulePromotions: computePromotions(state.groupingRules ?? [], state.preferences),
      lockedTabNodeIds: Array.from(manualLockedNodeIds),
      lastUpdatedAt,
    };
    verifyDevWorkspaceInvariants(nextState, nextBindings, liveTabsForCleanup, liveGroupsForCleanup);
    state = nextState;

    const writes: Promise<void>[] = [persistBindings(), persistSessionSummary()];
    if (collapsedPruned) {
      writes.push(persistCollapsed());
    }
    if (focusRootsChanged) {
      writes.push(persistFocusRoots());
    }
    if (dismissedPruned) {
      writes.push(persistDismissedSuggestions());
    }
    if (locksPruned) {
      writes.push(persistManualLocks());
    }
    if (tabActivityChanged) {
      writes.push(persistTabActivity());
    }
    await Promise.all(writes);
    scheduleDurableSave();

    if (baseRevision > 0) {
      broadcastPatch(baseRevision);
    }

    if (hydrationState === 'ready' && state.preferences.grouping.mode === 'auto') {
      for (const tabId of eligibleNewTabIds.keys()) {
        scheduleSmartAutoForTab(tabId);
      }
    }

    recordDiagnostic({
      kind: 'sw.reconcile',
      outcome: 'ok',
      durationMs: Math.max(0, adapter.now() - reconcileStartMs),
      windowCount: nextState.windows.length,
      tabCount: liveTabsForCleanup.length,
      groupCount: liveGroupsForCleanup.length,
    });
    return state;
  }

  function runReconcileQueued(): Promise<WorkspaceState> {
    return enqueueMutation(() => reconcileFromChromeLocked());
  }

  function clearCoalesceTimer() {
    if (coalesceTimer !== null) {
      coalesceTimer();
      coalesceTimer = null;
    }
    firstPendingAt = null;
  }

  function flushCoalesceCounters(): number {
    const flushedCount = pendingEventCount;
    pendingEventCount = 0;
    clearCoalesceTimer();
    return flushedCount;
  }

  function scheduleReconcile() {
    pendingEventCount += 1;
    const now = adapter.now();
    if (firstPendingAt === null) {
      firstPendingAt = now;
    }
    const elapsed = now - firstPendingAt;
    const remainingCap = Math.max(0, maxCoalesceMs - elapsed);
    const delay = Math.min(coalesceMs, remainingCap);

    if (coalesceTimer !== null) {
      coalesceTimer();
    }
    coalesceTimer = scheduleTimer(() => {
      const flushedCount = flushCoalesceCounters();
      recordDiagnostic({ kind: 'sw.event', outcome: 'ok', eventCount: flushedCount });
      void runReconcileQueued().catch((err) => {
        console.warn('[nested-tabs] Scheduled reconcile failed:', err);
      });
    }, delay);
  }

  function recordLocalEcho(
    map: Map<string, { count: number; expiresAt: number }>,
    sig: string,
  ) {
    const now = adapter.now();
    for (const [k, entry] of map) {
      if (entry.expiresAt <= now) map.delete(k);
    }
    const existing = map.get(sig);
    map.set(sig, {
      count: (existing?.count ?? 0) + 1,
      expiresAt: now + ECHO_TTL_MS,
    });
  }

  function consumeLocalEcho(
    map: Map<string, { count: number; expiresAt: number }>,
    sig: string,
  ): boolean {
    const now = adapter.now();
    const entry = map.get(sig);
    if (!entry) return false;
    if (entry.expiresAt <= now) {
      map.delete(sig);
      return false;
    }
    if (entry.count <= 1) {
      map.delete(sig);
    } else {
      map.set(sig, { count: entry.count - 1, expiresAt: entry.expiresAt });
    }
    return true;
  }

  function recordLocalPrefEcho(sig: string) {
    recordLocalEcho(pendingLocalPrefEchoes, sig);
  }

  function consumeLocalPrefEcho(sig: string): boolean {
    return consumeLocalEcho(pendingLocalPrefEchoes, sig);
  }

  async function applyFocusModeLocked(windowId?: number): Promise<number> {
    const targets =
      windowId !== undefined
        ? state.windows.filter((w) => w.windowId === windowId)
        : state.windows;
    let changed = 0;
    const updatedGroups = new Map<number, boolean>();

    for (const win of targets) {
      const updates = planFocusModeGroupUpdates(win, state.preferences.focus);
      for (const upd of updates) {
        const grp = win.groups.find((g) => g.chromeGroupId === upd.chromeGroupId);
        const mutability = await resolveGroupMutability(upd.chromeGroupId, grp);
        if (mutability !== 'mutable') continue;
        const res = await runTabOp(() =>
          adapter.updateTabGroup(upd.chromeGroupId, { collapsed: upd.collapsed }),
        );
        if (res.ok) {
          updatedGroups.set(upd.chromeGroupId, upd.collapsed);
          changed += 1;
        }
      }
    }

    if (changed > 0) {
      const baseRevision = state.revision;
      state = {
        ...state,
        revision: baseRevision + 1,
        windows: state.windows.map((w) => ({
          ...w,
          groups: w.groups.map((g) =>
            updatedGroups.has(g.chromeGroupId)
              ? { ...g, collapsed: updatedGroups.get(g.chromeGroupId)! }
              : g,
          ),
        })),
        lastUpdatedAt: adapter.now(),
      };
      await persistSessionSummary();
      broadcastPatch(baseRevision);
    }
    return changed;
  }

  async function applyRulesUpdateLocked(rawInput: unknown, persistLocal: boolean): Promise<void> {
    const nextRules = parseGroupingRules(rawInput);
    const sig = JSON.stringify(nextRules);
    const curSig = JSON.stringify(state.groupingRules ?? []);
    if (!persistLocal) {
      if (consumeLocalEcho(pendingLocalRuleEchoes, sig) || sig === curSig) {
        return;
      }
    } else if (sig === curSig) {
      return;
    }

    if (persistLocal) {
      recordLocalEcho(pendingLocalRuleEchoes, sig);
      try {
        await adapter.setLocalStorage(LOCAL_RULES_KEY, nextRules);
      } catch (err) {
        consumeLocalEcho(pendingLocalRuleEchoes, sig);
        throw err;
      }
    }

    const baseRevision = state.revision;
    const nextSuggestions = computeWorkspaceSuggestions(
      state.windows,
      state.preferences,
      nextRules,
    );
    state = {
      ...state,
      revision: baseRevision + 1,
      groupingRules: nextRules,
      suggestions: nextSuggestions,
      rulePromotions: computePromotions(nextRules, state.preferences),
      lastUpdatedAt: adapter.now(),
    };
    await persistSessionSummary();
    broadcastPatch(baseRevision);
  }

  const GROUP_COLOR_CYCLE: TabGroupColor[] = [
    'blue',
    'cyan',
    'purple',
    'green',
    'yellow',
    'orange',
    'pink',
    'red',
  ];

  function pickNextGroupColor(win: WindowTreeSnapshot): TabGroupColor {
    const used = new Set(win.groups.map((g) => g.color));
    for (const c of GROUP_COLOR_CYCLE) {
      if (!used.has(c)) return c;
    }
    return GROUP_COLOR_CYCLE[win.groups.length % GROUP_COLOR_CYCLE.length]!;
  }

  function validateNewTabUrl(rawUrl: string | undefined): { ok: true; url: string } | { ok: false; message: string } {
    if (!rawUrl || !rawUrl.trim()) {
      return { ok: true, url: '' };
    }
    const trimmed = rawUrl.trim();
    if (trimmed === 'about:blank') {
      return { ok: true, url: trimmed };
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return { ok: true, url: trimmed };
      }
      return { ok: false, message: `Disallowed URL scheme "${parsed.protocol}".` };
    } catch {
      return { ok: false, message: `Invalid URL "${trimmed}".` };
    }
  }

  async function applyPreferenceUpdateLocked(
    rawInput: unknown,
    isPartialPatch: boolean,
  ): Promise<void> {
    const nextPreferences: Preferences = isPartialPatch
      ? mergePreferences(
          {
            appearance: {
              ...state.preferences.appearance,
              ...((rawInput as { appearance?: Record<string, unknown> })?.appearance ?? {}),
            },
            behavior: {
              ...state.preferences.behavior,
              ...((rawInput as { behavior?: Record<string, unknown> })?.behavior ?? {}),
            },
            focus: {
              ...state.preferences.focus,
              ...((rawInput as { focus?: Record<string, unknown> })?.focus ?? {}),
            },
            grouping: {
              ...state.preferences.grouping,
              ...((rawInput as { grouping?: Record<string, unknown> })?.grouping ?? {}),
            },
            lifecycle: {
              ...state.preferences.lifecycle,
              ...((rawInput as { lifecycle?: Record<string, unknown> })?.lifecycle ?? {}),
            },
          },
          state.preferences,
        )
      : mergePreferences(rawInput);

    const nextSig = preferencesSignature(nextPreferences);
    if (!isPartialPatch) {
      if (consumeLocalPrefEcho(nextSig) || preferencesEqual(nextPreferences, state.preferences)) {
        return;
      }
    } else if (preferencesEqual(nextPreferences, state.preferences)) {
      return;
    }

    if (isPartialPatch) {
      recordLocalPrefEcho(nextSig);
      try {
        await adapter.setLocalStorage(LOCAL_PREFERENCES_KEY, nextPreferences);
      } catch (err) {
        consumeLocalPrefEcho(nextSig);
        throw err;
      }
    }

    const prevFocusEnabled = state.preferences.focus.enabled;
    if (nextPreferences.grouping.mode !== 'auto') {
      clearSmartAutoTimersAndEligibility();
    }
    const baseRevision = state.revision;
    const nextRevision = baseRevision + 1;
    const lastUpdatedAt = adapter.now();
    const nextSuggestions = computeWorkspaceSuggestions(
      state.windows,
      nextPreferences,
      state.groupingRules ?? [],
    );

    state = {
      ...state,
      revision: nextRevision,
      preferences: nextPreferences,
      suggestions: nextSuggestions,
      rulePromotions: computePromotions(state.groupingRules ?? [], nextPreferences),
      lockedTabNodeIds: Array.from(manualLockedNodeIds),
      lastUpdatedAt,
    };

    await Promise.all([persistSessionSummary(), syncIdleDiscardAlarm()]);
    broadcastPatch(baseRevision);

    if (!prevFocusEnabled && nextPreferences.focus.enabled) {
      await applyFocusModeLocked();
    }
  }

  function findGroupById(chromeGroupId: number) {
    for (const win of state.windows) {
      const found = win.groups.find((g) => g.chromeGroupId === chromeGroupId);
      if (found) return found;
    }
    return undefined;
  }

  function findWindowContainingNode(nodeId: string): WindowTreeSnapshot | undefined {
    const walk = (nodes: TreeNode[]): boolean => {
      for (const n of nodes) {
        if (n.nodeId === nodeId) return true;
        if (walk(n.children)) return true;
      }
      return false;
    };
    return state.windows.find(
      (win) =>
        win.groups.some((g) => g.nodeId === nodeId || walk(g.children)) ||
        walk(win.ungrouped) ||
        nodeId === ungroupedSectionNodeId(win.windowId),
    );
  }

  async function pruneVanishedChromeGroups(
    win: WindowTreeSnapshot,
  ): Promise<{ window: WindowTreeSnapshot; bindingsChanged: boolean }> {
    if (!win.groups.some((g) => collectDfsTabIds(g.children).length === 0)) {
      return { window: win, bindingsChanged: false };
    }
    const liveGroups = await adapter.getTabGroups();
    const liveGroupIds = new Set(liveGroups.map((g) => g.id));
    const keptGroups = win.groups.filter((g) => liveGroupIds.has(g.chromeGroupId));
    if (keptGroups.length === win.groups.length) {
      return { window: win, bindingsChanged: false };
    }
    const nextGroupToNodeId = { ...bindings.groupToNodeId };
    let bindingsChanged = false;
    for (const g of win.groups) {
      if (!liveGroupIds.has(g.chromeGroupId)) {
        const key = String(g.chromeGroupId);
        if (key in nextGroupToNodeId) {
          delete nextGroupToNodeId[key];
          bindingsChanged = true;
        }
      }
    }
    if (bindingsChanged) {
      bindings = { ...bindings, groupToNodeId: nextGroupToNodeId };
    }
    return { window: { ...win, groups: keptGroups }, bindingsChanged };
  }

  async function commitWindowMutation(
    result: TreeMutationResult,
    syncGroupMembership = true,
  ): Promise<CommandOutcome> {
    if (!result.ok) {
      return { ok: false, revision: state.revision, error: result.error };
    }

    const projRes = await syncPhysicalTabProjection(
      result.window,
      syncGroupMembership ? result.movedTabIds : undefined,
      syncGroupMembership ? result.targetChromeGroupId : undefined,
    );
    if (!projRes.ok) {
      await reconcileFromChromeLocked(undefined, false);
      return { ok: false, revision: state.revision, error: projRes.error };
    }

    const pruned =
      syncGroupMembership && (result.movedTabIds?.length ?? 0) > 0
        ? await pruneVanishedChromeGroups(result.window)
        : { window: result.window, bindingsChanged: false };

    let collapsedChanged = false;
    if (result.expandedNodeIds && result.expandedNodeIds.length > 0) {
      for (const id of result.expandedNodeIds) {
        if (collapsedNodeIds.delete(id)) collapsedChanged = true;
      }
    }

    const baseRevision = state.revision;
    const nextRevision = baseRevision + 1;
    const lastUpdatedAt = adapter.now();
    const nextWindows = state.windows.map((w) =>
      w.windowId === pruned.window.windowId ? pruned.window : w,
    );
    const nextSuggestions = computeWorkspaceSuggestions(
      nextWindows,
      state.preferences,
      state.groupingRules ?? [],
    );
    state = {
      ...state,
      revision: nextRevision,
      windows: nextWindows,
      suggestions: nextSuggestions,
      lastUpdatedAt,
    };

    const writes: Promise<void>[] = [persistSessionSummary(), saveDurableNow()];
    if (collapsedChanged) {
      writes.push(persistCollapsed());
    }
    if (pruned.bindingsChanged) {
      writes.push(persistBindings());
    }
    await Promise.all(writes);
    broadcastPatch(baseRevision);
    return { ok: true, revision: state.revision };
  }

  async function runUndoable(
    label: string,
    fn: () => Promise<CommandOutcome>,
  ): Promise<CommandOutcome> {
    const before = captureUndoCheckpoint(state.windows, collapsedNodeIds);
    const outcome = await fn();
    if (!outcome.ok) return outcome;
    const after = captureUndoCheckpoint(state.windows, collapsedNodeIds);
    if (undoCheckpointsStructurallyEqual(before, after)) {
      return outcome;
    }
    const now = adapter.now();
    const id = nextId(() => `undo-${now}`);
    undoJournal = pushUndoEntry(undoJournal, { id, label, createdAt: now, before, after }, now);
    const baseRevision = state.revision;
    state = {
      ...state,
      revision: baseRevision + 1,
      undoSummary: summarizeUndoJournal(undoJournal, now),
      lastUpdatedAt: now,
    };
    const writes: Promise<void>[] = [persistSessionSummary()];
    if (persistence) writes.push(persistence.saveUndoJournal(undoJournal));
    await Promise.all(writes);
    broadcastPatch(baseRevision);
    return {
      ok: true,
      revision: state.revision,
      ...(outcome.affectedCount !== undefined ? { affectedCount: outcome.affectedCount } : {}),
    };
  }

  async function applyUndoCheckpoint(
    targetCheckpoint: UndoWorkspaceCheckpoint,
    oppositeCheckpoint: UndoWorkspaceCheckpoint,
  ): Promise<CommandOutcome> {
    const [windowsRaw, tabsAll, groupsAll] = await Promise.all([
      adapter.getWindows(),
      adapter.getTabs(),
      adapter.getTabGroups(),
    ]);
    const liveWinIds = new Set(windowsRaw.map((w) => w.id));
    const liveTabById = new Map<number, ChromeTabSnapshot>(tabsAll.map((t) => [t.id, t]));
    const liveGroupById = new Map<number, ChromeGroupSnapshot>(groupsAll.map((g) => [g.id, g]));

    const nodeIdToTabId = new Map<string, number>();
    for (const [tid, nid] of Object.entries(bindings.tabToNodeId)) {
      nodeIdToTabId.set(nid, Number(tid));
    }
    const nodeIdToGroupId = new Map<string, number>();
    for (const [gid, nid] of Object.entries(bindings.groupToNodeId)) {
      nodeIdToGroupId.set(nid, Number(gid));
    }

    const nextGroupToNodeId: Record<string, string> = { ...bindings.groupToNodeId };
    const collectLiveCheckpointTabs = (nodes: UndoTreeNodeRecord[]): number[] => {
      const ids: number[] = [];
      for (const n of nodes) {
        if (n.kind === 'tab') {
          const tid = nodeIdToTabId.get(n.nodeId);
          const lt = tid !== undefined ? liveTabById.get(tid) : undefined;
          const inSplitView = normalizeSplitViewId(lt?.splitViewId) !== undefined;
          if (lt && !lt.pinned && !inSplitView) {
            const curGroup = lt.groupId !== -1 ? liveGroupById.get(lt.groupId) : undefined;
            if (!curGroup?.shared) ids.push(lt.id);
          }
        }
        ids.push(...collectLiveCheckpointTabs(n.children));
      }
      return ids;
    };

    const failUndoOp = async (code: string, message: string): Promise<CommandOutcome> => {
      await reconcileFromChromeLocked(undefined, false);
      return { ok: false, revision: state.revision, error: { code, message } };
    };

    const affectedWindowIds = new Set<number>();
    const resolvedGroupIdByNodeId = new Map<string, number>();

    for (const cw of targetCheckpoint.windows) {
      if (!liveWinIds.has(cw.windowId)) continue;
      affectedWindowIds.add(cw.windowId);

      for (const cg of cw.groups) {
        const gTabIds = collectLiveCheckpointTabs(cg.children);
        const needWindowMove = gTabIds.filter((tid) => liveTabById.get(tid)?.windowId !== cw.windowId);
        if (needWindowMove.length > 0 && adapter.moveTabsToWindow) {
          const moveRes = await runTabOp(() =>
            adapter.moveTabsToWindow!(needWindowMove, cw.windowId),
          );
          if (!moveRes.ok) {
            return failUndoOp(moveRes.code, moveRes.message);
          }
          for (const tid of needWindowMove) {
            const lt = liveTabById.get(tid);
            if (lt) {
              lt.windowId = cw.windowId;
              lt.groupId = -1;
            }
          }
        }

        const boundGid = nodeIdToGroupId.get(cg.nodeId);
        const existingGroup =
          boundGid !== undefined ? liveGroupById.get(boundGid) : undefined;
        if (existingGroup?.shared) {
          resolvedGroupIdByNodeId.set(cg.nodeId, existingGroup.id);
          continue;
        }
        if (gTabIds.length > 0 && adapter.groupTabs) {
          if (existingGroup && existingGroup.windowId === cw.windowId) {
            const needGroup = gTabIds.filter((tid) => liveTabById.get(tid)?.groupId !== existingGroup.id);
            if (needGroup.length > 0) {
              const groupRes = await runTabOp(() =>
                adapter.groupTabs!(needGroup, existingGroup.id),
              );
              if (!groupRes.ok) {
                return failUndoOp(groupRes.code, groupRes.message);
              }
              for (const tid of needGroup) {
                const lt = liveTabById.get(tid);
                if (lt) lt.groupId = existingGroup.id;
              }
            }
            if (adapter.updateTabGroupMeta) {
              const metaRes = await runTabOp(() =>
                adapter.updateTabGroupMeta!(existingGroup.id, {
                  title: cg.title,
                  color: cg.color,
                  collapsed: cg.collapsed,
                }),
              );
              if (!metaRes.ok) {
                console.warn('[nested-tabs] Failed to restore group metadata:', metaRes.message);
              }
            }
            resolvedGroupIdByNodeId.set(cg.nodeId, existingGroup.id);
          } else {
            const groupRes = await runTabOp(() => adapter.groupTabs!(gTabIds));
            if (!groupRes.ok) {
              return failUndoOp(groupRes.code, groupRes.message);
            }
            if (groupRes.value !== -1) {
              const newGid = groupRes.value;
              if (adapter.updateTabGroupMeta) {
                const metaRes = await runTabOp(() =>
                  adapter.updateTabGroupMeta!(newGid, {
                    title: cg.title,
                    color: cg.color,
                    collapsed: cg.collapsed,
                  }),
                );
                if (!metaRes.ok) {
                  console.warn('[nested-tabs] Failed to restore recreated group metadata:', metaRes.message);
                }
              }
              nextGroupToNodeId[String(newGid)] = cg.nodeId;
              nodeIdToGroupId.set(cg.nodeId, newGid);
              liveGroupById.set(newGid, {
                id: newGid,
                windowId: cw.windowId,
                title: cg.title,
                color: cg.color,
                collapsed: cg.collapsed,
                shared: false,
              });
              for (const tid of gTabIds) {
                const lt = liveTabById.get(tid);
                if (lt) lt.groupId = newGid;
              }
              resolvedGroupIdByNodeId.set(cg.nodeId, newGid);
            }
          }
        } else if (existingGroup && existingGroup.windowId === cw.windowId) {
          resolvedGroupIdByNodeId.set(cg.nodeId, existingGroup.id);
        }
      }

      const uTabIds = collectLiveCheckpointTabs(cw.ungrouped);
      const uMove = uTabIds.filter((tid) => liveTabById.get(tid)?.windowId !== cw.windowId);
      if (uMove.length > 0 && adapter.moveTabsToWindow) {
        const moveRes = await runTabOp(() =>
          adapter.moveTabsToWindow!(uMove, cw.windowId),
        );
        if (!moveRes.ok) {
          return failUndoOp(moveRes.code, moveRes.message);
        }
        for (const tid of uMove) {
          const lt = liveTabById.get(tid);
          if (lt) {
            lt.windowId = cw.windowId;
            lt.groupId = -1;
          }
        }
      }
      const needUngroup = uTabIds.filter((tid) => {
        const lt = liveTabById.get(tid);
        return lt !== undefined && lt.groupId !== -1;
      });
      if (needUngroup.length > 0 && adapter.ungroupTabs) {
        const ungroupRes = await runTabOp(() => adapter.ungroupTabs!(needUngroup));
        if (!ungroupRes.ok) {
          return failUndoOp(ungroupRes.code, ungroupRes.message);
        }
        for (const tid of needUngroup) {
          const lt = liveTabById.get(tid);
          if (lt) lt.groupId = -1;
        }
      }
    }

    const [freshTabsAll, freshGroupsAll] = await Promise.all([
      adapter.getTabs(),
      adapter.getTabGroups(),
    ]);
    const freshTabById = new Map<number, ChromeTabSnapshot>(freshTabsAll.map((t) => [t.id, t]));
    const freshGroupById = new Map<number, ChromeGroupSnapshot>(freshGroupsAll.map((g) => [g.id, g]));

    const buildTemplateNodes = (nodes: UndoTreeNodeRecord[]): TreeNode[] => {
      const out: TreeNode[] = [];
      for (const n of nodes) {
        const children = buildTemplateNodes(n.children);
        if (n.kind === 'folder') {
          out.push({
            nodeId: n.nodeId,
            kind: 'folder',
            title: n.title,
            collapsed: n.collapsed,
            children,
          });
        } else {
          const tid = nodeIdToTabId.get(n.nodeId);
          const lt = tid !== undefined ? freshTabById.get(tid) : undefined;
          if (lt) {
            out.push({
              nodeId: n.nodeId,
              kind: 'tab',
              tabId: lt.id,
              title: lt.title || n.title,
              url: lt.url,
              active: lt.active,
              audible: lt.audible,
              muted: lt.muted,
              discarded: lt.discarded,
              collapsed: n.collapsed,
              ...(lt.favIconUrl ? { favIconUrl: lt.favIconUrl } : {}),
              ...((() => {
                const sv = normalizeSplitViewId(lt.splitViewId);
                return sv !== undefined ? { splitViewId: sv } : {};
              })()),
              children,
            });
          } else {
            out.push(...children);
          }
        }
      }
      return out;
    };

    const templateWindows: WindowTreeSnapshot[] = targetCheckpoint.windows
      .filter((cw) => liveWinIds.has(cw.windowId))
      .map((cw) => {
        const groups: GroupNode[] = [];
        for (const cg of cw.groups) {
          const gid = resolvedGroupIdByNodeId.get(cg.nodeId) ?? nodeIdToGroupId.get(cg.nodeId);
          const lg = gid !== undefined ? freshGroupById.get(gid) : undefined;
          if (!lg || lg.windowId !== cw.windowId) continue;
          groups.push({
            nodeId: cg.nodeId,
            kind: 'group',
            chromeGroupId: lg.id,
            title: lg.title || cg.title,
            color: lg.color,
            collapsed: lg.collapsed,
            shared: Boolean(lg.shared),
            children: buildTemplateNodes(cg.children),
          });
        }
        return {
          windowId: cw.windowId,
          focused: windowsRaw.find((w) => w.id === cw.windowId)?.focused ?? false,
          pinnedTabs: [],
          groups,
          ungrouped: buildTemplateNodes(cw.ungrouped),
          ...(cw.ungroupedCollapsed ? { ungroupedCollapsed: true } : {}),
        };
      });

    bindings = { tabToNodeId: { ...bindings.tabToNodeId }, groupToNodeId: nextGroupToNodeId };
    collapsedNodeIds = applyScopedCollapsedDiff(
      collapsedNodeIds,
      targetCheckpoint,
      oppositeCheckpoint,
    );
    await Promise.all([persistBindings(), persistCollapsed()]);
    for (const cw of templateWindows) {
      if (affectedWindowIds.has(cw.windowId)) {
        await syncPhysicalTabProjection(cw, undefined, undefined);
      }
    }
    await reconcileFromChromeLocked(templateWindows, false);
    await saveDurableNow();
    return { ok: true, revision: state.revision };
  }

  function executeCommand(command: WorkspaceCommand): Promise<CommandOutcome> {
    return enqueueMutation(async (): Promise<CommandOutcome> => {
      const cmdStartMs = adapter.now();
      let outcome: CommandOutcome;
      try {
        outcome = await executeCommandLocked(command);
      } catch (err) {
        recordDiagnostic({
          kind: 'sw.command',
          outcome: 'error',
          command: command.type,
          errorCode: 'COMMAND_FAILED',
          durationMs: Math.max(0, adapter.now() - cmdStartMs),
        });
        throw err;
      }
      recordDiagnostic({
        kind: 'sw.command',
        outcome: outcome.ok ? 'ok' : 'error',
        command: command.type,
        ...(outcome.ok ? {} : { errorCode: outcome.error.code }),
        durationMs: Math.max(0, adapter.now() - cmdStartMs),
      });
      return outcome;
    });
  }

  async function executeCommandLocked(command: WorkspaceCommand): Promise<CommandOutcome> {
    switch (command.type) {
        case 'activateTab': {
          const res = await runTabOp(() =>
            adapter.activateTab(command.tabId, command.windowId),
          );
          if (!res.ok) {
            return { ok: false, revision: state.revision, error: { code: res.code, message: res.message } };
          }
          pendingFocusWindowIds.add(command.windowId);
          await reconcileFromChromeLocked();
          return { ok: true, revision: state.revision };
        }
        case 'toggleMuteTab': {
          const res = await runTabOp(() => adapter.toggleMuteTab(command.tabId));
          if (!res.ok) {
            return { ok: false, revision: state.revision, error: { code: res.code, message: res.message } };
          }
          await reconcileFromChromeLocked();
          return { ok: true, revision: state.revision };
        }
        case 'closeTab': {
          const res = await runTabOp(() => adapter.closeTab(command.tabId));
          if (!res.ok) {
            return { ok: false, revision: state.revision, error: { code: res.code, message: res.message } };
          }
          await reconcileFromChromeLocked();
          return { ok: true, revision: state.revision };
        }
        case 'toggleChromeGroupCollapse': {
          const mutability = await resolveGroupMutability(
            command.groupId,
            findGroupById(command.groupId),
          );
          if (mutability === 'shared') {
            return {
              ok: false,
              revision: state.revision,
              error: {
                code: 'SHARED_GROUP',
                message: 'Shared tab groups are read-only for automated collapse.',
              },
            };
          }
          if (mutability === 'missing') {
            return {
              ok: false,
              revision: state.revision,
              error: {
                code: 'GROUP_NOT_FOUND',
                message: `Tab group ${command.groupId} no longer exists.`,
              },
            };
          }
          const res = await runTabOp(() =>
            adapter.updateTabGroup(command.groupId, { collapsed: command.collapsed }),
          );
          if (!res.ok) {
            return { ok: false, revision: state.revision, error: { code: res.code, message: res.message } };
          }
          await reconcileFromChromeLocked();
          return { ok: true, revision: state.revision };
        }
        case 'toggleNodeCollapse': {
          let found = false;
          let anyChanged = false;

          const nextWindows = state.windows.map((win) => {
            const ungroupedSecId = ungroupedSectionNodeId(win.windowId);
            if (command.nodeId === ungroupedSecId && win.ungrouped.length > 0) {
              found = true;
              const prevCollapsed = Boolean(win.ungroupedCollapsed);
              if (prevCollapsed !== command.collapsed) {
                anyChanged = true;
                return { ...win, ungroupedCollapsed: command.collapsed };
              }
              return win;
            }

            let winChanged = false;
            const updatedGroups = win.groups.map((g) => {
              const c = updateNodeCollapsed(g.children, command.nodeId, command.collapsed);
              if (c.found) found = true;
              if (c.changed) winChanged = true;
              return c.changed ? { ...g, children: c.nodes } : g;
            });
            const updatedUngrouped = updateNodeCollapsed(win.ungrouped, command.nodeId, command.collapsed);
            if (updatedUngrouped.found) found = true;
            if (updatedUngrouped.changed) winChanged = true;
            if (!winChanged) return win;
            anyChanged = true;
            return { ...win, groups: updatedGroups, ungrouped: updatedUngrouped.nodes };
          });

          if (!found) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'NODE_NOT_FOUND', message: `Unknown node: ${command.nodeId}` },
            };
          }

          if (command.collapsed) collapsedNodeIds.add(command.nodeId);
          else collapsedNodeIds.delete(command.nodeId);
          await persistCollapsed();

          if (anyChanged) {
            const baseRevision = state.revision;
            const nextRevision = baseRevision + 1;
            const lastUpdatedAt = adapter.now();
            state = { ...state, revision: nextRevision, windows: nextWindows, lastUpdatedAt };
            await Promise.all([persistSessionSummary(), saveDurableNow()]);
            broadcastPatch(baseRevision);
          }
          return { ok: true, revision: state.revision };
        }
        case 'createFolder': {
          const win = state.windows.find((w) => w.windowId === command.windowId);
          if (!win) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'WINDOW_NOT_FOUND', message: `Unknown window: ${command.windowId}` },
            };
          }
          const result = createFolderInWindow(win, {
            parentId: command.parentId ?? null,
            ...(command.title !== undefined ? { title: command.title } : {}),
            ...(options.createId ? { createId: options.createId } : {}),
          });
          return runUndoable('Create folder', () => commitWindowMutation(result));
        }
        case 'renameFolder': {
          const win = findWindowContainingNode(command.nodeId);
          if (!win) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'NODE_NOT_FOUND', message: `Unknown folder: ${command.nodeId}` },
            };
          }
          return runUndoable('Rename folder', () =>
            commitWindowMutation(renameFolderInWindow(win, command.nodeId, command.title)),
          );
        }
        case 'deleteFolder': {
          const win = findWindowContainingNode(command.nodeId);
          if (!win) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'NODE_NOT_FOUND', message: `Unknown folder: ${command.nodeId}` },
            };
          }
          const delResult = deleteFolderInWindow(win, command.nodeId);
          if (!delResult.ok) {
            return { ok: false, revision: state.revision, error: delResult.error };
          }
          return runUndoable('Delete folder', async () => {
            const outcome = await commitWindowMutation(delResult);
            if (outcome.ok && collapsedNodeIds.delete(command.nodeId)) {
              await persistCollapsed();
            }
            return outcome;
          });
        }
        case 'indentNode': {
          const win = findWindowContainingNode(command.nodeId);
          if (!win) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'NODE_NOT_FOUND', message: `Unknown node: ${command.nodeId}` },
            };
          }
          return runUndoable('Indent item', () =>
            commitWindowMutation(indentNodeInWindow(win, command.nodeId), false),
          );
        }
        case 'outdentNode': {
          const win = findWindowContainingNode(command.nodeId);
          if (!win) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'NODE_NOT_FOUND', message: `Unknown node: ${command.nodeId}` },
            };
          }
          return runUndoable('Outdent item', () =>
            commitWindowMutation(outdentNodeInWindow(win, command.nodeId), false),
          );
        }
        case 'moveNodeToParent': {
          const win = findWindowContainingNode(command.nodeId);
          if (!win) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'NODE_NOT_FOUND', message: `Unknown node: ${command.nodeId}` },
            };
          }
          return runUndoable('Move item', async () => {
            const preMovedNode = findNodeInWindow(win, command.nodeId);
            const movedTabNodes: TabNode[] = [];
            if (preMovedNode) {
              if (command.moveMode === 'node-only') {
                if (preMovedNode.kind === 'tab') movedTabNodes.push(preMovedNode);
              } else {
                collectTabNodesInSubtree(preMovedNode, movedTabNodes);
              }
            }
            const srcGroupIdByTabNodeId = new Map<string, string | undefined>(
              movedTabNodes.map((tn) => [tn.nodeId, findEnclosingGroupInWindow(win, tn.nodeId)?.nodeId]),
            );
            const out = await commitWindowMutation(
              moveNodeInWindow(win, {
                nodeId: command.nodeId,
                targetParentId: command.targetParentId,
                ...(command.targetIndex !== undefined ? { targetIndex: command.targetIndex } : {}),
                ...(command.moveMode !== undefined ? { moveMode: command.moveMode } : {}),
              }),
            );
            if (out.ok) {
              const destWin = state.windows.find((w) => w.windowId === win.windowId);
              const destGroup =
                command.targetParentId && destWin
                  ? findEnclosingGroupInWindow(destWin, command.targetParentId)
                  : undefined;
              const isMovingToUngrouped = !destGroup;
              if (isMovingToUngrouped) {
                let locksAdded = false;
                for (const tabNode of movedTabNodes) {
                  if (!manualLockedNodeIds.has(tabNode.nodeId)) {
                    manualLockedNodeIds.add(tabNode.nodeId);
                    locksAdded = true;
                  }
                }
                if (locksAdded) {
                  const baseRev2 = state.revision;
                  state = {
                    ...state,
                    revision: baseRev2 + 1,
                    lockedTabNodeIds: Array.from(manualLockedNodeIds),
                    suggestions: computeWorkspaceSuggestions(
                      state.windows,
                      state.preferences,
                      state.groupingRules ?? [],
                    ),
                    lastUpdatedAt: adapter.now(),
                  };
                  await Promise.all([persistManualLocks(), persistSessionSummary()]);
                  broadcastPatch(baseRev2);
                }
              } else if (movedTabNodes.length > 0 && destGroup) {
                let hadLock = false;
                for (const tabNode of movedTabNodes) {
                  if (manualLockedNodeIds.delete(tabNode.nodeId)) {
                    hadLock = true;
                  }
                }
                let recordedAffinity = false;
                if (!destGroup.shared) {
                  for (const tabNode of movedTabNodes) {
                    if (srcGroupIdByTabNodeId.get(tabNode.nodeId) !== destGroup.nodeId) {
                      affinityRecords = recordExplicitUserAffinity(affinityRecords, {
                        url: tabNode.url,
                        groupTitle: destGroup.title,
                        color: destGroup.color,
                        accepted: true,
                        now: adapter.now(),
                      });
                      recordedAffinity = true;
                    }
                  }
                  if (recordedAffinity) {
                    await persistAffinityRecords();
                  }
                }
                if (hadLock || recordedAffinity) {
                  const baseRev2 = state.revision;
                  state = {
                    ...state,
                    revision: baseRev2 + 1,
                    rulePromotions: computePromotions(state.groupingRules ?? [], state.preferences),
                    lockedTabNodeIds: Array.from(manualLockedNodeIds),
                    suggestions: computeWorkspaceSuggestions(
                      state.windows,
                      state.preferences,
                      state.groupingRules ?? [],
                    ),
                    lastUpdatedAt: adapter.now(),
                  };
                  await Promise.all([persistManualLocks(), persistSessionSummary()]);
                  broadcastPatch(baseRev2);
                }
              }
            }
            return out;
          });
        }
        case 'moveNodeAcrossWindows': {
          const sourceWin = findWindowContainingNode(command.nodeId);
          if (!sourceWin) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'NODE_NOT_FOUND', message: `Unknown node: ${command.nodeId}` },
            };
          }
          const targetWin = state.windows.find((w) => w.windowId === command.targetWindowId);
          if (!targetWin) {
            return {
              ok: false,
              revision: state.revision,
              error: {
                code: 'WINDOW_NOT_FOUND',
                message: `Unknown target window: ${command.targetWindowId}`,
              },
            };
          }
          if (sourceWin.windowId === targetWin.windowId) {
            return runUndoable('Move item', () =>
              commitWindowMutation(
                moveNodeInWindow(sourceWin, {
                  nodeId: command.nodeId,
                  targetParentId: command.targetParentId,
                  ...(command.targetIndex !== undefined
                    ? { targetIndex: command.targetIndex }
                    : {}),
                  ...(command.moveMode !== undefined ? { moveMode: command.moveMode } : {}),
                }),
              ),
            );
          }

          const transfer = transferNodeAcrossWindows(sourceWin, targetWin, {
            nodeId: command.nodeId,
            targetParentId: command.targetParentId,
            ...(command.targetIndex !== undefined ? { targetIndex: command.targetIndex } : {}),
            ...(command.moveMode !== undefined ? { moveMode: command.moveMode } : {}),
          });
          if (!transfer.ok) {
            return { ok: false, revision: state.revision, error: transfer.error };
          }

          const sourceGroupNode = sourceWin.groups.find((g) => {
            const walk = (nodes: TreeNode[]): boolean =>
              nodes.some((n) => n.nodeId === command.nodeId || walk(n.children));
            return walk(g.children);
          });
          const sourceLocGroupId = sourceGroupNode?.chromeGroupId ?? null;

          return runUndoable('Move across windows', async () => {
            if (transfer.movedTabIds.length > 0 && transfer.targetChromeGroupId !== null) {
              const mutability = await resolveGroupMutability(
                transfer.targetChromeGroupId,
                targetWin.groups.find((g) => g.chromeGroupId === transfer.targetChromeGroupId),
              );
              if (mutability === 'shared') {
                return {
                  ok: false,
                  revision: state.revision,
                  error: {
                    code: 'SHARED_GROUP',
                    message: 'Shared tab groups are read-only for automated moves.',
                  },
                };
              }
              if (mutability === 'missing') {
                return {
                  ok: false,
                  revision: state.revision,
                  error: {
                    code: 'GROUP_NOT_FOUND',
                    message: `Tab group ${transfer.targetChromeGroupId} no longer exists.`,
                  },
                };
              }
            }

            if (transfer.movedTabIds.length > 0 && adapter.moveTabsToWindow) {
              const moveWinRes = await runTabOp(() =>
                adapter.moveTabsToWindow!(transfer.movedTabIds, targetWin.windowId),
              );
              if (!moveWinRes.ok) {
                await reconcileFromChromeLocked(undefined, false);
                return {
                  ok: false,
                  revision: state.revision,
                  error: { code: moveWinRes.code, message: moveWinRes.message },
                };
              }
            }

            const projRes = await syncPhysicalTabProjection(
              transfer.targetWindow,
              transfer.movedTabIds,
              transfer.targetChromeGroupId,
            );
            if (!projRes.ok) {
              let rolledBack = true;
              let movedBackToSource = false;
              if (transfer.movedTabIds.length > 0) {
                if (!adapter.moveTabsToWindow) {
                  rolledBack = false;
                } else {
                  const rbWin = await runTabOp(() =>
                    adapter.moveTabsToWindow!(transfer.movedTabIds, sourceWin.windowId),
                  );
                  if (!rbWin.ok) {
                    rolledBack = false;
                  } else {
                    movedBackToSource = true;
                    if (sourceLocGroupId !== null) {
                      if (!adapter.groupTabs) {
                        rolledBack = false;
                      } else {
                        const rbGrp = await runTabOp(() =>
                          adapter.groupTabs!(transfer.movedTabIds, sourceLocGroupId),
                        );
                        if (!rbGrp.ok) rolledBack = false;
                      }
                    }
                  }
                }
              }
              if (rolledBack) {
                await reconcileFromChromeLocked(undefined, false);
              } else if (movedBackToSource) {
                const fallbackSameWin = moveNodeInWindow(sourceWin, {
                  nodeId: command.nodeId,
                  targetParentId: null,
                  ...(command.moveMode !== undefined ? { moveMode: command.moveMode } : {}),
                });
                await reconcileFromChromeLocked(
                  fallbackSameWin.ok
                    ? state.windows.map((w) =>
                        w.windowId === fallbackSameWin.window.windowId ? fallbackSameWin.window : w,
                      )
                    : undefined,
                  false,
                );
              } else {
                const fallbackTransfer = transferNodeAcrossWindows(sourceWin, targetWin, {
                  nodeId: command.nodeId,
                  targetParentId: null,
                  ...(command.moveMode !== undefined ? { moveMode: command.moveMode } : {}),
                });
                await reconcileFromChromeLocked(
                  fallbackTransfer.ok
                    ? state.windows.map((w) => {
                        if (w.windowId === fallbackTransfer.sourceWindow.windowId) {
                          return fallbackTransfer.sourceWindow;
                        }
                        if (w.windowId === fallbackTransfer.targetWindow.windowId) {
                          return fallbackTransfer.targetWindow;
                        }
                        return w;
                      })
                    : undefined,
                  false,
                );
              }
              return { ok: false, revision: state.revision, error: projRes.error };
            }

            const prunedSource =
              transfer.movedTabIds.length > 0
                ? await pruneVanishedChromeGroups(transfer.sourceWindow)
                : { window: transfer.sourceWindow, bindingsChanged: false };

            let collapsedChanged = false;
            for (const expandedId of transfer.expandedNodeIds) {
              if (collapsedNodeIds.delete(expandedId)) collapsedChanged = true;
            }

            const baseRevision = state.revision;
            const nextWindows = state.windows.map((w) => {
              if (w.windowId === prunedSource.window.windowId) return prunedSource.window;
              if (w.windowId === transfer.targetWindow.windowId) return transfer.targetWindow;
              return w;
            });
            state = {
              ...state,
              revision: baseRevision + 1,
              windows: nextWindows,
              lastUpdatedAt: adapter.now(),
            };
            const writes: Promise<void>[] = [persistSessionSummary(), saveDurableNow()];
            if (collapsedChanged) writes.push(persistCollapsed());
            if (prunedSource.bindingsChanged) writes.push(persistBindings());
            await Promise.all(writes);
            broadcastPatch(baseRevision);
            return { ok: true, revision: state.revision };
          });
        }
        case 'undo': {
          const now = adapter.now();
          const popped = popUndoEntry(undoJournal, now);
          if (!popped.entry) {
            return { ok: false, revision: state.revision, error: { code: 'NOTHING_TO_UNDO', message: 'Nothing to undo.' } };
          }
          const res = await applyUndoCheckpoint(popped.entry.before, popped.entry.after);
          if (!res.ok) {
            return res;
          }
          let locksChanged = false;
          if (popped.entry.label.startsWith('Smart Auto:')) {
            for (const beforeWin of popped.entry.before.windows) {
              for (const n of beforeWin.ungrouped) {
                if (n.kind === 'tab' && !manualLockedNodeIds.has(n.nodeId)) {
                  const afterWin = popped.entry.after.windows.find(
                    (w) => w.windowId === beforeWin.windowId,
                  );
                  const wasUngroupedAfter = afterWin?.ungrouped.some((x) => x.nodeId === n.nodeId);
                  if (!wasUngroupedAfter) {
                    manualLockedNodeIds.add(n.nodeId);
                    locksChanged = true;
                  }
                }
              }
            }
          }
          undoJournal = popped.journal;
          const baseRevision = state.revision;
          state = {
            ...state,
            revision: baseRevision + 1,
            undoSummary: summarizeUndoJournal(undoJournal, adapter.now()),
            lockedTabNodeIds: Array.from(manualLockedNodeIds),
            ...(locksChanged
              ? {
                  suggestions: computeWorkspaceSuggestions(
                    state.windows,
                    state.preferences,
                    state.groupingRules ?? [],
                  ),
                }
              : {}),
            lastUpdatedAt: adapter.now(),
          };
          const writes: Promise<void>[] = [persistSessionSummary()];
          if (locksChanged) writes.push(persistManualLocks());
          if (persistence) writes.push(persistence.saveUndoJournal(undoJournal));
          await Promise.all(writes);
          broadcastPatch(baseRevision);
          return { ok: true, revision: state.revision };
        }
        case 'redo': {
          const now = adapter.now();
          const popped = popRedoEntry(undoJournal, now);
          if (!popped.entry) {
            return { ok: false, revision: state.revision, error: { code: 'NOTHING_TO_REDO', message: 'Nothing to redo.' } };
          }
          const res = await applyUndoCheckpoint(popped.entry.after, popped.entry.before);
          if (!res.ok) {
            return res;
          }
          undoJournal = popped.journal;
          const baseRevision = state.revision;
          state = {
            ...state,
            revision: baseRevision + 1,
            undoSummary: summarizeUndoJournal(undoJournal, adapter.now()),
            lastUpdatedAt: adapter.now(),
          };
          const writes: Promise<void>[] = [persistSessionSummary()];
          if (persistence) writes.push(persistence.saveUndoJournal(undoJournal));
          await Promise.all(writes);
          broadcastPatch(baseRevision);
          return { ok: true, revision: state.revision };
        }
        case 'closeSubtree': {
          const win = findWindowContainingNode(command.nodeId);
          if (!win) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'NODE_NOT_FOUND', message: `Unknown node: ${command.nodeId}` },
            };
          }
          const result = closeSubtreeInWindow(win, command.nodeId);
          if (!result.ok) {
            return { ok: false, revision: state.revision, error: result.error };
          }
          const tabIds = result.closedTabIds ?? [];
          if (tabIds.length > 0) {
            const closeRes = await runTabOp(async () => {
              if (adapter.closeTabs) {
                await adapter.closeTabs(tabIds);
              } else {
                for (const tid of tabIds) await adapter.closeTab(tid);
              }
            });
            if (!closeRes.ok) {
              return {
                ok: false,
                revision: state.revision,
                error: { code: closeRes.code, message: closeRes.message },
              };
            }
          }
          await reconcileFromChromeLocked([result.window], false);
          await saveDurableNow();
          return { ok: true, revision: state.revision };
        }
        case 'dismissRecoverySnapshot': {
          if (!persistence) {
            return { ok: true, revision: state.revision };
          }
          const nextMetas = await persistence.deleteRecoverySnapshot(command.snapshotId);
          const baseRevision = state.revision;
          state = {
            ...state,
            revision: baseRevision + 1,
            recoverySnapshots: nextMetas,
            lastUpdatedAt: adapter.now(),
          };
          await persistSessionSummary();
          broadcastPatch(baseRevision);
          return { ok: true, revision: state.revision };
        }
        case 'restoreRecoverySnapshot': {
          if (!persistence || !adapter.createTab) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'UNSUPPORTED', message: 'Snapshot restore is unavailable.' },
            };
          }
          const stored = await persistence.getRecoverySnapshot(command.snapshotId);
          if (!stored) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'SNAPSHOT_NOT_FOUND', message: 'Recovery snapshot no longer exists.' },
            };
          }
          const targetWin = state.windows.find((w) => w.focused) ?? state.windows[0];
          const targetWindowId = targetWin?.windowId;
          if (targetWindowId === undefined) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'WINDOW_NOT_FOUND', message: 'No open browser window available.' },
            };
          }

          const countExpectedTabs = (nodes: PersistedNodeRecord[]): number =>
            nodes.reduce(
              (sum, node) => sum + (node.kind === 'tab' ? 1 : 0) + countExpectedTabs(node.children),
              0,
            );
          const expectedTabCount = stored.snapshot.windows.reduce(
            (sum, pw) =>
              sum +
              pw.groups.reduce((gSum, pg) => gSum + countExpectedTabs(pg.children), 0) +
              countExpectedTabs(pw.ungrouped),
            0,
          );

          const usedNodeIds = collectLiveNodeIds(state.windows);
          const stagedCollapsed = new Set(collapsedNodeIds);
          const restoredBindings: LiveBindingMap = {
            tabToNodeId: { ...bindings.tabToNodeId },
            groupToNodeId: { ...bindings.groupToNodeId },
          };
          const restoredGroups: GroupNode[] = [];
          const restoredUngrouped: TreeNode[] = [];
          let createdTabCount = 0;
          let failedTabCount = 0;

          const createNodes = async (
            nodes: PersistedNodeRecord[],
            groupTabIds: number[],
          ): Promise<TreeNode[]> => {
            const out: TreeNode[] = [];
            for (const n of nodes) {
              if (n.kind === 'folder') {
                const nodeId = allocateNodeId(n.nodeId, usedNodeIds);
                if (n.collapsed) stagedCollapsed.add(nodeId);
                const children = await createNodes(n.children, groupTabIds);
                out.push({
                  nodeId,
                  kind: 'folder',
                  title: n.title,
                  collapsed: n.collapsed,
                  children,
                });
              } else {
                const url = sanitizeRestorableUrl(n.rawUrl || n.normalizedUrl);
                const createRes = await runTabOp(() =>
                  adapter.createTab!({ windowId: targetWindowId, url, active: false }),
                );
                if (!createRes.ok) {
                  failedTabCount += 1;
                  console.warn('[nested-tabs] Failed to restore tab:', createRes.message);
                  const children = await createNodes(n.children, groupTabIds);
                  out.push(...children);
                  continue;
                }
                createdTabCount += 1;
                const created = createRes.value;
                groupTabIds.push(created.id);
                const nodeId = allocateNodeId(n.nodeId, usedNodeIds);
                restoredBindings.tabToNodeId[String(created.id)] = nodeId;
                if (n.collapsed) stagedCollapsed.add(nodeId);
                const children = await createNodes(n.children, groupTabIds);
                out.push({
                  nodeId,
                  kind: 'tab',
                  tabId: created.id,
                  title: created.title || n.title,
                  url: created.url || url,
                  active: created.active,
                  audible: created.audible,
                  muted: created.muted,
                  discarded: created.discarded,
                  collapsed: n.collapsed,
                  children,
                });
              }
            }
            return out;
          };

          for (const pw of stored.snapshot.windows) {
            for (const pg of pw.groups) {
              const gTabIds: number[] = [];
              const gChildren = await createNodes(pg.children, gTabIds);
              if (gTabIds.length > 0 && adapter.groupTabs) {
                const groupRes = await runTabOp(() =>
                  adapter.groupTabs!(gTabIds),
                );
                if (groupRes.ok && groupRes.value !== -1) {
                  const newGid = groupRes.value;
                  if (adapter.updateTabGroupMeta) {
                    await runTabOp(() =>
                      adapter.updateTabGroupMeta!(newGid, {
                        title: pg.title,
                        color: pg.color,
                        collapsed: pg.collapsed,
                      }),
                    );
                  }
                  const gNodeId = allocateNodeId(pg.nodeId, usedNodeIds);
                  restoredBindings.groupToNodeId[String(newGid)] = gNodeId;
                  restoredGroups.push({
                    nodeId: gNodeId,
                    kind: 'group',
                    chromeGroupId: newGid,
                    title: pg.title,
                    color: pg.color,
                    collapsed: pg.collapsed,
                    shared: false,
                    children: gChildren,
                  });
                } else {
                  restoredUngrouped.push(...gChildren);
                }
              } else if (gChildren.length > 0) {
                restoredUngrouped.push(...gChildren);
              }
            }
            const uChildren = await createNodes(pw.ungrouped, []);
            restoredUngrouped.push(...uChildren);
          }

          if (failedTabCount > 0 && createdTabCount === 0 && expectedTabCount > 0) {
            return {
              ok: false,
              revision: state.revision,
              error: {
                code: 'RESTORE_FAILED',
                message: 'Failed to create tabs from recovery snapshot.',
              },
            };
          }

          bindings = restoredBindings;
          collapsedNodeIds = stagedCollapsed;
          await Promise.all([persistBindings(), persistCollapsed()]);
          const mergedPrevWindows = state.windows.map((w) =>
            w.windowId === targetWindowId
              ? {
                  ...w,
                  groups: [...w.groups, ...restoredGroups],
                  ungrouped: [...w.ungrouped, ...restoredUngrouped],
                }
              : w,
          );

          if (failedTabCount > 0) {
            await reconcileFromChromeLocked(mergedPrevWindows, false);
            await saveDurableNow();
            return {
              ok: false,
              revision: state.revision,
              error: {
                code: 'PARTIAL_RESTORE_FAILED',
                message: `${failedTabCount} tab(s) could not be restored; snapshot kept.`,
              },
            };
          }

          if (stored.meta.reason === 'ambiguous_restart') {
            const nextMetas = await persistence.deleteRecoverySnapshot(command.snapshotId);
            state = { ...state, recoverySnapshots: nextMetas };
          }
          await reconcileFromChromeLocked(mergedPrevWindows, false);
          await saveDurableNow();
          return { ok: true, revision: state.revision };
        }
        case 'createManualSnapshot': {
          if (!persistence) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'UNSUPPORTED', message: 'Snapshot persistence is unavailable.' },
            };
          }
          const now = adapter.now();
          const rawSnap = serializeWorkspaceForPersistence(state.windows, collapsedNodeIds, now);
          const scrubQueryParams = Boolean(command.scrubQueryParams);
          const snapshot = scrubSnapshotUrls(rawSnap, scrubQueryParams);
          const counts = computeSnapshotCounts(snapshot);
          const id = nextId(() => `snap-${now}-${counts.tabCount}`);
          const label = command.label?.trim() || 'Manual snapshot';
          const nextMetas = await persistence.saveRecoverySnapshot({
            meta: {
              id,
              createdAt: now,
              reason: 'manual',
              label,
              scrubbedQueryParams: scrubQueryParams,
              ...counts,
            },
            snapshot,
          });
          const baseRevision = state.revision;
          state = {
            ...state,
            revision: baseRevision + 1,
            recoverySnapshots: nextMetas,
            lastUpdatedAt: now,
          };
          await persistSessionSummary();
          broadcastPatch(baseRevision);
          return {
            ok: true,
            revision: state.revision,
            snapshotId: id,
            affectedCount: counts.tabCount,
          };
        }
        case 'exportSnapshotJson': {
          const now = adapter.now();
          let snapshot: PersistedWorkspaceSnapshot;
          let label: string | undefined;
          if (command.snapshotId) {
            if (!persistence) {
              return {
                ok: false,
                revision: state.revision,
                error: { code: 'UNSUPPORTED', message: 'Snapshot persistence is unavailable.' },
              };
            }
            const stored = await persistence.getRecoverySnapshot(command.snapshotId);
            if (!stored) {
              return {
                ok: false,
                revision: state.revision,
                error: { code: 'SNAPSHOT_NOT_FOUND', message: 'Snapshot not found.' },
              };
            }
            snapshot = stored.snapshot;
            label = stored.meta.label;
          } else {
            snapshot = serializeWorkspaceForPersistence(state.windows, collapsedNodeIds, now);
          }
          const bundle = buildExportWorkspaceBundle({
            snapshot,
            groupingRules: command.includeRules === false ? [] : (state.groupingRules ?? []),
            ...(label ? { label } : {}),
            scrubQueryParams: Boolean(command.scrubQueryParams),
            exportedAt: now,
          });
          return {
            ok: true,
            revision: state.revision,
            exportedJson: JSON.stringify(bundle, null, 2),
          };
        }
        case 'importSnapshotJson': {
          if (!persistence) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'UNSUPPORTED', message: 'Snapshot persistence is unavailable.' },
            };
          }
          const parsed = parseImportedWorkspaceBundle(command.json, {
            ...(command.scrubQueryParams !== undefined
              ? { scrubQueryParams: command.scrubQueryParams }
              : {}),
          });
          if (!parsed.ok) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: parsed.code, message: parsed.message },
            };
          }

          let nextRulesToPersist: GroupingRule[] | null = null;
          if (command.importRules && parsed.groupingRules.length > 0) {
            // Validate ALL incoming rules atomically before mutating snapshots or storage
            for (const rule of parsed.groupingRules) {
              const prioCheck = validateRulePriority(rule.priority);
              if (!prioCheck.ok) {
                return {
                  ok: false,
                  revision: state.revision,
                  error: { code: 'INVALID_PRIORITY', message: prioCheck.message },
                };
              }
              if (!rule.groupTitle.trim()) {
                return {
                  ok: false,
                  revision: state.revision,
                  error: { code: 'INVALID_TITLE', message: 'Imported rule group title is required.' },
                };
              }
              const compiled = compileGroupingRule(rule, validateDomainWithTldts);
              if (!compiled.ok) {
                return {
                  ok: false,
                  revision: state.revision,
                  error: { code: 'INVALID_RULE_PATTERN', message: compiled.message },
                };
              }
            }

            const existing = state.groupingRules ?? [];
            const existingIds = new Set(existing.map((r) => r.id));
            const ruleKey = (r: GroupingRule) =>
              `${r.pattern.trim().toLowerCase()}|${r.groupTitle.trim().toLowerCase()}|${(r.folderTitle ?? '').trim().toLowerCase()}`;
            const seenKeys = new Set(existing.map(ruleKey));
            const merged: GroupingRule[] = [...existing];
            for (const incoming of parsed.groupingRules) {
              if (merged.length >= MAX_GROUPING_RULES) break;
              const k = ruleKey(incoming);
              if (seenKeys.has(k)) continue;
              seenKeys.add(k);
              const nextRuleId = existingIds.has(incoming.id)
                ? nextId(() => `imp-rule-${adapter.now()}-${merged.length}`)
                : incoming.id;
              existingIds.add(nextRuleId);
              merged.push({ ...incoming, id: nextRuleId });
            }
            if (merged.length !== existing.length) {
              nextRulesToPersist = merged;
            }
          }

          const prevRules = state.groupingRules ?? [];
          const prevRulesSig = JSON.stringify(prevRules);
          let validatedRules: GroupingRule[] | null = null;
          if (nextRulesToPersist) {
            const candidate = parseGroupingRules(nextRulesToPersist);
            const candidateSig = JSON.stringify(candidate);
            if (candidateSig !== prevRulesSig) {
              recordLocalEcho(pendingLocalRuleEchoes, candidateSig);
              try {
                await adapter.setLocalStorage(LOCAL_RULES_KEY, candidate);
                validatedRules = candidate;
              } catch (err) {
                consumeLocalEcho(pendingLocalRuleEchoes, candidateSig);
                return {
                  ok: false,
                  revision: state.revision,
                  error: {
                    code: 'STORAGE_WRITE_FAILED',
                    message: err instanceof Error ? err.message : String(err),
                  },
                };
              }
            }
          }

          const now = adapter.now();
          const counts = computeSnapshotCounts(parsed.snapshot);
          const id = nextId(() => `imp-${now}-${counts.tabCount}`);
          const label = command.label?.trim() || parsed.label || 'Imported snapshot';
          let nextMetas: RecoverySnapshotMeta[];
          try {
            nextMetas = await persistence.saveRecoverySnapshot({
              meta: {
                id,
                createdAt: now,
                reason: 'imported',
                label,
                scrubbedQueryParams: parsed.scrubbedQueryParams,
                ...counts,
              },
              snapshot: parsed.snapshot,
            });
            if (!nextMetas.some((m) => m.id === id)) {
              throw new Error('Failed to persist imported snapshot to IndexedDB.');
            }
          } catch (err) {
            if (validatedRules !== null) {
              recordLocalEcho(pendingLocalRuleEchoes, prevRulesSig);
              try {
                await adapter.setLocalStorage(LOCAL_RULES_KEY, prevRules);
              } catch (rollbackErr) {
                consumeLocalEcho(pendingLocalRuleEchoes, prevRulesSig);
                console.warn('[nested-tabs] Failed to roll back grouping rules:', rollbackErr);
              }
            }
            return {
              ok: false,
              revision: state.revision,
              error: {
                code: 'STORAGE_WRITE_FAILED',
                message: err instanceof Error ? err.message : String(err),
              },
            };
          }
          const baseRevision = state.revision;
          const nextRulesEffective = validatedRules ?? (state.groupingRules ?? []);
          const nextSuggestions = computeWorkspaceSuggestions(
            state.windows,
            state.preferences,
            nextRulesEffective,
          );
          state = {
            ...state,
            revision: baseRevision + 1,
            recoverySnapshots: nextMetas,
            ...(validatedRules !== null ? { groupingRules: validatedRules } : {}),
            suggestions: nextSuggestions,
            rulePromotions: computePromotions(nextRulesEffective, state.preferences),
            lastUpdatedAt: now,
          };
          await persistSessionSummary();
          broadcastPatch(baseRevision);
          return {
            ok: true,
            revision: state.revision,
            snapshotId: id,
            affectedCount: counts.tabCount,
          };
        }
        case 'toggleGroupKeepOpen': {
          let foundGroup = false;
          for (const win of state.windows) {
            if (win.groups.some((g) => g.nodeId === command.groupNodeId)) {
              foundGroup = true;
              break;
            }
          }
          if (!foundGroup) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'NODE_NOT_FOUND', message: 'Tab group not found.' },
            };
          }
          const current = new Set(state.preferences.focus.keepOpenGroupIds);
          const shouldPin =
            command.keepOpen !== undefined ? command.keepOpen : !current.has(command.groupNodeId);
          if (shouldPin) {
            current.add(command.groupNodeId);
          } else {
            current.delete(command.groupNodeId);
          }
          await applyPreferenceUpdateLocked(
            { focus: { keepOpenGroupIds: Array.from(current) } },
            true,
          );
          return { ok: true, revision: state.revision };
        }
        case 'applyFocusMode': {
          const affectedCount = await applyFocusModeLocked(command.windowId);
          return { ok: true, revision: state.revision, affectedCount };
        }
        case 'setWindowGroupsCollapsed': {
          const win = state.windows.find((w) => w.windowId === command.windowId);
          if (!win) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'WINDOW_NOT_FOUND', message: 'Window not found.' },
            };
          }
          let affectedCount = 0;
          const updated = new Map<number, boolean>();
          for (const group of win.groups) {
            if (group.shared) continue;
            if (command.collapsed && groupHasSplitViewTab(group)) continue;
            if (group.collapsed === command.collapsed) continue;
            const mutability = await resolveGroupMutability(group.chromeGroupId, group);
            if (mutability !== 'mutable') continue;
            const res = await runTabOp(() =>
              adapter.updateTabGroup(group.chromeGroupId, { collapsed: command.collapsed }),
            );
            if (res.ok) {
              updated.set(group.chromeGroupId, command.collapsed);
              affectedCount += 1;
            }
          }
          if (affectedCount > 0) {
            const baseRevision = state.revision;
            state = {
              ...state,
              revision: baseRevision + 1,
              windows: state.windows.map((w) =>
                w.windowId === command.windowId
                  ? {
                      ...w,
                      groups: w.groups.map((g) =>
                        updated.has(g.chromeGroupId)
                          ? { ...g, collapsed: updated.get(g.chromeGroupId)! }
                          : g,
                      ),
                    }
                  : w,
              ),
              lastUpdatedAt: adapter.now(),
            };
            await persistSessionSummary();
            broadcastPatch(baseRevision);
          }
          return { ok: true, revision: state.revision, affectedCount };
        }
        case 'createTabInNewGroup': {
          const urlCheck = validateNewTabUrl(command.url);
          if (!urlCheck.ok) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'INVALID_URL', message: urlCheck.message },
            };
          }
          if (!adapter.createTab || !adapter.groupTabs) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'UNSUPPORTED', message: 'Tab creation or grouping unavailable.' },
            };
          }
          const win = state.windows.find((w) => w.windowId === command.windowId);
          if (!win) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'WINDOW_NOT_FOUND', message: 'Window not found.' },
            };
          }
          const groupTitle = (command.title ?? '').trim() || 'New Group';
          const groupColor = command.color ?? pickNextGroupColor(win);
          let createdTab: ChromeTabSnapshot;
          try {
            createdTab = await adapter.createTab({
              windowId: command.windowId,
              url: urlCheck.url,
              active: command.active ?? true,
            });
          } catch (err) {
            return {
              ok: false,
              revision: state.revision,
              error: {
                code: 'CREATE_TAB_FAILED',
                message: err instanceof Error ? err.message : String(err),
              },
            };
          }
          let newGroupId = -1;
          const grpRes = await runTabOp(async () => {
            newGroupId = await adapter.groupTabs!([createdTab.id]);
          });
          if (!grpRes.ok || newGroupId === -1) {
            await reconcileFromChromeLocked(undefined, false);
            return {
              ok: false,
              revision: state.revision,
              error: {
                code: grpRes.ok ? 'GROUP_FAILED' : grpRes.code,
                message: grpRes.ok ? 'Failed to create tab group.' : grpRes.message,
              },
            };
          }
          if (adapter.updateTabGroupMeta) {
            await runTabOp(() =>
              adapter.updateTabGroupMeta!(newGroupId, {
                title: groupTitle,
                color: groupColor,
                collapsed: false,
              }),
            );
          }
          await reconcileFromChromeLocked(undefined, false);
          return { ok: true, revision: state.revision, affectedCount: 1 };
        }
        case 'addGroupingRule': {
          const groupTitle = command.groupTitle.trim();
          if (!groupTitle) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'INVALID_TITLE', message: 'Target group title is required.' },
            };
          }
          const prioCheck = validateRulePriority(command.priority);
          if (!prioCheck.ok) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'INVALID_PRIORITY', message: prioCheck.message },
            };
          }
          const current = state.groupingRules ?? [];
          const maxPriority = current.reduce((m, r) => Math.max(m, r.priority), 0);
          const id = nextId(() => `rule-${adapter.now()}-${current.length}`);
          const folderTitle = command.folderTitle?.trim();
          const candidate: GroupingRule = {
            id,
            pattern: command.pattern.trim(),
            groupTitle,
            ...(folderTitle ? { folderTitle } : {}),
            color: command.color ?? 'blue',
            priority: command.priority ?? Math.min(9999, maxPriority + 1),
            enabled: command.enabled ?? true,
          };
          const compiled = compileGroupingRule(candidate, validateDomainWithTldts);
          if (!compiled.ok) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'INVALID_RULE_PATTERN', message: compiled.message },
            };
          }
          await applyRulesUpdateLocked([...current, candidate], true);
          return { ok: true, revision: state.revision };
        }
        case 'updateGroupingRule': {
          const current = state.groupingRules ?? [];
          const idx = current.findIndex((r) => r.id === command.ruleId);
          if (idx === -1) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'RULE_NOT_FOUND', message: 'Grouping rule not found.' },
            };
          }
          const prioCheck = validateRulePriority(command.patch.priority);
          if (!prioCheck.ok) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'INVALID_PRIORITY', message: prioCheck.message },
            };
          }
          const prev = current[idx]!;
          const nextGroupTitle =
            command.patch.groupTitle !== undefined ? command.patch.groupTitle.trim() : prev.groupTitle;
          if (!nextGroupTitle) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'INVALID_TITLE', message: 'Target group title is required.' },
            };
          }
          const rawFolder =
            command.patch.folderTitle === null
              ? undefined
              : command.patch.folderTitle !== undefined
                ? command.patch.folderTitle.trim() || undefined
                : prev.folderTitle;
          const candidate: GroupingRule = {
            id: prev.id,
            pattern:
              command.patch.pattern !== undefined ? command.patch.pattern.trim() : prev.pattern,
            groupTitle: nextGroupTitle,
            ...(rawFolder ? { folderTitle: rawFolder } : {}),
            color: command.patch.color ?? prev.color,
            priority: command.patch.priority ?? prev.priority,
            enabled: command.patch.enabled ?? prev.enabled,
          };
          const compiled = compileGroupingRule(candidate, validateDomainWithTldts);
          if (!compiled.ok) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'INVALID_RULE_PATTERN', message: compiled.message },
            };
          }
          const nextRules = current.map((r, i) => (i === idx ? candidate : r));
          await applyRulesUpdateLocked(nextRules, true);
          return { ok: true, revision: state.revision };
        }
        case 'deleteGroupingRule': {
          const current = state.groupingRules ?? [];
          if (!current.some((r) => r.id === command.ruleId)) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'RULE_NOT_FOUND', message: 'Grouping rule not found.' },
            };
          }
          const nextRules = current.filter((r) => r.id !== command.ruleId);
          await applyRulesUpdateLocked(nextRules, true);
          return { ok: true, revision: state.revision };
        }
        case 'reorderGroupingRules': {
          const current = state.groupingRules ?? [];
          const byId = new Map(current.map((r) => [r.id, r]));
          const reordered: GroupingRule[] = [];
          const seen = new Set<string>();
          for (const id of command.orderedRuleIds) {
            const rule = byId.get(id);
            if (rule && !seen.has(id)) {
              seen.add(id);
              reordered.push(rule);
            }
          }
          for (const rule of current) {
            if (!seen.has(rule.id)) {
              reordered.push(rule);
            }
          }
          const nextRules = reordered.map((r, idx) => ({ ...r, priority: idx + 1 }));
          await applyRulesUpdateLocked(nextRules, true);
          return { ok: true, revision: state.revision };
        }
        case 'applyGroupingRules': {
          return runUndoable('Apply grouping rules', async () => {
            const compiled = compileGroupingRules(
              state.groupingRules ?? [],
              validateDomainWithTldts,
            );
            if (compiled.length === 0) {
              return { ok: true, revision: state.revision, affectedCount: 0 };
            }
            const targetWindows =
              command.windowId !== undefined
                ? state.windows.filter((w) => w.windowId === command.windowId)
                : state.windows;
            const scope = command.scope ?? 'ungrouped';

            interface MatchedMove {
              windowId: number;
              tabId: number;
              tabNodeId: string;
              rule: GroupingRule;
            }
            const matches: MatchedMove[] = [];
            const collectTabs = (
              nodes: TreeNode[],
              winId: number,
              curGroupTitle?: string,
              curFolderTitle?: string,
            ) => {
              for (const n of nodes) {
                if (n.kind === 'folder') {
                  collectTabs(n.children, winId, curGroupTitle, n.title);
                  continue;
                }
                if (normalizeSplitViewId(n.splitViewId) === undefined) {
                  const evalRes = evaluateUrlAgainstRules(n.url, compiled);
                  if (evalRes.kind === 'match') {
                    const r = evalRes.rule;
                    const sameGroup =
                      curGroupTitle !== undefined &&
                      curGroupTitle.trim().toLowerCase() === r.groupTitle.trim().toLowerCase();
                    const sameFolder =
                      (r.folderTitle?.trim().toLowerCase() ?? '') ===
                      (curFolderTitle?.trim().toLowerCase() ?? '');
                    if (!(sameGroup && sameFolder)) {
                      matches.push({ windowId: winId, tabId: n.tabId, tabNodeId: n.nodeId, rule: r });
                    }
                  }
                }
                collectTabs(n.children, winId, curGroupTitle, curFolderTitle);
              }
            };

            for (const win of targetWindows) {
              collectTabs(win.ungrouped, win.windowId);
              if (scope === 'all') {
                for (const g of win.groups) {
                  if (g.shared) continue;
                  collectTabs(g.children, win.windowId, g.title);
                }
              }
            }

            if (matches.length === 0 || !adapter.groupTabs) {
              return { ok: true, revision: state.revision, affectedCount: 0 };
            }

            const buckets = new Map<string, { windowId: number; rule: GroupingRule; items: MatchedMove[] }>();
            for (const m of matches) {
              const key = `${m.windowId}:${m.rule.groupTitle.trim().toLowerCase()}`;
              let bucket = buckets.get(key);
              if (!bucket) {
                bucket = { windowId: m.windowId, rule: m.rule, items: [] };
                buckets.set(key, bucket);
              }
              bucket.items.push(m);
            }

            const movedItems: Array<MatchedMove & { chromeGroupId: number }> = [];
            for (const bucket of buckets.values()) {
              const win = state.windows.find((w) => w.windowId === bucket.windowId);
              if (!win) continue;
              const existingGroup = win.groups.find(
                (g) => g.title.trim().toLowerCase() === bucket.rule.groupTitle.trim().toLowerCase(),
              );
              const tabIds = bucket.items.map((x) => x.tabId);
              if (existingGroup) {
                const mutability = await resolveGroupMutability(
                  existingGroup.chromeGroupId,
                  existingGroup,
                );
                if (mutability !== 'mutable') continue;
                const res = await runTabOp(() =>
                  adapter.groupTabs!(tabIds, existingGroup.chromeGroupId),
                );
                if (res.ok) {
                  for (const item of bucket.items) {
                    movedItems.push({ ...item, chromeGroupId: existingGroup.chromeGroupId });
                  }
                }
              } else {
                let newGroupId = -1;
                const res = await runTabOp(async () => {
                  newGroupId = await adapter.groupTabs!(tabIds);
                });
                if (res.ok && newGroupId !== -1) {
                  if (adapter.updateTabGroupMeta) {
                    await runTabOp(() =>
                      adapter.updateTabGroupMeta!(newGroupId, {
                        title: bucket.rule.groupTitle,
                        color: bucket.rule.color,
                        collapsed: false,
                      }),
                    );
                  }
                  for (const item of bucket.items) {
                    movedItems.push({ ...item, chromeGroupId: newGroupId });
                  }
                }
              }
            }

            if (movedItems.length === 0) {
              return { ok: true, revision: state.revision, affectedCount: 0 };
            }

            await reconcileFromChromeLocked(undefined, false);

            let nextWindows = state.windows;
            const touchedWindowIds = new Set<number>();
            let collapsedChanged = false;
            for (const item of movedItems) {
              const folderTitle = item.rule.folderTitle?.trim();
              const winIdx = nextWindows.findIndex((w) => w.windowId === item.windowId);
              if (winIdx === -1) continue;
              let win = nextWindows[winIdx]!;
              const grp = win.groups.find((g) => g.chromeGroupId === item.chromeGroupId);
              if (!grp || grp.shared) continue;

              if (!folderTitle) {
                // Rule targets group root: flatten tab out of any enclosing folder/parent if needed
                if (!grp.children.some((n) => n.nodeId === item.tabNodeId)) {
                  const moveRootRes = moveNodeInWindow(win, {
                    nodeId: item.tabNodeId,
                    targetParentId: grp.nodeId,
                    moveMode: 'node-only',
                  });
                  if (moveRootRes.ok) {
                    win = moveRootRes.window;
                    for (const id of moveRootRes.expandedNodeIds ?? []) {
                      if (collapsedNodeIds.delete(id)) collapsedChanged = true;
                    }
                    nextWindows = nextWindows.map((w, i) => (i === winIdx ? win : w));
                    touchedWindowIds.add(item.windowId);
                  }
                }
                continue;
              }

              let folderNode = grp.children.find(
                (n) => n.kind === 'folder' && n.title.trim().toLowerCase() === folderTitle.toLowerCase(),
              );
              if (!folderNode) {
                const createRes = createFolderInWindow(win, {
                  parentId: grp.nodeId,
                  title: folderTitle,
                  ...(options.createId ? { createId: options.createId } : {}),
                });
                if (!createRes.ok || !createRes.createdNodeId) continue;
                win = createRes.window;
                for (const id of createRes.expandedNodeIds ?? []) {
                  if (collapsedNodeIds.delete(id)) collapsedChanged = true;
                }
                const updatedGrp = win.groups.find((g) => g.chromeGroupId === item.chromeGroupId);
                folderNode = updatedGrp?.children.find((n) => n.nodeId === createRes.createdNodeId);
              }
              if (!folderNode) continue;

              const moveRes = moveNodeInWindow(win, {
                nodeId: item.tabNodeId,
                targetParentId: folderNode.nodeId,
                moveMode: 'node-only',
              });
              if (moveRes.ok) {
                win = moveRes.window;
                for (const id of moveRes.expandedNodeIds ?? []) {
                  if (collapsedNodeIds.delete(id)) collapsedChanged = true;
                }
                nextWindows = nextWindows.map((w, i) => (i === winIdx ? win : w));
                touchedWindowIds.add(item.windowId);
              }
            }

            if (touchedWindowIds.size > 0) {
              for (const winId of touchedWindowIds) {
                const w = nextWindows.find((x) => x.windowId === winId);
                if (w) await syncPhysicalTabProjection(w, undefined, undefined);
              }
              const baseRevision = state.revision;
              const nextSuggestions = computeWorkspaceSuggestions(
                nextWindows,
                state.preferences,
                state.groupingRules ?? [],
              );
              state = {
                ...state,
                revision: baseRevision + 1,
                windows: nextWindows,
                suggestions: nextSuggestions,
                lastUpdatedAt: adapter.now(),
              };
              const writes: Promise<void>[] = [persistSessionSummary(), saveDurableNow()];
              if (collapsedChanged) writes.push(persistCollapsed());
              await Promise.all(writes);
              broadcastPatch(baseRevision);
            }

            return {
              ok: true,
              revision: state.revision,
              affectedCount: movedItems.length,
            };
          });
        }
        case 'acceptSuggestion': {
          const sug = (state.suggestions ?? []).find((s) => s.id === command.suggestionId);
          if (!sug) {
            return {
              ok: false,
              revision: state.revision,
              error: {
                code: 'SUGGESTION_NOT_FOUND',
                message: 'Suggestion is no longer available.',
              },
            };
          }
          return runUndoable('Accept grouping suggestion', async () => {
            const win = state.windows.find((w) => w.windowId === sug.windowId);
            if (!win) {
              return {
                ok: false,
                revision: state.revision,
                error: { code: 'WINDOW_NOT_FOUND', message: 'Window not found.' },
              };
            }
            const tabNode = win.ungrouped.find(
              (n) => n.kind === 'tab' && n.nodeId === sug.tabNodeId,
            );
            if (!tabNode || tabNode.kind !== 'tab') {
              return {
                ok: false,
                revision: state.revision,
                error: { code: 'NODE_NOT_FOUND', message: 'Suggested tab is no longer ungrouped.' },
              };
            }
            if (hasSplitViewTab(tabNode)) {
              return {
                ok: false,
                revision: state.revision,
                error: {
                  code: 'SPLIT_VIEW_PROTECTED',
                  message: 'Split-view tabs cannot be auto-moved.',
                },
              };
            }

            const recordAcceptedSuggestionAffinityLocked = async (
              tabUrl: string,
              acceptedSug: AssistedSuggestion,
            ) => {
              affinityRecords = recordExplicitUserAffinity(affinityRecords, {
                url: tabUrl,
                groupTitle: acceptedSug.targetGroupTitle,
                color: acceptedSug.targetGroupColor,
                accepted: true,
                now: adapter.now(),
              });
              const baseRev2 = state.revision;
              state = {
                ...state,
                revision: baseRev2 + 1,
                rulePromotions: computePromotions(state.groupingRules ?? [], state.preferences),
                suggestions: computeWorkspaceSuggestions(
                  state.windows,
                  state.preferences,
                  state.groupingRules ?? [],
                ),
                lastUpdatedAt: adapter.now(),
              };
              await Promise.all([persistAffinityRecords(), persistSessionSummary()]);
              broadcastPatch(baseRev2);
            };

            if (sug.targetGroupNodeId) {
              const grp = win.groups.find((g) => g.nodeId === sug.targetGroupNodeId);
              if (!grp) {
                return {
                  ok: false,
                  revision: state.revision,
                  error: { code: 'NODE_NOT_FOUND', message: 'Target group no longer exists.' },
                };
              }
              if (grp.shared) {
                return {
                  ok: false,
                  revision: state.revision,
                  error: { code: 'SHARED_GROUP', message: 'Cannot move into a shared group.' },
                };
              }
              const mutability = await resolveGroupMutability(grp.chromeGroupId, grp);
              if (mutability !== 'mutable') {
                return {
                  ok: false,
                  revision: state.revision,
                  error: { code: 'SHARED_GROUP', message: 'Target group is no longer mutable.' },
                };
              }

              let workingWin = win;
              let targetParentId = grp.nodeId;
              const matchedById = sug.targetFolderNodeId
                ? findFolderByIdInTree(grp.children, sug.targetFolderNodeId)
                : undefined;
              if (matchedById) {
                targetParentId = matchedById.nodeId;
              } else if (sug.targetFolderTitle) {
                const lower = sug.targetFolderTitle.trim().toLowerCase();
                const existingFolder = findFolderByTitleInTree(grp.children, lower);
                if (existingFolder) {
                  targetParentId = existingFolder.nodeId;
                } else {
                  const created = createFolderInWindow(workingWin, {
                    parentId: grp.nodeId,
                    title: sug.targetFolderTitle.trim(),
                    ...(options.createId ? { createId: options.createId } : {}),
                  });
                  if (!created.ok || !created.createdNodeId) {
                    return {
                      ok: false,
                      revision: state.revision,
                      error: created.ok
                        ? { code: 'INVALID_TARGET', message: 'Failed to create target folder.' }
                        : created.error,
                    };
                  }
                  workingWin = created.window;
                  targetParentId = created.createdNodeId;
                }
              }
              const moveRes = moveNodeInWindow(workingWin, {
                nodeId: tabNode.nodeId,
                targetParentId,
                moveMode: 'subtree',
              });
              const out = await commitWindowMutation(moveRes, true);
              if (out.ok) {
                await recordAcceptedSuggestionAffinityLocked(tabNode.url, sug);
              }
              return out;
            }

            // Rule-backed suggestion creating a new native Chrome tab group
            if (!adapter.groupTabs) {
              return {
                ok: false,
                revision: state.revision,
                error: { code: 'UNSUPPORTED_OP', message: 'Tab grouping API unavailable.' },
              };
            }
            const subtreeTabIds = collectDfsTabIds([tabNode]);
            const groupRes = await runTabOp(() =>
              adapter.groupTabs!(subtreeTabIds),
            );
            if (!groupRes.ok || groupRes.value === -1) {
              if (groupRes.ok) {
                await reconcileFromChromeLocked(undefined, false);
              }
              return {
                ok: false,
                revision: state.revision,
                error: {
                  code: 'GROUP_FAILED',
                  message: groupRes.ok
                    ? 'Chrome returned invalid group ID (-1).'
                    : groupRes.message,
                },
              };
            }
            const newGroupId = groupRes.value;
            const rollbackNewGroup = async () => {
              if (adapter.ungroupTabs) {
                await runTabOp(() => adapter.ungroupTabs!(subtreeTabIds));
              }
              await reconcileFromChromeLocked(undefined, false);
            };
            if (adapter.updateTabGroupMeta) {
              const metaRes = await runTabOp(() =>
                adapter.updateTabGroupMeta!(newGroupId, {
                  title: sug.targetGroupTitle,
                  color: sug.targetGroupColor,
                }),
              );
              if (!metaRes.ok) {
                await rollbackNewGroup();
                return {
                  ok: false,
                  revision: state.revision,
                  error: { code: 'GROUP_META_FAILED', message: metaRes.message },
                };
              }
            }
            await reconcileFromChromeLocked(undefined, false);
            const updatedWin = state.windows.find((w) => w.windowId === sug.windowId);
            const newGrp = updatedWin?.groups.find((g) => g.chromeGroupId === newGroupId);
            if (!updatedWin || !newGrp) {
              await rollbackNewGroup();
              return {
                ok: false,
                revision: state.revision,
                error: {
                  code: 'GROUP_FAILED',
                  message: 'Newly created tab group could not be reconciled.',
                },
              };
            }
            if (sug.targetFolderTitle) {
              const created = createFolderInWindow(updatedWin, {
                parentId: newGrp.nodeId,
                title: sug.targetFolderTitle.trim(),
                ...(options.createId ? { createId: options.createId } : {}),
              });
              if (!created.ok || !created.createdNodeId) {
                await rollbackNewGroup();
                return {
                  ok: false,
                  revision: state.revision,
                  error: created.ok
                    ? { code: 'INVALID_TARGET', message: 'Failed to create target folder.' }
                    : created.error,
                };
              }
              const moved = moveNodeInWindow(created.window, {
                nodeId: tabNode.nodeId,
                targetParentId: created.createdNodeId,
                moveMode: 'subtree',
              });
              const commitRes = await commitWindowMutation(moved, true);
              if (!commitRes.ok) {
                await rollbackNewGroup();
                return commitRes;
              }
              await recordAcceptedSuggestionAffinityLocked(tabNode.url, sug);
              return commitRes;
            }
            await recordAcceptedSuggestionAffinityLocked(tabNode.url, sug);
            return { ok: true, revision: state.revision };
          });
        }
        case 'dismissSuggestion': {
          const sug = (state.suggestions ?? []).find((s) => s.id === command.suggestionId);
          if (!sug) {
            return { ok: true, revision: state.revision };
          }
          dismissedSuggestions.add(sug.dismissKey);
          affinityRecords = recordExplicitUserAffinity(affinityRecords, {
            url: sug.tabUrl,
            groupTitle: sug.targetGroupTitle,
            color: sug.targetGroupColor,
            accepted: false,
            now: adapter.now(),
          });
          const baseRevision = state.revision;
          const nextSuggestions = computeWorkspaceSuggestions(
            state.windows,
            state.preferences,
            state.groupingRules ?? [],
          );
          state = {
            ...state,
            revision: baseRevision + 1,
            suggestions: nextSuggestions,
            rulePromotions: computePromotions(state.groupingRules ?? [], state.preferences),
            lastUpdatedAt: adapter.now(),
          };
          await Promise.all([
            persistDismissedSuggestions(),
            persistAffinityRecords(),
            persistSessionSummary(),
          ]);
          broadcastPatch(baseRevision);
          return { ok: true, revision: state.revision };
        }
        case 'dismissAllSuggestions': {
          const targets = (state.suggestions ?? []).filter(
            (s) => command.windowId === undefined || s.windowId === command.windowId,
          );
          if (targets.length === 0) {
            return { ok: true, revision: state.revision, affectedCount: 0 };
          }
          for (const s of targets) {
            dismissedSuggestions.add(s.dismissKey);
          }
          const baseRevision = state.revision;
          const nextSuggestions = computeWorkspaceSuggestions(
            state.windows,
            state.preferences,
            state.groupingRules ?? [],
          );
          state = {
            ...state,
            revision: baseRevision + 1,
            suggestions: nextSuggestions,
            lastUpdatedAt: adapter.now(),
          };
          await Promise.all([persistDismissedSuggestions(), persistSessionSummary()]);
          broadcastPatch(baseRevision);
          return { ok: true, revision: state.revision, affectedCount: targets.length };
        }
        case 'simulateUrlDecision': {
          const targetWin =
            (command.windowId !== undefined
              ? state.windows.find((w) => w.windowId === command.windowId)
              : undefined) ??
            state.windows.find((w) => w.focused) ??
            state.windows[0];
          const emptyWin: WindowTreeSnapshot = targetWin ?? {
            windowId: 0,
            focused: true,
            pinnedTabs: [],
            groups: [],
            ungrouped: [],
          };
          const compiledRules = compileGroupingRules(
            state.groupingRules ?? [],
            validateDomainWithTldts,
          );
          const simulation = simulateUrlDecision({
            url: command.url,
            ...(command.openerTabId !== undefined ? { openerTabId: command.openerTabId } : {}),
            window: emptyWin,
            settings: state.preferences.grouping,
            compiledRules,
            extractDomain: extractRegistrableDomainWithTldts,
            domainExtractorTag: 'tldts',
            affinityRecords,
          });
          return { ok: true, revision: state.revision, simulation };
        }
        case 'promoteAffinityToRule': {
          const promo = computeRulePromotions(
            affinityRecords,
            state.groupingRules ?? [],
            dismissedPromotions,
          ).find((p) => p.id === command.promotionId);
          if (!promo) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'PROMOTION_NOT_FOUND', message: 'Rule promotion is no longer active.' },
            };
          }
          const maxPriority = (state.groupingRules ?? []).reduce(
            (max, r) => Math.max(max, r.priority),
            0,
          );
          const nextRule: GroupingRule = {
            id: nextId(() => `promo-rule-${adapter.now()}`),
            pattern: promo.pattern,
            groupTitle: promo.groupTitle,
            color: promo.color,
            priority: Math.min(9999, maxPriority + 1),
            enabled: true,
          };
          const compiled = compileGroupingRule(nextRule, validateDomainWithTldts);
          if (!compiled.ok) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'INVALID_RULE_PATTERN', message: compiled.message },
            };
          }
          await applyRulesUpdateLocked([...(state.groupingRules ?? []), nextRule], true);
          return { ok: true, revision: state.revision };
        }
        case 'dismissRulePromotion': {
          dismissedPromotions.add(command.promotionId);
          const baseRevision = state.revision;
          state = {
            ...state,
            revision: baseRevision + 1,
            rulePromotions: computePromotions(state.groupingRules ?? [], state.preferences),
            lastUpdatedAt: adapter.now(),
          };
          await Promise.all([persistDismissedPromotions(), persistSessionSummary()]);
          broadcastPatch(baseRevision);
          return { ok: true, revision: state.revision };
        }
        case 'toggleTabManualLock': {
          const shouldLock =
            command.locked !== undefined
              ? command.locked
              : !manualLockedNodeIds.has(command.nodeId);
          if (shouldLock) {
            const isLiveTab = state.windows.some(
              (w) => findNodeInWindow(w, command.nodeId)?.kind === 'tab',
            );
            if (!isLiveTab) {
              return {
                ok: false,
                revision: state.revision,
                error: {
                  code: 'NODE_NOT_FOUND',
                  message: `Unknown tab node: ${command.nodeId}`,
                },
              };
            }
            manualLockedNodeIds.add(command.nodeId);
          } else {
            manualLockedNodeIds.delete(command.nodeId);
          }
          const baseRevision = state.revision;
          state = {
            ...state,
            revision: baseRevision + 1,
            lockedTabNodeIds: Array.from(manualLockedNodeIds),
            suggestions: computeWorkspaceSuggestions(
              state.windows,
              state.preferences,
              state.groupingRules ?? [],
            ),
            lastUpdatedAt: adapter.now(),
          };
          await Promise.all([persistManualLocks(), persistSessionSummary()]);
          broadcastPatch(baseRevision);
          return { ok: true, revision: state.revision };
        }
        case 'discardIdleTabs': {
          const affectedCount = await runIdleDiscardLocked(command.windowId);
          return { ok: true, revision: state.revision, affectedCount };
        }
        case 'closeDuplicateTabs': {
          const targets =
            command.windowId !== undefined
              ? state.windows.filter((w) => w.windowId === command.windowId)
              : state.windows;
          const candidateIds: number[] = [];
          for (const win of targets) {
            candidateIds.push(...planSafeDuplicateTabClosures(win));
          }
          if (candidateIds.length === 0) {
            return { ok: true, revision: state.revision, affectedCount: 0 };
          }
          const targetWindowIds = new Set(targets.map((w) => w.windowId));
          const [liveTabs, liveGroups] = await Promise.all([
            adapter.getTabs(),
            adapter.getTabGroups(),
          ]);
          const sharedGroupIds = new Set(liveGroups.filter((g) => g.shared).map((g) => g.id));
          const liveTabById = new Map(liveTabs.map((t) => [t.id, t]));
          const liveCountByWinCanonical = new Map<string, number>();
          for (const lt of liveTabs) {
            if (!targetWindowIds.has(lt.windowId)) continue;
            const canon = canonicalizeDuplicateUrl(lt.url);
            if (!canon) continue;
            const key = `${lt.windowId}|${canon}`;
            liveCountByWinCanonical.set(key, (liveCountByWinCanonical.get(key) ?? 0) + 1);
          }
          const closedPerKey = new Map<string, number>();
          const ids = candidateIds.filter((tid) => {
            const lt = liveTabById.get(tid);
            if (!lt || !targetWindowIds.has(lt.windowId)) return false;
            if (
              lt.pinned ||
              lt.active ||
              lt.audible ||
              normalizeSplitViewId(lt.splitViewId) !== undefined ||
              (lt.groupId !== -1 && sharedGroupIds.has(lt.groupId))
            ) {
              return false;
            }
            const canon = canonicalizeDuplicateUrl(lt.url);
            if (!canon) return false;
            const key = `${lt.windowId}|${canon}`;
            const liveCount = liveCountByWinCanonical.get(key) ?? 0;
            const alreadyClosing = closedPerKey.get(key) ?? 0;
            if (liveCount - alreadyClosing <= 1) {
              return false;
            }
            closedPerKey.set(key, alreadyClosing + 1);
            return true;
          });
          if (ids.length === 0) {
            return { ok: true, revision: state.revision, affectedCount: 0 };
          }
          if (adapter.closeTabs) {
            const closeRes = await runTabOp(() => adapter.closeTabs!(ids));
            await reconcileFromChromeLocked(undefined, false);
            if (!closeRes.ok) {
              return {
                ok: false,
                revision: state.revision,
                error: { code: 'CHROME_TAB_OP_FAILED', message: closeRes.message },
              };
            }
            return { ok: true, revision: state.revision, affectedCount: ids.length };
          }
          let closedCount = 0;
          let lastErr = 'Failed to close duplicate tabs.';
          for (const tid of ids) {
            const closeRes = await runTabOp(() => adapter.closeTab(tid));
            if (closeRes.ok) {
              closedCount += 1;
            } else {
              lastErr = closeRes.message;
            }
          }
          await reconcileFromChromeLocked(undefined, false);
          if (closedCount === 0) {
            return {
              ok: false,
              revision: state.revision,
              error: { code: 'CHROME_TAB_OP_FAILED', message: lastErr },
            };
          }
          return { ok: true, revision: state.revision, affectedCount: closedCount };
        }
        case 'updatePreferences': {
          await applyPreferenceUpdateLocked(command.patch, true);
          return { ok: true, revision: state.revision };
        }
        case 'resync': {
          await reconcileFromChromeLocked();
          broadcast({ type: 'snapshot', state });
          return { ok: true, revision: state.revision };
        }
      }
  }

  function ensureHydrated(): Promise<WorkspaceState> {
    if (hydrationState === 'ready') {
      return Promise.resolve(state);
    }
    if (hydrationInFlight) {
      return hydrationInFlight;
    }

    hydrationState = 'hydrating';
    const hydrateStartMs = adapter.now();
    const promise = enqueueMutation(async () => {
      let hydrateOutcome: 'warm' | 'cold_recovery' | 'ambiguous_recovery' | 'ok' = 'ok';
      let loadedRawDiagnostics: unknown = undefined;
      let diagReadSettled = false;
      try {
        const [
          rawPrefs,
          rawRules,
          rawBindings,
          rawCollapsed,
          rawFocusRoots,
          rawDismissed,
          rawAffinity,
          rawLocks,
          rawTabActivity,
          rawDismissedPromos,
          rawDiagnostics,
          latestDurable,
          recoveryMetas,
          loadedUndo,
        ] = await Promise.all([
          adapter.getLocalStorage(LOCAL_PREFERENCES_KEY),
          adapter.getLocalStorage(LOCAL_RULES_KEY),
          adapter.getSessionStorage(SESSION_BINDINGS_KEY),
          adapter.getSessionStorage(SESSION_COLLAPSED_KEY),
          adapter.getSessionStorage(SESSION_FOCUS_ROOTS_KEY),
          adapter.getSessionStorage(SESSION_DISMISSED_SUGGESTIONS_KEY),
          adapter.getLocalStorage(LOCAL_AFFINITY_KEY),
          adapter.getSessionStorage(SESSION_MANUAL_LOCKS_KEY),
          adapter.getSessionStorage(SESSION_TAB_ACTIVITY_KEY),
          adapter.getSessionStorage(SESSION_DISMISSED_PROMOTIONS_KEY),
          Promise.resolve()
            .then(() => adapter.getSessionStorage(SESSION_DIAGNOSTICS_KEY))
            .then((val) => {
              loadedRawDiagnostics = val;
              diagReadSettled = true;
              return val;
            })
            .catch(() => {
              diagReadSettled = true;
              return undefined;
            }),
          persistence ? persistence.loadLatest() : Promise.resolve(null),
          persistence
            ? persistence.listRecoveryMetas()
            : Promise.resolve([] as RecoverySnapshotMeta[]),
          persistence ? persistence.loadUndoJournal() : Promise.resolve(emptyUndoJournal()),
        ]);

        finishDiagnosticHydration(rawDiagnostics);

        const loadedFocusRoots = parseFocusRoots(rawFocusRoots);
        lastFocusedRootByWindow.clear();
        for (const [k, v] of loadedFocusRoots) lastFocusedRootByWindow.set(k, v);
        dismissedSuggestions = parseCollapsedIds(rawDismissed);
        affinityRecords = parseAffinityRecords(rawAffinity);
        manualLockedNodeIds = parseCollapsedIds(rawLocks);
        dismissedPromotions = parseCollapsedIds(rawDismissedPromos);
        const loadedActivity = parseTabActivityMap(rawTabActivity);
        tabLastActiveAt.clear();
        for (const [k, v] of loadedActivity) tabLastActiveAt.set(k, v);

        undoJournal = pruneUndoJournal(loadedUndo, adapter.now());
        state = {
          ...state,
          preferences: mergePreferences(rawPrefs),
          groupingRules: parseGroupingRules(rawRules),
          recoverySnapshots: recoveryMetas,
          undoSummary: summarizeUndoJournal(undoJournal, adapter.now()),
        };

        let loadedBindings = parseBindings(rawBindings);
        // Apply any tabs.replaced events received during cold-start BEFORE pruning
        while (pendingReplacements.length > 0) {
          const rep = pendingReplacements.shift()!;
          loadedBindings = rebindReplacedTab(loadedBindings, rep.addedTabId, rep.removedTabId);
          rebindOpenerMapsOnReplace(rep.addedTabId, rep.removedTabId);
        }
        bindings = loadedBindings;
        collapsedNodeIds = parseCollapsedIds(rawCollapsed);

        let hydrated: WorkspaceState;
        if (latestDurable) {
          const [windowsRaw, tabsAll, groupsAll] = await Promise.all([
            adapter.getWindows(),
            adapter.getTabs(),
            adapter.getTabGroups(),
          ]);
          const normalIds = new Set(windowsRaw.map((w) => w.id));
          const tabs = tabsAll.filter((t) => normalIds.has(t.windowId));
          const groups = groupsAll.filter((g) => normalIds.has(g.windowId));
          const liveWindows = windowsRaw.map((w) => ({
            windowId: w.id,
            focused: w.focused,
            tabs: tabs.filter((t) => t.windowId === w.id),
            groups: groups.filter((g) => g.windowId === w.id),
          }));

          const hasLiveBindingHit =
            tabs.some((t) => bindings.tabToNodeId[String(t.id)] !== undefined) ||
            groups.some((g) => bindings.groupToNodeId[String(g.id)] !== undefined);

          if (hasLiveBindingHit) {
            hydrateOutcome = 'warm';
            // Tier 1: Warm 30s SW wakeup — restore exact folders & nesting via live bindings
            const warmPrev = buildWarmSnapshotsFromDurable(latestDurable, bindings, liveWindows);
            hydrated = await reconcileFromChromeLocked(warmPrev, true);
          } else {
            // Tier 2: Full browser restart — run conservative URL + neighbor recovery
            const recovered = recoverWorkspaceAfterRestart({
              persisted: latestDurable,
              liveWindows,
              ...(options.createId ? { createId: options.createId } : {}),
            });
            bindings = recovered.bindings;
            collapsedNodeIds = recovered.collapsedNodeIds;
            const shouldSaveRecovery =
              recovered.ambiguous ||
              (recovered.unmatchedCount > 0 && persistedSnapshotHasStructure(latestDurable));
            hydrateOutcome = shouldSaveRecovery ? 'ambiguous_recovery' : 'cold_recovery';
            if (shouldSaveRecovery && persistence) {
              const counts = computeSnapshotCounts(latestDurable);
              const id = nextId(() => `rec-${adapter.now()}`);
              const nextMetas = await persistence.saveRecoverySnapshot({
                meta: {
                  id,
                  createdAt: adapter.now(),
                  reason: 'ambiguous_restart',
                  ...counts,
                },
                snapshot: latestDurable,
              });
              state = { ...state, recoverySnapshots: nextMetas };
            }
            const baseRevision = state.revision;
            state = {
              ...state,
              revision: baseRevision + 1,
              windows: recovered.windows,
              lastUpdatedAt: adapter.now(),
            };
            lastFocusedRootByWindow.clear();
            for (const win of recovered.windows) {
              const focused = findFocusedRootContainer(win);
              lastFocusedRootByWindow.set(
                win.windowId,
                focused.kind === 'group' ? `group:${focused.groupNodeId}` : focused.kind,
              );
            }
            state = {
              ...state,
              suggestions: computeWorkspaceSuggestions(
                state.windows,
                state.preferences,
                state.groupingRules ?? [],
              ),
            };
            verifyDevWorkspaceInvariants(state, bindings, tabs, groups);
            await Promise.all([
              persistBindings(),
              persistCollapsed(),
              persistFocusRoots(),
              persistSessionSummary(),
            ]);
            await saveDurableNow();
            if ((pendingFocusAllWindows || pendingFocusWindowIds.size > 0) && state.preferences.focus.enabled) {
              const targetIds = pendingFocusAllWindows ? null : Array.from(pendingFocusWindowIds);
              pendingFocusAllWindows = false;
              pendingFocusWindowIds.clear();
              if (targetIds === null) {
                await applyFocusModeLocked();
              } else {
                for (const winId of targetIds) {
                  await applyFocusModeLocked(winId);
                }
              }
            } else {
              pendingFocusAllWindows = false;
              pendingFocusWindowIds.clear();
            }
            hydrated = state;
          }
        } else {
          hydrated = await reconcileFromChromeLocked(undefined, true);
        }

        if (state.preferences.lifecycle.idleDiscardEnabled) {
          await syncIdleDiscardAlarm();
        }
        hydrationState = 'ready';
        if (pendingReplacements.length > 0 || pendingFocusAllWindows || pendingFocusWindowIds.size > 0) {
          if (pendingReplacements.length > 0) {
            let updatedBindings = bindings;
            while (pendingReplacements.length > 0) {
              const rep = pendingReplacements.shift()!;
              updatedBindings = rebindReplacedTab(updatedBindings, rep.addedTabId, rep.removedTabId);
              rebindOpenerMapsOnReplace(rep.addedTabId, rep.removedTabId);
            }
            bindings = updatedBindings;
            await persistBindings();
          }
          hydrated = await reconcileFromChromeLocked(undefined, false);
        }
        notifyHydrated();
        recordDiagnostic({
          kind: 'sw.hydrate',
          outcome: hydrateOutcome,
          durationMs: Math.max(0, adapter.now() - hydrateStartMs),
          windowCount: hydrated.windows.length,
          tabCount: hydrated.windows.reduce(
            (sum, w) =>
              sum +
              w.pinnedTabs.length +
              w.groups.reduce((gs, g) => gs + collectDfsTabIds(g.children).length, 0) +
              collectDfsTabIds(w.ungrouped).length,
            0,
          ),
          groupCount: hydrated.windows.reduce((sum, w) => sum + w.groups.length, 0),
        });
        return hydrated;
      } catch (err) {
        hydrationState = 'failed';
        if (!diagnosticsHydrated) {
          if (!diagReadSettled) {
            loadedRawDiagnostics = await Promise.resolve()
              .then(() => adapter.getSessionStorage(SESSION_DIAGNOSTICS_KEY))
              .catch(() => undefined);
          }
          finishDiagnosticHydration(loadedRawDiagnostics);
        }
        recordDiagnostic({
          kind: 'sw.hydrate',
          outcome: 'error',
          errorCode: 'HYDRATION_FAILED',
          durationMs: Math.max(0, adapter.now() - hydrateStartMs),
        });
        throw err;
      } finally {
        hydrationInFlight = null;
      }
    });
    hydrationInFlight = promise;
    return promise;
  }

  function processPortMessage(client: PortClient, raw: unknown) {
    const msg = parseClientMessage(raw);
    if (!msg) return;
    if (msg.type === 'subscribe') {
      if (msg.lastKnownRevision === undefined || msg.lastKnownRevision !== state.revision) {
        client.send({ type: 'snapshot', state });
      }
      return;
    }
    void executeCommand(msg.payload)
      .then((outcome) => {
        client.send(buildAckMessage(msg.commandId, outcome));
      })
      .catch((err) => {
        client.send(
          buildAckMessage(msg.commandId, {
            ok: false,
            revision: state.revision,
            error: {
              code: 'COMMAND_FAILED',
              message: err instanceof Error ? err.message : String(err),
            },
          }),
        );
      });
  }

  return {
    hydrate: ensureHydrated,
    ensureHydrated,
    isHydrated: () => hydrationState === 'ready',
    onHydrated(listener) {
      hydrationListeners.add(listener);
      if (hydrationState === 'ready') {
        listener();
      }
      return () => {
        hydrationListeners.delete(listener);
      };
    },

    getState() {
      return state;
    },

    handlePortConnect(port) {
      if (port.name !== PORT_NAME) return;
      const buffered: unknown[] = [];
      let pendingSubscribe = false;
      const client: PortClient = {
        port,
        disconnected: false,
        send(msg) {
          if (client.disconnected) return;
          try {
            port.postMessage(msg);
          } catch {
            client.disconnected = true;
            clients.delete(client);
          }
        },
      };

      const attachWhenHydrated = () => {
        void ensureHydrated()
          .then(() => {
            if (client.disconnected) return;
            clients.add(client);
            if (pendingSubscribe) {
              pendingSubscribe = false;
              client.send({ type: 'snapshot', state });
            }
            const queue = buffered.splice(0);
            for (const item of queue) processPortMessage(client, item);
          })
          .catch((err) => {
            const message = err instanceof Error ? err.message : String(err);
            const queue = buffered.splice(0);
            for (const item of queue) {
              const parsed = parseClientMessage(item);
              if (parsed?.type === 'command') {
                client.send(
                  buildAckMessage(parsed.commandId, {
                    ok: false,
                    revision: state.revision,
                    error: { code: 'HYDRATION_FAILED', message },
                  }),
                );
              }
            }
          });
      };

      port.onDisconnect.addListener(() => {
        client.disconnected = true;
        pendingSubscribe = false;
        buffered.length = 0;
        clients.delete(client);
        recordDiagnostic({ kind: 'sw.port', outcome: 'disconnected' });
      });

      recordDiagnostic({ kind: 'sw.port', outcome: 'connected' });

      port.onMessage.addListener((raw) => {
        if (hydrationState !== 'ready') {
          const parsed = parseClientMessage(raw);
          if (parsed?.type === 'subscribe') {
            pendingSubscribe = true;
          } else {
            buffered.push(raw);
          }
          if (hydrationState === 'idle' || hydrationState === 'failed') {
            attachWhenHydrated();
          }
          return;
        }
        processPortMessage(client, raw);
      });

      if (hydrationState === 'ready') {
        clients.add(client);
      } else {
        attachWhenHydrated();
      }
    },

    handleExternalEvent(event) {
      if (event.type === 'tabs.updated' && !hasRelevantTabUpdate(event.changeInfo)) {
        return;
      }
      if (event.type === 'navigation.createdTarget') {
        recordNavigationOpener(event.tabId, event.sourceTabId);
        return;
      }
      if (event.type === 'navigation.committed') {
        scheduleReconcile();
        if (
          hydrationState === 'ready' &&
          state.preferences.grouping.mode === 'auto' &&
          event.tabId !== undefined &&
          eligibleNewTabIds.has(event.tabId)
        ) {
          scheduleSmartAutoForTab(event.tabId, true);
        }
        return;
      }
      if (event.type === 'alarm.fired') {
        if (event.name === IDLE_DISCARD_ALARM_NAME && state.preferences.lifecycle.idleDiscardEnabled) {
          void enqueueMutation(async () => {
            const discarded = await runIdleDiscardLocked();
            await persistTabActivity();
            recordDiagnostic({ kind: 'sw.alarm', outcome: 'ok', tabCount: discarded });
          }).catch((err) => {
            recordDiagnostic({ kind: 'sw.alarm', outcome: 'error', errorCode: 'CHROME_TAB_OP_FAILED' });
            console.warn('[nested-tabs] Idle discard alarm failed:', err);
          });
        }
        return;
      }
      if (event.type === 'tabs.replaced') {
        rebindOpenerMapsOnReplace(event.addedTabId, event.removedTabId);
        if (hydrationState !== 'ready') {
          pendingReplacements.push({
            addedTabId: event.addedTabId,
            removedTabId: event.removedTabId,
          });
          return;
        }
        void enqueueMutation(async () => {
          bindings = rebindReplacedTab(bindings, event.addedTabId, event.removedTabId);
          await persistBindings();
        }).then(() => scheduleReconcile());
        return;
      }
      if (event.type === 'preferences.changed') {
        void enqueueMutation(() => applyPreferenceUpdateLocked(event.value, false)).catch((err) => {
          console.warn('[nested-tabs] Failed to apply preference change:', err);
        });
        return;
      }
      if (event.type === 'rules.changed') {
        void enqueueMutation(() => applyRulesUpdateLocked(event.value, false)).catch((err) => {
          console.warn('[nested-tabs] Failed to apply rules change:', err);
        });
        return;
      }
      if (event.type === 'tabs.activated') {
        if (event.windowId !== undefined) {
          pendingFocusWindowIds.add(event.windowId);
        } else {
          pendingFocusAllWindows = true;
        }
        if (hydrationState !== 'ready') return;
        scheduleReconcile();
        return;
      }
      scheduleReconcile();
    },

    executeCommand,

    async flushPendingReconcile() {
      if (coalesceTimer !== null) {
        const flushedCount = flushCoalesceCounters();
        if (flushedCount > 0) {
          recordDiagnostic({ kind: 'sw.event', outcome: 'ok', eventCount: flushedCount });
        }
        await runReconcileQueued();
      } else {
        await mutationChain;
      }
    },
  };
}
