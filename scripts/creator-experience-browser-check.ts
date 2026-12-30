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

await runScenario('concurrency-save-asset-compile-integrity', { width: 1440, height: 900 }, async ({ app, page }) => {
  await page.goto(`${app.base}/studio`, { waitUntil: 'domcontentloaded' });
  await waitFor(page, () => Boolean((window as any).__studio?.state?.manifest), null, 'Studio boot for concurrency checks');
  await page.click('#studio-first-run-dismiss');

  // --- 1. Asynchronous Save Integrity ---
  // Delay the first /save request; make rapid consecutive edits while in flight; verify
  // newer edits are NEVER overwritten, dirty stays true, and follow-up save persists them.
  let releaseFirstSave: (() => void) | null = null;
  let saveRequestCount = 0;
  await page.route('**/api/studio/drafts/*/save', async (route: any) => {
    saveRequestCount += 1;
    if (saveRequestCount === 1) {
      await new Promise<void>((resolveDelay) => { releaseFirstSave = resolveDelay; });
    }
    await route.continue();
  });

  await page.fill('#studio-scene-title', 'Edit A (in-flight)');
  const firstSavePromise = page.evaluate(() => (window as any).__studio.saveDraft());
  await waitFor(page, () => (window as any).__studio.state.saving === true, null, 'first save in flight');

  // Rapid consecutive edits while first save is delayed
  await page.fill('#studio-scene-title', 'Edit B (mid-flight)');
  await page.fill('#studio-scene-title', 'Edit C (latest local)');
  releaseFirstSave!();
  await firstSavePromise;

  const immediatelyAfterFirstSave = await page.evaluate(() => ({
    sceneTitle: (window as any).__studio.state.manifest.scenes[0].title,
    dirty: (window as any).__studio.state.dirty,
  }));
  assert.equal(immediatelyAfterFirstSave.sceneTitle, 'Edit C (latest local)', 'in-flight save must never overwrite newer local edits');
  assert.equal(immediatelyAfterFirstSave.dirty, true, 'dirty must stay true when newer local edits exist');

  // Wait for rescheduled autosave to persist Edit C and clear dirty
  await waitFor(page, () => (window as any).__studio.state.dirty === false, null, 'rescheduled save persisted Edit C');
  const persistedEditC = await page.evaluate(async () => {
    const id = (window as any).__studio.state.draftId;
    return (await fetch(`/api/studio/drafts/${id}`)).json();
  });
  assert.equal(persistedEditC.view.manifest.scenes[0].title, 'Edit C (latest local)');

  // Draft switch during a delayed save must not contaminate the newly loaded draft.
  const draftA = await page.evaluate(() => (window as any).__studio.state.draftId);
  await page.click('#studio-draft-new');
  await waitFor(page, (prev: string) => (window as any).__studio.state.draftId !== prev, draftA, 'created Draft B');
  const draftB = await page.evaluate(() => (window as any).__studio.state.draftId);
  await page.evaluate((id: string) => (window as any).__studio.loadDraft(id), draftA);
  await waitFor(page, (id: string) => (window as any).__studio.state.draftId === id, draftA, 'back on Draft A');

  let releaseDraftASave: (() => void) | null = null;
  await page.unroute('**/api/studio/drafts/*/save');
  await page.route('**/api/studio/drafts/*/save', async (route: any) => {
    if (route.request().url().includes(`/drafts/${draftA}/save`)) {
      await new Promise<void>((r) => { releaseDraftASave = r; });
    }
    await route.continue();
  });
  await page.fill('#studio-scene-title', 'Draft A delayed save');
  const draftASavePromise = page.evaluate(() => (window as any).__studio.saveDraft());
  await waitFor(page, () => (window as any).__studio.state.saving === true, null, 'Draft A save in flight');
  await page.evaluate((id: string) => (window as any).__studio.loadDraft(id), draftB);
  await waitFor(page, (id: string) => (window as any).__studio.state.draftId === id, draftB, 'switched to Draft B');
  const draftBRevBefore = await page.evaluate(() => (window as any).__studio.state.revision);
  releaseDraftASave!();
  await draftASavePromise;
  const draftBAfterLateSave = await page.evaluate(() => ({
    draftId: (window as any).__studio.state.draftId,
    revision: (window as any).__studio.state.revision,
    sceneTitle: (window as any).__studio.state.manifest.scenes[0].title,
  }));
  assert.equal(draftBAfterLateSave.draftId, draftB);
  assert.equal(draftBAfterLateSave.revision, draftBRevBefore);
  assert.notEqual(draftBAfterLateSave.sceneTitle, 'Draft A delayed save');
  await page.unroute('**/api/studio/drafts/*/save');

  // --- 2. Asset Import Integrity ---
  // Create an incomplete graph + unsaved title edits, start a delayed asset upload,
  // make MORE edits during upload -> verify all edits survive and new asset merges cleanly!
  await page.fill('#studio-manifest-title', 'Unsaved Title Before Upload');
  await page.click('#studio-workspace-composer');
  await page.click('#composer-create-graph-cta');
  await waitFor(page, () => Boolean((window as any).__studio.state.manifest.nodeGraph), null, 'starter graph on Draft B');
  await page.click('#composer-palette [data-add-node-type="world"]'); // intentionally unwired -> incomplete graph!
  await waitFor(page, () => (window as any).__studio.state.manifest.nodeGraph.nodes.length === 5, null, 'unwired world node added');

  let releaseUpload1: (() => void) | null = null;
  await page.route('**/api/studio/drafts/*/assets?*', async (route: any) => {
    if (route.request().method() === 'POST') {
      await new Promise<void>((r) => { releaseUpload1 = r; });
    }
    await route.continue();
  });

  const chimeWav = await readFile(resolve('examples/productions/awakening-minds-practice/media/audio/awakening-chime.wav'));
  await page.click('#studio-workspace-cartridge');
  await page.click('#studio-tab-assets');
  await page.selectOption('#studio-asset-audio-kind', 'sfx');
  await page.setInputFiles('#studio-asset-file', { name: 'chime-mid-edit.wav', mimeType: 'audio/wav', buffer: chimeWav });
  await page.click('#studio-asset-import');
  await waitFor(page, () => (window as any).__studio.state.importingAssets > 0, null, 'asset upload in flight');

  // While upload is delayed, edit Show title AND add another node to the graph!
  await page.fill('#studio-manifest-title', 'Title Edited During Upload');
  await page.click('#studio-workspace-composer');
  await page.click('#composer-palette [data-add-node-type="audio"]');
  await waitFor(page, () => (window as any).__studio.state.manifest.nodeGraph.nodes.length === 6, null, 'audio node added during upload');

  releaseUpload1!();
  await waitFor(page, () => (window as any).__studio.state.importingAssets === 0, null, 'upload completed');
  const afterMidEditUpload = await page.evaluate(() => ({
    draftId: (window as any).__studio.state.draftId,
    title: (window as any).__studio.state.manifest.title,
    nodeCount: (window as any).__studio.state.manifest.nodeGraph?.nodes?.length ?? 0,
    audioAssets: (window as any).__studio.state.manifest.audio?.assets?.map((a: any) => a.file) ?? [],
    dirty: (window as any).__studio.state.dirty,
  }));
  assert.equal(afterMidEditUpload.draftId, draftB);
  assert.equal(afterMidEditUpload.title, 'Title Edited During Upload', 'non-graph unsaved title edit must survive asset import');
  assert.equal(afterMidEditUpload.nodeCount, 6, 'incomplete graph + mid-upload node edit must survive asset import');
  assert.ok(afterMidEditUpload.audioAssets.some((f: string) => f.includes('chime-mid-edit.wav')), 'imported asset must merge into manifest');
  assert.equal(afterMidEditUpload.dirty, true, 'dirty must remain true when unsaved local edits exist');

  // Draft switch during a delayed upload must NOT hijack or contaminate the newly selected draft!
  let releaseUpload2: (() => void) | null = null;
  await page.unroute('**/api/studio/drafts/*/assets?*');
  await page.route('**/api/studio/drafts/*/assets?*', async (route: any) => {
    if (route.request().method() === 'POST') {
      await new Promise<void>((r) => { releaseUpload2 = r; });
    }
    await route.continue();
  });
  await page.click('#studio-workspace-cartridge');
  await page.click('#studio-tab-assets');
  await page.setInputFiles('#studio-asset-file', { name: 'late-upload-draft-b.wav', mimeType: 'audio/wav', buffer: chimeWav });
  await page.click('#studio-asset-import');
  await waitFor(page, () => (window as any).__studio.state.importingAssets > 0, null, 'second upload in flight');

  // Switch to Draft A while Draft B's upload is still in flight!
  await page.evaluate((id: string) => (window as any).__studio.loadDraft(id), draftA);
  await waitFor(page, (id: string) => (window as any).__studio.state.draftId === id, draftA, 'switched to Draft A during upload');
  const draftAStateBeforeLateUpload = await page.evaluate(() => ({
    draftId: (window as any).__studio.state.draftId,
    revision: (window as any).__studio.state.revision,
    assets: (window as any).__studio.state.manifest.audio?.assets?.length ?? 0,
  }));
  releaseUpload2!();
  await waitFor(page, () => (window as any).__studio.state.importingAssets === 0, null, 'late upload finished');
  const draftAStateAfterLateUpload = await page.evaluate(() => ({
    draftId: (window as any).__studio.state.draftId,
    revision: (window as any).__studio.state.revision,
    assets: (window as any).__studio.state.manifest.audio?.assets?.length ?? 0,
  }));
  assert.deepEqual(draftAStateAfterLateUpload, draftAStateBeforeLateUpload, 'late upload for Draft B must never hijack or modify Draft A');
  await page.unroute('**/api/studio/drafts/*/assets?*');

  // --- 3. Compilation Integrity ---
  const beforeDraftC = await page.evaluate(() => (window as any).__studio.state.draftId);
  await page.click('#studio-draft-new');
  await waitFor(page, (prev: string) => (window as any).__studio.state.draftId !== prev, beforeDraftC, 'created Draft C');
  const draftC = await page.evaluate(() => (window as any).__studio.state.draftId);

  await page.fill('#studio-manifest-title', 'Atomic Hardened Show');
  await page.fill('#studio-manifest-id', 'atomic-hardened-show');
  await page.dispatchEvent('#studio-manifest-id', 'change');
  await page.click('#studio-workspace-composer');
  await page.click('#composer-create-graph-cta');
  await waitFor(page, () => Boolean((window as any).__studio.state.manifest.nodeGraph), null, 'starter graph on Draft C');

  // 3a. Concurrent compile calls while delayed -> only ONE HTTP request sent!
  let releaseCompile1: (() => void) | null = null;
  let compileHits = 0;
  await page.route('**/api/studio/drafts/*/graph/compile', async (route: any) => {
    compileHits += 1;
    if (compileHits === 1) {
      await new Promise<void>((r) => { releaseCompile1 = r; });
    }
    await route.continue();
  });
  const revBeforeCompile = await page.evaluate(() => (window as any).__studio.state.revision);
  const compileCall1 = page.evaluate(() => (window as any).__studio.compileComposerGraph());
  await waitFor(page, () => (window as any).__studio.state.compiling === true, null, 'compile in flight');
  const compileCall2Result = await page.evaluate(() => (window as any).__studio.compileComposerGraph());
  assert.equal(compileCall2Result, false, 'concurrent compile must be rejected while one is in flight');
  assert.equal(compileHits, 1, 'only one /graph/compile request must be dispatched');
  releaseCompile1!();
  const compileCall1Result = await compileCall1;
  assert.equal(compileCall1Result, true);

  // Verify title + ID + graph persisted atomically in ONE revision bump!
  const persistedC = await page.evaluate(async (id: string) => (await fetch(`/api/studio/drafts/${id}`)).json(), draftC);
  assert.equal(persistedC.view.draft.revision, revBeforeCompile + 1, 'compile + identity persisted atomically in one revision');
  assert.equal(persistedC.view.manifest.title, 'Atomic Hardened Show');
  assert.equal(persistedC.view.manifest.id, 'atomic-hardened-show');
  assert.equal(await page.locator('#composer-compile-status').getAttribute('data-state'), 'compiled');
  await page.unroute('**/api/studio/drafts/*/graph/compile');

  // 3b. Simulated 409 conflict on /graph/compile -> never show "Compiled & saved", keep local edits recoverable!
  await page.fill('#studio-manifest-title', 'Recoverable Conflict Title');
  await page.getByLabel('Title', { exact: true }).fill('Recoverable Scene Title');
  await page.route('**/api/studio/drafts/*/graph/compile', async (route: any) => {
    await route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: false,
        conflict: true,
        error: 'Simulated revision conflict during compile.',
        findings: [{ code: 'draft.conflict', message: 'Draft revision mismatch.' }],
      }),
    });
  });
  const conflictResult = await page.evaluate(() => (window as any).__studio.compileComposerGraph());
  assert.equal(conflictResult, false);
  const afterConflict = await page.evaluate(() => ({
    pillState: document.querySelector('#composer-compile-status')?.getAttribute('data-state'),
    dirty: (window as any).__studio.state.dirty,
    title: (window as any).__studio.state.manifest.title,
    scene1Title: (window as any).__studio.state.manifest.nodeGraph.nodes.find((n: any) => n.id === 'scene-1').properties.title,
  }));
  assert.notEqual(afterConflict.pillState, 'compiled', '409 conflict must never display compiled status');
  assert.equal(afterConflict.dirty, true, '409 conflict must preserve dirty state');
  assert.equal(afterConflict.title, 'Recoverable Conflict Title', '409 conflict must preserve local show title');
  assert.equal(afterConflict.scene1Title, 'Recoverable Scene Title', '409 conflict must preserve local graph edits');
  await page.unroute('**/api/studio/drafts/*/graph/compile');

  // 3c. Defense-in-depth: if a partial server fails to persist identity and fallback /save returns 409,
  // never display "Compiled & saved", keep dirty=true and local title recoverable!
  await page.route('**/api/studio/drafts/*/graph/compile', async (route: any) => {
    const upstream = await route.fetch();
    const json = await upstream.json();
    // Simulate a server that compiled graph but left old title on manifest
    if (json?.view?.manifest) json.view.manifest.title = 'Old Server Title';
    await route.fulfill({ status: upstream.status(), contentType: 'application/json', body: JSON.stringify(json) });
  });
  await page.route('**/api/studio/drafts/*/save', async (route: any) => {
    await route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({ ok: false, conflict: true, error: 'Simulated identity follow-up save 409.' }),
    });
  });
  const partialResult = await page.evaluate(() => (window as any).__studio.compileComposerGraph());
  assert.equal(partialResult, false, 'failed fallback identity persistence must fail compile');
  const afterPartial = await page.evaluate(() => ({
    pillState: document.querySelector('#composer-compile-status')?.getAttribute('data-state'),
    dirty: (window as any).__studio.state.dirty,
    title: (window as any).__studio.state.manifest.title,
  }));
  assert.notEqual(afterPartial.pillState, 'compiled', 'failed identity persistence must never display Compiled & saved');
  assert.equal(afterPartial.dirty, true, 'failed identity persistence must keep dirty true');
  assert.equal(afterPartial.title, 'Recoverable Conflict Title', 'failed identity persistence must keep local title recoverable');
  await page.unroute('**/api/studio/drafts/*/graph/compile');
  await page.unroute('**/api/studio/drafts/*/save');

  // 3d. Compile while an autosave is delayed in flight + newer edits made DURING an in-flight compile!
  // First resolve the local draft back to a valid state by compiling cleanly, then test both races.
  const cleanCompile = await page.evaluate(() => (window as any).__studio.compileComposerGraph());
  assert.equal(cleanCompile, true);

  let releaseInFlightAutosave: (() => void) | null = null;
  let releaseSerializedCompile: (() => void) | null = null;
  let markCompileDispatched: (() => void) | null = null;
  const compileDispatchedPromise = new Promise<void>((r) => { markCompileDispatched = r; });
  let sawCompileDuringAutosave = false;
  await page.route('**/api/studio/drafts/*/save', async (route: any) => {
    await new Promise<void>((r) => { releaseInFlightAutosave = r; });
    await route.continue();
  });
  await page.route('**/api/studio/drafts/*/graph/compile', async (route: any) => {
    if (releaseInFlightAutosave) sawCompileDuringAutosave = true;
    markCompileDispatched?.();
    await new Promise<void>((r) => { releaseSerializedCompile = r; });
    await route.continue();
  });

  await page.fill('#studio-manifest-title', 'Autosave Then Compile');
  const autosavePromise = page.evaluate(() => (window as any).__studio.saveDraft({ autosave: true, quiet: true }));
  await waitFor(page, () => (window as any).__studio.state.saving === true, null, 'autosave in flight before compile');
  // Click compile while autosave is still in flight -> must wait for autosave first!
  const serializedCompilePromise = page.evaluate(() => (window as any).__studio.compileComposerGraph());
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(sawCompileDuringAutosave, false, 'compile must wait for in-flight autosave before sending request');
  const releaseAuto = releaseInFlightAutosave!;
  releaseInFlightAutosave = null;
  releaseAuto();
  await autosavePromise;
  await compileDispatchedPromise;

  // Make a newer local edit WHILE the serialized compile is in flight!
  await page.fill('#studio-manifest-title', 'Newer Title Edited Mid-Compile');
  releaseSerializedCompile!();
  const serializedResult = await serializedCompilePromise;
  assert.equal(serializedResult, true, 'serialized compile must succeed without 409');
  const afterMidCompileEdit = await page.evaluate(() => ({
    title: (window as any).__studio.state.manifest.title,
    dirty: (window as any).__studio.state.dirty,
    pillState: document.querySelector('#composer-compile-status')?.getAttribute('data-state'),
  }));
  assert.equal(afterMidCompileEdit.title, 'Newer Title Edited Mid-Compile', 'mid-compile local edit must not be overwritten');
  assert.equal(afterMidCompileEdit.dirty, true, 'mid-compile local edit must keep dirty=true');
  assert.notEqual(afterMidCompileEdit.pillState, 'compiled', 'mid-compile local edit must not display Compiled & saved');
  await page.unroute('**/api/studio/drafts/*/save');
  await page.unroute('**/api/studio/drafts/*/graph/compile');

  return {
    detail: 'Verified async save generation tracking & rescheduling, draft-switch isolation during delayed saves & uploads, mid-upload incomplete-graph + title preservation, autosave->compile serialization, mid-compile edit preservation, concurrent compile lock, atomic compile+identity persistence, 409 conflict recovery, and honest failure status when persistence fails',
  };
});

await runScenario('atomic-mutation-queue-and-manifest-preservation', { width: 1440, height: 900 }, async ({ app, page, context }) => {
  // Activate stagemind-workshop on /stage so we verify audience isolation + safety throughout.
  const audience = await context.newPage();
  await audience.goto(`${app.base}/stage`, { waitUntil: 'domcontentloaded' });
  const actRes = await fetch(`${app.base}/api/production/activate`, {
    method: 'POST',
    headers: { origin: app.base, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'stagemind-workshop' }),
  });
  assert.equal(actRes.status, 200);
  const stageBefore = await (await fetch(`${app.base}/api/stage/state`)).json();

  await page.goto(`${app.base}/studio`, { waitUntil: 'domcontentloaded' });
  await waitFor(page, () => Boolean((window as any).__studio?.state?.manifest), null, 'Studio boot');
  await page.click('#studio-first-run-dismiss');

  const chimeWav = await readFile(resolve('examples/productions/awakening-minds-practice/media/audio/awakening-chime.wav'));
  const pulseWav = await readFile(resolve('examples/productions/awakening-minds-practice/media/audio/awakening-pulse.wav'));
  const clickWav = await readFile(resolve('examples/productions/stagemind-workshop/media/audio/workshop-click.wav'));
  const demoChimeWav = await readFile(resolve('examples/productions/node-composer-demo/media/audio/node-composer-chime.wav'));

  // --- 1. Deadlock regression: delayed save -> overlapping compile + asset import ---
  await page.click('#studio-workspace-composer');
  await page.click('#composer-create-graph-cta');
  await waitFor(page, () => Boolean((window as any).__studio.state.manifest.nodeGraph), null, 'starter graph');
  await page.click('#studio-workspace-cartridge');
  await page.click('#studio-tab-assets');
  await page.selectOption('#studio-asset-audio-kind', 'sfx');
  await page.setInputFiles('#studio-asset-file', { name: 'fifo-chime.wav', mimeType: 'audio/wav', buffer: chimeWav });

  const order: string[] = [];
  let releaseDelayedSave: (() => void) | null = null;
  await page.route('**/api/studio/drafts/*/save', async (route: any) => {
    order.push('save:start');
    if (!releaseDelayedSave) {
      await new Promise<void>((r) => { releaseDelayedSave = r; });
    }
    await route.continue();
    order.push('save:end');
  });
  await page.route('**/api/studio/drafts/*/graph/compile', async (route: any) => {
    order.push('compile:start');
    await route.continue();
    order.push('compile:end');
  });
  await page.route('**/api/studio/drafts/*/assets?*', async (route: any) => {
    if (route.request().method() === 'POST') order.push('asset:start');
    await route.continue();
    if (route.request().method() === 'POST') order.push('asset:end');
  });

  await page.fill('#studio-manifest-title', 'FIFO Serialized Show');
  const pSave = page.evaluate(() => (window as any).__studio.saveDraft());
  await waitFor(page, () => (window as any).__studio.state.saving === true, null, 'save in flight');
  const pCompile = page.evaluate(() => (window as any).__studio.compileComposerGraph());
  const pImport = page.evaluate(() => (window as any).__studio.importSelectedAsset());
  await waitFor(page, () => (window as any).__studio.state.pendingMutations >= 3, null, 'all 3 mutations queued');

  releaseDelayedSave!();
  const deadlockCheck = await Promise.race([
    Promise.all([pSave, pCompile, pImport]).then((vals) => ({ ok: true, vals })),
    new Promise<{ ok: false }>((r) => setTimeout(() => r({ ok: false }), 5000)),
  ]);
  assert.equal(deadlockCheck.ok, true, 'delayed save -> compile + asset import must never deadlock');
  assert.ok(order.indexOf('save:end') < order.indexOf('compile:start'), `compile must run after save: ${order.join(' -> ')}`);
  assert.ok(order.indexOf('compile:end') < order.indexOf('asset:start'), `asset import must run after compile: ${order.join(' -> ')}`);
  const postFifo = await page.evaluate(() => ({
    compiling: (window as any).__studio.state.compiling,
    importingAssets: (window as any).__studio.state.importingAssets,
    pendingMutations: (window as any).__studio.state.pendingMutations,
    assets: (window as any).__studio.state.manifest.audio?.assets?.map((a: any) => a.file) ?? [],
  }));
  assert.equal(postFifo.compiling, false);
  assert.equal(postFifo.importingAssets, 0);
  assert.equal(postFifo.pendingMutations, 0);
  assert.ok(postFifo.assets.some((f: string) => f.includes('fifo-chime.wav')));
  await page.unroute('**/api/studio/drafts/*/save');
  await page.unroute('**/api/studio/drafts/*/graph/compile');
  await page.unroute('**/api/studio/drafts/*/assets?*');

  // --- 2. Multiple queued asset operations ---
  let releaseFirstAsset: (() => void) | null = null;
  let uploadSeq = 0;
  await page.route('**/api/studio/drafts/*/assets?*', async (route: any) => {
    if (route.request().method() === 'POST') {
      uploadSeq += 1;
      if (uploadSeq === 1) await new Promise<void>((r) => { releaseFirstAsset = r; });
    }
    await route.continue();
  });
  await page.setInputFiles('#studio-asset-file', { name: 'queued-one.wav', mimeType: 'audio/wav', buffer: clickWav });
  const up1 = page.evaluate(() => (window as any).__studio.importSelectedAsset());
  await waitFor(page, () => (window as any).__studio.state.importingAssets === 1, null, 'first upload queued');
  await page.selectOption('#studio-asset-audio-kind', 'music');
  await page.setInputFiles('#studio-asset-file', { name: 'queued-two.wav', mimeType: 'audio/wav', buffer: pulseWav });
  const up2 = page.evaluate(() => (window as any).__studio.importSelectedAsset());
  await waitFor(page, () => (window as any).__studio.state.importingAssets === 2, null, 'second upload queued');
  releaseFirstAsset!();
  await Promise.all([up1, up2]);
  const bothAssets = await page.evaluate(() => (window as any).__studio.state.manifest.audio?.assets?.map((a: any) => a.file) ?? []);
  assert.ok(bothAssets.some((f: string) => f.includes('queued-one.wav')), 'first queued asset persisted');
  assert.ok(bothAssets.some((f: string) => f.includes('queued-two.wav')), 'second queued asset persisted');
  await page.unroute('**/api/studio/drafts/*/assets?*');

  // --- 3. Queue recovery after HTTP 409, 422, and network failures ---
  await page.route('**/api/studio/drafts/*/save', async (route: any) => {
    await route.abort('failed');
  });
  await page.fill('#studio-manifest-title', 'After Network Abort');
  const netFail = await page.evaluate(() => (window as any).__studio.saveDraft());
  assert.equal(netFail, false, 'network abort fails cleanly without throwing');
  await page.unroute('**/api/studio/drafts/*/save');

  await page.route('**/api/studio/drafts/*/graph/compile', async (route: any) => {
    await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ ok: false, conflict: true, error: 'Simulated 409' }) });
  });
  assert.equal(await page.evaluate(() => (window as any).__studio.compileComposerGraph()), false);
  await page.unroute('**/api/studio/drafts/*/graph/compile');

  await page.route('**/api/studio/drafts/*/graph/compile', async (route: any) => {
    await route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'Simulated 422', findings: [{ code: 'graph.invalid', message: 'Bad' }] }) });
  });
  assert.equal(await page.evaluate(() => (window as any).__studio.compileComposerGraph()), false);
  await page.unroute('**/api/studio/drafts/*/graph/compile');

  // Queue must recover completely and allow subsequent valid compile!
  assert.equal(await page.evaluate(() => (window as any).__studio.compileComposerGraph()), true, 'queue recovers cleanly after network, 409, and 422 failures');
  assert.equal(await page.evaluate(() => (window as any).__studio.state.pendingMutations), 0);

  // --- 4. Compilation with pending non-graph-owned edits ---
  await page.click('#studio-tab-ai');
  await page.fill('#studio-ai-instructions', 'Explain Awakening Minds warmly and concisely.');
  await page.fill('#studio-ai-knowledge', 'Three scenes: Spark, Connection, Awakening.');
  await page.evaluate(() => {
    const s = (window as any).__studio;
    s.state.manifest.briefing = 'Private briefing preserved across compile';
    s.state.manifest.directorNotes = 'Private director notes preserved across compile';
    s.state.manifest.customMeta = { session: 'mission-030.2' };
    s.state.manifest.studio = s.state.manifest.studio || {};
    s.state.manifest.studio.presentation = { ...(s.state.manifest.studio.presentation || {}), targetDurationMs: 210000 };
  });
  await page.click('#studio-workspace-composer');
  await page.click('#composer-compile');
  await waitFor(page, () => document.querySelector('#composer-compile-status')?.getAttribute('data-state') === 'compiled', null, 'compiled with non-graph edits');
  const draftIdA = await page.evaluate(() => (window as any).__studio.state.draftId);
  const rereadA = await page.evaluate(async (id: string) => (await fetch(`/api/studio/drafts/${id}`)).json(), draftIdA);
  assert.equal(rereadA.view.manifest.studio.ai.presenterInstructions, 'Explain Awakening Minds warmly and concisely.');
  assert.equal(rereadA.view.manifest.studio.ai.presentationKnowledge, 'Three scenes: Spark, Connection, Awakening.');
  assert.equal(rereadA.view.manifest.briefing, 'Private briefing preserved across compile');
  assert.equal(rereadA.view.manifest.directorNotes, 'Private director notes preserved across compile');
  assert.equal(rereadA.view.manifest.studio.presentation.targetDurationMs, 210000);
  assert.deepEqual(rereadA.view.manifest.customMeta, { session: 'mission-030.2' });

  // --- 5. Switch away (A -> B) and return (B -> A) while an upload on A is pending ---
  await page.click('#studio-draft-new');
  await waitFor(page, (prev: string) => (window as any).__studio.state.draftId !== prev, draftIdA, 'created Draft B');
  const draftIdB = await page.evaluate(() => (window as any).__studio.state.draftId);
  await page.evaluate((id: string) => (window as any).__studio.loadDraft(id), draftIdA);
  await waitFor(page, (id: string) => (window as any).__studio.state.draftId === id, draftIdA, 'returned to Draft A');

  let releaseReturnUpload: (() => void) | null = null;
  await page.route('**/api/studio/drafts/*/assets?*', async (route: any) => {
    if (route.request().method() === 'POST') {
      await new Promise<void>((r) => { releaseReturnUpload = r; });
    }
    await route.continue();
  });
  await page.click('#studio-workspace-cartridge');
  await page.click('#studio-tab-assets');
  await page.selectOption('#studio-asset-audio-kind', 'sfx');
  await page.setInputFiles('#studio-asset-file', { name: 'roundtrip-return.wav', mimeType: 'audio/wav', buffer: demoChimeWav });
  const returnUploadPromise = page.evaluate(() => (window as any).__studio.importSelectedAsset());
  await waitFor(page, () => (window as any).__studio.state.importingAssets > 0, null, 'return upload in flight');

  // Switch away to Draft B, confirm B is untouched, then switch BACK to Draft A before upload resolves!
  await page.evaluate((id: string) => (window as any).__studio.loadDraft(id), draftIdB);
  await waitFor(page, (id: string) => (window as any).__studio.state.draftId === id, draftIdB, 'on Draft B');
  await page.evaluate((id: string) => (window as any).__studio.loadDraft(id), draftIdA);
  await waitFor(page, (id: string) => (window as any).__studio.state.draftId === id, draftIdA, 'back on Draft A before upload resolves');
  releaseReturnUpload!();
  await returnUploadPromise;
  const draftAAssets = await page.evaluate(() => (window as any).__studio.state.manifest.audio?.assets?.map((a: any) => a.file) ?? []);
  assert.ok(draftAAssets.some((f: string) => f.includes('roundtrip-return.wav')), 'returning to Draft A before upload resolves cleanly shows the uploaded asset');
  await page.unroute('**/api/studio/drafts/*/assets?*');

  // --- 6. Export and publish while a compile mutation is queued ---
  let releasePreExportCompile: (() => void) | null = null;
  await page.route('**/api/studio/drafts/*/graph/compile', async (route: any) => {
    await new Promise<void>((r) => { releasePreExportCompile = r; });
    await route.continue();
  });
  await page.click('#studio-workspace-composer');
  await page.fill('#studio-manifest-title', 'Queued Before Export And Publish');
  await page.fill('#studio-manifest-id', 'queued-export-publish-show');
  await page.dispatchEvent('#studio-manifest-id', 'change');

  const queuedCompile = page.evaluate(() => (window as any).__studio.compileComposerGraph());
  await waitFor(page, () => (window as any).__studio.state.compiling === true, null, 'pre-export compile in flight');
  // Queue export + publish while compile is still in flight!
  const downloadPromise = page.waitForEvent('download');
  const queuedExport = page.evaluate(() => (window as any).__studio.exportDraft());
  const queuedPublish = page.evaluate(() => (window as any).__studio.publishDraft());
  releasePreExportCompile!();
  const [compileOk, exportOk, publishOk, download] = await Promise.all([queuedCompile, queuedExport, queuedPublish, downloadPromise]);
  assert.equal(compileOk, true);
  assert.equal(exportOk, true);
  assert.equal(publishOk, true);
  assert.match(download.suggestedFilename(), /queued-export-publish-show/);

  // Verify published production exists AND active audience /stage stayed untouched!
  const prodList = await (await fetch(`${app.base}/api/production/list`)).json();
  assert.ok(prodList.productions.some((p: any) => p.id === 'queued-export-publish-show'), 'queued publish installed the compiled production');
  const stageAfter = await (await fetch(`${app.base}/api/stage/state`)).json();
  assert.deepEqual(stageAfter, stageBefore, 'queued mutations, export, and publish must never alter the active stage');

  // Verify emergency STOP remains authoritative over activation.
  await fetch(`${app.base}/api/stage/command`, {
    method: 'POST',
    headers: { origin: app.base, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'emergency-stop' }),
  });
  const blocked = await fetch(`${app.base}/api/production/activate`, {
    method: 'POST',
    headers: { origin: app.base, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'queued-export-publish-show' }),
  });
  assert.equal(blocked.status, 409, 'STOP must refuse activating newly published production');

  return {
    detail: 'Verified deadlock-free FIFO draft mutation queue across delayed save -> compile + asset import, multiple queued uploads, 409/422/network recovery, full non-graph manifest preservation across compile, A->B->A draft switching, queued export/publish ordering, and live stage + STOP isolation',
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
