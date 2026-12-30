import { describe, expect, it } from 'vitest';
import { LOCAL_AFFINITY_KEY } from '../../src/core/protocol';
import {
  createFakeBrowser,
  createMemoryDriver,
  outline,
  settleEvents,
  startController,
} from './helpers/fake-browser';

/** Window 1 has the group "Work" with one tab, window 2 has the group "Home". */
async function setup() {
  const browser = createFakeBrowser();
  browser.addGroup(10, 'Work', 1);
  browser.addTab({ id: 1, windowId: 1, url: 'https://github.com/acme/app/pull/1', groupId: 10 });
  browser.addGroup(20, 'Home', 2);
  browser.addTab({ id: 3, windowId: 2, url: 'https://home.test/', groupId: 20, active: true });
  browser.addTab({ id: 2, windowId: 1, url: 'https://keep.test/', active: true });
  const controller = await startController(browser, createMemoryDriver());
  const windowState = (id: number) => controller.getState().windows.find((w) => w.windowId === id)!;
  const movedNodeId = windowState(1).groups[0]!.children[0]!.nodeId;
  const moveTo = (targetParentId: string | null) =>
    controller.executeCommand({
      type: 'moveNodeAcrossWindows',
      nodeId: movedNodeId,
      targetWindowId: 2,
      targetParentId,
    });
  return { browser, controller, windowState, movedNodeId, moveTo };
}

describe('moving a tab to another window', () => {
  it('locks a tab that the user moved out of its group', async () => {
    const { controller, movedNodeId, moveTo } = await setup();
    expect((await moveTo(null)).ok).toBe(true);
    expect(controller.getState().lockedTabNodeIds).toContain(movedNodeId);
  });

  it('unlocks a tab that the user moved into a group and learns from the move', async () => {
    const { browser, controller, windowState, movedNodeId, moveTo } = await setup();
    await controller.executeCommand({
      type: 'toggleTabManualLock',
      nodeId: movedNodeId,
      locked: true,
    });

    expect((await moveTo(windowState(2).groups[0]!.nodeId)).ok).toBe(true);

    expect(controller.getState().lockedTabNodeIds ?? []).not.toContain(movedNodeId);
    expect(browser.local.get(LOCAL_AFFINITY_KEY)).toMatchObject([{ groupTitle: 'Home' }]);
  });

  it('keeps no suggestion that points at the window the tab has left', async () => {
    const { browser, controller, windowState } = await setup();
    browser.addTab({ id: 4, windowId: 1, url: 'https://github.com/acme/app/pull/2' });
    await settleEvents(controller);
    const suggestion = controller.getState().suggestions!.find((s) => s.tabId === 4)!;
    expect(suggestion.windowId).toBe(1);

    await controller.executeCommand({
      type: 'moveNodeAcrossWindows',
      nodeId: suggestion.tabNodeId,
      targetWindowId: 2,
      targetParentId: windowState(2).groups[0]!.nodeId,
    });

    expect(controller.getState().suggestions!.some((s) => s.tabId === 4)).toBe(false);
  });

  it('brings back the source group when the browser refuses the target group', async () => {
    const { browser, windowState, moveTo } = await setup();
    const { groupTabs } = browser.adapter;
    browser.adapter.groupTabs = async (tabIds, groupId) => {
      if (groupId === 20) throw new Error('Tabs cannot be edited right now.');
      return groupTabs!(tabIds, groupId);
    };

    expect((await moveTo(windowState(2).groups[0]!.nodeId)).ok).toBe(false);

    const [group] = windowState(1).groups;
    expect(group).toMatchObject({ title: 'Work', color: 'blue' });
    expect(outline(group!.children)).toEqual(['https://github.com/acme/app/pull/1']);
  });

  it('gives a group that Undo creates again its own ID', async () => {
    const { browser, controller, windowState } = await setup();
    browser.addTab({ id: 5, windowId: 1, url: 'https://second.test/', groupId: 10 });
    await settleEvents(controller);
    await controller.executeCommand({
      type: 'createFolder',
      windowId: 1,
      parentId: windowState(1).groups[0]!.nodeId,
      title: 'Specs',
    });
    // The user drags the whole group to window 2, then a new tab joins it there.
    const group = browser.groups.find((g) => g.id === 10)!;
    for (const tab of browser.tabs.filter((t) => t.groupId === 10)) tab.windowId = 2;
    group.windowId = 2;
    browser.addTab({ id: 6, windowId: 2, url: 'https://new.test/', groupId: 10 });
    await settleEvents(controller);

    await controller.executeCommand({ type: 'undo' });

    const ids = controller.getState().windows.flatMap((w) => w.groups.map((g) => g.nodeId));
    expect(new Set(ids).size).toBe(ids.length);
    expect(windowState(1).groups).toHaveLength(1);
  });
});
