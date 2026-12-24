// StageMind Cartridge Studio — isolated offline rehearsal runtime (Mission 026).
//
// Each rehearsal session owns an immutable snapshot of the draft manifest and
// its own authoritative wall-clock presentation clock. It never reads or writes
// the live Stage, the server bus, production runtime or show audio holder, so
// rehearsal cannot move, mute, black out or publish the audience stage.

import { randomBytes } from 'node:crypto';
import {
  buildTimelineSchedule,
  computeSceneSpans,
  simulateStudioAi,
  type SceneSpan,
  type StudioAiSimulationResult,
  type StudioManifestLike,
  type TimelineClip,
  type TimelineSchedule,
} from './studio.ts';
import { parseStudioConfig } from './studio-schema.ts';

export const STUDIO_REHEARSAL_MODE = ['manual', 'timed'] as const;
export type StudioRehearsalMode = (typeof STUDIO_REHEARSAL_MODE)[number];

export type StudioRehearsalAction =
  | 'play'
  | 'pause'
  | 'resume'
  | 'stop'
  | 'seek'
  | 'next'
  | 'previous'
  | 'goto'
  | 'reset'
  | 'tick';

export interface StudioRehearsalEvent {
  seq: number;
  at: number;
  elapsedMs: number;
  type:
    | 'session-start'
    | 'play'
    | 'pause'
    | 'resume'
    | 'stop'
    | 'seek'
    | 'advance'
    | 'scene-enter'
    | 'scene-exit'
    | 'cue'
    | 'ai'
    | 'reset'
    | 'loop';
  sceneId?: string;
  cueId?: string;
  label?: string;
  text?: string;
}

export interface StudioRehearsalUpcomingCue {
  id: string;
  label: string;
  kind: string;
  sceneId?: string;
  startMs: number;
  inMs: number;
}

export interface StudioRehearsalSnapshot {
  id: string;
  draftId: string;
  mode: StudioRehearsalMode;
  playing: boolean;
  elapsedMs: number;
  durationMs: number;
  sceneId: string | null;
  sceneIndex: number;
  sceneCount: number;
  sceneProgress: number;
  scene: { id: string; title: string; notes: string | null; advance: 'manual' | 'timed' } | null;
  upcomingCues: StudioRehearsalUpcomingCue[];
  notes: string;
  rehearsalInstructions: string[];
  discussionPrompts: string[];
  mixer: unknown;
  visual: { documentId: string | null; world: unknown; transition: unknown; targetFps: number };
  log: StudioRehearsalEvent[];
  loopRegion: { startMs: number; endMs: number } | null;
  simulatedAt: number;
}

interface RehearsalSession {
  id: string;
  draftId: string;
  manifest: Record<string, unknown>;
  schedule: TimelineSchedule;
  spans: SceneSpan[];
  mode: StudioRehearsalMode;
  playing: boolean;
  baseElapsedMs: number;
  startedAt: number;
  lastTickElapsedMs: number;
  sceneId: string | null;
  firedCues: Set<string>;
  log: StudioRehearsalEvent[];
  seq: number;
  notesByScene: Map<string, string>;
  rehearsalInstructions: string[];
  discussionPrompts: string[];
  loopRegion: { startMs: number; endMs: number } | null;
}

export interface StudioRehearsalManager {
  start(input: { draftId: string; manifest: Record<string, unknown>; mode?: StudioRehearsalMode; sceneId?: string; startMs?: number; playing?: boolean }): StudioRehearsalSnapshot;
  control(sessionId: string, action: StudioRehearsalAction, payload?: { elapsedMs?: number; sceneId?: string }): StudioRehearsalSnapshot | null;
  snapshot(sessionId: string): StudioRehearsalSnapshot | null;
  stop(sessionId: string): boolean;
  simulateAi(sessionId: string, input: { prompt?: string; sceneId?: string; action?: string; actionArgs?: Record<string, unknown> }): { result: StudioAiSimulationResult; snapshot: StudioRehearsalSnapshot } | null;
  list(): string[];
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function notesOf(manifest: Record<string, unknown>): Map<string, string> {
  const out = new Map<string, string>();
  const scenes = Array.isArray(manifest.scenes) ? manifest.scenes : [];
  for (const entry of scenes) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const scene = entry as { id?: unknown; notes?: unknown };
    if (typeof scene.id === 'string' && typeof scene.notes === 'string') out.set(scene.id, scene.notes);
  }
  return out;
}

function cueClips(schedule: TimelineSchedule): TimelineClip[] {
  const clips: TimelineClip[] = [];
  for (const track of schedule.tracks) {
    if (track.muted) continue;
    for (const clip of track.clips) {
      if (clip.source === 'scene') continue;
      clips.push(clip);
    }
  }
  return clips.sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id));
}

export function createStudioRehearsalManager(options: { now?: () => number; random?: (size: number) => Buffer; maxSessions?: number } = {}): StudioRehearsalManager {
  const now = options.now ?? Date.now;
  const random = options.random ?? randomBytes;
  const maxSessions = options.maxSessions ?? 12;
  const sessions = new Map<string, RehearsalSession>();

  const addLog = (session: RehearsalSession, at: number, elapsedMs: number, event: Omit<StudioRehearsalEvent, 'seq' | 'at' | 'elapsedMs'>): void => {
    session.seq += 1;
    session.log.push({ seq: session.seq, at, elapsedMs: Math.max(0, Math.round(elapsedMs)), ...event });
    if (session.log.length > 500) session.log.splice(0, session.log.length - 500);
  };

  const currentElapsed = (session: RehearsalSession, at: number): number => {
    const elapsed = session.playing ? session.baseElapsedMs + Math.max(0, at - session.startedAt) : session.baseElapsedMs;
    return Math.max(0, elapsed);
  };

  const findSpan = (session: RehearsalSession, sceneId: string | null): SceneSpan | null => {
    if (!sceneId) return null;
    return session.spans.find((span) => span.sceneId === sceneId) ?? null;
  };

  const spanAtElapsed = (session: RehearsalSession, elapsed: number): SceneSpan | null => {
    if (session.spans.length === 0) return null;
    for (let index = session.spans.length - 1; index >= 0; index -= 1) {
      const span = session.spans[index]!;
      if (elapsed >= span.startMs) return span;
    }
    return session.spans[0]!;
  };

  const sync = (session: RehearsalSession, at: number): number => {
    let elapsed = currentElapsed(session, at);
    const duration = session.schedule.durationMs;

    if (session.loopRegion && session.loopRegion.endMs > session.loopRegion.startMs && elapsed >= session.loopRegion.endMs) {
      const span = session.loopRegion.endMs - session.loopRegion.startMs;
      elapsed = session.loopRegion.startMs + ((elapsed - session.loopRegion.startMs) % span);
      session.baseElapsedMs = elapsed;
      session.startedAt = at;
      addLog(session, at, elapsed, { type: 'loop', label: 'Loop region repeated' });
      session.lastTickElapsedMs = elapsed - 1;
    }

    if (session.mode === 'timed') {
      const span = spanAtElapsed(session, elapsed);
      if (span && span.sceneId !== session.sceneId) {
        if (session.sceneId) {
          addLog(session, at, elapsed, { type: 'scene-exit', sceneId: session.sceneId });
        }
        session.sceneId = span.sceneId;
        addLog(session, at, elapsed, { type: 'scene-enter', sceneId: span.sceneId, label: span.title });
      }
    }

    const clips = cueClips(session.schedule);
    const previous = session.lastTickElapsedMs;
    for (const clip of clips) {
      if (session.firedCues.has(clip.id)) continue;
      if (clip.startMs <= elapsed && clip.startMs > previous) {
        session.firedCues.add(clip.id);
        addLog(session, at, elapsed, {
          type: 'cue',
          cueId: clip.id,
          label: clip.label,
          ...(clip.sceneId ? { sceneId: clip.sceneId } : {}),
          ...(clip.kind === 'ai' ? { text: clip.prompt } : {}),
        });
      }
    }
    session.lastTickElapsedMs = elapsed;
    if (!session.playing && elapsed < 0) session.baseElapsedMs = 0;
    if (session.playing && !session.loopRegion && duration > 0 && elapsed > duration) {
      // Freeze at the end of the presentation instead of drifting forever.
      session.baseElapsedMs = duration;
      session.playing = false;
      session.startedAt = at;
      addLog(session, at, duration, { type: 'stop', label: 'Presentation complete' });
      elapsed = duration;
    }
    return elapsed;
  };

  const snapshotOf = (session: RehearsalSession): StudioRehearsalSnapshot => {
    const at = now();
    const elapsedMs = sync(session, at);
    const studio = studioFromSessionManifest(session.manifest);
    const scheduled = session.spans;
    const sceneIndex = Math.max(0, scheduled.findIndex((span) => span.sceneId === session.sceneId));
    const currentSpan = findSpan(session, session.sceneId);
    const sceneProgress = currentSpan && currentSpan.durationMs > 0
      ? clamp((elapsedMs - currentSpan.startMs) / currentSpan.durationMs, 0, 1)
      : 0;
    const upcomingCues = cueClips(session.schedule)
      .filter((clip) => clip.startMs >= elapsedMs && !session.firedCues.has(clip.id))
      .slice(0, 12)
      .map((clip) => ({
        id: clip.id,
        label: clip.label,
        kind: clip.kind,
        ...(clip.sceneId ? { sceneId: clip.sceneId } : {}),
        startMs: clip.startMs,
        inMs: Math.max(0, clip.startMs - elapsedMs),
      }));
    const sceneId = session.sceneId;
    const sceneNotes = sceneId ? session.notesByScene.get(sceneId) ?? null : null;
    const sceneSettings = sceneId ? studio.scenes[sceneId] : undefined;
    const visualId = (() => {
      const scenes = Array.isArray(session.manifest.scenes) ? session.manifest.scenes : [];
      const scene = scenes.find((entry) => entry && typeof entry === 'object' && (entry as { id?: unknown }).id === sceneId) as { visual?: unknown } | undefined;
      return typeof scene?.visual === 'string' ? scene.visual : null;
    })();
    const audio = session.manifest.audio && typeof session.manifest.audio === 'object' && !Array.isArray(session.manifest.audio)
      ? (session.manifest.audio as Record<string, unknown>)
      : {};
    const notes = [sceneNotes ?? '', studio.ai.rehearsalInstructions.join('\n')].filter(Boolean).join('\n').trim();
    return {
      id: session.id,
      draftId: session.draftId,
      mode: session.mode,
      playing: session.playing,
      elapsedMs: Math.round(elapsedMs),
      durationMs: session.schedule.durationMs,
      sceneId,
      sceneIndex,
      sceneCount: scheduled.length,
      sceneProgress,
      scene: currentSpan
        ? {
            id: currentSpan.sceneId,
            title: currentSpan.title,
            notes: sceneNotes,
            advance: currentSpan.advance,
          }
        : null,
      upcomingCues,
      notes,
      rehearsalInstructions: [...studio.ai.rehearsalInstructions],
      discussionPrompts: [...studio.ai.discussionPrompts],
      mixer: audio.mixer ?? null,
      visual: {
        documentId: visualId,
        world: sceneSettings?.world ?? null,
        transition: sceneSettings?.transition ?? (currentSpan ? currentSpan.transition : null),
        targetFps: 60,
      },
      log: [...session.log],
      loopRegion: session.loopRegion,
      simulatedAt: at,
    };
  };

  const studioFromSessionManifest = (manifest: Record<string, unknown>) => {
    const scenes = Array.isArray(manifest.scenes) ? manifest.scenes : [];
    const sceneIds = new Set<string>();
    const notesLookup = notesOf(manifest);
    for (const entry of scenes) {
      if (entry && typeof entry === 'object' && typeof (entry as { id?: unknown }).id === 'string') sceneIds.add((entry as { id: string }).id);
    }
    const parsed = parseStudioConfig(manifest.studio, { sceneIds });
    const ai = parsed.studio?.ai;
    return {
      scenes: parsed.studio?.scenes ?? {},
      ai: {
        rehearsalInstructions: ai?.rehearsalInstructions ?? [],
        discussionPrompts: ai?.discussionPrompts ?? [],
      },
      notesLookup,
    };
  };

  const start: StudioRehearsalManager['start'] = (input) => {
    if (sessions.size >= maxSessions) {
      const oldest = sessions.keys().next().value;
      if (oldest) sessions.delete(oldest);
    }
    const manifest = cloneJson(input.manifest);
    const schedule = buildTimelineSchedule(manifest as StudioManifestLike);
    const spans = computeSceneSpans(manifest as StudioManifestLike);
    const studio = studioFromSessionManifest(manifest);
    const mode: StudioRehearsalMode = input.mode === 'timed' ? 'timed' : 'manual';
    const firstScene = spans.find((span) => span.sceneId === input.sceneId) ?? spans[0] ?? null;
    const startMs = clamp(
      typeof input.startMs === 'number' && Number.isFinite(input.startMs) ? input.startMs : firstScene?.startMs ?? 0,
      0,
      Math.max(0, schedule.durationMs),
    );
    const id = random(8).toString('hex');
    const startedAt = now();
    const session: RehearsalSession = {
      id,
      draftId: input.draftId,
      manifest,
      schedule,
      spans,
      mode,
      playing: input.playing !== false,
      baseElapsedMs: startMs,
      startedAt,
      lastTickElapsedMs: startMs - 1,
      sceneId: firstScene?.sceneId ?? null,
      firedCues: new Set(),
      log: [],
      seq: 0,
      notesByScene: notesOf(manifest),
      rehearsalInstructions: studio.ai.rehearsalInstructions,
      discussionPrompts: studio.ai.discussionPrompts,
      loopRegion: schedule.loopRegion,
    };
    sessions.set(id, session);
    addLog(session, startedAt, startMs, {
      type: 'session-start',
      ...(session.sceneId ? { sceneId: session.sceneId } : {}),
      label: `${mode === 'timed' ? 'Timed' : 'Manual'} rehearsal started`,
    });
    if (session.sceneId) addLog(session, startedAt, startMs, { type: 'scene-enter', sceneId: session.sceneId, label: firstScene?.title });
    return snapshotOf(session);
  };

  const control: StudioRehearsalManager['control'] = (sessionId, action, payload = {}) => {
    const session = sessions.get(sessionId);
    if (!session) return null;
    const at = now();
    let elapsed = sync(session, at);
    switch (action) {
      case 'play':
      case 'resume': {
        if (!session.playing) {
          session.playing = true;
          session.startedAt = at;
          addLog(session, at, elapsed, { type: action === 'play' ? 'play' : 'resume' });
        }
        break;
      }
      case 'pause': {
        if (session.playing) {
          elapsed = currentElapsed(session, at);
          session.baseElapsedMs = elapsed;
          session.playing = false;
          addLog(session, at, elapsed, { type: 'pause' });
        }
        break;
      }
      case 'stop': {
        elapsed = currentElapsed(session, at);
        session.baseElapsedMs = elapsed;
        session.playing = false;
        addLog(session, at, elapsed, { type: 'stop' });
        break;
      }
      case 'seek': {
        const target = clamp(Number(payload.elapsedMs ?? 0), 0, session.schedule.durationMs);
        session.baseElapsedMs = target;
        if (session.playing) session.startedAt = at;
        session.lastTickElapsedMs = target;
        if (typeof payload.sceneId === 'string' && session.spans.some((span) => span.sceneId === payload.sceneId)) {
          session.sceneId = payload.sceneId;
        } else if (session.mode === 'timed') {
          const span = spanAtElapsed(session, target);
          if (span) session.sceneId = span.sceneId;
        }
        addLog(session, at, target, { type: 'seek', label: `Seek to ${Math.round(target)} ms` });
        break;
      }
      case 'next':
      case 'previous':
      case 'goto': {
        const currentIndex = session.spans.findIndex((span) => span.sceneId === session.sceneId);
        let target: SceneSpan | undefined;
        if (action === 'goto') {
          target = session.spans.find((span) => span.sceneId === payload.sceneId);
        } else if (action === 'next') {
          target = session.spans[Math.min(session.spans.length - 1, currentIndex + 1)];
        } else {
          target = session.spans[Math.max(0, currentIndex - 1)];
        }
        if (target) {
          if (session.sceneId && session.sceneId !== target.sceneId) {
            addLog(session, at, elapsed, { type: 'scene-exit', sceneId: session.sceneId });
          }
          session.sceneId = target.sceneId;
          session.baseElapsedMs = target.startMs;
          if (session.playing) session.startedAt = at;
          session.lastTickElapsedMs = target.startMs;
          addLog(session, at, target.startMs, { type: 'advance', sceneId: target.sceneId, label: target.title });
          addLog(session, at, target.startMs, { type: 'scene-enter', sceneId: target.sceneId, label: target.title });
        }
        break;
      }
      case 'reset': {
        session.baseElapsedMs = session.spans[0]?.startMs ?? 0;
        session.playing = false;
        session.lastTickElapsedMs = session.baseElapsedMs - 1;
        session.firedCues.clear();
        session.sceneId = session.spans[0]?.sceneId ?? null;
        addLog(session, at, session.baseElapsedMs, { type: 'reset', label: 'Rehearsal reset' });
        break;
      }
      case 'tick':
      default:
        break;
    }
    return snapshotOf(session);
  };

  const snapshot: StudioRehearsalManager['snapshot'] = (sessionId) => {
    const session = sessions.get(sessionId);
    return session ? snapshotOf(session) : null;
  };

  const stop: StudioRehearsalManager['stop'] = (sessionId) => {
    if (!sessions.has(sessionId)) return false;
    sessions.delete(sessionId);
    return true;
  };

  const simulateAi: StudioRehearsalManager['simulateAi'] = (sessionId, input) => {
    const session = sessions.get(sessionId);
    if (!session) return null;
    const at = now();
    const elapsed = sync(session, at);
    const result = simulateStudioAi(session.manifest, {
      ...input,
      ...(input.sceneId ? {} : session.sceneId ? { sceneId: session.sceneId } : {}),
    });
    addLog(session, at, elapsed, {
      type: 'ai',
      ...(result.sceneId ? { sceneId: result.sceneId } : {}),
      text: result.accepted ? result.reply : result.refused ?? result.reply,
      label: result.proposedAction ?? (result.accepted ? 'Simulated AI turn' : 'Simulated AI refusal'),
    });
    // Accepted rehearsal-only actions advance the rehearsal cursor; nothing
    // reaches the live Stage, the bus or production runtime.
    if (result.accepted && result.proposedAction) {
      if (result.proposedAction === 'next' || result.proposedAction === 'previous') {
        const snap = control(sessionId, result.proposedAction);
        if (snap) return { result, snapshot: snap };
      } else if (result.proposedAction.startsWith('goto:')) {
        const sceneId = result.proposedAction.slice('goto:'.length);
        const snap = control(sessionId, 'goto', { sceneId });
        if (snap) return { result, snapshot: snap };
      }
    }
    return { result, snapshot: snapshotOf(session) };
  };

  return {
    start,
    control,
    snapshot,
    stop,
    simulateAi,
    list: () => [...sessions.keys()],
  };
}
