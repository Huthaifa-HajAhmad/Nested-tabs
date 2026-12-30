import * as v from 'valibot';
import { TabGroupColorSchema } from './schemas';
import { ungroupedSectionNodeId } from './url-policy';
import type { TabGroupColor, TreeNode, UndoSummary, WindowTreeSnapshot } from './types';

export const MAX_UNDO_ENTRIES = 100;
export const UNDO_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface UndoTreeNodeRecord {
  nodeId: string;
  kind: 'folder' | 'tab';
  title: string;
  collapsed: boolean;
  children: UndoTreeNodeRecord[];
}

export interface UndoGroupRecord {
  nodeId: string;
  chromeGroupId: number;
  title: string;
  color: TabGroupColor;
  collapsed: boolean;
  children: UndoTreeNodeRecord[];
}

export interface UndoWindowStateRecord {
  windowId: number;
  ungroupedCollapsed?: boolean;
  groups: UndoGroupRecord[];
  ungrouped: UndoTreeNodeRecord[];
}

export interface UndoWorkspaceCheckpoint {
  windows: UndoWindowStateRecord[];
  collapsedNodeIds: string[];
}

export interface UndoJournalEntry {
  id: string;
  label: string;
  createdAt: number;
  /** Window IDs in the checkpoints are valid only in the browser session that saved them. */
  browserSession?: string;
  before: UndoWorkspaceCheckpoint;
  after: UndoWorkspaceCheckpoint;
}

export interface PersistedUndoJournal {
  version: 1;
  undoStack: UndoJournalEntry[];
  redoStack: UndoJournalEntry[];
}

const UndoTreeNodeRecordSchema: v.GenericSchema<UndoTreeNodeRecord> = v.lazy(() =>
  v.object({
    nodeId: v.string(),
    kind: v.picklist(['folder', 'tab']),
    title: v.string(),
    collapsed: v.boolean(),
    children: v.array(UndoTreeNodeRecordSchema),
  }),
);

const UndoGroupRecordSchema = v.object({
  nodeId: v.string(),
  chromeGroupId: v.number(),
  title: v.string(),
  color: TabGroupColorSchema,
  collapsed: v.boolean(),
  children: v.array(UndoTreeNodeRecordSchema),
});

const UndoWindowStateRecordSchema = v.object({
  windowId: v.number(),
  ungroupedCollapsed: v.exactOptional(v.boolean()),
  groups: v.array(UndoGroupRecordSchema),
  ungrouped: v.array(UndoTreeNodeRecordSchema),
});

const UndoWorkspaceCheckpointSchema = v.object({
  windows: v.array(UndoWindowStateRecordSchema),
  collapsedNodeIds: v.array(v.string()),
});

const UndoJournalEntrySchema = v.object({
  id: v.string(),
  label: v.string(),
  createdAt: v.number(),
  browserSession: v.exactOptional(v.string()),
  before: UndoWorkspaceCheckpointSchema,
  after: UndoWorkspaceCheckpointSchema,
});

export const PersistedUndoJournalSchema = v.object({
  version: v.literal(1),
  undoStack: v.array(UndoJournalEntrySchema),
  redoStack: v.array(UndoJournalEntrySchema),
});

export function emptyUndoJournal(): PersistedUndoJournal {
  return { version: 1, undoStack: [], redoStack: [] };
}

function serializeUndoNodes(nodes: TreeNode[]): UndoTreeNodeRecord[] {
  return nodes.map((node) => ({
    nodeId: node.nodeId,
    kind: node.kind,
    title: node.title,
    collapsed: node.collapsed,
    children: serializeUndoNodes(node.children),
  }));
}

export function captureUndoCheckpoint(
  windows: WindowTreeSnapshot[],
  collapsedNodeIds: ReadonlySet<string>,
): UndoWorkspaceCheckpoint {
  return {
    windows: windows.map((win) => ({
      windowId: win.windowId,
      ...(win.ungroupedCollapsed ? { ungroupedCollapsed: true } : {}),
      groups: win.groups.map((g) => ({
        nodeId: g.nodeId,
        chromeGroupId: g.chromeGroupId,
        title: g.title,
        color: g.color,
        collapsed: g.collapsed,
        children: serializeUndoNodes(g.children),
      })),
      ungrouped: serializeUndoNodes(win.ungrouped),
    })),
    collapsedNodeIds: Array.from(collapsedNodeIds),
  };
}

export function pruneUndoJournal(journal: PersistedUndoJournal, now: number): PersistedUndoJournal {
  const cutoff = now - UNDO_TTL_MS;
  const undoStack = journal.undoStack
    .filter((entry) => entry.createdAt >= cutoff)
    .slice(-MAX_UNDO_ENTRIES);
  const redoStack = journal.redoStack
    .filter((entry) => entry.createdAt >= cutoff)
    .slice(-MAX_UNDO_ENTRIES);
  return { version: 1, undoStack, redoStack };
}

export function pushUndoEntry(
  journal: PersistedUndoJournal,
  entry: UndoJournalEntry,
  now: number,
): PersistedUndoJournal {
  const pruned = pruneUndoJournal(journal, now);
  const nextUndo = [...pruned.undoStack, entry].slice(-MAX_UNDO_ENTRIES);
  return {
    version: 1,
    undoStack: nextUndo,
    redoStack: [],
  };
}

export function popUndoEntry(
  journal: PersistedUndoJournal,
  now: number,
): { journal: PersistedUndoJournal; entry: UndoJournalEntry | null } {
  const pruned = pruneUndoJournal(journal, now);
  if (pruned.undoStack.length === 0) {
    return { journal: pruned, entry: null };
  }
  const undoStack = [...pruned.undoStack];
  const entry = undoStack.pop()!;
  const redoStack = [...pruned.redoStack, entry].slice(-MAX_UNDO_ENTRIES);
  return {
    journal: { version: 1, undoStack, redoStack },
    entry,
  };
}

export function popRedoEntry(
  journal: PersistedUndoJournal,
  now: number,
): { journal: PersistedUndoJournal; entry: UndoJournalEntry | null } {
  const pruned = pruneUndoJournal(journal, now);
  if (pruned.redoStack.length === 0) {
    return { journal: pruned, entry: null };
  }
  const redoStack = [...pruned.redoStack];
  const entry = redoStack.pop()!;
  const undoStack = [...pruned.undoStack, entry].slice(-MAX_UNDO_ENTRIES);
  return {
    journal: { version: 1, undoStack, redoStack },
    entry,
  };
}

export function summarizeUndoJournal(journal: PersistedUndoJournal, now: number): UndoSummary {
  const pruned = pruneUndoJournal(journal, now);
  const topUndo = pruned.undoStack.at(-1);
  const topRedo = pruned.redoStack.at(-1);
  return {
    canUndo: Boolean(topUndo),
    canRedo: Boolean(topRedo),
    ...(topUndo ? { undoLabel: topUndo.label } : {}),
    ...(topRedo ? { redoLabel: topRedo.label } : {}),
  };
}

function serializeStructureNodes(nodes: UndoTreeNodeRecord[]): unknown[] {
  return nodes.map((n) => [n.nodeId, n.kind, n.title, serializeStructureNodes(n.children)]);
}

export function undoCheckpointsStructurallyEqual(
  a: UndoWorkspaceCheckpoint,
  b: UndoWorkspaceCheckpoint,
): boolean {
  const norm = (cp: UndoWorkspaceCheckpoint) =>
    cp.windows.map((w) => [
      w.windowId,
      w.groups.map((g) => [
        g.nodeId,
        g.chromeGroupId,
        g.title,
        g.color,
        serializeStructureNodes(g.children),
      ]),
      serializeStructureNodes(w.ungrouped),
    ]);
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

export function applyScopedCollapsedDiff(
  current: ReadonlySet<string>,
  target: UndoWorkspaceCheckpoint,
  opposite: UndoWorkspaceCheckpoint,
): Set<string> {
  const targetSet = new Set(target.collapsedNodeIds);
  const oppositeSet = new Set(opposite.collapsedNodeIds);
  const next = new Set(current);
  const touched = new Set<string>([...targetSet, ...oppositeSet]);
  for (const id of touched) {
    if (targetSet.has(id) !== oppositeSet.has(id)) {
      if (targetSet.has(id)) next.add(id);
      else next.delete(id);
    }
  }
  return next;
}

/** Groups and folders are left out, or a folder with one tab would count twice. */
function collectCheckpointTabIds(win: UndoWindowStateRecord): string[] {
  const walk = (nodes: UndoTreeNodeRecord[]): string[] =>
    nodes.flatMap((n) => [...(n.kind === 'tab' ? [n.nodeId] : []), ...walk(n.children)]);
  return [...win.groups.flatMap((g) => walk(g.children)), ...walk(win.ungrouped)];
}

/**
 * Pairs of saved and live windows with shared nodes, the most similar pair first. Nodes that only
 * one side has count against a pair. So a one-tab window whose tab moved to a larger window does
 * not take that window's place.
 */
function rankWindowPairs(saved: UndoWindowStateRecord[], liveWindows: UndoWindowStateRecord[]) {
  const pairs = saved.flatMap((win) => {
    const nodeIds = new Set(collectCheckpointTabIds(win));
    return liveWindows.map((live) => {
      const liveIds = collectCheckpointTabIds(live);
      const hits = liveIds.filter((id) => nodeIds.has(id)).length;
      const similarity = hits / Math.max(nodeIds.size + liveIds.length - hits, 1);
      return { from: win.windowId, to: live.windowId, similarity };
    });
  });
  return pairs.filter((p) => p.similarity > 0).sort((x, y) => y.similarity - x.similarity);
}

/**
 * Window IDs change when the browser restarts, and an old ID can then belong to another window.
 * Node IDs stay the same, so they decide which live window a saved window is. A window ID without
 * an entry is closed. Give the checkpoint that is closest to the present state first.
 */
export function mapCheckpointWindows(
  checkpoints: UndoWorkspaceCheckpoint[],
  liveWindows: UndoWorkspaceCheckpoint['windows'],
): Map<number, number> {
  const mapped = new Map<number, number>();
  const taken = new Set<number>();
  for (const { windows } of checkpoints) {
    for (const { from, to } of rankWindowPairs(windows, liveWindows)) {
      if (mapped.has(from) || taken.has(to)) continue;
      mapped.set(from, to);
      taken.add(to);
    }
  }
  return mapped;
}

export function remapCheckpointWindows(
  checkpoint: UndoWorkspaceCheckpoint,
  windowIds: ReadonlyMap<number, number>,
): UndoWorkspaceCheckpoint {
  /** `undefined` marks the loose tabs of a closed window. */
  const sectionIds = new Map(
    checkpoint.windows.map((w) => {
      const liveId = windowIds.get(w.windowId);
      const sectionId = liveId === undefined ? undefined : ungroupedSectionNodeId(liveId);
      return [ungroupedSectionNodeId(w.windowId), sectionId];
    }),
  );
  return {
    windows: checkpoint.windows.flatMap((w) => {
      const windowId = windowIds.get(w.windowId);
      return windowId === undefined ? [] : [{ ...w, windowId }];
    }),
    collapsedNodeIds: checkpoint.collapsedNodeIds.flatMap((id) =>
      sectionIds.has(id) ? (sectionIds.get(id) ?? []) : id,
    ),
  };
}
