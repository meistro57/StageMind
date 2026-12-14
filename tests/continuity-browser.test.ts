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
  addEventListener: () => void;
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
      for (const node of nodes) {
        if (typeof node === 'string') {
          const text = makeElement('#text');
          text.textContent = node;
          el.children.push(text);
        } else {
          const child = node as El;
          child.parent = el;
          el.children.push(child);
        }
        el.lastChild = el.children[el.children.length - 1] ?? null;
      }
    },
    appendChild(child: El) {
      el.append(child);
    },
    addEventListener() {
      // buttons are not clicked here
    },
  };
  return el;
}

type Call = { url: string; init?: RequestInit };

function boot() {
  const byId = new Map<string, El>();
  for (const id of ['start', 'stop', 'status', 'config', 'log', 'player']) byId.set(id, makeElement());
  const doc = {
    getElementById: (id: string) => byId.get(id) ?? null,
    createElement: (tag: string) => makeElement(tag),
    createTextNode: (text: string) => {
      const node = makeElement('#text');
      node.textContent = text;
      return node;
    },
  };
  const calls: Call[] = [];
  const fetchStub = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      json: async () => ({ configured: true }),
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
    setTimeout,
    clearTimeout,
    Blob,
  });
  const code =
    readFileSync(resolve('client/app.js'), 'utf8') +
    `\n;globalThis.__bench = {
      handleServerEvent,
      transcriptState,
      continuityTurns,
      checkpointContinuity,
      markContinuityHandoff,
      setChannel(value) { channel = value; },
      setContinuityOpening(value) { continuityOpening = value; },
      getContinuityOpening() { return continuityOpening; },
    };`;
  vm.runInContext(code, ctx);
  const bench = (ctx as unknown as { __bench: any }).__bench;
  const sent: unknown[] = [];
  const channel = {
    readyState: 'open',
    send: (payload: string) => sent.push(JSON.parse(payload)),
    close: () => undefined,
  };
  return { bench, calls, sent, channel };
}

test('session.started sends the resumed briefing once and acknowledges its injection', async () => {
  const { bench, calls, sent, channel } = boot();
  bench.setChannel(channel);
  bench.setContinuityOpening({
    generationId: 'gen-b',
    injectionId: 'inject-1',
    briefing: 'PRIOR RETAINED CONTEXT',
  });
  bench.handleServerEvent(JSON.stringify({ type: 'session.started' }));
  assert.deepEqual(sent, [{ type: 'session.instructions.append', content: 'PRIOR RETAINED CONTEXT' }]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const ack = calls.find((call) => call.url.includes('/api/continuity/ack'));
  assert.ok(ack, 'the browser must acknowledge the injection');
  assert.deepEqual(JSON.parse(String(ack?.init?.body)), { injectionId: 'inject-1' });
  assert.equal(bench.getContinuityOpening(), null);

  bench.handleServerEvent(JSON.stringify({ type: 'session.started' }));
  assert.equal(sent.length, 1, 'a second session.started must not replay the briefing');
});

test('completed and interrupted turns are checkpointed without DOM diagnostics', async () => {
  const { bench, calls } = boot();
  bench.handleServerEvent(JSON.stringify({ type: 'session.input_transcript.delta', item_id: 'u1', delta: 'We approved the plan.' }));
  bench.handleServerEvent(JSON.stringify({ type: 'session.input_transcript.done', item_id: 'u1' }));
  bench.handleServerEvent(JSON.stringify({ type: 'session.output_transcript.delta', item_id: 'a1', delta: 'The guide was cut off' }));
  bench.handleServerEvent(JSON.stringify({ type: 'session.output_transcript.interrupted', item_id: 'a1' }));
  await bench.checkpointContinuity('test');
  const checkpoint = calls.find((call) => call.url.includes('/api/continuity/checkpoint'));
  assert.ok(checkpoint, 'a checkpoint POST must be issued');
  const body = JSON.parse(String(checkpoint?.init?.body));
  assert.equal(body.reason, 'test');
  assert.deepEqual(
    body.turns.map((turn: { role: string; interrupted?: boolean }) => [turn.role, turn.interrupted === true]),
    [
      ['user', false],
      ['assistant', true],
    ],
  );
  assert.equal(bench.continuityTurns().length, 2);
});

test('a handoff marker is posted without starting or resuming anything', async () => {
  const { bench, calls, sent } = boot();
  await bench.markContinuityHandoff('provider deadline');
  const handoff = calls.find((call) => call.url.includes('/api/continuity/handoff'));
  assert.ok(handoff, 'the handoff reason must reach the server');
  assert.deepEqual(JSON.parse(String(handoff?.init?.body)), { reason: 'provider deadline' });
  assert.equal(sent.length, 0, 'a handoff must not send provider or stage commands');
});

test('a repeated checkpoint with unchanged turns is not posted twice', async () => {
  const { bench, calls } = boot();
  bench.handleServerEvent(JSON.stringify({ type: 'session.input_transcript.delta', item_id: 'u1', delta: 'One fact.' }));
  bench.handleServerEvent(JSON.stringify({ type: 'session.input_transcript.done', item_id: 'u1' }));
  await bench.checkpointContinuity('first');
  await bench.checkpointContinuity('second');
  const posts = calls.filter((call) => call.url.includes('/api/continuity/checkpoint'));
  assert.equal(posts.length, 1);
});
