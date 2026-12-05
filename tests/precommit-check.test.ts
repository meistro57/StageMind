// Regression test for scripts/precommit-check.mjs.
//
// The script exists because of contaminated commit 945cf26: `git add -A` swept
// an unauthored lane into a host-guard commit. If this check ever stops
// refusing that shape, the guard is decorative and nobody will notice —
// which is exactly how the original incident survived a green test run.
//
// Each case builds a throwaway git repo, stages a chosen set, and asserts the
// script's exit code. Asserting on exit code (not stdout text) keeps the test
// from breaking on wording changes while still pinning the decision.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const scriptSrc = join(here, '..', 'scripts', 'precommit-check.mjs');

function makeRepo(): { dir: string; git: (...a: string[]) => string } {
  const dir = mkdtempSync(join(tmpdir(), 'pc-check-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'test');
  for (const p of ['server', 'client', 'tests', 'docs', 'scripts']) {
    mkdirSync(join(dir, p), { recursive: true });
  }
  for (const f of ['server/http.ts', 'server/remote.ts', 'server/pairing.ts',
                   'tests/stage-http.test.ts', 'README.md']) {
    writeFileSync(join(dir, f), 'seed\n');
  }
  copyFileSync(scriptSrc, join(dir, 'scripts', 'precommit-check.mjs'));
  git('add', '-A');
  git('commit', '-q', '-m', 'seed');
  return { dir, git };
}

function runCheck(dir: string, messageFile: string | null): number {
  const args = ['scripts/precommit-check.mjs'];
  if (messageFile) args.push('--commit-message-file', messageFile);
  try {
    execFileSync('node', args, { cwd: dir, encoding: 'utf8' });
    return 0;
  } catch (e) {
    const status = (e as { status?: number | null }).status;
    return status ?? 1;
  }
}

function stage(dir: string, paths: string[], contents?: string) {
  for (const p of paths) writeFileSync(join(dir, p), contents ?? (p + '\n'));
}

test('REFUSES the exact 945cf26 shape: remote lane + host-guard lane, undeclared', () => {
  const { dir, git } = makeRepo();
  try {
    stage(dir, ['server/http.ts', 'server/remote.ts']);
    git('add', 'server/http.ts', 'server/remote.ts');
    assert.equal(runCheck(dir, null), 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('ACCEPTS the same shape when the message names both lanes and declares "lanes:"', () => {
  const { dir, git } = makeRepo();
  try {
    stage(dir, ['server/http.ts', 'server/remote.ts']);
    git('add', 'server/http.ts', 'server/remote.ts');
    const msg = join(dir, 'msg.txt');
    writeFileSync(msg, 'join remote and host-guard deliberately\n\nlanes: remote, host-guard\n');
    assert.equal(runCheck(dir, msg), 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('REFUSES when the message names both lanes but omits the "lanes:" declaration', () => {
  const { dir, git } = makeRepo();
  try {
    stage(dir, ['server/http.ts', 'server/remote.ts']);
    git('add', 'server/http.ts', 'server/remote.ts');
    const msg = join(dir, 'msg.txt');
    writeFileSync(msg, 'join remote and host-guard\n');
    assert.equal(runCheck(dir, msg), 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('ACCEPTS a single-lane commit', () => {
  const { dir, git } = makeRepo();
  try {
    stage(dir, ['server/http.ts']);
    git('add', 'server/http.ts');
    assert.equal(runCheck(dir, null), 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('REFUSES an empty staging set', () => {
  const { dir } = makeRepo();
  try {
    assert.equal(runCheck(dir, null), 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('ACCEPTS a docs-only change', () => {
  const { dir, git } = makeRepo();
  try {
    writeFileSync(join(dir, 'README.md'), 'changed\n');
    git('add', 'README.md');
    assert.equal(runCheck(dir, null), 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- Kepler's bypasses (PR #2 review, Finding 1b) -------------------------
// A substring match accepted the NEGATION of the requirement, which is close
// to the real incident: 945cf26's message honestly described what its author
// thought they were committing. These pin the parse-and-compare fix.

test('REFUSES when the message negates the requirement ("not host-guard", "lanes: nope")', () => {
  const { dir, git } = makeRepo();
  try {
    stage(dir, ['server/http.ts', 'server/remote.ts']);
    git('add', 'server/http.ts', 'server/remote.ts');
    const msg = join(dir, 'msg.txt');
    writeFileSync(msg, 'Do not make this a remote change; this is definitely not host-guard either. lanes: nope\n');
    assert.equal(runCheck(dir, msg), 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('REFUSES a lanes: marker that is not a real declaration line', () => {
  const { dir, git } = makeRepo();
  try {
    stage(dir, ['server/http.ts', 'server/remote.ts']);
    git('add', 'server/http.ts', 'server/remote.ts');
    const msg = join(dir, 'msg.txt');
    writeFileSync(msg, 'unrelated remote and host-guard words / notlanes:thing\n');
    assert.equal(runCheck(dir, msg), 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('REFUSES when the declared set is a superset or subset of the staged lanes', () => {
  for (const declared of ['remote, host-guard, stage', 'remote']) {
    const { dir, git } = makeRepo();
    try {
      stage(dir, ['server/http.ts', 'server/remote.ts']);
      git('add', 'server/http.ts', 'server/remote.ts');
      const msg = join(dir, 'msg.txt');
      writeFileSync(msg, `lenient declaration\n\nlanes: ${declared}\n`);
      assert.equal(runCheck(dir, msg), 1, `should refuse lanes: ${declared}`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

// --- Kepler's Finding 3: unclaimed paths were excluded, not flagged -------

test('REFUSES an unclaimed path under a code root, even beside a listed lane', () => {
  const { dir, git } = makeRepo();
  try {
    writeFileSync(join(dir, 'server', 'newfeature.ts'), 'swept in\n');
    stage(dir, ['server/http.ts']);
    git('add', 'server/http.ts', 'server/newfeature.ts');
    assert.equal(runCheck(dir, null), 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('REFUSES an unclaimed path in tests/', () => {
  // tests/ has no lane prefix, so a new file there is genuinely unclaimed.
  const { dir, git } = makeRepo();
  try {
    writeFileSync(join(dir, 'tests/mystery.test.ts'), 'x\n');
    stage(dir, ['server/http.ts']);
    git('add', 'server/http.ts', 'tests/mystery.test.ts');
    assert.equal(runCheck(dir, null), 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('client/ paths are CLAIMED by the remote lane, alone and when nested', () => {
  // Kepler's correction: client/ is a prefix of the remote lane, so it has no
  // unclaimable paths and receives NONE of the fail-closed protection. The
  // previous version of this test staged client/ beside server/http.ts and
  // passed only because that spanned two lanes -- it would have passed even if
  // client/ paths were silently accepted. This asserts the real behaviour so
  // the limitation is pinned rather than implied away.
  for (const p of ['client/newthing.js', 'client/sub/deep.js', 'client/.hidden']) {
    const { dir, git } = makeRepo();
    try {
      mkdirSync(join(dir, dirname(p)), { recursive: true });
      writeFileSync(join(dir, p), 'x\n');
      git('add', p);
      assert.equal(runCheck(dir, null), 0, `${p} should pass alone as remote lane`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});
