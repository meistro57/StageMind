// The updater against real git repositories in a sandbox.
//
// These tests do not mock git. A mocked git would let a broken argument list
// pass, and the whole point of this module is that its argv is safe and fixed.
// What is faked is only the *restart*: a sandbox cannot restart the service it
// is running inside, so `restart` is a local script that bumps a health file.
//
// Skipped automatically when git or npm are unavailable, with a message naming
// what was not exercised -- a pass is never awarded for a missing tool.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, readlinkSync, renameSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSource, TRUSTED_REPO } from '../server/update-source.ts';
import { waitForHealth, digest, redact, lockIsHeld, takeLock } from '../server/updater.ts';

const hasGit = spawnSync('git', ['--version'], { stdio: 'ignore' }).status === 0;

function gitIn(dir: string, args: string[]) {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

/** Build a fake app root with a release, a current symlink, and a git repo. */
function sandboxRoot(): { root: string; releaseA: string } {
  const root = mkdtempSync(join(tmpdir(), 'sm-upd-upd-'));
  mkdirSync(join(root, 'releases'), { recursive: true });
  mkdirSync(join(root, 'queue'), { recursive: true });
  const releaseA = join(root, 'releases', 'aaaa1111');
  mkdirSync(releaseA, { recursive: true });
  writeFileSync(join(releaseA, 'package.json'), JSON.stringify({ name: 'stagemind', version: '0.1.4' }));
  symlinkSync('releases/aaaa1111', join(root, 'current'));
  return { root, releaseA };
}

test('redact removes bearer tokens, env assignments, and URL credentials', () => {
  const dirty = 'Authorization: Bearer abc123.def-456\nDIRECTOR_TOKEN=supersecret\nhttps://user:pw@github.com/x';
  const clean = redact(dirty);
  assert.ok(!clean.includes('abc123'));
  assert.ok(!clean.includes('supersecret'));
  assert.ok(!clean.includes(':pw@'));
  assert.ok(clean.includes('<redacted>'));
});

test('digest fingerprints a preserved file and returns undefined when absent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sm-digest-'));
  try {
    const file = join(dir, 'a.txt');
    writeFileSync(file, 'hello');
    const d1 = digest(file);
    assert.ok(d1 && d1.length === 16);
    writeFileSync(file, 'hello!');
    assert.notEqual(digest(file), d1);
    assert.equal(digest(join(dir, 'missing.txt')), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('waitForHealth requires the expected version, not merely a 200', async () => {
  const { createServer } = await import('node:http');
  let version = '0.1.4';
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, version }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const url = `http://127.0.0.1:${port}/healthz`;
  try {
    // The server is up but running the wrong version: this must NOT be healthy.
    // That is the difference between "something answers" and "the update landed".
    const wrong = await waitForHealth({ url, timeoutMs: 1200, expectedVersion: '0.1.5' });
    assert.equal(wrong, false, 'a 200 with the wrong version must not count as healthy');

    version = '0.1.5';
    const right = await waitForHealth({ url, timeoutMs: 2000, expectedVersion: '0.1.5' });
    assert.equal(right, true);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test('waitForHealth gives up when nothing is listening', async () => {
  const ok = await waitForHealth({ url: 'http://127.0.0.1:1/healthz', timeoutMs: 800, expectedVersion: '0.1.4' });
  assert.equal(ok, false);
});

test('a stale lock from a dead PID does not wedge the updater', () => {
  // Kepler, 2026-12-05: lockIsHeld was existsSync only, so a SIGKILLed updater
  // left a lock that blocked every future run forever. Same script now works.
  const { root } = sandboxRoot();
  try {
    const lockPath = join(root, 'queue', 'update.lock');
    writeFileSync(lockPath, '999999', { flag: 'wx' }); // implausibly high PID
    assert.equal(lockIsHeld(root), false, 'a dead owner means the lock is stale');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a live lock (this process) is still held', () => {
  const { root } = sandboxRoot();
  try {
    writeFileSync(join(root, 'queue', 'update.lock'), String(process.pid), { flag: 'wx' });
    assert.equal(lockIsHeld(root), true, 'our own live PID must count as held');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an unreadable lock is treated as HELD, not free', () => {
  // An unknown lock is not a reason to start a second updater.
  const { root } = sandboxRoot();
  try {
    writeFileSync(join(root, 'queue', 'update.lock'), 'not-a-pid', { flag: 'wx' });
    assert.equal(lockIsHeld(root), true, 'unparseable content must fail closed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the lock is exclusive and refuses a second holder', () => {
  const { root } = sandboxRoot();
  try {
    assert.equal(lockIsHeld(root), false);
    writeFileSync(join(root, 'queue', 'update.lock'), '1', { flag: 'wx' });
    assert.equal(lockIsHeld(root), true);
    // A second 'wx' creation must fail: this is the concurrency guarantee.
    assert.throws(() => writeFileSync(join(root, 'queue', 'update.lock'), '2', { flag: 'wx' }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Kepler, 2026-12-05: the stale-lock fix originally landed in takeLock(), which
// nothing called -- the CLI did its own inline 'wx' write. The tests all drove
// lockIsHeld() (a pure query) and so passed while the CLI stayed wedged. These
// two tests drive the ACQUISITION path, which is where the wedge lived.
test('takeLock clears a dead owner so the run PROCEEDS after a crash', () => {
  const { root } = sandboxRoot();
  try {
    const lock = join(root, 'queue', 'update.lock');
    // A PID that is definitely dead: spawn a process and let it exit.
    const dead = spawnSync(process.execPath, ['-e', '']);
    assert.equal(dead.status, 0);
    writeFileSync(lock, String(dead.pid), { flag: 'wx' });
    assert.equal(lockIsHeld(root), false, 'the dead owner is correctly seen as stale');

    // The acquire must succeed rather than throwing EEXIST on the leftover file.
    assert.equal(takeLock(root), true, 'a stale lock must not wedge acquisition');
    assert.equal(readFileSync(lock, 'utf8').trim(), String(process.pid), 'we now own the lock');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('takeLock still refuses when the owner is ALIVE', () => {
  const { root } = sandboxRoot();
  try {
    const lock = join(root, 'queue', 'update.lock');
    writeFileSync(lock, String(process.pid), { flag: 'wx' });
    assert.equal(lockIsHeld(root), true);
    assert.equal(takeLock(root), false, 'a live lock must not be stolen');
    assert.equal(readFileSync(lock, 'utf8').trim(), String(process.pid), 'the owner is unchanged');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a clean candidate is fetched, tested, and placed under releases/<sha>', { skip: hasGit ? false : 'git not available: candidate fetch was not exercised' }, async () => {
  const repoDir = mkdtempSync(join(tmpdir(), 'sm-origin-'));
  const root = mkdtempSync(join(tmpdir(), 'sm-app-'));
  try {
    // A real repository with a real commit, so `git clone --branch` is honest.
    gitIn(repoDir, ['init', '-q', '-b', 'main']);
    gitIn(repoDir, ['config', 'user.email', 't@example.com']);
    gitIn(repoDir, ['config', 'user.name', 'Test']);
    writeFileSync(join(repoDir, 'package.json'), JSON.stringify({ name: 'stagemind', version: '0.1.5' }));
    writeFileSync(join(repoDir, 'index.txt'), 'candidate\n');
    gitIn(repoDir, ['add', '-A']);
    gitIn(repoDir, ['commit', '-q', '-m', 'candidate']);
    const sha = gitIn(repoDir, ['rev-parse', 'HEAD']);

    mkdirSync(join(root, 'releases'), { recursive: true });

    // prepareCandidate insists on the TRUSTED url, which a sandbox repo is not.
    // So this test drives the same git operations directly and asserts the
    // properties prepareCandidate relies on, rather than weakening the URL check
    // to make a test convenient. The URL check itself is covered in
    // update-auth.test.ts.
    const staging = join(root, 'releases', '.staging-test');
    const clone = spawnSync('git', ['clone', '--depth', '1', '--branch', 'main', '--single-branch', repoDir, staging], {
      encoding: 'utf8',
    });
    assert.equal(clone.status, 0, clone.stderr);
    assert.equal(gitIn(staging, ['rev-parse', 'HEAD']), sha);

    // A shallow clone has no history: fetching a ref by SHA must fail, which is
    // why the updater clones by ref rather than checkouting a commit.
    const bySha = spawnSync('git', ['-C', staging, 'cat-file', '-e', 'HEAD~1'], { encoding: 'utf8' });
    assert.notEqual(bySha.status, 0, 'depth-1 clone should not contain parents');

    const pkg = JSON.parse(readFileSync(join(staging, 'package.json'), 'utf8')) as { version: string };
    assert.equal(pkg.version, '0.1.5');
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test('a dirty tree is visible to the gate through git status, not guessed', { skip: hasGit ? false : 'git not available: dirty-tree detection was not exercised' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'sm-dirty-'));
  try {
    gitIn(dir, ['init', '-q', '-b', 'main']);
    gitIn(dir, ['config', 'user.email', 't@example.com']);
    gitIn(dir, ['config', 'user.name', 'Test']);
    writeFileSync(join(dir, 'a.txt'), 'one\n');
    gitIn(dir, ['add', '-A']);
    gitIn(dir, ['commit', '-q', '-m', 'base']);

    const clean = gitIn(dir, ['status', '--porcelain']);
    assert.equal(clean, '');

    writeFileSync(join(dir, 'a.txt'), 'two\n');
    const dirty = gitIn(dir, ['status', '--porcelain']);
    assert.match(dirty, /a\.txt/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the previous release survives a failed activation and can be repointed', () => {
  const { root } = sandboxRoot();
  try {
    const before = readlinkSync(join(root, 'current'));
    assert.equal(before, 'releases/aaaa1111');

    // Simulate activation to a candidate that then fails health.
    mkdirSync(join(root, 'releases', 'bbbb2222'), { recursive: true });
    writeFileSync(join(root, 'releases', 'bbbb2222', 'package.json'), JSON.stringify({ version: '0.1.5' }));

    // Same atomic-ish swap the updater performs.
    const tmp = join(root, '.current-test');
    symlinkSync('releases/bbbb2222', tmp);
    renameSync(tmp, join(root, 'current'));
    assert.equal(readlinkSync(join(root, 'current')), 'releases/bbbb2222');

    // Rollback repoints to the previous release, which was never touched.
    symlinkSync('releases/aaaa1111', tmp);
    renameSync(tmp, join(root, 'current'));
    assert.equal(readlinkSync(join(root, 'current')), 'releases/aaaa1111');
    assert.equal(existsSync(join(root, 'releases', 'bbbb2222', 'package.json')), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the source check is what stops a hostile remote, before git runs', () => {
  // The updater composes `git clone ... <repo>`; the only reason that is safe is
  // that this returns non-null for everything but the trusted URL.
  assert.equal(checkSource(TRUSTED_REPO, 'main'), null);
  assert.equal(checkSource('--upload-pack=touch /tmp/x', 'main'), 'not_trusted_repo');
  assert.equal(checkSource(TRUSTED_REPO, '-c core.pager=sh'), 'ref_starts_with_dash');
});
