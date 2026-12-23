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

**Reuse permission:** the upstream repository declares no licence file. The StageMind
renderer is an original implementation that reproduces the source algorithms and
parameters verbatim; no upstream code or assets are copied into the repository. The
pinned HTML is used only as a local reference for the comparison harness.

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

- `npm run check` → **830 pass / 0 fail** (835 tests, 5 skipped), typecheck clean.
- New/updated tests cover: the source specialized-field dispatch, the showcase
  cartridge preflight, and a stepping smoke test across all fifteen governing fields
  plus the gravity art mode (proving the biology layer does not reference a missing
  Canvas 2D method).

## Comparison harness and remaining gaps

`scripts/effects-lab-comparison-check.ts` renders the pinned original and the
integrated renderer side by side at 1280×720, drives each to the same governing
field/quality, and captures screenshots at equivalent transition stages
(0/25/50/75/100%) plus motion evidence into `.stagemind/effects-lab/`.

**Honest gap:** this execution environment has no Chromium/Playwright installation, so
the browser harness has not run and no screenshots were produced. Visual parity is a
release gate that only Mark's eye can close on his Pop!_OS laptop. Passing
`npm run check` does not establish parity.
