// The single rule that decides whether narration may make sound.
//
// This lives apart from the DOM code on purpose. The rule is the part that
// matters -- get it wrong in the permissive direction and a room hears audio
// the operator did not ask for -- and a rule buried inside an event handler
// cannot be tested without a browser. Browser code imports it; tests import it.

/**
 * May the audience client start or keep playing narration?
 *
 * Deliberately conservative. Every clause is a condition under which sound
 * would be WRONG, so the default when anything is unknown is silence.
 *
 * @param {object} state
 * @param {boolean} state.enabled  narration is configured and the operator enabled it
 * @param {boolean} state.unlocked the operator made the gesture that allows audio
 * @param {boolean} state.muted    the deck is muted
 * @param {boolean} state.stopped  the deck is stopped (emergency or otherwise)
 * @param {string}  state.mode     'slides' when the audience display is showing slides
 * @returns {boolean}
 */
export function mayPlayNarration(state) {
  return Boolean(
    state
    && state.enabled === true
    && state.unlocked === true
    && state.muted !== true
    && state.stopped !== true
    && state.mode === 'slides',
  );
}

/**
 * May the audience client make ANY sound right now?
 *
 * Narration and the ambient score are two streams but ONE permission. The
 * follow-up spec is explicit about why this must not be a second copy of the
 * rule: the Stop race was fixed in `mayPlayNarration` alone, so a parallel
 * gate for music would silently miss every future fix here.
 *
 * The two streams differ in one way only, and it is not permission: narration
 * additionally needs a clip to actually exist (`enabled`). Music is a
 * continuous bed, so it has no per-slide `enabled` flag -- but it is still cut
 * by stop, mute, lock, and leaving the slides view. Same four clauses that can
 * silence a room; music simply has no fifth clause to satisfy.
 *
 * @param {object} state
 * @param {boolean} state.unlocked the operator made the gesture that allows audio
 * @param {boolean} state.muted    the deck is muted
 * @param {boolean} state.stopped  the deck is stopped (emergency or otherwise)
 * @param {string}  state.mode     'slides' when the audience display is showing slides
 * @returns {boolean}
 */
export function mayMakeSound(state) {
  return Boolean(
    state
    && state.unlocked === true
    && state.muted !== true
    && state.stopped !== true
    && state.mode === 'slides',
  );
}

/**
 * Should the music duck right now?
 *
 * Driven by ACTUAL narration playback, never by the slide index. If it were
 * driven by the slide, a slide whose clip is missing would duck the music and
 * never unduck it, because no `ended` event would ever arrive. Both inputs are
 * facts about playback, not intentions.
 *
 * @param {boolean} playing narration audio is currently producing sound
 * @returns {boolean}
 */
export function shouldDuck(playing) {
  return playing === true;
}

/**
 * What gain should the music bed sit at?
 *
 * Ramp target, not a ramped value -- the caller walks toward it so that STOP is
 * heard as instant while a duck is still smooth. Kept pure so the arithmetic
 * is testable without an audio element.
 *
 * @param {object} opts
 * @param {number} opts.volume    operator-set music volume, 0..1
 * @param {boolean} opts.ducking  narration is playing
 * @param {number} [opts.duckDepth] linear gain multiplier while ducked, 0..1
 * @returns {number} 0..1
 */
export function musicGain({ volume, ducking, duckDepth = 0.25 }) {
  const v = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 0;
  return ducking === true ? v * duckDepth : v;
}

/**
 * Given that a play() promise has just settled, what should happen?
 *
 * play() is asynchronous, so a STOP or a slide change can land between calling
 * play() and the browser actually starting. A resolve arriving after that is
 * NOT evidence that audio should be running: the question is whether it is
 * still allowed, and whether it is still the same slide's turn.
 *
 * @returns {'keep' | 'silence'}
 */
export function onPlayResolved({ allowed, playingSlide, slide }) {
  return allowed === true && playingSlide === slide ? 'keep' : 'silence';
}
