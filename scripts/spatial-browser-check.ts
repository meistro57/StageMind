import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startCanvasStudio } from './canvas-studio.ts';
import { validateVisual } from '../server/visual.ts';
import { spatialFixtures, type SpatialFixture } from '../tests/spatial-fixtures.ts';
import { solarSystemInspectionScenario } from '../tests/solar-system-inspection.ts';
import { correctedSolarSystemScenario } from '../tests/solar-system-corrected.ts';
import { hitTestSpatialPoint } from './canvas-studio/spatial.js';

const OUT_DIR = '/home/mark/StageMind/.stagemind/spatial-browser';
const FIXTURE_OUT = join(OUT_DIR, 'fixtures');

async function loadChromium() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE,
    'playwright',
  ].filter(Boolean) as string[];
  for (const raw of candidates) {
    const specifier = raw.startsWith('/') ? pathToFileURL(raw).href : raw;
    try {
      const mod = await import(specifier);
      if (mod.chromium) return mod.chromium;
    } catch {
      // Try the next candidate.
    }
  }
  throw new Error('Playwright is not available. Set PLAYWRIGHT_MODULE to an existing playwright/index.mjs path.');
}

function hasDiagnostic(report: any, code: string): boolean {
  return Array.isArray(report.diagnostics) && report.diagnostics.some((entry: any) => entry.code === code);
}

function hasRelationship(report: any, type: string): boolean {
  return Array.isArray(report.relationships) && report.relationships.some((entry: any) => entry.type === type);
}

function fixtureElement(report: any, id: string): any {
  return report.elements.find((entry: any) => entry.id === id);
}

async function measureFixtureInPage(page: any, fixtureDocument: unknown, options: Record<string, unknown> = {}) {
  return page.evaluate(async (payload: any) => {
    const visual = await import('/studio/visual.js');
    const spatial = await import('/studio/spatial.js');
    let host = document.getElementById('spatial-fixture-host');
    if (!host) {
      host = document.createElement('div');
      host.id = 'spatial-fixture-host';
      host.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;background:#080b11;padding:12px;';
      document.body.appendChild(host);
    }
    host.textContent = '';
    host.style.transform = payload.transform || '';
    host.style.transformOrigin = '0 0';
    const mount = document.createElement('div');
    host.appendChild(mount);
    const svg = visual.mountVisual(mount, payload.visualDocument, { reducedMotion: Boolean(payload.reducedMotion) });
    const readiness = await spatial.waitForSpatialReady(document);
    if (payload.sampleTimeMs !== undefined && svg) {
      if (typeof svg.pauseAnimations === 'function') svg.pauseAnimations();
      if (typeof svg.setCurrentTime === 'function') svg.setCurrentTime(payload.sampleTimeMs / 1000);
    }
    const report = spatial.measureSpatialScene(svg, payload.visualDocument, {
      revision: payload.revision ?? 1,
      source: payload.source ?? 'fixture',
      reducedMotion: Boolean(payload.reducedMotion),
      ...(payload.sampleTimeMs !== undefined ? { sampleTimeMs: payload.sampleTimeMs } : {}),
      deterministicSample: payload.sampleTimeMs !== undefined,
      paused: payload.sampleTimeMs !== undefined,
      readiness,
    });
    return {
      report,
      hasSvg: Boolean(svg),
      animateCount: svg ? svg.querySelectorAll('animate,animateTransform,animateMotion').length : 0,
    };
  }, { visualDocument: fixtureDocument, ...options });
}

async function measureTimelineFixtureInPage(page: any, fixtureDocument: unknown, options: Record<string, unknown> = {}) {
  return page.evaluate(async (payload: any) => {
    const visual = await import('/studio/visual.js');
    const spatial = await import('/studio/spatial.js');
    let host = document.getElementById('spatial-fixture-host');
    if (!host) {
      host = document.createElement('div');
      host.id = 'spatial-fixture-host';
      host.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;background:#080b11;padding:12px;';
      document.body.appendChild(host);
    }
    host.textContent = '';
    host.style.transform = '';
    const mount = document.createElement('div');
    host.appendChild(mount);
    const svg = visual.mountVisual(mount, payload.visualDocument, { reducedMotion: Boolean(payload.reducedMotion) });
    const readiness = await spatial.waitForSpatialReady(document);
    const timeline = await spatial.measureSpatialTimeline(svg, payload.visualDocument, {
      revision: payload.revision ?? 1,
      source: payload.source ?? 'fixture',
      reducedMotion: Boolean(payload.reducedMotion),
      readiness,
      ...(payload.intervalMs !== undefined ? { intervalMs: payload.intervalMs } : {}),
      ...(payload.maxFrames !== undefined ? { maxFrames: payload.maxFrames } : {}),
      minimumClearance: 12,
    });
    return {
      timeline,
      hasSvg: Boolean(svg),
      animateCount: svg ? svg.querySelectorAll('animate,animateTransform,animateMotion').length : 0,
    };
  }, { visualDocument: fixtureDocument, ...options });
}

function applyScreenMatrix(matrix: number[], point: { x: number; y: number }) {
  const [a, b, c, d, e, f] = matrix;
  return { x: a * point.x + c * point.y + e, y: b * point.x + d * point.y + f };
}

async function freePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const server = createServer();
    server.once('error', rejectPort);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

async function startAudienceStageServer() {
  const port = await freePort();
  const child = spawn(process.execPath, ['server/index.ts'], {
    cwd: '/home/mark/StageMind',
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DIRECTOR_TOKEN: '',
      HOTSPOT_MODE: '',
      OPENAI_API_KEY: '',
      CONTEXT_RETENTION: '0',
      DECK_PATH: '/home/mark/StageMind/client/deck.json',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', (chunk) => { logs += String(chunk); });
  child.stderr.on('data', (chunk) => { logs += String(chunk); });
  const base = `http://127.0.0.1:${port}`;
  let healthy = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(`${base}/healthz`);
      if (response.ok) {
        healthy = true;
        break;
      }
    } catch {
      // Server still starting.
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  if (!healthy) {
    child.kill('SIGKILL');
    throw new Error(`Audience stage server did not start: ${logs.slice(-2000)}`);
  }
  return {
    base,
    logs: () => logs,
    stop: async () => {
      child.kill('SIGTERM');
      await new Promise((resolveWait) => setTimeout(resolveWait, 150));
      if (child.exitCode === null) child.kill('SIGKILL');
    },
  };
}

async function verifyAudienceStageFit(browser: any) {
  const rawMixed = {
    version: 1,
    id: 'audience-stage-fit-mixed',
    width: 1280,
    components: [
      { kind: 'counter', id: 'metric', title: 'Metric', illustrative: true, value: 42, target: 100 },
      { kind: 'bar', id: 'bars', title: 'A bar chart', illustrative: true, units: '%', source: 'stage-fit fixture', data: [{ label: 'A', value: 10 }, { label: 'B', value: 25 }] },
      {
        kind: 'sketch',
        id: 'sketch',
        title: 'Sketch frame',
        illustrative: true,
        width: 1280,
        height: 400,
        elements: [
          { id: 'edge', kind: 'rect', x: 1180, y: 300, w: 100, h: 100, fill: 'accent', stroke: 'ink', strokeWidth: 20 },
          { id: 'label', kind: 'text', x: 30, y: 100, text: 'Audience stage fit check', size: 24, color: 'ink' },
        ],
      },
    ],
  };
  const validation = validateVisual(rawMixed);
  assert.equal(validation.ok, true);
  if (!validation.ok) throw new Error('stage fit fixture invalid');
  const mixedDocument = validation.document;
  const server = await startAudienceStageServer();
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const pageErrors: string[] = [];
  page.on('pageerror', (error: Error) => pageErrors.push(error.message));
  const viewports = [
    { width: 1920, height: 1080 },
    { width: 1280, height: 720 },
    { width: 1024, height: 768 },
    { width: 1440, height: 900 },
    { width: 2560, height: 1080 },
  ];
  const measurements: any[] = [];
  try {
    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.goto(`${server.base}/stage`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#canvas', { state: 'attached', timeout: 10000 });
      await page.waitForTimeout(80);
      const measured = await page.evaluate(async (visualDocument: any) => {
        const visual = await import('/visual.js');
        const canvas = document.querySelector('#canvas');
        canvas.hidden = false;
        canvas.innerHTML = visual.renderVisual(visualDocument, { reducedMotion: false });
        document.body.dataset.canvas = 'true';
        document.body.dataset.mode = 'slides';
        const svg = canvas.querySelector('svg');
        const canvasRect = canvas.getBoundingClientRect();
        const svgRect = svg.getBoundingClientRect();
        const edgeGroup = svg.querySelector('[data-sketch-id="edge"]');
        const edgeRect = edgeGroup.getBoundingClientRect();
        const labelRect = svg.querySelector('[data-sketch-id="label"] text').getBoundingClientRect();
        const reducedSvg = visual.renderVisual(visualDocument, { reducedMotion: true });
        return {
          canvasRect: { x: canvasRect.x, y: canvasRect.y, width: canvasRect.width, height: canvasRect.height },
          svgRect: { x: svgRect.x, y: svgRect.y, width: svgRect.width, height: svgRect.height },
          intrinsicWidth: Number(svg.getAttribute('width')),
          intrinsicHeight: Number(svg.getAttribute('height')),
          viewBox: svg.getAttribute('viewBox'),
          scaleX: svgRect.width / Number(svg.getAttribute('width')),
          scaleY: svgRect.height / Number(svg.getAttribute('height')),
          contained: svgRect.x >= canvasRect.x - 1 && svgRect.y >= canvasRect.y - 1 && svgRect.x + svgRect.width <= canvasRect.x + canvasRect.width + 1 && svgRect.y + svgRect.height <= canvasRect.y + canvasRect.height + 1,
          sketchTransform: svg.querySelector('[data-component-id="sketch"] g[transform]')?.getAttribute('transform'),
          edgeRect: { x: edgeRect.x, y: edgeRect.y, width: edgeRect.width, height: edgeRect.height },
          labelHeight: labelRect.height,
          edgeInsideCanvas: edgeRect.x >= canvasRect.x - 1 && edgeRect.x + edgeRect.width <= canvasRect.x + canvasRect.width + 1,
          reducedHasAnimate: /<animate/.test(reducedSvg),
          reducedContainsSketch: reducedSvg.includes('data-sketch-id="edge"'),
          bodyOverflow: document.body.scrollWidth > window.innerWidth + 1 || document.body.scrollHeight > window.innerHeight + 1,
          documentOverflow: document.documentElement.scrollWidth > window.innerWidth + 1 || document.documentElement.scrollHeight > window.innerHeight + 1,
          edgeAttr: { x: edgeGroup.querySelector('rect').getAttribute('x'), y: edgeGroup.querySelector('rect').getAttribute('y'), width: edgeGroup.querySelector('rect').getAttribute('width'), height: edgeGroup.querySelector('rect').getAttribute('height') },
        };
      }, mixedDocument);
      const mediaReduced = await page.evaluate(async (visualDocument: any) => {
        await window.matchMedia('(prefers-reduced-motion: reduce)');
        const visual = await import('/visual.js');
        return { matches: window.matchMedia('(prefers-reduced-motion: reduce)').matches };
      }, mixedDocument);
      assert.equal(measured.contained, true, `SVG must fit inside audience stage at ${viewport.width}x${viewport.height}`);
      assert.equal(measured.bodyOverflow, false, `body must not overflow at ${viewport.width}x${viewport.height}`);
      assert.equal(measured.documentOverflow, false, `document must not overflow at ${viewport.width}x${viewport.height}`);
      assert.ok(Math.abs(measured.scaleX - measured.scaleY) < 0.005, 'audience stage must preserve aspect ratio without nonuniform scaling');
      assert.equal(measured.sketchTransform, 'translate(80,40)', 'authored sketch origin must remain unchanged');
      assert.deepEqual(measured.edgeAttr, { x: '1180', y: '300', width: '100', height: '100' }, 'authored coordinates must remain unchanged');
      assert.equal(measured.edgeInsideCanvas, true, 'right-edge geometry must remain inside the fitted canvas');
      assert.equal(measured.reducedHasAnimate, false, 'reduced-motion rendering must not emit SMIL animation');
      assert.equal(measured.reducedContainsSketch, true, 'reduced-motion rendering must still contain sketch geometry');
      assert.ok(measured.scaleX >= 0.65, `rendered scale ${measured.scaleX} too small at ${viewport.width}x${viewport.height}`);
      assert.ok(measured.labelHeight >= 15, `24px label rendered height ${measured.labelHeight} too small at ${viewport.width}x${viewport.height}`);
      const pad = 0.03 * viewport.width;
      const availableWidth = viewport.width - 2 * pad;
      const availableHeight = viewport.height - 2 * pad;
      const oldScale = Math.min(availableWidth / 1280, availableHeight / 930);
      const shrinkRatio = measured.scaleX / oldScale;
      assert.ok(shrinkRatio >= 0.88, `expanded viewBox caused unacceptable text shrinkage ratio ${shrinkRatio} at ${viewport.width}x${viewport.height}`);
      measurements.push({ viewport, ...measured, oldScale: Number(oldScale.toFixed(4)), shrinkRatio: Number(shrinkRatio.toFixed(4)), mediaReducedMatches: mediaReduced.matches });
      if (viewport.width === 1280 && viewport.height === 720) {
        await page.screenshot({ path: join(OUT_DIR, '05-audience-stage-fit-1280x720.png'), fullPage: false });
      }
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const reducedMedia = await page.evaluate(async (visualDocument: any) => {
      const visual = await import('/visual.js');
      const matches = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const rendered = visual.renderVisual(visualDocument, { reducedMotion: matches });
      return { matches, hasAnimate: /<animate/.test(rendered), hasSketch: rendered.includes('data-sketch-id="edge"') };
    }, mixedDocument);
    assert.equal(reducedMedia.matches, true);
    assert.equal(reducedMedia.hasAnimate, false);
    assert.equal(reducedMedia.hasSketch, true);
    await writeFile(join(OUT_DIR, 'stage-fit-results.json'), `${JSON.stringify({ measurements, reducedMedia }, null, 2)}\n`);
    assert.deepEqual(pageErrors, [], 'audience stage page must not report page errors');
    return { measurements, reducedMedia, pageErrors };
  } finally {
    await page.close();
    await server.stop();
  }
}

async function measureStudioInPage(page: any, visualDocument: unknown, revision: number, source: string) {
  return page.evaluate(async (payload: any) => {
    const spatial = await import('/studio/spatial.js');
    const svg = document.querySelector('#canvas-mount svg');
    const readiness = await spatial.waitForSpatialReady(document);
    return spatial.measureSpatialScene(svg, payload.visualDocument, {
      revision: payload.revision,
      source: payload.source,
      readiness,
    });
  }, { visualDocument, revision, source });
}

const chromium = await loadChromium();
await mkdir(FIXTURE_OUT, { recursive: true });
const studio = await startCanvasStudio({ port: 0 });
const launchOptions: Record<string, unknown> = { headless: true, args: ['--no-sandbox'] };
if (process.env.CHROMIUM_EXECUTABLE_PATH) launchOptions.executablePath = process.env.CHROMIUM_EXECUTABLE_PATH;
const browser = await chromium.launch(launchOptions);
const errors: string[] = [];
const fixtureResults: any[] = [];
let boundaryEvidence: any = null;
let zoomPanEvidence: any = null;
let animationEvidence: any = null;

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  page.on('pageerror', (error: Error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (msg: any) => { if (msg.type() === 'error') errors.push(`console: ${msg.text()}`); });
  await page.goto(studio.url, { waitUntil: 'networkidle' });
  await page.waitForSelector('#scenario-list .scenario-card', { timeout: 10000 });

  const fixtures = spatialFixtures();
  for (const fixture of fixtures) {
    const summary: any = { id: fixture.id, title: fixture.title, expectations: fixture.expected };
    if (fixture.id === 'animated-crossings') {
      const sampleReports: any[] = [];
      const measuredTimeline = await measureTimelineFixtureInPage(page, fixture.document, { intervalMs: 500, maxFrames: 3, revision: 3, source: 'animated-fixture' });
      const timeline = measuredTimeline.timeline;
      assert.equal(timeline.schemaVersion, 1);
      assert.equal(timeline.reportType, 'stagemind.canvas.spatial-timeline');
      assert.equal(timeline.sampling.durationMs, 1000);
      assert.deepEqual(timeline.sampling.sampleTimesMs, [0, 500, 1000]);
      assert.equal(timeline.sampling.sampleCount, 3);
      assert.equal(timeline.sampling.framesCompressed, false);
      assert.equal(timeline.sampling.coverage.type, 'sampled');
      assert.equal(timeline.sampling.coverage.mathematicallyGuaranteed, false);
      assert.equal(timeline.animation.trajectoryScope, 'sampled-frame-sequence');
      const collision = timeline.timeIndexedCollisions.find((entry: any) => entry.type === 'text-to-text-overlap');
      assert.ok(collision, 'animated crossings should record a text-to-text collision');
      assert.deepEqual(collision.timesMs, [500]);
      assert.equal(collision.sampleCount, 1);
      assert.equal(collision.classification, 'sampled-bbox-collision-candidate');
      assert.equal(collision.exactIntersection, false);
      assert.equal(collision.mathematicallyGuaranteed, false);
      const crossA = timeline.trajectories.find((entry: any) => entry.id === 'cross-a');
      const crossB = timeline.trajectories.find((entry: any) => entry.id === 'cross-b');
      assert.ok(crossA && crossB);
      assert.ok(Math.abs(crossA.centerDisplacement.total - 200) < 1);
      assert.ok(Math.abs(crossB.centerDisplacement.total - 200) < 1);
      assert.ok(crossA.trajectoryBounds.width > crossA.sizeRange.width.max * 1.5);
      for (const frame of timeline.frames) {
        const at = frame.timeMs;
        const hasOverlap = frame.diagnostics.some((entry: any) => entry.code === 'spatial.text-text-overlap');
        sampleReports.push({ timeMs: at, diagnostics: frame.diagnostics.map((entry: any) => entry.code), elements: frame.elementCount });
        if (at === 500) assert.equal(hasOverlap, true);
        else assert.equal(hasOverlap, false);
      }
      const compressed = await measureTimelineFixtureInPage(page, fixture.document, { intervalMs: 100, maxFrames: 5, revision: 3, source: 'animated-fixture' });
      assert.equal(compressed.timeline.sampling.framesCompressed, true);
      assert.equal(compressed.timeline.sampling.sampleCount, 5);
      assert.equal(compressed.timeline.sampling.sampleTimesMs[0], 0);
      assert.equal(compressed.timeline.sampling.sampleTimesMs[4], 1000);
      assert.ok(compressed.timeline.sampling.effectiveIntervalMs > compressed.timeline.sampling.requestedIntervalMs);
      const reduced = await measureTimelineFixtureInPage(page, fixture.document, { reducedMotion: true, intervalMs: 500, revision: 3, source: 'animated-fixture' });
      assert.equal(reduced.timeline.animation.mode, 'reduced-motion');
      assert.equal(reduced.timeline.animation.hasAnimation, false);
      assert.equal(reduced.timeline.sampling.durationMs, 0);
      assert.deepEqual(reduced.timeline.sampling.sampleTimesMs, [0]);
      assert.equal(reduced.animateCount, 0);
      await measureFixtureInPage(page, fixture.document, { sampleTimeMs: 500, revision: 3, source: 'animated-fixture' });
      await page.locator('#spatial-fixture-host').screenshot({ path: join(FIXTURE_OUT, `${fixture.id}-t500.png`) });
      animationEvidence = {
        samples: sampleReports,
        sampling: timeline.sampling,
        collisions: timeline.timeIndexedCollisions,
        compressedSampling: compressed.timeline.sampling,
        reducedMotion: {
          mode: reduced.timeline.animation.mode,
          hasAnimation: reduced.timeline.animation.hasAnimation,
          animateCount: reduced.animateCount,
          sampleTimesMs: reduced.timeline.sampling.sampleTimesMs,
        },
      };
      summary.status = 'passed';
      summary.sampleReports = sampleReports;
      summary.sampling = timeline.sampling;
      summary.collisions = timeline.timeIndexedCollisions.map((entry: any) => ({ type: entry.type, timesMs: entry.timesMs }));
      summary.reducedMotion = animationEvidence.reducedMotion;
      await writeFile(join(FIXTURE_OUT, `${fixture.id}.json`), `${JSON.stringify(timeline, null, 2)}\n`);
      fixtureResults.push(summary);
      continue;
    }

    if (fixture.id === 'zoom-pan-invariance') {
      const base = (await measureFixtureInPage(page, fixture.document, { revision: 2, source: 'zoom-fixture' })).report;
      const transformed = (await measureFixtureInPage(page, fixture.document, { revision: 2, source: 'zoom-fixture', transform: 'translate(60px, 35px) scale(1.35)' })).report;
      const baseEl = fixtureElement(base, 'probe-rect');
      const transformedEl = fixtureElement(transformed, 'probe-rect');
      assert.deepEqual(transformedEl.document, baseEl.document, 'document coordinates must be invariant under CSS zoom/pan');
      assert.deepEqual(transformedEl.local, baseEl.local, 'local coordinates must be invariant under CSS zoom/pan');
      assert.notDeepEqual(transformedEl.viewport, baseEl.viewport, 'viewport coordinates must reflect CSS zoom/pan');
      zoomPanEvidence = {
        baseDocument: baseEl.document,
        transformedDocument: transformedEl.document,
        baseViewport: baseEl.viewport,
        transformedViewport: transformedEl.viewport,
      };
      summary.status = 'passed';
      summary.invariance = { documentEqual: true, localEqual: true, viewportChanged: true };
      await page.locator('#spatial-fixture-host').screenshot({ path: join(FIXTURE_OUT, `${fixture.id}.png`) });
      await writeFile(join(FIXTURE_OUT, `${fixture.id}.json`), `${JSON.stringify(transformed, null, 2)}\n`);
      fixtureResults.push(summary);
      continue;
    }

    const measured = await measureFixtureInPage(page, fixture.document, { revision: 1, source: 'fixture' });
    const report = measured.report;
    assert.equal(report.schemaVersion, 2);
    assert.equal(report.reportType, 'stagemind.canvas.spatial-inspection');
    assert.equal(report.freeSpace?.approximate, true);
    assert.ok(Array.isArray(report.freeSpace?.candidateEmptyRegions));
    assert.ok(Array.isArray(report.freeSpace?.suggestedLabelRegions));
    assert.ok(report.measurement.usedApis.includes('getBBox'));
    assert.ok(report.measurement.usedApis.includes('getCTM'));
    assert.ok(report.measurement.usedApis.includes('getScreenCTM'));
    assert.ok(report.elements.length >= (fixture.expected.minElements ?? 0), `${fixture.id} element count`);
    if (fixture.expected.minComponents !== undefined) assert.ok(report.components.length >= fixture.expected.minComponents, `${fixture.id} component count`);
    if (fixture.expected.renderedWidth !== undefined) assert.equal(report.document.documentArtboard.width, fixture.expected.renderedWidth, `${fixture.id} rendered width`);
    if (fixture.expected.renderedHeight !== undefined) assert.equal(report.document.documentArtboard.height, fixture.expected.renderedHeight, `${fixture.id} rendered height`);
    for (const code of fixture.expected.diagnosticCodes ?? []) {
      assert.ok(hasDiagnostic(report, code), `${fixture.id} expected diagnostic ${code}; got ${report.diagnostics.map((entry: any) => entry.code).join(', ')}`);
    }
    if (fixture.id === 'objects-touching-boundaries' || fixture.id === 'coordinate-boundary-repair' || fixture.id === 'wide-sketch-document') {
      assert.equal(report.boundaryAnalysis.discrepancyObserved, false, `${fixture.id} must not have a sketch/viewport boundary mismatch`);
      assert.ok(!hasDiagnostic(report, 'spatial.sketch-viewport-mismatch'), `${fixture.id} must not report sketch viewport mismatch`);
      assert.ok(!hasDiagnostic(report, 'spatial.viewport-clipping'), `${fixture.id} must not clip elements at the rendered viewport`);
      assert.ok(!hasDiagnostic(report, 'spatial.document-overflow'), `${fixture.id} must not overflow the rendered document viewport`);
      assert.ok(!hasDiagnostic(report, 'spatial.stroke-extent-overflow'), `${fixture.id} stroke extents must fit in the rendered document viewport`);
      const artboard = report.boundaryAnalysis.sketchArtboards[0];
      assert.ok(artboard, `${fixture.id} should report a sketch artboard`);
      assert.deepEqual(artboard.overhangFromDocumentArtboard, { left: 0, top: 0, right: 0, bottom: 0 }, `${fixture.id} artboard should fit the document viewport`);
      for (const element of report.elements) {
        const documentBox = element.stroke?.adjustedDocumentBounds || element.document;
        const artboardBox = report.document.documentArtboard;
        assert.ok(documentBox.x >= artboardBox.x - 0.01, `${fixture.id}/${element.id} left stroke outside viewport`);
        assert.ok(documentBox.y >= artboardBox.y - 0.01, `${fixture.id}/${element.id} top stroke outside viewport`);
        assert.ok(documentBox.x + documentBox.width <= artboardBox.x + artboardBox.width + 0.01, `${fixture.id}/${element.id} right stroke outside viewport`);
        assert.ok(documentBox.y + documentBox.height <= artboardBox.y + artboardBox.height + 0.01, `${fixture.id}/${element.id} bottom stroke outside viewport`);
      }
      if (fixture.id === 'wide-sketch-document') {
        assert.ok(report.document.documentArtboard.width > report.document.authoredWidth, 'wide sketch should expand the rendered viewport beyond authored document width');
        for (const element of report.elements) {
          assert.deepEqual(element.localToDocument?.slice(0, 4), [1, 0, 0, 1], `${fixture.id}/${element.id} must not be scaled non-uniformly`);
        }
      }
    }
    for (const type of fixture.expected.relationshipTypes ?? []) {
      assert.ok(hasRelationship(report, type), `${fixture.id} expected relationship ${type}`);
    }
    assert.ok(!hasDiagnostic(report, 'spatial.measurement-unsupported'), `${fixture.id} should have supported measurements`);

    if (fixture.id === 'rotated-rectangles') {
      const rotated = fixtureElement(report, 'rect-rotated');
      assert.equal(rotated.local.width, 100);
      assert.equal(rotated.local.height, 60);
      assert.notEqual(rotated.document.width, rotated.local.width, 'rotated/scaled document box must differ from local box');
      assert.equal(rotated.document.corners.length, 4);
      assert.notDeepEqual(rotated.document.corners[0], rotated.document.corners[1]);
      summary.geometry = { local: rotated.local, document: rotated.document };
    }
    if (fixture.id === 'nested-transformed-groups') {
      const leaf = fixtureElement(report, 'leaf');
      assert.deepEqual(leaf.ancestors.map((entry: any) => entry.id), ['outer', 'inner']);
      assert.equal(leaf.parentId, 'inner');
      assert.ok(report.relationships.some((entry: any) => entry.type === 'parent-child' && entry.parentId === 'outer' && entry.childId === 'inner'));
      assert.ok(report.relationships.some((entry: any) => entry.type === 'parent-child' && entry.parentId === 'inner' && entry.childId === 'leaf'));
      summary.ancestors = leaf.ancestors;
    }
    if (fixture.id === 'oversized-text') {
      const label = fixtureElement(report, 'oversized-label');
      assert.equal(label.text.computedTextLengthSupported, true);
      assert.ok(label.text.computedTextLength > 300);
      assert.ok(report.measurement.usedApis.includes('getComputedTextLength'));
      summary.text = label.text;
    }
    if (fixture.id === 'objects-touching-boundaries') {
      const artboard = report.boundaryAnalysis.sketchArtboards[0];
      assert.equal(report.boundaryAnalysis.discrepancyObserved, false);
      assert.deepEqual(artboard.overhangFromDocumentArtboard, { left: 0, top: 0, right: 0, bottom: 0 });
      const leftTop = fixtureElement(report, 'left-top');
      const rightEdge = fixtureElement(report, 'right-edge');
      const bottomEdge = fixtureElement(report, 'bottom-edge');
      assert.equal(leftTop.distanceToArtboardEdges.left, 80);
      assert.equal(leftTop.distanceToArtboardEdges.top, 40);
      assert.equal(rightEdge.distanceToArtboardEdges.right, 80);
      assert.equal(bottomEdge.distanceToArtboardEdges.bottom, 40);
      boundaryEvidence = {
        documentArtboard: report.document.documentArtboard,
        sketchArtboard: artboard,
        leftTop: { document: leftTop.document, distanceToArtboardEdges: leftTop.distanceToArtboardEdges, stroke: leftTop.stroke },
        rightEdge: { document: rightEdge.document, distanceToArtboardEdges: rightEdge.distanceToArtboardEdges },
        bottomEdge: { document: bottomEdge.document, distanceToArtboardEdges: bottomEdge.distanceToArtboardEdges, stroke: bottomEdge.stroke },
        diagnostics: report.diagnostics,
      };
    }
    if (fixture.id === 'intentional-containment') {
      const containment = report.relationships.find((entry: any) => entry.type === 'contains' && entry.containerId === 'card' && entry.containedId === 'card-label');
      assert.ok(containment, 'card should contain card-label');
      assert.equal(containment.intentionalContainment, true);
      assert.equal(containment.exactShapeContainment, false);
      assert.ok(!hasDiagnostic(report, 'spatial.text-object-overlap'), 'intentional contained text must not be a text-object-overlap warning');
      assert.ok(!hasDiagnostic(report, 'spatial.potential-object-interference'), 'intentional containment must not be an interference warning');
      const cardHit = hitTestSpatialPoint(report, { x: 150, y: 195 });
      assert.ok(cardHit.hits.length > 0, 'card point should hit the card bounding box');
      assert.equal(cardHit.topCandidate.kind, 'rect');
      assert.equal(cardHit.topCandidate.id, 'card');
      assert.equal(cardHit.approximate, true);
      assert.equal(cardHit.exactShapeHitTest, false);
      const region = report.freeSpace.suggestedLabelRegions[0] || report.freeSpace.candidateEmptyRegions[0];
      if (region) {
        const point = { x: region.bbox.x + region.bbox.width / 2, y: region.bbox.y + region.bbox.height / 2 };
        const emptyHit = hitTestSpatialPoint(report, point);
        assert.equal(emptyHit.topCandidate, null, 'candidate empty region centre should not hit an element bbox');
        assert.ok(emptyHit.nearestObject, 'hit test should include nearest object distance');
        assert.ok(emptyHit.nearestObject.distance > 0);
        const screenMatrix = report.coordinateSystem.viewport.svgScreenMatrix;
        if (screenMatrix) {
          const viewportPoint = applyScreenMatrix(screenMatrix, point);
          const viewportHit = hitTestSpatialPoint(report, viewportPoint, { space: 'viewport' });
          assert.equal(viewportHit.topCandidate, null);
        }
      }
      summary.containment = containment;
      summary.freeSpace = {
        approximate: report.freeSpace.approximate,
        minimumClearance: report.freeSpace.minimumClearance,
        candidateRegions: report.freeSpace.candidateEmptyRegions.length,
        suggestedLabelRegions: report.freeSpace.suggestedLabelRegions.length,
      };
      summary.hitTest = { topCandidate: cardHit.topCandidate, nearestObject: cardHit.nearestObject };
    }
    if (fixture.id === 'curved-paths') {
      const overlap = report.relationships.find((entry: any) => entry.type === 'object-overlap');
      assert.ok(overlap, 'curved path bboxes should overlap');
      assert.equal(overlap.bboxOverlap, true);
      assert.equal(overlap.exactIntersection, false);
      assert.equal(overlap.samplingBased, true);
      assert.ok(['bbox-overlap-only', 'stroke-path-contact-sample-confirmed', 'stroke-fill-contact-sample', 'filled-and-stroke-visible-interference'].includes(overlap.classification));
      assert.ok(['sample-contact', 'not-demonstrated'].includes(overlap.strokePathProximity));
      const diagnostic = report.diagnostics.find((entry: any) => entry.code === 'spatial.potential-object-interference');
      assert.equal(diagnostic.exactIntersection, false);
      assert.equal(diagnostic.bboxOverlap, true);
      summary.overlap = {
        classification: overlap.classification,
        filledRegionOverlap: overlap.filledRegionOverlap,
        strokePathProximity: overlap.strokePathProximity,
        confirmedVisibleInterference: overlap.confirmedVisibleInterference,
        uncertainty: overlap.uncertainty,
      };
    }
    if (fixture.id === 'hollow-ellipse-containment') {
      const containment = report.relationships.find((entry: any) => entry.type === 'contains' && entry.containerId === 'hollow-orbit' && entry.containedId === 'inner-planet');
      const textContainment = report.relationships.find((entry: any) => entry.type === 'contains' && entry.containerId === 'hollow-orbit' && entry.containedId === 'orbit-label');
      assert.ok(containment, 'hollow orbit bbox should contain inner planet');
      assert.ok(textContainment, 'hollow orbit bbox should contain orbit label');
      assert.equal(containment.intentionalContainment, false);
      assert.equal(containment.filledRegionContainment, 'not-applicable');
      assert.equal(containment.exactShapeContainment, false);
      assert.ok(containment.uncertainty.some((note: string) => /no visible filled region/.test(note)));
      assert.equal(textContainment.intentionalContainment, false);
      assert.ok(!hasDiagnostic(report, 'spatial.confirmed-visible-interference'), 'hollow bbox containment must not confirm visible interference');
      assert.ok(!hasDiagnostic(report, 'spatial.text-object-overlap'), 'hollow bbox containment must not emit text-object overlap');
      assert.ok(!hasDiagnostic(report, 'spatial.potential-object-interference'), 'hollow bbox containment must not emit object interference');
      summary.hollowContainment = {
        containerId: containment.containerId,
        containedId: containment.containedId,
        classification: containment.classification,
        intentionalContainment: containment.intentionalContainment,
        filledRegionContainment: containment.filledRegionContainment,
        uncertainty: containment.uncertainty,
      };
    }
    if (fixture.id === 'filled-region-overlap') {
      const overlap = report.relationships.find((entry: any) => entry.type === 'object-overlap');
      assert.ok(overlap, 'filled rectangles should overlap');
      assert.equal(overlap.bboxOverlap, true);
      assert.equal(overlap.filledRegionOverlap, 'sample-confirmed');
      assert.equal(overlap.classification, 'filled-region-overlap-sample-confirmed');
      assert.equal(overlap.confirmedVisibleInterference, true);
      assert.equal(overlap.exactIntersection, false);
      assert.ok(overlap.filledRegionEvidence && overlap.filledRegionEvidence.method.includes('isPointInFill'));
      assert.ok(hasDiagnostic(report, 'spatial.confirmed-visible-interference'));
      summary.filledOverlap = {
        classification: overlap.classification,
        filledRegionOverlap: overlap.filledRegionOverlap,
        confirmedVisibleInterference: overlap.confirmedVisibleInterference,
        evidence: overlap.filledRegionEvidence,
      };
    }
    if (fixture.id === 'multiple-components') {
      const keys = report.elements.map((entry: any) => entry.key);
      assert.equal(new Set(keys).size, keys.length, 'element keys must stay unique across components');
      assert.deepEqual([...new Set(report.elements.map((entry: any) => entry.componentId))], ['panel-a', 'panel-b']);
      const markerA = fixtureElement(report, 'marker');
      const markerB = report.elements.find((entry: any) => entry.id === 'marker' && entry.componentId === 'panel-b');
      assert.ok(markerB);
      assert.ok(markerB.document.y > markerA.document.y + 300, 'second sketch component offset must affect document coordinates');
      summary.components = report.components.map((entry: any) => ({ id: entry.id, kind: entry.kind, confidence: entry.confidence }));
    }
    if (fixture.id === 'transformed-group-overflow') {
      const group = fixtureElement(report, 'shifted-group');
      assert.equal(group.kind, 'group');
      assert.ok(report.diagnostics.some((entry: any) => entry.code === 'spatial.transformed-group-overflow' && entry.elementId === 'shifted-group' && entry.hasTransform === true));
      assert.ok(report.diagnostics.some((entry: any) => entry.code === 'spatial.viewport-clipping' && entry.elementId === 'shifted-group'));
      summary.groupOverflow = group.document;
    }

    summary.status = 'passed';
    summary.diagnostics = report.diagnostics.map((entry: any) => entry.code);
    summary.relationships = [...new Set(report.relationships.map((entry: any) => entry.type))];
    summary.confidence = report.measurement.confidenceSummary;
    fixtureResults.push(summary);
    await page.locator('#spatial-fixture-host').screenshot({ path: join(FIXTURE_OUT, `${fixture.id}.png`) });
    await writeFile(join(FIXTURE_OUT, `${fixture.id}.json`), `${JSON.stringify(report, null, 2)}\n`);
  }

  await page.evaluate(() => document.getElementById('spatial-fixture-host')?.remove());

  await page.locator('#scenario-list .scenario-card', { hasText: 'Animated solar system illustration' }).click();
  await page.waitForFunction(() => document.querySelector('#top-scenario')?.textContent === '02-animated-solar-system', { timeout: 10000 });
  await page.locator('#run-scenario').click();
  await page.waitForFunction(() => document.querySelector('#scenario-status')?.textContent?.includes('PASSED'), { timeout: 10000 });
  await page.waitForFunction(() => (document.querySelector('#spatial-report-status')?.textContent ?? '').includes('Report v2'), { timeout: 10000 });
  await page.waitForFunction(() => (document.querySelector('#quality-summary')?.textContent ?? '').includes('Status'), { timeout: 10000 });
  await page.waitForFunction(() => (document.querySelector('#free-space-summary')?.textContent ?? '').includes('Approximate'), { timeout: 10000 });
  await page.evaluate(() => {
    const slider = document.getElementById('animation-time');
    slider.value = '0';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    slider.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForFunction(() => (document.querySelector('#spatial-report-status')?.textContent ?? '').includes('sampled 0 ms'), { timeout: 10000 });

  const stateResponse = await fetch(`http://127.0.0.1:${studio.port}/api/studio/state`);
  const studioState = await stateResponse.json();
  const solarDoc = studioState.documents.approved;
  assert.ok(solarDoc);
  const studioBefore = await measureStudioInPage(page, solarDoc, studioState.snapshot.approvedRevision, 'approved');
  const invariantElement = studioBefore.elements.find((entry: any) => entry.kind !== 'text');
  assert.ok(invariantElement, 'expected a non-text element for exact zoom/pan invariance');
  const elementKey = invariantElement.key;
  const beforeElement = invariantElement;
  await page.locator('#zoom-in').click();
  await page.locator('#zoom-in').click();
  const viewportBox = await page.locator('#canvas-viewport').boundingBox();
  await page.mouse.move(viewportBox.x + viewportBox.width / 2, viewportBox.y + viewportBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(viewportBox.x + viewportBox.width / 2 + 45, viewportBox.y + viewportBox.height / 2 + 25, { steps: 4 });
  await page.mouse.up();
  const studioAfter = await measureStudioInPage(page, solarDoc, studioState.snapshot.approvedRevision, 'approved');
  const afterElement = studioAfter.elements.find((entry: any) => entry.key === elementKey);
  assert.deepEqual(afterElement.document, beforeElement.document, 'studio document coordinates must remain invariant under zoom/pan');
  assert.notDeepEqual(afterElement.viewport, beforeElement.viewport, 'studio viewport coordinates must change under zoom/pan');
  zoomPanEvidence = {
    fixtureInvariance: zoomPanEvidence,
    studio: { key: elementKey, beforeDocument: beforeElement.document, afterDocument: afterElement.document, beforeViewport: beforeElement.viewport, afterViewport: afterElement.viewport },
  };

  await page.locator('#element-tree .tree-item').first().click();
  await page.waitForFunction(() => (document.querySelector('#spatial-inspector')?.textContent ?? '').includes('Measurement confidence'), { timeout: 10000 });
  const spatialInspectorText = await page.locator('#spatial-inspector').textContent();
  assert.match(spatialInspectorText, /Local x \/ y \/ w \/ h/);
  assert.match(spatialInspectorText, /Transformed x \/ y \/ w \/ h/);
  assert.match(spatialInspectorText, /Parent hierarchy/);
  assert.match(spatialInspectorText, /Distance to artboard edges/);
  assert.match(spatialInspectorText, /Nearby objects/);
  assert.match(spatialInspectorText, /Potential overlaps/);
  assert.match(spatialInspectorText, /Limitations/);

  const overlaySeparation = await page.evaluate(() => {
    const mount = document.querySelector('#canvas-mount');
    const overlay = document.querySelector('#spatial-overlay');
    return {
      overlayInsideMount: Boolean(mount && overlay && mount.contains(overlay)),
      mountOverlayNodes: mount ? mount.querySelectorAll('[data-overlay]').length : -1,
      overlayPointerEvents: overlay ? getComputedStyle(overlay).pointerEvents : null,
      bboxOverlayCount: overlay ? overlay.querySelectorAll('[data-overlay="bbox"]').length : 0,
    };
  });
  assert.equal(overlaySeparation.overlayInsideMount, false);
  assert.equal(overlaySeparation.mountOverlayNodes, 0);
  assert.equal(overlaySeparation.overlayPointerEvents, 'none');
  assert.ok(overlaySeparation.bboxOverlayCount > 0);

  const overlayCounts: Record<string, number> = {};
  await page.locator('#overlay-centers').click();
  overlayCounts.centers = await page.locator('#spatial-overlay [data-overlay="center"]').count();
  assert.ok(overlayCounts.centers > 0);
  await page.locator('#overlay-ids').click();
  overlayCounts.ids = await page.locator('#spatial-overlay [data-overlay="id"]').count();
  assert.ok(overlayCounts.ids > 0);
  await page.locator('#overlay-rulers').click();
  overlayCounts.rulers = await page.locator('#spatial-overlay [data-overlay="ruler"]').count();
  assert.ok(overlayCounts.rulers > 0);
  await page.locator('#overlay-bboxes').click();
  assert.equal(await page.locator('#spatial-overlay [data-overlay="bbox"]').count(), 0);
  await page.locator('#overlay-bboxes').click();
  assert.ok(await page.locator('#spatial-overlay [data-overlay="bbox"]').count() > 0);
  await page.screenshot({ path: join(OUT_DIR, '01-spatial-overlays-solar.png'), fullPage: false });

  const freeSpaceText = await page.locator('#free-space-summary').textContent();
  assert.match(freeSpaceText, /Approximate/);
  assert.match(freeSpaceText, /Suggested label regions/);
  await page.locator('#timeline-interval').fill('500');
  await page.locator('#run-timeline').click();
  await page.waitForFunction(() => (document.querySelector('#timeline-status')?.textContent ?? '').includes('Sampled'), { timeout: 15000 });
  const timelineStatusText = await page.locator('#timeline-status').textContent();
  assert.match(timelineStatusText, /Coverage: sampled/i);
  const timelineSummaryText = await page.locator('#timeline-summary').textContent();
  assert.match(timelineSummaryText, /sun/);
  await page.screenshot({ path: join(OUT_DIR, '03-solar-timeline.png'), fullPage: false });
  const firstGroup = page.locator('#canvas-mount svg [data-sketch-id]').first();
  const firstGroupBox = await firstGroup.boundingBox();
  if (firstGroupBox) await page.mouse.click(firstGroupBox.x + firstGroupBox.width / 2, firstGroupBox.y + firstGroupBox.height / 2);
  await page.waitForFunction(() => (document.querySelector('#hit-test-result')?.textContent ?? '').includes('Hit test point'), { timeout: 10000 });
  const hitTestText = await page.locator('#hit-test-result').textContent();
  assert.match(hitTestText, /Nearest object/);
  const qualitySummaryBeforeExport = await page.locator('#quality-summary').textContent();
  assert.match(qualitySummaryBeforeExport, /Status/i);
  assert.match(qualitySummaryBeforeExport, /animation/);

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#export-spatial-report').click(),
  ]);
  const sampleReportPath = join(OUT_DIR, 'sample-spatial-report.json');
  await download.saveAs(sampleReportPath);
  assert.match(download.suggestedFilename(), /^spatial-report-02-animated-solar-system-approved-r1\.json$/);
  const savedSpatial = JSON.parse(await readFile(sampleReportPath, 'utf8'));
  assert.equal(savedSpatial.schemaVersion, 2);
  assert.equal(savedSpatial.freeSpace.approximate, true);
  assert.ok(savedSpatial.timeline, 'exported spatial report should include timeline when sampled');
  assert.equal(savedSpatial.timeline.sampling.coverage.mathematicallyGuaranteed, false);
  assert.ok(savedSpatial.hitTest, 'exported spatial report should include the last point hit test');

  const [qualityDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#export-quality-report').click(),
  ]);
  const sampleQualityPath = join(OUT_DIR, 'sample-quality-report.json');
  await qualityDownload.saveAs(sampleQualityPath);
  assert.match(qualityDownload.suggestedFilename(), /^visual-quality-report-02-animated-solar-system-approved-r1\.json$/);
  const savedQuality = JSON.parse(await readFile(sampleQualityPath, 'utf8'));
  assert.equal(savedQuality.schemaVersion, 1);
  assert.equal(savedQuality.reportType, 'stagemind.canvas.visual-quality');
  assert.equal(savedQuality.semanticExpectations.status, 'not_evaluated');
  assert.ok(savedQuality.availablePlacementRegions);
  assert.ok(Array.isArray(savedQuality.suggestedCorrectiveActions));
  assert.ok(savedQuality.animationSampling.sampling);

  await page.locator('#toggle-pause-animation').click();
  await page.waitForFunction(() => (document.querySelector('#spatial-report-status')?.textContent ?? '').includes('(live frame)'), { timeout: 10000 });
  await page.locator('#toggle-pause-animation').click();
  await page.waitForFunction(() => (document.querySelector('#spatial-report-status')?.textContent ?? '').includes('(paused)'), { timeout: 10000 });
  await page.evaluate(() => {
    const slider = document.getElementById('animation-time');
    slider.value = '500';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    slider.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForFunction(() => (document.querySelector('#spatial-report-status')?.textContent ?? '').includes('sampled 500 ms'), { timeout: 10000 });
  await page.locator('#toggle-motion').click();
  await page.waitForFunction(() => (document.querySelector('#spatial-report-status')?.textContent ?? '').includes('reduced-motion'), { timeout: 10000 });
  assert.equal(await page.locator('#toggle-pause-animation').isDisabled(), true);
  await page.locator('#toggle-motion').click();

  const customScenario = {
    schemaVersion: 1,
    id: 'studio-spatial-overlap',
    title: 'Studio spatial overlap probe',
    description: 'Custom scenario with overlapping text and an overflowing label.',
    illustrative: true,
    initial: { mode: 'explore', authoring: true, aiEnabled: true, intent: 'Spatial inspection' },
    steps: [
      {
        kind: 'tool',
        tool: 'canvas-patch',
        arguments: {
          baseRevision: 0,
          requestId: 'spatial-studio-patch-1',
          ops: [
            { op: 'add', element: { id: 'card', kind: 'rect', x: 120, y: 80, w: 320, h: 180, fill: 'accent' } },
            { op: 'add', element: { id: 'label-a', kind: 'text', x: 160, y: 160, text: 'OVERLAP ONE', size: 28, color: 'ink' } },
            { op: 'add', element: { id: 'label-b', kind: 'text', x: 185, y: 176, text: 'OVERLAP TWO', size: 28, color: 'ink' } },
            { op: 'add', element: { id: 'wide-label', kind: 'text', x: 1100, y: 240, text: 'OVERFLOWING LABEL', size: 80, color: 'ink' } },
          ],
        },
        expect: { ok: true, pendingRevision: 1 },
      },
      { kind: 'director', action: 'approve', revision: 1, expect: { ok: true, approvedRevision: 1 } },
    ],
  };
  await page.locator('#custom-scenario-json').fill(JSON.stringify(customScenario));
  await page.locator('#load-custom-scenario').click();
  await page.waitForFunction(() => document.querySelector('#top-scenario')?.textContent === 'studio-spatial-overlap', { timeout: 10000 });
  await page.locator('#run-scenario').click();
  await page.waitForFunction(() => document.querySelector('#scenario-status')?.textContent?.includes('PASSED'), { timeout: 10000 });
  await page.waitForFunction(() => (document.querySelector('#spatial-report-status')?.textContent ?? '').includes('Report v2'), { timeout: 10000 });
  await page.waitForFunction(() => (document.querySelector('#spatial-diagnostics')?.textContent ?? '').includes('spatial.text-text-overlap'), { timeout: 10000 });
  const customDiagnostics = await page.locator('#spatial-diagnostics').textContent();
  assert.match(customDiagnostics, /spatial\.text-text-overlap/);
  assert.match(customDiagnostics, /spatial\.text-overflow/);
  assert.match(customDiagnostics, /spatial\.viewport-clipping/);
  const customBaselineState = await (await fetch(`http://127.0.0.1:${studio.port}/api/studio/state`)).json();
  const customApprovedBaseline = structuredClone(customBaselineState.documents.approved);
  assert.equal(customBaselineState.snapshot.approvedRevision, 1);
  assert.equal(customBaselineState.snapshot.pendingRevision, null);
  await page.locator('#inspect-drawing').click();
  await page.waitForFunction(() => (document.querySelector('#correction-message')?.textContent ?? '').includes('Baseline inspected'), { timeout: 15000 });
  await page.locator('#generate-proposals').click();
  await page.waitForFunction(() => /(proposals-ready|unresolved)/.test(document.querySelector('#correction-status')?.textContent ?? ''), { timeout: 30000 });
  const correctionStatusText = await page.locator('#correction-status').textContent();
  assert.match(correctionStatusText, /Report v1/);
  assert.match(correctionStatusText, /automatic publication: false/);
  const proposalCount = await page.locator('#correction-proposals .proposal-item').count();
  assert.ok(proposalCount > 0, 'bounded correction engine should produce at least one safe proposal for overlapping labels');
  assert.ok(await page.locator('#correction-before-preview svg').count() > 0, 'before preview should mount baseline SVG');
  assert.ok(await page.locator('#correction-after-preview svg').count() > 0, 'after preview should mount selected candidate SVG');
  const correctionSummaryText = await page.locator('#correction-summary').textContent();
  assert.match(correctionSummaryText, /Findings resolved/);
  assert.match(correctionSummaryText, /New findings introduced/);
  assert.match(correctionSummaryText, /Remaining unresolved/);
  assert.match(correctionSummaryText, /Automatic publication/);
  const correctionExplanationText = await page.locator('#correction-explanation').textContent();
  assert.ok((correctionExplanationText ?? '').trim().length > 20, 'correction explanation must be present');
  await page.screenshot({ path: join(OUT_DIR, '06-correction-proposals.png'), fullPage: false });
  if (proposalCount > 1) {
    const beforeRejectCount = proposalCount;
    await page.locator('#correction-proposals .proposal-item').nth(1).click();
    await page.locator('#reject-proposal').click();
    await page.waitForFunction((count) => document.querySelectorAll('#correction-proposals .proposal-item').length === count - 1, beforeRejectCount, { timeout: 10000 });
    const afterRejectState = await (await fetch(`http://127.0.0.1:${studio.port}/api/studio/state`)).json();
    assert.equal(afterRejectState.snapshot.pendingRevision, null, 'rejecting a proposal must not touch pending state');
    assert.equal(afterRejectState.snapshot.approvedRevision, 1, 'rejecting a proposal must not touch approved state');
  }
  await page.locator('#correction-proposals .proposal-item').first().click();
  await page.locator('#accept-proposal').click();
  await page.waitForFunction(() => (document.querySelector('#top-approval')?.textContent ?? '').includes('Pending 2'), { timeout: 15000 });
  const afterAcceptState = await (await fetch(`http://127.0.0.1:${studio.port}/api/studio/state`)).json();
  assert.equal(afterAcceptState.snapshot.approvedRevision, 1, 'acceptance must not mutate approved source revision');
  assert.equal(afterAcceptState.snapshot.pendingRevision, 2, 'acceptance should create a pending preview revision');
  assert.deepEqual(afterAcceptState.documents.approved, customApprovedBaseline, 'acceptance must not mutate approved source drawing');
  assert.notDeepEqual(afterAcceptState.documents.pending, customApprovedBaseline, 'pending preview should contain candidate patch');
  const acceptMessage = await page.locator('#correction-message').textContent();
  assert.match(acceptMessage, /approved source drawing was not mutated/);
  await page.locator('#undo-correction').click();
  await page.waitForFunction(() => (document.querySelector('#top-approval')?.textContent ?? '').includes('Pending none'), { timeout: 15000 });
  const afterUndoState = await (await fetch(`http://127.0.0.1:${studio.port}/api/studio/state`)).json();
  assert.equal(afterUndoState.snapshot.approvedRevision, 1);
  assert.equal(afterUndoState.snapshot.pendingRevision, null);
  assert.deepEqual(afterUndoState.documents.approved, customApprovedBaseline);
  const undoMessage = await page.locator('#correction-message').textContent();
  assert.match(undoMessage, /approved source unchanged/);
  await page.waitForFunction(() => document.querySelector('#generate-proposals')?.disabled === false, { timeout: 15000 });
  await page.locator('#generate-proposals').click();
  await page.waitForFunction(() => /(proposals-ready|unresolved)/.test(document.querySelector('#correction-status')?.textContent ?? ''), { timeout: 30000 });
  await page.waitForFunction(() => document.querySelectorAll('#correction-proposals .proposal-item').length > 0, { timeout: 15000 });
  await page.locator('#correction-proposals .proposal-item').first().click();
  await page.locator('#accept-proposal').click();
  await page.waitForFunction(() => (document.querySelector('#top-approval')?.textContent ?? '').includes('Pending 2'), { timeout: 15000 });
  await page.locator('#approve-pending').click();
  await page.waitForFunction(() => (document.querySelector('#top-approval')?.textContent ?? '').includes('Pending none'), { timeout: 15000 });
  const afterApproveState = await (await fetch(`http://127.0.0.1:${studio.port}/api/studio/state`)).json();
  assert.equal(afterApproveState.snapshot.approvedRevision, 2);
  assert.notDeepEqual(afterApproveState.documents.approved, customApprovedBaseline, 'approved correction should apply the candidate drawing');
  await page.locator('#undo-correction').click();
  await page.waitForFunction(() => (document.querySelector('#top-approval')?.textContent ?? '').includes('r3'), { timeout: 15000 });
  const afterApprovedUndoState = await (await fetch(`http://127.0.0.1:${studio.port}/api/studio/state`)).json();
  assert.equal(afterApprovedUndoState.snapshot.approvedRevision, 3, 'undo advances the approved revision after restoring prior state');
  assert.equal(afterApprovedUndoState.snapshot.pendingRevision, null);
  assert.deepEqual(afterApprovedUndoState.documents.approved, customApprovedBaseline, 'undo after approval must restore the exact prior approved drawing');
  const approvedUndoMessage = await page.locator('#correction-message').textContent();
  assert.match(approvedUndoMessage, /Undid approved correction revision/);
  const [correctionDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#export-correction-report').click(),
  ]);
  const correctionReportPath = join(OUT_DIR, 'sample-correction-report.json');
  await correctionDownload.saveAs(correctionReportPath);
  assert.match(correctionDownload.suggestedFilename(), /^correction-report-studio-spatial-overlap-r1\.json$/);
  const savedCorrection = JSON.parse(await readFile(correctionReportPath, 'utf8'));
  assert.equal(savedCorrection.schemaVersion, 1);
  assert.equal(savedCorrection.reportType, 'stagemind.canvas.correction-proposals');
  assert.ok(Array.isArray(savedCorrection.proposals) && savedCorrection.proposals.length > 0);
  assert.equal(savedCorrection.acceptance.operatorAcceptanceRequired, true);
  assert.equal(savedCorrection.acceptance.automaticPublication, false);
  assert.ok(savedCorrection.operatorDecisions.some((entry: any) => entry.decision === 'accepted-into-pending-preview'));
  assert.ok(savedCorrection.operatorDecisions.some((entry: any) => entry.decision === 'undone'));
  assert.ok(savedCorrection.operatorDecisions.some((entry: any) => entry.action === 'undo-approved-revision'));
  const collisionCount = await page.locator('#spatial-overlay [data-overlay="collision"]').count();
  const overflowCount = await page.locator('#spatial-overlay [data-overlay="overflow"]').count();
  assert.ok(collisionCount > 0, 'collision overlay should render for overlapping labels');
  assert.ok(overflowCount > 0, 'overflow overlay should render for overflowing text');
  await page.locator('#element-tree .tree-item', { hasText: 'wide-label' }).click();
  await page.waitForFunction(() => (document.querySelector('#spatial-inspector')?.textContent ?? '').includes('wide-label'), { timeout: 10000 });
  await page.screenshot({ path: join(OUT_DIR, '02-spatial-studio-diagnostics.png'), fullPage: false });
  await page.locator('#overlay-collisions').click();
  assert.equal(await page.locator('#spatial-overlay [data-overlay="collision"]').count(), 0);
  await page.locator('#overlay-overflow').click();
  assert.equal(await page.locator('#spatial-overlay [data-overlay="overflow"]').count(), 0);

  await page.locator('#clearance-input').fill('20');
  await page.locator('#apply-clearance').click();
  await page.waitForFunction(() => (document.querySelector('#free-space-summary')?.textContent ?? '').includes('20'), { timeout: 10000 });

  const solarScenario = solarSystemInspectionScenario();
  const solarEvaluation = await page.evaluate(async (payload: any) => {
    const visual = await import('/studio/visual.js');
    const spatial = await import('/studio/spatial.js');
    let host = document.getElementById('spatial-fixture-host');
    if (!host) {
      host = document.createElement('div');
      host.id = 'spatial-fixture-host';
      host.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;background:#080b11;padding:12px;';
      document.body.appendChild(host);
    }
    host.textContent = '';
    const mount = document.createElement('div');
    host.appendChild(mount);
    const svg = visual.mountVisual(mount, payload.visualDocument, { reducedMotion: false });
    const readiness = await spatial.waitForSpatialReady(document);
    const single = spatial.measureSpatialScene(svg, payload.visualDocument, { revision: 1, source: 'approved', readiness, minimumClearance: 12 });
    const timeline = await spatial.measureSpatialTimeline(svg, payload.visualDocument, {
      revision: 1,
      source: 'approved',
      readiness,
      intervalMs: payload.sampleIntervalMs,
      maxFrames: 24,
      minimumClearance: 12,
    });
    const evaluations = spatial.evaluateSpatialExpectations(timeline, payload.expectations, { source: payload.id });
    const hit = spatial.hitTestSpatialPoint(single, { x: 720, y: 240 });
    const quality = spatial.buildVisualQualityReport(single, { timelineReport: timeline, expectationsReport: evaluations, hitTest: hit });
    return { single, timeline, evaluations, quality, hit };
  }, {
    visualDocument: solarScenario.document,
    expectations: solarScenario.expectations,
    sampleIntervalMs: solarScenario.sampleIntervalMs,
    id: solarScenario.id,
  });
  await page.locator('#spatial-fixture-host').screenshot({ path: join(OUT_DIR, '04-solar-inspection-fixture.png') });
  await page.locator('#spatial-fixture-host').screenshot({ path: join(OUT_DIR, 'before-solar-semantic.png') });
  await page.evaluate(() => document.getElementById('spatial-fixture-host')?.remove());
  assert.equal(solarEvaluation.single.schemaVersion, 2);
  assert.equal(solarEvaluation.timeline.reportType, 'stagemind.canvas.spatial-timeline');
  assert.equal(solarEvaluation.timeline.sampling.durationMs, 2400);
  assert.equal(solarEvaluation.timeline.sampling.sampleCount, 11);
  const automaticCodes = new Set([
    ...solarEvaluation.single.diagnostics.map((entry: any) => entry.code),
    ...solarEvaluation.timeline.diagnostics.map((entry: any) => entry.code),
  ]);
  for (const code of solarScenario.automaticDetection.diagnosticCodes) {
    assert.ok(automaticCodes.has(code), `solar inspection should automatically detect ${code}`);
  }
  const scaleDisplacement = solarEvaluation.timeline.scaleOriginDisplacements.find((entry: any) => entry.id === 'sun');
  assert.ok(scaleDisplacement, 'sun scale-origin displacement should be detected automatically');
  assert.ok(scaleDisplacement.maxCentreDisplacement > 100);
  const solarCollision = solarEvaluation.timeline.timeIndexedCollisions.find((entry: any) => entry.type === 'text-to-object-overlap' && entry.textId === 'label-sun' && entry.objectId === 'orbit-inner');
  assert.ok(solarCollision, 'persistent label/orbit bbox overlap should be time-indexed');
  assert.equal(solarCollision.persistentAcrossSamples, true);
  assert.equal(solarCollision.mathematicallyGuaranteed, false);
  const expectationsById = new Map(solarEvaluation.evaluations.results.map((result: any) => [result.id, result]));
  for (const [expectationId, expectedStatus] of Object.entries(solarScenario.expectedOutcomes)) {
    const result: any = expectationsById.get(expectationId);
    assert.ok(result, `missing solar expectation result ${expectationId}`);
    assert.equal(result.status, expectedStatus, `${expectationId} expected ${expectedStatus}: ${result.message}`);
  }
  const expectedPassed = Object.values(solarScenario.expectedOutcomes).filter((status) => status === 'passed').length;
  const expectedFailed = Object.values(solarScenario.expectedOutcomes).filter((status) => status === 'failed').length;
  assert.equal(solarEvaluation.evaluations.summary.passed, expectedPassed);
  assert.equal(solarEvaluation.evaluations.summary.failed, expectedFailed);
  assert.equal(expectationsById.get('earth-follows-orbital-path')?.status, 'passed', 'proximity measurement remains preserved');
  for (const id of ['earth-path-progress', 'earth-path-coverage', 'earth-angular-displacement', 'earth-traversal-completion']) {
    assert.equal(expectationsById.get(id)?.status, 'failed', `${id} must not treat proximity as orbital motion`);
  }
  assert.equal(expectationsById.get('earth-direction-of-travel')?.status, 'passed');
  assert.equal(expectationsById.get('earth-motion-continuity')?.status, 'passed');
  assert.equal(solarEvaluation.quality.reportType, 'stagemind.canvas.visual-quality');
  assert.equal(solarEvaluation.quality.semanticExpectations.status, 'failed');
  assert.equal(solarEvaluation.quality.semanticExpectationFailures.length, expectedFailed);
  assert.ok(solarEvaluation.quality.suggestedCorrectiveActions.some((action: any) => action.code === 'animation.review-scale-origin'));
  assert.ok(solarEvaluation.quality.suggestedCorrectiveActions.some((action: any) => action.code === 'semantic.review-expectation-failure'));
  assert.ok(solarEvaluation.quality.availablePlacementRegions);
  assert.ok(solarEvaluation.quality.suggestedCorrectiveActions.every((action: any) => action.automatic === false));
  await writeFile(join(OUT_DIR, 'solar-inspection-timeline.json'), `${JSON.stringify(solarEvaluation.timeline, null, 2)}\n`);
  await writeFile(join(OUT_DIR, 'solar-inspection-quality.json'), `${JSON.stringify(solarEvaluation.quality, null, 2)}\n`);
  await writeFile(join(OUT_DIR, 'solar-inspection-expectations.json'), `${JSON.stringify(solarEvaluation.evaluations, null, 2)}\n`);

  const correctedScenario = correctedSolarSystemScenario();
  const correctedEvaluation = await page.evaluate(async (payload: any) => {
    const visual = await import('/studio/visual.js');
    const spatial = await import('/studio/spatial.js');
    let host = document.getElementById('spatial-fixture-host');
    if (!host) {
      host = document.createElement('div');
      host.id = 'spatial-fixture-host';
      host.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;background:#080b11;padding:12px;';
      document.body.appendChild(host);
    }
    host.textContent = '';
    const mount = document.createElement('div');
    host.appendChild(mount);
    const svg = visual.mountVisual(mount, payload.visualDocument, { reducedMotion: false });
    const readiness = await spatial.waitForSpatialReady(document);
    const single = spatial.measureSpatialScene(svg, payload.visualDocument, { revision: 1, source: 'corrected-example', readiness, minimumClearance: 12 });
    const timeline = await spatial.measureSpatialTimeline(svg, payload.visualDocument, {
      revision: 1,
      source: 'corrected-example',
      readiness,
      intervalMs: payload.sampleIntervalMs,
      maxFrames: 24,
      minimumClearance: 12,
    });
    const evaluations = spatial.evaluateSpatialExpectations(timeline, payload.expectations, { source: payload.id });
    const quality = spatial.buildVisualQualityReport(single, { timelineReport: timeline, expectationsReport: evaluations });
    return { single, timeline, evaluations, quality };
  }, {
    visualDocument: correctedScenario.document,
    expectations: correctedScenario.expectations,
    sampleIntervalMs: correctedScenario.sampleIntervalMs,
    id: correctedScenario.id,
  });
  await page.locator('#spatial-fixture-host').screenshot({ path: join(OUT_DIR, 'after-solar-semantic.png') });
  await page.evaluate(() => document.getElementById('spatial-fixture-host')?.remove());
  const correctedResultsById = new Map(correctedEvaluation.evaluations.results.map((result: any) => [result.id, result]));
  for (const [expectationId, expectedStatus] of Object.entries(correctedScenario.expectedOutcomes)) {
    const result: any = correctedResultsById.get(expectationId);
    assert.ok(result, `missing corrected solar expectation result ${expectationId}`);
    assert.equal(result.status, expectedStatus, `${expectationId} expected ${expectedStatus}: ${result.message}`);
  }
  assert.equal(correctedEvaluation.evaluations.summary.failed, 0);
  assert.equal(correctedEvaluation.evaluations.summary.passed, Object.keys(correctedScenario.expectedOutcomes).length);
  assert.equal(correctedEvaluation.timeline.sampling.durationMs, 4000);
  const sunTrajectory = correctedEvaluation.timeline.trajectories.find((entry: any) => entry.id === 'sun');
  assert.ok(sunTrajectory, 'corrected sun trajectory should exist');
  assert.ok(sunTrajectory.centerDisplacement.maxFromInitial <= 0.5, `corrected sun centre moved ${sunTrajectory.centerDisplacement.maxFromInitial}`);
  assert.equal(sunTrajectory.scaleAnimation.present, false, 'corrected Sun must use opacity-only pulse with no scale animation');
  const earthAngular = correctedResultsById.get('earth-angular-displacement');
  assert.ok(Math.abs(earthAngular.details.totalSignedDegrees - 360) < 1);
  const earthCoverage = correctedResultsById.get('earth-path-coverage');
  assert.ok(earthCoverage.details.coverageFraction >= 0.95);
  const boundaryCodes = new Set(['spatial.sketch-viewport-mismatch', 'spatial.artboard-overflow', 'spatial.transformed-group-overflow', 'spatial.viewport-clipping', 'spatial.document-overflow', 'spatial.stroke-extent-overflow', 'spatial.text-overflow']);
  for (const frame of correctedEvaluation.timeline.frames) {
    for (const diagnostic of frame.diagnostics || []) {
      assert.equal(boundaryCodes.has(diagnostic.code), false, `corrected example must not have boundary diagnostic ${diagnostic.code}`);
    }
  }
  assert.equal(correctedEvaluation.quality.semanticExpectations.status, 'passed');
  assert.equal(correctedEvaluation.quality.semanticExpectationFailures.length, 0);
  await writeFile(join(OUT_DIR, 'corrected-solar-inspection-timeline.json'), `${JSON.stringify(correctedEvaluation.timeline, null, 2)}\n`);
  await writeFile(join(OUT_DIR, 'corrected-solar-inspection-quality.json'), `${JSON.stringify(correctedEvaluation.quality, null, 2)}\n`);
  await writeFile(join(OUT_DIR, 'corrected-solar-inspection-expectations.json'), `${JSON.stringify(correctedEvaluation.evaluations, null, 2)}\n`);
  const stageFit = await verifyAudienceStageFit(browser);

  const report = {
    schemaVersion: 1,
    status: 'passed',
    fixtureCount: fixtureResults.length,
    fixtures: fixtureResults,
    boundaryEvidence,
    zoomPanEvidence,
    animationEvidence,
    solarInspection: {
      scenarioId: solarScenario.id,
      sourceScenarioId: solarScenario.sourceScenarioId,
      automaticDiagnosticCodes: [...automaticCodes],
      scaleOriginDisplacements: solarEvaluation.timeline.scaleOriginDisplacements,
      timeIndexedCollisions: solarEvaluation.timeline.timeIndexedCollisions.map((entry: any) => ({ type: entry.type, aId: entry.aId, bId: entry.bId, textId: entry.textId, objectId: entry.objectId, timesMs: entry.timesMs, persistentAcrossSamples: entry.persistentAcrossSamples })),
      textObjectSeparationChanges: solarEvaluation.timeline.textObjectSeparationChanges.length,
      expectationResults: solarEvaluation.evaluations.results.map((result: any) => ({ id: result.id, status: result.status, message: result.message })),
      qualitySummary: solarEvaluation.quality.summary,
    },
    stageFit: {
      viewports: stageFit.measurements.map((entry: any) => ({
        viewport: entry.viewport,
        contained: entry.contained,
        scaleX: Number(entry.scaleX.toFixed(4)),
        scaleY: Number(entry.scaleY.toFixed(4)),
        shrinkRatio: entry.shrinkRatio,
        labelHeight: Number(entry.labelHeight.toFixed(2)),
        overflow: entry.bodyOverflow || entry.documentOverflow,
        sketchTransform: entry.sketchTransform,
        edgeInsideCanvas: entry.edgeInsideCanvas,
        reducedHasAnimate: entry.reducedHasAnimate,
      })),
      reducedMedia: stageFit.reducedMedia,
    },
    correctedSolarInspection: {
      scenarioId: correctedScenario.id,
      sourceScenarioId: correctedScenario.sourceScenarioId,
      examplePath: correctedScenario.examplePath,
      expectationResults: correctedEvaluation.evaluations.results.map((result: any) => ({ id: result.id, status: result.status, message: result.message })),
      sunMaxCentreDisplacement: sunTrajectory.centerDisplacement.maxFromInitial,
      sunScaleAnimationPresent: sunTrajectory.scaleAnimation.present,
      earthTotalSignedDegrees: earthAngular.details.totalSignedDegrees,
      earthCoverageFraction: earthCoverage.details.coverageFraction,
      boundaryDiagnosticCount: 0,
      qualitySummary: correctedEvaluation.quality.summary,
      limitations: correctedScenario.limitations,
    },
    studio: {
      overlaySeparation,
      overlayCounts,
      customDiagnostics: customDiagnostics.trim().split('\n').filter(Boolean),
      collisionCount,
      overflowCount,
      spatialInspectorExcerpt: spatialInspectorText,
      sampleReportPath,
      sampleQualityPath,
      timelineStatusText,
      timelineSummaryText,
      hitTestText,
      qualitySummaryBeforeExport,
      freeSpaceText,
      correctionStatusText,
      correctionProposalCount: proposalCount,
      correctionReportPath,
      correctionSummaryText,
      correctionExplanationText,
    },
    errors,
  };
  await writeFile(join(OUT_DIR, 'results.json'), `${JSON.stringify(report, null, 2)}\n`);
  assert.deepEqual(errors, [], 'browser page must not report console or page errors');
  console.log(JSON.stringify({
    status: report.status,
    fixtures: fixtureResults.length,
    boundaryEvidence: {
      discrepancyObserved: boundaryEvidence?.sketchArtboard?.exceedsDocumentViewport,
      rightOverhang: boundaryEvidence?.sketchArtboard?.overhangFromDocumentArtboard?.right,
      rightEdgeDocument: boundaryEvidence?.rightEdge?.document,
      renderedWidth: boundaryEvidence?.documentArtboard?.width,
      renderedHeight: boundaryEvidence?.documentArtboard?.height,
      boundaryDiagnostics: boundaryEvidence?.diagnostics?.map((entry: any) => entry.code),
    },
    animationEvidence,
    stageFit: report.stageFit,
    studioOverlaySeparation: overlaySeparation,
    overlayCounts,
    sampleReportPath,
    screenshotDir: OUT_DIR,
    errors,
  }, null, 2));
} finally {
  await browser.close();
  await studio.close();
}
