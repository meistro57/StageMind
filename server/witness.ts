/**
 * Audience witness credentials.
 *
 * THE PROBLEM THIS SOLVES
 *
 * Belief about whether the bed is actually sounding can only come from the
 * audience client -- it owns the <audio> element, and the server cannot hear.
 * So the server must accept a phase report from an unauthenticated browser.
 *
 * But "unauthenticated" was too generous. The original report route accepted a
 * report from ANYONE who could reach the port. On a LAN that means any device
 * on the network -- or any page in any browser that can be induced to POST --
 * could announce "idle" while a narrated rehearsal was sounding, or "playing"
 * while the room was dark. The operator's console would then display a calm,
 * confident, wrong answer. That is worse than showing nothing.
 *
 * THE FIX: A WITNESS CREDENTIAL
 *
 * The server mints a short-lived, single-purpose token and hands it to the
 * audience page when it SERVES that page. The page presents it when reporting.
 * The token:
 *
 *   - is NOT the director token, and cannot authorise any director action;
 *   - expires quickly (default 30s) and is renewed by reloading the page;
 *   - is bound to one purpose ('music-report') and nothing else;
 *   - is single-issue per page load, so a harvested one is short-lived;
 *   - carries a capacity counter, so it can be spent but not farmed.
 *
 * It cannot make music start. It can only correct the server's belief about
 * music that the director already asked for. That asymmetry is the whole point:
 * the credential is worth stealing only to tell the truth slightly wrong, and
 * only for thirty seconds, on a bed the director already started.
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';

export const WITNESS_PURPOSE = 'music-report';

/** Long enough for a page to load and report; short enough to be a poor prize. */
export const WITNESS_TTL_MS = 30_000;

export interface WitnessGrant {
  token: string;
  /** When this grant stops being usable, epoch ms. */
  expiresAt: number;
  /** How many reports this grant may still make. */
  remaining: number;
}

export interface WitnessState {
  token: string;
  expiresAt: number;
  remaining: number;
}

export interface WitnessCheck {
  ok: boolean;
  /** Why it failed, in words an operator could act on. */
  reason?: 'unknown' | 'expired' | 'exhausted';
}

/**
 * The witness issuer. Deliberately tiny: a map of live grants, swept lazily.
 *
 * We do not persist these. A restart invalidates every outstanding witness,
 * which is correct -- the audience page will get a fresh one on reload, and
 * anything holding a stale one has no legitimate reason to keep reporting.
 */
export function createWitnessIssuer(options: { ttlMs?: number; capacity?: number } = {}) {
  const ttlMs = options.ttlMs ?? WITNESS_TTL_MS;
  const capacity = options.capacity ?? 8;
  const grants = new Map<string, WitnessState>();

  /**
   * The one place that decides whether a credential is live. Both `check` and
   * `consume` route through it, so there is no second copy of the rule to drift.
   */
  function checkGrant(token: unknown, now: number): WitnessCheck {
    if (typeof token !== 'string' || token.length === 0) return { ok: false, reason: 'unknown' };
    const state = grants.get(token);
    if (!state) return { ok: false, reason: 'unknown' };
    if (state.expiresAt <= now) {
      grants.delete(token);
      return { ok: false, reason: 'expired' };
    }
    if (state.remaining <= 0) return { ok: false, reason: 'exhausted' };
    return { ok: true };
  }

  function sweep(now: number) {
    for (const [token, state] of grants) {
      if (state.expiresAt <= now) grants.delete(token);
    }
  }

  return {
    /** Mint a fresh witness credential for one audience page load. */
    issue(now = Date.now()): WitnessGrant {
      sweep(now);
      const token = randomBytes(24).toString('base64url');
      const state: WitnessState = { token, expiresAt: now + ttlMs, remaining: capacity };
      grants.set(token, state);
      return { token, expiresAt: state.expiresAt, remaining: state.remaining };
    },

    /**
     * Check a presented credential WITHOUT spending it.
     *
     * Kept separate from `consume` so a malformed report cannot burn a
     * legitimate client's quota -- a page that sends junk should be told it
     * sent junk, not silently locked out for the rest of its window.
     */
    check(token: unknown, now = Date.now()): WitnessCheck {
      return checkGrant(token, now);
    },

    /**
     * Spend one report from a valid credential. Call only after the report is
     * accepted.
     *
     * Deliberately calls `checkGrant` (a closure) rather than `this.check`. A
     * caller that destructures the issuer -- `const { consume } = issuer` --
     * loses `this`, and a `this.check` here would then throw or, worse, be
     * patched around by a future reader with a second copy of the rule. The
     * closure has no binding to lose.
     */
    consume(token: string, now = Date.now()): boolean {
      const verdict = checkGrant(token, now);
      if (!verdict.ok) return false;
      const state = grants.get(token)!;
      state.remaining -= 1;
      if (state.remaining <= 0) grants.delete(token);
      return true;
    },

    /** How many live grants exist. For tests and diagnostics, not for reporting. */
    size(now = Date.now()): number {
      sweep(now);
      return grants.size;
    },
  };
}

export type WitnessIssuer = ReturnType<typeof createWitnessIssuer>;

/**
 * Constant-time comparison helper, exported so callers that keep their own
 * storage (the CLI, tests) can still avoid a timing oracle.
 */
export function sameToken(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
