import OpenAI from 'openai';
import type { Settings } from './config.ts';
import { sessionConfiguration, type SessionConfigOptions } from './protocol.ts';

export interface CreatedSession {
  session: { id: string };
  transport: { type: 'webrtc'; sdp: string };
}

/** The one provider endpoint. A candidate key is never sent anywhere else. */
export const OFFICIAL_BASE_URL = 'https://api.openai.com/v1';

export interface Gateway {
  client: OpenAI;
  /** Exchange the browser's SDP offer for a session-specific SDP answer. */
  create(sdp: string, options?: SessionConfigOptions): Promise<CreatedSession>;
  /** Ask OpenAI to end the session and release billing. */
  hangup(id: string): Promise<void>;
}

/**
 * Build an SDK client with the same routing every live session uses. Tests may
 * inject a fetch implementation, but production callers never pass one: the
 * only reachable base URL remains the official endpoint above.
 */
export function createOpenAIClient(apiKey: string, fetchImpl?: typeof fetch): OpenAI {
  return new OpenAI({
    apiKey: apiKey || 'not-configured',
    baseURL: OFFICIAL_BASE_URL,
    maxRetries: 0,
    timeout: 20000,
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  });
}

export function createGateway(settings: Settings, options?: { fetch?: typeof fetch }): Gateway {
  // The SDK exposes post() for supported HTTP transport; the Live wire types
  // are owned here. See the official sample's server/openai.ts for the same shape.
  const client = createOpenAIClient(settings.apiKey, options?.fetch);

  return {
    client,
    async create(sdp, options) {
      const session = sessionConfiguration(
        options ?? {
          liveModel: settings.liveModel,
          voice: settings.voice,
          mode: settings.conversationMode,
          delegation: 'client',
          ...(settings.speechEagerness === undefined ? {} : { speechEagerness: settings.speechEagerness }),
        },
      );
      const result = await client.post<CreatedSession>('/live/sessions', {
        body: { session, transport: { type: 'webrtc', sdp } },
      });
      if (
        !result?.session?.id ||
        typeof result.session.id !== 'string' ||
        result.transport?.type !== 'webrtc' ||
        typeof result.transport.sdp !== 'string' ||
        !result.transport.sdp.startsWith('v=0')
      ) {
        if (typeof result?.session?.id === 'string' && result.session.id)
          await client
            .post<void>(`/live/sessions/${encodeURIComponent(result.session.id)}/hangup`, {
              timeout: 5000,
            })
            .catch(() => undefined);
        throw new Error('Live returned an unexpected session payload.');
      }
      return result;
    },
    async hangup(id) {
      await client.post<void>(`/live/sessions/${encodeURIComponent(id)}/hangup`, {
        timeout: 5000,
      });
    },
  };
}
