# Live AI-authored canvas

Status: Preview/Direct and Live Sketch are implemented and covered by offline
and Chromium audience-stage tests on `main`. Live GPT-Live provider execution,
physical projector timing and hardware remain unverified until Mark runs the
checklist.

## What it is

A StageMind-owned live visual for the active production epoch. The AI may submit
a typed, bounded patch; the director previews and approves the exact revision, or
explicitly opts into Direct mode. The audience sees only approved documents.
Pending drafts are director-only.

The live canvas is a `sketch` component in the existing versioned
`VisualDocument` schema. Closed primitives:

- `rect`, `circle`, `ellipse`, `line`, `polyline`, `path` and `text`
- bounded nested `group`s with structured translate/rotate/scale
- fixed colour palette (`ink`, `dim`, `muted`, `accent`, `danger`, `ok`, `paper`, `transparent`)
- absolute allowlisted SVG path commands only (`M L H V C S Q T A Z`), parsed for command arity and finite coordinates
- bounded opacity/translate/rotate/scale animation; reduced motion renders the final static frame

No raw SVG/HTML/CSS/JS, URLs, event handlers, `foreignObject`, external resources
or arbitrary executable content. Text and path values are escaped by the existing
renderer. AI-authored sketches are marked `illustrative: true` with a source that
says they are illustrative, not measured data.

Budgets: document bytes, 20 components, 200 sketch elements, 4 nesting levels,
1000 points, 4000 text characters, 2000 path characters, 20 patch ops, 20
component history entries, animation <= 5s, 30 patches/minute.

## Patch contract

```json
{
  "productionId": "showcase",
  "productionRevision": 3,
  "activationEpoch": 2,
  "sessionGeneration": 7,
  "baseRevision": 4,
  "requestId": "req-...",
  "ops": [
    { "op": "add", "element": { "id": "box", "kind": "rect", "x": 20, "y": 20, "w": 120, "h": 80, "fill": "accent" } },
    { "op": "update", "id": "box", "patch": { "fill": "ok" } },
    { "op": "remove", "id": "old" },
    { "op": "reorder", "id": "box", "toIndex": 0 }
  ]
}
```

The server derives production revision, activation epoch and session generation
from its own state; it does not trust a client-supplied identity. A patch is
applied to a copy, the whole document is revalidated, and only then is it
committed atomically. Stale revision/epoch/generation, replayed request IDs,
duplicate IDs, prototype keys, forbidden fields, invalid references and unsafe
paths return named findings and bounded resync metadata.

## Preview, Direct and safety

- **Preview is the default.** Pending edits are director-only and are never
  served by `/api/stage/visual/live-sketch`, the remote layout or public SSE.
- **Approve** commits the exact pending revision; stale approval is refused.
- **Direct mode** commits immediately. It is reset on production change, STOP,
  and when authoring mode is left.
- Authoring is allowed only in Discuss, Explore or Eli takeover after the
  director explicitly enables it. Other modes are non-authoring.
- STOP blocks patching, approval, publish and undo. Explicit Clear is allowed
  while STOP is latched but does not clear STOP, reveal content or resume audio.
- Blackout and Private hide the canvas on the projection. Mute does not hide it.
- The paired remote may request **Clear live canvas** only. It cannot author,
  approve or read pending content.

## Live Sketch mode

Live Sketch is an explicit opt-in presentation behaviour inside authorized
Direct authoring in Discuss/Explore/Eli takeover. Preview remains the default.
The approved document remains the single canonical source of truth; Live Sketch
only animates already-committed public revisions/operations after the server
validates and commits them. Two things remain distinct on stage: deterministic
progressive rendering of an already-completed validated patch, and genuine
successive model-authored patches that arrive as separate committed revisions
and queue in order. No raw SVG/HTML/JS, partial tool JSON or unvalidated token
stream ever reaches the audience.

- When enabled, a Direct patch publish event carries the approved public
  snapshot plus bounded metadata (approved revision, stable operation/request id,
  opaque production key, production revision, activation epoch, session
  generation, stage revision and paused/speed state). Pending drafts are never
  carried.
- The audience stage builds a deterministic reveal plan from the previous
  committed document to the next one. Only changed element ids are animated;
  unchanged artwork stays static. New rect/circle/ellipse outlines draw as
  progressive polylines, lines and path arrows extend progressively, polylines
  reveal along their segments, then fills and labels appear. The last frame is
  the exact canonical next document rendered by the existing renderer, so the
  settled projection matches Direct mode byte-for-byte.
- The reveal queue is bounded (four queued committed revisions, bounded frames
  per plan). Overflow, revision gaps, duplicate/replayed operations, stale
  scopes/generations/revisions and reconnect state resync to the current
  canonical approved document instead of replaying historical animation. A
  reconnect renders canonical state only.
- Large single patches use a deterministic bounded fallback plan that reveals
  changed elements in increasing batches. Frame pacing is visible and bounded;
  the Director speed selector sets 0.5×, 1×, 2× or 4× (server clamps finite
  speeds to 0.5–4). `prefers-reduced-motion: reduce` renders the final canonical
  frame instantly without intermediate strokes.
- Director controls: **Start live sketch**, **Pause**, **Resume**, speed select,
  **Finish instantly** and **Exit live sketch**, with status text and the normal
  persistent STOP/mute/blackout/navigation safety strip. Enabling requires
  authoring, Direct mode, an authoring mode and no latched STOP.
- STOP, blackout/Private, Clear, leaving authoring mode, disabling Direct or
  authoring, production changes and a new session generation immediately cancel
  or settle in-flight reveals to canonical approved state. Clearing STOP never
  auto-restarts the reveal or audio. Mode switches between authorized modes
  resync pending animation. A late old-generation/or old-scope patch is refused
  server-side and ignored client-side.
- Live Sketch is silent by default and has no audio dependency. When speech is
  separately enabled, drawing commits pace independently from speech playback;
  no precise word-level synchronization is claimed. The server prompt encourages
  small validated patches per turn (outline, label, connector, next concept)
  when Direct/Live Sketch drawing is authorized.
- Generation rollover (A→B→C within one production epoch) settles any authorized
  animation to canonical state and preserves the approved canvas/revision. The
  new session's session-start briefing and `read_live_canvas` expose the current
  approved revision, summary and retained unfinished intent so it can extend the
  drawing with new ids without reconstructing or replaying old strokes.
- The animation queue and runtime/private context are in-memory runtime state and
  never enter a production cartridge. A server restart does not restore them.

Public SSE frames used by Live Sketch:

- `visual-update` keeps `{documentId, revision}` for normal flow; while Live
  Sketch is enabled it may additionally carry the approved public `document`
  snapshot, `liveSketch` `{enabled, paused, speed}`, opaque `scope`,
  `operationId`, `reason` (`patch`/`approve`/`undo`/`clear`) and `stageRevision`.
- `live-sketch` carries bounded control metadata only: `action`, `enabled`,
  `paused`, `speed`, `available`, `unavailableReason`, approved `revision`,
  optional `reason` and opaque `scope`. It never carries pending content or
  drawing payloads.

## Director controls

The director panel shows approved/pending revisions, Direct/Authoring state,
last findings, retained intent, a local preview of the pending/approved document,
Approve, Reject, Clear, Undo, Export, Save intent and the Live Sketch controls
(Start, Pause, Resume, bounded speed, Finish instantly, Exit). Export writes the
approved visual as JSON for a later Reassemble/cartridge save; it is an
integration hook, not an automatic publication or cartridge modification.

The Rehearsal studio uses the same approved document: **Capture approved live
canvas** stores it in the rehearsal draft and creates a `visual` correction the
director can accept. Only on Reassemble does that document enter a production,
re-keyed to a non-reserved visual ID and previewed/validated like any authored
visual. Capturing never mutates or activates a production by itself.

## Continuity

The live canvas is owned by StageMind, not the provider session. Approved canvas
and revision survive voice disconnect, manual Resume and automatic A→B→C
rollover within the same production epoch. A new session's bounded briefing
includes the revision, a component summary (counts plus first text), retained
unfinished intent when the director saved it, and a reference to
`read_live_canvas`. Full drawings and transcripts are not injected.

Generation/request fencing survives rollover: a delayed patch from an old
generation is refused and cannot animate on the audience stage. A new session
generation drops stale pending drafts while preserving the approved canvas and
revision; any in-flight live-sketch reveal is explicitly resynced to canonical
state. The GPT-Live session-start backend briefing includes the current approved
revision, bounded summary and retained unfinished intent. The next generation
can inspect approved state and submit a new incremental patch extending the
unfinished drawing; it never reconstructs or replays prior strokes. Production
switch/deactivation invalidates pending, live state, generation requests and
approvals.

Runtime canvas state is **in-memory only**. A server restart does not restore the
live canvas; the director must recover honestly rather than assume restoration.
Approved production cartridge visuals remain the durable path.

## AI tools

- `read_live_canvas` — approved scope/revision/summary, bounded spatial
  inspection/findings, pending revision exists, retained intent. No pending draft
  contents.
- `canvas-patch` — typed patch through the same server reducer, pending by default
  or direct when authorized. Requires director AI opt-in, authoring and an
  authorizeable mode.
- `read_show_state`, `read_show_outline`, `request_show_action` remain (the action
  enum also supports validated `live-canvas-undo` and `live-canvas-clear`).

All tools run through one shared registry/dispatcher with session-scoped grants,
strict argument validation, bounded results, replay rejection, STOP/revocation
enforcement and generation/scope fencing. The same registry drives the Canvas
Studio offline simulator/text conversation and the mocked-verified GPT-Live
Responses delegation path (`response.event` -> nested `function_call` dispatch
-> all `response.item.create` `function_call_output` results at
`response.completed` -> one `response.create`, with expired sessions dropping
delayed events). The
offline mock route remains `POST /api/show/tools`; mocked integration is not
evidence of an actual live GPT-Live session, which still requires owner-gated
provider verification. See [conversational canvas](CONVERSATIONAL-CANVAS.md).
