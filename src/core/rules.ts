import type { GroupingRule } from './types';

export const MAX_RULE_PATTERN_LENGTH = 512;
export const MAX_GLOB_WILDCARDS = 8;

export const TRANSIT_HOSTS = [
  'accounts.google.com',
  'login.microsoftonline.com',
  'auth0.com',
  'okta.com',
] as const;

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

export type DomainValidationResult =
  | { ok: true; hostname: string; domain: string; isPrivate: boolean }
  | { ok: false; message: string };

export type DomainValidator = (hostname: string) => DomainValidationResult;

export type RuleTargetParseResult =
  | { ok: true; groupTitle: string; folderTitle?: string }
  | { ok: false; message: string };

export interface CompiledGroupingRule {
  rule: GroupingRule;
  normalizedPattern: string;
  host: string;
  port?: string;
  subdomainWildcard: boolean;
  pathPattern: string;
  basePath: string;
  specificity: number;
}

export type CompileRuleResult =
  | { ok: true; compiled: CompiledGroupingRule }
  | { ok: false; message: string };

export interface RuleDiagnostic {
  kind: 'ok' | 'duplicate' | 'shadowed' | 'disabled' | 'invalid';
  byIndex?: number;
  byRuleId?: string;
  message: string;
}

export type RuleEvaluationResult =
  | { kind: 'match'; rule: GroupingRule; compiled: CompiledGroupingRule }
  | { kind: 'excluded'; reason: 'protected_scheme' | 'transit_host' | 'invalid_url' }
  | { kind: 'no_match' };

export function parseRuleTargetInput(raw: string): RuleTargetParseResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, message: 'Target group title is required.' };
  }
  const sepMatch = /[›>/]/.exec(trimmed);
  if (!sepMatch) {
    return { ok: true, groupTitle: trimmed };
  }
  const idx = sepMatch.index;
  const groupTitle = trimmed.slice(0, idx).trim();
  const folderTitle = trimmed.slice(idx + 1).trim();
  if (!groupTitle) {
    return { ok: false, message: 'Target group title before separator is required.' };
  }
  if (!folderTitle) {
    return { ok: false, message: 'Folder title after separator cannot be empty.' };
  }
  return { ok: true, groupTitle, folderTitle };
}

/**
 * Iterative two-pointer linear glob matcher supporting `*` only (zero regex backtracking).
 */
export function matchBoundedGlob(pattern: string, text: string): boolean {
  let p = 0;
  let t = 0;
  let starIdx = -1;
  let matchIdx = 0;

  while (t < text.length) {
    if (p < pattern.length && pattern[p] === text[t]) {
      p += 1;
      t += 1;
    } else if (p < pattern.length && pattern[p] === '*') {
      starIdx = p;
      matchIdx = t;
      p += 1;
    } else if (starIdx !== -1) {
      p = starIdx + 1;
      matchIdx += 1;
      t = matchIdx;
    } else {
      return false;
    }
  }

  while (p < pattern.length && pattern[p] === '*') {
    p += 1;
  }
  return p === pattern.length;
}

function isHostAllowedCharacters(host: string): boolean {
  if (!host || host.length > 253) return false;
  if (/\s/.test(host) || host.includes('*')) return false;
  return /^[a-z0-9.-]+$/i.test(host);
}

function splitHostAndPort(authority: string): { host: string; port?: string } | null {
  if (!authority) return null;
  const colonIdx = authority.lastIndexOf(':');
  if (colonIdx === -1) {
    return { host: authority.toLowerCase() };
  }
  const host = authority.slice(0, colonIdx).toLowerCase();
  const port = authority.slice(colonIdx + 1);
  if (!/^\d{1,5}$/.test(port)) return null;
  const portNum = Number(port);
  if (portNum < 1 || portNum > 65535) return null;
  return { host, port };
}

function isTransitHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return TRANSIT_HOSTS.some((h) => lower === h || lower.endsWith(`.${h}`));
}

export function normalizeUrlForRuleMatch(rawUrl: string):
  | { ok: true; protocol: string; hostname: string; port: string; pathname: string }
  | { ok: false; reason: 'protected_scheme' | 'transit_host' | 'invalid_url' } {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { ok: false, reason: 'invalid_url' };

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }

  const protocol = parsed.protocol.toLowerCase();
  if (PROTECTED_SCHEMES.has(protocol) || (protocol !== 'http:' && protocol !== 'https:')) {
    return { ok: false, reason: 'protected_scheme' };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname) return { ok: false, reason: 'invalid_url' };
  if (isTransitHost(hostname)) {
    return { ok: false, reason: 'transit_host' };
  }

  const pathname = (parsed.pathname || '/').replace(/\/+$/, '') || '/';
  return {
    ok: true,
    protocol,
    hostname,
    port: parsed.port,
    pathname: pathname.toLowerCase(),
  };
}

export function compileGroupingRule(
  rule: GroupingRule,
  domainValidator?: DomainValidator,
): CompileRuleResult {
  const raw = rule.pattern.trim();
  if (!raw) {
    return { ok: false, message: 'Rule pattern cannot be empty.' };
  }
  if (raw.length > MAX_RULE_PATTERN_LENGTH) {
    return { ok: false, message: `Rule pattern exceeds ${MAX_RULE_PATTERN_LENGTH} characters.` };
  }

  const wildcardCount = (raw.match(/\*/g) ?? []).length;
  if (wildcardCount > MAX_GLOB_WILDCARDS) {
    return { ok: false, message: `Rule pattern supports at most ${MAX_GLOB_WILDCARDS} wildcards (*).` };
  }

  const withoutScheme = raw.replace(/^https?:\/\//i, '');
  if (!withoutScheme || /^[a-z][a-z0-9+.-]*:/i.test(withoutScheme.replace(/:\d+(?=\/|$)/, ''))) {
    return { ok: false, message: 'Only http/https host patterns are supported.' };
  }
  if (withoutScheme.includes('?') || withoutScheme.includes('#')) {
    return {
      ok: false,
      message: 'Query strings (?) and hash fragments (#) are not supported in host/path rules.',
    };
  }

  const slashIdx = withoutScheme.indexOf('/');
  const rawAuthority = (slashIdx === -1 ? withoutScheme : withoutScheme.slice(0, slashIdx)).trim();
  let rawPath =
    slashIdx === -1 || slashIdx === withoutScheme.length - 1
      ? '/*'
      : withoutScheme.slice(slashIdx).trim();

  if (!rawAuthority) {
    return { ok: false, message: 'Rule pattern must include a hostname.' };
  }

  let subdomainWildcard = false;
  let authorityBody = rawAuthority;
  if (authorityBody.startsWith('*.')) {
    subdomainWildcard = true;
    authorityBody = authorityBody.slice(2);
  }

  const hostPort = splitHostAndPort(authorityBody);
  if (!hostPort || !isHostAllowedCharacters(hostPort.host)) {
    return { ok: false, message: `Invalid hostname "${rawAuthority}".` };
  }

  if (domainValidator) {
    const check = domainValidator(hostPort.host);
    if (!check.ok) {
      return { ok: false, message: check.message };
    }
  }

  if (!rawPath.startsWith('/')) rawPath = `/${rawPath}`;
  rawPath = rawPath.replace(/\*+/g, '*').toLowerCase();
  if (rawPath.length > 1 && rawPath.endsWith('/') && !rawPath.endsWith('/*')) {
    rawPath = rawPath.slice(0, -1);
  }

  const basePath = rawPath.endsWith('/*')
    ? rawPath.slice(0, -2)
    : rawPath === '/*' || rawPath === '/'
      ? ''
      : rawPath;

  const nonWildcardPath = rawPath.replace(/\*/g, '').replace(/\/+$/, '');
  const pathSegments = nonWildcardPath.split('/').filter(Boolean).length;
  const exactPathBonus = !rawPath.includes('*') ? 25 : 0;
  const specificity =
    (subdomainWildcard ? 100 : 200) +
    (hostPort.port ? 40 : 0) +
    pathSegments * 15 +
    nonWildcardPath.length +
    exactPathBonus;

  const normalizedPattern = `${subdomainWildcard ? '*.' : ''}${hostPort.host}${
    hostPort.port ? `:${hostPort.port}` : ''
  }${rawPath}`;

  return {
    ok: true,
    compiled: {
      rule,
      normalizedPattern,
      host: hostPort.host,
      ...(hostPort.port ? { port: hostPort.port } : {}),
      subdomainWildcard,
      pathPattern: rawPath,
      basePath,
      specificity,
    },
  };
}

export function compileGroupingRules(
  rules: GroupingRule[],
  domainValidator?: DomainValidator,
): CompiledGroupingRule[] {
  const compiled: CompiledGroupingRule[] = [];
  for (const rule of rules) {
    if (!rule.enabled) continue;
    const res = compileGroupingRule(rule, domainValidator);
    if (res.ok) compiled.push(res.compiled);
  }
  compiled.sort((a, b) => {
    if (a.rule.priority !== b.rule.priority) return a.rule.priority - b.rule.priority;
    if (a.specificity !== b.specificity) return b.specificity - a.specificity;
    return a.rule.id.localeCompare(b.rule.id);
  });
  return compiled;
}

function hostMatches(compiled: CompiledGroupingRule, hostname: string, port: string): boolean {
  if (compiled.port !== undefined && compiled.port !== port) {
    return false;
  }
  if (hostname === compiled.host) {
    return true;
  }
  return compiled.subdomainWildcard && hostname.endsWith(`.${compiled.host}`);
}

function pathMatches(compiled: CompiledGroupingRule, pathname: string): boolean {
  if (compiled.pathPattern === '/*' || compiled.pathPattern === '/') {
    return true;
  }
  if (compiled.pathPattern.endsWith('/*')) {
    const base = compiled.basePath;
    if (base && !base.includes('*')) {
      return pathname === base || pathname.startsWith(`${base}/`);
    }
    if (base && matchBoundedGlob(base, pathname)) {
      return true;
    }
    return matchBoundedGlob(compiled.pathPattern, pathname);
  }
  return matchBoundedGlob(compiled.pathPattern, pathname);
}

export function evaluateUrlAgainstRules(
  rawUrl: string,
  compiledRules: CompiledGroupingRule[],
): RuleEvaluationResult {
  const normalized = normalizeUrlForRuleMatch(rawUrl);
  if (!normalized.ok) {
    return { kind: 'excluded', reason: normalized.reason };
  }
  for (const compiled of compiledRules) {
    if (
      hostMatches(compiled, normalized.hostname, normalized.port) &&
      pathMatches(compiled, normalized.pathname)
    ) {
      return { kind: 'match', rule: compiled.rule, compiled };
    }
  }
  return { kind: 'no_match' };
}

function hostSubsumes(earlier: CompiledGroupingRule, later: CompiledGroupingRule): boolean {
  if (earlier.port !== undefined && earlier.port !== later.port) {
    return false;
  }
  if (earlier.host === later.host) {
    return earlier.subdomainWildcard || !later.subdomainWildcard;
  }
  return earlier.subdomainWildcard && later.host.endsWith(`.${earlier.host}`);
}

function pathSubsumes(earlier: CompiledGroupingRule, later: CompiledGroupingRule): boolean {
  if (earlier.pathPattern === '/*' || earlier.pathPattern === '/') {
    return true;
  }
  if (earlier.pathPattern === later.pathPattern) {
    return true;
  }
  if (earlier.pathPattern.endsWith('/*') && earlier.basePath && !earlier.basePath.includes('*')) {
    return later.basePath === earlier.basePath || later.basePath.startsWith(`${earlier.basePath}/`);
  }
  if (!earlier.pathPattern.includes('*') && !later.basePath.includes('*')) {
    return false;
  }
  return false;
}

export function sortGroupingRules(
  rules: GroupingRule[],
  domainValidator?: DomainValidator,
): GroupingRule[] {
  const withSpec = rules.map((rule) => {
    const res = compileGroupingRule(rule, domainValidator);
    return { rule, spec: res.ok ? res.compiled.specificity : 0 };
  });
  withSpec.sort((a, b) => {
    if (a.rule.priority !== b.rule.priority) return a.rule.priority - b.rule.priority;
    if (a.spec !== b.spec) return b.spec - a.spec;
    return a.rule.id.localeCompare(b.rule.id);
  });
  return withSpec.map((x) => x.rule);
}

export function analyzeRuleDiagnostics(
  rules: GroupingRule[],
  domainValidator?: DomainValidator,
): Map<string, RuleDiagnostic> {
  const result = new Map<string, RuleDiagnostic>();
  const ordered = sortGroupingRules(rules, domainValidator);
  const compiledList: Array<{
    rule: GroupingRule;
    compiled: CompiledGroupingRule;
    displayIndex: number;
  }> = [];

  for (let i = 0; i < ordered.length; i += 1) {
    const rule = ordered[i]!;
    const res = compileGroupingRule(rule, domainValidator);
    if (!res.ok) {
      result.set(rule.id, { kind: 'invalid', message: res.message });
      continue;
    }
    if (!rule.enabled) {
      result.set(rule.id, { kind: 'disabled', message: 'Disabled' });
      continue;
    }
    compiledList.push({ rule, compiled: res.compiled, displayIndex: i + 1 });
  }

  for (let i = 0; i < compiledList.length; i += 1) {
    const cur = compiledList[i]!;
    let diag: RuleDiagnostic = {
      kind: 'ok',
      message: `Specificity ${cur.compiled.specificity}`,
    };
    for (let j = 0; j < i; j += 1) {
      const earlier = compiledList[j]!;
      if (earlier.compiled.normalizedPattern === cur.compiled.normalizedPattern) {
        diag = {
          kind: 'duplicate',
          byIndex: earlier.displayIndex,
          byRuleId: earlier.rule.id,
          message: `Duplicate of #${earlier.displayIndex}`,
        };
        break;
      }
      if (hostSubsumes(earlier.compiled, cur.compiled) && pathSubsumes(earlier.compiled, cur.compiled)) {
        diag = {
          kind: 'shadowed',
          byIndex: earlier.displayIndex,
          byRuleId: earlier.rule.id,
          message: `Shadowed by #${earlier.displayIndex}`,
        };
        break;
      }
    }
    result.set(cur.rule.id, diag);
  }

  return result;
}
