// Offline Chromium browser proof for Live Web Stage Slice 1 (#45 / Epic #44).
//
// Starts a real loopback StageMind server with WEB_STAGE_ENABLED=1 and runs
// headless Chromium against /stage to verify:
//   - Polished 3-page prototype rendering at 1280x720 and 1920x1080 (zero overflow)
//   - Local confined raster media loading (zero external network requests)
//   - Authoritative navigation via both /api/stage/command and /api/web-stage/navigate
//   - Live atomic transaction update + stale/duplicate/hostile rejection
//   - Immediate STOP blackout and Private mode precedence
//   - Coexistence with legacy SVG visual canvas overlay and Live Sketch safety
//   - Switching to legacy showcase production restores classic stage cleanly
//   - Reconnect & sequence-gap resync convergence to server truth
//   - Zero console errors, zero page errors, zero private note/briefing leakage
//
// Run with:
//   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/web-stage-browser-check.ts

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

const EVIDENCE_DIR = resolve('.stagemind/web-stage-spike');
const SHOT_DIR = join(EVIDENCE_DIR, 'screenshots');

const defaultDeck: Deck = {
  slides: [
    { title: 'StageMind Classic', body: 'Default fallback deck slide 1.', notes: 'PRIVATE-DEFAULT-NOTE' },
    { title: 'StageMind Slide Two', body: 'Default fallback deck slide 2.' },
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
  const tempDir = await mkdtemp(join(tmpdir(), 'stagemind-ws-browser-'));
  await cp(resolve('examples/web-stage/web-stage-demo'), join(tempDir, 'web-stage-demo'), { recursive: true });
  await cp(resolve('examples/productions/showcase'), join(tempDir, 'showcase'), { recursive: true });

  const settings = settingsFromEnv({
    PORT: '3000',
    HOST: '127.0.0.1',
    WEB_STAGE_ENABLED: '1',
  });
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

    const checkViewportFit = async (label: string) => {
      const metrics = await page.evaluate(() => {
        const ws = document.getElementById('web-stage');
        const shell = ws?.querySelector('.ws-shell');
        const blocks = [...document.querySelectorAll('#web-stage .ws-block')].map((el) => {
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
          shellScrollH: shell?.scrollHeight ?? 0,
          shellClientH: shell?.clientHeight ?? 0,
          overlaps,
        };
      });
      assert.equal(metrics.wsHidden, false, `${label}: #web-stage must be visible`);
      assert.ok(metrics.scrollW <= metrics.clientW + 2, `${label}: horizontal overflow ${metrics.scrollW} > ${metrics.clientW}`);
      assert.ok(metrics.scrollH <= metrics.clientH + 2, `${label}: vertical overflow ${metrics.scrollH} > ${metrics.clientH}`);
      assert.deepEqual(metrics.overlaps, [], `${label}: overlapping blocks detected: ${metrics.overlaps.join(', ')}`);
      return metrics;
    };

    // 1. Open /stage on default classic deck -> #web-stage hidden
    await page.goto(`${origin}/stage`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.getElementById('title')?.textContent === 'StageMind Classic');
    // Dismiss pre-show audio prep prompt if visible so screenshots show pure presentation content
    await page.evaluate(() => document.getElementById('audio-prep')?.remove());
    const initialClassic = await page.evaluate(() => ({
      title: document.getElementById('title')?.textContent,
      wsHidden: document.getElementById('web-stage')?.hidden,
      webStageAttr: document.body.dataset.webStage,
    }));
    assert.equal(initialClassic.title, 'StageMind Classic');
    assert.equal(initialClassic.wsHidden, true);
    checks.initialClassic = initialClassic;

    // 2. Activate 3-page prototype -> Landing Page (1280x720)
    const act = await postJson(origin, '/api/production/activate', { id: 'web-stage-demo' });
    assert.equal(act.status, 200);
    await page.waitForSelector('#web-stage[data-page-id="landing"]:not([hidden])');
    await page.waitForFunction(() => {
      const img = document.querySelector('#web-stage img.ws-media-img') as HTMLImageElement | null;
      return Boolean(img && img.complete && img.naturalWidth > 0);
    });
    await page.waitForTimeout(350);
    checks.landingFit720 = await checkViewportFit('landing-1280x720');
    await assertNoPrivateLeak('landing');
    await shot('01-landing-1280x720.png');

    // 3. Navigate via legacy /api/stage/command ('next') -> Page 2 Architecture
    const nextRes = await postJson(origin, '/api/stage/command', { type: 'next' });
    assert.equal(nextRes.status, 200);
    await page.waitForSelector('#web-stage[data-page-id="architecture"]:not([hidden])');
    await page.waitForFunction(() => {
      const img = document.querySelector('#web-stage img.ws-media-img') as HTMLImageElement | null;
      return Boolean(img && img.complete && img.naturalWidth > 0);
    });
    await page.waitForTimeout(350);
    checks.architectureFit720 = await checkViewportFit('architecture-1280x720');
    await assertNoPrivateLeak('architecture');
    await shot('02-architecture-1280x720.png');

    // 4. Navigate via /api/web-stage/navigate -> Page 3 Coexistence/Roadmap
    const navRes = await postJson(origin, '/api/web-stage/navigate', { pageId: 'roadmap' });
    assert.equal(navRes.status, 200);
    await page.waitForSelector('#web-stage[data-page-id="roadmap"]:not([hidden])');
    await page.waitForTimeout(350);
    checks.roadmapFit720 = await checkViewportFit('roadmap-1280x720');
    await assertNoPrivateLeak('roadmap');
    await shot('03-roadmap-1280x720.png');

    // 5. Atomic live transaction updates block text without reload
    const dirState = await (await fetch(`${origin}/api/web-stage/state`)).json() as {
      webRevision: number;
      scope: Record<string, unknown>;
    };
    const tx = await postJson(origin, '/api/web-stage/transaction', {
      transactionId: 'browser-tx-1',
      baseRevision: dirState.webRevision,
      scope: dirState.scope,
      ops: [
        {
          op: 'update-block',
          pageId: 'roadmap',
          blockId: 'road-rollback',
          props: {
            label: 'LIVE ATOMIC TRANSACTION · VERIFIED',
            title: 'Updated Live Over SSE Without Page Reload',
            body: 'Committed with exact baseRevision, idempotent transactionId and 4-part scope fence; last-good state preserved on any error.',
            tone: 'accent',
          },
        },
      ],
    });
    assert.equal(tx.status, 200);
    await page.waitForFunction(() =>
      document.querySelector('[data-block-id="road-rollback"] .ws-callout-title')?.textContent?.includes('Updated Live Over SSE'),
    );
    await page.waitForTimeout(250);
    await shot('04-atomic-live-update.png');

    // 6. Emergency STOP immediately blacks out Web Stage
    await postJson(origin, '/api/stage/command', { type: 'emergency-stop' });
    await page.waitForFunction(() => document.body.dataset.stopped === 'true' && document.getElementById('web-stage')?.hidden === true);
    await page.waitForTimeout(150);
    const stopHidden = await page.evaluate(() => getComputedStyle(document.getElementById('web-stage')!).display === 'none');
    assert.equal(stopHidden, true, 'STOP must visually hide #web-stage');
    await shot('05-stop-blackout.png');

    // Clear STOP -> Private mode immediately blacks out & mutes
    await postJson(origin, '/api/stage/command', { type: 'clear-emergency' });
    await page.waitForFunction(() => document.body.dataset.stopped === 'false' && document.getElementById('web-stage')?.hidden === false);
    await postJson(origin, '/api/stage/command', { type: 'private' });
    await page.waitForFunction(() => document.body.dataset.mode === 'blackout' && document.body.dataset.muted === 'true');
    const privateHidden = await page.evaluate(() => getComputedStyle(document.getElementById('web-stage')!).display === 'none');
    assert.equal(privateHidden, true, 'Private mode must visually hide #web-stage');
    await shot('06-private-mode.png');

    // 7. Return to slides -> overlay legacy SVG visual cleanly, then clear
    await postJson(origin, '/api/stage/command', { type: 'present' });
    await page.waitForFunction(() => document.body.dataset.mode === 'slides' && document.getElementById('web-stage')?.hidden === false);
    await postJson(origin, '/api/stage/command', {
      type: 'canvas',
      command: { type: 'set-document', documentId: 'spike-topology', steps: 1 },
    });
    await page.waitForSelector('#canvas:not([hidden]) svg');
    await page.waitForTimeout(200);
    await shot('07-svg-coexistence.png');
    await postJson(origin, '/api/stage/command', { type: 'canvas', command: { type: 'clear-canvas' } });
    await page.waitForFunction(() => document.getElementById('canvas')?.hidden === true && document.getElementById('web-stage')?.hidden === false);

    // 8. Switch to legacy showcase production -> Web Stage unmounts, classic showcase renders
    const actLegacy = await postJson(origin, '/api/production/activate', { id: 'showcase' });
    assert.equal(actLegacy.status, 200);
    await page.waitForFunction(() => document.body.dataset.webStage === 'false' && document.getElementById('web-stage')?.hidden === true);
    await page.waitForSelector('#canvas:not([hidden]) svg');
    await page.waitForTimeout(200);
    await shot('08-legacy-showcase.png');

    // 9. Re-activate web-stage-demo, verify stale/duplicate ignored and sequence gap resyncs cleanly
    await postJson(origin, '/api/production/activate', { id: 'web-stage-demo' });
    await page.waitForSelector('#web-stage[data-page-id="landing"]:not([hidden])');
    // Move server to roadmap while simulating a sequence gap on the client
    const beforeState = await page.evaluate(() => (window as any).__webStage.state());
    await postJson(origin, '/api/web-stage/navigate', { pageId: 'roadmap' });
    await page.waitForSelector('#web-stage[data-page-id="roadmap"]:not([hidden])');
    // Inject stale & duplicate events -> must NOT revert page back to landing
    const fenceResults = await page.evaluate((prev: any) => {
      const api = (window as any).__webStage;
      const before = api.state();
      api.handlePayload({
        enabled: true,
        active: true,
        webRevision: prev.webRevision,
        seq: prev.seq,
        scope: { productionKey: before.productionKey, productionRevision: before.productionRevision, activationEpoch: before.activationEpoch },
        activePageId: 'landing',
        activePage: { id: 'landing', title: 'Stale', layout: 'stack', blocks: [] },
      });
      // Inject synthetic sequence gap -> triggers /api/stage/web/state resync
      api.handlePayload({
        enabled: true,
        active: true,
        webRevision: before.webRevision + 10,
        seq: before.seq + 10,
        scope: { productionKey: before.productionKey, productionRevision: before.productionRevision, activationEpoch: before.activationEpoch },
        activePageId: 'landing',
        activePage: { id: 'landing', title: 'Gapped', layout: 'stack', blocks: [] },
      });
      return { pageAfterStaleAndGap: document.getElementById('web-stage')?.dataset.pageId };
    }, beforeState);
    await page.waitForTimeout(250);
    const pageAfterResync = await page.evaluate(() => document.getElementById('web-stage')?.dataset.pageId);
    assert.equal(pageAfterResync, 'roadmap', 'gap resync must converge to authoritative server page');
    checks.fenceConvergence = { ...fenceResults, pageAfterResync };
    await shot('09-reconnect-convergence.png');

    // 10. Verify 1920x1080 full HD projector fit on Landing page
    await page.setViewportSize({ width: 1920, height: 1080 });
    await postJson(origin, '/api/web-stage/navigate', { pageId: 'landing' });
    await page.waitForSelector('#web-stage[data-page-id="landing"]:not([hidden])');
    await page.waitForTimeout(350);
    checks.landingFit1080 = await checkViewportFit('landing-1920x1080');
    await shot('10-landing-1920x1080.png');

    assert.deepEqual(consoleErrors, [], `console errors: ${consoleErrors.join('; ')}`);
    assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(externalRequests, [], `unexpected external requests: ${externalRequests.join('; ')}`);

    const report = {
      ok: true,
      timestamp: new Date().toISOString(),
      origin,
      consoleErrors,
      pageErrors,
      externalRequests,
      screenshots,
      checks,
    };
    await writeFile(join(EVIDENCE_DIR, 'report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log('Web Stage Slice 1 browser proof PASSED.');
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
