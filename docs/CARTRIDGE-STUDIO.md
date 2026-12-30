# Cartridge Studio (Mission 026)

Status: implemented and verified offline on 2026-12-23. Version 0.13.0.
No paid API call, microphone acquisition, physical HDMI/PipeWire measurement or
live GPT-Live session was performed by the automated checks.

## Design principle

**Build the presentation in Studio, rehearse it privately, perform it confidently on Stage.**

Cartridge Studio is a dedicated responsive authoring workspace at `/studio`,
using the existing Living Hive honey theme and the production visual renderers.
It edits an isolated draft on disk and never commands the live stage.

## 1. Workspace

Open `/studio` on the loopback server (or `http://127.0.0.1:3000/studio`). The
Director console also links to it from the top bar.

- Scene navigator with add, duplicate, delete and reorder.
- Central live preview with fullscreen mode and immediate updates.
- Context-sensitive inspector tabs: Scene, AI, Assets and History.
- Multitrack timeline (visual, narration, music, sound effects, GPT-Live and
  interactive cues) with transport, zoom, scrubbing, draggable clips, clip
  trimming, waveform previews, scene boundaries, crossfade overlays, cue
  markers, loop regions and authoritative wall-clock transport.
- Asset library with local import, previews, metadata, missing-reference and
  duplicate (SHA-256) detection, waveform preview and safe removal.
- Save, autosave, undo, redo, validation, export, publication, duplication as a
  new cartridge and history restore.
- Keyboard shortcuts: `Ctrl/Cmd+S` save, `Ctrl/Cmd+Z` undo,
  `Ctrl/Cmd+Shift+Z` redo, `Space` play/pause, arrow keys previous/next scene,
  `F` fullscreen preview.

The preview uses `client/visual.js` (`mountVisual`) for declarative visuals and
the trusted Living Worlds / Effects Lab renderers (`client/living-scenes.js`,
`client/living-lab.js`) for particle worlds; it does not create simplified
duplicates. Declarative visuals inherit theme-aware high-contrast foreground
tokens from `client/hive.css`, display non-overlapping scene titles above the
visual canvas (matching `/stage` contextual layout), and honor
`prefers-reduced-motion` (see [STAGE-VISIBILITY.md](STAGE-VISIBILITY.md)).

## 2. Scene and visual editing

Each scene can edit:

- stable scene id (unchanged on reorder), title, body/subtitle;
- inline visual document reference;
- Living World / particle effect, preset, parameter JSON and saved Effects Lab
  look (existing `stagemind.effects-lab-looks.v1` looks are imported into the
  draft's `studio.looks` when available);
- background, typography (family, size, colour, alignment);
- duration, manual/timed advancement, transition style and duration;
- presenter notes (director-only, never in audience payloads);
- interactive elements (AI prompt, poll, reveal, link);
- scene audio assignment (music asset, loop, persistent, music-only
  intermission, volume, crossfade) and narration script/audio.

All preview edits update the local draft and preview immediately. Nothing sends
a stage command.

## 3. Multitrack timeline

`server/studio.ts` exposes pure scheduling helpers:

- `computeSceneSpans(manifest)` derives cumulative spans from studio scene
  durations and advance modes.
- `buildTimelineSchedule(manifest)` projects tracks and clips from scene
  visuals, narration fixtures, production audio cues and studio cues. Scene
  `scene-exit` offsets are relative to the scene end.
- `snapTimeMs` snaps to scene boundaries or a time grid within a threshold.
- `trimClip` trims clip edges with a minimum duration.
- `computeWaveform` parses PCM16 WAV fixtures and falls back to deterministic
  hash bars for other audio, exposed as `/api/studio/waveform`.

The browser transport is a wall-clock module (`client/studio-core.js`), not an
animation-frame counter. Rehearsal uses the server's wall-clock session clock.

Interactive playback in Cartridge Studio supports both conventional and
graph-owned cartridges:

- **Play / Pause / Resume / Stop / Seek / Prev / Next**: pressing Play starts
  the wall-clock transport and moves the timeline playhead continuously (even
  across autosave/duration updates); clicking the timeline ruler or a scene in
  the scene list seeks the playhead and preview cleanly; graph-owned cartridges
  keep full playback, scrubbing, and clip inspection unlocked while keeping
  structural edits locked to Node Composer.
- **Manual vs timed advancement**: scenes with `advance: "manual"` hold cleanly
  at the end of their span with an explicit `#studio-playback-status` badge
  until the operator clicks **Next** or presses **Play** to continue; scenes
  with `advance: "timed"` advance automatically across boundaries.
- **Visual transitions & animations**: navigating or advancing between scenes
  replays SVG/CSS transitions and visual reveal animations from the start of
  the scene (suppressed cleanly under `prefers-reduced-motion: reduce`).
- **Local rehearsal audio cues & lifecycle guarantees**: Studio plays authored
  scene music beds, scene narration, and timed music/narration/SFX cues locally
  from `/api/studio/asset?...` using isolated browser `<audio>` elements
  tracked in a unified active set with a Studio-only mute toggle
  (`#studio-audio-mute`) and truthful status/error reporting (`playing`,
  `muted`, `blocked`, `missing`, `error`). Every playing audio element obeys
  Pause, Stop, Mute, authored `action: "stop"` cues (including cues without
  `assetId`), draft switching, rehearsal termination, playback completion, and
  page teardown (`pagehide`/`beforeunload`), and stale async `play()`/`error`
  callbacks are ignored. Local transport and server-backed Rehearsal maintain
  strictly exclusive playback ownership (`playbackOwner`) with generation/session
  fencing across async start/poll/control/stop/AI calls and draft switches,
  while never touching `/stage` or live show-audio ownership.

## 4. AI presentation configuration

The optional production `studio.ai` block stores presenter-facing personality
instructions, presentation knowledge, per-scene context, interaction rules,
allowed presentation actions, voice preferences, discussion prompts and
rehearsal instructions. Validation rejects unknown or forbidden actions; STOP,
mute, blackout and private mode remain outside AI control.

`POST /api/studio/drafts/<id>/ai/simulate` and
`POST /api/studio/rehearsal/ai` run a deterministic offline simulator labeled
`provider: "offline-simulation"`, `network: false`, `paid: false`. No provider
is contacted. Existing Director authorization and safety controls are
unchanged.

## 5. Draft isolation, versioning and publication

Drafts live outside the production directory under `STUDIO_DIR` (default
`.stagemind/studio/`):

```text
.stagemind/studio/
  drafts/<draftId>/draft.json
  drafts/<draftId>/assets/{media,references}/...
```

- `POST /api/studio/drafts/create` starts a new editable draft.
- `POST /api/studio/drafts/from-production` copies an installed production and
  its declared assets into a draft; the installed production is untouched.
- `POST /api/studio/drafts/import` imports a `.stagemind` archive into a draft.
- Saves are atomic and expected-revision fenced; `autosave` records a recovery
  point. Undo/redo and bounded revision history are stored server-side.
- Validation reuses `preflightProduction` against the draft asset mirror plus
  missing-asset and duplicate checks.
- `POST /api/studio/drafts/<id>/publish` validates, stages, writes atomically
  with a backup for replacement, and never activates, moves or clears STOP on
  the live show. An active production id is refused; publish under a new id.
- `GET /api/studio/export?id=<draftId>&includePrivate=1|0` uses the existing
  cartridge packer. Sanitized exports remove briefing, director notes, scene
  notes and authored Studio AI presenter/knowledge text.
- Duplicate as new creates a separate draft with a new production id and
  copied assets.

## 6. Rehearsal mode

`server/studio-rehearsal.ts` owns isolated rehearsal sessions with an injected
wall-clock time source. It provides:

- presentation clock, scene progress, timed or manual advancement;
- presenter notes, rehearsal instructions and discussion prompts;
- upcoming cues before the current cursor;
- mixer configuration monitor and visual/world/transition monitor;
- simulated AI turns (accepted rehearsal actions move only the rehearsal
  cursor);
- bounded event log with pause/resume/seek/previous/next/goto/reset;
- loop-region wrapping and automatic completion latch.

The rehearsal manager has no reference to the live stage, bus, production
runtime or soundstage holder. Tests assert the live stage state and bus are
untouched.

## 7. Demonstration project

`examples/productions/curiosity-engine-studio/` is **The Curiosity Engine:
Studio Edition** — eight scenes covering authentic SVG visuals, Living Worlds /
Effects Lab particle renderers, four ambient music beds, narration fixtures,
three sound effects, ducking, crossfades, a music-only intermission, timed and
manual advancement, interactive AI placeholders, presenter notes and
visual-synchronised cues. All WAV fixtures are original offline procedural
synthesis generated by `scripts/generate-curiosity-engine-audio.ts`.

## 8. API summary

Director-authenticated and origin-checked routes:

```text
GET    /api/studio/drafts
POST   /api/studio/drafts/create
POST   /api/studio/drafts/from-production
POST   /api/studio/drafts/import
GET    /api/studio/drafts/<id>
POST   /api/studio/drafts/<id>/save | undo | redo | validate | publish | duplicate | restore
GET    /api/studio/drafts/<id>/history | timeline | validate | assets
POST   /api/studio/drafts/<id>/assets?filename=...
DELETE /api/studio/drafts/<id>/assets?path=...&detach=0|1
POST   /api/studio/drafts/<id>/ai/simulate
GET    /api/studio/asset?draftId=...&path=...
GET    /api/studio/waveform?draftId=...&path=...
GET    /api/studio/export?id=...&includePrivate=0|1
POST   /api/studio/rehearsal/start | control | ai | stop
GET    /api/studio/rehearsal?sessionId=...
```

## 8a. Node Composer workspace & Creator Experience (Mission 029 & 030)

The Studio toolbar exposes a **Node Composer** workspace for typed linear show
graphs. It builds a show from typed Start, Scene, Visual, Living World, Audio
cue and End nodes, validates/compiles deterministically into the existing
production format and previews with the real visual renderers. Mission 030
enhances first-time creator usability across both workspaces:

- **Direct draft identity editing**: edit **Show title** and **Production ID**
  in the Studio header for both conventional and graph drafts.
- **Contextual help & optional first-run guided tour**: non-blocking first-run
  welcome strip, collapsible **Help & shortcuts** Quick Guide drawer, and a
  5-step interactive guided tour replayable anytime from the top bar.
- **Upgraded Node Composer ergonomics**: two-column color-coded typed ports
  (`Flow`, `Visual`, `World`, `Audio`), click-or-drag wiring with live
  rubber-band preview and target compatibility highlighting, clickable/deletable
  wires, collision-free node spawning, **Tidy** auto-layout, **Center** selected
  node, full-graph **Fit**, node search filter, actionable **Fix:** validation
  hints, and an always-visible compilation/save status pill.
- **Data-loss, concurrency & layout fixes**: all draft mutations (save, compile,
  asset import/delete, undo/redo/restore, validate, export, publish) run through
  a single deadlock-free FIFO per-draft mutation queue bound to the originating
  draft ID and monotonic edit generation so delayed responses never overwrite
  newer local edits, clear `dirty` prematurely, hijack another draft, or wedge
  the queue after 409/422/network errors; Node Composer compilation atomically
  preserves all permitted non-graph-owned manifest edits (`studio.ai`,
  `briefing`, `directorNotes`, presentation settings, looks, custom metadata,
  `title`, `id`) while keeping graph-owned fields strictly authoritative and
  never claiming `Compiled & saved` if persistence fails; long multitrack
  timelines scroll cleanly without horizontal page overflow on desktop
  (`1440×900`) and laptop (`1280×760`) displays; progressive-text visuals render
  step text reliably in both motion and reduced-motion modes.

Graph-enabled drafts use the graph as the single source of truth for compiled
fields; scene/timeline editors are locked in Cartridge workspace and generic
saves that change graph-owned fields are refused. Explicit **Create node graph**
migration leaves legacy drafts untouched until chosen. Cartridge export/import
round-trips the editable graph with private graph fields sanitized. Authoring
still never activates the live show. See [NODE-COMPOSER.md](NODE-COMPOSER.md)
and [STAGEMIND-WORKSHOP.md](STAGEMIND-WORKSHOP.md).

## 9. Limits and deferred functionality

- Studio local rehearsal audio plays authored cues and scene beds privately in
  the Studio browser via isolated `HTMLAudioElement` instances (simple volume,
  loop, and mute) and never claims live `/stage` show-audio ownership. Full
  4-channel Web Audio mixing, live speech ducking, and equal-power crossfade
  ramps run on the live `/stage` Living Soundstage engine; Rehearsal displays
  the mixer configuration rather than running a second live mixer. Headless
  browser tests verify `<audio>` playback state and resolved WAV URLs, while
  physical speaker / HDMI / PipeWire output remains owner-verified on hardware.
- Interactive AI cues during Studio/Rehearsal playback run through the offline
  deterministic simulator (no paid GPT-Live API calls).
- The timeline is the authoritative cue position editor for `studio.cues` and
  saved overrides for derived audio cues; production `audio.cues` themselves
  remain the Stage runtime source and are edited through scene audio fields.
- No video editing/transcoding; supported local video files are previewed as
  assets only.
- No paid-provider call, live GPT-Live session, microphone acquisition or
  physical projector/HDMI/PipeWire test was run.
- Drafts are local to the server machine; no multi-user collaboration lock is
  implemented beyond draft revision fencing.
- `docs/studio-browser-evidence.json` and
  `docs/studio-playback-nav-browser-evidence.json` record the offline machine
  evidence; run `PLAYWRIGHT_MODULE=... node scripts/studio-browser-check.ts`
  and `PLAYWRIGHT_MODULE=... node scripts/studio-playback-and-nav-browser-check.ts`
  on an environment with Chromium/Playwright to refresh browser screenshots and
  interaction evidence.

## 10. Verification

- `npm run typecheck`
- `node --test tests/studio-timeline.test.ts tests/studio.test.ts tests/studio-rehearsal.test.ts tests/studio-http.test.ts`
- `npm run check`
- Existing audio integrity and Living Soundstage tests remain green.
- Browser interaction script: `scripts/studio-browser-check.ts`.
