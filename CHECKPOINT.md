# Checkpoint — Phase 08 (Windows release)

- **Objective:** Windows release: START-LAB finish, Electron portable desktop build, wizard, config recovery, release scan/manifest, docs, private GitHub publish.
- **Approved plan:** `docs/phase08-plan.md`.
- **Approvals used:** electron 45.8.2 / @electron/packager 20.3.1 / yazl 3.3.1 installed; one live Basalt provider-test (done); private GitHub repo `blackwall-lab` + push main and tags. `k_tmp.ts` is never committed.

## Status
- [x] 1 Desktop deps; Electron 45.8.2 = Node 24.24.0 (sqlite ok, no --allow-net → fixture blocked in desktop)
- [x] 2 Relocatable paths, config recovery, setup API (+ tests)
- [x] 3 First-run wizard (`?nowizard` opt-out used by all gates)
- [x] 4 Server bundle, Electron app, package:win, dist-scan, manifest
- [x] 5 START-LAB.bat flags
- [x] 6 `test:release` 14/14; docs (README, RUNBOOK, architecture, troubleshooting, demo-script, release)
- [x] 7 Independent review; 7 fixes applied; 4 items documented
- [x] 8 Earlier gates green (vitest 293, build, bench 9/1 skip, e2e, cinematic, visual 96/0/2, research, compare, episodes, fixture); HANDOVER + verification updated
- [x] 9 Committed d43168b, tagged phase-08-verified, created private repo `blackwall-lab` (visibility PRIVATE), pushed main + tags phase-01…08-verified

## Next exact task
Phase 08 is complete. Next, work through the "Provisional until" checklist in docs/release.md: a second machine without Node, SmartScreen on a fresh account, Windows 10, a non-admin account and a human double-click check. Optionally upload the zip with `gh release create` (needs approval). Pushing needs approval each session.
