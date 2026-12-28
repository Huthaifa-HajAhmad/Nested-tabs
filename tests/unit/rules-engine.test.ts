import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { validateDomainWithTldts } from '../../src/background/tldts-parser';
import {
  analyzeRuleDiagnostics,
  compileGroupingRule,
  compileGroupingRules,
  evaluateUrlAgainstRules,
  matchBoundedGlob,
  parseRuleTargetInput,
  sortGroupingRules,
} from '../../src/core/rules';
import type { GroupingRule } from '../../src/core/types';

function makeRule(overrides: Partial<GroupingRule> & Pick<GroupingRule, 'id' | 'pattern' | 'groupTitle'>): GroupingRule {
  return {
    color: 'blue',
    priority: 1,
    enabled: true,
    ...overrides,
  };
}

describe('tldts domain validation (worker-isolated)', () => {
  it('accepts valid domains, private suffixes with label, localhost, and IPs', () => {
    expect(validateDomainWithTldts('github.com').ok).toBe(true);
    expect(validateDomainWithTldts('sub.pubmed.ncbi.nlm.nih.gov').ok).toBe(true);
    const ghPages = validateDomainWithTldts('acme.github.io');
    expect(ghPages.ok).toBe(true);
    if (ghPages.ok) {
      expect(ghPages.isPrivate).toBe(true);
      expect(ghPages.domain).toBe('acme.github.io');
    }
    expect(validateDomainWithTldts('my-app.vercel.app').ok).toBe(true);
    expect(validateDomainWithTldts('localhost').ok).toBe(true);
    expect(validateDomainWithTldts('127.0.0.1').ok).toBe(true);
  });

  it('rejects bare public/private suffixes, embedded wildcards, and invalid hostnames', () => {
    expect(validateDomainWithTldts('com').ok).toBe(false);
    expect(validateDomainWithTldts('co.uk').ok).toBe(false);
    expect(validateDomainWithTldts('github.io').ok).toBe(false);
    expect(validateDomainWithTldts('vercel.app').ok).toBe(false);
    expect(validateDomainWithTldts('foo.*.com').ok).toBe(false);
    expect(validateDomainWithTldts('').ok).toBe(false);
    expect(validateDomainWithTldts('not a host').ok).toBe(false);
  });
});

describe('Compiled grouping rule engine', () => {
  it('parses Group › Folder target inputs', () => {
    expect(parseRuleTargetInput('Development › PR #42')).toEqual({
      ok: true,
      groupTitle: 'Development',
      folderTitle: 'PR #42',
    });
    expect(parseRuleTargetInput('Development > PR #42')).toEqual({
      ok: true,
      groupTitle: 'Development',
      folderTitle: 'PR #42',
    });
    expect(parseRuleTargetInput('Development / PR #42')).toEqual({
      ok: true,
      groupTitle: 'Development',
      folderTitle: 'PR #42',
    });
    expect(parseRuleTargetInput('Research')).toEqual({
      ok: true,
      groupTitle: 'Research',
    });
    expect(parseRuleTargetInput('').ok).toBe(false);
    expect(parseRuleTargetInput(' › Sub').ok).toBe(false);
  });

  it('matches bounded globs safely in linear time without backtracking', () => {
    expect(matchBoundedGlob('docs/*/v*/*', 'docs/api/v2/spec')).toBe(true);
    expect(matchBoundedGlob('docs/*/v*', 'docs/api/v2/spec')).toBe(true);
    expect(matchBoundedGlob('a*b*c', 'axbyc')).toBe(true);
    expect(matchBoundedGlob('a*b*c', 'axbycz')).toBe(false);
    expect(matchBoundedGlob('a*b*c', 'axbyd')).toBe(false);

    // Adversarial long string with repeated wildcard runs must stay fast & deterministic
    fc.assert(
      fc.property(
        fc.string({ minLength: 0, maxLength: 60 }),
        fc.array(fc.constantFrom('a', 'b', '/', '-'), { minLength: 0, maxLength: 8 }),
        (text, chunks) => {
          const pattern = chunks.join('*');
          const res = matchBoundedGlob(pattern, text);
          expect(typeof res).toBe('boolean');
        },
      ),
      { numRuns: 150 },
    );
  });

  it('compiles and sorts deterministically by priority ASC, specificity DESC, id ASC', () => {
    const rBroad = makeRule({ id: 'r-broad', pattern: 'github.com/acme/*', groupTitle: 'Dev', priority: 1 });
    const rNarrow = makeRule({
      id: 'r-narrow',
      pattern: 'github.com/acme/nested-tabs/*',
      groupTitle: 'Dev',
      folderTitle: 'Nested Tabs',
      priority: 1,
    });
    const rLater = makeRule({
      id: 'r-later',
      pattern: 'github.com/acme/nested-tabs/issues/*',
      groupTitle: 'Issues',
      priority: 2,
    });
    const compiled = compileGroupingRules([rLater, rBroad, rNarrow]);
    expect(compiled.map((c) => c.rule.id)).toEqual(['r-narrow', 'r-broad', 'r-later']);

    // Shuffling must never alter compiled order
    const compiled2 = compileGroupingRules([rBroad, rLater, rNarrow]);
    expect(compiled2.map((c) => c.rule.id)).toEqual(['r-narrow', 'r-broad', 'r-later']);
  });

  it('handles path boundary, subdomain suffix, and port matching accurately', () => {
    const repoRule = compileGroupingRule(
      makeRule({ id: 'r1', pattern: 'github.com/acme/repo/*', groupTitle: 'Repo' }),
    );
    expect(repoRule.ok).toBe(true);
    const pubmedRule = compileGroupingRule(
      makeRule({ id: 'r2', pattern: '*.pubmed.ncbi.nlm.nih.gov/*', groupTitle: 'Research' }),
    );
    expect(pubmedRule.ok).toBe(true);
    const portRule = compileGroupingRule(
      makeRule({ id: 'r3', pattern: 'localhost:5173/*', groupTitle: 'Local Dev' }),
    );
    expect(portRule.ok).toBe(true);

    const rules = [repoRule, pubmedRule, portRule].flatMap((r) => (r.ok ? [r.compiled] : []));

    expect(evaluateUrlAgainstRules('https://github.com/acme/repo', rules)).toMatchObject({
      kind: 'match',
      rule: { id: 'r1' },
    });
    expect(evaluateUrlAgainstRules('https://github.com/acme/repo/issues/51', rules)).toMatchObject({
      kind: 'match',
      rule: { id: 'r1' },
    });
    expect(evaluateUrlAgainstRules('https://github.com/acme/repository', rules).kind).toBe('no_match');

    expect(evaluateUrlAgainstRules('https://pubmed.ncbi.nlm.nih.gov/123', rules)).toMatchObject({
      kind: 'match',
      rule: { id: 'r2' },
    });
    expect(evaluateUrlAgainstRules('https://eutils.pubmed.ncbi.nlm.nih.gov/entrez', rules)).toMatchObject({
      kind: 'match',
      rule: { id: 'r2' },
    });

    expect(evaluateUrlAgainstRules('http://localhost:5173/popup.html', rules)).toMatchObject({
      kind: 'match',
      rule: { id: 'r3' },
    });
    expect(evaluateUrlAgainstRules('http://localhost:3000/popup.html', rules).kind).toBe('no_match');
  });

  it('detects duplicate and shadowed rules without false positives on ordered fallbacks', () => {
    const shadowedRules = [
      makeRule({ id: 'r1', pattern: 'github.com/acme/*', groupTitle: 'Org', priority: 1 }),
      makeRule({ id: 'r2', pattern: 'github.com/acme/nested-tabs/*', groupTitle: 'Repo', priority: 2 }),
      makeRule({ id: 'r3', pattern: 'github.com/acme/*', groupTitle: 'Dup', priority: 3 }),
    ];
    const diags = analyzeRuleDiagnostics(shadowedRules);
    expect(diags.get('r2')?.kind).toBe('shadowed');
    expect(diags.get('r2')?.byIndex).toBe(1);
    expect(diags.get('r3')?.kind).toBe('duplicate');
    expect(diags.get('r3')?.byIndex).toBe(1);

    const orderedRules = [
      makeRule({ id: 'r-narrow', pattern: 'github.com/acme/nested-tabs/*', groupTitle: 'Repo', priority: 1 }),
      makeRule({ id: 'r-broad', pattern: 'github.com/acme/*', groupTitle: 'Org', priority: 2 }),
    ];
    const okDiags = analyzeRuleDiagnostics(orderedRules);
    expect(okDiags.get('r-narrow')?.kind).toBe('ok');
    expect(okDiags.get('r-broad')?.kind).toBe('ok');
  });

  it('excludes protected browser schemes and OAuth/SSO transit hosts', () => {
    const compiled = compileGroupingRules([
      makeRule({ id: 'r1', pattern: 'accounts.google.com/*', groupTitle: 'Google' }),
      makeRule({ id: 'r2', pattern: '*.okta.com/*', groupTitle: 'Okta' }),
    ]);

    expect(evaluateUrlAgainstRules('chrome://settings', compiled)).toEqual({
      kind: 'excluded',
      reason: 'protected_scheme',
    });
    expect(evaluateUrlAgainstRules('chrome-extension://abc/popup.html', compiled)).toEqual({
      kind: 'excluded',
      reason: 'protected_scheme',
    });
    expect(evaluateUrlAgainstRules('about:blank', compiled)).toEqual({
      kind: 'excluded',
      reason: 'protected_scheme',
    });
    expect(evaluateUrlAgainstRules('data:text/html,hi', compiled)).toEqual({
      kind: 'excluded',
      reason: 'protected_scheme',
    });
    expect(evaluateUrlAgainstRules('file:///tmp/a.html', compiled)).toEqual({
      kind: 'excluded',
      reason: 'protected_scheme',
    });
    expect(evaluateUrlAgainstRules('https://accounts.google.com/o/oauth2/v2/auth', compiled)).toEqual({
      kind: 'excluded',
      reason: 'transit_host',
    });
    expect(evaluateUrlAgainstRules('https://login.microsoftonline.com/common', compiled)).toEqual({
      kind: 'excluded',
      reason: 'transit_host',
    });
    expect(evaluateUrlAgainstRules('https://tenant.auth0.com/authorize', compiled)).toEqual({
      kind: 'excluded',
      reason: 'transit_host',
    });
    expect(evaluateUrlAgainstRules('https://acme.okta.com/login', compiled)).toEqual({
      kind: 'excluded',
      reason: 'transit_host',
    });
  });

  it('reports diagnostic #N against full displayed rule table including disabled/invalid rules', () => {
    const rules = [
      makeRule({ id: 'r0', pattern: 'example.com/*', groupTitle: 'Off', priority: 1, enabled: false }),
      makeRule({ id: 'r1', pattern: 'github.com/acme/*', groupTitle: 'Org', priority: 2, enabled: true }),
      makeRule({ id: 'r2', pattern: 'github.com/acme/nested-tabs/*', groupTitle: 'Repo', priority: 3, enabled: true }),
    ];
    expect(sortGroupingRules(rules).map((r) => r.id)).toEqual(['r0', 'r1', 'r2']);
    const diags = analyzeRuleDiagnostics(rules);
    expect(diags.get('r2')?.kind).toBe('shadowed');
    expect(diags.get('r2')?.byIndex).toBe(2);
    expect(diags.get('r2')?.message).toBe('Shadowed by #2');
  });

  it('breaks exact vs wildcard path specificity ties deterministically and rejects ?query/#hash', () => {
    const exact = makeRule({ id: 'r-z', pattern: 'github.com/acme/repo', groupTitle: 'Exact', priority: 1 });
    const wild = makeRule({ id: 'r-a', pattern: 'github.com/acme/repo/*', groupTitle: 'Wild', priority: 1 });
    expect(compileGroupingRules([wild, exact]).map((c) => c.rule.id)).toEqual(['r-z', 'r-a']);

    expect(compileGroupingRule(makeRule({ id: 'q', pattern: 'github.com/acme?tab=readme', groupTitle: 'Q' })).ok).toBe(false);
    expect(compileGroupingRule(makeRule({ id: 'h', pattern: 'github.com/acme#top', groupTitle: 'H' })).ok).toBe(false);
  });
});
