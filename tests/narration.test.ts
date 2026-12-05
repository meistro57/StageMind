// Scripted narration: the parts that must not break.
//
// These tests are deliberately hostile about paths and authority. A manifest is
// a file that names other files, so the interesting question is not "does a
// clip play" but "can a manifest make the server hand out something it should
// not, and can a request start audio when the deck says stop".

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { loadNarration, resolveTrack, narrateInfo } from '../server/narration.ts';

function scratch(): string {
  return mkdtempSync(join(tmpdir(), 'stagemind-narration-'));
}

test('absent manifest is an empty map, not an error -- slides still work', async () => {
  const dir = scratch();
  try {
    const loaded = await loadNarration(dir);
    assert.equal(loaded.ok, false);
    if (!loaded.ok) assert.equal(loaded.reason, 'absent');

    const info = await narrateInfo(dir, (s) => `/api/stage/narration/${s}.audio`);
    assert.equal(info.enabled, false);
    assert.deepEqual(info.slides, {});
    assert.ok(info.problem, 'the director must be told why narration is unavailable');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a malformed manifest is reported, never thrown at the operator', async () => {
  const dir = scratch();
  try {
    writeFileSync(join(dir, 'narration.json'), '{ not json');
    const loaded = await loadNarration(dir);
    assert.equal(loaded.ok, false);
    if (!loaded.ok) assert.equal(loaded.reason, 'malformed');

    writeFileSync(join(dir, 'narration.json'), '{"slides": []}');
    const wrongShape = await loadNarration(dir);
    assert.equal(wrongShape.ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('path confinement: traversal, absolute paths and URLs are all refused', () => {
  const dir = '/srv/narration';
  for (const file of [
    '../secrets.wav',
    '../../etc/passwd',
    'sub/../../escape.wav',
    '/etc/passwd',
    'http://example.com/a.wav',
    'file:///etc/passwd',
    'data:audio/wav;base64,AAAA',
  ]) {
    const result = resolveTrack(dir, file);
    assert.equal(result.ok, false, `${file} must not resolve`);
  }
});

test('path confinement: an allowlisted extension inside the directory resolves', () => {
  const dir = '/srv/narration';
  const ok = resolveTrack(dir, 'slide-3.wav');
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.path, resolve(dir, 'slide-3.wav'));

  const nested = resolveTrack(dir, 'pack/slide-1.mp3');
  assert.equal(nested.ok, true, 'a subdirectory inside the pack is allowed');
});

test('path confinement: a symlink-style sibling prefix cannot escape', () => {
  // /srv/narration-evil must not be accepted as being inside /srv/narration.
  const result = resolveTrack('/srv/narration', '../narration-evil/a.wav');
  assert.equal(result.ok, false);
});

test('a non-audio extension is refused even inside the directory', () => {
  for (const file of ['notes.txt', 'deck.json', 'run.sh', 'page.html']) {
    assert.equal(resolveTrack('/srv/narration', file).ok, false, `${file} must not be servable`);
  }
});

test('manifest entries are validated per slide: bad entries are reported, good ones served', async () => {
  const dir = scratch();
  try {
    mkdirSync(join(dir, 'pack'), { recursive: true });
    writeFileSync(join(dir, 'pack', 's0.wav'), 'RIFF....WAVE');
    writeFileSync(
      join(dir, 'narration.json'),
      JSON.stringify({
        slides: {
          0: { file: 'pack/s0.wav', label: 'Opening' },
          1: { file: '../outside.wav' },
          2: { file: 'missing.wav' },
        },
      }),
    );
    const info = await narrateInfo(dir, (s) => `/api/stage/narration/${s}.audio`);
    assert.equal(info.enabled, true, 'at least one valid clip enables narration');
    assert.ok(info.slides['0'], 'the present clip is offered');
    assert.equal(info.slides['1'], undefined, 'the traversal entry is not offered');
    assert.equal(info.slides['2'], undefined, 'a listed-but-absent file is not offered');
    assert.match(info.problem ?? '', /slide 1/, 'the traversal is reported');
    assert.match(info.problem ?? '', /slide 2/, 'the missing file is reported');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a non-numeric slide key is ignored rather than guessed at', async () => {
  const dir = scratch();
  try {
    writeFileSync(join(dir, 'a.wav'), 'RIFF....WAVE');
    writeFileSync(join(dir, 'narration.json'), JSON.stringify({ slides: { intro: { file: 'a.wav' }, '0': { file: 'a.wav' } } }));
    const loaded = await loadNarration(dir);
    assert.equal(loaded.ok, true);
    if (loaded.ok) {
      assert.ok(loaded.manifest.slides['0']);
      assert.equal(loaded.manifest.slides['intro'], undefined);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
