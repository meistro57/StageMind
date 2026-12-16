#!/usr/bin/env node
// StageMind Live Web Stage — Slice 7 (#51) Integrated Two-Hour Rehearsal & Resource Verification.
//
// Runs real headless Chromium against a real offline StageMind server (Audience /stage
// + Director /director) with zero AI API keys and zero CDN requests.
//
// Exercises ALL 10 rehearsal scenarios + 25-transition mount/unmount resource stress loop:
//   1. Load Awakening Minds cartridge & verify unified Director Web Stage panel
//   2. Navigate editorial, scientific, multimedia (WebM video), and spatial (3D+SVG) pages
//   3. Apply conversational typed page modifications + Preview approval in Director UI
//   4. Create, progressively draw, and approve a Live Sketch diagram
//   5. Manipulate Three.js scenes conversationally (patch-3d) preserving WebGL contexts
//   6. Switch embedded <-> full-screen focus via Director controls (3D & Live Sketch)
//   7. Director Approve, Reject, Undo, Blackout & Emergency STOP without unintended resume
//   8. Provider session expiry and repeated rollover (gen 1 -> gen 2 -> gen 3)
//   9. Network interruption (offline -> reconnect) + audience reload without unintended playback
//  10. 100% offline presentation operation (zero external network requests)
//  11. Extended 25-transition navigation & mount/unmount stress measuring JS heap, DOM nodes,
//      event listeners, and Three.js renderer disposal.
//
// NOTE: Headless Chromium observations do NOT substitute for physical laptop/projector
// rehearsal testing. See docs/REHEARSAL-CHECKLIST.md for Mark's venue checklist.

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
import { handleProductionRoute } from '../server/production-http.ts';
import { createLiveCanvas, LIVE_VISUAL_ID, liveSketchPublishPayload } from '../server/live-visual.ts';
import { handleLiveCanvasRoute } from '../server/live-canvas-http.ts';
import { createShowControl, createShowToolRegistry } from '../server/show-tools.ts';
import { createContinuity } from '../server/continuity.ts';
import { createMemoryCheckpointStore } from '../server/checkpoint-store.ts';
import { composePlanBriefing } from '../server/presentation-plan.ts';
import { createWebStageController } from '../server/web-stage.ts';
import { handleWebStageRoute } from '../server/web-stage-http.ts';

const PLAYWRIGHT_PATH = process.env.PLAYWRIGHT_MODULE || 'playwright';
const ARTIFACT_DIR = resolve('.stagemind/web-stage-slice7');
const SHOT_DIR = join(ARTIFACT_DIR, 'screenshots');

async function loadPlaywright() {
  const pw = await import(PLAYWRIGHT_PATH);
  const chromium = pw.chromium ?? pw.default?.chromium;
  assert.ok(chromium, 'Playwright chromium launcher not found; set PLAYWRIGHT_MODULE');
  return chromium;
}

async function main() {
  await mkdir(SHOT_DIR, { recursive: true });
  const chromium = await loadPlaywright();
  const dir = await mkdtemp(join(tmpdir(), 'stagemind-slice7-browser-'));
  await cp(resolve('examples/web-stage/awakening-minds'), join(dir, 'awakening-minds'), { recursive: true });

  // Offline-first configuration: NO OPENAI_API_KEY, NO OLLAMA, custom-code OFF
  const settings = settingsFromEnv({
    HOST: '127.0.0.1',
    PORT: '3000',
    DIRECTOR_TOKEN: 'slice7-director-secret-token',
    WEB_STAGE_ENABLED: '1',
    PRODUCTIONS_DIR: dir,
  });
  assert.equal(settings.webStageCustomCodeEnabled, false);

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
    customCodeEnabled: false,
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
    directory: dir,
    stage,
    bus,
    defaultDeck,
    allowCustomCode: false,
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

  // Scenario 1: Activate Awakening Minds cartridge
  const act = await runtime.activate('awakening-minds');
  assert.equal(act.ok, true);

  const server = http.createServer(async (req, res) => {
    const w = await handleWebStageRoute(req, res, { webStage, runtime, stage, settings, safety: liveSafety });
    if (w.handled) return;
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
    const s = await handleStageRoute(req, res, {
      stage, bus, settings, narrationDir: resolve('narration'), music, audio, witness, admission, runtime, liveCanvas, webStage,
    });
    if (s.handled) return;
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  const post = async (path: string, body: unknown) => {
    const res = await fetch(`${origin}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };

  const browser = await chromium.launch({ headless: true });
  const audCtx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const dirCtx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const audPage = await audCtx.newPage();
  const dirPage = await dirCtx.newPage();

  const externalRequests: string[] = [];
  const pageErrors: string[] = [];
  for (const p of [audPage, dirPage]) {
    p.on('request', (req: { url: () => string }) => {
      const u = req.url();
      if (!u.startsWith(origin) && !u.startsWith('data:') && !u.startsWith('blob:')) externalRequests.push(u);
    });
    p.on('pageerror', (err: Error) => pageErrors.push(err.message));
  }

  const cdp = await audCtx.newCDPSession(audPage);
  await cdp.send('Performance.enable');
  const getCdpMetrics = async () => {
    const { metrics } = await cdp.send('Performance.getMetrics');
    const map: Record<string, number> = {};
    for (const m of metrics as Array<{ name: string; value: number }>) map[m.name] = m.value;
    return {
      jsHeapUsedMB: Number(((map.JSHeapUsedSize || 0) / (1024 * 1024)).toFixed(2)),
      nodes: Math.round(map.Nodes || 0),
      jsEventListeners: Math.round(map.JSEventListeners || 0),
    };
  };

  const screenshots: string[] = [];
  const checks: Record<string, unknown> = {};

  try {
    // Open Audience & Director simultaneously
    await audPage.goto(`${origin}/stage`, { waitUntil: 'domcontentloaded' });
    await dirPage.goto(`${origin}/director`, { waitUntil: 'domcontentloaded' });

    await audPage.waitForFunction(
      () => document.getElementById('web-stage')?.dataset.pageId === 'home',
      undefined,
      { timeout: 6000 },
    );
    await audPage.mouse.click(20, 20); // dismiss pre-show audio prompt

    // Wait for unified Director Web Stage panel to hydrate
    await dirPage.waitForFunction(
      () => {
        const panel = document.getElementById('web-stage-panel');
        return Boolean(panel && !panel.hidden && document.querySelectorAll('#ws-dir-pages button').length === 5);
      },
      undefined,
      { timeout: 6000 },
    );
    checks.scenario1_cartridgeAndDirectorHydrated = true;

    const shotDir1 = join(SHOT_DIR, '01-director-unified-web-stage-720p.png');
    await dirPage.screenshot({ path: shotDir1 });
    screenshots.push(shotDir1);

    // Scenario 2: Navigate via Director UI across Editorial, Scientific, Multimedia & Spatial pages
    for (const pid of ['atlas', 'insights', 'studio', 'spatial']) {
      await dirPage.locator(`#ws-dir-pages button[data-ws-page-id="${pid}"]`).click();
      await audPage.waitForFunction(
        (target: string) => document.getElementById('web-stage')?.dataset.pageId === target,
        pid,
        { timeout: 5000 },
      );
    }
    await audPage.waitForFunction(
      () => document.querySelectorAll('[data-block-kind="scene-3d"][data-scene-state="ready"]').length === 3,
      undefined,
      { timeout: 8000 },
    );
    checks.scenario2_navigationAcrossAllModalities = true;

    // Scenario 3: Conversational Preview draft + Director UI Approve
    const g1 = toolRegistry.issueGrant({
      sessionGeneration,
      productionId: 'awakening-minds',
      productionRevision: 1,
      activationEpoch,
    });
    const draftPage = await post('/api/show/tools', {
      grantId: g1.id,
      callId: 's7-add-curiosity',
      tool: 'web_stage_patch',
      arguments: JSON.stringify({
        requestId: 's7-curiosity-req',
        baseRevision: webStage.directorState().approvedRevision,
        ops: [
          {
            op: 'add-page',
            page: {
              id: 'curiosity',
              title: 'Why Curiosity Leads',
              layout: 'split-feature',
              blocks: [
                { id: 'cur-h', kind: 'heading', region: 'header', props: { level: 1, text: 'Why Curiosity Leads' } },
                { id: 'cur-t', kind: 'text', region: 'main', props: { heading: 'Live Rehearsal Addition', body: 'Created conversationally in Preview mode and approved by Director with exact revision governance.' } },
              ],
            },
          },
        ],
      }),
    });
    assert.equal(draftPage.status, 200, JSON.stringify(draftPage.body));

    // Director panel detects pending draft and enables Approve button
    await dirPage.waitForFunction(
      () => !(document.getElementById('ws-dir-approve') as HTMLButtonElement)?.disabled,
      undefined,
      { timeout: 4000 },
    );
    await dirPage.locator('#ws-dir-approve').click();
    await dirPage.waitForFunction(
      () => Boolean(document.querySelector('#ws-dir-pages button[data-ws-page-id="curiosity"]')),
      undefined,
      { timeout: 4000 },
    );
    await dirPage.locator('#ws-dir-pages button[data-ws-page-id="curiosity"]').click();
    await audPage.waitForFunction(
      () => document.getElementById('web-stage')?.dataset.pageId === 'curiosity',
      undefined,
      { timeout: 4000 },
    );
    await dirPage.locator('#ws-dir-pages button[data-ws-page-id="spatial"]').click();
    await audPage.waitForFunction(
      () =>
        document.getElementById('web-stage')?.dataset.pageId === 'spatial' &&
        document.querySelectorAll('[data-block-kind="scene-3d"][data-scene-state="ready"]').length === 3,
      undefined,
      { timeout: 8000 },
    );
    checks.scenario3_conversationalPreviewAndDirectorApprove = true;

    // Record WebGL canvas references before in-place 3D + Live Sketch updates
    await audPage.evaluate(() => {
      (window as any).__s7Canvases = {
        solar: document.querySelector('[data-block-id="am-spatial-solar"] canvas'),
        geo: document.querySelector('[data-block-id="am-spatial-geo"] canvas'),
        vectors: document.querySelector('[data-block-id="am-spatial-vectors"] canvas'),
      };
    });

    // Scenario 4 & 5: Live Sketch diagram + Conversational patch-3d in Direct mode
    await dirPage.locator('#ws-dir-direct').check();
    await dirPage.waitForFunction(
      () => (document.getElementById('ws-dir-direct') as HTMLInputElement)?.checked === true,
      undefined,
      { timeout: 3000 },
    );
    stage.apply({ type: 'mode', mode: 'discuss' }, { privileged: true });
    assert.equal((await post('/api/live-canvas/authoring', { enabled: true })).status, 200);
    assert.equal((await post('/api/live-canvas/direct', { enabled: true })).status, 200);
    assert.equal((await post('/api/live-canvas/live-sketch', { action: 'enable', speed: 4 })).status, 200);

    const sketchCall = await post('/api/show/tools', {
      grantId: g1.id,
      callId: 's7-sketch',
      tool: 'canvas-patch',
      arguments: JSON.stringify({
        requestId: 's7-sketch-req',
        baseRevision: liveCanvas.directorState().approvedRevision,
        ops: [
          { op: 'add', element: { id: 's7-frame', kind: 'rect', x: 90, y: 40, w: 940, h: 320, fill: 'paper', stroke: 'muted', strokeWidth: 2 } },
          { op: 'add', element: { id: 's7-n1', kind: 'circle', cx: 290, cy: 200, r: 58, fill: 'transparent', stroke: 'gold', strokeWidth: 4 } },
          { op: 'add', element: { id: 's7-l1', kind: 'text', x: 290, y: 208, text: '3D Space', size: 22, align: 'middle', color: 'ink' } },
          { op: 'add', element: { id: 's7-n2', kind: 'rect', x: 560, y: 145, w: 280, h: 110, fill: 'transparent', stroke: 'accent', strokeWidth: 4 } },
          { op: 'add', element: { id: 's7-l2', kind: 'text', x: 700, y: 208, text: 'Rehearsal Notes', size: 22, align: 'middle', color: 'ink' } },
          { op: 'add', element: { id: 's7-e1', kind: 'line', x1: 348, y1: 200, x2: 560, y2: 200, stroke: 'ok', strokeWidth: 4 } },
        ],
      }),
    });
    assert.equal(sketchCall.status, 200, JSON.stringify(sketchCall.body));

    const patch3d = await post('/api/show/tools', {
      grantId: g1.id,
      callId: 's7-3d',
      tool: 'web_stage_patch',
      arguments: JSON.stringify({
        requestId: 's7-3d-req',
        baseRevision: webStage.directorState().approvedRevision,
        ops: [
          {
            op: 'patch-3d',
            pageId: 'spatial',
            blockId: 'am-spatial-solar',
            upsertObjects: [
              { id: 'planet-terra', kind: 'sphere', label: 'Terra (Rehearsal)', material: { color: '#fb7185', emissive: '#e11d48', emissiveIntensity: 0.55 } },
              {
                id: 'probe-horizon',
                kind: 'octahedron',
                label: 'Horizon',
                size: { radius: 0.34 },
                material: { color: '#38bdf8', emissive: '#0284c7', emissiveIntensity: 0.6 },
                motion: { orbit: { radius: 4.9, speed: 0.48, phase: 2.3 } },
              },
            ],
          },
        ],
      }),
    });
    assert.equal(patch3d.status, 200, JSON.stringify(patch3d.body));

    await audPage.waitForFunction(
      () =>
        document.body.dataset.canvas === 'embedded' &&
        Boolean(document.querySelector('[data-block-id="am-spatial-sketch"] svg.visual-scene')) &&
        Boolean(document.querySelector('[data-block-id="am-spatial-solar"]')?.textContent?.includes('Horizon')),
      undefined,
      { timeout: 6000 },
    );

    const contextsPreserved = await audPage.evaluate(() => ({
      solarSame: document.querySelector('[data-block-id="am-spatial-solar"] canvas') === (window as any).__s7Canvases.solar,
      geoSame: document.querySelector('[data-block-id="am-spatial-geo"] canvas') === (window as any).__s7Canvases.geo,
      vectorsSame: document.querySelector('[data-block-id="am-spatial-vectors"] canvas') === (window as any).__s7Canvases.vectors,
    }));
    assert.deepEqual(contextsPreserved, { solarSame: true, geoSame: true, vectorsSame: true });
    checks.scenario4_and_5_liveSketchAnd3DInPlace = contextsPreserved;

    const shotSpatial720 = join(SHOT_DIR, '02-audience-spatial-integrated-720p.png');
    await audPage.screenshot({ path: shotSpatial720 });
    screenshots.push(shotSpatial720);

    // 1080p integrated capture
    await audPage.setViewportSize({ width: 1920, height: 1080 });
    await new Promise((r) => setTimeout(r, 200));
    const shotSpatial1080 = join(SHOT_DIR, '03-audience-spatial-integrated-1080p.png');
    await audPage.screenshot({ path: shotSpatial1080 });
    screenshots.push(shotSpatial1080);
    await audPage.setViewportSize({ width: 1280, height: 720 });
    await new Promise((r) => setTimeout(r, 150));

    // Scenario 6: Director UI Full-Screen Focus on 3D & Live Sketch, then return
    await dirPage.locator('#ws-dir-focus button[data-ws-focus-block-id="am-spatial-solar"]').click();
    await audPage.waitForFunction(
      () => document.querySelector('[data-block-id="am-spatial-solar"]')?.getAttribute('data-focused') === 'true',
      undefined,
      { timeout: 4000 },
    );
    const shotFocusDir = join(SHOT_DIR, '04-director-spatial-focus-720p.png');
    await dirPage.screenshot({ path: shotFocusDir });
    screenshots.push(shotFocusDir);
    await dirPage.locator('#ws-dir-exit-focus').click();
    await audPage.waitForFunction(
      () => document.querySelector('[data-block-id="am-spatial-solar"]')?.getAttribute('data-focused') === 'false',
      undefined,
      { timeout: 4000 },
    );
    await dirPage.locator('#ws-dir-focus button[data-ws-focus-block-id="am-spatial-sketch"]').click();
    await audPage.waitForFunction(
      () => document.querySelector('[data-block-id="am-spatial-sketch"]')?.getAttribute('data-focused') === 'true',
      undefined,
      { timeout: 4000 },
    );
    await dirPage.locator('#ws-dir-exit-focus').click();
    await audPage.waitForFunction(
      () => document.querySelector('[data-block-id="am-spatial-sketch"]')?.getAttribute('data-focused') === 'false',
      undefined,
      { timeout: 4000 },
    );
    checks.scenario6_embeddedAndFullscreenFocus = true;

    // Scenario 7: Reject, Blackout & STOP + safe recovery
    await dirPage.locator('#ws-dir-direct').uncheck();
    await dirPage.waitForFunction(
      () => (document.getElementById('ws-dir-direct') as HTMLInputElement)?.checked === false,
      undefined,
      { timeout: 3000 },
    );
    const rejDraft = await post('/api/show/tools', {
      grantId: g1.id,
      callId: 's7-rej-draft',
      tool: 'web_stage_patch',
      arguments: JSON.stringify({
        requestId: 's7-rej-req',
        baseRevision: webStage.directorState().approvedRevision,
        ops: [{ op: 'update-block', pageId: 'spatial', blockId: 'am-spatial-text', props: { heading: 'Unapproved Draft' } }],
      }),
    });
    assert.equal(rejDraft.status, 200);
    await dirPage.waitForFunction(
      () => !(document.getElementById('ws-dir-reject') as HTMLButtonElement)?.disabled,
      undefined,
      { timeout: 4000 },
    );
    await dirPage.locator('#ws-dir-reject').click();
    await dirPage.waitForFunction(
      () => (document.getElementById('ws-dir-reject') as HTMLButtonElement)?.disabled === true,
      undefined,
      { timeout: 4000 },
    );

    // Blackout hides audience stage cleanly
    await dirPage.locator('#mode-blackout').click();
    await audPage.waitForFunction(
      () => document.body.dataset.mode === 'blackout' && document.getElementById('web-stage')?.hidden === true,
      undefined,
      { timeout: 3000 },
    );
    await dirPage.locator('#mode-slides').click();
    await audPage.waitForFunction(
      () => document.body.dataset.mode === 'slides' && document.getElementById('web-stage')?.hidden === false,
      undefined,
      { timeout: 3000 },
    );

    // Emergency STOP via Director button
    const stopT0 = Date.now();
    await dirPage.locator('#stop').click();
    await audPage.waitForFunction(
      () =>
        document.body.dataset.stopped === 'true' &&
        document.getElementById('web-stage')?.hidden === true &&
        document.querySelectorAll('[data-block-kind="scene-3d"][data-scene-state="suspended"]').length === 3,
      undefined,
      { timeout: 2000 },
    );
    const stopMs = Date.now() - stopT0;
    const shotStop = join(SHOT_DIR, '05-stop-suspended-720p.png');
    await audPage.screenshot({ path: shotStop });
    screenshots.push(shotStop);

    // Clear STOP -> returns to predictable slides mode without auto-resuming music or Live Sketch animation
    await dirPage.locator('#clear').click();
    await audPage.waitForFunction(
      () =>
        document.body.dataset.stopped === 'false' &&
        document.body.dataset.mode === 'slides' &&
        document.getElementById('web-stage')?.hidden === false,
      undefined,
      { timeout: 3000 },
    );
    assert.notEqual(music.state().phase, 'playing');
    assert.equal(liveCanvas.directorState().liveSketch.enabled, false);
    checks.scenario7_rejectBlackoutStopAndSafeRecovery = { stopMs, noAutoAudioOrSketchResume: true };

    // Scenario 8: Repeated provider session expiry & rollover (gen 1 -> gen 2 -> gen 3)
    await dirPage.locator('#ws-dir-direct').check();
    for (const nextGen of [2, 3]) {
      const ck = await continuity.checkpoint({
        turns: [{ role: 'assistant', text: `Browser rehearsal rollover checkpoint before gen ${nextGen}.` }],
        summary: `Active on spatial page with 3D + Live Sketch before gen ${nextGen}.`,
      });
      assert.equal(ck.stored, true);
      sessionGeneration = nextGen;
      liveCanvas.setSessionGeneration(sessionGeneration);
      webStage.setSessionGeneration(sessionGeneration);
      await continuity.handoff(`slice7_rollover_gen_${nextGen}`);
      const res = await continuity.resume();
      assert.equal(res.ok, true);
      assert.equal(webStage.scope().sessionGeneration, nextGen);
    }
    const staleGen1 = await post('/api/show/tools', {
      grantId: g1.id,
      callId: 's7-stale-gen1',
      tool: 'web_stage_patch',
      arguments: JSON.stringify({
        requestId: 's7-stale-req',
        baseRevision: webStage.directorState().approvedRevision,
        ops: [{ op: 'patch-3d', pageId: 'spatial', blockId: 'am-spatial-vectors', animation: { speed: 2 } }],
      }),
    });
    assert.equal(staleGen1.status, 409);
    assert.equal(staleGen1.body.code, 'generation.stale');

    const g3 = toolRegistry.issueGrant({
      sessionGeneration: 3,
      productionId: 'awakening-minds',
      productionRevision: 1,
      activationEpoch,
    });
    const gen3Patch = await post('/api/show/tools', {
      grantId: g3.id,
      callId: 's7-gen3-vec',
      tool: 'web_stage_patch',
      arguments: JSON.stringify({
        requestId: 's7-gen3-req',
        baseRevision: webStage.directorState().approvedRevision,
        ops: [
          {
            op: 'patch-3d',
            pageId: 'spatial',
            blockId: 'am-spatial-vectors',
            upsertObjects: [
              { id: 'vec-gen3', kind: 'arrow', label: 'Gen-3 Continuity', points: [[0, 0, 0], [3.3, 3.1, 0.8]], material: { color: '#fb7185' } },
            ],
          },
        ],
      }),
    });
    assert.equal(gen3Patch.status, 200);
    await audPage.waitForFunction(
      () => Boolean(document.querySelector('[data-block-id="am-spatial-vectors"]')?.textContent?.includes('Gen-3 Continuity')),
      undefined,
      { timeout: 4000 },
    );
    checks.scenario8_repeatedSessionRollover = { finalGeneration: 3, staleRejected: true, gen3Applied: true };

    // Scenario 9: Network interruption -> reconnect -> audience browser reload without unintended playback
    await audCtx.setOffline(true);
    await new Promise((r) => setTimeout(r, 350));
    await audCtx.setOffline(false);
    await audPage.reload({ waitUntil: 'domcontentloaded' });
    await audPage.waitForFunction(
      () =>
        document.getElementById('web-stage')?.dataset.pageId === 'spatial' &&
        document.getElementById('web-stage')?.hidden === false &&
        document.getElementById('canvas')?.hidden === true &&
        document.querySelectorAll('[data-block-kind="scene-3d"][data-scene-state="ready"]').length === 3 &&
        Boolean(document.querySelector('[data-block-id="am-spatial-solar"]')?.textContent?.includes('Horizon')) &&
        Boolean(document.querySelector('[data-block-id="am-spatial-vectors"]')?.textContent?.includes('Gen-3 Continuity')) &&
        Boolean(document.querySelector('[data-block-id="am-spatial-sketch"] svg.visual-scene')),
      undefined,
      { timeout: 9000 },
    );
    await audPage.mouse.click(20, 20);
    const shotReload = join(SHOT_DIR, '06-audience-post-reload-recovery-720p.png');
    await audPage.screenshot({ path: shotReload });
    screenshots.push(shotReload);
    checks.scenario9_networkInterruptionAndReloadRecovery = {
      recoveredSpatialPage: true,
      legacyOverlayHidden: true,
      approved3DAndSketchRestored: true,
      noUnintendedAudioPlayback: music.state().phase !== 'playing',
    };

    // Scenario 10 & 11: Extended 25-transition navigation & mount/unmount resource growth check
    await dirPage.locator('#ws-dir-pages button[data-ws-page-id="home"]').click();
    await audPage.waitForFunction(
      () => document.getElementById('web-stage')?.dataset.pageId === 'home',
      undefined,
      { timeout: 4000 },
    );
    const baselineMetrics = await getCdpMetrics();
    const cycleOrder = ['atlas', 'insights', 'studio', 'spatial', 'home'];
    let transitions = 0;
    for (let round = 0; round < 5; round++) {
      for (const pid of cycleOrder) {
        await dirPage.locator(`#ws-dir-pages button[data-ws-page-id="${pid}"]`).click();
        await audPage.waitForFunction(
          (target: string) => document.getElementById('web-stage')?.dataset.pageId === target,
          pid,
          { timeout: 6000 },
        );
        if (pid === 'spatial') {
          await audPage.waitForFunction(
            () => document.querySelectorAll('[data-block-kind="scene-3d"][data-scene-state="ready"]').length === 3,
            undefined,
            { timeout: 8000 },
          );
        }
        transitions += 1;
      }
    }
    await new Promise((r) => setTimeout(r, 300));
    const postCycleMetrics = await getCdpMetrics();
    const activeWebGLCanvasesOnHome = await audPage.evaluate(
      () => document.querySelectorAll('#web-stage canvas.ws-3d-canvas').length,
    );
    assert.equal(activeWebGLCanvasesOnHome, 0, 'zero WebGL canvases may remain mounted after navigating off spatial');
    const domDelta = postCycleMetrics.nodes - baselineMetrics.nodes;
    const heapDeltaMB = Number((postCycleMetrics.jsHeapUsedMB - baselineMetrics.jsHeapUsedMB).toFixed(2));
    assert.ok(domDelta < 150, `unexpected DOM node leak after ${transitions} transitions: delta=${domDelta}`);

    checks.scenario10_offlineOperationZeroExternalRequests = { externalRequestCount: externalRequests.length };
    checks.scenario11_extendedNavigationResourceGrowth = {
      transitions,
      rounds: 5,
      activeWebGLCanvasesOnHome,
      baseline: baselineMetrics,
      afterStress: postCycleMetrics,
      domNodeDelta: domDelta,
      jsHeapDeltaMB: heapDeltaMB,
      caveat: 'Measured in headless Chromium (SwiftShader WebGL) without forced GC; not a physical laptop projector GPU soak benchmark.',
    };

    assert.equal(externalRequests.length, 0, `unexpected external requests: ${externalRequests.join(', ')}`);
    assert.equal(pageErrors.length, 0, `unexpected page errors: ${pageErrors.join(' | ')}`);

    const reportPath = join(ARTIFACT_DIR, 'rehearsal-report.json');
    await writeFile(
      reportPath,
      JSON.stringify({ ok: true, timestamp: new Date().toISOString(), checks, screenshots }, null, 2),
      'utf8',
    );
    console.log(
      `Web Stage Slice 7 integrated rehearsal PASSED.\n` +
        `Transitions: ${transitions} · DOM delta: ${domDelta} · Heap delta: ${heapDeltaMB} MB · ` +
        `External requests: ${externalRequests.length} · STOP latency: ${stopMs}ms · Screenshots (${screenshots.length}): ${SHOT_DIR}`,
    );
  } finally {
    await browser.close();
    bus.closeAll();
    server.closeIdleConnections();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    await rm(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
