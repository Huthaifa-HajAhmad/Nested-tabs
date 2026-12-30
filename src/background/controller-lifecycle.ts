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
  SCHEDULED_SNAPSHOT_ALARM_NAME,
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
  persistedSnapshotHasStructure,
  recoverWorkspaceAfterRestart,
} from '../core/recovery';
import { mergePreferences, parseAffinityRecords, parseGroupingRules } from '../core/schemas';
import { rebindReplacedTab } from '../core/tree';
import { type RecoverySnapshotMeta, type WorkspaceState } from '../core/types';
import { emptyUndoJournal, pruneUndoJournal, summarizeUndoJournal } from '../core/undo';
import type { ChromePortLike } from './chrome-adapter';
import { type ClosedWindows } from './closed-windows';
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
import { type ScheduledSnapshots } from './scheduled-snapshots';
import {
  parseBindings,
  parseCollapsedIds,
  parseFocusRoots,
  parseTabActivityMap,
} from './session-parsers';
import { type SmartAuto } from './smart-auto';
import { saveWorkspaceSnapshot } from './snapshot-store';
import { buildWarmSnapshots } from './warm-recovery';

export interface ControllerLifecycleHooks {
  executeCommand: (command: WorkspaceCommand) => Promise<CommandOutcome>;
}

export function createControllerLifecycle(
  ctx: ControllerContext,
  reconcile: WorkspaceReconcile,
  grouping: GroupingCommands,
  closedWindows: ClosedWindows,
  scheduledSnapshots: ScheduledSnapshots,
  smartAuto: SmartAuto,
  hooks: ControllerLifecycleHooks,
) {
  let hydrationInFlight: Promise<WorkspaceState> | null = null;
  const pendingReplacements: Array<{ addedTabId: number; removedTabId: number }> = [];

  /** Keeps a copy of the browser as it was before this extension could change anything. */
  async function saveBaselineSnapshot(): Promise<void> {
    const { windows, recoverySnapshots } = ctx.data.state;
    if (windows.length === 0 || recoverySnapshots?.length) return;
    await saveWorkspaceSnapshot(ctx, { reason: 'baseline', label: 'Before Nested Tabs' });
    await ctx.persistSessionSummary();
  }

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
        await closedWindows.load();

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
            await closedWindows.rememberClosedWhileStopped(latestDurable, { tabs, groups });
            // Tier 1: Warm 30s SW wakeup — restore exact folders & nesting via live bindings
            const warmPrev = buildWarmSnapshots(latestDurable, ctx.data.bindings, {
              tabs,
              groups,
            });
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
            // First, because the next save drops the windows that did not come back.
            await closedWindows.rememberUnmatched(latestDurable, recovered);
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
            hydrated = closedWindows.hasRecords()
              ? await reconcile.reconcileFromChromeLocked(undefined, false)
              : ctx.data.state;
          }
        } else {
          // Nothing was saved before, so every open tab is old. Nesting them would move real tabs.
          await reconcile.reconcileFromChromeLocked(undefined, false);
          await saveBaselineSnapshot();
          // A link the user opened during startup is new, so its tab still goes under its opener.
          hydrated = reconcile.hasPendingNavigationOpeners()
            ? await reconcile.reconcileFromChromeLocked()
            : ctx.data.state;
        }

        if (ctx.data.state.preferences.lifecycle.idleDiscardEnabled) {
          await reconcile.syncIdleDiscardAlarm();
        }
        if (ctx.data.state.preferences.snapshots.scheduleEnabled) {
          await scheduledSnapshots.syncAlarm();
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
          smartAuto.schedule(event.tabId, true);
        }
        return;
      }
      if (event.type === 'alarm.fired') {
        if (event.name === SCHEDULED_SNAPSHOT_ALARM_NAME) {
          void ctx.enqueueMutation(scheduledSnapshots.saveIfDue).catch((err) => {
            console.warn('[nested-tabs] Scheduled snapshot failed:', err);
          });
          return;
        }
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
