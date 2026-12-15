# Development handoff — through Mission 015

Baseline: Mission 014 production integration is committed at
`eb02ef9c7d46012d2f94ca6408c2cdbed2644962`; Mission 015 closeout is committed
at `ed5035fcf071fce07625e9d9125afa728e72b670`. The Mission 015 Canvas Studio
UX scope (persistent composer) is implemented as a separate follow-up commit.
Do not begin Mission 016 from this closeout.

## Completed functionality through Mission 015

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

## Current application version

**0.8.0** — `package.json` is the single version source; the Director header and
`/healthz` read it from there.

## Remaining known defects and limits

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
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/live-sketch-browser-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/mission-013-browser-check.ts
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
