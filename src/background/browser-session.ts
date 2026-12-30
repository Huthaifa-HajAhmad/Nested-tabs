import type { ControllerContext } from './controller-context';

const SESSION_BROWSER_KEY = 'nt_browser_session_v1';

/** The browser clears session storage when it closes, so the ID changes with every restart. */
export async function readBrowserSession(ctx: ControllerContext): Promise<string> {
  const saved = await ctx.adapter.getSessionStorage(SESSION_BROWSER_KEY);
  if (typeof saved === 'string') return saved;
  const created = `session-${ctx.adapter.now()}`;
  await ctx.safeSetSession(SESSION_BROWSER_KEY, created);
  return created;
}
