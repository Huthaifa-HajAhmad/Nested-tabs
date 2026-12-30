import { describe, expect, it } from 'vitest';
import { SESSION_DIAGNOSTICS_KEY, SESSION_SUMMARY_KEY } from '../../src/core/protocol';
import { createFakeBrowser, createMemoryDriver, startController } from './helpers/fake-browser';

async function startWithOneTab() {
  const browser = createFakeBrowser();
  browser.addTab({ id: 1, url: 'https://a.test/', active: true });
  const memory = createMemoryDriver();
  const controller = await startController(browser, memory);
  return { browser, memory, controller };
}

describe('saving and deleting snapshots', () => {
  it('reports a manual snapshot that could not be written', async () => {
    const { memory, controller } = await startWithOneTab();
    memory.driver.putRecovery = async () => {
      throw new Error('QuotaExceededError');
    };

    const res = await controller.executeCommand({ type: 'createManualSnapshot', label: 'Mine' });

    expect(res).toMatchObject({ ok: false, error: { code: 'STORAGE_WRITE_FAILED' } });
  });

  it('reports a snapshot that could not be deleted', async () => {
    const { memory, controller } = await startWithOneTab();
    const saved = await controller.executeCommand({ type: 'createManualSnapshot' });
    const snapshotId = saved.ok ? saved.snapshotId! : '';
    memory.driver.deleteRecovery = async () => {
      throw new Error('InvalidStateError');
    };

    const res = await controller.executeCommand({ type: 'dismissRecoverySnapshot', snapshotId });

    expect(res).toMatchObject({ ok: false, error: { code: 'STORAGE_WRITE_FAILED' } });
  });
});

describe('saving in the background', () => {
  it.each([
    ['the tree', 'putLatest'],
    ['the Undo history', 'putUndoJournal'],
  ] as const)('lists a failed save of %s in the diagnostics', async (_what, method) => {
    const { browser, memory, controller } = await startWithOneTab();
    memory.driver[method] = async () => {
      throw new Error('QuotaExceededError');
    };

    await controller.executeCommand({ type: 'createFolder', windowId: 1, title: 'New' });
    await new Promise((resolve) => setTimeout(resolve, 5));

    expect(browser.session.get(SESSION_DIAGNOSTICS_KEY)).toMatchObject({
      records: expect.arrayContaining([
        expect.objectContaining({
          kind: 'sw.storage',
          outcome: 'error',
          errorCode: 'STORAGE_WRITE_FAILED',
        }),
      ]),
    });
  });

  it('lists a failed save of session data in the diagnostics', async () => {
    const { browser, controller } = await startWithOneTab();
    const write = browser.adapter.setSessionStorage;
    browser.adapter.setSessionStorage = async (key, value) => {
      if (key === SESSION_SUMMARY_KEY) throw new Error('QuotaExceededError');
      await write(key, value);
    };

    await controller.executeCommand({ type: 'createFolder', windowId: 1, title: 'New' });
    await new Promise((resolve) => setTimeout(resolve, 5));

    expect(JSON.stringify(browser.session.get(SESSION_DIAGNOSTICS_KEY))).toContain(
      'STORAGE_WRITE_FAILED',
    );
  });
});
