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
