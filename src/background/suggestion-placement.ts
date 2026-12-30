import type { CommandError, CommandOutcome } from '../core/protocol';
import { createFolderInWindow, moveNodeInWindow } from '../core/tree';
import type {
  AssistedSuggestion,
  GroupNode,
  TabNode,
  WindowTreeSnapshot,
} from '../core/types';
import type { ControllerContext } from './controller-context';
import type { TreeCommands } from './tree-commands';
import {
  collectDfsTabIds,
  findFolderByIdInTree,
  findFolderByTitleInTree,
  type WorkspaceProjection,
} from './workspace-projection';
import type { WorkspaceReconcile } from './workspace-reconcile';

type Failure = { ok: false; error: CommandError };
type Destination = { ok: true; window: WindowTreeSnapshot; parentId: string } | Failure;
type NewGroup = { ok: true; window: WindowTreeSnapshot; group: GroupNode } | Failure;

const failure = (code: string, message: string): Failure => ({
  ok: false,
  error: { code, message },
});

/**
 * Moves a tab to the group and folder that a suggestion names. Accepting a suggestion and
 * Smart Auto both use it, so they always put a tab in the same place.
 */
export function createSuggestionPlacement(
  ctx: ControllerContext,
  projection: WorkspaceProjection,
  reconcile: WorkspaceReconcile,
  tree: TreeCommands,
) {
  const toOutcome = ({ error }: Failure): CommandOutcome => ({
    ok: false,
    revision: ctx.data.state.revision,
    error,
  });

  /** Uses the folder the suggestion names and creates it when the group does not have it. */
  function resolveDestination(
    window: WindowTreeSnapshot,
    group: GroupNode,
    suggestion: AssistedSuggestion,
  ): Destination {
    const { targetFolderNodeId } = suggestion;
    const title = suggestion.targetFolderTitle?.trim();
    const existing =
      (targetFolderNodeId && findFolderByIdInTree(group.children, targetFolderNodeId)) ||
      (title && findFolderByTitleInTree(group.children, title.toLowerCase()));
    if (existing) return { ok: true, window, parentId: existing.nodeId };
    if (!title) return { ok: true, window, parentId: group.nodeId };
    const created = createFolderInWindow(window, {
      parentId: group.nodeId,
      title,
      ...(ctx.options.createId ? { createId: ctx.options.createId } : {}),
    });
    if (!created.ok) return created;
    if (!created.createdNodeId) {
      return failure('FOLDER_CREATE_FAILED', 'The target folder could not be created.');
    }
    return { ok: true, window: created.window, parentId: created.createdNodeId };
  }

  async function moveIntoGroup(
    window: WindowTreeSnapshot,
    group: GroupNode,
    tab: TabNode,
    suggestion: AssistedSuggestion,
  ): Promise<CommandOutcome> {
    const destination = resolveDestination(window, group, suggestion);
    if (!destination.ok) return toOutcome(destination);
    return tree.commitWindowMutation(
      moveNodeInWindow(destination.window, {
        nodeId: tab.nodeId,
        targetParentId: destination.parentId,
        moveMode: 'subtree',
      }),
    );
  }

  async function placeInExistingGroup(
    window: WindowTreeSnapshot,
    tab: TabNode,
    suggestion: AssistedSuggestion,
  ): Promise<CommandOutcome> {
    const group = window.groups.find((g) => g.nodeId === suggestion.targetGroupNodeId);
    if (!group) {
      return toOutcome(failure('GROUP_UNAVAILABLE', 'The target group no longer exists.'));
    }
    if (group.shared) {
      return toOutcome(failure('SHARED_GROUP', 'Tabs cannot be moved into a shared group.'));
    }
    const mutability = await projection.resolveGroupMutability(group.chromeGroupId, group);
    if (mutability !== 'mutable') {
      return toOutcome(failure('GROUP_NOT_MUTABLE', 'The target group can no longer be changed.'));
    }
    return moveIntoGroup(window, group, tab, suggestion);
  }

  async function createGroup(
    window: WindowTreeSnapshot,
    tabIds: number[],
    suggestion: AssistedSuggestion,
  ): Promise<NewGroup> {
    const grouped = await ctx.runTabOp(() => ctx.adapter.groupTabs!(tabIds));
    if (!grouped.ok) return failure('GROUP_FAILED', grouped.message);
    const chromeGroupId = grouped.value;
    if (chromeGroupId === -1) {
      return failure('GROUP_FAILED', 'The browser returned an invalid group ID (-1).');
    }
    const look = { title: suggestion.targetGroupTitle, color: suggestion.targetGroupColor };
    const styled = await ctx.runTabOp(async () =>
      ctx.adapter.updateTabGroupMeta?.(chromeGroupId, look),
    );
    if (!styled.ok) return failure('GROUP_META_FAILED', styled.message);
    await reconcile.reconcileFromChromeLocked(undefined, false);
    const updated = ctx.data.state.windows.find((w) => w.windowId === window.windowId);
    const group = updated?.groups.find((g) => g.chromeGroupId === chromeGroupId);
    return updated && group
      ? { ok: true, window: updated, group }
      : failure('GROUP_SYNC_FAILED', 'The new tab group could not be found.');
  }

  async function placeInNewGroup(
    window: WindowTreeSnapshot,
    tab: TabNode,
    suggestion: AssistedSuggestion,
  ): Promise<CommandOutcome> {
    if (!ctx.adapter.groupTabs) {
      return toOutcome(failure('GROUP_API_UNAVAILABLE', 'Tab grouping is unavailable.'));
    }
    const tabIds = collectDfsTabIds([tab]);
    const created = await createGroup(window, tabIds, suggestion);
    const outcome = created.ok
      ? suggestion.targetFolderTitle
        ? await moveIntoGroup(created.window, created.group, tab, suggestion)
        : { ok: true as const, revision: ctx.data.state.revision }
      : toOutcome(created);
    if (!outcome.ok) {
      await ctx.runTabOp(async () => ctx.adapter.ungroupTabs?.(tabIds));
      await reconcile.reconcileFromChromeLocked(undefined, false);
    }
    return outcome;
  }

  return function placeSuggestedTab(
    window: WindowTreeSnapshot,
    tab: TabNode,
    suggestion: AssistedSuggestion,
  ): Promise<CommandOutcome> {
    return suggestion.targetGroupNodeId
      ? placeInExistingGroup(window, tab, suggestion)
      : placeInNewGroup(window, tab, suggestion);
  };
}

export type SuggestionPlacement = ReturnType<typeof createSuggestionPlacement>;
