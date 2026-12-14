// Production loader + preflight (issue #5, slice S2) -- the security claims
// live here. These tests are deliberately hostile: a production is a set of
// files naming other files and actions, so the interesting question is not
// "does a good production load" but "does a bad one get named, precisely, and
// never silently activated".
//
// Everything is offline: the asset resolver is a plain in-memory map, so there
// is no network, no clock, no filesystem, and no flakiness.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  preflightProduction,
  resolveProductionAsset,
  REDUCER_VERBS,
} from '../server/production.ts';

/** A resolver backed by a Set of manifest-relative filenames. */
function fakeResolver(present: string[] = []) {
  const set = new Set(present);
  return { exists: (file: string) => set.has(file) };
}

/** A valid baseline production fixture (fixture A). */
function productionA(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'alpha',
    revision: 3,
    title: 'Alpha Show',
    scenes: [
      { id: 'opening', title: 'Opening', body: 'Welcome', notes: 'private: slow down here' },
      { id: 'problem', title: 'The Problem', body: 'Slides are static' },
    ],
    cues: [{ name: 'Jump to problem', action: { verb: 'goto', sceneId: 'problem' } }],
    remoteLayout: {
      buttons: [
        { label: 'Next', action: { verb: 'next' }, order: 0 },
        { label: 'Problem', action: { verb: 'goto', sceneId: 'problem' }, order: 1, group: 'nav' },
      ],
    },
    briefing: '# Briefing\nIntroduce the problem.',
    directorNotes: 'Run the demo after the problem slide.',
    media: ['media/hero.png'],
    references: [],
    ...overrides,
  };
}

/** A second, distinct valid production (fixture B). */
function productionB(): Record<string, unknown> {
  return {
    id: 'bravo',
    revision: 1,
    title: 'Bravo Show',
    scenes: [{ id: 'solo', title: 'Solo', body: 'One slide' }],
    cues: [{ name: 'Black it out', action: { verb: 'mode', mode: 'blackout' } }],
    remoteLayout: { buttons: [{ label: 'Back', action: { verb: 'previous' }, order: 0 }] },
    briefing: '',
    directorNotes: '',
    media: [],
    references: [],
  };
}

test('fixtures A and B both load cleanly, offline', async () => {
  const a = await preflightProduction(productionA(), '/productions/alpha', fakeResolver(['media/hero.png']));
  assert.equal(a.ok, true);
  assert.ok(a.production, 'a valid production yields the typed object');
  assert.equal(a.production!.id, 'alpha');
  assert.equal(a.production!.scenes.length, 2);
  assert.deepEqual(a.production!.scenes.map((s) => s.id), ['opening', 'problem']);
  assert.equal(a.production!.cues.length, 1);
  assert.equal(a.production!.remoteLayout.buttons.length, 2);

  const b = await preflightProduction(productionB(), '/productions/bravo', fakeResolver());
  assert.equal(b.ok, true);
  assert.equal(b.production!.id, 'bravo');
  assert.equal(b.production!.scenes.length, 1);
  assert.deepEqual(b.production!.cues[0]!.action, { verb: 'mode', mode: 'blackout' });
});

test('a missing media asset is a named finding, not a silent omission', async () => {
  const r = await preflightProduction(productionA(), '/productions/alpha', fakeResolver([]));
  assert.equal(r.ok, false);
  assert.equal(r.production, undefined, 'a show with a missing asset must not activate');
  assert.ok(
    r.findings.some((f) => f.code === 'asset.missing' && /hero\.png/.test(f.message)),
    'the exact missing file is named',
  );
});

test('a duplicate scene id fails the load by name', async () => {
  const r = await preflightProduction(
    productionA({ scenes: [
      { id: 'same', title: 'A', body: '' },
      { id: 'same', title: 'B', body: '' },
    ] }),
    '/productions/alpha',
    fakeResolver(['media/hero.png']),
  );
  assert.equal(r.ok, false);
  assert.ok(
    r.findings.some((f) => f.code === 'scene.duplicate_id' && /same/.test(f.message)),
    'the duplicate id is named',
  );
});

test('an unknown cue action is a named finding -- never a dead button', async () => {
  const r = await preflightProduction(
    productionA({
      cues: [
        { name: 'Ignite', action: { verb: 'play_video', file: 'x.mp4' } },
        { name: 'Rob the vault', action: { verb: 'exec', cmd: 'rm -rf /' } },
      ],
    }),
    '/productions/alpha',
    fakeResolver(['media/hero.png']),
  );
  assert.equal(r.ok, false);
  assert.equal(
    r.findings.filter((f) => f.code === 'cue.unknown_verb').length,
    2,
    'every unknown verb is reported',
  );
  assert.ok(r.findings.some((f) => /Ignite/.test(f.message)));
});

test('an archive/reference path escaping the directory is a named finding', async () => {
  // A media path that climbs out of the production directory.
  const traverse = await preflightProduction(
    productionA({ media: ['media/ok.png', '../../etc/passwd'] }),
    '/productions/alpha',
    fakeResolver(['media/ok.png']),
  );
  assert.equal(traverse.ok, false);
  assert.ok(
    traverse.findings.some((f) => f.code === 'asset.escape' && /passwd/.test(f.message)),
    'the traversal is named as an escape',
  );

  // A reference path with a Windows-style separator is refused on every host.
  const backslash = await preflightProduction(
    productionA({ references: ['..\\..\\secrets.txt'] }),
    '/productions/alpha',
    fakeResolver(['media/hero.png']),
  );
  assert.equal(backslash.ok, false);
  assert.ok(backslash.findings.some((f) => f.code === 'reference.escape'));
});

test('resolveProductionAsset confines to the directory, rejecting escapes', () => {
  assert.equal(resolveProductionAsset('/productions/alpha', 'media/hero.png'), '/productions/alpha/media/hero.png');
  assert.equal(resolveProductionAsset('/productions/alpha', '../../etc/passwd'), null);
  assert.equal(resolveProductionAsset('/productions/alpha', '/etc/passwd'), null);
  assert.equal(resolveProductionAsset('/productions/alpha', 'http://x/a'), null);
  assert.equal(resolveProductionAsset('/productions/alpha', '..\\..\\secret'), null);
});

test('a layout button with an unknown action fails closed', async () => {
  const r = await preflightProduction(
    productionA({
      remoteLayout: { buttons: [{ label: 'Launch', action: { verb: 'open_url', url: 'https://x' }, order: 0 }] },
    }),
    '/productions/alpha',
    fakeResolver(['media/hero.png']),
  );
  assert.equal(r.ok, false);
  assert.ok(r.findings.some((f) => f.code === 'button.unknown_action' && /Launch/.test(f.message)));
});

test('a callback action must point at a declared scene', async () => {
  const r = await preflightProduction(
    productionA({ cues: [{ name: 'Ghost', action: { verb: 'goto', sceneId: 'not-a-scene' } }] }),
    '/productions/alpha',
    fakeResolver(['media/hero.png']),
  );
  assert.equal(r.ok, false);
  assert.ok(r.findings.some((f) => f.code === 'cue.unknown_scene'));
});

test('the reducer verb allowlist is exactly the stage verbs a production may drive', () => {
  // The whole point of the allowlist is that it matches the reducer. Pin the
  // set so a drift between this list and server/stage.ts is a failing test.
  assert.deepEqual(
    [...REDUCER_VERBS].sort(),
    ['clear-emergency', 'continue', 'emergency-stop', 'goto', 'mode', 'mute', 'next', 'present', 'previous', 'private', 'toggle-mute', 'welcome'].sort(),
  );
  // The safety bar never allowed to be overridden by a production.
  assert.ok(REDUCER_VERBS.includes('emergency-stop'));
  assert.ok(REDUCER_VERBS.includes('clear-emergency'));
  assert.ok(REDUCER_VERBS.includes('toggle-mute'));
});

test('a manifest with no scenes, a bad id, or a bad revision is named', async () => {
  const noScenes = await preflightProduction(
    productionA({ scenes: [] }),
    '/productions/alpha',
    fakeResolver(['media/hero.png']),
  );
  assert.equal(noScenes.ok, false);
  assert.ok(noScenes.findings.some((f) => f.code === 'manifest.malformed'));

  const badId = await preflightProduction(
    productionA({ id: '../escape' }),
    '/productions/alpha',
    fakeResolver(['media/hero.png']),
  );
  assert.ok(badId.findings.some((f) => f.code === 'manifest.invalid_id'));

  const badRevision = await preflightProduction(
    productionA({ revision: 0 }),
    '/productions/alpha',
    fakeResolver(['media/hero.png']),
  );
  assert.ok(badRevision.findings.some((f) => f.code === 'manifest.invalid_revision'));
});

test('a non-object manifest is a malformed finding, not a throw', async () => {
  for (const bad of [null, 'x', [], 42, undefined]) {
    const r = await preflightProduction(bad, '/productions/alpha', fakeResolver());
    assert.equal(r.ok, false);
    assert.ok(r.findings.some((f) => f.code === 'manifest.malformed'));
  }
});
