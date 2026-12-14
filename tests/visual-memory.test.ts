import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createFileVisualMemoryStore,
  createVisualMemoryService,
  describeDrawing,
  deriveRelationships,
  extractRememberTitle,
  extractRestoreQuery,
  isVisualMemoryRestoreCommand,
  visualMemoryEnabledFromEnv,
  type VisualMemoryService,
} from '../server/visual-memory.ts';
import { createSimulatorProvider } from '../server/conversation-simulator.ts';
import { CanvasStudioController } from '../scripts/canvas-studio.ts';
import type { VisualDocument } from '../server/visual.ts';

const scope = { productionId: 'prod-memory', productionRevision: 1, activationEpoch: 2, sessionGeneration: 3 };

function doc(elements: any[]): VisualDocument {
  return {
    version: 1,
    id: 'live-sketch',
    width: 1280,
    components: [{
      id: 'live',
      kind: 'sketch',
      title: 'Live sketch',
      illustrative: true,
      width: 1280,
      height: 400,
      elements,
    }],
  };
}

const baseDoc = doc([
  { id: 'idea', kind: 'rect', x: 40, y: 120, w: 160, h: 80, fill: 'accent' },
  { id: 'idea-label', kind: 'text', x: 120, y: 166, text: 'Idea', size: 20, align: 'middle' },
  { id: 'action', kind: 'rect', x: 360, y: 120, w: 180, h: 80, fill: 'ok' },
  { id: 'action-label', kind: 'text', x: 450, y: 166, text: 'Action', size: 20, align: 'middle' },
  { id: 'feedback', kind: 'circle', cx: 760, cy: 160, r: 60, fill: 'amber' },
  { id: 'feedback-label', kind: 'text', x: 760, y: 166, text: 'Feedback', size: 18, align: 'middle' },
  { id: 'link-1', kind: 'line', x1: 200, y1: 160, x2: 360, y2: 160, color: 'ink' },
  { id: 'link-2', kind: 'line', x1: 540, y1: 160, x2: 700, y2: 160, color: 'ink' },
  { id: 'link-3', kind: 'line', x1: 760, y1: 100, x2: 120, y2: 120, color: 'accent' },
]);

const step1Doc = doc([
  { id: 'idea', kind: 'rect', x: 40, y: 120, w: 160, h: 80, fill: 'accent' },
  { id: 'idea-label', kind: 'text', x: 120, y: 166, text: 'Idea', size: 20, align: 'middle' },
  { id: 'action', kind: 'rect', x: 360, y: 120, w: 180, h: 80, fill: 'ok' },
  { id: 'action-label', kind: 'text', x: 450, y: 166, text: 'Action', size: 20, align: 'middle' },
  { id: 'feedback', kind: 'circle', cx: 760, cy: 160, r: 60, fill: 'amber' },
  { id: 'feedback-label', kind: 'text', x: 760, y: 166, text: 'Feedback loop', size: 18, align: 'middle' },
  { id: 'observer', kind: 'circle', cx: 1000, cy: 160, r: 50, fill: 'ok' },
  { id: 'observer-label', kind: 'text', x: 1000, y: 166, text: 'Observer', size: 16, align: 'middle' },
  { id: 'link-1', kind: 'line', x1: 200, y1: 160, x2: 360, y2: 160, color: 'ink' },
  { id: 'link-2', kind: 'line', x1: 540, y1: 160, x2: 700, y2: 160, color: 'ink' },
  { id: 'link-3', kind: 'line', x1: 760, y1: 100, x2: 120, y2: 120, color: 'accent' },
  { id: 'link-observer', kind: 'line', x1: 820, y1: 160, x2: 950, y2: 160, color: 'ok' },
]);

async function tempService(enabled = true, now?: () => number): Promise<{ service: VisualMemoryService; dir: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'stagemind-vm-'));
  const service = createVisualMemoryService({
    enabled,
    store: createFileVisualMemoryStore({ dir, ...(now ? { now } : {}) }),
    ...(now ? { now } : {}),
  });
  return { service, dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

test('visual memory captures drawing identity, schema-validated snapshot, identities, intent, relationships and history', async () => {
  let clock = 1000;
  const { service, dir, cleanup } = await tempService(true, () => (clock += 100));
  try {
    const relationships = deriveRelationships(baseDoc);
    assert.ok(relationships.some((entry) => entry.kind === 'connects' && entry.from === 'idea' && entry.to === 'action'));
    const description = describeDrawing(baseDoc, 'Idea becomes reality through action and feedback');
    assert.match(description, /Idea/);
    assert.match(description, /intent: Idea becomes reality/);

    const saved = await service.save({
      scope,
      approvedRevision: 2,
      document: baseDoc,
      intent: 'Idea becomes reality through action and feedback',
      title: 'Feedback loop',
      tags: ['feedback', 'loop'],
      conversationReferences: [{ messageId: 'msg-1', role: 'user', excerpt: 'Draw the feedback loop', turnId: 'turn-1', requestId: 'patch-1' }],
      correctionHistory: [{ action: 'correction accepted', ok: true, summary: 'Adjusted label', approvedRevision: 1, pendingRevision: 2 }],
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.drawing?.title, 'Feedback loop');
    assert.deepEqual(saved.drawing?.tags, ['feedback', 'loop']);
    assert.equal(saved.drawing?.productionId, scope.productionId);
    assert.equal(saved.drawing?.productionRevision, scope.productionRevision);
    assert.ok(saved.version?.id.startsWith('vv-'));
    assert.equal(saved.version?.version, 1);
    assert.equal(saved.version?.approvedRevision, 2);
    assert.equal(saved.version?.elementIdentities.some((entry) => entry.id === 'idea' && entry.text === undefined), true);
    assert.equal(saved.version?.elementIdentities.some((entry) => entry.id === 'idea-label' && entry.text === 'Idea'), true);
    assert.match(saved.version?.semanticDescription ?? '', /Feedback/);
    assert.ok((saved.version?.relationships.length ?? 0) >= 3);
    assert.equal(saved.version?.conversationReferences[0]?.turnId, 'turn-1');
    assert.equal(saved.version?.correctionHistory[0]?.summary, 'Adjusted label');

    const invalid = await service.save({
      scope,
      approvedRevision: 3,
      document: { ...baseDoc, components: [{ ...baseDoc.components[0], kind: 'unknown' }] } as unknown as VisualDocument,
    });
    assert.equal(invalid.ok, false);
    assert.equal(invalid.code, 'memory.invalid_document');
    assert.ok(invalid.findings && invalid.findings.length > 0);
  } finally {
    await cleanup();
  }
});

test('visual memory persists across Studio restarts, tracks revisions, compares versions and isolates productions', async () => {
  let clock = 5000;
  const dir = await mkdtemp(join(tmpdir(), 'stagemind-vm-'));
  try {
    const now = () => (clock += 1000);
    const first = createVisualMemoryService({ enabled: true, store: createFileVisualMemoryStore({ dir, now }), now });
    const saved = await first.save({ scope, approvedRevision: 2, document: baseDoc, intent: 'first', title: 'Flow' });
    assert.equal(saved.ok, true);

    const restarted = createVisualMemoryService({ enabled: true, store: createFileVisualMemoryStore({ dir, now }), now });
    const listed = await restarted.list({ productionId: scope.productionId, productionRevision: scope.productionRevision });
    assert.equal(listed.drawings.length, 1);
    assert.equal(listed.drawings[0]?.title, 'Flow');
    assert.equal(listed.drawings[0]?.latest.document.id, 'live-sketch');
    assert.equal(listed.activeDrawingId, saved.drawing!.id);

    const second = await restarted.save({ scope, approvedRevision: 3, document: step1Doc, intent: 'added observer', title: 'Flow' });
    assert.equal(second.ok, true);
    assert.equal(second.unchanged, undefined);
    assert.equal(second.drawing?.id, saved.drawing?.id, 'continuing the active drawing keeps the same drawing identity');
    assert.equal(second.version?.version, 2);
    assert.equal(second.version?.parentVersionId, saved.version?.id);

    const compared = await restarted.compare({
      productionId: scope.productionId,
      productionRevision: scope.productionRevision,
      currentDocument: step1Doc,
      currentApprovedRevision: 3,
      currentIntent: 'added observer',
    });
    assert.equal(compared.ok, true);
    assert.ok(compared.diff?.added.includes('observer'));
    assert.ok(compared.diff?.changed.some((entry) => entry.id === 'feedback-label' && entry.fields.includes('text')));

    const comparedLive = await restarted.compare({
      productionId: scope.productionId,
      productionRevision: scope.productionRevision,
      currentDocument: step1Doc,
      currentApprovedRevision: 4,
      currentIntent: 'added observer',
    });
    assert.equal(comparedLive.ok, true);

    const otherScope = await restarted.list({ productionId: 'prod-other', productionRevision: 1 });
    assert.equal(otherScope.drawings.length, 0);
    const otherRevision = await restarted.list({ productionId: scope.productionId, productionRevision: 9 });
    assert.equal(otherRevision.drawings.length, 0);
    const staleRestore = await restarted.restore({
      productionId: scope.productionId,
      productionRevision: 9,
      recordId: saved.version!.id,
    });
    assert.equal(staleRestore.ok, false);
    assert.equal(staleRestore.code, 'memory.stale_scope');
    const crossProduction = await restarted.restore({
      productionId: 'prod-other',
      productionRevision: 1,
      recordId: saved.version!.id,
    });
    assert.equal(crossProduction.ok, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('visual memory allows duplicate drawing names as distinct identities and searches titles, tags and labels', async () => {
  const { service, cleanup } = await tempService();
  try {
    const one = await service.save({ scope, approvedRevision: 1, document: baseDoc, title: 'Same name', newDrawing: true });
    const two = await service.save({ scope, approvedRevision: 2, document: step1Doc, title: 'Same name', newDrawing: true });
    assert.equal(one.ok, true);
    assert.equal(two.ok, true);
    assert.notEqual(one.drawing?.id, two.drawing?.id);
    const list = await service.list({ productionId: scope.productionId, productionRevision: scope.productionRevision });
    assert.equal(list.drawings.length, 2);
    assert.deepEqual(list.drawings.map((entry) => entry.title), ['Same name', 'Same name']);
    const searched = await service.list({ productionId: scope.productionId, productionRevision: scope.productionRevision, search: 'Observer' });
    assert.equal(searched.drawings.length, 1);
    assert.equal(searched.drawings[0]?.drawingId, two.drawing?.id);
    const restoredOne = await service.restore({ productionId: scope.productionId, productionRevision: scope.productionRevision, recordId: one.version!.id });
    const restoredTwo = await service.restore({ productionId: scope.productionId, productionRevision: scope.productionRevision, recordId: two.version!.id });
    assert.equal(restoredOne.ok, true);
    assert.equal(restoredTwo.ok, true);
    assert.equal(restoredOne.target?.recordId, one.version?.id);
    assert.equal(restoredTwo.target?.recordId, two.version?.id);
    assert.equal(restoredTwo.target?.document.components[0]!.kind, 'sketch');
  } finally {
    await cleanup();
  }
});

test('visual memory handles invalid and corrupted snapshots, explicit deletion, stale references and disabled retention', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stagemind-vm-'));
  try {
    let service = createVisualMemoryService({ enabled: true, store: createFileVisualMemoryStore({ dir }) });
    const saved = await service.save({ scope, approvedRevision: 1, document: baseDoc, title: 'Tamper target' });
    assert.equal(saved.ok, true);
    const files = (await readdir(dir)).filter((name) => name.endsWith('.json'));
    assert.equal(files.length, 1);
    const filePath = join(dir, files[0]!);
    const stored = JSON.parse(await readFile(filePath, 'utf8'));
    stored.drawings[0].versions[0].document = { version: 1, id: 'live-sketch', width: 1280, components: [{ id: 'bad', kind: 'unknown', title: 'Bad', illustrative: true }] };
    await writeFile(filePath, JSON.stringify(stored), 'utf8');
    service = createVisualMemoryService({ enabled: true, store: createFileVisualMemoryStore({ dir }) });
    const invalidList = await service.list({ productionId: scope.productionId, productionRevision: scope.productionRevision });
    assert.equal(invalidList.drawings.length, 0);
    const invalidRestore = await service.restore({ productionId: scope.productionId, productionRevision: scope.productionRevision, recordId: saved.version!.id });
    assert.equal(invalidRestore.ok, false);
    assert.equal(invalidRestore.code, 'memory.invalid_document');

    await writeFile(filePath, '{not valid json', 'utf8');
    const corruptList = await service.list({ productionId: scope.productionId, productionRevision: scope.productionRevision });
    assert.equal(corruptList.drawings.length, 0);
    assert.ok(corruptList.problems.some((problem) => problem.includes('quarantined')));
    const afterCorrupt = await readdir(dir);
    assert.ok(afterCorrupt.some((name) => name.includes('.corrupt-')));

    const fresh = await service.save({ scope, approvedRevision: 1, document: baseDoc, title: 'Delete me' });
    assert.equal(fresh.ok, true);
    const missingRestore = await service.restore({ productionId: scope.productionId, productionRevision: scope.productionRevision, recordId: 'vv-missing' });
    assert.equal(missingRestore.code, 'memory.not_found');
    const deleteVersion = await service.deleteVersion({ productionId: scope.productionId, productionRevision: scope.productionRevision, drawingId: fresh.drawing!.id, recordId: fresh.version!.id });
    assert.equal(deleteVersion.ok, true);
    assert.equal(deleteVersion.deleted, true);
    const afterDelete = await service.list({ productionId: scope.productionId, productionRevision: scope.productionRevision });
    assert.equal(afterDelete.drawings.length, 0);

    const disabled = await tempService(false);
    try {
      const disabledSave = await disabled.service.save({ scope, approvedRevision: 1, document: baseDoc, title: 'Should not save' });
      assert.equal(disabledSave.ok, false);
      assert.equal(disabledSave.code, 'memory.disabled');
      const disabledList = await disabled.service.list({ productionId: scope.productionId, productionRevision: scope.productionRevision });
      assert.equal(disabledList.enabled, false);
      assert.equal(disabledList.drawings.length, 0);
      const disabledRestore = await disabled.service.restore({ productionId: scope.productionId, productionRevision: scope.productionRevision, recordId: fresh.version!.id });
      assert.equal(disabledRestore.code, 'memory.disabled');
      const entries = await readdir(disabled.dir);
      assert.equal(entries.length, 0, 'retention disabled writes nothing');
    } finally {
      await disabled.cleanup();
    }
    assert.equal(visualMemoryEnabledFromEnv({ VISUAL_MEMORY_ENABLED: '1' }), true);
    assert.equal(visualMemoryEnabledFromEnv({}), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('command parsing recognises remember, restore and canvas-undo phrases without conflict', () => {
  assert.deepEqual(extractRememberTitle('Remember this as the feedback loop.'), { title: 'the feedback loop', tags: ['feedback', 'loop'] });
  assert.equal(extractRememberTitle('Save this drawing.'), null);
  assert.equal(extractRestoreQuery('Bring back the diagram from earlier.'), undefined);
  assert.equal(extractRestoreQuery('Bring back the feedback loop drawing.'), 'feedback loop');
  assert.equal(isVisualMemoryRestoreCommand('Bring back the diagram from earlier.'), true);
  assert.equal(isVisualMemoryRestoreCommand('Restore an earlier drawing into pending preview.'), true);
  assert.equal(isVisualMemoryRestoreCommand('Restore the previous drawing.'), false);
});

test('studio visual memory restores into pending preview only, supports memory chat commands and continues a restored drawing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stagemind-vm-studio-'));
  try {
    const controller = new CanvasStudioController({
      providers: [createSimulatorProvider()],
      defaultProviderId: 'simulator',
      visualMemory: { enabled: true, dir },
    });
    controller.loadBuiltIn('01-basic-shapes');
    assert.equal(controller.stepForward().ok, true);
    assert.equal(controller.stepForward().ok, true);
    assert.equal(controller.state().snapshot.approvedRevision, 1);

    const saved = await controller.saveVisualMemory({ title: 'Feedback loop', tags: 'idea, action' });
    assert.equal(saved.ok, true);
    assert.equal(saved.memory.drawings.length, 1);
    const drawingId = saved.drawingId!;

    const secondSave = await controller.saveVisualMemory({ title: 'Feedback loop', newDrawing: true });
    assert.equal(secondSave.ok, true);
    assert.notEqual(secondSave.drawingId, drawingId);

    const noPrevious = await controller.compareVisualMemory({});
    assert.equal(noPrevious.ok, false);
    assert.equal(noPrevious.code, 'memory.no_previous');

    const restore = await controller.restoreVisualMemory({ recordId: saved.recordId });
    assert.equal(restore.ok, true);
    assert.equal(restore.state.snapshot.approvedRevision, 1, 'restore never overwrites the approved drawing');
    assert.equal(restore.state.snapshot.pendingRevision, 2);
    assert.ok(restore.state.documents.pending);
    assert.equal(JSON.stringify(restore.state.documents.approved), JSON.stringify(restore.state.documents.pending));

    const blockedPending = await controller.restoreVisualMemory({ drawingId });
    assert.equal(blockedPending.ok, false);
    assert.equal(blockedPending.code, 'pending.exists');

    // Continue editing the restored pending drawing through the normal chat path.
    const edit = await controller.chat({ message: 'Add a circle.' });
    assert.equal(edit.ok, true);
    const afterEdit = controller.state();
    assert.equal(afterEdit.snapshot.approvedRevision, 1, 'editing pending does not publish');
    assert.equal(afterEdit.snapshot.pendingRevision, 3);
    const pendingDoc = afterEdit.documents.pending;
    assert.ok(pendingDoc?.components[0]?.kind === 'sketch' && pendingDoc.components[0].elements.some((element) => element.kind === 'circle' && element.id !== 'dot'));

    const approve = controller.performInteractive({ kind: 'director', action: 'approve', revision: 3 });
    assert.equal(approve.actual.ok, true);
    assert.equal(controller.state().snapshot.approvedRevision, 3);
    const continuedSave = await controller.saveVisualMemory({});
    assert.equal(continuedSave.ok, true);
    assert.equal(continuedSave.drawingId, saved.drawingId, 'continuing a restored drawing keeps its drawing identity');
    assert.equal(continuedSave.version, 2);

    const chatSave = await controller.chat({ message: 'Save this drawing.' });
    assert.equal(chatSave.ok, true);
    assert.match(chatSave.reply, /(Saved this drawing|already saved)/);
    const remember = await controller.chat({ message: 'Remember this as the feedback loop.' });
    assert.equal(remember.ok, true);
    assert.match(remember.reply, /Remembered this drawing as "the feedback loop"/);
    const compare = await controller.chat({ message: 'Compare this drawing with the previous version.' });
    assert.equal(compare.ok, true);
    assert.match(compare.reply, /Compare:/);
    const bringBack = await controller.chat({ message: 'Bring back the diagram from earlier.' });
    assert.equal(bringBack.ok, true);
    assert.match(bringBack.reply, /Restored .* into pending preview/);
    const continueCommand = await controller.chat({ message: 'Continue editing a restored drawing.' });
    assert.equal(continueCommand.ok, true);
    assert.match(continueCommand.reply, /Continuing/);

    const restarted = new CanvasStudioController({
      providers: [createSimulatorProvider()],
      defaultProviderId: 'simulator',
      visualMemory: { enabled: true, dir },
    });
    restarted.loadBuiltIn('01-basic-shapes');
    const view = await restarted.visualMemoryView();
    assert.equal(view.drawings.length, 2);
    assert.equal(restarted.state().snapshot.approvedRevision, 0, 'saved memory never auto-restores private drafts or approved drawings');
    assert.equal(restarted.state().snapshot.pendingRevision, null);

    const deleted = await restarted.deleteVisualMemory({ drawingId: saved.drawingId });
    assert.equal(deleted.ok, true);
    assert.equal(deleted.memory.drawings.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
