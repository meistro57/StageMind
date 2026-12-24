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

import { createAudioEngine, normalizeEngineConfig } from './audio-engine.js';
import { getSharedAudioDiagnostics } from './audio-diagnostics.js';

export function liveSpeechAllowedState(state) {
  if (!state || typeof state !== 'object') return false;
  if (state.stopped === true || state.muted === true) return false;
  return ['slides', 'discuss', 'explore', 'break', 'demo', 'eli'].includes(state.mode ?? '');
}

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
  const diagnostics = options.diagnostics ?? getSharedAudioDiagnostics();
  const now = options.now ?? (() => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()));
  let allowed = false;
  let context = null;
  let engine = null;
  let outputGain = 1;
  let current = null;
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
  };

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
      },
      onPlaybackEnd: ({ utteranceId, at }) => {
        if (playing && playing.utteranceId === utteranceId) playing = null;
        diagnostics.setOwnership({
          owner,
          utteranceId,
          playing: false,
          allowed,
          updatedAt: at,
        });
      },
      onStats: () => {
        // The engine publishes its own diagnostics snapshot; the player does not
        // duplicate or invent values.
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

  function cancelCurrent(reason) {
    const had = Boolean(current || playing);
    const utteranceId = current?.utteranceId ?? playing?.utteranceId ?? null;
    current = null;
    if (had && engine) engine.flush(reason);
    playing = null;
    if (had) {
      stats.cancelled += 1;
      stats.lastReason = reason;
      diagnostics.recordInterruption({ at: now(), reason, component: 'live-speech-player', utteranceId });
    }
    diagnostics.setOwnership({ owner, allowed, playing: false, lastReason: had ? reason : diagnostics.snapshot().ownership.lastReason, updatedAt: now() });
    return had;
  }

  function pushOrderedSamples(utterance, seq, data) {
    const samples = decodeBase64Pcm16Chunk(data);
    if (!samples) return false;
    if (!utterance.engineStarted) {
      const started = getEngine().startUtterance({
        utteranceId: utterance.utteranceId,
        inputSampleRate: utterance.rate,
      });
      utterance.engineStarted = started;
    }
    if (utterance.engineStarted) getEngine().pushPcm(samples);
    utterance.pushed += 1;
    return true;
  }

  function drainReadyChunks(utterance) {
    while (utterance.nextSeq < 400 && utterance.chunks.has(utterance.nextSeq)) {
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
      if (current || playing) {
        const previousId = current?.utteranceId ?? playing?.utteranceId ?? null;
        current = null;
        if (engine) engine.flush('superseded');
        playing = null;
        diagnostics.recordInterruption({ at: now(), reason: 'superseded', component: 'live-speech-player', utteranceId: previousId });
      }
      stats.started += 1;
      const utteranceId = typeof payload.utteranceId === 'string' ? payload.utteranceId : '';
      const rate = Number.isFinite(payload.rate) && payload.rate > 0 ? payload.rate : 24000;
      current = {
        utteranceId,
        owner: payload.owner ?? null,
        sessionGeneration: Number.isInteger(payload.sessionGeneration) ? payload.sessionGeneration : 0,
        format: payload.format === 'audio/pcm' ? 'audio/pcm' : 'audio/pcm',
        rate,
        chunkCount: Number.isInteger(payload.chunkCount) ? payload.chunkCount : 0,
        chunks: new Map(),
        nextSeq: 0,
        ended: false,
        transcript: typeof payload.transcript === 'string' ? payload.transcript : '',
        engineStarted: false,
        pushed: 0,
        arrivedAt: now(),
      };
      if (!utteranceId) {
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
      return;
    }
    if (action === 'chunk') {
      if (!allowed) {
        stats.ignoredLate += 1;
        stats.lastReason = 'safety';
        return;
      }
      if (!current || current.ended || current.utteranceId !== payload.utteranceId) {
        stats.ignoredLate += 1;
        stats.lastReason = 'late-chunk';
        return;
      }
      const seq = payload.seq;
      const bytes = typeof payload.data === 'string' ? Math.floor((payload.data.length * 3) / 4) : 0;
      const duplicate = Number.isInteger(seq) && current.chunks.has(seq);
      if (!Number.isInteger(seq) || seq < 0 || seq >= 400 || typeof payload.data !== 'string' || duplicate) {
        stats.ignoredLate += 1;
        stats.lastReason = 'invalid-or-duplicate-chunk';
        diagnostics.recordChunkArrival({
          at: now(),
          seq: Number.isInteger(seq) ? seq : null,
          bytes,
          utteranceId: current.utteranceId,
          duplicate,
        });
        return;
      }
      current.chunks.set(seq, payload.data);
      diagnostics.recordChunkArrival({ at: now(), seq, bytes, utteranceId: current.utteranceId });
      drainReadyChunks(current);
      return;
    }
    if (action === 'end') {
      if (!allowed) {
        if (current && current.utteranceId === payload.utteranceId) current = null;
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
        stats.blocked += 1;
        stats.lastReason = orderedSeqs.length === 0 ? 'no-chunks' : 'no-audio-context';
        diagnostics.setOwnership({ owner, allowed, utteranceId: finished.utteranceId, playing: false, lastReason: stats.lastReason, updatedAt: now() });
        return;
      }
      stats.lastUtteranceId = finished.utteranceId;
      stats.lastTranscript = typeof finished.transcript === 'string' ? finished.transcript : '';
      stats.lastChunks = finished.chunks.size;
      getEngine().finishUtterance();
      playing = { utteranceId: finished.utteranceId };
      diagnostics.setOwnership({ owner, sessionGeneration: finished.sessionGeneration, utteranceId: finished.utteranceId, playing: true, allowed, lastReason: '', updatedAt: now() });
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
      if (matchesCurrent) current = null;
      if (matchesPlaying) playing = null;
      if (matchesCurrent || matchesPlaying) {
        if (engine) engine.flush(reason);
        stats.cancelled += 1;
        stats.lastReason = reason;
        diagnostics.recordInterruption({ at: now(), reason, component: 'live-speech-player', utteranceId: id });
        diagnostics.setOwnership({ owner, allowed, utteranceId: id, playing: false, lastReason: reason, updatedAt: now() });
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
    if (!allowed && (current || playing)) cancelCurrent('safety');
  }

  function stop(reason = 'stopped') {
    const had = Boolean(current || playing);
    const utteranceId = current?.utteranceId ?? playing?.utteranceId ?? null;
    current = null;
    playing = null;
    if (had && engine) engine.flush(reason);
    if (had) {
      stats.stopped += 1;
      stats.lastReason = reason;
      diagnostics.recordInterruption({ at: now(), reason, component: 'live-speech-player', utteranceId });
    }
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
        engine: engineStats,
      };
    },
  };
}
