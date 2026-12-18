# Living Hive visual system (Mission 017 / issue #52)

StageMind now carries the Quantum Minds United **Living Hive** identity across the
audience stage, Director console and Canvas Studio. The theme is local-first:
fonts, textures and animation are bundled in the checkout and the browser makes
no external runtime requests.

## Palette and typography

The design tokens live in `client/hive.css`:

| Role | Value |
| --- | --- |
| Deep honey background | `#120c07` |
| Secondary background | `#1b120a` |
| Honey | `#f2a93b` |
| Illuminated honey | `#ffd27a` |
| Amber | `#e07b1a` |
| Wax | `#f6e9d2` |
| Violet | `#9b7bea` |
| Soft violet | `#b9a0f5` |

Typography is locally bundled as variable WOFF2 files under `client/fonts/`:

- **Fraunces** (display headings) — SIL Open Font License 1.1 (`fraunces-OFL.txt`)
- **Inter** (interface/body) — SIL Open Font License 1.1 (`inter-OFL.txt`)
- **JetBrains Mono** (metadata, keys, status) — SIL Open Font License 1.1 (`jetbrains-mono-OFL.txt`)

The font files are served by exact path (`/fonts/<name>.woff2`) from the
StageMind and Canvas Studio servers. No Google Fonts request is made at runtime.

## Hive background

`client/hive.js` extracts the reference `hive-bg` Canvas 2D animation from the
Quantum Minds United portal:

- Pointy-top hexagonal grid, radius 34, DPR capped at 2, pre-rendered grid.
- Independently illuminated honey and violet cells with soft twinkles.
- Drifting bee/firefly particles with restrained motion and pointer-aware
  highlights on the audience screen.
- Local vignette and honeycomb texture overlays, kept behind content with local
  scrims on text so decoration never obscures presentation content.
- No analytics, website behavior, audio coupling or network dependencies.

`createHiveBackground(canvas, options)` returns a bounded controller
(`start`, `stop`, `setActive`, `setConfig`, `redraw`, `destroy`, `stats`) that
cancels its single RAF loop on static mode, hidden documents and teardown.
`attachHiveBackground({ canvas, interactive })` wires the browser document,
shared preference storage and `prefers-reduced-motion`.

### Adjustable motion and contrast

Director → **Setup** → **Atmosphere & accessibility** exposes:

- **Background intensity** (0–100%) — affects cell spawn rate, lit-cell ceiling,
  particle count and glow, and propagates live to the audience stage on the same
  origin through local storage.
- **Static mode** — stops background animation and holds a deterministic still
  honeycomb frame.
- **Projector contrast** — stronger text/borders, calmer background and opaque
  panels without backdrop blur.

The operating system `prefers-reduced-motion: reduce` preference always wins and
is shown honestly in the status line. URL overrides `?hive=static`,
`?hive=animated`, `?hive-intensity=NN` and `?hive-contrast=projector|standard`
are available for review and kiosk setups. All settings are local; nothing is
sent to a provider or external service.

## Audience stage

The opening screen uses the hive canvas, honey/violet atmospheric light and
local slide scrim. The idle/offline screen shows a breathing hex mark with
“Waiting for the stage…”. Legacy slides, narration, music and Web Stage retain
their existing behaviour:

- STOP immediately hides the background and pauses its animation loop.
- Blackout, canvas overlay and active Web Stage hide the decorative layers.
- The pre-show audio preparation gesture still requires a real pointer gesture
  in the audience document and never starts narration automatically.
- Live Web Stage page themes and content are unchanged; the hive sits behind
  the stage shell only when legacy slides are showing.

## Director experience

- Six distinct workspaces retain the same IDs and navigation contract: **Show**,
  **Conversation**, **Productions**, **Rehearsal Studio**, **Setup**,
  **Diagnostics**. Each has an icon, eyebrow, title and one-line description;
  the active item has a text “Active” label in addition to colour and border.
- The persistent show strip remains outside workspaces with Previous/Next,
  Blackout, Mute, Emergency STOP and Clear stop. Red is reserved for STOP,
  dangerous actions and critical errors; state is also carried by text and
  shape.
- Panels use translucent amber resin/glass surfaces with restrained glow.
  Progressive disclosure stays in existing `<details>` help blocks.
- Pending versus live content is explicit: live canvases/drafts show a
  **Live rN** honey badge and pending drafts show a dashed violet **Pending rN ·
  Director only** badge and panel outline, alongside existing text status.
- Keyboard navigation (arrow/Home/End on the workspace rail), hash deep links,
  skip link, visible violet focus ring and Mission 015 persistent composer
  behaviour are preserved.

## Canvas Studio

The separate loopback development workspace uses the same tokens, fonts and
background engine while preserving its existing layout, controller API and
offline-only operation.

## Future compatibility (issues #54 and #55)

This mission intentionally implements none of the separate Echo Chamber,
Possibility Engine, Curiosity Engine, Imagination Engine or other laboratory
features. The design system avoids obstructing them:

- `client/hive.js` is a reusable, teardown-safe background engine that an
  interactive laboratory component can mount alongside or replace without a
  second state authority.
- Theme tokens are CSS custom properties on `:root` and can be reused by future
  trusted Web Stage components/blocks while keeping the closed registry and
  revision/scope fencing intact.
- Web Stage themes, embedded SVG/Live Sketch and Three.js components are
  untouched; future demonstrations can adopt the visual language incrementally.
- Director workspaces are defined by `data-workspace` sections, so future
  widgets can be added to the existing workspace or a new section without
  restructuring the shell.

## Verification

```sh
npm run check
node scripts/mission-014-portability-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/living-hive-browser-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/director-browser-check.ts
```

The Living Hive browser check captures screenshots under
`.stagemind/mission-017/after/` (gitignored runtime evidence) and checks:

- audience opening 1080p/720p, no overflow, animated hive canvas and local fonts;
- reduced-motion static frame and Director→audience intensity/static/contrast sync;
- all Director workspaces at 1920×1080, 1366×768, 1280×720, 1024×768 and 760px
  with no horizontal overflow, clipped controls or hidden STOP;
- visible keyboard focus, pending-versus-live badges and dashed pending panel;
- STOP hiding and pausing the hive canvas, then clearing without autoplay;
- themed Canvas Studio and unchanged offline Live Web Stage at 1080p/720p;
- zero page errors, console errors and external requests.

### Review screenshots

Selected before/after captures are committed under
`docs/assets/living-hive/`:

- Before: `docs/assets/living-hive/before/` (opening 1080p, reduced motion,
  Director landing/narrow, Conversation, Setup, pending approval, Canvas Studio,
  Live Web Stage).
- After: `docs/assets/living-hive/` (opening 1080p/720p, reduced motion, Director
  landing at 1920/1366/1280/1024/760, all six workspaces at 1366, pending
  approval, Canvas Studio, Live Web Stage at 1080p/720p).

The full PNG captures from the check run live under
`.stagemind/mission-017/before/` and `.stagemind/mission-017/after/`.

| View | Before | After |
| --- | --- | --- |
| Audience opening 1080p | ![before opening](assets/living-hive/before/audience-opening-1920x1080.jpg) | ![after opening](assets/living-hive/audience-opening-1920x1080.jpg) |
| Audience reduced motion | ![before reduced](assets/living-hive/before/audience-reduced-motion-1280x720.jpg) | ![after reduced](assets/living-hive/audience-reduced-motion-1280x720.jpg) |
| Director landing 1366 | ![before director](assets/living-hive/before/director-landing-1366x768.jpg) | ![after director](assets/living-hive/director-landing-1366x768.jpg) |
| Director narrow 760 | ![before narrow](assets/living-hive/before/director-landing-760x720.jpg) | ![after narrow](assets/living-hive/director-landing-760x720.jpg) |
| Conversation workspace | ![before conversation](assets/living-hive/before/director-workspace-conversation-1366x768.jpg) | ![after conversation](assets/living-hive/director-workspace-conversation-1366x768.jpg) |
| Pending approval interface | ![before pending](assets/living-hive/before/director-pending-approval-1366x768.jpg) | ![after pending](assets/living-hive/director-pending-approval-1366x768.jpg) |
| Canvas Studio | ![before studio](assets/living-hive/before/canvas-studio-1366x768.jpg) | ![after studio](assets/living-hive/canvas-studio-1366x768.jpg) |
| Live Web Stage | ![before web stage](assets/living-hive/before/live-web-stage-1920x1080.jpg) | ![after web stage](assets/living-hive/live-web-stage-1920x1080.jpg) |

Owner visual approval remains a separate gate before merge; see the Mission 017
report and issue #52.
