import { expect, it } from 'vitest';
import { createFakeBrowser, createMemoryDriver, startController } from './helpers/fake-browser';

async function startWithTab() {
  const browser = createFakeBrowser();
  browser.addTab({ id: 1, url: 'https://a.test/', active: true });
  return startController(browser, createMemoryDriver());
}

async function exportChangedSettings() {
  const source = await startWithTab();
  await source.executeCommand({
    type: 'updatePreferences',
    patch: { snapshots: { scheduleEnabled: false } },
  });
  const exported = await source.executeCommand({
    type: 'exportSnapshotJson',
    includePreferences: true,
  });
  if (!exported.ok || !exported.exportedJson) throw new Error('Export failed');
  return exported.exportedJson;
}

it.each([
  [true, false],
  [false, true],
])('settings move to another profile only when asked (asked: %s)', async (asked, scheduled) => {
  const json = await exportChangedSettings();
  const target = await startWithTab();

  const result = await target.executeCommand({
    type: 'importSnapshotJson',
    json,
    importPreferences: asked,
  });

  expect(result.ok).toBe(true);
  expect(target.getState().preferences.snapshots.scheduleEnabled).toBe(scheduled);
});

it('keeps the local keep-open list when a file contains one from another browser', async () => {
  const bundle = JSON.parse(await exportChangedSettings());
  bundle.preferences.focus.keepOpenGroupIds = ['foreign'];
  const target = await startWithTab();
  await target.executeCommand({
    type: 'updatePreferences',
    patch: { focus: { keepOpenGroupIds: ['mine'] } },
  });

  await target.executeCommand({
    type: 'importSnapshotJson',
    json: JSON.stringify(bundle),
    importPreferences: true,
  });

  expect(target.getState().preferences.focus.keepOpenGroupIds).toEqual(['mine']);
});
