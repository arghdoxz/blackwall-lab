# Checkpoint

- **Active phase:** 01 is complete. Next is 02, which has not started.
- **Objective just completed:** the first playable model loop and the live Basalt comparison gate.
- **Plan used:** core, providers and CLI, then server, web and launcher, then live tests, an independent review, fixes and docs.
- **Completed:** everything in the Phase 01 acceptance list. See docs/verification.md.
- **Partially implemented:** none.
- **Outstanding:**
  - Re-drive the UI in a browser after the post-review fixes (optional sanity check).
  - Test START-LAB's browser auto-open path.
- **Modified/created this session:**
  - `packages/*`, `apps/*`
  - Root `package.json`, `package-lock.json`, tsconfigs, `vitest.config.ts`, `.gitignore`
  - `config/local.example.json`, `START-LAB.bat`
  - `RUNBOOK.md`, `HANDOVER.md`, `docs/verification.md`, `CHECKPOINT.md`
- **Verification:** `npm test` passed 46/46. Typecheck and build are clean. Live provider-test, compare and replay passed.
- **Git:** the local repository was initialised on `main`, and .gitignore and .gitattributes are in place. The first commits wait on user approval; see docs/version-control.md.
- **Resume:** run `npm ci`, then `npm test`, then `npx blackwall compare --seed 42 --defenders none,playbook,adaptive`. Then follow prompts/02.txt.
