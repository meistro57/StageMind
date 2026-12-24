export interface LiveSpeechEngineStats {
  mode: string;
  worklet: boolean;
  state: string;
  inputSampleRate: number | null;
  outputSampleRate: number | null;
  occupancyMs: number | null;
  occupancyFrames: number | null;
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
  chunksPushed: number;
  bytesPushed: number;
  bufferCapacityMs: number;
  prebufferMs: number;
  lowWaterMs: number;
  highWaterMs: number;
  context: {
    available: boolean;
    state: string | null;
    sampleRate: number | null;
    baseLatencyMs: number | null;
    outputLatencyMs: number | null;
  };
  [key: string]: unknown;
}

export interface LiveSpeechPlayerStats {
  started: number;
  played: number;
  blocked: number;
  cancelled: number;
  stopped: number;
  ignoredLate: number;
  lastReason: string;
  lastUtteranceId: string | null;
  lastTranscript: string;
  lastChunks: number;
  allowed: boolean;
  activeUtteranceId: string | null;
  playingUtteranceId: string | null;
  engine?: LiveSpeechEngineStats | null;
  [key: string]: unknown;
}

export interface LiveSpeechPlayer {
  owner: 'director' | 'stage' | null;
  arm(): void;
  handleEvent(payload: unknown): void;
  setAllowed(next: boolean): void;
  stop(reason?: string): void;
  cancel(reason?: string): boolean;
  configure(next?: Record<string, unknown>): Record<string, unknown>;
  setGain(gain: number): boolean;
  getGain(): number;
  resetStats(): boolean;
  getConfig(): Record<string, unknown>;
  getEngineStats(): LiveSpeechEngineStats | null;
  getContextState(): { state: string | null; sampleRate: number | null } | null;
  diagnostics: unknown;
  stats(): LiveSpeechPlayerStats;
}

export function liveSpeechAllowedState(state: { stopped?: boolean; muted?: boolean; mode?: string } | null | undefined): boolean;
export function createLiveSpeechPlayer(options?: {
  owner?: 'director' | 'stage';
  audioContext?: unknown;
  diagnostics?: unknown;
  engineConfig?: Record<string, unknown>;
  prebufferMs?: number;
  lowWaterMs?: number;
  highWaterMs?: number;
  capacityMs?: number;
  inputSampleRate?: number;
  now?: () => number;
}): LiveSpeechPlayer;
