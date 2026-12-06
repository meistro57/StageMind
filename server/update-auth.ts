// Update authority -- deliberately separate from director authority.
//
// Why this file exists at all, rather than one more branch in auth.ts:
//
// `remoteAuthorized()` in remote.ts returns ok for three different things: a
// loopback socket, the director bearer token, and a paired-phone cookie. For
// stage commands that is right -- a remote that cannot press Next is not a
// remote. But it means a paired phone already holds a full director credential,
// and building update execution behind that same check would hand "run code as
// this user, then restart" to any phone that has ever paired.
//
// So update authority is a different question with a different answer, asked in
// a different place:
//
//   - a paired cookie NEVER grants update authority, on any address;
//   - the director bearer token does;
//   - loopback does NOT by itself -- a browser on this machine holds a cookie
//     too, and "the request is local" is not the same as "Mark asked".
//
// This function is strictly narrower than remoteAuthorized(). It is the only
// place the update routes ask "may this caller update?".

import { createHash, timingSafeEqual } from 'node:crypto';

/** Why a caller was refused. Named so the response can say more than "no". */
export type UpdateRefusal =
  | 'no_credential'
  | 'not_operator'
  | 'wheel_not_armed';

export type UpdateDecision =
  | { ok: true; via: 'director' | 'loopback_confirm' }
  | { ok: false; reason: UpdateRefusal };

export interface UpdateAuthInput {
  /** The director bearer token from settings. Empty means bearer never works. */
  directorToken: string;
  /** True when the socket is loopback. Loopback alone is NOT enough. */
  loopback: boolean;
  /** The Authorization header, if present. */
  authorization?: string;
  /** True when a paired-remote cookie was presented. Used only to REFUSE. */
  pairedCookiePresent: boolean;
  /**
   * Set once a human at the laptop has armed an install (see update.ts).
   * Loopback callers still need this: a local browser is not a local human.
   */
  loopbackConfirmed: boolean;
}

function safeEqual(a: string, b: string): boolean {
  const da = createHash('sha256').update(a, 'utf8').digest();
  const db = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(da, db);
}

export function authorizeUpdate(input: UpdateAuthInput): UpdateDecision {
  // Refused first and unconditionally. A phone that paired is a phone that
  // typed eight characters once; it must never be able to update the machine
  // it is driving, even if it is sitting on the loopback address somehow.
  if (input.pairedCookiePresent) return { ok: false, reason: 'not_operator' };

  if (input.directorToken && input.authorization?.startsWith('Bearer ')) {
    const presented = input.authorization.slice('Bearer '.length).trim();
    if (presented && safeEqual(presented, input.directorToken)) {
      return { ok: true, via: 'director' };
    }
    return { ok: false, reason: 'no_credential' };
  }

  // Loopback without a human confirmation is still not authority. This is the
  // difference between "a page on this machine asked" and "Mark asked".
  if (input.loopback) {
    if (input.loopbackConfirmed) return { ok: true, via: 'loopback_confirm' };
    return { ok: false, reason: 'wheel_not_armed' };
  }

  return { ok: false, reason: 'no_credential' };
}

/** Human-readable refusal, safe to send to a client. Never echoes a token. */
export function refusalMessage(reason: UpdateRefusal): string {
  switch (reason) {
    case 'not_operator':
      return 'Update controls are not available to paired remotes. Confirm the install at the laptop.';
    case 'wheel_not_armed':
      return 'Update authority requires a local confirmation at the laptop.';
    case 'no_credential':
      return 'Operator authentication required.';
  }
}
