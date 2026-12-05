// Director authentication.
//
// The audience display is public on the local network: it is literally a screen
// in a room. The director console is not. Two rules:
//
//  1. Loopback clients are trusted. A director sitting at the machine that runs
//     the server has already passed the operating system's own login.
//  2. Everything else must present a bearer token, compared in constant time.
//
// The token is never logged, never echoed in an error, and never sent to the
// audience event stream. When no token is configured, remote clients are refused
// outright rather than being let in -- an unconfigured token must not degrade to
// "no auth".

import { createHash, timingSafeEqual } from 'node:crypto';

export interface AuthInput {
  /** The configured director token. Empty means "remote clients are refused". */
  token: string;
  /** True when the connection came from a loopback address. */
  loopback: boolean;
  /** The Authorization header, if any. */
  authorization?: string;
}

export type AuthResult = 'director' | 'refused';

/** Constant-time compare of two strings via equal-length digests. */
function safeEqual(a: string, b: string): boolean {
  const da = createHash('sha256').update(a, 'utf8').digest();
  const db = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(da, db);
}

export function authorizeDirector({ token, loopback, authorization }: AuthInput): AuthResult {
  if (loopback) return 'director';
  if (!token) return 'refused';
  if (!authorization || !authorization.startsWith('Bearer ')) return 'refused';
  const presented = authorization.slice('Bearer '.length).trim();
  // Hash-then-compare keeps the timing independent of the presented length.
  return safeEqual(presented, token) ? 'director' : 'refused';
}

/**
 * Is this address loopback? Handles the IPv4-mapped IPv6 form that Node reports
 * when a v4 connection arrives on a dual-stack listener.
 */
export function isLoopback(address: string | undefined): boolean {
  if (!address) return false;
  const normalised = address.startsWith('::ffff:') ? address.slice('::ffff:'.length) : address;
  return normalised === '127.0.0.1' || normalised === '::1';
}
