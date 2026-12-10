import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyMusicEvent,
  INITIAL_MUSIC,
  musicView,
  playRefusal,
  type MusicState,
} from '../server/music-state.ts';

const base = (over: Partial<MusicState> = {}): MusicState => ({ ...INITIAL_MUSIC, ...over });

// ---------------------------------------------------------------------------
// playRefusal: the reasons an operator actually sees.
// ---------------------------------------------------------------------------

test('a latched stop outranks every other reason to refuse play', () => {
  assert.equal(
    playRefusal({ stopped: true, muted: true, mode: 'blackout', musicAvailable: false }),
    'emergency stop is latched',
  );
});

test('a missing asset is named as missing, not as a generic failure', () => {
  assert.equal(
    playRefusal({ stopped: false, muted: false, mode: 'slides', musicAvailable: false }),
    'no music asset is configured',
  );
});

test('mute and off-slides each produce their own specific reason', () => {
  assert.equal(playRefusal({ stopped: false, muted: true, mode: 'slides', musicAvailable: true }), 'the stage is muted');
  assert.equal(
    playRefusal({ stopped: false, muted: false, mode: 'blank', musicAvailable: true }),
    'a blank stage cannot start music',
  );
  assert.equal(
    playRefusal({ stopped: false, muted: false, mode: 'blackout', musicAvailable: true }),
    'a blackout stage cannot start music',
  );
});

test('play is permitted on a live, unmuted, slides stage with an asset', () => {
  assert.equal(playRefusal({ stopped: false, muted: false, mode: 'slides', musicAvailable: true }), null);
});

// ---------------------------------------------------------------------------
// The transitions. These are the acknowledgement contract.
// ---------------------------------------------------------------------------

test('a permitted play moves idle -> starting and bumps the revision', () => {
  const { state, changed } = applyMusicEvent(base(), { kind: 'request-play', allowed: true });
  assert.equal(changed, true);
  assert.equal(state.phase, 'starting');
  assert.equal(state.revision, 1);
  assert.equal(state.reason, '');
});

test('a refused play does NOT claim it is starting, and names the reason', () => {
  const { state, changed } = applyMusicEvent(base(), {
    kind: 'request-play',
    allowed: false,
    refusal: 'the stage is muted',
  });
  assert.equal(changed, false, 'a refused request must not move the phase');
  assert.equal(state.phase, 'idle', 'the bed was not playing and still is not');
  assert.equal(state.reason, 'the stage is muted');
});

test('pressing play twice does not manufacture a second transition', () => {
  const first = applyMusicEvent(base(), { kind: 'request-play', allowed: true }).state;
  const second = applyMusicEvent(first, { kind: 'request-play', allowed: true });
  assert.equal(second.changed, false);
  assert.equal(second.state.revision, first.revision);
});

test('only the audience client can move belief to playing', () => {
  const starting = applyMusicEvent(base(), { kind: 'request-play', allowed: true }).state;
  assert.equal(starting.phase, 'starting');
  assert.equal(musicView(starting).audible, false, '"starting" must never read as audible');

  const confirmed = applyMusicEvent(starting, { kind: 'confirmed', playing: true }).state;
  assert.equal(confirmed.phase, 'playing');
  assert.equal(musicView(confirmed).audible, true);
});

test('a blocked autoplay is reported as blocked, not as playing or idle', () => {
  const starting = applyMusicEvent(base(), { kind: 'request-play', allowed: true }).state;
  const blocked = applyMusicEvent(starting, { kind: 'reported', problem: 'audio locked' }).state;
  assert.equal(blocked.phase, 'blocked');
  assert.equal(blocked.reason, 'audio locked');
  assert.equal(musicView(blocked).audible, false, 'a blocked bed is not audible');
});

test('stop always takes effect from any sounding phase and is idempotent', () => {
  const playing = base({ phase: 'playing' });
  const stopped = applyMusicEvent(playing, { kind: 'request-stop' });
  assert.equal(stopped.changed, true);
  assert.equal(stopped.state.phase, 'stopped');

  const again = applyMusicEvent(stopped.state, { kind: 'request-stop' });
  assert.equal(again.changed, false, 'a second stop is not a second transition');
});

test('a stop while blocked clears the attempt without claiming it ever played', () => {
  const blocked = base({ phase: 'blocked', reason: 'audio locked' });
  const stopped = applyMusicEvent(blocked, { kind: 'request-stop' }).state;
  assert.equal(stopped.phase, 'stopped');
  assert.equal(musicView(stopped).audible, false);
});

test('volume is clamped by refusal, never silently coerced', () => {
  const bad = applyMusicEvent(base({ volume: 0.5 }), { kind: 'request-volume', volume: Number.NaN });
  assert.equal(bad.changed, false);
  assert.equal(bad.state.volume, 0.5, 'a NaN must not overwrite a real volume');
  assert.match(bad.state.reason, /between 0 and 1/);

  const high = applyMusicEvent(base({ volume: 0.5 }), { kind: 'request-volume', volume: 1.5 });
  assert.equal(high.changed, false);
  assert.equal(high.state.volume, 0.5);
});

test('a real volume change bumps the revision but keeps the phase', () => {
  const playing = base({ phase: 'playing', volume: 0.3 });
  const { state, changed } = applyMusicEvent(playing, { kind: 'request-volume', volume: 0.6 });
  assert.equal(changed, true);
  assert.equal(state.volume, 0.6);
  assert.equal(state.phase, 'playing', 'volume must not disturb what we believe about playback');
});

test('setting the same volume is not a transition', () => {
  const { changed } = applyMusicEvent(base({ volume: 0.3 }), { kind: 'request-volume', volume: 0.3 });
  assert.equal(changed, false);
});

test('an empty reported problem falls back to a sentence, not to an empty string', () => {
  const { state } = applyMusicEvent(base({ phase: 'starting' }), { kind: 'reported', problem: '   ' });
  assert.equal(state.phase, 'blocked');
  assert.equal(state.reason, 'the bed could not sound');
});

test('the view never exposes audible except for a confirmed playing', () => {
  for (const phase of ['idle', 'starting', 'stopped', 'blocked'] as const) {
    assert.equal(musicView(base({ phase })).audible, false, `${phase} must not read as audible`);
  }
  assert.equal(musicView(base({ phase: 'playing' })).audible, true);
});
