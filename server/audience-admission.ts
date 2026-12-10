/**
 * Audience admission: WHO may become a witness.
 *
 * THE RESIDUAL RISK THIS CLOSES
 *
 * The first version of the witness credential established a nonce, not an
 * identity. The server minted a credential whenever it SERVED the audience page,
 * and `/api/stage/witness` renewed one over HTTP. But "the server served you a
 * page" is a statement about a request, not about a room. Any device on the LAN
 * could:
 *
 *   1. GET /stage                        -> a credential in the HTML,
 *   2. GET /api/stage/witness            -> a fresh one, no page load needed,
 *
 * and then report music state. So an off-site or office-LAN machine could
 * announce "idle" over a sounding rehearsal, and the operator's console would
 * believe it. The credential proved the holder had once reached the port; it
 * proved nothing about being in the room or being trusted by the operator.
 *
 * A nonce answers "is this the same client as before?". It cannot answer "is
 * this client allowed?" -- those are different questions, and treating the first
 * as the second is the defect.
 *
 * THE FIX: ADMISSION IS A DIRECTOR DECISION, DELIVERED TO THE ROOM
 *
 *   - The audience page is split in two: a SHELL that holds no authority, and
 *     content that requires admission. A LAN device can load the shell and is
 *     told plainly that it is not admitted.
 *   - Admission is granted by the DIRECTOR, using the director token the
 *     operator already holds. Nothing is typed into the audience laptop beyond
 *     the URL, and the director token is NEVER sent to it.
 *   - The grant is a server-side record referenced by an HttpOnly cookie. The
 *     cookie alone cannot be made into a credential an off-site attacker can
 *     replay into a director action, because it authorises exactly one thing:
 *     obtaining a witness credential.
 *   - When the server has no director token configured, there is no way to
 *     express "I am the operator", so LAN admission is refused outright. The
 *     audience laptop is expected to be on loopback or to have been admitted
 *     while a token was configured. Failing closed here matches the existing
 *     rule for remote control: an unconfigured token must not degrade to
 *     "everyone in", and it must not degrade to "the nonce is the identity".
 *
 * WHAT THIS DOES *NOT* CLAIM
 *
 * Admission is not authentication of a person. It is the operator saying "this
 * browser may tell me what it hears". One admitted laptop that is later
 * compromised can still lie about the bed. There is no cryptographic defence
 * against a client lying about what its own output device is doing -- the server
 * cannot hear the room. Escalating this further would need hardware the
 * deployment does not have, and inventing a stronger claim than the mechanism
 * supports would be exactly the failure mode this file exists to correct.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** The cookie an admitted audience browser carries. HttpOnly, path-scoped. */
export const AUDIENCE_COOKIE = 'stagemind_audience';

/** An admission is for one browser, for one show, and it is not eternal. */
export const ADMISSION_TTL_MS = 8 * 60 * 60 * 1000;

export interface Admission {
  id: string;
  /** When this admission stops being usable, epoch ms. */
  expiresAt: number;
  /** Free-text note from the operator. Never contains the director token. */
  label: string;
  grantedAt: number;
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function cookieSafeEqual(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b));
}

export function createAdmissionDesk(options: { ttlMs?: number } = {}) {
  const ttlMs = options.ttlMs ?? ADMISSION_TTL_MS;
  /** token -> admission. The token is what the cookie carries; the record is server-side. */
  const grants = new Map<string, Admission>();
  /**
   * admission id -> its token. Kept because the operator needs to REVOKE an
   * admission they can see in the console, and they should not have to copy a
   * secret to do it. Revoking by id deletes the token record as well, so a
   * revoked cookie is dead rather than merely missing from a list.
   */
  const byId = new Map<string, string>();

  function sweep(now: number) {
    for (const [token, record] of grants) {
      if (record.expiresAt <= now) {
        grants.delete(token);
        byId.delete(record.id);
      }
    }
  }

  return {
    /**
     * Admit one audience browser. Called ONLY after director authorisation has
     * already been established -- this function does not check authority, it
     * records a decision that authority was used to make.
     */
    admit(label = '', now = Date.now()): { token: string; record: Admission } {
      sweep(now);
      const token = randomBytes(32).toString('base64url');
      const record: Admission = {
        id: randomBytes(6).toString('hex'),
        expiresAt: now + ttlMs,
        label: label.slice(0, 80),
        grantedAt: now,
      };
      grants.set(token, record);
      byId.set(record.id, token);
      return { token, record };
    },

    /** Is this cookie token an admitted audience browser right now? */
    check(token: string | undefined, now = Date.now()): Admission | null {
      if (!token) return null;
      sweep(now);
      // Constant-time membership: we compare digests rather than looking the
      // token up as a map key, so timing does not reveal proximity to a valid
      // token. Collisions are impossible in practice and handled as a hit, so a
      // digest match can never be a false negative.
      const want = digest(token);
      let hit: Admission | null = null;
      for (const [known, record] of grants) {
        if (timingSafeEqual(digest(known), want)) {
          hit = record;
          break;
        }
      }
      return hit;
    },

    /** Revoke by the short id the operator sees. Returns whether it existed. */
    revoke(id: string): boolean {
      const token = byId.get(id);
      if (!token) return false;
      const record = grants.get(token);
      grants.delete(token);
      byId.delete(id);
      return record !== undefined;
    },

    /** What the console may show: never the token, only the operator-facing facts. */
    list(now = Date.now()): Array<{ id: string; label: string; grantedAt: number; expiresAt: number }> {
      sweep(now);
      return [...grants.values()]
        .map(({ id, label, grantedAt, expiresAt }) => ({ id, label, grantedAt, expiresAt }))
        .sort((a, b) => a.grantedAt - b.grantedAt);
    },

    size(now = Date.now()): number {
      sweep(now);
      return grants.size;
    },
  };
}

export type AdmissionDesk = ReturnType<typeof createAdmissionDesk>;

export { cookieSafeEqual };
