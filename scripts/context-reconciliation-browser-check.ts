import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { CanvasStudioController, startCanvasStudio } from './canvas-studio.ts';
import { createSimulatorProvider } from '../server/conversation-simulator.ts';

const EVIDENCE_DIR = resolve('.stagemind/mission-012');
const SHOT_DIR = join(EVIDENCE_DIR, 'screenshots');
const PLAYWRIGHT_CANDIDATES = [process.env.PLAYWRIGHT_MODULE, 'playwright'].filter(Boolean) as string[];
const settle = (ms = 40) => new Promise((resolveFn) => setTimeout(resolveFn, ms));

async function loadChromium(): Promise<any> {
  const { pathToFileURL } = await import('node:url');
  for (const raw of PLAYWRIGHT_CANDIDATES) {
    const specifier = raw.startsWith('/') ? pathToFileURL(raw).href : raw;
    try {
      const mod = await import(specifier);
      if (mod.chromium) return mod.chromium;
    } catch {
      // Try next.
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

async function state(port: number): Promise<any> {
  return (await (await fetch(`http://127.0.0.1:${port}/api/studio/state`)).json());
}

async function conversation(port: number): Promise<any> {
  return (await (await fetch(`http://127.0.0.1:${port}/api/studio/conversation`)).json()).conversation;
}

async function waitState(port: number, predicate: (value: any) => boolean, timeoutMs = 10000): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let last: any = null;
  while (Date.now() < deadline) {
    last = await state(port);
    if (predicate(last)) return last;
    await settle(30);
  }
  throw new Error(`Timed out waiting for Studio state: ${JSON.stringify(last?.snapshot)}`);
}

async function sendChat(page: any, port: number, message: string): Promise<any> {
  const before = await conversation(port);
  const beforeCount = before.messages.length;
  // Wait for the composer's prior request to settle before sending the next one.
  await page.waitForFunction(
    () => {
      const input = document.querySelector('#chat-input') as HTMLTextAreaElement | null;
      const clear = document.querySelector('#chat-clear') as HTMLButtonElement | null;
      return Boolean(input && clear && !clear.disabled && input.value.trim() === '');
    },
    null,
    { timeout: 5000 },
  );
  await page.fill('#chat-input', message);
  await page.waitForFunction(
    () => {
      const send = document.querySelector('#chat-send') as HTMLButtonElement | null;
      return Boolean(send && !send.disabled);
    },
    null,
    { timeout: 5000 },
  );
  await page.press('#chat-input', 'Enter');
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const current = await conversation(port);
    if (current.messages.length >= beforeCount + 2 && current.generationState !== 'generating') return current;
    await settle(30);
  }
  throw new Error(`Timed out waiting for chat reply: ${message}`);
}

async function main(): Promise<void> {
  await mkdir(EVIDENCE_DIR, { recursive: true });
  const chromium = await loadChromium();
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const controller = new CanvasStudioController({
    providers: [createSimulatorProvider()],
    defaultProviderId: 'simulator',
    visualMemory: { enabled: false, dir: join(EVIDENCE_DIR, 'unused-context-memory') },
  });
  const studio = await startCanvasStudio({ port: 0, controller });
  const context = await browser.newContext();
  const page = await context.newPage();
  const screenshots: string[] = [];
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const externalRequests: string[] = [];
  page.on('pageerror', (error: Error) => pageErrors.push(error.message));
  page.on('console', (message: any) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  page.on('request', (request: any) => {
    const url = request.url();
    if (!url.startsWith('http://127.0.0.1:') && !url.startsWith('data:') && !url.startsWith('blob:')) externalRequests.push(url);
  });
  try {
    await page.setViewportSize({ width: 1680, height: 1050 });
    await page.goto(`http://127.0.0.1:${studio.port}/studio`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => (document.querySelector('#chat-provider-status')?.textContent ?? '').includes('Offline Simulator'));

    await sendChat(page, studio.port, 'Draw a rectangle.');
    await waitState(studio.port, (value) => value.snapshot.pendingRevision === 1);
    await page.click('#approve-pending');
    await waitState(studio.port, (value) => value.snapshot.approvedRevision === 1 && value.snapshot.pendingRevision === null);
    await sendChat(page, studio.port, "Change the rectangle's colour to red.");
    await waitState(studio.port, (value) => value.snapshot.pendingRevision === 2);
    await page.click('#approve-pending');
    const beforeManualClear = await waitState(studio.port, (value) => value.snapshot.approvedRevision === 2 && value.snapshot.pendingRevision === null);
    const rectId = beforeManualClear.documents.approved.components[0].elements.find((entry: any) => entry.kind === 'rect').id;
    assert.ok(rectId);

    await page.click('#clear-canvas');
    const manualCleared = await waitState(studio.port, (value) => value.documents.approved === null && value.snapshot.pendingRevision === null);
    assert.ok(manualCleared.snapshot.approvedRevision > 2);
    const manualInspect = await sendChat(page, studio.port, 'What is currently drawn?');
    const manualReply = manualInspect.messages.at(-1).content;
    assert.match(manualReply, /approved canvas is empty/i);
    assert.match(manualReply, /no drawing elements currently exist/i);
    assert.equal(manualReply.includes(rectId), false);
    const manualConversation = await conversation(studio.port);
    assert.equal(manualConversation.references.recentlyModified.length, 0);
    assert.equal(manualConversation.references.selectedElementId, null);
    assert.ok(manualConversation.references.historicalDrawings.some((entry: any) => entry.reason === 'cleared' && entry.elementIds.includes(rectId)));
    screenshots.push(await shot(page, 'context-01-manual-clear-empty.png'));

    const manualRestore = await sendChat(page, studio.port, 'Restore the previous drawing.');
    assert.match(manualRestore.messages.at(-1).content, /Undid the previous approved canvas revision/i);
    const restored = await waitState(studio.port, (value) => value.documents.approved !== null);
    assert.ok(restored.documents.approved.components[0].elements.some((entry: any) => entry.id === rectId));
    const restoredConversation = await conversation(studio.port);
    assert.equal(restoredConversation.references.recentlyModified.length, 0, 'restored element does not inherit stale references');
    screenshots.push(await shot(page, 'context-02-manual-restore.png'));

    const aiClear = await sendChat(page, studio.port, 'Clear the canvas.');
    assert.equal(aiClear.messages.at(-1).content.includes('refused'), false);
    const aiCleared = await waitState(studio.port, (value) => value.documents.approved === null);
    const aiInspect = await sendChat(page, studio.port, 'What is currently drawn?');
    assert.match(aiInspect.messages.at(-1).content, /approved canvas is empty/i);
    const aiConversation = await conversation(studio.port);
    assert.equal(aiConversation.references.recentlyModified.length, 0);
    assert.equal(aiConversation.references.selectedElementId, null);
    assert.ok(aiConversation.references.historicalDrawings.some((entry: any) => entry.reason === 'cleared' && entry.elementIds.includes(rectId)));
    screenshots.push(await shot(page, 'context-03-ai-clear-empty.png'));

    const aiRestore = await sendChat(page, studio.port, 'Restore the previous drawing.');
    assert.match(aiRestore.messages.at(-1).content, /Undid the previous approved canvas revision/i);
    await waitState(studio.port, (value) => value.documents.approved !== null);
    screenshots.push(await shot(page, 'context-04-ai-clear-restored.png'));

    assert.equal(pageErrors.length, 0);
    assert.equal(consoleErrors.length, 0);
    assert.equal(externalRequests.length, 0);
    const evidence = {
      ok: true,
      manualClear: {
        approvedRevisionAfterClear: manualCleared.snapshot.approvedRevision,
        reply: manualReply,
        historicalElementIds: manualConversation.references.historicalDrawings.flatMap((entry: any) => entry.elementIds),
        restoredApprovedRevision: restored.snapshot.approvedRevision,
      },
      aiClear: {
        approvedRevisionAfterClear: aiCleared.snapshot.approvedRevision,
        reply: aiInspect.messages.at(-1).content,
        historicalElementIds: aiConversation.references.historicalDrawings.flatMap((entry: any) => entry.elementIds),
      },
      screenshots,
      pageErrors,
      consoleErrors,
      externalRequests,
    };
    await writeFile(join(EVIDENCE_DIR, 'context-reconciliation-browser-evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify({ ok: true, screenshots, pageErrors, consoleErrors, externalRequests }, null, 2));
  } finally {
    await context.close();
    await studio.close();
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
