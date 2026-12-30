import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFERENCES } from '../../src/core/schemas';
import type { RestorePreview, WorkspaceState } from '../../src/core/types';
import { OptionsApp } from '../../src/options/OptionsApp';
import { PopupApp } from '../../src/popup/PopupApp';
import { createMockStore } from './helpers/mock-store';

const PREVIEW: RestorePreview = {
  allTabs: 12,
  allWindows: 2,
  missingTabs: 5,
  missingWindows: 1,
  blockedTabs: 1,
};

function setup(preview: Partial<RestorePreview> = {}) {
  const state: WorkspaceState = {
    revision: 1,
    lastUpdatedAt: 1,
    preferences: DEFAULT_PREFERENCES,
    windows: [],
    recoverySnapshots: [
      {
        id: 'snap-1',
        createdAt: 1,
        reason: 'ambiguous_restart',
        windowCount: 2,
        tabCount: 13,
        folderCount: 3,
      },
    ],
  };
  const mock = createMockStore(state);
  mock.sendCommand.mockImplementation(async (command) =>
    command.type === 'previewSnapshotRestore'
      ? { ok: true, revision: 1, restorePreview: { ...PREVIEW, ...preview } }
      : { ok: true, revision: 2, affectedCount: 5 },
  );
  return mock;
}

const click = (name: string | RegExp) =>
  act(async () => void fireEvent.click(screen.getByRole('button', { name })));

describe('choosing what a restore opens', () => {
  it('asks first and then opens only the missing tabs', async () => {
    const { store, sendCommand } = setup();
    render(<PopupApp store={store} />);

    await click('Restore snapshot');
    expect(screen.getByText(/5 of 12 tabs are not open now/)).toBeInTheDocument();
    expect(screen.getByText(/1 page cannot be opened/)).toBeInTheDocument();
    expect(sendCommand).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'restoreRecoverySnapshot' }),
    );

    await click('Open 5 missing tabs');
    expect(sendCommand).toHaveBeenCalledWith({
      type: 'restoreRecoverySnapshot',
      snapshotId: 'snap-1',
      mode: 'missing',
    });
    expect(screen.queryByText(/tabs are not open now/)).not.toBeInTheDocument();
  });

  it('can open a full copy from the options page', async () => {
    const { store, sendCommand } = setup();
    render(<OptionsApp store={store} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Snapshots' }));

    await click('Restore Snapshot 1');
    await click('Open all 12 tabs');

    expect(sendCommand).toHaveBeenCalledWith({
      type: 'restoreRecoverySnapshot',
      snapshotId: 'snap-1',
      mode: 'all',
    });
  });

  it('offers one button when none of the saved tabs is open', async () => {
    const { store } = setup({ missingTabs: 12, blockedTabs: 0 });
    render(<PopupApp store={store} />);
    await click('Restore snapshot');
    expect(screen.getByRole('button', { name: 'Open all 12 tabs' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /missing/ })).not.toBeInTheDocument();
  });

  it('says so when every saved tab is open already', async () => {
    const { store } = setup({ missingTabs: 0 });
    render(<PopupApp store={store} />);
    await click('Restore snapshot');
    expect(screen.getByText(/All 12 tabs are open already/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /missing/ })).not.toBeInTheDocument();
  });

  it('changes nothing when the user cancels', async () => {
    const { store, sendCommand } = setup();
    render(<PopupApp store={store} />);
    await click('Restore snapshot');
    await click('Cancel');
    expect(screen.queryByText(/tabs are not open now/)).not.toBeInTheDocument();
    expect(sendCommand).toHaveBeenCalledTimes(1);
  });
});
