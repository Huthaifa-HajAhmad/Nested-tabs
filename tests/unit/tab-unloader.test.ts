import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ControllerContext } from '../../src/background/controller-context';
import { createTabUnloader } from '../../src/background/tab-unloader';
import { createFakeBrowser } from './helpers/fake-browser';

function setup() {
  const browser = createFakeBrowser();
  browser.addTab({ id: 1, url: 'https://a.test/page' });
  const ctx = {
    adapter: browser.adapter,
    scheduleTimer: (fn: () => void, ms: number) => setTimeout(fn, ms),
    runTabOp: async (op: () => Promise<unknown>) => ({ ok: true, value: await op() }),
  } as unknown as ControllerContext;
  createTabUnloader(ctx).unloadWhenReady([1]);
  return browser.tabs[0]!;
}

describe('unloading restored tabs', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('waits until the page has reported its title', async () => {
    const tab = setup();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(tab.discarded).toBe(false);

    tab.title = 'Real page title';
    await vi.advanceTimersByTimeAsync(500);
    expect(tab.discarded).toBe(true);
  });

  it('never unloads a tab the user has opened', async () => {
    const tab = setup();
    tab.active = true;
    tab.title = 'Real page title';
    await vi.advanceTimersByTimeAsync(20_000);
    expect(tab.discarded).toBe(false);
  });

  it.each([{ pinned: true }, { audible: true }, { autoDiscardable: false }, { splitViewId: 1 }])(
    'keeps a protected tab loaded: %o',
    async (protection) => {
      const tab = setup();
      Object.assign(tab, protection, { title: 'Real page title' });
      await vi.advanceTimersByTimeAsync(20_000);
      expect(tab.discarded).toBe(false);
    },
  );

  it('leaves a tab alone while it still has no address', async () => {
    const tab = setup();
    tab.url = '';
    await vi.advanceTimersByTimeAsync(20_000);
    expect(tab.discarded).toBe(false);
  });
});
