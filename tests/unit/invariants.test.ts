import { describe, expect, it } from 'vitest';
import { assertValidWindowTree, assertWorkspaceInvariants } from '../../src/core/invariants';
import { DEFAULT_PREFERENCES, parseAffinityRecords } from '../../src/core/schemas';
import type {
  ChromeGroupSnapshot,
  ChromeTabSnapshot,
  FolderNode,
  LiveBindingMap,
  TabNode,
  WindowTreeSnapshot,
  WorkspaceState,
} from '../../src/core/types';
import {
  DEFERRED_OAUTH_HOSTS,
  isDeferredOAuthHost,
  isProtectedOrNonHttpProtocol,
  isRuleTransitHost,
  normalizeSplitViewId,
  TRANSIT_HOSTS,
  ungroupedSectionNodeId,
} from '../../src/core/url-policy';

function makeTabNode(overrides: Partial<TabNode> & { nodeId: string; tabId: number }): TabNode {
  return {
    kind: 'tab',
    title: `Tab ${overrides.tabId}`,
    url: `https://example.com/${overrides.tabId}`,
    active: false,
    audible: false,
    muted: false,
    discarded: false,
    collapsed: false,
    children: [],
    ...overrides,
  };
}

function createValidFixture(): {
  state: WorkspaceState;
  bindings: LiveBindingMap;
  liveChrome: { tabs: ChromeTabSnapshot[]; groups: ChromeGroupSnapshot[] };
} {
  const win1: WindowTreeSnapshot = {
    windowId: 1,
    focused: true,
    pinnedTabs: [
      {
        nodeId: 'pin-1',
        tabId: 101,
        title: 'Pinned Mail',
        url: 'https://mail.example.com/',
        active: false,
        audible: false,
        muted: false,
        discarded: false,
      },
    ],
    groups: [
      {
        nodeId: 'grp-1',
        kind: 'group',
        chromeGroupId: 10,
        title: 'Work',
        color: 'blue',
        collapsed: false,
        shared: false,
        children: [
          {
            nodeId: 'fld-1',
            kind: 'folder',
            title: 'Docs',
            collapsed: false,
            children: [
              makeTabNode({
                nodeId: 'tab-102',
                tabId: 102,
                splitViewId: 7,
                children: [makeTabNode({ nodeId: 'tab-103', tabId: 103 })],
              }),
            ],
          },
        ],
      },
      {
        nodeId: 'grp-empty',
        kind: 'group',
        chromeGroupId: 11,
        title: 'Empty',
        color: 'grey',
        collapsed: true,
        shared: false,
        children: [],
      },
    ],
    ungrouped: [makeTabNode({ nodeId: 'tab-104', tabId: 104, active: true })],
  };

  const win2: WindowTreeSnapshot = {
    windowId: 2,
    focused: false,
    pinnedTabs: [],
    groups: [],
    ungrouped: [makeTabNode({ nodeId: 'tab-201', tabId: 201 })],
  };

  const state: WorkspaceState = {
    revision: 3,
    windows: [win1, win2],
    preferences: DEFAULT_PREFERENCES,
    lastUpdatedAt: 1000,
  };

  const bindings: LiveBindingMap = {
    tabToNodeId: {
      '101': 'pin-1',
      '102': 'tab-102',
      '103': 'tab-103',
      '104': 'tab-104',
      '201': 'tab-201',
    },
    groupToNodeId: {
      '10': 'grp-1',
      '11': 'grp-empty',
    },
  };

  const liveChrome: { tabs: ChromeTabSnapshot[]; groups: ChromeGroupSnapshot[] } = {
    tabs: [
      {
        id: 101,
        windowId: 1,
        index: 0,
        title: 'Pinned Mail',
        url: 'https://mail.example.com/',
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
        title: 'Tab 102',
        url: 'https://example.com/102',
        pinned: false,
        active: false,
        groupId: 10,
        audible: false,
        muted: false,
        discarded: false,
        splitViewId: 7,
      },
      {
        id: 103,
        windowId: 1,
        index: 2,
        title: 'Tab 103',
        url: 'https://example.com/103',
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
        title: 'Tab 104',
        url: 'https://example.com/104',
        pinned: false,
        active: true,
        groupId: -1,
        audible: false,
        muted: false,
        discarded: false,
      },
      {
        id: 201,
        windowId: 2,
        index: 0,
        title: 'Tab 201',
        url: 'https://example.com/201',
        pinned: false,
        active: true,
        groupId: -1,
        audible: false,
        muted: false,
        discarded: false,
      },
    ],
    groups: [
      { id: 10, windowId: 1, title: 'Work', color: 'blue', collapsed: false, shared: false },
      { id: 11, windowId: 1, title: 'Empty', color: 'grey', collapsed: true, shared: false },
    ],
  };

  return { state, bindings, liveChrome };
}

describe('runtime invariants', () => {
  it('passes on a valid multi-window workspace with pinned tabs, empty groups, and matching bindings', () => {
    const { state, bindings, liveChrome } = createValidFixture();
    expect(() => assertValidWindowTree(state.windows[0]!)).not.toThrow();
    expect(() => assertWorkspaceInvariants(state, bindings, liveChrome)).not.toThrow();
  });

  it('throws on duplicate nodeId within a window, across windows, or colliding with pinned tab', () => {
    const sameWin = createValidFixture();
    sameWin.state.windows[0]!.ungrouped.push(makeTabNode({ nodeId: 'tab-102', tabId: 999 }));
    expect(() => assertValidWindowTree(sameWin.state.windows[0]!)).toThrow(/duplicate.*nodeId/i);

    const crossWin = createValidFixture();
    crossWin.state.windows[1]!.ungrouped[0]!.nodeId = 'tab-102';
    expect(() => assertWorkspaceInvariants(crossWin.state, crossWin.bindings)).toThrow(
      /duplicate.*nodeId/i,
    );

    const pinCollision = createValidFixture();
    pinCollision.state.windows[0]!.ungrouped[0]!.nodeId = 'pin-1';
    expect(() => assertValidWindowTree(pinCollision.state.windows[0]!)).toThrow(
      /duplicate.*nodeId/i,
    );
  });

  it('throws on duplicate tabId including pinned tab collision', () => {
    const fx = createValidFixture();
    fx.state.windows[0]!.ungrouped.push(makeTabNode({ nodeId: 'tab-dup', tabId: 101 }));
    expect(() => assertValidWindowTree(fx.state.windows[0]!)).toThrow(/duplicate.*tabId/i);
  });

  it('throws on raw splitViewId: -1 in any tab node', () => {
    const fx = createValidFixture();
    const tab = fx.state.windows[0]!.ungrouped[0]!;
    if (tab.kind === 'tab') {
      tab.splitViewId = -1;
    }
    expect(() => assertValidWindowTree(fx.state.windows[0]!)).toThrow(/splitViewId/i);
  });

  it('throws when liveChrome has a missing or extra normal-window tab compared to the tree', () => {
    const missing = createValidFixture();
    missing.liveChrome.tabs.push({
      id: 300,
      windowId: 1,
      index: 4,
      title: 'Live Extra',
      url: 'https://example.com/300',
      pinned: false,
      active: false,
      groupId: -1,
      audible: false,
      muted: false,
      discarded: false,
    });
    expect(() =>
      assertWorkspaceInvariants(missing.state, missing.bindings, missing.liveChrome),
    ).toThrow(/missing|mismatch|tab/i);

    const phantom = createValidFixture();
    phantom.liveChrome = {
      ...phantom.liveChrome,
      tabs: phantom.liveChrome.tabs.filter((t) => t.id !== 104),
    };
    expect(() =>
      assertWorkspaceInvariants(phantom.state, phantom.bindings, phantom.liveChrome),
    ).toThrow(/phantom|extra|mismatch|tab/i);
  });

  it('ignores liveChrome tabs belonging to windows absent from state.windows (e.g. popup/devtools)', () => {
    const fx = createValidFixture();
    fx.liveChrome.tabs.push({
      id: 999,
      windowId: 999,
      index: 0,
      title: 'Detached Popup',
      url: 'https://example.com/popup',
      pinned: false,
      active: true,
      groupId: -1,
      audible: false,
      muted: false,
      discarded: false,
    });
    expect(() => assertWorkspaceInvariants(fx.state, fx.bindings, fx.liveChrome)).not.toThrow();
  });

  it('throws on mismatched tabToNodeId or groupToNodeId bindings', () => {
    const badTab = createValidFixture();
    badTab.bindings.tabToNodeId['104'] = 'wrong-node';
    expect(() =>
      assertWorkspaceInvariants(badTab.state, badTab.bindings, badTab.liveChrome),
    ).toThrow(/binding.*tab/i);

    const badGroup = createValidFixture();
    badGroup.bindings.groupToNodeId['10'] = 'wrong-grp';
    expect(() =>
      assertWorkspaceInvariants(badGroup.state, badGroup.bindings, badGroup.liveChrome),
    ).toThrow(/binding.*group/i);

    const phantomGroup = createValidFixture();
    phantomGroup.liveChrome = {
      ...phantomGroup.liveChrome,
      groups: phantomGroup.liveChrome.groups.filter((g) => g.id !== 11),
    };
    expect(() =>
      assertWorkspaceInvariants(phantomGroup.state, phantomGroup.bindings, phantomGroup.liveChrome),
    ).toThrow(/phantom groupId 11/i);

    const missingGroup = createValidFixture();
    missingGroup.liveChrome.groups.push({
      id: 99,
      windowId: 1,
      title: 'Extra Live',
      color: 'orange',
      collapsed: false,
      shared: false,
    });
    expect(() =>
      assertWorkspaceInvariants(missingGroup.state, missingGroup.bindings, missingGroup.liveChrome),
    ).toThrow(/live groupId 99/i);
  });

  it('throws on duplicate chromeGroupId, cycles, and stale orphaned bindings', () => {
    const dupGroup = createValidFixture();
    dupGroup.state.windows[0]!.groups.push({
      nodeId: 'grp-dup',
      kind: 'group',
      chromeGroupId: 10,
      title: 'Dup',
      color: 'red',
      collapsed: false,
      shared: false,
      children: [],
    });
    expect(() => assertValidWindowTree(dupGroup.state.windows[0]!)).toThrow(/duplicate.*groupId/i);
    expect(() => assertWorkspaceInvariants(dupGroup.state, dupGroup.bindings)).toThrow(
      /duplicate.*groupId/i,
    );

    const cyclic = createValidFixture();
    const folder: FolderNode = {
      nodeId: 'fld-cycle',
      kind: 'folder',
      title: 'Cycle',
      collapsed: false,
      children: [],
    };
    folder.children.push(folder);
    cyclic.state.windows[0]!.ungrouped.push(folder);
    expect(() => assertValidWindowTree(cyclic.state.windows[0]!)).toThrow(/cycle/i);

    const orphanTabBinding = createValidFixture();
    orphanTabBinding.bindings.tabToNodeId['9999'] = 'ghost-tab';
    expect(() =>
      assertWorkspaceInvariants(
        orphanTabBinding.state,
        orphanTabBinding.bindings,
        orphanTabBinding.liveChrome,
      ),
    ).toThrow(/stale|orphan|binding/i);

    const orphanGroupBinding = createValidFixture();
    orphanGroupBinding.bindings.groupToNodeId['9999'] = 'ghost-grp';
    expect(() =>
      assertWorkspaceInvariants(
        orphanGroupBinding.state,
        orphanGroupBinding.bindings,
        orphanGroupBinding.liveChrome,
      ),
    ).toThrow(/stale|orphan|binding/i);
  });
});

describe('url-policy helpers', () => {
  it('classifies protected and non-HTTP protocols accurately', () => {
    expect(isProtectedOrNonHttpProtocol('chrome:')).toBe(true);
    expect(isProtectedOrNonHttpProtocol('about:')).toBe(true);
    expect(isProtectedOrNonHttpProtocol('file:')).toBe(true);
    expect(isProtectedOrNonHttpProtocol('data:')).toBe(true);
    expect(isProtectedOrNonHttpProtocol('ftp:')).toBe(true);
    expect(isProtectedOrNonHttpProtocol('javascript:')).toBe(true);
    expect(isProtectedOrNonHttpProtocol('http:')).toBe(false);
    expect(isProtectedOrNonHttpProtocol('https:')).toBe(false);
  });

  it('preserves exact rule transit hosts vs extended deferred OAuth hosts', () => {
    expect(TRANSIT_HOSTS).toEqual([
      'accounts.google.com',
      'login.microsoftonline.com',
      'auth0.com',
      'okta.com',
    ]);
    expect(isRuleTransitHost('accounts.google.com')).toBe(true);
    expect(isRuleTransitHost('sub.okta.com')).toBe(true);
    expect(isRuleTransitHost('login.live.com')).toBe(false);

    expect(DEFERRED_OAUTH_HOSTS).toHaveLength(7);
    expect(isDeferredOAuthHost('sso.example.com')).toBe(true);
    expect(isDeferredOAuthHost('login.live.com')).toBe(true);
    expect(isDeferredOAuthHost('sub.login.live.com')).toBe(true);
    expect(isDeferredOAuthHost('accounts.google.com')).toBe(true);
    expect(isDeferredOAuthHost('accounts.google.com.evil.com')).toBe(false);
    expect(isDeferredOAuthHost('.accounts.google.com.evil.com')).toBe(false);
    expect(isDeferredOAuthHost('github.com')).toBe(false);
  });

  it('centralizes ungrouped section IDs and splitViewId normalization', () => {
    expect(ungroupedSectionNodeId(42)).toBe('sec-ungrouped-42');
    expect(normalizeSplitViewId(-1)).toBeUndefined();
    expect(normalizeSplitViewId(undefined)).toBeUndefined();
    expect(normalizeSplitViewId(7)).toBe(7);
  });
});

describe('parseAffinityRecords', () => {
  it('floors non-negative finite numbers, drops invalid entries, and sorts newest-first when capping over 500', () => {
    const valid = {
      key: 'domain:example.com|work',
      source: 'domain',
      pattern: 'example.com',
      groupTitle: 'Work',
      color: 'blue',
      accepted: 3.9,
      rejected: 1.7,
      updatedAt: 5000.8,
    };
    const invalidColor = { ...valid, key: 'bad-color', color: 'magenta' };
    const negative = { ...valid, key: 'neg', accepted: -1 };
    const nanVal = { ...valid, key: 'nan', updatedAt: Number.NaN };

    const parsed = parseAffinityRecords([valid, invalidColor, negative, nanVal, null, 'bad']);
    expect(parsed).toEqual([
      {
        key: 'domain:example.com|work',
        source: 'domain',
        pattern: 'example.com',
        groupTitle: 'Work',
        color: 'blue',
        accepted: 3,
        rejected: 1,
        updatedAt: 5000,
      },
    ]);

    const many = Array.from({ length: 520 }, (_, i) => ({
      ...valid,
      key: `k-${i}`,
      updatedAt: i,
    }));
    const capped = parseAffinityRecords(many);
    expect(capped).toHaveLength(500);
    expect(capped[0]!.key).toBe('k-519');
    expect(capped[499]!.key).toBe('k-20');
  });
});
