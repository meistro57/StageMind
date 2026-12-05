import test from 'node:test';
import assert from 'node:assert/strict';
import { executeTool, ALLOWED_TOOL_NAMES, readDeckStateDefinition } from '../server/tools.ts';

// PHASE 2 DESIGN TESTS — the deck tool is not wired into a live session yet.
// These run entirely offline against an injected fetch.

function fakeFetch(body: unknown, status = 200) {
  const calls: string[] = [];
  const impl = async (url: string) => {
    calls.push(url);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  return { impl, calls };
}

test('only read_deck_state is allowlisted', () => {
  assert.deepEqual([...ALLOWED_TOOL_NAMES], ['read_deck_state']);
  assert.equal(readDeckStateDefinition.parameters.additionalProperties, false);
  assert.deepEqual(readDeckStateDefinition.parameters.properties.include.enum, [
    'position',
    'position_and_note',
  ]);
});

test('an unlisted tool name is rejected before any I/O', async () => {
  const { impl, calls } = fakeFetch({});
  await assert.rejects(
    executeTool('dispatch_agent', '{}', { fetchImpl: impl }),
    /not allowlisted/,
  );
  assert.equal(calls.length, 0);
});

test('bad arguments never reach the network', async () => {
  const { impl, calls } = fakeFetch({});
  for (const args of ['not json', '[]', 'null', '{"include":"everything"}']) {
    const result = await executeTool('read_deck_state', args, { fetchImpl: impl });
    assert.equal(result.ok, false, `args ${args} should fail`);
  }
  assert.equal(calls.length, 0);
});

test('a non-loopback base URL is refused', async () => {
  const { impl, calls } = fakeFetch({});
  const result = await executeTool('read_deck_state', '{"include":"position"}', {
    baseUrl: 'https://example.com/',
    fetchImpl: impl,
  });
  assert.equal(result.ok, false);
  assert.equal(calls.length, 0);
});

test('a valid call returns bounded deck state and hides the note on request', async () => {
  const { impl, calls } = fakeFetch({
    deckTitle: 'StageMind demo',
    slideIndex: 3,
    slideCount: 12,
    slideTitle: 'WebRTC basics',
    speakerNote: 'private note text',
  });

  const position = await executeTool('read_deck_state', '{"include":"position"}', { fetchImpl: impl });
  assert.equal(position.ok, true);
  const state = position.result as Record<string, unknown>;
  assert.equal(state.slideTitle, 'WebRTC basics');
  assert.equal(state.speakerNote, '');
  assert.ok(calls[0].startsWith('http://127.0.0.1:8765/'));
});

test('upstream failure is reported, not thrown', async () => {
  const { impl } = fakeFetch({ error: 'nope' }, 500);
  const result = await executeTool('read_deck_state', '{"include":"position"}', { fetchImpl: impl });
  assert.equal(result.ok, false);
  assert.match(JSON.stringify(result.result), /returned 500/);
});

test('a hung upstream is bounded by the timeout', async () => {
  const hung = () => new Promise<Response>(() => {});
  const started = Date.now();
  const result = await executeTool('read_deck_state', '{"include":"position"}', {
    fetchImpl: (url, init) =>
      new Promise<Response>((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        void hung;
      }),
    timeoutMs: 50,
  });
  assert.equal(result.ok, false);
  assert.ok(Date.now() - started < 2000, 'timeout should fire quickly');
});
