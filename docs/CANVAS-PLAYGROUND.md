# Offline canvas playground

The offline canvas playground is a deterministic development runner for the
existing StageMind live-canvas pipeline. It lets us generate, modify, inspect
and reject drawings without GPT-Live, a microphone, a running server, a
projector or any paid provider call.

The runner is `scripts/canvas-playground.ts` and uses the production modules
directly:

- `createLiveCanvas` for ownership, pending/approved state, revision fencing,
  undo, direct mode and publish events
- `validateVisual` for document validation
- `executeShowTool` for the same closed AI show-tool surface
- `initialStage`, `transition`, `parseCommand` and `audienceView` for stage
  state, STOP, modes and canvas commands
- `audienceCanvas` for visibility checks
- `buildRehydrationBriefing` for rollover continuity summaries
- `client/visual.js` `renderVisual` for deterministic SVG previews

There is no second drawing engine and no separate validation path.

For the interactive loopback-only browser workspace built on the same engine, see
[canvas studio](CANVAS-STUDIO.md).

## Commands

```sh
npm run canvas:playground
```

Runs all built-in scenarios and writes to the ignored directory:

```text
.stagemind/canvas-playground/
  index.html
  results.json
  summary.txt
  scenarios/
    <scenario-id>/
      result.json
      approved.animated.svg
      approved.reduced-motion.svg
      pending.animated.svg          # when a pending draft exists
      pending.reduced-motion.svg    # when a pending draft exists
```

Open `.stagemind/canvas-playground/index.html` directly in a browser. It is
static, uses relative paths and has no external resources or scripts.

Options:

```sh
node scripts/canvas-playground.ts --help
node scripts/canvas-playground.ts --out /tmp/canvas-playground
node scripts/canvas-playground.ts --input my-scenario.json --out /tmp/canvas-playground
```

`--input` accepts one scenario object or an array of scenario objects. A
scenario file is validated before execution. Unknown keys, unknown step kinds,
invalid commands, non-JSON values and oversized inputs are refused with named
findings and a nonzero exit status.

The command exits `0` when every scenario passes, including scenarios that
expect specific refusals. It exits nonzero on unexpected failures, invalid
scenario input, invalid arguments or execution errors.

## Output

- `index.html` - static gallery with scenario status, previews, step details,
  findings and links to SVG/JSON files. Previews are embedded with `<img>`
  tags using escaped relative paths; no inline script is emitted.
- `results.json` - aggregate schema version, status, counts and every scenario
  result.
- `summary.txt` - human-readable execution summary.
- `scenarios/<id>/result.json` - per-scenario result with:
  - status and step counts
  - every step's expected outcome and actual outcome
  - before/after snapshots including approved/pending/stage revisions,
    summaries, element IDs, scope, mode, STOP state and canvas visibility
  - named validation findings
  - final state and publication trace
  - relative preview paths
- `scenarios/<id>/*.svg` - deterministic animated and reduced-motion previews
  rendered from validated approved and pending documents. Pending previews are
  director-only development fixtures and are not published to `/stage`.

All output is deterministic for identical input. The runner uses a fixed
scenario clock and fixed request IDs, and does not write timestamps into
results, summaries or the gallery.

## Built-in scenarios

1. `01-basic-shapes` - basic sketch primitives, labelled geometry and a nested
   group.
2. `02-animated-solar-system` - an explicitly illustrative animated
   solar-system model with a not-to-scale disclaimer.
3. `03-ai-memory-flowchart` - an explicitly illustrative architecture
   flowchart.
4. `04-incremental-modification` - in-place fill and text updates.
5. `05-remove-reorder-undo` - removal, top-level reordering and bounded undo.
6. `06-pending-approved-isolation` - approved stage content versus a pending
   director-only draft.
7. `07-invalid-geometry-paths` - bad bounds, relative/malformed paths,
   out-of-bounds horizontal paths and atomic mixed-patch rejection.
8. `08-stale-revisions-duplicates` - stale base revisions, replayed request
   IDs and stale production scope.
9. `09-stop-blackout-recovery` - blackout visibility, STOP direct-mode reset,
   refused AI patching, clear under STOP and recovery.
10. `10-session-rollover-continuity` - pending draft drop, approved canvas
    preservation, continuity briefing intent, old-generation refusal and new
    generation approval.

## Scenario JSON format

Schema version is `1`. Example:

```json
{
  "schemaVersion": 1,
  "id": "custom-example",
  "title": "Custom drawing",
  "description": "A small validated scenario.",
  "illustrative": true,
  "initial": {
    "mode": "explore",
    "authoring": true,
    "directMode": false,
    "aiEnabled": true,
    "intent": "",
    "productionId": "playground",
    "productionRevision": 1,
    "activationEpoch": 1,
    "sessionGeneration": 1
  },
  "steps": [
    {
      "kind": "tool",
      "label": "Draw a box",
      "tool": "canvas-patch",
      "arguments": {
        "baseRevision": 0,
        "requestId": "custom-1",
        "ops": [
          { "op": "add", "element": { "id": "box", "kind": "rect", "x": 20, "y": 20, "w": 120, "h": 80, "fill": "accent" } }
        ]
      },
      "expect": {
        "ok": true,
        "pendingRevision": 1,
        "approvedRevision": 0
      }
    },
    {
      "kind": "director",
      "action": "approve",
      "revision": 1,
      "expect": { "ok": true, "approvedRevision": 1, "pendingRevision": null }
    }
  ]
}
```

Defaults mirror the production gates: `aiEnabled`, `authoring` and
`directMode` are false and `mode` is `slides` unless set in `initial`. A
scenario using `canvas-patch` through a show tool must explicitly opt into
AI control, authoring and an authoring mode (`discuss`, `explore` or `eli`).

### Step kinds

- `tool` - call an allowlisted show tool through `executeShowTool`:
  `read_show_state`, `read_show_outline`, `read_live_canvas`,
  `request_show_action` or `canvas-patch`. `arguments` is a closed JSON object
  passed to the existing tool implementation.
- `director` - perform an existing director action:
  - `authoring` with `enabled`
  - `direct` with `enabled`
  - `approve` with `revision`
  - `reject`
  - `clear`
  - `undo`
  - `intent` with `value`
- `patch` - call `liveCanvas.applyPatch` with a typed patch. `scope` is an
  optional partial scope override for stale-production/epoch/generation
  regression scenarios; omitted fields come from the current controller scope.
- `stage` - apply a validated stage reducer command via `parseCommand` and
  `transition`, such as `{"type":"emergency-stop"}`.
- `rollover` - call `liveCanvas.setSessionGeneration(generation)` and build the
  same bounded continuity briefing used for a new provider session.

### Expectations

Each step may provide `expect`:

- `ok` - expected accepted/refused outcome (defaults to `true`)
- `findingCodes` - named findings that must be present
- `pendingRevision`, `approvedRevision`
- `directMode`, `authoring`
- `stageStopped`, `stageMode`, `stageCanvasId`, `canvasVisible`
- `approvedElementIds`, `pendingElementIds`
- `refusedIncludes` - substring expected in a refusal/error message
- `briefingIncludes` - substrings expected in a rollover briefing
- `resultIncludes` - substrings expected in the serialized action result

An expected refusal is a passing step when its actual outcome and findings
match. A missing expected finding, an unexpected acceptance, or an unexpected
refusal is a failing step and produces a nonzero CLI exit status.

Scenario files contain data only. The runner never evaluates strings, imports
scenario content or executes arbitrary scenario code. Patch operations still
pass through `validateVisual`; tool calls still pass through the closed tool
allowlist; stage commands still pass through `parseCommand`.

## Limitations

- This is an offline development harness, not a production UI or a provider
  integration. It does not prove live GPT-Live tool execution.
- Text measurement, collision detection, rendered-pixel self-inspection and
  real-browser animation timing remain out of scope.
- Pending previews in the gallery are explicitly director-only dev fixtures;
  the audience stage and public visual route do not serve pending content.
- The drawings are illustrative. Scientific or technical illustrations carry a
  scenario disclaimer and remain marked illustrative by the live sketch source.
- No microphone, audio, credentials, network requests or paid provider calls
  are used.
- Output is intended for `.stagemind/` (gitignored). Do not commit generated
  previews or scenario outputs.

## Future AI adapters

A future provider adapter, local model adapter or deterministic mock should use
the same typed drawing interface described above:

1. Read current state through `read_show_state`, `read_live_canvas` or the
   controller's director snapshot.
2. Propose a typed `canvas-patch` (or `read_live_canvas`) tool call using the
   same allowlisted operation vocabulary.
3. Let the existing server-side authorization, authoring, mode, STOP, scope,
   generation, revision, replay, budget and validation gates accept or refuse
   it.
4. Keep pending-by-default approval unless the director explicitly enables
   Direct mode for the current authoring grant.
5. Reuse the same `client/visual.js` renderer and deterministic output shape.

A local model can therefore be tested by translating its output into the same
`tool` step or JSON scenario format without adding a parallel drawing path.
