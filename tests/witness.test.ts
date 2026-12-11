/**
 * The audience witness.
 *
 * These tests exist because the previous report route was open to anyone who
 * could reach the port. On a LAN that is every device on the network. The
 * interesting failure is not "an attacker can read a phase" -- it is that an
 * anonymous "idle" over a sounding rehearsal makes the operator's console
 * confidently WRONG, and an operator who is confidently wrong keeps talking over
 * a room that cannot hear him.
 *
 * So every test here is about who is allowed to speak, and what happens to the
 * speaker who is not.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { request } from 'node:http';
import { connect } from 'node:net';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { handleStageRoute, createStage, createMusicHolder, loadDeck } from '../server/stage-http.ts';
import { createWitnessIssuer, WITNESS_TTL_MS } from '../server/witness.ts';
import { createBus } from '../server/events.ts';
import { lanIPv4 } from './helpers/lan.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const deck = await loadDeck(join(root, 'client/deck.json'));
const TOKEN = 'witness-test-director-token';
// Deterministic, validated local non-loopback IPv4 (see helpers/lan.ts).
// Used both as the client connect target AND the server bind address, so it
// must be a real local address: lanIPv4() throws rather than guessing.
const LAN_IP = lanIPv4();

/**
 * Send a request from the LAN address rather than loopback.
 *
 * This matters more than it looks. `isLoopback()` trusts 127.0.0.1 as a
 * director, so testing authorisation from localhost proves nothing -- every
 * "anonymous" request would arrive already trusted. The audience laptop is on
 * the LAN, and so is the stranger whose report we are refusing.
 */
function lan(
  port: number,
  host: string,
  path: string,
  opts: { method?: string; body?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number; body: string; headers: string }> {
  const { method = 'GET', body, headers = {} } = opts;
  let head = `${method} ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n`;
  for (const [k, v] of Object.entries(headers)) head += `${k}: ${v}\r\n`;
  if (body !== undefined) head += `Content-Length: ${Buffer.byteLength(body)}\r\n`;
  head += '\r\n' + (body ?? '');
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
      if (!settled) {
        settled = true;
        fail(new Error(`no response from LAN request to ${path}`));
      }
    }, 2000);
    sock.on('data', (chunk) => { buf += chunk; finish(); });
    sock.on('close', finish);
    sock.on('error', fail);
  });
}

function musicPack() {
  const dir = mkdtempSync(join(tmpdir(), 'stagemind-witness-'));
  writeFileSync(join(dir, 'bed.wav'), 'RIFFfakebeddata');
  writeFileSync(join(dir, 'music.json'), JSON.stringify({ file: 'bed.wav', volume: 0.3, label: 'Ambient' }));
  return dir;
}

interface App {
  port: number;
  close: () => Promise<void>;
}

async function start(overrides: Record<string, string> = {}): Promise<App> {
  const dir = musicPack();
  const settings = { directorToken: TOKEN, port: 0, ...overrides } as never;
  const bus = createBus();
  const stage = createStage({ settings, bus, deck });
  const music = createMusicHolder(bus);
  const witness = createWitnessIssuer();

  const server: Server = createServer((req, res) => {
    handleStageRoute(req, res, { stage, bus, settings, music, witness, narrationDir: dir }).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, LAN_IP, () => resolve()));
  const port = (server.address() as { port: number }).port;
  return {
    port,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/**
 * Send a request over the LAN, which is where every real client lives.
 *
 * `loopback: true` is offered only for the one case that is genuinely about a
 * local process (the director console on the same machine), because loopback is
 * trusted as a director -- a flag you should have to ask for by name.
 */
function req(
  port: number,
  path: string,
  opts: { method?: string; body?: string; headers?: Record<string, string>; loopback?: boolean } = {},
): Promise<{ status: number; body: string; headers: Record<string, unknown> }> {
  const { loopback = false } = opts;
  if (loopback) {
    return new Promise((resolve, reject) => {
      const r = request(
        { host: '127.0.0.1', port, path, method: opts.method ?? 'GET', headers: opts.headers },
        (res) => {
          let body = '';
          res.on('data', (chunk) => { body += chunk; });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
        },
      );
      r.on('error', reject);
      if (opts.body) r.write(opts.body);
      r.end();
    });
  }
  return lan(port, `stagemind.local:${port}`, path, {
    method: opts.method,
    body: opts.body,
    headers: opts.headers,
  }).then((r) => ({ status: r.status, body: r.body, headers: {} }));
}

function report(port: number, phase: string, witness?: string) {
  return req(port, '/api/stage/music/report', {
    method: 'POST',
    body: JSON.stringify({ phase }),
    headers: {
      'content-type': 'application/json',
      ...(witness ? { 'x-stage-witness': witness } : {}),
    },
  });
}

// --- the pure credential -----------------------------------------------------

test('a witness grant expires, and stops being accepted when it does', () => {
  const issuer = createWitnessIssuer({ ttlMs: 1000 });
  const grant = issuer.issue(0);
  assert.equal(issuer.check(grant.token, 0).ok, true);
  assert.equal(issuer.check(grant.token, 999).ok, true, 'still inside the window');
  const late = issuer.check(grant.token, 1000);
  assert.equal(late.ok, false);
  assert.equal(late.reason, 'expired', 'the reason distinguishes expiry from forgery');
});

test('a witness grant is spent by use and cannot be farmed forever', () => {
  const issuer = createWitnessIssuer({ capacity: 2 });
  const grant = issuer.issue(0);
  assert.equal(issuer.consume(grant.token, 0), true);
  assert.equal(issuer.consume(grant.token, 0), true);
  const spent = issuer.check(grant.token, 0);
  assert.equal(spent.ok, false, 'a spent credential stops working');
  // An exhausted grant is removed from the store, so it reads as unknown rather
  // than exhausted. Asserting 'exhausted' here would have encoded a nicer story
  // than the code tells -- the client gets the same 401 either way.
  assert.equal(spent.reason, 'unknown');
});

test('a witness credential is unguessable and unique per issue', () => {
  const issuer = createWitnessIssuer();
  const seen = new Set<string>();
  for (let i = 0; i < 64; i += 1) {
    const { token } = issuer.issue();
    assert.ok(token.length >= 32, 'long enough that guessing is not a strategy');
    assert.equal(seen.has(token), false, 'no two page loads share a credential');
    seen.add(token);
  }
});

test('a default witness lives 30 seconds, not an hour', () => {
  assert.equal(WITNESS_TTL_MS, 30_000);
  const issuer = createWitnessIssuer();
  const grant = issuer.issue(0);
  assert.equal(grant.expiresAt, 30_000);
});

// --- the wire ----------------------------------------------------------------

test('ANONYMOUS: a stranger on the port cannot report music state', async () => {
  const app = await start();
  try {
    const res = await report(app.port, 'idle');
    assert.equal(res.status, 401, 'no credential, no report');
    const body = JSON.parse(res.body);
    assert.equal(body.reason, 'unknown');
  } finally {
    await app.close();
  }
});

test('FORGED: a made-up credential is refused, not merely distrusted', async () => {
  const app = await start();
  try {
    const res = await report(app.port, 'idle', 'not-a-real-token-but-sure-looks-like-one');
    assert.equal(res.status, 401);
    assert.equal(JSON.parse(res.body).reason, 'unknown');
  } finally {
    await app.close();
  }
});

test('FORGED: a credential minted for someone else does not work here', async () => {
  const app = await start();
  try {
    // A credential from a DIFFERENT issuer is a valid-looking string and means
    // nothing to this server. This is the case that an unindexed secret would
    // pass and a registered grant does not.
    const other = createWitnessIssuer().issue();
    const res = await report(app.port, 'idle', other.token);
    assert.equal(res.status, 401);
  } finally {
    await app.close();
  }
});

test('EXPIRED: a real credential stops working when its window closes', async () => {
  const dir = musicPack();
  const bus = createBus();
  const settings = { directorToken: TOKEN, port: 0 } as never;
  const stage = createStage({ settings, bus, deck });
  const music = createMusicHolder(bus);
  // A one-millisecond window: real, registered, and immediately stale.
  const witness = createWitnessIssuer({ ttlMs: 1 });
  const server = createServer((rq, rs) => {
    handleStageRoute(rq, rs, { stage, bus, settings, music, witness, narrationDir: dir });
  });
  await new Promise<void>((resolve) => server.listen(0, LAN_IP, () => resolve()));
  const port = (server.address() as { port: number }).port;
  try {
    const grant = witness.issue();
    await new Promise((resolve) => setTimeout(resolve, 15));
    const res = await report(port, 'idle', grant.token);
    assert.equal(res.status, 401);
    assert.equal(JSON.parse(res.body).reason, 'expired', 'expiry is named, so the page knows to renew');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('LEGITIMATE: the audience page can report, and its report changes belief', async () => {
  const app = await start();
  try {
    // The credential arrives exactly as the page receives it: served with the
    // document, in a meta tag.
    const page = await req(app.port, '/stage');
    assert.equal(page.status, 200);
    const match = /name="stage-witness" content="([^"]+)"/.exec(page.body);
    assert.ok(match, 'the audience page is served a witness');
    const token = match![1];

    const started = await req(app.port, '/api/stage/music/control', {
      method: 'POST',
      body: JSON.stringify({ action: 'play' }),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(started.status, 200);
    const before = await req(app.port, '/api/stage/music/state', {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(JSON.parse(before.body).music.audible, false, 'accepted is not audible');

    const said = await report(app.port, 'playing', token);
    assert.equal(said.status, 200, 'a real witness is heard');
    const after = await req(app.port, '/api/stage/music/state', {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    const music = JSON.parse(after.body).music;
    assert.equal(music.phase, 'playing');
    assert.equal(music.audible, true, 'only the audience can promote accepted to audible');
  } finally {
    await app.close();
  }
});

test('RENEWAL: a page can replace an expired credential without reloading', async () => {
  const app = await start();
  try {
    const first = await req(app.port, '/api/stage/witness');
    assert.equal(first.status, 200);
    const a = JSON.parse(first.body);
    const second = await req(app.port, '/api/stage/witness');
    const b = JSON.parse(second.body);
    assert.notEqual(a.token, b.token, 'renewal issues a new credential, not the same one');
    // Both are distinct live grants; renewal does not silently resurrect the old.
    assert.equal((await report(app.port, 'idle', a.token)).status, 200);
    assert.equal((await report(app.port, 'idle', b.token)).status, 200);
  } finally {
    await app.close();
  }
});

// --- the read side -----------------------------------------------------------

test('ANONYMOUS: a stranger cannot READ the music state either', async () => {
  const app = await start();
  try {
    const res = await lan(app.port, `stagemind.local:${app.port}`, '/api/stage/music/state');
    assert.equal(res.status, 401, 'belief state names whether the room is muted or stopped');
  } finally {
    await app.close();
  }
});

test('a director can still read the music state', async () => {
  const app = await start();
  try {
    const res = await req(app.port, '/api/stage/music/state', {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(res.status, 200);
    assert.ok(JSON.parse(res.body).music);
  } finally {
    await app.close();
  }
});

test('a witness may DESCRIBE the bed but may never COMMAND it', async () => {
  const app = await start();
  try {
    const { token } = JSON.parse((await req(app.port, '/api/stage/witness')).body);
    // Present the witness on the control route, FROM THE LAN. From loopback this
    // would be a director request and the test would prove nothing at all.
    const play = await lan(app.port, `stagemind.local:${app.port}`, '/api/stage/music/control', {
      method: 'POST',
      body: JSON.stringify({ action: 'play' }),
      headers: { 'content-type': 'application/json', 'x-stage-witness': token },
    });
    assert.equal(play.status, 401, 'a describe-only credential cannot start a bed');
  } finally {
    await app.close();
  }
});

test('a junk report does not burn the witness it was sent with', async () => {
  const app = await start();
  try {
    const { token } = JSON.parse((await req(app.port, '/api/stage/witness')).body);
    const bad = await report(app.port, 'party-time', token);
    assert.equal(bad.status, 400, 'an unknown phase is refused');
    // A page with a bug must not lock itself out of the rest of its window.
    const good = await report(app.port, 'idle', token);
    assert.equal(good.status, 200, 'the credential survives a refused report');
  } finally {
    await app.close();
  }
});
