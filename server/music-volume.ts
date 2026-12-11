// Volume as an OPERATOR INTENT, plus the honest answer to what that intent did.
//
// Why this is a separate module from music-state.ts: volume is a small, pure
// arithmetic question whose answer depends on the STAGE gate (latched stop,
// mute, non-slides mode), which music-state.ts is deliberately not allowed to
// know about. Keeping the step maths and the requested/effective split here
// means the transition table gains no new input, and the tests can pin the
// operator-facing sentences without standing up an HTTP server.
//
// Two facts that this module refuses to blur:
//
//   1. REQUESTED volume is what the operator asked for. It is stored even when
//      nothing can sound, so a phone that levels the room during a blackout has
//      not wasted the move: the value is there when the stage comes back.
//   2. EFFECTIVE volume is what the room would actually hear right now. It is
//      0 whenever the stage is stopped, muted, or off-slides -- NOT the
//      requested number. A remote that printed "80%" while the stage was muted
//      would be the fake-control problem issue #11 exists to remove.
//
// The remote uses DISCRETE steps rather than a slider, and that decision lives
// here too.
//
//   A slider is a control whose whole point is continuous feedback: you drag,
//   and you expect the room to be quieter NOW. But this server's volume is
//   BELIEF until the audience browser confirms it, and the confirmation arrives
//   late. So a slider would either (a) echo the server's believed value back
//   into the thumb mid-drag and fight the user, or (b) update only locally and
//   be a control that looks like it worked when it did not. Both are the same
//   lie at different speeds.
//
//   A +/- pair is one intent per press. Each press is a complete, recordable
//   fact -- "the operator asked for 40%" -- that reconciles cleanly no matter
//   how late the acknowledgement is. Two presses while the phone was offline
//   are two records, not one lost gesture.

/** One press of the quiet/loud key. 0.1 is large enough to hear, small enough
 * that ten presses cross the room without overshooting. */
export const VOLUME_STEP = 0.1;

/** The gate facts that decide whether a volume the operator asked for can sound. */
export interface VolumeGate {
  stopped: boolean;
  muted: boolean;
  /** The deck's mode; only 'slides' allows the bed. */
  mode: string;
  /** Some stages have no bed asset at all; then the intent is stored, never heard. */
  musicAvailable: boolean;
}

function round1(value: number): number {
  // 0.1 + 0.2 = 0.30000000000000004 in binary floating point. The remote shows
  // the number, the tests compare it, and the operator reads it, so it is
  // rounded to the step's own precision at every boundary.
  return Math.round(value * 10) / 10;
}

/**
 * The next REQUESTED volume after one discrete step.
 *
 * Deliberate choice: '+' and '-' move the requested value even while the stage
 * cannot sound. Ignoring the press would be simpler, but it would silently drop
 * an operator's intent and leave the phone at a number the operator did not
 * choose. Storing it is exactly the issue #11 "stored for later" decision.
 */
export function stepVolume(current: number, direction: 'up' | 'down'): number {
  const from = Number.isFinite(current) ? Math.min(1, Math.max(0, current)) : 0;
  const delta = direction === 'up' ? VOLUME_STEP : -VOLUME_STEP;
  return round1(Math.min(1, Math.max(0, from + delta)));
}

/**
 * Why a requested volume cannot be heard right now, or null when it can.
 *
 * This is intentionally the SAME order and wording family as `playRefusal` in
 * music-state.ts: the latch outranks everything, then the gate, then the deck's
 * own restrictions. The remote shows this sentence verbatim to the operator, so
 * it must name the actual cause rather than "unavailable".
 */
export function volumeBlockedReason(gate: VolumeGate): string | null {
  if (gate.stopped) return 'emergency stop is latched';
  if (!gate.musicAvailable) return 'no music asset is configured';
  if (gate.muted) return 'the stage is muted';
  if (gate.mode !== 'slides') return `a ${gate.mode} stage cannot start music`;
  return null;
}

/** What the phone should tell the operator after a +/- press. */
export interface VolumeOutcome {
  requested: number;
  /** 0 while the gate is closed; equal to `requested` when it is not. */
  effective: number;
  /** True when `effective === requested` and the gate is open. */
  audible: boolean;
  /** Null when audible, else the same sentence `volumeBlockedReason` produced. */
  blockedReason: string | null;
  /**
   * The one-line acknowledgement the remote prints. Constructed here, not in
   * the browser, so the sentence is tested against the real numbers.
   */
  message: string;
}

/**
 * Explain a requested volume against the stage gate.
 *
 * This is the ONLY place the requested/effective split is computed, and it is
 * pure, so the regression test that would catch "remote claims audible while
 * muted" can assert on the same values the route returns.
 */
export function volumeOutcome(requested: number, gate: VolumeGate): VolumeOutcome {
  const safeRequested = Number.isFinite(requested) ? Math.min(1, Math.max(0, requested)) : 0;
  const blockedReason = volumeBlockedReason(gate);
  const audible = blockedReason === null && safeRequested > 0;
  const effective = blockedReason === null ? safeRequested : 0;
  const percent = Math.round(safeRequested * 100);
  let message: string;
  if (blockedReason !== null) {
    // STORED, not discarded, and said so. The operator needs to know the intent
    // survived -- otherwise they will press again and again, or conclude the
    // control is broken, when the real answer is "the stage is latched".
    message = `Volume set to ${percent}% — recorded, but silent: ${blockedReason}. It will be used when the stage can play.`;
  } else if (safeRequested === 0) {
    message = 'Volume 0% — the bed is at its quietest.';
  } else {
    // Open gate: the request is live and the audience browser owns the element,
    // so "requested" is the strongest claim the server is entitled to make.
    message = `Volume ${percent}% requested — waiting for the stage to confirm.`;
  }
  return { requested: safeRequested, effective, audible, blockedReason, message };
}
