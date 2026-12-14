import test from 'node:test';
import assert from 'node:assert/strict';
import {
  initialStage,
  transition,
  parseCommand,
  audienceView,
  MODES,
  type Deck,
  type Command,
  type StageState,
} from '../server/stage.ts';
import { authorizeDirector, isLoopback } from '../server/auth.ts';

// ---------------------------------------------------------------------------
// Phase 2 is pure state, so it is tested completely and offline: no key, no
// browser, no network. Every claim the README makes about deterministic
// transitions is asserted here or it is not claimed.
// ---------------------------------------------------------------------------

const deck: Deck = {
  slides: [
    { title: 'One', body: 'first', notes: 'SECRET-1' },
    { title: 'Two', body: 'second', notes: 'SECRET-2' },
    { title: 'Three', body: 'third', notes: 'SECRET-3' },
  ],
};

function at(overrides: Partial<StageState> = {}): StageState {
  return { ...initialStage(deck), ...overrides };
}

test('initial stage is slide 0, visible, unmuted, not stopped', () => {
  const s = initialStage(deck);
  assert.deepEqual(
    { slide: s.slide, total: s.total, mode: s.mode, muted: s.muted, stopped: s.stopped, title: s.title, revision: s.revision },
    { slide: 0, total: 3, mode: 'slides', muted: false, stopped: false, title: 'One', revision: 0 },
  );
});

test('an empty deck is rejected, not silently accepted', () => {
  assert.throws(() => initialStage({ slides: [] }), /at least one slide/);
});

test('next advances, previous retreats, and each accepted move bumps the revision', () => {
  let s = initialStage(deck);
  const a = transition(s, deck, { type: 'next' });
  assert.equal(a.changed, true);
  assert.equal(a.state.slide, 1);
  assert.equal(a.state.title, 'Two');
  assert.equal(a.state.revision, 1);

  const b = transition(a.state, deck, { type: 'previous' });
  assert.equal(b.changed, true);
  assert.equal(b.state.slide, 0);
  assert.equal(b.state.revision, 2);
});

test('next at the last slide is refused with a reason and changes nothing', () => {
  const s = at({ slide: 2, title: 'Three', body: 'third', revision: 7 });
  const r = transition(s, deck, { type: 'next' });
  assert.equal(r.changed, false);
  assert.match(r.refused ?? '', /last slide/);
  assert.equal(r.state, s, 'a refused move must return the identical state object, not a copy');
  assert.equal(r.state.revision, 7, 'a refused move must not bump the revision');
});

test('previous at the first slide is refused and never wraps to the end', () => {
  const s = initialStage(deck);
  const r = transition(s, deck, { type: 'previous' });
  assert.equal(r.changed, false);
  assert.match(r.refused ?? '', /first slide/);
  assert.equal(r.state.slide, 0);
});

test('goto jumps directly, refuses out-of-range, and no-ops on the current slide', () => {
  const s = initialStage(deck);
  const jump = transition(s, deck, { type: 'goto', slide: 2 });
  assert.equal(jump.state.slide, 2);
  assert.equal(jump.state.title, 'Three');

  for (const bad of [-1, 3, 99, 1.5]) {
    const r = transition(s, deck, { type: 'goto', slide: bad });
    assert.equal(r.changed, false, `goto ${bad} must be refused`);
    assert.match(r.refused ?? '', /out of range/);
  }

  // Staying put is reported, not silently accepted. The client must never have
  // to guess whether the server ignored it or agreed with it -- every
  // changed:false carries a reason, the same way `next` on the last slide does.
  const same = transition(s, deck, { type: 'goto', slide: 0 });
  assert.equal(same.changed, false);
  assert.equal(same.refused, 'already on that slide');
  assert.equal(same.state, s, 'a refusal returns the identical state object');
});

test('every changed:false carries a reason, across the whole command set', () => {
  // This is the invariant the 409-vs-200 split depends on. A changed:false
  // with no refused string tells the client nothing: it cannot distinguish
  // 'already true' from 'the server ignored you'. Walk every command into a
  // state where it cannot change anything and demand the reason.
  const s = initialStage(deck);
  const last = transition(s, deck, { type: 'goto', slide: deck.slides.length - 1 }).state;
  const stopped = transition(s, deck, { type: 'emergency-stop' }).state;
  const muted = transition(s, deck, { type: 'mute', muted: true }).state;
  // Kepler's point on the first version of this test was correct and worth
  // acting on: asserting that a reason EXISTS proves no unlabelled refusal
  // survives, but not that each label is attached to the right branch. Swap
  // 'already muted that way' onto the mode branch and a presence-only test
  // stays green. So each case pins its expected reason literally. That
  // couples to copy -- which is the tradeoff, and it is the easier one to
  // live with: a copy change here is a one-word test edit, whereas a
  // misattributed reason is a client bug that no other test would see.
  const cases: Array<[string, ReturnType<typeof transition>, RegExp]> = [
    ['next on last slide', transition(last, deck, { type: 'next' }), /last slide/],
    ['previous on first slide', transition(s, deck, { type: 'previous' }), /first slide/],
    ['goto current slide', transition(s, deck, { type: 'goto', slide: 0 }), /already on that slide/],
    ['goto out of range', transition(s, deck, { type: 'goto', slide: 99 }), /slide out of range/],
    ['mode to current', transition(s, deck, { type: 'mode', mode: s.mode }), /already in that mode/],
    ['mute to current', transition(muted, deck, { type: 'mute', muted: true }), /already muted that way/],
    // Note: this reports the LATCH, not 'already stopped'. The latch guard at
    // the top of transition() catches it before the emergency-stop case is
    // reached, so the case-level 'already stopped' is unreachable. Pinning the
    // real string here is what surfaced that.
    [
      'emergency-stop when stopped',
      transition(stopped, deck, { type: 'emergency-stop' }),
      /emergency stop is latched/,
    ],
    [
      'clear-emergency when not stopped',
      transition(s, deck, { type: 'clear-emergency' }),
      /not stopped/,
    ],
  ];
  for (const [label, result, expected] of cases) {
    assert.equal(result.changed, false, `${label}: expected no change`);
    assert.equal(
      typeof result.refused,
      'string',
      `${label}: a changed:false must carry a reason, or the client cannot tell refusal from no-op`,
    );
    assert.ok((result.refused ?? '').length > 0, `${label}: the reason must not be empty`);
    assert.match(
      result.refused ?? '',
      expected,
      `${label}: the reason must describe THIS refusal, not merely exist`,
    );
  }
});

test('operator modes discuss/explore/break are real states, accepted deterministically', () => {
  const s = initialStage(deck);
  for (const mode of ['discuss', 'explore', 'break'] as const) {
    const r = transition(s, deck, { type: 'mode', mode });
    assert.equal(r.changed, true, `${mode} must apply`);
    assert.equal(r.state.mode, mode);
    assert.equal(r.state.revision, 1);
    assert.equal((r.refused ?? '').length, 0, 'an applied move carries no refusal');
  }
  const discuss = transition(s, deck, { type: 'mode', mode: 'discuss' }).state;
  assert.equal(discuss.stopped, false);
  assert.equal(discuss.muted, false);
  assert.equal(discuss.slide, 0);
});

test('private is a deterministic privacy command: blackout + mute, not a fake mode', () => {
  const s = at({ slide: 1, mode: 'slides', muted: false });
  const r = transition(s, deck, { type: 'private' });
  assert.equal(r.changed, true);
  assert.equal(r.state.mode, 'blackout', 'nothing is shown while private');
  assert.equal(r.state.muted, true, 'nothing is heard while private');
  assert.equal(r.state.stopped, false, 'private is not an emergency stop: no latch to clear');
  assert.equal(r.state.revision, s.revision + 1, 'one command, one revision');

  const again = transition(r.state, deck, { type: 'private' });
  assert.equal(again.changed, false);
  assert.equal(again.refused, 'already private');
  assert.equal(again.state, r.state);

  const leave = transition(r.state, deck, { type: 'mode', mode: 'slides' });
  assert.equal(leave.changed, true);
  assert.equal(leave.state.mode, 'slides');
  assert.equal(leave.state.muted, true, 'mode change alone does not unmute; the operator unmutes explicitly');
});

test('STOP still dominates the new operator modes and private', () => {
  const s = initialStage(deck);
  const discuss = transition(s, deck, { type: 'mode', mode: 'explore' }).state;
  const stopped = transition(discuss, deck, { type: 'emergency-stop' });
  assert.equal(stopped.state.stopped, true);
  assert.equal(stopped.state.mode, 'blackout', 'STOP forces blackout out of any conversational mode');
  for (const command of [
    { type: 'mode', mode: 'discuss' },
    { type: 'mode', mode: 'break' },
    { type: 'private' },
  ] as Command[]) {
    const r = transition(stopped.state, deck, command);
    assert.equal(r.changed, false, `${JSON.stringify(command)} must be refused while stopped`);
    assert.match(r.refused ?? '', /emergency stop is latched/);
  }
});

test('parseCommand accepts the new modes and private', () => {
  assert.deepEqual(parseCommand({ type: 'mode', mode: 'discuss' }), { type: 'mode', mode: 'discuss' });
  assert.deepEqual(parseCommand({ type: 'mode', mode: 'explore' }), { type: 'mode', mode: 'explore' });
  assert.deepEqual(parseCommand({ type: 'mode', mode: 'break' }), { type: 'mode', mode: 'break' });
  assert.deepEqual(parseCommand({ type: 'private' }), { type: 'private' });
  // private ignores any extra payload rather than failing to parse.
  assert.deepEqual(parseCommand({ type: 'private', extra: true }), { type: 'private' });
});

test('mode changes only on a real change, and rejects unknown modes', () => {
  let s = initialStage(deck);
  const toBlack = transition(s, deck, { type: 'mode', mode: 'blackout' });
  assert.equal(toBlack.state.mode, 'blackout');
  assert.equal(toBlack.changed, true);

  const again = transition(toBlack.state, deck, { type: 'mode', mode: 'blackout' });
  assert.equal(again.changed, false, 'setting the same mode is not a transition');

  const bogus = transition(s, deck, { type: 'mode', mode: 'nonsense' as never });
  assert.equal(bogus.changed, false);
  assert.match(bogus.refused ?? '', /unknown mode/);

  for (const mode of MODES) {
    assert.equal(transition(s, deck, { type: 'mode', mode }).state.mode, mode);
  }
});

test('mute is idempotent and toggle flips exactly once', () => {
  const s = initialStage(deck);
  assert.equal(transition(s, deck, { type: 'mute', muted: true }).changed, true);
  assert.equal(transition(s, deck, { type: 'mute', muted: false }).changed, false);

  const on = transition(s, deck, { type: 'toggle-mute' });
  assert.equal(on.state.muted, true);
  const off = transition(on.state, deck, { type: 'toggle-mute' });
  assert.equal(off.state.muted, false);
  assert.equal(off.state.revision, on.state.revision + 1);
});

test('emergency stop is atomic: it blacks out and mutes in the same transition', () => {
  const s = at({ slide: 1, mode: 'slides', muted: false, revision: 4 });
  const r = transition(s, deck, { type: 'emergency-stop' });
  assert.equal(r.state.stopped, true);
  assert.equal(r.state.mode, 'blackout');
  assert.equal(r.state.muted, true);
  assert.equal(r.state.revision, 5, 'one command, one revision, not three');
});

test('while stopped, every other command is refused -- loudly, with a reason', () => {
  const stopped = transition(initialStage(deck), deck, { type: 'emergency-stop' }).state;
  const blocked: Command[] = [
    { type: 'next' },
    { type: 'previous' },
    { type: 'goto', slide: 2 },
    { type: 'mode', mode: 'slides' },
    { type: 'mute', muted: false },
    { type: 'toggle-mute' },
  ];
  for (const command of blocked) {
    const r = transition(stopped, deck, command);
    assert.equal(r.changed, false, `${command.type} must be refused while stopped`);
    assert.match(r.refused ?? '', /emergency stop is latched/);
    assert.equal(r.state, stopped, 'a refused command must not mutate the latched state');
  }
  // Pressing stop twice is not an error, but it is also not a second transition.
  assert.equal(transition(stopped, deck, { type: 'emergency-stop' }).changed, false);
});

test('clear-emergency returns to a predictable visible state, not a restored one', () => {
  const stopped = transition(at({ slide: 2 }), deck, { type: 'emergency-stop' }).state;
  const cleared = transition(stopped, deck, { type: 'clear-emergency' });
  assert.equal(cleared.state.stopped, false);
  assert.equal(cleared.state.mode, 'slides');
  assert.equal(cleared.state.muted, false);
  assert.equal(cleared.state.slide, 2, 'the slide index survives; the flags do not');
  assert.equal(transition(initialStage(deck), deck, { type: 'clear-emergency' }).changed, false);
});

test('the audience projection cannot carry speaker notes, by any field name', () => {
  const s = initialStage(deck);
  const view = audienceView(s);
  const serialised = JSON.stringify(view);
  assert.ok(!serialised.includes('SECRET'), 'notes text must not appear in the audience view');
  assert.ok(!Object.keys(view).some((k) => /note/i.test(k)), 'no field may even be called a note');
  // body and notes are distinct fields on the deck, so body content is safe.
  assert.equal(view.body, 'first');
});

test('parseCommand accepts the legal set and rejects everything else', () => {
  assert.deepEqual(parseCommand({ type: 'next' }), { type: 'next' });
  assert.deepEqual(parseCommand({ type: 'goto', slide: 2 }), { type: 'goto', slide: 2 });
  assert.deepEqual(parseCommand({ type: 'mode', mode: 'blank' }), { type: 'mode', mode: 'blank' });
  assert.deepEqual(parseCommand({ type: 'mute', muted: true }), { type: 'mute', muted: true });

  const rejected = [
    null,
    undefined,
    'next',
    42,
    {},
    { type: 'nope' },
    { type: 'goto' },
    { type: 'goto', slide: '2' },
    { type: 'mode', mode: 'disco' },
    { type: 'mute', muted: 'yes' },
    { type: '__proto__', slide: 0 },
  ];
  for (const payload of rejected) {
    assert.equal(parseCommand(payload), null, `${JSON.stringify(payload)} must not parse as a command`);
  }
});

test('the transition table is deterministic: replaying a command sequence yields identical states', () => {
  const script: Command[] = [
    { type: 'next' },
    { type: 'next' },
    { type: 'mode', mode: 'blank' },
    { type: 'previous' },
    { type: 'toggle-mute' },
    { type: 'emergency-stop' },
    { type: 'next' },
    { type: 'clear-emergency' },
    { type: 'goto', slide: 1 },
  ];
  const run = () => {
    let s = initialStage(deck);
    const trace: unknown[] = [];
    for (const command of script) {
      const r = transition(s, deck, command);
      s = r.state;
      trace.push({ revision: s.revision, slide: s.slide, mode: s.mode, muted: s.muted, stopped: s.stopped });
    }
    return { final: s, trace };
  };
  const a = run();
  const b = run();
  assert.deepEqual(a.trace, b.trace);
  assert.deepEqual(a.final, b.final);
});

// ---------------------------------------------------------------------------
// Auth: the director console must not be open to the room.
// ---------------------------------------------------------------------------

test('loopback clients are directors without a token', () => {
  assert.equal(authorizeDirector({ token: '', loopback: true }), 'director');
  assert.equal(authorizeDirector({ token: '', loopback: false }), 'refused');
});

test('a configured token is required from remote clients and compared exactly', () => {
  const token = 'x'.repeat(32);
  assert.equal(authorizeDirector({ token, loopback: false, authorization: `Bearer ${token}` }), 'director');
  assert.equal(authorizeDirector({ token, loopback: false, authorization: 'Bearer wrong' }), 'refused');
  assert.equal(authorizeDirector({ token, loopback: false, authorization: token }), 'refused', 'the scheme is required');
  assert.equal(authorizeDirector({ token, loopback: false }), 'refused');
  assert.equal(authorizeDirector({ token, loopback: false, authorization: `bearer ${token}` }), 'refused');
});

test('the missing-token case degrades to refusal, never to open', () => {
  assert.equal(authorizeDirector({ token: '', loopback: false, authorization: 'Bearer ' }), 'refused');
  assert.equal(authorizeDirector({ token: '', loopback: false, authorization: 'Bearer anything' }), 'refused');
});

test('loopback detection handles the IPv4-mapped IPv6 form', () => {
  assert.equal(isLoopback('127.0.0.1'), true);
  assert.equal(isLoopback('::1'), true);
  assert.equal(isLoopback('::ffff:127.0.0.1'), true);
  assert.equal(isLoopback('192.168.1.50'), false);
  assert.equal(isLoopback('::ffff:192.168.1.50'), false);
  assert.equal(isLoopback(undefined), false);
  // A prefix or suffix must not fool it.
  assert.equal(isLoopback('127.0.0.10'), false);
  assert.equal(isLoopback('10.0.0.1'), false);
});

test('welcome returns to the opening slide without unmuting or clearing STOP', () => {
  const deck = { slides: [{ title: 'One', body: 'first' }, { title: 'Two', body: 'second' }] };
  const moved = transition(initialStage(deck), deck, { type: 'next' }).state;
  const welcome = transition({ ...moved, muted: true, mode: 'discuss' }, deck, { type: 'welcome' });
  assert.equal(welcome.changed, true);
  assert.equal(welcome.state.slide, 0);
  assert.equal(welcome.state.mode, 'slides');
  assert.equal(welcome.state.muted, true, 'welcome must not unmute audio');
  const again = transition(welcome.state, deck, { type: 'welcome' });
  assert.equal(again.changed, false);
  assert.match(again.refused ?? '', /welcome/);
});

test('present starts the show and unmutes; continue leaves mute alone', () => {
  const deck = { slides: [{ title: 'One', body: 'first' }, { title: 'Two', body: 'second' }] };
  const paused = { ...initialStage(deck), mode: 'paused' as const, muted: true, revision: 3 };
  const present = transition(paused, deck, { type: 'present' });
  assert.equal(present.changed, true);
  assert.equal(present.state.mode, 'slides');
  assert.equal(present.state.muted, false);
  const continueFromPause = transition({ ...paused, muted: true }, deck, { type: 'continue' });
  assert.equal(continueFromPause.changed, true);
  assert.equal(continueFromPause.state.mode, 'slides');
  assert.equal(continueFromPause.state.muted, true, 'continue must not auto-unmute audio');
});

test('the new show commands parse and every new mode is deterministic', () => {
  assert.deepEqual(parseCommand({ type: 'welcome' }), { type: 'welcome' });
  assert.deepEqual(parseCommand({ type: 'present' }), { type: 'present' });
  assert.deepEqual(parseCommand({ type: 'continue' }), { type: 'continue' });
  const deck = { slides: [{ title: 'One', body: 'first' }] };
  for (const mode of ['paused', 'demo', 'eli'] as const) {
    assert.deepEqual(parseCommand({ type: 'mode', mode }), { type: 'mode', mode });
    const r = transition(initialStage(deck), deck, { type: 'mode', mode });
    assert.equal(r.changed, true);
    assert.equal(r.state.mode, mode);
  }
});
