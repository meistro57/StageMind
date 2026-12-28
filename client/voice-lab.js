// Voice Diagnostics Lab: Director workspace for measuring audio output integrity.
//
// Pure helpers are exported for offline Node tests. `mountVoiceLab` is the
// browser controller and only uses real measurements from Web Audio, media
// events, timers and Performance APIs. Missing capabilities render as
// "(unavailable)" rather than optimistic zeroes.

import { createLiveSpeechPlayer } from './live-speech-player.js';
import { getSharedAudioDiagnostics, redactDiagnosticText, sanitizeDiagnosticValue } from './audio-diagnostics.js';
import { createSyntheticPcmChunks, createSpeechFixture, fixtureSummary } from './audio-fixtures.js';
import { planChunkDelivery } from './audio-simulator.js';
import { createAudioMixGraph, createChannelMixPlan } from './audio-mixer.js';

export const VOICE_LAB_SCHEMA = 'stagemind.voice-lab-report';

export function formatMetricValue(value, unit = '', options = {}) {
  if (value === null || value === undefined) return '(unavailable)';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '(unavailable)';
    const digits = Number.isInteger(options.digits) ? options.digits : unit === 'ms' ? 1 : unit === 'Hz' ? 0 : 2;
    const rounded = Math.round(value * 10 ** digits) / 10 ** digits;
    const text = digits === 0 || Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(digits);
    return unit ? `${text} ${unit}` : text;
  }
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value === 'string') return value;
  return '(unavailable)';
}

export function computeCorrelation(pairs) {
  const clean = (Array.isArray(pairs) ? pairs : []).filter(
    (pair) => Array.isArray(pair) && Number.isFinite(pair[0]) && Number.isFinite(pair[1]),
  );
  if (clean.length < 2) return null;
  const n = clean.length;
  const meanX = clean.reduce((sum, pair) => sum + pair[0], 0) / n;
  const meanY = clean.reduce((sum, pair) => sum + pair[1], 0) / n;
  let numerator = 0;
  let denomX = 0;
  let denomY = 0;
  for (const [x, y] of clean) {
    const dx = x - meanX;
    const dy = y - meanY;
    numerator += dx * dy;
    denomX += dx * dx;
    denomY += dy * dy;
  }
  const denominator = Math.sqrt(denomX * denomY);
  if (!Number.isFinite(denominator) || denominator <= 1e-12) return null;
  return { value: Math.max(-1, Math.min(1, numerator / denominator)), samples: n };
}

function metric(value, unit, source, note) {
  const available = value !== null && value !== undefined && (typeof value !== 'number' || Number.isFinite(value));
  return {
    available,
    value: available ? value : null,
    unit: unit || null,
    source: available ? source : 'unavailable',
    ...(note ? { note } : {}),
  };
}

export function buildVoiceLabReport(input = {}) {
  const snapshot = input.snapshot ?? {};
  const engine = snapshot.engine ?? input.engine ?? null;
  const performance = input.performance ?? {};
  const capabilities = input.capabilities ?? {};
  const arrivals = snapshot.chunkArrivals ?? {};
  const interruptions = snapshot.interruptions ?? {};
  const ownership = snapshot.ownership ?? {};
  const latency = snapshot.latency ?? {};
  const files = Array.isArray(input.fixtures) ? input.fixtures : [];
  const activeTest = input.activeTest ?? null;
  const narration = input.narration ?? null;
  const microphone = input.microphone ?? null;
  const playback = snapshot.playback ?? input.playback ?? {};
  const production = input.productionDiagnostics ?? {};
  const delegation = input.delegation ?? production.delegation ?? snapshot.delegation ?? {};
  const engineSource = input.engineSource ?? production.engineSource ?? null;
  const productionMic = production.microphone ?? input.productionMicrophone ?? null;
  const localMic = microphone ?? {};
  const micMetrics = productionMic?.metrics ?? {};
  const micIntervals = micMetrics.intervalMs ?? {};
  const micVad = productionMic?.vad ?? localMic.vad ?? {};
  const micVoice = production.voice ?? production.voiceSession ?? {};
  const micSession = production.session ?? null;
  const micConstraints = productionMic?.constraints ?? {};
  const micActive = productionMic ? Boolean(productionMic.active) : Boolean(localMic.active);
  const micTransmitting = productionMic ? Boolean(productionMic.transmitting) : Boolean(localMic.transmitting);
  const micPeak = Number.isFinite(micMetrics.peak) ? micMetrics.peak : localMic.peak ?? null;
  const micRms = Number.isFinite(micMetrics.rms) ? micMetrics.rms : localMic.rms ?? null;
  const micClip = productionMic ? Boolean(micMetrics.clippingChunks > 0) : Boolean(localMic.clipping);
  const micSampleRate = productionMic?.sampleRate ?? (Number.isFinite(localMic.sampleRate) ? localMic.sampleRate : null);
  const micChannels = productionMic?.channels ?? (Number.isFinite(localMic.channelCount) ? localMic.channelCount : (Number.isFinite(localMic.channels) ? localMic.channels : null));
  const packetTiming = {
    chunks: metric(Number.isFinite(micMetrics.chunks) ? micMetrics.chunks : localMic.chunksSent ?? null, '', 'measured'),
    bytes: metric(Number.isFinite(micMetrics.bytes) ? micMetrics.bytes : localMic.bytesSent ?? null, 'bytes', 'measured'),
    durationMs: metric(Number.isFinite(micMetrics.durationMs) ? micMetrics.durationMs : null, 'ms', 'measured'),
    lastIntervalMs: metric(micIntervals.last ?? localMic.lastIntervalMs ?? null, 'ms', 'measured'),
    averageIntervalMs: metric(micIntervals.average ?? localMic.averageIntervalMs ?? null, 'ms', 'measured'),
    minIntervalMs: metric(micIntervals.min ?? localMic.minIntervalMs ?? null, 'ms', 'measured'),
    maxIntervalMs: metric(micIntervals.max ?? localMic.maxIntervalMs ?? null, 'ms', 'measured'),
    jitterMs: metric(micIntervals.jitter ?? null, 'ms', 'measured'),
    droppedChunks: metric(Number.isFinite(micMetrics.droppedChunks) ? micMetrics.droppedChunks : localMic.packetsDropped ?? null, '', 'measured'),
    duplicateChunks: metric(Number.isFinite(micMetrics.duplicateChunks) ? micMetrics.duplicateChunks : null, '', 'measured'),
  };
  const inputRate = Number.isFinite(engine?.inputSampleRate) && engine.inputSampleRate > 0 ? engine.inputSampleRate : 24000;
  const receivedMs = metric(
    Number.isFinite(engine?.receivedMs) ? engine.receivedMs
      : Number.isFinite(engine?.framesReceived) ? (engine.framesReceived / inputRate) * 1000
        : Number.isFinite(playback.receivedMs) ? playback.receivedMs : null,
    'ms',
    'measured',
  );
  const playedMs = metric(
    Number.isFinite(engine?.playedMs) ? engine.playedMs
      : Number.isFinite(engine?.consumedInputFrames) ? (engine.consumedInputFrames / inputRate) * 1000
        : Number.isFinite(playback.playedMs) ? playback.playedMs : null,
    'ms',
    'measured',
  );
  const remoteTrack = production.remoteMediaTrack ?? playback.remoteMediaTrack ?? null;
  const jitterSource = activeTest?.kind === 'pcm' && Number(activeTest?.jitterMs) > 0 ? 'simulated' : 'measured';
  const report = {
    schema: VOICE_LAB_SCHEMA,
    schemaVersion: 1,
    generatedAt: new Date(input.generatedAt ?? Date.now()).toISOString(),
    applicationVersion: input.applicationVersion ?? null,
    capabilities: capabilities,
    activeTest: activeTest
      ? {
          kind: activeTest.kind,
          sampleRate: activeTest.sampleRate ?? null,
          jitterMs: activeTest.jitterMs ?? null,
          startedAt: activeTest.startedAt ?? null,
        }
      : null,
    fixtures: files,
    measurements: {
      context: {
        state: metric(capabilities.contextState ?? null, '', 'measured'),
        sampleRate: metric(capabilities.contextSampleRate ?? null, 'Hz', 'measured'),
        baseLatency: metric(latency.contextBaseLatencyMs ?? null, 'ms', 'measured'),
        outputLatency: metric(latency.contextOutputLatencyMs ?? null, 'ms', 'measured'),
      },
      engine: {
        mode: metric(engine?.mode ?? null, '', 'measured'),
        worklet: metric(typeof engine?.worklet === 'boolean' ? engine.worklet : null, '', 'measured'),
        incomingSampleRate: metric(engine?.inputSampleRate ?? activeTest?.sampleRate ?? null, 'Hz', 'measured'),
        outputSampleRate: metric(engine?.outputSampleRate ?? capabilities.contextSampleRate ?? null, 'Hz', 'measured'),
      },
      buffer: {
        occupancyMs: metric(engine?.worklet ? engine.occupancyMs : null, 'ms', 'measured'),
        prebufferMs: metric(engine?.worklet ? engine?.adaptivePrebufferMs ?? engine?.prebufferMs : null, 'ms', 'measured'),
        underrunEvents: metric(engine?.worklet ? engine.underrunEvents : null, '', 'measured'),
        underrunFrames: metric(engine?.worklet ? engine.underrunFrames : null, 'frames', 'measured'),
        overrunEvents: metric(engine?.worklet ? engine.overrunEvents : null, '', 'measured'),
        overrunFrames: metric(engine?.worklet ? engine.overrunFrames : null, 'frames', 'measured'),
      },
      chunks: {
        count: metric(arrivals.count ?? null, '', 'measured'),
        dropped: metric(arrivals.droppedChunks ?? null, '', 'measured'),
        duplicates: metric(arrivals.duplicateChunks ?? null, '', 'measured'),
        lastIntervalMs: metric(arrivals.lastIntervalMs ?? null, 'ms', 'measured'),
        averageIntervalMs: metric(arrivals.averageIntervalMs ?? null, 'ms', 'measured'),
        minIntervalMs: metric(arrivals.minIntervalMs ?? null, 'ms', 'measured'),
        maxIntervalMs: metric(arrivals.maxIntervalMs ?? null, 'ms', 'measured'),
        jitterMs: metric(arrivals.jitterMs ?? null, 'ms', jitterSource, jitterSource === 'simulated' ? 'Simulated local delivery schedule.' : undefined),
      },
      schedule: {
        driftMs: metric(engine?.worklet ? engine.driftMs : null, 'ms', 'measured'),
        totalLatencyMs: metric(latency.totalLatencyMs ?? null, 'ms', 'measured'),
        lastChunkToPlaybackMs: metric(latency.lastChunkToPlaybackMs ?? null, 'ms', 'measured'),
      },
      levels: {
        peak: metric(engine?.worklet ? engine.peak : input.activeLevels?.peak ?? null, '', input.activeLevels ? 'measured' : 'measured'),
        rms: metric(engine?.worklet ? engine.rms : input.activeLevels?.rms ?? null, '', input.activeLevels ? 'measured' : 'measured'),
      },
      interruptions: {
        count: metric(interruptions.count ?? null, '', 'measured'),
        lastReason: metric(interruptions.last?.reason ?? null, '', 'measured'),
        lastComponent: metric(interruptions.last?.component ?? null, '', 'measured'),
        byReason: interruptions.byReason ?? {},
        byComponent: interruptions.byComponent ?? {},
      },
      ownership: {
        owner: metric(ownership.owner ?? null, '', 'measured'),
        sessionGeneration: metric(ownership.sessionGeneration ?? null, '', 'measured'),
        utteranceId: metric(ownership.utteranceId ?? null, '', 'measured'),
        playing: metric(typeof ownership.playing === 'boolean' ? ownership.playing : null, '', 'measured'),
      },
      transport: {
        active: metric(production.transport ?? playback.transport ?? null, '', 'measured'),
        playbackOwner: metric(playback.owner ?? production.playbackOwner ?? ownership.owner ?? null, '', 'measured'),
        engineSource: metric(engineSource, '', 'measured'),
        remoteMediaTrack: metric(
          remoteTrack && typeof remoteTrack === 'object'
            ? `${remoteTrack.available ? 'attached' : 'not present'}${remoteTrack.state ? ` (${remoteTrack.state})` : ''}`
            : typeof remoteTrack === 'string' ? remoteTrack : null,
          '',
          'measured',
        ),
        audioContextState: metric(capabilities.contextState ?? null, '', 'measured'),
        audioContextSampleRate: metric(capabilities.contextSampleRate ?? null, 'Hz', 'measured'),
        microphoneTransport: metric(productionMic?.transport ?? production.microphoneTransport ?? null, '', 'measured'),
        microphoneState: metric(productionMic ? (productionMic.transmitting ? 'transmitting' : productionMic.active ? 'open' : 'stopped') : null, '', 'measured'),
        microphoneOwner: metric(production.sessionOwner ?? production.outputOwner ?? null, '', 'measured'),
        sessionStatus: metric(micSession?.status ?? production.conversationStatus ?? null, '', 'measured'),
        sessionGeneration: metric(micSession?.sessionGeneration ?? ownership.sessionGeneration ?? null, '', 'measured'),
      },
      latency: {
        inputToOutputMs: metric(micVoice.inputToOutputLatencyMs ?? null, 'ms', 'measured'),
        lastChunkToPlaybackMs: metric(latency.lastChunkToPlaybackMs ?? null, 'ms', 'measured'),
        contextBaseLatencyMs: metric(latency.contextBaseLatencyMs ?? null, 'ms', 'measured'),
        contextOutputLatencyMs: metric(latency.contextOutputLatencyMs ?? null, 'ms', 'measured'),
        totalLatencyMs: metric(latency.totalLatencyMs ?? null, 'ms', 'measured'),
      },
      playback: {
        receivedMs,
        playedMs,
        queuedMs: metric(Number.isFinite(engine?.occupancyMs) ? engine.occupancyMs : playback.queuedMs ?? null, 'ms', 'measured'),
        responseCompletedAt: metric(Number.isFinite(playback.responseCompletedAt) ? playback.responseCompletedAt : null, 'ms', 'measured'),
        playbackCompletedAt: metric(Number.isFinite(playback.playbackCompletedAt) ? playback.playbackCompletedAt : null, 'ms', 'measured'),
        responseToPlaybackMs: metric(Number.isFinite(playback.responseToPlaybackMs) ? playback.responseToPlaybackMs : null, 'ms', 'measured'),
        playbackCompleted: metric(typeof playback.playbackCompleted === 'boolean' ? playback.playbackCompleted : null, '', 'measured'),
        cancellationReason: metric(
          typeof playback.cancellationReason === 'string' && playback.cancellationReason
            ? playback.cancellationReason
            : interruptions.last?.reason ?? null,
          '',
          'measured',
        ),
        chunksReceived: metric(playback.chunksReceived ?? arrivals.count ?? null, '', 'measured'),
        chunksDropped: metric(playback.chunksDropped ?? arrivals.droppedChunks ?? null, '', 'measured'),
        chunksDuplicate: metric(playback.chunksDuplicate ?? arrivals.duplicateChunks ?? null, '', 'measured'),
      },
      delegation: {
        requests: metric(Number.isFinite(delegation.requests) ? delegation.requests : null, '', 'measured'),
        results: metric(Number.isFinite(delegation.results) ? delegation.results : null, '', 'measured'),
        failures: metric(Number.isFinite(delegation.failures) ? delegation.failures : null, '', 'measured'),
        lastTarget: metric(delegation.lastTarget ?? null, '', 'measured'),
        lastDelegationId: metric(delegation.lastDelegationId ?? null, '', 'measured'),
        recent: Array.isArray(delegation.recent) ? delegation.recent : [],
      },
      performance: {
        fps: metric(performance.fps ?? null, 'fps', 'measured'),
        averageFrameMs: metric(performance.averageFrameMs ?? null, 'ms', 'measured'),
        maxFrameMs: metric(performance.maxFrameMs ?? null, 'ms', 'measured'),
        eventLoopLagMaxMs: metric(performance.eventLoopLagMaxMs ?? null, 'ms', 'measured'),
        eventLoopLagAverageMs: metric(performance.eventLoopLagAverageMs ?? null, 'ms', 'measured'),
        longTasksSupported: Boolean(performance.longTasksSupported),
        longTaskCount: metric(performance.longTasksSupported ? performance.longTaskCount ?? 0 : null, '', 'measured'),
        longTaskTotalMs: metric(performance.longTasksSupported ? performance.longTaskTotalMs ?? 0 : null, 'ms', 'measured'),
        audioFrameCorrelation: metric(performance.audioFrameCorrelation ?? null, '', 'measured'),
      },
      narration: narration
        ? {
            active: metric(Boolean(narration.active), '', 'measured'),
            interruptions: metric(narration.interruptions ?? null, '', 'measured'),
            peak: metric(narration.peak ?? null, '', 'measured'),
            rms: metric(narration.rms ?? null, '', 'measured'),
          }
        : null,
      mixer: input.mixer ?? null,
      microphone: {
        active: metric(micActive, '', 'measured'),
        transmitting: metric(micTransmitting, '', 'measured'),
        muted: metric(Boolean(productionMic?.muted ?? localMic.muted), '', 'measured'),
        mode: metric(productionMic?.mode ?? localMic.mode ?? null, '', 'measured'),
        gain: metric(productionMic?.gain ?? localMic.gain ?? null, '', 'measured'),
        sampleRate: metric(micSampleRate, 'Hz', 'measured'),
        channels: metric(micChannels, '', 'measured'),
        browserSampleRate: metric(productionMic?.browserSampleRate ?? localMic.browserSampleRate ?? null, 'Hz', 'measured'),
        peak: metric(micPeak, '', 'measured'),
        rms: metric(micRms, '', 'measured'),
        clipping: metric(Boolean(micClip), '', 'measured'),
        clippingChunks: metric(Number.isFinite(micMetrics.clippingChunks) ? micMetrics.clippingChunks : null, '', 'measured'),
        clippedSamples: metric(Number.isFinite(micMetrics.clippedSamples) ? micMetrics.clippedSamples : localMic.clippedSamples ?? null, '', 'measured'),
        packetTiming,
        vad: {
          active: metric(Boolean(micVad.active), '', 'measured'),
          speechStarts: metric(Number.isFinite(micVad.speechStarts) ? micVad.speechStarts : null, '', 'measured'),
          speechEnds: metric(Number.isFinite(micVad.speechEnds) ? micVad.speechEnds : null, '', 'measured'),
          lastEvent: metric(micVad.lastEvent ?? null, '', 'measured'),
          lastEventAt: metric(micVad.lastEventAt ?? null, 'ms', 'measured'),
        },
        interruptions: {
          count: metric(Number.isFinite(micVoice.interruptionCount) ? micVoice.interruptionCount : null, '', 'measured'),
          lastReason: metric(micVoice.lastInterruptionReason ?? null, '', 'measured'),
          interrupted: metric(typeof micVoice.interrupted === 'boolean' ? micVoice.interrupted : null, '', 'measured'),
        },
        config: {
          echoCancellation: metric(typeof micConstraints.echoCancellation === 'boolean' ? micConstraints.echoCancellation : localMic.echoCancellation ?? null, '', 'measured'),
          noiseSuppression: metric(typeof micConstraints.noiseSuppression === 'boolean' ? micConstraints.noiseSuppression : localMic.noiseSuppression ?? null, '', 'measured'),
          autoGainControl: metric(typeof micConstraints.autoGainControl === 'boolean' ? micConstraints.autoGainControl : localMic.autoGainControl ?? null, '', 'measured'),
          deviceSelected: metric(Boolean(productionMic?.deviceSelected ?? localMic.deviceId), '', 'measured'),
          deviceLabel: productionMic?.deviceLabel ?? localMic.deviceLabel ? redactDiagnosticText(String(productionMic?.deviceLabel ?? localMic.deviceLabel), 80) : null,
        },
        permission: metric(productionMic?.permission ?? localMic.permission ?? null, '', 'measured'),
        stoppedReason: productionMic?.stoppedReason ? redactDiagnosticText(productionMic.stoppedReason, 120) : null,
        error: localMic.error ? redactDiagnosticText(localMic.error, 160) : (localMic.lastError ? redactDiagnosticText(localMic.lastError, 160) : null),
      },
      conversation: {
        microphoneActive: metric(productionMic ? Boolean(productionMic.active) : null, '', 'measured'),
        transmitting: metric(productionMic ? Boolean(productionMic.transmitting) : null, '', 'measured'),
        sessionRemainingSeconds: metric(micSession?.remainingSeconds ?? null, 's', 'measured'),
        sessionExpired: metric(typeof micSession?.expired === 'boolean' ? micSession.expired : null, '', 'measured'),
      },
    },
    limitations: [
      'Synthetic PCM and jitter values are generated locally in the browser; they measure this pipeline without network or provider calls.',
      'Worklet buffer counters are unavailable when the browser falls back to AudioBufferSourceNode.',
      'Browser AudioContext base/output latency values are reported only when the browser exposes them.',
      'A live GPT-Live test is opt-in, requires explicit approval and may incur provider charges.',
    ],
  };
  return sanitizeDiagnosticValue(report);
}

function drawWaveform(canvas, samples, label) {
  if (!canvas || typeof canvas.getContext !== 'function') return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const width = canvas.width || 640;
  const height = canvas.height || 140;
  ctx.fillStyle = '#0b0805';
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = 'rgba(242, 169, 59, 0.18)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, height / 2);
  ctx.lineTo(width, height / 2);
  for (let x = 0; x <= width; x += 64) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
  }
  ctx.stroke();
  ctx.fillStyle = 'rgba(244, 233, 210, 0.55)';
  ctx.font = '11px ui-monospace, monospace';
  ctx.fillText(label, 10, 16);
  if (!Array.isArray(samples) || samples.length === 0) {
    ctx.fillStyle = 'rgba(244, 233, 210, 0.45)';
    ctx.fillText('No waveform yet. Start a local test.', 10, height / 2 + 18);
    return;
  }
  ctx.strokeStyle = '#ffd27a';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  const count = samples.length;
  for (let index = 0; index < count; index += 1) {
    const value = Math.max(-1, Math.min(1, Number(samples[index]) || 0));
    const x = (index / Math.max(1, count - 1)) * width;
    const y = height / 2 - value * (height * 0.42);
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
}

function peakRms(samples) {
  if (!samples || samples.length === 0) return { peak: null, rms: null };
  let peak = 0;
  let sumSquares = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const value = samples[index];
    const abs = Math.abs(value);
    if (abs > peak) peak = abs;
    sumSquares += value * value;
  }
  return { peak, rms: Math.sqrt(sumSquares / samples.length) };
}

function makeAnalyserData(analyser, buffer) {
  if (!analyser) return null;
  try {
    if (typeof analyser.getFloatTimeDomainData === 'function') {
      if (!buffer || buffer.length !== analyser.fftSize) return null;
      analyser.getFloatTimeDomainData(buffer);
      return buffer;
    }
    if (typeof analyser.getByteTimeDomainData === 'function') {
      if (!buffer || buffer.length !== analyser.fftSize) return null;
      const bytes = new Uint8Array(analyser.fftSize);
      analyser.getByteTimeDomainData(bytes);
      for (let index = 0; index < bytes.length; index += 1) buffer[index] = (bytes[index] - 128) / 128;
      return buffer;
    }
  } catch {
    return null;
  }
  return null;
}

function deferTimer(set, fn, ms) {
  const id = setTimeout(() => {
    set.delete(id);
    fn();
  }, Math.max(0, ms));
  set.add(id);
  return id;
}

export function mountVoiceLab(options = {}) {
  const doc = options.document ?? (typeof document !== 'undefined' ? document : null);
  const root = options.root ?? doc?.getElementById('voice-lab-root') ?? null;
  if (!doc || !root) return null;
  const byId = (id) => doc.getElementById(id);
  const metricValueEl = (name) => root.querySelector(`[data-voice-lab-metric="${name}"] .voice-lab-value`);
  const metricRowEl = (name) => root.querySelector(`[data-voice-lab-metric="${name}"]`);
  const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());
  const diagnostics = options.diagnostics ?? getSharedAudioDiagnostics();
  const showPlayer = options.liveSpeechPlayer ?? null;
  const productionDiagnosticsSource = typeof options.getProductionDiagnostics === 'function'
    ? options.getProductionDiagnostics
    : typeof options.productionDiagnostics === 'function'
      ? options.productionDiagnostics
      : null;
  const ui = {
    status: byId('voice-lab-status'),
    waveform: byId('voice-lab-waveform'),
    stressCanvas: byId('voice-lab-stress-canvas'),
    jitter: byId('voice-lab-jitter'),
    jitterOut: byId('voice-lab-jitter-output'),
    buffer: byId('voice-lab-buffer'),
    bufferOut: byId('voice-lab-buffer-output'),
    stressIntensity: byId('voice-lab-stress-intensity'),
    stressIntensityOut: byId('voice-lab-stress-intensity-output'),
    liveConsent: byId('voice-lab-live-consent'),
    liveStatus: byId('voice-lab-live-status'),
    micStatus: byId('voice-lab-mic-status'),
    stressToggle: byId('voice-lab-stress-toggle'),
    micStart: byId('voice-lab-mic-start'),
    micStop: byId('voice-lab-mic-stop'),
    toneStart: byId('voice-lab-tone-start'),
    toneStop: byId('voice-lab-tone-stop'),
    narrationStart: byId('voice-lab-narration-start'),
    narrationStop: byId('voice-lab-narration-stop'),
    pcmStart: byId('voice-lab-pcm-start'),
    pcmStop: byId('voice-lab-pcm-stop'),
    cancel: byId('voice-lab-cancel'),
    reset: byId('voice-lab-reset'),
    exportBtn: byId('voice-lab-export'),
    liveTest: byId('voice-lab-live-test'),
  };

  let audioContext = null;
  let labPlayer = null;
  let activeTest = null;
  const timers = new Set();
  let cachedToneFixture = null;
  let cachedPcmFixture = null;
  let cachedSpeechFixture = null;
  let narration = null;
  let narrationSource = null;
  let narrationAnalyser = null;
  let narrationAnalyserBuffer = null;
  let narrationUrl = null;
  let micStream = null;
  let micSource = null;
  let micAnalyser = null;
  let micGain = null;
  let micAnalyserBuffer = null;
  let micState = { active: false, peak: null, rms: null, sampleRate: null, error: '' };
  let narrationState = { active: false, peak: null, rms: null, interruptions: 0, startedAt: null };
  const mixPlan = createChannelMixPlan({ voice: { gain: 1 }, narration: { gain: 1 }, music: { gain: 0.3 }, sfx: { gain: 1 } });
  let mixGraph = null;
  let lastVoiceMixGain = null;
  mixPlan.subscribe(() => {
    const voiceGain = Math.max(0, Math.min(1, mixPlan.effectiveGains().voice * mixPlan.masterGain()));
    if (voiceGain !== lastVoiceMixGain) {
      lastVoiceMixGain = voiceGain;
      if (labPlayer && typeof labPlayer.setGain === 'function') labPlayer.setGain(voiceGain);
    }
    if (mixGraph && typeof mixGraph.apply === 'function') mixGraph.apply();
  });
  let stressActive = false;
  let stressParticles = [];
  let stressCtx = null;
  let stressRafId = null;
  let lastFrameAt = null;
  let frameTimes = [];
  let performanceWindow = { startedAt: null, frames: [], lastUnderrun: null };
  let correlationPairs = [];
  let fps = null;
  let averageFrameMs = null;
  let maxFrameMs = null;
  let eventLoop = { lastTick: null, maxMs: 0, totalMs: 0, samples: 0 };
  const longTasks = { supported: false, count: 0, totalMs: 0, maxMs: 0 };
  let longTaskObserver = null;
  let lagTimer = null;
  let uiTimer = null;
  let runSequence = 0;
  let liveStatusText = '';
  let disposed = false;

  function setStatus(text, isError = false) {
    if (ui.status) {
      ui.status.textContent = text;
      ui.status.dataset.error = String(Boolean(isError));
    }
  }

  function setMetric(name, value, optionsForMetric = {}) {
    const el = metricValueEl(name);
    if (!el) return;
    const available = value !== null && value !== undefined && (typeof value !== 'number' || Number.isFinite(value));
    const text = optionsForMetric.noValueText && !available
      ? optionsForMetric.noValueText
      : formatMetricValue(value, optionsForMetric.unit ?? '', optionsForMetric);
    el.textContent = text;
    const row = metricRowEl(name);
    if (row) row.dataset.source = available ? (optionsForMetric.source ?? 'measured') : 'unavailable';
  }

  function ensureContext() {
    if (audioContext) return audioContext;
    if (options.audioContext) {
      audioContext = options.audioContext;
      return audioContext;
    }
    const Ctor = typeof globalThis !== 'undefined' ? (globalThis.AudioContext || globalThis.webkitAudioContext) : null;
    if (!Ctor) return null;
    try {
      audioContext = new Ctor();
      if (typeof audioContext.addEventListener === 'function') {
        audioContext.addEventListener('statechange', () => updateUi());
      }
    } catch {
      audioContext = null;
    }
    return audioContext;
  }

  async function resumeContext() {
    const ctx = ensureContext();
    if (!ctx) return null;
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      try {
        await ctx.resume();
      } catch {
        // Autoplay policy refusal is reported through the context state.
      }
    }
    return ctx;
  }

  function bufferConfig() {
    const prebufferMs = Math.max(20, Number(ui.buffer?.value) || 120);
    const lowWaterMs = Math.max(10, Math.round(prebufferMs / 3));
    const highWaterMs = Math.max(prebufferMs * 3, 800);
    const capacityMs = Math.max(highWaterMs * 2, prebufferMs * 8, 2000);
    return { prebufferMs, lowWaterMs, highWaterMs, capacityMs };
  }

  function ensureLabPlayer() {
    const ctx = ensureContext();
    if (!ctx) return null;
    if (!labPlayer) {
      labPlayer = createLiveSpeechPlayer({
        owner: 'director',
        transport: 'local-pcm',
        audioContext: () => audioContext,
        diagnostics,
        engineConfig: bufferConfig(),
      });
      labPlayer.setAllowed(true);
    }
    labPlayer.configure(bufferConfig());
    if (typeof labPlayer.setGain === 'function') {
      labPlayer.setGain(Math.max(0, Math.min(1, mixPlan.effectiveGains().voice * mixPlan.masterGain())));
    }
    labPlayer.arm();
    return labPlayer;
  }

  function clearTimers() {
    for (const id of timers) clearTimeout(id);
    timers.clear();
  }

  function resetPerformanceCorrelation() {
    correlationPairs = [];
    performanceWindow = { startedAt: null, frames: [], lastUnderrun: null };
  }


  function cancelActive(reason = 'voice-lab-cancel', optionsForCancel = {}) {
    let cancelled = false;
    if (activeTest) {
      clearTimers();
      const test = activeTest;
      activeTest = null;
      cancelled = true;
      if (labPlayer && test.utteranceId) {
        if (optionsForCancel.useStop) labPlayer.stop(reason);
        else labPlayer.handleEvent({ action: 'cancel', owner: 'director', utteranceId: test.utteranceId, reason });
      }
    }
    if (narration && narrationState.active) {
      stopNarration(reason, optionsForCancel.recordNarration !== false);
      cancelled = true;
    }
    if (cancelled) setStatus(`Stopped: ${reason}.`);
    return cancelled;
  }

  function fixtureForTone() {
    if (!cachedToneFixture) {
      cachedToneFixture = createSyntheticPcmChunks({
        speechLike: false,
        sampleRate: 24000,
        durationSeconds: 60,
        frequencyHz: 440,
        amplitude: 0.2,
        pattern: [2400],
      });
    }
    return cachedToneFixture;
  }

  function fixtureForPcm() {
    if (!cachedPcmFixture) {
      cachedPcmFixture = createSyntheticPcmChunks({
        speechLike: true,
        sampleRate: 24000,
        durationSeconds: 8,
        amplitude: 0.3,
      });
    }
    return cachedPcmFixture;
  }

  function fixtureForNarration() {
    if (!cachedSpeechFixture) cachedSpeechFixture = createSpeechFixture({ sampleRate: 24000, durationSeconds: 6 });
    return cachedSpeechFixture;
  }

  function activeFixtures() {
    const list = [];
    list.push({
      kind: 'local-test-tone',
      sampleRate: 24000,
      durationSeconds: 60,
      description: 'Deterministic continuous 60-second 440 Hz sine wave.',
      source: 'generated locally',
    });
    list.push(cachedSpeechFixture
      ? fixtureSummary(cachedSpeechFixture)
      : { kind: 'prerecorded-speech-fixture', format: 'audio/wav', sampleRate: 24000, durationSeconds: 6, description: 'Deterministic speech-like WAV fixture.' });
    list.push(cachedPcmFixture
      ? fixtureSummary(cachedPcmFixture)
      : { kind: 'synthetic-pcm16', format: 'audio/pcm', sampleRate: 24000, durationSeconds: 8, description: 'Synthetic 24 kHz variable-sized PCM chunks.' });
    return list;
  }

  function playSynthetic(kind) {
    const player = ensureLabPlayer();
    if (!player) {
      setStatus('Web Audio is unavailable in this browser; no PCM test can run.', true);
      return false;
    }
    clearTimers();
    if (activeTest) {
      const previous = activeTest.utteranceId;
      activeTest = null;
      if (previous) player.handleEvent({ action: 'cancel', owner: 'director', utteranceId: previous, reason: 'replaced' });
    }
    diagnostics.reset();
    if (typeof player.resetStats === 'function') player.resetStats();
    resetPerformanceCorrelation();
    const fixture = kind === 'tone' ? fixtureForTone() : fixtureForPcm();
    const sampleRate = fixture.sampleRate;
    const jitterMs = kind === 'tone' ? 0 : Math.max(0, Number(ui.jitter?.value) || 0);
    runSequence += 1;
    const utteranceId = `voice-lab-${kind}-${runSequence}`;
    const plan = planChunkDelivery({
      chunks: fixture.chunkFrames,
      sampleRate,
      jitterMs,
      seed: runSequence,
      ...(kind === 'pcm' ? { duplicateEvery: 12 } : {}),
    });
    activeTest = {
      kind,
      utteranceId,
      sampleRate,
      jitterMs,
      startedAt: nowMs(),
      totalChunks: fixture.chunks.length,
      dropped: plan.droppedSeqs.length,
    };
    player.configure(bufferConfig());
    player.setAllowed(true);
    player.arm();
    player.handleEvent({
      action: 'start',
      owner: 'director',
      utteranceId,
      sessionGeneration: runSequence,
      format: 'audio/pcm',
      rate: sampleRate,
      chunkCount: fixture.chunks.length,
    });
    for (const delivery of plan.deliveries) {
      deferTimer(timers, () => {
        if (!activeTest || activeTest.utteranceId !== utteranceId) return;
        player.handleEvent({
          action: 'chunk',
          owner: 'director',
          utteranceId,
          seq: delivery.seq,
          data: fixture.chunks[delivery.seq],
        });
      }, delivery.arrivalMs + 20);
    }
    deferTimer(timers, () => {
      if (!activeTest || activeTest.utteranceId !== utteranceId) return;
      activeTest.endedAt = nowMs();
      player.handleEvent({
        action: 'end',
        owner: 'director',
        utteranceId,
        chunkCount: fixture.chunks.length,
        transcript: kind === 'tone' ? 'Local 60 second sine tone.' : 'Synthetic PCM streaming fixture.',
      });
      setStatus(kind === 'tone'
        ? 'Local 60-second sine wave delivered through the PCM player.'
        : `Synthetic PCM delivered with ${jitterMs} ms simulated jitter.`);
    }, Math.max(0, plan.lastArrivalMs + 25));
    setStatus(kind === 'tone'
      ? 'Streaming local 60-second sine wave through the PCM player…'
      : `Streaming synthetic 24 kHz PCM (simulated jitter ${jitterMs} ms)…`);
    updateUi();
    return true;
  }

  function stopNarration(reason = 'voice-lab-narration-stop', record = true) {
    const audio = narration;
    const had = Boolean(audio && narrationState.active);
    if (audio) {
      try {
        if (!audio.paused) audio.pause();
      } catch {
        // ignore
      }
    }
    narration = null;
    if (narrationSource) {
      try {
        narrationSource.disconnect();
      } catch {
        // ignore
      }
      narrationSource = null;
    }
    if (narrationAnalyser) {
      try {
        narrationAnalyser.disconnect();
      } catch {
        // ignore
      }
      narrationAnalyser = null;
    }
    narrationAnalyserBuffer = null;
    narrationState.active = false;
    if (record && had) {
      narrationState.interruptions += 1;
      diagnostics.recordInterruption({ at: nowMs(), reason, component: 'narration-audio-element' });
    }
    if (narrationUrl) {
      try {
        URL.revokeObjectURL(narrationUrl);
      } catch {
        // ignore
      }
      narrationUrl = null;
    }
    if (had) setStatus(`Narration stopped: ${reason}.`);
  }

  async function startNarration() {
    const ctx = await resumeContext();
    cancelActive('replaced', { useStop: true });
    diagnostics.reset();
    if (labPlayer && typeof labPlayer.resetStats === 'function') labPlayer.resetStats();
    resetPerformanceCorrelation();
    if (typeof doc.createElement !== 'function' || typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      setStatus('Prerecorded narration test is unavailable: media element API missing.', true);
      return false;
    }
    const fixture = fixtureForNarration();
    const blob = new Blob([fixture.wav], { type: 'audio/wav' });
    narrationUrl = URL.createObjectURL(blob);
    const audio = doc.createElement('audio');
    audio.preload = 'auto';
    audio.src = narrationUrl;
    if (typeof audio.setAttribute === 'function') audio.setAttribute('data-voice-lab', 'narration-fixture');
    narration = audio;
    narrationState = { active: true, peak: null, rms: null, interruptions: 0, startedAt: nowMs() };
    let started = false;
    const markInterruption = (reason) => {
      if (!narrationState.active || !started) return;
      narrationState.interruptions += 1;
      diagnostics.recordInterruption({ at: nowMs(), reason, component: 'narration-audio-element' });
      setStatus(`Narration playback interruption: ${reason}.`);
    };
    if (typeof audio.addEventListener === 'function') {
      audio.addEventListener('playing', () => {
        started = true;
        narrationState.active = true;
        setStatus('Prerecorded narration fixture playing through the HTML audio element…');
      });
      audio.addEventListener('waiting', () => markInterruption('media-waiting'));
      audio.addEventListener('stalled', () => markInterruption('media-stalled'));
      audio.addEventListener('suspend', () => markInterruption('media-suspend'));
      audio.addEventListener('error', () => {
        markInterruption('media-error');
        setStatus('Prerecorded narration fixture failed to load.', true);
      });
      audio.addEventListener('ended', () => {
        narrationState.active = false;
        setStatus('Prerecorded narration fixture ended.');
      });
    }
    if (ctx && typeof ctx.createAnalyser === 'function' && typeof ctx.createMediaElementSource === 'function') {
      try {
        narrationAnalyser = ctx.createAnalyser();
        narrationAnalyser.fftSize = 2048;
        narrationAnalyserBuffer = new Float32Array(narrationAnalyser.fftSize);
        narrationSource = ctx.createMediaElementSource(audio);
        narrationSource.connect(narrationAnalyser);
        mixGraph = mixGraph ?? createAudioMixGraph(ctx, mixPlan);
        const narrationChannel = mixGraph?.channel?.('narration');
        if (narrationChannel) {
          narrationAnalyser.connect(narrationChannel);
          mixGraph.apply();
        } else {
          narrationAnalyser.connect(ctx.destination);
        }
      } catch {
        narrationSource = null;
        narrationAnalyser = null;
        narrationAnalyserBuffer = null;
      }
    }
    try {
      const startedPlay = audio.play?.();
      if (startedPlay && typeof startedPlay.catch === 'function') {
        startedPlay.catch(() => {
          narrationState.active = false;
          setStatus('Prerecorded narration playback was blocked by the browser audio policy.', true);
        });
      }
      setStatus('Prerecorded narration fixture requested…');
      return true;
    } catch (error) {
      narrationState.active = false;
      setStatus(`Prerecorded narration failed: ${redactDiagnosticText(error?.message ?? String(error), 160)}`, true);
      return false;
    }
  }

  async function startMicrophone() {
    if (!globalThis.navigator?.mediaDevices?.getUserMedia) {
      micState = { active: false, peak: null, rms: null, sampleRate: null, error: 'Microphone API unavailable.' };
      setText(ui.micStatus, 'Microphone loopback unavailable: navigator.mediaDevices.getUserMedia is missing.');
      return false;
    }
    const ctx = await resumeContext();
    if (!ctx) {
      micState = { active: false, peak: null, rms: null, sampleRate: null, error: 'Web Audio unavailable.' };
      setText(ui.micStatus, 'Microphone loopback unavailable: Web Audio is missing.');
      return false;
    }
    if (micState.active) stopMicrophone(false);
    try {
      micStream = await globalThis.navigator.mediaDevices.getUserMedia({ audio: true });
      micSource = ctx.createMediaStreamSource(micStream);
      micAnalyser = ctx.createAnalyser();
      micAnalyser.fftSize = 2048;
      micAnalyserBuffer = new Float32Array(micAnalyser.fftSize);
      micSource.connect(micAnalyser);
      if (typeof ctx.createGain === 'function') {
        micGain = ctx.createGain();
        micGain.gain.value = 0.2;
        micAnalyser.connect(micGain);
        micGain.connect(ctx.destination);
      } else {
        micAnalyser.connect(ctx.destination);
      }
      const track = micStream.getAudioTracks?.()[0] ?? null;
      const rate = track?.getSettings?.().sampleRate;
      micState = {
        active: true,
        peak: null,
        rms: null,
        sampleRate: Number.isFinite(rate) ? rate : (Number.isFinite(ctx.sampleRate) ? ctx.sampleRate : null),
        error: '',
      };
      setText(ui.micStatus, 'Microphone loopback active at low monitor gain (0.2).');
      return true;
    } catch (error) {
      micState = {
        active: false,
        peak: null,
        rms: null,
        sampleRate: null,
        error: redactDiagnosticText(error?.message ?? String(error), 160),
      };
      setText(ui.micStatus, `Microphone loopback refused or unavailable: ${micState.error}`);
      return false;
    }
  }

  function stopMicrophone(update = true) {
    if (micSource) {
      try {
        micSource.disconnect();
      } catch {
        // ignore
      }
      micSource = null;
    }
    if (micAnalyser) {
      try {
        micAnalyser.disconnect();
      } catch {
        // ignore
      }
      micAnalyser = null;
    }
    if (micGain) {
      try {
        micGain.disconnect();
      } catch {
        // ignore
      }
      micGain = null;
    }
    if (micStream) {
      try {
        micStream.getTracks().forEach((track) => track.stop());
      } catch {
        // ignore
      }
      micStream = null;
    }
    micAnalyserBuffer = null;
    const had = micState.active;
    micState = { active: false, peak: null, rms: null, sampleRate: null, error: '' };
    if (update && had) setText(ui.micStatus, 'Microphone loopback stopped.');
  }

  function setText(el, text) {
    if (el) el.textContent = text;
  }

  function startStress() {
    stressActive = true;
    if (ui.stressToggle) {
      ui.stressToggle.setAttribute('aria-pressed', 'true');
      ui.stressToggle.textContent = 'Stop rendering stress test';
    }
    const canvas = ui.stressCanvas;
    if (canvas && typeof canvas.getContext === 'function') {
      stressCtx = canvas.getContext('2d');
      const width = canvas.width || 320;
      const height = canvas.height || 120;
      stressParticles = [];
      let seed = 123456789;
      const random = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
      };
      for (let index = 0; index < 900; index += 1) {
        stressParticles.push({
          x: random() * width,
          y: random() * height,
          vx: (random() - 0.5) * 1.2,
          vy: (random() - 0.5) * 1.2,
          size: 1 + random() * 2.5,
          hue: 28 + Math.floor(random() * 26),
        });
      }
    }
    setStatus('Rendering stress test active: particles plus bounded main-thread work.');
  }

  function stopStress() {
    stressActive = false;
    if (ui.stressToggle) {
      ui.stressToggle.setAttribute('aria-pressed', 'false');
      ui.stressToggle.textContent = 'Start rendering stress test';
    }
    if (stressCtx && ui.stressCanvas) {
      stressCtx.fillStyle = '#0b0805';
      stressCtx.fillRect(0, 0, ui.stressCanvas.width || 320, ui.stressCanvas.height || 120);
    }
  }

  function drawStressFrame() {
    if (!stressActive || !stressCtx || !ui.stressCanvas) return;
    const width = ui.stressCanvas.width || 320;
    const height = ui.stressCanvas.height || 120;
    const intensity = Math.max(0, Math.min(100, Number(ui.stressIntensity?.value) || 50));
    const workMs = (intensity / 100) * 10;
    if (workMs > 0 && typeof performance !== 'undefined' && typeof performance.now === 'function') {
      const end = performance.now() + workMs;
      while (performance.now() < end) {
        // Bounded deliberate main-thread work for audio/render interference.
      }
    }
    stressCtx.fillStyle = 'rgba(11, 8, 5, 0.22)';
    stressCtx.fillRect(0, 0, width, height);
    for (const particle of stressParticles) {
      particle.x += particle.vx;
      particle.y += particle.vy;
      if (particle.x < 0 || particle.x > width) particle.vx *= -1;
      if (particle.y < 0 || particle.y > height) particle.vy *= -1;
      stressCtx.fillStyle = `hsla(${particle.hue}, 85%, 62%, 0.75)`;
      stressCtx.beginPath();
      stressCtx.arc(particle.x, particle.y, particle.size, 0, Math.PI * 2);
      stressCtx.fill();
    }
  }

  function readProductionDiagnostics() {
    if (!productionDiagnosticsSource) return null;
    try {
      const value = productionDiagnosticsSource();
      return value && typeof value === 'object' ? sanitizeDiagnosticValue(value) : null;
    } catch {
      return null;
    }
  }

  function engineSelection() {
    const snapshot = diagnostics.snapshot();
    const transport = snapshot.playback?.transport ?? null;
    const fromShow = showPlayer?.getEngineStats?.() ?? null;
    const fromLab = labPlayer?.getEngineStats?.() ?? null;
    if (transport === 'pcm-sse' && fromShow) return { stats: fromShow, source: 'production' };
    if (transport === 'local-pcm' && fromLab) return { stats: fromLab, source: 'local-test' };
    const showStats = showPlayer?.stats?.() ?? null;
    if (fromShow && showStats && (showStats.activeUtteranceId || showStats.playingUtteranceId || showStats.started > 0)) {
      return { stats: fromShow, source: 'production' };
    }
    if (fromLab && (fromLab.mode === 'worklet' || fromLab.chunksPushed > 0)) return { stats: fromLab, source: 'local-test' };
    if (fromShow) return { stats: fromShow, source: 'production' };
    return { stats: snapshot.engine ?? fromLab, source: fromLab ? 'local-test' : null };
  }

  function activeEngineStats() {
    return engineSelection().stats;
  }

  function activeEngineSource() {
    return engineSelection().source;
  }

  function playbackSnapshot() {
    const snapshot = diagnostics.snapshot();
    const engine = activeEngineStats();
    const inputRate = Number.isFinite(engine?.inputSampleRate) && engine.inputSampleRate > 0 ? engine.inputSampleRate : 24000;
    const playback = snapshot.playback ?? {};
    const receivedMs = Number.isFinite(engine?.receivedMs)
      ? engine.receivedMs
      : Number.isFinite(engine?.framesReceived) ? (engine.framesReceived / inputRate) * 1000
        : Number.isFinite(playback.receivedMs) ? playback.receivedMs : null;
    const playedMs = Number.isFinite(engine?.playedMs)
      ? engine.playedMs
      : Number.isFinite(engine?.consumedInputFrames) ? (engine.consumedInputFrames / inputRate) * 1000
        : Number.isFinite(playback.playedMs) ? playback.playedMs : null;
    return {
      playback,
      receivedMs,
      playedMs,
      queuedMs: Number.isFinite(engine?.occupancyMs) ? engine.occupancyMs : playback.queuedMs ?? null,
      cancellationReason: playback.cancellationReason || snapshot.interruptions?.last?.reason || null,
    };
  }

  function activeLevels() {
    if (narrationState.active && narrationState.peak !== null) {
      return { peak: narrationState.peak, rms: narrationState.rms, source: 'narration analyser' };
    }
    if (micState.active && micState.peak !== null) {
      return { peak: micState.peak, rms: micState.rms, source: 'microphone analyser' };
    }
    return null;
  }

  function performanceSnapshot() {
    const correlation = computeCorrelation(correlationPairs);
    return {
      fps,
      averageFrameMs,
      maxFrameMs,
      eventLoopLagMaxMs: eventLoop.samples > 0 ? eventLoop.maxMs : null,
      eventLoopLagAverageMs: eventLoop.samples > 0 ? eventLoop.totalMs / eventLoop.samples : null,
      longTasksSupported: longTasks.supported,
      longTaskCount: longTasks.supported ? longTasks.count : null,
      longTaskTotalMs: longTasks.supported ? longTasks.totalMs : null,
      longTaskMaxMs: longTasks.supported ? longTasks.maxMs : null,
      audioFrameCorrelation: correlation ? correlation.value : null,
    };
  }

  function capabilities() {
    const ctx = audioContext;
    const observerSupported = Boolean(
      typeof PerformanceObserver !== 'undefined'
      && Array.isArray(PerformanceObserver.supportedEntryTypes)
      && PerformanceObserver.supportedEntryTypes.includes('longtask'),
    );
    return {
      audioContext: Boolean(globalThis.AudioContext || globalThis.webkitAudioContext),
      audioWorklet: Boolean((ctx && ctx.audioWorklet) || globalThis.AudioWorkletNode),
      mediaElement: typeof doc.createElement === 'function',
      analyserNode: Boolean(ctx && typeof ctx.createAnalyser === 'function'),
      mediaElementSource: Boolean(ctx && typeof ctx.createMediaElementSource === 'function'),
      microphone: Boolean(globalThis.navigator?.mediaDevices?.getUserMedia),
      longTaskObserver: observerSupported,
      contextState: typeof ctx?.state === 'string' ? ctx.state : null,
      contextSampleRate: Number.isFinite(ctx?.sampleRate) ? ctx.sampleRate : null,
      baseLatencyMs: Number.isFinite(ctx?.baseLatency) ? ctx.baseLatency * 1000 : null,
      outputLatencyMs: Number.isFinite(ctx?.outputLatency) ? ctx.outputLatency * 1000 : null,
      engineMode: activeEngineStats()?.mode ?? null,
      engineSource: activeEngineSource(),
      userAgent: typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string' ? redactDiagnosticText(navigator.userAgent, 200) : null,
    };
  }

  function updateWaveform(snapshot, engineStats) {
    let samples = null;
    let label = 'Output waveform - unavailable until a test runs';
    if (narrationAnalyser && narrationAnalyserBuffer && narrationState.active) {
      const data = makeAnalyserData(narrationAnalyser, narrationAnalyserBuffer);
      if (data) {
        samples = Array.from(data.length > 256 ? data.subarray(data.length - 256) : data);
        const levels = peakRms(samples);
        narrationState.peak = levels.peak;
        narrationState.rms = levels.rms;
        if (levels.peak !== null) mixPlan.updateMeter('narration', { peak: levels.peak, rms: levels.rms ?? 0 });
        label = 'Prerecorded narration analyser';
      }
    } else if (micAnalyser && micAnalyserBuffer && micState.active) {
      const data = makeAnalyserData(micAnalyser, micAnalyserBuffer);
      if (data) {
        samples = Array.from(data.length > 256 ? data.subarray(data.length - 256) : data);
        const levels = peakRms(samples);
        micState.peak = levels.peak;
        micState.rms = levels.rms;
        label = 'Microphone loopback analyser';
      }
    } else if (Array.isArray(engineStats?.waveform) && engineStats.waveform.length > 0) {
      samples = engineStats.waveform;
      label = 'PCM output (AudioWorklet)';
    } else if (Array.isArray(snapshot.waveform) && snapshot.waveform.length > 0) {
      samples = snapshot.waveform;
      label = 'PCM output (AudioWorklet)';
    }
    if (ui.waveform) drawWaveform(ui.waveform, samples, label);
  }

  function updateUi() {
    if (disposed) return;
    const snapshot = diagnostics.snapshot();
    const engineStats = activeEngineStats();
    const arrivals = snapshot.chunkArrivals;
    const interruptions = snapshot.interruptions;
    const ownership = snapshot.ownership;
    const latency = snapshot.latency;
    const perf = performanceSnapshot();
    const levels = activeLevels();
    const ctxState = engineStats?.context?.state ?? (typeof audioContext?.state === 'string' ? audioContext.state : null);
    const ctxRate = engineStats?.context?.sampleRate ?? (Number.isFinite(audioContext?.sampleRate) ? audioContext.sampleRate : null);
    const baseLatency = latency.contextBaseLatencyMs ?? engineStats?.context?.baseLatencyMs ?? null;
    const outputLatency = latency.contextOutputLatencyMs ?? engineStats?.context?.outputLatencyMs ?? null;
    const queueLatency = engineStats?.worklet ? engineStats.occupancyMs : null;
    const totalLatency = latency.totalLatencyMs ?? (baseLatency !== null && outputLatency !== null && queueLatency !== null ? baseLatency + outputLatency + queueLatency : null);
    const workletActive = engineStats?.worklet === true;
    const intervalText = arrivals.averageIntervalMs === null
      ? null
      : `avg ${formatMetricValue(arrivals.averageIntervalMs, 'ms')} · last ${formatMetricValue(arrivals.lastIntervalMs, 'ms')} · range ${formatMetricValue(arrivals.minIntervalMs, 'ms')}–${formatMetricValue(arrivals.maxIntervalMs, 'ms')}`;

    const production = readProductionDiagnostics();
    const delegation = production?.delegation ?? snapshot.delegation ?? {};
    const productionMic = production?.microphone ?? null;
    const productionVoice = production?.voice ?? production?.voiceSession ?? null;
    const productionSession = production?.session ?? null;
    const micMetrics = productionMic?.metrics ?? {};
    const micIntervals = micMetrics.intervalMs ?? {};
    const micVad = productionMic?.vad ?? {};
    const micConstraints = productionMic?.constraints ?? {};
    const playbackInfo = playbackSnapshot();
    const playbackMeta = playbackInfo.playback ?? {};
    const transportLabel = production?.transport ?? playbackMeta.transport ?? null;
    const engineSource = activeEngineSource();
    const remoteTrack = production?.remoteMediaTrack ?? playbackMeta.remoteMediaTrack ?? null;
    const remoteTrackLabel = remoteTrack && typeof remoteTrack === 'object'
      ? `${remoteTrack.available ? 'attached' : 'not present'}${remoteTrack.state ? ` (${remoteTrack.state})` : ''}`
      : typeof remoteTrack === 'string' ? remoteTrack : null;
    setMetric('engine-mode', engineStats?.mode ?? null);
    setMetric('engine-source', engineSource);
    setMetric('transport', transportLabel);
    setMetric('playback-owner', playbackMeta.owner ?? ownership.owner ?? null, { noValueText: 'None selected' });
    setMetric('remote-track', remoteTrackLabel, { noValueText: 'Not reported' });
    setMetric('audio-received', playbackInfo.receivedMs, { unit: 'ms' });
    setMetric('audio-played', playbackInfo.playedMs, { unit: 'ms' });
    setMetric('response-completed', Number.isFinite(playbackMeta.responseCompletedAt) ? new Date(playbackMeta.responseCompletedAt).toLocaleTimeString() : null, { noValueText: 'Not recorded' });
    setMetric('playback-completed', Number.isFinite(playbackMeta.playbackCompletedAt) ? new Date(playbackMeta.playbackCompletedAt).toLocaleTimeString() : null, { noValueText: 'Not recorded' });
    setMetric('response-playback-lag', Number.isFinite(playbackMeta.responseToPlaybackMs) ? playbackMeta.responseToPlaybackMs : null, { unit: 'ms' });
    setMetric('cancel-reason', playbackInfo.cancellationReason, { noValueText: 'None recorded' });
    setMetric('delegation-requests', Number.isFinite(delegation.requests) ? delegation.requests : null);
    setMetric('delegation-results', Number.isFinite(delegation.results) ? delegation.results : null);
    setMetric('delegation-failures', Number.isFinite(delegation.failures) ? delegation.failures : null);
    setMetric('mic-state', productionMic ? (productionMic.transmitting ? 'transmitting' : productionMic.active ? 'open (not transmitting)' : 'stopped') : null);
    setMetric('mic-transport', productionMic?.transport ?? null);
    setMetric('mic-owner', productionSession?.scope?.productionId
      ? `${productionSession.scope.productionId} r${productionSession.scope.productionRevision} · output ${production?.outputOwner ?? 'off'}`
      : production?.outputOwner ?? null);
    setMetric('mic-sample-rate', productionMic?.sampleRate ?? null, { unit: 'Hz', digits: 0 });
    setMetric('mic-channels', productionMic?.channels ?? null);
    setMetric('mic-input-rms', Number.isFinite(micMetrics.rms) ? micMetrics.rms : null);
    setMetric('mic-input-peak', Number.isFinite(micMetrics.peak) ? micMetrics.peak : null);
    setMetric('mic-clipping', productionMic ? Boolean(micMetrics.clippingChunks > 0) : null);
    const micTimingText = Number.isFinite(micMetrics.chunks) && micMetrics.chunks > 0
      ? `avg ${formatMetricValue(micIntervals.average, 'ms')} · last ${formatMetricValue(micIntervals.last, 'ms')} · range ${formatMetricValue(micIntervals.min, 'ms')}–${formatMetricValue(micIntervals.max, 'ms')} · ${micMetrics.chunks} chunks`
      : null;
    setMetric('mic-packet-timing', micTimingText, { noValueText: 'No microphone packets yet' });
    const micVadText = productionMic
      ? `${Number.isFinite(micVad.speechStarts) ? micVad.speechStarts : 0} starts / ${Number.isFinite(micVad.speechEnds) ? micVad.speechEnds : 0} ends · ${micVad.active ? 'speech active' : 'idle'}`
      : null;
    setMetric('mic-vad-events', micVadText, { noValueText: 'No voice activity events yet' });
    const micInterruptionText = productionVoice
      ? `${Number.isFinite(productionVoice.interruptionCount) ? productionVoice.interruptionCount : 0} interruptions${productionVoice.lastInterruptionReason ? ` · last ${productionVoice.lastInterruptionReason}` : ''}`
      : null;
    setMetric('mic-interruption-events', micInterruptionText, { noValueText: 'No interruption events yet' });
    const echoText = productionMic
      ? `echo ${micConstraints.echoCancellation === false ? 'off' : micConstraints.echoCancellation === true ? 'on' : 'unknown'} · noise ${micConstraints.noiseSuppression === false ? 'off' : micConstraints.noiseSuppression === true ? 'on' : 'unknown'} · AGC ${micConstraints.autoGainControl === false ? 'off' : micConstraints.autoGainControl === true ? 'on' : 'unknown'}`
      : null;
    setMetric('mic-echo-cancellation', echoText, { noValueText: 'No microphone capture active' });
    setMetric('latency-input-output', Number.isFinite(productionVoice?.inputToOutputLatencyMs) ? productionVoice.inputToOutputLatencyMs : null, { unit: 'ms' });
    const recentDelegation = Array.isArray(delegation.recent) && delegation.recent.length > 0 ? delegation.recent[delegation.recent.length - 1] : null;
    const delegationResultText = recentDelegation
      ? `${recentDelegation.tool ?? 'tool'} ${recentDelegation.ok ? 'ok' : 'failed'}${recentDelegation.code ? ` [${recentDelegation.code}]` : ''}`
      : Number.isFinite(delegation.results) && Number.isFinite(delegation.failures)
        ? `${delegation.results} ok / ${delegation.failures} failed`
        : null;
    setMetric('delegation-last-result', delegationResultText, { noValueText: 'No tool delegation yet' });
    setMetric('occupancy', workletActive ? engineStats.occupancyMs ?? null : null, { unit: 'ms' });
    setMetric('adaptive-prebuffer', workletActive ? engineStats.adaptivePrebufferMs ?? engineStats.prebufferMs ?? null : null, { unit: 'ms' });
    setMetric('underruns', workletActive ? engineStats.underrunEvents ?? null : null);
    setMetric('overruns', workletActive ? engineStats.overrunEvents ?? null : null);
    setMetric('chunk-interval', intervalText, { noValueText: formatMetricValue(null) });
    const jitterSource = activeTest?.kind === 'pcm' && activeTest.jitterMs > 0 ? 'simulated' : 'measured';
    setMetric('jitter', arrivals.jitterMs ?? null, { unit: 'ms', source: jitterSource, noValueText: formatMetricValue(null) });
    setMetric('drift', workletActive ? engineStats.driftMs ?? null : null, { unit: 'ms' });
    setMetric('context-state', ctxState ?? null);
    setMetric('context-sample-rate', ctxRate ?? null, { unit: 'Hz', digits: 0 });
    setMetric('input-sample-rate', engineStats?.inputSampleRate ?? activeTest?.sampleRate ?? null, { unit: 'Hz', digits: 0 });
    setMetric('output-sample-rate', engineStats?.outputSampleRate ?? ctxRate ?? null, { unit: 'Hz', digits: 0 });
    setMetric('dropped-chunks', arrivals.droppedChunks ?? null);
    setMetric('duplicate-chunks', arrivals.duplicateChunks ?? null);
    setMetric('interruption-count', interruptions.count ?? null);
    setMetric('interruption-reason', interruptions.last?.reason ?? null, { noValueText: 'None recorded' });
    setMetric('interruption-component', interruptions.last?.component ?? null, { noValueText: 'None recorded' });
    setMetric('speech-owner', ownership.owner ?? null, { noValueText: 'None selected' });
    setMetric('speech-generation', ownership.sessionGeneration ?? null);
    setMetric('speech-utterance', ownership.utteranceId ?? null, { noValueText: 'No active utterance' });
    setMetric('speech-playing', typeof ownership.playing === 'boolean' ? ownership.playing : null);
    setMetric('fps', perf.fps ?? null, { unit: 'fps' });
    setMetric('frame-avg', perf.averageFrameMs ?? null, { unit: 'ms' });
    setMetric('frame-max', perf.maxFrameMs ?? null, { unit: 'ms' });
    setMetric('event-loop-lag', perf.eventLoopLagMaxMs ?? null, { unit: 'ms' });
    setMetric('long-tasks', perf.longTasksSupported ? perf.longTaskCount : null);
    setMetric('audio-frame-correlation', perf.audioFrameCorrelation ?? null);
    setMetric('latency-base', baseLatency, { unit: 'ms' });
    setMetric('latency-output', outputLatency, { unit: 'ms' });
    setMetric('latency-queue', queueLatency, { unit: 'ms' });
    setMetric('latency-total', totalLatency, { unit: 'ms' });
    setMetric('latency-chunk-playback', latency.lastChunkToPlaybackMs ?? null, { unit: 'ms' });
    const peakValue = workletActive ? engineStats.peak ?? null : levels?.peak ?? null;
    const rmsValue = workletActive ? engineStats.rms ?? null : levels?.rms ?? null;
    if (workletActive && Number.isFinite(engineStats.peak)) {
      mixPlan.updateMeter('voice', { peak: engineStats.peak, rms: Number.isFinite(engineStats.rms) ? engineStats.rms : 0 });
    }
    setMetric('peak', peakValue);
    setMetric('rms', rmsValue);
    setMetric('level-source', workletActive ? 'AudioWorklet output' : levels ? levels.source : null, { noValueText: 'No active level source' });
    setMetric('worklet-status', workletActive ? 'AudioWorklet active' : engineStats?.workletAvailable ? 'Fallback active (worklet not loaded)' : 'Fallback/Unavailable');
    updateWaveform(snapshot, engineStats);
  }

  function exportReport() {
    const snapshot = diagnostics.snapshot();
    const engine = activeEngineStats();
    const perf = performanceSnapshot();
    const report = buildVoiceLabReport({
      snapshot: { ...snapshot, engine },
      productionDiagnostics: readProductionDiagnostics(),
      engineSource: activeEngineSource(),
      activeTest,
      fixtures: activeFixtures(),
      capabilities: capabilities(),
      performance: perf,
      narration: { ...narrationState, active: narrationState.active },
      microphone: { ...micState },
      activeLevels: activeLevels(),
      mixer: mixPlan.snapshot(),
      applicationVersion: options.appVersion ?? doc.querySelector?.('#app-version')?.textContent ?? null,
    });
    try {
      if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof doc.createElement === 'function') {
        const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const anchor = doc.createElement('a');
        anchor.href = url;
        anchor.download = `stagemind-voice-lab-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
        if (typeof anchor.click === 'function') anchor.click();
        setTimeout(() => {
          try {
            URL.revokeObjectURL(url);
          } catch {
            // ignore
          }
        }, 1000);
      }
    } catch {
      // Export still returns the report object if download is blocked.
    }
    setStatus('Exported Voice Lab diagnostic report as JSON (credentials redacted).');
    return report;
  }

  function resetDiagnostics() {
    clearTimers();
    if (activeTest && labPlayer) {
      const test = activeTest;
      activeTest = null;
      labPlayer.handleEvent({ action: 'cancel', owner: 'director', utteranceId: test.utteranceId, reason: 'reset' });
    }
    activeTest = null;
    stopNarration('reset', false);
    stopMicrophone(false);
    stopStress();
    diagnostics.reset();
    if (labPlayer && typeof labPlayer.resetStats === 'function') labPlayer.resetStats();
    resetPerformanceCorrelation();
    eventLoop = { lastTick: null, maxMs: 0, totalMs: 0, samples: 0 };
    longTasks.count = 0;
    longTasks.totalMs = 0;
    longTasks.maxMs = 0;
    frameTimes = [];
    fps = null;
    averageFrameMs = null;
    maxFrameMs = null;
    narrationState = { active: false, peak: null, rms: null, interruptions: 0, startedAt: null };
    micState = { ...micState, peak: null, rms: null };
    setStatus('Voice Lab diagnostics reset.');
    updateUi();
  }

  function samplePerformanceWindow(at) {
    if (performanceWindow.startedAt === null) {
      performanceWindow.startedAt = at;
      performanceWindow.frames = [];
      const currentUnderruns = activeEngineStats()?.worklet ? activeEngineStats()?.underrunEvents ?? null : null;
      performanceWindow.lastUnderrun = currentUnderruns;
      return;
    }
    if (at - performanceWindow.startedAt < 1000) return;
    const frames = performanceWindow.frames;
    if (frames.length > 0) {
      const mean = frames.reduce((sum, value) => sum + value, 0) / frames.length;
      const current = activeEngineStats();
      const underruns = current?.worklet ? current.underrunEvents ?? null : null;
      if (underruns !== null && performanceWindow.lastUnderrun !== null) {
        correlationPairs.push([mean, Math.max(0, underruns - performanceWindow.lastUnderrun)]);
        if (correlationPairs.length > 30) correlationPairs = correlationPairs.slice(-30);
      }
      performanceWindow.lastUnderrun = underruns;
    }
    performanceWindow.startedAt = at;
    performanceWindow.frames = [];
  }

  function frameLoop(timestamp) {
    if (disposed) return;
    const at = Number.isFinite(timestamp) ? timestamp : nowMs();
    if (lastFrameAt !== null) {
      const delta = Math.max(0, at - lastFrameAt);
      frameTimes.push(delta);
      if (frameTimes.length > 240) frameTimes = frameTimes.slice(-240);
      performanceWindow.frames.push(delta);
      if (frameTimes.length > 0) {
        const avg = frameTimes.reduce((sum, value) => sum + value, 0) / frameTimes.length;
        averageFrameMs = avg;
        fps = avg > 0 ? 1000 / avg : null;
        maxFrameMs = Math.max(...frameTimes);
      }
      samplePerformanceWindow(at);
    }
    lastFrameAt = at;
    drawStressFrame();
    if (typeof requestAnimationFrame === 'function') stressRafId = requestAnimationFrame(frameLoop);
    return undefined;
  }

  function setupMonitors() {
    try {
      if (typeof PerformanceObserver !== 'undefined' && Array.isArray(PerformanceObserver.supportedEntryTypes) && PerformanceObserver.supportedEntryTypes.includes('longtask')) {
        longTaskObserver = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            longTasks.count += 1;
            longTasks.totalMs += entry.duration;
            if (entry.duration > longTasks.maxMs) longTasks.maxMs = entry.duration;
          }
        });
        longTaskObserver.observe({ entryTypes: ['longtask'] });
        longTasks.supported = true;
      }
    } catch {
      longTasks.supported = false;
    }
    lagTimer = setInterval(() => {
      const at = nowMs();
      if (eventLoop.lastTick !== null) {
        const lag = Math.max(0, at - eventLoop.lastTick - 100);
        eventLoop.maxMs = Math.max(eventLoop.maxMs, lag);
        eventLoop.totalMs += lag;
        eventLoop.samples += 1;
      }
      eventLoop.lastTick = at;
    }, 100);
    uiTimer = setInterval(updateUi, 120);
    if (typeof requestAnimationFrame === 'function') stressRafId = requestAnimationFrame(frameLoop);
  }

  function wireControls() {
    ui.jitter?.addEventListener?.('input', () => {
      if (ui.jitterOut) ui.jitterOut.textContent = `${Number(ui.jitter.value) || 0} ms`;
    });
    ui.buffer?.addEventListener?.('input', () => {
      const config = bufferConfig();
      if (ui.bufferOut) ui.bufferOut.textContent = `${config.prebufferMs} ms`;
      if (labPlayer) labPlayer.configure(config);
    });
    ui.stressIntensity?.addEventListener?.('input', () => {
      if (ui.stressIntensityOut) ui.stressIntensityOut.textContent = `${Number(ui.stressIntensity.value) || 0}%`;
    });
    ui.liveConsent?.addEventListener?.('change', () => {
      if (ui.liveTest) ui.liveTest.disabled = !ui.liveConsent.checked;
    });
    ui.toneStart?.addEventListener?.('click', () => playSynthetic('tone'));
    ui.toneStop?.addEventListener?.('click', () => cancelActive('voice-lab-tone-stop'));
    ui.pcmStart?.addEventListener?.('click', () => playSynthetic('pcm'));
    ui.pcmStop?.addEventListener?.('click', () => cancelActive('voice-lab-pcm-stop'));
    ui.narrationStart?.addEventListener?.('click', () => void startNarration());
    ui.narrationStop?.addEventListener?.('click', () => stopNarration());
    ui.cancel?.addEventListener?.('click', () => {
      const cancelled = cancelActive('voice-lab-cancel');
      if (!cancelled) setStatus('Nothing active to cancel.');
    });
    ui.reset?.addEventListener?.('click', () => resetDiagnostics());
    ui.exportBtn?.addEventListener?.('click', () => exportReport());
    ui.stressToggle?.addEventListener?.('click', () => {
      if (stressActive) {
        stopStress();
        setStatus('Rendering stress test stopped.');
      } else {
        startStress();
      }
    });
    ui.micStart?.addEventListener?.('click', () => void startMicrophone());
    ui.micStop?.addEventListener?.('click', () => stopMicrophone());
    ui.liveTest?.addEventListener?.('click', () => void runLiveTest());
  }

  async function runLiveTest() {
    if (!ui.liveConsent?.checked) {
      liveStatusText = 'Explicit approval is required before a paid GPT-Live test can run.';
      setText(ui.liveStatus, liveStatusText);
      return null;
    }
    setText(ui.liveStatus, 'Requesting an opt-in GPT-Live test (provider charges may apply)…');
    try {
      const connectRes = await fetch('/api/live-canvas/conversation/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      const connectBody = await connectRes.json().catch(() => ({}));
      if (!connectRes.ok || connectBody.ok === false) {
        liveStatusText = redactDiagnosticText(connectBody.error ?? `GPT-Live connect failed (HTTP ${connectRes.status}).`, 240);
        setText(ui.liveStatus, liveStatusText);
        return { ok: false, error: liveStatusText };
      }
      const outputRes = await fetch('/api/live-canvas/conversation/audio-output', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ owner: 'director' }),
      });
      if (!outputRes.ok) {
        const body = await outputRes.json().catch(() => ({}));
        liveStatusText = redactDiagnosticText(body.error ?? `Speech output selection failed (HTTP ${outputRes.status}).`, 240);
        setText(ui.liveStatus, liveStatusText);
        return { ok: false, error: liveStatusText };
      }
      const messageRes = await fetch('/api/live-canvas/conversation/message', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message: 'Voice Diagnostics Lab audio check. Reply in one short spoken sentence.', speak: true }),
      });
      const messageBody = await messageRes.json().catch(() => ({}));
      if (!messageRes.ok || messageBody.ok === false) {
        liveStatusText = redactDiagnosticText(messageBody.error ?? `GPT-Live test failed (HTTP ${messageRes.status}).`, 240);
        setText(ui.liveStatus, liveStatusText);
        return { ok: false, error: liveStatusText };
      }
      liveStatusText = 'Live test speech requested. Measurements above update as PCM chunks arrive.';
      setText(ui.liveStatus, liveStatusText);
      return { ok: true, audio: messageBody.audio ?? null };
    } catch (error) {
      liveStatusText = redactDiagnosticText(`Live test request failed: ${error?.message ?? error}`, 240);
      setText(ui.liveStatus, liveStatusText);
      return { ok: false, error: liveStatusText };
    }
  }

  function updateLabels() {
    if (ui.jitterOut) ui.jitterOut.textContent = `${Number(ui.jitter?.value) || 0} ms`;
    if (ui.bufferOut) ui.bufferOut.textContent = `${Math.max(20, Number(ui.buffer?.value) || 120)} ms`;
    if (ui.stressIntensityOut) ui.stressIntensityOut.textContent = `${Number(ui.stressIntensity?.value) || 0}%`;
    if (ui.liveTest) ui.liveTest.disabled = !ui.liveConsent?.checked;
  }

  wireControls();
  updateLabels();
  setupMonitors();
  updateUi();

  const controller = {
    diagnostics,
    mixPlan,
    createMixGraph: () => (audioContext ? createAudioMixGraph(audioContext, mixPlan) : null),
    fixtureForTone,
    fixtureForPcm,
    fixtureForNarration,
    playSynthetic,
    cancelActive,
    startNarration,
    stopNarration,
    startMicrophone,
    stopMicrophone,
    startStress,
    stopStress,
    runLiveTest,
    resetDiagnostics,
    exportReport,
    snapshot: () => ({
      diagnostics: diagnostics.snapshot(),
      engine: activeEngineStats(),
      engineSource: activeEngineSource(),
      production: readProductionDiagnostics(),
      performance: performanceSnapshot(),
      capabilities: capabilities(),
      activeTest: activeTest ? { ...activeTest } : null,
      narration: { ...narrationState },
      microphone: { ...micState },
      mixer: mixPlan.snapshot(),
    }),
    updateUi,
    dispose() {
      disposed = true;
      clearTimers();
      stopMicrophone(false);
      stopNarration('dispose', false);
      stopStress();
      if (lagTimer) clearInterval(lagTimer);
      if (uiTimer) clearInterval(uiTimer);
      if (stressRafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(stressRafId);
      try {
        longTaskObserver?.disconnect?.();
      } catch {
        // ignore
      }
    },
  };

  return controller;
}
