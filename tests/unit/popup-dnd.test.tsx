import { act, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PREFERENCES } from '../../src/core/schemas';
import type { WorkspaceState } from '../../src/core/types';
import { PopupApp } from '../../src/popup/PopupApp';
import type { WorkspaceClientStore } from '../../src/ui/client-store';

interface MockMonitorArgs {
  canMonitor?: (args: { source: { data: Record<string, unknown> } }) => boolean;
  onDragStart?: (args: { source: { data: Record<string, unknown> } }) => void;
  onDrag?: (args: {
    location: {
      current: {
        input: { clientY: number };
        dropTargets: Array<{ data: Record<string, unknown> }>;
      };
    };
  }) => void;
  onDrop?: (args: {
    source: { data: Record<string, unknown> };
    location: {
      current: {
        input: { altKey: boolean };
        dropTargets: Array<{ data: Record<string, unknown> }>;
      };
    };
  }) => void;
}

const activeMonitors = new Set<MockMonitorArgs>();

vi.mock('@atlaskit/pragmatic-drag-and-drop/element/adapter', () => ({
  draggable: () => () => {},
  dropTargetForElements: () => () => {},
  monitorForElements: (args: MockMonitorArgs) => {
    activeMonitors.add(args);
    return () => {
      activeMonitors.delete(args);
    };
  },
}));

function createDndMockStore(initial: WorkspaceState) {
  const sendCommand = vi.fn<WorkspaceClientStore['sendCommand']>(async () => ({
    ok: true,
    revision: initial.revision + 1,
  }));
  let current = {
    state: initial,
    connectionState: 'connected' as const,
    lastError: null as string | null,
  };
  const listeners = new Set<() => void>();
  const store: WorkspaceClientStore = {
    start: vi.fn(),
    dispose: vi.fn(),
    getSnapshot: () => current,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    sendCommand,
    clearError: vi.fn(),
    openOptionsPage: vi.fn(),
    getCurrentWindowId: vi.fn(async () => 1),
    getDiagnostics: vi.fn(async () => []),
    getExtensionVersion: vi.fn(() => '1.2.0'),
  };
  return {
    store,
    sendCommand,
    setState(next: WorkspaceState) {
      current = { ...current, state: next };
      listeners.forEach((fn) => fn());
    },
  };
}

function makeDndState(): WorkspaceState {
  return {
    revision: 1,
    lastUpdatedAt: 1700000000000,
    preferences: DEFAULT_PREFERENCES,
    windows: [
      {
        windowId: 1,
        focused: true,
        pinnedTabs: [],
        groups: [
          {
            nodeId: 'g-1',
            kind: 'group',
            chromeGroupId: 10,
            title: 'Work',
            color: 'blue',
            collapsed: false,
            shared: false,
            children: [
              {
                nodeId: 'f-1',
                kind: 'folder',
                title: 'Specs',
                collapsed: false,
                children: [
                  {
                    nodeId: 't-101',
                    kind: 'tab',
                    tabId: 101,
                    title: 'Alpha',
                    url: 'https://alpha.example',
                    active: true,
                    audible: false,
                    muted: false,
                    discarded: false,
                    collapsed: false,
                    children: [],
                  },
                ],
              },
            ],
          },
        ],
        ungrouped: [
          {
            nodeId: 't-102',
            kind: 'tab',
            tabId: 102,
            title: 'Beta',
            url: 'https://beta.example',
            active: false,
            audible: false,
            muted: false,
            discarded: false,
            collapsed: false,
            children: [],
          },
        ],
      },
      {
        windowId: 2,
        focused: false,
        pinnedTabs: [],
        groups: [],
        ungrouped: [
          {
            nodeId: 't-201',
            kind: 'tab',
            tabId: 201,
            title: 'Other Win',
            url: 'https://other.example',
            active: true,
            audible: false,
            muted: false,
            discarded: false,
            collapsed: false,
            children: [],
          },
        ],
      },
    ],
  };
}

describe('PopupApp drag-and-drop monitor (Phase 3C.3b)', () => {
  beforeEach(() => {
    activeMonitors.clear();
  });

  it('keeps one monitor under StrictMode, scrolls at edges, survives mid-drag updates, and dispatches exact drop commands', () => {
    const initial = makeDndState();
    const mock = createDndMockStore(initial);
    render(
      <StrictMode>
        <PopupApp store={mock.store} currentWindowId={1} />
      </StrictMode>,
    );

    expect(activeMonitors.size).toBe(1);
    const monitor = [...activeMonitors][0]!;
    expect(monitor.canMonitor?.({ source: { data: { kind: 'tree-node' } } })).toBe(true);
    expect(monitor.canMonitor?.({ source: { data: { kind: 'other' } } })).toBe(false);

    const scrollEl = screen.getByRole('tree', { name: /workspace tabs/i }).parentElement!;
    vi.spyOn(scrollEl, 'getBoundingClientRect').mockReturnValue({
      top: 100,
      bottom: 520,
      left: 0,
      right: 420,
      width: 420,
      height: 420,
      x: 0,
      y: 100,
      toJSON: () => ({}),
    });
    scrollEl.scrollTop = 0;

    act(() => {
      monitor.onDragStart?.({ source: { data: { kind: 'tree-node', nodeId: 't-102' } } });
      monitor.onDrag?.({
        location: {
          current: {
            input: { clientY: 510 },
            dropTargets: [],
          },
        },
      });
    });
    expect(scrollEl.scrollTop).toBe(10);

    act(() => {
      monitor.onDrag?.({
        location: {
          current: {
            input: { clientY: 110 },
            dropTargets: [],
          },
        },
      });
    });
    expect(scrollEl.scrollTop).toBe(0);

    // Clamp at 0 when scrolling above top edge
    act(() => {
      monitor.onDrag?.({
        location: {
          current: {
            input: { clientY: 105 },
            dropTargets: [],
          },
        },
      });
    });
    expect(scrollEl.scrollTop).toBe(0);

    // Update workspace state mid-drag so refs must stay fresh
    const updated: WorkspaceState = {
      ...initial,
      revision: 2,
      windows: [
        {
          ...initial.windows[0]!,
          ungrouped: [
            ...initial.windows[0]!.ungrouped,
            {
              nodeId: 't-103',
              kind: 'tab',
              tabId: 103,
              title: 'Gamma',
              url: 'https://gamma.example',
              active: false,
              audible: false,
              muted: false,
              discarded: false,
              collapsed: false,
              children: [],
            },
          ],
        },
        initial.windows[1]!,
      ],
    };
    act(() => {
      mock.setState(updated);
    });

    // Drop t-102 inside folder f-1 (subtree move)
    act(() => {
      monitor.onDrop?.({
        source: { data: { kind: 'tree-node', nodeId: 't-102' } },
        location: {
          current: {
            input: { altKey: false },
            dropTargets: [{ data: { kind: 'tree-row', nodeId: 'f-1', zone: 'inside' } }],
          },
        },
      });
    });
    expect(mock.sendCommand).toHaveBeenCalledTimes(1);
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'moveNodeToParent',
      nodeId: 't-102',
      targetParentId: 'f-1',
      targetIndex: 1,
      moveMode: 'subtree',
    });

    // Alt-drop f-1 onto t-103 (node-only move)
    act(() => {
      monitor.onDrop?.({
        source: { data: { kind: 'tree-node', nodeId: 'f-1' } },
        location: {
          current: {
            input: { altKey: true },
            dropTargets: [{ data: { kind: 'tree-row', nodeId: 't-103', zone: 'after' } }],
          },
        },
      });
    });
    expect(mock.sendCommand).toHaveBeenCalledTimes(2);
    expect(mock.sendCommand).toHaveBeenLastCalledWith({
      type: 'moveNodeToParent',
      nodeId: 'f-1',
      targetParentId: null,
      targetIndex: 2,
      moveMode: 'node-only',
    });

    // Drop onto window-pill transfers across windows
    act(() => {
      monitor.onDrop?.({
        source: { data: { kind: 'tree-node', nodeId: 't-102' } },
        location: {
          current: {
            input: { altKey: false },
            dropTargets: [{ data: { kind: 'window-pill', windowId: 2 } }],
          },
        },
      });
    });
    expect(mock.sendCommand).toHaveBeenCalledTimes(3);
    expect(mock.sendCommand).toHaveBeenLastCalledWith({
      type: 'moveNodeAcrossWindows',
      nodeId: 't-102',
      targetWindowId: 2,
      targetParentId: null,
      moveMode: 'subtree',
    });

    // Exercise onDrag target transitions, toDropZone fallback, and reset on unknown target
    const folderEl = screen.getByRole('treeitem', { name: /Specs/i });
    const win2Pill = screen.getByRole('button', { name: /Window 2/i });
    act(() => {
      monitor.onDrag?.({
        location: {
          current: {
            input: { clientY: 200 },
            dropTargets: [{ data: { kind: 'tree-row', nodeId: 'f-1', zone: 'before' } }],
          },
        },
      });
    });
    expect(folderEl.className).toMatch(/rowDropBefore/);
    act(() => {
      monitor.onDrag?.({
        location: {
          current: {
            input: { clientY: 200 },
            dropTargets: [{ data: { kind: 'tree-row', nodeId: 'f-1', zone: 'before' } }],
          },
        },
      });
    });
    expect(folderEl.className).toMatch(/rowDropBefore/);

    // Invalid zone falls back to 'inside' via toDropZone
    act(() => {
      monitor.onDrag?.({
        location: {
          current: {
            input: { clientY: 200 },
            dropTargets: [{ data: { kind: 'tree-row', nodeId: 'f-1', zone: 'bogus' } }],
          },
        },
      });
    });
    expect(folderEl.className).toMatch(/rowDropInside/);

    act(() => {
      monitor.onDrag?.({
        location: {
          current: {
            input: { clientY: 200 },
            dropTargets: [{ data: { kind: 'window-pill', windowId: 2 } }],
          },
        },
      });
    });
    expect(win2Pill.className).toMatch(/winPillDropOver/);
    expect(folderEl.className).not.toMatch(/rowDropInside/);

    act(() => {
      monitor.onDrag?.({
        location: {
          current: {
            input: { clientY: 200 },
            dropTargets: [{ data: { kind: 'window-pill', windowId: 2 } }],
          },
        },
      });
    });
    expect(win2Pill.className).toMatch(/winPillDropOver/);

    act(() => {
      monitor.onDrag?.({
        location: {
          current: {
            input: { clientY: 200 },
            dropTargets: [{ data: { kind: 'unknown' } }],
          },
        },
      });
    });
    expect(win2Pill.className).not.toMatch(/winPillDropOver/);
    expect(folderEl.className).not.toMatch(/rowDropInside/);

    // onDrop no-op guards: empty targets, unknown node, and invalid self-drop
    act(() => {
      monitor.onDrop?.({
        source: { data: { kind: 'tree-node', nodeId: 't-102' } },
        location: { current: { input: { altKey: false }, dropTargets: [] } },
      });
      monitor.onDrop?.({
        source: { data: { kind: 'tree-node', nodeId: 't-102' } },
        location: {
          current: {
            input: { altKey: false },
            dropTargets: [{ data: { kind: 'tree-row', nodeId: 'missing-node', zone: 'inside' } }],
          },
        },
      });
      monitor.onDrop?.({
        source: { data: { kind: 'tree-node', nodeId: 'f-1' } },
        location: {
          current: {
            input: { altKey: false },
            dropTargets: [{ data: { kind: 'tree-row', nodeId: 'f-1', zone: 'inside' } }],
          },
        },
      });
    });
    expect(mock.sendCommand).toHaveBeenCalledTimes(3);
  });
});
