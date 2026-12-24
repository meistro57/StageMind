// Phase 2 HTTP routes, kept separate from the Phase 1 voice routes so neither
// has to know about the other. Phase 1 behaviour is untouched: these are added
// routes on the same server, not a second server.

import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Settings } from './config.ts';
import { audienceView, initialStage, parseCommand, transition, type Deck, type StageState } from './stage.ts';
import { authorizeDirector, isLoopback } from './auth.ts';
import type { WitnessIssuer } from './witness.ts';
import { AUDIENCE_COOKIE, type AdmissionDesk } from './audience-admission.ts';
import { readCookie } from './pairing.ts';
import { narrateInfo, resolveTrack, loadNarration, servedName } from './narration.ts';
import { loadMusic, resolveMusic, musicExists, musicContentType } from './music.ts';
import { resolveProductionAsset } from './production.ts';
import {
  applyMusicEvent,
  INITIAL_MUSIC,
  musicView,
  playRefusal,
  type MusicState,
  type MusicEvent,
} from './music-state.ts';
import type { Bus } from './events.ts';
import { audioView, type AudioHolder } from './audio-state.ts';
import { audioAssetContentType, buildAudioPlan, findAudioAsset, type SoundstageHolder } from './soundstage.ts';
import type { ProductionRuntime } from './production-runtime.ts';
import { LIVE_VISUAL_ID, publicLiveSketchScope, type LiveCanvasController } from './live-visual.ts';
import type { WebStageController } from './web-stage.ts';

const root = fileURLToPath(new URL('../', import.meta.url));

/**
 * The app version, read once from package.json -- the single source of truth.
 *
 * Deliberately NOT a hardcoded string in the HTML. A version label duplicated
 * in a template drifts silently the first time someone bumps the package, and
 * a tester reporting a bug against a stale version number wastes everyone's
 * time. If this read fails the build is broken anyway; we surface that rather
 * than inventing a plausible version.
 */
export function readAppVersion(): string {
  const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { version?: unknown };
  if (typeof pkg.version !== 'string' || pkg.version.trim() === '') {
    throw new Error('package.json has no usable "version" field');
  }
  return pkg.version.trim();
}

/** The issue tracker a tester reports against. Fixed, and identical everywhere. */
export const ISSUES_URL = 'https://github.com/meistro57/StageMind/issues';

/**
 * Inject the version and issues link into an operator-facing page.
 *
 * Operator pages only. The audience projection gets no chrome, so this is never
 * applied to stage.html: a version badge on the projector would be noise in
 * front of an audience.
 */
export function decorateOperatorHtml(html: string, version: string): string {
  const badge =
    `<span id="app-version" title="StageMind version">v${version}</span>` +
    `<a id="issues-link" href="${ISSUES_URL}" target="_blank" rel="noopener noreferrer"` +
    ` title="Report a problem">Issues &#8599;</a>`;
  // Marker chosen so a missing replacement is loud rather than silent: if the
  // template loses this anchor the tests fail instead of the badge vanishing.
  if (!html.includes('<!-- operator-chrome -->')) {
    throw new Error('director.html is missing the operator-chrome marker');
  }
  return html.replace('<!-- operator-chrome -->', badge);
}

export interface StageDeps {
  settings: Settings;
  bus: Bus;
  deck: Deck;
  /** Overridable so tests can drive the clock-free path without a socket. */
  ready?: () => boolean;
  onChange?: (state: StageState) => void;
}

/**
 * The server's belief about the music bed, held beside the stage because it is
 * per-process presentation state, not per-connection.
 *
 * It lives OUTSIDE `Stage` on purpose: Stage's transition table is a closed,
 * exhaustively-tested set of commands, and the music bed is not a stage
 * command -- it is an audio side-channel whose truth lives in a browser. Adding
 * a `music` case to that table would put an unobservable value inside the one
 * structure that is supposed to be provably deterministic.
 */
export interface MusicHolder {
  state(): MusicState;
  /** Apply an event and, when it moved, announce the new belief on the bus. */
  apply(event: MusicEvent): { state: MusicState; changed: boolean };
}

export function createMusicHolder(bus: Bus): MusicHolder {
  let current = INITIAL_MUSIC;
  return {
    state: () => current,
    apply(event) {
      const result = applyMusicEvent(current, event);
      current = result.state;
      // Announce only real transitions. A refused play is reported to its own
      // caller; broadcasting it would make every press look like activity.
      if (result.changed) {
        // The bus carries OBSERVABLE phases only. 'starting' and 'stopped' are
        // server beliefs the audience client never witnesses, so they are
        // reported as the nearest observable fact: starting -> idle (nothing is
        // confirmed sounding), stopped -> idle. Sending 'starting' on the wire
        // would invite a client to treat an intent as an observation, which is
        // precisely the false-acknowledgement this slice removes.
        const view = musicView(current);
        const phase = view.phase === 'playing' ? 'playing' : view.phase === 'blocked' ? 'blocked' : 'idle';
        bus.publish({ type: 'music-state', payload: { phase, reason: view.reason, volume: view.volume } });
      }
      return result;
    },
  };
}

export interface Stage {
  state(): StageState;
  deck(): Deck;
  replaceDeck(
    deck: Deck,
    options?: { canvas?: StageState['canvas'] },
  ): { ok: true; state: StageState } | { ok: false; refused: string };
  apply(command: unknown, opts: { privileged: boolean }): { ok: boolean; status: number; body: unknown };
  /** Notes for a slide. Director-only; the caller must have checked auth. */
  notes(slide: number): { title: string; notes: string } | null;
}

export function createStage(deps: StageDeps): Stage {
  const { settings, bus, deck } = deps;
  let activeDeck = deck;
  let current = initialStage(activeDeck);

  const broadcastState = () =>
    bus.publish({ type: 'state', revision: current.revision, payload: audienceView(current) });

  const stage: Stage = {
    state: () => current,
    deck: () => activeDeck,
    replaceDeck(nextDeck, options = {}) {
      if (current.stopped) return { ok: false, refused: 'emergency stop is latched' };
      const revision = current.revision + 1;
      current = {
        ...initialStage(nextDeck),
        revision,
        ...(options.canvas !== undefined ? { canvas: options.canvas } : {}),
      };
      activeDeck = nextDeck;
      deps.onChange?.(current);
      broadcastState();
      return { ok: true, state: current };
    },
    apply(raw, { privileged }) {
      const command = parseCommand(raw);
      if (!command) return { ok: false, status: 400, body: { error: 'Not a stage command.' } };
      const result = transition(current, activeDeck, command);
      if (!result.changed) {
        // A refusal is reported with the state that was kept, so a client can
        // re-sync instead of guessing why nothing happened.
        return {
          ok: false,
          status: result.refused ? 409 : 200,
          body: { changed: false, refused: result.refused, state: audienceView(result.state) },
        };
      }
      current = result.state;
      deps.onChange?.(current);
      broadcastState();
      return { ok: true, status: 200, body: { changed: true, state: audienceView(current) } };
    },
    notes(slide) {
      if (!Number.isInteger(slide) || slide < 0 || slide >= activeDeck.slides.length) return null;
      const s = activeDeck.slides[slide]!;
      return { title: s.title ?? '', notes: typeof s.notes === 'string' ? s.notes : '' };
    },
  };
  return stage;
}

/** Load a deck from disk. Validates the shape rather than trusting the file. */
export async function loadDeck(path: string): Promise<Deck> {
  const raw = await readFile(path, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Deck at ${path} is not valid JSON.`);
  }
  const slides = (parsed as { slides?: unknown })?.slides;
  if (!Array.isArray(slides) || slides.length === 0) throw new Error(`Deck at ${path} needs a non-empty "slides" array.`);
  slides.forEach((slide, index) => {
    if (typeof slide !== 'object' || slide === null) throw new Error(`Slide ${index} is not an object.`);
    const s = slide as { title?: unknown; body?: unknown; notes?: unknown; sceneId?: unknown; visual?: unknown };
    if (typeof s.title !== 'string') throw new Error(`Slide ${index} needs a string title.`);
    if (typeof s.body !== 'string') throw new Error(`Slide ${index} needs a string body.`);
    if (s.notes !== undefined && typeof s.notes !== 'string') throw new Error(`Slide ${index} notes must be a string.`);
    if (s.sceneId !== undefined && (typeof s.sceneId !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(s.sceneId)))
      throw new Error(`Slide ${index} sceneId must match ${'/^[a-z0-9][a-z0-9._-]{0,63}$/'}.`);
    if (s.visual !== undefined && (typeof s.visual !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(s.visual)))
      throw new Error(`Slide ${index} visual must be a visual id.`);
  });
  // Strip anything the schema does not name, so an unexpected key cannot ride
  // along into a response later.
  return {
    slides: slides.map((slide) => {
      const s = slide as { title: string; body: string; notes?: string };
      return { title: s.title, body: s.body, ...(s.notes === undefined ? {} : { notes: s.notes }) };
    }),
  };
}

export interface StageRouteResult {
  handled: boolean;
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

type ReadJsonFailure = 'too_large' | 'empty' | 'malformed';

/**
 * Body reading distinguishes its failures instead of collapsing them into one
 * 400. 'You sent nothing', 'you sent something that is not JSON' and 'you sent
 * too much' need three different messages: a client that is told 'a JSON
 * command is required' when it did send JSON learns nothing it can act on.
 */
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

const DIRECTORS = ['/director', '/director.html'];
const STUDIOS = ['/studio', '/studio.html'];
const AUDIENCE = ['/stage', '/stage.html'];
// Locally bundled OFL fonts for the Living Hive design system. Exact names only:
// no directory walk, no user-supplied path segment.
const HIVE_FONT_FILES = new Set([
  '/fonts/fraunces-latin-var.woff2',
  '/fonts/inter-latin-var.woff2',
  '/fonts/jetbrains-mono-latin-var.woff2',
]);

/**
 * Serve the Phase 2 routes. Returns { handled: false } for anything it does not
 * own, so the Phase 1 handler keeps its existing routing untouched.
 */
/**
 * Does this request carry a live witness credential?
 *
 * Used only where BOTH a director credential and a witness grant are acceptable
 * -- reading belief state. Never used to authorise an action: a witness may
 * describe the bed, never command it.
 */
function hasWitness(header: string | string[] | undefined, witness?: WitnessIssuer): boolean {
  if (!witness) return false;
  const raw = Array.isArray(header) ? header[0] : header;
  return witness.check(raw).ok;
}

export async function handleStageRoute(
  req: IncomingMessage,
  res: ServerResponse,
  {
    stage,
    bus,
    settings,
    narrationDir,
    music,
    witness,
    admission,
    audio,
    runtime,
    liveCanvas,
    webStage,
    soundstage,
  }: {
    stage: Stage;
    bus: Bus;
    settings: Settings;
    narrationDir?: string;
    /**
     * Mints and checks the short-lived audience witness credential. When absent,
     * the report route stays open and says so in its own response rather than
     * silently pretending to be protected.
     */
    witness?: WitnessIssuer;
    /**
     * Records which browsers the operator admitted to the audience seat.
     *
     * A witness credential on its own establishes a NONCE, not an identity: any
     * LAN device that could fetch the page could hold one. Admission is the
     * missing half -- it is a director decision, held server-side, referenced by
     * an HttpOnly cookie, and it is what makes "I am the audience laptop" a fact
     * instead of an assertion. When absent, audience-page minting falls back to
     * the old behaviour and the routes say so, rather than implying protection
     * that is not there.
     */
    admission?: AdmissionDesk;
    /**
     * Optional so the existing narrow tests and any caller that only needs the
     * deck keep compiling. When absent the music routes still work but report
     * `music: null` rather than inventing a phase to report.
     */
    music?: MusicHolder;
    audio?: AudioHolder;
    runtime?: ProductionRuntime;
    liveCanvas?: LiveCanvasController;
    webStage?: WebStageController;
    soundstage?: SoundstageHolder;
  },
): Promise<StageRouteResult> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const path = url.pathname;
  const loopback = isLoopback(req.socket.remoteAddress);

  if (req.method === 'GET' && path.startsWith('/api/stage/visual/')) {
    const id = decodeURIComponent(path.slice('/api/stage/visual/'.length));
    if (id === LIVE_VISUAL_ID && liveCanvas) {
      const live = liveCanvas.publicState();
      if (!live.document) {
        json(res, 404, { error: 'No such visual document in the active production.' });
        return { handled: true };
      }
      const sketch = liveCanvas.liveSketchState();
      json(res, 200, {
        document: live.document,
        revision: live.revision,
        scope: publicLiveSketchScope(live.scope),
        liveSketch: {
          enabled: sketch.enabled,
          paused: sketch.paused,
          speed: sketch.speed,
          revision: sketch.revision,
          scope: sketch.scope,
        },
      });
      return { handled: true };
    }
    const document = runtime?.visual(id) ?? null;
    if (!document) {
      json(res, 404, { error: 'No such visual document in the active production.' });
      return { handled: true };
    }
    json(res, 200, { document });
    return { handled: true };
  }

  /**
   * Who may hold a witness credential?
   *
   * Three answers, and the third is the new one:
   *
   *   loopback  -- the operator's own machine. The OS login already established
   *                that this is the machine in the room.
   *   admitted  -- a browser the director explicitly admitted, proven by the
   *                HttpOnly admission cookie. This is the audience laptop.
   *   director  -- a director bearer token. Allowed for the same reason loopback
   *                is: that credential can already do everything.
   *
   * Anything else is NOT the audience, however easily it reached the port.
   * Checking this here rather than at each call site means the seven routes that
   * mint or renew a witness cannot drift apart on the rule.
   */
  function audienceAdmitted(): boolean {
    if (loopback) return true;
    if (authorizeDirector({ token: settings.directorToken, loopback, authorization: req.headers.authorization }) === 'director') {
      return true;
    }
    if (!admission) return true; // feature not wired: preserve previous behaviour
    return admission.check(readCookie(req.headers.cookie, AUDIENCE_COOKIE)) !== null;
  }

  // --- the command surface: director only -----------------------------------
  if (path === '/api/stage/command') {
    if (req.method !== 'POST') {
      json(res, 405, { error: 'POST only.' });
      return { handled: true };
    }
    if (authorizeDirector({ token: settings.directorToken, loopback, authorization: req.headers.authorization }) !== 'director') {
      json(res, 401, { error: 'Director authentication required.' });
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
      // Anything else is not the client's fault -- an aborted request, a stream
      // failure mid-iteration. Saying 'not valid JSON' about a body that was
      // never fully read is a false statement, and worse, it hides an internal
      // fault behind a 400. Rethrow so it surfaces as a 500.
      else throw error;
      return { handled: true };
    }
    const result = stage.apply(payload, { privileged: true });
    json(res, result.status, result.body);
    return { handled: true };
  }

  // --- narration playback control: director only ----------------------------
  //
  // This broadcasts a verb to the audience client, which owns the <audio>
  // element. It cannot navigate, cannot start a second clip, and cannot reach a
  // file: the slide and the clip were already decided by the state.
  if (path === '/api/stage/narration/control') {
    if (req.method !== 'POST') {
      json(res, 405, { error: 'POST only.' });
      return { handled: true };
    }
    if (authorizeDirector({ token: settings.directorToken, loopback, authorization: req.headers.authorization }) !== 'director') {
      json(res, 401, { error: 'Director authentication required.' });
      return { handled: true };
    }
    let payload: unknown;
    try {
      payload = await readJson(req, 1024);
    } catch {
      json(res, 400, { error: 'A JSON body is required.' });
      return { handled: true };
    }
    const action = (payload as { action?: unknown })?.action;
    if (action !== 'play' && action !== 'pause' && action !== 'stop') {
      json(res, 400, { error: 'action must be play, pause or stop.' });
      return { handled: true };
    }
    // A paused or stopped deck does not accept a play command that would make
    // sound during a blackout or after an emergency stop. Refuse, and say so.
    const now = stage.state();
    if (action === 'play' && (now.stopped || now.muted || now.mode !== 'slides')) {
      json(res, 409, { error: 'Cannot start narration while stopped, muted or off-slides.' });
      return { handled: true };
    }
    bus.publish({ type: 'narration-command', payload: { action } });
    json(res, 200, { ok: true, action });
    return { handled: true };
  }

  // --- ambient score control: director only ---------------------------------
  //
  // Same shape as narration control, and for the same reason: this broadcasts a
  // verb to the ONE client that owns playback. It cannot name a file and it
  // cannot bypass the gate -- the audience client re-checks the shared sound
  // permission before making noise, so a play here during a blackout is refused
  // at the client even if this endpoint allowed the request.
  if (path === '/api/stage/music/control') {
    if (req.method !== 'POST') {
      json(res, 405, { error: 'POST only.' });
      return { handled: true };
    }
    if (authorizeDirector({ token: settings.directorToken, loopback, authorization: req.headers.authorization }) !== 'director') {
      json(res, 401, { error: 'Director authentication required.' });
      return { handled: true };
    }
    let payload: unknown;
    try {
      payload = await readJson(req, 1024);
    } catch {
      json(res, 400, { error: 'A JSON body is required.' });
      return { handled: true };
    }
    const body = payload as { action?: unknown; volume?: unknown };
    const action = body?.action;
    if (action !== 'play' && action !== 'stop' && action !== 'volume') {
      json(res, 400, { error: 'action must be play, stop or volume.' });
      return { handled: true };
    }
    if (action === 'volume') {
      // Number(null) is 0 and Number('') is 0, so a bare Number() check would
      // accept null and the empty string as "volume zero" -- silently muting the
      // bed on a malformed request instead of refusing it. Require an actual
      // number before coercing.
      const raw = body?.volume;
      const volume = typeof raw === 'number' ? raw : Number.NaN;
      if (!Number.isFinite(volume) || volume < 0 || volume > 1) {
        json(res, 400, { error: 'volume must be a number between 0 and 1.' });
        return { handled: true };
      }
      // The audience client still owns the element, so the verb must be
      // broadcast. What changed here is that the server also RECORDS it, so the
      // next reader of music-state can see the operator's intent rather than
      // inferring it from a bus message that has already gone.
      bus.publish({ type: 'music-command', payload: { action, volume } });
      const recorded = music?.apply({ kind: 'request-volume', volume });
      json(res, 200, { ok: true, action, volume, music: recorded ? musicView(recorded.state) : null });
      return { handled: true };
    }
    // A play command during a blackout or emergency stop is refused for the
    // same reason narration is: the room is not supposed to hear anything.
    if (action === 'play') {
      const now = stage.state();
      const loaded = narrationDir ? await musicInfo(narrationDir) : { available: false };
      const refusal = playRefusal({
        stopped: now.stopped,
        muted: now.muted,
        mode: now.mode,
        musicAvailable: loaded.available === true,
      });
      if (refusal) {
        // Record the refusal so a remote asking "why nothing happened" gets the
        // specific reason instead of an empty promise. This is not a transition
        // and it is not announced on the bus.
        music?.apply({ kind: 'request-play', allowed: false, refusal });
        json(res, 409, { error: `Cannot start music: ${refusal}.`, reason: refusal, music: music ? musicView(music.state()) : null });
        return { handled: true };
      }
      // Broadcast first, then record: the audience client may respond before
      // this line runs, and '/confirmed' must not be overwritten by a stale
      // 'starting' written afterwards.
      const recorded = music?.apply({ kind: 'request-play', allowed: true });
      bus.publish({ type: 'music-command', payload: { action } });
      json(res, 200, {
        ok: true,
        action,
        // The truthful part: accepted, NOT yet audible. Only a report from the
        // audience client can promote this to 'playing'.
        accepted: true,
        music: recorded ? musicView(recorded.state) : null,
      });
      return { handled: true };
    }
    // stop: always permitted. Silencing the room is never the wrong move.
    const recorded = music?.apply({ kind: 'request-stop' });
    bus.publish({ type: 'music-command', payload: { action } });
    json(res, 200, { ok: true, action, music: recorded ? musicView(recorded.state) : null });
    return { handled: true };
  }

  // --- music state read ------------------------------------------------------
  //
  // Readable by the director OR a paired remote: an operator holding the phone
  // is exactly who needs to know whether the bed is actually sounding.
  if (path === '/api/stage/music/state') {
    if (req.method !== 'GET') {
      json(res, 405, { error: 'GET only.' });
      return { handled: true };
    }
    // Director, or a paired phone. The comment above used to claim this while
    // the code checked nothing: ANY device on the LAN could read it. Belief
    // state names whether the room is muted, blacked out or stopped, and what
    // the operator last tried to play. That is presentation intelligence, not a
    // public fact, so it now needs one of the two credentials that mean
    // anything here.
    if (authorizeDirector({ token: settings.directorToken, loopback, authorization: req.headers.authorization }) !== 'director' && !hasWitness(req.headers['x-stage-witness'], witness)) {
      json(res, 401, { error: 'Director or audience witness required.' });
      return { handled: true };
    }
    json(res, 200, { music: music ? musicView(music.state()) : null });
    return { handled: true };
  }

  // --- audience admission: the director decides who the audience IS ----------
  //
  // Deliberately director-only on every method that CHANGES anything. A LAN peer
  // must not be able to admit itself, or the admission would be a nonce under a
  // new name and we would have closed nothing.
  if (path === '/api/stage/audience' && admission) {
    const isDirector =
      authorizeDirector({ token: settings.directorToken, loopback, authorization: req.headers.authorization }) === 'director';

    if (req.method === 'GET') {
      // Listing admissions is a director view: it says which browsers the
      // operator has trusted, which is not audience information.
      if (!isDirector) {
        json(res, 401, { error: 'Director authentication required.' });
        return { handled: true };
      }
      json(res, 200, { admitted: admission.list() });
      return { handled: true };
    }

    if (req.method !== 'POST') {
      json(res, 405, { error: 'GET or POST only.' });
      return { handled: true };
    }

    if (!isDirector) {
      json(res, 401, { error: 'Only the director may admit an audience browser.' });
      return { handled: true };
    }

    // Any secret in the body is REFUSED rather than ignored. If somebody has got
    // as far as designing "send me the director token over the LAN", the right
    // answer is a rejection that says why, not a quiet success that leaves them
    // believing the token made the trip.
    let payload: unknown = {};
    try {
      const raw = await readJson(req, 2048);
      payload = raw ?? {};
    } catch {
      json(res, 400, { error: 'A JSON body is required ({} to admit with no label).' });
      return { handled: true };
    }
    const body = payload as { label?: unknown; token?: unknown; directorToken?: unknown };
    if (body?.token !== undefined || body?.directorToken !== undefined) {
      json(res, 400, {
        error:
          'Do not send the director token. Admission is granted from the director console; the audience browser only receives an HttpOnly cookie.',
        reason: 'director_token_must_not_travel',
      });
      return { handled: true };
    }

    const label = typeof body?.label === 'string' ? body.label : '';
    const { token, record } = admission.admit(label);
    const cookie = [
      `${AUDIENCE_COOKIE}=${token}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${Math.floor((record.expiresAt - Date.now()) / 1000)}`,
    ].join('; ');
    res.setHeader('set-cookie', cookie);
    // SameSite=Lax rather than Strict: the audience laptop is admitted from the
    // director console on the SAME host, so a top-level navigation carries the
    // cookie, while a cross-site subresource cannot. HttpOnly because no script
    // in the room needs to read it -- the page only needs the witness it receives
    // in its own HTML.
    json(res, 201, {
      admitted: { id: record.id, label: record.label, grantedAt: record.grantedAt, expiresAt: record.expiresAt },
    });
    return { handled: true };
  }

  if (path === '/api/stage/audience/revoke' && admission) {
    if (req.method !== 'POST') {
      json(res, 405, { error: 'POST only.' });
      return { handled: true };
    }
    if (authorizeDirector({ token: settings.directorToken, loopback, authorization: req.headers.authorization }) !== 'director') {
      json(res, 401, { error: 'Director authentication required.' });
      return { handled: true };
    }
    let body: { id?: unknown };
    try {
      body = (await readJson(req, 1024)) as { id?: unknown };
    } catch {
      json(res, 400, { error: 'A JSON body with an admission id is required.' });
      return { handled: true };
    }
    if (typeof body?.id !== 'string' || body.id.length === 0) {
      json(res, 400, { error: 'A JSON body with an admission id is required.' });
      return { handled: true };
    }
    if (!admission.revoke(body.id)) {
      json(res, 404, { error: 'No such admission. It may already have expired.' });
      return { handled: true };
    }
    json(res, 200, { revoked: body.id, remaining: admission.list().length });
    return { handled: true };
  }

  // --- witness renewal --------------------------------------------------------
  //
  // The page needs a fresh credential when its 30 seconds lapse, and it must not
  // reload to get one: a reload restarts the <audio> element and interrupts the
  // very sound it is trying to describe. Minting here is deliberately cheap and
  // unauthenticated -- that is unavoidable, because the audience laptop has no
  // credential by design. What keeps it from being a hole is that a witness can
  // only ever DESCRIBE the bed; it can never start it, stop it, or read it.
  if (path === '/api/stage/witness') {
    if (req.method !== 'GET') {
      json(res, 405, { error: 'GET only.' });
      return { handled: true };
    }
    if (!witness) {
      json(res, 503, { error: 'Witness credentials are not configured on this server.' });
      return { handled: true };
    }
    // Renewal is where the original version leaked authority: a LAN device with
    // no page load could mint an unlimited supply of credentials here. A nonce
    // is not an identity, and this route is where that gap was easiest to use.
    if (!audienceAdmitted()) {
      json(res, 403, {
        error: 'This browser is not admitted to the audience seat.',
        reason: 'not_admitted',
      });
      return { handled: true };
    }
    const grant = witness.issue();
    json(res, 200, { token: grant.token, expiresAt: grant.expiresAt, remaining: grant.remaining });
    return { handled: true };
  }

  // --- audio readiness report: the audience client's observation -------------
  //
  // Browser autoplay is document-specific. A director click in another window
  // cannot grant playback to the stage, so the audience document reports whether
  // its own pre-show gesture actually armed audio. The director console reads
  // this; the audience display stays clean and never shows a setup control once
  // the gesture is taken.
  if (path === '/api/stage/audio/report') {
    if (req.method !== 'POST') {
      json(res, 405, { error: 'POST only.' });
      return { handled: true };
    }
    if (!audio) {
      json(res, 503, { error: 'Audio state is not wired on this server.' });
      return { handled: true };
    }
    const presented = req.headers['x-stage-witness'];
    const witnessToken = Array.isArray(presented) ? presented[0] : presented;
    if (witness) {
      if (admission && !audienceAdmitted()) {
        json(res, 403, { error: 'This browser is not admitted to the audience seat.' });
        return { handled: true };
      }
      const verdict = witness.check(witnessToken);
      if (!verdict.ok) {
        json(res, 401, { error: 'A valid witness credential is required to report audio state.' });
        return { handled: true };
      }
    }
    let payload: unknown;
    try {
      payload = await readJson(req, 1024);
    } catch {
      json(res, 400, { error: 'A JSON body is required.' });
      return { handled: true };
    }
    const body = payload as { phase?: unknown; reason?: unknown };
    const phase = body?.phase;
    if (phase !== 'unknown' && phase !== 'locked' && phase !== 'armed' && phase !== 'playing' && phase !== 'idle' && phase !== 'blocked') {
      json(res, 400, { error: 'phase must be unknown, locked, armed, playing, idle or blocked.' });
      return { handled: true };
    }
    const result = audio.apply({ kind: 'report', phase, ...(typeof body.reason === 'string' ? { reason: body.reason } : {}) });
    json(res, 200, { ok: true, changed: result.changed, audio: audioView(result.state) });
    return { handled: true };
  }

  if (path === '/api/stage/audio') {
    if (req.method !== 'GET') {
      json(res, 405, { error: 'GET only.' });
      return { handled: true };
    }
    if (authorizeDirector({ token: settings.directorToken, loopback, authorization: req.headers.authorization }) !== 'director' && !hasWitness(req.headers['x-stage-witness'], witness)) {
      json(res, 401, { error: 'Director or audience witness required.' });
      return { handled: true };
    }
    json(res, 200, { audio: audio ? audioView(audio.state()) : null });
    return { handled: true };
  }

  // --- music report: the audience client's observation ------------------------
  //
  // The ONE route by which belief about the bed changes. The audience client
  // owns the <audio> element; it is the only witness, and the server downgrades
  // itself from 'starting' to whatever this endpoint says. Deliberately not
  // director-authenticated: the audience laptop has no director token by
  // design. It is structurally safe for the same reason the bus event is: a
  // fixed phase, an optional bounded volume, and a short reason string.
  //
  // A report may NOT start music. It can only correct what we believe.
  if (path === '/api/stage/music/report') {
    if (req.method !== 'POST') {
      json(res, 405, { error: 'POST only.' });
      return { handled: true };
    }
    // WHO IS ALLOWED TO SAY THIS?
    //
    // Anyone who can reach the port used to be able to. On a LAN that is any
    // device on the network, and any page that can be induced to POST. An
    // anonymous "idle" while a rehearsal is sounding makes the operator's
    // console confidently wrong, which is worse than making it blank.
    //
    // So the reporter must present the witness credential the server handed to
    // the audience page it served. It expires in seconds, cannot start music,
    // and cannot authorise a director action.
    const presented = req.headers['x-stage-witness'];
    const witnessToken = Array.isArray(presented) ? presented[0] : presented;
    if (witness) {
      // ADMISSION IS CHECKED BEFORE THE CREDENTIAL IS EVEN LOOKED AT.
      //
      // Order matters here. A valid witness presented by a browser that was
      // never admitted is still a forged claim about the room: it proves the
      // sender once had a credential, not that it is the laptop in the room. So
      // the question "are you admitted?" comes first and "is your credential
      // live?" second, and both must hold.
      if (admission && !audienceAdmitted()) {
        json(res, 403, {
          error: 'This browser is not admitted to the audience seat.',
          reason: 'not_admitted',
        });
        return { handled: true };
      }
      const verdict = witness.check(witnessToken);
      if (!verdict.ok) {
        const why = verdict.reason === 'expired'
          ? 'The witness credential has expired. Reload the audience page.'
          : verdict.reason === 'exhausted'
            ? 'This witness credential has no reports left.'
            : 'A valid witness credential is required to report music state.';
        json(res, 401, { error: why, reason: verdict.reason });
        return { handled: true };
      }
    }

    let payload: unknown;
    try {
      payload = await readJson(req, 1024);
    } catch {
      json(res, 400, { error: 'A JSON body is required.' });
      return { handled: true };
    }
    const body = payload as { phase?: unknown; reason?: unknown; volume?: unknown };
    const phase = body?.phase;
    if (phase !== 'playing' && phase !== 'idle' && phase !== 'blocked') {
      json(res, 400, { error: 'phase must be playing, idle or blocked.' });
      return { handled: true };
    }
    const current = stage.state();
    if (phase === 'playing') {
      // A report of playing while the gate is closed is a contradiction: either
      // the client is stale or something is sounding that should not be. Refuse
      // the claim rather than believe a bed the operator has muted.
      const gate = playRefusal({
        stopped: current.stopped,
        muted: current.muted,
        mode: current.mode,
        musicAvailable: true,
      });
      if (gate) {
        json(res, 409, { error: `Refusing a 'playing' report while ${gate}.`, reason: gate });
        return { handled: true };
      }
    }
    const reason = typeof body?.reason === 'string' ? body.reason.slice(0, 200) : '';
    // Volume is optional and bounded; a malformed one is ignored rather than
    // silently stored as NaN, which would mute the bed on the next render.
    if (typeof body?.volume === 'number' && Number.isFinite(body.volume) && body.volume >= 0 && body.volume <= 1) {
      music?.apply({ kind: 'request-volume', volume: body.volume });
    }
    // Only a report we actually ACTED on spends the credential. Refusals above
    // (bad phase, a 'playing' claim against a closed gate) cost the client
    // nothing, so a buggy page cannot exhaust its own window with junk.
    if (witness && typeof witnessToken === 'string') witness.consume(witnessToken);
    if (phase === 'blocked') {
      const result = music?.apply({ kind: 'reported', problem: reason || 'the bed could not sound' });
      json(res, 200, { ok: true, music: result ? musicView(result.state) : null });
      return { handled: true };
    }
    const result = music?.apply({ kind: 'confirmed', playing: phase === 'playing' });
    json(res, 200, { ok: true, music: result ? musicView(result.state) : null });
    return { handled: true };
  }

  // --- state reads -----------------------------------------------------------
  if (path === '/api/stage/state') {
    if (req.method !== 'GET') {
      json(res, 405, { error: 'GET only.' });
      return { handled: true };
    }
    json(res, 200, audienceView(stage.state()));
    return { handled: true };
  }

  if (path === '/api/stage/notes') {
    if (req.method !== 'GET') {
      json(res, 405, { error: 'GET only.' });
      return { handled: true };
    }
    // Notes are director-only: same gate as the command surface.
    if (authorizeDirector({ token: settings.directorToken, loopback, authorization: req.headers.authorization }) !== 'director') {
      json(res, 401, { error: 'Director authentication required.' });
      return { handled: true };
    }
    const slideRaw = url.searchParams.get('slide');
    const slide = slideRaw === null ? stage.state().slide : Number(slideRaw);
    const found = stage.notes(slide);
    if (!found) {
      json(res, 404, { error: 'No such slide.' });
      return { handled: true };
    }
    json(res, 200, { slide, ...found });
    return { handled: true };
  }

  // --- the live stream -------------------------------------------------------
  if (path === '/api/stage/events') {
    if (req.method !== 'GET') {
      json(res, 405, { error: 'GET only.' });
      return { handled: true };
    }
    // Anyone may watch the audience stream. Only a director may ask for notes
    // on the stream, and the bus drops note events for everyone else anyway.
    const privileged =
      authorizeDirector({ token: settings.directorToken, loopback, authorization: req.headers.authorization }) === 'director';
    const roleParam = url.searchParams.get('role');
    const role = roleParam === 'stage' || roleParam === 'director' || roleParam === 'remote'
      ? roleParam
      : privileged
        ? 'director'
        : 'stage';
    bus.subscribe(res, { privileged, role });
    // Send the current state first so a late joiner renders immediately instead
    // of showing a blank stage until the next command.
    const now = stage.state();
    res.write(`event: state\ndata: ${JSON.stringify({ type: 'state', revision: now.revision, payload: audienceView(now) })}\n\n`);
    if (webStage && webStage.enabled() && webStage.active()) {
      res.write(`event: web-stage\ndata: ${JSON.stringify({ type: 'web-stage', payload: webStage.publicState() })}\n\n`);
    }
    // Then tell THIS subscriber which clips exist. The audience laptop needs the
    // map to play anything, and /api/stage/narration is director-only, so a LAN
    // peer cannot fetch it over HTTP -- it would get 401. Delivering it on the
    // stream keeps the map director-gated while still reaching the room, and
    // doing it per-subscriber means a laptop that joins late still learns it.
    if (narrationDir) {
      try {
        const info = await narrateInfo(narrationDir, (slide) => `/api/stage/narration/${slide}.audio`);
        res.write(
          `event: narration-available\ndata: ${JSON.stringify({
            type: 'narration-available',
            payload: { enabled: info.enabled, count: Object.keys(info.slides ?? {}).length, problem: info.problem, slides: info.slides ?? {} },
          })}\n\n`,
        );
      } catch {
        // A broken pack must not break the stage stream.
        res.write(
          `event: narration-available\ndata: ${JSON.stringify({
            type: 'narration-available',
            payload: { enabled: false, count: 0, problem: 'Narration could not be read.' },
          })}\n\n`,
        );
      }
      // Tell THIS subscriber whether a score exists. Unlike the clip map, this
      // is not a secret -- it is a single boolean and the operator decides
      // whether to start it. Announcing it here means a laptop that joins late
      // still learns the score exists without polling.
      try {
        const m = await musicInfo(narrationDir);
        res.write(
          `event: music-available\ndata: ${JSON.stringify({
            type: 'music-available',
            payload: m,
          })}\n\n`,
        );
      } catch {
        // As above: an unreadable score must not break the stage stream.
        res.write(
          `event: music-available\ndata: ${JSON.stringify({
            type: 'music-available',
            payload: { available: false, problem: 'Music could not be read.' },
          })}\n\n`,
        );
      }
    }
    // The active production's public audio plan, if any, plus current show
    // audio safety/ownership state. This is sent per subscriber so a late Stage
    // or Director tab gets the same transport-independent plan.
    if (runtime) {
      const plan = buildAudioPlan(runtime.active());
      if (plan) {
        res.write(`event: audio-plan\ndata: ${JSON.stringify({ type: 'audio-plan', payload: plan })}\n\n`);
      }
    }
    if (soundstage) {
      const state = soundstage.state();
      if (state.emergencyMuted) {
        res.write(`event: audio-command\ndata: ${JSON.stringify({ type: 'audio-command', payload: { action: 'emergency-mute', revision: state.revision } })}\n\n`);
      }
      if (state.playbackOwner) {
        res.write(`event: audio-owner\ndata: ${JSON.stringify({ type: 'audio-owner', payload: { owner: state.playbackOwner, ...(state.playbackRole ? { role: state.playbackRole } : {}), revision: state.revision } })}\n\n`);
      }
    }
    return { handled: true };
  }

  // --- scripted narration ----------------------------------------------------
  //
  // Deliberately separate from GPT-Live conversation and from autonomous
  // control: this serves pre-rendered clips for a slide index, and nothing it
  // returns can move the deck.
  if (path === '/api/stage/narration') {
    if (req.method !== 'GET') {
      json(res, 405, { error: 'GET only.' });
      return { handled: true };
    }
    // Director-only: the manifest describes what is available, and the director
    // is who decides whether narration runs. The clips themselves are not gated
    // (the audience laptop must fetch them) but the map of them is.
    const who = authorizeDirector({ token: settings.directorToken, loopback, authorization: req.headers.authorization });
    if (settings.directorToken && who !== 'director') {
      json(res, 401, { error: 'Director authentication required.' });
      return { handled: true };
    }
    if (!narrationDir) {
      json(res, 200, { enabled: false, slides: {}, problem: 'Narration is not configured on this server.' });
      return { handled: true };
    }
    const info = await narrateInfo(narrationDir, (slide) => `/api/stage/narration/${slide}.audio`);
    json(res, 200, info);
    return { handled: true };
  }

  if (path.startsWith('/api/stage/narration/')) {
    if (req.method !== 'GET') {
      json(res, 405, { error: 'GET only.' });
      return { handled: true };
    }
    const name = path.slice('/api/stage/narration/'.length);
    // Accept "<index>.audio" and map it through the manifest. The client never
    // supplies a filename, so there is no traversal surface from this URL at
    // all: the index selects an entry, and the entry was already validated.
    const match = /^(\d+)\.audio$/.exec(name);
    if (!match || !narrationDir) {
      json(res, 404, { error: 'No such narration clip.' });
      return { handled: true };
    }
    const loaded = await loadNarration(narrationDir);
    if (!loaded.ok) {
      json(res, 404, { error: 'No such narration clip.' });
      return { handled: true };
    }
    const track = loaded.manifest.slides[match[1] ?? ''];
    if (!track) {
      json(res, 404, { error: 'No narration for that slide.' });
      return { handled: true };
    }
    const safe = resolveTrack(loaded.dir, track.file);
    if (!safe.ok) {
      // Listed but not servable: report, never widen the path.
      json(res, 404, { error: 'That narration clip is not available.' });
      return { handled: true };
    }
    let audio: Buffer;
    try {
      audio = await readFile(safe.path);
    } catch {
      json(res, 404, { error: 'That narration clip is missing from disk.' });
      return { handled: true };
    }
    const ext = servedName(safe.path).toLowerCase();
    const type = ext.endsWith('.wav') ? 'audio/wav'
      : ext.endsWith('.mp3') ? 'audio/mpeg'
      : ext.endsWith('.m4a') ? 'audio/mp4'
      : ext.endsWith('.ogg') ? 'audio/ogg'
      : 'audio/opus';
    res.writeHead(200, {
      'content-type': type,
      'content-length': audio.length,
      // Clips are local files on the operator's own machine; no-store keeps a
      // re-rendered clip from being served stale after a repack.
      'cache-control': 'no-store',
    });
    res.end(audio);
    return { handled: true };
  }


  // --- Soundstage production audio plan and control: director only ----------
  if (path === '/api/stage/audio/plan') {
    if (req.method !== 'GET') {
      json(res, 405, { error: 'GET only.' });
      return { handled: true };
    }
    if (authorizeDirector({ token: settings.directorToken, loopback, authorization: req.headers.authorization }) !== 'director') {
      json(res, 401, { error: 'Director authentication required.' });
      return { handled: true };
    }
    const active = runtime?.active() ?? null;
    const plan = buildAudioPlan(active);
    json(res, 200, {
      active: Boolean(plan),
      productionId: active?.id ?? null,
      productionRevision: active?.revision ?? null,
      title: active?.title ?? null,
      plan,
      audio: active?.audio ?? null,
      soundstage: soundstage ? soundstage.snapshot() : null,
    });
    return { handled: true };
  }

  if (path === '/api/stage/audio/control') {
    if (req.method !== 'POST') {
      json(res, 405, { error: 'POST only.' });
      return { handled: true };
    }
    if (authorizeDirector({ token: settings.directorToken, loopback, authorization: req.headers.authorization }) !== 'director') {
      json(res, 401, { error: 'Director authentication required.' });
      return { handled: true };
    }
    if (!soundstage) {
      json(res, 503, { error: 'Soundstage control is not wired on this server.' });
      return { handled: true };
    }
    let payload: unknown;
    try {
      payload = await readJson(req, 1024);
    } catch {
      json(res, 400, { error: 'A JSON body is required.' });
      return { handled: true };
    }
    const body = payload as { action?: unknown; cueId?: unknown; reason?: unknown };
    const action = body?.action;
    let outcome;
    if (action === 'emergency-mute') outcome = soundstage.apply({ kind: 'emergency-mute' });
    else if (action === 'clear-emergency-mute') outcome = soundstage.apply({ kind: 'clear-emergency-mute' });
    else if (action === 'stop-all') outcome = soundstage.apply({ kind: 'stop-all', ...(typeof body.reason === 'string' ? { reason: body.reason } : {}) });
    else if (action === 'cue') {
      if (typeof body.cueId !== 'string' || !body.cueId) {
        json(res, 400, { error: 'cue requires a cueId.' });
        return { handled: true };
      }
      const activePlan = buildAudioPlan(runtime?.active() ?? null);
      if (!activePlan || !activePlan.cues.some((cue) => cue.id === body.cueId)) {
        json(res, 404, { error: 'No such audio cue in the active production.' });
        return { handled: true };
      }
      outcome = soundstage.apply({ kind: 'trigger-cue', cueId: body.cueId });
    } else {
      json(res, 400, { error: 'action must be emergency-mute, clear-emergency-mute, cue or stop-all.' });
      return { handled: true };
    }
    json(res, outcome.refused ? 409 : 200, {
      ok: !outcome.refused,
      ...(outcome.refused ? { error: outcome.refused } : {}),
      changed: outcome.changed,
      state: outcome.state,
    });
    return { handled: true };
  }

  // --- show-audio playback ownership: admitted audience stage only ----------
  if (path === '/api/stage/audio/owner') {
    if (req.method !== 'POST') {
      json(res, 405, { error: 'POST only.' });
      return { handled: true };
    }
    if (!soundstage) {
      json(res, 503, { error: 'Soundstage control is not wired on this server.' });
      return { handled: true };
    }
    if (witness) {
      if (admission && !audienceAdmitted()) {
        json(res, 403, { error: 'This browser is not admitted to the audience seat.' });
        return { handled: true };
      }
      const presentedToken = req.headers['x-stage-witness'];
      const presented = Array.isArray(presentedToken) ? presentedToken[0] : presentedToken;
      if (!witness.check(presented).ok) {
        json(res, 401, { error: 'A valid witness credential is required to claim show audio.' });
        return { handled: true };
      }
    }
    let payload: unknown;
    try {
      payload = await readJson(req, 512);
    } catch {
      json(res, 400, { error: 'A JSON body is required.' });
      return { handled: true };
    }
    const body = payload as { clientId?: unknown; role?: unknown; release?: unknown };
    if (typeof body?.clientId !== 'string' || !/^[a-zA-Z0-9._:-]{4,80}$/.test(body.clientId)) {
      json(res, 400, { error: 'clientId is required.' });
      return { handled: true };
    }
    if (body.release === true) {
      const outcome = soundstage.apply({ kind: 'release-owner', clientId: body.clientId });
      json(res, 200, { ok: true, changed: outcome.changed, state: outcome.state, owns: false });
      return { handled: true };
    }
    if (body.role !== undefined && body.role !== 'stage') {
      json(res, 403, { error: 'Only the audience Stage window may own show audio playback.' });
      return { handled: true };
    }
    const outcome = soundstage.apply({ kind: 'claim-owner', role: 'stage', clientId: body.clientId });
    if (outcome.refused) {
      json(res, 409, { ok: false, error: outcome.refused, state: outcome.state });
      return { handled: true };
    }
    json(res, 200, {
      ok: true,
      changed: outcome.changed,
      owns: soundstage.isOwner(body.clientId),
      state: outcome.state,
    });
    return { handled: true };
  }

  // --- active production audio asset: selected by safe asset id --------------
  if (path.startsWith('/api/stage/production/audio/')) {
    if (req.method !== 'GET') {
      json(res, 405, { error: 'GET only.' });
      return { handled: true };
    }
    let assetId: string;
    try {
      assetId = decodeURIComponent(path.slice('/api/stage/production/audio/'.length));
    } catch {
      json(res, 400, { error: 'Malformed audio asset id.' });
      return { handled: true };
    }
    const production = runtime?.active() ?? null;
    const asset = findAudioAsset(production, assetId);
    const rootDir = runtime?.activeDir() ?? null;
    if (!production || !asset || !rootDir) {
      json(res, 404, { error: 'No such audio asset in the active production.' });
      return { handled: true };
    }
    const safePath = resolveProductionAsset(rootDir, asset.file);
    if (!safePath) {
      json(res, 404, { error: 'That audio asset is not available.' });
      return { handled: true };
    }
    let body: Buffer;
    try {
      body = await readFile(safePath);
    } catch {
      json(res, 404, { error: 'That audio asset is missing from disk.' });
      return { handled: true };
    }
    res.writeHead(200, {
      'content-type': audioAssetContentType(asset.file),
      'content-length': body.length,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'accept-ranges': 'none',
    });
    res.end(body);
    return { handled: true };
  }

  // --- ambient score ---------------------------------------------------------
  if (path === '/api/stage/music') {
    if (req.method !== 'GET') {
      json(res, 405, { error: 'GET only.' });
      return { handled: true };
    }
    const who = authorizeDirector({ token: settings.directorToken, loopback, authorization: req.headers.authorization });
    if (settings.directorToken && who !== 'director') {
      json(res, 401, { error: 'Director authentication required.' });
      return { handled: true };
    }
    if (!narrationDir) {
      json(res, 200, { available: false, problem: 'Music is not configured on this server.' });
      return { handled: true };
    }
    const info = await musicInfo(narrationDir);
    json(res, 200, info);
    return { handled: true };
  }

  if (path === '/api/stage/music/bed.audio') {
    if (req.method !== 'GET') {
      json(res, 405, { error: 'GET only.' });
      return { handled: true };
    }
    // The client never supplies a filename: the URL selects the single bed from
    // the manifest, so there is no traversal surface here at all.
    if (!narrationDir) {
      json(res, 404, { error: 'No music configured.' });
      return { handled: true };
    }
    const loaded = await loadMusic(narrationDir);
    if (!loaded.ok || !loaded.manifest.file) {
      json(res, 404, { error: 'No music bed available.' });
      return { handled: true };
    }
    const safe = resolveMusic(loaded.dir, loaded.manifest.file);
    if (!safe.ok) {
      json(res, 404, { error: 'That music bed is not available.' });
      return { handled: true };
    }
    let audio: Buffer;
    try {
      audio = await readFile(safe.path);
    } catch {
      json(res, 404, { error: 'That music bed is missing from disk.' });
      return { handled: true };
    }
    res.writeHead(200, {
      'content-type': musicContentType(safe.path),
      'content-length': audio.length,
      // Local file on the operator's own machine; no-store so a replaced score
      // is not served stale after a repack.
      'cache-control': 'no-store',
    });
    res.end(audio);
    return { handled: true };
  }

  // --- the views ------------------------------------------------------------
  if (req.method === 'GET' && (AUDIENCE.includes(path) || DIRECTORS.includes(path) || STUDIOS.includes(path))) {
    const isDirector = DIRECTORS.includes(path);
    const isStudio = STUDIOS.includes(path);
    const file = isDirector ? 'director.html' : isStudio ? 'studio.html' : 'stage.html';
    let html = await readFile(resolve(root, 'client', file), 'utf8');
    // Operator chrome goes on director-facing pages only. The audience page is
    // returned byte-identical to what is on disk, by design.
    if (isDirector || isStudio) html = decorateOperatorHtml(html, readAppVersion());
    // The audience page is handed a short-lived witness credential so it can
    // report what it HEARS. Placed in a meta tag rather than a cookie: a cookie
    // would ride along on every request to the host, and this credential should
    // reach exactly one endpoint. The director page does not need one -- it
    // already holds the token and can read state as a director.
    if (!isDirector && witness) {
      // The page is served to anyone who can reach the host -- it is a screen in
      // a room, and the shell has to load before anyone can decide whether the
      // browser belongs there. What is NOT served without admission is authority:
      // no witness is minted, and the page is told so directly so it can display
      // "not admitted" instead of silently failing to report.
      const permitted = isDirector || audienceAdmitted();
      if (permitted) {
        const grant = witness.issue();
        html = html.replace(
          '</head>',
          `  <meta name="stage-witness" content="${grant.token}" data-expires="${grant.expiresAt}">\n</head>`,
        );
      } else {
        html = html.replace(
          '</head>',
          `  <meta name="stage-witness-denied" content="not_admitted">\n</head>`,
        );
      }
    }
    const htmlHeaders: Record<string, string> = {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    };
    if (!isDirector) {
      // Slice 4 (#48): block iframe self-navigation & outbound navigation requests
      // (location.href/assign/replace, <a href>, <meta refresh>) from any sandboxed
      // srcdoc iframe before a network packet can leave the browser. CSP3 frame-src
      // 'none' still permits srcdoc while denying all URL navigations.
      htmlHeaders['content-security-policy'] = "frame-src 'none'; object-src 'none';";
    }
    res.writeHead(200, htmlHeaders);
    res.end(html);
    return { handled: true };
  }
  if (req.method === 'GET' && path === '/stage.js') {
    const js = await readFile(resolve(root, 'client/stage.js'), 'utf8');
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
    res.end(js);
    return { handled: true };
  }
  // The narration rule set, imported by stage.js as a module. Served by exact
  // name only -- no directory walk, no user-supplied path segment.
  if (req.method === 'GET' && path === '/narration-rules.js') {
    const js = await readFile(resolve(root, 'client/narration-rules.js'), 'utf8');
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
    res.end(js);
    return { handled: true };
  }
  if (req.method === 'GET' && (
    path === '/live-speech-player.js'
    || path === '/audio-engine.js'
    || path === '/audio-fixtures.js'
    || path === '/audio-diagnostics.js'
    || path === '/audio-mixer.js'
    || path === '/audio-simulator.js'
    || path === '/voice-lab.js'
    || path === '/soundstage.js'
    || path === '/microphone-capture.js'
    || path === '/pcm-ring-player.worklet.js'
    || path === '/pcm-capture.worklet.js'
  )) {
    const js = await readFile(resolve(root, 'client', path.slice(1)), 'utf8');
    res.writeHead(200, {
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    res.end(js);
    return { handled: true };
  }

  if (req.method === 'GET' && path === '/visual.js') {
    const js = await readFile(resolve(root, 'client/visual.js'), 'utf8');
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
    res.end(js);
    return { handled: true };
  }
  if (req.method === 'GET' && (path === '/hive.css' || path === '/hive.js')) {
    const isCss = path === '/hive.css';
    const body = await readFile(resolve(root, 'client', isCss ? 'hive.css' : 'hive.js'), 'utf8');
    res.writeHead(200, {
      'content-type': isCss ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    res.end(body);
    return { handled: true };
  }
  if (req.method === 'GET' && HIVE_FONT_FILES.has(path)) {
    const font = await readFile(resolve(root, 'client', path.slice(1)));
    res.writeHead(200, {
      'content-type': 'font/woff2',
      'cache-control': 'public, max-age=3600',
      'x-content-type-options': 'nosniff',
    });
    res.end(font);
    return { handled: true };
  }
  if (req.method === 'GET' && path === '/live-sketch.js') {
    const js = await readFile(resolve(root, 'client/live-sketch.js'), 'utf8');
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
    res.end(js);
    return { handled: true };
  }
  if (req.method === 'GET' && path === '/web-stage.js') {
    const js = await readFile(resolve(root, 'client/web-stage.js'), 'utf8');
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
    res.end(js);
    return { handled: true };
  }
  if (req.method === 'GET' && path === '/web-stage-registry.js') {
    const js = await readFile(resolve(root, 'client/web-stage-registry.js'), 'utf8');
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
    res.end(js);
    return { handled: true };
  }
  if (req.method === 'GET' && path === '/web-stage-sandbox.js') {
    const js = await readFile(resolve(root, 'client/web-stage-sandbox.js'), 'utf8');
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
    res.end(js);
    return { handled: true };
  }
  if (req.method === 'GET' && path === '/web-stage-3d.js') {
    const js = await readFile(resolve(root, 'client/web-stage-3d.js'), 'utf8');
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
    res.end(js);
    return { handled: true };
  }
  if (req.method === 'GET' && path === '/living-worlds.css') {
    const css = await readFile(resolve(root, 'client/living-worlds.css'), 'utf8');
    res.writeHead(200, {
      'content-type': 'text/css; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    res.end(css);
    return { handled: true };
  }
  // Both Director and Web Stage import these trusted local ES modules
  // during startup. Keep the routes explicit; do not serve arbitrary files.
  if (req.method === 'GET' && (path === '/living-lab.js' || path === '/living-worlds-renderers.js')) {
    const js = await readFile(resolve(root, 'client', path.slice(1)), 'utf8');
    res.writeHead(200, {
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    res.end(js);
    return { handled: true };
  }
  if (req.method === 'GET' && path === '/living-scenes.js') {
    const js = await readFile(resolve(root, 'client/living-scenes.js'), 'utf8');
    res.writeHead(200, {
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    res.end(js);
    return { handled: true };
  }
  if (req.method === 'GET' && path === '/vendor/three/three.module.min.js') {
    const js = await readFile(resolve(root, 'node_modules/three/build/three.module.min.js'), 'utf8');
    res.writeHead(200, {
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'public, max-age=3600',
      'x-content-type-options': 'nosniff',
    });
    res.end(js);
    return { handled: true };
  }
  if (req.method === 'GET' && path === '/vendor/three/three.core.min.js') {
    const js = await readFile(resolve(root, 'node_modules/three/build/three.core.min.js'), 'utf8');
    res.writeHead(200, {
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'public, max-age=3600',
      'x-content-type-options': 'nosniff',
    });
    res.end(js);
    return { handled: true };
  }
  if (req.method === 'GET' && (path === '/studio.js' || path === '/studio-core.js' || path === '/studio.css')) {
    const body = await readFile(resolve(root, 'client', path.slice(1)), 'utf8');
    res.writeHead(200, {
      'content-type': path.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    res.end(body);
    return { handled: true };
  }
  if (req.method === 'GET' && path === '/director.js') {
    const js = await readFile(resolve(root, 'client/director.js'), 'utf8');
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
    res.end(js);
    return { handled: true };
  }

  return { handled: false };
}

export { loadDeck as _loadDeck };

/**
 * Describe the score for the director console and the audience stream.
 *
 * `available` is decided by checking that the named file is actually on disk,
 * not merely that a manifest mentions it. A manifest pointing at a missing bed
 * must report unavailable rather than offering controls that will fail on press.
 */
export async function musicInfo(dir: string): Promise<{
  available: boolean; url?: string; volume?: number; label?: string; problem?: string;
}> {
  const loaded = await loadMusic(dir);
  if (!loaded.ok) {
    return { available: false, problem: loaded.detail };
  }
  const file = loaded.manifest.file;
  if (!file) return { available: false, problem: 'music.json does not name a file.' };
  const safe = resolveMusic(loaded.dir, file);
  if (!safe.ok) return { available: false, problem: `The music bed is not servable: ${safe.reason}.` };
  if (!(await musicExists(safe.path))) return { available: false, problem: 'The music bed file is missing.' };
  return {
    available: true,
    url: '/api/stage/music/bed.audio',
    volume: loaded.manifest.volume ?? 0.3,
    label: loaded.manifest.label,
  };
}
