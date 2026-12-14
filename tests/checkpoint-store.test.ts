import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  checkpointFilePath,
  createFileCheckpointStore,
  createMemoryCheckpointStore,
  createRedisCheckpointStore,
  type RedisLike,
} from '../server/checkpoint-store.ts';
import { emptyCheckpoint, type Checkpoint } from '../server/context-contract.ts';

const now = 1_800_000_000_000;

function checkpoint(revision = 0): Checkpoint {
  return {
    ...emptyCheckpoint({
      mode: 'private',
      productionId: 'prod-store',
      generationId: 'gen-1',
      now,
      retention: { enabled: true, consentedAt: now },
    }),
    revision,
  };
}

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'stagemind-checkpoints-'));
}

test('the memory store enforces revisions and deletes by scope', async () => {
  const store = createMemoryCheckpointStore();
  const first = await store.write(checkpoint(), 0);
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.checkpoint.revision, 1);
  const stale = await store.write(checkpoint(), 0);
  assert.equal(stale.ok, false);
  if (stale.ok) return;
  assert.equal(stale.reason, 'conflict');
  assert.equal(stale.currentRevision, 1);
  assert.deepEqual(await store.delete('private', 'prod-store'), { deleted: true });
  assert.equal((await store.read('private', 'prod-store')).checkpoint, null);
});

test('the file store writes atomically and survives a stale-writer conflict', async () => {
  const dir = await tempDir();
  try {
    const store = createFileCheckpointStore({ dir });
    const first = await store.write(checkpoint(), 0);
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.equal(first.checkpoint.revision, 1);
    const onDisk = JSON.parse(await readFile(checkpointFilePath(dir, 'private', 'prod-store'), 'utf8')) as Checkpoint;
    assert.equal(onDisk.revision, 1);
    const stale = await store.write(checkpoint(), 0);
    assert.equal(stale.ok, false);
    if (stale.ok) return;
    assert.equal(stale.reason, 'conflict');
    const files = await readdir(dir);
    assert.equal(files.filter((name) => name.includes('.tmp-')).length, 0, 'no temp file may remain');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('two concurrent creates cannot both win', async () => {
  const dir = await tempDir();
  try {
    const store = createFileCheckpointStore({ dir });
    const [a, b] = await Promise.all([store.write(checkpoint(), 0), store.write(checkpoint(), 0)]);
    assert.equal([a, b].filter((result) => result.ok).length, 1);
    assert.equal([a, b].filter((result) => !result.ok && result.reason === 'conflict').length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('corrupt JSON is quarantined and reported, not treated as an empty checkpoint', async () => {
  const dir = await tempDir();
  try {
    const path = checkpointFilePath(dir, 'private', 'prod-store');
    await writeFile(path, '{ not json', 'utf8');
    const store = createFileCheckpointStore({ dir });
    const result = await store.read('private', 'prod-store');
    assert.equal(result.checkpoint, null);
    assert.equal(result.problem?.kind, 'corrupt');
    assert.equal(result.problem?.recovered, true);
    const files = await readdir(dir);
    assert.ok(files.some((name) => name.includes('.corrupt-')), 'the evidence must be preserved');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a failed atomic write leaves no partial checkpoint behind', async () => {
  const dir = await tempDir();
  try {
    const store = createFileCheckpointStore({
      dir,
      io: {
        open: async () => {
          throw Object.assign(new Error('disk full'), { code: 'EIO' });
        },
      },
    });
    const result = await store.write(checkpoint(), 0);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.reason, 'io');
    const files = await readdir(dir).catch(() => [] as string[]);
    assert.equal(files.filter((name) => name.endsWith('.json')).length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the redis adapter keeps a scope prefix and uses its compare-and-set script', async () => {
  const values = new Map<string, string>();
  const calls: string[] = [];
  const client: RedisLike = {
    async get(key) {
      calls.push(`get ${key}`);
      return values.get(key) ?? null;
    },
    async set(key, value) {
      calls.push(`set ${key}`);
      values.set(key, value);
      return 'OK';
    },
    async del(key) {
      calls.push(`del ${key}`);
      values.delete(key);
      return 1;
    },
    async eval(script, keys, args) {
      calls.push(`eval ${keys[0]} ${args[0]}`);
      assert.match(script, /redis\.call\('SET'/);
      const current = values.get(keys[0]!);
      const revision = current ? Number((JSON.parse(current) as { revision?: number }).revision ?? 0) : 0;
      if (revision !== Number(args[0])) return [0, revision];
      values.set(keys[0]!, args[1]!);
      return [1, revision + 1];
    },
  };
  const store = createRedisCheckpointStore(client, { prefix: 'test:cp:' });
  const first = await store.write(checkpoint(), 0);
  assert.equal(first.ok, true);
  assert.ok(calls.some((call) => call.startsWith('eval test:cp:private:prod-store')));
  const stale = await store.write(checkpoint(), 0);
  assert.equal(stale.ok, false);
  if (stale.ok) return;
  assert.equal(stale.reason, 'conflict');
  const read = await store.read('private', 'prod-store');
  assert.equal(read.checkpoint?.revision, 1);
  assert.deepEqual(await store.delete('private', 'prod-store'), { deleted: true });
});
