// StageMind Cartridge Studio — cartridge-specific authoring schema (Mission 026).
//
// This module is a pure parser/validator over the optional `studio` block in a
// production manifest. It never touches the network, disk or clock, and it
// never accepts unknown executable content. Existing manifests without a
// `studio` block are unchanged.

export const STUDIO_SCHEMA_VERSION = 1 as const;
export const STUDIO_TRACK_KINDS = ['visual', 'narration', 'music', 'sfx', 'ai'] as const;
export type StudioTrackKind = (typeof STUDIO_TRACK_KINDS)[number];

export const STUDIO_TRANSITION_STYLES = [
  'fade',
  'dissolve',
  'crossfade',
  'none',
  'ease',
  'expand',
  'converge',
  'vortex',
  'gather',
  'attract',
] as const;
export type StudioTransitionStyle = (typeof STUDIO_TRANSITION_STYLES)[number];

export const STUDIO_AI_ALLOWED_ACTIONS = [
  'next',
  'previous',
  'goto',
  'canvas-set',
  'canvas-reveal',
  'canvas-clear',
  'mode',
] as const;
export type StudioAiAction = (typeof STUDIO_AI_ALLOWED_ACTIONS)[number];

export const STUDIO_FORBIDDEN_AI_ACTIONS = [
  'emergency-stop',
  'clear-emergency',
  'mute',
  'toggle-mute',
  'private',
  'blackout',
  'stop',
] as const;

export interface StudioSceneTransition {
  style: StudioTransitionStyle;
  durationMs: number;
}

export interface StudioWorldSettings {
  sceneId?: string;
  preset?: string;
  look?: string;
  params?: Record<string, number | string | boolean>;
}

export interface StudioTypographySettings {
  family?: 'display' | 'body' | 'mono';
  size?: number;
  color?: string;
  align?: 'left' | 'center' | 'right';
}

export interface StudioInteractiveCue {
  id: string;
  label: string;
  kind: 'ai-prompt' | 'poll' | 'reveal' | 'link';
  prompt?: string;
  sceneId?: string;
  enabled: boolean;
}

export interface StudioSceneSettings {
  durationMs?: number;
  advance?: 'manual' | 'timed';
  transition?: StudioSceneTransition;
  background?: string;
  typography?: StudioTypographySettings;
  world?: StudioWorldSettings;
  interactive?: StudioInteractiveCue[];
}

export interface StudioTrack {
  id: string;
  name: string;
  kind: StudioTrackKind;
  muted?: boolean;
  locked?: boolean;
  volume?: number;
}

export interface StudioCue {
  id: string;
  trackId: string;
  kind: StudioTrackKind;
  label: string;
  startMs: number;
  durationMs?: number;
  trimStartMs?: number;
  trimEndMs?: number;
  sceneId?: string;
  assetId?: string;
  audioCueId?: string;
  action?: string;
  prompt?: string;
  notes?: string;
  volume?: number;
  fadeMs?: number;
  loop?: boolean;
}

export interface StudioLook {
  name: string;
  sceneId: string;
  params: Record<string, number | string | boolean>;
}

export interface StudioAiConfig {
  presenterInstructions: string;
  presentationKnowledge: string;
  sceneContext: Record<string, string>;
  interactionRules: string[];
  allowedActions: StudioAiAction[];
  voice: { model?: string; voice?: string; speed: number; language?: string };
  discussionPrompts: string[];
  rehearsalInstructions: string[];
}

export interface StudioLoopRegion {
  startMs: number;
  endMs: number;
}

export interface StudioPresentationSettings {
  defaultSceneDurationMs: number;
  targetDurationMs?: number;
  loopRegion: StudioLoopRegion | null;
  snapToScenes: boolean;
  snapToTimeMs: number;
  zoom: number;
}

export interface StudioConfig {
  schemaVersion: typeof STUDIO_SCHEMA_VERSION;
  presentation: StudioPresentationSettings;
  scenes: Record<string, StudioSceneSettings>;
  tracks: StudioTrack[];
  cues: StudioCue[];
  looks: StudioLook[];
  ai: StudioAiConfig;
}

export interface StudioFinding {
  code: string;
  message: string;
}

export interface StudioParseContext {
  sceneIds: ReadonlySet<string>;
  visualIds?: ReadonlySet<string>;
  audioAssetIds?: ReadonlySet<string>;
}

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SAFE_TEXT = /^[^\0]*$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string' || !SAFE_TEXT.test(value)) return '';
  return value.trim().slice(0, max);
}

function cleanTextList(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value.slice(0, maxItems)) {
    const text = cleanText(entry, maxLength);
    if (text) out.push(text);
  }
  return out;
}

function normalizeParamRecord(value: unknown): Record<string, number | string | boolean> | undefined {
  if (!isPlainObject(value)) return undefined;
  const out: Record<string, number | string | boolean> = {};
  let count = 0;
  for (const [key, raw] of Object.entries(value)) {
    if (count >= 32) break;
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(key)) continue;
    if (typeof raw === 'number' && Number.isFinite(raw)) out[key] = raw;
    else if (typeof raw === 'boolean') out[key] = raw;
    else if (typeof raw === 'string' && SAFE_TEXT.test(raw)) out[key] = raw.trim().slice(0, 120);
    count += 1;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function defaultStudioAiConfig(): StudioAiConfig {
  return {
    presenterInstructions: '',
    presentationKnowledge: '',
    sceneContext: {},
    interactionRules: [],
    allowedActions: ['next', 'previous', 'goto', 'canvas-set', 'canvas-reveal', 'canvas-clear'],
    voice: { speed: 1 },
    discussionPrompts: [],
    rehearsalInstructions: [],
  };
}

export function defaultStudioConfig(): StudioConfig {
  return {
    schemaVersion: STUDIO_SCHEMA_VERSION,
    presentation: {
      defaultSceneDurationMs: 8000,
      loopRegion: null,
      snapToScenes: true,
      snapToTimeMs: 250,
      zoom: 1,
    },
    scenes: {},
    tracks: [],
    cues: [],
    looks: [],
    ai: defaultStudioAiConfig(),
  };
}

function parseSceneSettings(value: unknown): StudioSceneSettings {
  if (!isPlainObject(value)) return {};
  const raw = value;
  const settings: StudioSceneSettings = {};
  if (typeof raw.durationMs === 'number' && Number.isFinite(raw.durationMs)) {
    settings.durationMs = Math.min(600000, Math.max(500, Math.round(raw.durationMs)));
  }
  if (raw.advance === 'manual' || raw.advance === 'timed') settings.advance = raw.advance;
  if (isPlainObject(raw.transition)) {
    const style = typeof raw.transition.style === 'string' && (STUDIO_TRANSITION_STYLES as readonly string[]).includes(raw.transition.style)
      ? (raw.transition.style as StudioTransitionStyle)
      : 'crossfade';
    settings.transition = {
      style,
      durationMs: Math.min(8000, Math.max(0, Math.round(clampNumber(raw.transition.durationMs, 600, 0, 8000)))),
    };
  }
  if (typeof raw.background === 'string' && SAFE_TEXT.test(raw.background)) {
    const text = raw.background.trim().slice(0, 160);
    if (text) settings.background = text;
  }
  if (isPlainObject(raw.typography)) {
    const t = raw.typography;
    const typography: StudioTypographySettings = {};
    if (t.family === 'display' || t.family === 'body' || t.family === 'mono') typography.family = t.family;
    if (typeof t.size === 'number' && Number.isFinite(t.size)) typography.size = Math.min(160, Math.max(12, Math.round(t.size)));
    if (typeof t.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(t.color)) typography.color = t.color;
    if (t.align === 'left' || t.align === 'center' || t.align === 'right') typography.align = t.align;
    if (Object.keys(typography).length > 0) settings.typography = typography;
  }
  if (isPlainObject(raw.world)) {
    const w = raw.world;
    const world: StudioWorldSettings = {};
    if (typeof w.sceneId === 'string' && ID_PATTERN.test(w.sceneId)) world.sceneId = w.sceneId;
    if (typeof w.preset === 'string' && ID_PATTERN.test(w.preset)) world.preset = w.preset;
    if (typeof w.look === 'string' && w.look.trim()) world.look = w.look.trim().slice(0, 80);
    const params = normalizeParamRecord(w.params);
    if (params) world.params = params;
    if (Object.keys(world).length > 0) settings.world = world;
  }
  if (Array.isArray(raw.interactive)) {
    const interactive: StudioInteractiveCue[] = [];
    const seen = new Set<string>();
    for (const entry of raw.interactive.slice(0, 24)) {
      if (!isPlainObject(entry)) continue;
      const id = typeof entry.id === 'string' && ID_PATTERN.test(entry.id) ? entry.id : `cue-${interactive.length + 1}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const label = cleanText(entry.label, 120) || 'Interactive cue';
      const kind = entry.kind === 'poll' || entry.kind === 'reveal' || entry.kind === 'link' ? entry.kind : 'ai-prompt';
      const cue: StudioInteractiveCue = { id, label, kind, enabled: entry.enabled !== false };
      if (typeof entry.prompt === 'string' && SAFE_TEXT.test(entry.prompt)) cue.prompt = entry.prompt.slice(0, 1000);
      if (typeof entry.sceneId === 'string' && ID_PATTERN.test(entry.sceneId)) cue.sceneId = entry.sceneId;
      interactive.push(cue);
    }
    if (interactive.length > 0) settings.interactive = interactive;
  }
  return settings;
}

function parseTracks(value: unknown): StudioTrack[] {
  if (!Array.isArray(value)) return [];
  const tracks: StudioTrack[] = [];
  const seen = new Set<string>();
  for (const entry of value.slice(0, 32)) {
    if (!isPlainObject(entry)) continue;
    const id = typeof entry.id === 'string' && ID_PATTERN.test(entry.id) ? entry.id : '';
    if (!id || seen.has(id)) continue;
    const kind = (STUDIO_TRACK_KINDS as readonly string[]).includes(String(entry.kind))
      ? (entry.kind as StudioTrackKind)
      : 'visual';
    seen.add(id);
    const track: StudioTrack = {
      id,
      name: cleanText(entry.name, 80) || id,
      kind,
    };
    if (entry.muted === true || entry.muted === false) track.muted = entry.muted;
    if (entry.locked === true || entry.locked === false) track.locked = entry.locked;
    if (typeof entry.volume === 'number' && Number.isFinite(entry.volume)) {
      track.volume = Math.min(1, Math.max(0, entry.volume));
    }
    tracks.push(track);
  }
  return tracks;
}

function parseCues(value: unknown, trackIds: ReadonlySet<string>): StudioCue[] {
  if (!Array.isArray(value)) return [];
  const cues: StudioCue[] = [];
  const seen = new Set<string>();
  for (const entry of value.slice(0, 500)) {
    if (!isPlainObject(entry)) continue;
    const id = typeof entry.id === 'string' && ID_PATTERN.test(entry.id) ? entry.id : '';
    if (!id || seen.has(id)) continue;
    const kind = (STUDIO_TRACK_KINDS as readonly string[]).includes(String(entry.kind))
      ? (entry.kind as StudioTrackKind)
      : 'visual';
    const trackId = typeof entry.trackId === 'string' && ID_PATTERN.test(entry.trackId) ? entry.trackId : 'track-visual';
    seen.add(id);
    const cue: StudioCue = {
      id,
      trackId,
      kind,
      label: cleanText(entry.label, 120) || id,
      startMs: Math.min(24 * 60 * 60 * 1000, Math.max(0, Math.round(clampNumber(entry.startMs, 0, 0, 24 * 60 * 60 * 1000)))),
    };
    if (!trackIds.has(trackId)) {
      // The cue still parses; validation reports the unknown track reference.
    }
    for (const field of ['durationMs', 'trimStartMs', 'trimEndMs'] as const) {
      if (typeof entry[field] === 'number' && Number.isFinite(entry[field])) {
        cue[field] = Math.min(24 * 60 * 60 * 1000, Math.max(0, Math.round(entry[field] as number)));
      }
    }
    if (typeof entry.sceneId === 'string' && ID_PATTERN.test(entry.sceneId)) cue.sceneId = entry.sceneId;
    if (typeof entry.assetId === 'string' && ID_PATTERN.test(entry.assetId)) cue.assetId = entry.assetId;
    if (typeof entry.audioCueId === 'string' && ID_PATTERN.test(entry.audioCueId)) cue.audioCueId = entry.audioCueId;
    if (typeof entry.action === 'string' && entry.action.trim()) cue.action = entry.action.trim().slice(0, 60);
    if (typeof entry.prompt === 'string' && SAFE_TEXT.test(entry.prompt)) cue.prompt = entry.prompt.slice(0, 2000);
    if (typeof entry.notes === 'string' && SAFE_TEXT.test(entry.notes)) cue.notes = entry.notes.slice(0, 2000);
    if (typeof entry.volume === 'number' && Number.isFinite(entry.volume)) cue.volume = Math.min(1, Math.max(0, entry.volume));
    if (typeof entry.fadeMs === 'number' && Number.isFinite(entry.fadeMs)) cue.fadeMs = Math.min(30000, Math.max(0, Math.round(entry.fadeMs)));
    if (entry.loop === true || entry.loop === false) cue.loop = entry.loop;
    cues.push(cue);
  }
  return cues;
}

function parseLooks(value: unknown): StudioLook[] {
  if (!Array.isArray(value)) return [];
  const looks: StudioLook[] = [];
  const seen = new Set<string>();
  for (const entry of value.slice(0, 60)) {
    if (!isPlainObject(entry)) continue;
    const name = cleanText(entry.name, 60);
    if (!name || seen.has(name) || name === '__proto__' || name === 'constructor' || name === 'prototype') continue;
    const sceneId = typeof entry.sceneId === 'string' && ID_PATTERN.test(entry.sceneId) ? entry.sceneId : '';
    if (!sceneId) continue;
    seen.add(name);
    looks.push({ name, sceneId, params: normalizeParamRecord(entry.params) ?? {} });
  }
  return looks;
}

function parseAi(value: unknown, findings: StudioFinding[]): StudioAiConfig {
  const defaults = defaultStudioAiConfig();
  if (value === undefined) return defaults;
  if (!isPlainObject(value)) {
    findings.push({ code: 'studio.invalid', message: '"studio.ai" must be an object' });
    return defaults;
  }
  const raw = value;
  const ai: StudioAiConfig = {
    presenterInstructions: cleanText(raw.presenterInstructions, 8000),
    presentationKnowledge: cleanText(raw.presentationKnowledge, 20000),
    sceneContext: {},
    interactionRules: cleanTextList(raw.interactionRules, 40, 500),
    allowedActions: [],
    voice: { speed: 1 },
    discussionPrompts: cleanTextList(raw.discussionPrompts, 30, 400),
    rehearsalInstructions: cleanTextList(raw.rehearsalInstructions, 40, 500),
  };
  if (isPlainObject(raw.sceneContext)) {
    for (const [sceneId, text] of Object.entries(raw.sceneContext).slice(0, 200)) {
      if (!ID_PATTERN.test(sceneId)) continue;
      const cleaned = cleanText(text, 4000);
      if (cleaned) ai.sceneContext[sceneId] = cleaned;
    }
  }
  if (raw.allowedActions !== undefined) {
    if (!Array.isArray(raw.allowedActions)) {
      findings.push({ code: 'studio.invalid', message: '"studio.ai.allowedActions" must be an array' });
    } else {
      const seen = new Set<StudioAiAction>();
      for (const entry of raw.allowedActions) {
        const action = typeof entry === 'string' ? entry : '';
        if ((STUDIO_FORBIDDEN_AI_ACTIONS as readonly string[]).includes(action)) {
          findings.push({
            code: 'studio.ai.forbidden_action',
            message: `AI action "${action}" is not configurable; STOP, mute and blackout stay outside AI control`,
          });
          continue;
        }
        if (!(STUDIO_AI_ALLOWED_ACTIONS as readonly string[]).includes(action)) {
          findings.push({ code: 'studio.ai.unknown_action', message: `Unknown AI action "${action}"` });
          continue;
        }
        seen.add(action as StudioAiAction);
      }
      ai.allowedActions = [...seen];
    }
  } else {
    ai.allowedActions = [...defaults.allowedActions];
  }
  if (isPlainObject(raw.voice)) {
    const voice = raw.voice;
    if (typeof voice.model === 'string' && /^[a-zA-Z0-9._:-]{1,80}$/.test(voice.model)) ai.voice.model = voice.model;
    if (typeof voice.voice === 'string' && /^[a-zA-Z0-9._:-]{1,40}$/.test(voice.voice)) ai.voice.voice = voice.voice;
    if (typeof voice.speed === 'number' && Number.isFinite(voice.speed)) ai.voice.speed = Math.min(2, Math.max(0.5, voice.speed));
    if (typeof voice.language === 'string' && /^[a-zA-Z-]{2,20}$/.test(voice.language)) ai.voice.language = voice.language;
  }
  return ai;
}

/**
 * Parse the optional `studio` block from untrusted JSON. Invalid references are
 * reported as findings; the caller decides whether to reject the manifest.
 */
export function parseStudioConfig(
  value: unknown,
  context: StudioParseContext,
): { ok: boolean; studio?: StudioConfig; findings: StudioFinding[] } {
  if (value === undefined) return { ok: true, findings: [] };
  const findings: StudioFinding[] = [];
  if (!isPlainObject(value)) {
    return { ok: false, findings: [{ code: 'studio.invalid', message: '"studio" must be an object' }] };
  }
  const raw = value;
  const studio = defaultStudioConfig();

  if (isPlainObject(raw.presentation)) {
    const p = raw.presentation;
    studio.presentation.defaultSceneDurationMs = Math.min(
      600000,
      Math.max(500, Math.round(clampNumber(p.defaultSceneDurationMs, 8000, 500, 600000))),
    );
    if (typeof p.targetDurationMs === 'number' && Number.isFinite(p.targetDurationMs)) {
      studio.presentation.targetDurationMs = Math.min(24 * 60 * 60 * 1000, Math.max(1000, Math.round(p.targetDurationMs)));
    }
    if (isPlainObject(p.loopRegion)) {
      const startMs = Math.max(0, Math.round(clampNumber(p.loopRegion.startMs, 0, 0, 24 * 60 * 60 * 1000)));
      const endMs = Math.max(0, Math.round(clampNumber(p.loopRegion.endMs, 0, 0, 24 * 60 * 60 * 1000)));
      if (endMs > startMs) studio.presentation.loopRegion = { startMs, endMs };
      else findings.push({ code: 'studio.invalid', message: 'studio.presentation.loopRegion must end after it starts' });
    }
    if (p.snapToScenes === true || p.snapToScenes === false) studio.presentation.snapToScenes = p.snapToScenes;
    studio.presentation.snapToTimeMs = Math.min(
      10000,
      Math.max(0, Math.round(clampNumber(p.snapToTimeMs, 250, 0, 10000))),
    );
    studio.presentation.zoom = Math.min(8, Math.max(0.25, clampNumber(p.zoom, 1, 0.25, 8)));
  }

  if (raw.scenes !== undefined) {
    if (!isPlainObject(raw.scenes)) {
      findings.push({ code: 'studio.invalid', message: '"studio.scenes" must be an object keyed by scene id' });
    } else {
      for (const [sceneId, entry] of Object.entries(raw.scenes)) {
        if (!context.sceneIds.has(sceneId)) {
          findings.push({ code: 'studio.unknown_scene', message: `studio scene "${sceneId}" is not declared` });
          continue;
        }
        const settings = parseSceneSettings(entry);
        if (Object.keys(settings).length > 0) studio.scenes[sceneId] = settings;
      }
    }
  }

  const tracks = parseTracks(raw.tracks);
  const trackIds = new Set(tracks.map((track) => track.id));
  const cues = parseCues(raw.cues, trackIds);
  studio.tracks = tracks;
  studio.cues = cues;

  for (const track of tracks) {
    if (track.kind && !STUDIO_TRACK_KINDS.includes(track.kind)) {
      findings.push({ code: 'studio.invalid', message: `studio track "${track.id}" has an unknown kind` });
    }
  }
  for (const cue of cues) {
    if (!trackIds.has(cue.trackId)) {
      findings.push({ code: 'studio.cue.unknown_track', message: `studio cue "${cue.id}" names unknown track "${cue.trackId}"` });
    }
    if (cue.sceneId && !context.sceneIds.has(cue.sceneId)) {
      findings.push({ code: 'studio.cue.unknown_scene', message: `studio cue "${cue.id}" names unknown scene "${cue.sceneId}"` });
    }
    if (cue.assetId && context.audioAssetIds && !context.audioAssetIds.has(cue.assetId)) {
      findings.push({ code: 'studio.cue.unknown_asset', message: `studio cue "${cue.id}" names unknown audio asset "${cue.assetId}"` });
    }
  }
  for (const settings of Object.values(studio.scenes)) {
    for (const interactive of settings.interactive ?? []) {
      if (interactive.sceneId && !context.sceneIds.has(interactive.sceneId)) {
        findings.push({ code: 'studio.unknown_scene', message: `interactive cue "${interactive.id}" names unknown scene "${interactive.sceneId}"` });
      }
    }
  }

  studio.looks = parseLooks(raw.looks);
  studio.ai = parseAi(raw.ai, findings);

  return findings.length > 0
    ? { ok: false, studio, findings }
    : { ok: true, studio, findings };
}

/** Offline validation of the AI configuration without contacting any provider. */
export function validateStudioAi(ai: StudioAiConfig, sceneIds: ReadonlySet<string>): StudioFinding[] {
  const findings: StudioFinding[] = [];
  if (ai.presenterInstructions.length > 8000) {
    findings.push({ code: 'studio.ai.instructions_too_long', message: 'Presenter instructions exceed 8000 characters.' });
  }
  for (const sceneId of Object.keys(ai.sceneContext)) {
    if (!sceneIds.has(sceneId)) {
      findings.push({ code: 'studio.ai.unknown_scene', message: `AI scene context names unknown scene "${sceneId}".` });
    }
  }
  for (const action of ai.allowedActions) {
    if ((STUDIO_FORBIDDEN_AI_ACTIONS as readonly string[]).includes(action)) {
      findings.push({ code: 'studio.ai.forbidden_action', message: `AI action "${action}" is forbidden.` });
    } else if (!(STUDIO_AI_ALLOWED_ACTIONS as readonly string[]).includes(action)) {
      findings.push({ code: 'studio.ai.unknown_action', message: `Unknown AI action "${action}".` });
    }
  }
  if (ai.voice.speed < 0.5 || ai.voice.speed > 2) {
    findings.push({ code: 'studio.ai.invalid_voice', message: 'Voice speed must be between 0.5 and 2.' });
  }
  return findings;
}

/** Strip presenter-facing authored AI material for sanitized cartridge export. */
export function sanitizeStudioForExport(studio: StudioConfig | undefined): StudioConfig | undefined {
  if (!studio) return undefined;
  return {
    ...studio,
    ai: {
      presenterInstructions: '',
      presentationKnowledge: '',
      sceneContext: {},
      interactionRules: [],
      allowedActions: [...studio.ai.allowedActions],
      voice: { ...studio.ai.voice },
      discussionPrompts: [],
      rehearsalInstructions: [],
    },
  };
}
