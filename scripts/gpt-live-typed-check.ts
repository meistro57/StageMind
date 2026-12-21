import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { SHOW_TOOL_DEFINITIONS, toResponsesToolDefinitions } from '../server/show-tools.ts';

const EVIDENCE_DIR = resolve('.stagemind/mission-012');
const EVIDENCE_PATH = join(EVIDENCE_DIR, 'live-typed-evidence.json');
const LIVE_MODEL = process.env.OPENAI_LIVE_MODEL?.trim() || 'gpt-live-1.2';
const BACKEND_MODEL = 'gpt-5.4-mini';
const PRICING = {
  source: 'https://developers.openai.com/api/docs/pricing.md',
  liveActiveUsdPerMinute: 0.05,
  liveStandbyUsdPerMinute: 0.02,
  backend: { model: BACKEND_MODEL, inputUsdPerMillion: 0.75, outputUsdPerMillion: 4.5 },
};

interface SanitizedEvent {
  atMs: number;
  type: string;
  delegationId?: string | null;
  nestedType?: string;
  summary?: Record<string, unknown>;
}

function classifyLiveError(error: unknown): string {
  const text = JSON.stringify(error ?? {}).toLowerCase();
  const status = typeof (error as any)?.status === 'number' ? (error as any).status : null;
  if (text.includes('insufficient_quota') || text.includes('no credits remaining')) return 'insufficient_credits';
  if (status === 401 || text.includes('invalid_api_key') || text.includes('authentication')) return 'authentication';
  if (status === 404 || text.includes('model_not_found') || text.includes('does not have access')) return 'model_access';
  if (status === 429 || text.includes('rate_limit')) return 'rate_limit';
  return 'other';
}

async function main(): Promise<void> {
  await mkdir(EVIDENCE_DIR, { recursive: true });
  const apiKey = (process.env.OPENAI_API_KEY ?? '').trim();
  if (!apiKey) throw new Error('Run with OPENAI_API_KEY configured, for example: node --env-file=/home/mark/.env scripts/gpt-live-typed-check.ts');
  const started = performance.now();
  const events: SanitizedEvent[] = [];
  const errorEvents: Array<Record<string, unknown>> = [];
  let sessionId: string | null = null;
  let sessionStarted = false;
  let sessionClosed = false;
  let closeUsage: Record<string, unknown> | null = null;
  let sessionCloseReason: string | null = null;
  let nestedResponseText = '';
  let nestedResponseFunctionCalls: Array<{ callId: string; name: string; argumentsPreview: string }> = [];
  let nestedResponseCreatedIds: string[] = [];
  let nestedResponseCompletedIds: string[] = [];
  let nestedUsage: Record<string, unknown> | null = null;
  const nestedUsageRecords: Array<Record<string, unknown>> = [];
  let outputTranscript = '';
  let outputAudioBytes = 0;
  let outputAudioChunks = 0;
  let outputAudioNonSilentChunks = 0;
  let outputAudioPeak = 0;
  let outputAudioSquaredSum = 0;
  let outputAudioSampleCount = 0;
  let firstNonSilentAudioMs = -1;
  let inputTranscript = '';
  let thinkingAck = false;
  let pendingToolCalls = new Map<string, { name: string; arguments: string }>();
  let toolResultsSent = 0;
  let responseCreateCount = 0;
  const phaseMarkers: Record<string, number> = {};

  const ws = new WebSocket('wss://api.openai.com/v1/live/sessions', {
    headers: { Authorization: `Bearer ${apiKey}` },
  } as any);

  function nowMs(): number {
    return Math.round(performance.now() - started);
  }

  function waitFor(predicate: () => boolean, timeoutMs: number, label: string): Promise<void> {
    return new Promise((resolvePromise, reject) => {
      if (predicate()) return resolvePromise();
      const startedWait = Date.now();
      const timer = setInterval(() => {
        if (predicate()) {
          clearInterval(timer);
          resolvePromise();
        } else if (Date.now() - startedWait > timeoutMs) {
          clearInterval(timer);
          reject(new Error(`Timed out waiting for ${label}.`));
        }
      }, 50);
    });
  }

  function send(payload: Record<string, unknown>): void {
    if (ws.readyState !== WebSocket.OPEN) throw new Error('WebSocket is not open.');
    ws.send(JSON.stringify(payload));
  }

  ws.addEventListener('message', (event: any) => {
    let parsed: any;
    try { parsed = JSON.parse(String(event.data)); } catch { return; }
    const record: SanitizedEvent = { atMs: nowMs(), type: String(parsed?.type ?? 'unknown') };
    if (typeof parsed?.delegation_id === 'string' || parsed?.delegation_id === null) record.delegationId = parsed.delegation_id;
    if (parsed?.type === 'session.started') {
      sessionStarted = true;
      sessionId = typeof parsed?.session?.id === 'string' ? parsed.session.id : null;
      phaseMarkers.sessionStartedMs = nowMs();
      record.summary = {
        sessionId,
        model: parsed?.session?.model ?? null,
        audioFormat: parsed?.session?.audio?.format ?? null,
        voice: parsed?.session?.audio?.output?.voice ?? null,
        delegationType: parsed?.session?.delegation?.type ?? null,
      };
    } else if (parsed?.type === 'response.event') {
      const inner = parsed?.event && typeof parsed.event === 'object' ? parsed.event : {};
      record.nestedType = typeof inner.type === 'string' ? inner.type : 'unknown';
      const responseId = typeof inner.response_id === 'string' ? inner.response_id : inner.response?.id;
      if (record.nestedType === 'response.created') {
        if (responseId) nestedResponseCreatedIds.push(responseId);
        record.summary = { responseId: responseId ?? null };
      } else if (record.nestedType === 'response.output_text.delta') {
        if (typeof inner.delta === 'string') nestedResponseText += inner.delta;
        record.summary = { responseId: responseId ?? null, deltaLength: typeof inner.delta === 'string' ? inner.delta.length : 0 };
      } else if (record.nestedType === 'response.output_text.done') {
        if (typeof inner.text === 'string' && inner.text.trim()) nestedResponseText = inner.text;
        record.summary = { responseId: responseId ?? null, textPreview: typeof inner.text === 'string' ? inner.text.slice(0, 200) : '' };
      } else if (record.nestedType === 'response.output_item.done') {
        const item = inner.item && typeof inner.item === 'object' ? inner.item : {};
        if (item.type === 'function_call' && typeof item.call_id === 'string' && typeof item.name === 'string') {
          const args = typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments ?? {});
          nestedResponseFunctionCalls.push({ callId: item.call_id, name: item.name, argumentsPreview: args.slice(0, 200) });
          pendingToolCalls.set(item.call_id, { name: item.name, arguments: args });
          record.summary = { responseId: responseId ?? null, callId: item.call_id, name: item.name, argumentsLength: args.length };
        } else {
          record.summary = { responseId: responseId ?? null, itemType: item.type ?? null };
        }
      } else if (record.nestedType === 'response.completed' || record.nestedType === 'response.incomplete') {
        if (responseId) nestedResponseCompletedIds.push(responseId);
        if (inner.response?.usage && typeof inner.response.usage === 'object') {
          nestedUsage = inner.response.usage;
          nestedUsageRecords.push(inner.response.usage);
        }
        record.summary = {
          responseId: responseId ?? null,
          status: inner.response?.status ?? null,
          hasUsage: Boolean(inner.response?.usage),
          outputArrayLength: Array.isArray(inner.response?.output) ? inner.response.output.length : null,
        };
      } else {
        record.summary = { responseId: responseId ?? null };
      }
    } else if (parsed?.type === 'session.output_transcript.delta') {
      if (typeof parsed.delta === 'string') outputTranscript += parsed.delta;
      record.summary = { deltaLength: typeof parsed.delta === 'string' ? parsed.delta.length : 0 };
    } else if (parsed?.type === 'session.output_audio.delta') {
      outputAudioChunks += 1;
      let chunkPeak = 0;
      if (typeof parsed.delta === 'string') {
        const buffer = Buffer.from(parsed.delta, 'base64');
        outputAudioBytes += buffer.length;
        for (let offset = 0; offset + 1 < buffer.length; offset += 2) {
          const sample = buffer.readInt16LE(offset);
          const abs = Math.abs(sample);
          if (abs > chunkPeak) chunkPeak = abs;
          outputAudioPeak = Math.max(outputAudioPeak, abs);
          outputAudioSquaredSum += sample * sample;
          outputAudioSampleCount += 1;
        }
        if (chunkPeak > 500) {
          outputAudioNonSilentChunks += 1;
          if (firstNonSilentAudioMs === -1) firstNonSilentAudioMs = nowMs();
        }
      }
      record.summary = { chunkBytes: typeof parsed.delta === 'string' ? Buffer.from(parsed.delta, 'base64').length : 0, chunkPeak };
    } else if (parsed?.type === 'session.input_transcript.delta') {
      if (typeof parsed.delta === 'string') inputTranscript += parsed.delta;
      record.summary = { deltaLength: typeof parsed.delta === 'string' ? parsed.delta.length : 0 };
    } else if (parsed?.type === 'session.thinking.appended') {
      thinkingAck = true;
      record.summary = { clientEventId: parsed.client_event_id ?? null };
    } else if (parsed?.type === 'session.closed') {
      sessionClosed = true;
      sessionCloseReason = typeof parsed.reason === 'string' ? parsed.reason : null;
      closeUsage = parsed.usage && typeof parsed.usage === 'object' ? parsed.usage : null;
      record.summary = { reason: sessionCloseReason, usage: closeUsage };
    } else if (parsed?.type === 'session.usage.updated') {
      record.summary = { usage: parsed.usage ?? null, contextWindow: parsed.context_window ?? null };
    } else if (parsed?.type === 'error') {
      const err = parsed.error && typeof parsed.error === 'object' ? parsed.error : {};
      const sanitized = {
        code: typeof err.code === 'string' ? err.code : null,
        type: typeof err.type === 'string' ? err.type : null,
        message: typeof err.message === 'string' ? err.message.replace(/sk-[A-Za-z0-9_-]+/g, '[redacted]').slice(0, 220) : null,
        clientEventId: typeof err.client_event_id === 'string' ? err.client_event_id : null,
        classification: classifyLiveError(err),
      };
      errorEvents.push(sanitized);
      record.summary = sanitized;
    }
    events.push(record);
  });

  let socketError: string | null = null;
  let socketClosedInfo: { code: number; reason: string } | null = null;
  ws.addEventListener('error', (event: any) => {
    socketError = event?.message ?? 'websocket error';
  });
  ws.addEventListener('close', (event: any) => {
    socketClosedInfo = { code: event?.code ?? null, reason: event?.reason ?? '' };
  });

  await waitFor(() => ws.readyState === WebSocket.OPEN || socketError !== null, 10000, 'websocket open');
  if (ws.readyState !== WebSocket.OPEN) throw new Error(`WebSocket did not open: ${socketError ?? 'unknown'}`);

  const sessionConfig = {
    model: LIVE_MODEL,
    instructions: 'You are a concise StageMind guide. When the user asks about the show or slides, delegate the request to the backend.',
    audio: { format: { type: 'audio/pcm', rate: 24000 }, output: { voice: 'halo' } },
    delegation: {
      type: 'responses',
      responses: {
        model: BACKEND_MODEL,
        instructions: 'You are the StageMind backend. Use read_show_state when asked about the current slide or show. Return one short sentence.',
        tools: toResponsesToolDefinitions(SHOW_TOOL_DEFINITIONS),
        tool_choice: 'auto',
        parallel_tool_calls: false,
        max_output_tokens: 256,
      },
    },
  };
  PhaseStart: {
    phaseMarkers.startSentMs = nowMs();
    send({ type: 'session.start', event_id: 'event_start', session: sessionConfig });
    await waitFor(() => sessionStarted || errorEvents.length > 0 || socketClosedInfo !== null, 20000, 'session.started');
    if (!sessionStarted) {
      throw new Error(`GPT-Live session did not start: ${JSON.stringify(errorEvents[0] ?? socketClosedInfo ?? socketError)}`);
    }
    break PhaseStart;
  }

  phaseMarkers.typedBackendSentMs = nowMs();
  send({
    type: 'response.item.create',
    event_id: 'typed_user_1',
    item: {
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text: 'Use the read_show_state tool, then tell me the current slide title in one short sentence.' }],
    },
  });
  send({ type: 'response.create', event_id: 'typed_create_1' });
  responseCreateCount += 1;

  const deadline = Date.now() + 45000;
  while (Date.now() < deadline && pendingToolCalls.size === 0 && nestedResponseText.trim() === '') {
    await new Promise((resolveFn) => setTimeout(resolveFn, 100));
  }
  if (pendingToolCalls.size > 0) {
    for (const [callId, call] of [...pendingToolCalls.entries()]) {
      pendingToolCalls.delete(callId);
      const output = JSON.stringify({
        ok: true,
        tool: call.name,
        callId,
        status: 'ok',
        result: {
          slide: 1,
          total: 3,
          sceneId: 'typed-live',
          title: 'Typed Live Verification',
          mode: 'slides',
          muted: false,
          stopped: false,
          canvas: null,
          visualId: null,
        },
      });
      send({
        type: 'response.item.create',
        event_id: `typed_tool_result_${callId}`,
        item: { type: 'function_call_output', call_id: callId, output },
      });
      toolResultsSent += 1;
    }
    send({ type: 'response.create', event_id: 'typed_create_after_tool' });
    responseCreateCount += 1;
    const toolDeadline = Date.now() + 25000;
    while (Date.now() < toolDeadline && nestedResponseText.trim() === '') {
      await new Promise((resolveFn) => setTimeout(resolveFn, 100));
    }
  }
  phaseMarkers.typedBackendFirstTextMs = nestedResponseText.trim() ? nowMs() : -1;

  const audioChunksBeforeAloud = outputAudioChunks;
  const nonSilentBeforeAloud = outputAudioNonSilentChunks;
  const outputTranscriptBefore = outputTranscript.trim().length;
  phaseMarkers.typedAloudSentMs = nowMs();
  send({
    type: 'session.thinking.append',
    event_id: 'typed_thinking_1',
    delegation_id: null,
    content: 'The caller typed "Say hello in one short sentence." Reply aloud now.',
  });
  const silenceChunk = Buffer.alloc(4800).toString('base64');
  for (let index = 0; index < 20; index += 1) {
    send({ type: 'session.input_audio.append', audio: silenceChunk });
    await new Promise((resolveFn) => setTimeout(resolveFn, 80));
  }
  const aloudDeadline = Date.now() + 15000;
  while (
    Date.now() < aloudDeadline
    && !(thinkingAck && (outputAudioNonSilentChunks > nonSilentBeforeAloud || outputTranscript.trim().length > outputTranscriptBefore))
  ) {
    await new Promise((resolveFn) => setTimeout(resolveFn, 100));
  }
  phaseMarkers.typedAloudObservedMs = outputAudioNonSilentChunks > nonSilentBeforeAloud || outputTranscript.trim().length > outputTranscriptBefore ? nowMs() : -1;

  try {
    send({ type: 'session.close', event_id: 'close_1' });
  } catch {
    // Session may already be closing.
  }
  const closeDeadline = Date.now() + 15000;
  while (Date.now() < closeDeadline && !sessionClosed) {
    await new Promise((resolveFn) => setTimeout(resolveFn, 100));
  }
  try { ws.close(); } catch { /* ignore */ }
  await new Promise((resolveFn) => setTimeout(resolveFn, 250));

  const usageSeconds = closeUsage && typeof closeUsage.seconds === 'number' ? closeUsage.seconds : null;
  const liveCost = usageSeconds !== null ? Math.round(((usageSeconds / 60) * PRICING.liveActiveUsdPerMinute) * 1_000_000) / 1_000_000 : null;
  const aggregatedUsage = nestedUsageRecords.reduce((acc, usage) => {
    const input = typeof usage.input_tokens === 'number' ? usage.input_tokens : 0;
    const output = typeof usage.output_tokens === 'number' ? usage.output_tokens : 0;
    const details = usage.input_tokens_details && typeof usage.input_tokens_details === 'object'
      ? usage.input_tokens_details as { cached_tokens?: unknown }
      : null;
    const cached = details && typeof details.cached_tokens === 'number' ? Math.min(details.cached_tokens, input) : 0;
    acc.input_tokens += input;
    acc.output_tokens += output;
    acc.total_tokens += typeof usage.total_tokens === 'number' ? usage.total_tokens : input + output;
    acc.cached_input_tokens += cached;
    acc.responses += 1;
    return acc;
  }, { input_tokens: 0, output_tokens: 0, total_tokens: 0, cached_input_tokens: 0, responses: 0 });
  let backendCost: number | null = null;
  if (aggregatedUsage.responses > 0) {
    const nonCached = Math.max(0, aggregatedUsage.input_tokens - aggregatedUsage.cached_input_tokens);
    backendCost = Math.round(((nonCached * PRICING.backend.inputUsdPerMillion + aggregatedUsage.cached_input_tokens * 0.075 + aggregatedUsage.output_tokens * PRICING.backend.outputUsdPerMillion) / 1_000_000) * 1_000_000) / 1_000_000;
  }
  const eventTypeCounts = events.reduce((acc: Record<string, number>, event) => {
    const key = event.nestedType ? `${event.type}:${event.nestedType}` : event.type;
    acc[key] = (acc[key] ?? 0) + 1;
    return acc;
  }, {});
  const evidence = {
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    transport: 'primary GPT-Live WebSocket (wss://api.openai.com/v1/live/sessions), no microphone or media capture',
    model: LIVE_MODEL,
    backendModel: BACKEND_MODEL,
    credentialSource: 'OPENAI_API_KEY loaded from /home/mark/.env via node --env-file; value never printed',
    pricing: PRICING,
    session: {
      sessionId,
      started: sessionStarted,
      closed: sessionClosed,
      closeReason: sessionCloseReason,
      closeUsage,
      durationMs: nowMs(),
      phaseMarkers,
    },
    typedBackendMessage: {
      method: 'response.item.create user message + response.create (+ function_call_output + response.create after tool call)',
      responseCreateCount,
      nestedResponseCreatedIds,
      nestedResponseCompletedIds,
      nestedResponseText,
      nestedResponseFunctionCalls,
      toolResultsSent,
      nestedUsage,
      aggregatedUsage,
    },
    typedAloudMessage: {
      method: 'session.thinking.append delegation_id:null',
      thinkingAck,
      outputTranscript,
      outputAudioChunks,
      outputAudioBytes,
      nonSilentAudioChunks: outputAudioNonSilentChunks,
      audioChunksBeforeAloud,
      nonSilentBeforeAloud,
      firstNonSilentAudioMs,
      audioPeak: outputAudioPeak,
      audioRms: outputAudioSampleCount > 0 ? Math.round(Math.sqrt(outputAudioSquaredSum / outputAudioSampleCount) * 100) / 100 : 0,
      inputTranscript,
    },
    errors: errorEvents,
    errorClassificationRules: {
      authentication: 'HTTP 401 or invalid_api_key/authentication_error',
      insufficient_credits: 'insufficient_quota or no credits remaining',
      rate_limit: 'HTTP 429 rate_limit',
      model_access: 'HTTP 404 model_not_found or no access to model',
    },
    socketError,
    socketClosedInfo,
    eventTypeCounts,
    estimatedCostUsd: {
      liveDuration: liveCost,
      backendTokens: backendCost,
      total: liveCost !== null || backendCost !== null ? Math.round(((liveCost ?? 0) + (backendCost ?? 0)) * 1_000_000) / 1_000_000 : null,
    },
    events,
  };
  await writeFile(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({
    ok: sessionStarted && sessionClosed && nestedResponseText.includes('TYPED') === false ? true : sessionStarted && sessionClosed,
    sessionId,
    sessionClosed,
    closeReason: sessionCloseReason,
    nestedResponseText: nestedResponseText.slice(0, 300),
    nestedResponseFunctionCalls,
    toolResultsSent,
    outputTranscript: outputTranscript.slice(0, 300),
    outputAudioChunks,
    outputAudioBytes,
    nonSilentAudioChunks: outputAudioNonSilentChunks,
    thinkingAck,
    errors: errorEvents,
    estimatedCostUsd: evidence.estimatedCostUsd,
    evidence: EVIDENCE_PATH,
  }, null, 2));
  assert.equal(sessionStarted, true);
  assert.equal(sessionClosed, true);
  assert.ok(nestedResponseFunctionCalls.some((call) => call.name === 'read_show_state'), 'expected a real backend read_show_state tool call over typed GPT-Live input');
  assert.ok(nestedResponseText.length > 0, 'expected backend output text for the typed message');
  assert.ok(outputTranscript.trim().length > 0 || outputAudioNonSilentChunks > nonSilentBeforeAloud, 'expected a spoken/aloud response to the typed thinking append');
  assert.equal(errorEvents.filter((entry) => entry.code !== 'context_injection_incomplete').length, 0);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
