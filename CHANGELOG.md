# Changelog

All notable changes to StageMind are recorded here. The application version is
read from `package.json`.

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
