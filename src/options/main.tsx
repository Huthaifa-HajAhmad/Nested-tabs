import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../ui/tokens.css';
import { createChromeClientBridge, createWorkspaceClientStore } from '../ui/client-store';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { OptionsApp } from './OptionsApp';

const store = createWorkspaceClientStore(createChromeClientBridge());
store.start();

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <ErrorBoundary store={store} surface="options">
        <OptionsApp store={store} />
      </ErrorBoundary>
    </StrictMode>,
  );
  window.addEventListener('pagehide', () => store.dispose());
}
