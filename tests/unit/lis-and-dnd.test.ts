import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { canDragNode, canDropOnRow, computeDropZone, resolveTreeDrop } from '../../src/core/dnd';
import { computeLisKeepSet, planMinimalContiguousMoves } from '../../src/core/lis';
import { flattenVisibleTree } from '../../src/core/tree';
import type { WindowTreeSnapshot } from '../../src/core/types';

function applyMoves(
  currentIds: number[],
  moves: Array<{ tabId: number; toOffset: number }>,
): number[] {
  const arr = [...currentIds];
  for (const move of moves) {
    const idx = arr.indexOf(move.tabId);
    expect(idx).toBeGreaterThanOrEqual(0);
    const [removed] = arr.splice(idx, 1);
    arr.splice(move.toOffset, 0, removed!);
  }
  return arr;
}

describe('LIS minimal move planner', () => {
  it('computes a maximum-cardinality strictly increasing keep set with earlier tie-breaking', () => {
    const ordered = [10, 40, 20, 30, 50];
    const desired = [10, 20, 30, 40, 50];
    const keep = computeLisKeepSet(ordered, desired);
    expect(keep.size).toBe(4);
    expect(keep).toEqual(new Set([10, 20, 30, 50]));

    const tie = computeLisKeepSet([2, 1, 3], [1, 2, 3]);
    expect(tie.size).toBe(2);
    expect(tie.has(3)).toBe(true);
    expect(tie.has(1) || tie.has(2)).toBe(true);

    // Strictly increasing check: duplicate ranks must not both be kept
    expect(computeLisKeepSet([1, 1, 2], [1, 2]).size).toBe(2);
    expect(computeLisKeepSet([1, 2, 1], [1, 2])).toEqual(new Set([1, 2]));
    // Unshared IDs in orderedIds are ignored safely
    expect(computeLisKeepSet([99, 10, 20], [10, 20])).toEqual(new Set([10, 20]));
    expect(computeLisKeepSet([99], [10, 20])).toEqual(new Set());
  });

  it('handles empty, single-element, and disjoint inputs cleanly', () => {
    expect(computeLisKeepSet([], [])).toEqual(new Set());
    expect(planMinimalContiguousMoves([], [])).toEqual([]);
    expect(planMinimalContiguousMoves([1], [1])).toEqual([]);
    expect(planMinimalContiguousMoves([1], [2])).toEqual([]);
    expect(planMinimalContiguousMoves([99, 1, 2], [2, 1])).toEqual([{ tabId: 1, toOffset: 1 }]);
    expect(planMinimalContiguousMoves([1, 2], [2, 99, 1])).toEqual([{ tabId: 1, toOffset: 1 }]);
  });

  it('returns no moves when already ordered and 1 move when shifting one tab across 20 siblings', () => {
    const ids = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(planMinimalContiguousMoves(ids, ids)).toEqual([]);

    const shifted = [...ids.slice(0, 19)];
    shifted.unshift(20); // [20, 1, 2, ..., 19]
    const moves = planMinimalContiguousMoves(ids, shifted);
    expect(moves).toHaveLength(1);
    expect(moves[0]).toEqual({ tabId: 20, toOffset: 0 });
    expect(applyMoves(ids, moves)).toEqual(shifted);
  });

  it('produces exact minimal move sequences matching target order under fast-check permutations', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 25 }).chain((n) => {
          const base = Array.from({ length: n }, (_, i) => i + 1);
          return fc.tuple(
            fc.constant(base),
            fc.shuffledSubarray(base, { minLength: n, maxLength: n }),
          );
        }),
        ([current, desired]) => {
          const moves = planMinimalContiguousMoves(current, desired);
          const keep = computeLisKeepSet(current, desired);
          expect(moves.length).toBe(current.length - keep.size);
          for (const move of moves) {
            expect(move.toOffset).toBeGreaterThanOrEqual(0);
            expect(move.toOffset).toBeLessThan(current.length);
          }
          expect(applyMoves(current, moves)).toEqual(desired);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe('Pure DnD drop zone & instruction resolver', () => {
  const sampleWin: WindowTreeSnapshot = {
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
                title: 'Paper A',
                url: 'https://a.example',
                active: true,
                audible: false,
                muted: false,
                discarded: false,
                collapsed: false,
                children: [],
              },
              {
                nodeId: 't-2',
                kind: 'tab',
                tabId: 2,
                title: 'Paper B',
                url: 'https://b.example',
                active: false,
                audible: false,
                muted: false,
                discarded: false,
                collapsed: false,
                children: [],
              },
            ],
          },
          {
            nodeId: 't-3',
            kind: 'tab',
            tabId: 3,
            title: 'Sibling',
            url: 'https://s.example',
            active: false,
            audible: false,
            muted: false,
            discarded: false,
            collapsed: false,
            children: [],
          },
          {
            nodeId: 't-split',
            kind: 'tab',
            tabId: 4,
            title: 'Split Tab',
            url: 'https://sp.example',
            active: false,
            audible: false,
            muted: false,
            discarded: false,
            collapsed: false,
            splitViewId: 77,
            children: [],
          },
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
          {
            nodeId: 't-sh',
            kind: 'tab',
            tabId: 5,
            title: 'Shared Doc',
            url: 'https://sh.example',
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
        nodeId: 't-u',
        kind: 'tab',
        tabId: 6,
        title: 'Ungrouped',
        url: 'https://u.example',
        active: false,
        audible: false,
        muted: false,
        discarded: false,
        collapsed: false,
        children: [],
      },
    ],
  };

  it('computes before/inside/after zones based on pointer position and row kind', () => {
    const rect = { top: 100, height: 40 };
    expect(computeDropZone(104, rect, 'tab')).toBe('before');
    expect(computeDropZone(120, rect, 'tab')).toBe('inside');
    expect(computeDropZone(136, rect, 'tab')).toBe('after');
    // Exact thresholds (0.28 and 0.72) fall in the 'inside' band (use top=0, height=100 for exact IEEE-754 ratios)
    expect(computeDropZone(28, { top: 0, height: 100 }, 'tab')).toBe('inside');
    expect(computeDropZone(72, { top: 0, height: 100 }, 'tab')).toBe('inside');
    // Zero/negative heights safely fall back to 'inside' even away from rect.top
    expect(computeDropZone(100, { top: 100, height: 0 }, 'tab')).toBe('inside');
    expect(computeDropZone(90, { top: 100, height: 0 }, 'tab')).toBe('inside');
    expect(computeDropZone(110, { top: 100, height: 0 }, 'tab')).toBe('inside');
    expect(computeDropZone(100, { top: 100, height: -5 }, 'tab')).toBe('inside');
    expect(computeDropZone(101, rect, 'group')).toBe('inside');
    expect(computeDropZone(139, rect, 'section')).toBe('inside');
  });

  it('rejects self, descendant, shared-group, split-view, and missing-node drops', () => {
    const rows = flattenVisibleTree(sampleWin);
    const byId = (id: string) => rows.find((r) => r.nodeId === id)!;

    expect(resolveTreeDrop(sampleWin, 'f-lit', byId('f-lit'), 'inside')).toBeNull();
    expect(resolveTreeDrop(sampleWin, 'f-lit', byId('t-1'), 'inside')).toBeNull();
    expect(resolveTreeDrop(sampleWin, 't-3', byId('g-sh'), 'inside')).toBeNull();
    expect(resolveTreeDrop(sampleWin, 't-u', byId('t-sh'), 'inside')).toBeNull();
    expect(resolveTreeDrop(sampleWin, 't-sh', byId('g-res'), 'inside')).toBeNull();
    expect(resolveTreeDrop(sampleWin, 't-split', byId('g-res'), 'inside')).toBeNull();
    expect(canDragNode(sampleWin, 'missing-source')).toBe(false);
    expect(resolveTreeDrop(sampleWin, 'missing-source', byId('g-res'), 'inside')).toBeNull();

    const missingGroupRow = { ...byId('g-res'), nodeId: 'missing-group' };
    const missingTabRow = { ...byId('t-1'), nodeId: 'missing-tab' };
    expect(resolveTreeDrop(sampleWin, 't-u', missingGroupRow, 'inside')).toBeNull();
    expect(resolveTreeDrop(sampleWin, 't-u', missingTabRow, 'inside')).toBeNull();
  });

  it('validates direct drop eligibility via canDropOnRow for groups, sections, shared/missing targets, and cycles', () => {
    const rows = flattenVisibleTree(sampleWin);
    const byId = (id: string) => rows.find((r) => r.nodeId === id)!;
    const missingGroupRow = { ...byId('g-res'), nodeId: 'missing-group' };
    const missingTabRow = { ...byId('t-1'), nodeId: 'missing-tab' };

    expect(canDropOnRow(sampleWin, 't-u', byId('sec-ungrouped-1'))).toBe(true);
    expect(canDropOnRow(sampleWin, 't-u', byId('g-res'))).toBe(true);
    expect(canDropOnRow(sampleWin, 't-u', byId('g-sh'))).toBe(false);
    expect(canDropOnRow(sampleWin, 't-u', missingGroupRow)).toBe(false);
    expect(canDropOnRow(sampleWin, 'f-lit', byId('f-lit'))).toBe(false);
    expect(canDropOnRow(sampleWin, 'f-lit', byId('t-1'))).toBe(false);
    expect(canDropOnRow(sampleWin, 't-u', missingTabRow)).toBe(false);
    expect(canDropOnRow(sampleWin, 't-u', byId('t-sh'))).toBe(false);
    expect(canDropOnRow(sampleWin, 't-u', byId('f-lit'))).toBe(true);
    expect(canDropOnRow(sampleWin, 't-3', byId('t-2'))).toBe(true);
    expect(canDropOnRow(sampleWin, 't-sh', byId('g-res'))).toBe(false);
    expect(canDropOnRow(sampleWin, 't-split', byId('g-res'))).toBe(false);
    expect(canDropOnRow(sampleWin, 'missing-source', byId('g-res'))).toBe(false);
  });

  it('resolves inside, before, after, and expanded-container after drops accurately', () => {
    const rows = flattenVisibleTree(sampleWin);
    const byId = (id: string) => rows.find((r) => r.nodeId === id)!;

    expect(resolveTreeDrop(sampleWin, 't-u', byId('sec-ungrouped-1'), 'inside')).toEqual({
      targetParentId: null,
      targetIndex: 1,
    });
    expect(resolveTreeDrop(sampleWin, 't-u', byId('g-res'), 'inside')).toEqual({
      targetParentId: 'g-res',
      targetIndex: 3,
    });
    expect(resolveTreeDrop(sampleWin, 't-u', byId('f-lit'), 'inside')).toEqual({
      targetParentId: 'f-lit',
      targetIndex: 2,
    });
    expect(resolveTreeDrop(sampleWin, 't-3', byId('t-2'), 'before')).toEqual({
      targetParentId: 'f-lit',
      targetIndex: 1,
    });
    expect(resolveTreeDrop(sampleWin, 't-3', byId('t-2'), 'after')).toEqual({
      targetParentId: 'f-lit',
      targetIndex: 2,
    });
    // Dropping 'after' an expanded folder with children inserts at index 0 inside that folder
    expect(resolveTreeDrop(sampleWin, 't-u', byId('f-lit'), 'after')).toEqual({
      targetParentId: 'f-lit',
      targetIndex: 0,
    });
    // Dropping 'before' an expanded folder or 'after' a collapsed/empty folder stays a sibling
    expect(resolveTreeDrop(sampleWin, 't-u', byId('f-lit'), 'before')).toEqual({
      targetParentId: 'g-res',
      targetIndex: 0,
    });
    expect(
      resolveTreeDrop(sampleWin, 't-u', { ...byId('f-lit'), isExpanded: false }, 'after'),
    ).toEqual({
      targetParentId: 'g-res',
      targetIndex: 1,
    });
    expect(
      resolveTreeDrop(sampleWin, 't-u', { ...byId('f-lit'), hasChildren: false }, 'after'),
    ).toEqual({
      targetParentId: 'g-res',
      targetIndex: 1,
    });
  });

  it('rejects dragging folders/containers that enclose split-view tabs via canDragNode', () => {
    const nestedSplitWin: WindowTreeSnapshot = {
      ...sampleWin,
      groups: [
        {
          ...sampleWin.groups[0]!,
          children: [
            {
              nodeId: 'f-with-split',
              kind: 'folder',
              title: 'Contains Split',
              collapsed: false,
              children: [
                {
                  nodeId: 't-sp-in',
                  kind: 'tab',
                  tabId: 88,
                  title: 'Split Inside',
                  url: 'https://s.example',
                  active: false,
                  audible: false,
                  muted: false,
                  discarded: false,
                  collapsed: false,
                  splitViewId: 42,
                  children: [],
                },
              ],
            },
            ...sampleWin.groups[0]!.children,
          ],
        },
        sampleWin.groups[1]!,
      ],
    };
    expect(canDragNode(nestedSplitWin, 'f-with-split')).toBe(false);
    expect(canDragNode(nestedSplitWin, 't-sh')).toBe(false);
    expect(canDragNode(nestedSplitWin, 'f-lit')).toBe(true);
    expect(canDragNode(nestedSplitWin, 't-3')).toBe(true);
  });
});
