export const MIC_INPUT_SAMPLE_RATE: number;
export const MIC_INPUT_CHANNELS: number;

export interface MicrophoneErrorClassification {
  code: string;
  message: string;
}

export interface InputLevels {
  peak: number;
  rms: number;
  clippedSamples: number;
  clipping: boolean;
}

export function classifyMicrophoneError(error: unknown): MicrophoneErrorClassification;
export function microphoneConstraints(input?: Record<string, unknown>): { audio: any };
export function resampleToInputRate(samples: Float32Array, inputRate: number, outputRate?: number): Float32Array;
export function computeInputLevels(samples: Float32Array): InputLevels;
export function encodePcm16Base64(samples: Float32Array, gain?: number): string;
export function dbToLinear(db: number): number;
export function linearToDb(value: number): number;
export function createInputVad(options?: Record<string, unknown>): {
  process(input: { rms: number; durationMs?: number; at?: number }): {
    speech: boolean;
    speechStart: boolean;
    speechEnd: boolean;
    levelDb: number | null;
    rms: number;
    at: number;
  };
  active(): boolean;
  stats(): { active: boolean; speechStarts: number; speechEnds: number; lastEvent: string | null; lastEventAt: number | null };
  reset(): void;
};
export function createMicrophoneCapture(options?: Record<string, unknown>): {
  enable(config?: Record<string, unknown>): Promise<{ ok: boolean; code?: string; error?: string; state: Record<string, any>; mode?: string; [key: string]: unknown }>;
  beginStreaming(captureId: string): boolean;
  listDevices(): Promise<Array<{ deviceId: string; label: string; groupId: string }>>;
  refreshPermission(): Promise<string>;
  setGain(value: number): number;
  setMuted(muted: boolean): boolean;
  setMode(mode: string): string;
  setPushToTalk(active: boolean): boolean;
  stop(reason?: string): Record<string, any>;
  dispose(): void;
  snapshot(): Record<string, any>;
  diagnostics(): Record<string, any>;
  refreshTransmitting(notify?: boolean): void;
  handleFrameForTest(samples: Float32Array, sampleRate: number): void;
  state(): Record<string, any>;
};
