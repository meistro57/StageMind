# Local visual memory (opt-in)

Visual memory is an opt-in, local-first history of approved live-canvas
drawings for Canvas Studio. It is disabled by default and requires no Redis,
Qdrant, remote Hive access or network calls.

## Enable and configure

```sh
VISUAL_MEMORY_ENABLED=1
VISUAL_MEMORY_DIR=.stagemind/visual-memory   # default
```

When disabled (the default), the Studio panel shows `OFF`, save/restore is
refused with `memory.disabled`, and no directory or file is written. Retention
is explicit: nothing is automatically pruned or deleted; only the Director /
Studio delete action removes a saved drawing or version.

## What is stored

Each production-aware file contains drawings keyed by a generated drawing
identity (never by title, so duplicate drawing names remain distinct). Every
saved version preserves:

- drawing identity, production id and production revision;
- the full schema-validated approved document snapshot and document hash;
- element identities (`id`, `kind`, optional text and bounds);
- retained visual intent and a deterministic semantic description;
- derived relationships (connector `connects` between shapes and `contains`
  for groups);
- revision history (`version`, parent version, approved revision, timestamps,
  scope epoch/generation and source);
- correction history captured from Studio correction events;
- bounded conversation references (recent message excerpts, message ids,
  turn/request ids);
- optional user-supplied title and tags.

Pending/private drafts are never saved. Only approved documents are captured.
Files are written atomically with mode `0600`; corrupt or schema-mismatched
files are quarantined as `*.corrupt-<timestamp>` and reported without crashing.

## Studio panel and commands

The left panel in Canvas Studio provides a visual memory list with SVG
thumbnails, timestamps, active badge, tags, semantic description, version rows,
search, save (title/tags), save as new, restore, compare and explicit delete.

Supported conversational commands (handled locally before provider inference,
so they work identically across simulator, local Ollama, remote text and
GPT-Live adapters):

- `Save this drawing.` (optionally `Save this drawing as "Title".`)
- `Remember this as the feedback loop.`
- `Bring back the diagram from earlier.` / `Bring back the feedback loop drawing.`
- `Compare this drawing with the previous version.`
- `Restore an earlier drawing into pending preview.`
- `Continue editing a restored drawing.`

## Safety rules

- Restore always validates the stored document against the current visual
  schema and writes it into **pending preview** only. It never overwrites an
  approved drawing without the Director's exact-revision approval.
- Restore refuses while another pending draft exists (`pending.exists`) and
  honours STOP, authoring and mode guards through the existing controller.
- Restored drawings keep the same drawing identity so continued edits append a
  new version after approval.
- Saved memory is never auto-restored on Studio load/restart; loading Studio
  leaves approved/pending canvas state untouched.
- List, search and restore are isolated by production id and production
  revision; stale cross-production/revision references are refused
  (`memory.stale_scope` / `memory.not_found`).
- Element ids are re-validated on load/restore; invalid snapshots are not
  restored (`memory.invalid_document`).
