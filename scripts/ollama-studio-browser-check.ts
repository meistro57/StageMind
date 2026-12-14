import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { CanvasStudioController, startCanvasStudio } from './canvas-studio.ts';
import { createSimulatorProvider } from '../server/conversation-simulator.ts';
import { createOllamaProvider } from '../server/ollama-provider.ts';
import { createRemoteTextProvider } from '../server/remote-text-provider.ts';

const EVIDENCE_DIR = resolve('.stagemind/mission-012');
const SHOT_DIR = join(EVIDENCE_DIR, 'screenshots');
const PLAYWRIGHT_CANDIDATES = [process.env.PLAYWRIGHT_MODULE, 'playwright'].filter(Boolean) as string[];
const MODEL = 'gpt-oss:20b';
const PROMPT = 'Draw a diagram illustrating how a mind observes its own thoughts. Include perception, interpretation, observation, evaluation and conscious action. Connect them with directional arrows showing a continuous feedback loop. Use distinct colours and readable labels.';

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

const settle = (ms = 50) => new Promise((resolveFn) => setTimeout(resolveFn, ms));

interface RawCallRecord {
  sequence: number;
  status: number;
  requestOptions: unknown;
  requestThink: unknown;
  done_reason: string | null;
  eval_count: number | null;
  prompt_eval_count: number | null;
  contentLength: number;
  thinkingPresent: boolean;
  thinkingLength: number;
  toolCallCount: number;
  toolNames: string[];
  errorKind: string | null;
}

function instrumentedFetcher(raw: RawCallRecord[], options: { stripThink?: boolean } = {}): typeof fetch {
  return async (input: any, init?: any) => {
    const url = String(input);
    let requestBody: any = null;
    let sentInit = init;
    if (url.endsWith('/api/chat') && init?.body) {
      requestBody = JSON.parse(String(init.body));
      if (options.stripThink) {
        delete requestBody.think;
        sentInit = { ...init, body: JSON.stringify(requestBody) };
      }
    }
    const response = await fetch(input, sentInit);
    if (url.endsWith('/api/chat')) {
      const clone = response.clone();
      let body: any = {};
      try { body = await clone.json(); } catch {}
      const msg = body?.message && typeof body.message === 'object' ? body.message : {};
      raw.push({
        sequence: raw.length + 1,
        status: response.status,
        requestOptions: requestBody?.options ?? null,
        requestThink: requestBody?.think ?? null,
        done_reason: typeof body.done_reason === 'string' ? body.done_reason : null,
        eval_count: typeof body.eval_count === 'number' ? body.eval_count : null,
        prompt_eval_count: typeof body.prompt_eval_count === 'number' ? body.prompt_eval_count : null,
        contentLength: typeof msg.content === 'string' ? msg.content.length : 0,
        thinkingPresent: typeof msg.thinking === 'string' && msg.thinking.length > 0,
        thinkingLength: typeof msg.thinking === 'string' ? msg.thinking.length : 0,
        toolCallCount: Array.isArray(msg.tool_calls) ? msg.tool_calls.length : 0,
        toolNames: Array.isArray(msg.tool_calls) ? msg.tool_calls.map((call: any) => call?.function?.name ?? '?') : [],
        errorKind: typeof body?.error === 'string' && /error parsing tool call/i.test(body.error) ? 'tool_call_parse' : (typeof body?.error === 'string' ? 'provider_error' : null),
      });
    }
    return response;
  };
}

async function openStudio(page: any, port: number): Promise<void> {
  await page.setViewportSize({ width: 1680, height: 1050 });
  await page.goto(`http://127.0.0.1:${port}/studio`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => {
    const status = document.querySelector('#chat-provider-status');
    return Boolean(status && status.textContent && status.textContent.includes('gpt-oss:20b'));
  });
}

async function waitForConversationIdle(page: any, port: number, beforeMessageCount: number, timeoutMs = 150000): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await fetch(`http://127.0.0.1:${port}/api/studio/conversation`);
    const data = await response.json();
    const conversation = data.conversation;
    if (conversation && conversation.generationState !== 'generating' && conversation.messages.length >= beforeMessageCount + 2) return conversation;
    await settle(100);
  }
  throw new Error('Timed out waiting for the Studio conversation turn to finish.');
}

function sketchElements(document: any): any[] {
  const component = document?.components?.find((entry: any) => entry.kind === 'sketch');
  return component?.elements ?? [];
}

async function main(): Promise<void> {
  await mkdir(EVIDENCE_DIR, { recursive: true });
  const chromium = await loadChromium();
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const screenshots: string[] = [];
  const pageErrors: string[] = [];

  async function newPage(): Promise<{ context: any; page: any }> {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.on('pageerror', (error: Error) => pageErrors.push(error.message));
    return { context, page };
  }

  const evidence: Record<string, unknown> = { model: MODEL, prompt: PROMPT, screenshots, pageErrors };
  try {
    {
      const raw: RawCallRecord[] = [];
      const thinkingModelProvider = createOllamaProvider({
        baseUrl: 'http://127.0.0.1:11434',
        defaultModel: MODEL,
        contextTokens: 8192,
        timeoutMs: 180000,
        maxMalformedToolCallRetries: 0,
        fetch: instrumentedFetcher(raw, { stripThink: true }),
      });
      const controller = new CanvasStudioController({
        providers: [createSimulatorProvider(), thinkingModelProvider, createRemoteTextProvider({ apiKey: '' })],
        defaultProviderId: 'ollama',
        defaultModel: MODEL,
        maxOutputTokens: 1024,
        contextTokens: 8192,
      });
      const studio = await startCanvasStudio({ port: 0, controller });
      const { context, page } = await newPage();
      try {
        await openStudio(page, studio.port);
        const beforeConversation = await (await fetch(`http://127.0.0.1:${studio.port}/api/studio/conversation`)).json();
        const beforeMessageCount = beforeConversation.conversation?.messages?.length ?? 0;
        const started = Date.now();
        await page.fill('#chat-input', PROMPT);
        await page.press('#chat-input', 'Enter');
        const conversation = await waitForConversationIdle(page, studio.port, beforeMessageCount);
        const durationMs = Date.now() - started;
        const state = await (await fetch(`http://127.0.0.1:${studio.port}/api/studio/state`)).json();
        assert.equal(raw.length, 1);
        assert.equal(raw[0]!.requestThink, null, 'baseline reproduces the old unspecified thinking request');
        assert.deepEqual(raw[0]!.requestOptions, { num_ctx: 8192, num_predict: 1024 });
        assert.equal(state.snapshot.pendingRevision, null);
        assert.equal(conversation.toolActivity.length, 0);
        const assistant = conversation.messages.find((entry: any) => entry.role === 'assistant');
        assert.equal(assistant.content.includes('The provider returned no text response.'), false);
        if (raw[0]!.status === 200) {
          assert.equal(raw[0]!.done_reason, 'length');
          assert.equal(raw[0]!.eval_count, 1024);
          assert.equal(raw[0]!.contentLength, 0);
          assert.equal(raw[0]!.toolCallCount, 0);
          assert.equal(raw[0]!.thinkingPresent, true);
          assert.match(assistant.content, /done_reason=length/);
          assert.match(assistant.content, /eval_count=1024\/1024/);
          assert.match(assistant.content, /OLLAMA_THINK=low/);
        } else {
          assert.equal(raw[0]!.status, 500);
          assert.equal(raw[0]!.errorKind, 'tool_call_parse');
          assert.match(assistant.content, /malformed tool-call JSON/);
        }
        screenshots.push(await shot(page, 'ollama-defect-01-baseline-empty-diagnostic.png'));
        evidence.baselineDefaults = {
          durationMs,
          httpStatus: raw[0]!.status,
          errorKind: raw[0]!.errorKind,
          requestThink: raw[0]!.requestThink ?? '(omitted)',
          effectiveOptions: raw[0]!.requestOptions,
          diagnostics: {
            done_reason: raw[0]!.done_reason,
            eval_count: raw[0]!.eval_count,
            prompt_eval_count: raw[0]!.prompt_eval_count,
            visibleContentLength: raw[0]!.contentLength,
            toolCallCount: raw[0]!.toolCallCount,
            thinkingPresent: raw[0]!.thinkingPresent,
            thinkingLength: raw[0]!.thinkingLength,
          },
          reply: assistant.content,
          toolActivityCount: conversation.toolActivity.length,
          pendingRevision: state.snapshot.pendingRevision,
        };
      } finally {
        await context.close();
        await studio.close();
      }
    }

    {
      const raw: RawCallRecord[] = [];
      const fixedProvider = createOllamaProvider({
        baseUrl: 'http://127.0.0.1:11434',
        defaultModel: MODEL,
        contextTokens: 8192,
        timeoutMs: 180000,
        fetch: instrumentedFetcher(raw),
      });
      const controller = new CanvasStudioController({
        providers: [createSimulatorProvider(), fixedProvider, createRemoteTextProvider({ apiKey: '' })],
        defaultProviderId: 'ollama',
        defaultModel: MODEL,
      });
      const studio = await startCanvasStudio({ port: 0, controller });
      const { context, page } = await newPage();
      try {
        await openStudio(page, studio.port);
        const beforeConversation = await (await fetch(`http://127.0.0.1:${studio.port}/api/studio/conversation`)).json();
        const beforeMessageCount = beforeConversation.conversation?.messages?.length ?? 0;
        const started = Date.now();
        await page.fill('#chat-input', PROMPT);
        await page.press('#chat-input', 'Enter');
        const conversation = await waitForConversationIdle(page, studio.port, beforeMessageCount);
        const durationMs = Date.now() - started;
        const state = await (await fetch(`http://127.0.0.1:${studio.port}/api/studio/state`)).json();
        assert.equal(raw[0]!.requestThink, 'low', 'thinking-capable local models default to bounded low effort');
        assert.equal(raw[0]!.requestOptions && (raw[0]!.requestOptions as any).num_predict, 4096);
        assert.equal(raw[0]!.requestOptions && (raw[0]!.requestOptions as any).num_ctx, 8192);
        assert.equal(state.snapshot.pendingRevision, 1, 'the exact prompt produced a pending drawing');
        const toolActivity = conversation.toolActivity.map((entry: any) => ({
          tool: entry.tool,
          ok: entry.ok,
          code: entry.code,
          summary: entry.summary,
          argumentsSummary: entry.argumentsSummary,
        }));
        assert.ok(toolActivity.some((entry: any) => entry.tool === 'canvas-patch' && entry.ok === true));
        const pendingElements = sketchElements(state.documents.pending);
        const labels = pendingElements.filter((element: any) => element.kind === 'text').map((element: any) => String(element.text ?? ''));
        const labelText = labels.join(' | ').toLowerCase();
        const requiredConcepts: Array<[string, RegExp]> = [
          ['perception', /perce/],
          ['interpretation', /interpret/],
          ['observation', /observ/],
          ['evaluation', /evaluat/],
          ['conscious action', /conscious|action/],
        ];
        for (const [name, pattern] of requiredConcepts) {
          assert.ok(pattern.test(labelText), `missing label concept ${name}; labels were ${JSON.stringify(labels)}`);
        }
        const connectors = pendingElements.filter((element: any) => element.kind === 'line' || element.kind === 'path' || element.kind === 'polyline');
        assert.ok(connectors.length >= 4, 'the model generated directional connector elements');
        screenshots.push(await shot(page, 'ollama-defect-02-fixed-pending.png'));
        await page.click('#approve-pending');
        await page.waitForFunction(() => (document.querySelector('#top-approval')?.textContent ?? '').includes('Approved r1'));
        const approvedState = await (await fetch(`http://127.0.0.1:${studio.port}/api/studio/state`)).json();
        assert.equal(approvedState.snapshot.approvedRevision, 1);
        assert.equal(approvedState.snapshot.pendingRevision, null);
        const approvedElements = sketchElements(approvedState.documents.approved);
        assert.ok(approvedElements.length >= 10);
        screenshots.push(await shot(page, 'ollama-defect-03-fixed-approved.png'));
        const modelCalls = raw.map((call) => ({
          sequence: call.sequence,
          status: call.status,
          requestThink: call.requestThink,
          requestOptions: call.requestOptions,
          done_reason: call.done_reason,
          eval_count: call.eval_count,
          prompt_eval_count: call.prompt_eval_count,
          visibleContentLength: call.contentLength,
          thinkingPresent: call.thinkingPresent,
          thinkingLength: call.thinkingLength,
          toolCallCount: call.toolCallCount,
          toolNames: call.toolNames,
        }));
        evidence.fixedDefaults = {
          durationMs,
          providerCalls: raw.length,
          defaults: {
            think: raw[0]!.requestThink,
            contextTokens: (raw[0]!.requestOptions as any)?.num_ctx ?? null,
            maxOutputTokens: (raw[0]!.requestOptions as any)?.num_predict ?? null,
          },
          modelCalls,
          toolActivity,
          pendingRevision: state.snapshot.pendingRevision,
          approvedRevision: approvedState.snapshot.approvedRevision,
          approvedElementCount: approvedElements.length,
          approvedLabels: approvedElements.filter((element: any) => element.kind === 'text').map((element: any) => element.text),
          connectorCount: connectors.length,
          reply: conversation.messages.find((entry: any) => entry.role === 'assistant')?.content ?? '',
        };
      } finally {
        await context.close();
        await studio.close();
      }
    }

    evidence.screenshots = screenshots;
    evidence.pageErrors = pageErrors;
    await writeFile(join(EVIDENCE_DIR, 'ollama-defect-evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify({ ok: true, screenshots, baseline: evidence.baselineDefaults, fixed: evidence.fixedDefaults }, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
