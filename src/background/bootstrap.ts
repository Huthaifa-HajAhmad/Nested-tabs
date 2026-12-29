import {
  LOCAL_PREFERENCES_KEY,
  LOCAL_RULES_KEY,
  parseClientMessage,
  PORT_NAME,
  type ServerMessage,
} from '../core/protocol';
import type { ChromePortLike } from './chrome-adapter';
import { createHydrationEventBuffer } from './event-buffer';
import type { ChromeWorkspaceEvent, WorkspaceController } from './store';

interface SimpleEvent<T extends (...args: never[]) => void> {
  addListener(fn: T): void;
}

export interface ChromeRuntimeLike {
  id?: string;
  onConnect: SimpleEvent<(port: ChromePortLike) => void>;
  onMessage: SimpleEvent<
    (
      raw: unknown,
      sender: { id?: string },
      sendResponse: (response: unknown) => void,
    ) => boolean | void
  >;
  tabs: {
    onCreated: SimpleEvent<() => void>;
    onRemoved: SimpleEvent<() => void>;
    onMoved: SimpleEvent<() => void>;
    onAttached: SimpleEvent<() => void>;
    onDetached: SimpleEvent<() => void>;
    onActivated: SimpleEvent<(activeInfo?: { tabId?: number; windowId?: number }) => void>;
    onUpdated: SimpleEvent<(tabId: number, changeInfo: Record<string, unknown>) => void>;
    onReplaced: SimpleEvent<(addedTabId: number, removedTabId: number) => void>;
  };
  tabGroups:
    | {
        onCreated: SimpleEvent<() => void>;
        onRemoved: SimpleEvent<() => void>;
        onMoved: SimpleEvent<() => void>;
        onUpdated: SimpleEvent<() => void>;
      }
    | undefined;
  windows: {
    onCreated: SimpleEvent<() => void>;
    onRemoved: SimpleEvent<() => void>;
    onFocusChanged: SimpleEvent<() => void>;
  };
  storage: {
    onChanged: SimpleEvent<
      (changes: Record<string, { newValue?: unknown }>, areaName: string) => void
    >;
  };
  webNavigation:
    | {
        onCreatedNavigationTarget: SimpleEvent<(details: { sourceTabId: number; tabId: number }) => void>;
        onCommitted: SimpleEvent<(details: { tabId: number; frameId: number; url: string }) => void>;
      }
    | undefined;
  alarms:
    | {
        onAlarm: SimpleEvent<(alarm: { name: string }) => void>;
      }
    | undefined;
}

export function registerServiceWorkerRuntime(
  runtime: ChromeRuntimeLike,
  controller: WorkspaceController,
): void {
  const eventBuffer = createHydrationEventBuffer<ChromeWorkspaceEvent>((event) => {
    controller.handleExternalEvent(event);
  });

  // Flush buffered Chrome events whenever hydration succeeds (including port-triggered recovery)
  controller.onHydrated(() => {
    eventBuffer.markReady();
  });

  function pushEvent(event: ChromeWorkspaceEvent) {
    if (
      (event.type === 'tabs.replaced' ||
        event.type === 'navigation.createdTarget' ||
        event.type === 'tabs.activated') &&
      !controller.isHydrated()
    ) {
      // Queue directly into controller so rebinding, opener capture, & focus transitions survive cold start
      controller.handleExternalEvent(event);
      return;
    }
    if (controller.isHydrated() && !eventBuffer.isReady()) {
      eventBuffer.markReady();
    }
    eventBuffer.push(event);
  }

  // Register ALL MV3 listeners synchronously at top level before any await.
  runtime.onConnect.addListener((port) => {
    if (port.name !== PORT_NAME) return;
    controller.handlePortConnect(port);
  });

  void controller
    .ensureHydrated()
    .then(() => {
      eventBuffer.markReady();
    })
    .catch((err) => {
      console.error('[nested-tabs] Service worker hydration failed:', err);
    });

  runtime.onMessage.addListener((raw, sender, sendResponse) => {
    if (runtime.id && sender?.id !== runtime.id) {
      return false;
    }
    const msg = parseClientMessage(raw);
    if (!msg || msg.type !== 'command') {
      return false;
    }

    void controller
      .ensureHydrated()
      .then(() => {
        if (!eventBuffer.isReady()) {
          eventBuffer.markReady();
        }
        return controller.executeCommand(msg.payload);
      })
      .then((outcome) => {
        const ack: ServerMessage = {
          type: 'ack',
          commandId: msg.commandId,
          ok: outcome.ok,
          revision: outcome.revision,
          ...(outcome.affectedCount !== undefined ? { affectedCount: outcome.affectedCount } : {}),
          ...(outcome.exportedJson !== undefined ? { exportedJson: outcome.exportedJson } : {}),
          ...(outcome.snapshotId !== undefined ? { snapshotId: outcome.snapshotId } : {}),
          ...(outcome.simulation !== undefined ? { simulation: outcome.simulation } : {}),
          ...(outcome.error ? { error: outcome.error } : {}),
        };
        sendResponse(ack);
      })
      .catch((err) => {
        sendResponse({
          type: 'ack',
          commandId: msg.commandId,
          ok: false,
          revision: controller.getState().revision,
          error: {
            code: 'HYDRATION_FAILED',
            message: err instanceof Error ? err.message : String(err),
          },
        });
      });

    return true;
  });

  runtime.tabs.onCreated.addListener(() => pushEvent({ type: 'tabs.created' }));
  runtime.tabs.onRemoved.addListener(() => pushEvent({ type: 'tabs.removed' }));
  runtime.tabs.onMoved.addListener(() => pushEvent({ type: 'tabs.moved' }));
  runtime.tabs.onAttached.addListener(() => pushEvent({ type: 'tabs.attached' }));
  runtime.tabs.onDetached.addListener(() => pushEvent({ type: 'tabs.detached' }));
  runtime.tabs.onActivated.addListener((info) =>
    pushEvent({
      type: 'tabs.activated',
      ...(typeof info?.windowId === 'number' ? { windowId: info.windowId } : {}),
    }),
  );
  runtime.tabs.onUpdated.addListener((_tabId, changeInfo) =>
    pushEvent({ type: 'tabs.updated', changeInfo }),
  );
  runtime.tabs.onReplaced.addListener((addedTabId, removedTabId) =>
    pushEvent({ type: 'tabs.replaced', addedTabId, removedTabId }),
  );

  if (runtime.tabGroups) {
    runtime.tabGroups.onCreated.addListener(() => pushEvent({ type: 'groups.changed' }));
    runtime.tabGroups.onRemoved.addListener(() => pushEvent({ type: 'groups.changed' }));
    runtime.tabGroups.onMoved.addListener(() => pushEvent({ type: 'groups.changed' }));
    runtime.tabGroups.onUpdated.addListener(() => pushEvent({ type: 'groups.changed' }));
  }

  runtime.windows.onCreated.addListener(() => pushEvent({ type: 'windows.changed' }));
  runtime.windows.onRemoved.addListener(() => pushEvent({ type: 'windows.changed' }));
  runtime.windows.onFocusChanged.addListener(() => pushEvent({ type: 'windows.changed' }));

  runtime.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && LOCAL_PREFERENCES_KEY in changes) {
      pushEvent({
        type: 'preferences.changed',
        value: changes[LOCAL_PREFERENCES_KEY]?.newValue,
      });
    }
    if (areaName === 'local' && LOCAL_RULES_KEY in changes) {
      pushEvent({
        type: 'rules.changed',
        value: changes[LOCAL_RULES_KEY]?.newValue,
      });
    }
  });

  runtime.webNavigation?.onCreatedNavigationTarget.addListener((details) => {
    if (typeof details.sourceTabId === 'number' && typeof details.tabId === 'number') {
      pushEvent({
        type: 'navigation.createdTarget',
        sourceTabId: details.sourceTabId,
        tabId: details.tabId,
      });
    }
  });
  runtime.webNavigation?.onCommitted.addListener((details) => {
    if (details.frameId !== 0) return;
    if (typeof details.tabId === 'number' && typeof details.url === 'string') {
      pushEvent({
        type: 'navigation.committed',
        tabId: details.tabId,
        url: details.url,
      });
    }
  });
  runtime.alarms?.onAlarm.addListener((alarm) => {
    if (typeof alarm?.name === 'string') {
      pushEvent({ type: 'alarm.fired', name: alarm.name });
    }
  });
}
