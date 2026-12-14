import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { settingsFromEnv } from '../server/config.ts';
import { createBus } from '../server/events.ts';
import { createStage } from '../server/stage-http.ts';
import { createProductionRuntime } from '../server/production-runtime.ts';
import { createRehearsalService } from '../server/rehearsal.ts';
import { createLiveCanvas } from '../server/live-visual.ts';
import { createCartridgeService } from '../server/cartridge.ts';
import type { Deck } from '../server/stage.ts';

const defaultDeck: Deck = { slides: [{ title: 'Default', body: 'Legacy' }] };

function manifest(id = 'alpha', revision = 1, scenes?: unknown[]) {
  return {
    id,
    revision,
    title: `${id} show`,
    scenes: scenes ?? [
      {
        id: 'opening', title: 'Opening', body: 'Opening body', notes: 'private note',
        narration: { script: 'old narration', audio: 'media/narration/opening.wav', audioState: 'current' },
      },
      { id: 'problem', title: 'Problem', body: 'Problem body' },
    ],
    cues: [{ name: 'Problem', action: { verb: 'goto', sceneId: 'problem' } }],
    remoteLayout: { buttons: [{ label: 'Problem', action: { verb: 'goto', sceneId: 'problem' }, order: 0 }] },
    briefing: 'old briefing',
    directorNotes: 'private director notes',
    media: ['media/hero.png', 'media/narration/opening.wav'],
    references: [],
    visuals: [
      { version: 1, id: 'chart', width: 1280, components: [{ kind: 'counter', id: 'c', title: 'C', illustrative: true, source: 'x', value: 1 }] },
    ],
  };
}

async function makeSource(root: string, id = 'alpha', revision = 1, scenes?: unknown[]) {
  const dir = join(root, id);
  await mkdir(join(dir, 'media', 'narration'), { recursive: true });
  await writeFile(join(dir, 'production.json'), JSON.stringify(manifest(id, revision, scenes), null, 2), 'utf8');
  await writeFile(join(dir, 'media', 'hero.png'), 'PNG', 'utf8');
  await writeFile(join(dir, 'media', 'narration', 'opening.wav'), 'OLD-AUDIO', 'utf8');
}

function makeHarness(productionsDir: string, draftDir: string) {
  const settings = settingsFromEnv({ PORT: '3044', HOST: '127.0.0.1' } as NodeJS.ProcessEnv);
  const bus = createBus();
  const stage = createStage({ settings, bus, deck: defaultDeck });
  const runtime = createProductionRuntime({ directory: productionsDir, stage, bus, defaultDeck });
  const liveCanvas = createLiveCanvas({
    initialScope: { productionId: 'alpha', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 },
  });
  liveCanvas.setAuthoring(true);
  const service = createRehearsalService({ productionsDir, dir: draftDir, runtime, liveCanvas });
  return { settings, bus, stage, runtime, liveCanvas, service, settingsValue: settings };
}

const safety = { stopped: false, muted: false, mode: 'discuss' };
const rectPatch = (id = 'box') => ({
  productionId: 'alpha',
  productionRevision: 1,
  activationEpoch: 1,
  sessionGeneration: 1,
  baseRevision: 0,
  requestId: `req-${id}`,
  ops: [{ op: 'add' as const, element: { id, kind: 'rect' as const, x: 20, y: 20, w: 100, h: 60, fill: 'accent' as const } }],
});

test('rehearsal drafts persist across service restart and isolate productions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stagemind-rehearsal-'));
  const drafts = await mkdtemp(join(tmpdir(), 'stagemind-rehearsal-drafts-'));
  try {
    await makeSource(root, 'alpha');
    await makeSource(root, 'bravo');
    const first = makeHarness(root, drafts);
    const started = await first.service.start('alpha');
    const noted = await first.service.addNote({
      productionId: 'alpha', productionRevision: 1, expectedRevision: started.draft.revision,
      sceneId: 'opening', text: 'Open more slowly',
    });
    assert.equal(noted.notes.length, 1);
    await first.service.start('bravo');
    const bravoDraft = await first.service.read('bravo', 1);
    assert.equal(bravoDraft?.notes.length, 0, 'productions do not share a draft');

    const restarted = makeHarness(root, drafts);
    const recovered = await restarted.service.read('alpha', 1);
    assert.equal(recovered?.notes[0]?.text, 'Open more slowly');
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(drafts, { recursive: true, force: true });
  }
});

test('accepted-only edits reassemble a new revision without activating or moving the live show', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stagemind-rehearsal-'));
  const drafts = await mkdtemp(join(tmpdir(), 'stagemind-rehearsal-drafts-'));
  try {
    await makeSource(root, 'alpha');
    const h = makeHarness(root, drafts);
    const beforeState = h.stage.state();
    const { draft } = await h.service.start('alpha');
    const title = await h.service.addCorrection({
      productionId: 'alpha', productionRevision: 1, expectedRevision: draft.revision,
      kind: 'scene-title', sceneId: 'opening', value: 'A better opening',
    });
    const titleCorrection = title.corrections[0]!;
    const body = await h.service.addCorrection({
      productionId: 'alpha', productionRevision: 1, expectedRevision: title.revision,
      kind: 'scene-body', sceneId: 'opening', value: 'Do not apply this',
    });
    const bodyCorrection = body.corrections[1]!;
    const accepted = await h.service.setStatus({
      productionId: 'alpha', productionRevision: 1, expectedRevision: body.revision,
      id: titleCorrection.id, status: 'accepted',
    });
    const rejected = await h.service.setStatus({
      productionId: 'alpha', productionRevision: 1, expectedRevision: accepted.revision,
      id: bodyCorrection.id, status: 'rejected',
    });
    const preview = await h.service.preview(rejected);
    assert.equal(preview.ok, true);
    assert.equal(preview.changes.length, 1, 'only accepted edits enter the diff');
    assert.equal(preview.target.id, 'alpha');
    assert.equal(preview.target.revision, 2);
    assert.equal(preview.target.activeSource, false);

    const committed = await h.service.commit(rejected, { expectedRevision: rejected.revision, confirmReplace: true });
    assert.equal(committed.ok, true);
    if (!committed.ok) return;
    assert.equal(committed.installed.revision, 2);
    assert.ok(committed.backup);
    assert.equal((await stat(committed.backup!)).isDirectory(), true);
    const installed = JSON.parse(await readFile(join(root, 'alpha', 'production.json'), 'utf8'));
    assert.equal(installed.revision, 2);
    assert.equal(installed.scenes[0].title, 'A better opening');
    assert.equal(installed.scenes[0].body, 'Opening body');
    assert.deepEqual(h.stage.state(), beforeState, 'rehearsal must not move the live show');
    assert.equal(h.runtime.active(), null, 'reassemble must not activate');
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(drafts, { recursive: true, force: true });
  }
});

test('stale draft/source revisions and an active source are fenced safely', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stagemind-rehearsal-'));
  const drafts = await mkdtemp(join(tmpdir(), 'stagemind-rehearsal-drafts-'));
  try {
    await makeSource(root, 'alpha');
    const h = makeHarness(root, drafts);
    const { draft } = await h.service.start('alpha');
    await assert.rejects(
      h.service.addNote({ productionId: 'alpha', productionRevision: 1, expectedRevision: 99, text: 'stale' }),
      /revision/i,
    );
    await h.runtime.activate('alpha');
    const active = await h.service.read('alpha', 1);
    const preview = await h.service.preview(active!);
    assert.equal(preview.target.activeSource, true);
    assert.equal(preview.target.requiresNewId, true);
    const refused = await h.service.commit(active!, { expectedRevision: active!.revision });
    assert.equal(refused.ok, false);
    if (!refused.ok) assert.equal(refused.findings[0]!.code, 'source.active');
    const clone = await h.service.commit(active!, { expectedRevision: active!.revision, newId: 'alpha-rehearsed' });
    assert.equal(clone.ok, true);
    const source = JSON.parse(await readFile(join(root, 'alpha', 'production.json'), 'utf8'));
    assert.equal(source.revision, 1, 'the active source production is unchanged');
    assert.equal((await stat(join(root, 'alpha-rehearsed', 'production.json'))).isFile(), true);
    assert.equal(h.runtime.active()?.id, 'alpha', 'the new revision is not activated');
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(drafts, { recursive: true, force: true });
  }
});

test('voice suggestions require consent and remain proposed until reviewed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stagemind-rehearsal-'));
  const drafts = await mkdtemp(join(tmpdir(), 'stagemind-rehearsal-drafts-'));
  try {
    await makeSource(root, 'alpha');
    const h = makeHarness(root, drafts);
    const { draft } = await h.service.start('alpha');
    await assert.rejects(
      h.service.addVoiceSuggestion({ productionId: 'alpha', productionRevision: 1, expectedRevision: draft.revision, consent: false, text: 'say this' }),
      /consent/i,
    );
    const suggested = await h.service.addVoiceSuggestion({
      productionId: 'alpha', productionRevision: 1, expectedRevision: draft.revision, consent: true, sceneId: 'opening', text: 'say this', kind: 'narration-script',
    });
    assert.equal(suggested.corrections[0]!.status, 'proposed');
    assert.equal(suggested.corrections[0]!.provenance.source, 'voice');
    const preview = await h.service.preview(suggested);
    assert.equal(preview.changes.length, 0, 'proposed suggestions are not applied');
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(drafts, { recursive: true, force: true });
  }
});

test('narration script, audio replacement and live canvas snapshots reassemble with validation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stagemind-rehearsal-'));
  const drafts = await mkdtemp(join(tmpdir(), 'stagemind-rehearsal-drafts-'));
  try {
    await makeSource(root, 'alpha');
    const h = makeHarness(root, drafts);
    h.liveCanvas.applyPatch(rectPatch('live-box'), safety);
    h.liveCanvas.approve(1, safety);
    let { draft } = await h.service.start('alpha');
    const visual = await h.service.addVisual({ productionId: 'alpha', productionRevision: 1, expectedRevision: draft.revision, sceneId: 'opening', visualId: 'rehearsal-chart' });
    draft = visual;
    const visualCorrection = await h.service.addCorrection({
      productionId: 'alpha', productionRevision: 1, expectedRevision: draft.revision, kind: 'visual', sceneId: 'opening', visualId: visual.visuals[0]!.id,
    });
    draft = visualCorrection;
    const acceptedVisual = await h.service.setStatus({ productionId: 'alpha', productionRevision: 1, expectedRevision: draft.revision, id: visualCorrection.corrections.at(-1)!.id, status: 'accepted' });
    draft = acceptedVisual;
    const script = await h.service.addCorrection({
      productionId: 'alpha', productionRevision: 1, expectedRevision: draft.revision, kind: 'narration-script', sceneId: 'opening', value: 'new narration script',
    });
    draft = script;
    draft = await h.service.setStatus({ productionId: 'alpha', productionRevision: 1, expectedRevision: draft.revision, id: script.corrections.at(-1)!.id, status: 'accepted' });
    const stalePreview = await h.service.preview(draft);
    assert.equal(stalePreview.ok, true);
    assert.ok(stalePreview.narrationFlags.some((flag) => flag.sceneId === 'opening' && flag.state === 'stale'), 'script edit flags existing audio stale');

    const asset = await h.service.addAsset({
      productionId: 'alpha', productionRevision: 1, expectedRevision: draft.revision,
      filename: 'opening.wav', contentType: 'audio/wav', buffer: Buffer.from('NEW-AUDIO'),
    });
    draft = asset.draft;
    const audioCorrection = await h.service.addCorrection({
      productionId: 'alpha', productionRevision: 1, expectedRevision: draft.revision, kind: 'narration-audio', sceneId: 'opening', assetId: asset.asset.id,
    });
    draft = audioCorrection;
    draft = await h.service.setStatus({ productionId: 'alpha', productionRevision: 1, expectedRevision: draft.revision, id: audioCorrection.corrections.at(-1)!.id, status: 'accepted' });
    const preview = await h.service.preview(draft);
    assert.equal(preview.ok, true);
    assert.ok(preview.narrationFlags.some((flag) => flag.sceneId === 'opening' && flag.state === 'current'));
    const committed = await h.service.commit(draft, { expectedRevision: draft.revision, confirmReplace: true });
    assert.equal(committed.ok, true);
    if (!committed.ok) return;
    const installed = JSON.parse(await readFile(join(root, 'alpha', 'production.json'), 'utf8'));
    assert.equal(installed.scenes[0].narration.script, 'new narration script');
    assert.equal(installed.scenes[0].narration.audioState, 'current');
    assert.equal(await readFile(join(root, 'alpha', installed.scenes[0].narration.audio), 'utf8'), 'NEW-AUDIO');
    assert.ok(installed.visuals.some((entry: { id: string }) => entry.id === 'rehearsal-chart'));
    assert.equal(installed.scenes[0].visual, 'rehearsal-chart');
    const exported = await createCartridgeService({ productionsDir: root, runtime: h.runtime }).exportProduction('alpha', true);
    assert.equal(exported.ok, true);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(drafts, { recursive: true, force: true });
  }
});
