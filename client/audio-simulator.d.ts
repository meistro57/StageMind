export interface DeliveryPlanEntry {
  seq: number;
  frames: number;
  durationMs: number;
  arrivalMs: number;
  duplicate: boolean;
  dropped: boolean;
}

export interface ChunkDeliveryPlan {
  sampleRate: number;
  chunkFrames: number[];
  deliveries: DeliveryPlanEntry[];
  droppedSeqs: number[];
  duplicateSeqs: number[];
  totalFrames: number;
  totalDurationMs: number;
  lastArrivalMs: number;
}

export interface DeliveryMetrics {
  deliveredChunks: number;
  duplicateChunks: number;
  droppedChunks: number;
  intervals: number[];
  lastIntervalMs: number | null;
  minIntervalMs: number | null;
  maxIntervalMs: number | null;
  averageIntervalMs: number | null;
  jitterMs: number | null;
}

export interface PlaybackSimulationResult {
  mode: string;
  underrunEvents: number;
  underrunFrames: number;
  underrunMs: number;
  overrunEvents: number;
  overrunFrames: number;
  droppedChunks: number;
  duplicateChunks: number;
  startupLatencyMs: number | null;
  playbackDurationMs: number;
  endToEndMs: number | null;
  peakOccupancyMs: number;
  averageOccupancyMs: number;
  finalOccupancyMs: number;
  finished: boolean;
  adaptivePrebufferMs?: number;
}

export interface AudioIntegrityScenario {
  name: string;
  description: string;
  delivery: DeliveryMetrics;
  stalls?: Array<{ startMs: number; endMs: number }>;
  naive: PlaybackSimulationResult;
  endBuffered: PlaybackSimulationResult;
  ring: PlaybackSimulationResult;
}

export interface AudioIntegrityReport {
  schema: string;
  schemaVersion: number;
  generatedAt: string | null;
  fixture: Record<string, unknown>;
  scenarios: AudioIntegrityScenario[];
}

export function createSeededRandom(seed?: number): () => number;
export function planChunkDelivery(options?: {
  chunks?: Array<number | { frames: number }>;
  sampleRate?: number;
  jitterMs?: number;
  fixedDelayMs?: number;
  burstIntervalMs?: number;
  burstSize?: number;
  duplicateEvery?: number;
  dropEvery?: number;
  seed?: number;
}): ChunkDeliveryPlan;
export function computeDeliveryMetrics(deliveries: DeliveryPlanEntry[]): DeliveryMetrics;
export function simulatePcmPlayback(options?: {
  deliveries?: DeliveryPlanEntry[];
  sampleRate?: number;
  mode?: 'naive' | 'endBuffered' | 'ring';
  prebufferMs?: number;
  lowWaterMs?: number;
  highWaterMs?: number;
  capacityMs?: number;
  adaptive?: boolean;
  mainThreadStallsMs?: Array<{ startMs: number; endMs: number }>;
}): PlaybackSimulationResult;
export function runAudioIntegrityHarness(options?: {
  sampleRate?: number;
  durationSeconds?: number;
  pattern?: number[];
  generatedAt?: string | null;
}): AudioIntegrityReport;
