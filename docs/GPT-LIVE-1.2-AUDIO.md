# GPT-Live 1.2 audio migration (Mission 019A, issue #59)

Status: **Slice A implemented and verified offline on 2026-12-21.** No live
provider call, microphone acquisition, camera permission or video transport was
used for this work. Live 1.2 entitlement, audible speech and physical microphone
behavior remain owner-run verification.

## Official documentation checked (2026-12-21)

- Model and pricing:
  <https://developers.openai.com/api/docs/models/gpt-live-1.2> (`.md`)
- Migration guide:
  <https://developers.openai.com/api/docs/guides/live-migration> (`.md`)
- Getting started:
  <https://developers.openai.com/api/docs/guides/live> (`.md`)
- Managing sessions:
  <https://developers.openai.com/api/docs/guides/live-conversations> (`.md`)
- WebSocket transport:
  <https://developers.openai.com/api/docs/guides/voice-websockets> (`.md`)
- Rollback model:
  <https://developers.openai.com/api/docs/models/gpt-live-1.1> (`.md`)

Verified points used by this slice:

- Model ID `gpt-live-1.2`; input modalities audio, text, video; output audio,
  text. Slice A stays audio/text only.
- Active audio sessions are `$0.05/min`; active with video is `$0.07/min`;
  standby is `$0.02/min`; backend model/tool usage is billed separately.
- Upgrade from 1.1 by setting `session.model` to `gpt-live-1.2` on a new
  session, keeping the existing backend model and tools. Audio-only media setup
  is unchanged.
- `speech_eagerness` is bounded to `low`, `medium` (default when omitted), or
  `high`. For WebRTC it belongs in the `session` object sent to
  `POST /v1/live/sessions`; for WebSocket it belongs in the first `session.start`
  event. The active value can be read from `event.session.speech_eagerness` on
  `session.started`.
- WebRTC negotiates audio format on the media track and omits `audio.format`;
  WebSocket keeps `audio.format: { type: "audio/pcm", rate: 24000 }`.
- `gpt-live-1.1` remains audio/text and supports the existing session payload.

## Inventory before the change

| Area | Current implementation | Slice A outcome |
| --- | --- | --- |
| Model selection | `OPENAI_LIVE_MODEL` parsed in `server/config.ts`; session defaults in `server/gpt-live-session.ts` and `server/protocol.ts`; Canvas Studio reads the same env names in `scripts/canvas-studio.ts`. | Default is `gpt-live-1.2`; explicit `OPENAI_LIVE_MODEL=gpt-live-1.1` rollback; unsupported IDs fail at startup. |
| WebRTC session creation | `server/openai.ts` (`createGateway`) sends `POST /v1/live/sessions` with `sessionConfiguration()` from `server/protocol.ts`; `server/index.ts` chooses client vs Responses delegation from show-control state. | Same endpoint and auth. `speech_eagerness` is included for 1.2 only; backend model, tool list and delegation rules are unchanged; `audio.format` remains omitted. |
| Typed Director conversation | `server/gpt-live-session.ts` opens `wss://api.openai.com/v1/live/sessions`, sends `session.start`, and uses typed `response.item.create` + `response.create`; `server/production-conversation.ts` and Canvas Studio share the same broker, registry and speech router. | Same microphone-free typed flow and exact-revision tool approval. `session.start` selects 1.2 by default and includes `speech_eagerness` when configured. |
| Microphone bench | `client/app.js` uses `getUserMedia` only after an explicit Connect, negotiates WebRTC via `/api/sessions`, and reuses the same continuous-voice rollover policy. | Model and reply timing are read from `/api/config`; no automatic microphone open or reconnect; rollover policy unchanged. |
| Delegation | Responses delegation uses `gpt-5.4-mini` with the closed `SHOW_TOOL_DEFINITIONS`/`SHOW_TOOL_NAMES` surface and session-scoped grants; client delegation carries no tool definitions. | Unchanged. Tests pin the same backend model, tool names, `parallel_tool_calls` and exact-revision approval. |
| Rollover and continuity | `server/rollover.ts`, `server/continuity.ts` and session-generation fencing handle provider renewal and old-session rejection. | Unchanged; typed 1.2 rollover is covered by fake-transport tests with speech eagerness and backend/tool continuity. |
| Tests | Offline suite, Mission 013 Studio browser check, Director/conversation/Live Sketch/stage-audio Chromium regressions. | New fake-transport 1.2/1.1 tests and updated config/payload tests; all listed checks pass offline. |

## Configuration

| Environment | Values | Behaviour |
| --- | --- | --- |
| `OPENAI_LIVE_MODEL` | `gpt-live-1.2` (default) or `gpt-live-1.1` (rollback) | Selected for WebRTC, typed WebSocket, Director conversation and Canvas Studio. Anything else is a startup error. |
| `OPENAI_LIVE_SPEECH_EAGERNESS` | `low`, `medium`, `high` (optional) | Sent as `session.speech_eagerness` for 1.2. Omitted when unset (provider default `medium`) and omitted entirely on the 1.1 rollback. Invalid values fail at startup. |
| `OPENAI_BACKEND_MODEL` | default `gpt-5.4-mini` | Unchanged by the live model choice. |
| `OPENAI_LIVE_VOICE` | default `halo` | Unchanged. |

Rollback is one environment line:

```sh
OPENAI_LIVE_MODEL=gpt-live-1.1
```

The 1.1 rollback deliberately omits `speech_eagerness` so existing 1.1 sessions
keep their previous wire payload. No camera permission, video transceiver,
video track or video billing path exists in Slice A; the documented `$0.07/min`
video rate is exposed in `GPT_LIVE_PRICING` only for the later opt-in Slice B
work.

## Preserved boundaries

- Typed GPT-Live interaction remains microphone-free and never calls
  `getUserMedia` for camera or microphone.
- Narration, ambient music, live-speech owner routing and audience audio
  preparation gestures are unchanged.
- Pending canvas drafts remain Director-only and require exact-revision approval;
  Direct mode remains opt-in.
- STOP/blackout/mute remain server-authoritative and are not AI actions.
- Tool permissions, session-scoped grants and backend model are not changed by
  the live model switch.
- Context continuity, rollover, reaper limits, server-side key handling and
  offline operation without a key remain intact.
- No paid API or live-provider call is made by automated checks.

## Offline verification

```sh
env -u OPENAI_API_KEY -u TEXT_PROVIDER_API_KEY npm run check
env -u OPENAI_API_KEY -u TEXT_PROVIDER_API_KEY node scripts/mission-014-portability-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/mission-013-browser-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/conversation-browser-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/director-browser-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/live-sketch-browser-check.ts
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/stage-audio-browser-check.ts
```

Offline evidence recorded for this slice:

- `npm run check`: typecheck clean; **821 tests, 816 passing, 5 expected skips,
  0 failing** with provider env keys unset.
- New `tests/gpt-live-1.2-audio.test.ts` (fake socket/fetch transport only):
  1. default 1.2 WebSocket and WebRTC payloads keep `gpt-5.4-mini`, the closed
     tool list and `parallel_tool_calls`; `speech_eagerness` is bounded and
     `audio.format` stays omitted for WebRTC; provider auth stays server-side;
  2. explicit 1.1 rollback omits `speech_eagerness`, keeps the old payload and
     completes a typed turn;
  3. setup errors are classified, sanitized/redacted, cancel active turns and
     allow a clean reconnect;
  4. disconnect cancels an active turn, revokes the grant, ignores late events
     and reconnects with a new generation/session;
  5. `interruptSpeech` cancels streamed PCM audio and discards buffered chunks.
- Existing typed 1.2 rollover test now asserts model, speech eagerness,
  backend model and approved-canvas continuity across A→B.
- Production Director test asserts 1.2/eagerness payload with unchanged tools;
  HTTP config tests cover `/api/config` exposure and 1.1 rollback.
- Portability check: 44/44 checks passed.
- Browser regressions (headless Chromium, mocked/local services, zero external
  requests): Mission 013 Studio 7/7, conversation 4/4, Director 12/12, Live
  Sketch 3/3, stage audio 3/3.

## Limitations and owner verification

Not verified by this slice:

- No live `gpt-live-1.2` session was opened; the project must actually have
  access to the model. A 403/404 on live creation must be checked with the
  provider account separately.
- Acceptance of `speech_eagerness` and its audible effect on reply timing were
  verified only against the documentation and fake transport.
- Physical microphone capture, WebRTC audio latency and continuous-voice A→B
  rollover remain physical/provided-by-owner checks.
- Slice B video/camera context is not implemented. No camera permission or video
  track is requested or negotiated; `docs/REHEARSAL-CHECKLIST.md` records the
  owner-run live checks.
