import { describe, expect, it } from 'vitest';
import { createFakeBrowser, createMemoryDriver, outline, startController } from './helpers/fake-browser';

describe('first run', () => {
  it('leaves every existing tab where it was, even when tabs know their opener', async () => {
    const browser = createFakeBrowser();
    browser.addGroup(10, 'Work');
    browser.addTab({ id: 1, url: 'https://a.test/', groupId: 10, active: true });
    browser.addTab({ id: 2, url: 'https://b.test/' });
    browser.addTab({ id: 3, url: 'https://c.test/', openerTabId: 1 });

    const controller = await startController(browser, createMemoryDriver());

    expect(browser.mutations).toEqual([]);
    const [win] = controller.getState().windows;
    expect(outline(win!.groups[0]!.children)).toEqual(['https://a.test/']);
    expect(outline(win!.ungrouped)).toEqual(['https://b.test/', 'https://c.test/']);
  });

  it('still nests a tab that is opened from another tab afterwards', async () => {
    const browser = createFakeBrowser();
    browser.addTab({ id: 1, url: 'https://a.test/', active: true });
    const controller = await startController(browser, createMemoryDriver());

    browser.addTab({ id: 2, url: 'https://b.test/', openerTabId: 1 });
    controller.handleExternalEvent({ type: 'tabs.created' });
    await controller.flushPendingReconcile();

    expect(outline(controller.getState().windows[0]!.ungrouped)).toEqual([
      'https://a.test/[https://b.test/]',
    ]);
  });

  it('saves one baseline snapshot of the browser as it was before the first change', async () => {
    const browser = createFakeBrowser();
    browser.addTab({ id: 1, url: 'https://a.test/', active: true });
    const memory = createMemoryDriver();
    const controller = await startController(browser, memory);

    const metas = [...memory.recovery.values()].map((e) => e.meta);
    expect(metas).toMatchObject([{ reason: 'baseline', tabCount: 1, windowCount: 1 }]);
    expect(controller.getState().recoverySnapshots).toEqual(metas);

    browser.session.clear();
    await startController(browser, memory);
    expect(memory.recovery.size).toBe(1);
  });
});
