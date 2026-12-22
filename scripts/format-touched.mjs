#!/usr/bin/env node
// Prettier check or write for files touched by the working tree (issue #60 item 2).
//
// Usage:
//   node scripts/format-touched.mjs            # check only (exit 1 on drift)
//   node scripts/format-touched.mjs --write    # rewrite touched files
//   node scripts/format-touched.mjs --staged   # staged set only
//   node scripts/format-touched.mjs --base HEAD~1

import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';

const args = process.argv.slice(2);
const write = args.includes('--write');
const staged = args.includes('--staged');
const baseFlag = args.indexOf('--base');
const base = baseFlag !== -1 ? args[baseFlag + 1] : 'origin/main';

const FORMATTABLE = /\.(ts|tsx|js|mjs|cjs|json|md|yml|yaml)$/;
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
  console.error('format-touched: cannot read git state:', e.message);
  process.exit(2);
}

const unique = [...new Set(files.map((f) => f.trim()).filter(Boolean))];
const candidates = unique.filter(
  (f) => FORMATTABLE.test(f) && !EXCLUDED.some((re) => re.test(f)) && existsSync(f) && statSync(f).isFile(),
);
const skipped = unique.length - candidates.length;

if (candidates.length === 0) {
  console.log(`format-touched: ${unique.length} changed file(s), 0 formattable, ${skipped} skipped.`);
  process.exit(0);
}

console.log(
  `format-touched: ${candidates.length} formattable file(s) from ${unique.length} changed (${skipped} skipped)`,
);
for (const f of candidates) console.log('  ' + f);

const prettierArgs = ['prettier', ...(write ? ['--write'] : ['--check']), ...candidates];
try {
  execFileSync('npx', prettierArgs, { stdio: 'inherit' });
} catch {
  console.error(write ? 'format-touched: Prettier failed.' : 'format-touched: formatting drift; run with --write.');
  process.exit(1);
}
console.log(write ? 'format-touched: formatting written.' : 'format-touched: formatting clean.');
process.exit(0);
