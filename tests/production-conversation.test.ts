import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createLiveCanvas, LIVE_VISUAL_ID, type LiveSafety } from '../server/live-visual.ts';
import { createShowControl, createShowToolRegistry, SHOW_TOOL_NAMES, type ShowToolDeps } from '../server/show-tools.ts';
import { createProductionConversation } from '../server/production-conversation.ts';
import { createProductionCanvasMemory } from '../server/production-canvas-memory.ts';
import { handleProductionConversationRoute } from '../server/production-conversation-http.ts';
import { createLiveSpeechPlayer } from '../client/live-speech-player.js';
import { createBus, type StageEvent } from '../server/events.ts';
import type { LiveSocketLike, GptLiveSessionOptions } from '../server/gpt-live-session.ts';
import { createVisualMemoryServiceFromEnv } from '../server/visual-memory.ts';
import { initialStage, transition, type Deck, type StageState } from '../server/stage.ts';
import { settingsFromEnv } from '../server/config.ts';

const deck: Deck = { slides: [{ sceneId: 'opening', title: 'Opening', body: 'Welcome' }] };
const RECT_OP = { op: 'add', element: { id: 'prod-box', kind: 'rect', x: 40, y: 40, w: 120, h: 80, fill: 'accent' } };

function audioChunk(amplitude = 1200, samples = 24): string {
  const buffer = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) buffer.writeInt16LE(amplitude, index * 2);
  return buffer.toString('base64');
}

class FakeSocket implements LiveSocketLike {
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  listeners = new Map<string, Array<(event: any) => void>>();
  url?: string;
  init?: { headers: Record<string, string> };
  constructor(url?: string, init?: { headers: Record<string, string> }) {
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
  close(): void {
    this.readyState = 3;
    this.emit('close', { code: 1000, reason: 'closed' });
  }
  open(): void {
    this.readyState = 1;
    this.emit('open', {});
  }
  message(payload: unknown): void {
    this.emit('message', { data: JSON.stringify(payload) });
  }
  sessionStarted(id = 'prod-live-session'): void {
    this.message({
      type: 'session.started',
      session: { id, model: 'gpt-live-1.1', delegation: { type: 'responses' } },
    });
  }
}

const settle = (ms = 3) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate: () => boolean, label = 'condition', timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await settle();
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

function nestedEvent(inner: Record<string, unknown>, delegationId = 'dlg'): Record<string, unknown> {
  return { type: 'response.event', event_id: `evt_${Math.random().toString(16).slice(2)}`, delegation_id: delegationId, event: inner };
}
function responseCreated(id: string) {
  return nestedEvent({ type: 'response.created', response_id: id, response: { id, output: [] } });
}
function responseCompleted(id: string, input = 20, output = 5) {
  return nestedEvent({
    type: 'response.completed',
    response_id: id,
    response: { id, status: 'completed', output: [], usage: { input_tokens: input, output_tokens: output, total_tokens: input + output } },
  });
}
function functionCall(id: string, callId: string, name: string, args: unknown) {
  return nestedEvent({
    type: 'response.output_item.done',
    response_id: id,
    item: { type: 'function_call', id: `fc_${callId}`, call_id: callId, name, arguments: typeof args === 'string' ? args : JSON.stringify(args) },
  });
}
function textDone(id: string, text: string) {
  return nestedEvent({ type: 'response.output_text.done', response_id: id, text });
}

function subscriptions(bus: ReturnType<typeof createBus>) {
  const director: StageEvent[] = [];
  const stage: StageEvent[] = [];
  const makeRes = (bucket: StageEvent[]) => ({
    writeHead() { return this; },
    write(chunk: string) {
      for (const line of String(chunk).split('\n')) {
        if (!line.startsWith('data: ')) continue;
        try { bucket.push(JSON.parse(line.slice(6)) as StageEvent); } catch { /* ignore */ }
      }
      return true;
    },
    end() {},
    on() {},
  }) as unknown as ServerResponse;
  bus.subscribe(makeRes(director), { privileged: true, role: 'director' });
  bus.subscribe(makeRes(stage), { privileged: false, role: 'stage' });
  return { director, stage };
}

function setup(options: { owner?: 'off' | 'director' | 'stage'; speakQuietMs?: number } = {}) {
  let state: StageState = initialStage(deck);
  const bus = createBus();
  const subs = subscriptions(bus);
  const publications: Array<{ revision: number; hasDocument: boolean }> = [];
  const safety: LiveSafety = { stopped: false, muted: false, mode: 'explore' };
  const liveSafety = () => ({ ...safety });
  const liveCanvas = createLiveCanvas({
    initialScope: { productionId: 'rehearsal-m014', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 },
    onPublish: (document, revision) => {
      publications.push({ revision, hasDocument: Boolean(document) });
      if (document) {
        if (state.canvas?.documentId !== LIVE_VISUAL_ID) {
          const next = transition(state, deck, { type: 'canvas', command: { type: 'set-document', documentId: LIVE_VISUAL_ID, steps: 1 } });
          if (next.changed) state = next.state;
        }
      } else if (state.canvas?.documentId === LIVE_VISUAL_ID) {
        const next = transition(state, deck, { type: 'canvas', command: { type: 'clear-canvas' } });
        if (next.changed) state = next.state;
      }
      bus.publish({ type: 'visual-update', payload: { documentId: LIVE_VISUAL_ID, revision } });
    },
  });
  liveCanvas.syncSafety(safety);
  liveCanvas.setAuthoring(true);
  const showControl = createShowControl(true);
  const registry = createShowToolRegistry();
  let generation = 1;
  const sockets: FakeSocket[] = [];
  const conversation = createProductionConversation({
    apiKey: 'sk-production-test',
    registry,
    showControl,
    bus,
    liveSafety,
    resolveContext: () => {
      const deps: ShowToolDeps = {
        deck,
        state,
        enabled: showControl.enabled(),
        visuals: [],
        liveCanvas,
        liveSafety: liveSafety(),
        apply: (command) => {
          const result = transition(state, deck, command);
          if (result.changed) state = result.state;
          return { ok: result.changed, status: result.changed ? 200 : 409, body: { changed: result.changed, refused: result.refused } };
        },
      };
      return { deps, scope: liveCanvas.scope(), safety: liveSafety() };
    },
    beforeConnect: () => {
      generation += 1;
      liveCanvas.syncSafety(liveSafety());
      liveCanvas.setSessionGeneration(generation);
    },
    gptLive: {
      createSocket: (url, init) => {
        const socket = new FakeSocket(url, init);
        sockets.push(socket);
        return socket;
      },
      silentFrameCount: 0,
      speakQuietMs: options.speakQuietMs ?? 10,
      connectTimeoutMs: 1000,
      messageTimeoutMs: 1000,
      audioTimeoutMs: 300,
      terminateTimeoutMs: 500,
    },
  });
  if (options.owner && options.owner !== 'off') conversation.setAudioOutput(options.owner);
  return {
    bus,
    subs,
    liveCanvas,
    liveSafety,
    safety,
    showControl,
    registry,
    sockets,
    conversation,
    publications,
    state: () => state,
  };
}

async function connect(ctx: ReturnType<typeof setup>) {
  const promise = ctx.conversation.connect();
  await waitFor(() => ctx.sockets.length === 1, 'socket');
  const socket = ctx.sockets[0]!;
  socket.open();
  await waitFor(() => socket.sent.some((payload) => payload.type === 'session.start'), 'session.start');
  socket.sessionStarted();
  const result = await promise;
  assert.equal(result.ok, true);
  return socket;
}

function functionOutputs(socket: FakeSocket): any[] {
  return socket.sent
    .filter((payload) => payload.type === 'response.item.create' && (payload.item as any)?.type === 'function_call_output')
    .map((payload) => JSON.parse(String((payload.item as any).output)));
}

async function drivePatch(socket: FakeSocket, callId: string, requestId: string, baseRevision: number) {
  await waitFor(() => socket.sent.filter((payload) => payload.type === 'response.create').length > 0, 'draw response.create');
  socket.message(responseCreated('resp_draw_1'));
  socket.message(functionCall('resp_draw_1', callId, 'canvas-patch', { baseRevision, requestId, ops: [RECT_OP] }));
  socket.message(responseCompleted('resp_draw_1'));
  await waitFor(() => functionOutputs(socket).some((entry) => entry.callId === callId), 'patch output');
  socket.message(responseCreated('resp_draw_2'));
  socket.message(textDone('resp_draw_2', 'Created a pending drawing.'));
  socket.message(responseCompleted('resp_draw_2'));
}

async function drivePlainReply(socket: FakeSocket, text: string) {
  socket.message(responseCreated('resp_plain'));
  socket.message(textDone('resp_plain', text));
  socket.message(responseCompleted('resp_plain'));
}

async function driveSpokenReply(socket: FakeSocket, text: string, options: { transcript?: string; chunk?: string; emitAudio?: boolean } = {}) {
  socket.message(responseCreated('resp_speak_1'));
  socket.message(textDone('resp_speak_1', text));
  socket.message(responseCompleted('resp_speak_1'));
  await waitFor(() => socket.sent.some((payload) => payload.type === 'session.thinking.append'), 'thinking append');
  socket.message({ type: 'session.thinking.appended', client_event_id: 'ack' });
  if (options.transcript) socket.message({ type: 'session.output_transcript.delta', delta: options.transcript });
  if (options.emitAudio !== false) socket.message({ type: 'session.output_audio.delta', delta: options.chunk ?? audioChunk() });
  if (options.transcript) socket.message({ type: 'session.output_transcript.done' });
}

test('production conversation routes drawing through the real registry/controller, keeps pending director-only, and approval does not authorize playback', async () => {
  const ctx = setup();
  const socket = await connect(ctx);
  assert.equal(ctx.conversation.state().live.generation, 2);
  assert.equal(ctx.conversation.state().audioOutput, 'off');

  const drawPromise = ctx.conversation.message({ message: 'Draw a feedback loop.' });
  await drivePatch(socket, 'call_prod_draw', 'prod-draw-1', 0);
  const drawn = await drawPromise;
  assert.equal(drawn.ok, true);
  assert.equal(ctx.liveCanvas.directorState().pendingRevision, 1);
  assert.equal(ctx.liveCanvas.directorState().approvedRevision, 0);
  assert.equal(ctx.liveCanvas.publicState().document, null, 'pending draft must not reach audience');
  assert.equal(ctx.state().canvas, null, 'stage reducer is unchanged while drafting');
  assert.equal(ctx.publications.length, 0);
  assert.equal(drawn.audio, null);

  // Director exact-revision approval publishes to the stage reducer; it does not
  // change speech output ownership or emit any speech frames.
  const speechBeforeApprove = ctx.subs.director.filter((event) => event.type === 'live-speech').length;
  const approved = ctx.liveCanvas.approve(1, ctx.liveSafety());
  assert.equal(approved.ok, true);
  assert.equal(ctx.liveCanvas.publicState().revision, 1);
  assert.equal(ctx.state().canvas?.documentId, LIVE_VISUAL_ID);
  assert.equal(ctx.publications.some((entry) => entry.revision === 1 && entry.hasDocument), true);
  assert.equal(ctx.conversation.state().audioOutput, 'off');
  assert.equal(ctx.subs.director.filter((event) => event.type === 'live-speech').length, speechBeforeApprove);
  assert.equal(ctx.subs.stage.filter((event) => event.type === 'live-speech').length, 0);

  ctx.conversation.setAudioOutput('director');
  const explainPromise = ctx.conversation.message({ message: 'Explain the approved drawing aloud.', speak: true });
  await driveSpokenReply(socket, 'The drawing is a feedback loop.', { transcript: 'The drawing is a feedback loop.' });
  const explained = await explainPromise;
  assert.equal(explained.ok, true);
  assert.equal(explained.audio?.owner, 'director');
  assert.equal(explained.audio?.delivered, true);
  assert.ok(explained.audio?.utteranceId);
  assert.equal(explained.audio?.nonSilentChunks, 1);
  const directorSpeech = ctx.subs.director.filter((event) => event.type === 'live-speech') as Array<Extract<StageEvent, { type: 'live-speech' }>>;
  assert.deepEqual(directorSpeech.map((event) => event.payload.action), ['start', 'chunk', 'end']);
  assert.equal(directorSpeech[0]!.payload.owner, 'director');
  assert.equal(ctx.subs.stage.filter((event) => event.type === 'live-speech').length, 0, 'stage never receives director-owned audio');

  // Interrupt cancels the active utterance for the owner only.
  const interrupted = ctx.conversation.interrupt('operator');
  assert.equal(interrupted.ok, true);
  assert.equal(interrupted.speechCancelled, true);
  const directorCancel = (ctx.subs.director.filter((event) => event.type === 'live-speech').at(-1) as any).payload;
  assert.equal(directorCancel.action, 'cancel');
  assert.equal(directorCancel.owner, 'director');
  assert.equal(directorCancel.reason, 'operator');

  // STOP while an utterance is playing cancels it for the owner, and a new
  // speak request while STOP/mute/blackout is latched is suppressed without
  // generating provider audio or starting playback.
  const secondSpeakPromise = ctx.conversation.message({ message: 'Explain again aloud.', speak: true });
  await driveSpokenReply(socket, 'A second spoken explanation.', { transcript: 'A second spoken explanation.' });
  const secondSpoken = await secondSpeakPromise;
  assert.equal(secondSpoken.ok, true);
  assert.equal(secondSpoken.audio?.delivered, true);
  ctx.safety.stopped = true;
  ctx.safety.muted = true;
  ctx.safety.mode = 'blackout';
  ctx.conversation.onSafetyChange({ ...ctx.safety });
  const stoppedCancel = (ctx.subs.director.filter((event) => event.type === 'live-speech').at(-1) as any).payload;
  assert.equal(stoppedCancel.action, 'cancel');
  assert.equal(stoppedCancel.reason, 'stopped');
  const speechCountAfterStop = ctx.subs.director.filter((event) => event.type === 'live-speech').length;
  const suppressedPromise = ctx.conversation.message({ message: 'Speak while stopped.', speak: true });
  await drivePlainReply(socket, 'Silent while stopped.');
  const suppressed = await suppressedPromise;
  assert.equal(suppressed.ok, true);
  assert.equal(suppressed.audio, null);
  assert.equal(ctx.subs.director.filter((event) => event.type === 'live-speech').length, speechCountAfterStop, 'no new speech frames while stopped');
  assert.equal(ctx.subs.stage.filter((event) => event.type === 'live-speech').length, 0);
});

test('production conversation routes speech only to the selected stage owner and suppresses audio when off or unsafe', async () => {
  const ctx = setup({ owner: 'stage' });
  const socket = await connect(ctx);

  const firstPromise = ctx.conversation.message({ message: 'Describe the drawing aloud.', speak: true });
  await driveSpokenReply(socket, 'Stage should hear this.', { transcript: 'Stage should hear this.' });
  const first = await firstPromise;
  assert.equal(first.audio?.owner, 'stage');
  assert.equal(first.audio?.delivered, true);
  const stageSpeech = ctx.subs.stage.filter((event) => event.type === 'live-speech') as Array<Extract<StageEvent, { type: 'live-speech' }>>;
  assert.deepEqual(stageSpeech.map((event) => event.payload.action), ['start', 'chunk', 'end']);
  assert.equal(stageSpeech[0]!.payload.owner, 'stage');
  assert.equal(ctx.subs.director.filter((event) => event.type === 'live-speech').length, 0, 'director never receives stage-owned audio');

  // Switching owner off cancels the active stage utterance, and speaking while
  // off is suppressed without generating provider audio.
  assert.equal(ctx.conversation.setAudioOutput('off').ok, true);
  assert.equal((ctx.subs.stage.filter((event) => event.type === 'live-speech').at(-1) as any).payload.action, 'cancel');
  const offPromise = ctx.conversation.message({ message: 'Do not speak this.', speak: true });
  await drivePlainReply(socket, 'No audio should play.');
  const offResult = await offPromise;
  assert.equal(offResult.ok, true);
  assert.equal(offResult.audio, null);
  assert.equal(socket.sent.some((payload) => payload.type === 'session.thinking.append' && String(payload.content).includes('Do not speak this')), false);

  // A player on the stage side ignores director packets and blocks when safety is closed.
  ctx.conversation.setAudioOutput('director');
  const player = createLiveSpeechPlayer({ owner: 'stage', audioContext: { createBuffer: () => ({ getChannelData: () => new Float32Array(2) }), createBufferSource: () => ({ connect() {}, start() {}, stop() {} }), destination: {} } });
  player.setAllowed(true);
  player.handleEvent({ action: 'start', owner: 'director', utteranceId: 'd-1', sessionGeneration: 1, format: 'audio/pcm', rate: 24000, chunkCount: 1 });
  player.handleEvent({ action: 'chunk', owner: 'director', utteranceId: 'd-1', seq: 0, data: audioChunk() });
  player.handleEvent({ action: 'end', owner: 'director', utteranceId: 'd-1', chunkCount: 1 });
  assert.equal(player.stats().played, 0);
  assert.ok(player.stats().ignoredLate >= 3);
});

test('production visual memory saves approved drawings and restores only into pending preview without overwriting approved content', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stagemind-prod-memory-'));
  try {
    const liveCanvas = createLiveCanvas({
      initialScope: { productionId: 'rehearsal-m014', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 },
    });
    const safety: LiveSafety = { stopped: false, muted: false, mode: 'explore' };
    liveCanvas.syncSafety(safety);
    liveCanvas.setAuthoring(true);
    const visualMemory = createVisualMemoryServiceFromEnv({ enabled: true, dir });
    const memory = createProductionCanvasMemory({ liveCanvas, visualMemory, safety: () => safety });

    assert.equal((await memory.save({ title: 'Nothing yet' })).ok, false, 'no approved drawing to save');
    assert.equal(liveCanvas.applyPatch({
      productionId: 'rehearsal-m014',
      productionRevision: 1,
      activationEpoch: 1,
      sessionGeneration: 1,
      baseRevision: 0,
      requestId: 'memory-patch-1',
      ops: [RECT_OP as any],
    }, safety).ok, true);
    assert.equal(liveCanvas.approve(1, safety).ok, true);
    const saved = await memory.save({ title: 'Mission 014 feedback loop', tags: 'rehearsal, feedback' });
    assert.equal(saved.ok, true);
    assert.equal(saved.version, 1);
    assert.ok(saved.drawingId);
    assert.equal(saved.state.approvedRevision, 1);
    const view = await memory.view('Mission 014');
    assert.equal(view.enabled, true);
    assert.equal(view.scope.productionId, 'rehearsal-m014');
    assert.equal(view.drawings.length, 1);
    assert.equal(view.drawings[0]!.title, 'Mission 014 feedback loop');

    // Director visual memory restore into pending preview works even on a normal
    // Slide (it does not require AI authoring mode and never publishes directly).
    safety.mode = 'slides';
    liveCanvas.syncSafety(safety);
    const restored = await memory.restore({ drawingId: saved.drawingId! });
    assert.equal(restored.ok, true);
    assert.equal(restored.state.approvedRevision, 1, 'approved revision unchanged by restore');
    assert.equal(restored.state.pendingRevision, 2, 'restored drawing is a pending preview only');
    assert.equal(liveCanvas.publicState().revision, 1);
    assert.deepEqual(liveCanvas.publicState().document, liveCanvas.exportVisual());
    const pending = await memory.restore({ drawingId: saved.drawingId! });
    assert.equal(pending.ok, false);
    assert.equal(pending.code, 'pending.exists', 'restore refuses to overwrite an existing pending draft');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function mockRequest(url: string, options: { method?: string; remoteAddress?: string; host?: string; origin?: string } = {}): IncomingMessage {
  return {
    method: options.method ?? 'GET',
    url,
    headers: {
      host: options.host ?? '127.0.0.1:3000',
      ...(options.origin ? { origin: options.origin } : {}),
    },
    socket: { remoteAddress: options.remoteAddress ?? '127.0.0.1' },
  } as unknown as IncomingMessage;
}
function mockResponse(): { res: ServerResponse; result: { status: number; body: string } } {
  const result = { status: 0, body: '' };
  const res = {
    writeHead(status: number) { result.status = status; return this; },
    end(chunk?: unknown) { if (chunk !== undefined) result.body += String(chunk); return this; },
  } as unknown as ServerResponse;
  return { res, result };
}

test('production conversation routes are director-gated, reject foreign origins, and do not expose development Studio routes', async () => {
  const settings = settingsFromEnv({ PORT: '3000', HOST: '127.0.0.1', DIRECTOR_TOKEN: 'director-token-123456' } as NodeJS.ProcessEnv);
  const ctx = setup();
  const memory = createProductionCanvasMemory({
    liveCanvas: ctx.liveCanvas,
    visualMemory: createVisualMemoryServiceFromEnv({ enabled: false }),
    safety: ctx.liveSafety,
  });
  const deps = { conversation: ctx.conversation, memory, liveCanvas: ctx.liveCanvas, settings, safety: ctx.liveSafety };

  const remote = mockResponse();
  const remoteResult = await handleProductionConversationRoute(
    mockRequest('/api/live-canvas/conversation/state', { remoteAddress: '10.0.0.22' }),
    remote.res,
    deps,
  );
  assert.equal(remoteResult.handled, true);
  assert.equal(remote.result.status, 401);

  const foreignOrigin = mockResponse();
  await handleProductionConversationRoute(
    mockRequest('/api/live-canvas/conversation/connect', { method: 'POST', origin: 'https://evil.example' }),
    foreignOrigin.res,
    deps,
  );
  assert.equal(foreignOrigin.result.status, 403);

  const state = mockResponse();
  await handleProductionConversationRoute(mockRequest('/api/live-canvas/conversation/state'), state.res, deps);
  assert.equal(state.result.status, 200);
  assert.equal(JSON.parse(state.result.body).ok, true);

  const memoryRes = mockResponse();
  await handleProductionConversationRoute(mockRequest('/api/live-canvas/memory'), memoryRes.res, deps);
  assert.equal(memoryRes.result.status, 200);
  assert.equal(JSON.parse(memoryRes.result.body).memory.enabled, false);

  const studio = mockResponse();
  const studioResult = await handleProductionConversationRoute(mockRequest('/api/studio/state'), studio.res, deps);
  assert.equal(studioResult.handled, false);
  assert.equal(studio.result.status, 0);
});
