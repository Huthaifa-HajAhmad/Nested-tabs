import { describe, expect, it } from 'vitest';
import { extractRegistrableDomainWithTldts } from '../../src/background/tldts-parser';
import { evaluateWindowSuggestions } from '../../src/core/grouping-intelligence';
import {
  create500TabGroupingFixture,
  DEFAULT_GROUPING_BENCH_SETTINGS,
} from '../fixtures/grouping-500';

describe('v1.1 Zero-AI Grouping Intelligence Benchmarks', () => {
  it('scores 500 tabs (400 grouped across 12 groups + 100 ungrouped + 20 rules) in < 2 ms p95 warm', () => {
    const { window: win, compiledRules } = create500TabGroupingFixture();

    // Warm up JIT + caches
    for (let i = 0; i < 10; i++) {
      evaluateWindowSuggestions({
        window: win,
        settings: DEFAULT_GROUPING_BENCH_SETTINGS,
        compiledRules,
        extractDomain: extractRegistrableDomainWithTldts,
        domainExtractorTag: 'tldts',
      });
    }

    const timings: number[] = [];
    for (let i = 0; i < 40; i++) {
      const t0 = performance.now();
      evaluateWindowSuggestions({
        window: win,
        settings: DEFAULT_GROUPING_BENCH_SETTINGS,
        compiledRules,
        extractDomain: extractRegistrableDomainWithTldts,
        domainExtractorTag: 'tldts',
      });
      timings.push(performance.now() - t0);
    }
    timings.sort((a, b) => a - b);
    const p50 = timings[Math.floor(timings.length * 0.5)]!;
    const p95 = timings[Math.floor(timings.length * 0.95)]!;
    console.log(
      `[benchmark] v1.1 500-tab scoring warm p50=${p50.toFixed(3)}ms, p95=${p95.toFixed(3)}ms`,
    );
    expect(p95).toBeLessThan(2.0);
  });
});
