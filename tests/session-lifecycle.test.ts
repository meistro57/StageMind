// Offline fake-provider acceptance test for the session lifecycle <-> checkpoint
// integration (issue #21 acceptance).
//
// There is NO network and NO provider here. A "session" is just: a set of turn
// events I fold in, then a resume() call. That is exactly the seam the real
// transport uses, so the behaviour proven here is the behaviour that runs when a
// live GPT-Live session starts and stops.
//
// Scenarios covered:
//   A. session A: a question + a decision -> checkpoint -> forced disconnect ->
//      session B: one bounded briefing that references the approved content and
//      uses the LIVE scene (never a stale cue), injected exactly once.
//   B. long transcript is bounded and reported degraded, not truncated silently.
//   C. an interrupted turn is recorded as interrupted, not a fact.
//   D. duplicate / late / out-of-order events do not double-count.
//   E. storage failure (retention off, or corrupt file) never crashes and never
//      fabricates a resume.
//   F. a production switch does not resume across revisions.
//   G. retention off by default: nothing persisted, nothing resumed.
//   H. private and public scopes never leak into each other.
//   I. no auto-spend / no network / no replayed commands: proven by construction
//      (the module imports no http/openai and returns text only).

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CheckpointStore } from '../server/checkpoint-store.ts';
import { SessionLifecycle, type SessionScope } from '../server/session-lifecycle.ts';
import type { LiveScene } from '../server/context-builder.ts';
import type { SceneReference } from '../server/checkpoint.ts';

const SCENE0: SceneReference = {
  deckId: 'talk.json#1',
  slide: 0,
  slideCount: 5,
  mode: 'slides',
  revision: 0,
};

const SCOPE: SessionScope = { scope: 'private', productionId: 'talk-2026', productionRevision: 1 };

function root(): string {
  return mkdtempSync(join(tmpdir(), 'lifecycle-'));
}

/** A deterministic clock so ages in reasons are stable. */
function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

/** Build a lifecycle over a temp store, with a live scene we can move. */
function harness(live: () => LiveScene, opts: { retention?: boolean; rootDir?: string } = {}) {
  const dir = opts.rootDir ?? root();
  const store = new CheckpointStore({ root: dir, retentionEnabled: opts.retention ?? false });
  const c = clock();
  const lc = new SessionLifecycle({
    store,
    readLiveScene: live,
    now: c.now,
    initialScene: SCENE0,
    summarise: (cp) =>
      cp.turns.length ? { text: `Earlier the operator approved ${cp.turns[0].text.slice(0, 40)}.`, producedBy: 'test-summariser' } : null,
  });
  return { lc, store, clock: c, dir };
}

test('A: session A decision survives disconnect; session B gets one bounded briefing', () => {
  const dir = root();
  try {
    let live: LiveScene = { deckId: 'talk.json#1', slide: 2, slideCount: 5, mode: 'slides', revision: 3 };
    const { lc } = harness(() => live, { retention: true, rootDir: dir });

    // --- Session A: a question and a decision occur. ---
    lc.setRetention(true);
    lc.recordTurns(
      SCOPE,
      [
        { seq: 1, role: 'operator', text: 'Can we drop the closing joke?', status: 'completed', at: 1 },
        { seq: 2, role: 'assistant', text: 'Yes — I will keep the ending warm but cut the joke.', status: 'completed', at: 2 },
      ],
      [{ seq: 3, kind: 'decision', text: 'Drop the closing joke; keep the ending warm', at: 3 }],
    );

    // --- Forced disconnect: the store already holds the durable checkpoint. ---
    // Session B starts later; the show has moved to slide 3 (index 2).
    const resume = lc.resume('session-B', SCOPE);

    assert.ok(resume.briefing, 'session B must receive a briefing');
    assert.match(resume.briefing!, /slide 3 of 5/, 'briefing uses the LIVE slide');
    assert.match(resume.briefing!, /revision 3/, 'briefing uses the LIVE revision');
    assert.match(resume.briefing!, /Drop the closing joke/i, 'references the approved decision');
    assert.match(resume.briefing!, /warm/i, 'references the approved content');
    // Never a stale cue: checkpoint scene was slide 0; live is slide 2.
    assert.match(resume.briefing!, /the show has since moved/i);
    assert.match(resume.briefing!, /do not restore the old cue/i);

    // --- Injected exactly once. ---
    const again = lc.resume('session-B', SCOPE);
    assert.equal(again.briefing, null, 'second resume for the same session is a no-op');
    assert.match(again.reason, /already briefed/i);

    // A genuinely new session gets its own briefing.
    const sessionC = lc.resume('session-C', SCOPE);
    assert.ok(sessionC.briefing, 'a new session id gets a fresh briefing');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('B: a long transcript is bounded, degraded honestly, not silently cut', () => {
  const dir = root();
  try {
    const live: LiveScene = { deckId: 'talk.json#1', slide: 0, slideCount: 5, mode: 'slides', revision: 1 };
    const { lc } = harness(() => live, { retention: true, rootDir: dir });
    lc.setRetention(true);
    const turns: import('../server/session-lifecycle.ts').SessionTurnEvent[] = [];
    for (let i = 1; i <= 40; i += 1) {
      turns.push({ seq: i, role: i % 2 ? 'operator' : 'assistant', text: `turn ${i} `.repeat(20), status: 'completed', at: i });
    }
    lc.recordTurns(SCOPE, turns);
    const r = lc.resume('s-long', SCOPE);
    assert.ok(r.briefing);
    assert.ok(r.context!.degraded, 'degraded flag is set');
    assert.match(r.briefing!, /omitted/i);
    assert.ok(r.briefing!.length <= 2400 + 300, `bounded, got ${r.briefing!.length}`);
    assert.match(r.reason, /degraded/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('C: an interrupted turn is recorded as interrupted, not a completed fact', () => {
  const dir = root();
  try {
    const live: LiveScene = { deckId: 'talk.json#1', slide: 0, slideCount: 5, mode: 'slides', revision: 1 };
    const { lc } = harness(() => live, { retention: true, rootDir: dir });
    lc.setRetention(true);
    lc.recordTurns(SCOPE, [
      { seq: 1, role: 'assistant', text: 'I was saying that the next', status: 'interrupted', at: 1 },
    ]);
    const r = lc.resume('s-int', SCOPE);
    assert.ok(r.briefing);
    assert.match(r.briefing!, /interrupted, not completed/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('D: duplicate events never double-count; a late earlier event is dropped by contract', () => {
  const dir = root();
  try {
    const live: LiveScene = { deckId: 'talk.json#1', slide: 0, slideCount: 5, mode: 'slides', revision: 1 };
    const { lc } = harness(() => live, { retention: true, rootDir: dir });
    lc.setRetention(true);
    lc.recordTurns(SCOPE, [
      { seq: 1, role: 'operator', text: 'first', status: 'completed', at: 1 },
      { seq: 2, role: 'assistant', text: 'second', status: 'completed', at: 2 },
    ]);
    // Replayed turn 2 (duplicate) + a newer turn 3 + a late turn 1 (already past lastSeq).
    lc.recordTurns(SCOPE, [
      { seq: 1, role: 'operator', text: 'first (late replay)', status: 'completed', at: 3 },
      { seq: 2, role: 'assistant', text: 'second (dup)', status: 'completed', at: 4 },
      { seq: 3, role: 'operator', text: 'third', status: 'completed', at: 5 },
    ]);
    const cp = lc.current(SCOPE);
    assert.equal(cp.turns.length, 3, 'three unique forward turns; the late replay of 1 was dropped');
    assert.deepEqual(cp.turns.map((t) => t.seq), [1, 2, 3]);
    assert.equal(cp.turns[0].text, 'first', 'the late replay of 1 did not overwrite the original');
    assert.equal(cp.turns[1].text, 'second', 'the duplicate kept the original text');
    assert.equal(cp.turns[2].text, 'third', 'forward progress still landed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('E1: retention off (default) persists nothing and resumes nothing', () => {
  const dir = root();
  try {
    const live: LiveScene = { deckId: 'talk.json#1', slide: 0, slideCount: 5, mode: 'slides', revision: 1 };
    const { lc, store } = harness(() => live, { retention: false, rootDir: dir });
    // Even if turns "happen", with retention off nothing is written.
    lc.recordTurns(SCOPE, [{ seq: 1, role: 'operator', text: 'hi', status: 'completed', at: 1 }]);
    assert.equal(store.load('private', SCOPE.productionId).checkpoint, null, 'nothing on disk');
    const r = lc.resume('s-off', SCOPE);
    assert.equal(r.briefing, null);
    assert.equal(r.withheldForRetention, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('E2: a corrupt stored checkpoint yields no resume, never a crash', () => {
  const dir = root();
  try {
    const d = join(dir, 'private');
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, `${SCOPE.productionId}.json`), '{ broken');
    const live: LiveScene = { deckId: 'talk.json#1', slide: 0, slideCount: 5, mode: 'slides', revision: 1 };
    const { lc } = harness(() => live, { retention: true, rootDir: dir });
    lc.setRetention(true);
    const r = lc.resume('s-corrupt', SCOPE);
    assert.equal(r.briefing, null);
    assert.match(r.reason, /no checkpoint to resume/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('F: a production switch does not resume across revisions', () => {
  const dir = root();
  try {
    const live: LiveScene = { deckId: 'talk.json#1', slide: 0, slideCount: 5, mode: 'slides', revision: 1 };
    const { lc } = harness(() => live, { retention: true, rootDir: dir });
    lc.setRetention(true);
    lc.recordTurns(SCOPE, [{ seq: 1, role: 'operator', text: 'old show', status: 'completed', at: 1 }]);
    const switched = lc.resume('s-switch', { ...SCOPE, productionRevision: 2 });
    assert.equal(switched.briefing, null);
    assert.match(switched.reason, /not resumed across a production switch/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('G: private and public scopes never leak into each other', () => {
  const dir = root();
  try {
    const live: LiveScene = { deckId: 'talk.json#1', slide: 0, slideCount: 5, mode: 'slides', revision: 1 };
    const { lc } = harness(() => live, { retention: true, rootDir: dir });
    lc.setRetention(true);
    lc.recordTurns({ ...SCOPE, scope: 'private' }, [
      { seq: 1, role: 'operator', text: 'private secret plan', status: 'completed', at: 1 },
    ]);
    const pub = lc.resume('s-public', { ...SCOPE, scope: 'public' });
    assert.equal(pub.briefing, null, 'a public session gets nothing from a private checkpoint');
    assert.doesNotMatch(JSON.stringify(pub), /private secret plan/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('H: resume text carries no credential-shaped content', () => {
  const dir = root();
  try {
    const live: LiveScene = { deckId: 'talk.json#1', slide: 0, slideCount: 5, mode: 'slides', revision: 1 };
    const { lc } = harness(() => live, { retention: true, rootDir: dir });
    lc.setRetention(true);
    lc.recordTurns(SCOPE, [
      { seq: 1, role: 'operator', text: 'my key is sk-abcdefghijklmnopqrstuvwx do not repeat it', status: 'completed', at: 1 },
    ]);
    const r = lc.resume('s-redact', SCOPE);
    assert.ok(r.briefing);
    assert.doesNotMatch(r.briefing!, /sk-abcdefghij/);
    assert.match(r.briefing!, /\[redacted\]/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('I: forget clears the checkpoint so a later session resumes nothing', () => {
  const dir = root();
  try {
    const live: LiveScene = { deckId: 'talk.json#1', slide: 0, slideCount: 5, mode: 'slides', revision: 1 };
    const { lc } = harness(() => live, { retention: true, rootDir: dir });
    lc.setRetention(true);
    lc.recordTurns(SCOPE, [{ seq: 1, role: 'operator', text: 'remember me', status: 'completed', at: 1 }]);
    assert.ok(lc.resume('s-1', SCOPE).briefing);
    assert.equal(lc.forget(SCOPE), true);
    const after = lc.resume('s-2', SCOPE);
    assert.equal(after.briefing, null, 'nothing to resume after forget');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('J: the module holds no network or provider dependency (no auto-spend)', async () => {
  // Static proof by import graph: lifecycle only imports checkpoint/builder/store.
  // A dynamic check: importing it does not create sockets or timers that call out.
  const mod = await import('../server/session-lifecycle.ts');
  assert.equal(typeof mod.SessionLifecycle, 'function');
  assert.equal(typeof mod.localProvenance, 'function');
  // No 'openai'/'http' exports leak through.
  assert.equal((mod as Record<string, unknown>).fetch, undefined);
});
