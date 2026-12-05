# Incident ledger

Chronological record of engineering incidents with cause, control, evidence, and
residual limits. Append-only: do not edit a past entry, add a new one.

---

## 2026-12-05 — `git add -A` swept an unauthored lane into a host-guard commit

**Commit:** `945cf26cc8ca1c3f5fcc02231ef1ab2055f68145`
**Tag:** `bad-add-A-contaminated` (annotated; explains the commit to future readers)
**Status:** contained, preserved, not rewritten

### What happened

Ohm was working on the Phase 2 host-guard fix for `feat/phase2-audience-stage`.
While writing it, the shared checkout's `HEAD` drifted onto
`feat/phase3-android-remote` — a separate PWA/Android-remote lane with untracked
work in progress (`server/pairing.ts`, `server/remote.ts`, `client/*` PWA
assets). Ohm then ran `git add -A` and committed with a message describing the
host guard.

The resulting commit carries 623 insertions across five files. 581 of those
lines belong to the remote lane and were never reviewed by the commit's author
in that sitting.

**How it was caught:** by noticing the branch name was not the branch the work
belonged to. Not by a test, not by a check, not by review. The commit
typechecked and all tests passed — because the contamination was in the
*manifest*, and no test inspects a commit's file list.

### Cause

Two failures compounding:

1. **`git add -A` in a shared checkout.** The command is defined as "stage all
   changes in the working tree". In a working tree shared with another stream of
   work, "all changes" is not the author's changes.
2. **No branch-ownership check before commit.** Nothing in the workflow forced
   the author to confirm whose branch they were on. Branch identity was assumed
   from memory of the last `git checkout`.

### Corrective control

1. `docs/ENGINEERING-RULES.md` — seven rules, one designated writer per branch,
   explicit path staging, per-command identity, isolated worktrees, exact-SHA
   review, no destructive recovery.
2. `scripts/precommit-check.mjs` — refuses a staged set that spans the remote
   lane and the host-guard lane together (the exact 945cf26 shape) unless the
   commit message names both lanes *and* contains a `lanes:` declaration. Also
   refuses an empty staging set.
3. `tests/precommit-check.test.ts` — six cases pinning the check's decisions,
   including the exact incident shape. If the check ever stops refusing, the
   suite goes red.

### Verification evidence

- `node scripts/precommit-check.mjs` against a staged `server/http.ts` +
  `server/remote.ts` with no message: exit 1, both lanes named in the error.
- `tests/precommit-check.test.ts`: 6/6 pass.
- `945cf26` reachability: ancestor of `refs/tags/bad-add-A-contaminated` only.
  No branch contains it. Verified with
  `git for-each-ref … | git merge-base --is-ancestor 945cf26 <ref>`.
- The real host-guard fix is `c83ee92` on `feat/phase2-audience-stage`, and is
  contained in the `feat/phase3-android-remote` tip.

### Residual limits

- The lane list in the script is a snapshot. Unclaimed paths under `server/`
  and `tests/` **fail closed** — the commit is refused and the path is named.
  `client/` is **not** in that set, and cannot be: `client/` is a prefix of the
  `remote` lane, so every path under it is already claimed. Kepler caught this
  in the PR #2 re-review, where the earlier wording listed `client/` as failing
  closed. It does not, and the prose now says so rather than implying protection
  it does not provide. They are not excluded from the count and they are not silently allowed.
  This was corrected after PR #2 review: the first version excluded unclaimed
  paths, so `server/http.ts` + a new `server/newfeature.ts` returned exit 0 and
  reported only `lane(s): host-guard`. That is precisely how 945cf26 happened —
  a new file swept in beside a listed one — so exclusion was the wrong default.
  What the snapshot limit now means: a new *lane* (a new directory root) is not
  tracked until someone adds it, and paths outside the three code roots are not
  lane-checked at all.
- The check inspects the staged set, not intent. A writer who stages a file
  believing they changed it, but did not, is not caught.
- There is no mandatory git hook, because hooks are not cloned. The check is
  enforced by discipline plus CI/test, not by the VCS itself. Making it
  mandatory requires each clone to install a `pre-commit` hook — documented, not
  enforced.
- `git add -A` remains a legal command in the repository. The control reduces
  the damage of misuse; it does not prevent the misuse.

### Lesson, stated for reuse

A missing commit-check is not caught by a passing test suite, because tests
inspect behaviour and the defect was in provenance. When two agents share a
checkout, the branch is shared state and must be verified like shared state —
at the moment of the write, not from memory of the last read.
