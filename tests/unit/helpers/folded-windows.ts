import { expect } from 'vitest';
import {
  createFakeBrowser,
  createMemoryDriver,
  outline,
  settleEvents,
  startController,
  type FakeBrowser,
} from './fake-browser';

/** Window `id` holds a group with tab 1, a folder with tab 2, and an ungrouped tab 3. */
export function seedWindow(browser: FakeBrowser, id: number, name: string) {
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

export async function foldSecondTab(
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

export const treeOf = (
  controller: Awaited<ReturnType<typeof startController>>,
  windowId: number,
) => {
  const win = controller.getState().windows.find((w) => w.windowId === windowId)!;
  return [...win.groups.flatMap((g) => outline(g.children)), ...outline(win.ungrouped)].sort();
};
export const expectedTree = (name: string) => [
  `Later/[https://${name}.test/2]`,
  `https://${name}.test/1`,
  `https://${name}.test/3`,
];

export async function twoFoldedWindows() {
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
