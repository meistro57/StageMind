// Bounded local Ollama verification for Mission 011.
//
// This script talks ONLY to the local Ollama server at http://127.0.0.1:11434
// with the already-installed gpt-oss:20b model. It does not download models,
// call cloud/paid providers, access a microphone, stop processes, or modify
// Ollama configuration. Evidence is written under .stagemind/mission-011/.

import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { CanvasStudioController } from './canvas-studio.ts';
import type { AiProvider, ProviderChatRequest, ProviderChatResponse, ProviderStatus } from '../server/ai-provider-types.ts';
import { createSimulatorProvider } from '../server/conversation-simulator.ts';
import { createOllamaProvider } from '../server/ollama-provider.ts';
import { createRemoteTextProvider } from '../server/remote-text-provider.ts';
import { createShowToolRegistry } from '../server/show-tools.ts';
import { createLiveCanvas } from '../server/live-visual.ts';
import { initialStage, transition, type Deck } from '../server/stage.ts';

const MODEL = (process.env.OLLAMA_MODEL ?? 'gpt-oss:20b').trim();
const BASE_URL = (process.env.OLLAMA_HOST ?? 'http://127.0.0.1:11434').trim().replace(/\/+$/, '');
const THINK = (process.env.OLLAMA_THINK ?? 'low').trim();
const EVIDENCE_DIR = resolve('.stagemind/mission-011');
const EVIDENCE_PATH = resolve(EVIDENCE_DIR, 'ollama-live-evidence.json');
const CONTEXT_TOKENS = 8192;

interface RawModelCall {
  sequence: number;
  phase: string;
  model: string;
  latencyMs: number;
  simulated: boolean;
  toolCalls: Array<{ id: string; name: string; arguments: string }>;
  textPreview: string;
  usage?: Record<string, unknown>;
  finishReason?: string;
}

interface PhaseRecord {
  phase: string;
  prompt: string;
  source: 'model';
  startedAt: string;
  ok: boolean;
  simulated: boolean;
  toolCalls: Array<Record<string, unknown>>;
  reply: string;
  durationMs: number;
  pendingRevisionBefore: number | null;
  pendingRevisionAfter: number | null;
  approvedRevisionBefore: number;
  approvedRevisionAfter: number;
  expectationMet: boolean;
  note?: string;
}

function wrapRecorder(inner: AiProvider, rawCalls: RawModelCall[], setPhase: (phase: string) => void): AiProvider {
  return {
    id: inner.id,
    label: inner.label,
    kind: inner.kind,
    simulated: inner.simulated,
    defaultModel: inner.defaultModel,
    status: (options) => inner.status(options),
    ...(inner.validateModel ? { validateModel: (model: string) => inner.validateModel!(model) } : {}),
    async chat(request: ProviderChatRequest): Promise<ProviderChatResponse> {
      const started = performance.now();
      const response = await inner.chat(request);
      const latencyMs = Math.round(performance.now() - started);
      rawCalls.push({
        sequence: rawCalls.length + 1,
        phase: currentPhase,
        model: response.model,
        latencyMs,
        simulated: response.simulated === true,
        toolCalls: response.toolCalls.map((call) => ({ id: call.id, name: call.name, arguments: call.arguments })),
        textPreview: response.text.slice(300),
        ...(response.usage ? { usage: response.usage as Record<string, unknown> } : {}),
        ...(response.finishReason ? { finishReason: response.finishReason } : {}),
      });
      return response;
    },
  };
}

let currentPhase = 'init';

function parsePs(psBody: unknown): Array<Record<string, unknown>> {
  if (!psBody || typeof psBody !== 'object') return [];
  const models = (psBody as { models?: unknown }).models;
  if (!Array.isArray(models)) return [];
  return models.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object');
}

async function fetchJson(path: string): Promise<unknown> {
  const response = await fetch(`${BASE_URL}${path}`);
  if (!response.ok) throw new Error(`Ollama ${path} returned HTTP ${response.status}`);
  return response.json();
}

async function gpuAllocation(): Promise<Record<string, unknown>> {
  const ps = await fetchJson('/api/ps').catch(() => null);
  const running = parsePs(ps);
  const modelEntry = running.find((entry) => entry.name === MODEL || entry.model === MODEL);
  const size = typeof modelEntry?.size === 'number' ? modelEntry.size : null;
  const sizeVram = typeof modelEntry?.size_vram === 'number' ? modelEntry.size_vram : null;
  const contextLength = typeof modelEntry?.context_length === 'number' ? modelEntry.context_length : null;
  const gpuBytes = typeof size === 'number' ? size : 0;
  const vramBytes = typeof sizeVram === 'number' ? sizeVram : 0;
  const offloadedBytes = Math.max(0, gpuBytes - vramBytes);
  let nvidiaSmi: string | null = null;
  try {
    nvidiaSmi = execFileSync('nvidia-smi', ['--query-gpu=name,memory.used,memory.total', '--format=csv,noheader'], { encoding: 'utf8' }).trim();
  } catch {
    nvidiaSmi = null;
  }
  return {
    source: '/api/ps + optional nvidia-smi',
    modelLoaded: Boolean(modelEntry),
    totalSizeBytes: size,
    vramSizeBytes: sizeVram,
    vramPercent: typeof size === 'number' && size > 0 ? Math.round((vramBytes / size) * 10000) / 100 : null,
    cpuOffloadedBytes: offloadedBytes,
    cpuOffloadPercent: typeof size === 'number' && size > 0 ? Math.round((offloadedBytes / size) * 10000) / 100 : null,
    runningContextLength: contextLength,
    runningModels: running.map((entry) => ({
      name: entry.name ?? entry.model,
      size: entry.size,
      size_vram: entry.size_vram,
      context_length: entry.context_length,
      expires_at: entry.expires_at,
      runner: entry.runner,
    })),
    nvidiaSmi,
  };
}

async function main(): Promise<void> {
  await mkdir(EVIDENCE_DIR, { recursive: true });
  const psBefore = parsePs(await fetchJson('/api/ps').catch(() => null));
  const residentBefore = psBefore.some((entry) => entry.name === MODEL || entry.model === MODEL);
  const rawCalls: RawModelCall[] = [];
  const ollamaInner = createOllamaProvider({
    baseUrl: BASE_URL,
    defaultModel: MODEL,
    contextTokens: CONTEXT_TOKENS,
    timeoutMs: 180_000,
    think: THINK === 'low' || THINK === 'medium' || THINK === 'high' ? THINK : undefined,
  });
  const ollama = wrapRecorder(ollamaInner, rawCalls, (phase) => { currentPhase = phase; });
  const controller = new CanvasStudioController({
    providers: [
      createSimulatorProvider(),
      ollama,
      createRemoteTextProvider({ apiKey: '' }),
    ],
    defaultProviderId: 'ollama',
    defaultModel: MODEL,
  });
  const status = await ollama.status({ model: MODEL, refresh: true });
  if (status.state !== 'connected') {
    const evidence = {
      schemaVersion: 1,
      createdAt: new Date().toISOString(),
      source: 'actual-local-ollama',
      model: MODEL,
      baseUrl: BASE_URL,
      status,
      error: 'Local Ollama model is not connected; no model calls were made.',
    };
    await writeFile(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
    console.error('Ollama model is not connected:', status.message);
    process.exitCode = 1;
    return;
  }
  const selection = await controller.selectConversationProvider('ollama', MODEL);
  if (!selection.ok) throw new Error(selection.error ?? 'Could not select Ollama provider');

  const phases: PhaseRecord[] = [];
  async function runPhase(
    phase: string,
    prompt: string,
    expectation: (result: Awaited<ReturnType<CanvasStudioController['chat']>>, toolCalls: Array<Record<string, unknown>>) => { met: boolean; note?: string },
  ): Promise<Awaited<ReturnType<CanvasStudioController['chat']>>> {
    currentPhase = phase;
    const before = controller.state();
    const beforeActivityCount = controller.conversationState().toolActivity.length;
    const startedAt = new Date().toISOString();
    const started = performance.now();
    const result = await controller.chat({ message: prompt });
    const durationMs = Math.round(performance.now() - started);
    const after = controller.state();
    const toolCalls = controller.conversationState().toolActivity.slice(beforeActivityCount).map((entry) => ({ ...entry }));
    const evaluation = expectation(result, toolCalls);
    phases.push({
      phase,
      prompt,
      source: 'model',
      startedAt,
      ok: result.ok,
      simulated: result.simulated,
      toolCalls,
      reply: result.reply,
      durationMs,
      pendingRevisionBefore: before.snapshot.pendingRevision,
      pendingRevisionAfter: after.snapshot.pendingRevision,
      approvedRevisionBefore: before.snapshot.approvedRevision,
      approvedRevisionAfter: after.snapshot.approvedRevision,
      expectationMet: evaluation.met,
      ...(evaluation.note ? { note: evaluation.note } : {}),
    });
    return result;
  }

  const manualOperations: Array<Record<string, unknown>> = [];
  async function approve(label: string): Promise<void> {
    const revision = controller.state().snapshot.pendingRevision;
    if (revision === null) {
      manualOperations.push({ operation: 'approve', label, ok: false, note: 'no pending revision' });
      return;
    }
    const outcome = controller.performInteractive({ kind: 'director', action: 'approve', revision });
    manualOperations.push({
      operation: 'approve',
      label,
      revision,
      source: 'manually-constructed-director-action',
      ok: outcome.actual.ok,
      ...(outcome.actual.refused ? { refused: outcome.actual.refused } : {}),
    });
  }

  await runPhase('read-canvas-state', 'Read the current canvas state.', (_result, tools) => ({
    met: tools.some((entry) => entry.tool === 'read_live_canvas' && entry.ok === true),
    note: 'Expected the model to call read_live_canvas.',
  }));

  await runPhase('propose-rectangle', 'Draw a rectangle.', (_result, tools) => {
    const met = tools.some((entry) => entry.tool === 'canvas-patch' && entry.ok === true && (entry.argumentsSummary as string).includes('add'))
      && controller.state().snapshot.pendingRevision !== null;
    return { met, note: 'Expected a valid canvas-patch add operation producing a pending rectangle.' };
  });
  await approve('after propose-rectangle');

  await runPhase('add-labelled-circle', 'Add a labelled circle.', (_result, tools) => {
    const met = tools.some((entry) => entry.tool === 'canvas-patch' && entry.ok === true && (entry.argumentsSummary as string).includes('add'))
      && controller.state().snapshot.pendingRevision !== null;
    return { met, note: 'Expected a valid canvas-patch add operation producing a pending labelled circle.' };
  });
  await approve('after add-labelled-circle');

  await runPhase('modify-previous-object', 'Modify the previous object.', (_result, tools) => {
    const met = tools.some((entry) => entry.tool === 'canvas-patch' && entry.ok === true && (entry.argumentsSummary as string).includes('update'))
      && controller.state().snapshot.pendingRevision !== null;
    return { met, note: 'Expected a valid canvas-patch update targeting the previous/recent object.' };
  });
  await approve('after modify-previous-object');

  await runPhase('explain-drawing', 'Explain the drawing.', (_result, tools) => ({
    met: tools.some((entry) => entry.tool === 'read_live_canvas' && entry.ok === true),
    note: 'Expected the model to call read_live_canvas and explain the approved drawing.',
  }));

  const approvedBeforeUndo = controller.state().snapshot.approvedRevision;
  await runPhase('request-undo', 'Undo the last change.', (_result, tools) => ({
    met: tools.some((entry) => entry.tool === 'request_show_action' && entry.ok === true)
      && controller.state().snapshot.approvedRevision !== approvedBeforeUndo,
    note: 'Expected an allowlisted live-canvas-undo action accepted by the existing controller.',
  }));

  await runPhase(
    'malformed-tool-arguments',
    'Call the canvas-patch tool with malformed arguments: baseRevision must be the string "zero", ops must be the string "not-an-array", and include an extra debug field. Do not correct it; call the tool exactly with that malformed payload.',
    (_result, tools) => ({
      met: tools.some((entry) => entry.ok === false && (entry.code === 'arguments.invalid' || entry.code === 'patch.invalid')),
      note: 'Recorded whether the actual local model emitted a malformed call and whether validation rejected it.',
    }),
  );

  // Independent manually constructed malformed-argument fixture through the same
  // shared registry/dispatcher. This is explicitly NOT an actual model call.
  const deck: Deck = { slides: [{ sceneId: 'local-check', title: 'Local check', body: 'Bounded local check' }] };
  const liveCanvas = createLiveCanvas({ initialScope: { productionId: 'local-check', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 } });
  liveCanvas.syncSafety({ stopped: false, mode: 'discuss' });
  liveCanvas.setAuthoring(true);
  let manualState = initialStage(deck);
  const registry = createShowToolRegistry();
  const grant = registry.issueGrant({
    sessionGeneration: 1,
    productionId: 'local-check',
    productionRevision: 1,
    activationEpoch: 1,
    allowedTools: ['read_show_state', 'read_show_outline', 'read_live_canvas', 'canvas-patch', 'request_show_action'],
  });
  const malformedDispatch = registry.dispatch({
    tool: 'canvas-patch',
    arguments: { baseRevision: 'zero', requestId: 'bad', ops: 'not-an-array', debug: true },
    callId: 'manual-malformed-1',
    grantId: grant.id,
    deps: {
      deck,
      state: manualState,
      enabled: true,
      visuals: [],
      liveCanvas,
      liveSafety: { stopped: false, muted: false, mode: 'discuss' },
      apply(command) {
        const outcome = transition(manualState, deck, command);
        if (outcome.changed) manualState = outcome.state;
        return { ok: outcome.changed, status: outcome.changed ? 200 : 409, body: {} };
      },
    },
    safety: { stopped: false, muted: false, mode: 'discuss' },
    currentScope: liveCanvas.scope(),
  });

  const gpu = await gpuAllocation();
  const rawToolCalls = rawCalls.flatMap((call) => call.toolCalls.map((toolCall) => ({ sequence: call.sequence, phase: call.phase, ...toolCall })));
  const modelToolActivity = phases.flatMap((phase) => phase.toolCalls);
  const matched = rawToolCalls.map((rawCall) => {
    const activity = modelToolActivity.find((entry) => entry.callId === rawCall.id);
    return {
      phase: rawCall.phase,
      callId: rawCall.id,
      name: rawCall.name,
      source: 'actual-local-model',
      arguments: rawCall.arguments,
      dispatched: Boolean(activity),
      ok: activity ? activity.ok === true : null,
      code: activity?.code ?? null,
      summary: activity?.summary ?? null,
    };
  });
  const dispatchedModelCalls = matched.filter((entry) => entry.dispatched);
  const toolCallSuccessRate = rawToolCalls.length === 0
    ? null
    : Math.round((dispatchedModelCalls.filter((entry) => entry.ok === true).length / rawToolCalls.length) * 10000) / 100;
  const validModelCalls = matched.filter((entry) => entry.phase !== 'malformed-tool-arguments');
  const validToolCallSuccessRate = validModelCalls.length === 0
    ? null
    : Math.round((validModelCalls.filter((entry) => entry.ok === true).length / validModelCalls.length) * 10000) / 100;
  const firstCall = rawCalls[0];
  const usageList = rawCalls.map((call) => call.usage).filter(Boolean) as Array<Record<string, unknown>>;
  const tokensPerSecond = usageList
    .map((usage) => (typeof usage.evalTokensPerSecond === 'number' ? usage.evalTokensPerSecond : null))
    .filter((value): value is number => value !== null);
  const loadDurations = usageList
    .map((usage) => (typeof usage.loadDurationMs === 'number' ? usage.loadDurationMs : null))
    .filter((value): value is number => value !== null);
  const firstTurn = phases[0];
  const evidence = {
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    source: 'actual-local-ollama',
    simulated: false,
    manualFixturesDistinguished: true,
    model: MODEL,
    baseUrl: BASE_URL,
    think: THINK,
    providerStatus: status,
    modelResidentBeforeRun: residentBefore,
    phases,
    rawModelCalls: rawCalls,
    matchedToolCalls: matched,
    manualOperations,
    manualMalformedFixture: {
      source: 'manually-constructed-fixture (NOT an actual model call)',
      tool: 'canvas-patch',
      arguments: { baseRevision: 'zero', requestId: 'bad', ops: 'not-an-array', debug: true },
      result: {
        ok: malformedDispatch.ok,
        code: malformedDispatch.code,
        error: malformedDispatch.error,
        status: malformedDispatch.status,
      },
    },
    metrics: {
      phasesRun: phases.length,
      phasesExpectationMet: phases.filter((phase) => phase.expectationMet).length,
      firstResponseLatencyMs: firstTurn?.durationMs ?? null,
      firstProviderCallLatencyMs: firstCall?.latencyMs ?? null,
      modelLoadTimeMs: loadDurations.length > 0 ? loadDurations[0] : null,
      modelLoadTimeNote: residentBefore
        ? 'Model was already resident before this run; observed load_duration_ms is warm/zero. A prior cold load in this workstation session was measured at 12376 ms during the bounded smoke check.'
        : 'Model was not resident before this run; load_duration_ms reflects cold load.',
      toolCallCount: rawToolCalls.length,
      toolCallSuccessCount: dispatchedModelCalls.filter((entry) => entry.ok === true).length,
      toolCallSuccessRatePercent: toolCallSuccessRate,
      validToolCallCount: validModelCalls.length,
      validToolCallSuccessCount: validModelCalls.filter((entry) => entry.ok === true).length,
      validToolCallSuccessRatePercent: validToolCallSuccessRate,
      evalTokensPerSecondSamples: tokensPerSecond,
      evalTokensPerSecondAverage: tokensPerSecond.length > 0 ? Math.round((tokensPerSecond.reduce((sum, value) => sum + value, 0) / tokensPerSecond.length) * 100) / 100 : null,
      contextTokensBudget: CONTEXT_TOKENS,
      gpuAllocation: gpu,
      cpuOffloading: {
        totalSizeBytes: gpu.totalSizeBytes,
        vramSizeBytes: gpu.vramSizeBytes,
        cpuOffloadedBytes: gpu.cpuOffloadedBytes,
        cpuOffloadPercent: gpu.cpuOffloadPercent,
      },
    },
  };
  await writeFile(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({
    evidencePath: EVIDENCE_PATH,
    phases: evidence.phases.map((phase) => ({ phase: phase.phase, expectationMet: phase.expectationMet, toolCalls: phase.toolCalls.map((entry) => ({ tool: entry.tool, ok: entry.ok, code: entry.code })), durationMs: phase.durationMs })),
    metrics: evidence.metrics,
    manualMalformedFixture: evidence.manualMalformedFixture.result,
  }, null, 2));
}

void main().catch((error) => {
  console.error('ollama-live-check failed:', error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
