import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, expect, test, type BrowserContext, type Worker } from '@playwright/test';

const DIST_DIR = resolve(process.cwd(), 'dist');

function resolveChromiumExecutable(): string | undefined {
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

async function launchExtension(): Promise<{
  context: BrowserContext;
  sw: Worker;
  extensionId: string;
  userDataDir: string;
}> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'nested-tabs-e2e-'));
  const executablePath = resolveChromiumExecutable();

  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    ...(executablePath !== undefined ? { executablePath } : {}),
    args: [
      '--headless=new',
      `--disable-extensions-except=${DIST_DIR}`,
      `--load-extension=${DIST_DIR}`,
      '--no-first-run',
      '--no-default-browser-check',
    ],
  });

  let sw = context.serviceWorkers()[0];
  if (!sw) {
    sw = await context.waitForEvent('serviceworker', { timeout: 15_000 });
  }
  const extensionId = new URL(sw.url()).host;
  return { context, sw, extensionId, userDataDir };
}

test.describe('Nested Tabs MV3 Popup Extension E2E', () => {
  test('hydrates live Chrome tabs/groups, survives immediate popup close, supports search/keyboard, and syncs Options preferences', async () => {
    const { context, sw, extensionId, userDataDir } = await launchExtension();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    try {
      // Seed real tabs and native Chrome tab groups inside the extension service worker.
      const seeded = await sw.evaluate(async () => {
        const makeUrl = (slug: string, title: string) =>
          `data:text/html,<title>${encodeURIComponent(title)}</title><h1>${encodeURIComponent(slug)}</h1>`;

        const pinnedTab = await chrome.tabs.create({
          url: makeUrl('mail', 'Pinned Mail'),
          pinned: true,
          active: false,
        });
        const resTab1 = await chrome.tabs.create({
          url: makeUrl('res1', 'Research Paper One'),
          active: false,
        });
        const resTab2 = await chrome.tabs.create({
          url: makeUrl('res2', 'Research Notes Two'),
          active: false,
        });
        const devTab = await chrome.tabs.create({
          url: makeUrl('dev1', 'Dev Pull Request'),
          active: false,
        });
        const ungroupedTab = await chrome.tabs.create({
          url: makeUrl('scratch', 'Scratchpad Tab'),
          active: true,
        });

        const researchGroupId = await chrome.tabs.group({
          tabIds: [resTab1.id!, resTab2.id!],
        });
        await chrome.tabGroups.update(researchGroupId, {
          title: 'Research',
          color: 'cyan',
          collapsed: false,
        });

        const devGroupId = await chrome.tabs.group({
          tabIds: [devTab.id!],
        });
        await chrome.tabGroups.update(devGroupId, {
          title: 'Development',
          color: 'blue',
          collapsed: false,
        });

        return {
          pinnedTabId: pinnedTab.id!,
          resTab1Id: resTab1.id!,
          resTab2Id: resTab2.id!,
          devTabId: devTab.id!,
          ungroupedTabId: ungroupedTab.id!,
          researchGroupId,
          devGroupId,
        };
      });

      // 1. Open popup.html and assert live hydration of pinned strip, groups, and tabs.
      const popupPage = await context.newPage();
      popupPage.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(`popup: ${msg.text()}`);
      });
      popupPage.on('pageerror', (err) => pageErrors.push(`popup: ${err.message}`));

      await popupPage.goto(`chrome-extension://${extensionId}/popup.html`);

      await expect(popupPage.getByRole('button', { name: /Pinned Mail/i })).toBeVisible();
      await expect(popupPage.getByText('Research', { exact: true })).toBeVisible();
      await expect(popupPage.getByText('Development', { exact: true })).toBeVisible();
      await expect(popupPage.getByText('Research Paper One')).toBeVisible();
      await expect(popupPage.getByText('Dev Pull Request')).toBeVisible();
      await expect(popupPage.getByText('Scratchpad Tab')).toBeVisible();

      // 2. Live update check: create a new tab while popup is open, verify DOM updates automatically.
      const dynamicTabId = await sw.evaluate(async () => {
        const created = await chrome.tabs.create({
          url: 'data:text/html,<title>Live%20Added%20Tab</title><h1>live</h1>',
          active: false,
        });
        return created.id!;
      });
      await expect(popupPage.getByText('Live Added Tab')).toBeVisible({ timeout: 10_000 });

      // 3. Search shortcut (/) and filtering preserving parent group header, plus keyboard nav.
      await popupPage.keyboard.press('/');
      const searchBox = popupPage.getByRole('searchbox', { name: /search/i });
      await expect(searchBox).toBeFocused();
      await searchBox.fill('Pull Request');
      await expect(popupPage.getByRole('treeitem').first()).toContainText('Development');
      await expect(popupPage.getByText('Dev Pull Request')).toBeVisible();
      await expect(popupPage.getByText('Research Paper One')).not.toBeVisible();

      await searchBox.fill('');
      await expect(popupPage.getByText('Research Paper One')).toBeVisible();

      const items = popupPage.getByRole('treeitem');
      await items.first().focus();
      await expect(items.first()).toHaveAttribute('tabindex', '0');
      await popupPage.keyboard.press('ArrowDown');
      await expect(items.nth(1)).toHaveAttribute('tabindex', '0');

      // 3b. Collapse & expand synthetic Ungrouped section
      await popupPage.getByRole('button', { name: /Collapse Ungrouped/i }).click();
      await expect(popupPage.getByText('Scratchpad Tab')).not.toBeVisible();
      await popupPage.getByRole('button', { name: /Expand Ungrouped/i }).click();
      await expect(popupPage.getByText('Scratchpad Tab')).toBeVisible();

      // 4. Collapse native Chrome group from popup and assert Chrome's actual state updated.
      await popupPage.getByRole('button', { name: /Collapse Research/i }).click();
      await expect
        .poll(async () => {
          return sw.evaluate(async (gid) => {
            const g = await chrome.tabGroups.get(gid);
            return g.collapsed;
          }, seeded.researchGroupId);
        })
        .toBe(true);

      // 5. Immediate popup dismissal survival: trigger close right before closing popupPage.
      await popupPage.getByRole('button', { name: /Close Live Added Tab/i }).click();
      await popupPage.close();

      await expect
        .poll(async () => {
          return sw.evaluate(async (tid) => {
            try {
              await chrome.tabs.get(tid);
              return true;
            } catch {
              return false;
            }
          }, dynamicTabId);
        })
        .toBe(false);

      // 6. Options / Decision Studio preferences update & sync back to popup.html.
      const optionsPage = await context.newPage();
      optionsPage.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(`options: ${msg.text()}`);
      });
      optionsPage.on('pageerror', (err) => pageErrors.push(`options: ${err.message}`));

      await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);
      await optionsPage.getByRole('button', { name: '32px', exact: true }).click();
      await optionsPage.getByRole('button', { name: 'Light', exact: true }).click();

      await expect
        .poll(async () => {
          return sw.evaluate(async () => {
            const out = await chrome.storage.local.get('nt_preferences_v1');
            return out.nt_preferences_v1 as
              { appearance?: { density?: string; theme?: string } } | undefined;
          });
        })
        .toMatchObject({
          appearance: {
            density: 'comfortable',
            theme: 'light',
          },
        });

      const popupPage2 = await context.newPage();
      popupPage2.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(`popup2: ${msg.text()}`);
      });
      popupPage2.on('pageerror', (err) => pageErrors.push(`popup2: ${err.message}`));
      await popupPage2.goto(`chrome-extension://${extensionId}/popup.html`);
      const rootEl = popupPage2.locator('[data-theme="light"][data-density="comfortable"]');
      await expect(rootEl).toBeVisible();
      const rowH = await rootEl.evaluate((el) =>
        getComputedStyle(el).getPropertyValue('--nt-row-h').trim(),
      );
      expect(rowH).toBe('32px');

      // 7. Live storage.local change propagates to already-open popupPage2 (recovery/sync test).
      await sw.evaluate(async () => {
        const out = await chrome.storage.local.get('nt_preferences_v1');
        const cur = (out.nt_preferences_v1 ?? {}) as { appearance?: Record<string, unknown> };
        await chrome.storage.local.set({
          nt_preferences_v1: {
            ...cur,
            appearance: { ...(cur.appearance ?? {}), density: 'ultra', theme: 'dark' },
          },
        });
      });
      await expect(popupPage2.locator('[data-theme="dark"][data-density="ultra"]')).toBeVisible({
        timeout: 10_000,
      });

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });

  test('supports v0.2 virtual folders, inline rename, opener auto-nesting, and real IndexedDB cold recovery', async () => {
    const { context, sw, extensionId, userDataDir } = await launchExtension();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    try {
      const seeded = await sw.evaluate(async () => {
        const makeUrl = (slug: string, title: string) =>
          `data:text/html,<title>${encodeURIComponent(title)}</title><h1>${encodeURIComponent(slug)}</h1>`;

        const parentTab = await chrome.tabs.create({
          url: makeUrl('parent-paper', 'Parent Paper'),
          active: true,
        });
        const secondTab = await chrome.tabs.create({
          url: makeUrl('second-ref', 'Second Reference'),
          active: false,
        });
        const resGroupId = await chrome.tabs.group({ tabIds: [parentTab.id!, secondTab.id!] });
        await chrome.tabGroups.update(resGroupId, {
          title: 'Research',
          color: 'cyan',
          collapsed: false,
        });
        return { parentTabId: parentTab.id!, secondTabId: secondTab.id!, resGroupId };
      });

      const popupPage = await context.newPage();
      popupPage.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(`popup: ${msg.text()}`);
      });
      popupPage.on('pageerror', (err) => pageErrors.push(`popup: ${err.message}`));
      await popupPage.goto(`chrome-extension://${extensionId}/popup.html`);

      await expect(popupPage.getByText('Research', { exact: true })).toBeVisible();
      await expect(popupPage.getByText('Parent Paper')).toBeVisible();

      // 1. Focus Research group, click New folder, and inline-rename it to Literature
      await popupPage.getByRole('treeitem', { name: /Research/i }).focus();
      await popupPage.getByRole('button', { name: 'New folder' }).click();
      await expect(popupPage.getByText('New folder')).toBeVisible();

      await popupPage.getByRole('button', { name: 'Rename New folder' }).click();
      const renameInput = popupPage.getByRole('textbox', { name: 'Rename folder' });
      await renameInput.fill('Literature');
      await renameInput.press('Enter');
      await expect(popupPage.getByText('Literature', { exact: true })).toBeVisible();

      // 2. Open a child tab via openerTabId and verify automatic nesting under Parent Paper
      const openerChildId = await sw.evaluate(async (openerId) => {
        const created = await chrome.tabs.create({
          url: 'data:text/html,<title>Opener%20Child</title><h1>child</h1>',
          openerTabId: openerId,
          active: false,
        });
        return created.id!;
      }, seeded.parentTabId);

      await expect(popupPage.getByText('Opener Child')).toBeVisible({ timeout: 10_000 });
      const childRow = popupPage.getByRole('treeitem', { name: /Opener Child/i });
      await expect(childRow).toHaveAttribute('aria-level', '3');

      await expect
        .poll(async () => {
          return sw.evaluate(
            async ({ parentId, childId, secondId, expectedGroupId }) => {
              const [p, c, s] = await Promise.all([
                chrome.tabs.get(parentId),
                chrome.tabs.get(childId),
                chrome.tabs.get(secondId),
              ]);
              return {
                allGrouped:
                  p.groupId === expectedGroupId &&
                  c.groupId === expectedGroupId &&
                  s.groupId === expectedGroupId,
                ordered: p.index < c.index && c.index < s.index,
              };
            },
            {
              parentId: seeded.parentTabId,
              childId: openerChildId,
              secondId: seeded.secondTabId,
              expectedGroupId: seeded.resGroupId,
            },
          );
        })
        .toEqual({ allGrouped: true, ordered: true });

      // 3. Verify real IndexedDB contains Literature folder & nested child, then test cold session wipe + SW reload
      await expect
        .poll(async () => {
          return sw.evaluate(async () => {
            return new Promise<boolean>((resolve) => {
              const req = indexedDB.open('nested-tabs-db');
              req.onerror = () => resolve(false);
              req.onsuccess = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains('workspace_state')) {
                  db.close();
                  resolve(false);
                  return;
                }
                const tx = db.transaction('workspace_state', 'readonly');
                const getReq = tx.objectStore('workspace_state').get('latest');
                getReq.onsuccess = () => {
                  const snap = getReq.result as
                    | {
                        windows?: Array<{
                          groups?: Array<{ children?: Array<{ kind?: string; title?: string }> }>;
                        }>;
                      }
                    | undefined;
                  const found = Boolean(
                    snap?.windows?.some((w) =>
                      w.groups?.some((g) =>
                        g.children?.some((c) => c.kind === 'folder' && c.title === 'Literature'),
                      ),
                    ),
                  );
                  db.close();
                  resolve(found);
                };
                getReq.onerror = () => {
                  db.close();
                  resolve(false);
                };
              };
            });
          });
        })
        .toBe(true);

      await popupPage.close();
      await sw.evaluate(async () => {
        (globalThis as Record<string, unknown>).__ntMarker = 'pre-restart';
        await chrome.storage.session.clear();
      });

      // Stop the MV3 service worker via CDP (chrome.runtime.reload() disables --load-extension
      // unpacked extensions in Chromium 161 headless) to verify cold SW + cleared session recovery
      // from real IndexedDB while live tabs/groups stay open.
      const cdpPage = await context.newPage();
      const cdp = await context.newCDPSession(cdpPage);
      let swVersionId: string | undefined;
      let resolveStopped: (() => void) | undefined;
      const stoppedPromise = new Promise<void>((resolve) => {
        resolveStopped = resolve;
      });
      cdp.on('ServiceWorker.workerVersionUpdated', (event) => {
        for (const version of event.versions) {
          if (version.scriptURL.includes(extensionId)) {
            if (version.runningStatus === 'running') swVersionId = version.versionId;
            if (version.runningStatus === 'stopped' && swVersionId === version.versionId) {
              resolveStopped?.();
            }
          }
        }
      });
      await cdp.send('ServiceWorker.enable');
      await expect.poll(() => swVersionId, { timeout: 5_000 }).toBeDefined();
      await cdp.send('ServiceWorker.stopWorker', { versionId: swVersionId! });
      await stoppedPromise;
      await cdp.detach();
      await cdpPage.close();

      const popupAfterRestart = await context.newPage();
      popupAfterRestart.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(`popup-restart: ${msg.text()}`);
      });
      popupAfterRestart.on('pageerror', (err) => pageErrors.push(`popup-restart: ${err.message}`));
      await popupAfterRestart.goto(`chrome-extension://${extensionId}/popup.html`);

      await expect(popupAfterRestart.getByText('Literature', { exact: true })).toBeVisible({
        timeout: 10_000,
      });
      await expect(
        popupAfterRestart.getByRole('treeitem', { name: /Opener Child/i }),
      ).toHaveAttribute('aria-level', '3');
      const restartedMarker = await context
        .serviceWorkers()[0]!
        .evaluate(() => (globalThis as Record<string, unknown>).__ntMarker ?? null);
      expect(restartedMarker).toBeNull();

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });

  test('supports v0.3 subtree DnD, non-fighting native Chrome drags, cross-window transfers, and durable Undo/Redo across SW restart', async () => {
    const { context, sw, extensionId, userDataDir } = await launchExtension();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    try {
      const seeded = await sw.evaluate(async () => {
        const makeUrl = (slug: string, title: string) =>
          `data:text/html,<title>${encodeURIComponent(title)}</title><h1>${encodeURIComponent(slug)}</h1>`;

        const win1 = await chrome.windows.getCurrent();
        const tabA = await chrome.tabs.create({
          windowId: win1.id,
          url: makeUrl('a', 'Parent A'),
          active: true,
        });
        const tabB = await chrome.tabs.create({
          windowId: win1.id,
          url: makeUrl('b', 'Tab B'),
          active: false,
        });
        const tabC = await chrome.tabs.create({
          windowId: win1.id,
          url: makeUrl('c', 'Tab C'),
          active: false,
        });
        const resGroupId = await chrome.tabs.group({ tabIds: [tabA.id!, tabB.id!, tabC.id!] });
        await chrome.tabGroups.update(resGroupId, {
          title: 'Research',
          color: 'cyan',
          collapsed: false,
        });

        const win2 = await chrome.windows.create({
          url: makeUrl('w2', 'Win2 Home'),
          focused: false,
        });
        if (!win2 || win2.id === undefined) {
          throw new Error('Failed to create second window');
        }
        return {
          win1Id: win1.id!,
          win2Id: win2.id,
          tabAId: tabA.id!,
          tabBId: tabB.id!,
          tabCId: tabC.id!,
          resGroupId,
        };
      });

      const popupPage = await context.newPage();
      popupPage.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(`popup: ${msg.text()}`);
      });
      popupPage.on('pageerror', (err) => pageErrors.push(`popup: ${err.message}`));
      await popupPage.goto(`chrome-extension://${extensionId}/popup.html`);

      await expect(popupPage.getByRole('button', { name: /Window 1/i })).toBeVisible({
        timeout: 10_000,
      });
      await expect(popupPage.getByRole('button', { name: /Window 2/i })).toBeVisible();
      await popupPage.getByRole('button', { name: /Window 1/i }).click();
      await expect(popupPage.getByText('Parent A')).toBeVisible();

      // 1. Subtree DnD inside Research: drag Tab B onto the center of Parent A to nest it
      const parentARow = popupPage.getByRole('treeitem', { name: /Parent A/i });
      const tabBRow = popupPage.getByRole('treeitem', { name: /Tab B/i });
      await expect(tabBRow).toHaveAttribute('draggable', 'true');
      await tabBRow.dragTo(parentARow, {
        sourcePosition: { x: 100, y: 14 },
        targetPosition: { x: 100, y: 14 },
      });
      await expect(popupPage.getByRole('treeitem', { name: /Tab B/i })).toHaveAttribute(
        'aria-level',
        '3',
        {
          timeout: 10_000,
        },
      );

      // 2. Non-fighting native Chrome drag: move Parent A past Tab C in Chrome's physical strip
      await sw.evaluate(
        async ({ aId, cId }) => {
          const cTab = await chrome.tabs.get(cId);
          await chrome.tabs.move(aId, { index: cTab.index });
        },
        { aId: seeded.tabAId, cId: seeded.tabCId },
      );

      await expect(popupPage.getByRole('treeitem', { name: /Tab B/i })).toHaveAttribute(
        'aria-level',
        '2',
        {
          timeout: 10_000,
        },
      );
      await expect
        .poll(async () => {
          return sw.evaluate(
            async ({ aId, bId, cId }) => {
              const [a, b, c] = await Promise.all([
                chrome.tabs.get(aId),
                chrome.tabs.get(bId),
                chrome.tabs.get(cId),
              ]);
              return b.index < c.index && c.index < a.index;
            },
            { aId: seeded.tabAId, bId: seeded.tabBId, cId: seeded.tabCId },
          );
        })
        .toBe(true);

      // 3. Create folder Subfolder, drag Tab C inside Subfolder, then drag Subfolder onto Window 2 pill
      await popupPage.getByRole('treeitem', { name: /Research/i }).focus();
      await popupPage.getByRole('button', { name: 'New folder' }).click();
      await popupPage.getByRole('button', { name: 'Rename New folder' }).click();
      const renameInput = popupPage.getByRole('textbox', { name: 'Rename folder' });
      await renameInput.fill('Subfolder');
      await renameInput.press('Enter');
      await expect(popupPage.getByText('Subfolder', { exact: true })).toBeVisible();

      const tabCRow = popupPage.getByRole('treeitem', { name: /Tab C/i });
      const subfolderRow = popupPage.getByRole('treeitem', { name: /Subfolder/i });
      await tabCRow.dragTo(subfolderRow, {
        sourcePosition: { x: 100, y: 14 },
        targetPosition: { x: 100, y: 14 },
      });
      await expect(popupPage.getByRole('treeitem', { name: /Tab C/i })).toHaveAttribute(
        'aria-level',
        '3',
        {
          timeout: 10_000,
        },
      );

      const win2Pill = popupPage.getByRole('button', { name: /Window 2/i });
      await subfolderRow.dragTo(win2Pill);
      await expect
        .poll(async () => {
          return sw.evaluate(async (cid) => (await chrome.tabs.get(cid)).windowId, seeded.tabCId);
        })
        .toBe(seeded.win2Id);

      await win2Pill.click();
      await expect(popupPage.getByText('Subfolder', { exact: true })).toBeVisible();
      // Ungrouped (1) -> Subfolder (2) -> Tab C (3)
      await expect(popupPage.getByRole('treeitem', { name: /Tab C/i })).toHaveAttribute(
        'aria-level',
        '3',
      );

      // 4. Cold MV3 SW restart (cleared storage.session) -> durable Undo/Redo reverses & replays transfer
      await popupPage.close();
      await sw.evaluate(async () => {
        (globalThis as Record<string, unknown>).__ntMarker = 'pre-restart';
        await chrome.storage.session.clear();
      });

      const cdpPage = await context.newPage();
      const cdp = await context.newCDPSession(cdpPage);
      let swVersionId: string | undefined;
      let resolveStopped: (() => void) | undefined;
      const stoppedPromise = new Promise<void>((resolve) => {
        resolveStopped = resolve;
      });
      cdp.on('ServiceWorker.workerVersionUpdated', (event) => {
        for (const version of event.versions) {
          if (version.scriptURL.includes(extensionId)) {
            if (version.runningStatus === 'running') swVersionId = version.versionId;
            if (version.runningStatus === 'stopped' && swVersionId === version.versionId) {
              resolveStopped?.();
            }
          }
        }
      });
      await cdp.send('ServiceWorker.enable');
      await expect.poll(() => swVersionId, { timeout: 5_000 }).toBeDefined();
      await cdp.send('ServiceWorker.stopWorker', { versionId: swVersionId! });
      await stoppedPromise;
      await cdp.detach();
      await cdpPage.close();

      const popupAfterRestart = await context.newPage();
      popupAfterRestart.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(`popup-restart: ${msg.text()}`);
      });
      popupAfterRestart.on('pageerror', (err) => pageErrors.push(`popup-restart: ${err.message}`));
      await popupAfterRestart.goto(`chrome-extension://${extensionId}/popup.html`);

      const undoBtn = popupAfterRestart.getByRole('button', { name: /Undo: Move across windows/i });
      await expect(undoBtn).toBeEnabled({ timeout: 10_000 });
      const restartedMarker = await context
        .serviceWorkers()[0]!
        .evaluate(() => (globalThis as Record<string, unknown>).__ntMarker ?? null);
      expect(restartedMarker).toBeNull();

      await undoBtn.click();
      await expect
        .poll(async () => {
          return sw.evaluate(async (cid) => (await chrome.tabs.get(cid)).windowId, seeded.tabCId);
        })
        .toBe(seeded.win1Id);

      const redoBtn = popupAfterRestart.getByRole('button', { name: /Redo: Move across windows/i });
      await expect(redoBtn).toBeEnabled({ timeout: 10_000 });
      await redoBtn.click();
      await expect
        .poll(async () => {
          return sw.evaluate(async (cid) => (await chrome.tabs.get(cid)).windowId, seeded.tabCId);
        })
        .toBe(seeded.win2Id);

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });

  test('supports v0.4 Focus Mode with Keep Open safety, Command Palette New tab in new group, compiled tldts Grouping Rules with Undo, and warm first-paint benchmark', async () => {
    const { context, sw, extensionId, userDataDir } = await launchExtension();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    try {
      await context.route(/^https:\/\/(example\.com|accounts\.google\.com)\//, (route) =>
        route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: '<!doctype html><title>Stub Page</title><h1>stub</h1>',
        }),
      );

      const seeded = await sw.evaluate(async () => {
        const makeUrl = (slug: string, title: string) =>
          `data:text/html,<title>${encodeURIComponent(title)}</title><h1>${encodeURIComponent(slug)}</h1>`;

        const resTab = await chrome.tabs.create({
          url: makeUrl('res', 'Research Paper'),
          active: true,
        });
        const devTab = await chrome.tabs.create({
          url: makeUrl('dev', 'Dev Work'),
          active: false,
        });
        const specTab = await chrome.tabs.create({
          url: 'https://example.com/specs/v1',
          active: false,
        });
        const oauthTab = await chrome.tabs.create({
          url: 'https://accounts.google.com/o/oauth2/auth',
          active: false,
        });

        const researchGroupId = await chrome.tabs.group({ tabIds: [resTab.id!] });
        await chrome.tabGroups.update(researchGroupId, {
          title: 'Research',
          color: 'cyan',
          collapsed: false,
        });
        const devGroupId = await chrome.tabs.group({ tabIds: [devTab.id!] });
        await chrome.tabGroups.update(devGroupId, {
          title: 'Development',
          color: 'blue',
          collapsed: false,
        });

        return {
          resTabId: resTab.id!,
          devTabId: devTab.id!,
          specTabId: specTab.id!,
          oauthTabId: oauthTab.id!,
          researchGroupId,
          devGroupId,
        };
      });

      // Warm up SW & storage.session summary via first popup open
      const warmupPopup = await context.newPage();
      warmupPopup.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(`warmup: ${msg.text()}`);
      });
      warmupPopup.on('pageerror', (err) => pageErrors.push(`warmup: ${err.message}`));
      await warmupPopup.goto(`chrome-extension://${extensionId}/popup.html`);
      await expect(warmupPopup.getByRole('treeitem', { name: /Research/i }).first()).toBeVisible();
      await warmupPopup.close();

      // Second warm popup open: measure nt:popup-warm-first-paint
      const popupPage = await context.newPage();
      popupPage.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(`popup: ${msg.text()}`);
      });
      popupPage.on('pageerror', (err) => pageErrors.push(`popup: ${err.message}`));
      await popupPage.goto(`chrome-extension://${extensionId}/popup.html`);
      await expect(popupPage.getByRole('treeitem', { name: /Research/i }).first()).toBeVisible();

      const warmPaintMs = await popupPage.evaluate(() => {
        const entries = performance.getEntriesByName('nt:popup-warm-first-paint');
        return entries.length > 0 ? entries[0]!.duration : -1;
      });
      console.log(`[benchmark] nt:popup-warm-first-paint = ${warmPaintMs.toFixed(2)} ms`);
      expect(warmPaintMs).toBeGreaterThan(0);
      expect(warmPaintMs).toBeLessThan(150);

      // 1. Command Palette: "> new group: Sprint 14" creates tab in native group "Sprint 14"
      await popupPage.getByRole('button', { name: /open command palette/i }).click();
      const paletteInput = popupPage.getByRole('combobox', { name: /search tabs or groups/i });
      await paletteInput.fill('> new group: Sprint 14');
      await paletteInput.press('Enter');
      await expect
        .poll(async () =>
          sw.evaluate(async () => {
            const groups = await chrome.tabGroups.query({ title: 'Sprint 14' });
            return groups.length;
          }),
        )
        .toBe(1);
      const sprintTabId = await sw.evaluate(async () => {
        const groups = await chrome.tabGroups.query({ title: 'Sprint 14' });
        const tabs = await chrome.tabs.query({ groupId: groups[0]!.id });
        return tabs[0]!.id!;
      });

      // 2. Options / Decision Studio: reject bare private suffix *.github.io/*, add example.com/specs/* -> Design › Specs, run rules
      const optionsPage = await context.newPage();
      optionsPage.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(`options: ${msg.text()}`);
      });
      optionsPage.on('pageerror', (err) => pageErrors.push(`options: ${err.message}`));
      await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);
      await optionsPage.getByRole('tab', { name: /grouping rules/i }).click();

      await optionsPage.getByLabel(/rule url pattern/i).fill('*.github.io/*');
      await optionsPage.getByLabel(/target group or folder/i).fill('Bad');
      await optionsPage.getByRole('button', { name: /add rule/i }).click();
      await expect(optionsPage.getByRole('alert')).toContainText(/bare public or private suffix/i);

      await optionsPage.getByLabel(/rule url pattern/i).fill('example.com/specs/*');
      await optionsPage.getByLabel(/target group or folder/i).fill('Design › Specs');
      await optionsPage.getByLabel(/target group color/i).selectOption('purple');
      await optionsPage.getByRole('button', { name: /add rule/i }).click();
      await expect(optionsPage.getByText('example.com/specs/*')).toBeVisible();

      await optionsPage.getByRole('button', { name: /run rules on ungrouped tabs/i }).click();
      await expect
        .poll(async () =>
          sw.evaluate(async (sid) => (await chrome.tabs.get(sid)).groupId, seeded.specTabId),
        )
        .toBeGreaterThan(-1);

      const designGroup = await sw.evaluate(async (sid) => {
        const t = await chrome.tabs.get(sid);
        return chrome.tabGroups.get(t.groupId);
      }, seeded.specTabId);
      expect(designGroup.title).toBe('Design');
      expect(designGroup.color).toBe('purple');

      // OAuth transit tab stays ungrouped
      const oauthGroupId = await sw.evaluate(
        async (oid) => (await chrome.tabs.get(oid)).groupId,
        seeded.oauthTabId,
      );
      expect(oauthGroupId).toBe(-1);

      // Virtual folder "Specs" appears in popup under Design
      await expect(popupPage.getByRole('treeitem', { name: /Specs/i }).first()).toBeVisible();

      // 3. Undo rule application from Popup -> example.com/specs/v1 returns to ungrouped
      const undoBtn = popupPage.getByRole('button', { name: /Undo: Apply grouping rules/i });
      await expect(undoBtn).toBeEnabled();
      await undoBtn.click();
      await expect
        .poll(async () =>
          sw.evaluate(async (sid) => (await chrome.tabs.get(sid)).groupId, seeded.specTabId),
        )
        .toBe(-1);

      // 4. Pin Research as Keep Open, enable Focus Mode, activate Sprint 14 -> Development collapses, Research stays open
      await popupPage.getByRole('button', { name: /Keep Research open in Focus Mode/i }).click();
      await popupPage.getByRole('button', { name: /toggle focus mode/i }).click();
      await expect(popupPage.getByRole('status')).toContainText(/Focus:/i);

      await sw.evaluate(async (tid) => {
        await chrome.tabs.update(tid, { active: true });
      }, sprintTabId);

      await expect
        .poll(async () =>
          sw.evaluate(
            async (gid) => (await chrome.tabGroups.get(gid)).collapsed,
            seeded.devGroupId,
          ),
        )
        .toBe(true);
      const researchCollapsed = await sw.evaluate(
        async (gid) => (await chrome.tabGroups.get(gid)).collapsed,
        seeded.researchGroupId,
      );
      expect(researchCollapsed).toBe(false);

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });

  test('supports v1.0 500-tab <60 DOM virtualization benchmark and privacy-scrubbed snapshot JSON export/import/restore', async () => {
    test.setTimeout(60_000);
    const { context, sw, extensionId, userDataDir } = await launchExtension();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    try {
      await context.route(/^https:\/\/example\.com\//, (route) =>
        route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: '<!doctype html><title>Roadmap</title><h1>Roadmap</h1>',
        }),
      );

      // Part A: Seed Roadmap -> Q4 -> dirty URL tab, scrub-export, import, verify no popup recovery banner, restore reusable
      const dirtyUrl =
        'https://example.com/project/roadmap?token=secret123&utm_source=mail#private';
      await sw.evaluate(async (u) => {
        const t = await chrome.tabs.create({ url: u, active: true });
        const gid = await chrome.tabs.group({ tabIds: [t.id!] });
        await chrome.tabGroups.update(gid, { title: 'Roadmap', color: 'blue', collapsed: false });
        return t.id!;
      }, dirtyUrl);

      const popupPage = await context.newPage();
      popupPage.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(`popup: ${msg.text()}`);
      });
      popupPage.on('pageerror', (err) => pageErrors.push(`popup: ${err.message}`));
      await popupPage.goto(`chrome-extension://${extensionId}/popup.html`);
      await expect(popupPage.getByRole('treeitem', { name: /Roadmap/i }).first()).toBeVisible();

      // Create virtual folder Q4 inside Roadmap and move the dirty-URL tab into it
      const roadmapItem = popupPage.getByRole('treeitem', { name: /Roadmap/i }).first();
      await roadmapItem.focus();
      await popupPage.getByRole('button', { name: /new folder/i }).click();
      await expect(popupPage.getByRole('treeitem', { name: /New folder/i }).first()).toBeVisible();
      await popupPage.getByRole('button', { name: /Rename New folder/i }).click();
      const renameBox = popupPage.getByRole('textbox', { name: /rename folder/i });
      await renameBox.fill('Q4');
      await renameBox.press('Enter');
      await expect(popupPage.getByRole('treeitem', { name: /Q4/i }).first()).toBeVisible();

      const tabRow = popupPage.getByRole('treeitem').nth(1);
      const q4Row = popupPage.getByRole('treeitem', { name: /Q4/i }).first();
      await tabRow.dragTo(q4Row, {
        sourcePosition: { x: 100, y: 14 },
        targetPosition: { x: 100, y: 14 },
      });
      await expect(q4Row).toHaveAttribute('aria-expanded', 'true');

      const optionsPage = await context.newPage();
      optionsPage.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(`options: ${msg.text()}`);
      });
      optionsPage.on('pageerror', (err) => pageErrors.push(`options: ${err.message}`));
      await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);
      await optionsPage.getByRole('tab', { name: /snapshots/i }).click();

      await optionsPage.getByRole('switch', { name: /scrub url query parameters/i }).click();
      await optionsPage.getByLabel(/snapshot label/i).fill('Q4 Clean');
      await optionsPage.getByRole('button', { name: /export current workspace json/i }).click();

      const exportedBox = optionsPage.getByLabel(/exported snapshot json/i);
      await expect(exportedBox).toBeVisible();
      const exportedJson = await exportedBox.inputValue();
      expect(exportedJson).toContain('https://example.com/project/roadmap');
      expect(exportedJson).not.toContain('secret123');
      expect(exportedJson).not.toContain('utm_source');
      expect(exportedJson).not.toContain('#private');

      await optionsPage.getByLabel(/snapshot json payload/i).fill(exportedJson);
      await optionsPage.getByLabel(/snapshot label/i).fill('Q4 Clean');
      await optionsPage.getByRole('button', { name: /^import snapshot$/i }).click();
      await expect(optionsPage.getByText('Imported', { exact: true })).toBeVisible();

      // Popup must NOT show crash recovery banner for imported snapshot
      await expect(popupPage.getByText(/snapshot available/i)).not.toBeVisible();

      // Restore Q4 Clean -> recreates scrubbed tab & retains Q4 Clean for reuse
      const tabsBeforeRestore = await sw.evaluate(async () => (await chrome.tabs.query({})).length);
      await optionsPage.getByRole('button', { name: /Restore Q4 Clean/i }).click();
      await expect
        .poll(async () => sw.evaluate(async () => (await chrome.tabs.query({})).length))
        .toBeGreaterThan(tabsBeforeRestore);
      await expect(optionsPage.getByText('Q4 Clean')).toBeVisible();
      const hasScrubbedRestoredTab = await sw.evaluate(async () => {
        const all = await chrome.tabs.query({});
        return all.some((t) => (t.url || t.pendingUrl) === 'https://example.com/project/roadmap');
      });
      expect(hasScrubbedRestoredTab).toBe(true);
      await popupPage.close();
      await optionsPage.close();

      // Part B: 500 real tabs across 10 native Chrome tab groups -> assert < 60 mounted treeitems at top/mid/bottom
      const tSeedStart = Date.now();
      await sw.evaluate(async () => {
        for (let g = 0; g < 10; g++) {
          const ids: number[] = [];
          const batch = await Promise.all(
            Array.from({ length: 50 }, () =>
              chrome.tabs.create({ url: 'about:blank', active: false }),
            ),
          );
          for (const t of batch) {
            if (typeof t.id === 'number') ids.push(t.id);
          }
          const gid = await chrome.tabs.group({ tabIds: ids as [number, ...number[]] });
          await chrome.tabGroups.update(gid, {
            title: `Bench Group ${g + 1}`,
            color: g % 2 === 0 ? 'blue' : 'cyan',
            collapsed: false,
          });
        }
      });
      const seedMs = Date.now() - tSeedStart;

      const tOpenStart = Date.now();
      const popup500 = await context.newPage();
      popup500.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(`popup500: ${msg.text()}`);
      });
      popup500.on('pageerror', (err) => pageErrors.push(`popup500: ${err.message}`));
      await popup500.setViewportSize({ width: 420, height: 560 });
      await popup500.goto(`chrome-extension://${extensionId}/popup.html`);
      await expect
        .poll(async () => {
          const text = await popup500.getByTestId('tab-count-pill').textContent();
          const match = /(\d+)/.exec(text ?? '');
          return match ? Number(match[1]) : 0;
        })
        .toBeGreaterThanOrEqual(500);
      const openMs = Date.now() - tOpenStart;

      const topCount = await popup500.getByRole('treeitem').count();
      expect(topCount).toBeGreaterThan(0);
      expect(topCount).toBeLessThan(60);

      await popup500.evaluate(() => {
        const scroller = document.querySelector('[class*="treeScroll"]');
        if (scroller) scroller.scrollTop = scroller.scrollHeight / 2;
      });
      await popup500.waitForTimeout(100);
      const midCount = await popup500.getByRole('treeitem').count();
      expect(midCount).toBeGreaterThan(0);
      expect(midCount).toBeLessThan(60);

      await popup500.getByRole('treeitem').first().focus();
      await popup500.keyboard.press('End');
      await popup500.waitForTimeout(100);
      const bottomCount = await popup500.getByRole('treeitem').count();
      expect(bottomCount).toBeGreaterThan(0);
      expect(bottomCount).toBeLessThan(60);

      console.log(
        `[benchmark] v1.0 500-tab mounted treeitems: top=${topCount}, mid=${midCount}, bottom=${bottomCount} (seed=${seedMs}ms, open=${openMs}ms)`,
      );

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });

  test('supports v1.1 Zero-AI Assisted Grouping, OAuth redirect deferral & settlement, explainable Popup suggestion Accept with Undo, and Decision Control gates', async () => {
    test.setTimeout(45_000);
    const { context, sw, extensionId, userDataDir } = await launchExtension();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    try {
      const seeded = await sw.evaluate(async () => {
        const devTab = await chrome.tabs.create({
          url: 'https://github.com/acme/nested-tabs/pull/42',
          active: true,
        });
        const devGroupId = await chrome.tabs.group({ tabIds: [devTab.id!] });
        await chrome.tabGroups.update(devGroupId, {
          title: 'Development',
          color: 'blue',
          collapsed: false,
        });
        const oauthTab = await chrome.tabs.create({
          url: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=1&redirect_uri=https://github.com/acme/nested-tabs/issues/51',
          active: false,
        });
        return { devGroupId, oauthTabId: oauthTab.id! };
      });

      const popupPage = await context.newPage();
      popupPage.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(`popup: ${msg.text()}`);
      });
      popupPage.on('pageerror', (err) => pageErrors.push(`popup: ${err.message}`));
      await popupPage.goto(`chrome-extension://${extensionId}/popup.html`);
      await expect(popupPage.getByRole('treeitem', { name: /Development/i }).first()).toBeVisible();

      // OAuth transit tab must NOT trigger a premature suggestion card
      await expect(
        popupPage.getByRole('region', { name: /assisted grouping suggestions/i }),
      ).not.toBeVisible();

      // Settle tab onto matching GitHub repo issue -> explainable suggestion card appears
      await sw.evaluate(async (tabId) => {
        await chrome.tabs.update(tabId, {
          url: 'https://github.com/acme/nested-tabs/issues/51',
        });
      }, seeded.oauthTabId);

      const tray = popupPage.getByRole('region', { name: /assisted grouping suggestions/i });
      await expect(tray).toBeVisible();
      await expect(tray).toContainText('Development');
      await expect(tray).toContainText('Same repo github.com/acme/nested-tabs');

      // Accept moves tab into native Chrome Development group
      await tray.getByRole('button', { name: /^Accept$/i }).click();
      await expect
        .poll(async () =>
          sw.evaluate(async (tid) => (await chrome.tabs.get(tid)).groupId, seeded.oauthTabId),
        )
        .toBe(seeded.devGroupId);
      await expect(tray).not.toBeVisible();

      // Undo returns tab back to ungrouped and restores suggestion card
      const undoBtn = popupPage.getByRole('button', { name: /Undo: Accept grouping suggestion/i });
      await expect(undoBtn).toBeEnabled();
      await undoBtn.click();
      await expect
        .poll(async () =>
          sw.evaluate(async (tid) => (await chrome.tabs.get(tid)).groupId, seeded.oauthTabId),
        )
        .toBe(-1);
      await expect(tray).toBeVisible();

      // Decision Studio Decision Control tab switches Manual Only vs Assisted live
      const optionsPage = await context.newPage();
      optionsPage.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(`options: ${msg.text()}`);
      });
      optionsPage.on('pageerror', (err) => pageErrors.push(`options: ${err.message}`));
      await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);
      await optionsPage.getByRole('tab', { name: /decision control/i }).click();
      await expect(optionsPage.getByText(/planned for v1\.1/i)).not.toBeVisible();

      await optionsPage.getByRole('button', { name: /manual only/i }).click();
      await expect(tray).not.toBeVisible();

      await optionsPage.getByRole('button', { name: /assisted \(recommended\)/i }).click();
      await expect(tray).toBeVisible();

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });

  test('supports v1.2 Opt-in Smart Auto Grouping with manual-lock on Undo, canonical duplicate URL badges, Live URL Decision Simulator, and protected idle tabs.discard()', async () => {
    test.setTimeout(45_000);
    const { context, sw, extensionId, userDataDir } = await launchExtension();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    try {
      const seeded = await sw.evaluate(async () => {
        const devTab = await chrome.tabs.create({
          url: 'https://github.com/acme/nested-tabs/pull/42',
          active: true,
        });
        const devGroupId = await chrome.tabs.group({ tabIds: [devTab.id!] });
        await chrome.tabGroups.update(devGroupId, {
          title: 'Development',
          color: 'blue',
          collapsed: false,
        });
        await chrome.tabs.create({
          url: 'https://example.com/docs/guide?utm_source=mail#top',
          active: false,
        });
        await chrome.tabs.create({
          url: 'https://example.com/docs/guide?utm_medium=chat',
          active: false,
        });
        return { devTabId: devTab.id!, devGroupId };
      });

      const popupPage = await context.newPage();
      popupPage.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(`popup: ${msg.text()}`);
      });
      popupPage.on('pageerror', (err) => pageErrors.push(`popup: ${err.message}`));
      await popupPage.goto(`chrome-extension://${extensionId}/popup.html`);
      await expect(popupPage.getByRole('treeitem', { name: /Development/i }).first()).toBeVisible();

      const swListeners = await sw.evaluate(() => ({
        createdNavTarget: chrome.webNavigation.onCreatedNavigationTarget.hasListeners(),
        committed: chrome.webNavigation.onCommitted.hasListeners(),
        alarm: chrome.alarms.onAlarm.hasListeners(),
      }));
      expect(swListeners).toEqual({
        createdNavTarget: true,
        committed: true,
        alarm: true,
      });

      // Canonical duplicate URL badges render for the two tracking-param duplicates
      await expect
        .poll(async () => popupPage.getByText('dup ×2').count())
        .toBeGreaterThanOrEqual(2);

      // Options / Decision Studio: zero Planned for v1.2 placeholders + graduated Simulator
      const optionsPage = await context.newPage();
      optionsPage.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(`options: ${msg.text()}`);
      });
      optionsPage.on('pageerror', (err) => pageErrors.push(`options: ${err.message}`));
      await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);
      await expect(optionsPage.getByText(/planned for v1\.2/i)).not.toBeVisible();

      await optionsPage.getByRole('tab', { name: /simulator/i }).click();
      await optionsPage
        .getByLabel(/candidate url/i)
        .fill('https://github.com/acme/nested-tabs/issues/77');
      await optionsPage.getByRole('button', { name: /evaluate url/i }).click();
      const simRegion = optionsPage.getByRole('region', { name: /simulation result/i });
      await expect(simRegion).toBeVisible();
      await expect(simRegion).toContainText('Development');
      await expect(
        simRegion.getByRole('table', { name: /simulated signal breakdown/i }),
      ).toBeVisible();

      // Enable Smart Auto (New Only) with 250ms settle debounce and 55 auto gate
      await optionsPage.getByRole('tab', { name: /decision control/i }).click();
      const autoGateSlider = optionsPage.getByLabel(/auto-assign score gate/i);
      await autoGateSlider.fill('55');
      await expect(optionsPage.getByText('55', { exact: true }).first()).toBeVisible();
      const debounceSlider = optionsPage.getByLabel(/navigation settle debounce/i);
      await debounceSlider.fill('250');
      await expect(optionsPage.getByText('250 ms')).toBeVisible();
      await optionsPage.getByRole('button', { name: /smart auto/i }).click();
      await expect(optionsPage.getByRole('button', { name: /smart auto/i })).toHaveAttribute(
        'aria-pressed',
        'true',
      );

      // Open a new background ungrouped tab matching Development repo
      const newTabId = await sw.evaluate(async () => {
        const created = await chrome.tabs.create({
          url: 'https://github.com/acme/nested-tabs/issues/77',
          active: false,
        });
        return created.id!;
      });

      await expect
        .poll(
          async () => sw.evaluate(async (tid) => (await chrome.tabs.get(tid)).groupId, newTabId),
          { timeout: 10_000 },
        )
        .toBe(seeded.devGroupId);

      // Undo Smart Auto -> moves back to Ungrouped and acquires manual-override lock
      const undoBtn = popupPage.getByRole('button', { name: /Undo: Smart Auto: Development/i });
      await expect(undoBtn).toBeEnabled();
      await undoBtn.click();
      await expect
        .poll(async () =>
          sw.evaluate(async (tid) => (await chrome.tabs.get(tid)).groupId, newTabId),
        )
        .toBe(-1);
      await expect(popupPage.getByText('Locked').first()).toBeVisible();

      // Wait past settle debounce and confirm locked tab stays ungrouped
      await popupPage.waitForTimeout(450);
      const groupIdAfterWait = await sw.evaluate(
        async (tid) => (await chrome.tabs.get(tid)).groupId,
        newTabId,
      );
      expect(groupIdAfterWait).toBe(-1);

      // Discard idle tabs now must never discard the active tab
      await optionsPage.getByRole('button', { name: /discard idle tabs now/i }).click();
      await expect(optionsPage.getByText(/Discarded \d+ idle tab\(s\)\./i)).toBeVisible();
      const activeDiscarded = await sw.evaluate(
        async (tid) => Boolean((await chrome.tabs.get(tid)).discarded),
        seeded.devTabId,
      );
      expect(activeDiscarded).toBe(false);

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });

  test('supports v1.2+ RAM-only session diagnostics and Copy Diagnostics in Options Studio without leaking URLs or titles', async () => {
    const { context, sw, extensionId, userDataDir } = await launchExtension();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    try {
      await sw.evaluate(async () => {
        await chrome.tabs.create({
          url: 'https://example.com/?secret_token=e2e_diag_check',
          active: false,
        });
      });

      const popupPage = await context.newPage();
      popupPage.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(`popup: ${msg.text()}`);
      });
      popupPage.on('pageerror', (err) => pageErrors.push(`popup: ${err.message}`));
      await popupPage.goto(`chrome-extension://${extensionId}/popup.html`);
      await expect(popupPage.getByRole('tree')).toBeVisible();

      const optionsPage = await context.newPage();
      optionsPage.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(`options: ${msg.text()}`);
      });
      optionsPage.on('pageerror', (err) => pageErrors.push(`options: ${err.message}`));
      await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);
      await optionsPage.getByRole('tab', { name: /tree & worker/i }).click();

      const diagSection = optionsPage.getByRole('region', { name: /session diagnostics/i });
      await expect(diagSection).toBeVisible();
      await expect
        .poll(async () => {
          await diagSection.getByRole('button', { name: /^refresh$/i }).click();
          const text = await diagSection.textContent();
          return /sw\.hydrate|sw\.reconcile|sw\.port/.test(text ?? '');
        })
        .toBe(true);

      await diagSection.getByRole('button', { name: /show json preview/i }).click();
      const preview = diagSection.getByRole('textbox', { name: /diagnostics json preview/i });
      await expect(preview).toBeVisible();
      const rawJson = await preview.inputValue();
      const parsed = JSON.parse(rawJson) as {
        format: string;
        version: number;
        extensionVersion: string;
        summary: { recordCount: number; errorCount: number };
        records: unknown[];
      };
      const expectedVersion = (
        JSON.parse(readFileSync(resolve(DIST_DIR, 'manifest.json'), 'utf8')) as { version: string }
      ).version;
      expect(parsed.format).toBe('nested-tabs-diagnostics');
      expect(parsed.version).toBe(1);
      expect(parsed.extensionVersion).toBe(expectedVersion);
      expect(parsed.records.length).toBeGreaterThan(0);
      expect(parsed.summary.recordCount).toBe(parsed.records.length);
      expect(rawJson).not.toContain('example.com');
      expect(rawJson).not.toContain('secret_token');
      expect(rawJson).not.toContain('e2e_diag_check');

      await diagSection.getByRole('button', { name: /copy diagnostics/i }).click();
      await expect(diagSection.getByRole('status')).toHaveText(
        /copied \d+ diagnostic|clipboard unavailable/i,
      );

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });
});
