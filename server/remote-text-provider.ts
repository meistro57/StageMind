import {
  ProviderCancelledError,
  ProviderTimeoutError,
  combineSignals,
  isCancellationError,
  type AiProvider,
  type ConversationMessage,
  type ProviderChatRequest,
  type ProviderChatResponse,
  type ProviderStatus,
  type ProviderUsage,
  type ToolCallRequest,
} from './ai-provider-types.ts';
import { DEFAULT_MAX_OUTPUT_TOKENS, DEFAULT_PROVIDER_TIMEOUT_MS } from './ai-provider-types.ts';
import { toResponsesToolDefinitions } from './show-tools.ts';
import { OFFICIAL_BASE_URL } from './openai.ts';

export const DEFAULT_REMOTE_TEXT_MODEL = 'gpt-5.4-mini';
const MODEL_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export interface RemoteTextProviderOptions {
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

interface ResponsesApiItem {
  type?: unknown;
  role?: unknown;
  content?: unknown;
  call_id?: unknown;
  name?: unknown;
  arguments?: unknown;
}

interface ResponsesApiResponse {
  id?: unknown;
  model?: unknown;
  output?: unknown;
  output_text?: unknown;
  usage?: {
    input_tokens?: unknown;
    output_tokens?: unknown;
    total_tokens?: unknown;
  };
  error?: unknown;
  incomplete_details?: unknown;
}

function transformMessages(messages: ConversationMessage[]): Array<Record<string, unknown>> {
  const input: Array<Record<string, unknown>> = [];
  const declaredCallIds = new Set<string>();
  for (const message of messages) {
    if (message.role === 'system') continue;
    if (message.role === 'user') {
      input.push({ role: 'user', content: message.content });
      continue;
    }
    if (message.role === 'assistant') {
      if (message.content && message.content.trim() !== '') {
        input.push({
          type: 'message',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: message.content }],
        });
      }
      for (const call of message.toolCalls ?? []) {
        declaredCallIds.add(call.id);
        input.push({
          type: 'function_call',
          call_id: call.id,
          name: call.name,
          arguments: call.arguments,
        });
      }
      continue;
    }
    if (message.role === 'tool') {
      const callId = message.toolCallId ?? '';
      if (!callId || !declaredCallIds.has(callId)) continue;
      input.push({
        type: 'function_call_output',
        call_id: callId,
        output: message.content,
      });
    }
  }
  return input;
}

function parseOutput(response: ResponsesApiResponse): { text: string; toolCalls: ToolCallRequest[] } {
  let text = typeof response.output_text === 'string' ? response.output_text : '';
  const toolCalls: ToolCallRequest[] = [];
  if (Array.isArray(response.output)) {
    for (const rawItem of response.output.slice(0, 40)) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const item = rawItem as ResponsesApiItem;
      if (item.type === 'message' && Array.isArray(item.content)) {
        for (const rawContent of item.content.slice(0, 20)) {
          if (!rawContent || typeof rawContent !== 'object') continue;
          const content = rawContent as Record<string, unknown>;
          if (content.type === 'output_text' && typeof content.text === 'string') {
            text += content.text;
          }
        }
      } else if (item.type === 'function_call') {
        if (typeof item.name !== 'string' || !item.name) continue;
        const callId = typeof item.call_id === 'string' && item.call_id ? item.call_id : `remote_call_${toolCalls.length + 1}`;
        const args = typeof item.arguments === 'string'
          ? item.arguments
          : item.arguments && typeof item.arguments === 'object'
            ? JSON.stringify(item.arguments)
            : '{}';
        toolCalls.push({ id: callId, name: item.name, arguments: args });
      }
    }
  }
  return { text: text.trim(), toolCalls };
}

function parseUsage(response: ResponsesApiResponse): ProviderUsage | undefined {
  if (!response.usage || typeof response.usage !== 'object') return undefined;
  const input = typeof response.usage.input_tokens === 'number' ? response.usage.input_tokens : undefined;
  const output = typeof response.usage.output_tokens === 'number' ? response.usage.output_tokens : undefined;
  const total = typeof response.usage.total_tokens === 'number' ? response.usage.total_tokens : undefined;
  const usage: ProviderUsage = {};
  if (input !== undefined) usage.promptTokens = input;
  if (output !== undefined) usage.completionTokens = output;
  if (total !== undefined) usage.totalTokens = total;
  return Object.keys(usage).length > 0 ? usage : undefined;
}

export function createRemoteTextProvider(options: RemoteTextProviderOptions = {}): AiProvider {
  const apiKey = (options.apiKey ?? process.env.TEXT_PROVIDER_API_KEY ?? process.env.OPENAI_API_KEY ?? '').trim();
  const defaultModel = (options.model ?? process.env.TEXT_PROVIDER_MODEL ?? process.env.OPENAI_BACKEND_MODEL ?? DEFAULT_REMOTE_TEXT_MODEL).trim() || DEFAULT_REMOTE_TEXT_MODEL;
  const baseUrl = (options.baseUrl ?? OFFICIAL_BASE_URL).replace(/\/+$/, '');
  const fetchImpl = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
  let lastState: ProviderStatus['state'] = apiKey ? 'ready' : 'not-configured';
  let lastError: string | undefined;
  let lastLatencyMs: number | undefined;
  let lastCheckedAt: number | undefined;
  let lastUsage: ProviderUsage | undefined;

  async function status(): Promise<ProviderStatus> {
    const configured = Boolean(apiKey) && MODEL_ID.test(defaultModel);
    const state: ProviderStatus['state'] = !apiKey
      ? 'not-configured'
      : !MODEL_ID.test(defaultModel)
        ? 'error'
        : lastState === 'connected' || lastState === 'error'
          ? lastState
          : 'ready';
    const message = !apiKey
      ? 'Remote text provider is not configured. Set TEXT_PROVIDER_API_KEY (or OPENAI_API_KEY) on the server; keys never reach the browser.'
      : !MODEL_ID.test(defaultModel)
        ? 'The configured remote text model ID is invalid.'
        : state === 'connected'
          ? `Remote text provider connected on the server for model ${defaultModel}.`
          : state === 'error'
            ? `Remote text provider last request failed: ${lastError ?? 'unknown error'}.`
            : `Remote text provider is configured server-side for model ${defaultModel}. No request is sent until you send a message.`;
    return {
      id: 'remote',
      label: 'Remote Text Provider',
      kind: 'remote',
      state,
      message,
      simulated: false,
      selectedModel: defaultModel,
      models: MODEL_ID.test(defaultModel)
        ? [{
            id: defaultModel,
            name: defaultModel,
            local: false,
            capabilities: ['text', 'tools'],
            toolsCapable: true,
            selectable: configured,
            ...(configured ? {} : { reason: 'Server-side credential is not configured.' }),
          }]
        : [],
      contextTokens: undefined,
      toolsCapable: configured,
      capabilities: configured ? ['text', 'tools'] : [],
      ...(lastCheckedAt !== undefined ? { lastCheckedAt } : {}),
      ...(lastError && state === 'error' ? { error: lastError } : {}),
      metadata: {
        credentialHandling: 'server-side',
        configured,
        ...(lastLatencyMs !== undefined ? { lastLatencyMs } : {}),
        ...(lastUsage ? { lastUsage } : {}),
      },
    };
  }

  return {
    id: 'remote',
    label: 'Remote Text Provider',
    kind: 'remote',
    simulated: false,
    defaultModel,
    async validateModel(model: string) {
      if (!MODEL_ID.test(model)) return { ok: false, error: 'Model id is invalid.' };
      // Credential readiness is reported explicitly by status()/chat(); selecting
      // the provider is allowed so its not-configured state is visible.
      return { ok: true };
    },
    status,
    async chat(request: ProviderChatRequest): Promise<ProviderChatResponse> {
      if (!apiKey) {
        lastState = 'not-configured';
        throw new Error('Remote text provider is not configured on the server.');
      }
      const model = (request.model || defaultModel).trim() || defaultModel;
      if (!MODEL_ID.test(model)) throw new Error('Invalid remote text model id.');
      const combined = combineSignals(request.signal, request.timeoutMs || timeoutMs);
      const started = now();
      lastCheckedAt = started;
      try {
        let response: Response;
        try {
          response = await fetchImpl(`${baseUrl}/responses`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
              model,
              instructions: request.system,
              input: transformMessages(request.messages),
              tools: toResponsesToolDefinitions(),
              tool_choice: 'auto',
              parallel_tool_calls: false,
              max_output_tokens: Math.max(16, Math.min(request.maxOutputTokens || DEFAULT_MAX_OUTPUT_TOKENS, 4096)),
              store: false,
            }),
            signal: combined.signal,
          });
        } catch (error) {
          if (combined.timedOut()) throw new ProviderTimeoutError(`Remote text provider timed out after ${request.timeoutMs || timeoutMs}ms.`);
          if (request.signal?.aborted) throw new ProviderCancelledError('Generation cancelled.');
          if (isCancellationError(error)) throw error;
          throw new Error('Remote text provider could not be reached.');
        }
        if (!response.ok) {
          let detail = '';
          try {
            const raw = await response.text();
            const parsed = JSON.parse(raw) as { error?: { message?: unknown; code?: unknown } };
            if (typeof parsed?.error?.message === 'string') detail = parsed.error.message.replace(/sk-[A-Za-z0-9_-]+/g, '[redacted]').slice(0, 180);
            else if (typeof parsed?.error?.code === 'string') detail = parsed.error.code.slice(0, 80);
          } catch {
            detail = '';
          }
          throw new Error(`Remote text provider returned HTTP ${response.status}${detail ? `: ${detail}` : ''}.`);
        }
        let body: ResponsesApiResponse;
        try {
          body = await response.json() as ResponsesApiResponse;
        } catch {
          throw new Error('Remote text provider returned an unreadable response.');
        }
        const parsedOutput = parseOutput(body);
        const usage = parseUsage(body);
        const latencyMs = Math.max(0, now() - started);
        lastState = 'connected';
        lastError = undefined;
        lastLatencyMs = latencyMs;
        lastUsage = usage;
        lastCheckedAt = now();
        return {
          model: typeof body.model === 'string' && body.model ? body.model : model,
          text: parsedOutput.text,
          toolCalls: parsedOutput.toolCalls,
          ...(usage ? { usage } : {}),
          latencyMs,
          simulated: false,
          finishReason: typeof body.incomplete_details === 'object' && body.incomplete_details ? 'incomplete' : 'stop',
        };
      } catch (error) {
        if (!isCancellationError(error)) {
          lastState = 'error';
          lastError = error instanceof Error ? error.message : String(error);
          lastCheckedAt = now();
        }
        throw error;
      } finally {
        combined.cleanup();
      }
    },
  };
}
