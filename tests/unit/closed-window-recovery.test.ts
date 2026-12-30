import { describe, expect, it } from 'vitest';
import {
  createFakeBrowser,
  createMemoryDriver,
  outline,
  settleEvents,
  startController,
  type FakeBrowser,
} from './helpers/fake-browser';

/** Window `id` holds a group with tab 1, a folder with tab 2, and an ungrouped tab 3. */
function seedWindow(browser: FakeBrowser, id: number, name: string) {
  browser.addGroup(id * 10, `Group ${name}`, id);
  for (const n of [1, 2]) {
    browser.addTab({
      id: id * 100 + n,
      windowId: id,
      groupId: id * 10,
      url: `https://${name}.test/${n}`,
      active: n === 1,
    });
  }
  browser.addTab({ id: id * 100 + 3, windowId: id, url: `https://${name}.test/3` });
}

async function foldSecondTab(
  controller: Awaited<ReturnType<typeof startController>>,
  windowId: number,
) {
  const group = controller.getState().windows.find((w) => w.windowId === windowId)!.groups[0]!;
  const created = await controller.executeCommand({
    type: 'createFolder',
    windowId,
    parentId: group.nodeId,
    title: 'Later',
  });
  expect(created.ok).toBe(true);
  const refreshed = controller.getState().windows.find((w) => w.windowId === windowId)!.groups[0]!;
  await controller.executeCommand({
    type: 'moveNodeToParent',
    nodeId: refreshed.children.find((n) => n.kind === 'tab' && n.url.endsWith('/2'))!.nodeId,
    targetParentId: refreshed.children.find((n) => n.kind === 'folder')!.nodeId,
  });
}

const treeOf = (controller: Awaited<ReturnType<typeof startController>>, windowId: number) => {
  const win = controller.getState().windows.find((w) => w.windowId === windowId)!;
  return [...win.groups.flatMap((g) => outline(g.children)), ...outline(win.ungrouped)].sort();
};
const expectedTree = (name: string) => [
  `Later/[https://${name}.test/2]`,
  `https://${name}.test/1`,
  `https://${name}.test/3`,
];

async function twoFoldedWindows() {
  const browser = createFakeBrowser();
  const memory = createMemoryDriver();
  seedWindow(browser, 1, 'one');
  seedWindow(browser, 2, 'two');
  const controller = await startController(browser, memory);
  await foldSecondTab(controller, 1);
  await foldSecondTab(controller, 2);
  await settleEvents(controller);
  return { browser, memory, controller };
}

describe('windows that come back later', () => {
  it('restores folders of a window the browser reopens after the worker started', async () => {
    const { browser, memory } = await twoFoldedWindows();
    const [one, two] = [browser.closeWindow(1), browser.closeWindow(2)];
    browser.session.clear();
    const first = browser.reopenWindow(one);
    const restarted = await startController(browser, memory);
    await settleEvents(restarted);
    expect(treeOf(restarted, first)).toEqual(expectedTree('one'));

    const second = browser.reopenWindow(two);
    await settleEvents(restarted);

    expect(treeOf(restarted, second)).toEqual(expectedTree('two'));
    expect(treeOf(restarted, first)).toEqual(expectedTree('one'));
  });

  it('restores folders when a closed window is reopened in the same session', async () => {
    const { browser, controller } = await twoFoldedWindows();
    const closed = browser.closeWindow(2);
    await settleEvents(controller);
    expect(controller.getState().windows).toHaveLength(1);

    const reopened = browser.reopenWindow(closed);
    await settleEvents(controller);

    expect(treeOf(controller, reopened)).toEqual(expectedTree('two'));
  });

  it('restores folders after the last window closed while the worker stayed alive', async () => {
    const { browser, memory, controller } = await twoFoldedWindows();
    const two = browser.closeWindow(2);
    await settleEvents(controller);
    const one = browser.closeWindow(1);
    await settleEvents(controller);
    browser.session.clear();

    const [first, second] = [browser.reopenWindow(one), browser.reopenWindow(two)];
    const restarted = await startController(browser, memory);
    await settleEvents(restarted);

    expect(treeOf(restarted, first)).toEqual(expectedTree('one'));
    expect(treeOf(restarted, second)).toEqual(expectedTree('two'));
  });

  it('does not put old folders into an unrelated window that shares one page', async () => {
    const { browser, controller } = await twoFoldedWindows();
    browser.closeWindow(2);
    await settleEvents(controller);

    browser.addTab({ id: 900, windowId: 9, url: 'https://two.test/1', active: true });
    browser.addTab({ id: 901, windowId: 9, url: 'https://other.test/' });
    await settleEvents(controller);

    expect(treeOf(controller, 9)).toEqual(['https://other.test/', 'https://two.test/1']);
  });

  it('leaves an open window with the same pages alone and waits for the closed one', async () => {
    const { browser, memory, controller } = await twoFoldedWindows();
    seedWindow(browser, 3, 'two');
    await settleEvents(controller);
    const flat = ['https://two.test/1', 'https://two.test/2', 'https://two.test/3'];
    expect(treeOf(controller, 3)).toEqual(flat);

    const closed = browser.closeWindow(2);
    await settleEvents(controller);
    expect(treeOf(controller, 3)).toEqual(flat);

    // The browser stops an idle worker and starts it again later.
    const woken = await startController(browser, memory);
    await settleEvents(woken);
    expect(treeOf(woken, 3)).toEqual(flat);

    const reopened = browser.reopenWindow(closed);
    await settleEvents(woken);
    expect(treeOf(woken, reopened)).toEqual(expectedTree('two'));
  });

  it('leaves an open window with the same pages alone after a browser restart', async () => {
    const { browser, memory, controller } = await twoFoldedWindows();
    seedWindow(browser, 3, 'two');
    await settleEvents(controller);
    const two = browser.closeWindow(2);
    await settleEvents(controller);
    const [one, three] = [browser.closeWindow(1), browser.closeWindow(3)];
    browser.session.clear();
    browser.reopenWindow(one);
    const flat = browser.reopenWindow(three);
    const restarted = await startController(browser, memory);
    await settleEvents(restarted);

    expect(treeOf(restarted, flat)).toEqual([
      'https://two.test/1',
      'https://two.test/2',
      'https://two.test/3',
    ]);
    const reopened = browser.reopenWindow(two);
    await settleEvents(restarted);
    expect(treeOf(restarted, reopened)).toEqual(expectedTree('two'));
  });

  it('keeps working when the browser refuses to store session data', async () => {
    const { browser, memory } = await twoFoldedWindows();
    browser.closeWindow(2);
    browser.adapter.setSessionStorage = async () => {
      throw new Error('SessionQuotaExceeded');
    };

    const woken = await startController(browser, memory);

    expect(treeOf(woken, 1)).toEqual(expectedTree('one'));
  });

  it.each([
    ['never succeeds', () => true],
    ['succeeds only after the window closed', (attempt: number) => attempt === 1],
  ])('protects an open window when saving the session ID %s', async (_n, fails) => {
    const browser = createFakeBrowser();
    const memory = createMemoryDriver();
    const save = browser.adapter.setSessionStorage;
    let attempts = 0;
    browser.adapter.setSessionStorage = async (key, value) => {
      if (key === 'nt_browser_session_v1' && fails(++attempts)) throw new Error('QuotaExceeded');
      await save(key, value);
    };
    seedWindow(browser, 1, 'one');
    seedWindow(browser, 2, 'two');
    seedWindow(browser, 3, 'two');
    const controller = await startController(browser, memory);
    await foldSecondTab(controller, 2);
    const closed = browser.closeWindow(2);
    await settleEvents(controller);

    const first = await startController(browser, memory);
    await settleEvents(first);
    const second = await startController(browser, memory);
    await settleEvents(second);
    expect(treeOf(second, 3)).toEqual([
      'https://two.test/1',
      'https://two.test/2',
      'https://two.test/3',
    ]);

    const reopened = browser.reopenWindow(closed);
    await settleEvents(second);
    expect(treeOf(second, reopened)).toEqual(expectedTree('two'));
  });

  it.each([
    ['the worker was stopped meanwhile', true],
    ['another window closes meanwhile', false],
  ])('restores folders of a window whose tabs load slowly when %s', async (_n, stops) => {
    const { browser, memory, controller } = await twoFoldedWindows();
    browser.addTab({ id: 400, windowId: 4, url: 'https://other.test/', active: true });
    await settleEvents(controller);
    const closed = browser.closeWindow(2);
    await settleEvents(controller);
    const [first, ...late] = closed.tabs
      .filter((t) => t.groupId === -1)
      .concat(closed.tabs.filter((t) => t.groupId !== -1));
    const reopened = browser.reopenWindow({ tabs: [first!], groups: [] });
    await settleEvents(controller);

    let current = controller;
    if (stops) {
      current = await startController(browser, memory);
    } else {
      browser.closeWindow(4);
      await settleEvents(controller);
    }
    browser.addGroup(77, 'Group two', reopened);
    late.forEach((t, i) =>
      browser.addTab({ id: 500 + i, windowId: reopened, groupId: 77, url: t.url }),
    );
    await settleEvents(current);

    expect(treeOf(current, reopened)).toEqual(expectedTree('two'));
  });

  it('remembers a window that closed while the worker was stopped', async () => {
    const { browser, memory } = await twoFoldedWindows();
    const closed = browser.closeWindow(2);
    const woken = await startController(browser, memory);
    await settleEvents(woken);

    const reopened = browser.reopenWindow(closed);
    await settleEvents(woken);

    expect(treeOf(woken, reopened)).toEqual(expectedTree('two'));
  });

  it('does not restore a window whose tabs were moved into another window', async () => {
    const { browser, controller } = await twoFoldedWindows();
    await browser.adapter.moveTabsToWindow!([201, 202, 203], 1);
    await settleEvents(controller);

    expect(controller.getState().windows).toHaveLength(1);
    expect(browser.inWindow(1)).toHaveLength(6);
    const moved = browser.addWindow(50);
    await browser.adapter.moveTabsToWindow!([201, 202, 203], moved);
    await settleEvents(controller);
    expect(treeOf(controller, moved)).toEqual([
      'https://two.test/1',
      'https://two.test/2',
      'https://two.test/3',
    ]);
  });
});

describe('commands that touch one window', () => {
  it('keeps the folders of other windows when a subtree is closed', async () => {
    const { controller } = await twoFoldedWindows();
    const first = controller.getState().windows.find((w) => w.windowId === 1)!;
    const folder = first.groups[0]!.children.find((n) => n.kind === 'folder')!;

    await controller.executeCommand({ type: 'closeSubtree', nodeId: folder.nodeId });

    expect(treeOf(controller, 1)).toEqual(['https://one.test/1', 'https://one.test/3']);
    expect(treeOf(controller, 2)).toEqual(expectedTree('two'));
  });
});
