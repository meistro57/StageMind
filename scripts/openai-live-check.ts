import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { CanvasStudioController, startCanvasStudio } from './canvas-studio.ts';
import { createSimulatorProvider } from '../server/conversation-simulator.ts';
import { createRemoteTextProvider } from '../server/remote-text-provider.ts';

const EVIDENCE_DIR = resolve('.stagemind/mission-012');
const SHOT_DIR = join(EVIDENCE_DIR, 'screenshots');
const MEMORY_DIR = join(EVIDENCE_DIR, 'openai-live-memory');
const PLAYWRIGHT_CANDIDATES = [process.env.PLAYWRIGHT_MODULE, 'playwright'].filter(Boolean) as string[];
const MODEL = 'gpt-5.4-mini';
const PROMPTS = [
  'Draw a diagram explaining how an idea becomes reality through action and feedback.',
  'Add an observer evaluating the outcome.',
  'Connect the observer back to the original idea.',
  'Highlight the feedback loop.',
  'Inspect the drawing for readability problems.',
  'Suggest and preview corrections.',
  'Explain what the finished illustration means.',
];
const PRICING = {
  source: 'https://developers.openai.com/api/docs/pricing.md',
  model: MODEL,
  standardUsdPerMillion: { input: 0.75, cachedInput: 0.075, output: 4.5 },
  note: 'Standard short-context pricing for gpt-5.4-mini; estimated cost uses cached input rate only when the response reports cached input tokens, otherwise standard input rate.',
};
const settle = (ms = 50) => new Promise((resolveFn) => setTimeout(resolveFn, ms));

interface ApiCallRecord {
  sequence: number;
  endpoint: string;
  startedAt: string;
  status: number | null;
  latencyMs: number;
  request: Record<string, unknown>;
  response: Record<string, unknown>;
  usage?: Record<string, unknown>;
  estimatedCostUsd?: number;
  errorClassification?: string | null;
}

function classifyError(status: number | null, code: string | null, message: string): string {
  const text = message.toLowerCase();
  if (code === 'insufficient_quota' || code === 'billing_hard_limit_reached' || text.includes('no credits remaining')) return 'insufficient_credits';
  if (status === 401 || code === 'invalid_api_key' || code === 'authentication_error') return 'authentication';
  if (status === 404 || code === 'model_not_found' || text.includes('does not have access to model')) return 'model_access';
  if (status === 429 || code === 'rate_limit_exceeded' || code === 'rate_limit_error') return 'rate_limit';
  if (typeof status === 'number' && status >= 500) return 'provider_server';
  return 'other';
}

function costForUsage(usage: Record<string, unknown> | undefined): number | undefined {
  if (!usage) return undefined;
  const input = typeof usage.input_tokens === 'number' ? usage.input_tokens : undefined;
  const output = typeof usage.output_tokens === 'number' ? usage.output_tokens : undefined;
  if (input === undefined || output === undefined) return undefined;
  const details = usage.input_tokens_details && typeof usage.input_tokens_details === 'object'
    ? usage.input_tokens_details as { cached_tokens?: unknown }
    : null;
  const cached = details && typeof details.cached_tokens === 'number' ? Math.min(details.cached_tokens, input) : 0;
  const nonCached = Math.max(0, input - cached);
  const cost = (nonCached * PRICING.standardUsdPerMillion.input
    + cached * PRICING.standardUsdPerMillion.cachedInput
    + output * PRICING.standardUsdPerMillion.output) / 1_000_000;
  return Math.round(cost * 1_000_000) / 1_000_000;
}

async function loadChromium(): Promise<any> {
  const { pathToFileURL } = await import('node:url');
  for (const raw of PLAYWRIGHT_CANDIDATES) {
    const specifier = raw.startsWith('/') ? pathToFileURL(raw).href : raw;
    try {
      const mod = await import(specifier);
      if (mod.chromium) return mod.chromium;
    } catch {
      // Try next candidate.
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

function sketchElements(document: any): any[] {
  const component = document?.components?.find((entry: any) => entry.kind === 'sketch');
  return component?.elements ?? [];
}

function elementSummary(document: any): Record<string, unknown> {
  const elements = sketchElements(document);
  return {
    present: Boolean(document),
    elementCount: elements.length,
    kinds: elements.reduce((acc: Record<string, number>, element: any) => {
      acc[element.kind] = (acc[element.kind] ?? 0) + 1;
      return acc;
    }, {}),
    labels: elements.filter((element: any) => element.kind === 'text').map((element: any) => element.text).slice(0, 30),
    ids: elements.map((element: any) => element.id).slice(0, 60),
  };
}

function sumUsage(calls: ApiCallRecord[]): Record<string, number> {
  const totals = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, totalTokens: 0, estimatedCostUsd: 0, apiCalls: calls.length };
  for (const call of calls) {
    const usage = call.usage ?? {};
    totals.inputTokens += typeof usage.input_tokens === 'number' ? usage.input_tokens : 0;
    totals.outputTokens += typeof usage.output_tokens === 'number' ? usage.output_tokens : 0;
    totals.totalTokens += typeof usage.total_tokens === 'number' ? usage.total_tokens : 0;
    const details = usage.input_tokens_details && typeof usage.input_tokens_details === 'object'
      ? usage.input_tokens_details as { cached_tokens?: unknown }
      : null;
    totals.cachedInputTokens += details && typeof details.cached_tokens === 'number' ? details.cached_tokens : 0;
    totals.estimatedCostUsd += call.estimatedCostUsd ?? 0;
  }
  totals.estimatedCostUsd = Math.round(totals.estimatedCostUsd * 1_000_000) / 1_000_000;
  return totals;
}

async function main(): Promise<void> {
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await rm(MEMORY_DIR, { recursive: true, force: true });
  if (!process.env.OPENAI_API_KEY && !process.env.TEXT_PROVIDER_API_KEY) {
    throw new Error('Run with a configured server-side OpenAI credential, for example: node --env-file=/home/mark/.env scripts/openai-live-check.ts');
  }
  const chromium = await loadChromium();
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const apiCalls: ApiCallRecord[] = [];
  const realFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : String(input?.url ?? input);
    if (!url.startsWith('https://api.openai.com/v1/responses')) return realFetch(input, init);
    const started = performance.now();
    const startedAt = new Date().toISOString();
    let requestBody: any = null;
    try { requestBody = init?.body ? JSON.parse(String(init.body)) : null; } catch { requestBody = null; }
    let response: Response;
    try {
      response = await realFetch(input, init);
    } catch (error) {
      const entry: ApiCallRecord = {
        sequence: apiCalls.length + 1,
        endpoint: '/v1/responses',
        startedAt,
        status: null,
        latencyMs: Math.round(performance.now() - started),
        request: {
          model: requestBody?.model ?? null,
          store: requestBody?.store ?? null,
          maxOutputTokens: requestBody?.max_output_tokens ?? null,
          parallelToolCalls: requestBody?.parallel_tool_calls ?? null,
          toolCount: Array.isArray(requestBody?.tools) ? requestBody.tools.length : 0,
          inputCount: Array.isArray(requestBody?.input) ? requestBody.input.length : 0,
        },
        response: {},
        errorClassification: classifyError(null, null, error instanceof Error ? error.message : String(error)),
      };
      apiCalls.push(entry);
      throw error;
    }
    const latencyMs = Math.round(performance.now() - started);
    const clone = response.clone();
    let body: any = null;
    try { body = await clone.json(); } catch { body = null; }
    const requestTools = Array.isArray(requestBody?.tools) ? requestBody.tools : [];
    const inputItems = Array.isArray(requestBody?.input) ? requestBody.input : [];
    const outputItems = Array.isArray(body?.output) ? body.output.slice(0, 40) : [];
    const functionCalls = outputItems.filter((item: any) => item?.type === 'function_call').map((item: any) => ({
      callId: item.call_id,
      name: item.name,
      arguments: typeof item.arguments === 'string' ? item.arguments.slice(0, 2000) : JSON.stringify(item.arguments ?? null),
    }));
    const outputText = typeof body?.output_text === 'string'
      ? body.output_text
      : outputItems
          .filter((item: any) => item?.type === 'message')
          .flatMap((item: any) => Array.isArray(item.content) ? item.content : [])
          .filter((content: any) => content?.type === 'output_text' && typeof content.text === 'string')
          .map((content: any) => content.text)
          .join('\n');
    const errorMessage = typeof body?.error?.message === 'string'
      ? body.error.message.replace(/sk-[A-Za-z0-9_-]+/g, '[redacted]').slice(0, 220)
      : '';
    const errorCode = typeof body?.error?.code === 'string' ? body.error.code : null;
    const usage = body?.usage && typeof body.usage === 'object' ? body.usage as Record<string, unknown> : undefined;
    const estimatedCostUsd = costForUsage(usage);
    const entry: ApiCallRecord = {
      sequence: apiCalls.length + 1,
      endpoint: '/v1/responses',
      startedAt,
      status: response.status,
      latencyMs,
      request: {
        model: requestBody?.model ?? null,
        store: requestBody?.store ?? null,
        instructionsLength: typeof requestBody?.instructions === 'string' ? requestBody.instructions.length : 0,
        maxOutputTokens: requestBody?.max_output_tokens ?? null,
        parallelToolCalls: requestBody?.parallel_tool_calls ?? null,
        toolNames: requestTools.map((tool: any) => tool?.name ?? tool?.type ?? '?').slice(0, 20),
        inputCount: inputItems.length,
        inputTypes: inputItems.map((item: any) => item?.type ?? item?.role ?? '?').slice(0, 24),
        functionCallOutputCount: inputItems.filter((item: any) => item?.type === 'function_call_output').length,
        lastUserExcerpt: [...inputItems].reverse().find((item: any) => item?.role === 'user' && typeof item.content === 'string')?.content?.slice(0, 240) ?? null,
      },
      response: {
        id: body?.id ?? null,
        model: body?.model ?? null,
        status: body?.status ?? null,
        finishReason: body?.incomplete_details ? 'incomplete' : response.ok ? 'stop' : 'error',
        outputText: outputText.slice(0, 2000),
        functionCalls,
        reasoningItemCount: outputItems.filter((item: any) => item?.type === 'reasoning').length,
      },
      ...(usage ? { usage } : {}),
      ...(estimatedCostUsd !== undefined ? { estimatedCostUsd } : {}),
      errorClassification: response.ok ? null : classifyError(response.status, errorCode, errorMessage),
      ...(response.ok ? {} : { errorMessage }),
    };
    apiCalls.push(entry);
    return response;
  }) as typeof fetch;

  const provider = createRemoteTextProvider({ model: MODEL });
  const minimalProvider = createRemoteTextProvider({ model: MODEL });
  const minimalStarted = performance.now();
  const minimalStatus = await minimalProvider.status({ model: MODEL });
  const minimal = await minimalProvider.chat({
    model: MODEL,
    system: 'Reply with exactly OK.',
    messages: [{ role: 'user', content: 'ping' }],
    tools: [],
    maxOutputTokens: 16,
    contextTokens: 8192,
    timeoutMs: 30000,
  });
  const minimalInference = {
    credentialSource: 'OPENAI_API_KEY loaded from /home/mark/.env via node --env-file; shell env unset; value never printed',
    providerState: minimalStatus.state,
    configured: minimalStatus.metadata?.configured === true,
    modelRequested: MODEL,
    modelReturned: minimal.model,
    text: minimal.text,
    usage: minimal.usage,
    latencyMs: minimal.latencyMs ?? Math.round(performance.now() - minimalStarted),
    finishReason: minimal.finishReason,
    apiCallSequences: apiCalls.map((call) => call.sequence),
  };

  const controller = new CanvasStudioController({
    providers: [createSimulatorProvider(), provider],
    defaultProviderId: 'remote',
    defaultModel: MODEL,
    visualMemory: { enabled: true, dir: MEMORY_DIR },
  });
  const studio = await startCanvasStudio({ port: 0, controller });
  const browserContext = await browser.newContext();
  const page = await browserContext.newPage();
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

  const state = async () => (await (await fetch(`http://127.0.0.1:${studio.port}/api/studio/state`)).json()) as any;
  const conversation = async () => ((await (await fetch(`http://127.0.0.1:${studio.port}/api/studio/conversation`)).json()) as any).conversation;
  const memory = async () => ((await (await fetch(`http://127.0.0.1:${studio.port}/api/studio/memory`)).json()) as any).memory;

  async function waitFor(predicate: () => Promise<boolean>, timeoutMs = 15000, label = 'condition'): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await predicate()) return;
      await settle(60);
    }
    throw new Error(`Timed out waiting for ${label}.`);
  }

  try {
    await page.setViewportSize({ width: 1680, height: 1050 });
    await page.goto(`http://127.0.0.1:${studio.port}/studio`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => {
      const status = document.querySelector('#chat-provider-status');
      return Boolean(status && status.textContent && status.textContent.includes('gpt-5.4-mini'));
    });
    await waitFor(async () => (await conversation()).providerId === 'remote', 10000, 'remote provider selection');

    const turns: Array<Record<string, unknown>> = [];
    let memoryDrawing: any = null;
    let memoryFirstRecord: any = null;
    let memoryVersion1RecordId: string | null = null;

    async function sendPrompt(prompt: string, index: number, approveAfter: boolean): Promise<{ reply: string; stateAfter: any; conversationAfter: any; newActivity: any[]; calls: ApiCallRecord[]; durationMs: number }> {
      const beforeConversation = await conversation();
      const beforeActivityCount = beforeConversation.toolActivity.length;
      const beforeCalls = apiCalls.length;
      const beforeState = await state();
      const startedAt = new Date().toISOString();
      const started = performance.now();
      await page.fill('#chat-input', prompt);
      await page.press('#chat-input', 'Enter');
      let afterConversation: any = null;
      await waitFor(async () => {
        const current = await conversation();
        if (current.messages.length >= beforeConversation.messages.length + 2 && current.generationState !== 'generating') {
          afterConversation = current;
          return true;
        }
        return false;
      }, 120000, `prompt ${index} reply`);
      const durationMs = Math.round(performance.now() - started);
      const afterState = await state();
      const newActivity = (afterConversation?.toolActivity ?? []).slice(beforeActivityCount);
      const calls = apiCalls.slice(beforeCalls);
      const reply = afterConversation?.messages?.at(-1)?.content ?? '';
      screenshots.push(await shot(page, `openai-live-${String(index).padStart(2, '0')}-turn.png`));
      let approval: Record<string, unknown> | null = null;
      if (approveAfter && afterState.snapshot.pendingRevision !== null) {
        const revision = afterState.snapshot.pendingRevision;
        const approvedBefore = afterState.snapshot.approvedRevision;
        await page.click('#approve-pending');
        await waitFor(async () => {
          const current = await state();
          return current.snapshot.approvedRevision > approvedBefore && current.snapshot.pendingRevision === null;
        }, 10000, `approval after prompt ${index}`);
        const approvedState = await state();
        approval = {
          revision,
          approvedRevision: approvedState.snapshot.approvedRevision,
          pendingRevision: approvedState.snapshot.pendingRevision,
          approvedElements: elementSummary(approvedState.documents.approved),
        };
        screenshots.push(await shot(page, `openai-live-${String(index).padStart(2, '0')}-approved.png`));
      }
      const finalState = await state();
      turns.push({
        index,
        prompt,
        startedAt,
        durationMs,
        reply,
        apiCallSequences: calls.map((call) => call.sequence),
        apiLatencyMs: calls.map((call) => call.latencyMs),
        toolActivity: newActivity.map((entry: any) => ({
          tool: entry.tool,
          ok: entry.ok,
          status: entry.status,
          code: entry.code,
          callId: entry.callId,
          requestId: entry.requestId,
          baseRevision: entry.baseRevision,
          approvedRevision: entry.approvedRevision,
          pendingRevision: entry.pendingRevision,
          approvalRequired: entry.approvalRequired,
          summary: entry.summary,
          argumentsSummary: entry.argumentsSummary,
        })),
        before: {
          approvedRevision: beforeState.snapshot.approvedRevision,
          pendingRevision: beforeState.snapshot.pendingRevision,
          approved: elementSummary(beforeState.documents.approved),
          pending: elementSummary(beforeState.documents.pending),
        },
        afterResponse: {
          approvedRevision: afterState.snapshot.approvedRevision,
          pendingRevision: afterState.snapshot.pendingRevision,
          approved: elementSummary(afterState.documents.approved),
          pending: elementSummary(afterState.documents.pending),
        },
        approval,
        final: {
          approvedRevision: finalState.snapshot.approvedRevision,
          pendingRevision: finalState.snapshot.pendingRevision,
          approved: elementSummary(finalState.documents.approved),
        },
      });
      console.error(JSON.stringify({
        turn: index,
        durationMs,
        replyPreview: reply.slice(0, 180),
        functionCallDebug: calls.map((call) => ({
          status: call.status,
          model: call.response.model,
          outputTextLength: String(call.response.outputText ?? '').length,
          functionCalls: (call.response.functionCalls as any[]).map((fc) => ({ name: fc.name, arguments: String(fc.arguments).slice(0, 500) })),
        })),
        toolActivity: newActivity.map((entry: any) => ({ tool: entry.tool, ok: entry.ok, code: entry.code, summary: entry.summary })),
        apiCallCount: calls.length,
        approvedRevision: finalState.snapshot.approvedRevision,
        pendingRevision: finalState.snapshot.pendingRevision,
        approval,
      }));
      return { reply, stateAfter: finalState, conversationAfter: afterConversation, newActivity, calls, durationMs };
    }

    const turn1 = await sendPrompt(PROMPTS[0], 1, true);
    assert.ok(turn1.newActivity.some((entry: any) => entry.tool === 'canvas-patch' && entry.ok === true));
    assert.ok(turn1.calls.some((call) => (call.response.functionCalls as any[]).some((fc) => fc.name === 'canvas-patch')));

    assert.equal(controller.state().documents.approved !== null, true);
    await page.fill('#memory-title', 'Idea to reality feedback loop');
    await page.fill('#memory-tags', 'idea, action, feedback');
    await page.click('#memory-save');
    await waitFor(async () => (await memory()).drawings.length === 1, 10000, 'first visual memory save');
    const memoryAfterFirst = await memory();
    memoryDrawing = memoryAfterFirst.drawings[0];
    memoryFirstRecord = memoryDrawing.latest;
    memoryVersion1RecordId = memoryDrawing.latest.recordId;
    screenshots.push(await shot(page, 'openai-live-01-memory-saved.png'));

    const turn2 = await sendPrompt(PROMPTS[1], 2, true);
    const turn3 = await sendPrompt(PROMPTS[2], 3, true);
    const turn4 = await sendPrompt(PROMPTS[3], 4, true);

    await page.click('#memory-save');
    await waitFor(async () => {
      const current = await memory();
      return current.drawings[0]?.versionCount >= 2;
    }, 10000, 'second visual memory version');
    screenshots.push(await shot(page, 'openai-live-04-memory-saved-v2.png'));

    await page.evaluate((drawingId) => {
      const card = document.querySelector(`.memory-card[data-drawing-id="${drawingId}"]`);
      const button = card ? Array.from(card.querySelectorAll('button')).find((node) => node.textContent === 'Compare') : null;
      if (button) button.click();
    }, memoryDrawing.drawingId);
    await page.waitForFunction(() => (document.querySelector('#memory-message')?.textContent ?? '').includes('Compare'));
    const compareMessage = await page.$eval('#memory-message', (el: any) => el.textContent ?? '');
    screenshots.push(await shot(page, 'openai-live-04-memory-compare.png'));

    if (memoryVersion1RecordId) {
      await page.evaluate((recordId) => {
        const button = document.querySelector(`button[data-memory-record="${recordId}"]`);
        if (button) button.click();
      }, memoryVersion1RecordId);
      await waitFor(async () => (await state()).snapshot.pendingRevision !== null, 10000, 'visual memory restore into pending');
      const restored = await state();
      assert.ok(restored.documents.pending);
      assert.ok(restored.snapshot.approvedRevision >= 1);
      screenshots.push(await shot(page, 'openai-live-04-memory-restored-pending.png'));
      await page.click('#reject-pending');
      await waitFor(async () => (await state()).snapshot.pendingRevision === null, 10000, 'reject restored pending preview');
    }

    const turn5 = await sendPrompt(PROMPTS[4], 5, true);
    assert.ok(turn5.newActivity.some((entry: any) => entry.tool === 'read_live_canvas' && entry.ok === true));
    const turn6 = await sendPrompt(PROMPTS[5], 6, true);
    const turn7 = await sendPrompt(PROMPTS[6], 7, false);

    await page.click('#memory-save');
    await waitFor(async () => (await memory()).drawings.length === 1, 10000, 'final visual memory save status');
    const memoryAfterSecond = await memory();
    const memoryDrawingAfter = memoryAfterSecond.drawings.find((entry: any) => entry.drawingId === memoryDrawing.drawingId);
    assert.ok(memoryDrawingAfter && memoryDrawingAfter.versionCount >= 2);
    screenshots.push(await shot(page, 'openai-live-07-memory-final.png'));

    const finalState = await state();
    const finalConversation = await conversation();
    const finalMemory = await memory();
    const totals = sumUsage(apiCalls);
    const responseModels = [...new Set(apiCalls.map((call) => call.response.model).filter(Boolean))];
    const errorClassifications = apiCalls.map((call) => call.errorClassification).filter(Boolean);

    assert.ok(turns.length === 7);
    assert.ok(turns[0]!.apiCallSequences && (turns[0]!.apiCallSequences as number[]).length > 0);
    assert.ok(turns.every((turn) => typeof turn.reply === 'string' && (turn.reply as string).length > 0));
    const approvedFinal = elementSummary(finalState.documents.approved);
    assert.ok((approvedFinal.elementCount as number) >= 5, 'finished drawing has multiple elements');
    assert.ok(finalMemory.drawings.length === 1 && finalMemory.drawings[0].versionCount >= 2);
    assert.equal(pageErrors.length, 0);
    assert.equal(consoleErrors.length, 0);
    assert.equal(externalRequests.length, 0);

    const evidence = {
      schemaVersion: 1,
      createdAt: new Date().toISOString(),
      credentialSource: minimalInference.credentialSource,
      modelRequested: MODEL,
      responseModels,
      pricing: PRICING,
      errorClassificationRules: {
        authentication: 'HTTP 401 or invalid_api_key/authentication_error',
        insufficient_credits: 'insufficient_quota/billing_hard_limit_reached or no credits remaining',
        rate_limit: 'HTTP 429 rate_limit_exceeded/rate_limit_error',
        model_access: 'HTTP 404 model_not_found or no access to model',
      },
      errorClassificationsObserved: errorClassifications,
      minimalInference,
      prompts: PROMPTS,
      turns,
      visualMemory: {
        drawingId: memoryDrawing?.drawingId,
        title: memoryDrawingAfter?.title,
        tags: memoryDrawingAfter?.tags,
        versions: memoryDrawingAfter?.versions,
        latestSemanticDescription: memoryDrawingAfter?.latest?.semanticDescription,
        version1ElementCount: memoryFirstRecord?.elementCount,
        latestElementCount: memoryDrawingAfter?.latest?.elementCount,
        compareMessage,
        restoreCreatedPendingOnly: true,
      },
      final: {
        approvedRevision: finalState.snapshot.approvedRevision,
        pendingRevision: finalState.snapshot.pendingRevision,
        approved: approvedFinal,
        conversationMessages: finalConversation.messages.length,
        memoryDrawingCount: finalMemory.drawings.length,
      },
      apiCalls,
      totals,
      screenshots,
      pageErrors,
      consoleErrors,
      externalRequests,
    };
    await writeFile(join(EVIDENCE_DIR, 'openai-live-evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify({
      ok: true,
      model: MODEL,
      responseModels,
      totals,
      prompts: turns.map((turn) => ({ index: turn.index, durationMs: turn.durationMs, toolCalls: (turn.toolActivity as any[]).map((entry) => `${entry.tool}:${entry.ok}`), reply: (turn.reply as string).slice(0, 140), approval: turn.approval ? (turn.approval as any).approvedRevision : null })),
      visualMemory: evidence.visualMemory,
      screenshots,
      evidence: join(EVIDENCE_DIR, 'openai-live-evidence.json'),
    }, null, 2));
  } finally {
    await browserContext.close().catch(() => undefined);
    await studio.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
