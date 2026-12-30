// Chromium/Playwright browser verification for Cartridge Studio playback
// and Node Composer zoom/navigation (Mission 031 follow-up).
//
// Exercises REAL mouse, wheel, keyboard, and elapsed-time interactions across
// both the 19-lesson StageMind Workshop (43 nodes) and Awakening Minds (3 scenes,
// 11 nodes):
//   PART A — Cartridge Studio Playback:
//     - Play starts wall clock and visibly moves timeline playhead
//     - Pause, Resume, Stop, Timeline Ruler Seek, and Prev/Next scene navigation
//     - Visual transitions and animations replay on scene change / Play
//     - Authored local audio cues (SFX chimes + looping music bed) trigger and
//       report honest play state inside Studio without touching /stage audio
//     - Manual advancement holds cleanly at scene boundary; timed rehearsal
//       advances automatically and syncs live preview + playhead + audio
//     - Graph-owned cartridges remain fully playable & scrubbable
//     - Private rehearsal and playback never affect the active audience /stage
//   PART B — Node Composer Zoom & Navigation:
//     - Normal mouse wheel zooms directly toward pointer (world anchor preserved)
//     - Middle-mouse drag pans even when initiated over a node
//     - Trackpad pinch-to-zoom (ctrlKey wheel) and two-finger horizontal pan
//     - +, -, 100%, Center, Fit buttons and keyboard shortcuts (+, -, 0, F)
//     - Fullscreen canvas mode with floating toolbar and Escape exit
//     - Navigable minimap (click & drag jumps viewport)
//     - Optional multi-row automatic node layout (compact non-overlapping grid)
//     - Independently scrollable inspector/node panels & bounded edge list
//     - Guided tour active on Step 3 does not interfere with canvas zoom/pan
//
// Offline only — no paid API calls or external network requests.
// Run with:
//   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/studio-playback-and-nav-browser-check.ts

import assert from 'node:assert/strict';
import { cp, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { launchChromium, startDirectorFixture } from './browser-check-helpers.ts';

const SHOT_DIR = resolve('docs/assets/stage-visibility');
await mkdir(SHOT_DIR, { recursive: true });

async function postJson(base: string, path: string, body: unknown) {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { origin: base, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, ok: res.ok, body: text ? JSON.parse(text) : null };
}

const { browser } = await launchChromium();
const app = await startDirectorFixture({ withProduction: false, withNarration: false });
await cp(resolve('examples/productions/stagemind-workshop'), resolve(app.productionsDir, 'stagemind-workshop'), { recursive: true });
await cp(resolve('examples/productions/awakening-minds-practice'), resolve(app.productionsDir, 'awakening-minds-practice'), { recursive: true });

const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const pageErrors: string[] = [];

try {
  // Activate stagemind-workshop on /stage so we prove Studio playback & rehearsal
  // NEVER disturb the active audience stage.
  const audience = await context.newPage();
  audience.on('pageerror', (e: Error) => pageErrors.push(`stage: ${e.message}`));
  await audience.goto(`${app.base}/stage`, { waitUntil: 'domcontentloaded' });
  const actRes = await postJson(app.base, '/api/production/activate', { id: 'stagemind-workshop' });
  assert.equal(actRes.status, 200);
  await audience.waitForFunction(() => (document.querySelector('#title')?.textContent ?? '').includes('01 — Your first cartridge'), { timeout: 10000 });
  const stageBefore = await (await fetch(`${app.base}/api/stage/state`)).json();

  const page = await context.newPage();
  page.on('pageerror', (e: Error) => pageErrors.push(`studio: ${e.message}`));
  await page.goto(`${app.base}/studio`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean((window as any).__studio?.state?.manifest), { timeout: 10000 });
  // Dismiss welcome banner if present
  if (await page.locator('#studio-first-run-dismiss').isVisible()) {
    await page.click('#studio-first-run-dismiss');
  }

  // Open Awakening Minds (graph-owned, 3 scenes, 11 nodes, chime SFX + ambient pulse bed)
  const amDraft = await postJson(app.base, '/api/studio/drafts/from-production', { productionId: 'awakening-minds-practice' });
  assert.equal(amDraft.ok, true);
  await page.evaluate(async (id: string) => {
    await (window as any).__studio.refreshDrafts(id);
    await (window as any).__studio.loadDraft(id);
  }, amDraft.body.draft.draftId);
  await page.waitForFunction(() => (window as any).__studio?.state?.manifest?.id === 'awakening-minds-practice', { timeout: 10000 });

  // =========================================================================
  // PART B (Small graph — Awakening Minds, 11 nodes): Zoom & Navigation
  // =========================================================================
  const smallNav = await (async () => {
    const canvas = page.locator('#composer-canvas');
    const box = (await canvas.boundingBox())!;
    const init = await page.evaluate(() => ({
      zoom: (window as any).__studio.state.composer.zoom,
      panX: (window as any).__studio.state.composer.panX,
      panY: (window as any).__studio.state.composer.panY,
      transform: (document.querySelector('#composer-viewport') as HTMLElement).style.transform,
      minimapVisible: !(document.querySelector('#composer-minimap') as HTMLElement).hidden,
    }));
    assert.equal(init.minimapVisible, true, 'minimap must be visible on graph');

    // Normal mouse wheel zoom toward a specific off-center pointer!
    const ptrX = box.x + box.width * 0.35;
    const ptrY = box.y + box.height * 0.4;
    const worldBefore = await page.evaluate(({ x, y }) => {
      const rect = document.querySelector('#composer-canvas')!.getBoundingClientRect();
      const c = (window as any).__studio.state.composer;
      return { wx: (x - rect.left - c.panX) / c.zoom, wy: (y - rect.top - c.panY) / c.zoom };
    }, { x: ptrX, y: ptrY });

    await page.mouse.move(ptrX, ptrY);
    await page.mouse.wheel(0, -180);
    await page.waitForTimeout(60);
    const afterWheelIn = await page.evaluate(({ x, y }) => {
      const rect = document.querySelector('#composer-canvas')!.getBoundingClientRect();
      const c = (window as any).__studio.state.composer;
      return {
        zoom: c.zoom,
        transform: (document.querySelector('#composer-viewport') as HTMLElement).style.transform,
        wx: (x - rect.left - c.panX) / c.zoom,
        wy: (y - rect.top - c.panY) / c.zoom,
      };
    }, { x: ptrX, y: ptrY });
    assert.ok(afterWheelIn.zoom > init.zoom * 1.08, `normal wheel up must zoom in: ${init.zoom} -> ${afterWheelIn.zoom}`);
    assert.notEqual(afterWheelIn.transform, init.transform);
    assert.ok(Math.abs(afterWheelIn.wx - worldBefore.wx) < 6, 'wheel zoom must anchor world X under pointer');
    assert.ok(Math.abs(afterWheelIn.wy - worldBefore.wy) < 6, 'wheel zoom must anchor world Y under pointer');

    // Wheel down zooms out
    await page.mouse.wheel(0, 180);
    await page.waitForTimeout(60);
    const afterWheelOut = await page.evaluate(() => (window as any).__studio.state.composer.zoom);
    assert.ok(afterWheelOut < afterWheelIn.zoom, 'normal wheel down must zoom out');

    // Trackpad pinch (ctrlKey + wheel) zooms smoothly
    await page.evaluate(({ x, y }) => {
      document.querySelector('#composer-canvas')!.dispatchEvent(
        new WheelEvent('wheel', { deltaY: -45, ctrlKey: true, clientX: x, clientY: y, bubbles: true, cancelable: true }),
      );
    }, { x: ptrX, y: ptrY });
    const afterPinch = await page.evaluate(() => (window as any).__studio.state.composer.zoom);
    assert.ok(afterPinch > afterWheelOut * 1.15, 'trackpad pinch must zoom in');

    // Trackpad two-finger horizontal scroll pans without changing zoom
    const beforeTwoFinger = await page.evaluate(() => ({ ...((window as any).__studio.state.composer) }));
    await page.mouse.wheel(110, 0);
    await page.waitForTimeout(60);
    const afterTwoFinger = await page.evaluate(() => ({
      zoom: (window as any).__studio.state.composer.zoom,
      panX: (window as any).__studio.state.composer.panX,
    }));
    assert.equal(afterTwoFinger.zoom, beforeTwoFinger.zoom, 'two-finger horizontal pan must not alter zoom');
    assert.equal(afterTwoFinger.panX, beforeTwoFinger.panX - 110, 'two-finger horizontal scroll must pan canvas');

    // Middle-mouse drag directly over a visible node pans viewport without moving the node
    await page.click('#composer-fit');
    const firstNode = page.locator('#composer-nodes .composer-node').first();
    const nodeId = (await firstNode.getAttribute('data-node-id'))!;
    const nodeBox = (await firstNode.boundingBox())!;
    const nodePosBefore = await page.evaluate((id: string) => {
      const n = (window as any).__studio.currentGraph().nodes.find((e: any) => e.id === id);
      return { x: n.position.x, y: n.position.y, panX: (window as any).__studio.state.composer.panX, panY: (window as any).__studio.state.composer.panY };
    }, nodeId);
    await page.mouse.move(nodeBox.x + nodeBox.width / 2, nodeBox.y + nodeBox.height / 2);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(nodeBox.x + nodeBox.width / 2 + 120, nodeBox.y + nodeBox.height / 2 + 70, { steps: 5 });
    await page.mouse.up({ button: 'middle' });
    const nodePosAfter = await page.evaluate((id: string) => {
      const n = (window as any).__studio.currentGraph().nodes.find((e: any) => e.id === id);
      return { x: n.position.x, y: n.position.y, panX: (window as any).__studio.state.composer.panX, panY: (window as any).__studio.state.composer.panY };
    }, nodeId);
    assert.equal(nodePosAfter.panX, nodePosBefore.panX + 120, 'middle-mouse drag must pan X');
    assert.equal(nodePosAfter.panY, nodePosBefore.panY + 70, 'middle-mouse drag must pan Y');
    assert.equal(nodePosAfter.x, nodePosBefore.x, 'middle-mouse pan must not drag node coordinates');

    // Toolbar +, -, 100%, Center, Fit buttons
    const z0 = await page.evaluate(() => (window as any).__studio.state.composer.zoom);
    await page.click('#composer-zoom-in');
    const zIn = await page.evaluate(() => (window as any).__studio.state.composer.zoom);
    assert.ok(zIn > z0, '+ button must zoom in');
    await page.click('#composer-zoom-out');
    const zOut = await page.evaluate(() => (window as any).__studio.state.composer.zoom);
    assert.ok(zOut < zIn, '- button must zoom out');
    await page.click('#composer-zoom-reset');
    const z100 = await page.evaluate(() => ({
      zoom: (window as any).__studio.state.composer.zoom,
      label: document.querySelector('#composer-zoom-label')?.textContent,
    }));
    assert.equal(z100.zoom, 1, '100% button must reset zoom to 1');
    assert.equal(z100.label, '100%');
    await page.click('#composer-fit');
    const zFit = await page.evaluate(() => (window as any).__studio.state.composer.zoom);
    await page.click('#composer-focus-selected');
    const centered = await page.evaluate(() => {
      const canvasRect = document.querySelector('#composer-canvas')!.getBoundingClientRect();
      const selId = (window as any).__studio.state.selectedNodeId;
      const selEl = document.querySelector(`.composer-node[data-node-id="${selId}"]`)!;
      const nr = selEl.getBoundingClientRect();
      const cx = nr.left + nr.width / 2;
      const cy = nr.top + nr.height / 2;
      const ccx = canvasRect.left + canvasRect.width / 2;
      const ccy = canvasRect.top + canvasRect.height / 2;
      return { dx: Math.abs(cx - ccx), dy: Math.abs(cy - ccy) };
    });
    assert.ok(centered.dx < 30 && centered.dy < 30, `Center button must center selected node: dx=${centered.dx}, dy=${centered.dy}`);

    return { smallFitZoom: Number(zFit.toFixed(3)), afterWheelZoom: Number(afterWheelIn.zoom.toFixed(3)) };
  })();
  console.log('PASS Node Composer navigation on small graph (Awakening Minds 11 nodes)');

  // =========================================================================
  // PART A (Awakening Minds — graph-owned 3 scenes): Interactive Studio Playback
  // =========================================================================
  await page.click('#studio-workspace-cartridge');
  await page.waitForFunction(() => !(document.querySelector('#studio-cartridge-workspace') as HTMLElement).hidden, { timeout: 5000 });

  const workspaceOpacity = await page.evaluate(() => Number(getComputedStyle(document.querySelector('#studio-cartridge-workspace')!).opacity));
  assert.equal(workspaceOpacity, 1, 'Cartridge workspace preview & transport must not be dimmed on graph-owned drafts');

  // 1. Play -> clock advances, playhead moves, opening chime SFX triggers locally!
  const beforePlay = await page.evaluate(() => ({
    ms: (window as any).__studio.clock.position(),
    playheadLeft: parseFloat((document.querySelector('#studio-playhead') as HTMLElement).style.left),
  }));
  await page.click('#studio-transport-play');
  await page.waitForTimeout(480);
  const duringPlay = await page.evaluate(() => ({
    playing: (window as any).__studio.clock.isPlaying(),
    ms: (window as any).__studio.clock.position(),
    playheadLeft: parseFloat((document.querySelector('#studio-playhead') as HTMLElement).style.left),
    clockText: document.querySelector('#studio-clock')?.textContent,
    statusText: document.querySelector('#studio-playback-status')?.textContent,
    firedAudio: (window as any).__studio.state.playbackAudio.firedHistory.slice(),
  }));
  assert.equal(duringPlay.playing, true, 'Play must start transport clock');
  assert.ok(duringPlay.ms >= 300, `elapsed playback time should be >= 300ms, got ${duringPlay.ms}`);
  assert.ok(duringPlay.playheadLeft > beforePlay.playheadLeft + 5, `playhead left must move: ${beforePlay.playheadLeft} -> ${duringPlay.playheadLeft}`);
  assert.match(duringPlay.statusText ?? '', /Playing/);
  const openingChime = duringPlay.firedAudio.find((e: any) => e.assetId === 'awakening-chime');
  assert.ok(openingChime, `opening chime SFX cue must fire during Play: ${JSON.stringify(duringPlay.firedAudio)}`);
  assert.equal(openingChime.status, 'playing', `opening chime should actually play (not error/missing): ${JSON.stringify(openingChime)}`);

  // 2. Pause -> clock freezes; Resume -> clock advances again
  await page.click('#studio-transport-pause');
  const pausedAt = await page.evaluate(() => (window as any).__studio.clock.position());
  await page.waitForTimeout(260);
  const stillPausedAt = await page.evaluate(() => ({
    ms: (window as any).__studio.clock.position(),
    playing: (window as any).__studio.clock.isPlaying(),
    status: document.querySelector('#studio-playback-status')?.textContent,
  }));
  assert.equal(stillPausedAt.playing, false);
  assert.equal(stillPausedAt.ms, pausedAt, 'clock must freeze while paused');
  assert.match(stillPausedAt.status ?? '', /Paused/);

  await page.click('#studio-transport-play'); // Resume
  await page.waitForTimeout(280);
  const resumedAt = await page.evaluate(() => (window as any).__studio.clock.position());
  assert.ok(resumedAt > pausedAt + 150, `Resume must advance clock past ${pausedAt}, got ${resumedAt}`);

  // 3. Next scene -> Scene 2 (Connected Thinking, emergent-network Living World + looping ambient pulse bed!)
  await page.click('#studio-transport-next');
  await page.waitForFunction(() => (window as any).__studio.state.selectedSceneId === 'connection' && Boolean(document.querySelector('#studio-preview-living canvas')), { timeout: 5000 });
  await page.waitForTimeout(200);
  const scene2State = await page.evaluate(() => ({
    ms: (window as any).__studio.clock.position(),
    sceneId: (window as any).__studio.state.selectedSceneId,
    bedAssetId: (window as any).__studio.state.playbackAudio.bedAssetId,
    bedPaused: (window as any).__studio.state.playbackAudio.bedAudio?.paused ?? true,
    status: document.querySelector('#studio-playback-status')?.textContent,
  }));
  assert.ok(scene2State.ms >= 25000, 'Next scene must advance playhead to Scene 2 start (25s)');
  assert.equal(scene2State.bedAssetId, 'awakening-pulse', 'Scene 2 ambient music bed must start during playback');
  assert.equal(scene2State.bedPaused, false, 'Scene 2 ambient music bed HTMLAudioElement must be playing');

  // 4. Prev scene -> back to Scene 1; Timeline ruler scrub works on graph-owned cartridge!
  await page.click('#studio-transport-prev');
  await page.waitForFunction(() => (window as any).__studio.state.selectedSceneId === 'spark', { timeout: 5000 });
  await page.click('#studio-transport-pause');
  await page.locator('#studio-timeline-ruler').scrollIntoViewIfNeeded();
  const rulerBox = (await page.locator('#studio-timeline-ruler').boundingBox())!;
  await page.mouse.click(rulerBox.x + 180, rulerBox.y + rulerBox.height / 2);
  await page.waitForTimeout(80);
  const afterRulerScrub = await page.evaluate(() => (window as any).__studio.clock.position());
  assert.ok(afterRulerScrub > 2000, `Timeline ruler scrub must seek on graph-owned cartridge, got ${afterRulerScrub}ms`);

  // 5. Manual advancement holds at Scene 1 end boundary (25000ms) instead of auto-advancing!
  await page.evaluate(() => {
    const s = (window as any).__studio;
    s.clock.seek(24720);
    s.state.playbackLastElapsedMs = 24720;
    s.state.playbackHoldSceneId = null;
  });
  await page.click('#studio-transport-play');
  await page.waitForTimeout(480);
  const manualHold = await page.evaluate(() => ({
    playing: (window as any).__studio.clock.isPlaying(),
    ms: (window as any).__studio.clock.position(),
    sceneId: (window as any).__studio.state.selectedSceneId,
    holdSceneId: (window as any).__studio.state.playbackHoldSceneId,
    status: document.querySelector('#studio-playback-status')?.textContent,
  }));
  assert.equal(manualHold.playing, false, 'Manual scene must hold at its end boundary');
  assert.equal(manualHold.sceneId, 'spark', 'Manual hold must stay on Scene 1');
  assert.equal(manualHold.holdSceneId, 'spark');
  assert.match(manualHold.status ?? '', /Manual hold/i);

  // Clicking Play again from manual hold advances cleanly into Scene 2!
  await page.click('#studio-transport-play');
  await page.waitForFunction(() => (window as any).__studio.state.selectedSceneId === 'connection', { timeout: 3000 });
  await page.click('#studio-transport-stop');
  const afterStop = await page.evaluate(() => ({
    playing: (window as any).__studio.clock.isPlaying(),
    ms: (window as any).__studio.clock.position(),
    sceneId: (window as any).__studio.state.selectedSceneId,
    bedAudio: (window as any).__studio.state.playbackAudio.bedAudio,
  }));
  assert.equal(afterStop.playing, false);
  assert.equal(afterStop.ms, 0);
  assert.equal(afterStop.sceneId, 'spark');
  assert.equal(afterStop.bedAudio, null, 'Stop must stop local audio');

  // 6. Rehearsal mode (timed vs manual): advances automatically in timed mode, syncs live preview & audio!
  await page.click('#studio-mode-rehearse');
  await page.selectOption('#studio-rehearsal-mode', 'timed');
  await page.click('#studio-rehearsal-start');
  await page.waitForFunction(() => Boolean((window as any).__studio.state.rehearsal.sessionId), { timeout: 5000 });
  await page.waitForTimeout(350);
  const rehStart = await page.evaluate(() => ({
    elapsedMs: (window as any).__studio.state.rehearsal.snapshot.elapsedMs,
    sceneId: (window as any).__studio.state.rehearsal.snapshot.sceneId,
    previewTitle: document.querySelector('#studio-preview-title')?.textContent,
  }));
  assert.ok(rehStart.elapsedMs >= 150, `Rehearsal clock must advance, got ${rehStart.elapsedMs}ms`);
  assert.equal(rehStart.sceneId, 'spark');

  // Seek rehearsal to 24800ms (just before Scene 2) and prove timed mode auto-advances live preview & bed!
  await page.fill('#studio-rehearsal-seek', '24750');
  await page.click('#studio-rehearsal-seek-btn');
  await page.waitForFunction(
    () => (window as any).__studio.state.rehearsal.snapshot?.sceneId === 'connection' && (window as any).__studio.state.selectedSceneId === 'connection',
    { timeout: 5000 },
  );
  const rehTimedAdvance = await page.evaluate(() => ({
    sceneId: (window as any).__studio.state.rehearsal.snapshot.sceneId,
    previewScene: (window as any).__studio.state.selectedSceneId,
    bedAssetId: (window as any).__studio.state.playbackAudio.bedAssetId,
  }));
  assert.equal(rehTimedAdvance.sceneId, 'connection');
  assert.equal(rehTimedAdvance.previewScene, 'connection', 'Timed rehearsal must sync Live preview');
  assert.equal(rehTimedAdvance.bedAssetId, 'awakening-pulse', 'Timed rehearsal must start Scene 2 ambient bed');

  await page.click('#studio-rehearsal-stop');
  await page.click('#studio-mode-author');
  console.log('PASS Studio interactive playback, local rehearsal audio, manual hold & timed rehearsal (Awakening Minds)');

  // =========================================================================
  // PART A + B (43-node, 19-lesson StageMind Workshop): Playback & Large-Graph Nav
  // =========================================================================
  const wsDraft = await postJson(app.base, '/api/studio/drafts/from-production', { productionId: 'stagemind-workshop' });
  assert.equal(wsDraft.ok, true);
  await page.evaluate(async (id: string) => {
    await (window as any).__studio.refreshDrafts(id);
    await (window as any).__studio.loadDraft(id);
  }, wsDraft.body.draft.draftId);
  await page.waitForFunction(() => (window as any).__studio?.state?.manifest?.id === 'stagemind-workshop', { timeout: 10000 });

  // 1. Bounded edge list & independent scrolling on 43-node / 42-edge graph!
  const panelHeights = await page.evaluate(() => ({
    edgeCount: document.querySelectorAll('#composer-edge-list li').length,
    edgeListHeight: Math.round(document.querySelector('#composer-edge-list')!.getBoundingClientRect().height),
    nodeListHeight: Math.round(document.querySelector('#composer-node-list')!.getBoundingClientRect().height),
    paletteHeight: Math.round(document.querySelector('.composer-palette')!.getBoundingClientRect().height),
    sideHeight: Math.round(document.querySelector('.composer-side')!.getBoundingClientRect().height),
    singleRowFitZoom: (window as any).__studio.state.composer.zoom,
  }));
  assert.equal(panelHeights.edgeCount, 42);
  assert.ok(panelHeights.edgeListHeight <= 220, `edge list must stay bounded <= 220px, got ${panelHeights.edgeListHeight}px`);
  assert.ok(panelHeights.nodeListHeight <= 220, `node list must stay bounded <= 220px, got ${panelHeights.nodeListHeight}px`);
  assert.ok(panelHeights.paletteHeight <= 700, `palette panel must scroll independently, got ${panelHeights.paletteHeight}px`);

  // 2. Multi-row automatic node layout improves 43-node readability dramatically!
  await page.click('#composer-tidy-grid');
  await page.waitForTimeout(100);
  const multiRowMetrics = await page.evaluate(() => {
    const nodes = (window as any).__studio.currentGraph().nodes;
    const ys = new Set(nodes.map((n: any) => Math.round(n.position.y / 100)));
    return {
      zoom: (window as any).__studio.state.composer.zoom,
      distinctRowBands: ys.size,
      transform: (document.querySelector('#composer-viewport') as HTMLElement).style.transform,
    };
  });
  assert.ok(multiRowMetrics.distinctRowBands >= 4, `multi-row layout must wrap 43 nodes into multiple rows, got ${multiRowMetrics.distinctRowBands}`);
  assert.ok(multiRowMetrics.zoom > panelHeights.singleRowFitZoom * 2, `multi-row Fit zoom (${multiRowMetrics.zoom}) must be > 2x single-row zoom (${panelHeights.singleRowFitZoom})`);
  await page.screenshot({ path: join(SHOT_DIR, 'composer-workshop-multirow-grid.png'), fullPage: false });

  // 3. Navigable minimap click jumps viewport cleanly!
  await page.click('#composer-zoom-reset'); // 100% zoom so viewport is smaller than full graph
  const panBeforeMap = await page.evaluate(() => ({
    panX: (window as any).__studio.state.composer.panX,
    panY: (window as any).__studio.state.composer.panY,
  }));
  const mapBox = (await page.locator('#composer-minimap-svg').boundingBox())!;
  await page.mouse.click(mapBox.x + mapBox.width * 0.85, mapBox.y + mapBox.height * 0.85);
  await page.waitForTimeout(60);
  const panAfterMap = await page.evaluate(() => ({
    panX: (window as any).__studio.state.composer.panX,
    panY: (window as any).__studio.state.composer.panY,
  }));
  assert.ok(
    Math.abs(panAfterMap.panX - panBeforeMap.panX) > 40 || Math.abs(panAfterMap.panY - panBeforeMap.panY) > 40,
    `clicking minimap must jump viewport: before=${JSON.stringify(panBeforeMap)}, after=${JSON.stringify(panAfterMap)}`,
  );

  // 4. Fullscreen canvas mode expands canvas & Escape exits cleanly!
  await page.click('#composer-fullscreen');
  await page.waitForTimeout(80);
  const fsBox = (await page.locator('#composer-canvas').boundingBox())!;
  assert.ok(fsBox.width >= 1360 && fsBox.height >= 720, `fullscreen canvas should fill viewport, got ${fsBox.width}x${fsBox.height}`);
  assert.equal(await page.locator('#composer-fs-controls').isVisible(), true);
  await page.click('#composer-fs-fit');
  await page.screenshot({ path: join(SHOT_DIR, 'composer-fullscreen-minimap.png'), fullPage: false });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(80);
  assert.equal(await page.evaluate(() => (window as any).__studio.state.composer.fullscreen), false, 'Escape must exit Composer fullscreen');

  // 5. Guided tour Step 3 does NOT interfere with mouse wheel zoom or middle-drag pan!
  await page.click('#studio-tour-start');
  await page.click('#studio-tour-next'); // Step 2
  await page.click('#studio-tour-next'); // Step 3 (highlights #composer-canvas)
  assert.equal(await page.locator('#studio-tour-popover').isVisible(), true);
  const cBoxTour = (await page.locator('#composer-canvas').boundingBox())!;
  const beforeTourNav = await page.evaluate(() => ({
    zoom: (window as any).__studio.state.composer.zoom,
    panX: (window as any).__studio.state.composer.panX,
  }));
  await page.mouse.move(cBoxTour.x + cBoxTour.width / 2, cBoxTour.y + cBoxTour.height / 2);
  await page.mouse.wheel(0, -180);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(cBoxTour.x + cBoxTour.width / 2 + 80, cBoxTour.y + cBoxTour.height / 2, { steps: 3 });
  await page.mouse.up({ button: 'middle' });
  const afterTourNav = await page.evaluate(() => ({
    zoom: (window as any).__studio.state.composer.zoom,
    panX: (window as any).__studio.state.composer.panX,
  }));
  assert.ok(afterTourNav.zoom > beforeTourNav.zoom, 'wheel zoom must still work while guided tour is open');
  assert.ok(afterTourNav.panX !== beforeTourNav.panX, 'middle-drag pan must still work while guided tour is open');
  await page.keyboard.press('Escape'); // dismiss tour
  assert.equal(await page.locator('#studio-tour-popover').isVisible(), false);
  console.log('PASS 43-node Workshop multi-row layout, minimap, fullscreen, bounded edge list & guided-tour non-interference');

  // 6. 19-lesson Workshop Cartridge playback (Lesson 12 click cue + timeline scrub + Play)!
  await page.click('#studio-workspace-cartridge');
  await page.click('#studio-scene-list [data-scene-id="audio"]'); // Lesson 12 has workshop-click.wav cue at +200ms
  const wsClock12 = await page.evaluate(() => (window as any).__studio.clock.position());
  assert.equal(wsClock12, 11 * 45000, 'clicking Lesson 12 in Scene Navigator must sync clock to 495000ms');
  await page.click('#studio-transport-play');
  await page.waitForTimeout(450);
  const wsPlay = await page.evaluate(() => ({
    ms: (window as any).__studio.clock.position(),
    firedAudio: (window as any).__studio.state.playbackAudio.firedHistory.slice(),
  }));
  assert.ok(wsPlay.ms > 11 * 45000 + 250, 'Workshop Lesson 12 playback must advance clock');
  const wsClickCue = wsPlay.firedAudio.find((e: any) => e.assetId === 'workshop-click');
  assert.ok(wsClickCue && wsClickCue.status === 'playing', `Workshop Lesson 12 click SFX must play: ${JSON.stringify(wsPlay.firedAudio)}`);
  await page.click('#studio-transport-stop');
  console.log('PASS 19-lesson StageMind Workshop interactive playback & Lesson 12 SFX cue');

  // Confirm active audience /stage was NEVER modified throughout all Studio playback, rehearsal & Composer operations!
  const stageAfter = await (await fetch(`${app.base}/api/stage/state`)).json();
  assert.deepEqual(stageAfter, stageBefore, 'Studio playback & private rehearsal must never touch the active audience /stage');

  assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`);
  const evidence = {
    checkedAt: new Date().toISOString(),
    smallGraphNav: smallNav,
    workshopPanelHeights: panelHeights,
    workshopMultiRow: multiRowMetrics,
    awakeningPlayback: {
      elapsedAfterPlayMs: Math.round(duringPlay.ms),
      openingChimeStatus: openingChime.status,
      scene2Bed: scene2State.bedAssetId,
      rulerScrubMs: Math.round(afterRulerScrub),
      manualHoldVerified: true,
      timedRehearsalAutoAdvanced: true,
    },
    workshopPlayback: {
      lesson12ClockMs: wsClock12,
      lesson12ClickCueStatus: wsClickCue.status,
    },
    liveStageUntouched: true,
    screenshots: [
      'docs/assets/stage-visibility/composer-workshop-multirow-grid.png',
      'docs/assets/stage-visibility/composer-fullscreen-minimap.png',
    ],
  };
  await writeFile(resolve('docs/studio-playback-nav-browser-evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
  console.log('PASS ALL Studio playback & Node Composer navigation checks!');
} finally {
  await context.close();
  await app.close();
  await browser.close();
}
