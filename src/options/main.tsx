import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../ui/tokens.css';
import { createChromeClientBridge, createWorkspaceClientStore } from '../ui/client-store';
import { OptionsApp } from './OptionsApp';

const store = createWorkspaceClientStore(createChromeClientBridge());
store.start();

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <OptionsApp store={store} />
    </StrictMode>,
  );
  window.addEventListener('pagehide', () => store.dispose());
}
