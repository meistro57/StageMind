// Offline side-by-side comparison harness for the authentic Effects Lab (mission 023).
//
// Renders the pinned original Eli Effects Lab source, the StageMind standalone
// renderer and the real StageMind audience route (/stage with the
// effects-lab-authentic production). Both standalone renderers are driven to the
// same governing field, quality, transition source/destination, transition mode
// and progress and captured from equal-sized 960x540 stage regions. The audience
// route is exercised through the production server and verifies that the eight
// Effects Lab canvases are actually composited as a stack by production CSS.
//
// Requirements (not satisfied in every execution environment):
//   PLAYWRIGHT_MODULE        — path to an installed playwright/index.mjs
//   CHROMIUM_EXECUTABLE_PATH — (optional) path to a Chromium/Chrome binary
//   STAGE_EFFECTS_SOURCE     — (optional) path to the pinned stage-effects.html
//                              (defaults to .stagemind/effects-lab/stage-effects.html)
//
// Run:
//   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs \
//   CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium \
//   node scripts/effects-lab-comparison-check.ts
//
// Evidence is written to .stagemind/effects-lab/screenshots and
// .stagemind/effects-lab/comparison-evidence.json. The harness never calls a
// provider and never touches the network beyond 127.0.0.1.

import { createServer } from 'node:http';
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { launchChromium } from './browser-check-helpers.ts';
import { settingsFromEnv } from '../server/config.ts';
import { createHandler } from '../server/http.ts';
import { createBus } from '../server/events.ts';
import { createStage, createMusicHolder, handleStageRoute } from '../server/stage-http.ts';
import { createAudioHolder } from '../server/audio-state.ts';
import { createWitnessIssuer } from '../server/witness.ts';
import { createAdmissionDesk } from '../server/audience-admission.ts';
import { createProductionRuntime } from '../server/production-runtime.ts';
import { handleProductionRoute } from '../server/production-http.ts';
import { createShowControl, createShowToolRegistry } from '../server/show-tools.ts';
import { createLiveCanvas, LIVE_VISUAL_ID, liveSketchPublishPayload } from '../server/live-visual.ts';
import { handleLiveCanvasRoute } from '../server/live-canvas-http.ts';
import { createWebStageController } from '../server/web-stage.ts';
import { handleWebStageRoute } from '../server/web-stage-http.ts';
import { createProviderService } from '../server/provider.ts';
import { handleHealthAndUpdate } from '../server/health.ts';
import { createPairing } from '../server/pairing.ts';
import { createContinuity } from '../server/continuity.ts';
import { createMemoryCheckpointStore } from '../server/checkpoint-store.ts';
import { handleContinuityRoute } from '../server/continuity-http.ts';
import { createRolloverPolicy } from '../server/rollover.ts';
import { composePlanBriefing } from '../server/presentation-plan.ts';
import { createProductionConversation } from '../server/production-conversation.ts';
import { createProductionCanvasMemory } from '../server/production-canvas-memory.ts';
import { handleProductionConversationRoute } from '../server/production-conversation-http.ts';
import { createVisualMemoryServiceFromEnv } from '../server/visual-memory.ts';
import type { Deck } from '../server/stage.ts';
import { listLivingLabTransitionStyles } from '../client/living-lab.js';

const EVIDENCE_DIR = resolve('.stagemind/effects-lab');
const SHOT_DIR = join(EVIDENCE_DIR, 'screenshots');
const SOURCE_PATH = process.env.STAGE_EFFECTS_SOURCE
  ? resolve(process.env.STAGE_EFFECTS_SOURCE)
  : join(EVIDENCE_DIR, 'stage-effects.html');

const STAGE_WIDTH = 960;
const STAGE_HEIGHT = 540;
const QUALITY = 'high';
const TRANSITION_STYLE = 'living-morph';
const TRANSITION_DURATION_MS = 1800;
const TRANSITION_STAGES = [0, 0.25, 0.5, 0.75, 1] as const;
const TRANSITION_INDEX = listLivingLabTransitionStyles().indexOf(TRANSITION_STYLE);

// The original source's `sceneFields` sequence (scene index -> governing field).
// Transitions compare adjacent entries so both renderers use identical source
// and destination worlds. Fields outside this sequence (fractal, aurora) are
// compared as steady worlds because the original scene timeline has no index
// for them.
const SCENE_FIELDS = [
  'stars', 'growth', 'orbit', 'blackhole', 'waves', 'cymatics',
  'em', 'network', 'mycelium', 'membrane', 'microbes', 'glyph',
] as const;
const FIELDS = [
  'stars', 'blackhole', 'em', 'cymatics', 'mycelium', 'membrane',
  'microbes', 'glyph', 'fractal', 'aurora',
] as const;

function destinationFor(field: string): string | null {
  const index = (SCENE_FIELDS as readonly string[]).indexOf(field);
  if (index < 0) return null;
  return SCENE_FIELDS[(index + 1) % SCENE_FIELDS.length]!;
}

function transitionFor(field: string): { source: string; destination: string } | null {
  const destination = destinationFor(field);
  return destination ? { source: field, destination } : null;
}

function integratedPageHtml(origin: string) {
  return `<!doctype html><html><head><meta charset="utf-8">
  <link rel="stylesheet" href="${origin}/living-worlds.css">
  <style>
    html,body{margin:0;background:#000}
    .stage{width:${STAGE_WIDTH}px;height:${STAGE_HEIGHT}px;position:relative;overflow:hidden;background:#080710;isolation:isolate}
    .stage .ws-block-living-scene{position:absolute;inset:0;padding:0;border:0;margin:0;display:block;background:#080710;max-height:none;min-height:0}
    .stage .ws-living-header,.stage .ws-living-caption{display:none}
    .stage .ws-living-frame{position:absolute;inset:0;width:100%;height:100%;border:0;border-radius:0;background:#080710;aspect-ratio:auto}
  </style></head><body><div class="stage" id="stage"></div>
  <script type="module">
    import { mountLivingLabBlock } from '${origin}/living-lab.js';
    const q = new URLSearchParams(location.search);
    const from = q.get('from') || 'stars';
    const to = q.get('to') || '';
    const quality = q.get('quality') || ${JSON.stringify(QUALITY)};
    const style = q.get('style') || ${JSON.stringify(TRANSITION_STYLE)};
    const durationMs = Number(q.get('durationMs') || ${TRANSITION_DURATION_MS});
    const progress = Number(q.get('progress') || 0);
    const baseParams = { world: from, density: 100, atmo: 75, speed: 1, frequency: 180, continuity: true, quality, spectrum: 'cyan', preset: 'maze' };
    const baseBlock = { id: 'cmp', kind: 'living-scene', region: 'main', props: {
      sceneId: 'lab-fields', world: from, params: baseParams,
      transition: { style, durationMs },
    }};
    const inst = mountLivingLabBlock(document, baseBlock, {});
    document.getElementById('stage').appendChild(inst.element);
    if (to && to !== from) {
      const targetParams = { ...baseParams, world: to };
      inst.update({ props: { ...baseBlock.props, world: to, params: targetParams } }, {});
      const targetSeconds = progress * durationMs / 1000;
      inst.step(0);
      if (targetSeconds > 0) {
        const steps = 60;
        const delta = targetSeconds / steps;
        for (let i = 0; i < steps; i++) inst.step(delta);
      }
    } else {
      inst.step(0);
    }
    inst.pause();
    window.__lab = inst;
    window.__labState = inst.state();
  </script></body></html>`;
}

async function postJson(origin: string, path: string, body: unknown) {
  const res = await fetch(`${origin}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

async function startStageMindServer(productionSource: string) {
  const tempDir = await mkdtemp(join(tmpdir(), 'stagemind-effects-lab-'));
  await cp(productionSource, join(tempDir, 'effects-lab-authentic'), { recursive: true });
  const defaultDeck: Deck = {
    slides: [{ title: 'StageMind Classic', body: 'Default fallback deck.' }],
  };
  const settings = settingsFromEnv({ PORT: '3000', HOST: '127.0.0.1', WEB_STAGE_ENABLED: '1' });
  const bus = createBus();
  let webStageRef: ReturnType<typeof createWebStageController> | undefined;
  let liveCanvasRef: ReturnType<typeof createLiveCanvas> | undefined;
  const stage = createStage({
    settings,
    bus,
    deck: defaultDeck,
    onChange: (state) => {
      webStageRef?.syncFromStage({ sceneId: state.sceneId, stopped: state.stopped, mode: state.mode });
      liveCanvasRef?.syncSafety({ stopped: state.stopped, mode: state.mode });
    },
  });
  let activationEpoch = 0;
  const liveCanvas = createLiveCanvas({
    initialScope: { productionId: 'default', productionRevision: 0, activationEpoch: 0, sessionGeneration: 0 },
    onPublish: (document, revision, _scope, info) => {
      if (document && stage.state().canvas?.documentId !== LIVE_VISUAL_ID) {
        stage.apply({ type: 'canvas', command: { type: 'set-document', documentId: LIVE_VISUAL_ID, steps: 1 } }, { privileged: true });
      }
      bus.publish({ type: 'visual-update', payload: liveSketchPublishPayload(document, revision, info, stage.state().revision) });
    },
  });
  const webStage = createWebStageController({
    enabled: true,
    initialScope: { productionId: 'default', productionRevision: 0, activationEpoch: 0, sessionGeneration: 0 },
    onPublish: (payload) => bus.publish({ type: 'web-stage', payload }),
  });
  webStageRef = webStage;
  liveCanvasRef = liveCanvas;

  let runtimeRef: ReturnType<typeof createProductionRuntime> | null = null;
  const runtime = createProductionRuntime({
    directory: tempDir,
    stage,
    bus,
    defaultDeck,
    onActivate: (summary) => {
      activationEpoch += 1;
      const activeProd = runtimeRef?.active() ?? null;
      webStage.loadProduction({
        scope: {
          productionId: summary?.id ?? 'default',
          productionRevision: summary?.revision ?? 0,
          activationEpoch,
          sessionGeneration: 0,
        },
        document: activeProd?.webStage ?? null,
        declaredMedia: activeProd?.media ?? [],
        activeSceneId: stage.state().sceneId,
      });
    },
  });
  runtimeRef = runtime;
  const showControl = createShowControl(false);
  const toolRegistry = createShowToolRegistry();
  const safety = () => {
    const s = stage.state();
    return { stopped: s.stopped, muted: s.muted, mode: s.mode };
  };
  const pairing = createPairing();
  const visualMemory = createVisualMemoryServiceFromEnv({ enabled: false, dir: join(tempDir, 'visual-memory') });
  const productionConversation = createProductionConversation({
    apiKey: '',
    registry: toolRegistry,
    showControl,
    bus,
    liveSafety: safety,
    resolveContext: () => {
      const active = runtime.active();
      return {
        deps: {
          deck: stage.deck(),
          state: stage.state(),
          enabled: showControl.enabled(),
          visuals: active?.visuals ?? [],
          liveCanvas,
          liveSafety: safety(),
          apply: (command: Parameters<typeof stage.apply>[0]) => stage.apply(command, { privileged: true }),
        },
        scope: liveCanvas.scope(),
        safety: safety(),
      };
    },
    beforeConnect: () => {
      liveCanvas.syncSafety(safety());
    },
  });
  const productionCanvasMemory = createProductionCanvasMemory({
    liveCanvas,
    visualMemory,
    safety,
    conversationReferences: () => productionConversation.state().live.messages.slice(-4).map((entry) => ({
      excerpt: entry.content.slice(0, 200),
      role: entry.role,
      timestamp: entry.timestamp,
    })),
  });
  const continuity = createContinuity({
    store: createMemoryCheckpointStore(),
    mode: 'private',
    production: { id: 'effects-lab-authentic#1', title: 'Effects Lab' },
    budgetChars: 1200,
    liveCanvas: () => liveCanvas.briefing(),
    plan: () => composePlanBriefing(stage.deck(), stage.state(), { deckTitle: 'Effects Lab' }),
  });
  const rollover = createRolloverPolicy({ sessionDeadlineMs: 120_000, productionId: 'effects-lab-authentic', contextMode: 'private' });
  const rolloverContext = () => {
    const state = stage.state();
    return { stopped: state.stopped, muted: state.muted, mode: state.mode, productionId: 'effects-lab-authentic', contextMode: 'private' as const };
  };
  const updateRoot = join(tempDir, 'update-root');
  await mkdir(updateRoot, { recursive: true });
  let updateArmed = false;
  const provider = createProviderService({
    settings,
    replaceKey: (key) => {
      settings.apiKey = key;
    },
    activity: () => ({ activeSessions: 0, rolloverArmed: false }),
    probe: async () => ({
      family: 'authenticated' as const,
      status: 200,
      code: null,
      requestId: 'req-fixture',
      retryAfterSeconds: null,
      checkedAt: Date.now(),
      latencyMs: 7,
      model: 'gpt-live-1.1',
      metadataAuthenticated: true,
      credentialAccepted: true,
      modelVisible: true,
      liveReadiness: 'unverified' as const,
      message: 'Fixture probe; no network used.',
    }),
  });
  const music = createMusicHolder(bus);
  const audio = createAudioHolder(bus);
  const witness = createWitnessIssuer();
  const admission = createAdmissionDesk();

  const stageMindHandler = createHandler({
    settings,
    provider,
    createSession: async () => {
      throw new Error('no provider calls in comparison harness');
    },
    hangupSession: async () => {},
    stage: async (req, res) => {
      const ws = await handleWebStageRoute(req, res, { webStage, runtime, stage, settings, safety });
      if (ws.handled) return ws;
      const conversation = await handleProductionConversationRoute(req, res, {
        conversation: productionConversation,
        memory: productionCanvasMemory,
        liveCanvas,
        settings,
        safety,
      });
      if (conversation.handled) return conversation;
      const live = await handleLiveCanvasRoute(req, res, { liveCanvas, settings, safety });
      if (live.handled) return live;
      const prod = await handleProductionRoute(req, res, { runtime, settings, stage, showControl, liveCanvas, liveSafety: safety, toolRegistry });
      if (prod.handled) return prod;
      const cont = await handleContinuityRoute(req, res, { continuity, settings, rollover, rolloverContext });
      if (cont.handled) return cont;
      const health = await handleHealthAndUpdate(req, res, {
        settings,
        root: updateRoot,
        version: '0.10.0-effects-lab',
        runningVersion: '0.10.0-effects-lab',
        pairing,
        isDirector: () => true,
        armed: () => updateArmed,
        arm: () => { updateArmed = true; },
        disarm: () => { updateArmed = false; },
      });
      if (health.handled) return health;
      return handleStageRoute(req, res, { stage, bus, settings, music, audio, witness, admission, runtime, liveCanvas, webStage });
    },
  });

  return {
    handler: stageMindHandler,
    async close() {
      await productionConversation.shutdown();
      bus.closeAll();
      await rm(tempDir, { recursive: true, force: true });
    },
  };
}

async function captureStageRegion(page: any, path: string) {
  const box = await page.locator('#stage').boundingBox();
  if (!box) throw new Error(`#stage has no bounding box for ${path}`);
  if (Math.abs(box.width - STAGE_WIDTH) > 1 || Math.abs(box.height - STAGE_HEIGHT) > 1) {
    throw new Error(`#stage region must be ${STAGE_WIDTH}x${STAGE_HEIGHT}; got ${box.width}x${box.height}`);
  }
  await page.screenshot({
    path,
    clip: { x: Math.round(box.x), y: Math.round(box.y), width: STAGE_WIDTH, height: STAGE_HEIGHT },
  });
}

async function main() {
  const sourceExists = await stat(SOURCE_PATH).then((info) => info.isFile()).catch(() => false);
  if (!sourceExists) {
    // The original source is not vendored (the upstream repository declares no
    // licence file). Point STAGE_EFFECTS_SOURCE at a locally pinned copy.
    throw new Error(`Pinned original source not found at ${SOURCE_PATH}. Set STAGE_EFFECTS_SOURCE.`);
  }

  await mkdir(SHOT_DIR, { recursive: true });
  const originalHtml = await readFile(SOURCE_PATH);
  const livingLabJs = await readFile(resolve('client/living-lab.js'));
  const stageMind = await startStageMindServer(resolve('examples/web-stage/effects-lab-authentic'));

  let origin = '';
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/original') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': originalHtml.length });
      res.end(originalHtml);
      return;
    }
    if (url.pathname === '/integrated') {
      const html = Buffer.from(integratedPageHtml(origin), 'utf8');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': html.length });
      res.end(html);
      return;
    }
    if (url.pathname === '/living-lab.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'content-length': livingLabJs.length });
      res.end(livingLabJs);
      return;
    }
    void stageMind.handler(req, res);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  origin = `http://127.0.0.1:${port}`;

  const { browser } = await launchChromium();
  const evidence: Record<string, unknown> = {
    origin,
    stageSize: { width: STAGE_WIDTH, height: STAGE_HEIGHT },
    quality: QUALITY,
    transitionStyle: TRANSITION_STYLE,
    transitionDurationMs: TRANSITION_DURATION_MS,
    cases: [],
    screenshots: [],
    audienceRoute: {},
  };
  try {
    const context = await browser.newContext({ viewport: { width: 1400, height: 800 }, deviceScaleFactor: 1 });
    const originalPage = await context.newPage();
    const integratedPage = await context.newPage();

    const prepareOriginal = async (field: string, useTransition: boolean) => {
      const sourceIndex = (SCENE_FIELDS as readonly string[]).indexOf(field);
      const url = useTransition && sourceIndex >= 0
        ? `${origin}/original?scene=${encodeURIComponent(field)}`
        : `${origin}/original`;
      await originalPage.goto(url, { waitUntil: 'networkidle' });
      await originalPage.evaluate(({ width, height }) => {
        const stage = document.getElementById('stage');
        if (stage) {
          stage.style.setProperty('width', `${width}px`, 'important');
          stage.style.setProperty('height', `${height}px`, 'important');
          stage.style.setProperty('aspect-ratio', 'auto', 'important');
          stage.style.setProperty('min-height', '0', 'important');
        }
        const auto = document.getElementById('auto');
        if (auto) (auto as HTMLInputElement).checked = false;
      }, { width: STAGE_WIDTH, height: STAGE_HEIGHT });
      await originalPage.selectOption('#quality', QUALITY);
      await originalPage.selectOption('#spectrum', 'cyan');
      await originalPage.selectOption('#preset', 'maze');
      if (useTransition) {
        // source URL already selected the source scene; world must follow the
        // scene sequence so transition from/to worlds match the integrated side.
        await originalPage.selectOption('#world', 'auto');
        await originalPage.evaluate(({ index, durationMs }) => {
          const effect = document.getElementById('effect') as HTMLSelectElement | null;
          if (effect) {
            effect.selectedIndex = index;
            effect.dispatchEvent(new Event('change', { bubbles: true }));
          }
          const duration = document.getElementById('duration') as HTMLInputElement | null;
          if (duration) {
            duration.value = String(durationMs / 1000);
            duration.dispatchEvent(new Event('input', { bubbles: true }));
          }
        }, { index: TRANSITION_INDEX, durationMs: TRANSITION_DURATION_MS });
      } else {
        await originalPage.selectOption('#world', field);
        await originalPage.click('#pause').catch(() => {});
      }
      await originalPage.waitForTimeout(120);
    };

    for (const field of FIELDS) {
      const transition = transitionFor(field);
      const stages = transition ? [...TRANSITION_STAGES] : [null];
      if (transition) await prepareOriginal(field, true);
      else await prepareOriginal(field, false);
      const caseRecord: Record<string, unknown> = {
        field,
        world: field,
        source: transition?.source ?? field,
        destination: transition?.destination ?? field,
        transition: transition ? TRANSITION_STYLE : null,
        quality: QUALITY,
        stages: [],
      };

      for (const stage of stages) {
        if (transition && stage !== null) {
          await originalPage.evaluate((p) => {
            const scrub = document.getElementById('scrub') as HTMLInputElement | null;
            if (scrub) {
              scrub.value = String(p * 100);
              scrub.dispatchEvent(new Event('input', { bubbles: true }));
            }
          }, stage);
        }

        const query = new URLSearchParams({
          from: field,
          to: transition?.destination ?? '',
          quality: QUALITY,
          style: TRANSITION_STYLE,
          durationMs: String(TRANSITION_DURATION_MS),
          progress: String(stage ?? 0),
        });
        await integratedPage.goto(`${origin}/integrated?${query.toString()}`, { waitUntil: 'networkidle' });
        const integratedState = await integratedPage.evaluate(() => (window as unknown as { __labState: unknown }).__labState);

        const suffix = stage === null ? 'steady' : String(stage);
        const oShot = join(SHOT_DIR, `${field}-${suffix}-original.png`);
        const iShot = join(SHOT_DIR, `${field}-${suffix}-integrated.png`);
        await captureStageRegion(originalPage, oShot);
        await captureStageRegion(integratedPage, iShot);
        const shotRecord = { field, stage, original: oShot, integrated: iShot, integratedState };
        evidence.screenshots.push(shotRecord);
        (caseRecord.stages as unknown[]).push({ stage, original: oShot, integrated: iShot, integratedState });
      }
      evidence.cases.push(caseRecord);
    }

    // Exercise the real StageMind audience route (/stage) with the showcase
    // production. This proves the production styles stack the eight canvases
    // instead of relying on harness-local CSS.
    const audiencePage = await context.newPage();
    await audiencePage.setViewportSize({ width: 1280, height: 720 });
    await audiencePage.goto(`${origin}/stage`, { waitUntil: 'domcontentloaded' });
    await audiencePage.evaluate(() => document.getElementById('audio-prep')?.remove());
    const activate = await postJson(origin, '/api/production/activate', { id: 'effects-lab-authentic' });
    if (activate.status !== 200) throw new Error(`activate failed: ${activate.status}`);
    await audiencePage.waitForSelector('#web-stage[data-page-id="welcome"]:not([hidden])');
    await audiencePage.waitForSelector('#web-stage .ws-block-living-lab .ws-living-frame canvas.lab-transition');

    const audiencePages = ['welcome', 'black-hole', 'cymatics', 'electromagnetic', 'farewell'];
    const audienceEvidence: Record<string, unknown> = { pages: {}, screenshots: [] };
    for (const pageId of audiencePages) {
      const nav = await postJson(origin, '/api/web-stage/navigate', { pageId });
      if (nav.status !== 200) throw new Error(`navigate ${pageId} failed: ${nav.status}`);
      await audiencePage.waitForSelector(`#web-stage[data-page-id="${pageId}"]:not([hidden])`);
      await audiencePage.waitForTimeout(350);
      const metrics = await audiencePage.evaluate(() => {
        const block = document.querySelector('#web-stage .ws-block-living-lab') as HTMLElement | null;
        const frame = block?.querySelector('.ws-living-frame') as HTMLElement | null;
        if (!block || !frame) return null;
        const frameRect = frame.getBoundingClientRect();
        const canvases = [...frame.querySelectorAll('canvas')].map((canvas) => {
          const el = canvas as HTMLCanvasElement;
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          return {
            className: el.className,
            position: style.position,
            zIndex: style.zIndex,
            display: style.display,
            left: Math.round(rect.left - frameRect.left),
            top: Math.round(rect.top - frameRect.top),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          };
        });
        return {
          sceneId: block.dataset.sceneId,
          world: block.dataset.world,
          universe: block.dataset.universe,
          frame: { width: Math.round(frameRect.width), height: Math.round(frameRect.height) },
          canvases,
        };
      });
      if (!metrics) throw new Error(`audience route missing living-lab block on ${pageId}`);
      const stacked = metrics.canvases.length === 8
        && metrics.canvases.every((c) => c.position === 'absolute'
          && c.left === 0 && c.top === 0
          && Math.abs(c.width - metrics.frame.width) <= 1
          && Math.abs(c.height - metrics.frame.height) <= 1);
      if (!stacked) throw new Error(`audience route canvases are not stacked on ${pageId}: ${JSON.stringify(metrics)}`);
      const frameLocator = audiencePage.locator('#web-stage .ws-block-living-lab .ws-living-frame');
      const shot = join(SHOT_DIR, `audience-${pageId}.png`);
      await frameLocator.screenshot({ path: shot });
      (audienceEvidence.pages as Record<string, unknown>)[pageId] = metrics;
      (audienceEvidence.screenshots as unknown[]).push({ pageId, path: shot });
    }
    evidence.audienceRoute = audienceEvidence;

    await writeFile(join(EVIDENCE_DIR, 'comparison-evidence.json'), JSON.stringify(evidence, null, 2));
    console.log(`Comparison evidence written to ${EVIDENCE_DIR}`);
  } finally {
    await browser.close();
    await stageMind.close();
    await new Promise<void>((r) => {
      server.close(() => r());
      server.closeAllConnections?.();
    });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
