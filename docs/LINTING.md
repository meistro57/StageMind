# Linting and formatting

Issue #60 item 2 added ESLint and Prettier, scoped to files you actually touched. The
default is deliberately not repository-wide: the existing code passes `tsc` and the
test suite, but a whole-tree Prettier pass would rewrite thousands of lines for no
behaviour change and bury real diffs.

## Commands

```text
npm run lint           # ESLint over files changed vs origin/main, plus untracked files
npm run lint:fix       # same, with --fix
npm run format         # Prettier --check over touched files (exit 1 on drift)
npm run format:fix     # Prettier --write over touched files
npm run check:staged   # existing pre-commit lane guard (unchanged)
```

Both scripts accept `--staged` (work on the staged set only) and
`--base <ref>` (default `origin/main`). Files outside the lintable set —
generated output, vendored assets, `android/`, `scripts/canvas-studio/`,
`narration/` — are skipped and the skipped count is printed. A silent skip would
be a gate you cannot trust.

## Configuration

- `eslint.config.mjs` — flat config: `@eslint/js` recommended,
  `typescript-eslint` recommended, `globals` for Node and browser. Severity is
  `warn` for style-adjacent rules (unused vars, `any`, `eqeqeq`, `prefer-const`)
  so an existing file can be touched without demanding a rewrite; correctness
  rules from the recommended sets stay `error`.
- `.prettierrc.json` — single quotes, semicolons, trailing commas, width 120,
  two-space indent. Width 120 matches the existing code: 97% of lines are under
  150 characters and the median is 34, so 100 would force churn in code that is
  already consistent.
- `.prettierignore` — same generated and vendored roots.

## What this does not do

- It does not run on `main` or in CI over the whole tree. Node CI (item 1) runs
  `npm run check` only. Wiring `npm run lint` into CI over a full diff would fail
  on the 34 pre-existing errors across `server/`, `client/`, `tests/`.
- It does not replace `scripts/precommit-check.mjs`. The lane guard still runs
  on staging and is untouched apart from the two new paths registered in the
  `tooling` lane.
- It does not reformat existing files. A file is formatted when it is next
  edited.

## Adding a new tool file

Any new file under `server/`, `client/` or `tests/` must be claimed by a lane in
`scripts/precommit-check.mjs` or the guard refuses the commit. Tool files
(`eslint.config.mjs`, the touched-file scripts) live at the repo root or under
`scripts/`, so they do not trip the lane map.
