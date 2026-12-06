// Type surface for client/narration-rules.js, which is plain JS so the browser
// can load it as a module without a build step.

export interface NarrationState {
  enabled?: boolean | null;
  unlocked?: boolean | null;
  muted?: boolean | null;
  stopped?: boolean | null;
  mode?: string | null;
}

export declare function mayPlayNarration(state: NarrationState | null | undefined): boolean;

export declare function onPlayResolved(input: {
  allowed: boolean;
  playingSlide: number;
  slide: number;
}): 'keep' | 'silence';

export declare function mayMakeSound(state: SoundState | null | undefined): boolean;

export interface SoundState {
  unlocked?: boolean | null;
  muted?: boolean | null;
  stopped?: boolean | null;
  mode?: string | null;
}

export declare function shouldDuck(playing: boolean | null | undefined): boolean;

export declare function musicGain(input: {
  volume: number;
  ducking: boolean;
  duckDepth?: number;
}): number;
