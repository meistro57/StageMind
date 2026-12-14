// Provider credential settings and non-generation preflight.
//
// The owner's physical voice test failed with a bare 429. Checking and replacing
// a key must not require opening a microphone or creating a live session, and a
// replacement must never travel over the LAN. This module owns that boundary:
//
//   - status is a read. It never probes the provider on its own.
//   - a candidate key is tested in memory and never stored by the test path.
//   - apply is an explicit, serialised swap of the runtime credential. It
//     refuses while a live session or continuous-voice rollover is active.
//   - the response contains no key, prefix, suffix, raw upstream body or
//     arbitrary header. A candidate is sent only as Authorization to the fixed
//     official OpenAI endpoint, by way of the same SDK factory live sessions use.
//
// Persistence is deliberately session-only. A restart restores OPENAI_API_KEY
// from the environment (or no key), and the status says so rather than claiming
// a write that never happened.

import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Settings } from './config.ts';
import { isLoopback } from './auth.ts';
import { createOpenAIClient } from './openai.ts';
import { diagnoseUpstreamError } from './upstream.ts';

export type ProviderFamily =
  | 'missing'
  | 'authenticated'
  | 'model-unavailable'
  | 'unauthorized'
  | 'forbidden'
  | 'quota'
  | 'rate'
  | 'timeout'
  | 'network'
  | 'server'
  | 'unknown';

export interface ProviderProbe {
  family: ProviderFamily;
  status: number | null;
  code: string | null;
  requestId: string | null;
  retryAfterSeconds: number | null;
  checkedAt: number;
  latencyMs: number | null;
  model: string;
  metadataAuthenticated: boolean;
  credentialAccepted: boolean;
  modelVisible: boolean | null;
  liveReadiness: 'unverified';
  message: string;
}

export interface ProviderActivity {
  activeSessions: number;
  rolloverArmed: boolean;
}

export interface ProviderStatus {
  configured: boolean;
  source: 'environment' | 'runtime' | 'none';
  startupSource: 'environment' | 'none';
  model: string;
  persistence: 'session-only';
  restartRestores: 'environment' | 'none';
  precedence: string;
  liveReadiness: 'unverified';
  lastCheckedAt: number | null;
  lastProbe: ProviderProbe | null;
  replacing: boolean;
  activeSessions: number;
  rolloverArmed: boolean;
  replacementAllowed: boolean;
  replacementBlockedReason: string | null;
}

export interface ProviderTestResult {
  probe: ProviderProbe;
  generation: number;
  stale: boolean;
}

export interface ProviderApplyResult {
  ok: boolean;
  error?: string;
  probe?: ProviderProbe;
  status?: ProviderStatus;
}

export interface ProviderService {
  status(): ProviderStatus;
  test(candidate: string | null): Promise<ProviderTestResult>;
  apply(candidate: string, input: { confirm: boolean }): Promise<ProviderApplyResult>;
  busy(): boolean;
}

export interface ProviderServiceDeps {
  settings: Settings;
  /** Swap the in-process key and construct the client used by later sessions. */
  replaceKey: (key: string) => void;
  activity: () => ProviderActivity;
  /** Injectable for tests; defaults to the official SDK client. */
  probe?: typeof probeOpenAIModel;
  fetch?: typeof fetch;
  now?: () => number;
}

const MIN_KEY_LENGTH = 8;
const MAX_KEY_LENGTH = 512;
const PREFLIGHT_TIMEOUT_MS = 8000;

/** A key shape check that never returns the value or a fragment of it. */
export function validProviderKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= MIN_KEY_LENGTH &&
    value.length <= MAX_KEY_LENGTH &&
    /^[\x21-\x7e]+$/.test(value)
  );
}

function fingerprint(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 24);
}

function familyForStatus(status: number | null, diagnosed: ReturnType<typeof diagnoseUpstreamError>): ProviderFamily {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'model-unavailable';
  if (status === 429) return diagnosed.family === 'quota' ? 'quota' : 'rate';
  if (typeof status === 'number' && status >= 500) return 'server';
  return 'unknown';
}

function messageFor(
  family: ProviderFamily,
  details: { status: number | null; code: string | null; causeKnown: boolean; retryAfterSeconds: number | null },
): string {
  const code = details.code ? ` (${details.code})` : '';
  const status = details.status ? ` HTTP ${details.status}` : '';
  const retry = details.retryAfterSeconds !== null ? ` Retry after ${details.retryAfterSeconds}s.` : '';
  switch (family) {
    case 'missing':
      return 'No API key is configured in this process. Set OPENAI_API_KEY and restart, or apply a replacement at this laptop.';
    case 'authenticated':
      return 'Metadata authenticated. This proves the credential can read model metadata; it does not prove live-session entitlement, credit balance or capacity. Live readiness remains unverified until a deliberate live test.';
    case 'model-unavailable':
      return `Credential metadata was accepted, but the configured live model is hidden, missing or not visible${status}${code}. The key is not proven invalid. Live readiness is unverified.`;
    case 'unauthorized':
      return `The provider rejected the credential${status}${code}. Treat it as invalid or revoked until proven otherwise.`;
    case 'forbidden':
      return `The provider accepted the request but restricted this credential${status}${code}. The key may be valid but lacks model-metadata permission; metadata success cannot be claimed.`;
    case 'quota':
      return `The provider reports a quota or billing limit${status}${code}. Metadata preflight cannot prove live-session capacity or spend availability.`;
    case 'rate':
      if (!details.causeKnown) {
        return `HTTP 429 without a recognised code; the exact cause is unknown (rate, quota or billing). No retries were attempted.${retry}`;
      }
      return `The provider throttled the metadata request${status}${code}. No retries were attempted.${retry}`;
    case 'timeout':
      return 'The metadata request timed out. This says nothing about whether the key is valid; try once more later.';
    case 'network':
      return 'The provider could not be reached. Check the network or local proxy; this is not a verdict on the key.';
    case 'server':
      return `The provider failed on its side${status}${code}. This does not prove the key is invalid; try once later.${retry}`;
    default:
      return `The metadata request failed in a way we cannot name${status}${code}. The key is neither proven valid nor invalid.`;
  }
}

export async function probeOpenAIModel(input: {
  apiKey: string;
  model: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
}): Promise<ProviderProbe> {
  const now = input.now ?? Date.now;
  const checkedAt = now();
  if (!input.apiKey) {
    return {
      family: 'missing',
      status: null,
      code: null,
      requestId: null,
      retryAfterSeconds: null,
      checkedAt,
      latencyMs: null,
      model: input.model,
      metadataAuthenticated: false,
      credentialAccepted: false,
      modelVisible: null,
      liveReadiness: 'unverified',
      message: messageFor('missing', { status: null, code: null, causeKnown: false, retryAfterSeconds: null }),
    };
  }

  const client = createOpenAIClient(input.apiKey, input.fetch);
  const started = now();
  try {
    const result = await client.get<{ id?: unknown }>(`/models/${encodeURIComponent(input.model)}`, {
      timeout: input.timeoutMs ?? PREFLIGHT_TIMEOUT_MS,
      maxRetries: 0,
    });
    const latencyMs = Math.max(0, now() - started);
    const modelVisible = typeof result?.id === 'string' && result.id === input.model;
    const family: ProviderFamily = modelVisible ? 'authenticated' : 'model-unavailable';
    return {
      family,
      status: 200,
      code: null,
      requestId: null,
      retryAfterSeconds: null,
      checkedAt,
      latencyMs,
      model: input.model,
      metadataAuthenticated: true,
      credentialAccepted: true,
      modelVisible,
      liveReadiness: 'unverified',
      message: messageFor(family, { status: 200, code: null, causeKnown: true, retryAfterSeconds: null }),
    };
  } catch (error) {
    const latencyMs = Math.max(0, now() - started);
    const name = String((error as { name?: unknown })?.name ?? '');
    const constructorName = String((error as { constructor?: { name?: unknown } })?.constructor?.name ?? '');
    const causeName = String((error as { cause?: { constructor?: { name?: unknown } } })?.cause?.constructor?.name ?? '');
    const names = [name, constructorName, causeName];
    const timeout = names.some((value) => value === 'APIConnectionTimeoutError' || value === 'TimeoutError');
    const connection = names.some((value) => value === 'APIConnectionError' || value === 'ConnectionError');
    const diagnosed = diagnoseUpstreamError(error);
    const family: ProviderFamily = timeout
      ? 'timeout'
      : connection && diagnosed.status === null
        ? 'network'
        : familyForStatus(diagnosed.status, diagnosed);
    const credentialAccepted = family === 'model-unavailable' || family === 'forbidden';
    const metadataAuthenticated = family === 'model-unavailable';
    return {
      family,
      status: diagnosed.status,
      code: diagnosed.code,
      requestId: diagnosed.requestId,
      retryAfterSeconds: diagnosed.retryAfterSeconds,
      checkedAt,
      latencyMs,
      model: input.model,
      metadataAuthenticated,
      credentialAccepted,
      modelVisible: family === 'model-unavailable' && diagnosed.status === 404 ? false : null,
      liveReadiness: 'unverified',
      message: messageFor(family, {
        status: diagnosed.status,
        code: diagnosed.code,
        causeKnown: diagnosed.causeKnown,
        retryAfterSeconds: diagnosed.retryAfterSeconds,
      }),
    };
  }
}

export function createProviderService(deps: ProviderServiceDeps): ProviderService {
  const { settings } = deps;
  const now = deps.now ?? Date.now;
  const probe = deps.probe ?? probeOpenAIModel;
  const startupSource: 'environment' | 'none' = settings.apiKey ? 'environment' : 'none';
  let source: 'environment' | 'runtime' | 'none' = startupSource;
  let generation = 0;
  let replacing = false;
  let lastProbe: ProviderProbe | null = null;
  let lastProbeFingerprint: string | null = null;
  const inFlight = new Map<string, Promise<ProviderProbe>>();

  const currentFingerprint = () => (settings.apiKey ? fingerprint(settings.apiKey) : null);

  function activityStatus(): ProviderActivity {
    return deps.activity();
  }

  function blockedReason(activity: ProviderActivity): string | null {
    if (replacing) return 'A credential replacement is already in progress.';
    if (activity.activeSessions > 0)
      return 'An active or pending live session exists. Disconnect it before replacing the key.';
    if (activity.rolloverArmed)
      return 'Continuous voice is armed. Disarm it before replacing the key.';
    return null;
  }

  function status(): ProviderStatus {
    const activity = activityStatus();
    const blocked = blockedReason(activity);
    const fp = currentFingerprint();
    const probeForCurrent = lastProbe && fp !== null && lastProbeFingerprint === fp ? lastProbe : null;
    return {
      configured: Boolean(settings.apiKey),
      source,
      startupSource,
      model: settings.liveModel,
      persistence: 'session-only',
      restartRestores: startupSource === 'environment' ? 'environment' : 'none',
      precedence:
        startupSource === 'environment'
          ? 'OPENAI_API_KEY is the startup credential. A runtime replacement overrides it for this process only; restart restores the environment key.'
          : 'No startup credential. A runtime replacement lasts for this process only; restart returns to no key.',
      liveReadiness: 'unverified',
      lastCheckedAt: probeForCurrent?.checkedAt ?? null,
      lastProbe: probeForCurrent,
      replacing,
      activeSessions: activity.activeSessions,
      rolloverArmed: activity.rolloverArmed,
      replacementAllowed: blocked === null,
      replacementBlockedReason: blocked,
    };
  }

  async function runProbe(apiKey: string): Promise<ProviderProbe> {
    const fp = fingerprint(apiKey);
    const existing = inFlight.get(fp);
    if (existing) return existing;
    const pending = probe({
      apiKey,
      model: settings.liveModel,
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
      timeoutMs: PREFLIGHT_TIMEOUT_MS,
      now,
    }).finally(() => {
      inFlight.delete(fp);
    });
    inFlight.set(fp, pending);
    return pending;
  }

  async function test(candidate: string | null): Promise<ProviderTestResult> {
    const startedGeneration = generation;
    const key = candidate ?? settings.apiKey;
    const keyFingerprint = key ? fingerprint(key) : null;
    const result = await runProbe(key);
    const stale = generation !== startedGeneration;
    if (!stale && candidate === null) {
      const fp = currentFingerprint();
      if (keyFingerprint !== null && fp === keyFingerprint) {
        lastProbe = result;
        lastProbeFingerprint = fp;
      }
    }
    return { probe: result, generation, stale };
  }

  async function apply(candidate: string, input: { confirm: boolean }): Promise<ProviderApplyResult> {
    if (input.confirm !== true)
      return { ok: false, error: 'Explicit confirmation is required before replacing the key.' };
    if (!validProviderKey(candidate))
      return { ok: false, error: 'A candidate key of 8 to 512 printable characters is required.' };
    if (replacing) return { ok: false, error: 'A credential replacement is already in progress.' };

    const activity = activityStatus();
    const blocked = blockedReason(activity);
    if (blocked) return { ok: false, error: blocked };

    replacing = true;
    try {
      const result = await runProbe(candidate);
      if (!result.credentialAccepted) {
        return { ok: false, error: result.message, probe: result };
      }
      generation += 1;
      deps.replaceKey(candidate);
      source = 'runtime';
      lastProbe = result;
      lastProbeFingerprint = fingerprint(candidate);
      return { ok: true, probe: result, status: status() };
    } finally {
      replacing = false;
    }
  }

  return {
    status,
    test,
    apply,
    busy: () => replacing,
  };
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'pragma': 'no-cache',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

class ProviderBodyTooLarge extends Error {}

async function readJson(req: IncomingMessage, limit: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new ProviderBodyTooLarge();
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim() === '') return null;
  return JSON.parse(text);
}

function loopbackHost(host: string): boolean {
  return /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(host);
}

export async function handleProviderRoute(
  req: IncomingMessage,
  res: ServerResponse,
  service: ProviderService,
): Promise<{ handled: boolean }> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (!url.pathname.startsWith('/api/provider')) return { handled: false };

  // Secret submission is loopback-only. A paired phone or any LAN client is
  // refused even when it presents a valid director token: the key must never
  // cross the network in plaintext. The Host form is checked too, so a local
  // proxy cannot turn a LAN-facing hostname into an accepted origin.
  const host = req.headers.host ?? '';
  if (!isLoopback(req.socket.remoteAddress) || !loopbackHost(host)) {
    json(res, 403, { error: 'Provider settings are available only from this laptop.' });
    return { handled: true };
  }
  if (req.method !== 'GET' && req.headers.origin !== `http://${host}`) {
    json(res, 403, { error: 'Unexpected origin.' });
    return { handled: true };
  }

  if (req.method === 'GET' && (url.pathname === '/api/provider/status' || url.pathname === '/api/provider')) {
    json(res, 200, { provider: service.status() });
    return { handled: true };
  }

  if (req.method === 'POST' && url.pathname === '/api/provider/test') {
    let body: unknown;
    try {
      body = await readJson(req, 8 * 1024);
    } catch (error) {
      json(res, error instanceof ProviderBodyTooLarge ? 413 : 400, {
        error: error instanceof ProviderBodyTooLarge ? 'Request body exceeds the 8 KiB limit.' : 'A JSON body is required.',
      });
      return { handled: true };
    }
    const record = (body ?? {}) as { key?: unknown };
    let candidate: string | null = null;
    if (record.key !== undefined) {
      if (!validProviderKey(record.key)) {
        json(res, 400, { error: 'A candidate key of 8 to 512 printable characters is required.' });
        return { handled: true };
      }
      candidate = record.key;
    }
    const result = await service.test(candidate);
    if (result.stale) {
      json(res, 409, { error: 'The credential changed while the test was running. Test again.', stale: true });
      return { handled: true };
    }
    json(res, 200, { probe: result.probe, generation: result.generation, liveReadiness: 'unverified' });
    return { handled: true };
  }

  if (req.method === 'POST' && url.pathname === '/api/provider/apply') {
    let body: unknown;
    try {
      body = await readJson(req, 8 * 1024);
    } catch (error) {
      json(res, error instanceof ProviderBodyTooLarge ? 413 : 400, {
        error: error instanceof ProviderBodyTooLarge ? 'Request body exceeds the 8 KiB limit.' : 'A JSON body is required.',
      });
      return { handled: true };
    }
    const record = (body ?? {}) as { key?: unknown; confirm?: unknown };
    if (!validProviderKey(record.key)) {
      json(res, 400, { error: 'A candidate key of 8 to 512 printable characters is required.' });
      return { handled: true };
    }
    const result = await service.apply(record.key, { confirm: record.confirm === true });
    if (!result.ok) {
      json(res, 409, { error: result.error ?? 'The replacement was refused.', ...(result.probe ? { probe: result.probe } : {}) });
      return { handled: true };
    }
    json(res, 200, { applied: true, probe: result.probe, status: result.status, liveReadiness: 'unverified' });
    return { handled: true };
  }

  json(res, 404, { error: 'Not found.' });
  return { handled: true };
}
