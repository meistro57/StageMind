# Full-Duplex Conversation (Mission 028)

Status: implemented and verified offline on 2026-12-24. Version 0.14.0.
No paid provider call, physical microphone acquisition, HDMI measurement or live
GPT-Live session was performed by the automated checks. Physical listening,
microphone hardware and live provider audio input remain owner-run acceptance
tests.

## What shipped

### 1. Microphone integration

The production Director conversation now supports natural bidirectional spoken
conversation alongside the existing typed input.

- `client/microphone-capture.js` and `client/pcm-capture.worklet.js` capture
  microphone audio only after an explicit **Enable microphone** click, with
  browser echo cancellation, noise suppression and automatic gain control
  requested where supported.
- Capture supports device selection, refresh on device changes, permission
  reporting, input gain (0–200%), mute, hands-free and push-to-talk modes,
  live waveform/level metering and a bounded input queue.
- Audio is downsampled to 24 kHz mono PCM16 and sent in bounded packets to the
  director-only `/api/live-canvas/conversation/audio-input` route. The server
  validates format, size, capture identity, sequence and safety before sending
  `session.input_audio.append` to the production GPT-Live WebSocket session.
- A deterministic energy VAD with attack and release hysteresis detects speech
  start/end and triggers barge-in. Speech start during active output cancels the
  active speech stream and fences late chunks for the interrupted response.
- Duplicate microphone starts are refused. A new start replaces the capture id;
  stale capture ids and duplicate/out-of-order chunks are rejected.
- The standalone voice bench at `/` remains available for diagnostics.

### 2. Production intelligence

The spoken path uses the same authoritative show tools and context as typed
conversation:

- active production/cartridge identity, revision and title;
- authorised cartridge briefing in `read_show_state`;
- current scene id/title/content, position and scene count;
- speaker notes only when explicitly disclosed (`ELI_PLAN_NOTES=current` in
  private mode), otherwise `null` with `notesWithheld: true`;
- show actions, live canvas/drawing tools and Web Stage controls;
- conversation messages scoped to the active production; production changes
  disconnect the session and clear the conversation scope;
- explicit structured-state-only instructions and perception metadata so the
  model never claims visual perception from structured state alone.

### 3. Director Conversation panel

`client/director.html` and `client/director.js` add a honey-themed microphone
panel inside the Conversation workspace:

- Enable/Stop microphone, mute, device selector, refresh devices;
- hands-free and push-to-talk modes with a hold-to-talk control;
- live input waveform and level meter;
- listening, thinking, speaking and interrupted indicators;
- permission, connection, capture/transmitting state, echo-cancellation
  configuration, session time remaining and typed input fallback.

STOP, mute, blackout or Private stops microphone transmission immediately in the
server and closes the browser media tracks. Clearing safety never reopens or
restarts capture; the operator must press Enable microphone again. Disconnect,
termination, device loss, page hide and production changes also stop capture.

### 4. Soundstage integration

The Mission 024–027 audio architecture is preserved:

- independent voice, narration, music and SFX channels remain unchanged;
- the server publishes an audience-safe `conversation-activity` frame (fixed
  booleans/enums and generation only, no transcript or briefing) when the
  conversation is listening, thinking or speaking;
- the audience stage ducks ambient music while conversation activity is active
  and recovers through the existing wall-clock ducking envelope;
- speech output continues through the existing progressive `live-speech` PCM
  router and paced AudioWorklet queue, so heavy visual rendering still does not
  interrupt playback and barge-in cancels queued speech without stale frames;
- microphone capture never connects to an audible output and output ownership
  remains single-owner.

### 5. Safety and session management

- Explicit operator activation is required before the browser opens a
  microphone and before the server starts an input capture.
- STOP is atomic: it silences output, cancels typed or spoken speech, and stops
  microphone transmission.
- Disconnect, terminate, production change and shutdown stop capture and reject
  late chunks.
- Session limits are reported as `maxSeconds`, `remainingSeconds` and `expired`
  in conversation state; expiry does not silently reconnect or reopen capture.
- Credentials are not sent to the browser; diagnostic exports pass through the
  existing redaction/sanitisation layer.

### 6. Voice Lab diagnostics

Director Voice Lab now exposes production full-duplex measurements:

- microphone transport state and transport name, session/playback ownership;
- microphone sample rate, channels and browser sample rate;
- input RMS, peak, clipping flag/chunks/sample counts;
- input packet/chunk count, bytes, duration and interval/jitter metrics;
- VAD speech-start/end events and active state;
- conversation interruption count and last reason (including barge-in);
- input-to-output latency where observable;
- echo cancellation, noise suppression and AGC configuration;
- tool delegation success/failure and last result.

### 7. Freedom to Chat acceptance cartridge

`examples/productions/freedom-to-chat/` contains the owner's **Freedom to Chat:
The Open Mind** cartridge used as the offline acceptance scenario. The test
suite activates it through the real production runtime and verifies unscripted
spoken exploration, authorised scene changes, live canvas interaction, briefing
context and the absence of automatic narration.

## Offline verification

```sh
npm run check
npm run audio:integrity
npm run audio:live-voice-check
npm run audio:soundstage-check
npm run audio:full-duplex-check
```

`tests/full-duplex.test.ts` deterministically covers:

1. PCM input validation, levels, clipping, packet timing, duplicate rejection,
   VAD hysteresis and config validation.
2. Microphone permission granted and denied, device selection, packet timing,
   mute/push-to-talk gating, device disconnection and no automatic restart.
3. Explicit production microphone activation, duplicate/stale capture refusal,
   metering and safety/config state.
4. Spoken input and output concurrently, production context/briefing/notes
   authorization, tool delegation, scene changes during conversation, no visual
   perception claims, and typed conversation compatibility.
5. Barge-in cancellation, stale output fencing, interruption diagnostics and
   fresh output after interruption.
6. Emergency STOP, safety clearing without restart, session expiry, disconnect
   and production-change scope isolation.
7. Director-gated and origin-checked microphone HTTP routes.
8. Voice Lab full-duplex report fields and credential redaction.
9. Freedom to Chat preflight, runtime activation and conversational scene/canvas
   tool flow.
10. Director microphone panel and Voice Lab metric HTML/JS contracts.

Existing suites continue to cover heavy visual rendering and music ducking;
`tests/stage-client.test.ts` adds conversation-activity music ducking/recovery.

Machine-readable evidence: `docs/full-duplex-evidence.json`, generated offline
by `npm run audio:full-duplex-check` (zero provider calls).

## Owner-run acceptance checklist

On the presentation laptop with `.env` configured and an approved key:

1. Run `npm run stage`, activate **Freedom to Chat**, open Director Conversation.
2. Enable AI show actions, choose an output owner, connect GPT-Live and confirm
   session time remaining is shown.
3. Press **Enable microphone**; grant permission; confirm a device can be
   selected and the input waveform/meter moves.
4. Walk away from the keyboard and ask naturally about the current scene,
   production title and briefing. Confirm the answer uses the cartridge context
   and never claims to see the screen.
5. Ask the assistant to go to a scene and draw on the live canvas. Confirm the
   scene changes, the canvas draft stays pending until exact approval, and the
   scene change does not stop the microphone.
6. Interrupt the assistant while it is speaking. Confirm speech stops
   immediately, the interrupted indicator appears, the microphone stays live
   and no stale speech plays afterwards.
7. Play ambient music and talk with the assistant; confirm music ducks during
   conversation and recovers smoothly afterwards.
8. Press STOP while speaking. Confirm output and microphone both stop
   immediately. Clear STOP and confirm the microphone does **not** restart;
   press Enable microphone explicitly to resume.
9. Switch away from the keyboard with push-to-talk enabled and confirm the hold
   control gates transmission; mute/unmute input and check the meter and server
   state.
10. Disconnect the selected microphone while active and confirm capture stops
    and reports device disconnection; reconnect and enable explicitly.
11. Open Voice Lab and confirm microphone sample rate/channels, input RMS/peak/
    clipping, packet timing, VAD/interruption events, input-to-output latency,
    transport/ownership, echo-cancellation configuration and delegation counts
    update with no credentials exposed.
12. Let the session reach its configured limit; confirm expiry is reported and
    reconnecting requires deliberate Connect and Enable microphone actions.
