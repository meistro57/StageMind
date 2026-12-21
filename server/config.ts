import { hotspotBindAddress } from './ad-hoc.ts';
import {
  DEFAULT_GPT_LIVE_MODEL,
  GPT_LIVE_MODELS,
  ROLLBACK_GPT_LIVE_MODEL,
  effectiveSpeechEagerness,
  isSpeechEagerness,
  isSupportedGptLiveModel,
  type SpeechEagerness,
} from './protocol.ts';

export interface Settings {
  apiKey: string;
  liveModel: string;
  backendModel: string;
  /** Built-in voice name. Placeholder until Eli's voice contract lands. */
  voice: string;
  /**
   * session.speech_eagerness for GPT-Live 1.2, bounded to low/medium/high.
   * Omitted when unset (provider default medium) and omitted on the explicit
   * GPT-Live 1.1 rollback so the old wire payload stays unchanged.
   */
  speechEagerness?: SpeechEagerness;
  /**
   * Spoken persona for live sessions. 'guide' is the shipped voice bench;
   * 'eli' switches the session to the owner-approved private conversation
   * persona (warm British, collaborative). This changes only the spoken
   * instructions -- not the audible voice, which stays a built-in name.
   */
  conversationMode: 'guide' | 'eli';
  /**
   * Eli Context Gateway (private mode only). All three must be set for the
   * gateway to exist: the credential, the loopback bridge URL, and the switch.
   * In public/guide mode the switch is ignored, and the credential is never
   * read into a session. The token lives only in this process's environment.
   */
  contextEnabled: boolean;
  contextBridgeUrl?: string;
  contextBridgeToken?: string;
  /** Collections the gateway may read; defaults to shared knowledge only. */
  contextCollections: string[];
  /**
   * Whether a private session may be told the presenter note for the CURRENT
   * slide. Default 'off': notes are director-only everywhere else in this server,
   * and briefly speaking them into an audience-facing room is exactly the mistake
   * that rule exists to prevent. Requires private mode to take effect.
   */
  presenterNotes: 'off' | 'current';
  contextStoreDir?: string;
  contextRetention: boolean;
  contextBudgetChars: number;
  contextQdrantUrl?: string;
  contextQdrantCollection?: string;
  contextQdrantApiKey?: string;
  port: number;
  origin: string;
  maxSessionSeconds: number;
  /**
   * Server-enforced session reaper. When true (default) the server hangs up
   * every session this many seconds after creation, regardless of what the
   * browser does. A client timer cannot survive a closed lid, a dead laptop or
   * a dropped VPN, so the cap has to live here to mean anything.
   */
  sessionReaper: boolean;
  /**
   * Sent as session.idle_timeout_s (provider-verified 5..60 whole seconds).
   * When set, the provider returns the session to standby -- billed at a lower
   * rate than active time -- after that many seconds with no input or output
   * transcript. Omitted by default so Phase 1 behaviour is unchanged.
   */
  idleTimeoutSeconds?: number;
  /**
   * Phase 2 stage. Bind address for the server.
   *
   * Defaults to 127.0.0.1: the bench is private unless asked otherwise. Setting
   * HOST to a LAN address exposes the audience display, which is fine, and the
   * director console, which is why a token becomes mandatory in that case.
   */
  host: string;
  /** Bearer token required for director controls from non-loopback clients. */
  directorToken: string;
  /** Minimum length for a director token. Short enough to type, long enough to matter. */
  deckPath?: string;
  /**
   * Ad-hoc hotspot mode (issue #17). When true, the server binds to the
   * laptop's own hotspot address so a phone on the hosted AP reaches the stage
   * directly, with no shared network. Still requires DIRECTOR_TOKEN (reuses
   * stageProblems); never touches the network itself — the operator runs
   * scripts/ad-hoc-hotspot.sh separately. Explicit HOST wins over this mode.
   */
  hotspotMode: boolean;
  /**
   * Opt-in Live Web Stage (Epic #44 / Slice 1 #45). Default false: legacy
   * slide/SVG stage and productions remain unchanged unless explicitly enabled.
   */
  webStageEnabled: boolean;
  /**
   * Opt-in isolated custom HTML/CSS/JS blocks inside Web Stage (Slice 4 / #48).
   * Default false (fail-closed). Requires WEB_STAGE_ENABLED=1 AND explicit
   * WEB_STAGE_CUSTOM_CODE_ENABLED=1; even when enabled, Direct mode cannot
   * publish custom code and Director code review + exact-revision SHA-256
   * approval is mandatory.
   */
  webStageCustomCodeEnabled: boolean;
}

const MODEL_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const VOICE_NAME = /^[a-z][a-z0-9_-]{0,31}$/;

function integer(env: NodeJS.ProcessEnv, key: string, fallback: number, min: number, max: number) {
  const raw = env[key];
  const value = raw ? Number(raw) : fallback;
  if (!Number.isInteger(value) || value < min || value > max)
    throw new Error(`${key} must be an integer from ${min} to ${max}.`);
  return value;
}

function optionalInteger(env: NodeJS.ProcessEnv, key: string, min: number, max: number): number | undefined {
  const raw = env[key];
  if (raw === undefined || raw.trim() === '') return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max)
    throw new Error(`${key} must be an integer from ${min} to ${max}.`);
  return value;
}

export function settingsFromEnv(env: NodeJS.ProcessEnv = process.env): Settings {
  const port = integer(env, 'PORT', 3000, 1024, 65535);
  const liveModel = env.OPENAI_LIVE_MODEL?.trim() || DEFAULT_GPT_LIVE_MODEL;
  const backendModel = env.OPENAI_BACKEND_MODEL?.trim() || 'gpt-5.4-mini';
  if (!isSupportedGptLiveModel(liveModel))
    throw new Error(
      `OPENAI_LIVE_MODEL must be ${GPT_LIVE_MODELS.join(' or ')} (use ${ROLLBACK_GPT_LIVE_MODEL} for rollback).`,
    );
  if (!MODEL_ID.test(backendModel)) throw new Error('OPENAI_BACKEND_MODEL must be a model ID.');
  const eagernessRaw = env.OPENAI_LIVE_SPEECH_EAGERNESS?.trim().toLowerCase();
  if (eagernessRaw && !isSpeechEagerness(eagernessRaw))
    throw new Error("OPENAI_LIVE_SPEECH_EAGERNESS must be 'low', 'medium', or 'high'.");
  const speechEagerness = effectiveSpeechEagerness(
    liveModel,
    isSpeechEagerness(eagernessRaw) ? eagernessRaw : undefined,
  );
  // Built-in voice only. A custom/Eli voice is NOT wired here on purpose: native
  // custom-voice support in GPT-Live is unverified, so this value must remain a
  // known built-in name or the session config is rejected.
  const voice = env.OPENAI_LIVE_VOICE?.trim() || 'halo';
  if (!VOICE_NAME.test(voice)) throw new Error('OPENAI_LIVE_VOICE must be a built-in voice name.');
  // Private conversation mode is opt-in. Anything other than the two known
  // modes is a config error, not a silent fallback: a typo must not quietly
  // leave the operator in the wrong persona.
  const modeRaw = env.OPENAI_CONVERSATION_MODE?.trim().toLowerCase() || 'guide';
  if (modeRaw !== 'guide' && modeRaw !== 'eli')
    throw new Error("OPENAI_CONVERSATION_MODE must be 'guide' or 'eli'.");
  const conversationMode = modeRaw;
  // Context gateway: opt-in, private mode only, loopback only. A bare switch with
  // no credential stays disabled with a clear reason at start-up (see
  // contextProblems) rather than silently pretending to work.
  const contextRaw = env.ELI_CONTEXT_ENABLED?.trim().toLowerCase();
  const contextEnabled = contextRaw === '1' || contextRaw === 'true';
  const contextBridgeUrl = env.ELI_BRIDGE_URL?.trim() || undefined;
  const contextBridgeToken = env.ELI_BRIDGE_TOKEN?.trim() || undefined;
  if (contextBridgeToken && contextBridgeToken.length < 16)
    throw new Error('ELI_BRIDGE_TOKEN must be at least 16 characters.');
  const collectionsRaw = env.ELI_CONTEXT_COLLECTIONS?.trim();
  const contextCollections = collectionsRaw
    ? collectionsRaw.split(',').map((c) => c.trim()).filter(Boolean)
    : [];
  for (const name of contextCollections)
    if (!/^[a-z][a-z0-9_]{2,63}$/.test(name)) throw new Error(`ELI_CONTEXT_COLLECTIONS has an invalid collection name: ${name}`);
  // Presenter-note disclosure: off unless the operator explicitly asks, and only
  // meaningful in private mode. A typo is an error, never a silent default.
  const notesRaw = env.ELI_PLAN_NOTES?.trim().toLowerCase() || 'off';
  if (notesRaw !== 'off' && notesRaw !== 'current')
    throw new Error("ELI_PLAN_NOTES must be 'off' or 'current'.");
  const presenterNotes = notesRaw === 'current' && conversationMode === 'eli' ? 'current' : 'off';
  const retentionRaw = env.CONTEXT_RETENTION?.trim().toLowerCase();
  const contextRetention = retentionRaw === '1' || retentionRaw === 'true';
  const contextBudgetChars = integer(env, 'CONTEXT_BUDGET_CHARS', 4000, 300, 16000);
  const contextStoreDir = env.CONTEXT_STORE_DIR?.trim() || undefined;
  const contextQdrantUrl = env.CONTEXT_QDRANT_URL?.trim() || undefined;
  const contextQdrantCollection = env.CONTEXT_QDRANT_COLLECTION?.trim() || undefined;
  const contextQdrantApiKey = env.CONTEXT_QDRANT_API_KEY?.trim() || undefined;
  if (contextQdrantCollection && !/^[A-Za-z0-9_-]{1,120}$/.test(contextQdrantCollection))
    throw new Error('CONTEXT_QDRANT_COLLECTION has an invalid collection name.');
  // Phase 2: a non-loopback HOST is now allowed, but only with a director token.
  // The blanket refusal that used to live here would have made the rule below
  // unreachable; stageProblems() owns that decision now, in one place.
  //
  // Ad-hoc hotspot (issue #17): with HOTSPOT_MODE on and no explicit HOST, the
  // server binds to the hosted AP's own address. An explicit HOST always wins,
  // so stage:lan and stage:adhoc can be told apart and rollback is just unsetting
  // the mode. hotspotBindAddress() is pure and returns null on an invalid
  // explicit HOTSPOT_HOST, in which case we fall back to the NM default below.
  const hotspotRaw = env.HOTSPOT_MODE?.trim().toLowerCase();
  const hotspotMode = hotspotRaw === '1' || hotspotRaw === 'true';
  const webStageRaw = env.WEB_STAGE_ENABLED?.trim().toLowerCase();
  const webStageEnabled = webStageRaw === '1' || webStageRaw === 'true';
  const webStageCustomRaw = env.WEB_STAGE_CUSTOM_CODE_ENABLED?.trim().toLowerCase();
  const webStageCustomCodeEnabled =
    webStageEnabled && (webStageCustomRaw === '1' || webStageCustomRaw === 'true');
  const explicitHost = env.HOST?.trim();
  const host =
    explicitHost ||
    (hotspotMode
      ? hotspotBindAddress(env) ?? '10.42.0.1'
      : '127.0.0.1');
  // On by default. Only an explicit 0/false turns the reaper off.
  const reaperRaw = env.MAX_SESSION_REAPER?.trim().toLowerCase();
  const sessionReaper = !(reaperRaw === '0' || reaperRaw === 'false');
  const idleTimeoutSeconds = optionalInteger(env, 'IDLE_TIMEOUT_SECONDS', 5, 60);
  return {
    apiKey: env.OPENAI_API_KEY?.trim() || '',
    liveModel,
    backendModel,
    voice,
    ...(speechEagerness === undefined ? {} : { speechEagerness }),
    conversationMode,
    contextEnabled,
    ...(contextBridgeUrl === undefined ? {} : { contextBridgeUrl }),
    ...(contextBridgeToken === undefined ? {} : { contextBridgeToken }),
    contextCollections,
    presenterNotes,
    ...(contextStoreDir === undefined ? {} : { contextStoreDir }),
    contextRetention,
    contextBudgetChars,
    ...(contextQdrantUrl === undefined ? {} : { contextQdrantUrl }),
    ...(contextQdrantCollection === undefined ? {} : { contextQdrantCollection }),
    ...(contextQdrantApiKey === undefined ? {} : { contextQdrantApiKey }),
    port,
    origin: `http://127.0.0.1:${port}`,
    maxSessionSeconds: integer(env, 'MAX_SESSION_SECONDS', 120, 30, 600),
    sessionReaper,
    ...(idleTimeoutSeconds === undefined ? {} : { idleTimeoutSeconds }),
    host,
    directorToken: env.DIRECTOR_TOKEN?.trim() || '',
    deckPath: env.DECK_PATH?.trim() || undefined,
    hotspotMode,
    webStageEnabled,
    webStageCustomCodeEnabled,
  };
}

/**
 * Phase 2 rules that depend on more than one setting, so they cannot live in a
 * single field's parser. Returns a list of problems; empty means the settings
 * are consistent with what the task requires.
 */
/**
 * Why the context gateway is not available, for the operator. Empty means either
 * it is off on purpose (also reported) or it is fully configured.
 */
export function contextProblems(settings: Settings): string[] {
  if (!settings.contextEnabled) return [];
  const problems: string[] = [];
  if (settings.conversationMode !== 'eli')
    problems.push('ELI_CONTEXT_ENABLED is set but OPENAI_CONVERSATION_MODE is not eli: the gateway only runs in explicit private mode.');
  if (!settings.contextBridgeUrl) problems.push('ELI_CONTEXT_ENABLED is set but ELI_BRIDGE_URL is missing.');
  if (!settings.contextBridgeToken) problems.push('ELI_CONTEXT_ENABLED is set but ELI_BRIDGE_TOKEN is missing.');
  if (settings.contextBridgeUrl) {
    try {
      const host = new URL(settings.contextBridgeUrl).hostname;
      if (host !== '127.0.0.1' && host !== 'localhost')
        problems.push('ELI_BRIDGE_URL must be loopback (127.0.0.1 or localhost).');
    } catch {
      problems.push('ELI_BRIDGE_URL is not a valid URL.');
    }
  }
  return problems;
}

export function stageProblems(settings: Settings): string[] {
  const problems: string[] = [];
  const remote = settings.host !== '127.0.0.1' && settings.host !== 'localhost';
  if (remote && !settings.directorToken)
    problems.push(
      'HOST is not loopback but DIRECTOR_TOKEN is unset: anyone on the network could drive the stage. Set DIRECTOR_TOKEN or bind to 127.0.0.1.',
    );
  if (!remote && settings.directorToken && settings.directorToken.length < 16)
    problems.push('DIRECTOR_TOKEN must be at least 16 characters.');
  if (remote && settings.directorToken && settings.directorToken.length < 16)
    problems.push('DIRECTOR_TOKEN must be at least 16 characters when the stage is reachable remotely.');
  return problems;
}
