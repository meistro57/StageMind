// Update routes -- what the phone may ask about updates, and what it may not.
//
// The split this file enforces:
//
//   GET  /api/update/status        availability, version, commit, phase. Read-only.
//                                  Director-authorized (the phone may look).
//   POST /api/update/confirm       arms a local install. LOOPBACK ONLY.
//   POST /api/update/queue         queues an install. UPDATE authority only.
//
// Why the confirm/queue pair exists at all, given the LAN is plain HTTP:
//
// A phone on the LAN can ask "is there an update?" -- that leaks nothing an
// attacker could use, and it is genuinely useful. It cannot queue an install,
// because over plain HTTP anyone on the same Wi-Fi can replay whatever the
// phone sends. So the install is armed at the laptop (loopback, with a
// human-typed confirmation) and the phone's role is to be *informed* and, once
// the laptop has armed it, to see the progress.
//
// That is the honest limitation of this release, stated in the API response
// itself (`remoteInstall: false`) rather than only in the README.

import type { IncomingMessage, ServerResponse } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { authorizeUpdate, refusalMessage } from './update-auth.ts';
import { isLoopback } from './auth.ts';
import { readCookie } from './pairing.ts';
import { checkSource, sourceProblemMessage, TRUSTED_REPO } from './update-source.ts';
import type { UpdateStatus } from './updater.ts';

export interface UpdateDeps {
  settings: { directorToken: string };
  /** Root of the app layout (where queue/ and releases/ live). */
  root: string;
  /** Version currently running, for comparison. */
  runningVersion: string;
  /** Current commit, if this tree is a git checkout. */
  runningCommit?: string;
  pairing: { SESSION_COOKIE: string; validate(token: string | undefined): unknown };
  /** Set by the server when a human has armed an install. */
  armed: () => boolean;
  arm: () => void;
  disarm: () => void;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}

/** Read the status file the updater writes, tolerating its absence entirely. */
export function readStatus(root: string): UpdateStatus | null {
  const path = join(root, 'queue', 'status.json');
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as UpdateStatus;
  } catch {
    return null;
  }
}

/** Is an update queued right now? Presence of the request file means yes. */
export function requestPending(root: string): boolean {
  return existsSync(join(root, 'queue', 'request.json'));
}

export interface UpdateRouteDeps extends UpdateDeps {
  /** Director check, passed in so this module does not re-implement auth.ts. */
  isDirector: (req: IncomingMessage) => boolean;
}

export async function handleUpdateRoute(
  req: IncomingMessage,
  res: ServerResponse,
  deps: UpdateRouteDeps,
): Promise<{ handled: boolean }> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const path = url.pathname;
  const loopback = isLoopback(req.socket.remoteAddress);

  // --- availability: the phone may read this -------------------------------
  if (path === '/api/update/status') {
    if (req.method !== 'GET') {
      json(res, 405, { error: 'GET only.' });
      return { handled: true };
    }
    if (!deps.isDirector(req)) {
      json(res, 401, { error: 'Director authentication required.' });
      return { handled: true };
    }
    const status = readStatus(deps.root);
    json(res, 200, {
      runningVersion: deps.runningVersion,
      runningCommit: deps.runningCommit ?? null,
      trustedSource: TRUSTED_REPO,
      queued: requestPending(deps.root),
      armed: deps.armed(),
      // Named in the payload so a client cannot mistake the phone's role.
      remoteInstall: false,
      remoteInstallReason:
        'The stage server is plain HTTP on the LAN. A remote install request could be replayed by any device on the same network, so installs are armed and confirmed at the laptop.',
      status,
    });
    return { handled: true };
  }

  // --- arm / disarm: the human at the laptop -------------------------------
  if (path === '/api/update/confirm') {
    if (req.method !== 'POST') {
      json(res, 405, { error: 'POST only.' });
      return { handled: true };
    }
    // Loopback is required, and is not sufficient: the body must carry the
    // literal word the UI shows, so a script that finds this route by accident
    // cannot arm an install.
    //
    // A paired cookie must also NOT arm an install, even on loopback. A browser
    // at the laptop carries one, so without this a local page could arm an
    // update and the confirmation word would be its only obstacle -- exactly
    // what docs/update-manager-design.md says this function rejects.
    // (Kepler, 2026-12-05: /confirm skipped the cookie check that /queue had.)
    if (!loopback) {
      json(res, 403, { error: 'Local confirmation required: run this at the laptop.' });
      return { handled: true };
    }
    const confirmCookie = readCookie(req.headers.cookie, deps.pairing.SESSION_COOKIE);
    if (confirmCookie && deps.pairing.validate(confirmCookie)) {
      json(res, 403, { error: 'A paired session cannot arm an install. Run it from the operator terminal.' });
      return { handled: true };
    }
    const body = await readSmallJson(req);
    if (body === null) {
      json(res, 400, { error: 'Body must be JSON.' });
      return { handled: true };
    }
    const word = (body as { confirm?: unknown }).confirm;
    if (word !== 'confirm') {
      json(res, 400, { error: 'Send {"confirm":"confirm"} to arm an install.' });
      return { handled: true };
    }
    deps.arm();
    json(res, 200, { armed: true });
    return { handled: true };
  }

  if (path === '/api/update/disarm') {
    if (req.method !== 'POST') {
      json(res, 405, { error: 'POST only.' });
      return { handled: true };
    }
    if (!loopback) {
      json(res, 403, { error: 'Local confirmation required.' });
      return { handled: true };
    }
    const disarmCookie = readCookie(req.headers.cookie, deps.pairing.SESSION_COOKIE);
    if (disarmCookie && deps.pairing.validate(disarmCookie)) {
      json(res, 403, { error: 'A paired session cannot change install state.' });
      return { handled: true };
    }
    deps.disarm();
    json(res, 200, { armed: false });
    return { handled: true };
  }

  // --- queueing: operator authority only -----------------------------------
  if (path === '/api/update/queue') {
    if (req.method !== 'POST') {
      json(res, 405, { error: 'POST only.' });
      return { handled: true };
    }
    const cookie = readCookie(req.headers.cookie, deps.pairing.SESSION_COOKIE);
    const decision = authorizeUpdate({
      directorToken: deps.settings.directorToken,
      loopback,
      authorization: req.headers.authorization,
      pairedCookiePresent: Boolean(cookie && deps.pairing.validate(cookie)),
      loopbackConfirmed: deps.armed(),
    });
    if (!decision.ok) {
      json(res, decision.reason === 'not_operator' ? 403 : 401, { error: refusalMessage(decision.reason) });
      return { handled: true };
    }

    const body = await readSmallJson(req);
    if (body === null) {
      json(res, 400, { error: 'Body must be JSON.' });
      return { handled: true };
    }
    const { repo, ref } = body as { repo?: unknown; ref?: unknown };
    const problem = checkSource(repo, ref);
    if (problem) {
      json(res, 400, { error: sourceProblemMessage(problem) });
      return { handled: true };
    }

    // Queueing is a separate refusal from authorizing: an authorized installer
    // can still be told "not now, the stage is live".
    if (requestPending(deps.root)) {
      json(res, 409, { error: 'An update is already queued.' });
      return { handled: true };
    }

    // The server writes a request file; the updater (a separate program) reads
    // it. The server never executes anything on behalf of this route.
    const written = writeRequest(deps.root, { repo: String(repo), ref: String(ref), requestedAt: Date.now() });
    if (!written.ok) {
      json(res, 500, { error: written.message });
      return { handled: true };
    }
    deps.disarm();
    json(res, 202, {
      queued: true,
      repo,
      ref,
      note: 'The updater will refuse this if the stage is presenting or the tree is dirty.',
    });
    return { handled: true };
  }

  return { handled: false };
}

/**
 * Write the request the updater watches. 'wx' is used so two requests cannot
 * interleave; the file is the queue, so its creation IS the queueing.
 */
export function writeRequest(
  root: string,
  request: { repo: string; ref: string; requestedAt: number },
): { ok: true } | { ok: false; message: string } {
  const dir = join(root, 'queue');
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'request.json'), JSON.stringify(request, null, 2), { flag: 'wx' });
    return { ok: true };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') return { ok: false, message: 'An update is already queued.' };
    return { ok: false, message: 'Could not queue the update.' };
  }
}

/** Read a bounded JSON body. Returns null for anything unusable. */
async function readSmallJson(req: IncomingMessage): Promise<unknown | null> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    total += buf.length;
    if (total > 8192) return null;
    chunks.push(buf);
  }
  if (total === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return null;
  }
}
