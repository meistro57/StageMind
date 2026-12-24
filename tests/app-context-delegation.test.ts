// Does the SHIPPED bench client actually ANSWER a private-mode delegation?
//
// The server advertises one read-only lookup. The spoken model asks for it by
// delegating to "client"; the browser is then responsible for getting a result
// back to the live session. Nobody tests that path in the browser, so it can
// silently do nothing: the model asks, gets silence, and improvises.
//
// This runs client/app.js -- the shipped file -- against a DOM stub and a stub
// fetch, like tests/app-transcript.test.ts. No network, no provider, no charge.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';

interface El {
  tag: string;
  className: string;
  dataset: Record<string, string>;
  textContent: string;
  children: El[];
  lastChild: El | null;
  append: (...nodes: unknown[]) => void;
  appendChild: (child: El) => void;
  addEventListener: (type: string, fn: () => void) => void;
  parent: El | null;
  scrollTop: number;
  scrollHeight: number;
  disabled: boolean;
}

function makeElement(tag = 'div'): El {
  const el: El = {
    tag,
    className: '',
    dataset: {},
    textContent: '',
    children: [],
    lastChild: null,
    scrollTop: 0,
    scrollHeight: 100,
    disabled: false,
    parent: null,
    append(...nodes: unknown[]) {
      for (const n of nodes) {
        if (typeof n === 'string') {
          const t = makeElement('#text');
          t.textContent = n;
          el.children.push(t);
        } else {
          const e = n as El;
          e.parent = el;
          el.children.push(e);
        }
        el.lastChild = el.children[el.children.length - 1] ?? null;
      }
    },
    appendChild(child: El) {
      el.append(child);
    },
    addEventListener() {
      /* buttons are not clicked here */
    },
  };
  return el;
}

type Call = { url: string; init?: RequestInit };
type Reply = { status?: number; body?: unknown } | 'network-error';

/**
 * Boot the client with controllable HTTP and a fake data channel. `replies`
 * answers by URL substring, so a test can set up the shape endpoint and the
 * recall endpoint differently.
 */
function boot(replies: Record<string, Reply>) {
  const byId = new Map<string, El>();
  for (const id of ['start', 'stop', 'status', 'config', 'log', 'player']) byId.set(id, makeElement());
  const logEl = makeElement();
  byId.set('log', logEl);

  const doc = {
    getElementById: (id: string) => byId.get(id) ?? null,
    createElement: (tag: string) => makeElement(tag),
    createTextNode: (text: string) => {
      const t = makeElement('#text');
      t.textContent = text;
      return t;
    },
  };

  const calls: Call[] = [];
  const fetchStub = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    // Longest key first: '/api/context/recall' also contains '/api/context'.
    const key = Object.keys(replies)
      .sort((a, b) => b.length - a.length)
      .find((k) => url.includes(k));
    const reply = key ? replies[key]! : ({ body: {} } as Reply);
    if (reply === 'network-error') throw new TypeError('connect ECONNREFUSED');
    return {
      ok: (reply.status ?? 200) < 400,
      status: reply.status ?? 200,
      json: async () => reply.body ?? {},
    };
  };

  const win = {
    document: doc,
    addEventListener: () => undefined,
    isSecureContext: true,
    RTCPeerConnection: function Stub() {},
    navigator: { mediaDevices: { getUserMedia: () => Promise.resolve() }, sendBeacon: () => true },
    fetch: fetchStub,
    setTimeout,
    clearTimeout,
    console,
  };
  const ctx = vm.createContext({
    ...win,
    window: win,
    document: doc,
    navigator: win.navigator,
    console,
    JSON,
    Math,
    Date,
    Promise,
    Map,
    Error,
    TypeError,
    TextEncoder,
    setTimeout,
    clearTimeout,
  });
  const code =
    readFileSync(resolve('client/app.js'), 'utf8') +
    '\n;globalThis.__bench = { handleServerEvent, answerDelegation, loadContextAvailability, setChannel: (c) => { channel = c; }, getContextAvailable: () => contextAvailable, createSessionForTest: async () => { const r = await fetch("/api/sessions", { method: "POST", body: "{}" }); const body = await r.json(); openingContext = body?.context?.opening ?? null; return body; } };';
  vm.runInContext(code, ctx);
  const bench = (ctx as unknown as { __bench: any }).__bench;

  // A fake data channel that records what the client sends to the session.
  const sent: any[] = [];
  const channel = { readyState: 'open', send: (payload: string) => sent.push(JSON.parse(payload)) };
  bench.setChannel(channel);
  const send = (event: unknown) => bench.handleServerEvent(JSON.stringify(event));
  return { bench, send, sent, calls, logEl };
}

const SPOKEN = 'Retrieved stored records. These are quoted notes. [1] narration was rendered — source: grommet:narration:2026-12-05';

function textOfLog(el: El): string {
  return el.children.map((c) => (c.tag === '#text' ? c.textContent : c.textContent + textOfLog(c))).join('');
}

/** Give the client's fetch promises a turn to resolve. */
const settle = () => new Promise((r) => setTimeout(r, 20));

test('a delegation is answered with a commentary append carrying the records', async () => {
  const { bench, send, sent } = boot({
    '/api/context': { body: { enabled: true, tools: ['recall_project_context'], plan: { available: false } } },
    '/api/context/recall': { body: { ok: true, result: { spoken: SPOKEN } } },
  });
  await bench.loadContextAvailability();
  send({ type: 'session.input_transcript.delta', item_id: 'u1', delta: 'What did we ship for narration?' });
  send({ type: 'session.input_transcript.done', item_id: 'u1' });
  send({ type: 'session.delegation.created', delegation: { id: 'dlg-1', target: 'client' } });
  await settle();

  assert.equal(sent.length, 1, `expected one append, got ${JSON.stringify(sent)}`);
  assert.equal(sent[0].type, 'session.commentary.append');
  assert.equal(sent[0].delegation_id, 'dlg-1');
  assert.match(sent[0].content, /quoted notes/);
  assert.match(sent[0].content, /grommet:narration/);
});

test('the lookup topic is the operator words, not a model paraphrase', async () => {
  const { bench, send, calls } = boot({
    '/api/context': { body: { enabled: true, tools: ['recall_project_context'], plan: { available: false } } },
    '/api/context/recall': { body: { ok: true, result: { spoken: SPOKEN } } },
  });
  await bench.loadContextAvailability();
  send({ type: 'session.input_transcript.delta', item_id: 'u1', delta: 'What did we ship for narration?' });
  send({ type: 'session.output_transcript.delta', item_id: 'a1', delta: 'Let me check.' });
  send({ type: 'session.delegation.created', delegation: { id: 'dlg-2', target: 'client' } });
  await settle();

  const recall = calls.find((c) => c.url.includes('/api/context/recall'));
  assert.ok(recall, 'the recall endpoint must be called');
  const args = JSON.parse(JSON.parse(String(recall!.init!.body)).arguments);
  assert.equal(args.topic, 'What did we ship for narration?', 'the newest USER turn, not the agent reply');
});

test('with no gateway available the client tells the model to admit it could not check', async () => {
  const { bench, send, sent, calls } = boot({
    '/api/context': { body: { enabled: false, tool: null } },
    '/api/context/recall': { body: { ok: true, result: { spoken: SPOKEN } } },
  });
  await bench.loadContextAvailability();
  send({ type: 'session.delegation.created', delegation: { id: 'dlg-3', target: 'client' } });
  await settle();

  assert.equal(calls.filter((c) => c.url.includes('/recall')).length, 0, 'no lookup may be attempted');
  assert.equal(sent.length, 1);
  assert.match(sent[0].content, /could not check/i);
  assert.doesNotMatch(sent[0].content, /grommet:narration/, 'nothing may be invented');
});

test('a refused lookup is reported as a failure, never as a result', async () => {
  const { bench, send, sent } = boot({
    '/api/context': { body: { enabled: true, tools: ['recall_project_context'], plan: { available: false } } },
    '/api/context/recall': { status: 500, body: { ok: false, result: { error: 'The context lookup was refused. Say you could not check.' } } },
  });
  await bench.loadContextAvailability();
  send({ type: 'session.input_transcript.delta', item_id: 'u1', delta: 'anything' });
  send({ type: 'session.delegation.created', delegation: { id: 'dlg-4', target: 'client' } });
  await settle();

  assert.equal(sent.length, 1);
  assert.match(sent[0].content, /could not check/i);
});

test('an unreachable server does not take the bench down mid-session', async () => {
  const { bench, send, sent } = boot({
    '/api/context': { body: { enabled: true, tools: ['recall_project_context'], plan: { available: false } } },
    '/api/context/recall': 'network-error',
  });
  await bench.loadContextAvailability();
  send({ type: 'session.input_transcript.delta', item_id: 'u1', delta: 'anything' });
  send({ type: 'session.delegation.created', delegation: { id: 'dlg-5', target: 'client' } });
  await settle();

  assert.equal(sent.length, 1, 'the client must still answer the delegation');
  assert.match(sent[0].content, /could not check/i);
});

test('a long record block is split into protocol-legal commentary appends', async () => {
  const long = 'quoted notes. ' + 'y'.repeat(1400);
  const { bench, send, sent } = boot({
    '/api/context': { body: { enabled: true, tools: ['recall_project_context'], plan: { available: false } } },
    '/api/context/recall': { body: { ok: true, result: { spoken: long } } },
  });
  await bench.loadContextAvailability();
  send({ type: 'session.input_transcript.delta', item_id: 'u1', delta: 'anything' });
  send({ type: 'session.delegation.created', delegation: { id: 'dlg-6', target: 'client' } });
  await settle();

  assert.ok(sent.length > 1, 'the block must be chunked');
  for (const frame of sent) {
    assert.equal(frame.type, 'session.commentary.append');
    assert.equal(frame.delegation_id, 'dlg-6');
    assert.ok(new TextEncoder().encode(frame.content).length <= 400, `chunk too long: ${frame.content.length} chars`);
  }
  assert.equal(sent.map((f) => f.content).join(''), long, 'chunking must not lose or reorder text');
});

test('a plan delegation is answered from live server state, not from memory', async () => {
  const { bench, send, sent, calls } = boot({
    '/api/context': { body: { enabled: true, tools: ['recall_project_context', 'read_presentation_plan'], plan: { available: true } } },
    '/api/context/recall': { body: { ok: true, result: { text: 'Slide 4 of 9: "The stop button wins". Next planned slide: 5. What we did not verify' } } },
  });
  await bench.loadContextAvailability();
  send({ type: 'session.input_transcript.delta', item_id: 'u1', delta: 'What are we presenting today, where are we, and what are we doing next?' });
  send({ type: 'session.delegation.created', delegation: { id: 'dlg-plan', target: 'client', name: 'read_presentation_plan' } });
  await settle();

  const recall = calls.find((c) => c.url.includes('/api/context/recall'));
  assert.ok(recall, 'the plan must be read from the server');
  const payload = JSON.parse(String(recall!.init!.body));
  assert.equal(payload.tool, 'read_presentation_plan', 'the plan tool, not the memory tool');
  assert.equal(sent.length, 1);
  assert.match(sent[0].content, /Slide 4 of 9/, 'the operator hears the loaded plan');
  assert.doesNotMatch(sent[0].content, /quoted notes/);
});

test('a plan question maps to a closed enum, never a free-form query', async () => {
  const { bench, send, calls } = boot({
    '/api/context': { body: { enabled: true, tools: ['read_presentation_plan'], plan: { available: true } } },
    '/api/context/recall': { body: { ok: true, result: { text: 'Slide 2 of 9 — 1 slide behind, 7 to go.' } } },
  });
  await bench.loadContextAvailability();
  send({ type: 'session.input_transcript.delta', item_id: 'u1', delta: 'how far through are we' });
  send({ type: 'session.delegation.created', delegation: { id: 'dlg-p2', target: 'client', name: 'read_presentation_plan' } });
  await settle();
  const recall = calls.find((c) => c.url.includes('/api/context/recall'))!;
  const args = JSON.parse(JSON.parse(String(recall.init!.body)).arguments);
  assert.equal(args.what, 'progress');
  assert.deepEqual(Object.keys(args), ['what'], 'no operator words are forwarded into the plan tool');
});

test('a withheld note is reported as withheld', async () => {
  const { bench, send, sent } = boot({
    '/api/context': { body: { enabled: true, tools: ['read_presentation_plan'], plan: { available: true, notesDisclosed: false } } },
    '/api/context/recall': { body: { ok: false, result: { error: 'Presenter notes are not disclosed to this session.' } } },
  });
  await bench.loadContextAvailability();
  send({ type: 'session.input_transcript.delta', item_id: 'u1', delta: 'what do my notes say' });
  send({ type: 'session.delegation.created', delegation: { id: 'dlg-p3', target: 'client', name: 'read_presentation_plan' } });
  await settle();
  assert.equal(sent.length, 1);
  assert.match(sent[0].content, /not disclosed/);
});

test('a deck-context delegation without a tool-name hint routes to the advertised plan lookup', async () => {
  const { bench, send, sent, calls } = boot({
    // Only the presentation plan is advertised; memory recall is not available.
    '/api/context': { body: { enabled: true, tools: ['read_presentation_plan'], plan: { available: true } } },
    '/api/context/recall': { body: { ok: true, result: { text: 'Slide 2 of 4: "The plan".' } } },
  });
  await bench.loadContextAvailability();
  send({ type: 'session.input_transcript.delta', item_id: 'u1', delta: 'What slide are we on right now?' });
  send({ type: 'session.input_transcript.done', item_id: 'u1' });
  send({ type: 'session.delegation.created', delegation: { id: 'dlg-deck', target: 'client' } });
  await settle();

  const recall = calls.find((entry) => entry.url.includes('/api/context/recall'));
  assert.ok(recall, 'the advertised plan lookup must be called');
  const payload = JSON.parse(String(recall!.init!.body));
  assert.equal(payload.tool, 'read_presentation_plan');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'session.commentary.append');
  assert.equal(sent[0].delegation_id, 'dlg-deck');
  assert.match(sent[0].content, /Slide 2 of 4/);
});

test('a client delegation with no lookup available answers with commentary, not an instructions append', async () => {
  const { bench, send, sent } = boot({
    '/api/context': { body: { enabled: false, tool: null, tools: [], plan: { available: false } } },
  });
  await bench.loadContextAvailability();
  send({ type: 'session.delegation.created', delegation: { delegation_id: 'dlg-no-lookup', target: 'client' } });
  await settle();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'session.commentary.append');
  assert.equal(sent[0].delegation_id, 'dlg-no-lookup');
  assert.match(sent[0].content, /could not check/i);
});

test('a plan lookup is never sent to a session that did not advertise the plan tool', async () => {
  const { bench, send, sent, calls } = boot({
    '/api/context': { body: { enabled: true, tools: ['recall_project_context'], plan: { available: false } } },
    '/api/context/recall': { body: { ok: true, result: { spoken: SPOKEN } } },
  });
  await bench.loadContextAvailability();
  send({ type: 'session.input_transcript.delta', item_id: 'u1', delta: 'What slide are we on right now?' });
  send({ type: 'session.delegation.created', delegation: { id: 'dlg-mem', target: 'client' } });
  await settle();
  const recall = calls.find((entry) => entry.url.includes('/api/context/recall'));
  assert.ok(recall);
  const payload = JSON.parse(String(recall!.init!.body));
  assert.equal(payload.tool, 'recall_project_context', 'only the advertised tool may be called');
  assert.equal(sent[0].type, 'session.commentary.append');
});

test('the opening briefing is sent once, after session.started, and never before', async () => {
  const { bench, send, sent, calls } = boot({
    '/api/context': { body: { enabled: true, tools: ['read_presentation_plan'], plan: { available: true } } },
    '/api/sessions': { body: { id: 'sess_x', sdp: 'v=0', context: { opening: 'Presentation briefing: loaded deck q4.json#9, 9 slides.' } } },
  });
  await bench.loadContextAvailability();
  // The client normally captures this from the create response; feed it the same
  // way the shipped code does so the test covers the real field.
  await bench.createSessionForTest();
  assert.equal(sent.length, 0, 'nothing may be appended before the session is live');
  send({ type: 'session.started' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'session.instructions.append');
  assert.match(sent[0].content, /loaded deck q4\.json#9/);
  // A second started event must not repeat it (some providers re-announce).
  send({ type: 'session.started' });
  assert.equal(sent.length, 1, 'the briefing is sent exactly once');
  assert.ok(calls.some((c) => c.url.includes('/api/sessions')));
});

test('the client never logs or sends the bridge credential', async () => {
  const { bench, send, sent, logEl } = boot({
    '/api/context': { body: { enabled: true, tool: 'recall_project_context', token: 'SHOULD-NOT-LEAK' } },
    '/api/context/recall': { body: { ok: true, result: { spoken: SPOKEN, token: 'SHOULD-NOT-LEAK' } } },
  });
  await bench.loadContextAvailability();
  send({ type: 'session.input_transcript.delta', item_id: 'u1', delta: 'narration' });
  send({ type: 'session.delegation.created', delegation: { id: 'dlg-7', target: 'client' } });
  await settle();

  const everything = JSON.stringify(sent) + textOfLog(logEl);
  assert.doesNotMatch(everything, /SHOULD-NOT-LEAK/);
});
