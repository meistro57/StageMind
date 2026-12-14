import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { settingsFromEnv } from '../server/config.ts';
import { createHandler } from '../server/http.ts';
import { createBus } from '../server/events.ts';
import { createStage, createMusicHolder, handleStageRoute, loadDeck } from '../server/stage-http.ts';
import { createPairing } from '../server/pairing.ts';
import { handleRemoteRoute } from '../server/remote.ts';
import { resolve, join } from 'node:path';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { lanIPv4 } from './helpers/lan.ts';

const root = fileURLToPath(new URL('../', import.meta.url));

function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const probe = createServer();
    probe.listen(0, '127.0.0.1', () => {
      const p = (probe.address() as { port: number }).port;
      probe.close(() => ok(p));
    });
    probe.on('error', fail);
  });
}
const deck = await loadDeck(resolve(root, 'client/deck.json'));

async function start(overrides: Record<string, string> = {}, narrationDir?: string) {
  // settings.port is the port the host guard validates against, so the server
  // must bind the SAME port. Binding 0 and validating against 3034 was the
  // harness bug that made every LAN request look like a forged Host.
  const port = await freePort();
  const settings = settingsFromEnv({
    PORT: String(port),
    HOST: '0.0.0.0',
    DIRECTOR_TOKEN: 'c'.repeat(24),
    ...overrides,
  } as NodeJS.ProcessEnv);
  const bus = createBus();
  const stage = createStage({ settings, bus, deck });
  // The bed is per-process state living beside the stage, exactly as in
  // server/index.ts. The harness must pass it the same way or it would be
  // testing a server shape production never runs.
  const music = createMusicHolder(bus);
  const pairing = createPairing();
  const handler = createHandler({
    settings,
    createSession: async () => ({ id: 'sess_x', sdp: 'v=0\r\nanswer' }),
    hangupSession: async () => {},
    stage: async (req, res) => {
      const remote = await handleRemoteRoute(req, res, { stage, bus, settings, pairing, music, narrationDir });
      if (remote.handled) return remote;
      return handleStageRoute(req, res, { stage, bus, settings, music, ...(narrationDir ? { narrationDir } : {}) });
    },
  });
  const server = createServer(handler);
  // Bind the LAN address so test traffic genuinely arrives from off-loopback.
  // Testing the remote over 127.0.0.1 proved nothing: loopback is trusted as a
  // director by design, so every "must be refused" case silently passed as 200.
  await new Promise<void>((ok) => server.listen(port, '0.0.0.0', () => ok()));
  return {
    port,
    stage,
    pairing,
    settings,
    close: () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections?.();
        setTimeout(done, 500).unref();
      }),
  };
}

/** Raw socket: fetch() silently discards a custom Host header. */
function raw(
  port: number,
  host: string,
  path: string,
  opts: { method?: string; origin?: string; body?: unknown; token?: string; cookie?: string } = {},
): Promise<{ status: number; headers: string; body: string }> {
  const { method = 'GET', origin, body, token, cookie } = opts;
  let head = `${method} ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n`;
  if (origin) head += `Origin: ${origin}\r\n`;
  if (token) head += `Authorization: Bearer ${token}\r\n`;
  if (cookie) head += `Cookie: ${cookie}\r\n`;
  const payload = body === undefined ? '' : JSON.stringify(body);
  if (body !== undefined) head += `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(payload)}\r\n`;
  head += '\r\n' + payload;
  return new Promise((ok, fail) => {
    const sock = connect({ port, host: LAN_IP }, () => sock.write(head));
    let buf = '';
    let settled = false;
    const finish = () => {
      if (settled) return;
      const m = /^HTTP\/1\.1 (\d{3})/.exec(buf);
      if (!m) return; // nothing usable yet; let the hard timer report it
      settled = true;
      clearTimeout(hard);
      sock.destroy();
      const split = buf.indexOf('\r\n\r\n');
      ok({ status: Number(m[1]), headers: buf.slice(0, split), body: buf.slice(split + 4) });
    };
    // Not unref'd: a request that never answers must FAIL the test, not quietly
    // leave the process waiting until the test runner's own timeout fires.
    const hard = setTimeout(() => {
      if (settled) return;
      settled = true;
      sock.destroy();
      fail(new Error(`request hung: ${method} ${path} on ${host} (${buf.length} bytes received)`));
    }, 5000);
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      if (buf.includes('\r\n\r\n')) finish();
    });
    sock.on('end', finish);
    sock.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(hard);
      fail(e);
    });
  });
}

// The Host header the phone would send, and the address the tests actually
// connect to. Kept separate so a wrong Host cannot silently be the reason a
// test passes.
const LAN_HOST = (port: number) => `stagemind.local:${port}`;
// Deterministic, validated local non-loopback IPv4 (see helpers/lan.ts).
// Throws if the host has no usable LAN address — never hardcodes a guess, and
// never runs these remote-tier cases against loopback, which the server
// trusts as a director by design (so every "must be refused" case would
// silently pass as 200).
const LAN_IP = lanIPv4();
const LAN = LAN_HOST;
const TOKEN = 'c'.repeat(24);

function cookieFrom(headers: string): string | undefined {
  const m = /set-cookie:\s*([^=]+)=([^;\r\n]+)/i.exec(headers);
  return m ? `${m[1]}=${m[2]}` : undefined;
}

// ---------------------------------------------------------------------------
// The page and the PWA assets
// ---------------------------------------------------------------------------

test('the remote page and its PWA assets are served over LAN without a token', async () => {
  const app = await start();
  try {
    for (const path of ['/remote', '/remote.js', '/remote.css', '/manifest.webmanifest', '/sw.js', '/icon-192.png', '/icon-512.png']) {
      const res = await raw(app.port, LAN(app.port), path);
      assert.equal(res.status, 200, `${path} must load on a phone`);
    }
  } finally {
    await app.close();
  }
});

test('the manifest parses as JSON and declares standalone display', async () => {
  const app = await start();
  try {
    const res = await raw(app.port, LAN(app.port), '/manifest.webmanifest');
    const manifest = JSON.parse(res.body);
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.start_url, '/remote');
    assert.ok(manifest.icons.length >= 2);
  } finally {
    await app.close();
  }
});

test('the remote page never asks for microphone or camera', async () => {
  const app = await start();
  try {
    const res = await raw(app.port, LAN(app.port), '/remote');
    assert.doesNotMatch(res.body, /getUserMedia|getDisplayMedia|mediaDevices/);
    const js = await raw(app.port, LAN(app.port), '/remote.js');
    assert.doesNotMatch(js.body, /getUserMedia|getDisplayMedia|mediaDevices/);
  } finally {
    await app.close();
  }
});

test('the remote carries exactly the fifteen specified stage controls, plus separate audio keys', async () => {
  const app = await start();
  try {
    const res = await raw(app.port, LAN(app.port), '/remote');
    const expected = [
      'Welcome', 'Present', 'Discuss', 'Explore', 'Private',
      'Previous', 'Continue', 'Eli takeover', 'Demo', 'Next',
      'Mute', 'Pause', 'Break', 'Blackout', 'STOP',
    ];
    const found = [...res.body.matchAll(/<button class="key[^"]*"[^>]*>([^<]+)<\/button>/g)].map((m) => m[1].trim());

    // The stage board is exactly the fifteen specified controls. Counting total
    // buttons would let a future stray key slip in unnoticed, so the stage keys
    // are counted by their own absence of a music marker.
    const stageKeys = [...res.body.matchAll(/<button class="key[^"]*"(?:[^>]*)>([^<]+)<\/button>/g)]
      .filter((m) => !m[0].includes('data-music='))
      .map((m) => m[1].trim());
    assert.equal(stageKeys.length, 15, `expected 15 stage keys, found ${stageKeys.length}: ${stageKeys.join(', ')}`);
    for (const label of expected) assert.ok(stageKeys.includes(label), `missing control: ${label}`);

    // Audio is its own family (issue #7): separate keys, marked as such so they
    // can never be mistaken for deck controls in markup or in a layout rule.
    const audio = [...res.body.matchAll(/data-music="([a-z]+)"/g)].map((m) => m[1]);
    assert.deepEqual(audio, ['play', 'stop'], 'the two audio controls are present and distinctly marked');
    for (const key of ['Music on', 'Music off']) {
      assert.ok(found.includes(key), `missing audio control: ${key}`);
    }
  } finally {
    await app.close();
  }
});

// ---------------------------------------------------------------------------
// Pairing
// ---------------------------------------------------------------------------

test('pairing requires director authentication: a stranger cannot mint a code', async () => {
  const app = await start();
  try {
    const anon = await raw(app.port, LAN(app.port), '/api/remote/pair-code', { method: 'POST', origin: `http://${LAN(app.port)}` });
    assert.equal(anon.status, 401);
    const withToken = await raw(app.port, LAN(app.port), '/api/remote/pair-code', {
      method: 'POST',
      origin: `http://${LAN(app.port)}`,
      token: TOKEN,
    });
    assert.equal(withToken.status, 200);
  } finally {
    await app.close();
  }
});

test('a pairing code is single use', async () => {
  const app = await start();
  try {
    const minted = await raw(app.port, LAN(app.port), '/api/remote/pair-code', {
      method: 'POST', origin: `http://${LAN(app.port)}`, token: TOKEN,
    });
    const { code } = JSON.parse(minted.body);
    const first = await raw(app.port, LAN(app.port), '/api/remote/pair', {
      method: 'POST', origin: `http://${LAN(app.port)}`, body: { code },
    });
    assert.equal(first.status, 200);
    const replay = await raw(app.port, LAN(app.port), '/api/remote/pair', {
      method: 'POST', origin: `http://${LAN(app.port)}`, body: { code },
    });
    assert.equal(replay.status, 401, 'a replayed code must fail');
  } finally {
    await app.close();
  }
});

test('an expired code is refused', async () => {
  const settings = settingsFromEnv({ PORT: '3034', HOST: '0.0.0.0', DIRECTOR_TOKEN: TOKEN } as NodeJS.ProcessEnv);
  let t = 1_000_000;
  const pairing = createPairing({ codeTtlMs: 120_000, now: () => t });
  const { code } = pairing.issueCode();
  t += 120_001;
  const outcome = pairing.redeem(code);
  assert.equal(outcome.ok, false);
  // An expired code is swept before it can be found, so it reports as unknown.
  // The property that matters is that it grants nothing; 'expired' vs
  // 'unknown_code' is a message detail, not an authority difference.
  assert.ok(outcome.reason === 'expired' || outcome.reason === 'unknown_code');
  assert.equal(pairing.validate(undefined), null);
  void settings;
});

test('ten wrong guesses destroy the live codes', async () => {
  const app = await start();
  try {
    const minted = await raw(app.port, LAN(app.port), '/api/remote/pair-code', {
      method: 'POST', origin: `http://${LAN(app.port)}`, token: TOKEN,
    });
    const { code } = JSON.parse(minted.body);
    for (let i = 0; i < 10; i++) {
      await raw(app.port, LAN(app.port), '/api/remote/pair', {
        method: 'POST', origin: `http://${LAN(app.port)}`, body: { code: 'WRONGCOD' },
      });
    }
    // The real code is now dead too, because the attempt budget is global per code.
    const real = await raw(app.port, LAN(app.port), '/api/remote/pair', {
      method: 'POST', origin: `http://${LAN(app.port)}`, body: { code },
    });
    assert.equal(real.status, 401, 'brute force must burn the code, not just the guesses');
  } finally {
    await app.close();
  }
});

test('a paired phone carries a cookie that is single-origin and not script-readable', async () => {
  const app = await start();
  try {
    const minted = await raw(app.port, LAN(app.port), '/api/remote/pair-code', {
      method: 'POST', origin: `http://${LAN(app.port)}`, token: TOKEN,
    });
    const { code } = JSON.parse(minted.body);
    const paired = await raw(app.port, LAN(app.port), '/api/remote/pair', {
      method: 'POST', origin: `http://${LAN(app.port)}`, body: { code },
    });
    const setCookie = /set-cookie:\s*([^\r\n]+)/i.exec(paired.headers)?.[1] ?? '';
    assert.match(setCookie, /HttpOnly/i, 'the token must not be readable by script');
    assert.match(setCookie, /SameSite=Strict/i, 'a cross-site page must not send it');
    assert.match(setCookie, /Path=\//);
    assert.doesNotMatch(setCookie, /Secure/i, 'Secure must follow the real connection, not be faked on plain HTTP');
  } finally {
    await app.close();
  }
});

test('pairing is refused without a matching origin', async () => {
  const app = await start();
  try {
    const res = await raw(app.port, LAN(app.port), '/api/remote/pair', {
      method: 'POST', origin: 'http://evil.example', body: { code: 'ABCD2345' },
    });
    assert.equal(res.status, 403);
  } finally {
    await app.close();
  }
});

// ---------------------------------------------------------------------------
// Unpair: the phone must actually lose its pairing, not just show the gate
// ---------------------------------------------------------------------------

test('unpair revokes the session and clears the HttpOnly cookie', async () => {
  const app = await start();
  try {
    const minted = await raw(app.port, LAN(app.port), '/api/remote/pair-code', {
      method: 'POST', origin: `http://${LAN(app.port)}`, token: TOKEN,
    });
    const { code } = JSON.parse(minted.body);
    const paired = await raw(app.port, LAN(app.port), '/api/remote/pair', {
      method: 'POST', origin: `http://${LAN(app.port)}`, body: { code },
    });
    const cookie = cookieFrom(paired.headers);
    assert.ok(cookie, 'pairing must set a cookie');

    // The phone is genuinely paired to start with.
    assert.equal((await raw(app.port, LAN(app.port), '/api/remote/state', { cookie })).status, 200);

    const out = await raw(app.port, LAN(app.port), '/api/remote/unpair', {
      method: 'POST', origin: `http://${LAN(app.port)}`, cookie,
    });
    assert.equal(out.status, 200, 'unpair must succeed');
    const clear = /set-cookie:\s*([^\r\n]+)/i.exec(out.headers)?.[1] ?? '';
    assert.match(clear, /sm_remote=/, 'unpair must set the session cookie to empty');
    assert.match(clear, /Max-Age=0/i, 'the cookie must be expired, not merely overwritten');
    assert.match(clear, /HttpOnly/i, 'clear with the same attributes pairing set, or the browser keeps the original');
    assert.match(clear, /Path=\//);
    assert.match(clear, /SameSite=Strict/i);

    // The old token is dead: the server dropped the session, not just the cookie.
    assert.equal(
      (await raw(app.port, LAN(app.port), '/api/remote/state', { cookie })).status,
      401,
      'the revoked token must be refused',
    );
    assert.equal(app.pairing.validate(cookie.slice('sm_remote='.length)), null, 'the session must be gone from the pair store');
  } finally {
    await app.close();
  }
});

test("unpair closes the device's open event stream, not just its cookie", async () => {
  const app = await start();
  try {
    const minted = await raw(app.port, LAN(app.port), '/api/remote/pair-code', {
      method: 'POST', origin: `http://${LAN(app.port)}`, token: TOKEN,
    });
    const paired = await raw(app.port, LAN(app.port), '/api/remote/pair', {
      method: 'POST', origin: `http://${LAN(app.port)}`, body: { code: JSON.parse(minted.body).code },
    });
    const cookie = cookieFrom(paired.headers);
    assert.ok(cookie, 'pairing must set a cookie');

    const controller = new AbortController();
    const stream = await fetch(`http://${LAN_IP}:${app.port}/api/remote/events`, {
      headers: { cookie },
      signal: controller.signal,
    });
    assert.equal(stream.status, 200, 'a paired phone must be able to open its event stream');
    const reader = stream.body!.getReader();
    const first = await reader.read();
    assert.ok(first.value && first.value.byteLength > 0, 'the stream must open with a frame');

    const out = await raw(app.port, LAN(app.port), '/api/remote/unpair', {
      method: 'POST', origin: `http://${LAN(app.port)}`, cookie,
    });
    assert.equal(out.status, 200);

    const closed = await Promise.race([
      reader.read().then((chunk) => chunk.done === true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1500)),
    ]);
    assert.equal(closed, true, 'revocation must close the already-open event stream');
    controller.abort();
  } finally {
    await app.close();
  }
});

test('a loopback request without a paired cookie cannot open a privileged event stream', async () => {
  const app = await start();
  try {
    const res = await fetch(`http://127.0.0.1:${app.port}/api/remote/events`);
    assert.equal(res.status, 401, 'loopback is not a remote pairing; it must present the cookie');
    await res.body?.cancel();
  } finally {
    await app.close();
  }
});

test('unpair is idempotent and refuses a cross-site caller', async () => {
  const app = await start();
  try {
    // A second unpair with no cookie (or an already-revoked one) still returns
    // 200, so the button is never a dead end after the first tap.
    const bare = await raw(app.port, LAN(app.port), '/api/remote/unpair', {
      method: 'POST', origin: `http://${LAN(app.port)}`,
    });
    assert.equal(bare.status, 200);
    assert.equal(JSON.parse(bare.body).revoked, false, 'nothing to revoke, but still a success');

    // Origin discipline matches command: a cross-site page cannot unpair a
    // directored phone. The refusal happens before any side effect.
    const forged = await raw(app.port, LAN(app.port), '/api/remote/unpair', {
      method: 'POST', origin: 'http://evil.example',
    });
    assert.equal(forged.status, 403);
  } finally {
    await app.close();
  }
});

test('unpair reports failure honestly: a refused revoke is not a success', async () => {
  // The page used to show "Unpaired" in a finally block, so a network error --
  // the one case where the session is definitely still live -- produced the
  // same message as a real revoke. This asserts the SERVER side of that
  // contract: a cross-site caller is refused, and the session survives, so the
  // page has something true to report.
  const app = await start();
  try {
    const minted = await raw(app.port, LAN(app.port), '/api/remote/pair-code', {
      method: 'POST', origin: `http://${LAN(app.port)}`, token: TOKEN,
    });
    const { code } = JSON.parse(minted.body);
    const paired = await raw(app.port, LAN(app.port), '/api/remote/pair', {
      method: 'POST', origin: `http://${LAN(app.port)}`, body: { code },
    });
    const cookie = cookieFrom(paired.headers);

    const refused = await raw(app.port, LAN(app.port), '/api/remote/unpair', {
      method: 'POST', origin: 'http://evil.example', cookie,
    });
    assert.notEqual(refused.status, 200, 'a forged unpair must not report success');

    // The session is STILL VALID. This is the fact the page must not paper over.
    const still = await raw(app.port, LAN(app.port), '/api/remote/whoami', { cookie });
    assert.equal(still.status, 200, 'a refused unpair leaves the phone paired');
    assert.equal(JSON.parse(still.body).director, true);
  } finally {
    await app.close();
  }
});

test('after unpair the phone can re-pair with a fresh code the director issues', async () => {
  const app = await start();
  try {
    const first = await raw(app.port, LAN(app.port), '/api/remote/pair-code', {
      method: 'POST', origin: `http://${LAN(app.port)}`, token: TOKEN,
    });
    const paired = await raw(app.port, LAN(app.port), '/api/remote/pair', {
      method: 'POST', origin: `http://${LAN(app.port)}`, body: { code: JSON.parse(first.body).code },
    });
    const oldCookie = cookieFrom(paired.headers);
    assert.ok(oldCookie);

    await raw(app.port, LAN(app.port), '/api/remote/unpair', {
      method: 'POST', origin: `http://${LAN(app.port)}`, cookie: oldCookie,
    });

    // Reload: the old cookie is dead, so whoami says not-paired.
    assert.equal((await raw(app.port, LAN(app.port), '/api/remote/whoami', { cookie: oldCookie })).status, 401);

    // Re-pair with a NEW code: the director must mint a fresh one, and the new
    // cookie must work while the old one stays dead.
    const again = await raw(app.port, LAN(app.port), '/api/remote/pair-code', {
      method: 'POST', origin: `http://${LAN(app.port)}`, token: TOKEN,
    });
    const rePaired = await raw(app.port, LAN(app.port), '/api/remote/pair', {
      method: 'POST', origin: `http://${LAN(app.port)}`, body: { code: JSON.parse(again.body).code },
    });
    assert.equal(rePaired.status, 200);
    const freshCookie = cookieFrom(rePaired.headers);
    assert.ok(freshCookie);
    assert.notEqual(freshCookie, oldCookie, 'a new pairing must mint a new token');
    assert.equal((await raw(app.port, LAN(app.port), '/api/remote/state', { cookie: freshCookie })).status, 200);
    assert.equal((await raw(app.port, LAN(app.port), '/api/remote/state', { cookie: oldCookie })).status, 401);
  } finally {
    await app.close();
  }
});

// ---------------------------------------------------------------------------
// Authority and state sharing
// ---------------------------------------------------------------------------

test('an unpaired remote cannot read state or send commands', async () => {
  const app = await start();
  try {
    assert.equal((await raw(app.port, LAN(app.port), '/api/remote/state')).status, 401);
    assert.equal(
      (await raw(app.port, LAN(app.port), '/api/remote/command', {
        method: 'POST', origin: `http://${LAN(app.port)}`, body: { type: 'next' },
      })).status,
      401,
    );
  } finally {
    await app.close();
  }
});

test('a paired phone drives the SAME state the desktop console reads', async () => {
  const app = await start();
  try {
    const minted = await raw(app.port, LAN(app.port), '/api/remote/pair-code', {
      method: 'POST', origin: `http://${LAN(app.port)}`, token: TOKEN,
    });
    const { code } = JSON.parse(minted.body);
    const paired = await raw(app.port, LAN(app.port), '/api/remote/pair', {
      method: 'POST', origin: `http://${LAN(app.port)}`, body: { code },
    });
    const cookie = cookieFrom(paired.headers);
    assert.ok(cookie, 'pairing must set a cookie');

    const next = await raw(app.port, LAN(app.port), '/api/remote/command', {
      method: 'POST', origin: `http://${LAN(app.port)}`, cookie, body: { type: 'next' },
    });
    assert.equal(next.status, 200);
    assert.equal(JSON.parse(next.body).state.slide, 1);

    // Read back through the DESKTOP route: one state, two clients. The desktop
    // console is a token-authenticated client off-loopback, exactly as it would
    // be from a laptop on the same network.
    const desk = await raw(app.port, LAN(app.port), '/api/stage/state', { token: TOKEN });
    assert.equal(desk.status, 200, `desktop state read failed: ${desk.body}`);
    assert.equal(JSON.parse(desk.body).slide, 1, 'the desktop must see the phone\'s move');
  } finally {
    await app.close();
  }
});

// ---------------------------------------------------------------------------
// Reconnect and stale commands
// ---------------------------------------------------------------------------

test('a stale command is refused with the current state, so a reconnected phone cannot jump the deck', async () => {
  const app = await start();
  try {
    const minted = await raw(app.port, LAN(app.port), '/api/remote/pair-code', {
      method: 'POST', origin: `http://${LAN(app.port)}`, token: TOKEN,
    });
    const { code } = JSON.parse(minted.body);
    const paired = await raw(app.port, LAN(app.port), '/api/remote/pair', {
      method: 'POST', origin: `http://${LAN(app.port)}`, body: { code },
    });
    const cookie = cookieFrom(paired.headers);

    // Someone else moves the stage twice.
    app.stage.apply({ type: 'next' }, { privileged: true });
    app.stage.apply({ type: 'next' }, { privileged: true });
    const truth = app.stage.state().revision;

    // The phone still believes revision 0.
    const stale = await raw(app.port, LAN(app.port), '/api/remote/command', {
      method: 'POST', origin: `http://${LAN(app.port)}`, cookie,
      body: { type: 'next', expectedRevision: 0 },
    });
    assert.equal(stale.status, 409);
    const body = JSON.parse(stale.body);
    assert.equal(body.stale, true);
    assert.equal(body.revision, truth);
    assert.equal(body.state.slide, app.stage.state().slide);
  } finally {
    await app.close();
  }
});

test('a safety command is never refused for being stale', async () => {
  const app = await start();
  try {
    const minted = await raw(app.port, LAN(app.port), '/api/remote/pair-code', {
      method: 'POST', origin: `http://${LAN(app.port)}`, token: TOKEN,
    });
    const { code } = JSON.parse(minted.body);
    const paired = await raw(app.port, LAN(app.port), '/api/remote/pair', {
      method: 'POST', origin: `http://${LAN(app.port)}`, body: { code },
    });
    const cookie = cookieFrom(paired.headers);
    app.stage.apply({ type: 'next' }, { privileged: true });

    const stop = await raw(app.port, LAN(app.port), '/api/remote/command', {
      method: 'POST', origin: `http://${LAN(app.port)}`, cookie,
      body: { type: 'emergency-stop', expectedRevision: 0 },
    });
    assert.equal(stop.status, 200, 'STOP must apply even from a stale screen');
    assert.equal(JSON.parse(stop.body).state.stopped, true);
  } finally {
    await app.close();
  }
});

// ---------------------------------------------------------------------------
// The stop contract
// ---------------------------------------------------------------------------

test('STOP over the remote latches the same way it does at the desk', async () => {
  const app = await start();
  try {
    const minted = await raw(app.port, LAN(app.port), '/api/remote/pair-code', {
      method: 'POST', origin: `http://${LAN(app.port)}`, token: TOKEN,
    });
    const { code } = JSON.parse(minted.body);
    const paired = await raw(app.port, LAN(app.port), '/api/remote/pair', {
      method: 'POST', origin: `http://${LAN(app.port)}`, body: { code },
    });
    const cookie = cookieFrom(paired.headers);

    const stop = await raw(app.port, LAN(app.port), '/api/remote/command', {
      method: 'POST', origin: `http://${LAN(app.port)}`, cookie, body: { type: 'emergency-stop' },
    });
    const s = JSON.parse(stop.body).state;
    assert.equal(s.stopped, true);
    assert.equal(s.muted, true);
    assert.equal(s.mode, 'blackout');

    const after = await raw(app.port, LAN(app.port), '/api/remote/command', {
      method: 'POST', origin: `http://${LAN(app.port)}`, cookie, body: { type: 'next' },
    });
    assert.equal(JSON.parse(after.body).changed, false);
    assert.match(JSON.parse(after.body).refused, /latched/);
  } finally {
    await app.close();
  }
});

test('revoking sessions locks out a paired phone immediately', async () => {
  const app = await start();
  try {
    const minted = await raw(app.port, LAN(app.port), '/api/remote/pair-code', {
      method: 'POST', origin: `http://${LAN(app.port)}`, token: TOKEN,
    });
    const { code } = JSON.parse(minted.body);
    const paired = await raw(app.port, LAN(app.port), '/api/remote/pair', {
      method: 'POST', origin: `http://${LAN(app.port)}`, body: { code },
    });
    const cookie = cookieFrom(paired.headers);
    assert.equal((await raw(app.port, LAN(app.port), '/api/remote/state', { cookie })).status, 200);

    const revoke = await raw(app.port, LAN(app.port), '/api/remote/sessions', {
      method: 'DELETE', origin: `http://${LAN(app.port)}`, token: TOKEN,
    });
    assert.equal(revoke.status, 200);
    assert.equal((await raw(app.port, LAN(app.port), '/api/remote/state', { cookie })).status, 401);
  } finally {
    await app.close();
  }
});

test('the remote API is not a way round director auth with no token configured', async () => {
  const app = await start({ HOST: '0.0.0.0', DIRECTOR_TOKEN: '' });
  try {
    // No token configured and the request is off-loopback: refused, not open.
    // 401 specifically: the host guard accepts HEADER_FOR_THIS_TEST, so the
    // refusal here is authorisation, not the Host check.
    const state = await raw(app.port, LAN(app.port), '/api/remote/state');
    assert.equal(state.status, 401, 'an unconfigured token must refuse, never degrade to open');
    const cmd = await raw(app.port, LAN(app.port), '/api/remote/command', {
      method: 'POST', origin: `http://${LAN(app.port)}`, body: { type: 'next' },
    });
    assert.equal(cmd.status, 401);
    // And the stage did not move.
    assert.equal(app.stage.state().slide, 0);
  } finally {
    await app.close();
  }
});

test('a loopback-only bind refuses LAN clients outright', async () => {
  const app = await start({ HOST: '127.0.0.1', DIRECTOR_TOKEN: TOKEN });
  try {
    // The host guard fires before routing on a loopback bind, so the status is
    // 403 rather than 401. The property is refusal, not the specific code.
    const res = await raw(app.port, LAN(app.port), '/api/remote/state');
    assert.ok(res.status === 403 || res.status === 401, `expected refusal, got ${res.status}`);
  } finally {
    await app.close();
  }
});

// ---------------------------------------------------------------------------
// Wiring regression: the remote must decline, not swallow
// ---------------------------------------------------------------------------

test('a route the remote does not own still reaches the stage, and is not 404', async () => {
  // This is a regression test for a real defect: handleRemoteRoute returns an
  // `{ handled }` OBJECT, which is always truthy. Wiring it as
  //   if (await handleRemoteRoute(...)) return { handled: true };
  // made every non-remote request "handled" and turned the stage into 404s.
  const app = await start();
  try {
    const state = await raw(app.port, LAN(app.port), '/api/stage/state');
    assert.equal(state.status, 200, 'the stage route must still be reachable through the remote gate');
    const deck = await raw(app.port, LAN(app.port), '/api/stage/notes', { token: TOKEN });
    assert.notEqual(deck.status, 404);
    const remoteOwned = await raw(app.port, LAN(app.port), '/api/remote/state');
    assert.equal(remoteOwned.status, 401, 'a remote-owned route must still be intercepted by the remote');
  } finally {
    await app.close();
  }
});

// --- desktop pairing UI ----------------------------------------------------
//
// The README told the operator to "press Pair a phone", but director.html had
// no such control, so the documented flow was impossible. These tests pin the
// UI element AND the lifecycle the UI drives.

test('the director console serves a usable Pair a phone control', async () => {
  const html = readFileSync(resolve(root, 'client/director.html'), 'utf8');
  assert.match(html, /id="pair"/, 'the Pair a phone button must exist for the README flow');
  assert.match(html, /id="pair-code"/, 'the minted code must have a place to be displayed');
  assert.match(html, /Pair a phone/, 'the button must be labelled as the README describes');

  const js = readFileSync(resolve(root, 'client/director.js'), 'utf8');
  assert.match(js, /\/api\/remote\/pair-code/, 'the button must call the documented endpoint');
  assert.match(js, /method:\s*'POST'/, 'minting is a POST, not a GET');
});

test('the minted code is single-use and displays an expiry', async () => {
  const pairing = createPairing();
  const issued = pairing.issueCode('remote');
  assert.match(issued.code, /^[A-Z0-9]{8}$/, 'code shape the UI letter-spaces');
  assert.ok(issued.ttlMs > 0, 'the UI counts down a real TTL');
  assert.ok(issued.expiresAt > Date.now(), 'expiry is in the future when issued');

  const first = pairing.redeem(issued.code, 'phone');
  assert.equal(first.ok, true, 'a fresh code must redeem');
  const second = pairing.redeem(issued.code, 'phone-again');
  assert.equal(second.ok, false, 'the same code must not work twice');
});

// ---------------------------------------------------------------------------
// Combined behaviour: revocation and audio are independent concerns
// ---------------------------------------------------------------------------

test('after unpair the audio controls stop working too, because the session is gone', async () => {
  const app = await start();
  try {
    const minted = await raw(app.port, LAN(app.port), '/api/remote/pair-code', {
      method: 'POST', origin: `http://${LAN(app.port)}`, token: TOKEN,
    });
    const { code } = JSON.parse(minted.body);
    const paired = await raw(app.port, LAN(app.port), '/api/remote/pair', {
      method: 'POST', origin: `http://${LAN(app.port)}`, body: { code },
    });
    const cookie = cookieFrom(paired.headers);
    assert.ok(cookie, 'pairing must set a cookie');

    // A paired phone can reach the audio state, not only the old stage routes.
    // This is the seam between PR #9 and PR #10: two features that each worked
    // alone, on a route neither of them originally had to share.
    assert.equal(
      (await raw(app.port, LAN(app.port), '/api/remote/music/state', { cookie })).status,
      200,
      'a paired phone may read audio state',
    );

    await raw(app.port, LAN(app.port), '/api/remote/unpair', {
      method: 'POST', origin: `http://${LAN(app.port)}`, cookie,
    });

    // Revocation must cover the new route as well. A session that can no longer
    // drive slides but can still start music would be a half-unpaired phone.
    assert.equal(
      (await raw(app.port, LAN(app.port), '/api/remote/music/state', { cookie })).status,
      401,
      'the revoked token must not read audio state either',
    );
    assert.equal(
      (await raw(app.port, LAN(app.port), '/api/remote/music/control', {
        method: 'POST', origin: `http://${LAN(app.port)}`, cookie, body: { action: 'play' },
      })).status,
      401,
      'the revoked token must not start music',
    );
  } finally {
    await app.close();
  }
});

test('a paired phone can actually drive the audio bed, not merely be denied', async () => {
  // A bed has to exist, or the honest answer is "no music asset is configured"
  // and this test would prove only the refusal path.
  const dir = mkdtempSync(join(tmpdir(), 'stagemind-remote-music-'));
  writeFileSync(join(dir, 'bed.wav'), 'RIFFfakebeddata');
  writeFileSync(join(dir, 'music.json'), JSON.stringify({ file: 'bed.wav', volume: 0.3, label: 'Ambient' }));
  const app = await start({}, dir);
  try {
    const minted = await raw(app.port, LAN(app.port), '/api/remote/pair-code', {
      method: 'POST', origin: `http://${LAN(app.port)}`, token: TOKEN,
    });
    const { code } = JSON.parse(minted.body);
    const paired = await raw(app.port, LAN(app.port), '/api/remote/pair', {
      method: 'POST', origin: `http://${LAN(app.port)}`, body: { code },
    });
    const cookie = cookieFrom(paired.headers);
    assert.ok(cookie);

    // Accepted is not audible: the phone is told the request landed, and that
    // the bed has not been confirmed sounding. This is the PR #10 contract,
    // reached through the cookie route the phone can actually use.
    const play = await raw(app.port, LAN(app.port), '/api/remote/music/control', {
      method: 'POST', origin: `http://${LAN(app.port)}`, cookie, body: { action: 'play' },
    });
    assert.equal(play.status, 200, `a paired phone must be able to ask for music: ${play.body}`);
    const body = JSON.parse(play.body);
    assert.equal(body.accepted, true);
    assert.equal(body.music.audible, false, 'accepted must not claim the bed is sounding');

    // Stop is always honoured, and leaves nothing sounding.
    const stop = await raw(app.port, LAN(app.port), '/api/remote/music/control', {
      method: 'POST', origin: `http://${LAN(app.port)}`, cookie, body: { action: 'stop' },
    });
    assert.equal(stop.status, 200);
    assert.equal(JSON.parse(stop.body).music.audible, false);

    // A junk action is refused rather than silently coerced.
    const junk = await raw(app.port, LAN(app.port), '/api/remote/music/control', {
      method: 'POST', origin: `http://${LAN(app.port)}`, cookie, body: { action: 'louder' },
    });
    assert.equal(junk.status, 400);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a paired phone without a music asset is told why, not given a bare failure', async () => {
  const app = await start();
  try {
    const minted = await raw(app.port, LAN(app.port), '/api/remote/pair-code', {
      method: 'POST', origin: `http://${LAN(app.port)}`, token: TOKEN,
    });
    const { code } = JSON.parse(minted.body);
    const paired = await raw(app.port, LAN(app.port), '/api/remote/pair', {
      method: 'POST', origin: `http://${LAN(app.port)}`, body: { code },
    });
    const cookie = cookieFrom(paired.headers);
    const play = await raw(app.port, LAN(app.port), '/api/remote/music/control', {
      method: 'POST', origin: `http://${LAN(app.port)}`, cookie, body: { action: 'play' },
    });
    assert.equal(play.status, 409, 'a missing asset is a refusal, not a success');
    const body = JSON.parse(play.body);
    assert.match(body.reason, /no music asset/, 'the operator is told the actual cause');
    assert.equal(body.music.audible, false);
  } finally {
    await app.close();
  }
});

test('every specified stage key sends a real reducer command, not a placeholder action', async () => {
  const app = await start();
  try {
    const res = await raw(app.port, LAN(app.port), '/remote');
    const controls = new Map<string, string>();
    for (const match of res.body.matchAll(/<button class="key[^"]*"([^>]*)>([^<]+)<\/button>/g)) {
      const attrs = match[1]!;
      const label = match[2]!.trim();
      if (attrs.includes('data-music=')) continue;
      const cmd = /data-cmd='([^']+)'/.exec(attrs)?.[1] ?? '';
      controls.set(label, cmd);
    }
    const expected: Record<string, object> = {
      Welcome: { type: 'welcome' },
      Present: { type: 'present' },
      Discuss: { type: 'mode', mode: 'discuss' },
      Explore: { type: 'mode', mode: 'explore' },
      Private: { type: 'private' },
      Previous: { type: 'previous' },
      Continue: { type: 'continue' },
      'Eli takeover': { type: 'mode', mode: 'eli' },
      Demo: { type: 'mode', mode: 'demo' },
      Next: { type: 'next' },
      Mute: { type: 'toggle-mute' },
      Pause: { type: 'mode', mode: 'paused' },
      Break: { type: 'mode', mode: 'break' },
      Blackout: { type: 'mode', mode: 'blackout' },
    };
    for (const [label, command] of Object.entries(expected)) {
      const rawCommand = controls.get(label);
      assert.ok(rawCommand, `${label} must carry a command`);
      assert.deepEqual(JSON.parse(rawCommand!), command, `${label} must send ${JSON.stringify(command)}`);
    }
    assert.ok(!res.body.includes('data-action='), 'no stage key may still be a placeholder action');
    assert.match(controls.get('STOP') ?? '', /^$/, 'STOP is its own safety control, not a generic command');
  } finally {
    await app.close();
  }
});
