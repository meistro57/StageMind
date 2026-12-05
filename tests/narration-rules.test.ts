// The narration sound-permission rules.
//
// These test the real module the browser imports, not a stand-in. The race case
// at the bottom is the one that matters: a play() promise resolving AFTER a STOP
// must not be read as permission to be audible.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mayPlayNarration, onPlayResolved } from '../client/narration-rules.js';

// Deliberately malformed inputs are the point of one test below: the rule must
// fail closed on anything it does not recognise. The cast is the test, not a
// workaround -- it lets us hand the function values its types forbid.
const malformed = (v: unknown) => v as never;

const sane = { enabled: true, unlocked: true, muted: false, stopped: false, mode: 'slides' };

test('a sane, enabled, unlocked deck on slides may play', () => {
  assert.equal(mayPlayNarration(sane), true);
});

test('each blocking condition alone is enough to silence audio', () => {
  const cases = {
    'not enabled': { enabled: false },
    'not unlocked': { unlocked: false },
    muted: { muted: true },
    stopped: { stopped: true },
    'blackout mode': { mode: 'blackout' },
    'blank mode': { mode: 'blank' },
  };
  for (const [name, override] of Object.entries(cases)) {
    assert.equal(mayPlayNarration({ ...sane, ...override }), false, `${name} must silence`);
  }
});

test('unknown or malformed state silences rather than playing', () => {
  for (const bad of [null, undefined, {}, { enabled: 'yes' }, { enabled: true }, { enabled: 1, unlocked: 1, mode: 'slides' }]) {
    assert.equal(mayPlayNarration(malformed(bad)), false, `${JSON.stringify(bad)} must not play`);
  }
});

test('a late play() resolve after a stop is silenced', () => {
  // The browser started play() while allowed, then STOP landed. play() now
  // resolves. This must NOT be treated as "audio is running".
  assert.equal(onPlayResolved({ allowed: false, playingSlide: 2, slide: 2 }), 'silence');
});

test('a late play() resolve for a slide that is no longer current is silenced', () => {
  // Slide advanced while play() was resolving: that clip belongs to a slide the
  // room is no longer looking at.
  assert.equal(onPlayResolved({ allowed: true, playingSlide: 3, slide: 2 }), 'silence');
});

test('a resolve that is still allowed and still current keeps playing', () => {
  assert.equal(onPlayResolved({ allowed: true, playingSlide: 2, slide: 2 }), 'keep');
});
