# Audio Integrity & Voice Diagnostics Lab (Mission 024)

Status: implemented and verified offline on 2026-12-23. Version 0.11.0.
No paid API call, microphone acquisition or physical speaker measurement was
performed by the automated checks.

## 1. Diagnostic findings

### Pipeline map

Prerecorded narration and GPT-Live speech do not share a server-side playback
path. They converge in the browser output path on the audience laptop:

- **Prerecorded narration** (`client/stage.js`): one HTML `<audio>` element,
  triggered by slide state or director narration commands. It is cancelled on
  STOP, mute, mode change, slide change and explicit stop; those paths were
  audited and are intentional.
- **GPT-Live speech** (`client/live-speech-player.js`): the server routes
  `live-speech` SSE frames (`start`, `chunk`, `end`, `cancel`) to exactly one
  owner (`director` or `stage`). Before this mission the browser collected the
  whole utterance, waited for `end`, decoded every PCM16 chunk on the main
  thread and started one `AudioBufferSourceNode`.
- **Shared browser execution resources**: the audience page also runs the
  Living Hive canvas, Living Lab/Effects Lab particle canvases, scene
  transitions and visual SVG animation. The Director console runs Web Stage
  previews and polling. All of these use the same main thread and the same
  audio output device.

### Concrete defects and measurable risks

1. **No continuous PCM playback path.** The shipped live-speech player was
   utterance-buffered: sound could not start until the final chunk arrived, and
   cancellation replaced the current source immediately. The offline model
   measures an 8-second synthetic PCM fixture starting at **8067 ms** in
   end-buffered mode versus **241.5 ms** with a 220 ms startup prebuffer in the
   ring-buffer model. A naive main-thread per-chunk scheduler under ±180 ms
   seeded jitter produced **9 underruns**; the ring-buffer model produced
   **0 underruns** with the same delivery schedule.
2. **Main-thread scheduling had no protection against render stalls.** Using
   the same 8-second fixture, three modeled 150-200 ms main-thread stalls caused
   **6 underruns** in the naive scheduler. The ring-buffer / AudioWorklet model
   kept the same run at **0 underruns** and <= 1000 ms peak occupancy. The
   AudioWorklet consumes buffered samples on the audio rendering thread while
   the main thread is busy.
3. **No bounded jitter buffer or real audio counters.** There was no startup
   prebuffer, low/high-water handling, adaptive prebuffer, bounded-memory
   overrun accounting, schedule drift measurement or gain ramp. Extreme jitter
   beyond the prebuffer is now measured explicitly: the ±520 ms scenario
   records **2 underruns** and still recovers and drains (`finished: true`),
   rather than hiding starvation.
4. **Insufficient diagnostics for the physical laptop.** There was no way to
   tell whether an audible interruption was a buffer underrun, an explicit
   cancel, a stream loss, a render stall, a suspended `AudioContext` or the
   wrong speech owner. The new Voice Diagnostics Lab records actual browser
   measurements and shows unmeasurable fields as unavailable.
5. **Generic WebSocket error reporting.** The server-side typed GPT-Live
   WebSocket error handler previously used only `event.message`. Node 24's
   WebSocket error event can carry an empty `TypeError` (local 401 probe:
   empty message, close 1006), losing authentication and handshake context.
   The handler now inspects nested error/cause/response text and HTTP status
   when available, classifies authentication, model access, rate limit,
   handshake, timeout and connection failures, includes the close code, and
   still redacts keys, bearer tokens and credential fields. When the runtime
   does not expose a handshake status it says so instead of printing only
   `WebSocket error`. The WebRTC `/api/sessions` path already used the
   structured upstream diagnosis (including HTTP 401 invalid-key handling).

### Remaining uncertainty

The physical Pop!_OS / Chrome / PipeWire 1.5.85 / HDMI 48 kHz path was not
available to this offline environment. The reported environment has a ~10.67 ms
PipeWire quantum and zero PipeWire-reported errors, which makes a browser-side
buffer/cancellation issue plausible but does not prove whether the physical
dropouts came from buffer starvation, cancellation, main-thread contention or
the OS/device pipeline. The Voice Diagnostics Lab is the instrument for that
owner-run measurement; see `docs/audio-integrity-evidence.json` for the
deterministic offline evidence.

## 2. Implemented fixes

### AudioWorklet PCM ring player

- `client/pcm-ring-player.worklet.js` runs on the audio rendering thread with a
  bounded Float32 ring buffer.
- Configurable startup prebuffer, low-water resume threshold and high-water
  limit; adaptive prebuffer increases after starvation and decays after a
  stable period.
- Linear interpolation converts incoming PCM (24 kHz GPT-Live) to the context
  sample rate (for example 48 kHz).
- Counts real underrun events/frames and overrun events/frames; overrun drops
  the oldest unread frames inside the hard capacity bound.
- Recovers from temporary starvation by rebuffering, and reports scheduling
  drift, occupancy, peak/RMS, waveform samples and latency.
- Applies a short gain ramp on start/stop to avoid clicks.
- Supports safe flush on STOP, mute, cancel, owner change and stream loss.

### Shared PCM engine

- `client/audio-engine.js` prefers `AudioWorkletNode`, initializes one worklet
  module per context, queues early operations until ready, and falls back to
  the previous whole-utterance `AudioBufferSourceNode` path if AudioWorklet is
  unavailable or module loading fails.
- In fallback mode worklet-only counters (occupancy, underrun, overrun, drift,
  waveform) are explicitly unavailable (`null`), never zero-filled.
- Ordered chunk release remains in `client/live-speech-player.js`; duplicates,
  out-of-order chunks, wrong owners, late frames, safety closure and generation
  changes keep their existing rejection/cancellation semantics.
- `client/audio-mixer.js` defines independent `voice`, `narration`, `music` and
  `sfx` channel plans with independent gains, music ducking, crossfades, mute,
  solo and master gain, plus a Web Audio gain graph helper. Full music
  production/mixing remains out of scope.

### Error reporting

- `server/gpt-live-session.ts` extracts nested Messages/status/code from
  socket, provider and close events, classifies auth/model-access/rate/handshake/
  timeout/connection failures, adds close codes, preserves sanitisation and
  never includes authorization headers or API keys.
- The Director conversation UI still receives only the sanitized `lastError`.

## 3. Voice Diagnostics Lab

Open Director and select **Voice Lab** (Workspace 06, honey-themed interface).

The Lab shows only genuine observations:

- Real-time output waveform from the AudioWorklet or an analyser.
- Buffer occupancy (ms), active prebuffer, underrun and overrun counters.
- PCM chunk arrival intervals, network jitter (labelled simulated for the
  synthetic local test), scheduling drift.
- `AudioContext` state/sample rate, incoming and output sample rates.
- Dropped and duplicate chunk counters.
- Playback interruption count, last reason and originating component.
- Speech output owner, session generation, active utterance and playing state.
- Browser main-thread event-loop lag, Long Task count when supported.
- FPS, average/max frame time and frame-time/underrun correlation.
- Base/output/queued/total latency and first-chunk-to-playback latency when
  the browser exposes them.
- Output peak and RMS and the actual level source.

Controls:

- Local test tone (continuous 60-second sine).
- Prerecorded narration fixture (deterministic WAV through an HTML audio
  element).
- Synthetic 24 kHz PCM streaming with variable chunk sizes and duplicate
  chunks.
- Adjustable simulated network jitter and playback prebuffer.
- Rendering stress test with particle canvas and bounded main-thread work.
- Optional microphone loopback (explicit click, low monitor gain).
- Optional live GPT-Live test behind an explicit paid-provider approval
  checkbox; automated tests never click or call it.
- Reset diagnostics and export the report as JSON (credentials redacted).

Unavailable values render as `(unavailable)` with `data-source="unavailable"`.
Simulated jitter is labelled `data-source="simulated"`.

## 4. Reproduction instructions

Offline evidence and tests (zero API credits):

```sh
node scripts/audio-integrity-check.ts
npm run check
```

Interactive physical measurement on the presentation laptop:

```sh
npm run stage
```

Open `http://127.0.0.1:3000/director#voice-lab` and:

1. Run **Local test tone (60 s sine)** and confirm underruns stay at zero with
   no rendering stress. Stop or cancel and confirm a counted interruption
   reason/component appears.
2. Run **Synthetic PCM streaming test** at increasing jitter and prebuffer
   values. Observe occupancy, underruns, drift and jitter.
3. Start **Rendering stress test**, repeat the PCM test, and compare FPS,
   frame time and underruns.
4. Run **Prerecorded narration test** and check for `media-waiting` or
   `media-stalled` interruption records.
5. Export the JSON report for the physical run.
6. Optional: select the paid-approval checkbox and run **Run live GPT-Live
   test** only with Mark's approval.

## 5. Before / after evidence

From `docs/audio-integrity-evidence.json` (offline model, 8-second variable
chunk PCM fixture, 24 kHz):

| Scenario | Naive chunk scheduler underruns | End-buffered start | Ring buffer underruns | Ring start |
| --- | ---: | ---: | ---: | ---: |
| ±180 ms jitter | 9 | 8066.78 ms | 0 | 241.5 ms |
| Burst + duplicate + 80 ms delay | 1 | 8080 ms | 0 | 280 ms |
| ±70 ms jitter + 150-200 ms render stalls | 6 | 8064.15 ms | 0 | 257 ms |
| ±520 ms extreme jitter | 4 | 8194.11 ms | 2 (recovered) | 559.5 ms |

Fixture identity hashes and full scenario detail are in the evidence JSON.
These are deterministic offline model results, not physical speaker capture.

## 6. Verification

- `npm run check` passes typecheck and the full offline test suite.
- New regression tests cover deterministic fixtures, jitter/burst/stall model
  outcomes, bounded overrun, ring buffer/resampling, diagnostics sanitisation,
  mixer plans, AudioWorklet streaming path, worklet source features, Voice Lab
  mount/export, report unavailable/simulated distinction, Voice Lab HTML and
  static routes, and classified/redacted WebSocket handshake errors.
- No Chromium/Playwright runtime was available in this environment, so browser
  screenshots and physical speaker captures were not produced; use the Lab on
  the presentation laptop for those owner-run checks.
- No paid GPT-Live call was made.
