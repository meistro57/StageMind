// Offline foreground/background contrast and readability regression tests
// for StageMind's shared SVG visual renderer (Mission 031).
//
// Guards against the root cause of the invisible-stage bug:
//   1. SVG <text> elements emitted without an explicit fill default to #000.
//   2. Hardcoded dark greys (#666, #555) fail WCAG contrast on dark stages.
//   3. Explicitly authored sketch palette colours must be preserved.
//   4. All 8 visual component kinds must achieve accessible contrast against
//      StageMind's dark backgrounds (standalone fallbacks, Living Hive dark,
//      Living Hive projector high-contrast, Studio preview, and Web Stage).

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { validateVisual, SKETCH_COLORS } from '../server/visual.ts';

const here = dirname(fileURLToPath(import.meta.url));

function loadRenderer() {
  const src = readFileSync(resolve(here, '../client/visual.js'), 'utf8')
    .replace(/^\s*export\s+/gm, '');
  const ctx = vm.createContext({ console, Math, Map, String, Number });
  vm.runInContext(src + '\n;globalThis.__render = { renderVisual, mountVisual, escapeXml, formatNumber };', ctx);
  return (ctx as unknown as {
    __render: {
      renderVisual: (d: unknown, o?: { reducedMotion?: boolean; step?: number; omitDuplicateTitle?: string }) => string;
    };
  }).__render;
}

type Rgb = [number, number, number];

function parseColor(raw: string): Rgb | null {
  const value = raw.trim().toLowerCase();
  if (value === 'none' || value === 'transparent') return null;
  const hex3 = /^#([0-9a-f]{3})$/.exec(value);
  if (hex3) {
    const [r, g, b] = hex3[1]!.split('').map((c) => parseInt(c + c, 16));
    return [r!, g!, b!];
  }
  const hex6 = /^#([0-9a-f]{6})$/.exec(value);
  if (hex6) {
    const n = parseInt(hex6[1]!, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(value);
  if (rgb) {
    return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  }
  return null;
}

function relativeLuminance([r, g, b]: Rgb): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastRatio(fg: Rgb, bg: Rgb): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/** Extract top-level CSS custom property declarations from a CSS block. */
function parseCssVars(block: string): Record<string, string> {
  const vars: Record<string, string> = {};
  const re = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(block)) !== null) {
    vars[match[1]!] = match[2]!.trim();
  }
  return vars;
}

/** Resolve nested CSS var(--token, fallback) expressions deterministically. */
function resolveCssColor(expr: string, vars: Record<string, string>, depth = 0): string {
  if (depth > 8) return expr;
  const trimmed = expr.trim();
  if (!trimmed.startsWith('var(') || !trimmed.endsWith(')')) return trimmed;
  const inner = trimmed.slice(4, -1).trim();
  let parenDepth = 0;
  let commaIndex = -1;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === '(') parenDepth += 1;
    else if (ch === ')') parenDepth -= 1;
    else if (ch === ',' && parenDepth === 0) {
      commaIndex = i;
      break;
    }
  }
  const token = (commaIndex === -1 ? inner : inner.slice(0, commaIndex)).trim();
  const fallback = commaIndex === -1 ? '' : inner.slice(commaIndex + 1).trim();
  if (vars[token]) return resolveCssColor(vars[token]!, vars, depth + 1);
  if (fallback) return resolveCssColor(fallback, vars, depth + 1);
  return trimmed;
}

function extractTextTags(svg: string): Array<{ attrs: string; className: string; fill: string | null; text: string }> {
  const results: Array<{ attrs: string; className: string; fill: string | null; text: string }> = [];
  const re = /<text\b([^>]*)>([\s\S]*?)<\/text>/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(svg)) !== null) {
    const attrs = match[1] ?? '';
    const fillMatch = /\bfill="([^"]*)"/.exec(attrs);
    const classMatch = /\bclass="([^"]*)"/.exec(attrs);
    const text = (match[2] ?? '').replace(/<[^>]+>/g, '').trim();
    results.push({
      attrs,
      className: classMatch?.[1] ?? '',
      fill: fillMatch?.[1] ?? null,
      text,
    });
  }
  return results;
}

function allComponentDocument() {
  const raw = {
    version: 1,
    id: 'contrast-audit-all-kinds',
    width: 1280,
    components: [
      {
        kind: 'bar',
        id: 'audit-bar',
        title: 'Bar Chart Contrast',
        illustrative: true,
        units: '%',
        source: 'contrast test fixture',
        data: [
          { label: 'Alpha', value: 24 },
          { label: 'Beta', value: 78 },
        ],
      },
      {
        kind: 'line',
        id: 'audit-line',
        title: 'Line Chart Contrast',
        illustrative: true,
        source: 'contrast test fixture',
        data: [
          { x: 1, y: 10, label: 'Start' },
          { x: 2, y: 45, label: 'Peak' },
          { x: 3, y: 30, label: 'Steady' },
        ],
      },
      {
        kind: 'counter',
        id: 'audit-counter',
        title: 'Counter Metric',
        illustrative: true,
        units: 'ms',
        source: 'contrast test fixture',
        value: 42,
        target: 100,
      },
      {
        kind: 'timeline',
        id: 'audit-timeline',
        title: 'Timeline Milestones',
        illustrative: true,
        units: 'min',
        source: 'contrast test fixture',
        events: [
          { label: 'Doors', at: 0, note: 'House opens' },
          { label: 'Demo', at: 15, note: 'Live walkthrough' },
        ],
      },
      {
        kind: 'progressive-text',
        id: 'audit-steps',
        title: 'Progressive Text Steps',
        illustrative: true,
        source: 'contrast test fixture',
        steps: [
          'First readable projection point.',
          'Second readable projection point.',
          'Third readable projection point.',
        ],
      },
      {
        kind: 'node-link',
        id: 'audit-graph',
        title: 'Node Link Graph',
        illustrative: true,
        source: 'contrast test fixture',
        nodes: [
          { id: 'curiosity', label: '01 Curiosity' },
          { id: 'connection', label: '02 Connection' },
          { id: 'awakening', label: '03 Awakening' },
        ],
        links: [
          { from: 'curiosity', to: 'connection' },
          { from: 'connection', to: 'awakening' },
          { from: 'awakening', to: 'curiosity' },
        ],
      },
      {
        kind: 'image',
        id: 'audit-image',
        title: 'Media Figure',
        illustrative: true,
        source: 'contrast test fixture',
        src: 'media/sample.png',
        alt: 'Descriptive alt caption for projection readability',
      },
      {
        kind: 'sketch',
        id: 'audit-sketch',
        title: 'Sketch Contrast',
        illustrative: true,
        source: 'contrast test fixture',
        height: 220,
        elements: [
          { id: 'default-text', kind: 'text', x: 40, y: 40, text: 'Unauthored default sketch text', size: 22 },
          { id: 'gold-text', kind: 'text', x: 40, y: 90, text: 'Authored gold text', size: 22, color: 'gold' },
          { id: 'sun-circle', kind: 'circle', cx: 360, cy: 100, r: 28, fill: 'sun', stroke: 'amber', strokeWidth: 2 },
          { id: 'muted-text', kind: 'text', x: 40, y: 140, text: 'Authored muted text', size: 18, color: 'muted' },
        ],
      },
    ],
  };
  const checked = validateVisual(raw);
  assert.equal(checked.ok, true, 'all-component contrast fixture must validate');
  if (!checked.ok) throw new Error('fixture invalid');
  return checked.document;
}

test('every <text> element across all 8 visual components declares an explicit theme-aware or authored fill (never default black)', () => {
  const { renderVisual } = loadRenderer();
  const doc = allComponentDocument();

  for (const reducedMotion of [false, true]) {
    const svg = renderVisual(doc, { reducedMotion });
    const texts = extractTextTags(svg);
    assert.ok(texts.length >= 20, 'expected all component labels, values, provenance, headings and steps');
    for (const item of texts) {
      assert.ok(
        item.fill && item.fill.trim().length > 0,
        `text "${item.text}" (class="${item.className}") must have an explicit fill, never SVG default black`,
      );
      assert.notEqual(item.fill.trim().toLowerCase(), '#000', `text "${item.text}" must not hardcode black`);
      assert.notEqual(item.fill.trim().toLowerCase(), '#000000', `text "${item.text}" must not hardcode black`);
      assert.notEqual(item.fill.trim().toLowerCase(), '#666', `text "${item.text}" must not hardcode low-contrast #666`);
      assert.notEqual(item.fill.trim().toLowerCase(), '#555', `text "${item.text}" must not hardcode low-contrast #555`);
    }
  }
});

test('all 8 visual components pass WCAG contrast thresholds across standalone, Living Hive, Projector, Studio, and Web Stage dark surfaces', () => {
  const { renderVisual } = loadRenderer();
  const doc = allComponentDocument();
  const svg = renderVisual(doc, { reducedMotion: true });
  const texts = extractTextTags(svg);

  const hiveCss = readFileSync(resolve(here, '../client/hive.css'), 'utf8');
  const rootBlock = /:root\s*\{([\s\S]*?)\}/.exec(hiveCss)?.[1] ?? '';
  const projectorBlock = /\[data-hive-contrast="projector"\]\s*\{([\s\S]*?)\}/.exec(hiveCss)?.[1] ?? '';
  const wsFrameBlock = /\.ws-svg-canvas-frame\s*\{([\s\S]*?)\}/.exec(hiveCss)?.[1] ?? '';

  const hiveVars = parseCssVars(rootBlock);
  const projectorVars = { ...hiveVars, ...parseCssVars(projectorBlock) };
  const wsFrameVars = { ...hiveVars, ...parseCssVars(wsFrameBlock) };

  const themes: Array<{ name: string; vars: Record<string, string>; bg: string }> = [
    { name: 'standalone-dark-stage', vars: {}, bg: '#120c07' },
    { name: 'living-hive-stage', vars: hiveVars, bg: '#120c07' },
    { name: 'living-hive-projector', vars: projectorVars, bg: '#120c07' },
    { name: 'studio-preview', vars: hiveVars, bg: '#0b0805' },
    { name: 'web-stage-svg-frame', vars: wsFrameVars, bg: '#080c18' },
  ];

  for (const theme of themes) {
    const bgRgb = parseColor(theme.bg);
    assert.ok(bgRgb, `valid bg for ${theme.name}`);

    // Node labels sit inside .visual-node pill fill rather than the page background.
    const nodeFillResolved = resolveCssColor('var(--visual-node-fill, #275498)', theme.vars);
    const nodeBgRgb = parseColor(nodeFillResolved);
    assert.ok(nodeBgRgb, `valid node fill for ${theme.name}`);

    for (const item of texts) {
      const resolved = resolveCssColor(item.fill!, theme.vars);
      const fgRgb = parseColor(resolved);
      assert.ok(fgRgb, `could not parse resolved fill "${resolved}" for "${item.text}" in ${theme.name}`);
      const effectiveBg = item.className.includes('visual-node-label') ? nodeBgRgb! : bgRgb!;
      const ratio = contrastRatio(fgRgb!, effectiveBg);
      const minRatio = item.className.includes('visual-provenance') || item.text.includes('muted')
        ? 4.5
        : 7.0;
      assert.ok(
        ratio >= minRatio,
        `${theme.name}: "${item.text}" (class="${item.className}", fill=${resolved}) contrast ${ratio.toFixed(2)}:1 < ${minRatio}:1`,
      );
    }
  }
});

test('explicitly authored sketch colours are preserved while unauthored sketch text remains theme-aware', () => {
  const { renderVisual } = loadRenderer();
  const doc = validateVisual({
    version: 1,
    id: 'sketch-authored-colors',
    width: 1280,
    components: [
      {
        kind: 'sketch',
        id: 'sk',
        title: 'Authored colours',
        illustrative: true,
        source: 'test',
        height: 200,
        elements: [
          { id: 't-default', kind: 'text', x: 10, y: 30, text: 'Default ink' },
          { id: 't-gold', kind: 'text', x: 10, y: 70, text: 'Explicit gold', color: 'gold' },
          { id: 't-sun', kind: 'text', x: 10, y: 110, text: 'Explicit sun', color: 'sun' },
          { id: 'r-danger', kind: 'rect', x: 200, y: 20, w: 40, h: 40, fill: 'danger', stroke: 'ok', strokeWidth: 2 },
          { id: 'r-paper', kind: 'rect', x: 260, y: 20, w: 40, h: 40, fill: 'paper' },
        ],
      },
    ],
  });
  assert.equal(doc.ok, true);
  if (!doc.ok) return;
  const svg = renderVisual(doc.document, { reducedMotion: true });
  assert.match(svg, /data-sketch-id="t-default"[\s\S]*?fill="var\(--visual-ink, #f4f4f6\)"/);
  assert.match(svg, /data-sketch-id="t-gold"[\s\S]*?fill="#ffd166"/);
  assert.match(svg, /data-sketch-id="t-sun"[\s\S]*?fill="#ffb347"/);
  assert.match(svg, /data-sketch-id="r-danger"[\s\S]*?fill="#e5484d" stroke="#2f9e44"/);
  assert.match(svg, /data-sketch-id="r-paper"[\s\S]*?fill="#0b0d12"/);

  // Every non-surface sketch palette colour passes WCAG AA (4.5:1) against dark stage background.
  const darkBg = parseColor('#120c07')!;
  for (const token of SKETCH_COLORS) {
    if (token === 'paper' || token === 'transparent') continue;
    const single = validateVisual({
      version: 1,
      id: `palette-${token}`,
      width: 640,
      components: [{
        kind: 'sketch',
        id: 'sk',
        title: token,
        illustrative: true,
        source: 'palette audit',
        height: 120,
        elements: [{ id: 't', kind: 'text', x: 10, y: 40, text: token, color: token }],
      }],
    });
    assert.equal(single.ok, true);
    if (!single.ok) continue;
    const out = renderVisual(single.document, { reducedMotion: true });
    const match = /data-sketch-id="t"[\s\S]*?fill="([^"]+)"/.exec(out);
    assert.ok(match?.[1], `palette token ${token} must emit a fill`);
    const rgb = parseColor(match[1]!);
    assert.ok(rgb, `palette token ${token} must resolve to hex RGB`);
    const ratio = contrastRatio(rgb!, darkBg);
    assert.ok(ratio >= 4.5, `sketch palette token "${token}" (${match[1]}) contrast ${ratio.toFixed(2)}:1 < 4.5:1`);
  }
});

test('omitDuplicateTitle suppresses duplicate component heading while keeping distinct headings visible', () => {
  const { renderVisual } = loadRenderer();
  const doc = validateVisual({
    version: 1,
    id: 'heading-dedupe',
    width: 1280,
    components: [
      {
        kind: 'progressive-text',
        id: 'steps',
        title: '01 — Your first cartridge',
        illustrative: true,
        source: 'workshop',
        steps: ['Step A', 'Step B'],
      },
    ],
  });
  assert.equal(doc.ok, true);
  if (!doc.ok) return;

  const standalone = renderVisual(doc.document, { reducedMotion: true });
  assert.match(standalone, /class="visual-heading">01 — Your first cartridge<\/text>/);

  const deduped = renderVisual(doc.document, {
    reducedMotion: true,
    omitDuplicateTitle: '01 — Your first cartridge',
  });
  assert.doesNotMatch(deduped, /class="visual-heading"/);

  const distinct = renderVisual(doc.document, {
    reducedMotion: true,
    omitDuplicateTitle: '01 · The Spark of Curiosity',
  });
  assert.match(distinct, /class="visual-heading">01 — Your first cartridge<\/text>/);
});

test('all 19 StageMind Workshop lessons and all 3 Awakening Minds scenes validate and render readable SVG text', () => {
  const { renderVisual } = loadRenderer();
  const workshop = JSON.parse(readFileSync(resolve(here, '../examples/productions/stagemind-workshop/production.json'), 'utf8'));
  const awakening = JSON.parse(readFileSync(resolve(here, '../examples/productions/awakening-minds-practice/production.json'), 'utf8'));
  assert.equal(workshop.scenes.length, 19);
  assert.equal(awakening.scenes.length, 3);

  const darkBg = parseColor('#120c07')!;
  const nodeBg = parseColor('#275498')!;
  for (const prod of [workshop, awakening]) {
    for (const rawVisual of prod.visuals ?? []) {
      const checked = validateVisual(rawVisual);
      assert.equal(checked.ok, true, `${prod.id}/${rawVisual.id} must validate`);
      if (!checked.ok) continue;
      for (const reducedMotion of [false, true]) {
        const svg = renderVisual(checked.document, { reducedMotion });
        const texts = extractTextTags(svg);
        assert.ok(texts.length >= 2, `${prod.id}/${rawVisual.id} must render visible text`);
        for (const item of texts) {
          assert.ok(item.fill, `${prod.id}/${rawVisual.id}: "${item.text}" missing fill`);
          const resolved = resolveCssColor(item.fill!, {});
          const rgb = parseColor(resolved);
          assert.ok(rgb, `${prod.id}/${rawVisual.id}: invalid fill ${resolved}`);
          const bg = item.className.includes('visual-node-label') ? nodeBg : darkBg;
          const ratio = contrastRatio(rgb!, bg);
          assert.ok(ratio >= 7.0, `${prod.id}/${rawVisual.id}: "${item.text}" contrast ${ratio.toFixed(2)}:1 < 7.0:1`);
        }
      }
    }
  }
});
