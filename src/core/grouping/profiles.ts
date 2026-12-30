import type { AffinityRecord, GroupNode, TabNode, TreeNode } from '../types';
import { analyzeUrl, getTitleFeature, tokenizeText } from './signals';
import type {
  CachedTitleFeature,
  CachedUrlFeature,
  FolderProfile,
  GroupProfile,
  GroupProfileIndex,
  RegistrableDomainExtractor,
} from './types';

function pushUniqueGroupIndex(map: Map<string, number[]>, key: string, gIdx: number): void {
  const arr = map.get(key);
  if (!arr) {
    map.set(key, [gIdx]);
  } else if (arr[arr.length - 1] !== gIdx) {
    arr.push(gIdx);
  }
}

function indexReadyUrlFeature(
  feat: CachedUrlFeature,
  profile: GroupProfile,
  folder: FolderProfile | null,
  gIdx: number,
  domainToGroupIndices: Map<string, number[]>,
  wsToGroupIndices: Map<string, number[]>,
  tokenToGroupIndices: Map<string, number[]>,
): void {
  if (feat.domain) {
    profile.domains.add(feat.domain);
    pushUniqueGroupIndex(domainToGroupIndices, feat.domain, gIdx);
  }
  for (let i = 0; i < feat.workspaceKeys.length; i++) {
    const wk = feat.workspaceKeys[i]!;
    profile.workspaceKeys.add(wk);
    pushUniqueGroupIndex(wsToGroupIndices, wk, gIdx);
    if (folder) folder.workspaceKeys.add(wk);
  }
  for (let i = 0; i < feat.workspaceKinds.length; i++) {
    profile.workspaceKinds.add(feat.workspaceKinds[i]!);
  }
  for (let i = 0; i < feat.pathTokens.length; i++) {
    const tok = feat.pathTokens[i]!;
    profile.tokens.add(tok);
    pushUniqueGroupIndex(tokenToGroupIndices, tok, gIdx);
    if (folder) folder.tokens.add(tok);
  }
}

function indexTitleFeature(
  titleFeat: CachedTitleFeature,
  profile: GroupProfile,
  folder: FolderProfile | null,
  gIdx: number,
  wsToGroupIndices: Map<string, number[]>,
  tokenToGroupIndices: Map<string, number[]>,
): void {
  for (let i = 0; i < titleFeat.ticketKeys.length; i++) {
    const wk = titleFeat.ticketKeys[i]!;
    profile.workspaceKeys.add(wk);
    profile.workspaceKinds.add('ticket');
    pushUniqueGroupIndex(wsToGroupIndices, wk, gIdx);
    if (folder) folder.workspaceKeys.add(wk);
  }
  for (let i = 0; i < titleFeat.tokens.length; i++) {
    const tok = titleFeat.tokens[i]!;
    profile.tokens.add(tok);
    pushUniqueGroupIndex(tokenToGroupIndices, tok, gIdx);
    if (folder) folder.tokens.add(tok);
  }
}

function indexTabNode(
  node: TabNode,
  folder: FolderProfile | null,
  profile: GroupProfile,
  gIdx: number,
  index: GroupProfileIndex,
  extractDomain: RegistrableDomainExtractor,
  domainExtractorTag: string,
): void {
  index.tabIdToGroupIdx.set(node.tabId, gIdx);
  if (folder) {
    index.tabIdToFolder.set(node.tabId, {
      folderNodeId: folder.nodeId,
      folderTitle: folder.title,
    });
  }
  const feat = analyzeUrl(node.url, extractDomain, domainExtractorTag);
  if (feat.status === 'ready') {
    indexReadyUrlFeature(
      feat,
      profile,
      folder,
      gIdx,
      index.domainToGroupIndices,
      index.wsToGroupIndices,
      index.tokenToGroupIndices,
    );
  }
  if (node.title) {
    indexTitleFeature(
      getTitleFeature(node.title),
      profile,
      folder,
      gIdx,
      index.wsToGroupIndices,
      index.tokenToGroupIndices,
    );
  }
}

function pushChildrenReversed(
  stack: Array<{ node: TreeNode; folder: FolderProfile | null }>,
  children: TreeNode[],
  folder: FolderProfile | null,
): void {
  for (let i = children.length - 1; i >= 0; i--) {
    stack.push({ node: children[i]!, folder });
  }
}

function indexGroup(
  group: GroupNode,
  gIdx: number,
  index: GroupProfileIndex,
  extractDomain: RegistrableDomainExtractor,
  domainExtractorTag: string,
): GroupProfile {
  const profile: GroupProfile = {
    index: gIdx,
    group,
    workspaceKeys: new Set(),
    workspaceKinds: new Set(),
    domains: new Set(),
    tokens: new Set(),
    folders: [],
  };
  for (const tok of tokenizeText(group.title)) {
    profile.tokens.add(tok);
    pushUniqueGroupIndex(index.tokenToGroupIndices, tok, gIdx);
  }

  const stack: Array<{ node: TreeNode; folder: FolderProfile | null }> = [];
  pushChildrenReversed(stack, group.children, null);
  while (stack.length > 0) {
    const frame = stack.pop()!;
    if (frame.node.kind === 'folder') {
      const fp: FolderProfile = {
        nodeId: frame.node.nodeId,
        title: frame.node.title,
        workspaceKeys: new Set(),
        tokens: new Set(tokenizeText(frame.node.title)),
      };
      profile.folders.push(fp);
      for (const tok of fp.tokens) {
        profile.tokens.add(tok);
        pushUniqueGroupIndex(index.tokenToGroupIndices, tok, gIdx);
      }
      pushChildrenReversed(stack, frame.node.children, fp);
      continue;
    }
    indexTabNode(frame.node, frame.folder, profile, gIdx, index, extractDomain, domainExtractorTag);
    pushChildrenReversed(stack, frame.node.children, frame.folder);
  }
  return profile;
}

export function buildGroupProfiles(
  groups: GroupNode[],
  extractDomain: RegistrableDomainExtractor,
  domainExtractorTag: string,
): GroupProfileIndex {
  const index: GroupProfileIndex = {
    profiles: [],
    tabIdToGroupIdx: new Map(),
    tabIdToFolder: new Map(),
    wsToGroupIndices: new Map(),
    domainToGroupIndices: new Map(),
    tokenToGroupIndices: new Map(),
  };
  for (const group of groups) {
    if (group.shared) continue;
    index.profiles.push(
      indexGroup(group, index.profiles.length, index, extractDomain, domainExtractorTag),
    );
  }
  return index;
}

export function findBestFolder(
  profile: GroupProfile,
  candidateWs: string[],
  candidateTokens: string[],
  openerFolder?: { folderNodeId: string; folderTitle: string },
): { folderNodeId: string; folderTitle: string } | undefined {
  if (openerFolder) return openerFolder;
  let best: FolderProfile | undefined;
  let bestScore = 0;
  for (const fp of profile.folders) {
    let sc = 0;
    for (const wk of candidateWs) {
      if (fp.workspaceKeys.has(wk)) sc += 10;
    }
    for (const tok of candidateTokens) {
      if (fp.tokens.has(tok)) sc += 1;
    }
    if (sc > bestScore) {
      bestScore = sc;
      best = fp;
    }
  }
  return best ? { folderNodeId: best.nodeId, folderTitle: best.title } : undefined;
}

export function indexAffinityByGroupTitle(
  affinityRecords: readonly AffinityRecord[],
): Map<string, AffinityRecord[]> {
  const byTitle = new Map<string, AffinityRecord[]>();
  for (let i = 0; i < affinityRecords.length; i++) {
    const rec = affinityRecords[i]!;
    const key = rec.groupTitle.trim().toLowerCase();
    let arr = byTitle.get(key);
    if (!arr) {
      arr = [rec];
      byTitle.set(key, arr);
    } else {
      arr.push(rec);
    }
  }
  return byTitle;
}

export function buildCandidateFeatures(
  feat: CachedUrlFeature,
  titleFeat: CachedTitleFeature | null,
): { candidateWs: string[]; candidateTokens: string[] } {
  const candidateWs =
    titleFeat && titleFeat.ticketKeys.length > 0
      ? [...feat.workspaceKeys, ...titleFeat.ticketKeys]
      : feat.workspaceKeys;
  let candidateTokens: string[];
  if (!titleFeat || titleFeat.tokens.length === 0) {
    candidateTokens = feat.pathTokens;
  } else if (feat.pathTokens.length === 0) {
    candidateTokens = titleFeat.tokens;
  } else {
    candidateTokens = [...new Set([...titleFeat.tokens, ...feat.pathTokens])];
  }
  return { candidateWs, candidateTokens };
}
