import assert from 'node:assert/strict';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { CanvasStudioController, startCanvasStudio } from './canvas-studio.ts';
import { createSimulatorProvider } from '../server/conversation-simulator.ts';

const EVIDENCE_DIR = resolve('.stagemind/mission-012');
const SHOT_DIR = join(EVIDENCE_DIR, 'screenshots');
const MEMORY_DIR = join(EVIDENCE_DIR, 'visual-memory-data');
const DISABLED_DIR = join(EVIDENCE_DIR, 'visual-memory-disabled');
const PLAYWRIGHT_CANDIDATES = [process.env.PLAYWRIGHT_MODULE, 'playwright'].filter(Boolean) as string[];

const ui = {
  saved: {
    title: 'Feedback loop',
    tags: 'idea, action',
  },
  duplicateTitle: 'Feedback loop',
  searchMiss: 'Observer',
  searchHit: 'Feedback',
};

async function loadChromium(): Promise<any> {
  const { pathToFileURL } = await import('node:url');
  for (const raw of PLAYWRIGHT_CANDIDATES) {
    const specifier = raw.startsWith('/') ? pathToFileURL(raw).href : raw;
    try {
      const mod = await import(specifier);
      if (mod.chromium) return mod.chromium;
    } catch {
      // Try the next candidate.
    }
  }
  throw new Error('Playwright is not available. Set PLAYWRIGHT_MODULE to an existing playwright/index.mjs path.');
}

async function shot(page: any, name: string): Promise<string> {
  await mkdir(SHOT_DIR, { recursive: true });
  const path = join(SHOT_DIR, name);
  await page.screenshot({ path, fullPage: true });
  return path;
}

async function writeEvidence(name: string, data: unknown): Promise<string> {
  await mkdir(EVIDENCE_DIR, { recursive: true });
  const path = join(EVIDENCE_DIR, name);
  await writeFile(path, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  return path;
}

const settle = (ms = 30) => new Promise((resolveFn) => setTimeout(resolveFn, ms));

async function api(port: number, path: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; data: any }> {
  const method = init.method ?? 'GET';
  const headers: Record<string, string> = {};
  if (method !== 'GET') {
    headers['content-type'] = 'application/json';
    headers.origin = `http://127.0.0.1:${port}`;
  }
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers,
    ...(method !== 'GET' ? { body: JSON.stringify(init.body ?? {}) } : {}),
  });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data };
}

async function waitState(port: number, predicate: (state: any) => boolean, timeoutMs = 7000): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let last: any = null;
  while (Date.now() < deadline) {
    const { data } = await api(port, '/api/studio/state');
    last = data;
    if (predicate(last)) return last;
    await settle(25);
  }
  throw new Error(`Timed out waiting for Studio state: ${JSON.stringify(last?.snapshot ?? last)}`);
}

async function waitMemory(port: number, predicate: (memory: any) => boolean, timeoutMs = 7000): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let last: any = null;
  while (Date.now() < deadline) {
    const { data } = await api(port, '/api/studio/memory');
    last = data.memory;
    if (predicate(last)) return last;
    await settle(25);
  }
  throw new Error(`Timed out waiting for visual memory: ${JSON.stringify(last)}`);
}

async function waitFor(page: any, fn: () => boolean, timeout = 7000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await page.evaluate(fn)) return;
    await settle(25);
  }
  throw new Error('Timed out waiting for browser condition.');
}

async function openStudio(page: any, port: number): Promise<void> {
  await page.setViewportSize({ width: 1680, height: 1050 });
  await page.goto(`http://127.0.0.1:${port}/studio`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => {
    const status = document.querySelector('#chat-provider-status');
    const badge = document.querySelector('#memory-status-badge');
    return Boolean(status && status.textContent && badge && badge.textContent);
  });
}

async function main(): Promise<void> {
  await rm(MEMORY_DIR, { recursive: true, force: true });
  await rm(DISABLED_DIR, { recursive: true, force: true });
  await mkdir(EVIDENCE_DIR, { recursive: true });
  const chromium = await loadChromium();
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const screenshots: string[] = [];
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const externalRequests: string[] = [];

  async function newPage(): Promise<{ context: any; page: any }> {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.addInitScript(() => {
      window.__micRequested = false;
      window.__cameraRequested = false;
      try {
        Object.defineProperty(navigator, 'mediaDevices', {
          configurable: true,
          value: {
            getUserMedia: async () => {
              window.__micRequested = true;
              throw new Error('media permission should not be requested');
            },
          },
        });
      } catch {
        // Ignore override restrictions in headless browsers.
      }
    });
    page.on('pageerror', (error: Error) => pageErrors.push(error.message));
    page.on('console', (message: any) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    page.on('request', (request: any) => {
      const url = request.url();
      if (!url.startsWith('http://127.0.0.1:') && !url.startsWith('data:') && !url.startsWith('blob:')) externalRequests.push(url);
    });
    return { context, page };
  }

  const results: Array<{ name: string; passed: boolean }> = [];
  const evidence: Record<string, unknown> = {
    enabledPersistence: {},
    disabledRetention: {},
    screenshots: [],
    pageErrors,
    consoleErrors,
    externalRequests,
  };

  try {
    const controller = new CanvasStudioController({
      providers: [createSimulatorProvider()],
      defaultProviderId: 'simulator',
      visualMemory: { enabled: true, dir: MEMORY_DIR },
    });
    controller.loadBuiltIn('01-basic-shapes');
    assert.equal(controller.stepForward().ok, true);
    assert.equal(controller.stepForward().ok, true);
    const studio = await startCanvasStudio({ port: 0, controller });
    const { context, page } = await newPage();
    try {
      await openStudio(page, studio.port);
      await waitFor(page, () => document.querySelector('#memory-status-badge')?.textContent === 'ON');
      assert.equal(await page.$eval('#memory-save', (el: any) => el.disabled), false);

      await page.fill('#memory-title', ui.saved.title);
      await page.fill('#memory-tags', ui.saved.tags);
      await page.click('#memory-save');
      await waitFor(page, () => document.querySelectorAll('.memory-card').length === 1);
      const firstCard = await page.$eval('.memory-card', (el: any) => ({
        drawingId: el.dataset.drawingId,
        title: el.querySelector('.memory-card-title')?.textContent,
        meta: el.querySelector('.memory-card-meta')?.textContent,
        tags: [...el.querySelectorAll('.memory-tag')].map((node: any) => node.textContent),
        hasThumbnail: Boolean(el.querySelector('.memory-thumb svg')),
        hasVersionRow: Boolean(el.querySelector('.memory-version-row')),
        hasTimestamp: /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(el.textContent ?? ''),
      }));
      const firstDrawingId = firstCard.drawingId as string;
      assert.ok(firstDrawingId);
      assert.equal(firstCard.title, ui.saved.title);
      assert.match(firstCard.meta ?? '', /approved r1/);
      assert.deepEqual(firstCard.tags, ['idea', 'action']);
      assert.equal(firstCard.hasThumbnail, true);
      assert.equal(firstCard.hasVersionRow, true);
      assert.equal(firstCard.hasTimestamp, true);
      screenshots.push(await shot(page, 'memory-01-saved.png'));

      await page.fill('#memory-search', ui.searchMiss);
      await waitFor(page, () => document.querySelectorAll('.memory-card').length === 0);
      const missText = await page.$eval('#memory-list', (el: any) => el.textContent ?? '');
      assert.match(missText, /No saved drawings match/);
      await page.fill('#memory-search', ui.searchHit);
      await waitFor(page, () => document.querySelectorAll('.memory-card').length === 1);
      screenshots.push(await shot(page, 'memory-02-search.png'));

      await page.fill('#memory-search', '');
      await page.fill('#memory-title', ui.duplicateTitle);
      await page.fill('#memory-tags', '');
      await page.click('#memory-save-new');
      await waitFor(page, () => document.querySelectorAll('.memory-card').length === 2);
      const duplicateCards = await page.$$eval('.memory-card', (nodes: any[]) => nodes.map((node) => ({
        drawingId: node.dataset.drawingId,
        title: node.querySelector('.memory-card-title')?.textContent,
      })));
      assert.equal(duplicateCards.length, 2);
      assert.equal(duplicateCards[0]!.title, ui.duplicateTitle);
      assert.equal(duplicateCards[1]!.title, ui.duplicateTitle);
      assert.notEqual(duplicateCards[0]!.drawingId, duplicateCards[1]!.drawingId);
      screenshots.push(await shot(page, 'memory-03-duplicate-names.png'));

      await page.evaluate((drawingId) => {
        const card = document.querySelector(`.memory-card[data-drawing-id="${drawingId}"]`);
        const button = card ? Array.from(card.querySelectorAll('.memory-actions button')).find((node) => node.textContent?.includes('Restore latest')) : null;
        if (button) button.click();
      }, firstDrawingId);
      await page.waitForFunction(() => (document.querySelector('#memory-message')?.textContent ?? '').includes('Restored'));
      const restoredState = await waitState(studio.port, (state) => state.snapshot?.pendingRevision === 2);
      assert.equal(restoredState.snapshot.approvedRevision, 1, 'restore into pending preview never overwrites approved');
      assert.ok(restoredState.documents.pending);
      assert.deepEqual(restoredState.documents.approved, restoredState.documents.pending);
      screenshots.push(await shot(page, 'memory-04-restored-pending.png'));

      await page.fill('#chat-input', 'Add a circle.');
      await page.press('#chat-input', 'Enter');
      const editedState = await waitState(studio.port, (state) => state.snapshot?.pendingRevision === 3);
      assert.equal(editedState.snapshot.approvedRevision, 1, 'editing restored pending does not approve');
      assert.ok(editedState.documents.pending);
      await page.click('#approve-pending');
      const approvedState = await waitState(studio.port, (state) => state.snapshot?.approvedRevision === 3 && state.snapshot?.pendingRevision === null);
      assert.ok(approvedState.documents.approved);
      await page.click('#memory-save');
      await waitMemory(studio.port, (memory) => memory.drawings.find((entry: any) => entry.drawingId === firstDrawingId)?.versionCount === 2);
      const continued = await waitMemory(studio.port, (memory) => memory.drawings.find((entry: any) => entry.drawingId === firstDrawingId)?.latest?.version === 2);
      assert.equal(continued.drawings.find((entry: any) => entry.drawingId === firstDrawingId)?.active, true);
      screenshots.push(await shot(page, 'memory-05-continued-restored.png'));

      await page.evaluate((drawingId) => {
        const card = document.querySelector(`.memory-card[data-drawing-id="${drawingId}"]`);
        const button = card ? Array.from(card.querySelectorAll('button')).find((node) => node.textContent === 'Compare') : null;
        if (button) button.click();
      }, firstDrawingId);
      await page.waitForFunction(() => (document.querySelector('#memory-message')?.textContent ?? '').includes('Compare'));
      screenshots.push(await shot(page, 'memory-06-compare.png'));

      await page.reload({ waitUntil: 'networkidle' });
      await waitFor(page, () => document.querySelectorAll('.memory-card').length === 2);
      const afterRefresh = await api(studio.port, '/api/studio/state');
      assert.equal(afterRefresh.data.snapshot.approvedRevision, 3);
      screenshots.push(await shot(page, 'memory-07-browser-refresh.png'));

      await page.click('#simulate-rollover');
      await waitFor(page, () => (document.querySelector('#top-scope')?.textContent ?? '').includes('Gen 2'));
      const rolloverMemory = await waitMemory(studio.port, (memory) => memory.drawings.length === 2);
      assert.equal(rolloverMemory.drawings.length, 2);
      screenshots.push(await shot(page, 'memory-08-session-rollover.png'));

      const memoryBeforeRestart = await waitMemory(studio.port, (memory) => memory.drawings.length === 2);
      evidence.enabledPersistence = {
        firstDrawingId,
        twoDistinctDrawingIds: duplicateCards.map((entry: any) => entry.drawingId),
        restoredPendingRevision: restoredState.snapshot.pendingRevision,
        approvedAfterEdit: approvedState.snapshot.approvedRevision,
        continuedVersion: continued.drawings.find((entry: any) => entry.drawingId === firstDrawingId)?.latest?.version,
        rolloverDrawings: rolloverMemory.drawings.length,
      };
      await context.close();
      await studio.close();

      const restartedController = new CanvasStudioController({
        providers: [createSimulatorProvider()],
        defaultProviderId: 'simulator',
        visualMemory: { enabled: true, dir: MEMORY_DIR },
      });
      const restarted = await startCanvasStudio({ port: 0, controller: restartedController });
      const restartedPage = await newPage();
      try {
        await openStudio(restartedPage.page, restarted.port);
        await waitFor(restartedPage.page, () => document.querySelectorAll('.memory-card').length === 2);
        const freshState = await api(restarted.port, '/api/studio/state');
        assert.equal(freshState.data.snapshot.approvedRevision, 0, 'restart never auto-restores a drawing or private draft');
        assert.equal(freshState.data.snapshot.pendingRevision, null);
        screenshots.push(await shot(restartedPage.page, 'memory-09-studio-restart.png'));

        const customScenario = {
          schemaVersion: 1,
          id: 'other-production-memory-check',
          title: 'Other production',
          description: 'Production isolation check for visual memory.',
          initial: {
            mode: 'explore',
            authoring: true,
            aiEnabled: true,
            productionId: 'other-production',
            productionRevision: 1,
            sessionGeneration: 1,
          },
          steps: [{ kind: 'tool', tool: 'read_show_state', arguments: {}, label: 'Read show state' }],
        };
        const loadOther = await api(restarted.port, '/api/studio/load', { method: 'POST', body: { scenario: customScenario } });
        assert.equal(loadOther.status, 200);
        const otherMemory = await waitMemory(restarted.port, (memory) => memory.scope?.productionId === 'other-production');
        assert.equal(otherMemory.drawings.length, 0, 'visual memory is isolated to the active production');
        assert.equal((await api(restarted.port, '/api/studio/state')).data.snapshot.scope.productionId, 'other-production');
        const loadOriginal = await api(restarted.port, '/api/studio/load', { method: 'POST', body: { scenarioId: '01-basic-shapes' } });
        assert.equal(loadOriginal.status, 200);
        await waitMemory(restarted.port, (memory) => memory.drawings.length === 2);
        screenshots.push(await shot(restartedPage.page, 'memory-10-production-isolation.png'));

        restartedPage.page.once('dialog', (dialog: any) => void dialog.accept());
        await restartedPage.page.evaluate((drawingId) => {
          const card = document.querySelector(`.memory-card[data-drawing-id="${drawingId}"]`);
          const button = card ? Array.from(card.querySelectorAll('.memory-actions button')).find((node) => node.textContent === 'Delete') : null;
          if (button) button.click();
        }, firstDrawingId);
        await waitFor(restartedPage.page, () => document.querySelectorAll('.memory-card').length === 1);
        assert.equal((await waitMemory(restarted.port, (memory) => memory.drawings.length === 1)).drawings.length, 1);
        screenshots.push(await shot(restartedPage.page, 'memory-11-explicit-deletion.png'));

        const files = (await readdir(MEMORY_DIR)).filter((name) => name.endsWith('.json'));
        assert.ok(files.length >= 1, 'memory file exists on disk');
        await writeFile(join(MEMORY_DIR, files[0]!), '{broken json', 'utf8');
        await restartedPage.page.click('#memory-refresh');
        await restartedPage.page.waitForFunction(() => (document.querySelector('#memory-message')?.textContent ?? '').includes('quarantined'));
        await waitFor(restartedPage.page, () => document.querySelectorAll('.memory-card').length === 0);
        const quarantined = await readdir(MEMORY_DIR);
        assert.ok(quarantined.some((name) => name.includes('.corrupt-')));
        screenshots.push(await shot(restartedPage.page, 'memory-12-corrupt-snapshot.png'));
        evidence.enabledPersistence = {
          ...(evidence.enabledPersistence as Record<string, unknown>),
          restartAutoRestored: false,
          productionIsolationEmpty: true,
          explicitDeletionRemaining: 1,
          corruptQuarantined: true,
        };
      } finally {
        await restartedPage.context.close();
        await restarted.close();
      }

      const disabledController = new CanvasStudioController({
        providers: [createSimulatorProvider()],
        defaultProviderId: 'simulator',
        visualMemory: { enabled: false, dir: DISABLED_DIR },
      });
      const disabledStudio = await startCanvasStudio({ port: 0, controller: disabledController });
      const disabledPage = await newPage();
      try {
        await openStudio(disabledPage.page, disabledStudio.port);
        await waitFor(disabledPage.page, () => document.querySelector('#memory-status-badge')?.textContent === 'OFF');
        assert.equal(await disabledPage.page.$eval('#memory-save', (el: any) => el.disabled), true);
        const disabledText = await disabledPage.page.$eval('#memory-list', (el: any) => el.textContent ?? '');
        assert.match(disabledText, /disabled/i);
        const refused = await api(disabledStudio.port, '/api/studio/memory/save', { method: 'POST', body: { title: 'Should fail' } });
        assert.equal(refused.status, 409);
        assert.equal(refused.data.code, 'memory.disabled');
        let disabledFiles: string[] = [];
        try { disabledFiles = await readdir(DISABLED_DIR); } catch { disabledFiles = []; }
        assert.equal(disabledFiles.length, 0, 'retention disabled writes nothing');
        screenshots.push(await shot(disabledPage.page, 'memory-13-retention-disabled.png'));
        evidence.disabledRetention = { badge: 'OFF', saveDisabled: true, saveStatus: refused.status, code: refused.data.code, filesWritten: disabledFiles.length };
      } finally {
        await disabledPage.context.close();
        await disabledStudio.close();
      }

      const media = await page.evaluate(() => ({ mic: (window as any).__micRequested, camera: (window as any).__cameraRequested })).catch(() => ({ mic: null, camera: null }));
      assert.equal(externalRequests.length, 0, `unexpected external requests: ${externalRequests.join(', ')}`);
      assert.equal(pageErrors.length, 0, `page errors: ${pageErrors.join('; ')}`);
      results.push({ name: 'visual-memory-panel-persistence-lifecycle', passed: true });
      evidence.enabledPersistence = { ...(evidence.enabledPersistence as Record<string, unknown>), media };
      assert.ok(memoryBeforeRestart.drawings.length === 2);
    } finally {
      await context.close().catch(() => undefined);
      await studio.close().catch(() => undefined);
    }

    evidence.results = results;
    evidence.screenshots = screenshots;
    evidence.pageErrors = pageErrors;
    evidence.consoleErrors = consoleErrors;
    evidence.externalRequests = externalRequests;
    await writeEvidence('visual-memory-browser-evidence.json', evidence);
    console.log(JSON.stringify({ ok: true, results, screenshots: screenshots.length, pageErrors, consoleErrors, externalRequests }, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
