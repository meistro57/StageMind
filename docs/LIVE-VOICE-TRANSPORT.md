# Live Voice Transport & Tool Integration (Mission 027)

Status: implemented and verified offline on 2026-12-23. Version 0.13.1.
Mission 028 (v0.14.0) keeps this progressive output transport unchanged and
adds explicitly enabled microphone input on top of it; see `docs/FULL-DUPLEX.md`.
No paid provider call, microphone acquisition or physical speaker measurement
was made by the automated checks. Physical listening and live provider
validation remain owner-run acceptance tests.

## Confirmed root cause of truncated Director speech

The standalone voice bench at `/` uses browser WebRTC and attaches the remote
GPT-Live media track to one `<audio>` element. The browser media pipeline plays
that track continuously; the React/DOM surface never re-buffers the stream.

The Director conversation uses the microphone-free server-side GPT-Live
WebSocket session. Provider PCM16 chunks were collected into an utterance, then
`server/live-speech.ts` published `start`, every `chunk` and `end` in one
synchronous loop after the utterance was already complete. `client/live-speech-player.js`
pushed every arriving chunk straight into the AudioWorklet ring buffer.

That burst overran the bounded 2-second ring: the ring drops the **oldest**
unread frames on overrun, so a longer utterance lost its beginning and played
only the last ~2 seconds. The same defect had four contributing truncation
points:

1. `server/gpt-live-session.ts` capped collected audio at `960,000` bytes
   (about 20 seconds at 24 kHz PCM16) and silently discarded later chunks.
2. The quiet-finish heuristic reset only on non-silent chunks, so a pause or
   jitter gap could finish speech early and drop the remainder.
3. `client/live-speech-player.js` rejected chunk sequence numbers `>= 400`,
   truncating utterances longer than 400 chunks.
4. A synchronous server burst into the 2-second AudioWorklet ring dropped
   **96.7%** of a continuous 60-second utterance as overrun.

The AudioWorklet itself was not defective: the Voice Lab's local paced PCM
tests sounded smooth, while the production path violated the ring's contract.

## What changed

### Progressive server streaming

- `server/gpt-live-session.ts` reports accepted provider PCM chunks through
  optional `onSpeechChunk`/`onSpeechComplete`/`onSpeechAbort` callbacks as they
  arrive, raises the audio bound to 30 MiB (covers the 600-second maximum
  session), reschedules the quiet guard on every chunk, and records dropped
  chunk/last audio metrics and delegation request/result/failure counters.
- `server/live-speech.ts` adds an `openStream()` handle that publishes `start`
  on the first accepted chunk and then each `chunk` progressively and `end` at
  completion, while keeping the existing owner/safety/generation fencing.
- `server/production-conversation.ts` routes every provider chunk through that
  stream. Interrupt, STOP, owner change, generation change, session end and
  provider error cancel the stream and suppress late chunks.

### Paced client queue

- `client/live-speech-player.js` decodes ordered chunks into a bounded local
  queue and feeds the worklet at a paced rate derived from actual occupancy (or
  a conservative time estimate when worklet stats are not yet available).
  Occupancy stays below the ring capacity for any utterance length; bursts and
  jitter are absorbed without dropping frames. FINISH waits for the queue to
  drain so playback completes after response completion.
- Sequence bounds were raised from 400 to 60,000 chunks. Safety, owner,
  generation, duplicate, late and cancellation rules are unchanged.
- `client/pcm-ring-player.worklet.js` reports `ended` after finishing instead
  of `idle`, allowing response-completion versus playback-completion timing.

### One playback window and reconnect safety

- `server/events.ts` targets `live-speech` frames to the newest subscriber for
  the selected owner role. An older Director/Stage tab or a reconnecting
  EventSource cannot double-play the same utterance. `client/live-speech-player.js`
  flushes a superseded utterance before starting a new one.

### Authorised current StageMind context

- `read_show_state` now returns structured show context from the authoritative
  stage/production state: active production/cartridge id, revision and title;
  current scene id, title, content, position and scene count; stage mode, mute
  and STOP; current visual/canvas and Web Stage metadata; available stage
  actions; and speaker notes only when the Director explicitly disclosed the
  current note (`ELI_PLAN_NOTES=current` in private mode). Unauthorised notes
  return `null` with `notesWithheld: true` and never appear in the result.
- The tool description and shared backend instructions state that this is
  structured state only: the model cannot see rendered pixels or images and
  must never claim visual perception.
- `server/index.ts` passes active production summary and note disclosure into
  the shared show-tool dependencies. Tool permissions, session grants, STOP
  mutation blocks and exact-revision canvas approval are unchanged.
- `client/app.js` fixes the standalone voice bench's client-targeted delegation:
  it now recognises explicit tool names, routes deck/plan questions to the
  advertised presentation-plan tool even without a tool-name hint, never calls
  an unadvertised lookup, and returns every delegation result through
  `session.commentary.append` (including the unavailable case) instead of an
  invalid instructions append.

### Diagnostics in Voice Lab

The Director Voice Lab now prefers the **production** playback engine when live
speech is active, rather than staying on the last local test engine. It exposes:

- active transport (`server-relayed-pcm-sse`), playback owner, diagnostics
  engine source and remote media track status;
- received versus played audio duration, queue occupancy, response completion
  time, playback completion time and response-to-playback lag;
- received, dropped and duplicated chunks, underruns/overruns and cancellation
  reason;
- `AudioContext` state/sample rate and output sample rate;
- delegation requests, results, failures and recent tool outcomes.

All exported diagnostics pass through the existing redaction/sanitisation
layer; credentials, tokens and session secrets are not emitted.

## WebRTC transport evaluation

The standalone bench proves GPT-Live WebRTC media delivery is smooth. For the
production Director path, replacing the server-relayed PCM transport with a
browser WebRTC track was evaluated and deliberately not adopted in this repair:

- Director speech must remain explicitly owned by `off`, `director` or `stage`
  and routed to exactly one browser window; a browser media element has no
  server-enforced owner or STOP/mute/blackout cancellation.
- The production audio architecture converges voice, narration, music and SFX
  on the four-channel Soundstage mixer and ducking. A remote media track would
  bypass that graph unless a second full mixing path were introduced.
- The standalone mic/WebRTC session creates a real microphone session; Director
  conversation is intentionally microphone-free and server-session-bounded.
- Fixing the PCM streaming path preserves all existing capabilities and makes
  the production path meet the same continuity standard without permission or
  session-lifecycle regressions.

The standalone bench remains the reference for WebRTC session creation and
remote-track continuity. A future explicit WebRTC production transport would
need receiver-only negotiation, owner/window fencing, Soundstage routing and
STOP/mute cancellation proven before replacing the default.

## Before / after evidence

Machine-readable evidence: `docs/live-voice-evidence.json` (generated offline
by `node scripts/live-voice-integrity-check.ts`).

| Measurement | Before | After |
| --- | ---: | ---: |
| Utterance | 60 s, 600 chunks | 60 s, 600 chunks |
| Server audio bound | 20 s (`960000` bytes) | 655 s (`30 MiB`) |
| Client ring capacity | 2000 ms | 2000 ms |
| Burst overrun frames | 1,392,000 | 0 |
| Frames delivered to worklet | 48,000 | 1,440,000 |
| Playable audio after burst | 2 s | 60 s |
| Dropped fraction | 96.7% | 0% |
| Flush / finish | — | 0 / 1 |

## Offline regression coverage

`tests/live-voice-regression.test.ts` deterministically covers:

1. 60-second continuous provider speech streamed completely.
2. 60-second bursty delivery paced into the worklet with no drops or overflow.
3. Bursty/jittery delivery completion with response-completion versus
   playback-completion timing.
4. Heavy main-thread rendering stalls during speech.
5. Scene transitions during speech and accurate active-scene context.
6. Speaker-note disclosure authorization.
7. Tool delegation result submission and delegation counters.
8. Emergency STOP and playback/queue cancellation.
9. Reconnection and multiple windows without duplicate audio.
10. Music ducking and recovery.
11. Voice Lab production-engine selection, transport/delegation diagnostics and
    credential redaction.

Additional regressions were added to `tests/production-conversation.test.ts`
(STOP mid-stream) and `tests/app-context-delegation.test.ts` (deck delegation
without a tool hint, commentary-only replies and advertised-tool enforcement).

```sh
node scripts/live-voice-integrity-check.ts
npm run check
```

## Owner-run acceptance checks

On the presentation laptop with an approved key and real GPT-Live session:

1. Run the standalone voice bench and Director Conversation with a long answer
   (60 seconds or more) and confirm uninterrupted speech in both.
2. Watch Voice Lab during live speech: transport `server-relayed-pcm-sse`,
   playback owner matches the selected owner, received/played durations agree,
   dropped chunks stay 0, and response-to-playback completion is recorded.
3. Ask about the current scene, next scene, scene count, production title,
   canvas state and available actions; confirm answers match the real stage and
   never claim visual perception.
4. Leave speaker notes withheld and confirm they are never spoken; only with
   explicit disclosure should the current note be available.
5. Trigger STOP, mute, interrupt, owner change and reconnect during speech;
   confirm cancellation is immediate and no second window double-plays.
