import { isProtectedOrNonHttpProtocol } from '../url-policy';
import type {
  CachedTitleFeature,
  CachedUrlFeature,
  RegistrableDomainExtractor,
} from './types';
import {
  DOCS_GOOGLE_PATH_STOPWORDS,
  extractTickets,
  GIT_HOSTS,
  GIT_PATH_STOPWORDS,
  GIT_RESERVED_SEGMENTS,
  GITLAB_EXTRA_PATH_STOPWORDS,
  isTransitHost,
  isTransitPathOrQuery,
  keyKind,
  MULTI_PURPOSE_DOMAINS,
  STOPWORDS,
  stripExtractedTickets,
  TICKET_PATH_STOPWORDS,
} from './url-classes';

const MAX_URL_CACHE = 2_048;
const MAX_TITLE_CACHE = 2_048;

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

function cacheSet<K, V>(cache: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (cache.size >= maxSize) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

function makeNonReadyUrlFeature(
  status: 'excluded' | 'deferred-transit',
  reason: string,
  normalizedUrlKey: string,
  hostname = '',
  port = '',
): CachedUrlFeature {
  return {
    status,
    reason,
    normalizedUrlKey,
    hostname,
    port,
    domain: null,
    isMultiPurposeDomain: false,
    workspaceKeys: [],
    workspaceKinds: [],
    pathTokens: [],
  };
}

function isIgnoredToken(part: string): boolean {
  if (part.length < 3 || STOPWORDS.has(part)) return true;
  return part.charCodeAt(0) >= 48 && part.charCodeAt(0) <= 57 && /^\d+$/.test(part);
}

export function getTitleFeature(raw: string): CachedTitleFeature {
  const cached = titleFeatureCache.get(raw);
  if (cached) return cached;
  const ticketKeys: string[] = [];
  let lexicalSource = raw;
  if (raw.includes('-')) {
    extractTickets(raw, ticketKeys, new Set<string>());
    if (ticketKeys.length > 0) {
      lexicalSource = stripExtractedTickets(raw);
    }
  }
  const parts = lexicalSource.toLowerCase().split(/[^a-z0-9]+/);
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (isIgnoredToken(part) || seen.has(part)) continue;
    seen.add(part);
    tokens.push(part);
  }
  const feat: CachedTitleFeature = { tokens, ticketKeys };
  cacheSet(titleFeatureCache, raw, feat, MAX_TITLE_CACHE);
  return feat;
}

export function tokenizeText(raw: string): string[] {
  return getTitleFeature(raw).tokens;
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

function isPathStopword(
  tok: string,
  bareHost: string,
  isGitHost: boolean,
  hasTicketWs: boolean,
): boolean {
  if (isGitHost && GIT_PATH_STOPWORDS.has(tok)) return true;
  if (bareHost === 'gitlab.com' && GITLAB_EXTRA_PATH_STOPWORDS.has(tok)) return true;
  if (bareHost === 'docs.google.com' && DOCS_GOOGLE_PATH_STOPWORDS.has(tok)) return true;
  return hasTicketWs && TICKET_PATH_STOPWORDS.has(tok);
}

function extractPathTokens(
  parsed: URL,
  hostname: string,
  workspaceKeys: readonly string[],
): string[] {
  const segs = parsed.pathname.split('/').filter(Boolean);
  const bareHost = hostname.startsWith('www.') ? hostname.slice(4) : hostname;
  const isGitHost = GIT_HOSTS.has(bareHost);
  const hasRepoWs = workspaceKeys.some((k) => k.startsWith('repo:'));
  const hasTicketWs = workspaceKeys.some((k) => k.startsWith('ticket:'));
  let remaining = segs;
  if (isGitHost && hasRepoWs) {
    remaining = segs.slice(2);
  } else if (bareHost === 'linear.app' && segs[1]?.toLowerCase() === 'issue' && hasTicketWs) {
    remaining = segs.slice(2);
  }
  if (remaining.length === 0) return [];
  const rawRemaining = remaining.join('/');
  const cleaned = rawRemaining.includes('-') ? stripExtractedTickets(rawRemaining) : rawRemaining;
  return tokenizeText(cleaned).filter((tok) => !isPathStopword(tok, bareHost, isGitHost, hasTicketWs));
}

function buildReadyUrlFeature(
  parsed: URL,
  hostname: string,
  normalizedUrlKey: string,
  extractDomain: RegistrableDomainExtractor,
): CachedUrlFeature {
  const domain = extractDomain(hostname);
  const isMultiPurposeDomain =
    MULTI_PURPOSE_DOMAINS.has(hostname) || (domain !== null && MULTI_PURPOSE_DOMAINS.has(domain));
  const workspaceKeys = extractUrlWorkspaceKeys(parsed, hostname);
  const workspaceKinds: string[] = [];
  for (let i = 0; i < workspaceKeys.length; i++) {
    const kind = keyKind(workspaceKeys[i]!);
    if (!workspaceKinds.includes(kind)) workspaceKinds.push(kind);
  }
  return {
    status: 'ready',
    normalizedUrlKey,
    hostname,
    port: parsed.port,
    domain,
    isMultiPurposeDomain,
    workspaceKeys,
    workspaceKinds,
    pathTokens: extractPathTokens(parsed, hostname, workspaceKeys),
  };
}

export function analyzeUrl(
  rawUrl: string,
  extractDomain: RegistrableDomainExtractor,
  domainExtractorTag: string,
): CachedUrlFeature {
  const urlCache = getUrlCache(domainExtractorTag);
  const cached = urlCache.get(rawUrl);
  if (cached) return cached;

  const trimmed = rawUrl.trim();
  let res: CachedUrlFeature;
  if (!trimmed) {
    res = makeNonReadyUrlFeature('excluded', 'empty_url', '');
  } else {
    let parsed: URL | null = null;
    try {
      parsed = new URL(trimmed);
    } catch {
      parsed = null;
    }
    if (!parsed) {
      res = makeNonReadyUrlFeature('excluded', 'invalid_url', trimmed.toLowerCase());
    } else if (isProtectedOrNonHttpProtocol(parsed.protocol.toLowerCase())) {
      res = makeNonReadyUrlFeature('excluded', 'protected_scheme', trimmed.toLowerCase());
    } else {
      const protocol = parsed.protocol.toLowerCase();
      const hostname = parsed.hostname.toLowerCase();
      const normalizedUrlKey = `${protocol}//${hostname}${parsed.port ? `:${parsed.port}` : ''}${parsed.pathname.replace(/\/+$/, '').toLowerCase() || '/'}`;
      res =
        isTransitHost(hostname) || isTransitPathOrQuery(parsed)
          ? makeNonReadyUrlFeature(
              'deferred-transit',
              'oauth_sso_redirect',
              normalizedUrlKey,
              hostname,
              parsed.port,
            )
          : buildReadyUrlFeature(parsed, hostname, normalizedUrlKey, extractDomain);
    }
  }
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
