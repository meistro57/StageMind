export interface ArrivalMetrics {
  chunkCount: number;
  lastIntervalMs: number | null;
  minIntervalMs: number | null;
  maxIntervalMs: number | null;
  averageIntervalMs: number | null;
  jitterMs: number | null;
  intervals: number[];
}

export interface AudioDiagnosticsSnapshot {
  measuredAt: number;
  chunkArrivals: {
    count: number;
    bytes: number;
    droppedChunks: number;
    duplicateChunks: number;
    lastIntervalMs: number | null;
    minIntervalMs: number | null;
    maxIntervalMs: number | null;
    averageIntervalMs: number | null;
    jitterMs: number | null;
    intervals: number[];
  };
  interruptions: {
    count: number;
    byReason: Record<string, number>;
    byComponent: Record<string, number>;
    last: { at: number; reason: string; component: string; utteranceId: string | null; count: number } | null;
  };
  ownership: {
    owner: string | null;
    sessionGeneration: number | null;
    utteranceId: string | null;
    playing: boolean;
    allowed: boolean;
    lastReason: string;
    updatedAt: number | null;
  };
  playback: {
    transport: string | null;
    owner: string | null;
    utteranceId: string | null;
    receivedMs: number | null;
    playedMs: number | null;
    queuedMs: number | null;
    responseCompletedAt: number | null;
    playbackCompletedAt: number | null;
    responseToPlaybackMs: number | null;
    cancellationReason: string;
    chunksReceived: number;
    chunksDropped: number;
    chunksDuplicate: number;
    playbackCompleted: boolean;
    [key: string]: unknown;
  };
  delegation: {
    requests: number;
    results: number;
    failures: number;
    lastTarget: string | null;
    lastDelegationId: string | null;
    lastAt: number | null;
    [key: string]: unknown;
  };
  engine: Record<string, unknown> | null;
  waveform: number[] | null;
  latency: {
    contextBaseLatencyMs: number | null;
    contextOutputLatencyMs: number | null;
    queuedBufferMs: number | null;
    totalLatencyMs: number | null;
    lastChunkToPlaybackMs: number | null;
    measuredAt: number | null;
  };
}

export interface AudioDiagnostics {
  now(): number;
  reset(): void;
  recordChunkArrival(entry?: { at?: number; seq?: number | null; bytes?: number; utteranceId?: string | null; duplicate?: boolean }): { at: number; intervalMs: number | null };
  recordDuplicateChunk(): void;
  recordDroppedChunk(): void;
  recordInterruption(entry?: { at?: number; reason?: string; component?: string; utteranceId?: string | null; count?: number }): { at: number; reason: string; component: string; utteranceId: string | null; count: number };
  setOwnership(entry?: { owner?: string | null; sessionGeneration?: number | null; utteranceId?: string | null; playing?: boolean; allowed?: boolean; lastReason?: string; updatedAt?: number }): void;
  recordPlaybackStarted(entry?: { at?: number; utteranceId?: string | null }): void;
  recordPlaybackEnded(entry?: { at?: number; utteranceId?: string | null }): void;
  updatePlayback(entry?: Record<string, unknown>): void;
  updateDelegation(entry?: Record<string, unknown>): void;
  updateEngine(stats: Record<string, unknown> | null, entry?: { at?: number }): void;
  snapshot(): AudioDiagnosticsSnapshot;
}

export function redactDiagnosticText(value: unknown, maxLength?: number): string;
export function sanitizeDiagnosticValue(value: unknown, depth?: number, seen?: WeakSet<object>): unknown;
export function computeArrivalMetrics(timestamps: number[]): ArrivalMetrics;
export function createAudioDiagnostics(options?: { now?: () => number }): AudioDiagnostics;
export function getSharedAudioDiagnostics(): AudioDiagnostics;
