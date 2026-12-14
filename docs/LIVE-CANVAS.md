# Live AI-authored canvas

Status: implemented and offline-tested on `main`. Live GPT-Live tool execution,
projector timing and hardware remain unverified until Mark runs the checklist.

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

## Director controls

The director panel shows approved/pending revisions, Direct/Authoring state,
last findings, retained intent, a local preview of the pending/approved document,
Approve, Reject, Clear, Undo, Export and Save intent. Export writes the approved
visual as JSON for a later Reassemble/cartridge save; it is an integration hook,
not an automatic publication or cartridge modification.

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
generation is refused. A new session generation drops stale pending drafts while
preserving the approved canvas and revision. Production switch/deactivation invalidates pending, live
state, generation requests and approvals.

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
