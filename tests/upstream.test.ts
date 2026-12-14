// A live-session create that fails upstream must tell the operator WHICH kind of
// failure it was, and must never leak anything that is not on the allowlist.
//
// Origin: a real hardware test got "Connect failed ... status 429" with no cause
// named -- a depleted balance and a per-minute throttle looked identical, and the
// upstream request id (the only handle support can trace) was discarded. These
// tests pin the new contract: a family, an allowlisted code, the status, the
// request id, Retry-After when present, and a message that says which one it is.
//
// The 429 tests deliberately do NOT assert that 429 IS quota or IS throttling:
// that cause is unknown until the exact code or the account's limits confirm it.
// They assert the server names what the provider actually said and refuses to
// invent the rest.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { settingsFromEnv } from '../server/config.ts';
import { createHandler } from '../server/http.ts';
import { diagnoseUpstreamError, operatorMessage } from '../server/upstream.ts';

const baseEnv = { PORT: '3031' } as NodeJS.ProcessEnv;

function startWithFailure(failure: unknown) {
  const settings = settingsFromEnv({ ...baseEnv, OPENAI_API_KEY: 'sk-test-not-real' });
  const handler = createHandler({
    settings,
    createSession: async () => {
      throw failure;
    },
    hangupSession: async () => undefined,
  });
  return new Promise<{ url: string; close: () => Promise<void> }>((resolve) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      (settings as { port: number }).port = port;
      (settings as { origin: string }).origin = `http://127.0.0.1:${port}`;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

const SDP = 'v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=-\r\n';

async function postSession(url: string) {
  const res = await fetch(`${url}/api/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: url },
    body: JSON.stringify({ sdp: SDP }),
  });
  return { status: res.status, body: await res.json() };
}

/** An SDK-shaped error, as the `openai` client actually throws it. */
function providerError(fields: Record<string, unknown>) {
  return Object.assign(new Error('upstream failure'), fields);
}

test('a depleted balance is named as quota, with code and request id', async () => {
  const srv = await startWithFailure(
    providerError({ status: 429, code: 'insufficient_quota', type: 'insufficient_quota', request_id: 'req_abc123' }),
  );
  try {
    const { status, body } = await postSession(srv.url);
    assert.equal(status, 429);
    assert.equal(body.diagnostic.family, 'quota');
    assert.equal(body.diagnostic.code, 'insufficient_quota');
    assert.equal(body.diagnostic.requestId, 'req_abc123');
    assert.match(body.error, /quota/i);
    assert.match(body.error, /top up/i);
  } finally {
    await srv.close();
  }
});

test('a rate limit is named as throttling, not as billing', async () => {
  const srv = await startWithFailure(
    providerError({ status: 429, code: 'rate_limit_exceeded', type: 'requests', request_id: 'req_rate_1' }),
  );
  try {
    const { status, body } = await postSession(srv.url);
    assert.equal(status, 429);
    assert.equal(body.diagnostic.family, 'rate');
    assert.equal(body.diagnostic.code, 'rate_limit_exceeded');
    assert.match(body.error, /throttl/i);
    assert.doesNotMatch(body.error, /quota/i, 'a rate limit must not be reported as a quota problem');
    assert.match(body.error, /no automatic retries/i);
  } finally {
    await srv.close();
  }
});

test('a bare 429 with no code is reported as an unknown-cause throttle, not a guess', async () => {
  const srv = await startWithFailure(providerError({ status: 429 }));
  try {
    const { status, body } = await postSession(srv.url);
    assert.equal(status, 429);
    assert.equal(body.diagnostic.code, null, 'no code means no code, not a fabricated one');
    assert.equal(body.diagnostic.family, 'rate');
    assert.match(body.error, /throttl/i);
    // It must not claim to know the balance is empty.
    assert.doesNotMatch(body.error, /out of paid quota/i);
  } finally {
    await srv.close();
  }
});

test('a rejected key is named as auth, and the key never appears in the reply', async () => {
  const srv = await startWithFailure(providerError({ status: 401, code: 'invalid_api_key', request_id: 'req_auth_9' }));
  try {
    const { status, body } = await postSession(srv.url);
    assert.equal(status, 401);
    assert.equal(body.diagnostic.family, 'auth');
    const raw = JSON.stringify(body);
    assert.doesNotMatch(raw, /sk-test-not-real/, 'the API key must never reach the browser');
    assert.ok(!('apiKey' in body) && !('headers' in body), 'no credential or header material is returned');
  } finally {
    await srv.close();
  }
});

test('a provider 5xx is reported as a provider-side failure', async () => {
  const srv = await startWithFailure(providerError({ status: 503 }));
  try {
    const { status, body } = await postSession(srv.url);
    assert.equal(status, 503);
    assert.equal(body.diagnostic.family, 'server');
  } finally {
    await srv.close();
  }
});

test('a non-Error rejection still yields a structured 502, not a crash', async () => {
  const srv = await startWithFailure('a string, not an error');
  try {
    const { status, body } = await postSession(srv.url);
    assert.equal(status, 502);
    assert.equal(body.diagnostic.family, 'unknown');
    assert.equal(body.diagnostic.code, null);
    assert.match(body.error, /unknown/i);
  } finally {
    await srv.close();
  }
});

// --- the redaction rules, tested at the unit level so they are cheap to extend

test('diagnosis copies only allowlisted fields; bodies, keys and headers are discarded', () => {
  const leaky = Object.assign(new Error('failed'), {
    status: 429,
    code: 'rate_limit_exceeded',
    request_id: 'req_ok_1',
    apiKey: 'sk-leak-me',
    body: { sdp: 'v=0 secret offer' },
    headers: { authorization: 'Bearer sk-leak-me' },
  });
  const d = diagnoseUpstreamError(leaky);
  assert.deepEqual(d, {
    code: 'rate_limit_exceeded',
    status: 429,
    requestId: 'req_ok_1',
    causeKnown: true,
    retryAfterSeconds: null,
    family: 'rate',
  });
  const text = operatorMessage(d);
  assert.doesNotMatch(text, /sk-leak-me|secret offer|Bearer/);
});

test('a bare 429 is described as unknown cause, not proven throttling', () => {
  const d = diagnoseUpstreamError(providerError({ status: 429 }));
  assert.equal(d.causeKnown, false);
  const text = operatorMessage(d);
  assert.match(text, /unknown/i);
  assert.match(text, /throttling is possible/i);
  assert.doesNotMatch(text, /out of paid quota/i);
});

test('an unknown first code does not mask a known nested code', () => {
  const d = diagnoseUpstreamError(
    providerError({ status: 429, code: 'mystery_code', error: { code: 'insufficient_quota' } }),
  );
  assert.equal(d.code, 'insufficient_quota');
  assert.equal(d.family, 'quota');
  assert.equal(d.causeKnown, true);
});

test('SDK requestID and the x-request-id header are both accepted, sanitised', () => {
  const fromSdk = diagnoseUpstreamError(providerError({ status: 500, requestID: 'req_sdk_1' }));
  assert.equal(fromSdk.requestId, 'req_sdk_1');
  const fromHeader = diagnoseUpstreamError(
    providerError({ status: 500, headers: new Headers({ 'x-request-id': 'req_header_2' }) }),
  );
  assert.equal(fromHeader.requestId, 'req_header_2');
});

test('Retry-After is bounded and never copied as arbitrary header text', () => {
  const bounded = diagnoseUpstreamError(providerError({ status: 429, headers: { 'retry-after': '9000' } }));
  assert.equal(bounded.retryAfterSeconds, 3600);
  const junk = diagnoseUpstreamError(providerError({ status: 429, headers: { 'retry-after': 'not a date' } }));
  assert.equal(junk.retryAfterSeconds, null);
});

test('an unexpected code string is not echoed; unknown families stay unproven', () => {
  const d = diagnoseUpstreamError(providerError({ status: 429, code: 'some_new_quota_thing' }));
  assert.equal(d.code, null, 'only allowlisted codes are named');
  assert.equal(d.family, 'rate');
});

test('a malformed request id is dropped rather than quoted', () => {
  const d = diagnoseUpstreamError(providerError({ status: 500, request_id: 'bad id with spaces\n' }));
  assert.equal(d.requestId, null);
});

test('nested SDK error shapes are read without touching their bodies', () => {
  const d = diagnoseUpstreamError({ status: 429, error: { code: 'insufficient_quota', type: 'insufficient_quota' } });
  assert.equal(d.family, 'quota');
  assert.equal(d.code, 'insufficient_quota');
});
