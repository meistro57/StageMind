export const AUDIO_CHANNELS: string[];

export interface ChannelMixState {
  gain: number;
  muted: boolean;
  solo: boolean;
}

export interface ChannelMixPlan {
  channels(): Record<string, ChannelMixState>;
  masterGain(): number;
  setChannelGain(channel: string, gain: number): boolean;
  setMuted(channel: string, muted: boolean): boolean;
  setSolo(channel: string, solo: boolean): boolean;
  setMasterGain(gain: number): boolean;
  setMasterMuted(muted: boolean): boolean;
  duckMusic(active: boolean, options?: { depth?: number; amount?: number }): number;
  crossfade(fromChannel: string, toChannel: string, mix: number): { fromGain: number; toGain: number; from: string; to: string; mix: number } | null;
  effectiveGains(): Record<string, number>;
}

export interface AudioMixGraph {
  available: boolean;
  plan: ChannelMixPlan;
  channel(name: string): unknown;
  master(): unknown;
  apply(): Record<string, number> | null;
  connect(source: unknown, name?: string): unknown;
  disconnect(): void;
}

export function createChannelMixPlan(initial?: Record<string, any>): ChannelMixPlan;
export function createAudioMixGraph(audioContext: unknown, plan?: ChannelMixPlan): AudioMixGraph;
