// Browser PCM playback engine shared by live speech and the Voice Lab.
//
// Preferred path: a dedicated AudioWorklet runs a bounded ring buffer on the
// audio rendering thread, resamples 24 kHz PCM to the context rate, applies a
// short gain ramp and reports real measured counters. It keeps consuming
// buffered audio while the main thread is busy rendering.
//
// Fallback path (older browsers, tests, or worklet load failure): the complete
// utterance is decoded on the main thread and played once with an
// AudioBufferSourceNode, matching the pre-Mission-024 behavior. Unmeasurable
// worklet-only counters are reported as null, never fabricated.

import { getSharedAudioDiagnostics } from './audio-diagnostics.js';

export const DEFAULT_ENGINE_CONFIG = {
  inputSampleRate: 24000,
  prebufferMs: 120,
  lowWaterMs: 40,
  highWaterMs: 800,
  capacityMs: 2000,
  rampMs: 6,
  adaptive: true,
  workletUrl: '/pcm-ring-player.worklet.js',
  workletProcessor: 'stagemind-pcm-ring-player',
  statsIntervalBlocks: 16,
};

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function clampNumber(value, fallback, min, max) {
  if (!finite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function msToFrames(ms, sampleRate) {
  if (!finite(ms) || !finite(sampleRate) || sampleRate <= 0) return 0;
  return Math.max(0, Math.round((ms / 1000) * sampleRate));
}

export function framesToMs(frames, sampleRate) {
  if (!finite(frames) || !finite(sampleRate) || sampleRate <= 0) return 0;
  return (frames / sampleRate) * 1000;
}

export function normalizeEngineConfig(input = {}, base = DEFAULT_ENGINE_CONFIG) {
  const prebufferMs = clampNumber(input.prebufferMs, base.prebufferMs, 0, 5000);
  const lowWaterMs = clampNumber(input.lowWaterMs, base.lowWaterMs, 0, 5000);
  const highWaterMs = Math.max(prebufferMs, clampNumber(input.highWaterMs, Math.max(base.highWaterMs, prebufferMs), prebufferMs, 10000));
  const capacityMs = Math.max(highWaterMs, clampNumber(input.capacityMs, Math.max(base.capacityMs, highWaterMs), highWaterMs, 20000));
  return {
    inputSampleRate: clampNumber(input.inputSampleRate, base.inputSampleRate, 8000, 192000),
    prebufferMs,
    lowWaterMs,
    highWaterMs,
    capacityMs,
    rampMs: clampNumber(input.rampMs, base.rampMs, 0, 50),
    adaptive: input.adaptive === undefined ? base.adaptive : input.adaptive !== false,
    workletUrl: typeof input.workletUrl === 'string' && input.workletUrl ? input.workletUrl : base.workletUrl,
    workletProcessor: typeof input.workletProcessor === 'string' && input.workletProcessor ? input.workletProcessor : base.workletProcessor,
    statsIntervalBlocks: Math.round(clampNumber(input.statsIntervalBlocks, base.statsIntervalBlocks, 1, 200)),
  };
}

// Pure bounded PCM buffer used by tests and offline analysis. The AudioWorklet
// processor mirrors this behavior with absolute frame indexes.
export function createPcmStreamBuffer(capacityFrames) {
  const capacity = Math.max(1, Math.floor(capacityFrames));
  const storage = new Float32Array(capacity);
  let baseAbs = 0;
  let endAbs = 0;
  let readAbs = 0;
  let overrunEvents = 0;
  let overrunFrames = 0;

  function sampleAt(abs) {
    if (abs < baseAbs || abs >= endAbs) return 0;
    return storage[abs % capacity];
  }

  function push(samples) {
    if (!samples || samples.length === 0) return 0;
    const input = samples instanceof Float32Array ? samples : Float32Array.from(samples);
    const newEnd = endAbs + input.length;
    const protectedStart = Math.max(baseAbs, Math.floor(readAbs));
    let dropped = 0;
    if (newEnd - protectedStart > capacity) {
      dropped = newEnd - capacity - protectedStart;
      baseAbs = protectedStart + dropped;
      overrunFrames += dropped;
      overrunEvents += 1;
      if (readAbs < baseAbs) readAbs = baseAbs;
    }
    for (let index = 0; index < input.length; index += 1) {
      storage[(endAbs + index) % capacity] = input[index];
    }
    endAbs += input.length;
    return dropped;
  }

  function availableFrames() {
    return Math.max(0, endAbs - readAbs);
  }

  function peek() {
    if (readAbs >= endAbs) return null;
    const s0 = sampleAt(Math.floor(readAbs));
    const s1 = sampleAt(Math.floor(readAbs) + 1);
    const frac = readAbs - Math.floor(readAbs);
    const value = s0 + (s1 - s0) * frac;
    return value;
  }

  function consume(frames, step = 1) {
    const output = new Float32Array(Math.max(0, Math.floor(frames)));
    let underrun = 0;
    let produced = 0;
    for (let index = 0; index < output.length; index += 1) {
      if (readAbs >= endAbs) {
        underrun += 1;
        continue;
      }
      output[index] = peek(step) ?? 0;
      readAbs += step;
      produced += 1;
    }
    return { output, produced, underrun };
  }

  return {
    capacityFrames: capacity,
    push,
    peek,
    consume,
    availableFrames,
    availableMs: (sampleRate) => framesToMs(availableFrames(), sampleRate),
    stats: () => ({
      capacityFrames: capacity,
      availableFrames: Math.max(0, endAbs - readAbs),
      baseAbs,
      endAbs,
      readAbs,
      overrunEvents,
      overrunFrames,
    }),
    reset() {
      baseAbs = 0;
      endAbs = 0;
      readAbs = 0;
      overrunEvents = 0;
      overrunFrames = 0;
    },
  };
}

export function resampleFloat32(input, inputRate, outputRate) {
  if (!finite(inputRate) || !finite(outputRate) || inputRate <= 0 || outputRate <= 0) return new Float32Array(0);
  if (!input || input.length === 0) return new Float32Array(0);
  if (inputRate === outputRate) return Float32Array.from(input);
  const ratio = inputRate / outputRate;
  const outputLength = Math.max(1, Math.floor(input.length / ratio));
  const output = new Float32Array(outputLength);
  for (let index = 0; index < outputLength; index += 1) {
    const position = index * ratio;
    const i0 = Math.floor(position);
    const i1 = Math.min(input.length - 1, i0 + 1);
    const frac = position - i0;
    output[index] = (input[i0] ?? 0) + ((input[i1] ?? input[i0] ?? 0) - (input[i0] ?? 0)) * frac;
  }
  return output;
}

export function computeLevelStats(samples) {
  if (!samples || samples.length === 0) return { peak: 0, rms: 0, samples: 0 };
  let peak = 0;
  let sumSquares = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const value = samples[index];
    const abs = Math.abs(value);
    if (abs > peak) peak = abs;
    sumSquares += value * value;
  }
  return { peak, rms: Math.sqrt(sumSquares / samples.length), samples: samples.length };
}

function toFloat32(samples) {
  if (!samples) return new Float32Array(0);
  if (samples instanceof Float32Array) return samples;
  if (samples instanceof Int16Array) {
    const output = new Float32Array(samples.length);
    for (let index = 0; index < samples.length; index += 1) output[index] = samples[index] / 32768;
    return output;
  }
  if (ArrayBuffer.isView(samples)) return Float32Array.from(samples);
  return Float32Array.from(samples);
}

const workletModulePromises = new WeakMap();

export function createAudioEngine(options = {}) {
  let config = normalizeEngineConfig(options.config ?? {}, DEFAULT_ENGINE_CONFIG);
  if (typeof options.workletUrl === 'string' && options.workletUrl) config.workletUrl = options.workletUrl;
  const diagnostics = options.diagnostics ?? getSharedAudioDiagnostics();
  const now = options.now ?? (() => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()));
  const AudioWorkletNodeCtor = options.AudioWorkletNode ?? (typeof globalThis !== 'undefined' ? globalThis.AudioWorkletNode : undefined);

  let context = null;
  let contextChecked = false;
  let mode = 'uninitialized';
  let initPromise = null;
  let workletNode = null;
  let channelGain = null;
  let desiredGain = 1;
  let queuedOps = [];
  let fallbackError = null;
  let disposed = false;
  let utteranceId = null;
  let utteranceInputRate = config.inputSampleRate;
  let playbackStartNotified = false;
  let lastWorkletStats = null;
  let workletPrev = { underrunEvents: 0, overrunFrames: 0, overrunEvents: 0, underrunFrames: 0 };
  const totals = {
    underrunEvents: 0,
    underrunFrames: 0,
    overrunEvents: 0,
    overrunFrames: 0,
    chunksReceived: 0,
    chunksPushed: 0,
    bytesPushed: 0,
    playbacksStarted: 0,
  };
  const fallback = {
    utteranceId: null,
    inputSampleRate: config.inputSampleRate,
    chunks: [],
    frames: 0,
    chunksReceived: 0,
    totalFrames: 0,
    playedFrames: 0,
    state: 'idle',
    playingSource: null,
    sources: new Set(),
    sourcePeak: 0,
    sourceSquares: 0,
    sourceSamples: 0,
  };

  function resolveContext() {
    if (contextChecked) return context;
    contextChecked = true;
    let candidate = null;
    if (typeof options.audioContext === 'function') {
      try {
        candidate = options.audioContext();
      } catch {
        candidate = null;
      }
    } else if (options.audioContext) {
      candidate = options.audioContext;
    } else if (typeof globalThis !== 'undefined') {
      const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (Ctor) {
        try {
          candidate = new Ctor();
        } catch {
          candidate = null;
        }
      }
    }
    context = candidate ?? null;
    return context;
  }

  function contextInfo() {
    const ctx = resolveContext();
    if (!ctx) {
      return {
        available: false,
        state: null,
        sampleRate: null,
        baseLatencyMs: null,
        outputLatencyMs: null,
      };
    }
    const baseLatency = finite(ctx.baseLatency) ? ctx.baseLatency * 1000 : null;
    const outputLatency = finite(ctx.outputLatency) ? ctx.outputLatency * 1000 : null;
    return {
      available: true,
      state: typeof ctx.state === 'string' ? ctx.state : null,
      sampleRate: finite(ctx.sampleRate) && ctx.sampleRate > 0 ? ctx.sampleRate : null,
      baseLatencyMs: baseLatency,
      outputLatencyMs: outputLatency,
    };
  }

  function supportsWorklet(ctx) {
    return Boolean(
      ctx
      && config.workletProcessor
      && ctx.audioWorklet
      && typeof ctx.audioWorklet.addModule === 'function'
      && typeof AudioWorkletNodeCtor === 'function'
      && options.preferWorklet !== false,
    );
  }

  function workletProcessorOptions() {
    return {
      inputSampleRate: config.inputSampleRate,
      prebufferMs: config.prebufferMs,
      lowWaterMs: config.lowWaterMs,
      highWaterMs: config.highWaterMs,
      capacityMs: config.capacityMs,
      rampMs: config.rampMs,
      adaptive: config.adaptive,
      statsIntervalBlocks: config.statsIntervalBlocks,
    };
  }

  function postWorklet(message) {
    if (!workletNode || !workletNode.port || typeof workletNode.port.postMessage !== 'function') return false;
    try {
      workletNode.port.postMessage(message);
      return true;
    } catch {
      return false;
    }
  }

  function enqueueWorklet(message) {
    queuedOps.push(message);
    if (queuedOps.length > 2000) queuedOps = queuedOps.slice(-2000);
    if (!initPromise) void ensureReady();
  }

  function handleWorkletMessage(event) {
    const data = event && typeof event === 'object' ? event.data : null;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'stats' && data.stats && typeof data.stats === 'object') {
      const stats = data.stats;
      const prev = workletPrev;
      const underrunEvents = finite(stats.underrunEvents) ? Math.max(0, stats.underrunEvents) : 0;
      const underrunFrames = finite(stats.underrunFrames) ? Math.max(0, stats.underrunFrames) : 0;
      const overrunEvents = finite(stats.overrunEvents) ? Math.max(0, stats.overrunEvents) : 0;
      const overrunFrames = finite(stats.overrunFrames) ? Math.max(0, stats.overrunFrames) : 0;
      totals.underrunEvents += Math.max(0, underrunEvents - prev.underrunEvents);
      totals.underrunFrames += Math.max(0, underrunFrames - prev.underrunFrames);
      totals.overrunEvents += Math.max(0, overrunEvents - prev.overrunEvents);
      totals.overrunFrames += Math.max(0, overrunFrames - prev.overrunFrames);
      workletPrev = { underrunEvents, underrunFrames, overrunEvents, overrunFrames };
      lastWorkletStats = { ...stats };
      if (Array.isArray(stats.waveform)) lastWorkletStats.waveform = stats.waveform.slice(-128);
      const producedOutput = (finite(stats.outputFramesSinceStart) && stats.outputFramesSinceStart > 0)
        || (stats.state === 'playing')
        || (stats.state === 'ended' && finite(stats.framesReceived) && stats.framesReceived > 0);
      if (producedOutput && !playbackStartNotified) {
        playbackStartNotified = true;
        totals.playbacksStarted += 1;
        const at = now();
        diagnostics.recordPlaybackStarted({ utteranceId, at });
        try {
          options.onPlaybackStart?.({ utteranceId, at, engine: 'worklet' });
        } catch {
          // Observation callbacks cannot break audio.
        }
      }
      if ((stats.state === 'ended' || stats.state === 'idle' || stats.state === 'finished') && playbackStartNotified) {
        playbackStartNotified = false;
        diagnostics.recordPlaybackEnded({ utteranceId, at: now() });
        try {
          options.onPlaybackEnd?.({ utteranceId, engine: 'worklet' });
        } catch {
          // ignore
        }
      }
      diagnostics.updateEngine(getStats(), { at: now() });
      try {
        options.onStats?.(getStats());
      } catch {
        // ignore
      }
      return;
    }
    if (data.type === 'interruption') {
      diagnostics.recordInterruption({
        at: finite(data.at) ? data.at : now(),
        reason: data.reason ?? 'underrun',
        component: data.component ?? 'pcm-ring-player',
        utteranceId: typeof data.utteranceId === 'string' ? data.utteranceId : utteranceId,
        count: finite(data.count) ? data.count : 1,
      });
      try {
        options.onInterruption?.({ reason: data.reason ?? 'underrun', component: data.component ?? 'pcm-ring-player', utteranceId });
      } catch {
        // ignore
      }
    }
  }

  function fallbackOp(op) {
    if (!op || typeof op !== 'object') return;
    if (op.type === 'reset') {
      fallbackUtterance(op.utteranceId ?? null, op.inputSampleRate ?? config.inputSampleRate);
      return;
    }
    if (op.type === 'push') {
      fallbackPush(op.samples);
      return;
    }
    if (op.type === 'finish') {
      fallbackFinish();
      return;
    }
    if (op.type === 'flush') {
      fallbackFlush(op.reason ?? 'flush');
      return;
    }
    if (op.type === 'configure') {
      return;
    }
  }

  function ensureReady() {
    if (disposed) return Promise.resolve(false);
    if (mode === 'worklet' && workletNode) return Promise.resolve(true);
    if (initPromise) return initPromise;
    const ctx = resolveContext();
    if (!ctx) {
      mode = 'unavailable';
      return Promise.resolve(false);
    }
    if (!supportsWorklet(ctx)) {
      mode = 'fallback';
      const pending = queuedOps.splice(0, queuedOps.length);
      for (const op of pending) fallbackOp(op);
      return Promise.resolve(false);
    }
    mode = 'initializing';
    initPromise = (async () => {
      try {
        let modulePromise = workletModulePromises.get(ctx.audioWorklet);
        if (!modulePromise) {
          modulePromise = ctx.audioWorklet.addModule(config.workletUrl);
          workletModulePromises.set(ctx.audioWorklet, modulePromise);
        }
        await modulePromise;
        const node = new AudioWorkletNodeCtor(ctx, config.workletProcessor, {
          numberOfInputs: 0,
          numberOfOutputs: 1,
          outputChannelCount: [1],
          processorOptions: workletProcessorOptions(),
        });
        if (node.port) node.port.onmessage = handleWorkletMessage;
        if (typeof ctx.createGain === 'function') {
          channelGain = ctx.createGain();
          channelGain.gain.value = desiredGain;
          node.connect(channelGain);
          channelGain.connect(ctx.destination);
        } else {
          node.connect(ctx.destination);
        }
        workletNode = node;
        mode = 'worklet';
        const pending = queuedOps.splice(0, queuedOps.length);
        for (const op of pending) postWorklet(op);
        return true;
      } catch (error) {
        fallbackError = error instanceof Error ? error.message : String(error);
        mode = 'fallback';
        workletNode = null;
        const pending = queuedOps.splice(0, queuedOps.length);
        for (const op of pending) fallbackOp(op);
        return false;
      } finally {
        initPromise = null;
        try {
          options.onReady?.({ mode, worklet: mode === 'worklet' });
        } catch {
          // ignore
        }
      }
    })();
    return initPromise;
  }

  function ensureMode() {
    const ctx = resolveContext();
    if (!ctx) {
      mode = 'unavailable';
      return 'unavailable';
    }
    if (mode === 'uninitialized') {
      if (supportsWorklet(ctx)) {
        mode = 'initializing';
        void ensureReady();
      } else {
        mode = 'fallback';
      }
    }
    return mode;
  }

  function fallbackUtterance(nextId, inputRate) {
    fallbackFlush('reset', true);
    fallback.utteranceId = nextId;
    fallback.inputSampleRate = inputRate;
    fallback.chunks = [];
    fallback.frames = 0;
    fallback.totalFrames = 0;
    fallback.playedFrames = 0;
    fallback.chunksReceived = 0;
    fallback.state = 'prebuffering';
    fallback.sourcePeak = 0;
    fallback.sourceSquares = 0;
    fallback.sourceSamples = 0;
    playbackStartNotified = false;
  }

  function fallbackPush(samples) {
    const input = toFloat32(samples);
    if (input.length === 0) return;
    fallback.chunks.push(input);
    fallback.frames += input.length;
    fallback.totalFrames += input.length;
    fallback.chunksReceived += 1;
    for (let index = 0; index < input.length; index += 1) {
      const value = input[index];
      const abs = Math.abs(value);
      if (abs > fallback.sourcePeak) fallback.sourcePeak = abs;
      fallback.sourceSquares += value * value;
    }
    fallback.sourceSamples += input.length;
  }

  function fallbackFinish() {
    const ctx = resolveContext();
    if (!ctx || fallback.chunks.length === 0) {
      fallback.state = 'idle';
      return false;
    }
    const total = new Float32Array(fallback.frames);
    let offset = 0;
    for (const chunk of fallback.chunks) {
      total.set(chunk, offset);
      offset += chunk.length;
    }
    fallback.chunks = [];
    const token = fallback.utteranceId ?? utteranceId;
    try {
      const audioBuffer = ctx.createBuffer(1, total.length, fallback.inputSampleRate);
      const channel = audioBuffer.getChannelData(0);
      channel.set(total);
      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      if (typeof ctx.createGain === 'function') {
        const gain = ctx.createGain();
        const t0 = finite(ctx.currentTime) ? ctx.currentTime : 0;
        const rampSeconds = config.rampMs / 1000;
        gain.gain.setValueAtTime(rampSeconds > 0 ? 0 : desiredGain, t0);
        if (rampSeconds > 0) gain.gain.linearRampToValueAtTime(desiredGain, t0 + rampSeconds);
        source.connect(gain);
        if (channelGain) {
          gain.connect(channelGain);
        } else {
          gain.connect(ctx.destination);
        }
        fallback.gainNode = gain;
      } else {
        source.connect(ctx.destination);
      }
      source.onended = () => {
        fallback.sources.delete(source);
        if (fallback.playingSource === source) {
          fallback.playingSource = null;
          fallback.state = 'ended';
          if (playbackStartNotified) {
            playbackStartNotified = false;
            diagnostics.recordPlaybackEnded({ utteranceId: token, at: now() });
            try {
              options.onPlaybackEnd?.({ utteranceId: token, engine: 'fallback' });
            } catch {
              // ignore
            }
          }
        }
      };
      fallback.playingSource = source;
      fallback.sources.add(source);
      fallback.playedFrames = total.length;
      fallback.state = 'playing';
      totals.playbacksStarted += 1;
      source.start();
      if (!playbackStartNotified) {
        playbackStartNotified = true;
        const at = now();
        diagnostics.recordPlaybackStarted({ utteranceId: token, at });
        try {
          options.onPlaybackStart?.({ utteranceId: token, at, engine: 'fallback' });
        } catch {
          // ignore
        }
      }
      return true;
    } catch (error) {
      fallbackError = error instanceof Error ? error.message : String(error);
      fallback.state = 'idle';
      return false;
    }
  }

  function fallbackFlush(reason, silent = false) {
    for (const source of [...fallback.sources]) {
      try {
        source.stop();
      } catch {
        // already stopped
      }
    }
    fallback.sources.clear();
    if (fallback.gainNode) {
      try {
        fallback.gainNode.disconnect();
      } catch {
        // ignore
      }
      fallback.gainNode = null;
    }
    const wasActive = fallback.playingSource !== null || fallback.chunks.length > 0;
    fallback.playingSource = null;
    fallback.chunks = [];
    fallback.frames = 0;
    fallback.state = 'idle';
    if (!silent && wasActive) {
      fallback.lastFlushReason = reason;
    }
    playbackStartNotified = false;
  }

  function arm() {
    const ctx = resolveContext();
    if (ctx && typeof ctx.resume === 'function') {
      try {
        const started = ctx.resume();
        if (started && typeof started.catch === 'function') started.catch(() => {});
      } catch {
        // Autoplay policy may refuse until a later gesture.
      }
    }
    if (ctx && mode === 'uninitialized') {
      if (supportsWorklet(ctx)) {
        mode = 'initializing';
        void ensureReady();
      } else {
        mode = 'fallback';
      }
    }
    return ctx;
  }

  function startUtterance(input = {}) {
    const selected = ensureMode();
    utteranceId = typeof input.utteranceId === 'string' && input.utteranceId ? input.utteranceId : null;
    utteranceInputRate = finite(input.inputSampleRate) && input.inputSampleRate > 0
      ? Math.round(input.inputSampleRate)
      : config.inputSampleRate;
    playbackStartNotified = false;
    workletPrev = { underrunEvents: 0, underrunFrames: 0, overrunEvents: 0, overrunFrames: 0 };
    lastWorkletStats = null;
    if (selected === 'unavailable') return false;
    if (selected === 'fallback') {
      fallbackUtterance(utteranceId, utteranceInputRate);
      return true;
    }
    const message = {
      type: 'reset',
      utteranceId,
      inputSampleRate: utteranceInputRate,
      config: { ...config, inputSampleRate: utteranceInputRate },
    };
    if (mode === 'worklet' && workletNode) {
      postWorklet(message);
      if (desiredGain !== 1) postWorklet({ type: 'setGain', gain: desiredGain });
    } else {
      enqueueWorklet(message);
      if (desiredGain !== 1) enqueueWorklet({ type: 'setGain', gain: desiredGain });
    }
    return true;
  }

  function pushPcm(samples) {
    const input = toFloat32(samples);
    if (input.length === 0) return false;
    totals.chunksPushed += 1;
    totals.bytesPushed += input.length * 4;
    if (mode === 'worklet' || mode === 'initializing') {
      const message = { type: 'push', samples: input };
      if (mode === 'worklet' && workletNode) postWorklet(message);
      else enqueueWorklet(message);
      return true;
    }
    if (mode === 'fallback') {
      fallbackPush(input);
      return true;
    }
    return false;
  }

  function finishUtterance() {
    if (mode === 'worklet' || mode === 'initializing') {
      const message = { type: 'finish' };
      if (mode === 'worklet' && workletNode) postWorklet(message);
      else enqueueWorklet(message);
      return true;
    }
    if (mode === 'fallback') return fallbackFinish();
    return false;
  }

  function flush(reason = 'flush') {
    totals.chunksReceived = 0;
    if (mode === 'worklet' || mode === 'initializing') {
      if (mode === 'worklet' && workletNode) postWorklet({ type: 'flush', reason });
      else enqueueWorklet({ type: 'flush', reason });
      return true;
    }
    if (mode === 'fallback') {
      fallbackFlush(reason);
      return true;
    }
    return false;
  }

  function configure(next = {}) {
    config = normalizeEngineConfig({ ...config, ...next }, config);
    if (mode === 'worklet' && workletNode) {
      postWorklet({ type: 'configure', config: { ...config, inputSampleRate: utteranceInputRate } });
    } else if (mode === 'initializing') {
      queuedOps.push({ type: 'configure', config: { ...config, inputSampleRate: utteranceInputRate } });
    }
    return { ...config };
  }

  function setGain(gain) {
    if (!finite(gain)) return false;
    const value = Math.min(1, Math.max(0, gain));
    desiredGain = value;
    if (channelGain && channelGain.gain) {
      try {
        channelGain.gain.value = value;
      } catch {
        // ignore
      }
    }
    if (mode === 'worklet' && workletNode) postWorklet({ type: 'setGain', gain: value });
    else if (mode === 'initializing') enqueueWorklet({ type: 'setGain', gain: value });
    return true;
  }

  function getStats() {
    const ctx = resolveContext();
    const contextSnapshot = contextInfo();
    const base = {
      mode,
      worklet: mode === 'worklet',
      workletAvailable: supportsWorklet(ctx),
      context: contextSnapshot,
      config: { ...config },
      inputSampleRate: utteranceInputRate,
      outputSampleRate: contextSnapshot.sampleRate,
      chunksPushed: totals.chunksPushed,
      bytesPushed: totals.bytesPushed,
      playbacksStarted: totals.playbacksStarted,
      workletStats: mode === 'worklet' && lastWorkletStats !== null,
      fallbackError,
      bufferCapacityMs: config.capacityMs,
      prebufferMs: config.prebufferMs,
      lowWaterMs: config.lowWaterMs,
      highWaterMs: config.highWaterMs,
    };
    if (mode === 'worklet' && lastWorkletStats) {
      const stats = lastWorkletStats;
      return {
        ...base,
        state: typeof stats.state === 'string' ? stats.state : 'idle',
        inputSampleRate: finite(stats.inputSampleRate) ? stats.inputSampleRate : utteranceInputRate,
        occupancyMs: finite(stats.occupancyMs) ? stats.occupancyMs : null,
        occupancyFrames: finite(stats.occupancyFrames) ? stats.occupancyFrames : null,
        maxOccupancyMs: finite(stats.maxOccupancyMs) ? stats.maxOccupancyMs : null,
        averageOccupancyMs: finite(stats.averageOccupancyMs) ? stats.averageOccupancyMs : null,
        adaptivePrebufferMs: finite(stats.prebufferMs) ? stats.prebufferMs : config.prebufferMs,
        underrunEvents: totals.underrunEvents,
        underrunFrames: totals.underrunFrames,
        overrunEvents: totals.overrunEvents,
        overrunFrames: totals.overrunFrames,
        droppedChunks: totals.overrunEvents,
        peak: finite(stats.peak) ? stats.peak : null,
        rms: finite(stats.rms) ? stats.rms : null,
        waveform: Array.isArray(stats.waveform) ? stats.waveform : null,
        driftMs: finite(stats.driftMs) ? stats.driftMs : null,
        latencyMs: finite(stats.latencyMs) ? stats.latencyMs : null,
        chunksReceived: finite(stats.chunksReceived) ? stats.chunksReceived : null,
        framesReceived: finite(stats.framesReceived) ? stats.framesReceived : null,
        consumedInputFrames: finite(stats.consumedInputFrames) ? stats.consumedInputFrames : null,
        outputFramesSinceStart: finite(stats.outputFramesSinceStart) ? stats.outputFramesSinceStart : null,
        receivedMs: finite(stats.framesReceived) && finite(stats.inputSampleRate) && stats.inputSampleRate > 0
          ? (stats.framesReceived / stats.inputSampleRate) * 1000
          : null,
        playedMs: finite(stats.consumedInputFrames) && finite(stats.inputSampleRate) && stats.inputSampleRate > 0
          ? (stats.consumedInputFrames / stats.inputSampleRate) * 1000
          : null,
        finished: stats.state === 'ended',
      };
    }
    const fallbackPeak = fallback.sourceSamples > 0 ? fallback.sourcePeak : null;
    const fallbackRms = fallback.sourceSamples > 0 ? Math.sqrt(fallback.sourceSquares / fallback.sourceSamples) : null;
    return {
      ...base,
      state: fallback.state,
      occupancyMs: null,
      occupancyFrames: null,
      maxOccupancyMs: null,
      averageOccupancyMs: null,
      adaptivePrebufferMs: null,
      underrunEvents: null,
      underrunFrames: null,
      overrunEvents: null,
      overrunFrames: null,
      droppedChunks: null,
      peak: null,
      rms: null,
      waveform: null,
      driftMs: null,
      latencyMs: null,
      chunksReceived: fallback.chunksReceived,
      framesReceived: fallback.totalFrames,
      consumedInputFrames: fallback.playedFrames,
      outputFramesSinceStart: fallback.playedFrames,
      receivedMs: fallback.inputSampleRate > 0 ? framesToMs(fallback.totalFrames, fallback.inputSampleRate) : null,
      playedMs: fallback.inputSampleRate > 0 ? framesToMs(fallback.playedFrames, fallback.inputSampleRate) : null,
      bufferedMs: fallback.inputSampleRate > 0 ? framesToMs(fallback.frames, fallback.inputSampleRate) : 0,
      sourcePeak: fallbackPeak,
      sourceRms: fallbackRms,
      finished: fallback.state === 'ended',
    };
  }

  function resetStats() {
    totals.underrunEvents = 0;
    totals.underrunFrames = 0;
    totals.overrunEvents = 0;
    totals.overrunFrames = 0;
    totals.chunksReceived = 0;
    totals.chunksPushed = 0;
    totals.bytesPushed = 0;
    totals.playbacksStarted = 0;
    workletPrev = { underrunEvents: 0, underrunFrames: 0, overrunEvents: 0, overrunFrames: 0 };
    lastWorkletStats = null;
    if (mode === 'worklet' && workletNode) postWorklet({ type: 'resetStats' });
  }

  function dispose() {
    disposed = true;
    flush('dispose');
    for (const source of [...fallback.sources]) {
      try {
        source.stop();
      } catch {
        // ignore
      }
    }
    if (workletNode) {
      try {
        workletNode.disconnect();
      } catch {
        // ignore
      }
      workletNode = null;
    }
    if (channelGain) {
      try {
        channelGain.disconnect();
      } catch {
        // ignore
      }
      channelGain = null;
    }
  }

  return {
    arm,
    ensureReady,
    startUtterance,
    pushPcm,
    finishUtterance,
    flush,
    stop: flush,
    configure,
    setGain,
    getStats,
    getConfig: () => ({ ...config }),
    resetStats,
    dispose,
    getContext: () => resolveContext(),
    getMode: () => mode,
  };
}
