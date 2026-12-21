// Offline Chromium verification for Living Worlds trusted-scene registry (#57 / slice 1).
//
// Starts a real loopback StageMind server with WEB_STAGE_ENABLED=1 and the
// living-worlds example cartridge, then proves in headless Chromium:
//   - three trusted Canvas 2D scenes render real pixels at 1280x720 and 1920x1080
//     without overflow, overlap, private-note leakage or external requests;
//   - the same living-scene component/registry is reused across cues and the
//     two-instance "duet" page without copying implementation;
//   - animation advances in place, keyed canvas nodes survive in-place updates;
//   - Director searchable picker stages a private pending preview, exact-revision
//     approval publishes it, and the audience sees the approved scene only;
//   - prefers-reduced-motion holds a deterministic static frame;
//   - STOP hides Web Stage, pauses animation and re-enables only after clear.
//
// Run with:
//   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/living-worlds-browser-check.ts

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

const EVIDENCE_DIR = resolve('.stagemind/living-worlds');
const SHOT_DIR = join(EVIDENCE_DIR, 'screenshots');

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
  const tempDir = await mkdtemp(join(tmpdir(), 'stagemind-living-worlds-'));
  await cp(resolve('examples/web-stage/living-worlds'), join(tempDir, 'living-worlds'), { recursive: true });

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
    production: { id: 'living-worlds#1', title: 'Living Worlds' },
    budgetChars: 1200,
    liveCanvas: () => liveCanvas.briefing(),
    plan: () => composePlanBriefing(stage.deck(), stage.state(), { deckTitle: 'Living Worlds' }),
  });
  const rollover = createRolloverPolicy({ sessionDeadlineMs: 120_000, productionId: 'living-worlds', contextMode: 'private' });
  const rolloverContext = () => {
    const state = stage.state();
    return { stopped: state.stopped, muted: state.muted, mode: state.mode, productionId: 'living-worlds', contextMode: 'private' as const };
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
        throw new Error('no provider calls in browser proof');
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
          version: '0.9.0-living-worlds',
          runningVersion: '0.9.0-living-worlds',
          pairing,
          isDirector: () => true,
          armed: () => updateArmed,
          arm: () => { updateArmed = true; },
          disarm: () => { updateArmed = false; },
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

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    track(page);

    const shot = async (targetPage: any, name: string) => {
      const path = join(SHOT_DIR, name);
      await targetPage.screenshot({ path, type: 'jpeg', quality: 84 });
      screenshots.push(path);
      return path;
    };

    const assertNoPrivateLeak = async (targetPage: any, label: string) => {
      const html = await targetPage.content();
      assert.doesNotMatch(html, /DIRECTOR-ONLY|PRIVATE-DEFAULT-NOTE/, `private content leaked at ${label}`);
    };

    const sceneMetrics = async (targetPage: any) =>
      targetPage.evaluate(() => {
        const blocks = [...document.querySelectorAll('#web-stage .ws-block-living-scene')].map((block) => {
          const el = block as HTMLElement;
          const canvas = el.querySelector('canvas') as HTMLCanvasElement | null;
          const ctx = canvas?.getContext('2d', { willReadFrequently: true });
          let distinct = 0;
          let bright = 0;
          if (canvas && ctx && canvas.width > 0 && canvas.height > 0) {
            const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
            const colors = new Set<number>();
            const stride = Math.max(4, Math.floor((canvas.width * canvas.height) / 2400) * 4);
            for (let i = 0; i < data.length; i += stride) {
              const r = data[i]!;
              const g = data[i + 1]!;
              const b = data[i + 2]!;
              colors.add(((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3));
              if (r + g + b > 90) bright += 1;
            }
            distinct = colors.size;
          }
          const r = el.getBoundingClientRect();
          return {
            id: el.dataset.blockId,
            sceneId: el.dataset.sceneId,
            sceneState: el.dataset.sceneState,
            status: el.querySelector('.ws-living-status')?.textContent ?? '',
            caption: el.querySelector('.ws-living-caption')?.textContent ?? '',
            canvasWidth: canvas?.width ?? 0,
            canvasHeight: canvas?.height ?? 0,
            canvasDataUrlLength: canvas?.toDataURL().length ?? 0,
            distinct,
            bright,
            width: r.width,
            height: r.height,
            focused: el.dataset.focused ?? null,
            transition: el.dataset.transition ?? null,
          };
        });
        const ws = document.getElementById('web-stage');
        const wsRect = ws?.getBoundingClientRect() ?? { left: 0, right: 0, top: 0, bottom: 0 };
        const blockRects = [...document.querySelectorAll('#web-stage .ws-page .ws-block')].map((el) => {
          const r = el.getBoundingClientRect();
          return { id: (el as HTMLElement).dataset.blockId, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
        });
        const outOfBounds = blockRects
          .filter((r) => r.left < wsRect.left - 2 || r.right > wsRect.right + 2 || r.top < wsRect.top - 2 || r.bottom > wsRect.bottom + 2)
          .map((r) => r.id);
        const overlaps: string[] = [];
        for (let i = 0; i < blockRects.length; i += 1) {
          for (let j = i + 1; j < blockRects.length; j += 1) {
            const a = blockRects[i]!;
            const b = blockRects[j]!;
            if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2) {
              overlaps.push(`${a.id}<->${b.id}`);
            }
          }
        }
        return {
          pageId: ws?.dataset.pageId ?? null,
          hidden: ws?.hidden ?? true,
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          scrollHeight: document.documentElement.scrollHeight,
          innerHeight: window.innerHeight,
          wsClientWidth: ws?.clientWidth ?? 0,
          wsScrollWidth: ws?.scrollWidth ?? 0,
          wsClientHeight: ws?.clientHeight ?? 0,
          wsScrollHeight: ws?.scrollHeight ?? 0,
          outOfBounds,
          blocks,
          overlaps,
          telemetry: (window as any).__webStage?.renderer?.livingSceneTelemetry?.() ?? null,
        };
      });

    const assertLayout = (metrics: Awaited<ReturnType<typeof sceneMetrics>>, label: string) => {
      assert.equal(metrics.hidden, false, `${label}: #web-stage must be visible`);
      assert.ok(metrics.scrollWidth <= metrics.innerWidth + 1, `${label}: horizontal overflow`);
      assert.ok(metrics.scrollHeight <= metrics.innerHeight + 1, `${label}: vertical overflow`);
      assert.ok(metrics.wsScrollWidth <= metrics.wsClientWidth + 2, `${label}: Web Stage horizontal overflow`);
      assert.ok(metrics.wsScrollHeight <= metrics.wsClientHeight + 2, `${label}: Web Stage vertical overflow`);
      assert.deepEqual(metrics.outOfBounds, [], `${label}: blocks outside Web Stage viewport ${metrics.outOfBounds.join(', ')}`);
      assert.deepEqual(metrics.overlaps, [], `${label}: overlapping blocks ${metrics.overlaps.join(', ')}`);
      assert.ok(metrics.blocks.length >= 1, `${label}: expected at least one living-scene block`);
      for (const block of metrics.blocks) {
        assert.equal(block.sceneState, 'ready', `${label}/${block.id}: scene must be ready`);
        assert.ok(block.canvasWidth > 0 && block.canvasHeight > 0, `${label}/${block.id}: canvas must be sized`);
        assert.ok(block.canvasWidth <= 1920 && block.canvasHeight <= 1080, `${label}/${block.id}: canvas must respect pixel budget`);
        assert.ok(block.distinct >= 12, `${label}/${block.id}: canvas must paint visible variation (distinct=${block.distinct})`);
        assert.ok(block.bright >= 4, `${label}/${block.id}: canvas must paint visible particles (bright=${block.bright})`);
        assert.ok(block.width > 120 && block.height > 120, `${label}/${block.id}: live frame must have visible area`);
        assert.match(block.caption, /Illustrative|illustrative/);
      }
    };

    await page.goto(`${origin}/stage`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => (document.getElementById('title')?.textContent ?? '').length > 0);
    await page.evaluate(() => document.getElementById('audio-prep')?.remove());

    const act = await postJson(origin, '/api/production/activate', { id: 'living-worlds' });
    assert.equal(act.status, 200);
    await page.waitForSelector('#web-stage[data-page-id="cosmos"]:not([hidden])');
    await page.waitForSelector('#web-stage .ws-block-living-scene[data-scene-id="cosmic-gravity"] canvas');
    await page.waitForTimeout(450);

    const cosmos = await sceneMetrics(page);
    assertLayout(cosmos, 'cosmos-720p');
    assert.equal(cosmos.blocks[0]!.sceneId, 'cosmic-gravity');
    assert.ok((cosmos.telemetry?.activeRenderers ?? 0) >= 1, 'telemetry must report an active renderer');
    const beforeUrl = await page.evaluate(() => (document.querySelector('#web-stage .ws-block-living-scene canvas') as HTMLCanvasElement).toDataURL());
    await page.waitForTimeout(360);
    const afterUrl = await page.evaluate(() => (document.querySelector('#web-stage .ws-block-living-scene canvas') as HTMLCanvasElement).toDataURL());
    assert.notEqual(beforeUrl, afterUrl, 'living-scene animation must advance frames');
    checks.cosmos720 = cosmos;
    await assertNoPrivateLeak(page, 'cosmos-720p');
    await shot(page, '01-cosmos-1280x720.jpg');

    for (const [pageId, sceneId, fileName] of [
      ['network', 'emergent-network', '02-network-1280x720.jpg'],
      ['resonance', 'resonance-field', '03-resonance-1280x720.jpg'],
      ['duet', null, '04-duet-1280x720.jpg'],
    ] as const) {
      const nav = await postJson(origin, '/api/web-stage/navigate', { pageId });
      assert.equal(nav.status, 200);
      await page.waitForSelector(`#web-stage[data-page-id="${pageId}"]:not([hidden])`);
      await page.waitForTimeout(460);
      const metrics = await sceneMetrics(page);
      const label = `${pageId}-720p`;
      assertLayout(metrics, label);
      if (sceneId) {
        assert.ok(metrics.blocks.some((block) => block.sceneId === sceneId), `${label}: expected ${sceneId}`);
      } else {
        assert.equal(metrics.blocks.length, 2, 'duet page reuses the same component twice');
        assert.deepEqual(metrics.blocks.map((block) => block.sceneId).sort(), ['cosmic-gravity', 'emergent-network']);
        assert.ok((metrics.telemetry?.activeRenderers ?? 0) >= 2, 'duet must mount two independent renderers');
      }
      checks[`${pageId}720`] = metrics;
      await assertNoPrivateLeak(page, label);
      await shot(page, fileName);
    }

    // 1080p pass across all four cues.
    await page.setViewportSize({ width: 1920, height: 1080 });
    for (const [pageId, fileName] of [
      ['cosmos', '05-cosmos-1920x1080.jpg'],
      ['network', '06-network-1920x1080.jpg'],
      ['resonance', '07-resonance-1920x1080.jpg'],
      ['duet', '08-duet-1920x1080.jpg'],
    ] as const) {
      await postJson(origin, '/api/web-stage/navigate', { pageId });
      await page.waitForSelector(`#web-stage[data-page-id="${pageId}"]:not([hidden])`);
      await page.waitForTimeout(420);
      const metrics = await sceneMetrics(page);
      assertLayout(metrics, `${pageId}-1080p`);
      checks[`${pageId}1080`] = metrics;
      await shot(page, fileName);
    }

    // Return to Cosmos for the Director preview workflow.
    await page.setViewportSize({ width: 1280, height: 720 });
    await postJson(origin, '/api/web-stage/navigate', { pageId: 'cosmos' });
    await page.waitForSelector('#web-stage[data-page-id="cosmos"]:not([hidden])');
    await page.waitForTimeout(360);

    const directorContext = await browser.newContext({ viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1 });
    const directorPage = await directorContext.newPage();
    track(directorPage);
    await directorPage.goto(`${origin}/director`, { waitUntil: 'domcontentloaded' });
    await directorPage.waitForSelector('#web-stage-panel:not([hidden])');
    await directorPage.click('#ws-dir-worlds summary');
    await directorPage.waitForSelector('.ws-scene-card[data-ws-scene-id="cosmic-gravity"]');
    assert.equal(await directorPage.locator('.ws-scene-card').count(), 7, 'Director picker must list seven trusted scenes');
    await directorPage.fill('#ws-dir-scene-search', 'resonance');
    await directorPage.waitForFunction(() => document.querySelectorAll('.ws-scene-card').length === 1);
    assert.equal(await directorPage.getAttribute('.ws-scene-card', 'data-ws-scene-id'), 'resonance-field');
    await directorPage.fill('#ws-dir-scene-search', '');
    await directorPage.waitForFunction(() => document.querySelectorAll('.ws-scene-card').length === 7);
    await directorPage.click('.ws-scene-card[data-ws-scene-id="resonance-field"]');
    await directorPage.waitForSelector('#ws-dir-scene-detail:not([hidden])');
    await directorPage.selectOption('#ws-dir-scene-preset', 'harmonic-pulse');
    await directorPage.locator('#ws-dir-worlds').scrollIntoViewIfNeeded();
    await shot(directorPage, '09-director-picker-1366x768.jpg');

    const beforePending = await (await fetch(`${origin}/api/stage/web/state`)).json() as {
      activePageId: string;
      activePage: { blocks: Array<{ kind: string }> };
    };
    assert.equal(beforePending.activePageId, 'cosmos');
    assert.equal(beforePending.activePage.blocks.filter((block) => block.kind === 'living-scene').length, 1);

    await directorPage.click('#ws-dir-scene-preview');
    await directorPage.waitForFunction(() => document.getElementById('ws-dir-state-badge')?.dataset.state === 'pending');
    await directorPage.waitForFunction(() =>
      /Pending draft rev/.test(document.getElementById('ws-dir-pending')?.textContent ?? '') &&
      !(document.getElementById('ws-dir-approve') as HTMLButtonElement | null)?.disabled,
    );
    const pendingState = await (await fetch(`${origin}/api/stage/web/state`)).json() as {
      activePage: { blocks: Array<{ kind: string }> };
    };
    assert.equal(pendingState.activePage.blocks.filter((block) => block.kind === 'living-scene').length, 1, 'preview must stay private pending');
    await directorPage.locator('#ws-dir-pending').scrollIntoViewIfNeeded();
    await shot(directorPage, '10-director-pending-preview-1366x768.jpg');

    await directorPage.click('#ws-dir-approve');
    await directorPage.waitForFunction(() => document.getElementById('ws-dir-state-badge')?.dataset.state === 'live');
    await page.waitForSelector('#web-stage .ws-block-living-scene[data-scene-id="resonance-field"] canvas');
    await page.waitForTimeout(400);
    const approvedMetrics = await sceneMetrics(page);
    assertLayout(approvedMetrics, 'cosmos-approved');
    assert.equal(approvedMetrics.blocks.length, 1, 'picker preview updates the existing living-scene block');
    assert.deepEqual(
      approvedMetrics.blocks.map((block) => block.sceneId),
      ['resonance-field'],
      'exact-revision approval must publish the picked scene on the audience stage',
    );
    checks.directorPreviewApproval = { pendingAudienceBlocks: pendingState.activePage.blocks.length, approvedMetrics };
    await assertNoPrivateLeak(page, 'cosmos-approved');
    await shot(page, '11-cosmos-approved-resonance-1280x720.jpg');

    // STOP must hide Web Stage, stop rendering loops and disable Director preview.
    await postJson(origin, '/api/stage/command', { type: 'emergency-stop' });
    await page.waitForFunction(() => document.body.dataset.stopped === 'true' && document.getElementById('web-stage')?.hidden === true);
    await page.waitForTimeout(140);
    const stopTelemetryBefore = await page.evaluate(() => (window as any).__webStage.renderer.livingSceneTelemetry());
    await page.waitForTimeout(320);
    const stopTelemetryAfter = await page.evaluate(() => (window as any).__webStage.renderer.livingSceneTelemetry());
    assert.equal(stopTelemetryAfter.framesRendered, stopTelemetryBefore.framesRendered, 'STOP must suspend living-scene animation');
    assert.ok(stopTelemetryAfter.pausedLoops >= 1, 'STOP must pause the living-scene loop');
    await directorPage.waitForFunction(() => (document.getElementById('ws-dir-scene-preview') as HTMLButtonElement | null)?.disabled === true);
    await directorPage.locator('#ws-dir-scene-preview').scrollIntoViewIfNeeded();
    checks.stopPrecedence = {
      webStageHidden: true,
      framesRenderedAtStop: stopTelemetryAfter.framesRendered,
      pausedLoops: stopTelemetryAfter.pausedLoops,
      directorPreviewDisabled: true,
    };
    await shot(directorPage, '12-director-stop-disabled-1366x768.jpg');
    await postJson(origin, '/api/stage/command', { type: 'clear-emergency' });
    await page.waitForFunction(() => document.body.dataset.stopped === 'false' && document.getElementById('web-stage')?.hidden === false);
    await directorContext.close();

    // Reduced-motion context: deterministic static frame and no RAF advance.
    const rmContext = await browser.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce', deviceScaleFactor: 1 });
    const rmPage = await rmContext.newPage();
    track(rmPage);
    await rmPage.goto(`${origin}/stage`, { waitUntil: 'domcontentloaded' });
    await rmPage.waitForSelector('#web-stage[data-page-id="cosmos"]:not([hidden])');
    await rmPage.waitForSelector('#web-stage .ws-block-living-scene canvas');
    await rmPage.waitForTimeout(300);
    const rmState = await rmPage.evaluate(() => {
      const block = document.querySelector('#web-stage .ws-block-living-scene') as HTMLElement;
      const canvas = block.querySelector('canvas') as HTMLCanvasElement;
      return {
        sceneState: block.dataset.sceneState,
        status: block.querySelector('.ws-living-status')?.textContent ?? '',
        url: canvas.toDataURL(),
        width: canvas.width,
        height: canvas.height,
      };
    });
    assert.equal(rmState.sceneState, 'static', 'prefers-reduced-motion must hold a static scene');
    await rmPage.waitForTimeout(340);
    const rmAfter = await rmPage.evaluate(() => (document.querySelector('#web-stage .ws-block-living-scene canvas') as HTMLCanvasElement).toDataURL());
    assert.equal(rmState.url, rmAfter, 'reduced motion must not advance frames');
    checks.reducedMotion = { sceneState: rmState.sceneState, status: rmState.status, width: rmState.width, height: rmState.height };
    await shot(rmPage, '13-cosmos-reduced-motion-1280x720.jpg');
    await rmContext.close();

    assert.deepEqual(consoleErrors, [], `console errors: ${consoleErrors.join('; ')}`);
    assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(externalRequests, [], `unexpected external requests: ${externalRequests.join('; ')}`);

    await writeFile(
      join(EVIDENCE_DIR, 'report.json'),
      `${JSON.stringify({ ok: true, timestamp: new Date().toISOString(), consoleErrors, pageErrors, externalRequests, screenshots, checks }, null, 2)}\n`,
      'utf8',
    );
    console.log('Living Worlds browser proof PASSED.');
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
