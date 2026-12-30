import { afterEach, describe, expect, it, vi } from 'vitest';
import { IDLE_DISCARD_ALARM_NAME, LOCAL_PREFERENCES_KEY } from '../../src/core/protocol';

type AnyListener = (...args: unknown[]) => unknown;

function makeEvent() {
  const listeners: AnyListener[] = [];
  return {
    listeners,
    addListener: vi.fn((fn: AnyListener) => {
      listeners.push(fn);
    }),
    emit(...args: unknown[]) {
      for (const fn of listeners) fn(...args);
    },
  };
}

function createFakeChrome(options: {
  localPrefs?: unknown;
  tabs?: Array<Record<string, unknown>>;
} = {}) {
  const local = new Map<string, unknown>();
  if (options.localPrefs !== undefined) {
    local.set(LOCAL_PREFERENCES_KEY, options.localPrefs);
  }
  const session = new Map<string, unknown>();
  const tabsList = options.tabs ?? [
    {
      id: 1,
      windowId: 1,
      index: 0,
      title: 'Idle Tab',
      url: 'https://example.com/idle',
      pinned: false,
      active: false,
      groupId: -1,
      audible: false,
      mutedInfo: { muted: false },
      discarded: false,
      autoDiscardable: true,
      lastAccessed: 0,
    },
  ];

  const events = {
    runtimeOnConnect: makeEvent(),
    runtimeOnMessage: makeEvent(),
    tabsOnCreated: makeEvent(),
    tabsOnRemoved: makeEvent(),
    tabsOnMoved: makeEvent(),
    tabsOnAttached: makeEvent(),
    tabsOnDetached: makeEvent(),
    tabsOnActivated: makeEvent(),
    tabsOnUpdated: makeEvent(),
    tabsOnReplaced: makeEvent(),
    tabGroupsOnCreated: makeEvent(),
    tabGroupsOnRemoved: makeEvent(),
    tabGroupsOnMoved: makeEvent(),
    tabGroupsOnUpdated: makeEvent(),
    windowsOnCreated: makeEvent(),
    windowsOnRemoved: makeEvent(),
    windowsOnFocusChanged: makeEvent(),
    storageOnChanged: makeEvent(),
    webNavOnCreatedNavigationTarget: makeEvent(),
    webNavOnCommitted: makeEvent(),
    alarmsOnAlarm: makeEvent(),
    runtimeOnInstalled: makeEvent(),
  };

  const tabsQuery = vi.fn(async () => tabsList.map((t) => ({ ...t })));
  const tabsDiscard = vi.fn(async (tabId: number) => {
    const found = tabsList.find((t) => t.id === tabId);
    if (found) found.discarded = true;
  });
  const alarmsGet = vi.fn(async () => undefined);
  const alarmsCreate = vi.fn(async () => {});
  const alarmsClear = vi.fn(async () => true);

  const fakeChrome = {
    runtime: {
      id: 'nested-tabs-test-ext',
      onConnect: events.runtimeOnConnect,
      onMessage: events.runtimeOnMessage,
      onInstalled: events.runtimeOnInstalled,
      getURL: (path: string) => `chrome-extension://nested-tabs-test-ext/${path}`,
    },
    tabs: {
      onCreated: events.tabsOnCreated,
      onRemoved: events.tabsOnRemoved,
      onMoved: events.tabsOnMoved,
      onAttached: events.tabsOnAttached,
      onDetached: events.tabsOnDetached,
      onActivated: events.tabsOnActivated,
      onUpdated: events.tabsOnUpdated,
      onReplaced: events.tabsOnReplaced,
      query: tabsQuery,
      discard: tabsDiscard,
      get: vi.fn(async (id: number) => tabsList.find((t) => t.id === id)),
      update: vi.fn(async () => ({})),
      remove: vi.fn(async () => {}),
      move: vi.fn(async () => ({})),
      group: vi.fn(async () => 1),
      ungroup: vi.fn(async () => {}),
      create: vi.fn(async () => ({})),
    },
    tabGroups: {
      onCreated: events.tabGroupsOnCreated,
      onRemoved: events.tabGroupsOnRemoved,
      onMoved: events.tabGroupsOnMoved,
      onUpdated: events.tabGroupsOnUpdated,
      query: vi.fn(async () => []),
      get: vi.fn(async () => null),
      update: vi.fn(async () => ({})),
    },
    windows: {
      onCreated: events.windowsOnCreated,
      onRemoved: events.windowsOnRemoved,
      onFocusChanged: events.windowsOnFocusChanged,
      getAll: vi.fn(async () => [{ id: 1, focused: true }]),
      update: vi.fn(async () => ({})),
    },
    storage: {
      onChanged: events.storageOnChanged,
      local: {
        get: vi.fn(async (key: string) => ({ [key]: local.get(key) })),
        set: vi.fn(async (items: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(items)) local.set(k, v);
        }),
      },
      session: {
        get: vi.fn(async (key: string) => ({ [key]: session.get(key) })),
        set: vi.fn(async (items: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(items)) session.set(k, v);
        }),
      },
    },
    webNavigation: {
      onCreatedNavigationTarget: events.webNavOnCreatedNavigationTarget,
      onCommitted: events.webNavOnCommitted,
    },
    alarms: {
      onAlarm: events.alarmsOnAlarm,
      get: alarmsGet,
      create: alarmsCreate,
      clear: alarmsClear,
    },
  };

  return {
    fakeChrome,
    events,
    tabsQuery,
    tabsDiscard,
    alarmsCreate,
  };
}

async function flushAsync(ms = 30) {
  await vi.advanceTimersByTimeAsync(ms);
}

describe('src/background/index.ts MV3 entrypoint wiring', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it('synchronously registers all required MV3 listeners including webNavigation.onCommitted and alarms.onAlarm before hydration resolves', async () => {
    vi.useFakeTimers();
    vi.resetModules();
    let releaseHydration!: () => void;
    const hydrationGate = new Promise<void>((resolve) => {
      releaseHydration = resolve;
    });
    const mock = createFakeChrome();
    mock.fakeChrome.storage.local.get = vi.fn(async (key: string) => {
      await hydrationGate;
      return { [key]: undefined };
    });
    vi.stubGlobal('chrome', mock.fakeChrome);

    await import('../../src/background/index');

    expect(mock.events.runtimeOnConnect.addListener).toHaveBeenCalledTimes(1);
    expect(mock.events.runtimeOnMessage.addListener).toHaveBeenCalledTimes(1);
    expect(mock.events.tabsOnCreated.addListener).toHaveBeenCalledTimes(1);
    expect(mock.events.tabsOnRemoved.addListener).toHaveBeenCalledTimes(1);
    expect(mock.events.tabsOnMoved.addListener).toHaveBeenCalledTimes(1);
    expect(mock.events.tabsOnAttached.addListener).toHaveBeenCalledTimes(1);
    expect(mock.events.tabsOnDetached.addListener).toHaveBeenCalledTimes(1);
    expect(mock.events.tabsOnActivated.addListener).toHaveBeenCalledTimes(1);
    expect(mock.events.tabsOnUpdated.addListener).toHaveBeenCalledTimes(1);
    expect(mock.events.tabsOnReplaced.addListener).toHaveBeenCalledTimes(1);
    expect(mock.events.tabGroupsOnCreated.addListener).toHaveBeenCalledTimes(1);
    expect(mock.events.tabGroupsOnRemoved.addListener).toHaveBeenCalledTimes(1);
    expect(mock.events.tabGroupsOnMoved.addListener).toHaveBeenCalledTimes(1);
    expect(mock.events.tabGroupsOnUpdated.addListener).toHaveBeenCalledTimes(1);
    expect(mock.events.windowsOnCreated.addListener).toHaveBeenCalledTimes(1);
    expect(mock.events.windowsOnRemoved.addListener).toHaveBeenCalledTimes(1);
    expect(mock.events.windowsOnFocusChanged.addListener).toHaveBeenCalledTimes(1);
    expect(mock.events.storageOnChanged.addListener).toHaveBeenCalledTimes(1);
    expect(mock.events.webNavOnCreatedNavigationTarget.addListener).toHaveBeenCalledTimes(1);
    expect(mock.events.webNavOnCommitted.addListener).toHaveBeenCalledTimes(1);
    expect(mock.events.alarmsOnAlarm.addListener).toHaveBeenCalledTimes(1);
    expect(mock.events.runtimeOnInstalled.addListener).toHaveBeenCalledTimes(1);

    // Confirm hydration was still pending during registration assertions
    expect(mock.tabsQuery).not.toHaveBeenCalled();

    releaseHydration();
    await flushAsync(200);
  });

  it('forwards main-frame webNavigation.onCommitted to trigger reconcile and alarms.onAlarm to discard idle tabs', async () => {
    vi.useFakeTimers();
    vi.resetModules();
    vi.setSystemTime(new Date('2026-12-29T10:00:00.000Z'));

    const mock = createFakeChrome({
      localPrefs: {
        lifecycle: {
          idleDiscardEnabled: true,
          idleDiscardMinutes: 5,
          showDuplicateBadges: true,
        },
      },
      tabs: [
        {
          id: 1,
          windowId: 1,
          index: 0,
          title: 'Active Tab',
          url: 'https://example.com/active',
          pinned: false,
          active: true,
          groupId: -1,
          audible: false,
          mutedInfo: { muted: false },
          discarded: false,
          autoDiscardable: true,
          lastAccessed: Date.now(),
        },
        {
          id: 2,
          windowId: 1,
          index: 1,
          title: 'Old Idle Tab',
          url: 'https://example.com/old',
          pinned: false,
          active: false,
          groupId: -1,
          audible: false,
          mutedInfo: { muted: false },
          discarded: false,
          autoDiscardable: true,
          lastAccessed: Date.now() - 60 * 60_000,
        },
      ],
    });
    vi.stubGlobal('chrome', mock.fakeChrome);

    await import('../../src/background/index');
    await flushAsync(100);
    expect(mock.alarmsCreate).toHaveBeenCalledWith(IDLE_DISCARD_ALARM_NAME, { periodInMinutes: 5 });

    mock.tabsQuery.mockClear();
    // Subframe commit should be ignored
    mock.events.webNavOnCommitted.emit({
      tabId: 2,
      frameId: 1,
      url: 'https://subframe.example/',
    });
    await flushAsync(150);
    expect(mock.tabsQuery).not.toHaveBeenCalled();

    // Main-frame commit triggers reconcile
    mock.events.webNavOnCommitted.emit({
      tabId: 2,
      frameId: 0,
      url: 'https://example.com/settled',
    });
    await flushAsync(150);
    expect(mock.tabsQuery).toHaveBeenCalled();

    // Unrelated alarm names are ignored
    mock.events.alarmsOnAlarm.emit({ name: 'unrelated-alarm' });
    await flushAsync(150);
    expect(mock.tabsDiscard).not.toHaveBeenCalled();

    // Idle discard alarm discards eligible tab 2 but not active tab 1
    mock.events.alarmsOnAlarm.emit({ name: IDLE_DISCARD_ALARM_NAME });
    await flushAsync(150);
    expect(mock.tabsDiscard).toHaveBeenCalledWith(2);
    expect(mock.tabsDiscard).not.toHaveBeenCalledWith(1);
  });
});
