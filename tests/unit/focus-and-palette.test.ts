import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  buildPaletteCommands,
  filterPaletteCommands,
  parseNewGroupCommandTitle,
  parseSnapshotCommandLabel,
} from '../../src/core/command-palette';
import {
  findFocusedRootContainer,
  groupHasSplitViewTab,
  isRowDimmedByFocus,
  planFocusModeGroupUpdates,
} from '../../src/core/focus';
import { flattenVisibleTree } from '../../src/core/tree';
import type {
  FocusSettings,
  GroupNode,
  TabNode,
  TreeNode,
  WindowTreeSnapshot,
} from '../../src/core/types';

function makeTab(
  nodeId: string,
  tabId: number,
  opts: { active?: boolean; splitViewId?: number; children?: TreeNode[]; title?: string } = {},
): TabNode {
  return {
    nodeId,
    kind: 'tab',
    tabId,
    title: opts.title ?? `Tab ${tabId}`,
    url: `https://example.com/${tabId}`,
    active: Boolean(opts.active),
    audible: false,
    muted: false,
    discarded: false,
    collapsed: false,
    ...(opts.splitViewId !== undefined ? { splitViewId: opts.splitViewId } : {}),
    children: opts.children ?? [],
  };
}

function makeGroup(
  nodeId: string,
  chromeGroupId: number,
  title: string,
  children: TreeNode[],
  opts: { collapsed?: boolean; shared?: boolean; color?: GroupNode['color'] } = {},
): GroupNode {
  return {
    nodeId,
    kind: 'group',
    chromeGroupId,
    title,
    color: opts.color ?? 'cyan',
    collapsed: Boolean(opts.collapsed),
    shared: Boolean(opts.shared),
    children,
  };
}

describe('Focus Mode pure planning', () => {
  it('finds focused root container across deep groups, ungrouped, pinned, and none', () => {
    const deepActive = makeTab('t-deep', 4, { active: true });
    const g1 = makeGroup('g-res', 10, 'Research', [
      {
        nodeId: 'f-1',
        kind: 'folder',
        title: 'Papers',
        collapsed: false,
        children: [
          makeTab('t-p', 2, { children: [makeTab('t-c', 3, { children: [deepActive] })] }),
        ],
      },
    ]);
    const winGroup: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [g1],
      ungrouped: [],
    };
    expect(findFocusedRootContainer(winGroup)).toEqual({
      kind: 'group',
      groupNodeId: 'g-res',
      chromeGroupId: 10,
      title: 'Research',
    });

    const winUngrouped: WindowTreeSnapshot = {
      ...winGroup,
      groups: [makeGroup('g-res', 10, 'Research', [makeTab('t-1', 1)])],
      ungrouped: [makeTab('t-u', 9, { active: true })],
    };
    expect(findFocusedRootContainer(winUngrouped)).toEqual({ kind: 'ungrouped' });

    const winPinned: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [
        {
          nodeId: 'p-1',
          tabId: 100,
          title: 'Mail',
          url: 'https://mail.example',
          active: true,
          audible: false,
          muted: false,
          discarded: false,
        },
      ],
      groups: [makeGroup('g-res', 10, 'Research', [makeTab('t-1', 1)])],
      ungrouped: [],
    };
    expect(findFocusedRootContainer(winPinned)).toEqual({ kind: 'pinned' });

    const winNone: WindowTreeSnapshot = {
      windowId: 1,
      focused: false,
      pinnedTabs: [],
      groups: [makeGroup('g-res', 10, 'Research', [makeTab('t-1', 1)])],
      ungrouped: [],
    };
    expect(findFocusedRootContainer(winNone)).toEqual({ kind: 'none' });
  });

  it('detects splitViewId tabs recursively at any depth and ignores -1', () => {
    const clean = makeGroup('g-clean', 1, 'Clean', [makeTab('t-1', 1, { splitViewId: -1 })]);
    expect(groupHasSplitViewTab(clean)).toBe(false);

    const nestedSplit = makeGroup('g-split', 2, 'Split', [
      {
        nodeId: 'f-1',
        kind: 'folder',
        title: 'Nested',
        collapsed: true,
        children: [makeTab('t-2', 2, { splitViewId: 42 })],
      },
    ]);
    expect(groupHasSplitViewTab(nestedSplit)).toBe(true);
  });

  it('plans focus updates without touching Keep Open, shared, split-view, or pinned-active contexts', () => {
    const win: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        makeGroup('g-active', 10, 'Active', [makeTab('t-1', 1, { active: true })], {
          collapsed: true,
        }),
        makeGroup('g-other', 20, 'Other', [makeTab('t-2', 2)], { collapsed: false }),
        makeGroup('g-keep', 30, 'Keep', [makeTab('t-3', 3)], { collapsed: false }),
        makeGroup('g-shared', 40, 'Shared', [makeTab('t-4', 4)], {
          collapsed: false,
          shared: true,
        }),
        makeGroup(
          'g-split',
          50,
          'Split',
          [
            {
              nodeId: 'f-s',
              kind: 'folder',
              title: 'F',
              collapsed: false,
              children: [makeTab('t-5', 5, { splitViewId: 99 })],
            },
          ],
          { collapsed: false },
        ),
      ],
      ungrouped: [],
    };
    const focusOn: FocusSettings = { enabled: true, keepOpenGroupIds: ['g-keep'] };
    expect(planFocusModeGroupUpdates(win, { enabled: false, keepOpenGroupIds: [] })).toEqual([]);
    expect(planFocusModeGroupUpdates(win, focusOn)).toEqual([
      { chromeGroupId: 10, groupNodeId: 'g-active', collapsed: false },
      { chromeGroupId: 20, groupNodeId: 'g-other', collapsed: true },
    ]);

    const pinnedWin: WindowTreeSnapshot = {
      ...win,
      pinnedTabs: [
        {
          nodeId: 'p-1',
          tabId: 77,
          title: 'Cal',
          url: 'https://cal.example',
          active: true,
          audible: false,
          muted: false,
          discarded: false,
        },
      ],
      groups: win.groups.map((g) => ({
        ...g,
        children: g.children.map((c) => (c.kind === 'tab' ? { ...c, active: false } : c)),
      })),
    };
    expect(planFocusModeGroupUpdates(pinnedWin, focusOn)).toEqual([]);

    // No active tab anywhere pauses Focus Mode without collapsing/uncollapsing groups
    const noActiveWin: WindowTreeSnapshot = {
      ...win,
      groups: win.groups.map((g) => ({
        ...g,
        children: g.children.map((c) => (c.kind === 'tab' ? { ...c, active: false } : c)),
      })),
    };
    expect(planFocusModeGroupUpdates(noActiveWin, focusOn)).toEqual([]);

    // Active ungrouped tab collapses open mutable groups without uncollapsing a collapsed one
    const ungroupedActiveWin: WindowTreeSnapshot = {
      ...noActiveWin,
      ungrouped: [makeTab('t-u-act', 99, { active: true })],
    };
    expect(planFocusModeGroupUpdates(ungroupedActiveWin, focusOn)).toEqual([
      { chromeGroupId: 20, groupNodeId: 'g-other', collapsed: true },
    ]);
  });

  it('satisfies Focus Mode safety invariants across random group configurations (150 runs)', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            collapsed: fc.boolean(),
            shared: fc.boolean(),
            hasSplit: fc.boolean(),
            keepOpen: fc.boolean(),
          }),
          { minLength: 1, maxLength: 8 },
        ),
        fc.integer({ min: 0, max: 7 }),
        fc.boolean(),
        (specs, rawActiveIdx, enabled) => {
          const activeIdx = rawActiveIdx % specs.length;
          const keepOpenGroupIds: string[] = [];
          const groups = specs.map((s, idx) => {
            const nodeId = `g-${idx}`;
            if (s.keepOpen) keepOpenGroupIds.push(nodeId);
            return makeGroup(
              nodeId,
              100 + idx,
              `G${idx}`,
              [
                makeTab(`t-${idx}`, idx + 1, {
                  active: idx === activeIdx,
                  ...(s.hasSplit ? { splitViewId: 7 } : {}),
                }),
              ],
              { collapsed: s.collapsed, shared: s.shared },
            );
          });
          const win: WindowTreeSnapshot = {
            windowId: 1,
            focused: true,
            pinnedTabs: [],
            groups,
            ungrouped: [],
          };
          const updates = planFocusModeGroupUpdates(win, { enabled, keepOpenGroupIds });
          if (!enabled) {
            expect(updates).toEqual([]);
            return;
          }
          for (const upd of updates) {
            const g = groups.find((x) => x.chromeGroupId === upd.chromeGroupId)!;
            expect(g.shared).toBe(false);
            expect(groupHasSplitViewTab(g)).toBe(false);
            if (upd.collapsed) {
              expect(keepOpenGroupIds.includes(g.nodeId)).toBe(false);
              expect(g.nodeId).not.toBe(`g-${activeIdx}`);
              expect(g.collapsed).toBe(false);
            } else {
              expect(g.nodeId).toBe(`g-${activeIdx}`);
              expect(g.collapsed).toBe(true);
            }
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  it('dims only unfocused non-Keep-Open rows when Focus Mode is active on a group or ungrouped tab', () => {
    const win: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        makeGroup('g-res', 10, 'Research', [makeTab('t-1', 1, { active: true })]),
        makeGroup('g-dev', 20, 'Dev', [makeTab('t-2', 2)]),
        makeGroup('g-keep', 30, 'Keep', [makeTab('t-3', 3)]),
      ],
      ungrouped: [makeTab('t-u', 9)],
    };
    const rows = flattenVisibleTree(win);
    const focused = findFocusedRootContainer(win);
    const focusOn: FocusSettings = { enabled: true, keepOpenGroupIds: ['g-keep'] };

    expect(
      isRowDimmedByFocus(
        rows.find((r) => r.nodeId === 't-1')!,
        focused,
        focusOn,
      ),
    ).toBe(false);
    expect(
      isRowDimmedByFocus(
        rows.find((r) => r.nodeId === 'g-dev')!,
        focused,
        focusOn,
      ),
    ).toBe(true);
    expect(
      isRowDimmedByFocus(
        rows.find((r) => r.nodeId === 't-2')!,
        focused,
        focusOn,
      ),
    ).toBe(true);
    expect(
      isRowDimmedByFocus(
        rows.find((r) => r.nodeId === 'g-keep')!,
        focused,
        focusOn,
      ),
    ).toBe(false);
    expect(
      isRowDimmedByFocus(
        rows.find((r) => r.nodeId === 't-u')!,
        focused,
        focusOn,
      ),
    ).toBe(true);
    expect(
      isRowDimmedByFocus(
        rows.find((r) => r.nodeId === 'sec-ungrouped-1')!,
        focused,
        focusOn,
      ),
    ).toBe(true);
    // When focused on an ungrouped tab, section and ungrouped rows stay undimmed while groups dim
    expect(
      isRowDimmedByFocus(
        rows.find((r) => r.nodeId === 'sec-ungrouped-1')!,
        { kind: 'ungrouped' },
        focusOn,
      ),
    ).toBe(false);
    expect(
      isRowDimmedByFocus(
        rows.find((r) => r.nodeId === 't-u')!,
        { kind: 'ungrouped' },
        focusOn,
      ),
    ).toBe(false);
    expect(
      isRowDimmedByFocus(
        rows.find((r) => r.nodeId === 'g-dev')!,
        { kind: 'ungrouped' },
        focusOn,
      ),
    ).toBe(true);

    expect(
      isRowDimmedByFocus(
        rows.find((r) => r.nodeId === 't-2')!,
        focused,
        { enabled: false, keepOpenGroupIds: [] },
      ),
    ).toBe(false);
    expect(
      isRowDimmedByFocus(
        rows.find((r) => r.nodeId === 't-2')!,
        { kind: 'pinned' },
        focusOn,
      ),
    ).toBe(false);
    expect(
      isRowDimmedByFocus(
        rows.find((r) => r.nodeId === 't-2')!,
        { kind: 'none' },
        focusOn,
      ),
    ).toBe(false);
  });
});

describe('Command Palette pure helpers', () => {
  const baseWin: WindowTreeSnapshot = {
    windowId: 1,
    focused: true,
    pinnedTabs: [],
    groups: [makeGroup('g-res', 10, 'Research', [makeTab('t-1', 1, { active: true })])],
    ungrouped: [makeTab('t-u', 2)],
  };

  it('parses inline new group titles from palette queries', () => {
    expect(parseNewGroupCommandTitle('')).toBe('New Group');
    expect(parseNewGroupCommandTitle('new')).toBe('New Group');
    expect(parseNewGroupCommandTitle('new group')).toBe('New Group');
    expect(parseNewGroupCommandTitle('new tab in new group')).toBe('New Group');
    expect(parseNewGroupCommandTitle('new group: Sprint 14')).toBe('Sprint 14');
    expect(parseNewGroupCommandTitle('new tab in new group: Research')).toBe('Research');
    expect(parseNewGroupCommandTitle('group: Design')).toBe('Design');
    expect(parseNewGroupCommandTitle('new group:   ')).toBe('New Group');
  });

  it('builds and filters palette commands including dynamic New tab in new group', () => {
    const ctx = {
      activeWindow: baseWin,
      preferences: {
        appearance: {
          density: 'compact' as const,
          showConnectors: true,
          rowActions: 'hover' as const,
          activeRowStyle: 'pill' as const,
          theme: 'auto' as const,
        },
        behavior: { closeParentPolicy: 'promote' as const, nestUnderOpener: true, groupNewTabs: false },
        snapshots: { scheduleEnabled: true, intervalHours: 24 },
        focus: { enabled: false, keepOpenGroupIds: [] },
        grouping: {
          mode: 'assisted' as const,
          autoThreshold: 75,
          minMargin: 20,
          suggestThreshold: 45,
          settleDebounceMs: 750,
          rulePromotionPrompts: true,
        },
        lifecycle: {
          idleDiscardEnabled: false,
          idleDiscardMinutes: 30,
          showDuplicateBadges: true,
        },
      },
      undoSummary: { canUndo: true, canRedo: false, undoLabel: 'Move item' },
      ruleCount: 2,
      duplicateExtraCount: 2,
      topSuggestion: {
        id: 'sug-1',
        windowId: 1,
        tabNodeId: 't-99',
        tabId: 99,
        tabTitle: 'Issue #51',
        tabUrl: 'https://github.com/acme/nested-tabs/issues/51',
        targetGroupNodeId: 'g-res',
        targetGroupTitle: 'Research',
        targetGroupColor: 'cyan' as const,
        score: 86,
        runnerUpScore: 18,
        margin: 68,
        band: 'would-auto' as const,
        reasons: ['Same repo acme/nested-tabs'],
        signals: [{ id: 'workspace' as const, label: 'Structured Workspace', points: 35, max: 35 }],
        dismissKey: 't-99|https://github.com/acme/nested-tabs/issues/51|grp:g-res',
      },
      windowSuggestionCount: 2,
    };

    const all = buildPaletteCommands(ctx, '');
    expect(
      all.some((c) => c.id === 'new-tab-in-new-group' && c.label === 'New tab in new group'),
    ).toBe(true);
    expect(all.some((c) => c.id === 'apply-rules')).toBe(true);
    expect(all.some((c) => c.id === 'toggle-focus')).toBe(true);
    expect(all.some((c) => c.id === 'keep-open-g-res')).toBe(true);
    expect(all.some((c) => c.id === 'undo')).toBe(true);
    expect(all.some((c) => c.id === 'redo')).toBe(false);

    const dynamic = filterPaletteCommands(
      buildPaletteCommands(ctx, 'new group: Sprint 14'),
      'new group: Sprint 14',
    );
    expect(dynamic[0]).toMatchObject({
      id: 'new-tab-in-new-group',
      label: 'New tab in new group "Sprint 14"',
      action: {
        type: 'command',
        command: { type: 'createTabInNewGroup', windowId: 1, title: 'Sprint 14' },
      },
    });

    expect(parseSnapshotCommandLabel('snapshot: Release Prep')).toBe('Release Prep');
    expect(parseSnapshotCommandLabel('save snapshot: Clean')).toBe('Clean');
    expect(parseSnapshotCommandLabel('snapshot:   ')).toBeUndefined();
    expect(all.some((c) => c.id === 'save-workspace-snapshot')).toBe(true);
    const snapCmds = filterPaletteCommands(
      buildPaletteCommands(ctx, 'snapshot: Release Prep'),
      'snapshot: Release Prep',
    );
    expect(snapCmds[0]).toMatchObject({
      id: 'save-workspace-snapshot',
      label: 'Save workspace snapshot "Release Prep"',
      action: {
        type: 'command',
        command: { type: 'createManualSnapshot', label: 'Release Prep' },
      },
    });

    expect(all.some((c) => c.id === 'accept-top-suggestion')).toBe(true);
    expect(all.some((c) => c.id === 'dismiss-window-suggestions')).toBe(true);
    expect(all.some((c) => c.id === 'toggle-assisted-grouping')).toBe(true);
    expect(all.some((c) => c.id === 'set-smart-auto-grouping')).toBe(true);
    expect(all.some((c) => c.id === 'discard-idle-tabs')).toBe(true);
    expect(all.some((c) => c.id === 'close-duplicate-tabs')).toBe(true);

    // When mode is 'auto', toggle-assisted-grouping targets 'manual' and set-smart-auto-grouping targets 'assisted'
    const autoCtx = {
      ...ctx,
      preferences: {
        ...ctx.preferences,
        grouping: { ...ctx.preferences.grouping, mode: 'auto' as const },
      },
    };
    const autoCmds = buildPaletteCommands(autoCtx, '');
    const toggleAssisted = autoCmds.find((c) => c.id === 'toggle-assisted-grouping')!;
    const toggleAuto = autoCmds.find((c) => c.id === 'set-smart-auto-grouping')!;
    expect(toggleAssisted.action).toMatchObject({
      type: 'command',
      command: { type: 'updatePreferences', patch: { grouping: { mode: 'manual' } } },
    });
    expect(toggleAuto.action).toMatchObject({
      type: 'command',
      command: { type: 'updatePreferences', patch: { grouping: { mode: 'assisted' } } },
    });
  });
});
