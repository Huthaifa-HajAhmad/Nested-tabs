import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { ChromePlatformAdapter } from '../../src/background/chrome-adapter';
import { createWorkspaceController } from '../../src/background/store';
import { assertValidWindowTree, assertWorkspaceInvariants } from '../../src/core/invariants';
import {
  recoverWorkspaceAfterRestart,
  serializeWorkspaceForPersistence,
} from '../../src/core/recovery';
import { DEFAULT_PREFERENCES } from '../../src/core/schemas';
import {
  createFolderInWindow,
  deleteFolderInWindow,
  indentNodeInWindow,
  moveNodeInWindow,
  outdentNodeInWindow,
  rebindReplacedTab,
  reconcileWindowFromChrome,
  renameFolderInWindow,
  transferNodeAcrossWindows,
} from '../../src/core/tree';
import {
  applyScopedCollapsedDiff,
  captureUndoCheckpoint,
  emptyUndoJournal,
  MAX_UNDO_ENTRIES,
  popRedoEntry,
  popUndoEntry,
  pruneUndoJournal,
  pushUndoEntry,
  UNDO_TTL_MS,
  undoCheckpointsStructurallyEqual,
  type PersistedUndoJournal,
  type UndoTreeNodeRecord,
  type UndoWorkspaceCheckpoint,
} from '../../src/core/undo';
import type {
  ChromeGroupSnapshot,
  ChromeTabSnapshot,
  FolderNode,
  LiveBindingMap,
  MoveMode,
  TreeNode,
  WindowTreeSnapshot,
} from '../../src/core/types';

interface ModelTab {
  id: number;
  windowId: number;
  groupId: number;
  index: number;
  pinned: boolean;
  splitViewId?: number;
  title: string;
  url: string;
}

interface ModelState {
  tabs: Map<number, ModelTab>;
  groups: Map<number, ChromeGroupSnapshot>;
  collapsedIds: Set<string>;
  undoLabels: Array<{ label: string; createdAt: number }>;
  redoLabels: Array<{ label: string; createdAt: number }>;
  nowMs: number;
  nextTabId: number;
  nextFolderSeq: number;
  nextEntrySeq: number;
  nodeIdSeq: number;
}

interface RealState {
  windows: WindowTreeSnapshot[];
  bindings: LiveBindingMap;
  journal: PersistedUndoJournal;
}

const BASE_NOW = 1_735_459_200_000;

function makeChromeTabsForWindow(model: ModelState, windowId: number): ChromeTabSnapshot[] {
  return Array.from(model.tabs.values())
    .filter((t) => t.windowId === windowId)
    .sort((a, b) => a.index - b.index)
    .map((t) => ({
      id: t.id,
      windowId: t.windowId,
      index: t.index,
      title: t.title,
      url: t.url,
      pinned: t.pinned,
      active: false,
      groupId: t.groupId,
      audible: false,
      muted: false,
      discarded: false,
      ...(t.splitViewId !== undefined ? { splitViewId: t.splitViewId } : {}),
    }));
}

function normalizeIndices(model: ModelState, windowId: number): void {
  const list = Array.from(model.tabs.values())
    .filter((t) => t.windowId === windowId)
    .sort((a, b) => a.index - b.index || a.id - b.id);
  list.forEach((tab, idx) => {
    tab.index = idx;
  });
}

function allChromeTabs(model: ModelState): ChromeTabSnapshot[] {
  return [1, 2].flatMap((winId) => makeChromeTabsForWindow(model, winId));
}

function allChromeGroups(model: ModelState): ChromeGroupSnapshot[] {
  return Array.from(model.groups.values()).map((g) => ({ ...g }));
}

function collectNodes(
  nodes: readonly TreeNode[],
  inShared: boolean,
  out: Array<{ node: TreeNode; inShared: boolean }>,
): void {
  for (const node of nodes) {
    out.push({ node, inShared });
    collectNodes(node.children, inShared, out);
  }
}

function collectWindowNodes(win: WindowTreeSnapshot): Array<{ node: TreeNode; inShared: boolean }> {
  const out: Array<{ node: TreeNode; inShared: boolean }> = [];
  for (const g of win.groups) {
    collectNodes(g.children, g.shared, out);
  }
  collectNodes(win.ungrouped, false, out);
  return out;
}

function collectMutableFolders(win: WindowTreeSnapshot): FolderNode[] {
  return collectWindowNodes(win)
    .filter(
      (x): x is { node: FolderNode; inShared: boolean } => !x.inShared && x.node.kind === 'folder',
    )
    .map((x) => x.node);
}

function nodeSubtreeContainsSplitView(node: TreeNode): boolean {
  if (node.kind === 'tab' && node.splitViewId !== undefined) return true;
  return node.children.some(nodeSubtreeContainsSplitView);
}

function nodeSubtreeContainsId(node: TreeNode, id: string): boolean {
  if (node.nodeId === id) return true;
  return node.children.some((c) => nodeSubtreeContainsId(c, id));
}

function collectDfsTabIds(nodes: readonly TreeNode[]): number[] {
  const ids: number[] = [];
  for (const node of nodes) {
    if (node.kind === 'tab') ids.push(node.tabId);
    ids.push(...collectDfsTabIds(node.children));
  }
  return ids;
}

function syncChromeFromWindowSnapshot(model: ModelState, win: WindowTreeSnapshot): void {
  const nextIds = new Map<number, { groupId: number; pinned: boolean }>();
  for (const p of win.pinnedTabs) {
    nextIds.set(p.tabId, { groupId: -1, pinned: true });
  }
  for (const g of win.groups) {
    for (const tid of collectDfsTabIds(g.children)) {
      nextIds.set(tid, { groupId: g.chromeGroupId, pinned: false });
    }
  }
  for (const tid of collectDfsTabIds(win.ungrouped)) {
    nextIds.set(tid, { groupId: -1, pinned: false });
  }
  let idx = 0;
  for (const [tid, meta] of nextIds) {
    const t = model.tabs.get(tid);
    if (t) {
      t.windowId = win.windowId;
      t.groupId = meta.groupId;
      t.pinned = meta.pinned;
      t.index = idx++;
    }
  }
}

function reconcileAll(real: RealState, model: ModelState): void {
  let nextBindings: LiveBindingMap = {
    tabToNodeId: { ...real.bindings.tabToNodeId },
    groupToNodeId: { ...real.bindings.groupToNodeId },
  };
  const nextWindows: WindowTreeSnapshot[] = [];
  const allLiveTabKeys = new Set<string>();
  const allLiveGroupKeys = new Set<string>();

  for (const winId of [1, 2]) {
    const winTabs = makeChromeTabsForWindow(model, winId);
    const winGroups = Array.from(model.groups.values())
      .filter((g) => g.windowId === winId)
      .map((g) => ({ ...g }));
    for (const t of winTabs) allLiveTabKeys.add(String(t.id));
    for (const g of winGroups) allLiveGroupKeys.add(String(g.id));

    const prev = real.windows.find((w) => w.windowId === winId);
    const rec = reconcileWindowFromChrome({
      windowId: winId,
      focused: winId === 1,
      tabs: winTabs,
      groups: winGroups,
      ...(prev ? { previousSnapshot: prev } : {}),
      bindings: nextBindings,
      collapsedNodeIds: model.collapsedIds,
      pruneStaleBindings: false,
      createId: () => `sm-node-${++model.nodeIdSeq}`,
    });
    nextBindings = rec.bindings;
    nextWindows.push(rec.snapshot);
  }

  for (const key of Object.keys(nextBindings.tabToNodeId)) {
    if (!allLiveTabKeys.has(key)) delete nextBindings.tabToNodeId[key];
  }
  for (const key of Object.keys(nextBindings.groupToNodeId)) {
    if (!allLiveGroupKeys.has(key)) delete nextBindings.groupToNodeId[key];
  }

  real.windows = nextWindows;
  real.bindings = nextBindings;
}

function assertCoreInvariants(real: RealState, model: ModelState, checkScopeOrder = false): void {
  for (const win of real.windows) {
    assertValidWindowTree(win);
  }
  const liveTabs = allChromeTabs(model);
  const liveGroups = allChromeGroups(model);
  assertWorkspaceInvariants(
    {
      revision: 1,
      windows: real.windows,
      preferences: DEFAULT_PREFERENCES,
      lastUpdatedAt: model.nowMs,
    },
    real.bindings,
    { tabs: liveTabs, groups: liveGroups },
  );

  // Verify independent tab inventory & group/window/pinned membership
  const seen = new Map<number, { windowId: number; groupId: number; pinned: boolean }>();
  for (const win of real.windows) {
    for (const p of win.pinnedTabs) {
      seen.set(p.tabId, { windowId: win.windowId, groupId: -1, pinned: true });
    }
    for (const g of win.groups) {
      for (const tid of collectDfsTabIds(g.children)) {
        seen.set(tid, { windowId: win.windowId, groupId: g.chromeGroupId, pinned: false });
      }
    }
    for (const tid of collectDfsTabIds(win.ungrouped)) {
      seen.set(tid, { windowId: win.windowId, groupId: -1, pinned: false });
    }
  }
  expect(seen.size).toBe(model.tabs.size);
  for (const [tid, expected] of model.tabs) {
    const actual = seen.get(tid);
    expect(actual).toEqual({
      windowId: expected.windowId,
      groupId: expected.groupId,
      pinned: expected.pinned,
    });
  }

  // Within each native scope (each group and ungrouped), DFS order matches Chrome index order.
  if (checkScopeOrder) {
    for (const win of real.windows) {
      for (const g of win.groups) {
        const dfsIds = collectDfsTabIds(g.children);
        const chromeOrder = dfsIds
          .slice()
          .sort((a, b) => (model.tabs.get(a)?.index ?? 0) - (model.tabs.get(b)?.index ?? 0));
        expect(dfsIds).toEqual(chromeOrder);
      }
      const ungIds = collectDfsTabIds(win.ungrouped);
      const ungChromeOrder = ungIds
        .slice()
        .sort((a, b) => (model.tabs.get(a)?.index ?? 0) - (model.tabs.get(b)?.index ?? 0));
      expect(ungIds).toEqual(ungChromeOrder);
    }
  }

  // Undo journal invariants
  expect(real.journal.undoStack.length).toBeLessThanOrEqual(MAX_UNDO_ENTRIES);
  expect(real.journal.redoStack.length).toBeLessThanOrEqual(MAX_UNDO_ENTRIES);
  expect(real.journal.undoStack.map((e) => e.label)).toEqual(model.undoLabels.map((e) => e.label));
  expect(real.journal.redoStack.map((e) => e.label)).toEqual(model.redoLabels.map((e) => e.label));
}

function createInitialCoreFixture(): { model: ModelState; real: RealState } {
  const tabs = new Map<number, ModelTab>([
    [
      101,
      {
        id: 101,
        windowId: 1,
        groupId: -1,
        index: 0,
        pinned: true,
        title: 'Mail',
        url: 'https://mail.example.com/101',
      },
    ],
    [
      102,
      {
        id: 102,
        windowId: 1,
        groupId: 10,
        index: 1,
        pinned: false,
        title: 'Work A',
        url: 'https://work.example.com/102',
      },
    ],
    [
      103,
      {
        id: 103,
        windowId: 1,
        groupId: 10,
        index: 2,
        pinned: false,
        title: 'Work B',
        url: 'https://work.example.com/103',
      },
    ],
    [
      104,
      {
        id: 104,
        windowId: 1,
        groupId: 11,
        index: 3,
        pinned: false,
        title: 'Shared A',
        url: 'https://shared.example.com/104',
      },
    ],
    [
      105,
      {
        id: 105,
        windowId: 1,
        groupId: -1,
        index: 4,
        pinned: false,
        splitViewId: 77,
        title: 'Split A',
        url: 'https://split.example.com/105',
      },
    ],
    [
      106,
      {
        id: 106,
        windowId: 1,
        groupId: -1,
        index: 5,
        pinned: false,
        title: 'Loose A',
        url: 'https://loose.example.com/106',
      },
    ],
    [
      201,
      {
        id: 201,
        windowId: 2,
        groupId: 20,
        index: 0,
        pinned: false,
        title: 'Docs A',
        url: 'https://docs.example.com/201',
      },
    ],
    [
      202,
      {
        id: 202,
        windowId: 2,
        groupId: -1,
        index: 1,
        pinned: false,
        title: 'Loose B',
        url: 'https://loose.example.com/202',
      },
    ],
  ]);
  const groups = new Map<number, ChromeGroupSnapshot>([
    [10, { id: 10, windowId: 1, title: 'Work', color: 'blue', collapsed: false, shared: false }],
    [11, { id: 11, windowId: 1, title: 'Shared', color: 'purple', collapsed: false, shared: true }],
    [20, { id: 20, windowId: 2, title: 'Docs', color: 'green', collapsed: false, shared: false }],
  ]);
  const model: ModelState = {
    tabs,
    groups,
    collapsedIds: new Set(['unrelated-collapsed-id']),
    undoLabels: [],
    redoLabels: [],
    nowMs: BASE_NOW,
    nextTabId: 300,
    nextFolderSeq: 1,
    nextEntrySeq: 1,
    nodeIdSeq: 1,
  };
  const real: RealState = {
    windows: [],
    bindings: { tabToNodeId: {}, groupToNodeId: {} },
    journal: emptyUndoJournal(),
  };
  reconcileAll(real, model);
  return { model, real };
}

function recordUndoEntry(
  model: ModelState,
  real: RealState,
  label: string,
  before: UndoWorkspaceCheckpoint,
): void {
  const after = captureUndoCheckpoint(real.windows, model.collapsedIds);
  const entry = {
    id: `u-${++model.nextEntrySeq}`,
    label,
    createdAt: model.nowMs,
    before,
    after,
  };
  real.journal = pushUndoEntry(real.journal, entry, model.nowMs);
  const cutoff = model.nowMs - UNDO_TTL_MS;
  model.undoLabels = [
    ...model.undoLabels.filter((e) => e.createdAt >= cutoff),
    { label, createdAt: model.nowMs },
  ].slice(-MAX_UNDO_ENTRIES);
  model.redoLabels = [];
}

function pruneModelHistory(model: ModelState): void {
  const cutoff = model.nowMs - UNDO_TTL_MS;
  model.undoLabels = model.undoLabels.filter((e) => e.createdAt >= cutoff).slice(-MAX_UNDO_ENTRIES);
  model.redoLabels = model.redoLabels.filter((e) => e.createdAt >= cutoff).slice(-MAX_UNDO_ENTRIES);
}

class CreateFolderCmd implements fc.Command<ModelState, RealState> {
  constructor(
    private readonly winIdx: number,
    private readonly parentPick: number,
  ) {}
  check = () => true;
  run(model: ModelState, real: RealState): void {
    const win = real.windows[this.winIdx % real.windows.length]!;
    const mutableParents: Array<string | null> = [
      null,
      ...win.groups.filter((g) => !g.shared).map((g) => g.nodeId),
      ...collectMutableFolders(win).map((f) => f.nodeId),
    ];
    const parentId = mutableParents[this.parentPick % mutableParents.length] ?? null;
    const before = captureUndoCheckpoint(real.windows, model.collapsedIds);
    const res = createFolderInWindow(win, {
      parentId,
      title: `Folder ${model.nextFolderSeq++}`,
      createId: () => `sm-fld-${++model.nodeIdSeq}`,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    real.windows[this.winIdx % real.windows.length] = res.window;
    syncChromeFromWindowSnapshot(model, res.window);
    recordUndoEntry(model, real, 'createFolder', before);
    assertCoreInvariants(real, model);
  }
  toString = () => `CreateFolder(w=${this.winIdx},p=${this.parentPick})`;
}

class RenameFolderCmd implements fc.Command<ModelState, RealState> {
  constructor(
    private readonly winIdx: number,
    private readonly pick: number,
    private readonly suffix: number,
  ) {}
  check = () => true;
  run(model: ModelState, real: RealState): void {
    const win = real.windows[this.winIdx % real.windows.length]!;
    const folders = collectMutableFolders(win);
    if (folders.length === 0) return;
    const target = folders[this.pick % folders.length]!;
    const res = renameFolderInWindow(win, target.nodeId, `Renamed ${this.suffix}`);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    real.windows[this.winIdx % real.windows.length] = res.window;
    assertCoreInvariants(real, model);
  }
  toString = () => `RenameFolder(w=${this.winIdx},f=${this.pick})`;
}

class DeleteFolderCmd implements fc.Command<ModelState, RealState> {
  constructor(
    private readonly winIdx: number,
    private readonly pick: number,
  ) {}
  check = () => true;
  run(model: ModelState, real: RealState): void {
    const win = real.windows[this.winIdx % real.windows.length]!;
    const folders = collectMutableFolders(win);
    if (folders.length === 0) return;
    const target = folders[this.pick % folders.length]!;
    const before = captureUndoCheckpoint(real.windows, model.collapsedIds);
    const res = deleteFolderInWindow(win, target.nodeId);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    real.windows[this.winIdx % real.windows.length] = res.window;
    syncChromeFromWindowSnapshot(model, res.window);
    recordUndoEntry(model, real, 'deleteFolder', before);
    assertCoreInvariants(real, model);
  }
  toString = () => `DeleteFolder(w=${this.winIdx},f=${this.pick})`;
}

class IndentOrOutdentCmd implements fc.Command<ModelState, RealState> {
  constructor(
    private readonly op: 'indent' | 'outdent',
    private readonly winIdx: number,
    private readonly pick: number,
  ) {}
  check = () => true;
  run(model: ModelState, real: RealState): void {
    const win = real.windows[this.winIdx % real.windows.length]!;
    const candidates = collectWindowNodes(win).filter((x) => !x.inShared);
    if (candidates.length === 0) return;
    const chosen = candidates[this.pick % candidates.length]!.node;
    const prevWindows = structuredClone(real.windows);
    const res =
      this.op === 'indent'
        ? indentNodeInWindow(win, chosen.nodeId)
        : outdentNodeInWindow(win, chosen.nodeId);
    if (!res.ok) {
      expect(real.windows).toEqual(prevWindows);
    } else {
      real.windows[this.winIdx % real.windows.length] = res.window;
      syncChromeFromWindowSnapshot(model, res.window);
    }
    assertCoreInvariants(real, model);
  }
  toString = () => `${this.op}(w=${this.winIdx},n=${this.pick})`;
}

class MoveNodeCmd implements fc.Command<ModelState, RealState> {
  constructor(
    private readonly winIdx: number,
    private readonly srcPick: number,
    private readonly dstPick: number,
    private readonly mode: MoveMode,
  ) {}
  check = () => true;
  run(model: ModelState, real: RealState): void {
    const win = real.windows[this.winIdx % real.windows.length]!;
    const sources = collectWindowNodes(win).filter((x) => !x.inShared);
    if (sources.length === 0) return;
    const src = sources[this.srcPick % sources.length]!.node;
    if (nodeSubtreeContainsSplitView(src)) return;
    const targets: Array<string | null> = [
      null,
      ...win.groups.filter((g) => !g.shared).map((g) => g.nodeId),
      ...sources
        .map((s) => s.node.nodeId)
        .filter((id) =>
          this.mode === 'subtree' ? !nodeSubtreeContainsId(src, id) : id !== src.nodeId,
        ),
    ];
    const targetParentId = targets[this.dstPick % targets.length] ?? null;
    const prevWindows = structuredClone(real.windows);
    const res = moveNodeInWindow(win, { nodeId: src.nodeId, targetParentId, moveMode: this.mode });
    if (res.ok) {
      real.windows[this.winIdx % real.windows.length] = res.window;
      syncChromeFromWindowSnapshot(model, res.window);
    } else {
      expect(real.windows).toEqual(prevWindows);
    }
    assertCoreInvariants(real, model);
  }
  toString = () => `MoveNode(w=${this.winIdx},mode=${this.mode})`;
}

class TransferAcrossWindowsCmd implements fc.Command<ModelState, RealState> {
  constructor(
    private readonly srcWinIdx: number,
    private readonly srcPick: number,
    private readonly dstPick: number,
    private readonly mode: MoveMode,
  ) {}
  check = () => true;
  run(model: ModelState, real: RealState): void {
    const sIdx = this.srcWinIdx % 2;
    const tIdx = 1 - sIdx;
    const srcWin = real.windows[sIdx]!;
    const dstWin = real.windows[tIdx]!;
    const sources = collectWindowNodes(srcWin).filter((x) => !x.inShared);
    if (sources.length === 0) return;
    const src = sources[this.srcPick % sources.length]!.node;
    if (nodeSubtreeContainsSplitView(src)) return;
    const targets: Array<string | null> = [
      null,
      ...dstWin.groups.filter((g) => !g.shared).map((g) => g.nodeId),
    ];
    const targetParentId = targets[this.dstPick % targets.length] ?? null;
    const res = transferNodeAcrossWindows(srcWin, dstWin, {
      nodeId: src.nodeId,
      targetParentId,
      moveMode: this.mode,
    });
    if (res.ok) {
      real.windows[sIdx] = res.sourceWindow;
      real.windows[tIdx] = res.targetWindow;
      syncChromeFromWindowSnapshot(model, res.sourceWindow);
      syncChromeFromWindowSnapshot(model, res.targetWindow);
      reconcileAll(real, model);
    }
    assertCoreInvariants(real, model, res.ok);
  }
  toString = () => `Transfer(sw=${this.srcWinIdx},mode=${this.mode})`;
}

class OpenChromeTabCmd implements fc.Command<ModelState, RealState> {
  constructor(
    private readonly winIdx: number,
    private readonly groupPick: number,
  ) {}
  check = (m: Readonly<ModelState>) => m.tabs.size < 20;
  run(model: ModelState, real: RealState): void {
    const winId = (this.winIdx % 2) + 1;
    const winGroups = Array.from(model.groups.values()).filter((g) => g.windowId === winId);
    const groupId =
      this.groupPick % (winGroups.length + 1) === 0
        ? -1
        : winGroups[(this.groupPick - 1) % winGroups.length]!.id;
    const id = ++model.nextTabId;
    model.tabs.set(id, {
      id,
      windowId: winId,
      groupId,
      index: 999,
      pinned: false,
      title: `New ${id}`,
      url: `https://new.example.com/${id}`,
    });
    normalizeIndices(model, winId);
    reconcileAll(real, model);
    assertCoreInvariants(real, model, true);
  }
  toString = () => `OpenChromeTab(w=${this.winIdx})`;
}

class CloseChromeTabCmd implements fc.Command<ModelState, RealState> {
  constructor(private readonly pick: number) {}
  check = (m: Readonly<ModelState>) => m.tabs.size > 4;
  run(model: ModelState, real: RealState): void {
    const deletable = Array.from(model.tabs.values()).filter(
      (t) => !t.pinned && t.splitViewId === undefined && t.groupId !== 11,
    );
    if (deletable.length === 0) return;
    const target = deletable[this.pick % deletable.length]!;
    model.tabs.delete(target.id);
    normalizeIndices(model, target.windowId);
    reconcileAll(real, model);
    assertCoreInvariants(real, model, true);
  }
  toString = () => `CloseChromeTab(${this.pick})`;
}

class ReplaceChromeTabCmd implements fc.Command<ModelState, RealState> {
  constructor(private readonly pick: number) {}
  check = () => true;
  run(model: ModelState, real: RealState): void {
    const list = Array.from(model.tabs.values());
    const target = list[this.pick % list.length]!;
    const prevNodeId = real.bindings.tabToNodeId[String(target.id)];
    const newId = ++model.nextTabId;
    model.tabs.delete(target.id);
    model.tabs.set(newId, { ...target, id: newId });
    real.bindings = rebindReplacedTab(real.bindings, newId, target.id);
    reconcileAll(real, model);
    expect(real.bindings.tabToNodeId[String(newId)]).toBe(prevNodeId);
    assertCoreInvariants(real, model, true);
  }
  toString = () => `ReplaceChromeTab(${this.pick})`;
}

class ReorderChromeTabsCmd implements fc.Command<ModelState, RealState> {
  constructor(
    private readonly winIdx: number,
    private readonly seedShift: number,
  ) {}
  check = () => true;
  run(model: ModelState, real: RealState): void {
    const winId = (this.winIdx % 2) + 1;
    const list = Array.from(model.tabs.values()).filter((t) => t.windowId === winId);
    if (list.length < 2) return;
    const a = this.seedShift % list.length;
    const b = (a + 1) % list.length;
    const tmp = list[a]!.index;
    list[a]!.index = list[b]!.index;
    list[b]!.index = tmp;
    normalizeIndices(model, winId);
    reconcileAll(real, model);
    assertCoreInvariants(real, model, true);
  }
  toString = () => `ReorderChromeTabs(w=${this.winIdx})`;
}

class RegroupOrPinChromeTabCmd implements fc.Command<ModelState, RealState> {
  constructor(
    private readonly op: 'regroup' | 'pin',
    private readonly pick: number,
    private readonly groupPick: number,
  ) {}
  check = () => true;
  run(model: ModelState, real: RealState): void {
    const candidates = Array.from(model.tabs.values()).filter(
      (t) => t.splitViewId === undefined && t.groupId !== 11,
    );
    if (candidates.length === 0) return;
    const target = candidates[this.pick % candidates.length]!;
    if (this.op === 'pin') {
      target.pinned = !target.pinned;
      if (target.pinned) target.groupId = -1;
    } else if (!target.pinned) {
      const mutableGroups = Array.from(model.groups.values()).filter(
        (g) => g.windowId === target.windowId && !g.shared,
      );
      target.groupId =
        this.groupPick % (mutableGroups.length + 1) === 0
          ? -1
          : mutableGroups[(this.groupPick - 1) % mutableGroups.length]!.id;
    }
    normalizeIndices(model, target.windowId);
    reconcileAll(real, model);
    assertCoreInvariants(real, model, true);
  }
  toString = () => `${this.op}(${this.pick})`;
}

class ReconcileUnchangedCmd implements fc.Command<ModelState, RealState> {
  check = () => true;
  run(model: ModelState, real: RealState): void {
    const beforeWindows = structuredClone(real.windows);
    const beforeBindings = structuredClone(real.bindings);
    reconcileAll(real, model);
    expect(real.windows).toEqual(beforeWindows);
    expect(real.bindings).toEqual(beforeBindings);
    assertCoreInvariants(real, model, true);
  }
  toString = () => 'ReconcileUnchanged';
}

class UndoHistoryCmd implements fc.Command<ModelState, RealState> {
  constructor(
    private readonly op: 'popUndo' | 'popRedo' | 'advance',
    private readonly pastTtl = true,
  ) {}
  check = () => true;
  run(model: ModelState, real: RealState): void {
    if (this.op === 'popUndo') {
      const popped = popUndoEntry(real.journal, model.nowMs);
      pruneModelHistory(model);
      real.journal = popped.journal;
      if (popped.entry) {
        const label = model.undoLabels.pop()!;
        model.redoLabels = [...model.redoLabels, label].slice(-MAX_UNDO_ENTRIES);
        const scoped = applyScopedCollapsedDiff(
          new Set([...model.collapsedIds, 'scoped-toggle']),
          popped.entry.before,
          {
            ...popped.entry.after,
            collapsedNodeIds: [...popped.entry.after.collapsedNodeIds, 'scoped-toggle'],
          },
        );
        expect(scoped.has('unrelated-collapsed-id')).toBe(true);
        expect(scoped.has('scoped-toggle')).toBe(false);
      }
    } else if (this.op === 'popRedo') {
      const popped = popRedoEntry(real.journal, model.nowMs);
      pruneModelHistory(model);
      real.journal = popped.journal;
      if (popped.entry) {
        const label = model.redoLabels.pop()!;
        model.undoLabels = [...model.undoLabels, label].slice(-MAX_UNDO_ENTRIES);
      }
    } else {
      model.nowMs += this.pastTtl ? UNDO_TTL_MS + 1 : UNDO_TTL_MS - 1;
      real.journal = pruneUndoJournal(real.journal, model.nowMs);
      pruneModelHistory(model);
    }
    assertCoreInvariants(real, model);
  }
  toString = () => `History(${this.op}${this.op === 'advance' ? `,pastTtl=${this.pastTtl}` : ''})`;
}

class SerializeAndRestartCmd implements fc.Command<ModelState, RealState> {
  constructor(private readonly mode: 'unique' | 'dup-equal' | 'dup-unequal') {}
  check = () => true;
  run(model: ModelState, real: RealState): void {
    const persisted = serializeWorkspaceForPersistence(
      real.windows,
      model.collapsedIds,
      model.nowMs,
    );
    let nextRemapTabId = 10_000;
    let nextRemapGroupId = 20_000;
    let win0GroupIdMap = new Map<number, number>();
    const liveWindows = real.windows.map((win, winIdx) => {
      const winGroups = allChromeGroups(model).filter((g) => g.windowId === win.windowId);
      const groupIdMap = new Map<number, number>();
      const remappedGroups = winGroups.map((g) => {
        const nextId = ++nextRemapGroupId;
        groupIdMap.set(g.id, nextId);
        return { ...g, id: nextId };
      });
      if (winIdx === 0) win0GroupIdMap = groupIdMap;
      return {
        windowId: win.windowId,
        focused: win.focused,
        tabs: makeChromeTabsForWindow(model, win.windowId).map((t) => ({
          ...t,
          id: ++nextRemapTabId,
          groupId: t.groupId !== -1 ? (groupIdMap.get(t.groupId) ?? -1) : -1,
        })),
        groups: remappedGroups,
      };
    });
    const rec = recoverWorkspaceAfterRestart({ persisted, liveWindows });
    if (this.mode === 'unique') {
      for (const win of rec.windows) {
        assertValidWindowTree(win);
      }
      expect(rec.unmatchedCount).toBe(0);
    } else {
      const pWin0 = persisted.windows[0]!;
      let targetGroupIdx = -1;
      let baseTab = pWin0.ungrouped.find((n) => n.kind === 'tab');
      if (!baseTab) {
        for (let gIdx = 0; gIdx < pWin0.groups.length; gIdx++) {
          const found = pWin0.groups[gIdx]!.children.find((n) => n.kind === 'tab');
          if (found) {
            baseTab = found;
            targetGroupIdx = gIdx;
            break;
          }
        }
      }
      if (!baseTab || baseTab.kind !== 'tab') return;
      const dupUrl = baseTab.rawUrl;
      const dupLive = structuredClone(liveWindows);
      const win1 = dupLive[0]!;
      let targetGroupId = -1;
      if (targetGroupIdx !== -1) {
        const persistedGroupNodeId = pWin0.groups[targetGroupIdx]!.nodeId;
        const origGroup = real.windows[0]!.groups.find((g) => g.nodeId === persistedGroupNodeId);
        if (!origGroup) return;
        targetGroupId = win0GroupIdMap.get(origGroup.chromeGroupId) ?? -1;
        if (targetGroupId === -1) return;
      }
      if (this.mode === 'dup-equal') {
        const persistedClone = structuredClone(persisted);
        const dupPersistedTab = {
          nodeId: 'dup-persisted-copy',
          kind: 'tab' as const,
          normalizedUrl: baseTab.normalizedUrl,
          rawUrl: baseTab.rawUrl,
          title: 'Dup Copy',
          collapsed: false,
          children: [],
        };
        if (targetGroupIdx === -1) {
          persistedClone.windows[0]!.ungrouped.push(dupPersistedTab);
        } else {
          persistedClone.windows[0]!.groups[targetGroupIdx]!.children.push(dupPersistedTab);
        }
        win1.tabs.push({
          id: 99_998,
          windowId: win1.windowId,
          index: win1.tabs.length,
          title: 'Dup Copy',
          url: dupUrl,
          pinned: false,
          active: false,
          groupId: targetGroupId,
          audible: false,
          muted: false,
          discarded: false,
        });
        const dupRes = recoverWorkspaceAfterRestart({
          persisted: persistedClone,
          liveWindows: dupLive,
        });
        for (const win of dupRes.windows) assertValidWindowTree(win);
        expect(dupRes.ambiguous).toBe(false);
        expect(dupRes.unmatchedCount).toBe(0);
      } else {
        win1.tabs.push({
          id: 99_999,
          windowId: win1.windowId,
          index: win1.tabs.length,
          title: 'Dup Extra',
          url: dupUrl,
          pinned: false,
          active: false,
          groupId: targetGroupId,
          audible: false,
          muted: false,
          discarded: false,
        });
        const dupRes = recoverWorkspaceAfterRestart({ persisted, liveWindows: dupLive });
        for (const win of dupRes.windows) assertValidWindowTree(win);
        expect(dupRes.ambiguous).toBe(true);
        expect(dupRes.unmatchedCount).toBeGreaterThanOrEqual(2);
      }
    }
  }
  toString = () => `SerializeAndRestart(${this.mode})`;
}

class RejectedMutationCmd implements fc.Command<ModelState, RealState> {
  constructor(private readonly kind: 'shared' | 'split' | 'cycle' | 'missing') {}
  check = () => true;
  run(model: ModelState, real: RealState): void {
    const win1 = real.windows[0]!;
    const beforeWindows = structuredClone(real.windows);
    const beforeJournal = structuredClone(real.journal);

    if (this.kind === 'shared') {
      const sharedGrp = win1.groups.find((g) => g.shared)!;
      const res = createFolderInWindow(win1, { parentId: sharedGrp.nodeId, title: 'Nope' });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe('SHARED_GROUP');
    } else if (this.kind === 'split') {
      const splitNode = collectWindowNodes(win1).find(
        (x) => x.node.kind === 'tab' && x.node.splitViewId !== undefined,
      )?.node;
      if (splitNode) {
        const res = moveNodeInWindow(win1, { nodeId: splitNode.nodeId, targetParentId: null });
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.error.code).toBe('SPLIT_VIEW_PROTECTED');
      }
    } else if (this.kind === 'cycle') {
      const allMutable = collectWindowNodes(win1)
        .filter((x) => !x.inShared && !nodeSubtreeContainsSplitView(x.node))
        .map((x) => x.node);
      const containerWithChild = allMutable.find((n) => n.children.length > 0);
      const targetNode = containerWithChild ?? collectMutableFolders(win1)[0];
      if (targetNode) {
        const targetParentId = containerWithChild
          ? containerWithChild.children[0]!.nodeId
          : targetNode.nodeId;
        const res = moveNodeInWindow(win1, {
          nodeId: targetNode.nodeId,
          targetParentId,
        });
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.error.code).toBe('CYCLE_DETECTED');
      }
    } else {
      const res = renameFolderInWindow(win1, 'no-such-node', 'Bad');
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe('NODE_NOT_FOUND');
    }

    expect(real.windows).toEqual(beforeWindows);
    expect(real.journal).toEqual(beforeJournal);
    assertCoreInvariants(real, model);
  }
  toString = () => `Reject(${this.kind})`;
}

describe('stateful model-based property tests (fc.commands)', () => {
  it('preserves tree, binding, scope-order, undo, recovery, and rejection invariants across 100 core command sequences', () => {
    const commandArbs = [
      fc
        .tuple(fc.integer({ min: 0, max: 1 }), fc.integer({ min: 0, max: 6 }))
        .map(([w, p]) => new CreateFolderCmd(w, p)),
      fc
        .tuple(
          fc.integer({ min: 0, max: 1 }),
          fc.integer({ min: 0, max: 6 }),
          fc.integer({ min: 0, max: 99 }),
        )
        .map(([w, f, s]) => new RenameFolderCmd(w, f, s)),
      fc
        .tuple(fc.integer({ min: 0, max: 1 }), fc.integer({ min: 0, max: 6 }))
        .map(([w, f]) => new DeleteFolderCmd(w, f)),
      fc
        .tuple(
          fc.constantFrom<'indent' | 'outdent'>('indent', 'outdent'),
          fc.integer({ min: 0, max: 1 }),
          fc.integer({ min: 0, max: 8 }),
        )
        .map(([op, w, n]) => new IndentOrOutdentCmd(op, w, n)),
      fc
        .tuple(
          fc.integer({ min: 0, max: 1 }),
          fc.integer({ min: 0, max: 8 }),
          fc.integer({ min: 0, max: 8 }),
          fc.constantFrom<MoveMode>('subtree', 'node-only'),
        )
        .map(([w, s, d, mode]) => new MoveNodeCmd(w, s, d, mode)),
      fc
        .tuple(
          fc.integer({ min: 0, max: 1 }),
          fc.integer({ min: 0, max: 8 }),
          fc.integer({ min: 0, max: 4 }),
          fc.constantFrom<MoveMode>('subtree', 'node-only'),
        )
        .map(([sw, s, d, mode]) => new TransferAcrossWindowsCmd(sw, s, d, mode)),
      fc
        .tuple(fc.integer({ min: 0, max: 1 }), fc.integer({ min: 0, max: 4 }))
        .map(([w, g]) => new OpenChromeTabCmd(w, g)),
      fc.integer({ min: 0, max: 10 }).map((p) => new CloseChromeTabCmd(p)),
      fc.integer({ min: 0, max: 10 }).map((p) => new ReplaceChromeTabCmd(p)),
      fc
        .tuple(fc.integer({ min: 0, max: 1 }), fc.integer({ min: 0, max: 8 }))
        .map(([w, s]) => new ReorderChromeTabsCmd(w, s)),
      fc
        .tuple(
          fc.constantFrom<'regroup' | 'pin'>('regroup', 'pin'),
          fc.integer({ min: 0, max: 8 }),
          fc.integer({ min: 0, max: 4 }),
        )
        .map(([op, p, g]) => new RegroupOrPinChromeTabCmd(op, p, g)),
      fc.constant(new ReconcileUnchangedCmd()),
      fc
        .tuple(
          fc.constantFrom<'popUndo' | 'popRedo' | 'advance'>('popUndo', 'popRedo', 'advance'),
          fc.boolean(),
        )
        .map(([op, pastTtl]) => new UndoHistoryCmd(op, pastTtl)),
      fc
        .constantFrom<'unique' | 'dup-equal' | 'dup-unequal'>('unique', 'dup-equal', 'dup-unequal')
        .map((mode) => new SerializeAndRestartCmd(mode)),
      fc
        .constantFrom<'shared' | 'split' | 'cycle' | 'missing'>(
          'shared',
          'split',
          'cycle',
          'missing',
        )
        .map((kind) => new RejectedMutationCmd(kind)),
    ];

    fc.assert(
      fc.property(fc.commands(commandArbs, { maxCommands: 40 }), (cmds) => {
        const s = () => createInitialCoreFixture();
        fc.modelRun(s, cmds);
      }),
      { numRuns: 100 },
    );
  });

  it('exercises WorkspaceController Undo/Redo restoration cleanly across 30 async command sequences', async () => {
    interface CtrlModel {
      history: Array<{ before: UndoWorkspaceCheckpoint; after: UndoWorkspaceCheckpoint }>;
      redo: Array<{ before: UndoWorkspaceCheckpoint; after: UndoWorkspaceCheckpoint }>;
      seq: number;
    }
    interface CtrlReal {
      controller: ReturnType<typeof createWorkspaceController>;
      tabs: ChromeTabSnapshot[];
      groups: ChromeGroupSnapshot[];
    }

    function createCtrlFixture(): { model: CtrlModel; real: CtrlReal } {
      const local = new Map<string, unknown>();
      const session = new Map<string, unknown>();
      const tabs: ChromeTabSnapshot[] = [
        {
          id: 101,
          windowId: 1,
          index: 0,
          title: 'Mail',
          url: 'https://mail.example.com/101',
          pinned: true,
          active: false,
          groupId: -1,
          audible: false,
          muted: false,
          discarded: false,
        },
        {
          id: 102,
          windowId: 1,
          index: 1,
          title: 'Work A',
          url: 'https://work.example.com/102',
          pinned: false,
          active: true,
          groupId: 10,
          audible: false,
          muted: false,
          discarded: false,
        },
        {
          id: 103,
          windowId: 1,
          index: 2,
          title: 'Work B',
          url: 'https://work.example.com/103',
          pinned: false,
          active: false,
          groupId: 10,
          audible: false,
          muted: false,
          discarded: false,
        },
        {
          id: 104,
          windowId: 1,
          index: 3,
          title: 'Shared A',
          url: 'https://shared.example.com/104',
          pinned: false,
          active: false,
          groupId: 11,
          audible: false,
          muted: false,
          discarded: false,
        },
        {
          id: 105,
          windowId: 1,
          index: 4,
          title: 'Loose A2',
          url: 'https://loose.example.com/105',
          pinned: false,
          active: false,
          groupId: -1,
          audible: false,
          muted: false,
          discarded: false,
        },
        {
          id: 106,
          windowId: 1,
          index: 5,
          title: 'Loose A',
          url: 'https://loose.example.com/106',
          pinned: false,
          active: false,
          groupId: -1,
          audible: false,
          muted: false,
          discarded: false,
        },
        {
          id: 201,
          windowId: 2,
          index: 0,
          title: 'Docs A',
          url: 'https://docs.example.com/201',
          pinned: false,
          active: true,
          groupId: 20,
          audible: false,
          muted: false,
          discarded: false,
        },
        {
          id: 202,
          windowId: 2,
          index: 1,
          title: 'Loose B',
          url: 'https://loose.example.com/202',
          pinned: false,
          active: false,
          groupId: -1,
          audible: false,
          muted: false,
          discarded: false,
        },
        {
          id: 205,
          windowId: 2,
          index: 2,
          title: 'Split A',
          url: 'https://split.example.com/205',
          pinned: false,
          active: false,
          groupId: 21,
          audible: false,
          muted: false,
          discarded: false,
          splitViewId: 77,
        },
      ];
      const groups: ChromeGroupSnapshot[] = [
        { id: 10, windowId: 1, title: 'Work', color: 'blue', collapsed: false, shared: false },
        { id: 11, windowId: 1, title: 'Shared', color: 'purple', collapsed: false, shared: true },
        { id: 20, windowId: 2, title: 'Docs', color: 'green', collapsed: false, shared: false },
        { id: 21, windowId: 2, title: 'Split', color: 'orange', collapsed: false, shared: false },
      ];
      let nextGroupId = 90;
      const pruneEmptyGroups = () => {
        for (let i = groups.length - 1; i >= 0; i--) {
          if (!tabs.some((t) => t.groupId === groups[i]!.id)) {
            groups.splice(i, 1);
          }
        }
      };
      const renumberWindow = (wid: number) => {
        tabs
          .filter((x) => x.windowId === wid)
          .sort((a, b) => a.index - b.index)
          .forEach((tab, idx) => {
            tab.index = idx;
          });
      };
      let nowMs = BASE_NOW;
      const adapter: ChromePlatformAdapter = {
        getWindows: async () => [
          { id: 1, focused: true },
          { id: 2, focused: false },
        ],
        getTabs: async () => tabs.map((t) => ({ ...t })),
        getTabGroups: async () => groups.map((g) => ({ ...g })),
        getLocalStorage: async (k) => local.get(k),
        setLocalStorage: async (k, val) => {
          local.set(k, val);
        },
        getSessionStorage: async (k) => session.get(k),
        setSessionStorage: async (k, val) => {
          session.set(k, val);
        },
        activateTab: async () => {},
        toggleMuteTab: async () => {},
        closeTab: async () => {},
        moveTab: async (tabId, index) => {
          const moved = tabs.find((x) => x.id === tabId);
          if (!moved) return;
          const winTabs = tabs
            .filter((x) => x.windowId === moved.windowId && x.id !== tabId)
            .sort((a, b) => a.index - b.index);
          const clamped = Math.max(0, Math.min(index, winTabs.length));
          winTabs.splice(clamped, 0, moved);
          winTabs.forEach((tab, idx) => {
            tab.index = idx;
          });
        },
        moveTabsToWindow: async (tabIds, windowId, index) => {
          const idSet = new Set(tabIds);
          const movedTabs = tabIds
            .map((id) => tabs.find((x) => x.id === id))
            .filter((t): t is ChromeTabSnapshot => t !== undefined);
          if (movedTabs.length === 0) return;
          const affectedWindows = new Set<number>([windowId, ...movedTabs.map((t) => t.windowId)]);
          for (const t of movedTabs) {
            t.windowId = windowId;
            t.groupId = -1;
          }
          const destTabs = tabs
            .filter((x) => x.windowId === windowId && !idSet.has(x.id))
            .sort((a, b) => a.index - b.index);
          const clamped =
            index === undefined ? destTabs.length : Math.max(0, Math.min(index, destTabs.length));
          destTabs.splice(clamped, 0, ...movedTabs);
          destTabs.forEach((tab, idx) => {
            tab.index = idx;
          });
          for (const wid of affectedWindows) {
            if (wid === windowId) continue;
            renumberWindow(wid);
          }
          pruneEmptyGroups();
        },
        groupTabs: async (tabIds, groupId) => {
          const moving = tabIds
            .map((id) => tabs.find((x) => x.id === id))
            .filter((t): t is ChromeTabSnapshot => t !== undefined);
          if (moving.length === 0) return -1;
          const movingSet = new Set(moving.map((t) => t.id));
          const prevWindows = new Set(moving.map((t) => t.windowId));
          let gid = groupId;
          let targetWindowId: number;
          if (gid === undefined) {
            gid = nextGroupId++;
            targetWindowId = moving[0]!.windowId;
            groups.push({
              id: gid,
              windowId: targetWindowId,
              title: '',
              color: 'grey',
              collapsed: false,
              shared: false,
            });
          } else {
            const existing = groups.find((g) => g.id === gid);
            targetWindowId = existing?.windowId ?? moving[0]!.windowId;
          }
          const winTabs = tabs
            .filter((x) => x.windowId === targetWindowId)
            .sort((a, b) => a.index - b.index);
          const firstMovingIdx = winTabs.findIndex((t) => movingSet.has(t.id));
          const remaining = winTabs.filter((t) => !movingSet.has(t.id));
          const existingGroupIndices = remaining
            .map((t, i) => (t.groupId === gid ? i : -1))
            .filter((i) => i !== -1);
          const insertIdx =
            existingGroupIndices.length > 0
              ? existingGroupIndices[existingGroupIndices.length - 1]! + 1
              : firstMovingIdx === -1
                ? remaining.length
                : Math.min(firstMovingIdx, remaining.length);
          for (const t of moving) {
            t.windowId = targetWindowId;
            t.groupId = gid;
          }
          remaining.splice(insertIdx, 0, ...moving);
          remaining.forEach((tab, idx) => {
            tab.index = idx;
          });
          for (const wid of prevWindows) {
            if (wid !== targetWindowId) renumberWindow(wid);
          }
          pruneEmptyGroups();
          return gid;
        },
        ungroupTabs: async (tabIds) => {
          for (const tid of tabIds) {
            const t = tabs.find((x) => x.id === tid);
            if (t) t.groupId = -1;
          }
          pruneEmptyGroups();
        },
        updateTabGroup: async (groupId, collapsed) => {
          const g = groups.find((x) => x.id === groupId);
          if (g) g.collapsed = collapsed.collapsed;
        },
        updateTabGroupMeta: async (groupId, props) => {
          const g = groups.find((x) => x.id === groupId);
          if (!g) return;
          if (props.title !== undefined) g.title = props.title;
          if (props.color !== undefined) g.color = props.color;
          if (props.collapsed !== undefined) g.collapsed = props.collapsed;
        },
        now: () => (nowMs += 10),
      };
      return {
        model: { history: [], redo: [], seq: 0 },
        real: { controller: createWorkspaceController(adapter), tabs, groups },
      };
    }

    const snap = (r: CtrlReal) => captureUndoCheckpoint(r.controller.getState().windows, new Set());
    const normalizeUndoNodes = (nodes: UndoTreeNodeRecord[]): unknown[] =>
      nodes.map((n) => [n.nodeId, n.kind, n.title, normalizeUndoNodes(n.children)]);
    const assertCheckpointRestoredDurably = (
      actual: UndoWorkspaceCheckpoint,
      expected: UndoWorkspaceCheckpoint,
      liveGroups: ChromeGroupSnapshot[],
    ) => {
      expect(actual.windows.map((w) => w.windowId)).toEqual(
        expected.windows.map((w) => w.windowId),
      );
      for (let i = 0; i < expected.windows.length; i++) {
        const aw = actual.windows[i]!;
        const ew = expected.windows[i]!;
        expect(normalizeUndoNodes(aw.ungrouped)).toEqual(normalizeUndoNodes(ew.ungrouped));
        const sortByNodeId = <T extends { nodeId: string }>(arr: T[]) =>
          [...arr].sort((a, b) => a.nodeId.localeCompare(b.nodeId));
        const actualGroups = sortByNodeId(aw.groups);
        const expectedGroups = sortByNodeId(ew.groups);
        expect(
          actualGroups.map((g) => [g.nodeId, g.title, g.color, normalizeUndoNodes(g.children)]),
        ).toEqual(
          expectedGroups.map((g) => [g.nodeId, g.title, g.color, normalizeUndoNodes(g.children)]),
        );
        const actualByNodeId = new Map(actualGroups.map((g) => [g.nodeId, g]));
        let allRetainedChromeGroupId = true;
        for (const eg of expectedGroups) {
          const ag = actualByNodeId.get(eg.nodeId)!;
          if (liveGroups.some((lg) => lg.id === eg.chromeGroupId && lg.windowId === ew.windowId)) {
            expect(ag.chromeGroupId).toBe(eg.chromeGroupId);
          } else {
            allRetainedChromeGroupId = false;
          }
          if (ag.chromeGroupId !== eg.chromeGroupId) {
            allRetainedChromeGroupId = false;
          }
        }
        if (allRetainedChromeGroupId) {
          expect(aw.groups.map((g) => g.nodeId)).toEqual(ew.groups.map((g) => g.nodeId));
        }
      }
    };
    const assertLiveScopeOrder = (r: CtrlReal) => {
      const collectTabIds = (nodes: TreeNode[]): number[] => {
        const out: number[] = [];
        for (const n of nodes) {
          if (n.kind === 'tab') out.push(n.tabId);
          out.push(...collectTabIds(n.children));
        }
        return out;
      };
      for (const win of r.controller.getState().windows) {
        const nonPinned = r.tabs
          .filter((t) => t.windowId === win.windowId && !t.pinned)
          .sort((a, b) => a.index - b.index);
        for (const g of win.groups) {
          const liveIds = nonPinned.filter((t) => t.groupId === g.chromeGroupId).map((t) => t.id);
          expect(liveIds).toEqual(collectTabIds(g.children));
        }
        const liveUngroupedIds = nonPinned.filter((t) => t.groupId === -1).map((t) => t.id);
        expect(liveUngroupedIds).toEqual(collectTabIds(win.ungrouped));
      }
    };
    const assertProtected = (r: CtrlReal) => {
      const pinned = r.tabs.find((t) => t.id === 101);
      expect(pinned?.pinned).toBe(true);
      expect(pinned?.windowId).toBe(1);
      const shared = r.tabs.find((t) => t.id === 104);
      expect(shared?.groupId).toBe(11);
      expect(shared?.windowId).toBe(1);
      const split = r.tabs.find((t) => t.id === 205);
      expect(split?.splitViewId).toBe(77);
      expect(split?.groupId).toBe(21);
      expect(split?.windowId).toBe(2);
    };

    class CtrlCreateFolderCmd implements fc.AsyncCommand<CtrlModel, CtrlReal> {
      constructor(
        private readonly winIdx: number,
        private readonly parentPick: number,
      ) {}
      check = () => true;
      async run(m: CtrlModel, r: CtrlReal): Promise<void> {
        const win = r.controller.getState().windows[this.winIdx % 2]!;
        const parents: Array<string | null> = [
          null,
          ...win.groups.filter((g) => !g.shared).map((g) => g.nodeId),
        ];
        const before = snap(r);
        const res = await r.controller.executeCommand({
          type: 'createFolder',
          windowId: win.windowId,
          parentId: parents[this.parentPick % parents.length] ?? null,
          title: `CF ${++m.seq}`,
        });
        expect(res.ok).toBe(true);
        m.history.push({ before, after: snap(r) });
        m.redo = [];
        assertProtected(r);
      }
      toString = () => `CtrlCreateFolder(${this.winIdx},${this.parentPick})`;
    }

    class CtrlRenameOrDeleteFolderCmd implements fc.AsyncCommand<CtrlModel, CtrlReal> {
      constructor(
        private readonly op: 'rename' | 'delete',
        private readonly pick: number,
      ) {}
      check = () => true;
      async run(m: CtrlModel, r: CtrlReal): Promise<void> {
        const folders = r.controller.getState().windows.flatMap(collectMutableFolders);
        if (folders.length === 0) return;
        const target = folders[this.pick % folders.length]!;
        const before = snap(r);
        const res = await r.controller.executeCommand(
          this.op === 'rename'
            ? { type: 'renameFolder', nodeId: target.nodeId, title: `CR ${++m.seq}` }
            : { type: 'deleteFolder', nodeId: target.nodeId },
        );
        expect(res.ok).toBe(true);
        const after = snap(r);
        if (!undoCheckpointsStructurallyEqual(before, after)) {
          m.history.push({ before, after });
          m.redo = [];
        }
        assertProtected(r);
      }
      toString = () => `Ctrl${this.op}(${this.pick})`;
    }

    class CtrlMoveCmd implements fc.AsyncCommand<CtrlModel, CtrlReal> {
      constructor(
        private readonly srcWinIdx: number,
        private readonly crossWindow: boolean,
        private readonly srcPick: number,
        private readonly dstPick: number,
      ) {}
      check = () => true;
      async run(m: CtrlModel, r: CtrlReal): Promise<void> {
        const ws = r.controller.getState().windows;
        const srcWin = ws[this.srcWinIdx % 2]!;
        const dstWin = this.crossWindow ? ws[(this.srcWinIdx + 1) % 2]! : srcWin;
        const sources = collectWindowNodes(srcWin).filter(
          (x) => !x.inShared && !nodeSubtreeContainsSplitView(x.node),
        );
        if (sources.length === 0) return;
        const src = sources[this.srcPick % sources.length]!.node;
        const targets: Array<string | null> = [
          null,
          ...dstWin.groups
            .filter((g) => !g.shared && !g.children.some((n) => nodeSubtreeContainsSplitView(n)))
            .map((g) => g.nodeId),
        ];
        const targetParentId = targets[this.dstPick % targets.length] ?? null;
        const before = snap(r);
        const res = await r.controller.executeCommand(
          this.crossWindow
            ? {
                type: 'moveNodeAcrossWindows',
                nodeId: src.nodeId,
                targetWindowId: dstWin.windowId,
                targetParentId,
                moveMode: 'subtree',
              }
            : {
                type: 'moveNodeToParent',
                nodeId: src.nodeId,
                targetParentId,
                moveMode: 'subtree',
              },
        );
        if (res.ok) {
          const after = snap(r);
          if (!undoCheckpointsStructurallyEqual(before, after)) {
            m.history.push({ before, after });
            m.redo = [];
          }
        }
        assertProtected(r);
      }
      toString = () => `CtrlMove(src=${this.srcWinIdx},xw=${this.crossWindow})`;
    }

    class CtrlUndoRedoCmd implements fc.AsyncCommand<CtrlModel, CtrlReal> {
      constructor(private readonly op: 'undo' | 'redo') {}
      check = () => true;
      async run(m: CtrlModel, r: CtrlReal): Promise<void> {
        if (this.op === 'undo') {
          if (m.history.length === 0) return;
          const res = await r.controller.executeCommand({ type: 'undo' });
          expect(res.ok).toBe(true);
          const entry = m.history.pop()!;
          m.redo.push(entry);
          const actual = snap(r);
          assertCheckpointRestoredDurably(actual, entry.before, r.groups);
          assertLiveScopeOrder(r);
          expect(r.controller.getState().undoSummary?.canUndo).toBe(m.history.length > 0);
          expect(r.controller.getState().undoSummary?.canRedo).toBe(m.redo.length > 0);
        } else {
          if (m.redo.length === 0) return;
          const res = await r.controller.executeCommand({ type: 'redo' });
          expect(res.ok).toBe(true);
          const entry = m.redo.pop()!;
          m.history.push(entry);
          assertCheckpointRestoredDurably(snap(r), entry.after, r.groups);
          assertLiveScopeOrder(r);
          expect(r.controller.getState().undoSummary?.canUndo).toBe(m.history.length > 0);
          expect(r.controller.getState().undoSummary?.canRedo).toBe(m.redo.length > 0);
        }
        assertProtected(r);
      }
      toString = () => `Ctrl${this.op}`;
    }

    const asyncCmdArbs = [
      fc
        .tuple(fc.integer({ min: 0, max: 1 }), fc.integer({ min: 0, max: 3 }))
        .map(([w, p]) => new CtrlCreateFolderCmd(w, p)),
      fc
        .tuple(
          fc.constantFrom<'rename' | 'delete'>('rename', 'delete'),
          fc.integer({ min: 0, max: 4 }),
        )
        .map(([op, p]) => new CtrlRenameOrDeleteFolderCmd(op, p)),
      fc
        .tuple(
          fc.integer({ min: 0, max: 1 }),
          fc.boolean(),
          fc.integer({ min: 0, max: 5 }),
          fc.integer({ min: 0, max: 3 }),
        )
        .map(([sw, xw, s, d]) => new CtrlMoveCmd(sw, xw, s, d)),
      fc.constantFrom<'undo' | 'redo'>('undo', 'redo').map((op) => new CtrlUndoRedoCmd(op)),
    ];

    await fc.assert(
      fc.asyncProperty(fc.commands(asyncCmdArbs, { maxCommands: 15 }), async (cmds) => {
        const fx = createCtrlFixture();
        await fx.real.controller.hydrate();
        await fc.asyncModelRun(() => fx, cmds);
      }),
      { numRuns: 30 },
    );
  });

  it('caps the undo journal at MAX_UNDO_ENTRIES (100) while retaining the newest entries', () => {
    const fx = createInitialCoreFixture();
    const cp = captureUndoCheckpoint(fx.real.windows, fx.model.collapsedIds);
    let journal = emptyUndoJournal();
    for (let i = 1; i <= MAX_UNDO_ENTRIES + 15; i++) {
      journal = pushUndoEntry(
        journal,
        { id: `cap-${i}`, label: `Entry ${i}`, createdAt: BASE_NOW + i, before: cp, after: cp },
        BASE_NOW + i,
      );
    }
    expect(journal.undoStack).toHaveLength(MAX_UNDO_ENTRIES);
    expect(journal.undoStack[0]?.id).toBe('cap-16');
    expect(journal.undoStack.at(-1)?.id).toBe(`cap-${MAX_UNDO_ENTRIES + 15}`);
  });
});
