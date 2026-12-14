// DISCIPLINE TEST: a locked run must not touch the network at all.
// Existence of this property is what updater-cli.ts:106 provides; it is
// invisible to every existing test because they all reach the lock through it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { offlineGitEnv } from './helpers/offline-git.ts';

const CLI = resolve(import.meta.dirname, '../server/updater-cli.ts');

function makeRoot(lockPid: number): string {
  const root = mkdtempSync(join(tmpdir(), 'sm-lockorder-'));
  mkdirSync(join(root, 'queue'), { recursive: true });
  mkdirSync(join(root, 'releases'), { recursive: true });
  writeFileSync(join(root, '.gitignore'), 'queue/\nreleases/\ncurrent\n');
  spawnSync('git', ['init', '-q', root]);
  spawnSync('git', ['-C', root, 'add', '.gitignore']);
  spawnSync('git', ['-C', root, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t',
    'commit', '-q', '-m', 'base']);
  writeFileSync(join(root, 'queue', 'request.json'), JSON.stringify({
    repo: 'https://github.com/meistro57/StageMind.git', ref: 'v0.1.5', requestedAt: Date.now(),
  }));
  writeFileSync(join(root, 'queue', 'update.lock'), JSON.stringify({ pid: lockPid, startedAt: Date.now() }));
  return root;
}

/**
 * Run the CLI and settle when it closes.
 *
 * Kepler, 2026-12-10: the watchdog below used to be armed and never cleared.
 * The promise settled in milliseconds, but the live timer kept the event loop
 * open, so the process sat idle until it fired -- 60s of dead wall time per
 * test, which the runner reports as "cancelled" on slower machines. The handle
 * is now kept and cleared on close AND on the fired path, and a watchdog bite
 * is an explicit error rather than a silent null exit code.
 */
function runCli(root: string, url: string, extraEnv: Record<string, string> = {}): Promise<{ code: number | null; out: string }> {
  return new Promise((res, rej) => {
    const child = spawn(process.execPath,
      ['--experimental-strip-types', '--no-warnings', CLI, '--root', root],
      {
        env: {
          ...process.env,
          STAGEMIND_HEALTH_URL: url,
          STAGEMIND_MIN_IDLE_SECONDS: '0',
          ...extraEnv,
        },
      });
    let out = '';
    let settled = false;
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));

    const finish = (settle: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      settle();
    };

    const watchdog = setTimeout(() => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      child.kill('SIGKILL');
      rej(new Error(`CLI did not exit within 60s; killed. Output so far:\n${out}`));
    }, 60_000);

    child.on('error', (err) => finish(() => rej(err)));
    child.on('close', (code) => finish(() => res({ code, out })));
  });
}

test('a run that finds a live lock must not open the health connection at all', async () => {
  let connections = 0;
  const srv = createServer((_q, s) => {
    s.writeHead(200, { 'content-type': 'application/json' });
    s.end(JSON.stringify({ updatePhase: 'idle' }));
  });
  // Count TCP connections, not completed requests: an aborted or failed request
  // still proves the network was touched, which is the thing being denied.
  srv.on('connection', () => { connections++; });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as { port: number }).port;

  const root = makeRoot(process.pid); // a live pid: this test process
  try {
    await runCli(root, `http://127.0.0.1:${port}/healthz`, offlineGitEnv());
    // The property. Not "failed fast", not "said the right words":
    // the locked run must not have reached the network.
    assert.equal(connections, 0,
      `a locked run opened ${connections} connection(s) to the health port; ` +
      'updater-cli.ts must refuse on the lock before it fetches health');
    // And it says why, so a reader is not left guessing.
    let status = '';
    try { status = readFileSync(join(root, 'queue', 'status.json'), 'utf8'); } catch { /* none */ }
    assert.match(status, /Another update is already running/i);
  } finally {
    srv.close();
    rmSync(root, { recursive: true, force: true });
  }
});
