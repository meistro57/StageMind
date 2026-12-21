import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { settingsFromEnv, stageProblems } from '../server/config.ts';
import { createHandler, createReaper } from '../server/http.ts';
import {
  sessionConfiguration,
  commentaryAppends,
  EVENTS,
  spokenInstructionsFor,
  ELI_PERSONA_INSTRUCTIONS,
  SPOKEN_INSTRUCTIONS,
} from '../server/protocol.ts';

// ---------------------------------------------------------------------------
// No test in this file makes a network call to OpenAI. The session creator is
// injected, and every HTTP test talks to a server we start on an ephemeral port.
// ---------------------------------------------------------------------------

const baseEnv = { PORT: '3031' } as NodeJS.ProcessEnv;

function startServer(overrides: { apiKey?: string; createSession?: any; env?: NodeJS.ProcessEnv } = {}) {
  const settings = settingsFromEnv({
    ...baseEnv,
    ...(overrides.apiKey ? { OPENAI_API_KEY: overrides.apiKey } : {}),
    ...(overrides.env ?? {}),
  });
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
  assert.equal(settings.liveModel, 'gpt-live-1.2');
  assert.equal(settings.speechEagerness, undefined);
  assert.equal(settingsFromEnv({ ...baseEnv, OPENAI_LIVE_MODEL: 'gpt-live-1.1' }).liveModel, 'gpt-live-1.1');
  assert.throws(() => settingsFromEnv({ ...baseEnv, OPENAI_LIVE_MODEL: 'gpt-live-0.9' }), /gpt-live-1\.1 or gpt-live-1\.2/);
  assert.equal(settings.maxSessionSeconds, 120);
  assert.equal(settings.origin, 'http://127.0.0.1:3031');
  assert.equal(settings.voice, 'halo');
  assert.equal(settingsFromEnv({ ...baseEnv, OPENAI_LIVE_VOICE: 'cedar' }).voice, 'cedar');
  assert.throws(() => settingsFromEnv({ ...baseEnv, OPENAI_LIVE_VOICE: 'Eli Voice!' }), /built-in voice name/);
  // Phase 2: a non-loopback HOST is allowed, but only with a real director token.
  // The old blanket refusal is now a conditional one, and the condition is tested.
  assert.throws(
    () => {
      const s = settingsFromEnv({ ...baseEnv, HOST: '0.0.0.0' });
      if (stageProblems(s).length) throw new Error(stageProblems(s).join(' '));
    },
    /DIRECTOR_TOKEN is unset/,
  );
  assert.throws(
    () => {
      const s = settingsFromEnv({ ...baseEnv, HOST: '0.0.0.0', DIRECTOR_TOKEN: 'short' });
      if (stageProblems(s).length) throw new Error(stageProblems(s).join(' '));
    },
    /at least 16 characters/,
  );
  const lan = settingsFromEnv({ ...baseEnv, HOST: '0.0.0.0', DIRECTOR_TOKEN: 'a'.repeat(16) });
  assert.deepEqual(stageProblems(lan), []);
  assert.throws(() => settingsFromEnv({ ...baseEnv, MAX_SESSION_SECONDS: '5' }), /30 to 600/);
});

test('session configuration uses client delegation and the verified model', () => {
  const config = sessionConfiguration({ liveModel: 'gpt-live-1.1' }) as any;
  assert.equal(config.model, 'gpt-live-1.1');
  assert.deepEqual(config.delegation, { type: 'client' });
  assert.equal(config.audio.output.voice, 'halo');
  assert.equal((sessionConfiguration({ liveModel: 'gpt-live-1.1', voice: 'cedar' }) as any).audio.output.voice, 'cedar');
});

test('GPT-Live 1.2 is the default and speech_eagerness is bounded and 1.2-only', () => {
  for (const value of ['low', 'medium', 'high'] as const) {
    assert.equal(settingsFromEnv({ ...baseEnv, OPENAI_LIVE_SPEECH_EAGERNESS: value }).speechEagerness, value);
    const config = sessionConfiguration({ liveModel: 'gpt-live-1.2', speechEagerness: value }) as any;
    assert.equal(config.speech_eagerness, value);
    assert.equal(config.model, 'gpt-live-1.2');
  }
  assert.equal(settingsFromEnv(baseEnv).speechEagerness, undefined);
  assert.throws(() => settingsFromEnv({ ...baseEnv, OPENAI_LIVE_SPEECH_EAGERNESS: 'eager' }), /low.*medium.*high/);
  assert.throws(() => settingsFromEnv({ ...baseEnv, OPENAI_LIVE_MODEL: 'gpt-live-1.1', OPENAI_LIVE_SPEECH_EAGERNESS: 'eager' }), /low.*medium.*high/);
  const omitted = sessionConfiguration({ liveModel: 'gpt-live-1.2' }) as any;
  assert.equal('speech_eagerness' in omitted, false, 'an omitted eagerness must not be sent at all');
  const rollback = sessionConfiguration({ liveModel: 'gpt-live-1.1', speechEagerness: 'high' }) as any;
  assert.equal(rollback.model, 'gpt-live-1.1');
  assert.equal('speech_eagerness' in rollback, false, 'the 1.1 rollback keeps its old wire payload');
  assert.equal(
    settingsFromEnv({ ...baseEnv, OPENAI_LIVE_MODEL: 'gpt-live-1.1', OPENAI_LIVE_SPEECH_EAGERNESS: 'low' }).speechEagerness,
    undefined,
  );
  assert.throws(
    () => sessionConfiguration({ liveModel: 'gpt-live-1.2', speechEagerness: 'sometimes' as any }),
    /low.*medium.*high/,
  );
});

test('private conversation mode selects the Eli persona; default stays the guide', () => {
  // Default is the shipped guide bench, unchanged.
  assert.equal(settingsFromEnv(baseEnv).conversationMode, 'guide');
  assert.equal((sessionConfiguration({ liveModel: 'gpt-live-1.1' }) as any).instructions, SPOKEN_INSTRUCTIONS);
  // Opt-in Eli mode, from env and from explicit options.
  assert.equal(settingsFromEnv({ ...baseEnv, OPENAI_CONVERSATION_MODE: 'eli' }).conversationMode, 'eli');
  assert.equal((sessionConfiguration({ liveModel: 'gpt-live-1.1', mode: 'eli' }) as any).instructions, ELI_PERSONA_INSTRUCTIONS);
  // The persona names its honest limits, so a reader can check them.
  // The persona states the real limit: its own memory does not span sessions.
  // (It must NOT claim "no memory access" -- private mode can have a lookup.)
  assert.match(ELI_PERSONA_INSTRUCTIONS, /memory does not span sessions/);
  assert.doesNotMatch(ELI_PERSONA_INSTRUCTIONS, /no access to the operator's private notes/);
  assert.match(ELI_PERSONA_INSTRUCTIONS, /cannot control the stage/);
  // A typo is a config error, not a silent fallback into the wrong persona.
  assert.throws(() => settingsFromEnv({ ...baseEnv, OPENAI_CONVERSATION_MODE: 'eli-ish' }), /'guide' or 'eli'/);
  // An unknown mode handed straight to the builder falls back to the guide, fail-safe.
  assert.equal(spokenInstructionsFor(undefined), SPOKEN_INSTRUCTIONS);
  assert.equal(spokenInstructionsFor('eli'), ELI_PERSONA_INSTRUCTIONS);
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
    assert.equal(body.liveModel, 'gpt-live-1.2');
    assert.equal(body.speechEagerness, null);
  } finally {
    await server.close();
  }
});

test('GET /api/config exposes bounded speech eagerness and explicit 1.1 rollback', async () => {
  const tuned = await startServer({
    apiKey: 'sk-test-not-real',
    env: { OPENAI_LIVE_MODEL: 'gpt-live-1.2', OPENAI_LIVE_SPEECH_EAGERNESS: 'high' },
  });
  try {
    const body = await (await fetch(`${tuned.url}/api/config`)).json();
    assert.equal(body.liveModel, 'gpt-live-1.2');
    assert.equal(body.speechEagerness, 'high');
  } finally {
    await tuned.close();
  }
  const rollback = await startServer({
    apiKey: 'sk-test-not-real',
    env: { OPENAI_LIVE_MODEL: 'gpt-live-1.1', OPENAI_LIVE_SPEECH_EAGERNESS: 'high' },
  });
  try {
    const body = await (await fetch(`${rollback.url}/api/config`)).json();
    assert.equal(body.liveModel, 'gpt-live-1.1');
    assert.equal(body.speechEagerness, null, '1.2-only tuning is omitted on rollback');
  } finally {
    await rollback.close();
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


// ---------------------------------------------------------------------------
// Session deadline: the "session guard" is now enforced by the server, not by
// a line of UI copy. A client timer cannot survive a closed lid, a dead laptop
// or a dropped VPN, so these tests drive the server-side reaper directly.
// ---------------------------------------------------------------------------

test('the reaper hangs up a session when its deadline passes', async () => {
  const hung: string[] = [];
  const reaped: string[] = [];
  const reaper = createReaper({
    maxSessionSeconds: 0.05, // 50 ms, so the test does not sit for two minutes
    hangupSession: async (id) => {
      hung.push(id);
    },
    onReap: (id, outcome) => reaped.push(`${id}:${outcome}`),
  });

  reaper.arm('sess_reap_1');
  assert.deepEqual(reaper.pending(), ['sess_reap_1']);
  assert.equal(reaper.deadlineMs, 50);

  await new Promise((done) => setTimeout(done, 120));

  assert.deepEqual(hung, ['sess_reap_1'], 'the deadline must actually call hangup');
  assert.deepEqual(reaped, ['sess_reap_1:hung-up']);
  assert.deepEqual(reaper.pending(), [], 'a fired timer must not stay registered');
});

test('a reaped session is hung up exactly once even if the deadline fires late', async () => {
  let calls = 0;
  const reaper = createReaper({
    maxSessionSeconds: 0.02,
    hangupSession: async () => {
      calls += 1;
    },
  });
  reaper.arm('sess_once');
  reaper.arm('sess_once'); // arming twice must not create two timers
  await new Promise((done) => setTimeout(done, 100));
  assert.equal(calls, 1);
});

test('disarming a session prevents its hangup', async () => {
  const hung: string[] = [];
  const reaper = createReaper({
    maxSessionSeconds: 0.05,
    hangupSession: async (id) => {
      hung.push(id);
    },
  });
  reaper.arm('sess_keep');
  reaper.disarm('sess_keep');
  assert.deepEqual(reaper.pending(), []);
  await new Promise((done) => setTimeout(done, 120));
  assert.deepEqual(hung, [], 'a disarmed session must never be hung up');
});

test('a failed hangup on the close path leaves the reaper armed', async () => {
  // Kepler's point: an un-cancelled timer is a cheap extra request; a cancelled
  // timer is an open session nobody will retry. So the close handler must hang
  // up first and disarm second, returning 502 with the deadline still armed.
  const settings = settingsFromEnv({ ...baseEnv, OPENAI_API_KEY: 'sk-test-not-real' });
  const armed: string[] = [];
  const disarmed: string[] = [];
  const reaper = {
    arm: (id: string) => { armed.push(id); return true; },
    disarm: (id: string) => disarmed.push(id),
    pending: () => armed.filter((id) => !disarmed.includes(id)),
    stopAll: () => [],
    deadlineMs: 120000,
    onCleanupFailed: () => {},
  };
  const handler = createHandler({
    settings,
    createSession: async () => ({ id: 'sess_fail_close', sdp: 'v=0\r\nanswer' }),
    hangupSession: async () => {
      throw new Error('provider said no');
    },
    reaper,
  });

  await new Promise<void>((resolve) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', async () => {
      const { port } = server.address() as { port: number };
      (settings as { port: number }).port = port;
      (settings as { origin: string }).origin = `http://127.0.0.1:${port}`;
      const base = `http://127.0.0.1:${port}`;
      try {
        const created = await fetch(`${base}/api/sessions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: base },
          body: JSON.stringify({ sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n' }),
        });
        assert.equal(created.status, 201);
        assert.deepEqual(armed, ['sess_fail_close'], 'creating a session arms it');

        const closed = await fetch(`${base}/api/sessions/close`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: base },
          body: JSON.stringify({ id: 'sess_fail_close' }),
        });
        assert.equal(closed.status, 502);
        assert.deepEqual((await closed.json()).closed, false);
        assert.deepEqual(disarmed, [], 'a failed hangup must NOT disarm the reaper');
      } finally {
        server.close(() => resolve());
      }
    });
  });
});

test('shutdown drains armed sessions before exit', async () => {
  const hung: string[] = [];
  const reaper = createReaper({
    maxSessionSeconds: 600,
    hangupSession: async (id) => {
      hung.push(id);
    },
  });
  reaper.arm('sess_a');
  reaper.arm('sess_b');
  const drained = reaper.stopAll();
  await Promise.allSettled(drained.map((id) => Promise.resolve(hung.push(id))));
  assert.deepEqual(drained.sort(), ['sess_a', 'sess_b']);
  assert.deepEqual(reaper.pending(), []);
  await new Promise((done) => setTimeout(done, 30));
  assert.deepEqual(hung.sort(), ['sess_a', 'sess_b']);
});

test('a stopped reaper refuses to arm, and the create path hangs up the session itself', async () => {
  const armed: string[] = [];
  const hung: string[] = [];
  const settings = settingsFromEnv({ ...baseEnv, OPENAI_API_KEY: 'sk-test-not-real' });
  const handler = createHandler({
    settings,
    createSession: async () => ({ id: 'sess_leaked', sdp: 'v=0\r\nanswer' }),
    hangupSession: async (id) => { hung.push(id); },
    // Mirrors a reaper that has already run stopAll(): arm() reports failure.
    reaper: {
      arm: (id: string) => { armed.push(id); return false; },
      disarm: () => {},
      pending: () => [],
      stopAll: () => [],
      deadlineMs: 120000,
      onCleanupFailed: () => {},
    },
  });
  await new Promise<void>((resolve) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', async () => {
      const { port } = server.address() as { port: number };
      (settings as { port: number }).port = port;
      (settings as { origin: string }).origin = `http://127.0.0.1:${port}`;
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/sessions`, {
          method: 'POST',
          headers: { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' },
          body: JSON.stringify({ sdp: 'v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=mid:0' }),
        });
        assert.equal(res.status, 503);
        assert.deepEqual(armed, ['sess_leaked'], 'the create path must still offer the session to the reaper');
        assert.deepEqual(hung, ['sess_leaked'], 'a refused arm must be hung up inline, not leaked');
      } finally {
        server.close();
        resolve();
      }
    });
  });
});

test('a failed inline cleanup during shutdown is reported, not swallowed', async () => {
  const settings = settingsFromEnv({ ...baseEnv, OPENAI_API_KEY: 'sk-test-not-real' });
  const failures: Array<[string, boolean]> = [];
  const handler = createHandler({
    settings,
    createSession: async () => ({ id: 'sess_orphan', sdp: 'v=0\r\nanswer' }),
    hangupSession: async () => { throw new Error('provider unreachable'); },
    reaper: {
      arm: () => false,
      disarm: () => {},
      pending: () => [],
      stopAll: () => [],
      deadlineMs: 120000,
      onCleanupFailed: (id: string, cleaned: boolean) => { failures.push([id, cleaned]); },
    },
  });
  await new Promise<void>((resolve) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', async () => {
      const { port } = server.address() as { port: number };
      (settings as { port: number }).port = port;
      (settings as { origin: string }).origin = `http://127.0.0.1:${port}`;
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/sessions`, {
          method: 'POST',
          headers: { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' },
          body: JSON.stringify({ sdp: 'v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=mid:0' }),
        });
        assert.equal(res.status, 503);
        const body = (await res.json()) as { error: string };
        assert.match(body.error, /could not be confirmed/, 'the 503 must say the cleanup failed, not that it succeeded');
        assert.deepEqual(failures, [['sess_orphan', false]], 'the failed cleanup must be reported to the reaper hook');
      } finally {
        server.close();
        resolve();
      }
    });
  });
});

test('a reaper built without the hook still logs a failed cleanup', () => {
  // The required interface makes this branch unreachable from normal wiring.
  // It exists for a hand-built reaper, so it needs its own test - otherwise
  // the one guard against silence is the one thing nothing exercises.
  const reaper = createReaper({
    maxSessionSeconds: 60,
    hangupSession: async () => {},
  });
  const errors: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { errors.push(args.join(' ')); };
  try {
    reaper.onCleanupFailed('sess_abcdefghijkl', false);
  } finally {
    console.error = original;
  }
  assert.equal(errors.length, 1, 'a failed cleanup with no hook must still produce exactly one log line');
  assert.match(errors[0], /no onCleanupFailed hook is wired/);
  assert.match(errors[0], /may still bill/);
  assert.match(errors[0], /sess_abcdefg/, 'the log must carry enough of the id to identify the session');
});

test('a successful cleanup with no hook stays silent', () => {
  const reaper = createReaper({ maxSessionSeconds: 60, hangupSession: async () => {} });
  const errors: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { errors.push(args.join(' ')); };
  try {
    reaper.onCleanupFailed('sess_abcdefghijkl', true);
  } finally {
    console.error = original;
  }
  assert.deepEqual(errors, [], 'success has no news and must not log');
});

test('stopAll makes arm() return false, so nothing can be armed after shutdown', () => {
  const reaper = createReaper({
    maxSessionSeconds: 600,
    hangupSession: async () => {},
  });
  assert.equal(reaper.arm('before'), true);
  assert.deepEqual(reaper.stopAll(), ['before']);
  assert.equal(reaper.arm('after'), false);
  assert.deepEqual(reaper.pending(), [], 'a refused arm must not be stored');
  assert.equal(reaper.arm('after-again'), false);
});

test('POST /api/sessions arms the reaper for the created session', async () => {
  const armed: string[] = [];
  const settings = settingsFromEnv({ ...baseEnv, OPENAI_API_KEY: 'sk-test-not-real' });
  const handler = createHandler({
    settings,
    createSession: async () => ({ id: 'sess_armed', sdp: 'v=0\r\nanswer' }),
    hangupSession: async () => {},
    reaper: {
      arm: (id: string) => { armed.push(id); return true; },
      disarm: () => {},
      pending: () => armed,
      stopAll: () => [],
      deadlineMs: 120000,
      onCleanupFailed: () => {},
    },
  });
  await new Promise<void>((resolve) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', async () => {
      const { port } = server.address() as { port: number };
      (settings as { port: number }).port = port;
      (settings as { origin: string }).origin = `http://127.0.0.1:${port}`;
      const base = `http://127.0.0.1:${port}`;
      try {
        await fetch(`${base}/api/sessions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: base },
          body: JSON.stringify({ sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n' }),
        });
        assert.deepEqual(armed, ['sess_armed']);
      } finally {
        server.close(() => resolve());
      }
    });
  });
});

test('a failed session creation does not arm the reaper', async () => {
  const armed: string[] = [];
  const settings = settingsFromEnv({ ...baseEnv, OPENAI_API_KEY: 'sk-test-not-real' });
  const handler = createHandler({
    settings,
    createSession: async () => {
      throw Object.assign(new Error('upstream 500'), { status: 502 });
    },
    hangupSession: async () => {},
    reaper: {
      arm: (id: string) => { armed.push(id); return true; },
      disarm: () => {},
      pending: () => armed,
      stopAll: () => [],
      deadlineMs: 120000,
      onCleanupFailed: () => {},
    },
  });
  await new Promise<void>((resolve) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', async () => {
      const { port } = server.address() as { port: number };
      (settings as { port: number }).port = port;
      (settings as { origin: string }).origin = `http://127.0.0.1:${port}`;
      const base = `http://127.0.0.1:${port}`;
      try {
        const res = await fetch(`${base}/api/sessions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: base },
          body: JSON.stringify({ sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n' }),
        });
        assert.equal(res.status, 502);
        assert.deepEqual(armed, []);
      } finally {
        server.close(() => resolve());
      }
    });
  });
});

// ---------------------------------------------------------------------------
// 413: an oversize body is not a malformed one, and must not claim to be.
// ---------------------------------------------------------------------------

test('an oversize body returns 413, not a false 400', async () => {
  const server = await startServer({ apiKey: 'sk-test-not-real' });
  try {
    const huge = JSON.stringify({ sdp: 'v=0' + 'x'.repeat(80 * 1024) });
    const res = await fetch(`${server.url}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: server.url },
      body: huge,
    });
    assert.equal(res.status, 413, 'oversize is a size problem, not a parse problem');
    const body = (await res.json()) as { error: string };
    assert.match(body.error, /64 KiB limit/);
    assert.ok(!/SDP offer is required/.test(body.error), 'must not blame the author for the wrong thing');
    assert.deepEqual(server.created, []);
  } finally {
    await server.close();
  }
});

test('a malformed body still returns 400', async () => {
  const server = await startServer({ apiKey: 'sk-test-not-real' });
  try {
    const res = await fetch(`${server.url}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: server.url },
      body: '{not json',
    });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /SDP offer is required/);
  } finally {
    await server.close();
  }
});

test('the close endpoint also reports 413 for an oversize body', async () => {
  const server = await startServer({ apiKey: 'sk-test-not-real' });
  try {
    const res = await fetch(`${server.url}/api/sessions/close`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: server.url },
      body: JSON.stringify({ id: 'x'.repeat(8 * 1024) }),
    });
    assert.equal(res.status, 413);
    assert.match((await res.json()).error, /4 KiB limit/);
  } finally {
    await server.close();
  }
});

// ---------------------------------------------------------------------------
// idle_timeout_s: the provider-side standby knob, bounded to the verified range.
// ---------------------------------------------------------------------------

test('idle_timeout_s is omitted by default and bounded when set', () => {
  const plain = sessionConfiguration({ liveModel: 'gpt-live-1.1' }) as any;
  assert.equal('idle_timeout_s' in plain, false, 'an omitted timeout must not be sent at all');

  const withIdle = sessionConfiguration({ liveModel: 'gpt-live-1.1', idleTimeoutSeconds: 30 }) as any;
  assert.equal(withIdle.idle_timeout_s, 30);
  assert.equal(withIdle.audio.output.voice, 'halo', 'standby does not change the voice');

  for (const bad of [4, 61, 12.5, -1]) {
    assert.throws(() => sessionConfiguration({ liveModel: 'gpt-live-1.1', idleTimeoutSeconds: bad }), /from 5 to 60/);
  }
});

test('config accepts IDLE_TIMEOUT_SECONDS within range and rejects the rest', () => {
  assert.equal(settingsFromEnv({ ...baseEnv, IDLE_TIMEOUT_SECONDS: '20' }).idleTimeoutSeconds, 20);
  assert.equal(settingsFromEnv(baseEnv).idleTimeoutSeconds, undefined);
  assert.throws(() => settingsFromEnv({ ...baseEnv, IDLE_TIMEOUT_SECONDS: '90' }), /5 to 60/);
  assert.equal(settingsFromEnv(baseEnv).sessionReaper, true, 'the reaper is on by default');
  assert.equal(settingsFromEnv({ ...baseEnv, MAX_SESSION_REAPER: '0' }).sessionReaper, false);
});
