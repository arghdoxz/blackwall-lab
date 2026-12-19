# Phase 06B — Cyberpunk Terrarium: visual, cinematic and UX overhaul

## Context
Phase 06 (commit `1bea607`) passed its functional gate. The artifacts in `exports/phase06-browser/` and `exports/phase05-browser/` confirm almost every point in the user's review:
- **Page structure.** The app is one long scrolling page with about 12 panels stacked in `<main.grid>` (`App.tsx:219-398`). Setup, Saves and Providers are hash anchors into that same page.
- **Modes.** Operator and Spectator differ in only four places: a CSS class, the inspector content, the outage checkbox, and the stage height.
- **3D framing.** The viewport is clamped to about 48–50vh and sits under a full "Run controls" card. The organization fills about 25% of the viewport inside a wireframe half-sphere.
- **World.** Islands are flat four-layer slabs. Assets use four generic silhouettes: store, monitor, server box and pillar (`world.ts:100-130`). At 200 assets the view becomes a uniform grid of tiles.
- **Guardian.** It is a good base (white shell, dark visor, ear fins). It has 10 poses (`projection.ts:21`) that differ by color, eye size and fin spread, with no transitions or effects.
- **Incident stages.** They are told mainly through the caption box. Incident effects are small rings and shards.
- **Already in place:** instancing (30–33 draw calls), on-demand rendering, quality tiers, adaptive DPR, offscreen and unattended suspension, reduced motion, WebGL fallback, scoped projection (`defenderSceneEvents`, `visibleId`), and shared app-owned tick and asset selection.

**Goal:** a desktop-style workspace with distinct Operator (command center) and Spectator (full-bleed terrarium) modes, a living miniature city, an expressive guardian state machine, a shader dome and local containment fields, event-driven storytelling, a cinematic director, and new setup and results experiences.

**What stays unchanged:** engine, record schema `blackwall.run/2`, prompts, provider contracts, server routes, and simulation outcomes. This is a presentation-layer phase plus test tooling.

## Constraints carried into every delegated task
- This is an offline defensive research simulation. Adversarial behavior is fictional and numerical.
- No network, shell or filesystem capability is given to any model.
- No runtime internet dependencies.
- Basalt is not touched.
- Defender scope never shows observer-only data, and the director and effects consume only the scoped projection.
- A mock or rules pass is never presented as live inference.
- Rendering must never feed back into simulation state.

## Approach

### 0. Baseline and checkpoint
1. Create `CHECKPOINT.md` (06B) first.
2. Copy `exports/phase06-browser/*` and `exports/phase05-browser/*.png` to `exports/phase06b/before/`.
3. Capture the missing baseline shots with the current build into the same folder: setup page, after-action, Operator 2D at 1920, provider-unavailable/frozen, reduced motion, WebGL fallback, and 1366/1920 in both themes. Use a small capture script `tools/phase06b-capture.ts`, reused for the "after" set, on top of `tools/browser-driver.ts`.

### 1. Design system (`apps/web/src/design/`)
- **`tokens.css`:**
  - Spacing on a 4px scale, radii, type scale, motion durations and easings, and z-layers.
  - Semantic stage colors from VISUAL-DESIGN §4: healthy `#72DCC4`, defense `#6BA8FF`, investigate `#F1C675`, threat `#F06A85`, adapt `#B29AF2`. Each has a light-theme variant tuned for contrast.
  - Replaces the scattered hex values in `styles.css`, `console.css` and `cinematic.css`.
- **`palette.ts`:** the same tokens as JS so Three.js and the 2D canvas share them. This is the single source, and CSS variables are kept in sync by a unit test.
- **Typography:** system stacks only, with no installed fonts. UI uses `"Segoe UI Variable", "Segoe UI", system-ui`. Data uses `"Cascadia Mono", Consolas, ui-monospace`.
- **`icons.tsx`:** an original inline-SVG icon set (asset kinds, nav, playback, stage glyphs). There is no new dependency.
- **`GuardianGlyph.tsx`:** a lightweight SVG/CSS guardian portrait driven by the same state machine as 3D. It is used in the intel panel, setup, results, spectator narration and the 2D fallback.
- Every stage has a shape and a label, so stages never rely on color alone.

### 2. Application shell (desktop workspace)
- **Refactor `App.tsx` behavior-neutrally:**
  - Move the state and effects verbatim into `useConsole.ts`. This covers run, view, tick, asset, layout, theme, polling, replay and the setup fields.
  - App becomes a router of layouts.
- **Shell (`shell/AppShell.tsx`, `shell.css`):**
  - `100dvh` with `overflow:hidden`.
  - A compact top bar (about 44px) with the brand mark, run identity, scope chip, origin/provider badge, live/replay chip, theme, mode switch, and an always-visible **Emergency stop**.
  - A left nav rail with Simulation, Setup, Results, Saves, Providers and Settings. It uses hash routes (`#/sim`, `#/setup`, …) and keeps the `#run-setup`, `#run-files` and `#provider-settings` element ids inside their pages.
  - A central viewport, a right inspector (collapsible, resizable by drag handle, width persisted), and a bottom dock with the timeline and playback.
  - Only panels scroll internally.
- **Live vs replay:**
  - Live shows a green "LIVE · tick N" chip and a plain viewport frame.
  - Replay shows an amber "REPLAY · tick N of M" chip, a hatched amber viewport frame edge, and a one-click "Return to live". The dock scrubber shows both the live head and the replay head.
- **Keyboard:**
  - Space plays or pauses.
  - `.` and `,` step through ticks, `[` and `]` step through events.
  - `G` follows the guardian, `O` goes to overview, `F` enters presentation mode.
  - `1` and `2` switch Operator and Spectator. `Esc` exits the director.
  - Focus rings and ARIA landmarks.
- **Old long-page sections:**
  - The asset inventory, decision table, role inspector, opposition, org details, fixture and compare are relocated into the Operator inspector tabs or the Results, Saves and Providers pages.
  - None are deleted.

### 3. Operator — command center
- **Layout:**
  - The viewport holds 2D topology by default, with a 3D tab.
  - The right column has an **Intelligence panel** above inspector tabs.
  - The dock holds the event track and playback.
- **Intelligence panel:**
  - The guardian portrait with its current state.
  - A decision stream built from existing events, role audits and the operator review flow:
    - Observation → selected action → policy check (accepted or rejected) → verification (pending, verified or failed) → adaptation link.
  - A provenance badge per decision: **Live LLM**, **Rules**, **Mock**, **Unavailable**, or **Fallback**. It derives from the existing `origin`, mock flag, outage and missed-decision fields, and it never claims live inference without a real provider route. Inference latency and token metrics come from existing telemetry.
  - No reasoning text is shown, only observable summaries.
- **Inspector tabs:** Asset (existing `AssetInspector` plus a health strip), Evidence chat, Roles (`RoleInspector`), Events (decision table), and Opposition (observer only).
- **`OperationsMap.tsx`:**
  - Per-kind icon and silhouette nodes, covering all 10 core kinds plus the `id-*` identity checkpoint.
  - Semantic zoom: dots, then compact pills, then full cards with integrity and availability bars.
  - Expandable zones on the existing drill-down.
  - Edge styling: dependency, active job flow (animated dash, reduced-motion aware), interrupted (broken, threat colored), and isolated (fence glyph).
  - Existing `data-testid`s and classes are preserved.

### 4. Spectator — Cyberpunk Terrarium
- **Layout:**
  - Full-bleed 3D fills the viewport between a thinner top bar and a slim dock. The target is ≥75% of the window area at 1366×768, measured in the gate.
  - The right inspector is collapsed by default as a "Technical details" drawer.
- **Overlays (glass, minimal):**
  - **Story ribbon** across the top. Its stages are Normal → Something unusual → Guardian investigating → Response chosen → Checking result → Didn't work / Trying something else → Recovered / Damage remains. Only reached stages light up.
  - **Narration card**, bottom-left. Plain-language text with the guardian glyph, for example: "The guardian restricted the File service. Checking whether that stopped the problem…"
  - **Organization health HUD**, top-left. Jobs flowing, affected districts and controls in place.
  - **Compact playback** in the dock.
- **`story.ts`:** a pure, unit-tested function. It takes the scoped events, the snapshot and the run state, and returns the stage, narration and affected/residual summary. It is shared by the ribbon, narration, director and 2D fallback.
- **Presentation mode (`F`):** the Fullscreen API with all chrome hidden except the ribbon and narration.
- **Spectator 2D fallback:** a "storyboard map". District tiles carry the guardian glyph, affected markers and story text. It is distinct from the Operator graph and is also used when WebGL is unavailable.

### 5. Living miniature civilization (`cinematic/world.ts` → split into modules)
- **`architecture.ts`:**
  - Per-kind instanced part recipes:
    - service: processing facility with rack stack, cooling fins and roof beacon.
    - records/dataset: hexagonal data vault with band rings and glowing core window.
    - backup: shielded silo with dome cap.
    - workstation: workspace pod with desk, screen and seated inhabitant.
    - session: inhabitant token, a small capsule character with a halo.
    - device: kiosk.
    - worker/process: workshop with conveyor and gear.
    - file: archive cabinet.
    - `id-*`: security checkpoint arch.
  - All recipes use shared geometries and materials, keeping a bounded draw-call budget with a target ≤70 at 200 assets.
- **`district.ts`:**
  - Layered terraces with a plaza, roads between plots, district hue and landmark holo-sign, underside circuit roots and edge light strips.
  - Deterministic placement from the existing `makeLayout`.
  - Ambient decor (trees, lamps) is neutral and never status colored.
- **Highways:** ribbon paths. Packets move **only** along edges whose projection state is `active`, which represents real jobs. Ambient motes are visibly different: monochrome, tiny and non-directional. The legend says so.
- **Scale and LOD:**
  - Above 50 assets, districts at distance switch to impostor blocks plus a **district summary badge** showing health and the number affected.
  - Asset labels appear only for selected, affected or near assets.
  - Inter-district edges aggregate into one highway per district pair at distance.
  - Frustum culling stays on for per-district groups.

### 6. Guardian (`cinematic/guardian.ts`, evolved from `actors.ts`)
- **Model:** keep the shell, visor and ear fins. Add the following:
  - Articulated ear fins (droop and perk).
  - A face screen with emissive eye meshes that morph into shapes: arcs, scan line, wait dots, a droop for failure, sparks for adapting, a closed bar for frozen.
  - A visible core glow, orbiting fragments that form a shield arc when executing, a holo scan cone when investigating, and a tether beam to the target.
- **`guardianState.ts`:**
  - The state machine is shared by 3D and `GuardianGlyph`.
  - It extends the existing `guardianFor` mapping with these states: observing, selecting, awaiting authorization (operator review pending), awaiting verification, frozen/paused and complete.
  - Each state maps from existing observable fields only. Any state without a data source is documented as unsupported rather than faked.
  - Minimum dwell and eased transitions are visual-only.
- **Distance:** a silhouette and core beacon above a distance threshold keep the guardian identifiable.
- **Reaction layer (`cinematic/reactions.ts`, shared with `GuardianGlyph`):** short one-shot animations layered on top of the base state.
  - **Trigger:** the scoped event delta between the previous and the current tick. When the user scrubs or replays, the same reactions replay deterministically from those recorded deltas.
  - **Scheduling:** a priority queue lets a higher-priority reaction interrupt a lower one. Each reaction has a cooldown so bursts don't jitter.
  - **Emote bubble:** each reaction adds a small holographic icon above the guardian (`!`, `?`, `✓`, `✗`, `↻`, `…`, `♥`, `zz`) and a one-line narration snippet.
  - **Body language:** reactions use squash and stretch, ear-fin flicks, eye shapes, core flashes, and a lean toward the source.

| Trigger (scoped, recorded) | Guardian reaction |
|---|---|
| New anomaly or evidence observed | Startle hop, ears snap up, `!` bubble, whips around to face the asset |
| Asset it is watching becomes degraded or corrupted | Flinch and shudder, core flickers threat-color, protective lean toward the asset |
| Job blocked or dropped | Wince, small head-shake, glance at the blocked district |
| Investigating / querying evidence | Head tilt, scanning eye line, `?` bubble, scan cone sweep |
| Waiting for inference | Thinking bob, `…` bubble, fragments orbit slowly; becomes "impatient" tapping if latency passes a threshold |
| Response accepted, executing | Charge-up crouch, fragments snap into shield arc, dash toward the target, launch the control field |
| Action rejected by policy | Recoil and ears flatten, `✗` bubble with "not permitted" |
| Verification passed | Happy spin, arc eyes, `✓` sparkle burst |
| Verification failed | Slump, droopy ears, eyes go to a sad bar, flickering core, `✗` bubble |
| Adaptation selected | Shake-off, "idea" spark, `↻` bubble, re-launch with a different field shape |
| Restoration confirmed | Relieved exhale, gentle loop around the district, `♥` bubble |
| Damage remains at end | Stays hovering near the damaged plates with a concerned look |
| Provider unavailable / outage | Static fuzz on the face, sputtering hover, dims |
| Frozen / emergency stop | Freezes mid-pose with a frost overlay and pause glyph |
| Long quiet period | Idle life: blinks, looks around, follows passing packets, short patrol, sleepy `zz` drift after a long idle (decorative and labeled as idle) |
| User selects an asset or clicks the guardian | Glances at the asset / small wave (UI feedback only, never narrated as a security action) |

- **Honesty about what the guardian knows:**
  - The guardian reacts only to **defender-visible** events, because it cannot know what the defender did not see.
  - In Observer view the world still shows the hidden attacker effects, such as creatures sneaking in and corruption spreading. The guardian stays unaware until defender evidence arrives, which shows the information gap as dramatic irony.
- **The world reacts too:** inhabitants are tied to real job and staff state.
  - When their facility is corrupted or blocked, they stop and scatter.
  - Packets pile up at a broken highway.
  - Facilities shake on a recorded hit.
  - Inhabitants resume walking with a small cheer bounce on restoration.
- **Reduced motion:** large movements are replaced by static pose changes plus the emote bubble.
- **Tests:** unit tests cover the event-delta → reaction mapping, the priority rules, and defender-scope filtering.

### 7. Dome, containment and storytelling effects (`cinematic/effects.ts`, `shaders/`)
- **Dome:** a custom `ShaderMaterial` with a fresnel rim, faint hex pattern, slow scan wave and a ground perimeter ring.
  - Opacity is very low, and the dome is quality-gated (Minimal keeps a simplified ring).
  - The label stays "decorative boundary".
- **Local controls:** each uses an accurate distinct shape driven by snapshot booleans.
  - restrict: ring fence.
  - quarantine: closed hex bubble.
  - suspend: frozen crystal plus pause glyph.
- **Stage visuals:** all are keyed to scoped events and state.

| Stage | Visual |
|---|---|
| Normal | Calm lighting; packets flow; the guardian patrols. |
| Incident | Corruption glitch voxels and a threat tint on affected assets; slowed or blocked packets; the guardian turns toward the source. |
| Response | The guardian approaches; the control field forms; a pending-verification pulse. |
| Failed | The field flickers and cracks; corruption persists; the guardian shows its failure pose. |
| Adaptation | A new field shape in the adapt color, with a link arc drawn from the failed attempt's marker. |
| Recovery | A restoration sweep clears corruption only when the snapshot says so; residual damage stays as darkened, scorched plates when integrity or availability is below baseline. |

- **Global mood:** hemisphere light and fog lerp between calm, alert and recovery.
- **Bloom:** in the Cinematic tier only, using the `three/examples` `UnrealBloomPass` already in the bundled `three`.
- **Observer-only effects:** the creature silhouettes for privileged incidents render only when `view === 'observer'`.

### 8. Camera and director (`cinematic/director.ts`, `stage.ts`)
- **Overview framing:** fit the bounding sphere of the districts to the viewport aspect and FOV, replacing the fixed distance. This removes the empty space.
- **Director:** a pure, unit-tested scheduler. Its input is the scoped story events: anomaly observed, response accepted, verification failed, adaptation, restoration.
  - It outputs shot targets with a priority, minimum dwell and distance clamps relative to district bounds. Transitions use spherical arcs.
  - Any pointer, wheel or keyboard input hands control to the manual camera. A "Resume director" button and `Esc` are available.
  - Under reduced motion it cuts instead of flying.
  - It is read-only with respect to the simulation.
- Existing Overview, Focus and Follow are kept.

### 9. Setup and Results pages
- **Setup (`pages/SetupPage.tsx`):**
  - The left column has staged sections:
    1. Organization: First Contact and generated template cards with a live SVG mini-preview from `GET /api/orgs/preview`.
    2. Scenario and difficulty cards with descriptions.
    3. Defender architecture cards grouped as Rule-driven (none, playbook), Adaptive (adaptive), and Model-driven (model, specialists, multi-provider, hybrid), with provider status.
    4. Visibility and memory (`HarnessSetup`).
    5. Reproducibility: seed, org seed and clock.
    6. Advanced, collapsed.
  - The right rail is a summary with the guardian glyph and **Launch**.
  - Every existing field and id is preserved: `#setup-defender`, `#setup-clock`, `#setup-mock`, `input[name=orgpreset]`, and `.preview dt`.
- **Results (`pages/ResultsPage.tsx`):**
  - An outcome hero with the guardian's final pose and an incident story strip from `story.ts`.
  - A decision outcome list, plus disruption and recovery from existing `AfterAction` metrics, with the Compare table below.
  - No invented metrics.

### 10. Performance
- **Budgets at 200 assets on Balanced:** frame p95 ≤33 ms on the observed adapter, draw calls ≤70, and JS heap within +30% of the baseline (23 MiB).
- Particles are bounded per tier, and shader effects are skipped on Minimal.
- Existing on-demand, suspension and DPR logic is kept. Disposal covers the new geometries, materials and render targets.
- Unattended runs still suspend the renderer.

## Execution and delegation
The orchestrator (Opus) plans, reviews screenshots and integrates. Implementation goes to `sonnet-worker` subagents with explicit `model: sonnet`, each carrying the constraints above. File-disjoint streams run in parallel:
- **A:** design system, shell refactor and `useConsole`, followed by Operator.
- **B:** cinematic architecture, district, guardian, effects and shaders (`cinematic/` only).
- **C** (after A): Spectator overlays, `story.ts`, director, Setup and Results.
- **D:** test tooling.

`haiku-reader` handles bounded lookups and doc listings. After each milestone I inspect real screenshots and iterate on deficiencies, at least two visual passes. I also use the `impeccable` skill for the critique/polish pass. `CHECKPOINT.md` is updated after every milestone and before long test runs.

## Critical files
- **Modify:**
  - `apps/web/src/App.tsx`
  - `styles.css`, `console.css`
  - `OperationsMap.tsx`, `operations-map.css`
  - `Org.tsx`, `Opposition.tsx`, `Harness.tsx`, `Saves.tsx`, `EvidencePanels.tsx`, `OperatorPanel.tsx`
  - `cinematic/{projection,world,actors,stage,CinematicView}.ts(x)`, `cinematic.css`
  - `tools/phase05-browser.ts` and `tools/phase06-browser.ts`: navigate via the rail, and replace the `scrollTo(body)` assumption
- **New:**
  - `apps/web/src/{useConsole.ts, design/*, shell/*, pages/*, story.ts}`
  - `cinematic/{architecture,district,guardian,guardianState,effects,director}.ts`, `cinematic/shaders/*`
  - `tools/phase06b-browser.ts`
  - Unit tests under `apps/web/test/`
- **Reuse:**
  - `projection.ts` (`makeLayout`, `defenderSceneEvents`, `visibleId`, `guardianFor`)
  - `snapshots.ts` (`useSnapshots`)
  - `tools/browser-driver.ts` (`launchBrowser`, CDP capture)
  - The existing render-metrics collection in `phase06-browser.ts`

## Verification
1. **Unchanged regressions:**
   - `npm.cmd test` (172+ tests, plus new unit tests for `story.ts`, `director.ts`, `guardianState.ts` and the palette sync).
   - `npm.cmd run build`.
   - `npm.cmd run test:e2e`.
   - `npm.cmd run test:cinematic`.
   - The First Contact compare stays 28/25/68 at seed 42, and the export hashes are unchanged.
2. **New `npm.cmd run test:visual` (`tools/phase06b-browser.ts`), mock or rules only and labelled as such:**
   - **Layout:** no document vertical scroll at 1366×768 and 1920×1080 (`scrollHeight ≤ innerHeight`). The Spectator viewport covers ≥75% of the window. Operator and Spectator DOM layouts differ, using structural landmarks.
   - **Controls:** Emergency stop is visible in every page and mode. Keyboard shortcuts work.
   - **Synchronization:** 2D and 3D selection and tick stay in sync. Defender scope has no privileged effects or text; the director's targets are asserted to be visible ids.
   - **Live and replay:** the chips are distinct.
   - **Run operations:** pause, resume, step, emergency stop, branch and export all work. With the 3.2 s slow mock, the controls stay responsive.
   - **Determinism:** the run is identical with 3D active and with 3D suspended, compared by export hash and tick hashes.
   - **Screenshot matrix** to `exports/phase06b/after/`: first launch, Operator 2D and 3D, Spectator overview, guardian close-up, normal operations, incident, pending verification, failed verification, adaptation, restoration, completion, provider unavailable and frozen, setup, results, light and dark, both resolutions, 200-asset generated, reduced motion, and WebGL fallback.
   - **Guardian reactions:** capture frames of the reactions at incident start, failed verification, adaptation and restoration. In Defender view, assert that no reaction fires for an observer-only event.
   - **Recording:** the First Contact replay mp4 with `BLACKWALL_RECORD_DEMO=1`, with the director on.
   - **Render metrics:** per preset at 50 and 200 assets, compared against the Phase 06 table.
3. **Visual review:** I read every "after" screenshot against VISUAL-DESIGN §3–11 and the 16 acceptance checks. Each item is recorded in `docs/verification.md` as implemented, tested, skipped, failed or blocked. Unmet visual goals are listed honestly.
4. **Docs and commit:**
   - Update `brief/VISUAL-DESIGN.md` with the approved refinements, `docs/phase06-visuals.md` (06B section and references), HANDOVER, CHECKPOINT, `docs/verification.md` and RUNBOOK.
   - Commit `feat(phase-06): overhaul terrarium workspace and cinematic visuals` with `Gate:` trailer.
   - Tag `phase-06b-verified` only if the gate passes; otherwise commit as `wip(phase-06): …`.

## Approvals requested by this plan
- **Milestone commits:** commit after each completed stage (shell, world/guardian, spectator/director, setup/results), using the convention, to survive interruptions. Without approval I will commit only at session end.
- **Commit scope:** the final commit includes the pre-existing uncommitted edits to `AGENTS.md`, `CLAUDE.md`, `brief/PHASES.md` and the new `brief/VISUAL-DESIGN.md`, because this phase updates VISUAL-DESIGN. `k_tmp.ts` stays uncommitted and untouched.
- **Chrome:** headless Chrome runs with the renderer sandbox via escalation, as in Phase 06, if the command sandbox blocks the GPU process.
- **Dependencies:** no new npm packages are planned. Bloom uses the existing `three` addons, and fonts and icons are system or authored. If a package becomes necessary, I will stop and ask.
- **Live inference:** this phase does no live Basalt inference. A live smoke test with concurrent rendering is optional and will run only if Basalt is reachable. Otherwise it is recorded as blocked with a retry command.
