# Node Composer foundation (Mission 029 / issue #78)

Status: first vertical slice implemented and verified offline on 2026-12-26.
No paid provider, microphone, network, physical HDMI/PipeWire, live GPT-Live
session or physical speaker observation was performed by the automated checks.

Node Composer is a graph workspace/tab inside the existing `/studio` Cartridge
Studio. It builds a small linear show from typed nodes and compiles
deterministically into the existing production format, visual renderers,
Living Worlds settings, local audio cues and cartridge export/import service.
It is not a second show authority: compilation edits an isolated Studio draft,
never activates a production and never bypasses STOP, mute, blackout, private
mode or audio ownership.

## 1. Graph schema v1

The graph is stored on the production manifest as optional top-level
`nodeGraph`. Legacy manifests without it are unchanged.

```json
{
  "nodeGraph": {
    "schemaVersion": 1,
    "viewport": { "x": 24, "y": 24, "zoom": 1 },
    "privateNotes": "director-only graph note",
    "nodes": [
      {
        "id": "scene-welcome",
        "type": "scene",
        "position": { "x": 300, "y": 120 },
        "properties": {
          "sceneId": "welcome",
          "title": "Welcome",
          "body": "Compiled from the graph.",
          "notes": "private scene note",
          "durationMs": 8000,
          "advance": "manual"
        }
      }
    ],
    "edges": [
      {
        "id": "edge-start-1-out-scene-welcome-in",
        "from": { "nodeId": "start-1", "portId": "out" },
        "to": { "nodeId": "scene-welcome", "portId": "in" }
      }
    ]
  }
}
```

- **Stable IDs**: node, edge, scene and visual IDs match
  `^[a-z0-9][a-z0-9._-]{0,63}$`. Scene/visual IDs default from the node ID when
  no explicit stable ID is set; generated IDs never renumber on reorder.
- **Editor coordinates separate from semantics**: `position` and optional
  `viewport` are layout only. Executable meaning lives in typed `properties` and
  `edges`.
- **Private graph material**: `privateNotes` on the graph or a node and scene
  node `properties.notes` are director-only. They are stripped from sanitized
  cartridge export (`includePrivate=0`) and never appear in audience, remote or
  public production summaries.
- **Closed registry**: unknown node types, ports, properties and schema versions
  are refused. There is no raw JavaScript, shell, network node, secret or
  arbitrary executable content.

### Node registry

| Type | Inputs | Outputs | Semantic properties |
| --- | --- | --- | --- |
| `start` | — | `out: flow` | none |
| `scene` | `in: flow` (required), `visual: visual`, `world: world`, `audio: audio` | `out: flow` | `sceneId`, `title` (required), `body`, `notes`, `durationMs` (500–600000), `advance` (`manual`/`timed`) |
| `visual` | — | `out: visual` | `visualId`, `template`, `title` (required), `illustrative`, `source`, `units` and template data |
| `world` | — | `out: world` | `sceneId` (existing trusted Living World), optional `preset`, `params`, `look` |
| `audio` | — | `out: audio` | `assetId` (existing local audio asset), `channel` (`music`/`sfx`), `label`, `loop`, `persistent`, `volume`, `offsetMs`, `fadeMs`, `trigger`, `action` |
| `end` | `in: flow` (required) | — | none |

`visual` supports only existing validated visual templates:
`progressive-text`, `bar`, `line`, `counter`, `timeline`, `node-link`. Unsupported
visual kinds (including the reserved `live-sketch`) and arbitrary effects are not
offered as fake nodes.

Typed ports are `flow`, `visual`, `world` and `audio`. Matching output→input
types connect; mismatched, reversed, unknown, duplicate, port-busy and
dangling connections are refused with node/edge-specific findings.

### Execution chain

The graph is acyclic and linear:

- exactly one `start` and one `end`;
- at least one `scene`;
- every required input and output port is connected;
- each port has at most one edge;
- every node is connected to the start chain and every scene lies on the
  Start-to-End flow chain;
- cycles, unreachable nodes and disconnected components are rejected.

Resource ceilings: 64 nodes, 128 edges, 32 scene nodes, 256 KiB serialized graph,
bounded strings/positions and scalar world params. Failures are actionable
node-specific findings and never silently truncate.

## 2. Deterministic compilation

`server/node-composer.ts` is pure (no clock, random IDs, fs or network).
Compilation sorts scene order by traversing the flow chain from `start` through
each `scene` to `end`, then builds production fields:

- **Scenes**: graph scenes in chain order; title/body/notes from scene nodes;
  `visual` from a connected visual node; legacy narration/custom metadata for
  the same scene ID is preserved when available.
- **Visuals**: real `VisualDocument` objects validated by `server/visual.ts` and
  rendered by `client/visual.js`. Unrelated existing visuals are preserved.
- **Worlds / studio scene settings**: a connected world node compiles into
  `studio.scenes.<sceneId>.world`; scene duration/advance properties compile into
  the same Studio scene settings. Background/typography/transition/interactive
  legacy settings are preserved.
- **Audio**: existing `audio.assets`, mixer, presets and unrelated cues are
  preserved. A `music` node compiles into `audio.scenes.<sceneId>`; an `sfx` node
  compiles into an `audio.cues[]` entry with stable id `graph-<nodeId>` plus the
  scene `sfx` list. Removing or changing a graph audio node cleans up its prior
  graph-owned cue/assignment. Audio is played by the existing audience audio
  runtime and `audio-plan` SSE event path.
- **Navigation**: production `cues` and `remoteLayout` buttons are regenerated
  deterministically for the graph scene chain (scene jumps plus Previous/Next).
- **Preserved fields**: unrelated assets/media/references, briefing, director
  notes, scene private notes (when not supplied differently), audio assets,
  mixer/presets, Studio AI configuration, looks, tracks, arbitrary legacy
  top-level metadata and manifest identity/revision.

Compiled output is validated with existing `preflightProduction` before it is
persisted. Failed validation/compilation writes nothing (no partial manifest,
revision or undo entry).

## 3. Ownership and migration

A graph-enabled draft has one source of truth for graph-owned fields:

- `scenes`, `cues`, `remoteLayout`;
- generated visual documents;
- graph audio scene assignments and generated `graph-*` audio cues;
- graph scene world/duration/advance settings.

`StudioService.save` refuses generic manifest saves that alter those fields when
the graph is unchanged (`graph.owned_field`, HTTP 409). Non-owned edits remain
allowed (for example AI configuration, briefing, assets, unrelated visuals).
The Studio UI also locks the scene/timeline editors and shows an ownership
banner on graph-enabled drafts.

Existing non-graph drafts are untouched. Migration is explicit: create a node
graph with the graph action or import/save a draft containing `nodeGraph`.
There is no lossy automatic reverse compilation from scenes back into a graph,
and a graph-enabled draft cannot silently drop `nodeGraph` through a generic
save.

## 4. Studio workspace

Open `/studio` and choose **Node Composer** in the toolbar.

- **Clear typed ports & connections**: node cards place inputs on the left and outputs on the right with color-coded sockets (**Flow** amber, **Visual** cyan, **Living World** violet, **Audio** green) plus an always-visible port legend. Click or drag between any matching ports; selecting a port highlights compatible targets, dims incompatible/busy ports, draws a live rubber-band wire, and shows refusal messages right inside the canvas HUD. Accessible keyboard connection dropdowns filter to nodes with matching outputs/inputs.
- **Better node selection, placement & wire visibility**: newly added nodes use collision-free placement relative to the active scene. Clicking a node highlights its connected wires; clicking any wire selects it and offers an inline **Disconnect wire** button (or press `Delete`). **Tidy** arranges the Start → Scene → End chain cleanly in a single row with attachments beneath each scene; **Multi-row** arranges large graphs (such as the 43-node, 19-lesson Workshop) into a compact landscape grid with zero node overlap for higher legibility.
- **Comfortable zoom, pan, minimap, fullscreen & search**:
  - **Mouse wheel & trackpad**: normal mouse wheel zooms smoothly toward the pointer; trackpad pinch (`Ctrl/Cmd+wheel`) zooms toward the pointer; two-finger horizontal scroll and `Shift+wheel` pan smoothly.
  - **Panning**: drag empty canvas, middle-mouse drag (`button === 1`) anywhere over canvas, nodes, or wires (with browser autoscroll suppressed), or hold `Space` + drag.
  - **Viewport buttons & shortcuts**: `+` / `-` zoom around the canvas center, `100%` resets zoom, **Center** focuses the selected node, and **Fit** (`F`) scales down to 8% so large graphs fit completely.
  - **Navigable minimap**: toggleable **Map** overview in the top-right corner of the canvas renders all nodes and the live viewport rectangle; click or drag inside the minimap to jump the viewport immediately.
  - **Fullscreen canvas mode**: **Fullscreen** expands the Node Composer canvas cleanly across the viewport with a floating toolbar (`+`, `-`, `100%`, `Center`, `Fit`, `Multi-row`, `Map`, `Exit fullscreen`, or press `Escape`).
  - **Independent scrolling & tour safety**: the node palette, inspector panel, node list, and edge list each scroll independently with bounded heights and `overscroll-behavior: contain` so long edge lists (42+ edges) never stretch the workspace; the optional guided tour never blocks or intercepts canvas controls.
- **Obvious compilation & save status**: an always-visible status pill (`No graph yet`, `Uncompiled graph edits`, `Valid · click Compile & save`, `Compiled & saved · rN`, or `N issue(s) to fix`) sits beside **Validate & preview** and **Compile & save**. Validation findings include actionable **Fix:** hints, badge invalid nodes on the canvas, and center the failing node on click.
- **Empty-state onboarding & asset safety**: legacy drafts show an explicit empty-state starter card; importing an audio asset via the Assets tab preserves unsaved in-memory node-graph edits instead of discarding them.
- **Create node graph** is an explicit action for a legacy draft and shows a starter Start→Scene→End chain with a progressive-text visual already wired.

All edits use the existing Studio draft save/autosave, undo/redo and bounded
history workflow. Nothing in authoring activates or moves the live stage.

## 5. HTTP API

Director-authenticated, origin-checked routes under the existing Studio route
family:

```text
GET  /api/studio/drafts/<id>/graph
POST /api/studio/drafts/<id>/graph/validate   { graph? }
POST /api/studio/drafts/<id>/graph/compile    { graph, expectedRevision, manifest?, title?, id? }
```

- `GET .../graph` returns the editable graph, validation findings and a compiled
  preview when valid.
- `POST .../graph/validate` returns graph findings, preflight findings and
  compiled manifest preview without changing the draft.
- `POST .../graph/compile` validates/compiles/preflights and atomically persists
  all permitted non-graph-owned manifest edits (AI config, briefing, director
  notes, presentation settings, looks, mixer/presets, custom metadata, `title`,
  `id`) with expected-revision fencing in one revision bump while keeping
  graph-owned fields and server-managed asset lists strictly authoritative. A
  stale revision returns 409; invalid graph, invalid identity, invalid studio AI
  or failed preflight returns 422 and leaves the draft unchanged. The browser
  client routes all draft mutations (save, compile, asset import/delete, undo,
  redo, restore, export, publish) through a single deadlock-free FIFO per-draft
  mutation queue, preserves newer local edits made while a request is in flight,
  and never displays a `Compiled & saved` badge if persistence fails.

## 6. Cartridge export/import

The existing cartridge packer and import service package and restore
`nodeGraph` in `production.json`. Full export (`includePrivate=1`) preserves
graph/node private notes. Sanitized export (`includePrivate=0`) strips graph
`privateNotes`, node `privateNotes`, scene node `properties.notes`, briefing,
director notes and scene notes while keeping the editable graph, stable IDs,
positions, edges and non-private properties. Imported graph drafts are validated
and remain isolated until explicit publication and separate production
activation.

## 7. Offline demonstration graph

- `examples/productions/node-composer-demo/` — ready-to-activate cartridge:
  two connected scenes (`welcome`, `closing`), one real progressive-text visual,
  one Living World attachment, and one local SFX cue fixture
  (`media/audio/node-composer-chime.wav`, original offline procedural synthesis
  copied from the Curiosity Engine fixture pack).
- `examples/node-graphs/demo-valid.json` — the editable source graph including
  editor positions, viewport, private graph/node notes and typed edges.
- `examples/node-graphs/demo-invalid.json` — deliberate invalid variant with a
  mismatched visual→world port, unknown audio asset and invalid flow edge.

Copy and run:

```sh
cp -R examples/productions/node-composer-demo ~/.stagemind/productions/
npm run stage
# Open http://127.0.0.1:3000/studio, then Node Composer or open the draft from
# the demo cartridge. Activate explicitly from Director/production controls only.
```

Or compile the source graph from tests/scripts:

```ts
import { compileNodeGraph } from './server/node-composer.ts';
const compiled = compileNodeGraph(demoValidGraph, baseManifestWithAudioAsset, {
  previousGraph: demoValidGraph,
});
```

## 8. Out of scope for this slice

Live branching runtime, loops, timers, variables/joins, AI graph generation,
mic/camera inputs, paid providers, network nodes, third-party code execution,
production deployment, automatic activation and physical speaker verification.
The roadmap remains the parent epic #77 slices 2–7.

## 9. Verification

- `node --test tests/node-composer.test.ts tests/node-composer-http.test.ts tests/node-composer-client.test.ts`
- `npm run check`
- Existing Studio, cartridge, soundstage, web-stage and browser regression tests.
- Browser interaction scripts:
  - `scripts/node-composer-browser-check.ts` (`PLAYWRIGHT_MODULE=...`, evidence in `docs/node-composer-browser-evidence.json`)
  - `scripts/studio-playback-and-nav-browser-check.ts` (`PLAYWRIGHT_MODULE=...`, evidence in `docs/studio-playback-nav-browser-evidence.json`)
  Automated headless checks do not observe physical speaker or HDMI output.
