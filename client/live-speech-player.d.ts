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
}

export interface LiveSpeechPlayer {
  owner: 'director' | 'stage' | null;
  arm(): void;
  handleEvent(payload: unknown): void;
  setAllowed(next: boolean): void;
  stop(reason?: string): void;
  cancel(reason?: string): boolean;
  stats(): LiveSpeechPlayerStats;
}

export function liveSpeechAllowedState(state: { stopped?: boolean; muted?: boolean; mode?: string } | null | undefined): boolean;
export function createLiveSpeechPlayer(options?: { owner?: 'director' | 'stage'; audioContext?: unknown }): LiveSpeechPlayer;
