import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isLoopback } from '../server/auth.ts';
import type { VisualDocument } from '../server/visual.ts';
import type { AiProvider, ProviderStatus } from '../server/ai-provider-types.ts';
import {
  GPT_LIVE_MODELS,
  isSpeechEagerness,
  isSupportedGptLiveModel,
  type SpeechEagerness,
} from '../server/protocol.ts';
import {
  createGptLiveSession,
  DEFAULT_GPT_LIVE_BACKEND_MODEL,
  DEFAULT_GPT_LIVE_MODEL,
  GPT_LIVE_PRICING,
  type GptLiveAudioResult,
  type GptLiveSession,
  type GptLiveState,
  type GptLiveToolActivity,
  type GptLiveUsage,
  type LiveSocketLike,
} from '../server/gpt-live-session.ts';
import {
  createAiConversation,
  type AiConversation,
  type ConversationChatResult,
  type ConversationSnapshot,
  type ConversationState,
  type LocalConversationCommandInput,
  type LocalConversationCommandOutcome,
} from '../server/ai-conversation.ts';
import {
  createVisualMemoryServiceFromEnv,
  extractRememberTitle,
  extractRestoreQuery,
  extractSaveTitle,
  isVisualMemoryRestoreCommand,
  type VisualMemoryConversationReference,
  type VisualMemoryCorrectionEntry,
  type VisualMemoryDeleteResult,
  type VisualMemoryListResult,
  type VisualMemoryRestoreResult,
  type VisualMemorySaveResult,
  type VisualMemoryService,
} from '../server/visual-memory.ts';
import {
  createShowToolRegistry,
  type ShowToolDispatchInput,
  type ShowToolRegistry,
  type ShowToolResult,
} from '../server/show-tools.ts';
import {
  actionLabel,
  builtInScenarios,
  CanvasPlaygroundSession,
  validatePatchInput,
  validateScenario,
  type ActionOutcome,
  type ActualResult,
  type NamedFinding,
  type PatchStep,
  type PlaygroundScenario,
  type ScenarioStep,
  type StateSnapshot,
  type StepResult,
  type ValidationFinding,
} from './canvas-playground.ts';

export const DEFAULT_STUDIO_PORT = 3010;
const MAX_BODY_BYTES = 256 * 1024;
const MAX_HISTORY_EVENTS = 200;
const MAX_FINDINGS = 200;
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const STUDIO_DIR = resolve(SCRIPT_DIR, 'canvas-studio');
const VISUAL_JS_PATH = resolve(SCRIPT_DIR, '..', 'client', 'visual.js');
const HIVE_CSS_PATH = resolve(SCRIPT_DIR, '..', 'client', 'hive.css');
const HIVE_JS_PATH = resolve(SCRIPT_DIR, '..', 'client', 'hive.js');
const HIVE_FONT_FILES: Record<string, string> = {
  '/fonts/fraunces-latin-var.woff2': resolve(SCRIPT_DIR, '..', 'client', 'fonts', 'fraunces-latin-var.woff2'),
  '/fonts/inter-latin-var.woff2': resolve(SCRIPT_DIR, '..', 'client', 'fonts', 'inter-latin-var.woff2'),
  '/fonts/jetbrains-mono-latin-var.woff2': resolve(SCRIPT_DIR, '..', 'client', 'fonts', 'jetbrains-mono-latin-var.woff2'),
};
const SPATIAL_JS_PATH = resolve(STUDIO_DIR, 'spatial.js');
const CORRECTIONS_JS_PATH = resolve(STUDIO_DIR, 'corrections.js');
const INTENT_JS_PATH = resolve(STUDIO_DIR, 'intent.js');

export interface StudioScenarioSummary {
  id: string;
  title: string;
  description: string;
  illustrative: boolean;
  disclaimer?: string;
  stepCount: number;
}

export interface StudioScenarioStepSummary {
  index: number;
  kind: ScenarioStep['kind'];
  action: string;
}

export interface StudioEvent {
  id: number;
  kind: string;
  action: string;
  ok: boolean;
  summary: string;
  findings: NamedFinding[];
  before: StateSnapshot;
  after: StateSnapshot;
  result?: unknown;
}

export interface StudioFinding extends NamedFinding {
  action?: string;
}

export interface StudioState {
  schemaVersion: 1;
  scenario: StudioScenarioSummary;
  scenarioSteps: StudioScenarioStepSummary[];
  position: number;
  scenarioStatus: 'idle' | 'running' | 'passed' | 'failed';
  executedSteps: StepResult[];
  snapshot: StateSnapshot;
  documents: {
    approved: VisualDocument | null;
    pending: VisualDocument | null;
  };
  findings: StudioFinding[];
  history: StudioEvent[];
  patchExamples: Array<{
    name: string;
    patch: { baseRevision: number; requestId: string; ops: unknown[] };
  }>;
  conversation: ConversationState;
  liveSelected: boolean;
  live: GptLiveState;
}

export interface StudioStepResult {
  ok: boolean;
  state: StudioState;
  step?: StepResult;
  error?: string;
}

export interface StudioPatchValidation {
  ok: boolean;
  findings: NamedFinding[];
  message: string;
}

export interface StudioPatchSimulation extends StudioPatchValidation {
  resultingDocument: VisualDocument | null;
  beforeSnapshot: StateSnapshot;
  snapshot: StateSnapshot;
  documents: {
    approved: VisualDocument | null;
    pending: VisualDocument | null;
  };
}

export interface StudioCorrectionAcceptance extends StudioPatchValidation {
  state: StudioState;
  outcome?: unknown;
}

class BodyTooLargeError extends Error {}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function formatFindings(findings: Array<{ code: string; message: string }>): string {
  if (findings.length === 0) return 'No findings.';
  return findings.map((finding) => `${finding.code}: ${finding.message}`).join('; ');
}

function firstSketchElementId(document: VisualDocument | null): string | null {
  if (!document) return null;
  const component = document.components.find((entry) => entry.kind === 'sketch');
  if (!component || component.kind !== 'sketch') return null;
  return component.elements[0]?.id ?? null;
}

export interface CanvasStudioControllerOptions {
  providers?: AiProvider[];
  defaultProviderId?: string;
  defaultModel?: string;
  contextTokens?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
  visualMemory?: {
    enabled?: boolean;
    dir?: string;
    now?: () => number;
    service?: VisualMemoryService;
  };
  gptLive?: {
    apiKey?: string;
    liveModel?: string;
    backendModel?: string;
    voice?: string;
    speechEagerness?: SpeechEagerness;
    createSocket?: (url: string, options: { headers: Record<string, string> }) => LiveSocketLike;
    connectTimeoutMs?: number;
    messageTimeoutMs?: number;
    audioTimeoutMs?: number;
    terminateTimeoutMs?: number;
    silentFrameCount?: number;
    silentFrameIntervalMs?: number;
    silentFrameBytes?: number;
    defaultSpeak?: boolean;
  };
}

export interface StudioVisualMemoryView extends VisualMemoryListResult {
  message: string;
  scope: ConversationSnapshot['scope'];
}

export class CanvasStudioController {
  private readonly builtIns: PlaygroundScenario[];
  private active: PlaygroundScenario;
  private session: CanvasPlaygroundSession;
  private executedSteps: StepResult[] = [];
  private history: StudioEvent[] = [];
  private findings: StudioFinding[] = [];
  private nextEventId = 1;
  private readonly toolRegistry: ShowToolRegistry;
  private readonly conversation: AiConversation;
  private readonly visualMemory: VisualMemoryService;
  private readonly liveSession: GptLiveSession;
  private liveSelected = false;

  constructor(options: CanvasStudioControllerOptions = {}) {
    this.builtIns = builtInScenarios();
    this.active = this.builtIns[0]!;
    this.session = new CanvasPlaygroundSession(this.active);
    this.toolRegistry = createShowToolRegistry();
    this.visualMemory = options.visualMemory?.service ?? createVisualMemoryServiceFromEnv({
      ...(options.visualMemory?.enabled !== undefined ? { enabled: options.visualMemory.enabled } : {}),
      ...(options.visualMemory?.dir ? { dir: options.visualMemory.dir } : {}),
      ...(options.visualMemory?.now ? { now: options.visualMemory.now } : {}),
    });
    this.conversation = createAiConversation({
      registry: this.toolRegistry,
      ...(options.providers ? { providers: options.providers } : {}),
      ...(options.defaultProviderId ? { defaultProviderId: options.defaultProviderId } : {}),
      ...(options.defaultModel ? { defaultModel: options.defaultModel } : {}),
      ...(options.contextTokens !== undefined ? { contextTokens: options.contextTokens } : {}),
      ...(options.maxOutputTokens !== undefined ? { maxOutputTokens: options.maxOutputTokens } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      localCommand: (input) => this.handleConversationMemoryCommand(input),
      host: {
        snapshot: () => this.conversationSnapshot(),
        dispatchTool: (input) => this.dispatchConversationTool(input),
      },
    });
    const liveOptions = options.gptLive ?? {};
    const envLiveModel = process.env.OPENAI_LIVE_MODEL?.trim();
    if (envLiveModel && !isSupportedGptLiveModel(envLiveModel))
      throw new Error(`OPENAI_LIVE_MODEL must be ${GPT_LIVE_MODELS.join(' or ')}.`);
    const envEagernessRaw = process.env.OPENAI_LIVE_SPEECH_EAGERNESS?.trim().toLowerCase();
    if (envEagernessRaw && !isSpeechEagerness(envEagernessRaw))
      throw new Error("OPENAI_LIVE_SPEECH_EAGERNESS must be 'low', 'medium', or 'high'.");
    const speechEagerness = liveOptions.speechEagerness ?? (isSpeechEagerness(envEagernessRaw) ? envEagernessRaw : undefined);
    this.liveSession = createGptLiveSession({
      ...(liveOptions.apiKey !== undefined
        ? { apiKey: liveOptions.apiKey }
        : process.env.OPENAI_API_KEY || process.env.TEXT_PROVIDER_API_KEY
          ? { apiKey: process.env.OPENAI_API_KEY || process.env.TEXT_PROVIDER_API_KEY }
          : {}),
      liveModel: liveOptions.liveModel ?? envLiveModel ?? DEFAULT_GPT_LIVE_MODEL,
      backendModel: liveOptions.backendModel ?? process.env.OPENAI_BACKEND_MODEL?.trim() ?? DEFAULT_GPT_LIVE_BACKEND_MODEL,
      ...(liveOptions.voice ?? process.env.OPENAI_LIVE_VOICE?.trim() ? { voice: liveOptions.voice ?? process.env.OPENAI_LIVE_VOICE?.trim() } : {}),
      ...(speechEagerness === undefined ? {} : { speechEagerness }),
      registry: this.toolRegistry,
      resolveContext: () => {
        const deps = this.session.toolDeps();
        const snap = this.session.snapshot();
        return {
          deps,
          scope: this.session.scope(),
          safety: deps.liveSafety ?? { stopped: snap.stageStopped, muted: snap.stageMuted, mode: snap.stageMode },
        };
      },
      beforeConnect: () => {
        const current = this.session.snapshot().scope.sessionGeneration;
        this.performInteractive({ kind: 'rollover', generation: current + 1 });
        this.conversation.sync();
      },
      dispatch: (input) => this.dispatchLiveTool(input),
      ...(liveOptions.createSocket ? { createSocket: liveOptions.createSocket } : {}),
      ...(liveOptions.connectTimeoutMs !== undefined ? { connectTimeoutMs: liveOptions.connectTimeoutMs } : {}),
      ...(liveOptions.messageTimeoutMs !== undefined ? { messageTimeoutMs: liveOptions.messageTimeoutMs } : {}),
      ...(liveOptions.audioTimeoutMs !== undefined ? { audioTimeoutMs: liveOptions.audioTimeoutMs } : {}),
      ...(liveOptions.terminateTimeoutMs !== undefined ? { terminateTimeoutMs: liveOptions.terminateTimeoutMs } : {}),
      ...(liveOptions.silentFrameCount !== undefined ? { silentFrameCount: liveOptions.silentFrameCount } : {}),
      ...(liveOptions.silentFrameIntervalMs !== undefined ? { silentFrameIntervalMs: liveOptions.silentFrameIntervalMs } : {}),
      ...(liveOptions.silentFrameBytes !== undefined ? { silentFrameBytes: liveOptions.silentFrameBytes } : {}),
      ...(liveOptions.defaultSpeak !== undefined ? { defaultSpeak: liveOptions.defaultSpeak } : {}),
    });
    this.recordLoadEvent('Loaded scenario');
  }

  private conversationSnapshot(): ConversationSnapshot {
    const snap = this.session.snapshot();
    const documents = this.session.currentDocuments();
    const director = this.session.directorSummary();
    return {
      scope: snap.scope,
      approvedRevision: snap.approvedRevision,
      pendingRevision: snap.pendingRevision,
      directMode: snap.directMode,
      authoring: snap.authoring,
      historyLength: typeof director.historyLength === 'number' ? director.historyLength : 0,
      safety: { stopped: snap.stageStopped, muted: snap.stageMuted, mode: snap.stageMode },
      approved: documents.approved,
      pending: documents.pending,
    };
  }

  private dispatchConversationTool(input: {
    tool: string;
    arguments: Record<string, unknown> | string;
    callId: string;
    grantId: string;
    safety: { stopped: boolean; muted: boolean; mode: string };
    currentScope: ConversationSnapshot['scope'];
  }): ShowToolResult {
    const rawArguments = input.arguments;
    if (!isPlainObject(rawArguments)) {
      const deps = this.session.toolDeps();
      const before = this.session.snapshot();
      const result = this.toolRegistry.dispatch({
        tool: input.tool,
        arguments: rawArguments,
        callId: input.callId,
        grantId: input.grantId,
        deps,
        safety: deps.liveSafety ?? input.safety,
        currentScope: input.currentScope,
      });
      const after = this.session.snapshot();
      const actual: ActualResult = {
        ok: result.ok,
        findings: [],
        ...(result.refused ? { refused: result.refused } : {}),
        ...(result.error ? { error: result.error } : {}),
        ...(result.result !== undefined ? { result: result.result } : {}),
      };
      this.recordEvent(
        'tool',
        `tool ${input.tool}`,
        actual,
        before,
        after,
        result.ok,
        result.ok ? 'Tool accepted.' : result.refused ?? result.error ?? 'Tool refused.',
        result.result,
      );
      return result;
    }
    let captured: ShowToolResult | undefined;
    const outcome = this.session.performTool(input.tool, rawArguments, (deps) => {
      captured = this.toolRegistry.dispatch({
        tool: input.tool,
        arguments: rawArguments,
        callId: input.callId,
        grantId: input.grantId,
        deps,
        safety: deps.liveSafety ?? input.safety,
        currentScope: input.currentScope,
      });
      return captured;
    });
    const result: ShowToolResult = captured ?? {
      ok: false,
      tool: input.tool,
      callId: input.callId,
      error: 'Tool dispatch produced no result.',
      code: 'dispatch.failed',
      status: 'error',
    };
    const summary = result.ok
      ? 'Tool accepted.'
      : result.refused ?? result.error ?? (formatFindings(outcome.actual.findings) || 'Tool refused.');
    this.recordEvent(
      'tool',
      `tool ${input.tool}`,
      { ...outcome.actual, ok: result.ok },
      outcome.before,
      outcome.after,
      result.ok,
      summary,
      result.result,
    );
    return result;
  }

  async conversationProviders(options: { refresh?: boolean } = {}): Promise<ProviderStatus[]> {
    const providers = await this.conversation.providers(options);
    return [...providers, this.liveProviderStatus()];
  }

  async selectConversationProvider(providerId: string, model?: string): Promise<{ ok: boolean; error?: string; conversation: ConversationState; live: GptLiveState }> {
    if (providerId === 'gpt-live') {
      const live = this.liveSession.state();
      if (model && model !== live.model) {
        return {
          ok: false,
          error: `GPT-Live typed mode uses the configured model ${live.model}.`,
          conversation: this.conversation.state(),
          live,
        };
      }
      this.liveSelected = true;
      return { ok: true, conversation: this.conversation.state(), live };
    }
    this.liveSelected = false;
    const result = await this.conversation.selectProvider(providerId, model);
    return {
      ok: result.ok,
      ...(result.error ? { error: result.error } : {}),
      conversation: this.conversation.state(),
      live: this.liveSession.state(),
    };
  }

  async chat(body: {
    message?: unknown;
    selectedElementId?: unknown;
    selectedSource?: unknown;
    providerId?: unknown;
    model?: unknown;
    signal?: AbortSignal;
  }): Promise<ConversationChatResult> {
    const message = typeof body.message === 'string' ? body.message : '';
    const selectedElementId = typeof body.selectedElementId === 'string' ? body.selectedElementId : null;
    const selectedSource = body.selectedSource === 'approved' || body.selectedSource === 'pending' ? body.selectedSource : null;
    return this.conversation.send({
      message,
      selectedElementId,
      selectedSource,
      ...(typeof body.providerId === 'string' && body.providerId ? { providerId: body.providerId } : {}),
      ...(typeof body.model === 'string' && body.model ? { model: body.model } : {}),
      ...(body.signal ? { signal: body.signal } : {}),
    });
  }

  cancelConversation(): { cancelled: boolean; conversation: ConversationState } {
    const result = this.conversation.cancel();
    return { cancelled: result.cancelled, conversation: result.state };
  }

  clearConversation(): ConversationState {
    return this.conversation.clear();
  }

  setConversationSelection(elementId: string | null, source?: 'approved' | 'pending' | null): ConversationState {
    this.conversation.setSelection(elementId, source ?? null);
    return this.conversation.state();
  }

  conversationState(): ConversationState {
    return this.conversation.state();
  }

  liveState(): GptLiveState {
    return this.liveSession.state();
  }

  audienceState() {
    return this.session.audienceState();
  }

  publicationTrace() {
    return this.session.publicationTrace();
  }

  liveProviderStatus(): ProviderStatus {
    const live = this.liveSession.state();
    const configured = live.configured;
    const stateValue: ProviderStatus['state'] = !configured
      ? 'not-configured'
      : live.status === 'connected'
        ? 'connected'
        : live.status === 'connecting' || live.status === 'closing'
          ? 'ready'
          : live.status === 'error'
            ? 'error'
            : 'ready';
    const message = !configured
      ? 'GPT-Live typed WebSocket is not configured. Set OPENAI_API_KEY on the server; keys never reach the browser.'
      : live.status === 'connected'
        ? `GPT-Live typed session connected (${live.model}, backend ${live.backendModel}). No microphone permission is used.`
        : live.status === 'connecting'
          ? 'Connecting GPT-Live typed WebSocket session...'
          : live.status === 'closing'
            ? 'Closing GPT-Live typed session...'
            : live.status === 'error'
              ? live.lastError ?? 'GPT-Live session error.'
              : 'GPT-Live typed WebSocket is ready. Connect to start a microphone-free session.';
    return {
      id: 'gpt-live',
      label: 'GPT-Live (typed WebSocket)',
      kind: 'live',
      state: stateValue,
      message,
      simulated: false,
      selectedModel: live.model,
      models: [
        {
          id: live.model,
          name: `${live.model} · typed tools`,
          local: false,
          capabilities: ['typed', 'tools', 'audio-output'],
          toolsCapable: true,
          selectable: true,
        },
      ],
      toolsCapable: true,
      capabilities: ['typed', 'tools', 'audio-output'],
      lastCheckedAt: Date.now(),
      metadata: {
        backendModel: live.backendModel,
        voice: live.voice,
        speechEagerness: live.speechEagerness,
        status: live.status,
        generation: live.generation,
        usage: live.usage,
        metrics: live.metrics,
        audio: live.audio,
        pricing: GPT_LIVE_PRICING,
      },
      ...(live.lastError ? { error: live.lastError } : {}),
    };
  }

  private dispatchLiveTool(input: ShowToolDispatchInput): ShowToolResult {
    let args: Record<string, unknown> | string = input.arguments;
    if (typeof input.arguments === 'string') {
      try {
        const parsed = JSON.parse(input.arguments) as unknown;
        if (isPlainObject(parsed)) args = parsed;
      } catch {
        args = input.arguments;
      }
    }
    const deps = this.session.toolDeps();
    const currentScope = input.currentScope ?? this.session.scope();
    const safety = input.safety ?? deps.liveSafety ?? { stopped: false, muted: false, mode: 'discuss' };
    const result = this.dispatchConversationTool({
      tool: input.tool,
      arguments: args,
      callId: input.callId ?? `live-call-${Date.now()}`,
      grantId: input.grantId,
      safety,
      currentScope,
    });
    this.conversation.sync();
    return result;
  }

  async liveConnect(): Promise<{ ok: boolean; error?: string; live: GptLiveState; state: StudioState }> {
    const result = await this.liveSession.connect();
    if (result.ok) this.liveSelected = true;
    return { ...result, live: this.liveSession.state(), state: this.state() };
  }

  async liveDisconnect(): Promise<{ ok: boolean; live: GptLiveState; state: StudioState }> {
    const result = await this.liveSession.disconnect();
    return { ok: result.ok, live: result.state, state: this.state() };
  }

  async liveTerminate(): Promise<{ ok: boolean; error?: string; live: GptLiveState; state: StudioState }> {
    const result = await this.liveSession.terminate();
    return { ...result, live: result.state, state: this.state() };
  }

  async liveMessage(input: { message: string; speak?: boolean }): Promise<{
    ok: boolean;
    busy?: boolean;
    error?: string;
    reply: string;
    toolCalls: number;
    tools: GptLiveToolActivity[];
    turnUsage: { inputTokens: number; outputTokens: number; cachedInputTokens: number; responses: number };
    usage: GptLiveUsage;
    audio: GptLiveAudioResult | null;
    latencyMs: number;
    live: GptLiveState;
    state: StudioState;
    conversation: ConversationState;
  }> {
    const result = await this.liveSession.sendMessage(input.message, { ...(input.speak !== undefined ? { speak: input.speak } : {}) });
    return {
      ok: result.ok,
      ...(result.busy ? { busy: true } : {}),
      ...(result.error ? { error: result.error } : {}),
      reply: result.reply,
      toolCalls: result.toolCalls,
      tools: result.tools,
      turnUsage: result.turnUsage,
      usage: result.usage,
      audio: result.audio,
      latencyMs: result.latencyMs,
      live: result.state,
      state: this.state(),
      conversation: this.conversation.state(),
    };
  }

  revokeConversationGrants(reason = 'revoked'): number {
    return this.conversation.revokeGrants(reason);
  }

  private scenarioSummary(scenario: PlaygroundScenario): StudioScenarioSummary {
    return {
      id: scenario.id,
      title: scenario.title,
      description: scenario.description,
      illustrative: scenario.illustrative === true,
      ...(scenario.disclaimer ? { disclaimer: scenario.disclaimer } : {}),
      stepCount: scenario.steps.length,
    };
  }

  private recordEvent(
    kind: string,
    action: string,
    actual: ActualResult,
    before: StateSnapshot,
    after: StateSnapshot,
    ok: boolean,
    summary: string,
    result?: unknown,
  ): void {
    const event: StudioEvent = {
      id: this.nextEventId++,
      kind,
      action,
      ok,
      summary,
      findings: clone(actual.findings),
      before,
      after,
      ...(result !== undefined ? { result } : {}),
    };
    this.history.push(event);
    if (this.history.length > MAX_HISTORY_EVENTS) this.history.splice(0, this.history.length - MAX_HISTORY_EVENTS);
    for (const finding of actual.findings) {
      this.findings.push({ ...finding, action });
    }
    if (this.findings.length > MAX_FINDINGS) this.findings.splice(0, this.findings.length - MAX_FINDINGS);
  }

  private recordLoadEvent(action: string): void {
    const snap = this.session.snapshot();
    this.recordEvent(
      'load',
      `${action}: ${this.active.id}`,
      { ok: true, findings: [] },
      snap,
      snap,
      true,
      `Loaded ${this.active.title}.`,
    );
  }

  private clearSession(scenario: PlaygroundScenario): void {
    void this.liveSession.disconnect();
    this.toolRegistry.revokeAll('scenario session replaced');
    this.conversation.clear();
    this.active = scenario;
    this.session = new CanvasPlaygroundSession(scenario);
    this.executedSteps = [];
    this.history = [];
    this.findings = [];
    this.nextEventId = 1;
  }

  listScenarios(): StudioScenarioSummary[] {
    return this.builtIns.map((scenario) => this.scenarioSummary(scenario));
  }

  loadBuiltIn(id: string): StudioState | null {
    const found = this.builtIns.find((scenario) => scenario.id === id);
    if (!found) return null;
    this.clearSession(clone(found));
    this.recordLoadEvent('Loaded scenario');
    return this.state();
  }

  loadCustom(input: unknown): { ok: true; state: StudioState } | { ok: false; findings: ValidationFinding[] } {
    const validation = validateScenario(input);
    if (!validation.ok) return { ok: false, findings: validation.findings };
    this.clearSession(validation.scenario);
    this.recordLoadEvent('Loaded custom scenario');
    return { ok: true, state: this.state() };
  }

  reset(): StudioState {
    this.clearSession(this.active);
    this.recordLoadEvent('Reset scenario');
    return this.state();
  }

  run(): StudioState {
    this.clearSession(this.active);
    for (const [index, step] of this.active.steps.entries()) {
      const stepResult = this.session.executeScenarioStep(step, index + 1);
      this.executedSteps.push(stepResult);
      this.recordStepEvent(stepResult);
    }
    return this.state();
  }

  stepForward(): StudioStepResult {
    if (this.executedSteps.length >= this.active.steps.length) {
      return { ok: false, error: 'Scenario is complete.', state: this.state() };
    }
    const index = this.executedSteps.length;
    const step = this.active.steps[index]!;
    const stepResult = this.session.executeScenarioStep(step, index + 1);
    this.executedSteps.push(stepResult);
    this.recordStepEvent(stepResult);
    return { ok: true, state: this.state(), step: stepResult };
  }

  private recordStepEvent(stepResult: StepResult): void {
    const ok = stepResult.passed;
    const summary = ok ? 'Step passed.' : `Step failed: ${stepResult.failureReasons.join('; ')}`;
    this.recordEvent(
      'step',
      `Step ${stepResult.step}: ${stepResult.action}`,
      stepResult.actual,
      stepResult.before,
      stepResult.after,
      ok,
      summary,
      stepResult.actual.result,
    );
  }

  performInteractive(step: ScenarioStep): ActionOutcome {
    const outcome = this.session.perform(step);
    const summary = outcome.actual.ok
      ? 'Accepted.'
      : outcome.actual.refused ?? outcome.actual.error ?? formatFindings(outcome.actual.findings);
    this.recordEvent(
      outcome.kind,
      outcome.action,
      outcome.actual,
      outcome.before,
      outcome.after,
      outcome.actual.ok,
      summary,
      outcome.actual.result,
    );
    return outcome;
  }

  validatePatch(step: PatchStep): StudioPatchValidation {
    const outcome = this.session.dryRunStep(step);
    return {
      ok: outcome.actual.ok,
      findings: outcome.actual.findings,
      message: outcome.actual.ok
        ? 'Patch validates against the current state. It has not been applied.'
        : `Patch rejected: ${formatFindings(outcome.actual.findings)}`,
    };
  }

  simulatePatch(step: PatchStep): StudioPatchSimulation {
    const beforeSnapshot = this.session.snapshot();
    const simulated = this.session.simulateStep(step);
    const ok = simulated.outcome.actual.ok;
    return {
      ok,
      findings: clone(simulated.outcome.actual.findings),
      message: ok
        ? 'Patch simulated on an isolated copy of the current session; live state was not mutated.'
        : `Patch simulation rejected: ${formatFindings(simulated.outcome.actual.findings)}`,
      resultingDocument: simulated.documents.pending ?? simulated.documents.approved,
      beforeSnapshot,
      snapshot: simulated.snapshot,
      documents: simulated.documents,
    };
  }

  acceptCorrection(patch: PatchStep, baselineInput: unknown): StudioCorrectionAcceptance {
    const snapshot = this.session.snapshot();
    const baseline = isPlainObject(baselineInput) ? baselineInput : {};
    const reject = (code: string, message: string): StudioCorrectionAcceptance => {
      this.recordEvent(
        'correction',
        'correction acceptance refused',
        { ok: false, findings: [{ code, message }] },
        snapshot,
        snapshot,
        false,
        message,
      );
      return { ok: false, findings: [{ code, message }], message, state: this.state() };
    };
    if (snapshot.directMode) {
      return reject('correction.direct-mode', 'Correction acceptance cannot directly publish while Direct mode is enabled; disable Direct mode so acceptance creates a pending preview.');
    }
    if (snapshot.stageStopped) {
      return reject('correction.stale-stop', 'STOP is latched; correction proposals from before STOP are stale.');
    }
    if (snapshot.pendingRevision !== null) {
      return reject('correction.pending-exists', 'A pending revision already exists; accept a correction only from the approved drawing with no unrelated pending draft.');
    }
    if (isPlainObject(baseline.scope)) {
      const keys = ['productionId', 'productionRevision', 'activationEpoch', 'sessionGeneration'] as const;
      if (keys.some((key) => baseline.scope && (baseline.scope as Record<string, unknown>)[key] !== snapshot.scope[key])) {
        return reject('correction.stale-scope', 'Production or session scope changed; the correction proposal is stale.');
      }
    }
    if (Number.isFinite(baseline.baseRevision) && baseline.baseRevision !== snapshot.approvedRevision) {
      return reject('correction.stale-revision', `Baseline revision ${String(baseline.baseRevision)} no longer matches approved revision ${snapshot.approvedRevision}.`);
    }
    if (Number.isFinite(baseline.stageRevision) && baseline.stageRevision !== snapshot.stageRevision) {
      return reject('correction.stale-stage', 'Stage state changed since proposal generation; the correction proposal is stale.');
    }
    const outcome = this.session.perform(patch);
    const accepted = outcome.actual.ok === true && outcome.after.approvedRevision === outcome.before.approvedRevision;
    const summary = accepted
      ? 'Correction proposal accepted into pending preview.'
      : outcome.actual.ok && outcome.after.approvedRevision !== outcome.before.approvedRevision
        ? 'Correction acceptance refused: accepted patch would publish directly.'
        : outcome.actual.refused ?? outcome.actual.error ?? formatFindings(outcome.actual.findings);
    const findings = accepted
      ? []
      : outcome.actual.ok && outcome.after.approvedRevision !== outcome.before.approvedRevision
        ? [{ code: 'correction.direct-publish-refused', message: summary }]
        : outcome.actual.findings;
    this.recordEvent(
      'patch',
      'correction accepted into pending preview',
      { ...outcome.actual, ok: accepted, findings },
      outcome.before,
      outcome.after,
      accepted,
      summary,
      outcome.actual.result,
    );
    return {
      ok: accepted,
      findings,
      message: summary,
      state: this.state(),
      outcome,
    };
  }

  private patchExamples(snapshot: StateSnapshot, documents: { approved: VisualDocument | null; pending: VisualDocument | null }): StudioState['patchExamples'] {
    const baseRevision = snapshot.pendingRevision ?? snapshot.approvedRevision;
    const prefix = `studio-ex-${this.nextEventId}`;
    const examples: StudioState['patchExamples'] = [
      {
        name: 'Add rectangle',
        patch: {
          baseRevision,
          requestId: `${prefix}-add-rect`,
          ops: [{ op: 'add', element: { id: `studio-box-${this.nextEventId}`, kind: 'rect', x: 80, y: 80, w: 200, h: 120, fill: 'accent' } }],
        },
      },
      {
        name: 'Add label',
        patch: {
          baseRevision,
          requestId: `${prefix}-add-label`,
          ops: [{ op: 'add', element: { id: `studio-label-${this.nextEventId}`, kind: 'text', x: 90, y: 240, text: 'Studio note', size: 20 } }],
        },
      },
      {
        name: 'Add connector',
        patch: {
          baseRevision,
          requestId: `${prefix}-add-connector`,
          ops: [{ op: 'add', element: { id: `studio-connector-${this.nextEventId}`, kind: 'path', d: 'M 300 120 L 420 120', fill: 'transparent', stroke: 'ink' } }],
        },
      },
      {
        name: 'Rejected example: out-of-bounds H path',
        patch: {
          baseRevision,
          requestId: `${prefix}-rejected-h`,
          ops: [{ op: 'add', element: { id: `studio-bad-${this.nextEventId}`, kind: 'path', d: 'H 2000' } }],
        },
      },
    ];
    const firstId = firstSketchElementId(documents.pending ?? documents.approved);
    if (firstId) {
      examples.splice(2, 0, {
        name: `Update first element (${firstId})`,
        patch: {
          baseRevision,
          requestId: `${prefix}-update-first`,
          ops: [{ op: 'update', id: firstId, patch: { fill: 'ok' } }],
        },
      });
    }
    return examples;
  }

  private conversationReferencesForMemory(): VisualMemoryConversationReference[] {
    const conversation = this.conversation.state();
    const lastRevision = conversation.references.lastDrawingRevision;
    const requestId = conversation.references.lastRequestId;
    const turnId = lastRevision?.turnId ?? null;
    const messages = conversation.messages.slice(-4);
    return messages.map((message, index): VisualMemoryConversationReference => ({
      messageId: message.id,
      role: message.role,
      excerpt: message.content.slice(0, 200),
      timestamp: message.timestamp,
      ...(index === messages.length - 1 && turnId ? { turnId } : {}),
      ...(index === messages.length - 1 && requestId ? { requestId } : {}),
    }));
  }

  private correctionHistoryForMemory(): VisualMemoryCorrectionEntry[] {
    return this.history
      .filter((event) => event.kind === 'correction' || event.action.toLowerCase().includes('correction'))
      .slice(-20)
      .map((event): VisualMemoryCorrectionEntry => ({
        action: event.action,
        ok: event.ok,
        summary: event.summary,
        approvedRevision: event.after.approvedRevision,
        pendingRevision: event.after.pendingRevision,
      }));
  }

  private async captureApprovedDrawing(input: {
    title?: string;
    tags?: string[];
    newDrawing?: boolean;
    source: 'panel' | 'chat';
  }): Promise<VisualMemorySaveResult> {
    const snapshot = this.session.snapshot();
    const documents = this.session.currentDocuments();
    const result = await this.visualMemory.save({
      scope: snapshot.scope,
      approvedRevision: snapshot.approvedRevision,
      document: documents.approved,
      intent: snapshot.intent,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.tags !== undefined ? { tags: input.tags } : {}),
      ...(input.newDrawing !== undefined ? { newDrawing: input.newDrawing } : {}),
      source: input.source,
      conversationReferences: this.conversationReferencesForMemory(),
      correctionHistory: this.correctionHistoryForMemory(),
    });
    const before = snapshot;
    const after = this.session.snapshot();
    const summary = result.ok
      ? `Saved "${result.drawing?.title ?? 'drawing'}" version ${result.version?.version ?? '?'}${result.unchanged ? ' (unchanged)' : ''}.`
      : result.error ?? 'Visual memory save refused.';
    this.recordEvent(
      'memory',
      'save approved drawing',
      { ok: result.ok, findings: [] },
      before,
      after,
      result.ok,
      summary,
      result.ok ? { drawingId: result.drawing?.id, recordId: result.version?.id, version: result.version?.version } : undefined,
    );
    return result;
  }

  private async restoreMemoryTarget(input: {
    recordId?: string;
    drawingId?: string;
    version?: number;
    query?: string;
  }): Promise<{ ok: boolean; code?: string; error?: string; findings?: Array<{ code: string; message: string }>; target?: NonNullable<VisualMemoryRestoreResult['target']> }> {
    const before = this.session.snapshot();
    if (before.pendingRevision !== null) {
      return {
        ok: false,
        code: 'pending.exists',
        error: 'A pending draft already exists; resolve it before restoring a saved drawing into pending preview.',
      };
    }
    const scope = this.session.scope();
    const resolved = await this.visualMemory.restore({
      productionId: scope.productionId,
      productionRevision: scope.productionRevision,
      ...(input.recordId ? { recordId: input.recordId } : {}),
      ...(input.drawingId ? { drawingId: input.drawingId } : {}),
      ...(input.version !== undefined ? { version: input.version } : {}),
      ...(input.query ? { query: input.query } : {}),
    });
    if (!resolved.ok || !resolved.target) {
      return {
        ok: false,
        ...(resolved.code ? { code: resolved.code } : {}),
        ...(resolved.error ? { error: resolved.error } : {}),
        ...(resolved.findings ? { findings: resolved.findings } : {}),
      };
    }
    const outcome = this.session.restoreSnapshot(resolved.target.document);
    const summary = outcome.actual.ok
      ? `Restored "${resolved.target.drawingTitle}" version ${resolved.target.version} into pending preview r${outcome.after.pendingRevision}. Approved r${outcome.after.approvedRevision} is unchanged until approval.`
      : outcome.actual.refused ?? outcome.actual.error ?? formatFindings(outcome.actual.findings) ?? 'Restore refused.';
    this.recordEvent(
      'memory',
      'restore drawing into pending preview',
      outcome.actual,
      outcome.before,
      outcome.after,
      outcome.actual.ok,
      summary,
      { drawingId: resolved.target.drawingId, recordId: resolved.target.recordId, version: resolved.target.version },
    );
    if (!outcome.actual.ok) {
      return {
        ok: false,
        code: outcome.actual.findings[0]?.code ?? 'memory.restore_refused',
        error: summary,
        findings: outcome.actual.findings,
        target: resolved.target,
      };
    }
    await this.visualMemory.setActiveDrawing({
      productionId: scope.productionId,
      productionRevision: scope.productionRevision,
      drawingId: resolved.target.drawingId,
    });
    return { ok: true, target: resolved.target };
  }

  async visualMemoryView(search = ''): Promise<StudioVisualMemoryView> {
    const scope = this.session.scope();
    const [list, status] = await Promise.all([
      this.visualMemory.list({
        productionId: scope.productionId,
        productionRevision: scope.productionRevision,
        ...(search ? { search } : {}),
      }),
      this.visualMemory.status(scope),
    ]);
    return { ...list, message: status.message, scope: { ...scope } };
  }

  async saveVisualMemory(input: { title?: string; tags?: string[] | string; newDrawing?: boolean } = {}): Promise<{
    ok: boolean;
    code?: string;
    error?: string;
    drawingId?: string;
    drawingTitle?: string;
    recordId?: string;
    version?: number;
    unchanged?: boolean;
    memory: StudioVisualMemoryView;
    state: StudioState;
  }> {
    const title = typeof input.title === 'string' ? input.title : undefined;
    const tags = input.tags === undefined ? undefined : input.tags;
    const result = await this.captureApprovedDrawing({
      ...(title !== undefined ? { title } : {}),
      ...(tags !== undefined ? { tags: typeof tags === 'string' ? tags.split(/[,;]+/) : tags } : {}),
      ...(input.newDrawing !== undefined ? { newDrawing: input.newDrawing } : {}),
      source: 'panel',
    });
    return {
      ok: result.ok,
      ...(result.code ? { code: result.code } : {}),
      ...(result.error ? { error: result.error } : {}),
      ...(result.drawing ? { drawingId: result.drawing.id, drawingTitle: result.drawing.title } : {}),
      ...(result.version ? { recordId: result.version.id, version: result.version.version } : {}),
      ...(result.unchanged ? { unchanged: true } : {}),
      memory: await this.visualMemoryView(),
      state: this.state(),
    };
  }

  async updateVisualMemoryMetadata(input: { drawingId: string; title?: string; tags?: string[] | string }): Promise<{ ok: boolean; error?: string; memory: StudioVisualMemoryView }> {
    const scope = this.session.scope();
    const result = await this.visualMemory.updateMetadata({
      productionId: scope.productionId,
      productionRevision: scope.productionRevision,
      drawingId: input.drawingId,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.tags !== undefined ? { tags: typeof input.tags === 'string' ? input.tags.split(/[,;]+/) : input.tags } : {}),
    });
    return {
      ok: result.ok,
      ...(result.error ? { error: result.error } : {}),
      memory: await this.visualMemoryView(),
    };
  }

  async restoreVisualMemory(input: { recordId?: string; drawingId?: string; version?: number; query?: string }): Promise<{
    ok: boolean;
    code?: string;
    error?: string;
    drawingId?: string;
    drawingTitle?: string;
    recordId?: string;
    version?: number;
    pageRevision?: number;
    pendingRevision?: number | null;
    approvedRevision?: number;
    message?: string;
    memory: StudioVisualMemoryView;
    state: StudioState;
  }> {
    const result = await this.restoreMemoryTarget(input);
    const view = await this.visualMemoryView();
    const state = this.state();
    return {
      ok: result.ok,
      ...(result.code ? { code: result.code } : {}),
      ...(result.error ? { error: result.error } : {}),
      ...(result.target ? {
        drawingId: result.target.drawingId,
        drawingTitle: result.target.drawingTitle,
        recordId: result.target.recordId,
        version: result.target.version,
        approvedRevision: state.snapshot.approvedRevision,
        pendingRevision: state.snapshot.pendingRevision,
      } : {}),
      message: result.ok
        ? `Restored "${result.target?.drawingTitle ?? 'drawing'}" version ${result.target?.version ?? '?'} into pending preview r${state.snapshot.pendingRevision}. Approved r${state.snapshot.approvedRevision} is unchanged until approval.`
        : result.error ?? 'Restore refused.',
      memory: view,
      state,
    };
  }

  async compareVisualMemory(input: { drawingId?: string; recordId?: string } = {}): Promise<{
    ok: boolean;
    code?: string;
    error?: string;
    summary?: string;
    diff?: unknown;
    memory: StudioVisualMemoryView;
  }> {
    const snapshot = this.session.snapshot();
    const documents = this.session.currentDocuments();
    const scope = this.session.scope();
    const result = await this.visualMemory.compare({
      productionId: scope.productionId,
      productionRevision: scope.productionRevision,
      currentDocument: documents.approved,
      currentApprovedRevision: snapshot.approvedRevision,
      currentIntent: snapshot.intent,
      ...(input.drawingId ? { drawingId: input.drawingId } : {}),
      ...(input.recordId ? { recordId: input.recordId } : {}),
    });
    return {
      ok: result.ok,
      ...(result.code ? { code: result.code } : {}),
      ...(result.error ? { error: result.error } : {}),
      ...(result.summary ? { summary: result.summary } : {}),
      ...(result.diff ? { diff: result.diff } : {}),
      memory: await this.visualMemoryView(),
    };
  }

  async deleteVisualMemory(input: { drawingId?: string; recordId?: string }): Promise<{
    ok: boolean;
    code?: string;
    error?: string;
    deleted?: boolean;
    removedVersions?: number;
    memory: StudioVisualMemoryView;
  }> {
    const scope = this.session.scope();
    let result: VisualMemoryDeleteResult;
    if (input.drawingId && input.recordId) {
      result = await this.visualMemory.deleteVersion({
        productionId: scope.productionId,
        productionRevision: scope.productionRevision,
        drawingId: input.drawingId,
        recordId: input.recordId,
      });
    } else if (input.drawingId) {
      result = await this.visualMemory.deleteDrawing({
        productionId: scope.productionId,
        productionRevision: scope.productionRevision,
        drawingId: input.drawingId,
      });
    } else {
      result = { ok: false, code: 'memory.invalid_request', error: 'drawingId is required.' };
    }
    return {
      ok: result.ok,
      ...(result.code ? { code: result.code } : {}),
      ...(result.error ? { error: result.error } : {}),
      ...(result.deleted !== undefined ? { deleted: result.deleted } : {}),
      ...(result.removedVersions !== undefined ? { removedVersions: result.removedVersions } : {}),
      memory: await this.visualMemoryView(),
    };
  }

  private async handleConversationMemoryCommand(input: LocalConversationCommandInput): Promise<LocalConversationCommandOutcome | null> {
    const message = input.message.trim();
    const snapshot = this.session.snapshot();
    const remember = extractRememberTitle(message);
    if (remember) {
      const result = await this.captureApprovedDrawing({ title: remember.title, tags: remember.tags, source: 'chat' });
      if (!result.ok) {
        return {
          handled: true,
          ok: false,
          reply: result.error ?? 'Could not remember this drawing.',
          tool: 'visual-memory',
          ...(result.code ? { code: result.code } : {}),
          status: result.code === 'memory.disabled' ? 'refused' : 'error',
          summary: result.error ?? 'Visual memory save refused.',
          approvedRevision: snapshot.approvedRevision,
          pendingRevision: snapshot.pendingRevision,
        };
      }
      const reply = `Remembered this drawing as "${result.drawing?.title ?? remember.title}" (version ${result.version?.version ?? '?'}, drawing ${result.drawing?.id ?? '?'}).`;
      return {
        handled: true,
        ok: true,
        reply,
        tool: 'visual-memory',
        status: 'ok',
        summary: reply,
        approvedRevision: snapshot.approvedRevision,
        pendingRevision: snapshot.pendingRevision,
        result: { drawingId: result.drawing?.id, recordId: result.version?.id, version: result.version?.version },
      };
    }
    if (/^\s*save\s+this(\s+drawing)?(\s+as\s+.+)?[.!?]*\s*$/i.test(message)) {
      const title = extractSaveTitle(message);
      const result = await this.captureApprovedDrawing({
        ...(title ? { title } : {}),
        ...(title ? { tags: undefined } : {}),
        source: 'chat',
      });
      if (!result.ok) {
        return {
          handled: true,
          ok: false,
          reply: result.error ?? 'Could not save this drawing.',
          tool: 'visual-memory',
          ...(result.code ? { code: result.code } : {}),
          status: result.code === 'memory.disabled' ? 'refused' : 'error',
          summary: result.error ?? 'Visual memory save refused.',
          approvedRevision: snapshot.approvedRevision,
          pendingRevision: snapshot.pendingRevision,
        };
      }
      const reply = result.unchanged
        ? `"${result.drawing?.title ?? 'Drawing'}" is already saved at version ${result.version?.version ?? '?'}.`
        : `Saved this drawing as "${result.drawing?.title ?? 'drawing'}" version ${result.version?.version ?? '?'}.`;
      return {
        handled: true,
        ok: true,
        reply,
        tool: 'visual-memory',
        status: 'ok',
        summary: reply,
        approvedRevision: snapshot.approvedRevision,
        pendingRevision: snapshot.pendingRevision,
        result: { drawingId: result.drawing?.id, recordId: result.version?.id, version: result.version?.version },
      };
    }
    if (isVisualMemoryRestoreCommand(message)) {
      const query = extractRestoreQuery(message);
      const result = await this.restoreMemoryTarget({ ...(query ? { query } : {}) });
      if (!result.ok) {
        return {
          handled: true,
          ok: false,
          reply: result.error ?? 'Could not bring back that drawing.',
          tool: 'visual-memory',
          ...(result.code ? { code: result.code } : {}),
          status: 'refused',
          summary: result.error ?? 'Visual memory restore refused.',
          approvedRevision: snapshot.approvedRevision,
          pendingRevision: snapshot.pendingRevision,
        };
      }
      const after = this.session.snapshot();
      const reply = `Restored "${result.target!.drawingTitle}" version ${result.target!.version} into pending preview r${after.pendingRevision}. Approved r${after.approvedRevision} is unchanged until you approve it; send edits to continue.`;
      return {
        handled: true,
        ok: true,
        reply,
        tool: 'visual-memory',
        status: 'ok',
        summary: reply,
        approvedRevision: after.approvedRevision,
        pendingRevision: after.pendingRevision,
        approvalRequired: true,
        result: { drawingId: result.target!.drawingId, recordId: result.target!.recordId, version: result.target!.version },
      };
    }
    if (/^\s*compare\b/i.test(message)) {
      const compared = await this.compareVisualMemory();
      if (!compared.ok) {
        return {
          handled: true,
          ok: false,
          reply: compared.error ?? 'Could not compare drawing versions.',
          tool: 'visual-memory',
          ...(compared.code ? { code: compared.code } : {}),
          status: 'refused',
          summary: compared.error ?? 'Visual memory compare refused.',
          approvedRevision: snapshot.approvedRevision,
          pendingRevision: snapshot.pendingRevision,
        };
      }
      const reply = `Compare: ${compared.summary ?? 'no differences'}.`;
      return {
        handled: true,
        ok: true,
        reply,
        tool: 'visual-memory',
        status: 'ok',
        summary: reply,
        approvedRevision: snapshot.approvedRevision,
        pendingRevision: snapshot.pendingRevision,
        result: compared.diff,
      };
    }
    if (/^\s*continue\s+editing\b/i.test(message)) {
      if (snapshot.pendingRevision === null) {
        const reply = 'There is no restored pending preview to continue. Restore a saved drawing into pending preview first.';
        return {
          handled: true,
          ok: false,
          reply,
          tool: 'visual-memory',
          code: 'memory.no_pending',
          status: 'refused',
          summary: reply,
          approvedRevision: snapshot.approvedRevision,
          pendingRevision: snapshot.pendingRevision,
        };
      }
      const view = await this.visualMemoryView();
      const active = view.drawings.find((drawing) => drawing.drawingId === view.activeDrawingId);
      const reply = `Continuing "${active?.title ?? 'restored drawing'}" from pending preview r${snapshot.pendingRevision}; approved r${snapshot.approvedRevision} is unchanged until approval. Send an edit to continue.`;
      return {
        handled: true,
        ok: true,
        reply,
        tool: 'visual-memory',
        status: 'ok',
        summary: reply,
        approvedRevision: snapshot.approvedRevision,
        pendingRevision: snapshot.pendingRevision,
        approvalRequired: true,
      };
    }
    return null;
  }

  state(): StudioState {
    const snapshot = this.session.snapshot();
    const documents = this.session.currentDocuments();
    const scenario = this.active;
    const position = this.executedSteps.length;
    const scenarioStatus: StudioState['scenarioStatus'] = position === 0
      ? 'idle'
      : this.executedSteps.some((step) => !step.passed)
        ? 'failed'
        : position >= scenario.steps.length
          ? 'passed'
          : 'running';
    return {
      schemaVersion: 1,
      scenario: this.scenarioSummary(scenario),
      scenarioSteps: scenario.steps.map((step, index) => ({ index: index + 1, kind: step.kind, action: actionLabel(step) })),
      position,
      scenarioStatus,
      executedSteps: clone(this.executedSteps),
      snapshot,
      documents: {
        approved: documents.approved,
        pending: documents.pending,
      },
      findings: clone(this.findings),
      history: clone(this.history),
      patchExamples: this.patchExamples(snapshot, documents),
      conversation: this.conversation.state(),
      liveSelected: this.liveSelected,
      live: this.liveSession.state(),
    };
  }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage, limit: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > limit) throw new BodyTooLargeError();
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim() === '') return null;
  return JSON.parse(text) as unknown;
}

async function readObjectBody(req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | null> {
  let parsed: unknown;
  try {
    parsed = await readJsonBody(req, MAX_BODY_BYTES);
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      json(res, 413, { error: 'Request body exceeds 256 KiB.' });
    } else {
      json(res, 400, { error: 'Request body must be valid JSON.' });
    }
    return null;
  }
  if (!isPlainObject(parsed)) {
    json(res, 400, { error: 'A JSON object body is required.' });
    return null;
  }
  return parsed;
}

function isLoopbackHostHeader(host: string | undefined): boolean {
  return typeof host === 'string' && /^(127\.0\.0\.1|localhost)(:\d{1,5})?$/.test(host);
}

function originMatchesHost(req: IncomingMessage): boolean {
  const host = req.headers.host;
  const origin = req.headers.origin;
  return typeof host === 'string' && typeof origin === 'string' && origin === `http://${host}`;
}

function validateStudioStep(raw: Record<string, unknown>): { ok: true; step: ScenarioStep } | { ok: false; findings: ValidationFinding[] } {
  const result = validateScenario({
    schemaVersion: 1,
    id: 'studio-action',
    title: 'Studio action',
    description: 'Studio development action.',
    steps: [raw],
  });
  if (!result.ok) return { ok: false, findings: result.findings };
  const step = result.scenario.steps[0];
  if (!step) return { ok: false, findings: [{ code: 'scenario.invalid_step', path: 'steps[0]', message: 'step could not be validated' }] };
  return { ok: true, step };
}

function respondInteractive(
  res: ServerResponse,
  controller: CanvasStudioController,
  step: ScenarioStep,
  successMessage = 'Accepted.',
): void {
  const outcome = controller.performInteractive(step);
  const ok = outcome.actual.ok;
  json(res, ok ? 200 : 409, {
    ok,
    findings: outcome.actual.findings,
    message: ok ? successMessage : outcome.actual.refused ?? outcome.actual.error ?? formatFindings(outcome.actual.findings),
    state: controller.state(),
    outcome,
  });
}

async function serveAsset(res: ServerResponse, path: string, contentType: string): Promise<void> {
  try {
    const body = await readFile(path);
    res.writeHead(200, {
      'content-type': contentType,
      'cache-control': 'no-store',
      'content-length': body.length,
    });
    res.end(body);
  } catch {
    json(res, 404, { error: 'Not found.' });
  }
}

export async function handleStudioRequest(
  req: IncomingMessage,
  res: ServerResponse,
  controller: CanvasStudioController,
): Promise<void> {
  if (!isLoopback(req.socket.remoteAddress)) {
    json(res, 403, { error: 'Canvas Studio is available on loopback only.' });
    return;
  }
  if (!isLoopbackHostHeader(req.headers.host)) {
    json(res, 403, { error: 'Unexpected host.' });
    return;
  }
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'POST') {
    json(res, 405, { error: 'Method not allowed.' });
    return;
  }
  if (method === 'POST' && !originMatchesHost(req)) {
    json(res, 403, { error: 'Unexpected origin.' });
    return;
  }
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');

  if (method === 'GET') {
    if (url.pathname === '/' || url.pathname === '/studio' || url.pathname === '/studio/') {
      await serveAsset(res, join(STUDIO_DIR, 'index.html'), 'text/html; charset=utf-8');
      return;
    }
    if (url.pathname === '/studio.css') {
      await serveAsset(res, join(STUDIO_DIR, 'studio.css'), 'text/css; charset=utf-8');
      return;
    }
    if (url.pathname === '/studio.js') {
      await serveAsset(res, join(STUDIO_DIR, 'studio.js'), 'text/javascript; charset=utf-8');
      return;
    }
    if (url.pathname === '/hive.css') {
      await serveAsset(res, HIVE_CSS_PATH, 'text/css; charset=utf-8');
      return;
    }
    if (url.pathname === '/hive.js') {
      await serveAsset(res, HIVE_JS_PATH, 'text/javascript; charset=utf-8');
      return;
    }
    if (HIVE_FONT_FILES[url.pathname]) {
      await serveAsset(res, HIVE_FONT_FILES[url.pathname]!, 'font/woff2');
      return;
    }
    if (url.pathname === '/studio/visual.js') {
      await serveAsset(res, VISUAL_JS_PATH, 'text/javascript; charset=utf-8');
      return;
    }
    if (url.pathname === '/studio/spatial.js') {
      await serveAsset(res, SPATIAL_JS_PATH, 'text/javascript; charset=utf-8');
      return;
    }
    if (url.pathname === '/studio/corrections.js') {
      await serveAsset(res, CORRECTIONS_JS_PATH, 'text/javascript; charset=utf-8');
      return;
    }
    if (url.pathname === '/studio/intent.js') {
      await serveAsset(res, INTENT_JS_PATH, 'text/javascript; charset=utf-8');
      return;
    }
    if (url.pathname === '/api/studio/scenarios') {
      json(res, 200, { scenarios: controller.listScenarios() });
      return;
    }
    if (url.pathname === '/api/studio/state') {
      json(res, 200, controller.state());
      return;
    }
    if (url.pathname === '/api/studio/conversation') {
      json(res, 200, { conversation: controller.conversationState() });
      return;
    }
    if (url.pathname === '/api/studio/ai/providers') {
      const refresh = url.searchParams.get('refresh') === '1' || url.searchParams.get('refresh') === 'true';
      const providers = await controller.conversationProviders({ refresh });
      const state = controller.state();
      json(res, 200, {
        providers,
        conversation: controller.conversationState(),
        live: controller.liveState(),
        liveSelected: state.liveSelected,
      });
      return;
    }
    if (url.pathname === '/api/studio/live/state') {
      const state = controller.state();
      json(res, 200, { ok: true, live: controller.liveState(), liveSelected: state.liveSelected, state });
      return;
    }
    if (url.pathname === '/api/studio/memory') {
      const search = url.searchParams.get('q') ?? url.searchParams.get('search') ?? '';
      json(res, 200, { ok: true, memory: await controller.visualMemoryView(search) });
      return;
    }
    json(res, 404, { error: 'Not found.' });
    return;
  }

  if (url.pathname === '/api/studio/ai/provider') {
    const body = await readObjectBody(req, res);
    if (!body) return;
    if (typeof body.providerId !== 'string' || !body.providerId) {
      json(res, 400, { ok: false, error: 'providerId is required.' });
      return;
    }
    const result = await controller.selectConversationProvider(
      body.providerId,
      typeof body.model === 'string' && body.model ? body.model : undefined,
    );
    json(res, result.ok ? 200 : 409, {
      ...result,
      live: controller.liveState(),
      liveSelected: controller.state().liveSelected,
      state: controller.state(),
    });
    return;
  }

  if (url.pathname === '/api/studio/live/connect') {
    try { await readJsonBody(req, MAX_BODY_BYTES); } catch { /* optional body */ }
    const result = await controller.liveConnect();
    json(res, result.ok ? 200 : 409, { ...result, conversation: controller.conversationState() });
    return;
  }

  if (url.pathname === '/api/studio/live/disconnect') {
    try { await readJsonBody(req, MAX_BODY_BYTES); } catch { /* optional body */ }
    const result = await controller.liveDisconnect();
    json(res, 200, { ...result, conversation: controller.conversationState() });
    return;
  }

  if (url.pathname === '/api/studio/live/terminate') {
    try { await readJsonBody(req, MAX_BODY_BYTES); } catch { /* optional body */ }
    const result = await controller.liveTerminate();
    json(res, result.ok ? 200 : 409, { ...result, conversation: controller.conversationState() });
    return;
  }

  if (url.pathname === '/api/studio/live/message') {
    const body = await readObjectBody(req, res);
    if (!body) return;
    if (typeof body.message !== 'string' || !body.message.trim()) {
      json(res, 400, { ok: false, error: 'message is required.' });
      return;
    }
    if (body.message.length > 4000) {
      json(res, 400, { ok: false, error: 'message exceeds 4000 characters.' });
      return;
    }
    const result = await controller.liveMessage({
      message: body.message,
      ...(typeof body.speak === 'boolean' ? { speak: body.speak } : {}),
    });
    const status = result.busy ? 409 : result.ok ? 200 : 502;
    json(res, status, result);
    return;
  }

  if (url.pathname === '/api/studio/chat') {
    const body = await readObjectBody(req, res);
    if (!body) return;
    if (typeof body.message !== 'string' || !body.message.trim()) {
      json(res, 400, { ok: false, error: 'message is required.' });
      return;
    }
    if (body.message.length > 4000) {
      json(res, 400, { ok: false, error: 'message exceeds 4000 characters.' });
      return;
    }
    const aborter = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) aborter.abort();
    };
    res.on('close', onClose);
    try {
      const result = await controller.chat({
        message: body.message,
        selectedElementId: body.selectedElementId,
        selectedSource: body.selectedSource,
        providerId: body.providerId,
        model: body.model,
        signal: aborter.signal,
      });
      const payload = {
        ok: result.ok,
        ...(result.busy ? { busy: true } : {}),
        ...(result.cancelled ? { cancelled: true } : {}),
        ...(result.clarification ? { clarification: true } : {}),
        ...(result.error ? { error: result.error } : {}),
        reply: result.reply,
        providerId: result.providerId,
        model: result.model,
        simulated: result.simulated,
        toolCalls: result.toolCalls,
        usage: result.usage,
        conversation: result.state,
        state: controller.state(),
      };
      const status = result.busy ? 409 : result.ok || result.cancelled || result.clarification ? 200 : 502;
      json(res, status, payload);
    } finally {
      res.off('close', onClose);
    }
    return;
  }

  if (url.pathname === '/api/studio/chat/cancel') {
    const result = controller.cancelConversation();
    json(res, 200, { ok: true, cancelled: result.cancelled, conversation: result.conversation, state: controller.state() });
    return;
  }

  if (url.pathname === '/api/studio/conversation/clear') {
    const conversation = controller.clearConversation();
    json(res, 200, { ok: true, conversation, state: controller.state() });
    return;
  }

  if (url.pathname === '/api/studio/selection') {
    const body = await readObjectBody(req, res);
    if (!body) return;
    const elementId = typeof body.elementId === 'string' && body.elementId ? body.elementId : null;
    const source = body.source === 'approved' || body.source === 'pending' ? body.source : null;
    const conversation = controller.setConversationSelection(elementId, source);
    json(res, 200, { ok: true, conversation });
    return;
  }

  if (url.pathname === '/api/studio/load') {
    const body = await readObjectBody(req, res);
    if (!body) return;
    if (typeof body.scenarioId === 'string') {
      const state = controller.loadBuiltIn(body.scenarioId);
      if (!state) {
        json(res, 404, { ok: false, error: 'Unknown built-in scenario.' });
        return;
      }
      json(res, 200, { ok: true, state });
      return;
    }
    const candidate = body.scenario !== undefined ? body.scenario : body;
    const outcome = controller.loadCustom(candidate);
    if (!outcome.ok) {
      json(res, 400, { ok: false, findings: outcome.findings, message: formatFindings(outcome.findings) });
      return;
    }
    json(res, 200, { ok: true, state: outcome.state });
    return;
  }

  if (url.pathname === '/api/studio/step') {
    const result = controller.stepForward();
    json(res, result.ok ? 200 : 409, result);
    return;
  }

  if (url.pathname === '/api/studio/run') {
    json(res, 200, { ok: true, state: controller.run() });
    return;
  }

  if (url.pathname === '/api/studio/reset') {
    json(res, 200, { ok: true, state: controller.reset() });
    return;
  }

  if (url.pathname === '/api/studio/patch/validate') {
    const body = await readObjectBody(req, res);
    if (!body) return;
    const parsed = validatePatchInput(body);
    if (!parsed.ok) {
      json(res, 200, { ok: false, findings: parsed.findings, message: formatFindings(parsed.findings) });
      return;
    }
    const validation = controller.validatePatch(parsed.step);
    json(res, 200, validation);
    return;
  }

  if (url.pathname === '/api/studio/patch') {
    const body = await readObjectBody(req, res);
    if (!body) return;
    const parsed = validatePatchInput(body);
    if (!parsed.ok) {
      json(res, 400, { ok: false, findings: parsed.findings, message: formatFindings(parsed.findings) });
      return;
    }
    respondInteractive(res, controller, parsed.step, 'Patch applied.');
    return;
  }

  if (url.pathname === '/api/studio/corrections/simulate') {
    const body = await readObjectBody(req, res);
    if (!body) return;
    const parsed = validatePatchInput(body);
    if (!parsed.ok) {
      json(res, 400, { ok: false, findings: parsed.findings, message: formatFindings(parsed.findings) });
      return;
    }
    const simulation = controller.simulatePatch(parsed.step);
    json(res, 200, {
      ok: simulation.ok,
      findings: simulation.findings,
      message: simulation.message,
      resultingDocument: simulation.resultingDocument,
      beforeSnapshot: simulation.beforeSnapshot,
      snapshot: simulation.snapshot,
      documentsPresent: {
        approved: simulation.documents.approved !== null,
        pending: simulation.documents.pending !== null,
      },
    });
    return;
  }

  if (url.pathname === '/api/studio/corrections/accept') {
    const body = await readObjectBody(req, res);
    if (!body) return;
    const patchRaw = isPlainObject(body.patch) ? body.patch : body;
    const parsed = validatePatchInput(patchRaw);
    if (!parsed.ok) {
      json(res, 400, { ok: false, findings: parsed.findings, message: formatFindings(parsed.findings) });
      return;
    }
    const acceptance = controller.acceptCorrection(parsed.step, body.baseline);
    json(res, acceptance.ok ? 200 : 409, acceptance);
    return;
  }

  if (url.pathname === '/api/studio/director') {
    const body = await readObjectBody(req, res);
    if (!body) return;
    const parsed = validateStudioStep({ ...body, kind: 'director' });
    if (!parsed.ok) {
      json(res, 400, { ok: false, findings: parsed.findings, message: formatFindings(parsed.findings) });
      return;
    }
    respondInteractive(res, controller, parsed.step);
    return;
  }

  if (url.pathname === '/api/studio/stage') {
    const body = await readObjectBody(req, res);
    if (!body) return;
    const parsed = validateStudioStep({ kind: 'stage', command: body.command });
    if (!parsed.ok) {
      json(res, 400, { ok: false, findings: parsed.findings, message: formatFindings(parsed.findings) });
      return;
    }
    respondInteractive(res, controller, parsed.step);
    return;
  }

  if (url.pathname === '/api/studio/rollover') {
    const body = await readObjectBody(req, res);
    if (!body) return;
    const currentGeneration = controller.state().snapshot.scope.sessionGeneration;
    const generation = body.generation !== undefined ? body.generation : currentGeneration + 1;
    const parsed = validateStudioStep({ kind: 'rollover', generation });
    if (!parsed.ok) {
      json(res, 400, { ok: false, findings: parsed.findings, message: formatFindings(parsed.findings) });
      return;
    }
    respondInteractive(res, controller, parsed.step);
    return;
  }

  if (url.pathname === '/api/studio/memory/save') {
    const body = await readObjectBody(req, res);
    if (!body) return;
    const result = await controller.saveVisualMemory({
      ...(typeof body.title === 'string' ? { title: body.title } : {}),
      ...(typeof body.tags === 'string' || Array.isArray(body.tags) ? { tags: body.tags as string | string[] } : {}),
      ...(body.newDrawing !== undefined ? { newDrawing: body.newDrawing === true } : {}),
    });
    json(res, result.ok ? 200 : 409, {
      ...result,
      message: result.ok
        ? `Saved "${result.drawingTitle ?? 'drawing'}" version ${result.version ?? '?'}${result.unchanged ? ' (unchanged)' : ''}.`
        : result.error ?? 'Visual memory save refused.',
    });
    return;
  }

  if (url.pathname === '/api/studio/memory/restore') {
    const body = await readObjectBody(req, res);
    if (!body) return;
    const result = await controller.restoreVisualMemory({
      ...(typeof body.recordId === 'string' && body.recordId ? { recordId: body.recordId } : {}),
      ...(typeof body.drawingId === 'string' && body.drawingId ? { drawingId: body.drawingId } : {}),
      ...(typeof body.version === 'number' && Number.isInteger(body.version) ? { version: body.version } : {}),
      ...(typeof body.query === 'string' && body.query.trim() ? { query: body.query.trim() } : {}),
    });
    json(res, result.ok ? 200 : 409, result);
    return;
  }

  if (url.pathname === '/api/studio/memory/metadata') {
    const body = await readObjectBody(req, res);
    if (!body) return;
    if (typeof body.drawingId !== 'string' || !body.drawingId) {
      json(res, 400, { ok: false, error: 'drawingId is required.' });
      return;
    }
    const result = await controller.updateVisualMemoryMetadata({
      drawingId: body.drawingId,
      ...(typeof body.title === 'string' ? { title: body.title } : {}),
      ...(typeof body.tags === 'string' || Array.isArray(body.tags) ? { tags: body.tags as string | string[] } : {}),
    });
    json(res, result.ok ? 200 : 409, result);
    return;
  }

  if (url.pathname === '/api/studio/memory/compare') {
    const body = await readObjectBody(req, res);
    if (!body) return;
    const result = await controller.compareVisualMemory({
      ...(typeof body.drawingId === 'string' && body.drawingId ? { drawingId: body.drawingId } : {}),
      ...(typeof body.recordId === 'string' && body.recordId ? { recordId: body.recordId } : {}),
    });
    json(res, result.ok ? 200 : 409, result);
    return;
  }

  if (url.pathname === '/api/studio/memory/delete') {
    const body = await readObjectBody(req, res);
    if (!body) return;
    const result = await controller.deleteVisualMemory({
      ...(typeof body.drawingId === 'string' && body.drawingId ? { drawingId: body.drawingId } : {}),
      ...(typeof body.recordId === 'string' && body.recordId ? { recordId: body.recordId } : {}),
    });
    json(res, result.ok ? 200 : 409, { ...result, message: result.ok ? 'Deleted saved visual memory.' : result.error ?? 'Delete refused.' });
    return;
  }

  json(res, 404, { error: 'Not found.' });
}

export function createCanvasStudioServer(controller = new CanvasStudioController()): { server: Server; controller: CanvasStudioController } {
  const server = createServer((req, res) => {
    void handleStudioRequest(req, res, controller).catch((error) => {
      console.error('Canvas Studio request failed:', error);
      if (!res.headersSent) json(res, 500, { error: 'Studio request failed.' });
      else res.end();
    });
  });
  return { server, controller };
}

export interface CanvasStudioServer {
  server: Server;
  controller: CanvasStudioController;
  port: number;
  host: '127.0.0.1';
  url: string;
  close: () => Promise<void>;
}

export async function startCanvasStudio(options: { port?: number; controller?: CanvasStudioController } = {}): Promise<CanvasStudioServer> {
  const controller = options.controller ?? new CanvasStudioController();
  const { server } = createCanvasStudioServer(controller);
  const port = options.port ?? DEFAULT_STUDIO_PORT;
  await new Promise<void>((resolveListen, rejectListen) => {
    const onError = (error: Error) => {
      server.off('listening', onListening);
      rejectListen(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolveListen();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  return {
    server,
    controller,
    port: actualPort,
    host: '127.0.0.1',
    url: `http://127.0.0.1:${actualPort}/studio`,
    close: () => new Promise<void>((resolveClose) => {
      server.close(() => resolveClose());
      server.closeAllConnections?.();
    }),
  };
}

function parseArgs(argv: string[]): { ok: true; port: number; help: boolean } | { ok: false; error: string } {
  let port = DEFAULT_STUDIO_PORT;
  let help = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--port') {
      const value = argv[index + 1];
      if (!value || !/^\d+$/.test(value)) return { ok: false, error: '--port requires an integer from 0 to 65535' };
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) return { ok: false, error: '--port requires an integer from 0 to 65535' };
      port = parsed;
      index += 1;
    } else {
      return { ok: false, error: `unknown argument: ${arg}` };
    }
  }
  return { ok: true, port, help };
}

function usage(): string {
  return [
    'Usage: node scripts/canvas-studio.ts [--port <number>]',
    '',
    'Starts the loopback-only StageMind Canvas Studio development workspace.',
    'The server binds 127.0.0.1 only and refuses non-loopback clients.',
    '',
    'Options:',
    `  --port <number>  TCP port on 127.0.0.1 (default: ${DEFAULT_STUDIO_PORT})`,
    '  --help           Show this help',
  ].join('\n');
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  if (!parsed.ok) {
    console.error(`canvas-studio: ${parsed.error}`);
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  if (parsed.help) {
    console.log(usage());
    return;
  }
  const studio = await startCanvasStudio({ port: parsed.port });
  console.log('StageMind Canvas Studio');
  console.log(`URL: ${studio.url}`);
  console.log('Loopback-only development workspace. Press Ctrl+C to stop.');
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error) => {
    console.error(`canvas-studio: unexpected failure: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
