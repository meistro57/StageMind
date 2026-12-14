import { validateVisual, type VisualDocument } from '../server/visual.ts';

export interface SpatialFixtureSampleExpectation {
  timeMs: number;
  diagnosticCodes?: string[];
  absentDiagnosticCodes?: string[];
}

export interface SpatialFixture {
  id: string;
  title: string;
  description: string;
  document: VisualDocument;
  expected: {
    diagnosticCodes?: string[];
    relationshipTypes?: string[];
    minElements?: number;
    minComponents?: number;
    renderedWidth?: number;
    renderedHeight?: number;
    animationSamples?: SpatialFixtureSampleExpectation[];
  };
}

interface RawFixture {
  id: string;
  title: string;
  description: string;
  document: Record<string, unknown>;
  expected: SpatialFixture['expected'];
}

const RAW_FIXTURES: RawFixture[] = [
  {
    id: 'overlapping-labels',
    title: 'Deliberately overlapping labels',
    description: 'Two text labels share overlapping bounding boxes.',
    expected: {
      diagnosticCodes: ['spatial.text-text-overlap'],
      relationshipTypes: ['text-to-text-overlap'],
      minElements: 2,
    },
    document: {
      version: 1,
      id: 'fixture-overlapping-labels',
      width: 500,
      components: [
        {
          kind: 'sketch',
          id: 'labels',
          title: 'Overlapping labels',
          illustrative: true,
          width: 360,
          height: 180,
          elements: [
            { id: 'label-a', kind: 'text', x: 40, y: 90, text: 'OVERLAP ONE', size: 28, color: 'ink' },
            { id: 'label-b', kind: 'text', x: 70, y: 102, text: 'OVERLAP TWO', size: 28, color: 'accent' },
          ],
        },
      ],
    },
  },
  {
    id: 'rotated-rectangles',
    title: 'Rotated rectangles',
    description: 'A transformed rectangle with translation, rotation and scale next to an axis-aligned rectangle.',
    expected: {
      minElements: 2,
    },
    document: {
      version: 1,
      id: 'fixture-rotated-rectangles',
      width: 500,
      components: [
        {
          kind: 'sketch',
          id: 'rotated',
          title: 'Rotated rectangles',
          illustrative: true,
          width: 360,
          height: 220,
          elements: [
            {
              id: 'rect-rotated',
              kind: 'rect',
              x: 120,
              y: 80,
              w: 100,
              h: 60,
              fill: 'accent',
              stroke: 'ink',
              strokeWidth: 3,
              transform: { translateX: 80, translateY: 60, rotate: 20, scale: 0.8 },
            },
            { id: 'rect-axis', kind: 'rect', x: 40, y: 40, w: 50, h: 30, fill: 'ok' },
          ],
        },
      ],
    },
  },
  {
    id: 'nested-transformed-groups',
    title: 'Nested transformed groups',
    description: 'A leaf inside two nested transformed groups with translation, rotation and scale.',
    expected: {
      relationshipTypes: ['parent-child'],
      minElements: 3,
    },
    document: {
      version: 1,
      id: 'fixture-nested-transformed-groups',
      width: 500,
      components: [
        {
          kind: 'sketch',
          id: 'nested',
          title: 'Nested transformed groups',
          illustrative: true,
          width: 360,
          height: 240,
          elements: [
            {
              id: 'outer',
              kind: 'group',
              transform: { translateX: 100, translateY: 70, scale: 0.9 },
              children: [
                {
                  id: 'inner',
                  kind: 'group',
                  transform: { translateX: 20, translateY: 10, rotate: 8 },
                  children: [
                    { id: 'leaf', kind: 'rect', x: 60, y: 40, w: 60, h: 40, fill: 'accent', stroke: 'ink', strokeWidth: 2 },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  },
  {
    id: 'oversized-text',
    title: 'Oversized text',
    description: 'A large text string extends past its sketch artboard and document viewport.',
    expected: {
      diagnosticCodes: ['spatial.text-overflow'],
      minElements: 1,
    },
    document: {
      version: 1,
      id: 'fixture-oversized-text',
      width: 500,
      components: [
        {
          kind: 'sketch',
          id: 'oversized',
          title: 'Oversized text',
          illustrative: true,
          width: 320,
          height: 180,
          elements: [
            { id: 'oversized-label', kind: 'text', x: 20, y: 100, text: 'THIS LABEL IS FAR TOO WIDE FOR THE ARTBOARD', size: 160, color: 'ink' },
          ],
        },
      ],
    },
  },
  {
    id: 'objects-touching-boundaries',
    title: 'Objects touching boundaries',
    description: 'Primitives touch valid local artboard boundaries to probe renderer offsets and clipping.',
    expected: {
      diagnosticCodes: [],
      renderedWidth: 660,
      renderedHeight: 280,
      minElements: 3,
    },
    document: {
      version: 1,
      id: 'fixture-objects-touching-boundaries',
      width: 500,
      components: [
        {
          kind: 'sketch',
          id: 'boundaries',
          title: 'Objects touching boundaries',
          illustrative: true,
          width: 500,
          height: 200,
          elements: [
            { id: 'left-top', kind: 'rect', x: 0, y: 0, w: 80, h: 60, fill: 'accent', stroke: 'ink', strokeWidth: 4 },
            { id: 'right-edge', kind: 'rect', x: 420, y: 0, w: 80, h: 60, fill: 'ok' },
            { id: 'bottom-edge', kind: 'rect', x: 200, y: 140, w: 80, h: 60, fill: 'accent', stroke: 'ink', strokeWidth: 6 },
          ],
        },
      ],
    },
  },
  {
    id: 'coordinate-boundary-repair',
    title: 'Coordinate boundary repair',
    description: 'Maximum-width strokes touch all four validated artboard edges and must remain visible in the rendered viewport.',
    expected: {
      diagnosticCodes: [],
      renderedWidth: 660,
      renderedHeight: 280,
      minElements: 4,
    },
    document: {
      version: 1,
      id: 'fixture-coordinate-boundary-repair',
      width: 500,
      components: [
        {
          kind: 'sketch',
          id: 'stroke-boundaries',
          title: 'Stroke boundaries',
          illustrative: true,
          width: 500,
          height: 200,
          elements: [
            { id: 'left-stroke', kind: 'rect', x: 0, y: 80, w: 60, h: 60, fill: 'accent', stroke: 'ink', strokeWidth: 20 },
            { id: 'right-stroke', kind: 'rect', x: 440, y: 80, w: 60, h: 60, fill: 'ok', stroke: 'accent', strokeWidth: 20 },
            { id: 'top-stroke', kind: 'rect', x: 220, y: 0, w: 60, h: 60, fill: 'accent', stroke: 'ink', strokeWidth: 20 },
            { id: 'bottom-stroke', kind: 'rect', x: 220, y: 140, w: 60, h: 60, fill: 'ok', stroke: 'accent', strokeWidth: 20 },
          ],
        },
      ],
    },
  },
  {
    id: 'wide-sketch-document',
    title: 'Sketch wider than document',
    description: 'A sketch wider than its authored document width expands the rendered viewport without scaling or clipping.',
    expected: {
      diagnosticCodes: [],
      renderedWidth: 860,
      renderedHeight: 330,
      minElements: 2,
    },
    document: {
      version: 1,
      id: 'fixture-wide-sketch-document',
      width: 400,
      components: [
        {
          kind: 'sketch',
          id: 'wide-sketch',
          title: 'Wide sketch',
          illustrative: true,
          width: 700,
          height: 250,
          elements: [
            { id: 'far-right', kind: 'rect', x: 650, y: 100, w: 50, h: 50, fill: 'accent', stroke: 'ink', strokeWidth: 20 },
            { id: 'wide-bottom', kind: 'rect', x: 300, y: 200, w: 80, h: 50, fill: 'ok', stroke: 'accent', strokeWidth: 20 },
          ],
        },
      ],
    },
  },
  {
    id: 'intentional-containment',
    title: 'Intentional containment',
    description: 'A label and a smaller box sit inside a larger card without collision warnings.',
    expected: {
      diagnosticCodes: ['spatial.object-containment'],
      relationshipTypes: ['contains'],
      minElements: 3,
    },
    document: {
      version: 1,
      id: 'fixture-intentional-containment',
      width: 500,
      components: [
        {
          kind: 'sketch',
          id: 'containment',
          title: 'Intentional containment',
          illustrative: true,
          width: 360,
          height: 220,
          elements: [
            { id: 'card', kind: 'rect', x: 60, y: 50, w: 240, h: 120, fill: 'accent', stroke: 'ink', strokeWidth: 2 },
            { id: 'inner-box', kind: 'rect', x: 180, y: 60, w: 80, h: 35, fill: 'ok' },
            { id: 'card-label', kind: 'text', x: 85, y: 145, text: 'Inside card', size: 24, color: 'ink' },
          ],
        },
      ],
    },
  },
  {
    id: 'curved-paths',
    title: 'Curved paths',
    description: 'Curved paths with overlapping bounding boxes; only candidate bbox interference is claimed.',
    expected: {
      diagnosticCodes: ['spatial.potential-object-interference'],
      relationshipTypes: ['object-overlap'],
      minElements: 3,
    },
    document: {
      version: 1,
      id: 'fixture-curved-paths',
      width: 500,
      components: [
        {
          kind: 'sketch',
          id: 'curves',
          title: 'Curved paths',
          illustrative: true,
          width: 360,
          height: 220,
          elements: [
            { id: 'curve-a', kind: 'path', d: 'M 20 160 C 40 40 120 40 140 160', fill: 'transparent', stroke: 'accent', strokeWidth: 3 },
            { id: 'curve-b', kind: 'path', d: 'M 100 80 C 220 60 260 180 340 160', fill: 'transparent', stroke: 'ok', strokeWidth: 3 },
            { id: 'curve-arc', kind: 'path', d: 'M 20 200 A 20 15 0 0 1 60 200', fill: 'transparent', stroke: 'ink', strokeWidth: 2 },
          ],
        },
      ],
    },
  },
  {
    id: 'multiple-components',
    title: 'Multiple components',
    description: 'Two sketch components with duplicate local IDs around a non-sketch component.',
    expected: {
      minElements: 4,
      minComponents: 3,
    },
    document: {
      version: 1,
      id: 'fixture-multiple-components',
      width: 600,
      components: [
        {
          kind: 'sketch',
          id: 'panel-a',
          title: 'Panel A',
          illustrative: true,
          width: 400,
          height: 160,
          elements: [
            { id: 'marker', kind: 'rect', x: 40, y: 50, w: 80, h: 40, fill: 'accent' },
            { id: 'label', kind: 'text', x: 150, y: 80, text: 'Panel A', size: 24, color: 'ink' },
          ],
        },
        {
          kind: 'counter',
          id: 'metric',
          title: 'Count',
          illustrative: true,
          value: 7,
        },
        {
          kind: 'sketch',
          id: 'panel-b',
          title: 'Panel B',
          illustrative: true,
          width: 420,
          height: 180,
          elements: [
            { id: 'marker', kind: 'rect', x: 60, y: 60, w: 90, h: 40, fill: 'ok' },
            { id: 'label', kind: 'text', x: 180, y: 100, text: 'Panel B', size: 24, color: 'ink' },
          ],
        },
      ],
    },
  },
  {
    id: 'zoom-pan-invariance',
    title: 'Zoom and pan invariance',
    description: 'Stable document-space geometry under studio CSS zoom and pan transforms.',
    expected: {
      minElements: 2,
    },
    document: {
      version: 1,
      id: 'fixture-zoom-pan-invariance',
      width: 500,
      components: [
        {
          kind: 'sketch',
          id: 'probe',
          title: 'Zoom pan probe',
          illustrative: true,
          width: 360,
          height: 180,
          elements: [
            { id: 'probe-rect', kind: 'rect', x: 100, y: 60, w: 100, h: 60, fill: 'accent', stroke: 'ink', strokeWidth: 2 },
            { id: 'probe-label', kind: 'text', x: 115, y: 150, text: 'Probe label', size: 20, color: 'ink' },
          ],
        },
      ],
    },
  },
  {
    id: 'animated-crossings',
    title: 'Animated crossings',
    description: 'Two text labels cross at the midpoint of a deterministic sampled animation.',
    expected: {
      diagnosticCodes: [],
      animationSamples: [
        { timeMs: 0, absentDiagnosticCodes: ['spatial.text-text-overlap'] },
        { timeMs: 500, diagnosticCodes: ['spatial.text-text-overlap'] },
        { timeMs: 1000, absentDiagnosticCodes: ['spatial.text-text-overlap'] },
      ],
      minElements: 2,
    },
    document: {
      version: 1,
      id: 'fixture-animated-crossings',
      width: 500,
      components: [
        {
          kind: 'sketch',
          id: 'crossing',
          title: 'Animated crossings',
          illustrative: true,
          width: 400,
          height: 180,
          elements: [
            {
              id: 'cross-a',
              kind: 'text',
              x: 20,
              y: 90,
              text: 'ALPHA',
              size: 28,
              color: 'ink',
              animate: { translateXFrom: 0, translateXTo: 200, durationMs: 1000 },
            },
            {
              id: 'cross-b',
              kind: 'text',
              x: 230,
              y: 90,
              text: 'BETA',
              size: 28,
              color: 'accent',
              animate: { translateXFrom: 0, translateXTo: -200, durationMs: 1000 },
            },
          ],
        },
      ],
    },
  },
  {
    id: 'text-object-partial-overlap',
    title: 'Text to object partial overlap',
    description: 'A label partially overlaps a solid rectangle without being fully contained.',
    expected: {
      diagnosticCodes: ['spatial.text-object-overlap'],
      relationshipTypes: ['text-to-object-overlap'],
      minElements: 2,
    },
    document: {
      version: 1,
      id: 'fixture-text-object-partial-overlap',
      width: 500,
      components: [
        {
          kind: 'sketch',
          id: 'text-object',
          title: 'Text object overlap',
          illustrative: true,
          width: 360,
          height: 200,
          elements: [
            { id: 'box', kind: 'rect', x: 140, y: 60, w: 120, h: 80, fill: 'accent' },
            { id: 'partial-label', kind: 'text', x: 220, y: 110, text: 'PARTIAL', size: 28, color: 'ink' },
          ],
        },
      ],
    },
  },
  {
    id: 'transformed-group-overflow',
    title: 'Transformed group overflow',
    description: 'A translated group extends past its sketch artboard and the outer document viewport.',
    expected: {
      diagnosticCodes: ['spatial.transformed-group-overflow', 'spatial.viewport-clipping'],
      minElements: 2,
    },
    document: {
      version: 1,
      id: 'fixture-transformed-group-overflow',
      width: 500,
      components: [
        {
          kind: 'sketch',
          id: 'group-overflow',
          title: 'Transformed group overflow',
          illustrative: true,
          width: 360,
          height: 200,
          elements: [
            {
              id: 'shifted-group',
              kind: 'group',
              transform: { translateX: 340, translateY: 40 },
              children: [
                { id: 'group-child', kind: 'rect', x: 60, y: 50, w: 80, h: 50, fill: 'accent' },
              ],
            },
          ],
        },
      ],
    },
  },
  {
    id: 'hollow-ellipse-containment',
    title: 'Hollow ellipse bounding-box containment',
    description: 'A hollow elliptical path bounding box contains a planet and a label without visible filled-region interference.',
    expected: {
      diagnosticCodes: ['spatial.object-containment'],
      relationshipTypes: ['contains'],
      minElements: 3,
    },
    document: {
      version: 1,
      id: 'fixture-hollow-ellipse-containment',
      width: 500,
      components: [
        {
          kind: 'sketch',
          id: 'hollow',
          title: 'Hollow ellipse',
          illustrative: true,
          width: 360,
          height: 220,
          elements: [
            { id: 'hollow-orbit', kind: 'path', d: 'M 40 110 A 140 80 0 1 0 320 110 A 140 80 0 1 0 40 110', fill: 'transparent', stroke: 'accent', strokeWidth: 2 },
            { id: 'inner-planet', kind: 'circle', cx: 260, cy: 110, r: 14, fill: 'ok' },
            { id: 'orbit-label', kind: 'text', x: 150, y: 80, text: 'Orbit', size: 16, color: 'ink' },
          ],
        },
      ],
    },
  },
  {
    id: 'filled-region-overlap',
    title: 'Filled region overlap',
    description: 'Two solid filled rectangles partially overlap so native fill sampling can confirm visible interference at sampled points.',
    expected: {
      diagnosticCodes: ['spatial.potential-object-interference', 'spatial.confirmed-visible-interference'],
      relationshipTypes: ['object-overlap'],
      minElements: 2,
    },
    document: {
      version: 1,
      id: 'fixture-filled-region-overlap',
      width: 500,
      components: [
        {
          kind: 'sketch',
          id: 'filled',
          title: 'Filled overlap',
          illustrative: true,
          width: 360,
          height: 200,
          elements: [
            { id: 'filled-a', kind: 'rect', x: 80, y: 60, w: 120, h: 80, fill: 'accent' },
            { id: 'filled-b', kind: 'rect', x: 150, y: 90, w: 120, h: 80, fill: 'ok' },
          ],
        },
      ],
    },
  },
];

export function spatialFixtures(): SpatialFixture[] {
  return RAW_FIXTURES.map((fixture) => {
    const validation = validateVisual(fixture.document);
    if (!validation.ok) {
      throw new Error(`Spatial fixture "${fixture.id}" did not validate: ${validation.findings.map((finding) => `${finding.code}: ${finding.message}`).join('; ')}`);
    }
    return {
      id: fixture.id,
      title: fixture.title,
      description: fixture.description,
      document: validation.document,
      expected: fixture.expected,
    };
  });
}
