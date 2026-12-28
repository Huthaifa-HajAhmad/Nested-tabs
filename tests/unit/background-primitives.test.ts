import { describe, expect, it, vi } from 'vitest';
import {
  canMutateChromeGroup,
  runChromeTabOpWithRetry,
} from '../../src/background/chrome-retry';
import { createHydrationEventBuffer } from '../../src/background/event-buffer';

describe('createHydrationEventBuffer', () => {
  it('buffers events in FIFO order until markReady, then dispatches immediately', () => {
    const received: string[] = [];
    const buffer = createHydrationEventBuffer<string>((ev) => received.push(ev));

    expect(buffer.isReady()).toBe(false);
    buffer.push('e1');
    buffer.push('e2');
    buffer.push('e3');
    expect(received).toEqual([]);
    expect(buffer.pendingCount()).toBe(3);

    buffer.markReady();
    expect(buffer.isReady()).toBe(true);
    expect(buffer.pendingCount()).toBe(0);
    expect(received).toEqual(['e1', 'e2', 'e3']);

    buffer.push('e4');
    expect(received).toEqual(['e1', 'e2', 'e3', 'e4']);
  });
});

describe('runChromeTabOpWithRetry', () => {
  it('retries transient drag-lock errors with bounded backoff and succeeds once cleared', async () => {
    const delays: number[] = [];
    let attempt = 0;
    const result = await runChromeTabOpWithRetry(
      async () => {
        attempt++;
        if (attempt < 3) {
          throw new Error('Tabs cannot be edited right now (user may be dragging a tab).');
        }
        return 'moved';
      },
      {
        delaysMs: [150, 300, 600, 1200],
        sleep: async (ms) => {
          delays.push(ms);
        },
      },
    );

    expect(result).toEqual({ ok: true, value: 'moved' });
    expect(attempt).toBe(3);
    expect(delays).toEqual([150, 300]);
  });

  it('stops after max retries and returns DRAG_LOCK_TIMEOUT instead of looping forever', async () => {
    const sleeps: number[] = [];
    const op = vi.fn(async () => {
      throw new Error('Tabs cannot be edited right now (user may be dragging a tab).');
    });

    const result = await runChromeTabOpWithRetry(op, {
      delaysMs: [150, 300, 600, 1200],
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    expect(op).toHaveBeenCalledTimes(5); // initial + 4 bounded retries
    expect(sleeps).toEqual([150, 300, 600, 1200]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('DRAG_LOCK_TIMEOUT');
      expect(result.attempts).toBe(5);
    }
  });

  it('fails fast without retrying on non-transient Chrome errors', async () => {
    const sleep = vi.fn(async () => {});
    const op = vi.fn(async () => {
      throw new Error('No tab with id: 9999.');
    });

    const result = await runChromeTabOpWithRetry(op, {
      delaysMs: [150, 300, 600, 1200],
      sleep,
    });

    expect(op).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(result).toEqual({
      ok: false,
      code: 'CHROME_ERROR',
      message: 'No tab with id: 9999.',
      attempts: 1,
    });
  });
});

describe('canMutateChromeGroup', () => {
  it('blocks mutations on shared tab groups and allows regular groups', () => {
    expect(canMutateChromeGroup({ shared: true })).toBe(false);
    expect(canMutateChromeGroup({ shared: false })).toBe(true);
    expect(canMutateChromeGroup({})).toBe(true);
  });
});
