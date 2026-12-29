import { describe, expect, it } from 'vitest';
import goldenBundle from '../fixtures/snapshot-v1-bundle.golden.json';
import type { PersistedWorkspaceSnapshot } from '../../src/core/recovery';
import { buildExportWorkspaceBundle, parseImportedWorkspaceBundle } from '../../src/core/snapshots';
import { flattenVisibleTree } from '../../src/core/tree';
import type { FlatTreeRow, GroupingRule, TabNode, WindowTreeSnapshot } from '../../src/core/types';

interface AriaGeometryRow {
  nodeId: string;
  kind: FlatTreeRow['kind'];
  parentId: string | null;
  depth: number;
  ancestorIsLast: boolean[];
  ariaLevel: number;
  ariaSetSize: number;
  ariaPosInSet: number;
  hasChildren: boolean;
  isExpanded: boolean;
  firstChildId: string | null;
  isMatchedBySearch: boolean;
  matchSource?: NonNullable<FlatTreeRow['matchSource']>;
}

function projectAriaGeometry(rows: FlatTreeRow[]): AriaGeometryRow[] {
  return rows.map((row) => ({
    nodeId: row.nodeId,
    kind: row.kind,
    parentId: row.parentId,
    depth: row.depth,
    ancestorIsLast: row.ancestorIsLast,
    ariaLevel: row.ariaLevel,
    ariaSetSize: row.ariaSetSize,
    ariaPosInSet: row.ariaPosInSet,
    hasChildren: row.hasChildren,
    isExpanded: row.isExpanded,
    firstChildId: row.firstChildId,
    isMatchedBySearch: row.isMatchedBySearch,
    ...(row.matchSource !== undefined ? { matchSource: row.matchSource } : {}),
  }));
}

function makeTab(
  nodeId: string,
  tabId: number,
  title: string,
  url: string,
  opts?: {
    collapsed?: boolean;
    children?: TabNode[];
  },
): TabNode {
  return {
    nodeId,
    kind: 'tab',
    tabId,
    title,
    url,
    active: false,
    audible: false,
    muted: false,
    discarded: false,
    collapsed: opts?.collapsed ?? false,
    children: opts?.children ?? [],
  };
}

function createGeometryFixture(overrides?: {
  group1Collapsed?: boolean;
  folderCollapsed?: boolean;
  parentTabCollapsed?: boolean;
  group2Collapsed?: boolean;
  ungroupedCollapsed?: boolean;
}): WindowTreeSnapshot {
  return {
    windowId: 1,
    focused: true,
    pinnedTabs: [],
    groups: [
      {
        nodeId: 'grp-1',
        kind: 'group',
        chromeGroupId: 10,
        title: 'Research',
        color: 'blue',
        collapsed: overrides?.group1Collapsed ?? false,
        shared: false,
        children: [
          {
            nodeId: 'fld-1',
            kind: 'folder',
            title: 'Specs',
            collapsed: overrides?.folderCollapsed ?? false,
            children: [
              makeTab('tab-1', 1, 'Parent Spec', 'https://example.com/parent', {
                collapsed: overrides?.parentTabCollapsed ?? false,
                children: [makeTab('tab-2', 2, 'Deep Leaf', 'https://example.com/deep-leaf')],
              }),
              makeTab('tab-3', 3, 'Sibling Spec', 'https://example.com/sibling'),
            ],
          },
        ],
      },
      {
        nodeId: 'grp-2',
        kind: 'group',
        chromeGroupId: 20,
        title: 'Ops',
        color: 'green',
        collapsed: overrides?.group2Collapsed ?? false,
        shared: false,
        children: [makeTab('tab-4', 4, 'Metrics', 'https://ops.example.com/metrics')],
      },
    ],
    ungrouped: [makeTab('tab-5', 5, 'Scratch', 'https://notes.example.com/scratch')],
    ...(overrides?.ungroupedCollapsed !== undefined
      ? { ungroupedCollapsed: overrides.ungroupedCollapsed }
      : {}),
  };
}

describe('golden ARIA geometry (flattenVisibleTree)', () => {
  it('matches golden geometry for expanded multi-level nesting', () => {
    const geometry = projectAriaGeometry(flattenVisibleTree(createGeometryFixture()));
    expect(geometry).toEqual([
      {
        nodeId: 'grp-1',
        kind: 'group',
        parentId: null,
        depth: 0,
        ancestorIsLast: [],
        ariaLevel: 1,
        ariaSetSize: 3,
        ariaPosInSet: 1,
        hasChildren: true,
        isExpanded: true,
        firstChildId: 'fld-1',
        isMatchedBySearch: false,
      },
      {
        nodeId: 'fld-1',
        kind: 'folder',
        parentId: 'grp-1',
        depth: 1,
        ancestorIsLast: [],
        ariaLevel: 2,
        ariaSetSize: 1,
        ariaPosInSet: 1,
        hasChildren: true,
        isExpanded: true,
        firstChildId: 'tab-1',
        isMatchedBySearch: false,
      },
      {
        nodeId: 'tab-1',
        kind: 'tab',
        parentId: 'fld-1',
        depth: 2,
        ancestorIsLast: [true],
        ariaLevel: 3,
        ariaSetSize: 2,
        ariaPosInSet: 1,
        hasChildren: true,
        isExpanded: true,
        firstChildId: 'tab-2',
        isMatchedBySearch: false,
      },
      {
        nodeId: 'tab-2',
        kind: 'tab',
        parentId: 'tab-1',
        depth: 3,
        ancestorIsLast: [true, false],
        ariaLevel: 4,
        ariaSetSize: 1,
        ariaPosInSet: 1,
        hasChildren: false,
        isExpanded: false,
        firstChildId: null,
        isMatchedBySearch: false,
      },
      {
        nodeId: 'tab-3',
        kind: 'tab',
        parentId: 'fld-1',
        depth: 2,
        ancestorIsLast: [true],
        ariaLevel: 3,
        ariaSetSize: 2,
        ariaPosInSet: 2,
        hasChildren: false,
        isExpanded: false,
        firstChildId: null,
        isMatchedBySearch: false,
      },
      {
        nodeId: 'grp-2',
        kind: 'group',
        parentId: null,
        depth: 0,
        ancestorIsLast: [],
        ariaLevel: 1,
        ariaSetSize: 3,
        ariaPosInSet: 2,
        hasChildren: true,
        isExpanded: true,
        firstChildId: 'tab-4',
        isMatchedBySearch: false,
      },
      {
        nodeId: 'tab-4',
        kind: 'tab',
        parentId: 'grp-2',
        depth: 1,
        ancestorIsLast: [],
        ariaLevel: 2,
        ariaSetSize: 1,
        ariaPosInSet: 1,
        hasChildren: false,
        isExpanded: false,
        firstChildId: null,
        isMatchedBySearch: false,
      },
      {
        nodeId: 'sec-ungrouped-1',
        kind: 'section',
        parentId: null,
        depth: 0,
        ancestorIsLast: [],
        ariaLevel: 1,
        ariaSetSize: 3,
        ariaPosInSet: 3,
        hasChildren: true,
        isExpanded: true,
        firstChildId: 'tab-5',
        isMatchedBySearch: false,
      },
      {
        nodeId: 'tab-5',
        kind: 'tab',
        parentId: 'sec-ungrouped-1',
        depth: 1,
        ancestorIsLast: [],
        ariaLevel: 2,
        ariaSetSize: 1,
        ariaPosInSet: 1,
        hasChildren: false,
        isExpanded: false,
        firstChildId: null,
        isMatchedBySearch: false,
      },
    ]);
  });

  it('matches golden geometry for collapsed folder, collapsed group, and collapsed ungrouped section', () => {
    const geometry = projectAriaGeometry(
      flattenVisibleTree(
        createGeometryFixture({
          folderCollapsed: true,
          group2Collapsed: true,
          ungroupedCollapsed: true,
        }),
      ),
    );
    expect(geometry).toEqual([
      {
        nodeId: 'grp-1',
        kind: 'group',
        parentId: null,
        depth: 0,
        ancestorIsLast: [],
        ariaLevel: 1,
        ariaSetSize: 3,
        ariaPosInSet: 1,
        hasChildren: true,
        isExpanded: true,
        firstChildId: 'fld-1',
        isMatchedBySearch: false,
      },
      {
        nodeId: 'fld-1',
        kind: 'folder',
        parentId: 'grp-1',
        depth: 1,
        ancestorIsLast: [],
        ariaLevel: 2,
        ariaSetSize: 1,
        ariaPosInSet: 1,
        hasChildren: true,
        isExpanded: false,
        firstChildId: 'tab-1',
        isMatchedBySearch: false,
      },
      {
        nodeId: 'grp-2',
        kind: 'group',
        parentId: null,
        depth: 0,
        ancestorIsLast: [],
        ariaLevel: 1,
        ariaSetSize: 3,
        ariaPosInSet: 2,
        hasChildren: true,
        isExpanded: false,
        firstChildId: 'tab-4',
        isMatchedBySearch: false,
      },
      {
        nodeId: 'sec-ungrouped-1',
        kind: 'section',
        parentId: null,
        depth: 0,
        ancestorIsLast: [],
        ariaLevel: 1,
        ariaSetSize: 3,
        ariaPosInSet: 3,
        hasChildren: true,
        isExpanded: false,
        firstChildId: 'tab-5',
        isMatchedBySearch: false,
      },
    ]);
  });

  it('auto-expands ancestors and recomputes ariaSetSize/ariaPosInSet when searching a deep descendant', () => {
    const geometry = projectAriaGeometry(
      flattenVisibleTree(
        createGeometryFixture({
          group1Collapsed: true,
          folderCollapsed: true,
          parentTabCollapsed: true,
        }),
        { searchQuery: 'deep-leaf' },
      ),
    );
    expect(geometry).toEqual([
      {
        nodeId: 'grp-1',
        kind: 'group',
        parentId: null,
        depth: 0,
        ancestorIsLast: [],
        ariaLevel: 1,
        ariaSetSize: 1,
        ariaPosInSet: 1,
        hasChildren: true,
        isExpanded: true,
        firstChildId: 'fld-1',
        isMatchedBySearch: false,
        matchSource: 'ancestor',
      },
      {
        nodeId: 'fld-1',
        kind: 'folder',
        parentId: 'grp-1',
        depth: 1,
        ancestorIsLast: [],
        ariaLevel: 2,
        ariaSetSize: 1,
        ariaPosInSet: 1,
        hasChildren: true,
        isExpanded: true,
        firstChildId: 'tab-1',
        isMatchedBySearch: false,
        matchSource: 'ancestor',
      },
      {
        nodeId: 'tab-1',
        kind: 'tab',
        parentId: 'fld-1',
        depth: 2,
        ancestorIsLast: [true],
        ariaLevel: 3,
        ariaSetSize: 1,
        ariaPosInSet: 1,
        hasChildren: true,
        isExpanded: true,
        firstChildId: 'tab-2',
        isMatchedBySearch: false,
        matchSource: 'ancestor',
      },
      {
        nodeId: 'tab-2',
        kind: 'tab',
        parentId: 'tab-1',
        depth: 3,
        ancestorIsLast: [true, true],
        ariaLevel: 4,
        ariaSetSize: 1,
        ariaPosInSet: 1,
        hasChildren: false,
        isExpanded: false,
        firstChildId: null,
        isMatchedBySearch: true,
        matchSource: 'url',
      },
    ]);
  });

  it('keeps the entire matched container subtree visible with descendant matchSource', () => {
    const geometry = projectAriaGeometry(
      flattenVisibleTree(createGeometryFixture({ folderCollapsed: true }), {
        searchQuery: 'specs',
      }),
    );
    expect(geometry).toEqual([
      {
        nodeId: 'grp-1',
        kind: 'group',
        parentId: null,
        depth: 0,
        ancestorIsLast: [],
        ariaLevel: 1,
        ariaSetSize: 1,
        ariaPosInSet: 1,
        hasChildren: true,
        isExpanded: true,
        firstChildId: 'fld-1',
        isMatchedBySearch: false,
        matchSource: 'ancestor',
      },
      {
        nodeId: 'fld-1',
        kind: 'folder',
        parentId: 'grp-1',
        depth: 1,
        ancestorIsLast: [],
        ariaLevel: 2,
        ariaSetSize: 1,
        ariaPosInSet: 1,
        hasChildren: true,
        isExpanded: true,
        firstChildId: 'tab-1',
        isMatchedBySearch: true,
        matchSource: 'title',
      },
      {
        nodeId: 'tab-1',
        kind: 'tab',
        parentId: 'fld-1',
        depth: 2,
        ancestorIsLast: [true],
        ariaLevel: 3,
        ariaSetSize: 2,
        ariaPosInSet: 1,
        hasChildren: true,
        isExpanded: true,
        firstChildId: 'tab-2',
        isMatchedBySearch: false,
        matchSource: 'descendant',
      },
      {
        nodeId: 'tab-2',
        kind: 'tab',
        parentId: 'tab-1',
        depth: 3,
        ancestorIsLast: [true, false],
        ariaLevel: 4,
        ariaSetSize: 1,
        ariaPosInSet: 1,
        hasChildren: false,
        isExpanded: false,
        firstChildId: null,
        isMatchedBySearch: false,
        matchSource: 'descendant',
      },
      {
        nodeId: 'tab-3',
        kind: 'tab',
        parentId: 'fld-1',
        depth: 2,
        ancestorIsLast: [true],
        ariaLevel: 3,
        ariaSetSize: 2,
        ariaPosInSet: 2,
        hasChildren: false,
        isExpanded: false,
        firstChildId: null,
        isMatchedBySearch: false,
        matchSource: 'descendant',
      },
    ]);
  });
});

describe('golden snapshot v1 bundle compatibility', () => {
  const fixedSnapshot: PersistedWorkspaceSnapshot = {
    version: 1,
    savedAt: 1735459200000,
    windows: [
      {
        pinnedUrls: ['https://mail.example.com/inbox'],
        groups: [
          {
            nodeId: 'grp-work',
            title: 'Work',
            color: 'blue',
            collapsed: false,
            shared: false,
            children: [
              {
                nodeId: 'fld-specs',
                kind: 'folder',
                title: 'Specs',
                collapsed: false,
                children: [
                  {
                    nodeId: 'tab-spec-1',
                    kind: 'tab',
                    normalizedUrl: 'https://github.com/acme/repo/issues/1',
                    rawUrl: 'https://github.com/acme/repo/issues/1?utm_source=digest#top',
                    title: 'Spec 1',
                    collapsed: false,
                    children: [
                      {
                        nodeId: 'tab-spec-2',
                        kind: 'tab',
                        normalizedUrl: 'https://docs.example.com/architecture',
                        rawUrl: 'https://docs.example.com/architecture',
                        title: 'Spec 2',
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
            nodeId: 'grp-shared',
            title: 'Shared Team',
            color: 'purple',
            collapsed: true,
            shared: true,
            children: [
              {
                nodeId: 'tab-shared-1',
                kind: 'tab',
                normalizedUrl: 'https://linear.app/acme/issue/ACM-42',
                rawUrl: 'https://linear.app/acme/issue/ACM-42',
                title: 'ACM-42',
                collapsed: false,
                children: [],
              },
            ],
          },
        ],
        ungrouped: [
          {
            nodeId: 'tab-loose-1',
            kind: 'tab',
            normalizedUrl: 'https://notes.example.com/scratch',
            rawUrl: 'https://notes.example.com/scratch',
            title: 'Scratch',
            collapsed: false,
            children: [],
          },
        ],
        ungroupedCollapsed: true,
      },
    ],
    collapsedNodeIds: ['grp-shared', 'sec-ungrouped-1'],
  };

  const fixedRules: GroupingRule[] = [
    {
      id: 'rule-golden-1',
      pattern: 'github.com/acme/*',
      groupTitle: 'Work',
      folderTitle: 'Specs',
      color: 'blue',
      priority: 10,
      enabled: true,
    },
  ];

  it('exports fixed workspace state matching the committed golden v1 JSON fixture', () => {
    const exported = buildExportWorkspaceBundle({
      snapshot: fixedSnapshot,
      groupingRules: fixedRules,
      label: 'Golden v1 Compatibility Fixture',
      scrubQueryParams: false,
      exportedAt: 1735459200000,
    });
    expect(exported).toEqual(goldenBundle);
  });

  it('imports the committed golden v1 JSON fixture with exact snapshot, rules, label, and scrub flag', () => {
    const imported = parseImportedWorkspaceBundle(JSON.stringify(goldenBundle));
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;

    expect(imported.label).toBe('Golden v1 Compatibility Fixture');
    expect(imported.scrubbedQueryParams).toBe(false);
    expect(imported.groupingRules).toEqual(fixedRules);
    expect(imported.snapshot).toEqual(fixedSnapshot);
  });

  it('scrubs credentials, query params, and hashes across pinned/raw/normalized URLs and preserves scrubbedQueryParams on re-import', () => {
    const sensitiveSnapshot: PersistedWorkspaceSnapshot = {
      ...fixedSnapshot,
      windows: [
        {
          ...fixedSnapshot.windows[0]!,
          pinnedUrls: ['https://alice:secret@example.com/pin?token=abc#sec'],
          groups: [
            {
              ...fixedSnapshot.windows[0]!.groups[0]!,
              children: [
                {
                  nodeId: 'tab-sensitive',
                  kind: 'tab',
                  normalizedUrl: 'https://alice:secret@example.com/doc?token=abc#sec',
                  rawUrl: 'https://alice:secret@example.com/doc?token=abc#sec',
                  title: 'Sensitive',
                  collapsed: false,
                  children: [],
                },
              ],
            },
          ],
          ungrouped: [],
        },
      ],
    };

    const exported = buildExportWorkspaceBundle({
      snapshot: sensitiveSnapshot,
      groupingRules: [],
      label: 'Scrubbed',
      scrubQueryParams: true,
      exportedAt: 1735459200000,
    });
    expect(exported.scrubbedQueryParams).toBe(true);
    expect(exported.snapshot.windows[0]!.pinnedUrls).toEqual(['https://example.com/pin']);
    const tab = exported.snapshot.windows[0]!.groups[0]!.children[0]!;
    expect(tab.kind === 'tab' ? tab.rawUrl : '').toBe('https://example.com/doc');
    expect(tab.kind === 'tab' ? tab.normalizedUrl : '').toBe('https://example.com/doc');

    const reimported = parseImportedWorkspaceBundle(JSON.stringify(exported));
    expect(reimported.ok).toBe(true);
    if (reimported.ok) {
      expect(reimported.scrubbedQueryParams).toBe(true);
      expect(reimported.snapshot).toEqual(exported.snapshot);
    }
  });
});
