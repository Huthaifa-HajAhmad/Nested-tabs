import { useEffect } from 'react';
import type { ThemePreference } from '../core/types';

export function useDocumentTheme(theme: ThemePreference): void {
  useEffect(() => {
    const rootEl = document.documentElement;
    if (theme === 'auto') {
      delete rootEl.dataset.theme;
    } else {
      rootEl.dataset.theme = theme;
    }
  }, [theme]);
}
