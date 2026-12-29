import { hasSplitViewTab } from '../core/dnd';
import { findFocusedRootContainer, planFocusModeGroupUpdates } from '../core/focus';
import {
  computeRulePromotions,
  evaluateWindowSuggestions,
  type TabRuntimeHint,
} from '../core/grouping-intelligence';
import { type CommandOutcome, IDLE_DISCARD_ALARM_NAME } from '../core/protocol';
import { compileGroupingRules } from '../core/rules';
import {
  createFolderInWindow,
  moveNodeInWindow,
  nestNewTabUnderOpener,
  reconcileWindowFromChrome,
} from '../core/tree';
import {
  type AssistedSuggestion,
  type ChromeGroupSnapshot,
  type ChromeTabSnapshot,
  type GroupingRule,
  type GroupNode,
  type LiveBindingMap,
  type Preferences,
  type TabNode,
  type TreeMutationResult,
  type WindowTreeSnapshot,
  type WorkspaceState,
} from '../core/types';
import { normalizeSplitViewId } from '../core/url-policy';
import { extractRegistrableDomainWithTldts, validateDomainWithTldts } from './tldts-parser';
import { verifyDevWorkspaceInvariants, type ControllerContext } from './controller-context';
import {
  collectDfsTabIds,
  collectLiveNodeIds,
  collectTabNodesInSubtree,
  collectWindowTabIds,
  findFolderByIdInTree,
  type WorkspaceProjection,
} from './workspace-projection';

const OPENER_TTL_MS = 15_000;
const MAX_PENDING_OPENERS = 256;
export interface WorkspaceReconcileHooks {
  runUndoable: (label: string, fn: () => Promise<CommandOutcome>) => Promise<CommandOutcome>;
  commitWindowMutation: (
    result: TreeMutationResult,
    allowEmptyFolder?: boolean,
  ) => Promise<CommandOutcome>;
}

export function createWorkspaceReconcile(
  ctx: ControllerContext,
  projection: WorkspaceProjection,
  hooks: WorkspaceReconcileHooks,
) {
  let pendingEventCount = 0;
  const pendingNavigationOpeners = new Map<number, { openerTabId: number; expiresAt: number }>();
  const autoSettleTimers = new Map<number, () => void>();
  const lastAutoMovedAtByNodeId = new Map<string, number>();
  const tabAutoDiscardableById = new Map<number, boolean>();
  const knownOpenerByTabId = new Map<number, number>();
  const tabRuntimeById = new Map<number, TabRuntimeHint>();
  let coalesceTimer: (() => void) | null = null;
  let firstPendingAt: number | null = null;

  async function syncIdleDiscardAlarm(): Promise<void> {
    if (ctx.data.state.preferences.lifecycle.idleDiscardEnabled) {
      if (ctx.adapter.setPeriodicAlarm) {
        await ctx.adapter.setPeriodicAlarm(
          IDLE_DISCARD_ALARM_NAME,
          Math.max(1, Math.min(ctx.data.state.preferences.lifecycle.idleDiscardMinutes, 15)),
        );
      }
    } else if (ctx.adapter.clearAlarm) {
      await ctx.adapter.clearAlarm(IDLE_DISCARD_ALARM_NAME);
    }
  }

  function computePromotions(rules: GroupingRule[], prefs: Preferences) {
    if (!prefs.grouping.rulePromotionPrompts) return [];
    return computeRulePromotions(ctx.data.affinityRecords, rules, ctx.data.dismissedPromotions);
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
        dismissedKeys: ctx.data.dismissedSuggestions,
        affinityRecords: ctx.data.affinityRecords,
        lockedTabNodeIds: ctx.data.manualLockedNodeIds,
      });
      if (preferences.grouping.mode === 'auto') {
        for (const s of evaluated) {
          if (
            ctx.data.eligibleNewTabIds.has(s.tabId) &&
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
    ctx.data.eligibleNewTabIds.clear();
  }

  function scheduleSmartAutoForTab(tabId: number, reset = false) {
    if (ctx.data.state.preferences.grouping.mode !== 'auto') return;
    const existing = autoSettleTimers.get(tabId);
    if (existing !== undefined) {
      if (!reset) return;
      existing();
      autoSettleTimers.delete(tabId);
    }
    const delay = ctx.autoSettleMsOverride ?? ctx.data.state.preferences.grouping.settleDebounceMs;
    const cancel = ctx.scheduleTimer(() => {
      autoSettleTimers.delete(tabId);
      void ctx
        .enqueueMutation(() => runSmartAutoForTabLocked(tabId))
        .catch((err) => {
          console.warn('[nested-tabs] Smart Auto failed:', err);
        });
    }, delay);
    autoSettleTimers.set(tabId, cancel);
  }

  async function runSmartAutoForTabLocked(tabId: number): Promise<void> {
    if (ctx.data.state.preferences.grouping.mode !== 'auto') return;
    const exp = ctx.data.eligibleNewTabIds.get(tabId);
    if (exp === undefined || exp <= ctx.adapter.now()) {
      ctx.data.eligibleNewTabIds.delete(tabId);
      return;
    }

    const liveTabs = await ctx.adapter.getTabs();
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

    const win = ctx.data.state.windows.find((w) => w.windowId === lt.windowId);
    if (!win) return;
    const tabNode = win.ungrouped.find((n) => n.kind === 'tab' && n.tabId === tabId);
    if (!tabNode || tabNode.kind !== 'tab') return;
    const subtreeTabNodes: TabNode[] = [];
    collectTabNodesInSubtree(tabNode, subtreeTabNodes);
    const liveTabById = new Map(liveTabs.map((t) => [t.id, t]));
    if (hasSplitViewTab(tabNode)) return;
    for (const tn of subtreeTabNodes) {
      if (ctx.data.manualLockedNodeIds.has(tn.nodeId)) return;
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
    if (ctx.adapter.now() - lastMoved < 30_000) return;

    const compiledRules = compileGroupingRules(
      ctx.data.state.groupingRules ?? [],
      validateDomainWithTldts,
    );
    const candidates = evaluateWindowSuggestions({
      window: win,
      settings: { ...ctx.data.state.preferences.grouping, mode: 'auto' },
      compiledRules,
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
      openerByTabId: knownOpenerByTabId,
      tabRuntimeById,
      dismissedKeys: ctx.data.dismissedSuggestions,
      affinityRecords: ctx.data.affinityRecords,
      lockedTabNodeIds: ctx.data.manualLockedNodeIds,
    });
    const pick = candidates.find(
      (s) => s.tabId === tabId && (s.band === 'would-auto' || s.band === 'rule-match'),
    );
    if (!pick) return;

    ctx.data.eligibleNewTabIds.delete(tabId);
    lastAutoMovedAtByNodeId.set(tabNode.nodeId, ctx.adapter.now());
    const smartAutoOutcome = await hooks.runUndoable(
      `Smart Auto: ${pick.targetGroupTitle}`,
      async () => {
        if (pick.targetGroupNodeId) {
          const grp = win.groups.find((g) => g.nodeId === pick.targetGroupNodeId);
          if (!grp || grp.shared) {
            return {
              ok: false,
              revision: ctx.data.state.revision,
              error: {
                code: 'GROUP_UNAVAILABLE',
                message: 'Target group is missing or shared.',
              },
            };
          }
          const mutability = await projection.resolveGroupMutability(grp.chromeGroupId, grp);
          if (mutability !== 'mutable') {
            return {
              ok: false,
              revision: ctx.data.state.revision,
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
          return hooks.commitWindowMutation(moveRes, true);
        }
        if (!ctx.adapter.groupTabs) {
          return {
            ok: false,
            revision: ctx.data.state.revision,
            error: {
              code: 'GROUP_API_UNAVAILABLE',
              message: 'Tab grouping API is unavailable.',
            },
          };
        }
        const subtreeTabIds = collectDfsTabIds([tabNode]);
        const groupRes = await ctx.runTabOp(() => ctx.adapter.groupTabs!(subtreeTabIds));
        if (!groupRes.ok || groupRes.value === -1) {
          return {
            ok: false,
            revision: ctx.data.state.revision,
            error: {
              code: 'GROUP_CREATE_FAILED',
              message: 'Could not create a new tab group.',
            },
          };
        }
        const newGroupId = groupRes.value;
        const rollbackNewGroup = async () => {
          if (ctx.adapter.ungroupTabs) {
            await ctx.runTabOp(() => ctx.adapter.ungroupTabs!(subtreeTabIds));
          }
          await reconcileFromChromeLocked(undefined, false);
        };
        if (ctx.adapter.updateTabGroupMeta) {
          const metaRes = await ctx.runTabOp(() =>
            ctx.adapter.updateTabGroupMeta!(newGroupId, {
              title: pick.targetGroupTitle,
              color: pick.targetGroupColor,
            }),
          );
          if (!metaRes.ok) {
            await rollbackNewGroup();
            return {
              ok: false,
              revision: ctx.data.state.revision,
              error: {
                code: 'GROUP_META_FAILED',
                message: 'Could not update title or color on the new group.',
              },
            };
          }
        }
        await reconcileFromChromeLocked(undefined, false);
        const updatedWin = ctx.data.state.windows.find((w) => w.windowId === win.windowId);
        const newGrp = updatedWin?.groups.find((g) => g.chromeGroupId === newGroupId);
        if (!updatedWin || !newGrp) {
          await rollbackNewGroup();
          return {
            ok: false,
            revision: ctx.data.state.revision,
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
            ...(ctx.options.createId ? { createId: ctx.options.createId } : {}),
          });
          if (!created.ok || !created.createdNodeId) {
            await rollbackNewGroup();
            return {
              ok: false,
              revision: ctx.data.state.revision,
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
          const commitRes = await hooks.commitWindowMutation(moved, true);
          if (!commitRes.ok) {
            await rollbackNewGroup();
            return commitRes;
          }
          return commitRes;
        }
        return { ok: true, revision: ctx.data.state.revision };
      },
    );
    if (!smartAutoOutcome.ok) {
      ctx.recordDiagnostic({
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
      ctx.recordDiagnostic({ kind: 'sw.smart_auto', outcome: 'ok' });
    }
  }

  async function runIdleDiscardLocked(windowId?: number): Promise<number> {
    if (!ctx.adapter.discardTab) return 0;
    const now = ctx.adapter.now();
    const minIdleMs = ctx.data.state.preferences.lifecycle.idleDiscardMinutes * 60_000;
    const [liveTabs, liveGroups] = await Promise.all([
      ctx.adapter.getTabs(),
      ctx.adapter.getTabGroups(),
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
      const nodeId = ctx.data.bindings.tabToNodeId[String(t.id)];
      if (nodeId && ctx.data.manualLockedNodeIds.has(nodeId)) continue;
      const lastSeen = t.lastAccessed ?? ctx.data.tabLastActiveAt.get(t.id) ?? now;
      if (now - lastSeen < minIdleMs) continue;
      const res = await ctx.runTabOp(() => ctx.adapter.discardTab!(t.id));
      if (res.ok) discardedCount += 1;
    }

    if (discardedCount > 0) {
      await reconcileFromChromeLocked(undefined, false);
    }
    return discardedCount;
  }

  function recordNavigationOpener(tabId: number, sourceTabId: number) {
    const now = ctx.adapter.now();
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
    if (entry.expiresAt <= ctx.adapter.now()) return undefined;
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

  async function reconcileFromChromeLocked(
    prevWindowsOverride?: WindowTreeSnapshot[],
    allowOpenerNesting = true,
  ): Promise<WorkspaceState> {
    const reconcileStartMs = ctx.adapter.now();
    const [windowsRaw, tabsAll, groupsAll] = await Promise.all([
      ctx.adapter.getWindows(),
      ctx.adapter.getTabs(),
      ctx.adapter.getTabGroups(),
    ]);

    const normalWindowIds = new Set(windowsRaw.map((w) => w.id));
    const tabs = tabsAll.filter((t) => normalWindowIds.has(t.windowId));
    const groups = groupsAll.filter((g) => normalWindowIds.has(g.windowId));

    const prevList = prevWindowsOverride ?? ctx.data.state.windows;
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
      tabToNodeId: { ...ctx.data.bindings.tabToNodeId },
      groupToNodeId: { ...ctx.data.bindings.groupToNodeId },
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
        collapsedNodeIds: ctx.data.collapsedNodeIds,
        pruneStaleBindings: false,
        ...(ctx.options.createId ? { createId: ctx.options.createId } : {}),
      });
      nextBindings = reconciled.bindings;
      let snap = reconciled.snapshot;

      if (allowOpenerNesting && ctx.data.state.preferences.behavior.nestUnderOpener) {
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
            if (
              nestRes.targetChromeGroupId !== null &&
              tab.groupId !== nestRes.targetChromeGroupId
            ) {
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
    if (ctx.adapter.groupTabs && groupsToAssign.length > 0) {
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
        const mutability = await projection.resolveGroupMutability(
          groupId,
          targetWin?.groups.find((g) => g.chromeGroupId === groupId),
        );
        if (mutability !== 'mutable') {
          failedGroupIds.add(groupId);
          continue;
        }
        const res = await ctx.runTabOp(() => ctx.adapter.groupTabs!(tabIds, groupId));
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
            if (ctx.data.collapsedNodeIds.delete(expandedId)) collapsedPruned = true;
          }
        }
      }
    } else {
      const [freshTabsAll, freshGroupsAll] = await Promise.all([
        ctx.adapter.getTabs(),
        ctx.adapter.getTabGroups(),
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
              if (ctx.data.collapsedNodeIds.delete(expandedId)) collapsedPruned = true;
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
              collapsedNodeIds: ctx.data.collapsedNodeIds,
              pruneStaleBindings: false,
              ...(ctx.options.createId ? { createId: ctx.options.createId } : {}),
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
          collapsedNodeIds: ctx.data.collapsedNodeIds,
          pruneStaleBindings: false,
          ...(ctx.options.createId ? { createId: ctx.options.createId } : {}),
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
              if (ctx.data.collapsedNodeIds.delete(expandedId)) collapsedPruned = true;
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
        await projection.syncPhysicalTabProjection(targetWin, undefined, undefined);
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
    for (const id of Array.from(ctx.data.collapsedNodeIds)) {
      if (!liveNodeIds.has(id)) {
        ctx.data.collapsedNodeIds.delete(id);
        collapsedPruned = true;
      }
    }

    // Track live opener links & pendingUrl/status runtime hints for v1.1 Assisted Grouping
    const nowTs = ctx.adapter.now();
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
        const prev = ctx.data.tabLastActiveAt.get(t.id);
        if (prev === undefined || nowTs - prev >= 30_000) {
          ctx.data.tabLastActiveAt.set(t.id, nowTs);
          tabActivityChanged = true;
        }
      } else if (!ctx.data.tabLastActiveAt.has(t.id)) {
        ctx.data.tabLastActiveAt.set(t.id, t.lastAccessed ?? nowTs);
        tabActivityChanged = true;
      }
      if (
        ctx.data.hydrationState === 'ready' &&
        ctx.data.state.preferences.grouping.mode === 'auto' &&
        !prevTabIds.has(t.id) &&
        !t.pinned &&
        t.groupId === -1
      ) {
        ctx.data.eligibleNewTabIds.set(t.id, nowTs + 120_000);
      }
    }
    for (const tabId of Array.from(ctx.data.tabLastActiveAt.keys())) {
      if (!liveNumericTabIds.has(tabId)) {
        ctx.data.tabLastActiveAt.delete(tabId);
        tabActivityChanged = true;
      }
    }
    for (const [tabId, exp] of Array.from(ctx.data.eligibleNewTabIds.entries())) {
      if (!liveNumericTabIds.has(tabId) || exp <= nowTs) ctx.data.eligibleNewTabIds.delete(tabId);
    }
    for (const lockId of Array.from(ctx.data.manualLockedNodeIds)) {
      if (!liveNodeIds.has(lockId)) {
        ctx.data.manualLockedNodeIds.delete(lockId);
        locksPruned = true;
      }
    }
    for (const [tabId, openerId] of Array.from(knownOpenerByTabId.entries())) {
      if (!liveNumericTabIds.has(tabId) || !liveNumericTabIds.has(openerId)) {
        knownOpenerByTabId.delete(tabId);
      }
    }

    let dismissedPruned = false;
    for (const key of Array.from(ctx.data.dismissedSuggestions)) {
      const tabNodeId = key.split('|')[0] ?? '';
      if (!liveNodeIds.has(tabNodeId)) {
        ctx.data.dismissedSuggestions.delete(key);
        dismissedPruned = true;
      }
    }

    const enforceAll = ctx.data.pendingFocusAllWindows;
    const enforceWinIds = new Set(ctx.data.pendingFocusWindowIds);
    ctx.data.pendingFocusAllWindows = false;
    ctx.data.pendingFocusWindowIds.clear();
    let focusRootsChanged = false;
    for (const win of nextWindows) {
      const focused = findFocusedRootContainer(win);
      const nextKey = focused.kind === 'group' ? `group:${focused.groupNodeId}` : focused.kind;
      const prevKey = ctx.data.lastFocusedRootByWindow.get(win.windowId);
      if (prevKey !== nextKey) {
        ctx.data.lastFocusedRootByWindow.set(win.windowId, nextKey);
        focusRootsChanged = true;
      }
      if (
        (enforceAll || enforceWinIds.has(win.windowId)) &&
        ctx.data.state.preferences.focus.enabled &&
        (prevKey === undefined || prevKey !== nextKey)
      ) {
        const updates = planFocusModeGroupUpdates(win, ctx.data.state.preferences.focus);
        for (const upd of updates) {
          const grp = win.groups.find((g) => g.chromeGroupId === upd.chromeGroupId);
          const mutability = await projection.resolveGroupMutability(upd.chromeGroupId, grp);
          if (mutability !== 'mutable') continue;
          const res = await ctx.runTabOp(() =>
            ctx.adapter.updateTabGroup(upd.chromeGroupId, { collapsed: upd.collapsed }),
          );
          if (res.ok && grp) {
            grp.collapsed = upd.collapsed;
          }
        }
      }
    }
    for (const winId of Array.from(ctx.data.lastFocusedRootByWindow.keys())) {
      if (!normalWindowIds.has(winId)) {
        ctx.data.lastFocusedRootByWindow.delete(winId);
        focusRootsChanged = true;
      }
    }

    const baseRevision = ctx.data.state.revision;
    const nextRevision = baseRevision + 1;
    const lastUpdatedAt = ctx.adapter.now();

    ctx.data.bindings = nextBindings;
    const nextSuggestions = computeWorkspaceSuggestions(
      nextWindows,
      ctx.data.state.preferences,
      ctx.data.state.groupingRules ?? [],
    );
    const nextState: WorkspaceState = {
      ...ctx.data.state,
      revision: nextRevision,
      windows: nextWindows,
      preferences: ctx.data.state.preferences,
      suggestions: nextSuggestions,
      rulePromotions: computePromotions(
        ctx.data.state.groupingRules ?? [],
        ctx.data.state.preferences,
      ),
      lockedTabNodeIds: Array.from(ctx.data.manualLockedNodeIds),
      lastUpdatedAt,
    };
    verifyDevWorkspaceInvariants(nextState, nextBindings, liveTabsForCleanup, liveGroupsForCleanup);
    ctx.data.state = nextState;

    const writes: Promise<void>[] = [ctx.persistBindings(), ctx.persistSessionSummary()];
    if (collapsedPruned) {
      writes.push(ctx.persistCollapsed());
    }
    if (focusRootsChanged) {
      writes.push(ctx.persistFocusRoots());
    }
    if (dismissedPruned) {
      writes.push(ctx.persistDismissedSuggestions());
    }
    if (locksPruned) {
      writes.push(ctx.persistManualLocks());
    }
    if (tabActivityChanged) {
      writes.push(ctx.persistTabActivity());
    }
    await Promise.all(writes);
    ctx.scheduleDurableSave();

    if (baseRevision > 0) {
      ctx.broadcastPatch(baseRevision);
    }

    if (
      ctx.data.hydrationState === 'ready' &&
      ctx.data.state.preferences.grouping.mode === 'auto'
    ) {
      for (const tabId of ctx.data.eligibleNewTabIds.keys()) {
        scheduleSmartAutoForTab(tabId);
      }
    }

    ctx.recordDiagnostic({
      kind: 'sw.reconcile',
      outcome: 'ok',
      durationMs: Math.max(0, ctx.adapter.now() - reconcileStartMs),
      windowCount: nextState.windows.length,
      tabCount: liveTabsForCleanup.length,
      groupCount: liveGroupsForCleanup.length,
    });
    return ctx.data.state;
  }

  function runReconcileQueued(): Promise<WorkspaceState> {
    return ctx.enqueueMutation(() => reconcileFromChromeLocked());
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
    const now = ctx.adapter.now();
    if (firstPendingAt === null) {
      firstPendingAt = now;
    }
    const elapsed = now - firstPendingAt;
    const remainingCap = Math.max(0, ctx.maxCoalesceMs - elapsed);
    const delay = Math.min(ctx.coalesceMs, remainingCap);

    if (coalesceTimer !== null) {
      coalesceTimer();
    }
    coalesceTimer = ctx.scheduleTimer(() => {
      const flushedCount = flushCoalesceCounters();
      ctx.recordDiagnostic({ kind: 'sw.event', outcome: 'ok', eventCount: flushedCount });
      void runReconcileQueued().catch((err) => {
        console.warn('[nested-tabs] Scheduled reconcile failed:', err);
      });
    }, delay);
  }

  async function applyFocusModeLocked(windowId?: number): Promise<number> {
    const targets =
      windowId !== undefined
        ? ctx.data.state.windows.filter((w) => w.windowId === windowId)
        : ctx.data.state.windows;
    let changed = 0;
    const updatedGroups = new Map<number, boolean>();

    for (const win of targets) {
      const updates = planFocusModeGroupUpdates(win, ctx.data.state.preferences.focus);
      for (const upd of updates) {
        const grp = win.groups.find((g) => g.chromeGroupId === upd.chromeGroupId);
        const mutability = await projection.resolveGroupMutability(upd.chromeGroupId, grp);
        if (mutability !== 'mutable') continue;
        const res = await ctx.runTabOp(() =>
          ctx.adapter.updateTabGroup(upd.chromeGroupId, { collapsed: upd.collapsed }),
        );
        if (res.ok) {
          updatedGroups.set(upd.chromeGroupId, upd.collapsed);
          changed += 1;
        }
      }
    }

    if (changed > 0) {
      const baseRevision = ctx.data.state.revision;
      ctx.data.state = {
        ...ctx.data.state,
        revision: baseRevision + 1,
        windows: ctx.data.state.windows.map((w) => ({
          ...w,
          groups: w.groups.map((g) =>
            updatedGroups.has(g.chromeGroupId)
              ? { ...g, collapsed: updatedGroups.get(g.chromeGroupId)! }
              : g,
          ),
        })),
        lastUpdatedAt: ctx.adapter.now(),
      };
      await ctx.persistSessionSummary();
      ctx.broadcastPatch(baseRevision);
    }
    return changed;
  }

  return {
    syncIdleDiscardAlarm,
    computePromotions,
    computeWorkspaceSuggestions,
    clearSmartAutoTimersAndEligibility,
    scheduleSmartAutoForTab,
    runSmartAutoForTabLocked,
    runIdleDiscardLocked,
    recordNavigationOpener,
    consumeNavigationOpener,
    rebindOpenerMapsOnReplace,
    reconcileFromChromeLocked,
    runReconcileQueued,
    clearCoalesceTimer,
    flushCoalesceCounters,
    hasPendingCoalesce: () => coalesceTimer !== null,
    scheduleReconcile,
    applyFocusModeLocked,
  };
}

export type WorkspaceReconcile = ReturnType<typeof createWorkspaceReconcile>;
