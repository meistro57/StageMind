# StageMind Context Manager — Slice 2 (session lifecycle & resume integration)

**Depends on PR #22** (`feat/issue21-context-checkpoint-slice1`). This branch is
based on that branch, not on `main`, because #22 is not yet merged. **Merge order:
#22 first, then this.** If #22 changes in review, rebase this on it before merging.

Part of issue #21. This slice wires the offline core from #22 into a **session
lifecycle**: completed/interrupted turns are folded into the durable checkpoint as
a provider session runs, and a freshly started session receives **one** bounded
rehydration briefing built from authoritative live state.

Still **no transport / UI / provider wiring** in this slice — the acceptance test
drives the lifecycle through its public API exactly as a transport would.

## What landed (new files, zero edits to existing files)

| File | Role |
|------|------|
| `server/session-lifecycle.ts` | `SessionLifecycle` — owns a production's session lifecycle: folds finished turns + decisions into the checkpoint, persists when retention is on, and answers `resume(sessionId, scope)` with a one-shot bounded briefing. Injects `readLiveScene`, `store`, `now`, optional `summarise` — so it is deterministic and offline. |
| `tests/session-lifecycle.test.ts` | 11 fake-provider acceptance tests (A–J below). No network, no provider, no spend. |

## Behaviour proven by the tests (issue #21 acceptance)

| Test | Guarantee |
|------|-----------|
| **A** | Session A question + decision → checkpoint → forced disconnect → session B gets a bounded briefing that uses the **live** slide/revision, references the approved decision, states the show moved (never a stale cue), and is injected **exactly once** (second `resume` for the same id is a no-op). A new id gets its own briefing. |
| **B** | Long transcript is **bounded** (≤ cap) with an honest `degraded` flag and "omitted" notice — never silently truncated. |
| **C** | An interrupted turn is labelled "interrupted, not completed" — not presented as a fact. |
| **D** | Duplicate events never double-count; a late replay of an earlier seq is dropped by the checkpoint contract and never overwrites the original; forward progress still lands. |
| **E1** | Retention **off by default**: nothing is written to disk and nothing is resumed. |
| **E2** | A corrupt stored checkpoint yields "no checkpoint to resume" — never a crash, never a fabricated resume. |
| **F** | A production **switch** (different revision) does not resume across revisions. |
| **G** | **private** and **public** scopes never leak into each other. |
| **H** | Resume text carries **no credential-shaped content** (redacted). |
| **I** | **forget** clears the checkpoint; a later session resumes nothing. |
| **J** | The module has **no network/provider dependency** (no auto-spend): proven by import graph and a runtime export check. |

## Safety posture (unchanged from slice 1, re-asserted)

- No auto-reconnect, no auto-spend, no microphone reopening.
- No automatic slide/audio/cue advancement, no STOP clear, no private-mode exit.
- No command replay: the briefing carries the **live** scene and explicit
  "do not restore the old cue" language; it never replays a command.
- No provider conversation identity is claimed; provider ids remain metadata only.
- No raw audio or private-mode material is stored; retention needs explicit consent.

## Evidence (run locally, offline)

- `node --test tests/session-lifecycle.test.ts` → **11 pass / 0 fail**.
- `tsc --noEmit` → **clean**.
- Full suite (slice-1 core 31 + lifecycle 11 + existing): **415 tests, 410 pass, 0 fail, 5 skip** (excluding the pre-existing `updater-cli-lock` harness, which blocks on a live health connection and is unrelated).

## Next integration path (still required before #21 closes)

1. **Transport hook**: in the live session handler, call `recordTurns()` on each
   `*_transcript.done` and `session.output_transcript.interrupted`; call
   `resume(sessionId, scope)` on `session.started` and send the returned briefing
   through the existing `session.instructions.append` path (the client already
   injects opening context exactly once there).
2. **Operator status surface** behind existing auth: checkpoint age, estimated
   tokens (labelled), degraded flag, resume readiness, forget controls.
3. **Real browser integration test** where practical; then the end-to-end
   acceptance slice, then combined `main` verification.

#21 stays open until steps 1–3 land and combined main verification passes.
