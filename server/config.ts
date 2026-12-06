export interface Settings {
  apiKey: string;
  liveModel: string;
  backendModel: string;
  /** Built-in voice name. Placeholder until Eli's voice contract lands. */
  voice: string;
  /**
   * Spoken persona for live sessions. 'guide' is the shipped voice bench;
   * 'eli' switches the session to the owner-approved private conversation
   * persona (warm British, collaborative). This changes only the spoken
   * instructions -- not the audible voice, which stays a built-in name.
   */
  conversationMode: 'guide' | 'eli';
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
  const liveModel = env.OPENAI_LIVE_MODEL?.trim() || 'gpt-live-1.1';
  const backendModel = env.OPENAI_BACKEND_MODEL?.trim() || 'gpt-5.4-mini';
  if (!MODEL_ID.test(liveModel)) throw new Error('OPENAI_LIVE_MODEL must be a model ID.');
  if (!MODEL_ID.test(backendModel)) throw new Error('OPENAI_BACKEND_MODEL must be a model ID.');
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
  // Phase 2: a non-loopback HOST is now allowed, but only with a director token.
  // The blanket refusal that used to live here would have made the rule below
  // unreachable; stageProblems() owns that decision now, in one place.
  const host = env.HOST?.trim() || '127.0.0.1';
  // On by default. Only an explicit 0/false turns the reaper off.
  const reaperRaw = env.MAX_SESSION_REAPER?.trim().toLowerCase();
  const sessionReaper = !(reaperRaw === '0' || reaperRaw === 'false');
  const idleTimeoutSeconds = optionalInteger(env, 'IDLE_TIMEOUT_SECONDS', 5, 60);
  return {
    apiKey: env.OPENAI_API_KEY?.trim() || '',
    liveModel,
    backendModel,
    voice,
    conversationMode,
    port,
    origin: `http://127.0.0.1:${port}`,
    maxSessionSeconds: integer(env, 'MAX_SESSION_SECONDS', 120, 30, 600),
    sessionReaper,
    ...(idleTimeoutSeconds === undefined ? {} : { idleTimeoutSeconds }),
    host,
    directorToken: env.DIRECTOR_TOKEN?.trim() || '',
    deckPath: env.DECK_PATH?.trim() || undefined,
  };
}

/**
 * Phase 2 rules that depend on more than one setting, so they cannot live in a
 * single field's parser. Returns a list of problems; empty means the settings
 * are consistent with what the task requires.
 */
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
