# Interactive canvas studio

The canvas studio is a loopback-only development workspace around the existing
live-canvas controller, Mission 003 scenario engine, show tools, stage reducers
and `client/visual.js` renderer. It is not part of the production server and is
never exposed to LAN clients.

## Launch

```sh
npm run canvas:studio
```

Default URL:

```text
http://127.0.0.1:3010/studio
```

Optional port on loopback only:

```sh
npm run canvas:studio -- --port 3011
node scripts/canvas-studio.ts --port 0
```

The CLI accepts `--port <number>` and `--help`. It rejects unknown arguments,
including any attempt to pass `--host`. The server always binds `127.0.0.1` and
refuses requests whose socket address or `Host` header is not loopback.

## Workspace

- **Left panel** - all ten built-in scenarios with descriptions, active state,
  reset, and a custom scenario JSON editor/file loader. Custom scenarios pass
  through the same `validateScenario` rules as the offline CLI.
- **Centre viewport** - responsive SVG preview with approved/pending selection,
  animated/reduced-motion toggle, pause/resume and deterministic animation
  sampling, zoom controls, pointer drag panning, wheel zoom, fit-to-screen,
  fullscreen preview, an optional coordinate grid and independently toggleable
  spatial overlays (bounding boxes, centres, IDs, rulers, collision highlights,
  overflow indicators and selected dimensions). See
  [spatial inspection](SPATIAL-INSPECTION.md).
- **Conversational chat panel** - integrated, collapsible panel with a persistent composer anchored below a scrollable conversation/tool/GPT-Live feed, conversation history, multiline auto-sizing input (Enter sends, Shift+Enter newline), Send, Stop generation, Clear conversation with confirmation, provider/model status and selector, offline simulator / local Ollama / remote text provider input modes, tool activity log, drawing revision references, pending-approval indicator and collapsible example commands. Unsent drafts survive provider changes, state refreshes and collapse/expand. The offline simulator is clearly labelled scripted behaviour. Text interaction requires no microphone or camera. See [conversational canvas](CONVERSATIONAL-CANVAS.md).
- **Right inspector** - current document and revision, multi-component sketch
  element hierarchy and IDs, selected element JSON properties, selected spatial
  geometry/local-transformed-viewport coordinates, parent hierarchy, artboard
  distances, nearby objects, potential overlaps, confidence/limitations,
  spatial diagnostics, validation findings, stage state/visibility, session
  generation/scope, pending/approved status, multi-frame temporal inspection,
  configurable-clearance free space and click hit testing, spatial report
  export and consolidated visual quality report export. The Inspection and
  correction panel runs the bounded closed-loop proposal engine on isolated
  copies, shows before/after previews, resolved/introduced/remaining findings
  and explanations, supports explicit Accept into pending preview, Reject,
  Undo and machine-readable correction report export. No proposal is auto-
  published or used to mutate the approved source directly. See
  [spatial inspection](SPATIAL-INSPECTION.md).
- **Conversational verification** - `scripts/conversation-browser-check.ts` exercises typed workflows, approval, modification, inspection findings, undo, STOP refusal, invalid arguments, duplicate calls, provider error recovery, cancellation races and rollover stale-call rejection under `.stagemind/mission-011/`.
- **Bottom execution controls** - Run scenario, Step forward, Reset, Approve,
  Reject, Undo, Clear, Simulate rollover, STOP, Recover, Authoring/Direct toggles
  and scrollable event history.
- **Authoring patch workspace** - editable JSON patch, example patches including
  an explicitly rejected out-of-bounds path example, Validate and Apply. All
  patches go through `CanvasPlaygroundSession` / `createLiveCanvas.applyPatch`;
  validation uses a replayed isolated session and never mutates the live state.

### Patch JSON format

The editor contains a patch envelope without client-supplied production scope.
The studio controller derives scope from the active session.

```json
{
  "baseRevision": 1,
  "requestId": "studio-patch-1",
  "ops": [
    {
      "op": "add",
      "element": {
        "id": "studio-box",
        "kind": "rect",
        "x": 40,
        "y": 40,
        "w": 180,
        "h": 100,
        "fill": "accent"
      }
    }
  ]
}
```

Validate reports validation findings and never commits. Apply returns the same
named findings on rejection and includes the updated studio state. Replayed
requests, stale revisions, malformed envelopes, unsafe paths and STOP-protected
patches produce human-readable rejection messages and rejected history entries.

## Architecture

- `scripts/canvas-playground.ts` exposes `CanvasPlaygroundSession` so the CLI,
  static gallery and studio share the same scenario execution, validation,
  publication and snapshot logic.
- `scripts/canvas-studio.ts` is a separate development HTTP server. It serves
  static studio assets and JSON routes under `/api/studio/*`. Production
  `server/index.ts` does not import it.
- `scripts/canvas-studio/` contains the static HTML, CSS and browser module.
  The browser imports the existing production renderer from
  `/studio/visual.js` (`client/visual.js`) and uses `mountVisual`. Correction
  proposals are generated and accepted through `/studio/corrections.js`,
  `/studio/spatial.js` and the existing validated patch routes. Versioned
  visual-intent contracts live in `/studio/intent.js`. The separate examples
  are `examples/corrected-solar-system.scenario.json`,
  `examples/solar-system-v2.scenario.json`,
  `examples/solar-system-v2-before.scenario.json` and
  `examples/solar-system-v2.intent.json`.
- All mutation routes are `POST` and require an exact same-origin `Origin`
  header matching the loopback `Host` header. Missing or foreign origins are
  refused with `403`.
- Request bodies are bounded JSON objects. Custom scenarios are validated as
  typed data only. Patch operations and stage commands still pass through the
  production controller and reducers. There is no arbitrary HTML, JavaScript,
  raw SVG, provider credential or microphone access.

## Studio API

All routes are available only on the loopback studio server:

- `GET /studio`
- `GET /api/studio/scenarios`
- `GET /api/studio/state`
- `POST /api/studio/load` with `{ "scenarioId": "..." }` or `{ "scenario": {...} }`
- `POST /api/studio/step`
- `POST /api/studio/run`
- `POST /api/studio/reset`
- `POST /api/studio/patch/validate`
- `POST /api/studio/patch`
- `POST /api/studio/corrections/simulate` - validate and apply a candidate
  correction patch envelope to an isolated replay session, returning the
  resulting document and before/after snapshots without mutating live state
- `POST /api/studio/director`
- `POST /api/studio/stage`
- `POST /api/studio/rollover`

`run` resets the active scenario and executes all steps. `step` executes the next
unexecuted scenario step and returns `409` when the scenario is complete.
Interactive director, stage and patch actions do not advance the scenario step
position; they are recorded in event history and included when validating a
later patch through the isolated replay.

## Offline CLI preservation

The Mission 003 CLI and static gallery are unchanged:

```sh
npm run canvas:playground
node scripts/canvas-playground.ts --input my-scenario.json --out /tmp/playground
```

The studio reuses the same engine and does not replace or alter the generated
`.stagemind/canvas-playground/` output format.

## Conversational providers and tools

The chat panel runs through one shared show-tool registry and dispatcher
(`server/show-tools.ts`) that enforces strict arguments, session-scoped grants,
capability allowlists, bounded results, tool-call/token budgets, replay
rejection, STOP/revocation enforcement and production/session-generation stale
call fencing. All drawing changes still go through the existing validated
`canvas-patch` preview/approval controller. The panel supports:

1. **Offline Simulator** - deterministic, clearly labelled scripted commands for
   development without credentials or network.
2. **Local Ollama** - native `/api/chat` tool calling, `/api/tags` model
   discovery, `/api/show` capability inspection, loopback-only host, local models
   only (cloud-tagged models are blocked), no model downloads and no global
   config changes.
3. **Remote Text Provider** - optional server-side OpenAI Responses API adapter
   with server-only credentials, explicit connection state and mock-tested
   fixtures.
4. **GPT-Live (typed WebSocket)** - microphone-free server-side GPT-Live session
   with Connect/Disconnect/End session, typed input, optional audio playback,
   working-draft inspection authorization, tool activity, usage and estimated
   cost. Pending drafts remain director-only and can be inspected only after
   explicit Director authorization; see
   [conversational canvas](CONVERSATIONAL-CANVAS.md).

Conversation continuity reconciles references against the authoritative canvas
before every model turn and after every tool result; deleted elements, manual
clear/undo/approval/rejection/replacement and empty canvas state are handled
explicitly while historical drawings stay separate from current reality.
Ambiguous references ask for clarification. An opt-in local visual memory panel
(`VISUAL_MEMORY_ENABLED=1`) provides approved-drawing thumbnails, timestamps,
search, compare, explicit delete and pending-only restore; see
[visual memory](VISUAL-MEMORY.md). Conversation routes are loopback-only:
`GET /api/studio/ai/providers`, `GET /api/studio/conversation`,
`POST /api/studio/ai/provider`, `POST /api/studio/chat`,
`POST /api/studio/chat/cancel`, `POST /api/studio/conversation/clear` and
`POST /api/studio/selection`, plus microphone-free GPT-Live routes under
`/api/studio/live/*` and working-draft/pending-undo Director actions. See
[conversational canvas](CONVERSATIONAL-CANVAS.md)
for launch details, example commands, provider environment variables, measured
local Ollama results and browser verification evidence.

## Browser verification

Verified in the cached Playwright Chromium browser available in this WSL
environment without installing packages or modifying Windows configuration.
Screenshots are written under the ignored directory:

```text
.stagemind/canvas-studio-screenshots/
```

The verification exercised scenario loading, running, stepping, pending/approved
preview switching, element inspection, patch validation/application,
rollover, STOP visibility and recovery. `scripts/conversation-browser-check.ts`
also holds a persistent-composer regression scenario that checks the composer
and input remain fully visible at 1680×1050, 1440×800 and 1280×720 across
overflowing conversation, GPT-Live mode, provider changes and panel
collapse/expand while preserving an unsent draft.

## Limitations

- Development workspace only; not a production UI and not accessible remotely.
- Offline regression suites use no credentials or network. Explicit bounded
  live verification is available through `scripts/openai-live-check.ts`
  (`--env-file` with a funded key), `scripts/ollama-studio-browser-check.ts`
  and `scripts/gpt-live-typed-check.ts`; screenshots and sanitized evidence are
  written under `.stagemind/mission-012/`. No microphone capture is used.
- Pending previews are development-only director views and must not be copied
  into the audience stage or production cartridge.
- The studio does not provide pixel-level geometry measurement, collision
  testing, text metrics or rendered-pixel self-inspection. Spatial browser
  measurement uses native SVG geometry APIs as documented in
  [spatial inspection](SPATIAL-INSPECTION.md).
- Visual-intent contract evaluation and advanced animation browser evidence
  are available through the intent module and `npm run canvas:animation-check`;
  contracts are supplied as validated data, not through arbitrary code.
- Only one active studio session is held in memory per server process.
- Studio scenario state is in memory and is lost on restart; only opt-in
  local visual memory persists approved snapshots to disk.
- Runtime changes still require the existing production validation and approval
  gates; the studio does not create a second renderer or reducer.

## Future geometry inspection

A later geometry-inspection pass could add read-only measurement overlays derived
from validated sketch elements: bounding boxes, group transforms, path bounds,
overlap/collision checks, text-fit warnings and visible-element hit testing. Those
checks should consume the existing validated document model and renderer output
rather than adding a parallel drawing or rendering engine.
