import type { WorkspaceCommand } from './protocol';
import type { AssistedSuggestion, Preferences, UndoSummary, WindowTreeSnapshot } from './types';

export type PaletteCommandAction =
  | { type: 'command'; command: WorkspaceCommand }
  | { type: 'open-options' };

export interface PaletteCommandItem {
  id: string;
  label: string;
  subtitle?: string;
  keywords: string;
  action: PaletteCommandAction;
}

export interface PaletteContext {
  activeWindow: WindowTreeSnapshot;
  preferences: Preferences;
  undoSummary?: UndoSummary;
  ruleCount: number;
  focusedParentId?: string | null;
  topSuggestion?: AssistedSuggestion;
  windowSuggestionCount?: number;
  duplicateExtraCount?: number;
}

const INLINE_GROUP_TITLE_RE = /^(?:new\s+tab\s+in\s+new\s+group|new\s+group|group)\s*:\s*(.*)$/i;
const INLINE_SNAPSHOT_LABEL_RE = /^(?:save\s+snapshot|snapshot)\s*:\s*(.*)$/i;

export function parseNewGroupCommandTitle(rawQuery: string): string {
  const trimmed = rawQuery.trim();
  const match = INLINE_GROUP_TITLE_RE.exec(trimmed);
  if (!match) return 'New Group';
  const title = (match[1] ?? '').trim();
  return title.length > 0 ? title : 'New Group';
}

export function parseSnapshotCommandLabel(rawQuery: string): string | undefined {
  const trimmed = rawQuery.trim();
  const match = INLINE_SNAPSHOT_LABEL_RE.exec(trimmed);
  if (!match) return undefined;
  const label = (match[1] ?? '').trim();
  return label.length > 0 ? label : undefined;
}

export function buildPaletteCommands(
  ctx: PaletteContext,
  rawQuery: string,
): PaletteCommandItem[] {
  const {
    activeWindow,
    preferences,
    undoSummary,
    ruleCount,
    focusedParentId,
    topSuggestion,
    windowSuggestionCount = 0,
    duplicateExtraCount = 0,
  } = ctx;
  const trimmed = rawQuery.trim();
  const hasInlineTitle = INLINE_GROUP_TITLE_RE.test(trimmed);
  const newGroupTitle = parseNewGroupCommandTitle(trimmed);
  const hasInlineSnapshot = INLINE_SNAPSHOT_LABEL_RE.test(trimmed);
  const snapshotLabel = parseSnapshotCommandLabel(trimmed);
  const keepOpen = new Set(preferences.focus.keepOpenGroupIds);

  const items: PaletteCommandItem[] = [
    {
      id: 'new-tab-in-new-group',
      label:
        hasInlineTitle && newGroupTitle !== 'New Group'
          ? `New tab in new group "${newGroupTitle}"`
          : 'New tab in new group',
      subtitle: hasInlineTitle ? `Creates group "${newGroupTitle}"` : 'Tip: new group: Name',
      keywords: 'new tab group create sprint workspace',
      action: {
        type: 'command',
        command: {
          type: 'createTabInNewGroup',
          windowId: activeWindow.windowId,
          title: newGroupTitle,
        },
      },
    },
    {
      id: 'new-virtual-folder',
      label: 'New virtual folder',
      subtitle: 'Inside focused group or ungrouped section',
      keywords: 'folder create organize virtual',
      action: {
        type: 'command',
        command: {
          type: 'createFolder',
          windowId: activeWindow.windowId,
          parentId: focusedParentId ?? null,
          title: 'New folder',
        },
      },
    },
    {
      id: 'apply-rules',
      label: 'Run Grouping Rules on Ungrouped tabs',
      subtitle: `${ruleCount} rule${ruleCount === 1 ? '' : 's'} configured`,
      keywords: 'rules auto group run organize ungrouped',
      action: {
        type: 'command',
        command: {
          type: 'applyGroupingRules',
          windowId: activeWindow.windowId,
          scope: 'ungrouped',
        },
      },
    },
    ...(topSuggestion
      ? [
          {
            id: 'accept-top-suggestion',
            label: `Accept suggestion: ${topSuggestion.targetGroupTitle}${topSuggestion.targetFolderTitle ? ` › ${topSuggestion.targetFolderTitle}` : ''}`,
            subtitle: `${topSuggestion.score} · +${topSuggestion.margin} — ${topSuggestion.tabTitle}`,
            keywords: 'accept suggestion assisted group organize',
            action: {
              type: 'command' as const,
              command: { type: 'acceptSuggestion' as const, suggestionId: topSuggestion.id },
            },
          },
        ]
      : []),
    ...(windowSuggestionCount > 0
      ? [
          {
            id: 'dismiss-window-suggestions',
            label: `Dismiss ${windowSuggestionCount} grouping suggestion${windowSuggestionCount === 1 ? '' : 's'}`,
            subtitle: 'Clear pending suggestions in this window',
            keywords: 'dismiss clear suggestions assisted grouping',
            action: {
              type: 'command' as const,
              command: {
                type: 'dismissAllSuggestions' as const,
                windowId: activeWindow.windowId,
              },
            },
          },
        ]
      : []),
    {
      id: 'toggle-assisted-grouping',
      label:
        preferences.grouping.mode !== 'manual'
          ? 'Switch Grouping to Manual Only'
          : 'Enable Assisted Grouping',
      subtitle:
        preferences.grouping.mode !== 'manual'
          ? 'Disable automatic grouping and suggestion cards'
          : 'Show zero-AI suggestion cards for ungrouped tabs',
      keywords: 'assisted manual grouping suggestions decision control',
      action: {
        type: 'command',
        command: {
          type: 'updatePreferences',
          patch: {
            grouping: {
              mode: preferences.grouping.mode !== 'manual' ? 'manual' : 'assisted',
            },
          },
        },
      },
    },
    {
      id: 'set-smart-auto-grouping',
      label:
        preferences.grouping.mode === 'auto'
          ? 'Disable Smart Auto Grouping'
          : 'Switch Grouping to Smart Auto',
      subtitle:
        preferences.grouping.mode === 'auto'
          ? 'Return to Assisted Grouping cards'
          : 'Auto-group new ungrouped background tabs above score gate',
      keywords: 'smart auto grouping automatic background tabs',
      action: {
        type: 'command',
        command: {
          type: 'updatePreferences',
          patch: {
            grouping: {
              mode: preferences.grouping.mode === 'auto' ? 'assisted' : 'auto',
            },
          },
        },
      },
    },
    {
      id: 'discard-idle-tabs',
      label: 'Discard idle background tabs now',
      subtitle: `Skips active, pinned, audible, locked, shared, & split-view tabs`,
      keywords: 'discard idle memory sleep background tabs',
      action: {
        type: 'command',
        command: {
          type: 'discardIdleTabs',
          windowId: activeWindow.windowId,
        },
      },
    },
    ...(duplicateExtraCount > 0
      ? [
          {
            id: 'close-duplicate-tabs',
            label: `Close duplicate tabs (${duplicateExtraCount} extra)`,
            subtitle: 'Keeps primary survivor and skips protected tabs',
            keywords: 'duplicate dup close clean dedupe tabs',
            action: {
              type: 'command' as const,
              command: {
                type: 'closeDuplicateTabs' as const,
                windowId: activeWindow.windowId,
              },
            },
          },
        ]
      : []),
    {
      id: 'toggle-focus',
      label: preferences.focus.enabled ? 'Disable Focus Mode' : 'Enable Focus Mode',
      subtitle: 'Auto-collapse unfocused unpinned groups',
      keywords: 'focus mode collapse dim active',
      action: {
        type: 'command',
        command: {
          type: 'updatePreferences',
          patch: { focus: { enabled: !preferences.focus.enabled } },
        },
      },
    },
  ];

  if (preferences.focus.enabled) {
    items.push({
      id: 'apply-focus-now',
      label: 'Apply Focus Mode now',
      subtitle: 'Collapse unfocused mutable groups in this window',
      keywords: 'focus apply collapse unfocused',
      action: {
        type: 'command',
        command: { type: 'applyFocusMode', windowId: activeWindow.windowId },
      },
    });
  }

  for (const group of activeWindow.groups) {
    if (group.shared) continue;
    const isPinned = keepOpen.has(group.nodeId);
    const labelName = group.title || 'Untitled group';
    items.push({
      id: `keep-open-${group.nodeId}`,
      label: isPinned ? `Unpin Keep Open: ${labelName}` : `Pin Keep Open: ${labelName}`,
      subtitle: isPinned ? 'Allow Focus Mode to collapse group' : 'Keep open during Focus Mode',
      keywords: `keep open pin focus ${labelName.toLowerCase()}`,
      action: {
        type: 'command',
        command: {
          type: 'toggleGroupKeepOpen',
          groupNodeId: group.nodeId,
          keepOpen: !isPinned,
        },
      },
    });
  }

  items.push(
    {
      id: 'collapse-all-groups',
      label: 'Collapse all groups',
      subtitle: 'Skips shared and split-view groups',
      keywords: 'collapse fold all groups window',
      action: {
        type: 'command',
        command: {
          type: 'setWindowGroupsCollapsed',
          windowId: activeWindow.windowId,
          collapsed: true,
        },
      },
    },
    {
      id: 'expand-all-groups',
      label: 'Expand all groups',
      subtitle: 'Skips shared groups',
      keywords: 'expand open unfold all groups window',
      action: {
        type: 'command',
        command: {
          type: 'setWindowGroupsCollapsed',
          windowId: activeWindow.windowId,
          collapsed: false,
        },
      },
    },
  );

  if (undoSummary?.canUndo) {
    items.push({
      id: 'undo',
      label: undoSummary.undoLabel ? `Undo: ${undoSummary.undoLabel}` : 'Undo last change',
      keywords: 'undo revert ctrl z',
      action: { type: 'command', command: { type: 'undo' } },
    });
  }

  if (undoSummary?.canRedo) {
    items.push({
      id: 'redo',
      label: undoSummary.redoLabel ? `Redo: ${undoSummary.redoLabel}` : 'Redo change',
      keywords: 'redo reapply ctrl y',
      action: { type: 'command', command: { type: 'redo' } },
    });
  }

  items.push(
    {
      id: 'save-workspace-snapshot',
      label:
        hasInlineSnapshot && snapshotLabel
          ? `Save workspace snapshot "${snapshotLabel}"`
          : 'Save workspace snapshot',
      subtitle: hasInlineSnapshot
        ? 'Saves reusable IndexedDB snapshot'
        : 'Tip: snapshot: Label',
      keywords: 'snapshot backup save export workspace',
      action: {
        type: 'command',
        command: {
          type: 'createManualSnapshot',
          ...(snapshotLabel ? { label: snapshotLabel } : {}),
        },
      },
    },
    {
      id: 'open-options',
    label: 'Open Options & Decision Studio',
    subtitle: 'Manage Focus Mode, Rules, and Snapshots',
    keywords: 'options settings studio rules preferences',
    action: { type: 'open-options' },
  });

  return items;
}

export function filterPaletteCommands(
  items: PaletteCommandItem[],
  rawQuery: string,
): PaletteCommandItem[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return items;
  if (INLINE_GROUP_TITLE_RE.test(q)) {
    return items.filter((item) => item.id === 'new-tab-in-new-group');
  }
  if (INLINE_SNAPSHOT_LABEL_RE.test(q)) {
    return items.filter((item) => item.id === 'save-workspace-snapshot');
  }
  const tokens = q.split(/\s+/).filter(Boolean);
  return items.filter((item) => {
    const haystack = `${item.label} ${item.subtitle ?? ''} ${item.keywords}`.toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  });
}
