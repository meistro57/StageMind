import type { Bus, LiveSpeechPayload } from './events.ts';
import {
  createGptLiveSession,
  DEFAULT_GPT_LIVE_BACKEND_MODEL,
  DEFAULT_GPT_LIVE_MODEL,
  DEFAULT_GPT_LIVE_VOICE,
  type GptLiveAudioResult,
  type GptLiveSendResult,
  type GptLiveSession,
  type GptLiveSessionOptions,
  type GptLiveState,
  type GptLiveToolActivity,
  type GptLiveUsage,
} from './gpt-live-session.ts';
import {
  createLiveSpeechRouter,
  liveSpeechAllowed,
  liveSpeechSuppressionReason,
  type AudioOutputOwner,
  type LiveSpeechRouter,
  type LiveSpeechRouterState,
} from './live-speech.ts';
import type { LiveSafety, LiveScope } from './live-visual.ts';
import type { ShowToolDeps, ShowToolRegistry } from './show-tools.ts';
import type { SpeechEagerness } from './protocol.ts';

export interface ProductionConversationContext {
  deps: ShowToolDeps;
  scope: LiveScope;
  safety: LiveSafety;
}

export interface ProductionConversationState {
  live: GptLiveState;
  audioOutput: AudioOutputOwner;
  speech: LiveSpeechRouterState;
  showControlEnabled: boolean;
}

export interface ProductionSpeechDelivery {
  owner: AudioOutputOwner;
  delivered: boolean;
  utteranceId?: string;
  suppressedReason?: string;
  chunkCount: number;
  bytes: number;
  nonSilentChunks: number;
  transcript: string;
  latencyMs: number | null;
  cancelled: boolean;
  timedOut: boolean;
}

export interface ProductionConversationMessageResult {
  ok: boolean;
  busy?: boolean;
  error?: string;
  reply: string;
  toolCalls: number;
  tools: GptLiveToolActivity[];
  turnUsage: GptLiveSendResult['turnUsage'];
  usage: GptLiveUsage;
  audio: ProductionSpeechDelivery | null;
  latencyMs: number;
  live: GptLiveState;
  conversation: ProductionConversationState;
}

export interface ProductionConversationOptions {
  apiKey: string | (() => string | undefined);
  liveModel?: string;
  backendModel?: string;
  voice?: string;
  speechEagerness?: SpeechEagerness;
  registry: ShowToolRegistry;
  showControl: { enabled(): boolean };
  bus: Bus;
  liveSafety: () => LiveSafety;
  resolveContext: () => ProductionConversationContext;
  beforeConnect: () => void | Promise<void>;
  onGrantRevoked?: (reason: string) => void;
  now?: () => number;
  gptLive?: Omit<
    Partial<GptLiveSessionOptions>,
    'apiKey' | 'liveModel' | 'backendModel' | 'voice' | 'registry' | 'resolveContext' | 'beforeConnect'
  >;
}

export interface ProductionConversationController {
  state(): ProductionConversationState;
  live(): GptLiveSession;
  connect(): Promise<{ ok: boolean; error?: string; state: ProductionConversationState }>;
  disconnect(): Promise<{ ok: boolean; state: ProductionConversationState }>;
  terminate(): Promise<{ ok: boolean; error?: string; state: ProductionConversationState }>;
  message(input: { message: string; speak?: boolean }): Promise<ProductionConversationMessageResult>;
  setAudioOutput(owner: AudioOutputOwner): { ok: boolean; error?: string; state: ProductionConversationState };
  interrupt(reason?: string): { ok: boolean; speechInterrupted: boolean; speechCancelled: boolean; state: ProductionConversationState };
  onSafetyChange(safety: LiveSafety): boolean;
  onProductionChange(): Promise<ProductionConversationState>;
  shutdown(): Promise<void>;
}

function deliveryMetadata(audio: GptLiveAudioResult, owner: AudioOutputOwner, extra: Partial<ProductionSpeechDelivery>): ProductionSpeechDelivery {
  return {
    owner,
    delivered: false,
    chunkCount: 0,
    bytes: 0,
    nonSilentChunks: 0,
    transcript: audio.transcript ?? '',
    latencyMs: typeof audio.latencyMs === 'number' ? audio.latencyMs : null,
    cancelled: audio.cancelled === true,
    timedOut: audio.timedOut === true,
    ...extra,
  };
}

export function createProductionConversation(options: ProductionConversationOptions): ProductionConversationController {
  const now = options.now ?? Date.now;
  const speechRouter: LiveSpeechRouter = createLiveSpeechRouter({
    publish: (event) => options.bus.publish(event),
    safety: options.liveSafety,
    now,
  });
  const speechEagerness = options.speechEagerness ?? options.gptLive?.speechEagerness;
  const session = createGptLiveSession({
    ...(options.gptLive ?? {}),
    ...(speechEagerness === undefined ? {} : { speechEagerness }),
    apiKey: options.apiKey,
    liveModel: options.liveModel ?? DEFAULT_GPT_LIVE_MODEL,
    backendModel: options.backendModel ?? DEFAULT_GPT_LIVE_BACKEND_MODEL,
    voice: options.voice ?? DEFAULT_GPT_LIVE_VOICE,
    registry: options.registry,
    resolveContext: options.resolveContext,
    beforeConnect: async () => {
      speechRouter.cancel('reconnect');
      await options.beforeConnect();
    },
  });

  function state(): ProductionConversationState {
    return {
      live: session.state(),
      audioOutput: speechRouter.owner(),
      speech: speechRouter.state(),
      showControlEnabled: options.showControl.enabled(),
    };
  }

  function cancelSpeech(reason: string): boolean {
    const speechInterrupted = session.interruptSpeech(reason);
    const speechCancelled = speechRouter.cancel(reason);
    return speechInterrupted || speechCancelled;
  }

  const controller: ProductionConversationController = {
    state,
    live: () => session,
    async connect() {
      speechRouter.cancel('reconnect');
      const result = await session.connect();
      if (result.ok) {
        speechRouter.setGeneration(result.state.generation ?? 0);
        speechRouter.onSafety(options.liveSafety());
      }
      return { ...(result.ok ? { ok: true } : { ok: false, error: result.error ?? 'Could not connect GPT-Live.' }), state: state() };
    },
    async disconnect() {
      speechRouter.cancel('disconnect');
      const result = await session.disconnect();
      options.onGrantRevoked?.('grant-revoked');
      return { ok: result.ok, state: state() };
    },
    async terminate() {
      speechRouter.cancel('terminate');
      const result = await session.terminate();
      options.onGrantRevoked?.('grant-revoked');
      return {
        ...(result.ok ? { ok: true } : { ok: false, error: result.error ?? 'Termination did not complete cleanly.' }),
        state: state(),
      };
    },
    async message(input) {
      const messageText = typeof input.message === 'string' ? input.message.trim() : '';
      if (!messageText) {
        return {
          ok: false,
          error: 'A message is required.',
          reply: '',
          toolCalls: 0,
          tools: [],
          turnUsage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, responses: 0 },
          usage: session.state().usage,
          audio: null,
          latencyMs: 0,
          live: session.state(),
          conversation: state(),
        };
      }
      const ownerAtStart = speechRouter.owner();
      const safetyAtStart = options.liveSafety();
      let suppressedReason: string | null = liveSpeechSuppressionReason(safetyAtStart);
      if (!suppressedReason && ownerAtStart === 'off' && input.speak === true) suppressedReason = 'output-off';
      const speakAllowed = input.speak === true && suppressedReason === null;
      if (speechRouter.state().activeUtteranceId) speechRouter.cancel('new-turn');
      const result = await session.sendMessage(messageText, { speak: speakAllowed });
      let audio: ProductionSpeechDelivery | null = null;
      if (result.audio) {
        const ownerNow = speechRouter.owner();
        const safetyNowReason = liveSpeechSuppressionReason(options.liveSafety());
        if (result.audio.cancelled) suppressedReason = 'cancelled';
        else if (!speakAllowed) suppressedReason = suppressedReason ?? 'speech-not-requested';
        else if (ownerNow === 'off') suppressedReason = 'output-off';
        else if (safetyNowReason) suppressedReason = safetyNowReason;
        else if (ownerNow !== ownerAtStart) suppressedReason = 'owner-changed';
        if (!suppressedReason && liveSpeechAllowed(options.liveSafety())) {
          const played = speechRouter.play({
            chunks: result.audio.chunks,
            ...(result.audio.transcript ? { transcript: result.audio.transcript } : {}),
            bytes: result.audio.bytes,
            nonSilentChunks: result.audio.nonSilentChunks,
            latencyMs: result.audio.latencyMs,
          });
          audio = deliveryMetadata(result.audio, played.owner, {
            delivered: played.delivered,
            ...(played.utteranceId ? { utteranceId: played.utteranceId } : {}),
            ...(played.suppressedReason ? { suppressedReason: played.suppressedReason } : {}),
            chunkCount: played.chunkCount,
            bytes: played.bytes,
            nonSilentChunks: result.audio.nonSilentChunks,
          });
        } else {
          audio = deliveryMetadata(result.audio, ownerAtStart, {
            delivered: false,
            ...(suppressedReason ? { suppressedReason } : {}),
          });
        }
      }
      return {
        ok: result.ok,
        ...(result.busy ? { busy: true } : {}),
        ...(result.error ? { error: result.error } : {}),
        reply: result.reply,
        toolCalls: result.toolCalls,
        tools: result.tools,
        turnUsage: result.turnUsage,
        usage: result.usage,
        audio,
        latencyMs: result.latencyMs,
        live: result.state,
        conversation: state(),
      };
    },
    setAudioOutput(owner) {
      if (owner !== 'off' && owner !== 'director' && owner !== 'stage') {
        return { ok: false, error: 'outputOwner must be off, director or stage.', state: state() };
      }
      speechRouter.setOwner(owner);
      return { ok: true, state: state() };
    },
    interrupt(reason = 'interrupted') {
      const speechInterrupted = session.interruptSpeech(reason);
      const speechCancelled = speechRouter.cancel(reason);
      return { ok: true, speechInterrupted, speechCancelled, state: state() };
    },
    onSafetyChange(safety) {
      const reason = liveSpeechSuppressionReason(safety);
      const routerCancelled = speechRouter.onSafety(safety);
      const interrupted = reason ? session.interruptSpeech(`safety:${reason}`) : false;
      return routerCancelled || interrupted;
    },
    async onProductionChange() {
      speechRouter.cancel('production-changed');
      await session.disconnect();
      return state();
    },
    async shutdown() {
      speechRouter.cancel('server-shutdown');
      try {
        const live = session.state();
        if (live.status === 'connected' || live.status === 'connecting' || live.status === 'closing') {
          await session.terminate();
        } else {
          await session.disconnect();
        }
      } catch {
        // Best-effort shutdown cleanup; the process is exiting.
      }
      options.onGrantRevoked?.('server-shutdown');
    },
  };
  return controller;
}

export type { LiveSpeechPayload };
