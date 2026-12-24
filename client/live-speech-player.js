// Shared browser player for GPT-Live speech output routing.
//
// Output ownership is explicit on the server (director vs stage). Each page
// constructs a player with its own owner and ignores frames for any other role.
// Playback is gated by live presentation safety (STOP, mute, blackout/private)
// and cancelled on interrupt, owner/session change, stream loss or late frames.
//
// Mission 024: PCM chunks are streamed in sequence into a dedicated AudioWorklet
// ring-buffer engine when available (independent of main-thread rendering);
// browsers without AudioWorklet keep the whole-utterance AudioBuffer fallback.
// Both paths report real diagnostics and null for unmeasurable counters.
//
// Mission 027: the player also buffers decoded PCM in a bounded local queue and
// feeds the worklet at a paced rate. The server used to publish an entire
// utterance in one synchronous burst; pushing that burst straight into a
// 2-second ring overran it and discarded the oldest audio (the truncated
// speech defect). Pacing keeps occupancy below capacity for any utterance
// length, while still absorbing network bursts and jitter.

import { createAudioEngine, normalizeEngineConfig } from './audio-engine.js';
import { getSharedAudioDiagnostics } from './audio-diagnostics.js';

export function liveSpeechAllowedState(state) {
  if (!state || typeof state !== 'object') return false;
  if (state.stopped === true || state.muted === true) return false;
  return ['slides', 'discuss', 'explore', 'break', 'demo', 'eli'].includes(state.mode ?? '');
}

const MAX_UTTERANCE_CHUNKS = 60_000;

function decodeBase64Pcm16Chunk(chunk) {
  if (typeof chunk !== 'string' || !chunk) return null;
  let binary;
  try {
    binary = atob(chunk);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  const sampleBytes = bytes.length - (bytes.length % 2);
  if (sampleBytes <= 0) return null;
  const samples = new Int16Array(bytes.buffer, 0, sampleBytes / 2);
  const output = new Float32Array(samples.length);
  for (let index = 0; index < samples.length; index += 1) output[index] = samples[index] / 32768;
  return output;
}

export function createLiveSpeechPlayer(options = {}) {
  const owner = options.owner === 'director' || options.owner === 'stage' ? options.owner : null;
  const transport = typeof options.transport === 'string' && options.transport ? options.transport : 'pcm-sse';
  const diagnostics = options.diagnostics ?? getSharedAudioDiagnostics();
  const now = options.now ?? (() => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()));
  const scheduleTimeout = options.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
  const cancelTimeout = options.clearTimeout ?? ((id) => clearTimeout(id));
  let allowed = false;
  let context = null;
  let engine = null;
  let outputGain = 1;
  let current = null;
  let pumping = null;
  let playing = null;
  const initialConfig = normalizeEngineConfig({
    ...(options.engineConfig ?? {}),
    ...(options.prebufferMs !== undefined ? { prebufferMs: options.prebufferMs } : {}),
    ...(options.lowWaterMs !== undefined ? { lowWaterMs: options.lowWaterMs } : {}),
    ...(options.highWaterMs !== undefined ? { highWaterMs: options.highWaterMs } : {}),
    ...(options.capacityMs !== undefined ? { capacityMs: options.capacityMs } : {}),
    ...(options.inputSampleRate !== undefined ? { inputSampleRate: options.inputSampleRate } : {}),
  });
  let engineConfig = { ...initialConfig };
  const stats = {
    started: 0,
    played: 0,
    blocked: 0,
    cancelled: 0,
    stopped: 0,
    ignoredLate: 0,
    lastReason: '',
    lastUtteranceId: null,
    lastTranscript: '',
    lastChunks: 0,
    cancellationReason: '',
    transport,
    receivedChunks: 0,
    receivedBytes: 0,
    receivedFrames: 0,
    pushedFrames: 0,
    receivedMs: 0,
    playedMs: 0,
    queuedMs: 0,
    responseCompletedAt: null,
    playbackCompletedAt: null,
    responseToPlaybackMs: null,
    playbackCompleted: false,
  };

  function updateDiagnosticsPlayback(fields) {
    if (diagnostics && typeof diagnostics.updatePlayback === 'function') {
      diagnostics.updatePlayback({ transport, owner, ...fields });
    }
  }

  function getContext() {
    if (context) return context;
    if (typeof options.audioContext === 'function') {
      try {
        context = options.audioContext() ?? null;
      } catch {
        context = null;
      }
      return context;
    }
    if (options.audioContext && typeof options.audioContext === 'object') {
      context = options.audioContext;
      return context;
    }
    const Ctor = typeof globalThis !== 'undefined' ? (globalThis.AudioContext || globalThis.webkitAudioContext) : null;
    if (!Ctor) return null;
    try {
      context = new Ctor();
    } catch {
      context = null;
    }
    return context;
  }

  function syncPlaybackFromEngine(engineStats) {
    if (!engineStats || typeof engineStats !== 'object') return;
    if (Number.isFinite(engineStats.receivedMs)) stats.receivedMs = Math.max(stats.receivedMs, engineStats.receivedMs);
    if (Number.isFinite(engineStats.playedMs)) stats.playedMs = Math.max(stats.playedMs, engineStats.playedMs);
    if (Number.isFinite(engineStats.occupancyMs)) stats.queuedMs = engineStats.occupancyMs;
    const utteranceId = pumping?.utteranceId ?? current?.utteranceId ?? playing?.utteranceId ?? stats.lastUtteranceId;
    updateDiagnosticsPlayback({
      utteranceId,
      receivedMs: stats.receivedMs,
      playedMs: stats.playedMs,
      queuedMs: stats.queuedMs,
    });
    if (pumping) pumpUtterance(pumping);
  }

  function getEngine() {
    if (engine) return engine;
    engine = createAudioEngine({
      audioContext: () => getContext(),
      config: engineConfig,
      diagnostics,
      now,
      onPlaybackStart: ({ utteranceId, at }) => {
        playing = { utteranceId };
        stats.played += 1;
        stats.lastUtteranceId = utteranceId;
        stats.lastReason = '';
        diagnostics.setOwnership({
          owner,
          utteranceId,
          playing: true,
          allowed,
          lastReason: '',
          updatedAt: at,
        });
        updateDiagnosticsPlayback({ utteranceId, playbackCompleted: false, cancellationReason: '' });
      },
      onPlaybackEnd: ({ utteranceId, at }) => {
        if (playing && playing.utteranceId === utteranceId) playing = null;
        if (stats.cancellationReason) {
          diagnostics.setOwnership({ owner, utteranceId, playing: false, allowed, updatedAt: at });
          return;
        }
        stats.playbackCompletedAt = at;
        stats.playbackCompleted = true;
        if (stats.responseCompletedAt !== null) {
          stats.responseToPlaybackMs = Math.max(0, at - stats.responseCompletedAt);
        }
        if (pumping && pumping.utteranceId === utteranceId) pumping = null;
        diagnostics.setOwnership({ owner, utteranceId, playing: false, allowed, updatedAt: at });
        updateDiagnosticsPlayback({
          utteranceId,
          playbackCompleted: true,
          playbackCompletedAt: at,
          responseCompletedAt: stats.responseCompletedAt,
          responseToPlaybackMs: stats.responseToPlaybackMs,
          playedMs: stats.receivedMs,
        });
      },
      onStats: (engineStats) => {
        syncPlaybackFromEngine(engineStats);
      },
    });
    if (outputGain !== 1) engine.setGain(outputGain);
    return engine;
  }

  function arm() {
    const ctx = getContext();
    if (!ctx) return;
    try {
      getEngine().arm();
    } catch {
      // Autoplay policy may still refuse until a later gesture.
    }
  }

  function cancelPump(utterance) {
    if (!utterance) return;
    utterance.cancelled = true;
    if (utterance.pumpTimer !== null) {
      cancelTimeout(utterance.pumpTimer);
      utterance.pumpTimer = null;
    }
    utterance.pending.length = 0;
    utterance.pendingFrames = 0;
    if (pumping === utterance) pumping = null;
  }

  function cancelCurrent(reason) {
    const had = Boolean(current || playing || pumping);
    const utteranceId = current?.utteranceId ?? playing?.utteranceId ?? pumping?.utteranceId ?? null;
    if (current) cancelPump(current);
    if (pumping && pumping !== current) cancelPump(pumping);
    current = null;
    pumping = null;
    playing = null;
    if (had) {
      stats.cancelled += 1;
      stats.lastReason = reason;
      stats.cancellationReason = reason;
      stats.playbackCompleted = false;
      diagnostics.recordInterruption({ at: now(), reason, component: 'live-speech-player', utteranceId });
      updateDiagnosticsPlayback({ utteranceId, cancellationReason: reason, playbackCompleted: false });
    }
    if (had && engine) engine.flush(reason);
    diagnostics.setOwnership({ owner, allowed, playing: false, lastReason: had ? reason : diagnostics.snapshot().ownership.lastReason, updatedAt: now() });
    return had;
  }

  function computePacingTargetMs() {
    const cap = Number.isFinite(engineConfig.capacityMs) ? engineConfig.capacityMs : 2000;
    const high = Number.isFinite(engineConfig.highWaterMs) ? engineConfig.highWaterMs : 800;
    const prebuffer = Number.isFinite(engineConfig.prebufferMs) ? engineConfig.prebufferMs : 120;
    if (Number.isFinite(options.pacingTargetMs) && options.pacingTargetMs > 0) {
      return Math.max(prebuffer, Math.min(Math.max(prebuffer, cap - 50), options.pacingTargetMs));
    }
    const desired = Math.max(high, Math.min(1500, cap - 200));
    return Math.max(prebuffer, Math.min(Math.max(prebuffer, cap - 50), desired));
  }

  function finishPlayback(utterance) {
    if (utterance.finished || utterance.cancelled || utterance.pending.length > 0) return;
    utterance.finished = true;
    if (utterance.pumpTimer !== null) {
      cancelTimeout(utterance.pumpTimer);
      utterance.pumpTimer = null;
    }
    if (pumping === utterance) pumping = null;
    getEngine().finishUtterance();
    stats.lastUtteranceId = utterance.utteranceId;
    stats.lastTranscript = utterance.transcript || '';
    stats.lastChunks = utterance.chunks.size;
    playing = { utteranceId: utterance.utteranceId };
    diagnostics.setOwnership({
      owner,
      sessionGeneration: utterance.sessionGeneration,
      utteranceId: utterance.utteranceId,
      playing: true,
      allowed,
      lastReason: '',
      updatedAt: now(),
    });
    updateDiagnosticsPlayback({
      utteranceId: utterance.utteranceId,
      receivedMs: stats.receivedMs,
      playedMs: stats.playedMs,
      queuedMs: 0,
    });
  }

  function pushPending(utterance, samples) {
    const pushResult = getEngine().pushPcm(samples);
    if (!pushResult) return false;
    utterance.pushedFrames += samples.length;
    stats.pushedFrames += samples.length;
    return true;
  }

  function pumpUtterance(utterance) {
    if (!utterance || utterance.cancelled || utterance.finished) return;
    if (!engine) return;
    const mode = typeof engine.getMode === 'function' ? engine.getMode() : 'uninitialized';
    if (mode === 'fallback' || mode === 'unavailable') {
      while (utterance.pending.length > 0) {
        const samples = utterance.pending.shift();
        utterance.pendingFrames -= samples.length;
        if (!pushPending(utterance, samples)) {
          utterance.pending.unshift(samples);
          utterance.pendingFrames += samples.length;
          break;
        }
      }
    } else {
      const rate = utterance.rate > 0 ? utterance.rate : engineConfig.inputSampleRate;
      const targetMs = computePacingTargetMs();
      const engineStats = (() => {
        try {
          return typeof engine.getStats === 'function' ? engine.getStats() : null;
        } catch {
          return null;
        }
      })();
      const pushedMs = (utterance.pushedFrames / rate) * 1000;
      const hasWorkletStats = Boolean(engineStats?.worklet && engineStats?.workletStats);
      let occupancyMs = hasWorkletStats && Number.isFinite(engineStats.occupancyMs)
        ? engineStats.occupancyMs
        : null;
      if (hasWorkletStats && Number.isFinite(engineStats.consumedInputFrames)) {
        const inferred = Math.max(0, pushedMs - (engineStats.consumedInputFrames / rate) * 1000);
        occupancyMs = occupancyMs === null ? inferred : Math.max(occupancyMs, inferred);
      } else if (engineStats?.context && typeof engineStats.context.state === 'string' && engineStats.context.state !== 'running') {
        occupancyMs = occupancyMs === null ? pushedMs : occupancyMs;
      } else if (utterance.firstPushAt !== null) {
        const playbackEstimateStart = utterance.firstPushAt + Math.max(0, engineConfig.prebufferMs);
        const consumedMs = Math.max(0, now() - playbackEstimateStart);
        const timeBufferedMs = Math.max(0, pushedMs - consumedMs);
        occupancyMs = occupancyMs === null ? timeBufferedMs : Math.max(occupancyMs, timeBufferedMs);
      }
      let bufferedMs = occupancyMs ?? 0;
      while (utterance.pending.length > 0 && bufferedMs < targetMs) {
        const samples = utterance.pending.shift();
        utterance.pendingFrames -= samples.length;
        if (utterance.firstPushAt === null) utterance.firstPushAt = now();
        if (!pushPending(utterance, samples)) {
          utterance.pending.unshift(samples);
          utterance.pendingFrames += samples.length;
          break;
        }
        bufferedMs += (samples.length / rate) * 1000;
      }
      stats.queuedMs = bufferedMs + (utterance.pendingFrames / rate) * 1000;
      updateDiagnosticsPlayback({
        utteranceId: utterance.utteranceId,
        receivedMs: stats.receivedMs,
        playedMs: stats.playedMs,
        queuedMs: bufferedMs,
      });
    }
    if (utterance.pending.length === 0) {
      if (utterance.pumpTimer !== null) {
        cancelTimeout(utterance.pumpTimer);
        utterance.pumpTimer = null;
      }
      if (utterance.finishPending) finishPlayback(utterance);
    } else if (utterance.pumpTimer === null) {
      const interval = Math.max(5, Math.min(50, Number.isFinite(options.pacingIntervalMs) ? options.pacingIntervalMs : 25));
      utterance.pumpTimer = scheduleTimeout(() => {
        utterance.pumpTimer = null;
        pumpUtterance(utterance);
      }, interval);
    }
  }

  function pushOrderedSamples(utterance, seq, data) {
    const samples = decodeBase64Pcm16Chunk(data);
    if (!samples) return false;
    utterance.receivedFrames += samples.length;
    const approxBytes = Math.floor((data.length * 3) / 4);
    utterance.receivedBytes += approxBytes;
    stats.receivedChunks += 1;
    stats.receivedBytes += approxBytes;
    stats.receivedFrames += samples.length;
    const rate = utterance.rate > 0 ? utterance.rate : 24000;
    stats.receivedMs = (stats.receivedFrames / rate) * 1000;
    if (!utterance.engineStarted) {
      const started = getEngine().startUtterance({
        utteranceId: utterance.utteranceId,
        inputSampleRate: utterance.rate,
      });
      utterance.engineStarted = started;
    }
    if (!utterance.engineStarted) return false;
    utterance.pushed += 1;
    utterance.pending.push(samples);
    utterance.pendingFrames += samples.length;
    updateDiagnosticsPlayback({ utteranceId: utterance.utteranceId, receivedMs: stats.receivedMs, queuedMs: stats.queuedMs });
    pumpUtterance(utterance);
    return true;
  }

  function drainReadyChunks(utterance) {
    while (utterance.nextSeq < MAX_UTTERANCE_CHUNKS && utterance.chunks.has(utterance.nextSeq)) {
      const seq = utterance.nextSeq;
      const data = utterance.chunks.get(seq);
      utterance.nextSeq += 1;
      if (typeof data !== 'string') continue;
      pushOrderedSamples(utterance, seq, data);
    }
  }

  function handleEvent(payload) {
    if (!payload || typeof payload !== 'object') return;
    if (owner && payload.owner !== owner) {
      stats.ignoredLate += 1;
      stats.lastReason = 'wrong-owner';
      if (payload.action === 'chunk' && diagnostics && typeof diagnostics.recordDroppedChunk === 'function') diagnostics.recordDroppedChunk();
      return;
    }
    const action = payload.action;
    if (action === 'start') {
      if (!allowed) {
        stats.blocked += 1;
        stats.lastReason = 'safety';
        diagnostics.recordInterruption({ at: now(), reason: 'safety', component: 'live-speech-player', utteranceId: typeof payload.utteranceId === 'string' ? payload.utteranceId : null });
        diagnostics.setOwnership({ owner, allowed, utteranceId: payload.utteranceId ?? null, sessionGeneration: Number.isInteger(payload.sessionGeneration) ? payload.sessionGeneration : null, playing: false, lastReason: 'safety', updatedAt: now() });
        return;
      }
      if (current || playing || pumping) {
        const previousId = current?.utteranceId ?? playing?.utteranceId ?? pumping?.utteranceId ?? null;
        if (current) cancelPump(current);
        if (pumping && pumping !== current) cancelPump(pumping);
        current = null;
        pumping = null;
        playing = null;
        stats.cancellationReason = 'superseded';
        diagnostics.recordInterruption({ at: now(), reason: 'superseded', component: 'live-speech-player', utteranceId: previousId });
        updateDiagnosticsPlayback({ utteranceId: previousId, cancellationReason: 'superseded', playbackCompleted: false });
        if (engine) engine.flush('superseded');
      }
      stats.started += 1;
      const utteranceId = typeof payload.utteranceId === 'string' ? payload.utteranceId : '';
      const rate = Number.isFinite(payload.rate) && payload.rate > 0 ? payload.rate : 24000;
      stats.cancellationReason = '';
      stats.receivedChunks = 0;
      stats.receivedBytes = 0;
      stats.receivedFrames = 0;
      stats.pushedFrames = 0;
      stats.receivedMs = 0;
      stats.playedMs = 0;
      stats.queuedMs = 0;
      stats.responseCompletedAt = null;
      stats.playbackCompletedAt = null;
      stats.responseToPlaybackMs = null;
      stats.playbackCompleted = false;
      current = {
        utteranceId,
        owner: payload.owner ?? null,
        sessionGeneration: Number.isInteger(payload.sessionGeneration) ? payload.sessionGeneration : 0,
        format: 'audio/pcm',
        rate,
        chunkCount: Number.isInteger(payload.chunkCount) ? payload.chunkCount : 0,
        chunks: new Map(),
        nextSeq: 0,
        ended: false,
        transcript: typeof payload.transcript === 'string' ? payload.transcript : '',
        engineStarted: false,
        pushed: 0,
        pending: [],
        pendingFrames: 0,
        receivedFrames: 0,
        receivedBytes: 0,
        pushedFrames: 0,
        pumpTimer: null,
        firstPushAt: null,
        finishPending: false,
        finished: false,
        cancelled: false,
        responseCompletedAt: null,
        arrivedAt: now(),
      };
      pumping = current;
      if (!utteranceId) {
        pumping = null;
        current = null;
        return;
      }
      diagnostics.setOwnership({
        owner,
        sessionGeneration: current.sessionGeneration,
        utteranceId,
        playing: false,
        allowed,
        lastReason: '',
        updatedAt: now(),
      });
      updateDiagnosticsPlayback({
        utteranceId,
        receivedMs: 0,
        playedMs: 0,
        queuedMs: 0,
        responseCompletedAt: null,
        playbackCompletedAt: null,
        responseToPlaybackMs: null,
        cancellationReason: '',
        playbackCompleted: false,
        chunksReceived: 0,
        chunksDropped: 0,
        chunksDuplicate: 0,
      });
      return;
    }
    if (action === 'chunk') {
      if (!allowed) {
        stats.ignoredLate += 1;
        stats.lastReason = 'safety';
        if (diagnostics && typeof diagnostics.recordDroppedChunk === 'function') diagnostics.recordDroppedChunk();
        return;
      }
      if (!current || current.ended || current.utteranceId !== payload.utteranceId) {
        stats.ignoredLate += 1;
        stats.lastReason = 'late-chunk';
        if (diagnostics && typeof diagnostics.recordDroppedChunk === 'function') diagnostics.recordDroppedChunk();
        return;
      }
      const seq = payload.seq;
      const bytes = typeof payload.data === 'string' ? Math.floor((payload.data.length * 3) / 4) : 0;
      const duplicate = Number.isInteger(seq) && current.chunks.has(seq);
      if (!Number.isInteger(seq) || seq < 0 || seq >= MAX_UTTERANCE_CHUNKS || typeof payload.data !== 'string' || duplicate) {
        stats.ignoredLate += 1;
        stats.lastReason = 'invalid-or-duplicate-chunk';
        diagnostics.recordChunkArrival({
          at: now(),
          seq: Number.isInteger(seq) ? seq : null,
          bytes,
          utteranceId: current.utteranceId,
          duplicate,
        });
        if (!duplicate && diagnostics && typeof diagnostics.recordDroppedChunk === 'function') diagnostics.recordDroppedChunk();
        return;
      }
      current.chunks.set(seq, payload.data);
      diagnostics.recordChunkArrival({ at: now(), seq, bytes, utteranceId: current.utteranceId });
      drainReadyChunks(current);
      return;
    }
    if (action === 'end') {
      if (!allowed) {
        if (current && current.utteranceId === payload.utteranceId) {
          cancelPump(current);
          current = null;
        }
        stats.blocked += 1;
        stats.lastReason = 'safety';
        return;
      }
      if (!current || current.utteranceId !== payload.utteranceId) {
        stats.ignoredLate += 1;
        stats.lastReason = 'late-end';
        return;
      }
      const finished = current;
      finished.ended = true;
      current = null;
      if (typeof payload.transcript === 'string' && payload.transcript) finished.transcript = payload.transcript;
      const orderedSeqs = [...finished.chunks.keys()].sort((left, right) => left - right);
      for (const seq of orderedSeqs) {
        if (seq < finished.nextSeq) continue;
        const data = finished.chunks.get(seq);
        if (typeof data !== 'string') continue;
        finished.nextSeq = seq + 1;
        pushOrderedSamples(finished, seq, data);
      }
      if (orderedSeqs.length === 0 || !finished.engineStarted) {
        cancelPump(finished);
        stats.blocked += 1;
        stats.lastReason = orderedSeqs.length === 0 ? 'no-chunks' : 'no-audio-context';
        diagnostics.setOwnership({ owner, allowed, utteranceId: finished.utteranceId, playing: false, lastReason: stats.lastReason, updatedAt: now() });
        return;
      }
      finished.responseCompletedAt = now();
      stats.responseCompletedAt = finished.responseCompletedAt;
      stats.lastUtteranceId = finished.utteranceId;
      stats.lastTranscript = typeof finished.transcript === 'string' ? finished.transcript : '';
      stats.lastChunks = finished.chunks.size;
      updateDiagnosticsPlayback({
        utteranceId: finished.utteranceId,
        responseCompletedAt: finished.responseCompletedAt,
        playbackCompleted: false,
        playbackCompletedAt: null,
        responseToPlaybackMs: null,
        cancellationReason: '',
      });
      finished.finishPending = true;
      pumpUtterance(finished);
      return;
    }
    if (action === 'cancel') {
      const id = typeof payload.utteranceId === 'string' ? payload.utteranceId : null;
      const reason = typeof payload.reason === 'string' ? payload.reason : 'cancelled';
      if (!id) {
        cancelCurrent(reason);
        return;
      }
      const matchesCurrent = current && current.utteranceId === id;
      const matchesPlaying = playing && playing.utteranceId === id;
      const matchesPumping = pumping && pumping.utteranceId === id;
      if (matchesCurrent && current) cancelPump(current);
      if (matchesPumping && pumping) cancelPump(pumping);
      if (matchesCurrent) current = null;
      if (matchesPumping) pumping = null;
      if (matchesPlaying) playing = null;
      if (matchesCurrent || matchesPlaying || matchesPumping) {
        stats.cancelled += 1;
        stats.lastReason = reason;
        stats.cancellationReason = reason;
        stats.playbackCompleted = false;
        diagnostics.recordInterruption({ at: now(), reason, component: 'live-speech-player', utteranceId: id });
        updateDiagnosticsPlayback({ utteranceId: id, cancellationReason: reason, playbackCompleted: false });
        diagnostics.setOwnership({ owner, allowed, utteranceId: id, playing: false, lastReason: reason, updatedAt: now() });
        if (engine) engine.flush(reason);
      } else {
        stats.ignoredLate += 1;
        stats.lastReason = 'late-cancel';
      }
      return;
    }
  }

  function setAllowed(next) {
    allowed = Boolean(next);
    diagnostics.setOwnership({ owner, allowed, updatedAt: now() });
    if (!allowed && (current || playing || pumping)) cancelCurrent('safety');
  }

  function stop(reason = 'stopped') {
    const had = Boolean(current || playing || pumping);
    const utteranceId = current?.utteranceId ?? playing?.utteranceId ?? pumping?.utteranceId ?? null;
    if (current) cancelPump(current);
    if (pumping && pumping !== current) cancelPump(pumping);
    current = null;
    pumping = null;
    playing = null;
    if (had) {
      stats.stopped += 1;
      stats.lastReason = reason;
      stats.cancellationReason = reason;
      stats.playbackCompleted = false;
      diagnostics.recordInterruption({ at: now(), reason, component: 'live-speech-player', utteranceId });
      updateDiagnosticsPlayback({ utteranceId, cancellationReason: reason, playbackCompleted: false });
    }
    if (had && engine) engine.flush(reason);
    diagnostics.setOwnership({ owner, allowed, playing: false, lastReason: had ? reason : diagnostics.snapshot().ownership.lastReason, updatedAt: now() });
  }

  function configure(next = {}) {
    const merged = normalizeEngineConfig({ ...engineConfig, ...next }, engineConfig);
    engineConfig = merged;
    if (engine) engine.configure(merged);
    return { ...engineConfig };
  }

  function setGain(gain) {
    const value = Number(gain);
    if (!Number.isFinite(value)) return false;
    outputGain = Math.min(1, Math.max(0, value));
    if (engine) engine.setGain(outputGain);
    return true;
  }

  function resetStats() {
    if (engine && typeof engine.resetStats === 'function') engine.resetStats();
    stats.started = 0;
    stats.played = 0;
    stats.blocked = 0;
    stats.cancelled = 0;
    stats.stopped = 0;
    stats.ignoredLate = 0;
    stats.receivedChunks = 0;
    stats.receivedBytes = 0;
    stats.receivedFrames = 0;
    stats.pushedFrames = 0;
    stats.receivedMs = 0;
    stats.playedMs = 0;
    stats.queuedMs = 0;
    stats.responseCompletedAt = null;
    stats.playbackCompletedAt = null;
    stats.responseToPlaybackMs = null;
    stats.playbackCompleted = false;
    stats.cancellationReason = '';
    return true;
  }

  return {
    owner,
    arm,
    handleEvent,
    setAllowed,
    stop,
    cancel: cancelCurrent,
    configure,
    setGain,
    getGain: () => outputGain,
    resetStats,
    getConfig: () => ({ ...engineConfig }),
    getEngineStats: () => (engine ? engine.getStats() : null),
    getContextState: () => (context ? { state: context.state ?? null, sampleRate: Number.isFinite(context.sampleRate) ? context.sampleRate : null } : null),
    diagnostics,
    setAllowedForTest: setAllowed,
    stats: () => {
      const engineStats = engine ? engine.getStats() : null;
      return {
        ...stats,
        allowed,
        activeUtteranceId: current ? current.utteranceId : null,
        playingUtteranceId: playing ? playing.utteranceId : null,
        queueFrames: pumping ? pumping.pendingFrames : null,
        engine: engineStats,
      };
    },
  };
}
