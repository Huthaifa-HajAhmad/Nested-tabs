import type { CompiledGroupingRule } from '../rules';
import type { AffinityRecord, GroupingSettings, GroupNode, WindowTreeSnapshot } from '../types';

export type RegistrableDomainExtractor = (hostname: string) => string | null;

export interface TabRuntimeHint {
  status?: 'loading' | 'complete';
  pendingUrl?: string;
}

export interface EvaluateWindowSuggestionsInput {
  window: WindowTreeSnapshot;
  settings: Pick<GroupingSettings, 'mode' | 'autoThreshold' | 'minMargin' | 'suggestThreshold'>;
  compiledRules?: CompiledGroupingRule[];
  extractDomain: RegistrableDomainExtractor;
  domainExtractorTag?: string;
  openerByTabId?: ReadonlyMap<number, number>;
  tabRuntimeById?: ReadonlyMap<number, TabRuntimeHint>;
  dismissedKeys?: ReadonlySet<string>;
  affinityRecords?: readonly AffinityRecord[];
  lockedTabNodeIds?: ReadonlySet<string>;
}

export interface SimulateUrlDecisionInput {
  url: string;
  title?: string;
  openerTabId?: number;
  window: WindowTreeSnapshot;
  settings: Pick<GroupingSettings, 'mode' | 'autoThreshold' | 'minMargin' | 'suggestThreshold'>;
  compiledRules?: CompiledGroupingRule[];
  extractDomain: RegistrableDomainExtractor;
  domainExtractorTag?: string;
  affinityRecords?: readonly AffinityRecord[];
}

export interface CachedUrlFeature {
  status: 'ready' | 'deferred-transit' | 'excluded';
  reason?: string;
  normalizedUrlKey: string;
  hostname: string;
  port: string;
  domain: string | null;
  isMultiPurposeDomain: boolean;
  workspaceKeys: string[];
  workspaceKinds: string[];
  pathTokens: string[];
}

export interface CachedTitleFeature {
  tokens: string[];
  ticketKeys: string[];
}

export interface FolderProfile {
  nodeId: string;
  title: string;
  workspaceKeys: Set<string>;
  tokens: Set<string>;
}

export interface GroupProfile {
  index: number;
  group: GroupNode;
  workspaceKeys: Set<string>;
  workspaceKinds: Set<string>;
  domains: Set<string>;
  tokens: Set<string>;
  folders: FolderProfile[];
}

export interface GroupProfileIndex {
  profiles: GroupProfile[];
  tabIdToGroupIdx: Map<number, number>;
  tabIdToFolder: Map<number, { folderNodeId: string; folderTitle: string }>;
  wsToGroupIndices: Map<string, number[]>;
  domainToGroupIndices: Map<string, number[]>;
  tokenToGroupIndices: Map<string, number[]>;
}

export const MAX_WINDOW_SUGGESTIONS = 25;
