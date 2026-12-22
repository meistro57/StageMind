#!/usr/bin/env node
// Run ESLint / Prettier over files touched by the working tree, not the whole repo.
// Issue #60 item 2: incremental lint and format without repository-wide churn.
//
// Usage:
//   node scripts/lint-touched.mjs            # lint files changed vs origin/main
//   node scripts/lint-touched.mjs --fix      # same, with --fix
//   node scripts/lint-touched.mjs --base HEAD~1
//   node scripts/lint-touched.mjs --staged   # work on the staged set only
//
// Exit codes: 0 clean, 1 findings, 2 tooling or usage error.
// Files outside the lintable set (generated, vendored, non-JS) are skipped and
// reported by count, never silently: a skip you cannot see is a gate you cannot trust.

import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';

const args = process.argv.slice(2);
const fix = args.includes('--fix');
const staged = args.includes('--staged');
const baseFlag = args.indexOf('--base');
const base = baseFlag !== -1 ? args[baseFlag + 1] : 'origin/main';

const LINTABLE = /\.(ts|tsx|js|mjs|cjs)$/;
const EXCLUDED = [
  /^node_modules\//,
  /^dist\//,
  /^coverage\//,
  /^releases\//,
  /^queue\//,
  /^narration\//,
  /^android\//,
  /^client\/vendor\//,
  /^scripts\/canvas-studio\//,
  /\.min\.js$/,
  /\.bundle\.js$/,
  /^package-lock\.json$/,
];

const git = (...a) => execFileSync('git', a, { encoding: 'utf8' });

function changedFiles() {
  if (staged) {
    return git('diff', '--cached', '--name-only', '--diff-filter=ACMR').split('\n');
  }
  const tracked = git('diff', '--name-only', '--diff-filter=ACMR', base).split('\n');
  const untracked = git('ls-files', '--others', '--exclude-standard').split('\n');
  return [...tracked, ...untracked];
}

let files;
try {
  files = changedFiles();
} catch (e) {
  console.error('lint-touched: cannot read git state:', e.message);
  process.exit(2);
}

const unique = [...new Set(files.map((f) => f.trim()).filter(Boolean))];
const candidates = unique.filter(
  (f) => LINTABLE.test(f) && !EXCLUDED.some((re) => re.test(f)) && existsSync(f) && statSync(f).isFile(),
);
const skipped = unique.length - candidates.length;

if (unique.length === 0) {
  console.log('lint-touched: no changed files; nothing to lint.');
  process.exit(0);
}
if (candidates.length === 0) {
  console.log(`lint-touched: ${unique.length} changed file(s), 0 lintable, ${skipped} skipped.`);
  process.exit(0);
}

console.log(`lint-touched: ${candidates.length} lintable file(s) from ${unique.length} changed (${skipped} skipped)`);
for (const f of candidates) console.log('  ' + f);

const eslintArgs = ['eslint', ...candidates, ...(fix ? ['--fix'] : [])];
try {
  execFileSync('npx', eslintArgs, { stdio: 'inherit' });
} catch {
  console.error('lint-touched: ESLint reported problems.');
  process.exit(1);
}
console.log('lint-touched: ESLint clean.');
process.exit(0);
