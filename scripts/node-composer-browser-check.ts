// Chromium/Playwright interaction check for the Node Composer foundation (issue #78).
//
// Drives the shipped /studio Node Composer workspace and the /stage audience
// page on loopback:
//   - create a graph explicitly in an isolated draft
//   - add, move, wire, delete/edit typed nodes and edit parameters
//   - validate, preview with the real visual renderer, compile & save
//   - export a cartridge and reopen it with graph positions/edges intact
//   - separately activate the compiled production and verify the audience
//     stage renders the real scene/visual and receives the audio plan event
//
// No paid provider call, microphone, network call, physical HDMI/PipeWire or
// speaker verification is performed. Speaker output remains owner-run.
// Run with an existing Playwright installation:
//   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/node-composer-browser-check.ts

import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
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
  const dir = resolve('docs/assets/node-composer');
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
  const context = await browser.newContext({ viewport: { width: 1560, height: 1000 }, acceptDownloads: true });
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

await runScenario('node-composer-authoring-roundtrip', async ({ app, page }) => {
  await page.goto(`${app.base}/studio`, { waitUntil: 'domcontentloaded' });
  await waitFor(page, () => Boolean((window as any).__studio?.state?.manifest), null, 'Studio boot and draft load');

  // Start from a new isolated draft and import a local audio cue fixture.
  const originalDraftId = await page.evaluate(() => (window as any).__studio.state.draftId);
  await page.click('#studio-draft-new');
  await waitFor(page, (previous: string) => (window as any).__studio?.state?.draftId !== previous, originalDraftId, 'new isolated draft');
  const wav = await readFile(resolve('examples/productions/node-composer-demo/media/audio/node-composer-chime.wav'));
  await page.click('#studio-tab-assets');
  await page.selectOption('#studio-asset-audio-kind', 'sfx');
  await page.setInputFiles('#studio-asset-file', { name: 'browser-chime.wav', mimeType: 'audio/wav', buffer: wav });
  await page.click('#studio-asset-import');
  await waitFor(page, () => (window as any).__studio?.state?.manifest?.audio?.assets?.some((asset: any) => asset.file === 'media/audio/browser-chime.wav'), null, 'audio fixture asset imported');
  const audioAssetId = await page.evaluate(() => (window as any).__studio.state.manifest.audio.assets.find((asset: any) => asset.file === 'media/audio/browser-chime.wav').id);

  // Switch to the Node Composer workspace and create the graph explicitly.
  await page.click('#studio-workspace-composer');
  await waitFor(page, () => document.querySelector('#studio-composer-panel')?.hidden === false, null, 'Node Composer workspace visible');
  assert.equal(await page.locator('#composer-create-graph').isVisible(), true);
  await page.click('#composer-create-graph');
  await waitFor(page, () => Boolean((window as any).__studio?.state?.manifest?.nodeGraph), null, 'explicit starter graph created');

  // Edit the first scene and its visual parameters through the inspector.
  await page.getByLabel('Title', { exact: true }).fill('Graph Welcome');
  await page.getByLabel('Body', { exact: true }).fill('Compiled from the browser graph editor.');
  await page.click('#composer-node-list [data-select-node-id="visual-1"]');
  const stepsField = page.getByLabel('Steps (one per line)');
  await stepsField.fill('Browser step one\nBrowser step two');

  // Physically move a node by dragging it on the canvas.
  const visualNode = page.locator('#composer-nodes .composer-node[data-node-id="visual-1"]');
  const before = await page.evaluate(() => (window as any).__studio.state.manifest.nodeGraph.nodes.find((node: any) => node.id === 'visual-1').position);
  const box = await visualNode.boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + 90, box.y + 16);
  await page.mouse.down();
  await page.mouse.move(box.x + 150, box.y + 46, { steps: 5 });
  await page.mouse.up();
  await waitFor(
    page,
    (previous: any) => {
      const node = (window as any).__studio.state.manifest.nodeGraph.nodes.find((entry: any) => entry.id === 'visual-1');
      return node && (node.position.x !== previous.x || node.position.y !== previous.y);
    },
    before,
    'node drag moved position',
  );

  // Add a second Scene, edit it, and wire the linear chain through typed ports.
  await page.click('#composer-palette [data-add-node-type="scene"]');
  await waitFor(page, () => (window as any).__studio.state.manifest.nodeGraph.nodes.length === 5, null, 'second scene node added');
  const secondSceneId = await page.evaluate(() => (window as any).__studio.state.selectedNodeId);
  assert.ok(secondSceneId);
  await page.getByLabel('Title', { exact: true }).fill('Graph Closing');
  await page.getByLabel('Body', { exact: true }).fill('Second graph-compiled scene.');

  // Disconnect existing scene-1 -> end-1, insert the new scene in the chain.
  await page.click('#composer-edge-list li[data-edge-id="edge-scene-1-out-end-1-in"] button');
  await waitFor(page, () => (window as any).__studio.state.manifest.nodeGraph.edges.length === 2, null, 'edge disconnected');
  await page.click(`#composer-nodes .composer-port[data-node-id="scene-1"][data-port-id="out"]`);
  await page.click(`#composer-nodes .composer-port[data-node-id="${secondSceneId}"][data-port-id="in"]`);
  await waitFor(page, (id: string) => (window as any).__studio.state.manifest.nodeGraph.edges.some((edge: any) => edge.to.nodeId === id), secondSceneId, 'scene-1 connected to second scene');
  await page.click(`#composer-nodes .composer-port[data-node-id="${secondSceneId}"][data-port-id="out"]`);
  await page.click('#composer-nodes .composer-port[data-node-id="end-1"][data-port-id="in"]');
  await waitFor(page, (id: string) => (window as any).__studio.state.manifest.nodeGraph.edges.some((edge: any) => edge.from.nodeId === id), secondSceneId, 'second scene connected to End');

  // Mismatched typed port click is refused by the editor.
  const edgesBeforeMismatch = await page.evaluate(() => (window as any).__studio.state.manifest.nodeGraph.edges.length);
  await page.click('#composer-nodes .composer-port[data-node-id="visual-1"][data-port-id="out"]');
  await page.click('#composer-nodes .composer-port[data-node-id="scene-1"][data-port-id="in"]');
  const mismatchStatus = await page.locator('#studio-status').textContent();
  assert.match(mismatchStatus ?? '', /Type mismatch/i);
  assert.equal(await page.evaluate(() => (window as any).__studio.state.manifest.nodeGraph.edges.length), edgesBeforeMismatch);

  // Add an Audio node, select the local fixture asset and wire it to scene-1.
  await page.click('#composer-palette [data-add-node-type="audio"]');
  await waitFor(page, () => (window as any).__studio.state.manifest.nodeGraph.nodes.length === 6, null, 'audio node added');
  const audioNodeId = await page.evaluate(() => (window as any).__studio.state.selectedNodeId);
  await page.getByLabel('Local audio asset').selectOption(audioAssetId);
  await page.getByLabel('Label', { exact: true }).fill('Browser cue');
  await page.click(`#composer-nodes .composer-port[data-node-id="${audioNodeId}"][data-port-id="out"]`);
  await page.click('#composer-nodes .composer-port[data-node-id="scene-1"][data-port-id="audio"]');
  await waitFor(page, (id: string) => (window as any).__studio.state.manifest.nodeGraph.edges.some((edge: any) => edge.from.nodeId === id), audioNodeId, 'audio node wired to scene-1');

  // Keyboard alternative: arrow keys move the selected node.
  await page.click(`#composer-node-list [data-select-node-id="${secondSceneId}"]`);
  const selectedBefore = await page.evaluate((id: string) => {
    const node = (window as any).__studio.state.manifest.nodeGraph.nodes.find((entry: any) => entry.id === id);
    return { x: node.position.x, y: node.position.y };
  }, secondSceneId);
  await page.focus('#composer-canvas');
  await page.keyboard.press('ArrowRight');
  await waitFor(
    page,
    ({ id, previous }: any) => {
      const node = (window as any).__studio.state.manifest.nodeGraph.nodes.find((entry: any) => entry.id === id);
      return node && node.position.x === previous.x + 10 && node.position.y === previous.y;
    },
    { id: secondSceneId, previous: selectedBefore },
    'keyboard arrow moved selected node',
  );

  // Validate and preview with the real visual renderer.
  await page.click('#composer-validate');
  await waitFor(page, () => (document.querySelector('#composer-findings')?.textContent ?? '').includes('validates cleanly'), null, 'validation clean');
  await waitFor(page, () => Boolean(document.querySelector('#composer-preview-stage svg')), null, 'real visual renderer preview SVG');
  const previewText = await page.locator('#composer-preview-stage').textContent();
  assert.match(previewText ?? '', /Browser step one/);
  assert.match(await page.locator('#composer-preview-meta').textContent() ?? '', /"scenes"/);

  // Compile & save: compiled fields update in the isolated draft only.
  const stageBefore = await page.evaluate(async () => (await fetch('/api/stage/state')).json());
  await page.click('#composer-compile');
  await waitFor(page, () => (window as any).__studio?.state?.manifest?.scenes?.length === 2, null, 'compiled two-scene production');
  const compiledState = await page.evaluate(() => (window as any).__studio.state);
  assert.equal(compiledState.manifest.scenes[0].title, 'Graph Welcome');
  assert.equal(compiledState.manifest.scenes[1].title, 'Graph Closing');
  assert.equal(compiledState.manifest.scenes[0].visual, 'scene-one-visual');
  assert.ok(compiledState.manifest.audio.cues.some((cue: any) => cue.id === `graph-${audioNodeId}` && cue.asset === audioAssetId));
  assert.ok(compiledState.revision >= 1);
  assert.deepEqual(await page.evaluate(async () => (await fetch('/api/stage/state')).json()), stageBefore, 'compile must not move the live stage');

  // Export a sanitized editable cartridge download.
  await page.uncheck('#studio-export-private');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#studio-export'),
  ]);
  const exportedPath = resolve(app.root, 'node-composer-browser-export.stagemind');
  await download.saveAs(exportedPath);
  const exportedBytes = await readFile(exportedPath);
  assert.ok(exportedBytes.length > 500);

  // Reopen the exported cartridge through the existing import input.
  const previousDraftId = await page.evaluate(() => (window as any).__studio.state.draftId);
  await page.setInputFiles('#studio-draft-import-file', exportedPath);
  await waitFor(page, (previous: string) => (window as any).__studio?.state?.draftId !== previous && (window as any).__studio?.state?.manifest?.nodeGraph, previousDraftId, 'cartridge reopened as graph draft');
  const reopened = await page.evaluate(() => (window as any).__studio.state.manifest);
  assert.equal(reopened.scenes.length, 2);
  assert.equal(reopened.nodeGraph.nodes.length, 6);
  assert.equal(reopened.nodeGraph.edges.length, 5);
  assert.equal(reopened.scenes[0].title, 'Graph Welcome');
  assert.ok(reopened.nodeGraph.nodes.find((node: any) => node.id === 'visual-1').position.x !== before.x);
  assert.ok(reopened.nodeGraph.nodes.find((node: any) => node.id === secondSceneId));

  const shot = await capture(page, 'node-composer-authoring-roundtrip');
  return {
    screenshot: shot,
    detail: 'Browser created and wired typed nodes, moved positions with pointer and keyboard, edited parameters, validated and previewed the real visual SVG, compiled without activation, exported a cartridge and reopened it with graph state intact',
  };
});

await runScenario('node-composer-audience-activation', async ({ app, page, context }) => {
  await cp(resolve('examples/productions/node-composer-demo'), resolve(app.productionsDir, 'node-composer-demo'), { recursive: true });

  const events: Array<{ type: string; payload: any }> = [];
  const originalPublish = app.bus.publish.bind(app.bus);
  app.bus.publish = (event) => {
    events.push({ type: event.type, payload: event.payload });
    originalPublish(event);
  };

  const audience = await context.newPage();
  const audienceErrors: string[] = [];
  audience.on('pageerror', (error: Error) => audienceErrors.push(error.message));
  await audience.goto(`${app.base}/stage`, { waitUntil: 'domcontentloaded' });
  await waitFor(audience, () => Boolean(document.querySelector('#title')), null, 'audience stage boot');

  // Authoring never activates; activation is a separate explicit director command.
  const beforeActivate = await audience.textContent('#title');
  const productionList = await (await fetch(`${app.base}/api/production/list`)).json();
  assert.ok(productionList.productions.some((entry: any) => entry.id === 'node-composer-demo'));
  const activate = await fetch(`${app.base}/api/production/activate`, {
    method: 'POST',
    headers: { origin: app.base, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'node-composer-demo' }),
  });
  assert.equal(activate.status, 200, await activate.text());

  await waitFor(audience, () => document.querySelector('#title')?.textContent === 'Welcome to Node Composer', null, 'audience compiled scene title');
  await waitFor(audience, () => Boolean(document.querySelector('#canvas svg')), null, 'audience real compiled visual SVG');
  await waitFor(audience, () => (document.querySelector('#canvas')?.textContent ?? '').includes('Type a graph'), null, 'audience visual component text');
  assert.notEqual(beforeActivate, 'Welcome to Node Composer', 'activation was explicit after stage load');

  const state = await (await fetch(`${app.base}/api/stage/state`)).json();
  assert.equal(state.title, 'Welcome to Node Composer');
  assert.equal(state.sceneId, 'welcome');
  assert.equal(state.visualId, 'welcome-visual');
  assert.equal(JSON.stringify(state).includes('PRIVATE'), false);
  assert.equal(JSON.stringify(state).includes('nodeGraph'), false);

  const audioPlanEvent = events.find((event) => event.type === 'audio-plan' && event.payload?.active === true);
  assert.ok(audioPlanEvent, 'activation publishes the existing audio-plan event path');
  const plan = audioPlanEvent!.payload;
  assert.equal(plan.productionId, 'node-composer-demo');
  assert.equal(plan.cues[0].id, 'graph-audio-chime');
  assert.equal(plan.cues[0].trigger, 'scene-enter');
  assert.equal(plan.scenes.welcome.sfx[0], 'chime');
  assert.equal(JSON.stringify(plan).includes('PRIVATE'), false);
  assert.deepEqual(audienceErrors, [], `audience errors: ${audienceErrors.join('; ')}`);

  // STOP remains authoritative over explicit activation.
  await fetch(`${app.base}/api/stage/command`, {
    method: 'POST',
    headers: { origin: app.base, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'emergency-stop' }),
  });
  assert.equal(app.stage.state().stopped, true);
  const stoppedActivate = await fetch(`${app.base}/api/production/activate`, {
    method: 'POST',
    headers: { origin: app.base, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'node-composer-demo' }),
  });
  assert.equal(stoppedActivate.status, 409);

  const shot = await capture(audience, 'node-composer-audience-activation');
  return {
    screenshot: shot,
    detail: 'Separate explicit activation rendered the compiled scene/visual on /stage and published the existing audio-plan event with cue chime; STOP refused activation. Physical speaker output was not observed in this headless check',
  };
});

await browser.close();
const passed = results.filter((entry) => entry.status === 'passed').length;
const evidence = {
  schema: 'stagemind.node-composer-browser-evidence',
  schemaVersion: 1,
  mission: 'Mission 029: Node Composer foundation (issue #78)',
  recordedAt: new Date().toISOString(),
  environment: 'loopback Chromium/Playwright; offline; no paid API calls, microphone, network calls, physical HDMI/PipeWire or speaker verification',
  passed,
  failed: results.length - passed,
  constraints: ['Browser interaction and rendered DOM were checked; physical speaker output remains owner-run and untested.'],
  results,
};
await mkdir(resolve('docs/assets/node-composer'), { recursive: true });
await writeFile(resolve('docs/node-composer-browser-evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
console.log(`${passed}/${results.length} Node Composer browser scenarios passed.`);
if (passed !== results.length) process.exitCode = 1;
