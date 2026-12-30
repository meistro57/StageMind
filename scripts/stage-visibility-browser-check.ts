// Chromium/Playwright visual visibility & projection readability check (Mission 031).
//
// Proves actual visual readability (NOT merely DOM presence) by inspecting
// computed SVG fill colours, effective background colours, WCAG 2.1 contrast
// ratios, bounding boxes, zero overlap, and captured screenshots across:
//   1. All 19 StageMind Workshop lessons on audience /stage (Slides mode)
//      in normal motion, reduced motion, 1280x720 laptop, 1920x1080 projector,
//      and Projector High-Contrast mode
//   2. All 3 Awakening Minds practice scenes on audience /stage (Spark,
//      Connected Thinking, Awakening Together)
//   3. All 8 supported visual component kinds (bar, line, counter, timeline,
//      progressive-text, node-link, image, sketch with authored & default colours)
//      plus full-canvas sketch non-obstruction
//   4. Cartridge Studio live preview and Node Composer compiled preview
//   5. Safety & isolation boundaries: Demo mode, STOP, blackout, blank, mute,
//      private note non-leakage, and Studio draft isolation from active /stage
//
// Offline only — no paid API calls, microphone, or external network requests.
// Run with:
//   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/stage-visibility-browser-check.ts

import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { launchChromium, startDirectorFixture } from './browser-check-helpers.ts';

const SHOT_DIR = resolve('docs/assets/stage-visibility');
await mkdir(SHOT_DIR, { recursive: true });

interface TextAudit {
  text: string;
  className: string;
  fillAttr: string | null;
  computedFill: string;
  computedOpacity: number;
  bgColor: string;
  contrast: number;
  fontSizePx: number;
  rect: { x: number; y: number; width: number; height: number };
}

interface ContrastSummary {
  textCount: number;
  minContrast: number;
  minPrimaryContrast: number;
  blackTextCount: number;
  invisibleCount: number;
  clippedCount: number;
  samples: TextAudit[];
}

const AUDIT_FN = (opts: { containerSelector: string; bgSelector?: string }) => {
  const parseRgb = (raw: string): [number, number, number] | null => {
    const m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/.exec(raw);
    if (!m) return null;
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  };
  const lum = ([r, g, b]: [number, number, number]) => {
    const ch = (v: number) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
  };
  const ratio = (a: [number, number, number], b: [number, number, number]) => {
    const l1 = lum(a);
    const l2 = lum(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };

  const container = document.querySelector(opts.containerSelector);
  const bgEl = (opts.bgSelector ? document.querySelector(opts.bgSelector) : container) ?? document.body;
  const resolveOpaqueBg = (el: Element | null): [number, number, number] => {
    let cur: Element | null = el;
    while (cur) {
      const bg = getComputedStyle(cur).backgroundColor;
      const m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/.exec(bg);
      if (m) {
        const alpha = m[4] === undefined ? 1 : Number(m[4]);
        if (alpha > 0.5) return [Number(m[1]), Number(m[2]), Number(m[3])];
      }
      cur = cur.parentElement;
    }
    return [18, 12, 7];
  };

  const bgRgb = resolveOpaqueBg(bgEl);
  const bgStr = `rgb(${bgRgb[0]}, ${bgRgb[1]}, ${bgRgb[2]})`;
  const svg = container?.querySelector('svg');
  if (!svg) return null;

  const containerRect = container!.getBoundingClientRect();
  const nodeRect = svg.querySelector('.visual-node');
  const nodeBgRgb = nodeRect ? (parseRgb(getComputedStyle(nodeRect).fill) ?? bgRgb) : bgRgb;

  const textEls = Array.from(svg.querySelectorAll('text'));
  const samples: TextAudit[] = [];
  let minContrast = Infinity;
  let minPrimaryContrast = Infinity;
  let blackTextCount = 0;
  let invisibleCount = 0;
  let clippedCount = 0;

  for (const el of textEls) {
    const cs = getComputedStyle(el);
    const fgRgb = parseRgb(cs.fill) ?? [0, 0, 0];
    const isNodeLabel = (el.getAttribute('class') ?? '').includes('visual-node-label');
    const effBg = isNodeLabel ? nodeBgRgb : bgRgb;
    const c = ratio(fgRgb, effBg);
    const opacity = Number(cs.opacity);
    const rect = el.getBoundingClientRect();
    const isSecondary = (el.getAttribute('class') ?? '').includes('visual-provenance') || (el.textContent ?? '').toLowerCase().includes('muted');
    if (c < minContrast) minContrast = c;
    if (!isSecondary && c < minPrimaryContrast) minPrimaryContrast = c;
    if (fgRgb[0] === 0 && fgRgb[1] === 0 && fgRgb[2] === 0) blackTextCount += 1;
    if (opacity < 0.85 || rect.width <= 0 || rect.height <= 0) invisibleCount += 1;
    if (
      rect.left < containerRect.left - 4 ||
      rect.right > containerRect.right + 4 ||
      rect.top < containerRect.top - 4 ||
      rect.bottom > containerRect.bottom + 4
    ) {
      clippedCount += 1;
    }
    samples.push({
      text: (el.textContent ?? '').trim().slice(0, 72),
      className: el.getAttribute('class') ?? '',
      fillAttr: el.getAttribute('fill'),
      computedFill: cs.fill,
      computedOpacity: opacity,
      bgColor: isNodeLabel ? `rgb(${effBg[0]}, ${effBg[1]}, ${effBg[2]})` : bgStr,
      contrast: Number(c.toFixed(2)),
      fontSizePx: Number.parseFloat(cs.fontSize) || 0,
      rect: {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
    });
  }

  return {
    textCount: samples.length,
    minContrast: Number(minContrast.toFixed(2)),
    minPrimaryContrast: Number(minPrimaryContrast.toFixed(2)),
    blackTextCount,
    invisibleCount,
    clippedCount,
    samples,
  } as ContrastSummary;
};

async function postJson(base: string, path: string, body: unknown) {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { origin: base, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, ok: res.ok, body: text ? JSON.parse(text) : null };
}

function assertContrastPass(label: string, summary: ContrastSummary | null, opts: { allowClipped?: boolean } = {}) {
  assert.ok(summary, `${label}: expected rendered SVG`);
  assert.ok(summary.textCount >= 2, `${label}: expected >= 2 SVG text nodes, got ${summary.textCount}`);
  assert.equal(summary.blackTextCount, 0, `${label}: found black rgb(0,0,0) SVG text`);
  assert.equal(summary.invisibleCount, 0, `${label}: found invisible (opacity<0.85 or 0-size) SVG text`);
  assert.ok(summary.minContrast >= 4.5, `${label}: min contrast ${summary.minContrast}:1 < 4.5:1`);
  assert.ok(summary.minPrimaryContrast >= 7.0, `${label}: min primary contrast ${summary.minPrimaryContrast}:1 < 7.0:1`);
  if (!opts.allowClipped) {
    assert.equal(summary.clippedCount, 0, `${label}: ${summary.clippedCount} SVG text elements clipped outside container`);
  }
}

const { browser } = await launchChromium();
const app = await startDirectorFixture({ withProduction: false, withNarration: false });
await cp(resolve('examples/productions/stagemind-workshop'), resolve(app.productionsDir, 'stagemind-workshop'), { recursive: true });
await cp(resolve('examples/productions/awakening-minds-practice'), resolve(app.productionsDir, 'awakening-minds-practice'), { recursive: true });

// Create a small fixture production exercising all 8 visual component kinds + a pure full-canvas sketch.
const allKindsDir = join(app.productionsDir, 'all-visual-kinds');
await mkdir(join(allKindsDir, 'media'), { recursive: true });
// 1x1 valid warm-gold PNG for the image component (offline, zero external URLs)
const tinyPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAADklEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
await writeFile(join(allKindsDir, 'media', 'sample.png'), tinyPng);
const allKindsManifest = {
  id: 'all-visual-kinds',
  revision: 1,
  title: 'All Eight Visual Components Audit',
  scenes: [
    { id: 's-bar', title: 'Bar Chart Audit', body: 'Comparing measured workshop completion.', visual: 'v-bar', notes: 'PRIVATE-AUDIT-NOTE-BAR' },
    { id: 's-line', title: 'Line Chart Audit', body: 'Tracking clarity across iterations.', visual: 'v-line' },
    { id: 's-counter', title: 'Counter Audit', body: 'Key rehearsal metric with target.', visual: 'v-counter' },
    { id: 's-timeline', title: 'Timeline Audit', body: 'Show milestones from doors to Q&A.', visual: 'v-timeline' },
    { id: 's-text', title: 'Progressive Text Audit', body: 'Sequential points for projection.', visual: 'v-text' },
    { id: 's-graph', title: 'Node Link Audit', body: 'Connected concepts in a clean diagram.', visual: 'v-graph' },
    { id: 's-image', title: 'Image Audit', body: 'Local image figure with readable caption.', visual: 'v-image' },
    { id: 's-sketch', title: 'Full-Canvas Sketch Audit', body: 'Should never obstruct the sketch.', visual: 'v-sketch' },
  ],
  visuals: [
    {
      version: 1, id: 'v-bar', width: 1280,
      components: [{
        kind: 'bar', id: 'c-bar', title: 'Completion by Stage', illustrative: true, units: '%', source: 'offline audit fixture',
        data: [{ label: 'Plan', value: 35 }, { label: 'Build', value: 72 }, { label: 'Rehearse', value: 94 }],
      }],
    },
    {
      version: 1, id: 'v-line', width: 1280,
      components: [{
        kind: 'line', id: 'c-line', title: 'Clarity Score Over Rehearsals', illustrative: true, source: 'offline audit fixture',
        data: [{ x: 1, y: 40, label: 'Run 1' }, { x: 2, y: 74, label: 'Run 2' }, { x: 3, y: 95, label: 'Show' }],
      }],
    },
    {
      version: 1, id: 'v-counter', width: 1280,
      components: [{
        kind: 'counter', id: 'c-counter', title: 'Rehearsal Readiness', illustrative: true, units: '%', source: 'offline audit fixture',
        value: 96, target: 100,
      }],
    },
    {
      version: 1, id: 'v-timeline', width: 1280,
      components: [{
        kind: 'timeline', id: 'c-timeline', title: 'Evening Run Sheet', illustrative: true, units: 'min', source: 'offline audit fixture',
        events: [
          { label: 'Doors', at: 0, note: 'House opens' },
          { label: 'Opening', at: 10, note: 'Welcome slide' },
          { label: 'Live Demo', at: 25, note: 'Interactive stage' },
          { label: 'Q&A', at: 40, note: 'Open discussion' },
        ],
      }],
    },
    {
      version: 1, id: 'v-text', width: 1280,
      components: [{
        kind: 'progressive-text', id: 'c-text', title: 'Projection Checklist', illustrative: true, source: 'offline audit fixture',
        steps: ['High-contrast foreground on dark stage.', 'Readable scene title above the canvas.', 'Honors reduced motion cleanly.'],
      }],
    },
    {
      version: 1, id: 'v-graph', width: 1280,
      components: [{
        kind: 'node-link', id: 'c-graph', title: 'StageMind Topology', illustrative: true, source: 'offline audit fixture',
        nodes: [{ id: 'dir', label: 'Director' }, { id: 'srv', label: 'Server' }, { id: 'stg', label: 'Audience Stage' }, { id: 'rem', label: 'Pocket Remote' }],
        links: [{ from: 'dir', to: 'srv' }, { from: 'srv', to: 'stg' }, { from: 'rem', to: 'srv' }],
      }],
    },
    {
      version: 1, id: 'v-image', width: 1280,
      components: [{
        kind: 'image', id: 'c-image', title: 'Local Media Preview', illustrative: true, source: 'offline audit fixture',
        src: 'media/sample.png', alt: 'Warm gold local PNG asset rendered with readable alt text',
      }],
    },
    {
      version: 1, id: 'v-sketch', width: 1280,
      components: [{
        kind: 'sketch', id: 'c-sketch', title: 'Full-Canvas Diagram', illustrative: true, source: 'offline audit fixture',
        height: 440,
        elements: [
          { id: 'orbit-ring', kind: 'ellipse', cx: 640, cy: 220, rx: 300, ry: 120, fill: 'transparent', stroke: 'dim', strokeWidth: 2 },
          { id: 'sun', kind: 'circle', cx: 640, cy: 220, r: 44, fill: 'sun', stroke: 'gold', strokeWidth: 3 },
          { id: 'sun-label', kind: 'text', x: 640, y: 294, text: 'Authored Gold Label', size: 24, align: 'middle', color: 'gold' },
          { id: 'default-label', kind: 'text', x: 640, y: 74, text: 'Unauthored Theme Ink Label', size: 24, align: 'middle' },
          { id: 'muted-label', kind: 'text', x: 640, y: 378, text: 'Authored Muted Secondary Label', size: 18, align: 'middle', color: 'muted' },
        ],
      }],
    },
  ],
  media: ['media/sample.png'],
  references: [],
  briefing: 'PRIVATE-AUDIT-BRIEFING',
  directorNotes: 'PRIVATE-AUDIT-DIRECTOR-NOTES',
};
await writeFile(join(allKindsDir, 'production.json'), JSON.stringify(allKindsManifest, null, 2), 'utf8');

const evidence: Record<string, unknown> = {
  checkedAt: new Date().toISOString(),
  workshopLessons: [],
  awakeningMindsScenes: [],
  allVisualComponents: [],
  studioAndComposer: {},
  safetyAndIsolation: {},
  screenshots: [],
};

const shots: string[] = [];
const recordShot = async (page: any, name: string, fullPage = false) => {
  const path = join(SHOT_DIR, `${name}.png`);
  await page.screenshot({ path, fullPage });
  shots.push(`docs/assets/stage-visibility/${name}.png`);
  return path;
};

const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
const pageErrors: string[] = [];

try {
  const stage = await context.newPage();
  stage.on('pageerror', (err: Error) => pageErrors.push(`stage: ${err.message}`));
  await stage.goto(`${app.base}/stage`, { waitUntil: 'domcontentloaded' });

  // ---------------------------------------------------------------------------
  // 1. ALL 19 STAGEMIND WORKSHOP LESSONS ON /stage
  // ---------------------------------------------------------------------------
  const workshopManifest = JSON.parse(await readFile(resolve('examples/productions/stagemind-workshop/production.json'), 'utf8'));
  assert.equal(workshopManifest.scenes.length, 19);
  const actWorkshop = await postJson(app.base, '/api/production/activate', { id: 'stagemind-workshop' });
  assert.equal(actWorkshop.status, 200);

  const workshopReports: unknown[] = [];
  const workshopVisualById = new Map((workshopManifest.visuals ?? []).map((v: any) => [v.id, v]));
  for (let i = 0; i < workshopManifest.scenes.length; i += 1) {
    const scene = workshopManifest.scenes[i];
    const expectedVisual: any = workshopVisualById.get(scene.visual);
    const expectedComp = expectedVisual?.components?.[0];
    const expectedSnippet = expectedComp?.kind === 'node-link'
      ? expectedComp.nodes[0].label
      : expectedComp?.steps?.[0] ?? '';
    if (i > 0) {
      const go = await postJson(app.base, '/api/stage/command', { type: 'goto', slide: i });
      assert.equal(go.status, 200, `goto workshop lesson ${i + 1}`);
    }
    await stage.waitForFunction(
      ({ expectedTitle, snippet }: { expectedTitle: string; snippet: string }) =>
        (document.querySelector('#title')?.textContent ?? '') === expectedTitle &&
        document.body.dataset.canvas === 'true' &&
        (document.querySelector('#canvas')?.textContent ?? '').includes(snippet),
      { expectedTitle: scene.title, snippet: expectedSnippet },
      { timeout: 10000 },
    );
    await stage.waitForTimeout(250);

    const layout = await stage.evaluate(() => {
      const stageEl = document.querySelector('#stage')!;
      const canvasEl = document.querySelector('#canvas')!;
      const titleEl = document.querySelector('#title')!;
      const bodyEl = document.querySelector('#body')!;
      const slideNoEl = document.querySelector('#slide-no')!;
      const stageRect = stageEl.getBoundingClientRect();
      const canvasRect = canvasEl.getBoundingClientRect();
      const titleCs = getComputedStyle(titleEl);
      return {
        canvasLayout: document.body.dataset.canvasLayout,
        stageVisible: getComputedStyle(stageEl).visibility === 'visible',
        titleText: titleEl.textContent,
        titleColor: titleCs.color,
        bodyText: bodyEl.textContent,
        slideNo: slideNoEl.textContent,
        headerBottom: Math.round(stageRect.bottom),
        canvasTop: Math.round(canvasRect.top),
        noHeaderOverlap: stageRect.bottom <= canvasRect.top + 1,
        domText: document.body.innerText,
      };
    });

    assert.equal(layout.canvasLayout, 'contextual', `Workshop lesson ${i + 1} should use contextual layout`);
    assert.equal(layout.stageVisible, true, `Workshop lesson ${i + 1} scene header must be visible`);
    assert.equal(layout.noHeaderOverlap, true, `Workshop lesson ${i + 1} header must not overlap canvas`);
    assert.equal(layout.slideNo, `${i + 1} / 19`);
    // Private speaker notes must never leak onto the audience stage.
    assert.ok(!layout.domText.includes(scene.notes.slice(0, 28)), `Workshop lesson ${i + 1} leaked private note`);

    const audit = await stage.evaluate(AUDIT_FN, { containerSelector: '#canvas' });
    assertContrastPass(`Workshop lesson ${i + 1} (${scene.id})`, audit);
    workshopReports.push({
      lesson: i + 1,
      sceneId: scene.id,
      title: scene.title,
      canvasLayout: layout.canvasLayout,
      minContrast: audit!.minContrast,
      minPrimaryContrast: audit!.minPrimaryContrast,
      textCount: audit!.textCount,
    });

    if (i === 0) await recordShot(stage, 'workshop-lesson-01-slides-1280');
    if (i === 10) await recordShot(stage, 'workshop-lesson-11-world-1280');
    if (i === 18) await recordShot(stage, 'workshop-lesson-19-nodelink-1280');
  }
  evidence.workshopLessons = workshopReports;
  console.log(`PASS all 19 StageMind Workshop lessons on /stage (min contrast across all 19: ${Math.min(...(workshopReports as any[]).map((r) => r.minContrast))}:1)`);

  // Check 1920x1080 projector viewport + Projector High-Contrast mode + reduced motion on Workshop Lesson 01
  await postJson(app.base, '/api/stage/command', { type: 'goto', slide: 0 });
  await stage.setViewportSize({ width: 1920, height: 1080 });
  await stage.emulateMedia({ reducedMotion: 'reduce' });
  await stage.evaluate(() => {
    document.documentElement.dataset.hiveContrast = 'projector';
  });
  // Trigger a fresh render under reduced-motion
  await postJson(app.base, '/api/stage/command', { type: 'goto', slide: 1 });
  await postJson(app.base, '/api/stage/command', { type: 'goto', slide: 0 });
  await stage.waitForFunction(() => (document.querySelector('#title')?.textContent ?? '').includes('01 — Your first cartridge'), { timeout: 5000 });
  await stage.waitForTimeout(200);
  const projectorReduced = await stage.evaluate(() => {
    const svg = document.querySelector('#canvas svg');
    return {
      hasAnimate: Boolean(svg?.querySelector('animate, animateTransform, animateMotion')),
      svgWidth: Math.round(svg?.getBoundingClientRect().width ?? 0),
    };
  });
  assert.equal(projectorReduced.hasAnimate, false, 'reduced motion must emit no SMIL <animate> elements');
  assert.ok(projectorReduced.svgWidth >= 1400, `1920px projector should scale SVG up for projection readability, got ${projectorReduced.svgWidth}px`);
  const projectorAudit = await stage.evaluate(AUDIT_FN, { containerSelector: '#canvas' });
  assertContrastPass('Workshop Lesson 01 (1920x1080 projector reduced-motion)', projectorAudit);
  await recordShot(stage, 'workshop-lesson-01-projector-1920-reduced');
  console.log(`PASS 1920x1080 projector + high-contrast + reduced-motion (svgWidth=${projectorReduced.svgWidth}px, minContrast=${projectorAudit!.minContrast}:1)`);

  // Reset viewport, contrast, and motion back to standard 1280x720
  await stage.setViewportSize({ width: 1280, height: 720 });
  await stage.emulateMedia({ reducedMotion: 'no-preference' });
  await stage.evaluate(() => {
    delete document.documentElement.dataset.hiveContrast;
  });

  // ---------------------------------------------------------------------------
  // 2. ALL 3 AWAKENING MINDS PRACTICE SCENES ON /stage
  // ---------------------------------------------------------------------------
  const awakeningManifest = JSON.parse(await readFile(resolve('examples/productions/awakening-minds-practice/production.json'), 'utf8'));
  const actAwakening = await postJson(app.base, '/api/production/activate', { id: 'awakening-minds-practice' });
  assert.equal(actAwakening.status, 200);

  const awakeningReports: unknown[] = [];
  for (let i = 0; i < awakeningManifest.scenes.length; i += 1) {
    const scene = awakeningManifest.scenes[i];
    if (i > 0) {
      await postJson(app.base, '/api/stage/command', { type: 'goto', slide: i });
    }
    await stage.waitForFunction(
      (expectedTitle: string) => (document.querySelector('#title')?.textContent ?? '') === expectedTitle,
      scene.title,
      { timeout: 10000 },
    );
    await stage.waitForTimeout(scene.visual ? 1600 : 350);

    const domText = await stage.evaluate(() => document.body.innerText);
    assert.ok(!domText.includes('PRIVATE NOTE'), `Awakening Minds scene ${i + 1} leaked private note`);
    assert.ok(!domText.includes('PRIVATE BRIEFING'), `Awakening Minds scene ${i + 1} leaked private briefing`);

    if (scene.visual) {
      const audit = await stage.evaluate(AUDIT_FN, { containerSelector: '#canvas' });
      assertContrastPass(`Awakening Minds scene ${i + 1} (${scene.id})`, audit);
      // Verify node-link labels fit inside their node pills on Scene 3
      if (scene.id === 'awakening') {
        const fit = await stage.evaluate(() => {
          const nodes = Array.from(document.querySelectorAll('#canvas .visual-node'));
          const labels = Array.from(document.querySelectorAll('#canvas .visual-node-label'));
          return nodes.map((n, idx) => {
            const nr = n.getBoundingClientRect();
            const lr = labels[idx]!.getBoundingClientRect();
            return {
              label: labels[idx]!.textContent,
              fitsInside: lr.left >= nr.left - 1 && lr.right <= nr.right + 1 && lr.top >= nr.top - 1 && lr.bottom <= nr.bottom + 1,
            };
          });
        });
        assert.ok(fit.length === 3 && fit.every((f) => f.fitsInside), `Awakening Minds node labels must fit inside pills: ${JSON.stringify(fit)}`);
      }
      awakeningReports.push({ scene: i + 1, id: scene.id, title: scene.title, minContrast: audit!.minContrast, minPrimaryContrast: audit!.minPrimaryContrast });
    } else {
      const slideCheck = await stage.evaluate(() => {
        const stageEl = document.querySelector('#stage')!;
        const titleEl = document.querySelector('#title')!;
        return {
          canvasHidden: (document.querySelector('#canvas') as HTMLElement).hidden,
          stageVisible: getComputedStyle(stageEl).visibility === 'visible',
          titleColor: getComputedStyle(titleEl).color,
        };
      });
      assert.equal(slideCheck.canvasHidden, true);
      assert.equal(slideCheck.stageVisible, true);
      awakeningReports.push({ scene: i + 1, id: scene.id, title: scene.title, mode: 'text-slide', titleColor: slideCheck.titleColor });
    }
    await recordShot(stage, `awakening-scene-0${i + 1}-${scene.id}`);
  }
  evidence.awakeningMindsScenes = awakeningReports;
  console.log('PASS all 3 Awakening Minds practice scenes on /stage');

  // ---------------------------------------------------------------------------
  // 3. ALL 8 SUPPORTED VISUAL COMPONENT KINDS + FULL-CANVAS SKETCH AUDIT
  // ---------------------------------------------------------------------------
  const actAll = await postJson(app.base, '/api/production/activate', { id: 'all-visual-kinds' });
  assert.equal(actAll.status, 200);
  const compReports: unknown[] = [];

  const allKindsVisualById = new Map(allKindsManifest.visuals.map((v) => [v.id, v]));
  for (let i = 0; i < allKindsManifest.scenes.length; i += 1) {
    const scene = allKindsManifest.scenes[i];
    const comp: any = allKindsVisualById.get(scene.visual)?.components?.[0];
    const expectedText = comp?.kind === 'sketch'
      ? 'Authored Gold Label'
      : comp?.kind === 'node-link'
        ? comp.nodes[0].label
        : comp?.kind === 'progressive-text'
          ? comp.steps[0]
          : comp?.kind === 'timeline'
            ? comp.events[0].label
            : comp?.kind === 'bar'
              ? comp.data[0].label
              : comp?.kind === 'line'
                ? comp.data[0].label
                : comp?.kind === 'image'
                  ? comp.alt
                  : comp?.title ?? '';
    if (i > 0) await postJson(app.base, '/api/stage/command', { type: 'goto', slide: i });
    await stage.waitForFunction(
      ({ expectedTitle, snippet }: { expectedTitle: string; snippet: string }) =>
        (document.querySelector('#title')?.textContent ?? '') === expectedTitle &&
        document.body.dataset.canvas === 'true' &&
        (document.querySelector('#canvas')?.textContent ?? '').includes(snippet),
      { expectedTitle: scene.title, snippet: expectedText },
      { timeout: 10000 },
    );
    await stage.waitForTimeout(700);

    const layout = await stage.evaluate(() => ({
      canvasLayout: document.body.dataset.canvasLayout,
      stageVisibility: getComputedStyle(document.querySelector('#stage')!).visibility,
    }));
    const audit = await stage.evaluate(AUDIT_FN, { containerSelector: '#canvas' });
    assertContrastPass(`Component ${scene.id}`, audit);

    if (scene.id === 's-sketch') {
      assert.equal(layout.canvasLayout, 'full', 'pure sketch must use full-canvas unobstructed layout');
      assert.equal(layout.stageVisibility, 'hidden', 'stage header must not obstruct full-canvas sketch');
      // Verify authored gold colour is preserved while unauthored label uses theme ink
      const goldSample = audit!.samples.find((s) => s.text.includes('Authored Gold'));
      const defaultSample = audit!.samples.find((s) => s.text.includes('Unauthored Theme'));
      assert.equal(goldSample?.computedFill, 'rgb(255, 209, 102)', 'authored sketch gold colour must be preserved');
      assert.equal(defaultSample?.computedFill, 'rgb(246, 233, 210)', 'unauthored sketch text must use theme ink');
      await recordShot(stage, 'component-sketch-full-canvas');
    } else {
      assert.equal(layout.canvasLayout, 'contextual', `${scene.id} should show contextual scene header`);
      assert.equal(layout.stageVisibility, 'visible');
      if (scene.id === 's-bar' || scene.id === 's-timeline' || scene.id === 's-counter') {
        await recordShot(stage, `component-${scene.id}`);
      }
    }
    compReports.push({ sceneId: scene.id, canvasLayout: layout.canvasLayout, minContrast: audit!.minContrast, minPrimaryContrast: audit!.minPrimaryContrast });
  }
  evidence.allVisualComponents = compReports;
  console.log('PASS all 8 visual component kinds + full-canvas sketch non-obstruction');

  // ---------------------------------------------------------------------------
  // 4. SAFETY & ISOLATION BOUNDARIES (Demo, STOP, blackout, blank, mute)
  // ---------------------------------------------------------------------------
  await postJson(app.base, '/api/production/activate', { id: 'stagemind-workshop' });
  await stage.waitForFunction(() => (document.querySelector('#title')?.textContent ?? '').includes('01 — Your first cartridge'), { timeout: 10000 });
  await stage.waitForTimeout(400);

  // Demo mode: hides canvas, shows gold DEMO overlay
  await postJson(app.base, '/api/stage/command', { type: 'mode', mode: 'demo' });
  await stage.waitForFunction(
    () => document.body.dataset.mode === 'demo' && Number(getComputedStyle(document.querySelector('#mode-word')!).opacity) >= 0.99,
    { timeout: 5000 },
  );
  const demoState = await stage.evaluate(() => ({
    canvasHidden: (document.querySelector('#canvas') as HTMLElement).hidden,
    modeWord: document.querySelector('#mode-word')?.textContent,
    modeOpacity: Number(getComputedStyle(document.querySelector('#mode-word')!).opacity),
  }));
  assert.equal(demoState.canvasHidden, true);
  assert.equal(demoState.modeWord, 'Demo');
  assert.ok(demoState.modeOpacity >= 0.99, `expected Demo overlay opacity >= 0.99, got ${demoState.modeOpacity}`);

  // Back to slides + mute -> visual stays visible, Muted badge shows
  await postJson(app.base, '/api/stage/command', { type: 'mode', mode: 'slides' });
  await postJson(app.base, '/api/stage/command', { type: 'mute', muted: true });
  await stage.waitForFunction(() => document.body.dataset.muted === 'true' && document.body.dataset.canvas === 'true', { timeout: 5000 });
  const muteBadge = await stage.evaluate(() => document.querySelector('#badge')?.textContent);
  assert.equal(muteBadge, 'Muted');

  // Blank mode -> hides canvas & stage
  await postJson(app.base, '/api/stage/command', { type: 'mode', mode: 'blank' });
  await stage.waitForFunction(() => document.body.dataset.mode === 'blank', { timeout: 5000 });
  const blankHidden = await stage.evaluate(() => (document.querySelector('#canvas') as HTMLElement).hidden);
  assert.equal(blankHidden, true);

  // STOP -> atomic stopped + blackout + muted, canvas hidden, stage display:none
  await postJson(app.base, '/api/stage/command', { type: 'mode', mode: 'slides' });
  await postJson(app.base, '/api/stage/command', { type: 'emergency-stop' });
  await stage.waitForFunction(() => document.body.dataset.stopped === 'true', { timeout: 5000 });
  const stopState = await stage.evaluate(() => ({
    canvasHidden: (document.querySelector('#canvas') as HTMLElement).hidden,
    canvasLayout: document.body.dataset.canvasLayout ?? null,
    stageDisplay: getComputedStyle(document.querySelector('#stage')!).display,
    badge: document.querySelector('#badge')?.textContent,
    mode: document.body.dataset.mode,
    muted: document.body.dataset.muted,
  }));
  assert.equal(stopState.canvasHidden, true);
  assert.equal(stopState.canvasLayout, null);
  assert.equal(stopState.stageDisplay, 'none');
  assert.equal(stopState.mode, 'blackout');
  assert.equal(stopState.muted, 'true');
  assert.equal(stopState.badge, 'Stopped');

  // Clear STOP + return to slides so stage is active before Studio isolation check
  await postJson(app.base, '/api/stage/command', { type: 'clear-emergency' });
  await postJson(app.base, '/api/stage/command', { type: 'mode', mode: 'slides' });
  await stage.waitForFunction(() => document.body.dataset.stopped === 'false' && document.body.dataset.canvas === 'true', { timeout: 5000 });
  const stageBeforeStudio = await (await fetch(`${app.base}/api/stage/state`)).json();

  // Check /api/stage/visual/<id> contains no private notes
  const visPayload = await (await fetch(`${app.base}/api/stage/visual/visual-welcome`)).text();
  assert.ok(!visPayload.includes('Keep the tutorial in Director/Stage'), 'visual payload must never contain scene notes');

  // ---------------------------------------------------------------------------
  // 5. CARTRIDGE STUDIO & NODE COMPOSER VISUAL READABILITY + ISOLATION
  // ---------------------------------------------------------------------------
  const studio = await context.newPage();
  studio.on('pageerror', (err: Error) => pageErrors.push(`studio: ${err.message}`));
  await studio.setViewportSize({ width: 1440, height: 900 });
  await studio.goto(`${app.base}/studio`, { waitUntil: 'domcontentloaded' });
  await studio.waitForFunction(() => Boolean((window as any).__studio?.state?.manifest), { timeout: 10000 });

  // Open stagemind-workshop in Studio
  const wsDraft = await postJson(app.base, '/api/studio/drafts/from-production', { productionId: 'stagemind-workshop' });
  assert.equal(wsDraft.ok, true);
  await studio.evaluate(async (id: string) => {
    await (window as any).__studio.refreshDrafts(id);
    await (window as any).__studio.loadDraft(id);
  }, wsDraft.body.draft.draftId);
  await studio.waitForFunction(() => (window as any).__studio?.state?.manifest?.id === 'stagemind-workshop', { timeout: 10000 });

  // 5a. Node Composer compiled preview readability
  await studio.waitForFunction(() => Boolean(document.querySelector('#composer-preview-stage svg')), { timeout: 10000 });
  const composerAudit = await studio.evaluate(AUDIT_FN, { containerSelector: '#composer-preview-stage' });
  assertContrastPass('Node Composer compiled preview (Workshop)', composerAudit);
  await studio.locator('#composer-preview-stage').scrollIntoViewIfNeeded();
  await recordShot(studio, 'studio-composer-preview-workshop');

  // 5b. Switch to Cartridge Workspace live preview & check Workshop Lesson 01
  await studio.click('#studio-workspace-cartridge');
  await studio.waitForFunction(() => Boolean(document.querySelector('#studio-preview-visual svg')), { timeout: 10000 });
  await studio.waitForTimeout(1400);
  const studioPreviewCheck = await studio.evaluate(() => {
    const stageEl = document.querySelector('#studio-preview-stage') as HTMLElement;
    const copyEl = document.querySelector('.studio-preview-copy')!;
    const visEl = document.querySelector('#studio-preview-visual')!;
    return {
      hasVisual: stageEl.dataset.hasVisual,
      noOverlap: copyEl.getBoundingClientRect().bottom <= visEl.getBoundingClientRect().top + 1,
    };
  });
  assert.equal(studioPreviewCheck.hasVisual, 'true');
  assert.equal(studioPreviewCheck.noOverlap, true, 'Studio preview title band must not overlap SVG visual');
  const studioWorkshopAudit = await studio.evaluate(AUDIT_FN, { containerSelector: '#studio-preview-visual', bgSelector: '#studio-preview-stage' });
  assertContrastPass('Cartridge Studio live preview (Workshop Lesson 01)', studioWorkshopAudit);
  await recordShot(studio, 'studio-live-preview-workshop');

  // 5c. Open Awakening Minds in Studio and verify Scene 1 (progressive-text), Scene 2 (Living World), Scene 3 (node-link)
  const amDraft = await postJson(app.base, '/api/studio/drafts/from-production', { productionId: 'awakening-minds-practice' });
  assert.equal(amDraft.ok, true);
  await studio.evaluate(async (id: string) => {
    await (window as any).__studio.refreshDrafts(id);
    await (window as any).__studio.loadDraft(id);
  }, amDraft.body.draft.draftId);
  await studio.waitForFunction(() => (window as any).__studio?.state?.manifest?.id === 'awakening-minds-practice', { timeout: 10000 });
  await studio.click('#studio-workspace-cartridge');
  await studio.waitForFunction(() => Boolean(document.querySelector('#studio-preview-visual svg')), { timeout: 10000 });
  await studio.waitForTimeout(1400);
  const studioAm1Audit = await studio.evaluate(AUDIT_FN, { containerSelector: '#studio-preview-visual', bgSelector: '#studio-preview-stage' });
  assertContrastPass('Studio Awakening Minds Scene 1', studioAm1Audit);

  // Scene 2: Living World (emergent-network)
  await studio.click('#studio-scene-list [data-scene-id="connection"]');
  await studio.waitForFunction(() => Boolean(document.querySelector('#studio-preview-living canvas')), { timeout: 10000 });
  await studio.waitForTimeout(350);
  await recordShot(studio, 'studio-awakening-scene-02-world');

  // Scene 3: node-link visual
  await studio.click('#studio-scene-list [data-scene-id="awakening"]');
  await studio.waitForFunction(() => Boolean(document.querySelector('#studio-preview-visual svg .visual-node')), { timeout: 10000 });
  await studio.waitForTimeout(300);
  const studioAm3Audit = await studio.evaluate(AUDIT_FN, { containerSelector: '#studio-preview-visual', bgSelector: '#studio-preview-stage' });
  assertContrastPass('Studio Awakening Minds Scene 3', studioAm3Audit);
  await recordShot(studio, 'studio-awakening-scene-03-nodelink');

  // Confirm active audience /stage was completely untouched by Studio draft loading & navigation!
  const stageAfterStudio = await (await fetch(`${app.base}/api/stage/state`)).json();
  assert.deepEqual(stageAfterStudio, stageBeforeStudio, 'Studio authoring must never disturb active audience /stage');

  evidence.studioAndComposer = {
    composerWorkshopMinContrast: composerAudit!.minContrast,
    studioWorkshopMinContrast: studioWorkshopAudit!.minContrast,
    studioAwakening1MinContrast: studioAm1Audit!.minContrast,
    studioAwakening3MinContrast: studioAm3Audit!.minContrast,
    studioNoHeaderOverlap: studioPreviewCheck.noOverlap,
  };
  evidence.safetyAndIsolation = {
    demoOverlayVerified: true,
    muteBadgeVerified: true,
    blankHiddenVerified: true,
    stopLatchedAndHidden: true,
    privateNotesNotLeaked: true,
    studioIsolatedFromLiveStage: true,
  };
  evidence.screenshots = shots;

  assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`);
  await writeFile(resolve('docs/stage-visibility-browser-evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
  console.log(`PASS Studio, Node Composer, and all safety/isolation boundaries (${shots.length} screenshots saved)`);
} finally {
  await context.close();
  await app.close();
  await browser.close();
}
