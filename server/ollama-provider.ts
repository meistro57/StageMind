import {
  ProviderCancelledError,
  ProviderTimeoutError,
  combineSignals,
  isCancellationError,
  type AiProvider,
  type ConversationMessage,
  type ProviderChatRequest,
  type ProviderChatResponse,
  type ProviderModelInfo,
  type ProviderDiagnostics,
  type ProviderStatus,
  type ProviderUsage,
  type ToolCallRequest,
} from './ai-provider-types.ts';
import { DEFAULT_CONTEXT_TOKENS, DEFAULT_MAX_OUTPUT_TOKENS, DEFAULT_PROVIDER_TIMEOUT_MS } from './ai-provider-types.ts';
import { toOllamaToolDefinitions } from './show-tools.ts';

export const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';
export const DEFAULT_OLLAMA_MODEL = 'gpt-oss:20b';
export const DEFAULT_OLLAMA_THINKING = 'low' as const;
export const MAX_OLLAMA_NUM_PREDICT = 8192;

export interface OllamaProviderOptions {
  baseUrl?: string;
  defaultModel?: string;
  contextTokens?: number;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  statusTimeoutMs?: number;
  think?: 'low' | 'medium' | 'high' | boolean;
  maxMalformedToolCallRetries?: number;
}

interface OllamaTagModel {
  name?: unknown;
  model?: unknown;
  size?: unknown;
  remote_host?: unknown;
  remote_model?: unknown;
  details?: Record<string, unknown>;
  capabilities?: unknown;
}

interface OllamaShowResponse {
  capabilities?: unknown;
  details?: Record<string, unknown>;
  model_info?: Record<string, unknown>;
  thinking?: unknown;
  parameters?: unknown;
}

interface OllamaChatResponse {
  model?: unknown;
  message?: {
    role?: unknown;
    content?: unknown;
    thinking?: unknown;
    tool_calls?: unknown;
  };
  done?: unknown;
  done_reason?: unknown;
  total_duration?: unknown;
  load_duration?: unknown;
  prompt_eval_count?: unknown;
  prompt_eval_cache_count?: unknown;
  prompt_eval_duration?: unknown;
  eval_count?: unknown;
  eval_duration?: unknown;
}

function isLoopbackUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:') return false;
    const host = url.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

export function isLocalOllamaModelName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return false;
  if (/(^|[:/_-])cloud($|[:/_-])/i.test(trimmed)) return false;
  return true;
}

function normalizeBaseUrl(value: string | undefined): { url: string; valid: boolean } {
  const candidate = (value ?? DEFAULT_OLLAMA_URL).trim().replace(/\/+$/, '');
  if (!isLoopbackUrl(candidate)) return { url: candidate, valid: false };
  return { url: candidate, valid: true };
}

function knownCapabilities(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((entry): entry is string => typeof entry === 'string' && entry.length <= 40))].slice(0, 16);
}

function localModelInfo(tags: OllamaTagModel): ProviderModelInfo | null {
  const name = typeof tags.name === 'string' ? tags.name : typeof tags.model === 'string' ? tags.model : '';
  if (!name) return null;
  const remote = tags.remote_host !== undefined && tags.remote_host !== null && tags.remote_host !== ''
    || tags.remote_model !== undefined && tags.remote_model !== null && tags.remote_model !== '';
  const local = !remote && isLocalOllamaModelName(name);
  const capabilities = knownCapabilities(tags.capabilities);
  const toolsCapable = capabilities.includes('tools');
  const embeddingOnly = capabilities.includes('embedding') && !capabilities.includes('completion');
  const details = tags.details && typeof tags.details === 'object' ? tags.details : {};
  const contextLength = typeof details.context_length === 'number' && Number.isFinite(details.context_length)
    ? Math.trunc(details.context_length)
    : undefined;
  return {
    id: name,
    name,
    local,
    ...(typeof tags.size === 'number' && Number.isFinite(tags.size) ? { sizeBytes: Math.trunc(tags.size) } : {}),
    ...(typeof details.parameter_size === 'string' && details.parameter_size ? { parameterSize: details.parameter_size } : {}),
    ...(typeof details.quantization_level === 'string' && details.quantization_level ? { quantization: details.quantization_level } : {}),
    capabilities,
    toolsCapable,
    ...(contextLength !== undefined ? { contextLength } : {}),
    selectable: local && !embeddingOnly,
    ...(!local
      ? { reason: 'Cloud or remote-tagged models are not selectable; only local installed models are allowed.' }
      : embeddingOnly
        ? { reason: 'Embedding-only models cannot run chat or tool calls.' }
        : {}),
  };
}

function asMs(nanoseconds: unknown): number | undefined {
  return typeof nanoseconds === 'number' && Number.isFinite(nanoseconds) && nanoseconds >= 0
    ? Math.round(nanoseconds / 1_000_000)
    : undefined;
}

function toToolCallArgumentObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // Preserved as an empty object for the request; malformed response args are kept in the orchestrator.
    }
  }
  return {};
}

function toOllamaMessages(system: string, messages: ConversationMessage[]): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  if (system) out.push({ role: 'system', content: system });
  for (const message of messages) {
    if (message.role === 'system') continue;
    if (message.role === 'assistant') {
      const entry: Record<string, unknown> = { role: 'assistant', content: message.content ?? '' };
      if (message.toolCalls && message.toolCalls.length > 0) {
        entry.tool_calls = message.toolCalls.map((call) => ({
          function: {
            name: call.name,
            arguments: toToolCallArgumentObject(call.arguments),
          },
        }));
      }
      out.push(entry);
    } else if (message.role === 'tool') {
      out.push({ role: 'tool', content: message.content ?? '' });
    } else {
      out.push({ role: 'user', content: message.content ?? '' });
    }
  }
  return out;
}

function parseUsage(raw: OllamaChatResponse): ProviderUsage | undefined {
  const evalCount = typeof raw.eval_count === 'number' && Number.isFinite(raw.eval_count) ? raw.eval_count : undefined;
  const promptTokens = typeof raw.prompt_eval_count === 'number' && Number.isFinite(raw.prompt_eval_count) ? raw.prompt_eval_count : undefined;
  const evalDurationNs = typeof raw.eval_duration === 'number' && raw.eval_duration > 0 ? raw.eval_duration : undefined;
  const usage: ProviderUsage = {};
  if (promptTokens !== undefined) usage.promptTokens = promptTokens;
  if (evalCount !== undefined) usage.completionTokens = evalCount;
  if (promptTokens !== undefined && evalCount !== undefined) usage.totalTokens = promptTokens + evalCount;
  if (evalCount !== undefined && evalDurationNs !== undefined) usage.evalTokensPerSecond = Math.round((evalCount / (evalDurationNs / 1_000_000_000)) * 100) / 100;
  const load = asMs(raw.load_duration);
  if (load !== undefined) usage.loadDurationMs = load;
  const total = asMs(raw.total_duration);
  if (total !== undefined) usage.totalDurationMs = total;
  const prompt = asMs(raw.prompt_eval_duration);
  if (prompt !== undefined) usage.promptDurationMs = prompt;
  if (typeof raw.prompt_eval_cache_count === 'number' && Number.isFinite(raw.prompt_eval_cache_count))
    usage.cachedPromptTokens = raw.prompt_eval_cache_count;
  return Object.keys(usage).length > 0 ? usage : undefined;
}

export function createOllamaProvider(options: OllamaProviderOptions = {}): AiProvider {
  const fetchImpl = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const { url: baseUrl, valid: baseUrlValid } = normalizeBaseUrl(options.baseUrl ?? process.env.OLLAMA_HOST);
  const defaultModel = (options.defaultModel ?? process.env.OLLAMA_MODEL ?? DEFAULT_OLLAMA_MODEL).trim() || DEFAULT_OLLAMA_MODEL;
  const configuredContext = options.contextTokens ?? Number.parseInt(process.env.OLLAMA_NUM_CTX ?? '', 10);
  const contextTokens = Number.isInteger(configuredContext) && configuredContext >= 1024 && configuredContext <= 131072
    ? configuredContext
    : DEFAULT_CONTEXT_TOKENS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
  const statusTimeoutMs = options.statusTimeoutMs ?? 4000;
  const envThink = process.env.OLLAMA_THINK === 'low' || process.env.OLLAMA_THINK === 'medium' || process.env.OLLAMA_THINK === 'high'
    ? process.env.OLLAMA_THINK
    : process.env.OLLAMA_THINK === 'true'
      ? true
      : process.env.OLLAMA_THINK === 'false'
        ? false
        : undefined;
  const configuredThink = options.think ?? envThink;
  const showCache = new Map<string, { at: number; data: OllamaShowResponse | null }>();
  let callSequence = 0;

  async function fetchJson<T>(path: string, init: RequestInit, timeoutMsLocal: number, external?: AbortSignal): Promise<T> {
    const combined = combineSignals(external, timeoutMsLocal);
    try {
      const response = await fetchImpl(`${baseUrl}${path}`, { ...init, signal: combined.signal });
      if (!response.ok) {
        const bodyText = await response.text().catch(() => '');
        if (/error parsing tool call/i.test(bodyText)) {
          throw new Error('Ollama could not parse the local model\'s generated tool call (malformed tool-call JSON). Retry once, simplify the request, or lower the reasoning effort.');
        }
        const detail = bodyText.replace(/\s+/g, ' ').trim().slice(0, 200);
        throw new Error(`Ollama ${path} returned HTTP ${response.status}${detail ? `: ${detail}` : ''}.`);
      }
      return await response.json() as T;
    } catch (error) {
      if (combined.timedOut()) throw new ProviderTimeoutError(`Local Ollama ${path} timed out after ${timeoutMsLocal}ms.`);
      if (external?.aborted) throw new ProviderCancelledError('Generation cancelled.');
      if (isCancellationError(error)) throw error;
      throw error;
    } finally {
      combined.cleanup();
    }
  }

  async function fetchTags(timeoutMsLocal: number): Promise<OllamaTagModel[]> {
    const body = await fetchJson<{ models?: unknown }>('/api/tags', { method: 'GET' }, timeoutMsLocal);
    return Array.isArray(body.models) ? body.models.filter((entry): entry is OllamaTagModel => typeof entry === 'object' && entry !== null) : [];
  }

  async function fetchShow(model: string, timeoutMsLocal: number, refresh = false): Promise<OllamaShowResponse | null> {
    const cached = showCache.get(model);
    if (!refresh && cached && Date.now() - cached.at < 60_000) return cached.data;
    try {
      const data = await fetchJson<OllamaShowResponse>('/api/show', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model }),
      }, timeoutMsLocal);
      showCache.set(model, { at: Date.now(), data });
      return data;
    } catch {
      showCache.set(model, { at: Date.now(), data: null });
      return null;
    }
  }

  async function fetchRunning(timeoutMsLocal: number): Promise<Array<Record<string, unknown>>> {
    try {
      const body = await fetchJson<{ models?: unknown }>('/api/ps', { method: 'GET' }, timeoutMsLocal);
      if (!Array.isArray(body.models)) return [];
      return body.models.slice(0, 8).map((entry) => {
        const record = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {};
        const pick = (key: string) => (typeof record[key] === 'string' || typeof record[key] === 'number' ? record[key] : undefined);
        const out: Record<string, unknown> = {};
        for (const key of ['name', 'model', 'size', 'size_vram', 'context_length', 'digest', 'expires_at']) {
          const value = pick(key);
          if (value !== undefined) out[key] = value;
        }
        return out;
      });
    } catch {
      return [];
    }
  }

  async function inspectSelectedModel(model: string, refresh = false): Promise<{
    capabilities: string[];
    toolsCapable: boolean;
    thinking?: unknown;
    contextLength?: number;
    parameters?: string;
  } | null> {
    const show = await fetchShow(model, statusTimeoutMs, refresh);
    if (!show) return null;
    const capabilities = knownCapabilities(show.capabilities);
    const modelInfo = show.model_info && typeof show.model_info === 'object' ? show.model_info : {};
    let contextLength: number | undefined;
    for (const [key, value] of Object.entries(modelInfo)) {
      if (typeof value === 'number' && Number.isFinite(value) && /context_length$/i.test(key)) {
        contextLength = Math.max(contextLength ?? 0, Math.trunc(value));
      }
    }
    const details = show.details && typeof show.details === 'object' ? show.details : {};
    if (contextLength === undefined && typeof details.context_length === 'number' && Number.isFinite(details.context_length)) {
      contextLength = Math.trunc(details.context_length);
    }
    return {
      capabilities,
      toolsCapable: capabilities.includes('tools'),
      ...(show.thinking !== undefined ? { thinking: show.thinking } : {}),
      ...(contextLength !== undefined ? { contextLength } : {}),
      ...(typeof show.parameters === 'string' ? { parameters: show.parameters } : {}),
    };
  }

  const provider: AiProvider = {
    id: 'ollama',
    label: 'Local Ollama',
    kind: 'local',
    simulated: false,
    defaultModel,
    async validateModel(model: string) {
      if (!baseUrlValid) return { ok: false, error: 'Ollama base URL must be loopback HTTP.' };
      if (!isLocalOllamaModelName(model)) return { ok: false, error: 'Cloud-tagged models are not allowed for local Ollama.' };
      try {
        const tags = await fetchTags(statusTimeoutMs);
        const models = tags.map(localModelInfo).filter((entry): entry is ProviderModelInfo => entry !== null && entry.local);
        const found = models.find((entry) => entry.id === model);
        if (!found) return { ok: false, error: `Model ${model} is not installed locally. This adapter never downloads models.` };
        if (!found.selectable) return { ok: false, error: found.reason ?? 'That model is not selectable.' };
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : 'Ollama is unavailable.' };
      }
    },
    async status(statusOptions = {}): Promise<ProviderStatus> {
      const selectedModel = (statusOptions.model ?? defaultModel).trim() || defaultModel;
      const checkedAt = now();
      if (!baseUrlValid) {
        return {
          id: 'ollama',
          label: 'Local Ollama',
          kind: 'local',
          state: 'error',
          message: `Refusing non-loopback Ollama host. Use http://127.0.0.1:11434 (received ${baseUrl}).`,
          simulated: false,
          selectedModel,
          models: [],
          contextTokens,
          toolsCapable: false,
          lastCheckedAt: checkedAt,
        };
      }
      let tags: OllamaTagModel[];
      try {
        tags = await fetchTags(statusTimeoutMs);
      } catch (error) {
        return {
          id: 'ollama',
          label: 'Local Ollama',
          kind: 'local',
          state: 'unavailable',
          message: `Local Ollama is not reachable at ${baseUrl}. Start Ollama locally; no model was downloaded or process changed.`,
          simulated: false,
          selectedModel,
          models: [],
          contextTokens,
          toolsCapable: false,
          lastCheckedAt: checkedAt,
          error: error instanceof Error ? error.message : String(error),
        };
      }
      const models = tags
        .map(localModelInfo)
        .filter((entry): entry is ProviderModelInfo => entry !== null)
        .sort((left, right) => {
          if (left.selectable !== right.selectable) return left.selectable ? -1 : 1;
          if (left.toolsCapable !== right.toolsCapable) return left.toolsCapable ? -1 : 1;
          return left.id.localeCompare(right.id);
        });
      const localModels = models.filter((entry) => entry.local);
      const selected = localModels.find((entry) => entry.id === selectedModel);
      let capabilities = selected?.capabilities ?? [];
      let toolsCapable = selected?.toolsCapable ?? false;
      let contextLength = selected?.contextLength;
      let thinking: unknown;
      if (selected && isLocalOllamaModelName(selected.id)) {
        const shown = await inspectSelectedModel(selected.id, statusOptions.refresh === true);
        if (shown) {
          capabilities = shown.capabilities.length > 0 ? shown.capabilities : capabilities;
          toolsCapable = shown.toolsCapable || capabilities.includes('tools');
          contextLength = shown.contextLength ?? contextLength;
          thinking = shown.thinking;
          selected.capabilities = capabilities;
          selected.toolsCapable = toolsCapable;
          if (contextLength !== undefined) selected.contextLength = contextLength;
        }
      }
      const running = await fetchRunning(Math.min(statusTimeoutMs, 1500));
      if (!selected) {
        const cloudBlocked = !isLocalOllamaModelName(selectedModel);
        return {
          id: 'ollama',
          label: 'Local Ollama',
          kind: 'local',
          state: 'error',
          message: cloudBlocked
            ? `Model ${selectedModel} is cloud-tagged and blocked; only local installed models are selectable.`
            : `Model ${selectedModel} is not installed locally. Choose an installed model; this adapter never downloads models.`,
          simulated: false,
          selectedModel,
          models,
          contextTokens,
          toolsCapable: false,
          capabilities: [],
          lastCheckedAt: checkedAt,
          metadata: { baseUrl, running },
        };
      }
      if (!selected.selectable) {
        return {
          id: 'ollama',
          label: 'Local Ollama',
          kind: 'local',
          state: 'error',
          message: selected.reason ?? `Model ${selectedModel} cannot be used for chat.`,
          simulated: false,
          selectedModel,
          models,
          contextTokens,
          toolsCapable,
          capabilities,
          lastCheckedAt: checkedAt,
          metadata: { baseUrl, running, ...(thinking !== undefined ? { thinking } : {}) },
        };
      }
      return {
        id: 'ollama',
        label: 'Local Ollama',
        kind: 'local',
        state: 'connected',
        message: toolsCapable
          ? `Local Ollama connected. Model ${selectedModel} is installed and advertises tool calling. Context budget ${contextTokens} tokens.`
          : `Local Ollama connected, but model ${selectedModel} does not advertise tool calling. Canvas tools may be unavailable. Context budget ${contextTokens} tokens.`,
        simulated: false,
        selectedModel,
        models,
        contextTokens,
        toolsCapable,
        capabilities,
        lastCheckedAt: checkedAt,
        metadata: {
          baseUrl,
          running,
          ...(contextLength !== undefined ? { modelContextLength: contextLength } : {}),
          ...(thinking !== undefined ? { thinking } : {}),
        },
      };
    },
    async chat(request: ProviderChatRequest): Promise<ProviderChatResponse> {
      if (!baseUrlValid) throw new Error('Ollama base URL must be loopback HTTP.');
      const model = (request.model || defaultModel).trim() || defaultModel;
      if (!isLocalOllamaModelName(model)) throw new Error('Cloud-tagged models are not allowed for local Ollama.');
      const started = now();
      const ctxTokens = Number.isInteger(request.contextTokens) && request.contextTokens >= 1024
        ? request.contextTokens
        : contextTokens;
      const maxOutput = Number.isInteger(request.maxOutputTokens) && request.maxOutputTokens > 0
        ? Math.min(request.maxOutputTokens, MAX_OLLAMA_NUM_PREDICT)
        : DEFAULT_MAX_OUTPUT_TOKENS;
      let effectiveThink = configuredThink;
      if (effectiveThink === undefined) {
        const cachedShow = showCache.get(model);
        const cachedThinking = cachedShow?.data
          ? knownCapabilities(cachedShow.data.capabilities).includes('thinking')
            || (cachedShow.data.thinking !== undefined && cachedShow.data.thinking !== null)
          : undefined;
        if (cachedThinking === true || (cachedThinking === undefined && /gpt-oss/i.test(model))) {
          effectiveThink = DEFAULT_OLLAMA_THINKING;
        }
      }
      const body: Record<string, unknown> = {
        model,
        messages: toOllamaMessages(request.system, request.messages),
        tools: toOllamaToolDefinitions(),
        stream: false,
        options: {
          num_ctx: ctxTokens,
          num_predict: maxOutput,
        },
      };
      if (effectiveThink !== undefined) body.think = effectiveThink;
      const chatRequest = {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      };
      let response: OllamaChatResponse;
      const malformedRetryLimit = Number.isInteger(options.maxMalformedToolCallRetries)
        ? Math.max(0, Math.min(options.maxMalformedToolCallRetries as number, 2))
        : 1;
      let malformedAttempts = 0;
      while (true) {
        try {
          response = await fetchJson<OllamaChatResponse>('/api/chat', chatRequest, request.timeoutMs || timeoutMs, request.signal);
          break;
        } catch (error) {
          if (
            error instanceof Error
            && /malformed tool-call JSON/i.test(error.message)
            && !request.signal?.aborted
            && malformedAttempts < malformedRetryLimit
          ) {
            malformedAttempts += 1;
            continue;
          }
          throw error;
        }
      }
      const latencyMs = Math.max(0, now() - started);
      const message = response.message && typeof response.message === 'object' ? response.message : {};
      const text = typeof message.content === 'string' ? message.content : '';
      const toolCalls: ToolCallRequest[] = [];
      if (Array.isArray(message.tool_calls)) {
        for (const entry of message.tool_calls.slice(0, 16)) {
          if (!entry || typeof entry !== 'object') continue;
          const record = entry as Record<string, unknown>;
          const fn = record.function && typeof record.function === 'object' ? record.function as Record<string, unknown> : {};
          const name = typeof fn.name === 'string' ? fn.name : '';
          if (!name) continue;
          callSequence += 1;
          const rawArgs = fn.arguments;
          const argumentText = typeof rawArgs === 'string'
            ? rawArgs
            : rawArgs && typeof rawArgs === 'object'
              ? JSON.stringify(rawArgs)
              : '{}';
          toolCalls.push({
            id: typeof record.id === 'string' && record.id ? record.id : `ollama_call_${callSequence}`,
            name,
            arguments: argumentText,
          });
        }
      }
      const usage = parseUsage(response);
      const finishReason = typeof response.done_reason === 'string' ? response.done_reason : response.done === true ? 'stop' : 'complete';
      const diagnostics: ProviderDiagnostics = {
        doneReason: finishReason,
        ...(typeof response.eval_count === 'number' && Number.isFinite(response.eval_count) ? { evalCount: response.eval_count } : {}),
        ...(typeof response.prompt_eval_count === 'number' && Number.isFinite(response.prompt_eval_count) ? { promptEvalCount: response.prompt_eval_count } : {}),
        visibleContentLength: text.length,
        toolCallCount: toolCalls.length,
        thinkingPresent: typeof message.thinking === 'string' && message.thinking.length > 0,
        ...(typeof message.thinking === 'string' ? { thinkingLength: message.thinking.length } : {}),
        effectiveOptions: {
          think: effectiveThink ?? null,
          numCtx: ctxTokens,
          numPredict: maxOutput,
        },
      };
      return {
        model: typeof response.model === 'string' && response.model ? response.model : model,
        text,
        toolCalls,
        ...(usage ? { usage } : {}),
        finishReason,
        latencyMs,
        simulated: false,
        diagnostics,
      };
    },
  };
  return provider;
}
