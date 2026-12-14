// The handheld remote: pairing, its routes, and the PWA assets.
//
//  - A paired phone is a DIRECTOR: same commands, same state, nothing more.
//  - The token lives in an HttpOnly, SameSite=Strict cookie, so a cross-site page
//    cannot make the browser send it. That is what empties the CSRF surface.
//  - The pairing code is short-lived, single-use and attempt-limited.
//  - Secure transport is documented, not faked: plain HTTP on a trusted LAN is
//    permitted and says so; the cookie's Secure flag follows the real connection.
//
// The remote reuses the SAME stage object as the desktop console. There is one
// transition table and one place a command can be applied.

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { audienceView } from './stage.ts';
import type { Stage } from './stage-http.ts';
import { authorizeDirector, isLoopback } from './auth.ts';
import { readCookie, type Pairing } from './pairing.ts';
import type { Bus } from './events.ts';
import type { Settings } from './config.ts';
import { musicView } from './music-state.ts';
import { stepVolume, volumeOutcome } from './music-volume.ts';
import { handleStageRoute, musicInfo, type MusicHolder } from './stage-http.ts';
import type { ProductionRuntime } from './production-runtime.ts';
import type { LiveCanvasController } from './live-visual.ts';

const root = fileURLToPath(new URL('../', import.meta.url));

const REMOTE_HTML = ['/remote', '/remote.html'];
const REMOTE_ASSETS: Record<string, { file: string; type: string }> = {
  '/remote.js': { file: 'client/remote.js', type: 'text/javascript; charset=utf-8' },
  '/remote.css': { file: 'client/remote.css', type: 'text/css; charset=utf-8' },
  '/manifest.webmanifest': { file: 'client/manifest.webmanifest', type: 'application/manifest+json' },
  '/sw.js': { file: 'client/sw.js', type: 'text/javascript; charset=utf-8' },
  '/icon-192.png': { file: 'client/icon-192.png', type: 'image/png' },
  '/icon-512.png': { file: 'client/icon-512.png', type: 'image/png' },
};

function json(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

type ReadJsonFailure = 'too_large' | 'empty' | 'malformed';

async function readJson(req: IncomingMessage, limit: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new Error('too_large' satisfies ReadJsonFailure);
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim() === '') throw new Error('empty' satisfies ReadJsonFailure);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('malformed' satisfies ReadJsonFailure);
  }
}

function isTls(req: IncomingMessage): boolean {
  return Boolean((req.socket as { encrypted?: boolean }).encrypted);
}

/** Origin must match the Host actually used, as in the main handler. */
function originOk(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return false;
  const host = req.headers.host ?? '';
  return origin === `http://${host}` || origin === `https://${host}`;
}

export interface RemoteDeps {
  stage: Stage;
  bus: Bus;
  settings: Settings;
  pairing: Pairing;
  /**
   * The music bed's belief. Passed in because the bed is per-process state that
   * lives beside the stage, not inside its closed transition table.
   */
  music?: MusicHolder;
  /**
   * Where the bed lives. Needed because the remote delegates to the one music
   * implementation, which must be able to load the asset to answer honestly.
   */
  narrationDir?: string;
  /** Audience witness issuer, passed to the delegated stage handler. */
  witness?: import('./witness.ts').WitnessIssuer;
  /**
   * Audience admission desk, passed through unchanged.
   *
   * The remote DELEGATES the music routes to the same stage handler, so it must
   * not build a second opinion about who is admitted. Passing the one desk means
   * a phone and a laptop are judged by the same record -- a lone phone cannot be
   * admitted as the audience, and a phone already paired as director is admitted
   * for the same reason loopback is.
   */
  admission?: import('./audience-admission.ts').AdmissionDesk;
  runtime?: ProductionRuntime;
  liveCanvas?: LiveCanvasController;
}

function remoteDirector(
  req: IncomingMessage,
  deps: RemoteDeps,
): { ok: boolean; via?: 'cookie' | 'bearer'; sessionId?: string } {
  const { settings, pairing } = deps;
  const loopback = isLoopback(req.socket.remoteAddress);
  if (loopback) return { ok: true, via: 'bearer' };
  if (
    authorizeDirector({ token: settings.directorToken, loopback, authorization: req.headers.authorization }) ===
    'director'
  ) {
    return { ok: true, via: 'bearer' };
  }
  const token = readCookie(req.headers.cookie, pairing.SESSION_COOKIE);
  const session = pairing.validate(token);
  if (session) return { ok: true, via: 'cookie', sessionId: session.id };
  return { ok: false };
}

/**
 * Events are not commands. A loopback socket is trusted for a command because
 * the operator is already logged into the machine; a remote EVENT stream is a
 * paired-device capability and must carry the device's own cookie (or an
 * explicit director bearer). This is what makes unpair able to close the stream:
 * the subscription records the session id it was opened with.
 */
function remoteEventAuth(
  req: IncomingMessage,
  deps: RemoteDeps,
): { ok: boolean; sessionId?: string } {
  const { settings, pairing } = deps;
  const token = readCookie(req.headers.cookie, pairing.SESSION_COOKIE);
  const session = pairing.validate(token);
  if (session) return { ok: true, sessionId: session.id };
  if (
    authorizeDirector({
      token: settings.directorToken,
      loopback: false,
      authorization: req.headers.authorization,
    }) === 'director'
  ) {
    return { ok: true };
  }
  return { ok: false };
}

export async function handleRemoteRoute(
  req: IncomingMessage,
  res: ServerResponse,
  deps: RemoteDeps,
): Promise<{ handled: boolean }> {
  const { stage, bus, settings, pairing, music, narrationDir, witness, admission, runtime, liveCanvas } = deps;
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const path = url.pathname;

  // --- the page and its assets ----------------------------------------------
  if (req.method === 'GET' && REMOTE_HTML.includes(path)) {
    const html = await readFile(resolve(root, 'client/remote.html'), 'utf8');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(html);
    return { handled: true };
  }
  const asset = REMOTE_ASSETS[path];
  if (req.method === 'GET' && asset) {
    try {
      const body = await readFile(resolve(root, asset.file));
      res.writeHead(200, {
        'content-type': asset.type,
        'cache-control': path === '/sw.js' ? 'no-store' : 'public, max-age=300',
        'content-length': body.length,
      });
      res.end(body);
    } catch {
      json(res, 404, { error: 'Not available.' });
    }
    return { handled: true };
  }

  // --- mint a code (director only) -----------------------------------------
  if (path === '/api/remote/pair-code') {
    if (req.method !== 'POST') return handle405(res);
    if (!remoteDirector(req, deps).ok) {
      json(res, 401, { error: 'Director authentication required.' });
      return { handled: true };
    }
    if (!originOk(req)) {
      json(res, 403, { error: 'Unexpected origin.' });
      return { handled: true };
    }
    const issued = pairing.issueCode('remote');
    // Text to read off the laptop screen and type on the phone. NOT a link with
    // the code embedded: a URL ends up in history, the omnibox, and screenshots.
    json(res, 200, {
      code: issued.code,
      expiresAt: issued.expiresAt,
      ttlMs: issued.ttlMs,
      note: 'Enter this on the remote. It works once and expires.',
    });
    return { handled: true };
  }

  // --- redeem a code (the phone) -------------------------------------------
  if (path === '/api/remote/pair') {
    if (req.method !== 'POST') return handle405(res);
    if (!originOk(req)) {
      json(res, 403, { error: 'Unexpected origin.' });
      return { handled: true };
    }
    let payload: unknown;
    try {
      payload = await readJson(req, 2048);
    } catch (error) {
      const failure = (error as Error).message as ReadJsonFailure;
      if (failure === 'too_large') json(res, 413, { error: 'Pairing request is too large.' });
      else if (failure === 'empty') json(res, 400, { error: 'A pairing code is required.' });
      else if (failure === 'malformed') json(res, 400, { error: 'The pairing request is not valid JSON.' });
      else throw error;
      return { handled: true };
    }
    const code = (payload as { code?: unknown })?.code;
    const label = String((payload as { label?: unknown })?.label ?? 'remote').slice(0, 40);
    const outcome = pairing.redeem(typeof code === 'string' ? code : '', label);
    if (!outcome.ok || !outcome.token) {
      // A wrong guess advances the attempt counter on every live code, so ten
      // tries total destroys them all rather than ten tries per code.
      if (outcome.reason === 'unknown_code') pairing.noteFailure();
      const messages: Record<string, string> = {
        unknown_code: 'That code is not valid. Codes work once.',
        expired: 'That code has expired. Ask for a new one.',
        too_many_attempts: 'Too many attempts. Ask for a new code.',
        bad_request: 'A pairing code is required.',
      };
      json(res, outcome.reason === 'bad_request' ? 400 : 401, {
        error: messages[outcome.reason ?? 'unknown_code'] ?? 'Pairing failed.',
        reason: outcome.reason,
      });
      return { handled: true };
    }
    const attrs = [
      `${pairing.SESSION_COOKIE}=${outcome.token}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Strict',
      `Max-Age=${Math.floor(pairing.sessionTtlMs / 1000)}`,
    ];
    // Only mark Secure when the connection really is TLS. Marking it on plain
    // HTTP would make the cookie undeliverable and break the LAN case silently.
    if (isTls(req)) attrs.push('Secure');
    res.setHeader('set-cookie', attrs.join('; '));
    json(res, 200, {
      ok: true,
      sessionId: outcome.sessionId,
      expiresAt: outcome.expiresAt,
      warning: isTls(req)
        ? undefined
        : 'Plain HTTP: the code and session cross the LAN unencrypted. Fine on a network you trust; see the README before using venue Wi-Fi.',
    });
    return { handled: true };
  }

  // --- who am I -------------------------------------------------------------
  if (path === '/api/remote/whoami') {
    if (req.method !== 'GET') return handle405(res);
    const who = remoteDirector(req, deps);
    if (!who.ok) {
      json(res, 401, { error: 'Not paired.' });
      return { handled: true };
    }
    json(res, 200, { director: true, via: who.via, sessionId: who.sessionId ?? null });
    return { handled: true };
  }

  // --- active production layout --------------------------------------------
  if (path === '/api/remote/layout') {
    if (req.method !== 'GET') return handle405(res);
    if (!remoteDirector(req, deps).ok) {
      json(res, 401, { error: 'Pairing required.' });
      return { handled: true };
    }
    json(res, 200, runtime?.layout() ?? { active: false, productionId: null, revision: null, title: null, buttons: [] });
    return { handled: true };
  }

  // --- command, reusing the single transition table ------------------------
  if (path === '/api/remote/command') {
    if (req.method !== 'POST') return handle405(res);
    if (!remoteDirector(req, deps).ok) {
      json(res, 401, { error: 'Pairing required.' });
      return { handled: true };
    }
    if (!originOk(req)) {
      json(res, 403, { error: 'Unexpected origin.' });
      return { handled: true };
    }
    let payload: unknown;
    try {
      payload = await readJson(req, 4096);
    } catch (error) {
      const failure = (error as Error).message as ReadJsonFailure;
      if (failure === 'too_large') json(res, 413, { error: 'Command exceeds the 4 KiB limit.' });
      else if (failure === 'empty') json(res, 400, { error: 'A JSON command body is required.' });
      else if (failure === 'malformed') json(res, 400, { error: 'The request body is not valid JSON.' });
      else throw error;
      return { handled: true };
    }
    // Reconnect safety: a command carries the revision the phone believes it is
    // acting on. If the stage moved while the phone was away, refuse rather than
    // silently jumping. EXCEPT for safety commands: a stop must never be refused
    // because someone else touched the deck.
    const expected = (payload as { expectedRevision?: unknown })?.expectedRevision;
    const type = (payload as { type?: unknown })?.type;
    const productionRevision = (payload as { productionRevision?: unknown })?.productionRevision;
    if (runtime && typeof productionRevision === 'number') {
      const active = runtime.active();
      if (!active || active.revision !== productionRevision) {
        json(res, 409, {
          error: 'The active production changed since this layout was drawn.',
          stale: true,
          productionRevision: active?.revision ?? null,
          layout: runtime.layout(),
        });
        return { handled: true };
      }
    }
    const safety = type === 'emergency-stop' || type === 'clear-emergency';
    const current = stage.state().revision;
    if (!safety && typeof expected === 'number' && expected !== current) {
      json(res, 409, {
        error: 'The stage moved since this screen was drawn.',
        revision: current,
        stale: true,
        state: audienceView(stage.state()),
      });
      return { handled: true };
    }
    const result = stage.apply(payload, { privileged: true });
    json(res, result.status, result.body);
    return { handled: true };
  }

  if (path === '/api/remote/state') {
    if (req.method !== 'GET') return handle405(res);
    if (!remoteDirector(req, deps).ok) {
      json(res, 401, { error: 'Pairing required.' });
      return { handled: true };
    }
    json(res, 200, audienceView(stage.state()));
    return { handled: true };
  }

  if (path === '/api/remote/events') {
    if (req.method !== 'GET') return handle405(res);
    const who = remoteEventAuth(req, deps);
    if (!who.ok) {
      json(res, 401, { error: 'Pairing required.' });
      return { handled: true };
    }
    bus.subscribe(res, { privileged: true, role: 'remote', ...(who.sessionId ? { sessionId: who.sessionId } : {}) });
    const now = stage.state();
    res.write(
      `event: state\ndata: ${JSON.stringify({ type: 'state', revision: now.revision, payload: audienceView(now) })}\n\n`,
    );
    return { handled: true };
  }

  if (path === '/api/remote/live-canvas/clear') {
    if (req.method !== 'POST') return handle405(res);
    if (!remoteDirector(req, deps).ok) {
      json(res, 401, { error: 'Pairing required.' });
      return { handled: true };
    }
    if (!originOk(req)) {
      json(res, 403, { error: 'Unexpected origin.' });
      return { handled: true };
    }
    if (!liveCanvas) {
      json(res, 503, { error: 'Live canvas is not wired on this server.' });
      return { handled: true };
    }
    json(res, 200, liveCanvas.clear());
    return { handled: true };
  }

  // --- audio: the paired phone's own music surface ---------------------------
  //
  // The director console drives the bed through /api/stage/music/control, which
  // requires a DIRECTOR TOKEN. A paired phone has no token -- it holds an
  // HttpOnly session cookie -- so the remote cannot use that route at all.
  // Before these two routes the remote's Music buttons returned 401 from the
  // device they were built for: the controls existed and could never work.
  //
  // Same authorisation as every other remote route (cookie, or bearer, or
  // loopback), same origin discipline, and the phone is a director once paired,
  // so it gets the director's music powers and nothing beyond them.
  if (path === '/api/remote/music/state') {
    if (req.method !== 'GET') return handle405(res);
    if (!remoteDirector(req, deps).ok) {
      json(res, 401, { error: 'Pairing required.' });
      return { handled: true };
    }
    json(res, 200, { music: music ? musicView(music.state()) : null });
    return { handled: true };
  }

  if (path === '/api/remote/music/control') {
    if (req.method !== 'POST') return handle405(res);
    if (!remoteDirector(req, deps).ok) {
      json(res, 401, { error: 'Pairing required.' });
      return { handled: true };
    }
    if (!originOk(req)) {
      json(res, 403, { error: 'Unexpected origin.' });
      return { handled: true };
    }
    let payload: unknown;
    try {
      payload = await readJson(req, 1024);
    } catch (error) {
      const failure = (error as Error).message as ReadJsonFailure;
      if (failure === 'too_large') json(res, 413, { error: 'Music request is too large.' });
      else if (failure === 'empty') json(res, 400, { error: 'A JSON body is required.' });
      else if (failure === 'malformed') json(res, 400, { error: 'The request body is not valid JSON.' });
      else throw error;
      return { handled: true };
    }
    const action = (payload as { action?: unknown })?.action;
    // Volume arrives as a DISCRETE step (issue #11), never an absolute slider
    // value. The phone computes the step it wants (see client/remote.js for the
    // rationale) but the SERVER decides the resulting number from its own
    // believed volume, so a stale phone cannot drag the room to a value nobody
    // chose. The gate check and the requested/effective split live in
    // music-volume.ts; this route only decides that the caller is a paired
    // director and that the request is well formed.
    if (action === 'volume-up' || action === 'volume-down') {
      if (!music || !settings.directorToken) {
        json(res, 503, { error: 'The music bed is not available on this server.' });
        return { handled: true };
      }
      const direction = action === 'volume-up' ? 'up' : 'down';
      const before = music.state().volume;
      const next = stepVolume(before, direction);
      // Broadcast the intent first, exactly as the stage route does for volume:
      // the audience browser may report back before the record below lands, and
      // a stale write afterwards would undo the acknowledgement.
      bus.publish({ type: 'music-command', payload: { action: 'volume', volume: next } });
      const recorded = music.apply({ kind: 'request-volume', volume: next });
      const now = stage.state();
      // "Unknown" is not "missing": when the bed's location is not wired into
      // this server the step is still recorded, and only the STOP/mute/mode
      // gates (which we DO know) can make it non-audible. Only consult the disk
      // when this server actually knows where the narration directory is.
      const available = narrationDir ? (await musicInfo(narrationDir)).available === true : true;
      const outcome = volumeOutcome(next, {
        stopped: now.stopped,
        muted: now.muted,
        mode: now.mode,
        musicAvailable: available,
      });
      json(res, 200, {
        ok: true,
        action,
        changed: recorded.changed,
        // The whole point of this route: the phone is told the difference
        // between what it asked for and what the room would hear. `audible`
        // here means "this volume is what the room would hear", not "music is
        // confirmed playing" -- the music view's `audible` still answers that
        // separate question.
        volume: outcome,
        music: musicView(music.state()),
      });
      return { handled: true };
    }
    if (action !== 'play' && action !== 'stop') {
      json(res, 400, { error: 'action must be "play", "stop", "volume-up" or "volume-down".' });
      return { handled: true };
    }
    // Reuse the ONE music implementation rather than copying its gate here.
    // Duplicating "is the bed allowed to sound" would create a second place for
    // the blackout/mute/latch rules to drift, and the wrong one would win.
    //
    // handleStageRoute demands a director TOKEN, which a paired phone does not
    // hold. We have already established that this caller is a paired director
    // (remoteDirector above), so the request is replayed with the token the
    // server itself owns. The caller's own headers never reach that check.
    const delegated = new URL(req.url ?? '/', 'http://127.0.0.1');
    delegated.pathname = '/api/stage/music/control';
    // The body was already read above, so it cannot be streamed again. Replay it
    // as a one-shot stream of the SAME bytes the caller sent: the delegated
    // handler must validate it exactly as it would for the desktop console,
    // rather than trusting a payload this route pre-approved.
    const replayBody = JSON.stringify(payload);
    const replay = Object.assign(Object.create(Object.getPrototypeOf(req)), req, {
      url: delegated.pathname + delegated.search,
      headers: {
        ...req.headers,
        authorization: `Bearer ${settings.directorToken ?? ''}`,
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(replayBody)),
      },
      [Symbol.asyncIterator]: async function* () {
        yield Buffer.from(replayBody, 'utf8');
      },
    });
    if (!music || !settings.directorToken) {
      // A server with no director token has no director surface at all; refuse
      // rather than pretend the phone has authority it cannot be granted.
      json(res, 503, { error: 'The music bed is not available on this server.' });
      return { handled: true };
    }
    await handleStageRoute(replay, res, { stage, bus, settings, music, narrationDir, witness, admission } as unknown as Parameters<typeof handleStageRoute>[2]);
    return { handled: true };
  }

  // --- unpair: end this device's session and clear the cookie --------------
  // Page JavaScript cannot clear an HttpOnly cookie, so the browser never
  // forgets a pairing on its own. Unpair must be a server round trip: revoke
  // the session behind the cookie (dropping its token immediately, not at the
  // 12 h TTL) and answer with a Set-Cookie that expires it. Idempotent: a
  // second tap, or an unpair with no valid session, still returns 200 so the
  // button is never a dead end.
  if (path === '/api/remote/unpair') {
    if (req.method !== 'POST') return handle405(res);
    // Same origin discipline as /api/remote/command: a cross-site page must
    // not be able to unpair a directored phone. Checked BEFORE any side effect.
    if (!originOk(req)) {
      json(res, 403, { error: 'Unexpected origin.' });
      return { handled: true };
    }
    const token = readCookie(req.headers.cookie, pairing.SESSION_COOKIE);
    const session = pairing.validate(token);
    if (session) {
      pairing.revoke(session.id);
      bus.revokeSession(session.id);
    }
    // Clear the cookie with the SAME attributes pairing used to set it, so the
    // browser matches and drops it. A Max-Age=0 with mismatched Path/Secure is
    // a different cookie and would be silently ignored.
    const attrs = [
      `${pairing.SESSION_COOKIE}=`,
      'Path=/',
      'HttpOnly',
      'SameSite=Strict',
      'Max-Age=0',
    ];
    if (isTls(req)) attrs.push('Secure');
    res.setHeader('set-cookie', attrs.join('; '));
    json(res, 200, { ok: true, revoked: Boolean(session) });
    return { handled: true };
  }

  // --- session management (director only) ----------------------------------
  if (path === '/api/remote/sessions') {
    if (!remoteDirector(req, deps).ok) {
      json(res, 401, { error: 'Director authentication required.' });
      return { handled: true };
    }
    if (req.method === 'GET') {
      json(res, 200, { sessions: pairing.list() });
      return { handled: true };
    }
    if (req.method === 'DELETE') {
      if (!originOk(req)) {
        json(res, 403, { error: 'Unexpected origin.' });
        return { handled: true };
      }
      for (const session of pairing.list()) bus.revokeSession(session.id);
      json(res, 200, { revoked: pairing.revokeAll() });
      return { handled: true };
    }
    json(res, 405, { error: 'GET or DELETE.' });
    return { handled: true };
  }

  return { handled: false };
}

function handle405(res: ServerResponse): { handled: boolean } {
  json(res, 405, { error: 'Method not allowed.' });
  return { handled: true };
}
