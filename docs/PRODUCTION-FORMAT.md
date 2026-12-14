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

### Visuals

Visual documents use the versioned schema in `server/visual.ts` and render with
`client/visual.js`. Components are a closed set: `bar`, `line`, `counter`,
`timeline`, `progressive-text`, `node-link`, `image`. Every component declares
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

## Limits

- Portable `.stagemind` archives are not implemented.
- Recording/export remains out of scope (issue #4).
- Media assets are referenced and validated, but the example cartridges use
  inline visuals and no media files.
- Live provider AI control, physical projector output and Android hardware are
  not verified by the offline suite.
