import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveCanvas, LIVE_VISUAL_ID, type CanvasPatch } from '../server/live-visual.ts';
import type { SketchElement } from '../server/visual.ts';

const safety = (overrides: Record<string, unknown> = {}) => ({ stopped: false, muted: false, mode: 'discuss', ...overrides });

function makeCanvas(direct = false, authoring = true) {
  let clock = 1_800_000_000_000;
  const published: Array<{ revision: number; document: unknown; info?: unknown }> = [];
  const sketchEvents: Array<Record<string, unknown>> = [];
  const canvas = createLiveCanvas({
    initialScope: { productionId: 'prod-a', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 },
    now: () => clock,
    onPublish: (document, revision, _scope, info) => published.push({ revision, document, ...(info ? { info } : {}) }),
    onLiveSketch: (event) => sketchEvents.push(event as unknown as Record<string, unknown>),
  });
  canvas.setAuthoring(authoring);
  canvas.setDirectMode(direct);
  return { canvas, published, sketchEvents, advance: (ms: number) => (clock += ms) };
}

let requestCounter = 0;
function patch(overrides: Partial<CanvasPatch> = {}): CanvasPatch {
  requestCounter += 1;
  return {
    productionId: 'prod-a',
    productionRevision: 1,
    activationEpoch: 1,
    sessionGeneration: 1,
    baseRevision: 0,
    requestId: `req-${requestCounter}`,
    ops: [],
    ...overrides,
  };
}

const rect = (id = 'box'): SketchElement => ({ id, kind: 'rect', x: 10, y: 10, w: 100, h: 60, fill: 'accent' });

test('preview patches stay director-only until the exact pending revision is approved', () => {
  const { canvas, published } = makeCanvas();
  const first = canvas.applyPatch(patch({ ops: [{ op: 'add', element: rect() }] }), safety());
  assert.equal(first.ok, true);
  assert.equal(first.pendingRevision, 1);
  assert.equal(canvas.publicState().document, null, 'pending content is not public');
  assert.equal(published.length, 0, 'preview does not publish');
  const staleApproval = canvas.approve(0, safety());
  assert.equal(staleApproval.ok, false);
  const approved = canvas.approve(1, safety());
  assert.equal(approved.ok, true);
  assert.equal(canvas.publicState().revision, 1);
  assert.equal(canvas.publicState().document?.id, LIVE_VISUAL_ID);
  assert.equal(published.length, 1);
  assert.equal(canvas.directorState().pending, null);
});

test('direct mode commits atomically and marks the document illustrative', () => {
  const { canvas, published } = makeCanvas(true);
  const result = canvas.applyPatch(patch({ ops: [{ op: 'add', element: rect('direct-box') }] }), safety());
  assert.equal(result.ok, true);
  assert.equal(result.direct, true);
  assert.equal(canvas.publicState().revision, 1);
  assert.equal(published.length, 1);
  const component = canvas.publicState().document?.components[0];
  assert.equal(component?.kind, 'sketch');
  if (component?.kind === 'sketch') {
    assert.equal(component.illustrative, true);
    assert.match(component.source ?? '', /illustrative/i);
  }
});

test('reject, clear, undo and bounded history behave predictably', () => {
  const { canvas } = makeCanvas(true);
  canvas.applyPatch(patch({ ops: [{ op: 'add', element: rect('one') }] }), safety());
  canvas.applyPatch(patch({ baseRevision: 1, ops: [{ op: 'add', element: rect('two') }] }), safety());
  assert.equal(canvas.publicState().revision, 2);
  const undo = canvas.undo(safety());
  assert.equal(undo.ok, true);
  assert.equal(canvas.directorState().historyLength, 1);
  assert.equal(canvas.publicState().revision, 3);
  canvas.setDirectMode(false);
  canvas.applyPatch(patch({ baseRevision: 3, ops: [{ op: 'add', element: rect('three') }] }), safety());
  assert.equal(canvas.directorState().pendingRevision, 4);
  canvas.reject();
  assert.equal(canvas.directorState().pending, null);
  const cleared = canvas.clear();
  assert.equal(cleared.ok, true);
  assert.equal(canvas.publicState().document, null);
});

test('STOP refuses patches and approvals but explicit clear is allowed', () => {
  const { canvas } = makeCanvas();
  const before = canvas.applyPatch(patch({ ops: [{ op: 'add', element: rect() }] }), safety());
  assert.equal(before.ok, true);
  const blockedPatch = canvas.applyPatch(patch({ baseRevision: 1, ops: [{ op: 'add', element: rect('blocked') }] }), safety({ stopped: true }));
  assert.equal(blockedPatch.ok, false);
  if (!blockedPatch.ok) assert.equal(blockedPatch.findings?.[0]?.code, 'safety.stop');
  const blockedApprove = canvas.approve(1, safety({ stopped: true }));
  assert.equal(blockedApprove.ok, false);
  const blockedUndo = canvas.undo(safety({ stopped: true }));
  assert.equal(blockedUndo.ok, false);
  const cleared = canvas.clear();
  assert.equal(cleared.ok, true);
});

test('authoring is restricted to discuss/explore/eli and requires the director grant', () => {
  const { canvas } = makeCanvas(false, false);
  const disabled = canvas.applyPatch(patch({ ops: [{ op: 'add', element: rect() }] }), safety());
  assert.equal(disabled.ok, false);
  if (!disabled.ok) assert.equal(disabled.findings?.[0]?.code, 'authoring.disabled');
  canvas.setAuthoring(true);
  const wrongMode = canvas.applyPatch(patch({ ops: [{ op: 'add', element: rect() }] }), safety({ mode: 'slides' }));
  assert.equal(wrongMode.ok, false);
  if (!wrongMode.ok) assert.equal(wrongMode.findings?.[0]?.code, 'authoring.mode');
  const allowed = canvas.applyPatch(patch({ ops: [{ op: 'add', element: rect() }] }), safety({ mode: 'explore' }));
  assert.equal(allowed.ok, true);
});

test('disabling authoring resets direct mode immediately and requires explicit re-enablement', () => {
  const { canvas, published } = makeCanvas(true);
  assert.equal(canvas.directorState().directMode, true);

  canvas.setAuthoring(false);
  assert.equal(canvas.directorState().authoring, false);
  assert.equal(canvas.directorState().directMode, false, 'disabling authoring must reset direct mode');

  canvas.setDirectMode(true);
  assert.equal(canvas.directorState().directMode, false, 'direct mode cannot be enabled while authoring is disabled');

  canvas.setAuthoring(true);
  assert.equal(canvas.directorState().directMode, false, 're-enabling authoring must not silently restore direct mode');

  const pending = canvas.applyPatch(patch({ ops: [{ op: 'add', element: rect('needs-approval') }] }), safety());
  assert.equal(pending.ok, true);
  assert.equal(pending.direct, false, 'a re-enabled authoring grant is still preview-first');
  assert.equal(canvas.publicState().document, null);
  assert.equal(canvas.directorState().pendingRevision, 1);
  assert.equal(published.length, 0);

  canvas.setDirectMode(true);
  assert.equal(canvas.directorState().directMode, true);
  const direct = canvas.applyPatch(patch({ baseRevision: 1, ops: [{ op: 'add', element: rect('explicit') }] }), safety());
  assert.equal(direct.ok, true);
  assert.equal(direct.direct, true, 'explicit direct re-enablement must work');
});

test('syncSafety resets direct mode on STOP and when leaving authoring modes', () => {
  const { canvas } = makeCanvas(true);
  assert.equal(canvas.directorState().directMode, true);

  canvas.syncSafety({ stopped: true, mode: 'explore' });
  assert.equal(canvas.directorState().directMode, false, 'STOP resets direct mode');
  canvas.setDirectMode(true);
  assert.equal(canvas.directorState().directMode, false, 'direct mode cannot be enabled while stopped');

  canvas.syncSafety({ stopped: false, mode: 'explore' });
  assert.equal(canvas.directorState().directMode, false, 'clearing STOP does not restore direct mode');
  canvas.setDirectMode(true);
  assert.equal(canvas.directorState().directMode, true);

  canvas.syncSafety({ stopped: false, mode: 'slides' });
  assert.equal(canvas.directorState().directMode, false, 'leaving authoring modes resets direct mode');
  canvas.setDirectMode(true);
  assert.equal(canvas.directorState().directMode, false, 'direct mode is refused outside authoring modes');
});

test('stale production, epoch, generation, revision and replayed requests are refused', () => {
  const { canvas } = makeCanvas();
  assert.equal(canvas.applyPatch(patch({ ops: [{ op: 'add', element: rect() }] }), safety()).ok, true);
  const cases: Array<[string, Partial<CanvasPatch>, string]> = [
    ['production', { productionId: 'other' }, 'scope.stale'],
    ['revision', { productionRevision: 2 }, 'scope.stale'],
    ['epoch', { activationEpoch: 9 }, 'scope.stale'],
    ['generation', { sessionGeneration: 2 }, 'generation.stale'],
    ['base', { baseRevision: 9 }, 'revision.stale'],
  ];
  for (const [label, overrides, code] of cases) {
    const result = canvas.applyPatch(patch(overrides), safety());
    assert.equal(result.ok, false, label);
    if (!result.ok) assert.equal(result.findings?.[0]?.code, code, label);
  }
  const replayId = 'replay-fixed';
  const first = canvas.applyPatch(patch({ baseRevision: 1, requestId: replayId, ops: [{ op: 'add', element: rect('replay') }] }), safety());
  assert.equal(first.ok, true);
  const replay = canvas.applyPatch(patch({ baseRevision: 2, requestId: replayId, ops: [{ op: 'add', element: rect('again') }] }), safety());
  assert.equal(replay.ok, false);
  if (!replay.ok) assert.equal(replay.findings?.[0]?.code, 'request.replay');
});

test('invalid operations roll back atomically and prototype keys are refused', () => {
  const { canvas } = makeCanvas();
  const invalid = canvas.applyPatch(patch({
    ops: [
      { op: 'add', element: rect('good') },
      { op: 'remove', id: 'missing' },
    ],
  }), safety());
  assert.equal(invalid.ok, false);
  assert.equal(canvas.directorState().pending, null, 'no partial patch is committed');
  const prototype = canvas.applyPatch(patch({ ops: [{ op: 'add', element: rect('x') }], ['__proto__']: { polluted: true } } as unknown as CanvasPatch), safety());
  assert.equal(prototype.ok, false);
  const updateUnknown = canvas.applyPatch(patch({ baseRevision: 0, ops: [{ op: 'add', element: rect('u') }] }), safety());
  assert.equal(updateUnknown.ok, true);
  const badUpdate = canvas.applyPatch(patch({ baseRevision: 1, ops: [{ op: 'update', id: 'u', patch: { id: 'changed' } }] }), safety());
  assert.equal(badUpdate.ok, false);
});

test('a patch with an out-of-bounds H/V path rejects atomically and leaves approved state unchanged', () => {
  const { canvas, published } = makeCanvas();
  const baseline = canvas.applyPatch(patch({ baseRevision: 0, ops: [{ op: 'add', element: rect('base') }] }), safety());
  assert.equal(baseline.ok, true);
  assert.equal(canvas.approve(1, safety()).ok, true);
  const before = canvas.publicState();

  const bad = canvas.applyPatch(patch({
    baseRevision: 1,
    ops: [
      { op: 'add', element: rect('would-be-valid') },
      { op: 'add', element: { id: 'bad-path', kind: 'path', d: 'H 2000' } },
    ],
  }), safety());

  assert.equal(bad.ok, false);
  assert.ok(bad.findings?.some((finding) => finding.code === 'component.invalid_bounds'));
  assert.equal(canvas.publicState().revision, before.revision, 'revision must not move on a rejected patch');
  assert.deepEqual(canvas.publicState().document, before.document, 'approved document must be unchanged');
  assert.equal(canvas.directorState().pending, null, 'no partial pending draft may be left behind');
  assert.equal(published.length, 1, 'nothing new may be published');
});

test('production changes clear approved and pending state; generation rollover preserves approved canvas', () => {
  const { canvas } = makeCanvas(true);
  canvas.applyPatch(patch({ ops: [{ op: 'add', element: rect() }] }), safety());
  canvas.setSessionGeneration(2);
  assert.equal(canvas.publicState().revision, 1, 'generation rollover preserves the published canvas');
  const oldGeneration = canvas.applyPatch(patch({ sessionGeneration: 1, baseRevision: 1, ops: [{ op: 'add', element: rect('old') }] }), safety());
  assert.equal(oldGeneration.ok, false);
  const newGeneration = canvas.applyPatch(patch({ sessionGeneration: 2, baseRevision: 1, ops: [{ op: 'add', element: rect('new') }] }), safety());
  assert.equal(newGeneration.ok, true);
  canvas.setProduction('prod-b', 1, 2);
  assert.equal(canvas.publicState().document, null);
  assert.equal(canvas.directorState().pending, null);
  assert.equal(canvas.directorState().directMode, false, 'production changes reset direct mode');
  assert.equal(canvas.directorState().authoring, false, 'production changes reset authoring authorization');
  assert.equal(canvas.scope().activationEpoch, 2);
});

test('briefing and export expose only the approved canvas summary', () => {
  const { canvas } = makeCanvas(true);
  canvas.applyPatch(patch({ ops: [{ op: 'add', element: rect('a') }, { op: 'add', element: { id: 't', kind: 'text', x: 20, y: 100, text: 'Explain this box' } }] }), safety());
  canvas.setIntent('Still unfinished: connect the arrow');
  const briefing = canvas.briefing();
  assert.ok(briefing);
  assert.equal(briefing?.revision, 1);
  assert.match(briefing?.summary ?? '', /1 rect/);
  assert.match(briefing?.summary ?? '', /Explain this box/);
  assert.match(briefing?.intent ?? '', /connect the arrow/);
  const exported = canvas.exportVisual();
  assert.equal(exported?.id, LIVE_VISUAL_ID);
});

test('a new session generation drops stale pending drafts but preserves approved canvas', () => {
  const { canvas } = makeCanvas(false);
  canvas.applyPatch(patch({ ops: [{ op: 'add', element: rect('pending') }] }), safety());
  assert.equal(canvas.directorState().pendingRevision, 1);
  canvas.setSessionGeneration(2);
  assert.equal(canvas.directorState().pending, null, 'old-generation pending draft is not carried forward');
  assert.equal(canvas.publicState().document, null);
  canvas.applyPatch(patch({ sessionGeneration: 2, ops: [{ op: 'add', element: rect('approved') }] }), safety());
  assert.equal(canvas.approve(1, safety()).ok, true);
  canvas.setSessionGeneration(3);
  assert.equal(canvas.publicState().document?.id, LIVE_VISUAL_ID, 'approved canvas survives rollover');
  assert.equal(canvas.publicState().revision, 1);
});

test('Live Sketch is opt-in within direct authoring and emits bounded control and publish metadata', () => {
  const { canvas, published, sketchEvents } = makeCanvas(false);
  canvas.syncSafety({ stopped: false, mode: 'discuss' });
  const initial = canvas.liveSketchState();
  assert.equal(initial.enabled, false, 'preview remains the default');
  assert.equal(initial.available, false);
  assert.equal(initial.unavailableReason, 'direct-mode-off');
  const refused = canvas.liveSketchCommand('enable');
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'live_sketch.unavailable');
  assert.equal(sketchEvents.length, 0);

  canvas.setDirectMode(true);
  assert.equal(canvas.liveSketchState().available, true);
  const enabled = canvas.liveSketchCommand('enable');
  assert.equal(enabled.ok, true);
  assert.equal(enabled.state.enabled, true);
  assert.equal(sketchEvents.at(-1)?.action, 'enable');
  assert.equal(sketchEvents.at(-1)?.documentId, 'live-sketch');
  assert.equal(typeof sketchEvents.at(-1)?.scope, 'object');
  assert.doesNotMatch(JSON.stringify(sketchEvents.at(-1)), /prod-a/, 'public control scope uses an opaque production key');

  const direct = canvas.applyPatch(patch({ ops: [{ op: 'add', element: rect('live-box') }] }), safety());
  assert.equal(direct.ok, true);
  assert.equal(direct.direct, true);
  const info = published.at(-1)?.info as Record<string, unknown>;
  assert.equal(info.reason, 'patch');
  assert.equal(typeof info.requestId, 'string');
  assert.equal((info.liveSketch as Record<string, unknown>).enabled, true);

  assert.equal(canvas.liveSketchCommand('pause').ok, true);
  assert.equal(canvas.liveSketchCommand('pause').state.paused, true);
  assert.equal(sketchEvents.at(-1)?.action, 'pause');
  assert.equal(canvas.liveSketchCommand('resume').state.paused, false);
  assert.equal(sketchEvents.at(-1)?.action, 'resume');
  const speed = canvas.liveSketchCommand('speed', { speed: 99 });
  assert.equal(speed.ok, true);
  assert.equal(speed.state.speed, 4);
  assert.equal(sketchEvents.at(-1)?.action, 'speed');
  assert.equal(canvas.liveSketchCommand('finish').ok, true);
  assert.equal(sketchEvents.at(-1)?.action, 'finish');
  assert.equal(canvas.liveSketchCommand('speed', { speed: Number.NaN }).ok, false);
  assert.equal(canvas.liveSketchCommand('unknown').code, 'live_sketch.invalid');
  assert.equal(canvas.liveSketchCommand('disable').state.enabled, false);
  assert.equal(sketchEvents.at(-1)?.action, 'disable');
  assert.equal(canvas.liveSketchCommand('enable').ok, true);
  canvas.invalidateLiveSketch('grant-revoked');
  assert.equal(sketchEvents.at(-1)?.action, 'resync');
  assert.equal(sketchEvents.at(-1)?.reason, 'grant-revoked');
  assert.equal(canvas.liveSketchState().enabled, true, 'invalidation resyncs without discarding the opt-in mode');
  assert.equal(canvas.liveSketchCommand('disable').state.enabled, false);

  const second = canvas.applyPatch(patch({ baseRevision: 1, ops: [{ op: 'add', element: rect('preview-again') }] }), safety());
  assert.equal(second.ok, true);
  assert.equal((published.at(-1)?.info as Record<string, unknown>).liveSketch, null, 'disabled live sketch returns to legacy publish metadata');
});

test('Live Sketch auto-disables on STOP, leaving authoring modes, authoring/direct off and production change; rollover resyncs', () => {
  const { canvas, sketchEvents } = makeCanvas(true);
  canvas.syncSafety({ stopped: false, mode: 'discuss' });
  canvas.setAuthoring(true);
  canvas.setDirectMode(true);
  assert.equal(canvas.liveSketchCommand('enable').ok, true);

  canvas.syncSafety({ stopped: false, mode: 'explore' });
  assert.equal(sketchEvents.at(-1)?.action, 'resync');
  assert.equal(sketchEvents.at(-1)?.reason, 'mode-changed');
  assert.equal(canvas.liveSketchState().enabled, true, 'switching between authoring modes resyncs without disabling');

  canvas.syncSafety({ stopped: true, mode: 'blackout' });
  assert.equal(canvas.liveSketchState().enabled, false);
  assert.equal(canvas.liveSketchState().unavailableReason, 'stopped');
  assert.equal(sketchEvents.at(-1)?.action, 'disable');
  assert.equal(sketchEvents.at(-1)?.reason, 'stopped');
  canvas.syncSafety({ stopped: false, mode: 'discuss' });
  assert.equal(canvas.liveSketchState().enabled, false, 'clearing STOP never auto-restarts live sketch');

  canvas.setDirectMode(true);
  assert.equal(canvas.liveSketchCommand('enable').ok, true);
  canvas.syncSafety({ stopped: false, mode: 'slides' });
  assert.equal(canvas.liveSketchState().enabled, false);
  assert.equal(canvas.liveSketchState().unavailableReason, 'mode');
  canvas.syncSafety({ stopped: false, mode: 'discuss' });
  canvas.setDirectMode(true);
  assert.equal(canvas.liveSketchCommand('enable').ok, true);
  canvas.setDirectMode(false);
  assert.equal(canvas.liveSketchState().enabled, false);
  assert.equal(sketchEvents.at(-1)?.reason, 'direct-mode-off');
  canvas.setDirectMode(true);
  assert.equal(canvas.liveSketchCommand('enable').ok, true);
  canvas.setAuthoring(false);
  assert.equal(canvas.liveSketchState().enabled, false);
  assert.equal(sketchEvents.at(-1)?.action, 'disable');

  canvas.setAuthoring(true);
  canvas.setDirectMode(true);
  assert.equal(canvas.liveSketchCommand('enable').ok, true);
  canvas.applyPatch(patch({ ops: [{ op: 'add', element: rect('half') }] }), safety());
  assert.equal(canvas.publicState().revision, 1);
  canvas.setIntent('finish the second box');
  canvas.setSessionGeneration(2);
  assert.equal(sketchEvents.at(-1)?.action, 'resync');
  assert.equal(sketchEvents.at(-1)?.reason, 'generation-changed');
  assert.equal(canvas.liveSketchState().enabled, true, 'rollover keeps opt-in mode but invalidates the old animation');
  assert.equal(canvas.publicState().revision, 1, 'approved canvas survives rollover');

  const beforeKey = canvas.liveSketchState().scope.productionKey;
  canvas.setProduction('prod-b', 2, 3);
  assert.equal(canvas.liveSketchState().enabled, false);
  assert.equal(canvas.liveSketchState().speed, 1);
  assert.notEqual(canvas.liveSketchState().scope.productionKey, beforeKey);
  assert.equal(sketchEvents.at(-1)?.action, 'resync');
  assert.equal(sketchEvents.at(-1)?.reason, 'production-changed');
  assert.equal(canvas.publicState().document, null);
});
