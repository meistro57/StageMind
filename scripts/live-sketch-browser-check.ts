// Real Chromium audit for Live Sketch mode (issue #43).
//
// Verifies actual audience-stage intermediate frames, pause/resume, speed,
// finish instantly, exit, STOP cancellation, reduced motion, large-patch
// fallback, responsive fit, pending isolation and Director draft/session
// persistence. No provider calls, microphone or audio playback are triggered.
//
// Run:
//   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/live-sketch-browser-check.ts

import assert from 'node:assert/strict';
import { join } from 'node:path';
import {
  api,
  launchChromium,
  pageText,
  postJson,
  screenshot,
  startDirectorFixture,
  waitForText,
  writeEvidence,
} from './browser-check-helpers.ts';

const results: Array<{ name: string; status: 'passed' | 'failed'; screenshot?: string; detail: string }> = [];
const { browser } = await launchChromium();

async function runScenario(
  name: string,
  options: Parameters<typeof startDirectorFixture>[0],
  fn: (ctx: { app: Awaited<ReturnType<typeof startDirectorFixture>>; context: any; events: any }) => Promise<{ screenshot?: string; detail?: string }>,
) {
  const app = await startDirectorFixture({ withProduction: true, withNarration: false, ...options });
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, acceptDownloads: true });
  const events: { pageErrors: string[]; consoleErrors: string[]; requests: string[] } = { pageErrors: [], consoleErrors: [], requests: [] };
  try {
    const outcome = await fn({ app, context, events });
    results.push({ name, status: 'passed', ...(outcome.screenshot ? { screenshot: outcome.screenshot } : {}), detail: outcome.detail });
    console.log(`PASS ${name} — ${outcome.detail}`);
  } catch (error) {
    results.push({ name, status: 'failed', detail: (error as Error).stack ?? String(error) });
    console.error(`FAIL ${name}:\n${(error as Error).stack ?? error}`);
  } finally {
    await context.close();
    await app.close();
  }
}

function instrumentPage(page: any, events: { pageErrors: string[]; consoleErrors: string[]; requests: string[] }, base: string) {
  page.on('pageerror', (error: Error) => events.pageErrors.push(error.message));
  page.on('console', (msg: any) => {
    if (msg.type() === 'error') events.consoleErrors.push(msg.text());
  });
  page.on('request', (request: any) => {
    const url = new URL(request.url());
    if (url.origin === base) events.requests.push(`${request.method()} ${url.pathname}`);
  });
}

async function installFrameObserver(page: any) {
  await page.evaluate(() => {
    const bucket: any[] = [];
    (window as any).__sketchFrames = bucket;
    const canvas = document.getElementById('canvas');
    if (!canvas) throw new Error('stage #canvas missing');
    const record = () => {
      if ((canvas as HTMLElement).hidden) return;
      const svg = canvas.querySelector('svg');
      if (!svg) return;
      const html = canvas.innerHTML;
      const snap = (window as any).__liveSketch?.snapshot?.();
      const phase = document.body.dataset.liveSketch ?? '';
      const last = bucket[bucket.length - 1];
      if (last && last.html === html) {
        last.phase = phase;
        return;
      }
      bucket.push({
        at: performance.now(),
        html,
        ids: [...canvas.querySelectorAll('[data-sketch-id]')].map((el) => el.getAttribute('data-sketch-id')),
        polyline: canvas.querySelectorAll('polyline').length,
        rect: canvas.querySelectorAll('rect').length,
        circle: canvas.querySelectorAll('circle').length,
        line: canvas.querySelectorAll('line').length,
        text: canvas.querySelectorAll('text').length,
        phase,
        planMode: snap?.current?.mode ?? '',
      });
    };
    record();
    const observer = new MutationObserver(record);
    observer.observe(canvas, { subtree: true, childList: true, attributes: true, characterData: true });
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-live-sketch', 'data-canvas', 'data-stopped', 'data-mode'] });
    (window as any).__sketchFrameObserver = observer;
  });
}

async function openStage(context: any, app: { base: string }, events: any, options: { reducedMotion?: 'reduce' | 'no-preference' } = {}) {
  const contextOptions = options.reducedMotion
    ? { viewport: { width: 1280, height: 720 }, reducedMotion: options.reducedMotion }
    : { viewport: { width: 1280, height: 720 } };
  const stageContext = await context.browser().newContext(contextOptions);
  const page = await stageContext.newPage();
  instrumentPage(page, events, app.base);
  await page.goto(`${app.base}/stage`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#stage', { timeout: 5000 });
  await page.waitForFunction(() => document.body.dataset.link === 'live', null, { timeout: 5000 });
  await installFrameObserver(page);
  return { page, stageContext };
}

async function openDirector(page: any, app: { base: string }, events: any) {
  instrumentPage(page, events, app.base);
  await page.goto(`${app.base}/director#conversation`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#stop', { timeout: 5000 });
  await waitForText(page, '#link', /linked/);
}

async function goWorkspace(page: any, workspace: string) {
  const active = await page.getAttribute(`[data-workspace-link="${workspace}"]`, 'aria-current');
  if (active !== 'page') await page.click(`[data-workspace-link="${workspace}"]`);
  await page.waitForSelector(`[data-workspace="${workspace}"]:not([hidden])`, { timeout: 3000 });
}

async function snapshot(stagePage: any) {
  return stagePage.evaluate(() => (window as any).__liveSketch?.snapshot?.() ?? null);
}

async function frames(stagePage: any) {
  return stagePage.evaluate(() => (window as any).__sketchFrames ?? []);
}

async function waitForIdleFinal(stagePage: any, revision: number, timeout = 12000) {
  await stagePage.waitForFunction((expectedRevision: number) => {
    const snap = (window as any).__liveSketch?.snapshot?.();
    const canvas = document.querySelector('#canvas') as HTMLElement | null;
    return Boolean(
      snap
      && snap.queueLength === 0
      && snap.canonical.revision === expectedRevision
      && canvas
      && !canvas.hidden
      && canvas.querySelector('svg')
      && (document.body.dataset.liveSketch === 'idle' || document.body.dataset.liveSketch === 'final'),
    );
  }, revision, { timeout });
}

async function assertProjectorFit(stagePage: any, label: string) {
  const fit = await stagePage.evaluate(() => {
    const canvas = document.querySelector('#canvas') as HTMLElement | null;
    const svg = canvas?.querySelector('svg');
    if (!canvas || !svg) return null;
    const canvasRect = canvas.getBoundingClientRect();
    const svgRect = svg.getBoundingClientRect();
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      scrollWidth: document.documentElement.scrollWidth,
      canvasHidden: canvas.hidden,
      canvasRect: { left: canvasRect.left, top: canvasRect.top, right: canvasRect.right, bottom: canvasRect.bottom },
      svgRect: { left: svgRect.left, top: svgRect.top, right: svgRect.right, bottom: svgRect.bottom, width: svgRect.width, height: svgRect.height },
    };
  });
  assert.ok(fit, `${label}: stage canvas metrics missing`);
  assert.equal(fit.canvasHidden, false, `${label}: stage canvas must be visible`);
  assert.ok(fit.scrollWidth <= fit.innerWidth + 1, `${label}: projector page must not overflow horizontally`);
  assert.ok(fit.svgRect.width > 0 && fit.svgRect.height > 0, `${label}: drawing must have visible size`);
  assert.ok(fit.svgRect.left >= -1 && fit.svgRect.top >= -1 && fit.svgRect.right <= fit.innerWidth + 1 && fit.svgRect.bottom <= fit.innerHeight + 1, `${label}: drawing must fit inside the audience viewport`);
}

await runScenario('live-sketch-audience-progressive-controls', {}, async ({ app, context, events }) => {
  const conversationState = {
    showControlEnabled: true,
    audioOutput: 'off',
    speech: {},
    live: {
      status: 'disconnected',
      model: 'gpt-live-1.1',
      backendModel: 'gpt-live-1.1',
      generation: 'g7',
      sessionId: 'sess-live-sketch-ui',
      messages: [
        { role: 'user', content: 'Mocked live-sketch history: draw a feedback loop' },
        { role: 'assistant', content: 'Mocked live-sketch history: ready' },
      ],
      toolActivity: [],
      usage: {},
      metrics: {},
    },
  };
  const directorPage = await context.newPage();
  instrumentPage(directorPage, events, app.base);
  await directorPage.route('**/api/live-canvas/conversation/state', (route: any) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ conversation: conversationState }) }),
  );
  await openDirector(directorPage, app, events);
  const stage = await openStage(context, app, events);
  const stagePage = stage.page;
  await waitForText(directorPage, '#live-conv-messages', /Mocked live-sketch history/);

  // Authoring is enabled, but Preview is still the default.
  await postJson(app.base, '/api/stage/command', { type: 'mode', mode: 'discuss' });
  await directorPage.check('#live-authoring');
  await waitForText(directorPage, '#live-canvas-status', /authoring on/i);
  assert.equal(await directorPage.isDisabled('#live-sketch-start'), true, 'live sketch cannot start before Direct mode');

  // Pending previews stay director-only and never appear on the audience stage.
  const pending = await postJson(app.base, '/api/live-canvas/patch', {
    baseRevision: 0,
    requestId: 'ls-private-pending',
    ops: [{ op: 'add', element: { id: 'private-pending-label', kind: 'text', x: 80, y: 80, text: 'PRIVATE-PENDING-DRAFT-XYZ', size: 24 } }],
  });
  assert.equal(pending.status, 200);
  await waitForText(directorPage, '#live-canvas-summary', /Pending revision 1/);
  const pendingPublic = await api(app.base, '/api/stage/visual/live-sketch');
  assert.equal(pendingPublic.status, 404, 'pending preview is not public');
  assert.doesNotMatch(await pageText(stagePage), /PRIVATE-PENDING-DRAFT-XYZ/);
  assert.equal((await frames(stagePage)).length, 0, 'pending preview renders no audience frames');
  await directorPage.click('#live-reject');
  await waitForText(directorPage, '#live-canvas-summary', /No approved live canvas/);

  // Enable Direct + AI show actions, then explicitly start Live Sketch.
  await directorPage.check('#ai-control');
  await waitForText(directorPage, '#ai-control-status', /enabled/i);
  await directorPage.check('#live-direct');
  await waitForText(directorPage, '#live-canvas-status', /direct on/i);
  await directorPage.waitForFunction(() => (document.querySelector('#live-sketch-start') as HTMLButtonElement | null)?.disabled === false);
  await directorPage.fill('#live-conv-input', 'draft survives live sketch controls');
  await directorPage.click('#live-sketch-start');
  await waitForText(directorPage, '#live-sketch-status', /Live sketch active/);
  await stagePage.waitForFunction(() => (window as any).__liveSketch?.isEnabled?.() === true);

  // Two successive committed Direct patches draw a multi-shape diagram.
  const startedAt = Date.now();
  const firstPatch = await postJson(app.base, '/api/live-canvas/patch', {
    baseRevision: 0,
    requestId: 'ls-progressive-1',
    ops: [
      { op: 'add', element: { id: 'box-a', kind: 'rect', x: 80, y: 90, w: 230, h: 120, fill: 'accent' } },
      { op: 'add', element: { id: 'label-a', kind: 'text', x: 195, y: 245, text: 'Signal', size: 20, align: 'middle' } },
    ],
  });
  assert.equal(firstPatch.status, 200, JSON.stringify(firstPatch.body));
  await stagePage.waitForFunction(() => {
    const snap = (window as any).__liveSketch?.snapshot?.();
    return Boolean(snap && snap.current && snap.current.revision === 1);
  }, null, { timeout: 4000 });
  const secondPatch = await postJson(app.base, '/api/live-canvas/patch', {
    baseRevision: 1,
    requestId: 'ls-progressive-2',
    ops: [
      { op: 'add', element: { id: 'link-line', kind: 'line', x1: 310, y1: 150, x2: 480, y2: 150, stroke: 'ink', strokeWidth: 4 } },
      { op: 'add', element: { id: 'node-b', kind: 'circle', cx: 590, cy: 150, r: 70, fill: 'ok' } },
      { op: 'add', element: { id: 'label-b', kind: 'text', x: 590, y: 255, text: 'Meaning', size: 20, align: 'middle' } },
    ],
  });
  assert.equal(secondPatch.status, 200, JSON.stringify(secondPatch.body));
  await waitForIdleFinal(stagePage, 2);
  const drawDuration = Date.now() - startedAt;
  assert.ok(drawDuration > 250, `progressive drawing should take visible time, saw ${drawDuration}ms`);

  const captured = await frames(stagePage);
  const signatures = new Set(captured.map((frame: any) => frame.html));
  assert.ok(signatures.size >= 3, `expected at least three distinct intermediate audience frames, saw ${signatures.size}`);
  assert.ok(captured.some((frame: any) => frame.polyline > 0), 'intermediate frames must show actual outline strokes');
  assert.ok(captured.some((frame: any) => !frame.ids.includes('label-b')), 'labels appear after the shapes, not on the first frame');
  const finalFrame = captured[captured.length - 1];
  for (const id of ['box-a', 'label-a', 'link-line', 'node-b', 'label-b']) {
    assert.ok(finalFrame.ids.includes(id), `final audience frame missing ${id}`);
  }
  assert.equal(finalFrame.polyline, 0, 'final frame renders canonical primitives without transient outline polylines');
  assert.equal(await stagePage.evaluate(() => document.body.dataset.liveSketch), 'idle');

  const canonical = await stagePage.evaluate(async () => {
    const body = await fetch('/api/stage/visual/live-sketch', { cache: 'no-store' }).then((response) => response.json());
    const mod = await import('/visual.js');
    const expected = mod.renderVisual(body.document, { reducedMotion: false });
    const probe = document.createElement('div');
    probe.innerHTML = expected;
    return {
      equal: (document.querySelector('#canvas')?.innerHTML ?? '') === probe.innerHTML,
      revision: body.revision,
      liveSketchEnabled: body.liveSketch?.enabled === true,
    };
  });
  assert.equal(canonical.revision, 2);
  assert.equal(canonical.liveSketchEnabled, true);
  assert.equal(canonical.equal, true, 'final audience rendering must match the canonical Direct document exactly');
  await assertProjectorFit(stagePage, 'multi-shape final');

  // No replay on subsequent state updates.
  const framesBeforeIdleUpdate = await frames(stagePage);
  await directorPage.click('#mute');
  await directorPage.waitForFunction(() => document.querySelector('#mute')?.getAttribute('aria-pressed') === 'true');
  await directorPage.click('#mute');
  await directorPage.waitForFunction(() => document.querySelector('#mute')?.getAttribute('aria-pressed') === 'false');
  await stagePage.waitForTimeout(350);
  const framesAfterIdleUpdate = await frames(stagePage);
  assert.ok(framesAfterIdleUpdate.slice(framesBeforeIdleUpdate.length).every((frame: any) => frame.polyline === 0), 'idle state updates must not replay outline animation');
  assert.equal((await snapshot(stagePage)).queueLength, 0);

  // Pause holds the intermediate frame; resume continues; speed updates.
  await directorPage.selectOption('#live-sketch-speed', '0.5');
  await waitForText(directorPage, '#live-sketch-status', /0\.5×/);
  await stagePage.waitForFunction(() => (window as any).__liveSketch?.snapshot?.().control.speed === 0.5);
  const thirdPatch = await postJson(app.base, '/api/live-canvas/patch', {
    baseRevision: 2,
    requestId: 'ls-pause-3',
    ops: [
      { op: 'add', element: { id: 'pause-box', kind: 'rect', x: 760, y: 80, w: 220, h: 140, fill: 'sun' } },
      { op: 'add', element: { id: 'pause-label', kind: 'text', x: 870, y: 250, text: 'Paused beat', size: 20, align: 'middle' } },
    ],
  });
  assert.equal(thirdPatch.status, 200, JSON.stringify(thirdPatch.body));
  await stagePage.waitForFunction(() => {
    const snap = (window as any).__liveSketch?.snapshot?.();
    return Boolean(snap && snap.queueLength > 0 && snap.current && snap.current.revision === 3 && snap.current.index >= 1);
  }, null, { timeout: 5000 });
  await directorPage.click('#live-sketch-pause');
  await waitForText(directorPage, '#live-sketch-status', /paused/i);
  await stagePage.waitForFunction(() => (window as any).__liveSketch?.snapshot?.().control.paused === true);
  await stagePage.waitForTimeout(120);
  const pausedSnapshot = await snapshot(stagePage);
  const pausedHtml = await stagePage.evaluate(() => document.querySelector('#canvas')?.innerHTML ?? '');
  const pausedFrames = (await frames(stagePage)).length;
  const pausedShot = await screenshot(stagePage, 'audience-live-sketch-paused.png');
  await stagePage.waitForTimeout(500);
  assert.equal(await stagePage.evaluate(() => document.querySelector('#canvas')?.innerHTML ?? ''), pausedHtml, 'paused reveal must hold the current frame');
  assert.equal((await frames(stagePage)).length, pausedFrames, 'paused reveal must not emit additional frames');
  assert.ok(pausedSnapshot.queueLength > 0, 'paused queue is retained until resume');
  const pausedFit = await stagePage.evaluate(() => {
    const canvas = document.querySelector('#canvas') as HTMLElement | null;
    const svg = canvas?.querySelector('svg');
    if (!canvas || !svg) return null;
    const rect = svg.getBoundingClientRect();
    return { width: rect.width, height: rect.height, left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, innerWidth: window.innerWidth, innerHeight: window.innerHeight, hidden: canvas.hidden };
  });
  assert.ok(pausedFit && pausedFit.width > 0 && pausedFit.height > 0 && pausedFit.left >= -1 && pausedFit.right <= pausedFit.innerWidth + 1 && pausedFit.top >= -1 && pausedFit.bottom <= pausedFit.innerHeight + 1, 'paused intermediate drawing must fit the projector');

  await directorPage.click('#live-sketch-resume');
  await waitForText(directorPage, '#live-sketch-status', /Live sketch active/);
  await waitForIdleFinal(stagePage, 3);
  await assertProjectorFit(stagePage, 'resumed final');

  // Finish instantly settles a new patch to canonical state; speed is bounded by select options.
  const speedValues = await directorPage.$$eval('#live-sketch-speed option', (options: HTMLOptionElement[]) => options.map((option) => Number(option.value)));
  assert.deepEqual(speedValues, [0.5, 1, 2, 4]);
  await directorPage.selectOption('#live-sketch-speed', '4');
  await waitForText(directorPage, '#live-sketch-status', /4×/);
  await stagePage.waitForFunction(() => (window as any).__liveSketch?.snapshot?.().control.speed === 4);
  const fourthPatch = await postJson(app.base, '/api/live-canvas/patch', {
    baseRevision: 3,
    requestId: 'ls-finish-4',
    ops: [
      { op: 'add', element: { id: 'finish-circle', kind: 'circle', cx: 1100, cy: 150, r: 65, fill: 'danger' } },
      { op: 'add', element: { id: 'finish-label', kind: 'text', x: 1100, y: 250, text: 'Done', size: 20, align: 'middle' } },
    ],
  });
  assert.equal(fourthPatch.status, 200);
  await stagePage.waitForFunction(() => {
    const snap = (window as any).__liveSketch?.snapshot?.();
    return Boolean(snap && snap.queueLength > 0 && snap.current && snap.current.revision === 4);
  }, null, { timeout: 4000 });
  await directorPage.click('#live-sketch-finish');
  await waitForIdleFinal(stagePage, 4, 4000);
  const finishedIds = await stagePage.evaluate(() => [...document.querySelectorAll('#canvas [data-sketch-id]')].map((el) => el.getAttribute('data-sketch-id')));
  assert.ok(finishedIds.includes('finish-circle') && finishedIds.includes('finish-label'), 'Finish instantly must settle to the complete canonical document');
  await assertProjectorFit(stagePage, 'finished final');

  // Exit live sketch returns to normal Direct; start again for the STOP cancellation check.
  await directorPage.click('#live-sketch-exit');
  await waitForText(directorPage, '#live-sketch-status', /Preview mode/);
  await stagePage.waitForFunction(() => (window as any).__liveSketch?.snapshot?.().control.enabled === false);
  await directorPage.click('#live-sketch-start');
  await waitForText(directorPage, '#live-sketch-status', /Live sketch active/);
  await directorPage.selectOption('#live-sketch-speed', '0.5');
  await waitForText(directorPage, '#live-sketch-status', /0\.5×/);

  const fifthPatch = await postJson(app.base, '/api/live-canvas/patch', {
    baseRevision: 4,
    requestId: 'ls-stop-5',
    ops: [
      { op: 'add', element: { id: 'stop-box-1', kind: 'rect', x: 80, y: 300, w: 180, h: 70, fill: 'amber' } },
      { op: 'add', element: { id: 'stop-box-2', kind: 'rect', x: 300, y: 300, w: 180, h: 70, fill: 'amber' } },
      { op: 'add', element: { id: 'stop-label', kind: 'text', x: 280, y: 285, text: 'Emergency', size: 18, align: 'middle' } },
    ],
  });
  assert.equal(fifthPatch.status, 200);
  await stagePage.waitForFunction(() => {
    const snap = (window as any).__liveSketch?.snapshot?.();
    return Boolean(snap && snap.queueLength > 0 && snap.current && snap.current.revision === 5);
  }, null, { timeout: 4000 });
  await directorPage.click('#stop');
  await stagePage.waitForFunction(() => document.body.dataset.stopped === 'true');
  await stagePage.waitForFunction(() => (window as any).__liveSketch?.snapshot?.().queueLength === 0);
  const stopCanvasHidden = await stagePage.evaluate(() => (document.querySelector('#canvas') as HTMLElement).hidden);
  assert.equal(stopCanvasHidden, true, 'STOP hides the canvas immediately');
  const framesAtStop = (await frames(stagePage)).length;
  const snapshotAtStop = await snapshot(stagePage);
  await stagePage.waitForTimeout(450);
  assert.equal((await frames(stagePage)).length, framesAtStop, 'STOP cancels all in-flight reveal frames');
  assert.equal((await snapshot(stagePage)).queueLength, 0);
  assert.equal(snapshotAtStop.canonical.revision, 5);

  await directorPage.click('#clear');
  await stagePage.waitForFunction(() => document.body.dataset.stopped === 'false');
  await waitForIdleFinal(stagePage, 5, 6000);
  const afterClear = await stagePage.evaluate(() => ({
    ids: [...document.querySelectorAll('#canvas [data-sketch-id]')].map((el) => el.getAttribute('data-sketch-id')),
    polyline: document.querySelectorAll('#canvas polyline').length,
    liveSketch: document.body.dataset.liveSketch,
  }));
  for (const id of ['stop-box-1', 'stop-box-2', 'stop-label']) {
    assert.ok(afterClear.ids.includes(id), `cleared STOP must settle canonically with ${id}`);
  }
  assert.equal(afterClear.polyline, 0, 'clearing STOP must not replay outline strokes');
  const framesAfterClear = await frames(stagePage);
  assert.ok(framesAfterClear.slice(framesAtStop).every((frame: any) => frame.polyline === 0), 'no historical animation replay after clearing STOP');
  assert.equal((await snapshot(stagePage)).queueLength, 0);

  // No auto audio or provider calls occurred.
  const stageAudio = await stagePage.evaluate(() => ({
    speechPlayed: (window as any).__liveSpeech?.stats?.().played ?? 0,
    musicPlaying: (window as any).__music?.state?.playing === true,
    narrationPlaying: (window as any).__narration?.state?.playingSlide !== -1,
  }));
  assert.equal(stageAudio.speechPlayed, 0, 'live sketch must not play speech by itself');
  assert.equal(stageAudio.musicPlaying, false, 'live sketch must not start music');
  assert.equal(stageAudio.narrationPlaying, false, 'live sketch must not start narration');
  const forbidden = events.requests.filter((entry) =>
    /^POST \/api\/(sessions|live-canvas\/conversation\/(connect|message)|stage\/(narration\/control|music\/control))/.test(entry),
  );
  assert.deepEqual(forbidden, [], `live sketch controls must not call provider/audio endpoints: ${forbidden.join(', ')}`);

  // Draft, mocked chat history and session generation survive all controls and workspace changes.
  assert.equal(await directorPage.inputValue('#live-conv-input'), 'draft survives live sketch controls');
  await waitForText(directorPage, '#live-conv-messages', /Mocked live-sketch history: ready/);
  await waitForText(directorPage, '#live-conv-status', /generation g7/);
  await waitForText(directorPage, '#live-conv-status', /session sess-live-sketch-ui/);
  await goWorkspace(directorPage, 'show');
  await goWorkspace(directorPage, 'setup');
  await goWorkspace(directorPage, 'conversation');
  assert.equal(await directorPage.inputValue('#live-conv-input'), 'draft survives live sketch controls');
  await waitForText(directorPage, '#live-conv-messages', /Mocked live-sketch history: draw a feedback loop/);

  const finalShot = await screenshot(stagePage, 'audience-live-sketch-final.png');
  assert.deepEqual(events.pageErrors, [], `live sketch page errors: ${events.pageErrors.join('; ')}`);
  assert.deepEqual(events.consoleErrors, [], `live sketch console errors: ${events.consoleErrors.join('; ')}`);
  await stage.stageContext.close();
  return {
    screenshot: finalShot,
    detail: `audience observed ${signatures.size} distinct progressive frames; pause/resume, 0.5×/4× speed, finish instantly, exit/restart, STOP cancellation and clear-without-replay verified; final rendering matches canonical Direct; pending draft absent; draft/history/session preserved; no provider/audio calls`,
  };
});

await runScenario('live-sketch-large-patch-fallback', {}, async ({ app, context, events }) => {
  await postJson(app.base, '/api/stage/command', { type: 'mode', mode: 'discuss' });
  await postJson(app.base, '/api/live-canvas/authoring', { enabled: true });
  await postJson(app.base, '/api/live-canvas/direct', { enabled: true });
  const stage = await openStage(context, app, events);
  const stagePage = stage.page;
  const enabled = await postJson(app.base, '/api/live-canvas/live-sketch', { action: 'enable' });
  assert.equal(enabled.status, 200, JSON.stringify(enabled.body));
  await stagePage.waitForFunction(() => (window as any).__liveSketch?.isEnabled?.() === true);

  const ops = Array.from({ length: 16 }, (_, index) => ({
    op: 'add',
    element: {
      id: `bulk-${index}`,
      kind: 'rect',
      x: 30 + (index % 8) * 150,
      y: 60 + Math.floor(index / 8) * 160,
      w: 110,
      h: 90,
      fill: index % 2 === 0 ? 'accent' : 'ok',
    },
  }));
  const patch = await postJson(app.base, '/api/live-canvas/patch', { baseRevision: 0, requestId: 'ls-large-fallback', ops });
  assert.equal(patch.status, 200, JSON.stringify(patch.body));
  await waitForIdleFinal(stagePage, 1);
  const captured = await frames(stagePage);
  const signatures = new Set(captured.map((frame: any) => frame.html));
  assert.ok(signatures.size >= 3, `large patch fallback should reveal multiple audience frames, saw ${signatures.size}`);
  assert.ok(captured.some((frame: any) => frame.planMode === 'fallback'), 'stage must use the deterministic fallback reveal plan for a large single patch');
  assert.ok(captured.some((frame: any) => frame.ids.length < 16), 'an intermediate fallback frame reveals only part of the large patch');
  const finalIds = captured[captured.length - 1].ids;
  assert.equal(finalIds.length, 16);
  assert.ok(finalIds.includes('bulk-0') && finalIds.includes('bulk-15'));
  await assertProjectorFit(stagePage, 'large fallback final');
  assert.deepEqual(events.pageErrors, [], `large fallback page errors: ${events.pageErrors.join('; ')}`);
  await stage.stageContext.close();
  return { detail: `16-element single patch used fallback batching with ${signatures.size} distinct audience frames and canonical final` };
});

await runScenario('live-sketch-reduced-motion-instant', {}, async ({ app, context, events }) => {
  await postJson(app.base, '/api/stage/command', { type: 'mode', mode: 'discuss' });
  await postJson(app.base, '/api/live-canvas/authoring', { enabled: true });
  await postJson(app.base, '/api/live-canvas/direct', { enabled: true });
  const stage = await openStage(context, app, events, { reducedMotion: 'reduce' });
  const stagePage = stage.page;
  const enabled = await postJson(app.base, '/api/live-canvas/live-sketch', { action: 'enable' });
  assert.equal(enabled.status, 200);
  await stagePage.waitForFunction(() => (window as any).__liveSketch?.isEnabled?.() === true);
  const patch = await postJson(app.base, '/api/live-canvas/patch', {
    baseRevision: 0,
    requestId: 'ls-reduced-motion',
    ops: [
      { op: 'add', element: { id: 'rm-box', kind: 'rect', x: 120, y: 100, w: 240, h: 120, fill: 'accent' } },
      { op: 'add', element: { id: 'rm-circle', kind: 'circle', cx: 560, cy: 160, r: 70, fill: 'ok' } },
      { op: 'add', element: { id: 'rm-label', kind: 'text', x: 360, y: 275, text: 'Instant', size: 20, align: 'middle' } },
    ],
  });
  assert.equal(patch.status, 200);
  await waitForIdleFinal(stagePage, 1, 3000);
  const captured = await frames(stagePage);
  assert.equal(captured.length, 1, `reduced motion must render the final frame instantly without intermediate animation, saw ${captured.length}`);
  assert.equal(captured[0].polyline, 0);
  assert.ok(captured[0].ids.includes('rm-box') && captured[0].ids.includes('rm-circle') && captured[0].ids.includes('rm-label'));
  assert.deepEqual(events.pageErrors, [], `reduced motion page errors: ${events.pageErrors.join('; ')}`);
  await stage.stageContext.close();
  return { detail: 'prefers-reduced-motion rendered a single canonical final frame with no intermediate strokes' };
});

await browser.close();
const passed = results.filter((entry) => entry.status === 'passed').length;
const failed = results.filter((entry) => entry.status === 'failed').length;
const evidencePath = await writeEvidence('live-sketch-browser-evidence.json', {
  generatedAt: new Date().toISOString(),
  total: results.length,
  passed,
  failed,
  results,
});
console.log(`\nLive Sketch browser scenarios: ${passed}/${results.length} passed, ${failed} failed`);
console.log(`Evidence: ${evidencePath}`);
if (failed > 0) process.exit(1);
