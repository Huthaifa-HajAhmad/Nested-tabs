import { X } from 'lucide-react';
import { type CSSProperties, useRef, useState } from 'react';
import { useWorkspaceStore, type WorkspaceClientStore } from '../ui/client-store';
import { useDocumentTheme } from '../ui/useDocumentTheme';
import { useRecoveryActions } from '../ui/useRecoveryActions';
import { FocusBar } from './FocusBar';
import { PinnedStrip } from './PinnedStrip';
import styles from './PopupApp.module.css';
import { PopupHeader } from './PopupHeader';
import { PromotionBanner } from './PromotionBanner';
import { RecoveryBanner } from './RecoveryBanner';
import { SearchBar } from './SearchBar';
import { SuggestionTray } from './SuggestionTray';
import { handleTreeRowKeyDown } from './tree-keyboard';
import { useCommandPalette } from './useCommandPalette';
import { usePopupPaint } from './usePopupPaint';
import { usePopupShortcuts } from './usePopupShortcuts';
import { usePopupWorkspace } from './usePopupWorkspace';
import { useTreeActions } from './useTreeActions';
import { useTreeDnd } from './useTreeDnd';
import { useTreeViewport } from './useTreeViewport';
import { VirtualTree } from './VirtualTree';
import { WindowSwitcher } from './WindowSwitcher';

export interface PopupAppProps {
  store: WorkspaceClientStore;
  currentWindowId?: number | null;
}

export function PopupApp({ store, currentWindowId }: PopupAppProps) {
  const { state, connectionState, lastError } = useWorkspaceStore(store);
  const [searchQuery, setSearchQuery] = useState('');
  const [activePaletteIdx, setActivePaletteIdx] = useState(0);
  const [busySuggestionId, setBusySuggestionId] = useState<string | null>(null);
  const [busyPromotionId, setBusyPromotionId] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const isPaletteOpen = searchQuery.trimStart().startsWith('>');
  const paletteQuery = isPaletteOpen ? searchQuery.trimStart().slice(1).trimStart() : '';
  const effectiveSearchQuery = isPaletteOpen ? '' : searchQuery;
  const isSearching = effectiveSearchQuery.trim().length > 0;

  const workspace = usePopupWorkspace(store, state, currentWindowId, effectiveSearchQuery);
  useDocumentTheme(workspace.appearance.theme);
  const { busySnapshotId, runSnapshotCommand } = useRecoveryActions(store);
  usePopupPaint(workspace.activeWindow, workspace.rows.length);

  const viewport = useTreeViewport(workspace.rows, workspace.densityCfg.rowH, scrollRef);
  const treeActions = useTreeActions({
    store,
    activeWindow: workspace.activeWindow,
    rows: workspace.rows,
    effectiveFocusedId: viewport.effectiveFocusedId,
    closeParentPolicy: workspace.closeParentPolicy,
    focusNodeById: viewport.focusNodeById,
  });

  usePopupShortcuts({
    store,
    undoSummary: workspace.undoSummary,
    searchInputRef,
    renameInputRef: treeActions.renameInputRef,
    setSearchQuery,
    setActivePaletteIdx,
  });

  const palette = useCommandPalette({
    store,
    isPaletteOpen,
    paletteQuery,
    activePaletteIdx,
    setActivePaletteIdx,
    setSearchQuery,
    activeWindow: workspace.activeWindow,
    preferences: workspace.preferences,
    undoSummary: workspace.undoSummary,
    ruleCount: state?.groupingRules?.length ?? 0,
    rows: workspace.rows,
    effectiveFocusedId: viewport.effectiveFocusedId,
    windowSuggestions: workspace.windowSuggestions,
    duplicateExtraCount: workspace.duplicateExtraCount,
  });

  const { draggingNodeId, dropState } = useTreeDnd(
    store,
    workspace.activeWindow,
    workspace.rows,
    scrollRef,
  );

  const rootStyle = {
    '--nt-row-h': `${workspace.densityCfg.rowH}px`,
    '--nt-indent': `${workspace.densityCfg.indent}px`,
    '--nt-font-size': workspace.densityCfg.fontSize,
  } as CSSProperties;

  const topPromotion =
    workspace.groupingSettings.rulePromotionPrompts && !isSearching && !isPaletteOpen
      ? state?.rulePromotions?.[0]
      : undefined;

  const showSuggestions =
    (workspace.groupingSettings.mode === 'assisted' ||
      workspace.groupingSettings.mode === 'auto') &&
    workspace.windowSuggestions.length > 0 &&
    !isSearching &&
    !isPaletteOpen;

  return (
    <div
      className={styles.root}
      data-theme={workspace.appearance.theme === 'auto' ? undefined : workspace.appearance.theme}
      data-density={workspace.appearance.density}
      style={rootStyle}
    >
      <PopupHeader
        hasActiveWindow={workspace.activeWindow !== null}
        totalTabCount={workspace.totalTabCount}
        connectionState={connectionState}
        undoSummary={workspace.undoSummary}
        focusEnabled={workspace.focusSettings.enabled}
        isPaletteOpen={isPaletteOpen}
        onUndo={() => void store.sendCommand({ type: 'undo' })}
        onRedo={() => void store.sendCommand({ type: 'redo' })}
        onToggleFocus={() =>
          void store.sendCommand({
            type: 'updatePreferences',
            patch: { focus: { enabled: !workspace.focusSettings.enabled } },
          })
        }
        onTogglePalette={() => {
          setSearchQuery((prev) => (prev.trimStart().startsWith('>') ? '' : '>'));
          setActivePaletteIdx(0);
          searchInputRef.current?.focus();
        }}
        onCreateFolder={treeActions.handleCreateFolder}
        onOpenOptions={() => store.openOptionsPage()}
      />

      {state && (
        <WindowSwitcher
          windows={state.windows}
          activeWindowId={workspace.activeWindow?.windowId ?? null}
          dropState={dropState}
          windowsRef={workspace.windowsRef}
          onSelectWindow={workspace.setSelectedWindowId}
        />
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

      <RecoveryBanner
        latestRecovery={workspace.latestRecovery}
        totalCount={workspace.recoverySnapshots.length}
        busySnapshotId={busySnapshotId}
        runSnapshotCommand={runSnapshotCommand}
      />

      <SearchBar
        searchInputRef={searchInputRef}
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        isPaletteOpen={isPaletteOpen}
        paletteItems={palette.paletteItems}
        activePaletteIdx={activePaletteIdx}
        setActivePaletteIdx={setActivePaletteIdx}
        paletteOptionRefs={palette.paletteOptionRefs}
        onExecutePaletteItem={palette.executePaletteItem}
        firstRowNodeId={workspace.rows[0]?.nodeId ?? null}
        onFocusNode={viewport.focusNodeById}
        onClearPendingFocus={viewport.clearPendingFocus}
      />

      {workspace.focusSettings.enabled && workspace.activeWindow && (
        <FocusBar
          focusedRoot={workspace.focusedRoot}
          onApply={() =>
            void store.sendCommand({
              type: 'applyFocusMode',
              windowId: workspace.activeWindow!.windowId,
            })
          }
          onDisable={() =>
            void store.sendCommand({
              type: 'updatePreferences',
              patch: { focus: { enabled: false } },
            })
          }
        />
      )}

      {workspace.activeWindow && (
        <PinnedStrip
          pinnedTabs={workspace.activeWindow.pinnedTabs}
          onActivate={(tabId) =>
            void store.sendCommand({
              type: 'activateTab',
              tabId,
              windowId: workspace.activeWindow!.windowId,
            })
          }
        />
      )}

      <VirtualTree
        scrollRef={scrollRef}
        activeWindow={workspace.activeWindow}
        rows={workspace.rows}
        virtualItems={viewport.virtualItems}
        totalSize={viewport.totalSize}
        effectiveFocusedId={viewport.effectiveFocusedId}
        isSearching={isSearching}
        appearance={workspace.appearance}
        closeParentPolicy={workspace.closeParentPolicy}
        focusSettings={workspace.focusSettings}
        focusedRoot={workspace.focusedRoot}
        draggingNodeId={draggingNodeId}
        dropState={dropState}
        registerRowEl={viewport.registerRowEl}
        onRowClick={(r) => {
          viewport.clearPendingFocus();
          viewport.setFocusedNodeId(r.nodeId);
          treeActions.activateRow(r);
        }}
        onRowKeyDown={(e, row, idx) =>
          handleTreeRowKeyDown(e, workspace.rows, row, idx, {
            focusNodeById: viewport.focusNodeById,
            toggleRowExpand: treeActions.toggleRowExpand,
            activateRow: treeActions.activateRow,
            startRenameFolder: treeActions.startRenameFolder,
            indentOrOutdent: treeActions.indentOrOutdent,
          })
        }
        treeActions={treeActions}
      />

      {topPromotion && (
        <PromotionBanner
          promotion={topPromotion}
          isBusy={busyPromotionId !== null}
          onPromote={(promotionId) => {
            setBusyPromotionId(promotionId);
            void store
              .sendCommand({ type: 'promoteAffinityToRule', promotionId })
              .finally(() => setBusyPromotionId(null));
          }}
          onDismiss={(promotionId) => {
            setBusyPromotionId(promotionId);
            void store
              .sendCommand({ type: 'dismissRulePromotion', promotionId })
              .finally(() => setBusyPromotionId(null));
          }}
        />
      )}

      {showSuggestions && (
        <SuggestionTray
          suggestions={workspace.windowSuggestions}
          isBusy={busySuggestionId !== null}
          canDismissAll={workspace.activeWindow !== null}
          onAccept={(suggestionId) => {
            setBusySuggestionId(suggestionId);
            void store
              .sendCommand({ type: 'acceptSuggestion', suggestionId })
              .finally(() => setBusySuggestionId(null));
          }}
          onDismiss={(suggestionId) => {
            setBusySuggestionId(suggestionId);
            void store
              .sendCommand({ type: 'dismissSuggestion', suggestionId })
              .finally(() => setBusySuggestionId(null));
          }}
          onDismissAll={() => {
            if (!workspace.activeWindow) return;
            setBusySuggestionId('__all__');
            void store
              .sendCommand({
                type: 'dismissAllSuggestions',
                windowId: workspace.activeWindow.windowId,
              })
              .finally(() => setBusySuggestionId(null));
          }}
        />
      )}

      <footer className={styles.footer}>
        <span>v1.2 · Zero content scripts</span>
        <span>rev {state?.revision ?? 0}</span>
      </footer>
    </div>
  );
}
