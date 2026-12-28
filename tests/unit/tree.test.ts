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
