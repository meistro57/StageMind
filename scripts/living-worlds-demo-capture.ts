// Audience-only demonstration capture for Living Worlds Slice 2 (issue #57).
//
// Starts an isolated loopback StageMind server with only the
// cosmos-to-consciousness cartridge, opens /stage in headless Chromium and
// records all eleven worlds at a comfortable pace. Every particle
// transformation is allowed to complete before the next navigation.
//
// The capture is offline (no provider keys, no external requests, no audio
// gesture) and writes a stable local WebM plus a JSON report outside Git:
//   .stagemind/living-worlds-slice2/video/from-cosmos-to-consciousness-audience-1280x720.webm
//   .stagemind/living-worlds-slice2/demo-report.json
//
// Run with:
//   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs \
//   CHROMIUM_EXECUTABLE_PATH=/path/to/chrome \
//   node scripts/living-worlds-demo-capture.ts

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { cp, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { launchChromium } from './browser-check-helpers.ts';

const EVIDENCE_DIR = resolve('.stagemind/living-worlds-slice2');
const VIDEO_DIR = join(EVIDENCE_DIR, 'video');
const VIDEO_PATH = join(VIDEO_DIR, 'from-cosmos-to-consciousness-audience-1280x720.webm');
const REPORT_PATH = join(EVIDENCE_DIR, 'demo-report.json');
const SOURCE_CARTRIDGE = resolve('examples/web-stage/cosmos-to-consciousness');

const HOLD_MS = {
  'quiet-universe': 3500,
  'return-cosmos': 4000,
};

async function freePort() {
  const server = createServer();
  await new Promise((resolvePort) => server.listen(0, '127.0.0.1', resolvePort));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  await new Promise((resolveClose) => server.close(resolveClose));
  return port;
}

async function waitForHealth(origin, child, logs) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`stage server exited before readiness (${child.exitCode}): ${logs.join('')}`);
    }
    try {
      const res = await fetch(`${origin}/healthz`);
      if (res.ok) return;
    } catch {
      // Server still starting.
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  }
  throw new Error(`stage server did not become ready: ${logs.join('')}`);
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  const timeout = new Promise((resolveTimeout) => setTimeout(resolveTimeout, 3000));
  await Promise.race([
    new Promise((resolveExit) => child.once('exit', resolveExit)),
    timeout,
  ]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

async function postJson(origin, path, body) {
  const res = await fetch(`${origin}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, body: json };
}

async function readAudienceState(page) {
  return page.evaluate(() => {
    const ws = document.getElementById('web-stage') as HTMLElement | null;
    const block = document.querySelector('#web-stage .ws-block-living-scene') as HTMLElement | null;
    const frame = block?.querySelector('.ws-living-frame') as HTMLElement | null;
    const pageEl = ws?.querySelector('.ws-page') as HTMLElement | null;
    const canvas = block?.querySelector('canvas') as HTMLCanvasElement | null;
    const overlay = ws?.querySelector('.ws-presentation-overlay') as HTMLElement | null;
    const chrome = ws?.querySelector('.ws-chrome-top') as HTMLElement | null;
    const header = block?.querySelector('.ws-living-header') as HTMLElement | null;
    const caption = block?.querySelector('.ws-living-caption') as HTMLElement | null;
    const rect = canvas?.getBoundingClientRect();
    const visible = (el: HTMLElement | null) => {
      if (!el) return false;
      const style = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && box.width > 0 && box.height > 0;
    };
    const styleOf = (el: HTMLElement | null) => {
      if (!el) return null;
      const style = getComputedStyle(el);
      return { opacity: style.opacity, animation: style.animationName, display: style.display, visibility: style.visibility };
    };
    return {
      pageId: ws?.dataset.pageId ?? null,
      presentationMode: ws?.dataset.presentationMode ?? null,
      sceneId: block?.dataset.sceneId ?? null,
      chromeVisible: visible(chrome),
      headerVisible: visible(header),
      captionVisible: visible(caption),
      overlayVisible: visible(overlay),
      overlayTitle: overlay?.querySelector('.ws-pres-title')?.textContent ?? null,
      overlayCaption: overlay?.querySelector('.ws-pres-caption')?.textContent ?? null,
      dismissNodes: ws?.querySelectorAll('.ws-pres-dismiss').length ?? 0,
      stageButtons: ws?.querySelectorAll('button').length ?? 0,
      frame: styleOf(frame),
      page: styleOf(pageEl),
      canvasRect: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null,
      content: ws?.textContent ?? '',
    };
  });
}

async function main() {
  await mkdir(VIDEO_DIR, { recursive: true });
  const production = JSON.parse(await readFile(join(SOURCE_CARTRIDGE, 'production.json'), 'utf8')) as {
    webStage: {
      pages: Array<{
        id: string;
        title: string;
        presentation?: { title?: string; durationMs?: number };
        blocks: Array<{ kind: string; props?: { sceneId?: string; transition?: { style?: string; durationMs?: number }; playback?: { speed?: number } } }>;
      }>;
    };
  };
  const worlds = [];
  let previousSceneId = '';
  for (const page of production.webStage.pages) {
    const block = page.blocks.find((entry) => entry.kind === 'living-scene');
    const sceneId = block?.props?.sceneId ?? '';
    const sceneChanged = Boolean(previousSceneId && sceneId !== previousSceneId);
    const requestedDurationMs = Number(block?.props?.transition?.durationMs) || 0;
    const style = block?.props?.transition?.style ?? 'fade';
    const speed = Number(block?.props?.playback?.speed) || 1;
    const effectiveTransitionMs = sceneChanged ? Math.round(requestedDurationMs / speed) : 0;
    worlds.push({
      pageId: page.id,
      title: page.title,
      sceneId,
      style,
      requestedDurationMs,
      speed,
      effectiveTransitionMs,
      holdMs: HOLD_MS[page.id] ?? 3000,
    });
    previousSceneId = sceneId;
  }

  const tempRoot = await mkdtemp(join(tmpdir(), 'stagemind-lw-demo-'));
  const productsDir = join(tempRoot, 'productions');
  await mkdir(productsDir, { recursive: true });
  await cp(SOURCE_CARTRIDGE, join(productsDir, 'cosmos-to-consciousness'), { recursive: true });

  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const env = { ...process.env };
  delete env.OPENAI_API_KEY;
  delete env.TEXT_PROVIDER_API_KEY;
  env.PRODUCTIONS_DIR = productsDir;
  env.WEB_STAGE_ENABLED = '1';
  env.HOST = '127.0.0.1';
  env.PORT = String(port);

  const logs = [];
  const server = spawn(process.execPath, ['server/index.ts'], {
    cwd: resolve('.'),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (chunk) => logs.push(String(chunk)));
  server.stderr.on('data', (chunk) => logs.push(String(chunk)));

  let browser = null;
  try {
    await waitForHealth(origin, server, logs);
    const { browser: launched } = await launchChromium();
    browser = launched;
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      deviceScaleFactor: 1,
      recordVideo: { dir: VIDEO_DIR, size: { width: 1280, height: 720 } },
    });
    const page = await context.newPage();
    const consoleErrors = [];
    const pageErrors = [];
    const externalRequests = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`${msg.text()} @ ${msg.location()?.url ?? ''}`);
    });
    page.on('pageerror', (error) => pageErrors.push(String(error)));
    page.on('request', (request) => {
      const url = request.url();
      if (!url.startsWith(origin) && !url.startsWith('data:')) externalRequests.push(url);
    });

    await page.goto(`${origin}/stage`, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => document.getElementById('audio-prep')?.remove());
    const activated = await postJson(origin, '/api/production/activate', { id: 'cosmos-to-consciousness' });
    assert.equal(activated.status, 200, `activate failed: ${JSON.stringify(activated.body)}`);
    await page.waitForSelector('#web-stage[data-page-id="quiet-universe"]:not([hidden])');
    await page.waitForSelector('#web-stage .ws-block-living-scene[data-scene-id="cosmic-gravity"] canvas');

    const videoStart = Date.now();
    const captured = [];
    let previousScene = '';
    for (let index = 0; index < worlds.length; index += 1) {
      const world = worlds[index];
      let transitionStart = Date.now();
      let transitionObservedMs = 0;
      if (index > 0) {
        const beforeCompletions = await page.evaluate(
          () => (window as any).__webStage?.renderer?.livingSceneTelemetry?.()?.transitionCompletions ?? 0,
        );
        const nav = await postJson(origin, '/api/web-stage/navigate', { pageId: world.pageId });
        assert.equal(nav.status, 200, `navigate ${world.pageId} failed: ${JSON.stringify(nav.body)}`);
        transitionStart = Date.now();
        await page.waitForSelector(`#web-stage[data-page-id="${world.pageId}"]:not([hidden])`);
        await page.waitForSelector(`#web-stage .ws-block-living-scene[data-scene-id="${world.sceneId}"] canvas`);
        if (world.sceneId !== previousScene && world.effectiveTransitionMs > 0) {
          await page.waitForFunction(
            (before) => ((window as any).__webStage?.renderer?.livingSceneTelemetry?.()?.transitionCompletions ?? 0) > before,
            beforeCompletions,
            { timeout: world.effectiveTransitionMs + 5000 },
          );
        }
        transitionObservedMs = Date.now() - transitionStart;
      }
      const metrics = await readAudienceState(page);
      assert.equal(metrics.pageId, world.pageId);
      assert.equal(metrics.sceneId, world.sceneId);
      assert.equal(metrics.presentationMode === 'cinematic' || metrics.presentationMode === 'overlay', true);
      assert.equal(metrics.chromeVisible, false, `${world.pageId}: audience chrome must stay hidden`);
      assert.equal(metrics.headerVisible, false, `${world.pageId}: developer header must stay hidden`);
      assert.equal(metrics.captionVisible, false, `${world.pageId}: technical caption must stay hidden`);
      assert.equal(metrics.dismissNodes, 0, `${world.pageId}: no audience Hide title control`);
      assert.equal(metrics.stageButtons, 0, `${world.pageId}: no audience stage buttons`);
      assert.doesNotMatch(metrics.content, /DIRECTOR-ONLY|PRIVATE-|discussion prompt/i);
      assert.ok(metrics.canvasRect && Math.abs(metrics.canvasRect.width - 1280) <= 2 && Math.abs(metrics.canvasRect.height - 720) <= 2, `${world.pageId}: full-bleed canvas`);
      assert.equal((metrics.frame as any)?.opacity, '1', `${world.pageId}: canvas frame must remain visible`);
      assert.equal((metrics.page as any)?.opacity, '1', `${world.pageId}: cinematic page must remain visible`);
      const holdMs = world.holdMs;
      await page.waitForTimeout(holdMs);
      captured.push({
        pageId: world.pageId,
        title: world.title,
        sceneId: world.sceneId,
        transitionStyle: world.style,
        requestedTransitionMs: world.requestedDurationMs,
        effectiveTransitionMs: world.effectiveTransitionMs,
        transitionObservedMs,
        holdMs,
        presentationMode: metrics.presentationMode,
        overlayTitle: metrics.overlayTitle,
        overlayCaption: metrics.overlayCaption,
      });
      console.log(`Captured ${String(index + 1).padStart(2, '0')}/11 ${world.pageId} (${world.sceneId})`);
      previousScene = world.sceneId;
    }

    const video = page.video();
    assert.ok(video, 'Playwright video recording must be available');
    await context.close();
    await rm(VIDEO_PATH, { force: true });
    const recordedPath = await video.path();
    await rename(recordedPath, VIDEO_PATH);
    const info = await stat(VIDEO_PATH);
    const durationMs = Date.now() - videoStart;

    assert.deepEqual(consoleErrors, [], `console errors: ${consoleErrors.join('; ')}`);
    assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(externalRequests, [], `unexpected external requests: ${externalRequests.join('; ')}`);

    const report = {
      ok: true,
      timestamp: new Date().toISOString(),
      audienceOnly: true,
      viewport: { width: 1280, height: 720 },
      productionId: 'cosmos-to-consciousness',
      video: { path: VIDEO_PATH, bytes: info.size, wallDurationMs: durationMs },
      consoleErrors,
      pageErrors,
      externalRequests,
      worlds: captured,
    };
    await writeFile(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log(`Audience demonstration video: ${VIDEO_PATH}`);
    console.log(`Video bytes: ${info.size}; wall duration: ${durationMs} ms`);
    console.log(`Report: ${REPORT_PATH}`);
  } finally {
    if (browser) await browser.close();
    await stopServer(server);
    await rm(tempRoot, { recursive: true, force: true });
  }
}

await main();
