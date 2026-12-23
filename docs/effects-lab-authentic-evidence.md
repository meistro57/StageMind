# Effects Lab — authentic integration evidence (mission 023)

**Branch:** `mission-023/authentic-effects-lab`
**Base:** `d33ffa0` (`main`)
**PR/issue:** follow-up to #65, PR #68 (parity port), draft PR #70 (projection regression).

## Pinned source and provenance

The previous `client/living-lab.js` was a "faithful port" that simplified the
black-hole / EM / cymatics / mycelium / membrane / microbes fields and dropped the
dedicated biology drawing layer entirely. Mission 023 stops re-implementing and
extracts the actual original renderer instead.

- **Source:** `meistro57/Eli` `stage-effects.html`
- **Pinned commit:** `b85b38abdc77fc28c3f8b8af8e767830ea89e72a`
- **Git blob:** `ec5a0ed5c2126354c15882c09697f91146ebe668` (93660 bytes; identical
  to the blob pinned in issue #65, confirming the file is unchanged between those
  commits).
- **Raw SHA-1:** `3c07602b4bddb82b7227be43a46dddf9ea039a43`
- **Local pinned copy:** `.stagemind/effects-lab/stage-effects.html` (gitignored).

**Reuse permission and provenance:** the upstream repository declares no licence file,
so reuse terms are unresolved. This is a near-verbatim derivation of the pinned source,
adapted to StageMind's renderer interface; it is not a clean-room implementation and
does not claim that no upstream code was used. No upstream assets are vendored, and the
pinned HTML is kept only as a local reference for the comparison harness.

## What was extracted (verbatim, minimal modification)

- **Gray–Scott reaction-diffusion** background: `GW=180 × GH=120` (21,600 cells) with
  the four diffusion presets (`maze`/`pearls`/`coral`/`spots`) and four spectrum hues
  (`amber`/`cyan`/`violet`/`rose`), growth planting, and per-frame feed/kill lerp.
- **Persistent particle pool:** `MAX=6400` (`P` + `seedValue`), the full governing
  field sample set, and the source spring/damping integration.
- **15 governing fields:** `stars`, `orbit`, `blackhole`, `growth`, `waves`, `em`,
  `network`, `mycelium`, `membrane`, `microbes`, `glyph`, `fluid`, `cymatics`,
  `fractal`, `aurora` — dispatched exactly as the source (`em`/`cymatics`/`blackhole`
  via their own particle functions, biology via `bioField` → `bioParticle`, the rest
  as explicit `targetPoint` branches).
- **Illustrative biology layer:** `drawEM`, `drawCymaticPlate`, `drawBlackHole`
  (105 accretion arcs, lensed arcs, Doppler gradient), `drawMycelium`,
  `drawMembrane`, `drawMicrobes`; black-hole horizon front render.
- **Classic gravity N-body** (3000 bodies) and the **gravity-burst** exit snapshot.
- **Particle typography** (`glyphPoints`) and **cosmic-dust dispersal**
  (`captureDust`/`renderDust`).
- **11 canvas transitions** with source timing/easing: honeycomb-bloom, portal-iris,
  liquid-glass, prismatic-sweep, star-dispersal, depth-zoom, gravity-burst,
  living-morph, gravitational-portal, liquid-typography, fractal-descent.
- **Adaptive quality:** `quality=auto` scales the pool (4700 desktop / 2200 low,
  bounded 1800–6400) against measured frame rate; `high` never silently reduces.
- **DPR cap** of `1.7` (source `Math.min(devicePixelRatio, 1.7)`).

## Thin StageMind adapter

`mountLivingLabBlock` now keeps the same `LivingSceneInstance` API
(`update`/`pause`/`resume`/`step`/`replay`/`reset`/`unmount`/`state`/`positions`/
`telemetry`) while preserving **particle continuity** across compatible world changes
(the single `P` pool survives `update()` world transitions). STOP/blackout/Private are
honoured at the frame gate; `prefers-reduced-motion` and `suspended` hold a static
frame. The demo-only UI (fullscreen, saved looks, touch seeding, timeline scrub) is a
Director/Web Stage concern, not a renderer feature, so it is intentionally not
reproduced.

## Director parameters

`server/living-scenes.ts` now exposes, in addition to the existing knobs, `quality`
(`auto`/`high`/`low`), `spectrum` and `preset` on the lab scenes, and adds
`spectrum`/`preset` to the gravity and particle-text scenes. Presets were added for
black-hole accretion, EM wave and cymatic plate.

## Showcase cartridge

`examples/web-stage/effects-lab-authentic/production.json` — a dedicated offline
cartridge reproducing the original twelve-scene sequence (Welcome, Emergence,
Gravity, Black Hole, Resonance, Cymatics, Electromagnetic, Connection, Mycelium,
Membranes, Microbes, Farewell) with the source governing fields, spectrum/preset hues
and all eleven transitions. It preflights cleanly with 12 pages.

## Test results

- `npm run check` → **838 pass / 0 fail** (843 tests, 5 skipped), typecheck clean.
- New/updated tests cover: the source specialized-field dispatch, the showcase
  cartridge preflight, a stepping smoke test across all fifteen governing fields
  plus the gravity art mode, and regressions for the review corrections: production
  canvas-layer stacking, incoming transition ordering, finale glyph selection and
  timing, resize/focus lifecycle cleanup, outer-vs-inner preset separation,
  renderer-family carryover, matched comparison configuration, and honest
  provenance wording.

## Comparison harness and remaining gaps

`scripts/effects-lab-comparison-check.ts` renders the pinned original and the
integrated renderer side by side from equal 960×540 stage regions, driving both to
the same governing field, quality (`high`), transition source/destination, transition
mode and progress (0/25/50/75/100%) with `living-morph`. It also activates the real
`effects-lab-authentic` production through the StageMind server and exercises `/stage`,
verifying that the eight Effects Lab canvases are composited as a stack by production
CSS and capturing audience-route screenshots into `.stagemind/effects-lab/`.

**Honest gap:** this execution environment has no Chromium/Playwright installation, so
the browser harness has not run and no screenshots were produced. Remaining visual
differences to inspect honestly include source scene/vignette text overlays, source
spectrum/preset swaps mid-transition, adaptive quality sampling, and canvas text
font availability. Visual parity is a release gate that only Mark's eye can close on
his Pop!_OS laptop. Passing `npm run check` does not establish parity.

## Mission 023 slice 3 — cinematic polish

### Rendering corrections

- **Inactive canvas layers:** switching between continuity particles and classic
  art now clears the inactive universe / atmosphere / biology / horizon layers
  and sets `data-universe`, `data-world` and `data-art` from the renderer, and the
  production CSS hides the inactive layers. This removes the stale Emergence
  geometry that previously remained visible behind classic Gravity.
- **Cymatics parity:** the showcase stylesheet had dropped the source stage's
  warm per-world backgrounds and vignette layer, so Cymatics (whose chemistry
  layer is intentionally dimmed to `0.035`) had nothing bright behind its
  concentrated plate. The authentic `data-world` radial backgrounds, vignette,
  `blur(5px)` biology chemistry, and dust/art opacity rules are restored in both
  audience and Director preview CSS. The comparison harness now captures matched
  original/integrated Cymatics frames; measured mean luminance is 24.1 vs 23.9
  (progress 0) and 27.1 vs 28.7 (progress 1).
- **Particle continuity:** the persistent `P` pool survives mode switches and
  interrupted transitions while inactive layers are cleared and the stale cover
  is discarded. Rapid scene changes restart the transition from the currently
  visible field without leaving old cover pixels or rescaling the pool.
- **Glyph title suppression:** the ordinary presentation overlay is suppressed
  while particle typography forms and disperses (`world="glyph"`), matching the
  source stage's hidden scene title; the renderer header does the same.

### Cinematic fidelity

- Restored the source layered compositing rules: per-world backgrounds, vignette
  overlay, chemistry blur/opacity variants, dust state opacities and the source
  `blur(2.2px) / scale(1.018)` background treatment in the audience and Director
  previews.
- Preserved the eleven transition drawings, timings, midpoint scene swap and
  duration/easing, including the source's clear-each-frame behavior for active
  world mode 6 and gravity-burst exits. The lab transition default duration is
  the original **1800 ms**.
- Added **luminosity** and **trail intensity** controls as enhancements layered
  on top of the untouched source default (50 = exactly the original renderer;
  brightness factor 1 and unchanged fade retention). Numeric controls tween
  exponentially instead of jumping.

### Director visual controls and diagnostics

`client/director.html` + `client/director.js` now include a collapsible Effects
Lab panel (Director only, never loaded by `/stage`) with:

- Governing field (all 15), transition effect (all 11), transition duration,
  particle density, motion speed, atmosphere, frequency, spectrum hue, diffusion
  preset, render quality (Auto / High / Low), luminosity and trail intensity.
- **Reset to Original**, **Save Look**, **Load Look**, Delete Look and **Replay
  Transition**. Looks persist in `localStorage` (`stagemind.effects-lab-looks.v1`)
  and are staged into the Web Stage document as `webStage.looks`; the schema
  validates up to 20 named looks and cartridge export/preflight preserves them,
  so a cartridge carrying looks repopulates the Director picker offline (the
  showcase cartridge ships a `Warm cymatics` look as an example).
- Measured diagnostics: actual frame-rate / frame-time smoothing from the
  private preview's animation frames, rendered particle count, and adaptive
  quality state (`fixed-high`, `fixed-low`, or `auto` active/reduced). High mode
  is reported and rendered at the full 6,400 pool and is never silently reduced.
- The Director preview now unmounts and remounts when switching between renderer
  families (pooled Living Worlds vs authentic Effects Lab) instead of asking the
  pooled renderer to update into a lab scene.

### Real-browser verification

Run with Chromium 1243 through the shipped Playwright module (offline, loopback
only):

```sh
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs \
CHROMIUM_EXECUTABLE_PATH=/path/to/chrome \
node scripts/effects-lab-comparison-check.ts
```

The harness now fixes its ephemeral-port host check, renders all 10 comparison
cases (42 matched original/integrated screenshots across worlds and transition
progress), exercises the real `/stage` route for welcome, black-hole, gravity,
cymatics, electromagnetic and farewell, and then drives the real Director panel.
Assertions verified in the browser run:

- every audience page stacks all eight canvases with `inset: 0` (hidden inactive
  layers are allowed by intentional `display: none`);
- Gravity enters `universe="false"`, `art="gravity"`, hides universe/atmosphere
  and has **alpha 0** in the cleared universe canvas (no retained geometry);
- Cymatics reports its warm `rgb(33, 24, 14)` source background;
- farewell particle typography hides the ordinary presentation overlay
  (`opacity: 0`);
- Director panel starts collapsed, exposes every control, reports measured
  FPS/frame time/rendered particles/quality, persists a saved look in
  `localStorage`, and Replay Transition reveals the selected governing field.

Evidence is written to `.stagemind/effects-lab/comparison-evidence.json` with
screenshots under `.stagemind/effects-lab/screenshots/`. The automated browser
run is a regression check; Mark's eye on the physical laptop remains the final
visual gate.

### Test results

- `npm run check` (with `STAGEMIND_TEST_LAN_IP=192.168.1.129`) → **853 tests,
  848 pass, 5 named skips, 0 fail, typecheck clean**.
- Added regressions for: inactive-layer clearing and Gravity dataset/alpha,
  authentic Cymatics/vignette CSS, glyph title suppression, smooth numeric
  tweening, measured diagnostics and High-mode non-reduction, interrupted and
  rapidly retargeted transitions, transition replay, luminosity/trail schema,
  saved-look validation/Web Stage staging/production portability, the collapsible
  Director panel and its absence from the audience page.
