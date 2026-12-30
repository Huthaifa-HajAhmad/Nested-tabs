import { existsSync, readdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { chromium, type BrowserContext, type Worker } from '@playwright/test';

export const DIST_DIR = resolve(process.cwd(), 'dist');
const OBSERVER_DIR = resolve(process.cwd(), 'tests/e2e/support/observer');
/** Set to "msedge" to run against the installed Microsoft Edge. */
const CHANNEL = process.env.NT_E2E_CHANNEL;

export function resolveChromiumExecutable(): string | undefined {
  const defaultExe = chromium.executablePath();
  if (defaultExe && existsSync(defaultExe)) {
    return defaultExe;
  }
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData) return undefined;
  const cacheDir = join(localAppData, 'ms-playwright');
  if (!existsSync(cacheDir)) return undefined;

  const candidates = readdirSync(cacheDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.startsWith('chromium-'))
    .map((d) => d.name)
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));

  for (const dir of candidates) {
    const winExe = join(cacheDir, dir, 'chrome-win64', 'chrome.exe');
    if (existsSync(winExe)) return winExe;
  }
  return undefined;
}

/** Real http pages, because browsers do not bring data: pages back after a restart. */
export async function startPages(): Promise<{ server: Server; url: (name: string) => string }> {
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(`<title>Page ${req.url?.slice(1)}</title>`);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return { server, url: (name) => `http://127.0.0.1:${port}/${name}` };
}

export function launchProfile(
  userDataDir: string,
  options: { reopenTabs?: boolean } = {},
): Promise<BrowserContext> {
  const executablePath = CHANNEL ? undefined : resolveChromiumExecutable();
  return chromium.launchPersistentContext(userDataDir, {
    headless: false,
    // Shorter than the time limit of a test, so a failed start reports the browser's own messages.
    timeout: 20_000,
    ...(CHANNEL ? { channel: CHANNEL } : {}),
    ...(executablePath ? { executablePath } : {}),
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      '--headless=new',
      '--enable-unsafe-extension-debugging',
      '--no-first-run',
      '--no-default-browser-check',
      ...(options.reopenTabs ? ['--restore-last-session'] : []),
    ],
  });
}

/** Edge ignores --load-extension, so extensions are loaded through the DevTools protocol. */
async function loadExtension(context: BrowserContext, path: string) {
  const cdp = await context.browser()!.newBrowserCDPSession();
  const { id } = (await cdp.send('Extensions.loadUnpacked' as never, { path } as never)) as {
    id: string;
  };
  const isMine = (w: Worker) => w.url().includes(id);
  const worker =
    context.serviceWorkers().find(isMine) ??
    (await context.waitForEvent('serviceworker', { predicate: isMine, timeout: 15_000 }));
  return { id, worker };
}

export const loadNestedTabs = (context: BrowserContext) => loadExtension(context, DIST_DIR);
export const loadObserver = async (context: BrowserContext) =>
  (await loadExtension(context, OBSERVER_DIR)).worker;

/** One line per tab in strip order: window number, page, group and pinned state. */
export function describeTabs(observer: Worker): Promise<string[]> {
  return observer.evaluate(async () => {
    const titles = new Map((await chrome.tabGroups.query({})).map((g) => [g.id, g.title]));
    const windows = await chrome.windows.getAll({ populate: true });
    return windows.flatMap((win, i) =>
      win.tabs!.map((tab) => {
        const { pathname } = new URL(tab.url || tab.pendingUrl || 'about:blank');
        const group = titles.get(tab.groupId);
        return `${i + 1} ${pathname}${group ? ` [${group}]` : ''}${tab.pinned ? ' pinned' : ''}`;
      }),
    );
  });
}
