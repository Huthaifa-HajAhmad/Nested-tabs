import { findFocusedRootContainer } from '../core/focus';
import {
  buildAckMessage,
  type CommandOutcome,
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
  SESSION_TAB_ACTIVITY_KEY,
  type WorkspaceCommand,
} from '../core/protocol';
import {
  computeSnapshotCounts,
  type PersistedNodeRecord,
  persistedSnapshotHasStructure,
  type PersistedWorkspaceSnapshot,
  recoverWorkspaceAfterRestart,
} from '../core/recovery';
import { mergePreferences, parseAffinityRecords, parseGroupingRules } from '../core/schemas';
import { rebindReplacedTab } from '../core/tree';
import {
  type ChromeGroupSnapshot,
  type ChromeTabSnapshot,
  type LiveBindingMap,
  type RecoverySnapshotMeta,
  type TreeNode,
  type WindowTreeSnapshot,
  type WorkspaceState,
} from '../core/types';
import { emptyUndoJournal, pruneUndoJournal, summarizeUndoJournal } from '../core/undo';
import { normalizeSplitViewId } from '../core/url-policy';
import type { ChromePortLike } from './chrome-adapter';
import {
  hasRelevantTabUpdate,
  verifyDevWorkspaceInvariants,
  type ChromeWorkspaceEvent,
  type ControllerContext,
  type PortClient,
} from './controller-context';
import { collectDfsTabIds } from './workspace-projection';
import { type WorkspaceReconcile } from './workspace-reconcile';
import { type GroupingCommands } from './grouping-commands';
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

function buildWarmSnapshotsFromDurable(
  persisted: PersistedWorkspaceSnapshot,
  bindings: LiveBindingMap,
  liveWindows: Array<{
    windowId: number;
    focused: boolean;
    tabs: ChromeTabSnapshot[];
    groups: ChromeGroupSnapshot[];
  }>,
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
            ...(() => {
              const sv = normalizeSplitViewId(liveTab.splitViewId);
              return sv !== undefined ? { splitViewId: sv } : {};
            })(),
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

export interface ControllerLifecycleHooks {
  executeCommand: (command: WorkspaceCommand) => Promise<CommandOutcome>;
}

export function createControllerLifecycle(
  ctx: ControllerContext,
  reconcile: WorkspaceReconcile,
  grouping: GroupingCommands,
  hooks: ControllerLifecycleHooks,
) {
  let hydrationInFlight: Promise<WorkspaceState> | null = null;
  const pendingReplacements: Array<{ addedTabId: number; removedTabId: number }> = [];

  function ensureHydrated(): Promise<WorkspaceState> {
    if (ctx.data.hydrationState === 'ready') {
      return Promise.resolve(ctx.data.state);
    }
    if (hydrationInFlight) {
      return hydrationInFlight;
    }

    ctx.data.hydrationState = 'hydrating';
    const hydrateStartMs = ctx.adapter.now();
    const promise = ctx.enqueueMutation(async () => {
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
          ctx.adapter.getLocalStorage(LOCAL_PREFERENCES_KEY),
          ctx.adapter.getLocalStorage(LOCAL_RULES_KEY),
          ctx.adapter.getSessionStorage(SESSION_BINDINGS_KEY),
          ctx.adapter.getSessionStorage(SESSION_COLLAPSED_KEY),
          ctx.adapter.getSessionStorage(SESSION_FOCUS_ROOTS_KEY),
          ctx.adapter.getSessionStorage(SESSION_DISMISSED_SUGGESTIONS_KEY),
          ctx.adapter.getLocalStorage(LOCAL_AFFINITY_KEY),
          ctx.adapter.getSessionStorage(SESSION_MANUAL_LOCKS_KEY),
          ctx.adapter.getSessionStorage(SESSION_TAB_ACTIVITY_KEY),
          ctx.adapter.getSessionStorage(SESSION_DISMISSED_PROMOTIONS_KEY),
          Promise.resolve()
            .then(() => ctx.adapter.getSessionStorage(SESSION_DIAGNOSTICS_KEY))
            .then((val) => {
              loadedRawDiagnostics = val;
              diagReadSettled = true;
              return val;
            })
            .catch(() => {
              diagReadSettled = true;
              return undefined;
            }),
          ctx.persistence ? ctx.persistence.loadLatest() : Promise.resolve(null),
          ctx.persistence
            ? ctx.persistence.listRecoveryMetas()
            : Promise.resolve([] as RecoverySnapshotMeta[]),
          ctx.persistence ? ctx.persistence.loadUndoJournal() : Promise.resolve(emptyUndoJournal()),
        ]);

        ctx.finishDiagnosticHydration(rawDiagnostics);

        const loadedFocusRoots = parseFocusRoots(rawFocusRoots);
        ctx.data.lastFocusedRootByWindow.clear();
        for (const [k, v] of loadedFocusRoots) ctx.data.lastFocusedRootByWindow.set(k, v);
        ctx.data.dismissedSuggestions = parseCollapsedIds(rawDismissed);
        ctx.data.affinityRecords = parseAffinityRecords(rawAffinity);
        ctx.data.manualLockedNodeIds = parseCollapsedIds(rawLocks);
        ctx.data.dismissedPromotions = parseCollapsedIds(rawDismissedPromos);
        const loadedActivity = parseTabActivityMap(rawTabActivity);
        ctx.data.tabLastActiveAt.clear();
        for (const [k, v] of loadedActivity) ctx.data.tabLastActiveAt.set(k, v);

        ctx.data.undoJournal = pruneUndoJournal(loadedUndo, ctx.adapter.now());
        ctx.data.state = {
          ...ctx.data.state,
          preferences: mergePreferences(rawPrefs),
          groupingRules: parseGroupingRules(rawRules),
          recoverySnapshots: recoveryMetas,
          undoSummary: summarizeUndoJournal(ctx.data.undoJournal, ctx.adapter.now()),
        };

        let loadedBindings = parseBindings(rawBindings);
        // Apply any tabs.replaced events received during cold-start BEFORE pruning
        while (pendingReplacements.length > 0) {
          const rep = pendingReplacements.shift()!;
          loadedBindings = rebindReplacedTab(loadedBindings, rep.addedTabId, rep.removedTabId);
          reconcile.rebindOpenerMapsOnReplace(rep.addedTabId, rep.removedTabId);
        }
        ctx.data.bindings = loadedBindings;
        ctx.data.collapsedNodeIds = parseCollapsedIds(rawCollapsed);

        let hydrated: WorkspaceState;
        if (latestDurable) {
          const [windowsRaw, tabsAll, groupsAll] = await Promise.all([
            ctx.adapter.getWindows(),
            ctx.adapter.getTabs(),
            ctx.adapter.getTabGroups(),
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
            tabs.some((t) => ctx.data.bindings.tabToNodeId[String(t.id)] !== undefined) ||
            groups.some((g) => ctx.data.bindings.groupToNodeId[String(g.id)] !== undefined);

          if (hasLiveBindingHit) {
            hydrateOutcome = 'warm';
            // Tier 1: Warm 30s SW wakeup — restore exact folders & nesting via live bindings
            const warmPrev = buildWarmSnapshotsFromDurable(
              latestDurable,
              ctx.data.bindings,
              liveWindows,
            );
            hydrated = await reconcile.reconcileFromChromeLocked(warmPrev, true);
          } else {
            // Tier 2: Full browser restart — run conservative URL + neighbor recovery
            const recovered = recoverWorkspaceAfterRestart({
              persisted: latestDurable,
              liveWindows,
              ...(ctx.options.createId ? { createId: ctx.options.createId } : {}),
            });
            ctx.data.bindings = recovered.bindings;
            ctx.data.collapsedNodeIds = recovered.collapsedNodeIds;
            const shouldSaveRecovery =
              recovered.ambiguous ||
              (recovered.unmatchedCount > 0 && persistedSnapshotHasStructure(latestDurable));
            hydrateOutcome = shouldSaveRecovery ? 'ambiguous_recovery' : 'cold_recovery';
            if (shouldSaveRecovery && ctx.persistence) {
              const counts = computeSnapshotCounts(latestDurable);
              const id = ctx.nextId(() => `rec-${ctx.adapter.now()}`);
              const nextMetas = await ctx.persistence.saveRecoverySnapshot({
                meta: {
                  id,
                  createdAt: ctx.adapter.now(),
                  reason: 'ambiguous_restart',
                  ...counts,
                },
                snapshot: latestDurable,
              });
              ctx.data.state = { ...ctx.data.state, recoverySnapshots: nextMetas };
            }
            const baseRevision = ctx.data.state.revision;
            ctx.data.state = {
              ...ctx.data.state,
              revision: baseRevision + 1,
              windows: recovered.windows,
              lastUpdatedAt: ctx.adapter.now(),
            };
            ctx.data.lastFocusedRootByWindow.clear();
            for (const win of recovered.windows) {
              const focused = findFocusedRootContainer(win);
              ctx.data.lastFocusedRootByWindow.set(
                win.windowId,
                focused.kind === 'group' ? `group:${focused.groupNodeId}` : focused.kind,
              );
            }
            ctx.data.state = {
              ...ctx.data.state,
              suggestions: reconcile.computeWorkspaceSuggestions(
                ctx.data.state.windows,
                ctx.data.state.preferences,
                ctx.data.state.groupingRules ?? [],
              ),
            };
            verifyDevWorkspaceInvariants(ctx.data.state, ctx.data.bindings, tabs, groups);
            await Promise.all([
              ctx.persistBindings(),
              ctx.persistCollapsed(),
              ctx.persistFocusRoots(),
              ctx.persistSessionSummary(),
            ]);
            await ctx.saveDurableNow();
            if (
              (ctx.data.pendingFocusAllWindows || ctx.data.pendingFocusWindowIds.size > 0) &&
              ctx.data.state.preferences.focus.enabled
            ) {
              const targetIds = ctx.data.pendingFocusAllWindows
                ? null
                : Array.from(ctx.data.pendingFocusWindowIds);
              ctx.data.pendingFocusAllWindows = false;
              ctx.data.pendingFocusWindowIds.clear();
              if (targetIds === null) {
                await reconcile.applyFocusModeLocked();
              } else {
                for (const winId of targetIds) {
                  await reconcile.applyFocusModeLocked(winId);
                }
              }
            } else {
              ctx.data.pendingFocusAllWindows = false;
              ctx.data.pendingFocusWindowIds.clear();
            }
            hydrated = ctx.data.state;
          }
        } else {
          hydrated = await reconcile.reconcileFromChromeLocked(undefined, true);
        }

        if (ctx.data.state.preferences.lifecycle.idleDiscardEnabled) {
          await reconcile.syncIdleDiscardAlarm();
        }
        ctx.data.hydrationState = 'ready';
        if (
          pendingReplacements.length > 0 ||
          ctx.data.pendingFocusAllWindows ||
          ctx.data.pendingFocusWindowIds.size > 0
        ) {
          if (pendingReplacements.length > 0) {
            let updatedBindings = ctx.data.bindings;
            while (pendingReplacements.length > 0) {
              const rep = pendingReplacements.shift()!;
              updatedBindings = rebindReplacedTab(
                updatedBindings,
                rep.addedTabId,
                rep.removedTabId,
              );
              reconcile.rebindOpenerMapsOnReplace(rep.addedTabId, rep.removedTabId);
            }
            ctx.data.bindings = updatedBindings;
            await ctx.persistBindings();
          }
          hydrated = await reconcile.reconcileFromChromeLocked(undefined, false);
        }
        ctx.notifyHydrated();
        ctx.recordDiagnostic({
          kind: 'sw.hydrate',
          outcome: hydrateOutcome,
          durationMs: Math.max(0, ctx.adapter.now() - hydrateStartMs),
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
        ctx.data.hydrationState = 'failed';
        if (!ctx.isDiagnosticsHydrated()) {
          if (!diagReadSettled) {
            loadedRawDiagnostics = await Promise.resolve()
              .then(() => ctx.adapter.getSessionStorage(SESSION_DIAGNOSTICS_KEY))
              .catch(() => undefined);
          }
          ctx.finishDiagnosticHydration(loadedRawDiagnostics);
        }
        ctx.recordDiagnostic({
          kind: 'sw.hydrate',
          outcome: 'error',
          errorCode: 'HYDRATION_FAILED',
          durationMs: Math.max(0, ctx.adapter.now() - hydrateStartMs),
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
      if (
        msg.lastKnownRevision === undefined ||
        msg.lastKnownRevision !== ctx.data.state.revision
      ) {
        client.send({ type: 'snapshot', state: ctx.data.state });
      }
      return;
    }
    void hooks
      .executeCommand(msg.payload)
      .then((outcome) => {
        client.send(buildAckMessage(msg.commandId, outcome));
      })
      .catch((err) => {
        client.send(
          buildAckMessage(msg.commandId, {
            ok: false,
            revision: ctx.data.state.revision,
            error: {
              code: 'COMMAND_FAILED',
              message: err instanceof Error ? err.message : String(err),
            },
          }),
        );
      });
  }

  const api = {
    handlePortConnect(port: ChromePortLike) {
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
            ctx.data.clients.delete(client);
          }
        },
      };

      const attachWhenHydrated = () => {
        void ensureHydrated()
          .then(() => {
            if (client.disconnected) return;
            ctx.data.clients.add(client);
            if (pendingSubscribe) {
              pendingSubscribe = false;
              client.send({ type: 'snapshot', state: ctx.data.state });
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
                    revision: ctx.data.state.revision,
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
        ctx.data.clients.delete(client);
        ctx.recordDiagnostic({ kind: 'sw.port', outcome: 'disconnected' });
      });

      ctx.recordDiagnostic({ kind: 'sw.port', outcome: 'connected' });

      port.onMessage.addListener((raw: unknown) => {
        if (ctx.data.hydrationState !== 'ready') {
          const parsed = parseClientMessage(raw);
          if (parsed?.type === 'subscribe') {
            pendingSubscribe = true;
          } else {
            buffered.push(raw);
          }
          if (ctx.data.hydrationState === 'idle' || ctx.data.hydrationState === 'failed') {
            attachWhenHydrated();
          }
          return;
        }
        processPortMessage(client, raw);
      });

      if (ctx.data.hydrationState === 'ready') {
        ctx.data.clients.add(client);
      } else {
        attachWhenHydrated();
      }
    },
    handleExternalEvent(event: ChromeWorkspaceEvent) {
      if (event.type === 'tabs.updated' && !hasRelevantTabUpdate(event.changeInfo)) {
        return;
      }
      if (event.type === 'navigation.createdTarget') {
        reconcile.recordNavigationOpener(event.tabId, event.sourceTabId);
        return;
      }
      if (event.type === 'navigation.committed') {
        reconcile.scheduleReconcile();
        if (
          ctx.data.hydrationState === 'ready' &&
          ctx.data.state.preferences.grouping.mode === 'auto' &&
          event.tabId !== undefined &&
          ctx.data.eligibleNewTabIds.has(event.tabId)
        ) {
          reconcile.scheduleSmartAutoForTab(event.tabId, true);
        }
        return;
      }
      if (event.type === 'alarm.fired') {
        if (
          event.name === IDLE_DISCARD_ALARM_NAME &&
          ctx.data.state.preferences.lifecycle.idleDiscardEnabled
        ) {
          void ctx
            .enqueueMutation(async () => {
              const discarded = await reconcile.runIdleDiscardLocked();
              await ctx.persistTabActivity();
              ctx.recordDiagnostic({ kind: 'sw.alarm', outcome: 'ok', tabCount: discarded });
            })
            .catch((err) => {
              ctx.recordDiagnostic({
                kind: 'sw.alarm',
                outcome: 'error',
                errorCode: 'CHROME_TAB_OP_FAILED',
              });
              console.warn('[nested-tabs] Idle discard alarm failed:', err);
            });
        }
        return;
      }
      if (event.type === 'tabs.replaced') {
        reconcile.rebindOpenerMapsOnReplace(event.addedTabId, event.removedTabId);
        if (ctx.data.hydrationState !== 'ready') {
          pendingReplacements.push({
            addedTabId: event.addedTabId,
            removedTabId: event.removedTabId,
          });
          return;
        }
        void ctx
          .enqueueMutation(async () => {
            ctx.data.bindings = rebindReplacedTab(
              ctx.data.bindings,
              event.addedTabId,
              event.removedTabId,
            );
            await ctx.persistBindings();
          })
          .then(() => reconcile.scheduleReconcile());
        return;
      }
      if (event.type === 'preferences.changed') {
        void ctx
          .enqueueMutation(() => grouping.applyPreferenceUpdateLocked(event.value, false))
          .catch((err) => {
            console.warn('[nested-tabs] Failed to apply preference change:', err);
          });
        return;
      }
      if (event.type === 'rules.changed') {
        void ctx
          .enqueueMutation(() => grouping.applyRulesUpdateLocked(event.value, false))
          .catch((err) => {
            console.warn('[nested-tabs] Failed to apply rules change:', err);
          });
        return;
      }
      if (event.type === 'tabs.activated') {
        if (event.windowId !== undefined) {
          ctx.data.pendingFocusWindowIds.add(event.windowId);
        } else {
          ctx.data.pendingFocusAllWindows = true;
        }
        if (ctx.data.hydrationState !== 'ready') return;
        reconcile.scheduleReconcile();
        return;
      }
      reconcile.scheduleReconcile();
    },
    async flushPendingReconcile() {
      if (reconcile.hasPendingCoalesce()) {
        const flushedCount = reconcile.flushCoalesceCounters();
        if (flushedCount > 0) {
          ctx.recordDiagnostic({ kind: 'sw.event', outcome: 'ok', eventCount: flushedCount });
        }
        await reconcile.runReconcileQueued();
      } else {
        await ctx.waitForMutationQueue();
      }
    },
  };

  return {
    ensureHydrated,
    isHydrated: () => ctx.data.hydrationState === 'ready',
    handlePortConnect: api.handlePortConnect,
    handleExternalEvent: api.handleExternalEvent,
    flushPendingReconcile: api.flushPendingReconcile,
  };
}
