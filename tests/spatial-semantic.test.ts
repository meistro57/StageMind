import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateSpatialExpectations } from '../scripts/canvas-studio/spatial.js';

const live = 'live';

function frameElement(id: string, center: { x: number; y: number }, extra: any = {}): any {
  const width = extra.width ?? 10;
  const height = extra.height ?? 10;
  return {
    key: `${live}:${id}`,
    id,
    componentId: live,
    kind: extra.kind ?? 'circle',
    center: { x: center.x, y: center.y },
    document: {
      x: center.x - width / 2,
      y: center.y - height / 2,
      width,
      height,
      center: { x: center.x, y: center.y },
      corners: [
        { x: center.x - width / 2, y: center.y - height / 2 },
        { x: center.x + width / 2, y: center.y - height / 2 },
        { x: center.x + width / 2, y: center.y + height / 2 },
        { x: center.x - width / 2, y: center.y + height / 2 },
      ],
    },
    visibility: { visible: true, opacity: 1, fillVisible: true, strokeVisible: false, fullyInsideDocumentViewport: true },
    confidence: 'measured',
    ancestors: [],
    ...extra,
  };
}

function syntheticTimeline(points: any[], frames: any[]): any {
  const length = points.reduce((total: number, point: any, index: number) => index === 0 ? 0 : total + Math.hypot(point[0] - points[index - 1][0], point[1] - points[index - 1][1]), 0);
  return {
    schemaVersion: 1,
    reportType: 'stagemind.canvas.spatial-timeline',
    document: { id: 'semantic-fixture', documentArtboard: { x: 0, y: 0, width: 1440, height: 480 } },
    frames: frames.map((frame: any, index: number) => ({
      index,
      timeMs: frame.timeMs,
      elements: frame.elements.map((entry: any) => frameElement(entry.id, entry.center, entry.extra || {})),
      diagnostics: [],
      relationships: [],
    })),
    pathGeometry: [{
      key: `${live}:path`,
      id: 'path',
      componentId: live,
      kind: 'path',
      points,
      length,
      sampleCount: points.length,
    }],
    trajectories: [],
  };
}

function evaluate(timeline: any, expectations: any[]): { report: any; byId: Map<string, any> } {
  const report = evaluateSpatialExpectations(timeline, expectations, { source: 'semantic-test' });
  return { report, byId: new Map(report.results.map((result: any) => [result.id, result])) };
}

function linePath(x1 = 0, y1 = 50, x2 = 100, y2 = 50) {
  return Array.from({ length: 21 }, (_, index) => [x1 + ((x2 - x1) * index) / 20, y1 + ((y2 - y1) * index) / 20]);
}

function ellipsePath(cx = 100, cy = 100, rx = 60, ry = 25) {
  return Array.from({ length: 97 }, (_, index) => {
    const angle = (Math.PI * 2 * index) / 96;
    return [cx + rx * Math.cos(angle), cy + ry * Math.sin(angle)];
  });
}

function circlePath(cx = 100, cy = 100, radius = 40) {
  return Array.from({ length: 65 }, (_, index) => {
    const angle = (Math.PI * 2 * index) / 64;
    return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
  });
}

function lineFrames(positions: number[]): any[] {
  return positions.map((position: number, index: number) => ({
    timeMs: positions.length === 1 ? 0 : (index * 1000) / (positions.length - 1),
    elements: [{ id: 'dot', center: { x: position, y: 50 } }],
  }));
}

const pathExpectations = [
  { id: 'proximity', type: 'element-path-proximity', elementId: 'dot', pathElementId: 'path', tolerance: 2 },
  { id: 'progress', type: 'element-path-progress', elementId: 'dot', pathElementId: 'path', expectedDirection: 'forward' },
  { id: 'coverage', type: 'element-path-coverage', elementId: 'dot', pathElementId: 'path', traversalMode: 'partial', minCoverageFraction: 0.5 },
  { id: 'direction', type: 'element-direction-of-travel', elementId: 'dot', axis: 'x', expectedDirection: 'positive', minDisplacement: 10 },
  { id: 'continuity', type: 'element-motion-continuity', elementId: 'dot', maxStepDistance: 25 },
  { id: 'completion', type: 'element-path-completion', elementId: 'dot', pathElementId: 'path', traversalMode: 'complete' },
];

test('stationary object sitting on a path passes proximity but not orbital motion expectations', () => {
  const timeline = syntheticTimeline(linePath(), lineFrames([50, 50, 50]));
  const { report, byId } = evaluate(timeline, [
    ...pathExpectations,
    { id: 'angular', type: 'element-angular-displacement', elementId: 'dot', referencePoint: { x: 0, y: 50 }, expectedDirection: 'clockwise', minDegrees: 10 },
  ]);
  assert.equal(byId.get('proximity')?.status, 'passed');
  assert.equal(byId.get('continuity')?.status, 'passed');
  assert.equal(byId.get('progress')?.status, 'failed');
  assert.equal(byId.get('coverage')?.status, 'failed');
  assert.equal(byId.get('direction')?.status, 'failed');
  assert.equal(byId.get('angular')?.status, 'failed');
  assert.equal(byId.get('completion')?.status, 'failed');
  assert.equal(report.summary.failedIds.includes('proximity'), false);
});

test('horizontal translation near an ellipse does not satisfy path coverage or completion', () => {
  const positions = [85, 92.5, 100, 107.5, 115];
  const frames = positions.map((x: number, index: number) => ({
    timeMs: index * 250,
    elements: [{ id: 'dot', center: { x, y: 120 } }],
  }));
  const timeline = syntheticTimeline(ellipsePath(), frames);
  const { report, byId } = evaluate(timeline, [
    { id: 'proximity', type: 'element-path-proximity', elementId: 'dot', pathElementId: 'path', tolerance: 6 },
    { id: 'progress', type: 'element-path-progress', elementId: 'dot', pathElementId: 'path', expectedDirection: 'forward', minAbsProgressDelta: 0.3 },
    { id: 'coverage', type: 'element-path-coverage', elementId: 'dot', pathElementId: 'path', traversalMode: 'complete' },
    { id: 'direction', type: 'element-direction-of-travel', elementId: 'dot', axis: 'x', expectedDirection: 'positive', minDisplacement: 20 },
    { id: 'continuity', type: 'element-motion-continuity', elementId: 'dot', maxStepDistance: 25 },
    { id: 'completion', type: 'element-path-completion', elementId: 'dot', pathElementId: 'path', traversalMode: 'complete' },
  ]);
  assert.equal(byId.get('proximity')?.status, 'passed');
  assert.equal(byId.get('continuity')?.status, 'passed');
  assert.equal(byId.get('direction')?.status, 'passed');
  assert.equal(byId.get('progress')?.status, 'failed');
  assert.equal(byId.get('coverage')?.status, 'failed');
  assert.equal(byId.get('completion')?.status, 'failed');
  assert.equal(report.summary.passed, 3);
});

test('oscillation over a small path segment fails progress, coverage and completion', () => {
  const timeline = syntheticTimeline(linePath(), lineFrames([40, 50, 60, 50, 40]));
  const { byId } = evaluate(timeline, pathExpectations);
  assert.equal(byId.get('proximity')?.status, 'passed');
  assert.equal(byId.get('continuity')?.status, 'passed');
  assert.equal(byId.get('progress')?.status, 'failed');
  assert.equal(byId.get('coverage')?.status, 'failed');
  assert.equal(byId.get('direction')?.status, 'failed');
  assert.equal(byId.get('completion')?.status, 'failed');
});

test('movement in the wrong direction fails direction and path completion expectations', () => {
  const timeline = syntheticTimeline(linePath(), lineFrames([80, 70, 60, 50, 40]));
  const { byId } = evaluate(timeline, [
    ...pathExpectations,
    { id: 'reverse-progress', type: 'element-path-progress', elementId: 'dot', pathElementId: 'path', expectedDirection: 'reverse' },
  ]);
  assert.equal(byId.get('proximity')?.status, 'passed');
  assert.equal(byId.get('continuity')?.status, 'passed');
  assert.equal(byId.get('progress')?.status, 'failed');
  assert.equal(byId.get('direction')?.status, 'failed');
  assert.equal(byId.get('completion')?.status, 'failed');
  assert.equal(byId.get('reverse-progress')?.status, 'passed');
});

test('counterclockwise circular motion fails clockwise angular and forward progress expectations', () => {
  const frames = [0, -90, -180, -270, -360].map((degrees, index) => {
    const radians = (degrees * Math.PI) / 180;
    return {
      timeMs: index * 250,
      elements: [{ id: 'dot', center: { x: 100 + 40 * Math.cos(radians), y: 100 + 40 * Math.sin(radians) } }],
    };
  });
  const timeline = syntheticTimeline(circlePath(), frames);
  const { byId } = evaluate(timeline, [
    { id: 'proximity', type: 'element-path-proximity', elementId: 'dot', pathElementId: 'path', tolerance: 1 },
    { id: 'angular-wrong', type: 'element-angular-displacement', elementId: 'dot', referencePoint: { x: 100, y: 100 }, expectedDirection: 'clockwise', minDegrees: 300 },
    { id: 'progress-wrong', type: 'element-path-progress', elementId: 'dot', pathElementId: 'path', expectedDirection: 'forward', minAbsProgressDelta: 0.8 },
  ]);
  assert.equal(byId.get('proximity')?.status, 'passed');
  assert.equal(byId.get('angular-wrong')?.status, 'failed');
  assert.equal(byId.get('progress-wrong')?.status, 'failed');
});

test('motion ending before required coverage fails coverage and traversal completion', () => {
  const timeline = syntheticTimeline(linePath(), lineFrames([0, 20, 40, 60]));
  const { byId } = evaluate(timeline, [
    { id: 'proximity', type: 'element-path-proximity', elementId: 'dot', pathElementId: 'path', tolerance: 2 },
    { id: 'progress', type: 'element-path-progress', elementId: 'dot', pathElementId: 'path', expectedDirection: 'forward' },
    { id: 'progress-target', type: 'element-path-progress', elementId: 'dot', pathElementId: 'path', minEndProgress: 0.8 },
    { id: 'coverage', type: 'element-path-coverage', elementId: 'dot', pathElementId: 'path', traversalMode: 'partial', minCoverageFraction: 0.8 },
    { id: 'completion', type: 'element-path-completion', elementId: 'dot', pathElementId: 'path', traversalMode: 'complete' },
    { id: 'continuity', type: 'element-motion-continuity', elementId: 'dot', maxStepDistance: 25 },
  ]);
  assert.equal(byId.get('proximity')?.status, 'passed');
  assert.equal(byId.get('continuity')?.status, 'passed');
  assert.equal(byId.get('progress')?.status, 'passed');
  assert.equal(byId.get('progress-target')?.status, 'failed');
  assert.equal(byId.get('coverage')?.status, 'failed');
  assert.equal(byId.get('completion')?.status, 'failed');
});

test('teleportation between valid path positions is detected where sampling allows', () => {
  const timeline = syntheticTimeline(linePath(), lineFrames([0, 100]));
  const { byId } = evaluate(timeline, pathExpectations);
  assert.equal(byId.get('proximity')?.status, 'passed');
  assert.equal(byId.get('continuity')?.status, 'failed');
  assert.equal(byId.get('coverage')?.status, 'failed');
  assert.equal(byId.get('completion')?.status, 'failed');
  assert.equal(byId.get('direction')?.status, 'passed');
  const coverage = byId.get('coverage');
  assert.ok(coverage?.details.coverageFraction < 0.5);
  assert.equal(coverage?.details.nonInterpolatedJumps.length, 1);
});

test('complete circular traversal passes coverage, completion, angular displacement and continuity', () => {
  const frames = [0, 90, 180, 270, 360].map((degrees, index) => {
    const radians = (degrees * Math.PI) / 180;
    return {
      timeMs: index * 250,
      elements: [{ id: 'dot', center: { x: 100 + 40 * Math.cos(radians), y: 100 + 40 * Math.sin(radians) } }],
    };
  });
  const timeline = syntheticTimeline(circlePath(), frames);
  const { report, byId } = evaluate(timeline, [
    { id: 'proximity', type: 'element-path-proximity', elementId: 'dot', pathElementId: 'path', tolerance: 1 },
    { id: 'progress', type: 'element-path-progress', elementId: 'dot', pathElementId: 'path', expectedDirection: 'forward', minAbsProgressDelta: 0.9 },
    { id: 'coverage', type: 'element-path-coverage', elementId: 'dot', pathElementId: 'path', traversalMode: 'complete' },
    { id: 'completion', type: 'element-traversal-completion', elementId: 'dot', pathElementId: 'path', traversalMode: 'complete', expectedDirection: 'forward' },
    { id: 'angular', type: 'element-angular-displacement', elementId: 'dot', referencePoint: { x: 100, y: 100 }, expectedDirection: 'clockwise', minDegrees: 330, maxDegrees: 400 },
    { id: 'continuity', type: 'element-motion-continuity', elementId: 'dot', maxStepDistance: 100 },
  ]);
  for (const result of report.results) assert.equal(result.status, 'passed', `${result.id}: ${result.message}`);
  assert.equal(byId.get('angular')?.details.direction, 'clockwise');
  assert.ok(Math.abs(byId.get('angular')?.details.totalSignedDegrees - 360) < 1);
  assert.ok(byId.get('coverage')?.details.coverageFraction >= 0.95);
});

test('scale-centre expectation detects displacement during scaling and passes with stationary centre', () => {
  const movingFrames = [0, 500, 1000].map((timeMs, index) => ({
    timeMs,
    elements: [{ id: 'sun', center: { x: 100 + index * 4, y: 100 }, width: 60 + index * 4, height: 60 + index * 4 }],
  }));
  const timeline = syntheticTimeline(linePath(), movingFrames);
  timeline.trajectories = [{
    key: `${live}:sun`,
    id: 'sun',
    componentId: live,
    kind: 'circle',
    samples: movingFrames.map((frame) => ({ timeMs: frame.timeMs, center: frame.elements[0].center })),
    scaleAnimation: { present: true, changing: true, minScale: 0.92, maxScale: 1.08, sources: [`${live}:sun`] },
    sizeRange: { changed: true },
  }];
  const moving = evaluate(timeline, [
    { id: 'scale-centre', type: 'element-scale-centre-stable', elementId: 'sun', expectedCenter: { x: 100, y: 100 }, tolerance: 1 },
  ]);
  assert.equal(moving.byId.get('scale-centre')?.status, 'failed');

  timeline.frames = [0, 500, 1000].map((timeMs, index) => ({
    index,
    timeMs,
    elements: [{ ...frameElement('sun', { x: 100, y: 100 }), width: 60 + index * 4, height: 60 + index * 4 }],
  }));
  timeline.trajectories[0].samples = timeline.frames.map((frame: any) => ({ timeMs: frame.timeMs, center: { x: 100, y: 100 } }));
  const stable = evaluate(timeline, [
    { id: 'scale-centre', type: 'element-scale-centre-stable', elementId: 'sun', expectedCenter: { x: 100, y: 100 }, tolerance: 1 },
  ]);
  assert.equal(stable.byId.get('scale-centre')?.status, 'passed');
});
