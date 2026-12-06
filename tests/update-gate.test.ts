// The gates that decide whether an update may proceed at all.
//
// Each refusal is tested by constructing the state that should produce it and
// asserting the named reason comes back. The point of naming is that "the
// update did not happen" is not useful to an operator standing at a laptop with
// a room waiting; "the stage is presenting" is.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lockIsHeld } from '../server/updater.ts';
import { evaluateGate, type GateInput } from '../server/update-gate.ts';

function sandbox(): string {
  return mkdtempSync(join(tmpdir(), 'sm-gate-'));
}

const IDLE: GateInput = {
  presenting: false,
  dirtyPaths: [],
  lockHeld: false,
  sourceOk: true,
  stageIdleSeconds: 120,
  minIdleSeconds: 30,
};

test('an idle stage with a clean tree passes every gate', () => {
  assert.deepEqual(evaluateGate(IDLE), { ok: true });
});

test('an active presentation refuses with stage_busy', () => {
  const result = evaluateGate({ ...IDLE, presenting: true });
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.reason, 'stage_busy');
});

test('a stage that advanced a slide moments ago is still busy', () => {
  // "Presenting" is not a flag the operator remembers to set. If the last
  // command was 5 seconds ago, the room is looking at a slide right now.
  const result = evaluateGate({ ...IDLE, stageIdleSeconds: 5, minIdleSeconds: 30 });
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.reason, 'stage_busy');
});

test('local edits refuse with dirty_tree and name the files', () => {
  const result = evaluateGate({ ...IDLE, dirtyPaths: ['server/stage.ts', 'client/stage.js'] });
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.reason, 'dirty_tree');
  assert.deepEqual(result.ok === false && result.detail, ['server/stage.ts', 'client/stage.js']);
});

test('a held lock refuses with locked', () => {
  const result = evaluateGate({ ...IDLE, lockHeld: true });
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.reason, 'locked');
});

test('an untrusted source refuses with untrusted_source', () => {
  const result = evaluateGate({ ...IDLE, sourceOk: false });
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.reason, 'untrusted_source');
});

test('busy stage outranks a dirty tree, because it is the urgent one', () => {
  // Ordering matters for the message the operator sees. If both are true, the
  // presentation is the thing that must not be disturbed.
  const result = evaluateGate({ ...IDLE, presenting: true, dirtyPaths: ['x'], lockHeld: true });
  assert.equal(result.ok === false && result.reason, 'stage_busy');
});

test('the lock is a file, so it survives the process that made it', () => {
  // UPDATED 2026-12-05 (Kepler's finding). This test previously asserted that a
  // lock file's mere presence means busy, which is the defect: a crashed updater
  // left a lock that wedged every future run. The property that genuinely has to
  // hold is that the lock is a FILE (survives a process), so a LIVE owner's lock
  // survives. Presence alone no longer means busy.
  const root = sandbox();
  try {
    mkdirSync(join(root, 'queue'), { recursive: true });
    assert.equal(lockIsHeld(root), false, 'no lock file means not held');
    // Our own live PID: survives as a file AND counts as held.
    writeFileSync(join(root, 'queue', 'update.lock'), String(process.pid));
    assert.equal(lockIsHeld(root), true, 'a live owner is held');
    assert.equal(existsSync(join(root, 'queue', 'update.lock')), true, 'the lock is still a file on disk');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
