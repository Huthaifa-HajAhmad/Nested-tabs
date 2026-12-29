import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../ui/tokens.css';
import { createChromeClientBridge, createWorkspaceClientStore } from '../ui/client-store';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { PopupApp } from './PopupApp';

if (typeof performance !== 'undefined' && typeof performance.mark === 'function') {
  performance.mark('nt:popup-boot');
}

const store = createWorkspaceClientStore(createChromeClientBridge());
store.start();

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <ErrorBoundary store={store} surface="popup">
        <PopupApp store={store} />
      </ErrorBoundary>
    </StrictMode>,
  );

  window.addEventListener('pagehide', () => store.dispose());
}
