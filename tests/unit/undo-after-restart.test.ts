import { describe, expect, it } from 'vitest';
import { mapCheckpointWindows, remapCheckpointWindows } from '../../src/core/undo';
import { ungroupedSectionNodeId } from '../../src/core/url-policy';
import {
  createFakeBrowser,
  createMemoryDriver,
  outline,
  settleEvents,
  startController,
} from './helpers/fake-browser';

async function browserWithFolderInFirstWindow() {
  const browser = createFakeBrowser();
  const memory = createMemoryDriver();
  browser.addTab({ id: 1, windowId: 1, url: 'https://a.test/', active: true });
  browser.addTab({ id: 2, windowId: 1, url: 'https://b.test/' });
  browser.addTab({ id: 3, windowId: 2, url: 'https://c.test/', active: true });
  browser.addTab({ id: 4, windowId: 2, url: 'https://d.test/' });
  const controller = await startController(browser, memory);
  const nodeOf = (url: string) =>
    controller
      .getState()
      .windows.flatMap((w) => w.ungrouped)
      .find((n) => n.kind === 'tab' && n.url === url)!.nodeId;
  await controller.executeCommand({
    type: 'moveNodeToParent',
    nodeId: nodeOf('https://d.test/'),
    targetParentId: nodeOf('https://c.test/'),
  });
  await controller.executeCommand({
    type: 'moveNodeToParent',
    nodeId: nodeOf('https://b.test/'),
    targetParentId: nodeOf('https://a.test/'),
  });
  return { browser, memory, controller };
}

describe('undo after a browser restart', () => {
  it('undoes and redoes the last change in the reopened windows and keeps the rest', async () => {
    const { browser, memory, controller } = await browserWithFolderInFirstWindow();
    await settleEvents(controller);

    const closed = [browser.closeWindow(1), browser.closeWindow(2)];
    browser.session.clear();
    closed.forEach((w) => browser.reopenWindow(w));
    const restarted = await startController(browser, memory);
    const trees = () => restarted.getState().windows.map((w) => outline(w.ungrouped));
    expect(trees()).toEqual([
      ['https://a.test/[https://b.test/]'],
      ['https://c.test/[https://d.test/]'],
    ]);

    expect((await restarted.executeCommand({ type: 'undo' })).ok).toBe(true);
    expect(trees()).toEqual([
      ['https://a.test/', 'https://b.test/'],
      ['https://c.test/[https://d.test/]'],
    ]);

    expect((await restarted.executeCommand({ type: 'redo' })).ok).toBe(true);
    expect(trees()).toEqual([
      ['https://a.test/[https://b.test/]'],
      ['https://c.test/[https://d.test/]'],
    ]);
  });

  it("does not mix up windows when the browser gives them each other's old IDs", async () => {
    const { browser, memory, controller } = await browserWithFolderInFirstWindow();
    await settleEvents(controller);
    const [one, two] = [browser.closeWindow(1), browser.closeWindow(2)];
    browser.session.clear();
    browser.reopenWindow(one, 2);
    browser.reopenWindow(two, 1);
    const restarted = await startController(browser, memory);
    browser.mutations.length = 0;

    expect((await restarted.executeCommand({ type: 'undo' })).ok).toBe(true);

    expect(browser.mutations).not.toContain('moveTabsToWindow');
    const treeOf = (id: number) =>
      outline(restarted.getState().windows.find((w) => w.windowId === id)!.ungrouped);
    expect(treeOf(2)).toEqual(['https://a.test/', 'https://b.test/']);
    expect(treeOf(1)).toEqual(['https://c.test/[https://d.test/]']);
  });

  it('ignores a closed window whose old ID now belongs to another window', async () => {
    const { browser, memory, controller } = await browserWithFolderInFirstWindow();
    await settleEvents(controller);
    browser.closeWindow(1);
    const two = browser.closeWindow(2);
    browser.session.clear();
    browser.reopenWindow(two, 1);
    const restarted = await startController(browser, memory);

    await restarted.executeCommand({ type: 'undo' });

    expect(outline(restarted.getState().windows[0]!.ungrouped)).toEqual([
      'https://c.test/[https://d.test/]',
    ]);
  });

  it.each([
    ['in the same session', false],
    ['after a restart that reuses the window ID', true],
  ])(
    'does not touch the window that received a tab of a closed window %s',
    async (_n, restarts) => {
      const { browser, memory, controller } = await browserWithFolderInFirstWindow();
      await browser.adapter.moveTabsToWindow!([1], 2);
      browser.closeWindow(1);
      await settleEvents(controller);
      let current = controller;
      if (restarts) {
        const two = browser.closeWindow(2);
        browser.session.clear();
        browser.reopenWindow(two, 1);
        current = await startController(browser, memory);
      }

      await current.executeCommand({ type: 'undo' });

      expect(outline(current.getState().windows[0]!.ungrouped)).toContain(
        'https://c.test/[https://d.test/]',
      );
    },
  );

  it('keeps the structure of a window that was opened after the undone change', async () => {
    const { browser, controller } = await browserWithFolderInFirstWindow();
    browser.addTab({ id: 5, windowId: 3, url: 'https://e.test/', active: true });
    browser.addTab({ id: 6, windowId: 3, url: 'https://f.test/', openerTabId: 5 });
    controller.handleExternalEvent({ type: 'windows.changed' });
    await controller.flushPendingReconcile();

    await controller.executeCommand({ type: 'undo' });

    const third = controller.getState().windows.find((w) => w.windowId === 3)!;
    expect(outline(third.ungrouped)).toEqual(['https://e.test/[https://f.test/]']);
  });
});

describe('finding the saved windows again', () => {
  const win = (windowId: number, ids: string[]) => ({
    windowId,
    groups: [],
    ungrouped: ids.map((nodeId) => ({
      nodeId,
      kind: 'tab' as const,
      title: nodeId,
      collapsed: false,
      children: [],
    })),
  });

  const soloGroup = {
    nodeId: 'solo-group',
    chromeGroupId: 5,
    title: 'Solo',
    color: 'blue' as const,
    collapsed: false,
    children: win(1, ['a']).ungrouped,
  };

  it('gives a live window to the saved window that is most completely in it', () => {
    const saved = { windows: [win(1, ['a', 'b']), win(2, ['c', 'd'])], collapsedNodeIds: [] };
    const mapped = mapCheckpointWindows([saved, saved], [win(1, ['a', 'c', 'd'])]);
    expect([...mapped]).toEqual([[2, 1]]);
  });

  it.each([
    ['nothing else changed', ['a', 'c', 'd', 'e']],
    ['one of its other tabs was closed', ['a', 'c', 'd']],
  ])('does not let a one-tab window take the window its tab moved to when %s', (_n, live) => {
    const saved = { windows: [win(1, ['a']), win(2, ['c', 'd', 'e'])], collapsedNodeIds: [] };
    expect([...mapCheckpointWindows([saved, saved], [win(9, live)])]).toEqual([[2, 9]]);
  });

  const soloFolder = {
    nodeId: 'solo-folder',
    kind: 'folder' as const,
    title: 'Solo',
    collapsed: false,
    children: win(1, ['a']).ungrouped,
  };

  it.each([
    ['groups', { groups: [soloGroup] }],
    ['folders', { groups: [{ ...soloGroup, children: [soloFolder] }] }],
  ])('counts tabs, not the %s around them', (_n, structure) => {
    const solo = { ...win(1, []), ...structure };
    const saved = { windows: [solo, win(2, ['c', 'd', 'e'])], collapsedNodeIds: [] };
    const merged = { ...win(9, ['c', 'd']), ...structure };
    expect([...mapCheckpointWindows([saved, saved], [merged])]).toEqual([[2, 9]]);
  });

  it('drops the collapsed state of the loose tabs of a closed window', () => {
    const saved = {
      windows: [win(1, ['a']), win(2, ['c'])],
      collapsedNodeIds: [ungroupedSectionNodeId(1), ungroupedSectionNodeId(2), 'folder'],
    };
    expect(remapCheckpointWindows(saved, new Map([[2, 1]])).collapsedNodeIds).toEqual([
      ungroupedSectionNodeId(1),
      'folder',
    ]);
    expect(remapCheckpointWindows(saved, new Map([[2, 5]])).collapsedNodeIds).toEqual([
      ungroupedSectionNodeId(5),
      'folder',
    ]);
  });
});
