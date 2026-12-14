import { builtInScenarios, executeScenario } from '../scripts/canvas-playground.ts';
import type { VisualDocument } from '../server/visual.ts';

export interface SolarInspectionExpectation {
  id: string;
  title: string;
  type: string;
  elementId?: string;
  targetId?: string;
  pathElementId?: string;
  expectedCenter?: { x: number; y: number };
  tolerance?: number;
  maxBBoxGap?: number;
  maxCentreDistance?: number;
  minClearance?: number;
  elementIds?: string[];
  requireStroke?: boolean;
  minOpacity?: number;
  includeStrokes?: boolean;
  [key: string]: unknown;
}

export interface SolarSystemInspectionScenario {
  id: string;
  title: string;
  description: string;
  sourceScenarioId: string;
  document: VisualDocument;
  expectations: SolarInspectionExpectation[];
  expectedOutcomes: Record<string, 'passed' | 'failed'>;
  automaticDetection: {
    diagnosticCodes: string[];
    note: string;
  };
  requiresExplicitSemantics: string[];
  sampleIntervalMs: number;
}

export function solarSystemInspectionScenario(): SolarSystemInspectionScenario {
  const scenario = builtInScenarios().find((entry) => entry.id === '02-animated-solar-system');
  if (!scenario) throw new Error('Original solar-system fixture is missing from built-in scenarios');
  const execution = executeScenario(scenario);
  if (!execution.approvedDocument) throw new Error('Original solar-system fixture did not produce an approved document');
  const expectations: SolarInspectionExpectation[] = [
    {
      id: 'sun-centred-during-scaling',
      title: 'Sun remains centred during scaling',
      type: 'element-scale-centre-stable',
      elementId: 'sun',
      expectedCenter: { x: 720, y: 240 },
      tolerance: 1.5,
    },
    {
      id: 'earth-follows-orbital-path',
      title: 'Earth stays within a tolerance of its intended orbital path',
      type: 'element-path-proximity',
      elementId: 'planet-earth',
      pathElementId: 'orbit-inner',
      tolerance: 2,
    },
    {
      id: 'earth-path-progress',
      title: 'Earth makes meaningful progress along its intended orbital path',
      type: 'element-path-progress',
      elementId: 'planet-earth',
      pathElementId: 'orbit-inner',
      expectedDirection: 'forward',
      minAbsProgressDelta: 0.3,
    },
    {
      id: 'earth-path-coverage',
      title: 'Earth covers a meaningful fraction of its intended orbital path',
      type: 'element-path-coverage',
      elementId: 'planet-earth',
      pathElementId: 'orbit-inner',
      traversalMode: 'partial',
      minCoverageFraction: 0.25,
    },
    {
      id: 'earth-angular-displacement',
      title: 'Earth sweeps a meaningful angle around the Sun',
      type: 'element-angular-displacement',
      elementId: 'planet-earth',
      referenceElementId: 'sun',
      expectedDirection: 'clockwise',
      minDegrees: 90,
    },
    {
      id: 'earth-direction-of-travel',
      title: 'Earth horizontal travel direction is reported independently',
      type: 'element-direction-of-travel',
      elementId: 'planet-earth',
      axis: 'x',
      expectedDirection: 'positive',
      minDisplacement: 10,
    },
    {
      id: 'earth-motion-continuity',
      title: 'Earth sampled motion is continuous',
      type: 'element-motion-continuity',
      elementId: 'planet-earth',
      maxStepDistance: 10,
    },
    {
      id: 'earth-traversal-completion',
      title: 'Earth completes an intended orbital traversal',
      type: 'element-path-completion',
      elementId: 'planet-earth',
      pathElementId: 'orbit-inner',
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
      maxCentreDistance: 60,
    },
    {
      id: 'label-earth-associated',
      title: 'Earth label remains associated with Earth',
      type: 'element-proximity',
      elementId: 'label-earth',
      targetId: 'planet-earth',
      maxBBoxGap: 40,
      maxCentreDistance: 60,
    },
    {
      id: 'label-sun-readable-clearance',
      title: 'Sun label maintains readable clearance',
      type: 'text-clearance',
      elementId: 'label-sun',
      minClearance: 4,
    },
    {
      id: 'label-earth-readable-clearance',
      title: 'Earth label maintains readable clearance',
      type: 'text-clearance',
      elementId: 'label-earth',
      minClearance: 4,
    },
    {
      id: 'orbital-paths-visible',
      title: 'Orbital paths remain visible',
      type: 'elements-visible',
      elementIds: ['orbit-inner', 'orbit-outer'],
      requireStroke: true,
      minOpacity: 0.5,
    },
    {
      id: 'geometry-inside-viewport',
      title: 'Geometry remains inside the viewport',
      type: 'elements-within-viewport',
      includeStrokes: true,
    },
  ];
  return {
    id: '02-animated-solar-system-inspection',
    title: 'Solar system inspection with explicit intended relationships',
    description: 'The original solar-system fixture remains unchanged as a known-problem regression case; explicit semantic expectations describe intended relationships for generic evaluation.',
    sourceScenarioId: scenario.id,
    document: execution.approvedDocument,
    expectations,
    expectedOutcomes: {
      'sun-centred-during-scaling': 'failed',
      'earth-follows-orbital-path': 'passed',
      'earth-path-progress': 'failed',
      'earth-path-coverage': 'failed',
      'earth-angular-displacement': 'failed',
      'earth-direction-of-travel': 'passed',
      'earth-motion-continuity': 'passed',
      'earth-traversal-completion': 'failed',
      'label-sun-associated': 'failed',
      'label-earth-associated': 'passed',
      'label-sun-readable-clearance': 'failed',
      'label-earth-readable-clearance': 'failed',
      'orbital-paths-visible': 'passed',
      'geometry-inside-viewport': 'passed',
    },
    automaticDetection: {
      diagnosticCodes: [
        'trajectory.scale-origin-displacement',
        'trajectory.time-indexed-collision',
        'trajectory.text-object-separation-change',
        'spatial.text-object-overlap',
        'spatial.object-containment',
        'spatial.potential-object-interference',
      ],
      note: 'The generic engine automatically detects candidate geometry issues, bbox overlaps, sampled collisions, separation changes and scale-origin displacement using synthetic animation metadata.',
    },
    requiresExplicitSemantics: [
      'sun-centred-during-scaling',
      'earth-follows-orbital-path',
      'earth-path-progress',
      'earth-path-coverage',
      'earth-angular-displacement',
      'earth-direction-of-travel',
      'earth-motion-continuity',
      'earth-traversal-completion',
      'label-sun-associated',
      'label-earth-associated',
      'label-sun-readable-clearance',
      'label-earth-readable-clearance',
      'orbital-paths-visible',
      'geometry-inside-viewport',
    ],
    sampleIntervalMs: 250,
  };
}
