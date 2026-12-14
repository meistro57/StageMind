import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startCanvasStudio } from './canvas-studio.ts';
import { spatialFixtures, type SpatialFixture } from '../tests/spatial-fixtures.ts';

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
      animateCount: svg ? svg.querySelectorAll('animate,animateTransform').length : 0,
    };
  }, { visualDocument: fixtureDocument, ...options });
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
      for (const sample of fixture.expected.animationSamples ?? []) {
        const measured = await measureFixtureInPage(page, fixture.document, { sampleTimeMs: sample.timeMs, revision: 3, source: 'animated-fixture' });
        const report = measured.report;
        assert.equal(report.animation.mode, 'animated');
        assert.equal(report.animation.hasAnimation, true);
        assert.equal(report.animation.deterministicSample, true);
        assert.equal(report.animation.sampleTimeMs, sample.timeMs);
        assert.equal(report.animation.trajectoryScope, 'single-sampled-frame');
        assert.match(report.animation.note, /not the complete animation trajectory/i);
        for (const code of sample.diagnosticCodes ?? []) assert.ok(hasDiagnostic(report, code), `${fixture.id} at ${sample.timeMs}ms expected ${code}`);
        for (const code of sample.absentDiagnosticCodes ?? []) assert.ok(!hasDiagnostic(report, code), `${fixture.id} at ${sample.timeMs}ms did not expect ${code}`);
        sampleReports.push({ timeMs: sample.timeMs, diagnostics: report.diagnostics.map((entry: any) => entry.code), elements: report.elements.length });
        if (sample.timeMs === 500) {
          await page.locator('#spatial-fixture-host').screenshot({ path: join(FIXTURE_OUT, `${fixture.id}-t500.png`) });
        }
      }
      const reduced = await measureFixtureInPage(page, fixture.document, { reducedMotion: true, revision: 3, source: 'animated-fixture' });
      assert.equal(reduced.report.animation.mode, 'reduced-motion');
      assert.equal(reduced.report.animation.hasAnimation, false);
      assert.equal(reduced.animateCount, 0);
      animationEvidence = { samples: sampleReports, reducedMotion: { mode: reduced.report.animation.mode, hasAnimation: reduced.report.animation.hasAnimation, animateCount: reduced.animateCount, diagnostics: reduced.report.diagnostics.map((entry: any) => entry.code) } };
      summary.status = 'passed';
      summary.sampleReports = sampleReports;
      summary.reducedMotion = animationEvidence.reducedMotion;
      await writeFile(join(FIXTURE_OUT, `${fixture.id}.json`), `${JSON.stringify(reduced.report, null, 2)}\n`);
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
    assert.equal(report.schemaVersion, 1);
    assert.equal(report.reportType, 'stagemind.canvas.spatial-inspection');
    assert.ok(report.measurement.usedApis.includes('getBBox'));
    assert.ok(report.measurement.usedApis.includes('getCTM'));
    assert.ok(report.measurement.usedApis.includes('getScreenCTM'));
    assert.ok(report.elements.length >= (fixture.expected.minElements ?? 0), `${fixture.id} element count`);
    if (fixture.expected.minComponents !== undefined) assert.ok(report.components.length >= fixture.expected.minComponents, `${fixture.id} component count`);
    for (const code of fixture.expected.diagnosticCodes ?? []) {
      assert.ok(hasDiagnostic(report, code), `${fixture.id} expected diagnostic ${code}; got ${report.diagnostics.map((entry: any) => entry.code).join(', ')}`);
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
      assert.equal(report.boundaryAnalysis.discrepancyObserved, true);
      assert.equal(artboard.overhangFromDocumentArtboard.right, 80);
      assert.equal(artboard.overhangFromDocumentArtboard.left, 0);
      assert.equal(artboard.overhangFromDocumentArtboard.top, 0);
      assert.equal(artboard.overhangFromDocumentArtboard.bottom, 0);
      const leftTop = fixtureElement(report, 'left-top');
      const rightEdge = fixtureElement(report, 'right-edge');
      const bottomEdge = fixtureElement(report, 'bottom-edge');
      assert.equal(leftTop.distanceToArtboardEdges.left, 80);
      assert.equal(leftTop.distanceToArtboardEdges.top, 40);
      assert.ok(rightEdge.document.x >= 500, 'right-edge local boundary maps beyond document viewport width');
      assert.ok(report.diagnostics.some((entry: any) => entry.code === 'spatial.viewport-clipping' && entry.elementId === 'right-edge' && entry.clippedBySvgViewport === true));
      assert.ok(report.diagnostics.some((entry: any) => entry.code === 'spatial.stroke-extent-overflow' && entry.elementId === 'bottom-edge' && entry.confidence === 'approximate'));
      boundaryEvidence = {
        documentArtboard: report.document.documentArtboard,
        sketchArtboard: artboard,
        leftTop: { document: leftTop.document, distanceToArtboardEdges: leftTop.distanceToArtboardEdges },
        rightEdge: { document: rightEdge.document, distanceToArtboardEdges: rightEdge.distanceToArtboardEdges },
        bottomEdge: { document: bottomEdge.document, distanceToArtboardEdges: bottomEdge.distanceToArtboardEdges, stroke: bottomEdge.stroke },
        viewportOverflow: report.diagnostics.filter((entry: any) => entry.code === 'spatial.viewport-clipping'),
        strokeOverflow: report.diagnostics.filter((entry: any) => entry.code === 'spatial.stroke-extent-overflow'),
      };
    }
    if (fixture.id === 'intentional-containment') {
      const containment = report.relationships.find((entry: any) => entry.type === 'contains' && entry.containerId === 'card' && entry.containedId === 'card-label');
      assert.ok(containment, 'card should contain card-label');
      assert.equal(containment.intentionalContainment, true);
      assert.equal(containment.exactShapeContainment, false);
      assert.ok(!hasDiagnostic(report, 'spatial.text-object-overlap'), 'intentional contained text must not be a text-object-overlap warning');
      assert.ok(!hasDiagnostic(report, 'spatial.potential-object-interference'), 'intentional containment must not be an interference warning');
      summary.containment = containment;
    }
    if (fixture.id === 'curved-paths') {
      const overlap = report.relationships.find((entry: any) => entry.type === 'object-overlap');
      assert.ok(overlap, 'curved path bboxes should overlap');
      assert.equal(overlap.classification, 'bbox-overlap-candidate');
      assert.equal(overlap.exactIntersection, false);
      const diagnostic = report.diagnostics.find((entry: any) => entry.code === 'spatial.potential-object-interference');
      assert.equal(diagnostic.exactIntersection, false);
      summary.overlap = overlap;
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
  await page.waitForFunction(() => (document.querySelector('#spatial-report-status')?.textContent ?? '').includes('Report v1'), { timeout: 10000 });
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

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#export-spatial-report').click(),
  ]);
  const sampleReportPath = join(OUT_DIR, 'sample-spatial-report.json');
  await download.saveAs(sampleReportPath);
  assert.match(download.suggestedFilename(), /^spatial-report-02-animated-solar-system-approved-r1\.json$/);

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
  await page.waitForFunction(() => (document.querySelector('#spatial-report-status')?.textContent ?? '').includes('Report v1'), { timeout: 10000 });
  await page.waitForFunction(() => (document.querySelector('#spatial-diagnostics')?.textContent ?? '').includes('spatial.text-text-overlap'), { timeout: 10000 });
  const customDiagnostics = await page.locator('#spatial-diagnostics').textContent();
  assert.match(customDiagnostics, /spatial\.text-text-overlap/);
  assert.match(customDiagnostics, /spatial\.text-overflow/);
  assert.match(customDiagnostics, /spatial\.viewport-clipping/);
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

  const report = {
    schemaVersion: 1,
    status: 'passed',
    fixtureCount: fixtureResults.length,
    fixtures: fixtureResults,
    boundaryEvidence,
    zoomPanEvidence,
    animationEvidence,
    studio: {
      overlaySeparation,
      overlayCounts,
      customDiagnostics: customDiagnostics.trim().split('\n').filter(Boolean),
      collisionCount,
      overflowCount,
      spatialInspectorExcerpt: spatialInspectorText,
      sampleReportPath,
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
      viewportOverflowCodes: boundaryEvidence?.viewportOverflow?.map((entry: any) => `${entry.elementId}:${entry.code}`),
      strokeOverflowCodes: boundaryEvidence?.strokeOverflow?.map((entry: any) => `${entry.elementId}:${entry.code}`),
    },
    animationEvidence,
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
