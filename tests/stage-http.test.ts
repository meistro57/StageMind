import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { settingsFromEnv } from '../server/config.ts';
import { createHandler } from '../server/http.ts';
import { createBus } from '../server/events.ts';
import { createStage, decorateOperatorHtml, handleStageRoute, loadDeck } from '../server/stage-http.ts';
import { resolve } from 'node:path';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import os from 'node:os';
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

test('the Living Lab browser imports are served by exact path', async () => {
  const app = await start({ WEB_STAGE_ENABLED: '1' });
  try {
    for (const filename of ['living-lab.js', 'living-worlds-renderers.js']) {
      const res = await fetch(app.base + '/' + filename);
      assert.equal(res.status, 200, `${filename} must load before Director or Web Stage can initialize`);
      assert.match(res.headers.get('content-type') ?? '', /text\/javascript/);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(await res.text(), readFileSync(resolve(root, 'client', filename), 'utf8'));
    }
    const unknown = await fetch(app.base + '/living-lab-private.js');
    assert.equal(unknown.status, 404, 'only the explicitly allowed modules are public');
  } finally {
    await app.close();
  }
});

test('the Living Hive design system is bundled locally and served by exact path', async () => {
  const app = await start();
  try {
    const css = await fetch(app.base + '/hive.css');
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type') ?? '', /text\/css/);
    const cssText = await css.text();
    assert.match(cssText, /--hive-honey:\s*#f2a93b/);
    assert.doesNotMatch(cssText, /url\(\s*['"]?https?:\/\/|@import/, 'no external CSS requests');

    const js = await fetch(app.base + '/hive.js');
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type') ?? '', /text\/javascript/);
    assert.match(await js.text(), /createHiveBackground/);

    for (const path of [
      '/fonts/fraunces-latin-var.woff2',
      '/fonts/inter-latin-var.woff2',
      '/fonts/jetbrains-mono-latin-var.woff2',
    ]) {
      const font = await fetch(app.base + path);
      assert.equal(font.status, 200, `${path} must be served`);
      assert.equal(font.headers.get('content-type'), 'font/woff2');
      assert.ok((await font.arrayBuffer()).byteLength > 1000, `${path} must be a real font bundle`);
    }

    for (const path of ['/fonts/unknown.woff2', '/fonts/../package.json', '/hive-fonts/evil.woff2']) {
      const res = await fetch(app.base + path);
      assert.notEqual(res.status, 200, `${path} must not be served`);
    }

    const stageHtml = await (await fetch(app.base + '/stage')).text();
    assert.match(stageHtml, /href="\/hive\.css"/);
    assert.match(stageHtml, /src="\/hive\.js"/);
    assert.match(stageHtml, /id="hive-bg"/);
    const directorHtml = await (await fetch(app.base + '/director')).text();
    assert.match(directorHtml, /href="\/hive\.css"/);
    assert.match(directorHtml, /src="\/hive\.js"/);
    assert.match(directorHtml, /id="atmosphere-panel"/);
  } finally {
    await app.close();
  }
});

test('the director header shows the version from package.json, not a hardcoded label', async () => {
  const { version } = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { version: string };
  const app = await start();
  try {
    const html = await (await fetch(app.base + '/director')).text();
    assert.match(
      html,
      new RegExp(`id="app-version"[^>]*>v${version.replace(/\./g, '\\.')}<`),
      'the rendered director page must show the version read from package.json',
    );
    // The marker must be consumed. A leftover marker means the injection did
    // not run, which would leave a page that looks fine but shows no version.
    assert.ok(!html.includes('<!-- operator-chrome -->'), 'injected chrome must replace the marker');
  } finally {
    await app.close();
  }
});

test('the version badge tracks package.json rather than a template literal', async () => {
  // The real defect this guards: a hardcoded "v0.1.0" in the HTML keeps saying
  // 0.1.0 after the package is bumped, and testers file bugs against a version
  // that no longer exists. Prove the value is derived by re-running the pure
  // function with a different version and checking the output follows.
  const html = '<header><!-- operator-chrome --></header>';
  const a = decorateOperatorHtml(html, '1.2.3');
  const b = decorateOperatorHtml(html, '9.9.9');
  assert.match(a, />v1\.2\.3</);
  assert.match(b, />v9\.9\.9</);
  assert.ok(!a.includes('v9.9.9'));
  assert.throws(() => decorateOperatorHtml('<header></header>', '1.2.3'),
    /operator-chrome/, 'a page without the marker must fail loudly, not silently skip chrome');
});

test('the director header links the real issues URL in a new tab', async () => {
  const app = await start();
  try {
    const html = await (await fetch(app.base + '/director')).text();
    assert.match(html, /id="issues-link"/);
    assert.ok(html.includes('href="https://github.com/meistro57/StageMind/issues"'),
      'the issues link must point at the repository issues page');
    assert.match(html, /id="issues-link"[^>]*target="_blank"/, 'issues must open in a separate tab');
    assert.match(html, /rel="noopener noreferrer"/, 'a target=_blank link needs rel=noopener');
  } finally {
    await app.close();
  }
});

test('the audience projection stays clean: no version badge, no issues link', async () => {
  const app = await start();
  try {
    const html = await (await fetch(app.base + '/stage')).text();
    assert.ok(!html.includes('app-version'), 'the audience view must not show a version badge');
    assert.ok(!html.includes('issues-link'), 'the audience view must not show an issues link');
    assert.ok(!html.includes('<!-- operator-chrome -->'), 'the audience view is served as-is from disk');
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

// ---------------------------------------------------------------------------
// LAN binding: `npm run stage:lan` exists so a phone or iPad can open /stage.
// A previous version accepted only 127.0.0.1- and localhost-form Host headers
// regardless of HOST, so every LAN request was rejected with "Unexpected host"
// before routing. These tests fail on that version.
// ---------------------------------------------------------------------------

async function startLan(overrides: Record<string, string> = {}) {
  const settings = settingsFromEnv({
    PORT: '3033',
    HOST: '0.0.0.0',
    DIRECTOR_TOKEN: 'b'.repeat(24),
    ...overrides,
  } as NodeJS.ProcessEnv);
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
  return {
    port,
    close: () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections?.();
        setTimeout(done, 500).unref();
      }),
  };
}

/**
 * fetch() SILENTLY DISCARDS a custom Host header: it always sends the URL's own
 * host. Every "LAN host" test written with fetch therefore tested 127.0.0.1 and
 * proved nothing. These helpers speak HTTP over a raw socket so the Host header
 * is exactly what the test says it is.
 */
function rawRequest(port: number, host: string, path: string, opts: { method?: string; origin?: string; token?: string } = {}) {
  const { method = 'GET', origin, token } = opts;
  let head = `${method} ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n`;
  if (origin) head += `Origin: ${origin}\r\n`;
  if (token) head += `Authorization: Bearer ${token}\r\n`;
  const body = method === 'POST' ? JSON.stringify({ type: 'next' }) : '';
  if (method === 'POST') head += 'Content-Type: application/json\r\n' + `Content-Length: ${Buffer.byteLength(body)}\r\n`;
  head += '\r\n' + body;
  return new Promise<number>((ok, fail) => {
    const sock = connect({ port, host: '127.0.0.1' }, () => sock.write(head));
    let buf = '';
    sock.on('data', (d) => { buf += d.toString('utf8'); });
    sock.on('end', () => { const m = /^HTTP\/1\.1 (\d{3})/.exec(buf); m ? ok(Number(m[1])) : fail(new Error('no status: ' + buf.slice(0, 80))); });
    sock.on('error', fail);
    setTimeout(() => { sock.destroy(); if (buf) { const m = /^HTTP\/1\.1 (\d{3})/.exec(buf); if (m) ok(Number(m[1])); } }, 3000).unref();
  });
}

// ---------------------------------------------------------------------------
// BETA REGRESSION 2026-12-05: Mark installed v0.1.0, clicked Connect, and got
// "Unexpected origin" with the microphone already open. The cause:
// expectedOrigin was `settings.origin`, built from the configured PORT with a
// HARDCODED 127.0.0.1. A browser opened at http://localhost:PORT sends
// `Origin: http://localhost:PORT`, which never equals the 127.0.0.1 form, so
// every POST was refused on a perfectly valid client.
//
// Why the existing suite missed it: start() rewrites settings.origin after
// listening to match whatever it just bound, so the mismatch could not occur in
// tests. These tests deliberately do NOT fix up settings.origin -- the harness
// mirrors the real server, where config is built once from PORT.
// ---------------------------------------------------------------------------

async function startFaithful(port: number) {
  // Same port in config and in listen(), exactly as index.ts does it. No
  // post-listen mutation of settings.origin.
  const settings = settingsFromEnv({ PORT: String(port) } as NodeJS.ProcessEnv);
  const bus = createBus();
  const stage = createStage({ settings, bus, deck });
  const handler = createHandler({
    settings,
    createSession: async () => ({ id: 'sess_x', sdp: 'v=0\r\nanswer' }),
    hangupSession: async () => {},
    stage: (req, res) => handleStageRoute(req, res, { stage, bus, settings }),
  });
  const server = createServer(handler);
  await new Promise<void>((ok, fail) => {
    server.listen(port, '127.0.0.1', () => ok());
    server.once('error', fail);
  });
  return {
    port,
    configOrigin: settings.origin,
    close: () => new Promise<void>((done) => {
      server.close(() => done());
      server.closeAllConnections?.();
      setTimeout(done, 500).unref();
    }),
  };
}

/** POST /api/sessions with an exact Host and Origin, over a real socket. */
function postSessions(port: number, host: string, origin: string | null) {
  return new Promise<{ status: number; body: string }>((ok, fail) => {
    const body = JSON.stringify({ sdp: 'v=0\r\noffer' });
    const headers: Record<string, string | number> = {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(body),
      host,
    };
    if (origin !== null) headers.origin = origin;
    const req = request(
      { host: '127.0.0.1', port, path: '/api/sessions', method: 'POST', headers, setHost: false },
      (res) => {
        let b = '';
        res.on('data', (d) => (b += d));
        res.on('end', () => ok({ status: res.statusCode ?? 0, body: b }));
      },
    );
    req.on('error', fail);
    req.end(body);
  });
}

test('BETA: a browser opened via localhost can POST, though config.origin says 127.0.0.1', async () => {
  const app = await startFaithful(3765);
  try {
    // Precondition: this really is the failing shape. If config.origin ever
    // starts matching localhost, this test is no longer testing the bug.
    assert.match(app.configOrigin, /^http:\/\/127\.0\.0\.1:/, 'config origin is the 127 form, as in production');

    const res = await postSessions(app.port, `localhost:${app.port}`, `http://localhost:${app.port}`);
    // 503 = past host AND origin checks, stopping only at the absent API key.
    // Any 403 here is the regression: a valid client refused before routing.
    assert.notEqual(res.status, 403, `localhost client was refused: ${res.body}`);
    assert.equal(res.status, 503, 'a valid localhost origin must reach the session handler');
  } finally {
    await app.close();
  }
});

test('BETA: the 127.0.0.1 origin still works (the documented default)', async () => {
  const app = await startFaithful(3766);
  try {
    const res = await postSessions(app.port, `127.0.0.1:${app.port}`, `http://127.0.0.1:${app.port}`);
    assert.equal(res.status, 503, 'a valid 127.0.0.1 origin must reach the session handler');
  } finally {
    await app.close();
  }
});

test('BETA: the origin fix is not a wildcard -- hostile and mismatched origins still refuse', async () => {
  const app = await startFaithful(3767);
  try {
    const cases: Array<[string, string, string | null]> = [
      ['a foreign site cannot POST', `127.0.0.1:${app.port}`, 'http://evil.example'],
      ['no Origin is refused', `127.0.0.1:${app.port}`, null],
      ['Origin must match its own Host', `localhost:${app.port}`, `http://127.0.0.1:${app.port}`],
      ['null origin is refused', `127.0.0.1:${app.port}`, 'null'],
      ['a forged evil Host never reaches origin check', `evil.example:${app.port}`, `http://evil.example:${app.port}`],
      ['a wrong port in Host is refused', `localhost:1`, `http://localhost:1`],
    ];
    for (const [label, host, origin] of cases) {
      const res = await postSessions(app.port, host, origin);
      assert.equal(res.status, 403, `${label}: expected 403, got ${res.status} ${res.body}`);
    }
  } finally {
    await app.close();
  }
});

test('BETA: the fix compares Node-normalised headers, so whitespace cannot widen it', async () => {
  // Investigated during the fix: a Host carrying a trailing tab was ACCEPTED.
  // It is not a hole. llhttp trims leading/trailing whitespace from Host and
  // Origin before application code sees them, so the handler receives a plain
  // "localhost:PORT" either way and compares normalised to normalised. This
  // test pins that belief. If a future Node changes it, this fails and the
  // assumption gets re-examined instead of quietly becoming an origin bypass.
  const app = await startFaithful(3769);
  try {
    const padded = await postSessions(app.port, `  localhost:${app.port}  `, `http://localhost:${app.port}\t`);
    assert.equal(padded.status, 503, 'padded forms normalise to a valid client and reach the handler');

    // And padding must not turn an invalid host valid.
    const bad = await postSessions(app.port, ` evil.example:${app.port} `, `http://evil.example:${app.port}`);
    assert.equal(bad.status, 403, 'padding around a forged host is still refused');
  } finally {
    await app.close();
  }
});

test('BETA: every POST route enforces the origin rule, not just /api/sessions', async () => {
  const app = await startFaithful(3768);
  try {
    // A route that forgot the check would answer with something other than 403
    // to a hostile origin. Routing happens after the guard, so all of them must
    // refuse identically.
    for (const path of ['/api/sessions', '/api/sessions/close', '/api/stage/command']) {
      const status = await new Promise<number>((ok, fail) => {
        const body = JSON.stringify({ sdp: 'v=0', id: 'x', type: 'next' });
        const req = request(
          { host: '127.0.0.1', port: app.port, path, method: 'POST', setHost: false,
            headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body),
                       host: `127.0.0.1:${app.port}`, origin: 'http://evil.example' } },
          (res) => { res.resume(); res.on('end', () => ok(res.statusCode ?? 0)); },
        );
        req.on('error', fail);
        req.end(body);
      });
      assert.equal(status, 403, `${path} must refuse a hostile origin`);
    }
  } finally {
    await app.close();
  }
});

test('a LAN-bound server serves the audience stage to a LAN address', async () => {
  const app = await startLan();
  try {
    for (const host of [
      `192.168.1.42:${app.port}`,
      `10.0.0.40:${app.port}`,
      `172.16.5.9:${app.port}`,
      `stagemind.local:${app.port}`,
      // Kepler residual 3: .local is the Apple path, but a dnsmasq router
      // serves .lan and the reserved local namespace is .home.arpa. A 403
      // on either is a setup dead-end, not a security win.
      `stagemind.lan:${app.port}`,
      `stagemind.home.arpa:${app.port}`,
      `stagemind:${app.port}`,
    ]) {
      assert.equal(await rawRequest(app.port, host, '/stage'), 200, `${host} must reach the stage`);
    }
  } finally {
    await app.close();
  }
});

test('a LAN-bound server still rejects a public or mismatched host header', async () => {
  const app = await startLan();
  try {
    for (const host of [
      `example.com:${app.port}`,
      `8.8.8.8:${app.port}`,
      `192.168.1.42:9999`, // wrong port
      `0.0.0.0:${app.port}`,
      // Residual 1, corrected: a loopback Host is decided by the PEER, not by
      // the header. This harness connects from 127.0.0.1, so `127.0.0.1:port`
      // is a genuine local desktop and must now be SERVED -- it was previously
      // asserted as a forgery, encoding the very premise that caused the beta
      // bug. The forged case is covered separately, over a real non-loopback
      // socket, in "a remote peer forging a loopback Host is still refused".
      // `127.1.2.3` stays refused: it is not an exact loopback spelling, so it
      // gets no benefit of the peer check and is not a valid LAN name either.
      `127.1.2.3:${app.port}`,
    ]) {
      assert.equal(await rawRequest(app.port, host, '/stage'), 403, `${host} must be refused`);
    }
  } finally {
    await app.close();
  }
});

test('a LAN-bound server refuses a POST whose origin is not the host it was sent to', async () => {
  const app = await startLan();
  try {
    const lanHost = `192.168.1.42:${app.port}`;
    const token = 'b'.repeat(24);
    // Correct host, wrong origin: a cross-site page must not drive the stage.
    assert.equal(
      await rawRequest(app.port, lanHost, '/api/stage/command', { method: 'POST', origin: 'http://evil.example', token }),
      403,
    );
    // Correct host and matching origin: accepted.
    assert.equal(
      await rawRequest(app.port, lanHost, '/api/stage/command', { method: 'POST', origin: `http://${lanHost}`, token }),
      200,
    );
  } finally {
    await app.close();
  }
});

test('a loopback-bound server still refuses a LAN host header', async () => {
  const app = await start();
  try {
    const port = Number(app.base.split(':')[2]);
    assert.equal(await rawRequest(port, `192.168.1.42:${port}`, '/stage'), 403, 'default loopback config must not accept a LAN host');
    // And it still serves its own loopback host.
    assert.equal(await rawRequest(port, `127.0.0.1:${port}`, '/stage'), 200);
  } finally {
    await app.close();
  }
});

// --- LAN bind host guard ---------------------------------------------------
//
// Mark's laptop runs `stage:lan` (HOST=0.0.0.0) so his phone can reach it. The
// desktop at http://127.0.0.1:3000/director was then refused with "Unexpected
// host", because the guard treated every loopback Host on a LAN bind as forged.
// A genuine socket peer at 127.0.0.1 is not a forgery, and the peer address is
// not something a client can set. These tests use real sockets: a mocked header
// would have passed while the bug shipped.

async function startWildcard(port: number) {
  const settings = settingsFromEnv({ PORT: String(port), HOST: '0.0.0.0' } as NodeJS.ProcessEnv);
  const bus = createBus();
  const stage = createStage({ settings, bus, deck });
  const handler = createHandler({
    settings,
    createSession: async () => ({ id: 'sess_lan', sdp: 'v=0\r\nanswer' }),
    hangupSession: async () => {},
    stage: (req, res) => handleStageRoute(req, res, { stage, bus, settings }),
  });
  const server = createServer(handler);
  await new Promise<void>((ok, fail) => {
    server.listen(port, '0.0.0.0', () => ok());
    server.once('error', fail);
  });
  return {
    port,
    close: () => new Promise<void>((done) => {
      server.close(() => done());
      server.closeAllConnections?.();
      setTimeout(done, 500).unref();
    }),
  };
}

// First non-internal IPv4, so a non-loopback peer is a REAL remote peer rather
// than a spoofed header. Returns null when the host has no LAN address.
function lanAddress(): string | null {
  for (const [, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === 'IPv4' && !a.internal) return a.address;
    }
  }
  return null;
}

test('LAN bind: a genuine local desktop is not refused as "Unexpected host"', async () => {
  const app = await startWildcard(3771);
  try {
    // 127.0.0.1 Host, real loopback socket. 503 = past host AND origin, stopped
    // only by the absent API key. A 403 is the bug.
    const res = await postSessions(app.port, `127.0.0.1:${app.port}`, `http://127.0.0.1:${app.port}`);
    assert.notEqual(res.status, 403, `local desktop refused on LAN bind: ${res.body}`);
    assert.equal(res.status, 503, 'a genuine loopback peer must reach the session handler');
  } finally {
    await app.close();
  }
});

test('LAN bind: local director and stage pages load from 127.0.0.1', async () => {
  const app = await startWildcard(3772);
  try {
    for (const path of ['/director', '/stage']) {
      const status = await new Promise<number>((ok) => {
        const req = request(
          { host: '127.0.0.1', port: app.port, path, method: 'GET', setHost: false,
            headers: { host: `127.0.0.1:${app.port}` } },
          (res) => { res.resume(); res.on('end', () => ok(res.statusCode ?? 0)); },
        );
        req.on('error', () => ok(0));
        req.end();
      });
      assert.notEqual(status, 403, `${path} refused for a genuine local peer`);
      assert.equal(status, 200, `${path} must be served to the local desktop`);
    }
  } finally {
    await app.close();
  }
});

test('LAN bind: a remote peer forging a loopback Host is still refused', async (t) => {
  const lan = (() => {
    for (const [, addrs] of Object.entries(os.networkInterfaces())) {
      for (const a of addrs ?? []) if (a.family === 'IPv4' && !a.internal) return a.address;
    }
    return null;
  })();
  if (!lan) {
    // No LAN interface to originate from. This is a genuine skip, not a pass:
    // an earlier version wrote assert.ok(true, ...) here, which the runner
    // counts as passing, so on any host without a non-loopback address the
    // case silently reported success having tested nothing.
    t.skip('no non-loopback IPv4 on this host; remote-peer case not exercised');
    return;
  }
  const app = await startWildcard(3773);
  try {
    for (const forged of [`127.0.0.1:${app.port}`, `localhost:${app.port}`]) {
      const status = await new Promise<number>((ok) => {
        // Connect VIA the LAN address: the socket peer is genuinely non-loopback.
        const req = request(
          { host: lan, port: app.port, path: '/api/sessions', method: 'POST', setHost: false,
            headers: { host: forged, origin: `http://${forged}`,
                       'content-type': 'application/json', 'content-length': '2' } },
          (res) => { res.resume(); res.on('end', () => ok(res.statusCode ?? 0)); },
        );
        req.on('error', () => ok(0));
        req.end('{}');
      });
      assert.equal(status, 403, `forged loopback Host "${forged}" from ${lan} was not refused`);
    }
  } finally {
    await app.close();
  }
});

test('LAN bind: a remote peer with a real LAN Host is served', async (t) => {
  const lan = lanAddress();
  if (!lan) {
    // Real skip. See the note in the remote-peer test above.
    t.skip('no non-loopback IPv4 on this host; LAN-peer case not exercised');
    return;
  }
  const app = await startWildcard(3774);
  try {
    const host = `${lan}:${app.port}`;
    const res = await postSessionsFrom(app.port, lan, host, `http://${host}`);
    assert.notEqual(res.status, 403, `LAN peer with a valid LAN Host refused: ${res.body}`);
  } finally {
    await app.close();
  }
});

function postSessionsFrom(port: number, dest: string, host: string, origin: string) {
  return new Promise<{ status: number; body: string }>((ok) => {
    const req = request(
      { host: dest, port, path: '/api/sessions', method: 'POST', setHost: false,
        headers: { host, origin, 'content-type': 'application/json', 'content-length': '2' } },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { body += c; });
        res.on('end', () => ok({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on('error', () => ok({ status: 0, body: 'error' }));
    req.end('{}');
  });
}

// --- scripted narration over HTTP ------------------------------------------

async function startNarrated(
  port: number,
  narrationDir: string | undefined,
  token = 'd'.repeat(24),
  host = '127.0.0.1',
) {
  // HOST must match the interface the test really listens on. Leaving it at the
  // loopback default while listening on 0.0.0.0 makes the host guard refuse a
  // genuine LAN peer with 403 "Unexpected host" -- correct behaviour, wrong
  // fixture. Remote-auth tests bind and configure the LAN address together.
  const settings = settingsFromEnv({ PORT: String(port), DIRECTOR_TOKEN: token, HOST: host } as NodeJS.ProcessEnv);
  const bus = createBus();
  const stage = createStage({ settings, bus, deck });
  const handler = createHandler({
    settings,
    createSession: async () => ({ id: 'sess_n', sdp: 'v=0' }),
    hangupSession: async () => {},
    stage: (req, res) => handleStageRoute(req, res, { stage, bus, settings, ...(narrationDir ? { narrationDir } : {}) }),
  });
  const server = createServer(handler);
  await new Promise<void>((ok, fail) => {
    // Bind exactly the interface the settings describe, so the host guard and
    // the listener agree. A LAN-configured server on a loopback-only listener
    // would be unreachable, and a loopback-configured server reached over LAN
    // is refused by the guard -- both are fixture errors, not product bugs.
    server.listen(port, host === '0.0.0.0' ? '0.0.0.0' : '127.0.0.1', () => ok());
    server.once('error', fail);
  });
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

function nodeRequest(port: number, path: string, opts: { method?: string; body?: string; token?: string } = {}) {
  return new Promise<{ status: number; body: string; headers: Record<string, unknown> }>((ok) => {
    const method = opts.method ?? 'GET';
    const headers: Record<string, string> = { host: `127.0.0.1:${port}` };
    let body = opts.body;
    if (method !== 'GET') {
      headers.origin = `http://127.0.0.1:${port}`;
      if (body !== undefined) {
        headers['content-type'] = 'application/json';
        headers['content-length'] = String(Buffer.byteLength(body));
      }
    }
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    const req = request({ host: '127.0.0.1', port, path, method, setHost: false, headers }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => ok({ status: res.statusCode ?? 0, body: data, headers: res.headers }));
    });
    req.on('error', () => ok({ status: 0, body: 'error', headers: {} }));
    req.end(body);
  });
}

function narrationPack(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'stagemind-http-narr-'));
  writeFileSync(join(dir, 's0.wav'), 'RIFFfakewave');
  writeFileSync(join(dir, 'narration.json'), JSON.stringify({ slides: { 0: { file: 's0.wav', label: 'Opening' } } }));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('with no narration directory, the endpoint says so and slides still work', async () => {
  const app = await startNarrated(3781, undefined);
  try {
    const info = await nodeRequest(app.port, '/api/stage/narration', { token: 'd'.repeat(24) });
    assert.equal(info.status, 200);
    const parsed = JSON.parse(info.body);
    assert.equal(parsed.enabled, false);
    assert.deepEqual(parsed.slides, {});
    // The deck is unaffected by missing audio.
    const state = await nodeRequest(app.port, '/api/stage/state');
    assert.equal(state.status, 200);
    assert.equal(JSON.parse(state.body).slide, 0);
  } finally {
    await app.close();
  }
});

test('narration control requires director authentication over a real remote socket', async (t) => {
  // Loopback is the director by design (authorizeDirector returns 'director'
  // for a loopback peer), so a local request proves nothing about authority.
  // The question that matters is a NON-loopback peer: there, the token is the
  // only thing standing between the room and the operator's audio.
  const lan = lanAddress();
  if (!lan) {
    // Real skip. See the note in the remote-peer test above.
    t.skip('no non-loopback IPv4 on this host; remote auth case not exercised');
    return;
  }
  const pack = narrationPack();
  const app = await startNarrated(3782, pack.dir, 'd'.repeat(24), '0.0.0.0');
  const token = 'd'.repeat(24);
  const fromLan = (path: string, body?: string, auth?: string) =>
    new Promise<number>((ok) => {
      const headers: Record<string, string> = { host: `${lan}:${app.port}` };
      if (body !== undefined) {
        headers.origin = `http://${lan}:${app.port}`;
        headers['content-type'] = 'application/json';
        headers['content-length'] = String(Buffer.byteLength(body));
      }
      if (auth) headers.authorization = auth;
      const req = request({ host: lan, port: app.port, path, method: body === undefined ? 'GET' : 'POST', setHost: false, headers }, (res) => {
        res.resume();
        res.on('end', () => ok(res.statusCode ?? 0));
      });
      req.on('error', () => ok(0));
      req.end(body);
    });
  try {
    for (const action of ['play', 'pause', 'stop']) {
      assert.equal(
        await fromLan('/api/stage/narration/control', JSON.stringify({ action })),
        401,
        `${action} without a token must be refused for a remote peer`,
      );
    }
    assert.equal(await fromLan('/api/stage/narration'), 401, 'the clip map is director-only');

    // With the right token the same remote caller is allowed.
    assert.equal(
      await fromLan('/api/stage/narration/control', '{"action":"play"}', `Bearer ${token}`),
      200,
      'a director token must work from a paired phone',
    );
    // A wrong token is still refused.
    assert.equal(
      await fromLan('/api/stage/narration/control', '{"action":"play"}', `Bearer ${'x'.repeat(24)}`),
      401,
      'a wrong token must not grant control',
    );
  } finally {
    await app.close();
    pack.cleanup();
  }
});

test('a narration control command cannot start audio while stopped, muted or blank', async () => {
  const pack = narrationPack();
  const app = await startNarrated(3783, pack.dir);
  const token = 'd'.repeat(24);
  try {
    const drive = (body: string) => nodeRequest(app.port, '/api/stage/command', { method: 'POST', body, token });

    await drive(JSON.stringify({ type: 'emergency-stop' }));
    let play = await nodeRequest(app.port, '/api/stage/narration/control', { method: 'POST', body: '{"action":"play"}', token });
    assert.equal(play.status, 409, 'play must be refused after an emergency stop');

    await drive(JSON.stringify({ type: 'clear-emergency' }));
    await drive(JSON.stringify({ type: 'mute', muted: true }));
    play = await nodeRequest(app.port, '/api/stage/narration/control', { method: 'POST', body: '{"action":"play"}', token });
    assert.equal(play.status, 409, 'play must be refused while muted');

    await drive(JSON.stringify({ type: 'mute', muted: false }));
    await drive(JSON.stringify({ type: 'mode', mode: 'blackout' }));
    play = await nodeRequest(app.port, '/api/stage/narration/control', { method: 'POST', body: '{"action":"play"}', token });
    assert.equal(play.status, 409, 'play must be refused during a blackout');

    // Back to a sane state: play is allowed again.
    await drive(JSON.stringify({ type: 'mode', mode: 'slides' }));
    play = await nodeRequest(app.port, '/api/stage/narration/control', { method: 'POST', body: '{"action":"play"}', token });
    assert.equal(play.status, 200, 'play is allowed once the deck is presentable');
  } finally {
    await app.close();
    pack.cleanup();
  }
});

test('narration control rejects an unknown action rather than broadcasting it', async () => {
  const pack = narrationPack();
  const app = await startNarrated(3784, pack.dir);
  try {
    const res = await nodeRequest(app.port, '/api/stage/narration/control', {
      method: 'POST',
      body: '{"action":"advance-forever"}',
      token: 'd'.repeat(24),
    });
    assert.equal(res.status, 400);
  } finally {
    await app.close();
    pack.cleanup();
  }
});

test('the audience can fetch a listed clip, and only a listed clip', async () => {
  const pack = narrationPack();
  const app = await startNarrated(3785, pack.dir);
  try {
    const clip = await nodeRequest(app.port, '/api/stage/narration/0.audio');
    assert.equal(clip.status, 200);
    assert.equal(clip.body, 'RIFFfakewave');
    assert.match(String(clip.headers['content-type']), /audio\/wav/);

    // Slide 1 has no manifest entry: 404, not a guess.
    assert.equal((await nodeRequest(app.port, '/api/stage/narration/1.audio')).status, 404);
    // A path smuggled into the index position is not a filename.
    assert.equal((await nodeRequest(app.port, '/api/stage/narration/..%2F..%2Fetc%2Fpasswd')).status, 404);
    assert.equal((await nodeRequest(app.port, '/api/stage/narration/0.wav')).status, 404);
  } finally {
    await app.close();
    pack.cleanup();
  }
});

test('narration never changes the slide: a clip cannot advance the deck', async () => {
  const pack = narrationPack();
  const app = await startNarrated(3786, pack.dir);
  const token = 'd'.repeat(24);
  try {
    const before = JSON.parse((await nodeRequest(app.port, '/api/stage/state')).body);
    await nodeRequest(app.port, '/api/stage/narration/control', { method: 'POST', body: '{"action":"play"}', token });
    await nodeRequest(app.port, '/api/stage/narration/0.audio');
    const after = JSON.parse((await nodeRequest(app.port, '/api/stage/state')).body);
    assert.equal(after.slide, before.slide, 'playing narration must not move the deck');
    assert.equal(after.revision, before.revision, 'and must not bump the revision');
  } finally {
    await app.close();
    pack.cleanup();
  }
});

/**
 * Status only, originated from a real non-loopback address.
 * A loopback client is the director by design, so testing authority from
 * loopback proves nothing -- that is precisely how the first clip-map fix
 * appeared to work while being broken for every actual audience laptop.
 */
function fromLanStatus(app: { port: number }, path: string): Promise<number> {
  const lan = lanAddress();
  if (!lan) return Promise.resolve(0);
  return new Promise<number>((ok) => {
    const req = request(
      { host: lan, port: app.port, path, method: 'GET', setHost: false, headers: { host: `${lan}:${app.port}` } },
      (res) => {
        res.resume();
        res.on('end', () => ok(res.statusCode ?? 0));
        res.on('error', () => ok(0));
      },
    );
    req.on('error', () => ok(0));
    req.end();
  });
}

/** GET a path from a real LAN peer, returning body size and content type. */
function fromLanGet(app: { port: number }, path: string): Promise<{ status: number; bytes: number; headers: Record<string, unknown> }> {
  const lan = lanAddress();
  if (!lan) return Promise.resolve({ status: 0, bytes: 0, headers: {} });
  return new Promise((ok) => {
    const req = request(
      { host: lan, port: app.port, path, method: 'GET', setHost: false, headers: { host: `${lan}:${app.port}` } },
      (res) => {
        let bytes = 0;
        res.on('data', (c: Buffer) => { bytes += c.length; });
        res.on('end', () => ok({ status: res.statusCode ?? 0, bytes, headers: res.headers as Record<string, unknown> }));
        res.on('error', () => ok({ status: 0, bytes: 0, headers: {} }));
      },
    );
    req.on('error', () => ok({ status: 0, bytes: 0, headers: {} }));
    req.end();
  });
}

/**
 * Open the stage event stream from a real LAN peer and return the first event
 * of the requested type. Times out rather than hanging the suite.
 */
function readStreamEvent(
  app: { port: number },
  path: string,
  type: string,
  timeoutMs = 4000,
): Promise<Record<string, unknown> | null> {
  const lan = lanAddress();
  if (!lan) return Promise.resolve(null);
  return new Promise((ok) => {
    let settled = false;
    const finish = (v: Record<string, unknown> | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.destroy();
      ok(v);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    const req = request(
      { host: lan, port: app.port, path, method: 'GET', setHost: false, headers: { host: `${lan}:${app.port}`, accept: 'text/event-stream' } },
      (res) => {
        let buf = '';
        let currentType = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          buf += chunk;
          let idx: number;
          while ((idx = buf.indexOf('\n\n')) !== -1) {
            const frame = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            for (const line of frame.split('\n')) {
              if (line.startsWith('event: ')) currentType = line.slice(7).trim();
              else if (line.startsWith('data: ') && currentType === type) {
                try {
                  const parsed = JSON.parse(line.slice(6)) as { payload?: Record<string, unknown> };
                  finish((parsed.payload ?? {}) as Record<string, unknown>);
                  return;
                } catch { /* keep waiting for a well-formed frame */ }
              }
            }
          }
        });
        res.on('error', () => finish(null));
        res.on('end', () => finish(null));
      },
    );
    req.on('error', () => finish(null));
    req.end();
  });
}

test('a LAN audience laptop learns the clip map from the stream, not over HTTP', async (t) => {
  // This is the defect that shipped past the first suite, and then my first fix
  // made it worse. The original bug: nothing ever delivered the clip map, so
  // clipFor() returned undefined and narration could never play. My first fix
  // had the audience page fetch /api/stage/narration -- which is director-only,
  // so it worked on the director's own machine (loopback is trusted) and got
  // 401 on a real LAN audience laptop. The feature "worked" only where it was
  // not needed.
  //
  // The correct contract, asserted here over a real LAN peer:
  //   1. HTTP /api/stage/narration  -> 401  (map stays director-gated)
  //   2. the clip URL in that map   -> 200  (audio is NOT gated)
  //   3. /api/stage/events          -> delivers narration-available WITH the map
  // Test 2 and 3 are the ones that matter: the audience needs both, and neither
  // is reachable by the route the first fix used.
  if (!lanAddress()) {
    // This case is only meaningful over a real LAN peer: its whole point is
    // that loopback is trusted and a LAN laptop is not. Without a second
    // address the assertions below cannot distinguish the fixed build from the
    // broken one, so it skips rather than passing vacuously.
    t.skip('no non-loopback IPv4 on this host; LAN audience case not exercised');
    return;
  }
  const pack = narrationPack();
  const app = await startNarrated(3788, pack.dir, 'd'.repeat(24), '0.0.0.0');
  const token = 'd'.repeat(24);
  try {
    // 1. The map is still director-only over HTTP. This must NOT regress while
    //    making the audience work.
    assert.equal(await fromLanStatus(app, '/api/stage/narration'), 401, 'the clip map must stay director-gated');

    // 2. An audience peer can READ the map from the stream.
    const streamed = await readStreamEvent(app, '/api/stage/events', 'narration-available');
    assert.ok(streamed, 'a LAN audience peer must receive a narration-available event');

    const map = (streamed.slides ?? {}) as Record<string, { url: string; label?: string }>;
    const keys = Object.keys(map);
    assert.ok(keys.length > 0, 'the delivered map must not be empty, or playback is dead on the audience laptop');

    // The client does narration.clips[String(slide)]; slide 0 must be findable.
    const entry = map['0'];
    assert.ok(entry, 'slide 0 must be keyed by the string form the client indexes by');
    assert.match(entry.url, /^\/api\/stage\/narration\/0\.audio$/);

    // 3. And that clip must really serve to the same LAN peer, with no token.
    const clip = await fromLanGet(app, entry.url);
    assert.equal(clip.status, 200, 'the clip the map points at must serve to the audience');
    assert.match(String(clip.headers['content-type']), /audio\//);
    // The fixture writes a tiny fake WAV on purpose; the assertion that matters
    // is that the bytes arrive at all over LAN, not that they are a real clip.
    assert.ok(clip.bytes > 0, 'the clip must actually reach the audience peer, not just 200 with no body');
  } finally {
    await app.close();
    pack.cleanup();
  }
});
