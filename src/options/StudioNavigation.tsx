import { type KeyboardEvent, useRef } from 'react';
import styles from './OptionsApp.module.css';
import { STUDIO_TABS, type StudioTabId } from './studio-tabs';

interface StudioNavigationProps {
  activeTab: StudioTabId;
  onSelect: (tabId: StudioTabId) => void;
}

export function StudioNavigation({ activeTab, onSelect }: StudioNavigationProps) {
  const tabRefs = useRef(new Map<StudioTabId, HTMLButtonElement>());

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIdx = -1;
    if (event.key === 'ArrowDown') {
      nextIdx = (index + 1) % STUDIO_TABS.length;
    } else if (event.key === 'ArrowUp') {
      nextIdx = (index - 1 + STUDIO_TABS.length) % STUDIO_TABS.length;
    } else if (event.key === 'Home') {
      nextIdx = 0;
    } else if (event.key === 'End') {
      nextIdx = STUDIO_TABS.length - 1;
    }
    if (nextIdx >= 0) {
      event.preventDefault();
      const targetTab = STUDIO_TABS[nextIdx]!;
      onSelect(targetTab.id);
      tabRefs.current.get(targetTab.id)?.focus();
    }
  }

  return (
    <div
      className={styles.nav}
      role="tablist"
      aria-orientation="vertical"
      aria-label="Decision Studio sections"
    >
      {STUDIO_TABS.map((tab, idx) => {
        const isSelected = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            ref={(el) => {
              if (el) tabRefs.current.set(tab.id, el);
              else tabRefs.current.delete(tab.id);
            }}
            id={`studio-tab-${tab.id}`}
            type="button"
            role="tab"
            tabIndex={isSelected ? 0 : -1}
            aria-selected={isSelected}
            aria-controls={`studio-panel-${tab.id}`}
            className={`${styles.navTab} ${isSelected ? styles.navTabActive : ''}`}
            onClick={() => onSelect(tab.id)}
            onKeyDown={(e) => handleTabKeyDown(e, idx)}
          >
            <span>{tab.label}</span>
          </button>
        );
      })}
    </div>
  );
}
