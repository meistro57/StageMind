# Living Worlds trusted-scene registry (issue #57, slices 1–2)

StageMind exposes a versioned, closed registry of locally rendered **Living
Worlds** scenes inside the opt-in Live Web Stage. Slice 1 delivered the
reusable trusted-scene registry, the core pack, the `living-scene` Web Stage
block, the Director preview picker, typed AI discovery and an example
cartridge. Slice 2 expands the expressive surface with cinematic presentation
layouts, a persistent particle transformation engine, an illustrative biology
pack, particle typography, Director live controls with private preview,
extended typed conversational controls, an eleven-world demonstration cartridge
and offline browser/performance evidence. Final polish removed audience-facing
Hide Title controls, raised small captions and illustrative labels for
projector readability and eliminated the blank-background fade during
cinematic world transformations.

All scenes are illustrative educational models. No network requests, arbitrary
JavaScript, remote assets or AI provider calls are required. All biology and
physics scenes are conceptual teaching approximations unless independently
validated.

## Registry contract (`server/living-scenes.ts`)

| Field | Meaning |
| --- | --- |
| `registryVersion` | `1` — additive version for the scene manifest surface |
| `packs` | `living-worlds-core` v1, `living-worlds-biology` v1 and `living-lab-parity` v1 |
| Stable `id` / `label` | Same IDs are mirrored by the trusted client renderer |
| `parameters` | Bounded numbers, booleans, enums and palette colours with defaults |
| `presets` | Named parameter bundles validated against the scene schema |
| `provenance` | Pack, source, reference, upstream concept commit, original MIT implementation and illustrative flag |
| `budgets` | Particle/link caps, fps ceiling, canvas pixel and DPR caps, max 3 blocks per page |
| `transitions` | Generic set (`fade`, `dissolve`, `crossfade`, `none`, `ease`, `attract`, `gather`, `expand`, `vortex`, `converge`; default `fade` 280 ms, bounded `0–8000 ms`). The lab pack exposes its own eleven canvas transitions (e.g. `honeycomb-bloom`, `portal-iris`, `gravity-burst`, `living-morph`), default `living-morph`, validated per scene via `transitions.supported`. |
| `staticFallback` | Deterministic still frame for reduced motion / reduced-motion fallback |
| `lifecycleHooks` | `mount`, `update`, `pause`, `resume`, `step`, `replay`, `reset`, `setFocused`, `unmount` |
| `renderer` | Trusted local renderer id (`canvas-2d-pool-v2` client engine family; `living-lab-renderer-v1` for the lab pack) |

### Core pack (`living-worlds-core`)

- `cosmic-gravity` — illustrative orbital particle field with bounded gravity
  and drift trails (`deep-orbit`, `amber-accretion`, `quiet-nebula`).
- `emergent-network` — illustrative nodes and capped nearby links
  (`golden-web`, `violet-mesh`, `quiet-constellation`).
- `resonance-field` — illustrative two-source wave interference
  (`interference-bloom`, `low-tide`, `harmonic-pulse`).

### Biology pack (`living-worlds-biology`)

- `mycelium` — organic branching growth, travelling nutrient-like pulses,
  branch convergence and responsive growth direction. Bounded graph/growth
  population; parameters include `growthRate`, `connection`, `attraction`,
  `dispersion`, `density`, `intensity` and palette colours. Presets:
  `amber-mycelium`, `bioluminescent-web`, `deep-roots`.
- `cellular-membrane` — flexible membrane boundary, interior/exterior
  particles, illustrative selective transport, diffusion and organic movement.
  Parameters include `permeability`, `fluidity`, `transport`, `zoom`.
  Presets: `resting-cell`, `active-transport`, `permeable-membrane`.
- `microbial-world` — independent illustrative organisms with swimming,
  drifting, attraction/avoidance, bounded division and subtle depth variation.
  Parameters include `swimSpeed`, `attraction`, `dispersion`, `division`,
  `depth`, `zoom`. Presets: `quiet-pond`, `active-culture`, `deep-microcosm`.
- `particle-typography` — approved words and short phrases (`CURIOSITY`,
  `WONDER`, `CONNECTION`, `EMERGENCE`, `RESONANCE`, `AWAKENING`) formed from
  the persistent particle pool using locally bundled Fraunces fonts
  (`client/fonts/fraunces-latin-var.woff2`), with `formation` and `dispersion`
  controls and gradual dissolution back into space. Presets: `curiosity`,
  `wonder`, `connection`.

### Living Lab parity pack (`living-lab-parity`, issue #65)

A faithful port of the original Eli Effects Lab renderer (pinned upstream blob
`ec5a0ed5`), restored as a third trusted pack. It uses a larger persistent
pool (6400 particles; 3000 bodies for gravity) over a Gray-Scott
reaction-diffusion atmosphere with vivid additive compositing, the classic
gravity N-body with a luminous burst exit, particle typography and the eleven
canvas transitions. No upstream code or assets are copied (the upstream
reference declares no licence file); this is an original MIT implementation
matching the described fields and transitions.

- `lab-fields` — governing fields (`stars`, `growth`, `orbit`, `blackhole`,
  `waves`, `cymatics`, `em`, `network`, `mycelium`, `membrane`, `microbes`,
  `glyph`, `fluid`, `fractal`, `aurora`) with `density`, `atmo`, `speed`,
  `frequency` and `continuity` controls. Presets: `spiral-stars`,
  `vivid-aurora`, `fractal-descent`.
- `lab-gravity-burst` — classic gravity N-body collapse then burst.
  Parameters: `density`, `intensity`. Preset: `collapse-burst`.
- `lab-particle-text` — particles form an approved phrase then disperse.
  Parameters: `phrase` (approved audience-safe enum incl. `STAGEMIND`),
  `density`, `dispersion`. Preset: `formed`.

Renderer dispatch (`client/living-worlds-renderers.js`) is the single source of
truth: lab scene ids route to `living-lab-renderer-v1`; everything else stays on
the bounded `canvas-2d-pool-v1` engine. Offline evidence is recorded in
`docs/living-lab-parity-evidence.md`; physical projector/laptop visual parity is
the remaining owner gate.

Every scene declaration is metadata only. The closed trusted client renderer
map in `client/living-scenes.js` mirrors the stable IDs; offline tests fail if
server manifests and client implementations drift.

### Extending the registry

1. Add a `LivingSceneDefinition` entry in `server/living-scenes.ts` with stable
   `id`, provenance, bounded parameter specs, presets, budgets and lifecycle
   declaration.
2. Add the matching trusted renderer in `client/living-scenes.js` (closed map).
3. Add registry/validation/renderer tests in `tests/living-scenes.test.ts` and
   update browser evidence.
4. Keep `listLivingScenes()` IDs and `listLivingSceneRendererIds()` identical;
   no arbitrary script or remote asset is accepted.

## Persistent particle transformation engine

`client/living-scenes.js` shares one bounded `Float32Array` particle pool and
canvas per `living-scene` block across compatible scene changes, including
across Web Stage page transformations when the page carries a compatible
`living-scene` block (the renderer carries the canvas/pool across the page
switch rather than recreating it).

- The pool preserves particle identity, current position, derived velocity,
  phase, size and tone (colour continuity) across scene switches.
- Scene transitions interpolate between the captured current positions and the
  next scene's deterministic target field using bounded smoothing dynamics and
  the selected transition path: ease-in/ease-out, organic attraction,
  gravitational gathering, dissolution, expansion, vortex and controlled
  convergence. Every path modifier vanishes at completion so there is no
  teleport at the end.
- Interrupting a morph (a new scene during an active transformation) captures
  the current display positions and retargets; this is counted in telemetry
  (`transitionInterruptions`) and never resets or flashes the canvas.
- Transition completion never advances a page, cue or presentation. Only an
  explicit Director/human/stage action navigates.
- Incompatible renderer families use a safe bounded frame crossfade (capped at
  360 ms CSS) while the particle engine owns long cinematic morph durations.
  In cinematic and overlay modes the carried page, block and canvas never use
  opacity entry animations, newly added particle identities spawn directly on
  their target field, and the carried canvas is reattached before sizing, so a
  world transformation stays visible from its first frame instead of showing an
  empty background for the transition duration (the previous 3.5-4 s fade on
  incoming pages such as Emergent Connections).
- Reduced motion resolves to a deterministic static target frame with no RAF
  loop. Static/paused holds use deterministic targets.

## Declarative Web Stage block (`living-scene`)

`living-scene` is a closed trusted block kind registered in
`server/web-stage-registry.ts` and `client/web-stage-registry.js`. Its closed
prop allowlist is:

- `sceneId`, optional `preset`, `title`, `caption`, `illustrative` (default
  `true`), `source` (required when `illustrative: false`), `aspectRatio`,
  `background` (`#RRGGBB` or `transparent`), `params`, `playback`, `transition`,
  optional `control` (`verb`: `step`/`replay`/`reset`, bounded integer
  `sequence`, optional `deltaSeconds` `0.016–0.5` for `step`).

Validation is fail-closed:

- Unknown scenes, presets, parameters, playback fields, transition/control
  fields, non-finite numbers, out-of-range values and injected strings are
  refused.
- `playback.speed` (`0.1–2`), integer `maxFps` (`15–60`, capped by scene
  budget), integer `seed` (`0–2147483647`) are validated.
- `transition.durationMs` is an integer `0–8000`; legacy default is `280 ms`.
- `illustrative: false` requires a non-empty `source`.
- Maximum three `living-scene` blocks per page (`webstage.scene_budget`).
- Forbidden fields (`html`, `notes`, `style`, `onload`, etc.) remain refused.
- Updating an existing living-scene block through full-block preview/update
  replaces the closed prop set so a stale preset/control from the previous
  scene can never leak into the new scene.

The declarative `patch-scene` authoring op supports bounded scene changes
(`sceneId`), presets, parameters, playback, transition, UI actions
(`pause`, `resume`, `step`, `replay`, `reset`) and optional `stepSeconds`.
`applyPreviewTransaction()` always stages a private pending draft even when
Direct mode is enabled; publishing requires exact-revision approval. Undo,
revision/scope/generation fencing, STOP blocking and legacy rollback remain
unchanged.

## Cinematic presentation layouts

Web Stage pages accept an optional validated `presentation` object:

```json
{
  "mode": "cinematic",
  "title": "The Quiet Universe",
  "subtitle": "A quiet illustrative field of particles and orbit.",
  "caption": "Illustrative educational model",
  "appearance": "fade",
  "durationMs": 0,
  "fadeMs": 1200
}
```

- `mode`: `showcase` (existing educational layout, unchanged), `cinematic`
  (full-bleed immersive environment), `overlay` (full-bleed environment with
  optional overlay content).
- Cinematic and overlay modes remove audience-facing developer chrome:
  top brand/progress chrome, living-scene header/badge/status, technical
  captions, particle counts, card borders, excessive margins/padding and
  non-essential blocks. The canvas fills the projection surface at 720p and
  1080p.
- Optional `title`, `subtitle` and `caption` overlays have validated
  `appearance` (`fade`, `rise`, `none`), `durationMs` (`0–600000`, `0` =
  persistent) and `fadeMs` (`0–5000`). The audience stage renders no **Hide
  title** or dismissal control; title, subtitle, caption and timing are
  controlled from Director. The legacy `dismissible` field remains accepted by
  the schema for old cartridges and is ignored on the audience stage.
- Overlay-mode region blocks render as optional content on the right side so
  presentation titles and discussion prompts do not collide.
- `set-presentation` is a bounded Web Stage transaction op (also supported by
  typed AI tools). Exact-revision approval still applies; pending presentation
  changes never leak to the audience.
- All operational controls remain private to Director. Showcase cartridges and
  legacy slides/SVG/3D remain byte-compatible in behavior.

## Trusted client renderer (`client/living-scenes.js`)

- Closed map of seven local Canvas 2D renderers; zero `innerHTML`, `eval`,
  `new Function`, network fetch, XHR or WebSocket usage (statically asserted).
- One persistent, bounded particle pool and canvas per block; compatible scene
  changes and compatible page switches preserve the canvas/pool and morph.
- Bounded pixel budget (`<= 1920x1080`, DPR cap 2), fps ceiling, particle/link
  caps, bounded transition timers and per-scene caches (glyph/branch) cleared
  on unmount.
- Adaptive quality monitors measured render cost and achieved cadence against
  the configured fps ceiling (two slow windows required before reducing active
  particles; floor 36% quality), plus a low-power mount heuristic
  (`hardwareConcurrency <= 2` or `deviceMemory <= 2`).
- Lifecycle methods: `mount`, `update`, `pause`, `resume`, `step`, `replay`,
  `reset`, `setFocused`, `unmount`, plus deterministic `positions()` inspection
  for continuity tests.
- Reduced motion renders a deterministic static frame with no RAF loop.
- Hidden views stop scheduling frames; resize/focus redraws are skipped while
  suspended; STOP/blackout/Private suspend rendering and dispose cleanly when
  blocks are removed.
- Canvas 2D unavailability renders a safe textual fallback and records
  telemetry; every block is labelled illustrative in the caption unless
  explicitly sourced.
- Projector readability: presentation captions clamp 15–21 px, subtitles
  19–29 px, overlay/callout labels 12.5–15 px, 3D object/axis labels
  12–12.5 px and showcase illustrative captions 13–16 px, with brighter ink and
  text shadows. The cinematic full-bleed composition and colour palette are
  unchanged.

## Director picker and live controls

`client/director.html` / `client/director.js` expose a collapsible **Living
Worlds scene picker (Director only)** inside the Web Stage panel:

1. Search trusted scenes by id, label, description or tags, and choose a scene
   and preset. Bounded parameters render as sliders/selects/checkboxes.
2. An immediate Director-only **private preview** mounts the same trusted
   client renderer inside the Director panel; it animates locally and never
   enters server state, pending documents or audience SSE.
3. Progressive disclosure under **Advanced environment controls** provides:
   playback speed, transition type and duration, pause, resume, step, replay,
   reset, and page-level presentation layout (`showcase`/`cinematic`/`overlay`),
   overlay title/subtitle/caption, appearance, duration and fade. Title control
   stays in Director; the audience exposes no Hide title button.
4. **Stage pending preview** / **Stage cinematic layout** / **Return to
   presentation** stage validated private pending transactions. Approve the
   exact revision in the existing approval controls; STOP disables staging and
   approval until cleared.

Director-only routes are authenticated by the existing `/api/web-stage/*`
Director gate (loopback or bearer token, exact `Origin` on POST):

- `GET /api/web-stage/living-scenes` — full Director picker catalog including
  packs, transition labels/duration bounds, provenance, parameters, presets and
  budgets. Never forwarded on audience SSE.
- `POST /api/web-stage/living-scenes/preview` — validated preview transaction
  supporting scene/preset/params/playback/transition/control/action and optional
  page presentation; refuses disabled/inactive/STOP latched, unknown scenes,
  invalid parameters/actions or stale scopes.
- `POST /api/web-stage/living-scenes/presentation` — validated page-level
  presentation transaction (for example return to showcase).

Audience routes never expose notes, briefings, private preview instances or
pending drafts. The trusted renderer is served from the exact path
`/living-scenes.js`; cinematic CSS is served locally from `/living-worlds.css`.

## Conversational AI controls

Existing typed Web Stage tools are extended without new tool names, arbitrary
code or unrestricted parameter injection:

- `read_web_stage` exposes a compact `capabilities.livingScenes` catalog
  (seven scenes, parameter tuples, presets, bounded transition styles and
  duration range) plus `presentationModes`, and includes `presentation` on the
  inspected page. The compact catalog/page summary stays inside the existing
  tool-output budget.
- `web_stage_patch` `patch-scene` supports selecting a trusted `sceneId`,
  presets, bounded params, playback speed/playing, transition style/duration
  and `pause`/`resume`/`step`/`replay`/`reset` actions. `set-presentation`
  switches showcase/cinematic/overlay with the same validated schema.
- Preview remains the default: every conversational mutation stages a private
  pending draft for exact-revision approval unless the Director explicitly
  enabled Direct mode. STOP/blackout/Private, stale revisions/scopes,
  unknown scenes, non-finite/out-of-range parameters, injection strings and
  duplicate tool calls are refused without mutating pending drafts.
- No additional provider calls are added. `scripts/living-worlds-ai-simulation.ts`
  demonstrates the example requests ("Slow everything down", "Turn those stars
  into a neural network", "Take us inside a living cell", "Make the membrane
  more permeable", "Form the word CURIOSITY from those particles", "Return us to
  the presentation") using offline simulated tool calls against the real
  registry and controller.

```sh
env -u OPENAI_API_KEY -u TEXT_PROVIDER_API_KEY node scripts/living-worlds-ai-simulation.ts
```

## Demonstration cartridge

`examples/web-stage/cosmos-to-consciousness/production.json` — **From Cosmos to
Consciousness** (`cosmos-to-consciousness`, revision 1) — provides eleven
manually navigable cinematic worlds:

01. The Quiet Universe
02. Gravity and Formation
03. Emergent Connections
04. Resonance
05. The Living Network
06. Mycelium
07. The Cellular Boundary
08. Microscopic Life
09. The Emergence of Questions
10. CURIOSITY
11. Return to the Cosmos

The cartridge reuses the trusted `living-scene` component and registry scenes
across every page, with slow cinematic transitions, optional title/subtitle/
caption overlays (cinematic and overlay modes), two overlay discussion prompts,
presenter notes, director-only briefing, and explicit exploratory-metaphor
disclaimers. It contains no media assets, external references, narration,
microphone or provider configuration. It is manually navigable, pausable,
replayable and suitable for live conversation.

```sh
WEB_STAGE_ENABLED=1 PRODUCTIONS_DIR=examples/web-stage npm run stage
```

Then activate `cosmos-to-consciousness` from Director **Productions**, open
`/director` for the private picker and open `/stage` on the audience display.
The legacy `examples/web-stage/living-worlds/` showcase cartridge remains
compatible and unchanged.

## Verification

```sh
env -u OPENAI_API_KEY -u TEXT_PROVIDER_API_KEY npm run check
env -u OPENAI_API_KEY -u TEXT_PROVIDER_API_KEY node scripts/living-worlds-ai-simulation.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/living-worlds-browser-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/living-worlds-slice2-browser-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/living-worlds-demo-capture.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/web-stage-slice7-rehearsal-check.ts
```

`npm run check` runs the offline typecheck and complete Node test suite. Slice 2
reference result: `813` tests, `808` pass, `5` expected native-audio/live-bridge
skips, `0` fail with provider keys unset. Dedicated Slice 2 coverage in
`tests/living-scenes.test.ts` and `tests/web-stage-http.test.ts` includes:
cinematic layouts and overlay validation, particle continuity/interruption/
retargeting, bounded CSS transition fades and new-particle spawning,
biological scene budgets, parameter validation, particle typography, Director
preview and exact approval, removed audience Hide title controls, unauthorized/
stale/replayed operations, simulated AI discovery/operations, STOP during
transformations, reduced motion, legacy cartridge compatibility and resource
disposal.

`scripts/living-worlds-browser-check.ts` (slice 1 regression) passes with the
expanded seven-scene catalog. `scripts/web-stage-slice7-rehearsal-check.ts`
passes unchanged. `scripts/living-worlds-slice2-browser-check.ts` runs offline
headless Chromium against a real loopback server with no provider calls and
writes `.stagemind/living-worlds-slice2/report.json`:

- full-bleed cinematic journey across all 11 worlds at 1280x720 and 1920x1080
  with chrome/header/caption hidden, visible particles, no overflow, no private
  leakage, zero console/page errors and zero external requests;
- transition continuity across the Gravity to Emergent Connections morph (16
  samples over 4.8 s): carried page and frame stay at opacity 1 with no CSS
  entry fade, the canvas stays full-bleed and particles remain visible above
  threshold throughout; STOP and blackout still hide immediately and stop
  frame increments;
- no audience Hide title control (`.ws-pres-dismiss` absent, zero in-stage
  buttons), overlay discussion content, controlled duration/fade auto-dismissal
  and return to showcase; Director retains the overlay title input;
- Director private preview animation/isolation, progressive-disclosure controls,
  pending approval, cinematic/overlay staging and STOP disabling;
- legacy `living-worlds` showcase cartridge chrome preserved;
- 55 repeated scene transformations (40 cross-scene changes): one persistent
  canvas node and renderer, pools/morphs preserved, measured rAF frame timing
  (`avg 16.666 ms`, `p95 16.7 ms`, `60 fps` headless cadence), canvas count `1`,
  element count stable, heap observation delta `0` (Chromium coarse bucket),
  adaptive downgrades `0`;
- STOP during an active transformation hides within a few milliseconds
  (`stop.hiddenMs` single-digit ms in the recorded run) and stops frame
  increments; switching to a block-free cartridge disposes renderers/canvases
  (`activeRenderers 0`, `disposedRenderers 1`, canvases `0`);
- reduced-motion context holds a deterministic static frame with no RAF advance.

Measured frame timing is offline headless Chromium on this workstation, not a
physical laptop/projector GPU benchmark. The audience-only demonstration is
captured separately at 1280x720 across all eleven worlds at a comfortable pace,
waiting for each particle transformation to complete before navigating:
`.stagemind/living-worlds-slice2/video/from-cosmos-to-consciousness-audience-1280x720.webm`
with `.stagemind/living-worlds-slice2/demo-report.json` (gitignored; not
committed). The rehearsal script no longer records a truncated 1.9 s-per-world
clip that interrupted transformations.

### Review screenshots

Runtime evidence lives under `.stagemind/living-worlds-slice2/` (gitignored).
Selected captures are committed under `docs/assets/living-worlds-slice2/`:

| View | Capture |
| --- | --- |
| The Quiet Universe 1080p | ![quiet](assets/living-worlds-slice2/1920-01-quiet-universe.jpg) |
| Gravity and Formation 1080p | ![gravity](assets/living-worlds-slice2/1920-02-gravity.jpg) |
| Emergent Connections 1080p | ![connections](assets/living-worlds-slice2/1920-03-emergent-connections.jpg) |
| Resonance 1080p | ![resonance](assets/living-worlds-slice2/1920-04-resonance.jpg) |
| The Living Network 1080p | ![network](assets/living-worlds-slice2/1920-05-living-network.jpg) |
| Mycelium 1080p | ![mycelium](assets/living-worlds-slice2/1920-06-mycelium.jpg) |
| The Cellular Boundary 1080p | ![membrane](assets/living-worlds-slice2/1920-07-cellular-boundary.jpg) |
| Microscopic Life 1080p | ![microbes](assets/living-worlds-slice2/1920-08-microbial-life.jpg) |
| The Emergence of Questions 1080p | ![questions](assets/living-worlds-slice2/1920-09-emergence-of-questions.jpg) |
| CURIOSITY 1080p | ![curiosity](assets/living-worlds-slice2/1920-10-curiosity.jpg) |
| Return to the Cosmos 1080p | ![return](assets/living-worlds-slice2/1920-11-return-cosmos.jpg) |
| Director private preview & controls 1366x768 | ![director](assets/living-worlds-slice2/1366-director-private-preview-controls.jpg) |
| Approved cinematic overlay 720p | ![cinematic](assets/living-worlds-slice2/1280-approved-cinematic-cellular-membrane.jpg) |
| Approved overlay layout 720p | ![overlay](assets/living-worlds-slice2/1280-approved-overlay-layout.jpg) |
| Reduced motion still 720p | ![reduced](assets/living-worlds-slice2/1280-reduced-motion-curiosity.jpg) |
| Legacy showcase compatibility 720p | ![legacy](assets/living-worlds-slice2/1280-legacy-showcase-compatibility.jpg) |

Mark approved the visual direction. Physical laptop/projector verification
remains outstanding. No paid calls, force pushes or automatic merge were
performed. Issue #57 remains open for subsequent expansion.

## Known limitations and deferred requirements

- All current scenes share the pool-compatible Canvas 2D renderer; the
  incompatible-family crossfade path is prepared and tested at the telemetry
  level but no second renderer family (for example a GPU/shader renderer) ships
  in this slice.
- Biological and physics simulations are illustrative teaching models only;
  no quantitative validation or scientific claims are made. Consciousness
  relationships in the demonstration cartridge are exploratory metaphors.
- Particle typography supports only the approved local phrases and bundled
  local fonts; arbitrary text upload is intentionally unsupported.
- Physical projector/laptop GPU smoothness, physical audio/phone rehearsal and
  long-duration venue runs remain owner-run checks (#53). Headless frame timing
  and coarse `performance.memory` observations are not physical benchmarks.
- Interactive lab experiments (#54 Echo Chamber and further physics/optics
  scenes), curated opening integration (#55) and additional scene packs remain
  deferred to subsequent slices on issue #57.
