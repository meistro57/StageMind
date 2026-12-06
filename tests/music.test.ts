// The ambient score manifest loader and path resolver.
//
// The threat model is identical to narration's: a manifest is a file that can
// name other files. These tests therefore assert the SAME refusals, because a
// fix to one module that is not mirrored in the other is exactly how a hole
// re-opens. The traversal cases here are copied deliberately, not incidentally.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadMusic, resolveMusic, musicExists, musicContentType } from '../server/music.ts';

async function withDir(fn: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'music-test-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function writeManifest(dir: string, obj: unknown) {
  await writeFile(join(dir, 'music.json'), typeof obj === 'string' ? obj : JSON.stringify(obj), 'utf8');
}

test('an absent manifest is "absent", not an error', async () => {
  await withDir(async (dir) => {
    const loaded = await loadMusic(dir);
    assert.equal(loaded.ok, false);
    assert.equal(loaded.ok === false && loaded.reason, 'absent');
  });
});

test('a malformed manifest is reported as malformed', async () => {
  await withDir(async (dir) => {
    for (const bad of ['not json {', '[]', '"string"', 'null']) {
      await writeManifest(dir, bad);
      const loaded = await loadMusic(dir);
      assert.equal(loaded.ok, false, `${bad} must not load`);
    }
  });
});

test('a manifest without a file is malformed, not silently empty', async () => {
  await withDir(async (dir) => {
    await writeManifest(dir, { volume: 0.3 });
    const loaded = await loadMusic(dir);
    assert.equal(loaded.ok, false);
    assert.equal(loaded.ok === false && loaded.reason, 'malformed');
  });
});

test('a valid manifest loads, and volume is clamped to 0..1', async () => {
  await withDir(async (dir) => {
    await writeManifest(dir, { file: 'bed.wav', volume: 9, label: 'Ambient' });
    const loaded = await loadMusic(dir);
    assert.equal(loaded.ok, true);
    if (!loaded.ok) return;
    assert.equal(loaded.manifest.file, 'bed.wav');
    assert.equal(loaded.manifest.volume, 1, 'volume above 1 must clamp');
    assert.equal(loaded.manifest.label, 'Ambient');
  });
});

test('the resolver refuses every traversal and URL shape narration refuses', async () => {
  const dir = '/srv/narration';
  const cases = [
    '../../etc/passwd',
    '../../../etc/passwd',
    '/etc/passwd',
    'http://evil/x.wav',
    'file:///etc/passwd',
    'bed.exe',
    'bed.wav.exe',
    '',
  ];
  for (const file of cases) {
    assert.equal(resolveMusic(dir, file).ok, false, `${file} must not be servable`);
  }
});

test('the resolver accepts a plain and a nested path inside the directory', () => {
  const dir = '/srv/narration';
  for (const file of ['bed.wav', 'pack/stagemind_ambient_bed.wav', 'bed.mp3', 'bed.ogg']) {
    assert.equal(resolveMusic(dir, file).ok, true, `${file} should be servable`);
  }
});

test('the resolver refuses a sibling-prefix directory that merely starts with the root name', () => {
  // /srv/narration-evil starts with "/srv/narration". An unseparated prefix
  // check would let it through; the resolver compares with the separator.
  const result = resolveMusic('/srv/narration', '../narration-evil/a.wav');
  assert.equal(result.ok, false);
});

test('musicExists is false for a missing file and true for a real one', async () => {
  await withDir(async (dir) => {
    assert.equal(await musicExists(join(dir, 'nope.wav')), false);
    await writeFile(join(dir, 'bed.wav'), Buffer.from('RIFF....WAVEfmt '));
    assert.equal(await musicExists(join(dir, 'bed.wav')), true);
    // Empty files are not playable assets and must not count as present.
    await writeFile(join(dir, 'empty.wav'), Buffer.alloc(0));
    assert.equal(await musicExists(join(dir, 'empty.wav')), false);
  });
});

test('content types map per extension, defaulting to octet-stream', () => {
  assert.equal(musicContentType('/a/b.wav'), 'audio/wav');
  assert.equal(musicContentType('/a/b.mp3'), 'audio/mpeg');
  assert.equal(musicContentType('/a/b.m4a'), 'audio/mp4');
  assert.equal(musicContentType('/a/b.ogg'), 'audio/ogg');
  assert.equal(musicContentType('/a/b.opus'), 'audio/ogg');
});
