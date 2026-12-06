// DISCIPLINE TEST: a locked run must not touch the network at all.
// Existence of this property is what updater-cli.ts:106 provides; it is
// invisible to every existing test because they all reach the lock through it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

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

function runCli(root: string, url: string): Promise<{ code: number | null; out: string }> {
  return new Promise((res) => {
    const child = spawn(process.execPath,
      ['--experimental-strip-types', '--no-warnings', CLI, '--root', root],
      { env: { ...process.env, STAGEMIND_HEALTH_URL: url, STAGEMIND_MIN_IDLE_SECONDS: '0' } });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => res({ code, out }));
    setTimeout(() => child.kill('SIGKILL'), 60_000);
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
    await runCli(root, `http://127.0.0.1:${port}/healthz`);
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
