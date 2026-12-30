import { act, render, screen, fireEvent, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { DiagnosticRecord } from '../../src/core/diagnostics';
import type { CommandResult } from '../../src/core/protocol';
import { DEFAULT_PREFERENCES } from '../../src/core/schemas';
import { MAX_IMPORT_JSON_BYTES } from '../../src/core/snapshots';
import type { WorkspaceState } from '../../src/core/types';
import { OptionsApp } from '../../src/options/OptionsApp';
import { PopupApp } from '../../src/popup/PopupApp';
import type { WorkspaceClientStore } from '../../src/ui/client-store';

function createMockStore(state: WorkspaceState) {
  const sendCommand = vi.fn<WorkspaceClientStore['sendCommand']>(async () => ({
    ok: true,
    revision: state.revision + 1,
  }));
  const openOptionsPage = vi.fn();
  const clearError = vi.fn();
  const getCurrentWindowId = vi.fn<WorkspaceClientStore['getCurrentWindowId']>(async () => null);
  const getDiagnostics = vi.fn<WorkspaceClientStore['getDiagnostics']>(async () => []);
  const getExtensionVersion = vi.fn<WorkspaceClientStore['getExtensionVersion']>(() => '1.2.0');
  let current = {
    state,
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
    clearError,
    openOptionsPage,
    getCurrentWindowId,
    getDiagnostics,
    getExtensionVersion,
  };

  return {
    store,
    sendCommand,
    clearError,
    openOptionsPage,
    getCurrentWindowId,
    getDiagnostics,
    getExtensionVersion,
    setState(next: WorkspaceState) {
      current = { ...current, state: next };
      listeners.forEach((fn) => fn());
    },
    setError(msg: string | null) {
      current = { ...current, lastError: msg };
      listeners.forEach((fn) => fn());
    },
  };
}

function makeSampleState(): WorkspaceState {
  return {
    revision: 1,
    lastUpdatedAt: 1700000000000,
    preferences: DEFAULT_PREFERENCES,
    windows: [
      {
        windowId: 1,
        focused: true,
        pinnedTabs: [
          {
            nodeId: 'p-1',
            tabId: 1,
            title: 'Mail',
            url: 'https://mail.example',
            active: false,
            audible: false,
            muted: false,
            discarded: false,
          },
        ],
        groups: [
          {
            nodeId: 'g-res',
            kind: 'group',
            chromeGroupId: 10,
            title: 'Research',
            color: 'cyan',
            collapsed: false,
            shared: false,
            children: [
              {
                nodeId: 'f-lit',
                kind: 'folder',
                title: 'Lit Review',
                collapsed: false,
                children: [
                  {
                    nodeId: 't-101',
                    kind: 'tab',
                    tabId: 101,
                    title: 'PubMed Tree Study',
                    url: 'https://pubmed.example/1',
                    active: true,
                    audible: true,
                    muted: false,
                    discarded: false,
                    collapsed: false,
                    children: [],
                  },
                ],
              },
            ],
          },
          {
            nodeId: 'g-sh',
            kind: 'group',
            chromeGroupId: 20,
            title: 'Team Sprint',
            color: 'purple',
            collapsed: true,
            shared: true,
            children: [
              {
                nodeId: 't-201',
                kind: 'tab',
                tabId: 201,
                title: 'Roadmap Doc',
                url: 'https://docs.example/rm',
                active: false,
                audible: false,
                muted: false,
                discarded: false,
                collapsed: false,
                children: [],
              },
            ],
          },
        ],
        ungrouped: [
          {
            nodeId: 't-301',
            kind: 'tab',
            tabId: 301,
            title: 'Valibot Schema',
            url: 'https://valibot.dev',
            active: false,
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

describe('PopupApp', () => {
  it('renders pinned strip, groups, Shared badge, nested virtual rows, and Ungrouped section', () => {
    const mock = createMockStore(makeSampleState());
    render(<PopupApp store={mock.store} currentWindowId={1} />);

    expect(screen.getByRole('button', { name: /Mail/i })).toBeInTheDocument();
    expect(screen.getByText('Research')).toBeInTheDocument();
    expect(screen.getByText('Lit Review')).toBeInTheDocument();
    expect(screen.getByText('PubMed Tree Study')).toBeInTheDocument();
    expect(screen.getByText('Team Sprint')).toBeInTheDocument();
    expect(screen.getByText('Shared')).toBeInTheDocument();
    expect(screen.getByText('Ungrouped')).toBeInTheDocument();
    expect(screen.getByText('Valibot Schema')).toBeInTheDocument();
  });

  it('focuses search with /, filters keeping ancestor groups, and displays empty state', () => {
    const mock = createMockStore(makeSampleState());
    render(<PopupApp store={mock.store} currentWindowId={1} />);

    const search = screen.getByRole('searchbox', { name: /search/i });
    fireEvent.keyDown(window, { key: '/' });
    expect(document.activeElement).toBe(search);

    fireEvent.change(search, { target: { value: 'roadmap' } });
    const searchItems = screen.getAllByRole('treeitem');
    expect(searchItems[0]).toHaveAttribute('aria-level', '1');
    expect(searchItems[0]).toHaveTextContent('Team Sprint');
    expect(screen.getByText('Roadmap Doc')).toBeInTheDocument();
    expect(screen.queryByText('Valibot Schema')).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'zzzz-no-match' } });
    expect(screen.getByText(/no matching tabs or groups/i)).toBeInTheDocument();
  });

  it('supports WAI-ARIA treeview keyboard navigation and actions', () => {
    const mock = createMockStore(makeSampleState());
    render(<PopupApp store={mock.store} currentWindowId={1} />);

    const items = screen.getAllByRole('treeitem');
    items[0]!.focus();
    expect(items[0]).toHaveFocus();

    fireEvent.keyDown(items[0]!, { key: 'ArrowDown' });
    const afterDown = screen.getAllByRole('treeitem');
    expect(afterDown[1]).toHaveAttribute('tabindex', '0');
    expect(afterDown[1]).toHaveFocus();

    fireEvent.keyDown(afterDown[1]!, { key: 'ArrowLeft' });
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'toggleNodeCollapse',
      nodeId: 'f-lit',
      collapsed: true,
    });

    // Inner tree action buttons must not steal tabIndex stops or trigger ArrowLeft row collapse
    const collapseResBtn = screen.getByRole('button', { name: /collapse research/i });
    expect(collapseResBtn).toHaveAttribute('tabindex', '-1');
    mock.sendCommand.mockClear();
    fireEvent.keyDown(collapseResBtn, { key: 'ArrowLeft' });
    expect(mock.sendCommand).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /collapse ungrouped/i }));
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'toggleNodeCollapse',
      nodeId: 'sec-ungrouped-1',
      collapsed: true,
    });

    fireEvent.keyDown(afterDown[1]!, { key: 'End' });
    const atEnd = screen.getAllByRole('treeitem');
    expect(atEnd[atEnd.length - 1]).toHaveAttribute('tabindex', '0');
    expect(atEnd[atEnd.length - 1]).toHaveFocus();

    fireEvent.keyDown(atEnd[atEnd.length - 1]!, { key: 'Enter' });
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'activateTab',
      tabId: 301,
      windowId: 1,
    });

    fireEvent.click(screen.getByRole('button', { name: /collapse research/i }));
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'toggleChromeGroupCollapse',
      groupId: 10,
      collapsed: true,
    });

    fireEvent.click(screen.getByRole('button', { name: /mute pubmed/i }));
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'toggleMuteTab',
      tabId: 101,
    });

    fireEvent.click(screen.getByRole('button', { name: /close valibot/i }));
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'closeTab',
      tabId: 301,
    });

    fireEvent.click(screen.getByRole('button', { name: /open decision studio/i }));
    expect(mock.openOptionsPage).toHaveBeenCalledTimes(1);
  });

  it('virtualizes 500 tabs to fewer than 60 mounted treeitem DOM nodes', async () => {
    const manyTabs = Array.from({ length: 500 }, (_, i) => ({
      nodeId: `t-${i}`,
      kind: 'tab' as const,
      tabId: i + 1,
      title: `Tab ${i + 1}`,
      url: `https://example.com/${i + 1}`,
      active: i === 0,
      audible: false,
      muted: false,
      discarded: false,
      collapsed: false,
      children: [],
    }));
    const state: WorkspaceState = {
      revision: 1,
      lastUpdatedAt: 1700000000000,
      preferences: DEFAULT_PREFERENCES,
      windows: [{ windowId: 1, focused: true, pinnedTabs: [], groups: [], ungrouped: manyTabs }],
    };

    const mock = createMockStore(state);
    render(<PopupApp store={mock.store} currentWindowId={1} />);

    const renderedItems = screen.getAllByRole('treeitem');
    expect(renderedItems.length).toBeGreaterThan(0);
    expect(renderedItems.length).toBeLessThan(60);

    // Pressing End must scroll, mount, and focus Tab 500 while staying virtualized
    renderedItems[0]!.focus();
    fireEvent.keyDown(renderedItems[0]!, { key: 'End' });
    const target = await screen.findByRole('treeitem', { name: /Tab 500/i });
    expect(target).toHaveFocus();
    expect(screen.getAllByRole('treeitem').length).toBeLessThan(60);

    // Clearing a pending offscreen focus target via search must not steal focus back later
    fireEvent.keyDown(target, { key: 'Home' });
    const search = screen.getByRole('searchbox', { name: /search/i });
    search.focus();
    fireEvent.change(search, { target: { value: 'Tab 500' } });
    fireEvent.change(search, { target: { value: '' } });
    expect(search).toHaveFocus();
  });

  it('falls back cleanly when a favicon fails to load', () => {
    const state = makeSampleState();
    const firstUngrouped = state.windows[0]!.ungrouped[0]!;
    if (firstUngrouped.kind === 'tab') {
      firstUngrouped.favIconUrl = 'https://broken.example/favicon.ico';
    }
    const mock = createMockStore(state);
    const { container } = render(<PopupApp store={mock.store} currentWindowId={1} />);

    const img = container.querySelector('img[src="https://broken.example/favicon.ico"]');
    expect(img).not.toBeNull();
    fireEvent.error(img!);
    expect(container.querySelector('img[src="https://broken.example/favicon.ico"]')).toBeNull();
  });

  it('detects the current window through store.getCurrentWindowId without touching global chrome', async () => {
    const state = makeSampleState();
    state.windows.push({
      windowId: 2,
      focused: false,
      pinnedTabs: [],
      groups: [],
      ungrouped: [
        {
          nodeId: 't-win2',
          kind: 'tab',
          tabId: 902,
          title: 'Second Window Exclusive Tab',
          url: 'https://win2.example',
          active: true,
          audible: false,
          muted: false,
          discarded: false,
          collapsed: false,
          children: [],
        },
      ],
    });
    const mock = createMockStore(state);
    mock.getCurrentWindowId.mockResolvedValueOnce(2);

    await act(async () => {
      render(<PopupApp store={mock.store} />);
    });

    expect(mock.getCurrentWindowId).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Second Window Exclusive Tab')).toBeInTheDocument();
  });

  it('round-trips virtual offscreen keyboard focus between End and Home', async () => {
    const manyTabs = Array.from({ length: 120 }, (_, i) => ({
      nodeId: `t-${i}`,
      kind: 'tab' as const,
      tabId: i + 1,
      title: `Tab ${i + 1}`,
      url: `https://example.com/${i + 1}`,
      active: i === 0,
      audible: false,
      muted: false,
      discarded: false,
      collapsed: false,
      children: [],
    }));
    const state: WorkspaceState = {
      revision: 1,
      lastUpdatedAt: 1700000000000,
      preferences: DEFAULT_PREFERENCES,
      windows: [{ windowId: 1, focused: true, pinnedTabs: [], groups: [], ungrouped: manyTabs }],
    };

    const mock = createMockStore(state);
    render(<PopupApp store={mock.store} currentWindowId={1} />);

    const initialItems = screen.getAllByRole('treeitem');
    initialItems[0]!.focus();
    fireEvent.keyDown(initialItems[0]!, { key: 'End' });

    const lastRow = await screen.findByRole('treeitem', { name: /Tab 120/i });
    expect(lastRow).toHaveFocus();
    expect(lastRow).toHaveAttribute('tabindex', '0');
    expect(screen.getAllByRole('treeitem').length).toBeLessThan(60);

    fireEvent.keyDown(lastRow, { key: 'Home' });
    const firstRow = await screen.findByRole('treeitem', { name: /Ungrouped/i });
    expect(firstRow).toHaveFocus();
    expect(firstRow).toHaveAttribute('tabindex', '0');
    fireEvent.keyDown(firstRow, { key: 'ArrowDown' });
    const firstTab = await screen.findByRole('treeitem', { name: /^Tab 1$/i });
    expect(firstTab).toHaveFocus();
    expect(firstTab).toHaveAttribute('tabindex', '0');
    expect(screen.getAllByRole('treeitem').length).toBeLessThan(60);
  });

  it('remeasures virtual rows on density change while scrolled and preserves ArrowUp navigation', async () => {
    const manyTabs = Array.from({ length: 80 }, (_, i) => ({
      nodeId: `t-${i}`,
      kind: 'tab' as const,
      tabId: i + 1,
      title: `Tab ${i + 1}`,
      url: `https://example.com/${i + 1}`,
      active: i === 0,
      audible: false,
      muted: false,
      discarded: false,
      collapsed: false,
      children: [],
    }));
    const initialState: WorkspaceState = {
      revision: 1,
      lastUpdatedAt: 1700000000000,
      preferences: DEFAULT_PREFERENCES,
      windows: [{ windowId: 1, focused: true, pinnedTabs: [], groups: [], ungrouped: manyTabs }],
    };

    const mock = createMockStore(initialState);
    render(<PopupApp store={mock.store} currentWindowId={1} />);

    const tree = screen.getByRole('tree', { name: /workspace tabs/i });
    const startItems = screen.getAllByRole('treeitem');
    startItems[0]!.focus();
    fireEvent.keyDown(startItems[0]!, { key: 'End' });

    const lastBefore = await screen.findByRole('treeitem', { name: /Tab 80/i });
    expect(lastBefore).toHaveFocus();
    expect(lastBefore.style.height).toBe('28px');

    act(() => {
      mock.setState({
        ...initialState,
        revision: 2,
        preferences: {
          ...DEFAULT_PREFERENCES,
          appearance: { ...DEFAULT_PREFERENCES.appearance, density: 'comfortable' },
        },
      });
    });

    const lastAfter = await screen.findByRole('treeitem', { name: /Tab 80/i });
    expect(lastAfter.style.height).toBe('32px');
    expect(Number.parseFloat(tree.style.height)).toBeGreaterThan(80 * 28);

    fireEvent.keyDown(lastAfter, { key: 'ArrowUp' });
    const prevRow = await screen.findByRole('treeitem', { name: /Tab 79/i });
    expect(prevRow).toHaveFocus();
  });

  it('isolates keyboard shortcuts across inline rename, search, and command palette', () => {
    const mock = createMockStore(makeSampleState());
    render(<PopupApp store={mock.store} currentWindowId={1} />);

    const folderRow = screen.getByRole('treeitem', { name: /Lit Review/i });
    folderRow.focus();
    fireEvent.keyDown(folderRow, { key: 'F2' });

    const renameInput = screen.getByRole('textbox', { name: /rename folder/i });
    expect(renameInput).toHaveFocus();

    // Ctrl+K and ArrowDown must not open the palette or steal tree focus while renaming
    fireEvent.keyDown(renameInput, { key: 'k', ctrlKey: true });
    expect(screen.queryByRole('listbox', { name: /command palette/i })).toBeNull();
    fireEvent.keyDown(renameInput, { key: 'ArrowDown' });
    expect(renameInput).toHaveFocus();

    fireEvent.keyDown(renameInput, { key: 'Escape' });
    expect(mock.sendCommand).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'renameFolder' }),
    );
    expect(screen.getByRole('treeitem', { name: /Lit Review/i })).toHaveFocus();

    // Commit rename with Enter
    fireEvent.keyDown(screen.getByRole('treeitem', { name: /Lit Review/i }), { key: 'F2' });
    const renameAgain = screen.getByRole('textbox', { name: /rename folder/i });
    fireEvent.change(renameAgain, { target: { value: 'Renamed Lit' } });
    fireEvent.keyDown(renameAgain, { key: 'Enter' });
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'renameFolder',
      nodeId: 'f-lit',
      title: 'Renamed Lit',
    });
    expect(screen.getByRole('treeitem', { name: /Lit Review/i })).toHaveFocus();

    // Search -> Ctrl+K palette open/close -> ArrowDown into first tree row
    fireEvent.keyDown(window, { key: '/' });
    const search = screen.getByRole('searchbox', { name: /search tabs or groups/i });
    expect(search).toHaveFocus();

    fireEvent.keyDown(search, { key: 'k', ctrlKey: true });
    expect(screen.getByRole('listbox', { name: /command palette/i })).toBeInTheDocument();
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(screen.queryByRole('listbox', { name: /command palette/i })).toBeNull();
    expect(search).toHaveValue('');

    fireEvent.keyDown(search, { key: 'ArrowDown' });
    const firstTreeItem = screen.getAllByRole('treeitem')[0]!;
    expect(firstTreeItem).toHaveFocus();
  });
});

describe('OptionsApp', () => {
  it('renders Studio nav sections, vertical tablist navigation, error banner, and dispatches updatePreferences', () => {
    const mock = createMockStore(makeSampleState());
    render(<OptionsApp store={mock.store} />);

    const tablist = screen.getByRole('tablist');
    expect(tablist).toHaveAttribute('aria-orientation', 'vertical');

    const appearanceTab = screen.getByRole('tab', { name: /appearance/i });
    const treeTab = screen.getByRole('tab', { name: /tree & worker/i });
    expect(appearanceTab).toBeInTheDocument();
    expect(treeTab).toBeInTheDocument();

    appearanceTab.focus();
    fireEvent.keyDown(appearanceTab, { key: 'ArrowDown' });
    expect(treeTab).toHaveFocus();

    fireEvent.keyDown(treeTab, { key: 'Home' });
    expect(appearanceTab).toHaveFocus();

    act(() => {
      mock.setError('Cannot modify shared group');
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Cannot modify shared group');
    fireEvent.click(screen.getByRole('button', { name: /dismiss error/i }));
    expect(mock.clearError).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/focus mode/i)).toBeInTheDocument();
    expect(screen.getByText(/grouping rules/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /32px/i }));
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'updatePreferences',
      patch: { appearance: { density: 'comfortable' } },
    });

    fireEvent.click(screen.getByRole('button', { name: /^light$/i }));
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'updatePreferences',
      patch: { appearance: { theme: 'light' } },
    });

    fireEvent.click(screen.getByRole('tab', { name: /tree & worker/i }));
    fireEvent.click(screen.getByRole('button', { name: /close entire subtree/i }));
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'updatePreferences',
      patch: { behavior: { closeParentPolicy: 'close-subtree' } },
    });

    fireEvent.click(screen.getByRole('button', { name: /flat/i }));
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'updatePreferences',
      patch: { behavior: { nestUnderOpener: false } },
    });
  });

  it('supports v0.2 folder CRUD, indent/outdent, closeSubtree, omni-search Escape/ArrowDown/breadcrumbs, and recovery banner', async () => {
    const state = makeSampleState();
    state.preferences = {
      ...state.preferences,
      behavior: { closeParentPolicy: 'close-subtree', nestUnderOpener: true, groupNewTabs: false },
    };
    state.windows[0]!.groups[0]!.children[0]!.children[0]!.children = [
      {
        nodeId: 't-grandchild',
        kind: 'tab',
        tabId: 102,
        title: 'Nested Notes',
        url: 'https://notes.example/deep',
        active: false,
        audible: false,
        muted: false,
        discarded: false,
        collapsed: false,
        children: [],
      },
    ];
    state.recoverySnapshots = [
      {
        id: 'snap-1',
        createdAt: 1700000000000,
        reason: 'ambiguous_restart',
        windowCount: 1,
        tabCount: 6,
        folderCount: 2,
      },
    ];

    const mock = createMockStore(state);
    render(<PopupApp store={mock.store} currentWindowId={1} />);

    // Recovery banner Restore / Dismiss (await each in-flight command so buttons re-enable)
    expect(screen.getByText(/snapshot available/i)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /restore snapshot/i }));
    });
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'restoreRecoverySnapshot',
      snapshotId: 'snap-1',
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /dismiss snapshot/i }));
    });
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'dismissRecoverySnapshot',
      snapshotId: 'snap-1',
    });

    // + Folder creates folder under focused node (Research group by default)
    fireEvent.click(screen.getByRole('button', { name: /new folder/i }));
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'createFolder',
      windowId: 1,
      parentId: 'g-res',
      title: 'New folder',
    });

    // Inline rename folder: Escape cancels without sending renameFolder
    fireEvent.click(screen.getByRole('button', { name: /rename lit review/i }));
    const renameInput = screen.getByRole('textbox', { name: /rename folder/i });
    fireEvent.change(renameInput, { target: { value: 'Temp' } });
    fireEvent.keyDown(renameInput, { key: 'Escape' });
    expect(mock.sendCommand).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'renameFolder' }),
    );

    // Inline rename folder: Enter commits renameFolder
    fireEvent.click(screen.getByRole('button', { name: /rename lit review/i }));
    const renameInput2 = screen.getByRole('textbox', { name: /rename folder/i });
    fireEvent.change(renameInput2, { target: { value: 'Papers' } });
    fireEvent.keyDown(renameInput2, { key: 'Enter' });
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'renameFolder',
      nodeId: 'f-lit',
      title: 'Papers',
    });

    // Dissolve folder
    fireEvent.click(screen.getByRole('button', { name: /remove folder lit review/i }));
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'deleteFolder',
      nodeId: 'f-lit',
    });

    // Alt+ArrowRight / Alt+ArrowLeft indent & outdent
    const litRow = screen.getByRole('treeitem', { name: /lit review/i });
    litRow.focus();
    fireEvent.keyDown(litRow, { key: 'ArrowRight', altKey: true });
    expect(mock.sendCommand).toHaveBeenCalledWith({ type: 'indentNode', nodeId: 'f-lit' });
    fireEvent.keyDown(litRow, { key: 'ArrowLeft', altKey: true });
    expect(mock.sendCommand).toHaveBeenCalledWith({ type: 'outdentNode', nodeId: 'f-lit' });

    // closeParentPolicy === 'close-subtree' on parent tab dispatches closeSubtree with descriptive aria-label
    fireEvent.click(
      screen.getByRole('button', { name: 'Close PubMed Tree Study and nested tabs' }),
    );
    expect(mock.sendCommand).toHaveBeenCalledWith({ type: 'closeSubtree', nodeId: 't-101' });

    // Omni-search shows ancestorPath breadcrumb, ArrowDown focuses first row, Escape clears search
    const search = screen.getByRole('searchbox', { name: /search/i });
    search.focus();
    fireEvent.change(search, { target: { value: 'notes.example' } });
    expect(screen.getByText(/Research › Lit Review › PubMed Tree Study/i)).toBeInTheDocument();

    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(screen.getAllByRole('treeitem')[0]).toHaveFocus();

    search.focus();
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(search).toHaveValue('');
  });

  it('disables recovery Restore button while in-flight, displays (1 of 2), and uses distinct Options labels', async () => {
    const state = makeSampleState();
    state.recoverySnapshots = [
      {
        id: 's-1',
        createdAt: 1700000002000,
        reason: 'ambiguous_restart',
        windowCount: 1,
        tabCount: 4,
        folderCount: 1,
      },
      {
        id: 's-2',
        createdAt: 1700000001000,
        reason: 'ambiguous_restart',
        windowCount: 1,
        tabCount: 2,
        folderCount: 0,
      },
    ];
    let resolveCmd!: () => void;
    const mock = createMockStore(state);
    mock.sendCommand.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCmd = () => resolve({ ok: true, revision: 2 });
        }),
    );

    const { unmount } = render(<PopupApp store={mock.store} currentWindowId={1} />);
    expect(screen.getByText(/\(1 of 2\)/)).toBeInTheDocument();
    const restoreBtn = screen.getByRole('button', { name: /restore snapshot/i });
    fireEvent.click(restoreBtn);
    expect(restoreBtn).toBeDisabled();
    fireEvent.click(restoreBtn);
    expect(mock.sendCommand).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveCmd();
    });
    expect(restoreBtn).not.toBeDisabled();
    unmount();

    const optMock = createMockStore(state);
    render(<OptionsApp store={optMock.store} />);
    fireEvent.click(screen.getByRole('tab', { name: /tree & worker/i }));
    expect(screen.getByRole('button', { name: /Restore snapshot 1/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Restore snapshot 2/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Dismiss snapshot 1/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Dismiss snapshot 2/i })).toBeInTheDocument();
  });

  it('renders Undo/Redo controls, dispatches Ctrl+Z / Ctrl+Shift+Z shortcuts, shows window switcher pills, and displays v0.3 badges', () => {
    const state = makeSampleState();
    state.undoSummary = {
      canUndo: true,
      canRedo: true,
      undoLabel: 'Move item',
      redoLabel: 'Create folder',
    };
    state.windows.push({
      windowId: 2,
      focused: false,
      pinnedTabs: [],
      groups: [],
      ungrouped: [
        {
          nodeId: 't-win2',
          kind: 'tab',
          tabId: 901,
          title: 'Second Window Tab',
          url: 'https://win2.example',
          active: true,
          audible: false,
          muted: false,
          discarded: false,
          collapsed: false,
          children: [],
        },
      ],
    });

    const mock = createMockStore(state);
    const { unmount } = render(<PopupApp store={mock.store} currentWindowId={1} />);

    const undoBtn = screen.getByRole('button', { name: /Undo: Move item/i });
    const redoBtn = screen.getByRole('button', { name: /Redo: Create folder/i });
    expect(undoBtn).not.toBeDisabled();
    expect(redoBtn).not.toBeDisabled();
    fireEvent.click(undoBtn);
    expect(mock.sendCommand).toHaveBeenCalledWith({ type: 'undo' });
    fireEvent.click(redoBtn);
    expect(mock.sendCommand).toHaveBeenCalledWith({ type: 'redo' });

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(mock.sendCommand).toHaveBeenCalledTimes(3);
    fireEvent.keyDown(window, { key: 'Z', ctrlKey: true, shiftKey: true });
    expect(mock.sendCommand).toHaveBeenCalledTimes(4);

    // Search input Ctrl+Z should NOT hijack undo command
    const search = screen.getByRole('searchbox', { name: /search/i });
    fireEvent.keyDown(search, { key: 'z', ctrlKey: true });
    expect(mock.sendCommand).toHaveBeenCalledTimes(4);

    // Window switcher pills render when >1 window exists and switch displayed tree
    expect(screen.getByRole('button', { name: /Window 1/i })).toBeInTheDocument();
    const win2Pill = screen.getByRole('button', { name: /Window 2/i });
    fireEvent.click(win2Pill);
    expect(screen.getByText('Second Window Tab')).toBeInTheDocument();
    expect(screen.getByText(/v1\.2/)).toBeInTheDocument();
    unmount();

    const optMock = createMockStore(state);
    render(<OptionsApp store={optMock.store} />);
    expect(screen.getByText(/v1\.2/)).toBeInTheDocument();
  });

  it('ignores Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y when disabled and ignores Ctrl+Alt+Z (AltGr)', () => {
    const disabledState = makeSampleState();
    disabledState.undoSummary = { canUndo: false, canRedo: false };
    const disabledMock = createMockStore(disabledState);
    const { unmount } = render(<PopupApp store={disabledMock.store} currentWindowId={1} />);
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'Z', ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(window, { key: 'y', ctrlKey: true });
    expect(disabledMock.sendCommand).not.toHaveBeenCalled();
    unmount();

    const enabledState = makeSampleState();
    enabledState.undoSummary = {
      canUndo: true,
      canRedo: true,
      undoLabel: 'Move item',
      redoLabel: 'Move item',
    };
    const enabledMock = createMockStore(enabledState);
    render(<PopupApp store={enabledMock.store} currentWindowId={1} />);
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true, altKey: true });
    expect(enabledMock.sendCommand).not.toHaveBeenCalled();
  });

  it('supports v0.4 Focus Mode toggle, Focus Bar, Keep Open group pins, and dimming', () => {
    const state = makeSampleState();
    state.windows[0]!.groups.push({
      nodeId: 'g-dev',
      kind: 'group',
      chromeGroupId: 20,
      title: 'Development',
      color: 'blue',
      collapsed: false,
      shared: false,
      children: [
        {
          nodeId: 't-201',
          kind: 'tab',
          tabId: 201,
          title: 'PR #42',
          url: 'https://github.com/acme/repo/pull/42',
          active: false,
          audible: false,
          muted: false,
          discarded: false,
          collapsed: false,
          children: [],
        },
      ],
    });
    const mock = createMockStore(state);
    const { rerender } = render(<PopupApp store={mock.store} currentWindowId={1} />);

    const focusToggle = screen.getByRole('button', { name: /toggle focus mode/i });
    expect(focusToggle).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(focusToggle);
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'updatePreferences',
      patch: { focus: { enabled: true } },
    });

    const focusedState = {
      ...state,
      preferences: {
        ...state.preferences,
        focus: { enabled: true, keepOpenGroupIds: [] },
      },
    };
    const mock2 = createMockStore(focusedState);
    rerender(<PopupApp store={mock2.store} currentWindowId={1} />);

    expect(screen.getByRole('status')).toHaveTextContent(/Focus:\s*Research/i);
    fireEvent.click(screen.getByRole('button', { name: /^apply$/i }));
    expect(mock2.sendCommand).toHaveBeenCalledWith({
      type: 'applyFocusMode',
      windowId: 1,
    });

    const pinBtn = screen.getByRole('button', { name: /Keep Research open in Focus Mode/i });
    fireEvent.click(pinBtn);
    expect(mock2.sendCommand).toHaveBeenCalledWith({
      type: 'toggleGroupKeepOpen',
      groupNodeId: 'g-res',
      keepOpen: true,
    });

    const devRow = screen.getByRole('treeitem', { name: /Development/i });
    expect(devRow.className).toMatch(/rowFocusDimmed/);
  });

  it('opens Command Palette via >, Ctrl+K, or button and creates tab in new group with inline title', () => {
    const state = makeSampleState();
    const mock = createMockStore(state);
    render(<PopupApp store={mock.store} currentWindowId={1} />);

    // Open via Ctrl+K
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const listbox = screen.getByRole('listbox', { name: /command palette/i });
    expect(listbox).toBeInTheDocument();

    const search = screen.getByRole('combobox', { name: /search tabs or groups/i });
    expect(search).toHaveAttribute('aria-activedescendant');
    expect(search).toHaveAttribute('aria-autocomplete', 'list');
    expect(screen.getAllByRole('option')[0]).toHaveAttribute('tabindex', '-1');
    expect(screen.getAllByRole('option')[0]!.tagName).toBe('DIV');

    fireEvent.keyDown(search, { key: 'ArrowDown' });
    const secondDescendant = search.getAttribute('aria-activedescendant');
    expect(secondDescendant).toBeTruthy();

    // Type inline new group title and press Enter
    fireEvent.change(search, { target: { value: '> new group: Sprint 14' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'createTabInNewGroup',
      windowId: 1,
      title: 'Sprint 14',
    });
    expect(search).toHaveValue('');
    expect(screen.queryByRole('listbox', { name: /command palette/i })).not.toBeInTheDocument();

    // Ctrl+K works even when search input is already focused
    search.focus();
    fireEvent.keyDown(search, { key: 'k', ctrlKey: true });
    expect(screen.getByRole('listbox', { name: /command palette/i })).toBeInTheDocument();
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(screen.queryByRole('listbox', { name: /command palette/i })).not.toBeInTheDocument();

    // Button opens palette and Escape closes it
    fireEvent.click(screen.getByRole('button', { name: /open command palette/i }));
    expect(screen.getByRole('listbox', { name: /command palette/i })).toBeInTheDocument();
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(screen.queryByRole('listbox', { name: /command palette/i })).not.toBeInTheDocument();
  });

  it('renders live Decision Studio Focus Mode panel with Keep Open group pins, shared protection, and stale pin cleanup', () => {
    const state = makeSampleState();
    state.preferences = {
      ...state.preferences,
      focus: { enabled: false, keepOpenGroupIds: ['g-closed'] },
    };
    state.windows[0]!.groups.push({
      nodeId: 'g-shared',
      kind: 'group',
      chromeGroupId: 99,
      title: 'Team Sync',
      color: 'purple',
      collapsed: false,
      shared: true,
      children: [],
    });
    const mock = createMockStore(state);
    render(<OptionsApp store={mock.store} />);

    fireEvent.click(screen.getByRole('tab', { name: /focus mode/i }));
    expect(screen.queryByText(/planned for v0\.4/i)).not.toBeInTheDocument();
    expect(screen.getAllByText(/Protected \(Shared\)/i)).toHaveLength(2);
    expect(
      screen.queryByRole('button', { name: /Keep Team Sync open in Focus Mode/i }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /clear stale pins \(1\)/i }));
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'updatePreferences',
      patch: { focus: { keepOpenGroupIds: [] } },
    });

    fireEvent.click(screen.getByRole('button', { name: /^on$/i }));
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'updatePreferences',
      patch: { focus: { enabled: true } },
    });

    fireEvent.click(screen.getByRole('button', { name: /apply focus now/i }));
    expect(mock.sendCommand).toHaveBeenCalledWith({ type: 'applyFocusMode' });

    fireEvent.click(screen.getByRole('button', { name: /Keep Research open in Focus Mode/i }));
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'toggleGroupKeepOpen',
      groupNodeId: 'g-res',
      keepOpen: true,
    });
  });

  it('renders live Decision Studio Grouping Rules builder with diagnostics, reorder, switch, delete, apply, and URL test preview', async () => {
    const state = makeSampleState();
    state.groupingRules = [
      {
        id: 'r-1',
        pattern: 'github.com/acme/*',
        groupTitle: 'Org',
        color: 'blue',
        priority: 1,
        enabled: true,
      },
      {
        id: 'r-2',
        pattern: 'github.com/acme/nested-tabs/*',
        groupTitle: 'Repo',
        folderTitle: 'PRs',
        color: 'cyan',
        priority: 2,
        enabled: true,
      },
      {
        id: 'r-3',
        pattern: 'github.com/acme/*',
        groupTitle: 'Dup',
        color: 'green',
        priority: 3,
        enabled: true,
      },
    ];
    const mock = createMockStore(state);
    render(<OptionsApp store={mock.store} />);

    fireEvent.click(screen.getByRole('tab', { name: /grouping rules/i }));
    expect(screen.queryByText(/planned for v0\.4/i)).not.toBeInTheDocument();

    expect(screen.getByText('Shadowed by #1')).toBeInTheDocument();
    expect(screen.getByText('Duplicate of #1')).toBeInTheDocument();

    // Add Rule form parses Development › PR #42
    fireEvent.change(screen.getByLabelText(/rule url pattern/i), {
      target: { value: 'figma.com/file/*' },
    });
    fireEvent.change(screen.getByLabelText(/target group or folder/i), {
      target: { value: 'Development › PR #42' },
    });
    fireEvent.change(screen.getByLabelText(/target group color/i), {
      target: { value: 'purple' },
    });
    fireEvent.change(screen.getByLabelText(/rule priority/i), {
      target: { value: '4' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /add rule/i }));
    });
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'addGroupingRule',
      pattern: 'figma.com/file/*',
      groupTitle: 'Development',
      folderTitle: 'PR #42',
      color: 'purple',
      priority: 4,
      enabled: true,
    });

    // Switch toggle
    fireEvent.click(screen.getByRole('switch', { name: /toggle rule 1/i }));
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'updateGroupingRule',
      ruleId: 'r-1',
      patch: { enabled: false },
    });

    // Move up / down
    fireEvent.click(screen.getByRole('button', { name: /move rule 2 up/i }));
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'reorderGroupingRules',
      orderedRuleIds: ['r-2', 'r-1', 'r-3'],
    });

    // Delete
    fireEvent.click(screen.getByRole('button', { name: /delete rule 3/i }));
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'deleteGroupingRule',
      ruleId: 'r-3',
    });

    // Run rules
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /run rules on ungrouped tabs/i }));
    });
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'applyGroupingRules',
      scope: 'ungrouped',
    });

    // Priority input enforces max=9999, step=1, and rejects decimals / out-of-range
    const priorityInput = screen.getByLabelText(/rule priority/i);
    expect(priorityInput).toHaveAttribute('max', '9999');
    expect(priorityInput).toHaveAttribute('step', '1');
    const callsBeforeInvalid = mock.sendCommand.mock.calls.length;
    fireEvent.change(screen.getByLabelText(/rule url pattern/i), {
      target: { value: 'linear.app/*' },
    });
    fireEvent.change(screen.getByLabelText(/target group or folder/i), {
      target: { value: 'Work' },
    });
    fireEvent.change(priorityInput, { target: { value: '2.5' } });
    fireEvent.click(screen.getByRole('button', { name: /add rule/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(/integer between 1 and 9999/i);
    expect(mock.sendCommand).toHaveBeenCalledTimes(callsBeforeInvalid);

    // Live URL preview shows match and OAuth transit exclusion
    const testUrl = screen.getByLabelText(/test url against rules/i);
    fireEvent.change(testUrl, { target: { value: 'https://github.com/acme/repo/issues/1' } });
    expect(screen.getByText(/Matches #1/i)).toBeInTheDocument();

    fireEvent.change(testUrl, { target: { value: 'https://accounts.google.com/o/oauth2/auth' } });
    expect(screen.getByText(/Excluded.*transit/i)).toBeInTheDocument();

    // All rule table headers have scope="col"
    const headers = screen.getAllByRole('columnheader');
    for (const th of headers) {
      expect(th).toHaveAttribute('scope', 'col');
    }
  });

  it('filters Popup recovery banner to ambiguous_restart only and implements WAI-ARIA 1.2 role="group", * expand, and type-ahead', () => {
    const state = makeSampleState();
    state.windows[0]!.groups.push({
      nodeId: 'g-dev',
      kind: 'group',
      chromeGroupId: 30,
      title: 'Development',
      color: 'blue',
      collapsed: true,
      shared: false,
      children: [
        {
          nodeId: 't-dev',
          kind: 'tab',
          tabId: 201,
          title: 'PR #42',
          url: 'https://github.com/acme/repo/pull/42',
          active: false,
          audible: false,
          muted: false,
          discarded: false,
          collapsed: false,
          children: [],
        },
      ],
    });
    state.windows.push({
      windowId: 2,
      focused: false,
      pinnedTabs: [],
      groups: [],
      ungrouped: [],
    });
    state.recoverySnapshots = [
      {
        id: 'man-1',
        createdAt: 100,
        reason: 'manual',
        label: 'My Save',
        windowCount: 1,
        tabCount: 3,
        folderCount: 1,
      },
      {
        id: 'imp-1',
        createdAt: 90,
        reason: 'imported',
        label: 'Imported',
        windowCount: 1,
        tabCount: 2,
        folderCount: 0,
      },
    ];
    const mock = createMockStore(state);
    const { rerender } = render(<PopupApp store={mock.store} currentWindowId={1} />);

    // Manual/imported snapshots do NOT show the Popup crash-recovery banner
    expect(screen.queryByText(/snapshot available/i)).not.toBeInTheDocument();

    // Adding an ambiguous_restart snapshot shows banner counting ambiguous entries only
    const withAuto = {
      ...state,
      recoverySnapshots: [
        ...state.recoverySnapshots,
        {
          id: 'auto-1',
          createdAt: 80,
          reason: 'ambiguous_restart' as const,
          windowCount: 1,
          tabCount: 4,
          folderCount: 1,
        },
      ],
    };
    const mock2 = createMockStore(withAuto);
    rerender(<PopupApp store={mock2.store} currentWindowId={1} />);
    expect(screen.getByText(/snapshot available/i)).toBeInTheDocument();
    expect(screen.queryByText(/\(1 of 3\)/)).not.toBeInTheDocument();

    // Explicit role="group" on Browser windows and Pinned tabs strips
    expect(screen.getByRole('group', { name: /browser windows/i })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: /pinned tabs/i })).toBeInTheDocument();

    // Pressing * on Research expands collapsed sibling group Development (30) and skips shared Team Sprint (20)
    const resRow = screen.getByRole('treeitem', { name: /Research/i });
    resRow.focus();
    fireEvent.keyDown(resRow, { key: '*' });
    expect(mock2.sendCommand).toHaveBeenCalledTimes(1);
    expect(mock2.sendCommand).toHaveBeenCalledWith({
      type: 'toggleChromeGroupCollapse',
      groupId: 30,
      collapsed: false,
    });
    expect(mock2.sendCommand).not.toHaveBeenCalledWith({
      type: 'toggleChromeGroupCollapse',
      groupId: 20,
      collapsed: false,
    });

    // Type-ahead: pressing 'd' jumps focus to Development treeitem
    fireEvent.keyDown(resRow, { key: 'd' });
    expect(screen.getByRole('treeitem', { name: /Development/i })).toHaveFocus();

    // Command Palette scrolls active option into view on ArrowDown
    const origScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const scrollSpy = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollSpy;
    try {
      const searchBox = screen.getByLabelText(/search tabs or groups/i);
      fireEvent.change(searchBox, { target: { value: '>' } });
      fireEvent.keyDown(searchBox, { key: 'ArrowDown' });
      expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' });
    } finally {
      HTMLElement.prototype.scrollIntoView = origScrollIntoView;
    }
  });

  it('renders live Decision Studio Snapshots panel with skip link, scrubbing toggle, export/import, and reusable snapshot actions', async () => {
    const state = makeSampleState();
    state.recoverySnapshots = [
      {
        id: 'm-1',
        createdAt: 1700000000000,
        reason: 'manual',
        label: 'Release v1',
        scrubbedQueryParams: true,
        windowCount: 1,
        tabCount: 4,
        folderCount: 1,
      },
      {
        id: 'i-1',
        createdAt: 1699999990000,
        reason: 'imported',
        label: 'Shared Setup',
        windowCount: 1,
        tabCount: 2,
        folderCount: 0,
      },
      {
        id: 'a-1',
        createdAt: 1699999980000,
        reason: 'ambiguous_restart',
        windowCount: 1,
        tabCount: 3,
        folderCount: 1,
      },
    ];
    const mock = createMockStore(state);
    mock.sendCommand.mockImplementation(async (cmd) => {
      if (cmd.type === 'exportSnapshotJson') {
        return {
          ok: true,
          revision: 3,
          exportedJson: '{"format":"nested-tabs-snapshot","version":1}',
        };
      }
      return { ok: true, revision: 3, snapshotId: 'new-1' };
    });

    render(<OptionsApp store={mock.store} />);
    const skipLink = screen.getByRole('link', { name: /skip to active panel/i });
    expect(skipLink).toHaveAttribute('href', '#studio-panel-appearance');
    expect(document.getElementById('studio-panel-appearance')).toHaveAttribute('tabindex', '-1');

    // Tree & Worker panel only lists ambiguous_restart snapshots (never manual/imported)
    fireEvent.click(screen.getByRole('tab', { name: /tree/i }));
    const treePanel = document.getElementById('studio-panel-tree')!;
    expect(treePanel).toHaveAttribute('tabindex', '-1');
    expect(within(treePanel).getAllByRole('button', { name: /^Dismiss snapshot/i })).toHaveLength(
      1,
    );
    expect(within(treePanel).getByText(/3 tabs/i)).toBeInTheDocument();
    expect(within(treePanel).queryByText(/4 tabs/i)).not.toBeInTheDocument();
    expect(within(treePanel).queryByText(/2 tabs/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /snapshots/i }));
    expect(skipLink).toHaveAttribute('href', '#studio-panel-snapshots');
    expect(document.getElementById('studio-panel-snapshots')).toHaveAttribute('tabindex', '-1');
    expect(screen.queryByText(/planned for v1\.0/i)).not.toBeInTheDocument();

    expect(screen.getByText('Manual')).toBeInTheDocument();
    expect(screen.getByText('Imported')).toBeInTheDocument();
    expect(screen.getByText('Auto Recovery')).toBeInTheDocument();

    // Save Manual Snapshot with query scrubbing toggled ON
    fireEvent.click(screen.getByRole('switch', { name: /scrub url query parameters/i }));
    fireEvent.change(screen.getByLabelText(/snapshot label/i), { target: { value: 'Release v1' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /save manual snapshot/i }));
    });
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'createManualSnapshot',
      label: 'Release v1',
      scrubQueryParams: true,
    });

    // Export Current Workspace JSON renders exportedJson preview
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /export current workspace json/i }));
    });
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'exportSnapshotJson',
      scrubQueryParams: true,
      includeRules: true,
    });
    expect(screen.getByLabelText(/exported snapshot json/i)).toHaveValue(
      '{"format":"nested-tabs-snapshot","version":1}',
    );

    // Import Snapshot dispatches importSnapshotJson
    fireEvent.change(screen.getByLabelText(/snapshot json payload/i), {
      target: { value: '{"version":1,"savedAt":1,"windows":[],"collapsedNodeIds":[]}' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^import snapshot$/i }));
    });
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'importSnapshotJson',
      json: '{"version":1,"savedAt":1,"windows":[],"collapsedNodeIds":[]}',
      label: undefined,
      scrubQueryParams: true,
      importRules: true,
    });

    // Oversized file picker selection is rejected before reading and resets input value
    const fileInput = screen.getByLabelText(/import snapshot json file/i) as HTMLInputElement;
    const hugeFile = new File(['{}'], 'huge.json', { type: 'application/json' });
    Object.defineProperty(hugeFile, 'size', { value: MAX_IMPORT_JSON_BYTES + 10 });
    fireEvent.change(fileInput, { target: { files: [hugeFile] } });
    expect(screen.getByRole('status')).toHaveTextContent(/exceeds maximum size/i);
    expect(screen.getByLabelText(/snapshot json payload/i)).toHaveValue('');
    expect(fileInput.value).toBe('');

    // File read rejection surfaces a status message cleanly
    const brokenFile = new File(['{}'], 'broken.json', { type: 'application/json' });
    brokenFile.text = vi.fn().mockRejectedValue(new Error('disk error'));
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [brokenFile] } });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByRole('status')).toHaveTextContent(/failed to read selected json file/i);
  });

  it('renders Popup Assisted Grouping suggestion tray and hides when manual or searching', async () => {
    const state = makeSampleState();
    state.suggestions = [
      {
        id: 'sug-1',
        windowId: 1,
        tabNodeId: 't-301',
        tabId: 301,
        tabTitle: 'Issue #51 nested-tabs',
        tabUrl: 'https://github.com/acme/nested-tabs/issues/51',
        targetGroupNodeId: 'g-res',
        targetGroupTitle: 'Research',
        targetGroupColor: 'cyan',
        targetFolderNodeId: 'f-lit',
        targetFolderTitle: 'Lit Review',
        score: 86,
        runnerUpScore: 18,
        margin: 68,
        band: 'would-auto',
        reasons: ['Same repo acme/nested-tabs'],
        signals: [{ id: 'workspace', label: 'Structured Workspace', points: 35, max: 35 }],
        dismissKey: 't-301|https://github.com/acme/nested-tabs/issues/51|grp:g-res',
      },
      {
        id: 'sug-2',
        windowId: 1,
        tabNodeId: 't-302',
        tabId: 302,
        tabTitle: 'Other PR',
        tabUrl: 'https://github.com/acme/nested-tabs/pull/88',
        targetGroupNodeId: 'g-res',
        targetGroupTitle: 'Research',
        targetGroupColor: 'cyan',
        score: 60,
        runnerUpScore: 10,
        margin: 50,
        band: 'suggest',
        reasons: ['Same repo acme/nested-tabs'],
        signals: [{ id: 'workspace', label: 'Structured Workspace', points: 35, max: 35 }],
        dismissKey: 't-302|https://github.com/acme/nested-tabs/pull/88|grp:g-res',
      },
    ];
    const mock = createMockStore(state);
    const { rerender } = render(<PopupApp store={mock.store} currentWindowId={1} />);

    const tray = screen.getByRole('region', { name: /assisted grouping suggestions/i });
    expect(within(tray).getByText(/Research › Lit Review/i)).toBeInTheDocument();
    expect(within(tray).getByText(/86 · \+68/)).toBeInTheDocument();
    expect(within(tray).getByText(/Same repo acme\/nested-tabs/i)).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(within(tray).getByRole('button', { name: /^Accept$/i }));
    });
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'acceptSuggestion',
      suggestionId: 'sug-1',
    });

    await act(async () => {
      fireEvent.click(within(tray).getByRole('button', { name: /^Dismiss$/i }));
    });
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'dismissSuggestion',
      suggestionId: 'sug-1',
    });

    await act(async () => {
      fireEvent.click(within(tray).getByRole('button', { name: /dismiss all/i }));
    });
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'dismissAllSuggestions',
      windowId: 1,
    });

    // Hides when searching
    fireEvent.change(screen.getByLabelText(/search tabs or groups/i), {
      target: { value: 'valibot' },
    });
    expect(
      screen.queryByRole('region', { name: /assisted grouping suggestions/i }),
    ).not.toBeInTheDocument();

    // Hides when grouping mode is manual
    fireEvent.change(screen.getByLabelText(/search tabs or groups/i), { target: { value: '' } });
    const manualState = {
      ...state,
      preferences: {
        ...state.preferences,
        grouping: { ...state.preferences.grouping, mode: 'manual' as const },
      },
    };
    const mockManual = createMockStore(manualState);
    rerender(<PopupApp store={mockManual.store} currentWindowId={1} />);
    expect(
      screen.queryByRole('region', { name: /assisted grouping suggestions/i }),
    ).not.toBeInTheDocument();
  });

  it('renders graduated Decision Studio Decision Control panel with mode switch, sliders, signal table, and pending suggestions', async () => {
    const state = makeSampleState();
    state.suggestions = [
      {
        id: 'sug-1',
        windowId: 1,
        tabNodeId: 't-301',
        tabId: 301,
        tabTitle: 'Issue #51 nested-tabs',
        tabUrl: 'https://github.com/acme/nested-tabs/issues/51',
        targetGroupNodeId: 'g-res',
        targetGroupTitle: 'Research',
        targetGroupColor: 'cyan',
        score: 86,
        runnerUpScore: 18,
        margin: 68,
        band: 'would-auto',
        reasons: ['Same repo acme/nested-tabs'],
        signals: [{ id: 'workspace', label: 'Structured Workspace', points: 35, max: 35 }],
        dismissKey: 't-301|https://github.com/acme/nested-tabs/issues/51|grp:g-res',
      },
    ];
    const mock = createMockStore(state);
    render(<OptionsApp store={mock.store} />);

    fireEvent.click(screen.getByRole('tab', { name: /decision control/i }));
    const panel = document.getElementById('studio-panel-control')!;
    expect(panel).toHaveAttribute('tabindex', '-1');
    expect(screen.queryByText(/planned for v1\.1/i)).not.toBeInTheDocument();

    // Smart Auto is now graduated and enabled in v1.2
    expect(within(panel).getByRole('button', { name: /smart auto/i })).not.toBeDisabled();

    // Switching to Manual Only sends updatePreferences
    await act(async () => {
      fireEvent.click(within(panel).getByRole('button', { name: /manual only/i }));
    });
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'updatePreferences',
      patch: { grouping: { mode: 'manual' } },
    });

    // Updating auto threshold below suggest threshold clamps suggestThreshold
    fireEvent.change(within(panel).getByLabelText(/auto-assign score gate/i), {
      target: { value: '55' },
    });
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'updatePreferences',
      patch: { grouping: { autoThreshold: 55 } },
    });

    // Signal weight table headers use scope="col" and pending suggestions Accept/Dismiss work
    const headers = within(panel).getAllByRole('columnheader');
    expect(headers.length).toBeGreaterThanOrEqual(3);
    expect(headers[0]).toHaveAttribute('scope', 'col');

    // OAuth/SSO reference lists EXTRA_TRANSIT_HOSTS too
    expect(within(panel).getByText('login.live.com/*')).toBeInTheDocument();
    expect(within(panel).getByText('appleid.apple.com/*')).toBeInTheDocument();

    // Accept / Dismiss buttons disable while command is in flight
    let resolveAccept!: (v: { ok: true; revision: number }) => void;
    mock.sendCommand.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveAccept = resolve;
        }),
    );
    const acceptBtn = within(panel).getByRole('button', { name: /^Accept Issue #51/i });
    const dismissBtn = within(panel).getByRole('button', { name: /^Dismiss Issue #51/i });
    fireEvent.click(acceptBtn);
    expect(acceptBtn).toBeDisabled();
    expect(dismissBtn).toBeDisabled();
    await act(async () => {
      resolveAccept({ ok: true, revision: 4 });
    });
    expect(acceptBtn).not.toBeDisabled();
    expect(dismissBtn).not.toBeDisabled();
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'acceptSuggestion',
      suggestionId: 'sug-1',
    });

    // suggestThreshold slider caps max at autoThreshold when autoThreshold < 70
    const cappedState = {
      ...state,
      preferences: {
        ...state.preferences,
        grouping: { ...state.preferences.grouping, autoThreshold: 55, suggestThreshold: 45 },
      },
    };
    const mockCapped = createMockStore(cappedState);
    const { container } = render(<OptionsApp store={mockCapped.store} />);
    const cappedTabs = within(container).getAllByRole('tab', { name: /decision control/i });
    fireEvent.click(cappedTabs[0]!);
    expect(container.querySelector('#nt-gate-suggest')).toHaveAttribute('max', '55');
  });

  it('renders duplicate badges, Locked indicator, and rule promotion banner in PopupApp plus Smart Auto and graduated Simulator in OptionsApp', async () => {
    const state = makeSampleState();
    state.windows[0]!.ungrouped.push({
      nodeId: 't-302',
      kind: 'tab',
      tabId: 302,
      title: 'Valibot Schema Dup',
      url: 'https://valibot.dev?utm_source=chat',
      active: false,
      audible: false,
      muted: false,
      discarded: false,
      collapsed: false,
      children: [],
    });
    state.lockedTabNodeIds = ['t-301'];
    state.rulePromotions = [
      {
        id: 'promo:1',
        pattern: 'figma.com/*',
        groupTitle: 'Design',
        color: 'pink',
        accepted: 5,
        rejected: 0,
        ratio: 0.78,
      },
    ];
    const mock = createMockStore(state);
    const { unmount } = render(<PopupApp store={mock.store} currentWindowId={1} />);
    expect(screen.getAllByText(/dup ×2/i).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/Locked/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /promote to rule/i })).toBeInTheDocument();
    unmount();

    const optMock = createMockStore(state);
    optMock.sendCommand.mockImplementation(async (cmd) => {
      if (cmd.type === 'simulateUrlDecision') {
        return {
          ok: true,
          revision: 2,
          simulation: {
            url: cmd.url,
            verdict: 'auto-assign',
            targetGroupNodeId: 'grp-research',
            targetGroupTitle: 'Research',
            score: 86,
            runnerUpScore: 18,
            margin: 68,
            reasons: ['Same repo github.com/acme/repo'],
            signals: [
              { id: 'workspace', label: 'Structured Workspace', points: 35, max: 35 },
              { id: 'affinity', label: 'Feedback Affinity', points: 8, max: 10 },
            ],
          },
        };
      }
      return { ok: true, revision: 2 };
    });
    render(<OptionsApp store={optMock.store} />);
    expect(screen.getByText(/v1\.2/)).toBeInTheDocument();

    // Decision Control: Smart Auto is enabled + lifecycle controls present
    fireEvent.click(screen.getByRole('tab', { name: /decision control/i }));
    const controlPanel = document.getElementById('studio-panel-control')!;
    const smartAutoBtn = within(controlPanel).getByRole('button', { name: /smart auto/i });
    expect(smartAutoBtn).not.toBeDisabled();
    fireEvent.click(smartAutoBtn);
    expect(optMock.sendCommand).toHaveBeenCalledWith({
      type: 'updatePreferences',
      patch: { grouping: { mode: 'auto' } },
    });
    expect(within(controlPanel).getByLabelText(/navigation settle debounce/i)).toBeInTheDocument();
    expect(
      within(controlPanel).getByRole('switch', { name: /enable idle tab discard/i }),
    ).toBeInTheDocument();
    expect(
      within(controlPanel).getByRole('switch', { name: /show duplicate url badges/i }),
    ).toBeInTheDocument();

    // Simulator panel graduated (zero Planned for v1.2)
    fireEvent.click(screen.getByRole('tab', { name: /simulator/i }));
    const simPanel = document.getElementById('studio-panel-simulator')!;
    expect(simPanel).toHaveAttribute('tabindex', '-1');
    expect(screen.queryByText(/planned for v1\.2/i)).not.toBeInTheDocument();
    await act(async () => {
      fireEvent.click(within(simPanel).getByRole('button', { name: /evaluate url/i }));
    });
    expect(within(simPanel).getByText('86')).toBeInTheDocument();
    expect(within(simPanel).getByRole('cell', { name: 'Feedback Affinity' })).toBeInTheDocument();

    // Failed simulateUrlDecision clears stale simulation result
    optMock.sendCommand.mockResolvedValueOnce({
      ok: false,
      revision: 2,
      error: { code: 'INVALID_URL', message: 'Bad URL' },
    });
    await act(async () => {
      fireEvent.click(within(simPanel).getByRole('button', { name: /evaluate url/i }));
    });
    expect(
      within(simPanel).queryByRole('region', { name: /simulation result/i }),
    ).not.toBeInTheDocument();

    // Multiple Rule Promotions rows expose unique accessible names
    const promoState = makeSampleState();
    promoState.rulePromotions = [
      {
        id: 'promo:1',
        pattern: 'figma.com/*',
        groupTitle: 'Design',
        color: 'pink',
        accepted: 5,
        rejected: 0,
        ratio: 0.78,
      },
      {
        id: 'promo:2',
        pattern: 'linear.app/*',
        groupTitle: 'Product',
        color: 'purple',
        accepted: 6,
        rejected: 0,
        ratio: 0.8,
      },
    ];
    const promoMock = createMockStore(promoState);
    const { container: promoContainer } = render(<OptionsApp store={promoMock.store} />);
    fireEvent.click(within(promoContainer).getByRole('tab', { name: /decision control/i }));
    expect(
      within(promoContainer).getByRole('button', { name: 'Promote to Rule: figma.com/* → Design' }),
    ).toBeInTheDocument();
    expect(
      within(promoContainer).getByRole('button', {
        name: 'Promote to Rule: linear.app/* → Product',
      }),
    ).toBeInTheDocument();
    expect(
      within(promoContainer).getByRole('button', {
        name: 'Dismiss promotion figma.com/* → Design',
      }),
    ).toBeInTheDocument();
    expect(
      within(promoContainer).getByRole('button', {
        name: 'Dismiss promotion linear.app/* → Product',
      }),
    ).toBeInTheDocument();
  });

  it('renders RAM-only Session Diagnostics, copies strict JSON, and falls back to preview on clipboard failure', async () => {
    const diagMock = createMockStore(makeSampleState());
    diagMock.getDiagnostics.mockResolvedValue([
      {
        seq: 1,
        tsSec: 1_798_539_100,
        kind: 'sw.hydrate',
        outcome: 'warm',
        durationMs: 12,
        windowCount: 1,
        tabCount: 4,
        groupCount: 1,
      },
      {
        seq: 2,
        tsSec: 1_798_539_105,
        kind: 'sw.command',
        outcome: 'error',
        command: 'toggleChromeGroupCollapse',
        errorCode: 'SHARED_GROUP',
        durationMs: 3,
      },
    ]);

    const writeText = vi.fn(async () => {});
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    try {
      const { container } = render(<OptionsApp store={diagMock.store} />);
      await act(async () => {
        fireEvent.click(within(container).getByRole('tab', { name: /tree & worker/i }));
      });

      const section = within(container).getByRole('region', { name: /session diagnostics/i });
      expect(within(section).getByText('2 / 200')).toBeInTheDocument();
      expect(within(section).getByText('v1.2.0')).toBeInTheDocument();
      expect(within(section).getByText('SHARED_GROUP')).toBeInTheDocument();
      expect(within(section).getByText('toggleChromeGroupCollapse')).toBeInTheDocument();

      const previewBtn = within(section).getByRole('button', { name: /show json preview/i });
      expect(previewBtn).toHaveAttribute('aria-expanded', 'false');
      await act(async () => {
        fireEvent.click(previewBtn);
      });
      const toggledPreview = within(section).getByRole('textbox', {
        name: /diagnostics json preview/i,
      });
      expect(toggledPreview).toHaveAttribute('id', 'nt-diag-json-preview');
      expect(previewBtn).toHaveAttribute('aria-controls', 'nt-diag-json-preview');
      expect(previewBtn).toHaveAttribute('aria-expanded', 'true');
      await act(async () => {
        fireEvent.click(previewBtn);
      });

      // Refresh fetches latest records from storage.session and updates stats + table
      diagMock.getDiagnostics.mockResolvedValueOnce([
        {
          seq: 1,
          tsSec: 1_798_539_100,
          kind: 'sw.hydrate',
          outcome: 'warm',
          durationMs: 12,
          windowCount: 1,
          tabCount: 4,
          groupCount: 1,
        },
        {
          seq: 2,
          tsSec: 1_798_539_105,
          kind: 'sw.command',
          outcome: 'error',
          command: 'toggleChromeGroupCollapse',
          errorCode: 'SHARED_GROUP',
          durationMs: 3,
        },
        {
          seq: 3,
          tsSec: 1_798_539_110,
          kind: 'sw.alarm',
          outcome: 'ok',
          tabCount: 2,
        },
      ]);
      await act(async () => {
        fireEvent.click(within(section).getByRole('button', { name: /^refresh$/i }));
      });
      expect(within(section).getByText('3 / 200')).toBeInTheDocument();
      expect(within(section).getByText('sw.alarm')).toBeInTheDocument();
      expect(within(section).getByRole('status')).toHaveTextContent(/refreshed 3 diagnostic/i);

      diagMock.getDiagnostics.mockResolvedValueOnce([
        {
          seq: 1,
          tsSec: 1_798_539_100,
          kind: 'sw.hydrate',
          outcome: 'warm',
          durationMs: 12,
          windowCount: 1,
          tabCount: 4,
          groupCount: 1,
        },
        {
          seq: 2,
          tsSec: 1_798_539_105,
          kind: 'sw.command',
          outcome: 'error',
          command: 'toggleChromeGroupCollapse',
          errorCode: 'SHARED_GROUP',
          durationMs: 3,
        },
      ]);
      await act(async () => {
        fireEvent.click(within(section).getByRole('button', { name: /copy diagnostics/i }));
      });
      expect(writeText).toHaveBeenCalledTimes(1);
      const copiedText = (writeText.mock.calls[0] as unknown as [string])[0];
      const parsed = JSON.parse(copiedText) as {
        format: string;
        version: number;
        extensionVersion: string;
        summary: { recordCount: number; errorCount: number };
        records: unknown[];
      };
      expect(parsed.format).toBe('nested-tabs-diagnostics');
      expect(parsed.version).toBe(1);
      expect(parsed.extensionVersion).toBe('1.2.0');
      expect(parsed.summary).toEqual({ recordCount: 2, errorCount: 1 });
      expect(copiedText).not.toContain('docs.example');
      expect(copiedText).not.toContain('Roadmap Doc');
      expect(within(section).getByRole('status')).toHaveTextContent(/copied 2 diagnostic/i);

      // Clipboard rejection reveals selectable read-only JSON preview fallback
      writeText.mockRejectedValueOnce(new Error('Clipboard blocked'));
      await act(async () => {
        fireEvent.click(within(section).getByRole('button', { name: /copy diagnostics/i }));
      });
      const preview = within(section).getByRole('textbox', {
        name: /diagnostics json preview/i,
      }) as HTMLTextAreaElement;
      expect(preview).toHaveAttribute('readonly');
      expect(JSON.parse(preview.value).summary).toEqual({ recordCount: 2, errorCount: 1 });
      expect(within(section).getByRole('status')).toHaveTextContent(/clipboard unavailable/i);
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: originalClipboard,
      });
    }

    // Invalid extensionVersion is clamped to "unknown" (never rendered as "vhttps://...")
    const badVerMock = createMockStore(makeSampleState());
    badVerMock.getExtensionVersion.mockReturnValue('https://bad.example');
    const badRender = render(<OptionsApp store={badVerMock.store} />);
    await act(async () => {
      fireEvent.click(within(badRender.container).getByRole('tab', { name: /tree & worker/i }));
    });
    const badSection = within(badRender.container).getByRole('region', {
      name: /session diagnostics/i,
    });
    expect(within(badSection).getByText('unknown')).toBeInTheDocument();
    expect(within(badSection).queryByText(/bad\.example/i)).not.toBeInTheDocument();
  });

  it('preserves rule, simulator, and snapshot drafts across tab switches', () => {
    const mock = createMockStore(makeSampleState());
    const { container } = render(<OptionsApp store={mock.store} />);

    // Grouping Rules drafts
    fireEvent.click(within(container).getByRole('tab', { name: /grouping rules/i }));
    fireEvent.change(within(container).getByLabelText(/rule url pattern/i), {
      target: { value: 'docs.example/*' },
    });
    fireEvent.change(within(container).getByLabelText(/target group or folder/i), {
      target: { value: 'Docs › Spec' },
    });
    fireEvent.change(within(container).getByLabelText(/test url against rules/i), {
      target: { value: 'https://docs.example/guide' },
    });

    // Simulator draft
    fireEvent.click(within(container).getByRole('tab', { name: /simulator/i }));
    fireEvent.change(within(container).getByLabelText(/candidate url/i), {
      target: { value: 'https://custom.example/work/42' },
    });

    // Snapshots drafts & switch toggles
    fireEvent.click(within(container).getByRole('tab', { name: /snapshots/i }));
    fireEvent.change(within(container).getByLabelText(/snapshot label/i), {
      target: { value: 'Before Refactor' },
    });
    fireEvent.change(within(container).getByLabelText(/snapshot json payload/i), {
      target: { value: '{"format":"nested-tabs-snapshot","version":1}' },
    });
    fireEvent.click(within(container).getByRole('switch', { name: /scrub url query parameters/i }));
    fireEvent.click(
      within(container).getByRole('switch', { name: /include grouping rules on export/i }),
    );

    // Switch away to Appearance and verify every draft survived unmount/remount
    fireEvent.click(within(container).getByRole('tab', { name: /appearance/i }));

    fireEvent.click(within(container).getByRole('tab', { name: /grouping rules/i }));
    expect(within(container).getByLabelText(/rule url pattern/i)).toHaveValue('docs.example/*');
    expect(within(container).getByLabelText(/target group or folder/i)).toHaveValue('Docs › Spec');
    expect(within(container).getByLabelText(/test url against rules/i)).toHaveValue(
      'https://docs.example/guide',
    );

    fireEvent.click(within(container).getByRole('tab', { name: /simulator/i }));
    expect(within(container).getByLabelText(/candidate url/i)).toHaveValue(
      'https://custom.example/work/42',
    );

    fireEvent.click(within(container).getByRole('tab', { name: /snapshots/i }));
    expect(within(container).getByLabelText(/snapshot label/i)).toHaveValue('Before Refactor');
    expect(within(container).getByLabelText(/snapshot json payload/i)).toHaveValue(
      '{"format":"nested-tabs-snapshot","version":1}',
    );
    expect(
      within(container).getByRole('switch', { name: /scrub url query parameters/i }),
    ).toHaveAttribute('aria-checked', 'true');
    expect(
      within(container).getByRole('switch', { name: /include grouping rules on export/i }),
    ).toHaveAttribute('aria-checked', 'false');
  });

  it('ignores stale out-of-order diagnostics responses under StrictMode', async () => {
    const deferred: Array<(records: DiagnosticRecord[]) => void> = [];
    const mock = createMockStore(makeSampleState());
    mock.getDiagnostics.mockImplementation(
      () =>
        new Promise<DiagnosticRecord[]>((resolve) => {
          deferred.push(resolve);
        }),
    );

    const { container } = render(
      <StrictMode>
        <OptionsApp store={mock.store} />
      </StrictMode>,
    );

    // 1. Exercise effect cleanup (`cancelled = true`) while reqId is still current
    fireEvent.click(within(container).getByRole('tab', { name: /tree & worker/i }));
    expect(deferred).toHaveLength(1);
    const initialCancelled = deferred.shift()!;

    fireEvent.click(within(container).getByRole('tab', { name: /appearance/i }));
    await act(async () => {
      initialCancelled([{ seq: 5, tsSec: 1_798_539_050, kind: 'sw.hydrate', outcome: 'warm' }]);
    });

    fireEvent.click(within(container).getByRole('tab', { name: /tree & worker/i }));
    const section = within(container).getByRole('region', { name: /session diagnostics/i });
    expect(within(section).queryByText('5')).not.toBeInTheDocument();
    expect(deferred).toHaveLength(1);
    const secondInitial = deferred.shift()!;

    // 2. Exercise sequence race (`reqId !== diagReqSeqRef.current`): Refresh (seq 20) beats seq 10
    fireEvent.click(within(section).getByRole('button', { name: /^refresh$/i }));
    expect(deferred).toHaveLength(1);
    const refreshResolver = deferred.shift()!;

    await act(async () => {
      refreshResolver([
        { seq: 20, tsSec: 1_798_539_200, kind: 'sw.command', outcome: 'ok', command: 'resync' },
      ]);
    });
    expect(within(section).getByText('20')).toBeInTheDocument();

    await act(async () => {
      secondInitial([
        { seq: 10, tsSec: 1_798_539_100, kind: 'sw.hydrate', outcome: 'cold_recovery' },
      ]);
    });
    expect(within(section).getByText('20')).toBeInTheDocument();
    expect(within(section).queryByText('10')).not.toBeInTheDocument();
  });

  it('shares one recovery busy guard across Tree & Worker and Snapshots panels', async () => {
    let resolveRestore!: (result: CommandResult) => void;
    const sample = makeSampleState();
    sample.recoverySnapshots = [
      {
        id: 'rec-shared-1',
        createdAt: 1_700_000_000_000,
        reason: 'ambiguous_restart',
        windowCount: 1,
        tabCount: 3,
        folderCount: 1,
        label: 'Restart Backup',
      },
    ];
    const mock = createMockStore(sample);
    mock.sendCommand.mockImplementation((cmd) => {
      if (cmd.type === 'restoreRecoverySnapshot') {
        return new Promise<CommandResult>((resolve) => {
          resolveRestore = resolve;
        });
      }
      return Promise.resolve({ ok: true, revision: 2 });
    });

    const { container } = render(<OptionsApp store={mock.store} />);
    await act(async () => {
      fireEvent.click(within(container).getByRole('tab', { name: /tree & worker/i }));
    });
    fireEvent.click(within(container).getByRole('button', { name: /restore snapshot 1/i }));

    fireEvent.click(within(container).getByRole('tab', { name: /snapshots/i }));
    const restoreBtn = within(container).getByRole('button', { name: 'Restore Restart Backup' });
    const deleteBtn = within(container).getByRole('button', { name: 'Delete Restart Backup' });
    expect(restoreBtn).toBeDisabled();
    expect(deleteBtn).toBeDisabled();

    await act(async () => {
      resolveRestore({ ok: true, revision: 2 });
    });
    expect(restoreBtn).not.toBeDisabled();
    expect(deleteBtn).not.toBeDisabled();
  });

  it('retains snapshot import completion status after switching tabs while in flight', async () => {
    let resolveImport!: (result: CommandResult) => void;
    const mock = createMockStore(makeSampleState());
    mock.sendCommand.mockImplementation((cmd) => {
      if (cmd.type === 'importSnapshotJson') {
        return new Promise<CommandResult>((resolve) => {
          resolveImport = resolve;
        });
      }
      return Promise.resolve({ ok: true, revision: 2 });
    });

    const { container } = render(<OptionsApp store={mock.store} />);
    fireEvent.click(within(container).getByRole('tab', { name: /snapshots/i }));
    fireEvent.change(within(container).getByLabelText(/snapshot json payload/i), {
      target: { value: '{"format":"nested-tabs-snapshot","version":1,"windows":[]}' },
    });
    fireEvent.click(within(container).getByRole('button', { name: /import snapshot/i }));

    // Leave Snapshots while import command is still in flight
    fireEvent.click(within(container).getByRole('tab', { name: /appearance/i }));
    await act(async () => {
      resolveImport({ ok: true, revision: 2 });
    });

    fireEvent.click(within(container).getByRole('tab', { name: /snapshots/i }));
    expect(within(container).getByRole('status')).toHaveTextContent(
      'Imported snapshot into IndexedDB.',
    );
    expect(within(container).getByLabelText(/snapshot json payload/i)).toHaveValue('');
    expect(mock.sendCommand).toHaveBeenCalledTimes(1);
    expect(mock.sendCommand).toHaveBeenCalledWith({
      type: 'importSnapshotJson',
      json: '{"format":"nested-tabs-snapshot","version":1,"windows":[]}',
      scrubQueryParams: false,
      importRules: true,
    });
  });
});
