// Mission 025 Soundstage: production audio plan projection and the
// server-side show-audio control plane.
//
// The audience stage is the ONLY window that plays automatic show audio. The
// Director Soundstage workspace previews assets through its own single preview
// element and never claims show playback ownership. The small holder below
// coordinates that ownership and the emergency master mute across windows so a
// second Stage tab takes over cleanly instead of doubling every track.

import { extname } from 'node:path';
import type { Bus, StageEvent } from './events.ts';
import type {
  AudioAsset,
  AudioCue,
  Production,
  ProductionAudio,
  SceneAudioAssignment,
} from './production.ts';

export interface SoundstageAssetView {
  id: string;
  file: string;
  url: string;
  label: string;
  kind: AudioAsset['kind'];
  loop: boolean;
  volume: number;
  fadeInMs: number;
  fadeOutMs: number;
  crossfadeMs: number;
  fadeCurve: string;
  license?: string;
  description?: string;
}

export interface SoundstageSceneAudioView {
  music?: string;
  loop: boolean;
  persistent: boolean;
  intermission: boolean;
  volume: number;
  fadeInMs?: number;
  fadeOutMs?: number;
  crossfadeMs?: number;
  fadeCurve?: string;
  sfx: string[];
}

export interface SoundstageAudioPlan {
  active: true;
  productionId: string;
  productionRevision: number;
  title: string;
  assets: SoundstageAssetView[];
  sceneIds: string[];
  scenes: Record<string, SoundstageSceneAudioView>;
  cues: AudioCue[];
  mixer: ProductionAudio['mixer'] | null;
  presets: ProductionAudio['presets'];
  transitions: ProductionAudio['transitions'] | null;
  ducking: ProductionAudio['mixer'] extends infer M ? (M extends { ducking: infer D } ? D : null) : null;
}

const AUDIO_TYPES: Record<string, string> = {
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.webm': 'audio/webm',
};

export function audioAssetContentType(file: string): string {
  return AUDIO_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
}

export function audioAssetUrl(id: string): string {
  return `/api/stage/production/audio/${encodeURIComponent(id)}`;
}

export function findAudioAsset(production: Production | null | undefined, id: string): AudioAsset | null {
  if (!production?.audio || typeof id !== 'string') return null;
  return production.audio.assets.find((asset) => asset.id === id) ?? null;
}

export function sceneAudioAssignment(production: Production, sceneId: string): SceneAudioAssignment | null {
  const scene = production.scenes.find((entry) => entry.id === sceneId);
  const inline = scene?.audio;
  const topLevel = production.audio?.scenes?.[sceneId];
  if (!inline && !topLevel) return null;
  return { ...(inline ?? {}), ...(topLevel ?? {}) };
}

/**
 * Build the audience-safe audio plan from the active production. It contains
 * only declared audio asset metadata, URLs selected by safe asset id, scene
 * assignments and cues. No briefing, director notes or scene notes exist here.
 */
export function buildAudioPlan(production: Production | null | undefined): SoundstageAudioPlan | null {
  const audio = production?.audio;
  if (!production || !audio) return null;
  const assets: SoundstageAssetView[] = audio.assets.map((asset) => ({
    id: asset.id,
    file: asset.file,
    url: audioAssetUrl(asset.id),
    label: asset.label ?? asset.id,
    kind: asset.kind,
    loop: asset.loop !== false,
    volume: asset.volume ?? 0.7,
    fadeInMs: asset.fadeInMs ?? asset.crossfadeMs ?? audio.transitions?.durationMs ?? audio.mixer?.transitions.durationMs ?? 1200,
    fadeOutMs: asset.fadeOutMs ?? asset.crossfadeMs ?? audio.transitions?.durationMs ?? audio.mixer?.transitions.durationMs ?? 1200,
    crossfadeMs: asset.crossfadeMs ?? audio.transitions?.crossfadeMs ?? audio.mixer?.transitions.crossfadeMs ?? 1200,
    fadeCurve: asset.fadeCurve ?? audio.transitions?.curve ?? audio.mixer?.transitions.curve ?? 'equal-power',
    ...(asset.license ? { license: asset.license } : {}),
    ...(asset.description ? { description: asset.description } : {}),
  }));
  const scenes: Record<string, SoundstageSceneAudioView> = {};
  const sceneIds = new Set(production.scenes.map((scene) => scene.id));
  for (const sceneId of sceneIds) {
    const assignment = sceneAudioAssignment(production, sceneId);
    if (!assignment) continue;
    scenes[sceneId] = {
      ...(assignment.music ? { music: assignment.music } : {}),
      loop: assignment.loop !== false,
      persistent: assignment.persistent === true,
      intermission: assignment.intermission === true,
      volume: assignment.volume ?? 0.7,
      ...(assignment.fadeInMs !== undefined ? { fadeInMs: assignment.fadeInMs } : {}),
      ...(assignment.fadeOutMs !== undefined ? { fadeOutMs: assignment.fadeOutMs } : {}),
      ...(assignment.crossfadeMs !== undefined ? { crossfadeMs: assignment.crossfadeMs } : {}),
      ...(assignment.fadeCurve ? { fadeCurve: assignment.fadeCurve } : {}),
      sfx: [...(assignment.sfx ?? [])],
    };
  }
  return {
    active: true,
    productionId: production.id,
    productionRevision: production.revision,
    title: production.title,
    assets,
    sceneIds: production.scenes.map((scene) => scene.id),
    scenes,
    cues: audio.cues.map((cue) => ({ ...cue })),
    mixer: audio.mixer ?? null,
    presets: audio.presets.map((preset) => ({ ...preset })),
    transitions: audio.transitions ?? audio.mixer?.transitions ?? null,
    ducking: audio.mixer?.ducking ?? null,
  };
}

export interface SoundstageControlState {
  emergencyMuted: boolean;
  playbackOwner: string | null;
  playbackRole: 'stage' | 'director' | null;
  revision: number;
}

export const INITIAL_SOUNDSTAGE_STATE: SoundstageControlState = {
  emergencyMuted: false,
  playbackOwner: null,
  playbackRole: null,
  revision: 0,
};

export type SoundstageControlEvent =
  | { kind: 'emergency-mute' }
  | { kind: 'clear-emergency-mute' }
  | { kind: 'claim-owner'; role: 'stage' | 'director'; clientId: string }
  | { kind: 'release-owner'; clientId: string }
  | { kind: 'trigger-cue'; cueId: string }
  | { kind: 'stop-all'; reason?: string };

export interface SoundstageHolder {
  state(): SoundstageControlState;
  snapshot(): SoundstageControlState & { owner: boolean };
  apply(event: SoundstageControlEvent): {
    state: SoundstageControlState;
    changed: boolean;
    refused?: string;
  };
  isOwner(clientId: string | null | undefined): boolean;
}

export function createSoundstageHolder(bus: Bus): SoundstageHolder {
  let current: SoundstageControlState = { ...INITIAL_SOUNDSTAGE_STATE };

  function publish(event: StageEvent): void {
    bus.publish(event);
  }

  return {
    state: () => ({ ...current }),
    snapshot() {
      return { ...current, owner: Boolean(current.playbackOwner) };
    },
    isOwner(clientId) {
      return typeof clientId === 'string' && clientId.length > 0 && current.playbackOwner === clientId;
    },
    apply(event) {
      switch (event.kind) {
        case 'emergency-mute': {
          if (current.emergencyMuted) return { state: { ...current }, changed: false };
          current = { ...current, emergencyMuted: true, revision: current.revision + 1 };
          publish({ type: 'audio-command', payload: { action: 'emergency-mute', revision: current.revision } });
          return { state: { ...current }, changed: true };
        }
        case 'clear-emergency-mute': {
          if (!current.emergencyMuted) return { state: { ...current }, changed: false };
          current = { ...current, emergencyMuted: false, revision: current.revision + 1 };
          publish({ type: 'audio-command', payload: { action: 'clear-emergency-mute', revision: current.revision } });
          return { state: { ...current }, changed: true };
        }
        case 'claim-owner': {
          if (event.role !== 'stage' && event.role !== 'director') {
            return { state: { ...current }, changed: false, refused: 'only stage or director may claim show audio' };
          }
          if (typeof event.clientId !== 'string' || !/^[a-zA-Z0-9._:-]{4,80}$/.test(event.clientId)) {
            return { state: { ...current }, changed: false, refused: 'clientId is required' };
          }
          if (current.playbackOwner === event.clientId && current.playbackRole === event.role) {
            return { state: { ...current }, changed: false };
          }
          const previous = current.playbackOwner;
          current = {
            ...current,
            playbackOwner: event.clientId,
            playbackRole: event.role,
            revision: current.revision + 1,
          };
          publish({
            type: 'audio-owner',
            payload: {
              owner: event.clientId,
              role: event.role,
              previous,
              revision: current.revision,
            },
          });
          return { state: { ...current }, changed: true };
        }
        case 'release-owner': {
          if (current.playbackOwner !== event.clientId) return { state: { ...current }, changed: false };
          current = { ...current, playbackOwner: null, playbackRole: null, revision: current.revision + 1 };
          publish({ type: 'audio-owner', payload: { owner: null, previous: event.clientId, revision: current.revision } });
          return { state: { ...current }, changed: true };
        }
        case 'trigger-cue': {
          if (typeof event.cueId !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(event.cueId)) {
            return { state: { ...current }, changed: false, refused: 'cue id is required' };
          }
          if (current.emergencyMuted) {
            return { state: { ...current }, changed: false, refused: 'emergency master mute is engaged' };
          }
          publish({ type: 'audio-command', payload: { action: 'cue', cueId: event.cueId } });
          return { state: { ...current }, changed: true };
        }
        case 'stop-all': {
          publish({ type: 'audio-command', payload: { action: 'stop-all' } });
          return { state: { ...current }, changed: true };
        }
        default: {
          const exhaustive: never = event;
          return { state: { ...current }, changed: false, refused: `unknown event ${(exhaustive as { kind?: string }).kind ?? ''}` };
        }
      }
    },
  };
}
