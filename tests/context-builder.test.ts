// The pure bounded context builder: priority order, caps, honest degradation,
// and the "live scene beats the stale checkpoint" rule.
//
// What must hold:
//   - the briefing always leads with the LIVE authoritative scene;
//   - when the checkpoint's scene disagrees with live, live wins and the
//     disagreement is stated (a stale cue is never resurrected);
//   - recent turns and notes are prioritised and capped;
//   - the total is bounded even when content overflows, and overflow is reported
//     as `degraded` with honest dropped counts;
//   - estimates are labelled estimates, measured chars are measured.
//
// Pure and offline: no socket, no provider, no clock.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_BRIEFING_CHARS,
  buildContext,
  type LiveScene,
} from '../server/context-builder.ts';
import {
  emptyCheckpoint,
  foldEvents,
  type CheckpointTurn,
  type SceneReference,
} from '../server/checkpoint.ts';

const SCENE: SceneReference = {
  deckId: 'deck.json#3',
  slide: 0,
  slideCount: 3,
  mode: 'slides',
  revision: 4,
};

const LIVE: LiveScene = { deckId: 'deck.json#3', slide: 1, slideCount: 3, mode: 'slides', revision: 9 };

const cp = () => emptyCheckpoint('private', 'prod-1', 1, SCENE, { source: 'test' }, 1000);

test('the briefing leads with the live authoritative scene', () => {
  const built = buildContext(cp(), LIVE);
  const firstSection = built.text.split('\n\n')[0];
  assert.match(firstSection, /SCENE/);
  assert.match(built.text, /slide 2 of 3/); // live slide 1 -> 1-based 2
  assert.match(built.text, /revision 9/);
  assert.ok(built.sections.includes('scene'));
});

test('a moved show states the disagreement instead of restoring the old cue', () => {
  // checkpoint says slide 0; live says slide 1.
  const built = buildContext(cp(), LIVE);
  assert.match(built.text, /the show has since moved/i);
  assert.match(built.text, /do not restore the old cue/i);
  // The live values are present and the recommendation is live, not stale.
  assert.match(built.text, /slide 2 of 3/);
});

test('turns and notes are included when they fit', () => {
  const base = foldEvents(
    cp(),
    [
      { seq: 1, role: 'operator', text: 'Let us open with the warm intro', status: 'completed', at: 1 },
      { seq: 2, role: 'assistant', text: 'Agreed, warm intro it is', status: 'completed', at: 2 },
    ],
    [{ seq: 3, kind: 'decision', text: 'keep the opener warm', at: 3 }],
  );
  const built = buildContext(base, LIVE);
  assert.match(built.text, /RECENT TURNS/);
  assert.match(built.text, /warm intro it is/);
  assert.match(built.text, /DECISIONS & OPEN QUESTIONS/);
  assert.match(built.text, /Decided: keep the opener warm/);
  assert.equal(built.degraded, false);
  assert.deepEqual(built.dropped, { turns: 0, notes: 0 });
});

test('an interrupted turn is labelled, not presented as a fact', () => {
  const base = foldEvents(cp(), [
    { seq: 1, role: 'assistant', text: 'I was saying', status: 'interrupted', at: 1 },
  ], []);
  const built = buildContext(base, LIVE);
  assert.match(built.text, /interrupted, not completed/);
});

test('recent turns are capped and overflow is reported honestly', () => {
  const turns: CheckpointTurn[] = [];
  for (let i = 1; i <= 30; i += 1) {
    turns.push({ seq: i, role: i % 2 ? 'operator' : 'assistant', text: `turn ${i}`, status: 'completed', at: i });
  }
  const base = foldEvents(cp(), turns, []);
  const built = buildContext(base, LIVE);
  assert.ok(built.dropped.turns > 0, 'some turns were dropped for the cap');
  assert.equal(built.degraded, true);
  assert.match(built.text, /omitted/);
});

test('the total briefing is bounded even with oversized content', () => {
  const big: CheckpointTurn[] = [];
  for (let i = 1; i <= 20; i += 1) {
    big.push({ seq: i, role: 'operator', text: 'x'.repeat(300), status: 'completed', at: i });
  }
  const base = foldEvents(cp(), big, []);
  const built = buildContext(base, LIVE);
  // The trailing "(Note: ...)" may add a little, but the body must be bounded.
  assert.ok(built.chars <= MAX_BRIEFING_CHARS + 200, `bounded, got ${built.chars}`);
  assert.equal(built.degraded, true);
});

test('a supplied summary is included and labelled as caller-supplied', () => {
  const built = buildContext(cp(), LIVE, {
    summary: { text: 'Earlier the operator asked for a calmer tone.', producedBy: 'bounded-summariser' },
  });
  assert.match(built.text, /SUMMARY \(supplied by bounded-summariser/);
  assert.ok(built.sections.includes('summary'));
});

test('token estimate is labelled as an estimate and tracks measured chars', () => {
  const built = buildContext(cp(), LIVE);
  assert.equal(typeof built.estimatedTokens, 'number');
  assert.ok(built.estimatedTokens > 0);
  assert.ok(built.chars === built.text.length, 'chars is the measured length');
});

test('an empty checkpoint still yields a usable scene-only briefing', () => {
  const built = buildContext(cp(), LIVE);
  assert.ok(built.text.length > 0);
  assert.equal(built.degraded, false);
  assert.deepEqual(built.sections, ['scene']);
});
