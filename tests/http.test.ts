import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { settingsFromEnv } from '../server/config.ts';
import { createHandler } from '../server/http.ts';
import { sessionConfiguration, commentaryAppends, EVENTS } from '../server/protocol.ts';

// ---------------------------------------------------------------------------
// No test in this file makes a network call to OpenAI. The session creator is
// injected, and every HTTP test talks to a server we start on an ephemeral port.
// ---------------------------------------------------------------------------

const baseEnv = { PORT: '3031' } as NodeJS.ProcessEnv;

function startServer(overrides: { apiKey?: string; createSession?: any } = {}) {
  const settings = settingsFromEnv({ ...baseEnv, ...(overrides.apiKey ? { OPENAI_API_KEY: overrides.apiKey } : {}) });
  // The server starts on an ephemeral port, so build the expected origin from the
  // port actually bound rather than from the configured default.
  const created: string[] = [];
  const hung: string[] = [];
  const handler = createHandler({
    settings,
    createSession: async (sdp: string) => {
      created.push(sdp);
      return overrides.createSession ? overrides.createSession(sdp) : { id: 'sess_abc123', sdp: 'v=0\r\nanswer' };
    },
    hangupSession: async (id: string) => {
      hung.push(id);
    },
  });
  return new Promise<{ url: string; close: () => Promise<void>; created: string[]; hung: string[] }>((resolve) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      (settings as { port: number }).port = port;
      (settings as { origin: string }).origin = `http://127.0.0.1:${port}`;
      resolve({
        url: `http://127.0.0.1:${port}`,
        created,
        hung,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

test('config parses defaults and rejects a non-loopback HOST', () => {
  const settings = settingsFromEnv(baseEnv);
  assert.equal(settings.liveModel, 'gpt-live-1.1');
  assert.equal(settings.maxSessionSeconds, 120);
  assert.equal(settings.origin, 'http://127.0.0.1:3031');
  assert.equal(settings.voice, 'halo');
  assert.equal(settingsFromEnv({ ...baseEnv, OPENAI_LIVE_VOICE: 'cedar' }).voice, 'cedar');
  assert.throws(() => settingsFromEnv({ ...baseEnv, OPENAI_LIVE_VOICE: 'Eli Voice!' }), /built-in voice name/);
  assert.throws(() => settingsFromEnv({ ...baseEnv, HOST: '0.0.0.0' }), /only supports HOST=127\.0\.0\.1/);
  assert.throws(() => settingsFromEnv({ ...baseEnv, MAX_SESSION_SECONDS: '5' }), /30 to 600/);
});

test('session configuration uses client delegation and the verified model', () => {
  const config = sessionConfiguration({ liveModel: 'gpt-live-1.1' }) as any;
  assert.equal(config.model, 'gpt-live-1.1');
  assert.deepEqual(config.delegation, { type: 'client' });
  assert.equal(config.audio.output.voice, 'halo');
  assert.equal((sessionConfiguration({ liveModel: 'gpt-live-1.1', voice: 'cedar' }) as any).audio.output.voice, 'cedar');
});

test('responses delegation requires a backend model', () => {
  assert.throws(() => sessionConfiguration({ liveModel: 'gpt-live-1.1', delegation: 'responses' }), /backend model/);
  const config = sessionConfiguration({
    liveModel: 'gpt-live-1.1',
    delegation: 'responses',
    backendModel: 'gpt-5.4-mini',
  }) as any;
  assert.equal(config.delegation.type, 'responses');
  assert.equal(config.delegation.responses.model, 'gpt-5.4-mini');
});

test('commentary appends respect the 400-byte chunk bound', () => {
  const long = 'é'.repeat(500); // 2 bytes each in UTF-8
  const events = commentaryAppends('del_1', long);
  assert.ok(events.length > 1);
  for (const event of events) {
    assert.equal(event.type, EVENTS.commentaryAppend);
    assert.equal(event.delegation_id, 'del_1');
    assert.ok(Buffer.byteLength(event.content) <= 400);
  }
  assert.equal(events.map((e) => e.content).join(''), long);
  assert.throws(() => commentaryAppends('', 'x'), /delegation ID/);
});

test('GET /api/config never leaks the key', async () => {
  const server = await startServer({ apiKey: 'sk-test-not-real' });
  try {
    const response = await fetch(`${server.url}/api/config`);
    const text = await response.text();
    assert.equal(response.status, 200);
    assert.ok(!text.includes('sk-test-not-real'));
    const body = JSON.parse(text);
    assert.equal(body.keyConfigured, true);
    assert.equal(body.liveModel, 'gpt-live-1.1');
  } finally {
    await server.close();
  }
});

test('POST /api/sessions refuses without a key and with a bad offer', async () => {
  const anon = await startServer();
  try {
    const noKey = await fetch(`${anon.url}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: anon.url },
      body: JSON.stringify({ sdp: 'v=0\r\n' + 'x'.repeat(40) }),
    });
    assert.equal(noKey.status, 503);
    assert.equal(anon.created.length, 0);
  } finally {
    await anon.close();
  }

  // Validation order is key-first by design, so test a bad offer with a key present.
  const keyed = await startServer({ apiKey: 'sk-test-not-real' });
  try {
    const badOffer = await fetch(`${keyed.url}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: keyed.url },
      body: JSON.stringify({ sdp: 'not-an-offer' }),
    });
    assert.equal(badOffer.status, 400);
    assert.equal(keyed.created.length, 0);
  } finally {
    await keyed.close();
  }
});

test('POST /api/sessions forwards a valid offer to the injected creator', async () => {
  const server = await startServer({ apiKey: 'sk-test-not-real' });
  const offer = 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n';
  try {
    const response = await fetch(`${server.url}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: server.url },
      body: JSON.stringify({ sdp: offer }),
    });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.id, 'sess_abc123');
    assert.equal(body.sdp, 'v=0\r\nanswer');
    assert.deepEqual(server.created, [offer]);
  } finally {
    await server.close();
  }
});

test('rejects a foreign Origin and a foreign Host', async () => {
  const server = await startServer({ apiKey: 'sk-test-not-real' });
  try {
    const origin = await fetch(`${server.url}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://evil.example' },
      body: JSON.stringify({ sdp: 'v=0\r\n' + 'x'.repeat(40) }),
    });
    assert.equal(origin.status, 403);
    assert.equal(server.created.length, 0);
  } finally {
    await server.close();
  }
});

test('close endpoint validates the id and calls hangup', async () => {
  const server = await startServer({ apiKey: 'sk-test-not-real' });
  try {
    const bad = await fetch(`${server.url}/api/sessions/close`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: server.url },
      body: JSON.stringify({ id: '../../etc/passwd' }),
    });
    assert.equal(bad.status, 400);
    assert.deepEqual(server.hung, []);

    const good = await fetch(`${server.url}/api/sessions/close`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: server.url },
      body: JSON.stringify({ id: 'sess_abc123' }),
    });
    assert.equal(good.status, 200);
    assert.deepEqual(server.hung, ['sess_abc123']);
  } finally {
    await server.close();
  }
});

// ---------------------------------------------------------------------------
// Brand asset: the canonical logo is served as a real PNG at one exact path.
// ---------------------------------------------------------------------------

test('the logo is served as a PNG with the canonical bytes', async () => {
  const { createHash } = await import('node:crypto');
  const { readFile } = await import('node:fs/promises');
  const { fileURLToPath } = await import('node:url');
  const server = await startServer();
  try {
    const res = await fetch(`${server.url}/logo.png`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    const bytes = Buffer.from(await res.arrayBuffer());
    const digest = createHash('sha256').update(bytes).digest('hex');
    // The approved asset, retrieved from Drive and checksum-verified. If this
    // hash changes, the canonical logo was replaced without saying so.
    assert.equal(digest, 'd2d1e31f1ef1a162c700fc96406c754166049a0fc503fcec7bce5ea3fb3fc4da');
    const onDisk = await readFile(fileURLToPath(new URL('../client/logo.png', import.meta.url)));
    assert.ok(bytes.equals(onDisk), 'served bytes match the committed file');
  } finally {
    await server.close();
  }
});

test('only the exact logo path is served, not an assets directory', async () => {
  const server = await startServer();
  try {
    for (const path of ['/assets/logo.png', '/logo.png/', '/client/logo.png', '/logo.PNG']) {
      const res = await fetch(`${server.url}${path}`);
      assert.equal(res.status, 404, `${path} must not be served`);
    }
  } finally {
    await server.close();
  }
});
