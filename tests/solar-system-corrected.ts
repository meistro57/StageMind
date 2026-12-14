import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  builtInScenarios,
  executeScenario,
  validateScenario,
  type PlaygroundScenario,
} from '../scripts/canvas-playground.ts';
import type { VisualDocument } from '../server/visual.ts';

export interface CorrectedSolarInspectionScenario {
  id: string;
  title: string;
  sourceScenarioId: string;
  examplePath: string;
  document: VisualDocument;
  expectations: Array<Record<string, unknown>>;
  expectedOutcomes: Record<string, 'passed' | 'failed'>;
  sampleIntervalMs: number;
  limitations: string[];
}

export function correctedSolarSystemScenario(): CorrectedSolarInspectionScenario {
  const testDir = dirname(fileURLToPath(import.meta.url));
  const examplePath = resolve(testDir, '..', 'examples', 'corrected-solar-system.scenario.json');
  const raw = JSON.parse(readFileSync(examplePath, 'utf8')) as unknown;
  const validation = validateScenario(raw);
  if (!validation.ok) {
    throw new Error(`Corrected solar example did not validate: ${validation.findings.map((finding) => `${finding.code}: ${finding.message}`).join('; ')}`);
  }
  const execution = executeScenario(validation.scenario);
  if (!execution.approvedDocument) throw new Error('Corrected solar example did not produce an approved document');
  const expectations: Array<Record<string, unknown>> = [
    {
      id: 'sun-centred-during-pulse',
      title: 'Sun remains centred during its opacity-only pulse',
      type: 'element-centre-stable',
      elementId: 'sun',
      expectedCenter: { x: 720, y: 240 },
      tolerance: 0.5,
    },
    {
      id: 'earth-follows-orbital-path',
      title: 'Earth stays within tolerance of the circular orbital path',
      type: 'element-path-proximity',
      elementId: 'planet-earth',
      pathElementId: 'orbit',
      tolerance: 2,
    },
    {
      id: 'earth-path-progress',
      title: 'Earth makes meaningful progress along the orbital path',
      type: 'element-path-progress',
      elementId: 'planet-earth',
      pathElementId: 'orbit',
      expectedDirection: 'forward',
      minAbsProgressDelta: 0.9,
    },
    {
      id: 'earth-path-coverage',
      title: 'Earth covers the complete intended orbital path',
      type: 'element-path-coverage',
      elementId: 'planet-earth',
      pathElementId: 'orbit',
      traversalMode: 'complete',
    },
    {
      id: 'earth-angular-displacement',
      title: 'Earth sweeps a complete clockwise orbit around the Sun',
      type: 'element-angular-displacement',
      elementId: 'planet-earth',
      referenceElementId: 'sun',
      expectedDirection: 'clockwise',
      minDegrees: 330,
      maxDegrees: 400,
    },
    {
      id: 'earth-motion-continuity',
      title: 'Earth sampled motion stays continuous',
      type: 'element-motion-continuity',
      elementId: 'planet-earth',
      maxStepDistance: 60,
    },
    {
      id: 'earth-traversal-completion',
      title: 'Earth completes the intended orbital traversal',
      type: 'element-path-completion',
      elementId: 'planet-earth',
      pathElementId: 'orbit',
      traversalMode: 'complete',
      expectedDirection: 'forward',
    },
    {
      id: 'label-sun-associated',
      title: 'Sun label remains associated with the Sun',
      type: 'element-proximity',
      elementId: 'label-sun',
      targetId: 'sun',
      maxBBoxGap: 40,
      maxCentreDistance: 80,
    },
    {
      id: 'label-orbit-associated',
      title: 'Orbit label remains associated with the orbital path',
      type: 'element-proximity',
      elementId: 'label-orbit',
      targetId: 'orbit',
      maxBBoxGap: 30,
    },
    {
      id: 'label-sun-readable-clearance',
      title: 'Sun label keeps readable clearance',
      type: 'text-clearance',
      elementId: 'label-sun',
      minClearance: 4,
    },
    {
      id: 'label-orbit-readable-clearance',
      title: 'Orbit label keeps readable clearance',
      type: 'text-clearance',
      elementId: 'label-orbit',
      minClearance: 4,
    },
    {
      id: 'orbital-path-visible',
      title: 'Orbital path remains visible',
      type: 'elements-visible',
      elementIds: ['orbit'],
      requireStroke: true,
      minOpacity: 0.5,
    },
    {
      id: 'bodies-visible',
      title: 'Sun and Earth remain visible across the pulse and orbit',
      type: 'elements-visible',
      elementIds: ['sun', 'planet-earth'],
      minOpacity: 0.5,
    },
    {
      id: 'geometry-inside-viewport',
      title: 'Geometry remains inside the document viewport across the animation',
      type: 'elements-within-viewport',
      includeStrokes: true,
    },
  ];
  const expectedOutcomes = Object.fromEntries(expectations.map((expectation) => [expectation.id as string, 'passed' as const]));
  return {
    id: 'corrected-solar-system-inspection',
    title: 'Corrected solar system semantic inspection',
    sourceScenarioId: validation.scenario.id,
    examplePath,
    document: execution.approvedDocument,
    expectations,
    expectedOutcomes,
    sampleIntervalMs: 250,
    limitations: [
      'The existing animation schema has no transform-origin, so the Sun pulse uses opacity only to keep the centre stationary.',
      'Genuine circular orbital traversal is represented with a translated group pivot plus rotate animation around a circular path; elliptical path following and orientation-preserving moving labels still require a separate schema extension.',
      'A static Earth label is intentionally omitted because it could not remain associated with a full orbit; a path-following label is proposed as a future schema extension.',
    ],
  };
}

export function originalSolarFixtureUnchangedCheck(): { ok: boolean; earthTranslateOnly: boolean; sunScalePresent: boolean } {
  const scenario = builtInScenarios().find((entry) => entry.id === '02-animated-solar-system') as PlaygroundScenario | undefined;
  if (!scenario) return { ok: false, earthTranslateOnly: false, sunScalePresent: false };
  const execution = executeScenario(scenario);
  const document = execution.approvedDocument;
  const component = document?.components.find((entry) => entry.kind === 'sketch');
  const elements = component && component.kind === 'sketch' ? component.elements : [];
  const earth = elements.find((entry) => entry.id === 'planet-earth');
  const sun = elements.find((entry) => entry.id === 'sun');
  const earthAnimate = earth && earth.kind === 'circle' ? earth.animate : undefined;
  const sunAnimate = sun && sun.kind === 'circle' ? sun.animate : undefined;
  const earthTranslateOnly = Boolean(earthAnimate
    && earthAnimate.translateXFrom === -12
    && earthAnimate.translateXTo === 12
    && earthAnimate.translateYFrom === undefined
    && earthAnimate.translateYTo === undefined
    && earthAnimate.rotateFrom === undefined
    && earthAnimate.rotateTo === undefined);
  const sunScalePresent = Boolean(sunAnimate && Number.isFinite(sunAnimate.scaleFrom) && Number.isFinite(sunAnimate.scaleTo));
  return { ok: Boolean(document), earthTranslateOnly, sunScalePresent };
}
