# Phase 06 visual design and rendering

The miniature uses layered circuit boards, planted corners and parallel footbridges to show staff work across departments. The bridge layout derives from staff assignments and job dependencies. Illuminated traces come from the dependency graph. Positional asset labels and district plaques provide the same names as the console. The guardian has a ceramic body, dark curved visor, paired eyes, floating fins and a visible core. Poses and captions are keyed to recorded events and live defender request state. Teal, amber and coral cues use distinct silhouettes and labels, including in reduced motion.

## References

- Tiny Glade informed the diorama framing and planted corners. Astroneer informed the rounded machinery and functional silhouettes. TRON informed the powered paths and enclosure. [Tiny Glade](https://store.steampowered.com/app/2198150/Tiny_Glade/) · [Astroneer developer press kit](https://www.systemera.net/press-kit/astroneer) · [TRON](https://movies.disney.com/tron)
- Cyberpunk's Blackwall and Recompile informed the localized contrast and fractured geometry. Slime Rancher's Tarr informed the dark creature silhouette. Phagocytosis imagery informed the use of local enclosures around affected assets. [Blackwall VFX](https://peterankermann.artstation.com/projects/rAqGx5) · [Recompile gameplay](https://www.youtube.com/watch?v=wInKpTvrgnw) · [Monomi Park's Tarr reference](https://www.slimerancher.com/news/slime-rancher-now-on-mobile-/) · [Phagocytosis](https://www.immunology.org/public-information/bitesized-immunology/systems-processes/phagocytosis)
- Ghost shells, Portal's personality cores, Slime Rancher and Lumas informed expression and silhouette at multiple scales. [Bungie Ghost guide](https://help.bungie.net/hc/en-us/articles/45080200239892--3-Your-Guardian-Subclasses-Abilities-and-Gear) · [Portal 2](https://store.steampowered.com/app/620/) · [Monomi Park](https://monomipark.com/games/) · [Nintendo Galaxy 2 manual](https://csassets.nintendo.com/noaext/image/private/t_KA_PDF/Wii_Super_Mario_Galaxy2_Eng)
- Linear informed compact control spacing. Hacknet and Uplink informed the evidence console's hierarchy. [Linear design notes](https://linear.app/now/how-we-redesigned-the-linear-ui) · [Hacknet](https://store.steampowered.com/app/365450/Hacknet/) · [Uplink](https://store.steampowered.com/app/1510/Uplink/)

All runtime artwork is procedural and uses project-authored geometry, styles, and shaders. Three.js 0.186.1 and its addons use the MIT license. The notice ships as `three-license.txt`. There are no downloaded models, textures, fonts, or audio files in the feature. [Three.js license](https://github.com/mrdoob/three.js/blob/dev/LICENSE)

## Rendering choices

- Minimal uses simplified geometry, fewer actors and particles, and a 30 FPS ceiling. Balanced adds curved geometry, projected contact shadows, and a 45 FPS ceiling. Cinematic allows more moving detail, nearer high-detail geometry, and 60 FPS. Each accepts a lower user cap. Adaptive resolution responds to missed frame budgets.
- Instancing keeps repeated geometry to a bounded set of draw calls. Large organizations replace rounded detail at distance. The render loop suspends while offscreen, hidden, or running the unattended turn-mode fast path. Reduced motion retains static visual markers and redraws on demand. [Three.js instancing](https://threejs.org/docs/pages/InstancedMesh.html) · [Demand rendering](https://threejs.org/manual/pages/rendering-on-demand.html)
- Browser measurements report frame intervals and CPU render submission time separately. `JSHeapUsedSize` is the measured JavaScript heap. The driver and device choose the actual adapter. RTX 4050 readings from `nvidia-smi` are device-wide and do not measure Intel WebGL memory. See the observed data in `docs/verification.md` before comparing presets.

## Phase 06B overhaul

[`brief/VISUAL-DESIGN.md` §14](../brief/VISUAL-DESIGN.md) summarises the approved design, and [`docs/phase06b-plan.md`](phase06b-plan.md) holds the plan.

- **Workspace.** It follows desktop tool conventions: a rail, a dominant canvas, a docked inspector and a timeline dock. The layout follows the existing Linear and Grafana references above. No new references, assets or dependencies were added.
- **Iconography.** All icons and the guardian portrait are authored inline SVG (`apps/web/src/design/icons.tsx` and `GuardianGlyph.tsx`).
- **Dome.** It is a project-authored `ShaderMaterial` with a fresnel rim, a hex pattern and a scan wave. It is decorative and labelled as such.
- **Local controls.** Ring fences, hex bubbles and crystals mark local controls and are driven by snapshot booleans.
- **Evidence.**
  - Before and after screenshots are in `exports/phase06b/before/` and `exports/phase06b/after/`.
  - The First Contact replay recording is `exports/phase06b/after/first-contact-replay.mp4`.
  - Gate results are in `exports/phase06b/after/gate-results.json`.
  - See `docs/verification.md` (Phase 06B) for measurements and acceptance status.
