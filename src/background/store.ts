import type { CommandOutcome, WorkspaceCommand } from '../core/protocol';
import type { ChromePlatformAdapter } from './chrome-adapter';
import { createClosedWindows } from './closed-windows';
import {
  createControllerContext,
  hasRelevantTabUpdate,
  type ChromeWorkspaceEvent,
  type ControllerTimers,
  type WorkspaceController,
  type WorkspaceControllerOptions,
} from './controller-context';
import { createControllerLifecycle } from './controller-lifecycle';
import { createGroupingCommands } from './grouping-commands';
import { createHistoryCommands } from './history-commands';
import { createNewTabPlacement } from './new-tab-placement';
import { createScheduledSnapshots } from './scheduled-snapshots';
import { createSmartAuto } from './smart-auto';
import { createSuggestionPlacement } from './suggestion-placement';
import { createTabCommands } from './tab-commands';
import { createTreeCommands } from './tree-commands';
import { createWorkspaceProjection } from './workspace-projection';
import { createWorkspaceReconcile } from './workspace-reconcile';

export {
  hasRelevantTabUpdate,
  type ChromeWorkspaceEvent,
  type ControllerTimers,
  type WorkspaceController,
  type WorkspaceControllerOptions,
};

function requireInit<T>(value: T | undefined, name: string): T {
  if (value === undefined) {
    throw new Error(`Controller service "${name}" accessed before initialization.`);
  }
  return value;
}

export function createWorkspaceController(
  adapter: ChromePlatformAdapter,
  options: WorkspaceControllerOptions = {},
): WorkspaceController {
  const ctx = createControllerContext(adapter, options);
  if (ctx.persistence) {
    ctx.persistence.onWriteFailed = () =>
      ctx.recordDiagnostic({
        kind: 'sw.storage',
        outcome: 'error',
        errorCode: 'STORAGE_WRITE_FAILED',
      });
  }
  const projection = createWorkspaceProjection(ctx);
  const closedWindows = createClosedWindows(ctx);
  const scheduledSnapshots = createScheduledSnapshots(ctx);
  const groupNewTabs = createNewTabPlacement(ctx, projection);

  const refs: {
    smartAuto?: ReturnType<typeof createSmartAuto>;
    grouping?: ReturnType<typeof createGroupingCommands>;
  } = {};

  const reconcile = createWorkspaceReconcile(ctx, projection, closedWindows, groupNewTabs, {
    scheduleSmartAuto: (tabId) => requireInit(refs.smartAuto, 'smartAuto').schedule(tabId),
  });

  const history = createHistoryCommands(ctx, projection, reconcile, {
    applyPreferencePatch: (patch) =>
      requireInit(refs.grouping, 'grouping').applyPreferenceUpdateLocked(patch, true),
    recordLocalRuleEcho: (sig) => requireInit(refs.grouping, 'grouping').recordLocalRuleEcho(sig),
    consumeLocalRuleEcho: (sig) => requireInit(refs.grouping, 'grouping').consumeLocalRuleEcho(sig),
  });

  const tree = createTreeCommands(ctx, projection, reconcile, history);
  const placeSuggestedTab = createSuggestionPlacement(ctx, projection, reconcile, tree);
  const smartAuto = createSmartAuto(ctx, reconcile, history, placeSuggestedTab);
  refs.smartAuto = smartAuto;

  const grouping = createGroupingCommands(
    ctx,
    projection,
    reconcile,
    history,
    placeSuggestedTab,
    smartAuto,
    scheduledSnapshots,
  );
  refs.grouping = grouping;
  const tabs = createTabCommands(ctx, projection, reconcile, grouping);

  function executeCommand(command: WorkspaceCommand): Promise<CommandOutcome> {
    return ctx.enqueueMutation(async (): Promise<CommandOutcome> => {
      const cmdStartMs = ctx.adapter.now();
      let outcome: CommandOutcome;
      try {
        outcome = await executeCommandLocked(command);
      } catch (err) {
        ctx.recordDiagnostic({
          kind: 'sw.command',
          outcome: 'error',
          command: command.type,
          errorCode: 'COMMAND_FAILED',
          durationMs: Math.max(0, ctx.adapter.now() - cmdStartMs),
        });
        throw err;
      }
      ctx.recordDiagnostic({
        kind: 'sw.command',
        outcome: outcome.ok ? 'ok' : 'error',
        command: command.type,
        ...(outcome.ok ? {} : { errorCode: outcome.error.code }),
        durationMs: Math.max(0, ctx.adapter.now() - cmdStartMs),
      });
      return outcome;
    });
  }

  async function executeCommandLocked(command: WorkspaceCommand): Promise<CommandOutcome> {
    switch (command.type) {
      case 'activateTab':
        return tabs.handleActivateTab(command);
      case 'toggleMuteTab':
        return tabs.handleToggleMuteTab(command);
      case 'closeTab':
        return tabs.handleCloseTab(command);
      case 'toggleChromeGroupCollapse':
        return tabs.handleToggleChromeGroupCollapse(command);
      case 'toggleNodeCollapse':
        return tree.handleToggleNodeCollapse(command);
      case 'createFolder':
        return tree.handleCreateFolder(command);
      case 'renameFolder':
        return tree.handleRenameFolder(command);
      case 'deleteFolder':
        return tree.handleDeleteFolder(command);
      case 'indentNode':
        return tree.handleIndentNode(command);
      case 'outdentNode':
        return tree.handleOutdentNode(command);
      case 'moveNodeToParent':
        return tree.handleMoveNodeToParent(command);
      case 'moveNodeAcrossWindows':
        return tree.handleMoveNodeAcrossWindows(command);
      case 'undo':
        return history.handleUndo();
      case 'redo':
        return history.handleRedo();
      case 'closeSubtree':
        return tree.handleCloseSubtree(command);
      case 'dismissRecoverySnapshot':
        return history.handleDismissRecoverySnapshot(command);
      case 'restoreRecoverySnapshot':
        return history.handleRestoreRecoverySnapshot(command);
      case 'previewSnapshotRestore':
        return history.handlePreviewSnapshotRestore(command);
      case 'createManualSnapshot':
        return history.handleCreateManualSnapshot(command);
      case 'exportSnapshotJson':
        return history.handleExportSnapshotJson(command);
      case 'importSnapshotJson':
        return history.handleImportSnapshotJson(command);
      case 'toggleGroupKeepOpen':
        return tabs.handleToggleGroupKeepOpen(command);
      case 'applyFocusMode':
        return tabs.handleApplyFocusMode(command);
      case 'setWindowGroupsCollapsed':
        return tabs.handleSetWindowGroupsCollapsed(command);
      case 'createTabInNewGroup':
        return tabs.handleCreateTabInNewGroup(command);
      case 'addGroupingRule':
        return grouping.handleAddGroupingRule(command);
      case 'updateGroupingRule':
        return grouping.handleUpdateGroupingRule(command);
      case 'deleteGroupingRule':
        return grouping.handleDeleteGroupingRule(command);
      case 'reorderGroupingRules':
        return grouping.handleReorderGroupingRules(command);
      case 'applyGroupingRules':
        return grouping.handleApplyGroupingRules(command);
      case 'acceptSuggestion':
        return grouping.handleAcceptSuggestion(command);
      case 'dismissSuggestion':
        return grouping.handleDismissSuggestion(command);
      case 'dismissAllSuggestions':
        return grouping.handleDismissAllSuggestions(command);
      case 'simulateUrlDecision':
        return grouping.handleSimulateUrlDecision(command);
      case 'promoteAffinityToRule':
        return grouping.handlePromoteAffinityToRule(command);
      case 'dismissRulePromotion':
        return grouping.handleDismissRulePromotion(command);
      case 'toggleTabManualLock':
        return grouping.handleToggleTabManualLock(command);
      case 'discardIdleTabs':
        return tabs.handleDiscardIdleTabs(command);
      case 'closeDuplicateTabs':
        return tabs.handleCloseDuplicateTabs(command);
      case 'updatePreferences':
        return grouping.handleUpdatePreferences(command);
      case 'resync':
        return tabs.handleResync();
    }
  }

  const lifecycle = createControllerLifecycle(
    ctx,
    reconcile,
    grouping,
    closedWindows,
    scheduledSnapshots,
    smartAuto,
    { executeCommand },
  );

  return {
    hydrate: lifecycle.ensureHydrated,
    ensureHydrated: lifecycle.ensureHydrated,
    isHydrated: lifecycle.isHydrated,
    onHydrated(listener) {
      ctx.data.hydrationListeners.add(listener);
      return () => {
        ctx.data.hydrationListeners.delete(listener);
      };
    },
    getState: () => ctx.data.state,
    handlePortConnect: lifecycle.handlePortConnect,
    handleExternalEvent: lifecycle.handleExternalEvent,
    executeCommand,
    flushPendingReconcile: lifecycle.flushPendingReconcile,
  };
}
