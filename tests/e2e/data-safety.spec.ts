import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type BrowserContext, type Page, type Worker } from '@playwright/test';
import type { CommandResult, WorkspaceCommand } from '../../src/core/protocol';
import type { TreeNode, WorkspaceState } from '../../src/core/types';
import {
  describeTabs,
  launchProfile,
  loadNestedTabs,
  loadObserver,
  startPages,
} from './support/browser';

let profileDir: string;
let context: BrowserContext;
let server: Server;
let pageUrl: (name: string) => string;
let problems: string[];

test.beforeEach(async () => {
  profileDir = mkdtempSync(join(tmpdir(), 'nested-tabs-safety-'));
  ({ server, url: pageUrl } = await startPages());
  problems = [];
});

test.afterEach(async () => {
  await context.close();
  server.close();
  rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

async function openControls(id: string): Promise<Page> {
  const page = await context.newPage();
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto(`chrome-extension://${id}/options.html`);
  await expect(page.getByText('Worker live')).toBeVisible();
  return page;
}

const send = (page: Page, payload: WorkspaceCommand) =>
  page.evaluate(
    async (command) =>
      (await chrome.runtime.sendMessage({
        type: 'command',
        commandId: crypto.randomUUID(),
        payload: command,
      })) as CommandResult & { snapshotId?: string },
    payload,
  );

const readState = (page: Page) =>
  page.evaluate(async () => {
    const stored = await chrome.storage.session.get('nt_session_summary_v1');
    return stored.nt_session_summary_v1 as WorkspaceState;
  });

function outline(nodes: TreeNode[]): string[] {
  return nodes.map((n) => {
    const name = n.kind === 'folder' ? `${n.title}/` : new URL(n.url).pathname;
    return n.children.length > 0 ? `${name}(${outline(n.children).join(' ')})` : name;
  });
}

/** Every loose or grouped item that has something inside it, over all windows. */
const nested = async (page: Page) =>
  (await readState(page)).windows
    .flatMap((w) => outline([...w.groups.flatMap((g) => g.children), ...w.ungrouped]))
    .filter((line) => line.includes('('));

async function nodeIdOf(page: Page, path: string): Promise<string> {
  const find = (nodes: TreeNode[]): TreeNode | undefined => {
    for (const n of nodes) {
      const hit = n.kind === 'tab' && new URL(n.url).pathname === path ? n : find(n.children);
      if (hit) return hit;
    }
    return undefined;
  };
  let nodeId = '';
  await expect
    .poll(async () => {
      const { windows } = await readState(page);
      const roots = windows.flatMap((w) => [
        ...w.groups.flatMap((g) => g.children),
        ...w.ungrouped,
      ]);
      nodeId = find(roots)?.nodeId ?? '';
      return nodeId;
    })
    .not.toBe('');
  return nodeId;
}

/** Two windows. The first has a group "Work" with /a and /b, then /loose. The second has /c, /d. */
async function openTwoWindows(observer: Worker) {
  await observer.evaluate(
    async (urls) => {
      const [first] = await chrome.windows.getAll();
      const open = (windowId: number, url: string) =>
        chrome.tabs.create({ windowId, url, active: false });
      const a = await open(first!.id!, urls.a!);
      const b = await open(first!.id!, urls.b!);
      await chrome.tabs.create({ windowId: first!.id!, url: urls.loose!, openerTabId: a.id! });
      const groupId = await chrome.tabs.group({
        tabIds: [a.id!, b.id!],
        createProperties: { windowId: first!.id! },
      });
      await chrome.tabGroups.update(groupId, { title: 'Work', color: 'blue' });
      const second = await chrome.windows.create({ url: urls.c!, focused: false });
      await open(second!.id!, urls.d!);
    },
    Object.fromEntries(['a', 'b', 'loose', 'c', 'd'].map((n) => [n, pageUrl(n)])),
  );
  await expect
    .poll(async () => (await describeTabs(observer)).join())
    .toMatch(/\/a \[Work\].*\/b \[Work\].*\/loose.*\/c.*\/d/);
}

test('installing moves nothing, saves a copy and opens the welcome page', async () => {
  context = await launchProfile(profileDir);
  const observer = await loadObserver(context);
  await openTwoWindows(observer);
  const before = await describeTabs(observer);

  const { id } = await loadNestedTabs(context);

  const welcome = await expect
    .poll(() => context.pages().find((p) => p.url().endsWith('options.html#welcome')))
    .toBeDefined()
    .then(() => context.pages().find((p) => p.url().endsWith('options.html#welcome'))!);
  await expect(welcome.getByRole('heading', { name: 'Nested Tabs is ready' })).toBeVisible();
  await welcome.getByRole('button', { name: 'Show saved snapshots' }).click();
  await expect(welcome.getByText('Before Nested Tabs')).toBeVisible();
  const after = (await describeTabs(observer)).filter((line) => !line.includes('/options.html'));
  expect(after).toEqual(before);
  expect(id).toBeTruthy();
});

test('folders and Undo survive closing and reopening the whole browser', async () => {
  let page: Page;
  const nest = async (child: string, parent: string) =>
    send(page, {
      type: 'moveNodeToParent',
      nodeId: await nodeIdOf(page, child),
      targetParentId: await nodeIdOf(page, parent),
    });

  const firstId = await test.step('build folders', async () => {
    context = await launchProfile(profileDir);
    await openTwoWindows(await loadObserver(context));
    const { id } = await loadNestedTabs(context);
    page = await openControls(id);
    expect(await nest('/d', '/c')).toMatchObject({ ok: true });
    expect(await nest('/b', '/a')).toMatchObject({ ok: true });
    await expect.poll(() => nested(page)).toEqual(['/a(/b)', '/c(/d)']);
    await page.waitForTimeout(500);
    return id;
  });
  await test.step('close the browser', () => context.close());
  await test.step('open the browser again', async () => {
    context = await launchProfile(profileDir, { reopenTabs: true });
  });
  await test.step('wait for the old tabs', async () => {
    // Edge loads reopened background tabs late, so ask the browser and not Playwright.
    const observer = await loadObserver(context);
    await expect.poll(async () => (await describeTabs(observer)).join()).toMatch(/\/a.*\/c.*\/d/);
  });
  await test.step('find the folders again', async () => {
    const { id } = await loadNestedTabs(context);
    expect(id).toBe(firstId);
    page = await openControls(id);
    await expect.poll(async () => (await nested(page)).sort()).toEqual(['/a(/b)', '/c(/d)']);
  });
  await test.step('undo the last change', async () => {
    expect(await send(page, { type: 'undo' })).toMatchObject({ ok: true });
    await expect.poll(() => nested(page)).toEqual(['/c(/d)']);
  });
  expect(problems).toEqual([]);
});

test('a closed window gets its folders back when the browser reopens it', async () => {
  context = await launchProfile(profileDir);
  const observer = await loadObserver(context);
  await openTwoWindows(observer);
  const { id } = await loadNestedTabs(context);
  const page = await openControls(id);
  await send(page, {
    type: 'moveNodeToParent',
    nodeId: await nodeIdOf(page, '/d'),
    targetParentId: await nodeIdOf(page, '/c'),
  });
  await expect.poll(() => nested(page)).toEqual(['/c(/d)']);

  await observer.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url });
    await chrome.windows.remove(tab!.windowId);
  }, pageUrl('c'));
  await expect.poll(async () => (await readState(page)).windows.length).toBe(1);
  await observer.evaluate(async () => void (await chrome.sessions.restore()));

  await expect.poll(() => nested(page)).toEqual(['/c(/d)']);
  expect(problems).toEqual([]);
});

test('restoring opens the saved windows again and leaves the open ones alone', async () => {
  context = await launchProfile(profileDir);
  const observer = await loadObserver(context);
  await openTwoWindows(observer);
  await observer.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url });
    await chrome.tabs.update(tab!.id!, { pinned: true });
  }, pageUrl('c'));
  const { id } = await loadNestedTabs(context);
  const page = await openControls(id);
  await page.getByRole('tab', { name: 'Snapshots' }).click();
  const before = await describeTabs(observer);

  await page.getByRole('button', { name: 'Restore Before Nested Tabs' }).click();
  // Five pages and the blank tab the browser started with.
  await expect(page.getByText(/All 6 tabs are open already/)).toBeVisible();
  await page.getByRole('button', { name: 'Open all 6 tabs' }).click();

  // Snapshots keep the order of the tree: groups first, then loose tabs.
  await expect
    .poll(async () => (await describeTabs(observer)).filter((line) => /^[34] /.test(line)))
    .toEqual(['3 /a [Work]', '3 /b [Work]', '3 blank', '3 /loose', '4 /c pinned', '4 /d']);
  expect((await describeTabs(observer)).filter((line) => /^[12] /.test(line))).toEqual(before);
  // Restored background tabs are unloaded, but they still know their page.
  await expect
    .poll(() =>
      observer.evaluate(async (url) => {
        const copies = await chrome.tabs.query({ url });
        return copies.some((t) => t.discarded);
      }, pageUrl('b')),
    )
    .toBe(true);
  expect(problems).toEqual([]);
});
