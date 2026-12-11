// The versioned checkpoint contract: shape, validation, dedup, staleness, and
// the credential redaction guard.
//
// What must hold:
//   - a blank checkpoint is valid and round-trips through validateCheckpoint;
//   - a wrong schemaVersion, missing field, or bad scope is REJECTED (a corrupt
//     or hostile file cannot become live context);
//   - foldEvents dedups late/duplicate/out-of-order turns by seq and never
//     double-counts;
//   - supersedes lets a newer generation win, a stale one lose, and never lets
//     one scope replace another;
//   - redact removes credential-shaped text before it can be stored.
//
// Everything here is pure and offline: no socket, no provider, no clock.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHECKPOINT_SCHEMA_VERSION,
  CheckpointValidationError,
  emptyCheckpoint,
  foldEvents,
  redact,
  supersedes,
  validateCheckpoint,
  type CheckpointTurn,
  type SceneReference,
} from '../server/checkpoint.ts';

const SCENE: SceneReference = {
  deckId: 'deck.json#3',
  slide: 0,
  slideCount: 3,
  mode: 'slides',
  revision: 0,
};

const makeEmpty = () =>
  emptyCheckpoint('private', 'prod-1', 1, SCENE, { source: 'test' }, 1000);

test('a blank checkpoint is valid and round-trips', () => {
  const cp = makeEmpty();
  assert.equal(cp.schemaVersion, CHECKPOINT_SCHEMA_VERSION);
  assert.equal(cp.scope, 'private');
  assert.equal(cp.turns.length, 0);
  assert.equal(cp.generation, 0);
  const round = validateCheckpoint(JSON.parse(JSON.stringify(cp)));
  assert.deepEqual(round, cp);
});

test('validateCheckpoint rejects a wrong schema version', () => {
  const cp = { ...makeEmpty(), schemaVersion: 999 };
  assert.throws(() => validateCheckpoint(cp), CheckpointValidationError);
});

test('validateCheckpoint rejects a bad scope', () => {
  const cp = { ...makeEmpty(), scope: 'public-ish' } as unknown;
  assert.throws(() => validateCheckpoint(cp), CheckpointValidationError);
});

test('validateCheckpoint rejects non-object and non-finite fields', () => {
  assert.throws(() => validateCheckpoint([]), CheckpointValidationError);
  assert.throws(() => validateCheckpoint({ ...makeEmpty(), generation: NaN }), CheckpointValidationError);
  assert.throws(() => validateCheckpoint({ ...makeEmpty(), turns: 'nope' }), CheckpointValidationError);
});

test('foldEvents dedups duplicate and out-of-order turns by seq', () => {
  const base = makeEmpty();
  const turns: CheckpointTurn[] = [
    { seq: 3, role: 'assistant', text: 'third', status: 'completed', at: 30 },
    { seq: 1, role: 'operator', text: 'first', status: 'completed', at: 10 },
    { seq: 2, role: 'assistant', text: 'second', status: 'completed', at: 20 },
    { seq: 2, role: 'assistant', text: 'second (duplicate)', status: 'completed', at: 20 },
    { seq: 1, role: 'operator', text: 'first again', status: 'completed', at: 11 },
  ];
  const folded = foldEvents(base, turns, []);
  assert.equal(folded.turns.length, 3, 'three unique turns only');
  assert.deepEqual(folded.turns.map((t) => t.seq), [1, 2, 3], 'ordered by seq');
  assert.equal(folded.lastSeq, 3);
});

test('foldEvents ignores turns at or below the existing lastSeq', () => {
  const once = foldEvents(makeEmpty(), [
    { seq: 1, role: 'operator', text: 'a', status: 'completed', at: 1 },
    { seq: 2, role: 'assistant', text: 'b', status: 'completed', at: 2 },
  ], []);
  const twice = foldEvents(once, [
    { seq: 2, role: 'assistant', text: 'b replay', status: 'completed', at: 3 },
    { seq: 3, role: 'operator', text: 'c', status: 'completed', at: 4 },
  ], []);
  assert.equal(twice.turns.length, 3);
  assert.equal(twice.lastSeq, 3);
  assert.equal(twice.turns[1].text, 'b', 'the replayed turn keeps its original text');
});

test('foldEvents folds notes and advances lastSeq', () => {
  const folded = foldEvents(makeEmpty(), [], [
    { seq: 5, kind: 'decision', text: 'keep tone warm', at: 5 },
    { seq: 4, kind: 'question', text: 'should the closing repeat?', at: 4 },
  ]);
  assert.equal(folded.notes.length, 2);
  assert.deepEqual(folded.notes.map((n) => n.seq), [4, 5]);
  assert.equal(folded.lastSeq, 5);
});

test('supersedes lets a newer generation win and a stale write lose', () => {
  const existing: ReturnType<typeof makeEmpty> = { ...makeEmpty(), generation: 2, lastSeq: 5 };
  const newer = { ...existing, generation: 3, lastSeq: 6 };
  const stale = { ...existing, generation: 1, lastSeq: 99 };
  assert.equal(supersedes(newer, existing), true, 'higher generation wins');
  assert.equal(supersedes(stale, existing), false, 'lower generation loses even with higher lastSeq');
});

test('supersedes uses lastSeq within the same generation', () => {
  const existing = { ...makeEmpty(), generation: 2, lastSeq: 5 };
  assert.equal(supersedes({ ...existing, lastSeq: 6 }, existing), true);
  assert.equal(supersedes({ ...existing, lastSeq: 5 }, existing), false, 'equal is not an advance');
});

test('supersedes never lets one scope replace another', () => {
  const existing = { ...makeEmpty(), scope: 'public' as const, generation: 5 };
  const incoming = { ...makeEmpty(), scope: 'private' as const, generation: 9 };
  assert.equal(supersedes(incoming, existing), false);
});

test('supersedes accepts the first write against null', () => {
  assert.equal(supersedes(makeEmpty(), null), true);
});

test('redact removes credential-shaped text', () => {
  assert.match(redact('key sk-abcdefghijklmnopqrstuvwx here'), /\[redacted\]/);
  assert.doesNotMatch(redact('key sk-abcdefghijklmnopqrstuvwx here'), /sk-abcdefghij/);
  assert.match(redact('Authorization: Bearer abcdefghijklmnop1234'), /\[redacted\]/);
  assert.match(redact('token gho_ABCDEFGHIJKLMNOPQRSTUVWX'), /\[redacted\]/);
  // Ordinary prose survives untouched.
  assert.equal(redact('the slide count is three'), 'the slide count is three');
});

test('foldEvents redacts turn text on the way in', () => {
  const folded = foldEvents(makeEmpty(), [
    { seq: 1, role: 'operator', text: 'my key is sk-abcdefghijklmnopqrstuvwx', status: 'completed', at: 1 },
  ], []);
  assert.doesNotMatch(folded.turns[0].text, /sk-abcdefghij/);
  assert.match(folded.turns[0].text, /\[redacted\]/);
});
