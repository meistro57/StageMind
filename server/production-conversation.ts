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
  liveSpeechSuppressionReason,
  type AudioOutputOwner,
  type LiveSpeechRouter,
  type LiveSpeechRouterState,
  type LiveSpeechStream,
  type SpeechPlayResult,
} from './live-speech.ts';
import type { LiveSafety, LiveScope } from './live-visual.ts';
import type { ShowToolDeps, ShowToolRegistry } from './show-tools.ts';
import type { SpeechEagerness } from './protocol.ts';
import type {
  GptLiveAudioInputAppendResult,
  GptLiveAudioInputState,
  GptLiveAudioInputStartResult,
  GptLiveVoiceEvent,
  GptLiveVoiceState,
} from './gpt-live-session.ts';

export interface ProductionConversationContext {
  deps: ShowToolDeps;
  scope: LiveScope;
  safety: LiveSafety;
}

export interface ProductionSessionState {
  maxSeconds: number | null;
  remainingSeconds: number | null;
  expired: boolean;
  scope: LiveScope | null;
}

export interface ProductionConversationState {
  live: GptLiveState;
  audioOutput: AudioOutputOwner;
  speech: LiveSpeechRouterState;
  showControlEnabled: boolean;
  microphone: GptLiveAudioInputState;
  voice: GptLiveVoiceState;
  session: ProductionSessionState;
}

export interface ProductionMicrophoneCommandResult {
  ok: boolean;
  error?: string;
  code?: string;
  captureId?: string;
  state: ProductionConversationState;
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
  maxSessionSeconds?: number;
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
  startMicrophone(config?: unknown): ProductionMicrophoneCommandResult;
  appendAudioInput(input: { chunk: unknown; seq?: number; captureId?: string; sampleRate?: number; channels?: number }): Promise<GptLiveAudioInputAppendResult & { conversation: ProductionConversationState }>;
  stopMicrophone(reason?: string): { ok: boolean; state: ProductionConversationState };
  setMicrophoneMuted(muted: boolean): { ok: boolean; muted?: boolean; error?: string; state: ProductionConversationState };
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
  const now = options.now ?? options.gptLive?.now ?? Date.now;
  const speechRouter: LiveSpeechRouter = createLiveSpeechRouter({
    publish: (event) => options.bus.publish(event),
    safety: options.liveSafety,
    now,
  });
  const speechEagerness = options.speechEagerness ?? options.gptLive?.speechEagerness;
  let conversationScope: LiveScope | null = null;
  let voiceStream: { stream: LiveSpeechStream; owner: AudioOutputOwner } | null = null;
  let lastActivitySignature = '';

  function microphoneView(): GptLiveAudioInputState {
    const input = session.state().audioInput;
    const safetyReason = liveSpeechSuppressionReason(options.liveSafety());
    return {
      ...input,
      transmitting: input.transmitting && safetyReason === null,
    };
  }

  function sessionState(): ProductionSessionState {
    const live = session.state();
    const maxSeconds = typeof options.maxSessionSeconds === 'number' && Number.isFinite(options.maxSessionSeconds)
      ? Math.max(0, options.maxSessionSeconds)
      : null;
    let remainingSeconds: number | null = null;
    let expired = false;
    if (maxSeconds !== null && typeof live.connectedAt === 'number') {
      const deadline = live.connectedAt + maxSeconds * 1000;
      remainingSeconds = Math.max(0, Math.ceil((deadline - now()) / 1000));
      expired = remainingSeconds === 0;
    }
    return {
      maxSeconds,
      remainingSeconds,
      expired,
      scope: conversationScope,
    };
  }

  function publishActivity(force = false): void {
    const live = session.state();
    const microphone = microphoneView();
    const speech = speechRouter.state();
    const speaking = Boolean(speech.activeUtteranceId || live.voiceSession.outputActive);
    const thinking = Boolean(live.turnInFlight || live.voiceSession.thinking) && !speaking;
    const payload = {
      active: Boolean(microphone.transmitting || thinking || speaking),
      listening: Boolean(microphone.transmitting),
      thinking,
      speaking,
      status: live.status,
      owner: speech.owner,
      sessionGeneration: live.generation,
      at: now(),
    };
    const signature = JSON.stringify({
      active: payload.active,
      listening: payload.listening,
      thinking: payload.thinking,
      speaking: payload.speaking,
      status: payload.status,
      owner: payload.owner,
      sessionGeneration: payload.sessionGeneration,
    });
    if (!force && signature === lastActivitySignature) return;
    lastActivitySignature = signature;
    options.bus.publish({ type: 'conversation-activity', payload });
  }

  function handleVoiceEvent(event: GptLiveVoiceEvent): void {
    if (event.type === 'output-start') {
      if (voiceStream) {
        voiceStream.stream.cancel('superseded');
        voiceStream = null;
      }
    } else if (event.type === 'output-chunk') {
      const safetyReason = liveSpeechSuppressionReason(options.liveSafety());
      const ownerNow = speechRouter.owner();
      if (safetyReason || ownerNow === 'off') {
        publishActivity();
        return;
      }
      if (!voiceStream || voiceStream.owner !== ownerNow) {
        if (voiceStream) {
          voiceStream.stream.cancel('owner-changed');
          voiceStream = null;
        }
        const opened = speechRouter.openStream();
        if (!opened.ok || !opened.stream) {
          publishActivity();
          return;
        }
        voiceStream = { stream: opened.stream, owner: opened.owner };
      }
      if (!voiceStream.stream.pushChunk(event.delta, { bytes: event.bytes, nonSilent: event.nonSilent })) {
        voiceStream.stream.cancel('stream-cancelled');
        voiceStream = null;
      }
    } else if (event.type === 'output-end') {
      if (voiceStream) {
        const activeStream = voiceStream.stream;
        voiceStream = null;
        activeStream.finish({
          ...(event.audio.transcript ? { transcript: event.audio.transcript } : {}),
          latencyMs: event.audio.latencyMs,
          bytes: event.audio.bytes,
          chunkCount: event.audio.chunks.length,
          nonSilentChunks: event.audio.nonSilentChunks,
        });
      }
    } else if (event.type === 'output-interrupted' || event.type === 'interrupted') {
      if (voiceStream) {
        voiceStream.stream.cancel(event.reason);
        voiceStream = null;
      }
    }
    publishActivity();
  }

  const session = createGptLiveSession({
    ...(options.gptLive ?? {}),
    ...(speechEagerness === undefined ? {} : { speechEagerness }),
    now,
    apiKey: options.apiKey,
    liveModel: options.liveModel ?? DEFAULT_GPT_LIVE_MODEL,
    backendModel: options.backendModel ?? DEFAULT_GPT_LIVE_BACKEND_MODEL,
    voice: options.voice ?? DEFAULT_GPT_LIVE_VOICE,
    registry: options.registry,
    resolveContext: options.resolveContext,
    beforeConnect: async () => {
      speechRouter.cancel('reconnect');
      if (voiceStream) {
        voiceStream.stream.cancel('reconnect');
        voiceStream = null;
      }
      await options.beforeConnect();
    },
    onVoiceEvent: handleVoiceEvent,
  });

  function state(): ProductionConversationState {
    return {
      live: session.state(),
      audioOutput: speechRouter.owner(),
      speech: speechRouter.state(),
      showControlEnabled: options.showControl.enabled(),
      microphone: microphoneView(),
      voice: session.state().voiceSession,
      session: sessionState(),
    };
  }

  function cancelSpeech(reason: string): boolean {
    const speechInterrupted = session.interruptSpeech(reason);
    const speechCancelled = speechRouter.cancel(reason);
    if (voiceStream) {
      voiceStream.stream.cancel(reason);
      voiceStream = null;
    }
    return speechInterrupted || speechCancelled;
  }

  const controller: ProductionConversationController = {
    state,
    live: () => session,
    async connect() {
      speechRouter.cancel('reconnect');
      const result = await session.connect();
      if (result.ok) {
        try {
          conversationScope = options.resolveContext().scope;
        } catch {
          conversationScope = null;
        }
        speechRouter.setGeneration(result.state.generation ?? 0);
        speechRouter.onSafety(options.liveSafety());
      }
      publishActivity();
      return { ...(result.ok ? { ok: true } : { ok: false, error: result.error ?? 'Could not connect GPT-Live.' }), state: state() };
    },
    async disconnect() {
      session.stopAudioInput('disconnect');
      speechRouter.cancel('disconnect');
      if (voiceStream) {
        voiceStream.stream.cancel('disconnect');
        voiceStream = null;
      }
      const result = await session.disconnect();
      options.onGrantRevoked?.('grant-revoked');
      publishActivity();
      return { ok: result.ok, state: state() };
    },
    async terminate() {
      session.stopAudioInput('terminate');
      speechRouter.cancel('terminate');
      if (voiceStream) {
        voiceStream.stream.cancel('terminate');
        voiceStream = null;
      }
      const result = await session.terminate();
      options.onGrantRevoked?.('grant-revoked');
      publishActivity();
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
      if (voiceStream) {
        voiceStream.stream.cancel('new-turn');
        voiceStream = null;
      }
      publishActivity();
      const streamState: { stream: LiveSpeechStream | null; result: SpeechPlayResult | null; owner: AudioOutputOwner } = {
        stream: null,
        result: null,
        owner: ownerAtStart,
      };
      const ensureStream = (): boolean => {
        if (streamState.stream) return true;
        if (!speakAllowed) return false;
        const ownerNow = speechRouter.owner();
        if (ownerNow === 'off') {
          suppressedReason = suppressedReason ?? 'output-off';
          return false;
        }
        if (ownerNow !== ownerAtStart) {
          suppressedReason = suppressedReason ?? 'owner-changed';
          return false;
        }
        const safetyNow = liveSpeechSuppressionReason(options.liveSafety());
        if (safetyNow) {
          suppressedReason = suppressedReason ?? safetyNow;
          return false;
        }
        const opened = speechRouter.openStream();
        if (!opened.ok || !opened.stream) {
          suppressedReason = suppressedReason ?? opened.suppressedReason ?? 'suppressed';
          return false;
        }
        streamState.stream = opened.stream;
        streamState.owner = opened.owner;
        return true;
      };
      const result = await session.sendMessage(messageText, {
        speak: speakAllowed,
        onSpeechChunk: (chunk) => {
          if (!ensureStream() || !streamState.stream) return;
          if (!streamState.stream.pushChunk(chunk.delta, { bytes: chunk.bytes, nonSilent: chunk.nonSilent })) {
            streamState.result = { delivered: false, owner: streamState.owner, chunkCount: 0, bytes: 0, suppressedReason: 'stream-cancelled' };
          }
        },
        onSpeechComplete: (audioResult) => {
          if (!streamState.stream) {
            if (audioResult.cancelled) suppressedReason = suppressedReason ?? 'cancelled';
            return;
          }
          const activeStream = streamState.stream;
          streamState.stream = null;
          if (audioResult.cancelled) {
            activeStream.cancel('cancelled');
            streamState.result = { delivered: false, owner: streamState.owner, chunkCount: 0, bytes: 0, suppressedReason: 'cancelled' };
            return;
          }
          streamState.result = activeStream.finish({
            ...(audioResult.transcript ? { transcript: audioResult.transcript } : {}),
            latencyMs: audioResult.latencyMs,
            bytes: audioResult.bytes,
            chunkCount: audioResult.chunks.length,
            nonSilentChunks: audioResult.nonSilentChunks,
          });
        },
        onSpeechAbort: (reason) => {
          if (streamState.stream) {
            streamState.stream.cancel(reason);
            streamState.stream = null;
          }
          if (!suppressedReason) suppressedReason = reason;
        },
      });
      if (streamState.stream) {
        streamState.stream.cancel('turn-ended');
        streamState.stream = null;
      }
      let audio: ProductionSpeechDelivery | null = null;
      if (result.audio) {
        if (result.audio.cancelled) suppressedReason = suppressedReason ?? 'cancelled';
        else if (!speakAllowed) suppressedReason = suppressedReason ?? 'speech-not-requested';
        const streamResult = streamState.result;
        const delivered = streamResult?.delivered === true && !result.audio.cancelled;
        const deliveredOwner = streamResult?.owner === 'director' || streamResult?.owner === 'stage' ? streamResult.owner : ownerAtStart;
        const deliverySuppressedReason = streamResult?.suppressedReason ?? suppressedReason;
        audio = deliveryMetadata(result.audio, deliveredOwner, {
          delivered,
          ...(streamResult?.utteranceId ? { utteranceId: streamResult.utteranceId } : {}),
          ...(deliverySuppressedReason ? { suppressedReason: deliverySuppressedReason } : {}),
          chunkCount: delivered ? streamResult?.chunkCount ?? 0 : 0,
          bytes: delivered ? streamResult?.bytes ?? 0 : 0,
          nonSilentChunks: result.audio.nonSilentChunks,
        });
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
        conversation: (publishActivity(), state()),
      };
    },
    setAudioOutput(owner) {
      if (owner !== 'off' && owner !== 'director' && owner !== 'stage') {
        return { ok: false, error: 'outputOwner must be off, director or stage.', state: state() };
      }
      speechRouter.setOwner(owner);
      publishActivity();
      return { ok: true, state: state() };
    },
    interrupt(reason = 'interrupted') {
      const speechInterrupted = session.interruptSpeech(reason);
      const speechCancelled = speechRouter.cancel(reason);
      if (voiceStream) {
        voiceStream.stream.cancel(reason);
        voiceStream = null;
      }
      publishActivity();
      return { ok: true, speechInterrupted, speechCancelled, state: state() };
    },
    startMicrophone(config) {
      const live = session.state();
      if (live.status !== 'connected') {
        return { ok: false, error: 'Connect GPT-Live before enabling the microphone.', code: 'session.not_connected', state: state() };
      }
      const suppression = liveSpeechSuppressionReason(options.liveSafety());
      if (suppression) {
        return { ok: false, error: `Microphone is blocked while ${suppression}.`, code: 'safety', state: state() };
      }
      const started: GptLiveAudioInputStartResult = session.startAudioInput(config ?? {});
      publishActivity(true);
      if (!started.ok) {
        return { ok: false, error: started.error ?? 'Could not start microphone input.', ...(started.code ? { code: started.code } : {}), state: state() };
      }
      return { ok: true, ...(started.captureId ? { captureId: started.captureId } : {}), state: state() };
    },
    async appendAudioInput(input) {
      const suppression = liveSpeechSuppressionReason(options.liveSafety());
      if (suppression) {
        session.stopAudioInput(`safety:${suppression}`);
        publishActivity(true);
        return {
          ok: false,
          error: `Microphone input stopped while ${suppression}.`,
          code: 'safety',
          state: session.state(),
          conversation: state(),
        };
      }
      const result = session.appendAudioInput(input.chunk, {
        ...(typeof input.seq === 'number' ? { seq: input.seq } : {}),
        ...(typeof input.captureId === 'string' ? { captureId: input.captureId } : {}),
        ...(typeof input.sampleRate === 'number' ? { sampleRate: input.sampleRate } : {}),
        ...(typeof input.channels === 'number' ? { channels: input.channels } : {}),
      });
      publishActivity();
      return { ...result, conversation: state() };
    },
    stopMicrophone(reason = 'operator') {
      session.stopAudioInput(reason);
      publishActivity(true);
      return { ok: true, state: state() };
    },
    setMicrophoneMuted(muted) {
      const result = session.setAudioInputMuted(Boolean(muted));
      publishActivity(true);
      return {
        ok: result.ok,
        ...(result.muted === undefined ? {} : { muted: result.muted }),
        ...(result.error ? { error: result.error } : {}),
        state: state(),
      };
    },
    onSafetyChange(safety) {
      const reason = liveSpeechSuppressionReason(safety);
      if (reason) {
        session.stopAudioInput(`safety:${reason}`);
      }
      const routerCancelled = speechRouter.onSafety(safety);
      const interrupted = reason ? session.interruptSpeech(`safety:${reason}`) : false;
      if (voiceStream) {
        if (reason) voiceStream.stream.cancel(reason);
        if (reason) voiceStream = null;
      }
      publishActivity();
      return routerCancelled || interrupted;
    },
    async onProductionChange() {
      session.stopAudioInput('production-changed');
      speechRouter.cancel('production-changed');
      if (voiceStream) {
        voiceStream.stream.cancel('production-changed');
        voiceStream = null;
      }
      await session.disconnect();
      session.resetConversation();
      conversationScope = null;
      publishActivity(true);
      return state();
    },
    async shutdown() {
      session.stopAudioInput('server-shutdown');
      speechRouter.cancel('server-shutdown');
      if (voiceStream) {
        voiceStream.stream.cancel('server-shutdown');
        voiceStream = null;
      }
      publishActivity();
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
