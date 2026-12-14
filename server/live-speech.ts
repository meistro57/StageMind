import type { LiveSpeechOwner, StageEvent } from './events.ts';
import type { LiveSafety } from './live-visual.ts';

export type AudioOutputOwner = 'off' | LiveSpeechOwner;

export const LIVE_SPEECH_FORMAT = { type: 'audio/pcm', rate: 24000 } as const;
const LIVE_SPEECH_MODES = new Set(['slides', 'discuss', 'explore', 'break', 'demo', 'eli']);
const MAX_SPEECH_CHUNKS = 400;

export function liveSpeechSuppressionReason(safety: Pick<LiveSafety, 'stopped' | 'muted' | 'mode'>): string | null {
  if (safety.stopped) return 'stopped';
  if (safety.muted) return 'muted';
  if (!LIVE_SPEECH_MODES.has(safety.mode)) return `mode-${safety.mode}`;
  return null;
}

export function liveSpeechAllowed(safety: Pick<LiveSafety, 'stopped' | 'muted' | 'mode'>): boolean {
  return liveSpeechSuppressionReason(safety) === null;
}

export interface SpeechPlayInput {
  chunks: string[];
  transcript?: string;
  bytes: number;
  nonSilentChunks: number;
  latencyMs?: number;
}

export interface SpeechPlayResult {
  delivered: boolean;
  owner: AudioOutputOwner;
  utteranceId?: string;
  chunkCount: number;
  bytes: number;
  suppressedReason?: string;
}

export interface LiveSpeechRouterState {
  owner: AudioOutputOwner;
  generation: number;
  activeUtteranceId: string | null;
  lastOwner: LiveSpeechOwner | null;
  playedCount: number;
  suppressedCount: number;
  cancelledCount: number;
}

export interface LiveSpeechRouter {
  owner(): AudioOutputOwner;
  setOwner(owner: AudioOutputOwner): { ok: boolean; changed: boolean; state: LiveSpeechRouterState };
  setGeneration(generation: number): void;
  play(input: SpeechPlayInput): SpeechPlayResult;
  cancel(reason: string): boolean;
  onSafety(safety: Pick<LiveSafety, 'stopped' | 'muted' | 'mode'>): boolean;
  state(): LiveSpeechRouterState;
}

export function createLiveSpeechRouter(options: {
  publish: (event: StageEvent) => void;
  safety: () => Pick<LiveSafety, 'stopped' | 'muted' | 'mode'>;
  now?: () => number;
}): LiveSpeechRouter {
  const now = options.now ?? Date.now;
  let owner: AudioOutputOwner = 'off';
  let generation = 0;
  let activeUtteranceId: string | null = null;
  let lastOwner: LiveSpeechOwner | null = null;
  let sequence = 0;
  let playedCount = 0;
  let suppressedCount = 0;
  let cancelledCount = 0;

  function cancelInternal(reason: string): boolean {
    if (!activeUtteranceId || !lastOwner) return false;
    const utteranceId = activeUtteranceId;
    const ownerForEvent = lastOwner;
    activeUtteranceId = null;
    cancelledCount += 1;
    options.publish({
      type: 'live-speech',
      payload: { action: 'cancel', owner: ownerForEvent, utteranceId, reason, timestamp: now() },
    });
    return true;
  }

  const router: LiveSpeechRouter = {
    owner: () => owner,
    setOwner(next) {
      if (next !== 'off' && next !== 'director' && next !== 'stage') {
        return { ok: false, changed: false, state: router.state() };
      }
      if (next === owner) return { ok: true, changed: false, state: router.state() };
      cancelInternal('owner-changed');
      owner = next;
      return { ok: true, changed: true, state: router.state() };
    },
    setGeneration(next) {
      const clean = Number.isInteger(next) && next >= 0 ? next : 0;
      if (clean === generation) return;
      cancelInternal('generation-changed');
      generation = clean;
    },
    play(input) {
      if (owner === 'off') {
        suppressedCount += 1;
        return { delivered: false, owner, chunkCount: 0, bytes: 0, suppressedReason: 'output-off' };
      }
      const safetyReason = liveSpeechSuppressionReason(options.safety());
      if (safetyReason) {
        suppressedCount += 1;
        return { delivered: false, owner, chunkCount: 0, bytes: 0, suppressedReason: safetyReason };
      }
      const chunks = (Array.isArray(input.chunks) ? input.chunks : []).filter((entry) => typeof entry === 'string' && entry).slice(0, MAX_SPEECH_CHUNKS);
      if (chunks.length === 0 || input.nonSilentChunks <= 0 || input.bytes <= 0) {
        suppressedCount += 1;
        return { delivered: false, owner, chunkCount: 0, bytes: 0, suppressedReason: 'no-audio' };
      }
      cancelInternal('superseded');
      const targetOwner: LiveSpeechOwner = owner;
      sequence += 1;
      const utteranceId = `${targetOwner}-g${generation}-u${sequence}`;
      const timestamp = now();
      lastOwner = targetOwner;
      activeUtteranceId = utteranceId;
      playedCount += 1;
      const transcript = typeof input.transcript === 'string' && input.transcript.trim()
        ? input.transcript.trim().slice(0, 1000)
        : undefined;
      options.publish({
        type: 'live-speech',
        payload: {
          action: 'start',
          owner: targetOwner,
          utteranceId,
          sessionGeneration: generation,
          format: LIVE_SPEECH_FORMAT.type,
          rate: LIVE_SPEECH_FORMAT.rate,
          chunkCount: chunks.length,
          bytes: input.bytes,
          ...(transcript ? { transcript } : {}),
          timestamp,
        },
      });
      for (let seq = 0; seq < chunks.length; seq += 1) {
        options.publish({
          type: 'live-speech',
          payload: { action: 'chunk', owner: targetOwner, utteranceId, seq, data: chunks[seq]! },
        });
      }
      options.publish({
        type: 'live-speech',
        payload: {
          action: 'end',
          owner: targetOwner,
          utteranceId,
          chunkCount: chunks.length,
          bytes: input.bytes,
          ...(transcript ? { transcript } : {}),
          ...(typeof input.latencyMs === 'number' ? { latencyMs: input.latencyMs } : {}),
          timestamp: now(),
        },
      });
      return {
        delivered: true,
        owner: targetOwner,
        utteranceId,
        chunkCount: chunks.length,
        bytes: input.bytes,
      };
    },
    cancel(reason) {
      return cancelInternal(reason);
    },
    onSafety(safety) {
      const reason = liveSpeechSuppressionReason(safety);
      if (!reason) return false;
      return cancelInternal(reason);
    },
    state() {
      return {
        owner,
        generation,
        activeUtteranceId,
        lastOwner,
        playedCount,
        suppressedCount,
        cancelledCount,
      };
    },
  };
  return router;
}
