// Deterministic offline regressions for Mission 027 live voice transport.
// No provider call, network socket or browser is used: the provider WebSocket,
// Web Audio worklet and clocks are injected fixtures.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createGptLiveSession, type LiveSocketLike } from '../server/gpt-live-session.ts';
import { createLiveCanvas } from '../server/live-visual.ts';
import {
  createShowControl,
  createShowToolRegistry,
  executeShowTool,
  SHOW_TOOL_NAMES,
  type ShowToolDeps,
} from '../server/show-tools.ts';
import { createProductionConversation } from '../server/production-conversation.ts';
import { createLiveSpeechRouter } from '../server/live-speech.ts';
import { createBus, type StageEvent } from '../server/events.ts';
import { createLiveSpeechPlayer } from '../client/live-speech-player.js';
import { createAudioDiagnostics } from '../client/audio-diagnostics.js';
import { createChannelMixPlan } from '../client/audio-mixer.js';
import { buildVoiceLabReport, mountVoiceLab } from '../client/voice-lab.js';
import { initialStage, transition, type Deck, type StageState } from '../server/stage.ts';

const deck: Deck = {
  slides: [
    { sceneId: 'opening', title: 'Opening', body: 'Welcome to the opening.', notes: 'SECRET OPENING NOTE' },
    { sceneId: 'problem', title: 'Problem', body: 'The problem body.', notes: 'SECRET PROBLEM NOTE' },
  ],
};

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
  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.emit('close', { code, reason });
  }
  open(): void {
    this.readyState = 1;
    this.emit('open', {});
  }
  message(payload: unknown): void {
    this.emit('message', { data: JSON.stringify(payload) });
  }
  sessionStarted(id = 'live-test-session'): void {
    this.message({
      type: 'session.started',
      session: { id, model: 'gpt-live-1.2', delegation: { type: 'responses' } },
    });
  }
}

const settle = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate: () => boolean, label = 'condition', timeoutMs = 2000): Promise<void> {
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
    event_id: `evt_${String(inner.type)}_${Math.random().toString(16).slice(2)}`,
    delegation_id: delegationId,
    event: inner,
  };
}
function responseCreated(responseId: string) {
  return nestedEvent({ type: 'response.created', response_id: responseId, response: { id: responseId, output: [] } });
}
function responseText(responseId: string, text: string) {
  return nestedEvent({ type: 'response.output_text.done', response_id: responseId, text });
}
function responseCompleted(responseId: string, output: unknown[] = [], input = 10, out = 4) {
  return nestedEvent({
    type: 'response.completed',
    response_id: responseId,
    response: { id: responseId, status: 'completed', output, usage: { input_tokens: input, output_tokens: out, total_tokens: input + out } },
  });
}
function functionCall(responseId: string, callId: string, name: string, args: unknown) {
  return nestedEvent({
    type: 'response.output_item.done',
    response_id: responseId,
    item: { type: 'function_call', id: `fc_${callId}`, call_id: callId, name, arguments: JSON.stringify(args) },
  });
}

function audioChunk(amplitude = 1200, samples = 2400): string {
  const buffer = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) buffer.writeInt16LE(amplitude, index * 2);
  return buffer.toString('base64');
}

function makeSessionHarness(options: {
  deck?: Deck;
  state?: StageState;
  safety?: { stopped: boolean; muted: boolean; mode: 'slides' | 'discuss' | 'explore' | 'break' | 'demo' | 'eli' };
  speakQuietMs?: number;
  maxAudioBytes?: number;
} = {}) {
  const activeDeck = options.deck ?? deck;
  let state = options.state ?? initialStage(activeDeck);
  const safety = options.safety ?? { stopped: false, muted: false, mode: 'discuss' as const };
  const canvas = createLiveCanvas({
    initialScope: { productionId: 'prod-a', productionRevision: 2, activationEpoch: 1, sessionGeneration: 1 },
  });
  canvas.syncSafety({ stopped: safety.stopped, mode: safety.mode });
  canvas.setAuthoring(true);
  const registry = createShowToolRegistry();
  const sockets: FakeSocket[] = [];
  const deps: ShowToolDeps = {
    deck: activeDeck,
    state,
    enabled: true,
    visuals: [],
    liveCanvas: canvas,
    liveSafety: { ...safety },
    production: { id: 'prod-a', revision: 2, title: 'Mission 027 Show', sceneCount: activeDeck.slides.length },
    noteDisclosure: 'off',
    apply(command) {
      const result = transition(state, activeDeck, command);
      if (result.changed) state = result.state;
      deps.state = state;
      return { ok: result.changed, status: result.changed ? 200 : 409, body: { changed: result.changed, refused: result.refused } };
    },
  };
  const session = createGptLiveSession({
    apiKey: 'sk-test-not-real',
    liveModel: 'gpt-live-1.2',
    registry,
    resolveContext: () => ({ deps, scope: canvas.scope(), safety }),
    createSocket: (url, init) => {
      const socket = new FakeSocket(url, init);
      sockets.push(socket);
      return socket;
    },
    silentFrameCount: 0,
    connectTimeoutMs: 1000,
    messageTimeoutMs: 5000,
    audioTimeoutMs: 12_000,
    speakQuietMs: options.speakQuietMs ?? 20,
    ...(options.maxAudioBytes ? { maxAudioBytes: options.maxAudioBytes } : {}),
  });
  async function connect() {
    const promise = session.connect();
    await waitFor(() => sockets.length === 1, 'socket');
    const socket = sockets[0]!;
    socket.open();
    await waitFor(() => socket.sent.some((payload) => payload.type === 'session.start'), 'session.start');
    socket.sessionStarted();
    const result = await promise;
    assert.equal(result.ok, true);
    return socket;
  }
  return { session, socket: () => sockets[0]!, connect, deps, canvas, safety, setState: (next: StageState) => { state = next; deps.state = next; } };
}

async function startSpeakingTurn(socket: FakeSocket, sentence = 'Explain the current scene.') {
  socket.message(responseCreated('resp_backend'));
  socket.message(responseText('resp_backend', sentence));
  socket.message(responseCompleted('resp_backend'));
  await waitFor(() => socket.sent.some((payload) => payload.type === 'session.thinking.append'), 'thinking append');
  socket.message({ type: 'session.thinking.appended', client_event_id: 'ack' });
}

function makeClock() {
  let clock = 0;
  let nextId = 1;
  const timers = new Map<number, { fn: () => void; at: number }>();
  const setTimeoutFn = (fn: () => void, ms: number) => {
    const id = nextId++;
    timers.set(id, { fn, at: clock + Math.max(0, ms) });
    return id;
  };
  const clearTimeoutFn = (id: unknown) => {
    if (typeof id === 'number') timers.delete(id);
  };
  function advance(ms: number, options: { skipTimers?: boolean } = {}) {
    const target = clock + Math.max(0, ms);
    if (options.skipTimers) {
      clock = target;
      return;
    }
    while (true) {
      let best: { id: number; fn: () => void; at: number } | null = null;
      for (const [id, timer] of timers) {
        if (timer.at <= target && (!best || timer.at < best.at)) best = { id, fn: timer.fn, at: timer.at };
      }
      if (!best) break;
      timers.delete(best.id);
      clock = Math.max(clock, best.at);
      best.fn();
    }
    clock = target;
  }
  return {
    now: () => clock,
    setTimeout: setTimeoutFn,
    clearTimeout: clearTimeoutFn,
    advance,
    pending: () => timers.size,
    get time() { return clock; },
  };
}

function workletContext() {
  return {
    state: 'running',
    sampleRate: 48000,
    currentTime: 0,
    destination: {},
    audioWorklet: { addModule: async () => undefined },
    createGain: () => ({ gain: { value: 1 }, connect() {}, disconnect() {} }),
    resume: () => Promise.resolve(),
  };
}

async function makeWorkletPlayer(clock: ReturnType<typeof makeClock>, options: Record<string, unknown> = {}) {
  const posted: any[] = [];
  const nodes: any[] = [];
  class FakeWorkletNode {
    port: any;
    constructor() {
      this.port = { postMessage: (message: any) => posted.push(message), onmessage: null };
      nodes.push(this);
    }
    connect() {}
    disconnect() {}
  }
  (globalThis as any).AudioWorkletNode = FakeWorkletNode;
  const diagnostics = createAudioDiagnostics({ now: () => clock.now() });
  const player = createLiveSpeechPlayer({
    owner: 'director',
    audioContext: workletContext(),
    diagnostics,
    now: () => clock.now(),
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    pacingIntervalMs: 20,
    pacingTargetMs: 1000,
    prebufferMs: 120,
    capacityMs: 2000,
    ...options,
  });
  player.arm();
  await settle(5);
  assert.equal(player.getEngineStats()?.mode, 'worklet');
  return {
    player,
    posted,
    nodes,
    diagnostics,
    emitStats(stats: Record<string, unknown>, index = 0) {
      nodes[index].port.onmessage({ data: { type: 'stats', stats } });
    },
    restore() {
      delete (globalThis as any).AudioWorkletNode;
    },
  };
}

function pushedFrames(posted: any[]): number {
  return posted.filter((message) => message.type === 'push').reduce((sum, message) => sum + message.samples.length, 0);
}

test('60-second continuous provider speech is streamed completely without truncation', async () => {
  const ctx = makeSessionHarness({ speakQuietMs: 30 });
  const socket = await ctx.connect();
  const events: StageEvent[] = [];
  const router = createLiveSpeechRouter({
    publish: (event) => events.push(event),
    safety: () => ({ stopped: false, muted: false, mode: 'discuss' }),
  });
  router.setOwner('director');
  const speechState: { stream: ReturnType<typeof router.openStream>['stream'] | null; result: { delivered: boolean; bytes?: number } | null } = { stream: null, result: null };
  const chunk = audioChunk(1200, 2400);
  const sendPromise = ctx.session.sendMessage('Speak for one minute.', {
    speak: true,
    onSpeechChunk: (info) => {
      if (!speechState.stream) speechState.stream = router.openStream().stream ?? null;
      speechState.stream?.pushChunk(info.delta, { bytes: info.bytes, nonSilent: info.nonSilent });
    },
    onSpeechComplete: (audio) => {
      speechState.result = speechState.stream?.finish({
        transcript: audio.transcript,
        latencyMs: audio.latencyMs,
        bytes: audio.bytes,
        chunkCount: audio.chunks.length,
        nonSilentChunks: audio.nonSilentChunks,
      }) ?? null;
      speechState.stream = null;
    },
    onSpeechAbort: (reason) => {
      speechState.stream?.cancel(reason);
      speechState.stream = null;
    },
  });
  await startSpeakingTurn(socket, 'A sixty second answer.');
  socket.message({ type: 'session.output_transcript.delta', delta: 'Continuous speech.' });
  for (let index = 0; index < 600; index += 1) {
    socket.message({ type: 'session.output_audio.delta', delta: chunk });
  }
  socket.message({ type: 'session.output_audio.done' });
  socket.message({ type: 'session.output_transcript.done' });
  const result = await sendPromise;
  await settle(10);

  assert.equal(result.ok, true);
  assert.equal(result.audio?.chunks.length, 600, 'all 60 seconds of PCM chunks survive the cap');
  assert.equal(result.audio?.bytes, 2_880_000);
  assert.equal(result.audio?.nonSilentChunks, 600);
  assert.equal(result.audio?.timedOut, false);
  assert.equal(result.audio?.cancelled, false);
  assert.equal(result.state.audio.lastAudioDurationMs, 60_000);
  assert.equal(result.state.counters.audioChunksDropped, 0);
  assert.equal(result.state.audio.lastAudioDroppedChunks, 0);

  const speech = events.filter((event) => event.type === 'live-speech') as Array<Extract<StageEvent, { type: 'live-speech' }>>;
  const actions = speech.map((event) => event.payload.action);
  assert.equal(actions[0], 'start');
  assert.equal(actions[actions.length - 1], 'end');
  assert.equal(actions.filter((action) => action === 'chunk').length, 600);
  assert.equal(speech[speech.length - 1]!.payload.action, 'end');
  const endPayload = speech[speech.length - 1]!.payload as Extract<StageEvent, { type: 'live-speech' }>['payload'] & { bytes: number; chunkCount: number };
  assert.equal(endPayload.bytes, 2_880_000);
  assert.equal(endPayload.chunkCount, 600);
  assert.equal(speechState.result?.delivered, true);
  assert.equal(speechState.result?.bytes, 2_880_000);
  await ctx.session.disconnect();
});

test('60-second bursty PCM is paced into the worklet without dropping or overflowing audio', async () => {
  const clock = makeClock();
  const worklet = await makeWorkletPlayer(clock);
  try {
    const { player, posted, diagnostics } = worklet;
    player.setAllowed(true);
    const chunk = audioChunk(1200, 2400); // 100 ms at 24 kHz
    player.handleEvent({ action: 'start', owner: 'director', utteranceId: 'burst-60', sessionGeneration: 1, format: 'audio/pcm', rate: 24000, chunkCount: 600 });
    for (let seq = 0; seq < 600; seq += 1) {
      player.handleEvent({ action: 'chunk', owner: 'director', utteranceId: 'burst-60', seq, data: chunk });
      if (seq === 10) {
        player.handleEvent({ action: 'chunk', owner: 'director', utteranceId: 'burst-60', seq: 10, data: chunk });
        player.handleEvent({ action: 'chunk', owner: 'director', utteranceId: 'burst-60', seq: 10, data: chunk });
      }
    }
    player.handleEvent({ action: 'end', owner: 'director', utteranceId: 'burst-60', chunkCount: 600, transcript: 'Done.' });

    assert.equal(posted.filter((message) => message.type === 'push').length > 0, true);
    assert.equal(posted.filter((message) => message.type === 'finish').length, 0, 'finish waits until the paced queue is drained');

    for (let step = 0; step < 700; step += 1) {
      clock.advance(100);
      if (posted.some((message) => message.type === 'finish')) break;
    }
    assert.equal(posted.filter((message) => message.type === 'flush').length, 0, 'no cancellation or flush occurs');
    assert.equal(posted.filter((message) => message.type === 'finish').length, 1);
    assert.equal(posted.filter((message) => message.type === 'push').length, 600);
    assert.equal(pushedFrames(posted), 600 * 2400);
    assert.equal(pushedFrames(posted), 1_440_000, 'every input frame was delivered to the worklet');
    assert.equal(player.stats().receivedFrames, 1_440_000);
    assert.equal(player.stats().pushedFrames, 1_440_000);
    assert.equal(player.stats().lastChunks, 600);
    assert.equal(diagnostics.snapshot().chunkArrivals.duplicateChunks >= 1, true);
    assert.equal(diagnostics.snapshot().playback.chunksReceived, 600, 'duplicates are counted but not replayed');
    assert.equal(clock.pending(), 0, 'no pacing timer remains');
  } finally {
    worklet.restore();
  }
});

test('bursty and jittery delivery completes playback and records response vs playback completion', async () => {
  const clock = makeClock();
  const worklet = await makeWorkletPlayer(clock);
  try {
    const { player, posted, diagnostics, emitStats } = worklet;
    player.setAllowed(true);
    const chunk = audioChunk(1200, 1200); // 50 ms at 24 kHz
    const total = 120; // 6 seconds
    player.handleEvent({ action: 'start', owner: 'director', utteranceId: 'jitter-6', sessionGeneration: 2, format: 'audio/pcm', rate: 24000, chunkCount: total });
    const arrivals = [0, 5, 8, 40, 45, 46, 47, 90, 91, 95, 180, 190, 200];
    for (let seq = 0; seq < total; seq += 1) {
      const target = Math.floor(seq / 5) * 100 + (arrivals[seq % arrivals.length] ?? 0);
      if (target > clock.time) clock.advance(target - clock.time);
      player.handleEvent({ action: 'chunk', owner: 'director', utteranceId: 'jitter-6', seq, data: chunk });
    }
    player.handleEvent({ action: 'end', owner: 'director', utteranceId: 'jitter-6', chunkCount: total, transcript: 'Jitter done.', timestamp: 123 });
    const responseCompletedAt = player.stats().responseCompletedAt;
    assert.equal(typeof responseCompletedAt, 'number');
    for (let step = 0; step < 300; step += 1) {
      clock.advance(50);
      if (posted.some((message) => message.type === 'finish')) break;
    }
    assert.equal(posted.filter((message) => message.type === 'finish').length, 1);
    assert.equal(pushedFrames(posted), total * 1200);
    emitStats({
      state: 'playing',
      inputSampleRate: 24000,
      contextSampleRate: 48000,
      occupancyFrames: 4800,
      occupancyMs: 200,
      prebufferMs: 120,
      underrunEvents: 0,
      underrunFrames: 0,
      overrunEvents: 0,
      overrunFrames: 0,
      chunksReceived: total,
      framesReceived: total * 1200,
      consumedInputFrames: 0,
      outputFramesSinceStart: 256,
      peak: 0.4,
      rms: 0.2,
      waveform: [0.1, 0.2],
    });
    assert.equal(player.stats().played, 1);
    assert.equal(diagnostics.snapshot().playback.receivedMs, 6000);
    clock.advance(5800);
    emitStats({
      state: 'ended',
      inputSampleRate: 24000,
      contextSampleRate: 48000,
      occupancyFrames: 0,
      occupancyMs: 0,
      prebufferMs: 120,
      underrunEvents: 1,
      underrunFrames: 240,
      overrunEvents: 0,
      overrunFrames: 0,
      chunksReceived: total,
      framesReceived: total * 1200,
      consumedInputFrames: total * 1200,
      outputFramesSinceStart: total * 2400,
      peak: 0.4,
      rms: 0.2,
      waveform: [0.0],
    });
    const playback = diagnostics.snapshot().playback;
    assert.equal(playback.playbackCompleted, true);
    assert.equal(playback.chunksDropped, 0, 'paced delivery never drops chunks');
    assert.equal(typeof playback.playbackCompletedAt, 'number');
    assert.equal(typeof playback.responseCompletedAt, 'number');
    assert.equal(Number(playback.playbackCompletedAt) >= Number(playback.responseCompletedAt), true);
    assert.equal(Number(playback.responseToPlaybackMs) >= 0, true);
    assert.equal(player.stats().playbackCompleted, true);
    assert.equal((player.stats().playedMs ?? 0) >= 5999, true);
  } finally {
    worklet.restore();
  }
});

test('heavy rendering stalls do not interrupt or drop paced utterance audio', async () => {
  const clock = makeClock();
  const worklet = await makeWorkletPlayer(clock);
  try {
    const { player, posted } = worklet;
    player.setAllowed(true);
    const chunk = audioChunk(1000, 2400);
    player.handleEvent({ action: 'start', owner: 'director', utteranceId: 'stall-4', sessionGeneration: 3, format: 'audio/pcm', rate: 24000, chunkCount: 40 });
    for (let seq = 0; seq < 40; seq += 1) {
      player.handleEvent({ action: 'chunk', owner: 'director', utteranceId: 'stall-4', seq, data: chunk });
    }
    player.handleEvent({ action: 'end', owner: 'director', utteranceId: 'stall-4', chunkCount: 40, transcript: 'Stalled render.' });
    // Simulate two main-thread render stalls (300 ms and 500 ms) where timers
    // cannot fire. The worklet keeps consuming buffered audio meanwhile.
    clock.advance(300, { skipTimers: true });
    clock.advance(0);
    clock.advance(500, { skipTimers: true });
    clock.advance(0);
    for (let step = 0; step < 200; step += 1) {
      clock.advance(50);
      if (posted.some((message) => message.type === 'finish')) break;
    }
    assert.equal(posted.filter((message) => message.type === 'flush').length, 0);
    assert.equal(posted.filter((message) => message.type === 'finish').length, 1);
    assert.equal(pushedFrames(posted), 40 * 2400);
  } finally {
    worklet.restore();
  }
});

test('speech continues across scene transitions and the active show context stays accurate', async () => {
  const ctx = makeSessionHarness({ speakQuietMs: 40 });
  const socket = await ctx.connect();
  const events: StageEvent[] = [];
  const router = createLiveSpeechRouter({
    publish: (event) => events.push(event),
    safety: () => ({ stopped: false, muted: false, mode: 'discuss' }),
  });
  router.setOwner('director');
  const speechState: { stream: ReturnType<typeof router.openStream>['stream'] | null } = { stream: null };
  const sendPromise = ctx.session.sendMessage('Describe the next scene.', {
    speak: true,
    onSpeechChunk: (info) => {
      if (!speechState.stream) speechState.stream = router.openStream().stream ?? null;
      speechState.stream?.pushChunk(info.delta, { bytes: info.bytes, nonSilent: info.nonSilent });
    },
    onSpeechComplete: (audio) => {
      speechState.stream?.finish({ transcript: audio.transcript, bytes: audio.bytes, chunkCount: audio.chunks.length, nonSilentChunks: audio.nonSilentChunks });
      speechState.stream = null;
    },
  });
  await startSpeakingTurn(socket);
  const firstChunk = audioChunk(1200, 600);
  socket.message({ type: 'session.output_audio.delta', delta: firstChunk });
  socket.message({ type: 'session.output_audio.delta', delta: firstChunk });
  // Transition to the next scene while audio is still streaming.
  const applied = ctx.deps.apply({ type: 'next' });
  assert.equal(applied.ok, true);
  assert.equal(ctx.deps.state.slide, 1);
  const context = executeShowTool('read_show_state', '{}', ctx.deps);
  assert.equal(context.ok, true);
  const show = context.result as Record<string, any>;
  assert.equal(show.sceneId, 'problem');
  assert.equal(show.title, 'Problem');
  assert.equal(show.content, 'The problem body.');
  assert.equal(show.position.number, 2);
  assert.equal(show.sceneCount, 2);
  assert.equal(show.production.id, 'prod-a');
  assert.equal(show.production.revision, 2);
  assert.equal(show.production.title, 'Mission 027 Show');
  assert.ok(show.availableActions.includes('next'));
  assert.equal(show.notes, null);
  assert.equal(show.notesWithheld, true);
  assert.doesNotMatch(JSON.stringify(show), /SECRET/);
  assert.match(show.perception, /structured-state-only/);
  socket.message({ type: 'session.output_audio.delta', delta: firstChunk });
  socket.message({ type: 'session.output_audio.done' });
  socket.message({ type: 'session.output_transcript.delta', delta: 'Next is the problem.' });
  socket.message({ type: 'session.output_transcript.done' });
  const result = await sendPromise;
  assert.equal(result.ok, true);
  assert.equal(result.audio?.chunks.length, 3);
  assert.equal(events.some((event) => event.type === 'live-speech' && event.payload.action === 'cancel'), false);
  assert.equal(events.filter((event) => event.type === 'live-speech' && event.payload.action === 'chunk').length, 3);
  await ctx.session.disconnect();
});

test('speaker notes are returned only when the Director explicitly disclosed the current note', () => {
  const state = initialStage(deck);
  const ctx = makeSessionHarness({ state });
  const withheld = executeShowTool('read_show_state', '{}', ctx.deps).result as Record<string, any>;
  assert.equal(withheld.notes, null);
  assert.equal(withheld.notesWithheld, true);
  assert.doesNotMatch(JSON.stringify(withheld), /SECRET/);
  ctx.deps.noteDisclosure = 'current';
  const disclosed = executeShowTool('read_show_state', '{}', ctx.deps).result as Record<string, any>;
  assert.match(disclosed.notes, /SECRET OPENING NOTE/);
  assert.equal(disclosed.notesWithheld, false);
  const outline = executeShowTool('read_show_outline', '{}', ctx.deps).result as Array<Record<string, unknown>>;
  assert.deepEqual(outline.map((entry) => entry.sceneId), ['opening', 'problem']);
  assert.doesNotMatch(JSON.stringify(outline), /SECRET/);
});

test('production conversation streams tool delegation results and reports delegation counters', async () => {
  let state = initialStage(deck);
  const safety = { stopped: false, muted: false, mode: 'discuss' as const };
  const liveCanvas = createLiveCanvas({
    initialScope: { productionId: 'prod-a', productionRevision: 2, activationEpoch: 1, sessionGeneration: 1 },
  });
  liveCanvas.syncSafety({ stopped: false, mode: 'discuss' });
  liveCanvas.setAuthoring(true);
  const registry = createShowToolRegistry();
  const showControl = createShowControl(true);
  const published: StageEvent[] = [];
  const bus = { publish: (event: StageEvent) => published.push(event) } as any;
  const sockets: FakeSocket[] = [];
  const deps: ShowToolDeps = {
    deck,
    state,
    enabled: true,
    visuals: [],
    liveCanvas,
    liveSafety: { ...safety },
    production: { id: 'prod-a', revision: 2, title: 'Mission 027 Show', sceneCount: 2 },
    noteDisclosure: 'off',
    apply(command) {
      const result = transition(state, deck, command);
      if (result.changed) state = result.state;
      deps.state = state;
      return { ok: result.changed, status: result.changed ? 200 : 409, body: { changed: result.changed } };
    },
  };
  const conversation = createProductionConversation({
    apiKey: 'sk-prod-test',
    registry,
    showControl,
    bus,
    liveSafety: () => ({ ...safety }),
    resolveContext: () => ({ deps, scope: liveCanvas.scope(), safety: { ...safety } }),
    beforeConnect: () => liveCanvas.setSessionGeneration(2),
    gptLive: {
      createSocket: (url, init) => {
        const socket = new FakeSocket(url, init);
        sockets.push(socket);
        return socket;
      },
      silentFrameCount: 0,
      speakQuietMs: 20,
      connectTimeoutMs: 1000,
      messageTimeoutMs: 2000,
      audioTimeoutMs: 2000,
    },
  });
  conversation.setAudioOutput('director');
  const connectPromise = conversation.connect();
  await waitFor(() => sockets.length === 1, 'conversation socket');
  const socket = sockets[0]!;
  socket.open();
  await waitFor(() => socket.sent.some((payload) => payload.type === 'session.start'), 'conversation session.start');
  socket.sessionStarted();
  await connectPromise;

  // Transition before asking: the delegated tool must see the current scene.
  deps.apply({ type: 'next' });
  socket.message({ type: 'session.delegation.created', delegation: { id: 'dlg_show', target: 'responses' } });
  const ask = conversation.message({ message: 'What scene is active right now?', speak: true });
  await waitFor(() => socket.sent.filter((payload) => payload.type === 'response.create').length >= 1, 'conversation response.create');
  socket.message(responseCreated('resp_tool'));
  socket.message(functionCall('resp_tool', 'call_state', 'read_show_state', {}));
  socket.message(responseCompleted('resp_tool'));
  await waitFor(() => socket.sent.some((payload) => payload.type === 'response.item.create' && (payload.item as any)?.type === 'function_call_output'), 'tool output');
  const outputPayload = socket.sent.find((payload) => payload.type === 'response.item.create' && (payload.item as any)?.type === 'function_call_output') as any;
  const toolOutput = JSON.parse(outputPayload.item.output);
  assert.equal(toolOutput.ok, true);
  assert.equal(toolOutput.result.sceneId, 'problem');
  assert.equal(toolOutput.result.title, 'Problem');
  assert.equal(toolOutput.result.position.number, 2);
  assert.equal(toolOutput.result.production.id, 'prod-a');
  assert.equal(socket.sent.filter((payload) => payload.type === 'response.create').length, 2, 'exactly one continuation after tool results');

  socket.message(responseCreated('resp_final'));
  socket.message(responseText('resp_final', 'Slide 2, Problem, is on screen.'));
  socket.message(responseCompleted('resp_final'));
  await waitFor(() => socket.sent.some((payload) => payload.type === 'session.thinking.append'), 'speaking append');
  socket.message({ type: 'session.thinking.appended', client_event_id: 'ack' });
  socket.message({ type: 'session.output_transcript.delta', delta: 'Slide 2 is the problem.' });
  socket.message({ type: 'session.output_audio.delta', delta: audioChunk(1300, 1200) });
  socket.message({ type: 'session.output_audio.delta', delta: audioChunk(1300, 1200) });
  socket.message({ type: 'session.output_audio.done' });
  socket.message({ type: 'session.output_transcript.done' });
  const result = await ask;
  assert.equal(result.ok, true);
  assert.equal(result.tools[0]!.tool, 'read_show_state');
  assert.equal(result.tools[0]!.ok, true);
  assert.equal(result.audio?.delivered, true);
  assert.equal(result.audio?.chunkCount, 2);
  assert.equal(result.audio?.owner, 'director');
  assert.equal(result.live.delegations.requests >= 1, true);
  assert.equal(result.live.delegations.results >= 1, true);
  assert.equal(result.live.delegations.failures, 0);
  const speech = published.filter((event) => event.type === 'live-speech') as Array<Extract<StageEvent, { type: 'live-speech' }>>;
  assert.deepEqual(speech.map((event) => event.payload.action).slice(0, 2), ['start', 'chunk']);
  assert.equal(speech[speech.length - 1]!.payload.action, 'end');
  await conversation.disconnect();
});

test('emergency STOP cancels streaming speech and the client drops all queued audio', async () => {
  const clock = makeClock();
  const worklet = await makeWorkletPlayer(clock);
  try {
    const { player, posted, diagnostics } = worklet;
    player.setAllowed(true);
    const chunk = audioChunk(1200, 2400);
    player.handleEvent({ action: 'start', owner: 'director', utteranceId: 'stop-me', sessionGeneration: 4, format: 'audio/pcm', rate: 24000, chunkCount: 200 });
    for (let seq = 0; seq < 200; seq += 1) {
      player.handleEvent({ action: 'chunk', owner: 'director', utteranceId: 'stop-me', seq, data: chunk });
    }
    player.handleEvent({ action: 'end', owner: 'director', utteranceId: 'stop-me', chunkCount: 200 });
    clock.advance(200);
    const pushesBeforeStop = posted.filter((message) => message.type === 'push').length;
    player.setAllowed(false);
    assert.equal(posted.filter((message) => message.type === 'flush').length, 1);
    assert.equal(player.stats().cancelled >= 1, true);
    assert.equal(diagnostics.snapshot().playback.cancellationReason, 'safety');
    const framesAfterStop = pushedFrames(posted);
    for (let step = 0; step < 100; step += 1) clock.advance(100);
    assert.equal(posted.filter((message) => message.type === 'push').length, pushesBeforeStop, 'no queued audio is pushed after STOP');
    assert.equal(pushedFrames(posted), framesAfterStop);
    assert.equal(posted.filter((message) => message.type === 'finish').length, 0);
    player.setAllowed(true);
    player.handleEvent({ action: 'start', owner: 'director', utteranceId: 'stop-two', sessionGeneration: 5, format: 'audio/pcm', rate: 24000, chunkCount: 1 });
    player.handleEvent({ action: 'chunk', owner: 'director', utteranceId: 'stop-two', seq: 0, data: chunk });
    player.stop('stop-all');
    assert.equal(player.stats().stopped >= 1, true);
  } finally {
    worklet.restore();
  }
});

test('a second browser window and a reconnect never double-play synchronized speech', () => {
  const bus = createBus();
  const framesFor = (label: string) => {
    const frames: string[] = [];
    const res = {
      writeHead() { return this; },
      write(chunk: string) { frames.push(String(chunk)); return true; },
      end() {},
      on() {},
    } as any;
    const id = bus.subscribe(res, { privileged: true, role: 'director' });
    return { id, frames, label, res };
  };
  const first = framesFor('first');
  const second = framesFor('second');
  first.frames.length = 0;
  second.frames.length = 0;
  bus.publish({
    type: 'live-speech',
    payload: { action: 'start', owner: 'director', utteranceId: 'u1', sessionGeneration: 1, format: 'audio/pcm', rate: 24000, chunkCount: 1, bytes: 8, timestamp: 1 },
  });
  bus.publish({ type: 'live-speech', payload: { action: 'chunk', owner: 'director', utteranceId: 'u1', seq: 0, data: audioChunk(1000, 4) } });
  assert.equal(first.frames.length, 0, 'older window does not receive duplicate speech');
  assert.equal(second.frames.length, 2, 'newest director window receives the stream once');
  bus.unsubscribe(second.id);
  bus.publish({
    type: 'live-speech',
    payload: { action: 'start', owner: 'director', utteranceId: 'u2', sessionGeneration: 2, format: 'audio/pcm', rate: 24000, chunkCount: 1, bytes: 8, timestamp: 2 },
  });
  assert.equal(first.frames.length, 1, 'after reconnect the surviving window is the single target');
  assert.match(first.frames[0]!, /u2/);
  assert.doesNotMatch(first.frames.join(''), /u1/);

  // Client side: a new utterance flushes the old one rather than layering audio.
  const diagnostics = createAudioDiagnostics({ now: () => 0 });
  const ctx = {
    destination: {},
    resume: () => Promise.resolve(),
    createBuffer: (_c: number, length: number) => ({ getChannelData: () => new Float32Array(length) }),
    createBufferSource: () => {
      const source: any = { connect() {}, start() {}, stop() { source.stopped = true; }, onended: null };
      return source;
    },
  };
  const player = createLiveSpeechPlayer({ owner: 'director', audioContext: ctx, diagnostics });
  player.setAllowed(true);
  player.handleEvent({ action: 'start', owner: 'director', utteranceId: 'old', sessionGeneration: 1, format: 'audio/pcm', rate: 24000, chunkCount: 1 });
  player.handleEvent({ action: 'chunk', owner: 'director', utteranceId: 'old', seq: 0, data: audioChunk(1000, 240) });
  player.handleEvent({ action: 'end', owner: 'director', utteranceId: 'old', chunkCount: 1 });
  assert.equal(player.stats().played, 1);
  player.handleEvent({ action: 'start', owner: 'director', utteranceId: 'new', sessionGeneration: 2, format: 'audio/pcm', rate: 24000, chunkCount: 1 });
  assert.equal(diagnostics.snapshot().interruptions.last!.reason, 'superseded');
  player.handleEvent({ action: 'chunk', owner: 'director', utteranceId: 'new', seq: 0, data: audioChunk(1000, 240) });
  player.handleEvent({ action: 'end', owner: 'director', utteranceId: 'new', chunkCount: 1 });
  assert.equal(player.stats().played, 2);
  assert.equal(player.stats().activeUtteranceId, null);
});

test('music ducks during live speech and recovers after hold and release', () => {
  const plan = createChannelMixPlan({
    music: { gain: 0.8 },
    voice: { gain: 1 },
    ducking: { enabled: true, depth: 0.25, thresholdDb: -35, attackMs: 80, holdMs: 250, releaseMs: 650 },
  });
  const startDuck = plan.updateDuckEnvelope(0.5, 0);
  assert.equal(startDuck.speech, true);
  const duckedGain = plan.updateDuckEnvelope(0.5, 80);
  assert.equal(duckedGain.amount, 1);
  assert.ok(Math.abs(plan.effectiveGains().music - 0.2) < 1e-6, 'music ducks to the configured depth');
  plan.updateDuckEnvelope(0, 200);
  const hold = plan.updateDuckEnvelope(0, 400);
  assert.equal(hold.amount, 1, 'hold keeps the bed ducked briefly after speech stops');
  plan.updateDuckEnvelope(0, 700);
  const released = plan.updateDuckEnvelope(0, 1100);
  assert.equal(released.amount, 0);
  assert.ok(Math.abs(plan.effectiveGains().music - 0.8) < 1e-6, 'music recovers to its original gain');
});

test('Voice Lab diagnostics expose production transport, playback and delegation with redaction', () => {
  const diagnostics = createAudioDiagnostics({ now: () => 1000 });
  diagnostics.recordChunkArrival({ at: 1000, seq: 0, bytes: 4800, utteranceId: 'u-1' });
  diagnostics.recordChunkArrival({ at: 1010, seq: 1, bytes: 4800, utteranceId: 'u-1' });
  diagnostics.recordDroppedChunk();
  diagnostics.recordPlaybackStarted({ at: 1000, utteranceId: 'u-1' });
  diagnostics.recordPlaybackEnded({ at: 2500, utteranceId: 'u-1' });
  diagnostics.updatePlayback({
    transport: 'server-relayed-pcm-sse',
    owner: 'director',
    utteranceId: 'u-1',
    receivedMs: 200,
    playedMs: 200,
    queuedMs: 0,
    responseCompletedAt: 1100,
    playbackCompletedAt: 2500,
    responseToPlaybackMs: 1400,
    cancellationReason: '',
    playbackCompleted: true,
  });
  diagnostics.updateDelegation({ requests: 2, results: 1, failures: 1, lastTarget: 'responses', lastDelegationId: 'dlg_1' });
  const report = buildVoiceLabReport({
    generatedAt: 1000,
    snapshot: diagnostics.snapshot(),
    productionDiagnostics: {
      transport: 'server-relayed-pcm-sse',
      playbackOwner: 'director',
      remoteMediaTrack: { available: false, state: 'not-present' },
      engineSource: 'production',
      authorization: 'Bearer secret-token',
      apiKey: 'sk-secret',
      delegation: { requests: 2, results: 1, failures: 1, lastTarget: 'responses', recent: [{ tool: 'read_show_state', ok: true }] },
    },
    engineSource: 'production',
    capabilities: { contextState: 'running', contextSampleRate: 48000 },
    activeTest: null,
  });
  assert.equal(report.measurements.transport.active.value, 'server-relayed-pcm-sse');
  assert.equal(report.measurements.transport.playbackOwner.value, 'director');
  assert.equal(report.measurements.transport.engineSource.value, 'production');
  assert.match(String(report.measurements.transport.remoteMediaTrack.value), /not present/);
  assert.equal(report.measurements.playback.receivedMs.value, 200);
  assert.equal(report.measurements.playback.playedMs.value, 200);
  assert.equal(report.measurements.playback.responseToPlaybackMs.value, 1400);
  assert.equal(report.measurements.playback.chunksDropped.value, 1);
  assert.equal(report.measurements.delegation.requests.value, 2);
  assert.equal(report.measurements.delegation.results.value, 1);
  assert.equal(report.measurements.delegation.failures.value, 1);
  assert.doesNotMatch(JSON.stringify(report), /secret-token|sk-secret/);
});


test('Voice Lab selects the real production player engine and exposes transport and delegation diagnostics', async () => {
  const clock = makeClock();
  const worklet = await makeWorkletPlayer(clock);
  try {
    const { player, posted, diagnostics, emitStats } = worklet;
    player.setAllowed(true);
    const chunk = audioChunk(1200, 1200);
    player.handleEvent({ action: 'start', owner: 'director', utteranceId: 'prod-diag', sessionGeneration: 1, format: 'audio/pcm', rate: 24000, chunkCount: 12 });
    for (let seq = 0; seq < 12; seq += 1) {
      player.handleEvent({ action: 'chunk', owner: 'director', utteranceId: 'prod-diag', seq, data: chunk });
    }
    player.handleEvent({ action: 'end', owner: 'director', utteranceId: 'prod-diag', chunkCount: 12, transcript: 'Diagnostics.' });
    for (let step = 0; step < 100; step += 1) {
      clock.advance(50);
      if (posted.some((message) => message.type === 'finish')) break;
    }
    emitStats({
      state: 'playing',
      inputSampleRate: 24000,
      contextSampleRate: 48000,
      occupancyFrames: 4800,
      occupancyMs: 100,
      prebufferMs: 120,
      underrunEvents: 0,
      underrunFrames: 0,
      overrunEvents: 0,
      overrunFrames: 0,
      chunksReceived: 12,
      framesReceived: 12 * 1200,
      consumedInputFrames: 2400,
      outputFramesSinceStart: 4800,
      peak: 0.4,
      rms: 0.2,
      waveform: [0.1],
    });

    const listeners = new Map<string, Array<(event?: any) => void>>();
    const makeElement = (tag = 'div', id = '') => {
      const element: any = {
        id,
        tagName: tag.toUpperCase(),
        style: {},
        dataset: {},
        textContent: '',
        hidden: false,
        disabled: false,
        checked: false,
        value: '',
        width: 640,
        height: 140,
        attributes: {},
        addEventListener(type: string, fn: (event?: any) => void) {
          const key = `${id}:${type}`;
          const list = listeners.get(key) ?? [];
          list.push(fn);
          listeners.set(key, list);
        },
        setAttribute(key: string, value: unknown) { element.attributes[key] = String(value); },
        getAttribute(key: string) { return element.attributes[key] ?? null; },
        appendChild() {},
        click() {},
        getContext() {
          return { fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', fillRect() {}, beginPath() {}, arc() {}, fill() {}, stroke() {}, moveTo() {}, lineTo() {}, fillText() {} };
        },
      };
      return element;
    };
    const byId = new Map<string, any>();
    for (const id of ['voice-lab-root']) byId.set(id, makeElement('div', id));
    const metricValues = new Map<string, any>();
    const metricRows = new Map<string, any>();
    const root: any = {
      hidden: false,
      querySelector(selector: string) {
        const match = /data-voice-lab-metric="([^"]+)"/.exec(selector);
        if (!match) return null;
        const name = match[1]!;
        if (selector.includes('.voice-lab-value')) {
          if (!metricValues.has(name)) metricValues.set(name, makeElement('span', `metric-${name}`));
          return metricValues.get(name);
        }
        if (!metricRows.has(name)) metricRows.set(name, makeElement('div', `row-${name}`));
        return metricRows.get(name);
      },
    };
    byId.set('voice-lab-root', root);
    const document = {
      getElementById: (id: string) => (byId.has(id) ? byId.get(id) : (() => { const el = makeElement('div', id); byId.set(id, el); return el; })()),
      querySelector: () => null,
      createElement: (tag: string) => makeElement(tag),
    };
    const controller = mountVoiceLab({
      root,
      document,
      diagnostics,
      liveSpeechPlayer: player,
      getProductionDiagnostics: () => ({
        transport: 'server-relayed-pcm-sse',
        playbackOwner: 'director',
        remoteMediaTrack: { available: false, state: 'not-present' },
        delegation: { requests: 3, results: 2, failures: 1, lastTarget: 'responses', lastDelegationId: 'dlg_9' },
      }),
      appVersion: '0.13.1',
    })!;
    try {
    controller.updateUi();
    assert.equal(controller.snapshot().engineSource, 'production');
    assert.equal(controller.snapshot().production.transport, 'server-relayed-pcm-sse');
    assert.equal(metricValues.get('engine-source')?.textContent, 'production');
    assert.equal(metricValues.get('transport')?.textContent, 'server-relayed-pcm-sse');
    assert.equal(metricValues.get('playback-owner')?.textContent, 'director');
    assert.equal(metricValues.get('delegation-requests')?.textContent, '3');
    assert.equal(metricValues.get('delegation-results')?.textContent, '2');
    assert.equal(metricValues.get('delegation-failures')?.textContent, '1');
    assert.match(String(metricValues.get('audio-received')?.textContent), /ms/);
    const report = controller.exportReport();
    assert.equal(report.measurements.transport.engineSource.value, 'production');
    assert.equal(report.measurements.playback.receivedMs.value, 600);
    assert.equal(report.measurements.delegation.requests.value, 3);
    assert.equal(report.measurements.delegation.results.value, 2);
    assert.equal(report.measurements.delegation.failures.value, 1);
    } finally {
      controller.dispose();
    }
  } finally {
    worklet.restore();
  }
});
