import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceClientStore } from '../../src/ui/client-store';
import { ErrorBoundary } from '../../src/ui/ErrorBoundary';

function createMockStore(): {
  store: Pick<WorkspaceClientStore, 'sendCommand'>;
  sendCommand: ReturnType<typeof vi.fn<WorkspaceClientStore['sendCommand']>>;
} {
  const sendCommand = vi.fn<WorkspaceClientStore['sendCommand']>(async () => ({
    ok: true,
    revision: 1,
  }));
  return { store: { sendCommand }, sendCommand };
}

function ThrowingChild({ shouldThrow, message }: { shouldThrow: boolean; message?: string }) {
  if (shouldThrow) {
    throw new Error(message ?? 'Boom render crash');
  }
  return <div data-testid="healthy-child">Healthy UI</div>;
}

describe('ErrorBoundary', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it('catches render errors in popup surface and exposes alert fallback with Resync and Reload', () => {
    const { store } = createMockStore();
    render(
      <ErrorBoundary store={store} surface="popup">
        <ThrowingChild shouldThrow message="Popup tree exploded" />
      </ErrorBoundary>,
    );

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/popup/i);
    expect(alert).toHaveTextContent(/Popup tree exploded/);
    expect(screen.getByRole('button', { name: 'Resync' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
  });

  it('catches render errors in options surface and sends resync + resets boundary on Resync click', async () => {
    const { store, sendCommand } = createMockStore();
    const state = { shouldThrow: true };
    function ToggleChild() {
      return <ThrowingChild shouldThrow={state.shouldThrow} message="Options crash" />;
    }

    render(
      <ErrorBoundary store={store} surface="options">
        <ToggleChild />
      </ErrorBoundary>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent(/options/i);
    expect(screen.getByRole('alert')).toHaveTextContent(/Options crash/);

    state.shouldThrow = false;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Resync' }));
      await Promise.resolve();
    });

    expect(sendCommand).toHaveBeenCalledTimes(1);
    expect(sendCommand).toHaveBeenCalledWith({ type: 'resync' });
    expect(screen.getByTestId('healthy-child')).toHaveTextContent('Healthy UI');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('invokes injectable onReload handler when Reload is clicked', () => {
    const { store } = createMockStore();
    const onReload = vi.fn();

    render(
      <ErrorBoundary store={store} surface="popup" onReload={onReload}>
        <ThrowingChild shouldThrow />
      </ErrorBoundary>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it('keeps fallback alert and disables Resync until resync promise settles', async () => {
    let resolveResync!: (res: { ok: true; revision: number }) => void;
    const sendCommand = vi.fn<WorkspaceClientStore['sendCommand']>(
      () =>
        new Promise((resolve) => {
          resolveResync = resolve;
        }),
    );
    const state = { shouldThrow: true };
    function ToggleChild() {
      return <ThrowingChild shouldThrow={state.shouldThrow} message="Stale state crash" />;
    }

    render(
      <ErrorBoundary store={{ sendCommand }} surface="popup">
        <ToggleChild />
      </ErrorBoundary>,
    );

    const resyncBtn = screen.getByRole('button', { name: 'Resync' });
    state.shouldThrow = false;
    fireEvent.click(resyncBtn);

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(resyncBtn).toBeDisabled();
    expect(screen.queryByTestId('healthy-child')).not.toBeInTheDocument();

    await act(async () => {
      resolveResync({ ok: true, revision: 2 });
      await Promise.resolve();
    });

    expect(screen.getByTestId('healthy-child')).toHaveTextContent('Healthy UI');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps fallback visible and re-enables Resync on failed or rejected resync with zero unhandled rejections', async () => {
    const rejectSend = vi.fn<WorkspaceClientStore['sendCommand']>(async () => {
      throw new Error('SW unavailable');
    });
    const state1 = { shouldThrow: true };
    function ToggleChild1() {
      return <ThrowingChild shouldThrow={state1.shouldThrow} message="Crash 1" />;
    }
    const { unmount } = render(
      <ErrorBoundary store={{ sendCommand: rejectSend }} surface="popup">
        <ToggleChild1 />
      </ErrorBoundary>,
    );

    state1.shouldThrow = false;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Resync' }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resync' })).not.toBeDisabled();
    expect(screen.queryByTestId('healthy-child')).not.toBeInTheDocument();
    unmount();

    const failSend = vi.fn<WorkspaceClientStore['sendCommand']>(async () => ({
      ok: false,
      error: { code: 'ERR', message: 'nope' },
    }));
    const state2 = { shouldThrow: true };
    function ToggleChild2() {
      return <ThrowingChild shouldThrow={state2.shouldThrow} message="Crash 2" />;
    }
    render(
      <ErrorBoundary store={{ sendCommand: failSend }} surface="options">
        <ToggleChild2 />
      </ErrorBoundary>,
    );

    state2.shouldThrow = false;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Resync' }));
      await Promise.resolve();
    });
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resync' })).not.toBeDisabled();
    expect(screen.queryByTestId('healthy-child')).not.toBeInTheDocument();
  });

  it('shows default fallback text when thrown error message is empty', () => {
    const { store } = createMockStore();
    render(
      <ErrorBoundary store={store} surface="popup">
        <ThrowingChild shouldThrow message="" />
      </ErrorBoundary>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('An unexpected rendering error occurred.');
  });
});
