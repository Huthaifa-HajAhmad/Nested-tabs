import { describe, expect, it } from 'vitest';
import type { PersistedNodeRecord, PersistedWindowRecord } from '../../src/core/recovery';
import type { RecoverySnapshotMeta } from '../../src/core/types';
import {
  createFakeBrowser,
  createMemoryDriver,
  outline,
  startController,
} from './helpers/fake-browser';

const tab = (url: string, children: PersistedNodeRecord[] = []): PersistedNodeRecord => ({
  nodeId: `saved-${url}`,
  kind: 'tab',
  normalizedUrl: url,
  rawUrl: url,
  title: url,
  collapsed: false,
  children,
});
const folder = (title: string, children: PersistedNodeRecord[]): PersistedNodeRecord => ({
  nodeId: `saved-${title}`,
  kind: 'folder',
  title,
  collapsed: true,
  children,
});

const FIRST_WINDOW: PersistedWindowRecord = {
  pinnedUrls: ['https://mail.test/'],
  groups: [
    {
      nodeId: 'saved-research',
      title: 'Research',
      color: 'cyan',
      collapsed: true,
      shared: false,
      children: [
        folder('Papers', [tab('https://paper.test/1', [tab('https://paper.test/2')])]),
        tab('https://paper.test/3'),
      ],
    },
  ],
  ungrouped: [folder('Later', [tab('https://later.test/')])],
};
const SECOND_WINDOW: PersistedWindowRecord = {
  pinnedUrls: [],
  groups: [],
  ungrouped: [tab('https://second.test/')],
};

async function setup(
  windows: PersistedWindowRecord[],
  reason: RecoverySnapshotMeta['reason'] = 'manual',
) {
  const browser = createFakeBrowser();
  browser.addTab({ id: 1, url: 'https://open.test/', active: true });
  const memory = createMemoryDriver();
  await memory.driver.putRecovery({
    meta: { id: 'saved', createdAt: 1, reason, windowCount: 1, tabCount: 1, folderCount: 0 },
    snapshot: { version: 1, savedAt: 1, collapsedNodeIds: [], windows },
  });
  const controller = await startController(browser, memory);
  const restore = (mode?: 'all' | 'missing') =>
    controller.executeCommand({
      type: 'restoreRecoverySnapshot',
      snapshotId: 'saved',
      ...(mode ? { mode } : {}),
    });
  const restoredWindows = () => controller.getState().windows.filter((w) => w.windowId !== 1);
  return { browser, memory, controller, restore, restoredWindows };
}

describe('restoring a snapshot', () => {
  it('opens each saved window again with its pins, groups, colors and folders', async () => {
    const { browser, controller, restore, restoredWindows } = await setup([
      FIRST_WINDOW,
      SECOND_WINDOW,
    ]);

    expect(await restore()).toMatchObject({ ok: true, affectedCount: 6 });

    const [first, second] = restoredWindows();
    expect(first!.pinnedTabs.map((t) => t.url)).toEqual(['https://mail.test/']);
    expect(first!.groups).toMatchObject([{ title: 'Research', color: 'cyan', collapsed: true }]);
    expect(outline(first!.groups[0]!.children)).toEqual([
      'Papers/[https://paper.test/1[https://paper.test/2]]',
      'https://paper.test/3',
    ]);
    expect(first!.groups[0]!.children[0]!.collapsed).toBe(true);
    expect(outline(first!.ungrouped)).toEqual(['Later/[https://later.test/]']);
    expect(outline(second!.ungrouped)).toEqual(['https://second.test/']);
    expect(browser.tabs.some((t) => t.url === 'chrome://newtab/')).toBe(false);
    // The window the user works in stays as it was.
    const own = controller.getState().windows.find((w) => w.windowId === 1)!;
    expect(own.focused).toBe(true);
    expect(outline(own.ungrouped)).toEqual(['https://open.test/']);
  });

  it('opens only tabs that are not open yet in "missing" mode', async () => {
    const { browser, restore, restoredWindows } = await setup([FIRST_WINDOW, SECOND_WINDOW]);
    browser.addTab({ id: 2, url: 'https://second.test/' });
    browser.addTab({ id: 3, url: 'https://paper.test/1' });

    expect(await restore('missing')).toMatchObject({ ok: true, affectedCount: 4 });

    expect(restoredWindows()).toHaveLength(1);
    expect(outline(restoredWindows()[0]!.groups[0]!.children)).toEqual([
      'Papers/[https://paper.test/2]',
      'https://paper.test/3',
    ]);
  });

  it('skips pages that must not be opened, keeps their children and keeps the snapshot', async () => {
    const unsafe = {
      ...SECOND_WINDOW,
      ungrouped: [tab('javascript:alert(1)', [tab('https://child.test/')]), tab('file:///c:/x')],
    };
    const { browser, memory, restore, restoredWindows } = await setup(
      [unsafe],
      'ambiguous_restart',
    );

    expect((await restore()).ok).toBe(true);

    expect(outline(restoredWindows()[0]!.ungrouped)).toEqual(['https://child.test/']);
    expect(browser.tabs.some((t) => /^(javascript|file):/.test(t.url))).toBe(false);
    expect(memory.recovery.has('saved')).toBe(true);
  });

  it('removes a restart snapshot after a full restore but keeps a manual one', async () => {
    const restart = await setup([SECOND_WINDOW], 'ambiguous_restart');
    await restart.restore();
    expect(restart.memory.recovery.has('saved')).toBe(false);

    const manual = await setup([SECOND_WINDOW], 'manual');
    await manual.restore();
    expect(manual.memory.recovery.has('saved')).toBe(true);
  });

  it('reports a partial restore, keeps the snapshot and the tabs that did open', async () => {
    const { browser, memory, restore, restoredWindows } = await setup(
      [FIRST_WINDOW],
      'ambiguous_restart',
    );
    browser.failingUrls.add('https://paper.test/1');

    expect(await restore()).toMatchObject({
      ok: false,
      error: { code: 'PARTIAL_RESTORE_FAILED' },
    });

    expect(outline(restoredWindows()[0]!.groups[0]!.children)).toEqual([
      'Papers/[https://paper.test/2]',
      'https://paper.test/3',
    ]);
    expect(memory.recovery.has('saved')).toBe(true);
  });

  it.each(['groupTabs', 'updateTabGroupMeta'] as const)(
    'keeps the snapshot and reports it when %s fails',
    async (method) => {
      const { browser, memory, restore } = await setup([FIRST_WINDOW], 'ambiguous_restart');
      browser.adapter[method] = async () => {
        throw new Error('Browser refused.');
      };

      expect(await restore()).toMatchObject({
        ok: false,
        error: { code: 'PARTIAL_RESTORE_FAILED' },
      });
      expect(memory.recovery.has('saved')).toBe(true);
    },
  );

  it('leaves no empty window behind when no tab can be opened', async () => {
    const { browser, restore } = await setup([SECOND_WINDOW]);
    browser.failingUrls.add('https://second.test/');

    expect(await restore()).toMatchObject({ ok: false, error: { code: 'RESTORE_FAILED' } });
    expect(browser.windows.map((w) => w.id)).toEqual([1]);
  });

  it('tells how many tabs each choice would open before anything happens', async () => {
    const { browser, controller } = await setup([
      FIRST_WINDOW,
      { ...SECOND_WINDOW, ungrouped: [tab('https://open.test/'), tab('file:///c:/x')] },
    ]);
    const before = browser.mutations.length;

    const res = await controller.executeCommand({
      type: 'previewSnapshotRestore',
      snapshotId: 'saved',
    });

    expect(res).toMatchObject({
      ok: true,
      restorePreview: {
        allTabs: 6,
        allWindows: 2,
        missingTabs: 5,
        missingWindows: 1,
        blockedTabs: 1,
      },
    });
    expect(browser.mutations).toHaveLength(before);
  });
});
