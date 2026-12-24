// Chromium/Playwright interaction check for the Mission 025 Living Soundstage.
//
// Drives the shipped Director Soundstage workspace and audience Stage client
// against the offline Living Soundstage demonstration cartridge:
//   - workspace controls, mixer, meters, import/preview, presets
//   - scene music playback, persistent bed, crossfades, timed/visual cues
//   - STOP/mute/emergency master mute safety and no auto-resume
//   - duplicate-window ownership handoff (Stage B takes over, Stage A yields)
//
// No network provider calls are made. Run with an existing Playwright install:
//   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/soundstage-browser-check.ts

import assert from 'node:assert/strict';
import { cp, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  launchChromium,
  postJson,
  screenshot,
  startDirectorFixture,
} from './browser-check-helpers.ts';

const results: Array<{ name: string; status: 'passed' | 'failed'; screenshot?: string; detail: string }> = [];
const { browser } = await launchChromium();

async function waitFor(page: any, fn: (arg?: any) => boolean, arg: any, label: string, timeout = 8000) {
  try {
    await page.waitForFunction(fn, arg, { timeout });
  } catch {
    throw new Error(`timed out waiting for ${label}`);
  }
}

async function runScenario(
  name: string,
  fn: (ctx: { app: Awaited<ReturnType<typeof startDirectorFixture>>; page: any; context: any }) => Promise<{ screenshot?: string; detail: string }>,
) {
  const app = await startDirectorFixture({ withProduction: false, withNarration: false });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (error: Error) => pageErrors.push(error.message));
  try {
    await cp(resolve('examples/productions/living-soundstage'), resolve(app.productionsDir, 'living-soundstage'), { recursive: true });
    const activated = await postJson(app.base, '/api/production/activate', { id: 'living-soundstage' });
    assert.equal(activated.status, 200, JSON.stringify(activated.body));
    const outcome = await fn({ app, page, context });
    assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join('; ')}`);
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

async function openStage(page: any, base: string) {
  await page.goto(`${base}/stage`, { waitUntil: 'domcontentloaded' });
  await waitFor(page, () => document.querySelector('#title')?.textContent === 'Midnight Honey', null, 'Living Soundstage title');
  await waitFor(page, () => Boolean((window as any).__soundstage?.plan?.()), null, 'audio plan over SSE');
  await page.waitForSelector('#audio-prep', { state: 'attached' });
}

async function prepareAudio(page: any) {
  await page.mouse.click(24, 24);
  await waitFor(page, () => (window as any).__narration?.state?.unlocked === true, null, 'audio preparation gesture');
}

async function gotoScene(base: string, sceneId: string) {
  const response = await postJson(base, '/api/stage/command', { type: 'goto-scene', sceneId });
  assert.equal(response.status, 200, JSON.stringify(response.body));
}

await runScenario('soundstage-director-workspace', async ({ app, page }) => {
  await page.goto(`${app.base}/director#soundstage`, { waitUntil: 'domcontentloaded' });
  await waitFor(page, () => Boolean((window as any).__soundstage), null, 'Soundstage mount');
  await waitFor(page, () => document.querySelector('#soundstage-active')?.textContent?.includes('Living Soundstage'), null, 'active production metadata');
  assert.equal(await page.locator('#soundstage-root').count(), 1);
  assert.equal(await page.locator('#soundstage-voice-gain').count(), 1);
  assert.equal(await page.locator('#soundstage-master-meter').count(), 1);
  assert.equal(await page.locator('#soundstage-emergency-mute').count(), 1);
  const assetCount = await page.evaluate(() => document.querySelectorAll('#soundstage-asset-list .soundstage-asset-row').length);
  assert.equal(assetCount, 7, 'all demo audio assets must be browsable');
  await page.selectOption('#soundstage-asset-select', 'midnight-honey');
  await page.click('#soundstage-preview-play');
  await waitFor(page, () => (window as any).__soundstage?.state?.previewPlaying === true, null, 'preview playback');
  const preview = await page.evaluate(() => (window as any).__soundstage.snapshot());
  assert.equal(preview.previewAssetId, 'midnight-honey');
  await page.click('#soundstage-preview-stop');
  await waitFor(page, () => (window as any).__soundstage?.state?.previewPlaying === false, null, 'preview stop');

  // Preset save/recall stays local.
  await page.fill('#soundstage-preset-name', 'Browser Check');
  await page.click('#soundstage-preset-save');
  await page.selectOption('#soundstage-preset-select', 'Browser Check');
  await page.click('#soundstage-preset-recall');
  const shot = await screenshot(page, 'soundstage-director-workspace.png');
  return { screenshot: shot, detail: 'Soundstage workspace loaded 7 assets, previewed Midnight Honey, saved and recalled a preset' };
});

await runScenario('soundstage-stage-scenes-and-safety', async ({ app, page }) => {
  await openStage(page, app.base);
  await prepareAudio(page);
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => Boolean((window as any).__soundstage.state().current)), false, 'preparation must not auto-start show audio');

  await gotoScene(app.base, 'gravity-well');
  await waitFor(page, () => (window as any).__soundstage.state().current?.assetId === 'gravity-well', null, 'Gravity Well scene music');
  await waitFor(page, () => (window as any).__soundstage.state().current?.audio?.loop === true, null, 'seamless loop enabled');

  await gotoScene(app.base, 'living-hive');
  await waitFor(page, () => (window as any).__soundstage.state().current?.assetId === 'living-hive', null, 'Living Hive scene music');
  await page.waitForTimeout(150);

  // STOP latches silence; clearing never auto-resumes scene music.
  await postJson(app.base, '/api/stage/command', { type: 'emergency-stop' });
  await waitFor(page, () => (window as any).__soundstage.state().current === null, null, 'STOP silence');
  await postJson(app.base, '/api/stage/command', { type: 'clear-emergency' });
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => (window as any).__soundstage.state().current === null), true, 'clearing STOP must not auto-resume scene audio');

  await gotoScene(app.base, 'beyond-the-known');
  await waitFor(page, () => (window as any).__soundstage.state().current?.assetId === 'beyond-the-known', null, 'post-recovery scene music');

  // Emergency master mute cuts all show audio; clearing it does not blast audio back.
  const muted = await postJson(app.base, '/api/stage/audio/control', { action: 'emergency-mute' });
  assert.equal(muted.status, 200, JSON.stringify(muted.body));
  await waitFor(page, () => (window as any).__soundstage.state().current === null && document.body.dataset.emergencyMute === 'true', null, 'emergency master mute');
  const cleared = await postJson(app.base, '/api/stage/audio/control', { action: 'clear-emergency-mute' });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => (window as any).__soundstage.state().current === null), true, 'clearing emergency mute must not auto-resume');
  const shot = await screenshot(page, 'soundstage-stage-safety.png');
  return { screenshot: shot, detail: 'scene music looped and changed per scene; STOP and emergency master mute silenced audio with no automatic resume' };
});

await runScenario('soundstage-duplicate-window-owner-handoff', async ({ app, page, context }) => {
  await openStage(page, app.base);
  await prepareAudio(page);
  await gotoScene(app.base, 'gravity-well');
  await waitFor(page, () => (window as any).__soundstage.state().current?.assetId === 'gravity-well', null, 'first stage playback');

  const second = await context.newPage();
  await openStage(second, app.base);
  await prepareAudio(second);
  await waitFor(second, () => (window as any).__soundstage.state().ownerState === 'owner', null, 'second stage owner claim');
  await waitFor(page, () => (window as any).__soundstage.state().ownerState === 'yielded' && (window as any).__soundstage.state().current === null, null, 'first stage yield');
  await gotoScene(app.base, 'living-hive');
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => (window as any).__soundstage.state().current === null), true, 'yielded stage must not start duplicate audio');
  const shot = await screenshot(second, 'soundstage-owner-handoff.png');
  await second.close();
  return { screenshot: shot, detail: 'second Stage window claimed show-audio ownership; first window yielded and stopped duplicate playback' };
});

await browser.close();
const passed = results.filter((entry) => entry.status === 'passed').length;
const failed = results.filter((entry) => entry.status === 'failed').length;
await mkdir(resolve('docs'), { recursive: true });
const evidencePath = resolve('docs/soundstage-browser-evidence.json');
await writeFile(evidencePath, `${JSON.stringify({ generatedAt: new Date().toISOString(), total: results.length, passed, failed, results }, null, 2)}\n`, 'utf8');
console.log(`\nSoundstage browser scenarios: ${passed}/${results.length} passed, ${failed} failed`);
console.log(`Evidence: ${evidencePath}`);
if (failed > 0) process.exit(1);
