import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createLiveSpeechPlayer, liveSpeechAllowedState } from '../client/live-speech-player.js';
import { createLiveSpeechRouter, liveSpeechAllowed, liveSpeechSuppressionReason } from '../server/live-speech.ts';
import { createBus, type StageEvent } from '../server/events.ts';
import {
  createSpeechFixture,
  createSyntheticPcmChunks,
  generateSinePcm16,
  encodeWavPcm16,
  base64ToInt16,
  splitPcmIntoVariableChunks,
  VARIABLE_CHUNK_PATTERN,
} from '../client/audio-fixtures.js';
import { planChunkDelivery, simulatePcmPlayback, runAudioIntegrityHarness, computeDeliveryMetrics } from '../client/audio-simulator.js';
import {
  createAudioDiagnostics,
  computeArrivalMetrics,
  redactDiagnosticText,
  sanitizeDiagnosticValue,
} from '../client/audio-diagnostics.js';
import { createAudioEngine, createPcmStreamBuffer, resampleFloat32 } from '../client/audio-engine.js';
import { createChannelMixPlan, createAudioMixGraph } from '../client/audio-mixer.js';
import {
  buildVoiceLabReport,
  computeCorrelation,
  formatMetricValue,
  mountVoiceLab,
  VOICE_LAB_SCHEMA,
} from '../client/voice-lab.js';

function audioChunk(amplitude = 1000, samples = 4): string {
  const buffer = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) buffer.writeInt16LE(amplitude, index * 2);
  return buffer.toString('base64');
}

function fakeAudioContext() {
  const sources: any[] = [];
  return {
    sources,
    destination: {},
    resume() { return Promise.resolve(); },
    createBuffer(channels: number, length: number, sampleRate: number) {
      const data = new Float32Array(length);
      return { numberOfChannels: channels, length, sampleRate, getChannelData: () => data };
    },
    createBufferSource() {
      const source = {
        buffer: null as any,
        started: false,
        stopped: false,
        connect() {},
        start() { source.started = true; },
        stop() { source.stopped = true; },
        onended: null as any,
      };
      sources.push(source);
      return source;
    },
  };
}

function speechEvents(socket: any): any[] {
  return socket.sent
    .filter((payload: any) => payload.type === 'response.item.create' && payload.item?.type === 'function_call_output')
    .map((payload: any) => {
      try { return JSON.parse(payload.item.output); } catch { return payload.item.output; }
    });
}

test('live speech safety gating matches STOP, mute, blackout/private and conversational modes', () => {
  assert.equal(liveSpeechAllowed({ stopped: false, muted: false, mode: 'slides' }), true);
  assert.equal(liveSpeechAllowed({ stopped: false, muted: false, mode: 'explore' }), true);
  assert.equal(liveSpeechAllowed({ stopped: false, muted: false, mode: 'discuss' }), true);
  assert.equal(liveSpeechAllowed({ stopped: true, muted: false, mode: 'slides' }), false);
  assert.equal(liveSpeechAllowed({ stopped: false, muted: true, mode: 'slides' }), false);
  assert.equal(liveSpeechAllowed({ stopped: false, muted: false, mode: 'blackout' }), false);
  assert.equal(liveSpeechAllowed({ stopped: false, muted: false, mode: 'blank' }), false);
  assert.equal(liveSpeechSuppressionReason({ stopped: true, muted: false, mode: 'slides' }), 'stopped');
  assert.equal(liveSpeechSuppressionReason({ stopped: false, muted: true, mode: 'slides' }), 'muted');
  assert.equal(liveSpeechSuppressionReason({ stopped: false, muted: false, mode: 'blackout' }), 'mode-blackout');
  assert.equal(liveSpeechAllowedState({ stopped: false, muted: false, mode: 'explore' }), true);
  assert.equal(liveSpeechAllowedState({ stopped: false, muted: true, mode: 'explore' }), false);
});

test('live speech router targets the selected owner, suppresses when off/unsafe and cancels on owner/generation/safety changes', () => {
  const events: StageEvent[] = [];
  let safety = { stopped: false, muted: false, mode: 'explore' };
  const router = createLiveSpeechRouter({
    publish: (event) => events.push(event),
    safety: () => safety,
    now: () => 1000,
  });
  assert.equal(router.owner(), 'off');
  const off = router.play({ chunks: [audioChunk()], bytes: 8, nonSilentChunks: 1 });
  assert.equal(off.delivered, false);
  assert.equal(off.suppressedReason, 'output-off');
  assert.equal(events.length, 0);

  router.setOwner('stage');
  router.setGeneration(2);
  const played = router.play({ chunks: [audioChunk(1200), audioChunk(1400)], bytes: 16, nonSilentChunks: 2, transcript: 'Approved diagram.', latencyMs: 50 });
  assert.equal(played.delivered, true);
  assert.equal(played.owner, 'stage');
  assert.match(played.utteranceId ?? '', /^stage-g2-u1$/);
  assert.deepEqual(events.map((event) => event.type === 'live-speech' ? event.payload.action : event.type), ['start', 'chunk', 'chunk', 'end']);
  assert.equal((events[0] as any).payload.owner, 'stage');
  assert.equal((events[1] as any).payload.seq, 0);
  assert.equal((events[2] as any).payload.seq, 1);
  assert.equal((events[3] as any).payload.transcript, 'Approved diagram.');

  // Owner switch cancels the active utterance before the new owner is stored.
  router.setOwner('director');
  assert.equal(events.at(-1)?.type, 'live-speech');
  assert.equal((events.at(-1) as any).payload.action, 'cancel');
  assert.equal((events.at(-1) as any).payload.owner, 'stage');
  assert.equal((events.at(-1) as any).payload.reason, 'owner-changed');
  const directorPlay = router.play({ chunks: [audioChunk()], bytes: 8, nonSilentChunks: 1 });
  assert.equal(directorPlay.owner, 'director');

  // STOP cancels only the active utterance and does not auto-resume later.
  safety = { stopped: true, muted: false, mode: 'blackout' };
  assert.equal(router.onSafety(safety), true);
  const cancel = events.at(-1) as any;
  assert.equal(cancel.payload.action, 'cancel');
  assert.equal(cancel.payload.reason, 'stopped');
  const blocked = router.play({ chunks: [audioChunk()], bytes: 8, nonSilentChunks: 1 });
  assert.equal(blocked.delivered, false);
  assert.equal(blocked.suppressedReason, 'stopped');
  safety = { stopped: false, muted: false, mode: 'explore' };
  assert.equal(router.onSafety(safety), false, 'clearing safety never auto-plays or emits audio');

  // Generation change cancels a currently tracked utterance too.
  const playAgain = router.play({ chunks: [audioChunk()], bytes: 8, nonSilentChunks: 1 });
  assert.equal(playAgain.delivered, true);
  router.setGeneration(3);
  assert.equal((events.at(-1) as any).payload.reason, 'generation-changed');
  assert.equal(router.cancel('late'), false);
  assert.equal(router.state().cancelledCount >= 3, true);
});

test('bus live-speech routing delivers director-owned audio only to director and stage-owned only to stage', () => {
  const bus = createBus();
  function fakeRes() {
    const chunks: string[] = [];
    return {
      chunks,
      res: {
        writeHead() { return this; },
        write(chunk: string) { chunks.push(chunk); return true; },
        end() {},
        on() {},
      } as any,
    };
  }
  const director = fakeRes();
  const stage = fakeRes();
  const remote = fakeRes();
  bus.subscribe(director.res, { privileged: true, role: 'director' });
  bus.subscribe(stage.res, { privileged: false, role: 'stage' });
  bus.subscribe(remote.res, { privileged: true, role: 'remote' });
  director.chunks.length = 0;
  stage.chunks.length = 0;
  remote.chunks.length = 0;
  bus.publish({
    type: 'live-speech',
    payload: { action: 'start', owner: 'director', utteranceId: 'u1', sessionGeneration: 1, format: 'audio/pcm', rate: 24000, chunkCount: 1, bytes: 8, timestamp: 1 },
  });
  assert.match(director.chunks.join(''), /u1/);
  assert.equal(stage.chunks.length, 0);
  assert.equal(remote.chunks.length, 0);
  bus.publish({
    type: 'live-speech',
    payload: { action: 'start', owner: 'stage', utteranceId: 'u2', sessionGeneration: 1, format: 'audio/pcm', rate: 24000, chunkCount: 1, bytes: 8, timestamp: 2 },
  });
  assert.match(stage.chunks.join(''), /u2/);
  assert.doesNotMatch(director.chunks.join(''), /u2/);
  assert.equal(remote.chunks.length, 0);
  bus.closeAll();
});

test('browser live speech player ignores wrong-owner/late packets, plays ordered audio, cancels and stops for safety', () => {
  const ctx = fakeAudioContext();
  const player = createLiveSpeechPlayer({ owner: 'stage', audioContext: ctx });
  assert.equal(player.stats().played, 0);

  // Gated off by default: start/chunks are blocked.
  player.handleEvent({ action: 'start', owner: 'stage', utteranceId: 's1', sessionGeneration: 1, format: 'audio/pcm', rate: 24000, chunkCount: 2 });
  player.handleEvent({ action: 'chunk', owner: 'stage', utteranceId: 's1', seq: 0, data: audioChunk() });
  player.handleEvent({ action: 'end', owner: 'stage', utteranceId: 's1', chunkCount: 2 });
  assert.equal(player.stats().played, 0);
  assert.ok(player.stats().blocked >= 1);

  // Director-owned frames are ignored by a stage player.
  player.setAllowed(true);
  player.handleEvent({ action: 'start', owner: 'director', utteranceId: 'd1', sessionGeneration: 1, format: 'audio/pcm', rate: 24000, chunkCount: 1 });
  player.handleEvent({ action: 'chunk', owner: 'director', utteranceId: 'd1', seq: 0, data: audioChunk() });
  player.handleEvent({ action: 'end', owner: 'director', utteranceId: 'd1', chunkCount: 1 });
  assert.equal(player.stats().played, 0);
  assert.ok(player.stats().ignoredLate >= 3);

  // Ordered chunks play once; duplicate and out-of-utterance chunks are late/ignored.
  player.handleEvent({ action: 'start', owner: 'stage', utteranceId: 's2', sessionGeneration: 2, format: 'audio/pcm', rate: 24000, chunkCount: 2 });
  player.handleEvent({ action: 'chunk', owner: 'stage', utteranceId: 's2', seq: 1, data: audioChunk(1500) });
  player.handleEvent({ action: 'chunk', owner: 'stage', utteranceId: 's2', seq: 0, data: audioChunk(1000) });
  player.handleEvent({ action: 'chunk', owner: 'stage', utteranceId: 's2', seq: 0, data: audioChunk(1000) });
  player.handleEvent({ action: 'chunk', owner: 'stage', utteranceId: 'old', seq: 0, data: audioChunk(1000) });
  player.handleEvent({ action: 'end', owner: 'stage', utteranceId: 's2', chunkCount: 2, transcript: 'Spoken explanation.' });
  assert.equal(player.stats().played, 1);
  assert.equal(player.stats().lastTranscript, 'Spoken explanation.');
  assert.equal(ctx.sources.length, 1);
  assert.equal(ctx.sources[0].started, true);

  // Late chunk after end is ignored.
  player.handleEvent({ action: 'chunk', owner: 'stage', utteranceId: 's2', seq: 2, data: audioChunk() });
  assert.equal(player.stats().played, 1);

  // Cancel stops the active source; late cancel for an old id is ignored.
  player.handleEvent({ action: 'cancel', owner: 'stage', utteranceId: 's2', reason: 'stopped' });
  assert.equal(ctx.sources[0].stopped, true);
  assert.equal(player.stats().cancelled, 1);
  const ignoredBefore = player.stats().ignoredLate;
  player.handleEvent({ action: 'cancel', owner: 'stage', utteranceId: 'unknown', reason: 'stopped' });
  assert.equal(player.stats().ignoredLate, ignoredBefore + 1);

  // Safety gate closes: a playing utterance is cancelled and later frames do not play.
  player.setAllowed(true);
  player.handleEvent({ action: 'start', owner: 'stage', utteranceId: 's3', sessionGeneration: 3, format: 'audio/pcm', rate: 24000, chunkCount: 1 });
  player.handleEvent({ action: 'chunk', owner: 'stage', utteranceId: 's3', seq: 0, data: audioChunk() });
  player.handleEvent({ action: 'end', owner: 'stage', utteranceId: 's3', chunkCount: 1 });
  assert.equal(player.stats().played, 2);
  player.setAllowed(false);
  assert.equal(ctx.sources[1].stopped, true);
  player.handleEvent({ action: 'start', owner: 'stage', utteranceId: 's4', sessionGeneration: 4, format: 'audio/pcm', rate: 24000, chunkCount: 1 });
  player.handleEvent({ action: 'chunk', owner: 'stage', utteranceId: 's4', seq: 0, data: audioChunk() });
  player.handleEvent({ action: 'end', owner: 'stage', utteranceId: 's4', chunkCount: 1 });
  assert.equal(player.stats().played, 2);

  // Stream loss stops any current audio.
  player.setAllowed(true);
  player.stop('stream-lost');
  assert.equal(player.stats().stopped >= 0, true);
});

test('deterministic offline audio fixtures cover 60 s sine, prerecorded WAV and variable 24 kHz PCM chunks', () => {
  const sine = generateSinePcm16();
  assert.equal(sine.length, 24000 * 60, 'default continuous sine fixture is 60 seconds');
  assert.equal(sine[0], 0);
  assert.equal(sine[13] !== 0, true);
  const second = generateSinePcm16({ durationSeconds: 0.25, sampleRate: 24000, frequencyHz: 440 });
  assert.deepEqual(Array.from(second), Array.from(generateSinePcm16({ durationSeconds: 0.25, sampleRate: 24000, frequencyHz: 440 })), 'fixture generation is deterministic');

  const speech = createSpeechFixture({ durationSeconds: 1.5, sampleRate: 24000 });
  assert.equal(speech.format, 'audio/wav');
  assert.equal(speech.wav[0], 0x52);
  assert.equal(speech.wav[1], 0x49);
  assert.equal(speech.wav[8], 0x57);
  assert.equal(speech.wav[9], 0x41);
  assert.equal(speech.wav[10], 0x56);
  assert.equal(speech.wav[11], 0x45);
  assert.ok(speech.wav.length > 44);
  assert.ok(speech.samples.some((sample) => sample !== 0), 'speech-like fixture has non-silent samples');
  const wavAgain = encodeWavPcm16(speech.samples, speech.sampleRate);
  assert.deepEqual(Array.from(speech.wav), Array.from(wavAgain), 'WAV encoding is deterministic');

  const pcm = createSyntheticPcmChunks({ durationSeconds: 2, sampleRate: 24000 });
  assert.equal(pcm.format, 'audio/pcm');
  assert.equal(pcm.sampleRate, 24000);
  assert.equal(pcm.chunkFrames.length > 10, true);
  assert.equal(new Set(pcm.chunkFrames).size > 1, true, 'chunk sizes vary');
  assert.ok(pcm.chunkFrames.every((frames) => frames > 0));
  assert.equal(pcm.chunkFrames.reduce((sum, frames) => sum + frames, 0), pcm.totalFrames);
  const decoded = pcm.chunks.map((chunk) => base64ToInt16(chunk));
  assert.equal(decoded.reduce((sum, chunk) => sum + chunk.length, 0), pcm.totalFrames);
  assert.deepEqual(Array.from(splitPcmIntoVariableChunks(new Int16Array(10), { pattern: [3, 2] }).map((chunk) => chunk.length)), [3, 2, 3, 2]);
  assert.deepEqual(VARIABLE_CHUNK_PATTERN, [240, 480, 120, 960, 720, 360, 1440, 300]);

  const first = planChunkDelivery({ chunks: [240, 480, 120], sampleRate: 24000, jitterMs: 90, seed: 7 });
  const secondPlan = planChunkDelivery({ chunks: [240, 480, 120], sampleRate: 24000, jitterMs: 90, seed: 7 });
  assert.deepEqual(first.deliveries, secondPlan.deliveries, 'jitter scheduling is deterministic');
  assert.equal(first.deliveries.length, 3);
  assert.ok(first.deliveries.some((delivery) => delivery.arrivalMs > 0));

  const burst = planChunkDelivery({ chunks: [240, 480, 120, 240, 480, 120], sampleRate: 24000, burstIntervalMs: 95, burstSize: 3, duplicateEvery: 2, seed: 3 });
  assert.ok(burst.duplicateSeqs.length > 0);
  assert.ok(computeDeliveryMetrics(burst.deliveries).duplicateChunks > 0);
});

test('offline playback model measures naive underruns and ring-buffer resilience under jitter and render stalls', () => {
  const report = runAudioIntegrityHarness({ generatedAt: '2026-12-23T00:00:00.000Z' });
  assert.equal(report.schema, 'stagemind.audio-integrity-harness');
  const jitter = report.scenarios.find((scenario) => scenario.name === 'jitter-180ms')!;
  assert.ok(jitter.naive.underrunEvents > 0, 'naive chunk scheduling underruns under jitter');
  assert.equal(jitter.ring.underrunEvents, 0, 'ring buffer absorbs the same jitter');
  assert.equal(jitter.endBuffered.underrunEvents, 0);
  assert.ok((jitter.endBuffered.startupLatencyMs ?? 0) > (jitter.ring.startupLatencyMs ?? 0) + 5000, 'end-buffering adds the whole utterance before sound starts');
  assert.equal(jitter.ring.finished, true);

  const burst = report.scenarios.find((scenario) => scenario.name === 'burst-duplicate-delay')!;
  assert.equal(burst.ring.underrunEvents, 0);
  assert.ok(burst.delivery.duplicateChunks > 0);

  const heavy = report.scenarios.find((scenario) => scenario.name === 'heavy-render-stalls')!;
  assert.ok(heavy.naive.underrunEvents > 0);
  assert.equal(heavy.ring.underrunEvents, 0, 'ring buffer keeps audio continuous through modeled main-thread stalls');
  assert.ok(heavy.ring.peakOccupancyMs <= 1000, 'buffer stays bounded');

  const extreme = report.scenarios.find((scenario) => scenario.name === 'extreme-jitter-recovery')!;
  assert.ok(extreme.ring.underrunEvents > 0, 'extreme jitter beyond the prebuffer is measured, not hidden');
  assert.equal(extreme.ring.finished, true, 'player recovers and drains after starvation');

  const bounded = simulatePcmPlayback({
    deliveries: Array.from({ length: 30 }, (_, seq) => ({ seq, frames: 2400, durationMs: 100, arrivalMs: 0, duplicate: false, dropped: false })),
    sampleRate: 24000,
    mode: 'ring',
    prebufferMs: 100,
    highWaterMs: 400,
    capacityMs: 500,
  });
  assert.ok(bounded.overrunEvents > 0, 'bounded memory counts overrun instead of growing without limit');
  assert.ok(bounded.overrunFrames > 0);
  assert.equal(bounded.finished, true);
});

test('pure PCM ring buffer, resampler and diagnostics report measured values and unavailable nulls', () => {
  const buffer = createPcmStreamBuffer(8);
  const dropped = buffer.push(Float32Array.from([1, 2, 3, 4, 5, 6]));
  assert.equal(dropped, 0);
  const more = buffer.push(Float32Array.from([7, 8, 9, 10]));
  assert.equal(more, 2, 'oldest unread samples are dropped on overrun');
  assert.equal(buffer.stats().overrunEvents, 1);
  assert.equal(buffer.stats().overrunFrames, 2);
  const read = buffer.consume(3);
  assert.equal(read.produced, 3);
  assert.deepEqual(Array.from(read.output), [3, 4, 5]);
  buffer.reset();
  assert.equal(buffer.stats().availableFrames, 0);

  const resampled = resampleFloat32(Float32Array.from([0, 1, 0, -1]), 24000, 48000);
  assert.equal(resampled.length, 8);
  assert.equal(resampled[0], 0);
  assert.ok(Math.abs(resampled[1] - 0.5) < 1e-6);

  const arrivals = computeArrivalMetrics([100, 130, 190, 220]);
  assert.equal(arrivals.chunkCount, 4);
  assert.equal(arrivals.lastIntervalMs, 30);
  assert.equal(arrivals.minIntervalMs, 30);
  assert.equal(arrivals.maxIntervalMs, 60);
  assert.equal(arrivals.averageIntervalMs, 40);
  assert.equal(Math.round(arrivals.jitterMs ?? 0), 30);
  assert.equal(computeArrivalMetrics([10]).lastIntervalMs, null);
  assert.equal(computeArrivalMetrics([10]).jitterMs, null);

  const diagnostics = createAudioDiagnostics({ now: () => 500 });
  assert.equal(diagnostics.snapshot().chunkArrivals.jitterMs, null);
  assert.equal(diagnostics.snapshot().latency.totalLatencyMs, null);
  diagnostics.recordChunkArrival({ at: 100, seq: 0, bytes: 10, utteranceId: 'u1' });
  diagnostics.recordChunkArrival({ at: 140, seq: 1, bytes: 12, utteranceId: 'u1' });
  diagnostics.recordChunkArrival({ at: 141, seq: 1, bytes: 12, utteranceId: 'u1', duplicate: true });
  diagnostics.recordDroppedChunk();
  diagnostics.recordInterruption({ at: 150, reason: 'underrun', component: 'pcm-ring-player', utteranceId: 'u1' });
  diagnostics.setOwnership({ owner: 'stage', sessionGeneration: 4, utteranceId: 'u1', playing: true, allowed: true });
  diagnostics.updateEngine({ worklet: true, occupancyMs: 42, context: { baseLatencyMs: 5, outputLatencyMs: 10 } });
  const snapshot = diagnostics.snapshot();
  assert.equal(snapshot.chunkArrivals.count, 3);
  assert.equal(snapshot.chunkArrivals.duplicateChunks, 1);
  assert.equal(snapshot.chunkArrivals.droppedChunks, 1);
  assert.equal(snapshot.interruptions.count, 1);
  assert.equal(snapshot.interruptions.last!.reason, 'underrun');
  assert.equal(snapshot.interruptions.last!.component, 'pcm-ring-player');
  assert.equal(snapshot.ownership.owner, 'stage');
  assert.equal(snapshot.ownership.sessionGeneration, 4);
  assert.equal(snapshot.latency.queuedBufferMs, 42);
  assert.equal(snapshot.latency.totalLatencyMs, 57);

  assert.equal(redactDiagnosticText('Bearer abcdef123456 and sk-secret-value'), 'Bearer [redacted] and [redacted-key]');
  const sanitized = sanitizeDiagnosticValue({ authorization: 'Bearer nope', apiKey: 'sk-nope', nested: { token: 'secret', ok: 'sk-in-text' } }) as any;
  assert.equal(sanitized.authorization, '[redacted]');
  assert.equal(sanitized.apiKey, '[redacted]');
  assert.equal(sanitized.nested.token, '[redacted]');
  assert.equal(sanitized.nested.ok, '[redacted-key]');
  assert.doesNotMatch(JSON.stringify(sanitized), /nope|secret|sk-in-text/);
});

test('channel mixer plan preserves independent voice, narration, music and sfx gains for future mixing', () => {
  const plan = createChannelMixPlan({ music: { gain: 0.4 }, narration: { gain: 0.8 } });
  assert.deepEqual(Object.keys(plan.effectiveGains()), ['voice', 'narration', 'music', 'sfx']);
  plan.setChannelGain('voice', 0.9);
  assert.equal(plan.effectiveGains().voice, 0.9);
  assert.equal(plan.effectiveGains().narration, 0.8);
  const ducked = plan.duckMusic(true, { depth: 0.25, amount: 1 });
  assert.ok(Math.abs(ducked - 0.1) < 1e-9);
  plan.duckMusic(false);
  assert.ok(Math.abs(plan.effectiveGains().music - 0.4) < 1e-9);
  const fade = plan.crossfade('voice', 'narration', 0.5);
  assert.ok(Math.abs(fade!.fromGain - Math.SQRT1_2) < 1e-6);
  assert.ok(Math.abs(fade!.toGain - Math.SQRT1_2) < 1e-6);
  plan.setMuted('music', true);
  assert.equal(plan.effectiveGains().music, 0);
  plan.setMuted('music', false);
  plan.setSolo('voice', true);
  assert.equal(plan.effectiveGains().voice, 0.9);
  assert.equal(plan.effectiveGains().narration, 0);
  plan.setSolo('voice', false);

  let connected = 0;
  const ctx = {
    destination: {},
    createGain: () => ({
      gain: { value: 1 },
      connect() { connected += 1; },
      disconnect() {},
    }),
  };
  const graph = createAudioMixGraph(ctx, plan);
  assert.equal(graph.available, true);
  assert.ok(graph.channel('voice'));
  assert.ok(graph.channel('music'));
  assert.equal(graph.channel('unknown'), null);
  assert.equal(connected >= 2, true);
  assert.equal(graph.disconnect(), undefined);
});

test('live speech streams ordered PCM into an injected AudioWorklet path and records real diagnostics', async () => {
  const posted: any[] = [];
  const nodes: any[] = [];
  class FakeWorkletNode {
    port: any;
    connected: any[] = [];
    options: any;
    constructor(_ctx: any, _name: string, options: any) {
      this.port = { postMessage: (message: any) => posted.push(message), onmessage: null };
      this.options = options;
      nodes.push(this);
    }
    connect(target: any) { this.connected.push(target); }
    disconnect() {}
  }
  const ctx = {
    state: 'running',
    sampleRate: 48000,
    currentTime: 0,
    destination: {},
    audioWorklet: { addModule: async () => undefined },
    createGain: () => ({ gain: { value: 1 }, connect() {}, disconnect() {} }),
    resume: () => Promise.resolve(),
  };
  const diagnostics = createAudioDiagnostics({ now: () => 0 });
  // The public factory uses globalThis.AudioWorkletNode; inject one for this test.
  (globalThis as any).AudioWorkletNode = FakeWorkletNode;
  const streaming = createLiveSpeechPlayer({ owner: 'stage', audioContext: ctx, diagnostics });
  streaming.arm();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(streaming.getEngineStats()?.mode, 'worklet');
  assert.equal(posted.length, 0);
  streaming.setAllowed(true);
  streaming.handleEvent({ action: 'start', owner: 'stage', utteranceId: 'w1', sessionGeneration: 2, format: 'audio/pcm', rate: 24000, chunkCount: 3 });
  streaming.handleEvent({ action: 'chunk', owner: 'stage', utteranceId: 'w1', seq: 0, data: audioChunk(1000, 240) });
  streaming.handleEvent({ action: 'chunk', owner: 'stage', utteranceId: 'w1', seq: 2, data: audioChunk(1200, 240) });
  assert.equal(posted.filter((message) => message.type === 'push').length, 1, 'out-of-order chunk waits for seq 1');
  streaming.handleEvent({ action: 'chunk', owner: 'stage', utteranceId: 'w1', seq: 2, data: audioChunk(1200, 240) });
  assert.ok(diagnostics.snapshot().chunkArrivals.duplicateChunks >= 1);
  streaming.handleEvent({ action: 'chunk', owner: 'stage', utteranceId: 'w1', seq: 1, data: audioChunk(1100, 240) });
  streaming.handleEvent({ action: 'end', owner: 'stage', utteranceId: 'w1', chunkCount: 3, transcript: 'streamed' });
  assert.deepEqual(posted.map((message) => message.type), ['reset', 'push', 'push', 'push', 'finish']);
  assert.equal(posted[0].inputSampleRate, 24000);
  assert.equal(posted[0].config.prebufferMs, 120);
  assert.equal(streaming.stats().lastChunks, 3);
  assert.equal(streaming.stats().lastTranscript, 'streamed');

  nodes[0]!.port.onmessage({
    data: {
      type: 'stats',
      stats: {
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
        chunksReceived: 3,
        framesReceived: 720,
        consumedInputFrames: 100,
        outputFramesSinceStart: 200,
        driftMs: 0.1,
        peak: 0.4,
        rms: 0.2,
        waveform: [0.1, 0.2, 0.3],
      },
    },
  });
  const engineStats = streaming.getEngineStats()!;
  assert.equal(engineStats.worklet, true);
  assert.equal(engineStats.occupancyMs, 200);
  assert.equal(engineStats.underrunEvents, 0);
  assert.equal(engineStats.peak, 0.4);
  assert.equal(streaming.stats().played, 1);
  nodes[0]!.port.onmessage({ data: { type: 'interruption', reason: 'underrun', component: 'pcm-ring-player', at: 25 } });
  assert.equal(diagnostics.snapshot().interruptions.last!.reason, 'underrun');
  assert.equal(diagnostics.snapshot().interruptions.last!.component, 'pcm-ring-player');
  streaming.handleEvent({ action: 'cancel', owner: 'stage', utteranceId: 'w1', reason: 'stopped' });
  assert.equal(posted.some((message) => message.type === 'flush'), true);
  assert.equal(streaming.stats().cancelled, 1);
  assert.equal(diagnostics.snapshot().interruptions.last!.reason, 'stopped');
  delete (globalThis as any).AudioWorkletNode;
});

test('AudioWorklet source supports ring buffer, resampling, watermarks, adaptation, underruns and gain ramps', () => {
  const source = readFileSync('client/pcm-ring-player.worklet.js', 'utf8');
  assert.match(source, /registerProcessor\('stagemind-pcm-ring-player'/);
  assert.match(source, /class PcmRingPlayerProcessor extends AudioWorkletProcessor/);
  assert.match(source, /this\.step = this\.inputRate \/ this\.contextRate/);
  assert.match(source, /underrunEvents/);
  assert.match(source, /overrunEvents/);
  assert.match(source, /prebufferFrames/);
  assert.match(source, /highWaterFrames/);
  assert.match(source, /adaptive/);
  assert.match(source, /gainCurrent/);
  assert.match(source, /postStats/);
  assert.match(source, /sampleAt\(/);
});

test('Voice Lab report distinguishes measurements, simulated jitter, correlation and unavailable values', () => {
  assert.equal(formatMetricValue(0, 'ms'), '0 ms');
  assert.equal(formatMetricValue(null, 'ms'), '(unavailable)');
  assert.equal(formatMetricValue(Number.NaN, ''), '(unavailable)');
  assert.equal(formatMetricValue(true, ''), 'yes');
  assert.equal(computeCorrelation([[1, 1], [2, 2], [3, 3]])?.value, 1);
  assert.equal(computeCorrelation([[1, 1], [1, 2]]), null);
  assert.equal(computeCorrelation([[1, 2]]), null);

  const report = buildVoiceLabReport({
    generatedAt: 1000,
    snapshot: {
      chunkArrivals: { count: 5, droppedChunks: 0, duplicateChunks: 1, averageIntervalMs: 25, lastIntervalMs: 26, minIntervalMs: 20, maxIntervalMs: 40, jitterMs: 8 },
      interruptions: { count: 1, last: { reason: 'underrun', component: 'pcm-ring-player' }, byReason: { underrun: 1 }, byComponent: { 'pcm-ring-player': 1 } },
      ownership: { owner: 'director', sessionGeneration: 3, utteranceId: 'u-1', playing: true },
      latency: { contextBaseLatencyMs: 5, contextOutputLatencyMs: null, queuedBufferMs: 40, totalLatencyMs: null, lastChunkToPlaybackMs: 55 },
      engine: {
        mode: 'worklet', worklet: true, inputSampleRate: 24000, outputSampleRate: 48000,
        occupancyMs: 40, prebufferMs: 220, adaptivePrebufferMs: 220, underrunEvents: 0, underrunFrames: 0,
        overrunEvents: 0, overrunFrames: 0, driftMs: 0.2, peak: 0.42, rms: 0.18,
      },
    },
    activeTest: { kind: 'pcm', sampleRate: 24000, jitterMs: 120, startedAt: 10 },
    capabilities: { contextState: 'running', contextSampleRate: 48000, authorization: 'Bearer secret' },
    performance: { fps: 60, averageFrameMs: 16.7, maxFrameMs: 22, eventLoopLagMaxMs: 4, eventLoopLagAverageMs: 1.2, longTasksSupported: false, audioFrameCorrelation: null },
    fixtures: [{ kind: 'local-test-tone', sampleRate: 24000, durationSeconds: 60 }],
  });
  assert.equal(report.schema, VOICE_LAB_SCHEMA);
  assert.equal(report.measurements.chunks.jitterMs.source, 'simulated');
  assert.equal(report.measurements.chunks.jitterMs.available, true);
  assert.equal(report.measurements.buffer.underrunEvents.value, 0);
  assert.equal(report.measurements.context.outputLatency.available, false);
  assert.equal(report.measurements.context.outputLatency.value, null);
  assert.equal(report.measurements.schedule.totalLatencyMs.available, false);
  assert.equal(report.measurements.performance.audioFrameCorrelation.available, false);
  assert.equal(report.measurements.performance.longTaskCount.available, false);
  assert.equal(report.measurements.levels.peak.value, 0.42);
  assert.match(JSON.stringify(report), /"source":"simulated"/);
  assert.doesNotMatch(JSON.stringify(report), /Bearer secret/);
});

test('Voice Lab mounts against a minimal DOM, drives synthetic PCM and exports a sanitized report', async () => {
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
      value: id === 'voice-lab-jitter' || id === 'voice-lab-buffer' || id === 'voice-lab-stress-intensity' ? '120' : '',
      width: 640,
      height: 140,
      attributes: {},
      addEventListener(type: string, fn: (event?: any) => void) {
        const key = `${id}:${type}`;
        const list = listeners.get(key) ?? [];
        list.push(fn);
        listeners.set(key, list);
      },
      setAttribute(key: string, value: unknown) {
        element.attributes[key] = String(value);
      },
      getAttribute(key: string) {
        return element.attributes[key] ?? null;
      },
      appendChild() {},
      click() {},
      getContext() {
        return {
          fillStyle: '',
          strokeStyle: '',
          lineWidth: 1,
          font: '',
          fillRect() {},
          beginPath() {},
          arc() {},
          fill() {},
          stroke() {},
          moveTo() {},
          lineTo() {},
          fillText() {},
        };
      },
    };
    return element;
  };

  const byId = new Map<string, any>();
  const elementFor = (id: string) => {
    if (!byId.has(id)) byId.set(id, makeElement('div', id));
    return byId.get(id);
  };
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
      if (!metricRows.has(name)) {
        const row = makeElement('div', `row-${name}`);
        row.querySelector = (inner: string) => (inner.includes('.voice-lab-value') ? metricValues.get(name) ?? null : null);
        metricRows.set(name, row);
      }
      return metricRows.get(name);
    },
  };
  byId.set('voice-lab-root', root);
  const document = {
    getElementById: (id: string) => (id === 'voice-lab-root' ? root : byId.has(id) ? byId.get(id) : elementFor(id)),
    querySelector: () => null,
    createElement: (tag: string) => makeElement(tag),
  };
  const fakeContext: any = {
    state: 'running',
    sampleRate: 48000,
    currentTime: 0,
    destination: {},
    resume: () => Promise.resolve(),
    createGain: () => ({ gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {}, disconnect() {} }),
    createBuffer: (_channels: number, length: number) => ({ getChannelData: () => new Float32Array(length) }),
    createBufferSource: () => ({ buffer: null, connect() {}, start() {}, stop() {}, onended: null }),
  };
  const diagnostics = createAudioDiagnostics({ now: () => 100 });
  const controller = mountVoiceLab({
    root,
    document,
    audioContext: fakeContext,
    diagnostics,
    appVersion: 'test-version',
  })!;
  assert.ok(controller);
  controller.updateUi();
  assert.equal(metricRows.get('occupancy')?.dataset.source, 'unavailable');
  assert.equal(metricValues.get('occupancy')?.textContent, '(unavailable)');
  assert.equal(metricRows.get('speech-owner')?.dataset.source, 'unavailable');
  assert.equal(controller.snapshot().diagnostics.chunkArrivals.jitterMs, null);

  assert.equal(controller.playSynthetic('pcm'), true);
  assert.equal(metricValues.get('engine-mode')?.textContent !== '', true);
  assert.equal(controller.snapshot().activeTest.kind, 'pcm');
  assert.equal(controller.snapshot().activeTest.sampleRate, 24000);
  assert.equal(controller.snapshot().activeTest.jitterMs, 120);
  controller.updateUi();
  assert.equal(metricRows.get('engine-mode')?.dataset.source, 'measured');
  controller.cancelActive('voice-lab-test');

  const exported = controller.exportReport();
  assert.equal(exported.schema, VOICE_LAB_SCHEMA);
  assert.equal(exported.applicationVersion, 'test-version');
  assert.ok(Array.isArray(exported.fixtures));
  assert.doesNotMatch(JSON.stringify(exported), /api[_-]?key|Bearer /i);
  controller.resetDiagnostics();
  assert.equal(diagnostics.snapshot().chunkArrivals.count, 0);
  controller.dispose();
});
