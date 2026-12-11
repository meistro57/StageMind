// Volume as intent: the discrete step, the clamp, and the requested/effective
// split. Issue #11's premise is that a control must not claim sound it does not
// have, so every case here is phrased as "what does the operator get told".

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stepVolume, volumeBlockedReason, volumeOutcome, VOLUME_STEP } from '../server/music-volume.ts';

const open = { stopped: false, muted: false, mode: 'slides', musicAvailable: true };

// ---------------------------------------------------------------------------
// The step itself
// ---------------------------------------------------------------------------

test('the step size is a tenth: ten presses cross the whole range', () => {
  assert.equal(VOLUME_STEP, 0.1);
  let v = 0;
  for (let i = 0; i < 10; i += 1) v = stepVolume(v, 'up');
  assert.equal(v, 1, 'ten ups must land exactly on full, not 0.9999999');
});

test('stepping is clamped at both ends, never wrapped or NaN', () => {
  assert.equal(stepVolume(1, 'up'), 1, 'full cannot go louder');
  assert.equal(stepVolume(0, 'down'), 0, 'silence cannot go quieter');
  assert.equal(stepVolume(0.05, 'down'), 0, 'a half step past zero lands on zero');
  assert.equal(stepVolume(0.95, 'up'), 1);
});

test('no binary floating-point dirt reaches the operator', () => {
  // 0.1 + 0.2 is 0.30000000000000004 in doubles. The remote prints this number.
  assert.equal(stepVolume(0.2, 'up'), 0.3);
  assert.equal(String(stepVolume(0.2, 'up')), '0.3');
});

test('a corrupt believed volume is treated as zero, not propagated', () => {
  assert.equal(stepVolume(Number.NaN, 'up'), 0.1);
  assert.equal(stepVolume(5, 'down'), 0.9, 'out-of-range input clamps before stepping');
});

// ---------------------------------------------------------------------------
// Requested vs effective: the honest answer
// ---------------------------------------------------------------------------

test('an open gate makes the requested volume the effective one', () => {
  const out = volumeOutcome(0.4, open);
  assert.equal(out.requested, 0.4);
  assert.equal(out.effective, 0.4);
  assert.equal(out.audible, true);
  assert.equal(out.blockedReason, null);
  assert.match(out.message, /40% requested/);
});

test('a latched STOP stores the volume and says it is silent, not 80%', () => {
  const out = volumeOutcome(0.8, { ...open, stopped: true });
  assert.equal(out.requested, 0.8, 'the intent is STORED, not discarded');
  assert.equal(out.effective, 0, 'the room would hear nothing');
  assert.equal(out.audible, false, 'a press during STOP must never claim audible');
  assert.equal(out.blockedReason, 'emergency stop is latched');
  assert.match(out.message, /80%/);
  assert.match(out.message, /recorded, but silent/);
  assert.match(out.message, /emergency stop is latched/);
});

test('a muted stage is silent but keeps the level for when mute lifts', () => {
  const out = volumeOutcome(0.6, { ...open, muted: true });
  assert.equal(out.effective, 0);
  assert.equal(out.audible, false);
  assert.equal(out.blockedReason, 'the stage is muted');
});

test('the latch outranks mute and mode, exactly as the play refusal does', () => {
  assert.equal(
    volumeBlockedReason({ stopped: true, muted: true, mode: 'blackout', musicAvailable: false }),
    'emergency stop is latched',
  );
  assert.equal(
    volumeBlockedReason({ stopped: false, muted: false, mode: 'blackout', musicAvailable: true }),
    'a blackout stage cannot start music',
  );
  assert.equal(
    volumeBlockedReason({ stopped: false, muted: false, mode: 'slides', musicAvailable: false }),
    'no music asset is configured',
  );
});

test('zero is quietest, never "audible"', () => {
  const out = volumeOutcome(0, open);
  assert.equal(out.effective, 0);
  assert.equal(out.audible, false, 'zero volume is not a sounding bed');
  assert.match(out.message, /0%/);
});

test('a bad number is refused down to zero rather than becoming a silent NaN', () => {
  const out = volumeOutcome(Number.NaN, open);
  assert.equal(out.requested, 0);
  assert.ok(Number.isFinite(out.requested));
  assert.match(volumeOutcome(1.7, open).message, /100%/);
});

// ---------------------------------------------------------------------------
// The regression this issue is about
// ---------------------------------------------------------------------------

test('REGRESSION: no gate state can produce an audible claim with an effective volume of zero', () => {
  const gates = [
    { ...open, stopped: true },
    { ...open, muted: true },
    { ...open, mode: 'blank' },
    { ...open, mode: 'blackout' },
    { ...open, mode: 'discuss' },
    { ...open, musicAvailable: false },
  ];
  for (const gate of gates) {
    for (const requested of [0, 0.1, 0.5, 0.8, 1]) {
      const out = volumeOutcome(requested, gate);
      assert.equal(out.audible, false, `gate ${JSON.stringify(gate)} at ${requested} must not read audible`);
      assert.equal(out.effective, 0);
      assert.ok(out.blockedReason, 'a non-audible outcome must name the cause');
      assert.doesNotMatch(out.message, /^Volume \d+% requested — waiting/, 'it must not be worded as a plain success');
      assert.match(out.message, /recorded, but silent/);
    }
  }
});
