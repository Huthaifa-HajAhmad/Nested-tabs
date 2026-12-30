import { describe, expect, it } from 'vitest';
import { SCHEDULED_SNAPSHOT_ALARM_NAME } from '../../src/core/protocol';
import {
  createFakeBrowser,
  createMemoryDriver,
  settleEvents,
  startController,
} from './helpers/fake-browser';

const HOUR_MS = 60 * 60 * 1000;

async function setup() {
  const browser = createFakeBrowser();
  browser.addTab({ id: 1, url: 'https://a.test/', active: true });
  const memory = createMemoryDriver();
  const controller = await startController(browser, memory);
  const fireAlarm = async () => {
    controller.handleExternalEvent({ type: 'alarm.fired', name: SCHEDULED_SNAPSHOT_ALARM_NAME });
    await settleEvents(controller);
  };
  const scheduled = () =>
    [...memory.recovery.values()].filter((e) => e.meta.reason === 'scheduled');
  return { browser, controller, fireAlarm, scheduled };
}

describe('scheduled snapshots', () => {
  it('saves one snapshot per interval, however often the alarm fires', async () => {
    const { browser, fireAlarm, scheduled } = await setup();
    await fireAlarm();
    await fireAlarm();
    expect(scheduled()).toHaveLength(1);

    browser.advance(25 * HOUR_MS);
    await fireAlarm();
    expect(scheduled()).toHaveLength(2);
  });

  it('keeps the seven newest and never drops the copy from the first install', async () => {
    const { browser, controller, fireAlarm, scheduled } = await setup();
    for (let day = 0; day < 9; day += 1) {
      browser.advance(25 * HOUR_MS);
      await fireAlarm();
    }
    expect(scheduled()).toHaveLength(7);
    const reasons = controller.getState().recoverySnapshots!.map((m) => m.reason);
    expect(reasons).toContain('baseline');
  });

  it('stops when the user turns the schedule off', async () => {
    const { browser, controller, fireAlarm, scheduled } = await setup();
    expect(browser.alarms.has(SCHEDULED_SNAPSHOT_ALARM_NAME)).toBe(true);

    await controller.executeCommand({
      type: 'updatePreferences',
      patch: { snapshots: { scheduleEnabled: false } },
    });
    await fireAlarm();

    expect(browser.alarms.has(SCHEDULED_SNAPSHOT_ALARM_NAME)).toBe(false);
    expect(scheduled()).toHaveLength(0);
  });
});
