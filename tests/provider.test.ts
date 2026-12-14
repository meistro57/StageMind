// Provider settings must be useful without becoming a secret channel.
//
// These tests are offline. The HTTP provider is a fake fetch injected into the
// real SDK factory, so a preflight can never spend money or reach OpenAI. The
// credential service is exercised with a fake probe so apply/refusal ordering is
// deterministic.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { settingsFromEnv } from '../server/config.ts';
import { createHandler } from '../server/http.ts';
import {
  createProviderService,
  probeOpenAIModel,
  validProviderKey,
  type ProviderProbe,
  type ProviderService,
} from '../server/provider.ts';
import { lanIPv4 } from './helpers/lan.ts';

const baseEnv = { PORT: '3031', OPENAI_API_KEY: 'sk-start-secret' } as NodeJS.ProcessEnv;

function probe(overrides: Partial<ProviderProbe> = {}): ProviderProbe {
  return {
    family: 'authenticated',
    status: 200,
    code: null,
    requestId: null,
    retryAfterSeconds: null,
    checkedAt: 1_700_000_000_000,
    latencyMs: 12,
    model: 'gpt-live-1.1',
    metadataAuthenticated: true,
    credentialAccepted: true,
    modelVisible: true,
    liveReadiness: 'unverified',
    message: 'Metadata authenticated. Live readiness is unverified.',
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeService(options: {
  envKey?: string;
  probeImpl?: (input: { apiKey: string }) => Promise<ProviderProbe>;
  activity?: () => { activeSessions: number; rolloverArmed: boolean };
} = {}) {
  const settings = settingsFromEnv({
    ...baseEnv,
    ...(options.envKey !== undefined ? { OPENAI_API_KEY: options.envKey } : {}),
  });
  const replaced: string[] = [];
  let activity = options.activity ?? (() => ({ activeSessions: 0, rolloverArmed: false }));
  const service = createProviderService({
    settings,
    replaceKey: (key) => {
      replaced.push(key);
      settings.apiKey = key;
    },
    activity: () => activity(),
    probe:
      options.probeImpl ??
      (async ({ apiKey }) =>
        apiKey === 'sk-start-secret' ? probe() : probe({ message: 'candidate metadata authenticated' })),
    now: () => 1_700_000_000_000,
  });
  return { service, settings, replaced, setActivity: (next: () => { activeSessions: number; rolloverArmed: boolean }) => (activity = next) };
}

test('status is a read: it never probes and reports configured separately from valid', () => {
  let calls = 0;
  const { service } = makeService({
    probeImpl: async () => {
      calls += 1;
      return probe();
    },
  });
  const status = service.status();
  assert.equal(calls, 0, 'loading status must not contact the provider');
  assert.equal(status.configured, true);
  assert.equal(status.source, 'environment');
  assert.equal(status.liveReadiness, 'unverified');
  assert.equal(status.lastCheckedAt, null);
  assert.equal(status.persistence, 'session-only');
  assert.equal(status.restartRestores, 'environment');
});

test('testing a candidate never changes the active key, source or stored status', async () => {
  const seen: string[] = [];
  const { service, settings, replaced } = makeService({
    probeImpl: async ({ apiKey }) => {
      seen.push(apiKey);
      return probe({ message: 'candidate metadata authenticated' });
    },
  });
  const result = await service.test('sk-candidate-secret');
  assert.equal(result.probe.family, 'authenticated');
  assert.equal(result.stale, false);
  assert.deepEqual(seen, ['sk-candidate-secret']);
  assert.equal(settings.apiKey, 'sk-start-secret');
  assert.deepEqual(replaced, []);
  assert.equal(service.status().lastCheckedAt, null, 'a candidate test is not the current key status');
});

test('testing the current key records status without changing the credential', async () => {
  const { service } = makeService();
  await service.test(null);
  const status = service.status();
  assert.equal(status.lastCheckedAt, probe().checkedAt);
  assert.equal(status.lastProbe?.modelVisible, true);
});

test('a failed candidate leaves the existing key and client untouched', async () => {
  const { service, settings, replaced } = makeService({
    probeImpl: async () =>
      probe({
        family: 'unauthorized',
        status: 401,
        metadataAuthenticated: false,
        credentialAccepted: false,
        message: 'The provider rejected the credential (HTTP 401).',
      }),
  });
  const result = await service.apply('sk-rejected-secret', { confirm: true });
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /rejected/i);
  assert.equal(settings.apiKey, 'sk-start-secret');
  assert.deepEqual(replaced, [], 'replaceKey must not run on a failed candidate');
  assert.equal(service.status().source, 'environment');
});

test('apply requires explicit confirmation and a valid key shape', async () => {
  const { service, replaced } = makeService();
  assert.equal((await service.apply('sk-new-secret', { confirm: false })).ok, false);
  assert.equal((await service.apply('short', { confirm: true })).ok, false);
  assert.equal(service.busy(), false);
  assert.deepEqual(replaced, []);
});

test('apply refuses while a session or rollover is active', async () => {
  const { service, setActivity } = makeService();
  setActivity(() => ({ activeSessions: 1, rolloverArmed: false }));
  const active = await service.apply('sk-new-secret', { confirm: true });
  assert.equal(active.ok, false);
  assert.match(active.error ?? '', /active or pending/i);
  setActivity(() => ({ activeSessions: 0, rolloverArmed: true }));
  const rollover = await service.apply('sk-new-secret', { confirm: true });
  assert.equal(rollover.ok, false);
  assert.match(rollover.error ?? '', /Continuous voice/i);
  assert.equal(service.status().replacementAllowed, false);
});

test('a successful apply swaps the runtime key and reports restart precedence', async () => {
  const { service, settings, replaced } = makeService();
  const result = await service.apply('sk-new-secret', { confirm: true });
  assert.equal(result.ok, true);
  assert.deepEqual(replaced, ['sk-new-secret']);
  assert.equal(settings.apiKey, 'sk-new-secret');
  const status = service.status();
  assert.equal(status.source, 'runtime');
  assert.equal(status.startupSource, 'environment');
  assert.equal(status.restartRestores, 'environment');
  assert.match(status.precedence, /restart restores the environment key/i);
});

test('concurrent checks for the same key are coalesced', async () => {
  const pending = deferred<ProviderProbe>();
  let calls = 0;
  const { service } = makeService({
    probeImpl: async () => {
      calls += 1;
      return pending.promise;
    },
  });
  const a = service.test(null);
  const b = service.test(null);
  pending.resolve(probe());
  await Promise.all([a, b]);
  assert.equal(calls, 1);
});

test('a test finishing after a credential swap is fenced as stale', async () => {
  const slow = deferred<ProviderProbe>();
  const { service } = makeService({
    probeImpl: async ({ apiKey }) => (apiKey === 'sk-start-secret' ? slow.promise : probe()),
  });
  const started = service.test(null);
  const applied = await service.apply('sk-new-secret', { confirm: true });
  assert.equal(applied.ok, true);
  slow.resolve(probe());
  const result = await started;
  assert.equal(result.stale, true, 'the old-key result must not become current status');
  assert.equal(service.status().source, 'runtime');
});

test('concurrent applies are refused, and busy is visible to session creation', async () => {
  const slow = deferred<ProviderProbe>();
  const { service } = makeService({ probeImpl: async () => slow.promise });
  const first = service.apply('sk-new-secret', { confirm: true });
  assert.equal(service.busy(), true);
  const second = await service.apply('sk-other-secret', { confirm: true });
  assert.equal(second.ok, false);
  assert.match(second.error ?? '', /already in progress/i);
  slow.resolve(probe());
  assert.equal((await first).ok, true);
});

test('key validation accepts printable keys and rejects fragments, whitespace and oversize input', () => {
  assert.equal(validProviderKey('sk-abcdefgh'), true);
  assert.equal(validProviderKey('short'), false);
  assert.equal(validProviderKey('sk-has space-123'), false);
  assert.equal(validProviderKey('sk-\n-12345678'), false);
  assert.equal(validProviderKey('x'.repeat(513)), false);
});

// --- the real SDK factory, with a fake HTTP provider ------------------------

function fakeHttp(status: number, body: unknown, headers: Record<string, string> = {}) {
  const calls: Array<{ url: string; method: string; authorization: string | null }> = [];
  const impl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const h = new Headers(init?.headers as HeadersInit | undefined);
    calls.push({ url, method: init?.method ?? 'GET', authorization: h.get('authorization') });
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    });
  };
  return { impl: impl as typeof fetch, calls };
}

test('metadata preflight is a single GET and never a generation or session request', async () => {
  const { impl, calls } = fakeHttp(200, { id: 'gpt-live-1.1' });
  const result = await probeOpenAIModel({ apiKey: 'sk-candidate-secret', model: 'gpt-live-1.1', fetch: impl });
  assert.equal(result.family, 'authenticated');
  assert.equal(result.metadataAuthenticated, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.method, 'GET');
  assert.match(calls[0]!.url, /\/models\/gpt-live-1\.1$/);
  assert.equal(calls[0]!.authorization, 'Bearer sk-candidate-secret');
  assert.doesNotMatch(calls[0]!.url, /live\/sessions/);
});

test('401, 403 and 404 are distinguished without claiming live readiness', async () => {
  const unauthorized = await probeOpenAIModel({
    apiKey: 'sk-candidate-secret',
    model: 'gpt-live-1.1',
    fetch: fakeHttp(401, { error: { code: 'invalid_api_key', message: 'bad sk-candidate-secret' } }).impl,
  });
  assert.equal(unauthorized.family, 'unauthorized');
  assert.equal(unauthorized.credentialAccepted, false);
  assert.doesNotMatch(unauthorized.message, /sk-candidate-secret/);

  const forbidden = await probeOpenAIModel({
    apiKey: 'sk-candidate-secret',
    model: 'gpt-live-1.1',
    fetch: fakeHttp(403, { error: { code: 'restricted', message: 'nope' } }).impl,
  });
  assert.equal(forbidden.family, 'forbidden');
  assert.equal(forbidden.credentialAccepted, true);
  assert.match(forbidden.message, /not proof the key is invalid|may be valid/i);

  const missing = await probeOpenAIModel({
    apiKey: 'sk-candidate-secret',
    model: 'gpt-live-1.1',
    fetch: fakeHttp(404, { error: { code: 'model_not_found' } }).impl,
  });
  assert.equal(missing.family, 'model-unavailable');
  assert.equal(missing.metadataAuthenticated, true);
  assert.equal(missing.modelVisible, false);
});

test('429, 5xx and network failures are named by what was observed only', async () => {
  const rate = await probeOpenAIModel({
    apiKey: 'sk-candidate-secret',
    model: 'gpt-live-1.1',
    fetch: fakeHttp(429, { error: { code: 'rate_limit_exceeded' } }, { 'retry-after': '45' }).impl,
  });
  assert.equal(rate.family, 'rate');
  assert.equal(rate.retryAfterSeconds, 45);
  assert.match(rate.message, /No retries were attempted/i);

  const bare = await probeOpenAIModel({
    apiKey: 'sk-candidate-secret',
    model: 'gpt-live-1.1',
    fetch: fakeHttp(429, {}).impl,
  });
  assert.equal(bare.family, 'rate');
  assert.match(bare.message, /unknown/i);

  const server = await probeOpenAIModel({
    apiKey: 'sk-candidate-secret',
    model: 'gpt-live-1.1',
    fetch: fakeHttp(503, {}).impl,
  });
  assert.equal(server.family, 'server');
  assert.match(server.message, /does not prove the key is invalid/i);

  const offline = await probeOpenAIModel({
    apiKey: 'sk-candidate-secret',
    model: 'gpt-live-1.1',
    fetch: (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch,
  });
  assert.equal(offline.family, 'network');

  const timeoutFetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) return;
      signal.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      });
    })) as typeof fetch;
  const timeout = await probeOpenAIModel({
    apiKey: 'sk-candidate-secret',
    model: 'gpt-live-1.1',
    timeoutMs: 25,
    fetch: timeoutFetch,
  });
  assert.equal(timeout.family, 'timeout');
});

test('a missing key is reported without attempting a request', async () => {
  const { impl, calls } = fakeHttp(200, { id: 'gpt-live-1.1' });
  const result = await probeOpenAIModel({ apiKey: '', model: 'gpt-live-1.1', fetch: impl });
  assert.equal(result.family, 'missing');
  assert.equal(calls.length, 0);
});

// --- HTTP surface -----------------------------------------------------------

function startProviderServer(options: { envKey?: string; probeImpl?: (input: { apiKey: string }) => Promise<ProviderProbe> } = {}) {
  const settings = settingsFromEnv({
    ...baseEnv,
    ...(options.envKey !== undefined ? { OPENAI_API_KEY: options.envKey } : {}),
  });
  const replaced: string[] = [];
  const service: ProviderService = createProviderService({
    settings,
    replaceKey: (key) => {
      replaced.push(key);
      settings.apiKey = key;
    },
    activity: () => ({ activeSessions: 0, rolloverArmed: false }),
    probe:
      options.probeImpl ??
      (async () => probe()),
  });
  const sessions: string[] = [];
  const handler = createHandler({
    settings,
    createSession: async () => {
      sessions.push(settings.apiKey);
      return { id: 'sess_test_1', sdp: 'v=0\r\nanswer' };
    },
    hangupSession: async () => undefined,
    provider: service,
  });
  return new Promise<{ url: string; close: () => Promise<void>; settings: typeof settings; replaced: string[]; sessions: string[] }>((resolve) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      (settings as { port: number }).port = port;
      (settings as { origin: string }).origin = `http://127.0.0.1:${port}`;
      resolve({
        url: `http://127.0.0.1:${port}`,
        settings,
        replaced,
        sessions,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

async function postJson(url: string, path: string, body: unknown, origin = url) {
  const res = await fetch(`${url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify(body),
  });
  return { status: res.status, headers: res.headers, body: await res.json() };
}

test('the settings API exposes status, test and apply without echoing the key', async () => {
  const app = await startProviderServer();
  try {
    const statusRes = await fetch(`${app.url}/api/provider/status`);
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.headers.get('cache-control'), 'no-store');
    const status = await statusRes.json();
    assert.equal(status.provider.configured, true);
    assert.equal(status.provider.liveReadiness, 'unverified');

    const tested = await postJson(app.url, '/api/provider/test', { key: 'sk-candidate-secret' });
    assert.equal(tested.status, 200);
    assert.equal(tested.body.probe.family, 'authenticated');
    assert.doesNotMatch(JSON.stringify(tested.body), /sk-candidate-secret/);

    const applied = await postJson(app.url, '/api/provider/apply', { key: 'sk-candidate-secret', confirm: true });
    assert.equal(applied.status, 200);
    assert.equal(applied.body.applied, true);
    assert.equal(applied.body.status.source, 'runtime');
    assert.deepEqual(app.replaced, ['sk-candidate-secret']);
    assert.doesNotMatch(JSON.stringify(applied.body), /sk-candidate-secret/);

    const session = await postJson(app.url, '/api/sessions', { sdp: 'v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=-\r\n' });
    assert.equal(session.status, 201);
    assert.deepEqual(app.sessions, ['sk-candidate-secret'], 'subsequent sessions must use the replaced client key');
  } finally {
    await app.close();
  }
});

test('a test that finishes after a replacement is refused as stale', async () => {
  const slow = deferred<ProviderProbe>();
  const app = await startProviderServer({
    probeImpl: async ({ apiKey }) => (apiKey === 'sk-start-secret' ? slow.promise : probe()),
  });
  try {
    const pendingTest = postJson(app.url, '/api/provider/test', {});
    await new Promise((resolve) => setTimeout(resolve, 10));
    const applied = await postJson(app.url, '/api/provider/apply', { key: 'sk-new-secret', confirm: true });
    assert.equal(applied.status, 200);
    slow.resolve(probe());
    const tested = await pendingTest;
    assert.equal(tested.status, 409);
    assert.equal(tested.body.stale, true);
    assert.doesNotMatch(JSON.stringify(tested.body), /sk-start-secret|sk-new-secret/);
  } finally {
    await app.close();
  }
});

test('a failed replacement leaves the existing key for later sessions', async () => {
  const app = await startProviderServer({
    probeImpl: async () => probe({ family: 'unauthorized', status: 401, credentialAccepted: false }),
  });
  try {
    const refused = await postJson(app.url, '/api/provider/apply', { key: 'sk-rejected-secret', confirm: true });
    assert.equal(refused.status, 409);
    assert.doesNotMatch(JSON.stringify(refused.body), /sk-rejected-secret/);
    assert.deepEqual(app.replaced, []);
    assert.equal(app.settings.apiKey, 'sk-start-secret');

    const session = await postJson(app.url, '/api/sessions', { sdp: 'v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=-\r\n' });
    assert.equal(session.status, 201);
    assert.deepEqual(app.sessions, ['sk-start-secret']);
  } finally {
    await app.close();
  }
});

test('cross-origin, invalid-key and oversized provider requests are refused safely', async () => {
  const app = await startProviderServer();
  try {
    const cross = await postJson(app.url, '/api/provider/test', { key: 'sk-candidate-secret' }, 'http://evil.example');
    assert.equal(cross.status, 403);

    const invalid = await postJson(app.url, '/api/provider/test', { key: 'has whitespace' });
    assert.equal(invalid.status, 400);
    assert.doesNotMatch(JSON.stringify(invalid.body), /has whitespace/);

    const oversized = await postJson(app.url, '/api/provider/test', { key: 'sk-' + 'a'.repeat(20 * 1024) });
    assert.equal(oversized.status, 413);
  } finally {
    await app.close();
  }
});

test('a LAN client is refused even with a director token', async () => {
  const lanIp = lanIPv4();
  const settings = settingsFromEnv({
    ...baseEnv,
    HOST: lanIp,
    DIRECTOR_TOKEN: 'a'.repeat(32),
  });
  const service = createProviderService({
    settings,
    replaceKey: () => undefined,
    activity: () => ({ activeSessions: 0, rolloverArmed: false }),
    probe: async () => probe(),
  });
  const handler = createHandler({
    settings,
    createSession: async () => ({ id: 'sess_test_1', sdp: 'v=0\r\nanswer' }),
    hangupSession: async () => undefined,
    provider: service,
  });
  const server = createServer(handler);
  const url = await new Promise<string>((resolve) => {
    server.listen(0, lanIp, () => {
      const { port } = server.address() as { port: number };
      (settings as { port: number }).port = port;
      resolve(`http://${lanIp}:${port}`);
    });
  });
  try {
    const res = await fetch(`${url}/api/provider/status`, {
      headers: { authorization: `Bearer ${'a'.repeat(32)}` },
    });
    assert.equal(res.status, 403);
    const body = await res.json();
    assert.match(body.error, /only from this laptop/i);
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
});
