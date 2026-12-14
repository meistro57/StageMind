import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { validateVisual } from '../server/visual.ts';

const here = dirname(fileURLToPath(import.meta.url));

function loadRenderer() {
  const src = readFileSync(resolve(here, '../client/visual.js'), 'utf8')
    .replace(/^\s*export\s+/gm, '');
  const ctx = vm.createContext({ console, Math, Map, String, Number });
  vm.runInContext(src + '\n;globalThis.__render = { renderVisual, mountVisual, escapeXml, formatNumber };', ctx);
  return (ctx as unknown as { __render: { renderVisual: (d: unknown, o?: { reducedMotion?: boolean }) => string } }).__render;
}

function sketchDocument(elements: unknown[]): Record<string, unknown> {
  return {
    version: 1,
    id: 'live-sketch',
    width: 1280,
    components: [{
      kind: 'sketch',
      id: 'live',
      title: 'Animation schema probe',
      illustrative: true,
      height: 400,
      elements,
    }],
  };
}

test('structured advanced animation validates pivots, bounded repetition, orbits and path following', () => {
  const valid = validateVisual(sketchDocument([
    {
      id: 'sun',
      kind: 'circle',
      cx: 640,
      cy: 200,
      r: 30,
      fill: 'sun',
      animate: { scaleFrom: 0.9, scaleTo: 1.1, pivot: { x: 640, y: 200 }, opacityFrom: 0.8, opacityTo: 1, durationMs: 1800, repeatCount: 2 },
    },
    {
      id: 'orbit-group',
      kind: 'group',
      animate: { orbit: { cx: 640, cy: 200, rx: 180, ry: 80, startAngleDeg: 0, direction: 'clockwise', anchor: { x: 820, y: 200 } }, durationMs: 1200, repeatCount: 3 },
      children: [{ id: 'earth', kind: 'circle', cx: 820, cy: 200, r: 10, fill: 'ok' }],
    },
    {
      id: 'path-follower',
      kind: 'circle',
      cx: 100,
      cy: 200,
      r: 6,
      fill: 'amber',
      animate: { pathFollow: { path: 'M 100 200 L 300 200 L 300 300', anchor: { x: 100, y: 200 }, orientation: 'upright' }, durationMs: 1000 },
    },
    { id: 'warm-label', kind: 'text', x: 20, y: 40, text: 'Warm', size: 16, color: 'gold' },
  ]));
  assert.equal(valid.ok, true, valid.ok ? '' : valid.findings.map((finding) => `${finding.code}: ${finding.message}`).join('; '));

  const cases: Array<[string, unknown[]]> = [
    ['pivot out of bounds', [{ id: 'a', kind: 'circle', cx: 20, cy: 20, r: 10, animate: { scaleFrom: 1, scaleTo: 1.2, pivot: { x: 2000, y: 20 } } }]],
    ['scale without bounded pivot coordinates', [{ id: 'a', kind: 'circle', cx: 20, cy: 20, r: 10, animate: { scaleFrom: 1, scaleTo: 1.2, pivot: { x: 20 } } }]],
    ['repeat count zero', [{ id: 'a', kind: 'circle', cx: 20, cy: 20, r: 10, animate: { opacityFrom: 0, opacityTo: 1, repeatCount: 0 } }]],
    ['repeat count too high', [{ id: 'a', kind: 'circle', cx: 20, cy: 20, r: 10, animate: { opacityFrom: 0, opacityTo: 1, repeatCount: 99 } }]],
    ['repeat count fractional', [{ id: 'a', kind: 'circle', cx: 20, cy: 20, r: 10, animate: { opacityFrom: 0, opacityTo: 1, repeatCount: 1.5 } }]],
    ['orbit leaves bounds', [{ id: 'a', kind: 'circle', cx: 20, cy: 20, r: 10, animate: { orbit: { cx: 20, cy: 100, rx: 200, ry: 40 } } }]],
    ['orbit unknown direction', [{ id: 'a', kind: 'circle', cx: 20, cy: 20, r: 10, animate: { orbit: { cx: 100, cy: 100, rx: 50, ry: 40, direction: 'sideways' } } }]],
    ['pathFollow out of bounds', [{ id: 'a', kind: 'circle', cx: 20, cy: 20, r: 10, animate: { pathFollow: { path: 'M 20 20 H 5000' } } }]],
    ['pathFollow invalid command', [{ id: 'a', kind: 'circle', cx: 20, cy: 20, r: 10, animate: { pathFollow: { path: 'M 20 20 l 20 20' } } }]],
    ['orbit and pathFollow conflict', [{ id: 'a', kind: 'circle', cx: 100, cy: 100, r: 10, animate: { orbit: { cx: 100, cy: 100, rx: 50, ry: 40 }, pathFollow: { path: 'M 100 100 L 200 100' } } }]],
    ['orbit with translate conflict', [{ id: 'a', kind: 'circle', cx: 100, cy: 100, r: 10, animate: { orbit: { cx: 100, cy: 100, rx: 50, ry: 40 }, translateXFrom: 0, translateXTo: 20 } }]],
    ['unknown animation key', [{ id: 'a', kind: 'circle', cx: 20, cy: 20, r: 10, animate: { opacityFrom: 0, opacityTo: 1, javascript: 'alert(1)' } }]],
  ];
  for (const [label, elements] of cases) {
    const result = validateVisual(sketchDocument(elements));
    assert.equal(result.ok, false, `${label} must be refused`);
  }
});

test('advanced animation renders deterministic SMIL with pivots, orbits, path following and a reduced-motion final frame', () => {
  const validated = validateVisual(sketchDocument([
    { id: 'sun', kind: 'circle', cx: 640, cy: 200, r: 30, fill: 'sun', animate: { scaleFrom: 0.9, scaleTo: 1.1, pivot: { x: 640, y: 200 }, opacityFrom: 0.8, opacityTo: 1, durationMs: 1800, repeatCount: 2 } },
    {
      id: 'earth-system',
      kind: 'group',
      animate: { orbit: { cx: 640, cy: 200, rx: 180, ry: 80, startAngleDeg: 0, direction: 'clockwise', anchor: { x: 820, y: 200 } }, durationMs: 1200, repeatCount: 3 },
      children: [
        { id: 'earth', kind: 'circle', cx: 820, cy: 200, r: 10, fill: 'ok' },
        { id: 'label-earth', kind: 'text', x: 820, y: 180, text: 'Earth', size: 14 },
      ],
    },
    { id: 'follower', kind: 'circle', cx: 100, cy: 100, r: 6, fill: 'amber', animate: { pathFollow: { path: 'M 100 100 L 200 100 L 200 200', anchor: { x: 100, y: 100 }, orientation: 'upright' }, durationMs: 1000 } },
    { id: 'turning-follower', kind: 'circle', cx: 300, cy: 100, r: 6, fill: 'gold', animate: { pathFollow: { path: 'M 300 100 L 400 100 L 400 200', anchor: { x: 300, y: 100 }, orientation: 'follow-path' }, durationMs: 1000 } },
  ]));
  assert.equal(validated.ok, true);
  if (!validated.ok) return;
  const { renderVisual } = loadRenderer();
  const motion = renderVisual(validated.document, { reducedMotion: false });
  const second = renderVisual(validated.document, { reducedMotion: false });
  assert.equal(motion, second, 'advanced animation output must be byte-deterministic');
  assert.match(motion, /<animateMotion/);
  assert.match(motion, /repeatCount="3"/);
  assert.match(motion, /repeatCount="2"/);
  assert.match(motion, /transform="translate\(640,200\)"/);
  assert.match(motion, /transform="translate\(-640,-200\)"/);
  assert.match(motion, /rotate="0"/);
  assert.match(motion, /rotate="auto"/);
  assert.match(motion, /path="M 820 200 A 180 80 0 1 1 460 200 A 180 80 0 1 1 820 200"/);
  assert.ok(!motion.includes('<script'));

  const still = renderVisual(validated.document, { reducedMotion: true });
  assert.doesNotMatch(still, /<animate/);
  assert.match(still, /data-sketch-id="sun" transform="translate\(640,200\) scale\(1\.1\) translate\(-640,-200\)"/);
  assert.match(still, /data-sketch-id="earth-system" transform="translate\(0,0\)"/);
  assert.match(still, /data-sketch-id="follower" transform="translate\(100,100\)"/);
  assert.match(still, /data-sketch-id="turning-follower" transform="translate\(100,100\)"/);
});
