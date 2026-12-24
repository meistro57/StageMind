# Conversational Canvas Studio and shared AI tools

Status: implemented and verified offline, in Chromium with mocked provider
events, with bounded local `gpt-oss:20b` Ollama inference, with a bounded real
OpenAI `gpt-5.4-mini` Responses API conversation through Canvas Studio, and
with a real microphone-free GPT-Live typed WebSocket session using
`gpt-5.4-mini` Responses delegation. No microphone or camera permission was
requested.

Mission 028 (v0.14.0) adds an explicitly enabled microphone path for the
production Director conversation while retaining typed GPT-Live and Canvas
Studio as described here. See `docs/FULL-DUPLEX.md` for microphone capture,
VAD, barge-in, Voice Lab diagnostics, safety/session rules and the owner
acceptance checklist.

## Launch

```sh
npm run canvas:studio
```

Open `http://127.0.0.1:3010/studio`. Optional loopback port:

```sh
npm run canvas:studio -- --port 3011
```

Canvas Studio remains loopback-only and refuses non-loopback clients, foreign
Host headers and foreign Origin headers. The production server is unchanged.

## One authoritative tool registry and dispatcher

`server/show-tools.ts` is the single source for the closed show-tool surface:

- `read_show_state`
- `read_show_outline`
- `read_live_canvas`
- `canvas-patch`
- `request_show_action`

`SHOW_TOOL_DEFINITIONS` drives provider registration. `executeShowTool` performs
strict argument validation and calls the existing stage/canvas controllers.
`createShowToolRegistry` adds the shared dispatcher used by Canvas Studio,
`POST /api/show/tools`, and the live-voice adapter:

- **Session-scoped capability grants** capture production id/revision, activation
  epoch, session generation, allowed tools, show-control enablement, expiry, a
  call budget and revocation state.
- **Strict validation** runs before dispatch: object-only JSON, exact keys,
  bounded integers/strings/ops and closed action enums. Unknown tools are
  refused before controller execution.
- **Bounded results** are canonical (`ok`, `tool`, `callId`, `status`,
  `result`/`refused`/`error`, `code`, `scope`, revision metadata) and truncated
  to a byte budget. Pending draft contents are never returned by read tools.
- **Fencing** rejects stale production/activation scope, stale session
  generation, revoked/expired/unknown grants, capability-denied tools, STOP
  mutations, duplicate call ids, patch request-id replays and exhausted call
  budgets. Read-only tools stay available under STOP; every mutating tool is
  refused.
- **Director boundaries** are preserved: `canvas-patch` stays pending by default
  and requires exact-revision approval. Approval is not an AI tool. Direct mode
  remains an explicit director setting. `request_show_action` additionally
  supports `live-canvas-undo` and `live-canvas-clear`, both through the existing
  controller and STOP guard, and neither approves pending content.

Three independent input adapters reuse the same registry and controllers:

1. **Offline deterministic simulator** (`server/conversation-simulator.ts`)
2. **Text conversation** (`server/ai-conversation.ts`) with local Ollama and
   remote text providers
3. **Live voice provider** (`server/live-voice-tools.ts` plus the shipped
   `client/app.js` event path)

## Canvas Studio chat panel

The existing dark Canvas Studio workspace has an integrated, collapsible chat
panel beside the canvas and inspector. It provides conversation history,
multiline input (Enter sends, Shift+Enter adds a newline), Send, Stop
generation, Clear conversation with confirmation, provider/model status and
selection, tool activity with revision references and pending-approval
indicators, and example-command buttons. Text interaction requests no
microphone or camera permission.

The composer is a persistent footer (`#chat-composer`) outside the scrollable
conversation, tool-activity and GPT-Live feed (`#chat-scroll`), so the input,
Send/Stop/Clear controls and request status stay visible at laptop viewport
heights in both simulator and GPT-Live modes. The feed owns scrolling, scrolls
to new messages only while the operator is near the latest message, and keeps
example commands in a collapsible section inside the feed so they never push
the composer out of view. The textarea grows up to a bounded height, and an
unsent draft survives provider/model refresh, state updates, panel collapse and
expand, and feed scrolling.

### Input modes

| Mode | Behaviour |
| --- | --- |
| Offline Simulator | Deterministic, clearly labelled scripted responses. Not a real AI model. No credentials or network. |
| Local Ollama | Native local Ollama `/api/chat` tool calling. Discovers installed models with `/api/tags` and inspects selected model capabilities with `/api/show`. |
| Remote Text Provider | Optional server-side OpenAI Responses API adapter. Credentials stay on the server; no request is sent until a user sends a message. |

### Offline simulator commands

- `Draw a rectangle.`
- `Add a circle.`
- `Draw the solar system.`
- `Show the AI memory diagram.`
- `Move the selected object.`
- `Change its colour.`
- `Undo the last change.`
- `Inspect the drawing.`
- `Clear the canvas.`

The simulator also understands labelled circles, directional moves, resizing
and references such as `Move that circle to the left`, `Make it larger` and
`Change the previous label to "Updated"`. Every simulated reply is marked
`Simulated` in the UI and prefixed with `Simulated assistant:` in text. The
simulator uses the same validated `canvas-patch` / `request_show_action`
dispatcher as real providers.

## Conversation continuity

The conversation manager maintains bounded history and explicit references to:

- the currently selected element and its approved/pending source,
- recently modified/created element ids, with nested group children tracked,
- the last request id and drawing revision (`approved` vs `pending`),
- the last resolved reference.

Reference resolution prefers an explicit element id or selected element, then a
matching recently modified element, then a unique matching element. Ambiguous or
missing references request clarification and do not dispatch a mutation. A
resolved reference modification is guarded so a model patch cannot silently
modify unrelated element ids. Pending previews remain separate from approved
drawing state and are never auto-approved.

## Provider configuration

### Local Ollama

Environment:

- `OLLAMA_HOST` — loopback HTTP URL, default `http://127.0.0.1:11434`.
  Non-loopback URLs are refused.
- `OLLAMA_MODEL` — default `gpt-oss:20b`.
- `OLLAMA_NUM_CTX` — context token budget, default `8192`.
- `OLLAMA_THINK` — optional `low`, `medium`, `high`, `true` or `false`.
  When unset, thinking-capable local models (verified with `gpt-oss:20b` whose
  Ollama default is `medium`) default to bounded `low` reasoning. Without that
  bound the model can spend a 1024-token output budget entirely on reasoning,
  returning `done_reason=length`, zero visible text and zero tool calls.

The adapter uses `POST /api/chat` with `stream: false`, native nested function
tool definitions and `options.num_ctx` / `options.num_predict`. Tool results are
returned as `role: "tool"` messages. Model discovery uses `GET /api/tags`;
selected-model capability/context inspection uses `POST /api/show`; running
GPU/VRAM/context metadata can be reported from `GET /api/ps`.

Cloud/remote-tagged models (for example `:cloud` / `remote_host`) are never
selectable or callable. The adapter never downloads models, pulls models,
terminates processes or modifies global Ollama configuration. Only local
installed tools-capable models are recommended; non-tools models show a warning.

### Remote text provider

Environment:

- `TEXT_PROVIDER_API_KEY` (fallback `OPENAI_API_KEY`) — read server-side only.
- `TEXT_PROVIDER_MODEL` (fallback `OPENAI_BACKEND_MODEL`, default
  `gpt-5.4-mini`).

The adapter uses the verified OpenAI Responses endpoint `/v1/responses` with
`store: false`, server-side bearer authorization, flat Responses function tools,
and `function_call` / `function_call_output` conversation items correlated by
`call_id`. Provider status is explicit (`not-configured`, `ready`, `connected`,
`error`) and errors are sanitized so keys never reach the browser or evidence.
Offline tests use injected mock fetch fixtures; bounded real verification with
`gpt-5.4-mini` (7 conversational drawing prompts, real tool calls, visual
memory, 19 API calls, 104,723 tokens, estimated $0.070318) is recorded in
`.stagemind/mission-012/openai-live-evidence.json`. Error classification
distinguishes authentication, insufficient credits, rate limits and
model-access errors.

## Live voice provider integration

Verified against the current GPT-Live delegation documentation: tool calling
for delegated work belongs to **Responses delegation**. The server session
configuration keeps client delegation as the default and, when AI show control
is enabled, uses `delegation: {type: "responses"}` with `backendModel` and the
show tools derived from `SHOW_TOOL_DEFINITIONS` (`toResponsesToolDefinitions()`,
non-strict provider registration because StageMind enforces strict validation).
Session creation issues a session-scoped grant and returns its id to the
browser as an opaque capability.

The verified result-return path is:

1. Live emits `response.event` containing nested `response.created`,
   `response.output_item.done` (`item.type === "function_call"` with `call_id`,
   `name`, `arguments`) and `response.completed` events. Response delegation sets
   `parallel_tool_calls: true`, so one response may carry several function calls.
2. `server/live-voice-tools.ts` (or the browser relay in `client/app.js`) sends
   each call through the shared registry with the session grant and collects its
   result per response id.
3. When `response.completed` arrives, every required result is returned as
   `response.item.create` with a `function_call_output` item matched by
   `call_id`; exactly one `response.create` then continues the delegated
   response. Forwarded `response.completed` snapshots normally carry an empty
   `response.output` array; calls come from the individual
   `response.output_item.done` events (an output array containing calls is
   handled defensively without duplicates). A completed response with no calls
   sends nothing.
4. Duplicate call/item/completed events are ignored; malformed, unknown, STOP,
   revoked and stale calls return structured refusals as tool outputs without
   mutating. Closing/expiring a session drops delayed events and in-flight
   results and blocks later mutation.

The server adapter and shipped client relay are covered by offline mocked-event
tests; a real microphone-free GPT-Live WebSocket typed session is recorded in
`.stagemind/mission-012/live-typed-evidence.json`. The physical microphone
capture/playback path remains unverified on this workstation.

## Studio HTTP routes

Existing loopback/host/origin protections apply. All mutation routes are POST
with a matching same-origin `Origin`.

- `GET /api/studio/ai/providers[?refresh=1]` — provider statuses, models,
  capabilities and current conversation.
- `GET /api/studio/conversation` — conversation history, tool activity,
  references, pending-approval indicator and budgets.
- `POST /api/studio/ai/provider` `{providerId, model?}` — select an available
  provider/model; selection is explicit and history is preserved.
- `POST /api/studio/chat` `{message, selectedElementId?, selectedSource?, providerId?, model?}`
  — run one bounded conversational tool loop.
- `POST /api/studio/chat/cancel` — abort in-flight generation; late provider
  results are discarded and stale tool calls cannot mutate.
- `POST /api/studio/conversation/clear` — clear history/tool log/references with
  UI confirmation; drawing/pending/approved state is unchanged.
- `POST /api/studio/selection` — update the conversation's selected element.

## Budgets and safety

Defaults: `contextTokens = 8192`, `maxOutputTokens = 4096`, `maxToolCallsPerTurn
= 6`, `maxToolLoops = 5`, `maxTurnTokens = 16384`, bounded tool result/argument
sizes, bounded history length, bounded provider timeouts and cancellation. The
provider sees only bounded approved-drawing context and read-only spatial
inspection results; pending draft document contents are not exposed through
`read_live_canvas`. Models cannot execute code, use shell/filesystem tools,
approve revisions, clear STOP or reach credentials.

## Empty responses, diagnostics and reference reconciliation

Provider responses carry sanitized diagnostics (`doneReason`, `evalCount`,
`promptEvalCount`, visible content length, tool-call count, thinking present
and length, effective `think`/`num_ctx`/`num_predict`) without ever exposing
reasoning text. When a provider returns no visible text and no tool calls,
Studio shows an actionable diagnostic error (for example `done_reason=length`,
`eval_count=1024/1024`, `prompt_eval_count=1237`, visible content `0`,
reasoning effort `medium`, and the `OLLAMA_THINK=low` remedy) instead of the
old generic empty-response sentence. Ollama malformed tool-call parse failures
are also reported as a sanitized actionable error.

Conversation references are reconciled against the authoritative canvas before
every model turn and after every tool result. Deleted elements are invalidated,
manual clear/undo/approval/rejection/replacement/external edits are reflected,
empty canvas state is stated explicitly to the model, and historical drawings
are kept separately from current state (never described as currently existing).
Element presence tokens prevent stale references from targeting newly created
elements that reuse an old id. Manual and AI-initiated clear/undo use the same
reconciliation path across all providers.

## Visual memory

Optional local visual memory is documented in
[VISUAL-MEMORY.md](VISUAL-MEMORY.md). It is off unless
`VISUAL_MEMORY_ENABLED=1`, uses local JSON files under `VISUAL_MEMORY_DIR`, and
never requires Redis, Qdrant or remote Hive access.

## GPT-Live typed input without a microphone

Verified protocol notes for typed input through GPT-Live Responses delegation
are in [GPT-LIVE-TYPED-INPUT.md](GPT-LIVE-TYPED-INPUT.md).

## Local Ollama verification evidence

Bounded inference against local `gpt-oss:20b` using the installed Ollama
service is reproducible with:

```sh
node scripts/ollama-live-check.ts
```

It writes `.stagemind/mission-011/ollama-live-evidence.json` and distinguishes
actual local-model tool calls from manual director actions and a manually
constructed malformed-argument fixture. Measured on this workstation (RTX 5000
Ada, 32 GB VRAM, warm model):

- Actual-model phases: 7/7 met (read canvas, propose rectangle, add labelled
  circle, modify previous object, explain drawing, request undo, malformed
  arguments rejected).
- First response latency: ~0.73 s (provider call ~0.54 s); warm load time
  observed ~2 ms. An earlier cold load during the smoke check was 12.376 s.
- Tokens/sec: ~105.7 tok/s average in the final run (earlier run ~113 tok/s;
  eval samples ~102-120).
- Tool-call success rate: 6/7 overall (the one rejection is the intentional
  malformed-argument request); all 6 valid model tool calls succeeded and the
  malformed call was rejected with `arguments.invalid`.
- Context: 8192 tokens; `/api/ps` running context length 8192.
- GPU allocation: 12,861,015,326 / 12,861,015,326 bytes in VRAM (100%), 0% CPU
  offloading; RTX 5000 Ada ~26.9-28.0 GiB used of 32.0 GiB total during
  inference.
- Manual malformed fixture (not a model call) rejected with
  `arguments.invalid`.

## Verification

```sh
npm run check
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/conversation-browser-check.ts
```

Browser evidence and 11 screenshots live under
`.stagemind/mission-011/`. They cover the complete typed workflow with pending
preview and approval, modification, spatial inspection finding, undo restore,
STOP mutation block, invalid arguments, duplicate tool call replay, provider
failure recovery, cancellation race and rollover stale-call rejection, with zero
microphone/camera requests, zero page errors and zero external requests.

## Live Sketch progressive drawing (issue #43)

Production Director Conversation adds explicit opt-in **Live sketch mode** inside
authorized Direct authoring (Discuss/Explore/Eli takeover). Preview remains the
default. The provider continues to submit typed validated `canvas-patch` calls;
the server commits them through the same controller and publishes approved
revision metadata. The audience `/stage` animates only committed changes with a
bounded reveal queue and canonical final frames. See
[LIVE-CANVAS.md](LIVE-CANVAS.md) for the reveal plan, SSE metadata, fencing,
fallback and STOP/safety rules.

When Direct/Live Sketch is authorized, the shared backend prompt and Canvas
Studio system prompt encourage several small meaningful patches across a turn
(outline, label, connector, next concept) instead of one giant patch, stable
unique ids, previous revision from tool results, and `read_live_canvas` before
continuing existing work. Each GPT-Live session-start backend briefing includes
the current approved revision, bounded component summary and retained unfinished
intent when available; A→B→C renewal tests confirm new generations extend an
unfinished drawing without replaying existing elements. Speech output ownership
and audio are unchanged and optional: Live Sketch progression has no audio
dependency, and precise word-level synchronization is not claimed.

## Limitations

- Canvas Studio is a loopback development workspace, not the LAN production UI.
- The remote text provider is implemented and mock-tested, not paid-live tested.
- Local model tool-call quality depends on the selected model; `gpt-oss:20b` is
  the verified primary local model on this workstation.
- Live voice provider integration is verified offline with mocked events; a real
  GPT-Live session remains an owner-gated verification step.
- Live canvas and conversation state are in memory and do not survive restart.

## Working-draft inspection and pending history (Mission 013)

The Director can explicitly authorize working-draft inspection from Canvas Studio
(`Authorize draft inspection`, also `POST /api/studio/director` action
`working-draft-inspection` and `POST /api/live-canvas/working-draft-inspection`).
Authorization is off by default and is revoked on production change; it does not
publish anything. `read_live_canvas` accepts optional `{"source":"approved"|"pending","revision":number}`:

- `source` defaults to `approved`. Approved inspections remain the default and
  never include pending draft contents.
- `source: "pending"` is refused with `draft.unauthorized` unless the Director
  authorized working-draft inspection. Authorized results identify
  `source: "pending"`, `revision`, `approvedRevision`, `pendingRevision`,
  `documentId`, a bounded `documentDigest`, bounded inspection elements and
  `findings` (including overlapping shape and overlapping label findings).
- Supplying `revision` detects stale inspection results: a mismatch is refused
  with `inspection.stale` and the current revisions, so a model must inspect
  again before patching.
- Iterative pending revisions use `canvas-patch` with `baseRevision` equal to the
  current `pendingRevision`. Approved audience state is untouched until exact
  Director approval.
- Pending drafts keep bounded revision history (`pendingHistory`) and
  `request_show_action {"action":"live-canvas-pending-undo"}` (or Director
  action `pending-undo`) restores the previous pending revision, or clears the
  first pending draft, without publishing. Pending history clears on
  approval/rejection/clear/production change/rollover. STOP blocks pending undo.
- Audience state (`publicState`, `/stage`, remote/SSE payloads) still only ever
  exposes the approved document; pending draft contents are never sent to the
  audience or to providers that have not been explicitly authorized.

## GPT-Live typed mode in Canvas Studio (Mission 013)

Canvas Studio exposes a microphone-free GPT-Live provider option
(`GPT-Live (typed WebSocket)`) using the verified primary server-side WebSocket
transport `wss://api.openai.com/v1/live/sessions`. The API key stays in the
server process and is never returned to the browser. No `getUserMedia` or
microphone permission is requested.

- Select `GPT-Live (typed WebSocket)` in the provider selector, then
  **Connect**. Connecting rolls the Studio session generation and issues a new
  session-scoped show-tool grant. The default live model is `gpt-live-1.2`
  (`OPENAI_LIVE_MODEL=gpt-live-1.1` is the explicit rollback); optional bounded
  `OPENAI_LIVE_SPEECH_EAGERNESS=low|medium|high` is sent on 1.2 only and shown
  in session status/metadata. Backend `gpt-5.4-mini`, show-tool permissions,
  pauses/rollover and the microphone-free typed path are unchanged. See
  [GPT-LIVE-1.2-AUDIO.md](GPT-LIVE-1.2-AUDIO.md).
- Typed input uses `response.item.create` (user message) plus `response.create`.
  Genuine provider-generated `response.output_item.done` function calls are
  dispatched synchronously through the same authoritative `show-tools` registry
  and running Canvas Studio controller (recording Studio events), never through
  predefined/fabricated tool results. Correlated `function_call_output` items and
  exactly one continuation `response.create` are sent when the response completes.
- Optional **Reply with audio** uses `session.thinking.append`
  (`delegation_id: null`) plus bounded synthetic silent input frames to obtain a
  spoken reply; PCM16 24 kHz chunks are decoded and played with Web Audio without
  microphone capture. Only chunk/byte/transcript/peak/RMS/latency metrics are
  exposed in state.
- The panel shows session status, generation/session id, model/backend model,
  typed messages/spoken transcripts, tool activity (with call ids, source,
  revision, finding codes, revision metadata and round-trip timing), input/output
  usage and estimated cost (live duration at $0.05/min active plus
  `gpt-5.4-mini` token pricing: $0.75 input, $0.075 cached input, $4.50 output
  per million tokens; labelled estimated).
- **Disconnect** sends a best-effort close and revokes the grant; **End session**
  performs explicit graceful termination with `session.close`, waits for
  `session.closed` (bounded timeout), records close reason/usage and rejects
  late events. Reconnecting preserves the approved canvas and historical
  references, drops pending drafts through session-generation rollover and
  fences/finishes old-session calls as stale/expired.

Routes (loopback/host/origin protected): `GET /api/studio/live/state`,
`POST /api/studio/live/connect`, `POST /api/studio/live/disconnect`,
`POST /api/studio/live/terminate`, `POST /api/studio/live/message`
(`{message, speak?}`). `GET /api/studio/ai/providers` includes the `gpt-live`
provider status when configured or not configured.

Bounded live verification: `node --env-file=.env scripts/mission-013-live-check.ts`
runs an isolated rehearsal production end-to-end (inspect pending, correct
overlapping labels, add observer, reinspect, Director approval, audience
publication, audible explanation, visual-memory save/clear/restore, session
rollover and clean termination) and writes sanitized evidence under
`.stagemind/mission-013/live-e2e-evidence.json`.

## Production Director integration (Mission 014)

Canvas Studio remains an independent loopback development workspace. The
production server also wires conversational drawing into the real Director and
stage workflow through the **same** production objects: one live canvas per
active production, one authoritative show-tool registry, the real stage reducer
and SSE bus, and the active production runtime. No Studio routes are exposed on
the production server.

### Production Director controls and routes

The real `director.html` / `director.js` now includes:

- **Conversation** workspace, **Conversational canvas (typed GPT-Live)** panel:
  Connect / Disconnect /
  End session / Interrupt speech, typed request input, explicit speech output
  owner (`off`, `Director browser`, or `Audience stage`), optional Reply with
  audio, message transcript, tool activity, usage and estimated cost. The
  session is microphone-free and uses the existing server-side GPT-Live
  WebSocket manager with the production tool registry and stage/canvas
  controller.
- **Allow AI show actions** is in the Conversation workspace next to the typed
  session controls (typed, allowlisted tool calls; STOP still wins).
- **Live canvas** additions: `Authorize working-draft inspection` toggle,
  `Undo pending` button (pending revision history), exact-revision approval,
  reject, clear, undo approved, export and retained intent. The canvas
  auto-scales the whole drawing to fit while preserving aspect ratio, a
  draggable/keyboard separator resizes the conversation and canvas panels, and
  the expanded canvas workspace provides `Fit`, `Zoom In`, `Zoom Out` and
  `Restore` while keeping the composer, chat history, draft and session state.
- **Visual memory** panel: local opt-in approved-drawing search/list with SVG
  thumbnails scaled to their card boxes, Save approved drawing / Save as new,
  and Restore into pending preview. Restore never overwrites approved content;
  exact Director approval is still required before publication.

Director-gated production routes (same loopback/director-token and Origin checks
as `/api/live-canvas/*`; absent from Canvas Studio's dev-only `/api/studio/*`):

- `GET /api/live-canvas/conversation/state`
- `POST /api/live-canvas/conversation/connect`
- `POST /api/live-canvas/conversation/disconnect`
- `POST /api/live-canvas/conversation/terminate`
- `POST /api/live-canvas/conversation/interrupt` `{reason?}`
- `POST /api/live-canvas/conversation/audio-output` `{owner:"off"|"director"|"stage"}`
- `POST /api/live-canvas/conversation/message` `{message, speak?}`
- `GET /api/live-canvas/memory?q=`
- `POST /api/live-canvas/memory/save` `{title?, tags?, newDrawing?}`
- `POST /api/live-canvas/memory/restore` `{recordId?, drawingId?, version?, query?}`
- `POST /api/live-canvas/memory/compare` and `.../delete`

Activation of a production cartridge updates the same single live canvas scope
and disconnects any stale conversational session; production changes reset
working-draft authorization and pending drafts while preserving existing
production/remote/cartridge behavior.

### Speech output ownership and safety

GPT-Live spoken output is delivered on the SSE bus as `live-speech` frames
(`start`, `chunk`, `end`, `cancel`) and is explicitly owned by exactly one
consumer role:

- `director` — only the Director console EventSource (`?role=director`) receives
  and plays the PCM16 Web Audio buffer.
- `stage` — only the audience stage EventSource (`?role=stage`) receives and
  plays it; the audience page must have taken its audio preparation gesture.
- `off` — no audio is delivered or played.

The server never sends director-owned speech to the stage or stage-owned speech
to the Director/remote, and audio is not returned as raw chunks in the message
HTTP response for production playback. `client/live-speech-player.js` is shared
by Director and stage; it ignores wrong-owner/unknown-utterance/late/duplicate
chunks, plays ordered chunks once, cancels on interrupt/owner change/generation
change/session end, and stops immediately on STOP, mute, blackout or Private.
Speech is suppressed while STOP/muted/blackout/blank or when output owner is
off; clearing safety never auto-resumes old audio. Approval of a drawing only
applies the exact-revision canvas change and never changes output ownership or
starts speech.

Since Mission 024 the shared player streams ordered PCM chunks into a dedicated
AudioWorklet ring buffer (`client/pcm-ring-player.worklet.js`) when available,
with startup prebuffer, low/high-water thresholds, adaptive jitter buffering,
24 kHz-to-context resampling, bounded overrun, starvation recovery and short
gain ramps. If AudioWorklet module loading is unavailable or fails, it keeps the
whole-utterance `AudioBufferSourceNode` fallback and reports worklet-only
counters as unavailable. The Director **Voice Lab** workspace surfaces measured
buffer, jitter, drift, interruption, owner/generation, latency, waveform and
main-thread/rendering correlation values; see `docs/AUDIO-INTEGRITY.md`.
GPT-Live typed-session handshake/connection errors are classified and
sanitized without exposing API keys or authorization headers.

Production operation requires Node.js 24+, a browser, internet access to
`api.openai.com` for GPT-Live (server-side `OPENAI_API_KEY`), microphone
(optional existing WebRTC voice workflow), projector and speakers. Ollama,
Qdrant, HiveMind and workstation GPUs are not required: Ollama is Canvas Studio
development-only, Qdrant/HiveMind continuity/context are optional and absent by
default, and visual memory is opt-in local JSON.

### Real multi-browser rehearsal evidence

`PLAYWRIGHT_MODULE=... node --env-file=.env scripts/mission-014-rehearsal-check.ts`
starts an isolated loopback production fixture with real Director, `/stage` and
paired remote Chromium pages and bounded real GPT-Live calls. Evidence and
synchronized Director/stage screenshots are written under
`.stagemind/mission-014/`.
