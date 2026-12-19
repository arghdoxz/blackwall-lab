# Blackwall Lab — Visual Design Specification

## 1. Creative Direction

Working art direction: Cyberpunk Terrarium.

Blackwall Lab is a living digital civilization protected by an autonomous artificial intelligence. Its visual identity combines the atmosphere and digital corruption of Cyberpunk 2077, the miniature charm and environmental richness of Tiny Glade, and the playful futuristic technology of Astroneer.

The application must function both as a credible cybersecurity research laboratory and as a visually impressive, approachable simulation that nontechnical observers can understand.

Do not produce a generic administration dashboard, generic neon hacker interface, or conventional tower-defense game.

## 2. Visual References

Study screenshots, gameplay footage, official artwork, and relevant design breakdowns of the following references before implementing substantial visual work:

- Cyberpunk 2077: cyberspace, Blackwall, digital corruption, holographic interfaces, threatening digital entities.
- Tiny Glade: miniature dioramas, environmental detail, soft lighting, visual charm.
- Astroneer: rounded futuristic machinery, approachable science fiction, colorful technological environments.
- Linear: typography, spacing, interface hierarchy, restrained professional styling.
- Hacknet and Uplink: technical workstation atmosphere and network investigation.
- TRON: digital architecture, illuminated pathways, energy boundaries.
- Destiny's Ghost and Portal's personality cores: expressive floating artificial intelligence.
- Slime Rancher and Super Mario Galaxy's Lumas: organic character silhouettes, charm, expressive digital creatures.
- Slime Rancher's Tarr and Recompile: visual corruption and contrasting hostile entities.
- Artificial immune system illustrations: understandable detection, containment and restoration metaphors.

These references are for artistic and functional inspiration only. Develop original characters, environments, interfaces and assets. Do not directly reproduce copyrighted characters or game assets.

Use web research, available design skills, procedural modeling techniques, and appropriately licensed libraries or assets where beneficial. Document useful references and third-party asset licenses.

## 3. Dual Visual Identity

Normal operations should feel peaceful, cozy, technological and alive.

During incidents, introduce increasingly dramatic cyberpunk-inspired elements: localized corruption, distorted pathways, hostile particles, environmental lighting changes and visible defensive activity.

Maintain readability and avoid excessive bloom, visual noise, unnecessary animation and stereotypical hacker decorations.

The simulation must remain understandable without relying exclusively on color.

## 4. Color System

Support adaptive light and dark themes, manual theme selection, and persistent preferences.

Suggested starting dark palette:
- Main background: #0B1220
- Secondary surfaces: #142033
- Elevated surfaces: #1D2B40
- Primary text: #E7EEF5
- Secondary text: #94A8BB
- Healthy operations: #72DCC4
- Defensive activity: #6BA8FF
- Investigation: #F1C675
- Threat and corruption: #F06A85
- Adaptation: #B29AF2

Suggested starting light palette:
- Main background: #EEF4F3
- Secondary surfaces: #FFFFFF
- Elevated surfaces: #E1EBEE
- Primary text: #203448
- Secondary text: #536B7B

Adjust these colors as necessary for contrast, accessibility and visual cohesion. Use shared design tokens across the 2D and 3D experiences.

## 5. Typography and Interface

Use a highly legible sans-serif typeface for general interface text and a restrained monospace typeface for logs, technical identifiers, metrics and structured data.

Combine modern professional software design with a sophisticated cybersecurity workstation.

Use consistent spacing, compact controls, clear information hierarchy, intentional empty space, accessible contrast, useful tooltips, keyboard navigation and meaningful status indicators.

Avoid excessive rounded cards, unnecessary gradients, oversized headings and decorative elements that reduce usable workspace.

## 6. Interface Modes

Provide two complementary presentation modes:

### Operator Mode

A comprehensive research workstation containing the interactive network topology, simulation controls, event timeline, model activity, asset inspectors, experiment configuration, telemetry, scoring and intervention tools.

Prioritize information density, clarity and usability.

### Spectator Mode

A presentation-oriented experience emphasizing the simulation, guardian, significant events, concise explanations and organizational health.

Prioritize visual storytelling, understandable terminology and minimal clutter.

Both modes must expose the same underlying simulation state.

## 7. Three-Dimensional World

Represent the simulated organization as a miniature digital civilization constructed on floating circuit-board islands.

Network segments and security zones become islands or districts. Applications become functional buildings. Servers become technological towers. Databases become storage vaults. Legitimate users become small digital inhabitants. Network connections become illuminated pathways or bridges.

Animate legitimate operations using lightweight inhabitants, moving data particles, machinery and environmental activity.

The environment should have a cohesive stylized low-poly or moderately detailed aesthetic with rounded geometry, attractive materials, controlled lighting, ambient motion and clear silhouettes.

Use procedural generation where appropriate so that arbitrary organizations can be represented without requiring manually authored scenes.

The 3D world is a faithful visual projection of the simulation, not a separate game with independent mechanics.

## 8. Guardian Character

Design an original floating digital familiar representing the central defensive intelligence.

Combine the expressive qualities of a friendly robot, the silhouette of a floating AI core, the luminosity of a holographic entity and the organic charm of a digital creature.

Potential design features include:
- Rounded, slightly organic body.
- Expressive luminous eyes.
- Floating geometric fragments.
- Small antennae or ear-like projections.
- A visible central energy core.
- Semi-transparent holographic appendages.
- Subtle hovering and idle motion.
- A recognizable silhouette at different camera distances.

Avoid directly copying existing fictional characters.

The guardian should feel approachable, intelligent and protective. It should remain visually appealing during both peaceful operations and stressful incidents.

Provide an explicit animation state machine connected to actual observable system events, including monitoring, investigating, waiting for inference, reasoning, executing an authorized simulated action, evaluating results, failed response, adaptation, recovery and unavailable states.

Do not fabricate model emotions, hidden reasoning, successful actions or detections. Anthropomorphization is a presentation metaphor for observable operational state.

## 9. Protective Boundary

Represent the guardian's protective role using a translucent digital containment field surrounding the organization.

Use subtle grid patterns, energy lines, holographic geometry and localized effects.

Represent actual simulated segmentation, isolation and containment through corresponding local boundaries, disconnected pathways or changes to affected zones.

The global decorative boundary must not falsely indicate that the organization is secure.

## 10. Adversarial Visualization

Represent synthetic adversarial activity through original digital parasites, corrupted creatures, anomalous particles and visibly corrupted infrastructure.

Use artificial immune system metaphors and digital corruption as the principal visual language.

Different incident types should have understandable visual distinctions. Show actual simulated propagation, containment, interruption and restoration through state-driven effects.

Do not introduce fictional damage, combat events or outcomes that are absent from the simulation engine.

Separate observer ground truth from defender-visible information. Clearly identify which information is privileged spectator information and never leak it into the defender's context.

## 11. Animation and Storytelling

A viewer should understand the following sequence without needing cybersecurity expertise:

1. The organization is operating normally.
2. Something abnormal occurs.
3. The guardian observes or receives evidence.
4. The guardian evaluates the situation.
5. A simulated defensive decision is executed.
6. The environment changes.
7. The outcome is verified.
8. The guardian adapts if necessary.
9. The organization recovers, remains compromised or experiences disruption.
10. The experiment concludes with understandable results.

Use animations, concise explanations, labels, camera emphasis and event highlights to communicate these transitions.

All significant animations must correspond to simulation events. Idle decorative animation is permitted but must not imply nonexistent security activity.

## 12. Performance

Prioritize inference performance on the user's Windows laptop with an RTX 4050 Laptop GPU, 6 GB VRAM and 16 GB system RAM.

Support adjustable graphical presets:
- Minimal: reduced geometry, effects and rendering frequency.
- Balanced: attractive default visuals with restrained resource usage.
- Cinematic: enhanced presentation quality when resources permit.

Use instancing, pooled objects, efficient materials, adaptive resolution, appropriate level of detail, visibility culling and demand-driven rendering where useful.

Provide frame-rate limits, reduced-motion settings and a functional 2D fallback.

Disable unnecessary rendering during unattended benchmarks and when the 3D view is inactive.

Measure actual inference and rendering performance rather than assuming acceptable overhead.

## 13. Engineering and Acceptance

Maintain a shared authoritative simulation state across both visualization modes.

Keep visual components modular and independent from the intelligence harness.

Preserve existing functional implementation and avoid unnecessary rewrites.

Use available UI and frontend development skills, design research, browser automation and screenshot inspection. Iterate on visual quality instead of accepting the first functional result.

Verify normal operations, incident progression, unsuccessful defense, adaptation, recovery, model unavailability, replay, selection synchronization and performance degradation behavior.

Maintain screenshots, reference documentation and verification evidence.

The finished experience should be visually impressive enough to demonstrate as a proof of concept while remaining honest, understandable, functional and scientifically useful.
## 14. Phase 06B Refinements (approved)

These refinements were approved in `docs/phase06b-plan.md` and are now implemented.

- **Workspace shell.**
  - The app is a fixed `100dvh` desktop workspace with no document scroll.
  - It has a top bar, nav rail, dominant viewport, collapsible inspector and bottom dock.
  - Hash routes separate Simulation, Setup, Results, Saves, Providers and Settings.
  - Emergency stop is always visible.
  - Replay uses an amber chip and a hatched viewport frame with "Return to live". Live uses a teal chip.
- **Tokens.**
  - `apps/web/src/design/tokens.css` and `palette.ts` are the single colour source. A unit test keeps them in sync.
  - Stage colours are healthy `#72DCC4`, defense `#6BA8FF`, investigate `#F1C675`, threat `#F06A85` and adapt `#B29AF2`, each with a light-theme variant.
  - Fonts are system stacks only.
  - Every stage also has a shape and a label. Accents never use one-sided borders.
- **Operator.**
  - The 2D map is the default, using semantic zoom: cards, then pills, then dots.
  - Each asset kind has a per-kind icon and silhouette.
  - The Intelligence panel shows the guardian portrait and an observable decision stream with provenance badges: Live LLM, Rules, Mock, Unavailable and Fallback.
- **Spectator.**
  - The terrarium fills the viewport, covering at least 75% of the window at 1366×768.
  - Overlays:
    - a story ribbon with the stages Normal, Something unusual, Investigating, Response chosen, Checking result, Didn't work, Trying another way, Recovered and Run complete;
    - a narration card;
    - a health HUD;
    - a camera cluster.
  - Presentation mode (`F`) hides all chrome except the ribbon and narration.
  - The 2D fallback is a district storyboard, separate from the Operator graph.
  - Camera framing uses measured overlay insets so content centres in the free area.
- **Story honesty.**
  - `apps/web/src/story.ts` produces the stage and narration from scoped events only.
  - Observer-only events add a separate observer note and never move the stage.
  - The end narration states residual disruption: dropped and blocked jobs, and controls still in place.
- **Guardian.**
  - The state machine (`guardianState.ts`) maps only observable fields. Selecting and awaiting authorization are unsupported because no field exists for them.
  - The reaction layer (`reactions.ts`) fires one-shot emotes (`! ? ✓ ✗ ↻ … ♥ zz`) from defender-visible event deltas. In Observer view, hidden attacker effects show while the guardian stays unaware.
  - Body scale is constant, with a screen-space beacon at distance.
- **World.**
  - Each asset kind has its own architecture.
  - Districts are terraces with highways.
  - At 80+ assets, highways are bundled at distance.
  - District badges and impostor LOD appear above 50 assets.
  - Packets move only on active job edges. Ambient motes are monochrome.
- **Director.** It is a pure scheduler over scoped story events, with priority, minimum dwell and dedupe. It is on by default in Spectator. Manual input, Focus or Follow turns it off.
- **Not delivered.**
  - No bloom pass, because it cannot be combined with the transparent canvas.
  - Eye shapes read only in close-up.
  - Setup previews are schematic.
