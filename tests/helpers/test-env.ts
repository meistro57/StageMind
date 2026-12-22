/**
 * Provider-environment isolation for tests (issue #60, item 1).
 *
 * WHY THIS FILE EXISTS (reproduced 2026-12-21):
 * npm test passes on a clean checkout with no provider keys, but fails with
 * a dummy OPENAI_API_KEY or TEXT_PROVIDER_API_KEY in the environment:
 *
 *   tests/ai-conversation-http.test.ts:38
 *     actual 'ready' vs expected 'not-configured'
 *
 * The test builds a controller with explicit offline providers, but
 * createGptLiveSession() reads process.env.OPENAI_API_KEY directly when no
 * apiKey option is given, and createAiConversation() falls back to
 * createRemoteTextProvider() which reads the same variables. A developer
 * laptop with a real .env therefore fails the suite the same way, and a green
 * result would depend on whose machine ran it.
 *
 * The pattern: capture the previous value, override inside the test, restore
 * in finally. Tests must never mutate process.env globally without restoring.
 */

export const PROVIDER_ENV_KEYS = [
  'OPENAI_API_KEY',
  'TEXT_PROVIDER_API_KEY',
  'TEXT_PROVIDER_MODEL',
  'OPENAI_BACKEND_MODEL',
  'OPENAI_LIVE_MODEL',
  'OPENAI_LIVE_VOICE',
  'OPENAI_LIVE_SPEECH_EAGERNESS',
] as const;

type Keys = readonly string[];

/** Run fn with the named variables removed; restores exact prior values. */
export async function withoutEnv<T>(keys: Keys, fn: () => Promise<T> | T): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const key of keys) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/** Run fn with the named variables set to dummy values; restores exact prior values. */
export async function withEnv<T>(overrides: Record<string, string>, fn: () => Promise<T> | T): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    saved.set(key, process.env[key]);
    process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}
