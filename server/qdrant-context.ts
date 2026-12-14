import type { RecallRecord } from './context-builder.ts';

export interface QdrantAdapterOptions {
  baseUrl: string;
  collection: string;
  scope: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  embed?: (query: string) => Promise<number[]>;
}

export interface QdrantSearchResult {
  ok: boolean;
  records: RecallRecord[];
  unavailable: boolean;
  error?: string;
}

export interface QdrantAdapter {
  search(query: string, limit?: number): Promise<QdrantSearchResult>;
  deleteScope(): Promise<{ ok: boolean; error?: string }>;
}

interface QdrantHit {
  payload?: Record<string, unknown>;
  score?: number;
}

function sanitise(value: unknown, limit: number): string {
  if (typeof value !== 'string') return '';
  const clean = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
}

export function createQdrantAdapter(options: QdrantAdapterOptions): QdrantAdapter {
  const base = options.baseUrl.replace(/\/+$/, '');
  const url = new URL(base);
  if (!['http:', 'https:'].includes(url.protocol)) {
    return {
      async search() {
        return { ok: false, records: [], unavailable: true, error: 'Qdrant URL is not HTTP(S).' };
      },
      async deleteScope() {
        return { ok: false, error: 'Qdrant URL is not HTTP(S).' };
      },
    };
  }
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(options.collection)) {
    return {
      async search() {
        return { ok: false, records: [], unavailable: true, error: 'Qdrant collection name is invalid.' };
      },
      async deleteScope() {
        return { ok: false, error: 'Qdrant collection name is invalid.' };
      },
    };
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' };
  if (options.apiKey) headers['api-key'] = options.apiKey;

  const request = async (path: string, body: unknown): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 2500);
    try {
      return await fetchImpl(`${base}${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };

  const scopeFilter = {
    must: [
      { key: 'scope', match: { value: options.scope } },
      { key: 'deleted', match: { value: false } },
    ],
  };

  return {
    async search(query, limit = 5) {
      const text = sanitise(query, 300);
      if (text.length < 2)
        return { ok: false, records: [], unavailable: false, error: 'The query is too short to search.' };
      try {
        const vector = options.embed ? await options.embed(text) : undefined;
        const response = await request(`/collections/${options.collection}/points/query`, {
          query: vector ?? { text },
          filter: scopeFilter,
          limit: Math.max(1, Math.min(10, limit)),
          with_payload: true,
        });
        if (!response.ok)
          return {
            ok: false,
            records: [],
            unavailable: true,
            error: `Qdrant returned ${response.status}.`,
          };
        const body = (await response.json()) as { result?: { points?: QdrantHit[] } };
        const points = Array.isArray(body.result?.points) ? body.result.points : [];
        const records: RecallRecord[] = [];
        for (const point of points) {
          const payload = point.payload ?? {};
          const recordText = sanitise(payload.text ?? payload.content, 900);
          if (!recordText) continue;
          records.push({
            text: recordText,
            sourceRef: sanitise(payload.source_ref ?? payload.source ?? payload.sourceRef, 200) || 'qdrant',
            collection: options.collection,
            verificationStatus: sanitise(payload.verification_status ?? payload.verificationStatus, 60) || 'unknown',
          });
        }
        return { ok: true, records, unavailable: false };
      } catch {
        return { ok: false, records: [], unavailable: true, error: 'Qdrant did not answer.' };
      }
    },
    async deleteScope() {
      try {
        const response = await request(`/collections/${options.collection}/points/delete?wait=true`, {
          filter: { must: [{ key: 'scope', match: { value: options.scope } }] },
        });
        if (!response.ok) return { ok: false, error: `Qdrant returned ${response.status}.` };
        return { ok: true };
      } catch {
        return { ok: false, error: 'Qdrant did not answer.' };
      }
    },
  };
}
