# Live conversation integration — verification (2e69722)

Trimmed from the memory handoffs, so main carries the design record even on a
fresh clone.

## What the transcript now does (public issue #3)

One reducer, `applyTranscriptDelta`, keyed on *turns*, not speakers:

- a run of deltas from one speaker is one turn;
- a speaker change, a new provider `item_id`/`response_id`, or a `*.done` event
  starts a new turn;
- an interruption closes the guide's open turn and marks it `[interrupted]`;
- sys/err diagnostics stay in the scrollback, never in the turn list.

So "you: A / stagemind: B / you: C / stagemind: D" is four stacked turns in that
order, including the case where the presenter talks over the guide.

## What a failed Connect now reports

`server/upstream.ts` turns an SDK error into `{family, code, status, requestId}`
using allowlists only. Families: `quota`, `rate`, `auth`, `server`, `unknown`.
A bare `429` with no recognised code is reported as throttling with the cause
explicitly unknown — it is never labelled a depleted balance without evidence.
Keys, SDP, response bodies and headers are never copied. `maxRetries: 0` was
already set, so session creation is not retried (creating a session is not
idempotent).

## Tested offline (no provider session opened)

`npm run typecheck` clean; `npm test` = 245 passing, 0 failing at v0.1.6. (v0.1.7 is 281 tests: 277 pass, 4 opt-in skips -- the context-gateway live tests.)

New tests:

- `tests/app-transcript.test.ts` — runs the SHIPPED `client/app.js` against a DOM
  stub: interleaving, one-turn runs, no-id splitting, new-id splitting,
  interruption marking, diagnostics excluded from turns.
- `tests/upstream.test.ts` — live HTTP create path with injected failures gives
  quota vs rate vs auth vs 5xx vs non-Error; secret/SDP/header redaction; bad
  request id dropped; unknown codes not echoed.

## Not tested, not claimed

A real paid session was **not** opened by this change, per direction. Owner will
test. Specifically still unverified:

- provider billing actually ceasing at the session deadline;
- deck control from live voice;
- shared memory across sessions.

An earlier owner hardware run did complete a real session (start, mic, remote
audio, data channel, bidirectional transcripts, user disconnect), then hit a
`429` once the balance was empty — which is what the diagnosis work above fixes.
