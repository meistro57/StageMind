// Real Chromium media instrumentation check for silent audio preparation
// (Mission 010 / Phase B / issue #27).
//
// Instruments HTMLMediaElement.prototype.play/pause/load in an actual browser
// page and drives the shipped client/stage.js against a loopback fixture with
// narration and music assets. The wrapper records every attempted media call
// and can emulate browser promise rejection/deferral so race windows are
// exercised deterministically without producing sound.
//
// Run with the existing Playwright installation:
//   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/stage-audio-browser-check.ts

import assert from 'node:assert/strict';
import {
  launchChromium,
  postJson,
  screenshot,
  startDirectorFixture,
  writeEvidence,
} from './browser-check-helpers.ts';

const results: Array<{ name: string; status: 'passed' | 'failed'; screenshot?: string; detail: string; mediaCalls?: unknown[] }> = [];
const { browser } = await launchChromium();

async function instrument(page: any) {
  await page.addInitScript(() => {
    const calls: any[] = [];
    (window as any).__mediaCalls = calls;
    (window as any).__mediaMode = 'resolve';
    (window as any).__deferred = [];
    const originalPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function patchedPlay(this: HTMLMediaElement) {
      const entry = {
        kind: 'play',
        tag: this.tagName,
        src: this.src || this.getAttribute('src') || '',
        paused: this.paused,
        mode: (window as any).__mediaMode,
        at: Date.now(),
      };
      calls.push(entry);
      if ((window as any).__mediaMode === 'reject') {
        const error = new Error('playback refused by simulated autoplay policy');
        error.name = 'NotAllowedError';
        return Promise.reject(error);
      }
      if ((window as any).__mediaMode === 'defer') {
        return new Promise<void>((resolve, reject) => {
          (window as any).__deferred.push({ resolve, reject, src: entry.src });
        });
      }
      return Promise.resolve();
    } as typeof HTMLMediaElement.prototype.play;
    const originalPause = HTMLMediaElement.prototype.pause;
    HTMLMediaElement.prototype.pause = function patchedPause(this: HTMLMediaElement) {
      calls.push({ kind: 'pause', tag: this.tagName, src: this.src || '', at: Date.now() });
      return originalPause.call(this);
    };
    const originalLoad = HTMLMediaElement.prototype.load;
    HTMLMediaElement.prototype.load = function patchedLoad(this: HTMLMediaElement) {
      calls.push({ kind: 'load', tag: this.tagName, src: this.src || '', at: Date.now() });
      return originalLoad.call(this);
    };
  });
}

async function runScenario(
  name: string,
  fn: (ctx: { app: Awaited<ReturnType<typeof startDirectorFixture>>; page: any; context: any }) => Promise<{ screenshot?: string; detail: string }>,
) {
  const app = await startDirectorFixture({ withProduction: true, withNarration: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (error: Error) => pageErrors.push(error.message));
  await instrument(page);
  try {
    const outcome = await fn({ app, page, context });
    assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join('; ')}`);
    const mediaCalls = await page.evaluate(() => (window as any).__mediaCalls ?? []);
    results.push({ name, status: 'passed', ...(outcome.screenshot ? { screenshot: outcome.screenshot } : {}), detail: outcome.detail, mediaCalls });
    console.log(`PASS ${name} — ${outcome.detail}`);
  } catch (error) {
    results.push({ name, status: 'failed', detail: (error as Error).stack ?? String(error) });
    console.error(`FAIL ${name}:\n${(error as Error).stack ?? error}`);
  } finally {
    await context.close();
    await app.close();
  }
}

async function openStage(page: any, app: { base: string }) {
  await page.goto(`${app.base}/stage`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#title')?.textContent === 'Opening');
  await page.waitForSelector('#audio-prep', { state: 'attached' });
  await page.waitForFunction(() => (window as any).__music?.state?.available === true);
  await page.waitForFunction(() => (window as any).__narration?.state?.enabled === true);
}

async function prepareAudio(page: any) {
  await page.mouse.click(24, 24);
  await page.waitForFunction(() => (window as any).__narration?.state?.unlocked === true);
  await page.waitForFunction(() => !document.querySelector('#audio-prep'));
}

async function mediaCalls(page: any) {
  return page.evaluate(() => ((window as any).__mediaCalls ?? []).slice());
}

async function playCalls(page: any, includes?: string) {
  const calls = await mediaCalls(page);
  return calls.filter((call: any) => call.kind === 'play' && (!includes || String(call.src).includes(includes)));
}

async function musicState(page: any) {
  return page.evaluate(() => ({ ...(window as any).__music.state }));
}

async function narrationState(page: any) {
  return page.evaluate(() => {
    const state = (window as any).__narration.state;
    return {
      enabled: state.enabled,
      unlocked: state.unlocked,
      playingSlide: state.playingSlide,
      muted: state.muted,
      stopped: state.stopped,
      mode: state.mode,
      slide: state.slide,
    };
  });
}

async function stageCommand(app: { base: string }, command: unknown) {
  const response = await postJson(app.base, '/api/stage/command', command);
  assert.equal(response.status, 200, `stage command ${JSON.stringify(command)} failed: ${JSON.stringify(response.body)}`);
  return response;
}

async function waitForCondition(page: any, fn: () => boolean, label: string, timeout = 5000) {
  try {
    await page.waitForFunction(fn, null, { timeout });
  } catch {
    throw new Error(`timed out waiting for ${label}`);
  }
}

async function waitForSseSubscriber(app: { bus: { subscribers(): number } }, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (app.bus.subscribers() === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(app.bus.subscribers() > 0, 'audience SSE connection did not reconnect');
}

// --- 1. Fresh page preparation, duplicate gestures, reconnect --------------

await runScenario('phase-b-fresh-prep-duplicate-and-reconnect', async ({ app, page }) => {
  await openStage(page, app);
  assert.equal(await page.textContent('#slide-no'), '1 / 2');
  const preparedMusic = await musicState(page);
  assert.equal(preparedMusic.available, true);
  assert.equal(await page.locator('#audio-prep').count(), 1);
  assert.equal((await mediaCalls(page)).length, 0, 'fresh page load must make zero media calls');

  await prepareAudio(page);
  assert.deepEqual(await mediaCalls(page), [], 'preparation gesture must make zero media calls');
  const afterPrepMusic = await musicState(page);
  assert.equal(afterPrepMusic.requested, false);
  assert.equal(afterPrepMusic.playing, false);
  assert.equal((await narrationState(page)).playingSlide, -1);

  // Duplicate gestures after the one-time prompt was consumed are no-ops.
  await page.mouse.click(40, 40);
  await page.dispatchEvent('body', 'pointerdown');
  await page.waitForTimeout(100);
  assert.deepEqual(await mediaCalls(page), [], 'duplicate preparation gestures must not call play()');
  assert.equal(await page.locator('#audio-prep').count(), 0);

  // Browser focus hydration + SSE reconnect frames must not initiate audio.
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  app.bus.closeAll();
  await page.waitForFunction(() => document.body.dataset.link === 'lost', null, { timeout: 4000 }).catch(() => undefined);
  await page.waitForFunction(() => document.body.dataset.link === 'live', null, { timeout: 7000 });
  await waitForSseSubscriber(app);
  await page.waitForTimeout(250);
  assert.deepEqual(await mediaCalls(page), [], 'focus hydration and SSE reconnect must make zero media calls');
  assert.equal((await narrationState(page)).playingSlide, -1);
  assert.equal((await musicState(page)).playing, false);

  // Full browser reconnect (new document reload): fresh hydration and a new
  // gesture still make zero playback attempts.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#title')?.textContent === 'Opening');
  await page.waitForSelector('#audio-prep', { state: 'attached' });
  assert.deepEqual(await mediaCalls(page), [], 'reloaded document must make zero media calls');
  await prepareAudio(page);
  assert.deepEqual(await mediaCalls(page), [], 'preparation after browser reload must make zero media calls');

  const shot = await screenshot(page, 'stage-audio-fresh-prep.png');
  return { screenshot: shot, detail: 'fresh load, duplicate prep gestures, focus hydration, SSE reconnect and full browser reload produced zero play() calls' };
});

// --- 2. Queued music, explicit playback, STOP/mute/private/blackout --------

await runScenario('phase-b-queued-music-and-authorized-playback', async ({ app, page }) => {
  await openStage(page, app);
  // A play command arriving before preparation is refused/invalidated, not
  // queued for later playback.
  const queued = await postJson(app.base, '/api/stage/music/control', { action: 'play' });
  assert.equal(queued.status, 200, JSON.stringify(queued.body));
  await page.waitForTimeout(200);
  assert.equal((await musicState(page)).requested, false, 'pre-prep play request must not remain queued');
  assert.equal((await playCalls(page)).length, 0, 'pre-prep play command must not call play()');

  // Even a stray requested flag is cleared by the preparation gesture.
  await page.evaluate(() => {
    (window as any).__music.state.requested = true;
    (window as any).__music.state.playing = false;
  });
  await prepareAudio(page);
  await page.waitForTimeout(100);
  assert.equal((await musicState(page)).requested, false);
  assert.equal((await playCalls(page)).length, 0, 'preparation must not start queued music');

  // Explicit authorized playback after preparation works.
  await postJson(app.base, '/api/stage/music/control', { action: 'play' });
  await waitForCondition(page, () => (window as any).__music.state.playing === true, 'explicit music playback');
  assert.equal((await playCalls(page, 'bed.audio')).length, 1);

  // STOP stops, clears the request, and recovery does not resume it.
  await stageCommand(app, { type: 'emergency-stop' });
  await waitForCondition(page, () => (window as any).__music.state.playing === false && (window as any).__music.state.requested === false, 'STOP music cancellation');
  assert.equal((await playCalls(page)).length, 1, 'STOP must not add playback attempts');
  await stageCommand(app, { type: 'clear-emergency' });
  await page.waitForTimeout(200);
  assert.equal((await playCalls(page)).length, 1, 'clearing STOP must not auto-restart music');
  await postJson(app.base, '/api/stage/music/control', { action: 'play' });
  await waitForCondition(page, () => (window as any).__music.state.playing === true, 'explicit post-recovery playback');
  assert.equal((await playCalls(page)).length, 2);

  // Mute/unmute cancels and does not auto-resume; explicit play works.
  await stageCommand(app, { type: 'toggle-mute' });
  await waitForCondition(page, () => (window as any).__music.state.playing === false && (window as any).__music.state.requested === false, 'mute music cancellation');
  await stageCommand(app, { type: 'toggle-mute' });
  await page.waitForTimeout(200);
  assert.equal((await playCalls(page)).length, 2, 'unmute must not auto-restart music');
  await postJson(app.base, '/api/stage/music/control', { action: 'play' });
  await waitForCondition(page, () => (window as any).__music.state.playing === true, 'explicit post-unmute playback');
  assert.equal((await playCalls(page)).length, 3);

  // Private mode (blackout + mute) and blackout mode both cancel without resume.
  await stageCommand(app, { type: 'private' });
  await waitForCondition(page, () => (window as any).__music.state.playing === false && (window as any).__music.state.requested === false, 'private mode cancellation');
  await stageCommand(app, { type: 'present' });
  await page.waitForTimeout(200);
  assert.equal((await playCalls(page)).length, 3, 'leaving private mode must not auto-start music');
  await postJson(app.base, '/api/stage/music/control', { action: 'play' });
  await waitForCondition(page, () => (window as any).__music.state.playing === true, 'explicit post-private playback');
  assert.equal((await playCalls(page)).length, 4);
  await stageCommand(app, { type: 'mode', mode: 'blackout' });
  await waitForCondition(page, () => (window as any).__music.state.playing === false && (window as any).__music.state.requested === false, 'blackout mode cancellation');
  await stageCommand(app, { type: 'mode', mode: 'slides' });
  await page.waitForTimeout(200);
  assert.equal((await playCalls(page)).length, 4, 'returning to slides must not auto-start music');
  await postJson(app.base, '/api/stage/music/control', { action: 'play' });
  await waitForCondition(page, () => (window as any).__music.state.playing === true, 'explicit post-blackout playback');
  assert.equal((await playCalls(page)).length, 5);

  const shot = await screenshot(page, 'stage-audio-authorized-playback.png');
  return {
    screenshot: shot,
    detail: 'queued pre-prep request invalidated; explicit plays preserved; STOP/mute/private/blackout cancellation never auto-resumed; 5 legitimate play() calls',
  };
});

// --- 3. Rejected playback promises and late resolves -----------------------

await runScenario('phase-b-rejected-promises-and-stale-resolves', async ({ app, page }) => {
  await openStage(page, app);
  await prepareAudio(page);

  // Reject the explicit music play promise: one attempt, dropped, no retry.
  await page.evaluate(() => { (window as any).__mediaMode = 'reject'; });
  await postJson(app.base, '/api/stage/music/control', { action: 'play' });
  await waitForCondition(page, () => (window as any).__music.state.problem === 'audio locked' && (window as any).__music.state.requested === false, 'rejected music playback');
  assert.equal((await playCalls(page, 'bed.audio')).length, 1);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  app.bus.closeAll();
  await page.waitForFunction(() => document.body.dataset.link === 'lost', null, { timeout: 4000 }).catch(() => undefined);
  await page.waitForFunction(() => document.body.dataset.link === 'live', null, { timeout: 7000 });
  await waitForSseSubscriber(app);
  await page.waitForTimeout(250);
  assert.equal((await playCalls(page, 'bed.audio')).length, 1, 'rejected music promise must not be retried on reconnect');

  // A later explicit play succeeds once playback is accepted.
  await page.evaluate(() => { (window as any).__mediaMode = 'resolve'; });
  await postJson(app.base, '/api/stage/music/control', { action: 'play' });
  await waitForCondition(page, () => (window as any).__music.state.playing === true, 'music play after resolve');
  assert.equal((await playCalls(page, 'bed.audio')).length, 2);
  await postJson(app.base, '/api/stage/music/control', { action: 'stop' });

  // Rejected narration playback is reported and not retried automatically.
  await page.evaluate(() => { (window as any).__mediaMode = 'reject'; });
  const narrationPlay = await postJson(app.base, '/api/stage/narration/control', { action: 'play' });
  assert.equal(narrationPlay.status, 200, JSON.stringify(narrationPlay.body));
  await page.waitForFunction(() => document.body.dataset.narrationEvent === 'blocked');
  assert.equal((await playCalls(page, 'narration/0.audio')).length, 1);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForTimeout(250);
  assert.equal((await playCalls(page, 'narration/0.audio')).length, 1, 'rejected narration must not be retried');
  assert.equal((await narrationState(page)).playingSlide, -1);

  // Explicit narration play succeeds after the browser accepts promises.
  await page.evaluate(() => { (window as any).__mediaMode = 'resolve'; });
  await postJson(app.base, '/api/stage/narration/control', { action: 'play' });
  await page.waitForFunction(() => (window as any).__narration.state.playingSlide === 0);
  assert.equal((await playCalls(page, 'narration/0.audio')).length, 2);
  await postJson(app.base, '/api/stage/narration/control', { action: 'stop' });

  // A deferred resolve arriving after STOP must not leave music playing.
  await page.evaluate(() => { (window as any).__mediaMode = 'defer'; });
  const beforeDeferred = (await playCalls(page, 'bed.audio')).length;
  await postJson(app.base, '/api/stage/music/control', { action: 'play' });
  await page.waitForFunction(() => (window as any).__deferred.length >= 1);
  assert.equal((await playCalls(page, 'bed.audio')).length, beforeDeferred + 1);
  await stageCommand(app, { type: 'emergency-stop' });
  await waitForCondition(page, () => (window as any).__music.state.requested === false && (window as any).__music.state.playing === false, 'STOP while play pending');
  await page.evaluate(() => {
    const deferred = (window as any).__deferred;
    for (const entry of deferred.splice(0)) entry.resolve();
  });
  await page.waitForTimeout(120);
  assert.equal((await musicState(page)).playing, false, 'late resolve after STOP must not mark music playing');
  assert.equal((await musicState(page)).requested, false);
  await stageCommand(app, { type: 'clear-emergency' });
  await page.evaluate(() => { (window as any).__mediaMode = 'resolve'; });
  await postJson(app.base, '/api/stage/music/control', { action: 'play' });
  await waitForCondition(page, () => (window as any).__music.state.playing === true, 'explicit play after deferred STOP recovery');
  assert.equal((await musicState(page)).playing, true);

  const shot = await screenshot(page, 'stage-audio-rejected-promises.png');
  return {
    screenshot: shot,
    detail: 'rejected music/narration promises reported once and not retried; explicit retries worked; late resolve after STOP could not mark music playing; post-recovery explicit play works',
  };
});

await browser.close();
const passed = results.filter((entry) => entry.status === 'passed').length;
const failed = results.filter((entry) => entry.status === 'failed').length;
const evidencePath = await writeEvidence('stage-audio-browser-evidence.json', {
  generatedAt: new Date().toISOString(),
  total: results.length,
  passed,
  failed,
  results,
});
console.log(`\nStage audio browser scenarios: ${passed}/${results.length} passed, ${failed} failed`);
console.log(`Evidence: ${evidencePath}`);
if (failed > 0) process.exit(1);
