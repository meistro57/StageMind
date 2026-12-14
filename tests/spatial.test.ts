import test from 'node:test';
import assert from 'node:assert/strict';
import { renderVisual } from '../client/visual.js';
import { spatialFixtures, type SpatialFixture } from './spatial-fixtures.ts';
import {
  analyzeFreeSpace,
  buildVisualQualityReport,
  evaluateSpatialExpectations,
  hitTestSpatialPoint,
  SPATIAL_QUALITY_REPORT_SCHEMA_VERSION,
  SPATIAL_QUALITY_REPORT_TYPE,
  SPATIAL_REPORT_SCHEMA_VERSION,
  SPATIAL_REPORT_TYPE,
  SPATIAL_TIMELINE_SCHEMA_VERSION,
  SPATIAL_TIMELINE_TYPE,
} from '../scripts/canvas-studio/spatial.js';

function fixtureById(id: string): SpatialFixture {
  const found = spatialFixtures().find((fixture) => fixture.id === id);
  assert.ok(found, `missing spatial fixture ${id}`);
  return found;
}

test('spatial fixtures cover required geometry and diagnostics scenarios', () => {
  const fixtures = spatialFixtures();
  const ids = fixtures.map((fixture) => fixture.id);
  assert.equal(new Set(ids).size, fixtures.length);
  for (const required of [
    'overlapping-labels',
    'rotated-rectangles',
    'nested-transformed-groups',
    'oversized-text',
    'objects-touching-boundaries',
    'coordinate-boundary-repair',
    'wide-sketch-document',
    'intentional-containment',
    'curved-paths',
    'multiple-components',
    'zoom-pan-invariance',
    'animated-crossings',
    'hollow-ellipse-containment',
    'filled-region-overlap',
  ]) {
    assert.ok(ids.includes(required), `missing fixture ${required}`);
  }
  for (const fixture of fixtures) {
    assert.ok(fixture.document.components.length >= 1);
    assert.ok(fixture.title.length > 0);
    assert.ok(fixture.description.length > 0);
  }
});

test('spatial fixtures render deterministically and preserve reduced motion', () => {
  for (const fixture of spatialFixtures()) {
    const animated = renderVisual(fixture.document);
    const animatedAgain = renderVisual(fixture.document);
    const reduced = renderVisual(fixture.document, { reducedMotion: true });
    assert.equal(animated, animatedAgain, `${fixture.id} must render deterministically`);
    assert.match(animated, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.match(animated, /class="visual-scene"/);
    assert.doesNotMatch(animated, /data-overlay/, 'spatial overlays must not be part of production visuals');
    if (fixture.id === 'animated-crossings') {
      assert.match(animated, /<animateTransform/);
      assert.doesNotMatch(reduced, /<animate/);
    }
  }
});

test('spatial fixtures carry explicit expected diagnostic and animation metadata', () => {
  assert.ok(fixtureById('overlapping-labels').expected.diagnosticCodes?.includes('spatial.text-text-overlap'));
  const boundary = fixtureById('objects-touching-boundaries');
  assert.equal(boundary.expected.renderedWidth, 660);
  assert.equal(boundary.expected.renderedHeight, 280);
  assert.deepEqual(boundary.expected.diagnosticCodes, []);
  assert.equal(fixtureById('wide-sketch-document').expected.renderedWidth, 860);
  assert.ok(fixtureById('intentional-containment').expected.relationshipTypes?.includes('contains'));
  assert.ok(fixtureById('curved-paths').expected.relationshipTypes?.includes('object-overlap'));
  const crossings = fixtureById('animated-crossings');
  assert.equal(crossings.expected.animationSamples?.length, 3);
  assert.deepEqual(crossings.expected.animationSamples?.map((sample) => sample.timeMs), [0, 500, 1000]);
  const multi = fixtureById('multiple-components');
  assert.equal(multi.document.components.length, 3);
  assert.equal(multi.document.components.filter((component) => component.kind === 'sketch').length, 2);
  const nested = fixtureById('nested-transformed-groups');
  const sketch = nested.document.components[0];
  assert.equal(sketch.kind, 'sketch');
  if (sketch.kind === 'sketch') {
    assert.equal(sketch.elements[0]?.kind, 'group');
  }
});

test('spatial report constants are versioned and machine-readable', () => {
  assert.equal(SPATIAL_REPORT_SCHEMA_VERSION, 2);
  assert.equal(SPATIAL_REPORT_TYPE, 'stagemind.canvas.spatial-inspection');
  assert.equal(SPATIAL_TIMELINE_SCHEMA_VERSION, 1);
  assert.equal(SPATIAL_TIMELINE_TYPE, 'stagemind.canvas.spatial-timeline');
  assert.equal(SPATIAL_QUALITY_REPORT_SCHEMA_VERSION, 1);
  assert.equal(SPATIAL_QUALITY_REPORT_TYPE, 'stagemind.canvas.visual-quality');
});

test('coordinate repair frames sketches inside the rendered viewport without scaling authored coordinates', () => {
  const boundary = fixtureById('coordinate-boundary-repair');
  const svg = renderVisual(boundary.document);
  assert.match(svg, /<svg[^>]*width="660"[^>]*height="280"[^>]*viewBox="0 0 660 280"/);
  assert.match(svg, /<g transform="translate\(80,40\)">/);
  assert.match(svg, /x="440" y="80" width="60" height="60"/);
  const wide = fixtureById('wide-sketch-document');
  const wideSvg = renderVisual(wide.document);
  assert.match(wideSvg, /<svg[^>]*width="860"[^>]*height="330"[^>]*viewBox="0 0 860 330"/);
  assert.match(wideSvg, /<g transform="translate\(80,40\)">/);
  assert.match(wideSvg, /x="650" y="100" width="50" height="50"/);
  assert.doesNotMatch(wideSvg, /scale\(/);
});

function syntheticReport() {
  const box = (x: number, y: number, width: number, height: number) => ({
    x,
    y,
    width,
    height,
    corners: [
      { x, y },
      { x: x + width, y },
      { x: x + width, y: y + height },
      { x, y: y + height },
    ],
    center: { x: x + width / 2, y: y + height / 2 },
  });
  const element = (key: string, id: string, kind: string, x: number, y: number, width: number, height: number) => ({
    key,
    id,
    kind,
    componentId: 'fixture',
    document: box(x, y, width, height),
    local: { x, y, width, height },
    viewport: box(x, y, width, height),
    center: { x: x + width / 2, y: y + height / 2 },
    width,
    height,
    ancestors: [],
    nearby: [],
    text: kind === 'text' ? { content: id, fontSize: 16, anchor: 'start', computedTextLength: width, computedTextLengthSupported: true, bboxWidth: width, bboxHeight: height } : null,
    stroke: kind === 'text' ? null : { hasStroke: true, width: 2, halfStroke: 1, adjustedDocumentBounds: { x: x - 1, y: y - 1, width: width + 2, height: height + 2 }, confidence: 'approximate' },
    path: null,
    visibility: { opacity: 1, visible: true, fullyInsideDocumentViewport: true, strokeVisible: true, fillVisible: true },
    confidence: 'measured',
    limitations: [],
  });
  const elements = [
    element('fixture:box', 'box', 'rect', 10, 10, 30, 30),
    element('fixture:label', 'label', 'text', 60, 12, 40, 16),
  ];
  return {
    schemaVersion: 2,
    reportType: SPATIAL_REPORT_TYPE,
    document: {
      id: 'synthetic',
      revision: 1,
      source: 'approved',
      authoredWidth: 200,
      width: 200,
      height: 100,
      componentCount: 1,
      sketchComponentCount: 1,
      documentArtboard: { x: 0, y: 0, width: 200, height: 100 },
    },
    coordinateSystem: {
      units: 'SVG user units',
      document: { artboard: { x: 0, y: 0, width: 200, height: 100 }, viewBox: { x: 0, y: 0, width: 200, height: 100 } },
      viewport: { svgScreenMatrix: [1, 0, 0, 1, 0, 0] },
    },
    measurement: { confidenceSummary: { measuredElements: 2, approximateElements: 0, unsupportedElements: 0 } },
    elements,
    relationships: [],
    diagnostics: [],
    availableSpace: { contentBounds: { x: 10, y: 10, width: 90, height: 30 }, margins: null },
  } as unknown as Record<string, any>;
}

test('read-only free space and hit testing expose approximate placement data', () => {
  const report = syntheticReport();
  const freeSpace = analyzeFreeSpace(report, { minimumClearance: 5 });
  assert.equal(freeSpace.approximate, true);
  assert.ok(freeSpace.candidateEmptyRegions.length > 0);
  assert.ok(Array.isArray(freeSpace.suggestedLabelRegions));
  const hit = hitTestSpatialPoint(report, { x: 20, y: 20 });
  assert.equal(hit.topCandidate.id, 'box');
  assert.equal(hit.nearestObject.distance, 0);
  assert.equal(hit.exactShapeHitTest, false);
  const miss = hitTestSpatialPoint(report, { x: 150, y: 80 });
  assert.equal(miss.topCandidate, null);
  assert.ok(miss.nearestObject.distance > 0);
});

test('quality report consolidates geometry, animation, placement, semantics and suggested actions', () => {
  const report = syntheticReport();
  const timeline = {
    schemaVersion: 1,
    reportType: SPATIAL_TIMELINE_TYPE,
    sampling: {
      durationMs: 1000,
      sampleCount: 2,
      sampleTimesMs: [0, 1000],
      coverage: { type: 'sampled', mathematicallyGuaranteed: false, note: 'sampled only' },
    },
    animation: { mode: 'animated', trajectoryScope: 'sampled-frame-sequence' },
    diagnostics: [
      { code: 'trajectory.scale-origin-displacement', severity: 'warning', confidence: 'sampled', elementId: 'box', message: 'scale moved' },
    ],
    trajectories: [],
    scaleOriginDisplacements: [{ id: 'box' }],
    timeIndexedCollisions: [],
    textObjectSeparationChanges: [],
  };
  const expectations = evaluateSpatialExpectations({
    frames: [
      { timeMs: 0, elements: report.elements },
      { timeMs: 1000, elements: report.elements },
    ],
    pathGeometry: [],
    document: report.document,
    coordinateSystem: report.coordinateSystem,
  } as unknown as Record<string, unknown>, [
    { id: 'label-stable', type: 'element-centre-stable', elementId: 'label', expectedCenter: { x: 0, y: 0 }, tolerance: 1 },
  ]);
  const freeSpace = analyzeFreeSpace(report);
  const quality = buildVisualQualityReport({ ...report, freeSpace }, { timelineReport: timeline, expectationsReport: expectations, hitTest: hitTestSpatialPoint(report, { x: 20, y: 20 }) });
  assert.equal(quality.schemaVersion, 1);
  assert.equal(quality.reportType, SPATIAL_QUALITY_REPORT_TYPE);
  assert.equal(quality.document.id, 'synthetic');
  assert.equal(quality.semanticExpectations.status, 'failed');
  assert.equal(quality.semanticExpectationFailures.length, 1);
  assert.ok(Array.isArray(quality.suggestedCorrectiveActions));
  assert.ok(quality.suggestedCorrectiveActions.every((action: any) => action.automatic === false));
  assert.equal(quality.animationSampling.coverage.mathematicallyGuaranteed, false);
  assert.ok(quality.availablePlacementRegions);
  assert.equal(quality.measurementConfidence.freeSpace, 'approximate occupancy grid');
});
