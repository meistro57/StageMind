// Upstream (OpenAI) failure diagnosis, and the ONE place an operator message for
// a failed live-session create is composed.
//
// Why this exists: a real owner hardware test got "Connect failed: Live session
// creation failed with status 429" and nothing else. The old handler read only
// error.status, so a depleted API balance (insufficient_quota), an account rate
// limit (rate_limit_exceeded), and a per-minute token limit all produced the same
// sentence, and the upstream request id -- the only handle support can trace --
// was thrown away. This module turns a provider error into a small, sanitised
// diagnosis: an allowlisted code/type, the HTTP status, the upstream request id,
// and Retry-After when present. It never copies a key, an SDP, a raw body, or
// header values into the result.
//
// IMPORTANT: the 429 cause is UNKNOWN until the exact code or the account's limits
// say otherwise. This module reports what the provider said; it does not guess.

import type { OpenAIError } from 'openai';

/** The allowlisted upstream codes we are willing to name. Anything else is "unknown". */
const QUOTA_CODES = new Set(['insufficient_quota', 'billing_hard_limit_reached', 'account_deactivated']);
const RATE_CODES = new Set([
  'rate_limit_exceeded',
  'rate_limit_error',
  'requests',
  'tokens',
  'tpm',
  'rpm',
]);
const AUTH_CODES = new Set(['invalid_api_key', 'authentication_error', 'incorrect_api_key']);

export interface UpstreamDiagnosis {
  /** Provider code or type, only if it is on the allowlist. */
  code: string | null;
  /** HTTP status from the provider, if numeric. */
  status: number | null;
  /** Upstream request id (safe to log: it is an opaque handle, not a secret). */
  requestId: string | null;
  /** True when an allowlisted code or a decisive status established the cause. */
  causeKnown: boolean;
  /** Bounded Retry-After in whole seconds, when the provider supplied one. */
  retryAfterSeconds: number | null;
  /**
   * Which failure family the operator should act on.
   * 'quota'   — the account cannot spend; top up or raise the limit. Retrying is pointless.
   * 'rate'    — throttled or limited by rate/quota; a bare 429 leaves the cause unknown.
   * 'auth'    — the key is wrong, revoked, or lacks permission.
   * 'server'  — provider 5xx; a later manual retry may work.
   * 'unknown' — we do not have a code that tells us; say so.
   */
  family: 'quota' | 'rate' | 'auth' | 'server' | 'unknown';
}

function headerValue(headers: unknown, name: string): string | null {
  if (!headers) return null;
  const getter = (headers as { get?: unknown }).get;
  if (typeof getter === 'function') {
    try {
      const value = (getter as (key: string) => unknown).call(headers, name);
      return typeof value === 'string' ? value : null;
    } catch {
      return null;
    }
  }
  if (typeof headers === 'object') {
    for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
      if (key.toLowerCase() === name && typeof value === 'string') return value;
    }
  }
  return null;
}

function sanitisedRequestId(value: unknown): string | null {
  return typeof value === 'string' && /^[\w.:-]{4,160}$/.test(value) ? value : null;
}

function boundedRetryAfter(headers: unknown): number | null {
  const raw = headerValue(headers, 'retry-after');
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isInteger(seconds) && seconds >= 0) return Math.min(seconds, 3600);
  const at = Date.parse(raw);
  if (!Number.isFinite(at)) return null;
  return Math.min(Math.max(0, Math.ceil((at - Date.now()) / 1000)), 3600);
}

const ALLOWED_CODES = new Set([...QUOTA_CODES, ...RATE_CODES, ...AUTH_CODES]);

/**
 * Extract an allowlisted diagnosis from an SDK error. Never reads the API key,
 * the request body (SDP), response body text, or arbitrary headers.
 *
 * Code lookup scans every candidate field in order and accepts the FIRST
 * allowlisted value, so an unknown top-level code cannot mask a known nested
 * one. Request ids are read from both SDK spellings and the safe response
 * header, then shape-checked again.
 */
export function diagnoseUpstreamError(error: unknown): UpstreamDiagnosis {
  const e = error as Partial<OpenAIError> & {
    status?: unknown;
    code?: unknown;
    type?: unknown;
    request_id?: unknown;
    requestID?: unknown;
    error?: { code?: unknown; type?: unknown } | unknown;
    headers?: unknown;
  };

  // Status: numeric only. Some shapes put it under status, some under statusCode.
  const statusRaw = (e as { status?: unknown }).status ?? (e as { statusCode?: unknown }).statusCode;
  const status = typeof statusRaw === 'number' && Number.isInteger(statusRaw) ? statusRaw : null;

  // Code/type: the SDK keeps `code` at top level and sometimes under error.code.
  // Read the nested error object defensively: CI and unit tests pass plain
  // shaped objects, and a null `error` field must not throw here.
  const nested = (e.error !== null && typeof e.error === 'object' ? e.error : {}) as {
    code?: unknown;
    type?: unknown;
  };
  const candidates = [e.code, e.type, nested.code, nested.type].filter(
    (v): v is string => typeof v === 'string' && v.length > 0,
  );
  const rawCode = candidates.find((value) => ALLOWED_CODES.has(value)) ?? null;

  let family: UpstreamDiagnosis['family'] = 'unknown';
  let code: string | null = null;
  let causeKnown = false;
  if (rawCode && QUOTA_CODES.has(rawCode)) {
    code = rawCode;
    family = 'quota';
    causeKnown = true;
  } else if (rawCode && RATE_CODES.has(rawCode)) {
    code = rawCode;
    family = 'rate';
    causeKnown = true;
  } else if (rawCode && AUTH_CODES.has(rawCode)) {
    code = rawCode;
    family = 'auth';
    causeKnown = true;
  } else if (status === 401 || status === 403) {
    family = 'auth';
    causeKnown = true;
  } else if (status === 429) {
    // 429 without a known code: a rate/quota family, but the exact cause is
    // unproven. The message must say "unknown", not "throttled" as a fact.
    family = 'rate';
    causeKnown = false;
  } else if (typeof status === 'number' && status >= 500) {
    family = 'server';
    causeKnown = true;
  }

  const requestId =
    sanitisedRequestId(e.requestID) ??
    sanitisedRequestId(e.request_id) ??
    sanitisedRequestId(headerValue(e.headers, 'x-request-id'));

  return { code, status, requestId, causeKnown, retryAfterSeconds: boundedRetryAfter(e.headers), family };
}

/** A one-sentence, operator-facing explanation. No key, SDP, body or header content. */
export function operatorMessage(d: UpstreamDiagnosis): string {
  const why = d.code ? ` (${d.code})` : '';
  switch (d.family) {
    case 'quota':
      return `Live session refused: the OpenAI account looks out of paid quota${why}. Check billing and top up, then Connect again. Retrying will not spend anything until the balance is funded.`;
    case 'rate':
      if (!d.causeKnown) {
        return `Live session returned HTTP 429 without a recognised code, so the cause is unknown: throttling is possible, but so is a quota or billing limit. Wait a minute, check limits, then press Connect once. No automatic retries are performed.`;
      }
      return `Live session throttled${why}${d.status ? ` HTTP ${d.status}` : ''}. Wait a minute, then press Connect once. No automatic retries are performed.`;
    case 'auth':
      if (d.status === 403) {
        return `Live session refused: the API key lacks permission for this operation${why}. This is a restricted-key problem, not proof the key is invalid. Check the key's project and model access.`;
      }
      return `Live session refused: the API key was rejected${why}${d.status ? ` HTTP ${d.status}` : ''}. Check OPENAI_API_KEY on the server.`;
    case 'server':
      return `Live session failed on OpenAI's side${why}${d.status ? ` HTTP ${d.status}` : ''}. A manual retry later may work.`;
    default:
      return `Live session creation failed${d.status ? ` (HTTP ${d.status})` : ''}. The provider did not say why in a way we can name, so the cause is unknown.${d.requestId ? ` Upstream request id: ${d.requestId}.` : ''}${d.retryAfterSeconds !== null ? ` Retry after ${d.retryAfterSeconds}s.` : ''}`;
  }
}
