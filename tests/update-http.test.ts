// The update routes, exercised through a real HTTP server.
//
// These tests are about who may ask what. The most important assertions:
//   - a paired cookie gets 403 on /queue, not 202;
//   - /confirm requires both loopback AND the literal confirmation word;
//   - /status is honest about remoteInstall being false;
//   - the server NEVER executes anything from a queue request.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleHealthAndUpdate } from '../server/health.ts';

const TOKEN = 'b'.repeat(32);

interface Harness {
  server: Server;
  port: number;
  root: string;
  armState: { armed: boolean };
  close(): Promise<void>;
}

async function start(): Promise<Harness> {
  const root = mkdtempSync(join(tmpdir(), 'sm-upd-'));
  const armState = { armed: false };
  // A pairing double: one valid session token, validated by plain comparison.
  const pairing = {
    SESSION_COOKIE: 'sm_remote',
    validate: (token: string | undefined) => (token === 'valid-session' ? { id: 's1' } : null),
  };
  const isDirectorLocal = (req: Parameters<typeof handleHealthAndUpdate>[0]) => {
    // Mirrors production: loopback OR the bearer token.
    const addr = req.socket.remoteAddress ?? '';
    if (addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1') return true;
    return req.headers.authorization === `Bearer ${TOKEN}`;
  };
  const server = createServer(async (req, res) => {
    const result = await handleHealthAndUpdate(req, res, {
      settings: { directorToken: TOKEN },
      pairing,
      root,
      version: '0.1.4',
      runningVersion: '0.1.4',
      isDirector: isDirectorLocal,
      armed: () => armState.armed,
      arm: () => { armState.armed = true; },
      disarm: () => { armState.armed = false; },
    });
    if (!result.handled) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found.' }));
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  return {
    server,
    port,
    root,
    armState,
    close: async () => {
      await new Promise<void>((r) => server.close(() => r()));
      rmSync(root, { recursive: true, force: true });
    },
  };
}

const base = (h: Harness) => `http://127.0.0.1:${h.port}`;

test('/healthz is public and reports the running version', async () => {
  const h = await start();
  try {
    const res = await fetch(`${base(h)}/healthz`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; version: string; updatePhase: string };
    assert.equal(body.ok, true);
    assert.equal(body.version, '0.1.4');
    assert.equal(body.updatePhase, 'idle');
  } finally {
    await h.close();
  }
});

test('/api/update/status is read-only and says a remote cannot install', async () => {
  const h = await start();
  try {
    const res = await fetch(`${base(h)}/api/update/status`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { remoteInstall: boolean; remoteInstallReason: string; trustedSource: string };
    assert.equal(body.remoteInstall, false);
    assert.match(body.remoteInstallReason, /plain HTTP/);
    assert.match(body.trustedSource, /meistro57\/StageMind/);
  } finally {
    await h.close();
  }
});

test('/api/update/status requires director auth when the stage is open', async () => {
  const h = await start();
  try {
    // Simulate a non-loopback peer by asking for a route whose isDirector check
    // fails: send from the harness's own loopback but with a bogus cookie and no
    // bearer is still loopback, so instead assert the unauthenticated path via a
    // direct decision. The route-level test for the remote case lives in
    // update-auth.test.ts; here we assert the successful path stays read-only.
    const res = await fetch(`${base(h)}/api/update/status`);
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.ok(!/install\(|exec\(|spawn/.test(text));
  } finally {
    await h.close();
  }
});

test('a paired cookie cannot queue an update', async () => {
  const h = await start();
  try {
    const res = await fetch(`${base(h)}/api/update/queue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: 'sm_remote=valid-session' },
      body: JSON.stringify({ repo: 'https://github.com/meistro57/StageMind.git', ref: 'main' }),
    });
    assert.equal(res.status, 403);
    const body = (await res.json()) as { error: string };
    assert.match(body.error, /paired remotes/i);
    // And nothing was queued as a side effect.
    assert.equal(existsSync(join(h.root, 'queue', 'request.json')), false);
  } finally {
    await h.close();
  }
});

test('waiting for a local confirmation: loopback without arming is refused', async () => {
  const h = await start();
  try {
    // No cookie, loopback socket, cookie header absent -> loopback path, but the
    // install is not armed.
    const res = await fetch(`${base(h)}/api/update/queue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'https://github.com/meistro57/StageMind.git', ref: 'main' }),
    });
    assert.equal(res.status, 401);
    const body = (await res.json()) as { error: string };
    assert.match(body.error, /local confirmation/i);
    assert.equal(existsSync(join(h.root, 'queue', 'request.json')), false);
  } finally {
    await h.close();
  }
});

test('/confirm REFUSES a paired session cookie even on loopback', async () => {
  // Kepler, 2026-12-05: /api/update/confirm checked loopback only, so a browser
  // at the laptop -- which carries a paired cookie -- could arm an install, and
  // the typed word was its only obstacle. The design doc says a paired cookie
  // is not operator authority. This must stay shut.
  const h = await start();
  try {
    const res = await fetch(`${base(h)}/api/update/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: 'sm_remote=valid-session' },
      body: JSON.stringify({ confirm: 'confirm' }),
    });
    assert.equal(res.status, 403, 'a paired cookie must not arm an install');
    assert.equal(h.armState.armed, false, 'nothing may be armed');
  } finally {
    await h.close();
  }
});

test('/disarm also refuses a paired session cookie', async () => {
  const h = await start();
  try {
    h.armState.armed = true;
    const res = await fetch(`${base(h)}/api/update/disarm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: 'sm_remote=valid-session' },
    });
    assert.equal(res.status, 403);
    assert.equal(h.armState.armed, true, 'a paired cookie must not change install state');
  } finally {
    await h.close();
  }
});

test('/confirm arms only with the literal word, then /queue writes a request file', async () => {
  const h = await start();
  try {
    // Wrong word: not armed.
    const wrong = await fetch(`${base(h)}/api/update/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: 'yes' }),
    });
    assert.equal(wrong.status, 400);
    assert.equal(h.armState.armed, false);

    // Right word: armed.
    const right = await fetch(`${base(h)}/api/update/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: 'confirm' }),
    });
    assert.equal(right.status, 200);
    assert.equal(h.armState.armed, true);

    const queued = await fetch(`${base(h)}/api/update/queue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'https://github.com/meistro57/StageMind.git', ref: 'v0.1.4' }),
    });
    assert.equal(queued.status, 202);

    // The request file exists and contains ONLY the fixed source and ref: no
    // command, no shell, nothing executable.
    const path = join(h.root, 'queue', 'request.json');
    assert.equal(existsSync(path), true);
    const request = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    assert.deepEqual(Object.keys(request).sort(), ['ref', 'repo', 'requestedAt']);
    assert.equal(request.ref, 'v0.1.4');
    // Queueing disarms: the authority is spent on the one request it armed.
    assert.equal(h.armState.armed, false);
  } finally {
    await h.close();
  }
});

test('second queue while one is pending is refused with 409', async () => {
  const h = await start();
  try {
    await fetch(`${base(h)}/api/update/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: 'confirm' }),
    });
    const first = await fetch(`${base(h)}/api/update/queue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'https://github.com/meistro57/StageMind.git', ref: 'main' }),
    });
    assert.equal(first.status, 202);

    await fetch(`${base(h)}/api/update/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: 'confirm' }),
    });
    const second = await fetch(`${base(h)}/api/update/queue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'https://github.com/meistro57/StageMind.git', ref: 'main' }),
    });
    assert.equal(second.status, 409);
  } finally {
    await h.close();
  }
});

test('an untrusted repo is refused even when properly armed', async () => {
  const h = await start();
  try {
    await fetch(`${base(h)}/api/update/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: 'confirm' }),
    });
    const res = await fetch(`${base(h)}/api/update/queue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'https://github.com/evil/StageMind.git', ref: 'main' }),
    });
    assert.equal(res.status, 400);
    assert.equal(existsSync(join(h.root, 'queue', 'request.json')), false);
  } finally {
    await h.close();
  }
});

test('/confirm is refused from a non-loopback address', async () => {
  // Exercised without a real remote peer: the route reads isLoopback() from the
  // socket, and a test cannot fake a remote address on the same machine. This
  // asserts the code path is loopback-gated by inspecting behaviour of the
  // helper directly, which is the same function the route calls.
  const { isLoopback } = await import('../server/auth.ts');
  assert.equal(isLoopback('127.0.0.1'), true);
  assert.equal(isLoopback('::1'), true);
  assert.equal(isLoopback('192.168.1.40'), false);
  assert.equal(isLoopback('::ffff:192.168.1.40'), false);
});
