export type TabGroupColor =
  | 'grey'
  | 'blue'
  | 'red'
  | 'yellow'
  | 'green'
  | 'pink'
  | 'purple'
  | 'cyan'
  | 'orange';

export type DensityPreset = 'ultra' | 'compact' | 'native' | 'comfortable';
export type RowActionMode = 'hover' | 'always';
export type ActiveRowStyle = 'pill' | 'accent-bar';
export type ThemePreference = 'auto' | 'dark' | 'light';
export type CloseParentPolicy = 'promote' | 'close-subtree';

export interface AppearanceSettings {
  density: DensityPreset;
  showConnectors: boolean;
  rowActions: RowActionMode;
  activeRowStyle: ActiveRowStyle;
  theme: ThemePreference;
}

export interface BehaviorSettings {
  closeParentPolicy: CloseParentPolicy;
  nestUnderOpener: boolean;
}

export interface FocusSettings {
  enabled: boolean;
  keepOpenGroupIds: string[];
}

export interface Preferences {
  appearance: AppearanceSettings;
  behavior: BehaviorSettings;
  focus: FocusSettings;
}

export interface PartialPreferences {
  appearance?: Partial<AppearanceSettings>;
  behavior?: Partial<BehaviorSettings>;
  focus?: Partial<FocusSettings>;
}

export interface ChromeTabSnapshot {
  id: number;
  windowId: number;
  index: number;
  title: string;
  url: string;
  favIconUrl?: string;
  pinned: boolean;
  active: boolean;
  groupId: number;
  audible: boolean;
  muted: boolean;
  discarded: boolean;
  splitViewId?: number;
  openerTabId?: number;
}

export interface ChromeGroupSnapshot {
  id: number;
  windowId: number;
  title: string;
  color: TabGroupColor;
  collapsed: boolean;
  shared?: boolean;
}

export interface PinnedTabItem {
  nodeId: string;
  tabId: number;
  title: string;
  url: string;
  favIconUrl?: string;
  active: boolean;
  audible: boolean;
  muted: boolean;
  discarded: boolean;
}

export interface TabNode {
  nodeId: string;
  kind: 'tab';
  tabId: number;
  title: string;
  url: string;
  favIconUrl?: string;
  active: boolean;
  audible: boolean;
  muted: boolean;
  discarded: boolean;
  collapsed: boolean;
  splitViewId?: number;
  children: TreeNode[];
}

export interface FolderNode {
  nodeId: string;
  kind: 'folder';
  title: string;
  collapsed: boolean;
  children: TreeNode[];
}

export type TreeNode = TabNode | FolderNode;

export interface GroupNode {
  nodeId: string;
  kind: 'group';
  chromeGroupId: number;
  title: string;
  color: TabGroupColor;
  collapsed: boolean;
  shared: boolean;
  children: TreeNode[];
}

export interface WindowTreeSnapshot {
  windowId: number;
  focused: boolean;
  pinnedTabs: PinnedTabItem[];
  groups: GroupNode[];
  ungrouped: TreeNode[];
  ungroupedCollapsed?: boolean;
}

export interface LiveBindingMap {
  tabToNodeId: Record<string, string>;
  groupToNodeId: Record<string, string>;
}

export type SnapshotReason = 'ambiguous_restart' | 'manual' | 'imported';

export interface RecoverySnapshotMeta {
  id: string;
  createdAt: number;
  reason: SnapshotReason;
  label?: string;
  scrubbedQueryParams?: boolean;
  windowCount: number;
  tabCount: number;
  folderCount: number;
}

export type MoveMode = 'subtree' | 'node-only';

export interface UndoSummary {
  canUndo: boolean;
  canRedo: boolean;
  undoLabel?: string;
  redoLabel?: string;
}

export interface GroupingRule {
  id: string;
  pattern: string;
  groupTitle: string;
  folderTitle?: string;
  color: TabGroupColor;
  priority: number;
  enabled: boolean;
}

export interface WorkspaceState {
  revision: number;
  windows: WindowTreeSnapshot[];
  preferences: Preferences;
  lastUpdatedAt: number;
  recoverySnapshots?: RecoverySnapshotMeta[];
  undoSummary?: UndoSummary;
  groupingRules?: GroupingRule[];
}

export interface FlatTreeRow {
  nodeId: string;
  kind: 'group' | 'folder' | 'tab' | 'section';
  label: string;
  url?: string;
  favIconUrl?: string;
  tabId?: number;
  chromeGroupId?: number;
  rootGroupNodeId?: string;
  color?: TabGroupColor;
  shared?: boolean;
  active?: boolean;
  audible?: boolean;
  muted?: boolean;
  discarded?: boolean;
  splitViewId?: number;
  depth: number;
  ancestorIsLast: boolean[];
  ancestorPath: string[];
  ariaLevel: number;
  ariaSetSize: number;
  ariaPosInSet: number;
  hasChildren: boolean;
  isExpanded: boolean;
  parentId: string | null;
  firstChildId: string | null;
  tabCount: number;
  isMatchedBySearch: boolean;
  matchSource?: 'title' | 'url' | 'ancestor' | 'descendant';
}

export type TreeMutationErrorCode =
  | 'SHARED_GROUP'
  | 'SPLIT_VIEW_PROTECTED'
  | 'INVALID_TITLE'
  | 'NODE_NOT_FOUND'
  | 'CANNOT_INDENT'
  | 'CANNOT_OUTDENT'
  | 'CYCLE_DETECTED'
  | 'INVALID_TARGET';

export interface TreeMutationError {
  code: TreeMutationErrorCode;
  message: string;
}

export type TreeMutationResult =
  | {
      ok: true;
      window: WindowTreeSnapshot;
      createdNodeId?: string;
      movedTabIds?: number[];
      targetChromeGroupId?: number | null;
      closedTabIds?: number[];
      expandedNodeIds?: string[];
    }
  | {
      ok: false;
      error: TreeMutationError;
    };
