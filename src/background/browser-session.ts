import type { ControllerContext } from './controller-context';

const SESSION_BROWSER_KEY = 'nt_browser_session_v1';

/** Keeps the ID stable while the worker runs, also when the browser refuses to store it. */
const createdIds = new WeakMap<ControllerContext, string>();

/** `isNew` means that the browser started again, or that the ID was never stored. */
export async function readBrowserSession(
  ctx: ControllerContext,
): Promise<{ id: string; isNew: boolean }> {
  const saved = await ctx.adapter.getSessionStorage(SESSION_BROWSER_KEY);
  if (typeof saved === 'string') return { id: saved, isNew: false };
  const id = createdIds.get(ctx) ?? `session-${ctx.adapter.now()}`;
  createdIds.set(ctx, id);
  await ctx.safeSetSession(SESSION_BROWSER_KEY, id);
  return { id, isNew: true };
}
