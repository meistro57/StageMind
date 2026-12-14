import test from 'node:test';
import assert from 'node:assert/strict';
import { createContinuity, createGenerationFence } from '../server/continuity.ts';
import { createMemoryCheckpointStore, type CheckpointStore } from '../server/checkpoint-store.ts';
import { MAX_CHECKPOINT_BYTES, MAX_TURNS, type Checkpoint } from '../server/context-contract.ts';
import { composePlanBriefing } from '../server/presentation-plan.ts';
import { initialStage, transition, type Deck } from '../server/stage.ts';

const DECK: Deck = {
  slides: [
    { title: 'Opening', body: 'Stand still.' },
    { title: 'Middle', body: 'The hard part.' },
    { title: 'Closing', body: 'Thank them.' },
  ],
};

function flakyStore(inner: CheckpointStore, failEvery: number): CheckpointStore {
  let writes = 0;
  return {
    kind: inner.kind,
    read: (mode, productionId) => inner.read(mode, productionId),
    delete: (mode, productionId) => inner.delete(mode, productionId),
    async write(checkpoint, expectedRevision) {
      writes += 1;
      if (writes % failEvery === 0) return { ok: false, reason: 'io', message: 'simulated storage failure' };
      return inner.write(checkpoint, expectedRevision);
    },
  };
}

test('a two-hour-equivalent rehearsal retains bounded context without replaying the show', async () => {
  let clock = 1_800_000_000_000;
  const base = createMemoryCheckpointStore();
  const store = flakyStore(base, 17);
  let applyCalls = 0;
  const stage = {
    state: () => {
      const first = initialStage(DECK);
      return clock % 3 === 0
        ? transition(first, DECK, { type: 'goto', slide: 1 }).state
        : transition(first, DECK, { type: 'emergency-stop' }).state;
    },
    apply: () => {
      applyCalls += 1;
      throw new Error('continuity must never apply a stage command');
    },
  };
  let counter = 0;
  const idOptions = { random: (size: number) => Buffer.alloc(size, ++counter) };
  const continuity = createContinuity({
    store,
    mode: 'private',
    production: { id: 'endurance-prod', title: 'Endurance show' },
    now: () => clock,
    idOptions,
    plan: () => composePlanBriefing(DECK, stage.state(), { deckPath: 'endurance.json' }),
    scene: () => {
      const state = stage.state();
      return {
        deckId: 'endurance.json#3',
        slide: state.slide,
        total: state.total,
        mode: state.mode,
        stopped: state.stopped,
        muted: state.muted,
        revision: state.revision,
        capturedAt: clock,
      };
    },
    retentionDefault: true,
    budgetChars: 1200,
  });
  const fence = createGenerationFence();
  let previousGeneration: string | null = null;
  let briefings = 0;

  await continuity.setRetention(true);
  for (let minute = 0; minute < 120; minute += 1) {
    clock += 60_000;
    const checkpoint = await continuity.checkpoint({
      turns: [
        { role: 'user', text: `decision at minute ${minute}: keep the blue theme`, completed: true },
        { role: 'assistant', text: `acknowledged minute ${minute}`, completed: true, interrupted: minute % 11 === 0 },
      ],
      ...(minute % 10 === 0 ? { decisions: [{ text: `Approved at minute ${minute}` }] } : {}),
      ...(minute % 13 === 0 ? { openQuestions: [{ text: `Who follows up after minute ${minute}?` }] } : {}),
    });
    assert.equal(typeof checkpoint.stored, 'boolean');

    const handed = await continuity.handoff(minute % 2 === 0 ? 'provider deadline' : 'interruption');
    assert.ok(handed.handoffReason);

    const resumed = await continuity.resume();
    if (resumed.ok) {
      briefings += 1;
      assert.ok(resumed.briefing.length <= 1200);
      fence.begin(resumed.generationId);
      if (previousGeneration) {
        assert.equal(fence.accept({ generationId: previousGeneration, sequence: 1 }).accepted, false);
      }
      previousGeneration = resumed.generationId;
      const first = await continuity.takeOpening();
      assert.equal(first?.injectionId, resumed.injectionId);
      const duplicate = await continuity.takeOpening();
      assert.equal(duplicate, null);
      assert.deepEqual(await continuity.ack(resumed.injectionId), { ok: true });
      assert.equal(fence.accept({ generationId: resumed.generationId, eventId: 'late', sequence: 1 }).accepted, true);
      assert.equal(
        fence.accept({ generationId: resumed.generationId, eventId: 'late', sequence: 2 }).reason,
        'duplicate',
      );
      assert.equal(
        fence.accept({ generationId: resumed.generationId, eventId: 'older', sequence: 0 }).reason,
        'out_of_order',
      );
    }
  }

  const status = await continuity.status();
  assert.equal(status.checkpoint.turnCount <= MAX_TURNS, true);
  assert.ok(status.checkpoint.estimatedContextChars <= MAX_CHECKPOINT_BYTES);
  assert.equal(applyCalls, 0, 'no show command may be replayed by continuity');
  assert.ok(briefings > 90, `expected repeated resumes, got ${briefings}`);
  assert.ok(status.checkpoint.openQuestionCount > 0);
  assert.ok(status.checkpoint.decisionCount > 0);
  assert.equal(status.autoReconnect, false);
  assert.equal(status.requiresOperatorConsent, true);
  const snapshots = base.snapshot();
  assert.equal(snapshots.length, 1);
  const stored: Checkpoint = snapshots[0]!;
  assert.ok(Buffer.byteLength(JSON.stringify(stored)) <= MAX_CHECKPOINT_BYTES);
  assert.ok(stored.turns.length <= MAX_TURNS);
});

test('switching productions cannot leak retained context into the next show', async () => {
  const store = createMemoryCheckpointStore();
  let counter = 0;
  const idOptions = { random: (size: number) => Buffer.alloc(size, ++counter) };
  const make = (productionId: string) =>
    createContinuity({
      store,
      mode: 'private',
      production: { id: productionId },
      retentionDefault: true,
      idOptions,
      plan: () => composePlanBriefing(DECK, initialStage(DECK), { deckPath: 'switch.json' }),
    });
  const first = make('show-a');
  await first.setRetention(true);
  await first.checkpoint({ turns: [{ role: 'user', text: 'Show A secret', completed: true }] });
  const second = make('show-b');
  const status = await second.status();
  assert.equal(status.checkpoint.exists, false);
  assert.equal(status.resumeReady, false);
  const resumed = await second.resume();
  assert.equal(resumed.ok, false);
});
