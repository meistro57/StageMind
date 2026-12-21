# GPT-Live typed input without a microphone (feasibility)

Verified 2026-12-14 against current official documentation:

- https://developers.openai.com/api/docs/guides/live-delegation.md (Accept
  typed input, Return tool results and approvals)
- https://developers.openai.com/api/docs/guides/live-conversations.md
- https://developers.openai.com/api/docs/guides/voice-websockets.md
- https://developers.openai.com/api/docs/guides/voice-webrtc.md
- https://developers.openai.com/api/docs/guides/live.md

Verified live on 2026-12-14 after OpenAI funding was restored. A real GPT-Live
session (`gpt-live-1.1`) was established over the primary server-side WebSocket
transport with no microphone or browser media device. Typed input to the
Responses backend (`gpt-5.4-mini`) produced a real `read_show_state` function
call, a correlated `function_call_output` continuation, and the final backend
text response. A typed `session.thinking.append` (`delegation_id: null`) also
produced a spoken reply (transcript delta and non-silent PCM audio) after
synthetic silent input audio frames advanced the WebSocket input timeline.
Evidence: `.stagemind/mission-012/live-typed-evidence.json`.

> **Mission 019A update (2026-12-21):** the default live model is now
> `gpt-live-1.2`, verified against the current official model, migration, Live
> getting-started and session-management documentation. The live verification
> above was recorded on `gpt-live-1.1` and remains historical evidence; no live
> 1.2 session was opened for Mission 019A. Set `OPENAI_LIVE_MODEL=gpt-live-1.1`
> for the explicit rollback. See
> [GPT-LIVE-1.2-AUDIO.md](GPT-LIVE-1.2-AUDIO.md).

## Protocol requirements

Typed input is supported in both delegation modes; callers can switch between
speaking and typing in the same session.

### Responses delegation

- Reply aloud to a typed conversational message:
  `session.thinking.append` with `delegation_id: null` and content such as
  `The caller typed "...". Reply aloud now.`
- Send exact values/text to the backend:
  `response.item.create` with item
  `{ "type": "message", "role": "user", "content": [{ "type": "input_text", "text": "..." }] }`,
  then `response.create` when ready to run or continue backend work.
- If the backend is waiting for function results, every required
  `function_call_output` must be returned before `response.create`.
- Queuing typed text does not cancel already-running work.

### Client delegation

- The application owns the backend, so typed values can be sent directly to
  that backend. A short factual summary can be mirrored with
  `session.thinking.append` (`delegation_id: null`) or spoken with
  `session.commentary.append`.

## Can a real GPT-Live session be established without microphone acquisition?

- **WebSockets (`wss://api.openai.com/v1/live/sessions`)**: yes in principle.
  The server authenticates with the standard API key, sends `session.start`
  with the live model, audio format/voice and delegation config, waits for
  `session.started`, and exchanges JSON events. Typed input uses the events
  above; continuous `session.input_audio.append` is optional for typed-only
  use. No browser microphone permission exists on this path.
- **WebRTC (`POST /v1/live/sessions` + browser `RTCPeerConnection`)**: the
  browser can create a peer connection and `oai-events` data channel without
  calling `getUserMedia`; a receive-only audio transceiver can be added for
  assistant audio. This does not fake or bypass permissions because no capture
  permission is requested at all. However, the official quickstart adds a
  microphone track and the current StageMind client still requires
  `getUserMedia` in `supported()` / `connect()`. A typed-only WebRTC path
  should be implemented as a separate, explicit transport mode only after a
  real funded session verifies that OpenAI accepts an offer without a send
  audio track (or with a recvonly transceiver).

## Current implementation stance

- No microphone permission is faked or bypassed.
- Canvas Studio typed conversation uses the ordinary Responses API adapter and
  works independently of GPT-Live session availability.
- Microphone-free GPT-Live typed verification is recorded via
  `scripts/gpt-live-typed-check.ts`: primary WebSocket with no `getUserMedia`,
  typed backend message + tool call + result + continuation, and typed
  reply-aloud after sending synthetic silent PCM frames to advance the input
  timeline. No private reasoning or raw audio was stored.
- Remaining blocker: physical microphone capture/playback paths on this
  workstation (no microphone available) remain unverified.
- Mission 019A adds configurable `gpt-live-1.2` selection (default) with an
  explicit `gpt-live-1.1` rollback and bounded `speech_eagerness` (`low`,
  `medium`, `high`) on 1.2 only. Audio-only operation still requests no camera
  or microphone in typed mode; video/camera context is not implemented.

## Mission 013 integration (Canvas Studio)

The verified primary WebSocket typed transport is now implemented as
`server/gpt-live-session.ts` and wired to the running Canvas Studio controller
and shared show-tool registry (`scripts/canvas-studio.ts`). Canvas Studio shows
a `GPT-Live (typed WebSocket)` provider option with Connect/Disconnect/End
session controls, typed conversation input, optional PCM audio playback, session
status, tool activity, usage and estimated cost. No microphone permission is
requested; typed input and tool results use the real provider events and the
authoritative dispatcher rather than predefined results. See
[CONVERSATIONAL-CANVAS.md](CONVERSATIONAL-CANVAS.md) for routes, rollover policy
and the bounded live verification script.
