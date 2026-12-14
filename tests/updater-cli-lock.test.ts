// Kepler, 2026-12-05: the defect was that the stale-lock fix lived in takeLock(),
// which the CLI never called -- the CLI wrote the lock inline with 'wx', which
// fails on file EXISTENCE rather than liveness. Every existing lock test drove
// lockIsHeld() or takeLock() directly, so the suite stayed green while the CLI
// was wedged.
//
// Getting this test to actually reach the lock took several wrong attempts,
// each rejected because it passed on the BROKEN code too:
//   1. dead health port      -> run aborted at the health check, before the lock
//   2. spawnSync + in-process server -> parent's event loop starved, fetch timed out
//   3. non-git root          -> run aborted at "not a git checkout", before the lock
//   4. dirty tree            -> run aborted at the dirty-tree gate, before the lock
// Only with a real, clean git checkout and an async child does execution arrive
// at the lock. A test that never reaches the code under test is not a test, and
// the way to know is to mutate the code and watch the test fail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = resolve(fileURLToPath(new URL('../server/updater-cli.ts', import.meta.url)));

function deadPid(): number {
  const r = spawnSync(process.execPath, ['-e', '']);
  assert.equal(r.status, 0);
  return r.pid as number;
}

/**
 * Env that makes any attempt to leave the machine fail immediately.
 *
 * Kepler, 2026-12-10: the previous version of this test let the run proceed to
 * prepareCandidate(), which does a real `git clone` of the pinned GitHub repo and
 * then `npm ci && npm test` on it -- so the suite re-ran itself, live, over the
 * network, recursively (observed: 10 node --test processes and climbing, and a
 * status.json reading {"phase":"testing","version":"0.1.8"}).
 *
 * The lock is taken BEFORE prepareCandidate, and `phase: "fetching"` is written
 * only after takeLock() succeeds. That makes "fetching" an exact witness that the
 * lock was taken, reachable without any network at all. This env then guarantees
 * that if a future change ever does reach the network here, it fails fast and
 * loudly instead of hanging: there is no test that needs the internet.
 */
function offlineEnv(): Record<string, string> {
  // git: no credentials prompt, no proxy, no lazy fetch, and a rewrite of the
  // pinned URL to a path that cannot exist, so a clone fails in milliseconds.
  const dead = 'file:///nonexistent/stagemind-offline-fixture.git';
  return {
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: 'true',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.${dead}.insteadOf`,
    GIT_CONFIG_VALUE_0: 'https://github.com/meistro57/StageMind.git',
    GIT_HTTP_LOW_SPEED_LIMIT: '1',
    GIT_HTTP_LOW_SPEED_TIME: '5',
    // If the candidate gate were ever reached, keep it trivial.
    npm_config_package_lock: 'false',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
  };
}

// Health endpoint the CLI accepts: idle, not presenting, nothing in flight.
async function withHealthServer<T>(fn: (port: number) => Promise<T>): Promise<T> {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, presenting: false, updatePhase: 'idle' }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  try {
    return await fn(port);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}

// A root the CLI will accept all the way to the lock: a real, CLEAN git checkout.
function makeRoot(lockPid: number, base: string): string {
  const root = join(base, 'stage-root');
  mkdirSync(join(root, 'queue'), { recursive: true });
  mkdirSync(join(root, 'releases'), { recursive: true });
  // The dirty-tree gate runs before the lock, so runtime dirs must be ignored.
  writeFileSync(join(root, '.gitignore'), 'queue/\nreleases/\ncurrent\n');
  const git = (args: string[]) => spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  assert.equal(spawnSync('git', ['init', '-q', root]).status, 0);
  git(['add', '.gitignore']);
  assert.equal(
    git(['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '-m', 'base']).status,
    0,
  );
  writeFileSync(
    join(root, 'queue', 'request.json'),
    JSON.stringify({ repo: 'https://github.com/meistro57/StageMind.git', ref: 'main' }),
  );
  writeFileSync(join(root, 'queue', 'update.lock'), String(lockPid));
  return root;
}

// Async spawn, NOT spawnSync: a synchronous child blocks this process's event
// loop, so the in-process health server could never answer the child's fetch and
// every run died at the health check.
//
// Kepler, 2026-12-10: two defects fixed here.
//  (1) The 90s watchdog was armed and never cleared. The child closed in ~1s but
//      the live timer held the event loop open, so the file took ~91s wall time
//      and the runner reported it as cancelled on machines that gave up sooner.
//      Cleared on close and on the fired path; a bite is an explicit error.
//  (2) A run that gets PAST the lock proceeds to prepareCandidate() -> a real
//      `git clone` of the pinned GitHub repo, then gateCandidate() -> `npm ci`
//      && `npm test` on it. That re-ran this very suite inside a test, live, over
//      the network, recursively. `offlineEnv` now points the pinned URL at a
//      local bare repo and keeps the candidate gate tiny, so the assertions are
//      unchanged but the test is deterministic and offline.
function runCli(root: string, port: number, extraEnv: Record<string, string> = {}) {
  return new Promise<{ code: number | null; out: string; timedOut: boolean }>((res, rej) => {
    const child = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', CLI, '--root', root], {
      env: {
        ...process.env,
        // server/updater-cli.ts:38 -- a full URL, not a base.
        STAGEMIND_HEALTH_URL: `http://127.0.0.1:${port}/healthz`,
        STAGEMIND_MIN_IDLE_SECONDS: '0',
        ...extraEnv,
      },
    });
    let out = '';
    let settled = false;
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));

    const watchdog = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      res({ code: null, out, timedOut: true });
    }, 60_000);

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      rej(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog); // the fix: no armed timer outlives the child
      res({ code, out, timedOut: false });
    });
  });
}

test('the CLI PROCEEDS past a stale (dead-PID) lock instead of wedging', async () => {
  await withHealthServer(async (port) => {
    const base = mkdtempSync(join(tmpdir(), 'sm-cli-lock-'));
    try {
      const root = makeRoot(deadPid(), base);
      const { out, timedOut } = await runCli(root, port, offlineEnv());
      // Bounded cleanup: the run must terminate by itself, not be killed here.
      assert.equal(timedOut, false, `the CLI must exit on its own; it was killed. Output:\n${out}`);

      let status = '{}';
      try {
        status = readFileSync(join(root, 'queue', 'status.json'), 'utf8');
      } catch {
        /* acceptable only if it never got past the lock -- asserted below */
      }
      const combined = `${status}\n${out}`;

      // THE ASSERTION: a dead owner must not produce the wedge message.
      assert.ok(
        !/Another update is already running/i.test(combined),
        `a dead owner must not wedge the CLI; got:\n${combined}`,
      );

      // And prove it got PAST the lock, not merely around it.
      //
      // Two durable witnesses, both written ONLY after takeLock() succeeds:
      //   - queue/audit.log gets "START <repo> <ref>" immediately after the lock
      //     is taken (before any fetch), and it is append-only, so a later
      //     failure cannot erase the evidence that the lock was acquired.
      //   - status.json reaches phase "fetching".
      // With takeLock() reverted to the old inline 'wx' write, the run wedges on
      // the dead owner's lock file: no START line, no fetching phase. That is
      // what makes this the real regression test for the 2026-12-05 defect.
      let audit = '';
      try {
        audit = readFileSync(join(root, 'queue', 'audit.log'), 'utf8');
      } catch {
        /* absence is the failure, asserted next */
      }
      assert.match(
        audit,
        /START https:\/\/github\.com\/meistro57\/StageMind\.git (main|v\d+\.\d+\.\d+)/,
        `expected a START line in the audit log, which is written only after the lock ` +
          `is taken; got audit:\n${audit || '(missing)'}\nstatus:\n${status}\noutput:\n${out}`,
      );
      // The run must also have got as far as trying the source, i.e. past the
      // lock but not silently stalling in it.
      assert.match(
        `${status}\n${out}`,
        /fetching|Fetching|Could not fetch/i,
        `expected the run to advance beyond the lock; got:\n${status}\n${out}`,
      );
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

// Kepler, 2026-12-05: this is a GUARD, not a regression test for the stale-lock
// defect. Proven by mutation: with the takeLock() call reverted to inline 'wx',
// this test still PASSES, because inline 'wx' also refuses a live-owner lock
// (EEXIST on the existing file). Both implementations produce the refusal it
// asserts, so it cannot discriminate between them. It earns its place by locking
// in that the concurrency guarantee still refuses a live owner, and would catch a
// future "fix" that started accepting one. Do not read it as proof of the
// stale-lock fix; only 'PROCEEDS past a stale lock' does that, via its second
// assertion that the run advanced past the lock.
test('the CLI REFUSES a lock held by a live process (GUARD: passes on broken code too)', async () => {
  await withHealthServer(async (port) => {
    const base = mkdtempSync(join(tmpdir(), 'sm-cli-lock-'));
    try {
      const root = makeRoot(process.pid, base);
      const { out } = await runCli(root, port, offlineEnv());
      let status = '{}';
      try {
        status = readFileSync(join(root, 'queue', 'status.json'), 'utf8');
      } catch {
        /* the refusal still writes status */
      }
      assert.ok(
        /Another update is already running/i.test(`${status}\n${out}`),
        `a live owner must stop a second run; got:\n${status}\n${out}`,
      );
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
