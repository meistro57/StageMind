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
    ['bar', 'counter', 'image', 'line', 'node-link', 'progressive-text', 'timeline'].sort(),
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
