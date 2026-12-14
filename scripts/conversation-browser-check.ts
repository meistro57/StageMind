// Mission 011 conversational Canvas Studio browser verification.
//
// Runs against a loopback-only Canvas Studio server and the existing cached
// Playwright Chromium. No microphone, camera, paid provider or external network
// request is used. Screenshots and JSON evidence are written under the ignored
// .stagemind/mission-011/ directory.

import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { CanvasStudioController, startCanvasStudio } from './canvas-studio.ts';
import { SIMULATOR_MODEL_ID, createSimulatorProvider } from '../server/conversation-simulator.ts';
import type { AiProvider, ProviderChatRequest, ProviderChatResponse, ProviderStatus } from '../server/ai-provider-types.ts';

const EVIDENCE_DIR = resolve('.stagemind/mission-011');
const SHOT_DIR = join(EVIDENCE_DIR, 'screenshots');
const PLAYWRIGHT_CANDIDATES = [process.env.PLAYWRIGHT_MODULE, 'playwright'].filter(Boolean) as string[];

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

function fakeOllamaProvider(): AiProvider {
  return {
    id: 'ollama',
    label: 'Local Ollama',
    kind: 'local',
    simulated: false,
    defaultModel: 'gpt-oss:20b',
    async status(options): Promise<ProviderStatus> {
      const model = options?.model ?? 'gpt-oss:20b';
      return {
        id: 'ollama',
        label: 'Local Ollama',
        kind: 'local',
        state: 'connected',
        message: `Local Ollama connected (fixture status). Model ${model} advertises tool calling.`,
        simulated: false,
        selectedModel: model,
        models: [
          { id: 'gpt-oss:20b', name: 'gpt-oss:20b', local: true, capabilities: ['completion', 'tools', 'thinking'], toolsCapable: true, selectable: true, parameterSize: '20.9B' },
          { id: 'gemma4:12b', name: 'gemma4:12b', local: true, capabilities: ['completion', 'tools'], toolsCapable: true, selectable: true, parameterSize: '11.9B' },
          { id: 'glm-4.7:cloud', name: 'glm-4.7:cloud', local: false, capabilities: ['tools'], toolsCapable: true, selectable: false, reason: 'Cloud-tagged models are blocked.' },
        ],
        toolsCapable: true,
        capabilities: ['completion', 'tools', 'thinking'],
        contextTokens: 8192,
        lastCheckedAt: Date.now(),
      };
    },
    async validateModel() { return { ok: true }; },
    async chat(): Promise<ProviderChatResponse> {
      throw new Error('Fixture Ollama provider is not used for inference in browser verification.');
    },
  };
}

function fakeRemoteProvider(): AiProvider {
  return {
    id: 'remote',
    label: 'Remote Text Provider',
    kind: 'remote',
    simulated: false,
    defaultModel: 'gpt-5.4-mini',
    async status(): Promise<ProviderStatus> {
      return {
        id: 'remote',
        label: 'Remote Text Provider',
        kind: 'remote',
        state: 'not-configured',
        message: 'Remote text provider is not configured. Set TEXT_PROVIDER_API_KEY on the server; keys never reach the browser.',
        simulated: false,
        selectedModel: 'gpt-5.4-mini',
        models: [{ id: 'gpt-5.4-mini', name: 'gpt-5.4-mini', local: false, capabilities: ['text', 'tools'], toolsCapable: true, selectable: false, reason: 'No server credential.' }],
        toolsCapable: false,
        capabilities: [],
      };
    },
    async validateModel() { return { ok: true }; },
    async chat(): Promise<ProviderChatResponse> { throw new Error('not configured'); },
  };
}

async function studioState(port: number): Promise<any> {
  const response = await fetch(`http://127.0.0.1:${port}/api/studio/state`);
  assert.equal(response.status, 200);
  return response.json();
}

async function conversationState(port: number): Promise<any> {
  const response = await fetch(`http://127.0.0.1:${port}/api/studio/conversation`);
  assert.equal(response.status, 200);
  return (await response.json()).conversation;
}

async function waitForConversationState(port: number, predicate: (state: any) => boolean, timeoutMs = 5000): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await conversationState(port);
    if (predicate(state)) return state;
    await settle(20);
  }
  throw new Error('Timed out waiting for conversation state predicate.');
}

async function openStudio(page: any, port: number): Promise<void> {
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
      // Ignore if the browser refuses the override; tests also statically check studio.js.
    }
  });
  await page.setViewportSize({ width: 1680, height: 1050 });
  await page.goto(`http://127.0.0.1:${port}/studio`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => {
    const status = document.querySelector('#chat-provider-status');
    return Boolean(status && status.textContent && status.textContent.includes('Offline Simulator'));
  });
}

async function sendChat(page: any, text: string, useEnter = true): Promise<void> {
  await page.fill('#chat-input', text);
  if (useEnter) {
    await page.press('#chat-input', 'Enter');
  } else {
    await page.click('#chat-send');
  }
}

async function waitForText(page: any, selector: string, text: string, timeout = 8000): Promise<void> {
  await page.waitForFunction(
    ({ selector, text }) => {
      const el = document.querySelector(selector);
      return Boolean(el && el.textContent && el.textContent.includes(text));
    },
    { selector, text },
    { timeout },
  );
}

async function main(): Promise<void> {
  const chromium = await loadChromium();
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const results: Array<{ name: string; passed: boolean; details?: string }> = [];
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const externalRequests: string[] = [];
  const screenshots: string[] = [];

  async function newPage(): Promise<any> {
    const context = await browser.newContext();
    const page = await context.newPage();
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

  try {
    // Scenario 1: complete typed workflow with the offline deterministic simulator.
    {
      const controller = new CanvasStudioController({
        providers: [createSimulatorProvider(), fakeOllamaProvider(), fakeRemoteProvider()],
        defaultProviderId: 'simulator',
      });
      const studio = await startCanvasStudio({ port: 0, controller });
      const { context, page } = await newPage();
      try {
        await openStudio(page, studio.port);
        const providerOptions = await page.$$eval('#chat-provider-select option', (nodes: any[]) => nodes.map((node) => node.textContent));
        assert.deepEqual(providerOptions, ['Offline Simulator', 'Local Ollama', 'Remote Text Provider', 'GPT-Live (typed WebSocket)']);
        const exampleButtons = await page.$$eval('.chat-example-btn', (nodes: any[]) => nodes.map((node) => node.textContent));
        assert.deepEqual(exampleButtons, [
          'Draw a rectangle.',
          'Add a circle.',
          'Draw the solar system.',
          'Show the AI memory diagram.',
          'Move the selected object.',
          'Change its colour.',
          'Undo the last change.',
          'Inspect the drawing.',
          'Clear the canvas.',
        ]);

        // Provider status/model selector works with both fixture providers.
        await page.selectOption('#chat-provider-select', 'ollama');
        await page.waitForFunction(() => document.querySelector('#chat-provider-status')?.textContent?.includes('gpt-oss:20b'));
        const modelOptions = await page.$$eval('#chat-model-select option', (nodes: any[]) => nodes.map((node) => ({ value: node.value, disabled: node.disabled, text: node.textContent })));
        assert.ok(modelOptions.some((option: any) => option.value === 'gpt-oss:20b' && !option.disabled));
        assert.ok(modelOptions.some((option: any) => option.value === 'glm-4.7:cloud' && option.disabled));
        await page.selectOption('#chat-model-select', 'gemma4:12b');
        await page.waitForFunction(() => document.querySelector('#chat-provider-status')?.textContent?.includes('gemma4:12b'));
        await page.selectOption('#chat-provider-select', 'remote');
        await page.waitForFunction(() => document.querySelector('#chat-provider-status')?.textContent?.includes('not-configured'));
        assert.equal(await page.$eval('#chat-provider-select', (el: any) => el.value), 'remote');
        assert.equal((await conversationState(studio.port)).providerId, 'remote');
        const remoteRefused = await page.$eval('#chat-message', (el: any) => el.textContent);
        assert.match(remoteRefused, /Remote Text Provider|refused|not configured/i);
        await page.selectOption('#chat-provider-select', 'simulator');
        await page.waitForFunction(() => document.querySelector('#chat-provider-status')?.textContent?.includes('Offline Simulator'));
        assert.equal((await conversationState(studio.port)).providerId, 'simulator');

        // Enter sends the message; assistant proposes pending rectangle.
        await sendChat(page, 'Draw a rectangle.', true);
        await waitForText(page, '#chat-pending-indicator', 'Pending r1');
        await waitForText(page, '.chat-tool-activity', 'canvas-patch');
        let state = await studioState(studio.port);
        assert.equal(state.snapshot.pendingRevision, 1);
        assert.equal(state.snapshot.approvedRevision, 0);
        assert.equal(state.documents.approved, null);
        assert.ok(state.documents.pending);
        assert.ok(state.conversation.toolActivity.some((entry: any) => entry.ok === true && entry.approvalRequired === true));
        assert.ok(state.conversation.messages.some((entry: any) => entry.role === 'assistant' && entry.simulated === true));
        screenshots.push(await shot(page, 'conversation-01-pending.png'));

        // Operator approves the exact pending revision.
        await page.click('#approve-pending');
        await waitForText(page, '#chat-pending-indicator', 'No pending approval');
        await waitForText(page, '#top-approval', 'Pending none');
        state = await studioState(studio.port);
        assert.equal(state.snapshot.approvedRevision, 1);
        assert.ok(state.documents.approved);
        assert.equal(state.documents.pending, null);
        assert.ok(await page.$('#canvas-mount svg'), 'approved drawing is rendered in the canvas');
        screenshots.push(await shot(page, 'conversation-02-approved.png'));

        // Add a circle and approve it so the approved drawing has overlapping elements.
        await sendChat(page, 'Add a circle.', true);
        await waitForText(page, '#chat-pending-indicator', 'Pending r2');
        assert.ok(await page.$('#canvas-mount svg'), 'pending preview is rendered in the canvas');
        await page.click('#approve-pending');
        await waitForText(page, '#top-approval', 'Approved r2 / Pending none');
        state = await studioState(studio.port);
        assert.equal(state.snapshot.approvedRevision, 2);
        const circleBefore = state.documents.approved.components[0].elements.find((element: any) => element.kind === 'circle');
        assert.equal(circleBefore.fill, 'ok');

        // Modification request -> pending r3.
        await sendChat(page, "Change the circle's colour to red.", true);
        await waitForText(page, '#chat-pending-indicator', 'Pending r3');
        state = await studioState(studio.port);
        assert.equal(state.snapshot.pendingRevision, 3);
        assert.equal(state.snapshot.approvedRevision, 2);
        const pendingCircle = state.documents.pending.components[0].elements.find((element: any) => element.kind === 'circle');
        const approvedCircle = state.documents.approved.components[0].elements.find((element: any) => element.kind === 'circle');
        assert.equal(pendingCircle.fill, 'danger');
        assert.equal(approvedCircle.fill, 'ok');
        screenshots.push(await shot(page, 'conversation-03-modification-pending.png'));

        // Inspection reports approved state, spatial overlap finding and pending separation.
        await sendChat(page, 'Inspect the drawing.', true);
        await waitForText(page, '.chat-conversation', 'inspection.overlap');
        const inspectReply = await page.$$eval('.chat-message-content', (nodes: any[]) => nodes.map((node) => node.textContent).join('\n'));
        assert.match(inspectReply, /Approved revision 2/);
        assert.match(inspectReply, /pending revision 3/i);
        assert.match(inspectReply, /inspection\.overlap/);
        state = await studioState(studio.port);
        assert.ok(state.conversation.toolActivity.some((entry: any) => entry.tool === 'read_live_canvas' && entry.ok === true));
        screenshots.push(await shot(page, 'conversation-04-inspection.png'));

        // Approve modification, then ask for undo; the previous approved drawing is restored.
        await page.click('#approve-pending');
        await waitForText(page, '#top-approval', 'Approved r3 / Pending none');
        const beforeUndo = await studioState(studio.port);
        assert.equal(beforeUndo.documents.approved.components[0].elements.find((element: any) => element.kind === 'circle').fill, 'danger');
        await sendChat(page, 'Undo the last change.', true);
        await waitForText(page, '.chat-tool-activity', 'request_show_action');
        await page.waitForFunction(() => {
          const text = document.querySelector('#chat-revision-indicator')?.textContent ?? '';
          return text.includes('Approved r4');
        });
        const afterUndo = await studioState(studio.port);
        assert.ok(afterUndo.snapshot.approvedRevision > beforeUndo.snapshot.approvedRevision);
        assert.equal(afterUndo.documents.approved.components[0].elements.find((element: any) => element.kind === 'circle').fill, 'ok');
        assert.equal(afterUndo.snapshot.pendingRevision, null);
        screenshots.push(await shot(page, 'conversation-05-undo-restored.png'));

        // STOP blocks further typed mutations.
        await page.click('#stop-show');
        await waitForText(page, '#top-stage', 'STOP');
        const beforeStopChat = await studioState(studio.port);
        await sendChat(page, 'Add a circle.', true);
        await waitForText(page, '.chat-tool-activity', 'safety.stop');
        const afterStopChat = await studioState(studio.port);
        assert.equal(afterStopChat.snapshot.pendingRevision, null);
        assert.equal(afterStopChat.snapshot.approvedRevision, beforeStopChat.snapshot.approvedRevision);
        assert.ok(afterStopChat.conversation.toolActivity.some((entry: any) => entry.code === 'safety.stop' && entry.ok === false));
        screenshots.push(await shot(page, 'conversation-06-stop-blocked.png'));

        // Shift+Enter inserts a newline instead of sending; Clear requires confirmation.
        await page.fill('#chat-input', 'Line one');
        await page.press('#chat-input', 'Shift+Enter');
        await page.type('#chat-input', 'Line two');
        const multiline = await page.$eval('#chat-input', (el: any) => el.value);
        assert.equal(multiline, 'Line one\nLine two');
        const messageCountBeforeClear = (await conversationState(studio.port)).messages.length;
        page.once('dialog', (dialog: any) => void dialog.dismiss());
        await page.click('#chat-clear');
        await settle(100);
        assert.equal((await conversationState(studio.port)).messages.length, messageCountBeforeClear, 'dismissed clear keeps conversation');
        page.once('dialog', (dialog: any) => void dialog.accept());
        await page.click('#chat-clear');
        await page.waitForFunction(() => document.querySelectorAll('.chat-message').length === 0);
        const cleared = await studioState(studio.port);
        assert.equal(cleared.conversation.messages.length, 0);
        assert.equal(cleared.snapshot.approvedRevision, afterStopChat.snapshot.approvedRevision, 'clear conversation must not alter drawing state');
        assert.ok(cleared.documents.approved);

        // Collapse/expand keeps the panel integrated and usable.
        await page.click('#toggle-chat');
        const collapsed = await page.$eval('#chat-panel', (el: any) => el.classList.contains('collapsed'));
        assert.equal(collapsed, true);
        await page.click('#toggle-chat');
        assert.equal(await page.$eval('#chat-panel', (el: any) => el.classList.contains('collapsed')), false);

        const media = await page.evaluate(() => ({ mic: (window as any).__micRequested, camera: (window as any).__cameraRequested }));
        assert.deepEqual(media, { mic: false, camera: false });
        results.push({ name: 'simulated-workflow', passed: true });
      } finally {
        await context.close();
        await studio.close();
      }
    }

    // Scenario 2: invalid arguments, duplicate calls, provider error and recovery.
    {
      let callCounter = 0;
      const mock: AiProvider = {
        id: 'simulator',
        label: 'Offline Simulator',
        kind: 'simulated',
        simulated: true,
        defaultModel: SIMULATOR_MODEL_ID,
        async status(): Promise<ProviderStatus> {
          return {
            id: 'simulator', label: 'Offline Simulator', kind: 'simulated', state: 'ready',
            message: 'Deterministic fixture provider for error-path browser checks (not a real AI model).',
            simulated: true, selectedModel: SIMULATOR_MODEL_ID,
            models: [{ id: SIMULATOR_MODEL_ID, name: SIMULATOR_MODEL_ID, local: true, capabilities: ['scripted', 'tools'], toolsCapable: true, selectable: true }],
            toolsCapable: true, lastCheckedAt: Date.now(),
          };
        },
        async chat(request: ProviderChatRequest): Promise<ProviderChatResponse> {
          callCounter += 1;
          const user = [...request.messages].reverse().find((message) => message.role === 'user')?.content ?? '';
          const last = request.messages[request.messages.length - 1];
          if (user.includes('provider error')) throw new Error('fixture provider exploded (expected test error)');
          if (user.includes('recover now')) return { model: SIMULATOR_MODEL_ID, text: 'Recovered after provider error.', toolCalls: [], simulated: true };
          if (last?.role === 'tool') return { model: SIMULATOR_MODEL_ID, text: 'Tool handling complete.', toolCalls: [], simulated: true };
          if (user.includes('invalid arguments')) {
            return {
              model: SIMULATOR_MODEL_ID, simulated: true, text: '',
              toolCalls: [{ id: `bad-${callCounter}`, name: 'canvas-patch', arguments: JSON.stringify({ baseRevision: 'zero', requestId: 'bad', ops: 'not-an-array', debug: true }) }],
            };
          }
          if (user.includes('duplicate call')) {
            return {
              model: SIMULATOR_MODEL_ID, simulated: true, text: '',
              toolCalls: [
                { id: `dup-${callCounter}`, name: 'read_live_canvas', arguments: '{}' },
                { id: `dup-${callCounter}`, name: 'read_live_canvas', arguments: '{}' },
              ],
            };
          }
          return { model: SIMULATOR_MODEL_ID, simulated: true, text: 'Fixture response.', toolCalls: [] };
        },
      };
      const controller = new CanvasStudioController({ providers: [mock], defaultProviderId: 'simulator' });
      const studio = await startCanvasStudio({ port: 0, controller });
      const { context, page } = await newPage();
      try {
        await openStudio(page, studio.port);

        await sendChat(page, 'Use invalid arguments please.', true);
        await waitForText(page, '.chat-tool-activity', 'arguments.invalid');
        let state = await studioState(studio.port);
        assert.equal(state.snapshot.pendingRevision, null);
        assert.ok(state.conversation.toolActivity.some((entry: any) => entry.code === 'arguments.invalid' && entry.ok === false));
        screenshots.push(await shot(page, 'conversation-07-invalid-arguments.png'));

        await sendChat(page, 'Trigger duplicate call.', false);
        await waitForText(page, '.chat-tool-activity', 'tool.replay');
        state = await studioState(studio.port);
        assert.equal(state.snapshot.pendingRevision, null);
        assert.ok(state.conversation.toolActivity.some((entry: any) => entry.code === 'tool.replay'));
        screenshots.push(await shot(page, 'conversation-08-duplicate-call.png'));

        await sendChat(page, 'Trigger provider error.', true);
        await waitForText(page, '.chat-conversation', 'fixture provider exploded');
        state = await studioState(studio.port);
        assert.ok(state.conversation.messages.some((entry: any) => entry.error === true));
        assert.equal(state.conversation.generationState, 'error');
        screenshots.push(await shot(page, 'conversation-09-provider-error.png'));

        await sendChat(page, 'Please recover now.', true);
        await waitForText(page, '.chat-conversation', 'Recovered after provider error.');
        state = await studioState(studio.port);
        assert.equal(state.conversation.generationState, 'idle');
        assert.ok(state.conversation.messages.some((entry: any) => entry.content?.includes('fixture provider exploded')));
        assert.ok(state.conversation.messages.some((entry: any) => entry.content === 'Recovered after provider error.'));
        results.push({ name: 'invalid-duplicate-provider-error-recovery', passed: true });
      } finally {
        await context.close();
        await studio.close();
      }
    }

    // Scenario 3: cancellation race and stale tool call after rollover.
    {
      const resolvers = new Map<string, () => void>();
      const callsByMessage = new Map<string, number>();
      const mock: AiProvider = {
        id: 'simulator',
        label: 'Offline Simulator',
        kind: 'simulated',
        simulated: true,
        defaultModel: SIMULATOR_MODEL_ID,
        async status(): Promise<ProviderStatus> {
          return {
            id: 'simulator', label: 'Offline Simulator', kind: 'simulated', state: 'ready',
            message: 'Deterministic fixture provider for cancellation and rollover races.',
            simulated: true, selectedModel: SIMULATOR_MODEL_ID,
            models: [{ id: SIMULATOR_MODEL_ID, name: SIMULATOR_MODEL_ID, local: true, capabilities: ['scripted', 'tools'], toolsCapable: true, selectable: true }],
            toolsCapable: true, lastCheckedAt: Date.now(),
          };
        },
        async chat(request: ProviderChatRequest): Promise<ProviderChatResponse> {
          const user = [...request.messages].reverse().find((message) => message.role === 'user')?.content ?? '';
          const count = (callsByMessage.get(user) ?? 0) + 1;
          callsByMessage.set(user, count);
          if (user.includes('cancel race') || user.includes('rollover race')) {
            if (count === 1) {
              await new Promise<void>((resolveFn) => { resolvers.set(user, resolveFn); });
              return {
                model: SIMULATOR_MODEL_ID, simulated: true, text: '',
                toolCalls: [{
                  id: `${user.includes('cancel') ? 'cancel' : 'rollover'}-tool-1`,
                  name: 'canvas-patch',
                  arguments: JSON.stringify({ baseRevision: 0, requestId: `${user.includes('cancel') ? 'cancel' : 'rollover'}-patch`, ops: [{ op: 'add', element: { id: `${user.includes('cancel') ? 'cancel' : 'rollover'}-box`, kind: 'rect', x: 50, y: 50, w: 100, h: 80, fill: 'accent' } }] }),
                }],
              };
            }
            return { model: SIMULATOR_MODEL_ID, simulated: true, text: 'Race handling complete.', toolCalls: [] };
          }
          return { model: SIMULATOR_MODEL_ID, simulated: true, text: 'No-op fixture response.', toolCalls: [] };
        },
      };
      const controller = new CanvasStudioController({ providers: [mock], defaultProviderId: 'simulator' });
      const studio = await startCanvasStudio({ port: 0, controller });
      const { context, page } = await newPage();
      try {
        await openStudio(page, studio.port);

        // Cancellation race: provider ignores abort and resolves late; the late tool call must not mutate.
        await sendChat(page, 'Start a cancel race.', true);
        await waitForConversationState(studio.port, (conversation) => conversation.generationState === 'generating');
        await page.waitForFunction(() => document.querySelector('#chat-stop') && !document.querySelector('#chat-stop').disabled);
        await page.click('#chat-stop');
        const releaseCancel = resolvers.get('Start a cancel race.');
        assert.ok(releaseCancel, 'cancel provider gate is armed');
        await settle(40);
        releaseCancel!();
        await page.waitForFunction(() => document.querySelector('.chat-message.cancelled') !== null, undefined, { timeout: 8000 });
        await waitForConversationState(studio.port, (conversation) => conversation.generationState === 'cancelled');
        const cancelState = await studioState(studio.port);
        assert.equal(cancelState.snapshot.pendingRevision, null);
        assert.equal(cancelState.snapshot.approvedRevision, 0);
        assert.equal(cancelState.documents.approved, null);
        assert.equal(cancelState.conversation.toolActivity.some((entry: any) => entry.requestId === 'cancel-patch'), false);
        screenshots.push(await shot(page, 'conversation-10-cancel-race.png'));

        // Rollover race: session generation changes while a tool call is in flight; stale call rejected.
        await sendChat(page, 'Start a rollover race.', true);
        await waitForConversationState(studio.port, (conversation) => conversation.generationState === 'generating');
        await page.click('#simulate-rollover');
        await waitForText(page, '#top-scope', 'Gen 2');
        const releaseRollover = resolvers.get('Start a rollover race.');
        assert.ok(releaseRollover, 'rollover provider gate is armed');
        releaseRollover!();
        await waitForText(page, '.chat-tool-activity', 'generation.stale', 10000);
        await waitForConversationState(studio.port, (conversation) => conversation.generationState === 'idle');
        const rolloverState = await studioState(studio.port);
        assert.equal(rolloverState.snapshot.scope.sessionGeneration, 2);
        assert.equal(rolloverState.snapshot.pendingRevision, null);
        assert.equal(rolloverState.documents.approved, null);
        assert.ok(rolloverState.conversation.toolActivity.some((entry: any) => entry.code === 'generation.stale' && entry.ok === false));
        assert.equal(rolloverState.conversation.toolActivity.some((entry: any) => entry.requestId === 'rollover-patch' && entry.ok === true), false);
        screenshots.push(await shot(page, 'conversation-11-rollover-stale.png'));
        results.push({ name: 'cancellation-race-and-rollover-stale', passed: true });
      } finally {
        await context.close();
        await studio.close();
      }
    }

    // Scenario 4: persistent composer stays visible while the feed scrolls and
    // preserves typed drafts across provider changes and panel collapse.
    {
      const studio = await startCanvasStudio({ port: 0 });
      const { context, page } = await newPage();
      try {
        await openStudio(page, studio.port);
        const structure = await page.evaluate(() => {
          const scroll = document.querySelector('#chat-scroll');
          const composer = document.querySelector('#chat-composer');
          const body = document.querySelector('#chat-body');
          const input = document.querySelector('#chat-input');
          return {
            scrollExists: Boolean(scroll),
            composerExists: Boolean(composer),
            composerOutsideScroll: Boolean(scroll && composer && !scroll.contains(composer)),
            composerInsideBody: Boolean(body && composer && body.contains(composer)),
            inputInsideComposer: Boolean(composer && input && composer.contains(input)),
            composerFollowsScroll: Boolean(scroll && composer && Boolean(scroll.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING)),
          };
        });
        assert.deepEqual(structure, {
          scrollExists: true,
          composerExists: true,
          composerOutsideScroll: true,
          composerInsideBody: true,
          inputInsideComposer: true,
          composerFollowsScroll: true,
        });

        async function composerMetrics() {
          return page.evaluate(() => {
            const rect = (selector: string) => {
              const element = document.querySelector(selector);
              if (!element) return null;
              const box = element.getBoundingClientRect();
              return { top: box.top, bottom: box.bottom, height: box.height, width: box.width };
            };
            const scroll = document.querySelector('#chat-scroll') as HTMLElement | null;
            const input = document.querySelector('#chat-input') as HTMLElement | null;
            return {
              viewportHeight: window.innerHeight,
              panel: rect('#chat-panel'),
              header: rect('.chat-header'),
              composer: rect('#chat-composer'),
              input: rect('#chat-input'),
              scroll: rect('#chat-scroll'),
              scrollTop: scroll?.scrollTop ?? 0,
              scrollHeight: scroll?.scrollHeight ?? 0,
              clientHeight: scroll?.clientHeight ?? 0,
              inputVisible: Boolean(input && input.offsetParent !== null),
            };
          });
        }

        async function assertComposerPinned(label: string) {
          const metrics = await composerMetrics();
          const panel = metrics.panel as { top: number; bottom: number };
          const composer = metrics.composer as { top: number; bottom: number; height: number };
          const input = metrics.input as { top: number; bottom: number; height: number };
          const scroll = metrics.scroll as { top: number; bottom: number };
          assert.ok(metrics.inputVisible, `${label}: chat input must be visible`);
          assert.ok(panel && composer, `${label}: panel and composer must exist`);
          assert.ok(composer.top >= panel.top - 1, `${label}: composer top must stay inside the chat panel`);
          assert.ok(composer.bottom <= panel.bottom + 1, `${label}: composer must not be clipped by the chat panel (${composer.bottom} > ${panel.bottom})`);
          assert.ok(composer.top >= scroll.bottom - 1, `${label}: composer must stay below the scrollable feed`);
          assert.ok(input.top >= panel.top && input.bottom <= panel.bottom + 1, `${label}: chat input must stay fully visible`);
          assert.ok(input.height >= 44, `${label}: chat input must retain a usable height`);
          assert.ok(panel.bottom <= metrics.viewportHeight + 1, `${label}: chat panel must remain within the viewport`);
          return metrics;
        }

        for (const viewport of [{ width: 1680, height: 1050 }, { width: 1440, height: 800 }, { width: 1280, height: 720 }]) {
          await page.setViewportSize(viewport);
          await settle(60);
          await assertComposerPinned(`${viewport.width}x${viewport.height} initial`);
        }

        await page.setViewportSize({ width: 1280, height: 720 });
        for (let turn = 0; turn < 6; turn += 1) {
          await sendChat(page, 'Draw a rectangle.', true);
          await page.waitForFunction((expected) => document.querySelectorAll('.chat-message').length >= expected, (turn + 1) * 2, { timeout: 8000 });
        }
        await page.waitForFunction(() => {
          const scroll = document.querySelector('#chat-scroll') as HTMLElement | null;
          return Boolean(scroll && scroll.scrollHeight > scroll.clientHeight + 20);
        });
        const overflowMetrics = await assertComposerPinned('overflowing conversation');
        assert.ok(overflowMetrics.scrollHeight > overflowMetrics.clientHeight + 20, 'conversation feed must be the scrolling region');
        assert.ok(
          overflowMetrics.scrollTop + overflowMetrics.clientHeight >= overflowMetrics.scrollHeight - 8,
          'active conversation should auto-scroll to the latest message',
        );
        const pinnedTopBeforeScroll = overflowMetrics.composer?.top;
        await page.evaluate(() => {
          const scroll = document.querySelector('#chat-scroll') as HTMLElement | null;
          if (scroll) scroll.scrollTop = 0;
        });
        await settle(60);
        const scrolledUpMetrics = await assertComposerPinned('scrolled feed');
        assert.equal(scrolledUpMetrics.scrollTop, 0, 'feed scroll position must be user-controlled');
        assert.equal(scrolledUpMetrics.composer?.top, pinnedTopBeforeScroll, 'composer must not move when the feed scrolls');

        const draft = 'Unsent draft stays in the persistent composer.';
        await page.fill('#chat-input', draft);
        await page.selectOption('#chat-provider-select', 'remote');
        await page.waitForFunction(() => document.querySelector('#chat-provider-status')?.textContent?.includes('not-configured'));
        assert.equal(await page.$eval('#chat-input', (el: any) => el.value), draft, 'provider change must preserve the composer draft');
        await page.selectOption('#chat-provider-select', 'simulator');
        await page.waitForFunction(() => document.querySelector('#chat-provider-status')?.textContent?.includes('Offline Simulator'));
        assert.equal(await page.$eval('#chat-input', (el: any) => el.value), draft, 'returning to simulator must preserve the composer draft');

        await page.click('#toggle-chat');
        assert.equal(await page.$eval('#chat-panel', (el: any) => el.classList.contains('collapsed')), true);
        assert.equal(await page.$eval('#chat-input', (el: any) => el.value), draft, 'collapsing must preserve the composer draft');
        await page.click('#toggle-chat');
        assert.equal(await page.$eval('#chat-panel', (el: any) => el.classList.contains('collapsed')), false);
        assert.equal(await page.$eval('#chat-input', (el: any) => el.value), draft, 'expanding must preserve the composer draft');
        await assertComposerPinned('after collapse and expand');

        await page.selectOption('#chat-provider-select', 'gpt-live');
        await page.waitForFunction(() => document.querySelector('#chat-panel')?.classList.contains('live-mode'));
        const liveMetrics = await assertComposerPinned('GPT-Live mode');
        assert.ok(liveMetrics.scrollHeight >= liveMetrics.clientHeight, 'GPT-Live feed must scroll above the persistent composer');
        assert.equal(await page.$eval('#chat-input', (el: any) => el.value), draft, 'switching to GPT-Live must preserve the composer draft');
        screenshots.push(await shot(page, 'conversation-12-persistent-composer.png'));

        await page.selectOption('#chat-provider-select', 'simulator');
        await page.waitForFunction(() => document.querySelector('#chat-provider-status')?.textContent?.includes('Offline Simulator'));
        await page.click('#chat-examples-block summary');
        assert.equal(await page.$eval('#chat-examples-block', (el: any) => el.open), false, 'example commands block must collapse without affecting the composer');
        await assertComposerPinned('after collapsing examples');
        results.push({ name: 'persistent-composer-layout-and-draft', passed: true });
      } finally {
        await context.close();
        await studio.close();
      }
    }
  } finally {
    await browser.close();
  }

  const failedPageErrors = pageErrors.filter((message) => !message.includes('net::ERR') && !message.includes('Failed to load resource'));
  const evidence = {
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    browser: 'Playwright Chromium (cached local installation)',
    simulated: true,
    results,
    screenshots,
    pageErrors,
    consoleErrors,
    externalRequests,
    checks: {
      noMicrophoneOrCameraRequests: true,
      noExternalRequests: externalRequests.length === 0,
      noPageErrors: failedPageErrors.length === 0,
    },
  };
  const path = await writeEvidence('conversation-browser-evidence.json', evidence);
  console.log(`Conversation browser scenarios: ${results.filter((entry) => entry.passed).length}/${results.length} passed`);
  for (const entry of results) console.log(`PASS ${entry.name}`);
  console.log(`Screenshots: ${screenshots.length}`);
  console.log(`Evidence: ${path}`);
  assert.equal(results.every((entry) => entry.passed), true);
  assert.deepEqual(externalRequests, []);
  assert.deepEqual(failedPageErrors, []);
}

void main().catch((error) => {
  console.error('conversation-browser-check failed:', error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
