import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  closeSubtreeInWindow,
  computeDesiredWindowTabOrder,
  countTabsInWindow,
  createFolderInWindow,
  deleteFolderInWindow,
  flattenVisibleTree,
  indentNodeInWindow,
  moveNodeInWindow,
  nestNewTabUnderOpener,
  outdentNodeInWindow,
  rebindReplacedTab,
  reconcileWindowFromChrome,
  renameFolderInWindow,
  transferNodeAcrossWindows,
} from '../../src/core/tree';
import type {
  ChromeGroupSnapshot,
  ChromeTabSnapshot,
  LiveBindingMap,
  WindowTreeSnapshot,
} from '../../src/core/types';

function makeIdGenerator() {
  let seq = 0;
  return () => `id-${++seq}`;
}

function emptyBindings(): LiveBindingMap {
  return { tabToNodeId: {}, groupToNodeId: {} };
}

describe('reconcileWindowFromChrome', () => {
  it('separates pinned tabs, grouped tabs in physical order, and ungrouped tabs', () => {
    const groups: ChromeGroupSnapshot[] = [
      { id: 10, windowId: 1, title: 'Research', color: 'cyan', collapsed: false, shared: false },
      { id: 20, windowId: 1, title: 'Team Sprint', color: 'purple', collapsed: true, shared: true },
    ];
    const tabs: ChromeTabSnapshot[] = [
      { id: 1, windowId: 1, index: 0, title: 'Mail', url: 'https://mail.example', pinned: true, active: false, groupId: -1, audible: false, muted: false, discarded: false },
      { id: 2, windowId: 1, index: 1, title: 'Paper A', url: 'https://arxiv.org/a', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false, splitViewId: 5 },
      { id: 3, windowId: 1, index: 2, title: 'Roadmap', url: 'https://docs.example/rm', pinned: false, active: false, groupId: 20, audible: false, muted: false, discarded: false },
      { id: 4, windowId: 1, index: 3, title: 'Scratch', url: 'https://example.com', pinned: false, active: false, groupId: -1, audible: true, muted: false, discarded: false },
    ];

    const { snapshot, bindings } = reconcileWindowFromChrome({
      windowId: 1,
      focused: true,
      tabs,
      groups,
      bindings: emptyBindings(),
      collapsedNodeIds: new Set(),
      createId: makeIdGenerator(),
    });

    expect(snapshot.pinnedTabs.map((p) => p.tabId)).toEqual([1]);
    expect(snapshot.groups.map((g) => g.chromeGroupId)).toEqual([10, 20]);
    expect(snapshot.groups[0]?.title).toBe('Research');
    expect(snapshot.groups[0]?.shared).toBe(false);
    expect(snapshot.groups[1]?.shared).toBe(true);
    expect(snapshot.groups[1]?.collapsed).toBe(true);
    expect(snapshot.groups[0]?.children[0]?.kind).toBe('tab');
    if (snapshot.groups[0]?.children[0]?.kind === 'tab') {
      expect(snapshot.groups[0].children[0].splitViewId).toBe(5);
    }
    expect(snapshot.ungrouped.map((t) => (t.kind === 'tab' ? t.tabId : -1))).toEqual([4]);
    expect(bindings.tabToNodeId['2']).toBeDefined();
    expect(bindings.groupToNodeId['10']).toBeDefined();
  });

  it('preserves durable nodeIds across updates and rebinds tabs.onReplaced', () => {
    const groups: ChromeGroupSnapshot[] = [
      { id: 10, windowId: 1, title: 'Research', color: 'cyan', collapsed: false },
    ];
    const tabs: ChromeTabSnapshot[] = [
      { id: 2, windowId: 1, index: 0, title: 'Paper A', url: 'https://arxiv.org/a', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
    ];

    const first = reconcileWindowFromChrome({
      windowId: 1,
      focused: true,
      tabs,
      groups,
      bindings: emptyBindings(),
      collapsedNodeIds: new Set(),
      createId: makeIdGenerator(),
    });

    const originalNodeId = first.bindings.tabToNodeId['2'];
    const rebound = rebindReplacedTab(first.bindings, 99, 2);
    expect(rebound.tabToNodeId['99']).toBe(originalNodeId);
    expect(rebound.tabToNodeId['2']).toBeUndefined();

    const second = reconcileWindowFromChrome({
      windowId: 1,
      focused: true,
      tabs: [{ ...tabs[0]!, id: 99, title: 'Paper A (Updated)' }],
      groups,
      previousSnapshot: first.snapshot,
      bindings: rebound,
      collapsedNodeIds: new Set(),
      createId: makeIdGenerator(),
    });

    expect(second.snapshot.groups[0]?.children[0]?.nodeId).toBe(originalNodeId);
    expect(second.snapshot.groups[0]?.children[0]?.title).toBe('Paper A (Updated)');
  });

  it('preserves nested folder/tab hierarchy and promotes orphaned children when parent disappears', () => {
    const groups: ChromeGroupSnapshot[] = [
      { id: 10, windowId: 1, title: 'Research', color: 'cyan', collapsed: false },
    ];
    const previousSnapshot: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        {
          nodeId: 'g-res',
          kind: 'group',
          chromeGroupId: 10,
          title: 'Research',
          color: 'cyan',
          collapsed: false,
          shared: false,
          children: [
            {
              nodeId: 'f-lit',
              kind: 'folder',
              title: 'Lit Review',
              collapsed: false,
              children: [
                {
                  nodeId: 't-parent',
                  kind: 'tab',
                  tabId: 100,
                  title: 'Parent',
                  url: 'https://parent.example',
                  active: false,
                  audible: false,
                  muted: false,
                  discarded: false,
                  collapsed: false,
                  children: [
                    {
                      nodeId: 't-child',
                      kind: 'tab',
                      tabId: 101,
                      title: 'Child',
                      url: 'https://child.example',
                      active: true,
                      audible: false,
                      muted: false,
                      discarded: false,
                      collapsed: false,
                      children: [],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
      ungrouped: [],
    };
    const bindings: LiveBindingMap = {
      groupToNodeId: { '10': 'g-res' },
      tabToNodeId: { '100': 't-parent', '101': 't-child' },
    };

    // Parent tab 100 closed, child tab 101 remains in group 10
    const next = reconcileWindowFromChrome({
      windowId: 1,
      focused: true,
      tabs: [
        { id: 101, windowId: 1, index: 0, title: 'Child', url: 'https://child.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
      ],
      groups,
      previousSnapshot,
      bindings,
      collapsedNodeIds: new Set(['f-lit']),
      createId: makeIdGenerator(),
    });

    const folder = next.snapshot.groups[0]?.children[0];
    expect(folder?.kind).toBe('folder');
    if (folder?.kind === 'folder') {
      expect(folder.nodeId).toBe('f-lit');
      expect(folder.collapsed).toBe(true);
      expect(folder.children.map((c) => c.nodeId)).toEqual(['t-child']);
    }
  });

  it('retains bindings when pruneStaleBindings is false (cross-window reconciliation)', () => {
    const bindings: LiveBindingMap = {
      groupToNodeId: { '10': 'g-res' },
      tabToNodeId: { '100': 't-moved' },
    };

    const win1 = reconcileWindowFromChrome({
      windowId: 1,
      focused: true,
      tabs: [],
      groups: [],
      previousSnapshot: {
        windowId: 1,
        focused: true,
        pinnedTabs: [],
        groups: [
          {
            nodeId: 'g-res',
            kind: 'group',
            chromeGroupId: 10,
            title: 'Research',
            color: 'cyan',
            collapsed: false,
            shared: false,
            children: [
              {
                nodeId: 't-moved',
                kind: 'tab',
                tabId: 100,
                title: 'Moved Tab',
                url: 'https://moved.example',
                active: false,
                audible: false,
                muted: false,
                discarded: false,
                collapsed: false,
                children: [],
              },
            ],
          },
        ],
        ungrouped: [],
      },
      bindings,
      collapsedNodeIds: new Set(),
      pruneStaleBindings: false,
      createId: makeIdGenerator(),
    });

    expect(win1.bindings.tabToNodeId['100']).toBe('t-moved');
    expect(win1.bindings.groupToNodeId['10']).toBe('g-res');
  });

  it('preserves empty group position relative to previousSnapshot.groups', () => {
    const prev: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        { nodeId: 'g-1', kind: 'group', chromeGroupId: 1, title: 'First', color: 'cyan', collapsed: false, shared: false, children: [] },
        { nodeId: 'g-2', kind: 'group', chromeGroupId: 2, title: 'Second', color: 'blue', collapsed: false, shared: false, children: [] },
      ],
      ungrouped: [],
    };
    const next = reconcileWindowFromChrome({
      windowId: 1,
      focused: true,
      tabs: [
        { id: 2, windowId: 1, index: 0, title: 'B', url: 'https://b.example', pinned: false, active: true, groupId: 2, audible: false, muted: false, discarded: false },
      ],
      groups: [
        { id: 1, windowId: 1, title: 'First', color: 'cyan', collapsed: false },
        { id: 2, windowId: 1, title: 'Second', color: 'blue', collapsed: false },
      ],
      previousSnapshot: prev,
      bindings: { groupToNodeId: { '1': 'g-1', '2': 'g-2' }, tabToNodeId: {} },
      collapsedNodeIds: new Set(['sec-ungrouped-1']),
      createId: makeIdGenerator(),
    });

    expect(next.snapshot.groups.map((g) => g.chromeGroupId)).toEqual([1, 2]);
    expect(next.snapshot.ungroupedCollapsed).toBe(true);
  });
});

describe('flattenVisibleTree', () => {
  const nestedWindow: WindowTreeSnapshot = {
    windowId: 1,
    focused: true,
    pinnedTabs: [],
    groups: [
      {
        nodeId: 'g-res',
        kind: 'group',
        chromeGroupId: 10,
        title: 'Research',
        color: 'cyan',
        collapsed: false,
        shared: false,
        children: [
          {
            nodeId: 'f-lit',
            kind: 'folder',
            title: 'Lit Review',
            collapsed: false,
            children: [
              {
                nodeId: 't-1',
                kind: 'tab',
                tabId: 1,
                title: 'PubMed Ergonomics',
                url: 'https://pubmed.example/1',
                active: false,
                audible: false,
                muted: false,
                discarded: false,
                collapsed: false,
                children: [
                  {
                    nodeId: 't-2',
                    kind: 'tab',
                    tabId: 2,
                    title: 'PDF Notes',
                    url: 'https://acm.example/pdf',
                    active: true,
                    audible: false,
                    muted: false,
                    discarded: false,
                    collapsed: false,
                    children: [],
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        nodeId: 'g-dev',
        kind: 'group',
        chromeGroupId: 20,
        title: 'Development',
        color: 'blue',
        collapsed: true,
        shared: false,
        children: [
          {
            nodeId: 't-3',
            kind: 'tab',
            tabId: 3,
            title: 'Vitest Docs',
            url: 'https://vitest.dev',
            active: false,
            audible: false,
            muted: false,
            discarded: false,
            collapsed: false,
            children: [],
          },
        ],
      },
    ],
    ungrouped: [
      {
        nodeId: 't-4',
        kind: 'tab',
        tabId: 4,
        title: 'Valibot',
        url: 'https://valibot.dev',
        active: false,
        audible: false,
        muted: false,
        discarded: false,
        collapsed: false,
        children: [],
      },
    ],
  };

  it('computes depth, ancestorIsLast without dangling connectors, and ARIA attributes', () => {
    const rows = flattenVisibleTree(nestedWindow);
    expect(rows.map((r) => r.nodeId)).toEqual(['g-res', 'f-lit', 't-1', 't-2', 'g-dev', 'sec-ungrouped-1', 't-4']);

    const t2 = rows.find((r) => r.nodeId === 't-2')!;
    expect(t2.depth).toBe(3);
    expect(t2.ariaLevel).toBe(4);
    expect(t2.ancestorIsLast).toEqual([true, true]);
    expect(t2.parentId).toBe('t-1');
    expect(t2.ariaPosInSet).toBe(1);
    expect(t2.ariaSetSize).toBe(1);

    const gRes = rows.find((r) => r.nodeId === 'g-res')!;
    expect(gRes.tabCount).toBe(2);
    expect(gRes.isExpanded).toBe(true);
    expect(gRes.firstChildId).toBe('f-lit');
  });

  it('auto-expands matching branches and preserves ancestor groups during search', () => {
    const rows = flattenVisibleTree(nestedWindow, { searchQuery: 'vitest' });
    expect(rows.map((r) => r.nodeId)).toEqual(['g-dev', 't-3']);
    expect(rows[0]?.isExpanded).toBe(true);
    expect(rows[1]?.isMatchedBySearch).toBe(true);
    expect(rows[0]?.tabCount).toBe(1);
  });

  it('shows descendants when searching directly matches a container title and respects ungroupedCollapsed', () => {
    const matchedGroup = flattenVisibleTree(nestedWindow, { searchQuery: 'research' });
    expect(matchedGroup.map((r) => r.nodeId)).toEqual(['g-res', 'f-lit', 't-1', 't-2']);
    expect(matchedGroup[0]?.isExpanded).toBe(true);
    expect(matchedGroup[0]?.tabCount).toBe(2);
    expect(matchedGroup[0]?.matchSource).toBe('title');
    expect(matchedGroup[1]?.matchSource).toBe('descendant');
    expect(matchedGroup[2]?.matchSource).toBe('descendant');
    expect(matchedGroup[3]?.matchSource).toBe('descendant');

    const matchedLeaf = flattenVisibleTree(nestedWindow, { searchQuery: 'vitest' });
    expect(matchedLeaf[0]?.matchSource).toBe('ancestor');
    expect(matchedLeaf[1]?.matchSource).toBe('title');

    const collapsedUngrouped = flattenVisibleTree({ ...nestedWindow, ungroupedCollapsed: true });
    expect(collapsedUngrouped.some((r) => r.nodeId === 'sec-ungrouped-1')).toBe(true);
    expect(collapsedUngrouped.some((r) => r.nodeId === 't-4')).toBe(false);
    expect(collapsedUngrouped.find((r) => r.nodeId === 'sec-ungrouped-1')?.isExpanded).toBe(false);
  });

  it('counts pinned, grouped, nested, and ungrouped tabs iteratively with countTabsInWindow', () => {
    expect(
      countTabsInWindow({
        ...nestedWindow,
        pinnedTabs: [
          { nodeId: 'p-1', tabId: 99, title: 'Mail', url: 'https://mail.example', active: false, audible: false, muted: false, discarded: false },
        ],
      }),
    ).toBe(5);
  });

  it('satisfies structural invariants under fast-check fuzzing', () => {
    const arbGroup = fc.record({
      id: fc.integer({ min: 1, max: 5 }),
      windowId: fc.constant(1),
      title: fc.string({ maxLength: 16 }),
      color: fc.constantFrom('grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange') as fc.Arbitrary<ChromeGroupSnapshot['color']>,
      collapsed: fc.boolean(),
      shared: fc.boolean(),
    });

    const arbTabs = fc.array(
      fc.record({
        id: fc.integer({ min: 1, max: 5000 }),
        windowId: fc.constant(1),
        index: fc.integer({ min: 0, max: 500 }),
        title: fc.string({ maxLength: 24 }),
        url: fc.constantFrom('https://example.com', 'https://github.com/a/b', 'chrome://newtab'),
        pinned: fc.boolean(),
        active: fc.boolean(),
        groupId: fc.constantFrom(-1, 1, 2, 3, 4, 5),
        audible: fc.boolean(),
        muted: fc.boolean(),
        discarded: fc.boolean(),
      }),
      { maxLength: 40 },
    );

    fc.assert(
      fc.property(fc.uniqueArray(arbGroup, { selector: (g) => g.id, maxLength: 5 }), arbTabs, (groups, rawTabs) => {
        const seen = new Set<number>();
        const tabs = rawTabs
          .filter((t) => {
            if (seen.has(t.id)) return false;
            seen.add(t.id);
            return true;
          })
          .map((t, idx) => ({ ...t, index: idx }));

        const first = reconcileWindowFromChrome({
          windowId: 1,
          focused: true,
          tabs,
          groups,
          bindings: emptyBindings(),
          collapsedNodeIds: new Set(),
          createId: makeIdGenerator(),
        });

        const second = reconcileWindowFromChrome({
          windowId: 1,
          focused: true,
          tabs,
          groups,
          previousSnapshot: first.snapshot,
          bindings: first.bindings,
          collapsedNodeIds: new Set(),
          createId: makeIdGenerator(),
        });

        expect(second.snapshot).toEqual(first.snapshot);

        const rows = flattenVisibleTree(first.snapshot);
        const ids = new Set(rows.map((r) => r.nodeId));
        expect(ids.size).toBe(rows.length);

        for (const row of rows) {
          expect(row.ariaPosInSet).toBeGreaterThanOrEqual(1);
          expect(row.ariaPosInSet).toBeLessThanOrEqual(row.ariaSetSize);
          expect(row.ancestorIsLast.length).toBe(Math.max(0, row.depth - 1));
          expect(row.ariaLevel).toBe(row.depth + 1);
        }
      }),
      { numRuns: 100 },
    );
  });
});

describe('v0.2 virtual folders, tree mutations, opener nesting, and omni-search context', () => {
  function baseWin(): WindowTreeSnapshot {
    return {
      windowId: 1,
      focused: true,
      pinnedTabs: [
        { nodeId: 'p-1', tabId: 1, title: 'Mail', url: 'https://mail.example', active: false, audible: false, muted: false, discarded: false },
      ],
      groups: [
        {
          nodeId: 'g-res',
          kind: 'group',
          chromeGroupId: 10,
          title: 'Research',
          color: 'cyan',
          collapsed: false,
          shared: false,
          children: [
            { nodeId: 't-10', kind: 'tab', tabId: 10, title: 'Parent Tab', url: 'https://res.example/p', active: true, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
            { nodeId: 't-11', kind: 'tab', tabId: 11, title: 'Sibling Tab', url: 'https://res.example/s', active: false, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
          ],
        },
        {
          nodeId: 'g-sh',
          kind: 'group',
          chromeGroupId: 20,
          title: 'Shared Team',
          color: 'purple',
          collapsed: false,
          shared: true,
          children: [
            { nodeId: 't-20', kind: 'tab', tabId: 20, title: 'Shared Doc', url: 'https://docs.example/s', active: false, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
          ],
        },
      ],
      ungrouped: [
        { nodeId: 't-30', kind: 'tab', tabId: 30, title: 'New Child', url: 'https://child.example/x', active: false, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
      ],
    };
  }

  it('creates, renames, and dissolves folders while protecting shared groups', () => {
    const win = baseWin();
    const createRes = createFolderInWindow(win, {
      parentId: 'g-res',
      title: '  Lit Review  ',
      createId: () => 'f-lit',
    });
    expect(createRes.ok).toBe(true);
    if (!createRes.ok) return;
    expect(createRes.createdNodeId).toBe('f-lit');
    expect(createRes.window.groups[0]?.children.map((c) => c.nodeId)).toEqual(['t-10', 't-11', 'f-lit']);

    const defaultTitleRes = createFolderInWindow(createRes.window, {
      parentId: null,
      title: '   ',
      createId: () => 'f-blank',
    });
    expect(defaultTitleRes.ok).toBe(true);
    if (!defaultTitleRes.ok) return;
    expect(defaultTitleRes.window.ungrouped.at(-1)?.title).toBe('New folder');

    const sharedBlock = createFolderInWindow(win, { parentId: 'g-sh', title: 'Nope' });
    expect(sharedBlock).toMatchObject({ ok: false, error: { code: 'SHARED_GROUP' } });

    const badRename = renameFolderInWindow(createRes.window, 'f-lit', '   ');
    expect(badRename).toMatchObject({ ok: false, error: { code: 'INVALID_TITLE' } });

    const renameRes = renameFolderInWindow(createRes.window, 'f-lit', '  Papers  ');
    expect(renameRes.ok).toBe(true);
    if (!renameRes.ok) return;
    expect(renameRes.window.groups[0]?.children[2]?.title).toBe('Papers');

    const moveIntoFolder = moveNodeInWindow(renameRes.window, {
      nodeId: 't-11',
      targetParentId: 'f-lit',
      targetIndex: 0,
    });
    expect(moveIntoFolder.ok).toBe(true);
    if (!moveIntoFolder.ok) return;
    expect(moveIntoFolder.movedTabIds).toEqual([11]);
    expect(moveIntoFolder.targetChromeGroupId).toBe(10);

    const dissolved = deleteFolderInWindow(moveIntoFolder.window, 'f-lit');
    expect(dissolved.ok).toBe(true);
    if (!dissolved.ok) return;
    expect(dissolved.window.groups[0]?.children.map((c) => c.nodeId)).toEqual(['t-10', 't-11']);
  });

  it('indents, outdents, blocks cycles, and computes closeSubtree and DFS order', () => {
    const win = baseWin();
    const firstCannotIndent = indentNodeInWindow(win, 't-10');
    expect(firstCannotIndent).toMatchObject({ ok: false, error: { code: 'CANNOT_INDENT' } });

    const indented = indentNodeInWindow(win, 't-11');
    expect(indented.ok).toBe(true);
    if (!indented.ok) return;
    expect(indented.window.groups[0]?.children[0]?.children.map((c) => c.nodeId)).toEqual(['t-11']);

    const cycle = moveNodeInWindow(indented.window, { nodeId: 't-10', targetParentId: 't-11' });
    expect(cycle).toMatchObject({ ok: false, error: { code: 'CYCLE_DETECTED' } });

    const subtreeClose = closeSubtreeInWindow(indented.window, 't-10');
    expect(subtreeClose.ok).toBe(true);
    if (!subtreeClose.ok) return;
    expect(subtreeClose.closedTabIds).toEqual([10, 11]);

    const sharedIndent = outdentNodeInWindow(win, 't-20');
    expect(sharedIndent).toMatchObject({ ok: false, error: { code: 'SHARED_GROUP' } });

    const topOutdent = outdentNodeInWindow(win, 't-10');
    expect(topOutdent).toMatchObject({ ok: false, error: { code: 'CANNOT_OUTDENT' } });

    const outdented = outdentNodeInWindow(indented.window, 't-11');
    expect(outdented.ok).toBe(true);
    if (!outdented.ok) return;
    expect(outdented.window.groups[0]?.children.map((c) => c.nodeId)).toEqual(['t-10', 't-11']);

    expect(computeDesiredWindowTabOrder(indented.window)).toEqual([1, 10, 11, 20, 30]);
  });

  it('nests a new tab under its opener and populates omni-search ancestorPath and matchSource', () => {
    const win = baseWin();
    const res = nestNewTabUnderOpener(win, 30, 10);
    expect(res.nested).toBe(true);
    expect(res.targetChromeGroupId).toBe(10);
    expect(res.window.groups[0]?.children[0]?.children.map((c) => c.nodeId)).toEqual(['t-30']);
    expect(res.window.ungrouped).toEqual([]);

    const sharedOpener = nestNewTabUnderOpener(win, 30, 20);
    expect(sharedOpener.nested).toBe(false);

    const urlRows = flattenVisibleTree(res.window, { searchQuery: 'child.example' });
    const matchedChild = urlRows.find((r) => r.nodeId === 't-30');
    expect(matchedChild?.ancestorPath).toEqual(['Research', 'Parent Tab']);
    expect(matchedChild?.matchSource).toBe('url');

    const titleRows = flattenVisibleTree(res.window, { searchQuery: 'new child' });
    expect(titleRows.find((r) => r.nodeId === 't-30')?.matchSource).toBe('title');
  });

  it('maintains tree invariants under random fast-check sequences of v0.2 mutations', () => {
    const arbOps = fc.array(
      fc.record({
        op: fc.constantFrom('createFolder', 'indent', 'outdent', 'deleteFolder'),
        pick: fc.integer({ min: 0, max: 20 }),
      }),
      { maxLength: 20 },
    );

    fc.assert(
      fc.property(arbOps, (ops) => {
        let win = baseWin();
        const initialTabIds = new Set(computeDesiredWindowTabOrder(win));
        let seq = 0;

        for (const step of ops) {
          const rows = flattenVisibleTree(win);
          const candidate = rows[step.pick % rows.length]!;
          if (step.op === 'createFolder') {
            const res = createFolderInWindow(win, {
              parentId: candidate.kind === 'section' ? null : candidate.nodeId,
              title: `F${++seq}`,
              createId: () => `f-${seq}`,
            });
            if (res.ok) win = res.window;
          } else if (step.op === 'indent') {
            const res = indentNodeInWindow(win, candidate.nodeId);
            if (res.ok) win = res.window;
          } else if (step.op === 'outdent') {
            const res = outdentNodeInWindow(win, candidate.nodeId);
            if (res.ok) win = res.window;
          } else if (step.op === 'deleteFolder') {
            const res = deleteFolderInWindow(win, candidate.nodeId);
            if (res.ok) win = res.window;
          }
        }

        const afterTabIds = computeDesiredWindowTabOrder(win);
        expect(afterTabIds.length).toBe(initialTabIds.size);
        expect(new Set(afterTabIds)).toEqual(initialTabIds);

        const rows = flattenVisibleTree(win);
        expect(new Set(rows.map((r) => r.nodeId)).size).toBe(rows.length);
      }),
      { numRuns: 100 },
    );
  });
});

describe('v0.3 non-fighting native drag reconcile, node-only moves, split-view guards, and cross-window transfers', () => {
  it('promotes children and adopts native Chrome reorder without snapping Parent back', () => {
    const prev: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        {
          nodeId: 'g-1',
          kind: 'group',
          chromeGroupId: 10,
          title: 'Work',
          color: 'blue',
          collapsed: false,
          shared: false,
          children: [
            {
              nodeId: 'n-parent',
              kind: 'tab',
              tabId: 1,
              title: 'Parent',
              url: 'https://p.example',
              active: true,
              audible: false,
              muted: false,
              discarded: false,
              collapsed: false,
              children: [
                { nodeId: 'n-child', kind: 'tab', tabId: 2, title: 'Child', url: 'https://c.example', active: false, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
              ],
            },
            { nodeId: 'n-sib', kind: 'tab', tabId: 3, title: 'Sibling', url: 'https://s.example', active: false, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
          ],
        },
      ],
      ungrouped: [],
    };
    const bindings: LiveBindingMap = {
      groupToNodeId: { '10': 'g-1' },
      tabToNodeId: { '1': 'n-parent', '2': 'n-child', '3': 'n-sib' },
    };
    const res = reconcileWindowFromChrome({
      windowId: 1,
      focused: true,
      groups: [{ id: 10, windowId: 1, title: 'Work', color: 'blue', collapsed: false }],
      tabs: [
        { id: 2, windowId: 1, index: 0, title: 'Child', url: 'https://c.example', pinned: false, active: false, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 3, windowId: 1, index: 1, title: 'Sibling', url: 'https://s.example', pinned: false, active: false, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 1, windowId: 1, index: 2, title: 'Parent', url: 'https://p.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
      ],
      previousSnapshot: prev,
      bindings,
      collapsedNodeIds: new Set(),
      createId: makeIdGenerator(),
    });
    expect(computeDesiredWindowTabOrder(res.snapshot)).toEqual([2, 3, 1]);
    expect(res.snapshot.groups[0]!.children.map((n) => n.nodeId)).toEqual(['n-child', 'n-sib', 'n-parent']);
  });

  it('lifts displaced descendant cleanly when native drag splits a nested subtree', () => {
    const prev: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        {
          nodeId: 'g-1',
          kind: 'group',
          chromeGroupId: 10,
          title: 'Work',
          color: 'blue',
          collapsed: false,
          shared: false,
          children: [
            {
              nodeId: 'n-a',
              kind: 'tab',
              tabId: 1,
              title: 'A',
              url: 'https://a.example',
              active: true,
              audible: false,
              muted: false,
              discarded: false,
              collapsed: false,
              children: [
                { nodeId: 'n-a1', kind: 'tab', tabId: 2, title: 'A1', url: 'https://a1.example', active: false, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
              ],
            },
            { nodeId: 'n-b', kind: 'tab', tabId: 3, title: 'B', url: 'https://b.example', active: false, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
          ],
        },
      ],
      ungrouped: [],
    };
    const res = reconcileWindowFromChrome({
      windowId: 1,
      focused: true,
      groups: [{ id: 10, windowId: 1, title: 'Work', color: 'blue', collapsed: false }],
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'A', url: 'https://a.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 3, windowId: 1, index: 1, title: 'B', url: 'https://b.example', pinned: false, active: false, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 2, title: 'A1', url: 'https://a1.example', pinned: false, active: false, groupId: 10, audible: false, muted: false, discarded: false },
      ],
      previousSnapshot: prev,
      bindings: { groupToNodeId: { '10': 'g-1' }, tabToNodeId: { '1': 'n-a', '2': 'n-a1', '3': 'n-b' } },
      collapsedNodeIds: new Set(),
      createId: makeIdGenerator(),
    });
    expect(computeDesiredWindowTabOrder(res.snapshot)).toEqual([1, 3, 2]);
  });

  it('keeps Folder(T1, T2) intact when an external tab TX arrives between T2 and T3', () => {
    const prev: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        {
          nodeId: 'g-1',
          kind: 'group',
          chromeGroupId: 10,
          title: 'Work',
          color: 'blue',
          collapsed: false,
          shared: false,
          children: [
            {
              nodeId: 'f-1',
              kind: 'folder',
              title: 'Specs',
              collapsed: false,
              children: [
                { nodeId: 'n-t1', kind: 'tab', tabId: 1, title: 'T1', url: 'https://t1.example', active: true, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
                { nodeId: 'n-t2', kind: 'tab', tabId: 2, title: 'T2', url: 'https://t2.example', active: false, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
              ],
            },
            { nodeId: 'n-t3', kind: 'tab', tabId: 3, title: 'T3', url: 'https://t3.example', active: false, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
          ],
        },
      ],
      ungrouped: [],
    };
    const res = reconcileWindowFromChrome({
      windowId: 1,
      focused: true,
      groups: [{ id: 10, windowId: 1, title: 'Work', color: 'blue', collapsed: false }],
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'T1', url: 'https://t1.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 1, title: 'T2', url: 'https://t2.example', pinned: false, active: false, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 9, windowId: 1, index: 2, title: 'TX', url: 'https://tx.example', pinned: false, active: false, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 3, windowId: 1, index: 3, title: 'T3', url: 'https://t3.example', pinned: false, active: false, groupId: 10, audible: false, muted: false, discarded: false },
      ],
      previousSnapshot: prev,
      bindings: { groupToNodeId: { '10': 'g-1' }, tabToNodeId: { '1': 'n-t1', '2': 'n-t2', '3': 'n-t3' } },
      collapsedNodeIds: new Set(),
      createId: makeIdGenerator(),
    });
    const topIds = res.snapshot.groups[0]!.children.map((n) => (n.kind === 'folder' ? n.nodeId : `tab:${n.tabId}`));
    expect(topIds).toEqual(['f-1', 'tab:9', 'tab:3']);
    expect(res.snapshot.groups[0]!.children[0]!.children.map((c) => c.nodeId)).toEqual(['n-t1', 'n-t2']);
    expect(computeDesiredWindowTabOrder(res.snapshot)).toEqual([1, 2, 9, 3]);
  });

  it('supports moveMode=node-only, blocks split-view moves, and transfers nodes across windows', () => {
    const win1: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        {
          nodeId: 'g-1',
          kind: 'group',
          chromeGroupId: 10,
          title: 'Src',
          color: 'cyan',
          collapsed: false,
          shared: false,
          children: [
            {
              nodeId: 'f-1',
              kind: 'folder',
              title: 'Reading',
              collapsed: false,
              children: [
                { nodeId: 't-1', kind: 'tab', tabId: 1, title: 'One', url: 'https://1.example', active: true, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
                { nodeId: 't-2', kind: 'tab', tabId: 2, title: 'Two', url: 'https://2.example', active: false, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
              ],
            },
            { nodeId: 't-split', kind: 'tab', tabId: 9, title: 'Split', url: 'https://sp.example', active: false, audible: false, muted: false, discarded: false, collapsed: false, splitViewId: 5, children: [] },
          ],
        },
      ],
      ungrouped: [],
    };
    const win2: WindowTreeSnapshot = {
      windowId: 2,
      focused: false,
      pinnedTabs: [],
      groups: [
        { nodeId: 'g-2', kind: 'group', chromeGroupId: 20, title: 'Dst', color: 'blue', collapsed: false, shared: false, children: [] },
      ],
      ungrouped: [],
    };

    const nodeOnly = moveNodeInWindow(win1, {
      nodeId: 'f-1',
      targetParentId: null,
      moveMode: 'node-only',
    });
    expect(nodeOnly.ok).toBe(true);
    if (!nodeOnly.ok) return;
    expect(nodeOnly.movedTabIds).toEqual([]);
    expect(nodeOnly.window.groups[0]!.children.map((c) => c.nodeId)).toEqual(['t-1', 't-2', 't-split']);
    expect(nodeOnly.window.ungrouped[0]?.nodeId).toBe('f-1');
    expect(nodeOnly.window.ungrouped[0]?.children).toEqual([]);

    expect(indentNodeInWindow(win1, 't-split')).toMatchObject({ ok: false, error: { code: 'SPLIT_VIEW_PROTECTED' } });
    expect(outdentNodeInWindow(win1, 't-split')).toMatchObject({ ok: false, error: { code: 'SPLIT_VIEW_PROTECTED' } });
    expect(moveNodeInWindow(win1, { nodeId: 't-split', targetParentId: null })).toMatchObject({
      ok: false,
      error: { code: 'SPLIT_VIEW_PROTECTED' },
    });

    const transferred = transferNodeAcrossWindows(win1, win2, {
      nodeId: 'f-1',
      targetParentId: 'g-2',
      moveMode: 'subtree',
    });
    expect(transferred.ok).toBe(true);
    if (!transferred.ok) return;
    expect(transferred.movedTabIds).toEqual([1, 2]);
    expect(transferred.targetChromeGroupId).toBe(20);
    expect(transferred.sourceWindow.groups[0]!.children.map((c) => c.nodeId)).toEqual(['t-split']);
    expect(transferred.targetWindow.groups[0]!.children[0]?.nodeId).toBe('f-1');
    expect(transferred.targetWindow.groups[0]!.children[0]?.children.map((c) => c.nodeId)).toEqual(['t-1', 't-2']);

    const transferredNodeOnly = transferNodeAcrossWindows(win1, win2, {
      nodeId: 'f-1',
      targetParentId: 'g-2',
      moveMode: 'node-only',
    });
    expect(transferredNodeOnly.ok).toBe(true);
    if (!transferredNodeOnly.ok) return;
    expect(transferredNodeOnly.movedTabIds).toEqual([]);
    expect(transferredNodeOnly.sourceWindow.groups[0]!.children.map((c) => c.nodeId)).toEqual(['t-1', 't-2', 't-split']);

    const splitTransfer = transferNodeAcrossWindows(win1, win2, {
      nodeId: 't-split',
      targetParentId: null,
    });
    expect(splitTransfer).toMatchObject({ ok: false, error: { code: 'SPLIT_VIEW_PROTECTED' } });
  });

  it('adjusts insertIdx accurately for downward same-list node-only moves (leaf and multi-child parent)', () => {
    const leafWin: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        {
          nodeId: 'g-1',
          kind: 'group',
          chromeGroupId: 10,
          title: 'Work',
          color: 'blue',
          collapsed: false,
          shared: false,
          children: [
            { nodeId: 'a', kind: 'tab', tabId: 1, title: 'A', url: 'https://a.example', active: true, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
            { nodeId: 'b', kind: 'tab', tabId: 2, title: 'B', url: 'https://b.example', active: false, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
            { nodeId: 'c', kind: 'tab', tabId: 3, title: 'C', url: 'https://c.example', active: false, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
          ],
        },
      ],
      ungrouped: [],
    };
    const leafMoved = moveNodeInWindow(leafWin, {
      nodeId: 'a',
      targetParentId: 'g-1',
      targetIndex: 2,
      moveMode: 'node-only',
    });
    expect(leafMoved.ok).toBe(true);
    if (leafMoved.ok) {
      expect(leafMoved.window.groups[0]!.children.map((n) => n.nodeId)).toEqual(['b', 'a', 'c']);
    }

    const parentWin: WindowTreeSnapshot = {
      ...leafWin,
      groups: [
        {
          ...leafWin.groups[0]!,
          children: [
            {
              nodeId: 'p',
              kind: 'folder',
              title: 'P',
              collapsed: false,
              children: [
                { nodeId: 'c1', kind: 'tab', tabId: 10, title: 'C1', url: 'https://c1.example', active: true, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
                { nodeId: 'c2', kind: 'tab', tabId: 11, title: 'C2', url: 'https://c2.example', active: false, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
              ],
            },
            { nodeId: 'b', kind: 'tab', tabId: 2, title: 'B', url: 'https://b.example', active: false, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
            { nodeId: 'c', kind: 'tab', tabId: 3, title: 'C', url: 'https://c.example', active: false, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
          ],
        },
      ],
    };
    const parentMoved = moveNodeInWindow(parentWin, {
      nodeId: 'p',
      targetParentId: 'g-1',
      targetIndex: 2,
      moveMode: 'node-only',
    });
    expect(parentMoved.ok).toBe(true);
    if (parentMoved.ok) {
      expect(parentMoved.window.groups[0]!.children.map((n) => n.nodeId)).toEqual([
        'c1',
        'c2',
        'b',
        'p',
        'c',
      ]);
    }
  });

  it('keeps an arriving mid-folder tab inside the enclosing folder without ejecting trailing siblings', () => {
    const prev: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        {
          nodeId: 'g-1',
          kind: 'group',
          chromeGroupId: 10,
          title: 'Work',
          color: 'blue',
          collapsed: false,
          shared: false,
          children: [
            {
              nodeId: 'f-1',
              kind: 'folder',
              title: 'Specs',
              collapsed: false,
              children: [
                { nodeId: 'n-t1', kind: 'tab', tabId: 1, title: 'T1', url: 'https://t1.example', active: true, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
                { nodeId: 'n-t2', kind: 'tab', tabId: 2, title: 'T2', url: 'https://t2.example', active: false, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
              ],
            },
          ],
        },
      ],
      ungrouped: [],
    };
    const res = reconcileWindowFromChrome({
      windowId: 1,
      focused: true,
      groups: [{ id: 10, windowId: 1, title: 'Work', color: 'blue', collapsed: false }],
      tabs: [
        { id: 1, windowId: 1, index: 0, title: 'T1', url: 'https://t1.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 9, windowId: 1, index: 1, title: 'TX', url: 'https://tx.example', pinned: false, active: false, groupId: 10, audible: false, muted: false, discarded: false },
        { id: 2, windowId: 1, index: 2, title: 'T2', url: 'https://t2.example', pinned: false, active: false, groupId: 10, audible: false, muted: false, discarded: false },
      ],
      previousSnapshot: prev,
      bindings: { groupToNodeId: { '10': 'g-1' }, tabToNodeId: { '1': 'n-t1', '2': 'n-t2' } },
      collapsedNodeIds: new Set(),
      createId: makeIdGenerator(),
    });
    expect(res.snapshot.groups[0]!.children).toHaveLength(1);
    const folder = res.snapshot.groups[0]!.children[0]!;
    expect(folder.nodeId).toBe('f-1');
    expect(folder.children.map((c) => (c.kind === 'tab' ? c.tabId : -1))).toEqual([1, 9, 2]);
  });

  it('guards same-window direct calls to transferNodeAcrossWindows without duplicating nodes', () => {
    const win1: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        {
          nodeId: 'g-1',
          kind: 'group',
          chromeGroupId: 10,
          title: 'Work',
          color: 'blue',
          collapsed: false,
          shared: false,
          children: [
            { nodeId: 't-1', kind: 'tab', tabId: 1, title: 'One', url: 'https://1.example', active: true, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
          ],
        },
      ],
      ungrouped: [],
    };
    const res = transferNodeAcrossWindows(win1, win1, { nodeId: 't-1', targetParentId: null });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.sourceWindow.groups[0]!.children).toHaveLength(0);
    expect(res.targetWindow.ungrouped.map((n) => n.nodeId)).toEqual(['t-1']);
    expect(res.sourceWindow).toEqual(res.targetWindow);
  });

  it('populates rootGroupNodeId for groups and nested descendants, undefined for ungrouped', () => {
    const win: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        {
          nodeId: 'g-res',
          kind: 'group',
          chromeGroupId: 10,
          title: 'Research',
          color: 'cyan',
          collapsed: false,
          shared: false,
          children: [
            {
              nodeId: 'f-1',
              kind: 'folder',
              title: 'Papers',
              collapsed: false,
              children: [
                { nodeId: 't-1', kind: 'tab', tabId: 1, title: 'One', url: 'https://1.example', active: true, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
              ],
            },
          ],
        },
      ],
      ungrouped: [
        { nodeId: 't-u', kind: 'tab', tabId: 2, title: 'Loose', url: 'https://2.example', active: false, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
      ],
    };
    const rows = flattenVisibleTree(win);
    const gRes = rows.find((r) => r.nodeId === 'g-res');
    const f1 = rows.find((r) => r.nodeId === 'f-1');
    const t1 = rows.find((r) => r.nodeId === 't-1');
    const sec = rows.find((r) => r.nodeId === 'sec-ungrouped-1');
    const tu = rows.find((r) => r.nodeId === 't-u');
    expect(gRes?.kind === 'group' ? gRes.rootGroupNodeId : undefined).toBe('g-res');
    expect(f1?.kind === 'folder' ? f1.rootGroupNodeId : undefined).toBe('g-res');
    expect(t1?.kind === 'tab' ? t1.rootGroupNodeId : undefined).toBe('g-res');
    expect(sec?.kind).toBe('section');
    expect(tu?.kind === 'tab' ? tu.rootGroupNodeId : undefined).toBeUndefined();
  });

  it('annotates duplicateCount and manuallyLocked only when enabled via options', () => {
    const win: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [],
      ungrouped: [
        { nodeId: 't-1', kind: 'tab', tabId: 1, title: 'Guide', url: 'https://example.com/guide?utm_source=a', active: true, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
        { nodeId: 't-2', kind: 'tab', tabId: 2, title: 'Guide', url: 'https://example.com/guide?utm_medium=b', active: false, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
      ],
    };
    const plain = flattenVisibleTree(win);
    const p1 = plain.find((r) => r.nodeId === 't-1');
    const p2 = plain.find((r) => r.nodeId === 't-2');
    expect(p1?.kind === 'tab' ? p1.duplicateCount : undefined).toBeUndefined();
    expect(p2?.kind === 'tab' ? p2.manuallyLocked : undefined).toBeUndefined();

    const decorated = flattenVisibleTree(win, {
      showDuplicateBadges: true,
      lockedTabNodeIds: new Set(['t-2']),
    });
    const d1 = decorated.find((r) => r.nodeId === 't-1');
    const d2 = decorated.find((r) => r.nodeId === 't-2');
    expect(d1?.kind === 'tab' ? d1.duplicateCount : undefined).toBe(2);
    expect(d2?.kind === 'tab' ? d2.duplicateCount : undefined).toBe(2);
    expect(d2?.kind === 'tab' ? d2.manuallyLocked : undefined).toBe(true);
  });
});
