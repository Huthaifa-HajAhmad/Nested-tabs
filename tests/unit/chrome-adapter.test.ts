import { afterEach, describe, expect, it, vi } from 'vitest';
import { createChromePlatformAdapter } from '../../src/background/chrome-adapter';

describe('createChromePlatformAdapter', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('creates a new group in the window of its tabs, not in the focused window', async () => {
    const group = vi.fn().mockResolvedValue(77);
    const get = vi.fn().mockResolvedValue({ id: 5, windowId: 42 });
    vi.stubGlobal('chrome', { tabs: { group, get } });

    await expect(createChromePlatformAdapter().groupTabs!([5, 6])).resolves.toBe(77);

    expect(get).toHaveBeenCalledWith(5);
    expect(group).toHaveBeenCalledWith({
      tabIds: [5, 6],
      createProperties: { windowId: 42 },
    });
  });

  it('uses the pending address of a tab that has not loaded yet', async () => {
    const loading = { id: 1, windowId: 1, index: 0, url: '', pendingUrl: 'https://example.test/' };
    vi.stubGlobal('chrome', { tabs: { query: vi.fn().mockResolvedValue([loading]) } });

    const [tab] = await createChromePlatformAdapter().getTabs();

    expect(tab!.url).toBe('https://example.test/');
  });

  it('adds tabs to an existing group without asking for a window', async () => {
    const group = vi.fn().mockResolvedValue(9);
    vi.stubGlobal('chrome', { tabs: { group } });

    await createChromePlatformAdapter().groupTabs!([5], 9);

    expect(group).toHaveBeenCalledWith({ tabIds: [5], groupId: 9 });
  });
});
