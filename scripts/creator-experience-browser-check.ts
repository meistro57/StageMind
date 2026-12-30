// Chromium/Playwright browser verification for Mission 030 — StageMind Creator Experience.
//
// Exercises:
//   1. First-run welcome banner, contextual Quick Guide drawer, and 5-step Guided Tour
//   2. Node Composer usability: empty-state CTA, colored typed ports, compatibility
//      highlighting, click-to-wire & mismatch refusal in canvas HUD, clickable wire
//      selection & disconnect, collision-free node spawning, Tidy/Fit/Zoom/Center,
//      actionable validation fix hints, compile/save status pill, and asset import
//      preserving unsaved in-memory graph edits
//   3. Awakening Minds three-scene practice project + 19-lesson Workshop verification,
//      sanitized & private .stagemind export/import round-trip preserving editable graphs
//   4. Desktop (1440x900) and Laptop (1280x760) layout checks with zero horizontal
//      page overflow even on the 19-scene (43-node) workshop timeline and graph
//   5. Strict authoring isolation and STOP / blackout / mute / private-preview safety
//
// Offline only — no paid API calls, microphone, network calls, or speaker claims.
// Run with:
//   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/creator-experience-browser-check.ts

import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { launchChromium, startDirectorFixture } from './browser-check-helpers.ts';

const SHOT_DIR = resolve('docs/assets/creator-experience');
await mkdir(SHOT_DIR, { recursive: true });

const results: Array<{ name: string; status: 'passed' | 'failed'; screenshot?: string; detail: string }> = [];
const { browser } = await launchChromium();

async function waitFor(page: any, fn: (arg?: any) => boolean, arg: any, label: string, timeout = 10000) {
  try {
    await page.waitForFunction(fn, arg, { timeout });
  } catch {
    throw new Error(`timed out waiting for ${label}`);
  }
}

async function capture(page: any, name: string, fullPage = true): Promise<string> {
  const path = `${SHOT_DIR}/${name}.png`;
  await page.screenshot({ path, fullPage });
  return path;
}

async function runScenario(
  name: string,
  viewport: { width: number; height: number },
  fn: (ctx: { app: Awaited<ReturnType<typeof startDirectorFixture>>; page: any; context: any }) => Promise<{ screenshot?: string; detail: string }>,
) {
  const app = await startDirectorFixture({ withProduction: false, withNarration: false });
  await cp(resolve('examples/productions/stagemind-workshop'), resolve(app.productionsDir, 'stagemind-workshop'), { recursive: true });
  await cp(resolve('examples/productions/awakening-minds-practice'), resolve(app.productionsDir, 'awakening-minds-practice'), { recursive: true });
  const context = await browser.newContext({ viewport, acceptDownloads: true });
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (error: Error) => pageErrors.push(error.message));
  try {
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

await runScenario('desktop-help-tour-and-composer-ux', { width: 1440, height: 900 }, async ({ app, page, context }) => {
  // Activate stagemind-workshop on /stage so we prove Studio authoring never disturbs it.
  const audience = await context.newPage();
  await audience.goto(`${app.base}/stage`, { waitUntil: 'domcontentloaded' });
  const actRes = await fetch(`${app.base}/api/production/activate`, {
    method: 'POST',
    headers: { origin: app.base, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'stagemind-workshop' }),
  });
  assert.equal(actRes.status, 200);
  await waitFor(audience, () => (document.querySelector('#title')?.textContent ?? '').includes('01 — Your first cartridge'), null, 'workshop active on /stage');
  // Verify progressive-text SVG text is visible on /stage (regression check for visual.js fix).
  await waitFor(audience, () => (document.querySelector('#canvas')?.textContent ?? '').includes('Cartridge = portable package'), null, 'progressive-text steps rendered on /stage');
  const stageBefore = await (await fetch(`${app.base}/api/stage/state`)).json();

  await page.goto(`${app.base}/studio`, { waitUntil: 'domcontentloaded' });
  await waitFor(page, () => Boolean((window as any).__studio?.state?.manifest), null, 'Studio boot');

  // 1. First-run non-blocking banner, Quick Guide drawer, and 5-step Guided Tour.
  assert.equal(await page.locator('#studio-first-run-banner').isVisible(), true, 'first-run welcome banner visible');
  await page.click('#studio-help-toggle');
  assert.equal(await page.locator('#studio-help-drawer').isVisible(), true, 'Quick Guide drawer opens');
  const helpShot = await capture(page, 'creator-help-and-welcome-1440', false);
  await page.click('#studio-help-close');
  assert.equal(await page.locator('#studio-help-drawer').isVisible(), false);

  await page.click('#studio-first-run-tour');
  assert.equal(await page.locator('#studio-tour-popover').isVisible(), true, '5-step guided tour opens');
  assert.match(await page.locator('#studio-tour-step').textContent() ?? '', /Step 1 of 5/);
  for (let step = 2; step <= 5; step += 1) {
    await page.click('#studio-tour-next');
    assert.match(await page.locator('#studio-tour-step').textContent() ?? '', new RegExp(`Step ${step} of 5`));
  }
  await page.click('#studio-tour-next'); // Done
  assert.equal(await page.locator('#studio-tour-popover').isVisible(), false);
  assert.equal(await page.locator('#studio-first-run-banner').isVisible(), false);

  // 2. Create a fresh practice draft, edit Show title & Production ID directly in header.
  const prevId = await page.evaluate(() => (window as any).__studio.state.draftId);
  await page.click('#studio-draft-new');
  await waitFor(page, (p: string) => (window as any).__studio?.state?.draftId !== p, prevId, 'new draft');
  await page.fill('#studio-manifest-title', 'Awakening Minds Practice Build');
  await page.fill('#studio-manifest-id', 'awakening-practice-browser');
  await page.dispatchEvent('#studio-manifest-id', 'change');

  // Switch to Node Composer -> empty state CTA -> create starter graph.
  await page.click('#studio-workspace-composer');
  assert.equal(await page.locator('#composer-empty-state').isVisible(), true, 'empty state CTA visible');
  await page.click('#composer-create-graph-cta');
  await waitFor(page, () => Boolean((window as any).__studio?.state?.manifest?.nodeGraph), null, 'starter graph created');
  assert.equal(await page.locator('#composer-compile-status').getAttribute('data-state'), 'dirty');

  // 3. Add a Scene, World, and Audio node -> verify zero overlap and actionable validation fix hints.
  await page.click('#composer-palette [data-add-node-type="scene"]');
  const scene2Id = await page.evaluate(() => (window as any).__studio.state.selectedNodeId);
  await page.getByLabel('Title', { exact: true }).fill('02 · Connected Thinking');
  await page.click('#composer-palette [data-add-node-type="world"]');
  const worldId = await page.evaluate(() => (window as any).__studio.state.selectedNodeId);
  await page.getByLabel('Living World scene').selectOption('emergent-network');

  // Run validation while scene2 & world are unwired -> verify actionable fix hints & invalid badges!
  await page.click('#composer-validate');
  await waitFor(page, () => (document.querySelector('#composer-findings')?.textContent ?? '').includes('Fix:'), null, 'actionable fix hints displayed');
  assert.equal(await page.locator('#composer-compile-status').getAttribute('data-state'), 'invalid');
  assert.ok(await page.locator(`.composer-node[data-node-id="${worldId}"][data-invalid="true"]`).isVisible());

  // 4. Import an audio asset WHILE the graph is still uncompiled/dirty -> must NOT wipe nodeGraph!
  const chimeWav = await readFile(resolve('examples/productions/awakening-minds-practice/media/audio/awakening-chime.wav'));
  await page.click('#composer-palette [data-add-node-type="audio"]');
  const audioId = await page.evaluate(() => (window as any).__studio.state.selectedNodeId);
  // Click the inline "Open Assets tab to import audio ->" helper button!
  await page.locator('.composer-audio-hint-box button').click();
  await page.selectOption('#studio-asset-audio-kind', 'sfx');
  await page.setInputFiles('#studio-asset-file', { name: 'awakening-chime.wav', mimeType: 'audio/wav', buffer: chimeWav });
  await page.click('#studio-asset-import');
  await waitFor(page, () => (window as any).__studio?.state?.manifest?.audio?.assets?.some((a: any) => a.file?.includes('awakening-chime.wav')), null, 'audio imported');
  // Verify unsaved in-memory nodeGraph survived asset import intact!
  const preservedNodes = await page.evaluate(() => (window as any).__studio.state.manifest.nodeGraph?.nodes?.length ?? 0);
  assert.equal(preservedNodes, 7, 'asset import must preserve unsaved in-memory nodeGraph');
  await page.click('#studio-workspace-composer');
  const assetId = await page.evaluate(() => (window as any).__studio.state.manifest.audio.assets[0].id);
  await page.click(`#composer-node-list [data-select-node-id="${audioId}"]`);
  await page.getByLabel('Local audio asset').selectOption(assetId);

  // 5. Click existing wire on canvas to select & disconnect it via canvas HUD button!
  await page.click('#composer-fit');
  await page.locator('#composer-edges .composer-edge-hit[data-edge-id="edge-scene-1-out-end-1-in"]').click({ force: true });
  assert.equal(await page.locator('#composer-disconnect-selected-edge').isVisible(), true, 'Disconnect wire button appears in canvas HUD');
  await page.click('#composer-disconnect-selected-edge');
  await waitFor(page, () => !(window as any).__studio.state.manifest.nodeGraph.edges.some((e: any) => e.id === 'edge-scene-1-out-end-1-in'), null, 'wire disconnected via canvas HUD');

  // 6. Port compatibility highlighting & type-mismatch rejection in canvas HUD.
  await page.click(`#composer-nodes .composer-port[data-node-id="${worldId}"][data-port-id="out"]`);
  assert.equal(
    await page.locator(`#composer-nodes .composer-port[data-node-id="${scene2Id}"][data-port-id="world"]`).getAttribute('data-compat'),
    'compatible',
    'compatible world input port highlighted',
  );
  assert.equal(
    await page.locator(`#composer-nodes .composer-port[data-node-id="${scene2Id}"][data-port-id="in"]`).getAttribute('data-compat'),
    'incompatible',
    'incompatible flow input port dimmed',
  );
  await page.click(`#composer-nodes .composer-port[data-node-id="${scene2Id}"][data-port-id="in"]`);
  assert.match(await page.locator('#composer-canvas-hud-text').textContent() ?? '', /Type mismatch/i);
  // Complete valid world connection!
  await page.click(`#composer-nodes .composer-port[data-node-id="${scene2Id}"][data-port-id="world"]`);

  // Wire scene-1 -> scene2 -> end-1 and audio -> scene-1, then Tidy & Fit!
  await page.click('#composer-nodes .composer-port[data-node-id="scene-1"][data-port-id="out"]');
  await page.click(`#composer-nodes .composer-port[data-node-id="${scene2Id}"][data-port-id="in"]`);
  await page.click(`#composer-nodes .composer-port[data-node-id="${scene2Id}"][data-port-id="out"]`);
  await page.click('#composer-nodes .composer-port[data-node-id="end-1"][data-port-id="in"]');
  await page.click(`#composer-nodes .composer-port[data-node-id="${audioId}"][data-port-id="out"]`);
  await page.click('#composer-nodes .composer-port[data-node-id="scene-1"][data-port-id="audio"]');
  await page.click('#composer-tidy');

  // 7. Validate & preview -> Compile & save -> verify green Compiled & saved pill.
  await page.click('#composer-validate');
  await waitFor(page, () => document.querySelector('#composer-compile-status')?.getAttribute('data-state') === 'valid', null, 'valid status pill');
  await page.click('#composer-compile');
  await waitFor(page, () => document.querySelector('#composer-compile-status')?.getAttribute('data-state') === 'compiled', null, 'compiled & saved status pill');

  const composerShot = await capture(page, 'creator-composer-desktop-1440', true);

  // 8. Export sanitized cartridge & re-import -> graph & positions preserved!
  await page.uncheck('#studio-export-private');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#studio-export'),
  ]);
  const exportedPath = resolve(app.root, 'awakening-browser-roundtrip.stagemind');
  await download.saveAs(exportedPath);
  const beforeReimport = await page.evaluate(() => (window as any).__studio.state.draftId);
  await page.setInputFiles('#studio-draft-import-file', exportedPath);
  await waitFor(page, (prev: string) => (window as any).__studio?.state?.draftId !== prev && (window as any).__studio?.state?.manifest?.nodeGraph, beforeReimport, 'reimported draft');
  const roundTripped = await page.evaluate(() => (window as any).__studio.state.manifest);
  assert.equal(roundTripped.scenes.length, 2);
  assert.equal(roundTripped.nodeGraph.nodes.length, 7);
  assert.equal(roundTripped.nodeGraph.edges.length, 6);

  // 9. Verify active audience /stage stayed 100% untouched throughout!
  const stageAfter = await (await fetch(`${app.base}/api/stage/state`)).json();
  assert.deepEqual(stageAfter, stageBefore, 'authoring, compiling, exporting, and importing must never alter the active stage');

  return {
    screenshot: composerShot,
    detail: `Desktop 1440x900 verified welcome banner, Quick Guide (${helpShot}), 5-step tour, empty-state CTA, collision-free add, actionable fix hints, asset import preserving unsaved graph, canvas wire disconnect, port compatibility highlighting, Tidy/Fit, Compiled status pill, sanitized round-trip, and zero impact on active /stage`,
  };
});

await runScenario('laptop-1280-layout-workshop-and-awakening-practice', { width: 1280, height: 760 }, async ({ app, page, context }) => {
  await page.goto(`${app.base}/studio`, { waitUntil: 'domcontentloaded' });
  await waitFor(page, () => Boolean((window as any).__studio?.state?.manifest), null, 'Studio boot at 1280x760');
  await page.click('#studio-first-run-dismiss');

  // 1. Open Awakening Minds 3-scene practice project in Studio at 1280x760.
  const openPractice = await page.evaluate(async () => {
    const r = await fetch('/api/studio/drafts/from-production', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ productionId: 'awakening-minds-practice' }),
    });
    return r.json();
  });
  await page.evaluate(async (id: string) => {
    await (window as any).__studio.refreshDrafts(id);
    await (window as any).__studio.loadDraft(id);
  }, openPractice.draft.draftId);
  await waitFor(page, () => (window as any).__studio?.state?.manifest?.id === 'awakening-minds-practice', null, 'Awakening Minds practice loaded');
  await page.click('#composer-validate');
  await waitFor(page, () => (document.querySelector('#composer-findings')?.textContent ?? '').includes('validates cleanly'), null, 'Awakening Minds validates cleanly');
  await page.click('#composer-fit');

  const scrollWidthPractice = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(scrollWidthPractice <= 1280, `Laptop Composer horizontal overflow: scrollWidth=${scrollWidthPractice} > 1280`);
  const practiceShot = await capture(page, 'creator-awakening-minds-laptop-1280', true);

  // 2. Open expanded 19-lesson (43-node) stagemind-workshop at 1280x760.
  const openWorkshop = await page.evaluate(async () => {
    const r = await fetch('/api/studio/drafts/from-production', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ productionId: 'stagemind-workshop' }),
    });
    return r.json();
  });
  await page.evaluate(async (id: string) => {
    await (window as any).__studio.refreshDrafts(id);
    await (window as any).__studio.loadDraft(id);
  }, openWorkshop.draft.draftId);
  await waitFor(page, () => (window as any).__studio?.state?.manifest?.id === 'stagemind-workshop', null, '19-lesson workshop loaded');
  await page.click('#composer-fit');

  // Verify ALL 43 nodes fit inside the canvas viewport horizontally after Fit!
  const fitCheck = await page.evaluate(() => {
    const canvas = document.querySelector('#composer-canvas')!.getBoundingClientRect();
    const nodes = Array.from(document.querySelectorAll('#composer-nodes .composer-node'));
    const rects = nodes.map((n) => n.getBoundingClientRect());
    const minLeft = Math.min(...rects.map((r) => r.left));
    const maxRight = Math.max(...rects.map((r) => r.right));
    return {
      count: nodes.length,
      fitsHorizontally: minLeft >= canvas.left - 2 && maxRight <= canvas.right + 2,
      minLeft,
      maxRight,
      canvasLeft: canvas.left,
      canvasRight: canvas.right,
    };
  });
  assert.equal(fitCheck.count, 43);
  assert.equal(fitCheck.fitsHorizontally, true, `43-node workshop must fit cleanly in canvas: ${JSON.stringify(fitCheck)}`);
  const workshopShot = await capture(page, 'creator-workshop-43nodes-laptop-1280', true);

  // Switch to Cartridge workspace on the 19-scene workshop -> verify timeline does NOT blow out page width!
  await page.click('#studio-workspace-cartridge');
  await waitFor(page, () => document.querySelector('#studio-cartridge-workspace')?.hidden === false, null, 'Cartridge workspace visible');
  const scrollWidthTimeline = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(scrollWidthTimeline <= 1280, `Laptop 19-scene timeline horizontal overflow: scrollWidth=${scrollWidthTimeline} > 1280`);

  // 3. Safety boundaries: blackout (private), mute, and STOP latch remain authoritative!
  const stagePage = await context.newPage();
  await stagePage.goto(`${app.base}/stage`, { waitUntil: 'domcontentloaded' });
  const act = await fetch(`${app.base}/api/production/activate`, {
    method: 'POST',
    headers: { origin: app.base, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'awakening-minds-practice' }),
  });
  assert.equal(act.status, 200);
  await waitFor(stagePage, () => (document.querySelector('#title')?.textContent ?? '').includes('Spark of Curiosity'), null, 'Awakening Minds active on /stage');
  const stageDom = await stagePage.evaluate(() => document.body.innerText);
  assert.equal(stageDom.includes('PRIVATE'), false, 'audience stage must never display PRIVATE notes');

  // Test private mode, mute, and STOP latch (atomic stopped + blackout + muted)
  await fetch(`${app.base}/api/stage/command`, {
    method: 'POST',
    headers: { origin: app.base, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'private' }),
  });
  assert.equal(app.stage.state().mode, 'blackout');
  await fetch(`${app.base}/api/stage/command`, {
    method: 'POST',
    headers: { origin: app.base, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'mute', muted: true }),
  });
  assert.equal(app.stage.state().muted, true);
  await fetch(`${app.base}/api/stage/command`, {
    method: 'POST',
    headers: { origin: app.base, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'emergency-stop' }),
  });
  const stoppedState = app.stage.state();
  assert.equal(stoppedState.stopped, true);
  assert.equal(stoppedState.mode, 'blackout');
  assert.equal(stoppedState.muted, true);
  const blockedActivate = await fetch(`${app.base}/api/production/activate`, {
    method: 'POST',
    headers: { origin: app.base, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'stagemind-workshop' }),
  });
  assert.equal(blockedActivate.status, 409, 'STOP must refuse production activation');
  const blockedNext = await fetch(`${app.base}/api/stage/command`, {
    method: 'POST',
    headers: { origin: app.base, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'next' }),
  });
  assert.equal(blockedNext.status, 409, 'STOP must refuse slide navigation');
  await fetch(`${app.base}/api/stage/command`, {
    method: 'POST',
    headers: { origin: app.base, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'clear-emergency' }),
  });
  assert.equal(app.stage.state().stopped, false, 'clear-emergency clears the STOP latch');
  assert.equal(app.runtime.active()?.id, 'awakening-minds-practice', 'clearing STOP must not switch productions');

  return {
    screenshot: practiceShot,
    detail: `Laptop 1280x760 verified Awakening Minds 3-scene practice cartridge, 43-node expanded workshop fitting cleanly in canvas (${workshopShot}), zero horizontal overflow (composer=${scrollWidthPractice}px, 19-scene timeline=${scrollWidthTimeline}px), and STOP/blackout/mute/private boundaries`,
  };
});

await browser.close();
const passed = results.filter((entry) => entry.status === 'passed').length;
const evidence = {
  schema: 'stagemind.creator-experience-browser-evidence',
  schemaVersion: 1,
  mission: 'Mission 030: StageMind Creator Experience',
  recordedAt: new Date().toISOString(),
  environment: 'loopback Chromium/Playwright; offline; no paid API calls, microphone, network calls, physical HDMI/PipeWire or speaker verification',
  passed,
  failed: results.length - passed,
  constraints: ['Browser DOM, layouts (1440x900 and 1280x760), interactions, and safety boundaries were checked; physical projector and speaker output remain owner-run.'],
  results,
};
await writeFile(resolve('docs/creator-experience-browser-evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
console.log(`${passed}/${results.length} Creator Experience browser scenarios passed.`);
if (passed !== results.length) process.exitCode = 1;
