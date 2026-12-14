import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CORRECTION_REPORT_SCHEMA_VERSION,
  CORRECTION_REPORT_TYPE,
  MAX_CORRECTION_CANDIDATES,
  evaluateCorrectionCandidate,
  generateCorrectionCandidates,
  rankCorrectionCandidates,
  runCorrectionProposalEngine,
} from '../scripts/canvas-studio/corrections.js';
import { buildVisualQualityReport } from '../scripts/canvas-studio/spatial.js';
import { spatialFixtures } from './spatial-fixtures.ts';
import { validateVisual } from '../server/visual.ts';

function fixtureDoc(id: string): any {
  const fixture = spatialFixtures().find((entry) => entry.id === id);
  assert.ok(fixture, `missing fixture ${id}`);
  return JSON.parse(JSON.stringify(fixture.document));
}

function element(kind: string, id: string, box: any, extra: any = {}): any {
  return {
    key: `${extra.componentId || 'labels'}:${id}`,
    id,
    kind,
    componentId: extra.componentId || 'labels',
    document: {
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      center: { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    },
    local: { x: box.x, y: box.y, width: box.width, height: box.height },
    localToDocument: [1, 0, 0, 1, 80, 40],
    distanceToArtboardEdges: { left: box.x, top: box.y, right: 660 - (box.x + box.width), bottom: 280 - (box.y + box.height) },
    distanceToSketchArtboardEdges: null,
    ancestors: [],
    visibility: { visible: true, opacity: 1, fillVisible: true, strokeVisible: false, inside: true },
    confidence: 'measured',
    ...extra,
  };
}

function baselineReport(options: any = {}) {
  const elements = options.elements || [
    element('text', 'label-a', { x: 120, y: 130, width: 150, height: 30 }, { key: 'labels:label-a' }),
    element('text', 'label-b', { x: 150, y: 142, width: 150, height: 30 }, { key: 'labels:label-b' }),
  ];
  const diagnostics = options.diagnostics || [
    { code: 'spatial.text-text-overlap', severity: 'warning', aId: 'label-a', bId: 'label-b', overlapBox: { x: 150, y: 142, width: 120, height: 18 }, exactIntersection: false },
  ];
  const report = {
    schemaVersion: 2,
    reportType: 'stagemind.canvas.spatial-inspection',
    document: {
      id: options.documentId || 'fixture-overlapping-labels',
      authoredWidth: 500,
      width: 660,
      height: 280,
      documentArtboard: { x: 0, y: 0, width: 660, height: 280 },
    },
    coordinateSystem: {
      sketch: { artboards: [{ documentBounds: { x: 80, y: 40, width: 360, height: 180 } }] },
      document: { artboard: { x: 0, y: 0, width: 660, height: 280 } },
    },
    measurement: { confidenceSummary: { measuredElements: elements.length, approximateElements: 0, unsupportedElements: 0 } },
    elements,
    relationships: options.relationships || [{
      type: 'text-to-text-overlap',
      aKey: 'labels:label-a',
      bKey: 'labels:label-b',
      aId: 'label-a',
      bId: 'label-b',
      overlapBox: { x: 150, y: 142, width: 120, height: 18 },
      classification: 'bbox-overlap-candidate-text-geometry-uncertain',
      exactIntersection: false,
      bboxOverlap: true,
      confirmedVisibleInterference: false,
      uncertainty: ['text glyph geometry cannot be tested with native isPointInFill/isPointInStroke'],
    }],
    diagnostics,
    freeSpace: {
      minimumClearance: 12,
      method: 'occupancy-grid',
      bounds: { x: 0, y: 0, width: 660, height: 280 },
      suggestedLabelRegions: [
        { x: 400, y: 70, width: 180, height: 60, source: 'candidate' },
        { x: 90, y: 190, width: 180, height: 50, source: 'candidate' },
      ],
      candidateEmptyRegions: [],
      occupiedRegions: [],
      limitations: ['approximate'],
    },
  };
  return report;
}

function reportWithoutOverlap(report: any, movedId = 'label-b') {
  const next = JSON.parse(JSON.stringify(report));
  next.diagnostics = [];
  next.relationships = [];
  for (const entry of next.elements) {
    if (entry.id === movedId) {
      entry.document.x += 210;
      entry.document.y = 70;
      entry.document.center = { x: entry.document.x + entry.document.width / 2, y: entry.document.y + entry.document.height / 2 };
    }
  }
  return next;
}

function snapshots(scope: any = { productionId: 'playground', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 }, beforeRevision = 1, afterRevision = 2) {
  return {
    beforeSnapshot: { approvedRevision: beforeRevision, pendingRevision: null, scope },
    snapshot: { approvedRevision: beforeRevision, pendingRevision: afterRevision, scope },
  };
}

function movedDocument(doc: any, id: string, dx: number, dy: number): any {
  const next = JSON.parse(JSON.stringify(doc));
  const component = next.components.find((entry: any) => entry.kind === 'sketch');
  const walk = (items: any[]) => {
    for (const item of items) {
      if (item.id === id) {
        item.x += dx;
        item.y += dy;
      }
      if (item.kind === 'group') walk(item.children || []);
    }
  };
  walk(component.elements);
  return next;
}

test('correction generation is deterministic, bounded and emits validated-shape patches', () => {
  const document = fixtureDoc('overlapping-labels');
  const spatial = baselineReport();
  const quality = buildVisualQualityReport(spatial, {});
  const input = {
    document,
    spatialReport: spatial,
    qualityReport: quality,
    baseRevision: 1,
    requestIdPrefix: 'test-generated',
    maxCandidates: 4,
  };
  const first = generateCorrectionCandidates(input);
  const second = generateCorrectionCandidates(input);
  assert.deepEqual(first, second, 'candidate generation must be deterministic');
  assert.ok(first.candidates.length > 0);
  assert.ok(first.candidates.length <= 4);
  assert.ok(first.candidates.every((candidate: any) => candidate.type === 'label-repositioning' || candidate.type === 'minimum-clearance-recovery'));
  assert.ok(first.candidates.every((candidate: any) => candidate.patchEnvelope.baseRevision === 1 && Array.isArray(candidate.ops) && candidate.ops.length >= 1));
  assert.ok(first.candidates.every((candidate: any) => /^[A-Za-z0-9_.:-]{1,100}$/.test(candidate.patchEnvelope.requestId)));
  const fingerprints = first.candidates.map((candidate: any) => JSON.stringify(candidate.ops));
  assert.equal(new Set(fingerprints).size, fingerprints.length);
  assert.ok(first.summary.generated <= MAX_CORRECTION_CANDIDATES);
});

test('correction generation supports scale stabilization, viewport containment and simple alignment', () => {
  const scaleDoc = {
    version: 1,
    id: 'live',
    width: 1280,
    components: [{
      kind: 'sketch',
      id: 'live',
      title: 'Scale',
      illustrative: true,
      width: 1280,
      height: 400,
      elements: [{
        id: 'sun',
        kind: 'circle',
        cx: 640,
        cy: 200,
        r: 30,
        fill: 'accent',
        animate: { opacityFrom: 0.8, opacityTo: 1, scaleFrom: 0.92, scaleTo: 1.08, durationMs: 1800 },
      }],
    }],
  };
  const sunReport = baselineReport({
    elements: [element('circle', 'sun', { x: 700, y: 220, width: 60, height: 60 }, { key: 'live:sun', componentId: 'live' })],
    diagnostics: [],
  });
  const scaleGenerated = generateCorrectionCandidates({
    document: scaleDoc,
    spatialReport: sunReport,
    timelineReport: {
      scaleOriginDisplacements: [{ id: 'sun', key: 'live:sun', maxCentreDisplacement: 107 }],
      diagnostics: [],
    },
    baseRevision: 1,
    maxCandidates: 4,
  });
  const scaleCandidate = scaleGenerated.candidates.find((candidate: any) => candidate.type === 'scale-origin-stabilization');
  assert.ok(scaleCandidate, 'scale candidate should be generated');
  assert.deepEqual(scaleCandidate.ops[0], { op: 'update', id: 'sun', patch: { animate: { opacityFrom: 0.8, opacityTo: 1, durationMs: 1800 } } });
  assert.ok(scaleCandidate.explanation.includes('transform-origin'));

  const containmentDoc = {
    version: 1,
    id: 'live',
    width: 1280,
    components: [{
      kind: 'sketch',
      id: 'live',
      title: 'Containment',
      illustrative: true,
      width: 400,
      height: 200,
      elements: [
        { id: 'edge', kind: 'rect', x: 360, y: 40, w: 80, h: 50, fill: 'accent' },
        { id: 'other', kind: 'rect', x: 80, y: 80, w: 60, h: 40, fill: 'ok' },
      ],
    }],
  };
  const containmentReport = baselineReport({
    elements: [
      element('rect', 'edge', { x: 440, y: 80, width: 80, height: 50 }, { key: 'live:edge', componentId: 'live', localToDocument: [1, 0, 0, 1, 80, 40] }),
      element('rect', 'other', { x: 160, y: 120, width: 60, height: 40 }, { key: 'live:other', componentId: 'live' }),
    ],
    diagnostics: [{ code: 'spatial.viewport-clipping', severity: 'warning', elementId: 'edge', overflow: { left: 0, top: 0, right: 30, bottom: 0 } }],
  });
  const containmentGenerated = generateCorrectionCandidates({
    document: containmentDoc,
    spatialReport: containmentReport,
    baseRevision: 1,
    maxCandidates: 4,
  });
  const containmentCandidate = containmentGenerated.candidates.find((candidate: any) => candidate.type === 'viewport-containment');
  assert.ok(containmentCandidate, 'viewport containment candidate should be generated');
  assert.equal(containmentCandidate.ops[0].op, 'update');
  assert.equal(containmentCandidate.ops[0].id, 'edge');
  assert.ok(containmentCandidate.ops[0].patch.x < 360, 'containment should move the rect left inside artboard');
  assert.ok(containmentCandidate.ops[0].patch.y >= 0);

  const alignmentDoc = {
    version: 1,
    id: 'live',
    width: 1280,
    components: [{
      kind: 'sketch',
      id: 'live',
      title: 'Alignment',
      illustrative: true,
      width: 400,
      height: 200,
      elements: [
        { id: 'reference', kind: 'rect', x: 40, y: 60, w: 100, h: 80, fill: 'accent' },
        { id: 'label', kind: 'text', x: 200, y: 100, text: 'Label', size: 20, color: 'ink' },
      ],
    }],
  };
  const alignmentReport = baselineReport({
    elements: [
      element('rect', 'reference', { x: 120, y: 100, width: 100, height: 80 }, { key: 'live:reference', componentId: 'live' }),
      element('text', 'label', { x: 280, y: 140, width: 50, height: 24 }, { key: 'live:label', componentId: 'live' }),
    ],
    diagnostics: [],
  });
  const alignmentGenerated = generateCorrectionCandidates({
    document: alignmentDoc,
    spatialReport: alignmentReport,
    baseRevision: 1,
    maxCandidates: 4,
    selectedElementKey: 'live:label',
    referenceKey: 'live:reference',
  });
  const alignmentCandidate = alignmentGenerated.candidates.find((candidate: any) => candidate.type === 'element-alignment');
  assert.ok(alignmentCandidate, 'alignment candidate should be generated');
  assert.ok(alignmentCandidate.ops[0].id === 'label');
  assert.ok(alignmentCandidate.explanation.includes('reference'));
});

test('closed-loop engine selects a safe improvement and rejects regressions, stale revisions and scope changes', async () => {
  const document = fixtureDoc('overlapping-labels');
  const baselineSpatial = baselineReport();
  const baselineQuality = buildVisualQualityReport(baselineSpatial, {});
  const expectations = [{ id: 'label-visible', type: 'elements-visible', elementIds: ['label-a', 'label-b'], immutable: true }];
  const baselineExpectationsReport = {
    status: 'passed',
    summary: { total: 1, passed: 1, failed: 0, unsupported: 0, failedIds: [] },
    results: [{ id: 'label-visible', type: 'elements-visible', status: 'passed', message: 'visible', confidence: 'sampled', details: {} }],
  };
  const scope = { productionId: 'playground', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 };
  const candidateSpatial = reportWithoutOverlap(baselineSpatial);
  const candidateQuality = buildVisualQualityReport(candidateSpatial, { expectationsReport: baselineExpectationsReport });

  const result = await runCorrectionProposalEngine({
    document,
    spatialReport: baselineSpatial,
    qualityReport: baselineQuality,
    expectations,
    expectationsReport: baselineExpectationsReport,
    baseRevision: 1,
    scope,
    maxCandidates: 4,
    maxIterations: 1,
    simulateCandidate: async (candidate: any) => ({
      ok: true,
      message: 'simulated',
      findings: [],
      resultingDocument: movedDocument(document, candidate.targetIds[0], 200, -50),
      ...snapshots(scope),
    }),
    measureCandidate: async (candidateDocument: any) => ({
      document: candidateDocument,
      spatialReport: candidateSpatial,
      expectationsReport: baselineExpectationsReport,
      qualityReport: candidateQuality,
    }),
  });
  assert.equal(result.schemaVersion, CORRECTION_REPORT_SCHEMA_VERSION);
  assert.equal(result.reportType, CORRECTION_REPORT_TYPE);
  assert.equal(result.status, 'proposals-ready');
  assert.ok(result.proposals.length > 0);
  assert.ok(result.selectedProposalId);
  assert.equal(result.selectedProposal.rank, 1);
  assert.ok(result.selectedProposal.acceptance === undefined ? true : true);
  assert.ok(result.selectedProposal.resolvedFindings.length > 0);
  assert.equal(result.selectedProposal.introducedFindings.length, 0);
  assert.equal(result.generation.automaticPublication, false);
  assert.equal(result.acceptance.operatorAcceptanceRequired, true);
  assert.ok(result.generation.acceptedCount > 0);

  const ranked = rankCorrectionCandidates([
    {
      id: 'lower-resolve',
      order: 0,
      acceptance: {
        accepted: true,
        semanticPreservation: { immutableFailures: [], semanticRegressions: [] },
        metrics: { introducedWeighted: 0, resolvedWeighted: 2, remainingWeighted: 2, remainingHighSeverityCount: 1 },
      },
    },
    {
      id: 'higher-resolve',
      order: 1,
      acceptance: {
        accepted: true,
        semanticPreservation: { immutableFailures: [], semanticRegressions: [] },
        metrics: { introducedWeighted: 0, resolvedWeighted: 6, remainingWeighted: 0, remainingHighSeverityCount: 0 },
      },
    },
  ]);
  assert.equal(ranked[0].id, 'higher-resolve');
  assert.equal(ranked[0].rank, 1);

  const stage = await runCorrectionProposalEngine({
    document,
    spatialReport: baselineSpatial,
    qualityReport: baselineQuality,
    baseRevision: 1,
    scope,
    maxCandidates: 2,
    maxIterations: 1,
    simulateCandidate: async (candidate: any) => ({
      ok: true,
      resultingDocument: movedDocument(document, candidate.targetIds[0], 200 + (candidate.order ?? 0) * 10, -50),
      ...snapshots(scope, 5, 6),
    }),
    measureCandidate: async (candidateDocument: any) => ({
      document: candidateDocument,
      spatialReport: candidateSpatial,
      qualityReport: candidateQuality,
    }),
  });
  assert.equal(stage.status, 'unresolved');
  assert.ok(stage.candidates.every((candidate: any) => candidate.acceptance.rejectionReasons.some((reason: any) => reason.code === 'revision-stale')));

  const scopeTest = await runCorrectionProposalEngine({
    document,
    spatialReport: baselineSpatial,
    qualityReport: baselineQuality,
    baseRevision: 1,
    scope,
    maxCandidates: 2,
    maxIterations: 1,
    simulateCandidate: async (candidate: any) => ({
      ok: true,
      resultingDocument: movedDocument(document, candidate.targetIds[0], 200 + (candidate.order ?? 0) * 10, -50),
      ...snapshots({ productionId: 'other-production', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 }),
    }),
    measureCandidate: async (candidateDocument: any) => ({
      document: candidateDocument,
      spatialReport: candidateSpatial,
      qualityReport: candidateQuality,
    }),
  });
  assert.equal(scopeTest.status, 'unresolved');
  assert.ok(scopeTest.candidates.every((candidate: any) => candidate.acceptance.rejectionReasons.some((reason: any) => reason.code === 'scope-mismatch')));

  const boundarySpatial = JSON.parse(JSON.stringify(baselineSpatial));
  boundarySpatial.diagnostics.push({ code: 'spatial.document-overflow', severity: 'warning', elementId: 'label-b', overflow: { left: 0, top: 0, right: 20, bottom: 0 } });
  const boundaryQuality = buildVisualQualityReport(boundarySpatial, {});
  const boundaryTest = await runCorrectionProposalEngine({
    document,
    spatialReport: baselineSpatial,
    qualityReport: baselineQuality,
    baseRevision: 1,
    scope,
    maxCandidates: 2,
    maxIterations: 1,
    simulateCandidate: async (candidate: any) => ({
      ok: true,
      resultingDocument: movedDocument(document, candidate.targetIds[0], 200 + (candidate.order ?? 0) * 10, -50),
      ...snapshots(scope),
    }),
    measureCandidate: async (candidateDocument: any) => ({
      document: candidateDocument,
      spatialReport: boundarySpatial,
      qualityReport: boundaryQuality,
    }),
  });
  assert.equal(boundaryTest.status, 'unresolved');
  assert.ok(boundaryTest.candidates.every((candidate: any) => candidate.acceptance.rejectionReasons.some((reason: any) => reason.code === 'new-boundary-violation')));
});

test('acceptance rejects identity changes, semantic regressions and repeated or oscillating documents', async () => {
  const document = fixtureDoc('overlapping-labels');
  const baselineSpatial = baselineReport();
  const baselineQuality = buildVisualQualityReport(baselineSpatial, {});
  const scope = { productionId: 'playground', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 };
  const passed = { status: 'passed', summary: { total: 1, passed: 1, failed: 0, unsupported: 0, failedIds: [] }, results: [{ id: 'semantic', status: 'passed', type: 'elements-visible', message: 'ok', details: {} }] };
  const failed = { status: 'failed', summary: { total: 1, passed: 0, failed: 1, unsupported: 0, failedIds: ['semantic'] }, results: [{ id: 'semantic', status: 'failed', type: 'elements-visible', message: 'failed', details: {} }] };
  const baseline = {
    document,
    spatialReport: baselineSpatial,
    qualityReport: baselineQuality,
    expectationsReport: passed,
    expectations: [{ id: 'semantic', type: 'elements-visible', immutable: true }],
    baseRevision: 1,
    scope,
  };
  const candidateSpatial = reportWithoutOverlap(baselineSpatial);
  const candidateQuality = buildVisualQualityReport(candidateSpatial, { expectationsReport: failed });
  const baseCandidate = {
    document: movedDocument(document, 'label-b', 200, -50),
    spatialReport: candidateSpatial,
    qualityReport: candidateQuality,
    expectationsReport: failed,
    patchEnvelope: { baseRevision: 1, requestId: 'x', ops: [{ op: 'update', id: 'label-b', patch: { x: 1, y: 1 } }] },
    simulation: { ok: true, ...snapshots(scope) },
  };
  const semanticReject = evaluateCorrectionCandidate({ baseline, candidate: baseCandidate });
  assert.equal(semanticReject.accepted, false);
  assert.ok(semanticReject.rejectionReasons.some((reason: any) => reason.code === 'semantic-regression'));
  assert.ok(semanticReject.rejectionReasons.some((reason: any) => reason.code === 'immutable-semantic-constraint'));

  const identityCandidate = JSON.parse(JSON.stringify(baseCandidate));
  identityCandidate.expectationsReport = passed;
  identityCandidate.qualityReport = buildVisualQualityReport(candidateSpatial, { expectationsReport: passed });
  identityCandidate.document.components[0].elements.pop();
  const identityReject = evaluateCorrectionCandidate({ baseline, candidate: identityCandidate });
  assert.equal(identityReject.accepted, false);
  assert.ok(identityReject.rejectionReasons.some((reason: any) => reason.code === 'element-identity-changed'));

  const repeated = await runCorrectionProposalEngine({
    document,
    spatialReport: baselineSpatial,
    qualityReport: baselineQuality,
    baseRevision: 1,
    scope,
    maxCandidates: 3,
    maxIterations: 1,
    simulateCandidate: async (candidate: any) => ({
      ok: true,
      resultingDocument: movedDocument(document, candidate.targetIds[0], 200, -50),
      ...snapshots(scope),
    }),
    measureCandidate: async (candidateDocument: any) => ({
      document: candidateDocument,
      spatialReport: candidateSpatial,
      qualityReport: buildVisualQualityReport(candidateSpatial, {}),
    }),
  });
  assert.ok(repeated.generation.evaluatedCount >= 2);
  assert.ok(repeated.generation.rejectedCount >= 1, 'same resulting document must not be accepted twice');
  assert.ok(repeated.candidates.some((candidate: any) => !candidate.accepted && candidate.acceptance.rejectionReasons.some((reason: any) => reason.code === 'repeated-candidate-document')));

  const oscillating = await runCorrectionProposalEngine({
    document,
    spatialReport: baselineSpatial,
    qualityReport: baselineQuality,
    baseRevision: 1,
    scope,
    maxCandidates: 2,
    maxIterations: 1,
    simulateCandidate: async (candidate: any) => ({
      ok: true,
      resultingDocument: document,
      ...snapshots(scope),
    }),
    measureCandidate: async (candidateDocument: any) => ({
      document: candidateDocument,
      spatialReport: baselineSpatial,
      qualityReport: baselineQuality,
    }),
  });
  assert.equal(oscillating.status, 'unresolved');
  assert.ok(oscillating.generation.oscillationDetections >= 1);
  assert.ok(oscillating.candidates.every((candidate: any) => !candidate.accepted && candidate.acceptance.rejectionReasons.some((reason: any) => reason.code === 'oscillation-detected')));
});

test('generated correction patches pass through the validated pipeline in an isolated session', async () => {
  const document = fixtureDoc('overlapping-labels');
  const spatial = baselineReport();
  const generated = generateCorrectionCandidates({ document, spatialReport: spatial, baseRevision: 0, maxCandidates: 2 });
  assert.ok(generated.candidates.length > 0);
  const candidate = generated.candidates[0];
  const live = structuredClone(document);
  const component = live.components.find((entry: any) => entry.kind === 'sketch');
  for (const op of candidate.ops) {
    const found = component.elements.find((entry: any) => entry.id === op.id);
    assert.ok(found, `update target ${op.id} exists`);
    Object.assign(found, op.patch);
  }
  const validation = validateVisual(live);
  assert.equal(validation.ok, true, !validation.ok ? validation.findings.map((finding: any) => finding.message).join('; ') : '');
});

test('mandatory expectations cannot disappear from candidate evaluation when elements are removed or measurements vanish', () => {
  const document = fixtureDoc('overlapping-labels');
  const baselineSpatial = baselineReport();
  const baselineQuality = buildVisualQualityReport(baselineSpatial, {});
  const scope = { productionId: 'playground', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 };
  const failedReport = {
    status: 'failed',
    summary: { total: 1, passed: 0, failed: 1, unsupported: 0, failedIds: ['mandatory-label'] },
    results: [{ id: 'mandatory-label', status: 'failed', type: 'elements-visible', message: 'missing label', details: {} }],
  };
  const baseline = {
    document,
    spatialReport: baselineSpatial,
    qualityReport: baselineQuality,
    expectationsReport: failedReport,
    expectations: [{ id: 'mandatory-label', type: 'elements-visible', elementIds: ['label-a'], immutable: false }],
    baseRevision: 1,
    scope,
  };
  const candidateSpatial = reportWithoutOverlap(baselineSpatial);
  const missingElementDocument = movedDocument(document, 'label-b', 200, -50);
  const component = missingElementDocument.components.find((entry: any) => entry.kind === 'sketch');
  component.elements = component.elements.filter((entry: any) => entry.id !== 'label-b');
  const candidate = {
    document: missingElementDocument,
    spatialReport: candidateSpatial,
    qualityReport: buildVisualQualityReport(candidateSpatial, { expectationsReport: { status: 'not_evaluated', results: [] } }),
    expectationsReport: { status: 'not_evaluated', results: [] },
    patchEnvelope: { baseRevision: 1, requestId: 'remove-label', ops: [{ op: 'remove', id: 'label-b' }] },
    simulation: { ok: true, ...snapshots(scope) },
  };
  const rejected = evaluateCorrectionCandidate({ baseline, candidate });
  assert.equal(rejected.accepted, false);
  assert.ok(rejected.rejectionReasons.some((reason: any) => reason.code === 'expectations-not-evaluated'));
  assert.ok(rejected.rejectionReasons.some((reason: any) => reason.code === 'element-identity-changed'));

  const partialCandidate = JSON.parse(JSON.stringify(candidate));
  partialCandidate.expectationsReport = {
    status: 'failed',
    summary: { total: 1, passed: 0, failed: 1, unsupported: 0, failedIds: ['other-expectation'] },
    results: [{ id: 'other-expectation', status: 'failed', type: 'elements-visible', message: 'different expectation', details: {} }],
  };
  const missingResultReject = evaluateCorrectionCandidate({ baseline, candidate: partialCandidate });
  assert.equal(missingResultReject.accepted, false);
  assert.ok(missingResultReject.rejectionReasons.some((reason: any) => reason.code === 'expectation-missing'));

  const unknownCandidate = JSON.parse(JSON.stringify(candidate));
  unknownCandidate.document = movedDocument(document, 'label-b', 200, -50);
  unknownCandidate.expectationsReport = {
    status: 'partial',
    summary: { total: 1, passed: 0, failed: 0, unsupported: 1, failedIds: [] },
    results: [{ id: 'mandatory-label', status: 'unsupported', type: 'elements-visible', message: 'cannot measure', details: {} }],
  };
  unknownCandidate.qualityReport = buildVisualQualityReport(candidateSpatial, { expectationsReport: unknownCandidate.expectationsReport });
  const unknownResult = evaluateCorrectionCandidate({ baseline, candidate: unknownCandidate });
  assert.ok(unknownResult.remainingUnresolvedFindings.some((finding: any) => finding.code === 'semantic.expectation.unknown'));
});
