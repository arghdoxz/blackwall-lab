# Blackwall Lab

An offline defensive research simulation: watch, replay and benchmark an AI "guardian" defending a fictional organization in a numerical game.

![Spectator 3D terrarium view of the curated First Contact organization at tick 5](docs/images/terrarium.png)

## What it is, and what it is not

Blackwall Lab is a local research and teaching tool. A small simulated organization (departments, assets, staff, dependencies) runs on a deterministic engine. A fictional incident is injected, and a defender (none, a fixed playbook, adaptive rules, or a language model) decides what to do each tick. You can watch it as a 3D "terrarium", inspect it as a 2D operations console, replay it exactly, branch it, and benchmark defenders across many seeds.

Safety statement, stated plainly:

- **Offline and fictional.** All adversarial behaviour is a bounded numerical card game inside the simulator. Nothing is scanned, attacked, exploited or contacted. There are no real systems, credentials, malware, target discovery or traffic generation.
- **Models only choose from enums.** A model never gets a shell, filesystem, browser, network tools or generated code. It returns one JSON decision, validated against a schema of allowed values. Invalid output counts as a miss.
- **All scenario content is untrusted data.** It is validated and never executed.
- **Scores are not security guarantees.** Every score is a fictional simulation measure. It says nothing about the security of any real organization or product.
- **Local by default.** The server binds to `127.0.0.1`. Cloud providers are opt-in, session-only, consent-gated and spend-capped.

## Quick start

There are two ways to run it on Windows 11.

### Browser mode (from source)

Needs Node.js 22 or newer. Double-click `START-LAB.bat` in the project folder. On first run it installs dependencies (`npm ci`, internet needed once), builds the web UI, starts the server and opens `http://127.0.0.1:5317/`. Paths with spaces work. Press Ctrl+C in the window to stop.

| Command | Effect |
|---|---|
| `START-LAB.bat` | Install if needed, build if needed, start, open the browser |
| `START-LAB.bat --no-open` | Same, without opening a browser (also `BLACKWALL_NO_OPEN=1`) |
| `START-LAB.bat --check` | Report Node, npm, dependency and build state only; exit 0 if ready, 1 if not |
| `START-LAB.bat --repair` | After confirmation, delete `node_modules` and `apps\web\dist`, reinstall and rebuild |
| `START-LAB.bat --desktop` | Start the packaged desktop app (or dev mode) instead of the browser |
| `START-LAB.bat --help` | Show the options |

`BLACKWALL_PORT=NNNN` picks another port. Run the launcher from an extracted folder, not from inside a zip.

### Desktop mode (portable zip)

1. Download or build `BlackwallLab-<version>-win-x64-portable.zip` (see [docs/release.md](docs/release.md); build it with `npm run package:win`).
2. Right-click the zip, choose **Properties**, tick **Unblock** if it is shown, then extract it, for example to `C:\Tools\Blackwall Lab\`.
3. Run `Blackwall Lab\BlackwallLab.exe`. No Node.js or other tools are needed.

The build is **unsigned**. Windows SmartScreen may warn: choose **More info**, then **Run anyway**. No installer is produced; to remove the app, delete its folder. Your data lives in `%APPDATA%\Blackwall Lab` (Settings has **Open data folder**).

## First run wizard

On first launch the app opens `#/welcome`. You can rerun it from **Settings, Setup wizard**.

1. **Welcome** with the offline-simulation statement.
2. **Settings check.** A malformed `config/local.json` offers **Repair settings**, which renames it to `local.json.broken-<timestamp>` and restores defaults.
3. **Choose a mode:**
   - **Demo without inference:** rules and replay only. Never counted as a model run.
   - **Local provider:** set the base URL and model (loopback only), then **Save** and **Test provider**. The test shows the reported model id, response validity and latency, or use **Test with mock** (tagged MOCK).
   - **Optional cloud:** opens Providers. Keys are session-only, with consent, a synthetic-input preview and a spend ceiling.
4. **Finish.**

Automation can skip the wizard by adding `?nowizard` to the URL.

## Requirements

- Windows 11.
- Browser mode: Node.js 22 or newer (tested with Node 26.15.1 and npm 11.21.3), plus Chrome or Edge. The first `npm ci` needs internet once; afterwards the lab runs offline.
- Desktop mode: nothing else. It bundles Electron 45.8.2.
- Optional: a local OpenAI-compatible inference server for live model decisions.

## Providers

- **Local (default):** Basalt, a local OpenAI-compatible inference server, at `http://127.0.0.1:8080/v1`. Start it yourself. Rules, mock inference, the 2D console, evidence chat and replay all work without it. Settings live in `config/local.example.json`; override in `config/local.json` (git-ignored) or the wizard.
- **Cloud (opt-in):** preview the destination and the synthetic inputs, give explicit consent, enter a session-only API key, and set a positive spend ceiling. Keys and consent expire when the app stops. Paid providers have only been tested against fake contracts.

See [RUNBOOK.md](RUNBOOK.md) for details.

## CLI at a glance

```
npx blackwall provider-test --mock-provider            # fake in-process provider (MOCK)
npx blackwall run --seed 42 --defender adaptive         # none | playbook | adaptive | model
npx blackwall compare --seed 42 --defenders none,playbook,adaptive
npx blackwall replay runs/<record>.json                 # exact replay, exit 1 on hash mismatch
npx blackwall fixture                                   # isolation probe; exit 0 passed, 2 blocked
```

For the First Contact seed 42 compare, none, playbook and adaptive complete 28, 25 and 68 jobs (state hashes `107dfca867a2`, `f2bb96e9d72f`, `74bdd157e6e8`). In the adaptive run, containment fails at tick 11, adaptation is verified at tick 14 and restoration happens at tick 16.

## Sandbox mode

In **Setup**, enable **Sandbox: play the opposition yourself** and choose a defender. Start the run, select **Begin incident**, then open **Deck** in Observer view. Select a card and click a highlighted asset in the 2D map or 3D terrarium, or use a zone button. Cards resolve on the next tick. **Step** advances a paused run, and **Cancel** removes a queued play before it resolves.

You can queue up to six plays per tick with no energy or budget. An active card cannot be stacked on the same target. Switch to Defender view to see the defender's evidence and decisions. Results use the usual score. Sandbox runs can be saved, replayed, exported and branched, and are outside ranked comparisons and the research bench.

```powershell
npm run blackwall -- run --sandbox --plays tools/fixtures/sandbox-plays.json --seed 42 --defender adaptive
```

## Research bench

`npx blackwall bench create --preset baseline-20` creates a crash-safe, resumable experiment of paired seed sweeps with budgets, held-out splits and byte-reproducible JSON, CSV and HTML reports. The web **Research** page does the same from the browser. Scores use `score/1`, a fictional simulation measure.

## Project layout

```
START-LAB.bat        Windows launcher (browser mode, desktop mode, checks)
packages/core        Deterministic engine, org generator, opposition, replay, scoring, versions
packages/providers   Model providers, prompts, harness routing, settings loading
apps/server          Loopback HTTP API, SQLite store, setup routes, bench, isolation fixture
apps/cli             `blackwall` command line
apps/web             React operations console and Three.js terrarium
apps/desktop         Electron shell (hardened, loopback only)
tools/               Build, packaging, distribution scan and gate scripts
config/              local.example.json (defaults)
docs/                Architecture, troubleshooting, demo script, release notes, evidence
```

## Testing

```
npm test                 # vitest unit tests (fake servers only; never contacts a real provider)
npm run typecheck
npm run build            # web UI + typecheck
npm run test:release     # Phase 08 gate: packaging, scan, wizard, offline baseline, restart, repair, security probes
npm run test:e2e         # Phase 05 console gate (Chrome or Edge)
npm run test:cinematic   # Phase 06 3D gate
npm run test:visual      # Phase 06B workspace gate
npm run test:bench       # Phase 07 bench gate
npm run test:research    # Phase 07 Research page gate
npm run test:sandbox     # Phase 09 browser gate and screenshots
```

A mock pass never counts as live inference. Evidence for each phase is in [docs/verification.md](docs/verification.md).

## Documentation

- [RUNBOOK.md](RUNBOOK.md): running, configuring and operating the lab
- [docs/troubleshooting.md](docs/troubleshooting.md): problem, cause, fix
- [docs/architecture.md](docs/architecture.md): components, trust boundaries, contracts
- [docs/demo-script.md](docs/demo-script.md): a 10-minute presenter walkthrough
- [docs/release.md](docs/release.md): release notes, verification of the zip, provisional checklist
- [docs/verification.md](docs/verification.md): recorded evidence per phase
- [HANDOVER.md](HANDOVER.md): current project state for the next session

## Status

Phase 08 (Windows release) is a **provisional** 0.1.0. It is unsigned, and it has not been tried on a second machine, a fresh Windows account, Windows 10 or a non-admin account. Other known limitations:

- No live model benchmark is claimed; only bounded smoke runs were made.
- On First Contact the Playbook defender scores below no defender. This is a real finding of the simulation, not a bug being hidden.
- In the desktop build the isolation fixture reports "blocked" because the bundled Node lacks `--allow-net`. Use browser mode on Node 26 for the fixture.
- The Electron `RunAsNode` fuse stays enabled because the fixture child process needs it.
- No installer is produced.

The full list is in [docs/release.md](docs/release.md).

## License

All rights reserved. No license is granted.
