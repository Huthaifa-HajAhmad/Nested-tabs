## Summary

<!-- What changed and which phase/issue this addresses. -->

## Automated Gates

- [ ] `npm run check` (`typecheck`, deterministic `vitest`, `build` + `verify-build.mjs`)
- [ ] `npm run bench` (if scoring or tree hot paths changed)
- [ ] `npm run test:e2e` (Playwright unpacked MV3 Chromium, `0` console/page errors)
- [ ] `README.md` and `docs/ROADMAP_AND_STACK.md` updated with verified counts/benchmarks (if phase deliverable)
- [ ] Working tree / PR avoids unrelated icon or lockfile churn

## Judgment Review Rubric

Focus review on what automated tools cannot decide (see `AGENTS.md`):

- [ ] **Chrome UX & non-fighting safety:** Respects native drags, `TabGroup.shared`, Split Views, pinned/active/audible/`autoDiscardable: false` tabs, Undo/Redo, manual locks, bounded retries, and SW-owned commands.
- [ ] **Privacy & CWS permission discipline:** Zero content scripts, `<all_urls>`, `scripting`, `sidePanel`, or telemetry; any manifest/storage/URL change is justified against Chrome install warnings.
- [ ] **Zero-AI explainability:** Heuristics remain deterministic, bounded, local, and explainable with clear user-facing reasons and conflict/margin guards.
- [ ] **Popup ergonomics (`420×560px`):** Information density, WAI-ARIA 1.2 treeview keyboard flow, `<150 ms` warm paint, `<60` mounted rows on 500 tabs, reduced-motion / forced-colors intact.
