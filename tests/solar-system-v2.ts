import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateScenario, executeScenario } from '../scripts/canvas-playground.ts';
import { freezeVisualIntent, visualIntentFingerprint } from '../scripts/canvas-studio/intent.js';
import type { VisualDocument } from '../server/visual.ts';

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

function loadScenarioDocument(path: string): VisualDocument {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  const validation = validateScenario(raw);
  if (!validation.ok) {
    throw new Error(`Solar system v2 scenario failed validation: ${validation.findings.map((finding) => `${finding.code}: ${finding.message}`).join('; ')}`);
  }
  const execution = executeScenario(validation.scenario);
  if (!execution.approvedDocument) throw new Error(`Solar system v2 scenario "${path}" did not produce an approved document`);
  return execution.approvedDocument;
}

function cloneDocument(document: VisualDocument): VisualDocument {
  return JSON.parse(JSON.stringify(document)) as VisualDocument;
}

function sketchElement(document: VisualDocument, id: string): any {
  const component = document.components.find((entry) => entry.kind === 'sketch');
  if (!component || component.kind !== 'sketch') return null;
  const search = (elements: any[]): any => {
    for (const element of elements) {
      if (element.id === id) return element;
      if (element.kind === 'group') {
        const nested = search(element.children || []);
        if (nested) return nested;
      }
    }
    return null;
  };
  return search(component.elements);
}

export function solarSystemV2Fixture(): {
  id: string;
  title: string;
  examplePath: string;
  beforeExamplePath: string;
  contractPath: string;
  document: VisualDocument;
  beforeDocument: VisualDocument;
  contract: Record<string, any>;
  contractFingerprint: string;
  expectations: Array<Record<string, unknown>>;
  expectationsFingerprint: string;
  expectedOutcomes: Record<string, 'passed' | 'failed'>;
  sampleTimesMs: number[];
  sampleFractions: Array<{ label: string; fraction: number }>;
  sampleIntervalMs: number;
  sampleMaxFrames: number;
  negativeExamples: {
    removedLabel: VisualDocument;
    removedAnimation: VisualDocument;
  };
  limitations: string[];
} {
  const testDir = dirname(fileURLToPath(import.meta.url));
  const examplePath = resolve(testDir, '..', 'examples', 'solar-system-v2.scenario.json');
  const beforeExamplePath = resolve(testDir, '..', 'examples', 'solar-system-v2-before.scenario.json');
  const contractPath = resolve(testDir, '..', 'examples', 'solar-system-v2.intent.json');
  const document = loadScenarioDocument(examplePath);
  const beforeDocument = loadScenarioDocument(beforeExamplePath);
  const contractRaw = JSON.parse(readFileSync(contractPath, 'utf8')) as Record<string, unknown>;
  const contract = freezeVisualIntent(contractRaw);
  const expectations = deepFreeze([
    { id: 'sun-centred-during-scaling', title: 'Sun remains centred during its scaling pulse', type: 'element-scale-centre-stable', elementId: 'sun', expectedCenter: { x: 720, y: 240 }, tolerance: 0.5 },
    { id: 'mercury-path-proximity', title: 'Mercury stays on its elliptical orbital guide', type: 'element-path-proximity', elementId: 'planet-mercury', pathElementId: 'orbit-mercury', tolerance: 2 },
    { id: 'mercury-path-progress', title: 'Mercury progresses along its orbital path', type: 'element-path-progress', elementId: 'planet-mercury', pathElementId: 'orbit-mercury', expectedDirection: 'forward', minAbsProgressDelta: 0.9 },
    { id: 'mercury-path-coverage', title: 'Mercury covers its complete orbital path', type: 'element-path-coverage', elementId: 'planet-mercury', pathElementId: 'orbit-mercury', traversalMode: 'complete' },
    { id: 'mercury-traversal-completion', title: 'Mercury completes its orbital traversal', type: 'element-path-completion', elementId: 'planet-mercury', pathElementId: 'orbit-mercury', traversalMode: 'complete', expectedDirection: 'forward' },
    { id: 'mercury-angular-displacement', title: 'Mercury sweeps three complete clockwise orbits', type: 'element-angular-displacement', elementId: 'planet-mercury', referenceElementId: 'sun', expectedDirection: 'clockwise', minDegrees: 1050, maxDegrees: 1110 },
    { id: 'mercury-motion-continuity', title: 'Mercury sampled motion is continuous', type: 'element-motion-continuity', elementId: 'planet-mercury', maxStepDistance: 150 },
    { id: 'earth-path-proximity', title: 'Earth stays on its elliptical orbital guide', type: 'element-path-proximity', elementId: 'planet-earth', pathElementId: 'orbit-earth', tolerance: 2 },
    { id: 'earth-path-progress', title: 'Earth progresses along its orbital path', type: 'element-path-progress', elementId: 'planet-earth', pathElementId: 'orbit-earth', expectedDirection: 'forward', minAbsProgressDelta: 0.9 },
    { id: 'earth-path-coverage', title: 'Earth covers its complete orbital path', type: 'element-path-coverage', elementId: 'planet-earth', pathElementId: 'orbit-earth', traversalMode: 'complete' },
    { id: 'earth-traversal-completion', title: 'Earth completes its orbital traversal', type: 'element-path-completion', elementId: 'planet-earth', pathElementId: 'orbit-earth', traversalMode: 'complete', expectedDirection: 'forward' },
    { id: 'earth-angular-displacement', title: 'Earth sweeps two complete clockwise orbits', type: 'element-angular-displacement', elementId: 'planet-earth', referenceElementId: 'sun', expectedDirection: 'clockwise', minDegrees: 700, maxDegrees: 740 },
    { id: 'earth-motion-continuity', title: 'Earth sampled motion is continuous', type: 'element-motion-continuity', elementId: 'planet-earth', maxStepDistance: 150 },
    { id: 'mars-path-proximity', title: 'Mars stays on its elliptical orbital guide', type: 'element-path-proximity', elementId: 'planet-mars', pathElementId: 'orbit-mars', tolerance: 2 },
    { id: 'mars-path-progress', title: 'Mars progresses along its orbital path', type: 'element-path-progress', elementId: 'planet-mars', pathElementId: 'orbit-mars', expectedDirection: 'forward', minAbsProgressDelta: 0.9 },
    { id: 'mars-path-coverage', title: 'Mars covers its complete orbital path', type: 'element-path-coverage', elementId: 'planet-mars', pathElementId: 'orbit-mars', traversalMode: 'complete' },
    { id: 'mars-traversal-completion', title: 'Mars completes its orbital traversal', type: 'element-path-completion', elementId: 'planet-mars', pathElementId: 'orbit-mars', traversalMode: 'complete', expectedDirection: 'forward' },
    { id: 'mars-angular-displacement', title: 'Mars sweeps one complete clockwise orbit', type: 'element-angular-displacement', elementId: 'planet-mars', referenceElementId: 'sun', expectedDirection: 'clockwise', minDegrees: 330, maxDegrees: 400 },
    { id: 'mars-motion-continuity', title: 'Mars sampled motion is continuous', type: 'element-motion-continuity', elementId: 'planet-mars', maxStepDistance: 150 },
    { id: 'label-sun-associated', title: 'Sun label remains associated with the Sun', type: 'element-proximity', elementId: 'label-sun', targetId: 'sun', maxBBoxGap: 40, maxCentreDistance: 120 },
    { id: 'label-mercury-associated', title: 'Mercury label remains associated with Mercury', type: 'element-proximity', elementId: 'label-mercury', targetId: 'planet-mercury', maxBBoxGap: 55, maxCentreDistance: 95 },
    { id: 'label-earth-associated', title: 'Earth label remains associated with Earth', type: 'element-proximity', elementId: 'label-earth', targetId: 'planet-earth', maxBBoxGap: 55, maxCentreDistance: 95 },
    { id: 'label-mars-associated', title: 'Mars label remains associated with Mars', type: 'element-proximity', elementId: 'label-mars', targetId: 'planet-mars', maxBBoxGap: 55, maxCentreDistance: 95 },
    { id: 'label-sun-clearance', title: 'Sun label remains readable and clear', type: 'text-clearance', elementId: 'label-sun', minClearance: 4 },
    { id: 'label-mercury-clearance', title: 'Mercury label remains readable and clear', type: 'text-clearance', elementId: 'label-mercury', minClearance: 4 },
    { id: 'label-earth-clearance', title: 'Earth label remains readable and clear', type: 'text-clearance', elementId: 'label-earth', minClearance: 4 },
    { id: 'label-mars-clearance', title: 'Mars label remains readable and clear', type: 'text-clearance', elementId: 'label-mars', minClearance: 4 },
    { id: 'orbital-guides-visible', title: 'Visible elliptical orbital guides remain visible', type: 'elements-visible', elementIds: ['orbit-mercury', 'orbit-earth', 'orbit-mars'], requireStroke: true, minOpacity: 0.5 },
    { id: 'bodies-and-labels-visible', title: 'Sun, planets and labels remain visible', type: 'elements-visible', elementIds: ['sun', 'planet-mercury', 'planet-earth', 'planet-mars', 'label-sun', 'label-mercury', 'label-earth', 'label-mars'], minOpacity: 0.5 },
    { id: 'geometry-inside-viewport', title: 'Geometry remains inside the rendered viewport without clipping', type: 'elements-within-viewport', includeStrokes: true },
  ]);
  const expectedOutcomes = Object.fromEntries(expectations.map((expectation) => [expectation.id as string, 'passed' as const]));
  const removedLabel = cloneDocument(document);
  const sketch = removedLabel.components.find((entry) => entry.kind === 'sketch');
  if (sketch && sketch.kind === 'sketch') {
    sketch.elements = sketch.elements.filter((element) => element.id !== 'label-earth');
  }
  const removedAnimation = cloneDocument(document);
  const earthSystem = sketchElement(removedAnimation, 'earth-system');
  if (earthSystem) delete earthSystem.animate;
  return {
    id: 'solar-system-v2',
    title: 'Solar system demonstration v2',
    examplePath,
    beforeExamplePath,
    contractPath,
    document,
    beforeDocument,
    contract,
    contractFingerprint: contract.fingerprint || visualIntentFingerprint(contract),
    expectations: expectations as Array<Record<string, unknown>>,
    expectationsFingerprint: visualIntentFingerprint(expectations),
    expectedOutcomes,
    sampleTimesMs: [0, 900, 1800, 2700, 3600],
    sampleFractions: [
      { label: '0%', fraction: 0 },
      { label: '25%', fraction: 0.25 },
      { label: '50%', fraction: 0.5 },
      { label: '75%', fraction: 0.75 },
      { label: '100%', fraction: 1 },
    ],
    sampleIntervalMs: 150,
    sampleMaxFrames: 25,
    negativeExamples: {
      removedLabel,
      removedAnimation,
    },
    limitations: [
      'The demonstration is illustrative: planet sizes, distances and orbital periods are not to scale and are not measured data.',
      'Planet and label positions use proportionally scaled elliptical motion paths so labels stay radially aligned with their planets while remaining upright; distances are illustrative.',
      'Elliptical orbit guides sit behind planets in draw order; sampled bounding-box overlap candidates with the guide paths are recorded by inspection and are not geometric clipping.',
    ],
  };
}
