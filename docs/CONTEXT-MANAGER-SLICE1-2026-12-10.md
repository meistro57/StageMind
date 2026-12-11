# StageMind Context Manager — Slice 1 (provider-independent core)

Part of issue #21. This slice is the **provider-independent, offline core** only.
It deliberately does **not** wire the voice transport, the UI, or any live session.

## What landed (new files, zero edits to existing files)

| File | Role |
|------|------|
| `server/checkpoint.ts` | The **versioned checkpoint contract**: types, `validateCheckpoint`, `foldEvents` (generation/sequence dedup), `supersedes` (stale-writer rule), `redact` (credential guard). Pure. |
| `server/context-builder.ts` | The **pure bounded context builder**: `buildContext(checkpoint, liveScene, opts)` — priority scene → summary → recent turns → decisions/questions, capped, dedup, honest `degraded` reporting, labelled token *estimates*. Pure. |
| `server/checkpoint-store.ts` | **Deterministic local store**: atomic tmp+rename writes, per-scope namespacing, generation-based stale-writer rejection, retention **off by default**, `clear`/`clearScope` forget, corrupt/scope-mismatch honesty. Filesystem only. |
| `tests/checkpoint.test.ts` | 14 tests: contract shape, validation rejections, dedup, staleness, redaction. |
| `tests/context-builder.test.ts` | 9 tests: priority order, live-beats-stale, caps, bounded total, degraded honesty, labelled summary/estimate. |
| `tests/checkpoint-store.test.ts` | 9 tests: retention-off default, round-trip, stale writer, scope isolation, corruption honesty, forget/clear, on-disk redaction. |

All 31 tests pass offline (`node --test`), `tsc --noEmit` clean, and the existing
suite is unaffected (399 pass / 0 fail / 5 skip excluding the updater-cli-lock
harness, which blocks on a health connection and is unrelated to this slice).

## Contract summary

A `Checkpoint` carries: `schemaVersion` (1), `scope` (`private`|`public`),
`productionId` + `productionRevision`, `generation` (monotonic durable-write
counter), `lastSeq`, `capturedAt`, `scene` (a **reference** only — never replayed),
bounded `turns`, optional labelled `summary`, `notes` (decisions/questions), and
`provenance` (provider ids are **metadata**, not identity).

Key invariants enforced and tested:
- **Live scene always wins.** `buildContext` takes the live scene as an argument and
  states the disagreement if the checkpoint's cue is stale. It never resurrects an
  old cue or replays a command.
- **Dedup by sequence.** Late/duplicate/out-of-order events fold in once; the
  builder never double-counts.
- **Stale writers lose.** `supersedes` drops a lower-generation write and never
  lets one scope replace another.
- **No silent persistence.** The store refuses to write unless retention is
  enabled; default is off.
- **No secrets.** Every text field is redacted before storage.
- **Honest degradation.** Overflow is reported via `degraded` + dropped counts,
  never hidden; token counts are labelled estimates, never presented as exact.

## Exact next integration path (subsequent reviewed slice)

1. **Session lifecycle wiring** (new file `server/context-session.ts`, not edited
   here): on each accepted live turn, call `foldEvents` to fold it into the
   production checkpoint; on session end/deadline, `store.save` if retention is on.
2. **Resume flow**: on a new session start, `store.load(scope, productionId)` →
   `buildContext(checkpoint, liveStageState, …)` → inject **once** as the rehydration
   briefing. Read the live stage via the existing reducer; never replay commands.
3. **Operator status surface**: expose checkpoint age, `estimatedTokens` (labelled),
   degraded flag, resume readiness and clear/forget controls via the existing
   director console — behind the existing auth/privacy gates.
4. **End-to-end acceptance** (must pass before #21 closes): fake-provider
   session A → decision → checkpoint → forced disconnect → session B gets the
   briefing exactly once, references approved content, no stale scene, no replayed
   commands, no paid calls.
5. **Optional adapters** (Redis working-state, Qdrant retrieval): only where
   explicitly configured; not required for basic offline continuity.

## Explicit non-actions in this slice

- No provider/session transport, no UI wiring (subsequent slice).
- No automatic reconnect, no paid API calls, no microphone reopening.
- No command replay, no slide/audio advancement, no STOP clear, no private-mode exit.
- No production config changes, no raw audio, no private material in shared stores.
- No Redis/Qdrant dependency.
