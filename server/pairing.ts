// Short-lived one-time pairing codes for a handheld remote.
//
// The design:
//  - The director console (already trusted) asks the server for a code.
//  - The server returns a short human-typeable code plus an expiry. The code is
//    stored ONLY as a SHA-256 digest, so a memory dump or a log line cannot
//    replay it.
//  - The phone posts the code once and receives a scoped session token, held in
//    an HttpOnly cookie. The code is destroyed on first successful use.
//  - Sessions are scoped and revocable in one action.
//
// Deliberate properties: single use; expiring (default 120 s); attempt-limited
// (ten failures destroys the code, so 8 characters cannot be brute-forced at a
// few requests a second); never grants more than director control.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export type PairFailure = 'unknown_code' | 'expired' | 'too_many_attempts' | 'bad_request';

export interface PairOutcome {
  ok: boolean;
  token?: string;
  sessionId?: string;
  expiresAt?: number;
  reason?: PairFailure;
}

interface PendingCode {
  digest: Buffer;
  expiresAt: number;
  attempts: number;
}

export interface RemoteSession {
  id: string;
  createdAt: number;
  expiresAt: number;
  label: string;
}

const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // no 0/O/1/I/L ambiguity
const CODE_LENGTH = 8;
const MAX_ATTEMPTS = 10;
const SESSION_COOKIE = 'sm_remote';

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function safeEqualDigest(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

function randomCode(): string {
  const bytes = randomBytes(CODE_LENGTH);
  let out = '';
  for (let i = 0; i < CODE_LENGTH; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

/** Normalise what the user typed: strip spaces and dashes, uppercase. */
function normalise(input: string): string {
  return input.replace(/[\s-]/g, '').toUpperCase();
}

export interface PairingOptions {
  codeTtlMs?: number;
  sessionTtlMs?: number;
  now?: () => number;
}

export function createPairing(options: PairingOptions = {}) {
  const codeTtlMs = options.codeTtlMs ?? 120_000;
  const sessionTtlMs = options.sessionTtlMs ?? 12 * 60 * 60 * 1000;
  const now = options.now ?? (() => Date.now());

  const codes = new Map<string, PendingCode>();
  const sessions = new Map<string, RemoteSession>();
  const tokens = new Map<string, string>();

  function sweep(): void {
    const t = now();
    for (const [key, c] of codes) if (c.expiresAt <= t) codes.delete(key);
    for (const [id, s] of sessions) if (s.expiresAt <= t) sessions.delete(id);
  }

  function issueCode(label = 'remote'): { code: string; expiresAt: number; ttlMs: number } {
    sweep();
    if (codes.size >= 8) {
      const oldest = [...codes.entries()].sort((a, b) => a[1].expiresAt - b[1].expiresAt)[0];
      if (oldest) codes.delete(oldest[0]);
    }
    const code = randomCode();
    const expiresAt = now() + codeTtlMs;
    codes.set(digest(code).toString('hex'), { digest: digest(code), expiresAt, attempts: 0 });
    return { code, expiresAt, ttlMs: codeTtlMs };
  }

  function redeem(rawCode: string, label = 'remote'): PairOutcome {
    sweep();
    if (typeof rawCode !== 'string' || normalise(rawCode).length === 0) {
      return { ok: false, reason: 'bad_request' };
    }
    const key = digest(normalise(rawCode)).toString('hex');
    const entry = codes.get(key);
    if (!entry) return { ok: false, reason: 'unknown_code' };
    if (entry.expiresAt <= now()) {
      codes.delete(key);
      return { ok: false, reason: 'expired' };
    }
    if (entry.attempts >= MAX_ATTEMPTS) {
      codes.delete(key);
      return { ok: false, reason: 'too_many_attempts' };
    }
    // Single use: destroy before returning, so a concurrent replay loses.
    codes.delete(key);

    const sessionId = randomBytes(16).toString('hex');
    const token = randomBytes(32).toString('hex');
    const expiresAt = now() + sessionTtlMs;
    sessions.set(sessionId, { id: sessionId, createdAt: now(), expiresAt, label });
    tokens.set(digest(token).toString('hex'), sessionId);
    return { ok: true, token, sessionId, expiresAt };
  }

  /** Note a failed guess against a live code. Public so the route can count
   *  wrong codes, which redeem() cannot: a wrong code simply is not found. */
  function noteFailure(): void {
    for (const [key, c] of codes) {
      c.attempts += 1;
      if (c.attempts >= MAX_ATTEMPTS) codes.delete(key);
    }
  }

  function validate(rawToken: string | undefined): RemoteSession | null {
    if (!rawToken) return null;
    sweep();
    const key = digest(rawToken).toString('hex');
    const id = tokens.get(key);
    if (!id) return null;
    const session = sessions.get(id);
    if (!session) {
      tokens.delete(key);
      return null;
    }
    if (session.expiresAt <= now()) {
      tokens.delete(key);
      sessions.delete(id);
      return null;
    }
    return session;
  }

  function revoke(sessionId: string): boolean {
    if (!sessions.delete(sessionId)) return false;
    for (const [key, id] of tokens) if (id === sessionId) tokens.delete(key);
    return true;
  }

  function revokeAll(): number {
    const n = sessions.size;
    sessions.clear();
    tokens.clear();
    return n;
  }

  function list(): Array<{ id: string; label: string; createdAt: number; expiresAt: number }> {
    sweep();
    return [...sessions.values()].map((s) => ({ ...s }));
  }

  function pendingCount(): number {
    sweep();
    return codes.size;
  }

  return {
    issueCode,
    redeem,
    noteFailure,
    validate,
    revoke,
    revokeAll,
    list,
    pendingCount,
    SESSION_COOKIE,
    codeTtlMs,
    sessionTtlMs,
  };
}

export type Pairing = ReturnType<typeof createPairing>;

/** Read a cookie value without pulling in a dependency. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}
