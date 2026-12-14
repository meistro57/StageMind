import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VISUAL_INTENT_SCHEMA_VERSION,
  VISUAL_INTENT_TYPE,
  evaluateIntentModifications,
  evaluateVisualIntent,
  freezeVisualIntent,
  validateVisualIntent,
} from '../scripts/canvas-studio/intent.js';
import { evaluateCorrectionCandidate } from '../scripts/canvas-studio/corrections.js';
import { buildVisualQualityReport } from '../scripts/canvas-studio/spatial.js';
import { spatialFixtures } from './spatial-fixtures.ts';

function fixtureDocument(id: string): any {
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
    ancestors: [],
    visibility: { visible: true, opacity: 1, fillVisible: true, strokeVisible: false, inside: true },
    confidence: 'measured',
    ...extra,
  };
}

function baselineSpatialReport(): any {
  return {
    schemaVersion: 2,
    reportType: 'stagemind.canvas.spatial-inspection',
    document: {
      id: 'fixture-overlapping-labels',
      authoredWidth: 500,
      width: 660,
      height: 280,
      documentArtboard: { x: 0, y: 0, width: 660, height: 280 },
    },
    coordinateSystem: {
      sketch: { artboards: [{ documentBounds: { x: 80, y: 40, width: 360, height: 180 } }] },
      document: { artboard: { x: 0, y: 0, width: 660, height: 280 } },
    },
    measurement: { confidenceSummary: { measuredElements: 2, approximateElements: 0, unsupportedElements: 0 } },
    elements: [
      element('text', 'label-a', { x: 120, y: 130, width: 150, height: 30 }, { key: 'labels:label-a' }),
      element('text', 'label-b', { x: 150, y: 142, width: 150, height: 30 }, { key: 'labels:label-b' }),
    ],
    relationships: [{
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
      uncertainty: ['text glyph geometry cannot be tested'],
    }],
    diagnostics: [
      { code: 'spatial.text-text-overlap', severity: 'warning', aId: 'label-a', bId: 'label-b', overlapBox: { x: 150, y: 142, width: 120, height: 18 }, exactIntersection: false },
    ],
    freeSpace: { minimumClearance: 12, method: 'occupancy-grid', bounds: { x: 0, y: 0, width: 660, height: 280 }, suggestedLabelRegions: [], candidateEmptyRegions: [], occupiedRegions: [], limitations: ['approximate'] },
  };
}

test('visual intent contracts validate strictly and freeze deeply', () => {
  const raw = {
    schemaVersion: VISUAL_INTENT_SCHEMA_VERSION,
    id: 'intent-probe',
    title: 'Intent probe',
    requiredElements: [{ requirementId: 'element-box', id: 'box', kind: 'rect' }],
    requiredLabels: [{ id: 'label-box', elementId: 'box', text: 'Box' }],
    immutableConstraints: ['element-box'],
  };
  const validated = validateVisualIntent(raw);
  assert.equal(validated.ok, true);
  assert.equal(validated.contract.requiredElements[0].immutable, true);
  const frozen = freezeVisualIntent(raw);
  assert.equal(Object.isFrozen(frozen), true);
  assert.equal(Object.isFrozen(frozen.requiredElements), true);
  assert.equal(frozen.schemaVersion, VISUAL_INTENT_SCHEMA_VERSION);
  assert.match(frozen.fingerprint, /^[0-9a-f]{8}$/);

  assert.equal(validateVisualIntent({ ...raw, schemaVersion: 99 }).ok, false);
  assert.equal(validateVisualIntent({ ...raw, requiredElements: [{ id: 'box', kind: 'iframe' }] }).ok, false);
  assert.equal(validateVisualIntent({ ...raw, immutableConstraints: ['missing-requirement'] }).ok, false);
  const duplicate = validateVisualIntent({
    ...raw,
    requiredLabels: [
      { id: 'same', elementId: 'box', text: 'A' },
      { id: 'same', elementId: 'box', text: 'B' },
    ],
  });
  assert.equal(duplicate.ok, false);
  assert.ok(duplicate.findings.some((finding: any) => finding.code === 'intent.duplicate_id'));
});

test('missing required elements, labels and properties fail while unsupported measurements report unknown', () => {
  const document = {
    version: 1,
    id: 'intent-document',
    width: 1280,
    components: [{
      kind: 'sketch',
      id: 'live',
      title: 'Intent document',
      illustrative: true,
      height: 400,
      elements: [
        { id: 'box', kind: 'rect', x: 20, y: 20, w: 100, h: 50, fill: 'accent' },
        { id: 'label', kind: 'text', x: 20, y: 100, text: 'Hello', size: 18 },
        { id: 'mover', kind: 'circle', cx: 200, cy: 100, r: 10, fill: 'ok', animate: { orbit: { cx: 200, cy: 100, rx: 80, ry: 30 }, durationMs: 1000 } },
      ],
    }],
  };
  const contract = freezeVisualIntent({
    schemaVersion: 1,
    id: 'intent-evaluation',
    title: 'Intent evaluation',
    requiredElements: [{ requirementId: 'element-box', id: 'box', kind: 'rect' }, { requirementId: 'element-mover', id: 'mover', kind: 'circle' }],
    requiredLabels: [{ id: 'label-hello', elementId: 'label', text: 'Hello' }],
    requiredAnimationProperties: [{ id: 'prop-orbit', elementId: 'mover', property: 'orbit' }],
    requiredMotion: [{ id: 'motion-orbit', elementId: 'mover', motionType: 'orbit' }],
    immutableConstraints: [{ id: 'immutable-box-present', type: 'elements-visible', elementIds: ['box'], immutable: true }],
  });
  const noTimeline = evaluateVisualIntent({ document, contract });
  assert.equal(noTimeline.status, 'unknown', 'measurement-dependent requirements must not silently pass');
  const motionResult = noTimeline.results.find((result: any) => result.id === 'motion-orbit');
  assert.equal(motionResult.status, 'unknown');
  const inline = noTimeline.results.find((result: any) => result.id === 'immutable-box-present');
  assert.equal(inline.status, 'unknown');
  assert.equal(noTimeline.results.find((result: any) => result.id === 'prop-orbit').status, 'passed');

  const missingBox = JSON.parse(JSON.stringify(document));
  missingBox.components[0].elements = missingBox.components[0].elements.filter((entry: any) => entry.id !== 'box');
  const failed = evaluateVisualIntent({ document: missingBox, contract });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.results.find((result: any) => result.id === 'element-box').status, 'failed');

  const missingProperty = JSON.parse(JSON.stringify(document));
  delete missingProperty.components[0].elements[2].animate.orbit;
  const failedProperty = evaluateVisualIntent({ document: missingProperty, contract });
  assert.equal(failedProperty.status, 'failed');
  assert.equal(failedProperty.results.find((result: any) => result.id === 'prop-orbit').status, 'failed');
  assert.equal(failedProperty.results.find((result: any) => result.id === 'motion-orbit').status, 'failed');

  const wrongText = JSON.parse(JSON.stringify(document));
  wrongText.components[0].elements[1].text = 'Goodbye';
  const failedText = evaluateVisualIntent({ document: wrongText, contract });
  assert.equal(failedText.results.find((result: any) => result.id === 'label-hello').status, 'failed');
});

test('allowed modifications, optional elements and immutable constraints constrain candidates explicitly', () => {
  const baseline = {
    version: 1,
    id: 'intent-mod',
    width: 1280,
    components: [{
      kind: 'sketch',
      id: 'live',
      title: 'Intent modifications',
      illustrative: true,
      height: 400,
      elements: [
        { id: 'required', kind: 'rect', x: 20, y: 20, w: 80, h: 40, fill: 'accent' },
        { id: 'label', kind: 'text', x: 20, y: 90, text: 'Label', size: 18 },
        { id: 'optional', kind: 'rect', x: 200, y: 20, w: 40, h: 40, fill: 'dim' },
      ],
    }],
  };
  const contract = freezeVisualIntent({
    schemaVersion: 1,
    id: 'intent-modification-contract',
    title: 'Modification contract',
    requiredElements: [{ requirementId: 'element-required', id: 'required', kind: 'rect' }],
    requiredLabels: [{ id: 'label-required', elementId: 'label', text: 'Label' }],
    optionalElements: ['optional'],
    allowedModifications: { elementIds: ['label'], fields: ['x', 'y'], allowAdd: false, allowRemove: false, allowOperations: ['update'] },
    immutableConstraints: ['element-required', 'label-required'],
  });
  const moved = JSON.parse(JSON.stringify(baseline));
  moved.components[0].elements[1].x = 60;
  const movedResult = evaluateIntentModifications({ baselineDocument: baseline, candidateDocument: moved, contract });
  assert.equal(movedResult.allowed, true);
  assert.deepEqual(movedResult.changedElementIds, ['label']);

  const removedRequired = JSON.parse(JSON.stringify(baseline));
  removedRequired.components[0].elements = removedRequired.components[0].elements.filter((entry: any) => entry.id !== 'required');
  const removedResult = evaluateIntentModifications({ baselineDocument: baseline, candidateDocument: removedRequired, contract });
  assert.equal(removedResult.allowed, false);
  assert.ok(removedResult.violations.some((violation: any) => violation.code === 'intent.remove-not-allowed'));

  const removedOptional = JSON.parse(JSON.stringify(baseline));
  removedOptional.components[0].elements = removedOptional.components[0].elements.filter((entry: any) => entry.id !== 'optional');
  const optionalResult = evaluateIntentModifications({ baselineDocument: baseline, candidateDocument: removedOptional, contract });
  assert.equal(optionalResult.allowed, true, 'explicitly optional elements may be removed');

  const added = JSON.parse(JSON.stringify(baseline));
  added.components[0].elements.push({ id: 'added', kind: 'circle', cx: 300, cy: 300, r: 10, fill: 'ok' });
  const addedResult = evaluateIntentModifications({ baselineDocument: baseline, candidateDocument: added, contract });
  assert.equal(addedResult.allowed, false);
  assert.ok(addedResult.violations.some((violation: any) => violation.code === 'intent.add-not-allowed'));

  const changedField = JSON.parse(JSON.stringify(baseline));
  changedField.components[0].elements[1].text = 'Changed';
  const fieldResult = evaluateIntentModifications({ baselineDocument: baseline, candidateDocument: changedField, contract });
  assert.equal(fieldResult.allowed, false);
  assert.ok(fieldResult.violations.some((violation: any) => violation.code === 'intent.field-modification-not-allowed'));
});

test('correction proposals preserve mandatory intent even when removing a feature improves the quality score', () => {
  const document = fixtureDocument('overlapping-labels');
  const baselineSpatial = baselineSpatialReport();
  const baselineQuality = buildVisualQualityReport(baselineSpatial, {});
  const contract = freezeVisualIntent({
    schemaVersion: 1,
    id: 'correction-intent',
    title: 'Correction intent',
    requiredElements: [
      { requirementId: 'element-label-a', id: 'label-a', kind: 'text' },
      { requirementId: 'element-label-b', id: 'label-b', kind: 'text' },
    ],
    requiredLabels: [
      { id: 'label-a-text', elementId: 'label-a', text: 'OVERLAP ONE' },
      { id: 'label-b-text', elementId: 'label-b', text: 'OVERLAP TWO' },
    ],
    allowedModifications: { elementIds: ['label-a', 'label-b'], fields: ['x', 'y'], allowAdd: false, allowRemove: false, allowOperations: ['update'] },
    immutableConstraints: ['element-label-a', 'element-label-b', 'label-a-text', 'label-b-text'],
  });
  const scope = { productionId: 'playground', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 };
  const baseline = {
    document,
    spatialReport: baselineSpatial,
    qualityReport: baselineQuality,
    baseRevision: 1,
    scope,
    intentContract: contract,
  };

  const removedDocument = JSON.parse(JSON.stringify(document));
  removedDocument.components[0].elements = removedDocument.components[0].elements.filter((entry: any) => entry.id !== 'label-b');
  const removedSpatial = baselineSpatialReport();
  removedSpatial.elements = removedSpatial.elements.filter((entry: any) => entry.id !== 'label-b');
  removedSpatial.relationships = [];
  removedSpatial.diagnostics = [];
  const removedQuality = buildVisualQualityReport(removedSpatial, {});
  const removedRemoval = evaluateCorrectionCandidate({
    baseline,
    candidate: {
      document: removedDocument,
      spatialReport: removedSpatial,
      timelineReport: null,
      expectationsReport: null,
      qualityReport: removedQuality,
      patchEnvelope: { baseRevision: 1, requestId: 'remove-label', ops: [{ op: 'remove', id: 'label-b' }] },
      simulation: { ok: true, beforeSnapshot: { approvedRevision: 1, pendingRevision: null, scope }, snapshot: { approvedRevision: 1, pendingRevision: 2, scope } },
    },
  });
  assert.equal(removedRemoval.accepted, false, 'removing a required label must not be accepted even when it clears the overlap');
  assert.ok(removedRemoval.rejectionReasons.some((reason: any) => reason.code === 'intent-constraint-failed'));
  assert.ok(removedRemoval.rejectionReasons.some((reason: any) => reason.code === 'intent-modification-not-allowed'));
  assert.ok(removedRemoval.rejectionReasons.some((reason: any) => reason.code === 'element-identity-changed'));

  const movedDocument = JSON.parse(JSON.stringify(document));
  movedDocument.components[0].elements[1].x += 210;
  movedDocument.components[0].elements[1].y = 70;
  const movedSpatial = baselineSpatialReport();
  movedSpatial.relationships = [];
  movedSpatial.diagnostics = [];
  movedSpatial.elements[1].document.x += 210;
  movedSpatial.elements[1].document.y = 70;
  movedSpatial.elements[1].document.center = { x: movedSpatial.elements[1].document.x + 75, y: 85 };
  const movedQuality = buildVisualQualityReport(movedSpatial, {});
  const movedResult = evaluateCorrectionCandidate({
    baseline,
    candidate: {
      document: movedDocument,
      spatialReport: movedSpatial,
      timelineReport: null,
      expectationsReport: null,
      qualityReport: movedQuality,
      patchEnvelope: { baseRevision: 1, requestId: 'move-label', ops: [{ op: 'update', id: 'label-b', patch: { x: 280, y: 70 } }] },
      simulation: { ok: true, beforeSnapshot: { approvedRevision: 1, pendingRevision: null, scope }, snapshot: { approvedRevision: 1, pendingRevision: 2, scope } },
    },
  });
  assert.equal(movedResult.accepted, true, JSON.stringify(movedResult.rejectionReasons));
  assert.equal(movedResult.intentPreservation.status, 'passed');
  assert.equal(movedResult.intentPreservation.modifications.allowed, true);
});
