// StageMind Phase 2 -- production packages (issue #5, slice S2).
//
// A production is a user-owned, versioned bundle of a show: a manifest, scene
// decks, cue definitions, a remote layout, an AI briefing, director-only notes,
// and scoped media/reference assets. This module is ONLY the loader and the
// preflight validator: two pure, idiomatic functions that turn untrusted files
// into either a typed Production or a precise, named finding about why not.
//
// Deliberate boundaries (Kepler's S2 contract, read at d5ab7f6):
//   - NO route here. The HTTP layer (S3) will call this; it does not exist yet.
//   - NO network, NO clock, NO filesystem writes. Reading is the caller's job
//     through a resolver we are handed, so every security claim is testable
//     offline and deterministically.
//   - Productions live OUTSIDE the checkout (default ~/.stagemind/productions/),
//     so an updater can never delete a user's data. This module does not choose
//     that directory; it only enforces that anything it resolves stays inside
//     the one directory it is given.
//   - Every `cue.action` and remote button action must resolve to a reducer
//     verb here, so an unknown action is a validation finding -- never a dead
//     button on a paired phone.

import { resolve, sep, relative, isAbsolute, extname } from 'node:path';
import { validateVisual, type VisualDocument } from './visual.ts';
import { validateWebStageDocument, type WebStageDocument } from './web-stage.ts';
import { parseStudioConfig, validateStudioAi, type StudioConfig } from './studio-schema.ts';
import { validateNodeGraph, validateNodeGraphCompilation, type NodeGraphV1 } from './node-composer.ts';

// The reducer verbs a production may legally invoke. Kept in one place so the
// allowlist cannot drift from server/stage.ts's Command union. "private" and
// welcome/present/continue and the operator modes are first-class verbs or
// mode values (issue #7). eli/demo/pause are modes, not standalone verbs; a
// production that names them as a verb is refused here, not silently dead on
// the remote.
export const REDUCER_VERBS = [
  'welcome',
  'present',
  'continue',
  'next',
  'previous',
  'goto',
  'mode',
  'mute',
  'toggle-mute',
  'private',
  'emergency-stop',
  'clear-emergency',
] as const;

export type ReducerVerb = (typeof REDUCER_VERBS)[number];

/** Fade curves shared by crossfades, scene music and timed cues. */
export type FadeCurve = 'linear' | 'equal-power' | 'exponential';

export type AudioAssetKind = 'music' | 'sfx' | 'narration';

/** A production-contained audio file. `file` is manifest-relative. */
export interface AudioAsset {
  id: string;
  file: string;
  label?: string;
  kind: AudioAssetKind;
  loop?: boolean;
  volume?: number;
  fadeInMs?: number;
  fadeOutMs?: number;
  crossfadeMs?: number;
  fadeCurve?: FadeCurve;
  license?: string;
  description?: string;
}

export interface AudioDuckingSettings {
  enabled: boolean;
  depth: number;
  thresholdDb: number;
  attackMs: number;
  holdMs: number;
  releaseMs: number;
}

export interface AudioTransitionSettings {
  durationMs: number;
  crossfadeMs: number;
  curve: FadeCurve;
}

export interface AudioMixerChannelSettings {
  gain: number;
  muted: boolean;
  solo: boolean;
}

export interface AudioMixerSettings {
  name?: string;
  master: { gain: number; muted: boolean };
  channels: {
    voice: AudioMixerChannelSettings;
    narration: AudioMixerChannelSettings;
    music: AudioMixerChannelSettings;
    sfx: AudioMixerChannelSettings;
  };
  ducking: AudioDuckingSettings;
  transitions: AudioTransitionSettings;
}

export interface AudioMixerPreset extends AudioMixerSettings {
  name: string;
}

/** Per-scene audio assignment. References use audio asset ids, never paths. */
export interface SceneAudioAssignment {
  music?: string;
  loop?: boolean;
  persistent?: boolean;
  intermission?: boolean;
  volume?: number;
  fadeInMs?: number;
  fadeOutMs?: number;
  crossfadeMs?: number;
  fadeCurve?: FadeCurve;
  sfx?: string[];
}

export type AudioCueTrigger = 'scene-enter' | 'scene-exit' | 'visual' | 'manual';
export type AudioCueActionName = 'play' | 'stop' | 'crossfade' | 'duck';

/** A timed or manually triggered audio cue from the cartridge. */
export interface AudioCue {
  id: string;
  name?: string;
  asset: string;
  channel: 'music' | 'sfx' | 'narration';
  sceneId?: string;
  offsetMs: number;
  trigger: AudioCueTrigger;
  action: AudioCueActionName;
  loop?: boolean;
  volume?: number;
  fadeMs?: number;
  fadeCurve?: FadeCurve;
  syncTo?: string;
}

export interface ProductionAudio {
  assets: AudioAsset[];
  mixer?: AudioMixerSettings;
  presets: AudioMixerPreset[];
  scenes: Record<string, SceneAudioAssignment>;
  cues: AudioCue[];
  transitions?: AudioTransitionSettings;
}

/** A scene is a slide plus a stable slug. The slug never renumbers. */
export interface Scene extends SlideLike {
  /** Stable identifier. Never an array index; never renumbered on reorder. */
  id: string;
  /** Optional visual document shown with this scene. */
  visual?: string;
  /** Rehearsal-visible narration script/audio metadata. Audio is a local asset. */
  narration?: {
    script?: string;
    audio?: string;
    audioState?: 'current' | 'stale' | 'missing';
  };
  /** Optional inline audio assignment (equivalent to audio.scenes[sceneId]). */
  audio?: SceneAudioAssignment;
}

// A scene carries the same fields as a deck slide (title/body/notes). Re-using
// the shape rather than importing server/stage.ts keeps this module free of the
// deck's runtime behaviour, but the types must stay compatible. We define the
// minimal slide shape locally and assert compatibility in tests.
export interface SlideLike {
  title: string;
  body: string;
  notes?: string;
}

/** A declared cue: a name plus an action that must resolve to a reducer verb. */
export interface Cue {
  name: string;
  action: CueAction;
}

export type CueAction =
  | { verb: 'goto'; sceneId: string }
  | { verb: 'mode'; mode: string }
  | { verb: 'next' }
  | { verb: 'previous' }
  | { verb: 'mute'; muted: boolean }
  | { verb: 'toggle-mute' }
  | { verb: 'private' }
  | { verb: 'canvas-set'; documentId: string }
  | { verb: 'canvas-reveal' }
  | { verb: 'canvas-clear' };

/** A button in the production's remote layout. Action must resolve to a verb. */
export interface RemoteButton {
  label: string;
  action: CueAction | { verb: ReducerVerb };
  order: number;
  group?: string;
}

export interface RemoteLayout {
  buttons: RemoteButton[];
}

export interface ProductionManifest {
  /** Stable production id. Filename-safe, never a path. */
  id: string;
  /** Monotonic production revision. Bumped on any edit. */
  revision: number;
  /** Human label shown on the director console. */
  title: string;
}

export interface Production {
  id: string;
  revision: number;
  title: string;
  /** Scenes, in show order. `id` is the stable address; index is incidental. */
  scenes: Scene[];
  cues: Cue[];
  remoteLayout: RemoteLayout;
  /** Inline, validated visual documents. Public canvas content only. */
  visuals: VisualDocument[];
  /** AI briefing (Markdown). Director-facing; never reaches the audience. */
  briefing: string;
  /** Director-only notes. Never in the audience or remote payload. */
  directorNotes: string;
  /** Manifest-relative asset filenames referenced by scenes or media. */
  media: string[];
  /** Manifest-relative reference files (scoped research). */
  references: string[];
  /** Optional opt-in Live Web Stage declarative pages (v1, Slice 1 / #45). */
  webStage?: WebStageDocument;
  /** Optional audio assets, mixer presets, scene assignments and timed cues. */
  audio?: ProductionAudio;
  /** Optional Cartridge Studio authoring settings (v0.13.0 / Mission 026). */
  studio?: StudioConfig;
  /** Optional Node Composer graph authoring source (Mission 029 / issue #78). */
  nodeGraph?: NodeGraphV1;
}

/** A single named validation finding. Each distinct failure has its own code. */
export interface Finding {
  /** Stable machine-readable code. Tests assert on these exact values. */
  code:
    | 'manifest.missing'
    | 'manifest.malformed'
    | 'manifest.invalid_id'
    | 'manifest.invalid_revision'
    | 'scene.missing_id'
    | 'scene.duplicate_id'
    | 'scene.invalid_title'
    | 'cue.unknown_verb'
    | 'cue.unknown_scene'
    | 'cue.invalid'
    | 'button.unknown_action'
    | 'button.invalid'
    | 'visual.invalid'
    | 'visual.duplicate_id'
    | 'visual.reserved_id'
    | 'scene.unknown_visual'
    | 'cue.unknown_visual'
    | 'asset.missing'
    | 'asset.escape'
    | 'reference.escape'
    | 'webstage.invalid'
    | 'audio.invalid'
    | 'studio.invalid'
    | 'graph.invalid';
  /** Human-readable explanation; safe to show an operator, never a stack trace. */
  message: string;
}

export interface PreflightResult {
  ok: boolean;
  /** Present for every finding, whether ok or not. Empty when ok. */
  findings: Finding[];
  /** The typed production, present only when `ok` is true. */
  production?: Production;
  /** The production id this was validated against, for logging. */
  id?: string;
}

/** A filesystem resolver handed to preflight so it never touches the disk. */
export interface AssetResolver {
  /**
   * Return whether a manifest-relative filename names a readable regular file
   * inside the production directory. Implementations may be async (real fs) or
   * sync (a fake map in tests). Returning false means "missing"; throwing is
   * treated as missing too, so a hostile or broken resolver cannot crash the
   * preflight into believing an asset exists.
   */
  exists: (relativePath: string) => boolean | Promise<boolean>;
}

/**
 * Parsed, but not yet validated, production payload -- the shape a manifest
 * file must have on disk. Kept behind this parse boundary so validation is
 * always run on untrusted input, never on a value the caller "trusts".
 */
interface RawProduction {
  id?: unknown;
  revision?: unknown;
  title?: unknown;
  scenes?: unknown;
  cues?: unknown;
  remoteLayout?: unknown;
  visuals?: unknown;
  briefing?: unknown;
  directorNotes?: unknown;
  media?: unknown;
  references?: unknown;
  webStage?: unknown;
  audio?: unknown;
  studio?: unknown;
  nodeGraph?: unknown;
}

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Is a filename safe (relative, no traversal) and confined to the production dir? */
function isSafeRelativePath(file: string): boolean {
  if (typeof file !== 'string' || file.length === 0) return false;
  if (file.includes('\0')) return false;
  // Backslash is a separator on Windows and a legal name character on POSIX:
  // refuse it outright so the rule is identical on every serving host.
  if (file.includes('\\')) return false;
  if (file.startsWith('/') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(file)) return false;
  // Any '..' segment climbs; a manifest must never name a path above its own
  // directory. Testing segments directly (not resolve(), which silently moves
  // /a/../../b up to /../b) makes the refusal independent of the CWD.
  const parts = file.split('/');
  if (parts.some((p) => p === '..')) return false;
  return true;
}


const AUDIO_EXTENSIONS = new Set(['.wav', '.mp3', '.m4a', '.ogg', '.opus', '.aac', '.flac']);
const AUDIO_ASSET_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const FADE_CURVES = ['linear', 'equal-power', 'exponential'] as const;
const AUDIO_CHANNELS = ['voice', 'narration', 'music', 'sfx'] as const;

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function normalizeFadeCurve(value: unknown, fallback: FadeCurve = 'equal-power'): FadeCurve {
  return typeof value === 'string' && (FADE_CURVES as readonly string[]).includes(value) ? (value as FadeCurve) : fallback;
}

function parseDucking(value: unknown): AudioDuckingSettings {
  const raw = isPlainObject(value) ? value : {};
  return {
    enabled: raw.enabled === undefined ? true : raw.enabled !== false,
    depth: clampNumber(raw.depth, 0.25, 0, 1),
    thresholdDb: clampNumber(raw.thresholdDb, -35, -90, 0),
    attackMs: clampNumber(raw.attackMs, 80, 0, 5000),
    holdMs: clampNumber(raw.holdMs, 250, 0, 5000),
    releaseMs: clampNumber(raw.releaseMs, 650, 0, 10000),
  };
}

function parseTransitions(value: unknown): AudioTransitionSettings {
  const raw = isPlainObject(value) ? value : {};
  const durationMs = clampNumber(raw.durationMs, 1200, 0, 30000);
  return {
    durationMs,
    crossfadeMs: clampNumber(raw.crossfadeMs, Math.max(1200, durationMs), 0, 30000),
    curve: normalizeFadeCurve(raw.curve),
  };
}

function parseMixerSettings(value: unknown): AudioMixerSettings | undefined {
  if (!isPlainObject(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const rawMaster = isPlainObject(raw.master) ? raw.master : {};
  const rawChannels = isPlainObject(raw.channels) ? raw.channels : {};
  const channels = {} as AudioMixerSettings['channels'];
  for (const channel of AUDIO_CHANNELS) {
    const entry = isPlainObject((rawChannels as Record<string, unknown>)[channel])
      ? ((rawChannels as Record<string, unknown>)[channel] as Record<string, unknown>)
      : {};
    channels[channel] = {
      gain: clampNumber(entry.gain, 1, 0, 1),
      muted: entry.muted === true,
      solo: entry.solo === true,
    };
  }
  const mixer: AudioMixerSettings = {
    master: {
      gain: clampNumber(rawMaster.gain, 1, 0, 1),
      muted: rawMaster.muted === true,
    },
    channels,
    ducking: parseDucking(raw.ducking),
    transitions: parseTransitions(raw.transitions ?? raw.transition),
  };
  if (typeof raw.name === 'string' && raw.name.trim()) mixer.name = raw.name.trim().slice(0, 80);
  return mixer;
}

function parseSceneAudioAssignment(value: unknown): SceneAudioAssignment | null {
  if (!isPlainObject(value)) return null;
  const raw = value as Record<string, unknown>;
  const assignment: SceneAudioAssignment = {};
  const music = typeof raw.music === 'string' ? raw.music : typeof raw.atmosphere === 'string' ? raw.atmosphere : undefined;
  if (music !== undefined) {
    if (!music) return null;
    assignment.music = music;
  }
  if (raw.loop === true || raw.loop === false) assignment.loop = raw.loop;
  if (raw.persistent === true || raw.persistent === false) assignment.persistent = raw.persistent;
  if (raw.intermission === true || raw.intermission === false) assignment.intermission = raw.intermission;
  if (typeof raw.volume === 'number' && Number.isFinite(raw.volume)) assignment.volume = Math.min(1, Math.max(0, raw.volume));
  for (const field of ['fadeInMs', 'fadeOutMs', 'crossfadeMs'] as const) {
    if (typeof raw[field] === 'number' && Number.isFinite(raw[field])) {
      assignment[field] = Math.min(30000, Math.max(0, raw[field] as number));
    }
  }
  if (raw.fadeCurve !== undefined) assignment.fadeCurve = normalizeFadeCurve(raw.fadeCurve);
  if (Array.isArray(raw.sfx)) {
    const sfx = raw.sfx.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0);
    if (sfx.length > 0) assignment.sfx = sfx;
  }
  return assignment;
}

function parseAudioAsset(value: unknown): AudioAsset | null {
  if (!isPlainObject(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== 'string' || !AUDIO_ASSET_ID_PATTERN.test(raw.id)) return null;
  if (typeof raw.file !== 'string' || raw.file.length === 0) return null;
  const asset: AudioAsset = {
    id: raw.id,
    file: raw.file,
    kind: raw.kind === 'sfx' || raw.kind === 'narration' || raw.kind === 'music' ? raw.kind : 'music',
  };
  if (typeof raw.label === 'string' && raw.label.trim()) asset.label = raw.label.trim().slice(0, 80);
  if (raw.loop === true || raw.loop === false) asset.loop = raw.loop;
  if (typeof raw.volume === 'number' && Number.isFinite(raw.volume)) asset.volume = Math.min(1, Math.max(0, raw.volume));
  for (const field of ['fadeInMs', 'fadeOutMs', 'crossfadeMs'] as const) {
    if (typeof raw[field] === 'number' && Number.isFinite(raw[field])) {
      asset[field] = Math.min(30000, Math.max(0, raw[field] as number));
    }
  }
  if (raw.fadeCurve !== undefined) asset.fadeCurve = normalizeFadeCurve(raw.fadeCurve);
  if (typeof raw.license === 'string' && raw.license.trim()) asset.license = raw.license.trim().slice(0, 160);
  if (typeof raw.description === 'string' && raw.description.trim()) asset.description = raw.description.trim().slice(0, 240);
  return asset;
}

function parseAudioCue(value: unknown): AudioCue | null {
  if (!isPlainObject(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== 'string' || !AUDIO_ASSET_ID_PATTERN.test(raw.id)) return null;
  if (typeof raw.asset !== 'string' || raw.asset.length === 0) return null;
  const cue: AudioCue = {
    id: raw.id,
    asset: raw.asset,
    channel: raw.channel === 'music' || raw.channel === 'narration' || raw.channel === 'sfx' ? raw.channel : 'sfx',
    offsetMs: clampNumber(raw.offsetMs, 0, 0, 600000),
    trigger: raw.trigger === 'scene-exit' || raw.trigger === 'visual' || raw.trigger === 'manual'
      ? raw.trigger
      : 'scene-enter',
    action: raw.action === 'stop' || raw.action === 'crossfade' || raw.action === 'duck' || raw.action === 'play'
      ? raw.action
      : 'play',
  };
  if (typeof raw.name === 'string' && raw.name.trim()) cue.name = raw.name.trim().slice(0, 80);
  if (typeof raw.sceneId === 'string' && raw.sceneId.length > 0) cue.sceneId = raw.sceneId;
  if (raw.loop === true || raw.loop === false) cue.loop = raw.loop;
  if (typeof raw.volume === 'number' && Number.isFinite(raw.volume)) cue.volume = Math.min(1, Math.max(0, raw.volume));
  if (typeof raw.fadeMs === 'number' && Number.isFinite(raw.fadeMs)) cue.fadeMs = Math.min(30000, Math.max(0, raw.fadeMs));
  if (raw.fadeCurve !== undefined) cue.fadeCurve = normalizeFadeCurve(raw.fadeCurve);
  if (typeof raw.syncTo === 'string' && raw.syncTo.length > 0) cue.syncTo = raw.syncTo;
  return cue;
}

function parsePresets(value: unknown): AudioMixerPreset[] {
  if (!Array.isArray(value)) return [];
  const presets: AudioMixerPreset[] = [];
  for (const entry of value) {
    if (!isPlainObject(entry)) continue;
    const parsed = parseMixerSettings(entry);
    if (!parsed) continue;
    const name = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim().slice(0, 80) : `Preset ${presets.length + 1}`;
    presets.push({ ...parsed, name });
  }
  return presets;
}

/** Parse a cue action from untrusted JSON, or null when it is not an action. */
function parseCueAction(value: unknown): CueAction | null {
  if (!isPlainObject(value)) return null;
  const raw = value as { verb?: unknown; sceneId?: unknown; mode?: unknown; muted?: unknown; documentId?: unknown };
  switch (raw.verb) {
    case 'goto':
      return typeof raw.sceneId === 'string' && raw.sceneId.length > 0
        ? { verb: 'goto', sceneId: raw.sceneId }
        : null;
    case 'mode':
      return typeof raw.mode === 'string' ? { verb: 'mode', mode: raw.mode } : null;
    case 'next':
    case 'previous':
    case 'toggle-mute':
    case 'private':
    case 'canvas-reveal':
    case 'canvas-clear':
      return { verb: raw.verb };
    case 'canvas-set':
      return typeof raw.documentId === 'string' && raw.documentId.length > 0
        ? { verb: 'canvas-set', documentId: raw.documentId }
        : null;
    case 'mute':
      return typeof raw.muted === 'boolean' ? { verb: 'mute', muted: raw.muted } : null;
    default:
      return null;
  }
}

/**
 * Parse untrusted JSON into a RawProduction, or return `null` when the input is
 * not even a well-formed production object. This is the ONLY entry point that
 * accepts unknown; everything downstream is typed.
 */
export function parseProduction(payload: unknown): RawProduction | null {
  if (!isPlainObject(payload)) return null;
  return payload as RawProduction;
}

/**
 * Load and preflight a production from already-parsed JSON plus a directory
 * root and an asset resolver. Pure with respect to the resolver: no fs, no
 * clock, no network. Returns a PreflightResult that names every problem.
 *
 * `root` is the production's own directory (e.g. ~/.stagemind/productions/<id>/).
 * Asset paths in the manifest are resolved against it and must stay inside it;
 * any path that would escape is a named `asset.escape` / `reference.escape`.
 */
export async function preflightProduction(
  payload: unknown,
  root: string,
  resolver: AssetResolver,
  options: { allowCustomCode?: boolean } = {},
): Promise<PreflightResult> {
  const findings: Finding[] = [];

  const raw = parseProduction(payload);
  if (!raw) {
    // Not even an object: there is nothing to name an id from.
    return {
      ok: false,
      findings: [{ code: 'manifest.malformed', message: 'a production manifest must be a JSON object' }],
    };
  }

  // -- id ---------------------------------------------------------------
  const id = typeof raw.id === 'string' ? raw.id : '';
  if (!id || !ID_PATTERN.test(id)) {
    findings.push({
      code: 'manifest.invalid_id',
      message: `production "id" must match ${ID_PATTERN.source} and be a single path-safe name, not a path`,
    });
  }

  // -- revision ---------------------------------------------------------
  const revision = raw.revision;
  if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 1) {
    findings.push({
      code: 'manifest.invalid_revision',
      message: 'production "revision" must be a positive integer, bumped on every edit',
    });
  }

  // -- title ------------------------------------------------------------
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';

  // -- visuals ----------------------------------------------------------
  const visuals: VisualDocument[] = [];
  if (raw.visuals !== undefined) {
    if (!Array.isArray(raw.visuals)) {
      findings.push({ code: 'manifest.malformed', message: '"visuals" must be an array of visual documents' });
    } else {
      const seenVisuals = new Set<string>();
      raw.visuals.forEach((entry, index) => {
        const result = validateVisual(entry);
        if (!result.ok) {
          findings.push({
            code: 'visual.invalid',
            message: `visual ${index} is invalid: ${result.findings.map((f) => f.message).join('; ')}`,
          });
          return;
        }
        if (result.document.id === 'live-sketch') {
          findings.push({ code: 'visual.reserved_id', message: 'The visual id "live-sketch" is reserved for the live canvas.' });
          return;
        }
        if (seenVisuals.has(result.document.id)) {
          findings.push({ code: 'visual.duplicate_id', message: `visual id "${result.document.id}" is declared more than once` });
          return;
        }
        seenVisuals.add(result.document.id);
        visuals.push(result.document);
      });
    }
  }
  const visualIds = new Set(visuals.map((visual) => visual.id));

  // -- scenes -----------------------------------------------------------
  let scenes: Scene[] = [];
  if (!Array.isArray(raw.scenes) || raw.scenes.length === 0) {
    findings.push({
      code: 'manifest.malformed',
      message: 'a production must declare a non-empty "scenes" array',
    });
  } else {
    const seenIds = new Set<string>();
    raw.scenes.forEach((entry, index) => {
      if (!isPlainObject(entry)) {
        findings.push({
          code: 'manifest.malformed',
          message: `scene ${index} is not an object`,
        });
        return;
      }
      const s = entry as { id?: unknown; title?: unknown; body?: unknown; notes?: unknown; visual?: unknown; narration?: unknown; audio?: unknown };
      if (typeof s.id !== 'string' || s.id.length === 0) {
        findings.push({ code: 'scene.missing_id', message: `scene ${index} has no stable "id"` });
        return;
      }
      if (seenIds.has(s.id)) {
        findings.push({ code: 'scene.duplicate_id', message: `scene id "${s.id}" is declared more than once` });
        return;
      }
      seenIds.add(s.id);
      if (typeof s.title !== 'string' || s.title.length === 0) {
        findings.push({ code: 'scene.invalid_title', message: `scene "${s.id}" needs a non-empty title` });
        return;
      }
      const scene: Scene = {
        id: s.id,
        title: s.title,
        body: typeof s.body === 'string' ? s.body : '',
      };
      if (typeof s.notes === 'string') scene.notes = s.notes;
      if (isPlainObject(s.narration)) {
        const narration: NonNullable<Scene['narration']> = {};
        if (typeof s.narration.script === 'string') narration.script = s.narration.script.slice(0, 4000);
        if (typeof s.narration.audio === 'string') {
          if (!isSafeRelativePath(s.narration.audio)) {
            findings.push({ code: 'asset.escape', message: `scene "${s.id}" narration audio escapes the production directory` });
            return;
          }
          narration.audio = s.narration.audio;
        }
        if (s.narration.audioState === 'current' || s.narration.audioState === 'stale' || s.narration.audioState === 'missing') narration.audioState = s.narration.audioState;
        if (Object.keys(narration).length > 0) scene.narration = narration;
      }
      if (typeof s.visual === 'string') {
        if (!visualIds.has(s.visual)) {
          findings.push({ code: 'scene.unknown_visual', message: `scene "${s.id}" names visual "${s.visual}", which is not declared` });
          return;
        }
        scene.visual = s.visual;
      }
      if (s.audio !== undefined) {
        const assignment = parseSceneAudioAssignment(s.audio);
        if (!assignment) {
          findings.push({ code: 'audio.invalid', message: `scene "${s.id}" audio assignment is not valid` });
        } else if (Object.keys(assignment).length > 0) {
          scene.audio = assignment;
        }
      }
      scenes.push(scene);
    });
  }
  const sceneIds = new Set(scenes.map((s) => s.id));
  const narrationAudio = scenes.map((scene) => scene.narration?.audio).filter((audio): audio is string => typeof audio === 'string' && audio.length > 0);

  // -- cues -------------------------------------------------------------
  let cues: Cue[] = [];
  if (raw.cues !== undefined) {
    if (!Array.isArray(raw.cues)) {
      findings.push({ code: 'manifest.malformed', message: '"cues" must be an array' });
    } else {
      raw.cues.forEach((entry, index) => {
        if (!isPlainObject(entry)) {
          findings.push({ code: 'cue.invalid', message: `cue ${index} is not an object` });
          return;
        }
        const c = entry as { name?: unknown; action?: unknown };
        const name = typeof c.name === 'string' ? c.name.trim() : '';
        if (!name) {
          findings.push({ code: 'cue.invalid', message: `cue ${index} needs a non-empty "name"` });
          return;
        }
        const action = parseCueAction(c.action);
        if (!action) {
          findings.push({ code: 'cue.unknown_verb', message: `cue "${name}" has an action that is not a reducer verb` });
          return;
        }
        // A goto must name a scene that exists, or the button is a dead end.
        if (action.verb === 'goto' && !sceneIds.has(action.sceneId)) {
          findings.push({
            code: 'cue.unknown_scene',
            message: `cue "${name}" goes to scene "${action.sceneId}", which is not declared`,
          });
          return;
        }
        // mode must be a real stage mode, not an arbitrary string.
        if (action.verb === 'mode' && !isStageMode(action.mode)) {
          findings.push({ code: 'cue.unknown_verb', message: `cue "${name}" names an unknown mode "${action.mode}"` });
          return;
        }
        if (action.verb === 'canvas-set' && !visualIds.has(action.documentId)) {
          findings.push({ code: 'cue.unknown_visual', message: `cue "${name}" names visual "${action.documentId}", which is not declared` });
          return;
        }
        cues.push({ name, action });
      });
    }
  }

  // -- remote layout ----------------------------------------------------
  let remoteLayout: RemoteLayout = { buttons: [] };
  if (raw.remoteLayout !== undefined) {
    if (!isPlainObject(raw.remoteLayout)) {
      findings.push({ code: 'manifest.malformed', message: '"remoteLayout" must be an object with a "buttons" array' });
    } else {
      const layout = raw.remoteLayout as { buttons?: unknown };
      if (!Array.isArray(layout.buttons)) {
        findings.push({ code: 'manifest.malformed', message: '"remoteLayout.buttons" must be an array' });
      } else {
        layout.buttons.forEach((entry, index) => {
          if (!isPlainObject(entry)) {
            findings.push({ code: 'button.invalid', message: `remote button ${index} is not an object` });
            return;
          }
          const b = entry as { label?: unknown; action?: unknown; order?: unknown; group?: unknown };
          const label = typeof b.label === 'string' ? b.label.trim() : '';
          if (!label) {
            findings.push({ code: 'button.invalid', message: `remote button ${index} needs a non-empty "label"` });
            return;
          }
          const action = parseCueAction(b.action);
          if (!action) {
            findings.push({ code: 'button.unknown_action', message: `remote button "${label}" has an action that is not a reducer verb` });
            return;
          }
          // A layout button may also be the bare verb object form; parseCueAction
          // already validates the verb against the known set for named actions.
          if (action.verb === 'goto' && !sceneIds.has(action.sceneId)) {
            findings.push({
              code: 'button.unknown_action',
              message: `remote button "${label}" goes to scene "${action.sceneId}", which is not declared`,
            });
            return;
          }
          if (action.verb === 'canvas-set' && !visualIds.has(action.documentId)) {
            findings.push({
              code: 'button.unknown_action',
              message: `remote button "${label}" names visual "${action.documentId}", which is not declared`,
            });
            return;
          }
          const order = typeof b.order === 'number' && Number.isFinite(b.order) ? b.order : index;
          const button: RemoteButton = { label, action, order };
          if (typeof b.group === 'string' && b.group.length > 0) button.group = b.group;
          remoteLayout.buttons.push(button);
        });
      }
    }
  }

  // -- briefing / directorNotes ----------------------------------------
  const briefing = typeof raw.briefing === 'string' ? raw.briefing : '';
  const directorNotes = typeof raw.directorNotes === 'string' ? raw.directorNotes : '';


  // -- audio: assets, mixer presets, scene assignments and timed cues ----
  let audio: ProductionAudio | undefined;
  const audioFiles: string[] = [];
  const audioAssetIds = new Set<string>();
  if (raw.audio !== undefined) {
    if (!isPlainObject(raw.audio)) {
      findings.push({ code: 'audio.invalid', message: '"audio" must be an object' });
    } else {
      const rawAudio = raw.audio as Record<string, unknown>;
      const assets: AudioAsset[] = [];
      if (rawAudio.assets !== undefined) {
        if (!Array.isArray(rawAudio.assets)) {
          findings.push({ code: 'audio.invalid', message: '"audio.assets" must be an array' });
        } else {
          rawAudio.assets.forEach((entry, index) => {
            const asset = parseAudioAsset(entry);
            if (!asset) {
              findings.push({ code: 'audio.invalid', message: `audio asset ${index} needs a safe id and a file` });
              return;
            }
            if (audioAssetIds.has(asset.id)) {
              findings.push({ code: 'audio.invalid', message: `audio asset id "${asset.id}" is declared more than once` });
              return;
            }
            if (!isSafeRelativePath(asset.file)) {
              findings.push({ code: 'asset.escape', message: `audio asset "${asset.id}" file escapes the production directory` });
              return;
            }
            if (!AUDIO_EXTENSIONS.has(extname(asset.file).toLowerCase())) {
              findings.push({ code: 'audio.invalid', message: `audio asset "${asset.id}" file type is not supported` });
              return;
            }
            audioAssetIds.add(asset.id);
            audioFiles.push(asset.file);
            assets.push(asset);
          });
        }
      }
      let mixer: AudioMixerSettings | undefined;
      if (rawAudio.mixer !== undefined) {
        mixer = parseMixerSettings(rawAudio.mixer);
        if (!mixer) findings.push({ code: 'audio.invalid', message: '"audio.mixer" must be an object' });
      }
      if (rawAudio.ducking !== undefined && !isPlainObject(rawAudio.ducking)) {
        findings.push({ code: 'audio.invalid', message: '"audio.ducking" must be an object' });
      }
      if (rawAudio.transitions !== undefined && !isPlainObject(rawAudio.transitions)) {
        findings.push({ code: 'audio.invalid', message: '"audio.transitions" must be an object' });
      }
      if (rawAudio.transitions !== undefined && isPlainObject(rawAudio.transitions) && rawAudio.mixer === undefined) {
        // Keep top-level transitions accessible even without a mixer block.
      }
      const audioTransitions = rawAudio.transitions !== undefined && isPlainObject(rawAudio.transitions)
        ? parseTransitions(rawAudio.transitions)
        : undefined;
      if (audioTransitions && mixer) {
        mixer.transitions = audioTransitions;
      }
      if (rawAudio.ducking !== undefined && isPlainObject(rawAudio.ducking)) {
        const ducking = parseDucking(rawAudio.ducking);
        if (mixer) mixer.ducking = ducking;
        else mixer = parseMixerSettings({ ducking: rawAudio.ducking });
      }
      if (rawAudio.transitions !== undefined && isPlainObject(rawAudio.transitions) && !mixer) {
        mixer = parseMixerSettings({ transitions: rawAudio.transitions });
      }
      const presets = parsePresets(rawAudio.presets);
      const scenesAudio: Record<string, SceneAudioAssignment> = {};
      if (rawAudio.scenes !== undefined) {
        if (!isPlainObject(rawAudio.scenes)) {
          findings.push({ code: 'audio.invalid', message: '"audio.scenes" must be an object keyed by scene id' });
        } else {
          for (const [sceneId, value] of Object.entries(rawAudio.scenes as Record<string, unknown>)) {
            if (!sceneIds.has(sceneId)) {
              findings.push({ code: 'audio.invalid', message: `audio scene assignment names unknown scene "${sceneId}"` });
              continue;
            }
            const assignment = parseSceneAudioAssignment(value);
            if (!assignment) {
              findings.push({ code: 'audio.invalid', message: `audio assignment for scene "${sceneId}" is not valid` });
              continue;
            }
            if (Object.keys(assignment).length > 0) scenesAudio[sceneId] = assignment;
          }
        }
      }
      const audioCues: AudioCue[] = [];
      if (rawAudio.cues !== undefined) {
        if (!Array.isArray(rawAudio.cues)) {
          findings.push({ code: 'audio.invalid', message: '"audio.cues" must be an array' });
        } else {
          const seenCueIds = new Set<string>();
          rawAudio.cues.forEach((entry, index) => {
            const cue = parseAudioCue(entry);
            if (!cue) {
              findings.push({ code: 'audio.invalid', message: `audio cue ${index} needs a safe id and an asset` });
              return;
            }
            if (seenCueIds.has(cue.id)) {
              findings.push({ code: 'audio.invalid', message: `audio cue id "${cue.id}" is declared more than once` });
              return;
            }
            seenCueIds.add(cue.id);
            audioCues.push(cue);
          });
        }
      }
      audio = {
        assets,
        ...(mixer ? { mixer } : {}),
        presets,
        scenes: scenesAudio,
        cues: audioCues,
        ...(mixer ? { transitions: mixer.transitions } : audioTransitions ? { transitions: audioTransitions } : {}),
      };
    }
  }

  // -- optional Cartridge Studio authoring block -------------------------
  let studio: StudioConfig | undefined;
  if (raw.studio !== undefined) {
    const parsed = parseStudioConfig(raw.studio, {
      sceneIds,
      visualIds,
      audioAssetIds,
    });
    for (const finding of parsed.findings) {
      findings.push({ code: 'studio.invalid', message: `${finding.code}: ${finding.message}` });
    }
    if (parsed.studio && parsed.ok) {
      for (const finding of validateStudioAi(parsed.studio.ai, sceneIds)) {
        findings.push({ code: 'studio.invalid', message: `${finding.code}: ${finding.message}` });
      }
      studio = parsed.studio;
    }
  }

  // -- optional Node Composer graph authoring source --------------------
  let nodeGraph: NodeGraphV1 | undefined;
  if (raw.nodeGraph !== undefined) {
    const graphChecked = validateNodeGraph(raw.nodeGraph, { audioAssetIds });
    if (!graphChecked.ok || !graphChecked.graph) {
      for (const entry of graphChecked.findings) {
        findings.push({ code: 'graph.invalid', message: `[${entry.code}] ${entry.message}` });
      }
    } else {
      const compileFindings = validateNodeGraphCompilation(raw as Record<string, unknown>, graphChecked.graph);
      if (compileFindings.length > 0) {
        for (const entry of compileFindings) {
          findings.push({ code: 'graph.invalid', message: `[${entry.code}] ${entry.message}` });
        }
      } else {
        nodeGraph = graphChecked.graph;
      }
    }
  }

  // Validate every audio reference after assets and scenes are known.
  const validateAssignmentRefs = (sceneId: string, assignment: SceneAudioAssignment) => {
    if (assignment.music && !audioAssetIds.has(assignment.music)) {
      findings.push({ code: 'audio.invalid', message: `scene "${sceneId}" audio names unknown asset "${assignment.music}"` });
    }
    for (const sfx of assignment.sfx ?? []) {
      if (!audioAssetIds.has(sfx)) {
        findings.push({ code: 'audio.invalid', message: `scene "${sceneId}" audio names unknown sfx asset "${sfx}"` });
      }
    }
  };
  for (const scene of scenes) {
    if (scene.audio) validateAssignmentRefs(scene.id, scene.audio);
  }
  if (audio) {
    for (const [sceneId, assignment] of Object.entries(audio.scenes)) validateAssignmentRefs(sceneId, assignment);
    for (const cue of audio.cues) {
      if (!audioAssetIds.has(cue.asset)) {
        findings.push({ code: 'audio.invalid', message: `audio cue "${cue.id}" names unknown asset "${cue.asset}"` });
      }
      if (cue.sceneId && !sceneIds.has(cue.sceneId)) {
        findings.push({ code: 'audio.invalid', message: `audio cue "${cue.id}" names unknown scene "${cue.sceneId}"` });
      }
      if (cue.syncTo && !visualIds.has(cue.syncTo)) {
        findings.push({ code: 'audio.invalid', message: `audio cue "${cue.id}" names unknown visual "${cue.syncTo}"` });
      }
    }
  }

  // -- media / references: names, not reads ------------------------------
  const media = stringArray(raw.media, 'media');
  const references = stringArray(raw.references, 'references');

  // Every asset path must be a safe relative path AND stay inside root.
  const assets: string[] = [...narrationAudio, ...audioFiles];
  for (const file of media) {
    if (!isSafeRelativePath(file)) {
      findings.push({ code: 'asset.escape', message: `media file "${file}" escapes the production directory` });
      continue;
    }
    assets.push(file);
  }
  for (const file of references) {
    if (!isSafeRelativePath(file)) {
      findings.push({ code: 'reference.escape', message: `reference file "${file}" escapes the production directory` });
      continue;
    }
    // References are not served to the audience; they must merely be confined.
  }

  // Every media asset must actually exist (through the resolver, so it is
  // offline-testable). Missing references are tolerated (they are scoped
  // research, not show-critical); missing media is a hard finding.
  for (const file of new Set(assets)) {
    const safe = await safeExists(resolver, file);
    if (!safe) {
      findings.push({ code: 'asset.missing', message: `media file "${file}" is listed but not present` });
    }
  }

  // -- optional opt-in Live Web Stage document ---------------------------
  let webStage: WebStageDocument | undefined;
  if (raw.webStage !== undefined) {
    const declaredMedia = new Set(assets);
    const checked = validateWebStageDocument(raw.webStage, {
      sceneIds,
      declaredMedia,
      visualIds,
      allowCustomCode: options.allowCustomCode === true,
    });
    if (!checked.ok) {
      for (const finding of checked.findings) {
        findings.push({
          code: 'webstage.invalid',
          message: `[${finding.code}] ${finding.message}`,
        });
      }
    } else {
      webStage = checked.document;
    }
  }

  const ok = findings.length === 0;
  const production: Production | undefined = ok
    ? {
        id,
        revision: revision as number,
        title,
        scenes,
        cues,
        remoteLayout,
        visuals,
        briefing,
        directorNotes,
        media: [...new Set(assets)],
        references,
        ...(webStage ? { webStage } : {}),
        ...(audio ? { audio } : {}),
        ...(studio ? { studio } : {}),
        ...(nodeGraph ? { nodeGraph } : {}),
      }
    : undefined;

  return { ok, findings, ...(production === undefined ? {} : { production }), ...(id ? { id } : {}) };
}

function stringArray(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === 'string' && v.length > 0);
}

async function safeExists(resolver: AssetResolver, file: string): Promise<boolean> {
  try {
    return await resolver.exists(file);
  } catch {
    return false;
  }
}

/** The stage modes a production cue may point at (mirrors server/stage.ts MODES). */
const STAGE_MODES = ['slides', 'blank', 'blackout', 'discuss', 'explore', 'break', 'paused', 'demo', 'eli'] as const;

function isStageMode(value: string): boolean {
  return (STAGE_MODES as readonly string[]).includes(value);
}

/**
 * Resolve a manifest-relative asset path to a confined absolute path. Returns
 * null when the path would escape `root`. Reuses the narration.ts confinement
 * contract: the check is on the RESOLVED path, compared with root + separator.
 */
export function resolveProductionAsset(root: string, file: string): string | null {
  if (!isSafeRelativePath(file)) return null;
  const base = resolve(root);
  const target = resolve(base, file);
  if (target !== base && !target.startsWith(base + sep)) return null;
  if (isAbsolute(file)) return null;
  // 'relative()' must not climb: if it does, the path escaped.
  const rel = relative(base, target);
  if (rel.startsWith('..') || isAbsolute(rel)) return null;
  return target;
}
