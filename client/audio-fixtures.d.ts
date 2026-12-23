export const DEFAULT_FIXTURE_RATE: number;
export const DEFAULT_SINE_SECONDS: number;
export const VARIABLE_CHUNK_PATTERN: number[];

export interface SineOptions {
  sampleRate?: number;
  durationSeconds?: number;
  frequencyHz?: number;
  amplitude?: number;
  phase?: number;
}

export interface SpeechOptions {
  sampleRate?: number;
  durationSeconds?: number;
  amplitude?: number;
}

export interface SyntheticPcmChunks {
  kind: string;
  format: string;
  sampleRate: number;
  durationSeconds: number;
  totalFrames: number;
  totalBytes: number;
  chunkFrames: number[];
  chunks: string[];
}

export interface SpeechFixture {
  kind: string;
  format: string;
  sampleRate: number;
  durationSeconds: number;
  totalFrames: number;
  totalBytes: number;
  samples: Int16Array;
  wav: Uint8Array;
}

export function generateSinePcm16(options?: SineOptions): Int16Array;
export function generateSineFloat32(options?: SineOptions): Float32Array;
export function generateSpeechLikePcm16(options?: SpeechOptions): Int16Array;
export function int16ToBytes(samples: Int16Array): Uint8Array;
export function bytesToInt16(bytes: Uint8Array): Int16Array;
export function float32ToInt16(samples: Float32Array): Int16Array;
export function int16ToFloat32(samples: Int16Array): Float32Array;
export function encodeWavPcm16(samples: Int16Array, sampleRate?: number): Uint8Array;
export function uint8ToBase64(bytes: Uint8Array): string;
export function base64ToBytes(base64: string): Uint8Array;
export function int16ToBase64(samples: Int16Array): string;
export function base64ToInt16(base64: string): Int16Array;
export function splitPcmIntoVariableChunks(samples: Int16Array, options?: { pattern?: number[] }): Int16Array[];
export function createSyntheticPcmChunks(options?: {
  sampleRate?: number;
  durationSeconds?: number;
  pattern?: number[];
  speechLike?: boolean;
  frequencyHz?: number;
  amplitude?: number;
}): SyntheticPcmChunks;
export function createSpeechFixture(options?: SpeechOptions): SpeechFixture;
export function fixtureSummary(fixture: Partial<SpeechFixture | SyntheticPcmChunks> | null | undefined): Record<string, unknown> | null;
