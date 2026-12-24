# Changelog

All notable changes to StageMind are recorded here. The application version is
read from `package.json`.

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
