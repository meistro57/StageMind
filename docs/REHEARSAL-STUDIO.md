# Rehearsal studio and reassemble

The rehearsal studio collects private director notes, corrections and approved
live-canvas snapshots against one production revision, then reassembles a new
production revision from the accepted items only. It is deliberately separate
from live show control: nothing here activates the show, moves a slide, clears
STOP or mutates the running stage.

## Privacy boundary

- Rehearsal notes, corrections and captured visuals are director material. They
  are stored on the server's local disk, not in the repository, and are never
  sent to the audience, the remote or a provider.
- Scene `notes`, `briefing` and `directorNotes` edits are private content. They
  behave like any other production private field.
- Captured live-canvas visuals are illustrative. They are not measured data and
  do not carry private notes.

## Draft storage and durability

- Drafts live under the rehearsal directory, keyed by production ID and source
  revision: `drafts/<productionId>@<revision>.json`. The default is
  `.stagemind/rehearsal/`; override with `REHEARSAL_DIR`.
- Uploaded narration audio lives under `assets/<rehearsalId>/<assetId><ext>`.
- Writes are atomic (temp file + rename) with `0700`/`0600` permissions.
- A draft is keyed by production and revision, **not by session**, so an open
  rehearsal survives a provider renewal, model swap or server restart. This is an
  offline evidence boundary: the tests restart the service and read the draft
  back. A live-provider rehearsal is still owner-run and recorded separately.
- A rehearsal draft inherits nothing from continuity checkpoints and does not
  write one. Reassembling a new revision creates a fresh continuity scope.

## Items

Notes:

- 1-500 characters, optional scene link, `proposed`/`accepted`/`rejected`.
- A voice-derived suggestion requires explicit consent and stays `proposed`
  until a human reviews it.

Corrections (`kind`):

| Kind | Fields | Effect on reassemble |
| --- | --- | --- |
| `scene-title` | `sceneId`, `value` | sets scene `title` |
| `scene-body` | `sceneId`, `value` | sets scene `body` |
| `scene-notes` | `sceneId`, `value` | sets private scene `notes` |
| `narration-script` | `sceneId`, `value` | sets `narration.script`, flags audio `stale`/`missing` |
| `narration-audio` | `sceneId`, `assetId` | copies audio to `media/narration/`, sets `audioState: current` |
| `briefing` | `value` | sets private `briefing` |
| `cue` | `cueName`, `value` (JSON action) | creates/updates a cue |
| `layout` | `value` (JSON button array) | replaces `remoteLayout.buttons` |
| `visual` | `sceneId`, `visualId` | adds a captured visual document and points the scene at it |

Only `accepted` items are applied. `proposed` and `rejected` items stay in the
draft as a record but never reach the new revision.

### Narration audio state

- A `narration-script` edit sets `audioState` to `stale` when audio exists and
  `missing` when it does not.
- A `narration-audio` replacement sets `audioState: current` and copies the asset
  into the staged `media/narration/<sceneId><ext>` path, adding it to `media`.
- The preview reports per-scene narration flags so the director can see what is
  current, stale or missing before installing.

## Reassemble contract

1. Re-read the source production and refuse if its revision moved
   (`source.stale`).
2. Apply accepted items in a staging directory under the productions directory.
3. Validate the built manifest with the normal production preflight.
4. If the source is currently active, require a new production ID
   (`source.active`). Replacing an inactive source requires `confirmReplace`.
   An existing target ID that differs from the source is refused
   (`conflict.exists`).
5. Install with an atomic rename. When replacing, the previous directory is moved
   to `.backups/<id>-<time>` first and restored if the install fails.
6. Mark the draft `reassembled` and return the installed ID/revision plus a
   preview summary.

Reassemble never activates, never changes the stage state and never clears STOP.
The caller must activate the new revision deliberately.

## HTTP API

All routes require director authorization. Mutating requests require an exact
`Origin`.

- `GET /api/rehearsal/draft?productionId=&productionRevision=`
- `POST /api/rehearsal/start`
- `POST /api/rehearsal/note`
- `POST /api/rehearsal/correction`
- `POST /api/rehearsal/status`
- `POST /api/rehearsal/delete`
- `POST /api/rehearsal/visual`
- `POST /api/rehearsal/voice`
- `POST /api/rehearsal/asset?productionId=&productionRevision=&expectedRevision=`
  (raw body; filename in `x-filename`; local audio only)
- `POST /api/rehearsal/preview`
- `POST /api/rehearsal/commit`
- `DELETE /api/rehearsal/draft`

Mutating item routes accept `expectedRevision` (the draft revision). A stale
value is refused so two operators cannot silently overwrite each other.

## Director UI

The director console's **Rehearsal Studio** workspace can start a draft, add notes
and corrections, accept/reject/delete items, upload narration audio, capture the
approved live canvas, preview the accepted-only diff, reassemble with a new ID
and confirmation, and discard a draft. It labels private-content fields and shows
narration flags before install.

## Limitations

- The rehearsal/reassemble flows are proven offline (service restart, HTTP,
  preflight, backup, no-activation). Physical laptop rehearsal and live-provider
  behaviour remain owner-run steps; record them in the rehearsal checklist.
- A recording/export editor is a separate milestone.
