import { describe, expect, it } from 'vitest';
import {
  createFakeBrowser,
  createMemoryDriver,
  outline,
  settleEvents,
  startController,
} from './helpers/fake-browser';

async function setup() {
  const browser = createFakeBrowser();
  browser.addGroup(10, 'Dev');
  browser.addTab({ id: 1, url: 'https://dev.test/', groupId: 10, active: true });
  const controller = await startController(browser, createMemoryDriver());
  await controller.executeCommand({
    type: 'addGroupingRule',
    pattern: 'docs.rs/*',
    groupTitle: 'Dev',
    folderTitle: 'Rust',
    color: 'blue',
  });
  const group = () => controller.getState().windows[0]!.groups[0]!;
  return { browser, controller, group };
}

describe('rules that name a folder', () => {
  it('Smart Auto creates the folder when the group does not have it yet', async () => {
    const { browser, controller, group } = await setup();
    await controller.executeCommand({
      type: 'updatePreferences',
      patch: { grouping: { mode: 'auto' } },
    });

    browser.addTab({ id: 2, url: 'https://docs.rs/serde' });
    await settleEvents(controller);
    await settleEvents(controller);

    expect(outline(group().children)).toEqual([
      'https://dev.test/',
      'Rust/[https://docs.rs/serde]',
    ]);
  });

  it('uses a folder with that name even when it is inside another folder', async () => {
    const { browser, controller, group } = await setup();
    const addFolder = (title: string, parentId: string) =>
      controller.executeCommand({ type: 'createFolder', windowId: 1, parentId, title });
    await addFolder('Languages', group().nodeId);
    await addFolder('Rust', group().children.find((n) => n.title === 'Languages')!.nodeId);

    browser.addTab({ id: 2, url: 'https://docs.rs/serde' });
    await settleEvents(controller);
    await controller.executeCommand({ type: 'applyGroupingRules' });

    expect(outline(group().children)).toEqual([
      'https://dev.test/',
      'Languages/[Rust/[https://docs.rs/serde]]',
    ]);
  });
});
