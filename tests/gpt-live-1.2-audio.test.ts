// Offline fake-transport coverage for the GPT-Live 1.2 audio migration
// (Mission 019A / issue #59). No test opens a WebSocket or HTTP connection:
// sockets and fetch are injected fixtures, and no provider call can spend money.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createGptLiveSession,
  GPT_LIVE_WS_URL,
  type LiveSocketLike,
} from '../server/gpt-live-session.ts';
import { createGateway } from '../server/openai.ts';
import { settingsFromEnv } from '../server/config.ts';
import {
  sessionConfiguration,
} from '../server/protocol.ts';
import { createLiveCanvas } from '../server/live-visual.ts';
import {
  SHOW_TOOL_NAMES,
  createShowToolRegistry,
  toResponsesToolDefinitions,
  type ShowToolDeps,
} from '../server/show-tools.ts';
import { initialStage, type Deck } from '../server/stage.ts';

const deck: Deck = {
  slides: [{ sceneId: 'opening', title: 'Opening', body: 'Welcome' }],
};

const RECT_OP = { op: 'add', element: { id: 'box', kind: 'rect', x: 40, y: 40, w: 120, h: 80, fill: 'accent' } };

class FakeSocket implements LiveSocketLike {
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  listeners = new Map<string, Array<(event: any) => void>>();
  closed: { code?: number; reason?: string } | null = null;
  url: string;
  init: { headers: Record<string, string> };
  constructor(url: string, init: { headers: Record<string, string> }) {
    this.url = url;
    this.init = init;
  }
  addEventListener(type: string, listener: (event: any) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  private emit(type: string, event: any): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.closed = { code, reason };
    this.emit('close', { code: code ?? 1000, reason: reason ?? '' });
  }
  open(): void {
    this.readyState = 1;
    this.emit('open', {});
  }
  message(payload: unknown): void {
    this.emit('message', { data: JSON.stringify(payload) });
  }
  sessionStarted(id = 'live_test_session', extra: Record<string, unknown> = {}): void {
    this.message({
      type: 'session.started',
      session: {
        id,
        model: 'gpt-live-1.2',
        audio: { format: { type: 'audio/pcm', rate: 24000 }, output: { voice: 'halo' } },
        delegation: { type: 'responses' },
        ...extra,
      },
    });
  }
}

const settle = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate: () => boolean, label = 'condition', timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await settle(2);
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

function nestedEvent(inner: Record<string, unknown>, delegationId = 'dlg_1'): Record<string, unknown> {
  return {
    type: 'response.event',
    event_id: `evt_${String(inner.type)}_${Math.random().toString(16).slice(2, 8)}`,
    delegation_id: delegationId,
    event: inner,
  };
}

function responseCreated(responseId: string): Record<string, unknown> {
  return nestedEvent({ type: 'response.created', response_id: responseId, response: { id: responseId, output: [] } });
}

function responseText(responseId: string, text: string): Record<string, unknown> {
  return nestedEvent({ type: 'response.output_text.done', response_id: responseId, text });
}

function responseCompleted(responseId: string, usage: Record<string, unknown> = { input_tokens: 10, output_tokens: 4, total_tokens: 14 }): Record<string, unknown> {
  return nestedEvent({
    type: 'response.completed',
    response_id: responseId,
    response: { id: responseId, status: 'completed', output: [], usage },
  });
}

function fakeAudioBase64(amplitude = 1200, samples = 240): string {
  const buffer = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) buffer.writeInt16LE(amplitude, index * 2);
  return buffer.toString('base64');
}

function makeContext() {
  const canvas = createLiveCanvas({
    initialScope: { productionId: 'rehearsal-m019', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 },
  });
  canvas.syncSafety({ stopped: false, mode: 'discuss' });
  canvas.setAuthoring(true);
  const state = initialStage(deck);
  const safety = { stopped: false, muted: false, mode: 'discuss' };
  const deps: ShowToolDeps = {
    deck,
    state,
    enabled: true,
    visuals: [],
    liveCanvas: canvas,
    liveSafety: { ...safety },
    apply: () => ({ ok: true, status: 200, body: {} }),
  };
  let generation = 1;
  return {
    canvas,
    registry: createShowToolRegistry(),
    resolveContext: () => ({ deps, scope: canvas.scope(), safety }),
    bumpGeneration: () => {
      generation += 1;
      canvas.setSessionGeneration(generation);
    },
    scope: () => canvas.scope(),
  };
}

function startSession(ctx: ReturnType<typeof makeContext>, options: Record<string, unknown> = {}) {
  const sockets: FakeSocket[] = [];
  const session = createGptLiveSession({
    apiKey: 'sk-test-not-real',
    liveModel: 'gpt-live-1.2',
    speechEagerness: 'low',
    registry: ctx.registry,
    resolveContext: ctx.resolveContext,
    beforeConnect: () => ctx.bumpGeneration(),
    createSocket: (url, init) => {
      const socket = new FakeSocket(url, init);
      sockets.push(socket);
      return socket;
    },
    silentFrameCount: 0,
    connectTimeoutMs: 1000,
    messageTimeoutMs: 1000,
    audioTimeoutMs: 500,
    speakQuietMs: 1000,
    ...options,
  });
  return { session, sockets };
}

async function openAndStart(socket: FakeSocket, id = 'sess') {
  socket.open();
  await waitFor(() => socket.sent.some((payload) => payload.type === 'session.start'), 'session.start');
  return socket.sent.find((payload) => payload.type === 'session.start') as any;
}

test('GPT-Live 1.2 setup keeps the backend model and tools, and sends bounded speech eagerness on both transports', async () => {
  const ctx = makeContext();
  const { session, sockets } = startSession(ctx);
  const connectPromise = session.connect();
  await waitFor(() => sockets.length === 1, 'socket creation');
  const socket = sockets[0]!;
  const start = await openAndStart(socket);
  assert.equal(socket.url, GPT_LIVE_WS_URL);
  assert.equal(socket.init.headers.Authorization, 'Bearer sk-test-not-real');
  assert.equal(start.session.model, 'gpt-live-1.2');
  assert.equal(start.session.speech_eagerness, 'low');
  assert.deepEqual(start.session.audio, { format: { type: 'audio/pcm', rate: 24000 }, output: { voice: 'halo' } });
  assert.equal(start.session.delegation.type, 'responses');
  assert.equal(start.session.delegation.responses.model, 'gpt-5.4-mini');
  assert.equal(start.session.delegation.responses.parallel_tool_calls, true);
  assert.deepEqual(
    start.session.delegation.responses.tools.map((tool: any) => tool.name).sort(),
    [...SHOW_TOOL_NAMES].sort(),
    '1.2 migration must not silently change tool permissions',
  );
  socket.sessionStarted('sess-1.2', { speech_eagerness: 'high' });
  const connected = await connectPromise;
  assert.equal(connected.ok, true);
  assert.equal(connected.state.model, 'gpt-live-1.2');
  assert.equal(connected.state.backendModel, 'gpt-5.4-mini');
  assert.equal(connected.state.speechEagerness, 'high', 'the resolved provider value is reported on session.started');

  // WebRTC session configuration follows the documented POST /v1/live/sessions
  // shape: speech_eagerness is inside session, and audio.format is omitted for
  // WebRTC because the media track negotiates the audio format.
  const webrtc = sessionConfiguration({
    liveModel: 'gpt-live-1.2',
    speechEagerness: 'medium',
    delegation: 'responses',
    backendModel: 'gpt-5.4-mini',
    tools: toResponsesToolDefinitions(),
  }) as any;
  assert.equal(webrtc.model, 'gpt-live-1.2');
  assert.equal(webrtc.speech_eagerness, 'medium');
  assert.equal(webrtc.delegation.responses.model, 'gpt-5.4-mini');
  assert.deepEqual(
    webrtc.delegation.responses.tools.map((tool: any) => tool.name).sort(),
    [...SHOW_TOOL_NAMES].sort(),
  );
  assert.equal('format' in webrtc.audio, false, 'WebRTC negotiates audio format and omits audio.format');

  // The real gateway serializes the same fields into the HTTP create body.
  const requests: Array<{ url: string; body: any }> = [];
  const gateway = createGateway(
    settingsFromEnv({
      PORT: '3031',
      OPENAI_API_KEY: 'sk-test-not-real',
      OPENAI_LIVE_MODEL: 'gpt-live-1.2',
      OPENAI_LIVE_SPEECH_EAGERNESS: 'high',
    } as NodeJS.ProcessEnv),
    {
      fetch: (async (url: any, init: any) => {
        requests.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) });
        return new Response(
          JSON.stringify({ session: { id: 'sess_webrtc_12' }, transport: { type: 'webrtc', sdp: 'v=0\r\nanswer' } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    },
  );
  const created = await gateway.create('v=0\r\n' + 'x'.repeat(40));
  assert.equal(created.session.id, 'sess_webrtc_12');
  assert.equal(requests.length, 1);
  assert.match(requests[0]!.url, /\/live\/sessions$/);
  assert.equal(requests[0]!.body.session.model, 'gpt-live-1.2');
  assert.equal(requests[0]!.body.session.speech_eagerness, 'high');
  assert.equal(requests[0]!.body.session.delegation.type, 'client');
  assert.equal('format' in requests[0]!.body.session.audio, false);
  assert.doesNotMatch(JSON.stringify(requests[0]!.body), /sk-test-not-real/);

  await session.disconnect();
});

test('explicit GPT-Live 1.1 rollback keeps the old wire payload and typed workflow', async () => {
  const ctx = makeContext();
  const { session, sockets } = startSession(ctx, { liveModel: 'gpt-live-1.1', speechEagerness: 'high' });
  const connectPromise = session.connect();
  await waitFor(() => sockets.length === 1, 'rollback socket');
  const socket = sockets[0]!;
  const start = await openAndStart(socket);
  assert.equal(start.session.model, 'gpt-live-1.1');
  assert.equal('speech_eagerness' in start.session, false, '1.1 rollback omits speech_eagerness');
  assert.equal(start.session.delegation.responses.model, 'gpt-5.4-mini');
  assert.deepEqual(
    start.session.delegation.responses.tools.map((tool: any) => tool.name).sort(),
    [...SHOW_TOOL_NAMES].sort(),
  );
  socket.sessionStarted('sess-1.1');
  const connected = await connectPromise;
  assert.equal(connected.ok, true);
  assert.equal(connected.state.model, 'gpt-live-1.1');
  assert.equal(connected.state.speechEagerness, null);

  const messagePromise = session.sendMessage('What is on screen?');
  await waitFor(() => socket.sent.some((payload) => payload.type === 'response.create'), '1.1 response.create');
  socket.message(responseCreated('resp_11'));
  socket.message(responseText('resp_11', 'The opening slide is on screen.'));
  socket.message(responseCompleted('resp_11'));
  const result = await messagePromise;
  assert.equal(result.ok, true);
  assert.equal(result.reply, 'The opening slide is on screen.');
  assert.equal(result.state.model, 'gpt-live-1.1');

  const rollbackSettings = settingsFromEnv({
    PORT: '3031',
    OPENAI_API_KEY: 'sk-test-not-real',
    OPENAI_LIVE_MODEL: 'gpt-live-1.1',
    OPENAI_LIVE_SPEECH_EAGERNESS: 'high',
  } as NodeJS.ProcessEnv);
  assert.equal(rollbackSettings.liveModel, 'gpt-live-1.1');
  assert.equal(rollbackSettings.speechEagerness, undefined, 'rollback drops 1.2-only tuning');

  const requests: any[] = [];
  const gateway = createGateway(rollbackSettings, {
    fetch: (async (_url: any, init: any) => {
      requests.push(JSON.parse(String(init?.body ?? '{}')));
      return new Response(
        JSON.stringify({ session: { id: 'sess_webrtc_11' }, transport: { type: 'webrtc', sdp: 'v=0\r\nanswer' } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch,
  });
  await gateway.create('v=0\r\n' + 'x'.repeat(40));
  assert.equal(requests[0].session.model, 'gpt-live-1.1');
  assert.equal('speech_eagerness' in requests[0].session, false);
  await session.disconnect();
});

test('provider setup errors are classified, cancel turns and allow a clean reconnect', async () => {
  const ctx = makeContext();
  const { session, sockets } = startSession(ctx);
  const firstConnect = session.connect();
  await waitFor(() => sockets.length === 1, 'first socket');
  const first = sockets[0]!;
  first.open();
  await waitFor(() => first.sent.some((payload) => payload.type === 'session.start'), 'first session.start');
  first.message({
    type: 'error',
    error: {
      type: 'invalid_request_error',
      code: 'model_not_found',
      message: 'Model access denied for sk-test-not-real token',
    },
  });
  const failed = await firstConnect;
  assert.equal(failed.ok, false);
  assert.match(failed.error ?? '', /model_access/);
  assert.doesNotMatch(failed.error ?? '', /sk-test-not-real/, 'keys are redacted from errors');
  assert.equal(failed.state.status, 'error');
  assert.equal(failed.state.sessionId, null);
  await settle(10);
  assert.equal(first.closed !== null, true);

  // A later explicit connect can recover: a new socket and session are created.
  const secondConnect = session.connect();
  await waitFor(() => sockets.length === 2, 'second socket');
  const second = sockets[1]!;
  const secondStart = await openAndStart(second);
  assert.equal(secondStart.session.model, 'gpt-live-1.2');
  assert.equal(secondStart.session.speech_eagerness, 'low');
  second.sessionStarted('sess-recovered');
  const recovered = await secondConnect;
  assert.equal(recovered.ok, true);
  assert.equal(recovered.state.status, 'connected');
  assert.equal(recovered.state.sessionId, 'sess-recovered');
  assert.equal(recovered.state.lastError, null);

  // A provider error during an active turn rejects that turn without a crash.
  const pending = session.sendMessage('Draw the first box.');
  await waitFor(() => second.sent.some((payload) => payload.type === 'response.create'), 'active turn response.create');
  second.message({
    type: 'error',
    error: { type: 'rate_limit_error', code: 'rate_limit_exceeded', message: 'Slow down.' },
  });
  const errored = await pending;
  assert.equal(errored.ok, false);
  assert.match(errored.error ?? '', /rate_limit/);
  assert.equal(errored.state.turnInFlight, false);
  assert.equal(second.sent.filter((payload) => payload.type === 'response.create').length, 1, 'no automatic retry or continuation');
  await session.disconnect();
});

test('disconnect cancels an active turn, revokes the grant and reconnects with a fresh session', async () => {
  const ctx = makeContext();
  const issued: string[] = [];
  const registry = {
    ...ctx.registry,
    issueGrant(input: Parameters<typeof ctx.registry.issueGrant>[0]) {
      const grant = ctx.registry.issueGrant(input);
      issued.push(grant.id);
      return grant;
    },
  };
  const { session, sockets } = startSession(ctx, { registry });
  const firstConnect = session.connect();
  await waitFor(() => sockets.length === 1, 'first socket');
  const first = sockets[0]!;
  await openAndStart(first);
  first.sessionStarted('sess-before-disconnect');
  const connected = await firstConnect;
  assert.equal(connected.ok, true);
  assert.equal(connected.state.generation, 2);
  assert.equal(issued.length, 1);

  const pending = session.sendMessage('Wait for a response.');
  await waitFor(() => first.sent.some((payload) => payload.type === 'response.create'), 'pending response.create');
  const disconnected = await session.disconnect();
  assert.equal(disconnected.ok, true);
  assert.equal(disconnected.state.status, 'disconnected');
  assert.equal(disconnected.state.turnInFlight, false);
  assert.equal(registry.getGrant(issued[0]!)?.revoked, true);
  const turnResult = await pending;
  assert.equal(turnResult.ok, false);
  assert.match(turnResult.error ?? '', /session ended|not connected|disconnected/i);

  // Late events on the old socket are ignored.
  const sentBeforeLate = first.sent.length;
  first.message(responseCreated('resp_late'));
  first.message(responseText('resp_late', 'late text that must be ignored'));
  first.message(responseCompleted('resp_late'));
  await settle(20);
  assert.equal(first.sent.length, sentBeforeLate);

  const secondConnect = session.connect();
  await waitFor(() => sockets.length === 2, 'second socket');
  const second = sockets[1]!;
  const secondStart = await openAndStart(second);
  assert.equal(secondStart.session.model, 'gpt-live-1.2');
  assert.equal(secondStart.session.speech_eagerness, 'low');
  second.sessionStarted('sess-after-reconnect', { speech_eagerness: 'low' });
  const reconnected = await secondConnect;
  assert.equal(reconnected.ok, true);
  assert.equal(reconnected.state.status, 'connected');
  assert.equal(reconnected.state.generation, 3);
  assert.equal(issued.length, 2);
  assert.notEqual(issued[0], issued[1]);
  await session.disconnect();
});

test('interruptSpeech cancels streamed 1.2 audio and discards buffered chunks', async () => {
  const ctx = makeContext();
  const { session, sockets } = startSession(ctx);
  const connectPromise = session.connect();
  await waitFor(() => sockets.length === 1, 'socket');
  const socket = sockets[0]!;
  await openAndStart(socket);
  socket.sessionStarted('sess-cancel');
  await connectPromise;

  const sendPromise = session.sendMessage('Explain the drawing aloud.', { speak: true });
  await waitFor(() => socket.sent.some((payload) => payload.type === 'response.create'), 'response.create');
  socket.message(responseCreated('resp_speak'));
  socket.message(responseText('resp_speak', 'This is the answer.'));
  socket.message(responseCompleted('resp_speak'));
  await waitFor(() => socket.sent.some((payload) => payload.type === 'session.thinking.append'), 'thinking append');
  socket.message({ type: 'session.thinking.appended', client_event_id: 'ack' });
  socket.message({ type: 'session.output_transcript.delta', delta: 'This is the answer.' });
  socket.message({ type: 'session.output_audio.delta', delta: fakeAudioBase64() });
  await settle(5);
  assert.equal(session.interruptSpeech('operator'), true);
  const cancelled = await sendPromise;
  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.audio?.cancelled, true);
  assert.equal(cancelled.audio?.bytes, 0);
  assert.deepEqual(cancelled.audio?.chunks, []);
  assert.equal(cancelled.audio?.nonSilentChunks, 0);
  assert.equal(cancelled.state.turnInFlight, false);

  // Late audio after cancellation is ignored.
  socket.message({ type: 'session.output_audio.delta', delta: fakeAudioBase64() });
  await settle(10);
  assert.equal(cancelled.audio?.bytes, 0);
  assert.equal(session.interruptSpeech('operator'), false);
  await session.disconnect();
});

test('WebSocket handshake errors expose classified authentication/connection context without credentials', async () => {
  const ctx = makeContext();
  const { session, sockets } = startSession(ctx);
  const connectPromise = session.connect();
  await waitFor(() => sockets.length === 1, 'socket');
  const socket = sockets[0]!;
  (socket as any).emit('error', {
    status: 401,
    message: 'Unexpected server response: 401 (Authorization: Bearer sk-secret-leak)',
    error: { message: 'Incorrect API key provided: sk-secret-leak' },
  });
  const failed = await connectPromise;
  assert.equal(failed.ok, false);
  assert.match(failed.error ?? '', /^authentication:/);
  assert.match(failed.error ?? '', /401|Incorrect API key/);
  assert.doesNotMatch(failed.error ?? '', /sk-secret-leak/);
  assert.doesNotMatch(JSON.stringify(failed), /Bearer sk-secret-leak/);
  assert.equal(failed.state.lastError, failed.error);

  // A runtime that exposes only an empty WebSocket error still reports a
  // meaningful handshake/connection failure instead of a bare "WebSocket error".
  const ctx2 = makeContext();
  const second = startSession(ctx2);
  const secondConnect = second.session.connect();
  await waitFor(() => second.sockets.length === 1, 'second socket');
  const secondSocket = second.sockets[0]!;
  (secondSocket as any).emit('error', {
    type: 'error',
    error: { name: 'TypeError', message: '', cause: { message: 'connect ECONNREFUSED 127.0.0.1:443' } },
  });
  const failure = await secondConnect;
  assert.equal(failure.ok, false);
  assert.match(failure.error ?? '', /handshake|connection/);
  assert.match(failure.error ?? '', /ECONNREFUSED|HTTP status|session\.start/);
  assert.doesNotMatch(failure.error ?? '', /^WebSocket error$/);

  // Close code 1006 without a provider error is still classified as a connection failure.
  const ctx3 = makeContext();
  const third = startSession(ctx3);
  const thirdConnect = third.session.connect();
  await waitFor(() => third.sockets.length === 1, 'third socket');
  const thirdSocket = third.sockets[0]!;
  (thirdSocket as any).emit('close', { code: 1006, reason: '' });
  const closed = await thirdConnect;
  assert.equal(closed.ok, false);
  assert.match(closed.error ?? '', /connection/);
  assert.match(closed.error ?? '', /1006/);
});

