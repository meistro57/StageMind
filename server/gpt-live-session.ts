import { randomBytes } from 'node:crypto';
import {
  EVENTS,
  SHOW_TOOLS_BACKEND_INSTRUCTIONS,
  responseCreateEvent,
  DEFAULT_GPT_LIVE_MODEL,
  effectiveSpeechEagerness,
  isSpeechEagerness,
  type LiveAssistantEvent,
  type SpeechEagerness,
} from './protocol.ts';
export { DEFAULT_GPT_LIVE_MODEL };
import {
  SHOW_TOOL_DEFINITIONS,
  SHOW_TOOL_NAMES,
  toResponsesToolDefinitions,
  type ShowToolDispatchInput,
  type ShowToolRegistry,
  type ShowToolResult,
} from './show-tools.ts';
import {
  createLiveVoiceToolAdapter,
  type LiveVoiceAdapterOptions,
} from './live-voice-tools.ts';
import type { LiveSafety, LiveScope } from './live-visual.ts';
import {
  analyzeInputLevels,
  createAudioInputTracker,
  createVoiceActivityDetector,
  decodePcm16Base64,
  newCaptureId,
  normalizeMicrophoneStartConfig,
  PCM_INPUT_CHANNELS,
  PCM_INPUT_SAMPLE_RATE,
  type AudioInputSnapshot,
  type MicrophoneMode,
  type MicrophonePermission,
  type MicrophoneStartConfig,
  type VoiceActivityResult,
} from './audio-input.ts';

export const GPT_LIVE_WS_URL = 'wss://api.openai.com/v1/live/sessions';
export const DEFAULT_GPT_LIVE_BACKEND_MODEL = 'gpt-5.4-mini';
export const DEFAULT_GPT_LIVE_VOICE = 'halo';
export const GPT_LIVE_AUDIO_FORMAT = { type: 'audio/pcm', rate: 24000 } as const;
export const GPT_LIVE_PRICING = {
  source: 'https://developers.openai.com/api/docs/pricing.md',
  liveActiveUsdPerMinute: 0.05,
  // Video is documented for Slice B/planning only; Slice A never transmits it.
  liveVideoUsdPerMinute: 0.07,
  liveStandbyUsdPerMinute: 0.02,
  backend: { inputUsdPerMillion: 0.75, cachedInputUsdPerMillion: 0.075, outputUsdPerMillion: 4.5 },
} as const;

const MAX_MESSAGE_CHARS = 4000;
const MAX_MESSAGES = 60;
const MAX_TOOL_ACTIVITY = 80;
// 30 MiB of PCM16 at 24 kHz covers the 600-second maximum session duration.
// The previous 960,000-byte bound silently truncated anything over 20 seconds.
const MAX_AUDIO_BYTES_DEFAULT = 30 * 1024 * 1024;
const SILENT_CHUNK_BYTES_DEFAULT = 4800;
const SOCKET_OPEN = 1;

export type GptLiveStatus = 'disconnected' | 'connecting' | 'connected' | 'closing' | 'error';

export interface LiveSocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: any) => void): void;
}

export interface GptLiveContext {
  deps: import('./show-tools.ts').ShowToolDeps;
  scope: LiveScope;
  safety: LiveSafety;
}

export interface GptLiveToolActivity {
  id: number;
  turnId: string;
  callId: string;
  tool: string;
  ok: boolean;
  status: string;
  code?: string;
  summary: string;
  argumentsPreview: string;
  durationMs: number;
  requestId?: string;
  baseRevision?: number;
  approvedRevision?: number;
  pendingRevision?: number | null;
  direct?: boolean;
  approvalRequired?: boolean;
  affectedIds?: string[];
  inspectionSource?: 'approved' | 'pending';
  inspectionRevision?: number | null;
  findingCodes?: string[];
  timestamp: number;
}

export interface GptLiveMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: number;
  turnId?: string;
  transcript?: string;
  audioBytes?: number;
  audioChunks?: number;
  nonSilentAudioChunks?: number;
  latencyMs?: number;
  error?: boolean;
}

export interface GptLiveUsage {
  liveSeconds: number | null;
  liveWallSeconds: number | null;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedInputTokens: number;
  responses: number;
  estimatedCostUsd: {
    liveDuration: number | null;
    backendTokens: number | null;
    total: number | null;
    estimateLabel: 'estimated';
  };
}

export interface GptLiveState {
  status: GptLiveStatus;
  model: string;
  backendModel: string;
  voice: string;
  speechEagerness: SpeechEagerness | null;
  sessionId: string | null;
  configured: boolean;
  generation: number | null;
  connectedAt: number | null;
  lastActivityAt: number | null;
  lastError: string | null;
  closeReason: string | null;
  sessionClosed: boolean;
  closeUsage: Record<string, unknown> | null;
  terminatedAt: number | null;
  turnInFlight: boolean;
  messages: GptLiveMessage[];
  toolActivity: GptLiveToolActivity[];
  usage: GptLiveUsage;
  metrics: {
    connectLatencyMs: number | null;
    firstResponseLatencyMs: number | null;
    lastMessageLatencyMs: number | null;
    lastToolRoundTripMs: number | null;
    averageToolRoundTripMs: number | null;
    maxToolRoundTripMs: number | null;
    lastAudioResponseLatencyMs: number | null;
    lastDrawingGenerationMs: number | null;
  };
  audio: {
    format: string;
    rate: number;
    lastChunkCount: number;
    lastBytes: number;
    lastNonSilentChunks: number;
    lastTranscript: string;
    lastLatencyMs: number | null;
    lastResponseCompletedAt: number | null;
    lastAudioCompletedAt: number | null;
    lastAudioDurationMs: number;
    lastAudioDroppedChunks: number;
  };
  audioInput: GptLiveAudioInputState;
  voiceSession: GptLiveVoiceState;
  counters: {
    events: number;
    responseCreated: number;
    responseCompleted: number;
    functionCalls: number;
    toolResults: number;
    audioChunks: number;
    audioChunksDropped: number;
    errors: number;
  };
  delegations: {
    requests: number;
    results: number;
    failures: number;
    lastTarget: string | null;
    lastDelegationId: string | null;
    lastAt: number | null;
  };
}

export interface GptLiveAudioInputState {
  active: boolean;
  transmitting: boolean;
  muted: boolean;
  captureId: string | null;
  startedAt: number | null;
  stoppedAt: number | null;
  stoppedReason: string | null;
  mode: MicrophoneMode;
  gain: number;
  permission: MicrophonePermission;
  deviceSelected: boolean;
  deviceLabel: string | null;
  sampleRate: number;
  channels: number;
  browserSampleRate: number | null;
  constraints: {
    echoCancellation: boolean;
    noiseSuppression: boolean;
    autoGainControl: boolean;
  };
  transport: 'browser-pcm16-http';
  metrics: AudioInputSnapshot;
  vad: {
    active: boolean;
    speechStarts: number;
    speechEnds: number;
    lastEvent: 'speech-start' | 'speech-end' | null;
    lastEventAt: number | null;
    speechActiveMs: number;
  };
}

export interface GptLiveVoiceState {
  outputActive: boolean;
  thinking: boolean;
  activeResponseId: string | null;
  interrupted: boolean;
  interruptionCount: number;
  lastInterruptionReason: string | null;
  lastInputTranscript: string;
  lastOutputTranscript: string;
  inputToOutputLatencyMs: number | null;
  outputChunks: number;
  outputBytes: number;
  firstInputAt: number | null;
  firstOutputAudioAt: number | null;
}

export type GptLiveVoiceEvent =
  | { type: 'input-started'; captureId: string; at: number }
  | { type: 'input-stopped'; reason: string; at: number }
  | { type: 'input-transcript'; role: 'user'; delta?: string; text?: string; done: boolean; at: number }
  | { type: 'output-transcript'; role: 'assistant'; responseId: string | null; delta?: string; text?: string; done: boolean; at: number }
  | { type: 'output-start'; responseId: string | null; at: number }
  | { type: 'output-chunk'; responseId: string | null; seq: number; delta: string; bytes: number; nonSilent: boolean; at: number }
  | { type: 'output-end'; responseId: string | null; audio: GptLiveAudioResult; at: number }
  | { type: 'output-interrupted'; responseId: string | null; reason: string; at: number }
  | { type: 'interrupted'; reason: string; responseId: string | null; at: number };

export interface GptLiveAudioInputAppendResult {
  ok: boolean;
  error?: string;
  code?: string;
  bytes?: number;
  durationMs?: number;
  speech?: boolean;
  speechStart?: boolean;
  speechEnd?: boolean;
  bargeIn?: boolean;
  state: GptLiveState;
}

export interface GptLiveAudioInputStartResult {
  ok: boolean;
  error?: string;
  code?: string;
  captureId?: string;
  state: GptLiveState;
}

export interface GptLiveAudioResult {
  format: 'audio/pcm';
  rate: number;
  chunks: string[];
  bytes: number;
  nonSilentChunks: number;
  peak: number;
  rms: number;
  transcript: string;
  latencyMs: number;
  timedOut: boolean;
  cancelled: boolean;
}

export interface GptLiveSendResult {
  ok: boolean;
  busy?: boolean;
  error?: string;
  reply: string;
  toolCalls: number;
  tools: GptLiveToolActivity[];
  turnUsage: {
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens: number;
    responses: number;
  };
  usage: GptLiveUsage;
  audio: GptLiveAudioResult | null;
  latencyMs: number;
  state: GptLiveState;
}

export interface GptLiveSessionOptions {
  apiKey?: string | (() => string | undefined);
  liveModel?: string;
  backendModel?: string;
  voice?: string;
  speechEagerness?: SpeechEagerness;
  registry: ShowToolRegistry;
  resolveContext: () => GptLiveContext;
  beforeConnect?: () => void | Promise<void>;
  dispatch?: (input: ShowToolDispatchInput) => ShowToolResult;
  onToolResult?: (info: { callId: string; name: string; ok: boolean; code?: string; durationMs: number }) => void;
  createSocket?: (url: string, options: { headers: Record<string, string> }) => LiveSocketLike;
  now?: () => number;
  connectTimeoutMs?: number;
  messageTimeoutMs?: number;
  audioTimeoutMs?: number;
  terminateTimeoutMs?: number;
  silentFrameCount?: number;
  silentFrameIntervalMs?: number;
  silentFrameBytes?: number;
  defaultSpeak?: boolean;
  maxAudioBytes?: number;
  speakQuietMs?: number;
  audioDone?: boolean;
  voiceOutputQuietMs?: number;
  onVoiceEvent?: (event: GptLiveVoiceEvent) => void;
}

export interface GptLiveSpeechChunkInfo {
  turnId: string;
  seq: number;
  delta: string;
  bytes: number;
  nonSilent: boolean;
}

export interface GptLiveSendOptions {
  speak?: boolean;
  timeoutMs?: number;
  onSpeechChunk?: (info: GptLiveSpeechChunkInfo) => void;
  onSpeechComplete?: (audio: GptLiveAudioResult) => void;
  onSpeechAbort?: (reason: string) => void;
}

export interface GptLiveSession {
  state(): GptLiveState;
  isConfigured(): boolean;
  connect(): Promise<{ ok: boolean; error?: string; state: GptLiveState }>;
  disconnect(): Promise<{ ok: boolean; state: GptLiveState }>;
  terminate(): Promise<{ ok: boolean; error?: string; state: GptLiveState }>;
  interruptSpeech(reason?: string): boolean;
  sendMessage(text: string, options?: GptLiveSendOptions): Promise<GptLiveSendResult>;
  startAudioInput(config?: unknown): GptLiveAudioInputStartResult;
  appendAudioInput(chunk: unknown, meta?: { seq?: number; captureId?: string; sampleRate?: number; channels?: number; muted?: boolean }): GptLiveAudioInputAppendResult;
  stopAudioInput(reason?: string): { ok: boolean; state: GptLiveState };
  setAudioInputMuted(muted: boolean): { ok: boolean; error?: string; muted?: boolean; state: GptLiveState };
  resetConversation(): void;
}

interface TurnUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  responses: number;
}

interface SpeakAccumulator {
  startedAt: number;
  transcript: string;
  chunks: string[];
  bytes: number;
  nonSilent: number;
  peak: number;
  squaredSum: number;
  sampleCount: number;
  firstNonSilentAt: number | null;
  thinkingAck: boolean;
  timedOut: boolean;
  cancelled: boolean;
  audioDone: boolean;
  transcriptDone: boolean;
  quietTimer: ReturnType<typeof setTimeout> | null;
}

interface VoiceOutputAccumulator {
  responseId: string | null;
  startedAt: number;
  firstNonSilentAt: number | null;
  transcript: string;
  chunks: string[];
  bytes: number;
  nonSilent: number;
  peak: number;
  squaredSum: number;
  sampleCount: number;
  seq: number;
  audioDone: boolean;
  transcriptDone: boolean;
  interrupted: boolean;
  finished: boolean;
  quietTimer: ReturnType<typeof setTimeout> | null;
}

interface ActiveTurn {
  id: string;
  text: string;
  startedAt: number;
  speakRequested: boolean;
  onSpeechChunk: ((info: GptLiveSpeechChunkInfo) => void) | null;
  onSpeechComplete: ((audio: GptLiveAudioResult) => void) | null;
  onSpeechAbort: ((reason: string) => void) | null;
  speechChunkSeq: number;
  resolve: (value: {
    reply: string;
    tools: GptLiveToolActivity[];
    toolCalls: number;
    turnUsage: TurnUsage;
    audio: GptLiveAudioResult | null;
  }) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
  speakTimer: ReturnType<typeof setTimeout> | null;
  speakInterval: ReturnType<typeof setInterval> | null;
  speakResult: GptLiveAudioResult | null;
  backendDone: boolean;
  responseTexts: Map<string, string>;
  currentResponseId: string | null;
  lastResponseText: string;
  firstResponseAt: number | null;
  tools: GptLiveToolActivity[];
  toolCalls: number;
  turnUsage: TurnUsage;
  speak: SpeakAccumulator | null;
  speakCheck: (() => void) | null;
  speakFinish: (() => void) | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function numberOr(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function sanitizeErrorText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const redacted = trimmed
    .replace(/\bsk-[A-Za-z0-9_-]{4,}\b/g, '[redacted]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{4,}/gi, 'Bearer [redacted]')
    .replace(/\b(authorization|api[-_]?key|token|secret|password)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]');
  let cleaned = '';
  for (const character of redacted) {
    const code = character.charCodeAt(0);
    cleaned += code < 32 || code === 127 ? ' ' : character;
  }
  return cleaned.slice(0, 240);
}

function errorTextCandidates(error: unknown, depth = 0, seen = new WeakSet()): string[] {
  if (depth > 5 || error === null || typeof error !== 'object') return [];
  if (seen.has(error as object)) return [];
  seen.add(error as object);
  const record = error as Record<string, unknown>;
  const values: string[] = [];
  for (const key of ['message', 'type', 'code', 'name', 'reason', 'error_description']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) values.push(value);
  }
  for (const key of ['error', 'cause', 'response', 'data']) {
    const nested = record[key];
    if (nested && typeof nested === 'object') values.push(...errorTextCandidates(nested, depth + 1, seen));
  }
  return values;
}

function extractErrorStatus(error: unknown, depth = 0): number | null {
  if (!error || typeof error !== 'object' || depth > 5) return null;
  const record = error as Record<string, unknown>;
  for (const key of ['status', 'statusCode', 'httpStatus']) {
    const value = record[key];
    if (typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599) return value;
  }
  for (const key of ['error', 'cause', 'response']) {
    const nested = record[key];
    if (nested && typeof nested === 'object') {
      const found = extractErrorStatus(nested, depth + 1);
      if (found !== null) return found;
    }
  }
  const text = errorTextCandidates(error).join(' ');
  const match = /\b(?:HTTP|status|response)\s*[:=]?\s*(\d{3})\b/i.exec(text) ?? /\b(401|403|404|429)\b/.exec(text);
  if (match) {
    const value = Number(match[1]);
    if (Number.isInteger(value) && value >= 100 && value <= 599) return value;
  }
  return null;
}

function classifyLiveError(error: unknown): string {
  const text = errorTextCandidates(error).join(' ').toLowerCase();
  const status = extractErrorStatus(error);
  if (text.includes('insufficient_quota') || text.includes('no credits remaining') || text.includes('billing_hard_limit')) return 'insufficient_credits';
  if (status === 401 || text.includes('invalid_api_key') || text.includes('incorrect api key') || text.includes('authentication')) return 'authentication';
  if (status === 403 || status === 404 || text.includes('model_not_found') || text.includes('does not have access') || text.includes('permission')) return 'model_access';
  if (status === 429 || text.includes('rate_limit')) return 'rate_limit';
  if (text.includes('unexpected server response') || text.includes('handshake') || text.includes('upgrade')) return 'handshake';
  if (text.includes('timed out') || text.includes('timeout')) return 'timeout';
  if (text.includes('websocket') || text.includes('econnrefused') || text.includes('enotfound') || text.includes('network')) return 'connection';
  return 'other';
}

function formatLiveError(error: unknown, fallbackMessage: string): string {
  const status = extractErrorStatus(error);
  const candidates = errorTextCandidates(error);
  const message =
    sanitizeErrorText(candidates.find((value) => /^[a-z_]+$/i.test(value) ? false : true)) ??
    sanitizeErrorText(candidates[0]) ??
    fallbackMessage;
  const label = classifyLiveError(error);
  const statusSuffix = status !== null && !new RegExp(`\\b${status}\\b`).test(message) ? ` (HTTP ${status})` : '';
  return `${label}: ${message}${statusSuffix}`;
}

function responseIdFrom(inner: Record<string, unknown>, envelope: Record<string, unknown>, fallback: string | null): string | null {
  if (typeof envelope.response_id === 'string' && envelope.response_id) return envelope.response_id;
  if (typeof inner.response_id === 'string' && inner.response_id) return inner.response_id;
  const response = isRecord(inner.response) ? inner.response : null;
  if (response && typeof response.id === 'string' && response.id) return response.id;
  return fallback;
}

function outputTextFromResponse(inner: Record<string, unknown>): string {
  const response = isRecord(inner.response) ? inner.response : null;
  const output = Array.isArray(response?.output)
    ? response.output
    : Array.isArray(inner.output)
      ? inner.output
      : [];
  let text = '';
  for (const raw of output.slice(0, 40)) {
    if (!isRecord(raw) || raw.type !== 'message' || !Array.isArray(raw.content)) continue;
    for (const rawContent of raw.content.slice(0, 20)) {
      if (isRecord(rawContent) && (rawContent.type === 'output_text' || rawContent.type === 'text') && typeof rawContent.text === 'string') {
        text += rawContent.text;
      }
    }
  }
  return text;
}

function toolResultSummary(name: string, parsed: Record<string, unknown>): string {
  const ok = parsed.ok === true;
  const refused = typeof parsed.refused === 'string' ? parsed.refused : typeof parsed.error === 'string' ? parsed.error : '';
  const code = typeof parsed.code === 'string' ? parsed.code : '';
  if (!ok) return `${name} ${code ? `${code}: ` : ''}${refused || 'refused'}`.slice(0, 300);
  const result = isRecord(parsed.result) ? parsed.result : {};
  if (name === 'read_live_canvas') {
    const source = result.source === 'pending' ? 'pending' : 'approved';
    const revision = source === 'pending' ? result.pendingRevision : result.approvedRevision;
    const inspection = isRecord(result.inspection) ? result.inspection : null;
    const findings = inspection && Array.isArray(inspection.findings) ? inspection.findings.length : 0;
    return `Read ${source} r${String(revision ?? '?')}; ${String(result.summary ?? 'no summary')}; findings ${findings}`.slice(0, 300);
  }
  if (name === 'canvas-patch') {
    const nested = isRecord(result.result) ? result.result : result;
    const pending = nested.pendingRevision;
    return `Patch ${nested.direct === true ? 'published directly' : 'accepted as pending preview'}; approved r${String(nested.approvedRevision ?? result.approvedRevision ?? '?')}, pending ${pending === null ? 'none' : `r${String(pending ?? result.pendingRevision ?? '?')}`}${nested.approvalRequired === true || result.approvalRequired === true ? '; approval required' : ''}`.slice(0, 300);
  }
  if (name === 'request_show_action') {
    const action = isRecord(result.result) ? result.result : result;
    return `Action accepted${typeof action.approvedRevision === 'number' ? `; approved r${action.approvedRevision}` : ''}`.slice(0, 200);
  }
  return `${name} ok`.slice(0, 200);
}

export function createGptLiveSession(options: GptLiveSessionOptions): GptLiveSession {
  const now = options.now ?? Date.now;
  const liveModel = options.liveModel ?? DEFAULT_GPT_LIVE_MODEL;
  const backendModel = options.backendModel ?? DEFAULT_GPT_LIVE_BACKEND_MODEL;
  const voice = options.voice ?? DEFAULT_GPT_LIVE_VOICE;
  if (options.speechEagerness !== undefined && !isSpeechEagerness(options.speechEagerness))
    throw new Error("speechEagerness must be 'low', 'medium', or 'high'.");
  const configuredSpeechEagerness = effectiveSpeechEagerness(liveModel, options.speechEagerness) ?? null;
  let activeSpeechEagerness: SpeechEagerness | null = configuredSpeechEagerness;
  const connectTimeoutMs = options.connectTimeoutMs ?? 20_000;
  const messageTimeoutMs = options.messageTimeoutMs ?? 60_000;
  const audioTimeoutMs = options.audioTimeoutMs ?? 20_000;
  const terminateTimeoutMs = options.terminateTimeoutMs ?? 8_000;
  const silentFrameCount = options.silentFrameCount ?? 20;
  const silentFrameIntervalMs = options.silentFrameIntervalMs ?? 80;
  const silentFrameBytes = options.silentFrameBytes ?? SILENT_CHUNK_BYTES_DEFAULT;
  const maxAudioBytes = options.maxAudioBytes ?? MAX_AUDIO_BYTES_DEFAULT;
  const speakQuietMs = options.speakQuietMs ?? 2500;
  const voiceOutputQuietMs = options.voiceOutputQuietMs ?? 2500;

  let status: GptLiveStatus = 'disconnected';
  let sessionId: string | null = null;
  let generation: number | null = null;
  let connectedAt: number | null = null;
  let lastActivityAt: number | null = null;
  let lastError: string | null = null;
  let closeReason: string | null = null;
  let sessionClosed = false;
  let closeUsage: Record<string, unknown> | null = null;
  let terminatedAt: number | null = null;
  let socket: LiveSocketLike | null = null;
  let connectCanvasBriefing: { revision: number; summary: string; intent: string } | null = null;
  let grantId: string | null = null;
  let adapter: ReturnType<typeof createLiveVoiceToolAdapter> | null = null;
  let activeTurn: ActiveTurn | null = null;
  let audioInputActive = false;
  let audioInputMuted = false;
  let audioInputCaptureId: string | null = null;
  let audioInputStartedAt: number | null = null;
  let audioInputStoppedAt: number | null = null;
  let audioInputStoppedReason: string | null = null;
  let audioInputConfig: MicrophoneStartConfig = {
    mode: 'hands-free',
    gain: 1,
    muted: false,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    sampleRate: PCM_INPUT_SAMPLE_RATE,
    channels: PCM_INPUT_CHANNELS,
    deviceSelected: false,
    deviceLabel: null,
    permission: 'unknown',
    browserSampleRate: null,
  };
  const audioInputDetector = createVoiceActivityDetector({ now });
  const audioInputTracker = createAudioInputTracker({ detector: audioInputDetector, now });
  let voiceAccumulator: VoiceOutputAccumulator | null = null;
  let voiceCurrentResponseId: string | null = null;
  let voiceTranscriptText = '';
  let voiceOutputActive = false;
  let voiceThinking = false;
  let voiceInterrupted = false;
  let voiceInterruptionCount = 0;
  let voiceLastInterruptionReason: string | null = null;
  let voiceLastInputTranscript = '';
  let voiceLastOutputTranscript = '';
  let voiceInputToOutputLatencyMs: number | null = null;
  let voiceOutputChunks = 0;
  let voiceOutputBytes = 0;
  let voiceFirstInputAt: number | null = null;
  let voiceFirstOutputAudioAt: number | null = null;
  const interruptedResponseIds = new Set<string>();
  const voiceFinishedResponseIds = new Set<string>();
  let voiceResponseCounter = 0;
  let eventSequence = 0;
  let toolSequence = 0;
  let turnSequence = 0;
  const messages: GptLiveMessage[] = [];
  const toolActivity: GptLiveToolActivity[] = [];
  const counters = { events: 0, responseCreated: 0, responseCompleted: 0, functionCalls: 0, toolResults: 0, audioChunks: 0, audioChunksDropped: 0, errors: 0 };
  const delegations: GptLiveState['delegations'] = {
    requests: 0,
    results: 0,
    failures: 0,
    lastTarget: null,
    lastDelegationId: null,
    lastAt: null,
  };
  const seenDelegationIds = new Set<string>();

  function recordDelegation(id: string | null, target: string | null): void {
    if (id && seenDelegationIds.has(id)) return;
    if (id) {
      seenDelegationIds.add(id);
      if (seenDelegationIds.size > 500) {
        const oldest = seenDelegationIds.values().next().value;
        if (typeof oldest === 'string') seenDelegationIds.delete(oldest);
      }
    }
    delegations.requests += 1;
    delegations.lastAt = now();
    if (target) delegations.lastTarget = target.slice(0, 60);
    if (id) delegations.lastDelegationId = id.slice(0, 120);
  }
  const metrics: GptLiveState['metrics'] = {
    connectLatencyMs: null,
    firstResponseLatencyMs: null,
    lastMessageLatencyMs: null,
    lastToolRoundTripMs: null,
    averageToolRoundTripMs: null,
    maxToolRoundTripMs: null,
    lastAudioResponseLatencyMs: null,
    lastDrawingGenerationMs: null,
  };
  const usage: GptLiveUsage = {
    liveSeconds: null,
    liveWallSeconds: null,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    cachedInputTokens: 0,
    responses: 0,
    estimatedCostUsd: { liveDuration: null, backendTokens: null, total: null, estimateLabel: 'estimated' },
  };
  const audioState: GptLiveState['audio'] = {
    format: 'audio/pcm',
    rate: GPT_LIVE_AUDIO_FORMAT.rate,
    lastChunkCount: 0,
    lastBytes: 0,
    lastNonSilentChunks: 0,
    lastTranscript: '',
    lastLatencyMs: null,
    lastResponseCompletedAt: null,
    lastAudioCompletedAt: null,
    lastAudioDurationMs: 0,
    lastAudioDroppedChunks: 0,
  };

  let openWaiter: { resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> } | null = null;
  let startedWaiter: { resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> } | null = null;
  let terminatedWaiter: { resolve: () => void; timer: ReturnType<typeof setTimeout> } | null = null;
  let terminating = false;
  let completedLiveSeconds = 0;
  let sessionLiveSeconds: number | null = null;
  let completedWallSeconds = 0;
  let sessionWallStart: number | null = null;

  function apiKey(): string {
    const configured = typeof options.apiKey === 'function' ? options.apiKey() : options.apiKey;
    return (configured ?? process.env.OPENAI_API_KEY ?? process.env.TEXT_PROVIDER_API_KEY ?? '').trim();
  }

  function nextEventId(prefix: string): string {
    eventSequence += 1;
    return `${prefix}_${eventSequence}_${randomBytes(3).toString('hex')}`;
  }

  function messageId(prefix: string): string {
    return `${prefix}-${randomBytes(5).toString('hex')}`;
  }

  function appendMessage(message: Omit<GptLiveMessage, 'id' | 'timestamp'>): GptLiveMessage {
    const entry: GptLiveMessage = { id: messageId('live-msg'), timestamp: now(), ...message };
    messages.push(entry);
    if (messages.length > MAX_MESSAGES) messages.splice(0, messages.length - MAX_MESSAGES);
    return entry;
  }

  function recomputeLiveUsage(): void {
    const wallNow = sessionWallStart !== null ? Math.max(0, (now() - sessionWallStart) / 1000) : 0;
    usage.liveSeconds = Math.round((completedLiveSeconds + (sessionLiveSeconds ?? 0)) * 1000) / 1000;
    usage.liveWallSeconds = Math.round((completedWallSeconds + wallNow) * 1000) / 1000;
    recomputeCost();
  }

  function foldLiveUsage(): void {
    if (sessionLiveSeconds !== null) {
      completedLiveSeconds += sessionLiveSeconds;
      sessionLiveSeconds = null;
    }
    if (sessionWallStart !== null) {
      completedWallSeconds += Math.max(0, (now() - sessionWallStart) / 1000);
      sessionWallStart = null;
    }
    recomputeLiveUsage();
  }

  function recomputeCost(): void {
    const nonCached = Math.max(0, usage.inputTokens - usage.cachedInputTokens);
    const backendTokens = usage.responses > 0
      ? round6(
          (nonCached * GPT_LIVE_PRICING.backend.inputUsdPerMillion
            + usage.cachedInputTokens * GPT_LIVE_PRICING.backend.cachedInputUsdPerMillion
            + usage.outputTokens * GPT_LIVE_PRICING.backend.outputUsdPerMillion) / 1_000_000,
        )
      : null;
    const effectiveLiveSeconds = usage.liveSeconds !== null && usage.liveSeconds > 0
      ? usage.liveSeconds
      : usage.liveWallSeconds;
    const liveDuration = effectiveLiveSeconds !== null
      ? round6((effectiveLiveSeconds / 60) * GPT_LIVE_PRICING.liveActiveUsdPerMinute)
      : null;
    const total = liveDuration === null && backendTokens === null
      ? null
      : round6((liveDuration ?? 0) + (backendTokens ?? 0));
    usage.estimatedCostUsd = { liveDuration, backendTokens, total, estimateLabel: 'estimated' };
  }

  function recordNestedUsage(raw: unknown): void {
    if (!isRecord(raw)) return;
    const input = numberOr(raw.input_tokens);
    const output = numberOr(raw.output_tokens);
    const total = typeof raw.total_tokens === 'number' && Number.isFinite(raw.total_tokens) ? raw.total_tokens : input + output;
    const details = isRecord(raw.input_tokens_details) ? raw.input_tokens_details : null;
    const cached = details ? Math.min(input, numberOr(details.cached_tokens)) : 0;
    usage.inputTokens += input;
    usage.outputTokens += output;
    usage.totalTokens += total;
    usage.cachedInputTokens += cached;
    usage.responses += 1;
    if (activeTurn) {
      activeTurn.turnUsage.inputTokens += input;
      activeTurn.turnUsage.outputTokens += output;
      activeTurn.turnUsage.cachedInputTokens += cached;
      activeTurn.turnUsage.responses += 1;
    }
    recomputeCost();
  }

  function recordLiveSeconds(seconds: unknown): void {
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return;
    sessionLiveSeconds = seconds;
    recomputeLiveUsage();
  }

  function emitVoiceEvent(event: GptLiveVoiceEvent): void {
    try {
      options.onVoiceEvent?.(event);
    } catch {
      // Observation callbacks cannot break the live session.
    }
  }

  function audioInputSnapshot(): GptLiveAudioInputState {
    return {
      active: audioInputActive,
      transmitting: audioInputActive && !audioInputMuted && status === 'connected' && socket?.readyState === SOCKET_OPEN,
      muted: audioInputMuted,
      captureId: audioInputCaptureId,
      startedAt: audioInputStartedAt,
      stoppedAt: audioInputStoppedAt,
      stoppedReason: audioInputStoppedReason,
      mode: audioInputConfig.mode,
      gain: audioInputConfig.gain,
      permission: audioInputConfig.permission,
      deviceSelected: audioInputConfig.deviceSelected,
      deviceLabel: audioInputConfig.deviceLabel,
      sampleRate: audioInputConfig.sampleRate,
      channels: audioInputConfig.channels,
      browserSampleRate: audioInputConfig.browserSampleRate,
      constraints: {
        echoCancellation: audioInputConfig.echoCancellation,
        noiseSuppression: audioInputConfig.noiseSuppression,
        autoGainControl: audioInputConfig.autoGainControl,
      },
      transport: 'browser-pcm16-http',
      metrics: audioInputTracker.snapshot(),
      vad: audioInputDetector.stats(),
    };
  }

  function voiceStateSnapshot(): GptLiveVoiceState {
    return {
      outputActive: voiceOutputActive,
      thinking: voiceThinking,
      activeResponseId: voiceAccumulator?.responseId ?? voiceCurrentResponseId,
      interrupted: voiceInterrupted,
      interruptionCount: voiceInterruptionCount,
      lastInterruptionReason: voiceLastInterruptionReason,
      lastInputTranscript: voiceLastInputTranscript,
      lastOutputTranscript: voiceLastOutputTranscript,
      inputToOutputLatencyMs: voiceInputToOutputLatencyMs,
      outputChunks: voiceOutputChunks,
      outputBytes: voiceOutputBytes,
      firstInputAt: voiceFirstInputAt,
      firstOutputAudioAt: voiceFirstOutputAudioAt,
    };
  }

  function clearVoiceQuietTimer(acc: VoiceOutputAccumulator): void {
    if (acc.quietTimer) {
      clearTimeout(acc.quietTimer);
      acc.quietTimer = null;
    }
  }

  function scheduleVoiceFinish(acc: VoiceOutputAccumulator, delayMs: number): void {
    if (acc.finished || acc.interrupted) return;
    clearVoiceQuietTimer(acc);
    const delay = Math.max(0, Math.min(Math.max(voiceOutputQuietMs, 1), delayMs));
    acc.quietTimer = setTimeout(() => {
      acc.quietTimer = null;
      if (acc.finished || acc.interrupted) return;
      if (voiceAccumulator === acc) finishVoiceOutput(acc.responseId);
    }, delay);
    (acc.quietTimer as { unref?: () => void }).unref?.();
  }

  function ensureVoiceAccumulator(responseId: string | null): VoiceOutputAccumulator {
    const id = responseId ?? voiceCurrentResponseId ?? `voice-response-${++voiceResponseCounter}`;
    if (voiceAccumulator && voiceAccumulator.responseId === id && !voiceAccumulator.finished) return voiceAccumulator;
    if (voiceAccumulator && !voiceAccumulator.finished) {
      if (voiceAccumulator.chunks.length > 0 || voiceAccumulator.transcript) finishVoiceOutput(voiceAccumulator.responseId);
      else {
        clearVoiceQuietTimer(voiceAccumulator);
        voiceAccumulator = null;
      }
    }
    voiceCurrentResponseId = id;
    voiceThinking = false;
    voiceInterrupted = false;
    voiceAccumulator = {
      responseId: id,
      startedAt: now(),
      firstNonSilentAt: null,
      transcript: voiceTranscriptText,
      chunks: [],
      bytes: 0,
      nonSilent: 0,
      peak: 0,
      squaredSum: 0,
      sampleCount: 0,
      seq: 0,
      audioDone: false,
      transcriptDone: false,
      interrupted: false,
      finished: false,
      quietTimer: null,
    };
    voiceOutputActive = true;
    emitVoiceEvent({ type: 'output-start', responseId: id, at: now() });
    return voiceAccumulator;
  }

  function finishVoiceOutput(responseId: string | null): GptLiveAudioResult | null {
    const acc = voiceAccumulator;
    if (!acc || acc.finished) return null;
    if (responseId !== null && acc.responseId !== responseId) return null;
    clearVoiceQuietTimer(acc);
    acc.finished = true;
    voiceAccumulator = null;
    voiceOutputActive = false;
    voiceThinking = false;
    const latencyMs = acc.firstNonSilentAt !== null
      ? Math.max(0, acc.firstNonSilentAt - acc.startedAt)
      : Math.max(0, now() - acc.startedAt);
    const transcript = acc.transcript.trim();
    const audio: GptLiveAudioResult = {
      format: 'audio/pcm',
      rate: GPT_LIVE_AUDIO_FORMAT.rate,
      chunks: [...acc.chunks],
      bytes: acc.bytes,
      nonSilentChunks: acc.nonSilent,
      peak: acc.peak,
      rms: acc.sampleCount > 0 ? Math.round(Math.sqrt(acc.squaredSum / acc.sampleCount) * 100) / 100 : 0,
      transcript,
      latencyMs,
      timedOut: false,
      cancelled: false,
    };
    audioState.lastChunkCount = audio.chunks.length;
    audioState.lastBytes = audio.bytes;
    audioState.lastNonSilentChunks = audio.nonSilentChunks;
    audioState.lastTranscript = audio.transcript;
    audioState.lastLatencyMs = audio.latencyMs;
    audioState.lastAudioCompletedAt = now();
    audioState.lastAudioDurationMs = Math.round((audio.bytes / 2 / GPT_LIVE_AUDIO_FORMAT.rate) * 1000);
    metrics.lastAudioResponseLatencyMs = audio.latencyMs;
    voiceLastOutputTranscript = transcript;
    voiceTranscriptText = '';
    emitVoiceEvent({ type: 'output-end', responseId: acc.responseId, audio, at: now() });
    if (!acc.responseId || !voiceFinishedResponseIds.has(acc.responseId)) {
      if (acc.responseId) {
        voiceFinishedResponseIds.add(acc.responseId);
        if (voiceFinishedResponseIds.size > 500) {
          const oldest = voiceFinishedResponseIds.values().next().value;
          if (typeof oldest === 'string') voiceFinishedResponseIds.delete(oldest);
        }
      }
      appendMessage({
        role: 'assistant',
        content: transcript || 'Spoken reply completed.',
        ...(acc.responseId ? { turnId: acc.responseId } : {}),
        ...(transcript ? { transcript } : {}),
        ...(audio.bytes > 0 ? { audioBytes: audio.bytes, audioChunks: audio.chunks.length, nonSilentAudioChunks: audio.nonSilentChunks } : {}),
        latencyMs,
      });
    }
    return audio;
  }

  function interruptVoiceOutput(reason: string): boolean {
    const acc = voiceAccumulator;
    if (!acc && !voiceOutputActive) return false;
    if (acc) {
      clearVoiceQuietTimer(acc);
      acc.interrupted = true;
      acc.finished = true;
      if (acc.responseId) {
        interruptedResponseIds.add(acc.responseId);
        if (interruptedResponseIds.size > 50) {
          const oldest = interruptedResponseIds.values().next().value;
          if (typeof oldest === 'string') interruptedResponseIds.delete(oldest);
        }
      }
    }
    const responseId = acc?.responseId ?? voiceCurrentResponseId;
    voiceAccumulator = null;
    voiceOutputActive = false;
    voiceThinking = false;
    voiceInterrupted = true;
    voiceInterruptionCount += 1;
    voiceLastInterruptionReason = reason;
    voiceTranscriptText = '';
    const at = now();
    emitVoiceEvent({ type: 'output-interrupted', responseId, reason, at });
    emitVoiceEvent({ type: 'interrupted', reason, responseId, at });
    return true;
  }

  function stopAudioInputInternal(reason: string): boolean {
    const wasActive = audioInputActive || audioInputCaptureId !== null;
    audioInputActive = false;
    audioInputCaptureId = null;
    if (wasActive || audioInputStoppedReason === null) {
      audioInputStoppedAt = now();
      audioInputStoppedReason = reason;
    }
    if (wasActive) emitVoiceEvent({ type: 'input-stopped', reason, at: now() });
    return wasActive;
  }

  function handleVoiceTranscriptDelta(delta: unknown, responseId: string | null): void {
    if (typeof delta !== 'string' || !delta) return;
    if (audioInputStartedAt === null && !voiceAccumulator) return;
    const acc = ensureVoiceAccumulator(responseId);
    acc.transcript += delta;
    voiceTranscriptText = acc.transcript;
    emitVoiceEvent({ type: 'output-transcript', role: 'assistant', responseId: acc.responseId, delta, done: false, at: now() });
  }

  function handleVoiceTranscriptDone(responseId: string | null): void {
    if (audioInputStartedAt === null && !voiceAccumulator) return;
    const acc = ensureVoiceAccumulator(responseId);
    acc.transcriptDone = true;
    emitVoiceEvent({ type: 'output-transcript', role: 'assistant', responseId: acc.responseId, text: acc.transcript, done: true, at: now() });
    if (acc.audioDone) scheduleVoiceFinish(acc, 20);
    else if (acc.chunks.length === 0) scheduleVoiceFinish(acc, voiceOutputQuietMs);
  }

  function handleVoiceAudioDelta(responseId: string | null, delta: unknown): void {
    if (audioInputStartedAt === null && !voiceAccumulator) return;
    if (responseId && interruptedResponseIds.has(responseId)) {
      counters.audioChunksDropped += 1;
      audioState.lastAudioDroppedChunks = counters.audioChunksDropped;
      return;
    }
    if (typeof delta !== 'string' || !delta) return;
    const acc = ensureVoiceAccumulator(responseId);
    if (acc.interrupted || acc.finished) return;
    let buffer: Buffer;
    try {
      buffer = Buffer.from(delta, 'base64');
    } catch {
      return;
    }
    if (buffer.length === 0) return;
    if (acc.bytes + buffer.length > maxAudioBytes) {
      counters.audioChunksDropped += 1;
      audioState.lastAudioDroppedChunks = counters.audioChunksDropped;
      return;
    }
    acc.chunks.push(delta);
    acc.bytes += buffer.length;
    let chunkPeak = 0;
    for (let offset = 0; offset + 1 < buffer.length; offset += 2) {
      const sample = buffer.readInt16LE(offset);
      const abs = Math.abs(sample);
      if (abs > chunkPeak) chunkPeak = abs;
      if (abs > acc.peak) acc.peak = abs;
      acc.squaredSum += sample * sample;
      acc.sampleCount += 1;
    }
    const nonSilent = chunkPeak > 500;
    const at = now();
    if (nonSilent) {
      acc.nonSilent += 1;
      if (acc.firstNonSilentAt === null) acc.firstNonSilentAt = at;
    }
    const seq = acc.seq;
    acc.seq += 1;
    voiceOutputChunks += 1;
    voiceOutputBytes += buffer.length;
    if (voiceFirstOutputAudioAt === null) voiceFirstOutputAudioAt = at;
    if (voiceFirstInputAt !== null && voiceInputToOutputLatencyMs === null) {
      voiceInputToOutputLatencyMs = Math.max(0, at - voiceFirstInputAt);
    }
    emitVoiceEvent({ type: 'output-chunk', responseId: acc.responseId, seq, delta, bytes: buffer.length, nonSilent, at });
    scheduleVoiceFinish(acc, voiceOutputQuietMs);
  }

  function handleVoiceAudioDone(responseId: string | null): void {
    if (audioInputStartedAt === null && !voiceAccumulator) return;
    const acc = ensureVoiceAccumulator(responseId);
    acc.audioDone = true;
    scheduleVoiceFinish(acc, 20);
  }

  function state(): GptLiveState {
    return {
      status,
      model: liveModel,
      backendModel,
      voice,
      speechEagerness: activeSpeechEagerness,
      sessionId,
      configured: Boolean(apiKey()),
      generation,
      connectedAt,
      lastActivityAt,
      lastError,
      closeReason,
      sessionClosed,
      closeUsage: closeUsage ? { ...closeUsage } : null,
      terminatedAt,
      turnInFlight: activeTurn !== null,
      messages: messages.map((entry) => ({ ...entry })),
      toolActivity: toolActivity.map((entry) => ({ ...entry })),
      usage: {
        ...usage,
        estimatedCostUsd: { ...usage.estimatedCostUsd },
      },
      metrics: { ...metrics },
      audio: { ...audioState },
      audioInput: audioInputSnapshot(),
      voiceSession: voiceStateSnapshot(),
      counters: { ...counters },
      delegations: { ...delegations },
    };
  }

  function sendRaw(payload: Record<string, unknown>): boolean {
    if (!socket || socket.readyState !== SOCKET_OPEN) return false;
    try {
      socket.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  function clearTurnTimers(turn: ActiveTurn): void {
    if (turn.timer) {
      clearTimeout(turn.timer);
      turn.timer = null;
    }
    if (turn.speakTimer) {
      clearTimeout(turn.speakTimer);
      turn.speakTimer = null;
    }
    if (turn.speakInterval) {
      clearInterval(turn.speakInterval);
      turn.speakInterval = null;
    }
    if (turn.speak?.quietTimer) {
      clearTimeout(turn.speak.quietTimer);
      turn.speak.quietTimer = null;
    }
  }

  function rejectActiveTurn(error: Error): void {
    const turn = activeTurn;
    if (!turn) return;
    activeTurn = null;
    const abort = turn.onSpeechAbort;
    turn.onSpeechAbort = null;
    turn.onSpeechComplete = null;
    turn.onSpeechChunk = null;
    clearTurnTimers(turn);
    turn.speakFinish = null;
    if (abort) {
      try {
        abort('turn-aborted');
      } catch {
        // Observation callbacks cannot break turn cleanup.
      }
    }
    turn.reject(error);
  }

  function handleToolResult(info: { callId: string; name: string; ok: boolean; code?: string; status: string; output: string; result?: unknown; argumentsPreview: string; durationMs: number }): void {
    counters.toolResults += 1;
    metrics.lastToolRoundTripMs = info.durationMs;
    metrics.maxToolRoundTripMs = Math.max(metrics.maxToolRoundTripMs ?? 0, info.durationMs);
    const previousTotal = metrics.averageToolRoundTripMs === null ? 0 : metrics.averageToolRoundTripMs * (counters.toolResults - 1);
    metrics.averageToolRoundTripMs = Math.round(((previousTotal + info.durationMs) / counters.toolResults) * 100) / 100;
    let parsed: Record<string, unknown> = {};
    try {
      const value = JSON.parse(info.output);
      if (isRecord(value)) parsed = value;
    } catch {
      parsed = { ok: info.ok, error: 'unreadable tool output' };
    }
    const result = isRecord(parsed.result) ? parsed.result : {};
    const nested = isRecord(result.result) ? result.result : result;
    const affectedIds = Array.isArray(nested.affectedIds)
      ? nested.affectedIds.filter((entry): entry is string => typeof entry === 'string').slice(0, 20)
      : Array.isArray(result.affectedIds)
        ? result.affectedIds.filter((entry): entry is string => typeof entry === 'string').slice(0, 20)
        : undefined;
    const pendingRevision = typeof nested.pendingRevision === 'number' || nested.pendingRevision === null
      ? nested.pendingRevision as number | null
      : typeof result.pendingRevision === 'number' || result.pendingRevision === null
        ? result.pendingRevision as number | null
        : undefined;
    const approvedRevision = typeof nested.approvedRevision === 'number'
      ? nested.approvedRevision
      : typeof result.approvedRevision === 'number'
        ? result.approvedRevision
        : undefined;
    const direct = typeof nested.direct === 'boolean' ? nested.direct : typeof result.direct === 'boolean' ? result.direct : undefined;
    const approvalRequired = typeof nested.approvalRequired === 'boolean'
      ? nested.approvalRequired
      : typeof result.approvalRequired === 'boolean'
        ? result.approvalRequired
        : undefined;
    const inspectionSource = info.name === 'read_live_canvas' && result.source === 'pending'
      ? 'pending'
      : info.name === 'read_live_canvas' && result.source === 'approved'
        ? 'approved'
        : undefined;
    const inspectionRevision = inspectionSource === 'pending'
      ? (typeof result.pendingRevision === 'number' || result.pendingRevision === null ? result.pendingRevision as number | null : undefined)
      : inspectionSource === 'approved'
        ? (typeof result.approvedRevision === 'number' ? result.approvedRevision : undefined)
        : undefined;
    const inspectionFindings = isRecord(result.inspection) && Array.isArray(result.inspection.findings)
      ? result.inspection.findings
          .map((entry) => (isRecord(entry) && typeof entry.code === 'string' ? entry.code : null))
          .filter((entry): entry is string => Boolean(entry))
          .slice(0, 12)
      : undefined;
    toolSequence += 1;
    const turnId = activeTurn?.id ?? 'session';
    const entry: GptLiveToolActivity = {
      id: toolSequence,
      turnId,
      callId: info.callId,
      tool: info.name,
      ok: info.ok,
      status: info.status,
      ...(info.code ? { code: info.code } : {}),
      summary: toolResultSummary(info.name, parsed),
      argumentsPreview: info.argumentsPreview,
      durationMs: info.durationMs,
      ...(typeof nested.requestId === 'string' ? { requestId: nested.requestId } : {}),
      ...(typeof nested.baseRevision === 'number' ? { baseRevision: nested.baseRevision } : {}),
      ...(approvedRevision !== undefined ? { approvedRevision } : {}),
      ...(pendingRevision !== undefined ? { pendingRevision } : {}),
      ...(direct !== undefined ? { direct } : {}),
      ...(approvalRequired !== undefined ? { approvalRequired } : {}),
      ...(affectedIds ? { affectedIds } : {}),
      ...(inspectionSource ? { inspectionSource } : {}),
      ...(inspectionRevision !== undefined ? { inspectionRevision } : {}),
      ...(inspectionFindings ? { findingCodes: inspectionFindings } : {}),
      timestamp: now(),
    };
    toolActivity.push(entry);
    if (toolActivity.length > MAX_TOOL_ACTIVITY) toolActivity.splice(0, toolActivity.length - MAX_TOOL_ACTIVITY);
    if (activeTurn) {
      activeTurn.tools.push(entry);
      activeTurn.toolCalls += 1;
      if (info.name === 'canvas-patch' && info.ok) {
        metrics.lastDrawingGenerationMs = Math.max(0, now() - activeTurn.startedAt);
      }
    }
    if (info.ok) delegations.results += 1;
    else delegations.failures += 1;
    try {
      options.onToolResult?.({ callId: info.callId, name: info.name, ok: info.ok, ...(info.code ? { code: info.code } : {}), durationMs: info.durationMs });
    } catch {
      // Observation callbacks cannot break tool dispatch.
    }
  }

  function handleAudioDelta(delta: unknown): void {
    counters.audioChunks += 1;
    if (typeof delta !== 'string') return;
    const turn = activeTurn;
    const speak = turn?.speak;
    if (!speak || !turn) return;
    let buffer: Buffer;
    try {
      buffer = Buffer.from(delta, 'base64');
    } catch {
      return;
    }
    if (buffer.length === 0) return;
    if (speak.bytes + buffer.length > maxAudioBytes) {
      counters.audioChunksDropped += 1;
      audioState.lastAudioDroppedChunks = counters.audioChunksDropped;
      return;
    }
    speak.chunks.push(delta);
    speak.bytes += buffer.length;
    let chunkPeak = 0;
    for (let offset = 0; offset + 1 < buffer.length; offset += 2) {
      const sample = buffer.readInt16LE(offset);
      const abs = Math.abs(sample);
      if (abs > chunkPeak) chunkPeak = abs;
      if (abs > speak.peak) speak.peak = abs;
      speak.squaredSum += sample * sample;
      speak.sampleCount += 1;
    }
    const nonSilent = chunkPeak > 500;
    if (nonSilent) {
      speak.nonSilent += 1;
      if (speak.firstNonSilentAt === null) speak.firstNonSilentAt = now();
    }
    const seq = turn.speechChunkSeq;
    turn.speechChunkSeq += 1;
    if (turn.onSpeechChunk) {
      try {
        turn.onSpeechChunk({ turnId: turn.id, seq, delta, bytes: buffer.length, nonSilent });
      } catch {
        // A streaming consumer must never break audio collection.
      }
    }
    // Reschedule the quiet-finish guard on every received chunk, including
    // quiet frames. Only rescheduling on non-silent chunks let natural pauses
    // or network jitter end an utterance mid-sentence and drop the rest.
    activeTurn?.speakCheck?.();
  }

  function handleOutputTranscript(delta: unknown): void {
    if (typeof delta !== 'string' || !delta) return;
    const speak = activeTurn?.speak;
    if (!speak) return;
    speak.transcript += delta;
    activeTurn?.speakCheck?.();
  }

  function markSpeakDone(done: 'audio' | 'transcript'): void {
    const speak = activeTurn?.speak;
    if (!speak) return;
    if (done === 'audio') speak.audioDone = true;
    else speak.transcriptDone = true;
    activeTurn?.speakCheck?.();
  }

  function scheduleSpeakQuietFinish(turn: ActiveTurn, delayMs = speakQuietMs): void {
    const speak = turn.speak;
    if (!speak) return;
    if (speak.quietTimer) clearTimeout(speak.quietTimer);
    const delay = Math.max(0, Math.min(speakQuietMs, delayMs));
    if (delay <= 0) {
      turn.speakFinish?.();
      return;
    }
    speak.quietTimer = setTimeout(() => {
      speak.quietTimer = null;
      turn.speakFinish?.();
    }, delay);
    (speak.quietTimer as { unref?: () => void }).unref?.();
  }

  function finishSpeak(turn: ActiveTurn): void {
    const speak = turn.speak;
    if (!speak) return;
    if (speak.quietTimer) {
      clearTimeout(speak.quietTimer);
      speak.quietTimer = null;
    }
    clearTurnTimers(turn);
    const latencyMs = speak.firstNonSilentAt !== null
      ? Math.max(0, speak.firstNonSilentAt - speak.startedAt)
      : Math.max(0, now() - speak.startedAt);
    const audio: GptLiveAudioResult = {
      format: 'audio/pcm',
      rate: GPT_LIVE_AUDIO_FORMAT.rate,
      chunks: speak.cancelled ? [] : [...speak.chunks],
      bytes: speak.cancelled ? 0 : speak.bytes,
      nonSilentChunks: speak.cancelled ? 0 : speak.nonSilent,
      peak: speak.peak,
      rms: speak.sampleCount > 0 ? Math.round(Math.sqrt(speak.squaredSum / speak.sampleCount) * 100) / 100 : 0,
      transcript: speak.transcript.trim(),
      latencyMs,
      timedOut: speak.timedOut,
      cancelled: speak.cancelled,
    };
    audioState.lastChunkCount = audio.chunks.length;
    audioState.lastBytes = audio.bytes;
    audioState.lastNonSilentChunks = audio.nonSilentChunks;
    audioState.lastTranscript = audio.transcript;
    audioState.lastLatencyMs = audio.latencyMs;
    audioState.lastAudioCompletedAt = now();
    audioState.lastAudioDurationMs = Math.round((audio.bytes / 2 / GPT_LIVE_AUDIO_FORMAT.rate) * 1000);
    metrics.lastAudioResponseLatencyMs = audio.latencyMs;
    const onComplete = turn.onSpeechComplete;
    turn.onSpeechComplete = null;
    turn.onSpeechChunk = null;
    turn.speak = null;
    turn.speakResult = audio;
    const finish = turn.speakFinish;
    turn.speakFinish = null;
    turn.speakCheck = null;
    if (onComplete) {
      try {
        onComplete(audio);
      } catch {
        // Observation callbacks cannot break speech completion.
      }
    }
    if (finish) finish();
  }

  async function speakReply(turn: ActiveTurn, userText: string, reply: string): Promise<GptLiveAudioResult> {
    const acc: SpeakAccumulator = {
      startedAt: now(),
      transcript: '',
      chunks: [],
      bytes: 0,
      nonSilent: 0,
      peak: 0,
      squaredSum: 0,
      sampleCount: 0,
      firstNonSilentAt: null,
      thinkingAck: false,
      timedOut: false,
      cancelled: false,
      audioDone: false,
      transcriptDone: false,
      quietTimer: null,
    };
    turn.speak = acc;
    return new Promise<GptLiveAudioResult>((resolve) => {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        finishSpeak(turn);
        resolve(turn.speakResult ?? {
          format: 'audio/pcm',
          rate: GPT_LIVE_AUDIO_FORMAT.rate,
          chunks: [],
          bytes: 0,
          nonSilentChunks: 0,
          peak: 0,
          rms: 0,
          transcript: '',
          latencyMs: Math.max(0, now() - acc.startedAt),
          timedOut: acc.timedOut,
          cancelled: acc.cancelled,
        });
      };
      turn.speakFinish = finish;
      turn.speakCheck = () => {
        if (!acc.thinkingAck || acc.cancelled) return;
        // Provider output_transcript.done can arrive for an opening fragment
        // (for example "Mm-hmm.") before the full spoken answer has streamed.
        // Finish only after a quiet gap following real non-silent audio, or
        // promptly once both audio and transcript completion were signalled.
        if (acc.audioDone && acc.transcriptDone) {
          scheduleSpeakQuietFinish(turn, Math.min(speakQuietMs, 50));
          return;
        }
        if (acc.nonSilent > 0) scheduleSpeakQuietFinish(turn);
      };
      const userSnippet = userText.slice(0, 240);
      const replySnippet = reply.slice(0, 500);
      sendRaw({
        type: 'session.thinking.append',
        event_id: nextEventId('thinking'),
        delegation_id: null,
        content: `The caller typed "${userSnippet}". The StageMind answer is: ${replySnippet || 'No answer text was returned; reply briefly.'} Reply aloud now in one or two short sentences.`,
      });
      if (silentFrameCount > 0 && silentFrameIntervalMs >= 0) {
        const silence = Buffer.alloc(silentFrameBytes).toString('base64');
        let sent = 0;
        const sendFrame = () => {
          if (finished) return;
          if (sent >= silentFrameCount) return;
          sendRaw({ type: 'session.input_audio.append', audio: silence });
          sent += 1;
          if (sent >= silentFrameCount && turn.speakInterval) {
            clearInterval(turn.speakInterval);
            turn.speakInterval = null;
          }
        };
        sendFrame();
        if (sent < silentFrameCount) {
          turn.speakInterval = setInterval(sendFrame, Math.max(1, silentFrameIntervalMs));
          (turn.speakInterval as { unref?: () => void }).unref?.();
        }
      }
      turn.speakTimer = setTimeout(() => {
        acc.timedOut = true;
        finish();
      }, audioTimeoutMs);
      (turn.speakTimer as { unref?: () => void }).unref?.();
    });
  }

  async function completeBackendTurn(turn: ActiveTurn): Promise<void> {
    if (turn.backendDone) return;
    turn.backendDone = true;
    if (turn.timer) {
      clearTimeout(turn.timer);
      turn.timer = null;
    }
    let reply = turn.lastResponseText.trim();
    if (!reply) {
      for (const value of turn.responseTexts.values()) {
        if (value.trim()) reply = value.trim();
      }
    }
    if (!reply) reply = 'The StageMind backend returned no text.';
    let audio: GptLiveAudioResult | null = null;
    if (turn.speakRequested && socket && socket.readyState === SOCKET_OPEN) {
      try {
        audio = await speakReply(turn, turn.text, reply);
      } catch {
        audio = null;
      }
    }
    if (activeTurn !== turn) return;
    const latencyMs = Math.max(0, now() - turn.startedAt);
    metrics.lastMessageLatencyMs = latencyMs;
    appendMessage({
      role: 'assistant',
      content: reply,
      turnId: turn.id,
      ...(audio?.transcript ? { transcript: audio.transcript } : {}),
      ...(audio ? { audioBytes: audio.bytes, audioChunks: audio.chunks.length, nonSilentAudioChunks: audio.nonSilentChunks } : {}),
      latencyMs,
    });
    activeTurn = null;
    clearTurnTimers(turn);
    turn.resolve({ reply, tools: turn.tools, toolCalls: turn.toolCalls, turnUsage: turn.turnUsage, audio });
  }

  function handleResponseEvent(envelope: Record<string, unknown>): void {
    const inner = isRecord(envelope.event) ? envelope.event : null;
    if (!inner || typeof inner.type !== 'string') return;
    const turn = activeTurn;
    const responseId = responseIdFrom(inner, envelope, turn?.currentResponseId ?? null);

    const adapterEvent = envelope as LiveAssistantEvent;
    const adapterResult = adapter?.handleEvent(adapterEvent);
    if (adapterResult?.actions?.length) {
      for (const action of adapterResult.actions) sendRaw(action as Record<string, unknown>);
    }

    if (turn && turn.firstResponseAt === null && inner.type.startsWith('response.')) {
      turn.firstResponseAt = now();
      metrics.firstResponseLatencyMs = Math.max(0, turn.firstResponseAt - turn.startedAt);
    }
    if (inner.type === 'response.created') {
      counters.responseCreated += 1;
      const delegationId = typeof envelope.delegation_id === 'string' && envelope.delegation_id
        ? envelope.delegation_id
        : typeof inner.delegation_id === 'string' && inner.delegation_id
          ? inner.delegation_id
          : null;
      if (delegationId) recordDelegation(delegationId, null);
      if (responseId && turn) turn.currentResponseId = responseId;
      if (!turn && responseId) {
        voiceCurrentResponseId = responseId;
        if (!interruptedResponseIds.has(responseId)) voiceInterrupted = false;
      }
      return;
    }
    if (inner.type === 'response.output_text.delta') {
      if (turn && responseId) {
        const existing = turn.responseTexts.get(responseId) ?? '';
        const delta = typeof inner.delta === 'string' ? inner.delta : '';
        const next = existing + delta;
        turn.responseTexts.set(responseId, next);
        turn.lastResponseText = next;
      }
      return;
    }
    if (inner.type === 'response.output_text.done') {
      if (turn && responseId) {
        const text = typeof inner.text === 'string' && inner.text.trim() ? inner.text : turn.responseTexts.get(responseId) ?? '';
        turn.responseTexts.set(responseId, text);
        turn.lastResponseText = text;
      }
      return;
    }
    if (inner.type === 'response.output_item.done') {
      const item = isRecord(inner.item) ? inner.item : null;
      if (item && item.type === 'function_call') counters.functionCalls += 1;
      return;
    }
    if (inner.type === 'response.completed' || inner.type === 'response.incomplete') {
      counters.responseCompleted += 1;
      audioState.lastResponseCompletedAt = now();
      if (responseId && turn) turn.currentResponseId = responseId;
      const response = isRecord(inner.response) ? inner.response : null;
      if (response && isRecord(response.usage)) {
        recordNestedUsage(response.usage);
      }
      const fallbackText = outputTextFromResponse(inner);
      if (fallbackText && turn && responseId) {
        const existing = turn.responseTexts.get(responseId) ?? '';
        if (!existing.trim()) {
          turn.responseTexts.set(responseId, fallbackText);
          turn.lastResponseText = fallbackText;
        }
      }
      const willContinue = Boolean(adapterResult?.actions?.some((action) => action.type === EVENTS.responseCreate));
      if (turn && !willContinue) {
        void completeBackendTurn(turn);
      } else if (!turn && !willContinue && voiceAccumulator && (voiceAccumulator.transcriptDone || voiceAccumulator.audioDone)) {
        scheduleVoiceFinish(voiceAccumulator, 20);
      }
    }
  }

  function handleMessageEvent(event: any): void {
    lastActivityAt = now();
    let parsed: Record<string, unknown>;
    try {
      const raw = typeof event?.data === 'string' ? event.data : String(event?.data ?? '');
      const value = JSON.parse(raw) as unknown;
      if (!isRecord(value)) return;
      parsed = value;
    } catch {
      return;
    }
    counters.events += 1;
    const type = typeof parsed.type === 'string' ? parsed.type : 'unknown';
    if (type === 'session.started') {
      const session = isRecord(parsed.session) ? parsed.session : null;
      sessionId = session && typeof session.id === 'string' ? session.id : null;
      activeSpeechEagerness = session && isSpeechEagerness(session.speech_eagerness)
        ? session.speech_eagerness
        : configuredSpeechEagerness;
      status = 'connected';
      connectedAt = now();
      sessionWallStart = connectedAt;
      const waiter = startedWaiter;
      startedWaiter = null;
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter.resolve();
      }
      return;
    }
    if (type === 'response.event') {
      handleResponseEvent(parsed);
      return;
    }
    if (type === 'session.delegation.created') {
      const delegation = isRecord(parsed.delegation) ? parsed.delegation : null;
      const id = delegation && typeof delegation.id === 'string'
        ? delegation.id
        : typeof parsed.delegation_id === 'string'
          ? parsed.delegation_id
          : null;
      const target = delegation && typeof delegation.target === 'string'
        ? delegation.target
        : typeof parsed.target === 'string'
          ? parsed.target
          : null;
      recordDelegation(id, target);
      return;
    }
    if (type === 'session.input_transcript.delta') {
      const delta = typeof parsed.delta === 'string' ? parsed.delta : '';
      if (delta) {
        voiceLastInputTranscript = (voiceLastInputTranscript + delta).slice(-2000);
        voiceInterrupted = false;
        emitVoiceEvent({ type: 'input-transcript', role: 'user', delta, done: false, at: now() });
      }
      return;
    }
    if (type === 'session.input_transcript.done') {
      const text = typeof parsed.text === 'string' && parsed.text.trim()
        ? parsed.text.trim()
        : voiceLastInputTranscript.trim();
      voiceLastInputTranscript = text;
      if (text) {
        appendMessage({ role: 'user', content: text });
      }
      if (text) voiceThinking = true;
      emitVoiceEvent({ type: 'input-transcript', role: 'user', text, done: true, at: now() });
      return;
    }
    if (type === 'session.output_transcript.delta') {
      if (activeTurn?.speak) handleOutputTranscript(parsed.delta);
      else {
        const responseId = typeof parsed.response_id === 'string' && parsed.response_id
          ? parsed.response_id
          : voiceCurrentResponseId;
        handleVoiceTranscriptDelta(parsed.delta, responseId);
      }
      return;
    }
    if (type === 'session.output_transcript.done') {
      if (activeTurn?.speak) markSpeakDone('transcript');
      else {
        const responseId = typeof parsed.response_id === 'string' && parsed.response_id
          ? parsed.response_id
          : voiceCurrentResponseId;
        handleVoiceTranscriptDone(responseId);
      }
      return;
    }
    if (type === 'session.output_audio.delta') {
      if (activeTurn?.speak) handleAudioDelta(parsed.delta);
      else {
        const responseId = typeof parsed.response_id === 'string' && parsed.response_id
          ? parsed.response_id
          : voiceCurrentResponseId;
        handleVoiceAudioDelta(responseId, parsed.delta);
      }
      return;
    }
    if (type === 'session.output_audio.done') {
      if (activeTurn?.speak) markSpeakDone('audio');
      else {
        const responseId = typeof parsed.response_id === 'string' && parsed.response_id
          ? parsed.response_id
          : voiceCurrentResponseId;
        handleVoiceAudioDone(responseId);
      }
      return;
    }
    if (type === 'session.output_transcript.interrupted' || type === 'session.interruption') {
      const reason = typeof parsed.reason === 'string' && parsed.reason ? parsed.reason.slice(0, 80) : 'interrupted';
      const responseId = typeof parsed.response_id === 'string' && parsed.response_id
        ? parsed.response_id
        : voiceCurrentResponseId;
      if (activeTurn?.speak) {
        interruptTurnSpeechInternal(activeTurn, reason);
      }
      interruptVoiceOutput(reason);
      return;
    }
    if (type === 'session.thinking.appended') {
      const turn = activeTurn;
      if (turn?.speak) {
        turn.speak.thinkingAck = true;
        turn.speakCheck?.();
      }
      return;
    }
    if (type === 'session.usage.updated') {
      const sessionUsage = isRecord(parsed.usage) ? parsed.usage : null;
      if (sessionUsage) recordLiveSeconds(sessionUsage.seconds);
      return;
    }
    if (type === 'session.closed') {
      sessionClosed = true;
      closeReason = typeof parsed.reason === 'string' ? parsed.reason : null;
      const rawUsage = isRecord(parsed.usage) ? parsed.usage : null;
      closeUsage = rawUsage
        ? Object.fromEntries(Object.entries(rawUsage).filter(([key]) => /^[a-z0-9_]{1,40}$/i.test(key)).map(([key, value]) => [
            key,
            typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string' ? value : null,
          ]))
        : null;
      if (closeUsage && typeof closeUsage.seconds === 'number') recordLiveSeconds(closeUsage.seconds);
      foldLiveUsage();
      const waiter = terminatedWaiter;
      terminatedWaiter = null;
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter.resolve();
      }
      return;
    }
    if (type === 'error') {
      counters.errors += 1;
      const error = isRecord(parsed.error) ? parsed.error : parsed;
      lastError = formatLiveError(error, 'GPT-Live provider error.');
      if (status === 'connecting') {
        const waiter = startedWaiter;
        startedWaiter = null;
        if (waiter) {
          clearTimeout(waiter.timer);
          waiter.reject(new Error(lastError));
        }
      }
      if (activeTurn) {
        rejectActiveTurn(new Error(lastError));
      }
    }
  }

  function interruptTurnSpeechInternal(turn: ActiveTurn, reason: string): boolean {
    if (!turn?.speak) return false;
    turn.speak.cancelled = true;
    turn.speak.transcript = '';
    turn.speak.chunks.length = 0;
    turn.speak.bytes = 0;
    const finish = turn.speakFinish;
    if (finish) {
      finish();
      return true;
    }
    const abort = turn.onSpeechAbort;
    turn.onSpeechAbort = null;
    if (abort) {
      try {
        abort(reason || 'interrupted');
      } catch {
        // Observation callbacks cannot break cancellation.
      }
    }
    return false;
  }

  function cleanupSession(reason: string): void {
    const currentGrant = grantId;
    grantId = null;
    if (currentGrant) {
      try {
        options.registry.revoke(currentGrant, reason);
      } catch {
        // ignore
      }
    }
    if (adapter) {
      adapter.expire(reason);
      adapter = null;
    }
    if (openWaiter) {
      clearTimeout(openWaiter.timer);
      openWaiter.reject(new Error(lastError ?? `GPT-Live connection failed: ${reason}`));
      openWaiter = null;
    }
    if (startedWaiter) {
      clearTimeout(startedWaiter.timer);
      startedWaiter.reject(new Error(lastError ?? `GPT-Live session did not start: ${reason}`));
      startedWaiter = null;
    }
    if (activeTurn) rejectActiveTurn(new Error(`GPT-Live session ended: ${reason}`));
    stopAudioInputInternal(reason);
    interruptVoiceOutput(reason);
    foldLiveUsage();
    socket = null;
    status = 'disconnected';
  }

  function attachSocketListeners(ws: LiveSocketLike): void {
    ws.addEventListener('open', () => {
      if (socket !== ws) return;
      const waiter = openWaiter;
      openWaiter = null;
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter.resolve();
      }
    });
    ws.addEventListener('message', (event: any) => {
      if (socket !== ws) return;
      handleMessageEvent(event);
    });
    ws.addEventListener('error', (event: any) => {
      if (socket !== ws) return;
      counters.errors += 1;
      const httpStatus = extractErrorStatus(event) ?? extractErrorStatus(event?.error) ?? extractErrorStatus(event?.error?.cause);
      const detail = sanitizeErrorText(event?.error?.cause?.message)
        ?? sanitizeErrorText(event?.error?.message)
        ?? sanitizeErrorText(event?.message)
        ?? sanitizeErrorText(event?.reason);
      const message = detail
        ?? (httpStatus !== null
          ? `GPT-Live WebSocket handshake failed with HTTP ${httpStatus}.`
          : 'GPT-Live WebSocket handshake or connection failed before session.start (HTTP status was not exposed by this runtime).');
      const errorShape = { status: httpStatus, message, error: event?.error, code: event?.code };
      lastError = `${classifyLiveError(errorShape)}: ${message}`;
      if (httpStatus === 401) lastError = `authentication: ${message}`;
      if (httpStatus === 403 || httpStatus === 404) lastError = `model_access: ${message}`;
      if (httpStatus === 429) lastError = `rate_limit: ${message}`;
      if (status === 'connecting') {
        const waiter = startedWaiter;
        startedWaiter = null;
        if (waiter) {
          clearTimeout(waiter.timer);
          waiter.reject(new Error(lastError));
        }
        const open = openWaiter;
        openWaiter = null;
        if (open) {
          clearTimeout(open.timer);
          open.reject(new Error(lastError));
        }
      }
      if (activeTurn) rejectActiveTurn(new Error(lastError));
    });
    ws.addEventListener('close', (event: any) => {
      if (socket !== ws) return;
      const code = typeof event?.code === 'number' ? event.code : null;
      const reason = sanitizeErrorText(event?.reason) ?? 'socket closed';
      if (terminating) return;
      if (status !== 'disconnected') {
        if (!lastError && status !== 'closing') {
          lastError = `${code === 1006 ? 'connection' : 'other'}: GPT-Live socket closed (${code ?? 'unknown'}: ${reason}).`;
        } else if (lastError && code !== null && status === 'connecting') {
          lastError = `${lastError} (close code ${code}).`;
        }
        cleanupSession('socket closed');
      }
    });
  }

  function sessionStartPayload(): Record<string, unknown> {
    const briefing = connectCanvasBriefing;
    const briefingText = briefing
      ? `\n\nSession-start approved live canvas briefing: revision ${briefing.revision}. ${briefing.summary}` +
        `${briefing.intent ? ` Retained unfinished intent: ${briefing.intent}` : ''}` +
        ' Call read_live_canvas before continuing, extend only unfinished work with small validated patches, and never replay completed strokes.'
      : '';
    return {
      type: 'session.start',
      event_id: nextEventId('session_start'),
      session: {
        model: liveModel,
        ...(activeSpeechEagerness ? { speech_eagerness: activeSpeechEagerness } : {}),
        instructions: 'You are a concise StageMind guide for an active production. When the caller asks about the drawing, scene or show, delegate to the StageMind backend and use its structured tools. You cannot see rendered pixels or images; never claim visual perception. Keep spoken replies short.',
        audio: { format: { ...GPT_LIVE_AUDIO_FORMAT }, output: { voice } },
        delegation: {
          type: 'responses',
          responses: {
            model: backendModel,
            instructions: SHOW_TOOLS_BACKEND_INSTRUCTIONS + briefingText,
            tools: toResponsesToolDefinitions(SHOW_TOOL_DEFINITIONS),
            tool_choice: 'auto',
            parallel_tool_calls: true,
            max_output_tokens: 4096,
          },
        },
      },
    };
  }

  function createSocketDefault(url: string, init: { headers: Record<string, string> }): LiveSocketLike {
    if (options.createSocket) return options.createSocket(url, init);
    return new WebSocket(url, { headers: init.headers } as any) as unknown as LiveSocketLike;
  }

  const session: GptLiveSession = {
    state,
    isConfigured() {
      return Boolean(apiKey());
    },
    async connect() {
      if (status === 'connected' || status === 'connecting') {
        return { ok: false, error: 'A GPT-Live session is already active.', state: state() };
      }
      const key = apiKey();
      if (!key) {
        status = 'disconnected';
        lastError = 'OPENAI_API_KEY is not configured on the server. Set it and restart Canvas Studio.';
        return { ok: false, error: lastError, state: state() };
      }
      stopAudioInputInternal('reconnect');
      interruptVoiceOutput('reconnect');
      status = 'connecting';
      activeSpeechEagerness = configuredSpeechEagerness;
      lastError = null;
      closeReason = null;
      closeUsage = null;
      sessionClosed = false;
      terminatedAt = null;
      sessionLiveSeconds = null;
      sessionWallStart = null;
      terminating = false;
      const connectStarted = now();
      let context: GptLiveContext;
      connectCanvasBriefing = null;
      try {
        if (options.beforeConnect) await options.beforeConnect();
        context = options.resolveContext();
        const briefing = context.deps.liveCanvas?.briefing?.();
        connectCanvasBriefing = briefing
          ? { revision: briefing.revision, summary: briefing.summary, intent: briefing.intent }
          : null;
      } catch (error) {
        status = 'disconnected';
        lastError = error instanceof Error ? error.message : String(error);
        return { ok: false, error: lastError, state: state() };
      }
      generation = context.scope.sessionGeneration;
      const grant = options.registry.issueGrant({
        sessionGeneration: context.scope.sessionGeneration,
        productionId: context.scope.productionId,
        productionRevision: context.scope.productionRevision,
        activationEpoch: context.scope.activationEpoch,
        allowedTools: SHOW_TOOL_NAMES,
        showControlEnabled: true,
      });
      grantId = grant.id;
      const adapterOptions: LiveVoiceAdapterOptions = {
        registry: options.registry,
        grantId,
        resolveDeps: options.resolveContext,
        ...(options.dispatch ? { dispatch: options.dispatch } : {}),
        onToolResult: (info) => handleToolResult(info),
      };
      adapter = createLiveVoiceToolAdapter(adapterOptions);

      let ws: LiveSocketLike;
      try {
        ws = createSocketDefault(GPT_LIVE_WS_URL, { headers: { Authorization: `Bearer ${key}` } });
      } catch (error) {
        cleanupSession('socket creation failed');
        lastError = error instanceof Error ? error.message : String(error);
        return { ok: false, error: lastError, state: state() };
      }
      socket = ws;
      attachSocketListeners(ws);

      try {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Timed out opening GPT-Live WebSocket.')), connectTimeoutMs);
          (timer as { unref?: () => void }).unref?.();
          if (ws.readyState === SOCKET_OPEN) {
            clearTimeout(timer);
            resolve();
            return;
          }
          openWaiter = {
            resolve: () => resolve(),
            reject: (error) => reject(error),
            timer,
          };
        });
        const started = new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Timed out waiting for GPT-Live session.started.')), connectTimeoutMs);
          (timer as { unref?: () => void }).unref?.();
          startedWaiter = {
            resolve: () => resolve(),
            reject: (error) => reject(error),
            timer,
          };
        });
        if (!sendRaw(sessionStartPayload())) throw new Error('GPT-Live WebSocket is not open for session.start.');
        await started;
      } catch (error) {
        const rawMessage = error instanceof Error ? error.message : String(error);
        const safeMessage = sanitizeErrorText(rawMessage) ?? 'GPT-Live connection failed.';
        const classified = /^(authentication|model_access|rate_limit|insufficient_credits|handshake|connection|timeout|other):/.test(safeMessage)
          ? safeMessage
          : `${classifyLiveError({ message: safeMessage })}: ${safeMessage}`;
        lastError = classified;
        try { ws.close(); } catch { /* ignore */ }
        cleanupSession('connect failed');
        status = 'error';
        lastError = classified;
        return { ok: false, error: lastError, state: state() };
      }
      metrics.connectLatencyMs = Math.max(0, now() - connectStarted);
      appendMessage({ role: 'system', content: `Connected GPT-Live session (generation ${generation ?? '?'}, ${liveModel}, backend ${backendModel}).` });
      return { ok: true, state: state() };
    },
    interruptSpeech(reason = 'interrupted'): boolean {
      const typed = activeTurn ? interruptTurnSpeechInternal(activeTurn, reason) : false;
      const voice = interruptVoiceOutput(reason);
      if (typed && !voice) {
        voiceInterruptionCount += 1;
        voiceLastInterruptionReason = reason;
        voiceInterrupted = true;
        emitVoiceEvent({ type: 'interrupted', reason, responseId: voiceCurrentResponseId, at: now() });
      }
      return typed || voice;
    },
    startAudioInput(config) {
      if (status !== 'connected' || !socket || socket.readyState !== SOCKET_OPEN) {
        return { ok: false, error: 'GPT-Live session is not connected. Connect first.', code: 'session.not_connected', state: state() };
      }
      if (audioInputActive) {
        return { ok: false, error: 'Microphone input is already active.', code: 'microphone.duplicate', state: state() };
      }
      const normalized = normalizeMicrophoneStartConfig(config);
      if (!normalized.ok) {
        return { ok: false, error: normalized.error, code: 'microphone.config', state: state() };
      }
      audioInputConfig = normalized.config;
      audioInputMuted = normalized.config.muted;
      audioInputTracker.reset();
      audioInputStartedAt = now();
      audioInputStoppedAt = null;
      audioInputStoppedReason = null;
      audioInputCaptureId = newCaptureId();
      audioInputActive = true;
      voiceFirstInputAt = null;
      voiceFirstOutputAudioAt = null;
      voiceInputToOutputLatencyMs = null;
      voiceLastInputTranscript = '';
      voiceLastOutputTranscript = '';
      voiceTranscriptText = '';
      voiceCurrentResponseId = null;
      voiceThinking = false;
      emitVoiceEvent({ type: 'input-started', captureId: audioInputCaptureId, at: audioInputStartedAt });
      return { ok: true, captureId: audioInputCaptureId, state: state() };
    },
    appendAudioInput(chunk, meta = {}) {
      if (!audioInputActive) {
        return { ok: false, error: audioInputStoppedReason ? `Microphone input is stopped (${audioInputStoppedReason}).` : 'Microphone input is not active.', code: 'microphone.inactive', state: state() };
      }
      if (audioInputMuted) {
        return { ok: false, error: 'Microphone input is muted.', code: 'microphone.muted', state: state() };
      }
      if (status !== 'connected' || !socket || socket.readyState !== SOCKET_OPEN) {
        return { ok: false, error: 'GPT-Live session is not connected.', code: 'session.not_connected', state: state() };
      }
      if (typeof meta.captureId === 'string' && meta.captureId !== audioInputCaptureId) {
        return { ok: false, error: 'The microphone capture is stale; start the microphone again.', code: 'microphone.stale_capture', state: state() };
      }
      if (meta.sampleRate !== undefined && meta.sampleRate !== PCM_INPUT_SAMPLE_RATE) {
        return { ok: false, error: `Microphone audio must be ${PCM_INPUT_SAMPLE_RATE} Hz.`, code: 'audio.sample_rate', state: state() };
      }
      if (meta.channels !== undefined && meta.channels !== PCM_INPUT_CHANNELS) {
        return { ok: false, error: 'Microphone audio must be mono.', code: 'audio.channels', state: state() };
      }
      const decoded = decodePcm16Base64(chunk);
      if (!decoded.ok) {
        return { ok: false, error: decoded.error, code: decoded.code, state: state() };
      }
      const at = now();
      const level = analyzeInputLevels(decoded.samples);
      const durationMs = decoded.durationMs;
      const vad: VoiceActivityResult = audioInputDetector.process({ rms: level.rms, peak: level.peak, durationMs, at });
      audioInputTracker.noteVad(vad);
      const tracked = audioInputTracker.recordChunk({ at, seq: meta.seq ?? null, bytes: decoded.bytes, durationMs, level });
      if (!tracked.ok) {
        return { ok: false, error: 'Duplicate or out-of-order microphone chunk.', code: 'audio.duplicate', state: state() };
      }
      if (voiceFirstInputAt === null) voiceFirstInputAt = at;
      if (vad.speechStart) {
        voiceInterrupted = false;
        voiceThinking = false;
      }
      if (vad.speechEnd) voiceThinking = true;
      if (!sendRaw({ type: 'session.input_audio.append', audio: chunk })) {
        return { ok: false, error: 'GPT-Live WebSocket is not open for microphone audio.', code: 'session.send_failed', state: state() };
      }
      let bargeIn = false;
      if (vad.speechStart && (activeTurn?.speak || voiceAccumulator || voiceOutputActive)) {
        const typed = activeTurn ? interruptTurnSpeechInternal(activeTurn, 'barge-in') : false;
        const voice = interruptVoiceOutput('barge-in');
        if (typed && !voice) {
          voiceInterruptionCount += 1;
          voiceLastInterruptionReason = 'barge-in';
          voiceInterrupted = true;
          emitVoiceEvent({ type: 'interrupted', reason: 'barge-in', responseId: voiceCurrentResponseId, at });
        }
        bargeIn = typed || voice;
      }
      return {
        ok: true,
        bytes: decoded.bytes,
        durationMs,
        speech: vad.speech,
        speechStart: vad.speechStart,
        speechEnd: vad.speechEnd,
        bargeIn,
        state: state(),
      };
    },
    stopAudioInput(reason = 'operator') {
      stopAudioInputInternal(reason);
      return { ok: true, state: state() };
    },
    setAudioInputMuted(muted) {
      audioInputMuted = Boolean(muted);
      audioInputConfig = { ...audioInputConfig, muted: audioInputMuted };
      return { ok: true, muted: audioInputMuted, state: state() };
    },
    resetConversation() {
      messages.length = 0;
      toolActivity.length = 0;
      delegations.requests = 0;
      delegations.results = 0;
      delegations.failures = 0;
      delegations.lastTarget = null;
      delegations.lastDelegationId = null;
      delegations.lastAt = null;
      voiceLastInputTranscript = '';
      voiceLastOutputTranscript = '';
      voiceTranscriptText = '';
      voiceCurrentResponseId = null;
      voiceThinking = false;
      voiceInterrupted = false;
      voiceInterruptionCount = 0;
      voiceLastInterruptionReason = null;
      voiceInputToOutputLatencyMs = null;
      voiceOutputChunks = 0;
      voiceOutputBytes = 0;
      voiceFirstInputAt = null;
      voiceFirstOutputAudioAt = null;
      interruptedResponseIds.clear();
      voiceFinishedResponseIds.clear();
    },
    async disconnect() {
      const current = socket;
      if (current && current.readyState === SOCKET_OPEN) {
        try {
          sendRaw({ type: 'session.close', event_id: nextEventId('session_close') });
        } catch {
          // Best-effort close hint; local cleanup still revokes the capability.
        }
      }
      cleanupSession('disconnected by director');
      if (current) {
        try { current.close(1000, 'disconnect'); } catch { /* ignore */ }
      }
      return { ok: true, state: state() };
    },
    async terminate() {
      const current = socket;
      if (!current || current.readyState !== SOCKET_OPEN) {
        cleanupSession('terminated');
        if (current) {
          try { current.close(1000, 'terminate'); } catch { /* ignore */ }
        }
        return { ok: true, state: state() };
      }
      status = 'closing';
      terminating = true;
      const closed = new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          terminatedWaiter = null;
          resolve();
        }, terminateTimeoutMs);
        (timer as { unref?: () => void }).unref?.();
        terminatedWaiter = {
          resolve: () => resolve(),
          timer,
        };
      });
      const sent = sendRaw({ type: 'session.close', event_id: nextEventId('session_close') });
      if (!sent) {
        const waiter = terminatedWaiter;
        terminatedWaiter = null;
        if (waiter) clearTimeout(waiter.timer);
        closed.then(() => undefined);
      } else {
        await closed;
      }
      const clean = sessionClosed;
      cleanupSession('terminated');
      terminating = false;
      terminatedAt = now();
      if (!clean) {
        lastError = lastError ?? 'Timed out waiting for GPT-Live session.closed.';
      }
      try { current.close(1000, 'terminate'); } catch { /* ignore */ }
      return clean
        ? { ok: true, state: state() }
        : { ok: false, error: lastError ?? 'Termination did not receive session.closed.', state: state() };
    },
    async sendMessage(text, sendOptions = {}) {
      const messageText = typeof text === 'string' ? text.trim() : '';
      if (!messageText) {
        return {
          ok: false,
          error: 'A message is required.',
          reply: '',
          toolCalls: 0,
          tools: [],
          turnUsage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, responses: 0 },
          usage: { ...usage },
          audio: null,
          latencyMs: 0,
          state: state(),
        };
      }
      if (messageText.length > MAX_MESSAGE_CHARS) {
        return {
          ok: false,
          error: `Message exceeds ${MAX_MESSAGE_CHARS} characters.`,
          reply: '',
          toolCalls: 0,
          tools: [],
          turnUsage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, responses: 0 },
          usage: { ...usage },
          audio: null,
          latencyMs: 0,
          state: state(),
        };
      }
      if (status !== 'connected' || !socket || socket.readyState !== SOCKET_OPEN) {
        return {
          ok: false,
          error: 'GPT-Live session is not connected. Connect first.',
          reply: '',
          toolCalls: 0,
          tools: [],
          turnUsage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, responses: 0 },
          usage: { ...usage },
          audio: null,
          latencyMs: 0,
          state: state(),
        };
      }
      if (activeTurn) {
        return {
          ok: false,
          busy: true,
          error: 'A GPT-Live turn is already in progress.',
          reply: '',
          toolCalls: 0,
          tools: [],
          turnUsage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, responses: 0 },
          usage: { ...usage },
          audio: null,
          latencyMs: 0,
          state: state(),
        };
      }
      turnSequence += 1;
      const turnId = `live-turn-${turnSequence}`;
      const speakRequested = sendOptions.speak === true;
      const timeoutMs = sendOptions.timeoutMs ?? messageTimeoutMs;
      let resolveTurn!: ActiveTurn['resolve'];
      let rejectTurn!: ActiveTurn['reject'];
      const turnPromise = new Promise<Parameters<ActiveTurn['resolve']>[0]>((resolve, reject) => {
        resolveTurn = resolve;
        rejectTurn = reject;
      });
      const turn: ActiveTurn = {
        id: turnId,
        text: messageText,
        startedAt: now(),
        speakRequested,
        onSpeechChunk: sendOptions.onSpeechChunk ?? null,
        onSpeechComplete: sendOptions.onSpeechComplete ?? null,
        onSpeechAbort: sendOptions.onSpeechAbort ?? null,
        speechChunkSeq: 0,
        resolve: resolveTurn,
        reject: rejectTurn,
        timer: null,
        speakTimer: null,
        speakInterval: null,
        speakResult: null,
        backendDone: false,
        responseTexts: new Map(),
        currentResponseId: null,
        lastResponseText: '',
        firstResponseAt: null,
        tools: [],
        toolCalls: 0,
        turnUsage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, responses: 0 },
        speak: null,
        speakCheck: null,
        speakFinish: null,
      };
      activeTurn = turn;
      turn.timer = setTimeout(() => {
        if (activeTurn === turn) rejectActiveTurn(new Error(`GPT-Live response timed out after ${timeoutMs}ms.`));
      }, timeoutMs);
      (turn.timer as { unref?: () => void }).unref?.();
      appendMessage({ role: 'user', content: messageText, turnId });
      try {
        const userEventId = nextEventId('typed_user');
        const sentUser = sendRaw({
          type: EVENTS.responseItemCreate,
          event_id: userEventId,
          item: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: messageText }],
          },
        });
        const sentCreate = sentUser && sendRaw(responseCreateEvent(nextEventId('typed_create')));
        if (!sentCreate) throw new Error('GPT-Live WebSocket was not open when sending the typed message.');
        const completed = await turnPromise;
        return {
          ok: true,
          reply: completed.reply,
          toolCalls: completed.toolCalls,
          tools: completed.tools,
          turnUsage: completed.turnUsage,
          usage: { ...usage, estimatedCostUsd: { ...usage.estimatedCostUsd } },
          audio: completed.audio,
          latencyMs: Math.max(0, now() - turn.startedAt),
          state: state(),
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (activeTurn === turn) {
          activeTurn = null;
          clearTurnTimers(turn);
        }
        appendMessage({ role: 'assistant', content: `GPT-Live error: ${message}`, turnId, error: true });
        lastError = sanitizeErrorText(message) ?? message;
        return {
          ok: false,
          error: lastError,
          reply: '',
          toolCalls: turn.toolCalls,
          tools: turn.tools,
          turnUsage: turn.turnUsage,
          usage: { ...usage, estimatedCostUsd: { ...usage.estimatedCostUsd } },
          audio: null,
          latencyMs: Math.max(0, now() - turn.startedAt),
          state: state(),
        };
      } finally {
        if (activeTurn === turn) {
          activeTurn = null;
          clearTurnTimers(turn);
        }
      }
    },
  };
  return session;
}
