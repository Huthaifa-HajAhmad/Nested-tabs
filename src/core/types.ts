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
type GroupingMode = 'manual' | 'assisted' | 'auto';

interface AppearanceSettings {
  density: DensityPreset;
  showConnectors: boolean;
  rowActions: RowActionMode;
  activeRowStyle: ActiveRowStyle;
  theme: ThemePreference;
}

interface BehaviorSettings {
  closeParentPolicy: CloseParentPolicy;
  nestUnderOpener: boolean;
  groupNewTabs: boolean;
}

export interface FocusSettings {
  enabled: boolean;
  keepOpenGroupIds: string[];
}

export interface GroupingSettings {
  mode: GroupingMode;
  autoThreshold: number;
  minMargin: number;
  suggestThreshold: number;
  settleDebounceMs: number;
  rulePromotionPrompts: boolean;
}

interface LifecycleSettings {
  idleDiscardEnabled: boolean;
  idleDiscardMinutes: number;
  showDuplicateBadges: boolean;
}

interface SnapshotSettings {
  scheduleEnabled: boolean;
  intervalHours: number;
}

export interface Preferences {
  appearance: AppearanceSettings;
  behavior: BehaviorSettings;
  focus: FocusSettings;
  grouping: GroupingSettings;
  lifecycle: LifecycleSettings;
  snapshots: SnapshotSettings;
}

export interface PartialPreferences {
  appearance?: Partial<AppearanceSettings>;
  behavior?: Partial<BehaviorSettings>;
  focus?: Partial<FocusSettings>;
  grouping?: Partial<GroupingSettings>;
  lifecycle?: Partial<LifecycleSettings>;
  snapshots?: Partial<SnapshotSettings>;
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
  status?: 'loading' | 'complete';
  pendingUrl?: string;
  autoDiscardable?: boolean;
  lastAccessed?: number;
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

type SnapshotReason = 'ambiguous_restart' | 'manual' | 'imported' | 'baseline' | 'scheduled';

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

/** `missing` opens only the tabs that are not open now. `all` opens a full copy. */
export type RestoreMode = 'all' | 'missing';

export interface RestorePreview {
  allTabs: number;
  allWindows: number;
  missingTabs: number;
  missingWindows: number;
  blockedTabs: number;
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

type DecisionSignalId =
  | 'rule'
  | 'workspace'
  | 'opener'
  | 'domain'
  | 'lexical'
  | 'affinity'
  | 'conflict';

export interface AffinityRecord {
  key: string;
  source: 'workspace' | 'domain';
  pattern: string;
  groupTitle: string;
  color: TabGroupColor;
  accepted: number;
  rejected: number;
  updatedAt: number;
}

export interface RulePromotionCandidate {
  id: string;
  pattern: string;
  groupTitle: string;
  color: TabGroupColor;
  accepted: number;
  rejected: number;
  ratio: number;
}

interface SimulatedUrlDecisionBase {
  url: string;
  score: number;
  runnerUpScore: number;
  margin: number;
  reasons: string[];
  signals: DecisionSignalContribution[];
  note?: string;
}

export type SimulatedUrlDecision =
  | (SimulatedUrlDecisionBase & {
      verdict: 'excluded' | 'deferred-transit';
    })
  | (SimulatedUrlDecisionBase & {
      verdict: 'rule-match';
      targetGroupNodeId?: string;
      targetGroupTitle: string;
      targetFolderTitle?: string;
    })
  | (SimulatedUrlDecisionBase & {
      verdict: 'auto-assign' | 'would-auto' | 'suggest';
      targetGroupNodeId: string;
      targetGroupTitle: string;
      targetFolderTitle?: string;
    })
  | (SimulatedUrlDecisionBase & {
      verdict: 'no-action';
      targetGroupNodeId?: string;
      targetGroupTitle?: string;
      targetFolderTitle?: string;
    });

export interface DecisionSignalContribution {
  id: DecisionSignalId;
  label: string;
  points: number;
  max: number;
}

type GroupingDecisionBand = 'rule-match' | 'would-auto' | 'suggest';

export interface AssistedSuggestion {
  id: string;
  windowId: number;
  tabNodeId: string;
  tabId: number;
  tabTitle: string;
  tabUrl: string;
  targetGroupNodeId?: string;
  targetGroupTitle: string;
  targetGroupColor: TabGroupColor;
  targetFolderNodeId?: string;
  targetFolderTitle?: string;
  score: number;
  runnerUpScore: number;
  margin: number;
  band: GroupingDecisionBand;
  reasons: string[];
  signals: DecisionSignalContribution[];
  dismissKey: string;
}

export interface WorkspaceState {
  revision: number;
  windows: WindowTreeSnapshot[];
  preferences: Preferences;
  lastUpdatedAt: number;
  recoverySnapshots?: RecoverySnapshotMeta[];
  undoSummary?: UndoSummary;
  groupingRules?: GroupingRule[];
  suggestions?: AssistedSuggestion[];
  rulePromotions?: RulePromotionCandidate[];
  lockedTabNodeIds?: string[];
}

interface FlatTreeRowBase {
  nodeId: string;
  label: string;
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

export type FlatTreeRow =
  | (FlatTreeRowBase & {
      kind: 'group';
      chromeGroupId: number;
      rootGroupNodeId: string;
      color: TabGroupColor;
      shared: boolean;
    })
  | (FlatTreeRowBase & {
      kind: 'section';
    })
  | (FlatTreeRowBase & {
      kind: 'folder';
      rootGroupNodeId?: string;
    })
  | (FlatTreeRowBase & {
      kind: 'tab';
      tabId: number;
      url: string;
      favIconUrl?: string;
      active: boolean;
      audible: boolean;
      muted: boolean;
      discarded: boolean;
      splitViewId?: number;
      duplicateCount?: number;
      manuallyLocked?: boolean;
      rootGroupNodeId?: string;
    });

type TreeMutationErrorCode =
  | 'SHARED_GROUP'
  | 'SPLIT_VIEW_PROTECTED'
  | 'INVALID_TITLE'
  | 'NODE_NOT_FOUND'
  | 'CANNOT_INDENT'
  | 'CANNOT_OUTDENT'
  | 'CYCLE_DETECTED'
  | 'INVALID_TARGET';

interface TreeMutationError {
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
