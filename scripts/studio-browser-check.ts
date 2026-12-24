// Chromium/Playwright interaction check for the Mission 026 Cartridge Studio.
//
// Drives the shipped /studio workspace against the offline demonstration
// cartridge "The Curiosity Engine: Studio Edition":
//   - workspace layout, scene navigator, live preview and inspector
//   - immediate preview edits isolated from the live stage
//   - timeline clip drag/trim, waveform previews, transport clock
//   - save/undo/redo, asset import, offline AI simulation
//   - isolated rehearsal mode with clock, notes, upcoming cues and log
//
// No network provider calls, microphone, physical HDMI or GPT-Live live checks.
// Run with an existing Playwright installation:
//   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/studio-browser-check.ts

import assert from 'node:assert/strict';
import { cp, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { launchChromium, startDirectorFixture } from './browser-check-helpers.ts';

const results: Array<{ name: string; status: 'passed' | 'failed'; screenshot?: string; detail: string }> = [];
const { browser } = await launchChromium();

async function waitFor(page: any, fn: (arg?: any) => boolean, arg: any, label: string, timeout = 10000) {
  try {
    await page.waitForFunction(fn, arg, { timeout });
  } catch {
    throw new Error(`timed out waiting for ${label}`);
  }
}

async function capture(page: any, name: string): Promise<string> {
  const dir = resolve('docs/assets/cartridge-studio');
  await mkdir(dir, { recursive: true });
  const path = `${dir}/${name}.png`;
  await page.screenshot({ path, fullPage: true });
  return path;
}

async function runScenario(
  name: string,
  fn: (ctx: { app: Awaited<ReturnType<typeof startDirectorFixture>>; page: any; context: any }) => Promise<{ screenshot?: string; detail: string }>,
) {
  const app = await startDirectorFixture({ withProduction: false, withNarration: false });
  const context = await browser.newContext({ viewport: { width: 1560, height: 1000 } });
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (error: Error) => pageErrors.push(error.message));
  try {
    await cp(resolve('examples/productions/curiosity-engine-studio'), resolve(app.productionsDir, 'curiosity-engine-studio'), { recursive: true });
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

await runScenario('studio-authoring-workspace', async ({ app, page }) => {
  await page.goto(`${app.base}/studio`, { waitUntil: 'domcontentloaded' });
  await waitFor(page, () => Boolean((window as any).__studio?.state?.manifest), null, 'Studio boot and draft load');
  assert.equal(await page.locator('#studio-scene-list').count(), 1);
  assert.equal(await page.locator('#studio-timeline-tracks').count(), 1);
  assert.equal(await page.locator('#studio-preview-stage').count(), 1);
  assert.equal(await page.locator('#studio-tab-scene').count(), 1);
  assert.ok((await page.locator('#studio-inspector-ai').count()) === 1);

  // Open the demonstration cartridge as an isolated draft.
  await page.click('#studio-draft-from-production');
  await waitFor(page, () => (window as any).__studio?.state?.manifest?.id === 'curiosity-engine-studio', null, 'demo cartridge draft');
  await waitFor(page, () => (window as any).__studio?.state?.manifest?.scenes?.length === 8, null, 'eight scenes');
  assert.equal(await page.locator('#studio-scene-list .studio-scene-item').count(), 8);
  const stageBefore = await page.evaluate(async () => (await fetch('/api/stage/state')).json());

  // Select a scene and edit its title; preview updates immediately.
  await page.click('#studio-scene-list [data-scene-id="workshop"]');
  await waitFor(page, () => document.querySelector('#studio-preview-title')?.textContent === 'Workshop: Make It Yours', null, 'workshop preview');
  await page.fill('#studio-scene-title', 'Workshop: Your Studio');
  await waitFor(page, () => document.querySelector('#studio-preview-title')?.textContent === 'Workshop: Your Studio', null, 'immediate preview title');
  await page.fill('#studio-scene-notes', 'Edited presenter note in Studio.');
  await page.waitForTimeout(150);
  const stageAfterPreviewEdit = await page.evaluate(async () => (await fetch('/api/stage/state')).json());
  assert.deepEqual(stageAfterPreviewEdit, stageBefore, 'preview edits must not move the live stage');

  // Drag a timeline cue and trim its end; the timeline updates locally.
  const clip = page.locator('#studio-timeline-tracks .studio-clip[data-clip-id="studio-ai-workshop"]');
  await clip.scrollIntoViewIfNeeded();
  const box = await clip.boundingBox();
  assert.ok(box);
  const beforeStart = await page.evaluate(() => {
    const cue = (window as any).__studio.state.manifest.studio.cues.find((entry: any) => entry.id === 'studio-ai-workshop');
    return cue.startMs;
  });
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 90, box.y + box.height / 2, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(100);
  const afterStart = await page.evaluate(() => {
    const cue = (window as any).__studio.state.manifest.studio.cues.find((entry: any) => entry.id === 'studio-ai-workshop');
    return cue.startMs;
  });
  assert.ok(afterStart > beforeStart, 'dragging a clip must move its cue start');
  const endHandle = clip.locator('.studio-clip-handle-end');
  const handleBox = await endHandle.boundingBox();
  assert.ok(handleBox);
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(handleBox.x + handleBox.width / 2 + 45, handleBox.y + handleBox.height / 2, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(100);
  const afterDuration = await page.evaluate(() => {
    const cue = (window as any).__studio.state.manifest.studio.cues.find((entry: any) => entry.id === 'studio-ai-workshop');
    return cue.durationMs;
  });
  assert.ok(afterDuration >= 3200, 'trimming the clip end must update its duration');
  assert.ok(await page.locator('#studio-timeline-tracks .studio-waveform').count() > 0, 'audio waveform previews must render');

  // Transport uses an authoritative clock and scrubs.
  await page.click('#studio-transport-play');
  await page.waitForTimeout(260);
  const elapsed = await page.evaluate(() => (window as any).__studio.clock.position());
  assert.ok(elapsed > 100, 'transport clock advances with wall time');
  await page.click('#studio-transport-pause');

  // Save and undo/redo.
  await page.click('#studio-save');
  await waitFor(page, () => document.querySelector('#studio-dirty')?.dataset?.dirty === 'false', null, 'saved draft state');
  await page.click('#studio-undo');
  await waitFor(page, () => (window as any).__studio?.state?.manifest?.scenes?.find((scene: any) => scene.id === 'workshop')?.title !== 'Workshop: Your Studio', null, 'undo restored title');
  await page.click('#studio-redo');
  await waitFor(page, () => (window as any).__studio?.state?.manifest?.scenes?.find((scene: any) => scene.id === 'workshop')?.title === 'Workshop: Your Studio', null, 'redo restored title');
  assert.deepEqual(await page.evaluate(async () => (await fetch('/api/stage/state')).json()), stageBefore, 'save/undo/redo must not move the live stage');

  // Local asset import and preview.
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 42, 42, 42, 42]);
  await page.click('#studio-tab-assets');
  await page.setInputFiles('#studio-asset-file', { name: 'studio-check.png', mimeType: 'image/png', buffer: png });
  await page.click('#studio-asset-import');
  await waitFor(page, () => Array.from(document.querySelectorAll('.studio-asset-card')).some((card) => card.textContent?.includes('media/images/studio-check.png')), null, 'asset imported');

  // Offline AI configuration simulation.
  await page.click('#studio-tab-ai');
  await page.fill('#studio-ai-prompt', 'go to next scene');
  await page.click('#studio-ai-validate');
  assert.match(await page.locator('#studio-ai-validation').textContent() ?? '', /valid offline/);
  await page.click('#studio-ai-simulate');
  await waitFor(page, () => (document.querySelector('#studio-ai-result')?.textContent ?? '').includes('"simulated": true'), null, 'offline AI simulation result');
  const aiText = await page.locator('#studio-ai-result').textContent() ?? '';
  assert.match(aiText, /"network": false/);
  assert.match(aiText, /"paid": false/);

  const shot = await capture(page, 'studio-authoring-workspace');
  return { screenshot: shot, detail: 'Studio authored the demo cartridge in isolation: scene edit previewed immediately, clip drag/trim and waveform rendered, save/undo/redo, asset import and offline AI simulation all worked without moving the live stage' };
});

await runScenario('studio-rehearsal-isolation', async ({ app, page }) => {
  await page.goto(`${app.base}/studio`, { waitUntil: 'domcontentloaded' });
  await waitFor(page, () => Boolean((window as any).__studio?.state?.manifest), null, 'Studio boot');
  await page.click('#studio-draft-from-production');
  await waitFor(page, () => (window as any).__studio?.state?.manifest?.id === 'curiosity-engine-studio', null, 'demo draft');
  const stageBefore = await page.evaluate(async () => (await fetch('/api/stage/state')).json());

  await page.click('#studio-mode-rehearse');
  await waitFor(page, () => document.querySelector('#studio-rehearsal-panel')?.hidden === false, null, 'rehearsal panel visible');
  await page.selectOption('#studio-rehearsal-mode', 'timed');
  await page.click('#studio-rehearsal-start');
  await waitFor(page, () => Boolean((window as any).__studio?.state?.rehearsal?.snapshot), null, 'rehearsal snapshot');
  await page.waitForTimeout(350);
  const clockText = await page.locator('#studio-rehearsal-clock').textContent();
  assert.match(clockText ?? '', /\d\d:\d\d\.\d/);
  assert.match(await page.locator('#studio-rehearsal-scene').textContent() ?? '', /Signal in the Static|timed/);
  assert.match(await page.locator('#studio-rehearsal-notes').textContent() ?? '', /Open with the room quiet/);
  assert.ok(await page.locator('#studio-rehearsal-upcoming li').count() > 0, 'upcoming cues populate');
  assert.match(await page.locator('#studio-rehearsal-mixer').textContent() ?? '', /Curiosity Studio/);

  await page.click('#studio-rehearsal-next');
  await waitFor(page, () => (window as any).__studio?.state?.rehearsal?.snapshot?.sceneId === 'pattern', null, 'manual rehearsal next scene');
  await page.click('#studio-rehearsal-pause');
  await waitFor(page, () => (window as any).__studio?.state?.rehearsal?.snapshot?.playing === false, null, 'rehearsal paused');
  await page.fill('#studio-rehearsal-ai-prompt', 'next');
  await page.click('#studio-rehearsal-ai-run');
  await waitFor(page, () => (document.querySelector('#studio-rehearsal-ai-output')?.textContent ?? '').includes('"simulated": true'), null, 'rehearsal AI simulation');
  await page.waitForTimeout(100);
  assert.ok(await page.locator('#studio-rehearsal-log li').count() > 0, 'rehearsal event log records activity');
  assert.deepEqual(await page.evaluate(async () => (await fetch('/api/stage/state')).json()), stageBefore, 'rehearsal must remain isolated from the live stage');

  await page.click('#studio-rehearsal-stop');
  const shot = await capture(page, 'studio-rehearsal-isolation');
  return { screenshot: shot, detail: 'Rehearsal ran on an authoritative server clock with notes, upcoming cues, mixer monitor, simulated AI and event log while the live stage state stayed identical' };
});

await browser.close();
const passed = results.filter((entry) => entry.status === 'passed').length;
const evidence = {
  mission: '026-cartridge-studio',
  recordedAt: new Date().toISOString(),
  environment: 'loopback Chromium/Playwright; offline; no paid API calls, microphone, physical HDMI or live GPT-Live',
  passed,
  failed: results.length - passed,
  results,
};
await mkdir(resolve('docs/assets/cartridge-studio'), { recursive: true });
await writeFile(resolve('docs/studio-browser-evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
console.log(`${passed}/${results.length} Cartridge Studio browser scenarios passed.`);
if (passed !== results.length) process.exitCode = 1;
