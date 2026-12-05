# Pairing credentials: restart behaviour is fail-closed, deliberately

Status: accepted. Applies to `server/pairing.ts` and `/api/remote/`.

## The decision

Pairing state is **in-memory only** and does not survive a server restart. After
a restart, every remote session is gone and every device must re-pair with a
fresh one-time code.

This is not an oversight being rationalised after the fact. It is the safer
option of the two available, and the alternative was considered and rejected.

## How it works today

- A pair code is 8 characters from a 31-symbol alphabet (no `0 O 1 I L`), valid
  for 120 s, single-use, capped at 8 live codes, and killed after 10 wrong
  attempts.
- The code is stored **only as a SHA-256 digest** (`server/pairing.ts` line 95),
  so neither a memory dump nor a log line yields a usable code.
- A successful pair mints a 32-byte random session token, delivered in an
  HttpOnly, SameSite=Strict cookie (`sm_remote`), 12 h TTL.
- All of it lives in `Map`s at module scope. Nothing is written to disk.

## Why persistence was rejected

To keep sessions alive across a restart, the server must write session secrets to
disk. That creates a durable secret file next to a repository whose current
property is that it contains **no plaintext secrets at all** (verifiable: the
only `API_KEY` strings in the tree are `sk-test-not-real` fixtures in
`tests/http.test.ts`).

A persistent session store would have to get all of the following right to be as
safe as the current fail-closed behaviour:

1. never committed to git;
2. correct file permissions (`0600`) and ownership;
3. treated as stolen-because-persisted if the host is ever imaged, backed up, or
   handed to another agent;
4. rotation and revocation that survives the process that held the revocation
   list.

Any one of those wrong converts a 12-hour exposure into an indefinite one. The
cost of getting it wrong is a stage controller anyone can drive. The cost of the
current design is: after a restart, the operator shows a phone a 6-digit-style
code again. That is a few seconds.

We are trading a few seconds of operator effort for the absence of a persistent
authentication secret. That trade is correct for this system.

## What the operator sees

On restart, an already-paired phone's next request fails authorization and the
remote UI drops back to the pairing screen. This is **intended**, not a fault.
If the behaviour ever changes — a socket that silently reconnects, a "sticky"
login — that is a regression against this document.

## If continuity is later required

The only acceptable shape is:

- a store outside the repository (e.g. `$XDG_STATE_HOME/stagemind/sessions.json`),
- written with `0600`, created if absent, never committed,
- tokens persisted **only** as the same SHA-256 digest already used for codes,
- an explicit revoke-all on startup option,
- and a test proving the file is not inside the repo tree.

Until that exists, absent-and-repair is the supported behaviour.

## Residual limits

- A restart is indistinguishable from a revocation to a connected device. The UI
  cannot tell the user "the server restarted" versus "you were revoked"; it only
  knows its token stopped working. Acceptable, and stated here so it is not
  later mistaken for a bug.
- The 12 h session TTL means a long event day may need one re-pair mid-day even
  without a restart.
