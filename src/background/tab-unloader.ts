import type { ChromeTabSnapshot } from '../core/types';
import { normalizeSplitViewId } from '../core/url-policy';
import type { ControllerContext } from './controller-context';

const POLL_MS = 500;
const MAX_POLLS = 20;

/** Before a page sends its title, the browser shows a part of the URL instead. */
function hasRealTitle(tab: ChromeTabSnapshot): boolean {
  return tab.title !== '' && !tab.url.includes(tab.title);
}

function hasLoaded(tab: ChromeTabSnapshot): boolean {
  return hasRealTitle(tab) || tab.status === 'complete';
}

function mustStayLoaded(tab: ChromeTabSnapshot): boolean {
  const isInSplitView = normalizeSplitViewId(tab.splitViewId) !== undefined;
  return tab.active || tab.pinned || tab.audible || tab.autoDiscardable === false || isInSplitView;
}

function hasReachedPage(tab: ChromeTabSnapshot): boolean {
  return tab.url !== '' && tab.pendingUrl === undefined;
}

/**
 * Frees the memory of restored background tabs. A tab must reach its page first: a tab that is
 * unloaded earlier forgets its URL and stays blank.
 */
export function createTabUnloader(ctx: ControllerContext) {
  async function poll(waiting: Set<number>, pollsLeft: number): Promise<void> {
    for (const tab of await ctx.adapter.getTabs()) {
      if (!waiting.has(tab.id)) continue;
      if (tab.discarded || mustStayLoaded(tab)) {
        waiting.delete(tab.id);
      } else if (hasReachedPage(tab) && (hasLoaded(tab) || pollsLeft === 0)) {
        waiting.delete(tab.id);
        await ctx.runTabOp(async () => ctx.adapter.discardTab?.(tab.id));
      }
    }
    if (waiting.size > 0 && pollsLeft > 0) schedule(waiting, pollsLeft - 1);
  }

  function schedule(waiting: Set<number>, pollsLeft: number): void {
    ctx.scheduleTimer(() => {
      poll(waiting, pollsLeft).catch((err) => {
        console.warn('[nested-tabs] Could not unload restored tabs:', err);
      });
    }, POLL_MS);
  }

  return {
    unloadWhenReady(tabIds: number[]): void {
      if (tabIds.length > 0) schedule(new Set(tabIds), MAX_POLLS);
    },
  };
}
