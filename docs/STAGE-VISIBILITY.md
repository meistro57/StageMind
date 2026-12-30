# Stage Visibility and Projection Readability (Mission 031)

Status: implemented and verified offline in headless Chromium (`scripts/stage-visibility-browser-check.ts`) and Node unit tests (`tests/visual-contrast.test.ts`, `tests/stage-client.test.ts`, `tests/production-runtime.test.ts`). No paid API calls, microphone capture, or physical projector/HDMI hardware checks were run by automation.

## Root causes resolved

1. **Invisible SVG foreground text (`client/visual.js`)**: `bar`, `line`, `counter`, `timeline`, `progressive-text`, and unauthored `sketch` `<text>` elements omitted an explicit `fill` attribute, causing SVG to default to `#000000` (contrast `1.08:1` on StageMind's `#120c07` stage and `1.05:1` on Studio's `#0b0805` preview).
2. **Low-contrast secondary and provenance labels (`client/visual.js`)**: Provenance metadata, counter labels/targets, timeline notes, and image alt captions used hardcoded `#666` (`3.38:1`) and `#555` (`2.60:1`), failing WCAG AA contrast on dark stages; `node-link` nodes used 18px-radius circles (`#4f83cc`, `3.85:1` contrast with white text) that overflowed multi-word labels.
3. **Missing scene title & context on visual slides (`client/hive.css`, `client/stage.js`)**: `body[data-canvas="true"] #stage { visibility: hidden; }` hid the slide number, title, and body for all visual slides, leaving declarative charts and bullet lists floating without presentation context.
4. **Stale scene visuals across slide navigation (`server/stage.ts`, `server/production-runtime.ts`)**: `activate()` initialized `state.canvas` to the opening scene's visual, and `materialise()` left that `state.canvas` in place across `next`, `previous`, `goto`, and `goto-scene`, shadowing subsequent scenes' `visualId` (or keeping a visual up on text-only scenes).

## Design and fixes

- **Theme-aware visual tokens (`client/visual.js`, `client/hive.css`)**:
  - Every rendered SVG `<text>` element now specifies a theme-aware `var(--visual-*, fallback)` colour (or preserves its explicitly authored `sketch` palette token).
  - Living Hive (`:root`), Projector High-Contrast (`[data-hive-contrast="projector"]`), and dark Web Stage SVG frames (`.ws-svg-canvas-frame`, including inside the light `ivory-atelier` theme) bind `--visual-ink`, `--visual-ink-soft`, `--visual-ink-dim`, `--visual-axis`, `--visual-accent`, `--visual-accent-warm`, `--visual-line-stroke`, `--visual-node-fill`, `--visual-node-stroke`, `--visual-node-ink`, and `--visual-edge-stroke`.
  - Standalone SVG rendering without external stylesheets falls back to high-contrast dark-stage defaults (`#f6e9d2` primary ink, `#dbc6a6` soft ink, `#c7b08e` provenance — `9.27:1` to `16.19:1` against `#120c07`).
  - Explicitly authored `sketch` colours (`gold`, `sun`, `amber`, `accent`, `danger`, `ok`, `dim`, `muted`, `paper`, `transparent`) remain preserved verbatim; `SKETCH_PALETTE.muted` is brightened from `#666666` (`3.38:1`) to `#8f97a6` (`6.61:1`).
- **Component readability audit (`client/visual.js`)**:
  - `progressive-text`: projector-sized typography (`28px`/`24px`/`21px` by line length), honey bullet markers, animated and reduced-motion parity.
  - `node-link`: balanced centered rows, rounded-pill `<rect>` nodes sized dynamically to label width with `#fff8ec` text on `#275498` fill (`7.48:1`) and `#9bc0f5` borders (`9.98:1`).
  - `bar`, `line`, `counter`, `timeline`, `image`: high-contrast text, axes, points, notes, and alt captions with non-overlapping layout; `counter` (`190px`) and `sketch` framing gutters (`+160×+80`) remain backward-compatible with spatial inspection tests.
  - Optional `omitDuplicateTitle` suppresses a duplicate SVG component heading when the audience header already shows the identical scene title, while keeping distinct visual titles (`Three Sparks of Awakening`, `The Awakening Cycle`, multi-component charts) visible.
- **Contextual slide header vs unobstructed full-canvas visuals (`client/stage.js`, `client/hive.css`)**:
  - Declarative slide-attached visuals in `slides` mode render with `data-canvas-layout="contextual"`, showing the slide number, Fraunces display title, and brief subtitle in a clean header band above `#canvas` (zero overlap; SVG scales cleanly up to `1600px` on 1920×1080 projectors).
  - Full-canvas visuals (`live-sketch` and pure `sketch` documents) render with `data-canvas-layout="full"`, keeping the entire viewport unobstructed and keeping `#canvas.innerHTML` byte-identical to `renderVisual(...)`.
  - Cartridge Studio live preview (`client/studio.css`, `client/studio.js`) mirrors the non-overlapping top header + visual layout for declarative visuals, honors `prefers-reduced-motion`, and leaves full-bleed Living Worlds intact.
- **Scene visual navigation (`server/stage.ts`, `server/production-runtime.ts`)**:
  - `deckFromProduction()` attaches `visualSteps` to each slide; `materialise()` transitions `state.canvas` to the target slide's visual (or `null` for text/world-only scenes) while preserving an active `live-sketch` across slide moves.
- **Safety and isolation preserved**:
  - `STOP` (atomic `stopped` + `blackout` + `muted`), `blackout`, `blank`, `demo`, and `mute` retain full precedence and clear/hide `#canvas` and `canvasLayout`.
  - Private speaker notes, briefings, and director notes never appear in audience DOM or `/api/stage/visual/<id>` responses.
  - Studio draft edits and preview navigation never touch the active audience `/stage`.

## Verification

```sh
npm run check
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/stage-visibility-browser-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/studio-playback-and-nav-browser-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/studio-playback-lifecycle-browser-check.ts
```

Offline machine evidence and Chromium screenshots are recorded in:
- [docs/stage-visibility-browser-evidence.json](stage-visibility-browser-evidence.json)
- [docs/studio-playback-nav-browser-evidence.json](studio-playback-nav-browser-evidence.json)
- [docs/studio-playback-lifecycle-browser-evidence.json](studio-playback-lifecycle-browser-evidence.json)
- `docs/assets/stage-visibility/` (Workshop lessons 01/11/19 at 1280×720, Lesson 01 at 1920×1080 Projector High-Contrast + reduced motion, Awakening Minds scenes 1–3, Bar/Counter/Timeline/Full-Canvas Sketch component audits, Cartridge Studio live previews, Node Composer compiled preview, Workshop 43-node multi-row grid layout, and Node Composer fullscreen + minimap view).
