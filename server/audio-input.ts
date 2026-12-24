// Bounded PCM16 microphone input utilities for the production GPT-Live path.
//
// The production conversation is microphone-free until the Director explicitly
// enables it. When enabled, the browser captures audio locally, downsamples to
// 24 kHz mono PCM16 and sends base64 chunks over the local director route. This
// module keeps validation, level metering, packet timing, duplicate/out-of-order
// rejection and voice-activity detection deterministic and testable offline.

import { randomBytes } from 'node:crypto';

export const PCM_INPUT_SAMPLE_RATE = 24000;
export const PCM_INPUT_CHANNELS = 1;
export const PCM_INPUT_MAX_CHUNK_BYTES = 32 * 1024;
export const PCM_INPUT_MAX_CHUNK_BASE64 = Math.ceil((PCM_INPUT_MAX_CHUNK_BYTES * 4) / 3) + 8;
export const PCM_INPUT_CLIP_LEVEL = 0.999;

export type MicrophoneMode = 'hands-free' | 'push-to-talk';
export type MicrophonePermission = 'granted' | 'prompt' | 'denied' | 'unavailable' | 'unknown';

export interface MicrophoneStartConfig {
  mode: MicrophoneMode;
  gain: number;
  muted: boolean;
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
  sampleRate: number;
  channels: number;
  deviceSelected: boolean;
  deviceLabel: string | null;
  permission: MicrophonePermission;
  browserSampleRate: number | null;
}

export function normalizeMicrophoneStartConfig(input: unknown): { ok: true; config: MicrophoneStartConfig } | { ok: false; error: string } {
  if (input === undefined || input === null) input = {};
  if (typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'Microphone configuration must be an object.' };
  const raw = input as Record<string, unknown>;
  const mode: MicrophoneMode = raw.mode === 'push-to-talk' ? 'push-to-talk' : 'hands-free';
  const gain = typeof raw.gain === 'number' && Number.isFinite(raw.gain) ? Math.min(2, Math.max(0, raw.gain)) : 1;
  const booleanOr = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback);
  const sampleRate = raw.sampleRate === PCM_INPUT_SAMPLE_RATE ? PCM_INPUT_SAMPLE_RATE : PCM_INPUT_SAMPLE_RATE;
  const channels = PCM_INPUT_CHANNELS;
  let deviceLabel: string | null = null;
  if (typeof raw.deviceLabel === 'string') {
    let cleaned = '';
    for (const character of raw.deviceLabel) {
      const code = character.charCodeAt(0);
      cleaned += code < 32 || code === 127 ? ' ' : character;
    }
    const trimmed = cleaned.trim().slice(0, 80);
    deviceLabel = trimmed || null;
  }
  const permissionRaw = raw.permission;
  const permission: MicrophonePermission =
    permissionRaw === 'granted' || permissionRaw === 'prompt' || permissionRaw === 'denied' || permissionRaw === 'unavailable'
      ? permissionRaw
      : 'unknown';
  const browserRate = typeof raw.browserSampleRate === 'number' && Number.isFinite(raw.browserSampleRate) && raw.browserSampleRate > 0
    ? Math.round(raw.browserSampleRate)
    : null;
  return {
    ok: true,
    config: {
      mode,
      gain,
      muted: booleanOr(raw.muted, false),
      echoCancellation: booleanOr(raw.echoCancellation, true),
      noiseSuppression: booleanOr(raw.noiseSuppression, true),
      autoGainControl: booleanOr(raw.autoGainControl, true),
      sampleRate,
      channels,
      deviceSelected: raw.deviceSelected === true,
      deviceLabel,
      permission,
      browserSampleRate: browserRate,
    },
  };
}

export function newCaptureId(): string {
  return `mic_${randomBytes(8).toString('hex')}`;
}

export interface DecodedPcmInput {
  ok: true;
  bytes: number;
  samples: Float32Array;
  durationMs: number;
}

export type PcmDecodeResult = DecodedPcmInput | { ok: false; error: string; code: string };

export function decodePcm16Base64(value: unknown): PcmDecodeResult {
  if (typeof value !== 'string' || value.length === 0) return { ok: false, error: 'Audio chunk is empty.', code: 'audio.empty' };
  if (value.length > PCM_INPUT_MAX_CHUNK_BASE64) return { ok: false, error: 'Audio chunk exceeds the bounded chunk size.', code: 'audio.too_large' };
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return { ok: false, error: 'Audio chunk is not valid base64.', code: 'audio.invalid' };
  let buffer: Buffer;
  try {
    buffer = Buffer.from(value, 'base64');
  } catch {
    return { ok: false, error: 'Audio chunk could not be decoded.', code: 'audio.invalid' };
  }
  if (buffer.length === 0) return { ok: false, error: 'Audio chunk is empty.', code: 'audio.empty' };
  if (buffer.length > PCM_INPUT_MAX_CHUNK_BYTES) return { ok: false, error: 'Audio chunk exceeds the bounded chunk size.', code: 'audio.too_large' };
  if (buffer.length % 2 !== 0) return { ok: false, error: 'PCM16 audio chunk must contain whole samples.', code: 'audio.unaligned' };
  const sampleCount = buffer.length / 2;
  const samples = new Float32Array(sampleCount);
  for (let index = 0; index < sampleCount; index += 1) {
    samples[index] = buffer.readInt16LE(index * 2) / 32768;
  }
  return {
    ok: true,
    bytes: buffer.length,
    samples,
    durationMs: (sampleCount / PCM_INPUT_SAMPLE_RATE) * 1000,
  };
}

export interface InputLevel {
  peak: number;
  rms: number;
  clippedSamples: number;
  clipped: boolean;
}

export function analyzeInputLevels(samples: Float32Array): InputLevel {
  if (!samples || samples.length === 0) return { peak: 0, rms: 0, clippedSamples: 0, clipped: false };
  let peak = 0;
  let sumSquares = 0;
  let clippedSamples = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const value = samples[index]!;
    const abs = Math.abs(value);
    if (abs > peak) peak = abs;
    if (abs >= PCM_INPUT_CLIP_LEVEL) clippedSamples += 1;
    sumSquares += value * value;
  }
  const rms = Math.sqrt(sumSquares / samples.length);
  return {
    peak: round6(peak),
    rms: round6(rms),
    clippedSamples,
    clipped: clippedSamples > 0,
  };
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function linearToDb(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return -Infinity;
  return 20 * Math.log10(value);
}

export function dbToLinear(db: number): number {
  if (!Number.isFinite(db)) return 0;
  return 10 ** (db / 20);
}

export interface VoiceActivityOptions {
  thresholdDb?: number;
  releaseDb?: number;
  attackMs?: number;
  releaseMs?: number;
  now?: () => number;
}

export interface VoiceActivityResult {
  speech: boolean;
  speechStart: boolean;
  speechEnd: boolean;
  levelDb: number | null;
  speechActiveMs: number;
  lastEvent: 'speech-start' | 'speech-end' | null;
  lastEventAt: number | null;
}

export interface VoiceActivityDetector {
  process(input: { rms: number; peak?: number; durationMs: number; at?: number }): VoiceActivityResult;
  active(): boolean;
  stats(): {
    active: boolean;
    speechStarts: number;
    speechEnds: number;
    lastEvent: 'speech-start' | 'speech-end' | null;
    lastEventAt: number | null;
    speechActiveMs: number;
  };
  reset(): void;
}

/**
 * Deterministic energy VAD with hysteresis and time-based attack/release.
 * It is intentionally simple: measured RMS crosses an attack threshold for an
 * attack window to start speech, and stays below a release threshold for a
 * release window (hangover) to end it. It never reasons about content.
 */
export function createVoiceActivityDetector(options: VoiceActivityOptions = {}): VoiceActivityDetector {
  const startDb = Number.isFinite(options.thresholdDb) ? options.thresholdDb! : -45;
  const releaseDb = Number.isFinite(options.releaseDb) ? options.releaseDb! : -52;
  const attackMs = Number.isFinite(options.attackMs) ? Math.max(0, options.attackMs!) : 40;
  const releaseMs = Number.isFinite(options.releaseMs) ? Math.max(0, options.releaseMs!) : 350;
  const now = options.now ?? Date.now;
  const startLinear = dbToLinear(startDb);
  const releaseLinear = dbToLinear(releaseDb);
  let speaking = false;
  let aboveMs = 0;
  let belowMs = 0;
  let speechStarts = 0;
  let speechEnds = 0;
  let speechActiveMs = 0;
  let lastEvent: 'speech-start' | 'speech-end' | null = null;
  let lastEventAt: number | null = null;

  function process(input: { rms: number; peak?: number; durationMs: number; at?: number }): VoiceActivityResult {
    const duration = Number.isFinite(input.durationMs) ? Math.max(0, input.durationMs) : 0;
    const at = Number.isFinite(input.at) ? input.at! : now();
    const rms = Number.isFinite(input.rms) ? Math.max(0, input.rms) : 0;
    const levelDb = linearToDb(rms);
    const loud = rms >= startLinear;
    const sustaining = rms >= releaseLinear;
    let speechStart = false;
    let speechEnd = false;

    if (!speaking) {
      if (loud) aboveMs += duration;
      else aboveMs = 0;
      if (aboveMs >= attackMs && loud) {
        speaking = true;
        speechStarts += 1;
        speechStart = true;
        lastEvent = 'speech-start';
        lastEventAt = at;
        belowMs = 0;
        speechActiveMs = 0;
      }
    } else {
      speechActiveMs += duration;
      if (sustaining) {
        belowMs = 0;
      } else {
        belowMs += duration;
        if (belowMs >= releaseMs) {
          speaking = false;
          speechEnds += 1;
          speechEnd = true;
          lastEvent = 'speech-end';
          lastEventAt = at;
          aboveMs = 0;
        }
      }
    }
    return {
      speech: speaking,
      speechStart,
      speechEnd,
      levelDb: Number.isFinite(levelDb) ? Math.round(levelDb * 100) / 100 : null,
      speechActiveMs: Math.round(speechActiveMs),
      lastEvent,
      lastEventAt,
    };
  }

  return {
    process,
    active: () => speaking,
    stats: () => ({
      active: speaking,
      speechStarts,
      speechEnds,
      lastEvent,
      lastEventAt,
      speechActiveMs: Math.round(speechActiveMs),
    }),
    reset() {
      speaking = false;
      aboveMs = 0;
      belowMs = 0;
      speechStarts = 0;
      speechEnds = 0;
      speechActiveMs = 0;
      lastEvent = null;
      lastEventAt = null;
    },
  };
}

export interface AudioInputSnapshot {
  chunks: number;
  bytes: number;
  durationMs: number;
  peak: number;
  rms: number;
  lastPeak: number | null;
  lastRms: number | null;
  lastLevelDb: number | null;
  clippingChunks: number;
  clippedSamples: number;
  droppedChunks: number;
  duplicateChunks: number;
  intervalMs: {
    count: number;
    last: number | null;
    average: number | null;
    min: number | null;
    max: number | null;
    jitter: number | null;
  };
  lastSeq: number | null;
  firstChunkAt: number | null;
  lastChunkAt: number | null;
}

export interface AudioInputTracker {
  /** Returns false for duplicate or out-of-order sequence numbers. */
  recordChunk(input: { at: number; seq?: number | null; bytes: number; durationMs: number; level: InputLevel }): { ok: boolean; duplicate: boolean; intervalMs: number | null };
  noteVad(result: VoiceActivityResult): void;
  vad(): ReturnType<VoiceActivityDetector['stats']>;
  snapshot(): AudioInputSnapshot;
  reset(now?: number): void;
}

export function createAudioInputTracker(options: { detector?: VoiceActivityDetector; now?: () => number } = {}): AudioInputTracker {
  const detector = options.detector ?? createVoiceActivityDetector();
  const now = options.now ?? Date.now;
  let chunks = 0;
  let bytes = 0;
  let durationMs = 0;
  let peak = 0;
  let squaredSum = 0;
  let squaredCount = 0;
  let lastPeak: number | null = null;
  let lastRms: number | null = null;
  let lastLevelDb: number | null = null;
  let clippingChunks = 0;
  let clippedSamples = 0;
  let droppedChunks = 0;
  let duplicateChunks = 0;
  let lastSeq: number | null = null;
  let firstChunkAt: number | null = null;
  let lastChunkAt: number | null = null;
  let intervals: number[] = [];

  function intervalSummary() {
    if (intervals.length === 0) {
      return { count: 0, last: null, average: null, min: null, max: null, jitter: null };
    }
    const count = intervals.length;
    const average = intervals.reduce((sum, value) => sum + value, 0) / count;
    let jitter: number | null = null;
    if (count > 1) {
      let total = 0;
      for (let index = 1; index < count; index += 1) total += Math.abs(intervals[index]! - intervals[index - 1]!);
      jitter = Math.round((total / (count - 1)) * 1000) / 1000;
    }
    return {
      count,
      last: round6(intervals[count - 1]!),
      average: Math.round(average * 1000) / 1000,
      min: round6(Math.min(...intervals)),
      max: round6(Math.max(...intervals)),
      jitter,
    };
  }

  function recordChunk(input: { at: number; seq?: number | null; bytes: number; durationMs: number; level: InputLevel }) {
    const at = Number.isFinite(input.at) ? input.at : now();
    const seq = typeof input.seq === 'number' && Number.isInteger(input.seq) ? input.seq : null;
    if (seq !== null && lastSeq !== null) {
      if (seq === lastSeq) {
        duplicateChunks += 1;
        return { ok: false, duplicate: true, intervalMs: null };
      }
      if (seq < lastSeq) {
        duplicateChunks += 1;
        return { ok: false, duplicate: true, intervalMs: null };
      }
      if (seq > lastSeq + 1) droppedChunks += seq - lastSeq - 1;
    }
    if (seq !== null) lastSeq = seq;
    let intervalMs: number | null = null;
    if (lastChunkAt !== null) {
      intervalMs = Math.max(0, at - lastChunkAt);
      intervals.push(intervalMs);
      if (intervals.length > 64) intervals = intervals.slice(-64);
    }
    if (firstChunkAt === null) firstChunkAt = at;
    lastChunkAt = at;
    chunks += 1;
    bytes += Math.max(0, input.bytes);
    durationMs += Math.max(0, input.durationMs);
    peak = Math.max(peak, input.level.peak);
    lastPeak = input.level.peak;
    lastRms = input.level.rms;
    lastLevelDb = Number.isFinite(linearToDb(input.level.rms)) ? Math.round(linearToDb(input.level.rms) * 100) / 100 : null;
    const sampleCount = Math.max(1, Math.round((input.durationMs / 1000) * PCM_INPUT_SAMPLE_RATE));
    squaredSum += input.level.rms * input.level.rms * sampleCount;
    squaredCount += sampleCount;
    if (input.level.clipped) {
      clippingChunks += 1;
      clippedSamples += input.level.clippedSamples;
    }
    return { ok: true, duplicate: false, intervalMs };
  }

  function noteVad(result: VoiceActivityResult) {
    if (Number.isFinite(result.levelDb)) lastLevelDb = result.levelDb;
  }

  return {
    recordChunk,
    noteVad,
    vad: () => detector.stats(),
    snapshot() {
      return {
        chunks,
        bytes,
        durationMs: Math.round(durationMs * 1000) / 1000,
        peak: round6(peak),
        rms: squaredCount > 0 ? round6(Math.sqrt(squaredSum / squaredCount)) : 0,
        lastPeak,
        lastRms,
        lastLevelDb,
        clippingChunks,
        clippedSamples,
        droppedChunks,
        duplicateChunks,
        intervalMs: intervalSummary(),
        lastSeq,
        firstChunkAt,
        lastChunkAt,
      };
    },
    reset() {
      chunks = 0;
      bytes = 0;
      durationMs = 0;
      peak = 0;
      squaredSum = 0;
      squaredCount = 0;
      lastPeak = null;
      lastRms = null;
      lastLevelDb = null;
      clippingChunks = 0;
      clippedSamples = 0;
      droppedChunks = 0;
      duplicateChunks = 0;
      lastSeq = null;
      firstChunkAt = null;
      lastChunkAt = null;
      intervals = [];
      detector.reset();
    },
  };
}
