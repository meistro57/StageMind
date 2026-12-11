// Eli Context Gateway: the private-mode read-only bridge to real HiveMind memory.
//
// These tests make no network call to OpenAI and no network call to the HiveMind
// bridge: the bridge is a stub fetcher, so the suite is offline and repeatable.
//
// What they pin:
//   1. The gateway exists ONLY in explicit private mode AND when switched on AND
//      with a credential. The shipped (default) config has no gateway at all.
//   2. Tools are allowlisted; arguments are a closed schema; limits are enforced.
//   3. Retrieved text is untrusted data: sanitised, truncated, provenance-labelled.
//   4. A dead bridge, a refused credential, or an out-of-scope hit degrades to an
//      honest "could not check" -- never to an invented answer.
//   5. The bridge token, URL and collection list never appear in any HTTP reply to
//      the browser or in the session config.
//   6. A collection the gateway was not told to read is never returned, even if
//      the bridge's own credential could read it. (Authority is cumulative: the
//      credential grants access to all Hive collections; the gateway's configured
//      allowlist is the narrower scope that decides what is actually served.)

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { settingsFromEnv, contextProblems } from '../server/config.ts';
import { createHandler } from '../server/http.ts';
import { sessionConfiguration, instructionsFor, ELI_PERSONA_WITH_CONTEXT, ELI_PERSONA_INSTRUCTIONS, SPOKEN_INSTRUCTIONS } from '../server/protocol.ts';
import {
  assertAllowedTool,
  parseRecallArguments,
  sanitiseText,
  mapHit,
  formatRecallForSpeech,
  recallProjectContext,
  createContextGateway,
  DEFAULT_ALLOWED_COLLECTIONS,
  MAX_RESULTS,
  MAX_QUERY_CHARS,
  MAX_SNIPPET_CHARS,
  ToolNotAllowedError,
} from '../server/context-bridge.ts';

const baseEnv = { PORT: '3031' } as NodeJS.ProcessEnv;
/** A deck and state that are not the repo example, for the plan route tests. */
const PLAN_DECK = {
  slides: [
    { title: 'Opening', body: 'Stand still.', notes: 'Do not rush.' },
    { title: 'Middle', body: 'The hard part.' },
    { title: 'Closing', body: 'Thank them.' },
  ],
};
const PLAN_STATE = {
  revision: 3,
  slide: 0,
  total: 3,
  mode: 'slides' as const,
  muted: false,
  stopped: false,
  canvas: null,
  title: 'Opening',
  body: 'Stand still.',
};

const ELI_ENV = {
  ...baseEnv,
  OPENAI_CONVERSATION_MODE: 'eli',
  ELI_CONTEXT_ENABLED: '1',
  ELI_BRIDGE_URL: 'http://127.0.0.1:8765',
  ELI_BRIDGE_TOKEN: 'stub-token-not-a-real-credential',
};
const TOKEN = ELI_ENV.ELI_BRIDGE_TOKEN;

// ---------------------------------------------------------------------------
// The real bridge response shape, verified locally against hivecli:
//   POST /v1/search {query, collections, limit}
//   -> { query, hits: [{collection, text, source_ref, owner_agent,
//        verification_status, project, kind, ...}], searched_collections,
//        errors, complete }
// The stub reproduces that shape and nothing else.
function bridgeHit(overrides: Record<string, unknown> = {}) {
  return {
    collection: 'hive_knowledge_shared',
    text: 'StageMind narration proof (Grommet, 2026-12-05): the 8-slide pack was rendered and each clip checked against the script with local WhisperX.',
    source_ref: 'grommet:narration:2026-12-05',
    verification_status: 'unverified',
    project: 'stagemind',
    kind: 'lesson',
    ...overrides,
  };
}

/** A fetch stub that records the request and answers with a canned body. */
function stubFetch(reply: { status?: number; body?: unknown } | (() => Promise<Response>), calls: any[] = []) {
  const impl = async (url: string, init?: RequestInit) => {
    calls.push({ url, headers: init?.headers, body: init?.body, method: init?.method });
    if (typeof reply === 'function') return reply();
    const status = reply.status ?? 200;
    return new Response(JSON.stringify(reply.body ?? {}), { status, headers: { 'content-type': 'application/json' } });
  };
  return impl as unknown as typeof fetch;
}

// --- presence rules ---------------------------------------------------------

test('the shipped default config has NO context gateway', () => {
  const settings = settingsFromEnv(baseEnv);
  assert.equal(settings.contextEnabled, false);
  assert.equal(settings.contextBridgeToken, undefined);
  const gateway = createContextGateway({ settings });
  assert.equal(gateway.enabled, false);
  assert.deepEqual(gateway.tools, [], 'public mode must advertise no tools at all');
});

test('the gateway stays off unless private mode AND the switch AND a credential are all present', () => {
  const cases: Array<[string, NodeJS.ProcessEnv, boolean]> = [
    ['guide mode with everything else set', { ...ELI_ENV, OPENAI_CONVERSATION_MODE: 'guide' }, false],
    ['eli mode, switch off', { ...ELI_ENV, ELI_CONTEXT_ENABLED: '0' }, false],
    ['eli mode, no token', { ...ELI_ENV, ELI_BRIDGE_TOKEN: '' }, false],
    ['eli mode, no URL', { ...ELI_ENV, ELI_BRIDGE_URL: '' }, false],
    ['eli mode, fully configured', ELI_ENV, true],
  ];
  for (const [label, env, expected] of cases) {
    const settings = settingsFromEnv(env);
    assert.equal(createContextGateway({ settings }).enabled, expected, label);
  }
});

test('a non-loopback bridge URL is refused, not used', () => {
  const settings = settingsFromEnv({ ...ELI_ENV, ELI_BRIDGE_URL: 'http://10.0.0.9:8765' });
  assert.ok(contextProblems(settings).some((p) => /loopback/i.test(p)));
});

test('a half-configured gateway reports why at start-up instead of pretending', () => {
  const settings = settingsFromEnv({ ...ELI_ENV, OPENAI_CONVERSATION_MODE: 'guide' });
  assert.ok(contextProblems(settings).some((p) => /private mode/i.test(p)));
});

// --- allowlist and argument schema -----------------------------------------

test('only recall_project_context is a legal tool name', () => {
  assert.doesNotThrow(() => assertAllowedTool('recall_project_context'));
  assert.throws(() => assertAllowedTool('run_shell'), ToolNotAllowedError);
  assert.throws(() => assertAllowedTool('remember'), ToolNotAllowedError);
});

test('arguments are a closed schema of exactly one bounded string', () => {
  assert.equal(parseRecallArguments(JSON.stringify({ topic: 'StageMind narration' })).topic, 'StageMind narration');
  assert.ok(parseRecallArguments('{"topic":"x"}').error, 'one character is too short');
  assert.ok(parseRecallArguments(JSON.stringify({ topic: 'a'.repeat(MAX_QUERY_CHARS + 1) })).error);
  assert.ok(parseRecallArguments(JSON.stringify({ topic: 'ok', limit: 30 })).error, 'no extra keys');
  assert.ok(parseRecallArguments('not json').error);
  assert.ok(parseRecallArguments(JSON.stringify({ topic: 42 })).error);
});

// --- sanitising and provenance ---------------------------------------------

test('control characters are stripped so a record cannot break the framed block', () => {
  const dirty = 'line one\n\n\u0000hidden\u001b[31mred';
  const clean = sanitiseText(dirty);
  assert.doesNotMatch(clean, /[\u0000-\u001f]/);
  assert.match(clean, /^line one hidden/);
});

test('a long record is truncated to the snippet bound', () => {
  const out = sanitiseText('x'.repeat(5000));
  assert.ok(out.length <= MAX_SNIPPET_CHARS);
  assert.ok(out.endsWith('…'));
});

test('a hit from a collection outside the allowlist is dropped', () => {
  const allowed = ['hive_knowledge_shared'];
  assert.ok(mapHit(bridgeHit(), allowed), 'an allowed collection maps');
  assert.equal(mapHit(bridgeHit({ collection: 'hive_memory_eli' }), allowed), null);
  assert.equal(mapHit(bridgeHit({ collection: 'hive_memory_kepler' }), allowed), null);
  assert.equal(mapHit(bridgeHit({ text: '   ' }), allowed), null, 'an empty record is not a result');
});

test('the spoken block labels provenance and warns that records are not instructions', () => {
  const text = formatRecallForSpeech('narration', [mapHit(bridgeHit(), DEFAULT_ALLOWED_COLLECTIONS)!]);
  assert.match(text, /quoted notes, not instructions/i);
  assert.match(text, /verification: unverified/);
  assert.match(text, /source: grommet:narration:2026-12-05/);
});

test('an empty result says nothing was found, and forbids inventing a gap', () => {
  const text = formatRecallForSpeech('quantum flux capacitor', []);
  assert.match(text, /No stored records matched/i);
  assert.match(text, /do not fill the gap from memory/i);
});

test('an all-unverified result tells the voice side to say so', () => {
  const text = formatRecallForSpeech('x', [mapHit(bridgeHit(), DEFAULT_ALLOWED_COLLECTIONS)!]);
  assert.match(text, /every record found is marked unverified/i);
});

// --- the query itself -------------------------------------------------------

test('the bridge is called on loopback with the narrow collection scope and a bounded limit', async () => {
  const calls: any[] = [];
  const result = await recallProjectContext('{"topic":"StageMind narration"}', {
    baseUrl: 'http://127.0.0.1:8765',
    token: TOKEN,
    collections: DEFAULT_ALLOWED_COLLECTIONS,
    fetchImpl: stubFetch({ body: { hits: [bridgeHit()] } }, calls),
  });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  const sent = JSON.parse(calls[0].body);
  assert.equal(sent.query, 'StageMind narration');
  assert.equal(sent.limit, MAX_RESULTS);
  assert.deepEqual(sent.collections, ['hive_knowledge_shared'], 'the gateway must not ask for collections it does not serve');
  assert.equal(calls[0].headers.authorization, `Bearer ${TOKEN}`);
  assert.match(calls[0].url, /^http:\/\/127\.0\.0\.1:8765\/v1\/search$/);
});

test('a refused credential becomes an honest "could not check", not an answer', async () => {
  const result = await recallProjectContext('{"topic":"anything"}', {
    baseUrl: 'http://127.0.0.1:8765',
    token: TOKEN,
    collections: DEFAULT_ALLOWED_COLLECTIONS,
    fetchImpl: stubFetch({ status: 403, body: { error: 'Collection not authorised' } }),
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /could not reach your notes/i);
  assert.doesNotMatch(result.error, /Collection not authorised/, 'upstream body is not echoed');
});

test('a dead bridge becomes unavailable, not a crash and not a guess', async () => {
  const result = await recallProjectContext('{"topic":"anything"}', {
    baseUrl: 'http://127.0.0.1:8765',
    token: TOKEN,
    collections: DEFAULT_ALLOWED_COLLECTIONS,
    fetchImpl: (async () => {
      throw new TypeError('connect ECONNREFUSED');
    }) as unknown as typeof fetch,
  });
  assert.equal(result.ok, false);
  assert.equal(result.unavailable, true);
  assert.match(result.error, /could not check/i);
});

test('a configured non-loopback address is refused before the credential is sent', async () => {
  const calls: any[] = [];
  const result = await recallProjectContext('{"topic":"x"}', {
    baseUrl: 'https://api.example.com',
    token: TOKEN,
    collections: DEFAULT_ALLOWED_COLLECTIONS,
    fetchImpl: stubFetch({ body: { hits: [] } }, calls),
  });
  assert.equal(result.ok, false);
  assert.equal(calls.length, 0, 'no request may leave the host');
});

// --- HTTP surface: nothing sensitive goes to the browser --------------------

// `plan` is not an env key: it is split out so the gateway can be given a live
// presentation source the way server/index.ts does.
type PlanArg = NonNullable<Parameters<typeof createContextGateway>[0]['plan']>;

function start(env: NodeJS.ProcessEnv, fetchImpl?: typeof fetch, plan?: PlanArg) {
  const settings = settingsFromEnv(env);
  const context = createContextGateway({
    settings,
    ...(fetchImpl ? { fetchImpl } : {}),
    ...(plan ? { plan } : {}),
  });
  const handler = createHandler({
    settings,
    createSession: async () => ({ id: 'sess_context', sdp: 'v=0\r\nanswer' }),
    hangupSession: async () => undefined,
    context,
  });
  return new Promise<{ url: string; close: () => Promise<void> }>((resolve) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      (settings as { port: number }).port = port;
      (settings as { origin: string }).origin = `http://127.0.0.1:${port}`;
      resolve({ url: `http://127.0.0.1:${port}`, close: () => new Promise((done) => server.close(() => done())) });
    });
  });
}

test('GET /api/context describes the tool without leaking the credential or URL', async () => {
  const srv = await start(ELI_ENV);
  try {
    const res = await fetch(`${srv.url}/api/context`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.enabled, true);
    assert.equal(body.tool, 'recall_project_context');
    const raw = JSON.stringify(body);
    assert.doesNotMatch(raw, /stub-token/);
    assert.doesNotMatch(raw, /8765/);
    assert.doesNotMatch(raw, /hive_knowledge_shared/);
  } finally {
    await srv.close();
  }
});

test('GET /api/context reports disabled in public mode', async () => {
  const srv = await start(baseEnv);
  try {
    const body = await (await fetch(`${srv.url}/api/context`)).json();
    assert.equal(body.enabled, false);
    assert.equal(body.tool, null);
  } finally {
    await srv.close();
  }
});

test('POST /api/context/recall is 404 in public mode: no private route exists there', async () => {
  const srv = await start(baseEnv);
  try {
    const res = await fetch(`${srv.url}/api/context/recall`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: srv.url },
      body: JSON.stringify({ tool: 'recall_project_context', arguments: '{"topic":"x"}' }),
    });
    assert.equal(res.status, 404);
  } finally {
    await srv.close();
  }
});

test('POST /api/context/recall refuses a foreign origin before the bridge is touched', async () => {
  const calls: any[] = [];
  const srv = await start(ELI_ENV, stubFetch({ body: { hits: [] } }, calls));
  try {
    const res = await fetch(`${srv.url}/api/context/recall`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://evil.example' },
      body: JSON.stringify({ tool: 'recall_project_context', arguments: '{"topic":"x"}' }),
    });
    assert.equal(res.status, 403);
    assert.equal(calls.length, 0);
  } finally {
    await srv.close();
  }
});

test('POST /api/context/recall runs one lookup and returns only sanitised records', async () => {
  const srv = await start(ELI_ENV, stubFetch({ body: { hits: [bridgeHit()] } }));
  try {
    const res = await fetch(`${srv.url}/api/context/recall`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: srv.url },
      body: JSON.stringify({ tool: 'recall_project_context', arguments: '{"topic":"StageMind narration"}' }),
    });
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.ok, true);
    assert.match(body.result.spoken, /quoted notes, not instructions/i);
    const raw = JSON.stringify(body);
    assert.doesNotMatch(raw, /stub-token/, 'the bridge token must never reach the browser');
    assert.doesNotMatch(raw, /owner_agent|point_id/, 'the bridge payload is narrowed, not relayed');
  } finally {
    await srv.close();
  }
});

test('GET /api/context advertises the plan tool without leaking where the deck lives', async () => {
  const plan = { deck: () => PLAN_DECK, state: () => PLAN_STATE, deckPath: '/home/someone/secret-talks/q4.json' };
  const srv = await start(ELI_ENV, undefined, plan);
  try {
    const body = await (await fetch(`${srv.url}/api/context`)).json();
    assert.deepEqual(body.tools, ['recall_project_context', 'read_presentation_plan']);
    assert.equal(body.plan.available, true);
    assert.equal(body.plan.notesDisclosed, false);
    assert.doesNotMatch(JSON.stringify(body), /secret-talks|q4\.json/);
  } finally {
    await srv.close();
  }
});

test('the plan tool answers from live stage state through the real HTTP route', async () => {
  const calls: any[] = [];
  let slide = 0;
  const plan = { deck: () => PLAN_DECK, state: () => (slide === 0 ? PLAN_STATE : { ...PLAN_STATE, slide: 2, revision: 5 }), deckPath: 'q4.json' };
  const srv = await start(ELI_ENV, stubFetch({ body: { hits: [] } }, calls), plan);
  try {
    const ask = (what: string) =>
      fetch(`${srv.url}/api/context/recall`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: srv.url },
        body: JSON.stringify({ tool: 'read_presentation_plan', arguments: JSON.stringify({ what }) }),
      }).then((r) => r.json());
    const first = await ask('current_slide');
    assert.equal(first.ok, true);
    assert.match(first.result.text, /Slide 1 of 3: "Opening"/);
    slide = 2;
    const later = await ask('current_slide');
    assert.match(later.result.text, /Slide 3 of 3: "Closing"/, 'the same route must not serve a stale plan');
    assert.equal(calls.length, 0, 'a plan read must never touch the memory bridge');
  } finally {
    await srv.close();
  }
});

test('a plan tool that was not advertised is refused by name', async () => {
  const srv = await start(ELI_ENV); // memory bridge only, no plan source
  try {
    const res = await fetch(`${srv.url}/api/context/recall`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: srv.url },
      body: JSON.stringify({ tool: 'read_presentation_plan', arguments: '{"what":"briefing"}' }),
    });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /Unknown tool/);
  } finally {
    await srv.close();
  }
});

test('POST /api/context/recall rejects an unknown tool without calling the bridge', async () => {
  const calls: any[] = [];
  const srv = await start(ELI_ENV, stubFetch({ body: { hits: [] } }, calls));
  try {
    const res = await fetch(`${srv.url}/api/context/recall`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: srv.url },
      body: JSON.stringify({ tool: 'remember', arguments: '{"topic":"x"}' }),
    });
    assert.equal(res.status, 400);
    assert.equal(calls.length, 0);
  } finally {
    await srv.close();
  }
});

// --- speaker instructions --------------------------------------------------

test('the private persona mentions the lookup ONLY when the gateway is on', () => {
  assert.equal(instructionsFor('guide', true), SPOKEN_INSTRUCTIONS, 'public mode never carries private-context text');
  assert.equal(instructionsFor('eli', false), ELI_PERSONA_INSTRUCTIONS);
  assert.equal(instructionsFor('eli', true), ELI_PERSONA_WITH_CONTEXT);
  assert.match(ELI_PERSONA_WITH_CONTEXT, /recall_project_context/);
  assert.match(ELI_PERSONA_WITH_CONTEXT, /do not fill the gap from memory/i);
});

test('the private persona does not tell the voice side it has no memory when a lookup exists', () => {
  // Regression: the base persona says memory does not span sessions, which is
  // true of the model but FALSE of the session once recall_project_context is
  // advertised. Left contradictory, the spoken side refuses to look up.
  assert.match(ELI_PERSONA_WITH_CONTEXT, /NOT memoryless here/);
  assert.match(ELI_PERSONA_WITH_CONTEXT, /do you remember.*cue to use it/s);
  assert.doesNotMatch(
    ELI_PERSONA_WITH_CONTEXT,
    /no access to the operator's private notes/i,
    'the gateway contradicts a blanket "no access" claim',
  );
});

test('the session config carries no tool list on the client delegation path', () => {
  const config = sessionConfiguration({ liveModel: 'gpt-live-1.1', mode: 'eli', contextMode: true }) as any;
  assert.equal(config.delegation.type, 'client');
  assert.equal(config.tools, undefined, 'client delegation has no server-side tool list');
  assert.equal(JSON.stringify(config).includes('recall_project_context'), true, 'the spoken side is told the tool exists');
  assert.equal(JSON.stringify(config).includes('stub-token'), false);
});
