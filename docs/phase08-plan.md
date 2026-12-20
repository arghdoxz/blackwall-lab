# Phase 08 — Windows release

## Context
Phases 01–07 are verified and tagged (277 tests, all browser and bench gates green), and there are no outstanding prerequisites. PHASES.md §08 asks for:
- A finished START-LAB.bat and a hardened Windows desktop build.
- Browser mode, a clean settings wizard, a demo without inference, a local provider test and optional cloud.
- Verification of a clean install from a path with spaces, packaging, reopening saves, the offline baseline and malformed-config recovery, plus all earlier gates.
- A distribution with no private data, release docs, and a GitHub publish.

Gaps found:
- No Electron app exists.
- Server, CLI and bench paths resolve relative to the repo (`import.meta.url` → `data/`, `runs/`, `config/`, `experiments/`, `reports/`), which a packaged app cannot write to.
- The server runs through tsx, not a bundle.
- A malformed `config/local.json` makes every provider call return 400, and its error text includes the absolute file path.
- There is no first-run wizard; the Providers and Settings pages already exist.
- `bench/pin.ts` calls git, which a packaged app may not have.
- No remote is configured.

User decisions:
- **GitHub:** a private repo `blackwall-lab`, pushing `main` and the tags.
- **Desktop artifact:** a portable zip built with `@electron/packager`, unsigned.

## Approach

### 1. Relocatable runtime paths (server, providers, CLI)
- Add one `apps/server/src/paths.ts` (plus a provider-side equivalent) that resolves `dataDir`, `runsDir`, `configDir`, `experimentsDir`, `reportsDir` and `webDist`. Each comes from an explicit option, then an env var (`BLACKWALL_DATA_DIR` exists today; add `BLACKWALL_HOME`, `BLACKWALL_CONFIG_DIR`, `BLACKWALL_RUNS_DIR`, `BLACKWALL_REPORTS_DIR`, `BLACKWALL_WEB_DIST`), then the current repo default. Browser mode behaviour is unchanged.
- Replace direct `REPO_ROOT` uses in `bench/queue.ts`, `bench/render.ts`, `app.ts` and `providers/config.ts` with these resolvers.
- `bench/pin.ts`: `gitCommit()` returns `"unknown"` when git or `.git` is absent. A desktop build reports `release:<version>`.

### 2. Settings file, wizard API and malformed-config recovery
- `loadConfig` gains a structured result: `{ ok | malformed, reason (path-free), backupAvailable }`. A malformed `local.json` no longer breaks the app. Status reports `provider.error` with a relative name only, and the lab falls back to the example defaults for display. Live provider calls stay refused until the config is repaired.
- New zod-strict routes, with the existing session-token, Host and Origin checks:
  - `GET /api/setup`: first-run state, config health and mode.
  - `POST /api/setup/provider`: writes a loopback-only `local.json` atomically (temp + rename).
  - `POST /api/setup/repair`: renames the bad file to `local.json.broken-<ts>` and restores defaults.
  - `POST /api/setup/complete`: records `setup.json` (`{ completed, mode: demo|local|cloud }`) in the data dir.
- No secrets are written. Cloud keys stay session-only through the existing preview/consent flow.

### 3. Web: first-run Setup Wizard (follows brief/VISUAL-DESIGN.md tokens and components)
Add a `#/welcome` route and `apps/web/src/pages/WelcomeWizard.tsx`. It shows automatically when `setup.completed` is false and can be reopened from Settings. Steps:
1. Welcome, with the offline-simulation statement.
2. Choose a mode:
   - **Demo without inference:** rules plus replay; never labelled live.
   - **Local provider:** edit the URL and model, then **Test** using the existing `/api/provider/test`, with the real model ID shown.
   - **Optional cloud:** links into the existing Providers session-route flow, with explicit consent and session-only keys.
3. Config health. A malformed config shows a **Repair** button.
4. Finish → First Contact seed 42.

### 4. Server bundle
`tools/build-server.ts` uses esbuild (already installed through vite) to bundle `apps/server/src/index.ts`, its electron entry and `fixture-child.mjs` into `dist-app/server/*.mjs` (ESM, platform node, with `node:*` external).

### 5. Electron desktop app (`apps/desktop`)
- `main.ts` starts the bundled server in-process on `127.0.0.1:0` with a fresh session token. Paths go to `app.getPath('userData')`: `data/`, `runs/`, `config/`, `experiments/`, `reports/`. The example config is shipped read-only.
- BrowserWindow: `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`. A `session.setPermissionRequestHandler` denies everything.
- `will-navigate` and `will-redirect` are blocked unless the target is the exact server origin. `setWindowOpenHandler` denies all windows. Only https links in an explicit allowlist go to `shell.openExternal`; the allowlist is empty except nodejs.org and docs, and is reviewed.
- Downloads use `will-download` with a save dialog for exports.
- A CSP header is added through `webRequest` only for the app origin. Single-instance lock.
- `preload.cjs` (sandboxed) exposes `blackwallDesktop` with three typed IPC calls:
  - `getInfo()`: version, `isDesktop`, a path-free data-folder label.
  - `openDataFolder()`
  - `quit()`

  Main validates the sender frame's origin on every IPC message.
- **Clean shutdown:** `before-quit` → `preventDefault`, call `srv.close()` (which emergency-stops runs and in-flight inference, releases bench leases and closes SQLite), then `app.exit(0)`, with a 5 s hard timeout. A crash dialog shows when the server fails to start, for example on a port error or an unwritable data dir.
- **Fixture:** spawns `process.execPath` with `ELECTRON_RUN_AS_NODE=1`. If the bundled Node lacks `--allow-net`, the probe reports **blocked** with the reason, as the spec allows. A system Node is never used silently.
- Check at implementation time that Electron 45's bundled Node supports `node:sqlite`. If it does not, run the server as a utilityProcess child of a system-free bundled node; that is not expected.

### 6. Packaging (`npm run package:win`)
`tools/package-win.ts` runs these steps:
1. Web build.
2. Server bundle.
3. `@electron/packager`, with an explicit allowlist: `dist-app/`, `apps/web/dist/`, the desktop main and preload, `config/local.example.json`, the release docs, and a minimal `package.json`.
4. Zip to `release/BlackwallLab-<ver>-win-x64-portable.zip`.
5. Generate `release/RELEASE-MANIFEST.json` with the file list, sizes, SHA-256, Electron/Node versions, the unsigned flag and the git commit.
6. **Distribution scan.** Fail the build if the artifact contains:
   - `*.sqlite`, `runs/`, `data/`, `experiments/`, `.env`, `local.json`, `*.gguf`, `*.safetensors` or `*.bin` weights;
   - the strings `C:\Users\`, `Basalt-Ada`, the user's name or email, `gho_`, `sk-`, or `Bearer `;
   - `brief/`, `prompts/`, `AGENTS.md` or `CLAUDE.md`.

### 7. START-LAB.bat finish
- Keep browser mode as the default.
- Add flags:
  - `--desktop`: runs the packaged app if `release/` exists, else `npx electron` in dev.
  - `--check`: prerequisites only.
  - `--repair`: deletes `node_modules` and `apps\web\dist` after confirmation, then reinstalls.
- Detect a stale web build (sources newer than dist). Print clear recovery steps.
- Handle the Ctrl+C "Terminate batch job" prompt by starting through `node` directly instead of `call npm run start`.
- Keep paths with spaces safe.

### 8. Docs
- **New `README.md` at the repo root.** This is the GitHub landing page, written for someone opening the repo for the first time. It covers:
  - what Blackwall Lab is, plus the offline-simulation and no-real-security-guarantee statement;
  - a screenshot taken from the existing `exports/` captures and committed under `docs/images/` after checking it contains no private data;
  - quick start in browser mode (`START-LAB.bat`) and desktop mode (portable zip, unsigned and SmartScreen note);
  - requirements (Windows 11, Node ≥ 22);
  - optional Basalt or local provider, plus cloud opt-in;
  - the CLI at a glance;
  - project layout;
  - testing commands;
  - links to RUNBOOK, architecture, troubleshooting, the demo script and the release notes;
  - status: provisional release and known limitations;
  - a licence note: no licence file is added unless you ask, so the README says "All rights reserved".

  It contains no personal paths or email. It is included in the distribution zip, and the distribution scan covers it.
- RUNBOOK.md: release section, desktop, wizard and troubleshooting.
- New files:
  - `docs/architecture.md`
  - `docs/troubleshooting.md`
  - `docs/demo-script.md`
  - `docs/release.md`: unsigned status, SmartScreen "More info → Run anyway", and a provisional-until list of unverified platform tests.
  - A generated release manifest.
- Update HANDOVER.md, CHECKPOINT.md and docs/verification.md (Phase 08). The release stays **provisional** until every item in that list passes.

### 9. Publish (after all gates pass)
1. Commit, then tag `phase-08-verified`, or use `wip(...)` if a gate fails.
2. Re-run `git grep` for secrets before publishing.
3. Run `gh repo create blackwall-lab --private --source . --remote origin`, then `git push origin main --tags`.
4. Release artifacts are not uploaded unless asked, because the zip is large. I will mention `gh release create` as an option.

### Execution
- Sonnet subagents implement in parallel:
  - (a) paths, config and setup API with tests;
  - (b) Electron app, bundle and packaging;
  - (c) the wizard UI;
  - (d) START-LAB and docs.
- I orchestrate, integrate and run the gates.
- A Sonnet reviewer audits the Electron security and the distribution scan.
- Every delegated prompt carries the offline-simulation constraints.

## Acceptance tests (Phase 08 gate)
1. **Unit (vitest).** Path resolvers. Malformed `local.json` (bad JSON, schema error, non-loopback): status degrades, repair backs up the file, and errors are path-free. Setup routes need the token and reject Origin and Host mismatches. Atomic write. `gitCommit` works without git. Existing 277 tests still pass.
2. **`npm run build`, typecheck, `npm run package:win`.** The zip and manifest are produced, and the distribution scan passes. A deliberately planted `test.sqlite` makes the scan fail (negative test).
3. **`tools/phase08-release.ts` (`npm run test:release`), automated:**
   1. Extract the zip to a temp folder whose path contains spaces.
   2. Launch the exe with a temp `userData` (`--user-data-dir`) through Chrome DevTools Protocol (`--remote-debugging-port`, test-only flag gated by env).
   3. Check that the wizard appears and that Demo mode completes First Contact seed 42 with the adaptive baseline and inference off: 68 completed, hash 74bdd157e6e8.
   4. Save, quit cleanly (the process exits within 5 s and no SQLite `-wal` lock remains), reopen, load the save, and verify the replay hash.
   5. Corrupt `config/local.json`, relaunch, and check that the wizard shows Repair, the repair works, and a `.broken-*` backup exists.
   6. Security probes from the renderer:
      - `typeof require`, `process` and `window.open` are blocked.
      - Navigation to an external URL is blocked.
      - IPC accepts exactly three channels and rejects any other origin.
   7. Mock provider test is labelled MOCK. The fixture status is passed or blocked, with a reason.
4. **Clean install in browser mode.** Copy a `git archive` of HEAD into a temp path with spaces, then run `START-LAB.bat --no-open`, which does `npm ci` and build and serves. Check the API status and the UI load, then stop.
5. **Earlier gates:**
   - `test:e2e`, `test:cinematic`, `test:visual`, `test:bench` and `test:research`;
   - the compare 28/25/68 with hashes 107dfca867a2/f2bb96e9d72f/74bdd157e6e8;
   - v1 replay, the five-episode run, and `fixture`.
6. **Local provider test.** One bounded live Basalt `provider-test` from the desktop wizard if Basalt is running (1 call). Otherwise it is recorded as skipped. Mock is never counted as live.
7. **Recorded as unverified, keeping the release provisional:**
   - a machine without Node or dev tools;
   - SmartScreen on a fresh user account;
   - a non-admin Windows 10;
   - a real double-click and a visual check of the desktop window by a human;
   - an installer (not produced).

## Critical files
- `apps/server/src/{app.ts,index.ts,paths.ts(new),bench/pin.ts,bench/queue.ts,bench/render.ts}`
- `packages/providers/src/config.ts`
- `apps/web/src/{shell/route.ts,shell/AppShell.tsx,shell/pages.tsx,pages/WelcomeWizard.tsx(new),api.ts}`
- `apps/desktop/{package.json,src/main.ts,src/preload.cts}` (new)
- `tools/{build-server.ts,package-win.ts,phase08-release.ts}` (new)
- `README.md` (new), `START-LAB.bat`, `package.json`, `RUNBOOK.md`, `HANDOVER.md`, `CHECKPOINT.md`, `docs/*.md`

## Approvals implied by this plan
- A network install of `electron` 45.x, `@electron/packager` 20.x and a zip library such as `yazl`, pinned in the lockfile.
- One live Basalt provider-test call.
- Creating the private GitHub repo and pushing `main` and the tags.
