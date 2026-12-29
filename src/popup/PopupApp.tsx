import { combine } from '@atlaskit/pragmatic-drag-and-drop/combine';
import {
  draggable,
  dropTargetForElements,
  monitorForElements,
} from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import {
  ChevronDown,
  ChevronRight,
  Command,
  Crosshair,
  ExternalLink,
  Folder,
  FolderMinus,
  FolderPlus,
  Globe,
  Lock,
  Pencil,
  Pin,
  Redo2,
  Search,
  Undo2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  type CSSProperties,
  type KeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  buildPaletteCommands,
  filterPaletteCommands,
  type PaletteCommandItem,
} from '../core/command-palette';
import {
  canDragNode,
  canDropOnRow,
  computeDropZone,
  resolveTreeDrop,
  type DropZone,
} from '../core/dnd';
import { countWindowExtraDuplicates } from '../core/duplicates';
import { findFocusedRootContainer, isRowDimmedByFocus } from '../core/focus';
import { DEFAULT_GROUPING_SETTINGS, DEFAULT_LIFECYCLE_SETTINGS } from '../core/schemas';
import { countTabsInWindow, flattenVisibleTree } from '../core/tree';
import type {
  ActiveRowStyle,
  CloseParentPolicy,
  DensityPreset,
  FlatTreeRow,
  RowActionMode,
  TabGroupColor,
  WindowTreeSnapshot,
} from '../core/types';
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

interface WindowPillProps {
  windowId: number;
  label: string;
  tabCount: number;
  isActive: boolean;
  isDropOver: boolean;
  canDropSource: (sourceWindowId: number, sourceNodeId: string) => boolean;
  onSelect: () => void;
}

function WindowPill({
  windowId,
  label,
  tabCount,
  isActive,
  isDropOver,
  canDropSource,
  onSelect,
}: WindowPillProps) {
  const ref = useRef<HTMLButtonElement | null>(null);
  const canDropRef = useRef(canDropSource);
  canDropRef.current = canDropSource;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    return dropTargetForElements({
      element: el,
      getData: () => ({ kind: 'window-pill', windowId }),
      canDrop: ({ source }) => {
        if (source.data.kind !== 'tree-node') return false;
        const srcWinId = Number(source.data.windowId);
        if (srcWinId === windowId) return false;
        return canDropRef.current(srcWinId, String(source.data.nodeId ?? ''));
      },
    });
  }, [windowId]);

  return (
    <button
      ref={ref}
      type="button"
      className={`${styles.winPill} ${isActive ? styles.winPillActive : ''} ${
        isDropOver ? styles.winPillDropOver : ''
      }`}
      aria-pressed={isActive}
      onClick={onSelect}
    >
      {label} ({tabCount})
    </button>
  );
}

interface VirtualTreeRowProps {
  row: FlatTreeRow;
  index: number;
  size: number;
  start: number;
  activeWindow: WindowTreeSnapshot;
  isFocused: boolean;
  isSearching: boolean;
  isEditing: boolean;
  editingTitle: string;
  renameInputRef: React.RefObject<HTMLInputElement | null>;
  showConnectors: boolean;
  rowActions: RowActionMode;
  activeRowStyle: ActiveRowStyle;
  closeParentPolicy: CloseParentPolicy;
  isDragging: boolean;
  isFocusDimmed: boolean;
  isKeepOpen: boolean;
  dropZone: DropZone | null;
  registerRowEl: (nodeId: string, el: HTMLDivElement | null) => void;
  onRowClick: (row: FlatTreeRow) => void;
  onRowKeyDown: (event: KeyboardEvent<HTMLDivElement>, row: FlatTreeRow, idx: number) => void;
  onToggleExpand: (row: FlatTreeRow) => void;
  onToggleKeepOpen: (groupNodeId: string, keepOpen: boolean) => void;
  onToggleLock: (nodeId: string, locked: boolean) => void;
  onStartRename: (row: FlatTreeRow) => void;
  onEditingTitleChange: (value: string) => void;
  onCommitRename: (nodeId: string) => void;
  onCancelRename: (nodeId: string) => void;
  onBlurRename: () => void;
  onDeleteFolder: (nodeId: string) => void;
  onToggleMute: (tabId: number) => void;
  onCloseRow: (row: FlatTreeRow) => void;
}

function VirtualTreeRow({
  row,
  index,
  size,
  start,
  activeWindow,
  isFocused,
  isSearching,
  isEditing,
  editingTitle,
  renameInputRef,
  showConnectors,
  rowActions,
  activeRowStyle,
  closeParentPolicy,
  isDragging,
  isFocusDimmed,
  isKeepOpen,
  dropZone,
  registerRowEl,
  onRowClick,
  onRowKeyDown,
  onToggleExpand,
  onToggleKeepOpen,
  onToggleLock,
  onStartRename,
  onEditingTitleChange,
  onCommitRename,
  onCancelRename,
  onBlurRename,
  onDeleteFolder,
  onToggleMute,
  onCloseRow,
}: VirtualTreeRowProps) {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const canDrag =
    !isSearching &&
    !isEditing &&
    (row.kind === 'tab' || row.kind === 'folder') &&
    canDragNode(activeWindow, row.nodeId);

  const latestRef = useRef({ activeWindow, canDrag, isSearching, row });
  latestRef.current = { activeWindow, canDrag, isSearching, row };

  useEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    return combine(
      draggable({
        element: el,
        canDrag: () => latestRef.current.canDrag,
        getInitialData: () => ({
          kind: 'tree-node',
          nodeId: latestRef.current.row.nodeId,
          windowId: latestRef.current.activeWindow.windowId,
        }),
      }),
      dropTargetForElements({
        element: el,
        canDrop: ({ source }) => {
          const cur = latestRef.current;
          if (cur.isSearching || source.data.kind !== 'tree-node') return false;
          if (source.data.windowId !== cur.activeWindow.windowId) return false;
          const sourceNodeId = String(source.data.nodeId ?? '');
          return canDropOnRow(cur.activeWindow, sourceNodeId, cur.row);
        },
        getData: ({ input, element }) => {
          const cur = latestRef.current;
          return {
            kind: 'tree-row',
            nodeId: cur.row.nodeId,
            zone: computeDropZone(input.clientY, element.getBoundingClientRect(), cur.row.kind),
          };
        },
      }),
    );
  }, [row.nodeId, activeWindow.windowId]);

  const isGroupOrSection = row.kind === 'group' || row.kind === 'section';
  const rowClasses = [styles.row];
  if (isGroupOrSection) rowClasses.push(styles.rowGroup);
  if (row.active) {
    rowClasses.push(styles.rowActive);
    if (activeRowStyle === 'accent-bar') {
      rowClasses.push(styles.rowActiveBar);
    }
  }
  if (row.discarded) rowClasses.push(styles.rowDiscarded);
  if (isFocusDimmed) rowClasses.push(styles.rowFocusDimmed);
  if (isDragging) rowClasses.push(styles.rowDragging);
  if (dropZone === 'inside') rowClasses.push(styles.rowDropInside);
  if (dropZone === 'before') rowClasses.push(styles.rowDropBefore);
  if (dropZone === 'after') rowClasses.push(styles.rowDropAfter);

  const actionVisClass = rowActions === 'always' ? styles.alwaysShow : styles.hoverOnly;

  return (
    <div
      ref={(node) => {
        rowRef.current = node;
        registerRowEl(row.nodeId, node);
      }}
      role="treeitem"
      data-node-id={row.nodeId}
      tabIndex={isFocused ? 0 : -1}
      aria-level={row.ariaLevel}
      aria-setsize={row.ariaSetSize}
      aria-posinset={row.ariaPosInSet}
      aria-selected={Boolean(row.active)}
      aria-expanded={row.hasChildren ? row.isExpanded : undefined}
      className={rowClasses.join(' ')}
      style={{
        height: `${size}px`,
        transform: `translateY(${start}px)`,
      }}
      onClick={() => {
        if (isEditing) return;
        onRowClick(row);
      }}
      onKeyDown={(e) => onRowKeyDown(e, row, index)}
    >
      {row.depth > 0 && (
        <span
          className={`${styles.guides} ${showConnectors ? styles.guidesVisible : ''}`}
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
            onToggleExpand(row);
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
          onChange={(e) => onEditingTitleChange(e.target.value)}
          onBlur={onBlurRename}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') {
              e.preventDefault();
              onCommitRename(row.nodeId);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onCancelRename(row.nodeId);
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

      {row.kind === 'tab' && row.duplicateCount !== undefined && row.duplicateCount >= 2 && (
        <span className={styles.dupBadge} title="Duplicate canonical URL">
          dup ×{row.duplicateCount}
        </span>
      )}

      {row.kind === 'tab' && row.manuallyLocked && (
        <button
          type="button"
          tabIndex={-1}
          className={styles.lockBadge}
          aria-label={`Unlock ${row.label}`}
          title="Manual override lock — click to unlock for Smart Auto"
          onClick={(e) => {
            e.stopPropagation();
            onToggleLock(row.nodeId, false);
          }}
        >
          <Lock size={9} aria-hidden="true" />
          Locked
        </button>
      )}

      {row.kind !== 'tab' && !isEditing && <span className={styles.pill}>{row.tabCount}</span>}

      {row.kind === 'group' && !row.shared && !isEditing && (
        <span className={styles.rowActions}>
          <button
            type="button"
            tabIndex={-1}
            className={`${styles.actionBtn} ${isKeepOpen ? styles.actionBtnPinned : actionVisClass}`}
            aria-pressed={isKeepOpen}
            aria-label={
              isKeepOpen
                ? `Unpin Keep Open for ${row.label}`
                : `Keep ${row.label} open in Focus Mode`
            }
            title={isKeepOpen ? 'Pinned open in Focus Mode' : 'Keep open in Focus Mode'}
            onClick={(e) => {
              e.stopPropagation();
              onToggleKeepOpen(row.nodeId, !isKeepOpen);
            }}
          >
            <Pin size={11} />
          </button>
        </span>
      )}

      {row.kind === 'folder' && !isEditing && (
        <span className={styles.rowActions}>
          <button
            type="button"
            tabIndex={-1}
            className={`${styles.actionBtn} ${actionVisClass}`}
            aria-label={`Rename ${row.label}`}
            onClick={(e) => {
              e.stopPropagation();
              onStartRename(row);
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
              onDeleteFolder(row.nodeId);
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
                onToggleMute(row.tabId!);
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
              onCloseRow(row);
            }}
          >
            <X size={12} />
          </button>
        </span>
      )}
    </div>
  );
}

export function PopupApp({ store, currentWindowId }: PopupAppProps) {
  const { state, connectionState, lastError } = useWorkspaceStore(store);
  const [searchQuery, setSearchQuery] = useState('');
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);
  const [detectedWindowId, setDetectedWindowId] = useState<number | null>(null);
  const [selectedWindowId, setSelectedWindowId] = useState<number | null>(null);
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [busySnapshotId, setBusySnapshotId] = useState<string | null>(null);
  const [busySuggestionId, setBusySuggestionId] = useState<string | null>(null);
  const [busyPromotionId, setBusyPromotionId] = useState<string | null>(null);
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const [activePaletteIdx, setActivePaletteIdx] = useState(0);
  const [dropState, setDropState] = useState<
    | { kind: 'row'; targetNodeId: string; zone: DropZone }
    | { kind: 'window'; targetWindowId: number }
    | null
  >(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const rowElementsRef = useRef(new Map<string, HTMLDivElement>());
  const pendingFocusNodeIdRef = useRef<string | null>(null);
  const paletteOptionRefs = useRef(new Map<string, HTMLDivElement>());
  const paintMeasuredRef = useRef(false);

  const resolvedWindowId = selectedWindowId ?? currentWindowId ?? detectedWindowId;

  useEffect(() => {
    if (currentWindowId !== undefined) return;
    let cancelled = false;
    void store
      .getCurrentWindowId()
      .then((winId) => {
        if (!cancelled && typeof winId === 'number') {
          setDetectedWindowId(winId);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [currentWindowId, store]);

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
  const focusSettings = preferences?.focus ?? { enabled: false, keepOpenGroupIds: [] };
  const groupingSettings = preferences?.grouping ?? DEFAULT_GROUPING_SETTINGS;
  const lifecycleSettings = preferences?.lifecycle ?? DEFAULT_LIFECYCLE_SETTINGS;
  const lockedTabNodeIdsSet = useMemo(
    () => new Set(state?.lockedTabNodeIds ?? []),
    [state?.lockedTabNodeIds],
  );
  const densityCfg = DENSITY_CONFIG[appearance.density];
  const undoSummary = state?.undoSummary;
  const isPaletteOpen = searchQuery.trimStart().startsWith('>');
  const paletteQuery = isPaletteOpen ? searchQuery.trimStart().slice(1).trimStart() : '';
  const effectiveSearchQuery = isPaletteOpen ? '' : searchQuery;
  const undoSummaryRef = useRef(undoSummary);
  undoSummaryRef.current = undoSummary;
  const windowsRef = useRef(state?.windows ?? []);
  windowsRef.current = state?.windows ?? [];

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
      const target = event.target as HTMLElement | null;
      const mod = event.ctrlKey || event.metaKey;
      if (
        mod &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'k' &&
        target !== renameInputRef.current
      ) {
        event.preventDefault();
        setSearchQuery((prev) => (prev.trimStart().startsWith('>') ? '' : '>'));
        setActivePaletteIdx(0);
        searchInputRef.current?.focus();
        return;
      }

      const inEditable =
        target !== null &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (inEditable) return;

      if (event.key === '/') {
        event.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      if (event.key === '>') {
        event.preventDefault();
        setSearchQuery('>');
        setActivePaletteIdx(0);
        searchInputRef.current?.focus();
        return;
      }

      if (mod && !event.altKey && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) {
          if (undoSummaryRef.current?.canRedo) {
            void store.sendCommand({ type: 'redo' });
          }
        } else if (undoSummaryRef.current?.canUndo) {
          void store.sendCommand({ type: 'undo' });
        }
        return;
      }
      if (mod && !event.altKey && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        if (undoSummaryRef.current?.canRedo) {
          void store.sendCommand({ type: 'redo' });
        }
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, [store]);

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
    return flattenVisibleTree(activeWindow, {
      searchQuery: effectiveSearchQuery,
      showDuplicateBadges: lifecycleSettings.showDuplicateBadges,
      lockedTabNodeIds: lockedTabNodeIdsSet,
    });
  }, [activeWindow, effectiveSearchQuery, lifecycleSettings.showDuplicateBadges, lockedTabNodeIdsSet]);

  const duplicateExtraCount = useMemo(
    () => (activeWindow ? countWindowExtraDuplicates(activeWindow) : 0),
    [activeWindow],
  );

  const focusedRoot = useMemo(
    () => (activeWindow ? findFocusedRootContainer(activeWindow) : { kind: 'none' as const }),
    [activeWindow],
  );

  const effectiveFocusedId = useMemo(() => {
    if (focusedNodeId && rows.some((r) => r.nodeId === focusedNodeId)) {
      return focusedNodeId;
    }
    return rows[0]?.nodeId ?? null;
  }, [focusedNodeId, rows]);

  const windowSuggestions = useMemo(() => {
    if (!activeWindow || (groupingSettings.mode !== 'assisted' && groupingSettings.mode !== 'auto')) {
      return [];
    }
    return (state?.suggestions ?? []).filter((s) => s.windowId === activeWindow.windowId);
  }, [activeWindow, groupingSettings.mode, state?.suggestions]);

  const paletteItems = useMemo(() => {
    if (!isPaletteOpen || !activeWindow || !preferences) return [];
    const focusedRow = rows.find((r) => r.nodeId === effectiveFocusedId);
    const focusedParentId =
      !focusedRow || focusedRow.kind === 'section' ? null : focusedRow.nodeId;
    const built = buildPaletteCommands(
      {
        activeWindow,
        preferences,
        undoSummary,
        ruleCount: state?.groupingRules?.length ?? 0,
        focusedParentId,
        ...(windowSuggestions[0] ? { topSuggestion: windowSuggestions[0] } : {}),
        windowSuggestionCount: windowSuggestions.length,
        duplicateExtraCount,
      },
      paletteQuery,
    );
    return filterPaletteCommands(built, paletteQuery);
  }, [isPaletteOpen, activeWindow, preferences, undoSummary, state?.groupingRules?.length, rows, effectiveFocusedId, paletteQuery, windowSuggestions, duplicateExtraCount]);

  useEffect(() => {
    setActivePaletteIdx((prev) =>
      paletteItems.length === 0 ? 0 : Math.min(prev, paletteItems.length - 1),
    );
  }, [paletteItems.length]);

  useEffect(() => {
    if (
      !paintMeasuredRef.current &&
      activeWindow &&
      rows.length > 0 &&
      typeof performance !== 'undefined' &&
      typeof performance.mark === 'function' &&
      typeof performance.measure === 'function'
    ) {
      paintMeasuredRef.current = true;
      performance.mark('nt:popup-tree-painted');
      try {
        performance.measure('nt:popup-warm-first-paint', 'nt:popup-boot', 'nt:popup-tree-painted');
      } catch {
        // Ignore if nt:popup-boot mark is absent (e.g. unit tests)
      }
    }
  }, [activeWindow, rows.length]);

  useEffect(() => {
    if (!isPaletteOpen) return;
    const item = paletteItems[activePaletteIdx];
    if (!item) return;
    const el = paletteOptionRefs.current.get(item.id);
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [isPaletteOpen, activePaletteIdx, paletteItems]);

  function executePaletteItem(item: PaletteCommandItem) {
    setSearchQuery('');
    setActivePaletteIdx(0);
    if (item.action.type === 'open-options') {
      store.openOptionsPage();
      return;
    }
    void store.sendCommand(item.action.command);
  }

  const rowsRef = useRef(rows);
  const activeWindowRef = useRef(activeWindow);
  rowsRef.current = rows;
  activeWindowRef.current = activeWindow;

  useEffect(() => {
    return monitorForElements({
      canMonitor: ({ source }) => source.data.kind === 'tree-node',
      onDragStart: ({ source }) => {
        setDraggingNodeId(String(source.data.nodeId ?? ''));
      },
      onDrag: ({ location }) => {
        const scrollEl = scrollRef.current;
        if (scrollEl) {
          const rect = scrollEl.getBoundingClientRect();
          const y = location.current.input.clientY;
          if (y < rect.top + 28) {
            scrollEl.scrollTop = Math.max(0, scrollEl.scrollTop - 10);
          } else if (y > rect.bottom - 28) {
            scrollEl.scrollTop += 10;
          }
        }
        const topTarget = location.current.dropTargets[0];
        if (!topTarget) {
          setDropState((prev) => (prev === null ? prev : null));
          return;
        }
        if (topTarget.data.kind === 'window-pill') {
          const nextWinId = Number(topTarget.data.windowId);
          setDropState((prev) =>
            prev?.kind === 'window' && prev.targetWindowId === nextWinId
              ? prev
              : { kind: 'window', targetWindowId: nextWinId },
          );
          return;
        }
        if (topTarget.data.kind === 'tree-row') {
          const nextNodeId = String(topTarget.data.nodeId);
          const nextZone = (topTarget.data.zone as DropZone) ?? 'inside';
          setDropState((prev) =>
            prev?.kind === 'row' && prev.targetNodeId === nextNodeId && prev.zone === nextZone
              ? prev
              : { kind: 'row', targetNodeId: nextNodeId, zone: nextZone },
          );
          return;
        }
        setDropState((prev) => (prev === null ? prev : null));
      },
      onDrop: ({ source, location }) => {
        setDraggingNodeId(null);
        setDropState(null);
        const topTarget = location.current.dropTargets[0];
        if (!topTarget) return;
        const sourceNodeId = String(source.data.nodeId ?? '');
        const moveMode = location.current.input.altKey ? 'node-only' : 'subtree';

        if (topTarget.data.kind === 'window-pill') {
          const targetWindowId = Number(topTarget.data.windowId);
          void store.sendCommand({
            type: 'moveNodeAcrossWindows',
            nodeId: sourceNodeId,
            targetWindowId,
            targetParentId: null,
            moveMode,
          });
          return;
        }

        if (topTarget.data.kind === 'tree-row') {
          const win = activeWindowRef.current;
          if (!win) return;
          const targetNodeId = String(topTarget.data.nodeId);
          const targetRow = rowsRef.current.find((r) => r.nodeId === targetNodeId);
          if (!targetRow) return;
          const zone = (topTarget.data.zone as DropZone) ?? 'inside';
          const instruction = resolveTreeDrop(win, sourceNodeId, targetRow, zone);
          if (!instruction) return;
          void store.sendCommand({
            type: 'moveNodeToParent',
            nodeId: sourceNodeId,
            targetParentId: instruction.targetParentId,
            targetIndex: instruction.targetIndex,
            moveMode,
          });
        }
      },
    });
  }, [store]);

  const totalTabCount = useMemo(
    () => (activeWindow ? countTabsInWindow(activeWindow) : 0),
    [activeWindow],
  );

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
      case '*': {
        event.preventDefault();
        for (const sib of rows) {
          if (sib.parentId !== row.parentId || !sib.hasChildren || sib.isExpanded) continue;
          if (sib.kind === 'group' && sib.shared) continue;
          toggleRowExpand(sib);
        }
        break;
      }
      case 'Enter':
      case ' ': {
        event.preventDefault();
        activateRow(row);
        break;
      }
      default: {
        if (
          event.key.length === 1 &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey &&
          /\S/.test(event.key)
        ) {
          const needle = event.key.toLowerCase();
          for (let step = 1; step <= rows.length; step++) {
            const candidate = rows[(idx + step) % rows.length]!;
            if (candidate.label.toLowerCase().startsWith(needle)) {
              event.preventDefault();
              focusNodeById(candidate.nodeId);
              break;
            }
          }
        }
      }
    }
  }

  const rootStyle = {
    '--nt-row-h': `${densityCfg.rowH}px`,
    '--nt-indent': `${densityCfg.indent}px`,
    '--nt-font-size': densityCfg.fontSize,
  } as CSSProperties;

  const isSearching = effectiveSearchQuery.trim().length > 0;
  const recoverySnapshots = (state?.recoverySnapshots ?? []).filter(
    (s) => s.reason === 'ambiguous_restart',
  );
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

  const undoLabel = undoSummary?.undoLabel ? `Undo: ${undoSummary.undoLabel}` : 'Undo';
  const redoLabel = undoSummary?.redoLabel ? `Redo: ${undoSummary.redoLabel}` : 'Redo';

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
            aria-label={undoLabel}
            title={undoLabel}
            disabled={!undoSummary?.canUndo}
            onClick={() => void store.sendCommand({ type: 'undo' })}
          >
            <Undo2 size={14} />
          </button>
          <button
            type="button"
            className={styles.iconBtn}
            aria-label={redoLabel}
            title={redoLabel}
            disabled={!undoSummary?.canRedo}
            onClick={() => void store.sendCommand({ type: 'redo' })}
          >
            <Redo2 size={14} />
          </button>
          <button
            type="button"
            className={`${styles.iconBtn} ${focusSettings.enabled ? styles.iconBtnActive : ''}`}
            aria-label="Toggle Focus Mode"
            aria-pressed={focusSettings.enabled}
            title="Toggle Focus Mode"
            onClick={() =>
              void store.sendCommand({
                type: 'updatePreferences',
                patch: { focus: { enabled: !focusSettings.enabled } },
              })
            }
          >
            <Crosshair size={14} />
          </button>
          <button
            type="button"
            className={`${styles.iconBtn} ${isPaletteOpen ? styles.iconBtnActive : ''}`}
            aria-label="Open command palette"
            title="Command palette (> or Ctrl+K)"
            onClick={() => {
              setSearchQuery((prev) => (prev.trimStart().startsWith('>') ? '' : '>'));
              setActivePaletteIdx(0);
              searchInputRef.current?.focus();
            }}
          >
            <Command size={14} />
          </button>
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

      {state && state.windows.length > 1 && (
        <div className={styles.windowBar} role="group" aria-label="Browser windows">
          {state.windows.map((win, idx) => (
            <WindowPill
              key={win.windowId}
              windowId={win.windowId}
              label={`Window ${idx + 1}`}
              tabCount={countTabsInWindow(win)}
              isActive={activeWindow?.windowId === win.windowId}
              isDropOver={
                dropState?.kind === 'window' && dropState.targetWindowId === win.windowId
              }
              canDropSource={(srcWinId, srcNodeId) => {
                const srcWin = windowsRef.current.find((w) => w.windowId === srcWinId);
                return Boolean(srcWin && canDragNode(srcWin, srcNodeId));
              }}
              onSelect={() => setSelectedWindowId(win.windowId)}
            />
          ))}
        </div>
      )}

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
            Snapshot available
            {recoverySnapshots.length > 1 ? ` (1 of ${recoverySnapshots.length})` : ''} (
            {latestRecovery.tabCount} tabs, {latestRecovery.folderCount} folders)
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
            role={isPaletteOpen ? 'combobox' : undefined}
            aria-autocomplete={isPaletteOpen ? 'list' : undefined}
            aria-expanded={isPaletteOpen ? true : undefined}
            aria-controls={isPaletteOpen ? 'nt-command-palette' : undefined}
            aria-activedescendant={
              isPaletteOpen && paletteItems[activePaletteIdx]
                ? `nt-palette-opt-${paletteItems[activePaletteIdx]!.id}`
                : undefined
            }
            className={styles.searchInput}
            aria-label="Search tabs or groups"
            placeholder="Search tabs or type > for commands..."
            value={searchQuery}
            onFocus={() => {
              pendingFocusNodeIdRef.current = null;
            }}
            onChange={(e) => {
              pendingFocusNodeIdRef.current = null;
              setActivePaletteIdx(0);
              setSearchQuery(e.target.value);
            }}
            onKeyDown={(e) => {
              if (isPaletteOpen) {
                if (e.key === 'ArrowDown' && paletteItems.length > 0) {
                  e.preventDefault();
                  setActivePaletteIdx((prev) => (prev + 1) % paletteItems.length);
                } else if (e.key === 'ArrowUp' && paletteItems.length > 0) {
                  e.preventDefault();
                  setActivePaletteIdx((prev) => (prev - 1 + paletteItems.length) % paletteItems.length);
                } else if (e.key === 'Enter' && paletteItems[activePaletteIdx]) {
                  e.preventDefault();
                  executePaletteItem(paletteItems[activePaletteIdx]!);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setSearchQuery('');
                  setActivePaletteIdx(0);
                }
                return;
              }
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
            {isPaletteOpen ? '>' : '/'}
          </span>
        </div>
        {isPaletteOpen && (
          <div
            id="nt-command-palette"
            role="listbox"
            aria-label="Command palette"
            className={styles.paletteMenu}
          >
            {paletteItems.length === 0 ? (
              <div className={styles.paletteEmpty}>No matching commands</div>
            ) : (
              paletteItems.map((item, idx) => {
                const isSelected = idx === activePaletteIdx;
                return (
                  <div
                    key={item.id}
                    ref={(el) => {
                      if (el) paletteOptionRefs.current.set(item.id, el);
                      else paletteOptionRefs.current.delete(item.id);
                    }}
                    id={`nt-palette-opt-${item.id}`}
                    tabIndex={-1}
                    role="option"
                    aria-selected={isSelected}
                    className={`${styles.paletteOption} ${isSelected ? styles.paletteOptionActive : ''}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setActivePaletteIdx(idx)}
                    onClick={() => executePaletteItem(item)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        executePaletteItem(item);
                      }
                    }}
                  >
                    <span className={styles.paletteLabel}>{item.label}</span>
                    {item.subtitle && (
                      <span className={styles.paletteSub}>{item.subtitle}</span>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

      {focusSettings.enabled && activeWindow && (
        <div className={styles.focusBar} role="status">
          <span className={styles.focusLabel}>
            <strong>Focus:</strong>{' '}
            {focusedRoot.kind === 'group'
              ? focusedRoot.title || 'Untitled'
              : focusedRoot.kind === 'ungrouped'
                ? 'Ungrouped'
                : 'Paused (Pinned)'}
          </span>
          <span className={styles.bannerBtns}>
            <button
              type="button"
              className={styles.bannerBtn}
              onClick={() =>
                void store.sendCommand({
                  type: 'applyFocusMode',
                  windowId: activeWindow.windowId,
                })
              }
            >
              Apply
            </button>
            <button
              type="button"
              className={styles.bannerBtn}
              onClick={() =>
                void store.sendCommand({
                  type: 'updatePreferences',
                  patch: { focus: { enabled: false } },
                })
              }
            >
              Off
            </button>
          </span>
        </div>
      )}

      {activeWindow && activeWindow.pinnedTabs.length > 0 && (
        <div className={styles.pinnedStrip} role="group" aria-label="Pinned tabs">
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
              return (
                <VirtualTreeRow
                  key={row.nodeId}
                  row={row}
                  index={virtualRow.index}
                  size={virtualRow.size}
                  start={virtualRow.start}
                  activeWindow={activeWindow}
                  isFocused={row.nodeId === effectiveFocusedId}
                  isSearching={isSearching}
                  isEditing={editingFolderId === row.nodeId}
                  editingTitle={editingTitle}
                  renameInputRef={renameInputRef}
                  showConnectors={appearance.showConnectors}
                  rowActions={appearance.rowActions}
                  activeRowStyle={appearance.activeRowStyle}
                  closeParentPolicy={closeParentPolicy}
                  isDragging={draggingNodeId === row.nodeId}
                  isFocusDimmed={isRowDimmedByFocus(row, focusedRoot, focusSettings)}
                  isKeepOpen={
                    row.kind === 'group' && focusSettings.keepOpenGroupIds.includes(row.nodeId)
                  }
                  dropZone={
                    dropState?.kind === 'row' && dropState.targetNodeId === row.nodeId
                      ? dropState.zone
                      : null
                  }
                  registerRowEl={(nodeId, el) => {
                    if (el) rowElementsRef.current.set(nodeId, el);
                    else rowElementsRef.current.delete(nodeId);
                  }}
                  onRowClick={(r) => {
                    pendingFocusNodeIdRef.current = null;
                    setFocusedNodeId(r.nodeId);
                    activateRow(r);
                  }}
                  onRowKeyDown={handleRowKeyDown}
                  onToggleExpand={toggleRowExpand}
                  onToggleKeepOpen={(groupNodeId, keepOpen) =>
                    void store.sendCommand({
                      type: 'toggleGroupKeepOpen',
                      groupNodeId,
                      keepOpen,
                    })
                  }
                  onToggleLock={(nodeId, locked) =>
                    void store.sendCommand({
                      type: 'toggleTabManualLock',
                      nodeId,
                      locked,
                    })
                  }
                  onStartRename={startRenameFolder}
                  onEditingTitleChange={setEditingTitle}
                  onCommitRename={commitRenameFolder}
                  onCancelRename={cancelRenameFolder}
                  onBlurRename={() => setEditingFolderId(null)}
                  onDeleteFolder={(nodeId) =>
                    void store.sendCommand({ type: 'deleteFolder', nodeId })
                  }
                  onToggleMute={(tabId) =>
                    void store.sendCommand({ type: 'toggleMuteTab', tabId })
                  }
                  onCloseRow={(r) => {
                    if (r.hasChildren && closeParentPolicy === 'close-subtree') {
                      void store.sendCommand({ type: 'closeSubtree', nodeId: r.nodeId });
                    } else if (r.tabId !== undefined) {
                      void store.sendCommand({ type: 'closeTab', tabId: r.tabId });
                    }
                  }}
                />
              );
            })}
          </div>
        )}
      </div>

      {groupingSettings.rulePromotionPrompts &&
        (state?.rulePromotions?.length ?? 0) > 0 &&
        !isSearching &&
        !isPaletteOpen && (() => {
          const promo = state!.rulePromotions![0]!;
          const isBusy = busyPromotionId !== null;
          return (
            <section
              className={styles.promoTray}
              aria-label="Rule promotion suggestion"
            >
              <div className={styles.promoMeta}>
                <span
                  className={styles.groupDot}
                  style={{ background: GROUP_COLOR_VARS[promo.color] }}
                  aria-hidden="true"
                />
                <span className={styles.promoText}>
                  Promote <code className={styles.promoCode}>{promo.pattern}</code> →{' '}
                  <strong>{promo.groupTitle}</strong> ({promo.accepted} accepted)
                </span>
              </div>
              <div className={styles.suggestionBtns}>
                <button
                  type="button"
                  className={styles.suggestionAcceptBtn}
                  disabled={isBusy}
                  onClick={() => {
                    setBusyPromotionId(promo.id);
                    void store
                      .sendCommand({ type: 'promoteAffinityToRule', promotionId: promo.id })
                      .finally(() => setBusyPromotionId(null));
                  }}
                >
                  Promote to Rule
                </button>
                <button
                  type="button"
                  className={styles.suggestionDismissBtn}
                  disabled={isBusy}
                  onClick={() => {
                    setBusyPromotionId(promo.id);
                    void store
                      .sendCommand({ type: 'dismissRulePromotion', promotionId: promo.id })
                      .finally(() => setBusyPromotionId(null));
                  }}
                >
                  Dismiss
                </button>
              </div>
            </section>
          );
        })()}

      {(groupingSettings.mode === 'assisted' || groupingSettings.mode === 'auto') &&
        windowSuggestions.length > 0 &&
        !isSearching &&
        !isPaletteOpen && (() => {
          const top = windowSuggestions[0]!;
          const destLabel = top.targetFolderTitle
            ? `${top.targetGroupTitle} › ${top.targetFolderTitle}`
            : top.targetGroupTitle;
          const isBusy = busySuggestionId !== null;
          return (
            <section
              className={styles.suggestionTray}
              aria-label="Assisted grouping suggestions"
            >
              <div className={styles.suggestionHead}>
                <span>Assisted Grouping</span>
                <span className={styles.suggestionHeadRight}>
                  <span className={styles.suggestionCount}>
                    {windowSuggestions.length} pending
                  </span>
                  {windowSuggestions.length > 1 && activeWindow && (
                    <button
                      type="button"
                      className={styles.suggestionLinkBtn}
                      disabled={isBusy}
                      onClick={() => {
                        setBusySuggestionId('__all__');
                        void store
                          .sendCommand({
                            type: 'dismissAllSuggestions',
                            windowId: activeWindow.windowId,
                          })
                          .finally(() => setBusySuggestionId(null));
                      }}
                    >
                      Dismiss all
                    </button>
                  )}
                </span>
              </div>
              <div className={styles.suggestionCard}>
                <div className={styles.suggestionTop}>
                  <span className={styles.suggestionDest}>
                    <span
                      className={styles.groupDot}
                      style={{ background: `var(--nt-grp-${top.targetGroupColor})` }}
                      aria-hidden="true"
                    />
                    <strong>{destLabel}</strong>
                  </span>
                  <span className={styles.suggestionScore}>
                    {top.score} · +{top.margin}
                  </span>
                </div>
                <span className={styles.suggestionUrl} title={top.tabUrl}>
                  {top.tabUrl}
                </span>
                {top.reasons.length > 0 && (
                  <div className={styles.suggestionReasons}>
                    {top.reasons.slice(0, 3).map((reason) => (
                      <span key={reason} className={styles.suggestionChip}>
                        {reason}
                      </span>
                    ))}
                  </div>
                )}
                <div className={styles.suggestionBtns}>
                  <button
                    type="button"
                    className={styles.suggestionAcceptBtn}
                    disabled={isBusy}
                    onClick={() => {
                      setBusySuggestionId(top.id);
                      void store
                        .sendCommand({ type: 'acceptSuggestion', suggestionId: top.id })
                        .finally(() => setBusySuggestionId(null));
                    }}
                  >
                    Accept
                  </button>
                  <button
                    type="button"
                    className={styles.suggestionDismissBtn}
                    disabled={isBusy}
                    onClick={() => {
                      setBusySuggestionId(top.id);
                      void store
                        .sendCommand({ type: 'dismissSuggestion', suggestionId: top.id })
                        .finally(() => setBusySuggestionId(null));
                    }}
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            </section>
          );
        })()}

      <footer className={styles.footer}>
        <span>v1.2 · Zero content scripts</span>
        <span>rev {state?.revision ?? 0}</span>
      </footer>
    </div>
  );
}
