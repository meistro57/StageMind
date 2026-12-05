#!/usr/bin/env node
// Pre-commit staging check for StageMind.
//
// Born from the 2026-12-05 incident: `git add -A` in a shared checkout swept
// unauthored lane files into a host-guard commit (see tag bad-add-A-contaminated).
//
// Usage:  node scripts/precommit-check.mjs [--commit-message-file <path>]
// Exit 0 = staging set looks consistent with a single-lane commit.
// Exit 1 = refuse; print why.
//
// This inspects the STAGED set only. It cannot see intent.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const msgFlag = args.indexOf('--commit-message-file');
const messagePath = msgFlag !== -1 ? args[msgFlag + 1] : null;
const message = messagePath ? readFileSync(messagePath, 'utf8') : '';

const git = (...a) => execFileSync('git', a, { encoding: 'utf8' });

let stagedRaw;
try {
  stagedRaw = git('diff', '--cached', '--name-only', '--diff-filter=ACMR');
} catch (e) {
  console.error('precommit-check: cannot run git diff --cached:', e.message);
  process.exit(1);
}
const staged = stagedRaw.split('\n').map((s) => s.trim()).filter(Boolean);

if (staged.length === 0) {
  console.error('precommit-check: nothing is staged. Refusing an empty commit.');
  process.exit(1);
}

// Lanes are path prefixes that belong to a distinct stream of work.
// A commit touching more than one lane is legal, but the message must say so.
const LANES = {
  'remote': [
    'client/',
    'server/pairing.ts',
    'server/remote.ts',
    'tests/remote.test.ts',
  ],
  'host-guard': [
    'server/http.ts',
    'tests/stage-http.test.ts',
  ],
  'stage': [
    'server/stage.ts',
    'tests/stage.test.ts',
  ],
  'docs': ['docs/', 'README.md'],
};

const laneOf = (p) => {
  for (const [lane, prefixes] of Object.entries(LANES)) {
    if (prefixes.some((pre) => p === pre || p.startsWith(pre))) return lane;
  }
  return null;
};

const touched = new Map(); // lane -> [paths]
for (const p of staged) {
  const lane = laneOf(p);
  if (!lane) continue;
  if (!touched.has(lane)) touched.set(lane, []);
  touched.get(lane).push(p);
}

const codeLanes = [...touched.keys()].filter((l) => l !== 'docs');
const problems = [];

// Rule: two distinct code lanes in one commit is the incident shape.
// It is allowed only when the message names both, which is hard to do by
// accident and impossible to do while unaware.
if (codeLanes.length > 1) {
  const unnamed = codeLanes.filter((l) => !message.toLowerCase().includes(l));
  if (unnamed.length > 0) {
    problems.push(
      `staged set spans multiple code lanes (${codeLanes.join(', ')}); ` +
      `commit message does not name: ${unnamed.join(', ')}`
    );
    for (const l of codeLanes) {
      problems.push(`  [${l}] ${touched.get(l).join(', ')}`);
    }
  }
}

// Rule: the remote lane and the host-guard lane together is exactly 945cf26.
// A deliberate joint commit is possible, but it must declare BOTH lanes by
// name AND say why, in a line containing 'lanes:'. Without that the check
// refuses, because this pairing has never been accidental-and-fine.
if (touched.has('remote') && touched.has('host-guard')) {
  const declared =
    message.toLowerCase().includes('host-guard') &&
    message.toLowerCase().includes('remote') &&
    /lanes:/i.test(message);
  if (!declared) {
    problems.push(
      'staged set contains BOTH the remote lane and the host-guard lane. ' +
      'This is the exact shape of contaminated commit 945cf26. ' +
      'Stage one lane, commit it, then stage the other. ' +
      'If intentional, the message must name both lanes and include a "lanes:" line.'
    );
  }
}

if (problems.length > 0) {
  console.error('precommit-check: REFUSING to commit.');
  for (const p of problems) console.error(' - ' + p);
  console.error('\nSee docs/ENGINEERING-RULES.md. Check `git diff --cached --stat`.');
  process.exit(1);
}

console.log(
  `precommit-check: ok — ${staged.length} file(s) staged` +
  (codeLanes.length ? `, lane(s): ${codeLanes.join(', ')}` : '')
);
process.exit(0);
