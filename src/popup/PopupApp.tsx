import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Folder,
  FolderMinus,
  FolderPlus,
  Globe,
  Lock,
  Pencil,
  Search,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { type CSSProperties, type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { countTabsInWindow, flattenVisibleTree } from '../core/tree';
import type { DensityPreset, FlatTreeRow, TabGroupColor } from '../core/types';
import { useWorkspaceStore, type WorkspaceClientStore } from '../ui/client-store';
import { DENSITY_CONFIG } from '../ui/density';
import styles from './PopupApp.module.css';

export interface PopupAppProps {
  store: WorkspaceClientStore;
  currentWindowId?: number | null;
}

const GROUP_COLOR_VARS: Record<TabGroupColor, string> = {
  grey: 'var(--nt-grp-grey)',
  blue: 'var(--nt-grp-blue)',
  red: 'var(--nt-grp-red)',
  yellow: 'var(--nt-grp-yellow)',
  green: 'var(--nt-grp-green)',
  pink: 'var(--nt-grp-pink)',
  purple: 'var(--nt-grp-purple)',
  cyan: 'var(--nt-grp-cyan)',
  orange: 'var(--nt-grp-orange)',
};

function isSafeIconUrl(url: string | undefined): url is string {
  if (!url) return false;
  return url.startsWith('https://') || url.startsWith('data:image/');
}

function SafeFavicon({ url, size }: { url: string | undefined; size: number }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (!isSafeIconUrl(url) || failedUrl === url) {
    return <Globe size={size} aria-hidden="true" />;
  }
  return (
    <img
      src={url}
      alt=""
      referrerPolicy="no-referrer"
      className={styles.favicon}
      onError={() => setFailedUrl(url)}
    />
  );
}

export function PopupApp({ store, currentWindowId }: PopupAppProps) {
  const { state, connectionState, lastError } = useWorkspaceStore(store);
  const [searchQuery, setSearchQuery] = useState('');
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);
  const [detectedWindowId, setDetectedWindowId] = useState<number | null>(null);
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [busySnapshotId, setBusySnapshotId] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const rowElementsRef = useRef(new Map<string, HTMLDivElement>());
  const pendingFocusNodeIdRef = useRef<string | null>(null);

  const resolvedWindowId = currentWindowId ?? detectedWindowId;

  useEffect(() => {
    if (currentWindowId !== undefined) return;
    if (typeof chrome === 'undefined' || !chrome.windows?.getCurrent) return;
    let cancelled = false;
    chrome.windows
      .getCurrent()
      .then((win) => {
        if (!cancelled && typeof win.id === 'number') {
          setDetectedWindowId(win.id);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [currentWindowId]);

  useEffect(() => {
    if (editingFolderId) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [editingFolderId]);

  const preferences = state?.preferences;
  const appearance = preferences?.appearance ?? {
    density: 'compact' as DensityPreset,
    showConnectors: true,
    rowActions: 'hover' as const,
    activeRowStyle: 'pill' as const,
    theme: 'auto' as const,
  };
  const closeParentPolicy = preferences?.behavior.closeParentPolicy ?? 'promote';
  const densityCfg = DENSITY_CONFIG[appearance.density];

  useEffect(() => {
    const rootEl = document.documentElement;
    if (appearance.theme === 'auto') {
      delete rootEl.dataset.theme;
    } else {
      rootEl.dataset.theme = appearance.theme;
    }
  }, [appearance.theme]);

  useEffect(() => {
    const onGlobalKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== '/') return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      searchInputRef.current?.focus();
    };
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, []);

  const activeWindow = useMemo(() => {
    if (!state || state.windows.length === 0) return null;
    if (resolvedWindowId !== null) {
      const matched = state.windows.find((w) => w.windowId === resolvedWindowId);
      if (matched) return matched;
    }
    return state.windows.find((w) => w.focused) ?? state.windows[0] ?? null;
  }, [state, resolvedWindowId]);

  const rows = useMemo(() => {
    if (!activeWindow) return [];
    return flattenVisibleTree(activeWindow, { searchQuery });
  }, [activeWindow, searchQuery]);

  const totalTabCount = useMemo(
    () => (activeWindow ? countTabsInWindow(activeWindow) : 0),
    [activeWindow],
  );

  const effectiveFocusedId = useMemo(() => {
    if (focusedNodeId && rows.some((r) => r.nodeId === focusedNodeId)) {
      return focusedNodeId;
    }
    return rows[0]?.nodeId ?? null;
  }, [focusedNodeId, rows]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => densityCfg.rowH,
    overscan: 8,
    useFlushSync: false,
    initialRect: { width: 420, height: 420 },
    getItemKey: (index) => rows[index]?.nodeId ?? index,
  });

  const prevRowHRef = useRef(densityCfg.rowH);
  useEffect(() => {
    if (prevRowHRef.current !== densityCfg.rowH) {
      prevRowHRef.current = densityCfg.rowH;
      virtualizer.measure();
    }
  }, [densityCfg.rowH, virtualizer]);

  const virtualItems = virtualizer.getVirtualItems();

  useEffect(() => {
    const pendingId = pendingFocusNodeIdRef.current;
    if (!pendingId) return;
    if (!rows.some((r) => r.nodeId === pendingId)) {
      pendingFocusNodeIdRef.current = null;
      return;
    }
    const target = rowElementsRef.current.get(pendingId);
    if (target) {
      pendingFocusNodeIdRef.current = null;
      target.focus();
    }
  }, [virtualItems, focusedNodeId, rows]);

  function focusNodeById(nodeId: string) {
    setFocusedNodeId(nodeId);
    const idx = rows.findIndex((r) => r.nodeId === nodeId);
    if (idx >= 0) {
      virtualizer.scrollToIndex(idx, { align: 'auto' });
    }
    const target = rowElementsRef.current.get(nodeId);
    if (target) {
      pendingFocusNodeIdRef.current = null;
      target.focus();
    } else {
      pendingFocusNodeIdRef.current = nodeId;
    }
  }

  function startRenameFolder(row: FlatTreeRow) {
    if (row.kind !== 'folder') return;
    setEditingFolderId(row.nodeId);
    setEditingTitle(row.label);
  }

  function commitRenameFolder(nodeId: string) {
    const trimmed = editingTitle.trim();
    setEditingFolderId(null);
    if (trimmed.length > 0) {
      void store.sendCommand({ type: 'renameFolder', nodeId, title: trimmed });
    }
    focusNodeById(nodeId);
  }

  function cancelRenameFolder(nodeId: string) {
    setEditingFolderId(null);
    focusNodeById(nodeId);
  }

  function handleCreateFolder() {
    if (!activeWindow) return;
    const focusedRow = rows.find((r) => r.nodeId === effectiveFocusedId);
    const parentId =
      !focusedRow || focusedRow.kind === 'section' ? null : focusedRow.nodeId;
    void store.sendCommand({
      type: 'createFolder',
      windowId: activeWindow.windowId,
      parentId,
      title: 'New folder',
    });
  }

  function toggleRowExpand(row: FlatTreeRow) {
    if (row.kind === 'group' && row.chromeGroupId !== undefined) {
      void store.sendCommand({
        type: 'toggleChromeGroupCollapse',
        groupId: row.chromeGroupId,
        collapsed: row.isExpanded,
      });
      return;
    }
    if (row.kind === 'folder' || row.kind === 'tab' || row.kind === 'section') {
      void store.sendCommand({
        type: 'toggleNodeCollapse',
        nodeId: row.nodeId,
        collapsed: row.isExpanded,
      });
    }
  }

  function activateRow(row: FlatTreeRow) {
    if (row.kind === 'tab' && row.tabId !== undefined && activeWindow) {
      void store.sendCommand({
        type: 'activateTab',
        tabId: row.tabId,
        windowId: activeWindow.windowId,
      });
      return;
    }
    if (row.hasChildren) {
      toggleRowExpand(row);
    }
  }

  function handleRowKeyDown(event: KeyboardEvent<HTMLDivElement>, row: FlatTreeRow, idx: number) {
    if (event.target !== event.currentTarget) return;

    if (event.altKey && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
      if (row.kind === 'folder' || row.kind === 'tab') {
        event.preventDefault();
        void store.sendCommand({
          type: event.key === 'ArrowRight' ? 'indentNode' : 'outdentNode',
          nodeId: row.nodeId,
        });
      }
      return;
    }

    if (event.key === 'F2' && row.kind === 'folder') {
      event.preventDefault();
      startRenameFolder(row);
      return;
    }

    switch (event.key) {
      case 'ArrowDown': {
        if (idx < rows.length - 1) {
          event.preventDefault();
          focusNodeById(rows[idx + 1]!.nodeId);
        }
        break;
      }
      case 'ArrowUp': {
        if (idx > 0) {
          event.preventDefault();
          focusNodeById(rows[idx - 1]!.nodeId);
        }
        break;
      }
      case 'Home': {
        if (rows.length > 0) {
          event.preventDefault();
          focusNodeById(rows[0]!.nodeId);
        }
        break;
      }
      case 'End': {
        if (rows.length > 0) {
          event.preventDefault();
          focusNodeById(rows[rows.length - 1]!.nodeId);
        }
        break;
      }
      case 'ArrowLeft': {
        event.preventDefault();
        if (row.hasChildren && row.isExpanded) {
          toggleRowExpand(row);
        } else if (row.parentId) {
          focusNodeById(row.parentId);
        }
        break;
      }
      case 'ArrowRight': {
        event.preventDefault();
        if (row.hasChildren && !row.isExpanded) {
          toggleRowExpand(row);
        } else if (row.firstChildId) {
          focusNodeById(row.firstChildId);
        }
        break;
      }
      case 'Enter':
      case ' ': {
        event.preventDefault();
        activateRow(row);
        break;
      }
    }
  }

  const rootStyle = {
    '--nt-row-h': `${densityCfg.rowH}px`,
    '--nt-indent': `${densityCfg.indent}px`,
    '--nt-font-size': densityCfg.fontSize,
  } as CSSProperties;

  const isSearching = searchQuery.trim().length > 0;
  const recoverySnapshots = state?.recoverySnapshots ?? [];
  const latestRecovery = recoverySnapshots[0] ?? null;

  async function runSnapshotCommand(
    snapshotId: string,
    command:
      | { type: 'restoreRecoverySnapshot'; snapshotId: string }
      | { type: 'dismissRecoverySnapshot'; snapshotId: string },
  ) {
    if (busySnapshotId !== null) return;
    setBusySnapshotId(snapshotId);
    try {
      await store.sendCommand(command);
    } finally {
      setBusySnapshotId(null);
    }
  }

  return (
    <div
      className={styles.root}
      data-theme={appearance.theme === 'auto' ? undefined : appearance.theme}
      data-density={appearance.density}
      style={rootStyle}
    >
      <header className={styles.header}>
        <div className={styles.brand}>
          <span className={styles.mark} aria-hidden="true">
            NT
          </span>
          <span className={styles.brandTitle}>Nested Tabs</span>
          {activeWindow && (
            <span className={styles.pill} data-testid="tab-count-pill">
              {totalTabCount} tabs
            </span>
          )}
          {connectionState !== 'connected' && (
            <span className={`${styles.pill} ${styles.pillWarn}`} data-testid="connection-pill">
              {connectionState === 'reconnecting' ? 'Reconnecting' : 'Syncing'}
            </span>
          )}
        </div>
        <div className={styles.headerActions}>
          <button
            type="button"
            className={styles.iconBtn}
            aria-label="New folder"
            title="Create virtual folder"
            onClick={handleCreateFolder}
          >
            <FolderPlus size={14} />
          </button>
          <button
            type="button"
            className={styles.iconBtn}
            aria-label="Open Decision Studio"
            title="Open Options & Decision Studio"
            onClick={() => store.openOptionsPage()}
          >
            <ExternalLink size={14} />
          </button>
        </div>
      </header>

      {lastError && (
        <div className={styles.errorBanner} role="alert">
          <span>{lastError}</span>
          <button
            type="button"
            className={styles.actionBtn}
            aria-label="Dismiss error"
            onClick={() => store.clearError()}
          >
            <X size={12} />
          </button>
        </div>
      )}

      {latestRecovery && (
        <div className={styles.recoveryBanner} role="status">
          <span>
            Snapshot available{recoverySnapshots.length > 1 ? ` (1 of ${recoverySnapshots.length})` : ''} ({latestRecovery.tabCount} tabs, {latestRecovery.folderCount} folders)
          </span>
          <span className={styles.bannerBtns}>
            <button
              type="button"
              className={`${styles.bannerBtn} ${styles.bannerBtnPrimary}`}
              aria-label="Restore snapshot"
              disabled={busySnapshotId !== null}
              onClick={() =>
                void runSnapshotCommand(latestRecovery.id, {
                  type: 'restoreRecoverySnapshot',
                  snapshotId: latestRecovery.id,
                })
              }
            >
              Restore
            </button>
            <button
              type="button"
              className={styles.bannerBtn}
              aria-label="Dismiss snapshot"
              disabled={busySnapshotId !== null}
              onClick={() =>
                void runSnapshotCommand(latestRecovery.id, {
                  type: 'dismissRecoverySnapshot',
                  snapshotId: latestRecovery.id,
                })
              }
            >
              Dismiss
            </button>
          </span>
        </div>
      )}

      <div className={styles.searchBar}>
        <div className={styles.searchBox}>
          <Search size={13} aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="search"
            className={styles.searchInput}
            aria-label="Search tabs or groups"
            placeholder="Search tabs or groups..."
            value={searchQuery}
            onFocus={() => {
              pendingFocusNodeIdRef.current = null;
            }}
            onChange={(e) => {
              pendingFocusNodeIdRef.current = null;
              setSearchQuery(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && searchQuery.length > 0) {
                e.preventDefault();
                e.stopPropagation();
                setSearchQuery('');
              } else if (e.key === 'ArrowDown' && rows.length > 0) {
                e.preventDefault();
                focusNodeById(rows[0]!.nodeId);
              }
            }}
          />
          <span className={styles.kbd} aria-hidden="true">
            /
          </span>
        </div>
      </div>

      {activeWindow && activeWindow.pinnedTabs.length > 0 && (
        <div className={styles.pinnedStrip} aria-label="Pinned tabs">
          {activeWindow.pinnedTabs.map((pin) => (
            <button
              key={pin.nodeId}
              type="button"
              className={`${styles.pinBtn} ${pin.active ? styles.pinBtnActive : ''}`}
              aria-current={pin.active ? 'true' : undefined}
              title={pin.title}
              onClick={() =>
                void store.sendCommand({
                  type: 'activateTab',
                  tabId: pin.tabId,
                  windowId: activeWindow.windowId,
                })
              }
            >
              <SafeFavicon url={pin.favIconUrl} size={11} />
              <span className={styles.pinLabel}>{pin.title}</span>
            </button>
          ))}
        </div>
      )}

      <div ref={scrollRef} className={styles.treeScroll}>
        {!activeWindow ? (
          <div className={styles.emptyState}>Connecting to browser workspace...</div>
        ) : rows.length === 0 ? (
          <div className={styles.emptyState}>
            {isSearching ? 'No matching tabs or groups' : 'No tabs in this window'}
          </div>
        ) : (
          <div
            role="tree"
            aria-label="Workspace tabs"
            className={styles.treeInner}
            style={{ height: `${virtualizer.getTotalSize()}px` }}
          >
            {virtualItems.map((virtualRow) => {
              const row = rows[virtualRow.index]!;
              const isGroupOrSection = row.kind === 'group' || row.kind === 'section';
              const isEditing = editingFolderId === row.nodeId;
              const rowClasses = [styles.row];
              if (isGroupOrSection) rowClasses.push(styles.rowGroup);
              if (row.active) {
                rowClasses.push(styles.rowActive);
                if (appearance.activeRowStyle === 'accent-bar') {
                  rowClasses.push(styles.rowActiveBar);
                }
              }
              if (row.discarded) rowClasses.push(styles.rowDiscarded);

              const actionVisClass =
                appearance.rowActions === 'always' ? styles.alwaysShow : styles.hoverOnly;

              return (
                <div
                  key={row.nodeId}
                  ref={(node) => {
                    if (node) {
                      rowElementsRef.current.set(row.nodeId, node);
                    } else {
                      rowElementsRef.current.delete(row.nodeId);
                    }
                  }}
                  role="treeitem"
                  data-node-id={row.nodeId}
                  tabIndex={row.nodeId === effectiveFocusedId ? 0 : -1}
                  aria-level={row.ariaLevel}
                  aria-setsize={row.ariaSetSize}
                  aria-posinset={row.ariaPosInSet}
                  aria-selected={Boolean(row.active)}
                  aria-expanded={row.hasChildren ? row.isExpanded : undefined}
                  className={rowClasses.join(' ')}
                  style={{
                    height: `${virtualRow.size}px`,
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                  onClick={() => {
                    if (isEditing) return;
                    pendingFocusNodeIdRef.current = null;
                    setFocusedNodeId(row.nodeId);
                    activateRow(row);
                  }}
                  onKeyDown={(e) => handleRowKeyDown(e, row, virtualRow.index)}
                >
                  {row.depth > 0 && (
                    <span
                      className={`${styles.guides} ${appearance.showConnectors ? styles.guidesVisible : ''}`}
                      aria-hidden="true"
                    >
                      {Array.from({ length: row.depth }).map((_, i) => {
                        const isEmpty = i < row.depth - 1 && row.ancestorIsLast[i] === true;
                        return (
                          <span
                            key={i}
                            className={`${styles.guideCol} ${isEmpty ? styles.guideColEmpty : ''}`}
                          />
                        );
                      })}
                    </span>
                  )}

                  {row.hasChildren ? (
                    <button
                      type="button"
                      tabIndex={-1}
                      className={styles.chevBtn}
                      aria-label={`${row.isExpanded ? 'Collapse' : 'Expand'} ${row.label}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleRowExpand(row);
                      }}
                    >
                      {row.isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    </button>
                  ) : (
                    <span className={styles.chevSpacer} aria-hidden="true" />
                  )}

                  {row.kind === 'group' && row.color && (
                    <span
                      className={styles.groupDot}
                      style={{ background: GROUP_COLOR_VARS[row.color] }}
                      aria-hidden="true"
                    />
                  )}
                  {row.kind === 'folder' && <Folder size={13} aria-hidden="true" />}
                  {row.kind === 'tab' && <SafeFavicon url={row.favIconUrl} size={12} />}

                  {isEditing ? (
                    <input
                      ref={renameInputRef}
                      type="text"
                      aria-label="Rename folder"
                      className={styles.renameInput}
                      value={editingTitle}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setEditingTitle(e.target.value)}
                      onBlur={() => setEditingFolderId(null)}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitRenameFolder(row.nodeId);
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          cancelRenameFolder(row.nodeId);
                        }
                      }}
                    />
                  ) : (
                    <span className={styles.rowTitle} title={row.url ?? row.label}>
                      {row.label}
                    </span>
                  )}

                  {!isEditing && isSearching && row.isMatchedBySearch && row.ancestorPath.length > 0 && (
                    <span className={styles.ancestorHint} title={row.ancestorPath.join(' › ')}>
                      {row.ancestorPath.join(' › ')}
                    </span>
                  )}

                  {row.shared && (
                    <span className={`${styles.pill} ${styles.pillShared}`}>
                      <Lock size={9} aria-hidden="true" />
                      Shared
                    </span>
                  )}

                  {row.kind !== 'tab' && !isEditing && <span className={styles.pill}>{row.tabCount}</span>}

                  {row.kind === 'folder' && !isEditing && (
                    <span className={styles.rowActions}>
                      <button
                        type="button"
                        tabIndex={-1}
                        className={`${styles.actionBtn} ${actionVisClass}`}
                        aria-label={`Rename ${row.label}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          startRenameFolder(row);
                        }}
                      >
                        <Pencil size={11} />
                      </button>
                      <button
                        type="button"
                        tabIndex={-1}
                        className={`${styles.actionBtn} ${actionVisClass}`}
                        aria-label={`Remove folder ${row.label}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void store.sendCommand({
                            type: 'deleteFolder',
                            nodeId: row.nodeId,
                          });
                        }}
                      >
                        <FolderMinus size={11} />
                      </button>
                    </span>
                  )}

                  {row.kind === 'tab' && row.tabId !== undefined && (
                    <span className={styles.rowActions}>
                      {(row.audible || row.muted) && (
                        <button
                          type="button"
                          tabIndex={-1}
                          className={`${styles.actionBtn} ${styles.actionBtnAudible}`}
                          aria-label={`${row.muted ? 'Unmute' : 'Mute'} ${row.label}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            void store.sendCommand({
                              type: 'toggleMuteTab',
                              tabId: row.tabId!,
                            });
                          }}
                        >
                          {row.muted ? <VolumeX size={12} /> : <Volume2 size={12} />}
                        </button>
                      )}
                      <button
                        type="button"
                        tabIndex={-1}
                        className={`${styles.actionBtn} ${actionVisClass}`}
                        aria-label={
                          row.hasChildren && closeParentPolicy === 'close-subtree'
                            ? `Close ${row.label} and nested tabs`
                            : `Close ${row.label}`
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          if (row.hasChildren && closeParentPolicy === 'close-subtree') {
                            void store.sendCommand({
                              type: 'closeSubtree',
                              nodeId: row.nodeId,
                            });
                          } else {
                            void store.sendCommand({
                              type: 'closeTab',
                              tabId: row.tabId!,
                            });
                          }
                        }}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <footer className={styles.footer}>
        <span>v0.2 · Zero content scripts</span>
        <span>rev {state?.revision ?? 0}</span>
      </footer>
    </div>
  );
}
