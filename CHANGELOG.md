# Changelog

## Unreleased — Stage Visibility and Projection Readability (Mission 031)

- Fixed invisible SVG foreground text on dark Stage, Studio, and Node Composer canvases (`client/visual.js`, `client/hive.css`): every rendered `<text>` element across all 8 visual component kinds (`bar`, `line`, `counter`, `timeline`, `progressive-text`, `node-link`, `image`, `sketch`) now uses theme-aware `var(--visual-*, fallback)` defaults instead of falling back to SVG black (`#000`), while preserving explicitly authored `sketch` palette colours.
- Audited and upgraded contrast and projector legibility across all visual components: raised provenance and secondary label contrast from `#666`/`#555` (`2.6–3.4:1`) to WCAG AAA (`>= 7.0:1`), upgraded `progressive-text` typography with honey bullet markers and responsive sizing, redesigned `node-link` nodes into dynamically sized high-contrast rounded pills (`7.48:1`) in balanced rows, brightened `SKETCH_PALETTE.muted` (`6.61:1`), and bound `--visual-*` tokens for Living Hive dark, Projector High-Contrast, and Web Stage dark SVG frames.
- Restored readable scene titles, slide numbers, and presentation context above slide-attached declarative visuals on `/stage` (`data-canvas-layout="contextual"`) with projector-friendly scaling up to `1600px` wide, while keeping full-canvas `sketch`/`live-sketch` visuals (`data-canvas-layout="full"`) completely unobstructed and deduplicating identical SVG headings (`omitDuplicateTitle`).
- Updated Cartridge Studio live preview (`client/studio.css`, `client/studio.js`) to place the scene header cleanly above declarative SVG visuals without overlap, honor `prefers-reduced-motion`, and keep Node Composer compiled previews crisp and legible.
- Fixed scene visual transitions in `server/stage.ts` and `server/production-runtime.ts` so advancing across scenes (`next`, `previous`, `goto`, `goto-scene`) updates `state.canvas` to the target scene's visual (or clears it on text/world-only scenes) while preserving an active `live-sketch`.
- Added offline WCAG foreground/background contrast regression tests (`tests/visual-contrast.test.ts`), stage layout & scene visual transition tests (`tests/stage-client.test.ts`, `tests/production-runtime.test.ts`), and Chromium visual verification (`scripts/stage-visibility-browser-check.ts`, `docs/stage-visibility-browser-evidence.json`, `docs/STAGE-VISIBILITY.md`) covering all 19 Workshop lessons, all 3 Awakening Minds scenes, all 8 visual components, normal & reduced-motion rendering, Studio/Composer previews, and STOP/blackout/blank/demo/mute/private/draft isolation boundaries.
- Fixed and verified interactive playback in Cartridge Studio (`client/studio-core.js`, `client/studio.html`, `client/studio.css`, `client/studio.js`):
  - Fixed `createTransportClock.setDuration()` so autosave/timeline redraws while playing preserve elapsed playback time instead of rewinding the clock.
  - Enabled timeline ruler scrubbing, scene-click seeking, clip selection, and full transport controls (Play, Pause, Resume, Stop, Prev/Next) on graph-owned cartridges without dimming the workspace or unlocking graph-owned structure edits.
  - Added local isolated rehearsal audio cue/bed playback (`/api/studio/asset?...`) with a Studio mute toggle (`#studio-audio-mute`) and live playback status badge (`#studio-playback-status`) reporting playing, manual-hold, muted, blocked, missing, or decode errors; wired Rehearsal mode to synchronize the live preview, scene transitions, playhead, and local audio cues without ever touching `/stage` or live show-audio ownership.
  - Honored `advance: "manual"` scene holds (pauses cleanly at scene boundaries with clear status until Next/Play continues) vs `advance: "timed"` automatic scene advancement, replaying SVG/CSS scene transitions on navigation while respecting `prefers-reduced-motion`.
- Upgraded Node Composer canvas zoom, pan, layout, and workspace ergonomics (`client/node-composer.js`, `client/node-composer.d.ts`, `client/studio.html`, `client/studio.css`, `client/studio.js`):
  - Normal mouse wheel now zooms smoothly toward the pointer; trackpad pinch (`ctrlKey`/`metaKey` wheel) zooms toward the pointer; two-finger horizontal scroll and `Shift+wheel` pan; middle-mouse drag (`button === 1`) and `Space+drag` pan anywhere including over nodes and wires without triggering browser autoscroll.
  - Verified `+`, `-`, `100%`, `Center`, and `Fit` viewport transformations, and added an optional landscape **Multi-row** automatic layout (`autoLayoutGraph(graph, { mode: 'grid' })`), **Fullscreen** canvas mode (`Escape` to exit) with a floating viewport toolbar, and a navigable top-right **Minimap** (`Map` toggle, click/drag to jump viewport).
  - Bounded `.composer-edge-list` and `.composer-node-list` with independent scrolling and `overscroll-behavior: contain` so 43-node / 42-edge graphs never stretch the workspace; verified guided tour does not intercept canvas controls.
- Added unit tests (`tests/studio-timeline.test.ts`, `tests/node-composer-client.test.ts`) and interactive Playwright Chromium verification (`scripts/studio-playback-and-nav-browser-check.ts`, `docs/studio-playback-nav-browser-evidence.json`) covering both Awakening Minds (11 nodes, 3 scenes) and the 19-lesson StageMind Workshop (43 nodes, 19 scenes).
- Hardened Studio playback and rehearsal lifecycles (Mission 031.1, `client/studio.js`):
  - Tracked every created local `HTMLAudioElement` (bed, narration, SFX, timed music cues, timed narration cues) in a unified active set (`playbackAudio.activeElements`) with monotonic audio epochs so Pause, Stop, Mute, draft switches, rehearsal termination, playback completion, and page teardown (`pagehide` + `beforeunload`) silence every element with zero leaks, and stale `play()`/`error` callbacks never clobber new sessions or keep playing late.
  - Handled authored `action: "stop"` cues (including cues without `assetId` in `studio.cues` or `audio.cues`) consistently across both local transport and rehearsal playback.
  - Isolated rehearsal sessions across draft loads/switches (`loadView`, `loadDraft`, `createDraftFromServer`): switching drafts synchronously clears polling/state/UI, stops all local audio, and terminates the previous server-side rehearsal session.
  - Bound rehearsal `start`, `poll`, `control`, `stop`, and `ai` async responses to originating `(draftId, draftSessionId, sessionId, generation)` plus monotonic poll/control sequence numbers so delayed or out-of-order responses, rapid mode switches, and A → B → A draft round-trips are discarded cleanly (and orphaned server sessions are stopped).
  - Enforced exclusive playback ownership (`playbackOwner: 'none' | 'transport' | 'rehearsal'`) so local transport, timeline scrubbing, keyboard shortcuts, and server-backed rehearsal never run or compete simultaneously.
  - Added deterministic Chromium audio-element & async-race regression suite (`scripts/studio-playback-lifecycle-browser-check.ts`, `docs/studio-playback-lifecycle-browser-evidence.json`).

## Unreleased — StageMind Creator Experience (Mission 030)

- Overhauled Node Composer usability in `/studio`: two-column left-input / right-output color-coded typed ports (`Flow`, `Visual`, `Living World`, `Audio`) with exact socket wire anchors, port legend, click-or-drag wiring with live rubber-band preview and target compatibility highlighting, clickable/selectable/deletable canvas wires, collision-free node placement, **Tidy** auto-layout, **Center** selected node, zoom-toward-cursor, full-graph **Fit** down to 8% for large graphs, node search filter, always-visible compilation/save status pill, and actionable `Fix:` hints with canvas error badges.
- Added contextual help and onboarding to Cartridge Studio: collapsible **Help & shortcuts** Quick Guide drawer, non-blocking first-run welcome banner, an optional 5-step **Guided tour** replayable from the top bar, and direct **Show title** & **Production ID** editing in the Studio header.
- Fixed real creator-workflow bugs uncovered during the 16-lesson workshop walkthrough: importing an audio asset no longer wipes unsaved in-memory `nodeGraph` edits, `progressive-text` SVG visuals now render step text when motion is enabled, 16+ scene multitrack timelines no longer cause horizontal page overflow, the timeline ruler aligns with tracks/playhead, duplicate topbar version badges are removed, and 1280px laptop layouts keep a balanced 3-column workspace.
- Expanded **StageMind Workshop — Build a Cartridge** from 16 to 19 lessons with the **Awakening Minds** three-scene practice project and added the standalone compiled & editable `examples/productions/awakening-minds-practice/` reference cartridge (3 scenes, 11 nodes, 10 typed edges, `emergent-network` Living World, `node-link` visual, original procedural WAV fixtures, and director-only private notes).
- Added offline regression tests and desktop (`1440×900`) / laptop (`1280×760`) Playwright browser verification (`scripts/creator-experience-browser-check.ts`, `docs/creator-experience-browser-evidence.json`) confirming sanitized/private round-trips, authoring isolation, and STOP/blackout/mute/private boundaries.
- Hardened Studio save, asset-import, and graph-compilation concurrency and persistence (Mission 030.1):
  - `saveDraft()` tracks an exact monotonic edit generation and originating draft ID, never overwrites newer local edits from late responses, clears `dirty` only when the latest edit generation is acknowledged, and reschedules saves for newer edits.
  - `importSelectedAsset()` (and asset removal) binds each request to its originating draft ID, prevents late responses from modifying or hijacking a different draft, serializes with in-flight saves/compiles, and merges updated asset metadata without overwriting incomplete graphs or any other unsaved manifest edits made before or during upload.
  - `POST /api/studio/drafts/<id>/graph/compile` atomically validates and persists optional `title` and `id` alongside compiled graph output in one revision bump; `compileComposerGraph()` prevents concurrent compiles, waits for in-flight saves/uploads, preserves local edits on 409/rejection or mid-compile edits, and never displays `Compiled & saved` when persistence fails.
- Eliminated circular draft-mutation deadlocks and preserved full non-graph manifest metadata on compilation (Mission 030.2):
  - Replaced peer promise cross-awaits in `client/studio.js` with a single FIFO per-draft serialized mutation queue (`enqueueDraftMutation`) covering save, compile, asset import/delete, undo, redo, restore, validate, export, and publish — mathematically eliminating circular waits, recovering cleanly after HTTP 409/422 or network aborts, and preserving draft boundaries across A → B → A draft switches.
  - Extended `POST /api/studio/drafts/<id>/graph/compile` and `StudioService.compileGraph()` to accept an optional client `manifest` snapshot, atomically preserving all permitted non-graph-owned fields (`studio.ai`, `briefing`, `directorNotes`, `studio.presentation`, `studio.looks`, `audio.mixer`/`presets`/`transitions`, custom metadata, `title`, `id`) while strictly keeping graph-owned fields and server-managed disk asset lists authoritative and validated before writing.

## Unreleased — Node Composer foundation (issue #78)

- Added a Node Composer graph workspace/tab inside `/studio`: closed typed graph schema v1 (Start, Scene, Visual, Living World, Audio cue, End), accessible node/edge editing, pan/zoom/fit, validation panel and real visual-renderer preview.
- Added pure deterministic graph validation/compilation into existing production fields with preflight, stable IDs, graph-owned field locking, explicit legacy migration, failed-compile atomicity and preserved unrelated assets/private notes/metadata.
- Added graph round-trip through the existing cartridge service with sanitized private-field handling, demo valid/invalid graph fixtures, compiled offline demo production and regression/browser-check coverage.

All notable changes to StageMind are recorded here. The application version is
read from `package.json`.

## Unreleased

### Show-control resilience

- Pocket Remote reconnects after the server or Wi-Fi drops. Previously an
  unreachable server threw inside the error handler and no retry was scheduled.
- Pocket Remote detects a silently dead link, and reconnects at once when the
  phone wakes or rejoins the network.
- STOP is repeated until confirmed on the phone and in Director, and reports
  `STOP NOT CONFIRMED` if it never lands. In Director it is no longer dropped
  while another command is waiting for a reply.
- A quick second tap on the phone's STOP no longer clears the stop, including
  when the state stream confirms the latch before the HTTP reply; duplicate
  STOP retry loops are suppressed.
- Commands time out instead of waiting forever. Navigation is never repeated
  automatically.
- Older replies no longer overwrite newer state on screen.
- Refused, stale and changed-production commands show the correct message.
- Android: the Next volume key works again. A `data-alias` attribute hid the
  only Next button from the app; installed APKs need no update.

## 0.13.0 - 2026-12-23

### Cartridge Studio (Mission 026)

- Added a dedicated responsive `/studio` Cartridge Studio workspace with scene navigator, central live preview using the production SVG and Living Worlds renderers, context-sensitive property inspector, fullscreen preview, asset library, save/undo/redo, keyboard shortcuts and authoritative duration/clock.
- Added scene authoring for titles, body, visual documents, Living Worlds/Effects Lab particle scenes and saved looks, parameters, backgrounds, typography, transitions, durations, presenter notes, interactive elements, narration and scene audio assignments, with immediate isolated preview.
- Added a synchronized multitrack timeline for visual, narration, music, sound-effect and GPT-Live/interactive cues with play/pause/stop/seek, zoom, scrubbing, draggable cues, clip trimming, WAV waveform previews, snap-to-time/scene, crossfade overlays, cue markers and loop regions.
- Added optional production `studio` configuration: scene settings, tracks/cues, saved looks and cartridge-specific GPT-Live AI configuration (personality, knowledge, per-scene context, interaction rules, allowed safe actions, voice preferences, prompts and rehearsal instructions) with offline validation and deterministic simulation and no paid provider calls.
- Added local asset management for images, audio, supported video and documents/knowledge references with previews, metadata, safe basename handling, size limits, path traversal protection, SHA-256 duplicate detection and missing-reference reporting.
- Added isolated drafts under `STUDIO_DIR` (default `.stagemind/studio`) with atomic autosave and recovery, server-side undo/redo, bounded revision history restore, duplicate-as-new, validation via existing preflight, sanitized/private cartridge export, and atomic publish with backup that never activates or moves the active production.
- Added isolated offline rehearsal sessions with a wall-clock presentation clock, timed/manual advancement, scene progress, presenter notes, upcoming cues, mixer/visual monitors, simulated AI interactions and a bounded event log.
- Added **The Curiosity Engine: Studio Edition** editable eight-scene demonstration cartridge with original procedural audio fixtures, authentic visuals, Living Worlds renderers, ambient music, narration fixtures, ducking, crossfades, timed/visual cues, interactive AI placeholders and presenter notes.
- Added offline timeline/schema/draft/rehearsal/HTTP regression tests, a Playwright browser interaction script, machine-readable evidence and documentation. Physical HDMI/PipeWire and live GPT-Live acceptance remain pending owner validation.

## 0.12.0 - 2026-12-23

### Living Soundstage (Mission 025)

- Added a four-channel audio engine for GPT-Live voice, prerecorded narration,
  ambient music and sound effects with master volume, per-channel gain, mute,
  solo, peak/RMS meters and clipping detection. The mixer is shared by the
  audience Stage, Director Soundstage and Voice Diagnostics Lab.
- Added intelligent music ducking with configurable depth, speech detection
  threshold, attack, hold and release; ducking is driven by wall-clock time and
  measured/observed speech, not animation frames.
- Added cinematic scene audio: seamless looped beds, configurable crossfades
  and fade curves (linear, equal-power, exponential), persistent background
  music, music-only intermissions, scene-specific atmospheres and timed or
  visual-synchronised sound-effect cues.
- Extended the production/cartridge schema backward-compatibly with
  `audio.assets`, `audio.mixer`, `audio.presets`, `audio.scenes`, `audio.cues`
  and `audio.transitions`. Audio assets are validated, confined, served by safe
  asset id and packaged inside `.stagemind` cartridges; existing cartridges
  without an audio block are unchanged.
- Added the honey-themed Director **Soundstage** workspace: four-channel mixer,
  master meter and clipping indicators, audio asset browser, local audio import,
  single-track preview, loop controls, scene assignment, crossfade and ducking
  controls and saved/recalled mixer presets.
- Added the offline **Living Soundstage** demonstration cartridge with original
  procedural WAV fixtures for Midnight Honey, Gravity Well, Living Hive and
  Beyond the Known, plus sound-effect fixtures and replaceable-file guidance.
- Added an emergency master mute, server-side show-audio ownership lease to
  prevent duplicate playback across Stage windows, and safety isolation so scene
  transitions never interrupt live speech or narration.
- Added offline automated tests, `npm run audio:soundstage-check` evidence,
  before/after audio-integrity measurements and the Playwright Soundstage browser
  check (physical HDMI/browser and live GPT-Live acceptance remain owner-run).
- Updated README, production format documentation, roadmap and the Soundstage
  guide. No paid API calls were made; no changes were merged into main.

## 0.11.0 - 2026-12-23

### Audio integrity and Voice Diagnostics Lab (Mission 024)

- Added a dedicated Director **Voice Lab** workspace with real-time output
  waveform, buffer occupancy, underrun/overrun counters, PCM chunk arrival
  intervals, jitter, scheduling drift, context/input/output sample rates,
  dropped/duplicate chunks, interruption counters with reason and component,
  speech ownership/generation, main-thread performance, FPS/frame correlation,
  latency, peak/RMS and JSON diagnostic export.
- Added deterministic offline audio fixtures (60-second sine, speech-like WAV,
  synthetic 24 kHz variable-chunk PCM), a seeded jitter/burst/render-stall
  playback model and `npm run audio:integrity` evidence generation.
- Added a dedicated AudioWorklet PCM ring-buffer player with startup prebuffer,
  low/high water thresholds, adaptive jitter buffering, 24 kHz-to-context
  resampling, bounded memory overrun accounting, starvation recovery, short
  gain ramps and measured diagnostics. The existing AudioBufferSource fallback
  remains for browsers without AudioWorklet and reports unavailable counters
  honestly.
- Live speech now streams ordered PCM chunks into the worklet path while
  preserving STOP, mute, blackout/Private, cancellation, owner/generation
  fencing and duplicate/late-chunk rejection.
- Added future mixing foundations (`voice`, `narration`, `music`, `sfx`
  channel plans with gains, ducking, crossfades and master monitoring) without
  expanding into music production.
- Improved GPT-Live WebSocket handshake and connection error reporting:
  classified authentication, model access, rate limit, handshake, timeout and
  connection failures; nested error/cause/status/close-code capture where
  available; API keys and bearer/header credentials redacted; explicit
  limitation when the runtime does not expose an HTTP handshake status.
- Added offline regression tests and machine-readable evidence
  (`docs/audio-integrity-evidence.json`) plus the investigation write-up in
  `docs/AUDIO-INTEGRITY.md`.

## Earlier versions

See `docs/engineering-reference-v0.1.4.md` and the README roadmap for earlier
release history.