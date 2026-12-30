import { hasSplitViewTab } from '../core/dnd';
import type { ChromeTabSnapshot, TabNode, WindowTreeSnapshot } from '../core/types';
import { normalizeSplitViewId } from '../core/url-policy';
import type { ControllerContext } from './controller-context';
import type { HistoryCommands } from './history-commands';
import type { SuggestionPlacement } from './suggestion-placement';
import { collectTabNodesInSubtree } from './workspace-projection';
import type { WorkspaceReconcile } from './workspace-reconcile';

/** A tab that Smart Auto moved is left alone for this long, even if its page changes again. */
const MOVE_COOLDOWN_MS = 30_000;

interface Candidate {
  window: WindowTreeSnapshot;
  tab: TabNode;
}

/** Groups new background tabs on its own, once their page has settled. */
export function createSmartAuto(
  ctx: ControllerContext,
  reconcile: WorkspaceReconcile,
  history: HistoryCommands,
  placeSuggestedTab: SuggestionPlacement,
) {
  const settleTimers = new Map<number, () => void>();
  const lastMovedAtByNodeId = new Map<string, number>();
  const isEnabled = () => ctx.data.state.preferences.grouping.mode === 'auto';

  function clear(): void {
    for (const cancel of settleTimers.values()) cancel();
    settleTimers.clear();
    ctx.data.eligibleNewTabIds.clear();
  }

  function schedule(tabId: number, reset = false): void {
    if (!isEnabled()) return;
    const cancelExisting = settleTimers.get(tabId);
    if (cancelExisting) {
      if (!reset) return;
      cancelExisting();
    }
    const delay = ctx.autoSettleMsOverride ?? ctx.data.state.preferences.grouping.settleDebounceMs;
    const cancel = ctx.scheduleTimer(() => {
      settleTimers.delete(tabId);
      ctx
        .enqueueMutation(() => run(tabId))
        .catch((err) => {
          console.warn('[nested-tabs] Smart Auto failed:', err);
        });
    }, delay);
    settleTimers.set(tabId, cancel);
  }

  function mayMove(tab: ChromeTabSnapshot | undefined): tab is ChromeTabSnapshot {
    return (
      tab !== undefined &&
      !tab.pinned &&
      !tab.active &&
      !tab.audible &&
      tab.groupId === -1 &&
      tab.autoDiscardable !== false &&
      normalizeSplitViewId(tab.splitViewId) === undefined
    );
  }

  /** Returns the tab only when it and every tab nested under it may be moved. */
  async function findCandidate(tabId: number): Promise<Candidate | null> {
    const liveTabs = new Map((await ctx.adapter.getTabs()).map((t) => [t.id, t]));
    const window = ctx.data.state.windows.find((w) => w.windowId === liveTabs.get(tabId)?.windowId);
    const tab = window?.ungrouped.find((n) => n.kind === 'tab' && n.tabId === tabId);
    if (!window || tab?.kind !== 'tab' || hasSplitViewTab(tab)) return null;
    const subtree: TabNode[] = [];
    collectTabNodesInSubtree(tab, subtree);
    const allMayMove = subtree.every(
      (n) => !ctx.data.manualLockedNodeIds.has(n.nodeId) && mayMove(liveTabs.get(n.tabId)),
    );
    return allMayMove ? { window, tab } : null;
  }

  async function run(tabId: number): Promise<void> {
    if (!isEnabled()) return;
    const eligibleUntil = ctx.data.eligibleNewTabIds.get(tabId);
    if (eligibleUntil === undefined || eligibleUntil <= ctx.adapter.now()) {
      ctx.data.eligibleNewTabIds.delete(tabId);
      return;
    }
    const candidate = await findCandidate(tabId);
    if (!candidate) return;
    const { window, tab } = candidate;
    const lastMovedAt = lastMovedAtByNodeId.get(tab.nodeId) ?? 0;
    if (ctx.adapter.now() - lastMovedAt < MOVE_COOLDOWN_MS) return;

    const suggestion = reconcile
      .evaluateWindow(window)
      .find((s) => s.tabId === tabId && (s.band === 'would-auto' || s.band === 'rule-match'));
    if (!suggestion) return;

    ctx.data.eligibleNewTabIds.delete(tabId);
    lastMovedAtByNodeId.set(tab.nodeId, ctx.adapter.now());
    const outcome = await history.runUndoable(`Smart Auto: ${suggestion.targetGroupTitle}`, () =>
      placeSuggestedTab(window, tab, suggestion),
    );
    if (outcome.ok) {
      ctx.recordDiagnostic({ kind: 'sw.smart_auto', outcome: 'ok' });
      return;
    }
    const { code, message } = outcome.error;
    ctx.recordDiagnostic({ kind: 'sw.smart_auto', outcome: 'error', errorCode: code });
    console.warn('[nested-tabs] Smart Auto skipped:', code, message);
  }

  return { clear, schedule };
}

export type SmartAuto = ReturnType<typeof createSmartAuto>;
