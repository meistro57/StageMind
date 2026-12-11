// Issue #11 over real HTTP, as a PAIRED PHONE sees it: the +/- volume pair on
// the Pocket Remote, and the confirmation story that makes it honest.
//
// These tests exist because the pure tests in music-volume.test.ts cannot catch
// the two things that actually go wrong in a route:
//   - the route computing one number and telling the phone another, and
//   - a press while the stage is STOPped/muted being dressed up as a success.
// So the assertions here are on the body the PHONE receives, and the last test
// reads the shipped remote.js to prove it prints the server's sentence rather
// than building its own cheerful "80%".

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
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { networkInterfaces } from 'node:os';

const root = fileURLToPath(new URL('../', import.meta.url));
const TOKEN = 'c'.repeat(24);

/** A LAN address, so the request genuinely arrives off-loopback (loopback is a
 * director by design and would make every "must be refused" case pass as 200). */
function lanAddress(): string {
  for (const list of Object.values(networkInterfaces())) {
    for (const info of list ?? []) {
      if (info.family === 'IPv4' && !info.internal) return info.address;
    }
  }
  return '127.0.0.1';
}
const LAN_IP = lanAddress();
const LAN = (port: number) => `${LAN_IP}:${port}`;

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

async function start(narrationDir?: string) {
  const port = await freePort();
  const settings = settingsFromEnv({
    PORT: String(port),
    HOST: '0.0.0.0',
    DIRECTOR_TOKEN: TOKEN,
  } as NodeJS.ProcessEnv);
  const bus = createBus();
  const stage = createStage({ settings, bus, deck });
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
  await new Promise<void>((ok) => server.listen(port, '0.0.0.0', () => ok()));
  return {
    port,
    music,
    close: () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections?.();
        setTimeout(done, 500).unref();
      }),
  };
}

function raw(
  port: number,
  host: string,
  path: string,
  opts: { method?: string; origin?: string; body?: unknown; cookie?: string; token?: string } = {},
): Promise<{ status: number; headers: string; body: string }> {
  const { method = 'GET', origin, body, cookie, token } = opts;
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
      if (!m) return;
      settled = true;
      clearTimeout(hard);
      sock.destroy();
      const split = buf.indexOf('\r\n\r\n');
      ok({ status: Number(m[1]), headers: buf.slice(0, split), body: buf.slice(split + 4) });
    };
    const hard = setTimeout(() => {
      if (settled) return;
      settled = true;
      sock.destroy();
      fail(new Error(`request hung: ${method} ${path}`));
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

function cookieFrom(headers: string): string | null {
  const m = /set-cookie:\s*([^;]+)/i.exec(headers);
  return m ? m[1].trim() : null;
}

/** Mint a code with the director token, redeem it from the LAN, return the cookie. */
async function pairPhone(port: number): Promise<string> {
  const minted = await raw(port, LAN(port), '/api/remote/pair-code', {
    method: 'POST', origin: `http://${LAN(port)}`, token: TOKEN,
  });
  assert.equal(minted.status, 200, `mint failed: ${minted.body}`);
  const { code } = JSON.parse(minted.body);
  const paired = await raw(port, LAN(port), '/api/remote/pair', {
    method: 'POST', origin: `http://${LAN(port)}`, body: { code },
  });
  const cookie = cookieFrom(paired.headers);
  assert.ok(cookie, 'pairing must set a cookie');
  return cookie!;
}

/** A bed directory, because a volume step consults the asset for honesty. */
function bedDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'stagemind-issue11-'));
  writeFileSync(join(dir, 'bed.wav'), 'RIFFfakebeddata');
  writeFileSync(join(dir, 'music.json'), JSON.stringify({ file: 'bed.wav', volume: 0.3, label: 'Ambient' }));
  return dir;
}

const volume = (port: number, cookie: string, action: string) =>
  raw(port, LAN(port), '/api/remote/music/control', {
    method: 'POST', origin: `http://${LAN(port)}`, cookie, body: { action },
  });

// ---------------------------------------------------------------------------
// The happy path
// ---------------------------------------------------------------------------

test('a paired phone steps the bed up, and the server owns the resulting number', async () => {
  const dir = bedDir();
  const app = await start(dir);
  try {
    const cookie = await pairPhone(app.port);
    // Start from a known level: the default is 0, so three ups is 0.3.
    const up1 = await volume(app.port, cookie, 'volume-up');
    assert.equal(up1.status, 200, up1.body);
    const body = JSON.parse(up1.body);
    assert.equal(body.ok, true);
    assert.equal(body.action, 'volume-up');
    assert.equal(body.volume.requested, 0.1, 'one press is one tenth');
    assert.equal(body.music.volume, 0.1, 'the believed volume moved with it');

    const up2 = await volume(app.port, cookie, 'volume-up');
    const up3 = await volume(app.port, cookie, 'volume-up');
    assert.equal(JSON.parse(up2.body).volume.requested, 0.2);
    assert.equal(JSON.parse(up3.body).volume.requested, 0.3, 'no 0.30000000000000004 on the wire');

    const down = await volume(app.port, cookie, 'volume-down');
    assert.equal(JSON.parse(down.body).volume.requested, 0.2);

    // And the state route agrees: one belief, not two.
    const state = await raw(app.port, LAN(app.port), '/api/remote/music/state', { cookie });
    assert.equal(JSON.parse(state.body).music.volume, 0.2);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the phone cannot ask for an absolute volume: only a step is accepted', async () => {
  const dir = bedDir();
  const app = await start(dir);
  try {
    const cookie = await pairPhone(app.port);
    const absolute = await raw(app.port, LAN(app.port), '/api/remote/music/control', {
      method: 'POST', origin: `http://${LAN(app.port)}`, cookie, body: { action: 'volume', volume: 0.9 },
    });
    assert.equal(absolute.status, 400, 'a slider-shaped request is not what this route offers');
    assert.match(JSON.parse(absolute.body).error, /volume-up/);

    const junk = await raw(app.port, LAN(app.port), '/api/remote/music/control', {
      method: 'POST', origin: `http://${LAN(app.port)}`, cookie, body: { action: 'volume-up', volume: 0.9 },
    });
    // The extra field is ignored: the direction is the whole request.
    assert.equal(junk.status, 200);
    assert.equal(JSON.parse(junk.body).volume.requested, 0.1);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// REGRESSION: a press while STOPped/muted must not read as audible success
// ---------------------------------------------------------------------------

test('REGRESSION: a volume step while STOP is latched is STORED and reported as silent', async () => {
  const dir = bedDir();
  const app = await start(dir);
  try {
    const cookie = await pairPhone(app.port);
    // Latch the stop through the phone's own stage route.
    const stop = await raw(app.port, LAN(app.port), '/api/remote/command', {
      method: 'POST', origin: `http://${LAN(app.port)}`, cookie, body: { type: 'emergency-stop' },
    });
    assert.equal(stop.status, 200, stop.body);

    const out = await volume(app.port, cookie, 'volume-up');
    assert.equal(out.status, 200, 'the press is recorded, not refused');
    const body = JSON.parse(out.body);
    assert.equal(body.volume.requested, 0.1, 'the intent survived the stop');
    assert.equal(body.volume.effective, 0, 'nothing would be heard');
    assert.equal(body.volume.audible, false, 'the remote must not claim the bed got louder');
    assert.match(body.volume.message, /recorded, but silent/);
    assert.match(body.volume.message, /emergency stop/);

    // It is stored for later: the same belief is visible on a fresh read.
    const state = await raw(app.port, LAN(app.port), '/api/remote/music/state', { cookie });
    assert.equal(JSON.parse(state.body).music.volume, 0.1, 'a stopped stage keeps the level for when it resumes');

    // And when the latch clears, the stored level is the one that would play.
    await raw(app.port, LAN(app.port), '/api/remote/command', {
      method: 'POST', origin: `http://${LAN(app.port)}`, cookie, body: { type: 'clear-emergency' },
    });
    const after = await volume(app.port, cookie, 'volume-up');
    const afterBody = JSON.parse(after.body);
    assert.equal(afterBody.volume.requested, 0.2);
    assert.equal(afterBody.volume.audible, true, 'with the latch clear the level can sound');
    assert.equal(afterBody.volume.effective, 0.2);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('REGRESSION: a volume step on a muted stage is silent, and says mute is why', async () => {
  const dir = bedDir();
  const app = await start(dir);
  try {
    const cookie = await pairPhone(app.port);
    await raw(app.port, LAN(app.port), '/api/remote/command', {
      method: 'POST', origin: `http://${LAN(app.port)}`, cookie, body: { type: 'toggle-mute' },
    });
    const out = await volume(app.port, cookie, 'volume-up');
    assert.equal(out.status, 200);
    const body = JSON.parse(out.body);
    assert.equal(body.volume.audible, false);
    assert.equal(body.volume.effective, 0);
    assert.equal(body.volume.blockedReason, 'the stage is muted');
    assert.match(body.volume.message, /recorded, but silent/);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Authorization: the same discipline as every other remote route
// ---------------------------------------------------------------------------

test('an unpaired caller cannot step the volume', async () => {
  const dir = bedDir();
  const app = await start(dir);
  try {
    const anon = await volume(app.port, '', 'volume-up');
    assert.equal(anon.status, 401, 'no cookie, off-loopback: refused');

    const fake = await volume(app.port, 'sm_session=not-a-real-token', 'volume-down');
    assert.equal(fake.status, 401, 'a made-up session is not a director');
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('after unpair, the volume keys stop working too', async () => {
  const dir = bedDir();
  const app = await start(dir);
  try {
    const cookie = await pairPhone(app.port);
    assert.equal((await volume(app.port, cookie, 'volume-up')).status, 200);
    await raw(app.port, LAN(app.port), '/api/remote/unpair', {
      method: 'POST', origin: `http://${LAN(app.port)}`, cookie,
    });
    assert.equal((await volume(app.port, cookie, 'volume-up')).status, 401, 'a revoked session holds no volume authority');
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a cross-site origin is refused before the volume moves', async () => {
  const dir = bedDir();
  const app = await start(dir);
  try {
    const cookie = await pairPhone(app.port);
    const before = app.music.state().volume;
    const crossed = await raw(app.port, LAN(app.port), '/api/remote/music/control', {
      method: 'POST', origin: 'http://evil.example', cookie, body: { action: 'volume-up' },
    });
    assert.equal(crossed.status, 403);
    assert.equal(app.music.state().volume, before, 'a refused origin has no side effect');
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// The markup and the copy
// ---------------------------------------------------------------------------

test('the remote ships the discrete +/- pair, marked as audio keys', async () => {
  const app = await start();
  try {
    const res = await raw(app.port, LAN(app.port), '/remote');
    const audio = [...res.body.matchAll(/data-music="([a-z-]+)"/g)].map((m) => m[1]);
    assert.deepEqual(audio, ['play', 'stop', 'volume-down', 'volume-up']);
    assert.match(res.body, /Vol \+/);
    assert.match(res.body, /Vol −/);
    // A slider would be the fake-control shape this issue rejects.
    assert.doesNotMatch(res.body, /type="range"/, 'no slider on the remote for volume');

    // The stage board is still exactly fifteen deck keys: volume is audio, not deck.
    const stageKeys = [...res.body.matchAll(/<button class="key[^"]*"[^>]*>([^<]+)<\/button>/g)]
      .filter((m) => !m[0].includes('data-music='));
    assert.equal(stageKeys.length, 15, `volume keys must not inflate the stage board (found ${stageKeys.length})`);
  } finally {
    await app.close();
  }
});

test('the remote prints the SERVER sentence for a volume step, not its own', () => {
  const js = readFileSync(resolve(root, 'client/remote.js'), 'utf8');
  assert.match(js, /note\.textContent = volume\.message/, 'the acknowledgement text comes from the route');
  assert.match(js, /function showVolumeNote/, 'the note is rendered');
  // The old display line turned any volume into "playing · N%". It must still
  // only do so for a CONFIRMED playing phase, never for a stored level.
  assert.match(js, /phase === 'playing'\) text = `Music playing · /, 'percent only on a confirmed playing bed');
  assert.match(js, /stored/, 'a non-playing level is described as stored, not as playing');
});
