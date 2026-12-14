import test from 'node:test';
import assert from 'node:assert/strict';
import { validateVisual } from '../server/visual.ts';
import { evaluateVisualIntent, evaluateIntentModifications } from '../scripts/canvas-studio/intent.js';
import { solarSystemV2Fixture } from './solar-system-v2.ts';

test('solar system v2 fixture validates, preserves prior examples and freezes one contract for before and after', () => {
  const fixture = solarSystemV2Fixture();
  assert.equal(validateVisual(fixture.document).ok, true);
  assert.equal(validateVisual(fixture.beforeDocument).ok, true);
  assert.equal(fixture.contract.schemaVersion, 1);
  assert.equal(Object.isFrozen(fixture.contract), true, 'contract must be deeply frozen');
  assert.equal(Object.isFrozen(fixture.contract.requiredElements), true);
  assert.equal(Object.isFrozen(fixture.expectations), true);
  assert.match(fixture.contractFingerprint, /^[0-9a-f]{8}$/);
  assert.match(fixture.expectationsFingerprint, /^[0-9a-f]{8}$/);
  assert.deepEqual(fixture.sampleTimesMs, [0, 900, 1800, 2700, 3600]);
  assert.deepEqual(fixture.sampleFractions.map((entry) => entry.label), ['0%', '25%', '50%', '75%', '100%']);

  const component = fixture.document.components.find((entry) => entry.kind === 'sketch');
  assert.ok(component && component.kind === 'sketch');
  const sun = component.elements.find((entry) => entry.id === 'sun');
  assert.ok(sun && sun.kind === 'group');
  assert.ok(sun.animate?.pivot);
  assert.ok(Number.isFinite(sun.animate?.scaleFrom) && Number.isFinite(sun.animate?.scaleTo));
  assert.notEqual(sun.animate?.scaleFrom, sun.animate?.scaleTo);
  const orbits = ['mercury-system', 'earth-system', 'mars-system'].map((id) => component.elements.find((entry) => entry.id === id));
  for (const orbit of orbits) {
    assert.ok(orbit && orbit.kind === 'group');
    assert.ok(orbit.animate?.orbit);
    assert.ok(Number.isFinite(orbit.animate?.repeatCount));
    assert.ok(orbit.animate!.repeatCount! <= 8);
  }
  const durations = orbits.map((orbit) => orbit!.animate!.durationMs);
  assert.equal(new Set(durations).size, 3, 'each planet must have a distinct illustrative orbital period');
  const allElements: any[] = [];
  const collect = (items: any[]) => {
    for (const item of items) {
      allElements.push(item);
      if (item.kind === 'group') collect(item.children || []);
    }
  };
  collect(component.elements);
  assert.ok(allElements.some((entry) => entry.id === 'planet-mercury'));
  assert.ok(allElements.some((entry) => entry.id === 'planet-earth'));
  assert.ok(allElements.some((entry) => entry.id === 'planet-mars'));
  const labels = ['label-sun', 'label-mercury', 'label-earth', 'label-mars'].map((id) => component.elements.find((entry) => entry.id === id));
  for (const label of labels) {
    assert.ok(label && label.kind === 'text');
  }
  const disclosure = component.elements.find((entry) => entry.id === 'disclosure');
  assert.ok(disclosure && disclosure.kind === 'text' && /not to scale/i.test(disclosure.text));

  const baselineEvaluation = evaluateVisualIntent({ document: fixture.beforeDocument, contract: fixture.contract, source: 'before-offline' });
  const correctedEvaluation = evaluateVisualIntent({ document: fixture.document, contract: fixture.contract, source: 'after-offline' });
  assert.equal(baselineEvaluation.contractFingerprint, correctedEvaluation.contractFingerprint);
  assert.equal(baselineEvaluation.contractFingerprint, fixture.contractFingerprint);
  const structuralCategories = new Set(['requiredElements', 'requiredLabels', 'requiredAnimationProperties']);
  for (const report of [baselineEvaluation, correctedEvaluation]) {
    const structural = report.results.filter((result: any) => structuralCategories.has(result.category));
    assert.ok(structural.length > 0);
    assert.ok(structural.every((result: any) => result.status === 'passed'), 'both drawings contain the same mandatory elements, labels and animation properties');
  }
  const modifications = evaluateIntentModifications({
    baselineDocument: fixture.beforeDocument,
    candidateDocument: fixture.document,
    contract: fixture.contract,
  });
  assert.equal(modifications.allowed, true, 'corrective label placement changes are allowed by the contract');
  assert.deepEqual([...modifications.changedElementIds].sort(), ['label-earth', 'label-mars', 'label-mercury', 'label-sun']);
});

test('solar system v2 negative examples fail the frozen intent contract when labels or animations are removed', () => {
  const fixture = solarSystemV2Fixture();
  const removedLabel = evaluateVisualIntent({ document: fixture.negativeExamples.removedLabel, contract: fixture.contract, source: 'removed-label' });
  assert.equal(removedLabel.status, 'failed');
  assert.ok(removedLabel.results.some((result: any) => result.category === 'requiredElements' && result.status === 'failed'));
  assert.ok(removedLabel.results.some((result: any) => result.category === 'requiredLabels' && result.status === 'failed'));
  assert.ok(removedLabel.results.some((result: any) => result.category === 'associations' && result.status === 'failed'));

  const removedAnimation = evaluateVisualIntent({ document: fixture.negativeExamples.removedAnimation, contract: fixture.contract, source: 'removed-animation' });
  assert.equal(removedAnimation.status, 'failed');
  assert.ok(removedAnimation.results.some((result: any) => result.category === 'requiredMotion' && result.status === 'failed'));
  assert.ok(removedAnimation.results.some((result: any) => result.category === 'requiredAnimationProperties' && result.status === 'failed'));
  const modificationCheck = evaluateIntentModifications({
    baselineDocument: fixture.document,
    candidateDocument: fixture.negativeExamples.removedAnimation,
    contract: fixture.contract,
  });
  assert.equal(modificationCheck.allowed, false);
  assert.ok(modificationCheck.violations.some((violation: any) => violation.code === 'intent.element-modification-not-allowed' || violation.code === 'intent.field-modification-not-allowed'));
});
