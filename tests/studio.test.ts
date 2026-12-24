import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { settingsFromEnv } from '../server/config.ts';
import { createBus } from '../server/events.ts';
import { createStage } from '../server/stage-http.ts';
import { createProductionRuntime } from '../server/production-runtime.ts';
import { createStudioService } from '../server/studio.ts';
import type { Deck } from '../server/stage.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const demoRoot = resolve(root, 'examples/productions/curiosity-engine-studio');
const defaultDeck: Deck = { slides: [{ title: 'Default', body: 'Legacy' }] };

async function setup() {
  const base = await mkdtemp(join(tmpdir(), 'stagemind-studio-'));
  const productionsDir = join(base, 'productions');
  const studioDir = join(base, 'studio');
  await cp(demoRoot, join(productionsDir, 'curiosity-engine-studio'), { recursive: true });
  const settings = settingsFromEnv({ PORT: '3091', HOST: '127.0.0.1' } as NodeJS.ProcessEnv);
  const bus = createBus();
  const stage = createStage({ settings, bus, deck: defaultDeck });
  const runtime = createProductionRuntime({ directory: productionsDir, stage, bus, defaultDeck });
  const service = createStudioService({ productionsDir, studioDir, runtime });
  return {
    base,
    productionsDir,
    studioDir,
    stage,
    bus,
    runtime,
    service,
    close: async () => {
      bus.closeAll();
      await rm(base, { recursive: true, force: true });
    },
  };
}

test('draft autosave, recovery, undo/redo, history and revision fencing', async () => {
  const app = await setup();
  try {
    const draft = await app.service.createDraft({ title: 'Recoverable Draft' });
    assert.equal(draft.revision, 0);
    const view = await app.service.read(draft.draftId);
    assert.ok(view);
    assert.equal(view?.manifest.title, 'Recoverable Draft');
    const edited = { ...view!.manifest, title: 'Edited title', scenes: [...(view!.manifest.scenes as any[]), { id: 'extra', title: 'Extra', body: 'Extra body' }] };
    const wrong = await app.service.save(draft.draftId, edited, { expectedRevision: 99 });
    assert.equal(wrong.ok, false);
    if (!wrong.ok) assert.equal(wrong.conflict, true);
    const saved = await app.service.save(draft.draftId, edited, { expectedRevision: 0, autosave: true });
    assert.equal(saved.ok, true);
    if (!saved.ok) return;
    assert.equal(saved.view.draft.revision, 1);
    assert.equal(saved.view.manifest.title, 'Edited title');

    // Recovery: a fresh service instance reads the autosaved draft from disk.
    const fresh = createStudioService({ productionsDir: app.productionsDir, studioDir: app.studioDir, runtime: app.runtime });
    const recovered = await fresh.read(draft.draftId);
    assert.equal(recovered?.manifest.title, 'Edited title');

    const undone = await fresh.undo(draft.draftId, 1);
    assert.equal(undone.ok, true);
    if (!undone.ok) return;
    assert.equal(undone.view.manifest.title, 'Recoverable Draft');
    assert.equal(undone.view.canRedo, true);
    const redone = await fresh.redo(draft.draftId, undone.view.draft.revision);
    assert.equal(redone.ok, true);
    if (!redone.ok) return;
    assert.equal(redone.view.manifest.title, 'Edited title');
    const history = await fresh.history(draft.draftId);
    assert.ok(history.length >= 3);
    const first = history[history.length - 1]!;
    const restored = await fresh.restoreHistory(draft.draftId, first.id, redone.view.draft.revision);
    assert.equal(restored.ok, true);
    if (restored.ok) assert.equal(restored.view.manifest.title, 'Recoverable Draft');
  } finally {
    await app.close();
  }
});

test('drafts are isolated from an active production and publish never activates or moves the stage', async () => {
  const app = await setup();
  try {
    const activated = await app.runtime.activate('curiosity-engine-studio');
    assert.equal(activated.ok, true);
    const liveState = app.stage.state();
    const opened = await app.service.createFromProduction('curiosity-engine-studio');
    assert.equal(opened.ok, true);
    if (!opened.ok) return;
    const draft = opened.draft;
    const assets = await app.service.assets(draft.draftId);
    assert.equal(assets.ok, true);
    if (assets.ok) {
      assert.ok(assets.report.assets.length >= 9);
      assert.equal(assets.report.missing.length, 0);
    }
    const view = await app.service.read(draft.draftId);
    const edited = {
      ...view!.manifest,
      title: 'Studio Edited Title',
      scenes: (view!.manifest.scenes as any[]).map((scene) => scene.id === 'signal' ? { ...scene, title: 'Edited Signal' } : scene),
    };
    const saved = await app.service.save(draft.draftId, edited);
    assert.equal(saved.ok, true);
    if (!saved.ok) return;
    assert.deepEqual(app.stage.state(), liveState, 'editing a draft must never move the live stage');
    const stillInstalled = JSON.parse(await readFile(join(app.productionsDir, 'curiosity-engine-studio', 'production.json'), 'utf8'));
    assert.equal(stillInstalled.title, 'The Curiosity Engine: Studio Edition');

    const activeRefusal = await app.service.publish(draft.draftId, { expectedRevision: saved.view.draft.revision });
    assert.equal(activeRefusal.ok, false);
    if (!activeRefusal.ok) assert.ok(activeRefusal.findings.some((finding) => finding.code === 'conflict.active'));
    assert.deepEqual(app.stage.state(), liveState);

    const published = await app.service.publish(draft.draftId, { newId: 'curiosity-engine-remix', expectedRevision: saved.view.draft.revision });
    assert.equal(published.ok, true);
    if (!published.ok) return;
    assert.equal(published.installed.id, 'curiosity-engine-remix');
    assert.equal(published.installed.revision, 1);
    const installed = JSON.parse(await readFile(join(app.productionsDir, 'curiosity-engine-remix', 'production.json'), 'utf8'));
    assert.equal(installed.title, 'Studio Edited Title');
    assert.equal(installed.scenes[0].title, 'Edited Signal');
    assert.equal(await stat(join(app.productionsDir, 'curiosity-engine-remix', 'media/audio/curiosity-pulse.wav')).then(() => true), true);
    assert.deepEqual(app.stage.state(), liveState, 'publish must never activate or move the live stage');
    assert.equal(app.runtime.active()?.id, 'curiosity-engine-studio');

    // Replacing a non-active production requires confirmation and keeps a backup.
    const replacement = await app.service.publish(draft.draftId, { targetId: 'curiosity-engine-remix', expectedRevision: published.draft.revision });
    assert.equal(replacement.ok, false);
    if (!replacement.ok) assert.ok(replacement.findings.some((finding) => finding.code === 'conflict.exists'));
    const replaced = await app.service.publish(draft.draftId, { targetId: 'curiosity-engine-remix', expectedRevision: published.draft.revision, confirmReplace: true });
    assert.equal(replaced.ok, true);
    if (replaced.ok) {
      assert.equal(replaced.installed.revision, 2);
      assert.ok(replaced.backup);
    }
  } finally {
    await app.close();
  }
});

test('cartridge export sanitizes private studio AI material and round-trips import -> edit -> export -> validate -> reimport', async () => {
  const app = await setup();
  try {
    const opened = await app.service.createFromProduction('curiosity-engine-studio');
    assert.equal(opened.ok, true);
    if (!opened.ok) return;
    const saved = await app.service.save(opened.draft.draftId, {
      ...opened.draft.manifest,
      title: 'Round Trip Studio',
    });
    assert.equal(saved.ok, true);
    if (!saved.ok) return;

    const sanitized = await app.service.exportDraft(opened.draft.draftId, false);
    assert.equal(sanitized.ok, true);
    if (!sanitized.ok) return;
    const sanitizedBuffer = await readFile(sanitized.path);
    await sanitized.cleanup();
    const importedSanitized = await app.service.importCartridge(sanitizedBuffer);
    assert.equal(importedSanitized.ok, true, JSON.stringify(importedSanitized));
    if (!importedSanitized.ok) return;
    assert.equal(importedSanitized.draft.manifest.id, 'curiosity-engine-studio');
    const importedView = await app.service.read(importedSanitized.draft.draftId);
    const importedManifest = importedView!.manifest as any;
    assert.equal(importedManifest.title, 'Round Trip Studio');
    assert.equal(importedManifest.briefing, undefined);
    assert.equal(importedManifest.directorNotes, undefined);
    assert.equal(importedManifest.scenes[0].notes, undefined);
    assert.equal(importedManifest.studio.ai.presenterInstructions, '');
    assert.equal(importedManifest.studio.ai.presentationKnowledge, '');
    assert.deepEqual(importedManifest.studio.ai.allowedActions.length > 0, true);

    const full = await app.service.exportDraft(opened.draft.draftId, true);
    assert.equal(full.ok, true);
    if (!full.ok) return;
    const fullBuffer = await readFile(full.path);
    await full.cleanup();
    const reimported = await app.service.importCartridge(fullBuffer);
    assert.equal(reimported.ok, true, JSON.stringify(reimported));
    if (!reimported.ok) return;
    const roundView = await app.service.read(reimported.draft.draftId);
    const roundManifest = roundView!.manifest as any;
    assert.equal(roundManifest.title, 'Round Trip Studio');
    assert.match(roundManifest.studio.ai.presenterInstructions, /studio presenter voice/);
    assert.ok(roundManifest.scenes[0].notes.length > 0);
    const validation = await app.service.validate(reimported.draft.draftId);
    assert.equal(validation.ok, true);
    if (validation.ok) assert.equal(validation.result.ok, true, JSON.stringify(validation.result.findings));
    const rehearsalAssets = await app.service.assets(reimported.draft.draftId);
    assert.equal(rehearsalAssets.ok, true);
    if (rehearsalAssets.ok) assert.equal(rehearsalAssets.report.missing.length, 0);
  } finally {
    await app.close();
  }
});

test('asset import detects duplicates, rejects unsafe types, reports missing references and supports waveform previews', async () => {
  const app = await setup();
  try {
    const draft = await app.service.createDraft({ title: 'Asset Draft' });
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const first = await app.service.importAsset(draft.draftId, { filename: '../../My Hero Image.png', buffer: png, kindHint: 'image' });
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.equal(first.duplicate, false);
    assert.ok(first.asset.path.startsWith('media/images/'));
    assert.ok(!first.asset.path.includes('..'));
    const duplicate = await app.service.importAsset(draft.draftId, { filename: 'copy.png', buffer: png, kindHint: 'image' });
    assert.equal(duplicate.ok, true);
    if (duplicate.ok) {
      assert.equal(duplicate.duplicate, true);
      assert.equal(duplicate.duplicateOf, first.asset.path);
    }
    const bad = await app.service.importAsset(draft.draftId, { filename: 'evil.exe', buffer: Buffer.from('MZ'), kindHint: 'image' });
    assert.equal(bad.ok, false);

    const wav = await readFile(join(demoRoot, 'media/audio/curiosity-chime.wav'));
    const audio = await app.service.importAsset(draft.draftId, { filename: 'my_chime.wav', buffer: wav, kindHint: 'audio', audioKind: 'sfx', label: 'My Chime' });
    assert.equal(audio.ok, true);
    if (!audio.ok) return;
    assert.equal(audio.asset.path, 'media/audio/my_chime.wav');
    const report = await app.service.assets(draft.draftId);
    assert.equal(report.ok, true);
    if (report.ok) {
      assert.ok(report.report.assets.some((asset) => asset.path === audio.asset.path));
      assert.equal(report.report.missing.length, 0);
      const draftView = await app.service.read(draft.draftId);
      const audioBlock = (draftView!.manifest as any).audio;
      assert.ok(audioBlock.assets.some((asset: any) => asset.file === audio.asset.path && asset.kind === 'sfx'));
    }
    const waveform = await app.service.waveform(draft.draftId, audio.asset.path, 16);
    assert.equal(waveform.ok, true);
    if (waveform.ok) {
      assert.equal(waveform.waveform.peaks.length, 16);
      assert.equal(waveform.waveform.source, 'wav-pcm16');
    }
    const traversal = await app.service.readAsset(draft.draftId, '../production.json');
    assert.equal(traversal.ok, false);

    // Create a missing reference by saving a manifest that declares an absent file.
    const view = await app.service.read(draft.draftId);
    const withMissing = { ...view!.manifest, media: [...((view!.manifest as any).media ?? []), 'media/images/absent.png'] };
    const saved = await app.service.save(draft.draftId, withMissing);
    assert.equal(saved.ok, true);
    const missingReport = await app.service.assets(draft.draftId);
    assert.equal(missingReport.ok, true);
    if (missingReport.ok) {
      assert.ok(missingReport.report.missing.some((entry) => entry.path === 'media/images/absent.png'));
    }
    const validation = await app.service.validate(draft.draftId);
    assert.equal(validation.ok, true);
    if (validation.ok) {
      assert.equal(validation.result.ok, false);
      assert.ok(validation.result.studioFindings.some((finding) => finding.code === 'asset.missing'));
    }
  } finally {
    await app.close();
  }
});

test('duplicate cartridge as a new draft keeps the original isolated and AI simulation is offline', async () => {
  const app = await setup();
  try {
    const opened = await app.service.createFromProduction('curiosity-engine-studio');
    assert.equal(opened.ok, true);
    if (!opened.ok) return;
    const duplicate = await app.service.duplicateDraft(opened.draft.draftId, { newId: 'curiosity-engine-clone', title: 'Clone Show' });
    assert.equal(duplicate.ok, true);
    if (!duplicate.ok) return;
    assert.notEqual(duplicate.draft.draftId, opened.draft.draftId);
    assert.equal(duplicate.draft.manifest.id, 'curiosity-engine-clone');
    assert.equal(duplicate.draft.manifest.title, 'Clone Show');
    assert.equal(duplicate.draft.manifest.revision, 1);
    const cloneAssets = await app.service.assets(duplicate.draft.draftId);
    assert.equal(cloneAssets.ok, true);
    if (cloneAssets.ok) assert.equal(cloneAssets.report.assets.length, 9);

    const simulated = await app.service.simulateAi(duplicate.draft.draftId, { prompt: 'go to next scene', sceneId: 'signal' });
    assert.equal(simulated.ok, true);
    if (simulated.ok) {
      assert.equal(simulated.result.network, false);
      assert.equal(simulated.result.paid, false);
      assert.equal(simulated.result.accepted, true);
      assert.equal(simulated.result.proposedAction, 'next');
    }
    const refused = await app.service.simulateAi(duplicate.draft.draftId, { action: 'emergency-stop' });
    assert.equal(refused.ok, true);
    if (refused.ok) assert.equal(refused.result.accepted, false);
  } finally {
    await app.close();
  }
});
