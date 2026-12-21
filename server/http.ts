import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Settings } from './config.ts';
import { isLoopback } from './auth.ts';
import { diagnoseUpstreamError, operatorMessage } from './upstream.ts';
import { openingContext, type ContextGateway } from './context-bridge.ts';
import { handleProviderRoute, type ProviderService } from './provider.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const indexPath = resolve(root, 'client/index.html');
const scriptPath = resolve(root, 'client/app.js');
// One explicitly-allowed binary asset. Not a static directory: the served
// surface stays exactly what is listed here.
const logoPath = resolve(root, 'client/logo.png');

/**
 * Server-side reaper: the number that the UI calls a "session guard" is now an
 * actual guard. A browser timer cannot survive a closed lid, a dead laptop or a
 * dropped VPN, so the deadline lives in the process that created the session.
 *
 * Ordering matters (Kepler's review): the explicit close path must not trade an
 * unbilled session for a spurious error. On close we hang up first and disarm
 * second, so a failed hangup leaves the reaper armed to retry against billing.
 */
export interface Reaper {
  /**
   * Arm a deadline for a session the server just created.
   * Returns false when the reaper has already stopped (shutdown): the caller
   * must then treat the session as leaked and hang it up itself.
   */
  arm(id: string): boolean;
  /** Called when the create path cleans up a session the reaper refused. */
  onCleanupFailed(id: string, cleaned: boolean): void;
  /** Disarm after a successful hangup initiated by the client or shutdown. */
  disarm(id: string): void;
  /** Ids still armed against their deadline. */
  pending(): string[];
  /**
   * Stop the reaper: disarm everything, clear every timer, and refuse all
   * future arming. A session created after this point cannot be reaped, so
   * arm() tells the caller rather than silently accepting it.
   */
  stopAll(): string[];
  /** Deadline in milliseconds, for reporting and tests. */
  readonly deadlineMs: number;
}

export function createReaper(deps: {
  maxSessionSeconds: number;
  hangupSession: (id: string) => Promise<void>;
  /** Called when the reaper itself hangs up, so the caller can log it. */
  onReap?: (id: string, outcome: 'hung-up' | 'failed') => void;
  /** Called when the create path cleans up a session the reaper refused. */
  onCleanupFailed?: (id: string, cleaned: boolean) => void;
  /** Injectable for tests; defaults to the global timer functions. */
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
}): Reaper {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const setTimer = deps.setTimer ?? setTimeout;
  const clearTimer = deps.clearTimer ?? clearTimeout;
  const deadlineMs = deps.maxSessionSeconds * 1000;

  let stopped = false;
  const reaper: Reaper = {
    deadlineMs,
    arm(id) {
      if (stopped) return false; // shutdown: caller must hang up immediately
      if (timers.has(id)) return true; // idempotent: arming twice must not leak a timer
      const timer = setTimer(() => {
        timers.delete(id);
        void deps
          .hangupSession(id)
          .then(() => deps.onReap?.(id, 'hung-up'))
          .catch(() => deps.onReap?.(id, 'failed'));
      }, deadlineMs);
      // Never hold the process open just for a pending deadline.
      (timer as { unref?: () => void }).unref?.();
      timers.set(id, timer);
      return true;
    },
    disarm(id) {
      const timer = timers.get(id);
      if (timer === undefined) return;
      clearTimer(timer);
      timers.delete(id);
    },
    pending() {
      return [...timers.keys()];
    },
    onCleanupFailed: (id: string, cleaned: boolean) => {
      if (cleaned) {
        deps.onCleanupFailed?.(id, cleaned);
        return;
      }
      // A failed cleanup with no logger wired is still a failed cleanup. Never
      // let the absence of a callback turn it back into silence.
      if (deps.onCleanupFailed) deps.onCleanupFailed(id, cleaned);
      else
        console.error(
          `Shutdown cleanup FAILED to hang up session ${id.slice(0, 12)}… and no onCleanupFailed hook is wired; it may still bill.`,
        );
    },
    stopAll() {
      stopped = true;
      const ids = [...timers.keys()];
      for (const timer of timers.values()) clearTimer(timer);
      timers.clear();
      return ids;
    },
  };
  return reaper;
}

export interface HttpDeps {
  settings: Settings;
  /** Creates a session; injected so tests can run without any API key. */
  createSession: (sdp: string) => Promise<{
    id: string;
    sdp: string;
    toolGrant?: { grantId: string; allowedTools: string[] };
  }>;
  hangupSession: (id: string) => Promise<void>;
  /** Optional: when present, every created session gets a server-side deadline. */
  reaper?: Reaper;
  /**
   * Provider credential settings. Loopback-only; a replacement is refused while
   * a session exists or continuous voice is armed.
   */
  provider?: ProviderService;
  /**
   * Optional private-mode context gateway. Absent in the shipped public config;
   * when present it is still gated on OPENAI_CONVERSATION_MODE=eli.
   */
  context?: ContextGateway;
  continuity?: {
    takeOpening(): Promise<{
      generationId: string;
      injectionId: string;
      briefing: string;
      usedChars: number;
      budgetChars: number;
      estimatedTokens: number;
      estimateLabel: 'estimated';
      degraded: boolean;
      omitted: string[];
    } | null>;
  };
  /**
   * Phase 2. When present, the stage routes are served before the Phase 1
   * 404. Phase 1 routes are unchanged and still take precedence, so adding a
   * stage cannot alter voice-bench behaviour.
   */
  stage?: (req: IncomingMessage, res: ServerResponse) => Promise<{ handled: boolean }>;
}

function json(res: ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

/**
 * Distinct error class so the caller can answer 413 instead of blaming the
 * client for a malformed body. Kepler's review: a 413-worthy upload used to
 * return "A JSON body with an SDP offer is required", which is false.
 */
class RequestTooLargeError extends Error {
  constructor() {
    super('request_too_large');
    this.name = 'RequestTooLargeError';
  }
}

async function readBody(req: IncomingMessage, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new RequestTooLargeError();
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Accept a Host header that is plausibly this machine on a LAN: a private or
 * link-local IPv4 literal, or a plain hostname, always with the bound port.
 * Deliberately not a general-purpose check — it exists so that binding a LAN
 * address actually works, without accepting an arbitrary Host header.
 */
function isLanHost(host: string, port: number): boolean {
  const m = /^([^:/]+):(\d+)$/.exec(host);
  if (!m || Number(m[2]) !== port) return false;
  const name = m[1].toLowerCase();
  if (name === '' || name === '0.0.0.0') return false;
  // 127.x is refused explicitly, not folded into the private ranges. This
  // function is only reached when the server is LAN-bound, so a loopback
  // Host here arrives from a client that forged it -- the case the guard
  // exists to reject. 0.0.0.0 is refused above for the same reason.
  // IPv4 literal: accept private ranges and link-local only.
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(name);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    const priv =
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254);
    return priv;
  }
  // Plain hostname. Accept single-label names (mDNS-style: `stagemind`) and
  // `.local` names, which is how a LAN device is normally reached. Deliberately
  // NOT arbitrary dotted domains: `example.com` pointed at this server is not a
  // presentation setup, it is a misconfiguration or an attack, and the loopback
  // default already refuses it.
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])*(\.[a-z0-9]([a-z0-9-]*[a-z0-9])*)*$/.test(name)) return false;
  // Accepted forms, and only these:
  //   stagemind        single label (mDNS / /etc/hosts shorthand)
  //   stagemind.local  mDNS, the Apple path
  //   stagemind.lan    dnsmasq on many home routers
  //   x.home.arpa      the reserved local-resolution namespace
  // A dotted name outside these suffixes is refused: example.com pointed at
  // this server is a misconfiguration or an attack, not a presentation setup.
  if (!name.includes('.')) return true;
  return name.endsWith('.local') || name.endsWith('.lan') || name.endsWith('.home.arpa');
}

export function createHandler({ settings, createSession, hangupSession, reaper, provider, stage, context, continuity }: HttpDeps) {
  return async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', settings.origin);

    // Exact-origin and exact-host checks. On loopback these are strict: only
    // 127.0.0.1 and localhost are accepted. When the operator deliberately binds
    // a non-loopback address (HOST=0.0.0.0, npm run stage:lan), the point is to
    // be reachable by LAN hostname or IP, so those forms are accepted too — the
    // director route still requires the token in that case, which is where the
    // actual authorisation lives. Rejecting every non-loopback Host here made
    // `stage:lan` unreachable before routing even began.
    const host = req.headers.host ?? '';
    const lanBound = settings.host !== '127.0.0.1' && settings.host !== 'localhost';
    const allowedHosts = [`127.0.0.1:${settings.port}`, `localhost:${settings.port}`];
    // This block previously asserted that on a LAN bind a loopback Host "can
    // only come from something rewriting Host". That premise was wrong, and it
    // caused the beta bug: `stage:lan` serves the phone, while the operator's
    // own desktop at http://127.0.0.1:3000/director was refused. A loopback
    // Host is legitimate exactly when the socket peer is loopback, which is
    // not a value the client can choose. See the hostOk decision below.
    // A loopback Host is legitimate on a LAN bind when -- and only when -- the
    // connection really came from this machine. Mark hit this: `stage:lan`
    // serves the phone fine, but the desktop at http://127.0.0.1:3000/director
    // got "Unexpected host", because the guard assumed any loopback Host on a
    // LAN bind must be forged. That premise was wrong. The socket peer is not
    // forgeable the way a header is: if remoteAddress is 127.0.0.1/::1, the
    // request genuinely originated on this host, whatever the Host header says.
    const peerIsLoopback = isLoopback(req.socket.remoteAddress);
    // A loopback-form Host is decided SOLELY by whether the peer is loopback.
    // It must not fall through to isLanHost, which accepts any single-label
    // name -- and `localhost` is single-label, so a remote peer forging
    // `Host: localhost` was accepted on a LAN bind. That was true before this
    // change; routing it through isLanHost would have preserved the hole. So
    // the loopback spellings are settled first, in both directions:
    //   loopback peer + loopback Host -> allowed (the local desktop)
    //   remote peer   + loopback Host -> refused (a forgery)
    // Only a non-loopback spelling reaches the general LAN check.
    const isLoopbackHost = allowedHosts.includes(host);
    const hostOk = lanBound
      ? isLoopbackHost
        ? peerIsLoopback
        : isLanHost(host, settings.port)
      : isLoopbackHost;
    if (!hostOk) {
      json(res, 403, { error: 'Unexpected host.' });
      return;
    }
    // Origin must match the host actually used, so a cross-site page cannot POST
    // by claiming an origin it does not own.
    //
    // The expected origin is derived from the Host header that was JUST
    // validated above, on every bind mode. It used to be `settings.origin`,
    // which is built from the configured PORT before the socket is listening:
    // when the OS assigns a different port, or the operator reaches the same
    // server as `localhost` while config says `127.0.0.1`, every POST was
    // refused with "Unexpected origin" even though the browser was correct.
    // That broke the documented default in the README, not an edge case.
    //
    // This does not loosen anything. `host` is exact-matched against the
    // validated allowlist above, so `http://${host}` is one specific origin,
    // not a wildcard: a request with a forged Host never reaches this line,
    // and an Origin that differs from its own Host is still refused. The
    // scheme is fixed to http because the server does not terminate TLS; if
    // that ever changes this must be revisited, not quietly copied.
    const expectedOrigin = `http://${host}`;
    if (req.method === 'POST' && req.headers.origin !== expectedOrigin) {
      json(res, 403, { error: 'Unexpected origin.' });
      return;
    }

    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      const html = await readFile(indexPath, 'utf8');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(html);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/app.js') {
      const js = await readFile(scriptPath, 'utf8');
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
      res.end(js);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/logo.png') {
      const png = await readFile(logoPath);
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': png.length, 'cache-control': 'no-store' });
      res.end(png);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/config') {
      // Never returns the API key or any part of it.
      json(res, 200, {
        liveModel: settings.liveModel,
        voice: settings.voice,
        speechEagerness: settings.speechEagerness ?? null,
        conversationMode: settings.conversationMode,
        maxSessionSeconds: settings.maxSessionSeconds,
        keyConfigured: Boolean(settings.apiKey),
        providerSettingsUrl: '/director#provider',
      });
      return;
    }
    if (provider) {
      const result = await handleProviderRoute(req, res, provider);
      if (result.handled) return;
    }
    if (req.method === 'POST' && url.pathname === '/api/sessions') {
      if (provider?.busy()) {
        json(res, 409, { error: 'A credential replacement is in progress. Try again when it finishes.' });
        return;
      }
      if (!settings.apiKey) {
        json(res, 503, { error: 'Set OPENAI_API_KEY in .env, then restart the server.' });
        return;
      }
      let payload: unknown;
      try {
        payload = JSON.parse(await readBody(req, 64 * 1024));
      } catch (error) {
        if (error instanceof RequestTooLargeError) {
          json(res, 413, { error: 'Request body exceeds the 64 KiB limit.' });
          return;
        }
        json(res, 400, { error: 'A JSON body with an SDP offer is required.' });
        return;
      }
      const sdp = (payload as { sdp?: unknown })?.sdp;
      if (typeof sdp !== 'string' || !sdp.startsWith('v=0') || sdp.length < 32) {
        json(res, 400, { error: 'A valid SDP offer is required.' });
        return;
      }
      try {
        const created = await createSession(sdp);
        // Arm only after the provider confirmed the session, so a failed create
        // cannot leave a timer pointing at a session that never existed.
        // arm() returns false once shutdown has begun: the reaper will not
        // watch this session, so hang it up inline instead of leaking it.
        if (reaper && !reaper.arm(created.id)) {
          // Shutdown: no timer will ever watch this session. Hang it up inline.
          // A rejected cleanup is the one case that must not be swallowed: the
          // client holds no id, so the log is the only record it may still bill.
          let cleaned = true;
          try {
            await hangupSession(created.id);
          } catch {
            cleaned = false;
          }
          reaper.onCleanupFailed(created.id, cleaned);
          json(res, 503, {
            error: cleaned
              ? 'The server is shutting down.'
              : 'The server is shutting down and the session cleanup could not be confirmed.',
          });
          return;
        }
        // Opening briefing: the plan the session is about to discuss, read from
        // the live stage right now. Additive field -- a client that ignores it
        // behaves exactly as before, and it is absent when the plan is off.
        const briefing = context?.planBriefing?.() ?? null;
        const opening = openingContext(briefing);
        let rehydration: Awaited<ReturnType<NonNullable<HttpDeps['continuity']>['takeOpening']>> = null;
        if (continuity) {
          try {
            rehydration = await continuity.takeOpening();
          } catch {
            rehydration = null;
          }
        }
        const contextPayload = {
          ...(opening ? { opening } : {}),
          ...(rehydration
            ? {
                rehydration: {
                  generationId: rehydration.generationId,
                  injectionId: rehydration.injectionId,
                  briefing: rehydration.briefing,
                  usedChars: rehydration.usedChars,
                  budgetChars: rehydration.budgetChars,
                  estimatedTokens: rehydration.estimatedTokens,
                  estimateLabel: rehydration.estimateLabel,
                  degraded: rehydration.degraded,
                  omitted: rehydration.omitted,
                  providerConversationIdentity: 'does_not_persist',
                },
              }
            : {}),
        };
        json(res, 201, Object.keys(contextPayload).length > 0 ? { ...created, context: contextPayload } : created);
      } catch (error) {
        // Upstream create failed. Report an allowlisted diagnosis, not a bare
        // status: quota vs throttle vs bad key must be distinguishable, and the
        // request id is the only handle support can trace. No key, SDP, raw
        // body or arbitrary header ever reaches the log or the browser.
        const diagnosis = diagnoseUpstreamError(error);
        const status = diagnosis.status ?? 502;
        // Compose the sentence from the status we actually return, so the words
        // and the status line cannot disagree (429 without a recognised code).
        const message = operatorMessage({ ...diagnosis, status });
        console.error(
          'Live session creation failed:',
          JSON.stringify({
            family: diagnosis.family,
            code: diagnosis.code,
            status: diagnosis.status,
            requestId: diagnosis.requestId,
          }),
        );
        json(res, status, {
          error: message,
          diagnostic: {
            family: diagnosis.family,
            code: diagnosis.code,
            status: diagnosis.status,
            requestId: diagnosis.requestId,
          },
        });
      }
      return;
    }
    // --- Eli Context Gateway -------------------------------------------------
    // Private mode only. These routes exist so the browser can (a) learn whether
    // a lookup tool is available and (b) run the lookup LOOPBACK-side. The bridge
    // credential stays in this process; the browser only ever gets records.
    if (req.method === 'GET' && url.pathname === '/api/context') {
      // Shape only: no credential, no bridge URL, no collection names beyond the
      // count. In public/guide mode this reports disabled and nothing else.
      const privateMode = settings.conversationMode === 'eli';
      const on = privateMode && Boolean(context?.enabled);
      // Tools are reported by name only, and only the ones actually advertised.
      // The browser gets no paths, no credential, no prompt text.
      const tools = on && context ? (context.tools as { name?: unknown }[]).map((t) => t.name).filter((n): n is string => typeof n === 'string') : [];
      json(res, 200, {
        privateMode,
        enabled: on,
        tool: on && context?.memoryEnabled ? 'recall_project_context' : null,
        tools,
        plan: on && context?.planEnabled ? { available: true, notesDisclosed: settings.presenterNotes === 'current' } : { available: false, notesDisclosed: false },
        limits: on ? { maxResults: 5, maxSnippetChars: 900, timeoutMs: 2500 } : null,
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/context/recall') {
      // Hard gates first, before any parsing or I/O.
      if (settings.conversationMode !== 'eli' || !context?.enabled) {
        json(res, 404, { error: 'No context gateway is enabled.' });
        return;
      }
      if (req.headers.origin !== `http://${req.headers.host}`) {
        json(res, 403, { error: 'Unexpected origin.' });
        return;
      }
      let payload: unknown;
      try {
        payload = JSON.parse(await readBody(req, 4096));
      } catch (error) {
        json(res, error instanceof RequestTooLargeError ? 413 : 400, { error: 'A JSON body with a topic is required.' });
        return;
      }
      const record = (payload ?? {}) as { tool?: unknown; arguments?: unknown };
      // One allowlisted surface for both tools. Anything not advertised to THIS
      // process is refused before any I/O -- including a plan read in a build
      // where the plan is off.
      const advertised = (context.tools as { name?: unknown }[]).map((t) => t.name).filter((n): n is string => typeof n === 'string');
      if (typeof record.tool !== 'string' || !advertised.includes(record.tool))
        json(res, 400, { error: 'Unknown tool.' });
      else {
        const raw = typeof record.arguments === 'string' ? record.arguments : JSON.stringify(record.arguments ?? {});
        // One call per request; no retry, no queue. A dead bridge yields a report.
        const outcome = await context.call(record.tool, raw).catch(() => ({
          ok: false as const,
          result: { error: 'The context lookup failed. Say you could not check.' },
        }));
        json(res, 200, outcome);
      }
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/sessions/close') {
      let payload: unknown;
      try {
        payload = JSON.parse(await readBody(req, 4096));
      } catch (error) {
        if (error instanceof RequestTooLargeError) {
          json(res, 413, { error: 'Request body exceeds the 4 KiB limit.' });
          return;
        }
        json(res, 400, { error: 'A session id is required.' });
        return;
      }
      const id = (payload as { id?: unknown })?.id;
      if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
        json(res, 400, { error: 'A session id is required.' });
        return;
      }
      try {
        // Hang up FIRST, disarm SECOND. If the hangup throws we return 502 with
        // the reaper still armed, so billing is bounded by the deadline rather
        // than by a disarmed timer nobody will retry. A cancelled timer is an
        // open session; an un-cancelled timer is a cheap extra request.
        await hangupSession(id);
      } catch {
        json(res, 502, { closed: false });
        return;
      }
      reaper?.disarm(id);
      json(res, 200, { closed: true });
      return;
    }

    if (stage) {
      // Phase 2 routes are consulted only after Phase 1 has declined them, so
      // the voice bench's behaviour cannot change by adding a stage.
      const result = await stage(req, res);
      if (result.handled) return;
    }

    json(res, 404, { error: 'Not found.' });
  };
}
