// Deterministic offline coverage for Mission 028 full-duplex conversation.
// No provider call, network request or real microphone is used: sockets,
// browser media APIs, fetch and clocks are injected fixtures.

import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createBus, type StageEvent } from '../server/events.ts';
import { createLiveCanvas, type LiveSafety } from '../server/live-visual.ts';
import { createProductionConversation } from '../server/production-conversation.ts';
import { createProductionCanvasMemory } from '../server/production-canvas-memory.ts';
import { handleProductionConversationRoute } from '../server/production-conversation-http.ts';
import { createShowControl, createShowToolRegistry, type ShowToolDeps } from '../server/show-tools.ts';
import { initialStage, transition, type Deck, type StageState } from '../server/stage.ts';
import { settingsFromEnv } from '../server/config.ts';
import { createStage } from '../server/stage-http.ts';
import { createProductionRuntime, deckFromProduction } from '../server/production-runtime.ts';
import { preflightProduction } from '../server/production.ts';
import { readFile } from 'node:fs/promises';
import type { GptLiveSessionOptions, LiveSocketLike } from '../server/gpt-live-session.ts';
import { createVisualMemoryServiceFromEnv } from '../server/visual-memory.ts';
import {
  analyzeInputLevels,
  createAudioInputTracker,
  createVoiceActivityDetector,
  decodePcm16Base64,
  normalizeMicrophoneStartConfig,
  PCM_INPUT_SAMPLE_RATE,
} from '../server/audio-input.ts';
import {
  classifyMicrophoneError,
  computeInputLevels,
  createInputVad,
  createMicrophoneCapture,
  encodePcm16Base64,
  microphoneConstraints,
  resampleToInputRate,
} from '../client/microphone-capture.js';
import { buildVoiceLabReport } from '../client/voice-lab.js';
import { createAudioDiagnostics } from '../client/audio-diagnostics.js';

const deck: Deck = {
  slides: [
    { sceneId: 'opening', title: 'Opening', body: 'Welcome to the opening.', notes: 'SECRET OPENING NOTE' },
    { sceneId: 'problem', title: 'Problem', body: 'The problem body.', notes: 'SECRET PROBLEM NOTE' },
  ],
};

const RECT_OP = { op: 'add', element: { id: 'full-duplex-box', kind: 'rect', x: 40, y: 40, w: 120, h: 80, fill: 'accent' } };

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
  sessionStarted(id = 'full-duplex-session'): void {
    this.message({
      type: 'session.started',
      session: { id, model: 'gpt-live-1.2', delegation: { type: 'responses' } },
    });
  }
}

const settle = (ms = 4) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
async function waitFor(predicate: () => boolean, label = 'condition', timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await settle(2);
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

function nestedEvent(inner: Record<string, unknown>, delegationId = `dlg_fd_${Math.random().toString(16).slice(2)}`): Record<string, unknown> {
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
    item: { type: 'function_call', id: `fc_${callId}`, call_id: callId, name, arguments: JSON.stringify(args) },
  });
}
function pcmChunk(amplitude = 1200, ms = 100): string {
  const samples = Math.round((PCM_INPUT_SAMPLE_RATE * ms) / 1000);
  const buffer = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) buffer.writeInt16LE(amplitude, index * 2);
  return buffer.toString('base64');
}
function silentChunk(ms = 100): string {
  return Buffer.alloc(Math.round((PCM_INPUT_SAMPLE_RATE * ms) / 1000) * 2).toString('base64');
}

function subscriptions(bus: ReturnType<typeof createBus>) {
  const director: StageEvent[] = [];
  const stage: StageEvent[] = [];
  const all: StageEvent[] = [];
  const makeRes = (bucket: StageEvent[], collector?: StageEvent[]) => ({
    writeHead() { return this; },
    write(chunk: string) {
      for (const line of String(chunk).split('\n')) {
        if (!line.startsWith('data: ')) continue;
        try {
          const event = JSON.parse(line.slice(6)) as StageEvent;
          bucket.push(event);
          collector?.push(event);
        } catch {
          // ignore
        }
      }
      return true;
    },
    end() {},
    on() {},
  }) as unknown as ServerResponse;
  bus.subscribe(makeRes(director, all), { privileged: true, role: 'director' });
  bus.subscribe(makeRes(stage, all), { privileged: false, role: 'stage' });
  return { director, stage, all };
}

function setup(options: {
  maxSessionSeconds?: number;
  owner?: 'off' | 'director' | 'stage';
  production?: ShowToolDeps['production'];
  briefing?: string;
  noteDisclosure?: 'off' | 'current';
  deck?: Deck;
  state?: StageState;
} = {}) {
  let state: StageState = options.state ?? initialStage(options.deck ?? deck);
  let clock = 1_000_000;
  const now = () => clock;
  const bus = createBus();
  const subs = subscriptions(bus);
  const safety: LiveSafety = { stopped: false, muted: false, mode: 'discuss' };
  const liveSafety = () => ({ ...safety });
  const liveCanvas = createLiveCanvas({
    initialScope: { productionId: 'freedom-to-chat', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 },
  });
  liveCanvas.syncSafety(safety);
  liveCanvas.setAuthoring(true);
  const showControl = createShowControl(true);
  const registry = createShowToolRegistry();
  let generation = 1;
  const sockets: FakeSocket[] = [];
  let deps!: ShowToolDeps;
  const conversation = createProductionConversation({
    apiKey: 'sk-offline-test',
    registry,
    showControl,
    bus,
    liveSafety,
    maxSessionSeconds: options.maxSessionSeconds ?? 120,
    now,
    resolveContext: () => {
      deps = {
        deck: options.deck ?? deck,
        state,
        enabled: showControl.enabled(),
        visuals: [],
        liveCanvas,
        liveSafety: liveSafety(),
        production: options.production ?? { id: 'freedom-to-chat', revision: 1, title: 'Freedom to Chat: The Open Mind', sceneCount: 2 },
        briefing: options.briefing ?? 'Use read_show_state and authorised stage tools. Never claim visual perception.',
        noteDisclosure: options.noteDisclosure ?? 'off',
        apply: (command) => {
          const result = transition(state, options.deck ?? deck, command);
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
    onGrantRevoked: (reason) => liveCanvas.invalidateLiveSketch(reason),
    gptLive: {
      createSocket: (url, init) => {
        const socket = new FakeSocket(url, init);
        sockets.push(socket);
        return socket;
      },
      silentFrameCount: 0,
      speakQuietMs: 10,
      voiceOutputQuietMs: 25,
      connectTimeoutMs: 1000,
      messageTimeoutMs: 1000,
      audioTimeoutMs: 300,
      terminateTimeoutMs: 500,
    } as Partial<GptLiveSessionOptions>,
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
    state: () => state,
    setState: (next: StageState) => { state = next; },
    deps: () => deps,
    clock,
    advance: (ms: number) => { clock += ms; },
    setClock: (value: number) => { clock = value; },
  };
}

async function connect(ctx: ReturnType<typeof setup>, index = 0): Promise<FakeSocket> {
  const promise = ctx.conversation.connect();
  await waitFor(() => ctx.sockets.length > index, 'socket');
  const socket = ctx.sockets[index]!;
  socket.open();
  await waitFor(() => socket.sent.some((payload) => payload.type === 'session.start'), 'session.start');
  socket.sessionStarted(`sess-${index}`);
  const result = await promise;
  assert.equal(result.ok, true);
  return socket;
}

function functionOutputs(socket: FakeSocket): any[] {
  return socket.sent
    .filter((payload) => payload.type === 'response.item.create' && (payload.item as any)?.type === 'function_call_output')
    .map((payload) => JSON.parse(String((payload.item as any).output)));
}

// --- pure audio input plumbing ---------------------------------------------

test('PCM input decoding, levels, packet timing, duplicate rejection, VAD and config validation are deterministic', () => {
  assert.equal(decodePcm16Base64('').ok, false);
  assert.equal(decodePcm16Base64('not-base64!').ok, false);
  assert.equal(decodePcm16Base64(Buffer.alloc(3).toString('base64')).ok, false);
  const decoded = decodePcm16Base64(pcmChunk(1200, 50));
  assert.equal(decoded.ok, true);
  if (!decoded.ok) return;
  assert.equal(decoded.bytes, 2400);
  assert.equal(decoded.samples.length, 1200);
  const levels = analyzeInputLevels(decoded.samples);
  assert.equal(Math.round(levels.peak * 1000) / 1000, 0.037);
  assert.equal(levels.rms > 0, true);
  assert.equal(levels.clipped, false);
  const clipped = analyzeInputLevels(new Float32Array(4).fill(1));
  assert.equal(clipped.clipped, true);
  assert.equal(clipped.clippedSamples, 4);

  const detector = createVoiceActivityDetector({ now: () => 0 });
  const start = detector.process({ rms: 0.05, durationMs: 100, at: 0 });
  assert.equal(start.speechStart, true);
  assert.equal(start.speech, true);
  const sustain = detector.process({ rms: 0.05, durationMs: 100, at: 100 });
  assert.equal(sustain.speechStart, false);
  assert.equal(sustain.speech, true);
  const quiet = detector.process({ rms: 0, durationMs: 100, at: 200 });
  assert.equal(quiet.speechEnd, false);
  const end = detector.process({ rms: 0, durationMs: 400, at: 700 });
  assert.equal(end.speechEnd, true);
  assert.equal(detector.stats().speechStarts, 1);
  assert.equal(detector.stats().speechEnds, 1);

  const tracker = createAudioInputTracker({ now: () => 0, detector });
  tracker.reset();
  const first = tracker.recordChunk({ at: 1000, seq: 0, bytes: 4800, durationMs: 100, level: levels });
  assert.equal(first.ok, true);
  const second = tracker.recordChunk({ at: 1080, seq: 1, bytes: 4800, durationMs: 100, level: levels });
  assert.equal(second.ok, true);
  assert.equal(second.intervalMs, 80);
  const duplicate = tracker.recordChunk({ at: 1100, seq: 1, bytes: 4800, durationMs: 100, level: levels });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.duplicate, true);
  const gap = tracker.recordChunk({ at: 1200, seq: 4, bytes: 4800, durationMs: 100, level: levels });
  assert.equal(gap.ok, true);
  const snap = tracker.snapshot();
  assert.equal(snap.chunks, 3);
  assert.equal(snap.duplicateChunks, 1);
  assert.equal(snap.droppedChunks, 2);
  assert.equal(Math.round(Number(snap.intervalMs.average)), 100);
  assert.equal(snap.peak > 0, true);
  assert.equal(snap.clippingChunks, 0);

  const normalized = normalizeMicrophoneStartConfig({
    mode: 'push-to-talk',
    gain: 99,
    echoCancellation: false,
    noiseSuppression: true,
    autoGainControl: false,
    deviceSelected: true,
    deviceLabel: 'USB\u0000Mic',
    permission: 'granted',
    browserSampleRate: 48000,
    sampleRate: 16000,
    channels: 2,
  });
  assert.equal(normalized.ok, true);
  if (normalized.ok) {
    assert.equal(normalized.config.gain, 2);
    assert.equal(normalized.config.sampleRate, 24000);
    assert.equal(normalized.config.channels, 1);
    assert.equal(normalized.config.mode, 'push-to-talk');
    assert.equal(normalized.config.echoCancellation, false);
    assert.equal(normalized.config.autoGainControl, false);
    assert.equal(normalized.config.deviceLabel, 'USB Mic');
    assert.equal(normalized.config.permission, 'granted');
    assert.equal(normalized.config.browserSampleRate, 48000);
  }
  assert.equal(normalizeMicrophoneStartConfig('nope').ok, false);
});

// --- browser microphone capture --------------------------------------------

test('microphone capture handles constraints, permission denial, device selection, VAD, packet timing and disconnection', async () => {
  assert.equal(classifyMicrophoneError({ name: 'NotAllowedError' }).code, 'denied');
  assert.equal(classifyMicrophoneError({ name: 'NotFoundError' }).code, 'not-found');
  assert.equal(classifyMicrophoneError({ name: 'NotReadableError' }).code, 'busy');
  assert.equal(classifyMicrophoneError({ name: 'OverconstrainedError' }).code, 'overconstrained');
  const constraints = microphoneConstraints({ deviceId: 'mic-usb' });
  assert.deepEqual(constraints.audio.deviceId, { exact: 'mic-usb' });
  assert.equal(constraints.audio.echoCancellation, true);
  assert.equal(constraints.audio.noiseSuppression, true);
  assert.equal(constraints.audio.autoGainControl, true);
  assert.equal(constraints.audio.channelCount.ideal, 1);
  assert.equal(constraints.audio.sampleRate.ideal, 24000);

  const vad = createInputVad({ now: () => 0 });
  assert.equal(vad.process({ rms: 0.05, durationMs: 40, at: 0 }).speechStart, true);
  assert.equal(vad.process({ rms: 0, durationMs: 100, at: 100 }).speechEnd, false);
  assert.equal(vad.process({ rms: 0, durationMs: 400, at: 500 }).speechEnd, true);
  assert.equal(encodePcm16Base64(new Float32Array([0, 1, -1]), 1).length > 0, true);
  assert.equal(computeInputLevels(new Float32Array([1, -1])).clipping, true);
  const resampled = resampleToInputRate(new Float32Array(4800).fill(0.5), 48000);
  assert.equal(resampled.length, 2400);
  assert.equal(Number.isFinite(resampled[0]), true);

  const makeTrack = () => {
    const handlers = new Map<string, Array<() => void>>();
    const track: any = {
      label: 'USB Microphone',
      stopped: false,
      getSettings: () => ({
        deviceId: 'mic-usb',
        sampleRate: 48000,
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      }),
      addEventListener(type: string, fn: () => void) {
        handlers.set(type, [...(handlers.get(type) ?? []), fn]);
      },
      removeEventListener(type: string, fn: () => void) {
        handlers.set(type, (handlers.get(type) ?? []).filter((entry) => entry !== fn));
      },
      emitEnded() {
        for (const fn of handlers.get('ended') ?? []) fn();
      },
      stop() { track.stopped = true; },
    };
    return track;
  };

  const makeBrowser = (options: { deny?: boolean; devices?: Array<{ deviceId: string; label: string }> } = {}) => {
    const track = makeTrack();
    const stream = {
      getAudioTracks: () => [track],
      getTracks: () => [track],
    };
    const mediaHandlers = new Map<string, Array<() => void>>();
    let currentDevices = options.devices ?? [{ deviceId: 'mic-usb', label: 'USB Microphone' }];
    const gumCalls: any[] = [];
    const mediaDevices: any = {
      getUserMedia: async (requested: any) => {
        gumCalls.push(requested);
        if (options.deny && gumCalls.length === 1) {
          const error = new Error('Permission denied');
          error.name = 'NotAllowedError';
          throw error;
        }
        return stream;
      },
      enumerateDevices: async () => currentDevices.map((device) => ({ ...device, kind: 'audioinput', groupId: 'g1' })),
      addEventListener: (type: string, fn: () => void) => {
        mediaHandlers.set(type, [...(mediaHandlers.get(type) ?? []), fn]);
      },
      removeEventListener: (type: string, fn: () => void) => {
        mediaHandlers.set(type, (mediaHandlers.get(type) ?? []).filter((entry) => entry !== fn));
      },
    };
    const modules: string[] = [];
    class FakeAudioContext {
      state = 'running';
      sampleRate = 48000;
      destination = {};
      resumed = 0;
      closed = false;
      audioWorklet = { addModule: async (url: string) => { modules.push(url); } };
      async resume() { this.resumed += 1; }
      createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
      createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} }; }
      async close() { this.closed = true; }
    }
    class FakeAudioWorkletNode {
      static last: any = null;
      port = { onmessage: null as any, postMessage() {} };
      connect() {}
      disconnect() {}
      constructor() { FakeAudioWorkletNode.last = this; }
    }
    return {
      nav: { mediaDevices, permissions: { query: async () => ({ state: 'prompt' }) } },
      AudioContext: FakeAudioContext,
      AudioWorkletNode: FakeAudioWorkletNode,
      track,
      gumCalls,
      modules,
      node: () => FakeAudioWorkletNode.last,
      setDevices: (devices: Array<{ deviceId: string; label: string }>) => { currentDevices = devices; },
      emitDeviceChange: () => {
        for (const fn of mediaHandlers.get('devicechange') ?? []) fn();
      },
    };
  };

  // Permission denied is reported honestly and never opens a stream.
  const denied = makeBrowser({ deny: true });
  let deniedState: any = null;
  const deniedCapture = createMicrophoneCapture({
    navigator: denied.nav,
    AudioContext: denied.AudioContext,
    AudioWorkletNode: denied.AudioWorkletNode,
    secureContext: true,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }),
    onState: (state: any) => { deniedState = state; },
  });
  const deniedResult = await deniedCapture.enable({});
  assert.equal(deniedResult.ok, false);
  assert.equal(deniedResult.code, 'denied');
  assert.equal(deniedCapture.snapshot().permission, 'denied');
  assert.equal(deniedCapture.snapshot().active, false);
  assert.equal(deniedState?.permission, 'denied');

  // Granted permission selects the device, captures PCM packets, detects VAD and reports timing.
  const browser = makeBrowser();
  const packets: any[] = [];
  const levels: any[] = [];
  const vadEvents: any[] = [];
  let stateChanges = 0;
  const capture = createMicrophoneCapture({
    navigator: browser.nav,
    AudioContext: browser.AudioContext,
    AudioWorkletNode: browser.AudioWorkletNode,
    secureContext: true,
    packetMs: 80,
    now: () => Date.now(),
    fetchImpl: async (url: string, init: any) => {
      const body = JSON.parse(String(init.body));
      packets.push({ url, body });
      return { ok: true, status: 200, json: async () => ({ ok: true, speech: true }) };
    },
    onState: () => { stateChanges += 1; },
    onLevels: (entry: any) => levels.push(entry),
    onVad: (entry: any) => vadEvents.push(entry),
  });
  const granted = await capture.enable({ deviceId: 'mic-usb', mode: 'hands-free', gain: 1.5 });
  assert.equal(granted.ok, true);
  assert.equal(granted.mode, 'worklet');
  assert.equal(browser.modules.includes('/pcm-capture.worklet.js'), true);
  assert.deepEqual(browser.gumCalls[0].audio.deviceId, { exact: 'mic-usb' });
  assert.equal(capture.snapshot().permission, 'granted');
  assert.equal(capture.snapshot().echoCancellation, true);
  assert.equal(capture.snapshot().noiseSuppression, true);
  assert.equal(capture.snapshot().autoGainControl, true);
  assert.equal(capture.snapshot().trackSampleRate, 48000);
  assert.equal(capture.snapshot().channelCount, 1);
  const duplicate = await capture.enable({});
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.code, 'duplicate');
  const captureId = 'mic_capture_1';
  assert.equal(capture.beginStreaming(captureId), true);
  assert.equal(capture.snapshot().transmitting, true);

  // Feed loud frames to trigger VAD and packetisation. The fake context rate is 48 kHz.
  const loudFrame = new Float32Array(1920).fill(0.1); // 40 ms at 48 kHz -> 20 ms at 24 kHz after resampling
  const node = browser.node();
  for (let index = 0; index < 6; index += 1) {
    node.port.onmessage({ data: { type: 'frame', samples: loudFrame, sampleRate: 48000 } });
  }
  await waitFor(() => packets.length >= 1, 'microphone packet send');
  assert.equal(packets[0].url, '/api/live-canvas/conversation/audio-input');
  assert.equal(packets[0].body.captureId, captureId);
  assert.equal(packets[0].body.sampleRate, 24000);
  assert.equal(packets[0].body.channels, 1);
  assert.equal(packets[0].body.seq, 0);
  assert.equal(typeof packets[0].body.chunk, 'string');
  assert.equal(vadEvents.some((entry) => entry.speechStart), true);
  assert.equal(levels.length > 0, true);
  assert.equal(capture.snapshot().rms > 0, true);
  assert.equal(capture.snapshot().peak > 0, true);
  assert.equal(stateChanges > 0, true);

  // Muting stops transmission immediately; push-to-talk also gates transmission.
  capture.setMuted(true);
  assert.equal(capture.snapshot().transmitting, false);
  capture.setMuted(false);
  capture.setMode('push-to-talk');
  assert.equal(capture.snapshot().mode, 'push-to-talk');
  assert.equal(capture.snapshot().transmitting, false);
  capture.setPushToTalk(true);
  assert.equal(capture.snapshot().transmitting, true);
  for (let index = 0; index < 4; index += 1) node.port.onmessage({ data: { type: 'frame', samples: loudFrame, sampleRate: 48000 } });
  await waitFor(() => packets.length >= 2, 'second microphone packet');

  // Device disconnection stops capture and releases the media track. It must not restart.
  browser.setDevices([]);
  browser.emitDeviceChange();
  await waitFor(() => capture.snapshot().active === false, 'device disconnect stop');
  assert.equal(capture.snapshot().stoppedReason, 'device-disconnected');
  assert.equal(browser.track.stopped, true);
  const packetsAfterStop = packets.length;
  node.port.onmessage({ data: { type: 'frame', samples: loudFrame, sampleRate: 48000 } });
  await settle(15);
  assert.equal(packets.length, packetsAfterStop, 'stopped capture sends no further packets');
  assert.equal(capture.snapshot().active, false);
  capture.dispose();
});

// --- production conversation full duplex -----------------------------------

test('production microphone lifecycle requires explicit activation, prevents duplicates, meters input and respects mute/Push-to-talk config', async () => {
  const ctx = setup({ maxSessionSeconds: 120 });
  const beforeConnect = ctx.conversation.startMicrophone({});
  assert.equal(beforeConnect.ok, false);
  assert.equal(beforeConnect.code, 'session.not_connected');
  const socket = await connect(ctx);
  assert.equal(ctx.conversation.state().session.remainingSeconds, 120);
  assert.equal(ctx.conversation.state().microphone.active, false);

  const blocked = ctx.conversation.startMicrophone({ mode: 'hands-free' });
  assert.equal(blocked.ok, true);
  assert.ok(blocked.captureId);
  const duplicate = ctx.conversation.startMicrophone({});
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.code, 'microphone.duplicate');

  const captureId = blocked.captureId!;
  const first = await ctx.conversation.appendAudioInput({ chunk: pcmChunk(1200, 100), seq: 0, captureId, sampleRate: 24000, channels: 1 });
  assert.equal(first.ok, true);
  assert.equal(first.speechStart, true);
  assert.equal(first.bargeIn, false);
  assert.equal(socket.sent.filter((payload) => payload.type === 'session.input_audio.append').length, 1);
  ctx.advance(80);
  const second = await ctx.conversation.appendAudioInput({ chunk: pcmChunk(1200, 100), seq: 1, captureId, sampleRate: 24000, channels: 1 });
  assert.equal(second.ok, true);
  const duplicateChunk = await ctx.conversation.appendAudioInput({ chunk: pcmChunk(1200, 100), seq: 1, captureId });
  assert.equal(duplicateChunk.ok, false);
  assert.equal(duplicateChunk.code, 'audio.duplicate');
  assert.equal(socket.sent.filter((payload) => payload.type === 'session.input_audio.append').length, 2);
  const stale = await ctx.conversation.appendAudioInput({ chunk: pcmChunk(1200, 100), seq: 2, captureId: 'mic_stale' });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'microphone.stale_capture');

  const stateAfter = ctx.conversation.state();
  assert.equal(stateAfter.microphone.active, true);
  assert.equal(stateAfter.microphone.transmitting, true);
  assert.equal(stateAfter.microphone.sampleRate, 24000);
  assert.equal(stateAfter.microphone.channels, 1);
  assert.equal(stateAfter.microphone.transport, 'browser-pcm16-http');
  assert.equal(stateAfter.microphone.constraints.echoCancellation, true);
  assert.equal(stateAfter.live.audioInput.metrics.chunks, 2);
  assert.equal(stateAfter.live.audioInput.metrics.peak > 0, true);
  assert.equal(stateAfter.live.audioInput.metrics.intervalMs.last, 80);
  assert.equal(stateAfter.live.audioInput.vad.speechStarts, 1);
  assert.equal(stateAfter.live.audioInput.vad.active, true);

  const activity = ctx.subs.all.filter((event) => event.type === 'conversation-activity') as Array<Extract<StageEvent, { type: 'conversation-activity' }>>;
  assert.equal(activity.length > 0, true);
  assert.equal(activity.at(-1)?.payload.listening, true);
  assert.equal(activity.at(-1)?.payload.active, true);

  // Mute blocks transmission server-side and reports muted state.
  const muted = ctx.conversation.setMicrophoneMuted(true);
  assert.equal(muted.ok, true);
  assert.equal(ctx.conversation.state().microphone.transmitting, false);
  const whileMuted = await ctx.conversation.appendAudioInput({ chunk: pcmChunk(1200, 100), seq: 2, captureId });
  assert.equal(whileMuted.ok, false);
  assert.equal(whileMuted.code, 'microphone.muted');
  assert.equal(socket.sent.filter((payload) => payload.type === 'session.input_audio.append').length, 2);
  ctx.conversation.setMicrophoneMuted(false);

  // Stop closes capture; old capture id and chunks are refused; a new start has a fresh id.
  const stopped = ctx.conversation.stopMicrophone('operator');
  assert.equal(stopped.ok, true);
  assert.equal(stopped.state.microphone.active, false);
  assert.equal(stopped.state.microphone.stoppedReason, 'operator');
  const afterStop = await ctx.conversation.appendAudioInput({ chunk: pcmChunk(1200, 100), seq: 3, captureId });
  assert.equal(afterStop.ok, false);
  assert.equal(afterStop.code, 'microphone.inactive');
  const restarted = ctx.conversation.startMicrophone({
    mode: 'push-to-talk',
    gain: 1.5,
    echoCancellation: false,
    noiseSuppression: true,
    autoGainControl: false,
    deviceSelected: true,
    deviceLabel: 'USB Mic',
    permission: 'granted',
    browserSampleRate: 48000,
  });
  assert.equal(restarted.ok, true);
  assert.notEqual(restarted.captureId, captureId);
  const restartedState = ctx.conversation.state();
  assert.equal(restartedState.microphone.mode, 'push-to-talk');
  assert.equal(restartedState.microphone.gain, 1.5);
  assert.equal(restartedState.microphone.constraints.echoCancellation, false);
  assert.equal(restartedState.microphone.constraints.autoGainControl, false);
  assert.equal(restartedState.microphone.deviceLabel, 'USB Mic');
  assert.equal(restartedState.microphone.browserSampleRate, 48000);
  ctx.conversation.stopMicrophone('operator');
  await ctx.conversation.disconnect();
});

test('spoken conversation streams output, delegates production tools with authorised briefing and scene changes, and keeps typed fallback', async () => {
  const ctx = setup({ owner: 'director', noteDisclosure: 'off' });
  const socket = await connect(ctx);
  const started = ctx.conversation.startMicrophone({ mode: 'hands-free' });
  assert.equal(started.ok, true);
  const captureId = started.captureId!;
  let seq = 0;
  const sendAudio = async (amplitude: number) => {
    const result = await ctx.conversation.appendAudioInput({ chunk: pcmChunk(amplitude, 100), seq: seq++, captureId });
    assert.equal(result.ok, true);
    return result;
  };
  const speech = await sendAudio(1200);
  assert.equal(speech.speechStart, true);
  // Natural turn end via hangover after enough silence.
  for (let index = 0; index < 4; index += 1) {
    const silence = await ctx.conversation.appendAudioInput({ chunk: silentChunk(100), seq: seq++, captureId });
    assert.equal(silence.ok, true);
    if (silence.speechEnd) break;
  }
  assert.equal(ctx.conversation.state().voice.thinking, true);

  socket.message({ type: 'session.input_transcript.delta', delta: 'What scene are we on?' });
  socket.message({ type: 'session.input_transcript.done' });
  assert.equal(ctx.conversation.state().live.messages.at(-1)?.content, 'What scene are we on?');

  // Tool delegation during a spoken turn uses the same authoritative show tools.
  socket.message(responseCreated('resp_voice_q'));
  socket.message(functionCall('resp_voice_q', 'call_voice_state', 'read_show_state', {}));
  socket.message(responseCompleted('resp_voice_q'));
  await waitFor(() => functionOutputs(socket).some((entry) => entry.callId === 'call_voice_state'), 'voice read_show_state output');
  const stateOutput = functionOutputs(socket).find((entry) => entry.callId === 'call_voice_state')!;
  assert.equal(stateOutput.ok, true);
  assert.equal(stateOutput.result.sceneId, 'opening');
  assert.equal(stateOutput.result.production.id, 'freedom-to-chat');
  assert.match(String(stateOutput.result.briefing), /Never claim visual perception/);
  assert.equal(stateOutput.result.notes, null);
  assert.equal(stateOutput.result.notesWithheld, true);
  assert.doesNotMatch(JSON.stringify(stateOutput), /SECRET/);
  assert.match(String(stateOutput.result.perception), /structured-state-only/);

  // Scene change via an authorised tool while the microphone remains active.
  socket.message(responseCreated('resp_voice_goto'));
  socket.message(functionCall('resp_voice_goto', 'call_voice_goto', 'request_show_action', { action: 'goto-scene', sceneId: 'problem' }));
  socket.message(responseCompleted('resp_voice_goto'));
  await waitFor(() => functionOutputs(socket).some((entry) => entry.callId === 'call_voice_goto'), 'voice scene change output');
  assert.equal(ctx.state().sceneId, 'problem');
  const gotoOutput = functionOutputs(socket).find((entry) => entry.callId === 'call_voice_goto')!;
  assert.equal(gotoOutput.ok, true);
  assert.equal(ctx.conversation.state().microphone.active, true, 'scene change does not stop the microphone');

  // Provider speaks the answer through session output streams.
  socket.message(responseCreated('resp_voice_answer'));
  socket.message({ type: 'session.output_transcript.delta', delta: 'We are on the Problem scene.' });
  socket.message({ type: 'session.output_audio.delta', delta: pcmChunk(1300, 100) });
  socket.message({ type: 'session.output_audio.done' });
  socket.message({ type: 'session.output_transcript.done' });
  socket.message(responseCompleted('resp_voice_answer'));
  await waitFor(() => {
    const events = ctx.subs.director.filter((event) => event.type === 'live-speech') as Array<Extract<StageEvent, { type: 'live-speech' }>>;
    return events.some((event) => event.payload.action === 'end');
  }, 'voice output end');
  const liveSpeech = ctx.subs.director.filter((event) => event.type === 'live-speech') as Array<Extract<StageEvent, { type: 'live-speech' }>>;
  assert.deepEqual(liveSpeech.map((event) => event.payload.action), ['start', 'chunk', 'end']);
  assert.equal(liveSpeech[0]!.payload.owner, 'director');
  assert.equal((liveSpeech[2]!.payload as any).transcript, 'We are on the Problem scene.');
  assert.equal(ctx.subs.stage.filter((event) => event.type === 'live-speech').length, 0, 'director-owned output never reaches the stage');
  const afterVoice = ctx.conversation.state();
  assert.equal(afterVoice.live.voiceSession.outputActive, false);
  assert.equal(afterVoice.live.voiceSession.lastOutputTranscript, 'We are on the Problem scene.');
  assert.equal(afterVoice.live.voiceSession.outputChunks >= 1, true);
  assert.equal(Number.isFinite(afterVoice.live.voiceSession.inputToOutputLatencyMs), true);
  assert.equal(afterVoice.live.messages.some((entry) => entry.role === 'assistant' && entry.content.includes('Problem scene')), true);
  assert.equal(afterVoice.live.delegations.requests >= 2, true);
  assert.equal(afterVoice.live.delegations.results >= 2, true);
  assert.equal(afterVoice.live.delegations.failures, 0);

  // Asking for state after the scene change reports the new active scene.
  socket.message(responseCreated('resp_voice_q2'));
  socket.message(functionCall('resp_voice_q2', 'call_voice_state_2', 'read_show_state', {}));
  socket.message(responseCompleted('resp_voice_q2'));
  await waitFor(() => functionOutputs(socket).some((entry) => entry.callId === 'call_voice_state_2'), 'post-change read_show_state');
  const changed = functionOutputs(socket).find((entry) => entry.callId === 'call_voice_state_2')!;
  assert.equal(changed.result.sceneId, 'problem');
  assert.equal(changed.result.title, 'Problem');

  // Typed conversation remains compatible even after microphone capture.
  ctx.conversation.stopMicrophone('operator');
  const typedPromise = ctx.conversation.message({ message: 'Summarise this scene.', speak: false });
  await waitFor(() => socket.sent.filter((payload) => payload.type === 'response.create').length >= 4, 'typed response.create');
  socket.message(responseCreated('resp_typed_compat'));
  socket.message(nestedEvent({ type: 'response.output_text.done', response_id: 'resp_typed_compat', text: 'The problem scene is active.' }));
  socket.message(responseCompleted('resp_typed_compat'));
  const typed = await typedPromise;
  assert.equal(typed.ok, true);
  assert.equal(typed.reply, 'The problem scene is active.');
  assert.equal(ctx.conversation.state().live.messages.some((entry) => entry.content === 'Summarise this scene.'), true);
  await ctx.conversation.disconnect();
});

test('barge-in cancels active output immediately, fences stale chunks and reflects interruption diagnostics', async () => {
  const ctx = setup({ owner: 'director' });
  const socket = await connect(ctx);
  const started = ctx.conversation.startMicrophone({ mode: 'hands-free' });
  assert.equal(started.ok, true);
  const captureId = started.captureId!;
  let seq = 0;
  const send = (amplitude: number, ms = 100) => ctx.conversation.appendAudioInput({ chunk: amplitude > 0 ? pcmChunk(amplitude, ms) : silentChunk(ms), seq: seq++, captureId });

  await send(1200);
  for (let index = 0; index < 4; index += 1) await send(0);
  const voiceTurn = ctx.conversation.state().voice;
  assert.equal(voiceTurn.thinking, true);

  // Start streaming spoken output.
  socket.message(responseCreated('resp_interrupt_me'));
  socket.message({ type: 'session.output_transcript.delta', delta: 'This answer will be interrupted.' });
  socket.message({ type: 'session.output_audio.delta', delta: pcmChunk(1300, 100) });
  await waitFor(() => ctx.subs.director.some((event) => event.type === 'live-speech' && event.payload.action === 'chunk'), 'voice output chunk');
  assert.equal(ctx.conversation.state().voice.outputActive, true);

  // New operator speech triggers barge-in because the VAD was released between turns.
  const barge = await send(1400);
  assert.equal(barge.ok, true);
  assert.equal(barge.speechStart, true);
  assert.equal(barge.bargeIn, true);
  const speechAfterBarge = ctx.subs.director.filter((event) => event.type === 'live-speech') as Array<Extract<StageEvent, { type: 'live-speech' }>>;
  assert.equal(speechAfterBarge.at(-1)?.payload.action, 'cancel');
  assert.equal((speechAfterBarge.at(-1)?.payload as any).reason, 'barge-in');
  const stateAfterBarge = ctx.conversation.state();
  assert.equal(stateAfterBarge.voice.interruptionCount, 1);
  assert.equal(stateAfterBarge.voice.lastInterruptionReason, 'barge-in');
  assert.equal(stateAfterBarge.microphone.active, true, 'barge-in keeps the microphone open and listening');
  const frameCount = ctx.subs.director.filter((event) => event.type === 'live-speech').length;

  // Late output for the interrupted response is fenced and emits no queued speech.
  socket.message({ type: 'session.output_audio.delta', delta: pcmChunk(1300, 100) });
  socket.message({ type: 'session.output_audio.done' });
  socket.message({ type: 'session.output_transcript.done' });
  await settle(30);
  assert.equal(ctx.subs.director.filter((event) => event.type === 'live-speech').length, frameCount, 'late chunks after barge-in produce no speech frames');

  // A fresh response after barge-in streams normally again.
  socket.message(responseCreated('resp_after_barge'));
  socket.message({ type: 'session.output_transcript.delta', delta: 'Fresh answer.' });
  socket.message({ type: 'session.output_audio.delta', delta: pcmChunk(1300, 100) });
  socket.message({ type: 'session.output_audio.done' });
  socket.message({ type: 'session.output_transcript.done' });
  socket.message(responseCompleted('resp_after_barge'));
  await waitFor(() => {
    const events = ctx.subs.director.filter((event) => event.type === 'live-speech') as Array<Extract<StageEvent, { type: 'live-speech' }>>;
    return events.slice(-3).some((event) => event.payload.action === 'end');
  }, 'fresh output after barge-in');
  const latest = ctx.subs.director.filter((event) => event.type === 'live-speech') as Array<Extract<StageEvent, { type: 'live-speech' }>>;
  assert.equal(latest.at(-1)?.payload.action, 'end');
  assert.equal((latest.at(-1)?.payload as any).transcript, 'Fresh answer.');

  // STOP silences output and stops microphone transmission atomically; clearing never auto-restarts.
  await ctx.conversation.interrupt('operator');
  ctx.safety.stopped = true;
  ctx.safety.muted = true;
  ctx.safety.mode = 'blackout';
  ctx.conversation.onSafetyChange({ ...ctx.safety });
  const stoppedState = ctx.conversation.state();
  assert.equal(stoppedState.microphone.active, false);
  assert.equal(stoppedState.microphone.transmitting, false);
  assert.equal(stoppedState.microphone.stoppedReason, 'safety:stopped');
  const rejected = await ctx.conversation.appendAudioInput({ chunk: pcmChunk(1200, 100), seq: seq++, captureId });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, 'safety');
  ctx.safety.stopped = false;
  ctx.safety.muted = false;
  ctx.safety.mode = 'discuss';
  ctx.conversation.onSafetyChange({ ...ctx.safety });
  assert.equal(ctx.conversation.state().microphone.active, false, 'clearing STOP must not reopen the microphone');
  const afterClear = await ctx.conversation.appendAudioInput({ chunk: pcmChunk(1200, 100), seq: seq++, captureId });
  assert.equal(afterClear.ok, false);
  assert.equal(afterClear.code, 'microphone.inactive');
  await ctx.conversation.disconnect();
});

test('session expiry, disconnect and production change stop microphone capture and never silently restart it', async () => {
  const ctx = setup({ maxSessionSeconds: 120, owner: 'director' });
  await connect(ctx);
  assert.equal(ctx.conversation.state().session.remainingSeconds, 120);
  ctx.advance(61_000);
  assert.equal(ctx.conversation.state().session.remainingSeconds, 59);
  ctx.advance(60_000);
  const expired = ctx.conversation.state().session;
  assert.equal(expired.remainingSeconds, 0);
  assert.equal(expired.expired, true);

  const first = ctx.conversation.startMicrophone({});
  assert.equal(first.ok, true);
  const captureId = first.captureId!;
  assert.equal((await ctx.conversation.appendAudioInput({ chunk: pcmChunk(1200, 100), seq: 0, captureId })).ok, true);

  await ctx.conversation.disconnect();
  assert.equal(ctx.conversation.state().microphone.active, false);
  assert.equal(ctx.conversation.state().microphone.stoppedReason, 'disconnect');
  assert.equal((await ctx.conversation.appendAudioInput({ chunk: pcmChunk(1200, 100), seq: 1, captureId })).ok, false);

  // Reconnect creates a fresh session but does not reopen capture.
  const second = await connect(ctx, 1);
  assert.equal(ctx.conversation.state().microphone.active, false);
  const staleRestart = await ctx.conversation.appendAudioInput({ chunk: pcmChunk(1200, 100), seq: 1, captureId });
  assert.equal(staleRestart.ok, false);
  const explicit = ctx.conversation.startMicrophone({ deviceSelected: true, deviceLabel: 'Desk Mic' });
  assert.equal(explicit.ok, true);
  assert.notEqual(explicit.captureId, captureId);
  assert.equal(ctx.conversation.state().microphone.active, true);
  assert.equal(ctx.conversation.state().live.messages.some((entry) => entry.content.includes('Connected GPT-Live session')), true);
  assert.equal(second.sent.some((payload) => payload.type === 'session.start'), true);

  // Production change disconnects and clears conversation scope/messages; mic must be reopened explicitly.
  const changed = await ctx.conversation.onProductionChange();
  assert.equal(changed.microphone.active, false);
  assert.equal(changed.microphone.stoppedReason, 'production-changed');
  assert.equal(changed.live.messages.length, 0);
  assert.equal(changed.session.scope, null);
  const afterChange = ctx.conversation.startMicrophone({});
  assert.equal(afterChange.ok, false);
  assert.equal(afterChange.code, 'session.not_connected');
  await ctx.conversation.shutdown();
});

test('microphone HTTP routes are director-gated, origin-checked and validate bounded audio chunks', async () => {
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
    mockRequest('/api/live-canvas/conversation/microphone/start', { method: 'POST', remoteAddress: '10.0.0.22', body: '{}' }),
    remote.res,
    deps,
  );
  assert.equal(remoteResult.handled, true);
  assert.equal(remote.result.status, 401);

  const foreign = mockResponse();
  await handleProductionConversationRoute(
    mockRequest('/api/live-canvas/conversation/microphone/start', { method: 'POST', origin: 'https://evil.example', body: '{}' }),
    foreign.res,
    deps,
  );
  assert.equal(foreign.result.status, 403);

  const refusedStart = mockResponse();
  await handleProductionConversationRoute(
    mockRequest('/api/live-canvas/conversation/microphone/start', { method: 'POST', origin: 'http://127.0.0.1:3000', body: '{}' }),
    refusedStart.res,
    deps,
  );
  assert.equal(refusedStart.result.status, 409);
  assert.equal(JSON.parse(refusedStart.result.body).code, 'session.not_connected');

  const socket = await connect(ctx);
  const started = mockResponse();
  await handleProductionConversationRoute(
    mockRequest('/api/live-canvas/conversation/microphone/start', { method: 'POST', origin: 'http://127.0.0.1:3000', body: JSON.stringify({ mode: 'hands-free', echoCancellation: true, deviceLabel: 'Test Mic' }) }),
    started.res,
    deps,
  );
  assert.equal(started.result.status, 200);
  const startedBody = JSON.parse(started.result.body);
  assert.equal(startedBody.ok, true);
  const captureId = startedBody.captureId;

  const invalidChunk = mockResponse();
  await handleProductionConversationRoute(
    mockRequest('/api/live-canvas/conversation/audio-input', { method: 'POST', origin: 'http://127.0.0.1:3000', body: JSON.stringify({ chunk: 'not base64!', seq: 0, captureId }) }),
    invalidChunk.res,
    deps,
  );
  assert.equal(invalidChunk.result.status, 400);
  assert.equal(JSON.parse(invalidChunk.result.body).code, 'audio.invalid');

  const accepted = mockResponse();
  await handleProductionConversationRoute(
    mockRequest('/api/live-canvas/conversation/audio-input', { method: 'POST', origin: 'http://127.0.0.1:3000', body: JSON.stringify({ chunk: pcmChunk(1200, 100), seq: 0, captureId, sampleRate: 24000, channels: 1 }) }),
    accepted.res,
    deps,
  );
  assert.equal(accepted.result.status, 200);
  assert.equal(JSON.parse(accepted.result.body).ok, true);

  const mute = mockResponse();
  await handleProductionConversationRoute(
    mockRequest('/api/live-canvas/conversation/microphone/mute', { method: 'POST', origin: 'http://127.0.0.1:3000', body: JSON.stringify({ muted: true }) }),
    mute.res,
    deps,
  );
  assert.equal(mute.result.status, 200);
  assert.equal(JSON.parse(mute.result.body).muted, true);

  const stop = mockResponse();
  await handleProductionConversationRoute(
    mockRequest('/api/live-canvas/conversation/microphone/stop', { method: 'POST', origin: 'http://127.0.0.1:3000', body: JSON.stringify({ reason: 'operator' }) }),
    stop.res,
    deps,
  );
  assert.equal(stop.result.status, 200);
  assert.equal(JSON.parse(stop.result.body).state.microphone.active, false);
  assert.ok(socket.sent.some((payload) => payload.type === 'session.input_audio.append'));
  await ctx.conversation.disconnect();
});

function mockRequest(url: string, options: { method?: string; remoteAddress?: string; host?: string; origin?: string; body?: string } = {}): IncomingMessage {
  const chunks = options.body !== undefined ? [Buffer.from(options.body)] : [];
  const req = {
    method: options.method ?? 'GET',
    url,
    headers: {
      host: options.host ?? '127.0.0.1:3000',
      ...(options.origin ? { origin: options.origin } : {}),
    },
    socket: { remoteAddress: options.remoteAddress ?? '127.0.0.1' },
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk;
    },
  };
  return req as unknown as IncomingMessage;
}
function mockResponse(): { res: ServerResponse; result: { status: number; body: string } } {
  const result = { status: 0, body: '' };
  const res = {
    writeHead(status: number) { result.status = status; return this; },
    end(chunk?: unknown) { if (chunk !== undefined) result.body += String(chunk); return this; },
  } as unknown as ServerResponse;
  return { res, result };
}

test('Voice Lab reports microphone sample rate, channels, levels, timing, VAD, latency, transport, echo configuration and delegation', () => {
  const diagnostics = createAudioDiagnostics({ now: () => 1000 });
  diagnostics.updateDelegation({ requests: 2, results: 1, failures: 1, lastTarget: 'responses', recent: [{ tool: 'read_show_state', ok: true }] });
  const report = buildVoiceLabReport({
    generatedAt: 1000,
    snapshot: diagnostics.snapshot(),
    productionDiagnostics: {
      transport: 'server-relayed-pcm-sse',
      microphoneTransport: 'browser-pcm16-http',
      playbackOwner: 'director',
      outputOwner: 'director',
      engineSource: 'production',
      conversationStatus: 'connected',
      sessionOwner: 'freedom-to-chat',
      authorization: 'Bearer secret-token',
      apiKey: 'sk-secret',
      microphone: {
        active: true,
        transmitting: true,
        muted: false,
        mode: 'hands-free',
        gain: 1.25,
        sampleRate: 24000,
        channels: 1,
        browserSampleRate: 48000,
        deviceSelected: true,
        deviceLabel: 'USB Mic',
        permission: 'granted',
        transport: 'browser-pcm16-http',
        constraints: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        metrics: {
          chunks: 12,
          bytes: 57600,
          durationMs: 1200,
          peak: 0.42,
          rms: 0.18,
          clippingChunks: 1,
          clippedSamples: 4,
          droppedChunks: 0,
          duplicateChunks: 0,
          intervalMs: { count: 11, last: 80, average: 81.5, min: 75, max: 95, jitter: 4.2 },
        },
        vad: { active: true, speechStarts: 3, speechEnds: 2, lastEvent: 'speech-start', lastEventAt: 900 },
      },
      voice: {
        outputActive: false,
        thinking: false,
        interrupted: true,
        interruptionCount: 2,
        lastInterruptionReason: 'barge-in',
        inputToOutputLatencyMs: 420,
      },
      session: { remainingSeconds: 42, expired: false, scope: { productionId: 'freedom-to-chat', productionRevision: 1 } },
      delegation: { requests: 2, results: 1, failures: 1, lastTarget: 'responses', recent: [{ tool: 'read_show_state', ok: true }] },
    },
    engineSource: 'production',
  });
  const mic = report.measurements.microphone;
  assert.equal(mic.sampleRate.value, 24000);
  assert.equal(mic.channels.value, 1);
  assert.equal(mic.peak.value, 0.42);
  assert.equal(mic.rms.value, 0.18);
  assert.equal(mic.clipping.value, true);
  assert.equal(mic.packetTiming.averageIntervalMs.value, 81.5);
  assert.equal(mic.packetTiming.jitterMs.value, 4.2);
  assert.equal(mic.vad.speechStarts.value, 3);
  assert.equal(mic.interruptions.count.value, 2);
  assert.equal(mic.interruptions.lastReason.value, 'barge-in');
  assert.equal(mic.config.echoCancellation.value, true);
  assert.equal(mic.config.noiseSuppression.value, true);
  assert.equal(mic.config.autoGainControl.value, true);
  assert.equal(report.measurements.transport.microphoneTransport.value, 'browser-pcm16-http');
  assert.equal(report.measurements.transport.microphoneState.value, 'transmitting');
  assert.equal(report.measurements.transport.microphoneOwner.value, 'freedom-to-chat');
  assert.equal(report.measurements.latency.inputToOutputMs.value, 420);
  assert.equal(report.measurements.conversation.sessionRemainingSeconds.value, 42);
  assert.equal(report.measurements.delegation.failures.value, 1);
  assert.doesNotMatch(JSON.stringify(report), /secret-token|sk-secret/);
});

test('Freedom to Chat cartridge supports unscripted spoken exploration, authorised scene changes and live canvas interaction', async () => {
  const cartridgePath = resolve('examples/productions/freedom-to-chat/production.json');
  const manifest = JSON.parse(await readFile(cartridgePath, 'utf8'));
  const preflight = await preflightProduction(manifest, resolve('examples/productions/freedom-to-chat'), { exists: async () => true });
  assert.equal(preflight.ok, true);
  assert.equal(preflight.production?.title, 'Freedom to Chat: The Open Mind');
  const productionDeck = deckFromProduction(preflight.production!);
  assert.equal(productionDeck.slides.length, 6);

  const settings = settingsFromEnv({ PORT: '3038', HOST: '127.0.0.1' } as NodeJS.ProcessEnv);
  const bus = createBus();
  const stage = createStage({ settings, bus, deck: { slides: [{ title: 'Default', body: 'Legacy' }] } });
  const runtime = createProductionRuntime({
    directory: resolve('examples/productions'),
    stage,
    bus,
    defaultDeck: { slides: [{ title: 'Default', body: 'Legacy' }] },
  });
  const activated = await runtime.activate('freedom-to-chat');
  assert.equal(activated.ok, true);
  assert.equal(stage.state().sceneId, 'open-mind');
  stage.apply({ type: 'mode', mode: 'explore' }, { privileged: true });

  const liveCanvas = createLiveCanvas({
    initialScope: { productionId: 'freedom-to-chat', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 },
  });
  liveCanvas.syncSafety({ stopped: false, mode: 'explore' });
  liveCanvas.setAuthoring(true);
  const showControl = createShowControl(true);
  const registry = createShowToolRegistry();
  const subs = subscriptions(bus);
  const socket = new FakeSocket();
  let socketCreated = false;
  let generation = 1;
  const conversation = createProductionConversation({
    apiKey: 'sk-offline-test',
    registry,
    showControl,
    bus,
    liveSafety: () => ({ stopped: stage.state().stopped, muted: stage.state().muted, mode: stage.state().mode }),
    resolveContext: () => {
      const summary = runtime.summary();
      const active = runtime.active();
      const deps: ShowToolDeps = {
        deck: stage.deck(),
        state: stage.state(),
        enabled: true,
        visuals: active?.visuals ?? [],
        liveCanvas,
        liveSafety: { stopped: stage.state().stopped, muted: stage.state().muted, mode: stage.state().mode },
        production: summary
          ? {
              id: summary.id,
              revision: summary.revision,
              title: summary.title,
              sceneCount: summary.sceneCount,
              visualCount: summary.visualCount,
              cueCount: summary.cueCount,
              visualIds: summary.visuals,
            }
          : null,
        briefing: active?.briefing ?? null,
        noteDisclosure: 'off',
        apply: (command) => stage.apply(command, { privileged: true }),
      };
      return { deps, scope: liveCanvas.scope(), safety: { stopped: stage.state().stopped, muted: stage.state().muted, mode: stage.state().mode } };
    },
    beforeConnect: () => {
      generation += 1;
      liveCanvas.setSessionGeneration(generation);
    },
    gptLive: {
      createSocket: () => {
        socketCreated = true;
        return socket;
      },
      silentFrameCount: 0,
      speakQuietMs: 10,
      voiceOutputQuietMs: 25,
      connectTimeoutMs: 1000,
      messageTimeoutMs: 1000,
      audioTimeoutMs: 300,
      terminateTimeoutMs: 500,
    } as Partial<GptLiveSessionOptions>,
  });

  const connectPromise = conversation.connect();
  await waitFor(() => socketCreated, 'freedom socket');
  socket.open();
  await waitFor(() => socket.sent.some((payload) => payload.type === 'session.start'), 'freedom session.start');
  socket.sessionStarted('sess-freedom');
  assert.equal((await connectPromise).ok, true);
  conversation.setAudioOutput('director');
  const mic = conversation.startMicrophone({ mode: 'hands-free' });
  assert.equal(mic.ok, true);
  const captureId = mic.captureId!;
  const firstAudio = await conversation.appendAudioInput({ chunk: pcmChunk(1200, 100), seq: 0, captureId });
  assert.equal(firstAudio.speechStart, true);

  socket.message({ type: 'session.input_transcript.delta', delta: 'Take me to the gravity rabbit hole and draw a gravity well.' });
  socket.message({ type: 'session.input_transcript.done' });

  // Read context and act without a scripted slide or keyboard input.
  socket.message(responseCreated('resp_fd_1'));
  socket.message(functionCall('resp_fd_1', 'call_fd_state', 'read_show_state', {}));
  socket.message(responseCompleted('resp_fd_1'));
  await waitFor(() => functionOutputs(socket).some((entry) => entry.callId === 'call_fd_state'), 'freedom context read');
  const contextRead = functionOutputs(socket).find((entry) => entry.callId === 'call_fd_state')!;
  assert.equal(contextRead.result.title, 'Freedom to Chat');
  assert.equal(contextRead.result.production.title, 'Freedom to Chat: The Open Mind');
  assert.match(String(contextRead.result.briefing), /open-ended discussion/i);
  assert.match(String(contextRead.result.briefing), /Never claim to see the screen/i);
  assert.equal(contextRead.result.notes, null);
  assert.equal(contextRead.result.notesWithheld, false, 'this cartridge has no presenter notes');

  socket.message(responseCreated('resp_fd_2'));
  socket.message(functionCall('resp_fd_2', 'call_fd_goto', 'request_show_action', { action: 'goto-scene', sceneId: 'gravity' }));
  socket.message(responseCompleted('resp_fd_2'));
  await waitFor(() => functionOutputs(socket).some((entry) => entry.callId === 'call_fd_goto'), 'freedom scene change');
  assert.equal(functionOutputs(socket).find((entry) => entry.callId === 'call_fd_goto')!.ok, true);
  assert.equal(stage.state().sceneId, 'gravity');

  socket.message(responseCreated('resp_fd_3'));
  socket.message(functionCall('resp_fd_3', 'call_fd_draw', 'canvas-patch', { baseRevision: 0, requestId: 'freedom-well', ops: [RECT_OP] }));
  socket.message(responseCompleted('resp_fd_3'));
  await waitFor(() => functionOutputs(socket).some((entry) => entry.callId === 'call_fd_draw'), 'freedom canvas patch');
  assert.equal(functionOutputs(socket).find((entry) => entry.callId === 'call_fd_draw')!.ok, true);
  assert.equal(liveCanvas.directorState().pendingRevision, 1);
  assert.equal(liveCanvas.publicState().document, null, 'canvas draft stays director-only until exact approval');
  const approved = liveCanvas.approve(1, { stopped: false, muted: false, mode: 'explore' });
  assert.equal(approved.ok, true);
  assert.equal(liveCanvas.publicState().revision, 1);
  assert.notEqual(liveCanvas.publicState().document, null);

  socket.message(responseCreated('resp_fd_answer'));
  socket.message({ type: 'session.output_transcript.delta', delta: 'Welcome to the Gravity Well.' });
  socket.message({ type: 'session.output_audio.delta', delta: pcmChunk(1300, 100) });
  socket.message({ type: 'session.output_audio.done' });
  socket.message({ type: 'session.output_transcript.done' });
  socket.message(responseCompleted('resp_fd_answer'));
  await waitFor(() => ctxSpeechEnded(subs.director), 'freedom spoken answer');
  assert.equal(stage.state().sceneId, 'gravity');
  assert.equal(conversation.state().microphone.active, true, 'unscripted spoken exploration keeps listening');
  assert.equal(JSON.stringify(subs.all).includes('Never claim to see the screen'), false, 'cartridge briefing stays out of the public event stream');
  assert.equal(JSON.stringify(subs.all).includes('SECRET'), false);
  conversation.stopMicrophone('operator');
  await conversation.disconnect();
});

function ctxSpeechEnded(events: StageEvent[]): boolean {
  const speech = events.filter((event) => event.type === 'live-speech') as Array<Extract<StageEvent, { type: 'live-speech' }>>;
  return speech.some((event) => event.payload.action === 'end');
}

test('Director conversation panel exposes integrated microphone controls and Voice Lab exposes full-duplex metrics', async () => {
  const html = await readFile(resolve('client/director.html'), 'utf8');
  const directorJs = await readFile(resolve('client/director.js'), 'utf8');
  const stageHtml = await readFile(resolve('client/stage.html'), 'utf8');
  const voiceLab = await readFile(resolve('client/voice-lab.js'), 'utf8');
  for (const id of [
    'live-conv-mic-panel', 'live-conv-mic-enable', 'live-conv-mic-disable', 'live-conv-mic-mute',
    'live-conv-mic-device', 'live-conv-mic-refresh', 'live-conv-mic-mode', 'live-conv-mic-ptt',
    'live-conv-mic-gain', 'live-conv-mic-gain-output', 'live-conv-mic-waveform', 'live-conv-mic-meter',
    'live-conv-mic-indicator', 'live-conv-mic-permission', 'live-conv-mic-connection',
    'live-conv-mic-session-time', 'live-conv-mic-transmit', 'live-conv-mic-level',
    'live-conv-mic-echo', 'live-conv-mic-status',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `Director microphone panel missing #${id}`);
    assert.ok(!stageHtml.includes(`id="${id}"`), `audience stage must not expose microphone control #${id}`);
  }
  for (const label of ['Enable microphone', 'Stop microphone', 'Mute input', 'Hold to talk', 'Hands-free', 'Push-to-talk', 'Typed input fallback', 'Session time']) {
    assert.ok(html.includes(label), `Director microphone panel missing label "${label}"`);
  }
  for (const metric of [
    'mic-state', 'mic-transport', 'mic-owner', 'mic-sample-rate', 'mic-channels', 'mic-input-rms',
    'mic-input-peak', 'mic-clipping', 'mic-packet-timing', 'mic-vad-events', 'mic-interruption-events',
    'mic-echo-cancellation', 'latency-input-output', 'delegation-last-result',
  ]) {
    assert.ok(html.includes(`data-voice-lab-metric="${metric}"`), `Voice Lab missing metric ${metric}`);
    assert.ok(voiceLab.includes(`'${metric}'`), `Voice Lab does not populate metric ${metric}`);
  }
  assert.match(directorJs, /import \{ createMicrophoneCapture \} from '\.\/microphone-capture\.js'/);
  assert.match(directorJs, /\/api\/live-canvas\/conversation\/microphone\/start/);
  assert.match(directorJs, /\/api\/live-canvas\/conversation\/audio-input|beginStreaming\(/);
  assert.match(directorJs, /stopProductionMicrophoneLocal\('safety'/);
  assert.match(html, /\.mic-head h3\s*\{[^}]*var\(--hive-honey/);
  assert.match(html, /\.mic-indicator\[data-state="listening"\]/);
  assert.match(voiceLab, /microphoneTransport/);
});
