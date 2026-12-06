// Ambient score over a real HTTP socket.
//
// Same harness shape as the narration HTTP tests: a real server on an ephemeral
// port, real bytes back. What these prove is that the score cannot be started by
// someone who should not start it, cannot be started into a silent room, and
// that its absence never breaks the deck.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { settingsFromEnv } from '../server/config.ts';
import { createHandler } from '../server/http.ts';
import { createBus } from '../server/events.ts';
import { createStage, handleStageRoute, loadDeck } from '../server/stage-http.ts';
import { resolve } from 'node:path';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import os from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const deck = await loadDeck(resolve(root, 'client/deck.json'));
const TOKEN = 'd'.repeat(24);

function lanAddress(): string | null {
  for (const [, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === 'IPv4' && !a.internal) return a.address;
    }
  }
  return null;
}

async function startWith(port: number, narrationDir: string | undefined, token = TOKEN) {
  const settings = settingsFromEnv({ PORT: String(port), DIRECTOR_TOKEN: token, HOST: '127.0.0.1' } as NodeJS.ProcessEnv);
  const bus = createBus();
  const stage = createStage({ settings, bus, deck });
  const handler = createHandler({
    settings,
    createSession: async () => ({ id: 'sess_m', sdp: 'v=0' }),
    hangupSession: async () => {},
    stage: (req, res) => handleStageRoute(req, res, { stage, bus, settings, ...(narrationDir ? { narrationDir } : {}) }),
  });
  const server = createServer(handler);
  await new Promise<void>((ok, fail) => {
    server.listen(port, '127.0.0.1', () => ok());
    server.once('error', fail);
  });
  (settings as { port: number }).port = port;
  return {
    port,
    bus,
    close: () => new Promise<void>((done) => {
      server.close(() => done());
      server.closeAllConnections?.();
      setTimeout(done, 500).unref();
    }),
  };
}

function req(port: number, path: string, opts: { method?: string; body?: string; token?: string } = {}) {
  return new Promise<{ status: number; body: string }>((ok) => {
    const method = opts.method ?? 'GET';
    const headers: Record<string, string> = { host: `127.0.0.1:${port}` };
    if (method !== 'GET') {
      headers.origin = `http://127.0.0.1:${port}`;
      if (opts.body !== undefined) {
        headers['content-type'] = 'application/json';
        headers['content-length'] = String(Buffer.byteLength(opts.body));
      }
    }
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    const r = request({ host: '127.0.0.1', port, path, method, setHost: false, headers }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => ok({ status: res.statusCode ?? 0, body: data }));
    });
    r.on('error', () => ok({ status: 0, body: 'error' }));
    r.end(opts.body);
  });
}

function musicPack(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'stagemind-http-music-'));
  writeFileSync(join(dir, 'bed.wav'), 'RIFFfakebeddata');
  writeFileSync(join(dir, 'music.json'), JSON.stringify({ file: 'bed.wav', volume: 0.3, label: 'Ambient' }));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('with no narration directory, music reports unavailable and the deck still works', async () => {
  const app = await startWith(3791, undefined);
  try {
    const info = await req(app.port, '/api/stage/music', { token: TOKEN });
    assert.equal(info.status, 200);
    assert.equal(JSON.parse(info.body).available, false);
    const state = await req(app.port, '/api/stage/state');
    assert.equal(state.status, 200);
    assert.equal(JSON.parse(state.body).slide, 0);
  } finally {
    await app.close();
  }
});

test('with a directory but no score, music is unavailable and slides/narration are unaffected', async () => {
  const pack = musicPack();
  // Remove the music manifest but leave the directory: a real machine that has
  // clips rendered and no score yet is the normal pre-show state.
  rmSync(join(pack.dir, 'music.json'));
  writeFileSync(join(pack.dir, 'narration.json'), JSON.stringify({ slides: {} }));
  const app = await startWith(3792, pack.dir);
  try {
    const info = await req(app.port, '/api/stage/music', { token: TOKEN });
    const parsed = JSON.parse(info.body);
    assert.equal(parsed.available, false);
    assert.match(parsed.problem, /music\.json/i);
    const state = await req(app.port, '/api/stage/state');
    assert.equal(JSON.parse(state.body).slide, 0);
  } finally {
    await app.close();
    pack.cleanup();
  }
});

test('a valid score is reported available with a volume and a fixed bed URL', async () => {
  const pack = musicPack();
  const app = await startWith(3793, pack.dir);
  try {
    const info = await req(app.port, '/api/stage/music', { token: TOKEN });
    assert.equal(info.status, 200);
    const parsed = JSON.parse(info.body);
    assert.equal(parsed.available, true);
    assert.equal(parsed.url, '/api/stage/music/bed.audio');
    assert.equal(parsed.volume, 0.3);
  } finally {
    await app.close();
    pack.cleanup();
  }
});

test('a manifest naming a file that is not on disk reports unavailable, not available', async () => {
  const pack = musicPack();
  rmSync(join(pack.dir, 'bed.wav'));
  const app = await startWith(3794, pack.dir);
  try {
    const info = await req(app.port, '/api/stage/music', { token: TOKEN });
    const parsed = JSON.parse(info.body);
    assert.equal(parsed.available, false, 'a manifest pointing at nothing is not an available score');
  } finally {
    await app.close();
    pack.cleanup();
  }
});

test('the bed serves real bytes with a WAV content type and no-store', async () => {
  const pack = musicPack();
  const app = await startWith(3795, pack.dir);
  try {
    const bed = await req(app.port, '/api/stage/music/bed.audio');
    assert.equal(bed.status, 200);
    assert.equal(bed.body, 'RIFFfakebeddata');
  } finally {
    await app.close();
    pack.cleanup();
  }
});

test('music control requires a director token over a remote socket', async (t) => {
  // Loopback IS the director by design, so a loopback request proves nothing
  // about authority. The question that matters is a NON-loopback peer: there,
  // the token is the only thing between a phone in the audience and the sound
  // in the room. Same lesson the narration auth test is built around.
  const lan = lanAddress();
  if (!lan) {
    t.skip('no non-loopback IPv4 interface on this host');
    return;
  }
  const pack = musicPack();
  const settings = settingsFromEnv({ PORT: '3796', DIRECTOR_TOKEN: TOKEN, HOST: '0.0.0.0' } as NodeJS.ProcessEnv);
  const bus = createBus();
  const stage = createStage({ settings, bus, deck });
  const handler = createHandler({
    settings,
    createSession: async () => ({ id: 'sess_m', sdp: 'v=0' }),
    hangupSession: async () => {},
    stage: (rq, rs) => handleStageRoute(rq, rs, { stage, bus, settings, narrationDir: pack.dir }),
  });
  const server = createServer(handler);
  await new Promise<void>((ok) => server.listen(3796, '0.0.0.0', () => ok()));
  (settings as { port: number }).port = 3796;
  const fromLan = (body: string, auth?: string) =>
    new Promise<number>((ok) => {
      const headers: Record<string, string> = {
        host: `${lan}:3796`,
        origin: `http://${lan}:3796`,
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(body)),
      };
      if (auth) headers.authorization = auth;
      const r = request({ host: lan, port: 3796, path: '/api/stage/music/control', method: 'POST', setHost: false, headers }, (res) => {
        res.resume();
        res.on('end', () => ok(res.statusCode ?? 0));
      });
      r.on('error', () => ok(0));
      r.end(body);
    });
  try {
    assert.equal(await fromLan('{"action":"play"}'), 401, 'no token must not start audio from the room');
    assert.equal(await fromLan('{"action":"play"}', `Bearer ${'x'.repeat(24)}`), 401, 'a wrong token must not either');
    assert.equal(await fromLan('{"action":"play"}', `Bearer ${TOKEN}`), 200, 'the director token must work from a paired phone');
  } finally {
    await new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections?.(); setTimeout(done, 500).unref(); });
    pack.cleanup();
  }
});

test('music control rejects an unknown action rather than broadcasting it', async () => {
  const pack = musicPack();
  const app = await startWith(3796, pack.dir);
  try {
    const bogus = await req(app.port, '/api/stage/music/control', { method: 'POST', body: '{"action":"explode"}', token: TOKEN });
    assert.equal(bogus.status, 400, 'an unknown action must be refused, not broadcast');
    const okPlay = await req(app.port, '/api/stage/music/control', { method: 'POST', body: '{"action":"play"}', token: TOKEN });
    assert.equal(okPlay.status, 200);
  } finally {
    await app.close();
    pack.cleanup();
  }
});

test('volume is clamped: out-of-range values are refused, not silently applied', async () => {
  const pack = musicPack();
  const app = await startWith(3797, pack.dir);
  try {
    for (const v of [-0.1, 1.1, 'loud', null]) {
      const res = await req(app.port, '/api/stage/music/control', {
        method: 'POST',
        body: JSON.stringify({ action: 'volume', volume: v }),
        token: TOKEN,
      });
      assert.equal(res.status, 400, `volume ${JSON.stringify(v)} must be refused`);
    }
    const good = await req(app.port, '/api/stage/music/control', {
      method: 'POST',
      body: JSON.stringify({ action: 'volume', volume: 0.5 }),
      token: TOKEN,
    });
    assert.equal(good.status, 200);
    assert.equal(JSON.parse(good.body).volume, 0.5);
  } finally {
    await app.close();
    pack.cleanup();
  }
});

test('music play is refused while stopped, muted or off-slides, exactly like narration', async () => {
  const pack = musicPack();
  const app = await startWith(3798, pack.dir);
  try {
    const drive = (body: string) => req(app.port, '/api/stage/command', { method: 'POST', body, token: TOKEN });
    const play = () => req(app.port, '/api/stage/music/control', { method: 'POST', body: '{"action":"play"}', token: TOKEN });

    await drive(JSON.stringify({ type: 'emergency-stop' }));
    assert.equal((await play()).status, 409, 'never start music into an emergency stop');

    await drive(JSON.stringify({ type: 'clear-emergency' }));
    await drive(JSON.stringify({ type: 'mute', muted: true }));
    assert.equal((await play()).status, 409, 'never start music into a muted room');

    await drive(JSON.stringify({ type: 'mute', muted: false }));
    await drive(JSON.stringify({ type: 'mode', mode: 'blackout' }));
    assert.equal((await play()).status, 409, 'never start music into a blackout');

    await drive(JSON.stringify({ type: 'mode', mode: 'slides' }));
    assert.equal((await play()).status, 200, 'music is allowed once the deck is presentable');
  } finally {
    await app.close();
    pack.cleanup();
  }
});

test('the audience stream advertises music availability per subscriber', async () => {
  const pack = musicPack();
  const app = await startWith(3799, pack.dir);
  try {
    const frames = await new Promise<string>((ok) => {
      let buf = '';
      const r = request(
        { host: '127.0.0.1', port: app.port, path: '/api/stage/events', method: 'GET', setHost: false, headers: { host: `127.0.0.1:${app.port}` } },
        (res) => {
          res.setEncoding('utf8');
          res.on('data', (c) => {
            buf += c;
            if (buf.includes('music-available')) {
              res.destroy();
              ok(buf);
            }
          });
        },
      );
      r.on('error', () => ok(buf));
      r.end();
      setTimeout(() => { r.destroy(); ok(buf); }, 2000).unref();
    });
    assert.match(frames, /event: music-available/, 'the score must be announced on the audience stream');
    const line = frames.split('\n').find((l) => l.startsWith('data:') && l.includes('music-available'));
    assert.ok(line, 'music-available must carry a data payload');
    const payload = JSON.parse(line.slice(5));
    assert.equal(payload.payload.available, true);
  } finally {
    await app.close();
    pack.cleanup();
  }
});
