# Update manager — design

Status: implementation branch `feat/update-manager`, after `v0.1.4` (`d32df00`).
Author: Ohm. Reviewer: Kepler (exact SHA, before merge).

## The problem the task actually poses

Mark wants to press a button on his phone and have the laptop update itself.

The dangerous part is not the button. It is that "update" means *run code as the
server's user, then restart the server*. Any mechanism that can do that is a
remote code execution primitive wearing a friendly icon. So the question is not
"how do I expose an update button" but "what is the smallest authority that can
start an update, and who is allowed to hold it".

## What the current code base tells us (read, not assumed)

`server/remote.ts:85-103`, `remoteAuthorized()` returns `{ok:true}` for **any** of:

1. a loopback connection,
2. a valid `DIRECTOR_TOKEN` bearer,
3. a valid paired-phone session cookie.

Cases 2 and 3 are indistinguishable to every downstream caller. A paired phone
gets the same status as the director. That is correct for stage commands — a
remote that cannot press Next is not a remote — but it means **the paired cookie
is, today, a full director credential**. If I added `/api/admin/update` behind
`remoteAuthorized`, I would be handing update execution to any phone that has
ever paired, for the rest of its session. That is the silent privilege widening
the task names.

`server/auth.ts` has exactly two outcomes, `director` and `refused`.
`server/pairing.ts` issues one scope string (`'remote'`) and notes in its own
header comment that it "never grants more than director control". There is no
place in the current model to hang a *lesser* authority, because there is no
greater one.

## Design decision 1 — the update manager is a separate authority, not a permission bit

A third auth outcome, `operator`, that a paired cookie can never produce.
Only two things can produce it:

- **loopback with a local confirmation token**, or
- **the director bearer token**.

Concretely, `updateAuthorized()` is a new function in a new module; it never calls
`remoteAuthorized()` and it explicitly rejects cookie-origin callers even when
loopback (a browser on the same machine has a cookie too, and a local page should
still have to prove it is Mark).

This is a *narrowing*, not a widening: after this change no paired phone can
reach update code at all, and the pre-existing director capability is unchanged.

## Design decision 2 — the plain HTTP LAN cannot authorise an update. This is a hard limit, not a delay

The stage runs `HOST=0.0.0.0` over plain HTTP on a LAN. Anyone on that network can
read every byte, including any bearer token. Over such a transport there is no
honest way to distinguish "Mark pressing Install on his phone" from "a hostile
machine replaying Mark's request", because a passive eavesdropper on the same
Wi-Fi already has everything the server would check.

So this release will **not** execute remote update commands over the LAN, and no
amount of UI will make that safe. Options considered and rejected:

| Option | Why rejected |
| --- | --- |
| Update token over plain HTTP | Every LAN peer can read the token. Worse than no feature, because it looks safe. |
| Long random token per request | Same interception problem; entropy does not survive an eavesdropper. |
| mTLS / WSS to a phone | Real fix for confidentiality, but it needs certificate provisioning on the phone and a CA the phone already trusts. Not a v0.1.5. |
| Bind update routes to loopback only | Does not help: the request arrives at the server's NIC, not its loopback. Remoteness is a property of the socket, not the X-Forwarded-For header. |
| SSH tunnel from the phone | Works, is encrypted, and is an operator action; not a shipped feature. |

**Therefore v0.1.5 ships a read-only update *availability* API, plus the local
confirmation workflow.** The phone can see that an update exists and what it is;
the install is started by Mark at the laptop. The task explicitly permits this
fallback and requires the limitation to be reported plainly, which it will be —
in the README, in the release report, and in the API response itself.

## Design decision 3 — the updater is a separate unprivileged program

The server does not run git, npm, or a shell. It writes a *request* to a watched
directory; a separate program (the updater) picks it up.

Reasons this is not ceremony:
- The server process is the one exposed to the network. If it holds a shell, every
  future bug in route parsing is a shell.
- A separate process can be given its own file permissions, its own log, and its
  own failure handling; the web server needs none of those.
- It makes the concurrency story simple: the updater is single-instance by virtue
  of a lock file, not by virtue of the web server's memory.

The updater will **not** be granted sudo and will not run any command it did not
compose itself from a fixed table.

## Design decision 4 — fixed source, pinned identity, no free-form refs

The only permitted source is `https://github.com/meistro57/StageMind.git`.
Rejected at validation before `git` is invoked:

- any URL not exactly that string (including trailing-slash and casing variants),
- any ref that is not either `main` or a tag matching `v\d+\.\d+\.\d+`,
- `--upload-pack`, `--exec`, `-c`, or any argument beginning with `-`,
- any use of `origin` from the user's environment; the remote is set explicitly.

The candidate is fetched into a **separate clone**, not the running tree, so a
failed update cannot corrupt the working copy that is currently presenting.

## Design decision 5 — the gate is evidence, not enthusiasm

An update proceeds only when all of these hold. Each is a named refusal so the
result can say *why*:

1. **Stage idle.** `stage.state()` is not in a live presentation: no slide
   advance in the last N seconds, not `blackout`, not mid-narration, and the SSE
   bus reports no active audience viewer in presentation mode. Refusal: `stage_busy`.
2. **Clean tree.** `git status --porcelain` on the running tree is empty. Local
   edits are how people lose work. Refusal: `dirty_tree`.
3. **Correct source.** The configured remote resolves to the trusted URL.
   Refusal: `untrusted_source`.
4. **Not already running.** An exclusive lock file exists for the duration.
   Refusal: `locked`.
5. **Candidate passes before it activates.** `npm ci` and the full test suite run
   in the candidate clone; a failure aborts with the log tail. Refusal:
   `candidate_failed`.
6. **Private assets survive.** `.env`, `narration/`, and the music pack are
   gitignored and are never in the candidate clone; they are carried over by
   being *left alone in place*, and the candidate is run with `--env-file-if-exists`
   pointed at the same path.

## Design decision 6 — activation, health, rollback

Activation is a directory swap, not an in-place checkout:

```
app/current  ->  app/releases/<sha>       (symlink)
app/releases/<sha>                        (candidate, already tested)
app/releases/<previous>                   (kept for rollback)
```

1. Install candidate into `releases/<sha>`.
2. Run tests there. Fail → delete candidate, keep serving current.
3. Start candidate on a probe port; `GET /healthz` must return 200 with the
   expected version within a bounded timeout.
4. Fail → discard candidate, current keeps running, nothing restarts.
5. Pass → repoint `current`, restart the service, wait for `healthz`.
6. Restart produces a healthy server but **no paired phones**, because pairing
   state is in-process by design (`server/index.ts`: "a restart is not a reason
   to trust a device"). So the result includes re-pairing instructions, and the
   stage will honestly require a new pairing code.

If the post-restart health check fails, the updater repoints `current` to the
previous release and restarts again, then reports `rolled_back`. If that also
fails, it reports `rollback_failed` and stops — it does not keep trying.

## Design decision 7 — what is deliberately not implemented

- No arbitrary command execution, no shell interpolation, no `sh -c`.
- No sudo. If the updater is not permitted to restart the service, it reports
  `restart_not_permitted` and the update stays staged; it does not escalate.
- No URL parameter, no branch parameter from the client, no "fetch latest of
  whatever I typed".
- No update while presenting. Not a preference; a refusal.
- No automatic update. Ever. A human starts it.

## Threat model, stated plainly

In scope: a hostile LAN peer, a stolen paired phone, a malicious or compromised
GitHub account publishing a tagged release, a half-finished update, a bad
candidate, and a reboot mid-update.

Out of scope for v0.1.5, and named as such: an attacker with interactive access
to the laptop's own user account (they can edit the tree, so no updater can help),
and supply-chain compromise of npm dependencies (mitigated only by the lockfile).

Trusting a tag means trusting `meistro57/StageMind`. Signed commits are noted as
a future improvement; verifying them is not implemented here and will not be
claimed.

## Test plan (added before code)

- untrusted source rejected, including lookalike URLs
- free-form ref rejected; `--`-prefixed ref rejected
- update during active presentation refused with `stage_busy`
- dirty tree refused with `dirty_tree`
- concurrent request refused with `locked`
- candidate test failure leaves current serving and reports the log tail
- health failure triggers rollback and the previous release serves again
- restart interrupted mid-way resumes as "candidate present, not activated"
- unauthorized: paired cookie, no token, wrong token, loopback without local
  confirmation
- `.env` and the private packs are present after an update
- audit records are redacted (no tokens, no env values)
