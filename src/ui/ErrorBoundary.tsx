import { Component, type ErrorInfo, type ReactNode } from 'react';
import type { WorkspaceClientStore } from './client-store';
import styles from './ErrorBoundary.module.css';

interface ErrorBoundaryProps {
  store: Pick<WorkspaceClientStore, 'sendCommand'>;
  surface: 'popup' | 'options';
  onReload?: () => void;
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
  resyncing: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null, resyncing: false };
  private mounted = false;

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error, resyncing: false };
  }

  override componentDidMount(): void {
    this.mounted = true;
  }

  override componentWillUnmount(): void {
    this.mounted = false;
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[nested-tabs] ${this.props.surface} render error:`, error, info.componentStack);
  }

  private handleResync = (): void => {
    if (this.state.resyncing) return;
    this.setState({ resyncing: true });
    void this.props.store.sendCommand({ type: 'resync' }).then(
      (res) => {
        if (!this.mounted) return;
        if (res.ok) {
          this.setState({ error: null, resyncing: false });
        } else {
          this.setState({ resyncing: false });
        }
      },
      () => {
        if (!this.mounted) return;
        this.setState({ resyncing: false });
      },
    );
  };

  private handleReload = (): void => {
    if (this.props.onReload) {
      this.props.onReload();
      return;
    }
    window.location.reload();
  };

  override render(): ReactNode {
    if (!this.state.error) {
      return this.props.children;
    }

    const surfaceLabel = this.props.surface === 'popup' ? 'Popup' : 'Options';
    const detail = this.state.error.message || 'An unexpected rendering error occurred.';

    return (
      <div className={styles.container} role="alert" aria-live="assertive">
        <div className={styles.card}>
          <h1 className={styles.title}>{surfaceLabel} view encountered an error</h1>
          <p className={styles.message}>{detail}</p>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.primaryBtn}
              disabled={this.state.resyncing}
              aria-busy={this.state.resyncing || undefined}
              onClick={this.handleResync}
            >
              Resync
            </button>
            <button type="button" className={styles.secondaryBtn} onClick={this.handleReload}>
              Reload
            </button>
          </div>
        </div>
      </div>
    );
  }
}
