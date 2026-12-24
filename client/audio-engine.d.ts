export interface EngineConfig {
  inputSampleRate: number;
  prebufferMs: number;
  lowWaterMs: number;
  highWaterMs: number;
  capacityMs: number;
  rampMs: number;
  adaptive: boolean;
  workletUrl: string;
  workletProcessor: string;
  statsIntervalBlocks: number;
}

export interface EngineContextInfo {
  available: boolean;
  state: string | null;
  sampleRate: number | null;
  baseLatencyMs: number | null;
  outputLatencyMs: number | null;
}

export interface AudioEngineStats {
  mode: string;
  worklet: boolean;
  workletAvailable: boolean;
  context: EngineContextInfo;
  config: EngineConfig;
  inputSampleRate: number;
  outputSampleRate: number | null;
  chunksPushed: number;
  bytesPushed: number;
  workletStats?: boolean;
  playbacksStarted: number;
  fallbackError: string | null;
  bufferCapacityMs: number;
  prebufferMs: number;
  lowWaterMs: number;
  highWaterMs: number;
  state: string;
  occupancyMs: number | null;
  occupancyFrames: number | null;
  maxOccupancyMs: number | null;
  averageOccupancyMs: number | null;
  adaptivePrebufferMs: number | null;
  underrunEvents: number | null;
  underrunFrames: number | null;
  overrunEvents: number | null;
  overrunFrames: number | null;
  droppedChunks: number | null;
  peak: number | null;
  rms: number | null;
  waveform: number[] | null;
  driftMs: number | null;
  latencyMs: number | null;
  chunksReceived: number | null;
  framesReceived?: number | null;
  consumedInputFrames?: number | null;
  outputFramesSinceStart?: number | null;
  receivedMs?: number | null;
  playedMs?: number | null;
  finished: boolean;
  bufferedMs?: number;
  sourcePeak?: number | null;
  sourceRms?: number | null;
}

export interface PcmStreamBuffer {
  capacityFrames: number;
  push(samples: Float32Array | number[]): number;
  peek(step?: number): number | null;
  consume(frames: number, step?: number): { output: Float32Array; produced: number; underrun: number };
  availableFrames(): number;
  availableMs(sampleRate: number): number;
  stats(): { capacityFrames: number; availableFrames: number; baseAbs: number; endAbs: number; readAbs: number; overrunEvents: number; overrunFrames: number };
  reset(): void;
}

export interface AudioEngineOptions {
  audioContext?: unknown;
  config?: Partial<EngineConfig>;
  workletUrl?: string;
  preferWorklet?: boolean;
  diagnostics?: unknown;
  now?: () => number;
  AudioWorkletNode?: unknown;
  onPlaybackStart?: (entry: { utteranceId: string | null; at: number; engine: string }) => void;
  onPlaybackEnd?: (entry: { utteranceId: string | null; engine: string }) => void;
  onInterruption?: (entry: { reason: string; component: string; utteranceId: string | null }) => void;
  onStats?: (stats: AudioEngineStats) => void;
  onReady?: (entry: { mode: string; worklet: boolean }) => void;
}

export interface AudioEngine {
  arm(): unknown;
  ensureReady(): Promise<boolean>;
  startUtterance(input?: { utteranceId?: string | null; inputSampleRate?: number }): boolean;
  pushPcm(samples: Float32Array | Int16Array | number[]): boolean;
  finishUtterance(): boolean;
  flush(reason?: string): boolean;
  stop(reason?: string): boolean;
  configure(next?: Partial<EngineConfig>): EngineConfig;
  setGain(gain: number): boolean;
  getStats(): AudioEngineStats;
  getConfig(): EngineConfig;
  resetStats(): void;
  dispose(): void;
  getContext(): unknown;
  getMode(): string;
}

export const DEFAULT_ENGINE_CONFIG: EngineConfig;
export function msToFrames(ms: number, sampleRate: number): number;
export function framesToMs(frames: number, sampleRate: number): number;
export function normalizeEngineConfig(input?: Partial<EngineConfig>, base?: EngineConfig): EngineConfig;
export function createPcmStreamBuffer(capacityFrames: number): PcmStreamBuffer;
export function resampleFloat32(input: Float32Array, inputRate: number, outputRate: number): Float32Array;
export function computeLevelStats(samples: Float32Array): { peak: number; rms: number; samples: number };
export function createAudioEngine(options?: AudioEngineOptions): AudioEngine;
