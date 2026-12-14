import test from 'node:test';
import assert from 'node:assert/strict';
import { renderVisual } from '../client/visual.js';
import { spatialFixtures, type SpatialFixture } from './spatial-fixtures.ts';
import {
  SPATIAL_REPORT_SCHEMA_VERSION,
  SPATIAL_REPORT_TYPE,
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
    'intentional-containment',
    'curved-paths',
    'multiple-components',
    'zoom-pan-invariance',
    'animated-crossings',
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
  assert.ok(fixtureById('objects-touching-boundaries').expected.diagnosticCodes?.includes('spatial.sketch-viewport-mismatch'));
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
  assert.equal(SPATIAL_REPORT_SCHEMA_VERSION, 1);
  assert.equal(SPATIAL_REPORT_TYPE, 'stagemind.canvas.spatial-inspection');
});
