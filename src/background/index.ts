import { registerServiceWorkerRuntime, type ChromeRuntimeLike } from './bootstrap';
import { createChromePlatformAdapter } from './chrome-adapter';
import { createIdbWorkspacePersistence } from './persistence';
import { createWorkspaceController } from './store';

const adapter = createChromePlatformAdapter();
const persistence = createIdbWorkspacePersistence();
const controller = createWorkspaceController(adapter, { persistence });

const runtime: ChromeRuntimeLike = {
  id: chrome.runtime.id,
  onConnect: chrome.runtime.onConnect,
  onMessage: chrome.runtime.onMessage,
  tabs: {
    onCreated: chrome.tabs.onCreated,
    onRemoved: chrome.tabs.onRemoved,
    onMoved: chrome.tabs.onMoved,
    onAttached: chrome.tabs.onAttached,
    onDetached: chrome.tabs.onDetached,
    onActivated: chrome.tabs.onActivated,
    onUpdated: {
      addListener(fn) {
        chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
          fn(tabId, changeInfo as Record<string, unknown>);
        });
      },
    },
    onReplaced: chrome.tabs.onReplaced,
  },
  tabGroups: chrome.tabGroups
    ? {
        onCreated: chrome.tabGroups.onCreated,
        onRemoved: chrome.tabGroups.onRemoved,
        onMoved: chrome.tabGroups.onMoved,
        onUpdated: chrome.tabGroups.onUpdated,
      }
    : undefined,
  windows: {
    onCreated: chrome.windows.onCreated,
    onRemoved: chrome.windows.onRemoved,
    onFocusChanged: chrome.windows.onFocusChanged,
  },
  storage: {
    onChanged: chrome.storage.onChanged as ChromeRuntimeLike['storage']['onChanged'],
  },
  webNavigation: chrome.webNavigation
    ? {
        onCreatedNavigationTarget: {
          addListener(fn) {
            chrome.webNavigation.onCreatedNavigationTarget.addListener((details) => {
              fn({ sourceTabId: details.sourceTabId, tabId: details.tabId });
            });
          },
        },
      }
    : undefined,
};

registerServiceWorkerRuntime(runtime, controller);
