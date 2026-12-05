import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { settingsFromEnv } from '../server/config.ts';
import { createHandler } from '../server/http.ts';
import { createBus } from '../server/events.ts';
import { createStage, handleStageRoute, loadDeck } from '../server/stage-http.ts';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------------------
// Phase 2 HTTP surface, exercised over a real socket on an ephemeral port.
// No API key, no provider call: the session creator is a stub, and every stage
// route is local. The audience/director split is asserted against live bytes.
// ---------------------------------------------------------------------------

const root = fileURLToPath(new URL('../', import.meta.url));
const deck = await loadDeck(resolve(root, 'client/deck.json'));

async function start(overrides: Record<string, string> = {}) {
  const settings = settingsFromEnv({ PORT: '3032', ...overrides } as NodeJS.ProcessEnv);
  const bus = createBus();
  const stage = createStage({ settings, bus, deck });
  const handler = createHandler({
    settings,
    createSession: async () => ({ id: 'sess_x', sdp: 'v=0\r\nanswer' }),
    hangupSession: async () => {},
    stage: (req, res) => handleStageRoute(req, res, { stage, bus, settings }),
  });
  const server = createServer(handler);
  const port = await new Promise<number>((ok) =>
    server.listen(0, '127.0.0.1', () => ok((server.address() as { port: number }).port)),
  );
  (settings as { port: number }).port = port;
  (settings as { origin: string }).origin = `http://127.0.0.1:${port}`;
  return {
    base: `http://127.0.0.1:${port}`,
    stage,
    bus,
    close: () =>
      new Promise<void>((done) => {
        // An open SSE connection keeps the server from closing. Give it a moment,
        // then force it: a test server must never outlive its test.
        server.close(() => done());
        server.closeAllConnections?.();
        setTimeout(done, 500).unref();
      }),
  };
}

async function post(base: string, body: unknown, headers: Record<string, string> = {}) {
  return fetch(base + '/api/stage/command', {
    method: 'POST',
    // Phase 1's handler enforces an exact-origin check on every POST, and that
    // must keep applying to Phase 2 routes. A real browser always sends Origin,
    // so the test does too rather than weakening the check.
    headers: { 'content-type': 'application/json', origin: base, ...headers },
    body: JSON.stringify(body),
  });
}

test('the stage index serves both views without a key', async () => {
  const app = await start();
  try {
    for (const path of ['/stage', '/director']) {
      const res = await fetch(app.base + path);
      assert.equal(res.status, 200, `${path} must load`);
      assert.match(res.headers.get('content-type') ?? '', /text\/html/);
      const html = await res.text();
      assert.match(html, /StageMind/);
    }
    // The audience page must not ship a command-sending script.
    const audience = await (await fetch(app.base + '/stage')).text();
    assert.ok(!audience.includes('director.js'), 'the audience view must never load the director script');
  } finally {
    await app.close();
  }
});

test('GET /api/stage/state returns the audience projection, with no notes field', async () => {
  const app = await start();
  try {
    const res = await fetch(app.base + '/api/stage/state');
    assert.equal(res.status, 200);
    const state = await res.json();
    assert.equal(state.slide, 0);
    assert.equal(state.mode, 'slides');
    assert.equal(state.stopped, false);
    assert.ok(!('notes' in state));
    assert.ok(!JSON.stringify(state).toLowerCase().includes('notes'));
  } finally {
    await app.close();
  }
});

test('a command from loopback is accepted and applies to the shared state', async () => {
  const app = await start();
  try {
    const res = await post(app.base, { type: 'next' });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.changed, true);
    assert.equal(body.state.slide, 1);

    const now = await (await fetch(app.base + '/api/stage/state')).json();
    assert.equal(now.slide, 1, 'the shared state must reflect the command, not just the response');
  } finally {
    await app.close();
  }
});

test('a refused command is 409 with a reason, and the state does not move', async () => {
  const app = await start();
  try {
    // Slide 0: previous is refused.
    const res = await post(app.base, { type: 'previous' });
    assert.equal(res.status, 409);
    const body = await res.json();
    assert.equal(body.changed, false);
    assert.match(body.refused, /first slide/);
    assert.equal(body.state.slide, 0);

    const now = await (await fetch(app.base + '/api/stage/state')).json();
    assert.equal(now.slide, 0);
    assert.equal(now.revision, 0, 'a refusal must not advance the revision');
  } finally {
    await app.close();
  }
});

test('a malformed command is 400 and an oversize one is 413', async () => {
  const app = await start();
  try {
    const bad = await fetch(app.base + '/api/stage/command', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: app.base },
      body: '{not json',
    });
    assert.equal(bad.status, 400);

    const unknown = await post(app.base, { type: 'self-destruct' });
    assert.equal(unknown.status, 400);

    const huge = await post(app.base, { type: 'next', pad: 'x'.repeat(5000) });
    assert.equal(huge.status, 413);
  } finally {
    await app.close();
  }
});

test('emergency stop over HTTP latches: subsequent next is refused', async () => {
  const app = await start();
  try {
    const postCmd = (body: unknown) => post(app.base, body);

    const stop = await postCmd({ type: 'emergency-stop' });
    assert.equal(stop.status, 200);
    let state = (await stop.json()).state;
    assert.equal(state.stopped, true);
    assert.equal(state.mode, 'blackout');
    assert.equal(state.muted, true);

    const blocked = await postCmd({ type: 'next' });
    assert.equal(blocked.status, 409, 'a move while stopped must be refused, not silently applied');
    assert.match((await blocked.json()).refused, /latched/);

    const clear = await postCmd({ type: 'clear-emergency' });
    assert.equal(clear.status, 200);
    state = (await clear.json()).state;
    assert.equal(state.stopped, false);
    assert.equal(state.mode, 'slides');

    const after = await postCmd({ type: 'next' });
    assert.equal(after.status, 200, 'controls work again after a clear');
  } finally {
    await app.close();
  }
});

test('notes are director-only over the wire', async () => {
  const app = await start();
  try {
    const res = await fetch(app.base + '/api/stage/notes?slide=0');
    assert.equal(res.status, 200, 'loopback is a director');
    const body = await res.json();
    assert.equal(typeof body.notes, 'string');
    assert.ok(body.notes.length > 0);

    const missing = await fetch(app.base + '/api/stage/notes?slide=9999');
    assert.equal(missing.status, 404);
  } finally {
    await app.close();
  }
});

test('with a director token configured, an unauthenticated remote-shaped request is refused', async () => {
  // The test client is loopback, so it is trusted. We assert the negative path
  // at the function level in tests/stage.test.ts, and here we assert the server
  // still requires the token when it is set but the header is absent AND the
  // caller is not loopback -- simulated by checking the auth gate directly.
  const { authorizeDirector } = await import('../server/auth.ts');
  assert.equal(authorizeDirector({ token: 'x'.repeat(16), loopback: false }), 'refused');
  assert.equal(authorizeDirector({ token: 'x'.repeat(16), loopback: false, authorization: 'Bearer ' + 'x'.repeat(16) }), 'director');
});

test('the event stream delivers the current state immediately on connect', async () => {
  const app = await start();
  const controller = new AbortController();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const res = await fetch(app.base + '/api/stage/events', { signal: controller.signal });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/);

    reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    // Read until we have the first state frame. Bounded rather than waiting on
    // the stream: an open SSE connection never ends by itself.
    const deadline = Date.now() + 3000;
    while (!text.includes('event: state') && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    assert.match(text, /event: state/);
    const dataLine = text.split('\n').find((line) => line.startsWith('data: '));
    assert.ok(dataLine, 'a state frame must carry data');
    const payload = JSON.parse(dataLine!.slice('data: '.length));
    assert.equal(payload.payload.slide, 0);
    assert.ok(!JSON.stringify(payload).includes('notes'), 'the stream must never carry notes to an audience client');
  } finally {
    // Cancel the body BEFORE aborting and closing: a still-open reader keeps the
    // socket alive and the server never finishes closing.
    await reader?.cancel().catch(() => {});
    controller.abort();
    await app.close();
  }
});

test('a command is broadcast to subscribers so a second screen follows', async () => {
  const app = await start();
  const controller = new AbortController();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const res = await fetch(app.base + '/api/stage/events', { signal: controller.signal });
    reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    // Drain the initial frame first.
    const deadline0 = Date.now() + 3000;
    while (!text.includes('event: state') && Date.now() < deadline0) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    text = '';

    await post(app.base, { type: 'next' });

    // Read the broadcast that the command produced.
    const deadline = Date.now() + 3000;
    while (!text.includes('event: state') && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    assert.match(text, /event: state/, 'the command must be pushed to every subscriber');
    assert.match(text, /"slide":1/);
  } finally {
    await reader?.cancel().catch(() => {});
    controller.abort();
    await app.close();
  }
});

test('loadDeck rejects a malformed deck instead of trusting it', async () => {
  const { writeFile, mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'stagemind-deck-'));

  const bad = join(dir, 'bad.json');
  await writeFile(bad, '{ nope');
  await assert.rejects(() => loadDeck(bad), /not valid JSON/);

  const empty = join(dir, 'empty.json');
  await writeFile(empty, JSON.stringify({ slides: [] }));
  await assert.rejects(() => loadDeck(empty), /non-empty/);

  const noBody = join(dir, 'nobody.json');
  await writeFile(noBody, JSON.stringify({ slides: [{ title: 'x' }] }));
  await assert.rejects(() => loadDeck(noBody), /string body/);

  const good = join(dir, 'good.json');
  await writeFile(good, JSON.stringify({ slides: [{ title: 'x', body: 'y', notes: 'z', extra: 'dropped' }] }));
  const loaded = await loadDeck(good);
  assert.equal(loaded.slides.length, 1);
  assert.ok(!('extra' in loaded.slides[0]!), 'unknown keys are stripped, not passed through');
});

test('the bus default is director-only, not public', async () => {
  // Guards the allow-list itself. An event type that is not classified for
  // audiences must never reach an unprivileged subscriber -- the failure mode
  // this test exists to prevent is a *future* event type silently defaulting
  // to broadcast, which is exactly what the old `=== 'notes'` filter allowed.
  const bus = createBus();
  const audience: string[] = [];
  const director: string[] = [];

  const fakeRes = (sink: string[]) => {
    const r = {
      writeHead: () => r,
      write: (chunk: string) => { sink.push(chunk); return true; },
      end: () => {},
      on: () => r,
    };
    return r as unknown as Parameters<typeof bus.subscribe>[0];
  };

  bus.subscribe(fakeRes(audience), { privileged: false });
  bus.subscribe(fakeRes(director), { privileged: true });

  bus.publish({ type: 'notes', revision: 1, payload: { text: 'secret' } });
  bus.publish({ type: 'state', revision: 1, payload: { slide: 0 } });

  const audienceText = audience.join('');
  const directorText = director.join('');

  assert.ok(!audienceText.includes('secret'), 'audience must not receive notes');
  assert.ok(audienceText.includes('"slide":0'), 'audience must receive ordinary state');
  assert.ok(directorText.includes('secret'), 'director must receive notes');
  bus.closeAll();
});

test('empty, malformed and oversized bodies get three different answers', async () => {
  // Kepler's point C: three failures collapsed into one 400 message, so a
  // client that sent valid-looking but broken JSON was told to send JSON.
  const app = await start();
  try {
    const post = (body: string) =>
      fetch(app.base + '/api/stage/command', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: app.base },
        body,
      });

    const empty = await post('');
    assert.equal(empty.status, 400);
    assert.match(((await empty.json()) as { error: string }).error, /body is required/i);

    const malformed = await post('{"type":"next"');
    assert.equal(malformed.status, 400);
    assert.match(((await malformed.json()) as { error: string }).error, /not valid JSON/i);

    const huge = await post(JSON.stringify({ type: 'next', pad: 'x'.repeat(5000) }));
    assert.equal(huge.status, 413);
    assert.match(((await huge.json()) as { error: string }).error, /4 KiB limit/);

    const messages = [
      ((await (await post('')).json()) as { error: string }).error,
      ((await (await post('{oops')).json()) as { error: string }).error,
    ];
    assert.notEqual(messages[0], messages[1], 'empty and malformed must not share one message');
  } finally {
    await app.close();
  }
});
