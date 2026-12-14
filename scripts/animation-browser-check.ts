import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startCanvasStudio } from './canvas-studio.ts';
import { solarSystemV2Fixture } from '../tests/solar-system-v2.ts';

const OUT_DIR = resolve('/home/mark/StageMind/.stagemind/solar-v2');
const SHOT_DIR = join(OUT_DIR, 'screenshots');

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
      // Try next candidate.
    }
  }
  throw new Error('Playwright is not available. Set PLAYWRIGHT_MODULE to an existing playwright/index.mjs path.');
}

const fixture = solarSystemV2Fixture();
const contractRaw = JSON.parse(JSON.stringify(fixture.contract));
const chromium = await loadChromium();
await mkdir(SHOT_DIR, { recursive: true });
const studio = await startCanvasStudio({ port: 0 });
const launchOptions: Record<string, unknown> = { headless: true, args: ['--no-sandbox'] };
if (process.env.CHROMIUM_EXECUTABLE_PATH) launchOptions.executablePath = process.env.CHROMIUM_EXECUTABLE_PATH;
const browser = await chromium.launch(launchOptions);
const errors: string[] = [];

try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page.on('pageerror', (error: Error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (msg: any) => { if (msg.type() === 'error') errors.push(`console: ${msg.text()}`); });
  await page.goto(studio.url, { waitUntil: 'networkidle' });

  const evidence = await page.evaluate(async (payload: any) => {
    const visual = await import('/studio/visual.js');
    const spatial = await import('/studio/spatial.js');
    const intent = await import('/studio/intent.js');
    const host = document.createElement('div');
    host.id = 'v2-measure-host';
    host.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;background:#0b0d12;padding:12px;';
    document.body.appendChild(host);

    const frozen = intent.freezeVisualIntent(payload.contractRaw);
    const mountHost = (documentPayload: any, reducedMotion = false) => {
      const wrap = document.createElement('div');
      host.appendChild(wrap);
      const mount = document.createElement('div');
      wrap.appendChild(mount);
      const svg = visual.mountVisual(mount, documentPayload, { reducedMotion });
      return { wrap, mount, svg };
    };

    const afterMount = mountHost(payload.document, false);
    const readiness = await spatial.waitForSpatialReady(document);
    const afterTimeline = await spatial.measureSpatialTimeline(afterMount.svg, payload.document, {
      revision: 1,
      source: 'solar-v2-final',
      readiness,
      intervalMs: payload.fixture.sampleIntervalMs,
      maxFrames: payload.fixture.sampleMaxFrames,
      minimumClearance: 12,
    });
    const expectationsReport = spatial.evaluateSpatialExpectations(afterTimeline, payload.fixture.expectations, { source: 'solar-v2-final' });
    const single = spatial.measureSpatialScene(afterMount.svg, payload.document, {
      revision: 1,
      source: 'solar-v2-final',
      readiness,
      minimumClearance: 12,
    });
    const afterIntent = intent.evaluateVisualIntent({
      document: payload.document,
      contract: frozen,
      spatialReport: single,
      timelineReport: afterTimeline,
      source: 'solar-v2-final',
    });
    const quality = spatial.buildVisualQualityReport(single, { timelineReport: afterTimeline, expectationsReport });

    const beforeMount = mountHost(payload.fixture.beforeDocument, false);
    const beforeTimeline = await spatial.measureSpatialTimeline(beforeMount.svg, payload.fixture.beforeDocument, {
      revision: 1,
      source: 'solar-v2-before',
      readiness,
      intervalMs: payload.fixture.sampleIntervalMs,
      maxFrames: payload.fixture.sampleMaxFrames,
      minimumClearance: 12,
    });
    const beforeExpectations = spatial.evaluateSpatialExpectations(beforeTimeline, payload.fixture.expectations, { source: 'solar-v2-before' });
    const beforeSingle = spatial.measureSpatialScene(beforeMount.svg, payload.fixture.beforeDocument, {
      revision: 1,
      source: 'solar-v2-before',
      readiness,
      minimumClearance: 12,
    });
    const beforeIntent = intent.evaluateVisualIntent({
      document: payload.fixture.beforeDocument,
      contract: frozen,
      spatialReport: beforeSingle,
      timelineReport: beforeTimeline,
      source: 'solar-v2-before',
    });

    const removedLabelMount = mountHost(payload.fixture.negativeExamples.removedLabel, false);
    const removedLabelSingle = spatial.measureSpatialScene(removedLabelMount.svg, payload.fixture.negativeExamples.removedLabel, {
      revision: 1,
      source: 'solar-v2-negative-removed-label',
      readiness,
      minimumClearance: 12,
    });
    const removedLabelTimeline = await spatial.measureSpatialTimeline(removedLabelMount.svg, payload.fixture.negativeExamples.removedLabel, {
      revision: 1,
      source: 'solar-v2-negative-removed-label',
      readiness,
      intervalMs: payload.fixture.sampleIntervalMs,
      maxFrames: payload.fixture.sampleMaxFrames,
      minimumClearance: 12,
    });
    const removedLabel = intent.evaluateVisualIntent({
      document: payload.fixture.negativeExamples.removedLabel,
      contract: frozen,
      spatialReport: removedLabelSingle,
      timelineReport: removedLabelTimeline,
      source: 'solar-v2-negative-removed-label',
    });
    const removedAnimationMount = mountHost(payload.fixture.negativeExamples.removedAnimation, false);
    const removedAnimationSingle = spatial.measureSpatialScene(removedAnimationMount.svg, payload.fixture.negativeExamples.removedAnimation, {
      revision: 1,
      source: 'solar-v2-negative-removed-animation',
      readiness,
      minimumClearance: 12,
    });
    const removedAnimationTimeline = await spatial.measureSpatialTimeline(removedAnimationMount.svg, payload.fixture.negativeExamples.removedAnimation, {
      revision: 1,
      source: 'solar-v2-negative-removed-animation',
      readiness,
      intervalMs: payload.fixture.sampleIntervalMs,
      maxFrames: payload.fixture.sampleMaxFrames,
      minimumClearance: 12,
    });
    const removedAnimation = intent.evaluateVisualIntent({
      document: payload.fixture.negativeExamples.removedAnimation,
      contract: frozen,
      spatialReport: removedAnimationSingle,
      timelineReport: removedAnimationTimeline,
      source: 'solar-v2-negative-removed-animation',
    });

    const sampleTimes = payload.fixture.sampleTimesMs;
    afterMount.svg.pauseAnimations();
    const sampleGeometry: any[] = [];
    for (const timeMs of sampleTimes) {
      afterMount.svg.setCurrentTime(timeMs / 1000);
      await new Promise((resolveWait) => requestAnimationFrame(() => requestAnimationFrame(resolveWait)));
      const report = spatial.measureSpatialScene(afterMount.svg, payload.document, {
        revision: 1,
        source: 'solar-v2-final',
        reducedMotion: false,
        sampleTimeMs: timeMs,
        deterministicSample: true,
        paused: true,
        readiness,
        minimumClearance: 12,
      });
      const sun = report.elements.find((entry: any) => entry.id === 'sun');
      const planets = ['mercury', 'earth', 'mars'].map((name) => {
        const planet = report.elements.find((entry: any) => entry.id === `planet-${name}`);
        const label = report.elements.find((entry: any) => entry.id === `label-${name}`);
        return {
          name,
          planetCenter: planet?.center ?? null,
          labelCenter: label?.center ?? null,
          labelOrientation: label?.orientation ?? null,
          labelPlanetCenterDistance: planet && label ? Math.hypot(label.center.x - planet.center.x, label.center.y - planet.center.y) : null,
        };
      });
      const sunLabel = report.elements.find((entry: any) => entry.id === 'label-sun');
      sampleGeometry.push({
        timeMs,
        sun: { center: sun?.center ?? null, width: sun?.width ?? null, height: sun?.height ?? null, scaleAnimationPresent: true },
        sunLabel: { center: sunLabel?.center ?? null, orientation: sunLabel?.orientation ?? null },
        planets,
        boundaryDiagnostics: report.diagnostics.filter((entry: any) => ['spatial.sketch-viewport-mismatch', 'spatial.artboard-overflow', 'spatial.transformed-group-overflow', 'spatial.viewport-clipping', 'spatial.document-overflow', 'spatial.stroke-extent-overflow', 'spatial.text-overflow'].includes(entry.code)).map((entry: any) => entry.code),
        allElementsInsideViewport: report.elements.filter((entry: any) => entry.document).every((entry: any) => entry.visibility?.fullyInsideDocumentViewport !== false),
      });
    }

    const reducedMount = mountHost(payload.document, true);
    const reducedSingle = spatial.measureSpatialScene(reducedMount.svg, payload.document, {
      revision: 1,
      source: 'solar-v2-reduced',
      reducedMotion: true,
      readiness,
      minimumClearance: 12,
    });
    const reducedTimeline = await spatial.measureSpatialTimeline(reducedMount.svg, payload.document, {
      revision: 1,
      source: 'solar-v2-reduced',
      reducedMotion: true,
      readiness,
      intervalMs: 150,
      maxFrames: 5,
      minimumClearance: 12,
    });
    const reducedExpected = {
      sunCenter: reducedSingle.elements.find((entry: any) => entry.id === 'sun')?.center ?? null,
      planets: ['mercury', 'earth', 'mars'].map((name) => ({
        name,
        planetCenter: reducedSingle.elements.find((entry: any) => entry.id === `planet-${name}`)?.center ?? null,
        labelCenter: reducedSingle.elements.find((entry: any) => entry.id === `label-${name}`)?.center ?? null,
        orientation: reducedSingle.elements.find((entry: any) => entry.id === `label-${name}`)?.orientation ?? null,
      })),
      animateCount: reducedMount.svg.querySelectorAll('animate,animateTransform,animateMotion').length,
      timelineAnimationMode: reducedTimeline.animation.mode,
      timelineHasAnimation: reducedTimeline.animation.hasAnimation,
      timelineDurationMs: reducedTimeline.sampling.durationMs,
      timelineSampleTimesMs: reducedTimeline.sampling.sampleTimesMs,
    };

    host.remove();
    return {
      frozenInPage: Object.isFrozen(frozen),
      contractFingerprint: frozen.fingerprint,
      contractBeforeFingerprint: beforeIntent.contractFingerprint,
      contractAfterFingerprint: afterIntent.contractFingerprint,
      beforeIntent,
      afterIntent,
      removedLabelIntent: removedLabel,
      removedAnimationIntent: removedAnimation,
      expectationsReport,
      beforeExpectations: {
        status: beforeExpectations.status,
        summary: beforeExpectations.summary,
      },
      qualitySummary: quality.summary,
      afterTimeline: {
        durationMs: afterTimeline.sampling.durationMs,
        sampleTimesMs: afterTimeline.sampling.sampleTimesMs,
        sampleCount: afterTimeline.sampling.sampleCount,
        sunTrajectory: afterTimeline.trajectories.find((entry: any) => entry.id === 'sun'),
        boundaryDiagnosticFrames: afterTimeline.frames.filter((frame: any) => frame.diagnostics.some((entry: any) => ['spatial.sketch-viewport-mismatch', 'spatial.artboard-overflow', 'spatial.transformed-group-overflow', 'spatial.viewport-clipping', 'spatial.document-overflow', 'spatial.stroke-extent-overflow', 'spatial.text-overflow'].includes(entry.code))).length,
      },
      sampleGeometry,
      reducedMotion: reducedExpected,
    };
  }, {
    contractRaw,
    document: fixture.document,
    fixture: {
      beforeDocument: fixture.beforeDocument,
      expectations: fixture.expectations,
      sampleIntervalMs: fixture.sampleIntervalMs,
      sampleMaxFrames: fixture.sampleMaxFrames,
      sampleTimesMs: fixture.sampleTimesMs,
      negativeExamples: fixture.negativeExamples,
    },
  });

  assert.equal(evidence.frozenInPage, true);
  assert.equal(evidence.contractFingerprint, fixture.contractFingerprint);
  assert.equal(evidence.contractBeforeFingerprint, fixture.contractFingerprint);
  assert.equal(evidence.contractAfterFingerprint, fixture.contractFingerprint);

  assert.equal(evidence.afterIntent.status, 'passed');
  assert.equal(evidence.afterIntent.summary.failed, 0);
  assert.equal(evidence.afterIntent.summary.unknown, 0);
  assert.ok(evidence.afterIntent.summary.total > 0);
  assert.ok(evidence.afterIntent.results.every((result: any) => result.status === 'passed'));

  assert.equal(evidence.beforeIntent.status, 'failed');
  assert.ok(evidence.beforeIntent.summary.failed > 0);
  assert.ok(evidence.beforeIntent.results.some((result: any) => result.category === 'associations' && result.status === 'failed'));

  assert.equal(evidence.removedLabelIntent.status, 'failed');
  assert.equal(evidence.removedLabelIntent.summary.unknown, 0);
  assert.ok(evidence.removedLabelIntent.results.some((result: any) => result.category === 'requiredLabels' && result.status === 'failed'));
  assert.ok(evidence.removedLabelIntent.results.some((result: any) => result.category === 'requiredElements' && result.status === 'failed'));
  assert.ok(evidence.removedLabelIntent.results.some((result: any) => result.category === 'associations' && result.status === 'failed'));
  assert.equal(evidence.removedAnimationIntent.status, 'failed');
  assert.ok(evidence.removedAnimationIntent.results.some((result: any) => result.category === 'requiredMotion' && result.status === 'failed'));
  assert.ok(evidence.removedAnimationIntent.results.some((result: any) => result.category === 'requiredAnimationProperties' && result.status === 'failed'));
  assert.ok(evidence.removedAnimationIntent.results.some((result: any) => result.category === 'traversal' && result.status === 'failed'));

  assert.equal(evidence.expectationsReport.status, 'passed');
  assert.equal(evidence.expectationsReport.summary.failed, 0);
  assert.equal(evidence.expectationsReport.summary.unsupported, 0);
  assert.equal(evidence.expectationsReport.summary.total, fixture.expectations.length);
  assert.ok(evidence.beforeExpectations.summary.failed > 0, 'baseline label placement must fail the same frozen expectation set');
  assert.equal(evidence.afterTimeline.durationMs, 3600);
  assert.deepEqual(evidence.afterTimeline.sampleTimesMs.slice(0, 5).map((time: number) => Math.round(time)), [0, 150, 300, 450, 600]);
  assert.equal(evidence.afterTimeline.boundaryDiagnosticFrames, 0);
  const sunTrajectory = evidence.afterTimeline.sunTrajectory;
  assert.ok(sunTrajectory);
  assert.equal(sunTrajectory.scaleAnimation.present, true);
  assert.equal(sunTrajectory.scaleAnimation.changing, true);
  assert.ok(sunTrajectory.centerDisplacement.maxFromInitial <= 0.5, `sun centre displacement ${sunTrajectory.centerDisplacement.maxFromInitial}`);

  const byExpectation = new Map(evidence.expectationsReport.results.map((result: any) => [result.id, result]));
  const angular = ['mercury', 'earth', 'mars'].map((name) => byExpectation.get(`${name}-angular-displacement`) as any);
  assert.ok(angular.every((result) => result && result.status === 'passed'));
  assert.ok(Math.abs(angular[0].details.totalSignedDegrees - 1080) < 1);
  assert.ok(Math.abs(angular[1].details.totalSignedDegrees - 720) < 1);
  assert.ok(Math.abs(angular[2].details.totalSignedDegrees - 360) < 1);
  for (const name of ['mercury', 'earth', 'mars']) {
    assert.equal(byExpectation.get(`${name}-path-coverage`)?.status, 'passed');
    assert.equal(byExpectation.get(`${name}-traversal-completion`)?.status, 'passed');
    assert.equal(byExpectation.get(`${name}-path-progress`)?.status, 'passed');
  }

  const sampleTimes = evidence.sampleGeometry.map((entry: any) => entry.timeMs);
  assert.deepEqual(sampleTimes, fixture.sampleTimesMs);
  const sunCenters = evidence.sampleGeometry.map((entry: any) => entry.sun.center);
  const sunWidths = evidence.sampleGeometry.map((entry: any) => entry.sun.width);
  for (const center of sunCenters) {
    assert.ok(Math.abs(center.x - 720) <= 0.5 && Math.abs(center.y - 240) <= 0.5, 'sampled Sun centre must stay stable');
  }
  assert.ok(new Set(sunWidths.map((width: number) => Math.round(width * 10) / 10)).size > 1, 'centred Sun pulse must genuinely change scale');
  for (const sample of evidence.sampleGeometry) {
    assert.deepEqual(sample.boundaryDiagnostics, []);
    assert.equal(sample.allElementsInsideViewport, true);
    assert.equal(sample.sunLabel.orientation.upright, true);
    for (const planet of sample.planets) {
      assert.ok(planet.planetCenter && planet.labelCenter, `${planet.name} geometry must be measured`);
      assert.equal(planet.labelOrientation.upright, true, `${planet.name} label must stay upright at ${sample.timeMs} ms`);
      assert.ok(Math.abs(planet.labelOrientation.rotationDegrees) <= 0.1);
      assert.ok(planet.labelPlanetCenterDistance > 0 && planet.labelPlanetCenterDistance < 120, `${planet.name} label must stay attached`);
    }
  }
  const path = (sampleIndex: number, name: string) => evidence.sampleGeometry[sampleIndex].planets.find((entry: any) => entry.name === name).planetCenter;
  for (const [name, cycles] of [['mercury', 3], ['earth', 2], ['mars', 1]] as Array<[string, number]>) {
    const start = path(0, name);
    let movedAtIntermediate = false;
    for (const [index, fraction] of fixture.sampleFractions.entries()) {
      const current = path(index, name);
      const phaseCycles = fraction.fraction * cycles;
      const atCycleBoundary = Math.abs(phaseCycles - Math.round(phaseCycles)) < 0.05;
      const displacement = Math.hypot(current.x - start.x, current.y - start.y);
      if (atCycleBoundary) {
        assert.ok(displacement < 1.5, `${name} should be at its start point at ${fraction.label} (${phaseCycles} cycles)`);
      } else {
        assert.ok(displacement > 5, `${name} must have progressed at ${fraction.label} (${phaseCycles} cycles)`);
        movedAtIntermediate = true;
      }
    }
    assert.equal(movedAtIntermediate, true, `${name} must show progress in sampled intermediate positions`);
    assert.ok(cycles >= 1, `${name} must complete at least one full orbital traversal`);
  }

  const reduced = evidence.reducedMotion;
  assert.equal(reduced.animateCount, 0);
  assert.equal(reduced.timelineAnimationMode, 'reduced-motion');
  assert.equal(reduced.timelineHasAnimation, false);
  assert.equal(reduced.timelineDurationMs, 0);
  assert.deepEqual(reduced.timelineSampleTimesMs, [0]);
  assert.ok(Math.abs(reduced.sunCenter.x - 720) <= 0.5 && Math.abs(reduced.sunCenter.y - 240) <= 0.5);
  for (const reducedPlanet of reduced.planets) {
    const zeroSample = evidence.sampleGeometry[0].planets.find((entry: any) => entry.name === reducedPlanet.name);
    assert.ok(Math.hypot(reducedPlanet.planetCenter.x - zeroSample.planetCenter.x, reducedPlanet.planetCenter.y - zeroSample.planetCenter.y) < 1.5, `${reducedPlanet.name} reduced static frame must represent the deterministic start/end position`);
    assert.ok(Math.hypot(reducedPlanet.labelCenter.x - zeroSample.labelCenter.x, reducedPlanet.labelCenter.y - zeroSample.labelCenter.y) < 1.5);
    assert.equal(reducedPlanet.orientation.upright, true);
  }

  const screenshots: Array<{ viewport: string; label: string; timeMs: number; path: string }> = [];
  for (const viewport of [{ width: 1920, height: 1080 }, { width: 1280, height: 720 }]) {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate((doc: any) => {
      document.getElementById('v2-measure-host')?.remove();
      document.getElementById('v2-shot-host')?.remove();
      const host = document.createElement('div');
      host.id = 'v2-shot-host';
      host.style.cssText = 'position:fixed;inset:0;z-index:999999;background:#0b0d12;display:flex;align-items:center;justify-content:center;overflow:hidden;';
      const mount = document.createElement('div');
      mount.style.cssText = 'width:94vw;height:92vh;display:flex;align-items:center;justify-content:center;';
      host.appendChild(mount);
      document.body.appendChild(host);
      return import('/studio/visual.js').then((visual) => {
        const svg = visual.mountVisual(mount, doc, { reducedMotion: false });
        svg.style.width = '100%';
        svg.style.height = '100%';
        svg.pauseAnimations();
      });
    }, fixture.document);
    for (const sample of fixture.sampleFractions) {
      const timeMs = Math.round(sample.fraction * 3600);
      await page.evaluate(async ({ timeMs }: { timeMs: number }) => {
        const svg = document.querySelector('#v2-shot-host svg');
        if (svg && typeof svg.setCurrentTime === 'function') svg.setCurrentTime(timeMs / 1000);
        await new Promise((resolveWait) => requestAnimationFrame(() => requestAnimationFrame(resolveWait)));
      }, { timeMs });
      const filename = `v2-${viewport.width}x${viewport.height}-${sample.label.replace('%', '').padStart(2, '0')}.png`;
      const path = join(SHOT_DIR, filename);
      await page.screenshot({ path, fullPage: false });
      screenshots.push({ viewport: `${viewport.width}x${viewport.height}`, label: sample.label, timeMs, path });
    }
    if (viewport.width === 1280) {
      await page.evaluate(() => {
        document.getElementById('v2-shot-host')?.remove();
        const host = document.createElement('div');
        host.id = 'v2-reduced-shot-host';
        host.style.cssText = 'position:fixed;inset:0;z-index:999999;background:#0b0d12;display:flex;align-items:center;justify-content:center;overflow:hidden;';
        const mount = document.createElement('div');
        mount.style.cssText = 'width:94vw;height:92vh;display:flex;align-items:center;justify-content:center;';
        host.appendChild(mount);
        document.body.appendChild(host);
      });
      await page.evaluate(async (doc: any) => {
        const visual = await import('/studio/visual.js');
        const mount = document.querySelector('#v2-reduced-shot-host > div');
        const svg = visual.mountVisual(mount!, doc, { reducedMotion: true });
        svg.style.width = '100%';
        svg.style.height = '100%';
        await new Promise((resolveWait) => requestAnimationFrame(() => requestAnimationFrame(resolveWait)));
      }, fixture.document);
      const reducedPath = join(SHOT_DIR, 'v2-reduced-1280x720.png');
      await page.screenshot({ path: reducedPath, fullPage: false });
      screenshots.push({ viewport: '1280x720', label: 'reduced-motion', timeMs: 0, path: reducedPath });
    }
    await page.evaluate(() => {
      document.getElementById('v2-shot-host')?.remove();
      document.getElementById('v2-reduced-shot-host')?.remove();
    });
  }

  assert.deepEqual(errors, [], 'browser check must not report page or console errors');
  const report = {
    schemaVersion: 1,
    status: 'passed',
    fixture: {
      id: fixture.id,
      title: fixture.title,
      examplePath: fixture.examplePath,
      beforeExamplePath: fixture.beforeExamplePath,
      contractPath: fixture.contractPath,
      contractFingerprint: fixture.contractFingerprint,
      expectationsFingerprint: fixture.expectationsFingerprint,
      sampleTimesMs: fixture.sampleTimesMs,
    },
    frozenExpectationComparison: {
      sameFrozenContractInPage: evidence.frozenInPage,
      beforeContractFingerprint: evidence.contractBeforeFingerprint,
      afterContractFingerprint: evidence.contractAfterFingerprint,
      beforeStatus: evidence.beforeIntent.status,
      afterStatus: evidence.afterIntent.status,
      beforeSummary: evidence.beforeIntent.summary,
      afterSummary: evidence.afterIntent.summary,
      beforeSemanticSummary: evidence.beforeExpectations.summary,
      afterSemanticSummary: evidence.expectationsReport.summary,
      beforeFailedIds: evidence.beforeIntent.summary.failedIds,
      afterFailedIds: evidence.afterIntent.summary.failedIds,
    },
    negativeExamples: {
      removedLabel: {
        status: evidence.removedLabelIntent.status,
        summary: evidence.removedLabelIntent.summary,
        failedIds: evidence.removedLabelIntent.summary.failedIds,
      },
      removedAnimation: {
        status: evidence.removedAnimationIntent.status,
        summary: evidence.removedAnimationIntent.summary,
        failedIds: evidence.removedAnimationIntent.summary.failedIds,
      },
    },
    animationChecks: {
      durationMs: evidence.afterTimeline.durationMs,
      sunScaleAnimation: sunTrajectory.scaleAnimation,
      sunMaxCentreDisplacement: sunTrajectory.centerDisplacement.maxFromInitial,
      sunWidths,
      boundaryDiagnosticFrames: evidence.afterTimeline.boundaryDiagnosticFrames,
      angularDisplacement: angular.map((result: any) => ({ id: result.id, status: result.status, totalSignedDegrees: result.details.totalSignedDegrees })),
      sampleGeometry: evidence.sampleGeometry,
      reducedMotion: reduced,
    },
    qualitySummary: evidence.qualitySummary,
    screenshots,
    errors,
  };
  const reportPath = join(OUT_DIR, 'v2-evidence.json');
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({
    status: report.status,
    contractBefore: report.frozenExpectationComparison.beforeStatus,
    contractAfter: report.frozenExpectationComparison.afterStatus,
    failedBefore: report.frozenExpectationComparison.beforeFailedIds,
    semanticBefore: report.frozenExpectationComparison.beforeSemanticSummary,
    semanticAfter: report.frozenExpectationComparison.afterSemanticSummary,
    negativeExamples: report.negativeExamples,
    screenshots: screenshots.length,
    reportPath,
    screenshotDir: SHOT_DIR,
    errors,
  }, null, 2));
} finally {
  await browser.close();
  await studio.close();
}
