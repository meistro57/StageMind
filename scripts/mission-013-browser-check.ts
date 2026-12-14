// Mission 013 Canvas Studio browser verification.
//
// Runs against a loopback-only Canvas Studio server with an injected local
// WebSocket transport fixture (no network, no credentials, no microphone).
// Verifies the GPT-Live panel, Connected/typed message/tool activity/audio
// playback/termination, Director-authorized working-draft controls and pending
// undo in the shipped Studio UI.

import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { CanvasStudioController, startCanvasStudio } from './canvas-studio.ts';
import type { LiveSocketLike } from '../server/gpt-live-session.ts';

const EVIDENCE_DIR = resolve('.stagemind/mission-013');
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

function audioBase64(amplitude = 1100, samples = 240): string {
  const buffer = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) buffer.writeInt16LE(amplitude, index * 2);
  return buffer.toString('base64');
}

class StudioLiveFixtureSocket implements LiveSocketLike {
  readyState = 0;
  listeners = new Map<string, Array<(event: any) => void>>();
  sent: Array<Record<string, unknown>> = [];
  closed = false;
  lastUser = '';
  awaitingContinuation = false;
  sequence = 0;
  constructor() {
    setTimeout(() => {
      this.readyState = 1;
      this.emit('open', {});
    }, 5);
  }
  addEventListener(type: string, listener: (event: any) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  private emit(type: string, event: any): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
  private message(payload: unknown): void {
    if (this.readyState !== 1) return;
    this.emit('message', { data: JSON.stringify(payload) });
  }
  private event(inner: Record<string, unknown>, responseId: string): void {
    this.message({
      type: 'response.event',
      event_id: `fixture_${++this.sequence}`,
      delegation_id: 'fixture_delegation',
      event: { response_id: responseId, ...inner },
    });
  }
  private usage(input: number, output: number, cached = 0): Record<string, unknown> {
    return { input_tokens: input, output_tokens: output, total_tokens: input + output, input_tokens_details: { cached_tokens: cached } };
  }
  private emitFinalText(text: string): void {
    const responseId = `fixture_resp_${++this.sequence}`;
    setTimeout(() => {
      this.event({ type: 'response.created', response: { id: responseId, output: [] } }, responseId);
      this.event({ type: 'response.output_text.done', text }, responseId);
      this.event({ type: 'response.completed', response: { id: responseId, status: 'completed', output: [], usage: this.usage(60, 12, 10) } }, responseId);
    }, 5);
  }
  private emitFunctionCall(name: string, args: unknown): void {
    const responseId = `fixture_resp_${++this.sequence}`;
    const callId = `fixture_call_${this.sequence}`;
    this.awaitingContinuation = true;
    setTimeout(() => {
      this.event({ type: 'response.created', response: { id: responseId, output: [] } }, responseId);
      this.event({
        type: 'response.output_item.done',
        item: { type: 'function_call', id: `fc_${callId}`, call_id: callId, name, arguments: JSON.stringify(args) },
      }, responseId);
      this.event({ type: 'response.completed', response: { id: responseId, status: 'completed', output: [], usage: this.usage(90, 16, 20) } }, responseId);
    }, 5);
  }
  send(data: string): void {
    const payload = JSON.parse(data) as Record<string, unknown>;
    this.sent.push(payload);
    const type = payload.type;
    if (type === 'session.start') {
      setTimeout(() => {
        this.message({
          type: 'session.started',
          session: {
            id: 'fixture_live_session',
            model: 'gpt-live-1.1',
            audio: { format: { type: 'audio/pcm', rate: 24000 }, output: { voice: 'halo' } },
            delegation: { type: 'responses' },
          },
        });
      }, 5);
      return;
    }
    if (type === 'response.item.create') {
      const item = payload.item as any;
      if (item?.type === 'message' && item.role === 'user') {
        this.lastUser = String(item.content?.[0]?.text ?? '');
      }
      return;
    }
    if (type === 'response.create') {
      if (this.awaitingContinuation) {
        this.awaitingContinuation = false;
        this.emitFinalText(/explain/i.test(this.lastUser) ? 'The pending drawing contains one labelled rectangle.' : 'Drew a pending rectangle for the feedback loop.');
      } else if (/draw/i.test(this.lastUser)) {
        this.emitFunctionCall('canvas-patch', {
          baseRevision: 0,
          requestId: 'browser-live-patch',
          ops: [{ op: 'add', element: { id: 'browser-live-box', kind: 'rect', x: 80, y: 90, w: 220, h: 120, fill: 'accent' } }],
        });
      } else {
        this.emitFinalText('The canvas request was handled.');
      }
      return;
    }
    if (type === 'session.thinking.append') {
      setTimeout(() => {
        this.message({ type: 'session.thinking.appended', client_event_id: payload.event_id });
        this.message({ type: 'session.output_transcript.delta', delta: 'The pending drawing contains one labelled rectangle.' });
        this.message({ type: 'session.output_audio.delta', delta: audioBase64() });
      }, 5);
      return;
    }
    if (type === 'session.close') {
      setTimeout(() => {
        this.message({ type: 'session.closed', reason: 'close_requested', usage: { seconds: 1.4 } });
        this.readyState = 3;
        this.closed = true;
      }, 5);
    }
  }
  close(): void {
    this.readyState = 3;
    this.closed = true;
  }
}

const settle = (ms = 30) => new Promise((resolveFn) => setTimeout(resolveFn, ms));

async function shot(page: any, name: string): Promise<string> {
  await mkdir(SHOT_DIR, { recursive: true });
  const path = join(SHOT_DIR, name);
  await page.screenshot({ path, fullPage: true });
  return path;
}

async function waitForState(port: number, predicate: (state: any) => boolean, timeoutMs = 5000): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await fetch(`http://127.0.0.1:${port}/api/studio/state`);
    assert.equal(response.status, 200);
    const state = await response.json();
    if (predicate(state)) return state;
    await settle(20);
  }
  throw new Error('Timed out waiting for Studio state predicate.');
}

async function main(): Promise<void> {
  const chromium = await loadChromium();
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const externalRequests: string[] = [];
  const mediaRequests: string[] = [];
  const screenshots: string[] = [];
  const results: Array<{ name: string; passed: boolean; details?: string }> = [];
  try {
    const controller = new CanvasStudioController({
      gptLive: {
        apiKey: 'sk-browser-fixture-not-a-real-key',
        createSocket: () => new StudioLiveFixtureSocket(),
        silentFrameCount: 0,
        speakQuietMs: 10,
        connectTimeoutMs: 1000,
        messageTimeoutMs: 1000,
        audioTimeoutMs: 500,
        terminateTimeoutMs: 1000,
      },
    });
    const loaded = controller.loadCustom({
      schemaVersion: 1,
      id: 'mission-013-browser',
      title: 'Mission 013 browser isolated rehearsal',
      description: 'Isolated browser fixture production for Canvas Studio GPT-Live UI verification.',
      initial: {
        mode: 'explore',
        authoring: true,
        aiEnabled: true,
        productionId: 'rehearsal-browser-m013',
        productionRevision: 1,
        activationEpoch: 1,
        sessionGeneration: 1,
      },
      steps: [{ kind: 'director', action: 'intent', value: 'Mission 013 browser check', expect: { ok: true } }],
    });
    assert.equal(loaded.ok, true);
    const studio = await startCanvasStudio({ port: 0, controller });
    const base = `http://127.0.0.1:${studio.port}`;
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
    await page.addInitScript(() => {
      window.__micRequested = false;
      window.__cameraRequested = false;
      window.__audioPlayed = 0;
      try {
        Object.defineProperty(navigator, 'mediaDevices', {
          configurable: true,
          value: {
            getUserMedia: async () => {
              window.__micRequested = true;
              throw new Error('microphone permission must not be requested');
            },
            getDisplayMedia: async () => {
              window.__cameraRequested = true;
              throw new Error('camera permission must not be requested');
            },
          },
        });
      } catch {
        // static assertions also check the served script.
      }
      class FakeAudioContext {
        createBuffer(channels: number, length: number, sampleRate: number) {
          const data = new Float32Array(length);
          return { numberOfChannels: channels, length, sampleRate, duration: length / sampleRate, getChannelData: () => data };
        }
        createBufferSource() {
          return {
            buffer: null as unknown,
            connect() {},
            start() { window.__audioPlayed += 1; },
          };
        }
        get destination() { return {}; }
      }
      window.AudioContext = FakeAudioContext as unknown as typeof AudioContext;
    });
    try {
      await page.setViewportSize({ width: 1680, height: 1080 });
      await page.goto(`${base}/studio`, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => Boolean(document.querySelector('#chat-provider-status')?.textContent?.includes('Offline Simulator')));
      const providerOptions = await page.$$eval('#chat-provider-select option', (nodes: any[]) => nodes.map((node) => node.textContent));
      assert.ok(providerOptions.includes('GPT-Live (typed WebSocket)'));
      results.push({ name: 'gpt-live provider option listed', passed: true });

      await page.selectOption('#chat-provider-select', 'gpt-live');
      await page.waitForFunction(() => !document.querySelector('#live-panel')?.hidden && !document.querySelector('#live-connect')?.disabled);
      screenshots.push(await shot(page, 'mission-013-01-gpt-live-ready.png'));

      await page.click('#live-connect');
      await page.waitForFunction(() => document.querySelector('#live-status-badge')?.textContent === 'CONNECTED');
      const connectedState = await waitForState(studio.port, (state) => state.live?.status === 'connected');
      assert.equal(connectedState.snapshot.scope.productionId, 'rehearsal-browser-m013');
      assert.equal(connectedState.live.sessionId, 'fixture_live_session');
      screenshots.push(await shot(page, 'mission-013-02-gpt-live-connected.png'));
      results.push({ name: 'GPT-Live connect and session status', passed: true });

      await page.check('#draft-inspection-toggle');
      await page.waitForFunction(() => document.querySelector('#approval-state')?.textContent?.includes('true'));
      const authorizedState = await waitForState(studio.port, (state) => state.snapshot.workingDraftInspection === true);
      assert.equal(authorizedState.snapshot.workingDraftInspection, true);
      results.push({ name: 'Director-authorized working-draft inspection toggle', passed: true });

      await page.fill('#chat-input', 'Draw a feedback loop.');
      await page.press('#chat-input', 'Enter');
      await page.waitForFunction(() => document.querySelector('#live-transcript')?.textContent?.includes('Drew a pending rectangle'));
      const pendingState = await waitForState(studio.port, (state) => state.snapshot.pendingRevision === 1);
      assert.equal(pendingState.snapshot.approvedRevision, 0);
      assert.equal(pendingState.documents.approved, null, 'pending draft stays out of approved audience document');
      assert.equal(pendingState.live.toolActivity.some((entry: any) => entry.tool === 'canvas-patch' && entry.ok), true);
      const toolText = await page.textContent('#live-tool-activity');
      assert.match(toolText ?? '', /canvas-patch/);
      screenshots.push(await shot(page, 'mission-013-03-live-pending-draft.png'));
      results.push({ name: 'typed message, genuine registry dispatch, live tool activity and pending draft', passed: true });

      await page.check('#live-speak-toggle');
      await page.fill('#chat-input', 'Explain the pending drawing.');
      await page.press('#chat-input', 'Enter');
      await page.waitForFunction(() => document.querySelector('#live-transcript')?.textContent?.includes('labelled rectangle'));
      await page.waitForFunction(() => (window as any).__audioPlayed >= 1);
      const audioState = await waitForState(studio.port, (state) => (state.live?.audio?.lastNonSilentChunks ?? 0) >= 1);
      assert.ok(audioState.live.audio.lastBytes > 0);
      assert.match(await page.textContent('#live-message') ?? '', /audio playing/);
      screenshots.push(await shot(page, 'mission-013-04-live-audio-response.png'));
      results.push({ name: 'optional audio response playback without microphone', passed: true });

      await page.click('#live-terminate');
      await page.waitForFunction(() => {
        const badge = document.querySelector('#live-status-badge');
        const message = document.querySelector('#live-message');
        return badge?.textContent === 'DISCONNECTED' && message?.textContent?.includes('ended cleanly');
      });
      const terminatedState = await waitForState(studio.port, (state) => state.live?.sessionClosed === true);
      assert.equal(terminatedState.live.closeReason, 'close_requested');
      assert.ok(terminatedState.live.terminatedAt);
      screenshots.push(await shot(page, 'mission-013-05-live-terminated.png'));
      results.push({ name: 'explicit clean GPT-Live session termination', passed: true });

      await page.click('#undo-pending');
      const undoneState = await waitForState(studio.port, (state) => state.snapshot.pendingRevision === null);
      assert.equal(undoneState.snapshot.approvedRevision, 0);
      assert.equal(undoneState.documents.pending, null);
      screenshots.push(await shot(page, 'mission-013-06-pending-undo.png'));
      results.push({ name: 'pending revision undo without publishing', passed: true });

      assert.equal((await page.evaluate(() => (window as any).__micRequested)), false, 'no microphone permission requested');
      assert.equal((await page.evaluate(() => (window as any).__cameraRequested)), false, 'no camera permission requested');
      assert.equal(externalRequests.length, 0, `unexpected external requests: ${externalRequests.join(', ')}`);
      assert.equal(pageErrors.length, 0, `page errors: ${pageErrors.join('; ')}`);
      assert.equal(consoleErrors.length, 0, `console errors: ${consoleErrors.join('; ')}`);
    } finally {
      await context.close();
      await studio.close();
    }
  } finally {
    await browser.close();
    await mkdir(EVIDENCE_DIR, { recursive: true });
    await writeFile(join(EVIDENCE_DIR, 'browser-evidence.json'), `${JSON.stringify({
      schemaVersion: 1,
      createdAt: new Date().toISOString(),
      transport: 'loopback Canvas Studio UI with injected local WebSocket fixture; no external network, credentials or microphone',
      results,
      screenshots,
      pageErrors,
      consoleErrors,
      externalRequests,
      mediaRequests,
    }, null, 2)}\n`, 'utf8');
  }
  console.log(JSON.stringify({ ok: true, results, screenshots, pageErrors, consoleErrors, externalRequests }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
