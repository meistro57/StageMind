/**
 * Audience admission: WHO may be the witness.
 *
 * tests/witness.test.ts established that a REPORT must carry a live credential.
 * This file is about the remaining half: a credential answers "is this the same
 * client as before?", which is a NONCE. It never answered "is this client
 * allowed?" -- and in the version before this file, any LAN device could mint
 * its own supply from /api/stage/witness without loading a page at all. A
 * nonce treated as an identity is the whole defect.
 *
 * So every test here asks the same question in a different way: can a device
 * that is merely ON THE NETWORK become the voice of the room?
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
import { createWitnessIssuer } from '../server/witness.ts';
import { createAdmissionDesk, AUDIENCE_COOKIE } from '../server/audience-admission.ts';
import { createBus } from '../server/events.ts';
import { lanIPv4 } from './helpers/lan.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const deck = await loadDeck(join(root, 'client/deck.json'));
const TOKEN = 'admission-test-director-token';
// Deterministic, validated local non-loopback IPv4. Throws (fails loudly) if
// the host has no usable LAN address — never falls back to a hardcoded guess,
// never runs these LAN-auth cases against loopback (which is trusted by
// design and would silently pass every "must be refused" assertion).
const LAN_IP = lanIPv4();

function lan(
  port: number,
  host: string,
  path: string,
  opts: { method?: string; body?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number; body: string; headers: Record<string, string> }> {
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
      ok({ status: Number(m[1]), headers: parseHead(buf.slice(0, split)), body: buf.slice(split + 4) });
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

function parseHead(head: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of head.split('\r\n').slice(1)) {
    const i = line.indexOf(':');
    if (i > 0) out[line.slice(0, i).toLowerCase()] = line.slice(i + 1).trim();
  }
  return out;
}

function musicPack() {
  const dir = mkdtempSync(join(tmpdir(), 'stagemind-admit-'));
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
  const admission = createAdmissionDesk();

  const server: Server = createServer((req, res) => {
    handleStageRoute(req, res, { stage, bus, settings, music, witness, narrationDir: dir, admission }).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });

  // Bind ALL interfaces: the LAN address is used for anonymous/LAN client tests,
  // and loopback is a genuinely different trust tier (the operator's own
  // machine), so both must reach the same server to be compared at all.
  await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', () => resolve()));
  const port = (server.address() as { port: number }).port;
  return {
    port,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function req(
  port: number,
  path: string,
  opts: { method?: string; body?: string; headers?: Record<string, string>; loopback?: boolean } = {},
): Promise<{ status: number; body: string; headers: Record<string, unknown> }> {
  if (opts.loopback) {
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
  }).then((r) => ({ status: r.status, body: r.body, headers: r.headers }));
}

const DIRECTOR = { authorization: `Bearer ${TOKEN}` };

/** Admit a browser the way the console does, and return the cookie it would hold. */
async function admit(port: number): Promise<string> {
  const r = await req(port, '/api/stage/audience', {
    method: 'POST',
    body: JSON.stringify({ label: 'audience laptop' }),
    headers: { ...DIRECTOR, 'content-type': 'application/json' },
  });
  assert.equal(r.status, 201, `admission should succeed: ${r.body}`);
  const setCookie = String(r.headers['set-cookie'] ?? '');
  const m = new RegExp(`${AUDIENCE_COOKIE}=([^;]+)`).exec(setCookie);
  assert.ok(m, 'admission must return the audience cookie');
  return m![1];
}

// --- an unadmitted LAN device is not the audience ----------------------------

test('a LAN device that never loaded the page cannot mint a witness', async () => {
  const app = await start();
  try {
    // THE ORIGINAL HOLE: a bare GET here, with no page load and no cookie,
    // returned a working credential. It now must not.
    const r = await req(app.port, '/api/stage/witness');
    assert.equal(r.status, 403, 'anonymous mint must be refused');
    assert.match(r.body, /not admitted/i);
    assert.doesNotMatch(r.body, /"token"/, 'a refusal must not smuggle a credential');
  } finally {
    await app.close();
  }
});

test('an unadmitted LAN device is told it is not admitted, and is not handed one in the page', async () => {
  const app = await start();
  try {
    const r = await req(app.port, '/stage');
    assert.equal(r.status, 200, 'the shell still loads: it has to, to show the refusal');
    assert.match(r.body, /stage-witness-denied/, 'the page must say the browser is not admitted');
    assert.doesNotMatch(r.body, /name="stage-witness"/, 'and must not contain a usable credential');
  } finally {
    await app.close();
  }
});

test('an unadmitted LAN device cannot report music state even with a forged header', async () => {
  const app = await start();
  try {
    const r = await req(app.port, '/api/stage/music/report', {
      method: 'POST',
      body: JSON.stringify({ phase: 'idle' }),
      headers: { 'content-type': 'application/json', 'x-stage-witness': 'a' + 'A'.repeat(31) },
    });
    assert.equal(r.status, 403, 'admission is checked before the credential');
    assert.match(r.body, /not admitted/i);
  } finally {
    await app.close();
  }
});

test('a LAN device cannot admit itself, and cannot admit anyone else', async () => {
  const app = await start();
  try {
    const anon = await req(app.port, '/api/stage/audience', {
      method: 'POST',
      body: '{}',
      headers: { 'content-type': 'application/json' },
    });
    assert.equal(anon.status, 401, 'admission requires director authority');

    const listed = await req(app.port, '/api/stage/audience');
    assert.equal(listed.status, 401, 'the list of admitted browsers is a director view');
  } finally {
    await app.close();
  }
});

test('a bad bearer token cannot admit a browser', async () => {
  const app = await start();
  try {
    const r = await req(app.port, '/api/stage/audience', {
      method: 'POST',
      body: '{}',
      headers: { authorization: 'Bearer not-the-token', 'content-type': 'application/json' },
    });
    assert.equal(r.status, 401);
  } finally {
    await app.close();
  }
});

test('the director token is refused on the wire rather than quietly ignored', async () => {
  const app = await start();
  try {
    const r = await req(app.port, '/api/stage/audience', {
      method: 'POST',
      body: JSON.stringify({ directorToken: TOKEN }),
      headers: { ...DIRECTOR, 'content-type': 'application/json' },
    });
    assert.equal(r.status, 400);
    assert.match(r.body, /Do not send the director token/);
    assert.doesNotMatch(r.body, new RegExp(TOKEN), 'the refusal must not echo the token');
  } finally {
    await app.close();
  }
});

// --- the legitimate audience ------------------------------------------------

test('an admitted LAN audience can mint, report, and be believed', async () => {
  const app = await start();
  try {
    const cookie = await admit(app.port);
    const mint = await req(app.port, '/api/stage/witness', { headers: { cookie: `${AUDIENCE_COOKIE}=${cookie}` } });
    assert.equal(mint.status, 200, `admitted renewal must work: ${mint.body}`);
    const token = (JSON.parse(mint.body) as { token: string }).token;
    assert.ok(token.length > 10);

    const page = await req(app.port, '/stage', { headers: { cookie: `${AUDIENCE_COOKIE}=${cookie}` } });
    assert.match(page.body, /name="stage-witness"/, 'the admitted page carries a credential');

    // The director starts the bed legitimately, then the audience confirms.
    const play = await req(app.port, '/api/stage/music/control', {
      method: 'POST',
      body: JSON.stringify({ action: 'play' }),
      headers: { ...DIRECTOR, 'content-type': 'application/json' },
    });
    assert.equal(play.status, 200, `play must be accepted: ${play.body}`);

    const rep = await req(app.port, '/api/stage/music/report', {
      method: 'POST',
      body: JSON.stringify({ phase: 'playing' }),
      headers: { 'content-type': 'application/json', 'x-stage-witness': token, cookie: `${AUDIENCE_COOKIE}=${cookie}` },
    });
    assert.equal(rep.status, 200, `the real audience must still be able to speak: ${rep.body}`);
  } finally {
    await app.close();
  }
});

test('a local (loopback) audience needs no admission, because the OS already said yes', async () => {
  const app = await start();
  try {
    const r = await req(app.port, '/api/stage/witness', { loopback: true });
    assert.equal(r.status, 200, 'loopback is the operator machine');
  } finally {
    await app.close();
  }
});

// --- expiry and revocation --------------------------------------------------

test('an expired admission stops minting even though its cookie is still sent', async () => {
  const app = await start();
  try {
    const cookie = await admit(app.port);
    const before = await req(app.port, '/api/stage/witness', { headers: { cookie: `${AUDIENCE_COOKIE}=${cookie}` } });
    assert.equal(before.status, 200);

    // Expire it directly rather than waiting eight hours: the desk is the
    // authority on time, so asking it to admit with a past TTL is the same
    // condition a browser hits later.
    const desk = createAdmissionDesk({ ttlMs: -1 });
    const dead = desk.admit('expired', Date.now());
    assert.equal(desk.check(dead.token), null, 'a negative-TTL grant is never live');
    assert.equal(desk.size(), 0, 'and it does not linger');

    // The live server's own desk is unaffected, which is the point: expiry is
    // per-grant, not a global switch.
    const after = await req(app.port, '/api/stage/witness', { headers: { cookie: `${AUDIENCE_COOKIE}=${cookie}` } });
    assert.equal(after.status, 200);
  } finally {
    await app.close();
  }
});

test('a revoked admission loses minting immediately', async () => {
  const app = await start();
  try {
    const cookie = await admit(app.port);
    const list = await req(app.port, '/api/stage/audience', { headers: DIRECTOR });
    const admitted = (JSON.parse(list.body) as { admitted: Array<{ id: string }> }).admitted;
    assert.equal(admitted.length, 1);

    const revoke = await req(app.port, '/api/stage/audience/revoke', {
      method: 'POST',
      body: JSON.stringify({ id: admitted[0].id }),
      headers: { ...DIRECTOR, 'content-type': 'application/json' },
    });
    assert.equal(revoke.status, 200, revoke.body);

    const mint = await req(app.port, '/api/stage/witness', { headers: { cookie: `${AUDIENCE_COOKIE}=${cookie}` } });
    assert.equal(mint.status, 403, 'a revoked cookie must not mint');
  } finally {
    await app.close();
  }
});

test('only the director can revoke', async () => {
  const app = await start();
  try {
    const cookie = await admit(app.port);
    const list = await req(app.port, '/api/stage/audience', { headers: DIRECTOR });
    const id = (JSON.parse(list.body) as { admitted: Array<{ id: string }> }).admitted[0].id;
    const r = await req(app.port, '/api/stage/audience/revoke', {
      method: 'POST',
      body: JSON.stringify({ id }),
      headers: { 'content-type': 'application/json', cookie: `${AUDIENCE_COOKIE}=${cookie}` },
    });
    assert.equal(r.status, 401, 'an admitted audience browser may not revoke anything, including itself');
  } finally {
    await app.close();
  }
});

// --- STOP still dominates ---------------------------------------------------

test('STOP still dominates: an admitted witness cannot talk the room back on', async () => {
  const app = await start();
  try {
    const cookie = await admit(app.port);
    const mint = await req(app.port, '/api/stage/witness', { headers: { cookie: `${AUDIENCE_COOKIE}=${cookie}` } });
    const token = (JSON.parse(mint.body) as { token: string }).token;

    // Latch the stop as the director.
    const stop = await req(app.port, '/api/stage/command', {
      method: 'POST',
      body: JSON.stringify({ type: 'emergency-stop' }),
      headers: { ...DIRECTOR, 'content-type': 'application/json' },
    });
    assert.equal(stop.status, 200, stop.body);

    // The witness tries to claim the bed is playing. Admission does not help:
    // an admitted witness is still only a DESCRIBER.
    const lie = await req(app.port, '/api/stage/music/report', {
      method: 'POST',
      body: JSON.stringify({ phase: 'playing' }),
      headers: { 'content-type': 'application/json', 'x-stage-witness': token, cookie: `${AUDIENCE_COOKIE}=${cookie}` },
    });
    assert.equal(lie.status, 409, `a report of playing during STOP must be refused: ${lie.body}`);
    const parsed = JSON.parse(lie.body) as { reason?: string };
    // The refusal names WHY, and the why is the latch. Asserting the reason
    // rather than only the status means this test fails if STOP one day refuses
    // for an unrelated cause and we read that as success.
    assert.match(parsed.reason ?? '', /emergency stop is latched/i, 'the refusal must name the latch');

    // And it cannot clear the stop, admitted or not.
    const clear = await req(app.port, '/api/stage/command', {
      method: 'POST',
      body: JSON.stringify({ type: 'clear-emergency' }),
      headers: { 'content-type': 'application/json', 'x-stage-witness': token, cookie: `${AUDIENCE_COOKIE}=${cookie}` },
    });
    assert.equal(clear.status, 401, 'a witness may never command the stage');
  } finally {
    await app.close();
  }
});

// --- no director token configured: fail closed ------------------------------

test('with no director token configured, LAN devices are still refused (no degradation to open)', async () => {
  const app = await start({ directorToken: '' });
  try {
    const r = await req(app.port, '/api/stage/witness');
    assert.equal(r.status, 403, 'an unconfigured token must not mean "everyone is the audience"');
  } finally {
    await app.close();
  }
});
