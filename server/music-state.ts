// The music bed's authoritative state, as the SERVER understands it.
//
// Why this exists at all: before this module the server had no idea whether the
// bed was sounding. `/api/stage/music/control` published a `music-command` verb
// onto the bus and returned `{ok:true}` immediately, but the audio element lives
// in the audience browser. So "ok" meant "the verb was broadcast", never "music
// is playing". A Pocket Remote pressing Start heard the same cheerless truth as
// a failed press, and an operator had no way to tell a refused autoplay from a
// working bed.
//
// This module is deliberately pure: `applyMusicEvent` takes a state and an event
// and returns the next state plus whether anything changed. No timers, no I/O,
// no bus. That makes the acknowledgement logic testable against real values
// rather than against the shape of a source file.
//
// The state is BELIEF, not truth. Only the audience client can observe an
// <audio> element, so the server's model is provisional until the audience
// reports back. `reason` records why we believe what we believe, and `refused`
// records a request we know cannot sound. Nothing here claims to have heard
// anything.

/** What the server believes about the bed. */
export type MusicPhase =
  /** No request outstanding and nothing sounding. */
  | 'idle'
  /** A play verb was broadcast; no confirmation yet. */
  | 'starting'
  /** The audience client confirmed the element is playing. */
  | 'playing'
  /** A stop verb was broadcast and honoured locally, or the client confirmed it. */
  | 'stopped'
  /** The client reported the bed could not sound (autoplay lock, missing asset). */
  | 'blocked';

export interface MusicState {
  phase: MusicPhase;
  /** 0..1, the last volume asked for. */
  volume: number;
  /**
   * Why we are in this phase, in operational language. Empty for a plain
   * successful transition; set for refusals and reported failures so the remote
   * can say something specific instead of "failed".
   */
  reason: string;
  /**
   * A monotonically increasing counter of accepted transitions. The remote uses
   * it to tell "the bed changed" from "nothing happened since my last press",
   * without trusting the phase alone (idle -> starting -> blocked all differ).
   */
  revision: number;
}

export const INITIAL_MUSIC: MusicState = { phase: 'idle', volume: 0, reason: '', revision: 0 };

/** Why a play request cannot sound right now, or null when it may. */
export function playRefusal(stage: {
  stopped: boolean;
  muted: boolean;
  mode: string;
  musicAvailable: boolean;
}): string | null {
  // Order matters for the message that reaches the operator: the latch is the
  // biggest fact, then the gate, then the deck's own restrictions.
  if (stage.stopped) return 'emergency stop is latched';
  if (!stage.musicAvailable) return 'no music asset is configured';
  if (stage.muted) return 'the stage is muted';
  if (stage.mode !== 'slides') return `a ${stage.mode} stage cannot start music`;
  return null;
}

/**
 * One event in, one believed state out.
 *
 * `action` mirrors what the audience client can actually report:
 *  - request-play / request-stop / request-volume: an operator asked.
 *  - confirmed: the audience client observed the element's real state.
 *  - reported: the audience client said the bed cannot sound.
 *
 * A refusal NEVER throws and never silently pretends success. If the stage
 * cannot start music, phase stays whatever it was and `reason` explains it —
 * that is the acknowledgement honesty this slice exists to provide.
 */
export type MusicEvent =
  | { kind: 'request-play'; allowed: true }
  | { kind: 'request-play'; allowed: false; refusal: string }
  | { kind: 'request-stop' }
  | { kind: 'request-volume'; volume: number }
  | { kind: 'confirmed'; playing: boolean }
  | { kind: 'reported'; problem: string };

export interface MusicTransition {
  state: MusicState;
  /** True only when the believed state actually moved (phase or volume). */
  changed: boolean;
}

export function applyMusicEvent(state: MusicState, event: MusicEvent): MusicTransition {
  switch (event.kind) {
    case 'request-play': {
      if (!event.allowed) {
        // A refused play is reportable without being a state change: the bed
        // was not playing and still is not, and the operator deserves the
        // reason more than a revision bump.
        return { state: { ...state, reason: event.refusal }, changed: false };
      }
      // Asking for music that is already playing is a no-op, not a change. This
      // is what stops a held button from manufacturing a flood of revisions.
      if (state.phase === 'playing' || state.phase === 'starting') {
        return { state: { ...state, reason: '' }, changed: false };
      }
      return {
        state: { ...state, phase: 'starting', reason: '', revision: state.revision + 1 },
        changed: true,
      };
    }

    case 'request-stop': {
      // Stop is always permitted: making the room quiet is never a mistake. A
      // stop while already stopped or idle is a no-op.
      if (state.phase === 'stopped' || state.phase === 'idle') {
        return { state: { ...state, reason: '' }, changed: false };
      }
      return {
        state: { ...state, phase: 'stopped', reason: '', revision: state.revision + 1 },
        changed: true,
      };
    }

    case 'request-volume': {
      // The route validates the range before calling; this is a second belt for
      // the pure path, because a NaN volume stored here would be a silent mute.
      if (!Number.isFinite(event.volume) || event.volume < 0 || event.volume > 1) {
        return { state: { ...state, reason: 'volume must be between 0 and 1' }, changed: false };
      }
      if (state.volume === event.volume) return { state, changed: false };
      // Volume does not change the phase: a volume move while blocked is still
      // blocked, and reporting otherwise would claim sound we do not have.
      return {
        state: { ...state, volume: event.volume, reason: '', revision: state.revision + 1 },
        changed: true,
      };
    }

    case 'confirmed': {
      // The audience client is the only witness. Its word overrides belief.
      const next: MusicPhase = event.playing ? 'playing' : 'idle';
      if (state.phase === next) return { state: { ...state, reason: '' }, changed: false };
      return {
        state: { ...state, phase: next, reason: '', revision: state.revision + 1 },
        changed: true,
      };
    }

    case 'reported': {
      // A reported problem is terminal for this attempt: we stop claiming
      // "starting" and admit the bed is not sounding.
      const problem = event.problem.trim() || 'the bed could not sound';
      if (state.phase === 'blocked' && state.reason === problem) return { state, changed: false };
      return {
        state: { ...state, phase: 'blocked', reason: problem, revision: state.revision + 1 },
        changed: true,
      };
    }

    default: {
      // Exhaustiveness: a new event kind must be handled or this fails to build.
      const exhaustive: never = event;
      return { state: { ...state, reason: `unknown music event ${(exhaustive as MusicEvent).kind}` }, changed: false };
    }
  }
}

/** The shape the remote and the director both read. Never claims more than belief. */
export function musicView(state: MusicState): {
  phase: MusicPhase;
  volume: number;
  reason: string;
  revision: number;
  /** True only for a confirmed 'playing' — the one value an operator can trust. */
  audible: boolean;
} {
  return {
    phase: state.phase,
    volume: state.volume,
    reason: state.reason,
    revision: state.revision,
    audible: state.phase === 'playing',
  };
}
