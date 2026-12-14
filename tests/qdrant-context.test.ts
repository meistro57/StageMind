import test from 'node:test';
import assert from 'node:assert/strict';
import { createQdrantAdapter } from '../server/qdrant-context.ts';

function stubFetch(reply: { status?: number; body?: unknown }, calls: Array<{ url: string; init?: RequestInit }> = []) {
  const impl = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const status = reply.status ?? 200;
    return new Response(JSON.stringify(reply.body ?? {}), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  };
  return impl as unknown as typeof fetch;
}

test('a Qdrant search is scoped, bounded and returns provenance-bearing records', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const adapter = createQdrantAdapter({
    baseUrl: 'http://127.0.0.1:6333',
    collection: 'stage_notes',
    scope: 'private:prod-a',
    fetchImpl: stubFetch(
      {
        body: {
          result: {
            points: [
              {
                score: 0.9,
                payload: {
                  text: 'We approved the blue theme.',
                  source_ref: 'meeting:2026-12-10',
                  verification_status: 'verified',
                },
              },
              { payload: { text: '' } },
            ],
          },
        },
      },
      calls,
    ),
  });
  const result = await adapter.search('blue theme', 4);
  assert.equal(result.ok, true);
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0]!.text, 'We approved the blue theme.');
  assert.equal(result.records[0]!.sourceRef, 'meeting:2026-12-10');
  assert.equal(result.records[0]!.verificationStatus, 'verified');
  const request = calls[0]!;
  assert.match(request.url, /\/collections\/stage_notes\/points\/query$/);
  const body = JSON.parse(String(request.init?.body));
  assert.deepEqual(body.filter.must[0], { key: 'scope', match: { value: 'private:prod-a' } });
  assert.equal(body.limit, 4);
});

test('an embedding function is used when supplied, and the query text never leaks', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const adapter = createQdrantAdapter({
    baseUrl: 'http://127.0.0.1:6333/',
    collection: 'stage_notes',
    scope: 'public:prod-a',
    embed: async () => [0.1, 0.2, 0.3],
    fetchImpl: stubFetch({ body: { result: { points: [] } } }, calls),
  });
  await adapter.search('anything');
  const body = JSON.parse(String(calls[0]!.init?.body));
  assert.deepEqual(body.query, [0.1, 0.2, 0.3]);
});

test('Qdrant deletion is scoped to this production and never global', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const adapter = createQdrantAdapter({
    baseUrl: 'http://127.0.0.1:6333',
    collection: 'stage_notes',
    scope: 'private:prod-b',
    fetchImpl: stubFetch({ body: { result: { status: 'completed' } } }, calls),
  });
  const result = await adapter.deleteScope();
  assert.equal(result.ok, true);
  assert.match(calls[0]!.url, /\/points\/delete\?wait=true$/);
  const body = JSON.parse(String(calls[0]!.init?.body));
  assert.deepEqual(body.filter.must, [{ key: 'scope', match: { value: 'private:prod-b' } }]);
});

test('misconfiguration is reported without a network call', async () => {
  let called = false;
  const adapter = createQdrantAdapter({
    baseUrl: 'ftp://example.test',
    collection: 'stage_notes',
    scope: 'private:prod',
    fetchImpl: (async () => {
      called = true;
      return new Response('{}');
    }) as unknown as typeof fetch,
  });
  const result = await adapter.search('anything');
  assert.equal(result.unavailable, true);
  assert.equal(called, false);
});
