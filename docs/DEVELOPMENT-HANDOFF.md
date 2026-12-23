# Development handoff — through Mission 019A GPT-Live 1.2 audio (#59)

Baseline: Mission 014 production integration is committed at
`eb02ef9c7d46012d2f94ca6408c2cdbed2644962`; Mission 015 closeout is committed
at `ed5035fcf071fce07625e9d9125afa728e72b670`. Web Stage Slices 1–6 are committed
through Slice 6 `720eaa221dcf9fc3e5cb04133aa6dbe30fd8577f`; Slice 7 (#51) is
the local completion commit on `main` (version 0.9.0). The Mission 015 Canvas
Studio UX scope (persistent composer) is implemented as a separate follow-up
commit. Mission 017 (Living Hive visual re-theme and accessible Director
navigation, issue #52) was implemented on branch `mission-017/living-hive`
from baseline `c8c4990`; owner visual review remains the merge gate. Do not
begin Mission 016 from this closeout.

## Completed functionality through Web Stage Slice 7 (#51)

- Local-first StageMind server, deterministic stage reducer, audience `/stage`,
  Director console, paired Pocket Remote, scripted narration, ambient music,
  emergency STOP, continuity checkpoints, production cartridges, rehearsal
  studio/reassemble and declarative animated SVG visuals.
- Live AI-authored canvas: bounded `sketch` schema and deterministic renderer,
  exact-revision pending/approval, Direct mode opt-in, revision/epoch/generation
  fencing, pending history/undo, Director-authorized working-draft inspection,
  STOP/safety gating and bounded shared show tools.
- Production Director conversational canvas (Mission 014): microphone-free typed
  GPT-Live session wired to the single production live canvas, show-tool
  registry, stage reducer/SSE bus and production runtime; Canvas Studio remains
  a separate loopback development workspace.
- Explicit speech output ownership (`off` / `director` / `stage`) using
  role-targeted `live-speech` SSE frames and the shared browser player, with
  cancellation on interrupt, owner/generation/session change, stream loss,
  STOP, mute, blackout and Private.
- Production visual memory panel (opt-in local JSON): save approved drawing,
  search/list thumbnails, restore into pending preview only, exact approval still
  required. Restore never auto-publishes or overwrites approved content.
- Bounded real multi-browser rehearsal evidence: isolated production `alpha#1`
  with real Director, `/stage` and paired remote Chromium pages; 14/14 steps
  passed, including pending isolation, approval, speech owner routing, visual
  memory save/restore, rollover and STOP cancellation. Usage: 49,398 input /
  1,124 output tokens, 13 responses, estimated cost $0.057624.
- Mission 015 Canvas Studio UX: persistent chat composer anchored below the
  scrollable conversation/tool/GPT-Live feed, compact provider controls,
  collapsible example commands, auto-sizing input, preserved unsent drafts and
  offline plus real-browser persistent-composer regression coverage.
- Mission 015 closeout: version 0.8.0, full offline regression, all offline
  browser checks, portability check and this tracked handoff.
- Director UX follow-up (issue #42): task-based Show / Conversation / Productions
  / Rehearsal Studio / Setup / Diagnostics workspaces, persistent strip with
  STOP/mute/blackout/navigation in every workspace, compact provider-state
  header, first-run checklist shortcuts, hash deep links, keyboard navigation,
  preserved conversation drafts/session state, and responsive 1366/1024/760px
  layouts without horizontal scroll. Covered by offline tests plus real
  Chromium interactions; see `docs/DIRECTOR-QUICKSTART.md`.
- Director canvas workspace follow-up (issue #42 owner feedback): the existing
  visual renderer now auto-fits dense and portrait drawings to the available
  preview while preserving aspect ratio (canonical coordinates and audience
  projection unchanged), with a draggable/keyboard conversation-canvas divider,
  expanded canvas workspace (`Fit`, `Zoom In`, `Zoom Out`, `Restore`),
  preserved composer/history/draft/session state, scaled visual-memory
  thumbnails and Conversation-local `Allow AI show actions`.
- Live Sketch mode (issue #43): opt-in progressive drawing on the audience
  `/stage` for committed Direct patches within Discuss/Explore/Eli takeover
  (Preview remains default). Pure deterministic reveal planner animates changed
  outlines, lines/paths/polylines, fills and labels; unchanged artwork stays
  static and the final frame is the exact canonical document. Bounded queue and
  frame budget, bounded 0.5×–4× Director speed, pause/resume, finish instantly,
  exit, reduced-motion instant rendering and deterministic fallback batching for
  large single patches. Director controls live in Conversation with persistent
  safety controls. STOP/blackout/Private/clear/mode/production/generation changes
  cancel or settle reveals every time; duplicate/stale/out-of-order/gapped events
  and reconnects resync canonical state without replay. Session-start GPT-Live
  briefing includes approved revision/summary/intent and patch guidance
  encourages small successive validated patches; mocked A→B→C renewal extends an
  unfinished drawing without replaying prior strokes. Chromium audience-stage
  evidence: `scripts/live-sketch-browser-check.ts` (19 distinct progressive
  frames, controls, STOP cancellation, fallback/reduced motion, fit, pending
  isolation, draft/session persistence, zero auto provider/audio calls).

- Live Web Stage (epic #44, slices #45–#51): opt-in `WEB_STAGE_ENABLED=1`
  declarative page/block presentations with a closed trusted component registry,
  versioned schema and atomic revision/scope/generation-fenced transactions;
  Preview-by-default conversational authoring with Director exact-revision
  approval, rejection, pending undo and Direct mode; isolated custom-code
  sandbox disabled by default; embedded canonical SVG canvas and single-authority
  Live Sketch component; locally bundled Three.js `scene-3d` component with
  typed `patch-3d` updates, in-place WebGL preservation, explicit GPU disposal,
  context-loss recovery and static no-WebGL fallback; bounded streaming of local
  media assets; unified Director Web Stage panel (pages, focus, direct mode,
  Director-private pending refresh, approve/reject/undo); Awakening Minds
  5-page cartridge including the spatial studio; migration/rollback docs and
  release gates. Slice 7 integrated offline rehearsal passes 10 scenarios plus
  the 25-transition mount/unmount resource check (0 external requests, 0 page
  errors, 0 orphaned WebGL canvases, measured DOM/heap/listener deltas, 6
  screenshots under `.stagemind/web-stage-slice7/`). Full `npm run check` reports
  typecheck clean and 783 passing, 5 expected skips, 0 failures (with provider
  env keys unset for the offline baseline); all sixteen offline Chromium suites
  (including the Live Sketch regression) and the portability check pass.

## Mission 017 — Living Hive visual system (review branch, issue #52)

- **Baseline:** `c8c4990` on `main`; **branch:** `mission-017/living-hive`.
- **Locally bundled design system:** `client/hive.css` (palette tokens, Fraunces
  / Inter / JetBrains Mono `@font-face`, resin/glass utility classes, projector
  contrast and static/reduced-motion hooks), `client/hive.js` (extracted QMU
  `hive-bg` Canvas 2D engine: radius 34, DPR cap 2, pre-rendered grid, lit cells,
  bee/firefly particles, deterministic static frame, bounded RAF lifecycle,
  teardown, storage-synced preferences and URL overrides), and `client/fonts/`
  with local WOFF2 files plus their OFL licence texts. `server/stage-http.ts`
  serves `/hive.css`, `/hive.js` and the three font paths by exact name only.
- **Audience:** opening and idle screens use the hive background with local
  scrims so content stays legible; STOP/blackout/canvas/Web Stage immediately
  hide and pause the background; the pre-show audio gesture and all narration,
  music, Web Stage, SVG, Live Sketch and Three.js behaviour are preserved.
- **Director:** same six workspaces and control IDs, now with distinct icons,
  labels, per-workspace headers, icons for navigation, textual Active marker,
  resin/glass panels, visible focus ring and skip link; persistent STOP/mute/
  blackout unchanged; Setup → Atmosphere & accessibility controls intensity,
  static mode and projector contrast, shared with `/stage` through local storage;
  `prefers-reduced-motion` wins; Setup/Conversation/Web Stage show explicit
  pending-versus-live badges and dashed pending outlines.
- **Canvas Studio:** uses the shared hive tokens, fonts and background through
  local routes while preserving its layout, controller and loopback-only rules.
- **Future compatibility (#54/#55):** no separate laboratory/engine features
  implemented. Extension points documented in `docs/LIVING-HIVE.md`: reusable
  hive background controller, theme custom properties, untouched Web Stage
  themes/SVG/3D and `data-workspace` Director sections.
- **Verification:** `npm run check` with provider env keys unset reports
  typecheck clean and 793 tests, 788 passing, 5 expected skips, 0 failures.
  New `scripts/living-hive-browser-check.ts` passes 8/8 checks (audience
  1080p/720p, reduced motion, all Director workspaces at 1920/1366/1280/1024/760,
  atmosphere sync, pending/live interface, STOP precedence, Canvas Studio,
  unchanged Live Web Stage, zero external requests/errors). All sixteen
  documented offline Chromium suites exited 0 (director 12/12, live-sketch 3/3,
  stage-audio 3/3, Web Stage slices 1–7 including the 25-transition Slice 7
  rehearsal) and the portability check passed 44/44 checks.
- **Screenshots:** before/after PNGs under `.stagemind/mission-017/before/` and
  `.stagemind/mission-017/after/` (gitignored); selected review JPEGs under
  `docs/assets/living-hive/` and `docs/assets/living-hive/before/`.
- **Gate:** do not merge to `main` or claim visual approval until Mark reviews
  the visual results on the physical laptop/projector (issue #52).

## Mission 018 — Living Worlds Slice 2 (PR branch, issue #57)

- **Baseline:** Slice 1 (`0989ed3`) was merged through PR #58 as `15b8106`.
  Slice 2 proceeds from local commit `965231d`; final polish is committed on
  `mission-018/living-worlds-slice2` for PR against `main` (references #57,
  does not close the epic). The earlier `mission-018/living-worlds` branch is
  preserved.
- **Reviewable commits:**
  1. `91554bc` — cinematic presentation layouts (`showcase`/`cinematic`/`overlay`,
     validated overlay title/subtitle/caption, appearance, duration, fade and
     dismissal) and persistent particle transformation engine (`ease`,
     `attract`, `gather`, `dissolve`, `expand`, `vortex`, `converge`, bounded
     `0–8000 ms`, interruption/retargeting, compatible page-carrier reuse).
  2. `c681746` — biological pack (`mycelium`, `cellular-membrane`,
     `microbial-world`) and locally bundled-font `particle-typography` with
     presets, bounded populations and deterministic static fallbacks.
  3. `6e299c8` — Director live environment controls (private immediate preview,
     speed, transition type/duration, pause/resume/step/replay/reset, cinematic
     presentation controls, return to presentation) and extended typed
     conversational controls (`patch-scene` scene/action support,
     `set-presentation`, bounded AI catalog) with offline simulated AI demo.
  4. `b1fdab2` — **From Cosmos to Consciousness** (`cosmos-to-consciousness`)
     eleven-world cinematic demonstration cartridge with presenter notes,
     discussion prompts and exploratory-metaphor disclaimers.
  5. `965231d` — verification/documentation commit on the earlier branch — full
     offline checks, Slice 2 browser rehearsal with 55 repeated transitions and
     recorded frame timing/memory/canvas/disposal/STOP evidence, existing
     Slice 1 Living Worlds and Web Stage Slice 7 browser checks, updated docs
     and selected committed screenshots under
     `docs/assets/living-worlds-slice2/`.

### Final polish (branch `mission-018/living-worlds-slice2`)

- **Empty-background investigation:** the ~3.5 s blank between Gravity and
  Formation and Emergent Connections was a rendering defect, not test pacing:
  the incoming scene's frame CSS crossfade used the full multi-second
  `transition.durationMs` (3.8 s for Emergent) and faded the carried canvas
  from opacity 0. `965231d` bounded that CSS crossfade to 360 ms; final polish
  also disables page/block/canvas entry opacity animations in cinematic and
  overlay modes, attaches the carried living element before re-reading its
  projected size, spawns new particle identities on their target field, and
  clears the transition marker on completion. The old rehearsal's 1.9
  s-per-world video capture interrupted transformations and was removed; STOP
  and blackout still cancel rendering and hide the stage immediately.
- **Audience Hide Title removal:** `client/web-stage.js` no longer emits a
  `ws-pres-dismiss` button and `client/living-worlds.css` has no dismiss
  control; `client/director.html`/`client/director.js` drop the audience
  dismissal checkbox while keeping overlay title/subtitle/caption control.
  `presentation.dismissible` remains schema-accepted for legacy cartridges and
  is ignored on the audience stage; the demonstration cartridge no longer sets
  it.
- **Projector readability:** increased presentation caption/subtitle,
  showcase illustrative caption, living badge/status, callout/overlay label,
  custom caption, 3D object/axis labels and provenance/citation sizes with
  brighter ink and text shadows, preserving the cinematic palette and layout.
- **Verification:** `env -u OPENAI_API_KEY -u TEXT_PROVIDER_API_KEY npm run check`
  reports typecheck clean and `813` tests: `808` pass, `5` expected skips,
  `0` fail. `scripts/living-worlds-browser-check.ts` (slice 1), the Slice 2
  browser rehearsal and the slice 7 rehearsal remain passing. The Slice 2
  rehearsal's Gravity-to-Emergent transition continuity probe sampled 16 times
  over 4.8 s with minimum bright-pixel count 654, frame/page opacity 1 and no
  CSS entry fade; STOP hid in 9.6 ms and frame increments stopped. The 55
  transition check recorded `avg 16.666 ms` / `p95 16.8 ms` (~60 fps headless),
  one persistent canvas/renderer, `preservedPools 59`, `adaptiveDowngrades 0`,
  memory observation delta `-552441` bytes (coarse Chromium bucket) and clean
  disposal. These are offline headless observations, not physical
  projector/GPU benchmarks.
- **Audience demonstration video:** `scripts/living-worlds-demo-capture.ts`
  records `/stage` only at 1280x720 through all eleven worlds, waiting for each
  particle transformation to complete plus a comfortable hold. Output:
  `.stagemind/living-worlds-slice2/video/from-cosmos-to-consciousness-audience-1280x720.webm`
  with `.stagemind/living-worlds-slice2/demo-report.json` (gitignored; not
  committed).
- **Owner gate:** Mark approved the visual direction. Physical
  laptop/projector verification remains outstanding. Do not merge or start
  Mission 019 from this closeout; Mission 019A proceeds separately on its own
  branch from current `main` (see below). Issue #57 stays open for further
  expansion (#54/#55 and additional scene packs). No paid provider calls, force
  pushes or unrelated environment changes were made.

## Mission 019A — GPT-Live 1.2 audio migration (PR branch, issue #59)

- **Baseline:** `3f0a657` on latest `main`; **branch:**
  `mission-019/gpt-live-audio`. **Scope:** Slice A only, audio-only 1.2
  migration. No camera/video implementation, no paid API calls or unrelated
  changes.
- **Commits:** `3664db9` — configurable `gpt-live-1.2` default, explicit
  `gpt-live-1.1` rollback, bounded `speech_eagerness` on both transports,
  UI/status exposure and updated tests; `b60b539` — offline fake-transport
  coverage (session setup, errors/reconnect, disconnect/cancellation, rollover
  continuity and old-model compatibility); documentation commit follows on the
  branch.
- **Configuration and payload:** official docs verified 2026-12-21 against the
  GPT-Live 1.2 model, migration, getting-started, session-management,
  WebSocket and 1.1 model pages. `OPENAI_LIVE_MODEL` defaults to
  `gpt-live-1.2`; `gpt-live-1.1` is the explicit rollback. Optional
  `OPENAI_LIVE_SPEECH_EAGERNESS=low|medium|high` is sent as
  `session.speech_eagerness` on 1.2 only and omitted when unset (provider
  default `medium`) or on the 1.1 rollback. WebRTC keeps omitting
  `audio.format`; WebSocket keeps PCM 24 kHz. Backend `gpt-5.4-mini` and the
  closed show-tool surface are unchanged. See `docs/GPT-LIVE-1.2-AUDIO.md`.
- **Preserved:** microphone-free typed interaction, narration/music and
  live-speech owner routing, exact-revision approval, pending isolation,
  STOP/blackout/mute, context continuity/rollover, session grants, Director
  authority and offline operation.
- **Verification:** `env -u OPENAI_API_KEY -u TEXT_PROVIDER_API_KEY npm run check`
  reports typecheck clean and **821 tests: 816 passing, 5 expected skips, 0
  failing**. Portability 44/44. Offline Chromium regressions: Mission 013 Studio
  7/7, conversation 4/4, Director 12/12, Live Sketch 3/3, stage audio 3/3
  (zero external requests, mocked/local services only). No paid provider call
  or live `gpt-live-1.2` session was opened.
- **Limitations / owner gate:** live 1.2 model entitlement, accepted
  `speech_eagerness` and audible reply timing, physical microphone WebRTC and
  continuous-voice rollover remain owner-run verification. Slice B
  camera/video context is disabled/not implemented. PR references #59; do not
  merge or close the issue automatically.

## Current application version

**0.11.0** - `package.json` is the single version source; the Director header and
`/healthz` read it from there. 0.11.0 adds the Mission 024 audio-integrity
investigation, AudioWorklet ring-buffer PCM playback, Voice Diagnostics Lab,
future channel-mixing foundations and classified GPT-Live WebSocket handshake
error reporting. Physical PipeWire/HDMI speaker verification and live GPT-Live
1.2 audio remain owner-run checks in the Voice Lab and rehearsal checklist.

## Remaining known defects and limits

- Physical audio output on the presentation laptop (Chrome/PipeWire/HDMI) still
  needs owner measurement in the Voice Diagnostics Lab; offline model evidence
  proves buffer behavior and counters, not physical speaker dropouts.
- Live voice PCM uses an AudioWorklet ring buffer where available and a
  whole-utterance fallback otherwise. Fallback mode reports worklet-only
  counters as unavailable, not measured.
- Live canvas, Live Sketch animation queues, pending drafts and conversational
  session state are in memory only. A server restart does not restore approved
  live artwork, in-flight reveals or drafts; durable production cartridge
  visuals remain the recovery path. Speech playback is independent from drawing
  progression; no precise word-level synchronization is claimed.
- Automated browser evidence proves non-silent PCM and instrumented Web Audio
  start/stop, not physical speaker audibility, latency or room level.
- Automated projector checks prove deterministic SVG fit/legibility at tested
  viewports, not the physical projector/TV contrast, timing or cabling.
- The paired remote was exercised in Chromium with a real pairing cookie over
  loopback; a separate physical Android phone on trusted LAN or hotspot has not
  been re-run in the automated pass.
- Microphone WebRTC GPT-Live sessions and continuous-voice A-to-B rollover remain
  physically unverified; the typed production canvas rehearsal does not prove
  microphone or provider-side rollover continuity.
- Live sessions require internet access to `api.openai.com` and a server-side
  `OPENAI_API_KEY`; sessions must stay bounded and deliberate because they incur
  provider cost. Visual memory is opt-in and local-only.
- Canvas Studio remains a loopback development workspace, not the production
  LAN UI. Recording/export remains deferred. The Pocket Remote can request Clear
  on the live canvas but cannot author, approve or read pending drafts.
- The offline suite reports 5 named skips: one local audio-pack fixture and four
  opt-in live-bridge tests. They are expected without those local fixtures or
  credentials.
- Live Web Stage is opt-in (`WEB_STAGE_ENABLED`); custom executable components
  remain disabled by default (`WEB_STAGE_CUSTOM_CODE_ENABLED`). The Director Web
  Stage panel refreshes Director-private state once per second only while the
  panel is visible so pending AI drafts surface without audience SSE exposure;
  Web Stage pending drafts are in memory like the live canvas.
- Web Stage browser evidence is offline headless Chromium (SwiftShader WebGL)
  observation, not a physical laptop/projector GPU benchmark or live-provider
  execution. Physical projector/phone/audio and bounded real-voice verification
  remain owner-run checks in `docs/REHEARSAL-CHECKLIST.md`.
- Mission 017 Living Hive is verified by offline headless Chromium at the
  requested viewports and by unit tests, not by Mark's physical projector.
  Owner visual approval remains required before merge; the visual gate is open
  on branch `mission-017/living-hive`.
- Mission 019A GPT-Live 1.2 audio is verified by offline fake transports and
  mocked browser regressions, not by a live 1.2 session. Account entitlement,
  `speech_eagerness` acceptance/timing and physical microphone behavior remain
  owner-run checks; Slice B camera/video context is not implemented.

## Physical verification requirements

Before a live show or release claim, Mark should verify on the laptop:

1. Launch the real stage/Director on the laptop, project `/stage`, and confirm
   legibility/contrast and animation smoothness on the physical display.
2. Accept the stage audio preparation gesture; confirm real speaker playback,
   narration/music ducking and no unexpected audio after STOP/clear.
3. Pair a physical Android phone over trusted LAN (and hotspot mode if used);
   check every fixed control and production cue, stale-layout refusal, stream
   resync after Wi-Fi loss and unpair closing the stream.
4. In Director, enable AI show actions, authoring and draft inspection; connect
   the typed GPT-Live session with the server-side key configured. Confirm no
   microphone prompt, pending-only edits, exact approval publishes on `/stage`,
   speech routes only to the selected owner, interrupt works, STOP cancels
   active speech and hiding/clearing visuals immediately, and rollover preserves
   approved artwork while dropping pending drafts.
5. Save/clear/restore a drawing through visual memory and confirm restore stays
   pending until approval.
6. With explicit approval, run one bounded microphone WebRTC voice session and
   continuous-voice A-to-B rollover; record audio gap, cost and any provider
   refusal. Do not claim these from offline mocks.
7. Run the Live Web Stage physical checklist in `docs/REHEARSAL-CHECKLIST.md`
   (opt-in flag, Awakening Minds landing/navigation, embedded Live Sketch and
   3D, focus, Preview privacy, STOP/blackout/clear, offline reload recovery,
   25-transition resource check, projector/phone/audio and rollback). Keep
   custom executable components disabled unless explicitly rehearsing them.
8. Run the Mission 019A checks in `docs/REHEARSAL-CHECKLIST.md` and
   `docs/GPT-LIVE-1.2-AUDIO.md`: confirm `/api/config` reports `gpt-live-1.2`,
   no camera/microphone permission is requested in typed mode, optional
   `speech_eagerness` is bounded, and the explicit `OPENAI_LIVE_MODEL=gpt-live-1.1`
   rollback omits it while keeping backend model/tools unchanged. Only after
   owner authorization, confirm live 1.2 access and record cost/behavior.

## Laptop setup and launch instructions

Requires Git, Node.js 24.15 or newer, npm, a modern browser, and (for live AI)
internet access to `api.openai.com` plus a server-side `OPENAI_API_KEY`.

```sh
git clone https://github.com/meistro57/StageMind.git
cd StageMind
npm ci
cp .env.example .env
# Edit .env: set OPENAI_API_KEY=... (never commit it).
# Optional local visual memory: VISUAL_MEMORY_ENABLED=1
npm run stage
```

- Director: <http://127.0.0.1:3000/director>
- Audience stage (F11 on the projector display): <http://127.0.0.1:3000/stage>
- Click once on the stage to arm audio preparation.
- In Director, activate/preflight a production; enable **Allow AI show actions**,
  **Authoring** and **Authorize draft inspection** as needed, then open
  **Conversational canvas (typed GPT-Live)**, choose output owner (Off / Director
  browser / Audience stage), Connect and type a request. Approve pending
  revisions explicitly unless Direct mode is intentionally enabled.

Optional trusted-LAN phone remote:

```sh
DIRECTOR_TOKEN=$(openssl rand -hex 24) npm run stage:lan
```

Keep Director on loopback, pair the phone from Director, then open
`http://YOUR-LAPTOP-IP:3000/remote` on the phone. Pairing does not survive a
server restart. For an offline hotspot, use `scripts/ad-hoc-hotspot.sh` and
`DIRECTOR_TOKEN=... npm run stage:adhoc` as documented in the README.

Verification commands:

```sh
npm run check
node scripts/mission-014-portability-check.ts
# Optional bounded real-provider browser rehearsal (incurs API cost):
node --env-file=.env scripts/mission-014-rehearsal-check.ts
# Other offline Chromium checks:
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/director-browser-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/living-hive-browser-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/live-sketch-browser-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/mission-013-browser-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/conversation-browser-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/visual-memory-browser-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/context-reconciliation-browser-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/stage-audio-browser-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/spatial-browser-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/animation-browser-check.ts
# Web Stage slices 1-7 (integrated Slice 7 rehearsal included):
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/web-stage-browser-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/web-stage-slice2-browser-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/web-stage-slice3-browser-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/web-stage-slice4-adversarial-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/web-stage-slice5-browser-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/web-stage-slice6-browser-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/web-stage-slice7-rehearsal-check.ts
```

## Mission 016 colour and animation priorities

1. **Bounded colour system:** expand the fixed sketch palette into a validated,
   semantic colour/theme contract (per-production theme roles, readable
   foreground/background pairs, colour-blind-safe defaults and projector/high
   contrast presets). Keep closed named values and deterministic SVG; never
   accept arbitrary CSS, URLs or raw markup. Verify contrast and consistency
   across Director preview, Canvas Studio, visual memory thumbnails and `/stage`.
2. **Palette authoring and AI guidance:** let Director-visible tools and the
   bounded AI schema select approved themes/roles, preserve illustrative
   provenance, and refuse low-contrast or out-of-palette requests with named
   findings and safe fallbacks.
3. **Richer declarative animation:** support bounded easing, stagger/sequence,
   grouped transitions and reveal-linked motion while preserving current
   duration, point/op budget limits, deterministic output and a static final
   frame under reduced motion. Animation must never advance slides or audio and
   must cancel/hide under STOP, blackout and Private.
4. **Cue and performance verification:** tie animation to explicit production
   and Director cues with pause/replay where supported, add pure
   schema/renderer, reduced-motion and browser DOM tests, and measure CPU/GPU
   frame smoothness on the physical laptop/projector before increasing visual
   complexity.
