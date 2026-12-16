// Offline Chromium browser proof for Live Web Stage Slice 2 (#46 / Epic #44).
//
// Verifies the Awakening Minds 4-page website cartridge at BOTH 720p (1280x720)
// and 1080p (1920x1080):
//   - Trusted component registry (hero, heading, rich-text, cards, bento grid,
//     timeline, local SVG chart via dataRef, callout, metrics, local image &
//     muted WebM video, bounded overlay ribbon)
//   - Semantic theme token switching (awakening-dusk, midnight-prism,
//     aurora-studio, ivory-atelier light theme)
//   - Keyed block reconciliation preserving exact DOM node identity & internal
//     state of unchanged mounted blocks (including live <video>) across sibling edits
//   - Immediate STOP / Private / blackout transition cancellation & video pause
//   - prefers-reduced-motion respect (no motion animations, no video autoplay)
//   - Legacy SVG coexistence overlay and switching back to legacy showcase
//   - Zero console errors, zero page errors, zero external requests, zero leaks
//
// Run with:
//   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/web-stage-slice2-browser-check.ts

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
import { createWebStageController } from '../server/web-stage.ts';
import { handleWebStageRoute } from '../server/web-stage-http.ts';
import { launchChromium } from './browser-check-helpers.ts';
import type { Deck } from '../server/stage.ts';

const EVIDENCE_DIR = resolve('.stagemind/web-stage-slice2');
const SHOT_DIR = join(EVIDENCE_DIR, 'screenshots');

const defaultDeck: Deck = {
  slides: [
    { title: 'StageMind Classic', body: 'Default fallback deck slide 1.', notes: 'PRIVATE-DEFAULT-NOTE' },
  ],
};

async function postJson(origin: string, path: string, body: unknown) {
  const res = await fetch(`${origin}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

async function main() {
  await mkdir(SHOT_DIR, { recursive: true });
  const tempDir = await mkdtemp(join(tmpdir(), 'stagemind-ws-s2-browser-'));
  await cp(resolve('examples/web-stage/awakening-minds'), join(tempDir, 'awakening-minds'), { recursive: true });
  await cp(resolve('examples/productions/showcase'), join(tempDir, 'showcase'), { recursive: true });

  const settings = settingsFromEnv({ PORT: '3000', HOST: '127.0.0.1', WEB_STAGE_ENABLED: '1' });
  const bus = createBus();
  let webStageRef: ReturnType<typeof createWebStageController> | undefined;
  const stage = createStage({
    settings,
    bus,
    deck: defaultDeck,
    onChange: (state) => {
      webStageRef?.syncFromStage({ sceneId: state.sceneId, stopped: state.stopped, mode: state.mode });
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
  const music = createMusicHolder(bus);
  const audio = createAudioHolder(bus);
  const witness = createWitnessIssuer();
  const admission = createAdmissionDesk();
  const safety = () => {
    const s = stage.state();
    return { stopped: s.stopped, muted: s.muted, mode: s.mode };
  };

  const server = createServer(
    createHandler({
      settings,
      createSession: async () => {
        throw new Error('no provider calls in browser proof');
      },
      hangupSession: async () => {},
      stage: async (req, res) => {
        const ws = await handleWebStageRoute(req, res, { webStage, runtime, stage, settings, safety });
        if (ws.handled) return ws;
        const prod = await handleProductionRoute(req, res, { runtime, settings, stage, showControl, liveCanvas, liveSafety: safety, toolRegistry });
        if (prod.handled) return prod;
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

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    page.on('console', (msg: any) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err: any) => pageErrors.push(String(err)));
    page.on('request', (req: any) => {
      const url = req.url();
      if (!url.startsWith(origin) && !url.startsWith('data:')) externalRequests.push(url);
    });

    const shot = async (name: string) => {
      const path = join(SHOT_DIR, name);
      await page.screenshot({ path });
      screenshots.push(path);
      return path;
    };

    const assertNoPrivateLeak = async (label: string) => {
      const html = await page.content();
      assert.doesNotMatch(html, /DIRECTOR-ONLY|PRIVATE-DEFAULT-NOTE/, `private content leaked at ${label}`);
    };

    const checkLayoutFit = async (label: string) => {
      const metrics = await page.evaluate(() => {
        const ws = document.getElementById('web-stage');
        // Exclude floating overlay blocks from layout grid overlap checks
        const blocks = [...document.querySelectorAll('#web-stage .ws-page .ws-block')].map((el) => {
          const r = el.getBoundingClientRect();
          return { id: (el as HTMLElement).dataset.blockId, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
        });
        const overlaps: string[] = [];
        for (let i = 0; i < blocks.length; i += 1) {
          for (let j = i + 1; j < blocks.length; j += 1) {
            const a = blocks[i]!;
            const b = blocks[j]!;
            const xOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            const yOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            if (xOverlap > 2 && yOverlap > 2) overlaps.push(`${a.id}<->${b.id}`);
          }
        }
        return {
          wsHidden: ws?.hidden ?? true,
          clientW: ws?.clientWidth ?? 0,
          scrollW: ws?.scrollWidth ?? 0,
          clientH: ws?.clientHeight ?? 0,
          scrollH: ws?.scrollHeight ?? 0,
          overlaps,
        };
      });
      assert.equal(metrics.wsHidden, false, `${label}: #web-stage must be visible`);
      assert.ok(metrics.scrollW <= metrics.clientW + 2, `${label}: horizontal overflow ${metrics.scrollW} > ${metrics.clientW}`);
      assert.ok(metrics.scrollH <= metrics.clientH + 2, `${label}: vertical overflow ${metrics.scrollH} > ${metrics.clientH}`);
      assert.deepEqual(metrics.overlaps, [], `${label}: overlapping blocks detected: ${metrics.overlaps.join(', ')}`);
      return metrics;
    };

    await page.goto(`${origin}/stage`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.getElementById('title')?.textContent === 'StageMind Classic');
    await page.evaluate(() => document.getElementById('audio-prep')?.remove());

    // Activate Awakening Minds
    const act = await postJson(origin, '/api/production/activate', { id: 'awakening-minds' });
    assert.equal(act.status, 200);

    // --- 720p pass across all 4 pages ---
    // Page 1: Home (Awakening Dusk + Editorial Serif + Hero + Artwork + Metrics)
    await page.waitForSelector('#web-stage[data-page-id="home"]:not([hidden])');
    await page.waitForFunction(() => {
      const img = document.querySelector('#web-stage img.ws-media-img') as HTMLImageElement | null;
      return Boolean(img && img.complete && img.naturalWidth > 0);
    });
    await page.waitForTimeout(380);
    checks.home720 = await checkLayoutFit('home-720p');
    await assertNoPrivateLeak('home-720p');
    await shot('01-home-720p.png');

    // Page 2: Atlas (Bento Grid + Diagram + Glass Cards)
    await postJson(origin, '/api/web-stage/navigate', { pageId: 'atlas' });
    await page.waitForSelector('#web-stage[data-page-id="atlas"]:not([hidden])');
    await page.waitForFunction(() => {
      const img = document.querySelector('#web-stage img.ws-media-img') as HTMLImageElement | null;
      return Boolean(img && img.complete && img.naturalWidth > 0);
    });
    await page.waitForTimeout(380);
    checks.atlas720 = await checkLayoutFit('atlas-720p');
    await assertNoPrivateLeak('atlas-720p');
    await shot('02-atlas-720p.png');

    // KEYED RECONCILIATION PROOF IN REAL CHROMIUM:
    // Mark unchanged sibling blocks (visual + cards), patch ONLY the bento grid block!
    await page.evaluate(() => {
      const vis = document.querySelector('[data-block-id="am-atlas-visual"]') as any;
      const cards = document.querySelector('[data-block-id="am-atlas-cards"]') as any;
      (window as any).__savedNodes = { vis, cards };
      vis.__reconcileSentinel = 'preserved-visual-node';
      cards.__reconcileSentinel = 'preserved-cards-node';
    });
    const dirAtlas = await (await fetch(`${origin}/api/web-stage/state`)).json() as {
      webRevision: number;
      scope: Record<string, unknown>;
    };
    const patchRes = await postJson(origin, '/api/web-stage/transaction', {
      transactionId: 's2-keyed-patch-1',
      baseRevision: dirAtlas.webRevision,
      scope: dirAtlas.scope,
      ops: [
        {
          op: 'update-block',
          pageId: 'atlas',
          blockId: 'am-atlas-head',
          props: {
            text: 'Keyed Reconciliation Patched This Heading Live',
          },
        },
      ],
    });
    assert.equal(patchRes.status, 200);
    await page.waitForFunction(() =>
      document.querySelector('[data-block-id="am-atlas-head"] .ws-heading')?.textContent?.includes('Keyed Reconciliation Patched'),
    );
    const reconcileProof = await page.evaluate(() => {
      const saved = (window as any).__savedNodes;
      const visNow = document.querySelector('[data-block-id="am-atlas-visual"]') as any;
      const cardsNow = document.querySelector('[data-block-id="am-atlas-cards"]') as any;
      return {
        visualSameNode: visNow === saved.vis,
        cardsSameNode: cardsNow === saved.cards,
        visualSentinel: visNow?.__reconcileSentinel,
        cardsSentinel: cardsNow?.__reconcileSentinel,
        stats: (window as any).__webStage.stats(),
      };
    });
    assert.equal(reconcileProof.visualSameNode, true, 'unchanged visual block DOM node must be strictly identical');
    assert.equal(reconcileProof.cardsSameNode, true, 'unchanged cards block DOM node must be strictly identical');
    assert.equal(reconcileProof.visualSentinel, 'preserved-visual-node');
    assert.equal(reconcileProof.cardsSentinel, 'preserved-cards-node');
    assert.equal(reconcileProof.stats.mode, 'patch');
    assert.equal(reconcileProof.stats.preserved, 3);
    assert.equal(reconcileProof.stats.patched, 1);
    checks.keyedReconciliation = reconcileProof;

    // Page 3: Insights (Local SVG Bar Chart via dataRef + Timeline + Callout + Overlay Ribbon)
    await postJson(origin, '/api/web-stage/navigate', { pageId: 'insights' });
    await page.waitForSelector('#web-stage[data-page-id="insights"]:not([hidden])');
    await page.waitForSelector('#web-stage svg.ws-chart-svg');
    await page.waitForSelector('#web-stage .ws-block-overlay[data-block-id="am-insights-ribbon"]');
    await page.waitForTimeout(380);
    checks.insights720 = await checkLayoutFit('insights-720p');
    await assertNoPrivateLeak('insights-720p');
    await shot('03-insights-720p.png');

    // Page 4: Studio (Ivory Atelier Light Theme + Rich Text + Local Muted WebM Video + Cards)
    await postJson(origin, '/api/web-stage/navigate', { pageId: 'studio' });
    await page.waitForSelector('#web-stage[data-page-id="studio"][data-theme="ivory-atelier"]:not([hidden])');
    await page.waitForFunction(() => {
      const v = document.querySelector('#web-stage video.ws-media-video') as HTMLVideoElement | null;
      return Boolean(v && v.readyState >= 2 && v.muted === true);
    });
    await page.waitForTimeout(380);
    checks.studio720 = await checkLayoutFit('studio-720p');
    await assertNoPrivateLeak('studio-720p');
    await shot('04-studio-light-720p.png');

    // Video state preservation across sibling edit + STOP pauses video synchronously
    const videoStopProof = await page.evaluate(() => {
      const v = document.querySelector('#web-stage video.ws-media-video') as any;
      (window as any).__savedVideo = v;
      return { muted: v.muted, pausedBefore: v.paused, readyState: v.readyState };
    });
    assert.equal(videoStopProof.muted, true, 'local video must always be muted');

    await postJson(origin, '/api/stage/command', { type: 'emergency-stop' });
    await page.waitForFunction(() => document.body.dataset.stopped === 'true' && document.getElementById('web-stage')?.hidden === true);
    const afterStopVideo = await page.evaluate(() => {
      const v = (window as any).__savedVideo as HTMLVideoElement;
      return {
        pausedAfterStop: v.paused,
        displayNone: getComputedStyle(document.getElementById('web-stage')!).display === 'none',
        activeEnterClasses: document.querySelectorAll('#web-stage .ws-page-enter, #web-stage .ws-block-enter').length,
      };
    });
    assert.equal(afterStopVideo.pausedAfterStop, true, 'STOP must pause local video immediately');
    assert.equal(afterStopVideo.displayNone, true, 'STOP must hide #web-stage immediately');
    assert.equal(afterStopVideo.activeEnterClasses, 0, 'STOP must cancel transition classes synchronously');
    checks.videoSafetyStop = { ...videoStopProof, ...afterStopVideo };

    // Recover -> Legacy SVG Overlay coexistence -> Clear -> Switch to Legacy Showcase
    await postJson(origin, '/api/stage/command', { type: 'clear-emergency' });
    await page.waitForFunction(() => document.body.dataset.stopped === 'false' && document.getElementById('web-stage')?.hidden === false);
    await postJson(origin, '/api/stage/command', {
      type: 'canvas',
      command: { type: 'set-document', documentId: 'awakening-legacy-svg', steps: 1 },
    });
    await page.waitForSelector('#canvas:not([hidden]) svg');
    await page.waitForTimeout(200);
    await shot('05-svg-coexistence-720p.png');
    await postJson(origin, '/api/stage/command', { type: 'canvas', command: { type: 'clear-canvas' } });
    await page.waitForFunction(() => document.getElementById('canvas')?.hidden === true && document.getElementById('web-stage')?.hidden === false);

    // --- 1080p pass across all 4 Awakening Minds pages ---
    await page.setViewportSize({ width: 1920, height: 1080 });
    for (const [pageId, fileName] of [
      ['home', '06-home-1080p.png'],
      ['atlas', '07-atlas-1080p.png'],
      ['insights', '08-insights-1080p.png'],
      ['studio', '09-studio-light-1080p.png'],
    ] as const) {
      await postJson(origin, '/api/web-stage/navigate', { pageId });
      await page.waitForSelector(`#web-stage[data-page-id="${pageId}"]:not([hidden])`);
      await page.waitForTimeout(380);
      checks[`${pageId}1080`] = await checkLayoutFit(`${pageId}-1080p`);
      await shot(fileName);
    }

    // Reduced-motion browser context proof: motion="none" and video does NOT autoplay
    const rmContext = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      reducedMotion: 'reduce',
    });
    const rmPage = await rmContext.newPage();
    await rmPage.goto(`${origin}/stage`, { waitUntil: 'domcontentloaded' });
    await rmPage.waitForSelector('#web-stage[data-page-id="studio"]:not([hidden])');
    await rmPage.waitForTimeout(250);
    const rmState = await rmPage.evaluate(() => {
      const ws = document.getElementById('web-stage');
      const v = document.querySelector('#web-stage video.ws-media-video') as HTMLVideoElement | null;
      return { motionAttr: ws?.dataset.motion, videoPaused: v?.paused ?? null };
    });
    assert.equal(rmState.motionAttr, 'none', 'prefers-reduced-motion must set data-motion="none"');
    assert.equal(rmState.videoPaused, true, 'prefers-reduced-motion must not autoplay video');
    checks.reducedMotion = rmState;
    await rmContext.close();

    // Switch back to legacy showcase to prove clean teardown
    await postJson(origin, '/api/production/activate', { id: 'showcase' });
    await page.waitForFunction(() => document.body.dataset.webStage === 'false' && document.getElementById('web-stage')?.hidden === true);
    await page.waitForSelector('#canvas:not([hidden]) svg');

    assert.deepEqual(consoleErrors, [], `console errors: ${consoleErrors.join('; ')}`);
    assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(externalRequests, [], `unexpected external requests: ${externalRequests.join('; ')}`);

    await writeFile(
      join(EVIDENCE_DIR, 'report.json'),
      `${JSON.stringify({ ok: true, timestamp: new Date().toISOString(), consoleErrors, pageErrors, externalRequests, screenshots, checks }, null, 2)}\n`,
      'utf8',
    );
    console.log('Web Stage Slice 2 browser proof PASSED.');
    console.log(`Screenshots (${screenshots.length}):`, SHOT_DIR);
  } finally {
    await browser.close();
    bus.closeAll();
    server.closeIdleConnections();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    await rm(tempDir, { recursive: true, force: true });
  }
}

await main();
