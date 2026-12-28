import { hasSplitViewTab } from './dnd';
import {
  evaluateUrlAgainstRules,
  TRANSIT_HOSTS,
  type CompiledGroupingRule,
} from './rules';
import type {
  AssistedSuggestion,
  DecisionSignalContribution,
  GroupingSettings,
  GroupNode,
  TabNode,
  TreeNode,
  WindowTreeSnapshot,
} from './types';

export type RegistrableDomainExtractor = (hostname: string) => string | null;

export interface TabRuntimeHint {
  status?: 'loading' | 'complete';
  pendingUrl?: string;
}

export interface EvaluateWindowSuggestionsInput {
  window: WindowTreeSnapshot;
  settings: GroupingSettings;
  compiledRules?: CompiledGroupingRule[];
  extractDomain: RegistrableDomainExtractor;
  domainExtractorTag?: string;
  openerByTabId?: ReadonlyMap<number, number>;
  tabRuntimeById?: ReadonlyMap<number, TabRuntimeHint>;
  dismissedKeys?: ReadonlySet<string>;
}

export const MAX_WINDOW_SUGGESTIONS = 25;
const MAX_URL_CACHE = 2_048;
const MAX_TITLE_CACHE = 2_048;

const PROTECTED_SCHEMES = new Set([
  'chrome:',
  'chrome-extension:',
  'about:',
  'data:',
  'file:',
  'edge:',
  'brave:',
  'chrome-search:',
  'devtools:',
]);

const EXTRA_TRANSIT_HOSTS = ['login.live.com', 'appleid.apple.com', 'signin.aws.amazon.com'] as const;

export const DEFERRED_OAUTH_HOSTS = [...TRANSIT_HOSTS, ...EXTRA_TRANSIT_HOSTS] as const;

const MULTI_PURPOSE_DOMAINS = new Set([
  'google.com',
  'docs.google.com',
  'drive.google.com',
  'mail.google.com',
  'calendar.google.com',
  'github.com',
  'gitlab.com',
  'bitbucket.org',
  'notion.so',
  'atlassian.net',
  'linear.app',
  'slack.com',
  'figma.com',
  'youtube.com',
  'reddit.com',
  'medium.com',
  'wikipedia.org',
  'stackoverflow.com',
  'amazon.com',
]);

const GIT_HOSTS = new Set(['github.com', 'gitlab.com', 'bitbucket.org']);
const GIT_RESERVED_SEGMENTS = new Set([
  'settings',
  'notifications',
  'pulls',
  'issues',
  'explore',
  'marketplace',
  'topics',
  'trending',
  'orgs',
  'users',
  'login',
  'signup',
  'features',
  'pricing',
  'enterprise',
  'about',
  'sponsors',
  'search',
  'dashboard',
  'new',
  'gist',
  'watch',
  'stars',
]);

const IGNORED_TICKET_PREFIXES = new Set([
  'UTF',
  'SHA',
  'HTTP',
  'HTTPS',
  'ISO',
  'RFC',
  'TLS',
  'SSL',
  'AES',
  'RSA',
  'MD',
  'CSS',
  'HTML',
  'JSON',
  'XML',
  'SQL',
  'API',
  'SDK',
  'CLI',
  'URL',
  'URI',
  'DNS',
  'TCP',
  'UDP',
  'IPC',
  'MV',
  'ES',
  'TS',
  'JS',
  'NODE',
  'DOM',
  'ARIA',
  'WCAG',
  'CPU',
  'GPU',
  'RAM',
  'SSD',
  'USB',
  'HDMI',
  'PNG',
  'JPEG',
  'SVG',
  'PDF',
  'CSV',
  'YAML',
  'TOML',
  'WIN',
  'MAC',
  'LNX',
  'ECMA',
  'CVE',
  'CWE',
  'PR',
  'MR',
  'ID',
  'UUID',
  'GUID',
  'ERROR',
  'WARN',
  'INFO',
  'DEBUG',
]);

const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'tab',
  'page',
  'new',
  'doc',
  'docs',
  'home',
  'app',
  'web',
  'com',
  'org',
  'net',
  'www',
  'html',
  'http',
  'https',
]);

const TICKET_RE = /\b([A-Z]{2,10})-(\d{1,6})\b/g;

interface CachedUrlFeature {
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

interface CachedTitleFeature {
  tokens: string[];
  ticketKeys: string[];
}

const urlFeatureCachesByTag = new Map<string, Map<string, CachedUrlFeature>>();
const titleFeatureCache = new Map<string, CachedTitleFeature>();

function getUrlCache(tag: string): Map<string, CachedUrlFeature> {
  let cache = urlFeatureCachesByTag.get(tag);
  if (!cache) {
    cache = new Map();
    urlFeatureCachesByTag.set(tag, cache);
  }
  return cache;
}

function cacheSet<K, V>(cache: Map<K, V>, key: K, value: V, maxSize: number) {
  if (cache.size >= maxSize) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

function isTransitHost(hostname: string): boolean {
  if (hostname.startsWith('sso.')) return true;
  for (const h of TRANSIT_HOSTS) {
    if (hostname === h || hostname.endsWith(`.${h}`)) return true;
  }
  for (const h of EXTRA_TRANSIT_HOSTS) {
    if (hostname === h || hostname.endsWith(`.${h}`)) return true;
  }
  return false;
}

function isTransitPathOrQuery(parsed: URL): boolean {
  const path = parsed.pathname.toLowerCase();
  if (
    path.includes('/login/oauth') ||
    path.includes('/oauth/authorize') ||
    path.includes('/oauth2/authorize') ||
    /\/oauth2\/v\d+(?:\.\d+)*\/(?:auth|authorize|login|logout|token)(?:\/|$)/.test(path) ||
    path.includes('/saml') ||
    path.includes('/sso/') ||
    path.includes('/auth/realms/')
  ) {
    return true;
  }
  if (parsed.searchParams.has('SAMLRequest') || parsed.searchParams.has('samlrequest')) {
    return true;
  }
  if (
    parsed.searchParams.has('redirect_uri') &&
    (path.includes('oauth') || path.includes('auth') || path.includes('login'))
  ) {
    return true;
  }
  return false;
}

function getTitleFeature(raw: string): CachedTitleFeature {
  const cached = titleFeatureCache.get(raw);
  if (cached) return cached;
  const parts = raw.toLowerCase().split(/[^a-z0-9]+/);
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (part.length < 3 || STOPWORDS.has(part)) continue;
    if (part.charCodeAt(0) >= 48 && part.charCodeAt(0) <= 57 && /^\d+$/.test(part)) continue;
    if (!seen.has(part)) {
      seen.add(part);
      tokens.push(part);
    }
  }
  const ticketKeys: string[] = [];
  if (raw.includes('-')) {
    const tSeen = new Set<string>();
    extractTickets(raw, ticketKeys, tSeen);
  }
  const feat: CachedTitleFeature = { tokens, ticketKeys };
  cacheSet(titleFeatureCache, raw, feat, MAX_TITLE_CACHE);
  return feat;
}

function tokenizeText(raw: string): string[] {
  return getTitleFeature(raw).tokens;
}

function extractTickets(text: string, out: string[], seen: Set<string>) {
  TICKET_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TICKET_RE.exec(text)) !== null) {
    const prefix = match[1]!;
    if (IGNORED_TICKET_PREFIXES.has(prefix)) continue;
    const key = `ticket:${prefix}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(key);
    }
  }
}

function extractUrlWorkspaceKeys(parsed: URL, hostname: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const bareHost = hostname.startsWith('www.') ? hostname.slice(4) : hostname;

  if (GIT_HOSTS.has(bareHost)) {
    const segs = parsed.pathname.split('/').filter(Boolean);
    const owner = segs[0]?.toLowerCase();
    const repo = segs[1]?.toLowerCase();
    if (owner && repo && !GIT_RESERVED_SEGMENTS.has(owner)) {
      const key = `repo:${bareHost}/${owner}/${repo}`;
      seen.add(key);
      out.push(key);
    }
  } else if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]') {
    const key = parsed.port ? `local:${hostname}:${parsed.port}` : `local:${hostname}`;
    seen.add(key);
    out.push(key);
  }

  extractTickets(parsed.pathname, out, seen);
  return out;
}

function analyzeUrl(
  rawUrl: string,
  extractDomain: RegistrableDomainExtractor,
  domainExtractorTag: string,
): CachedUrlFeature {
  const urlCache = getUrlCache(domainExtractorTag);
  const cached = urlCache.get(rawUrl);
  if (cached) return cached;

  const trimmed = rawUrl.trim();
  if (!trimmed) {
    const res: CachedUrlFeature = {
      status: 'excluded',
      reason: 'empty_url',
      normalizedUrlKey: '',
      hostname: '',
      port: '',
      domain: null,
      isMultiPurposeDomain: false,
      workspaceKeys: [],
      workspaceKinds: [],
      pathTokens: [],
    };
    cacheSet(urlCache, rawUrl, res, MAX_URL_CACHE);
    return res;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    const res: CachedUrlFeature = {
      status: 'excluded',
      reason: 'invalid_url',
      normalizedUrlKey: trimmed.toLowerCase(),
      hostname: '',
      port: '',
      domain: null,
      isMultiPurposeDomain: false,
      workspaceKeys: [],
      workspaceKinds: [],
      pathTokens: [],
    };
    cacheSet(urlCache, rawUrl, res, MAX_URL_CACHE);
    return res;
  }

  const protocol = parsed.protocol.toLowerCase();
  if (PROTECTED_SCHEMES.has(protocol) || (protocol !== 'http:' && protocol !== 'https:')) {
    const res: CachedUrlFeature = {
      status: 'excluded',
      reason: 'protected_scheme',
      normalizedUrlKey: trimmed.toLowerCase(),
      hostname: '',
      port: '',
      domain: null,
      isMultiPurposeDomain: false,
      workspaceKeys: [],
      workspaceKinds: [],
      pathTokens: [],
    };
    cacheSet(urlCache, rawUrl, res, MAX_URL_CACHE);
    return res;
  }

  const hostname = parsed.hostname.toLowerCase();
  const normalizedUrlKey = `${protocol}//${hostname}${parsed.port ? `:${parsed.port}` : ''}${parsed.pathname.replace(/\/+$/, '').toLowerCase() || '/'}`;

  if (isTransitHost(hostname) || isTransitPathOrQuery(parsed)) {
    const res: CachedUrlFeature = {
      status: 'deferred-transit',
      reason: 'oauth_sso_redirect',
      normalizedUrlKey,
      hostname,
      port: parsed.port,
      domain: null,
      isMultiPurposeDomain: false,
      workspaceKeys: [],
      workspaceKinds: [],
      pathTokens: [],
    };
    cacheSet(urlCache, rawUrl, res, MAX_URL_CACHE);
    return res;
  }

  const domain = extractDomain(hostname);
  const isMultiPurposeDomain =
    MULTI_PURPOSE_DOMAINS.has(hostname) || (domain !== null && MULTI_PURPOSE_DOMAINS.has(domain));
  const workspaceKeys = extractUrlWorkspaceKeys(parsed, hostname);
  const workspaceKinds: string[] = [];
  for (let i = 0; i < workspaceKeys.length; i++) {
    const kind = keyKind(workspaceKeys[i]!);
    if (!workspaceKinds.includes(kind)) workspaceKinds.push(kind);
  }
  const pathTokens = tokenizeText(parsed.pathname);

  const res: CachedUrlFeature = {
    status: 'ready',
    normalizedUrlKey,
    hostname,
    port: parsed.port,
    domain,
    isMultiPurposeDomain,
    workspaceKeys,
    workspaceKinds,
    pathTokens,
  };
  cacheSet(urlCache, rawUrl, res, MAX_URL_CACHE);
  return res;
}

export function classifyCandidateUrl(rawUrl: string): {
  status: 'ready' | 'deferred-transit' | 'excluded';
  reason?: string;
} {
  const res = analyzeUrl(rawUrl, () => null, 'classify');
  return res.reason ? { status: res.status, reason: res.reason } : { status: res.status };
}

export function extractWorkspaceKeys(rawUrl: string, title = ''): string[] {
  const feat = analyzeUrl(rawUrl, () => null, 'extract');
  const seen = new Set<string>(feat.workspaceKeys);
  const out = [...feat.workspaceKeys];
  if (title) {
    extractTickets(title, out, seen);
  }
  return out;
}

export function buildSuggestionDismissKey(
  tabNodeId: string,
  tabUrl: string,
  targetKey: string,
): string {
  const feat = analyzeUrl(tabUrl, () => null, 'dismiss');
  return `${tabNodeId}|${feat.normalizedUrlKey || tabUrl.trim().toLowerCase()}|${targetKey}`;
}

interface FolderProfile {
  nodeId: string;
  title: string;
  workspaceKeys: Set<string>;
  tokens: Set<string>;
}

interface GroupProfile {
  index: number;
  group: GroupNode;
  workspaceKeys: Set<string>;
  workspaceKinds: Set<string>;
  domains: Set<string>;
  tokens: Set<string>;
  folders: FolderProfile[];
}

function keyKind(key: string): string {
  const idx = key.indexOf(':');
  return idx === -1 ? key : key.slice(0, idx);
}

function formatWorkspaceReason(key: string): string {
  if (key.startsWith('repo:')) return `Same repo ${key.slice(5)}`;
  if (key.startsWith('local:')) return `Same local server ${key.slice(6)}`;
  if (key.startsWith('ticket:')) return `Same ticket ${key.slice(7)}`;
  return `Workspace ${key}`;
}

function buildGroupProfiles(
  groups: GroupNode[],
  extractDomain: RegistrableDomainExtractor,
  domainExtractorTag: string,
) {
  const profiles: GroupProfile[] = [];
  const tabIdToGroupIdx = new Map<number, number>();
  const tabIdToFolder = new Map<number, { folderNodeId: string; folderTitle: string }>();
  const wsToGroupIndices = new Map<string, number[]>();
  const domainToGroupIndices = new Map<string, number[]>();
  const tokenToGroupIndices = new Map<string, number[]>();
  const wsKindToGroupIndices = new Map<string, number[]>();

  const pushIdx = (map: Map<string, number[]>, k: string, gIdx: number) => {
    let arr = map.get(k);
    if (!arr) {
      arr = [gIdx];
      map.set(k, arr);
    } else if (arr[arr.length - 1] !== gIdx) {
      arr.push(gIdx);
    }
  };

  for (const group of groups) {
    if (group.shared) continue;
    const gIdx = profiles.length;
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
      pushIdx(tokenToGroupIndices, tok, gIdx);
    }

    const stack: Array<{ node: TreeNode; folder: FolderProfile | null }> = [];
    for (let i = group.children.length - 1; i >= 0; i--) {
      stack.push({ node: group.children[i]!, folder: null });
    }
    while (stack.length > 0) {
      const frame = stack.pop()!;
      const node = frame.node;
      if (node.kind === 'folder') {
        const fp: FolderProfile = {
          nodeId: node.nodeId,
          title: node.title,
          workspaceKeys: new Set(),
          tokens: new Set(tokenizeText(node.title)),
        };
        profile.folders.push(fp);
        for (const tok of fp.tokens) {
          profile.tokens.add(tok);
          pushIdx(tokenToGroupIndices, tok, gIdx);
        }
        for (let i = node.children.length - 1; i >= 0; i--) {
          stack.push({ node: node.children[i]!, folder: fp });
        }
      } else {
        tabIdToGroupIdx.set(node.tabId, gIdx);
        if (frame.folder) {
          tabIdToFolder.set(node.tabId, {
            folderNodeId: frame.folder.nodeId,
            folderTitle: frame.folder.title,
          });
        }
        const feat = analyzeUrl(node.url, extractDomain, domainExtractorTag);
        if (feat.status === 'ready') {
          if (feat.domain) {
            profile.domains.add(feat.domain);
            pushIdx(domainToGroupIndices, feat.domain, gIdx);
          }
          for (let i = 0; i < feat.workspaceKeys.length; i++) {
            const wk = feat.workspaceKeys[i]!;
            profile.workspaceKeys.add(wk);
            pushIdx(wsToGroupIndices, wk, gIdx);
            if (frame.folder) frame.folder.workspaceKeys.add(wk);
          }
          for (let i = 0; i < feat.workspaceKinds.length; i++) {
            const kind = feat.workspaceKinds[i]!;
            profile.workspaceKinds.add(kind);
            pushIdx(wsKindToGroupIndices, kind, gIdx);
          }
          for (let i = 0; i < feat.pathTokens.length; i++) {
            const tok = feat.pathTokens[i]!;
            profile.tokens.add(tok);
            pushIdx(tokenToGroupIndices, tok, gIdx);
            if (frame.folder) frame.folder.tokens.add(tok);
          }
        }
        if (node.title) {
          const titleFeat = getTitleFeature(node.title);
          for (let i = 0; i < titleFeat.ticketKeys.length; i++) {
            const wk = titleFeat.ticketKeys[i]!;
            profile.workspaceKeys.add(wk);
            profile.workspaceKinds.add('ticket');
            pushIdx(wsToGroupIndices, wk, gIdx);
            pushIdx(wsKindToGroupIndices, 'ticket', gIdx);
            if (frame.folder) frame.folder.workspaceKeys.add(wk);
          }
          for (let i = 0; i < titleFeat.tokens.length; i++) {
            const tok = titleFeat.tokens[i]!;
            profile.tokens.add(tok);
            pushIdx(tokenToGroupIndices, tok, gIdx);
            if (frame.folder) frame.folder.tokens.add(tok);
          }
        }
        for (let i = node.children.length - 1; i >= 0; i--) {
          stack.push({ node: node.children[i]!, folder: frame.folder });
        }
      }
    }
    profiles.push(profile);
  }

  return {
    profiles,
    tabIdToGroupIdx,
    tabIdToFolder,
    wsToGroupIndices,
    domainToGroupIndices,
    tokenToGroupIndices,
  };
}

function findBestFolder(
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

export function evaluateWindowSuggestions(
  input: EvaluateWindowSuggestionsInput,
): AssistedSuggestion[] {
  if (input.settings.mode !== 'assisted') return [];
  const {
    window: win,
    settings,
    compiledRules = [],
    extractDomain,
    domainExtractorTag = 'default',
    openerByTabId,
    tabRuntimeById,
    dismissedKeys,
  } = input;

  const indexed = buildGroupProfiles(win.groups, extractDomain, domainExtractorTag);
  const groupByTitleLower = new Map<string, GroupProfile>();
  for (const p of indexed.profiles) {
    const key = p.group.title.trim().toLowerCase();
    if (key && !groupByTitleLower.has(key)) groupByTitleLower.set(key, p);
  }

  const candidateTabs: TabNode[] = [];
  for (const node of win.ungrouped) {
    if (node.kind === 'tab') {
      candidateTabs.push(node);
    }
  }

  const exactRuleHosts = new Map<string, CompiledGroupingRule[]>();
  const wildcardRules: CompiledGroupingRule[] = [];
  if (compiledRules.length > 0) {
    for (let i = 0; i < compiledRules.length; i++) {
      const cr = compiledRules[i]!;
      if (cr.subdomainWildcard) {
        wildcardRules.push(cr);
      } else {
        let arr = exactRuleHosts.get(cr.host);
        if (!arr) {
          arr = [cr];
          exactRuleHosts.set(cr.host, arr);
        } else {
          arr.push(cr);
        }
      }
    }
  }

  const results: AssistedSuggestion[] = [];
  const touched = new Set<number>();

  for (const tab of candidateTabs) {
    if (hasSplitViewTab(tab)) continue;
    const runtime = tabRuntimeById?.get(tab.tabId);
    if (runtime?.status === 'loading' && runtime.pendingUrl) {
      const pendingTrimmed = runtime.pendingUrl.trim();
      if (pendingTrimmed && pendingTrimmed !== tab.url.trim()) continue;
      const pendingFeat = analyzeUrl(pendingTrimmed, extractDomain, domainExtractorTag);
      if (pendingFeat.status === 'deferred-transit') continue;
    }

    const feat = analyzeUrl(tab.url, extractDomain, domainExtractorTag);
    if (feat.status !== 'ready') continue;

    // 1. Explicit compiled rule match takes precedence (host pre-filtered to skip URL reparsing)
    if (compiledRules.length > 0) {
      const exactList = exactRuleHosts.get(feat.hostname);
      const maybeRules =
        exactList && wildcardRules.length === 0
          ? exactList
          : wildcardRules.length > 0
            ? compiledRules
            : undefined;
      const ruleEval = maybeRules ? evaluateUrlAgainstRules(tab.url, maybeRules) : null;
      if (ruleEval && ruleEval.kind === 'match') {
        const rule = ruleEval.rule;
        const targetTitle = rule.groupTitle.trim();
        const existing = groupByTitleLower.get(targetTitle.toLowerCase());
        const targetKey = existing
          ? `grp:${existing.group.nodeId}${rule.folderTitle ? `|${rule.folderTitle.trim().toLowerCase()}` : ''}`
          : `new:${targetTitle.toLowerCase()}${rule.folderTitle ? `|${rule.folderTitle.trim().toLowerCase()}` : ''}`;
        const dismissKey = `${tab.nodeId}|${feat.normalizedUrlKey}|${targetKey}`;
        if (dismissedKeys?.has(dismissKey)) continue;

        let targetFolderNodeId: string | undefined;
        let targetFolderTitle = rule.folderTitle?.trim() || undefined;
        if (existing && targetFolderTitle) {
          const matchedFolder = existing.folders.find(
            (f) => f.title.trim().toLowerCase() === targetFolderTitle!.toLowerCase(),
          );
          if (matchedFolder) {
            targetFolderNodeId = matchedFolder.nodeId;
            targetFolderTitle = matchedFolder.title;
          }
        }
        results.push({
          id: `sug-${win.windowId}-${tab.nodeId}`,
          windowId: win.windowId,
          tabNodeId: tab.nodeId,
          tabId: tab.tabId,
          tabTitle: tab.title,
          tabUrl: tab.url,
          ...(existing ? { targetGroupNodeId: existing.group.nodeId } : {}),
          targetGroupTitle: existing ? existing.group.title || targetTitle : targetTitle,
          targetGroupColor: existing ? existing.group.color : rule.color,
          ...(targetFolderNodeId ? { targetFolderNodeId } : {}),
          ...(targetFolderTitle ? { targetFolderTitle } : {}),
          score: 95,
          runnerUpScore: 0,
          margin: 95,
          band: 'rule-match',
          reasons: [`Rule match: ${rule.pattern}`],
          signals: [{ id: 'rule', label: 'Explicit Rule', points: 95, max: 95 }],
          dismissKey,
        });
        continue;
      }
    }

    if (indexed.profiles.length === 0) continue;

    // 2. Gather candidate groups via inverted indices (O(1) retrieval for 500-tab speed)
    const titleFeat = tab.title ? getTitleFeature(tab.title) : null;
    const candidateWs =
      titleFeat && titleFeat.ticketKeys.length > 0
        ? [...feat.workspaceKeys, ...titleFeat.ticketKeys]
        : feat.workspaceKeys;
    const candidateTokens =
      !titleFeat || titleFeat.tokens.length === 0
        ? feat.pathTokens
        : feat.pathTokens.length === 0
          ? titleFeat.tokens
          : [...new Set([...titleFeat.tokens, ...feat.pathTokens])];

    const openerTabId = openerByTabId?.get(tab.tabId);
    const openerGroupIdx =
      openerTabId !== undefined ? indexed.tabIdToGroupIdx.get(openerTabId) : undefined;

    touched.clear();
    if (openerGroupIdx !== undefined) touched.add(openerGroupIdx);
    for (const wk of candidateWs) {
      const list = indexed.wsToGroupIndices.get(wk);
      if (list) for (let i = 0; i < list.length; i++) touched.add(list[i]!);
    }
    if (feat.domain && !feat.isMultiPurposeDomain) {
      const list = indexed.domainToGroupIndices.get(feat.domain);
      if (list) for (let i = 0; i < list.length; i++) touched.add(list[i]!);
    }
    for (let i = 0; i < candidateTokens.length && i < 8; i++) {
      const list = indexed.tokenToGroupIndices.get(candidateTokens[i]!);
      if (list && list.length <= 6) {
        for (let j = 0; j < list.length; j++) touched.add(list[j]!);
      }
    }
    if (touched.size === 0) continue;

    let bestIdx = -1;
    let bestScore = -1;
    let runnerScore = 0;
    let bestWsPts = 0;
    let bestWsKey: string | undefined;
    let bestOpenerPts = 0;
    let bestDomainPts = 0;
    let bestLexPts = 0;
    let bestConflictPts = 0;

    for (const gIdx of touched) {
      const profile = indexed.profiles[gIdx]!;
      let matchedWs: string | undefined;
      for (const wk of candidateWs) {
        if (profile.workspaceKeys.has(wk)) {
          matchedWs = wk;
          break;
        }
      }
      const wsPts = matchedWs ? 35 : 0;
      const openerPts = openerGroupIdx === gIdx ? 25 : 0;
      const domainPts =
        matchedWs !== undefined ||
        (feat.domain !== null && !feat.isMultiPurposeDomain && profile.domains.has(feat.domain))
          ? 15
          : 0;

      let lexOverlap = 0;
      for (let i = 0; i < candidateTokens.length; i++) {
        if (profile.tokens.has(candidateTokens[i]!)) lexOverlap += 1;
      }
      const lexPts = lexOverlap > 0 ? Math.min(15, lexOverlap * 5) : 0;

      let conflictPts = 0;
      if (!matchedWs) {
        for (let i = 0; i < feat.workspaceKinds.length; i++) {
          if (profile.workspaceKinds.has(feat.workspaceKinds[i]!)) {
            conflictPts = -25;
            break;
          }
        }
        if (conflictPts === 0 && titleFeat && titleFeat.ticketKeys.length > 0 && profile.workspaceKinds.has('ticket')) {
          conflictPts = -25;
        }
      }

      const rawScore = wsPts + openerPts + domainPts + lexPts + conflictPts;
      const net = rawScore < 0 ? 0 : rawScore > 100 ? 100 : rawScore;
      if (net > bestScore || (net === bestScore && gIdx < bestIdx)) {
        if (bestScore > 0) runnerScore = bestScore;
        bestScore = net;
        bestIdx = gIdx;
        bestWsPts = wsPts;
        bestWsKey = matchedWs;
        bestOpenerPts = openerPts;
        bestDomainPts = domainPts;
        bestLexPts = lexPts;
        bestConflictPts = conflictPts;
      } else if (net > runnerScore) {
        runnerScore = net;
      }
    }

    if (bestIdx === -1 || bestScore < settings.suggestThreshold) continue;
    const bestProfile = indexed.profiles[bestIdx]!;
    const targetKey = `grp:${bestProfile.group.nodeId}`;
    const dismissKey = `${tab.nodeId}|${feat.normalizedUrlKey}|${targetKey}`;
    if (dismissedKeys?.has(dismissKey)) continue;

    const margin = bestScore - runnerScore;
    const band =
      bestScore >= settings.autoThreshold && margin >= settings.minMargin
        ? 'would-auto'
        : 'suggest';

    const signals: DecisionSignalContribution[] = [];
    const reasons: string[] = [];
    if (bestWsPts > 0 && bestWsKey) {
      signals.push({ id: 'workspace', label: 'Structured Workspace', points: bestWsPts, max: 35 });
      reasons.push(formatWorkspaceReason(bestWsKey));
    }
    if (bestOpenerPts > 0) {
      signals.push({ id: 'opener', label: 'Opener Lineage', points: bestOpenerPts, max: 25 });
      reasons.push('Opened from tab in group');
    }
    if (bestDomainPts > 0 && feat.domain) {
      signals.push({ id: 'domain', label: 'eTLD+1 Domain', points: bestDomainPts, max: 15 });
      reasons.push(`Domain ${feat.domain}`);
    }
    if (bestLexPts > 0) {
      signals.push({ id: 'lexical', label: 'Path / Title Lexical', points: bestLexPts, max: 15 });
      reasons.push('Title/path keyword match');
    }
    if (bestConflictPts < 0) {
      signals.push({ id: 'conflict', label: 'Conflicting Workspace', points: bestConflictPts, max: 25 });
    }

    const openerFolder =
      openerGroupIdx === bestIdx && openerTabId !== undefined
        ? indexed.tabIdToFolder.get(openerTabId)
        : undefined;
    const folder = findBestFolder(bestProfile, candidateWs, candidateTokens, openerFolder);

    results.push({
      id: `sug-${win.windowId}-${tab.nodeId}`,
      windowId: win.windowId,
      tabNodeId: tab.nodeId,
      tabId: tab.tabId,
      tabTitle: tab.title,
      tabUrl: tab.url,
      targetGroupNodeId: bestProfile.group.nodeId,
      targetGroupTitle: bestProfile.group.title || 'Untitled group',
      targetGroupColor: bestProfile.group.color,
      ...(folder ? { targetFolderNodeId: folder.folderNodeId, targetFolderTitle: folder.folderTitle } : {}),
      score: bestScore,
      runnerUpScore: runnerScore,
      margin,
      band,
      reasons,
      signals,
      dismissKey,
    });
  }

  results.sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    if (a.margin !== b.margin) return b.margin - a.margin;
    return a.tabNodeId.localeCompare(b.tabNodeId);
  });

  return results.length > MAX_WINDOW_SUGGESTIONS
    ? results.slice(0, MAX_WINDOW_SUGGESTIONS)
    : results;
}
