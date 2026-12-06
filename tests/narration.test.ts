// Scripted narration: the parts that must not break.
//
// These tests are deliberately hostile about paths and authority. A manifest is
// a file that names other files, so the interesting question is not "does a
// clip play" but "can a manifest make the server hand out something it should
// not, and can a request start audio when the deck says stop".

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync, existsSync } from 'node:fs';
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
    'pack\\..\\..\\etc\\passwd.wav',
    '..\\escape.wav',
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

test('a pack laid out as slide -> pack/file.json works end to end', async () => {
  // Mirrors the real local install: clips in narration/pack/, a JSON sidecar
  // keyed by slide index. This is the shape the README documents, so it is
  // worth pinning: if the documented layout ever stops working, the docs are
  // lies and this test says so.
  const dir = scratch();
  try {
    mkdirSync(join(dir, 'pack'), { recursive: true });
    const clips = ['s1_a.wav', 's2_b.wav'];
    for (const clip of clips) writeFileSync(join(dir, 'pack', clip), 'RIFFfake');
    writeFileSync(
      join(dir, 'narration.json'),
      JSON.stringify({
        slides: {
          0: { file: 'pack/s1_a.wav', label: 'StageMind' },
          1: { file: 'pack/s2_b.wav', label: 'The problem with slides' },
        },
      }),
    );
    const info = await narrateInfo(dir, (s) => `/api/stage/narration/${s}.audio`);
    assert.equal(info.enabled, true);
    assert.equal(Object.keys(info.slides).length, 2);
    assert.equal(info.problem, undefined, 'a complete, valid pack reports no problem');
    assert.equal(info.slides['0']?.label, 'StageMind');
    assert.deepEqual(info.slides['0']?.url, '/api/stage/narration/0.audio');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a reordered clip pack fails loudly instead of playing the wrong voice', (t) => {
  // This deck has no slide ids: every slide is addressed by its index in
  // deck.json. That makes the index->clip mapping the one thing that rots
  // silently. If someone reorders the deck and forgets the manifest, every
  // slide then plays the previous slide's narration -- the operator hears
  // plausible speech that is simply about the wrong thing, which is far worse
  // than silence.
  //
  // The pack's labels are the deck's titles, so they are comparable. This test
  // pins that they still line up, index for index.
  const deck = JSON.parse(readFileSync(resolve('client/deck.json'), 'utf8')) as {
    slides: Array<{ title?: string }>;
  };
  const titles = deck.slides.map((s) => (s.title ?? '').trim());

  // The real pack lives outside the repo (gitignored, private voice). Skip
  // honestly when it is absent rather than pretending the check ran.
  //
  // `assert.ok(true, ...)` does NOT skip: the runner counts it as a pass, so a
  // missing pack reads as "the guard ran and approved". t.skip() reports it as
  // skipped, which is the truth.
  const manifestPath = resolve(process.env['NARRATION_DIR'] ?? 'narration', 'narration.json');
  if (!existsSync(manifestPath)) {
    // Name the path that was tried. A reviewer cloning fresh gets 143 pass and
    // 1 skip, and in a one-line CI summary that is indistinguishable from the
    // eight-slide assertions having run. The log must say which state it was
    // in, and where it looked -- the pack comes from NARRATION_DIR or ./narration
    // and nothing else in the output reveals which.
    t.skip(
      `no narration pack at ${manifestPath}; index/title check did not run. ` +
        'Set NARRATION_DIR (the directory containing narration.json and pack/) to exercise it.',
    );
    return;
  }

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    slides: Record<string, { file: string; label?: string }>;
  };

  // A label is what makes this check possible at all. narratorInfo() still
  // serves a map with no labels (they are cosmetic to playback), so a
  // labels-stripped pack would sail through the loop below while looking
  // green -- the guard disarmed exactly when the deck is about to reorder.
  // Require every served slide to carry one.
  const served = Object.entries(manifest.slides);
  assert.ok(served.length > 0, 'the installed pack must describe at least one slide');
  for (const [index, entry] of served) {
    assert.ok(
      (entry.label ?? '').trim().length > 0,
      `slide ${index} has no label. The label is the only thing tying a clip to a ` +
        `deck title; without it the reorder guard cannot check anything, and the ` +
        `strip tool that removes labels would silently disable this test.`,
    );
  }

  for (const [index, entry] of served) {
    const i = Number(index);
    assert.ok(
      Number.isInteger(i) && i >= 0 && i < titles.length,
      `the manifest addresses slide ${index}, but the deck has ${titles.length} slides`,
    );
    const label = (entry.label ?? '').trim();
    assert.equal(
      label,
      titles[i],
      `slide ${i}: the clip label does not match the deck title. Reordering the deck ` +
        `without re-mapping the manifest makes this slide play the wrong narration. ` +
        `Manifest says "${label}", deck says "${titles[i]}".`,
    );
  }
});
