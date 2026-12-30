import { describe, expect, it, vi } from 'vitest';
import {
  registerServiceWorkerRuntime,
  type ChromeRuntimeLike,
} from '../../src/background/bootstrap';
import {
  LOCAL_PREFERENCES_KEY,
  PORT_NAME,
  SESSION_BINDINGS_KEY,
  type ServerMessage,
} from '../../src/core/protocol';
import { createWorkspaceController } from '../../src/background/store';
import type { ChromePlatformAdapter, ChromePortLike } from '../../src/background/chrome-adapter';
import type { ChromeTabSnapshot } from '../../src/core/types';

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createFakeRuntime(extId = 'ext-self') {
  const onConnectListeners: Array<(port: ChromePortLike) => void> = [];
  const onMessageListeners: Array<
    (raw: unknown, sender: { id?: string }, sendResponse: (resp: unknown) => void) => boolean | void
  > = [];
  const tabListeners = {
    onCreated: [] as Array<() => void>,
    onRemoved: [] as Array<() => void>,
    onMoved: [] as Array<() => void>,
    onAttached: [] as Array<() => void>,
    onDetached: [] as Array<() => void>,
    onActivated: [] as Array<() => void>,
    onUpdated: [] as Array<(tabId: number, changeInfo: Record<string, unknown>) => void>,
    onReplaced: [] as Array<(addedTabId: number, removedTabId: number) => void>,
  };
  const groupListeners = {
    onCreated: [] as Array<() => void>,
    onRemoved: [] as Array<() => void>,
    onMoved: [] as Array<() => void>,
    onUpdated: [] as Array<() => void>,
  };
  const windowListeners = {
    onCreated: [] as Array<() => void>,
    onRemoved: [] as Array<() => void>,
    onFocusChanged: [] as Array<() => void>,
  };
  const storageListeners: Array<
    (changes: Record<string, { newValue?: unknown }>, areaName: string) => void
  > = [];
  const committedListeners: Array<(details: { tabId: number; frameId: number; url: string }) => void> = [];
  const alarmListeners: Array<(alarm: { name: string }) => void> = [];

  const installedListeners: Array<(details: { reason: string }) => void> = [];

  const runtime: ChromeRuntimeLike = {
    id: extId,
    onConnect: { addListener: (fn) => onConnectListeners.push(fn) },
    onMessage: { addListener: (fn) => onMessageListeners.push(fn) },
    onInstalled: { addListener: (fn) => installedListeners.push(fn) },
    openWelcomePage: vi.fn(async () => {}),
    tabs: {
      onCreated: { addListener: (fn) => tabListeners.onCreated.push(fn) },
      onRemoved: { addListener: (fn) => tabListeners.onRemoved.push(fn) },
      onMoved: { addListener: (fn) => tabListeners.onMoved.push(fn) },
      onAttached: { addListener: (fn) => tabListeners.onAttached.push(fn) },
      onDetached: { addListener: (fn) => tabListeners.onDetached.push(fn) },
      onActivated: { addListener: (fn) => tabListeners.onActivated.push(fn) },
      onUpdated: { addListener: (fn) => tabListeners.onUpdated.push(fn) },
      onReplaced: { addListener: (fn) => tabListeners.onReplaced.push(fn) },
    },
    tabGroups: {
      onCreated: { addListener: (fn) => groupListeners.onCreated.push(fn) },
      onRemoved: { addListener: (fn) => groupListeners.onRemoved.push(fn) },
      onMoved: { addListener: (fn) => groupListeners.onMoved.push(fn) },
      onUpdated: { addListener: (fn) => groupListeners.onUpdated.push(fn) },
    },
    windows: {
      onCreated: { addListener: (fn) => windowListeners.onCreated.push(fn) },
      onRemoved: { addListener: (fn) => windowListeners.onRemoved.push(fn) },
      onFocusChanged: { addListener: (fn) => windowListeners.onFocusChanged.push(fn) },
    },
    storage: {
      onChanged: { addListener: (fn) => storageListeners.push(fn) },
    },
    webNavigation: {
      onCreatedNavigationTarget: { addListener: () => {} },
      onCommitted: { addListener: (fn) => committedListeners.push(fn) },
    },
    alarms: {
      onAlarm: { addListener: (fn) => alarmListeners.push(fn) },
    },
  };

  function connectPort(name = PORT_NAME) {
    const sent: ServerMessage[] = [];
    const msgListeners: Array<(msg: unknown) => void> = [];
    const discListeners: Array<() => void> = [];
    let msgListenerCountAtConnect = 0;
    let discListenerCountAtConnect = 0;
    let disconnected = false;

    const port: ChromePortLike = {
      name,
      postMessage(msg) {
        if (disconnected) throw new Error('Port disconnected');
        sent.push(msg);
      },
      onMessage: { addListener: (fn) => msgListeners.push(fn) },
      onDisconnect: { addListener: (fn) => discListeners.push(fn) },
    };

    onConnectListeners.forEach((fn) => fn(port));
    msgListenerCountAtConnect = msgListeners.length;
    discListenerCountAtConnect = discListeners.length;

    return {
      port,
      sent,
      msgListenerCountAtConnect,
      discListenerCountAtConnect,
      send(raw: unknown) {
        msgListeners.forEach((fn) => fn(raw));
      },
      disconnect() {
        disconnected = true;
        discListeners.forEach((fn) => fn());
      },
    };
  }

  function sendRuntimeMessage(raw: unknown, senderId = extId) {
    return new Promise<{ handled: boolean; response: unknown }>((resolve) => {
      let handled = false;
      for (const fn of onMessageListeners) {
        const ret = fn(raw, { id: senderId }, (resp) => resolve({ handled: true, response: resp }));
        if (ret) handled = true;
      }
      if (!handled) resolve({ handled: false, response: undefined });
    });
  }

  return {
    runtime,
    connectPort,
    sendRuntimeMessage,
    tabListeners,
    committedListeners,
    alarmListeners,
    installedListeners,
  };
}

function createControllableAdapter() {
  const local = new Map<string, unknown>();
  const session = new Map<string, unknown>();
  const tabs: ChromeTabSnapshot[] = [
    { id: 1, windowId: 1, index: 0, title: 'Tab 1', url: 'https://one.example', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
  ];
  let getTabsGate: Promise<ChromeTabSnapshot[]> | null = null;
  let now = 1000;

  const adapter: ChromePlatformAdapter = {
    getWindows: async () => [{ id: 1, focused: true }],
    getTabs: async () => (getTabsGate ? getTabsGate : tabs.map((t) => ({ ...t }))),
    getTabGroups: async () => [],
    getLocalStorage: async (k) => local.get(k),
    setLocalStorage: async (k, val) => {
      local.set(k, val);
    },
    getSessionStorage: async (k) => session.get(k),
    setSessionStorage: async (k, val) => {
      session.set(k, val);
    },
    activateTab: vi.fn(async () => {}),
    toggleMuteTab: vi.fn(async () => {}),
    closeTab: vi.fn(async () => {}),
    updateTabGroup: vi.fn(async () => {}),
    now: () => ++now,
  };

  return {
    adapter,
    local,
    session,
    tabs,
    setGetTabsGate(p: Promise<ChromeTabSnapshot[]> | null) {
      getTabsGate = p;
    },
  };
}

describe('registerServiceWorkerRuntime', () => {
  it('attaches port listeners synchronously on cold-start and delivers buffered subscribe + commands', async () => {
    const fake = createControllableAdapter();
    const gate = deferred<ChromeTabSnapshot[]>();
    fake.setGetTabsGate(gate.promise);
    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 10 });
    const rt = createFakeRuntime();

    registerServiceWorkerRuntime(rt.runtime, controller);

    const earlyPort = rt.connectPort();
    expect(earlyPort.msgListenerCountAtConnect).toBe(1);
    expect(earlyPort.discListenerCountAtConnect).toBe(1);

    earlyPort.send({ type: 'subscribe' });
    earlyPort.send({
      type: 'command',
      commandId: 'c-early',
      payload: { type: 'activateTab', tabId: 1, windowId: 1 },
    });

    // Disconnect a second early port before hydration completes — must never receive snapshot
    const deadPort = rt.connectPort();
    deadPort.send({ type: 'subscribe' });
    deadPort.disconnect();

    gate.resolve(fake.tabs);
    await new Promise((r) => setTimeout(r, 20));

    expect(earlyPort.sent.some((m) => m.type === 'snapshot')).toBe(true);
    expect(earlyPort.sent.some((m) => m.type === 'ack' && m.commandId === 'c-early' && m.ok)).toBe(true);
    expect(deadPort.sent).toEqual([]);
  });

  it('applies pre-hydration tabs.onReplaced before initial reconcile pruning', async () => {
    const fake = createControllableAdapter();
    fake.session.set(SESSION_BINDINGS_KEY, {
      tabToNodeId: { '1': 'durable-node-1' },
      groupToNodeId: {},
    });
    const gate = deferred<ChromeTabSnapshot[]>();
    fake.setGetTabsGate(gate.promise);
    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 10 });
    const rt = createFakeRuntime();

    registerServiceWorkerRuntime(rt.runtime, controller);

    // Tab 1 replaced with tab 42 while hydration is still in flight
    rt.tabListeners.onReplaced.forEach((fn) => fn(42, 1));
    gate.resolve([
      { id: 42, windowId: 1, index: 0, title: 'Replaced', url: 'https://one.example', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
    ]);
    await new Promise((r) => setTimeout(r, 30));

    expect(controller.getState().windows[0]?.ungrouped[0]?.nodeId).toBe('durable-node-1');
  });

  it('returns HYDRATION_FAILED instead of overwriting preferences on hydrate failure, then retries cleanly', async () => {
    const fake = createControllableAdapter();
    fake.local.set(LOCAL_PREFERENCES_KEY, { appearance: { density: 'comfortable', theme: 'light' } });
    fake.setGetTabsGate(Promise.reject(new Error('tabs unavailable')));
    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 10 });
    const rt = createFakeRuntime();

    registerServiceWorkerRuntime(rt.runtime, controller);
    await new Promise((r) => setTimeout(r, 20));

    const failed = await rt.sendRuntimeMessage({
      type: 'command',
      commandId: 'c-fail',
      payload: { type: 'updatePreferences', patch: { appearance: { density: 'ultra' } } },
    });
    expect(failed.handled).toBe(true);
    expect(failed.response).toMatchObject({
      type: 'ack',
      commandId: 'c-fail',
      ok: false,
      error: { code: 'HYDRATION_FAILED' },
    });
    // Original stored prefs MUST remain untouched
    expect(fake.local.get(LOCAL_PREFERENCES_KEY)).toEqual({
      appearance: { density: 'comfortable', theme: 'light' },
    });

    // Now storage/tabs recover; next command retries hydration and preserves theme: 'light'
    fake.setGetTabsGate(null);
    const recovered = await rt.sendRuntimeMessage({
      type: 'command',
      commandId: 'c-ok',
      payload: { type: 'updatePreferences', patch: { appearance: { density: 'ultra' } } },
    });
    expect(recovered.response).toMatchObject({
      type: 'ack',
      commandId: 'c-ok',
      ok: true,
    });
    expect(controller.getState().preferences.appearance.density).toBe('ultra');
    expect(controller.getState().preferences.appearance.theme).toBe('light');
  });

  it('ignores runtime messages from foreign sender IDs', async () => {
    const fake = createControllableAdapter();
    const controller = createWorkspaceController(fake.adapter);
    const rt = createFakeRuntime('ext-self');
    registerServiceWorkerRuntime(rt.runtime, controller);

    const foreign = await rt.sendRuntimeMessage(
      { type: 'command', commandId: 'c-foreign', payload: { type: 'resync' } },
      'ext-other',
    );
    expect(foreign.handled).toBe(false);
  });

  it('drains tabs.onReplaced arriving during initial reconcile and flushes eventBuffer on port-triggered recovery', async () => {
    const fake = createControllableAdapter();
    fake.session.set(SESSION_BINDINGS_KEY, {
      tabToNodeId: { '1': 'durable-during-reconcile' },
      groupToNodeId: {},
    });
    const gate = deferred<ChromeTabSnapshot[]>();
    let firstCall = true;
    fake.adapter.getTabs = async () => {
      if (firstCall) {
        firstCall = false;
        return gate.promise;
      }
      return [
        { id: 77, windowId: 1, index: 0, title: 'Replaced Late', url: 'https://one.example', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
      ];
    };

    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 10 });
    const rt = createFakeRuntime();
    registerServiceWorkerRuntime(rt.runtime, controller);

    // Trigger tabs.onReplaced right as initial reconcile resolves its getTabs await
    const origSetSession = fake.adapter.setSessionStorage;
    const sessionGate = deferred<void>();
    let blockedOnce = false;
    fake.adapter.setSessionStorage = async (k, val) => {
      if (!blockedOnce && k === 'nt_bindings_v1') {
        blockedOnce = true;
        await sessionGate.promise;
      }
      return origSetSession(k, val);
    };

    gate.resolve([
      { id: 1, windowId: 1, index: 0, title: 'Old', url: 'https://one.example', pinned: false, active: true, groupId: -1, audible: false, muted: false, discarded: false },
    ]);
    await new Promise((r) => setTimeout(r, 10));
    // Now reconcileFromChromeLocked is suspended at setSessionStorage while hydrationState !== 'ready'
    rt.tabListeners.onReplaced.forEach((fn) => fn(77, 1));
    sessionGate.resolve();
    await new Promise((r) => setTimeout(r, 40));

    expect(controller.getState().windows[0]?.ungrouped[0]?.nodeId).toBe('durable-during-reconcile');

    // Also confirm port-triggered recovery after initial failure flushes buffered Chrome events
    const fake2 = createControllableAdapter();
    let failHydrate = true;
    const origGetTabs2 = fake2.adapter.getTabs;
    fake2.adapter.getTabs = async () => {
      if (failHydrate) throw new Error('boot fail');
      return origGetTabs2();
    };
    const controller2 = createWorkspaceController(fake2.adapter, { coalesceMs: 10 });
    const rt2 = createFakeRuntime();
    registerServiceWorkerRuntime(rt2.runtime, controller2);
    await new Promise((r) => setTimeout(r, 15));

    // Buffer a created event while hydration is failed
    rt2.tabListeners.onCreated.forEach((fn) => fn());
    fake2.tabs.push({
      id: 2,
      windowId: 1,
      index: 1,
      title: 'Buffered Tab',
      url: 'https://two.example',
      pinned: false,
      active: false,
      groupId: -1,
      audible: false,
      muted: false,
      discarded: false,
    });
    failHydrate = false;
    const p = rt2.connectPort();
    p.send({ type: 'subscribe' });
    await new Promise((r) => setTimeout(r, 40));
    expect(controller2.getState().windows[0]?.ungrouped).toHaveLength(2);
  });

  it('wires webNavigation.onCreatedNavigationTarget synchronously during cold-start hydration', async () => {
    const navListeners: Array<(details: { sourceTabId: number; tabId: number }) => void> = [];
    const fake = createControllableAdapter();
    fake.adapter.groupTabs = async (tabIds, groupId) => {
      for (const tid of tabIds) {
        const t = fake.tabs.find((x) => x.id === tid);
        if (t && groupId !== undefined) t.groupId = groupId;
      }
      return groupId ?? 99;
    };
    const gate = deferred<ChromeTabSnapshot[]>();
    fake.setGetTabsGate(gate.promise);
    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 10 });
    const rt = createFakeRuntime();
    rt.runtime.webNavigation = {
      onCreatedNavigationTarget: { addListener: (fn) => navListeners.push(fn) },
      onCommitted: { addListener: () => {} },
    };

    registerServiceWorkerRuntime(rt.runtime, controller);
    expect(navListeners).toHaveLength(1);

    // Fire opener event before hydration finishes
    navListeners[0]!({ sourceTabId: 1, tabId: 2 });
    fake.tabs.push({
      id: 2,
      windowId: 1,
      index: 1,
      title: 'Child',
      url: 'https://child.example',
      pinned: false,
      active: false,
      groupId: -1,
      audible: false,
      muted: false,
      discarded: false,
    });
    gate.resolve(fake.tabs);
    fake.setGetTabsGate(null);
    await new Promise((r) => setTimeout(r, 40));

    expect(controller.getState().windows[0]?.ungrouped[0]?.children.map((c) => (c.kind === 'tab' ? c.tabId : -1))).toEqual([2]);
  });

  it('preserves Focus Mode transition on cold SW wakeup triggered by tabs.onActivated', async () => {
    const fake = createControllableAdapter();
    const groups = [
      { id: 10, windowId: 1, title: 'Research', color: 'cyan' as const, collapsed: false, shared: false },
      { id: 20, windowId: 1, title: 'Development', color: 'blue' as const, collapsed: false, shared: false },
    ];
    fake.tabs.length = 0;
    fake.tabs.push(
      { id: 1, windowId: 1, index: 0, title: 'Res', url: 'https://res.example', pinned: false, active: false, groupId: 10, audible: false, muted: false, discarded: false },
      { id: 2, windowId: 1, index: 1, title: 'Dev', url: 'https://dev.example', pinned: false, active: true, groupId: 20, audible: false, muted: false, discarded: false },
    );
    fake.adapter.getTabGroups = async () => groups.map((g) => ({ ...g }));
    fake.adapter.updateTabGroup = async (gid, props) => {
      const grp = groups.find((g) => g.id === gid);
      if (grp) grp.collapsed = props.collapsed;
    };
    await fake.adapter.setLocalStorage('nt_preferences_v1', {
      appearance: { density: 'compact', showConnectors: true, rowActions: 'hover', activeRowStyle: 'pill', theme: 'auto' },
      behavior: { closeParentPolicy: 'promote', nestUnderOpener: true },
      focus: { enabled: true, keepOpenGroupIds: [] },
    });
    await fake.adapter.setSessionStorage('nt_bindings_v1', {
      tabToNodeId: { '1': 'n-1', '2': 'n-2' },
      groupToNodeId: { '10': 'g-res', '20': 'g-dev' },
    });
    await fake.adapter.setSessionStorage('nt_focus_roots_v1', {
      '1': 'group:g-res',
    });

    const gate = deferred<ChromeTabSnapshot[]>();
    fake.setGetTabsGate(gate.promise);
    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 10 });
    const rt = createFakeRuntime();
    registerServiceWorkerRuntime(rt.runtime, controller);

    // Fire tabs.onActivated synchronously while SW is still hydrating
    rt.tabListeners.onActivated.forEach((fn) => fn());
    gate.resolve(fake.tabs);
    fake.setGetTabsGate(null);
    await new Promise((r) => setTimeout(r, 50));

    expect(groups.find((g) => g.id === 10)?.collapsed).toBe(true);
    expect(groups.find((g) => g.id === 20)?.collapsed).toBe(false);
  });

  it('forwards only main-frame webNavigation.onCommitted events (frameId === 0) to controller', async () => {
    const fake = createControllableAdapter();
    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 10 });
    const spy = vi.spyOn(controller, 'handleExternalEvent');
    const rt = createFakeRuntime();
    registerServiceWorkerRuntime(rt.runtime, controller);
    await new Promise((r) => setTimeout(r, 30));
    spy.mockClear();

    rt.committedListeners.forEach((fn) =>
      fn({ tabId: 1, frameId: 2, url: 'https://subframe.example' }),
    );
    expect(spy).not.toHaveBeenCalled();

    rt.committedListeners.forEach((fn) =>
      fn({ tabId: 1, frameId: 0, url: 'https://github.com/acme/nested-tabs/issues/51' }),
    );
    expect(spy).toHaveBeenCalledWith({
      type: 'navigation.committed',
      tabId: 1,
      url: 'https://github.com/acme/nested-tabs/issues/51',
    });
  });

  it('forwards alarms.onAlarm events and ack.simulation payload', async () => {
    const fake = createControllableAdapter();
    const controller = createWorkspaceController(fake.adapter, { coalesceMs: 10 });
    const spy = vi.spyOn(controller, 'handleExternalEvent');
    const rt = createFakeRuntime();
    registerServiceWorkerRuntime(rt.runtime, controller);
    await new Promise((r) => setTimeout(r, 30));
    spy.mockClear();

    rt.alarmListeners.forEach((fn) => fn({ name: 'nt-idle-discard-v1' }));
    expect(spy).toHaveBeenCalledWith({
      type: 'alarm.fired',
      name: 'nt-idle-discard-v1',
    });

    const msgRes = await rt.sendRuntimeMessage({
      type: 'command',
      commandId: 'sim-1',
      payload: { type: 'simulateUrlDecision', url: 'https://example.com/a', windowId: 1 },
    });
    expect(msgRes.handled).toBe(true);
    expect(msgRes.response).toMatchObject({
      type: 'ack',
      commandId: 'sim-1',
      ok: true,
      simulation: { url: 'https://example.com/a' },
    });
  });
});

describe('welcome page', () => {
  it.each([
    ['install', 1],
    ['update', 0],
    ['chrome_update', 0],
  ])('after reason "%s" it opens %i time(s)', async (reason, times) => {
    const { runtime, installedListeners } = createFakeRuntime();
    const { adapter } = createControllableAdapter();
    const controller = createWorkspaceController(adapter);
    registerServiceWorkerRuntime(runtime, controller);

    installedListeners.forEach((fn) => fn({ reason }));
    await controller.ensureHydrated();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(runtime.openWelcomePage).toHaveBeenCalledTimes(times);
  });
});
