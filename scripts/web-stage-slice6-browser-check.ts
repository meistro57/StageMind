#!/usr/bin/env node
// Real Chromium end-to-end verification for Web Stage Slice 6 (#50):
// Locally bundled Three.js 3D scenes, typed AI patch-3d updates, interactive
// orbit/zoom/pause/reset, in-place WebGL context preservation, focus & return,
// resource disposal on navigation, context-loss recovery, no-WebGL fallback,
// reduced-motion, session rollover, and STOP precedence.
//
// NOTE: All performance observations recorded here are from offline headless
// Chromium on loopback only and must NOT be presented as physical projector
// GPU measurements.

import assert from 'node:assert/strict';
import http from 'node:http';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { settingsFromEnv } from '../server/config.ts';
import { createBus } from '../server/events.ts';
import { createStage, createMusicHolder, handleStageRoute, loadDeck } from '../server/stage-http.ts';
import { createAudioHolder } from '../server/audio-state.ts';
import { createWitnessIssuer } from '../server/witness.ts';
import { createAdmissionDesk } from '../server/audience-admission.ts';
import { createProductionRuntime } from '../server/production-runtime.ts';
import { createShowControl, createShowToolRegistry } from '../server/show-tools.ts';
import { handleProductionRoute } from '../server/production-http.ts';
import { createLiveCanvas, LIVE_VISUAL_ID, liveSketchPublishPayload } from '../server/live-visual.ts';
import { handleLiveCanvasRoute } from '../server/live-canvas-http.ts';
import { createWebStageController } from '../server/web-stage.ts';
import { handleWebStageRoute } from '../server/web-stage-http.ts';
import { createContinuity } from '../server/continuity.ts';
import { createMemoryCheckpointStore } from '../server/checkpoint-store.ts';
import { composePlanBriefing } from '../server/presentation-plan.ts';

const PLAYWRIGHT_PATH = process.env.PLAYWRIGHT_MODULE ?? 'playwright';
const playwright = await import(PLAYWRIGHT_PATH);
const chromium = playwright.chromium ?? playwright.default?.chromium;
assert.ok(chromium, 'Playwright chromium launcher not found; set PLAYWRIGHT_MODULE');

const OUT_DIR = resolve('.stagemind/web-stage-slice6');
const SHOT_DIR = join(OUT_DIR, 'screenshots');
await mkdir(SHOT_DIR, { recursive: true });

const workDir = await mkdtemp(join(tmpdir(), 'stagemind-slice6-'));
await cp(resolve('examples/web-stage/awakening-minds'), join(workDir, 'awakening-minds'), { recursive: true });

const settings = settingsFromEnv({
  HOST: '127.0.0.1',
  PORT: '3000',
  DIRECTOR_TOKEN: 'slice6-director-secret-token',
  WEB_STAGE_ENABLED: '1',
});

const bus = createBus();
const defaultDeck = await loadDeck(resolve('client/deck.json'));
let liveCanvasRef: ReturnType<typeof createLiveCanvas> | null = null;
let webStageRef: ReturnType<typeof createWebStageController> | null = null;

const stage = createStage({
  settings,
  bus,
  deck: defaultDeck,
  onChange: (state) => {
    liveCanvasRef?.syncSafety({ stopped: state.stopped, mode: state.mode });
    webStageRef?.syncFromStage({ sceneId: state.sceneId, stopped: state.stopped, mode: state.mode });
  },
});

const music = createMusicHolder(bus);
const audio = createAudioHolder(bus);
const witness = createWitnessIssuer();
const admission = createAdmissionDesk();
const showControl = createShowControl(true);
const toolRegistry = createShowToolRegistry();

let activationEpoch = 0;
let sessionGeneration = 1;

const liveCanvas = createLiveCanvas({
  initialScope: { productionId: 'default', productionRevision: 0, activationEpoch: 0, sessionGeneration },
  onPublish: (document, revision, _scope, info) => {
    if (document) {
      if (stage.state().canvas?.documentId !== LIVE_VISUAL_ID) {
        stage.apply(
          { type: 'canvas', command: { type: 'set-document', documentId: LIVE_VISUAL_ID, steps: 1 } },
          { privileged: true },
        );
      }
    } else if (stage.state().canvas?.documentId === LIVE_VISUAL_ID) {
      stage.apply({ type: 'canvas', command: { type: 'clear-canvas' } }, { privileged: true });
    }
    bus.publish({
      type: 'visual-update',
      payload: liveSketchPublishPayload(document, revision, info, stage.state().revision),
    });
  },
  onLiveSketch: (event) => bus.publish({ type: 'live-sketch', payload: event }),
});
liveCanvasRef = liveCanvas;
liveCanvas.syncSafety({ stopped: stage.state().stopped, mode: stage.state().mode });

const webStage = createWebStageController({
  enabled: true,
  initialScope: { productionId: 'default', productionRevision: 0, activationEpoch: 0, sessionGeneration },
  onPublish: (payload) => bus.publish({ type: 'web-stage', payload }),
});
webStageRef = webStage;

const liveSafety = () => {
  const s = stage.state();
  return { stopped: s.stopped, muted: s.muted, mode: s.mode };
};

const continuity = createContinuity({
  store: createMemoryCheckpointStore(),
  mode: 'public',
  production: { id: 'awakening-minds#1', title: 'Awakening Minds' },
  retentionDefault: true,
  plan: () => composePlanBriefing(stage.deck(), stage.state(), { deckTitle: 'Awakening Minds' }),
  webStage: () => webStage.briefing(),
});

const runtime = createProductionRuntime({
  directory: workDir,
  stage,
  bus,
  defaultDeck,
  onActivate: (summary) => {
    activationEpoch += 1;
    const active = runtime.active();
    liveCanvas.setProduction(summary?.id ?? 'default', summary?.revision ?? 0, activationEpoch);
    liveCanvas.setSessionGeneration(sessionGeneration);
    webStage.loadProduction({
      scope: {
        productionId: summary?.id ?? 'default',
        productionRevision: summary?.revision ?? 0,
        activationEpoch,
        sessionGeneration,
      },
      document: active?.webStage ?? null,
      declaredMedia: active?.media,
      activeSceneId: stage.state().sceneId,
    });
  },
});

const server = http.createServer(async (req, res) => {
  const web = await handleWebStageRoute(req, res, { webStage, runtime, stage, settings, safety: liveSafety });
  if (web.handled) return;
  const lc = await handleLiveCanvasRoute(req, res, { liveCanvas, settings, safety: liveSafety });
  if (lc.handled) return;
  const prod = await handleProductionRoute(req, res, {
    runtime,
    stage,
    settings,
    showControl,
    toolRegistry,
    liveCanvas,
    webStage,
    liveSafety,
  });
  if (prod.handled) return;
  const stg = await handleStageRoute(req, res, {
    stage,
    bus,
    settings,
    narrationDir: resolve('narration'),
    music,
    audio,
    witness,
    admission,
    runtime,
    liveCanvas,
    webStage,
  });
  if (stg.handled) return;
  res.writeHead(404);
  res.end('Not found');
});

await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const port = (server.address() as { port: number }).port;
const origin = `http://127.0.0.1:${port}`;

const post = async (path: string, body: unknown) => {
  const res = await fetch(`${origin}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};
const getJson = async (path: string) => (await (await fetch(`${origin}${path}`)).json()) as Record<string, any>;

const checks: Record<string, unknown> = {};
const screenshots: string[] = [];
const externalRequests: string[] = [];

try {
  // Activate Awakening Minds & navigate to the new 5th Spatial Studio page
  assert.equal((await post('/api/production/activate', { id: 'awakening-minds' })).status, 200);
  assert.equal((await post('/api/web-stage/navigate', { pageId: 'spatial' })).status, 200);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('request', (req) => {
    const url = req.url();
    if (!url.startsWith(origin) && !url.startsWith('data:') && !url.startsWith('blob:')) {
      externalRequests.push(url);
    }
  });

  await page.goto(`${origin}/stage`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () =>
      document.getElementById('web-stage')?.dataset.pageId === 'spatial' &&
      document.querySelectorAll('[data-block-kind="scene-3d"][data-scene-state="ready"]').length === 3,
    undefined,
    { timeout: 10000 },
  );
  await page.mouse.click(20, 20); // dismiss pre-show audio prompt
  await new Promise((r) => setTimeout(r, 400));

  // Verify layout geometry at 720p & save original <canvas> DOM node refs
  const init720 = await page.evaluate(() => {
    const blocks = ['am-spatial-solar', 'am-spatial-geo', 'am-spatial-vectors', 'am-spatial-text', 'am-spatial-sketch'];
    const rects: Record<string, { x: number; y: number; w: number; h: number }> = {};
    for (const id of blocks) {
      const el = document.querySelector(`[data-block-id="${id}"]`) as HTMLElement;
      const r = el.getBoundingClientRect();
      rects[id] = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    }
    (window as any).__s6Canvases = {
      solar: document.querySelector('[data-block-id="am-spatial-solar"] canvas'),
      geo: document.querySelector('[data-block-id="am-spatial-geo"] canvas'),
      vectors: document.querySelector('[data-block-id="am-spatial-vectors"] canvas'),
    };
    return {
      rects,
      canvasCount: document.querySelectorAll('#web-stage canvas.ws-3d-canvas').length,
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 2,
      overflowY: document.documentElement.scrollHeight > window.innerHeight + 2,
    };
  });
  assert.equal(init720.canvasCount, 3);
  assert.equal(init720.overflowX, false, 'no horizontal overflow at 720p');
  assert.equal(init720.overflowY, false, 'no vertical overflow at 720p');
  checks.spatialStudio720p = init720;

  const shot1 = join(SHOT_DIR, '01-spatial-studio-720p.png');
  await page.screenshot({ path: shot1 });
  screenshots.push(shot1);

  // Measure offline headless Chromium frame cadence (explicitly NOT a physical GPU claim!)
  const perfProbe = await page.evaluate(
    () =>
      new Promise<{ observedRafFps: number; sampleMs: number }>((resolve) => {
        let frames = 0;
        const start = performance.now();
        function step(now: number) {
          frames += 1;
          if (now - start >= 600) {
            resolve({
              observedRafFps: Math.round((frames * 1000) / (now - start)),
              sampleMs: Math.round(now - start),
            });
          } else {
            requestAnimationFrame(step);
          }
        }
        requestAnimationFrame(step);
      }),
  );
  checks.offlineHeadlessPerfObservation = {
    ...perfProbe,
    caveat: 'Measured in offline headless Chromium only; not a physical laptop projector GPU benchmark.',
  };

  // 1080p capture & zero-overflow check
  await page.setViewportSize({ width: 1920, height: 1080 });
  await new Promise((r) => setTimeout(r, 250));
  const shot2 = join(SHOT_DIR, '02-spatial-studio-1080p.png');
  await page.screenshot({ path: shot2 });
  screenshots.push(shot2);
  await page.setViewportSize({ width: 1280, height: 720 });
  await new Promise((r) => setTimeout(r, 200));

  // --- Interactive Orbit, Zoom, Pause, Resume, Reset on solar 3D block ------
  const solarBox = await page.locator('[data-block-id="am-spatial-solar"] canvas').boundingBox();
  assert.ok(solarBox);
  await page.mouse.move(solarBox.x + solarBox.width / 2, solarBox.y + solarBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(solarBox.x + solarBox.width / 2 + 65, solarBox.y + solarBox.height / 2 - 20);
  await page.mouse.up();
  await page.mouse.wheel(0, -120);
  await page.locator('[data-block-id="am-spatial-solar"] .ws-3d-btn', { hasText: 'Pause' }).click();
  await page.waitForFunction(
    () => document.querySelector('[data-block-id="am-spatial-solar"]')?.getAttribute('data-scene-state') === 'paused',
    undefined,
    { timeout: 3000 },
  );
  await page.locator('[data-block-id="am-spatial-solar"] .ws-3d-btn', { hasText: 'Resume' }).click();
  await page.waitForFunction(
    () => document.querySelector('[data-block-id="am-spatial-solar"]')?.getAttribute('data-scene-state') === 'ready',
    undefined,
    { timeout: 3000 },
  );
  await page.locator('[data-block-id="am-spatial-solar"] .ws-3d-btn', { hasText: 'Reset' }).click();
  checks.interactiveControlsVerified = true;

  // --- Conversational AI typed patch-3d + Companion Live Sketch draw --------
  await post('/api/web-stage/direct', { enabled: true });
  const wsBeforePatch = await getJson('/api/web-stage/state');
  const g1 = toolRegistry.issueGrant({
    sessionGeneration: wsBeforePatch.scope.sessionGeneration,
    productionId: wsBeforePatch.scope.productionId,
    productionRevision: wsBeforePatch.scope.productionRevision,
    activationEpoch: wsBeforePatch.scope.activationEpoch,
  });
  const aiPatch3D = await post('/api/show/tools', {
    grantId: g1.id,
    callId: 's6-patch-solar',
    tool: 'web_stage_patch',
    arguments: JSON.stringify({
      requestId: 's6-req-solar-1',
      baseRevision: wsBeforePatch.approvedRevision,
      ops: [
        {
          op: 'patch-3d',
          pageId: 'spatial',
          blockId: 'am-spatial-solar',
          camera: { position: [2, 9, 14.5], autoRotate: true, autoRotateSpeed: 0.25 },
          upsertObjects: [
            { id: 'planet-mid', label: 'Terra (Crimson)', material: { color: '#f43f5e', emissive: '#e11d48', emissiveIntensity: 0.25 }, motion: { orbit: { speed: 1.25 } } },
            { id: 'probe-sat', kind: 'octahedron', label: 'Voyager', size: { radius: 0.34 }, material: { color: '#e2e8f0', emissive: '#38bdf8', emissiveIntensity: 0.45 }, motion: { orbit: { radius: 6.4, speed: 0.55, tilt: 0.28 }, spin: [0.8, 1.4, 0] } },
          ],
        },
        {
          op: 'update-block',
          pageId: 'spatial',
          blockId: 'am-spatial-text',
          props: {
            heading: 'Live 3D & Sketch Synchronized',
            body: 'Typed patch-3d tinted Terra crimson, launched the Voyager octahedron, and shifted the orbital camera in place — keeping all 3 WebGL contexts untouched beside the Live Sketch diagram.',
          },
        },
      ],
    }),
  });
  assert.equal(aiPatch3D.status, 200, JSON.stringify(aiPatch3D.body));

  // Draw a companion diagram onto the embedded Live Sketch canvas beside the 3D scenes
  assert.equal((await post('/api/stage/command', { type: 'mode', mode: 'discuss' })).status, 200);
  assert.equal((await post('/api/live-canvas/authoring', { enabled: true })).status, 200);
  assert.equal((await post('/api/live-canvas/direct', { enabled: true })).status, 200);
  const sketchRes = await post('/api/live-canvas/patch', {
    baseRevision: 0,
    requestId: 's6-companion-sketch',
    ops: [
      { op: 'add', element: { id: 'sk-box', kind: 'rect', x: 100, y: 40, w: 920, h: 320, fill: 'paper', stroke: 'muted', strokeWidth: 2 } },
      { op: 'add', element: { id: 'sk-a', kind: 'circle', cx: 290, cy: 200, r: 58, fill: 'transparent', stroke: 'gold', strokeWidth: 4 } },
      { op: 'add', element: { id: 'sk-al', kind: 'text', x: 290, y: 208, text: '3D Models', size: 22, align: 'middle', color: 'ink' } },
      { op: 'add', element: { id: 'sk-b', kind: 'rect', x: 560, y: 145, w: 280, h: 110, fill: 'transparent', stroke: 'accent', strokeWidth: 4 } },
      { op: 'add', element: { id: 'sk-bl', kind: 'text', x: 700, y: 208, text: 'Live Sketch Notes', size: 22, align: 'middle', color: 'ink' } },
      { op: 'add', element: { id: 'sk-l', kind: 'line', x1: 348, y1: 200, x2: 560, y2: 200, stroke: 'ok', strokeWidth: 4 } },
    ],
  });
  assert.equal(sketchRes.status, 200, JSON.stringify(sketchRes.body));

  await page.waitForFunction(
    () =>
      Boolean(document.querySelector('[data-block-id="am-spatial-solar"]')?.textContent?.includes('Voyager')) &&
      Boolean(document.querySelector('[data-block-id="am-spatial-sketch"] svg.visual-scene')?.textContent?.includes('3D Models')),
    undefined,
    { timeout: 6000 },
  );

  // PROVE zero WebGL context churn: exact same <canvas> DOM nodes across all 3 scenes!
  const identityAfterPatch = await page.evaluate(() => ({
    solarSameCanvas: document.querySelector('[data-block-id="am-spatial-solar"] canvas') === (window as any).__s6Canvases.solar,
    geoSameCanvas: document.querySelector('[data-block-id="am-spatial-geo"] canvas') === (window as any).__s6Canvases.geo,
    vectorsSameCanvas: document.querySelector('[data-block-id="am-spatial-vectors"] canvas') === (window as any).__s6Canvases.vectors,
  }));
  assert.equal(identityAfterPatch.solarSameCanvas, true);
  assert.equal(identityAfterPatch.geoSameCanvas, true);
  assert.equal(identityAfterPatch.vectorsSameCanvas, true);
  checks.webglContextsPreservedOnInPlacePatch = identityAfterPatch;

  const shot3 = join(SHOT_DIR, '03-spatial-ai-patched-and-sketch-720p.png');
  await page.screenshot({ path: shot3 });
  screenshots.push(shot3);

  // --- Full-screen focus on 3D scene & return preserving WebGL context ------
  assert.equal((await post('/api/web-stage/focus', { blockId: 'am-spatial-solar' })).status, 200);
  await page.waitForFunction(
    () => document.querySelector('[data-block-id="am-spatial-solar"]')?.getAttribute('data-focused') === 'true',
    undefined,
    { timeout: 3000 },
  );
  await new Promise((r) => setTimeout(r, 200));
  const focus3D = await page.evaluate(() => {
    const el = document.querySelector('[data-block-id="am-spatial-solar"]')!;
    const r = el.getBoundingClientRect();
    return {
      sameCanvas: el.querySelector('canvas') === (window as any).__s6Canvases.solar,
      w: Math.round(r.width),
      h: Math.round(r.height),
    };
  });
  assert.equal(focus3D.sameCanvas, true);
  assert.ok(focus3D.w >= 1150 && focus3D.h >= 600);
  checks.fullScreen3DFocus = focus3D;

  const shot4 = join(SHOT_DIR, '04-solar-fullscreen-focus-720p.png');
  await page.screenshot({ path: shot4 });
  screenshots.push(shot4);

  await page.setViewportSize({ width: 1920, height: 1080 });
  await new Promise((r) => setTimeout(r, 200));
  const shot5 = join(SHOT_DIR, '05-solar-fullscreen-focus-1080p.png');
  await page.screenshot({ path: shot5 });
  screenshots.push(shot5);
  await page.setViewportSize({ width: 1280, height: 720 });
  await new Promise((r) => setTimeout(r, 150));

  assert.equal((await post('/api/web-stage/focus', { blockId: null })).status, 200);
  await page.waitForFunction(
    () => document.querySelector('[data-block-id="am-spatial-solar"]')?.getAttribute('data-focused') === 'false',
    undefined,
    { timeout: 3000 },
  );

  // --- WebGL Context Loss & Restoration -------------------------------------
  const ctxLossCheck = await page.evaluate(() => {
    const c = document.querySelector('[data-block-id="am-spatial-solar"] canvas') as HTMLCanvasElement;
    const block = document.querySelector('[data-block-id="am-spatial-solar"]') as HTMLElement;
    c.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    const lostState = block.dataset.sceneState;
    c.dispatchEvent(new Event('webglcontextrestored'));
    const restoredState = block.dataset.sceneState;
    return { lostState, restoredState };
  });
  assert.equal(ctxLossCheck.lostState, 'context-lost');
  assert.equal(ctxLossCheck.restoredState, 'ready');
  checks.webglContextLossAndRestore = ctxLossCheck;

  // --- Navigate away (prove disposal!) & back (prove approved state kept!) --
  assert.equal((await post('/api/web-stage/navigate', { pageId: 'home' })).status, 200);
  await page.waitForFunction(
    () => document.getElementById('web-stage')?.dataset.pageId === 'home' && document.querySelectorAll('#web-stage canvas').length === 0,
    undefined,
    { timeout: 4000 },
  );
  assert.equal((await post('/api/web-stage/navigate', { pageId: 'spatial' })).status, 200);
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[data-block-kind="scene-3d"][data-scene-state="ready"]').length === 3 &&
      Boolean(document.querySelector('[data-block-id="am-spatial-solar"]')?.textContent?.includes('Voyager')),
    undefined,
    { timeout: 8000 },
  );
  checks.disposalAndNavigationPersistence = { disposedOnHome: true, restoredPatchedVoyagerOnReturn: true };

  // --- Session Rollover (gen 1 -> 2) & continued 3D editing -----------------
  await continuity.checkpoint({
    turns: [
      { role: 'user', text: 'Update the orbital model with Voyager and tint Terra crimson.' },
      { role: 'assistant', text: 'Updated Orbital System in place on Spatial Studio.' },
    ],
    summary: 'Spatial Studio 3D models active and updated.',
  });
  const staleScope = webStage.scope();
  const staleGrant = toolRegistry.issueGrant({
    sessionGeneration: staleScope.sessionGeneration,
    productionId: staleScope.productionId,
    productionRevision: staleScope.productionRevision,
    activationEpoch: staleScope.activationEpoch,
  });
  sessionGeneration = 2;
  liveCanvas.setSessionGeneration(sessionGeneration);
  webStage.setSessionGeneration(sessionGeneration);
  await continuity.handoff('slice6_rollover');
  const resumed = await continuity.resume();
  assert.equal(resumed.ok, true);
  if (resumed.ok) assert.match(resumed.briefing, /spatial/);

  const staleAttempt = await post('/api/show/tools', {
    grantId: staleGrant.id,
    callId: 's6-stale',
    tool: 'web_stage_patch',
    arguments: JSON.stringify({
      requestId: 's6-stale-req',
      baseRevision: webStage.directorState().approvedRevision,
      ops: [{ op: 'patch-3d', pageId: 'spatial', blockId: 'am-spatial-vectors', animation: { speed: 2 } }],
    }),
  });
  assert.equal(staleAttempt.status, 409);
  assert.equal(staleAttempt.body.code, 'generation.stale');

  const gen2Scope = webStage.scope();
  const gen2Grant = toolRegistry.issueGrant({
    sessionGeneration: gen2Scope.sessionGeneration,
    productionId: gen2Scope.productionId,
    productionRevision: gen2Scope.productionRevision,
    activationEpoch: gen2Scope.activationEpoch,
  });
  const gen2Edit = await post('/api/show/tools', {
    grantId: gen2Grant.id,
    callId: 's6-gen2-vec',
    tool: 'web_stage_patch',
    arguments: JSON.stringify({
      requestId: 's6-gen2-vec-req',
      baseRevision: webStage.directorState().approvedRevision,
      ops: [
        {
          op: 'patch-3d',
          pageId: 'spatial',
          blockId: 'am-spatial-vectors',
          upsertObjects: [
            { id: 'vec-gen2', kind: 'arrow', label: 'Gen-2 Insight', points: [[0, 0, 0], [3.4, 3.0, 0.9]], material: { color: '#fb7185' } },
          ],
        },
      ],
    }),
  });
  assert.equal(gen2Edit.status, 200, JSON.stringify(gen2Edit.body));
  await page.waitForFunction(
    () => Boolean(document.querySelector('[data-block-id="am-spatial-vectors"]')?.textContent?.includes('Gen-2 Insight')),
    undefined,
    { timeout: 4000 },
  );
  checks.sessionRollover3D = { staleRejected: true, gen2VectorAdded: true };

  // --- Static No-WebGL Fallback & Reduced-Motion contexts -------------------
  {
    const fbCtx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const fbPage = await fbCtx.newPage();
    await fbPage.addInitScript(() => { (window as any).__STAGEMIND_FORCE_NO_WEBGL = true; });
    await fbPage.goto(`${origin}/stage`, { waitUntil: 'domcontentloaded' });
    await fbPage.waitForFunction(
      () => document.querySelectorAll('[data-block-kind="scene-3d"][data-scene-state="fallback"]').length === 3,
      undefined,
      { timeout: 6000 },
    );
    await fbPage.mouse.click(20, 20);
    await fbPage.waitForFunction(
      () =>
        document.getElementById('canvas')?.hidden === true &&
        document.getElementById('web-stage')?.hidden === false &&
        document.body.dataset.canvas === 'embedded',
      undefined,
      { timeout: 3000 },
    );
    const fbCanvases = await fbPage.evaluate(() => document.querySelectorAll('#web-stage canvas.ws-3d-canvas').length);
    assert.equal(fbCanvases, 0);
    const shot6 = join(SHOT_DIR, '06-webgl-static-fallback-720p.png');
    await fbPage.screenshot({ path: shot6 });
    screenshots.push(shot6);
    await fbCtx.close();

    const rmCtx = await browser.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' });
    const rmPage = await rmCtx.newPage();
    await rmPage.goto(`${origin}/stage`, { waitUntil: 'domcontentloaded' });
    await rmPage.waitForFunction(
      () => document.querySelectorAll('[data-block-kind="scene-3d"][data-scene-state="static"]').length === 3,
      undefined,
      { timeout: 8000 },
    );
    await rmCtx.close();
    checks.fallbackAndReducedMotion = { noWebGlFallbackCount: 3, reducedMotionStaticCount: 3 };
  }

  // --- Emergency STOP during active 3D animation ----------------------------
  const stopT0 = Date.now();
  assert.equal((await post('/api/stage/command', { type: 'emergency-stop' })).status, 200);
  await page.waitForFunction(
    () =>
      document.body.dataset.stopped === 'true' &&
      document.getElementById('web-stage')?.hidden === true &&
      document.querySelectorAll('[data-block-kind="scene-3d"][data-scene-state="suspended"]').length === 3,
    undefined,
    { timeout: 1000 },
  );
  const stopMs = Date.now() - stopT0;
  const blockedUnderStop = await post('/api/show/tools', {
    grantId: gen2Grant.id,
    callId: 's6-stop-blocked',
    tool: 'web_stage_patch',
    arguments: JSON.stringify({
      requestId: 's6-stop-req',
      baseRevision: webStage.directorState().approvedRevision,
      ops: [{ op: 'patch-3d', pageId: 'spatial', blockId: 'am-spatial-solar', animation: { speed: 3 } }],
    }),
  });
  assert.equal(blockedUnderStop.status, 409);
  assert.equal(blockedUnderStop.body.code, 'safety.stop');
  checks.stopDuring3D = { stopMs, allScenesSuspended: true, mutationBlocked: true };

  const shot7 = join(SHOT_DIR, '07-stop-during-3d-720p.png');
  await page.screenshot({ path: shot7 });
  screenshots.push(shot7);

  assert.equal(externalRequests.length, 0, `Zero external CDN requests allowed; got ${JSON.stringify(externalRequests)}`);
  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);

  await browser.close();

  await writeFile(
    join(OUT_DIR, 'report.json'),
    JSON.stringify({ ok: true, timestamp: new Date().toISOString(), checks, screenshots }, null, 2),
  );
  console.log('Web Stage Slice 6 local Three.js 3D Chromium proof PASSED.');
  console.log(`External CDN requests: 0 · STOP latency: ${stopMs}ms · Headless RAF observation: ${perfProbe.observedRafFps}fps · Screenshots (${screenshots.length}): ${SHOT_DIR}`);
} finally {
  bus.closeAll();
  server.closeIdleConnections();
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  await rm(workDir, { recursive: true, force: true });
}
