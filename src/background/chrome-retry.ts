export type RetryResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: 'DRAG_LOCK_TIMEOUT' | 'CHROME_ERROR'; message: string; attempts: number };

export interface RetryOptions {
  delaysMs?: number[];
  sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_DELAYS_MS = [150, 300, 600, 1200];

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientDragLockError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('tabs cannot be edited right now') ||
    lower.includes('user may be dragging a tab')
  );
}

export async function runChromeTabOpWithRetry<T>(
  op: () => Promise<T>,
  options: RetryOptions = {},
): Promise<RetryResult<T>> {
  const delaysMs = options.delaysMs ?? DEFAULT_DELAYS_MS;
  const sleep = options.sleep ?? defaultSleep;

  let attempts = 0;
  while (true) {
    attempts += 1;
    try {
      const value = await op();
      return { ok: true, value };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!isTransientDragLockError(message)) {
        return {
          ok: false,
          code: 'CHROME_ERROR',
          message,
          attempts,
        };
      }
      const delayIndex = attempts - 1;
      if (delayIndex >= delaysMs.length) {
        return {
          ok: false,
          code: 'DRAG_LOCK_TIMEOUT',
          message,
          attempts,
        };
      }
      await sleep(delaysMs[delayIndex]!);
    }
  }
}

export function canMutateChromeGroup(group: { shared?: boolean }): boolean {
  return group.shared !== true;
}
