import type { Bus } from './events.ts';

export type AudioPhase = 'unknown' | 'locked' | 'armed' | 'playing' | 'idle' | 'blocked';

export interface AudioState {
  phase: AudioPhase;
  reason: string;
  at: number;
}

export interface AudioEvent {
  kind: 'report';
  phase: AudioPhase;
  reason?: string;
}

export interface AudioHolder {
  state(): AudioState;
  apply(event: AudioEvent): { state: AudioState; changed: boolean };
}

export const INITIAL_AUDIO: AudioState = { phase: 'unknown', reason: '', at: 0 };

const PHASES: readonly AudioPhase[] = ['unknown', 'locked', 'armed', 'playing', 'idle', 'blocked'];

export function audioView(state: AudioState): AudioState {
  return { phase: state.phase, reason: state.reason, at: state.at };
}

export function applyAudioEvent(state: AudioState, event: AudioEvent, now = Date.now()): { state: AudioState; changed: boolean } {
  if (event.kind !== 'report') return { state, changed: false };
  const phase = PHASES.includes(event.phase) ? event.phase : 'unknown';
  const reason = typeof event.reason === 'string' ? event.reason.slice(0, 160) : '';
  if (phase === state.phase && reason === state.reason) return { state, changed: false };
  return { state: { phase, reason, at: now }, changed: true };
}

export function createAudioHolder(bus: Bus, now: () => number = Date.now): AudioHolder {
  let current = INITIAL_AUDIO;
  return {
    state: () => current,
    apply(event) {
      const result = applyAudioEvent(current, event, now());
      current = result.state;
      if (result.changed) bus.publish({ type: 'audio-state', payload: audioView(current) });
      return result;
    },
  };
}
