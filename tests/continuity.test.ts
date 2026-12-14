import test from 'node:test';
import assert from 'node:assert/strict';
import { createContinuity, createGenerationFence, productionFrom } from '../server/continuity.ts';
import { createMemoryCheckpointStore, type CheckpointStore } from '../server/checkpoint-store.ts';
import { composePlanBriefing } from '../server/presentation-plan.ts';
import { initialStage, transition, type Deck } from '../server/stage.ts';

const now = 1_800_000_000_000;
let idCounter = 0;
const idOptions = { random: (size: number) => Buffer.alloc(size, ++idCounter) };
const DECK: Deck = {
  slides: [
    { title: 'Opening', body: 'Stand still.', notes: 'Do not rush.' },
    { title: 'Middle', body: 'The hard part.' },
    { title: 'Closing', body: 'Thank them.' },
  ],
};

function planAt(index: number) {
  const first = initialStage(DECK);
  const state = index === 0 ? first : transition(first, DECK, { type: 'goto', slide: index }).state;
  return composePlanBriefing(DECK, state, { deckPath: 'demo.json' });
}

function makeContinuity(overrides: {
  store?: CheckpointStore;
  mode?: 'private' | 'public';
  productionId?: string;
  retentionDefault?: boolean;
} = {}) {
  const store = overrides.store ?? createMemoryCheckpointStore();
  return {
    store,
    continuity: createContinuity({
      store,
      mode: overrides.mode ?? 'private',
      production: { id: overrides.productionId ?? 'prod-a', title: 'Demo' },
      now: () => now,
      idOptions,
      plan: () => planAt(1),
      scene: () => ({
        deckId: 'demo.json#3',
        slide: 1,
        total: 3,
        mode: 'slides',
        stopped: false,
        muted: false,
        revision: 4,
        capturedAt: now,
      }),
      retentionDefault: overrides.retentionDefault ?? false,
      budgetChars: 2000,
    }),
  };
}

test('retention is off by default and writes nothing', async () => {
  const { continuity, store } = makeContinuity();
  const result = await continuity.checkpoint({
    turns: [{ role: 'user', text: 'Keep this?', completed: true }],
  });
  assert.equal(result.stored, false);
  assert.equal(result.reason, 'retention_off');
  assert.equal((store as ReturnType<typeof createMemoryCheckpointStore>).snapshot().length, 0);
});

test('operator consent enables checkpointing of completed and interrupted turns', async () => {
  const { continuity } = makeContinuity();
  const on = await continuity.setRetention(true);
  assert.equal(on.retentionEnabled, true);
  const saved = await continuity.checkpoint({
    turns: [
      { role: 'user', text: 'We approved the blue theme.', completed: true, providerRef: 'p1' },
      { role: 'assistant', text: 'The guide was cut off', completed: true, interrupted: true, providerRef: 'p2' },
    ],
    decisions: [{ text: 'Use the blue theme' }],
    openQuestions: [{ text: 'Who books the room?' }],
  });
  assert.equal(saved.stored, true);
  assert.equal(saved.status.checkpoint.turnCount, 2);
  assert.equal(saved.status.checkpoint.decisionCount, 1);
  assert.equal(saved.status.checkpoint.openQuestionCount, 1);
  assert.equal(saved.status.resumeReady, true);
});

test('resume builds one bounded briefing and injects it exactly once', async () => {
  const { continuity } = makeContinuity();
  await continuity.setRetention(true);
  await continuity.checkpoint({
    turns: [
      { role: 'user', text: 'We approved the blue theme.', completed: true },
      { role: 'assistant', text: 'Blue theme recorded.', completed: true },
    ],
    decisions: [{ text: 'Use the blue theme' }],
  });
  const resumed = await continuity.resume();
  assert.equal(resumed.ok, true);
  if (!resumed.ok) return;
  assert.equal(resumed.status.handoffState, 'resume_armed');
  assert.match(resumed.briefing, /slide 2 of 3/);
  assert.match(resumed.briefing, /We approved the blue theme/);
  assert.match(resumed.briefing, /Use the blue theme/);
  assert.equal(resumed.estimateLabel, 'estimated');
  const first = await continuity.takeOpening();
  assert.equal(first?.injectionId, resumed.injectionId);
  const second = await continuity.takeOpening();
  assert.equal(second, null, 'a resumed generation must receive one briefing, not two');
  assert.deepEqual(await continuity.ack(resumed.injectionId), { ok: true });
  assert.equal((await continuity.status()).handoffState, 'resumed');
});

test('resume refuses when there is no retained content or no consent', async () => {
  const { continuity } = makeContinuity();
  const empty = await continuity.resume();
  assert.equal(empty.ok, false);
  if (empty.ok) return;
  assert.equal(empty.reason, 'no_checkpoint');
  await continuity.setRetention(true);
  const stillEmpty = await continuity.resume();
  assert.equal(stillEmpty.ok, false);
  if (stillEmpty.ok) return;
  assert.equal(stillEmpty.reason, 'no_retained_content');
});

test('handoff records a reason without touching the show', async () => {
  const { continuity } = makeContinuity();
  await continuity.setRetention(true);
  await continuity.checkpoint({ turns: [{ role: 'user', text: 'A fact', completed: true }] });
  const status = await continuity.handoff('provider deadline');
  assert.equal(status.handoffState, 'handed_off');
  assert.equal(status.handoffReason, 'provider deadline');
  assert.equal(status.checkpoint.scene?.slide, 1);
});

test('meeting notes require explicit consent and follow-up stays local', async () => {
  const { continuity } = makeContinuity();
  await continuity.setRetention(true);
  const refused = await continuity.saveNotes({ text: 'Attendee name', consent: false });
  assert.equal(refused.ok, false);
  if (refused.ok) return;
  assert.equal(refused.reason, 'consent_required');
  const saved = await continuity.saveNotes({
    text: 'Attendee asked about the blue theme.',
    consent: true,
    followUp: true,
  });
  assert.equal(saved.ok, true);
  if (!saved.ok) return;
  assert.match(saved.followUpDraft ?? '', /Follow-up draft \(local, unsent\)/);
  const view = await continuity.view();
  assert.match(view.meetingNotes, /blue theme/);
  assert.equal(view.followUpDraft, saved.followUpDraft);
});

test('clear deletes the checkpoint and resets resume readiness', async () => {
  const { continuity, store } = makeContinuity();
  await continuity.setRetention(true);
  await continuity.checkpoint({ turns: [{ role: 'user', text: 'A fact', completed: true }] });
  assert.equal((store as ReturnType<typeof createMemoryCheckpointStore>).snapshot().length, 1);
  const cleared = await continuity.clear();
  assert.equal(cleared.checkpoint.exists, false);
  assert.equal(cleared.resumeReady, false);
  assert.equal((store as ReturnType<typeof createMemoryCheckpointStore>).snapshot().length, 0);
});

test('productions and modes are isolated in one store', async () => {
  const store = createMemoryCheckpointStore();
  const first = makeContinuity({ store, productionId: 'prod-a' });
  const second = makeContinuity({ store, productionId: 'prod-b' });
  const publicView = makeContinuity({ store, productionId: 'prod-a', mode: 'public' });
  await first.continuity.setRetention(true);
  await first.continuity.checkpoint({ turns: [{ role: 'user', text: 'private fact', completed: true }] });
  const other = await second.continuity.status();
  assert.equal(other.checkpoint.exists, false);
  const publicStatus = await publicView.continuity.status();
  assert.equal(publicStatus.checkpoint.exists, false);
  assert.equal((store as ReturnType<typeof createMemoryCheckpointStore>).snapshot().length, 1);
});

test('a failed storage write is reported, not treated as a successful checkpoint', async () => {
  const memory = createMemoryCheckpointStore();
  const failing: CheckpointStore = {
    kind: 'memory',
    read: (mode, productionId) => memory.read(mode, productionId),
    delete: (mode, productionId) => memory.delete(mode, productionId),
    async write() {
      return { ok: false, reason: 'io', message: 'disk full' };
    },
  };
  const { continuity } = makeContinuity({ store: failing });
  await continuity.setRetention(true);
  const result = await continuity.checkpoint({ turns: [{ role: 'user', text: 'A fact', completed: true }] });
  assert.equal(result.stored, false);
  assert.equal(result.reason, 'io');
  assert.match(result.status.lastError ?? '', /disk full/);
});

test('stale generations, duplicates and out-of-order events are fenced', () => {
  const fence = createGenerationFence();
  fence.begin('gen-b');
  assert.deepEqual(fence.accept({ generationId: 'gen-a', eventId: 'a', sequence: 1 }), {
    accepted: false,
    reason: 'stale_generation',
  });
  assert.deepEqual(fence.accept({ generationId: 'gen-b', eventId: 'e2', sequence: 2 }), {
    accepted: true,
    gap: true,
  });
  assert.deepEqual(fence.accept({ generationId: 'gen-b', eventId: 'e2', sequence: 3 }), {
    accepted: false,
    reason: 'duplicate',
  });
  assert.deepEqual(fence.accept({ generationId: 'gen-b', eventId: 'e1', sequence: 1 }), {
    accepted: false,
    reason: 'out_of_order',
  });
  assert.deepEqual(fence.accept({ generationId: 'gen-b', eventId: 'e4', sequence: 4 }), {
    accepted: true,
    gap: true,
  });
});

test('production identity is stable and carries no filesystem path', () => {
  const production = productionFrom('demo.json#3', 'Demo');
  assert.match(production.id, /^demo\.json-3-[a-f0-9]{8}$/);
  assert.doesNotMatch(production.id, /\//);
});
