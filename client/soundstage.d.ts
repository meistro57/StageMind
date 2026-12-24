export const SOUNDSTAGE_SCHEMA: string;
export const SOUNDSTAGE_STORAGE_KEY: string;
export const SOUNDSTAGE_CHANNELS: string[];

export function formatGainPercent(value: unknown): string;
export function formatDb(value: unknown): string;
export function metersFromAnalyser(analyser: unknown, buffer?: Float32Array | null): { peak: number; rms: number } | null;
export function readStoredPresets(storage?: { getItem?: (key: string) => string | null } | null): Array<Record<string, any>>;
export function writeStoredPresets(storage: { setItem?: (key: string, value: string) => void } | null | undefined, presets: Array<Record<string, any>>): boolean;

export interface SoundstageController {
  mixPlan: import('./audio-mixer.js').ChannelMixPlan;
  state: Record<string, unknown>;
  loadPlan(): Promise<unknown>;
  applyAudioPlan(plan: unknown): void;
  startPreview(): boolean;
  stopPreview(reason?: string): void;
  importAudio(): Promise<unknown>;
  savePreset(): unknown;
  recallPreset(): unknown;
  deletePreset(): void;
  toggleEmergencyMute(): Promise<void>;
  triggerCue(cueId: string): Promise<void>;
  handleCommand(payload: unknown): void;
  handlePlan(plan: unknown): void;
  snapshot(): Record<string, unknown>;
  dispose(): void;
}

export function mountSoundstage(options?: {
  root?: unknown;
  document?: any;
  window?: any;
  documentElement?: any;
  getElementById?: (id: string) => unknown;
  fetch?: typeof fetch;
  storage?: { getItem?: (key: string) => string | null; setItem?: (key: string, value: string) => void } | null;
  diagnostics?: any;
  now?: () => number;
  appVersion?: string | null;
}): SoundstageController | null;
