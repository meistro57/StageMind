// StageMind Cartridge Studio — server-side drafts, timeline scheduling, asset
// management and offline AI simulation (Mission 026).
//
// Studio drafts are isolated copies stored outside the production directory.
// Nothing in this module activates, moves or mutates the live stage. Publish
// and export are explicit, validated, atomic operations that never activate a
// production.

import { createHash, randomBytes } from 'node:crypto';
import { cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { defaultStudioConfig, parseStudioConfig, STUDIO_AI_ALLOWED_ACTIONS, type StudioConfig, type StudioTrackKind } from './studio-schema.ts';
import { preflightProduction, resolveProductionAsset, type Finding, type Production } from './production.ts';
import { createCartridgeService, type ExportResult } from './cartridge.ts';
import type { ProductionRuntime } from './production-runtime.ts';
import { audioAssetContentType } from './soundstage.ts';
import {
  compileNodeGraph,
  nodeGraphOwnedSnapshot,
  nodeGraphStableKey,
  validateNodeGraph,
  validateNodeGraphCompilation,
  type NodeGraphFinding,
  type NodeGraphV1,
} from './node-composer.ts';

export const STUDIO_DRAFT_SCHEMA_VERSION = 1 as const;
export const STUDIO_MAX_MANIFEST_BYTES = 1024 * 1024;
export const STUDIO_MAX_ASSET_BYTES = 32 * 1024 * 1024;
export const STUDIO_MAX_TOTAL_ASSET_BYTES = 256 * 1024 * 1024;
export const STUDIO_MAX_HISTORY = 40;
export const STUDIO_MAX_UNDO = 50;

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SAFE_FILENAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/;

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
};
const VIDEO_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
};
const DOC_TYPES: Record<string, string> = {
  '.json': 'application/json',
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.pdf': 'application/pdf',
};
const AUDIO_TYPES: Record<string, string> = {
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
};
const ASSET_EXTENSIONS = new Set([
  ...Object.keys(IMAGE_TYPES),
  ...Object.keys(VIDEO_TYPES),
  ...Object.keys(DOC_TYPES),
  ...Object.keys(AUDIO_TYPES),
]);

// --- timeline scheduling ---------------------------------------------------

export interface SceneSpan {
  sceneId: string;
  title: string;
  index: number;
  startMs: number;
  endMs: number;
  durationMs: number;
  advance: 'manual' | 'timed';
  transition: { style: string; durationMs: number };
}

export interface TimelineClip {
  id: string;
  trackId: string;
  kind: StudioTrackKind;
  label: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  source: 'scene' | 'studio' | 'audio' | 'narration';
  editable: boolean;
  sceneId?: string;
  assetId?: string;
  audioCueId?: string;
  action?: string;
  prompt?: string;
  trimStartMs?: number;
  trimEndMs?: number;
  loop?: boolean;
}

export interface TimelineTrack {
  id: string;
  name: string;
  kind: StudioTrackKind;
  muted: boolean;
  locked: boolean;
  volume: number;
  clips: TimelineClip[];
}

export interface TimelineMarker {
  id: string;
  sceneId: string;
  label: string;
  startMs: number;
  kind: 'scene';
}

export interface TimelineSchedule {
  durationMs: number;
  targetDurationMs?: number;
  loopRegion: { startMs: number; endMs: number } | null;
  snapToScenes: boolean;
  snapToTimeMs: number;
  scenes: SceneSpan[];
  tracks: TimelineTrack[];
  markers: TimelineMarker[];
}

export interface StudioManifestLike {
  id?: unknown;
  title?: unknown;
  scenes?: unknown;
  visuals?: unknown;
  audio?: unknown;
  studio?: unknown;
}

export const DEFAULT_TRACK_IDS: Record<StudioTrackKind, string> = {
  visual: 'track-visual',
  narration: 'track-narration',
  music: 'track-music',
  sfx: 'track-sfx',
  ai: 'track-ai',
};

const DEFAULT_TRACK_NAMES: Record<StudioTrackKind, string> = {
  visual: 'Visual effects',
  narration: 'Prerecorded narration',
  music: 'Ambient music',
  sfx: 'Sound effects',
  ai: 'GPT-Live & interactive',
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function studioFromManifest(manifest: StudioManifestLike): StudioConfig {
  const scenes = Array.isArray(manifest.scenes) ? manifest.scenes : [];
  const sceneIds = new Set<string>();
  for (const entry of scenes) {
    if (isPlainObject(entry) && typeof entry.id === 'string') sceneIds.add(entry.id);
  }
  const audioAssetIds = new Set<string>();
  if (isPlainObject(manifest.audio) && Array.isArray(manifest.audio.assets)) {
    for (const entry of manifest.audio.assets) {
      if (isPlainObject(entry) && typeof entry.id === 'string') audioAssetIds.add(entry.id);
    }
  }
  const parsed = parseStudioConfig(manifest.studio, { sceneIds, audioAssetIds });
  return parsed.studio ?? defaultStudioConfig();
}

/** Compute stable scene spans from the manifest and studio scene durations. */
export function computeSceneSpans(manifest: StudioManifestLike): SceneSpan[] {
  const studio = studioFromManifest(manifest);
  const scenes = Array.isArray(manifest.scenes) ? manifest.scenes : [];
  const spans: SceneSpan[] = [];
  let cursor = 0;
  let index = 0;
  for (const entry of scenes) {
    if (!isPlainObject(entry)) continue;
    const sceneId = typeof entry.id === 'string' ? entry.id : `scene-${index + 1}`;
    const settings = studio.scenes[sceneId] ?? {};
    const durationMs = settings.durationMs ?? studio.presentation.defaultSceneDurationMs;
    const advance = settings.advance ?? 'manual';
    const span: SceneSpan = {
      sceneId,
      title: typeof entry.title === 'string' ? entry.title : sceneId,
      index,
      startMs: cursor,
      endMs: cursor + durationMs,
      durationMs,
      advance,
      transition: settings.transition ?? { style: 'crossfade', durationMs: 600 },
    };
    spans.push(span);
    cursor += durationMs;
    index += 1;
  }
  return spans;
}

/** Snap a time to the nearest scene boundary or time grid within threshold. */
export function snapTimeMs(
  value: number,
  options: {
    boundaries?: readonly number[];
    sceneBoundaries?: readonly number[];
    stepMs?: number;
    thresholdMs?: number;
    snapToScenes?: boolean;
  } = {},
): number {
  const raw = Number.isFinite(value) ? Math.max(0, value) : 0;
  const stepMs = options.stepMs && options.stepMs > 0 ? options.stepMs : 0;
  const threshold = options.thresholdMs !== undefined ? Math.max(0, options.thresholdMs) : Math.max(stepMs || 0, 140);
  const boundaries = [
    ...(options.boundaries ?? []),
    ...(options.snapToScenes === false ? [] : options.sceneBoundaries ?? []),
  ].filter((entry) => Number.isFinite(entry));
  let best: number | null = null;
  let bestDistance = Infinity;
  for (const boundary of boundaries) {
    const distance = Math.abs(boundary - raw);
    if (distance <= threshold && distance < bestDistance) {
      best = boundary;
      bestDistance = distance;
    }
  }
  if (best !== null) return Math.round(best);
  if (stepMs > 0) return Math.round(raw / stepMs) * stepMs;
  return Math.round(raw);
}

/** Trim a clip from either edge, preserving a minimum duration. */
export function trimClip(
  clip: Pick<TimelineClip, 'startMs' | 'durationMs' | 'trimStartMs' | 'trimEndMs'>,
  edge: 'start' | 'end',
  deltaMs: number,
  options: { minDurationMs?: number; maxStartMs?: number } = {},
): { startMs: number; durationMs: number; trimStartMs: number; trimEndMs: number } {
  const minDuration = Math.max(20, options.minDurationMs ?? 100);
  const delta = Number.isFinite(deltaMs) ? Math.round(deltaMs) : 0;
  let startMs = Math.max(0, clip.startMs);
  let durationMs = Math.max(minDuration, clip.durationMs);
  let trimStartMs = Math.max(0, clip.trimStartMs ?? 0);
  let trimEndMs = Math.max(0, clip.trimEndMs ?? 0);
  if (edge === 'start') {
    const maxDelta = durationMs - minDuration;
    const applied = Math.max(-startMs, Math.min(maxDelta, delta));
    startMs += applied;
    durationMs -= applied;
    trimStartMs = Math.max(0, trimStartMs + applied);
  } else {
    const nextDuration = Math.max(minDuration, durationMs + delta);
    trimEndMs = Math.max(0, trimEndMs + Math.max(0, delta));
    durationMs = nextDuration;
  }
  if (options.maxStartMs !== undefined && Number.isFinite(options.maxStartMs)) {
    const maxDuration = Math.max(minDuration, Math.round(options.maxStartMs) - startMs);
    durationMs = Math.min(durationMs, maxDuration);
  }
  return { startMs, durationMs, trimStartMs, trimEndMs };
}

function buildDerivedClips(
  manifest: StudioManifestLike,
  spans: SceneSpan[],
  studio: StudioConfig,
): TimelineClip[] {
  const clips: TimelineClip[] = [];
  const spanById = new Map(spans.map((span) => [span.sceneId, span]));
  const scenes = Array.isArray(manifest.scenes) ? manifest.scenes : [];
  const cueIds = new Set<string>();

  for (const span of spans) {
    clips.push({
      id: `scene:${span.sceneId}`,
      trackId: DEFAULT_TRACK_IDS.visual,
      kind: 'visual',
      label: span.title,
      startMs: span.startMs,
      endMs: span.endMs,
      durationMs: span.durationMs,
      source: 'scene',
      editable: true,
      sceneId: span.sceneId,
    });
  }

  for (const entry of scenes) {
    if (!isPlainObject(entry)) continue;
    const sceneId = typeof entry.id === 'string' ? entry.id : '';
    const span = spanById.get(sceneId);
    if (!span || !isPlainObject(entry.narration)) continue;
    const narration = entry.narration;
    const script = typeof narration.script === 'string' ? narration.script : '';
    const audio = typeof narration.audio === 'string' ? narration.audio : '';
    if (!script && !audio) continue;
    clips.push({
      id: `narration:${sceneId}`,
      trackId: DEFAULT_TRACK_IDS.narration,
      kind: 'narration',
      label: script ? script.slice(0, 80) : `Narration · ${span.title}`,
      startMs: span.startMs,
      endMs: span.endMs,
      durationMs: span.durationMs,
      source: 'narration',
      editable: true,
      sceneId,
      ...(audio ? { assetId: audio } : {}),
    });
  }

  const audio = isPlainObject(manifest.audio) ? manifest.audio : {};
  const audioCues = Array.isArray(audio.cues) ? audio.cues : [];
  for (const entry of audioCues) {
    if (!isPlainObject(entry)) continue;
    const id = typeof entry.id === 'string' ? entry.id : '';
    if (!id) continue;
    const sceneId = typeof entry.sceneId === 'string' ? entry.sceneId : '';
    const span = sceneId ? spanById.get(sceneId) : undefined;
    const offsetMs = Math.max(0, Math.round(clampNumber(entry.offsetMs, 0, 0, 600000)));
    const trigger = entry.trigger === 'scene-exit' ? 'scene-exit' : 'scene-enter';
    const startMs = span ? (trigger === 'scene-exit' ? span.endMs : span.startMs) + offsetMs : offsetMs;
    const channel = entry.channel === 'music' || entry.channel === 'narration' ? entry.channel : 'sfx';
    const fadeMs = Math.max(0, Math.round(clampNumber(entry.fadeMs, 600, 0, 30000)));
    const durationMs = Math.max(500, fadeMs * 2);
    clips.push({
      id: `audio:${id}`,
      trackId: DEFAULT_TRACK_IDS[channel],
      kind: channel,
      label: typeof entry.name === 'string' && entry.name ? entry.name.slice(0, 80) : `Audio cue ${id}`,
      startMs,
      endMs: startMs + durationMs,
      durationMs,
      source: 'audio',
      editable: true,
      ...(sceneId ? { sceneId } : {}),
      ...(typeof entry.asset === 'string' ? { assetId: entry.asset } : {}),
      audioCueId: id,
      ...(typeof entry.action === 'string' ? { action: entry.action } : {}),
      ...(entry.loop === true ? { loop: true } : {}),
    });
  }

  for (const cue of studio.cues) {
    if (cueIds.has(cue.id)) continue;
    if (cue.audioCueId && clips.some((clip) => clip.audioCueId === cue.audioCueId)) continue;
    cueIds.add(cue.id);
    const kind = cue.kind;
    const trackId = studio.tracks.some((track) => track.id === cue.trackId) ? cue.trackId : DEFAULT_TRACK_IDS[kind];
    const durationMs = cue.durationMs ?? Math.max(500, cue.fadeMs ? cue.fadeMs * 2 : 1000);
    clips.push({
      id: cue.id,
      trackId,
      kind,
      label: cue.label,
      startMs: cue.startMs,
      endMs: cue.startMs + durationMs,
      durationMs,
      source: 'studio',
      editable: true,
      ...(cue.sceneId ? { sceneId: cue.sceneId } : {}),
      ...(cue.assetId ? { assetId: cue.assetId } : {}),
      ...(cue.audioCueId ? { audioCueId: cue.audioCueId } : {}),
      ...(cue.action ? { action: cue.action } : {}),
      ...(cue.prompt ? { prompt: cue.prompt } : {}),
      ...(cue.trimStartMs !== undefined ? { trimStartMs: cue.trimStartMs } : {}),
      ...(cue.trimEndMs !== undefined ? { trimEndMs: cue.trimEndMs } : {}),
      ...(cue.loop !== undefined ? { loop: cue.loop } : {}),
    });
  }
  return clips;
}

/** Build the synchronized multitrack timeline projection for a manifest. */
export function buildTimelineSchedule(manifest: StudioManifestLike): TimelineSchedule {
  const studio = studioFromManifest(manifest);
  const spans = computeSceneSpans(manifest);
  const durationMs = spans.length > 0 ? spans[spans.length - 1]!.endMs : 0;
  const clips = buildDerivedClips(manifest, spans, studio);

  const tracks: TimelineTrack[] = studio.tracks.map((track) => ({
    id: track.id,
    name: track.name,
    kind: track.kind,
    muted: track.muted === true,
    locked: track.locked === true,
    volume: track.volume ?? 1,
    clips: [],
  }));
  for (const kind of ['visual', 'narration', 'music', 'sfx', 'ai'] as const) {
    if (!tracks.some((track) => track.kind === kind)) {
      tracks.push({
        id: DEFAULT_TRACK_IDS[kind],
        name: DEFAULT_TRACK_NAMES[kind],
        kind,
        muted: false,
        locked: false,
        volume: 1,
        clips: [],
      });
    }
  }
  for (const clip of clips) {
    let track = tracks.find((entry) => entry.id === clip.trackId);
    if (!track) track = tracks.find((entry) => entry.kind === clip.kind);
    if (!track) continue;
    track.clips.push(clip);
  }
  for (const track of tracks) track.clips.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a.id.localeCompare(b.id));

  const markers: TimelineMarker[] = spans.map((span) => ({
    id: `marker:${span.sceneId}`,
    sceneId: span.sceneId,
    label: span.title,
    startMs: span.startMs,
    kind: 'scene',
  }));

  return {
    durationMs,
    ...(studio.presentation.targetDurationMs !== undefined ? { targetDurationMs: studio.presentation.targetDurationMs } : {}),
    loopRegion: studio.presentation.loopRegion,
    snapToScenes: studio.presentation.snapToScenes,
    snapToTimeMs: studio.presentation.snapToTimeMs,
    scenes: spans,
    tracks,
    markers,
  };
}

// --- waveform preview ------------------------------------------------------

export interface WaveformPreview {
  peaks: number[];
  durationMs: number | null;
  source: 'wav-pcm16' | 'deterministic-fallback';
}

function parseWavPreview(buffer: Buffer, bins: number): WaveformPreview | null {
  if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') return null;
  let offset = 12;
  let format = 0;
  let channels = 0;
  let sampleRate = 0;
  let bits = 0;
  let dataStart = -1;
  let dataSize = 0;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    offset += 8;
    if (id === 'fmt ' && offset + 16 <= buffer.length) {
      format = buffer.readUInt16LE(offset);
      channels = buffer.readUInt16LE(offset + 2);
      sampleRate = buffer.readUInt32LE(offset + 4);
      bits = buffer.readUInt16LE(offset + 14);
    } else if (id === 'data') {
      dataStart = offset;
      dataSize = Math.min(size, buffer.length - offset);
      break;
    }
    offset += size + (size % 2);
  }
  if (format !== 1 || bits !== 16 || channels < 1 || sampleRate <= 0 || dataStart < 0 || dataSize < 2) return null;
  const frameBytes = channels * 2;
  const frames = Math.max(1, Math.floor(dataSize / frameBytes));
  const peaks: number[] = [];
  const perBin = Math.max(1, Math.floor(frames / bins));
  for (let bin = 0; bin < bins; bin += 1) {
    const startFrame = bin * perBin;
    const endFrame = Math.min(frames, startFrame + perBin);
    let peak = 0;
    if (startFrame < endFrame) {
      const step = Math.max(1, Math.floor((endFrame - startFrame) / 256));
      for (let frame = startFrame; frame < endFrame; frame += step) {
        const sample = buffer.readInt16LE(dataStart + frame * frameBytes);
        const value = Math.min(1, Math.abs(sample) / 32768);
        if (value > peak) peak = value;
      }
    }
    peaks.push(Math.round(Math.min(1, peak) * 1000) / 1000);
  }
  return {
    peaks,
    durationMs: Math.round((frames / sampleRate) * 1000),
    source: 'wav-pcm16',
  };
}

export function computeWaveform(buffer: Buffer, bins = 64): WaveformPreview {
  const count = Math.max(8, Math.min(256, Math.round(bins)));
  const wav = parseWavPreview(buffer, count);
  if (wav) return wav;
  const digest = createHash('sha256').update(buffer).digest();
  const peaks = Array.from({ length: count }, (_, index) => {
    const byte = digest[index % digest.length] ?? 0;
    const percent = Math.abs(Math.sin((index + 1) * 1.17 + byte * 0.07));
    return Math.round(percent * 1000) / 1000;
  });
  return { peaks, durationMs: null, source: 'deterministic-fallback' };
}

// --- offline AI validation / simulation -----------------------------------

export interface StudioAiSimulationResult {
  simulated: true;
  provider: 'offline-simulation';
  paid: false;
  network: false;
  sceneId: string | null;
  reply: string;
  proposedAction: string | null;
  accepted: boolean;
  refused: string | null;
  log: Array<{ at: string; kind: 'request' | 'action' | 'refusal' | 'reply'; text: string }>;
}

/**
 * Deterministic offline GPT-Live configuration simulator. It never contacts a
 * provider and never touches the stage. It validates that proposed actions are
 * inside the cartridge's allowed action list.
 */
export function simulateStudioAi(
  manifest: StudioManifestLike,
  input: { prompt?: string; sceneId?: string; action?: string; actionArgs?: Record<string, unknown> },
): StudioAiSimulationResult {
  const studio = studioFromManifest(manifest);
  const ai = studio.ai;
  const scenes = (Array.isArray(manifest.scenes) ? manifest.scenes : [])
    .filter((entry): entry is Record<string, unknown> => isPlainObject(entry))
    .map((entry) => ({ id: String(entry.id ?? ''), title: String(entry.title ?? '') }));
  const currentSceneId = input.sceneId && scenes.some((scene) => scene.id === input.sceneId)
    ? input.sceneId
    : scenes[0]?.id ?? null;
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim().slice(0, 2000) : '';
  const log: StudioAiSimulationResult['log'] = [];
  if (prompt) log.push({ at: new Date(0).toISOString(), kind: 'request', text: prompt });

  const requested = typeof input.action === 'string' && input.action.trim()
    ? input.action.trim()
    : null;
  const inferred = requested ? null : inferActionFromPrompt(prompt, scenes.map((scene) => scene.id));
  const action = requested ?? inferred?.verb ?? null;
  const actionArgs = requested ? input.actionArgs ?? {} : inferred?.args ?? {};

  let proposedAction: string | null = null;
  let accepted = true;
  let refused: string | null = null;

  if (action) {
    if (!(STUDIO_AI_ALLOWED_ACTIONS as readonly string[]).includes(action)) {
      accepted = false;
      refused = `Action "${action}" is outside the safe studio AI action surface.`;
    } else if (!ai.allowedActions.includes(action as (typeof STUDIO_AI_ALLOWED_ACTIONS)[number])) {
      accepted = false;
      refused = `Action "${action}" is not enabled in this presentation's AI configuration.`;
    } else if (action === 'goto') {
      const target = typeof actionArgs.sceneId === 'string' ? actionArgs.sceneId : '';
      if (!scenes.some((scene) => scene.id === target)) {
        accepted = false;
        refused = `Scene "${target || '(missing)'}" is not part of this presentation.`;
      } else {
        proposedAction = `goto:${target}`;
      }
    } else if (action === 'canvas-set') {
      const documentId = typeof actionArgs.documentId === 'string' ? actionArgs.documentId : '';
      const visuals = Array.isArray(manifest.visuals) ? manifest.visuals : [];
      const exists = visuals.some((entry) => isPlainObject(entry) && entry.id === documentId);
      if (!exists) {
        accepted = false;
        refused = `Visual document "${documentId || '(missing)'}" is not declared.`;
      } else {
        proposedAction = `canvas-set:${documentId}`;
      }
    } else if (action === 'mode') {
      const mode = typeof actionArgs.mode === 'string' ? actionArgs.mode : '';
      const allowedModes = ['slides', 'blank', 'discuss', 'explore', 'break', 'paused', 'demo', 'eli'];
      if (!allowedModes.includes(mode)) {
        accepted = false;
        refused = `Mode "${mode || '(missing)'}" is not an allowed presentation mode.`;
      } else {
        proposedAction = `mode:${mode}`;
      }
    } else {
      proposedAction = action;
    }
    if (accepted && proposedAction) log.push({ at: new Date(0).toISOString(), kind: 'action', text: proposedAction });
    if (refused) log.push({ at: new Date(0).toISOString(), kind: 'refusal', text: refused });
  }

  const sceneTitle = scenes.find((scene) => scene.id === currentSceneId)?.title ?? currentSceneId ?? 'presentation';
  const context = currentSceneId ? ai.sceneContext[currentSceneId] : '';
  const knowledge = ai.presentationKnowledge.trim().split(/\n+/).filter(Boolean)[0] ?? '';
  const replyParts = [
    `Offline simulation · ${sceneTitle}`,
    context ? `Scene context: ${context}` : '',
    knowledge ? `Presentation note: ${knowledge.slice(0, 240)}` : '',
    refused ? `Refused: ${refused}` : proposedAction ? `Configured action: ${proposedAction}` : 'No presentation action requested.',
  ].filter(Boolean);
  const reply = replyParts.join(' ');
  log.push({ at: new Date(0).toISOString(), kind: 'reply', text: reply });
  return {
    simulated: true,
    provider: 'offline-simulation',
    paid: false,
    network: false,
    sceneId: currentSceneId,
    reply,
    proposedAction,
    accepted,
    refused,
    log,
  };
}

function inferActionFromPrompt(
  prompt: string,
  sceneIds: readonly string[],
): { verb: string; args: Record<string, unknown> } | null {
  const lower = prompt.toLowerCase();
  if (/\b(next|advance|continue)\b/.test(lower)) return { verb: 'next', args: {} };
  if (/\b(previous|back|go back)\b/.test(lower)) return { verb: 'previous', args: {} };
  const gotoMatch = /\b(?:goto|go to|show|open)\s+([a-z0-9][a-z0-9._-]{0,63})\b/i.exec(prompt);
  if (gotoMatch && sceneIds.includes(gotoMatch[1]!.toLowerCase())) {
    return { verb: 'goto', args: { sceneId: gotoMatch[1]!.toLowerCase() } };
  }
  if (/\b(reveal|canvas-reveal)\b/.test(lower)) return { verb: 'canvas-reveal', args: {} };
  if (/\b(clear (the )?canvas|canvas-clear)\b/.test(lower)) return { verb: 'canvas-clear', args: {} };
  return null;
}

// --- draft service ---------------------------------------------------------

export interface StudioDraftSource {
  kind: 'production' | 'import' | 'new';
  productionId?: string;
  revision?: number;
  cartridge?: string;
}

export interface StudioHistoryEntry {
  id: string;
  revision: number;
  label: string;
  at: number;
  manifest: Record<string, unknown>;
}

export interface StudioDraft {
  schemaVersion: typeof STUDIO_DRAFT_SCHEMA_VERSION;
  draftId: string;
  title: string;
  source: StudioDraftSource;
  manifest: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
  revision: number;
  autosavedAt?: number;
  published?: { productionId: string; revision: number; at: number };
  history: StudioHistoryEntry[];
  undo: Array<{ label: string; at: number; manifest: Record<string, unknown> }>;
  redo: Array<{ label: string; at: number; manifest: Record<string, unknown> }>;
}

export interface StudioDraftSummary {
  draftId: string;
  title: string;
  productionId: string;
  revision: number;
  manifestRevision: number;
  sceneCount: number;
  updatedAt: number;
  published?: { productionId: string; revision: number; at: number };
  source: StudioDraftSource;
}

export interface StudioDraftView {
  draft: StudioDraft;
  manifest: Record<string, unknown>;
  canUndo: boolean;
  canRedo: boolean;
  timeline: TimelineSchedule;
}

export interface StudioAssetRecord {
  path: string;
  kind: 'image' | 'audio' | 'video' | 'document';
  contentType: string;
  bytes: number;
  sha256: string;
  declared: boolean;
  category: 'media' | 'reference' | 'audio' | 'narration' | 'unreferenced';
}

export interface StudioAssetReport {
  assets: StudioAssetRecord[];
  declared: string[];
  missing: Array<{ path: string; kind: string }>;
  duplicates: Array<{ sha256: string; paths: string[] }>;
  unreferenced: string[];
  totalBytes: number;
  limits: { maxFileBytes: number; maxTotalBytes: number };
}

export type StudioAssetImportResult = {
  ok: true;
  asset: StudioAssetRecord;
  duplicate: boolean;
  duplicateOf?: string;
  draft: StudioDraft;
} | {
  ok: false;
  error: string;
  status?: number;
};

export type StudioFinding = Finding;

export interface StudioValidateResult {
  ok: boolean;
  findings: Finding[];
  production?: Production;
  studioFindings: Array<{ code: string; message: string }>;
  assets: StudioAssetReport;
}

export interface StudioGraphView {
  present: boolean;
  graph?: unknown;
  findings: NodeGraphFinding[];
  compiled?: Record<string, unknown>;
}

export interface StudioGraphValidationResult {
  present: boolean;
  ok: boolean;
  findings: NodeGraphFinding[];
  preflightFindings: Array<{ code: string; message: string }>;
  graph?: NodeGraphV1;
  compiled?: Record<string, unknown>;
}

export type StudioPublishResult =
  | { ok: true; installed: { id: string; revision: number; directory: string }; backup?: string; draft: StudioDraft }
  | { ok: false; findings: Array<{ code: string; message: string }>; status?: number };

export interface StudioService {
  listDrafts(): Promise<StudioDraftSummary[]>;
  createDraft(input: { manifest?: Record<string, unknown>; title?: string; id?: string }): Promise<StudioDraft>;
  createFromProduction(id: string): Promise<{ ok: true; draft: StudioDraft } | { ok: false; error: string }>;
  importCartridge(buffer: Buffer): Promise<{ ok: true; draft: StudioDraft; warnings: string[] } | { ok: false; findings: Array<{ code: string; message: string }> }>;
  read(draftId: string): Promise<StudioDraftView | null>;
  save(draftId: string, manifest: Record<string, unknown>, options?: { expectedRevision?: number; label?: string; autosave?: boolean }): Promise<{ ok: true; view: StudioDraftView } | { ok: false; error: string; conflict?: boolean; status?: number; findings?: Array<{ code: string; message: string }> }>;
  undo(draftId: string, expectedRevision?: number): Promise<{ ok: true; view: StudioDraftView } | { ok: false; error: string; conflict?: boolean }>;
  redo(draftId: string, expectedRevision?: number): Promise<{ ok: true; view: StudioDraftView } | { ok: false; error: string; conflict?: boolean }>;
  history(draftId: string): Promise<StudioHistoryEntry[]>;
  restoreHistory(draftId: string, entryId: string, expectedRevision?: number): Promise<{ ok: true; view: StudioDraftView } | { ok: false; error: string; conflict?: boolean }>;
  validate(draftId: string): Promise<{ ok: true; result: StudioValidateResult } | { ok: false; error: string }>;
  publish(draftId: string, choices?: { targetId?: string; expectedRevision?: number; confirmReplace?: boolean; newId?: string }): Promise<StudioPublishResult>;
  exportDraft(draftId: string, includePrivate: boolean): Promise<ExportResult | { ok: false; findings: Array<{ code: string; message: string }> }>;
  duplicateDraft(draftId: string, input: { newId: string; title?: string }): Promise<{ ok: true; draft: StudioDraft } | { ok: false; error: string }>;
  deleteDraft(draftId: string): Promise<{ ok: boolean }>;
  assets(draftId: string): Promise<{ ok: true; report: StudioAssetReport } | { ok: false; error: string }>;
  importAsset(draftId: string, input: { filename: string; buffer: Buffer; kindHint?: string; label?: string; audioKind?: string }): Promise<StudioAssetImportResult>;
  deleteAsset(draftId: string, path: string, options?: { detach?: boolean }): Promise<{ ok: true; draft: StudioDraft } | { ok: false; error: string }>;
  readAsset(draftId: string, path: string): Promise<{ ok: true; path: string; contentType: string; buffer: Buffer } | { ok: false; error: string }>;
  waveform(draftId: string, path: string, bins?: number): Promise<{ ok: true; waveform: WaveformPreview } | { ok: false; error: string }>;
  simulateAi(draftId: string, input: { prompt?: string; sceneId?: string; action?: string; actionArgs?: Record<string, unknown> }): Promise<{ ok: true; result: StudioAiSimulationResult } | { ok: false; error: string }>;
  readGraph(draftId: string): Promise<{ ok: true; view: StudioGraphView } | { ok: false; error: string }>;
  validateGraph(draftId: string, input?: { graph?: unknown }): Promise<{ ok: true; result: StudioGraphValidationResult } | { ok: false; error: string }>;
  compileGraph(draftId: string, graph: unknown, options?: { expectedRevision?: number; title?: string; id?: string; manifest?: Record<string, unknown> }): Promise<{ ok: true; view: StudioDraftView; graph: NodeGraphV1; findings: [] } | { ok: false; error: string; findings: Array<{ code: string; message: string }>; conflict?: boolean; status?: number }>;
}

function safeAssetPath(path: string): string | null {
  if (typeof path !== 'string' || !path || path.length > 200) return null;
  if (path.includes('\0') || path.includes('\\') || path.startsWith('/')) return null;
  const parts = path.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) return null;
  if (parts.some((part) => part.startsWith('.') || SAFE_FILENAME.test(part) === false)) return null;
  return parts.join('/');
}

function kindOfFile(file: string): StudioAssetRecord['kind'] {
  const ext = extname(file).toLowerCase();
  if (IMAGE_TYPES[ext]) return 'image';
  if (AUDIO_TYPES[ext]) return 'audio';
  if (VIDEO_TYPES[ext]) return 'video';
  return 'document';
}

function contentTypeOf(file: string): string {
  const ext = extname(file).toLowerCase();
  return IMAGE_TYPES[ext] ?? VIDEO_TYPES[ext] ?? DOC_TYPES[ext] ?? AUDIO_TYPES[ext] ?? audioAssetContentType(file) ?? 'application/octet-stream';
}

function declaredManifestFiles(manifest: Record<string, unknown>): { media: string[]; references: string[]; audio: string[]; narration: string[] } {
  const media: string[] = [];
  const references: string[] = [];
  const audio: string[] = [];
  const narration: string[] = [];
  if (Array.isArray(manifest.media)) for (const entry of manifest.media) if (typeof entry === 'string' && entry) media.push(entry);
  if (Array.isArray(manifest.references)) for (const entry of manifest.references) if (typeof entry === 'string' && entry) references.push(entry);
  if (isPlainObject(manifest.audio) && Array.isArray(manifest.audio.assets)) {
    for (const entry of manifest.audio.assets) {
      if (isPlainObject(entry) && typeof entry.file === 'string' && entry.file) audio.push(entry.file);
    }
  }
  if (Array.isArray(manifest.scenes)) {
    for (const scene of manifest.scenes) {
      if (isPlainObject(scene) && isPlainObject(scene.narration) && typeof scene.narration.audio === 'string' && scene.narration.audio) {
        narration.push(scene.narration.audio);
      }
    }
  }
  return { media, references, audio, narration };
}

function allDeclaredFiles(manifest: Record<string, unknown>): string[] {
  const declared = declaredManifestFiles(manifest);
  return [...new Set([...declared.media, ...declared.references, ...declared.audio, ...declared.narration])].filter((file) => safeAssetPath(file) !== null);
}

async function pathIsFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function listFilesRecursive(root: string, prefix = '', depth = 0): Promise<string[]> {
  if (depth > 6) return [];
  let entries;
  try {
    entries = await readdir(join(root, prefix), { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...await listFilesRecursive(root, rel, depth + 1));
    else if (entry.isFile()) out.push(rel);
    if (out.length >= 2000) break;
  }
  return out;
}

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function defaultNewManifest(id: string, title: string): Record<string, unknown> {
  return {
    id,
    revision: 1,
    title,
    scenes: [
      {
        id: 'opening',
        title,
        body: 'Welcome to your StageMind presentation.',
        notes: 'Presenter notes stay director-only.',
        visual: 'opening-visual',
      },
    ],
    cues: [{ name: 'Opening', action: { verb: 'goto', sceneId: 'opening' } }],
    remoteLayout: {
      buttons: [
        { label: 'Opening', action: { verb: 'goto', sceneId: 'opening' }, order: 0, group: 'scenes' },
        { label: 'Previous', action: { verb: 'previous' }, order: 1, group: 'nav' },
        { label: 'Next', action: { verb: 'next' }, order: 2, group: 'nav' },
      ],
    },
    visuals: [
      {
        version: 1,
        id: 'opening-visual',
        width: 1280,
        components: [
          {
            kind: 'progressive-text',
            id: 'opening-lines',
            title,
            illustrative: true,
            source: 'StageMind Cartridge Studio',
            steps: ['Curiosity', 'Connection', 'StageMind'],
          },
        ],
      },
    ],
    briefing: '',
    directorNotes: '',
    media: [],
    references: [],
    studio: defaultStudioConfig(),
  };
}

export function createStudioService(options: {
  productionsDir: string;
  studioDir: string;
  runtime: ProductionRuntime;
  now?: () => number;
  random?: (size: number) => Buffer;
}): StudioService {
  const now = options.now ?? Date.now;
  const random = options.random ?? randomBytes;
  const draftsRoot = join(options.studioDir, 'drafts');
  const exportsRoot = join(options.studioDir, 'export-staging');
  const importsRoot = join(options.studioDir, 'imports');

  const draftDir = (draftId: string) => join(draftsRoot, draftId);
  const draftFile = (draftId: string) => join(draftDir(draftId), 'draft.json');
  const draftAssetsRoot = (draftId: string) => join(draftDir(draftId), 'assets');
  const validDraftId = (value: string) => /^[a-f0-9]{12,32}$/.test(value);

  const readDraftRecord = async (draftId: string): Promise<StudioDraft | null> => {
    if (!validDraftId(draftId)) return null;
    try {
      const parsed = JSON.parse(await readFile(draftFile(draftId), 'utf8')) as StudioDraft;
      if (!parsed || parsed.schemaVersion !== STUDIO_DRAFT_SCHEMA_VERSION || parsed.draftId !== draftId) return null;
      if (!parsed.history) parsed.history = [];
      if (!parsed.undo) parsed.undo = [];
      if (!parsed.redo) parsed.redo = [];
      return parsed;
    } catch {
      return null;
    }
  };

  const writeDraftRecord = async (draft: StudioDraft): Promise<void> => {
    await mkdir(draftDir(draft.draftId), { recursive: true, mode: 0o700 });
    const path = draftFile(draft.draftId);
    const temp = `${path}.tmp-${process.pid}-${random(4).toString('hex')}`;
    await writeFile(temp, `${JSON.stringify(draft, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    await rename(temp, path);
  };

  const recordAsset = async (root: string, path: string, manifest: Record<string, unknown>, declaredSet: Set<string>): Promise<StudioAssetRecord | null> => {
    const safe = safeAssetPath(path);
    if (!safe) return null;
    const full = resolve(root, safe);
    if (full !== resolve(root) && !full.startsWith(resolve(root) + sep)) return null;
    try {
      const info = await stat(full);
      if (!info.isFile()) return null;
      const buffer = await readFile(full);
      const declared = declaredSet.has(safe);
      const refs = declaredManifestFiles(manifest);
      const category: StudioAssetRecord['category'] = refs.audio.includes(safe)
        ? 'audio'
        : refs.narration.includes(safe)
          ? 'narration'
          : refs.media.includes(safe)
            ? 'media'
            : refs.references.includes(safe)
              ? 'reference'
              : 'unreferenced';
      return {
        path: safe,
        kind: kindOfFile(safe),
        contentType: contentTypeOf(safe),
        bytes: info.size,
        sha256: sha256(buffer),
        declared,
        category,
      };
    } catch {
      return null;
    }
  };

  const reportAssets = async (manifest: Record<string, unknown>, root: string): Promise<StudioAssetReport> => {
    const declaredList = allDeclaredFiles(manifest);
    const declaredSet = new Set(declaredList);
    const files = await listFilesRecursive(root);
    for (const file of declaredList) {
      if (!files.includes(file) && safeAssetPath(file)) files.push(file);
    }
    const assets: StudioAssetRecord[] = [];
    for (const file of files.sort()) {
      const record = await recordAsset(root, file, manifest, declaredSet);
      if (record) assets.push(record);
    }
    const existing = new Set(assets.map((asset) => asset.path));
    const missing = declaredList
      .filter((file) => !existing.has(file))
      .map((file) => ({ path: file, kind: kindOfFile(file) }));
    const byHash = new Map<string, string[]>();
    for (const asset of assets) {
      const list = byHash.get(asset.sha256) ?? [];
      list.push(asset.path);
      byHash.set(asset.sha256, list);
    }
    const duplicates = [...byHash.entries()]
      .filter(([, paths]) => paths.length > 1)
      .map(([hash, paths]) => ({ sha256: hash, paths: paths.sort() }));
    const unreferenced = assets.filter((asset) => !asset.declared).map((asset) => asset.path);
    return {
      assets,
      declared: declaredList,
      missing,
      duplicates,
      unreferenced,
      totalBytes: assets.reduce((sum, asset) => sum + asset.bytes, 0),
      limits: { maxFileBytes: STUDIO_MAX_ASSET_BYTES, maxTotalBytes: STUDIO_MAX_TOTAL_ASSET_BYTES },
    };
  };

  const viewOf = (draft: StudioDraft): StudioDraftView => ({
    draft,
    manifest: draft.manifest,
    canUndo: draft.undo.length > 0,
    canRedo: draft.redo.length > 0,
    timeline: buildTimelineSchedule(draft.manifest),
  });

  const summarize = (draft: StudioDraft): StudioDraftSummary => {
    const scenes = Array.isArray(draft.manifest.scenes) ? draft.manifest.scenes.length : 0;
    const manifestRevision = typeof draft.manifest.revision === 'number' ? draft.manifest.revision : 0;
    return {
      draftId: draft.draftId,
      title: typeof draft.manifest.title === 'string' ? draft.manifest.title : draft.title,
      productionId: typeof draft.manifest.id === 'string' ? draft.manifest.id : 'draft',
      revision: draft.revision,
      manifestRevision,
      sceneCount: scenes,
      updatedAt: draft.updatedAt,
      ...(draft.published ? { published: draft.published } : {}),
      source: draft.source,
    };
  };

  const copySourceAssets = async (sourceRoot: string, manifest: Record<string, unknown>, targetRoot: string): Promise<void> => {
    for (const file of allDeclaredFiles(manifest)) {
      const safe = safeAssetPath(file);
      if (!safe) continue;
      const source = resolveProductionAsset(sourceRoot, safe);
      if (!source || !(await pathIsFile(source))) continue;
      const target = resolve(targetRoot, safe);
      if (!target.startsWith(resolve(targetRoot) + sep)) continue;
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await cp(source, target).catch(() => undefined);
    }
  };

  const createDraftRecord = async (
    input: {
      manifest: Record<string, unknown>;
      title?: string;
      source: StudioDraftSource;
      idHint?: string;
    },
  ): Promise<StudioDraft> => {
    const draftId = random(8).toString('hex');
    const createdAt = now();
    const title = input.title ?? (typeof input.manifest.title === 'string' && input.manifest.title.trim() ? input.manifest.title.trim() : 'Untitled Studio draft');
    const draft: StudioDraft = {
      schemaVersion: STUDIO_DRAFT_SCHEMA_VERSION,
      draftId,
      title,
      source: input.source,
      manifest: cloneJson(input.manifest),
      createdAt,
      updatedAt: createdAt,
      revision: 0,
      autosavedAt: createdAt,
      history: [{ id: random(4).toString('hex'), revision: 0, label: 'Draft created', at: createdAt, manifest: cloneJson(input.manifest) }],
      undo: [],
      redo: [],
    };
    await mkdir(draftAssetsRoot(draftId), { recursive: true, mode: 0o700 });
    await writeDraftRecord(draft);
    return draft;
  };

  const listDrafts: StudioService['listDrafts'] = async () => {
    let entries;
    try {
      entries = await readdir(draftsRoot, { withFileTypes: true });
    } catch {
      return [];
    }
    const out: StudioDraftSummary[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !validDraftId(entry.name)) continue;
      const draft = await readDraftRecord(entry.name);
      if (draft) out.push(summarize(draft));
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  };

  const createDraft: StudioService['createDraft'] = async (input) => {
    let manifest = input.manifest ? cloneJson(input.manifest) : null;
    if (!manifest) {
      const id = typeof input.id === 'string' && ID_PATTERN.test(input.id) ? input.id : `studio-draft-${random(3).toString('hex')}`;
      const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 120) : 'Untitled Studio presentation';
      manifest = defaultNewManifest(id, title);
    } else if (typeof manifest.id !== 'string' || !ID_PATTERN.test(manifest.id)) {
      manifest.id = typeof input.id === 'string' && ID_PATTERN.test(input.id) ? input.id : `studio-draft-${random(3).toString('hex')}`;
    }
    if (typeof manifest.revision !== 'number' || !Number.isInteger(manifest.revision) || manifest.revision < 1) manifest.revision = 1;
    if (typeof manifest.title !== 'string') manifest.title = input.title ?? 'Untitled Studio presentation';
    const draft = await createDraftRecord({
      manifest,
      title: input.title,
      source: { kind: 'new', productionId: String(manifest.id), revision: Number(manifest.revision) },
    });
    return draft;
  };

  const createFromProduction: StudioService['createFromProduction'] = async (id) => {
    if (!ID_PATTERN.test(id)) return { ok: false, error: 'Invalid production id.' };
    const sourceRoot = join(options.productionsDir, id);
    let manifest: Record<string, unknown>;
    try {
      const parsed = JSON.parse(await readFile(join(sourceRoot, 'production.json'), 'utf8')) as unknown;
      if (!isPlainObject(parsed)) return { ok: false, error: 'Production manifest is not an object.' };
      manifest = parsed;
    } catch {
      return { ok: false, error: 'Production manifest is missing or unreadable.' };
    }
    if (typeof manifest.id !== 'string' || typeof manifest.revision !== 'number') {
      return { ok: false, error: 'Production manifest is missing id or revision.' };
    }
    const draft = await createDraftRecord({
      manifest,
      source: { kind: 'production', productionId: id, revision: Number(manifest.revision) },
    });
    await copySourceAssets(sourceRoot, manifest, draftAssetsRoot(draft.draftId));
    await writeDraftRecord(draft);
    return { ok: true, draft };
  };

  const importCartridge: StudioService['importCartridge'] = async (buffer) => {
    if (!buffer || buffer.length === 0) return { ok: false, findings: [{ code: 'studio.import.failed', message: 'The cartridge upload is empty.' }] };
    const tempRoot = join(importsRoot, random(6).toString('hex'));
    try {
      const importer = createCartridgeService({ productionsDir: tempRoot, runtime: options.runtime });
      const preview = await importer.previewBuffer(buffer);
      if (!preview.ok) return { ok: false, findings: preview.findings };
      const originalId = preview.preview.summary.id;
      const tempId = `studio-import-${random(4).toString('hex')}`;
      const installed = await importer.install(preview.preview.previewId, { conflict: 'new-id', newId: tempId });
      if (!installed.ok) return { ok: false, findings: installed.findings };
      const installedDir = installed.installed.directory;
      const manifest = JSON.parse(await readFile(join(installedDir, 'production.json'), 'utf8')) as Record<string, unknown>;
      manifest.id = originalId;
      const draft = await createDraftRecord({
        manifest,
        source: { kind: 'import', productionId: originalId, revision: Number(manifest.revision ?? 1), cartridge: `${originalId}.stagemind` },
      });
      const targetRoot = draftAssetsRoot(draft.draftId);
      for (const file of allDeclaredFiles(manifest)) {
        const safe = safeAssetPath(file);
        if (!safe) continue;
        const source = resolveProductionAsset(installedDir, safe);
        if (!source || !(await pathIsFile(source))) continue;
        const target = resolve(targetRoot, safe);
        if (!target.startsWith(resolve(targetRoot) + sep)) continue;
        await mkdir(dirname(target), { recursive: true, mode: 0o700 });
        await cp(source, target).catch(() => undefined);
      }
      await writeDraftRecord(draft);
      return { ok: true, draft, warnings: preview.preview.warnings };
    } catch (error) {
      return { ok: false, findings: [{ code: 'studio.import.failed', message: `Import failed: ${(error as Error).message}` }] };
    } finally {
      await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
    }
  };

  const read: StudioService['read'] = async (draftId) => {
    const draft = await readDraftRecord(draftId);
    if (!draft) return null;
    return viewOf(draft);
  };

  const audioContextFromManifest = (manifest: Record<string, unknown>) => {
    const ids = new Set<string>();
    if (isPlainObject(manifest.audio) && Array.isArray(manifest.audio.assets)) {
      for (const entry of manifest.audio.assets) {
        if (isPlainObject(entry) && typeof entry.id === 'string') ids.add(entry.id);
      }
    }
    return { audioAssetIds: ids };
  };

  const preflightDraftManifest = async (draftId: string, manifest: Record<string, unknown>) => {
    const assetsRoot = draftAssetsRoot(draftId);
    const preflight = await preflightProduction(manifest, assetsRoot, {
      exists: async (file) => {
        const target = resolveProductionAsset(assetsRoot, file);
        return target ? pathIsFile(target) : false;
      },
    });
    const report = await reportAssets(manifest, assetsRoot);
    return { preflight, report };
  };

  const graphFindingsToReport = (entries: NodeGraphFinding[]): Array<{ code: string; message: string }> =>
    entries.map((entry) => ({ code: entry.code, message: entry.message }));

  const persistDraftManifest = async (
    draft: StudioDraft,
    next: Record<string, unknown>,
    options: { label: string; autosave?: boolean },
  ): Promise<StudioDraftView> => {
    draft.undo.push({ label: options.label, at: now(), manifest: cloneJson(draft.manifest) });
    if (draft.undo.length > STUDIO_MAX_UNDO) draft.undo.splice(0, draft.undo.length - STUDIO_MAX_UNDO);
    draft.redo = [];
    draft.manifest = next;
    draft.title = typeof next.title === 'string' && next.title.trim() ? next.title.trim() : draft.title;
    draft.revision += 1;
    draft.updatedAt = now();
    if (options.autosave) draft.autosavedAt = draft.updatedAt;
    draft.history.push({
      id: random(4).toString('hex'),
      revision: draft.revision,
      label: options.label,
      at: draft.updatedAt,
      manifest: cloneJson(next),
    });
    if (draft.history.length > STUDIO_MAX_HISTORY) draft.history.splice(0, draft.history.length - STUDIO_MAX_HISTORY);
    await writeDraftRecord(draft);
    return viewOf(draft);
  };

  const save: StudioService['save'] = async (draftId, manifest, saveOptions = {}) => {
    const draft = await readDraftRecord(draftId);
    if (!draft) return { ok: false, error: 'Draft not found.', status: 404 };
    if (saveOptions.expectedRevision !== undefined && saveOptions.expectedRevision !== draft.revision) {
      return { ok: false, conflict: true, error: `Draft revision is ${draft.revision}, not ${saveOptions.expectedRevision}. Reload before saving.`, status: 409 };
    }
    if (!isPlainObject(manifest)) return { ok: false, error: 'Manifest must be a JSON object.', status: 400 };
    const serialized = JSON.stringify(manifest);
    if (Buffer.byteLength(serialized, 'utf8') > STUDIO_MAX_MANIFEST_BYTES) {
      return { ok: false, error: 'Manifest exceeds the 1 MiB Studio limit.', status: 413 };
    }
    const next = cloneJson(manifest);
    const existingGraph = draft.manifest.nodeGraph;
    const incomingGraph = next.nodeGraph;
    let savedManifest = next;

    if (existingGraph !== undefined && incomingGraph === undefined) {
      return {
        ok: false,
        error: 'Graph-enabled drafts keep their node graph. Edit it in Node Composer instead of silently removing it.',
        status: 409,
        findings: [{ code: 'graph.required', message: 'A graph-enabled draft cannot drop nodeGraph through a generic manifest save.' }],
      };
    }
    if (incomingGraph !== undefined) {
      const context = audioContextFromManifest(next);
      const graphChecked = validateNodeGraph(incomingGraph, context);
      if (!graphChecked.ok || !graphChecked.graph) {
        return {
          ok: false,
          error: 'Node graph validation failed; nothing was saved.',
          status: 422,
          findings: graphFindingsToReport(graphChecked.findings),
        };
      }
      if (existingGraph !== undefined) {
        const sameGraph = nodeGraphStableKey(incomingGraph) === nodeGraphStableKey(existingGraph);
        const incomingOwned = nodeGraphOwnedSnapshot(next, existingGraph);
        const existingOwned = nodeGraphOwnedSnapshot(draft.manifest, existingGraph);
        if (incomingOwned !== existingOwned) {
          return {
            ok: false,
            error: sameGraph
              ? 'Graph-owned production fields cannot be edited through the scene or timeline editors; edit the node graph instead.'
              : 'Graph changes must be accompanied by the graph editor; graph-owned fields are regenerated by compilation.',
            status: 409,
            findings: [{
              code: 'graph.owned_field',
              message: 'Scenes, cues, remote layout, generated visuals, graph audio assignments/cues and graph scene settings are owned by Node Composer and recompiled from the graph.',
            }],
          };
        }
      }
      const compiled = compileNodeGraph(graphChecked.graph, next, { context, previousGraph: existingGraph });
      if (!compiled.ok || !compiled.manifest) {
        return {
          ok: false,
          error: 'Node graph compilation failed; nothing was saved.',
          status: 422,
          findings: graphFindingsToReport(compiled.findings),
        };
      }
      const { preflight, report } = await preflightDraftManifest(draftId, compiled.manifest);
      if (!preflight.ok || report.missing.length > 0) {
        const findings = [
          ...preflight.findings.map((entry) => ({ code: entry.code, message: entry.message })),
          ...report.missing.map((entry) => ({ code: 'asset.missing', message: `Declared asset is missing: ${entry.path}` })),
        ];
        return { ok: false, error: 'Compiled node graph failed production preflight; nothing was saved.', status: 422, findings };
      }
      const consistency = validateNodeGraphCompilation(compiled.manifest, compiled.manifest.nodeGraph);
      if (consistency.length > 0) {
        return {
          ok: false,
          error: 'Compiled node graph did not match its production fields; nothing was saved.',
          status: 422,
          findings: graphFindingsToReport(consistency),
        };
      }
      savedManifest = compiled.manifest;
    }
    const serializedSaved = JSON.stringify(savedManifest);
    if (Buffer.byteLength(serializedSaved, 'utf8') > STUDIO_MAX_MANIFEST_BYTES) {
      return { ok: false, error: 'Manifest exceeds the 1 MiB Studio limit.', status: 413 };
    }
    const view = await persistDraftManifest(draft, savedManifest, {
      label: saveOptions.label ?? (saveOptions.autosave ? 'Autosave' : 'Edit draft'),
      ...(saveOptions.autosave ? { autosave: true } : {}),
    });
    return { ok: true, view };
  };

  const undo: StudioService['undo'] = async (draftId, expectedRevision) => {
    const draft = await readDraftRecord(draftId);
    if (!draft) return { ok: false, error: 'Draft not found.' };
    if (expectedRevision !== undefined && expectedRevision !== draft.revision) {
      return { ok: false, conflict: true, error: `Draft revision is ${draft.revision}, not ${expectedRevision}.` };
    }
    const entry = draft.undo.pop();
    if (!entry) return { ok: false, error: 'Nothing to undo.' };
    draft.redo.push({ label: entry.label, at: now(), manifest: cloneJson(draft.manifest) });
    draft.manifest = cloneJson(entry.manifest);
    draft.revision += 1;
    draft.updatedAt = now();
    draft.history.push({ id: random(4).toString('hex'), revision: draft.revision, label: `Undo: ${entry.label}`, at: draft.updatedAt, manifest: cloneJson(draft.manifest) });
    if (draft.history.length > STUDIO_MAX_HISTORY) draft.history.splice(0, draft.history.length - STUDIO_MAX_HISTORY);
    await writeDraftRecord(draft);
    return { ok: true, view: viewOf(draft) };
  };

  const redo: StudioService['redo'] = async (draftId, expectedRevision) => {
    const draft = await readDraftRecord(draftId);
    if (!draft) return { ok: false, error: 'Draft not found.' };
    if (expectedRevision !== undefined && expectedRevision !== draft.revision) {
      return { ok: false, conflict: true, error: `Draft revision is ${draft.revision}, not ${expectedRevision}.` };
    }
    const entry = draft.redo.pop();
    if (!entry) return { ok: false, error: 'Nothing to redo.' };
    draft.undo.push({ label: entry.label, at: now(), manifest: cloneJson(draft.manifest) });
    draft.manifest = cloneJson(entry.manifest);
    draft.revision += 1;
    draft.updatedAt = now();
    draft.history.push({ id: random(4).toString('hex'), revision: draft.revision, label: `Redo: ${entry.label}`, at: draft.updatedAt, manifest: cloneJson(draft.manifest) });
    if (draft.history.length > STUDIO_MAX_HISTORY) draft.history.splice(0, draft.history.length - STUDIO_MAX_HISTORY);
    await writeDraftRecord(draft);
    return { ok: true, view: viewOf(draft) };
  };

  const history: StudioService['history'] = async (draftId) => {
    const draft = await readDraftRecord(draftId);
    if (!draft) return [];
    return [...draft.history].reverse();
  };

  const restoreHistory: StudioService['restoreHistory'] = async (draftId, entryId, expectedRevision) => {
    const draft = await readDraftRecord(draftId);
    if (!draft) return { ok: false, error: 'Draft not found.' };
    if (expectedRevision !== undefined && expectedRevision !== draft.revision) {
      return { ok: false, conflict: true, error: `Draft revision is ${draft.revision}, not ${expectedRevision}.` };
    }
    const entry = draft.history.find((candidate) => candidate.id === entryId);
    if (!entry) return { ok: false, error: 'History entry not found.' };
    draft.undo.push({ label: `Restore: ${entry.label}`, at: now(), manifest: cloneJson(draft.manifest) });
    draft.redo = [];
    draft.manifest = cloneJson(entry.manifest);
    draft.revision += 1;
    draft.updatedAt = now();
    draft.history.push({ id: random(4).toString('hex'), revision: draft.revision, label: `Restore: ${entry.label}`, at: draft.updatedAt, manifest: cloneJson(draft.manifest) });
    if (draft.history.length > STUDIO_MAX_HISTORY) draft.history.splice(0, draft.history.length - STUDIO_MAX_HISTORY);
    await writeDraftRecord(draft);
    return { ok: true, view: viewOf(draft) };
  };

  const validateDraft = async (draft: StudioDraft): Promise<StudioValidateResult> => {
    const assetsRoot = draftAssetsRoot(draft.draftId);
    const preflight = await preflightProduction(draft.manifest, assetsRoot, {
      exists: async (file) => {
        const target = resolveProductionAsset(assetsRoot, file);
        return target ? pathIsFile(target) : false;
      },
    });
    const report = await reportAssets(draft.manifest, assetsRoot);
    const studioFindings: Array<{ code: string; message: string }> = [];
    for (const missing of report.missing) {
      studioFindings.push({ code: 'asset.missing', message: `Declared asset is missing: ${missing.path}` });
    }
    for (const duplicate of report.duplicates) {
      studioFindings.push({ code: 'asset.duplicate', message: `Duplicate asset content: ${duplicate.paths.join(', ')}` });
    }
    const findings: Finding[] = [...preflight.findings];
    return {
      ok: preflight.ok && report.missing.length === 0,
      findings,
      ...(preflight.production ? { production: preflight.production } : {}),
      studioFindings,
      assets: report,
    };
  };

  const validate: StudioService['validate'] = async (draftId) => {
    const draft = await readDraftRecord(draftId);
    if (!draft) return { ok: false, error: 'Draft not found.' };
    return { ok: true, result: await validateDraft(draft) };
  };

  const readGraph: StudioService['readGraph'] = async (draftId) => {
    const draft = await readDraftRecord(draftId);
    if (!draft) return { ok: false, error: 'Draft not found.' };
    if (draft.manifest.nodeGraph === undefined) return { ok: true, view: { present: false, findings: [] } };
    const context = audioContextFromManifest(draft.manifest);
    const checked = validateNodeGraph(draft.manifest.nodeGraph, context);
    const graphFindings: NodeGraphFinding[] = [...checked.findings];
    let compiled: Record<string, unknown> | undefined;
    if (checked.ok && checked.graph) {
      const compiledResult = compileNodeGraph(checked.graph, draft.manifest, { context, previousGraph: checked.graph });
      if (compiledResult.ok && compiledResult.manifest) {
        compiled = compiledResult.manifest;
        graphFindings.push(...validateNodeGraphCompilation(draft.manifest, checked.graph));
      } else {
        graphFindings.push(...compiledResult.findings);
      }
    }
    return {
      ok: true,
      view: {
        present: true,
        graph: draft.manifest.nodeGraph,
        findings: graphFindings,
        ...(compiled ? { compiled } : {}),
      },
    };
  };

  const validateGraph: StudioService['validateGraph'] = async (draftId, input = {}) => {
    const draft = await readDraftRecord(draftId);
    if (!draft) return { ok: false, error: 'Draft not found.' };
    const graphInput = input.graph !== undefined ? input.graph : draft.manifest.nodeGraph;
    if (graphInput === undefined) {
      return { ok: true, result: { present: false, ok: false, findings: [], preflightFindings: [] } };
    }
    const context = audioContextFromManifest(draft.manifest);
    const checked = validateNodeGraph(graphInput, context);
    if (!checked.ok || !checked.graph) {
      return {
        ok: true,
        result: { present: true, ok: false, findings: checked.findings, preflightFindings: [] },
      };
    }
    const compiledResult = compileNodeGraph(checked.graph, draft.manifest, {
      context,
      previousGraph: draft.manifest.nodeGraph,
    });
    if (!compiledResult.ok || !compiledResult.manifest) {
      return {
        ok: true,
        result: { present: true, ok: false, findings: compiledResult.findings, preflightFindings: [] },
      };
    }
    const { preflight, report } = await preflightDraftManifest(draftId, compiledResult.manifest);
    const preflightFindings = [
      ...preflight.findings.map((entry) => ({ code: entry.code, message: entry.message })),
      ...report.missing.map((entry) => ({ code: 'asset.missing', message: `Declared asset is missing: ${entry.path}` })),
    ];
    const graphFindings = validateNodeGraphCompilation(compiledResult.manifest, checked.graph);
    return {
      ok: true,
      result: {
        present: true,
        ok: graphFindings.length === 0 && preflightFindings.length === 0,
        findings: graphFindings,
        preflightFindings,
        graph: checked.graph,
        compiled: compiledResult.manifest,
      },
    };
  };

  const compileGraph: StudioService['compileGraph'] = async (draftId, graph, graphOptions = {}) => {
    const draft = await readDraftRecord(draftId);
    if (!draft) return { ok: false, error: 'Draft not found.', findings: [], status: 404 };
    if (graphOptions.expectedRevision !== undefined && graphOptions.expectedRevision !== draft.revision) {
      return {
        ok: false,
        conflict: true,
        error: `Draft revision is ${draft.revision}, not ${graphOptions.expectedRevision}. Reload before saving.`,
        findings: [{ code: 'draft.conflict', message: `Draft revision is ${draft.revision}, not ${graphOptions.expectedRevision}.` }],
        status: 409,
      };
    }
    if (!isPlainObject(graph)) {
      return {
        ok: false,
        error: 'Graph must be a JSON object.',
        findings: [{ code: 'graph.invalid', message: 'Node graph must be an object.' }],
        status: 400,
      };
    }
    // Merge permitted non-graph-owned edits from an optional client manifest snapshot
    // onto the authoritative disk manifest while keeping graph-owned fields and
    // server-managed asset lists strictly controlled by the server and graph compiler.
    const mergeNonGraphManifest = (
      diskManifest: Record<string, unknown>,
      incomingManifest: Record<string, unknown>,
    ): Record<string, unknown> => {
      const merged = cloneJson(incomingManifest);
      // Always restore graph-owned and disk-asset-owned fields from disk before compiling
      // so a client cannot override compiled scenes, cues, remoteLayout, graph visuals,
      // graph audio cues/assignments, or forge disk asset lists through compile.
      const graphOwnedTopKeys = ['scenes', 'cues', 'remoteLayout', 'nodeGraph', 'visuals', 'media', 'references', 'revision'] as const;
      for (const key of graphOwnedTopKeys) {
        if (diskManifest[key] !== undefined) merged[key] = cloneJson(diskManifest[key]);
        else delete merged[key];
      }
      if (isPlainObject(diskManifest.audio) || isPlainObject(incomingManifest.audio)) {
        const diskAudio = isPlainObject(diskManifest.audio) ? cloneJson(diskManifest.audio) : {};
        const incomingAudio = isPlainObject(incomingManifest.audio) ? cloneJson(incomingManifest.audio) : {};
        // Preserve non-graph audio settings (mixer, presets, transitions) while keeping
        // disk assets and graph-owned scene/cue definitions authoritative from disk.
        const nextAudio: Record<string, unknown> = { ...incomingAudio, ...diskAudio };
        if (incomingAudio.mixer !== undefined) nextAudio.mixer = incomingAudio.mixer;
        if (incomingAudio.presets !== undefined) nextAudio.presets = incomingAudio.presets;
        if (incomingAudio.transitions !== undefined) nextAudio.transitions = incomingAudio.transitions;
        merged.audio = nextAudio;
      }
      if (isPlainObject(diskManifest.studio) || isPlainObject(incomingManifest.studio)) {
        const diskStudio = isPlainObject(diskManifest.studio) ? cloneJson(diskManifest.studio) : {};
        const incomingStudio = isPlainObject(incomingManifest.studio) ? cloneJson(incomingManifest.studio) : {};
        const nextStudio: Record<string, unknown> = { ...diskStudio, ...incomingStudio };
        // Keep studio.scenes (graph-owned world/duration/advance settings) from disk so
        // compileNodeGraph remains the sole authority over compiled scene settings.
        if (diskStudio.scenes !== undefined) nextStudio.scenes = diskStudio.scenes;
        else delete nextStudio.scenes;
        merged.studio = nextStudio;
      }
      return merged;
    };

    let baseManifest = cloneJson(draft.manifest);
    if (graphOptions.manifest !== undefined) {
      if (!isPlainObject(graphOptions.manifest)) {
        return {
          ok: false,
          error: 'Manifest snapshot must be a JSON object.',
          findings: [{ code: 'manifest.invalid', message: 'Manifest snapshot must be a JSON object.' }],
          status: 400,
        };
      }
      if (Buffer.byteLength(JSON.stringify(graphOptions.manifest), 'utf8') > STUDIO_MAX_MANIFEST_BYTES) {
        return {
          ok: false,
          error: 'Manifest exceeds the 1 MiB Studio limit; nothing was saved.',
          findings: [{ code: 'manifest.too_large', message: 'Manifest exceeds the Studio manifest limit.' }],
          status: 413,
        };
      }
      baseManifest = mergeNonGraphManifest(draft.manifest, graphOptions.manifest);
    }

    const effectiveId = graphOptions.id !== undefined ? graphOptions.id : (graphOptions.manifest !== undefined ? baseManifest.id : undefined);
    if (effectiveId !== undefined) {
      const nextId = typeof effectiveId === 'string' ? effectiveId.trim() : '';
      if (!ID_PATTERN.test(nextId)) {
        return {
          ok: false,
          error: 'Production ID is invalid; nothing was saved.',
          findings: [{ code: 'manifest.invalid_id', message: `Production ID "${nextId}" must match ${ID_PATTERN.source}.` }],
          status: 422,
        };
      }
      baseManifest.id = nextId;
    }
    const effectiveTitle = graphOptions.title !== undefined ? graphOptions.title : (graphOptions.manifest !== undefined ? baseManifest.title : undefined);
    if (effectiveTitle !== undefined) {
      const nextTitle = typeof effectiveTitle === 'string' ? effectiveTitle.trim() : '';
      if (!nextTitle || nextTitle.includes('\0') || nextTitle.length > 160) {
        return {
          ok: false,
          error: 'Show title must be a non-empty string up to 160 characters; nothing was saved.',
          findings: [{ code: 'manifest.invalid_title', message: 'Show title must be 1–160 characters with no null bytes.' }],
          status: 422,
        };
      }
      baseManifest.title = nextTitle;
    }
    const context = audioContextFromManifest(baseManifest);
    const checked = validateNodeGraph(graph, context);
    if (!checked.ok || !checked.graph) {
      return {
        ok: false,
        error: 'Node graph validation failed; nothing was saved.',
        findings: graphFindingsToReport(checked.findings),
        status: 422,
      };
    }
    const compiledResult = compileNodeGraph(checked.graph, baseManifest, {
      context,
      previousGraph: draft.manifest.nodeGraph,
    });
    if (!compiledResult.ok || !compiledResult.manifest) {
      return {
        ok: false,
        error: 'Node graph compilation failed; nothing was saved.',
        findings: graphFindingsToReport(compiledResult.findings),
        status: 422,
      };
    }
    const { preflight, report } = await preflightDraftManifest(draftId, compiledResult.manifest);
    if (!preflight.ok || report.missing.length > 0) {
      const findings = [
        ...preflight.findings.map((entry) => ({ code: entry.code, message: entry.message })),
        ...report.missing.map((entry) => ({ code: 'asset.missing', message: `Declared asset is missing: ${entry.path}` })),
      ];
      return { ok: false, error: 'Compiled node graph failed production preflight; nothing was saved.', findings, status: 422 };
    }
    const consistency = validateNodeGraphCompilation(compiledResult.manifest, checked.graph);
    if (consistency.length > 0) {
      return {
        ok: false,
        error: 'Compiled node graph did not match its production fields; nothing was saved.',
        findings: graphFindingsToReport(consistency),
        status: 422,
      };
    }
    const serialized = JSON.stringify(compiledResult.manifest);
    if (Buffer.byteLength(serialized, 'utf8') > STUDIO_MAX_MANIFEST_BYTES) {
      return {
        ok: false,
        error: 'Compiled graph exceeds the 1 MiB Studio manifest limit; nothing was saved.',
        findings: [{ code: 'graph.too_large', message: 'Compiled manifest exceeds the Studio manifest limit.' }],
        status: 413,
      };
    }
    const view = await persistDraftManifest(draft, compiledResult.manifest, { label: 'Compile node graph' });
    return { ok: true, view, graph: checked.graph, findings: [] };
  };

  const copyAssetsToStaging = async (draft: StudioDraft, targetRoot: string, manifest: Record<string, unknown>): Promise<void> => {
    const sourceRoot = draftAssetsRoot(draft.draftId);
    const declared = new Set(allDeclaredFiles(manifest));
    const files = await listFilesRecursive(sourceRoot);
    for (const file of files) {
      const safe = safeAssetPath(file);
      if (!safe) continue;
      if (!declared.has(safe) && !safe.startsWith('media/') && !safe.startsWith('references/')) continue;
      const source = resolve(sourceRoot, safe);
      const target = resolve(targetRoot, safe);
      if (!target.startsWith(resolve(targetRoot) + sep)) continue;
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await cp(source, target).catch(() => undefined);
    }
  };

  const publish: StudioService['publish'] = async (draftId, choices = {}) => {
    const draft = await readDraftRecord(draftId);
    if (!draft) return { ok: false, findings: [{ code: 'studio.not_found', message: 'Draft not found.' }], status: 404 };
    if (choices.expectedRevision !== undefined && choices.expectedRevision !== draft.revision) {
      return { ok: false, findings: [{ code: 'draft.conflict', message: `Draft revision is ${draft.revision}, not ${choices.expectedRevision}.` }], status: 409 };
    }
    const manifest = cloneJson(draft.manifest);
    const targetId = typeof choices.newId === 'string' && choices.newId
      ? choices.newId
      : typeof choices.targetId === 'string' && choices.targetId
        ? choices.targetId
        : typeof manifest.id === 'string'
          ? manifest.id
          : '';
    if (!ID_PATTERN.test(targetId)) {
      return { ok: false, findings: [{ code: 'studio.invalid_id', message: 'Publish target id must match ' + ID_PATTERN.source + '.' }], status: 422 };
    }
    if (manifest.id !== targetId) manifest.id = targetId;

    const targetDir = join(options.productionsDir, targetId);
    const targetExists = await pathIsFile(join(targetDir, 'production.json'));
    if (options.runtime.active()?.id === targetId) {
      return {
        ok: false,
        findings: [{ code: 'conflict.active', message: `Production ${targetId} is active. Deactivate it or publish under a new id; Studio never alters the active show.` }],
        status: 409,
      };
    }
    if (targetExists && choices.confirmReplace !== true) {
      return {
        ok: false,
        findings: [{ code: 'conflict.exists', message: `Production ${targetId} already exists. Confirm replacement or publish as a new id.` }],
        status: 409,
      };
    }
    let installedRevision: number | null = null;
    if (targetExists) {
      try {
        const existing = JSON.parse(await readFile(join(targetDir, 'production.json'), 'utf8')) as { revision?: unknown };
        installedRevision = typeof existing.revision === 'number' && Number.isInteger(existing.revision) ? existing.revision : null;
      } catch {
        installedRevision = null;
      }
    }
    const currentRevision = typeof manifest.revision === 'number' && Number.isInteger(manifest.revision) ? manifest.revision : 0;
    if (targetExists && installedRevision !== null && currentRevision <= installedRevision) {
      manifest.revision = installedRevision + 1;
    } else if (currentRevision < 1) {
      manifest.revision = 1;
    }

    const staged = await preflightProduction(manifest, draftAssetsRoot(draft.draftId), {
      exists: async (file) => {
        const target = resolveProductionAsset(draftAssetsRoot(draft.draftId), file);
        return target ? pathIsFile(target) : false;
      },
    });
    if (!staged.ok || !staged.production) {
      return {
        ok: false,
        findings: staged.findings.map((finding) => ({ code: finding.code, message: finding.message })),
        status: 422,
      };
    }
    const report = await reportAssets(manifest, draftAssetsRoot(draft.draftId));
    if (report.missing.length > 0) {
      return {
        ok: false,
        findings: report.missing.map((missing) => ({ code: 'asset.missing', message: `Declared asset is missing: ${missing.path}` })),
        status: 422,
      };
    }

    const stagingDir = join(options.productionsDir, '.studio-staging', `${targetId}-${now()}-${random(4).toString('hex')}`);
    const backup = join(options.productionsDir, '.backups', `${targetId}-${now()}-${random(4).toString('hex')}`);
    let movedExisting = false;
    try {
      await mkdir(stagingDir, { recursive: true, mode: 0o700 });
      await writeFile(join(stagingDir, 'production.json'), `${JSON.stringify(manifest, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      await copyAssetsToStaging(draft, stagingDir, manifest);
      await mkdir(dirname(targetDir), { recursive: true, mode: 0o700 });
      if (targetExists) {
        await mkdir(dirname(backup), { recursive: true, mode: 0o700 });
        await rename(targetDir, backup);
        movedExisting = true;
      }
      await rename(stagingDir, targetDir);
      draft.manifest = manifest;
      draft.revision += 1;
      draft.updatedAt = now();
      draft.published = { productionId: targetId, revision: Number(manifest.revision), at: draft.updatedAt };
      draft.history.push({
        id: random(4).toString('hex'),
        revision: draft.revision,
        label: `Published ${targetId}@${manifest.revision}`,
        at: draft.updatedAt,
        manifest: cloneJson(manifest),
      });
      if (draft.history.length > STUDIO_MAX_HISTORY) draft.history.splice(0, draft.history.length - STUDIO_MAX_HISTORY);
      await writeDraftRecord(draft);
      return {
        ok: true,
        installed: { id: targetId, revision: Number(manifest.revision), directory: targetDir },
        ...(movedExisting ? { backup } : {}),
        draft,
      };
    } catch (error) {
      if (movedExisting) await rename(backup, targetDir).catch(() => undefined);
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
      return { ok: false, findings: [{ code: 'studio.publish_failed', message: `Publish failed: ${(error as Error).message}` }], status: 500 };
    }
  };

  const exportDraft: StudioService['exportDraft'] = async (draftId, includePrivate) => {
    const draft = await readDraftRecord(draftId);
    if (!draft) return { ok: false, findings: [{ code: 'studio.not_found', message: 'Draft not found.' }] };
    const manifest = cloneJson(draft.manifest);
    const id = typeof manifest.id === 'string' && ID_PATTERN.test(manifest.id) ? manifest.id : '';
    if (!id) return { ok: false, findings: [{ code: 'studio.invalid_id', message: 'Draft id is invalid.' }] };
    if (typeof manifest.revision !== 'number' || !Number.isInteger(manifest.revision) || manifest.revision < 1) manifest.revision = 1;
    const checked = await validateDraft(draft);
    if (!checked.ok) {
      return {
        ok: false,
        findings: [
          ...checked.findings.map((finding) => ({ code: finding.code, message: finding.message })),
          ...checked.studioFindings,
        ],
      };
    }
    const exportRoot = join(exportsRoot, random(6).toString('hex'));
    const projectDir = join(exportRoot, id);
    let result: ExportResult | { ok: false; findings: Array<{ code: string; message: string }> };
    try {
      await mkdir(projectDir, { recursive: true, mode: 0o700 });
      await writeFile(join(projectDir, 'production.json'), `${JSON.stringify(manifest, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      await copyAssetsToStaging(draft, projectDir, manifest);
      const exporter = createCartridgeService({ productionsDir: exportRoot, runtime: options.runtime });
      result = await exporter.exportProduction(id, includePrivate);
    } catch (error) {
      result = { ok: false, findings: [{ code: 'export.failed', message: `Export failed: ${(error as Error).message}` }] };
    }
    await rm(exportRoot, { recursive: true, force: true }).catch(() => undefined);
    return result;
  };

  const duplicateDraft: StudioService['duplicateDraft'] = async (draftId, input) => {
    const source = await readDraftRecord(draftId);
    if (!source) return { ok: false, error: 'Draft not found.' };
    if (!ID_PATTERN.test(input.newId)) return { ok: false, error: 'New id must match ' + ID_PATTERN.source + '.' };
    const manifest = cloneJson(source.manifest);
    manifest.id = input.newId;
    manifest.revision = 1;
    if (typeof input.title === 'string' && input.title.trim()) manifest.title = input.title.trim().slice(0, 120);
    const draft = await createDraftRecord({
      manifest,
      title: typeof manifest.title === 'string' ? manifest.title : undefined,
      source: { kind: 'production', productionId: input.newId, revision: 1 },
    });
    const sourceRoot = draftAssetsRoot(source.draftId);
    const targetRoot = draftAssetsRoot(draft.draftId);
    for (const file of await listFilesRecursive(sourceRoot)) {
      const safe = safeAssetPath(file);
      if (!safe) continue;
      const target = resolve(targetRoot, safe);
      if (!target.startsWith(resolve(targetRoot) + sep)) continue;
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await cp(resolve(sourceRoot, safe), target).catch(() => undefined);
    }
    return { ok: true, draft };
  };

  const deleteDraft: StudioService['deleteDraft'] = async (draftId) => {
    if (!validDraftId(draftId)) return { ok: false };
    await rm(draftDir(draftId), { recursive: true, force: true }).catch(() => undefined);
    return { ok: true };
  };

  const assets: StudioService['assets'] = async (draftId) => {
    const draft = await readDraftRecord(draftId);
    if (!draft) return { ok: false, error: 'Draft not found.' };
    return { ok: true, report: await reportAssets(draft.manifest, draftAssetsRoot(draftId)) };
  };

  const uniqueAssetPath = async (root: string, folder: string, filename: string): Promise<string | null> => {
    const safe = filename.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^[.-]+/, '');
    if (!SAFE_FILENAME.test(safe)) return null;
    const ext = extname(safe).toLowerCase();
    if (!ASSET_EXTENSIONS.has(ext)) return null;
    const stem = safe.slice(0, safe.length - ext.length);
    let candidate = `${folder}/${safe}`;
    let counter = 2;
    while (await pathIsFile(resolve(root, candidate))) {
      candidate = `${folder}/${stem}-${counter}${ext}`;
      counter += 1;
      if (counter > 999) return null;
    }
    return safeAssetPath(candidate);
  };

  const importAsset: StudioService['importAsset'] = async (draftId, input) => {
    const draft = await readDraftRecord(draftId);
    if (!draft) return { ok: false, error: 'Draft not found.', status: 404 };
    const buffer = input.buffer;
    if (!buffer || buffer.length === 0) return { ok: false, error: 'The asset file is empty.', status: 400 };
    if (buffer.length > STUDIO_MAX_ASSET_BYTES) return { ok: false, error: 'The asset exceeds the 32 MiB limit.', status: 413 };
    const ext = extname(String(input.filename ?? '')).toLowerCase();
    if (!ASSET_EXTENSIONS.has(ext)) {
      return { ok: false, error: `Unsupported asset file type "${ext || '(none)'}".`, status: 415 };
    }
    const root = draftAssetsRoot(draftId);
    const report = await reportAssets(draft.manifest, root);
    if (report.totalBytes + buffer.length > STUDIO_MAX_TOTAL_ASSET_BYTES) {
      return { ok: false, error: 'Draft assets would exceed the 256 MiB total limit.', status: 413 };
    }
    const hash = sha256(buffer);
    const existing = report.assets.find((asset) => asset.sha256 === hash);
    if (existing) {
      return { ok: true, asset: existing, duplicate: true, duplicateOf: existing.path, draft };
    }
    const folder = input.kindHint === 'audio' || ext in AUDIO_TYPES
      ? 'media/audio'
      : input.kindHint === 'image' || ext in IMAGE_TYPES
        ? 'media/images'
        : input.kindHint === 'video' || ext in VIDEO_TYPES
          ? 'media/video'
          : 'references';
    const path = await uniqueAssetPath(root, folder, basename(String(input.filename)));
    if (!path) return { ok: false, error: 'Could not allocate a safe asset path.', status: 400 };
    const target = resolve(root, path);
    if (!target.startsWith(resolve(root) + sep)) return { ok: false, error: 'Asset path escapes the draft directory.', status: 400 };
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await writeFile(target, buffer, { mode: 0o600 });

    const manifest = cloneJson(draft.manifest);
    if (path.startsWith('media/')) {
      const media = Array.isArray(manifest.media) ? manifest.media.filter((entry): entry is string => typeof entry === 'string') : [];
      if (!media.includes(path)) media.push(path);
      manifest.media = media;
    } else if (path.startsWith('references/')) {
      const references = Array.isArray(manifest.references) ? manifest.references.filter((entry): entry is string => typeof entry === 'string') : [];
      if (!references.includes(path)) references.push(path);
      manifest.references = references;
    }
    if (ext in AUDIO_TYPES) {
      if (!isPlainObject(manifest.audio)) manifest.audio = { assets: [], presets: [], scenes: {}, cues: [] };
      const audio = manifest.audio as Record<string, unknown>;
      if (!Array.isArray(audio.assets)) audio.assets = [];
      const assetsList = audio.assets as Array<Record<string, unknown>>;
      const stem = basename(path, ext).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'audio';
      let assetId = stem.slice(0, 56);
      let suffix = 2;
      const existingIds = new Set(assetsList.map((entry) => (isPlainObject(entry) && typeof entry.id === 'string' ? entry.id : '')));
      while (existingIds.has(assetId)) {
        assetId = `${stem.slice(0, 52)}-${suffix}`;
        suffix += 1;
      }
      const kind = input.audioKind === 'sfx' || input.audioKind === 'narration' || input.audioKind === 'music'
        ? input.audioKind
        : /sfx|effect|chime|drop/i.test(stem)
          ? 'sfx'
          : /narrat|voice|speech/i.test(stem)
            ? 'narration'
            : 'music';
      assetsList.push({
        id: assetId,
        file: path,
        label: typeof input.label === 'string' && input.label.trim() ? input.label.trim().slice(0, 80) : basename(path).slice(0, 80),
        kind,
        loop: kind === 'music',
        volume: 0.7,
        license: 'Locally imported in Cartridge Studio',
      });
      audio.assets = assetsList;
      manifest.audio = audio;
    }
    draft.undo.push({ label: `Import asset ${basename(path)}`, at: now(), manifest: cloneJson(draft.manifest) });
    if (draft.undo.length > STUDIO_MAX_UNDO) draft.undo.splice(0, draft.undo.length - STUDIO_MAX_UNDO);
    draft.redo = [];
    draft.manifest = manifest;
    draft.revision += 1;
    draft.updatedAt = now();
    draft.history.push({
      id: random(4).toString('hex'),
      revision: draft.revision,
      label: `Import asset ${basename(path)}`,
      at: draft.updatedAt,
      manifest: cloneJson(manifest),
    });
    if (draft.history.length > STUDIO_MAX_HISTORY) draft.history.splice(0, draft.history.length - STUDIO_MAX_HISTORY);
    await writeDraftRecord(draft);
    const record = await recordAsset(root, path, draft.manifest, new Set(allDeclaredFiles(draft.manifest)));
    if (!record) return { ok: false, error: 'Imported asset could not be read back.', status: 500 };
    return { ok: true, asset: record, duplicate: false, draft };
  };

  const deleteAsset: StudioService['deleteAsset'] = async (draftId, path, deleteOptions = {}) => {
    const draft = await readDraftRecord(draftId);
    if (!draft) return { ok: false, error: 'Draft not found.' };
    const safe = safeAssetPath(path);
    if (!safe) return { ok: false, error: 'Invalid asset path.' };
    const root = draftAssetsRoot(draftId);
    const manifest = cloneJson(draft.manifest);
    const isDeclared = allDeclaredFiles(manifest).includes(safe);
    if (isDeclared && deleteOptions.detach !== true) {
      return { ok: false, error: 'Asset is still referenced by the manifest. Detach it explicitly first.' };
    }
    const target = resolve(root, safe);
    if (!target.startsWith(resolve(root) + sep)) return { ok: false, error: 'Asset path escapes the draft directory.' };
    if (deleteOptions.detach === true) {
      if (Array.isArray(manifest.media)) manifest.media = manifest.media.filter((entry) => entry !== safe);
      if (Array.isArray(manifest.references)) manifest.references = manifest.references.filter((entry) => entry !== safe);
      if (isPlainObject(manifest.audio) && Array.isArray(manifest.audio.assets)) {
        const referenced = new Set<string>();
        const stats = isPlainObject(manifest.audio.scenes) ? manifest.audio.scenes : {};
        for (const assignment of Object.values(stats)) {
          if (isPlainObject(assignment) && typeof assignment.music === 'string') referenced.add(assignment.music);
          if (isPlainObject(assignment) && Array.isArray(assignment.sfx)) for (const id of assignment.sfx) if (typeof id === 'string') referenced.add(id);
        }
        manifest.audio.assets = manifest.audio.assets.filter((entry) => {
          if (!isPlainObject(entry) || entry.file !== safe) return true;
          const assetId = typeof entry.id === 'string' ? entry.id : '';
          if (referenced.has(assetId)) return true;
          return false;
        });
      }
    }
    await rm(target, { force: true }).catch(() => undefined);
    draft.manifest = manifest;
    draft.revision += 1;
    draft.updatedAt = now();
    await writeDraftRecord(draft);
    return { ok: true, draft };
  };

  const readAsset: StudioService['readAsset'] = async (draftId, path) => {
    const draft = await readDraftRecord(draftId);
    if (!draft) return { ok: false, error: 'Draft not found.' };
    const safe = safeAssetPath(path);
    if (!safe) return { ok: false, error: 'Invalid asset path.' };
    const root = draftAssetsRoot(draftId);
    const target = resolve(root, safe);
    if (!target.startsWith(resolve(root) + sep)) return { ok: false, error: 'Asset path escapes the draft directory.' };
    try {
      const buffer = await readFile(target);
      return { ok: true, path: safe, contentType: contentTypeOf(safe), buffer };
    } catch {
      return { ok: false, error: 'Asset not found.' };
    }
  };

  const waveform: StudioService['waveform'] = async (draftId, path, bins) => {
    const readResult = await readAsset(draftId, path);
    if (!readResult.ok) return readResult;
    return { ok: true, waveform: computeWaveform(readResult.buffer, bins) };
  };

  const simulateAi: StudioService['simulateAi'] = async (draftId, input) => {
    const draft = await readDraftRecord(draftId);
    if (!draft) return { ok: false, error: 'Draft not found.' };
    return { ok: true, result: simulateStudioAi(draft.manifest, input) };
  };

  return {
    listDrafts,
    createDraft,
    createFromProduction,
    importCartridge,
    read,
    save,
    undo,
    redo,
    history,
    restoreHistory,
    validate,
    publish,
    exportDraft,
    duplicateDraft,
    deleteDraft,
    assets,
    importAsset,
    deleteAsset,
    readAsset,
    waveform,
    simulateAi,
    readGraph,
    validateGraph,
    compileGraph,
  };
}
