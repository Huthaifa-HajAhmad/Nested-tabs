import { describe, expect, it, vi } from 'vitest';
import {
  createFakeBrowser,
  createMemoryDriver,
  settleEvents,
  startController,
} from './helpers/fake-browser';
import {
  expectedTree,
  foldSecondTab,
  seedWindow,
  treeOf,
  twoFoldedWindows,
} from './helpers/folded-windows';

const flatTwo = ['https://two.test/1', 'https://two.test/2', 'https://two.test/3'];

describe('records of closed windows', () => {
  it('knows an open window by its group when all its tabs were replaced', async () => {
    const browser = createFakeBrowser();
    const memory = createMemoryDriver();
    const save = browser.adapter.setSessionStorage;
    browser.adapter.setSessionStorage = async (key, value) => {
      if (key === 'nt_browser_session_v1') throw new Error('QuotaExceeded');
      await save(key, value);
    };
    seedWindow(browser, 1, 'two');
    seedWindow(browser, 2, 'two');
    const controller = await startController(browser, memory);
    await foldSecondTab(controller, 2);
    const closed = browser.closeWindow(2);
    await settleEvents(controller);

    // The worker is stopped while new tabs take the place of the old ones in the same group.
    const old = browser.inWindow(1).map((t) => t.id);
    [1, 2, 3].forEach((n) =>
      browser.addTab({ id: 700 + n, windowId: 1, groupId: 10, url: `https://two.test/${n}` }),
    );
    await browser.adapter.closeTabs!(old);
    const woken = await startController(browser, memory);
    await settleEvents(woken);

    expect(treeOf(woken, 1)).toEqual(flatTwo);
    const reopened = browser.reopenWindow(closed);
    await settleEvents(woken);
    expect(treeOf(woken, reopened)).toEqual(expectedTree('two'));
  });

  it('saves windows that did not come back before the main copy forgets them', async () => {
    const { browser, memory } = await twoFoldedWindows();
    const one = browser.closeWindow(1);
    browser.closeWindow(2);
    browser.session.clear();
    browser.reopenWindow(one);
    const putClosed = vi.spyOn(memory.driver, 'putClosedWindows');
    const putLatest = vi.spyOn(memory.driver, 'putLatest');
    await startController(browser, memory);

    const keepsTwo = (records: unknown) => JSON.stringify(records).includes('https://two.test/');
    const saved = putClosed.mock.calls.findIndex(([records]) => keepsTwo(records));
    const forgotten = putLatest.mock.calls.findIndex(([snapshot]) => !keepsTwo(snapshot));
    expect(putClosed.mock.invocationCallOrder[saved]).toBeLessThan(
      putLatest.mock.invocationCallOrder[forgotten]!,
    );
  });

  it('does not put folders of a closed window into a window opened from a snapshot', async () => {
    const browser = createFakeBrowser();
    const memory = createMemoryDriver();
    seedWindow(browser, 1, 'one');
    seedWindow(browser, 3, 'two');
    const controller = await startController(browser, memory);
    await controller.executeCommand({ type: 'createManualSnapshot' });
    const { id } = controller.getState().recoverySnapshots![0]!;
    // Another window with the same pages takes the place of the saved one.
    browser.closeWindow(3);
    seedWindow(browser, 2, 'two');
    await settleEvents(controller);
    await foldSecondTab(controller, 2);
    const closed = browser.closeWindow(2);
    await settleEvents(controller);

    const result = await controller.executeCommand({
      type: 'restoreRecoverySnapshot',
      snapshotId: id,
      mode: 'missing',
    });
    expect(result.ok).toBe(true);
    await settleEvents(controller);
    const restored = browser.windows.find((w) => w.id !== 1)!.id;
    expect(treeOf(controller, restored)).toEqual(flatTwo);

    const reopened = browser.reopenWindow(closed);
    await settleEvents(controller);
    expect(treeOf(controller, reopened)).toEqual(expectedTree('two'));
  });

  it('writes nothing after a restart when no window was closed', async () => {
    const { browser, memory } = await twoFoldedWindows();
    const [one, two] = [browser.closeWindow(1), browser.closeWindow(2)];
    browser.session.clear();
    browser.reopenWindow(one);
    browser.reopenWindow(two);
    const putClosed = vi.spyOn(memory.driver, 'putClosedWindows');
    await startController(browser, memory);

    expect(putClosed).not.toHaveBeenCalled();
  });
});
