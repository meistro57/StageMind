import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateScenario, executeScenario } from '../scripts/canvas-playground.ts';
import { correctedSolarSystemScenario, originalSolarFixtureUnchangedCheck } from './solar-system-corrected.ts';

test('corrected solar-system example validates, executes and preserves the original fixture', () => {
  const original = originalSolarFixtureUnchangedCheck();
  assert.equal(original.ok, true);
  assert.equal(original.earthTranslateOnly, true, 'original solar Earth must remain a horizontal-only translation');
  assert.equal(original.sunScalePresent, true, 'original solar Sun must retain its scale-origin problem fixture');

  const corrected = correctedSolarSystemScenario();
  const raw = JSON.parse(readFileSync(corrected.examplePath, 'utf8'));
  const validation = validateScenario(raw);
  assert.equal(validation.ok, true);
  assert.equal(corrected.sourceScenarioId, 'corrected-solar-system-example');
  const execution = executeScenario(validation.scenario);
  assert.ok(execution.approvedDocument);
  assert.deepEqual(execution.approvedDocument, corrected.document);
  const component = corrected.document.components.find((entry) => entry.kind === 'sketch');
  assert.ok(component && component.kind === 'sketch');
  const sun = component.elements.find((entry) => entry.id === 'sun');
  const pivot = component.elements.find((entry) => entry.id === 'earth-orbit');
  const orbit = component.elements.find((entry) => entry.id === 'orbit');
  assert.ok(sun && sun.kind === 'circle');
  if (sun.kind === 'circle') {
    assert.equal(sun.animate?.scaleFrom, undefined);
    assert.equal(sun.animate?.scaleTo, undefined);
    assert.equal(sun.animate?.opacityFrom, 0.82);
    assert.equal(sun.animate?.opacityTo, 1);
  }
  assert.ok(pivot && pivot.kind === 'group');
  if (pivot.kind === 'group') {
    assert.equal(pivot.animate?.rotateFrom, 0);
    assert.equal(pivot.animate?.rotateTo, 360);
    assert.ok(pivot.children.some((child) => child.id === 'planet-earth'));
  }
  assert.ok(orbit && orbit.kind === 'path');
  assert.equal(corrected.expectations.length, 14);
  assert.ok(Object.values(corrected.expectedOutcomes).every((status) => status === 'passed'));
  assert.ok(corrected.limitations.some((entry) => /transform-origin/.test(entry)));
  assert.ok(corrected.limitations.some((entry) => /schema extension/i.test(entry)));
});
