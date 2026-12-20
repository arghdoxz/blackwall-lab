# Architecture

For developers (human or agent) continuing the project. Current state is in [../HANDOVER.md](../HANDOVER.md); evidence in [verification.md](verification.md).

## Components

| Path | Role |
|---|---|
| `packages/core` | Deterministic engine (`engine.ts`), organization specs and generator, bounded numerical opposition, run loop, exact replay, branching, `score/1`, version registry, pure SVG charts. No I/O. |
| `packages/providers` | Model adapters (OpenAI-compatible, OpenAI, Anthropic), prompts (`prompt/3`), harness and role routing, transport scheduling and wire limits, settings loading (`config.ts`, `inspectConfig`). |
| `apps/server` | Loopback HTTP API (`app.ts`), SQLite store (`node:sqlite`), run import/export, setup routes, bench queue and reports, isolation fixture, runtime path resolvers (`paths.ts`). |
| `apps/cli` | `blackwall` command line over the same engine and server modules. |
| `apps/web` | React operations console, Canvas dependency graph, lazy Three.js terrarium, Results, Research, Saves, Providers, Settings and the welcome wizard. |
| `apps/desktop` | Electron shell: starts the bundled server in-process and shows the web UI in a hardened window. |
| `tools/` | `build-server.ts` (esbuild bundle), `package-win.ts`, `dist-scan.ts`, `desktop-dev.ts` and the per-phase gate scripts. |

## Data flow

```
 Renderer (React, Three.js)           Loopback server (127.0.0.1)             Core / storage
 ┌──────────────────────┐  HTTP+JSON  ┌────────────────────────────┐        ┌──────────────────┐
 │ views: defender /    │ ──────────► │ app.ts: token, Host and    │ ─────► │ engine, replay,  │
 │ observer snapshots   │ ◄────────── │ Origin checks, zod routes  │ ◄───── │ score (pure)     │
 └──────────────────────┘             │                            │        └──────────────────┘
                                      │  store.ts ──► SQLite (WAL) │
                                      │  bench queue ─► SQLite +   │        ┌──────────────────┐
                                      │    experiments/, reports/  │ ─────► │ provider adapters│ ──► local
                                      │  inference slot (1 at a    │        │ (schema-checked, │     server
                                      │    time)                   │        │  enum decisions) │ ──► opt-in
                                      │  fixture ──► child process │        └──────────────────┘     cloud
                                      └────────────────────────────┘
                                            (node --permission child: no net, fs-write,
                                             child processes, workers, eval; empty env)
```

The engine is the only source of truth. Defenders see a projection of the world (defender view); only the observer view contains the hidden incident binding and opposition ledger. A model call receives a compact prompt and must return one decision that passes a zod schema of enums; anything else is a recorded miss. Records store every decision, so replay recomputes the run without any provider and compares per-tick state hashes.

## Process model

- **Browser mode:** `node --import tsx apps/server/src/index.ts` serves the built web UI and API on `127.0.0.1:5317` (free port if busy). The browser is the renderer. Data defaults to repo-relative folders.
- **Desktop mode:** Electron main starts the bundled server (`dist-app/server/*.mjs`) in-process on `127.0.0.1:0` with a fresh session token, creates a sandboxed `BrowserWindow` pointed at that origin, and sets all data paths under `app.getPath('userData')`. A single-instance lock focuses an existing window.
- **Fixture child:** spawned from `process.execPath` with a restricted permission model and zod-validated IPC. In Electron it is started with `ELECTRON_RUN_AS_NODE=1`; the bundled Node 24.24.0 lacks `--allow-net`, so the probe reports "blocked" and the routines are gated off. A system Node is never used silently.
- **Clean shutdown (desktop):** `before-quit` is deferred; `server.close()` emergency-stops runs and in-flight inference, releases bench leases and closes SQLite (checkpointing WAL); then the app exits, with a 5 s hard timeout.

## Trust boundaries and security controls

- **Server:** binds to loopback only; per-launch session token on API requests; Host and Origin validation; strict zod request schemas; 8 MiB import cap; replay verification on every load and import; error text is path-sanitised; exports use a CSV formula-injection guard and HTML reports carry a CSP with no scripts.
- **Models:** no shell, filesystem, browser, network tools or generated code. One enum decision per call. The default provider is loopback-only; cloud routes need preview, consent, a session-only key and a positive spend ceiling.
- **Settings:** `config/local.json` is validated (loopback hosts only). A malformed file degrades status and refuses live calls, with path-free reasons; the repair route renames it to `local.json.broken-<timestamp>`. Writes are atomic (temp file + rename). No secrets are written.
- **Desktop renderer:** `sandbox: true`, `contextIsolation`, no Node integration; the preload exposes only `getInfo`, `openDataFolder` and `quit`, each checking the sender's origin; navigation and new windows are blocked except the app's own `127.0.0.1` origin; renderer requests to non-loopback origins are blocked; all permission requests are denied.
- **Known trade-off:** the Electron `RunAsNode` fuse stays enabled because the fixture child needs it.
- **Distribution:** `tools/dist-scan.ts` fails the build if the artifact holds databases, runs, data, experiments, `local.json`, model weights, brief/prompt/agent-note files, user paths, personal identifiers or token prefixes.

### Security notes

Accepted limitations of the single-user local lab:

- The session token is embedded in `index.html`, so any same-user local process that finds the random loopback port can read it. Accepted for a single-user local lab.
- Electron fuses (RunAsNode, inspect, NODE_OPTIONS) are left enabled because the isolation-fixture child needs RunAsNode; the isolation fixture is reported as blocked in the desktop build anyway. An attacker able to set environment variables or command-line arguments already has user-level code execution.
- Quit always exits 0, even if `close()` times out after 5 s; SQLite's WAL recovers on the next start.
- The loopback check trusts the `localhost` name (it does not resolve it).

## Persistence and paths

`apps/server/src/paths.ts` resolves `data`, `runs`, `experiments`, `reports`, `config` and the web dist. Precedence: explicit option, specific env var (`BLACKWALL_DATA_DIR`, `BLACKWALL_RUNS_DIR`, `BLACKWALL_EXPERIMENTS_DIR`, `BLACKWALL_REPORTS_DIR`, `BLACKWALL_CONFIG_DIR`, `BLACKWALL_WEB_DIST`), then `BLACKWALL_HOME/<name>`, then the repo default. The web dist never follows `BLACKWALL_HOME`. SQLite (`blackwall.sqlite`) holds saves, provenance, lessons (migrations 1-3) and the bench queue (migration 4). `setup.json` in the data folder records wizard completion. The bench records git commit through `bench/pin.ts`, which falls back to `unknown` (or `release:<version>`) without git.

## Sandbox opposition

The optional `player` actor submits existing card IDs and synthetic zone and target IDs. The run's queue uses a live tick/revision envelope, stores up to six entries in submission order, and drains into the normal engine turn. The opposition controller checks the same legal card/zone pairs and eligible assets as the deck. Explicit targets leave both resolution RNG draws in place. The player has no budget and never spends a computer team's budget.

The session-protected deck and play routes are operator controls. The observer run view exposes settled plays and outcomes. The defender view, scoped projections, and provider requests expose observable effects. Sandbox debug visibility omits spectator ground truth from model inputs. Availability evidence uses `availability_decline` in sandbox because the legacy label matches a card ID.

Sandbox records use `blackwall.run/2` with `sandbox: true`, `versions.oppositionVersion` set to `sandbox-opposition/1`, and settled `playerPlays`. Replay verifies each play's outcome and per-tick state hashes. Branches retain the prefix of the play history. Pending plays are transient. The score baseline consumes the submitted trace, and sandbox runs are excluded from ranking and bench creation. The existing non-sandbox versions and hashes are preserved.

## Versioned contracts

| Contract | Version |
|---|---|
| Run record schema | `blackwall.run/2` (v1 records migrate on load) |
| Engine | 0.3.0 |
| Rules | `rules/3` |
| Prompt | `prompt/3` |
| Defender harness | `harness/1` |
| Role prompts | `roles/1` |
| Scoring | `score/1` |
| Bench | `bench/1` |
| Report | `report/1` |

`versionRegistry()` and `registryDrift()` in `packages/core/src/versions.ts` expose these; `npx blackwall versions` prints them. State hashes of the default First Contact run must not change without a deliberate version bump.

## Build and packaging pipeline

`npm run package:win` (`tools/package-win.ts`): web build, server bundle (`tools/build-server.ts`, esbuild, ESM, `node:*` external, plus the fixture child), `@electron/packager` with an explicit allowlist, zip to `release/BlackwallLab-<ver>-win-x64-portable.zip`, `release/RELEASE-MANIFEST.json` (files, sizes, sha256, Electron and Node versions, `signed:false`, git commit), then the distribution scan. Unsigned; no installer.

## Testing gates by phase

| Gate | Phase |
|---|---|
| `npm test` (vitest, fake servers only), `typecheck`, `build` | all |
| `test:e2e` | 05 operations console |
| `test:cinematic` | 06 3D terrarium |
| `test:visual` | 06B workspace |
| `test:bench`, `test:research` | 07 research bench |
| `test:release` | 08 packaging, scan, wizard, restart, repair, renderer security, clean install |
| `test:sandbox` | 09 placement in both views, scoped play history, and save/reload/replay |

Live provider checks are bounded smokes run by hand; mock runs are tagged and never counted as live. See [verification.md](verification.md).
