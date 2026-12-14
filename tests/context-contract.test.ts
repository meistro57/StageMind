import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHECKPOINT_SCHEMA_VERSION,
  MAX_CHECKPOINT_BYTES,
  MAX_TURNS,
  composeFollowUpDraft,
  emptyCheckpoint,
  enforceCheckpointBounds,
  mergeStatements,
  mergeTurns,
  normaliseProductionId,
  parseCheckpoint,
  scopeKey,
  type Checkpoint,
} from '../server/context-contract.ts';

const now = 1_800_000_000_000;
let counter = 0;
const idOptions = { random: (size: number) => Buffer.alloc(size, ++counter) };

function base(): Checkpoint {
  return emptyCheckpoint({
    mode: 'private',
    productionId: 'prod-a',
    productionTitle: 'Quarterly review',
    generationId: 'gen-1',
    now,
    retention: { enabled: true, consentedAt: now },
  });
}

test('a checkpoint carries provider-independent scope and identity', () => {
  const checkpoint = base();
  assert.equal(checkpoint.schemaVersion, CHECKPOINT_SCHEMA_VERSION);
  assert.equal(checkpoint.scope, scopeKey('private', 'prod-a'));
  assert.equal(checkpoint.mode, 'private');
  assert.equal(checkpoint.productionId, 'prod-a');
  assert.notEqual(normaliseProductionId('Quarterly review'), normaliseProductionId('quarterly-review'));
});

test('completed and interrupted turns are merged without duplicates', () => {
  const checkpoint = base();
  const first = mergeTurns(
    checkpoint,
    [
      { role: 'user', text: 'We decided on the blue theme.', completed: true, providerRef: 'p1' },
      { role: 'assistant', text: 'I will keep that in mind.', completed: true, providerRef: 'p2' },
    ],
    { now, generationId: 'gen-1', idOptions },
  );
  const second = mergeTurns(
    { ...checkpoint, turns: first.turns, sequence: first.sequence },
    [
      { role: 'user', text: 'We decided on the blue theme.', completed: true, providerRef: 'p1' },
      { role: 'assistant', text: 'I will keep that in mind.', completed: true, interrupted: true, providerRef: 'p2' },
    ],
    { now: now + 10, generationId: 'gen-1', idOptions },
  );
  assert.equal(second.turns.length, 2);
  assert.equal(second.added, 0);
  assert.equal(second.updated, 1);
  assert.equal(second.turns[1]!.interrupted, true);
});

test('turns are bounded by count and survive a schema round trip', () => {
  let checkpoint = base();
  for (let index = 0; index < MAX_TURNS + 20; index += 1) {
    const merged = mergeTurns(
      checkpoint,
      [{ role: index % 2 === 0 ? 'user' : 'assistant', text: `turn ${index}`, completed: true }],
      { now: now + index, idOptions },
    );
    checkpoint = { ...checkpoint, turns: merged.turns, sequence: merged.sequence };
  }
  const parsed = parseCheckpoint(checkpoint, { mode: 'private', productionId: 'prod-a' });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.checkpoint.turns.length, MAX_TURNS);
  assert.ok(Buffer.byteLength(JSON.stringify(parsed.checkpoint)) <= MAX_CHECKPOINT_BYTES);
});

test('decisions and open questions are deduplicated and bounded', () => {
  const baseCheckpoint = base();
  const decisions = mergeStatements(baseCheckpoint.decisions, [{ text: 'Ship in May' }, { text: 'ship in may' }], 'decision', {
    now,
    limit: 5,
    idOptions,
  });
  const questions = mergeStatements(baseCheckpoint.openQuestions, [{ text: 'Who owns the venue?' }], 'question', {
    now,
    limit: 5,
    idOptions,
  });
  assert.equal(decisions.added, 1);
  assert.equal(questions.added, 1);
  assert.equal(decisions.records.length, 1);
  assert.equal(questions.records.length, 1);
});

test('a v0 checkpoint migrates without inventing content', () => {
  const legacy = {
    mode: 'private',
    productionId: 'legacy',
    messages: [
      { role: 'user', text: 'The old decision was to ship.' },
      { role: 'assistant', text: 'Noted.', interrupted: true },
    ],
    decisions: [{ text: 'Ship it' }],
  };
  const parsed = parseCheckpoint(legacy, { mode: 'private', productionId: 'legacy' });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.migrated, true);
  assert.equal(parsed.checkpoint.turns.length, 2);
  assert.equal(parsed.checkpoint.turns[1]!.interrupted, true);
  assert.equal(parsed.checkpoint.decisions[0]!.text, 'Ship it');
});

test('a future schema is refused rather than guessed', () => {
  const parsed = parseCheckpoint({ ...base(), schemaVersion: 99 }, { mode: 'private', productionId: 'prod-a' });
  assert.equal(parsed.ok, false);
  if (parsed.ok) return;
  assert.equal(parsed.future, true);
  assert.match(parsed.error, /newer/);
});

test('a checkpoint cannot be read under another production or mode', () => {
  const checkpoint = base();
  assert.equal(parseCheckpoint(checkpoint, { mode: 'public', productionId: 'prod-a' }).ok, false);
  assert.equal(parseCheckpoint(checkpoint, { mode: 'private', productionId: 'prod-b' }).ok, false);
});

test('oversized checkpoint content is trimmed before it is persisted', () => {
  const checkpoint: Checkpoint = {
    ...base(),
    summary: 'x'.repeat(4000),
    meetingNotes: { text: 'y'.repeat(8000), consent: true, updatedAt: now },
    followUpDraft: 'z'.repeat(8000),
    turns: Array.from({ length: 60 }, (_, index) => ({
      id: `turn-${index}`,
      seq: index + 1,
      role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
      text: `turn ${index} ` + 'w'.repeat(1900),
      completed: true,
      interrupted: false,
      startedAt: now,
    })),
  };
  const bounded = enforceCheckpointBounds(checkpoint);
  assert.ok(Buffer.byteLength(JSON.stringify(bounded)) <= MAX_CHECKPOINT_BYTES);
  assert.ok(bounded.turns.length <= MAX_TURNS);
});

test('the follow-up draft is local text, never an outbound instruction', () => {
  const draft = composeFollowUpDraft({
    ...base(),
    decisions: [{ id: 'd', text: 'Use the blue theme', at: now }],
    openQuestions: [{ id: 'q', text: 'Who books the room?', at: now }],
  });
  assert.match(draft, /Follow-up draft \(local, unsent\)/);
  assert.match(draft, /Use the blue theme/);
  assert.match(draft, /Who books the room\?/);
  assert.doesNotMatch(draft, /https?:\/\//);
});
