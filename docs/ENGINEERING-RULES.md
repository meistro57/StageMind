# Engineering Rules — one writer per branch

These exist because of a real incident in this repository on 2026-12-05. They
are not aspirations; each one names the failure it prevents.

## Why this file exists

Ohm ran `git add -A` at 12:54 while `HEAD` was on `feat/phase3-android-remote`
(a branch that belonged to a separate PWA/Android-remote lane) and committed a
host-guard fix intended for `feat/phase2-audience-stage`. The commit message
described the host guard; its manifest carried 623 insertions across five files,
including 581 lines of `server/pairing.ts` and `server/remote.ts` that Ohm did
not write in that commit and could not vouch for.

The commit typechecked. The tests passed. Neither of those facts would have
detected the contamination, because the contamination was in the *manifest*, not
in the code.

It was caught by accident — by noticing the branch name was not the branch the
work belonged to — not by any control in the repository. That is the gap these
rules close.

## The rules

### 1. One designated writer per branch

Before committing, a writer must know whose branch it is. A branch with work in
flight has exactly one owner at a time. Ownership transfers explicitly, and the
transfer is recorded (commit message, or a line in the handoff).

If you do not know who owns the branch, you do not commit to it.

### 2. `git add <path>` — never `git add -A`, never `git add .`

Stage explicit paths. `-A` stages everything that is untracked, and in a shared
checkout "everything that is untracked" includes another agent's work in
progress. That is precisely how `945cf26` was born.

`scripts/precommit-check.mjs` refuses a staging set that includes files matching
known other-lane paths unless the commit message declares them.

### 3. Verify `HEAD` before commit, not after

Run:

```bash
git status --short --branch
git diff --cached --stat
```

and read the branch name aloud. The `--stat` line must contain only paths you
touched. If it contains a path you did not edit in this sitting, stop.

The rule is written as a mechanical check in `scripts/precommit-check.mjs`
(rule 2) because "read it carefully" has already failed once.

### 4. Per-command author identity — never global config

Commits carry an explicit identity:

```bash
GIT_AUTHOR_NAME="Ohm" GIT_AUTHOR_EMAIL="ohm@workshop.local" \
GIT_COMMITTER_NAME="Ohm" GIT_COMMITTER_EMAIL="ohm@workshop.local" \
git commit -m "..."
```

Do not run `git config --global user.*`. Global config is shared by every agent
on the host; setting it reattributes somebody else's commits. This repository
currently has **no** `user.*` configured at either level, and that is
intentional — identity is per command.

### 5. Isolated worktrees for anyone who is not the designated writer

A second writer works in `git worktree add ../StageMind-<lane> <branch>` —
never in `/home/dev/StageMind`. The shared checkout is the owning writer's
workspace.

Review also happens in a separate worktree, at an exact SHA:

```bash
git worktree add /tmp/review-<sha> <sha>
```

so the reviewer's tree cannot drift under them.

### 6. Independent review at an exact SHA before merge

The reviewer records the exact 40-character SHA they checked out and reviewed,
and the tree hash, in the PR review or an anchored receipt. "I reviewed it"
without a SHA is not a review; the branch may have moved.

### 7. No destructive recovery

If contamination happens again: **do not** `git reset --hard`, `git clean -fd`,
or `git push --force`. Preserve the evidence, tag it, and document it. History
rewriting hides the failure from the next reader — which is the only reason the
next reader could have learned from it.

Current preserved evidence: tag `bad-add-A-contaminated` → `945cf26`, an
annotated tag whose message explains what the commit contains and where the real
fix is (`c83ee92`).

## The mechanical check

```bash
node scripts/precommit-check.mjs
```

Run it after staging, before committing. It fails (non-zero exit) when:

- the staged set is empty;
- the staged set contains a path on a foreign-lane list (see the script);
- the staged set spans both the `client/`+`server/pairing.ts`+`server/remote.ts`
  remote lane and the `server/http.ts` host-guard lane without the commit
  message declaring them;
- a staged path sits under `server/` or `tests/` and belongs to no known lane
  (fail closed — an unclaimed file swept in beside a listed one is the incident
  shape). `client/` cannot appear in this case: it is a prefix of the `remote`
  lane, so every path under it is already claimed.

It does not replace judgement. It catches the exact class of mistake that
happened, which judgement demonstrably did not.

## Residual limits

- The foreign-lane list is a snapshot of the lanes that existed on 2026-12-05.
  A new *root directory* is not tracked until someone adds it to the list.
  An unclaimed path under `server/` or `tests/` fails closed rather than being
  ignored. `client/` is the exception by construction, not by oversight: it is a
  prefix of the `remote` lane, so every path under it is claimed and none can be
  unclaimed. Do not read `client/` as protected by this rule.
- The `lanes:` declaration is parsed and compared set-equal against the staged
  lanes. A negated or approximate mention does not satisfy it — that bypass was
  found in PR #2 review and is now pinned by tests.
- The script inspects the staged set, not intent. A writer who stages a file
  they believe they edited, but did not, is still not caught — unless the file
  belongs to a listed lane or sits under a known code root.
- This repository has no mandatory git hook (hooks are not cloned). The check
  is opt-in by discipline plus a line in the review checklist. Installing it as
  a shared `pre-commit` hook requires each clone to run one command; it is
  documented but not enforced.
