// The deterministic local checkpoint store: atomic writes, retention off by
// default, stale-writer rejection, scope isolation, corruption honesty, and
// explicit forget/clear.
//
// What must hold:
//   - with retention OFF (the default), save() writes nothing and returns false;
//   - with retention ON, a checkpoint round-trips through save/load;
//   - a stale writer (lower generation) does NOT overwrite a newer file;
//   - a private checkpoint can never be loaded as public (scope isolation);
//   - a corrupt file is reported as corrupt, not silently dropped;
//   - clear() forgets one production; clearScope() wipes a scope;
//   - credential-shaped text is redacted on the way to disk.
//
// Filesystem only, into a temp dir, offline: no socket, no provider.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CheckpointStore } from '../server/checkpoint-store.ts';
import { emptyCheckpoint, foldEvents, type SceneReference } from '../server/checkpoint.ts';

const SCENE: SceneReference = {
  deckId: 'deck.json#3',
  slide: 0,
  slideCount: 3,
  mode: 'slides',
  revision: 0,
};

function freshRoot(): string {
  return mkdtempSync(join(tmpdir(), 'ctxmgr-store-'));
}

function sample() {
  const cp = emptyCheckpoint('private', 'prod-1', 1, SCENE, { source: 'test' }, 1000);
  return foldEvents(cp, [{ seq: 1, role: 'operator', text: 'hello', status: 'completed', at: 1 }], []);
}

test('retention is off by default and refuses to persist', () => {
  const root = freshRoot();
  try {
    const store = new CheckpointStore({ root });
    assert.equal(store.isRetentionEnabled(), false);
    const wrote = store.save(sample());
    assert.equal(wrote, false, 'save must be refused by default');
    assert.equal(store.load('private', 'prod-1').reason, 'absent');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('with retention on, a checkpoint round-trips', () => {
  const root = freshRoot();
  try {
    const store = new CheckpointStore({ root, retentionEnabled: true });
    const cp = sample();
    assert.equal(store.save(cp), true);
    const loaded = store.load('private', 'prod-1');
    assert.ok(loaded.checkpoint);
    assert.equal(loaded.checkpoint!.turns[0].text, 'hello');
    assert.equal(loaded.checkpoint!.generation, cp.generation);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a stale writer does not overwrite a newer file', () => {
  const root = freshRoot();
  try {
    const store = new CheckpointStore({ root, retentionEnabled: true });
    const v1 = { ...sample(), generation: 2, lastSeq: 5 };
    assert.equal(store.save(v1), true);
    const stale = { ...sample(), generation: 1, lastSeq: 99 };
    assert.equal(store.save(stale), false, 'lower generation must be refused');
    const loaded = store.load('private', 'prod-1');
    assert.equal(loaded.checkpoint!.generation, 2, 'the newer file survived');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a private checkpoint is never returned for a public load', () => {
  const root = freshRoot();
  try {
    const store = new CheckpointStore({ root, retentionEnabled: true });
    store.save(sample()); // private
    const asPublic = store.load('public', 'prod-1');
    assert.equal(asPublic.checkpoint, null);
    assert.equal(asPublic.reason, 'absent');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a corrupt file is reported as corrupt, not silently ignored', () => {
  const root = freshRoot();
  try {
    const dir = join(root, 'private');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'prod-1.json'), '{ this is not json');
    const store = new CheckpointStore({ root, retentionEnabled: true });
    const res = store.load('private', 'prod-1');
    assert.equal(res.checkpoint, null);
    assert.equal(res.reason, 'corrupt');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a schema-invalid file is reported as corrupt too', () => {
  const root = freshRoot();
  try {
    const dir = join(root, 'private');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'prod-1.json'), JSON.stringify({ schemaVersion: 999 }));
    const store = new CheckpointStore({ root, retentionEnabled: true });
    assert.equal(store.load('private', 'prod-1').reason, 'corrupt');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('clear forgets one production, clearScope wipes the scope', () => {
  const root = freshRoot();
  try {
    const store = new CheckpointStore({ root, retentionEnabled: true });
    store.save(sample());
    assert.equal(store.clear('private', 'prod-1'), true);
    assert.equal(store.load('private', 'prod-1').reason, 'absent');
    assert.equal(store.clear('private', 'prod-1'), false, 'already gone');

    store.save(sample());
    const cp2 = emptyCheckpoint('private', 'prod-2', 1, SCENE, { source: 'test' }, 1);
    store.save(cp2);
    const wiped = store.clearScope('private');
    assert.ok(wiped >= 1);
    assert.equal(store.load('private', 'prod-1').reason, 'absent');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('retention can be toggled at runtime', () => {
  const root = freshRoot();
  try {
    const store = new CheckpointStore({ root });
    store.setRetention(true);
    assert.equal(store.save(sample()), true);
    store.setRetention(false);
    assert.equal(store.save({ ...sample(), generation: 9 }), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('credential-shaped text is redacted before it reaches disk', () => {
  const root = freshRoot();
  try {
    const store = new CheckpointStore({ root, retentionEnabled: true });
    const cp = foldEvents(
      emptyCheckpoint('private', 'prod-1', 1, SCENE, { source: 'test' }, 1),
      [{ seq: 1, role: 'operator', text: 'key sk-abcdefghijklmnopqrstuvwx', status: 'completed', at: 1 }],
      [],
    );
    store.save(cp);
    const raw = readFileSync(join(root, 'private', 'prod-1.json'), 'utf8');
    assert.doesNotMatch(raw, /sk-abcdefghij/);
    assert.match(raw, /\[redacted\]/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
