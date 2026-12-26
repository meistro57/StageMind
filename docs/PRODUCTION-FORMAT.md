# Production format v1

A production cartridge is a user-owned directory outside the app checkout:

```text
${PRODUCTIONS_DIR:-~/.stagemind/productions}/<production-id>/
  production.json
  media/...        # optional referenced media files
```

`production.json` is versioned by `revision` and validated before activation. No
arbitrary scripts or executable markup are accepted. The loader and preflight
validator are `server/production.ts`; the runtime/filesystem layer is
`server/production-runtime.ts`.

## Manifest

```json
{
  "id": "showcase",
  "revision": 1,
  "title": "Showcase",
  "scenes": [
    { "id": "opening", "title": "Opening", "body": "Welcome", "notes": "director only", "visual": "chart" }
  ],
  "visuals": [
    {
      "version": 1,
      "id": "chart",
      "width": 1280,
      "components": [
        {
          "kind": "progressive-text",
          "id": "points",
          "title": "Points",
          "illustrative": true,
          "source": "author-authored talking points",
          "steps": ["One", "Two"]
        }
      ]
    }
  ],
  "cues": [
    { "name": "Show chart", "action": { "verb": "canvas-set", "documentId": "chart" } }
  ],
  "remoteLayout": {
    "buttons": [
      { "label": "Chart", "action": { "verb": "canvas-set", "documentId": "chart" }, "order": 0, "group": "visual" }
    ]
  },
  "briefing": "Director/AI briefing (never audience or remote payload).",
  "directorNotes": "Private notes (never audience or remote payload).",
  "media": [],
  "references": []
}
```

### Scenes

- `id` is the stable scene address. Never use an array index as a cue target.
- `title` and `body` are audience text.
- `notes` is director-only and never enters `audienceView`, the remote layout, or
  public SSE events.
- `visual` optionally names a document declared in `visuals`.
- `narration` optionally carries scripted slide narration:
  - `script` is the narration text.
  - `audio` is a production-relative audio path (for example
    `media/narration/opening.wav`). It is validated like any other asset.
  - `audioState` is `current`, `stale` or `missing`. Rehearsal sets it to `stale`
    when the script changes while old audio still exists, `missing` when no audio
    is present, and `current` when a replacement audio asset is applied.

### Visuals

Visual documents use the versioned schema in `server/visual.ts` and render with
`client/visual.js`. Components are a closed set: `bar`, `line`, `counter`,
`timeline`, `progressive-text`, `node-link`, `image`, `sketch`. The `sketch`
component is reserved for live AI-authored work and uses the separate `live-sketch`
document id; a production cartridge may not declare that id. See
[LIVE-CANVAS.md](LIVE-CANVAS.md). Every component declares
`illustrative` and, when false, a `source`. The renderer emits fixed SVG tags and
escapes all data-authored text.

Reveal steps are derived from the longest `progressive-text` or `timeline`
component. `canvas-set` starts at step 0; `canvas-reveal` advances one step;
`canvas-clear` removes the canvas. The stage renders a scene's `visual` at its
full step count when no cue-driven canvas override is active.

### Cue and remote actions

Allowed production actions:

- `next`, `previous`, `goto` (`sceneId`), `mode` (`mode`), `mute`, `toggle-mute`, `private`
- `canvas-set` (`documentId`), `canvas-reveal`, `canvas-clear`

Production actions are validated against the declared scenes and visuals during
preflight. A dead button is a validation finding, not a runtime surprise.

The fixed safety controls (`STOP`, mute, blackout) always remain in the remote.
A production layout is additive: it cannot remove or override them. Every
production cue carries the production revision that drew it; a command from an
old layout is refused with `409` and the remote resyncs.

## Activation

- `GET /api/production/list` lists valid cartridges.
- `POST /api/production/preflight` validates one cartridge and returns named findings.
- `POST /api/production/activate` validates, refuses while STOP is latched, swaps
  the deck/scene ids/visual/remote layout, and broadcasts the change.
- `POST /api/production/deactivate` returns to the default deck and fixed remote layout.
- `GET /api/production/active` returns the active summary without notes or briefing.
- `GET /api/remote/layout` returns the paired remote's dynamic layout.
- `GET /api/stage/visual/<id>` serves the active production's public visual document.

Example cartridges live in `examples/productions/`. Copy both to your production
directory to rehearse switching:

```sh
mkdir -p ~/.stagemind/productions
cp -R examples/productions/showcase examples/productions/workshop ~/.stagemind/productions/
```

Set `PRODUCTIONS_DIR` to use another directory.

## AI show tools

`server/show-tools.ts` defines a closed, typed surface:

- `read_show_state` — current slide/scene/mode/STOP/mute/canvas, no notes.
- `read_show_outline` — scene ids and titles, no notes.
- `request_show_action` — `next`, `previous`, `goto-scene`, allowlisted `mode`,
  `canvas-set`, `canvas-reveal`, `canvas-clear`.

The director enables AI show actions explicitly (`/api/show/ai`). The tools use
the same server-authoritative reducer as the director and remote. AI cannot
request STOP, clear STOP, private, mute, blackout or arbitrary mode changes.
STOP refuses every AI action. The offline mock route is `POST /api/show/tools`;
it is not a claim that live GPT-Live tool use has been verified.

## Portable `.stagemind` archives

A cartridge is a ZIP with this shape:

```text
production.json
cartridge.json
media/...        # manifest-declared local assets
references/...   # manifest-declared scoped research
```

`cartridge.json`:

```json
{
  "format": "stagemind.cartridge",
  "version": 1,
  "exportedAt": "2026-12-14T00:00:00.000Z",
  "productionId": "showcase",
  "productionRevision": 1,
  "privateContent": "included",
  "checksums": { "production.json": "<sha256>", "media/hero.png": "<sha256>" }
}
```

- `privateContent` is `included` or `excluded`. A sanitized export removes
  `briefing`, `directorNotes` and every scene `notes`; the marker makes that
  explicit.
- Every manifest-declared `media` and `references` file must be present and
  checksummed. Extra entries are refused. A scene `narration.audio` path is
  treated as an asset: it must exist during preflight and is copied into a
  cartridge/reassemble staging tree.
- No runtime data is packaged: checkpoints, transcripts, attendee notes, logs,
  credentials, `.env`, Qdrant/Redis data and caches are excluded by construction.

### Import/export API

- `POST /api/cartridge/preview` with the raw ZIP body. Returns a `previewId` and
  a validated summary; does not install or activate.
- `POST /api/cartridge/install` with `{previewId, conflict, newId, confirmReplace}`.
  `conflict` is `reject`, `new-id` or `replace`. Replacement requires
  `confirmReplace: true`, a newer revision and an inactive target. A backup is
  kept under `.backups/`.
- `DELETE /api/cartridge/preview/<id>` cleans staging.
- `GET /api/cartridge/export?id=<id>&includePrivate=1|0` downloads a cartridge.

Staging and install happen under the productions directory (outside the app
checkout). The install commit is an atomic rename; a failed replacement restores
the previous directory. The director console shows upload progress, validation
findings, conflict choices, install/backup state and download status.

### Context and revisions

The continuity checkpoint scope is the active production ID plus revision (for
example `showcase#2`). Switching productions cannot read another production's
checkpoint. Returning to the same revision restores that scope; importing a
clone as a new ID or installing a newer revision creates a new scope rather than
silently reusing incompatible context. Import/export never changes the live
show, arms continuous-voice rollover or clears STOP.

### Archive limits

Defaults: 64 MiB compressed archive, 128 MiB uncompressed total, 32 MiB per
file, 500 entries, 200-character paths, 100:1 compression ratio. These are
enforced from ZIP metadata and streamed entry sizes before any file is installed.

## Limits

- Recording/export remains out of scope (issue #4).
- Media assets are referenced and validated, but the example cartridges use
  inline visuals and no media files.
- Live provider AI control, physical projector output and Android hardware are
  not verified by the offline suite.

## Optional audio block (v0.12.0 / Mission 025)

Productions may optionally declare scene audio, mixer presets, audio assets and
timed cues. Existing manifests without `audio` are unchanged.

```json
{
  "audio": {
    "assets": [
      { "id": "bed", "file": "media/audio/bed.wav", "label": "Bed", "kind": "music", "loop": true, "volume": 0.6, "license": "Original" }
    ],
    "mixer": {
      "name": "Show mix",
      "master": { "gain": 0.9, "muted": false },
      "channels": {
        "voice": { "gain": 1, "muted": false, "solo": false },
        "narration": { "gain": 0.9, "muted": false, "solo": false },
        "music": { "gain": 0.65, "muted": false, "solo": false },
        "sfx": { "gain": 0.8, "muted": false, "solo": false }
      },
      "ducking": { "enabled": true, "depth": 0.25, "thresholdDb": -35, "attackMs": 80, "holdMs": 250, "releaseMs": 650 },
      "transitions": { "durationMs": 1200, "crossfadeMs": 1600, "curve": "equal-power" }
    },
    "presets": [{ "name": "Show mix", "master": { "gain": 0.9 }, "channels": { "music": { "gain": 0.65 } } }],
    "scenes": {
      "opening": { "music": "bed", "loop": true, "persistent": true, "volume": 0.55, "crossfadeMs": 1200, "fadeCurve": "equal-power", "sfx": [] }
    },
    "cues": [
      { "id": "chime-cue", "asset": "chime", "channel": "sfx", "sceneId": "opening", "offsetMs": 0, "trigger": "scene-enter", "action": "play", "volume": 0.6, "fadeMs": 40, "fadeCurve": "equal-power" }
    ],
    "transitions": { "durationMs": 1200, "crossfadeMs": 1600, "curve": "equal-power" }
  }
}
```

- `assets[].file` uses a safe production-relative path with an allowed browser
  audio extension (`.wav`, `.mp3`, `.m4a`, `.ogg`, `.opus`, `.aac`, `.flac`).
  Assets are validated by preflight and packaged in `.stagemind` cartridges.
- Asset/scene/cue references use asset ids, never filenames or URLs. Only the
  safe id is used by `GET /api/stage/production/audio/<assetId>`.
- `scenes.<sceneId>` and the inline `scene.audio` accept `music` (asset id),
  `loop`, `persistent`, `intermission` (music-only), `volume`, fade/crossfade
  durations and `fadeCurve`, plus `sfx` asset id list.
- `cues[]` supports `trigger`: `scene-enter`, `scene-exit`, `visual` (optional
  `syncTo` visual document id) or `manual`; `action`: `play`, `stop`,
  `crossfade`, `duck`; `offsetMs`, `channel` (`music`/`sfx`/`narration`),
  `loop`, `volume`, `fadeMs` and `fadeCurve`.
- `ducking` configures speech-triggered music reduction (depth, threshold dB,
  attack, hold, release). `presets[]` are named mixer presets exposed in the
  Director Soundstage workspace. The workspace also stores operator-saved
  presets locally in the browser.
- Audio plans are exposed to the audience only through the `audio-plan` SSE
  event and contain no briefing, director notes or scene notes. The Director
  workspace reads `GET /api/stage/audio/plan`; emergency master mute and cue
  triggers use director-only `POST /api/stage/audio/control`; show-audio
  ownership uses `POST /api/stage/audio/owner`.


## Optional studio block (v0.13.0 / Mission 026)

Productions may optionally declare a `studio` block holding Cartridge Studio
authoring metadata. Existing manifests without `studio` are unchanged.

```json
{
  "studio": {
    "schemaVersion": 1,
    "presentation": {
      "defaultSceneDurationMs": 8000,
      "loopRegion": null,
      "snapToScenes": true,
      "snapToTimeMs": 250,
      "zoom": 1
    },
    "scenes": {
      "opening": {
        "durationMs": 8000,
        "advance": "timed",
        "transition": { "style": "crossfade", "durationMs": 600 },
        "background": "#160f09",
        "typography": { "family": "display", "size": 34, "color": "#f6e9d2", "align": "left" },
        "world": { "sceneId": "cosmic-gravity", "preset": "deep-orbit", "params": {} },
        "interactive": []
      }
    },
    "tracks": [{ "id": "track-ai", "name": "GPT-Live & interactive", "kind": "ai" }],
    "cues": [{ "id": "ai-cue", "trackId": "track-ai", "kind": "ai", "label": "Prompt", "startMs": 2000, "durationMs": 2000 }],
    "looks": [{ "name": "Honey Spiral", "sceneId": "lab-fields", "params": { "world": "stars" } }],
    "ai": {
      "presenterInstructions": "…",
      "presentationKnowledge": "…",
      "sceneContext": { "opening": "…" },
      "interactionRules": ["Never request STOP or mute."],
      "allowedActions": ["next", "previous", "goto", "canvas-set", "canvas-reveal", "canvas-clear"],
      "voice": { "model": "gpt-live-1.2", "voice": "honey", "speed": 1 },
      "discussionPrompts": ["…"],
      "rehearsalInstructions": ["…"]
    }
  }
}
```

Studio references are validated during preflight: scene ids, track ids and
audio asset ids must exist, and allowed AI actions are restricted to safe show
actions. STOP, mute, toggle-mute, private, blackout and clear-emergency are
rejected. Sanitized cartridge export (`includePrivate=0`) removes briefing,
director notes, scene notes and authored Studio AI presenter/knowledge text.
See [CARTRIDGE-STUDIO.md](CARTRIDGE-STUDIO.md).


## Optional Node Composer graph (Mission 029 / issue #78)

Productions and Studio drafts may optionally carry a top-level `nodeGraph` with
`schemaVersion: 1`, typed nodes/edges, separate editor positions/viewport and a
closed node registry (`start`, `scene`, `visual`, `world`, `audio`, `end`). A
graph-enabled production's scenes, navigation cues/remote layout, generated
visuals, graph audio assignments/cues and graph scene world settings are
graph-owned and must match deterministic compilation; preflight rejects invalid
or stale compiled graph fields with `graph.invalid`. Private graph/node notes
are stripped from sanitized cartridge export. See
[NODE-COMPOSER.md](NODE-COMPOSER.md).
