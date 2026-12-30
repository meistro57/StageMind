// StageMind Cartridge Studio — pure client-side timeline/editor helpers.
//
// These helpers are deterministic and DOM-free so they can run in the browser
// workspace and in offline VM/unit tests. The server remains the authority for
// drafts, validation, rehearsal sessions and publication; this module handles
// presentation geometry, authoritative wall-clock transport and safe manifest
// edit helpers.

export const STUDIO_TRACK_KINDS = ['visual', 'narration', 'music', 'sfx', 'ai'];
export const STUDIO_TRACK_LABELS = {
  visual: 'Visual effects',
  narration: 'Prerecorded narration',
  music: 'Ambient music',
  sfx: 'Sound effects',
  ai: 'GPT-Live & interactive',
};
export const STUDIO_DEFAULT_TRACK_IDS = {
  visual: 'track-visual',
  narration: 'track-narration',
  music: 'track-music',
  sfx: 'track-sfx',
  ai: 'track-ai',
};
export const STUDIO_TRANSITION_STYLES = [
  'fade', 'dissolve', 'crossfade', 'none', 'ease', 'expand', 'converge', 'vortex', 'gather', 'attract',
];
export const STUDIO_LIVING_WORLDS = [
  'cosmic-gravity',
  'emergent-network',
  'resonance-field',
  'mycelium',
  'cellular-membrane',
  'microbial-world',
  'particle-typography',
  'lab-fields',
  'lab-gravity-burst',
  'lab-particle-text',
];
export const STUDIO_AI_SAFE_ACTIONS = [
  'next', 'previous', 'goto', 'canvas-set', 'canvas-reveal', 'canvas-clear', 'mode',
];

export function clamp(value, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return min;
  return Math.min(max, Math.max(min, number));
}

export function formatClock(ms) {
  const total = Math.max(0, Number.isFinite(ms) ? Math.floor(ms) : 0);
  const minutes = Math.floor(total / 60000);
  const seconds = Math.floor((total % 60000) / 1000);
  const tenths = Math.floor((total % 1000) / 100);
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${tenths}`;
}

export function formatDurationMs(ms) {
  const total = Math.max(0, Math.round(Number(ms) || 0));
  if (total < 1000) return `${total} ms`;
  if (total < 60000) return `${(total / 1000).toFixed(1)} s`;
  return `${Math.floor(total / 60000)}m ${Math.floor((total % 60000) / 1000)}s`;
}

export function snapMs(value, options = {}) {
  const raw = Math.max(0, Number.isFinite(Number(value)) ? Number(value) : 0);
  const boundaries = [
    ...(Array.isArray(options.boundaries) ? options.boundaries : []),
    ...(options.snapToScenes === false ? [] : Array.isArray(options.sceneBoundaries) ? options.sceneBoundaries : []),
  ].filter((entry) => Number.isFinite(entry));
  const step = Number.isFinite(options.stepMs) && options.stepMs > 0 ? options.stepMs : 0;
  const threshold = Number.isFinite(options.thresholdMs) ? Math.max(0, options.thresholdMs) : Math.max(step || 0, 140);
  let best = null;
  let distance = Infinity;
  for (const boundary of boundaries) {
    const d = Math.abs(boundary - raw);
    if (d <= threshold && d < distance) {
      best = boundary;
      distance = d;
    }
  }
  if (best !== null) return Math.round(best);
  return step > 0 ? Math.round(raw / step) * step : Math.round(raw);
}

export function msToX(ms, pixelsPerMs, scrollMs = 0) {
  return Math.round((Math.max(0, ms) - scrollMs) * pixelsPerMs);
}

export function xToMs(x, pixelsPerMs, scrollMs = 0, maxMs = Infinity) {
  if (!(pixelsPerMs > 0)) return 0;
  const value = scrollMs + x / pixelsPerMs;
  return clamp(Math.round(value), 0, Number.isFinite(maxMs) ? maxMs : Number.MAX_SAFE_INTEGER);
}

/**
 * Authoritative wall-clock presentation transport. Time is derived from the
 * injected monotonic/wall clock whenever the caller asks; animation frames only
 * trigger redraws.
 */
export function createTransportClock(options = {}) {
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  let durationMs = Math.max(0, Number(options.durationMs) || 0);
  let loopRegion = options.loopRegion ?? null;
  let playing = false;
  let baseMs = Math.max(0, Number(options.startMs) || 0);
  let startedAt = now();
  let lastMs = baseMs;

  function wrap(elapsed) {
    if (loopRegion && loopRegion.endMs > loopRegion.startMs && elapsed >= loopRegion.endMs) {
      const span = loopRegion.endMs - loopRegion.startMs;
      return loopRegion.startMs + ((elapsed - loopRegion.startMs) % span);
    }
    return elapsed;
  }

  function position() {
    if (!playing) return baseMs;
    let elapsed = baseMs + Math.max(0, now() - startedAt);
    elapsed = wrap(elapsed);
    if (!loopRegion && durationMs > 0 && elapsed >= durationMs) {
      elapsed = durationMs;
      playing = false;
      baseMs = elapsed;
      startedAt = now();
    }
    lastMs = elapsed;
    return elapsed;
  }

  return {
    position,
    isPlaying: () => playing,
    duration: () => durationMs,
    setDuration(ms) {
      if (playing) baseMs = position();
      durationMs = Math.max(0, Number(ms) || 0);
      if (baseMs > durationMs) baseMs = durationMs;
      if (playing) startedAt = now();
    },
    setLoopRegion(region) {
      loopRegion = region && region.endMs > region.startMs ? { startMs: region.startMs, endMs: region.endMs } : null;
    },
    play() {
      if (playing) return position();
      playing = true;
      startedAt = now();
      return baseMs;
    },
    pause() {
      if (!playing) return baseMs;
      baseMs = position();
      playing = false;
      return baseMs;
    },
    stop() {
      playing = false;
      baseMs = 0;
      lastMs = 0;
      startedAt = now();
      return 0;
    },
    seek(ms) {
      baseMs = clamp(Number(ms) || 0, 0, durationMs || Number.MAX_SAFE_INTEGER);
      lastMs = baseMs;
      if (playing) startedAt = now();
      return baseMs;
    },
    snapshot() {
      const pos = position();
      return { positionMs: pos, durationMs, playing, loopRegion, lastMs };
    },
  };
}

export function ensureStudio(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return { schemaVersion: 1 };
  if (!manifest.studio || typeof manifest.studio !== 'object' || Array.isArray(manifest.studio)) {
    manifest.studio = {
      schemaVersion: 1,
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
      ai: {
        presenterInstructions: '',
        presentationKnowledge: '',
        sceneContext: {},
        interactionRules: [],
        allowedActions: ['next', 'previous', 'goto', 'canvas-set', 'canvas-reveal', 'canvas-clear'],
        voice: { speed: 1 },
        discussionPrompts: [],
        rehearsalInstructions: [],
      },
    };
  }
  return manifest.studio;
}

export function cloneManifest(manifest) {
  return JSON.parse(JSON.stringify(manifest ?? {}));
}

export function uniqueSceneId(manifest, base = 'scene') {
  const existing = new Set((Array.isArray(manifest?.scenes) ? manifest.scenes : []).map((scene) => scene?.id).filter(Boolean));
  const slug = String(base).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'scene';
  if (!existing.has(slug)) return slug;
  let counter = 2;
  while (existing.has(`${slug}-${counter}`)) counter += 1;
  return `${slug}-${counter}`;
}

export function uniqueVisualId(manifest, base = 'scene') {
  const existing = new Set((Array.isArray(manifest?.visuals) ? manifest.visuals : []).map((visual) => visual?.id).filter(Boolean));
  const slug = String(base).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'scene';
  if (!existing.has(`${slug}-visual`)) return `${slug}-visual`;
  let counter = 2;
  while (existing.has(`${slug}-visual-${counter}`)) counter += 1;
  return `${slug}-visual-${counter}`;
}

export function addScene(manifest, options = {}) {
  const next = cloneManifest(manifest);
  const scenes = Array.isArray(next.scenes) ? next.scenes : [];
  const title = typeof options.title === 'string' && options.title.trim() ? options.title.trim() : `Scene ${scenes.length + 1}`;
  const id = uniqueSceneId(next, options.id ?? title);
  const visualId = uniqueVisualId(next, id);
  const visuals = Array.isArray(next.visuals) ? next.visuals : [];
  visuals.push({
    version: 1,
    id: visualId,
    width: 1280,
    components: [
      {
        kind: 'progressive-text',
        id: `${id}-lines`,
        title,
        illustrative: true,
        source: 'StageMind Cartridge Studio',
        steps: ['First idea', 'Second idea', 'Third idea'],
      },
    ],
  });
  next.visuals = visuals;
  const scene = {
    id,
    title,
    body: 'A new scene ready to shape.',
    visual: visualId,
  };
  const at = Number.isInteger(options.index) ? clamp(options.index, 0, scenes.length) : scenes.length;
  scenes.splice(at, 0, scene);
  next.scenes = scenes;
  const studio = ensureStudio(next);
  studio.scenes = studio.scenes && typeof studio.scenes === 'object' ? studio.scenes : {};
  studio.scenes[id] = { durationMs: 8000, advance: 'manual', transition: { style: 'crossfade', durationMs: 600 } };
  next.title = next.title ?? title;
  return { manifest: next, sceneId: id, visualId };
}

export function duplicateScene(manifest, sceneId) {
  const next = cloneManifest(manifest);
  const scenes = Array.isArray(next.scenes) ? next.scenes : [];
  const index = scenes.findIndex((scene) => scene?.id === sceneId);
  if (index < 0) return { manifest: manifest, sceneId: null, visualId: null };
  const source = cloneManifest(scenes[index]);
  const newId = uniqueSceneId(next, `${source.id}-copy`);
  const sourceVisualId = typeof source.visual === 'string' ? source.visual : null;
  let newVisualId = null;
  if (sourceVisualId && Array.isArray(next.visuals)) {
    const sourceVisual = next.visuals.find((visual) => visual?.id === sourceVisualId);
    if (sourceVisual) {
      newVisualId = uniqueVisualId(next, newId);
      const copiedVisual = cloneManifest(sourceVisual);
      copiedVisual.id = newVisualId;
      next.visuals.push(copiedVisual);
    }
  }
  source.id = newId;
  source.title = `${source.title || newId} (copy)`;
  if (newVisualId) source.visual = newVisualId;
  scenes.splice(index + 1, 0, source);
  next.scenes = scenes;
  const studio = ensureStudio(next);
  studio.scenes = studio.scenes && typeof studio.scenes === 'object' ? studio.scenes : {};
  if (studio.scenes[sceneId]) studio.scenes[newId] = cloneManifest(studio.scenes[sceneId]);
  if (studio.cues && Array.isArray(studio.cues)) {
    for (const cue of studio.cues) {
      if (cue && cue.sceneId === sceneId) {
        cue.sceneId = newId;
        cue.id = `${cue.id}-copy`;
      }
    }
  }
  return { manifest: next, sceneId: newId, visualId: newVisualId };
}

export function deleteScene(manifest, sceneId) {
  const next = cloneManifest(manifest);
  const scenes = Array.isArray(next.scenes) ? next.scenes : [];
  if (scenes.length <= 1) return { manifest: manifest, deleted: false, reason: 'A presentation needs at least one scene.' };
  const index = scenes.findIndex((scene) => scene?.id === sceneId);
  if (index < 0) return { manifest: manifest, deleted: false, reason: 'Scene not found.' };
  const [removed] = scenes.splice(index, 1);
  next.scenes = scenes;
  if (removed && typeof removed.visual === 'string' && Array.isArray(next.visuals)) {
    const stillUsed = scenes.some((scene) => scene?.visual === removed.visual);
    if (!stillUsed) next.visuals = next.visuals.filter((visual) => visual?.id !== removed.visual);
  }
  if (Array.isArray(next.cues)) {
    next.cues = next.cues.filter((cue) => cue?.action?.verb !== 'goto' || cue.action.sceneId !== sceneId);
  }
  if (next.remoteLayout && Array.isArray(next.remoteLayout.buttons)) {
    next.remoteLayout.buttons = next.remoteLayout.buttons.filter((button) => button?.action?.verb !== 'goto' || button.action.sceneId !== sceneId);
  }
  const studio = ensureStudio(next);
  if (studio.scenes && typeof studio.scenes === 'object') delete studio.scenes[sceneId];
  if (Array.isArray(studio.cues)) studio.cues = studio.cues.filter((cue) => cue?.sceneId !== sceneId);
  if (studio.ai && studio.ai.sceneContext && typeof studio.ai.sceneContext === 'object') delete studio.ai.sceneContext[sceneId];
  const fallback = scenes[Math.min(index, scenes.length - 1)]?.id ?? scenes[0]?.id ?? null;
  return { manifest: next, deleted: true, nextSceneId: fallback };
}

export function reorderScene(manifest, sceneId, direction) {
  const next = cloneManifest(manifest);
  const scenes = Array.isArray(next.scenes) ? next.scenes : [];
  const index = scenes.findIndex((scene) => scene?.id === sceneId);
  const target = direction === 'up' || direction === -1 ? index - 1 : direction === 'down' || direction === 1 ? index + 1 : direction;
  if (index < 0 || !Number.isInteger(target) || target < 0 || target >= scenes.length) {
    return { manifest: manifest, moved: false };
  }
  const [entry] = scenes.splice(index, 1);
  scenes.splice(target, 0, entry);
  next.scenes = scenes;
  return { manifest: next, moved: true };
}

export function setSceneDuration(manifest, sceneId, durationMs) {
  const next = cloneManifest(manifest);
  const duration = clamp(durationMs, 500, 600000);
  if (Array.isArray(next.scenes)) {
    for (const scene of next.scenes) if (scene?.id === sceneId) scene.durationMs = duration;
  }
  const studio = ensureStudio(next);
  studio.scenes = studio.scenes && typeof studio.scenes === 'object' ? studio.scenes : {};
  studio.scenes[sceneId] = { ...(studio.scenes[sceneId] || {}), durationMs: duration };
  return next;
}

export function updateSceneInManifest(manifest, sceneId, patch) {
  const next = cloneManifest(manifest);
  const scenes = Array.isArray(next.scenes) ? next.scenes : [];
  const scene = scenes.find((entry) => entry?.id === sceneId);
  if (!scene || !patch || typeof patch !== 'object') return next;
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete scene[key];
    else scene[key] = value;
  }
  return next;
}

export function upsertStudioCue(manifest, cue) {
  const next = cloneManifest(manifest);
  const studio = ensureStudio(next);
  studio.cues = Array.isArray(studio.cues) ? studio.cues : [];
  if (!studio.tracks || !Array.isArray(studio.tracks)) studio.tracks = [];
  const index = studio.cues.findIndex((entry) => entry?.id === cue.id);
  if (index >= 0) studio.cues[index] = { ...studio.cues[index], ...cue };
  else studio.cues.push(cue);
  return next;
}

export function moveClipInManifest(manifest, clip, startMs, options = {}) {
  const snapped = snapMs(startMs, options);
  if (!clip) return manifest;
  if (clip.source === 'scene' && clip.sceneId) {
    const delta = snapped - clip.startMs;
    const current = clip.durationMs;
    return setSceneDuration(manifest, clip.sceneId, Math.max(500, current - delta));
  }
  const next = cloneManifest(manifest);
  const studio = ensureStudio(next);
  studio.cues = Array.isArray(studio.cues) ? studio.cues : [];
  let cue = studio.cues.find((entry) => entry?.id === clip.id)
    ?? (clip.audioCueId ? studio.cues.find((entry) => entry?.audioCueId === clip.audioCueId) : null);
  if (!cue) {
    cue = {
      id: clip.audioCueId ? `studio-${clip.audioCueId}` : clip.id,
      trackId: clip.trackId,
      kind: clip.kind,
      label: clip.label,
      startMs: snapped,
      durationMs: clip.durationMs,
      ...(clip.sceneId ? { sceneId: clip.sceneId } : {}),
      ...(clip.assetId ? { assetId: clip.assetId } : {}),
      ...(clip.audioCueId ? { audioCueId: clip.audioCueId } : {}),
      ...(clip.action ? { action: clip.action } : {}),
      ...(clip.prompt ? { prompt: clip.prompt } : {}),
    };
    studio.cues.push(cue);
  } else {
    cue.startMs = snapped;
  }
  return next;
}

export function trimClipInManifest(manifest, clip, edge, deltaMs, options = {}) {
  if (!clip) return manifest;
  if (clip.source === 'scene' && clip.sceneId && edge === 'end') {
    return setSceneDuration(manifest, clip.sceneId, Math.max(500, clip.durationMs + deltaMs));
  }
  const next = cloneManifest(manifest);
  const studio = ensureStudio(next);
  studio.cues = Array.isArray(studio.cues) ? studio.cues : [];
  let cue = studio.cues.find((entry) => entry?.id === clip.id)
    ?? (clip.audioCueId ? studio.cues.find((entry) => entry?.audioCueId === clip.audioCueId) : null);
  if (!cue) {
    cue = {
      id: clip.audioCueId ? `studio-${clip.audioCueId}` : clip.id,
      trackId: clip.trackId,
      kind: clip.kind,
      label: clip.label,
      startMs: clip.startMs,
      durationMs: clip.durationMs,
      ...(clip.sceneId ? { sceneId: clip.sceneId } : {}),
      ...(clip.assetId ? { assetId: clip.assetId } : {}),
      ...(clip.audioCueId ? { audioCueId: clip.audioCueId } : {}),
      ...(clip.action ? { action: clip.action } : {}),
    };
    studio.cues.push(cue);
  }
  const minDuration = options.minDurationMs ?? 100;
  if (edge === 'start') {
    const maxDelta = cue.durationMs - minDuration;
    const applied = clamp(deltaMs, -cue.startMs, maxDelta);
    cue.startMs += applied;
    cue.durationMs -= applied;
    cue.trimStartMs = Math.max(0, (cue.trimStartMs ?? 0) + applied);
  } else {
    const nextDuration = Math.max(minDuration, cue.durationMs + deltaMs);
    cue.durationMs = nextDuration;
    cue.trimEndMs = Math.max(0, (cue.trimEndMs ?? 0) + Math.max(0, deltaMs));
  }
  return next;
}

export function saveEffectsLook(manifest, look) {
  if (!look || typeof look.name !== 'string' || !look.name.trim()) return manifest;
  const next = cloneManifest(manifest);
  const studio = ensureStudio(next);
  studio.looks = Array.isArray(studio.looks) ? studio.looks : [];
  const existing = studio.looks.findIndex((entry) => entry?.name === look.name);
  const normalized = {
    name: look.name.trim().slice(0, 60),
    sceneId: typeof look.sceneId === 'string' && look.sceneId ? look.sceneId : 'cosmic-gravity',
    params: look.params && typeof look.params === 'object' ? { ...look.params } : {},
  };
  if (existing >= 0) studio.looks[existing] = normalized;
  else studio.looks.push(normalized);
  return next;
}

export function applyLookToScene(manifest, sceneId, lookName) {
  const next = cloneManifest(manifest);
  const studio = ensureStudio(next);
  const look = Array.isArray(studio.looks) ? studio.looks.find((entry) => entry?.name === lookName) : null;
  if (!look) return manifest;
  studio.scenes = studio.scenes && typeof studio.scenes === 'object' ? studio.scenes : {};
  const current = studio.scenes[sceneId] || {};
  studio.scenes[sceneId] = {
    ...current,
    world: { sceneId: look.sceneId, params: { ...(look.params || {}) }, look: look.name },
  };
  return next;
}

export function assetUrl(draftId, path) {
  return `/api/studio/asset?draftId=${encodeURIComponent(draftId)}&path=${encodeURIComponent(path)}`;
}

export function assetCategoryForExtension(filename) {
  const lower = String(filename || '').toLowerCase();
  if (/\.(png|jpe?g|gif|webp|avif)$/.test(lower)) return 'image';
  if (/\.(wav|mp3|m4a|ogg|opus|aac|flac)$/.test(lower)) return 'audio';
  if (/\.(mp4|webm|mov)$/.test(lower)) return 'video';
  return 'document';
}
