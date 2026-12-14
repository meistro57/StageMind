export interface ToolCallRequest {
  id: string;
  name: string;
  arguments: string;
}

export interface ConversationMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCalls?: ToolCallRequest[];
  toolCallId?: string;
  name?: string;
}

export interface ProviderUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  evalTokensPerSecond?: number;
  loadDurationMs?: number;
  totalDurationMs?: number;
  firstTokenLatencyMs?: number;
  promptDurationMs?: number;
  cachedPromptTokens?: number;
}

export interface ProviderModelInfo {
  id: string;
  name: string;
  local: boolean;
  sizeBytes?: number;
  parameterSize?: string;
  quantization?: string;
  capabilities: string[];
  toolsCapable: boolean;
  contextLength?: number;
  selectable: boolean;
  reason?: string;
}

export type ProviderState = 'ready' | 'connected' | 'unavailable' | 'not-configured' | 'error';

export interface ProviderChatRequest {
  model: string;
  system: string;
  messages: ConversationMessage[];
  tools: unknown[];
  signal?: AbortSignal;
  maxOutputTokens: number;
  contextTokens: number;
  timeoutMs: number;
  /** Simulator-only structured context; real providers receive the system text. */
  simulatorContext?: unknown;
}

export interface ProviderDiagnostics {
  doneReason?: string;
  evalCount?: number;
  promptEvalCount?: number;
  visibleContentLength?: number;
  toolCallCount?: number;
  thinkingPresent?: boolean;
  thinkingLength?: number;
  effectiveOptions?: {
    think?: string | boolean | null;
    numCtx?: number;
    numPredict?: number;
  };
}

export interface ProviderChatResponse {
  model: string;
  text: string;
  toolCalls: ToolCallRequest[];
  usage?: ProviderUsage;
  simulated?: boolean;
  finishReason?: string;
  latencyMs?: number;
  diagnostics?: ProviderDiagnostics;
}

export interface ProviderStatus {
  id: string;
  label: string;
  kind: 'simulated' | 'local' | 'remote' | 'live';
  state: ProviderState;
  message: string;
  simulated: boolean;
  selectedModel: string;
  models: ProviderModelInfo[];
  contextTokens?: number;
  toolsCapable?: boolean;
  capabilities?: string[];
  lastCheckedAt?: number;
  error?: string;
  metadata?: Record<string, unknown>;
}

export interface AiProvider {
  readonly id: 'simulator' | 'ollama' | 'remote';
  readonly label: string;
  readonly kind: 'simulated' | 'local' | 'remote' | 'live';
  readonly simulated: boolean;
  readonly defaultModel: string;
  status(options?: { refresh?: boolean; model?: string }): Promise<ProviderStatus>;
  validateModel?(model: string): Promise<{ ok: boolean; error?: string }>;
  chat(request: ProviderChatRequest): Promise<ProviderChatResponse>;
}

export const DEFAULT_CONTEXT_TOKENS = 8192;
export const DEFAULT_MAX_OUTPUT_TOKENS = 4096;
export const DEFAULT_PROVIDER_TIMEOUT_MS = 90_000;
export const MAX_TOOL_LOOPS = 5;
export const MAX_TOOL_CALLS_PER_TURN = 6;
export const MAX_HISTORY_MESSAGES = 40;

export class ProviderCancelledError extends Error {
  constructor(message = 'Generation cancelled.') {
    super(message);
    this.name = 'ProviderCancelledError';
  }
}

export class ProviderTimeoutError extends Error {
  constructor(message = 'Provider request timed out.') {
    super(message);
    this.name = 'ProviderTimeoutError';
  }
}

function isAbortError(error: unknown): boolean {
  const name = String((error as { name?: unknown })?.name ?? '');
  return name === 'AbortError' || name === 'TimeoutError' || name === 'ProviderCancelledError';
}

export function isCancellationError(error: unknown): boolean {
  return isAbortError(error) || error instanceof ProviderCancelledError;
}

export function combineSignals(external: AbortSignal | undefined, timeoutMs: number): { signal: AbortSignal; cleanup: () => void; timedOut: () => boolean } {
  const controller = new AbortController();
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  let didTimeout = false;
  const onAbort = () => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener('abort', onAbort, { once: true });
  }
  if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
    timeoutHandle = setTimeout(() => {
      didTimeout = true;
      controller.abort();
    }, timeoutMs);
    (timeoutHandle as { unref?: () => void }).unref?.();
  }
  return {
    signal: controller.signal,
    timedOut: () => didTimeout,
    cleanup: () => {
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
      if (external) external.removeEventListener('abort', onAbort);
    },
  };
}
