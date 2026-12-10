// The audio acknowledgement, over a real HTTP socket.
//
// These are the tests issue #7 actually needs: not "does the source contain a
// route", but "does a press on the remote produce a truthful answer, and does a
// report from the audience browser change what the server tells everyone else".
//
// The distinction under test throughout: ACCEPTED is not PLAYING. The server can
// broadcast a play verb and it can believe it; only the audience client can
// confirm the bed is sounding, and until it does, no reader may be told "playing".

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { settingsFromEnv } from '../server/config.ts';
import { createHandler } from '../server/http.ts';
import { createBus } from '../server/events.ts';
import { createMusicHolder, createStage, handleStageRoute, loadDeck } from '../server/stage-http.ts';
import { resolve } from 'node:path';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const deck = await loadDeck(resolve(root, 'client/deck.json'));
const TOKEN = 'a'.repeat(24);

function musicPack(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'stagemind-ack-'));
  writeFileSync(join(dir, 'bed.wav'), 'RIFFfakebeddata');
  writeFileSync(join(dir, 'music.json'), JSON.stringify({ file: 'bed.wav', volume: 0.3, label: 'Ambient' }));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

async function startWith(port: number, narrationDir?: string) {
  const settings = settingsFromEnv({ PORT: String(port), DIRECTOR_TOKEN: TOKEN, HOST: '127.0.0.1' } as NodeJS.ProcessEnv);
  const bus = createBus();
  const stage = createStage({ settings, bus, deck });
  const music = createMusicHolder(bus);
  const handler = createHandler({
    settings,
    createSession: async () => ({ id: 'sess_m', sdp: 'v=0' }),
    hangupSession: async () => {},
    stage: (req, res) =>
      handleStageRoute(req, res, { stage, bus, settings, music, ...(narrationDir ? { narrationDir } : {}) }),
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
    close: () =>
      new Promise<void>((done) => {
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
      res.on('data', (c) => {
        data += c;
      });
      res.on('end', () => ok({ status: res.statusCode ?? 0, body: data }));
    });
    r.on('error', () => ok({ status: 0, body: 'error' }));
    r.end(opts.body);
  });
}

// A port per test keeps the file runnable in isolation as well as in the suite.
let port = 3830;

test('a play press is ACCEPTED but reported as not-yet-audible', async () => {
  const pack = musicPack();
  const app = await startWith(port++, pack.dir);
  try {
    const res = await req(app.port, '/api/stage/music/control', {
      method: 'POST',
      token: TOKEN,
      body: JSON.stringify({ action: 'play' }),
    });
    assert.equal(res.status, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.ok, true);
    assert.equal(body.accepted, true, 'the verb was accepted');
    assert.equal(body.music.phase, 'starting', 'the phase is not "playing" yet');
    assert.equal(body.music.audible, false, 'nothing is audible before the audience confirms');
  } finally {
    await app.close();
    pack.cleanup();
  }
});

test('the audience client can promote starting -> playing, and only then is audible true', async () => {
  const pack = musicPack();
  const app = await startWith(port++, pack.dir);
  try {
    await req(app.port, '/api/stage/music/control', {
      method: 'POST',
      token: TOKEN,
      body: JSON.stringify({ action: 'play' }),
    });

    const report = await req(app.port, '/api/stage/music/report', {
      method: 'POST',
      body: JSON.stringify({ phase: 'playing', volume: 0.4 }),
    });
    assert.equal(report.status, 200, 'the audience client needs no director token');
    const after = JSON.parse(report.body).music;
    assert.equal(after.phase, 'playing');
    assert.equal(after.audible, true, 'only a confirmed playing is audible');
    assert.equal(after.volume, 0.4);

    // And the read route agrees -- the remote and the director see one belief.
    const state = await req(app.port, '/api/stage/music/state', { token: TOKEN });
    assert.equal(state.status, 200);
    assert.equal(JSON.parse(state.body).music.phase, 'playing');
  } finally {
    await app.close();
    pack.cleanup();
  }
});

test('a blocked report is surfaced with its reason, never as playing', async () => {
  const pack = musicPack();
  const app = await startWith(port++, pack.dir);
  try {
    await req(app.port, '/api/stage/music/control', {
      method: 'POST',
      token: TOKEN,
      body: JSON.stringify({ action: 'play' }),
    });
    const report = await req(app.port, '/api/stage/music/report', {
      method: 'POST',
      body: JSON.stringify({ phase: 'blocked', reason: 'audio locked' }),
    });
    assert.equal(report.status, 200);
    const body = JSON.parse(report.body).music;
    assert.equal(body.phase, 'blocked');
    assert.equal(body.reason, 'audio locked');
    assert.equal(body.audible, false);
  } finally {
    await app.close();
    pack.cleanup();
  }
});

test('a play on a latched stop is refused WITH the reason, not a bare failure', async () => {
  const pack = musicPack();
  const app = await startWith(port++, pack.dir);
  try {
    // Latch STOP through the real transition table.
    const stop = await req(app.port, '/api/stage/command', {
      method: 'POST',
      token: TOKEN,
      body: JSON.stringify({ type: 'emergency-stop' }),
    });
    assert.equal(stop.status, 200);

    const res = await req(app.port, '/api/stage/music/control', {
      method: 'POST',
      token: TOKEN,
      body: JSON.stringify({ action: 'play' }),
    });
    assert.equal(res.status, 409);
    const body = JSON.parse(res.body);
    assert.equal(body.reason, 'emergency stop is latched');
    assert.match(body.error, /emergency stop is latched/);
    assert.notEqual(body.music.phase, 'starting', 'a refusal must not look like progress');
  } finally {
    await app.close();
    pack.cleanup();
  }
});

test('a lie is refused: the client may not report playing while the stage is muted', async () => {
  const pack = musicPack();
  const app = await startWith(port++, pack.dir);
  try {
    await req(app.port, '/api/stage/command', {
      method: 'POST',
      token: TOKEN,
      body: JSON.stringify({ type: 'toggle-mute' }),
    });
    const res = await req(app.port, '/api/stage/music/report', {
      method: 'POST',
      body: JSON.stringify({ phase: 'playing' }),
    });
    assert.equal(res.status, 409, 'a muted stage cannot be reported as audible');
    assert.match(JSON.parse(res.body).error, /muted/);
  } finally {
    await app.close();
    pack.cleanup();
  }
});

test('stop is always honoured, and a silent room is reported as such', async () => {
  const pack = musicPack();
  const app = await startWith(port++, pack.dir);
  try {
    await req(app.port, '/api/stage/music/control', { method: 'POST', token: TOKEN, body: JSON.stringify({ action: 'play' }) });
    await req(app.port, '/api/stage/music/report', { method: 'POST', body: JSON.stringify({ phase: 'playing' }) });

    const off = await req(app.port, '/api/stage/music/control', {
      method: 'POST',
      token: TOKEN,
      body: JSON.stringify({ action: 'stop' }),
    });
    assert.equal(off.status, 200);
    const body = JSON.parse(off.body).music;
    assert.equal(body.phase, 'stopped');
    assert.equal(body.audible, false);
  } finally {
    await app.close();
    pack.cleanup();
  }
});

test('a malformed report is refused rather than silently stored', async () => {
  const pack = musicPack();
  const app = await startWith(port++, pack.dir);
  try {
    const bad = await req(app.port, '/api/stage/music/report', {
      method: 'POST',
      body: JSON.stringify({ phase: 'exploded' }),
    });
    assert.equal(bad.status, 400);

    const nanVolume = await req(app.port, '/api/stage/music/report', {
      method: 'POST',
      body: JSON.stringify({ phase: 'idle', volume: 'loud' }),
    });
    // A non-numeric volume is ignored, not coerced to NaN and not fatal.
    assert.equal(nanVolume.status, 200);
    const music = JSON.parse(nanVolume.body).music;
    assert.equal(Number.isNaN(music.volume), false);
  } finally {
    await app.close();
    pack.cleanup();
  }
});

test('a play with no music asset is refused and names the missing asset', async () => {
  const app = await startWith(port++, undefined);
  try {
    const res = await req(app.port, '/api/stage/music/control', {
      method: 'POST',
      token: TOKEN,
      body: JSON.stringify({ action: 'play' }),
    });
    assert.equal(res.status, 409);
    assert.match(JSON.parse(res.body).error, /no music asset is configured/);
  } finally {
    await app.close();
  }
});

test('a music transition reaches a real SSE subscriber, so a phone learns of it', async () => {
  const pack = musicPack();
  const app = await startWith(port++, pack.dir);
  const teardown: Array<() => void> = [];
  try {
    // Subscribe the way a phone actually does: a real GET on the event stream.
    // A callback-shaped fake would prove the bus publishes; a socket proves a
    // PAIRED CLIENT receives, which is what the remote relies on.
    const frames = await openSse(app.port, '/api/stage/events', teardown);

    await req(app.port, '/api/stage/music/control', { method: 'POST', token: TOKEN, body: JSON.stringify({ action: 'play' }) });
    const first = await frames.waitFor('music-state');
    // The wire carries observable phases only; "starting" is server belief.
    assert.equal(first.phase, 'idle', 'starting must not go on the wire as an observation');

    await req(app.port, '/api/stage/music/report', { method: 'POST', body: JSON.stringify({ phase: 'playing' }) });
    const second = await frames.waitFor('music-state');
    assert.equal(second.phase, 'playing');
  } finally {
    for (const off of teardown) off();
    await app.close();
    pack.cleanup();
  }
});

/** Open a real SSE connection and collect named events until closed. */
function openSse(port: number, path: string, teardown: Array<() => void>) {
  const queues = new Map<string, Array<Record<string, unknown>>>();
  const waiters = new Map<string, Array<(v: Record<string, unknown>) => void>>();
  let buffer = '';

  const r = request({ host: '127.0.0.1', port, path, method: 'GET', setHost: false, headers: { host: `127.0.0.1:${port}` } }, (res) => {
    res.setEncoding('utf8');
    res.on('data', (chunk: string) => {
      buffer += chunk;
      // SSE frames are separated by a blank line.
      let cut: number;
      while ((cut = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        let name = 'message';
        let data = '';
        for (const line of frame.split('\n')) {
          if (line.startsWith('event:')) name = line.slice(6).trim();
          else if (line.startsWith('data:')) data += line.slice(5).trim();
        }
        if (!data) continue;
        let payload: Record<string, unknown>;
        try {
          payload = JSON.parse(data);
        } catch {
          continue;
        }
        const wait = waiters.get(name)?.shift();
        if (wait) wait((payload.payload as Record<string, unknown>) ?? payload);
        else {
          const q = queues.get(name) ?? [];
          q.push((payload.payload as Record<string, unknown>) ?? payload);
          queues.set(name, q);
        }
      }
    });
  });
  r.end();
  teardown.push(() => r.destroy());

  return {
    waitFor(name: string): Promise<Record<string, unknown>> {
      const queued = queues.get(name)?.shift();
      if (queued) return Promise.resolve(queued);
      return new Promise((ok, fail) => {
        const list = waiters.get(name) ?? [];
        list.push(ok);
        waiters.set(name, list);
        setTimeout(() => fail(new Error(`timed out waiting for "${name}"`)), 4000).unref();
      });
    },
  };
}
