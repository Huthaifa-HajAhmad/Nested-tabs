export interface HydrationEventBuffer<T> {
  push(event: T): void;
  markReady(): void;
  isReady(): boolean;
  pendingCount(): number;
}

export function createHydrationEventBuffer<T>(
  handler: (event: T) => void,
): HydrationEventBuffer<T> {
  let ready = false;
  let queue: T[] = [];

  return {
    push(event: T) {
      if (ready) {
        handler(event);
      } else {
        queue.push(event);
      }
    },
    markReady() {
      if (ready) return;
      ready = true;
      const pending = queue;
      queue = [];
      for (const event of pending) {
        handler(event);
      }
    },
    isReady() {
      return ready;
    },
    pendingCount() {
      return queue.length;
    },
  };
}
