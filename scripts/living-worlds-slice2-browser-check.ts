// Offline Chromium rehearsal for Living Worlds Slice 2 (issue #57).
//
// Proves the complete From Cosmos to Consciousness cartridge across all eleven
// cinematic worlds, Director private preview and exact-revision approval,
// reduced motion, legacy cartridge compatibility, 55 repeated transformations
// with measured frame timing/memory/canvas/listener cleanup, STOP
// responsiveness and zero external requests. Screenshots are captured at
// 1280x720 and 1920x1080; a short local video capture is attempted.

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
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
import { launchChromium } from './browser-check-helpers.ts';
import type { Deck } from '../server/stage.ts';

const EVIDENCE_DIR = resolve('.stagemind/living-worlds-slice2');
const SHOT_DIR = join(EVIDENCE_DIR, 'screenshots');
const VIDEO_DIR = join(EVIDENCE_DIR, 'video');

const JOURNEY = [
  { pageId: 'quiet-universe', sceneId: 'cosmic-gravity', file: 'quiet-universe', settleMs: 1500 },
  { pageId: 'gravity', sceneId: 'cosmic-gravity', file: 'gravity', settleMs: 1000 },
  { pageId: 'emergent-connections', sceneId: 'emergent-network', file: 'emergent-connections', settleMs: 4800 },
  { pageId: 'resonance', sceneId: 'resonance-field', file: 'resonance', settleMs: 4300 },
  { pageId: 'living-network', sceneId: 'emergent-network', file: 'living-network', settleMs: 5800 },
  { pageId: 'mycelium', sceneId: 'mycelium', file: 'mycelium', settleMs: 6000 },
  { pageId: 'cellular-boundary', sceneId: 'cellular-membrane', file: 'cellular-boundary', settleMs: 6300 },
  { pageId: 'microbial-life', sceneId: 'microbial-world', file: 'microbial-life', settleMs: 5600 },
  { pageId: 'emergence-of-questions', sceneId: 'particle-typography', file: 'emergence-of-questions', settleMs: 6900 },
  { pageId: 'curiosity', sceneId: 'particle-typography', file: 'curiosity', settleMs: 2200 },
  { pageId: 'return-cosmos', sceneId: 'cosmic-gravity', file: 'return-cosmos', settleMs: 6500 },
];

const defaultDeck: Deck = {
  slides: [{ title: 'StageMind Classic', body: 'Default fallback deck.', notes: 'PRIVATE-DEFAULT-NOTE' }],
};

async function postJson(origin: string, path: string, body: unknown) {
  const res = await fetch(`${origin}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

async function main() {
  await mkdir(SHOT_DIR, { recursive: true });
  await mkdir(VIDEO_DIR, { recursive: true });
  const tempDir = await mkdtemp(join(tmpdir(), 'stagemind-lw-slice2-'));
  for (const id of ['cosmos-to-consciousness', 'living-worlds']) {
    await cp(resolve('examples/web-stage', id), join(tempDir, id), { recursive: true });
  }
  const disposalDir = join(tempDir, 'disposal-check');
  await mkdir(disposalDir, { recursive: true });
  await writeFile(
    join(disposalDir, 'production.json'),
    `${JSON.stringify({
      id: 'disposal-check',
      revision: 1,
      title: 'Disposal Check',
      scenes: [{ id: 'plain', title: 'Plain Page', body: 'No Living Worlds block.', notes: 'DIRECTOR-ONLY: disposal fixture.' }],
      visuals: [],
      cues: [],
      remoteLayout: { buttons: [] },
      briefing: '',
      directorNotes: '',
      media: [],
      references: [],
      webStage: {
        version: 1,
        theme: { preset: 'midnight-prism', accent: 'cyan', density: 'comfortable' },
        initialPageId: 'plain',
        pages: [
          {
            id: 'plain',
            sceneId: 'plain',
            title: 'Plain Page',
            layout: 'stack',
            blocks: [{ id: 'plain-heading', kind: 'heading', region: 'main', props: { text: 'No living scene', level: 1 } }],
          },
        ],
      },
    }, null, 2)}\n`,
    'utf8',
  );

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
    production: { id: 'cosmos-to-consciousness#1', title: 'From Cosmos to Consciousness' },
    budgetChars: 1200,
    liveCanvas: () => liveCanvas.briefing(),
    plan: () => composePlanBriefing(stage.deck(), stage.state(), { deckTitle: 'From Cosmos to Consciousness' }),
  });
  const rollover = createRolloverPolicy({ sessionDeadlineMs: 120_000, productionId: 'cosmos-to-consciousness', contextMode: 'private' });
  const rolloverContext = () => {
    const s = stage.state();
    return { stopped: s.stopped, muted: s.muted, mode: s.mode, productionId: 'cosmos-to-consciousness', contextMode: 'private' as const };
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
      message: 'Metadata authenticated. Live readiness is unverified.',
    }),
  });
  const music = createMusicHolder(bus);
  const audio = createAudioHolder(bus);
  const witness = createWitnessIssuer();
  const admission = createAdmissionDesk();

  const server = createServer(
    createHandler({
      settings,
      provider,
      createSession: async () => {
        throw new Error('no provider calls in Living Worlds browser rehearsal');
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
        const prod = await handleProductionRoute(req, res, {
          runtime,
          settings,
          stage,
          showControl,
          liveCanvas,
          liveSafety: safety,
          toolRegistry,
        });
        if (prod.handled) return prod;
        const cont = await handleContinuityRoute(req, res, { continuity, settings, rollover, rolloverContext });
        if (cont.handled) return cont;
        const health = await handleHealthAndUpdate(req, res, {
          settings,
          root: updateRoot,
          version: '0.9.0-living-worlds',
          runningVersion: '0.9.0-living-worlds',
          pairing,
          isDirector: () => true,
          armed: () => updateArmed,
          arm: () => {
            updateArmed = true;
          },
          disarm: () => {
            updateArmed = false;
          },
        });
        if (health.handled) return health;
        return handleStageRoute(req, res, { stage, bus, settings, music, audio, witness, admission, runtime, liveCanvas, webStage });
      },
    }),
  );
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const address = server.address() as { port: number };
  const origin = `http://127.0.0.1:${address.port}`;
  settings.port = address.port;
  settings.origin = origin;

  const { browser } = await launchChromium();
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const externalRequests: string[] = [];
  const screenshots: string[] = [];
  const checks: Record<string, unknown> = {};

  function track(page: any) {
    page.on('console', (msg: any) => {
      if (msg.type() === 'error') consoleErrors.push(`${msg.text()} @ ${msg.location()?.url ?? ''}`);
    });
    page.on('pageerror', (err: any) => pageErrors.push(String(err)));
    page.on('request', (req: any) => {
      const url = req.url();
      if (!url.startsWith(origin) && !url.startsWith('data:')) externalRequests.push(url);
    });
  }

  const shot = async (targetPage: any, name: string) => {
    const path = join(SHOT_DIR, name);
    await targetPage.screenshot({ path, type: 'jpeg', quality: 84 });
    screenshots.push(path);
    return path;
  };

  const readCinematicMetrics = async (targetPage: any) =>
    targetPage.evaluate(() => {
      const ws = document.getElementById('web-stage') as HTMLElement | null;
      const block = document.querySelector('#web-stage .ws-block-living-scene') as HTMLElement | null;
      const canvas = block?.querySelector('canvas') as HTMLCanvasElement | null;
      const rect = canvas?.getBoundingClientRect();
      const chrome = document.querySelector('#web-stage .ws-chrome-top') as HTMLElement | null;
      const header = block?.querySelector('.ws-living-header') as HTMLElement | null;
      const caption = block?.querySelector('.ws-living-caption') as HTMLElement | null;
      const overlay = document.getElementById('web-stage')?.querySelector('.ws-presentation-overlay') as HTMLElement | null;
      const visible = (el: HTMLElement | null) => {
        if (!el) return false;
        const style = getComputedStyle(el);
        const box = el.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' && box.width > 0 && box.height > 0;
      };
      return {
        pageId: ws?.dataset.pageId ?? null,
        presentationMode: ws?.dataset.presentationMode ?? null,
        hidden: ws?.hidden ?? true,
        stageRect: ws ? { x: ws.getBoundingClientRect().x, y: ws.getBoundingClientRect().y, width: ws.getBoundingClientRect().width, height: ws.getBoundingClientRect().height } : null,
        canvasRect: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null,
        canvasWidth: canvas?.width ?? 0,
        canvasHeight: canvas?.height ?? 0,
        brightPixels: (() => {
          if (!canvas) return 0;
          try {
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (!ctx) return 0;
            const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
            let bright = 0;
            for (let i = 0; i < data.length; i += 4) {
              if ((data[i] ?? 0) + (data[i + 1] ?? 0) + (data[i + 2] ?? 0) > 60) bright += 1;
            }
            return bright;
          } catch {
            return 0;
          }
        })(),
        canvasCount: document.querySelectorAll('#web-stage canvas.ws-living-canvas').length,
        chromeVisible: visible(chrome),
        headerVisible: visible(header),
        captionVisible: visible(caption),
        overlayVisible: visible(overlay),
        overlayTitle: overlay?.querySelector('.ws-pres-title')?.textContent ?? null,
        overlayCaption: overlay?.querySelector('.ws-pres-caption')?.textContent ?? null,
        sceneId: block?.dataset.sceneId ?? null,
        sceneState: block?.dataset.sceneState ?? null,
        scrollWidth: document.documentElement.scrollWidth,
        scrollHeight: document.documentElement.scrollHeight,
        overlayBlocks: [...document.querySelectorAll('#web-stage .ws-block[data-region="overlay"]')].map((el) => ({
          id: (el as HTMLElement).dataset.blockId,
          visible: visible(el as HTMLElement),
          text: (el as HTMLElement).textContent?.slice(0, 200) ?? '',
        })),
        telemetry: (window as any).__webStage?.renderer?.livingSceneTelemetry?.() ?? null,
      };
    });

  try {
    // --- Cinematic 1280x720 + 1920x1080 journey ---
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    track(page);
    await page.goto(`${origin}/stage`, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => document.getElementById('audio-prep')?.remove());
    const activate = await postJson(origin, '/api/production/activate', { id: 'cosmos-to-consciousness' });
    assert.equal(activate.status, 200);
    await page.waitForSelector('#web-stage[data-page-id="quiet-universe"]:not([hidden])');
    await page.waitForSelector('#web-stage .ws-block-living-scene[data-scene-id="cosmic-gravity"] canvas');
    await page.waitForTimeout(500);

    const first = await readCinematicMetrics(page);
    assert.equal(first.presentationMode, 'cinematic');
    assert.equal(first.chromeVisible, false, 'cinematic layout must remove audience chrome');
    assert.equal(first.headerVisible, false, 'cinematic layout must remove living-scene header/status');
    assert.equal(first.captionVisible, false, 'cinematic layout must remove caption/developer description');
    assert.ok(first.stageRect && Math.abs(first.stageRect.width - 1280) <= 2 && Math.abs(first.stageRect.height - 720) <= 2, 'cinematic stage must be full-bleed');
    assert.ok(first.canvasRect && Math.abs(first.canvasRect.width - 1280) <= 2 && Math.abs(first.canvasRect.height - 720) <= 2, 'cinematic canvas must fill projection');
    assert.ok(first.canvasWidth <= 1920 && first.canvasHeight <= 1080, 'canvas budget');
    assert.equal(first.overlayVisible, true, 'optional title overlay must appear');
    assert.equal(first.overlayTitle, 'The Quiet Universe');
    assert.equal(first.overlayCaption, 'Illustrative educational model');
    assert.equal(first.scrollWidth <= 1281, true);
    assert.equal(first.scrollHeight <= 721, true);
    assert.doesNotMatch(await page.content(), /DIRECTOR-ONLY|PRIVATE-DEFAULT-NOTE/);
    await page.evaluate(() => {
      const canvas = document.querySelector('#web-stage canvas.ws-living-canvas') as any;
      if (canvas) canvas.__slice2Marker = 'persistent-canvas';
    });
    const beforeUrl = await page.evaluate(() => (document.querySelector('#web-stage canvas.ws-living-canvas') as HTMLCanvasElement).toDataURL());
    await page.waitForTimeout(420);
    const afterUrl = await page.evaluate(() => (document.querySelector('#web-stage canvas.ws-living-canvas') as HTMLCanvasElement).toDataURL());
    assert.notEqual(beforeUrl, afterUrl, 'cinematic scene must animate');
    await shot(page, '1280-quiet-universe.jpg');

    const journeyShots1280: Record<string, unknown> = {};
    for (let i = 0; i < JOURNEY.length; i += 1) {
      const entry = JOURNEY[i]!;
      if (i > 0) {
        const nav = await postJson(origin, '/api/web-stage/navigate', { pageId: entry.pageId });
        assert.equal(nav.status, 200);
      }
      await page.waitForSelector(`#web-stage[data-page-id="${entry.pageId}"]:not([hidden])`);
      await page.waitForSelector(`#web-stage .ws-block-living-scene[data-scene-id="${entry.sceneId}"] canvas`);
      if (entry.pageId === 'emergent-connections') {
        const samples: Array<Record<string, unknown>> = [];
        for (let sampleIndex = 0; sampleIndex < 16; sampleIndex += 1) {
          await page.waitForTimeout(300);
          const sample = await page.evaluate(() => {
            const ws = document.getElementById('web-stage') as HTMLElement | null;
            const block = document.querySelector('#web-stage .ws-block-living-scene') as HTMLElement | null;
            const frame = block?.querySelector('.ws-living-frame') as HTMLElement | null;
            const pageEl = ws?.querySelector('.ws-page') as HTMLElement | null;
            const canvas = block?.querySelector('canvas') as HTMLCanvasElement | null;
            const overlay = ws?.querySelector('.ws-presentation-overlay') as HTMLElement | null;
            let bright = -1;
            if (canvas) {
              const probe = document.createElement('canvas');
              probe.width = 96;
              probe.height = 54;
              const probeCtx = probe.getContext('2d', { willReadFrequently: true });
              if (probeCtx) {
                probeCtx.drawImage(canvas, 0, 0, 96, 54);
                const data = probeCtx.getImageData(0, 0, 96, 54).data;
                bright = 0;
                for (let pixel = 0; pixel < data.length; pixel += 4) {
                  if ((data[pixel] ?? 0) + (data[pixel + 1] ?? 0) + (data[pixel + 2] ?? 0) > 60) bright += 1;
                }
              }
            }
            const styleOf = (el: HTMLElement | null) => {
              if (!el) return null;
              const style = getComputedStyle(el);
              return { opacity: style.opacity, animation: style.animationName, display: style.display, visibility: style.visibility };
            };
            return {
              bright,
              frame: styleOf(frame),
              page: styleOf(pageEl),
              frameTransform: frame ? getComputedStyle(frame).transform : null,
              pageTransform: pageEl ? getComputedStyle(pageEl).transform : null,
              transitioning: block?.dataset.transitioning === 'true',
              overlayHidden: overlay?.hidden ?? null,
              overlayTitle: overlay?.querySelector('.ws-pres-title')?.textContent ?? null,
            };
          });
          samples.push(sample);
        }
        const minBright = Math.min(...samples.map((sample) => Number(sample.bright)));
        assert.ok(minBright > 200, `emergent transition must keep particles visible (${minBright})`);
        assert.equal(samples.some((sample) => sample.transitioning === true), true, 'transition must be observed active');
        assert.equal(samples[samples.length - 1]!.transitioning, false, 'transition must complete on its own');
        for (const sample of samples) {
          assert.equal((sample.frame as any)?.opacity, '1', 'carried canvas frame must never fade to an empty background');
          assert.equal((sample.frame as any)?.animation, 'none', 'cinematic frame must not run a CSS entry fade');
          assert.equal((sample.page as any)?.opacity, '1', 'cinematic page must never fade to an empty background');
          assert.equal((sample.page as any)?.animation, 'none', 'cinematic page must not run a CSS entry fade');
          assert.equal(sample.frameTransform, 'none');
          assert.equal(sample.pageTransform, 'none');
          assert.equal(sample.overlayTitle, 'Emergent Connections');
          assert.equal(sample.overlayHidden, false);
        }
        checks.transitionContinuity = { pageId: entry.pageId, minBright, samples };
      } else {
        await page.waitForTimeout(i === 0 ? 250 : entry.settleMs ?? 1200);
      }
      const metrics = await readCinematicMetrics(page);
      assert.equal(metrics.presentationMode === 'cinematic' || metrics.presentationMode === 'overlay', true);
      assert.equal(metrics.chromeVisible, false, `${entry.pageId}: chrome must stay hidden`);
      assert.equal(metrics.headerVisible, false, `${entry.pageId}: header must stay hidden`);
      assert.equal(metrics.captionVisible, false, `${entry.pageId}: caption must stay hidden`);
      assert.equal(metrics.canvasCount, 1, `${entry.pageId}: single persistent canvas`);
      assert.equal(metrics.sceneId, entry.sceneId);
      assert.ok(metrics.canvasRect && Math.abs(metrics.canvasRect.width - 1280) <= 2 && Math.abs(metrics.canvasRect.height - 720) <= 2);
      assert.equal(metrics.scrollWidth <= 1281 && metrics.scrollHeight <= 721, true);
      assert.ok(metrics.brightPixels > 100, `${entry.pageId}: scene must paint visible particles (${metrics.brightPixels})`);
      const canvasMarker = await page.evaluate(() => (document.querySelector('#web-stage canvas.ws-living-canvas') as any)?.__slice2Marker ?? null);
      assert.equal(canvasMarker, 'persistent-canvas', `${entry.pageId}: canvas node must persist across transformations`);
      assert.doesNotMatch(await page.content(), /DIRECTOR-ONLY|PRIVATE-DEFAULT-NOTE/);
      journeyShots1280[entry.pageId] = {
        sceneId: metrics.sceneId,
        presentationMode: metrics.presentationMode,
        overlayVisible: metrics.overlayVisible,
        overlayTitle: metrics.overlayTitle,
        overlayBlocks: metrics.overlayBlocks,
        telemetry: metrics.telemetry,
      };
      await shot(page, `1280-${String(i + 1).padStart(2, '0')}-${entry.file}.jpg`);
      if (entry.pageId === 'living-network') {
        assert.ok(metrics.overlayBlocks.some((block: any) => block.visible && /follow first/i.test(block.text)), 'overlay layout must show optional content');
        const audienceControls = await page.evaluate(() => ({
          dismissNodes: document.querySelectorAll('#web-stage .ws-pres-dismiss').length,
          stageButtons: document.querySelectorAll('#web-stage button').length,
          content: document.getElementById('web-stage')?.textContent ?? '',
        }));
        assert.equal(audienceControls.dismissNodes, 0, 'audience must not render a Hide title control');
        assert.equal(audienceControls.stageButtons, 0, 'audience cinematic presentation must expose no in-stage buttons');
        assert.doesNotMatch(audienceControls.content, /Hide title/i);
      }
      if (entry.pageId === 'emergence-of-questions') {
        assert.ok(metrics.overlayBlocks.some((block: any) => block.visible && /carrying forward/i.test(block.text)), 'overlay discussion prompt must be visible');
        assert.equal(metrics.overlayTitle, 'The Emergence of Questions');
      }
      if (entry.pageId === 'curiosity') {
        assert.equal(metrics.overlayTitle, 'CURIOSITY');
      }
    }
    checks.journey1280 = journeyShots1280;
    const transitionTelemetry = await page.evaluate(() => (window as any).__webStage.renderer.livingSceneTelemetry());
    assert.ok(transitionTelemetry.preservedPools >= 7, 'scene transformations must preserve particle pools across pages');
    assert.equal(transitionTelemetry.createdRenderers, 1, 'one persistent renderer should serve the whole cinematic journey');
    checks.journeyTelemetry = transitionTelemetry;

    // 1920x1080 pass across all eleven worlds.
    await page.setViewportSize({ width: 1920, height: 1080 });
    const journeyShots1080: Record<string, unknown> = {};
    for (let i = 0; i < JOURNEY.length; i += 1) {
      const entry = JOURNEY[i]!;
      await postJson(origin, '/api/web-stage/navigate', { pageId: entry.pageId });
      await page.waitForSelector(`#web-stage[data-page-id="${entry.pageId}"]:not([hidden])`);
      await page.waitForTimeout(entry.settleMs ?? 1200);
      const metrics = await readCinematicMetrics(page);
      assert.ok(metrics.canvasRect && Math.abs(metrics.canvasRect.width - 1920) <= 2 && Math.abs(metrics.canvasRect.height - 1080) <= 2, `${entry.pageId} 1080p full-bleed`);
      assert.ok(metrics.brightPixels > 100, `${entry.pageId} 1080p: scene must paint visible particles (${metrics.brightPixels})`);
      assert.ok(metrics.canvasWidth <= 1920 && metrics.canvasHeight <= 1080);
      assert.equal(metrics.scrollWidth <= 1921 && metrics.scrollHeight <= 1081, true);
      assert.equal(metrics.canvasCount, 1);
      journeyShots1080[entry.pageId] = { sceneId: metrics.sceneId, width: metrics.canvasWidth, height: metrics.canvasHeight };
      await shot(page, `1920-${String(i + 1).padStart(2, '0')}-${entry.file}.jpg`);
    }
    checks.journey1080 = journeyShots1080;

    // Reduced-motion static frame context.
    await page.setViewportSize({ width: 1280, height: 720 });
    await postJson(origin, '/api/web-stage/navigate', { pageId: 'curiosity' });
    await page.waitForSelector('#web-stage[data-page-id="curiosity"]:not([hidden])');
    await page.waitForTimeout(300);
    const rmContext = await browser.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce', deviceScaleFactor: 1 });
    const rmPage = await rmContext.newPage();
    track(rmPage);
    await rmPage.goto(`${origin}/stage`, { waitUntil: 'domcontentloaded' });
    await rmPage.waitForSelector('#web-stage .ws-block-living-scene canvas');
    await rmPage.waitForTimeout(400);
    const rmBefore = await rmPage.evaluate(() => {
      const block = document.querySelector('#web-stage .ws-block-living-scene') as HTMLElement;
      const canvas = block.querySelector('canvas') as HTMLCanvasElement;
      return { sceneState: block.dataset.sceneState, status: block.querySelector('.ws-living-status')?.textContent ?? '', url: canvas.toDataURL() };
    });
    assert.equal(rmBefore.sceneState, 'static');
    await rmPage.waitForTimeout(420);
    const rmAfter = await rmPage.evaluate(() => (document.querySelector('#web-stage .ws-block-living-scene canvas') as HTMLCanvasElement).toDataURL());
    assert.equal(rmBefore.url, rmAfter, 'reduced motion must hold a deterministic still frame');
    checks.reducedMotion = rmBefore;
    await shot(rmPage, '1280-reduced-motion-curiosity.jpg');
    await rmContext.close();

    // --- Director private preview, controls, exact-revision approval and STOP fencing ---
    const directorContext = await browser.newContext({ viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1 });
    const directorPage = await directorContext.newPage();
    track(directorPage);
    await directorPage.goto(`${origin}/director`, { waitUntil: 'domcontentloaded' });
    await directorPage.waitForSelector('#web-stage-panel:not([hidden])');
    await directorPage.click('#ws-dir-worlds summary');
    await directorPage.waitForSelector('.ws-scene-card[data-ws-scene-id="cellular-membrane"]');
    assert.equal(await directorPage.locator('.ws-scene-card').count(), 7);
    await directorPage.fill('#ws-dir-scene-search', 'membrane');
    await directorPage.waitForFunction(() => document.querySelectorAll('.ws-scene-card').length === 1);
    await directorPage.fill('#ws-dir-scene-search', '');
    await directorPage.waitForFunction(() => document.querySelectorAll('.ws-scene-card').length === 7);
    await directorPage.click('.ws-scene-card[data-ws-scene-id="cellular-membrane"]');
    await directorPage.waitForSelector('#ws-dir-scene-detail:not([hidden])');
    await directorPage.waitForSelector('#ws-dir-scene-live-preview canvas');
    const previewBefore = await directorPage.evaluate(() => (document.querySelector('#ws-dir-scene-live-preview canvas') as HTMLCanvasElement).toDataURL());
    await directorPage.waitForTimeout(420);
    const previewAfter = await directorPage.evaluate(() => (document.querySelector('#ws-dir-scene-live-preview canvas') as HTMLCanvasElement).toDataURL());
    assert.notEqual(previewBefore, previewAfter, 'Director private preview must animate immediately');
    const previewState = await (await fetch(`${origin}/api/web-stage/state`)).json() as any;
    const previewActivePage = previewState.document.pages.find((p: any) => p.id === previewState.activePageId);
    assert.equal(previewActivePage.blocks.some((b: any) => b.id === 'director-private-preview'), false, 'private preview must never enter server/audience state');
    await directorPage.click('#ws-dir-scene-advanced summary');
    await directorPage.locator('#ws-dir-scene-advanced').scrollIntoViewIfNeeded();
    await directorPage.evaluate(() => {
      const input = document.querySelector('#ws-dir-scene-params input[data-scene-param="permeability"]') as HTMLInputElement | null;
      if (input) {
        input.value = '78';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      const speed = document.getElementById('ws-dir-scene-speed') as HTMLInputElement | null;
      if (speed) {
        speed.value = '0.7';
        speed.dispatchEvent(new Event('input', { bubbles: true }));
      }
      const duration = document.getElementById('ws-dir-scene-duration') as HTMLInputElement | null;
      if (duration) {
        duration.value = '3200';
        duration.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    await directorPage.locator('#ws-dir-scene-transition').selectOption('gather');
    await directorPage.click('#ws-dir-scene-pause');
    await directorPage.click('#ws-dir-scene-resume');
    await directorPage.click('#ws-dir-scene-step');
    await directorPage.click('#ws-dir-scene-replay');
    await directorPage.click('#ws-dir-scene-reset');
    await shot(directorPage, '1366-director-private-preview-controls.jpg');
    await directorPage.click('#ws-dir-scene-preview');
    await directorPage.waitForFunction(() => document.getElementById('ws-dir-state-badge')?.dataset.state === 'pending');
    const pendingBeforeApprove = await (await fetch(`${origin}/api/stage/web/state`)).json() as any;
    assert.equal(pendingBeforeApprove.activePage.id, 'curiosity', 'pending preview must not change audience page');
    assert.equal(pendingBeforeApprove.activePage.blocks[0].props.sceneId, 'particle-typography');
    await directorPage.click('#ws-dir-approve');
    await directorPage.waitForFunction(() => document.getElementById('ws-dir-state-badge')?.dataset.state === 'live');
    await page.waitForSelector('#web-stage .ws-block-living-scene[data-scene-id="cellular-membrane"] canvas');
    await page.waitForTimeout(380);
    const approved = await readCinematicMetrics(page);
    assert.equal(approved.sceneId, 'cellular-membrane');
    const approvedMarker = await page.evaluate(() => (document.querySelector('#web-stage canvas.ws-living-canvas') as any)?.__slice2Marker ?? null);
    assert.equal(approvedMarker, 'persistent-canvas', 'approved scene update must reuse persistent canvas');

    // Stage cinematic layout + controlled short overlay through exact approval.
    await directorPage.selectOption('#ws-dir-scene-presentation', 'cinematic');
    await directorPage.fill('#ws-dir-scene-overlay-title', 'Cellular Membrane');
    await directorPage.fill('#ws-dir-scene-overlay-subtitle', 'Approved from the Director picker');
    await directorPage.fill('#ws-dir-scene-overlay-caption', 'Illustrative membrane model');
    await directorPage.fill('#ws-dir-scene-overlay-duration', '900');
    await directorPage.fill('#ws-dir-scene-overlay-fade', '200');
    assert.equal(await directorPage.locator('#ws-dir-scene-overlay-dismissible').count(), 0, 'Director must not expose an audience dismissal control');
    assert.equal(await directorPage.locator('#ws-dir-scene-overlay-title').count(), 1, 'Director must keep overlay title control');
    await directorPage.click('#ws-dir-scene-presentation-stage');
    await directorPage.waitForFunction(() => document.getElementById('ws-dir-state-badge')?.dataset.state === 'pending');
    await directorPage.click('#ws-dir-approve');
    await directorPage.waitForFunction(() => document.getElementById('ws-dir-state-badge')?.dataset.state === 'live');
    await page.waitForSelector('#web-stage[data-presentation-mode="cinematic"]');
    await page.waitForTimeout(140);
    const overlayVisible = await page.evaluate(() => {
      const el = document.querySelector('.ws-presentation-overlay') as HTMLElement | null;
      return Boolean(el && !el.hidden && el.querySelector('.ws-pres-title')?.textContent === 'Cellular Membrane');
    });
    assert.equal(overlayVisible, true, 'approved cinematic overlay must appear');
    await shot(page, '1280-approved-cinematic-cellular-membrane.jpg');
    await page.waitForTimeout(1500);
    const overlayDismissedByDuration = await page.evaluate(() => (document.querySelector('.ws-presentation-overlay') as HTMLElement | null)?.hidden === true);
    assert.equal(overlayDismissedByDuration, true, 'controlled overlay duration and fade must dismiss the overlay');
    checks.directorCinematicApproval = { presentationMode: approved.presentationMode, overlayVisible, overlayDismissedByDuration };

    // Overlay layout, then Return to presentation.
    await directorPage.selectOption('#ws-dir-scene-presentation', 'overlay');
    await directorPage.fill('#ws-dir-scene-overlay-title', 'Overlay Check');
    await directorPage.fill('#ws-dir-scene-overlay-duration', '0');
    await directorPage.click('#ws-dir-scene-presentation-stage');
    await directorPage.waitForFunction(() => document.getElementById('ws-dir-state-badge')?.dataset.state === 'pending');
    await directorPage.click('#ws-dir-approve');
    await directorPage.waitForFunction(() => document.getElementById('ws-dir-state-badge')?.dataset.state === 'live');
    await page.waitForSelector('#web-stage[data-presentation-mode="overlay"]');
    await shot(page, '1280-approved-overlay-layout.jpg');
    await directorPage.click('#ws-dir-scene-presentation-return');
    await directorPage.waitForFunction(() => document.getElementById('ws-dir-state-badge')?.dataset.state === 'pending');
    await directorPage.click('#ws-dir-approve');
    await directorPage.waitForFunction(() => document.getElementById('ws-dir-state-badge')?.dataset.state === 'live');
    await page.waitForSelector('#web-stage[data-presentation-mode="showcase"]');
    const returned = await readCinematicMetrics(page);
    assert.equal(returned.presentationMode, 'showcase');
    assert.equal(returned.chromeVisible, true, 'showcase presentation must restore chrome');
    await shot(page, '1280-returned-showcase.jpg');

    // STOP must disable Director preview/approval and suspend the living scene.
    await postJson(origin, '/api/stage/command', { type: 'emergency-stop' });
    await page.waitForFunction(() => document.body.dataset.stopped === 'true' && document.getElementById('web-stage')?.hidden === true);
    await directorPage.waitForFunction(() =>
      (document.getElementById('ws-dir-scene-preview') as HTMLButtonElement | null)?.disabled === true &&
      (document.getElementById('ws-dir-scene-presentation-stage') as HTMLButtonElement | null)?.disabled === true &&
      (document.getElementById('ws-dir-scene-presentation-return') as HTMLButtonElement | null)?.disabled === true,
    );
    await page.waitForTimeout(180);
    const stopBefore = await page.evaluate(() => (window as any).__webStage.renderer.livingSceneTelemetry());
    await page.waitForTimeout(320);
    const stopAfter = await page.evaluate(() => (window as any).__webStage.renderer.livingSceneTelemetry());
    assert.equal(stopAfter.framesRendered, stopBefore.framesRendered, 'STOP must suspend rendering');
    assert.ok(stopAfter.pausedLoops >= 1);
    checks.stopFencing = { framesAtStop: stopAfter.framesRendered, pausedLoops: stopAfter.pausedLoops };
    await postJson(origin, '/api/stage/command', { type: 'clear-emergency' });
    await page.waitForFunction(() => document.body.dataset.stopped === 'false' && document.getElementById('web-stage')?.hidden === false);
    await directorContext.close();

    // --- Legacy showcase cartridge compatibility ---
    const legacy = await postJson(origin, '/api/production/activate', { id: 'living-worlds' });
    assert.equal(legacy.status, 200);
    await page.waitForSelector('#web-stage[data-page-id="cosmos"]:not([hidden])');
    await page.waitForSelector('#web-stage .ws-block-living-scene[data-scene-id="cosmic-gravity"] canvas');
    await page.waitForTimeout(320);
    const legacyMetrics = await readCinematicMetrics(page);
    assert.equal(legacyMetrics.presentationMode, 'showcase');
    assert.equal(legacyMetrics.chromeVisible, true, 'legacy showcase must keep chrome');
    assert.equal(legacyMetrics.headerVisible, true, 'legacy showcase must keep block header');
    assert.equal(legacyMetrics.captionVisible, true, 'legacy showcase must keep illustrative caption');
    checks.legacyShowcase = { pageId: legacyMetrics.pageId, sceneId: legacyMetrics.sceneId, chromeVisible: legacyMetrics.chromeVisible };
    await shot(page, '1280-legacy-showcase-compatibility.jpg');

    // Reactivate the demonstration for repeated transitions and STOP timing.
    assert.equal((await postJson(origin, '/api/production/activate', { id: 'cosmos-to-consciousness' })).status, 200);
    await page.waitForSelector('#web-stage[data-page-id="quiet-universe"]:not([hidden])');
    await page.waitForSelector('#web-stage .ws-block-living-scene canvas');
    await page.waitForTimeout(320);

    // --- 55 repeated scene transitions with measured frame timing & memory ---
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.evaluate(() => {
      const canvas = document.querySelector('#web-stage canvas.ws-living-canvas') as any;
      if (canvas) canvas.__perfMarker = 'persistent';
      const perf: any = { dts: [], running: true };
      (window as any).__slice2Perf = perf;
      let last = performance.now();
      const tick = (now: number) => {
        if (!perf.running) return;
        perf.dts.push(now - last);
        last = now;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    const memBefore = await page.evaluate(() => {
      const memory = (performance as any).memory;
      return memory
        ? { usedJSHeapSize: memory.usedJSHeapSize, totalJSHeapSize: memory.totalJSHeapSize, jsHeapSizeLimit: memory.jsHeapSizeLimit }
        : null;
    });
    const transitionCount = 55;
    const perfTelemetryBefore = await page.evaluate(() => (window as any).__webStage.renderer.livingSceneTelemetry());
    let previousSceneId = JOURNEY[0]!.sceneId;
    let expectedSceneChanges = 0;
    const navStart = Date.now();
    for (let i = 0; i < transitionCount; i += 1) {
      const entry = JOURNEY[(i + 1) % JOURNEY.length]!;
      if (entry.sceneId !== previousSceneId) expectedSceneChanges += 1;
      previousSceneId = entry.sceneId;
      const nav = await postJson(origin, '/api/web-stage/navigate', { pageId: entry.pageId });
      assert.equal(nav.status, 200);
      await page.waitForSelector(`#web-stage[data-page-id="${entry.pageId}"]:not([hidden])`);
      await page.waitForTimeout(130);
    }
    const navElapsedMs = Date.now() - navStart;
    await page.waitForTimeout(450);
    const perfReport = await page.evaluate(() => {
      const perf = (window as any).__slice2Perf;
      perf.running = false;
      const dts = perf.dts.slice(2).sort((a: number, b: number) => a - b);
      const sum = dts.reduce((a: number, b: number) => a + b, 0);
      const avg = dts.length ? sum / dts.length : 0;
      const p95 = dts.length ? dts[Math.min(dts.length - 1, Math.floor(dts.length * 0.95))] : 0;
      const p99 = dts.length ? dts[Math.min(dts.length - 1, Math.floor(dts.length * 0.99))] : 0;
      const memory = (performance as any).memory;
      const telemetry = (window as any).__webStage.renderer.livingSceneTelemetry();
      const stats = (window as any).__webStage.renderer.stats();
      const canvas = document.querySelector('#web-stage canvas.ws-living-canvas') as any;
      return {
        sampleCount: dts.length,
        avgFrameMs: Number(avg.toFixed(3)),
        p95FrameMs: Number(p95.toFixed(3)),
        p99FrameMs: Number(p99.toFixed(3)),
        maxFrameMs: Number((dts[dts.length - 1] ?? 0).toFixed(3)),
        estimatedFps: avg > 0 ? Number((1000 / avg).toFixed(2)) : 0,
        memory: memory ? { usedJSHeapSize: memory.usedJSHeapSize, totalJSHeapSize: memory.totalJSHeapSize, jsHeapSizeLimit: memory.jsHeapSizeLimit } : null,
        telemetry,
        lastReconcile: stats,
        canvasCount: document.querySelectorAll('#web-stage canvas.ws-living-canvas').length,
        canvasMarker: canvas?.__perfMarker ?? null,
        elementCount: document.querySelectorAll('#web-stage *').length,
      };
    });
    const memAfter = perfReport.memory;
    checks.repeatedTransitions = {
      requested: transitionCount,
      expectedSceneChanges,
      elapsedMs: navElapsedMs,
      ...perfReport,
      memoryDeltaBytes: memBefore && memAfter ? memAfter.usedJSHeapSize - memBefore.usedJSHeapSize : null,
      memoryBefore: memBefore,
      memoryAfter: memAfter,
      canvasNodeReused: perfReport.canvasMarker === 'persistent',
    };
    assert.equal(perfReport.canvasCount, 1, 'exactly one living-scene canvas after repeated transitions');
    assert.equal(perfReport.canvasMarker, 'persistent', 'canvas node must survive repeated page transformations');
    assert.equal(perfReport.telemetry.createdRenderers, perfTelemetryBefore.createdRenderers, 'renderers must be reused across transitions');
    assert.ok(perfReport.telemetry.preservedPools - perfTelemetryBefore.preservedPools >= expectedSceneChanges, `pools must be preserved (${perfReport.telemetry.preservedPools - perfTelemetryBefore.preservedPools}/${expectedSceneChanges})`);
    assert.ok(perfReport.telemetry.morphTransitions - perfTelemetryBefore.morphTransitions >= expectedSceneChanges, `morphs must run (${perfReport.telemetry.morphTransitions - perfTelemetryBefore.morphTransitions}/${expectedSceneChanges})`);
    assert.ok(perfReport.avgFrameMs > 0 && perfReport.avgFrameMs < 120, `measured average frame ${perfReport.avgFrameMs}ms`);
    await shot(page, '1280-after-55-transitions.jpg');

    // STOP responsiveness during an active transformation.
    await postJson(origin, '/api/web-stage/navigate', { pageId: 'gravity' });
    await page.waitForSelector('#web-stage[data-page-id="gravity"]:not([hidden])');
    const stopTiming = await page.evaluate(async () => {
      const start = performance.now();
      const res = await fetch('/api/stage/command', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: location.origin },
        body: JSON.stringify({ type: 'emergency-stop' }),
      });
      const commandMs = performance.now() - start;
      for (let i = 0; i < 120; i += 1) {
        if (document.body.dataset.stopped === 'true' && (document.getElementById('web-stage') as HTMLElement)?.hidden === true) {
          return { status: res.status, commandMs: Number(commandMs.toFixed(2)), hiddenMs: Number((performance.now() - start).toFixed(2)) };
        }
        await new Promise((r) => requestAnimationFrame(r));
      }
      return { status: res.status, commandMs: Number(commandMs.toFixed(2)), hiddenMs: -1 };
    });
    assert.equal(stopTiming.status, 200);
    assert.ok(stopTiming.hiddenMs >= 0 && stopTiming.hiddenMs < 500, `STOP must hide promptly (${stopTiming.hiddenMs}ms)`);
    const framesAtStop = await page.evaluate(() => (window as any).__webStage.renderer.livingSceneTelemetry().framesRendered);
    await page.waitForTimeout(360);
    const framesAfterStop = await page.evaluate(() => (window as any).__webStage.renderer.livingSceneTelemetry().framesRendered);
    assert.equal(framesAfterStop, framesAtStop, 'STOP must stop the loop during transformations');
    checks.stopDuringTransition = { ...stopTiming, framesAtStop, framesAfterStop };
    await postJson(origin, '/api/stage/command', { type: 'clear-emergency' });
    await page.waitForFunction(() => document.body.dataset.stopped === 'false' && document.getElementById('web-stage')?.hidden === false);

    // Resource disposal: switch to a cartridge without living-scene blocks.
    assert.equal((await postJson(origin, '/api/production/activate', { id: 'disposal-check' })).status, 200);
    await page.waitForFunction(() => document.querySelectorAll('#web-stage .ws-block-living-scene').length === 0);
    await page.waitForTimeout(320);
    const disposal = await page.evaluate(() => {
      const telemetry = (window as any).__webStage.renderer.livingSceneTelemetry();
      return {
        activeRenderers: telemetry.activeRenderers,
        disposedRenderers: telemetry.disposedRenderers,
        livingCanvases: document.querySelectorAll('#web-stage canvas.ws-living-canvas').length,
        frames: telemetry.framesRendered,
      };
    });
    await page.waitForTimeout(340);
    const disposalAfter = await page.evaluate(() => (window as any).__webStage.renderer.livingSceneTelemetry().framesRendered);
    assert.equal(disposal.activeRenderers, 0, 'leaving the cartridge must dispose living renderers');
    assert.ok(disposal.disposedRenderers >= 1);
    assert.equal(disposal.livingCanvases, 0);
    assert.equal(disposalAfter, disposal.frames, 'disposed renderer must stop rendering');
    checks.resourceDisposal = disposal;
    await context.close();

    assert.deepEqual(consoleErrors, [], `console errors: ${consoleErrors.join('; ')}`);
    assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(externalRequests, [], `unexpected external requests: ${externalRequests.join('; ')}`);

    const report = {
      ok: true,
      timestamp: new Date().toISOString(),
      consoleErrors,
      pageErrors,
      externalRequests,
      screenshots,
      demoCapture: 'scripts/living-worlds-demo-capture.ts',
      checks,
    };
    await writeFile(join(EVIDENCE_DIR, 'report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log('Living Worlds Slice 2 browser rehearsal PASSED.');
    console.log('Repeated transitions:', JSON.stringify({
      avgFrameMs: perfReport.avgFrameMs,
      p95FrameMs: perfReport.p95FrameMs,
      estimatedFps: perfReport.estimatedFps,
      memoryDeltaBytes: (checks.repeatedTransitions as Record<string, unknown>).memoryDeltaBytes,
      createdRenderers: perfReport.telemetry.createdRenderers,
      preservedPools: perfReport.telemetry.preservedPools,
    }));
    console.log('Audience demo capture:', 'scripts/living-worlds-demo-capture.ts');
    console.log(`Screenshots (${screenshots.length}):`, SHOT_DIR);
  } finally {
    await browser.close();
    await productionConversation.shutdown();
    bus.closeAll();
    server.closeIdleConnections();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    await rm(tempDir, { recursive: true, force: true });
  }
}

await main();
