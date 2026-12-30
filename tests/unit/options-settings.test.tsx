import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_PREFERENCES } from '../../src/core/schemas';
import type { RecoverySnapshotMeta, WorkspaceState } from '../../src/core/types';
import { OptionsApp } from '../../src/options/OptionsApp';
import { PopupApp } from '../../src/popup/PopupApp';
import { createMockStore } from './helpers/mock-store';

function setup(recoverySnapshots: RecoverySnapshotMeta[] = []) {
  const state: WorkspaceState = {
    revision: 1,
    lastUpdatedAt: 1,
    preferences: DEFAULT_PREFERENCES,
    windows: [],
    recoverySnapshots,
  };
  return createMockStore(state);
}

const openTab = (name: string) => fireEvent.click(screen.getByRole('tab', { name }));

describe('welcome page', () => {
  afterEach(() => void window.history.replaceState(null, '', '/'));

  it('greets a new user and leads to the snapshot of the first install', () => {
    window.history.replaceState(null, '', '/options.html#welcome');
    render(<OptionsApp store={setup().store} />);
    expect(screen.getByRole('heading', { name: 'Nested Tabs is ready' })).toBeInTheDocument();
    expect(screen.getByText(/Turn off other tab group extensions/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Show saved snapshots' }));

    expect(screen.getByRole('tab', { name: 'Snapshots' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('heading', { name: 'Nested Tabs is ready' })).not.toBeInTheDocument();
    expect(window.location.hash).toBe('');
  });

  it('stays away when the options page is opened normally', () => {
    render(<OptionsApp store={setup().store} />);
    expect(screen.queryByRole('heading', { name: 'Nested Tabs is ready' })).not.toBeInTheDocument();
  });
});

describe('settings', () => {
  it('turns grouping of new tabs on', () => {
    const { store, sendCommand } = setup();
    render(<OptionsApp store={store} />);
    openTab('Tree & Worker');
    fireEvent.click(screen.getByRole('button', { name: 'Join last used group' }));
    expect(sendCommand).toHaveBeenCalledWith({
      type: 'updatePreferences',
      patch: { behavior: { groupNewTabs: true } },
    });
  });

  it('changes how often snapshots are saved and turns them off', () => {
    const { store, sendCommand } = setup();
    render(<OptionsApp store={store} />);
    openTab('Snapshots');
    fireEvent.change(screen.getByLabelText('Save a snapshot'), { target: { value: '168' } });
    expect(sendCommand).toHaveBeenLastCalledWith({
      type: 'updatePreferences',
      patch: { snapshots: { intervalHours: 168 } },
    });
    fireEvent.click(screen.getByRole('switch', { name: /^Save snapshots automatically/ }));
    expect(sendCommand).toHaveBeenLastCalledWith({
      type: 'updatePreferences',
      patch: { snapshots: { scheduleEnabled: false } },
    });
  });

  it('exports settings by default but imports them only when asked', async () => {
    const { store, sendCommand } = setup();
    render(<OptionsApp store={store} />);
    openTab('Snapshots');
    await act(
      async () => void fireEvent.click(screen.getByRole('button', { name: /^Export Current/ })),
    );
    expect(sendCommand).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'exportSnapshotJson', includePreferences: true }),
    );

    fireEvent.change(screen.getByLabelText('Snapshot JSON payload'), { target: { value: '{}' } });
    const importNow = () =>
      act(
        async () => void fireEvent.click(screen.getByRole('button', { name: 'Import Snapshot' })),
      );
    await importNow();
    expect(sendCommand).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'importSnapshotJson', importPreferences: false }),
    );
    fireEvent.change(screen.getByLabelText('Snapshot JSON payload'), { target: { value: '{}' } });
    fireEvent.click(screen.getByRole('switch', { name: 'Replace my settings' }));
    await importNow();
    expect(sendCommand).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'importSnapshotJson', importPreferences: true }),
    );
  });

  it('names every switch with the text next to it', () => {
    render(<OptionsApp store={setup().store} />);
    openTab('Snapshots');
    for (const control of screen.getAllByRole('switch')) {
      expect(control).toHaveAccessibleName(control.parentElement!.textContent!);
    }
  });

  it('gives buttons of snapshots with the same name different names', () => {
    const meta = { windowCount: 1, tabCount: 1, folderCount: 0, reason: 'scheduled' as const };
    const label = 'Scheduled snapshot';
    const { store } = setup([
      { ...meta, id: 'a', label, createdAt: Date.UTC(2026, 0, 2, 12) },
      { ...meta, id: 'b', label, createdAt: Date.UTC(2026, 0, 2, 12, 0, 10) },
    ]);
    render(<OptionsApp store={store} />);
    openTab('Snapshots');
    const names = screen
      .getAllByRole('button', { name: /^Restore Scheduled snapshot/ })
      .map((button) => button.getAttribute('aria-label'));
    expect(new Set(names).size).toBe(2);
  });

  it('names where each snapshot came from', () => {
    const meta = { createdAt: 1, windowCount: 1, tabCount: 1, folderCount: 0 };
    const { store } = setup([
      { ...meta, id: 'a', reason: 'baseline', label: 'Before Nested Tabs' },
      { ...meta, id: 'b', reason: 'scheduled', label: 'Scheduled snapshot' },
    ]);
    render(<OptionsApp store={store} />);
    openTab('Snapshots');
    expect(screen.getByText('First install')).toBeInTheDocument();
    expect(screen.getByText('Automatic')).toBeInTheDocument();
  });
});

describe('version', () => {
  it('shows the installed version instead of a fixed text', () => {
    const mock = setup();
    mock.getExtensionVersion.mockReturnValue('9.8.7');
    const { unmount } = render(<PopupApp store={mock.store} />);
    expect(screen.getByText(/v9\.8\.7/)).toBeInTheDocument();
    unmount();
    render(<OptionsApp store={mock.store} />);
    expect(screen.getByText(/v9\.8\.7/)).toBeInTheDocument();
  });
});
