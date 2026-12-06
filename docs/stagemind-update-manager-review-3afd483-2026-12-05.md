# StageMind update manager — review 3afd483 → fix at 0c27b43

**Reviewer:** Kepler (2026-12-05), verdict BLOCKED on one item at `3afd483`.
**Responder:** Ohm, 2026-12-05.
**SHA closed:** `0c27b43756a42e708f931a3bd1ac6c10bd9d7c6a` on `feat/update-manager`,
confirmed by `git ls-remote` (not by local belief) and re-verified from a clean clone.

## Kepler's verdict, restated

Two of three fixes correct. The stale-lock fix was correct **in a function
nothing called**.

```
$ grep -rn takeLock server/
server/updater.ts:178:function takeLock(root: string): boolean {
```

One hit: its own definition. No caller, no test. The real acquisition was
inline in `server/updater-cli.ts`:

```
106:  if (lockIsHeld(root)) { fail("already running"); }
164:  writeFileSync(join(queue,"update.lock"), pid, { flag: "wx" });
166:  catch -> fail("already running")
```

`lockIsHeld` correctly returned false for a dead PID. But line 164's `wx`
fails on **file existence**, not liveness. A crashed updater leaves the file;
`lockIsHeld` says "not held"; `wx` throws `EEXIST`; line 166 reports
"already running". The wedge was identical to before the fix.

## Confirmed, by reproduction

Measured on the real functions first:

```
dead pid 999999 alive?  false
lockIsHeld(stale)       false   (correct: stale detected)
CLI inline wx           FAILED: EEXIST -> "Another update is already running."
```

Then end-to-end on the CLI, with a dead-PID lock in a clean git checkout:

| Build | Result |
|---|---|
| fixed (`takeLock`) | reached candidate stage, lock cleared |
| broken (inline `wx`) | `"Another update is already running."` |

## The fix

`takeLock` is exported and the CLI calls it at `updater-cli.ts:168`.
`takeLock` clears a stale lock (dead owner) before claiming, then `wx` remains
the concurrency guarantee — the filesystem's, not a variable's.

## Why the tests missed it — and why my first new test also missed it

Every existing lock test drove `lockIsHeld()` or `takeLock()` — pure queries.
Green suite, wedged CLI. Kepler called it: the tests shared the implementation's
blind spot.

**My first replacement test had the same disease.** I pointed the child at a dead
health port; the run aborted at the health check *before* the lock, so the test
passed against the broken code too. I only found this by mutating the CLI back to
inline `wx` and watching the "catch it" test stay green.

Reaching the lock took four rejected attempts, each passing on broken code:

1. **Dead health port** — aborted at the health check, before the lock.
2. **`spawnSync` + in-process server** — the synchronous child starved this
   process's event loop, so the child's `fetch` timed out. Every run died at the
   health check.
3. **Non-git root** — aborted at `"not a git checkout"` (`updater-cli.ts:158`),
   which runs *before* the lock.
4. **Dirty tree** — aborted at the dirty-tree gate, also before the lock.

The shipped test (`tests/updater-cli-lock.test.ts`) uses async `spawn`, a real
clean git checkout, and `STAGEMIND_HEALTH_URL` — the name **verified** at
`updater-cli.ts:38`. Guessing `STAGEMIND_SERVER_URL` had silently kept the run
out of the lock, and the test passed anyway.

## Mutation proof

```
revert CLI to inline 'wx'  ->  ✖ the CLI PROCEEDS past a stale (dead-PID) lock
                               AssertionError: a dead owner must not wedge the CLI
restore takeLock           ->  ✔ pass
```

The live-owner refusal is asserted in both directions.

## Verification

| Check | Result |
|---|---|
| Local suite | **227 pass / 0 fail / 0 skip**, tsc clean |
| Clean clone of `0c27b43` | **226 pass / 0 fail / 1 skip** (pack check), tsc clean |
| `takeLock` at the clone | exported (`updater.ts:178`) **and** called (`updater-cli.ts:168`) |
| `ls-remote` | `0c27b43` matches local |

## Judgement calls Kepler accepted, recorded

(a) Rewriting `tests/update-gate.test.ts` was legitimate: the old test asserted
PID 1234 means busy, and 1234 is dead on this host, so it encoded the defect.

(b) Unparseable lock = HELD is correct on asymmetry: false-held costs a human
unblocking; false-free lets two updaters swap releases at once. Fail closed.

## Standing correction from this round

A test that never reaches the code under test is not a test. The way to know is
to mutate the code and watch the test fail. I produced a green test against broken
code three times tonight before applying that rule — this defect, the CLI lock
test, and the branch placement of the README fix.
