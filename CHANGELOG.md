# Changelog

All notable changes to StageMind are recorded here. The application version is
read from `package.json`.

## 0.14.0 - 2026-12-24

### Full Duplex Conversation (Mission 028)

- Integrated microphone input into the production Director GPT-Live conversation. Capture opens only after an explicit **Enable microphone** action and streams bounded 24 kHz mono PCM16 packets to the server-side session (`session.input_audio.append`), with reuse of the voice bench's getUserMedia echo-cancellation/noise-suppression/AGC constraints.
- Added device selection, input gain, mute, hands-free and push-to-talk modes, permission reporting, live waveform and input level metering, deterministic energy VAD and barge-in. Interruption immediately cancels active speech and fences late chunks; stuck queued speech is not replayed.
- Added duplicate-session and stale-capture protection, input packet timing/duplicate rejection, and automatic capture stop on STOP, mute, blackout, Private, disconnect, termination, device loss and production changes. Clearing safety never restarts the microphone.
- Preserved production intelligence for spoken conversation: authorised cartridge briefing and scene context, show tools, live canvas/drawing tools, visual/scene controls, note disclosure rules and production-scoped conversation reset. Structured-state-only instructions prevent claims of visual perception.
- Added a honey-themed Director microphone panel with listening/thinking/speaking/interrupted indicators, connection/permission/session-time status and typed fallback. Preserved the standalone voice bench for diagnostics.
- Extended the Soundstage architecture: independent voice/narration/music/SFX channels remain, and a new audience-safe `conversation-activity` event ducks ambient music during conversation without exposing transcripts, notes or briefings. Existing paced AudioWorklet output, owner fencing and heavy-render resilience are preserved.
- Extended Voice Lab with microphone sample rate/channels, input RMS/peak/clipping, input packet timing, VAD and interruption events, observable input-to-output latency, transport/session ownership, echo-cancellation configuration and tool delegation success/failure, with credential redaction.
- Added the owner's **Freedom to Chat: The Open Mind** acceptance cartridge under `examples/productions/freedom-to-chat/` and verified unscripted spoken exploration, authorised scene changes and live canvas interaction offline through the real production runtime.
- Added deterministic offline tests in `tests/full-duplex.test.ts`, conversation-activity ducking coverage in `tests/stage-client.test.ts`, static route coverage, `scripts/full-duplex-integrity-check.ts` and `docs/full-duplex-evidence.json`, plus `docs/FULL-DUPLEX.md` with the owner acceptance checklist. No paid provider call was made.

## 0.13.1 - 2026-12-23

### Live Voice Transport & Tool Integration (Mission 027)

- Fixed truncated Director live speech. The production `live-speech` route now streams provider PCM chunks progressively instead of replaying a completed utterance in one synchronous burst, and `client/live-speech-player.js` paces a bounded local queue into the AudioWorklet ring instead of overrunning it. A continuous 60-second utterance now delivers all 1,440,000 frames with zero dropped audio (previously 1,392,000 frames / 96.7% were dropped as overrun and only the last ~2 seconds survived).
- Raised the server audio collection bound from 20 seconds to 30 MiB (covers the 600-second maximum session), rescheduled the quiet-finish guard on every chunk, raised the client chunk-sequence bound from 400 to 60,000 and waited for the paced queue to drain before finishing playback.
- Targeted live speech to the newest subscriber for the selected owner role and flushed superseded utterances so multiple windows or a reconnect cannot double-play the same speech.
- Expanded `read_show_state` with authoritative production/cartridge identity and revision, current scene id/title/content, position and scene count, current visual/canvas and Web Stage metadata, available stage actions, and speaker notes only when explicitly disclosed (`ELI_PLAN_NOTES=current`). Instructions explicitly distinguish structured state from visual perception; notes remain withheld otherwise.
- Repaired standalone voice bench client-targeted delegation: tool routing now honours explicit hints, advertised tools and deck/plan questions even without a tool name, never calls an unadvertised lookup, and answers every delegation through `session.commentary.append`.
- Extended Voice Lab to select the real production playback engine during live speech and expose transport, playback owner, received versus played duration, response-versus-playback completion timing, dropped/duplicated chunks, cancellation reason, AudioContext/remote track status and delegation requests/results/failures with credential redaction.
- Added deterministic offline regression coverage for 60-second continuous speech, bursty/jittery delivery, heavy rendering stalls, scene transitions during speech, music ducking/recovery, tool delegation/result submission, STOP cancellation, reconnect without duplicate audio, accurate active-scene context and production-engine diagnostics. Added before/after evidence in `docs/live-voice-evidence.json` and `docs/LIVE-VOICE-TRANSPORT.md`.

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
