import { describe, expect, it } from 'vitest';
import { createFakeBrowser, createMemoryDriver, startController } from './helpers/fake-browser';

async function startWithOneTab() {
  const browser = createFakeBrowser();
  browser.addTab({ id: 1, url: 'https://a.test/', active: true });
  const memory = createMemoryDriver();
  const controller = await startController(browser, memory);
  return { memory, controller };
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
