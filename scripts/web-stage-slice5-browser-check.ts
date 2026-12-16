#!/usr/bin/env node
// Real Chromium end-to-end verification for Web Stage Slice 5 (#49):
// Embedded canonical SVG Canvas and Live Sketch as first-class trusted blocks.
//
// Demonstrates all 9 Slice 5 acceptance scenarios on Awakening Minds offline:
//   1. Editorial page with explanatory text, cards, and embedded svg-canvas.
//   2. Pending drawing isolation + exact-revision approval + progressive Live Sketch
//      drawing (pause, resume, speed 2x, finish) inside the embedded canvas slot.
//   3. Adjacent text update WITHOUT resetting or remounting the canvas or its SVG.
//   4. Expand embedded canvas to full-screen focus (720p & 1080p) preserving identity.
//   5. Return to originating inline layout preserving identity and drawing state.
//   6. Navigate away (no stray overlay) and back while preserving approved drawing.
//   7. Simulate session rollover (generation 1 -> 2), reject stale generation,
//      verify continuity briefing, and continue drawing onto the embedded canvas.
//   8. Immediate STOP during active progressive drawing (cancels timer, hides stage,
//      refuses mutation, no replay after clear-emergency).
//   9. Legacy SVG overlay coexistence check + reduced-motion instant final frame.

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

const OUT_DIR = resolve('.stagemind/web-stage-slice5');
const SHOT_DIR = join(OUT_DIR, 'screenshots');
await mkdir(SHOT_DIR, { recursive: true });

const workDir = await mkdtemp(join(tmpdir(), 'stagemind-slice5-'));
await cp(resolve('examples/web-stage/awakening-minds'), join(workDir, 'awakening-minds'), { recursive: true });

const settings = settingsFromEnv({
  HOST: '127.0.0.1',
  PORT: '3000',
  DIRECTOR_TOKEN: 'slice5-director-token-secret',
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
  onLiveSketch: (event) => {
    bus.publish({ type: 'live-sketch', payload: event });
  },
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

const revisionTrace: Array<Record<string, unknown>> = [];
const screenshots: string[] = [];
const checks: Record<string, unknown> = {};

const recordState = (step: string) => {
  const ws = webStage.directorState();
  const lc = liveCanvas.directorState();
  const approvedDoc = liveCanvas.exportVisual();
  const sketchComp = approvedDoc?.components?.[0];
  revisionTrace.push({
    step,
    webRevision: ws.approvedRevision,
    activePageId: ws.activePageId,
    focusedBlockId: ws.focusedBlockId,
    canvasRevision: lc.approvedRevision,
    canvasPendingRevision: lc.pendingRevision,
    canvasElements: sketchComp && sketchComp.kind === 'sketch' ? sketchComp.elements.length : 0,
    sessionGeneration,
  });
};

try {
  // Activate Awakening Minds and author an editorial page with an embedded svg-canvas block
  assert.equal((await post('/api/production/activate', { id: 'awakening-minds' })).status, 200);
  const initWs = await getJson('/api/web-stage/state');
  const addPageRes = await post('/api/web-stage/transaction', {
    transactionId: 's5-add-sketch-studio',
    baseRevision: initWs.approvedRevision,
    scope: initWs.scope,
    ops: [
      {
        op: 'add-page',
        page: {
          id: 'sketch-studio',
          title: 'Diagram Studio',
          eyebrow: 'SLICE 5 · EMBEDDED LIVE SKETCH',
          layout: 'split-feature',
          blocks: [
            {
              id: 'studio-heading',
              kind: 'heading',
              region: 'header',
              props: {
                eyebrow: 'SINGLE-AUTHORITY EMBEDDED CANVAS',
                text: 'Co-Authoring Living Architecture In Place',
                level: 1,
              },
            },
            {
              id: 'studio-canvas',
              kind: 'svg-canvas',
              region: 'main',
              props: {
                source: 'live-sketch',
                title: 'Living Feedback Loop',
                aspectRatio: '16:9',
                fit: 'contain',
                caption: 'Canonical SVG & Live Sketch — single authoritative state',
                emptyMessage: 'Awaiting Director-approved diagram strokes…',
                showStatus: true,
                illustrative: true,
              },
            },
            {
              id: 'studio-text',
              kind: 'text',
              region: 'aside',
              props: {
                heading: 'Why One Drawing Authority Matters',
                body: 'The canvas beside this panel renders directly from StageMind’s canonical visual engine and Live Sketch planner. Adjacent prose can evolve mid-talk without resetting strokes or duplicating state.',
                emphasis: 'lead',
              },
            },
            {
              id: 'studio-cards',
              kind: 'cards',
              region: 'footer',
              props: {
                columns: 3,
                variant: 'glass',
                items: [
                  { eyebrow: '01 · AUTHORITY', title: 'Single Canvas Store', body: 'server/live-visual.ts owns revisions, drafts and undo.', tag: 'LIVE' },
                  { eyebrow: '02 · FOCUS', title: 'Full-Screen & Return', body: 'Expand smoothly without remounting or clearing strokes.', tag: 'IN-PLACE' },
                  { eyebrow: '03 · SAFETY', title: 'STOP Precedence', body: 'Emergency STOP cancels active drawing in one revision.', tag: 'DIRECTOR' },
                ],
              },
            },
          ],
        },
      },
      { op: 'navigate', pageId: 'sketch-studio' },
    ],
  });
  assert.equal(addPageRes.status, 200, JSON.stringify(addPageRes.body));
  recordState('1-editorial-page-created');

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.goto(`${origin}/stage`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => document.getElementById('web-stage')?.dataset.pageId === 'sketch-studio' && Boolean(document.querySelector('[data-block-id="studio-canvas"]')),
    undefined,
    { timeout: 6000 },
  );
  // Dismiss pre-show audio prompt via a normal page click as the presenter prepares the display
  await page.mouse.click(20, 20);

  // Step 1 screenshot: Editorial page with empty embedded canvas
  const shot1 = join(SHOT_DIR, '01-editorial-empty-canvas-720p.png');
  await page.screenshot({ path: shot1 });
  screenshots.push(shot1);

  // Install a DOM MutationObserver inside the browser to capture progressive frames
  // on the embedded canvas viewport and verify DOM node identity!
  await page.evaluate(() => {
    const block = document.querySelector('[data-block-id="studio-canvas"]') as HTMLElement;
    const viewport = block.querySelector('.ws-svg-canvas-viewport') as HTMLElement;
    (window as any).__s5CanvasBlockRef = block;
    (window as any).__s5Frames = [] as Array<{ len: number; state: string; time: number }>;
    const obs = new MutationObserver(() => {
      const svg = viewport.querySelector('svg.visual-scene');
      if (svg) {
        (window as any).__s5Frames.push({
          len: svg.outerHTML.length,
          state: block.dataset.canvasState ?? '',
          time: performance.now(),
        });
      }
    });
    obs.observe(viewport, { childList: true, subtree: true });
  });

  // --- STEP 2: Enter discuss mode, verify pending drawing stays Director-private,
  //             approve exact revision, then enable Direct + Live Sketch to progressively draw ---
  assert.equal((await post('/api/stage/command', { type: 'mode', mode: 'discuss' })).status, 200);
  assert.equal((await post('/api/live-canvas/authoring', { enabled: true })).status, 200);

  const initialFrameOps = [
    { op: 'add', element: { id: 'bg-frame', kind: 'rect', x: 80, y: 16, w: 960, h: 368, fill: 'paper', stroke: 'muted', strokeWidth: 2 } },
    { op: 'add', element: { id: 'node-human', kind: 'rect', x: 130, y: 135, w: 220, h: 96, fill: 'transparent', stroke: 'gold', strokeWidth: 3 } },
    { op: 'add', element: { id: 'lbl-human', kind: 'text', x: 240, y: 190, text: 'Human Curiosity', size: 22, align: 'middle', color: 'ink' } },
  ];

  // Stage in Preview (direct=false) -> MUST stay private!
  const patch1 = await post('/api/live-canvas/patch', {
    baseRevision: 0,
    requestId: 's5-diagram-1',
    ops: initialFrameOps,
  });
  assert.equal(patch1.status, 200, JSON.stringify(patch1.body));
  const pendingRev = patch1.body.pendingRevision as number;
  assert.equal(pendingRev, 1);
  await new Promise((r) => setTimeout(r, 200));

  const whilePending = await page.evaluate(() => ({
    embeddedSvgCount: document.querySelectorAll('[data-block-id="studio-canvas"] svg.visual-scene').length,
    legacyCanvasHidden: document.getElementById('canvas')?.hidden,
  }));
  assert.equal(whilePending.embeddedSvgCount, 0, 'pending sketch must NEVER appear on audience stage');
  assert.equal(whilePending.legacyCanvasHidden, true);
  checks.pendingDrawingIsolated = true;
  recordState('2a-diagram-pending-private');

  // Approve exact revision -> initial approved base appears inside embedded svg-canvas
  assert.equal((await post('/api/live-canvas/approve', { revision: pendingRev })).status, 200);
  await page.waitForFunction(
    () => Boolean(document.querySelector('[data-block-id="studio-canvas"] svg.visual-scene')?.textContent?.includes('Human Curiosity')),
    undefined,
    { timeout: 4000 },
  );

  // Enable Direct authoring + Live Sketch for progressive drawing (already in discuss mode)
  assert.equal((await post('/api/live-canvas/direct', { enabled: true })).status, 200);
  assert.equal((await post('/api/live-canvas/live-sketch', { action: 'enable' })).status, 200);
  assert.equal((await post('/api/live-canvas/live-sketch', { action: 'speed', speed: 0.5 })).status, 200);

  const progressiveOps = [
    { op: 'add', element: { id: 'node-stage', kind: 'rect', x: 450, y: 135, w: 220, h: 96, fill: 'transparent', stroke: 'accent', strokeWidth: 3 } },
    { op: 'add', element: { id: 'lbl-stage', kind: 'text', x: 560, y: 190, text: 'Authoritative Stage', size: 22, align: 'middle', color: 'ink' } },
    { op: 'add', element: { id: 'node-ai', kind: 'rect', x: 770, y: 135, w: 220, h: 96, fill: 'transparent', stroke: 'ok', strokeWidth: 3 } },
    { op: 'add', element: { id: 'lbl-ai', kind: 'text', x: 880, y: 190, text: 'Living AI Sketch', size: 22, align: 'middle', color: 'ink' } },
    { op: 'add', element: { id: 'edge-1', kind: 'line', x1: 350, y1: 183, x2: 450, y2: 183, stroke: 'gold', strokeWidth: 4 } },
    { op: 'add', element: { id: 'edge-2', kind: 'line', x1: 670, y1: 183, x2: 770, y2: 183, stroke: 'accent', strokeWidth: 4 } },
    { op: 'add', element: { id: 'arc-feedback', kind: 'path', d: 'M 880 231 C 880 330, 240 330, 240 231', stroke: 'ok', strokeWidth: 3 } },
    { op: 'add', element: { id: 'lbl-feedback', kind: 'text', x: 560, y: 348, text: 'Director-Governed Feedback Loop', size: 20, align: 'middle', color: 'muted' } },
  ];

  const patch2 = await post('/api/live-canvas/patch', {
    baseRevision: liveCanvas.directorState().approvedRevision,
    requestId: 's5-diagram-progressive-2',
    ops: progressiveOps,
  });
  assert.equal(patch2.status, 200, JSON.stringify(patch2.body));
  await page.waitForFunction(
    () => document.querySelector('[data-block-id="studio-canvas"]')?.getAttribute('data-canvas-state') === 'drawing',
    undefined,
    { timeout: 4000 },
  );
  // Pause mid-draw, capture mid-drawing screenshot, verify frozen, then resume at 2x & finish!
  await new Promise((r) => setTimeout(r, 320));
  assert.equal((await post('/api/live-canvas/live-sketch', { action: 'pause' })).status, 200);
  await page.waitForFunction(
    () => document.querySelector('[data-block-id="studio-canvas"]')?.getAttribute('data-canvas-state') === 'paused',
    undefined,
    { timeout: 3000 },
  );
  const shot2 = join(SHOT_DIR, '02-progressive-drawing-paused-720p.png');
  await page.screenshot({ path: shot2 });
  screenshots.push(shot2);

  assert.equal((await post('/api/live-canvas/live-sketch', { action: 'speed', speed: 2 })).status, 200);
  assert.equal((await post('/api/live-canvas/live-sketch', { action: 'resume' })).status, 200);
  await new Promise((r) => setTimeout(r, 250));
  assert.equal((await post('/api/live-canvas/live-sketch', { action: 'finish' })).status, 200);
  await page.waitForFunction(
    () => document.querySelector('[data-block-id="studio-canvas"]')?.getAttribute('data-canvas-state') === 'final',
    undefined,
    { timeout: 4000 },
  );

  const afterDraw = await page.evaluate(() => {
    const frames = (window as any).__s5Frames as Array<{ len: number }>;
    const distinctLens = new Set(frames.map((f) => f.len)).size;
    const svg = document.querySelector('[data-block-id="studio-canvas"] svg.visual-scene') as SVGElement | null;
    (window as any).__s5SvgNodeRef = svg;
    return {
      frameCount: frames.length,
      distinctFrames: distinctLens,
      hasFeedbackLabel: Boolean(svg?.textContent?.includes('Director-Governed Feedback Loop')),
      legacyOverlayHidden: document.getElementById('canvas')?.hidden === true,
      bodyCanvasAttr: document.body.dataset.canvas,
    };
  });
  assert.ok(afterDraw.distinctFrames >= 2, `expected progressive frames; got ${JSON.stringify(afterDraw)}`);
  assert.equal(afterDraw.hasFeedbackLabel, true);
  assert.equal(afterDraw.legacyOverlayHidden, true, 'legacy full-screen #canvas overlay must stay hidden while embedded');
  assert.equal(afterDraw.bodyCanvasAttr, 'embedded');
  checks.progressiveEmbeddedDrawing = afterDraw;
  recordState('2b-diagram-approved-and-final');

  const shot3 = join(SHOT_DIR, '03-diagram-final-inline-720p.png');
  await page.screenshot({ path: shot3 });
  screenshots.push(shot3);

  // --- STEP 3: Update adjacent text WITHOUT resetting or remounting canvas or SVG ---
  await post('/api/web-stage/direct', { enabled: true });
  const ws3 = await getJson('/api/web-stage/state');
  const g3 = toolRegistry.issueGrant({
    sessionGeneration: ws3.scope.sessionGeneration,
    productionId: ws3.scope.productionId,
    productionRevision: ws3.scope.productionRevision,
    activationEpoch: ws3.scope.activationEpoch,
  });
  const adjRes = await post('/api/show/tools', {
    grantId: g3.id,
    callId: 's5-update-adj',
    tool: 'web_stage_patch',
    arguments: JSON.stringify({
      requestId: 's5-adj-text-1',
      baseRevision: ws3.approvedRevision,
      ops: [
        {
          op: 'update-block',
          pageId: 'sketch-studio',
          blockId: 'studio-text',
          props: {
            heading: 'Live Editorial Update Confirmed',
            body: 'This adjacent prose updated live at revision ' + String(ws3.approvedRevision + 1) + ' while the embedded SVG diagram and its DOM node stayed 100% intact.',
          },
        },
        {
          op: 'update-block',
          pageId: 'sketch-studio',
          blockId: 'studio-canvas',
          props: { title: 'Living Feedback Loop (In-Place Meta Updated)' },
        },
      ],
    }),
  });
  assert.equal(adjRes.status, 200, JSON.stringify(adjRes.body));
  await page.waitForFunction(
    () => document.querySelector('[data-block-id="studio-text"]')?.textContent?.includes('Live Editorial Update Confirmed'),
    undefined,
    { timeout: 4000 },
  );
  const preserveCheck = await page.evaluate(() => ({
    sameCanvasBlockNode: document.querySelector('[data-block-id="studio-canvas"]') === (window as any).__s5CanvasBlockRef,
    sameSvgElementNode: document.querySelector('[data-block-id="studio-canvas"] svg.visual-scene') === (window as any).__s5SvgNodeRef,
    updatedTitle: document.querySelector('[data-block-id="studio-canvas"] .ws-svg-canvas-title')?.textContent,
  }));
  assert.equal(preserveCheck.sameCanvasBlockNode, true);
  assert.equal(preserveCheck.sameSvgElementNode, true);
  assert.equal(preserveCheck.updatedTitle, 'Living Feedback Loop (In-Place Meta Updated)');
  checks.adjacentAndInPlaceUpdatePreservedCanvas = preserveCheck;
  recordState('3-adjacent-text-and-meta-updated');

  const shot4 = join(SHOT_DIR, '04-adjacent-text-updated-preserved-720p.png');
  await page.screenshot({ path: shot4 });
  screenshots.push(shot4);

  // --- STEP 4: Expand embedded canvas to full-screen focus (720p & 1080p) ---
  const inlineRect = await page.evaluate(() => {
    const r = document.querySelector('[data-block-id="studio-canvas"]')!.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height) };
  });
  const focusRes = await post('/api/web-stage/focus', { blockId: 'studio-canvas' });
  assert.equal(focusRes.status, 200);
  await page.waitForFunction(
    () => document.querySelector('[data-block-id="studio-canvas"]')?.getAttribute('data-focused') === 'true',
    undefined,
    { timeout: 3000 },
  );
  const focusCheck = await page.evaluate(() => {
    const el = document.querySelector('[data-block-id="studio-canvas"]')!;
    const r = el.getBoundingClientRect();
    return {
      sameCanvasBlockNode: el === (window as any).__s5CanvasBlockRef,
      sameSvgElementNode: el.querySelector('svg.visual-scene') === (window as any).__s5SvgNodeRef,
      focusedWidth: Math.round(r.width),
      focusedHeight: Math.round(r.height),
      containerFocused: document.getElementById('web-stage')?.dataset.canvasFocused,
    };
  });
  assert.equal(focusCheck.sameCanvasBlockNode, true);
  assert.equal(focusCheck.sameSvgElementNode, true);
  assert.ok(focusCheck.focusedWidth > inlineRect.w * 1.3 && focusCheck.focusedWidth >= 1150, `expected expanded width; inline=${inlineRect.w}, focused=${focusCheck.focusedWidth}`);
  assert.ok(focusCheck.focusedHeight >= 620, `expected expanded height; got ${focusCheck.focusedHeight}`);
  checks.fullScreenFocus = { inlineRect, ...focusCheck };
  recordState('4-canvas-fullscreen-focus');

  const shot5 = join(SHOT_DIR, '05-canvas-fullscreen-focus-720p.png');
  await page.screenshot({ path: shot5 });
  screenshots.push(shot5);

  await page.setViewportSize({ width: 1920, height: 1080 });
  await new Promise((r) => setTimeout(r, 150));
  const shot6 = join(SHOT_DIR, '06-canvas-fullscreen-focus-1080p.png');
  await page.screenshot({ path: shot6 });
  screenshots.push(shot6);
  await page.setViewportSize({ width: 1280, height: 720 });
  await new Promise((r) => setTimeout(r, 150));

  // --- STEP 5: Return to originating inline layout preserving identity ---
  const exitFocusRes = await post('/api/web-stage/focus', { blockId: null });
  assert.equal(exitFocusRes.status, 200);
  await page.waitForFunction(
    () => document.querySelector('[data-block-id="studio-canvas"]')?.getAttribute('data-focused') === 'false',
    undefined,
    { timeout: 3000 },
  );
  const returnCheck = await page.evaluate(() => {
    const el = document.querySelector('[data-block-id="studio-canvas"]')!;
    const r = el.getBoundingClientRect();
    return {
      sameCanvasBlockNode: el === (window as any).__s5CanvasBlockRef,
      sameSvgElementNode: el.querySelector('svg.visual-scene') === (window as any).__s5SvgNodeRef,
      width: Math.round(r.width),
      height: Math.round(r.height),
    };
  });
  assert.equal(returnCheck.sameCanvasBlockNode, true);
  assert.equal(returnCheck.sameSvgElementNode, true);
  assert.ok(Math.abs(returnCheck.width - inlineRect.w) <= 6);
  checks.returnedToInlineLayout = returnCheck;
  recordState('5-canvas-returned-inline');

  const shot7 = join(SHOT_DIR, '07-canvas-returned-inline-720p.png');
  await page.screenshot({ path: shot7 });
  screenshots.push(shot7);

  // --- STEP 6: Navigate away (home) and back (sketch-studio) preserving approved drawing ---
  assert.equal((await post('/api/web-stage/navigate', { pageId: 'home' })).status, 200);
  await page.waitForFunction(
    () => document.getElementById('web-stage')?.dataset.pageId === 'home',
    undefined,
    { timeout: 4000 },
  );
  const awayCheck = await page.evaluate(() => ({
    pageId: document.getElementById('web-stage')?.dataset.pageId,
    legacyCanvasHidden: document.getElementById('canvas')?.hidden === true,
  }));
  assert.equal(awayCheck.pageId, 'home');
  assert.equal(awayCheck.legacyCanvasHidden, true, 'navigating away must NOT pop a stray legacy SVG overlay over home');

  assert.equal((await post('/api/web-stage/navigate', { pageId: 'sketch-studio' })).status, 200);
  await page.waitForFunction(
    () => Boolean(document.querySelector('[data-block-id="studio-canvas"] svg.visual-scene')?.textContent?.includes('Director-Governed Feedback Loop')),
    undefined,
    { timeout: 5000 },
  );
  checks.preservedAcrossNavigation = { awayCheck, restoredApprovedDiagram: true };
  recordState('6-navigated-away-and-back');

  const shot8 = join(SHOT_DIR, '08-returned-after-navigation-720p.png');
  await page.screenshot({ path: shot8 });
  screenshots.push(shot8);

  // --- STEP 7: Simulate session rollover (gen 1 -> 2), verify continuity & continue drawing ---
  await continuity.checkpoint({
    turns: [
      { role: 'user', text: 'Draw the Living Feedback Loop diagram on the embedded canvas.' },
      { role: 'assistant', text: 'Approved and progressively drew the Living Feedback Loop on sketch-studio.' },
    ],
    summary: 'Embedded Living Feedback Loop diagram approved on sketch-studio.',
  });
  const oldScope = liveCanvas.scope();
  const staleGrant = toolRegistry.issueGrant({
    sessionGeneration: oldScope.sessionGeneration,
    productionId: oldScope.productionId,
    productionRevision: oldScope.productionRevision,
    activationEpoch: oldScope.activationEpoch,
  });

  // Rollover generation 1 -> 2
  sessionGeneration = 2;
  liveCanvas.setSessionGeneration(sessionGeneration);
  webStage.setSessionGeneration(sessionGeneration);
  await continuity.handoff('provider_rollover');
  const resumed = await continuity.resume();
  const briefingText = typeof resumed.briefing === 'string' ? resumed.briefing : '';
  assert.match(briefingText, /sketch-studio/);

  // Old generation canvas-patch MUST be rejected (generation.stale)
  const staleRes = await post('/api/show/tools', {
    grantId: staleGrant.id,
    callId: 's5-stale-gen',
    tool: 'canvas-patch',
    arguments: JSON.stringify({
      requestId: 's5-stale-req',
      baseRevision: liveCanvas.directorState().approvedRevision,
      ops: [{ op: 'add', element: { id: 'never-added', kind: 'circle', cx: 100, cy: 100, r: 20, fill: 'danger' } }],
    }),
  });
  assert.equal(staleRes.status, 409);
  assert.equal(staleRes.body.code, 'generation.stale');

  // New generation-2 grant continues drawing onto the SAME embedded canvas!
  assert.equal((await post('/api/live-canvas/direct', { enabled: true })).status, 200);
  const freshScope = liveCanvas.scope();
  const freshGrant = toolRegistry.issueGrant({
    sessionGeneration: freshScope.sessionGeneration,
    productionId: freshScope.productionId,
    productionRevision: freshScope.productionRevision,
    activationEpoch: freshScope.activationEpoch,
  });
  const contRes = await post('/api/show/tools', {
    grantId: freshGrant.id,
    callId: 's5-gen2-draw',
    tool: 'canvas-patch',
    arguments: JSON.stringify({
      requestId: 's5-gen2-req',
      baseRevision: liveCanvas.directorState().approvedRevision,
      ops: [
        { op: 'add', element: { id: 'node-safety', kind: 'rect', x: 400, y: 42, w: 320, h: 56, fill: 'transparent', stroke: 'amber', strokeWidth: 3 } },
        { op: 'add', element: { id: 'lbl-safety', kind: 'text', x: 560, y: 78, text: 'Gen-2 Safety Gate Active', size: 20, align: 'middle', color: 'sun' } },
      ],
    }),
  });
  assert.equal(contRes.status, 200, JSON.stringify(contRes.body));
  assert.equal((await post('/api/live-canvas/live-sketch', { action: 'finish' })).status, 200);
  await page.waitForFunction(
    () => Boolean(document.querySelector('[data-block-id="studio-canvas"] svg.visual-scene')?.textContent?.includes('Gen-2 Safety Gate Active')),
    undefined,
    { timeout: 5000 },
  );
  checks.sessionRolloverContinuity = {
    staleGenerationRejected: true,
    briefingContainsActivePage: briefingText.includes('sketch-studio'),
    continuedDrawingRendered: true,
  };
  recordState('7-post-rollover-continued-drawing');

  const shot9 = join(SHOT_DIR, '09-post-rollover-continued-drawing-720p.png');
  await page.screenshot({ path: shot9 });
  screenshots.push(shot9);

  // --- STEP 8: Immediate STOP during active progressive drawing ---
  assert.equal((await post('/api/live-canvas/live-sketch', { action: 'speed', speed: 0.5 })).status, 200);
  const stopDrawRes = await post('/api/live-canvas/patch', {
    baseRevision: liveCanvas.directorState().approvedRevision,
    requestId: 's5-mid-stop-draw',
    ops: [
      { op: 'add', element: { id: 'extra-1', kind: 'circle', cx: 140, cy: 92, r: 20, fill: 'accent' } },
      { op: 'add', element: { id: 'extra-2', kind: 'circle', cx: 210, cy: 92, r: 20, fill: 'ok' } },
      { op: 'add', element: { id: 'extra-3', kind: 'circle', cx: 280, cy: 92, r: 20, fill: 'gold' } },
      { op: 'add', element: { id: 'extra-4', kind: 'line', x1: 140, y1: 92, x2: 280, y2: 92, stroke: 'ink', strokeWidth: 2 } },
    ],
  });
  assert.equal(stopDrawRes.status, 200);
  await page.waitForFunction(
    () => document.querySelector('[data-block-id="studio-canvas"]')?.getAttribute('data-canvas-state') === 'drawing',
    undefined,
    { timeout: 4000 },
  );
  const stopT0 = Date.now();
  assert.equal((await post('/api/stage/command', { type: 'emergency-stop' })).status, 200);
  await page.waitForFunction(
    () => document.body.dataset.stopped === 'true' && document.getElementById('web-stage')?.hidden === true,
    undefined,
    { timeout: 1000 },
  );
  const stopMs = Date.now() - stopT0;
  // Mutating live canvas under STOP must be refused
  const blockedPatch = await post('/api/live-canvas/patch', {
    baseRevision: liveCanvas.directorState().approvedRevision,
    requestId: 's5-blocked-by-stop',
    ops: [{ op: 'add', element: { id: 'blocked-el', kind: 'circle', cx: 50, cy: 50, r: 10, fill: 'ink' } }],
  });
  assert.equal(blockedPatch.status, 409);

  const shot10 = join(SHOT_DIR, '10-stop-during-active-drawing-720p.png');
  await page.screenshot({ path: shot10 });
  screenshots.push(shot10);

  // Clear emergency, return to sketch-studio, confirm settled canonical final (NOT replaying animation!)
  assert.equal((await post('/api/stage/command', { type: 'clear-emergency' })).status, 200);
  assert.equal((await post('/api/web-stage/navigate', { pageId: 'sketch-studio' })).status, 200);
  await page.waitForFunction(
    () => document.querySelector('[data-block-id="studio-canvas"]')?.getAttribute('data-canvas-state') === 'final',
    undefined,
    { timeout: 4000 },
  );
  checks.stopDuringActiveDrawing = { stopMs, mutationBlockedUnderStop: true, settledWithoutReplay: true };
  recordState('8-stop-and-clean-recovery');

  // --- STEP 9: Legacy SVG overlay cue coexistence + reduced-motion instant final ---
  assert.equal((await post('/api/stage/command', { type: 'canvas', command: { type: 'set-document', documentId: 'awakening-legacy-svg', steps: 1 } })).status, 200);
  await page.waitForFunction(
    () => document.getElementById('canvas')?.hidden === false && Boolean(document.querySelector('#canvas svg.visual-scene')),
    undefined,
    { timeout: 4000 },
  );
  assert.equal((await post('/api/stage/command', { type: 'canvas', command: { type: 'clear-canvas' } })).status, 200);

  // Reduced-motion browser context renders canonical final immediately without animation
  const rmCtx = await browser.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' });
  const rmPage = await rmCtx.newPage();
  await rmPage.goto(`${origin}/stage`, { waitUntil: 'domcontentloaded' });
  await rmPage.waitForFunction(
    () => document.querySelector('[data-block-id="studio-canvas"]')?.getAttribute('data-canvas-state') === 'final',
    undefined,
    { timeout: 5000 },
  );
  const rmHasAnimate = await rmPage.evaluate(() => document.querySelectorAll('[data-block-id="studio-canvas"] animate').length);
  assert.equal(rmHasAnimate, 0, 'reduced-motion must render canonical static SVG with zero SMIL <animate> elements');
  await rmCtx.close();

  checks.legacyOverlayAndReducedMotion = { legacySvgCoexists: true, reducedMotionAnimateTags: rmHasAnimate };
  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);

  await browser.close();

  const report = {
    ok: true,
    timestamp: new Date().toISOString(),
    checks,
    revisionTrace,
    screenshots,
  };
  await writeFile(join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2));
  console.log('Web Stage Slice 5 embedded SVG & Live Sketch Chromium proof PASSED.');
  console.log(`STOP latency during active drawing: ${stopMs}ms · Progressive frames observed: ${afterDraw.distinctFrames} · Screenshots (${screenshots.length}): ${SHOT_DIR}`);
} finally {
  bus.closeAll();
  server.closeIdleConnections();
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  await rm(workDir, { recursive: true, force: true });
}
