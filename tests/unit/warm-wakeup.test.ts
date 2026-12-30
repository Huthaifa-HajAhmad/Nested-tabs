import { describe, expect, it } from 'vitest';
import {
  createFakeBrowser,
  createMemoryDriver,
  outline,
  settleEvents,
  startController,
} from './helpers/fake-browser';

/** The browser stops an idle extension. Changes made meanwhile are seen at the next start. */
describe('waking up after the browser stopped the extension', () => {
  it('keeps folders of groups and loose tabs that moved to other windows meanwhile', async () => {
    const browser = createFakeBrowser();
    browser.addGroup(10, 'Work', 1);
    browser.addTab({ id: 1, windowId: 1, url: 'https://work.test/', groupId: 10, active: true });
    browser.addGroup(11, 'Home', 1);
    browser.addTab({ id: 2, windowId: 1, url: 'https://home.test/', groupId: 11 });
    browser.addTab({ id: 3, windowId: 1, url: 'https://loose.test/' });
    browser.addTab({ id: 4, windowId: 2, url: 'https://other.test/', active: true });
    const memory = createMemoryDriver();
    const first = await startController(browser, memory);
    const [win] = first.getState().windows;
    const addFolder = async (title: string, parentId: string | null, childId: string) => {
      await first.executeCommand({ type: 'createFolder', windowId: 1, parentId, title });
      const { groups, ungrouped } = first.getState().windows[0]!;
      const folder = [...groups.flatMap((g) => g.children), ...ungrouped].find(
        (n) => n.title === title,
      )!;
      await first.executeCommand({
        type: 'moveNodeToParent',
        nodeId: childId,
        targetParentId: folder.nodeId,
      });
    };
    await addFolder('Specs', win!.groups[0]!.nodeId, win!.groups[0]!.children[0]!.nodeId);
    await addFolder('Bills', win!.groups[1]!.nodeId, win!.groups[1]!.children[0]!.nodeId);
    await addFolder('Later', null, win!.ungrouped[0]!.nodeId);
    await settleEvents(first);

    browser.groups.find((g) => g.id === 10)!.windowId = 2;
    browser.tabs.find((t) => t.id === 1)!.windowId = 2;
    const second = await startController(browser, memory);

    const trees = second.getState().windows.map((w) => ({
      groups: w.groups.map((g) => outline(g.children)),
      ungrouped: outline(w.ungrouped),
    }));
    expect(trees).toEqual([
      { groups: [['Bills/[https://home.test/]']], ungrouped: ['Later/[https://loose.test/]'] },
      { groups: [['Specs/[https://work.test/]']], ungrouped: ['https://other.test/'] },
    ]);
  });
});
