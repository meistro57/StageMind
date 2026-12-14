import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveCanvas } from '../server/live-visual.ts';
import { executeShowTool, createShowToolRegistry, SHOW_TOOL_NAMES, type ShowToolDeps } from '../server/show-tools.ts';
import { inspectDrawing } from '../server/drawing-inspection.ts';
import { initialStage, audienceView, type Deck, type StageState } from '../server/stage.ts';
import { validateVisual } from '../server/visual.ts';

const deck: Deck = {
  slides: [{ sceneId: 'opening', title: 'Opening', body: 'Welcome' }],
};

function setup() {
  const canvas = createLiveCanvas({
    initialScope: { productionId: 'rehearsal-m013', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 },
  });
  const state: StageState = initialStage(deck);
  const safety = { stopped: false, muted: false, mode: 'discuss' };
  canvas.syncSafety(safety);
  canvas.setAuthoring(true);
  const deps: ShowToolDeps & { liveSafety: typeof safety } = {
    deck,
    state,
    enabled: true,
    visuals: [],
    liveCanvas: canvas,
    liveSafety: { ...safety },
    apply: () => ({ ok: true, status: 200, body: {} }),
  };
  const registry = createShowToolRegistry();
  const grant = registry.issueGrant({
    sessionGeneration: 1,
    productionId: 'rehearsal-m013',
    productionRevision: 1,
    activationEpoch: 1,
    allowedTools: SHOW_TOOL_NAMES,
  });
  let call = 0;
  const dispatch = (tool: string, args: string | Record<string, unknown> = {}) => {
    call += 1;
    return registry.dispatch({
      tool,
      arguments: args,
      callId: `wd-call-${call}`,
      grantId: grant.id,
      deps,
      safety: deps.liveSafety,
      currentScope: canvas.scope(),
    });
  };
  return { canvas, state, deps, registry, grant, dispatch };
}

const TWO_LABELS = [
  { op: 'add', element: { id: 'label-a', kind: 'text', x: 100, y: 100, text: 'Human feedback loop', size: 22 } },
  { op: 'add', element: { id: 'label-b', kind: 'text', x: 108, y: 104, text: 'Feedback loop', size: 22 } },
];

test('inspection detects overlapping text labels', () => {
  const validation = validateVisual({
    version: 1,
    id: 'live-sketch',
    width: 1280,
    components: [{
      kind: 'sketch',
      id: 'live',
      title: 'Live canvas',
      illustrative: true,
      source: 'illustrative',
      height: 400,
      elements: TWO_LABELS.map((entry) => entry.element as any),
    }],
  });
  assert.equal(validation.ok, true);
  if (!validation.ok) return;
  const inspection = inspectDrawing(validation.document);
  assert.ok(inspection.findings.some((finding) => finding.code === 'inspection.overlap' && /label-a/.test(finding.message) && /label-b/.test(finding.message)));
});

test('working-draft inspection stays unauthorized, source/revision identified, stale-detected, iterative and approval-isolated', () => {
  const ctx = setup();
  const { canvas, dispatch } = ctx;

  const unauthorized = dispatch('read_live_canvas', { source: 'pending' });
  assert.equal(unauthorized.ok, false);
  assert.equal(unauthorized.code, 'draft.unauthorized');
  assert.doesNotMatch(JSON.stringify(unauthorized), /label-a/);

  const firstPatch = dispatch('canvas-patch', {
    baseRevision: 0,
    requestId: 'wd-create-1',
    ops: TWO_LABELS,
  });
  assert.equal(firstPatch.ok, true);
  assert.equal(firstPatch.pendingRevision, 1);
  assert.equal(canvas.publicState().document, null, 'pending draft is never published to the audience');
  assert.equal(canvas.directorState().approved, null);

  const approvedReadWithPending = dispatch('read_live_canvas', {});
  assert.equal(approvedReadWithPending.ok, true);
  assert.equal((approvedReadWithPending.result as any).source, 'approved');
  assert.equal((approvedReadWithPending.result as any).revision, 0);
  assert.doesNotMatch(JSON.stringify(approvedReadWithPending.result), /label-a/);

  assert.equal(canvas.workingDraftInspection(), false);
  const unauthorizedWhilePending = dispatch('read_live_canvas', { source: 'pending' });
  assert.equal(unauthorizedWhilePending.code, 'draft.unauthorized');
  assert.doesNotMatch(JSON.stringify(unauthorizedWhilePending), /label-a/);

  canvas.setWorkingDraftInspection(true);
  assert.equal(canvas.directorState().workingDraftInspection, true);
  const pendingRead = dispatch('read_live_canvas', { source: 'pending', revision: 1 });
  assert.equal(pendingRead.ok, true);
  const readResult = pendingRead.result as any;
  assert.equal(readResult.source, 'pending');
  assert.equal(readResult.revision, 1);
  assert.equal(readResult.approvedRevision, 0);
  assert.equal(readResult.pendingRevision, 1);
  assert.match(readResult.documentDigest, /^[a-f0-9]{16}$/);
  assert.ok(readResult.inspection.elements.some((entry: any) => entry.id === 'label-a'));
  assert.ok(readResult.inspection.findings.some((finding: any) => finding.code === 'inspection.overlap'));

  const stale = dispatch('read_live_canvas', { source: 'pending', revision: 99 });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'inspection.stale');

  const secondPatch = dispatch('canvas-patch', {
    baseRevision: 1,
    requestId: 'wd-modify-2',
    ops: [{ op: 'update', id: 'label-b', patch: { x: 420, y: 180 } }],
  });
  assert.equal(secondPatch.ok, true);
  assert.equal(secondPatch.pendingRevision, 2);
  assert.equal(canvas.publicState().document, null);

  const staleInspection = dispatch('read_live_canvas', { source: 'pending', revision: 1 });
  assert.equal(staleInspection.ok, false);
  assert.equal(staleInspection.code, 'inspection.stale');

  const modifiedRead = dispatch('read_live_canvas', { source: 'pending', revision: 2 });
  assert.equal(modifiedRead.ok, true);
  assert.equal((modifiedRead.result as any).revision, 2);
  assert.equal((modifiedRead.result as any).pendingHistory.length, 2);
  const moved = (modifiedRead.result as any).inspection.elements.find((entry: any) => entry.id === 'label-b');
  assert.equal(moved.x, 420);
  assert.equal((modifiedRead.result as any).inspection.findings.some((finding: any) => /label-a/.test(finding.message)), false);

  const pendingUndo = dispatch('request_show_action', { action: 'live-canvas-pending-undo' });
  assert.equal(pendingUndo.ok, true);
  assert.equal(canvas.directorState().pendingRevision, 1);
  assert.equal(canvas.directorState().pendingHistoryLength, 1);
  assert.equal(canvas.publicState().document, null);
  const restoredRead = dispatch('read_live_canvas', { source: 'pending', revision: 1 });
  assert.equal(restoredRead.ok, true);
  assert.equal((restoredRead.result as any).inspection.elements.find((entry: any) => entry.id === 'label-b').x, 108);

  const secondUndo = dispatch('request_show_action', { action: 'live-canvas-pending-undo' });
  assert.equal(secondUndo.ok, true);
  assert.equal(canvas.directorState().pendingRevision, null);
  assert.equal(canvas.directorState().pending, null);
  const emptyUndo = dispatch('request_show_action', { action: 'live-canvas-pending-undo' });
  assert.equal(emptyUndo.ok, false);
  assert.equal(emptyUndo.code, 'undo.pending_empty');

  const recreated = dispatch('canvas-patch', { baseRevision: 0, requestId: 'wd-create-again', ops: TWO_LABELS });
  assert.equal(recreated.ok, true);
  assert.equal(canvas.directorState().pendingRevision, 1);
  const corrected = dispatch('canvas-patch', {
    baseRevision: 1,
    requestId: 'wd-correct-labels',
    ops: [{ op: 'update', id: 'label-b', patch: { x: 440, y: 190 } }],
  });
  assert.equal(corrected.ok, true);
  assert.equal(canvas.directorState().pendingRevision, 2);
  assert.equal(canvas.publicState().document, null, 'audience still sees no draft before approval');
  assert.equal(audienceView(ctx.state).canvas, null);

  const approved = canvas.approve(2, { stopped: false, muted: false, mode: 'discuss' });
  assert.equal(approved.ok, true);
  assert.equal(canvas.directorState().approvedRevision, 2);
  assert.equal(canvas.directorState().pendingRevision, null);
  const publicDoc = canvas.publicState().document;
  assert.ok(publicDoc, 'approved drawing is published to the audience view');
  assert.equal(canvas.publicState().revision, 2);
  const publicInspection = inspectDrawing(publicDoc);
  assert.equal(publicInspection.elements.find((entry) => entry.id === 'label-b')!.x, 440);
  assert.equal(publicInspection.findings.some((finding) => /label-a/.test(finding.message)), false);
});

test('STOP blocks pending undo and pending inspection authorization is explicit and resettable on production change', () => {
  const ctx = setup();
  const { canvas, deps, dispatch } = ctx;
  dispatch('canvas-patch', { baseRevision: 0, requestId: 'wd-stop-1', ops: TWO_LABELS });
  dispatch('canvas-patch', { baseRevision: 1, requestId: 'wd-stop-2', ops: [{ op: 'update', id: 'label-b', patch: { x: 420, y: 180 } }] });
  canvas.setWorkingDraftInspection(true);
  deps.liveSafety = { stopped: true, muted: false, mode: 'discuss' };
  const readDuringStop = executeShowTool('read_live_canvas', JSON.stringify({ source: 'pending' }), { ...deps, liveSafety: deps.liveSafety });
  assert.equal(readDuringStop.ok, true, 'authorized read remains available during STOP');
  const undoDuringStop = executeShowTool('request_show_action', '{"action":"live-canvas-pending-undo"}', deps);
  assert.equal(undoDuringStop.ok, false);
  assert.match(undoDuringStop.refused ?? '', /STOP/);
  assert.equal(canvas.directorState().pendingRevision, 2);
  canvas.setProduction('prod-b', 1, 2);
  assert.equal(canvas.workingDraftInspection(), false, 'production change revokes draft inspection authorization');
  assert.equal(canvas.directorState().pendingHistoryLength, 0);
});
