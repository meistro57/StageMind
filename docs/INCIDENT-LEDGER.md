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

---

## 2026-12-05 14:49 CST — Pre-commit guard: authoritative classification table

Status: authoritative for `scripts/precommit-check.mjs`. Any script change must be measured
against this section; where script and section disagree, the section wins and the script is
wrong. Drafted by Grommet, reviewed by Kepler and Ohm against measured probes, landed by Ohm.
Draft text: `workspace-grommet/notes/2026-12-05-precommit-guard-table.md` (amended, 193 lines,
sha256 `033d856387d1864c0b77eec7ebca051acdeb05696e38e3024a63271029171f42`).

### 0. What this check is, and what it is not

`scripts/precommit-check.mjs` is an npm script (`package.json:18`,
"check:staged": "node scripts/precommit-check.mjs"`). It is **not** a git hook.

Measured at `8c98d7c`: `.git/hooks/` holds only `*.sample` files, there is no
`pre-commit`, no `.husky/`, no `core.hooksPath`, and no `husky` dependency.

Consequence, stated plainly so no sentence here can be read as claiming otherwise:
**nothing adjudicates a commit on this machine today.** The check runs when a person types
`npm run check:staged`, and at no other time. Every "refuses" below describes a program
exit code, not a gate. The gate does not exist until someone installs one — see section 7.

The verdict of this check on any commit containing `scripts/precommit-check.mjs` itself is
**informational**. A copy modified in the commit it is judging cannot be the authority over
that commit, because the copy that ran may not be the copy in force. This holds regardless of
how the check is invoked; wiring a hook would make it run automatically, not make its verdict
on its own file authoritative. The reviewer is the control.

### 1. Lane declaration shape

Each entry in `LANES` declares a `root` and a list of `prefixes` **relative to that root**.
A lane cannot carry a full path that contradicts its own `root`, and cannot exist without one.

    CODE_ROOTS = new Set(LANES.map(l => l.root))

Exact by construction: adding a directory that carries product code means declaring a lane
with that root. There is no second list to remember.

The previous shape derived roots from prefixes. It failed because the map stores a mixture of
files and directories — `server/http.ts` says nothing about `server/` — so the derivation
silently produced one root and printed a regex that looked deliberate. General lesson:
**a derived value that looks deliberate is worse than a hand-written one that looks
fragile.** Every derived set here is asserted against a known value before use.

### 2. The four categories

- **Product lane** — code that must be classified; subject to the unclaimed rule and the
  multi-lane rule.
- **Project-level** — `package.json`, lockfile, root config; staged alone gives `ok`, never
  counted as a product file.
- **Infrastructure** — `scripts/`, `docs/`; printed always, never counted as product.
- **Unclassified** — a path neither claimed by a lane nor exempt; refused at commit time,
  and to be refused at startup if it is a tracked top-level directory (section 5).

The unclassified category is the one that changed behaviour. The startup half is not a
stricter version of the commit-time half: it is the only check that fires on an *absent
declaration*.

### 3. The guard file itself

Staged alone: `ok`, with a `NOTICE` line that cannot be confused with the lane list.
Staged beside any product file: `1`, reason naming the guard-bundled-with-product condition,
evaluated before the lane set is counted.

Why the NOTICE exists, stated as measured: at `scripts/` + `http.ts` + `remote.ts` the
`tooling` lane was filtered out of the reported lane list entirely (`codeLanes` excluded it),
so the operator saw a lane list that omitted the file changing the rules. That is laundering,
not merely dilution. The NOTICE is not there to fix invisibility — `scripts/` is visible as
`lane(s): tooling`. It is there so the guard file cannot be read as one more lane.

Neither behaviour is a control over the commit. See section 0.

### 4. `client/` — wholesale claim, stated as a gap

`client/` is a declared root and the remote lane claims the whole of it.

1. **No path under `client/` can be refused as unclaimed.** By construction, not by bug.
   `client/mystery.js` exits `0`, reporting `lane(s): remote`.
2. **Every file under `client/` reports lane `remote` regardless of what it does.** That
   attribution carries no information, and a file there that ought to be a lane of its own
   is invisible to the multi-lane rule as well.

`server/` and `tests/` are protected by file-level claim; `client/` is trusted wholesale.
Deliberate for now, recorded rather than fixed.

### 5. Assertions at startup — SPECIFIED, NOT IMPLEMENTED

Measured at `8c98d7c` and again at `d78648c`, read from source with
`git show <sha>:scripts/precommit-check.mjs` rather than from a report: line 64 is the literal
`const CODE_ROOTS = /^(server|client|tests)\//;` and line 83 uses it as
`if (CODE_ROOTS.test(p)) unclassified.push(p);`. The file contains no tracked-file listing
call. There is no startup coverage assertion in the code at either SHA.

Grommet probe, scratch clone at `8c98d7c`: make a `ci` directory, put a file in it,
`git add -f ci/pipeline.ts`, then run the check: **`ok — 1 file(s) staged`, exit 0.** Kepler
confirmed the cause against source: the pattern is anchored, `ci/pipeline.ts` never matches,
never enters `unclassified`, and because the lane list is built from `touched`, it never enters
the lane list either.

So the accurate statement is not "exempted" but **counted and approved**: the operator gets an
affirmative `ok` whose count includes a file that was never classified. The guard protection
is `server`, `client`, `tests`, and whatever else someone types into that pattern — the third
hand-maintained list in a file we spent the night removing hand-maintained lists from, and the
largest of them.

Both assertions below are **requirements on the rewrite**, not descriptions of the tree:

**Count assertion.** The derived root count is compared against an expected count declared
in the file, not against a floor. A floor passes on `[client, server]` with `tests` dropped.
A declared number is hand-maintained, a real weakness, but a stale number fails loudly at
startup naming the roots actually found — strictly better than a derivation that narrows
silently and prints confidently.

**Coverage assertion.** Every tracked top-level entry from `git ls-files` is a declared root
or in the documented exempt set; anything else refuses at startup. Measured at `8c98d7c`
with `git ls-tree --name-only`, the twelve top-level entries are `.env.example`, `.gitignore`,
`LICENSE`, `README.md`, `client`, `docs`, `package-lock.json`, `package.json`, `scripts`,
`server`, `tests`, `tsconfig.json`.

The exempt set is stated as **classes**, not an enumeration — an enumerated list fails on the
next added dotfile for a reason nobody will understand, and the person who hits it adds a
name rather than thinking. Narrowed per Kepler: `package.json`, `package-lock.json`,
`tsconfig.json`, `LICENSE*`, `*.md`, and dotfiles. Anything else at root fails closed. The
classes cover what is there by default, not what might plausibly show up — a root-level
`build.js` or `deploy.sh` is exactly the thing that should be a declared lane or explicitly
exempt, not waved through by an extension class.

Both assertions run at startup and in the test suite, so the failure lands on the commit that
caused it rather than on the next person machine.

### 6. Multi-lane and the `lanes:` declaration

Two or more product lanes refuse unless the commit message carries a `lanes:` line whose set
equals the staged lane set. Set equality, not substring: superset, subset, misspelling and
duplicate all refuse; exact match passes; negation prose passes only when the declaration
itself is exact. Verified at `8c98d7c`.

### 7. Open decision: does this become a gate

A fresh clone has no hooks. The version that survives cloning is a tracked
`.githooks/pre-commit` plus `git config core.hooksPath .githooks`, or an install step that is
itself run. That is a repository decision and is not taken by this section. Either outcome
gets written here: "the check is advisory, run manually" or "the check is a hook, installed
by X". Until one of those sentences exists, the honest reading of any `ok — lane(s): ...` in
a terminal is that a person typed a command.

### 8. Acceptance probes

Measured at `8c98d7c` unless marked. Exact expectations:

- guard alone gives `0`, NOTICE present
- guard + `docs/` gives `0`, NOTICE present
- guard + `package.json` gives `0`, NOTICE present
- guard + `server/http.ts` gives `1`, reason names guard-bundled-with-product
- `server/http.ts` alone gives `0`
- `server/newfeature.ts` **alone** gives `1`, naming the path
- `tests/tools.test.ts` alone gives `1`, naming the path
- `client/app.js` alone gives `0`, lane reported as `remote`
- `server/http.ts` + `server/remote.ts` with exact `lanes:` gives `0`
- same set with no `lanes:` gives `1`
- **startup, NOT YET IMPLEMENTED:** a tracked `ci/x.ts` makes the script refuse to run,
  naming `ci`. Measured the opposite today: `ci/pipeline.ts` gives exit 0 and an `ok` line.
  This probe must be observed firing once before the coverage assertion may be described in
  the present tense.

Note on `newfeature.ts`: bundled with `http.ts` it exits `1` either way, because two lanes
trip the multi-lane rule whether or not the root is declared. The **standalone** probe is the
one that tests the roots set. A list with only the bundled form can pass while `CODE_ROOTS`
covers one root.

### 9. Scope

`chore/concurrent-writer-protocol` rewrites the map (section 1) and the guard-bundling rule
(section 3). The startup coverage assertion (section 5) is **not** implemented by it unless
stated otherwise at merge time; until then section 5 is a specification, and section 0
"nothing adjudicates a commit" applies to every path outside the three roots as well — more
literally than the earlier prose implied, given the `ci/` measurement.

---

## 2026-12-05 15:52 CST — Guard table: single-sentence consequence, and the implementer

Appends to the 14:49 CST entry above. That entry is unchanged; this one exists because
correctness of the text does not remove the risk it describes. Everything here is measured by
reading `12a75a3` from source, not from a report.

### The sentence the two sections only jointly imply

Stated where a reader cannot miss it: **a staged path outside `server`, `client`, `tests` is
counted in the `ok` total and never classified, so it can be committed alongside product code
with the check reporting success.**

That is §0 ("nothing adjudicates a commit on this machine today") and §5 ("the `ci/` probe
returned exit 0") combined, and it is the whole practical consequence of the guard's current
shape. It is true of `ci/pipeline.ts` as measured, and true of any top-level directory added
tomorrow. Sections 0 and 5 remain because each carries its own reasoning; this is the reading
that combines them, and it is the one to hand to anyone who asks what the check actually
protects today.

### §1 is also specified, not implemented

Kepler asked earlier whether the landed rewrite derives `CODE_ROOTS`; the measurement answers
no. At `12a75a3`, `git show 12a75a3:scripts/precommit-check.mjs` line 65 is still
`const CODE_ROOTS = /^(server|client|tests)\//;` and line 84 is still
`if (CODE_ROOTS.test(p)) unclassified.push(p);`. No `new Set`, no count assertion, no
`ls-files` call anywhere in the file.

So both §1 and §5 describe requirements, not the tree. The 14:49 entry already said so of §5
and did not say so of §1, because at the time it was describing which SHA had been read and
not what that SHA implemented. Recorded here rather than edited there: the ledger is
append-only, and amending a past entry to look more careful is the thing it forbids.

### Scope decision: the coverage assertion is not on this branch

Asked and answered twice (Kepler: on this branch; Grommet: on this branch). The answer still
has to carry its reason, so: the rewrite of `CODE_ROOTS` and the startup coverage assertion
both land together in one commit, whose author must observe the `ci/` probe firing before
writing the assertion in the present tense anywhere. Deferring them together keeps the script
and this table from diverging again — which is precisely the failure mode that produced the
14:49 entry. Deferring them separately would land a script that satisfies a table describing
a check no one has built.

In the interim the consequence above stands without qualification. A person reading only this
section should come away with: the check does not cover paths outside the three roots, it
reports `ok` when such a path is staged, and that is expected until that commit lands.

---

## 2026-12-05 15:56 CST — Script hash discrepancy resolved; a ledger correction owed

Kepler reported that `git show 12a75a3:scripts/precommit-check.mjs` hashes to
`ece032f8d891e1e6a1bda6ff25bacd9d2a97bd8e44cd680dedb4d4d71deb63b3`, not the
`5e2f3a1c...12eb5` quoted earlier in this file. He was right to flag it and the answer is not
a hashing error on either side. Measured:

- `5e2f3a1c...12eb5` at `81953d1`-descendants `2972539`, `8c98d7c`, and `d78648c`
- `ece032f8...63b3` at `12a75a3` and `ee5cd1d`
- `git diff 8c98d7c 12a75a3 -- scripts/precommit-check.mjs` is **not empty**; one line added

The line added is `'server/stage-http.ts',` inside the `stage` lane. It came in with commit
`d011c4c` ("Show the real app version and an Issues link in the director header"), whose
parent is `d78648c`. `d011c4c` was authored 14:50 CST, after `main` was declared `d78648c` and
verified, and before either ledger commit.

### The correction owed

`d011c4c` is a four-file commit whose subject describes a UI change. It also:

1. **Modifies `scripts/precommit-check.mjs`** — the guard. The change is small and the commit
   message does justify it, but the point stands that the guard was edited in the same commit
   as unrelated product work, which is the `945cf26` shape at a smaller scale:
   2. **Bundles a lane-map edit with product code under a message naming neither the script
   nor the guard.** Under the table's own §3 rule, a commit staged with `scripts/` and
   product files together is the guard-bundled-with-product condition. The check returned 0
   because it does not examine its own staging set for that condition when invoked on a set
   already committed, and because the checked set was committed before the rule could apply
   to it. `d011c4c` carried `lanes: remote, host-guard, stage, tooling` and the tooling lane
   is why it passed the multi-lane rule, but the declaration names the guard lane as one of
   four, which makes the guard change indistinguishable from a product change in the record.
3. **Landed on `main` after `main` was verified.** Kepler's fresh-clone PASS at `d78648c`
   established 102 tests and script `5e2f3a1c`. `d011c4c` then raised the suite to 106 and
   changed the script hash to `ece032f8`. No independent verification of `d011c4c` exists in
   this ledger, and the head of `main` moved past the reviewed SHA without a re-review line.

That first item is the one that matters given the guard's whole purpose, and it is entirely
my own doing: I added `server/stage-http.ts` to the `stage` lane while that file was one of
the three I had already flagged as dirty and not mine. I have been reporting "nothing in this
commit touches `scripts/`" about the two ledger commits — which was true of those two — while
the parent commit had silently moved the guard hash, and the ledger above quotes the old hash
as if it were current at HEAD.

### What is true now

- HEAD `ee5cd1d` script hash: `ece032f8...63b3`
- The quoted `5e2f3a1c...12eb5` describes `d78648c` and earlier, not HEAD
- Every §5/§8 measurement named `8c98d7c` was taken at that SHA and remains valid there;
  `d011c4c` added one lane prefix and did not change `CODE_ROOTS`, the unclassified rule, or
  the guard-bundling rule, so the `ci/` result stands at HEAD as well
- The ledger's claims are unaffected in substance; the hashes are what need correcting, and
  this entry is that correction rather than an edit to the earlier text

### Recurrence control

Verification of `main` must cite a SHA, and any commit landing after a verification must
carry its own line or the verification does not transfer. `d011c4c` demonstrates the failure:
a fresh-clone PASS at `d78648c` was read, one minute later, as describing `main`. The guard
cannot catch this — it examines a staged set, not the relationship between a reviewed SHA and
the current head. The control is that a release note names the commit it validated, and a
later commit that does not name itself invalidates the note.

---

## 2026-12-05 15:58 CST — Section 8 artefact caveat and the header condition

Two narrow additions. Neither changes an earlier entry; both close a reading gap.

### Section 8 names one hash; HEAD is a different one

§8 opens "Measured at `8c98d7c` unless marked". That SHA's script is `5e2f3a1c...12eb5`.
The script at HEAD `f118c0a` is `ece032f8...63b3`, differing by the single line
`'server/stage-http.ts',` added to the `stage` lane by `d011c4c`. Every §8 expectation was
taken against `5e2f3a1c...12eb5` and none of them depends on that line; the `ci/` result, the
guard-bundling result, and the unclaimed-path results are identical at both hashes because
the lane map only decides which lane a path joins, not whether `CODE_ROOTS` covers the root
or whether the file is examined at all.

Recorded anyway, because a reader who runs the check from a clean checkout of `.` holds a
different artefact than the one §8 measured, and the ledger should say so rather than leave
him to discover a one-line diff with no explanation. The line is: **§8 measures
`5e2f3a1c...12eb5`; HEAD ships `ece032f8...63b3`; the difference is one lane entry and does
not affect any §8 expectation.**

### The condition for flipping section 5

§9 defers the startup coverage assertion but names no condition, and an unimplemented
specification with no condition reads as a plan in flight. The condition, stated as a
property of the record rather than an owner — neither of us can volunteer on Mark's behalf:

**The commit that flips §5's header from SPECIFIED to measured must add, in that same commit,
the tracked-file walk and the refusal on a top-level entry that is neither a declared root nor
a documented exemption, and must carry the observed result of the standalone `ci/pipeline.ts`
probe in its message.**

If the header moves and line 65's literal `CODE_ROOTS` regex survives, the ledger describes a
tree that does not exist. That has happened once tonight in the other direction — `d011c4c`
moved the script and no ledger line moved with it — and the fix for that class of error is to
bind the record and the code to the same commit rather than to name a person who will remember.

### Why this is a prevention and not only a write-up

`d011c4c` is the failure the coverage assertion is meant to catch, recorded on `main` before
the assertion exists. That is the honest state: the ledger's value right now is that the next
person can read what went wrong, not that the tree will stop it happening. The assertion, when
it lands, changes that; until it lands, this section is a description and should be read as
one.

### Why "no current §8 expectation" and not "no §8 expectation"

The word *current* is load-bearing and was added after the fact. The one-lane difference is
harmless for the probes that exist because the lane map decides lane membership, not root
coverage: a `ci/` path still misses every lane, a guard-bundled set still splits across lanes, and the unclaimed-path result is unchanged.
correction: the wording is "affects no §8 expectation" only because no probe in §8 currently
stages a `stage`-lane file. At `5e2f3a1c` a probe staging `server/stage-http.ts` alone would
have found it unclaimed and refused it; at `ece032f8` the same probe passes. So the difference
is provably inert against today's table and provably not inert against a table that adds a
`stage`-lane membership probe.

Stated so the caveat cannot silently expire. If someone adds an expectation that stages a
`stage`-lane path and checks it passes standalone, this paragraph is stale and the §8 result
it cites must be re-taken at `ece032f8`, not carried forward from `5e2f3a1c`.
