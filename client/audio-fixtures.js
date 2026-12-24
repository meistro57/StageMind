// Deterministic offline audio fixtures shared by tests, the integrity harness
// and the Director Voice Diagnostics Lab. No fixture downloads or records a
// real voice: every sample is generated locally from a fixed formula so two
// runs produce identical bytes.

export const DEFAULT_FIXTURE_RATE = 24000;
export const DEFAULT_SINE_SECONDS = 60;
export const VARIABLE_CHUNK_PATTERN = [240, 480, 120, 960, 720, 360, 1440, 300];

function clampInt16(value) {
  const rounded = Math.round(value);
  if (rounded > 32767) return 32767;
  if (rounded < -32768) return -32768;
  return rounded;
}

export function generateSinePcm16(options = {}) {
  const sampleRate = Number.isFinite(options.sampleRate) && options.sampleRate > 0
    ? Math.round(options.sampleRate)
    : DEFAULT_FIXTURE_RATE;
  const durationSeconds = Number.isFinite(options.durationSeconds) && options.durationSeconds >= 0
    ? options.durationSeconds
    : DEFAULT_SINE_SECONDS;
  const frequencyHz = Number.isFinite(options.frequencyHz) && options.frequencyHz > 0
    ? options.frequencyHz
    : 440;
  const amplitude = Number.isFinite(options.amplitude)
    ? Math.min(1, Math.max(0, options.amplitude))
    : 0.25;
  const phase = Number.isFinite(options.phase) ? options.phase : 0;
  const frames = Math.max(0, Math.round(sampleRate * durationSeconds));
  const output = new Int16Array(frames);
  const scale = amplitude * 32767;
  for (let index = 0; index < frames; index += 1) {
    output[index] = clampInt16(Math.sin((2 * Math.PI * frequencyHz * index) / sampleRate + phase) * scale);
  }
  return output;
}

export function generateSineFloat32(options = {}) {
  const pcm = generateSinePcm16(options);
  const output = new Float32Array(pcm.length);
  for (let index = 0; index < pcm.length; index += 1) output[index] = pcm[index] / 32768;
  return output;
}

// A deterministic speech-like signal: harmonic formants with syllable-shaped
// envelopes and short pauses. It is intentionally not a recording of a person,
// but it exercises the same duration, level and gap shapes as prerecorded
// narration.
export function generateSpeechLikePcm16(options = {}) {
  const sampleRate = Number.isFinite(options.sampleRate) && options.sampleRate > 0
    ? Math.round(options.sampleRate)
    : DEFAULT_FIXTURE_RATE;
  const durationSeconds = Number.isFinite(options.durationSeconds) && options.durationSeconds >= 0
    ? options.durationSeconds
    : 6;
  const amplitude = Number.isFinite(options.amplitude)
    ? Math.min(1, Math.max(0, options.amplitude))
    : 0.32;
  const frames = Math.max(0, Math.round(sampleRate * durationSeconds));
  const output = new Int16Array(frames);
  const syllables = 26;
  const syllableSeconds = durationSeconds > 0 ? Math.max(durationSeconds / syllables, 0.08) : 0.1;
  const scale = amplitude * 32767;
  const formantSets = [
    [180, 720, 1450, 2600],
    [210, 900, 1750, 2900],
    [150, 640, 1250, 2300],
    [240, 1020, 2050, 3200],
  ];
  for (let index = 0; index < frames; index += 1) {
    const time = index / sampleRate;
    const syllable = Math.floor(time / syllableSeconds);
    const within = (time - syllable * syllableSeconds) / syllableSeconds;
    const pause = syllable % 7 === 5;
    if (pause) continue;
    const envelope = Math.pow(Math.max(0, Math.sin(Math.PI * within)), 0.7);
    const formants = formantSets[syllable % formantSets.length];
    const base = formants[0] + (syllable % 5) * 7;
    let sample = 0;
    for (let partial = 0; partial < formants.length; partial += 1) {
      const weight = 1 / (partial + 1.35);
      sample += Math.sin(2 * Math.PI * (formants[partial] + base * 0.04) * time + partial * 0.7) * weight;
    }
    sample += Math.sin(2 * Math.PI * base * time) * 0.65;
    output[index] = clampInt16(sample * envelope * scale * 0.42);
  }
  return output;
}

export function int16ToBytes(samples) {
  const bytes = new Uint8Array(samples.length * 2);
  for (let index = 0; index < samples.length; index += 1) {
    const sample = clampInt16(samples[index]);
    bytes[index * 2] = sample & 0xff;
    bytes[index * 2 + 1] = (sample >> 8) & 0xff;
  }
  return bytes;
}

export function bytesToInt16(bytes) {
  const length = Math.floor(bytes.length / 2);
  const samples = new Int16Array(length);
  for (let index = 0; index < length; index += 1) {
    const low = bytes[index * 2];
    const high = bytes[index * 2 + 1];
    const value = low | (high << 8);
    samples[index] = value & 0x8000 ? value | 0xffff0000 : value;
  }
  return samples;
}

export function float32ToInt16(samples) {
  const output = new Int16Array(samples.length);
  for (let index = 0; index < samples.length; index += 1) {
    output[index] = clampInt16((samples[index] ?? 0) * 32767);
  }
  return output;
}

export function int16ToFloat32(samples) {
  const output = new Float32Array(samples.length);
  for (let index = 0; index < samples.length; index += 1) output[index] = samples[index] / 32768;
  return output;
}

export function encodeWavPcm16(samples, sampleRate = DEFAULT_FIXTURE_RATE) {
  const dataBytes = int16ToBytes(samples);
  const header = new Uint8Array(44);
  const view = new DataView(header.buffer);
  const writeText = (offset, text) => {
    for (let index = 0; index < text.length; index += 1) header[offset + index] = text.charCodeAt(index);
  };
  writeText(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes.length, true);
  writeText(8, 'WAVE');
  writeText(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeText(36, 'data');
  view.setUint32(40, dataBytes.length, true);
  const output = new Uint8Array(header.length + dataBytes.length);
  output.set(header, 0);
  output.set(dataBytes, header.length);
  return output;
}

export function uint8ToBase64(bytes) {
  let binary = '';
  const step = 0x2000;
  for (let offset = 0; offset < bytes.length; offset += step) {
    const slice = bytes.subarray(offset, Math.min(bytes.length, offset + step));
    binary += String.fromCharCode(...slice);
  }
  if (typeof btoa === 'function') return btoa(binary);
  return globalThis.Buffer.from(bytes).toString('base64');
}

export function base64ToBytes(base64) {
  if (typeof atob === 'function') {
    const binary = atob(base64);
    const output = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) output[index] = binary.charCodeAt(index);
    return output;
  }
  return new Uint8Array(globalThis.Buffer.from(base64, 'base64'));
}

export function int16ToBase64(samples) {
  return uint8ToBase64(int16ToBytes(samples));
}

export function base64ToInt16(base64) {
  return bytesToInt16(base64ToBytes(base64));
}

export function splitPcmIntoVariableChunks(samples, options = {}) {
  const pattern = Array.isArray(options.pattern) && options.pattern.length > 0
    ? options.pattern.map((value) => Math.max(1, Math.round(Number(value) || 1)))
    : VARIABLE_CHUNK_PATTERN;
  const chunks = [];
  let offset = 0;
  let patternIndex = 0;
  while (offset < samples.length) {
    const size = Math.min(pattern[patternIndex % pattern.length], samples.length - offset);
    chunks.push(samples.subarray(offset, offset + size));
    offset += size;
    patternIndex += 1;
  }
  return chunks;
}

export function createSyntheticPcmChunks(options = {}) {
  const sampleRate = Number.isFinite(options.sampleRate) && options.sampleRate > 0
    ? Math.round(options.sampleRate)
    : DEFAULT_FIXTURE_RATE;
  const durationSeconds = Number.isFinite(options.durationSeconds) && options.durationSeconds > 0
    ? options.durationSeconds
    : 8;
  const samples = options.speechLike === false
    ? generateSinePcm16({ sampleRate, durationSeconds, frequencyHz: options.frequencyHz ?? 330, amplitude: options.amplitude ?? 0.22 })
    : generateSpeechLikePcm16({ sampleRate, durationSeconds, amplitude: options.amplitude });
  const chunkSamples = splitPcmIntoVariableChunks(samples, { pattern: options.pattern });
  const chunks = chunkSamples.map((chunk) => int16ToBase64(chunk));
  return {
    kind: 'synthetic-pcm16',
    format: 'audio/pcm',
    sampleRate,
    durationSeconds: samples.length / sampleRate,
    totalFrames: samples.length,
    totalBytes: samples.length * 2,
    chunkFrames: chunkSamples.map((chunk) => chunk.length),
    chunks,
  };
}

export function createSpeechFixture(options = {}) {
  const sampleRate = Number.isFinite(options.sampleRate) && options.sampleRate > 0
    ? Math.round(options.sampleRate)
    : DEFAULT_FIXTURE_RATE;
  const durationSeconds = Number.isFinite(options.durationSeconds) && options.durationSeconds > 0
    ? options.durationSeconds
    : 6;
  const samples = generateSpeechLikePcm16({ sampleRate, durationSeconds, amplitude: options.amplitude });
  const wav = encodeWavPcm16(samples, sampleRate);
  return {
    kind: 'prerecorded-speech-fixture',
    format: 'audio/wav',
    sampleRate,
    durationSeconds: samples.length / sampleRate,
    totalFrames: samples.length,
    totalBytes: wav.length,
    samples,
    wav,
  };
}

export function fixtureSummary(fixture) {
  if (!fixture || typeof fixture !== 'object') return null;
  return {
    kind: fixture.kind ?? 'unknown',
    format: fixture.format ?? null,
    sampleRate: fixture.sampleRate ?? null,
    durationSeconds: Number.isFinite(fixture.durationSeconds) ? Math.round(fixture.durationSeconds * 1000) / 1000 : null,
    totalFrames: fixture.totalFrames ?? null,
    totalBytes: fixture.totalBytes ?? null,
    chunkCount: Array.isArray(fixture.chunkFrames) ? fixture.chunkFrames.length : null,
  };
}
