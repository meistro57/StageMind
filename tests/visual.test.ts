// Visual engine schema + deterministic renderer (issue #6, slice S6) -- the
// security and determinism claims live here. A visual document is untrusted
// data that selects among a closed vocabulary of components, so the questions
// worth asking are:
//   1. Does a valid document validate and render deterministically?
//   2. Does a bad one get named precisely, and never reach the canvas?
//   3. Does reduced motion produce the final, still frame with no transitions?
//   4. Can data-authored text ever reach the markup unescaped?
//   5. Does the renderer stay side-effect free (no timers / no navigation)?
//
// Everything is offline: no browser, no network, no clock, no writes.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { validateVisual, VISUAL_COMPONENT_KINDS, VISUAL_SCHEMA_VERSION } from '../server/visual.ts';

const here = dirname(fileURLToPath(import.meta.url));

/** A valid baseline visual document (fixture A). */
function visualA(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    id: 'alpha',
    width: 1280,
    components: [
      {
        kind: 'counter',
        id: 'headline',
        title: 'Headline number',
        illustrative: true,
        value: 42,
        target: 100,
      },
      {
        kind: 'bar',
        id: 'bars',
        title: 'A bar chart',
        illustrative: true,
        units: '%',
        source: 'demo fixture',
        data: [
          { label: 'A', value: 10 },
          { label: 'B', value: 25 },
        ],
      },
    ],
    ...overrides,
  };
}

/** A second, distinct valid document (fixture B). */
function visualB(): Record<string, unknown> {
  return {
    version: 1,
    id: 'bravo',
    width: 640,
    components: [
      {
        kind: 'progressive-text',
        id: 'steps',
        title: 'Steps',
        illustrative: true,
        steps: ['One', 'Two', 'Three'],
      },
    ],
  };
}

/** Load client/visual.js into a vm context and return its exported functions. */
function loadRenderer() {
  const src = readFileSync(resolve(here, '../client/visual.js'), 'utf8')
    .replace(/^\s*export\s+/gm, '');
  const ctx = vm.createContext({ console, Math, Map, String, Number });
  vm.runInContext(src + '\n;globalThis.__render = { renderVisual, mountVisual, escapeXml, formatNumber };', ctx);
  return (ctx as unknown as { __render: {
    renderVisual: (d: unknown, o?: { reducedMotion?: boolean; step?: number }) => string;
    escapeXml: (v: unknown) => string;
    formatNumber: (v: unknown) => string;
  } }).__render;
}

// --- schema validation -----------------------------------------------------

test('fixtures A and B validate, and a valid document carries version + width', () => {
  const a = validateVisual(visualA());
  assert.equal(a.ok, true);
  if (a.ok) {
    assert.equal(a.document.version, 1);
    assert.equal(a.document.width, 1280);
    assert.equal(a.document.components.length, 2);
    assert.ok(a.document.components.every((c) => c.illustrative === true));
  }
  const b = validateVisual(visualB());
  assert.equal(b.ok, true);
});

test('illustrative:false without a source is refused by name', () => {
  const r = validateVisual(visualA({
    components: [{ kind: 'counter', id: 'real', title: 'Real', illustrative: false, value: 5 }],
  }));
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.ok(
      r.findings.some((f) => f.code === 'component.missing_source'),
      'an unverified number must not be presented as measured',
    );
  }
  // ...but with a source, the SAME component validates.
  const ok = validateVisual(visualA({
    components: [{ kind: 'counter', id: 'real', title: 'Real', illustrative: false, source: 'lab measurement 2026-12-01', value: 5 }],
  }));
  assert.equal(ok.ok, true);
});

test('an unknown component kind is refused, never guessed', () => {
  const r = validateVisual(visualA({
    components: [{ kind: 'iframe', id: 'x', title: 'X', illustrative: true, html: '<script>' }],
  }));
  assert.equal(r.ok, false);
  if (!r.ok) assert.ok(r.findings.some((f) => f.code === 'component.unknown_kind'));
});

test('a non-finite number in any component is refused', () => {
  for (const bad of [NaN, Infinity, -Infinity]) {
    const r = validateVisual(visualA({
      components: [{ kind: 'counter', id: 'bad', title: 'B', illustrative: true, value: bad }],
    }));
    assert.equal(r.ok, false);
    if (!r.ok) assert.ok(r.findings.some((f) => f.code === 'component.invalid_number'));
  }
});

test('a duplicate component id is refused (ids are the cue address)', () => {
  const r = validateVisual(visualA({
    components: [
      { kind: 'counter', id: 'dup', title: 'One', illustrative: true, value: 1 },
      { kind: 'counter', id: 'dup', title: 'Two', illustrative: true, value: 2 },
    ],
  }));
  assert.equal(r.ok, false);
  if (!r.ok) assert.ok(r.findings.some((f) => f.code === 'component.duplicate_id'));
});

test('an image src that escapes the directory is refused', () => {
  const r = validateVisual(visualA({
    components: [{ kind: 'image', id: 'img', title: 'I', illustrative: true, src: '../../etc/passwd' }],
  }));
  assert.equal(r.ok, false);
  if (!r.ok) assert.ok(r.findings.some((f) => f.code === 'component.invalid_path'));

  const abs = validateVisual(visualA({
    components: [{ kind: 'image', id: 'img', title: 'I', illustrative: true, src: '/etc/passwd' }],
  }));
  assert.equal(abs.ok, false);

  const scheme = validateVisual(visualA({
    components: [{ kind: 'image', id: 'img', title: 'I', illustrative: true, src: 'https://evil/x.png' }],
  }));
  assert.equal(scheme.ok, false);
});

test('a node-link edge that names an undeclared node is refused', () => {
  const r = validateVisual(visualA({
    components: [{
      kind: 'node-link',
      id: 'g',
      title: 'Graph',
      illustrative: true,
      nodes: [{ id: 'a', label: 'A' }],
      links: [{ from: 'a', to: 'ghost' }],
    }],
  }));
  assert.equal(r.ok, false);
  if (!r.ok) assert.ok(r.findings.some((f) => f.code === 'node-link.unknown_node'));
});

test('a document with no components, no id, or a bad version is refused', () => {
  assert.equal(validateVisual(visualA({ components: [] })).ok, false);
  assert.equal(validateVisual(visualA({ id: 'BAD ID!' })).ok, false);
  assert.equal(validateVisual(visualA({ version: 999 })).ok, false);
  assert.equal(validateVisual(null).ok, false);
  assert.equal(validateVisual('nope').ok, false);
});

test('the component kind list is the closed, allowlisted vocabulary', () => {
  assert.deepEqual(
    [...VISUAL_COMPONENT_KINDS].sort(),
    ['bar', 'counter', 'image', 'line', 'node-link', 'progressive-text', 'sketch', 'timeline'].sort(),
  );
  assert.equal(VISUAL_SCHEMA_VERSION, 1);
});

// --- deterministic rendering ------------------------------------------------

test('the same document renders byte-identically across calls (falsifiable determinism)', () => {
  const { renderVisual } = loadRenderer();
  const doc = validateVisual(visualA());
  assert.equal(doc.ok, true);
  if (!doc.ok) return;
  const a = renderVisual(doc.document);
  const b = renderVisual(doc.document);
  assert.equal(a, b, 'two renders of the same document must be byte-identical');
});

test('different documents or widths produce different output, deterministically', () => {
  const { renderVisual } = loadRenderer();
  const a = validateVisual(visualA());
  const b = validateVisual(visualB());
  assert.equal(a.ok && b.ok, true);
  if (!a.ok || !b.ok) return;
  assert.notEqual(renderVisual(a.document), renderVisual(b.document));

  // Same document, different width: the width attribute differs.
  const wide = renderVisual({ ...a.document, width: 640 });
  const narrow = renderVisual({ ...a.document, width: 1600 });
  assert.notEqual(wide, narrow);
  // But re-rendering at the same width is still stable.
  assert.equal(renderVisual({ ...a.document, width: 640 }), wide);
});

test('reduced motion yields the final frame with no SMIL animation or transitions', () => {
  const { renderVisual } = loadRenderer();
  const doc = validateVisual(visualB());
  assert.equal(doc.ok, true);
  if (!doc.ok) return;

  const motion = renderVisual(doc.document, { reducedMotion: false });
  const still = renderVisual(doc.document, { reducedMotion: true });

  // With motion, the progressive steps are revealed via <animate>.
  assert.ok(motion.includes('<animate'), 'motion mode uses SMIL reveal');

  // Reduced motion: no <animate>, and the final frame text is present at full
  // opacity (not opacity="0").
  assert.ok(!still.includes('<animate'), 'reduced motion must contain no SMIL animation');
  assert.ok(!still.includes('opacity="0"'), 'reduced motion must show the final frame, not hidden steps');
  assert.ok(still.includes('>One</text>'), 'the first step text is present in the final frame');
  assert.ok(still.includes('>Three</text>'), 'the last step text is present in the final frame');
});

test('the renderer is pure and side-effect free: no timers, no navigation', () => {
  const src = readFileSync(resolve(here, '../client/visual.js'), 'utf8');
  // The renderer must not schedule anything or advance a slide. It renders a
  // string from its inputs and nothing else.
  for (const banned of ['setInterval', 'requestAnimationFrame', 'setTimeout', 'fetch(', 'XMLHttpRequest', 'location.', 'window.', 'innerHTML +=']) {
    assert.ok(!src.includes(banned), `renderer must not use ${banned}`);
  }
});

test('data-authored text is escaped; hostile labels are inert, never markup', () => {
  const { renderVisual, escapeXml } = loadRenderer();
  const hostile = validateVisual(visualA({
    components: [{
      kind: 'bar',
      id: 'evil',
      title: 'Evil',
      illustrative: true,
      data: [{ label: '<script>alert(1)</script>', value: 5 }],
    }],
  }));
  assert.equal(hostile.ok, true);
  if (!hostile.ok) return;

  const svg = renderVisual(hostile.document);
  assert.ok(!svg.includes('<script>'), 'a label must never insert a script tag');
  assert.ok(svg.includes('&lt;script&gt;'), 'the hostile label must appear as escaped text');
  assert.equal(escapeXml('<a b="c">&'), '&lt;a b=&quot;c&quot;&gt;&amp;');
});

test('innerHTML is fed only from renderVisual output, never from a data field', () => {
  const src = readFileSync(resolve(here, '../client/visual.js'), 'utf8');
  // The only innerHTML WRITE is in mountVisual, and its operand is renderVisual
  // output -- the escaped string -- never a component/data field. Count actual
  // assignments (.innerHTML =), which excludes explanatory comments.
  const innerHtmlWrites = src.split('\n').filter((l) => /\.innerHTML\s*=/.test(l));
  assert.equal(innerHtmlWrites.length, 1, 'exactly one innerHTML write, in mountVisual');
  assert.ok(
    innerHtmlWrites[0].includes('template.innerHTML = svgString'),
    'the single innerHTML write must be from renderVisual output',
  );
  // No data-typed field may flow into any HTML-injecting call directly.
  for (const field of ['component.value', '.label', '.src', 'd.value', 'step)']) {
    assert.ok(
      !src.includes(`innerHTML${field}`) && !src.includes(`innerHTML ${field}`),
      `data field ${field} must never be the direct operand of innerHTML`,
    );
  }
});

// --- sample fixture ---------------------------------------------------------

test('the sample fixture validates and renders deterministically', () => {
  const raw = JSON.parse(readFileSync(resolve(here, '../client/sample-visual.json'), 'utf8'));
  const doc = validateVisual(raw);
  assert.equal(doc.ok, true);
  if (!doc.ok) return;

  // Every component in the showcase is explicitly illustrative with a source.
  for (const c of doc.document.components) {
    assert.equal(c.illustrative, true, `${c.id} must be flagged illustrative`);
    assert.ok(c.source, `${c.id} must name its source`);
  }

  const { renderVisual } = loadRenderer();
  const a = renderVisual(doc.document);
  const b = renderVisual(doc.document);
  assert.equal(a, b, 'the sample fixture renders deterministically');
  assert.ok(a.includes('<svg xmlns="http://www.w3.org/2000/svg"'), 'output is SVG');
  assert.ok(a.includes('visual-counter-value'));
  assert.ok(a.includes('visual-bar'));
  assert.ok(a.includes('visual-step'));
});

test('a reveal step limits progressive text and timeline without advancing anything else', () => {
  const { renderVisual } = loadRenderer();
  const progressive = {
    version: 1,
    id: 'reveal',
    width: 1280,
    components: [
      {
        kind: 'progressive-text',
        id: 'steps',
        title: 'Reveal',
        illustrative: true,
        source: 'author-authored talking points',
        steps: ['First point', 'Second point', 'Third point'],
      },
    ],
  };
  const one = renderVisual(progressive, { reducedMotion: true, step: 1 });
  assert.match(one, /First point/);
  assert.doesNotMatch(one, /Second point/);
  const all = renderVisual(progressive, { reducedMotion: true, step: 3 });
  assert.match(all, /Third point/);

  const timeline = {
    version: 1,
    id: 'timeline',
    width: 1280,
    components: [
      {
        kind: 'timeline',
        id: 'milestones',
        title: 'Timeline',
        illustrative: true,
        source: 'illustrative demo data',
        events: [{ label: 'Doors', at: 0 }, { label: 'Intro', at: 5 }],
      },
    ],
  };
  const first = renderVisual(timeline, { reducedMotion: true, step: 1 });
  assert.match(first, /Doors/);
  assert.doesNotMatch(first, /Intro/);
  assert.match(renderVisual(timeline, { reducedMotion: true }), /Intro/, 'no step means the full document');
});

function sketchDocument(elements: unknown[], overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    id: 'live-sketch',
    width: 1280,
    components: [
      {
        kind: 'sketch',
        id: 'sketch',
        title: 'Live sketch',
        illustrative: true,
        source: 'AI-authored illustrative sketch',
        height: 400,
        elements,
        ...overrides,
      },
    ],
  };
}

test('sketch primitives validate and render deterministically with escaped text', () => {
  const doc = sketchDocument([
    { id: 'box', kind: 'rect', x: 10, y: 20, w: 100, h: 50, fill: 'accent' },
    { id: 'dot', kind: 'circle', cx: 200, cy: 80, r: 20, fill: 'ok' },
    { id: 'oval', kind: 'ellipse', cx: 400, cy: 100, rx: 80, ry: 30, fill: 'danger' },
    { id: 'edge', kind: 'line', x1: 10, y1: 200, x2: 300, y2: 200, color: 'dim' },
    { id: 'poly', kind: 'polyline', points: [{ x: 10, y: 300 }, { x: 80, y: 250 }, { x: 150, y: 320 }], color: 'ink' },
    { id: 'path', kind: 'path', d: 'M 10 10 C 20 20, 30 30, 40 40 A 10 10 0 0 1 50 50 Z', fill: 'accent' },
    { id: 'label', kind: 'text', x: 600, y: 100, text: '<script>alert(1)</script>', size: 32, align: 'middle' },
    { id: 'group', kind: 'group', transform: { translateX: 20, translateY: 20, rotate: 15, scale: 1.2 }, children: [
      { id: 'nested', kind: 'rect', x: 10, y: 10, w: 20, h: 20, fill: 'paper' },
    ] },
  ]);
  const validated = validateVisual(doc);
  assert.equal(validated.ok, true);
  if (!validated.ok) return;
  const { renderVisual } = loadRenderer();
  const first = renderVisual(validated.document, { reducedMotion: true });
  const second = renderVisual(validated.document, { reducedMotion: true });
  assert.equal(first, second, 'deterministic output');
  assert.match(first, /<rect/);
  assert.match(first, /<circle/);
  assert.match(first, /<ellipse/);
  assert.match(first, /<line/);
  assert.match(first, /<polyline/);
  assert.match(first, /<path/);
  assert.doesNotMatch(first, /<script/);
  assert.match(first, /&lt;script&gt;/);
  assert.match(first, /data-sketch-id="group"/);
  assert.doesNotMatch(first, /<animate/);
});

test('sketch animation emits bounded SMIL for motion and a static final frame for reduced motion', () => {
  const doc = sketchDocument([
    { id: 'box', kind: 'rect', x: 10, y: 20, w: 100, h: 50, fill: 'accent', opacity: 0.3, animate: { opacityFrom: 0, opacityTo: 1, translateXFrom: 0, translateXTo: 40, durationMs: 800, delayMs: 100 } },
  ]);
  const validated = validateVisual(doc);
  assert.equal(validated.ok, true);
  if (!validated.ok) return;
  const { renderVisual } = loadRenderer();
  const motion = renderVisual(validated.document, { reducedMotion: false });
  assert.match(motion, /<animate /);
  assert.match(motion, /<animateTransform/);
  const still = renderVisual(validated.document, { reducedMotion: true });
  assert.doesNotMatch(still, /<animate/);
  assert.match(still, /opacity="1"/);
});

test('sketch rejects malformed paths, out-of-bounds geometry, unknown colours and excessive depth', () => {
  const cases: Array<[string, unknown[]]> = [
    ['relative command', [{ id: 'p', kind: 'path', d: 'm 10 10 l 20 20' }]],
    ['bad arity', [{ id: 'p', kind: 'path', d: 'M 10' }]],
    ['out of bounds', [{ id: 'p', kind: 'rect', x: 1200, y: 10, w: 200, h: 20 }]],
    ['unknown colour', [{ id: 'p', kind: 'rect', x: 10, y: 10, w: 20, h: 20, fill: '#ff00ff' }]],
    ['too deep', [{
      id: 'g1', kind: 'group', children: [{
        id: 'g2', kind: 'group', children: [{
          id: 'g3', kind: 'group', children: [{
            id: 'g4', kind: 'group', children: [{ id: 'g5', kind: 'group', children: [{ id: 'x', kind: 'rect', x: 1, y: 1, w: 1, h: 1 }] }],
          }],
        }],
      }],
    }]],
    ['duplicate id', [{ id: 'same', kind: 'rect', x: 1, y: 1, w: 1, h: 1 }, { id: 'same', kind: 'circle', cx: 5, cy: 5, r: 1 }]],
  ];
  for (const [label, elements] of cases) {
    const result = validateVisual(sketchDocument(elements));
    assert.equal(result.ok, false, label);
  }
});

test('sketch path boundaries are accepted while out-of-bounds H/V paths produce named findings', () => {
  const boundary = validateVisual(sketchDocument([
    { id: 'edge', kind: 'path', d: 'M 0 0 H 1280 V 400 H 0 Z' },
  ]));
  assert.equal(boundary.ok, true, 'coordinates on the artboard boundary are valid');
  if (boundary.ok) {
    const sketch = boundary.document.components[0];
    assert.equal(sketch?.kind, 'sketch');
    if (sketch?.kind === 'sketch') assert.equal(sketch.elements.length, 1);
  }

  for (const d of ['H 1281', 'H -1', 'V 401', 'V -1']) {
    const result = validateVisual(sketchDocument([{ id: 'bad', kind: 'path', d }]));
    assert.equal(result.ok, false, `${d} must be refused`);
    if (!result.ok) {
      assert.ok(
        result.findings.some((finding) => finding.code === 'component.invalid_bounds'),
        `${d} must produce a named bounds finding`,
      );
      assert.ok(
        result.findings.every((finding) => finding.message.length > 0),
        `${d} must not return an unnamed rejection`,
      );
    }
  }
});

test('invalid sketch elements are never silently dropped or accepted as an empty sketch', () => {
  const mixed = validateVisual(sketchDocument([
    { id: 'good', kind: 'rect', x: 10, y: 10, w: 20, h: 20, fill: 'accent' },
    { id: 'bad', kind: 'path', d: 'H 2000' },
  ]));
  assert.equal(mixed.ok, false, 'a bad element must fail the whole document');
  if (!mixed.ok) {
    assert.ok(mixed.findings.some((finding) => finding.code === 'component.invalid_bounds'));
  }

  const onlyBad = validateVisual(sketchDocument([{ id: 'bad', kind: 'path', d: 'H 2000' }]));
  assert.equal(onlyBad.ok, false, 'an empty post-validation sketch must be refused');
  if (!onlyBad.ok) {
    assert.ok(onlyBad.findings.some((finding) => finding.code === 'component.invalid_bounds'));
  }
});

test('a whitespace-only sketch path is rejected with a named finding', () => {
  const result = validateVisual(sketchDocument([{ id: 'blank', kind: 'path', d: '   ' }]));
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.findings.some((finding) => finding.code === 'component.invalid_path'));
  }
});

test('a sketch document has a bounded byte and element budget', () => {
  const elements = Array.from({ length: 201 }, (_, index) => ({ id: `e${index}`, kind: 'rect', x: 1, y: 1, w: 1, h: 1 }));
  const result = validateVisual(sketchDocument(elements));
  assert.equal(result.ok, false);
  assert.ok(result.ok === false && result.findings.some((finding) => finding.code === 'component.budget'));
});

test('sketch framing reserves gutters and footer without changing authored coordinates', () => {
  const boundary = validateVisual({
    ...sketchDocument([
      { id: 'right', kind: 'rect', x: 440, y: 80, w: 60, h: 60, fill: 'accent', stroke: 'ink', strokeWidth: 20 },
    ], { width: 500, height: 200 }),
    width: 500,
  });
  assert.equal(boundary.ok, true);
  if (!boundary.ok) return;
  const { renderVisual } = loadRenderer();
  const svg = renderVisual(boundary.document);
  assert.match(svg, /<svg[^>]*width="660"[^>]*height="280"[^>]*viewBox="0 0 660 280"/);
  assert.match(svg, /<g transform="translate\(80,40\)">/);
  assert.match(svg, /x="440" y="80" width="60" height="60"/);
  assert.doesNotMatch(svg, /scale\(/);

  const wide = validateVisual({
    ...sketchDocument([
      { id: 'far', kind: 'rect', x: 650, y: 100, w: 50, h: 50, fill: 'ok' },
    ], { width: 700, height: 250 }),
    width: 400,
  });
  assert.equal(wide.ok, true);
  if (!wide.ok) return;
  const wideSvg = renderVisual(wide.document);
  assert.match(wideSvg, /<svg[^>]*width="860"[^>]*height="330"[^>]*viewBox="0 0 860 330"/);
  assert.match(wideSvg, /<g transform="translate\(80,40\)">/);
  assert.match(wideSvg, /x="650" y="100" width="50" height="50"/);
  assert.doesNotMatch(wideSvg, /scale\(/);
});

test('mixed chart and sketch documents keep unrelated chart layout content intact', () => {
  const chart = {
    version: 1,
    id: 'mixed-chart',
    width: 1280,
    components: [
      { kind: 'counter', id: 'metric', title: 'Count', illustrative: true, value: 5 },
    ],
  };
  const mixed = {
    version: 1,
    id: 'mixed-chart-sketch',
    width: 1280,
    components: [
      { kind: 'counter', id: 'metric', title: 'Count', illustrative: true, value: 5 },
      {
        kind: 'sketch',
        id: 'sketch',
        title: 'Sketch',
        illustrative: true,
        width: 1280,
        height: 100,
        elements: [{ id: 'box', kind: 'rect', x: 10, y: 10, w: 40, h: 30, fill: 'accent' }],
      },
    ],
  };
  const validatedChart = validateVisual(chart);
  const validatedMixed = validateVisual(mixed);
  assert.equal(validatedChart.ok && validatedMixed.ok, true);
  if (!validatedChart.ok || !validatedMixed.ok) return;
  const { renderVisual } = loadRenderer();
  const chartSvg = renderVisual(validatedChart.document);
  const mixedSvg = renderVisual(validatedMixed.document);
  const componentContent = (svg: string) => {
    const marker = 'data-component-id="metric">';
    const start = svg.indexOf(marker) + marker.length;
    return svg.slice(start, svg.indexOf('</g>', start));
  };
  assert.match(chartSvg, /<svg[^>]*width="1280"[^>]*height="190"/);
  assert.match(mixedSvg, /<svg[^>]*width="1440"[^>]*height="370"/);
  assert.equal(componentContent(mixedSvg), componentContent(chartSvg), 'chart component layout content must be unchanged by sketch framing');
});
