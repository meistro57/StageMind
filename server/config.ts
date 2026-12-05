export interface Settings {
  apiKey: string;
  liveModel: string;
  backendModel: string;
  /** Built-in voice name. Placeholder until Eli's voice contract lands. */
  voice: string;
  port: number;
  origin: string;
  maxSessionSeconds: number;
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

export function settingsFromEnv(env: NodeJS.ProcessEnv = process.env): Settings {
  const port = integer(env, 'PORT', 3000, 1024, 65535);
  const liveModel = env.OPENAI_LIVE_MODEL?.trim() || 'gpt-live-1.1';
  const backendModel = env.OPENAI_BACKEND_MODEL?.trim() || 'gpt-5.4-mini';
  if (!MODEL_ID.test(liveModel)) throw new Error('OPENAI_LIVE_MODEL must be a model ID.');
  if (!MODEL_ID.test(backendModel)) throw new Error('OPENAI_BACKEND_MODEL must be a model ID.');
  // Built-in voice only. A custom/Eli voice is NOT wired here on purpose: native
  // custom-voice support in GPT-Live is unverified, so this value must remain a
  // known built-in name or the session config is rejected.
  const voice = env.OPENAI_LIVE_VOICE?.trim() || 'marin';
  if (!VOICE_NAME.test(voice)) throw new Error('OPENAI_LIVE_VOICE must be a built-in voice name.');
  if (env.HOST && env.HOST !== '127.0.0.1')
    throw new Error('This local bench only supports HOST=127.0.0.1.');
  return {
    apiKey: env.OPENAI_API_KEY?.trim() || '',
    liveModel,
    backendModel,
    voice,
    port,
    origin: `http://127.0.0.1:${port}`,
    maxSessionSeconds: integer(env, 'MAX_SESSION_SECONDS', 120, 30, 600),
  };
}
