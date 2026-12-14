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
type Reply = { status?: number; body?: unknown };

function boot(options: { replies?: Record<string, Reply>; peerFactory?: () => unknown; micStream?: unknown } = {}) {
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
  let micRequests = 0;
  const fetchStub = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const key = Object.keys(options.replies ?? {})
      .sort((a, b) => b.length - a.length)
      .find((candidate) => url.includes(candidate));
    const reply = key ? options.replies![key]! : { body: { configured: true } };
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
    RTCPeerConnection: options.peerFactory ?? function Stub() {},
    navigator: {
      mediaDevices: {
        getUserMedia: () => {
          micRequests += 1;
          return Promise.resolve({ getAudioTracks: () => [{ readyState: 'live' }], getTracks: () => [] });
        },
      },
      sendBeacon: () => true,
    },
    fetch: fetchStub,
    setTimeout,
    clearTimeout,
    setInterval: (fn: () => void, ms: number) => {
      const timer = setInterval(fn, ms);
      (timer as { unref?: () => void }).unref?.();
      return timer;
    },
    clearInterval,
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
    setInterval: win.setInterval,
    clearInterval,
    Blob,
  });
  const code =
    readFileSync(resolve('client/app.js'), 'utf8') +
    `
;globalThis.__bench = {
      handleServerEvent,
      transcriptState,
      continuityTurns,
      checkpointContinuity,
      markContinuityHandoff,
      maybeRollover,
      pollRollover,
      setChannel(value) { channel = value; },
      setContinuityOpening(value) { continuityOpening = value; },
      getContinuityOpening() { return continuityOpening; },
      setRolloverStatus(value) { rolloverStatus = value; },
      setMicStream(value) { micStream = value; },
      setSessionId(value) { sessionId = value; },
      getSessionId() { return sessionId; },
      getLastSessionId() { return lastSessionId; },
    };`;
  vm.runInContext(code, ctx);
  const bench = (ctx as unknown as { __bench: any }).__bench;
  if (options.micStream !== undefined) bench.setMicStream(options.micStream);
  const sent: unknown[] = [];
  const channel = {
    readyState: 'open',
    send: (payload: string) => sent.push(JSON.parse(payload)),
    close: () => undefined,
  };
  return { bench, calls, sent, channel, micRequests: () => micRequests };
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

test('rollover refuses to reconnect without a live microphone and reports why', async () => {
  const { bench, calls } = boot();
  bench.setMicStream(null);
  bench.setRolloverStatus({ armed: true, handoffDue: true, autoReconnectAllowed: true });
  await bench.maybeRollover();
  assert.equal(calls.filter((call) => call.url.includes('/api/sessions')).length, 0);
  const fail = calls.find((call) => call.url.includes('/api/continuity/rollover/fail'));
  assert.ok(fail, 'the browser must report why it refused to reconnect');
  assert.match(String(fail?.init?.body), /microphone/);
});

test('a consented due rollover closes the old session and creates exactly one new one', async () => {
  const fakePeer = function FakePeer() {
    const channel = { readyState: 'open', addEventListener: () => undefined, send: () => undefined, close: () => undefined };
    return {
      channel,
      createDataChannel: () => channel,
      addTrack: () => undefined,
      createOffer: async () => ({ sdp: 'v=0-' + 'x'.repeat(32) }),
      setLocalDescription: async () => undefined,
      setRemoteDescription: async () => undefined,
      close: () => undefined,
    };
  };
  const { bench, calls, micRequests } = boot({
    peerFactory: fakePeer,
    replies: {
      '/api/continuity/rollover/handoff': { body: { ok: true } },
      '/api/sessions/close': { body: { closed: true } },
      '/api/sessions': { status: 201, body: { id: 'sess-b', sdp: 'v=0-answer' } },
      '/api/continuity/rollover/session': { body: { ok: true } },
    },
    micStream: { getAudioTracks: () => [{ readyState: 'live' }], getTracks: () => [] },
  });
  bench.setChannel({ readyState: 'open', send: () => undefined, close: () => undefined });
  bench.setSessionId('sess-a');
  bench.setRolloverStatus({ armed: true, handoffDue: true, autoReconnectAllowed: true });
  // The browser has an active session id to hand off.
  const vmBench = bench as unknown as { setChannel: (value: unknown) => void };
  vmBench.setChannel({ readyState: 'open', send: () => undefined, close: () => undefined });
  await bench.maybeRollover();
  assert.equal(micRequests(), 0, 'rollover must reuse the microphone, never request it again');
  const handoff = calls.find((call) => call.url.includes('/api/continuity/rollover/handoff'));
  assert.ok(handoff, 'a due rollover must ask the server to prepare the handoff');
  const created = calls.filter((call) => call.url.endsWith('/api/sessions'));
  assert.equal(created.length, 1, 'exactly one new provider session per handoff');
  assert.equal(bench.getSessionId(), 'sess-b');
  assert.equal(bench.getLastSessionId(), 'sess-b');
});
