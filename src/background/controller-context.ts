import {
  appendDiagnosticRecord,
  createDiagnosticRecord,
  type DiagnosticRecord,
  type DiagnosticRecordInput,
  MAX_DIAGNOSTIC_RECORDS,
  parseDiagnosticBuffer,
} from '../core/diagnostics';
import { assertWorkspaceInvariants } from '../core/invariants';
import {
  type CommandOutcome,
  LOCAL_AFFINITY_KEY,
  type ServerMessage,
  SESSION_BINDINGS_KEY,
  SESSION_COLLAPSED_KEY,
  SESSION_DIAGNOSTICS_KEY,
  SESSION_DISMISSED_PROMOTIONS_KEY,
  SESSION_DISMISSED_SUGGESTIONS_KEY,
  SESSION_FOCUS_ROOTS_KEY,
  SESSION_MANUAL_LOCKS_KEY,
  SESSION_SUMMARY_KEY,
  SESSION_TAB_ACTIVITY_KEY,
  type WorkspaceCommand,
} from '../core/protocol';
import { serializeWorkspaceForPersistence } from '../core/recovery';
import { DEFAULT_PREFERENCES, mergePreferences } from '../core/schemas';
import {
  type AffinityRecord,
  type ChromeGroupSnapshot,
  type ChromeTabSnapshot,
  type LiveBindingMap,
  type TreeNode,
  type WorkspaceState,
} from '../core/types';
import { emptyUndoJournal, type PersistedUndoJournal } from '../core/undo';
import { type ChromePlatformAdapter, type ChromePortLike } from './chrome-adapter';
import { type RetryOptions, runChromeTabOpWithRetry } from './chrome-retry';
import { type WorkspacePersistence } from './persistence';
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
  'splitViewId',
]);

const MAX_SESSION_FAVICON_LENGTH = 256;

export function validateRulePriority(
  raw: number | undefined,
): { ok: true } | { ok: false; message: string } {
  if (raw === undefined) return { ok: true };
  if (!Number.isFinite(raw) || !Number.isInteger(raw) || raw < 1 || raw > 9999) {
    return { ok: false, message: 'Rule priority must be an integer between 1 and 9999.' };
  }
  return { ok: true };
}

export function hasRelevantTabUpdate(changeInfo: Record<string, unknown>): boolean {
  for (const key of Object.keys(changeInfo)) {
    if (RELEVANT_TAB_UPDATE_KEYS.has(key)) return true;
  }
  return false;
}

export function verifyDevWorkspaceInvariants(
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

export interface PortClient {
  port: ChromePortLike;
  disconnected: boolean;
  send(msg: ServerMessage): void;
}

interface ControllerState {
  state: WorkspaceState;
  bindings: LiveBindingMap;
  collapsedNodeIds: Set<string>;
  undoJournal: PersistedUndoJournal;
  readonly clients: Set<PortClient>;
  hydrationState: 'idle' | 'hydrating' | 'ready' | 'failed';
  readonly hydrationListeners: Set<() => void>;
  readonly lastFocusedRootByWindow: Map<number, string>;
  readonly pendingFocusWindowIds: Set<number>;
  pendingFocusAllWindows: boolean;
  dismissedSuggestions: Set<string>;
  dismissedPromotions: Set<string>;
  manualLockedNodeIds: Set<string>;
  affinityRecords: AffinityRecord[];
  readonly tabLastActiveAt: Map<number, number>;
  readonly eligibleNewTabIds: Map<number, number>;
}

export function createControllerContext(
  adapter: ChromePlatformAdapter,
  options: WorkspaceControllerOptions = {},
) {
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

  const data: ControllerState = {
    state: {
      revision: 0,
      windows: [],
      preferences: mergePreferences(DEFAULT_PREFERENCES),
      lastUpdatedAt: 0,
      groupingRules: [],
    },
    bindings: { tabToNodeId: {}, groupToNodeId: {} },
    collapsedNodeIds: new Set<string>(),
    undoJournal: emptyUndoJournal(),
    clients: new Set<PortClient>(),
    hydrationState: 'idle',
    hydrationListeners: new Set<() => void>(),
    lastFocusedRootByWindow: new Map<number, string>(),
    pendingFocusWindowIds: new Set<number>(),
    pendingFocusAllWindows: false,
    dismissedSuggestions: new Set<string>(),
    dismissedPromotions: new Set<string>(),
    manualLockedNodeIds: new Set<string>(),
    affinityRecords: [],
    tabLastActiveAt: new Map<number, number>(),
    eligibleNewTabIds: new Map<number, number>(),
  };

  let diagnosticRecords: DiagnosticRecord[] = [];
  let diagnosticSeq = 0;
  let diagnosticsHydrated = false;
  const pendingDiagnostics: Array<
    Omit<DiagnosticRecordInput, 'seq' | 'nowMs'> & { nowMs: number }
  > = [];
  let diagWriteChain: Promise<void> = Promise.resolve();
  let durableSaveTimer: (() => void) | null = null;
  let mutationChain: Promise<unknown> = Promise.resolve();

  function notifyHydrated() {
    for (const listener of data.hydrationListeners) {
      listener();
    }
  }

  function enqueueMutation<T>(task: () => Promise<T>): Promise<T> {
    const run = mutationChain.then(task, task);
    mutationChain = run.catch(() => {});
    return run;
  }

  function broadcast(msg: ServerMessage) {
    for (const client of data.clients) {
      if (!client.disconnected) {
        client.send(msg);
      }
    }
  }

  function broadcastPatch(baseRevision: number) {
    broadcast({
      type: 'patch',
      baseRevision,
      revision: data.state.revision,
      windows: data.state.windows,
      preferences: data.state.preferences,
      lastUpdatedAt: data.state.lastUpdatedAt,
      ...(data.state.recoverySnapshots ? { recoverySnapshots: data.state.recoverySnapshots } : {}),
      ...(data.state.undoSummary ? { undoSummary: data.state.undoSummary } : {}),
      ...(data.state.groupingRules !== undefined
        ? { groupingRules: data.state.groupingRules }
        : {}),
      ...(data.state.suggestions !== undefined ? { suggestions: data.state.suggestions } : {}),
      ...(data.state.rulePromotions !== undefined
        ? { rulePromotions: data.state.rulePromotions }
        : {}),
      ...(data.state.lockedTabNodeIds !== undefined
        ? { lockedTabNodeIds: data.state.lockedTabNodeIds }
        : {}),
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
    await safeSetSession(SESSION_SUMMARY_KEY, buildSessionSummary(data.state));
  }

  /** Applies a change to the shared state and sends it to every open popup and options page. */
  async function publishState(changes: Partial<WorkspaceState>): Promise<void> {
    const baseRevision = data.state.revision;
    data.state = {
      ...data.state,
      ...changes,
      revision: baseRevision + 1,
      lastUpdatedAt: adapter.now(),
    };
    await persistSessionSummary();
    broadcastPatch(baseRevision);
  }

  async function persistBindings(): Promise<void> {
    await safeSetSession(SESSION_BINDINGS_KEY, data.bindings);
  }

  async function persistCollapsed(): Promise<void> {
    await safeSetSession(SESSION_COLLAPSED_KEY, Array.from(data.collapsedNodeIds));
  }

  async function persistFocusRoots(): Promise<void> {
    await safeSetSession(
      SESSION_FOCUS_ROOTS_KEY,
      Object.fromEntries(data.lastFocusedRootByWindow.entries()),
    );
  }

  async function persistDismissedSuggestions(): Promise<void> {
    await safeSetSession(SESSION_DISMISSED_SUGGESTIONS_KEY, Array.from(data.dismissedSuggestions));
  }

  async function persistManualLocks(): Promise<void> {
    await safeSetSession(SESSION_MANUAL_LOCKS_KEY, Array.from(data.manualLockedNodeIds));
  }

  async function persistDismissedPromotions(): Promise<void> {
    await safeSetSession(SESSION_DISMISSED_PROMOTIONS_KEY, Array.from(data.dismissedPromotions));
  }

  async function persistTabActivity(): Promise<void> {
    await safeSetSession(
      SESSION_TAB_ACTIVITY_KEY,
      Object.fromEntries(data.tabLastActiveAt.entries()),
    );
  }

  async function persistAffinityRecords(): Promise<void> {
    try {
      await adapter.setLocalStorage(LOCAL_AFFINITY_KEY, data.affinityRecords);
    } catch (err) {
      console.warn('[nested-tabs] Failed to persist affinity records:', err);
    }
  }

  async function saveDurableNow(): Promise<void> {
    if (!persistence) return;
    if (durableSaveTimer !== null) {
      durableSaveTimer();
      durableSaveTimer = null;
    }
    // The worker can outlive the last window. An empty save would erase what a restart needs.
    if (data.state.windows.length === 0) return;
    const snapshot = serializeWorkspaceForPersistence(
      data.state.windows,
      data.collapsedNodeIds,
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

  return {
    adapter,
    persistence,
    options,
    coalesceMs,
    maxCoalesceMs,
    durableSaveDebounceMs,
    autoSettleMsOverride,
    data,
    scheduleTimer,
    nextId,
    runTabOp,
    notifyHydrated,
    enqueueMutation,
    waitForMutationQueue: () => mutationChain,
    broadcast,
    broadcastPatch,
    isDiagnosticsHydrated: () => diagnosticsHydrated,
    finishDiagnosticHydration,
    recordDiagnostic,
    safeSetSession,
    persistSessionSummary,
    publishState,
    persistBindings,
    persistCollapsed,
    persistFocusRoots,
    persistDismissedSuggestions,
    persistManualLocks,
    persistDismissedPromotions,
    persistTabActivity,
    persistAffinityRecords,
    saveDurableNow,
    scheduleDurableSave,
  };
}

export type ControllerContext = ReturnType<typeof createControllerContext>;
