export const AUDIO_CHANNELS: string[];
export const FADE_CURVES: string[];
export const CLIPPING_THRESHOLD: number;
export const DEFAULT_DUCKING: DuckingConfig;
export const DEFAULT_TRANSITIONS: TransitionConfig;

export interface ChannelMixState {
  gain: number;
  muted: boolean;
  solo: boolean;
}

export interface ChannelMeter {
  peak: number;
  rms: number;
  clipped: boolean;
  clippedCount: number;
  lastClippedAt: number | null;
}

export interface ChannelMixSnapshotChannel extends ChannelMixState {
  effectiveGain: number;
  meter: ChannelMeter;
  clipped: boolean;
}

export interface DuckingConfig {
  enabled: boolean;
  depth: number;
  thresholdDb: number;
  attackMs: number;
  holdMs: number;
  releaseMs: number;
}

export interface TransitionConfig {
  durationMs: number;
  crossfadeMs: number;
  curve: string;
}

export interface MixerPreset {
  version: number;
  name: string;
  master: { gain: number; muted: boolean };
  channels: Record<string, ChannelMixState>;
  ducking: DuckingConfig;
  transitions: TransitionConfig;
}

export interface DuckingEnvelopeState {
  active: boolean;
  speech: boolean;
  mode: string;
  amount: number;
  gain: number;
  depth: number;
  thresholdDb: number;
  thresholdLinear: number;
  speechLevel: number;
  attackMs: number;
  holdMs: number;
  releaseMs: number;
  at: number;
}

export interface MixerSnapshot {
  version: number;
  master: { gain: number; effectiveGain: number; muted: boolean; emergencyMuted: boolean };
  channels: Record<string, ChannelMixSnapshotChannel>;
  gains: Record<string, number>;
  ducking: { config: DuckingConfig; state: Record<string, unknown>; active: boolean; depth: number; amount: number; gain: number };
  transitions: TransitionConfig;
  meters: {
    master: { peak: number; rms: number; clipped: boolean; clippedNow: boolean; clippedCount: number; lastClippedAt: number | null; gain: number };
    channels: Record<string, ChannelMeter>;
  };
}

export interface ChannelMixPlan {
  channels(): Record<string, ChannelMixState>;
  masters(): { gain: number; muted: boolean; emergencyMuted: boolean; effectiveGain: number };
  masterGain(): number;
  masterMuted(): boolean;
  emergencyMuted(): boolean;
  setChannelGain(channel: string, gain: number): boolean;
  setMuted(channel: string, muted: boolean): boolean;
  setSolo(channel: string, solo: boolean): boolean;
  setMasterGain(gain: number): boolean;
  setMasterMuted(muted: boolean): boolean;
  setEmergencyMute(muted: boolean): boolean;
  clearEmergencyMute(): boolean;
  configureDucking(next?: Partial<DuckingConfig>): DuckingConfig;
  duckingConfig(): DuckingConfig;
  updateDuckEnvelope(level: number, at?: number): DuckingEnvelopeState;
  applyDucking(level: number, at?: number): DuckingEnvelopeState;
  setDuckEnvelope(amount: number, options?: { amount?: number; depth?: number }): { active: boolean; depth: number; amount: number };
  setTransitions(next?: Partial<TransitionConfig>): TransitionConfig;
  transitionConfig(): TransitionConfig;
  duckMusic(active: boolean, options?: { depth?: number; amount?: number }): number;
  crossfade(
    fromChannel: string,
    toChannel: string,
    mix: number,
    options?: { curve?: string },
  ): { fromGain: number; toGain: number; from: string; to: string; mix: number; curve: string } | null;
  updateMeter(channel: string, input?: { peak?: number; rms?: number; at?: number }): ChannelMeter | null;
  resetMeter(channel?: string): boolean;
  meter(channel?: string): ChannelMeter | Record<string, ChannelMeter> | null;
  snapshot(): MixerSnapshot;
  effectiveGains(): Record<string, number>;
  subscribe(listener: () => void): () => void;
  toPreset(name?: string): MixerPreset;
  applyPreset(preset?: Record<string, any>): MixerSnapshot;
}

export interface AudioMixGraph {
  available: boolean;
  plan: ChannelMixPlan;
  channel(name: string): unknown;
  master(): unknown;
  apply(): Record<string, number> | null;
  connect(source: unknown, name?: string): unknown;
  sampleMeters(): Record<string, { peak: number; rms: number } | null> | null;
  disconnect(): void;
}

export interface DuckingController {
  update(level: number, at?: number): DuckingEnvelopeState;
  reset(): void;
  configure(next?: Partial<DuckingConfig>): DuckingConfig;
  config(): DuckingConfig;
  state(): DuckingEnvelopeState;
}

export function dbToLinear(db: number): number;
export function linearToDb(value: number): number;
export function normalizeDuckingConfig(input?: Partial<DuckingConfig>, base?: DuckingConfig): DuckingConfig;
export function normalizeTransitionConfig(input?: Partial<TransitionConfig>, base?: TransitionConfig): TransitionConfig;
export function normalizeFadeCurve(curve: unknown, fallback?: string): string;
export function fadeCurve(curve: string, progress: number): number;
export function crossfadeCurveGains(fromGain: number, toGain: number, mix: number, curve?: string): { fromGain: number; toGain: number };
export function createDuckingController(initialConfig?: Partial<DuckingConfig>, options?: { now?: () => number }): DuckingController;
export function normalizeMixerPreset(input?: Record<string, any>): MixerPreset;
export function createChannelMixPlan(initial?: Record<string, any>): ChannelMixPlan;
export function createAudioMixGraph(audioContext: unknown, plan?: ChannelMixPlan): AudioMixGraph;
