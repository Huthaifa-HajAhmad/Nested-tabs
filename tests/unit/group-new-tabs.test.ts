import { describe, expect, it } from 'vitest';
import {
  createFakeBrowser,
  createMemoryDriver,
  settleEvents,
  startController,
} from './helpers/fake-browser';

async function setup(groupNewTabs: boolean) {
  const browser = createFakeBrowser();
  browser.addGroup(10, 'Work');
  browser.addTab({ id: 1, url: 'https://work.test/', groupId: 10, active: true });
  browser.addTab({ id: 2, url: 'https://loose.test/' });
  const controller = await startController(browser, createMemoryDriver());
  await controller.executeCommand({
    type: 'updatePreferences',
    patch: { behavior: { groupNewTabs } },
  });
  const openTab = async (seed: { pinned?: boolean; splitViewId?: number } = {}) => {
    const tab = browser.addTab({ id: 3, url: 'https://new.test/', ...seed });
    await settleEvents(controller);
    return tab;
  };
  return { browser, controller, openTab };
}

describe('always group new tabs', () => {
  it('puts a new tab into the group used last and leaves older loose tabs alone', async () => {
    const { browser, openTab } = await setup(true);
    expect((await openTab()).groupId).toBe(10);
    expect(browser.tabs.find((t) => t.id === 2)!.groupId).toBe(-1);
  });

  it('does nothing while the setting is off', async () => {
    const { openTab } = await setup(false);
    expect((await openTab()).groupId).toBe(-1);
  });

  it('leaves a new pinned tab pinned', async () => {
    const { openTab } = await setup(true);
    expect((await openTab({ pinned: true })).groupId).toBe(-1);
  });

  it('leaves a new tab in a split view alone', async () => {
    const { openTab } = await setup(true);
    expect((await openTab({ splitViewId: 7 })).groupId).toBe(-1);
  });

  it('does not treat a tab whose ID the browser replaced as new', async () => {
    const { browser, controller } = await setup(true);
    const loose = browser.tabs.find((t) => t.id === 2)!;
    loose.id = 99;
    controller.handleExternalEvent({ type: 'tabs.replaced', addedTabId: 99, removedTabId: 2 });
    await settleEvents(controller);
    expect(loose.groupId).toBe(-1);
  });

  it('does not add tabs to a shared group', async () => {
    const { browser, openTab } = await setup(true);
    browser.groups[0]!.shared = true;
    expect((await openTab()).groupId).toBe(-1);
  });

  it('keeps a new tab loose when the user last used a loose tab', async () => {
    const { browser, controller, openTab } = await setup(true);
    await browser.adapter.activateTab(2, 1);
    controller.handleExternalEvent({ type: 'tabs.activated', windowId: 1 });
    await settleEvents(controller);
    expect((await openTab()).groupId).toBe(-1);
  });
});
