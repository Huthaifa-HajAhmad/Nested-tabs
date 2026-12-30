import type { CommandOutcome } from '../core/protocol';
import {
  applyScopedCollapsedDiff,
  captureUndoCheckpoint,
  mapCheckpointWindows,
  popRedoEntry,
  popUndoEntry,
  pushUndoEntry,
  remapCheckpointWindows,
  summarizeUndoJournal,
  undoCheckpointsStructurallyEqual,
  type PersistedUndoJournal,
  type UndoJournalEntry,
  type UndoWorkspaceCheckpoint,
} from '../core/undo';
import type { WorkspaceState } from '../core/types';
import type { ControllerContext } from './controller-context';
import { createCheckpointApplier } from './undo-apply';
import type { WorkspaceProjection } from './workspace-projection';
import type { WorkspaceReconcile } from './workspace-reconcile';

const SESSION_BROWSER_KEY = 'nt_browser_session_v1';

/** Tabs that Smart Auto grouped in this entry. Undoing means the user disagreed with the move. */
function collectSmartAutoTabs(entry: UndoJournalEntry): string[] {
  if (!entry.label.startsWith('Smart Auto:')) return [];
  return entry.before.windows.flatMap((before) => {
    const after = entry.after.windows.find((w) => w.windowId === before.windowId);
    return before.ungrouped
      .filter((n) => n.kind === 'tab' && !after?.ungrouped.some((x) => x.nodeId === n.nodeId))
      .map((n) => n.nodeId);
  });
}

export function createUndoCommands(
  ctx: ControllerContext,
  projection: WorkspaceProjection,
  reconcile: WorkspaceReconcile,
) {
  const checkpoint = () => captureUndoCheckpoint(ctx.data.state.windows, ctx.data.collapsedNodeIds);

  /** The browser clears session storage when it closes, so the ID changes with every restart. */
  async function readBrowserSession(): Promise<string> {
    const saved = await ctx.adapter.getSessionStorage(SESSION_BROWSER_KEY);
    if (typeof saved === 'string') return saved;
    const created = `session-${ctx.adapter.now()}`;
    await ctx.safeSetSession(SESSION_BROWSER_KEY, created);
    return created;
  }

  async function findLiveWindows(
    entry: UndoJournalEntry,
    nearestFirst: UndoWorkspaceCheckpoint[],
  ): Promise<Map<number, number>> {
    const live = checkpoint().windows;
    if (entry.browserSession === (await readBrowserSession())) {
      return new Map(live.map((w) => [w.windowId, w.windowId]));
    }
    return mapCheckpointWindows(nearestFirst, live);
  }

  async function publishJournal(
    journal: PersistedUndoJournal,
    changes: Partial<WorkspaceState> = {},
  ): Promise<void> {
    ctx.data.undoJournal = journal;
    await ctx.persistence?.saveUndoJournal(journal);
    await ctx.publishState({
      ...changes,
      undoSummary: summarizeUndoJournal(journal, ctx.adapter.now()),
    });
  }

  async function runUndoable(
    label: string,
    fn: () => Promise<CommandOutcome>,
  ): Promise<CommandOutcome> {
    const before = checkpoint();
    const outcome = await fn();
    if (!outcome.ok) return outcome;
    const after = checkpoint();
    if (undoCheckpointsStructurallyEqual(before, after)) return outcome;
    const now = ctx.adapter.now();
    const id = ctx.nextId(() => `undo-${now}`);
    const browserSession = await readBrowserSession();
    const entry = { id, label, createdAt: now, browserSession, before, after };
    await publishJournal(pushUndoEntry(ctx.data.undoJournal, entry, now));
    return { ...outcome, revision: ctx.data.state.revision };
  }

  async function applyCheckpoint(
    entry: UndoJournalEntry,
    savedTarget: UndoWorkspaceCheckpoint,
    savedOpposite: UndoWorkspaceCheckpoint,
  ): Promise<CommandOutcome> {
    // Changes the browser reported since the last command decide which windows are still open.
    await reconcile.reconcileFromChromeLocked(undefined, false);
    const windowIds = await findLiveWindows(entry, [savedOpposite, savedTarget]);
    const target = remapCheckpointWindows(savedTarget, windowIds);
    const opposite = remapCheckpointWindows(savedOpposite, windowIds);

    const applier = createCheckpointApplier(ctx);
    await applier.load();
    const error = await applier.moveTabsBack(target);
    if (error) {
      await reconcile.reconcileFromChromeLocked(undefined, false);
      return { ok: false, revision: ctx.data.state.revision, error };
    }

    const windows = await applier.buildWindows(target);
    ctx.data.collapsedNodeIds = applyScopedCollapsedDiff(
      ctx.data.collapsedNodeIds,
      target,
      opposite,
    );
    await Promise.all([ctx.persistBindings(), ctx.persistCollapsed()]);
    for (const win of windows) {
      await projection.syncPhysicalTabProjection(win, undefined, undefined);
    }
    await reconcile.reconcileFromChromeLocked(windows, false);
    await ctx.saveDurableNow();
    return { ok: true, revision: ctx.data.state.revision };
  }

  async function handleUndo(): Promise<CommandOutcome> {
    const { entry, journal } = popUndoEntry(ctx.data.undoJournal, ctx.adapter.now());
    if (!entry) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'NOTHING_TO_UNDO', message: 'Nothing to undo.' },
      };
    }
    const res = await applyCheckpoint(entry, entry.before, entry.after);
    if (!res.ok) return res;

    const locks = ctx.data.manualLockedNodeIds;
    const newLocks = collectSmartAutoTabs(entry).filter((id) => !locks.has(id));
    for (const id of newLocks) locks.add(id);
    if (newLocks.length === 0) {
      await publishJournal(journal);
    } else {
      const { windows, preferences, groupingRules } = ctx.data.state;
      await ctx.persistManualLocks();
      await publishJournal(journal, {
        lockedTabNodeIds: Array.from(locks),
        suggestions: reconcile.computeWorkspaceSuggestions(
          windows,
          preferences,
          groupingRules ?? [],
        ),
      });
    }
    return { ok: true, revision: ctx.data.state.revision };
  }

  async function handleRedo(): Promise<CommandOutcome> {
    const { entry, journal } = popRedoEntry(ctx.data.undoJournal, ctx.adapter.now());
    if (!entry) {
      return {
        ok: false,
        revision: ctx.data.state.revision,
        error: { code: 'NOTHING_TO_REDO', message: 'Nothing to redo.' },
      };
    }
    const res = await applyCheckpoint(entry, entry.after, entry.before);
    if (!res.ok) return res;
    await publishJournal(journal);
    return { ok: true, revision: ctx.data.state.revision };
  }

  return { runUndoable, handleUndo, handleRedo };
}
