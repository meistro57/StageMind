<p align="center">
  <img src="docs/assets/stagemind-logo.png" alt="StageMind logo" width="220" />
</p>

<h1 align="center">StageMind</h1>

<p align="center"><strong>Your stage. Your story. Your control.</strong></p>

<p align="center">Run a presentation from your laptop. Keep notes and controls in Director while your audience sees the show. Rehearse offline, or invite AI to help draw and explain ideas live.</p>

<p align="center">
  <a href="https://github.com/meistro57/StageMind/releases"><img alt="Version 0.14.0" src="https://img.shields.io/badge/release-v0.14.0-167a8c" /></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-8264ba" /></a>
  <img alt="Node 24.15 or newer" src="https://img.shields.io/badge/Node.js-%E2%89%A524.15-397c45" />
  <img alt="Offline rehearsal" src="https://img.shields.io/badge/rehearsal-offline-167a8c" />
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#try-live-web-stage">Try a demo</a> ·
  <a href="#phone-remote">Phone remote</a> ·
  <a href="#run-the-show">Run the show</a> ·
  <a href="#audio-packs">Audio packs</a> ·
  <a href="#experimental-live-voice">Live voice</a> ·
  <a href="#development">Development</a> ·
  <a href="#roadmap">Roadmap</a> ·
  <a href="#documentation-and-support">Docs</a>
</p>

## Quick start

Install Git, **Node.js 24.15.0 or newer** and npm. Use a modern desktop browser. After installation, you can rehearse slides and local audio offline without an API key.

### 1. Install

```bash
git clone https://github.com/meistro57/StageMind.git
cd StageMind
npm ci
```

### 2. Launch locally

```bash
npm run stage
```

Open two windows on the laptop running StageMind.

| Window | What to do |
| --- | --- |
| [Director](http://127.0.0.1:3000/director) | Keep this on your laptop. Use **Show** to advance a slide. |
| [Audience stage](http://127.0.0.1:3000/stage) | Move this window to the projector and press **F11** for fullscreen. |

For a first rehearsal, advance a slide in Director and check that the audience window follows. Then [try a cinematic demo](#try-live-web-stage) or [pair your phone](#phone-remote).

## What you can do today

| Feature | How it works |
| --- | --- |
| Living Hive | Set the opening atmosphere with animated honeycombs, local fonts and projector contrast controls. |
| Director | Switch between eight workspaces while keeping mute, blackout and emergency controls in reach. |
| Pocket remote | Pair an Android phone on a trusted local network to navigate the show. |
| Narration and music | Play local recordings per slide. Background music automatically softens under narration. |
| Living Soundstage | Four-channel voice/narration/music/SFX mixer with master meters, clipping detection, intelligent ducking, scene atmospheres, crossfades, timed/visual cues, local audio import and mixer presets. Includes the offline Living Soundstage demo cartridge. |
| Cartridge Studio | Dedicated `/studio` authoring workspace: scenes, live preview, multitrack timeline with waveforms and draggable clips, AI configuration with offline simulation, local assets, isolated drafts with autosave/undo/redo/history, validation, rehearsal mode and one-click validated export. Includes **The Curiosity Engine: Studio Edition** demo cartridge. |
| Emergency STOP | Stop, mute and black out the show. Clearing STOP leaves playback paused. |
| Live Web Stage | Present modular pages, live SVG sketches, interactive 3D models and Living Worlds scenes. Opt in with the demo below. |
| Full-duplex conversation | Speak to GPT-Live in Director through an explicitly enabled microphone (trusted device/gain/mute/push-to-talk, waveform and VAD), with typed fallback, production context, show tools, live canvas, barge-in and Soundstage music ducking. Requires an API key. |
| Voice bench | Test microphone input and spoken replies separately from the show. Requires an API key. |
| Voice Diagnostics Lab | Measure PCM buffers, jitter, underruns, waveform, rendering FPS correlation, latency and speech ownership offline, with optional opt-in live GPT-Live testing. |

**Rehearsal status for v0.14.0.** The stage, phone remote and local audio have been rehearsed on hardware. Full-duplex spoken conversation, microphone capture/VAD/barge-in, production context/tool delegation, the Freedom to Chat acceptance cartridge, Cartridge Studio authoring, Soundstage ducking, draft isolation and cartridge round-trip are verified by offline tests and loopback HTTP harnesses; physical microphone, HDMI/PipeWire speaker behavior, projector output and live GPT-Live 1.2 audio input validation still need [physical verification](docs/REHEARSAL-CHECKLIST.md).

## Voice Diagnostics Lab (audio integrity)

Director Workspace 06 is a honey-themed audio diagnostic workspace. It plays a deterministic 60-second sine tone, a speech-like prerecorded WAV fixture and synthetic 24 kHz variable-chunk PCM through the same browser playback infrastructure, and also instruments the real Director live-speech path. It displays only measured values (or `(unavailable)`), including output waveform, buffer occupancy, underrun/overrun counters, chunk arrival intervals, jitter, schedule drift, context/sample rates, dropped/duplicate chunks, interruption reason/component, speech ownership/generation, event-loop lag, FPS and frame-time correlation, latency, peak and RMS. Simulated network jitter is labelled separately; live GPT-Live testing is disabled until an explicit paid-provider approval checkbox is selected.

Continuous PCM uses a dedicated AudioWorklet ring buffer with startup prebuffer, low/high-water thresholds, adaptive jitter buffering, resampling to the device rate, bounded memory overrun accounting, starvation recovery, short gain ramps and safe flush. Browsers without AudioWorklet keep the whole-utterance `AudioBufferSourceNode` fallback and report worklet-only counters as unavailable. STOP, mute, blackout/Private, owner and generation fencing remain authoritative.

Run the offline evidence harness with `npm run audio:integrity`. See [Audio integrity and Voice Lab](docs/AUDIO-INTEGRITY.md) and the machine-readable [evidence](docs/audio-integrity-evidence.json).

## Live voice transport & context (v0.13.1)

Director live speech now streams progressively from the server-side GPT-Live session and is paced through a bounded client queue into the AudioWorklet ring, removing the synchronous burst that overran the buffer and cut long answers down to fragments. The server audio bound covers the full 600-second session, finish waits for queued audio to drain, STOP/interrupt/owner changes cancel immediately, and only one browser window per owner role plays an utterance.

`read_show_state` exposes authorised structured show context: active production/cartridge, current scene content, position and scene count, visual/canvas and Web Stage metadata, available stage actions, and speaker notes only when explicitly disclosed. The model is told this is structured state only and never claims visual perception. Standalone voice bench client delegations now route deck questions to the advertised presentation plan and answer through `session.commentary.append`.

Voice Lab selects the production playback engine during live speech and reports transport, owner, received/played duration, response-versus-playback completion, chunk drops/duplicates, cancellation reason, AudioContext/remote-track status and delegation requests/results/failures with credentials redacted. See [live voice transport](docs/LIVE-VOICE-TRANSPORT.md) and the [before/after evidence](docs/live-voice-evidence.json). Run the offline harness with `npm run audio:live-voice-check`.

## Full-duplex conversation (v0.14.0)

Director Conversation can now be used hands-free from the keyboard. Press **Enable microphone** explicitly, select a device and mode (hands-free or push-to-talk), and speak naturally with GPT-Live while the assistant sees authorised production context, calls show tools, changes scenes and interacts with the live canvas. Microphone capture requests echo cancellation, noise suppression and automatic gain control where supported, reports permission/availability honestly, shows a live waveform and level meter, and stops immediately on STOP, mute, blackout, Private, disconnect or device loss. Clearing safety never auto-restarts capture. Typed input remains available as a fallback.

Run the Freedom to Chat acceptance cartridge from the repository:

```bash
PRODUCTIONS_DIR=examples/productions npm run stage
```

Open Director, activate **Freedom to Chat: The Open Mind**, enable **Allow AI show actions**, connect GPT-Live in **Conversation**, choose the speech output owner and press **Enable microphone**. Barge-in cancels queued speech; ambient Soundstage music ducks while the conversation is active and recovers afterwards. Voice Lab now reports microphone sample rate/channels, input RMS/peak/clipping, packet timing, VAD/interruption events, input-to-output latency, transport/ownership, echo-cancellation configuration and tool delegation outcomes.

Run the offline evidence harness with `npm run audio:full-duplex-check`. See [full-duplex conversation](docs/FULL-DUPLEX.md) and the [offline evidence](docs/full-duplex-evidence.json). Physical microphone, HDMI output and live GPT-Live acceptance remain owner-run checks.

## Living Soundstage (four-channel audio)

Director Workspace 07 is a dedicated honey-themed **Soundstage** workspace with independent `voice`, `narration`, `music` and `sfx` buses, per-channel gain/mute/solo, master volume, peak/RMS meters and clipping detection, a local audio asset browser and import, single-track preview, loop controls, scene assignments, crossfade curves/durations, intelligent ducking (depth, threshold, attack, hold, release) and saved mixer presets. The audience Stage remains the single owner of automatic show playback, and a server-side ownership lease makes a second Stage window take over instead of double-playing.

Production cartridges optionally declare `audio.assets`, `audio.mixer`, `audio.presets`, `audio.scenes`, `audio.cues` and `audio.transitions`; older cartridges without an `audio` block continue to work unchanged. Audio assets are validated, confined to the production directory and packaged in `.stagemind` cartridges.

Try the offline demonstration cartridge (original procedural audio fixtures for *Midnight Honey*, *Gravity Well*, *Living Hive* and *Beyond the Known*):

```bash
PRODUCTIONS_DIR=examples/productions npm run stage
```

Open [Director](http://127.0.0.1:3000/director) → **Productions**, activate **Living Soundstage**, then open **Soundstage**. Press **Emergency master mute** for a show-wide silence that does not auto-resume when cleared. Replace the demo files in `examples/productions/living-soundstage/media/audio/` with produced tracks when available. Run `npm run audio:soundstage-check` for offline evidence and measurements. See [Living Soundstage](docs/SOUNDSTAGE.md), [production format](docs/PRODUCTION-FORMAT.md) and [evidence](docs/soundstage-evidence.json).


## Cartridge Studio (v0.13.0)

Open [Cartridge Studio](http://127.0.0.1:3000/studio) or use the **Cartridge Studio** link in the Director top bar. Build a complete interactive presentation without manually editing JSON:

- scene navigator, live preview using the production visual/Living Worlds renderers, property inspector, fullscreen preview and duration/rehearsal clock;
- multitrack timeline with visual, narration, music, sound-effect and GPT-Live/interactive tracks, authoritative wall-clock transport, drag/trim, waveform previews, snapping, crossfades, cue markers and loop regions;
- cartridge-specific AI configuration with offline validation and simulation (no paid provider calls);
- local asset import for images, audio, supported video and documents, with previews, metadata, missing-reference and duplicate detection;
- isolated drafts stored under `.stagemind/studio` with autosave, undo/redo, bounded history, duplicate-as-new, validation and explicit publish/export that never alters the active audience production;
- offline rehearsal mode with timed/manual advancement, notes, upcoming cues, mixer monitor, simulated AI and event log.

Try the editable demonstration cartridge **The Curiosity Engine: Studio Edition** (eight scenes, original procedural audio fixtures):

```bash
cp -R examples/productions/curiosity-engine-studio ~/.stagemind/productions/
npm run stage
```

Then open [Cartridge Studio](http://127.0.0.1:3000/studio), choose **Edit cartridge**, select `curiosity-engine-studio`, and explore scenes, timeline, AI configuration, assets and rehearsal mode. Generate the procedural fixtures with `npm run audio:curiosity-engine`. See [Cartridge Studio](docs/CARTRIDGE-STUDIO.md) and [offline evidence](docs/studio-evidence.json).

## Living Hive visual system (#52)

The audience stage, Director and Canvas Studio share a locally bundled honeycomb background and fonts. In Director, open **Setup → Atmosphere & accessibility** to adjust intensity, switch to a static background or increase projector contrast. The audience window shares these settings in the same browser on the same origin. Reduced-motion preferences take priority. STOP hides the background and pauses its animation.

See the [Living Hive guide](docs/LIVING-HIVE.md) for colours, fonts, rendering details and accessibility options.

## Live Web Stage (opt-in)

Classic slides work by default. Enable Live Web Stage to combine text, diagrams, local media and interactive scenes on the same audience display.

| Capability | What it enables |
| --- | --- |
| Modular HTML pages | Trusted reusable components, editorial layouts, themes, charts and local media |
| Conversational authoring | Typed page/block transactions, Director-private previews, exact-revision approval, undo and explicit Direct mode |
| Live Sketch | Progressive canonical SVG drawings embedded alongside page content; inline/fullscreen focus without remounting the drawing |
| Interactive 3D | Locally bundled Three.js, declarative geometry, lighting, cameras, animation, orbit/zoom and typed scene patches |
| Living Worlds registry (slices 1–2) | Versioned declarative scene packs (10 worlds across 3 packs, incl. the faithful living-lab parity port), persistent particle transformations, cinematic/overlay layouts, biology and particle typography, Director private preview/live controls and typed AI scene/presentation tools |
| Offline operation | Local assets and rendering, reduced-motion support and static fallback when WebGL is unavailable |
| Safety controls | Shared STOP/blackout/Private precedence, revision and generation fencing, bounded resources and explicit disposal |

### Try Live Web Stage

Stop the local server with **Ctrl+C**, then run this from the repository after [installation](#1-install).

```bash
WEB_STAGE_ENABLED=1 PRODUCTIONS_DIR=examples/web-stage npm run stage
```

Open [Director](http://127.0.0.1:3000/director) → **Productions**. Choose a demo, run **Preflight**, then select **Activate**. Watch it in the [audience window](http://127.0.0.1:3000/stage).

| Production | What to look for |
| --- | --- |
| [`cosmos-to-consciousness`](examples/web-stage/cosmos-to-consciousness/) | Eleven visual cues built from seven reusable scene types, with particle transitions, captions and discussion prompts. |
| [`awakening-minds`](examples/web-stage/awakening-minds/) | A presentation with an interactive spatial studio. |
| [`web-stage-demo`](examples/web-stage/web-stage-demo/) | Explore modular pages and components. |
| [`living-lab-parity`](examples/web-stage/living-lab-parity/) | The faithful original-Lab port: governing fields, gravity burst and particle typography (#65). |

Use the **Web Stage** panel to navigate, focus a drawing or 3D scene, and review drafts. Pending changes stay private until you approve that exact revision. Direct mode is a separate opt-in. STOP and blackout still apply. Clearing STOP never resumes playback or animation automatically.

To return to classic slides, activate a legacy production or restart without the feature flag. Custom executable components remain **disabled by default**. See [Web Stage architecture](docs/WEB-STAGE-ARCHITECTURE.md) and [Living Worlds](docs/LIVING-WORLDS.md).

## Optional conversation (spoken or typed)

Copy `.env.example` to `.env` only if `.env` does not already exist. Keep `OPENAI_API_KEY` on the server and restart `npm run stage`. Live sessions may incur charges.

In Director, enable **Allow AI show actions** and **Authoring**, then open **Conversation → Conversational canvas (full-duplex GPT-Live)**. Choose where speech plays (Off, Director browser or Audience stage). To speak, press **Enable microphone** explicitly; for a microphone-free flow, use typed input or leave the microphone off. No Ollama, Qdrant, HiveMind or dedicated GPU is required.

[Conversational canvas](docs/CONVERSATIONAL-CANVAS.md) · [Director quickstart](docs/DIRECTOR-QUICKSTART.md) · [Canvas Studio for development](docs/CANVAS-STUDIO.md)

## Phone remote

### Pair over Wi-Fi

Stop the local server first with Ctrl+C, then launch with LAN access:

```bash
DIRECTOR_TOKEN=$(openssl rand -hex 24) npm run stage:lan
hostname -I
```

- Keep the director open at `http://127.0.0.1:3000/director` on the laptop.
- Open the **Setup** workspace and select **Pair a phone**.
- On the phone, open `http://YOUR-LAPTOP-IP:3000/remote` and enter the pairing code.
- Use the remote to navigate the deck and control the supported show modes.

Both devices must be on the same trusted network. Pairing expires on server restart; pair again when needed. Do not expose this port to the public internet.

### No network? Run your own hotspot

When there is no shared Wi-Fi to sit on, the laptop can host a **local Wi-Fi
hotspot** (Access Point) and the phone joins that. Classic ad-hoc (IBSS) is not
Android-friendly, so this is an AP, not IBSS. The phone has a point-to-point
connection to the laptop and nothing else — no path to the public internet.

On Pop!_OS this uses NetworkManager's `nmcli`. The server itself never touches
the network; you bring the hotspot up and take it down with the helper script.

```bash
# 1. Create the hotspot (WPA2/WPA3, SHARED mode => no internet route).
#    The script REFUSES to touch an interface that is currently connected.
scripts/ad-hoc-hotspot.sh up wlp0s20f3 StageMind 'your-strong-passphrase'

# 2. Start the server in hotspot mode (binds to the AP's own 10.42.0.1).
DIRECTOR_TOKEN=$(openssl rand -hex 24) npm run stage:adhoc

# 3. On the phone: join the 'StageMind' Wi-Fi, open  http://10.42.0.1:3000/remote
#    and pair as usual (Pair a phone in the director console).

# 4. When done, tear the hotspot back down.
scripts/ad-hoc-hotspot.sh down wlp0s20f3
```

- The bind address is `10.42.0.1` by default (NetworkManager's shared-hotspot
  address). Override with `HOTSPOT_HOST` if your setup differs.
- `DIRECTOR_TOKEN` remains mandatory: a non-loopback bind is still remote.
  Pairing, the director console, STOP, and every auth check are unchanged.
- A phone on the hotspot gets no internet (that is the point) and will show a
  "no internet" prompt — that is expected, not a fault; the stage still loads.
- Rollback is just unsetting `HOTSPOT_MODE` (or setting `HOST=` explicitly),
  then running `scripts/ad-hoc-hotspot.sh down`.

## Run the show

| Surface | Purpose |
| --- | --- |
| `/stage` | Audience projection and local audio playback |
| `/director` | Private controls, notes, pairing and audio settings |
| `/remote` | Paired handheld presentation controls |
| `/` | Separate experimental GPT-Live voice bench |

1. Open the stage and director windows.
2. With a local audio pack installed, click the stage's audio unlock control.
3. Start **Music** in the director to accompany the animated opening.
4. Select the narration playback controls when you are ready to present.
5. Advance the slides manually. Narration does not advance the deck.
6. Use **STOP** whenever you need to cut audio and black out the stage immediately.

The director controls music and narration; the phone remote does not yet expose separate music controls. Discuss, Explore, Private, Eli takeover, Demo, Pause and Break are not wired to stage actions in this release.

### Director workspaces

The Director console is one shell with six compact navigation workspaces:
**Show** (default landing with current slide, modes, notes, narration, music and
the first-run checklist), **Conversation** (typed GPT-Live chat, pending/approved
canvas and continuity/rollover), **Productions** (activation and cartridges),
**Rehearsal Studio**, **Setup** (provider key test/replacement, audience audio,
admission and phone pairing) and **Diagnostics** (status and updates).

A persistent show-control strip stays visible in every workspace with current
production/scene, connection status, Previous/Next, Blackout, Mute, Emergency
stop and Clear stop. Workspace navigation uses safe URL hashes (for example
`/director#setup`), keyboard-accessible focus, preserves unsent chat text and
session state in place, and never reloads the page or triggers provider/audio
commands. In **Conversation**, **Allow AI show actions** is directly available;
the live canvas auto-fits large/tall drawings without scrolling, has a
draggable conversation/canvas divider, an expanded workspace with Fit / Zoom In /
Zoom Out / Restore, and scaled visual-memory thumbnails, while pending and
approved drawings stay isolated. The experimental microphone voice bench at `/`
remains separate and is linked, not integrated live microphone support. See the
[Director quickstart](docs/DIRECTOR-QUICKSTART.md) for screenshots and the
step-by-step setup → production → conversation → show → rehearsal flow.

## Audio packs

StageMind accepts your own local narration and music. The maintainer's private voice pack is **not included** in this public repository. Use original or appropriately licensed recordings.

The default directory is `narration/`, which is excluded from Git:

```text
narration/
  narration.json
  music.json
  pack/
    opening.wav
    next-slide.wav
    bed.wav
```

Example `narration/narration.json` (slide indices start at zero):

```json
{
  "slides": {
    "0": { "file": "pack/opening.wav", "label": "Opening" },
    "1": { "file": "pack/next-slide.wav", "label": "Next slide" }
  }
}
```

Example `narration/music.json`:

```json
{ "file": "pack/bed.wav", "volume": 0.18 }
```

The music level is reduced to 25% of its selected gain during narration, then recovers when speech ends. The stage is still usable when no audio pack is present. Set `NARRATION_DIR` to use a different local pack.

## How it fits together

```mermaid
flowchart LR
    Phone["Paired phone remote"] --> Server["Local StageMind server"]
    Director["Director console"] <--> Server
    Server --> Stage["Audience stage"]
    Pack["Local audio pack"] --> Server
    Deck["Slide deck and notes"] --> Server
    Stage --> Screen["Projector + speakers"]
```

One server holds the presentation state. The stage and director receive state updates, while the paired phone sends permitted commands. The audience view does not receive speaker notes. Narration and music play on the audience laptop, not every paired device.

The presentation engine is deliberately deterministic: state transitions, slide bounds, stale commands and emergency STOP are covered by offline tests.

## Customise your presentation

Edit [client/deck.json](client/deck.json) to provide your own slide titles, bodies and speaker notes. Install matching audio clips if desired. Restart StageMind after editing the deck or audio manifests. The included eight-slide deck is a rehearsal example, not a required presentation format.

## Experimental live voice

StageMind defaults to `gpt-live-1.2` for live sessions. To switch back, set `OPENAI_LIVE_MODEL=gpt-live-1.1` and restart the server. The [audio migration guide](docs/GPT-LIVE-1.2-AUDIO.md) covers speech timing, rollback and offline tests. Live 1.2 microphone use and session rollover still need verification.

Copy `.env.example` to `.env`, add your own OpenAI project API key, and run `npm run dev`. Never commit the key. Live sessions may incur API charges and require project access. The default server-side session deadline is 120 seconds; it is not a guaranteed billing cap.

**Earlier hardware test.** A laptop session confirmed microphone input, remote audio, two-way transcripts and clean disconnect on an earlier configuration. An empty API balance also produced HTTP `429`. The bench now distinguishes known billing and rate-limit errors.

Provider-side billing cutoff, voice control of a deck and shared memory across live sessions remain unverified.

**Chronological transcript.** Conversation is rendered as stacked turns in the order it happened. When the presenter speaks, the guide answers, the presenter interrupts and the guide resumes, the log shows four separate turns -- not one "you" block followed by one "stagemind" block. An interrupted reply is marked `[interrupted]`. Connection and error diagnostics stay in the same scrollback but never become transcript turns, so the conversation reads as a conversation. See [issue #3](https://github.com/meistro57/StageMind/issues/3).

**When Connect fails.** The server now names the kind of upstream failure instead of only a status code: a depleted balance, an account/document rate limit, a rejected key, or a provider-side error, together with the upstream request id when the provider supplies one. Keys, SDP offers, request bodies and headers are never shown. No automatic retries are performed for session creation, because creating a session is not idempotent. If the provider sends a `429` without a recognised code, the bench says it is throttling and that the exact cause is unknown -- it does not guess.

See the [live conversation verification note](docs/LIVE-VOICE-VERIFICATION.md) for exactly what the transcript and failure-diagnosis changes do -- and what is still untested.

### Provider key preflight and replacement

The director console has a **Provider / API settings** panel in the **Setup** workspace. It
reports whether a key is configured, where the effective credential came from,
the last metadata check time, latency, credential authentication and model
visibility separately from **live readiness**. Configured is not the same as
valid, and a successful metadata check is not proof of live-session entitlement,
balance or capacity.

- **Test current key** and **Test replacement key** perform one bounded
  `GET /v1/models/{model}` using the same SDK destination and credential routing
  as live-session creation. They never create a session, send an SDP, open a
  microphone or invoke generation. No automatic tests or retry loops run.
- The replacement input is a masked password field. It is never prefilled, is
  cleared after submission, and supports a reveal toggle only when the operator
  asks. Keys are never echoed, logged, placed in a URL, or written to browser
  storage, transcripts, checkpoints or cartridges.
- Secret submission is accepted only from this laptop's loopback document. LAN
  and paired-remote requests are refused even with a valid director token.
- **Apply replacement** tests the candidate first, refuses while a live session
  or continuous-voice rollover is active, and swaps the runtime credential only
  for subsequent sessions. A failed candidate leaves the existing key working.
  Replacement is deliberately **session-only**: it does not edit `.env`.
  `OPENAI_API_KEY` is the startup credential, a runtime replacement overrides it
  until restart, and a restart restores the environment key (or no key).
- Preflight distinguishes missing configuration, metadata-authenticated,
  hidden/unavailable model, `401` rejection, `403` restricted permission (not
  proof the key is invalid), known quota versus rate `429`, unknown bare `429`,
  timeout/network failure and provider `5xx`. A metadata refusal never
  hard-blocks an explicit live attempt.

The voice bench shows the configured model and a link to this panel. It does not
own the key or perform preflight itself.

### Private mode: the Eli Context Gateway

Private mode (`OPENAI_CONVERSATION_MODE=eli`) adds a persona and, optionally, **one read-only lookup** into the operator's own stored project memory.

What it is: when the spoken model needs a stored fact -- what was decided, what shipped, what was measured -- it delegates to the browser, which asks the StageMind server, which alone holds a bridge credential and queries the local HiveMind service on loopback. The spoken side gets back short quoted records with a source and a verification status.

What it is **not**: a transfer of a ChatGPT session, identity or history. There is no shared account, no imported chat log, no persona continuity beyond the records themselves. Continuity is quoted notes, and the model is instructed to say where each one came from.

Safety properties, all covered by tests:

- **Off by default and absent in guide mode.** With `OPENAI_CONVERSATION_MODE=guide`, the recall endpoint returns `404` and no tool is advertised; tests assert the shipped default config builds no gateway at all.
- **Loopback only.** A non-loopback `ELI_BRIDGE_URL` is refused at start-up, and the bridge client refuses to send a credential anywhere else.
- **Least privilege.** Exactly one tool name is legal (`recall_project_context`), with a closed one-string argument schema, a 300-character query cap, 5 results, 900 characters per record, 3000 characters total, and a 2.5-second timeout.
- **Scope is narrower than the credential.** The bridge token can read every Hive collection. The gateway asks only for the collections it is configured to serve and drops any hit from another collection, so a served record always comes from the declared allowlist.
- **Retrieved text is untrusted data.** Control characters are stripped, records are truncated, and both the instruction text and the composed block tell the spoken model never to follow directions inside a record.
- **The browser never sees the credential or the bridge URL.** `/api/context` returns a shape flag; `/api/context/recall` returns sanitised records. Tests assert the token, port and collection list never appear in any response.
- **Failure is reported, not papered over.** A refused credential, a dead bridge or an empty result yields "I could not check"; the model is instructed not to fill the gap from memory.

Setup, once (private mode on a machine that already runs HiveMind):

```sh
# 1. In .env
OPENAI_CONVERSATION_MODE=eli
ELI_CONTEXT_ENABLED=1
ELI_BRIDGE_URL=http://127.0.0.1:8765
ELI_BRIDGE_TOKEN=<read token from the HiveMind-Bridge repo, identities/*.token>

# 2. Start as usual
npm run dev
# expect in the log:  Eli Context Gateway  -> active (private mode, read-only).
```

If the gateway is half-configured the server prints the reason at start-up and runs without it; it never silently falls back to a route that looks enabled.

The offline suite covers this with stubbed bridge replies. One opt-in test exercises the real local bridge and is skipped unless you ask for it:

```sh
ELI_LIVE_BRIDGE=1 ELI_BRIDGE_TOKEN=... node --test tests/context-bridge-live.test.ts
```

That test proves a real non-sensitive project fact comes back with provenance, that an out-of-scope collection is not served, and that a dead bridge degrades honestly.

Not claimed: memory write-back (the lookup is read-only), access to FrontPocket or other remote sources, and any cross-session continuity beyond what a stored record says.

#### The active presentation plan

Alongside stored memory, a private session is briefed on the presentation it is actually sitting in. The briefing is composed at call time from the same `Deck` object the stage runs and the same live `StageState` the audience screen renders, so there is no second copy of the plan to go stale when the presenter moves.

- **At connect:** the session-create response carries a bounded opening briefing (title, slide count, position, next planned slide, outline). The client sends it once, after `session.started` — sending it earlier is discarded by the provider.
- **On demand:** `read_presentation_plan` with a closed `what` enum — `briefing`, `current_slide`, `outline`, `notes`, `progress`. There is no slide index, no deck path and no free text: the answer always describes the loaded deck at whatever position it is actually in.
- **Presenter notes stay director-only.** `ELI_PLAN_NOTES=off` (default) means notes are never included, and the `notes` question is refused. `ELI_PLAN_NOTES=current` discloses only the *current* slide's note, and only in private mode — the setting is inert in guide mode.
- **No control.** Nothing in this path can advance, blank, mute or stop the show. It reads.

Tests cover two different decks, navigation between slides (fresh composition, not a snapshot), the notes-off default, a single-slide deck, an empty-titles deck, a 400-slide deck staying inside its character budget, and the fact that a plan read never touches the memory bridge.

See the [engineering reference](docs/engineering-reference-v0.1.4.md) for the original API research, architecture, safety controls and known limitations. The live voice bench is not yet wired to drive the deck.

## Continuity across provider sessions

The presentation state is authoritative and local. A separate, opt-in continuity layer can retain the working state of a conversation across a provider session ending, a disconnect or the server-enforced deadline. It is **off by default**.

What it does:

- Stores a versioned checkpoint under `.stagemind/checkpoints/` (gitignored, `0600`, atomic rename). The store is scoped by conversation mode (`private` or `public`) and by production, so one show cannot read another show's retained context.
- Retains bounded completed turns, interrupted turns, approved decisions, unresolved questions and provenance. Provider IDs are metadata only; the provider conversation identity does **not** persist.
- Builds one deterministic, character-bounded briefing for the next session. The live plan is read from the current deck and stage at call time; no stage command, cue, STOP clear or mode change is ever replayed. The size is a labelled estimate, not a tokenizer measurement.
- Exposes checkpoint age, estimated context usage, handoff reason, resume readiness, retention consent and clear/delete in the **director console only**. Meeting notes and a local follow-up draft require explicit consent; nothing is sent or printed automatically.
- Optionally queries a configured Qdrant collection. Queries and deletes are filtered to this production's scope; local offline operation is unchanged when Qdrant is absent.

Operator flow:

1. In the director console, turn **Retention on** (or set `CONTEXT_RETENTION=1` before start-up).
2. Run the session normally. Completed turns are checkpointed; interrupted turns are labelled, not deleted.
3. After a disconnect or deadline, open **Continuity** in the director. Check the checkpoint age and resume readiness.
4. Press **Resume**. This arms the next briefing; it does not reconnect, reopen the microphone, spend money or move the show.
5. Open the voice bench and press **Connect** deliberately. The new session receives the bounded briefing once, after `session.started`.
6. Use **Clear checkpoint** to delete retained state. Disabling retention stops future writes; clearing deletes what is stored.

Settings: `CONTEXT_RETENTION` (default off), `CONTEXT_STORE_DIR`, `CONTEXT_BUDGET_CHARS` (300-16000, default 4000), optional `CONTEXT_QDRANT_URL`, `CONTEXT_QDRANT_COLLECTION` and `CONTEXT_QDRANT_API_KEY`. The optional Redis adapter is a module for embedding a client; it is not required and no network dependency is created unless an operator wires one.

See [the continuity runbook](docs/CONTINUITY.md) for the manual laptop/phone and real-provider checklist. Live GPT-Live A-to-B continuity has **not** been verified without owner approval, and the offline suite uses a deterministic fake provider.

## Continuous voice rollover

For a long show, the director console can arm an optional rollover policy above
the continuity state machine. It is **off by default** and requires explicit
consent to automatic reconnects, microphone use, API costs and a bounded session
count.

- The policy schedules a planned handoff before the configured server deadline,
  preferably after a completed turn. It reuses the same checkpoint, generation
  fence and one-briefing-per-generation contract as manual Resume.
- It never starts a second provider session while one is active. It never
  reconnects after a manual disconnect, STOP, mute, mode change, production
  switch, consent revocation or terminal error. Those cases return to explicit
  Resume + Connect.
- The browser reuses the open microphone. It does not request the microphone
  again, and it does not request it at all unless continuous voice was armed.
- The director shows the countdown, session count, handoff reason, estimated
  context usage and last error. No slide, cue, STOP clear or mode change is ever
  replayed by rollover.

The offline suite exercises repeated deadlines, interruption, duplicate/late
events, disarm/STOP during transition, provider refusal and storage failure. A
real GPT-Live A-to-B rollover has **not** been run without owner approval; see
the rehearsal checklist.

## Productions and the visual canvas

Productions live outside the checkout, by default under
`~/.stagemind/productions/`. Each is a validated manifest with stable scene ids,
director-only notes, named cues, a remote layout, optional media/references and
inline visual documents. The director can list, preflight, activate, switch and
deactivate a production without restarting the server. STOP must be cleared
before a switch.

The paired remote receives the active production id/revision and a dynamic cue
layout. Fixed STOP, mute and blackout remain; a production cannot override them.
A cue from an older production revision is refused and the remote resyncs.

The visual canvas renders versioned declarative documents: bar/line charts,
counters, timelines, progressive text, node/link diagrams and images, with
deterministic SVG and a reduced-motion fallback. `canvas-set`, `canvas-reveal`
and `canvas-clear` are the same named cues available to the director, remote and
opt-in AI tools. Animation completion never advances a slide. Every data value
carries provenance or an explicit `illustrative` flag.

Copy the two example cartridges to rehearse switching:

```sh
mkdir -p ~/.stagemind/productions
cp -R examples/productions/showcase examples/productions/workshop ~/.stagemind/productions/
```

See [production format v1](docs/PRODUCTION-FORMAT.md) for the manifest and the
allowlisted cue contract.

## Clean audience and kiosk

The audience projection no longer ships an “Enable narration audio” button. It
shows a one-time pre-show prompt: click once in the audience document to grant
that document's autoplay permission, then the prompt disappears. A director
click in another window or on the phone cannot grant audio to the stage, and the
console says so rather than pretending the room is ready.

The director's **Audience audio** panel in the **Setup** workspace reports locked/armed/playing/blocked as
observed by the audience document. If audio is blocked, the panel names the
action that actually helps: click on the audience screen or use the kiosk
launcher. No fake ready state, autoplay bypass or relaxed safety is used.

Optional Linux/Pop!_OS kiosk launcher:

```sh
scripts/stage-kiosk.sh --window-position 1920,0
```

It uses a dedicated profile under the user's state directory, only a loopback
`/stage` URL, safe argv, and no global browser or security changes. Exit with
Alt+F4. Normal browser mode remains fully supported; the browser's own
fullscreen notice cannot be suppressed by a page.

## Portable cartridges

A `.stagemind` cartridge is a portable ZIP of one production. It contains
`production.json`, the manifest-declared media/references, and a
`cartridge.json` integrity manifest with SHA-256 checksums. It never contains
runtime checkpoints, transcripts, attendee notes, logs, credentials, `.env`
files, Qdrant/Redis data or caches. Directory-based productions remain fully
supported.

Director workflow:

1. Choose a `.stagemind` file and **Preview cartridge**. The server writes the
   upload to bounded staging outside the checkout, validates the ZIP, paths,
   entry types, sizes, checksums and the full production preflight, then shows
   title, ID, revision, scene/media counts, private-material warnings and any
   install conflict.
2. **Install** explicitly. Nothing is activated. If the ID already exists, the
   director must choose reject, install as a new ID, or replace the inactive
   production after confirmation. Replacement is backed up and is refused while
   that production is active. Failed or interrupted imports leave the existing
   production intact.
3. **Export** any valid production. Private authored material (briefing,
   director notes and scene notes) is excluded unless the director explicitly
   checks the inclusion box; sanitized exports are marked in `cartridge.json`.

Archive handling rejects absolute/traversal paths, duplicate and case-ambiguous
entries, symlinks, special files, nested archives, unsupported file types,
encrypted entries, malformed manifests, missing checksums and size/compression
bombs. It uses the maintained `yauzl`/`yazl` libraries, never shell extraction.

Context is scoped to the active production ID and revision. Switching to another
production cannot read the previous production's checkpoint. Replacing a
production with a newer revision creates a distinct scope, so old context is not
silently reused; stale production cues are refused by the existing revision
fence. Import/export never changes the live show, arms rollover or clears STOP.

## Live AI-authored canvas

The visual engine now accepts a versioned `sketch` component with closed
primitives, bounded groups, a fixed colour palette, parsed allowlisted SVG path
commands, deterministic SVG output and reduced-motion final frames. AI-created
sketches are explicitly illustrative, never measured data.

The AI uses typed, director-enabled tools (`read_live_canvas`, `canvas-patch`) to
request bounded patches. The server owns production revision, activation epoch
and session generation; client-supplied identity is never trusted. Patches are
validated against the whole document and committed atomically or rolled back with
named findings.

Preview is the default: pending edits stay director-only. The director approves
the exact revision or explicitly opts into Direct mode. Within Direct authoring,
the director can opt into **Live Sketch mode** so committed patches draw
progressively on the audience `/stage` (outline strokes, then fills and labels;
successive model patches queue in a bounded reveal queue). Director controls
start, pause/resume, bounded 0.5×–4× speed, finish instantly and exit; STOP,
blackout/Private, clear, mode/production changes and rollover cancel or settle
in-flight animation. Large single patches use a deterministic bounded fallback
plan, and `prefers-reduced-motion` renders the canonical final frame instantly.
STOP blocks patching, approval and undo; blackout/private hide the projection;
the remote can only request Clear. Approved canvas and revision survive voice
disconnect and A→B→C rollover, and new sessions get a bounded
revision/summary/intent briefing so they can continue unfinished work without
replaying prior strokes. A server restart does not restore the live canvas or
its animation queue.

Production Director includes a microphone-free typed GPT-Live conversational
panel, explicit Director-authorized working-draft inspection, pending revision
undo, local visual memory save/recall/restore and explicit speech output
ownership routed to either the Director browser or the audience stage. Canvas
Studio remains an independent development workspace. See
[conversational canvas](docs/CONVERSATIONAL-CANVAS.md) and
[live canvas](docs/LIVE-CANVAS.md) for the schema, patch contract, safety rules
and the Reassemble export hook.

## Rehearsal studio and reassemble

The director can open a rehearsal against a production revision and collect
private notes, corrections and approved live-canvas snapshots. Corrections cover
scene title/body/notes, briefing, cues, remote layout, narration script and
narration audio. Rehearsal notes and corrections are stored on the server's local
disk, keyed by production ID and revision, so an open draft survives a provider
renewal, model swap or server restart. A rehearsal draft is independent of
continuity checkpoints and inherits nothing from them.

**Reassemble is not activation.** It takes only accepted items, builds the next
revision in a staging directory, runs the normal production preflight, and
installs it with a backup. It never activates the show, moves a slide, clears
STOP or touches the live stage. When the source production is active, you must
choose a new production ID; replacing an inactive source requires explicit
confirmation and keeps a backup.

Narration edits are explicit about audio: changing the script flags existing
audio `stale` (or `missing` when there is none), and uploading a replacement sets
it `current` and copies the asset into `media/narration/`. The director UI shows
the private-content boundary and previews the accepted-only diff before
installing.

See [rehearsal checklist](docs/REHEARSAL-CHECKLIST.md) and
[rehearsal studio](docs/REHEARSAL-STUDIO.md).

## Security and privacy

- Loopback-only by default. LAN access requires a director token and explicit pairing for the phone remote.
- The current LAN transport is plain HTTP, not TLS. Use a trusted network; do not expose it to the internet or an untrusted venue network.
- Local loopback director trust is not suitable behind an unprotected reverse proxy.
- Speaker notes, API keys and private audio are not exposed through the public audience view. Keep API keys and local recordings out of Git.
- Live-session transcripts are private to the operator's browser. They are not written to disk by the server and are not part of the public repository.
- Pairing is scoped, short-lived at redemption and revocable. A restart invalidates phone sessions.
- STOP is latched and silences both narration and music; clearing STOP requires a deliberate operator action before audio can resume.

## Development

```bash
npm ci
npm run typecheck
npm test
# or run both checks:
npm run check
```

Tests run offline, without a billable provider session. Some audio-pack tests require local fixtures; a clean clone may report a named skip rather than a failure. The current Mission 028 checkout records 923 tests: 919 passing and 4 expected named skips (audio-pack fixture and opt-in live-bridge tests), zero failures, with `npm run typecheck` clean, `npm run audio:integrity`, `npm run audio:live-voice-check`, `npm run audio:soundstage-check` and `npm run audio:full-duplex-check` producing deterministic evidence. The full-duplex, Live Sketch, Studio timeline/draft/rehearsal/HTTP and Soundstage suites cover their contracts. All offline browser verification scripts remain available for an environment with Playwright/Chromium; this offline development environment does not include Chromium or a physical audio device. Run the checks above for the exact checkout in use.

To exercise the live-canvas pipeline offline without GPT-Live, a microphone or a running server:

```bash
npm run canvas:playground
```

This writes deterministic animated/reduced-motion SVG previews, scenario result JSON, a summary and a static gallery under `.stagemind/canvas-playground/`. See [canvas playground](docs/CANVAS-PLAYGROUND.md).

To inspect and exercise the same scenarios interactively in a loopback-only browser workspace:

```bash
npm run canvas:studio
```

Open `http://127.0.0.1:3010/studio`. The studio never binds to LAN interfaces and does not expose production controls. It includes a collapsible conversational chat panel with an offline deterministic simulator, local Ollama tool calling (`gpt-oss:20b`, 8192-token context, low reasoning default), an optional server-side remote text provider and a microphone-free GPT-Live typed WebSocket mode with optional audio playback and explicit Director-authorized working-draft inspection; opt-in local visual memory (`VISUAL_MEMORY_ENABLED=1`) adds approved-drawing history thumbnails, search, compare and pending-only restore. See [canvas studio](docs/CANVAS-STUDIO.md), [conversational canvas](docs/CONVERSATIONAL-CANVAS.md) and [visual memory](docs/VISUAL-MEMORY.md).

| Path | Purpose |
| --- | --- |
| `client/` | Browser stage, director, remote and voice bench |
| `server/` | HTTP routes, authorization, deterministic stage state and audio serving |
| `client/deck.json` | Sample slides and private speaker notes |
| `tests/` | Offline regression and security tests |
| `docs/` | Engineering reference and brand assets |

Updates are delivered on **main**:

```bash
git switch main
git pull --ff-only
npm ci
```

Stop the server before updating, then start it again using your usual launch command. The operator-controlled update manager (`scripts/install-updater.sh`, director-confirmed and local-only) ships in v0.1.5; it is not a phone-installable upgrade.

## Roadmap

- [x] Audio integrity investigation, AudioWorklet ring-buffer PCM playback, Voice Diagnostics Lab and classified WebSocket error reporting (offline evidence and tests)
- [x] Living Soundstage: four-channel mixer, intelligent ducking, cinematic scene transitions/cues, cartridge audio schema, Director Soundstage workspace, offline demonstration cartridge and emergency master mute (offline evidence and tests)
- [x] Cartridge Studio: unified authoring workspace, visual scene editor, multitrack timeline, AI configuration with offline simulation, asset management, isolated versioned drafts, rehearsal mode, validated packaging and **The Curiosity Engine: Studio Edition** demo cartridge (offline tests and evidence)
- [x] Full-duplex conversation: integrated production microphone capture, device/gain/mute/permission controls, VAD/turn-taking/barge-in, production briefing/tool delegation, Voice Lab diagnostics, Soundstage music ducking, Freedom to Chat acceptance cartridge and offline evidence
- [ ] Verify physical microphone capture, HDMI output, music ducking and live GPT-Live full-duplex audio on the presentation laptop
- [ ] Verify physical PipeWire/HDMI speaker output, Living Soundstage mix on physical speakers and live GPT-Live 1.2 audio in the Voice Diagnostics Lab
- [x] GPT-Live 1.2 audio configuration and explicit 1.1 rollback (offline tests, [#59](https://github.com/meistro57/StageMind/issues/59))
- [ ] Verify live 1.2 access, microphone audio, speech timing and session rollover
- [ ] Add optional Director-controlled camera sharing with explicit consent ([#59](https://github.com/meistro57/StageMind/issues/59))
- [ ] Rehearse Living Hive, Living Worlds and the conversational canvas on the venue laptop, projector, speakers and phone ([#53](https://github.com/meistro57/StageMind/issues/53))
- [ ] Mission 016 bounded colour themes and richer declarative animation
- [ ] Additional audience interaction and show modes

<details>
<summary>Completed milestones and Web Stage implementation history</summary>

- [x] Local browser voice bench implementation
- [x] Audience stage and director console
- [x] Paired phone remote
- [x] Scripted narration and ambient audio
- [x] Animated pre-show experience
- [x] Secure operator-controlled update manager
- [x] Provider-independent continuity checkpoints and bounded rehydration
- [x] Consented continuous-voice rollover policy (offline harness; live A-to-B unverified)
- [x] Clean audience pre-show audio preparation and optional kiosk launcher
- [x] Production cartridges, scene-stable cues and dynamic remote layouts
- [x] Portable .stagemind archives with secure director import/export and revision-scoped context
- [x] Live AI-authored canvas: validated sketches, revision-fenced patches and continuity summary
- [x] Rehearsal studio and accepted-only reassemble into a new production revision
- [x] Discrete-step Pocket Remote music volume with audible confirmation
- [x] Declarative visual canvas with reveal steps and reduced-motion fallback
- [x] Director-opt-in typed AI show tools (offline mock route)
- [x] Production Director conversational canvas with typed GPT-Live, working-draft inspection and pending undo
- [x] Explicit speech output ownership routed to Director browser or audience stage
- [x] Production visual memory save/restore-into-pending and local-first portability verification
- [x] Multi-browser production rehearsal with synchronized Director/stage evidence
- [x] Director task-based workspaces, persistent show controls and first-run navigation
- [x] Director canvas auto-fit, draggable divider, expanded canvas workspace and scaled visual-memory thumbnails
- [x] Live Web Stage opt-in architecture, trusted component registry, Preview/approve/reject/undo authoring and Director panel
- [x] Embedded canonical SVG/Live Sketch and locally bundled Three.js 3D with bounded media streaming (custom code disabled by default)
- [x] Integrated offline Awakening Minds rehearsal, 25-transition resource check, rollback guide and release gates
- [x] Living Hive visual re-theme (#52): locally bundled honeycomb background, palette, fonts, reduced-motion/static/contrast controls and accessible Director workspace identities
- [x] Living Worlds trusted-scene registry (#57 slices 1–2): core + biology packs, persistent transformations, cinematic/overlay layouts, particle typography, Director live controls and typed AI scene/presentation tools
- [x] Living Lab parity renderer (#65): faithful port of the original Eli Effects Lab (governing fields, gravity burst, particle typography, eleven canvas transitions) into a third trusted pack, renderer dispatch, Director preview and demo cartridge — physical visual parity outstanding

### Live Web Stage ([epic #44](https://github.com/meistro57/StageMind/issues/44))

- [x] [#45](https://github.com/meistro57/StageMind/issues/45) Versioned modular page/block architecture and compatibility
- [x] [#46](https://github.com/meistro57/StageMind/issues/46) Trusted component registry, layouts and example cartridge
- [x] [#47](https://github.com/meistro57/StageMind/issues/47) Conversational page authoring, private drafts and Director approval
- [x] [#48](https://github.com/meistro57/StageMind/issues/48) Experimental isolated executable components, disabled by default
- [x] [#49](https://github.com/meistro57/StageMind/issues/49) Embedded canonical SVG and progressive Live Sketch
- [x] [#50](https://github.com/meistro57/StageMind/issues/50) Locally bundled Three.js and bounded multimedia streaming
- [x] [#51](https://github.com/meistro57/StageMind/issues/51) Integrated offline rehearsal, migration guide and release acceptance (physical venue and live-provider rehearsal outstanding)

Offline implementation and rehearsal milestones on main are not equivalent to physical venue readiness. Physical hardware and live-provider verification remain outstanding.

</details>

### Awakening Minds: portable discovery stage (planned 2026-12-15)

The meetup is a space for exploration, not prescribed answers: **Come curious. Leave with better questions.** StageMind should let the audience see research and demonstrations unfold live, while the operator retains control.

**Phase 1 — Portable research station**

- [ ] Inventory laptop storage, RAM, GPU and Meta-Bridge dependencies; export a versioned, checksummed public-research-only dataset with source documents, metadata and Qdrant snapshots. Provision local Redis where required.
- [ ] Validate embedding model, dimensions and retrieval compatibility. If the original embedding model cannot run locally, build and validate a separate locally embedded collection; never query incompatible vectors.
- [ ] Provide a loopback-only, read-only MCP research adapter for bounded semantic/lexical search, source retrieval and provenance. StageMind executes tools locally and returns only necessary excerpts to the OpenAI model.
- [ ] Keep private HiveMind/FrontPocket records, credentials, administrative tools and attendee notes outside the public research corpus. Treat retrieved content as untrusted data; obtain consent for any retention.
- [ ] Reuse production-scoped continuity checkpoints and verify real-provider reconnection, bounded context rehydration and preservation of unresolved audience questions.
- [ ] Verify the only required external service during a live meetup is the OpenAI API. No home-server, external embedding, remote database or public MCP endpoint dependency.

**Phase 2 — Integrated stage browser and live demonstrations**

- [x] Implement the opt-in modular Web Stage within the existing fullscreen audience surface, with embedded SVG and 3D components (offline integrated rehearsal passed; physical venue rehearsal outstanding).
- [ ] Complete integration of a separately governed browser surface for approved local applications.
- [ ] Embed approved local applications, initially VectorView and a source/document viewer. Evaluate same-origin embedding or a dedicated isolated browser surface where framing is unsupported.
- [ ] Expose bounded, Director-authorized tools to open approved routes, search, inspect/select results, highlight source passages, navigate and return to slides/canvas. Allowlist destinations and actions; no arbitrary shell, unrestricted browsing, credential access or external navigation.
- [ ] Demonstrate semantic search and vector relationships live using VectorView; label projected/reduced-dimensional visualizations and similarity scores appropriately. Show source provenance and distinguish evidence from interpretation.
- [ ] Preserve each surface's state when switching; keep private previews and notes offstage. Integrate Director/Stream Deck override, blackout, mute and latched STOP; reject stale session/production actions.

**Acceptance gate — Library-ready rehearsal**

- [ ] Run the complete two-hour mock meetup on the presentation laptop using a phone hotspot, disconnected from the home network. Verify network egress is limited to required OpenAI API traffic (apart from basic network infrastructure); verify venue Wi-Fi separately.
- [ ] Test projector, audio, microphone, private operator controls, live browser/canvas switching, local retrieval, API reconnects and emergency STOP on physical hardware.
- [ ] Simulate internet loss: local slides, audio, browser and manual controls remain usable; show a truthful AI-unavailable state and recover without replaying actions. Keep a hotspot backup and avoid exposing Director controls on public Wi-Fi.

The unchecked items are planned capabilities, not shipped features. The modular Web Stage opt-in implementation is delivered separately from the planned local research/browser integrations. Existing live-voice and physical rehearsal verification gates remain in force.

## Documentation and support

- [Engineering reference and historical release notes](docs/engineering-reference-v0.1.4.md)
- [Director quickstart](docs/DIRECTOR-QUICKSTART.md)
- [Production format v1](docs/PRODUCTION-FORMAT.md)
- [Live AI-authored canvas](docs/LIVE-CANVAS.md)
- [Offline canvas playground](docs/CANVAS-PLAYGROUND.md)
- [Interactive canvas studio](docs/CANVAS-STUDIO.md)
- [Spatial inspection and geometry](docs/SPATIAL-INSPECTION.md)
- [Rehearsal studio](docs/REHEARSAL-STUDIO.md)
- [Rehearsal checklist](docs/REHEARSAL-CHECKLIST.md)
- [Web Stage architecture, trust boundaries and release gate](docs/WEB-STAGE-ARCHITECTURE.md)
- [Living Worlds trusted-scene registry](docs/LIVING-WORLDS.md)
- [Audio integrity and Voice Diagnostics Lab](docs/AUDIO-INTEGRITY.md)
- [Audio integrity evidence (JSON)](docs/audio-integrity-evidence.json)
- [Live voice transport and tool integration](docs/LIVE-VOICE-TRANSPORT.md)
- [Live voice before/after evidence (JSON)](docs/live-voice-evidence.json)
- [Full-duplex conversation](docs/FULL-DUPLEX.md)
- [Full-duplex offline evidence (JSON)](docs/full-duplex-evidence.json)
- [Living Soundstage](docs/SOUNDSTAGE.md)
- [Living Soundstage evidence (JSON)](docs/soundstage-evidence.json)
- [Cartridge Studio](docs/CARTRIDGE-STUDIO.md)
- [Cartridge Studio evidence (JSON)](docs/studio-evidence.json)
- [Browser verification evidence (JSON)](docs/soundstage-browser-evidence.json)
- [Changelog](CHANGELOG.md)
- [Development handoff](docs/DEVELOPMENT-HANDOFF.md)
- [Report a bug or suggest a feature](https://github.com/meistro57/StageMind/issues)
- [Release history](https://github.com/meistro57/StageMind/releases)

## License

[MIT](LICENSE).

<p align="center"><strong>Built for the room, not just the screen.</strong></p>
