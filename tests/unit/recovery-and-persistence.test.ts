import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  createIdbWorkspacePersistence,
  createWorkspacePersistence,
  MAX_RECOVERY_SNAPSHOTS,
  type WorkspacePersistenceDriver,
} from '../../src/background/persistence';
import {
  normalizeUrlForFingerprint,
  recoverWorkspaceAfterRestart,
  serializeWorkspaceForPersistence,
  type PersistedWorkspaceSnapshot,
  type StoredRecoverySnapshot,
} from '../../src/core/recovery';
import type { ChromeGroupSnapshot, ChromeTabSnapshot, WindowTreeSnapshot } from '../../src/core/types';

function createMemoryDriver(): WorkspacePersistenceDriver & { rawLatest: unknown; rawRecovery: Map<string, unknown> } {
  const store = {
    rawLatest: null as unknown,
    rawRecovery: new Map<string, unknown>(),
    async getLatest() {
      return store.rawLatest;
    },
    async putLatest(snapshot: PersistedWorkspaceSnapshot) {
      store.rawLatest = snapshot;
    },
    async listRecovery() {
      return Array.from(store.rawRecovery.values());
    },
    async putRecovery(entry: StoredRecoverySnapshot) {
      store.rawRecovery.set(entry.meta.id, entry);
    },
    async deleteRecovery(id: string) {
      store.rawRecovery.delete(id);
    },
  };
  return store;
}

describe('normalizeUrlForFingerprint', () => {
  it('canonicalizes scheme and hostname casing while preserving path/query/hash and handling invalid URLs safely', () => {
    expect(normalizeUrlForFingerprint('HTTPS://Example.COM/Path?a=1#frag')).toBe(
      'https://example.com/Path?a=1#frag',
    );
    expect(normalizeUrlForFingerprint('about:blank')).toBe('about:blank');
    expect(normalizeUrlForFingerprint('not a valid url')).toBe('not a valid url');
  });
});

describe('recoverWorkspaceAfterRestart', () => {
  it('recovers virtual folders, nested tabs, and collapsed state across fresh Chrome IDs when URLs are unambiguous', () => {
    const preRestart: WindowTreeSnapshot[] = [
      {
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
              {
                nodeId: 'f-lit',
                kind: 'folder',
                title: 'Lit Review',
                collapsed: true,
                children: [
                  {
                    nodeId: 't-100',
                    kind: 'tab',
                    tabId: 100,
                    title: 'Paper A',
                    url: 'https://arxiv.org/abs/1',
                    active: true,
                    audible: false,
                    muted: false,
                    discarded: false,
                    collapsed: false,
                    children: [
                      {
                        nodeId: 't-101',
                        kind: 'tab',
                        tabId: 101,
                        title: 'Citation',
                        url: 'https://arxiv.org/abs/2',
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
              },
            ],
          },
        ],
        ungrouped: [
          {
            nodeId: 't-200',
            kind: 'tab',
            tabId: 200,
            title: 'Notes',
            url: 'https://notes.example/1',
            active: false,
            audible: false,
            muted: false,
            discarded: false,
            collapsed: false,
            children: [],
          },
        ],
        ungroupedCollapsed: true,
      },
    ];

    const persisted = serializeWorkspaceForPersistence(
      preRestart,
      new Set(['f-lit', 'sec-ungrouped-1']),
      1700000000000,
    );

    // Post-restart Chrome assigns completely new windowId, groupId, and tabIds
    const recovered = recoverWorkspaceAfterRestart({
      persisted,
      liveWindows: [
        {
          windowId: 900,
          focused: true,
          groups: [
            { id: 777, windowId: 900, title: 'Research', color: 'cyan', collapsed: false, shared: false },
          ],
          tabs: [
            { id: 5001, windowId: 900, index: 0, title: 'Mail', url: 'https://MAIL.example', pinned: true, active: false, groupId: -1, audible: false, muted: false, discarded: false },
            { id: 5002, windowId: 900, index: 1, title: 'Paper A', url: 'https://arxiv.org/abs/1', pinned: false, active: true, groupId: 777, audible: false, muted: false, discarded: false },
            { id: 5003, windowId: 900, index: 2, title: 'Citation', url: 'https://arxiv.org/abs/2', pinned: false, active: false, groupId: 777, audible: false, muted: false, discarded: false },
            { id: 5004, windowId: 900, index: 3, title: 'Notes', url: 'https://notes.example/1', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
          ],
        },
      ],
    });

    expect(recovered.ambiguous).toBe(false);
    expect(recovered.unmatchedCount).toBe(0);
    const win = recovered.windows[0]!;
    expect(win.windowId).toBe(900);
    expect(win.ungroupedCollapsed).toBe(true);
    expect(win.groups[0]?.nodeId).toBe('g-res');
    expect(win.groups[0]?.chromeGroupId).toBe(777);
    const folder = win.groups[0]?.children[0];
    expect(folder?.kind).toBe('folder');
    if (folder?.kind === 'folder') {
      expect(folder.nodeId).toBe('f-lit');
      expect(folder.collapsed).toBe(true);
      expect(folder.children[0]?.nodeId).toBe('t-100');
      expect(folder.children[0]?.children[0]?.nodeId).toBe('t-101');
    }
    expect(recovered.bindings.tabToNodeId['5002']).toBe('t-100');
    expect(recovered.bindings.tabToNodeId['5003']).toBe('t-101');
    expect(recovered.bindings.groupToNodeId['777']).toBe('g-res');
    expect(recovered.collapsedNodeIds.has('f-lit')).toBe(true);
    expect(recovered.collapsedNodeIds.has('sec-ungrouped-900')).toBe(true);
  });

  it('disambiguates identical duplicate URLs when sequence order matches 1:1', () => {
    const preRestart: WindowTreeSnapshot[] = [
      {
        windowId: 1,
        focused: true,
        pinnedTabs: [],
        groups: [],
        ungrouped: [
          { nodeId: 'dup-a', kind: 'tab', tabId: 1, title: 'Dup A', url: 'https://dup.example', active: false, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
          { nodeId: 'dup-b', kind: 'tab', tabId: 2, title: 'Dup B', url: 'https://dup.example', active: false, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
        ],
      },
    ];
    const persisted = serializeWorkspaceForPersistence(preRestart, new Set(), 1);
    const recovered = recoverWorkspaceAfterRestart({
      persisted,
      liveWindows: [
        {
          windowId: 2,
          focused: true,
          groups: [],
          tabs: [
            { id: 11, windowId: 2, index: 0, title: 'Dup A', url: 'https://dup.example', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
            { id: 12, windowId: 2, index: 1, title: 'Dup B', url: 'https://dup.example', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
          ],
        },
      ],
    });
    expect(recovered.ambiguous).toBe(false);
    expect(recovered.bindings.tabToNodeId['11']).toBe('dup-a');
    expect(recovered.bindings.tabToNodeId['12']).toBe('dup-b');
  });

  it('refuses to guess and flags ambiguous=true when duplicate URLs are shuffled/partially missing', () => {
    const preRestart: WindowTreeSnapshot[] = [
      {
        windowId: 1,
        focused: true,
        pinnedTabs: [],
        groups: [],
        ungrouped: [
          {
            nodeId: 'dup-a',
            kind: 'tab',
            tabId: 1,
            title: 'Dup A',
            url: 'https://dup.example',
            active: false,
            audible: false,
            muted: false,
            discarded: false,
            collapsed: false,
            children: [
              { nodeId: 'child-x', kind: 'tab', tabId: 3, title: 'Child X', url: 'https://child-x.example', active: false, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
            ],
          },
          { nodeId: 'dup-b', kind: 'tab', tabId: 2, title: 'Dup B', url: 'https://dup.example', active: false, audible: false, muted: false, discarded: false, collapsed: false, children: [] },
        ],
      },
    ];
    const persisted = serializeWorkspaceForPersistence(preRestart, new Set(), 1);
    const recovered = recoverWorkspaceAfterRestart({
      persisted,
      liveWindows: [
        {
          windowId: 2,
          focused: true,
          groups: [],
          tabs: [
            { id: 50, windowId: 2, index: 0, title: 'Dup', url: 'https://dup.example', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
            { id: 51, windowId: 2, index: 1, title: 'Child X', url: 'https://child-x.example', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
          ],
        },
      ],
    });
    expect(recovered.ambiguous).toBe(true);
    expect(recovered.unmatchedCount).toBeGreaterThan(0);
    // Live tab 50 must still appear safely in the window (never lost)
    const flatTabIds = recovered.windows[0]!.ungrouped.flatMap((n) =>
      n.kind === 'tab' ? [n.tabId, ...n.children.map((c) => (c.kind === 'tab' ? c.tabId : -1))] : [],
    );
    expect(flatTabIds).toContain(50);
    expect(flatTabIds).toContain(51);
  });

  it('does not match a zero-overlap persisted window onto an unrelated window and reports unmatchedCount', () => {
    const persisted: PersistedWorkspaceSnapshot = {
      version: 1,
      savedAt: 100,
      collapsedNodeIds: [],
      windows: [
        {
          pinnedUrls: [],
          groups: [
            {
              nodeId: 'g-1',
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
                    {
                      nodeId: 't-1',
                      kind: 'tab',
                      normalizedUrl: 'https://work.example/spec',
                      rawUrl: 'https://work.example/spec',
                      title: 'Spec',
                      collapsed: false,
                      children: [],
                    },
                  ],
                },
              ],
            },
          ],
          ungrouped: [],
        },
      ],
    };

    const recovered = recoverWorkspaceAfterRestart({
      persisted,
      liveWindows: [
        {
          windowId: 77,
          focused: true,
          groups: [],
          tabs: [
            { id: 1, windowId: 77, index: 0, title: 'Blank', url: 'about:blank', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
          ],
        },
      ],
    });

    expect(recovered.unmatchedCount).toBeGreaterThan(0);
    expect(recovered.windows[0]!.ungrouped.some((n) => n.kind === 'tab' && n.tabId === 1)).toBe(true);
  });

  it('flags ambiguous=true with max bucket count when 1 persisted tab matches 2 live duplicate URLs', () => {
    const persisted: PersistedWorkspaceSnapshot = {
      version: 1,
      savedAt: 100,
      collapsedNodeIds: [],
      windows: [
        {
          pinnedUrls: [],
          groups: [],
          ungrouped: [
            {
              nodeId: 'p-1',
              kind: 'tab',
              normalizedUrl: 'https://dup.example/',
              rawUrl: 'https://dup.example',
              title: 'Original',
              collapsed: false,
              children: [
                {
                  nodeId: 'child-1',
                  kind: 'tab',
                  normalizedUrl: 'https://child.example/',
                  rawUrl: 'https://child.example',
                  title: 'Child',
                  collapsed: false,
                  children: [],
                },
              ],
            },
          ],
        },
      ],
    };

    const recovered = recoverWorkspaceAfterRestart({
      persisted,
      liveWindows: [
        {
          windowId: 10,
          focused: true,
          groups: [],
          tabs: [
            { id: 1, windowId: 10, index: 0, title: 'Dup 1', url: 'https://dup.example', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
            { id: 2, windowId: 10, index: 1, title: 'Dup 2', url: 'https://dup.example', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
            { id: 3, windowId: 10, index: 2, title: 'Child', url: 'https://child.example', pinned: false, active: false, groupId: -1, audible: false, muted: false, discarded: false },
          ],
        },
      ],
    });

    expect(recovered.ambiguous).toBe(true);
    expect(recovered.unmatchedCount).toBe(2);
  });

  it('counts unmatched persisted groups inside a matched window and empty folders in unmatched windows', () => {
    const persistedMissingGroup: PersistedWorkspaceSnapshot = {
      version: 1,
      savedAt: 100,
      collapsedNodeIds: [],
      windows: [
        {
          pinnedUrls: [],
          groups: [
            {
              nodeId: 'g-kept',
              title: 'Kept',
              color: 'cyan',
              collapsed: false,
              shared: false,
              children: [
                { nodeId: 't-kept', kind: 'tab', normalizedUrl: 'https://kept.example/', rawUrl: 'https://kept.example', title: 'Kept Tab', collapsed: false, children: [] },
              ],
            },
            {
              nodeId: 'g-lost',
              title: 'Lost',
              color: 'red',
              collapsed: false,
              shared: false,
              children: [
                {
                  nodeId: 'f-lost',
                  kind: 'folder',
                  title: 'Lost Folder',
                  collapsed: false,
                  children: [
                    { nodeId: 't-lost', kind: 'tab', normalizedUrl: 'https://lost.example/', rawUrl: 'https://lost.example', title: 'Lost Tab', collapsed: false, children: [] },
                  ],
                },
              ],
            },
          ],
          ungrouped: [],
        },
      ],
    };

    const resMissingGroup = recoverWorkspaceAfterRestart({
      persisted: persistedMissingGroup,
      liveWindows: [
        {
          windowId: 1,
          focused: true,
          groups: [
            { id: 10, windowId: 1, title: 'Kept', color: 'cyan', collapsed: false, shared: false },
          ],
          tabs: [
            { id: 1, windowId: 1, index: 0, title: 'Kept Tab', url: 'https://kept.example', pinned: false, active: true, groupId: 10, audible: false, muted: false, discarded: false },
          ],
        },
      ],
    });
    expect(resMissingGroup.unmatchedCount).toBe(2);

    const persistedEmptyFolderWin: PersistedWorkspaceSnapshot = {
      version: 1,
      savedAt: 100,
      collapsedNodeIds: [],
      windows: [
        {
          pinnedUrls: [],
          groups: [],
          ungrouped: [
            { nodeId: 'f-only', kind: 'folder', title: 'Empty Saved', collapsed: false, children: [] },
          ],
        },
      ],
    };
    const resEmptyFolder = recoverWorkspaceAfterRestart({
      persisted: persistedEmptyFolderWin,
      liveWindows: [
        {
          windowId: 2,
          focused: true,
          groups: [],
          tabs: [
            { id: 9, windowId: 2, index: 0, title: 'Other', url: 'https://other.example', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
          ],
        },
      ],
    });
    expect(resEmptyFolder.unmatchedCount).toBe(1);
  });

  it('does not falsely match unrelated same-color groups or untitled grey groups with zero URL overlap', () => {
    const persisted: PersistedWorkspaceSnapshot = {
      version: 1,
      savedAt: 100,
      collapsedNodeIds: [],
      windows: [
        {
          pinnedUrls: [],
          groups: [
            {
              nodeId: 'g-taxes',
              title: 'Taxes',
              color: 'blue',
              collapsed: false,
              shared: false,
              children: [
                { nodeId: 't-tax', kind: 'tab', normalizedUrl: 'https://taxes.example/', rawUrl: 'https://taxes.example', title: 'Tax Form', collapsed: false, children: [] },
              ],
            },
            {
              nodeId: 'g-grey',
              title: '',
              color: 'grey',
              collapsed: false,
              shared: false,
              children: [
                { nodeId: 't-g', kind: 'tab', normalizedUrl: 'https://old-grey.example/', rawUrl: 'https://old-grey.example', title: 'Old Grey', collapsed: false, children: [] },
              ],
            },
          ],
          ungrouped: [
            { nodeId: 't-anchor', kind: 'tab', normalizedUrl: 'https://shared-anchor.example/', rawUrl: 'https://shared-anchor.example', title: 'Anchor', collapsed: false, children: [] },
          ],
        },
      ],
    };

    // Case 1: matched window via anchor URL, unrelated blue group must NOT inherit g-taxes
    const resGroup = recoverWorkspaceAfterRestart({
      persisted,
      liveWindows: [
        {
          windowId: 1,
          focused: true,
          groups: [
            { id: 50, windowId: 1, title: 'Vacation', color: 'blue', collapsed: false, shared: false },
          ],
          tabs: [
            { id: 1, windowId: 1, index: 0, title: 'Anchor', url: 'https://shared-anchor.example', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
            { id: 2, windowId: 1, index: 1, title: 'Flights', url: 'https://flights.example', pinned: false, active: false, groupId: 50, audible: false, muted: false, discarded: false },
          ],
        },
      ],
    });
    expect(resGroup.windows[0]!.groups[0]!.nodeId).not.toBe('g-taxes');
    expect(resGroup.unmatchedCount).toBeGreaterThan(0);

    // Case 2: zero URL overlap with untitled grey group must NOT match the window
    const resUntitledWin = recoverWorkspaceAfterRestart({
      persisted: {
        ...persisted,
        windows: [{ ...persisted.windows[0]!, groups: [persisted.windows[0]!.groups[1]!], ungrouped: [] }],
      },
      liveWindows: [
        {
          windowId: 9,
          focused: true,
          groups: [
            { id: 99, windowId: 9, title: '', color: 'grey', collapsed: false, shared: false },
          ],
          tabs: [
            { id: 5, windowId: 9, index: 0, title: 'Unrelated', url: 'https://unrelated.example', pinned: false, active: true, groupId: 99, audible: false, muted: false, discarded: false },
          ],
        },
      ],
    });
    expect(resUntitledWin.windows[0]!.groups[0]!.nodeId).not.toBe('g-grey');
    expect(resUntitledWin.unmatchedCount).toBeGreaterThan(0);
  });

  it('recovers distinct-URL workspaces with 100% fidelity under fast-check ID reassignment', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.string({ minLength: 1, maxLength: 8 }), { minLength: 1, maxLength: 8 }),
        fc.boolean(),
        (slugs, folderCollapsed) => {
          const children = slugs.map((slug, i) => ({
            nodeId: `n-${i}`,
            kind: 'tab' as const,
            tabId: i + 1,
            title: `T ${slug}`,
            url: `https://site.example/${encodeURIComponent(slug)}`,
            active: i === 0,
            audible: false,
            muted: false,
            discarded: false,
            collapsed: false,
            children: [],
          }));
          const preRestart: WindowTreeSnapshot[] = [
            {
              windowId: 1,
              focused: true,
              pinnedTabs: [],
              groups: [
                {
                  nodeId: 'g-1',
                  kind: 'group',
                  chromeGroupId: 5,
                  title: 'Work',
                  color: 'blue',
                  collapsed: false,
                  shared: false,
                  children: [
                    {
                      nodeId: 'f-1',
                      kind: 'folder',
                      title: 'Docs',
                      collapsed: folderCollapsed,
                      children,
                    },
                  ],
                },
              ],
              ungrouped: [],
            },
          ];
          const persisted = serializeWorkspaceForPersistence(
            preRestart,
            folderCollapsed ? new Set(['f-1']) : new Set(),
            100,
          );
          const liveTabs: ChromeTabSnapshot[] = children.map((c, idx) => ({
            id: 1000 + idx,
            windowId: 42,
            index: idx,
            title: c.title,
            url: c.url,
            pinned: false,
            active: c.active,
            groupId: 99,
            audible: false,
            muted: false,
            discarded: false,
          }));
          const liveGroups: ChromeGroupSnapshot[] = [
            { id: 99, windowId: 42, title: 'Work', color: 'blue', collapsed: false, shared: false },
          ];
          const recovered = recoverWorkspaceAfterRestart({
            persisted,
            liveWindows: [{ windowId: 42, focused: true, tabs: liveTabs, groups: liveGroups }],
          });
          expect(recovered.ambiguous).toBe(false);
          const folder = recovered.windows[0]?.groups[0]?.children[0];
          expect(folder?.kind).toBe('folder');
          if (folder?.kind === 'folder') {
            expect(folder.nodeId).toBe('f-1');
            expect(folder.collapsed).toBe(folderCollapsed);
            expect(folder.children.map((c) => c.nodeId)).toEqual(children.map((c) => c.nodeId));
          }
        },
      ),
      { numRuns: 50 },
    );
  });
});

describe('createWorkspacePersistence', () => {
  it('saves/loads latest snapshot, caps recovery snapshots at 10, deletes, and survives corrupt records', async () => {
    const driver = createMemoryDriver();
    const persistence = createWorkspacePersistence(driver);

    const sampleSnap: PersistedWorkspaceSnapshot = {
      version: 1,
      savedAt: 100,
      windows: [],
      collapsedNodeIds: [],
    };
    await persistence.saveLatest(sampleSnap);
    expect(await persistence.loadLatest()).toEqual(sampleSnap);

    // Corrupt latest record returns null safely without throwing
    driver.rawLatest = { bad: 'data' };
    expect(await persistence.loadLatest()).toBeNull();

    for (let i = 1; i <= MAX_RECOVERY_SNAPSHOTS + 2; i++) {
      await persistence.saveRecoverySnapshot({
        meta: {
          id: `snap-${i}`,
          createdAt: i,
          reason: 'ambiguous_restart',
          windowCount: 1,
          tabCount: i,
          folderCount: 0,
        },
        snapshot: { ...sampleSnap, savedAt: i },
      });
    }

    const metas = await persistence.listRecoveryMetas();
    expect(metas).toHaveLength(MAX_RECOVERY_SNAPSHOTS);
    expect(metas.some((m) => m.id === 'snap-1')).toBe(false);
    expect(metas.some((m) => m.id === 'snap-2')).toBe(false);
    expect(metas[0]?.id).toBe(`snap-${MAX_RECOVERY_SNAPSHOTS + 2}`);

    const afterDelete = await persistence.deleteRecoverySnapshot(`snap-${MAX_RECOVERY_SNAPSHOTS + 2}`);
    expect(afterDelete).toHaveLength(MAX_RECOVERY_SNAPSHOTS - 1);
  });

  it('uses driver.getRecoveryById when available and retries rejected/terminated openDB promises', async () => {
    let listCalls = 0;
    let byIdCalls = 0;
    const entry: StoredRecoverySnapshot = {
      meta: {
        id: 'snap-direct',
        createdAt: 10,
        reason: 'ambiguous_restart',
        windowCount: 1,
        tabCount: 0,
        folderCount: 0,
      },
      snapshot: { version: 1, savedAt: 10, windows: [], collapsedNodeIds: [] },
    };
    const driver = createMemoryDriver();
    const origList = driver.listRecovery;
    driver.listRecovery = async () => {
      listCalls += 1;
      return origList();
    };
    (driver as WorkspacePersistenceDriver & { getRecoveryById?: (id: string) => Promise<unknown> }).getRecoveryById =
      async (id) => {
        byIdCalls += 1;
        return id === 'snap-direct' ? entry : undefined;
      };

    const persistence = createWorkspacePersistence(driver);
    const loaded = await persistence.getRecoverySnapshot('snap-direct');
    expect(loaded).toEqual(entry);
    expect(byIdCalls).toBe(1);
    expect(listCalls).toBe(0);

    // Retry after rejected openDB and reset after terminated()
    const savedIndexedDb = globalThis.indexedDB;
    (globalThis as unknown as { indexedDB: unknown }).indexedDB = {};
    let attempts = 0;
    let onTerminated: (() => void) | undefined;
    const fakeOpenDb = async (_name: string, _version: number, opts?: { terminated?: () => void }) => {
      attempts += 1;
      if (attempts === 1) throw new Error('transient open failure');
      onTerminated = opts?.terminated;
      return {
        get: async () => entry.snapshot,
        put: async () => {},
        getAll: async () => [],
        delete: async () => {},
      };
    };
    try {
      const idbPersistence = (createIdbWorkspacePersistence as unknown as (fn: typeof fakeOpenDb) => ReturnType<typeof createIdbWorkspacePersistence>)(fakeOpenDb);
      expect(await idbPersistence.loadLatest()).toBeNull();
      expect(await idbPersistence.loadLatest()).toEqual(entry.snapshot);
      expect(attempts).toBe(2);

      onTerminated?.();
      expect(await idbPersistence.loadLatest()).toEqual(entry.snapshot);
      expect(attempts).toBe(3);
    } finally {
      (globalThis as unknown as { indexedDB: unknown }).indexedDB = savedIndexedDb;
    }
  });

  it('evicts ambiguous_restart snapshots separately so they never evict manual or imported user snapshots', async () => {
    const driver = createMemoryDriver();
    const persistence = createWorkspacePersistence(driver);
    const snap: PersistedWorkspaceSnapshot = { version: 1, savedAt: 1, windows: [], collapsedNodeIds: [] };

    await persistence.saveRecoverySnapshot({
      meta: { id: 'user-manual', createdAt: 1, reason: 'manual', label: 'My Backup', windowCount: 1, tabCount: 1, folderCount: 0 },
      snapshot: snap,
    });
    await persistence.saveRecoverySnapshot({
      meta: { id: 'user-import', createdAt: 2, reason: 'imported', label: 'Imported', windowCount: 1, tabCount: 1, folderCount: 0 },
      snapshot: snap,
    });

    for (let i = 1; i <= 12; i++) {
      await persistence.saveRecoverySnapshot({
        meta: { id: `auto-${i}`, createdAt: 100 + i, reason: 'ambiguous_restart', windowCount: 1, tabCount: 1, folderCount: 0 },
        snapshot: { ...snap, savedAt: 100 + i },
      });
    }

    const metas = await persistence.listRecoveryMetas();
    expect(metas.some((m) => m.id === 'user-manual')).toBe(true);
    expect(metas.some((m) => m.id === 'user-import')).toBe(true);
    expect(metas.filter((m) => m.reason === 'ambiguous_restart')).toHaveLength(MAX_RECOVERY_SNAPSHOTS);
    expect(metas.some((m) => m.id === 'auto-1')).toBe(false);
    expect(metas.some((m) => m.id === 'auto-2')).toBe(false);
  });
});
