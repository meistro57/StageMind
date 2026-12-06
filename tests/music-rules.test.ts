// The shared sound gate, the ducking rule, and the music gain arithmetic.
//
// These test the real module the browser imports. The point of the file is the
// SHARED gate: narration and music are two streams but one permission, and a
// regression that silenced only one of them is exactly the defect class the
// follow-up spec warns about ("a second copy of the rule would miss every
// future fix to the first one").
//
// Every assertion here is about a specific mutation. If you delete the clause
// named in the test, that test goes red -- it was verified that way, not
// assumed. A test that cannot fail is not a test.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mayMakeSound, shouldDuck, musicGain, mayPlayNarration } from '../client/narration-rules.js';

const malformed = (v: unknown) => v as never;

const allowed = { unlocked: true, muted: false, stopped: false, mode: 'slides' };

test('both streams are permitted on a sane, unlocked deck', () => {
  assert.equal(mayMakeSound(allowed), true);
});

test('the shared gate denies EVERY blocking condition, asserted per condition', () => {
  // Each row names the clause it proves. Remove that clause from mayMakeSound
  // and this row is the one that fails.
  const cases = {
    'not unlocked': { unlocked: false },
    muted: { muted: true },
    stopped: { stopped: true },
    'blackout mode': { mode: 'blackout' },
    'blank mode': { mode: 'blank' },
  };
  for (const [name, override] of Object.entries(cases)) {
    assert.equal(mayMakeSound({ ...allowed, ...override }), false, `${name} must silence music too`);
  }
});

test('the gate fails closed on anything it does not recognise', () => {
  for (const bad of [null, undefined, {}, { unlocked: 'yes' }, { unlocked: 1, mode: 'slides' }]) {
    assert.equal(mayMakeSound(malformed(bad)), false, `${JSON.stringify(bad)} must not permit sound`);
  }
});

test('narration is never permitted where music is not, and vice versa is NOT required', () => {
  // Music has one fewer clause: it does not need `enabled` (it is a continuous
  // bed, not a per-slide clip). So a state can permit music and not narration.
  // The invariant that MUST hold is the implication in this direction: if
  // narration may play, the shared gate is open. If that ever fails, one
  // stream can sound while the other is gated off -- the split-brain bug.
  const states = [
    { enabled: true, unlocked: true, muted: false, stopped: false, mode: 'slides' },
    { enabled: true, unlocked: true, muted: true, stopped: false, mode: 'slides' },
    { enabled: true, unlocked: false, muted: false, stopped: false, mode: 'slides' },
    { enabled: false, unlocked: true, muted: false, stopped: false, mode: 'slides' },
    { enabled: true, unlocked: true, muted: false, stopped: false, mode: 'blackout' },
  ];
  for (const s of states) {
    if (mayPlayNarration(s)) {
      assert.equal(mayMakeSound(s), true, `narration allowed but music gated off in ${JSON.stringify(s)}`);
    }
  }
});

test('ducking follows playback, not intent', () => {
  assert.equal(shouldDuck(true), true);
  assert.equal(shouldDuck(false), false);
  // Anything that is not literally true must not duck: a duck with no speech
  // to make room for is an audible hole.
  for (const bad of [undefined, null, 1, 'yes', 0]) {
    assert.equal(shouldDuck(malformed(bad)), false);
  }
});

test('music gain: volume alone when not ducking', () => {
  assert.equal(musicGain({ volume: 0.3, ducking: false }), 0.3);
  assert.equal(musicGain({ volume: 1, ducking: false }), 1);
  assert.equal(musicGain({ volume: 0, ducking: false }), 0);
});

test('music gain: duck multiplies volume by depth', () => {
  assert.equal(musicGain({ volume: 1, ducking: true, duckDepth: 0.25 }), 0.25);
  assert.equal(musicGain({ volume: 0.4, ducking: true, duckDepth: 0.25 }), 0.1);
  // Default depth applies when none is given.
  assert.equal(musicGain({ volume: 1, ducking: true }), 0.25);
});

test('music gain clamps out-of-range volume rather than letting it through', () => {
  // A slider can emit anything; the arithmetic must not produce audible >1 or
  // a negative gain, either of which is a browser exception or a silent bed.
  assert.equal(musicGain({ volume: 5, ducking: false }), 1);
  assert.equal(musicGain({ volume: -2, ducking: false }), 0);
  assert.equal(musicGain({ volume: NaN, ducking: false }), 0);
  assert.equal(musicGain({ volume: Infinity, ducking: false }), 0, 'non-finite volume is silence');
});

test('an absent clip does not duck: the missing-clip unduck path is arithmetic, not luck', () => {
  // The client calls musicGain with ducking = shouldDuck(narration is playing).
  // When a clip is missing, nothing is playing, so no duck. This test pins the
  // composition of the two rules the client relies on for that path.
  const narrationPlaying = false; // no clip -> no audio
  const gain = musicGain({ volume: 0.5, ducking: shouldDuck(narrationPlaying) });
  assert.equal(gain, 0.5, 'the bed must carry on at full volume when the clip is absent');
});
