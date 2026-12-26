// StageMind Cartridge Studio workspace controller (Mission 026).
//
// A dedicated, responsive authoring workspace. Draft edits are local to the
// Studio draft and autosaved through /api/studio; previews use the production
// visual renderer and Living Worlds renderers; the audience stage is never
// commanded from here. Publication/export are explicit, validated actions.

import { mountVisual } from './visual.js';
import { mountLivingSceneBlock } from './living-scenes.js';
import { mountLivingLabBlock } from './living-lab.js';
import { isLivingLabSceneId } from './living-worlds-renderers.js';
import {
  STUDIO_AI_SAFE_ACTIONS,
  STUDIO_DEFAULT_TRACK_IDS,
  STUDIO_LIVING_WORLDS,
  STUDIO_TRACK_KINDS,
  STUDIO_TRACK_LABELS,
  STUDIO_TRANSITION_STYLES,
  addScene,
  applyLookToScene,
  assetUrl,
  clamp,
  cloneManifest,
  createTransportClock,
  deleteScene,
  duplicateScene,
  ensureStudio,
  formatClock,
  formatDurationMs,
  moveClipInManifest,
  reorderScene,
  saveEffectsLook,
  setSceneDuration,
  snapMs,
  trimClipInManifest,
  updateSceneInManifest,
} from './studio-core.js';
import {
  NODE_COMPOSER_NODE_TYPES,
  NODE_COMPOSER_REGISTRY,
  NODE_COMPOSER_VISUAL_TEMPLATES,
  addNode as addGraphNode,
  cloneGraph,
  connectPorts as connectGraphPorts,
  deleteNode as deleteGraphNode,
  disconnectEdge as disconnectGraphEdge,
  disconnectNodeEdges as disconnectGraphNodeEdges,
  graphNodeLabel,
  moveNode as moveGraphNode,
  setGraphPrivateNotes,
  starterGraph,
  updateNodeProperties as updateGraphNodeProperties,
} from './node-composer.js';

const byId = (id) => document.getElementById(id);
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const ui = {
  draftsSelect: byId('studio-draft-select'),
  draftNew: byId('studio-draft-new'),
  draftFromProduction: byId('studio-draft-from-production'),
  draftImport: byId('studio-draft-import'),
  draftImportFile: byId('studio-draft-import-file'),
  save: byId('studio-save'),
  undo: byId('studio-undo'),
  redo: byId('studio-redo'),
  dirty: byId('studio-dirty'),
  validate: byId('studio-validate'),
  exportBtn: byId('studio-export'),
  exportPrivate: byId('studio-export-private'),
  publish: byId('studio-publish'),
  duplicate: byId('studio-duplicate'),
  modeAuthor: byId('studio-mode-author'),
  modeRehearse: byId('studio-mode-rehearse'),
  status: byId('studio-status'),
  findings: byId('studio-findings'),
  sceneCount: byId('studio-scene-count'),
  sceneList: byId('studio-scene-list'),
  sceneAdd: byId('studio-scene-add'),
  sceneDuplicate: byId('studio-scene-duplicate'),
  sceneDelete: byId('studio-scene-delete'),
  sceneUp: byId('studio-scene-up'),
  sceneDown: byId('studio-scene-down'),
  duration: byId('studio-duration'),
  clock: byId('studio-clock'),
  targetDuration: byId('studio-target-duration'),
  previewStage: byId('studio-preview-stage'),
  previewBackdrop: byId('studio-preview-backdrop'),
  previewVisual: byId('studio-preview-visual'),
  previewLiving: byId('studio-preview-living'),
  previewKicker: byId('studio-preview-kicker'),
  previewTitle: byId('studio-preview-title'),
  previewBody: byId('studio-preview-body'),
  previewOverlay: byId('studio-preview-overlay'),
  previewFullscreen: byId('studio-preview-fullscreen'),
  previewExitFullscreen: byId('studio-preview-exit-fullscreen'),
  transportPlay: byId('studio-transport-play'),
  transportPause: byId('studio-transport-pause'),
  transportStop: byId('studio-transport-stop'),
  transportPrev: byId('studio-transport-prev'),
  transportNext: byId('studio-transport-next'),
  timelineZoom: byId('studio-timeline-zoom'),
  snapToggle: byId('studio-snap-toggle'),
  loopStart: byId('studio-loop-start'),
  loopEnd: byId('studio-loop-end'),
  loopApply: byId('studio-loop-apply'),
  loopClear: byId('studio-loop-clear'),
  timelineScroll: byId('studio-timeline-scroll'),
  timelineContent: byId('studio-timeline-content'),
  timelineRuler: byId('studio-timeline-ruler'),
  timelineTracks: byId('studio-timeline-tracks'),
  loopOverlay: byId('studio-loop-overlay'),
  playhead: byId('studio-playhead'),
  timelinePosition: byId('studio-timeline-position'),
  timelineDuration: byId('studio-timeline-duration'),
  timelineScene: byId('studio-timeline-scene'),
  timelineAddCue: byId('studio-timeline-add-cue'),
  tabs: Array.from(document.querySelectorAll('[data-studio-tab]')),
  tabScene: byId('studio-inspector-scene'),
  tabAi: byId('studio-inspector-ai'),
  tabAssets: byId('studio-inspector-assets'),
  tabHistory: byId('studio-inspector-history'),
  // scene inspector
  sceneTitle: byId('studio-scene-title'),
  sceneBody: byId('studio-scene-body'),
  sceneVisual: byId('studio-scene-visual'),
  sceneWorld: byId('studio-scene-world'),
  scenePreset: byId('studio-scene-preset'),
  sceneWorldParams: byId('studio-scene-world-params'),
  sceneLook: byId('studio-scene-look'),
  sceneLookApply: byId('studio-scene-look-apply'),
  sceneLookSave: byId('studio-scene-look-save'),
  sceneDuration: byId('studio-scene-duration'),
  sceneAdvance: byId('studio-scene-advance'),
  sceneTransition: byId('studio-scene-transition'),
  sceneTransitionMs: byId('studio-scene-transition-ms'),
  sceneBackground: byId('studio-scene-background'),
  sceneFontFamily: byId('studio-scene-font-family'),
  sceneFontSize: byId('studio-scene-font-size'),
  sceneFontColor: byId('studio-scene-font-color'),
  sceneAlign: byId('studio-scene-align'),
  sceneMusic: byId('studio-scene-music'),
  sceneLoop: byId('studio-scene-loop'),
  scenePersistent: byId('studio-scene-persistent'),
  sceneIntermission: byId('studio-scene-intermission'),
  sceneVolume: byId('studio-scene-volume'),
  sceneCrossfade: byId('studio-scene-crossfade'),
  sceneNotes: byId('studio-scene-notes'),
  interactiveList: byId('studio-interactive-list'),
  interactiveLabel: byId('studio-interactive-label'),
  interactiveKind: byId('studio-interactive-kind'),
  interactiveAdd: byId('studio-interactive-add'),
  sceneNarration: byId('studio-scene-narration'),
  sceneNarrationAudio: byId('studio-scene-narration-audio'),
  // AI
  aiInstructions: byId('studio-ai-instructions'),
  aiKnowledge: byId('studio-ai-knowledge'),
  aiSceneContext: byId('studio-ai-scene-context'),
  aiRules: byId('studio-ai-rules'),
  aiActions: byId('studio-ai-actions'),
  aiVoiceModel: byId('studio-ai-voice-model'),
  aiVoiceName: byId('studio-ai-voice-name'),
  aiVoiceSpeed: byId('studio-ai-voice-speed'),
  aiVoiceLanguage: byId('studio-ai-voice-language'),
  aiPrompts: byId('studio-ai-prompts'),
  aiRehearsal: byId('studio-ai-rehearsal'),
  aiValidate: byId('studio-ai-validate'),
  aiValidation: byId('studio-ai-validation'),
  aiPrompt: byId('studio-ai-prompt'),
  aiSimAction: byId('studio-ai-sim-action'),
  aiSimScene: byId('studio-ai-sim-scene'),
  aiSimulate: byId('studio-ai-simulate'),
  aiResult: byId('studio-ai-result'),
  // assets
  assetFile: byId('studio-asset-file'),
  assetKind: byId('studio-asset-kind'),
  assetAudioKind: byId('studio-asset-audio-kind'),
  assetLabel: byId('studio-asset-label'),
  assetImport: byId('studio-asset-import'),
  assetSummary: byId('studio-asset-summary'),
  assetMissing: byId('studio-asset-missing'),
  assetDuplicates: byId('studio-asset-duplicates'),
  assetList: byId('studio-asset-list'),
  // history
  historyRefresh: byId('studio-history-refresh'),
  historyList: byId('studio-history-list'),
  duplicateId: byId('studio-duplicate-id'),
  duplicateTitle: byId('studio-duplicate-title'),
  duplicateCreate: byId('studio-duplicate-create'),
  // rehearsal
  rehearsalPanel: byId('studio-rehearsal-panel'),
  rehearsalStart: byId('studio-rehearsal-start'),
  rehearsalStop: byId('studio-rehearsal-stop'),
  rehearsalClock: byId('studio-rehearsal-clock'),
  rehearsalDuration: byId('studio-rehearsal-duration'),
  rehearsalProgress: byId('studio-rehearsal-progress'),
  rehearsalScene: byId('studio-rehearsal-scene'),
  rehearsalMode: byId('studio-rehearsal-mode'),
  rehearsalPause: byId('studio-rehearsal-pause'),
  rehearsalResume: byId('studio-rehearsal-resume'),
  rehearsalPrev: byId('studio-rehearsal-prev'),
  rehearsalNext: byId('studio-rehearsal-next'),
  rehearsalSeek: byId('studio-rehearsal-seek'),
  rehearsalSeekBtn: byId('studio-rehearsal-seek-btn'),
  rehearsalNotes: byId('studio-rehearsal-notes'),
  rehearsalMixer: byId('studio-rehearsal-mixer'),
  rehearsalVisual: byId('studio-rehearsal-visual'),
  rehearsalUpcoming: byId('studio-rehearsal-upcoming'),
  rehearsalAiPrompt: byId('studio-rehearsal-ai-prompt'),
  rehearsalAiRun: byId('studio-rehearsal-ai-run'),
  rehearsalAiOutput: byId('studio-rehearsal-ai-output'),
  rehearsalLog: byId('studio-rehearsal-log'),
  // workspace + node composer
  workspaceCartridge: byId('studio-workspace-cartridge'),
  workspaceComposer: byId('studio-workspace-composer'),
  cartridgeWorkspace: byId('studio-cartridge-workspace'),
  graphOwnership: byId('studio-graph-ownership'),
  openComposer: byId('studio-open-composer'),
  composerPanel: byId('studio-composer-panel'),
  composerCreateGraph: byId('composer-create-graph'),
  composerValidate: byId('composer-validate'),
  composerCompile: byId('composer-compile'),
  composerFit: byId('composer-fit'),
  composerZoomOut: byId('composer-zoom-out'),
  composerZoomIn: byId('composer-zoom-in'),
  composerZoomLabel: byId('composer-zoom-label'),
  composerNotice: byId('composer-notice'),
  composerPalette: byId('composer-palette'),
  composerNodeList: byId('composer-node-list'),
  composerEdgeList: byId('composer-edge-list'),
  composerConnectFromNode: byId('composer-connect-from-node'),
  composerConnectFromPort: byId('composer-connect-from-port'),
  composerConnectToNode: byId('composer-connect-to-node'),
  composerConnectToPort: byId('composer-connect-to-port'),
  composerConnect: byId('composer-connect'),
  composerCanvas: byId('composer-canvas'),
  composerViewport: byId('composer-viewport'),
  composerEdges: byId('composer-edges'),
  composerNodes: byId('composer-nodes'),
  composerInspectorTitle: byId('composer-inspector-title'),
  composerInspector: byId('composer-inspector'),
  composerDeleteNode: byId('composer-delete-node'),
  composerDisconnectNode: byId('composer-disconnect-node'),
  composerFindings: byId('composer-findings'),
  composerCompileSummary: byId('composer-compile-summary'),
  composerPreviewScene: byId('composer-preview-scene'),
  composerPreviewStage: byId('composer-preview-stage'),
  composerPreviewMeta: byId('composer-preview-meta'),
};

const state = {
  drafts: [],
  draftId: null,
  manifest: null,
  revision: 0,
  dirty: false,
  selectedSceneId: null,
  selectedClipId: null,
  activeTab: 'scene',
  timeline: null,
  pixelsPerMs: 0.035,
  zoom: 1,
  snapEnabled: true,
  autosaveTimer: null,
  assetReport: null,
  history: [],
  waveformCache: new Map(),
  livingInstance: null,
  livingKey: null,
  pointerDrag: null,
  transportTicker: null,
  rehearsal: { sessionId: null, snapshot: null, pollTimer: null, isolated: true },
  saving: false,
  lastSavedAt: 0,
  workspace: 'cartridge',
  selectedNodeId: null,
  selectedEdgeId: null,
  composer: {
    panX: 24,
    panY: 24,
    zoom: 1,
    pendingOutput: null,
    findings: [],
    preflightFindings: [],
    compiled: null,
    previewSceneId: null,
    dragging: null,
    panning: null,
  },
};

const clock = createTransportClock({
  now: () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()),
  durationMs: 0,
});

function say(text, error = false) {
  if (!ui.status) return;
  ui.status.textContent = text;
  ui.status.dataset.error = String(Boolean(error));
}

async function api(path, options = {}) {
  const init = { method: options.method ?? 'GET', headers: { ...(options.headers ?? {}) } };
  if (options.body !== undefined) {
    if (options.body instanceof Blob || options.body instanceof ArrayBuffer || ArrayBuffer.isView(options.body)) {
      init.body = options.body;
    } else if (typeof options.body === 'string') {
      init.body = options.body;
    } else {
      init.body = JSON.stringify(options.body);
      init.headers['content-type'] = 'application/json';
    }
  }
  const response = await fetch(path, init);
  let body;
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) body = await response.json().catch(() => null);
  else body = await response.text().catch(() => '');
  return { ok: response.ok, status: response.status, body };
}

function markDirty(dirty = true) {
  state.dirty = dirty;
  if (ui.dirty) {
    ui.dirty.dataset.dirty = String(dirty);
    ui.dirty.textContent = dirty ? 'Unsaved changes' : 'Saved';
  }
}

function scheduleAutosave() {
  if (state.autosaveTimer) clearTimeout(state.autosaveTimer);
  state.autosaveTimer = setTimeout(() => {
    state.autosaveTimer = null;
    if (state.dirty && state.draftId && !state.saving) void saveDraft({ autosave: true, quiet: true });
  }, 1200);
}

function syncDraftButtons() {
  if (ui.undo) ui.undo.disabled = !state.draftId;
  if (ui.redo) ui.redo.disabled = !state.draftId;
  if (ui.save) ui.save.disabled = !state.draftId;
}

function studioConfig() {
  return state.manifest ? ensureStudio(state.manifest) : null;
}

function scenes() {
  return Array.isArray(state.manifest?.scenes) ? state.manifest.scenes : [];
}

function currentScene() {
  const list = scenes();
  return list.find((scene) => scene?.id === state.selectedSceneId) ?? list[0] ?? null;
}

function currentSceneSettings() {
  const scene = currentScene();
  const studio = studioConfig();
  if (!scene || !studio) return {};
  studio.scenes = studio.scenes && typeof studio.scenes === 'object' ? studio.scenes : {};
  studio.scenes[scene.id] = studio.scenes[scene.id] && typeof studio.scenes[scene.id] === 'object' ? studio.scenes[scene.id] : {};
  return studio.scenes[scene.id];
}

function audioAssets() {
  const audio = state.manifest?.audio;
  return audio && Array.isArray(audio.assets) ? audio.assets : [];
}

function manifestVisuals() {
  return Array.isArray(state.manifest?.visuals) ? state.manifest.visuals : [];
}

function allAssetPaths() {
  return (state.assetReport?.assets ?? []).map((asset) => asset.path);
}

function audioAssetPaths() {
  const list = allAssetPaths().filter((path) => /\.(wav|mp3|m4a|ogg|opus|aac|flac)$/i.test(path));
  for (const asset of audioAssets()) if (asset?.file && !list.includes(asset.file)) list.push(asset.file);
  return list;
}

// --- client timeline builder ----------------------------------------------

function clientTimeline(manifest) {
  const studio = manifest?.studio && typeof manifest.studio === 'object' ? manifest.studio : {};
  const presentation = studio.presentation && typeof studio.presentation === 'object' ? studio.presentation : {};
  const defaultDuration = Number.isFinite(presentation.defaultSceneDurationMs) ? presentation.defaultSceneDurationMs : 8000;
  const sceneList = Array.isArray(manifest?.scenes) ? manifest.scenes : [];
  const spans = [];
  let cursor = 0;
  sceneList.forEach((scene, index) => {
    const settings = studio.scenes && studio.scenes[scene.id] ? studio.scenes[scene.id] : {};
    const durationMs = Number.isFinite(settings.durationMs) ? settings.durationMs : defaultDuration;
    spans.push({
      sceneId: scene.id,
      title: scene.title ?? scene.id,
      index,
      startMs: cursor,
      endMs: cursor + durationMs,
      durationMs,
      advance: settings.advance === 'timed' ? 'timed' : 'manual',
      transition: settings.transition && typeof settings.transition === 'object'
        ? { style: settings.transition.style ?? 'crossfade', durationMs: Number(settings.transition.durationMs) || 600 }
        : { style: 'crossfade', durationMs: 600 },
    });
    cursor += durationMs;
  });
  const durationMs = spans.length ? spans[spans.length - 1].endMs : 0;
  const spanById = new Map(spans.map((span) => [span.sceneId, span]));
  const tracks = [];
  for (const track of Array.isArray(studio.tracks) ? studio.tracks : []) {
    if (!track || typeof track !== 'object' || !track.id) continue;
    tracks.push({ id: track.id, name: track.name ?? track.id, kind: STUDIO_TRACK_KINDS.includes(track.kind) ? track.kind : 'visual', muted: track.muted === true, locked: track.locked === true, volume: Number.isFinite(track.volume) ? track.volume : 1, clips: [] });
  }
  for (const kind of STUDIO_TRACK_KINDS) {
    if (!tracks.some((track) => track.kind === kind)) {
      tracks.push({ id: STUDIO_DEFAULT_TRACK_IDS[kind], name: STUDIO_TRACK_LABELS[kind], kind, muted: false, locked: false, volume: 1, clips: [] });
    }
  }
  const clips = [];
  for (const span of spans) {
    clips.push({
      id: `scene:${span.sceneId}`, trackId: STUDIO_DEFAULT_TRACK_IDS.visual, kind: 'visual',
      label: span.title, startMs: span.startMs, endMs: span.endMs, durationMs: span.durationMs,
      source: 'scene', editable: true, sceneId: span.sceneId,
    });
  }
  for (const scene of sceneList) {
    const span = spanById.get(scene.id);
    if (!span || !scene.narration) continue;
    const script = typeof scene.narration.script === 'string' ? scene.narration.script : '';
    const audio = typeof scene.narration.audio === 'string' ? scene.narration.audio : '';
    if (!script && !audio) continue;
    clips.push({
      id: `narration:${scene.id}`, trackId: STUDIO_DEFAULT_TRACK_IDS.narration, kind: 'narration',
      label: script ? script.slice(0, 64) : `Narration · ${span.title}`, startMs: span.startMs,
      endMs: span.endMs, durationMs: span.durationMs, source: 'narration', editable: true,
      sceneId: scene.id, ...(audio ? { assetId: audio } : {}),
    });
  }
  const audioCues = Array.isArray(manifest?.audio?.cues) ? manifest.audio.cues : [];
  for (const cue of audioCues) {
    if (!cue || typeof cue !== 'object' || !cue.id) continue;
    const span = cue.sceneId ? spanById.get(cue.sceneId) : null;
    const offset = Math.max(0, Number(cue.offsetMs) || 0);
    const startMs = span ? (cue.trigger === 'scene-exit' ? span.endMs : span.startMs) + offset : offset;
    const channel = cue.channel === 'music' || cue.channel === 'narration' ? cue.channel : 'sfx';
    const duration = Math.max(500, (Number(cue.fadeMs) || 600) * 2);
    clips.push({
      id: `audio:${cue.id}`, trackId: STUDIO_DEFAULT_TRACK_IDS[channel], kind: channel,
      label: cue.name ?? `Audio cue ${cue.id}`, startMs, endMs: startMs + duration, durationMs: duration,
      source: 'audio', editable: true, ...(cue.sceneId ? { sceneId: cue.sceneId } : {}),
      ...(typeof cue.asset === 'string' ? { assetId: cue.asset } : {}), audioCueId: cue.id,
      ...(typeof cue.action === 'string' ? { action: cue.action } : {}), ...(cue.loop === true ? { loop: true } : {}),
    });
  }
  for (const cue of Array.isArray(studio.cues) ? studio.cues : []) {
    if (!cue || typeof cue !== 'object' || !cue.id) continue;
    if (clips.some((clip) => clip.id === cue.id)) continue;
    if (cue.audioCueId && clips.some((clip) => clip.audioCueId === cue.audioCueId)) continue;
    const kind = STUDIO_TRACK_KINDS.includes(cue.kind) ? cue.kind : 'visual';
    const trackId = tracks.some((track) => track.id === cue.trackId) ? cue.trackId : STUDIO_DEFAULT_TRACK_IDS[kind];
    const duration = Number.isFinite(cue.durationMs) ? cue.durationMs : 1000;
    clips.push({
      id: cue.id, trackId, kind, label: cue.label ?? cue.id,
      startMs: Math.max(0, Number(cue.startMs) || 0), endMs: Math.max(0, Number(cue.startMs) || 0) + duration,
      durationMs: duration, source: 'studio', editable: true,
      ...(cue.sceneId ? { sceneId: cue.sceneId } : {}), ...(cue.assetId ? { assetId: cue.assetId } : {}),
      ...(cue.audioCueId ? { audioCueId: cue.audioCueId } : {}), ...(cue.action ? { action: cue.action } : {}),
      ...(cue.prompt ? { prompt: cue.prompt } : {}),
    });
  }
  for (const clip of clips) {
    let track = tracks.find((entry) => entry.id === clip.trackId);
    if (!track) track = tracks.find((entry) => entry.kind === clip.kind);
    if (track) track.clips.push(clip);
  }
  for (const track of tracks) track.clips.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a.id.localeCompare(b.id));
  return {
    durationMs,
    loopRegion: presentation.loopRegion && presentation.loopRegion.endMs > presentation.loopRegion.startMs ? presentation.loopRegion : null,
    snapToScenes: presentation.snapToScenes !== false,
    snapToTimeMs: Number.isFinite(presentation.snapToTimeMs) ? presentation.snapToTimeMs : 250,
    scenes: spans,
    tracks,
    markers: spans.map((span) => ({ id: `marker:${span.sceneId}`, sceneId: span.sceneId, label: span.title, startMs: span.startMs, kind: 'scene' })),
  };
}

function sceneAtElapsed(ms) {
  const timeline = state.timeline;
  if (!timeline || timeline.scenes.length === 0) return null;
  for (let index = timeline.scenes.length - 1; index >= 0; index -= 1) {
    if (ms >= timeline.scenes[index].startMs) return timeline.scenes[index];
  }
  return timeline.scenes[0];
}

function refreshTimelineState() {
  state.timeline = clientTimeline(state.manifest);
  state.pixelsPerMs = 0.035 * state.zoom;
  clock.setDuration(state.timeline.durationMs);
  clock.setLoopRegion(state.timeline.loopRegion);
}

// --- rendering -------------------------------------------------------------

function renderSceneList() {
  if (!ui.sceneList) return;
  ui.sceneList.replaceChildren();
  const sceneList = scenes();
  if (ui.sceneCount) ui.sceneCount.textContent = String(sceneList.length);
  sceneList.forEach((scene, index) => {
    const item = el('button', 'studio-scene-item');
    item.type = 'button';
    item.dataset.sceneId = scene.id;
    item.setAttribute('aria-current', String(scene.id === state.selectedSceneId));
    item.appendChild(el('span', 'studio-scene-index', String(index + 1).padStart(2, '0')));
    item.appendChild(el('span', 'studio-scene-name', scene.title || scene.id));
    item.addEventListener('click', () => selectScene(scene.id));
    const li = el('li');
    li.appendChild(item);
    ui.sceneList.appendChild(li);
  });
  if (ui.duration) ui.duration.textContent = formatDurationMs(state.timeline?.durationMs ?? 0);
  if (ui.timelineDuration) ui.timelineDuration.textContent = formatClock(state.timeline?.durationMs ?? 0);
  const target = studioConfig()?.presentation?.targetDurationMs;
  if (ui.targetDuration) ui.targetDuration.textContent = target ? formatDurationMs(target) : 'Not set';
}

function selectScene(sceneId) {
  if (!sceneId) return;
  state.selectedSceneId = sceneId;
  state.selectedClipId = null;
  renderSceneList();
  renderPreview();
  renderInspector();
  hydrateWaveforms();
  updatePlayhead(clock.position());
}

function setPreviewBackground(scene) {
  if (!ui.previewBackdrop) return;
  const settings = state.manifest?.studio?.scenes?.[scene?.id] ?? {};
  const background = typeof settings.background === 'string' && settings.background.trim()
    ? settings.background.trim()
    : '#120c07';
  if (/^#[0-9a-fA-F]{3,8}$/.test(background) || /^[a-zA-Z0-9(),.%\s-]+$/.test(background)) {
    ui.previewBackdrop.style.background = background.includes('gradient') ? background : `radial-gradient(ellipse at center, ${background}, #0b0805 78%)`;
  }
}

function unmountLiving() {
  try {
    state.livingInstance?.unmount?.();
  } catch {
    // best effort
  }
  state.livingInstance = null;
  state.livingKey = null;
}

function renderPreview(explicitScene = null) {
  const scene = explicitScene ?? currentScene();
  const sceneList = scenes();
  if (!scene) {
    if (ui.previewTitle) ui.previewTitle.textContent = 'No scene';
    if (ui.previewVisual) ui.previewVisual.replaceChildren();
    return;
  }
  const index = Math.max(0, sceneList.findIndex((entry) => entry.id === scene.id));
  const settings = state.manifest?.studio?.scenes?.[scene.id] ?? {};
  setPreviewBackground(scene);

  if (ui.previewKicker) ui.previewKicker.textContent = `Scene ${index + 1} / ${sceneList.length} · ${scene.id}`;
  if (ui.previewTitle) ui.previewTitle.textContent = scene.title ?? '';
  if (ui.previewBody) ui.previewBody.textContent = scene.body ?? '';
  const family = settings.typography?.family === 'mono' ? 'var(--hive-font-mono)' : settings.typography?.family === 'body' ? 'var(--hive-font-body)' : 'var(--hive-font-display)';
  const size = Number.isFinite(settings.typography?.size) ? `${settings.typography.size}px` : '';
  const color = /^#[0-9a-fA-F]{6}$/.test(settings.typography?.color ?? '') ? settings.typography.color : '';
  const align = settings.typography?.align === 'center' ? 'center' : settings.typography?.align === 'right' ? 'right' : 'left';
  if (ui.previewTitle) {
    ui.previewTitle.style.fontFamily = family;
    ui.previewTitle.style.fontSize = size;
    ui.previewTitle.style.color = color;
    ui.previewTitle.style.textAlign = align;
  }
  if (ui.previewBody) ui.previewBody.style.textAlign = align;

  const world = settings.world;
  const visualDoc = scene.visual ? manifestVisuals().find((visual) => visual?.id === scene.visual) : null;
  const hasWorld = world && typeof world.sceneId === 'string' && STUDIO_LIVING_WORLDS.includes(world.sceneId);
  if (hasWorld) {
    unmountLiving();
    const key = JSON.stringify({ sceneId: world.sceneId, preset: world.preset, params: world.params, look: world.look });
    if (state.livingKey !== key) {
      if (ui.previewVisual) ui.previewVisual.replaceChildren();
      if (ui.previewLiving) {
        ui.previewLiving.hidden = false;
        ui.previewLiving.replaceChildren();
        try {
          const props = {
            sceneId: world.sceneId,
            title: scene.title ?? '',
            caption: scene.body ?? '',
            illustrative: true,
            source: 'StageMind Cartridge Studio preview',
            params: world.params && typeof world.params === 'object' ? world.params : {},
            playback: { playing: true, speed: 1, maxFps: 30, seed: 1 },
            transition: { style: 'fade', durationMs: 400 },
          };
          const block = { id: `studio-preview-${scene.id}`, kind: 'living-scene', region: 'main', props };
          const doc = document;
          if (isLivingLabSceneId(world.sceneId)) {
            state.livingInstance = mountLivingLabBlock(doc, block, { reducedMotion: false });
          } else if (typeof mountLivingSceneBlock === 'function') {
            state.livingInstance = mountLivingSceneBlock(doc, block, { reducedMotion: false });
          }
          if (state.livingInstance?.element) ui.previewLiving.appendChild(state.livingInstance.element);
          else if (state.livingInstance?.root) ui.previewLiving.appendChild(state.livingInstance.root);
          state.livingKey = key;
        } catch (error) {
          state.livingKey = null;
          if (ui.previewOverlay) ui.previewOverlay.textContent = `World preview unavailable: ${error?.message ?? error}`;
        }
      }
    }
  } else {
    unmountLiving();
    if (ui.previewLiving) {
      ui.previewLiving.hidden = true;
      ui.previewLiving.replaceChildren();
    }
    if (ui.previewVisual) {
      ui.previewVisual.replaceChildren();
      if (visualDoc) {
        try {
          mountVisual(ui.previewVisual, visualDoc, { reducedMotion: false });
        } catch (error) {
          ui.previewVisual.textContent = `Visual preview unavailable: ${error?.message ?? error}`;
        }
      }
    }
  }
  if (ui.previewOverlay) {
    const transition = settings.transition ?? { style: 'crossfade', durationMs: 600 };
    const audio = scene.audio?.music ? ` · music ${scene.audio.music}` : '';
    ui.previewOverlay.textContent = `${hasWorld ? `World: ${world.sceneId}` : visualDoc ? `Visual: ${visualDoc.id}` : 'Text only'} · ${transition.style} ${transition.durationMs} ms${audio}`;
  }
}

function setField(element, value) {
  if (!element) return;
  if (element.type === 'checkbox') element.checked = Boolean(value);
  else element.value = value === undefined || value === null ? '' : String(value);
}

function renderInspector() {
  const scene = currentScene();
  if (!scene) return;
  const settings = currentSceneSettings();
  const world = settings.world ?? {};
  const typography = settings.typography ?? {};
  const transition = settings.transition ?? { style: 'crossfade', durationMs: 600 };
  const sceneAudio = scene.audio ?? (state.manifest?.audio?.scenes?.[scene.id]) ?? {};
  setField(ui.sceneTitle, scene.title ?? '');
  setField(ui.sceneBody, scene.body ?? '');

  if (ui.sceneVisual) {
    ui.sceneVisual.replaceChildren();
    const none = el('option', null, 'None (text / world only)');
    none.value = '';
    ui.sceneVisual.appendChild(none);
    for (const visual of manifestVisuals()) {
      if (!visual?.id) continue;
      const option = el('option', null, visual.id);
      option.value = visual.id;
      ui.sceneVisual.appendChild(option);
    }
    ui.sceneVisual.value = scene.visual ?? '';
  }
  if (ui.sceneWorld) {
    ui.sceneWorld.replaceChildren();
    const empty = el('option', null, 'None (use visual document)');
    empty.value = '';
    ui.sceneWorld.appendChild(empty);
    for (const worldId of STUDIO_LIVING_WORLDS) {
      const option = el('option', null, worldId);
      option.value = worldId;
      ui.sceneWorld.appendChild(option);
    }
    ui.sceneWorld.value = world.sceneId ?? '';
  }
  setField(ui.scenePreset, world.preset ?? '');
  setField(ui.sceneWorldParams, world.params ? JSON.stringify(world.params, null, 0) : '');

  if (ui.sceneLook) {
    ui.sceneLook.replaceChildren();
    const empty = el('option', null, 'Choose saved look');
    empty.value = '';
    ui.sceneLook.appendChild(empty);
    for (const look of studioConfig()?.looks ?? []) {
      const option = el('option', null, `${look.name} (${look.sceneId})`);
      option.value = look.name;
      ui.sceneLook.appendChild(option);
    }
  }

  setField(ui.sceneDuration, settings.durationMs ?? studioConfig()?.presentation?.defaultSceneDurationMs ?? 8000);
  setField(ui.sceneAdvance, settings.advance ?? 'manual');
  if (ui.sceneTransition) {
    ui.sceneTransition.replaceChildren();
    for (const style of STUDIO_TRANSITION_STYLES) {
      const option = el('option', null, style);
      option.value = style;
      ui.sceneTransition.appendChild(option);
    }
    ui.sceneTransition.value = transition.style ?? 'crossfade';
  }
  setField(ui.sceneTransitionMs, transition.durationMs ?? 600);
  setField(ui.sceneBackground, settings.background ?? '');
  setField(ui.sceneFontFamily, typography.family ?? 'display');
  setField(ui.sceneFontSize, typography.size ?? 30);
  setField(ui.sceneFontColor, typography.color ?? '#f6e9d2');
  setField(ui.sceneAlign, typography.align ?? 'left');

  if (ui.sceneMusic) {
    ui.sceneMusic.replaceChildren();
    const none = el('option', null, 'No music');
    none.value = '';
    ui.sceneMusic.appendChild(none);
    for (const asset of audioAssets()) {
      if (!asset?.id) continue;
      const option = el('option', null, `${asset.label ?? asset.id} (${asset.kind ?? 'music'})`);
      option.value = asset.id;
      ui.sceneMusic.appendChild(option);
    }
    ui.sceneMusic.value = sceneAudio.music ?? '';
  }
  setField(ui.sceneLoop, sceneAudio.loop !== false);
  setField(ui.scenePersistent, sceneAudio.persistent === true);
  setField(ui.sceneIntermission, sceneAudio.intermission === true);
  setField(ui.sceneVolume, sceneAudio.volume ?? 0.7);
  setField(ui.sceneCrossfade, sceneAudio.crossfadeMs ?? 1200);
  setField(ui.sceneNotes, scene.notes ?? '');

  if (ui.interactiveList) {
    ui.interactiveList.replaceChildren();
    const list = Array.isArray(settings.interactive) ? settings.interactive : [];
    if (list.length === 0) ui.interactiveList.appendChild(el('li', 'studio-empty', 'No interactive elements yet.'));
    list.forEach((item, index) => {
      const li = el('li');
      const main = el('span', 'studio-list-main', `${item.label} · ${item.kind}${item.prompt ? ` · ${item.prompt.slice(0, 40)}` : ''}`);
      li.appendChild(main);
      const remove = el('button', null, 'Remove');
      remove.type = 'button';
      remove.addEventListener('click', () => {
        const next = cloneManifest(state.manifest);
        const target = ensureStudio(next).scenes?.[scene.id]?.interactive;
        if (Array.isArray(target)) target.splice(index, 1);
        commitManifest(next);
      });
      li.appendChild(remove);
      ui.interactiveList.appendChild(li);
    });
  }

  setField(ui.sceneNarration, scene.narration?.script ?? '');
  if (ui.sceneNarrationAudio) {
    ui.sceneNarrationAudio.replaceChildren();
    const none = el('option', null, 'No narration audio');
    none.value = '';
    ui.sceneNarrationAudio.appendChild(none);
    const paths = audioAssetPaths();
    if (scene.narration?.audio && !paths.includes(scene.narration.audio)) paths.push(scene.narration.audio);
    for (const path of paths) {
      const option = el('option', null, path);
      option.value = path;
      ui.sceneNarrationAudio.appendChild(option);
    }
    ui.sceneNarrationAudio.value = scene.narration?.audio ?? '';
  }
  renderAiInspector();
}

function renderAiInspector() {
  const ai = studioConfig()?.ai ?? {};
  const scene = currentScene();
  setField(ui.aiInstructions, ai.presenterInstructions ?? '');
  setField(ui.aiKnowledge, ai.presentationKnowledge ?? '');
  setField(ui.aiSceneContext, scene ? ai.sceneContext?.[scene.id] ?? '' : '');
  setField(ui.aiRules, (ai.interactionRules ?? []).join('\n'));
  setField(ui.aiVoiceModel, ai.voice?.model ?? '');
  setField(ui.aiVoiceName, ai.voice?.voice ?? '');
  setField(ui.aiVoiceSpeed, ai.voice?.speed ?? 1);
  setField(ui.aiVoiceLanguage, ai.voice?.language ?? '');
  setField(ui.aiPrompts, (ai.discussionPrompts ?? []).join('\n'));
  setField(ui.aiRehearsal, (ai.rehearsalInstructions ?? []).join('\n'));
  if (ui.aiActions) {
    ui.aiActions.replaceChildren();
    const active = new Set(ai.allowedActions ?? []);
    for (const action of STUDIO_AI_SAFE_ACTIONS) {
      const label = el('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.dataset.aiAction = action;
      input.checked = active.has(action);
      input.addEventListener('change', () => {
        const next = cloneManifest(state.manifest);
        const studio = ensureStudio(next);
        studio.ai = studio.ai ?? {};
        const chosen = new Set(Array.from(ui.aiActions.querySelectorAll('input[data-ai-action]')).filter((node) => node.checked).map((node) => node.dataset.aiAction));
        studio.ai.allowedActions = STUDIO_AI_SAFE_ACTIONS.filter((entry) => chosen.has(entry));
        commitManifest(next, { inspector: false });
      });
      label.appendChild(input);
      label.appendChild(document.createTextNode(action));
      ui.aiActions.appendChild(label);
    }
  }
}

function renderFindings(findings) {
  if (!ui.findings) return;
  ui.findings.replaceChildren();
  if (!findings || findings.length === 0) {
    ui.findings.hidden = true;
    return;
  }
  ui.findings.hidden = false;
  ui.findings.appendChild(el('strong', null, `${findings.length} validation finding${findings.length === 1 ? '' : 's'}`));
  const list = el('ul');
  for (const finding of findings) {
    list.appendChild(el('li', null, `${finding.code}: ${finding.message}`));
  }
  ui.findings.appendChild(list);
}

function updatePlayhead(ms) {
  const timeline = state.timeline;
  if (!timeline) return;
  const position = Math.max(0, Math.min(timeline.durationMs, ms));
  if (ui.playhead) ui.playhead.style.left = `${152 + position * state.pixelsPerMs}px`;
  if (ui.clock) ui.clock.textContent = formatClock(position);
  if (ui.timelinePosition) ui.timelinePosition.textContent = formatClock(position);
  const span = sceneAtElapsed(position);
  if (ui.timelineScene) ui.timelineScene.textContent = span ? `${span.title}` : 'No scene';
}

function renderTimeline() {
  if (!ui.timelineTracks || !ui.timelineRuler || !ui.timelineContent) return;
  refreshTimelineState();
  const timeline = state.timeline;
  const ppm = state.pixelsPerMs;
  const laneWidth = Math.max(420, timeline.durationMs * ppm + 60);
  ui.timelineContent.style.width = `${152 + laneWidth}px`;
  ui.timelineRuler.style.width = `${laneWidth}px`;
  ui.timelineRuler.replaceChildren();

  const tickStep = state.zoom >= 2 ? 1000 : state.zoom >= 1 ? 2000 : state.zoom >= 0.65 ? 5000 : 10000;
  for (let ms = 0; ms <= timeline.durationMs; ms += tickStep) {
    const tick = el('span', 'studio-ruler-tick', formatClock(ms).replace(/\.\d$/, ''));
    tick.style.left = `${Math.round(ms * ppm)}px`;
    ui.timelineRuler.appendChild(tick);
  }
  for (const marker of timeline.markers) {
    const triangle = el('span', 'studio-ruler-marker');
    triangle.style.left = `${Math.round(marker.startMs * ppm)}px`;
    triangle.title = marker.label;
    ui.timelineRuler.appendChild(triangle);
  }

  if (ui.loopOverlay) {
    if (timeline.loopRegion) {
      ui.loopOverlay.hidden = false;
      ui.loopOverlay.style.left = `${152 + timeline.loopRegion.startMs * ppm}px`;
      ui.loopOverlay.style.width = `${Math.max(2, (timeline.loopRegion.endMs - timeline.loopRegion.startMs) * ppm)}px`;
    } else {
      ui.loopOverlay.hidden = true;
    }
  }
  if (ui.loopStart) ui.loopStart.value = timeline.loopRegion ? String(timeline.loopRegion.startMs) : '';
  if (ui.loopEnd) ui.loopEnd.value = timeline.loopRegion ? String(timeline.loopRegion.endMs) : '';

  ui.timelineTracks.replaceChildren();
  for (const track of timeline.tracks) {
    const row = el('div', 'studio-track-row');
    row.dataset.trackId = track.id;
    row.dataset.kind = track.kind;
    const label = el('div', 'studio-track-label');
    label.appendChild(el('span', null, track.name));
    label.appendChild(el('small', null, `${track.clips.length} clip${track.clips.length === 1 ? '' : 's'}${track.muted ? ' · muted' : ''}`));
    row.appendChild(label);
    const lane = el('div', 'studio-track-lane');
    lane.style.width = `${laneWidth}px`;

    if (track.kind === 'visual') {
      timeline.scenes.forEach((span, index) => {
        if (index === 0) return;
        const transition = span.transition ?? { durationMs: 600 };
        const width = Math.max(4, (transition.durationMs || 600) * ppm);
        const fade = el('div', 'studio-crossfade');
        fade.style.left = `${Math.round(span.startMs * ppm - width / 2)}px`;
        fade.style.width = `${width}px`;
        fade.title = `${transition.style ?? 'crossfade'} ${transition.durationMs ?? 600} ms`;
        lane.appendChild(fade);
      });
    }

    for (const clip of track.clips) {
      const node = el('div', 'studio-clip');
      node.dataset.clipId = clip.id;
      node.dataset.kind = clip.kind;
      node.dataset.source = clip.source;
      node.dataset.editable = String(clip.editable !== false);
      node.dataset.sceneId = clip.sceneId ?? '';
      node.setAttribute('aria-selected', String(clip.id === state.selectedClipId));
      node.style.left = `${Math.max(0, clip.startMs * ppm)}px`;
      node.style.width = `${Math.max(6, clip.durationMs * ppm)}px`;
      node.title = `${clip.label} · ${formatClock(clip.startMs)} – ${formatClock(clip.endMs)}`;
      const labelSpan = el('span', 'studio-clip-label', clip.label);
      node.appendChild(labelSpan);
      const isAudio = clip.kind === 'audio' || clip.kind === 'music' || clip.kind === 'sfx' || clip.kind === 'narration';
      if (isAudio && (clip.assetId || clip.source === 'studio')) {
        const waveform = el('span', 'studio-waveform');
        waveform.dataset.path = clip.assetId ?? '';
        for (let index = 0; index < 24; index += 1) {
          const bar = el('span');
          bar.style.height = `${20 + ((index * 37 + (clip.id.length * 13)) % 70)}%`;
          waveform.appendChild(bar);
        }
        node.appendChild(waveform);
      }
      if (clip.editable !== false) {
        const startHandle = el('span', 'studio-clip-handle studio-clip-handle-start');
        startHandle.dataset.edge = 'start';
        const endHandle = el('span', 'studio-clip-handle studio-clip-handle-end');
        endHandle.dataset.edge = 'end';
        node.appendChild(startHandle);
        node.appendChild(endHandle);
      }
      node.addEventListener('pointerdown', (event) => beginClipPointer(event, clip, node));
      lane.appendChild(node);
    }
    lane.addEventListener('pointerdown', (event) => {
      if (event.target !== lane && !event.target.classList?.contains('studio-crossfade')) return;
      beginScrub(event);
    });
    row.appendChild(lane);
    ui.timelineTracks.appendChild(row);
  }

  if (ui.previewOverlay) {
    const loop = timeline.loopRegion;
    if (loop) ui.previewOverlay.textContent = `${ui.previewOverlay.textContent ?? ''}`;
  }
  updatePlayhead(clock.position());
  hydrateWaveforms();
}

async function ensureWaveform(path) {
  if (!path || state.waveformCache.has(path)) return state.waveformCache.get(path);
  const pending = api(`/api/studio/waveform?draftId=${encodeURIComponent(state.draftId ?? '')}&path=${encodeURIComponent(path)}&bins=32`)
    .then((response) => {
      const peaks = response.ok ? response.body?.waveform?.peaks : null;
      if (Array.isArray(peaks)) {
        state.waveformCache.set(path, peaks);
        hydrateWaveforms();
      }
      return peaks ?? null;
    })
    .catch(() => null);
  state.waveformCache.set(path, pending);
  return pending;
}

function hydrateWaveforms() {
  if (typeof document.querySelectorAll !== 'function') return;
  const nodes = document.querySelectorAll('.studio-waveform');
  for (const node of nodes) {
    const path = node.dataset.path;
    if (!path) continue;
    const cached = state.waveformCache.get(path);
    if (Array.isArray(cached)) {
      node.replaceChildren();
      cached.forEach((peak) => {
        const bar = el('span');
        bar.style.height = `${Math.max(3, Math.round(peak * 100))}%`;
        node.appendChild(bar);
      });
    } else if (!cached) {
      void ensureWaveform(path);
    }
  }
}

function updateTimelineForManifest() {
  refreshTimelineState();
  renderTimeline();
  renderSceneList();
  renderPreview();
  updatePlayhead(clock.position());
}

function commitManifest(next, options = {}) {
  if (!state.manifest) return;
  state.manifest = next;
  markDirty(true);
  updateTimelineForManifest();
  if (options.inspector !== false) renderInspector();
  syncDraftButtons();
  scheduleAutosave();
}


// --- Node Composer workspace (Mission 029 / issue #78) ----------------------

function currentGraph() {
  return state.manifest?.nodeGraph && typeof state.manifest.nodeGraph === 'object' && !Array.isArray(state.manifest.nodeGraph)
    ? state.manifest.nodeGraph
    : null;
}

function selectedGraphNode() {
  const graph = currentGraph();
  if (!graph) return null;
  return (graph.nodes ?? []).find((node) => node?.id === state.selectedNodeId) ?? null;
}

function commitGraph(nextGraph, options = {}) {
  if (!state.manifest) return;
  const next = cloneManifest(state.manifest);
  next.nodeGraph = cloneGraph(nextGraph);
  state.manifest = next;
  state.composer.compiled = null;
  state.composer.validated = false;
  state.composer.findings = [];
  state.composer.preflightFindings = [];
  markDirty(true);
  renderComposer({ preserveInspector: options.preserveInspector === true });
  if (options.preserveInspector !== true) renderInspector();
  syncDraftButtons();
  scheduleAutosave();
}

function applyWorkspaceVisibility() {
  const composer = state.workspace === 'composer';
  if (ui.workspaceCartridge) ui.workspaceCartridge.setAttribute('aria-pressed', String(!composer));
  if (ui.workspaceComposer) ui.workspaceComposer.setAttribute('aria-pressed', String(composer));
  if (ui.composerPanel) ui.composerPanel.hidden = !composer;
  if (ui.cartridgeWorkspace) ui.cartridgeWorkspace.hidden = composer;
}

function applyOwnershipLock() {
  const locked = Boolean(currentGraph());
  if (ui.graphOwnership) ui.graphOwnership.hidden = !locked;
  const controls = [
    ui.sceneAdd,
    ui.sceneDuplicate,
    ui.sceneDelete,
    ui.sceneUp,
    ui.sceneDown,
    ui.timelineAddCue,
  ];
  for (const control of controls) if (control) control.disabled = locked;
  if (typeof document.querySelectorAll === 'function') {
    const sceneControls = document.querySelectorAll('#studio-inspector-scene input, #studio-inspector-scene select, #studio-inspector-scene textarea, #studio-inspector-scene button');
    for (const control of sceneControls) control.disabled = locked;
  }
  if (ui.cartridgeWorkspace) ui.cartridgeWorkspace.classList.toggle('studio-graph-locked', locked);
}

function setWorkspace(workspace) {
  state.workspace = workspace === 'composer' ? 'composer' : 'cartridge';
  applyWorkspaceVisibility();
  if (state.workspace === 'composer') {
    renderComposer();
  } else {
    renderPreview();
    renderInspector();
  }
}

function composerNodeBox(node) {
  const definition = NODE_COMPOSER_REGISTRY[node.type] ?? { inputs: [], outputs: [] };
  const rows = Math.max(definition.inputs.length, definition.outputs.length);
  return { width: 220, height: 62 + Math.max(1, rows) * 22 };
}

function composerPortAnchor(node, direction, portId) {
  const definition = NODE_COMPOSER_REGISTRY[node.type];
  const list = direction === 'input' ? definition?.inputs ?? [] : definition?.outputs ?? [];
  const index = Math.max(0, list.findIndex((port) => port.id === portId));
  const box = composerNodeBox(node);
  return {
    x: direction === 'output' ? node.position.x + box.width : node.position.x,
    y: node.position.y + 62 + index * 22 + 11,
  };
}

function applyComposerViewport() {
  const { panX, panY, zoom } = state.composer;
  if (ui.composerViewport) ui.composerViewport.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
  if (ui.composerZoomLabel) ui.composerZoomLabel.textContent = `${Math.round(zoom * 100)}%`;
}

function selectComposerNode(nodeId) {
  state.selectedNodeId = nodeId;
  state.composer.pendingOutput = null;
  renderComposer();
}

function patchComposerNode(patch, options = {}) {
  const graph = currentGraph();
  if (!graph || !state.selectedNodeId) return;
  const next = updateGraphNodeProperties(graph, state.selectedNodeId, patch, options);
  commitGraph(next, { preserveInspector: options.preserveInspector === true });
}

function parseJsonTextarea(value, label) {
  try {
    return { ok: true, value: JSON.parse(value) };
  } catch {
    say(`${label} is not valid JSON.`, true);
    return { ok: false };
  }
}

function renderComposerPalette() {
  if (!ui.composerPalette) return;
  ui.composerPalette.replaceChildren();
  for (const type of NODE_COMPOSER_NODE_TYPES) {
    const definition = NODE_COMPOSER_REGISTRY[type];
    const button = el('button', null, `Add ${definition.label}`);
    button.type = 'button';
    button.dataset.addNodeType = type;
    button.setAttribute('aria-label', `Add ${definition.label} node`);
    button.addEventListener('click', () => {
      const graph = currentGraph();
      if (!graph) return;
      const result = addGraphNode(graph, type, { manifest: state.manifest });
      if (!result.nodeId) return;
      state.selectedNodeId = result.nodeId;
      state.composer.pendingOutput = null;
      commitGraph(result.graph);
      say(`Added ${definition.label} node ${result.nodeId}.`);
    });
    ui.composerPalette.appendChild(button);
  }
}

function renderComposerNodeList() {
  if (!ui.composerNodeList) return;
  const graph = currentGraph();
  ui.composerNodeList.replaceChildren();
  if (!graph) return;
  for (const node of graph.nodes ?? []) {
    const definition = NODE_COMPOSER_REGISTRY[node.type] ?? { label: node.type };
    const li = el('li');
    const button = el('button', 'composer-node-select', `${definition.label} · ${graphNodeLabel(node)} (${node.id})`);
    button.type = 'button';
    button.dataset.selectNodeId = node.id;
    button.setAttribute('aria-current', String(node.id === state.selectedNodeId));
    button.addEventListener('click', () => selectComposerNode(node.id));
    li.appendChild(button);
    ui.composerNodeList.appendChild(li);
  }
}

function renderComposerConnectControls() {
  const graph = currentGraph();
  if (!graph || !ui.composerConnectFromNode || !ui.composerConnectToNode) return;
  const prev = {
    fromNode: ui.composerConnectFromNode.value,
    fromPort: ui.composerConnectFromPort?.value,
    toNode: ui.composerConnectToNode.value,
    toPort: ui.composerConnectToPort?.value,
  };
  ui.composerConnectFromNode.replaceChildren();
  ui.composerConnectToNode.replaceChildren();
  for (const node of graph.nodes ?? []) {
    const label = `${NODE_COMPOSER_REGISTRY[node.type]?.label ?? node.type} · ${node.id}`;
    const fromOption = el('option', null, label);
    fromOption.value = node.id;
    ui.composerConnectFromNode.appendChild(fromOption);
    const toOption = el('option', null, label);
    toOption.value = node.id;
    ui.composerConnectToNode.appendChild(toOption);
  }
  const restore = (select, value) => {
    if (!select) return;
    if (value && Array.from(select.options).some((option) => option.value === value)) select.value = value;
  };
  const firstWithPorts = (direction) => (graph.nodes ?? []).find((node) => {
    const definition = NODE_COMPOSER_REGISTRY[node.type];
    return direction === 'input' ? (definition?.inputs?.length ?? 0) > 0 : (definition?.outputs?.length ?? 0) > 0;
  })?.id ?? '';
  restore(ui.composerConnectFromNode, prev.fromNode);
  if (!ui.composerConnectFromNode.value) ui.composerConnectFromNode.value = firstWithPorts('output');
  restore(ui.composerConnectToNode, prev.toNode);
  if (!ui.composerConnectToNode.value) ui.composerConnectToNode.value = firstWithPorts('input');
  const fillPorts = (nodeSelect, portSelect, direction) => {
    if (!nodeSelect || !portSelect) return;
    const node = (graph.nodes ?? []).find((entry) => entry.id === nodeSelect.value) ?? null;
    const definition = node ? NODE_COMPOSER_REGISTRY[node.type] : null;
    const list = direction === 'input' ? definition?.inputs ?? [] : definition?.outputs ?? [];
    portSelect.replaceChildren();
    for (const port of list) {
      const option = el('option', null, `${port.label} · ${port.id} (${port.type})`);
      option.value = port.id;
      portSelect.appendChild(option);
    }
    const wanted = direction === 'input' ? prev.toPort : prev.fromPort;
    restore(portSelect, wanted);
  };
  fillPorts(ui.composerConnectFromNode, ui.composerConnectFromPort, 'output');
  fillPorts(ui.composerConnectToNode, ui.composerConnectToPort, 'input');
}

function renderComposerEdgeList() {
  if (!ui.composerEdgeList) return;
  const graph = currentGraph();
  ui.composerEdgeList.replaceChildren();
  if (!graph) return;
  if ((graph.edges ?? []).length === 0) {
    ui.composerEdgeList.appendChild(el('li', 'studio-empty', 'No connections yet.'));
    return;
  }
  for (const edge of graph.edges ?? []) {
    const li = el('li');
    li.dataset.edgeId = edge.id;
    const label = el('span', 'studio-list-main', `${edge.from.nodeId}.${edge.from.portId} → ${edge.to.nodeId}.${edge.to.portId}`);
    li.appendChild(label);
    const remove = el('button', null, 'Disconnect');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Disconnect ${edge.id}`);
    remove.addEventListener('click', () => {
      const current = currentGraph();
      if (!current) return;
      state.composer.pendingOutput = null;
      commitGraph(disconnectGraphEdge(current, edge.id));
      say('Disconnected edge.');
    });
    li.appendChild(remove);
    ui.composerEdgeList.appendChild(li);
  }
}

function handleComposerPortClick(nodeId, portId, direction, portType) {
  const graph = currentGraph();
  if (!graph) return;
  if (direction === 'output') {
    state.composer.pendingOutput = { nodeId, portId, type: portType };
    renderComposer({ preserveInspector: true });
    say(`Selected output ${nodeId}.${portId} (${portType}). Choose a matching input port.`);
    return;
  }
  const from = state.composer.pendingOutput;
  if (!from) {
    say('Choose an output port first, or use the accessible connection controls.', true);
    return;
  }
  const result = connectGraphPorts(graph, { nodeId: from.nodeId, portId: from.portId }, { nodeId, portId });
  if (!result.ok) {
    say(result.error ?? 'Connection refused.', true);
    return;
  }
  state.composer.pendingOutput = null;
  state.selectedEdgeId = result.edge?.id ?? null;
  commitGraph(result.graph);
  say('Connected matching typed ports.');
}

function renderComposerNodesAndEdges() {
  if (!ui.composerNodes || !ui.composerEdges) return;
  const graph = currentGraph();
  ui.composerNodes.replaceChildren();
  ui.composerEdges.replaceChildren();
  if (!graph) return;
  const nodeById = new Map((graph.nodes ?? []).map((node) => [node.id, node]));
  let maxX = 1200;
  let maxY = 800;
  for (const node of graph.nodes ?? []) {
    maxX = Math.max(maxX, node.position.x + 360);
    maxY = Math.max(maxY, node.position.y + 320);
    const definition = NODE_COMPOSER_REGISTRY[node.type] ?? { label: node.type, inputs: [], outputs: [] };
    const nodeEl = el('div', 'composer-node');
    nodeEl.dataset.nodeId = node.id;
    nodeEl.dataset.type = node.type;
    nodeEl.style.left = `${node.position.x}px`;
    nodeEl.style.top = `${node.position.y}px`;
    nodeEl.tabIndex = 0;
    nodeEl.setAttribute('role', 'group');
    nodeEl.setAttribute('aria-selected', String(node.id === state.selectedNodeId));
    nodeEl.setAttribute('aria-label', `Node ${node.id}, ${definition.label}`);
    const head = el('div', 'composer-node-head');
    head.appendChild(el('strong', null, definition.label));
    head.appendChild(el('small', null, node.id));
    nodeEl.appendChild(head);
    const props = node.properties ?? {};
    const summary = node.type === 'scene'
      ? `${props.sceneId ?? node.id} · ${props.title ?? 'Untitled'}`
      : node.type === 'visual'
        ? `${props.template ?? 'visual'} · ${props.visualId ?? node.id}`
        : node.type === 'world'
          ? `${props.sceneId ?? 'world'}${props.preset ? ` · ${props.preset}` : ''}`
          : node.type === 'audio'
            ? `${props.channel ?? 'audio'} · ${props.assetId ?? 'no asset'}`
            : definition.description ?? '';
    nodeEl.appendChild(el('div', 'composer-node-summary', summary));
    const ports = el('div', 'composer-node-ports');
    const portRow = (port, direction) => {
      const row = el('div', 'composer-port-row');
      const button = el('button', 'composer-port', `${direction === 'input' ? '◀' : '▶'} ${port.id} · ${port.type}`);
      button.type = 'button';
      button.dataset.nodeId = node.id;
      button.dataset.portId = port.id;
      button.dataset.direction = direction;
      button.dataset.portType = port.type;
      button.setAttribute('aria-label', `${direction} port ${port.id} (${port.type}) on node ${node.id}`);
      const pending = state.composer.pendingOutput;
      button.setAttribute('aria-pressed', String(direction === 'output' && pending?.nodeId === node.id && pending?.portId === port.id));
      button.addEventListener('pointerdown', (event) => event.stopPropagation());
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        handleComposerPortClick(node.id, port.id, direction, port.type);
      });
      row.appendChild(button);
      return row;
    };
    for (const port of definition.inputs ?? []) ports.appendChild(portRow(port, 'input'));
    for (const port of definition.outputs ?? []) ports.appendChild(portRow(port, 'output'));
    nodeEl.appendChild(ports);
    nodeEl.addEventListener('pointerdown', (event) => {
      if (event.button !== undefined && event.button !== 0) return;
      if (event.target?.closest?.('.composer-port')) return;
      event.stopPropagation();
      if (state.selectedNodeId !== node.id) {
        state.selectedNodeId = node.id;
        state.composer.pendingOutput = null;
        renderComposer();
      }
      const graphNow = currentGraph();
      const liveNode = graphNow?.nodes?.find((entry) => entry.id === node.id);
      if (!liveNode) return;
      state.composer.dragging = {
        nodeId: node.id,
        startX: event.clientX,
        startY: event.clientY,
        originX: liveNode.position.x,
        originY: liveNode.position.y,
        moved: false,
      };
      const move = (moveEvent) => {
        const dragging = state.composer.dragging;
        if (!dragging) return;
        const dx = (moveEvent.clientX - dragging.startX) / state.composer.zoom;
        const dy = (moveEvent.clientY - dragging.startY) / state.composer.zoom;
        if (Math.abs(dx) + Math.abs(dy) < 2 && !dragging.moved) return;
        dragging.moved = true;
        const graphLive = currentGraph();
        if (!graphLive) return;
        const nextGraph = moveGraphNode(graphLive, dragging.nodeId, { x: dragging.originX + dx, y: dragging.originY + dy });
        const nextManifest = cloneManifest(state.manifest);
        nextManifest.nodeGraph = nextGraph;
        state.manifest = nextManifest;
        markDirty(true);
        renderComposer({ preserveInspector: true });
      };
      const up = () => {
        const dragging = state.composer.dragging;
        state.composer.dragging = null;
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        if (dragging?.moved) {
          state.composer.compiled = null;
          state.composer.validated = false;
          scheduleAutosave();
          say(`Moved node ${dragging.nodeId}.`);
        }
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    });
    nodeEl.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      selectComposerNode(node.id);
    });
    ui.composerNodes.appendChild(nodeEl);
  }
  for (const edge of graph.edges ?? []) {
    const source = nodeById.get(edge.from.nodeId);
    const target = nodeById.get(edge.to.nodeId);
    if (!source || !target) continue;
    const start = composerPortAnchor(source, 'output', edge.from.portId);
    const end = composerPortAnchor(target, 'input', edge.to.portId);
    const sourcePort = NODE_COMPOSER_REGISTRY[source.type]?.outputs?.find((port) => port.id === edge.from.portId);
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    const bend = Math.max(48, Math.abs(end.x - start.x) / 2);
    path.setAttribute('d', `M ${start.x} ${start.y} C ${start.x + bend} ${start.y}, ${end.x - bend} ${end.y}, ${end.x} ${end.y}`);
    path.setAttribute('class', 'composer-edge-path');
    path.dataset.edgeId = edge.id;
    path.dataset.type = sourcePort?.type ?? 'flow';
    const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    title.textContent = `${edge.from.nodeId}.${edge.from.portId} → ${edge.to.nodeId}.${edge.to.portId}`;
    path.appendChild(title);
    ui.composerEdges.appendChild(path);
  }
  ui.composerEdges.setAttribute('width', String(maxX));
  ui.composerEdges.setAttribute('height', String(maxY));
}

function renderComposerInspector() {
  if (!ui.composerInspector) return;
  ui.composerInspector.replaceChildren();
  const graph = currentGraph();
  if (!graph) {
    if (ui.composerInspectorTitle) ui.composerInspectorTitle.textContent = 'Node inspector';
    if (ui.composerDeleteNode) ui.composerDeleteNode.disabled = true;
    if (ui.composerDisconnectNode) ui.composerDisconnectNode.disabled = true;
    return;
  }
  const node = selectedGraphNode();
  if (!node) {
    if (ui.composerInspectorTitle) ui.composerInspectorTitle.textContent = 'Graph inspector';
    if (ui.composerDeleteNode) ui.composerDeleteNode.disabled = true;
    if (ui.composerDisconnectNode) ui.composerDisconnectNode.disabled = true;
    const label = el('label', null, 'Graph private notes (director-only, sanitized from public export)');
    const textarea = el('textarea');
    textarea.rows = 4;
    textarea.value = typeof graph.privateNotes === 'string' ? graph.privateNotes : '';
    textarea.addEventListener('input', () => {
      const current = currentGraph();
      if (!current) return;
      commitGraph(setGraphPrivateNotes(current, textarea.value), { preserveInspector: true });
    });
    label.appendChild(textarea);
    ui.composerInspector.appendChild(label);
    ui.composerInspector.appendChild(el('p', 'studio-hint', 'Select a node or add one from the palette. Positions are editor layout only; node properties compile the show.'));
    return;
  }
  const definition = NODE_COMPOSER_REGISTRY[node.type] ?? { label: node.type };
  if (ui.composerInspectorTitle) ui.composerInspectorTitle.textContent = `${definition.label} · ${node.id}`;
  if (ui.composerDeleteNode) ui.composerDeleteNode.disabled = false;
  if (ui.composerDisconnectNode) ui.composerDisconnectNode.disabled = !(graph.edges ?? []).some((edge) => edge.from.nodeId === node.id || edge.to.nodeId === node.id);
  const textInput = (value, onInput) => {
    const input = el('input');
    input.type = 'text';
    input.value = value === undefined || value === null ? '' : String(value);
    input.addEventListener('input', () => onInput(input.value));
    return input;
  };
  const numberInput = (value, onInput, min, max, step) => {
    const input = el('input');
    input.type = 'number';
    if (value !== undefined && value !== null) input.value = String(value);
    if (min !== undefined) input.min = String(min);
    if (max !== undefined) input.max = String(max);
    if (step !== undefined) input.step = String(step);
    input.addEventListener('change', () => {
      if (input.value === '') onInput(undefined);
      else onInput(Number(input.value));
    });
    return input;
  };
  const textareaInput = (value, onInput) => {
    const input = el('textarea');
    input.rows = 3;
    input.value = value === undefined || value === null ? '' : String(value);
    input.addEventListener('input', () => onInput(input.value));
    return input;
  };
  const selectInput = (options, value, onChange) => {
    const select = el('select');
    for (const optionDef of options) {
      const option = el('option', null, optionDef.label);
      option.value = optionDef.value;
      select.appendChild(option);
    }
    select.value = value === undefined || value === null ? '' : String(value);
    select.addEventListener('change', () => onChange(select.value));
    return select;
  };
  const checkboxInput = (checked, onChange) => {
    const input = el('input');
    input.type = 'checkbox';
    input.checked = Boolean(checked);
    input.addEventListener('change', () => onChange(input.checked));
    return input;
  };
  const labelFor = (text, input) => {
    const label = el('label', null, text);
    label.appendChild(input);
    ui.composerInspector.appendChild(label);
    return input;
  };
  const props = node.properties ?? {};
  labelFor('Position X', numberInput(node.position.x, (value) => {
    if (!Number.isFinite(value)) return;
    const graphNow = currentGraph();
    if (!graphNow) return;
    commitGraph(moveGraphNode(graphNow, node.id, { x: value, y: node.position.y }), { preserveInspector: true });
  }, undefined, undefined, 10));
  labelFor('Position Y', numberInput(node.position.y, (value) => {
    if (!Number.isFinite(value)) return;
    const graphNow = currentGraph();
    if (!graphNow) return;
    commitGraph(moveGraphNode(graphNow, node.id, { x: node.position.x, y: value }), { preserveInspector: true });
  }, undefined, undefined, 10));
  if (node.type === 'scene') {
    labelFor('Scene ID (stable)', textInput(props.sceneId ?? node.id, (value) => patchComposerNode({ sceneId: value }, { preserveInspector: true })));
    labelFor('Title', textInput(props.title ?? '', (value) => patchComposerNode({ title: value }, { preserveInspector: true })));
    labelFor('Body', textareaInput(props.body ?? '', (value) => patchComposerNode({ body: value }, { preserveInspector: true })));
    labelFor('Presenter notes (private)', textareaInput(props.notes ?? '', (value) => patchComposerNode({ notes: value }, { preserveInspector: true })));
    labelFor('Duration ms', numberInput(props.durationMs, (value) => patchComposerNode({ durationMs: value }, { preserveInspector: true }), 500, 600000, 100));
    labelFor('Advance', selectInput([{ value: 'manual', label: 'Manual' }, { value: 'timed', label: 'Timed' }], props.advance ?? 'manual', (value) => patchComposerNode({ advance: value }, { preserveInspector: true })));
  } else if (node.type === 'visual') {
    labelFor('Visual ID (stable)', textInput(props.visualId ?? node.id, (value) => patchComposerNode({ visualId: value }, { preserveInspector: true })));
    labelFor('Template', selectInput(
      NODE_COMPOSER_VISUAL_TEMPLATES.map((value) => ({ value, label: value })),
      props.template ?? 'progressive-text',
      (value) => patchComposerNode({ template: value }),
    ));
    labelFor('Title', textInput(props.title ?? '', (value) => patchComposerNode({ title: value }, { preserveInspector: true })));
    const illustrativeLabel = el('label', 'studio-toggle');
    const illustrative = checkboxInput(props.illustrative !== false, (value) => patchComposerNode({ illustrative: value }, { preserveInspector: true }));
    illustrativeLabel.appendChild(illustrative);
    illustrativeLabel.appendChild(document.createTextNode(' Illustrative'));
    ui.composerInspector.appendChild(illustrativeLabel);
    labelFor('Source (required when illustrative is false)', textInput(props.source ?? '', (value) => patchComposerNode({ source: value }, { preserveInspector: true })));
    const template = props.template ?? 'progressive-text';
    if (template === 'progressive-text') {
      labelFor('Steps (one per line)', textareaInput(Array.isArray(props.steps) ? props.steps.join('\n') : '', (value) => {
        const steps = value.split(/\r?\n/).map((entry) => entry.trim()).filter(Boolean);
        patchComposerNode({ steps }, { preserveInspector: true });
      }));
    } else if (template === 'bar' || template === 'line') {
      const area = el('textarea');
      area.rows = 4;
      area.value = JSON.stringify(props.data ?? [], null, 2);
      area.addEventListener('change', () => {
        const parsed = parseJsonTextarea(area.value, 'Visual data');
        if (parsed.ok) patchComposerNode({ data: parsed.value }, { preserveInspector: true });
      });
      labelFor('Data JSON', area);
    } else if (template === 'counter') {
      labelFor('Value', numberInput(props.value, (value) => patchComposerNode({ value }, { preserveInspector: true })));
      labelFor('Target (optional)', numberInput(props.target, (value) => patchComposerNode({ target: value }, { preserveInspector: true })));
    } else if (template === 'timeline') {
      const area = el('textarea');
      area.rows = 4;
      area.value = JSON.stringify(props.events ?? [], null, 2);
      area.addEventListener('change', () => {
        const parsed = parseJsonTextarea(area.value, 'Timeline events');
        if (parsed.ok) patchComposerNode({ events: parsed.value }, { preserveInspector: true });
      });
      labelFor('Events JSON', area);
      labelFor('From (optional)', numberInput(props.from, (value) => patchComposerNode({ from: value }, { preserveInspector: true })));
      labelFor('To (optional)', numberInput(props.to, (value) => patchComposerNode({ to: value }, { preserveInspector: true })));
    } else if (template === 'node-link') {
      const nodesArea = el('textarea');
      nodesArea.rows = 3;
      nodesArea.value = JSON.stringify(props.nodes ?? [], null, 2);
      nodesArea.addEventListener('change', () => {
        const parsed = parseJsonTextarea(nodesArea.value, 'Node-link nodes');
        if (parsed.ok) patchComposerNode({ nodes: parsed.value }, { preserveInspector: true });
      });
      labelFor('Nodes JSON', nodesArea);
      const linksArea = el('textarea');
      linksArea.rows = 3;
      linksArea.value = JSON.stringify(props.links ?? [], null, 2);
      linksArea.addEventListener('change', () => {
        const parsed = parseJsonTextarea(linksArea.value, 'Node-link links');
        if (parsed.ok) patchComposerNode({ links: parsed.value }, { preserveInspector: true });
      });
      labelFor('Links JSON', linksArea);
    }
  } else if (node.type === 'world') {
    labelFor('Living World scene', selectInput(
      STUDIO_LIVING_WORLDS.map((value) => ({ value, label: value })),
      props.sceneId ?? 'cosmic-gravity',
      (value) => patchComposerNode({ sceneId: value }, { preserveInspector: true }),
    ));
    labelFor('Preset', textInput(props.preset ?? '', (value) => patchComposerNode({ preset: value }, { preserveInspector: true })));
    const paramsArea = el('textarea');
    paramsArea.rows = 3;
    paramsArea.value = JSON.stringify(props.params ?? {}, null, 2);
    paramsArea.addEventListener('change', () => {
      const parsed = parseJsonTextarea(paramsArea.value, 'World params');
      if (parsed.ok) patchComposerNode({ params: parsed.value }, { preserveInspector: true });
    });
    labelFor('Params JSON', paramsArea);
  } else if (node.type === 'audio') {
    const assets = Array.isArray(state.manifest?.audio?.assets) ? state.manifest.audio.assets : [];
    const assetOptions = assets.filter((asset) => asset?.id).map((asset) => ({ value: asset.id, label: `${asset.id} · ${asset.file ?? ''}` }));
    if (props.assetId && !assetOptions.some((option) => option.value === props.assetId)) assetOptions.push({ value: props.assetId, label: `${props.assetId} (missing)` });
    labelFor('Local audio asset', selectInput(assetOptions, props.assetId ?? '', (value) => patchComposerNode({ assetId: value }, { preserveInspector: true })));
    labelFor('Channel', selectInput([{ value: 'music', label: 'Music bed' }, { value: 'sfx', label: 'Sound effect cue' }], props.channel ?? 'sfx', (value) => patchComposerNode({ channel: value }, { preserveInspector: true })));
    labelFor('Label', textInput(props.label ?? '', (value) => patchComposerNode({ label: value }, { preserveInspector: true })));
    const loopLabel = el('label', 'studio-toggle');
    const loop = checkboxInput(props.loop === true, (value) => patchComposerNode({ loop: value }, { preserveInspector: true }));
    loopLabel.appendChild(loop);
    loopLabel.appendChild(document.createTextNode(' Loop'));
    ui.composerInspector.appendChild(loopLabel);
    const persistentLabel = el('label', 'studio-toggle');
    const persistent = checkboxInput(props.persistent === true, (value) => patchComposerNode({ persistent: value }, { preserveInspector: true }));
    persistentLabel.appendChild(persistent);
    persistentLabel.appendChild(document.createTextNode(' Persistent'));
    ui.composerInspector.appendChild(persistentLabel);
    labelFor('Volume', numberInput(props.volume ?? 0.7, (value) => patchComposerNode({ volume: value }, { preserveInspector: true }), 0, 1, 0.05));
    labelFor('Offset ms', numberInput(props.offsetMs ?? 0, (value) => patchComposerNode({ offsetMs: value }, { preserveInspector: true }), 0, 600000, 50));
    labelFor('Fade ms', numberInput(props.fadeMs ?? 40, (value) => patchComposerNode({ fadeMs: value }, { preserveInspector: true }), 0, 30000, 10));
    labelFor('Trigger', selectInput(
      [{ value: 'scene-enter', label: 'Scene enter' }, { value: 'scene-exit', label: 'Scene exit' }, { value: 'manual', label: 'Manual' }],
      props.trigger ?? 'scene-enter',
      (value) => patchComposerNode({ trigger: value }, { preserveInspector: true }),
    ));
    labelFor('Action', selectInput(
      [{ value: 'play', label: 'Play' }, { value: 'stop', label: 'Stop' }, { value: 'crossfade', label: 'Crossfade' }, { value: 'duck', label: 'Duck' }],
      props.action ?? 'play',
      (value) => patchComposerNode({ action: value }, { preserveInspector: true }),
    ));
  } else {
    ui.composerInspector.appendChild(el('p', 'studio-hint', definition.description ?? 'This node has no editable semantic properties.'));
  }
  const privateLabel = el('label', null, 'Node private notes (director-only, sanitized from public export)');
  const privateArea = el('textarea');
  privateArea.rows = 2;
  privateArea.value = typeof node.privateNotes === 'string' ? node.privateNotes : '';
  privateArea.addEventListener('input', () => {
    const graphNow = currentGraph();
    if (!graphNow) return;
    commitGraph(updateGraphNodeProperties(graphNow, node.id, {}, { privateNotes: privateArea.value }), { preserveInspector: true });
  });
  privateLabel.appendChild(privateArea);
  ui.composerInspector.appendChild(privateLabel);
}

function renderComposerFindings() {
  if (!ui.composerFindings) return;
  ui.composerFindings.replaceChildren();
  if (!state.composer.validated) {
    ui.composerFindings.textContent = 'No validation run yet.';
    return;
  }
  const all = [
    ...(state.composer.findings ?? []).map((entry) => ({ ...entry, source: 'graph' })),
    ...(state.composer.preflightFindings ?? []).map((entry) => ({ ...entry, source: 'preflight' })),
  ];
  if (all.length === 0) {
    ui.composerFindings.textContent = 'Graph validates cleanly offline. Compile & save persists the isolated draft.';
    return;
  }
  ui.composerFindings.textContent = `${all.length} validation issue${all.length === 1 ? '' : 's'}:`;
  const list = el('ul', 'composer-findings-list');
  for (const entry of all) {
    const li = el('li', null, `${entry.code}: ${entry.message}${entry.nodeId ? ` [node ${entry.nodeId}]` : ''}`);
    if (entry.nodeId) {
      li.tabIndex = 0;
      li.addEventListener('click', () => selectComposerNode(entry.nodeId));
      li.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          selectComposerNode(entry.nodeId);
        }
      });
    }
    list.appendChild(li);
  }
  ui.composerFindings.appendChild(list);
}

function compiledComposerManifest() {
  if (state.composer.compiled) return state.composer.compiled;
  if (state.manifest?.nodeGraph) return state.manifest;
  return null;
}

function renderComposerPreview() {
  if (!ui.composerPreviewStage || !ui.composerPreviewMeta) return;
  const compiled = compiledComposerManifest();
  const sceneList = Array.isArray(compiled?.scenes) ? compiled.scenes : [];
  if (ui.composerPreviewScene) {
    const previous = state.composer.previewSceneId ?? ui.composerPreviewScene.value;
    ui.composerPreviewScene.replaceChildren();
    for (const scene of sceneList) {
      if (!scene?.id) continue;
      const option = el('option', null, `${scene.id} · ${scene.title ?? ''}`);
      option.value = scene.id;
      ui.composerPreviewScene.appendChild(option);
    }
    if (previous && sceneList.some((scene) => scene.id === previous)) {
      ui.composerPreviewScene.value = previous;
    } else if (sceneList.length > 0) {
      ui.composerPreviewScene.value = sceneList[0].id;
      state.composer.previewSceneId = sceneList[0].id;
    }
  }
  ui.composerPreviewStage.replaceChildren();
  if (!compiled || sceneList.length === 0) {
    ui.composerPreviewMeta.textContent = 'No compiled preview yet.';
    return;
  }
  const sceneId = state.composer.previewSceneId && sceneList.some((scene) => scene.id === state.composer.previewSceneId)
    ? state.composer.previewSceneId
    : sceneList[0].id;
  state.composer.previewSceneId = sceneId;
  const scene = sceneList.find((entry) => entry.id === sceneId);
  const visuals = Array.isArray(compiled.visuals) ? compiled.visuals : [];
  const visualDoc = scene?.visual ? visuals.find((visual) => visual?.id === scene.visual) : null;
  if (visualDoc) {
    try {
      mountVisual(ui.composerPreviewStage, visualDoc, { reducedMotion: false });
    } catch (error) {
      ui.composerPreviewStage.textContent = `Visual preview unavailable: ${error?.message ?? error}`;
    }
  } else {
    const copy = el('div', 'studio-hint');
    copy.appendChild(el('strong', null, scene?.title ?? sceneId));
    copy.appendChild(el('div', null, scene?.body ?? ''));
    ui.composerPreviewStage.appendChild(copy);
  }
  const audio = compiled.audio && typeof compiled.audio === 'object' ? compiled.audio : null;
  ui.composerPreviewMeta.textContent = JSON.stringify({
    graphSchemaVersion: compiled.nodeGraph?.schemaVersion,
    scenes: sceneList.map((entry) => ({ id: entry.id, title: entry.title, visual: entry.visual ?? null })),
    visuals: visuals.map((entry) => entry?.id).filter(Boolean),
    audioAssets: Array.isArray(audio?.assets) ? audio.assets.map((entry) => entry?.id).filter(Boolean) : [],
    audioCues: Array.isArray(audio?.cues) ? audio.cues.map((entry) => ({ id: entry?.id, asset: entry?.asset, sceneId: entry?.sceneId })) : [],
    sceneAudio: audio?.scenes ?? {},
  }, null, 2);
}

function renderComposer(options = {}) {
  const graph = currentGraph();
  if (ui.composerCreateGraph) ui.composerCreateGraph.hidden = Boolean(graph);
  if (ui.composerValidate) ui.composerValidate.disabled = !graph;
  if (ui.composerCompile) ui.composerCompile.disabled = !graph;
  if (ui.composerFit) ui.composerFit.disabled = !graph;
  if (ui.composerZoomIn) ui.composerZoomIn.disabled = !graph;
  if (ui.composerZoomOut) ui.composerZoomOut.disabled = !graph;
  if (ui.composerConnect) ui.composerConnect.disabled = !graph;
  if (ui.composerNotice) {
    ui.composerNotice.textContent = graph
      ? `Editing ${(graph.nodes ?? []).length} node(s) and ${(graph.edges ?? []).length} connection(s). Compilation updates the isolated draft only; the live stage is never activated automatically.`
      : 'This draft has no node graph. Create one explicitly to replace compiled show fields; legacy drafts stay untouched until you do.';
  }
  if (!graph) {
    if (ui.composerNodes) ui.composerNodes.replaceChildren();
    if (ui.composerEdges) ui.composerEdges.replaceChildren();
    if (ui.composerPalette) ui.composerPalette.replaceChildren();
    if (ui.composerNodeList) ui.composerNodeList.replaceChildren();
    if (ui.composerEdgeList) ui.composerEdgeList.replaceChildren();
    if (ui.composerInspector) ui.composerInspector.replaceChildren();
    renderComposerFindings();
    renderComposerPreview();
    return;
  }
  if (!state.selectedNodeId || !(graph.nodes ?? []).some((node) => node.id === state.selectedNodeId)) {
    state.selectedNodeId = (graph.nodes ?? []).find((node) => node.type === 'scene')?.id ?? graph.nodes?.[0]?.id ?? null;
  }
  renderComposerPalette();
  renderComposerNodeList();
  renderComposerConnectControls();
  renderComposerEdgeList();
  renderComposerNodesAndEdges();
  applyComposerViewport();
  if (options.preserveInspector !== true) renderComposerInspector();
  renderComposerFindings();
  renderComposerPreview();
}

function fitComposerView() {
  const graph = currentGraph();
  if (!graph || !ui.composerCanvas) return;
  if ((graph.nodes ?? []).length === 0) {
    state.composer.panX = 24;
    state.composer.panY = 24;
    state.composer.zoom = 1;
    applyComposerViewport();
    return;
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of graph.nodes) {
    const box = composerNodeBox(node);
    minX = Math.min(minX, node.position.x);
    minY = Math.min(minY, node.position.y);
    maxX = Math.max(maxX, node.position.x + box.width);
    maxY = Math.max(maxY, node.position.y + box.height);
  }
  const canvasWidth = ui.composerCanvas.clientWidth || 720;
  const canvasHeight = ui.composerCanvas.clientHeight || 560;
  const zoom = clamp(Math.min((canvasWidth - 80) / Math.max(1, maxX - minX), (canvasHeight - 80) / Math.max(1, maxY - minY)), 0.3, 1.5);
  state.composer.zoom = zoom;
  state.composer.panX = Math.round(40 - minX * zoom);
  state.composer.panY = Math.round(40 - minY * zoom);
  applyComposerViewport();
}

async function validateComposerGraph() {
  if (!state.draftId) return;
  const graph = currentGraph();
  if (!graph) {
    say('Create a node graph first.', true);
    return;
  }
  const response = await api(`/api/studio/drafts/${state.draftId}/graph/validate`, {
    method: 'POST',
    body: { graph },
  });
  const result = response.body?.result;
  if (!result) {
    say(response.body?.error ?? 'Graph validation failed.', true);
    return;
  }
  state.composer.validated = true;
  state.composer.findings = result.findings ?? [];
  state.composer.preflightFindings = result.preflightFindings ?? [];
  state.composer.compiled = result.compiled ?? null;
  renderComposerFindings();
  renderComposerPreview();
  const total = (state.composer.findings.length + state.composer.preflightFindings.length);
  say(total === 0 ? 'Graph validates cleanly offline and previews with the real visual renderer.' : `Graph validation found ${total} issue(s).`, total > 0);
}

async function compileComposerGraph() {
  if (!state.draftId) return;
  const graph = currentGraph();
  if (!graph) {
    say('Create a node graph first.', true);
    return;
  }
  if (state.autosaveTimer) {
    clearTimeout(state.autosaveTimer);
    state.autosaveTimer = null;
  }
  const response = await api(`/api/studio/drafts/${state.draftId}/graph/compile`, {
    method: 'POST',
    body: { graph, expectedRevision: state.revision },
  });
  if (!response.ok) {
    const findings = response.body?.findings ?? [];
    state.composer.validated = true;
    state.composer.findings = findings;
    state.composer.preflightFindings = [];
    renderComposerFindings();
    say(response.body?.error ?? 'Node graph compile failed; nothing was saved.', true);
    return;
  }
  state.manifest = cloneManifest(response.body.view.manifest);
  state.revision = response.body.view.draft.revision;
  state.composer.compiled = response.body.view.manifest;
  state.composer.validated = true;
  state.composer.findings = [];
  state.composer.preflightFindings = [];
  markDirty(false);
  renderAll();
  renderComposer();
  say('Compiled node graph into the isolated draft. Nothing was activated.');
  scheduleHistoryRefresh();
}

// --- pointer timeline interactions ---------------------------------------

function beginScrub(event) {
  if (event.button !== undefined && event.button !== 0) return;
  if (currentGraph()) {
    say('Node Composer owns scenes and timeline cues; edit the graph instead.', true);
    return;
  }
  event.preventDefault();
  const rect = ui.timelineContent.getBoundingClientRect();
  const seek = (clientX) => {
    const ms = clamp((clientX - rect.left - 152) / state.pixelsPerMs, 0, state.timeline?.durationMs ?? 0);
    clock.seek(state.snapEnabled && !event.shiftKey ? snapMs(ms, { sceneBoundaries: (state.timeline?.scenes ?? []).map((span) => span.startMs), stepMs: state.timeline?.snapToTimeMs ?? 250 }) : ms);
    updatePlayhead(clock.position());
    const span = sceneAtElapsed(clock.position());
    if (span && span.sceneId !== state.selectedSceneId) {
      state.selectedSceneId = span.sceneId;
      renderSceneList();
      renderPreview();
      renderInspector();
    }
  };
  seek(event.clientX);
  const move = (moveEvent) => seek(moveEvent.clientX);
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}

function beginClipPointer(event, clip, node) {
  if (currentGraph()) {
    say('Node Composer owns scenes and timeline cues; edit the graph instead.', true);
    return;
  }
  if (event.button !== undefined && event.button !== 0) return;
  if (clip.editable === false) return;
  const handle = event.target?.closest?.('.studio-clip-handle');
  event.preventDefault();
  event.stopPropagation();
  state.selectedClipId = clip.id;
  for (const other of ui.timelineTracks.querySelectorAll('.studio-clip')) other.setAttribute('aria-selected', String(other.dataset.clipId === clip.id));
  if (clip.sceneId && clip.sceneId !== state.selectedSceneId) {
    state.selectedSceneId = clip.sceneId;
    renderSceneList();
    renderInspector();
    renderPreview();
  }
  const startX = event.clientX;
  const edge = handle?.dataset.edge ?? 'move';
  const ppm = state.pixelsPerMs;
  const originalLeft = node.offsetLeft;
  const originalWidth = node.offsetWidth;
  const move = (moveEvent) => {
    const dx = moveEvent.clientX - startX;
    if (edge === 'end') node.style.width = `${Math.max(6, originalWidth + dx)}px`;
    else if (edge === 'start') {
      node.style.left = `${Math.max(0, originalLeft + dx)}px`;
      node.style.width = `${Math.max(6, originalWidth - dx)}px`;
    } else {
      node.style.left = `${Math.max(0, originalLeft + dx)}px`;
    }
  };
  const up = (upEvent) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    const dx = upEvent.clientX - startX;
    const deltaMs = dx / ppm;
    const options = {
      sceneBoundaries: (state.timeline?.scenes ?? []).flatMap((span) => [span.startMs, span.endMs]),
      stepMs: state.timeline?.snapToTimeMs ?? 250,
      snapToScenes: state.snapEnabled && state.timeline?.snapToScenes !== false,
    };
    let next;
    if (edge === 'move') {
      const raw = clip.startMs + deltaMs;
      const snapped = state.snapEnabled && !upEvent.shiftKey ? snapMs(raw, options) : Math.max(0, Math.round(raw));
      next = moveClipInManifest(state.manifest, clip, snapped, { ...options, stepMs: 0, snapToScenes: false, boundaries: [] });
    } else {
      const stepDelta = state.snapEnabled && !upEvent.shiftKey ? Math.round(deltaMs / (state.timeline?.snapToTimeMs || 250)) * (state.timeline?.snapToTimeMs || 250) : Math.round(deltaMs);
      next = trimClipInManifest(state.manifest, clip, edge === 'start' ? 'start' : 'end', stepDelta);
    }
    commitManifest(next, { inspector: false });
    if (clip.sceneId) renderInspector();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}

// --- transport -------------------------------------------------------------

function stopTicker() {
  if (state.transportTicker) {
    clearInterval(state.transportTicker);
    state.transportTicker = null;
  }
}

function startTicker() {
  if (state.transportTicker) return;
  state.transportTicker = setInterval(() => {
    const elapsed = clock.position();
    updatePlayhead(elapsed);
    const span = sceneAtElapsed(elapsed);
    if (span && span.sceneId !== state.selectedSceneId) {
      state.selectedSceneId = span.sceneId;
      renderSceneList();
      renderPreview();
      renderInspector();
      hydrateWaveforms();
    }
    if (!clock.isPlaying()) {
      stopTicker();
      if (ui.transportPlay) ui.transportPlay.textContent = 'Play';
    }
  }, 80);
}

function transportPlay() {
  if (!state.timeline) return;
  if (clock.position() >= (state.timeline.durationMs || 0) && state.timeline.durationMs > 0) clock.seek(0);
  clock.play();
  if (ui.transportPlay) ui.transportPlay.textContent = 'Playing…';
  startTicker();
}

function transportPause() {
  clock.pause();
  stopTicker();
  updatePlayhead(clock.position());
  if (ui.transportPlay) ui.transportPlay.textContent = 'Play';
}

function transportStop() {
  clock.stop();
  stopTicker();
  updatePlayhead(0);
  if (ui.transportPlay) ui.transportPlay.textContent = 'Play';
  const first = (state.timeline?.scenes ?? [])[0];
  if (first && first.sceneId !== state.selectedSceneId) selectScene(first.sceneId);
}

function transportStepScene(direction) {
  const spans = state.timeline?.scenes ?? [];
  if (spans.length === 0) return;
  const current = sceneAtElapsed(clock.position());
  const index = spans.findIndex((span) => span.sceneId === current?.sceneId);
  const target = spans[clamp(index + direction, 0, spans.length - 1)];
  if (!target) return;
  clock.seek(target.startMs);
  updatePlayhead(target.startMs);
  if (target.sceneId !== state.selectedSceneId) selectScene(target.sceneId);
}

// --- draft lifecycle -------------------------------------------------------

async function refreshDrafts(selectId = null) {
  const response = await api('/api/studio/drafts');
  state.drafts = response.ok ? response.body?.drafts ?? [] : [];
  if (ui.draftsSelect) {
    ui.draftsSelect.replaceChildren();
    for (const draft of state.drafts) {
      const option = el('option', null, `${draft.title} · r${draft.manifestRevision} (${draft.sceneCount} scenes)`);
      option.value = draft.draftId;
      ui.draftsSelect.appendChild(option);
    }
    if (state.draftId) ui.draftsSelect.value = state.draftId;
    else if (selectId) ui.draftsSelect.value = selectId;
  }
}

function mergeEffectsLabLooks() {
  try {
    const raw = localStorage.getItem('stagemind.effects-lab-looks.v1');
    if (!raw || !state.manifest) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return;
    const next = state.manifest;
    let changed = false;
    const studio = ensureStudio(next);
    studio.looks = Array.isArray(studio.looks) ? studio.looks : [];
    for (const [name, look] of Object.entries(parsed).slice(0, 30)) {
      if (!look || typeof look !== 'object' || studio.looks.some((entry) => entry?.name === name)) continue;
      const sceneId = typeof look.sceneId === 'string' && look.sceneId ? look.sceneId : 'cosmic-gravity';
      const params = look.params && typeof look.params === 'object' ? look.params : {};
      studio.looks.push({ name, sceneId, params });
      changed = true;
      if (studio.looks.length >= 60) break;
    }
    if (changed) state.manifest = next;
  } catch {
    // localStorage may be unavailable or contain stale data.
  }
}

function loadView(view) {
  if (!view) return;
  state.manifest = cloneManifest(view.manifest);
  state.revision = view.draft.revision;
  state.draftId = view.draft.draftId;
  state.title = view.draft.title;
  state.dirty = false;
  markDirty(false);
  mergeEffectsLabLooks();
  const sceneList = scenes();
  if (!sceneList.some((scene) => scene?.id === state.selectedSceneId)) {
    state.selectedSceneId = sceneList[0]?.id ?? null;
  }
  state.selectedClipId = null;
  state.waveformCache.clear();
  const graph = currentGraph();
  state.composer.findings = [];
  state.composer.preflightFindings = [];
  state.composer.validated = false;
  state.composer.pendingOutput = null;
  state.composer.compiled = null;
  state.composer.dragging = null;
  state.composer.panning = null;
  if (graph) {
    const viewport = graph.viewport && typeof graph.viewport === 'object' ? graph.viewport : null;
    state.composer.panX = Number.isFinite(viewport?.x) ? viewport.x : 24;
    state.composer.panY = Number.isFinite(viewport?.y) ? viewport.y : 24;
    state.composer.zoom = clamp(Number(viewport?.zoom) || 1, 0.2, 4);
    if (!state.selectedNodeId || !(graph.nodes ?? []).some((node) => node.id === state.selectedNodeId)) {
      state.selectedNodeId = (graph.nodes ?? []).find((node) => node.type === 'scene')?.id ?? graph.nodes?.[0]?.id ?? null;
    }
    state.composer.previewSceneId = sceneList[0]?.id ?? null;
    state.workspace = 'composer';
  } else {
    state.selectedNodeId = null;
    state.composer.previewSceneId = null;
    if (state.workspace === 'composer') state.workspace = 'cartridge';
  }
  renderAll();
  renderFindings([]);
  void refreshAssets();
  void refreshHistory();
  if (ui.draftsSelect) ui.draftsSelect.value = state.draftId;
}

function renderAll() {
  refreshTimelineState();
  renderSceneList();
  renderTimeline();
  renderInspector();
  renderPreview();
  syncDraftButtons();
  updatePlayhead(clock.position());
  applyWorkspaceVisibility();
  applyOwnershipLock();
  renderComposer();
  if (ui.duplicateId && !ui.duplicateId.value && state.manifest?.id) ui.duplicateId.value = `${state.manifest.id}-remix`;
  if (ui.previewTitle) ui.previewTitle.tabIndex = -1;
}

async function loadDraft(draftId) {
  say('Loading draft…');
  const response = await api(`/api/studio/drafts/${encodeURIComponent(draftId)}`);
  if (!response.ok) {
    say(response.body?.error ?? 'Could not load draft.', true);
    return;
  }
  state.draftId = draftId;
  state.selectedSceneId = null;
  loadView(response.body.view);
  if (ui.draftsSelect) ui.draftsSelect.value = draftId;
  say(`Draft loaded (revision ${state.revision}). Editing is isolated from the live stage.`);
}

async function createDraftFromServer(payload, message) {
  const response = await api('/api/studio/drafts/create', { method: 'POST', body: payload });
  if (!response.ok) {
    say(response.body?.error ?? 'Could not create draft.', true);
    return;
  }
  state.draftId = response.body.draft.draftId;
  await refreshDrafts(state.draftId);
  loadView(response.body.view);
  say(message ?? response.body.message ?? 'Created draft.');
}

async function saveDraft(options = {}) {
  if (!state.draftId || !state.manifest || state.saving) return false;
  if (state.autosaveTimer) {
    clearTimeout(state.autosaveTimer);
    state.autosaveTimer = null;
  }
  const sentGraphKey = JSON.stringify(state.manifest?.nodeGraph ?? null);
  state.saving = true;
  try {
    const response = await api(`/api/studio/drafts/${state.draftId}/save`, {
      method: 'POST',
      body: {
        manifest: state.manifest,
        expectedRevision: state.revision,
        ...(options.label ? { label: options.label } : {}),
        ...(options.autosave ? { autosave: true } : {}),
      },
    });
    if (!response.ok) {
      if (!options.quiet) say(response.body?.error ?? 'Save failed.', true);
      if (response.status === 409) say('Draft conflict: another window or tab changed this draft. Reload before saving.', true);
      return false;
    }
    state.revision = response.body.view.draft.revision;
    state.lastSavedAt = Date.now();
    const returnedManifest = response.body.view?.manifest;
    const currentGraphKey = JSON.stringify(state.manifest?.nodeGraph ?? null);
    if (returnedManifest && currentGraphKey === sentGraphKey) {
      state.manifest = cloneManifest(returnedManifest);
      if (state.manifest?.nodeGraph) state.composer.compiled = null;
      if (state.workspace === 'composer' && state.manifest?.nodeGraph) {
        renderTimeline();
        renderSceneList();
        renderPreview();
        renderComposer({ preserveInspector: true });
      } else {
        renderAll();
      }
    }
    markDirty(false);
    if (ui.undo) ui.undo.disabled = false;
    if (ui.redo) ui.redo.disabled = false;
    if (!options.quiet) say(options.autosave ? 'Autosaved draft.' : 'Saved draft.');
    scheduleHistoryRefresh();
    return true;
  } finally {
    state.saving = false;
  }
}

let historyRefreshTimer = null;
function scheduleHistoryRefresh() {
  if (historyRefreshTimer) clearTimeout(historyRefreshTimer);
  historyRefreshTimer = setTimeout(() => {
    historyRefreshTimer = null;
    if (state.activeTab === 'history') void refreshHistory();
  }, 1200);
}

async function undoDraft() {
  if (!state.draftId) return;
  if (state.dirty) await saveDraft({ autosave: true, quiet: true });
  const response = await api(`/api/studio/drafts/${state.draftId}/undo`, {
    method: 'POST',
    body: { expectedRevision: state.revision },
  });
  if (!response.ok) {
    say(response.body?.error ?? 'Undo unavailable.', true);
    return;
  }
  loadView(response.body.view);
  say('Undid the last draft edit.');
}

async function redoDraft() {
  if (!state.draftId) return;
  if (state.dirty) await saveDraft({ autosave: true, quiet: true });
  const response = await api(`/api/studio/drafts/${state.draftId}/redo`, {
    method: 'POST',
    body: { expectedRevision: state.revision },
  });
  if (!response.ok) {
    say(response.body?.error ?? 'Redo unavailable.', true);
    return;
  }
  loadView(response.body.view);
  say('Redid the last draft edit.');
}

// --- validation, export, publish, duplicate -------------------------------

async function validateDraft() {
  if (!state.draftId) return;
  if (state.dirty) await saveDraft({ autosave: true, quiet: true });
  const response = await api(`/api/studio/drafts/${state.draftId}/validate`);
  const result = response.body?.result;
  if (!result) {
    say(response.body?.error ?? 'Validation failed.', true);
    return;
  }
  renderFindings([...(result.findings ?? []), ...(result.studioFindings ?? [])]);
  if (response.ok) say('Draft validates cleanly and is ready to publish or export.');
  else say(`Validation found ${(result.findings?.length ?? 0) + (result.studioFindings?.length ?? 0)} issue(s).`, true);
}

async function exportDraft() {
  if (!state.draftId) return;
  if (state.dirty && !(await saveDraft({ quiet: true }))) return;
  const includePrivate = ui.exportPrivate?.checked ? '1' : '0';
  say('Building portable .stagemind cartridge…');
  try {
    const response = await fetch(`/api/studio/export?id=${encodeURIComponent(state.draftId)}&includePrivate=${includePrivate}`, { cache: 'no-store' });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      renderFindings(body.findings ?? []);
      say(body.error ?? body.findings?.map((finding) => `${finding.code}: ${finding.message}`).join('; ') ?? 'Export refused.', true);
      return;
    }
    const blob = await response.blob();
    const disposition = response.headers.get('content-disposition') ?? '';
    const match = /filename="([^"]+)"/.exec(disposition);
    const filename = match?.[1] ?? `${state.manifest?.id ?? 'cartridge'}.stagemind`;
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    say(`Exported ${filename}.`);
  } catch (error) {
    say(`Export failed: ${error?.message ?? error}`, true);
  }
}

async function publishDraft() {
  if (!state.draftId) return;
  if (state.dirty && !(await saveDraft({ quiet: true }))) return;
  const send = async (payload) => api(`/api/studio/drafts/${state.draftId}/publish`, {
    method: 'POST',
    body: { expectedRevision: state.revision, ...payload },
  });
  let response = await send({});
  if (!response.ok && response.status === 409 && response.body?.findings?.some((finding) => finding.code === 'conflict.exists')) {
    const confirmed = typeof window.confirm === 'function' ? window.confirm(`Production ${state.manifest.id} exists. Replace it with a staged backup?`) : false;
    if (confirmed) response = await send({ confirmReplace: true });
  }
  if (!response.ok) {
    renderFindings(response.body?.findings ?? []);
    say(response.body?.findings?.map((finding) => `${finding.code}: ${finding.message}`).join('; ') ?? response.body?.error ?? 'Publish refused.', true);
    return;
  }
  if (response.body?.draft) {
    state.manifest = cloneManifest(response.body.draft.manifest);
    state.revision = response.body.draft.revision;
    state.dirty = false;
    markDirty(false);
    renderAll();
  }
  await refreshDrafts(state.draftId);
  say(response.body.message ?? 'Published revision. The live stage was not activated.');
  scheduleHistoryRefresh();
}

async function duplicateDraftFromInputs() {
  if (!state.draftId) return;
  const newId = (ui.duplicateId?.value ?? '').trim();
  if (!newId) {
    say('Enter a new production id before duplicating.', true);
    return;
  }
  if (state.dirty) await saveDraft({ autosave: true, quiet: true });
  const response = await api(`/api/studio/drafts/${state.draftId}/duplicate`, {
    method: 'POST',
    body: { newId, ...(ui.duplicateTitle?.value?.trim() ? { title: ui.duplicateTitle.value.trim() } : {}) },
  });
  if (!response.ok) {
    say(response.body?.error ?? 'Duplicate failed.', true);
    return;
  }
  state.draftId = response.body.draft.draftId;
  await refreshDrafts(state.draftId);
  loadView(response.body.view);
  say(`Duplicated into isolated draft ${newId}. Original cartridge untouched.`);
}

async function importCartridgeFile(file) {
  if (!file) return;
  say(`Importing ${file.name} into an isolated Studio draft…`);
  const buffer = await file.arrayBuffer();
  const response = await api('/api/studio/drafts/import', { method: 'POST', body: buffer });
  if (!response.ok) {
    renderFindings(response.body?.findings ?? []);
    say(response.body?.error ?? response.body?.findings?.map((finding) => `${finding.code}: ${finding.message}`).join('; ') ?? 'Import failed.', true);
    return;
  }
  state.draftId = response.body.draft.draftId;
  await refreshDrafts(state.draftId);
  loadView(response.body.view);
  say(response.body.message ?? 'Imported cartridge into Studio draft.');
}

async function editExistingProduction() {
  const response = await api('/api/production/list');
  const productions = response.ok ? response.body?.productions ?? [] : [];
  if (productions.length === 0) {
    say('No installed productions are available to edit. Create a new draft or import a cartridge.', true);
    return;
  }
  let id = productions[0].id;
  if (productions.length > 1 && typeof window.prompt === 'function') {
    const answer = window.prompt(`Open which production?\n${productions.map((entry) => entry.id).join('\n')}`, productions[0].id);
    if (!answer) return;
    id = answer.trim();
  }
  const open = await api('/api/studio/drafts/from-production', { method: 'POST', body: { productionId: id } });
  if (!open.ok) {
    say(open.body?.error ?? 'Could not open production.', true);
    return;
  }
  state.draftId = open.body.draft.draftId;
  await refreshDrafts(state.draftId);
  loadView(open.body.view);
  say(`Editing ${id} in an isolated draft; the installed cartridge is untouched.`);
}

// --- assets -----------------------------------------------------------------

async function refreshAssets() {
  if (!state.draftId) return;
  const response = await api(`/api/studio/drafts/${state.draftId}/assets`);
  if (!response.ok) return;
  state.assetReport = response.body;
  renderAssetReport();
  if (ui.sceneNarrationAudio) renderInspector();
}

async function refreshHistory() {
  if (!state.draftId) return;
  const response = await api(`/api/studio/drafts/${state.draftId}/history`);
  if (!response.ok) return;
  state.history = response.body?.history ?? [];
  renderHistory();
}

function renderHistory() {
  if (!ui.historyList) return;
  ui.historyList.replaceChildren();
  if (state.history.length === 0) {
    ui.historyList.appendChild(el('p', 'studio-empty', 'No history yet.'));
    return;
  }
  for (const entry of state.history) {
    const item = el('div', 'studio-history-item');
    item.appendChild(el('span', 'studio-list-main', `r${entry.revision} · ${entry.label}`));
    item.appendChild(el('small', null, new Date(entry.at).toLocaleTimeString()));
    const restore = el('button', null, 'Restore');
    restore.type = 'button';
    restore.addEventListener('click', async () => {
      if (state.dirty) await saveDraft({ autosave: true, quiet: true });
      const response = await api(`/api/studio/drafts/${state.draftId}/restore`, {
        method: 'POST',
        body: { entryId: entry.id, expectedRevision: state.revision },
      });
      if (!response.ok) {
        say(response.body?.error ?? 'Restore failed.', true);
        return;
      }
      loadView(response.body.view);
      say(`Restored history snapshot: ${entry.label}.`);
    });
    item.appendChild(restore);
    ui.historyList.appendChild(item);
  }
}

function renderAssetReport() {
  const report = state.assetReport;
  if (!report || !ui.assetList) return;
  const assets = report.assets ?? [];
  if (ui.assetSummary) {
    ui.assetSummary.textContent = `${assets.length} local asset${assets.length === 1 ? '' : 's'} · ${(report.totalBytes / 1024).toFixed(1)} KiB · ${(report.declared ?? []).length} declared · ${(report.unreferenced ?? []).length} unreferenced`;
  }
  if (ui.assetMissing) {
    ui.assetMissing.replaceChildren();
    if ((report.missing ?? []).length > 0) {
      ui.assetMissing.hidden = false;
      ui.assetMissing.textContent = `Missing references: ${report.missing.map((entry) => entry.path).join(', ')}`;
    } else {
      ui.assetMissing.hidden = true;
    }
  }
  if (ui.assetDuplicates) {
    ui.assetDuplicates.replaceChildren();
    if ((report.duplicates ?? []).length > 0) {
      ui.assetDuplicates.hidden = false;
      ui.assetDuplicates.textContent = `Duplicate content: ${report.duplicates.map((group) => group.paths.join(' = ')).join('; ')}`;
    } else {
      ui.assetDuplicates.hidden = true;
    }
  }
  ui.assetList.replaceChildren();
  if (assets.length === 0) {
    ui.assetList.appendChild(el('p', 'studio-empty', 'No assets in this draft yet. Import images, audio, supported video or knowledge documents.'));
    return;
  }
  for (const asset of assets) {
    const card = el('div', 'studio-asset-card');
    card.dataset.assetPath = asset.path;
    card.appendChild(el('strong', null, asset.path.split('/').pop() ?? asset.path));
    const meta = el('div', 'studio-asset-meta', `${asset.path} · ${asset.kind} · ${(asset.bytes / 1024).toFixed(1)} KiB · ${asset.declared ? asset.category : 'unreferenced'} · ${asset.sha256.slice(0, 12)}`);
    card.appendChild(meta);
    const url = assetUrl(state.draftId, asset.path);
    if (asset.kind === 'image') {
      const image = document.createElement('img');
      image.alt = asset.path;
      image.loading = 'lazy';
      image.src = url;
      card.appendChild(image);
    } else if (asset.kind === 'audio') {
      const audio = document.createElement('audio');
      audio.controls = true;
      audio.preload = 'none';
      audio.src = url;
      card.appendChild(audio);
      const waveform = el('div', 'studio-waveform');
      waveform.dataset.path = asset.path;
      waveform.style.position = 'relative';
      waveform.style.height = '24px';
      card.appendChild(waveform);
      const cached = state.waveformCache.get(asset.path);
      if (Array.isArray(cached)) {
        cached.forEach((peak) => {
          const bar = el('span');
          bar.style.height = `${Math.max(4, Math.round(peak * 100))}%`;
          waveform.appendChild(bar);
        });
      } else if (!cached) {
        void ensureWaveform(asset.path);
      }
    } else if (asset.kind === 'video') {
      const video = document.createElement('video');
      video.controls = true;
      video.preload = 'metadata';
      video.src = url;
      card.appendChild(video);
    }
    const actions = el('div', 'studio-asset-actions');
    const open = el('a', 'studio-link', 'Open');
    open.href = url;
    open.target = '_blank';
    open.rel = 'noopener';
    actions.appendChild(open);
    const remove = el('button', null, asset.declared ? 'Detach & remove' : 'Remove');
    remove.type = 'button';
    remove.addEventListener('click', async () => {
      const response = await api(`/api/studio/drafts/${state.draftId}/assets?path=${encodeURIComponent(asset.path)}&detach=${asset.declared ? '1' : '0'}`, { method: 'DELETE' });
      if (!response.ok) {
        say(response.body?.error ?? 'Could not remove asset.', true);
        return;
      }
      const view = await api(`/api/studio/drafts/${state.draftId}`);
      if (view.ok) loadView(view.body.view);
      say(`Removed ${asset.path}.`);
    });
    actions.appendChild(remove);
    card.appendChild(actions);
    ui.assetList.appendChild(card);
  }
}

async function importSelectedAsset() {
  const file = ui.assetFile?.files?.[0];
  if (!file) {
    say('Choose a local asset file first.', true);
    return;
  }
  const params = new URLSearchParams({ filename: file.name });
  if (ui.assetKind?.value) params.set('kind', ui.assetKind.value);
  if (ui.assetLabel?.value?.trim()) params.set('label', ui.assetLabel.value.trim());
  if (ui.assetAudioKind?.value) params.set('audioKind', ui.assetAudioKind.value);
  say(`Importing ${file.name}…`);
  const buffer = await file.arrayBuffer();
  const response = await api(`/api/studio/drafts/${state.draftId}/assets?${params.toString()}`, { method: 'POST', body: buffer });
  if (!response.ok) {
    say(response.body?.error ?? 'Asset import refused.', true);
    return;
  }
  if (response.body.view) loadView(response.body.view);
  else await refreshAssets();
  await refreshAssets();
  say(response.body.message ?? `Imported ${file.name}.`);
}

// --- AI configuration -------------------------------------------------------

function validateAiLocal() {
  const studio = studioConfig();
  const findings = [];
  if (!studio?.ai) return findings;
  const sceneIds = new Set(scenes().map((scene) => scene.id));
  for (const action of studio.ai.allowedActions ?? []) {
    if (!STUDIO_AI_SAFE_ACTIONS.includes(action)) findings.push(`AI action "${action}" is not allowed.`);
  }
  for (const sceneId of Object.keys(studio.ai.sceneContext ?? {})) {
    if (!sceneIds.has(sceneId)) findings.push(`AI scene context names unknown scene "${sceneId}".`);
  }
  const speed = Number(studio.ai.voice?.speed ?? 1);
  if (!(speed >= 0.5 && speed <= 2)) findings.push('Voice speed must be between 0.5 and 2.');
  if ((studio.ai.presenterInstructions ?? '').length > 8000) findings.push('Presenter instructions exceed 8000 characters.');
  return findings;
}

async function simulateAi() {
  if (!state.draftId) return;
  if (state.dirty) await saveDraft({ autosave: true, quiet: true });
  const action = ui.aiSimAction?.value ?? '';
  const actionArgs = {};
  if (action === 'goto' && ui.aiSimScene?.value?.trim()) actionArgs.sceneId = ui.aiSimScene.value.trim();
  const response = await api(`/api/studio/drafts/${state.draftId}/ai/simulate`, {
    method: 'POST',
    body: {
      ...(ui.aiPrompt?.value ? { prompt: ui.aiPrompt.value } : {}),
      ...(currentScene() ? { sceneId: currentScene().id } : {}),
      ...(action ? { action, actionArgs } : {}),
    },
  });
  if (!response.ok) {
    say(response.body?.error ?? 'Simulation failed.', true);
    return;
  }
  if (ui.aiResult) ui.aiResult.textContent = JSON.stringify(response.body.result, null, 2);
  say('Offline AI simulation completed (no network, no paid provider call).');
}

// --- rehearsal --------------------------------------------------------------

function stopRehearsalPolling() {
  if (state.rehearsal.pollTimer) {
    clearInterval(state.rehearsal.pollTimer);
    state.rehearsal.pollTimer = null;
  }
}

async function refreshRehearsalSnapshot() {
  if (!state.rehearsal.sessionId) return;
  const response = await api(`/api/studio/rehearsal?sessionId=${encodeURIComponent(state.rehearsal.sessionId)}`);
  if (!response.ok) return;
  state.rehearsal.snapshot = response.body.snapshot;
  renderRehearsal();
}

function renderRehearsal() {
  const snapshot = state.rehearsal.snapshot;
  if (!snapshot) return;
  if (ui.rehearsalClock) ui.rehearsalClock.textContent = formatClock(snapshot.elapsedMs);
  if (ui.rehearsalDuration) ui.rehearsalDuration.textContent = `/ ${formatClock(snapshot.durationMs)}`;
  if (ui.rehearsalProgress) ui.rehearsalProgress.style.width = `${Math.round((snapshot.sceneProgress ?? 0) * 100)}%`;
  if (ui.rehearsalScene) {
    ui.rehearsalScene.textContent = snapshot.scene
      ? `Scene ${snapshot.sceneIndex + 1}/${snapshot.sceneCount} · ${snapshot.scene.title} · ${snapshot.mode} · ${snapshot.playing ? 'playing' : 'paused'}`
      : 'No scene selected.';
  }
  if (ui.rehearsalNotes) ui.rehearsalNotes.textContent = snapshot.notes || 'No presenter notes for this scene.';
  if (ui.rehearsalMixer) {
    ui.rehearsalMixer.textContent = snapshot.mixer
      ? JSON.stringify(snapshot.mixer, null, 2)
      : 'This presentation has no mixer configuration.';
  }
  if (ui.rehearsalVisual) {
    ui.rehearsalVisual.textContent = JSON.stringify({
      documentId: snapshot.visual?.documentId,
      world: snapshot.visual?.world,
      transition: snapshot.visual?.transition,
      targetFps: snapshot.visual?.targetFps,
      sceneProgress: Math.round((snapshot.sceneProgress ?? 0) * 100),
      simulatedAt: snapshot.simulatedAt,
    }, null, 2);
  }
  if (ui.rehearsalUpcoming) {
    ui.rehearsalUpcoming.replaceChildren();
    if ((snapshot.upcomingCues ?? []).length === 0) ui.rehearsalUpcoming.appendChild(el('li', 'studio-empty', 'No upcoming cues.'));
    for (const cue of snapshot.upcomingCues ?? []) {
      const li = el('li');
      li.appendChild(el('span', 'studio-list-main', `${cue.label} · ${cue.kind}`));
      li.appendChild(el('small', null, `+${formatDurationMs(cue.inMs)}`));
      ui.rehearsalUpcoming.appendChild(li);
    }
  }
  if (ui.rehearsalLog) {
    ui.rehearsalLog.replaceChildren();
    const log = [...(snapshot.log ?? [])].slice(-60).reverse();
    for (const entry of log) {
      const li = el('li');
      li.appendChild(el('span', null, `${formatClock(entry.elapsedMs)} ${entry.type}`));
      li.appendChild(document.createTextNode(` ${entry.label ?? entry.text ?? ''}${entry.sceneId ? ` [${entry.sceneId}]` : ''}`));
      ui.rehearsalLog.appendChild(li);
    }
  }
}

async function startRehearsal() {
  if (!state.draftId) return;
  if (state.dirty) await saveDraft({ autosave: true, quiet: true });
  const response = await api('/api/studio/rehearsal/start', {
    method: 'POST',
    body: {
      draftId: state.draftId,
      mode: ui.rehearsalMode?.value === 'timed' ? 'timed' : 'manual',
      ...(currentScene() ? { sceneId: currentScene().id } : {}),
    },
  });
  if (!response.ok) {
    say(response.body?.error ?? 'Could not start rehearsal.', true);
    return;
  }
  state.rehearsal.sessionId = response.body.sessionId;
  state.rehearsal.snapshot = response.body.snapshot;
  renderRehearsal();
  stopRehearsalPolling();
  state.rehearsal.pollTimer = setInterval(() => void refreshRehearsalSnapshot(), 200);
  say('Rehearsal started in isolation. The live audience stage is untouched.');
}

async function controlRehearsal(action, extra = {}) {
  if (!state.rehearsal.sessionId) {
    say('Start a rehearsal first.', true);
    return;
  }
  const response = await api('/api/studio/rehearsal/control', {
    method: 'POST',
    body: { sessionId: state.rehearsal.sessionId, action, ...extra },
  });
  if (!response.ok) {
    say(response.body?.error ?? 'Rehearsal control failed.', true);
    return;
  }
  state.rehearsal.snapshot = response.body.snapshot;
  renderRehearsal();
}

async function stopRehearsal() {
  if (state.rehearsal.sessionId) {
    await api('/api/studio/rehearsal/stop', { method: 'POST', body: { sessionId: state.rehearsal.sessionId } });
  }
  stopRehearsalPolling();
  state.rehearsal.sessionId = null;
  state.rehearsal.snapshot = null;
  say('Rehearsal ended. Live stage was never touched.');
}

async function runRehearsalAi() {
  if (!state.rehearsal.sessionId) {
    say('Start a rehearsal first.', true);
    return;
  }
  const prompt = ui.rehearsalAiPrompt?.value ?? '';
  const response = await api('/api/studio/rehearsal/ai', {
    method: 'POST',
    body: { sessionId: state.rehearsal.sessionId, ...(prompt ? { prompt } : {}) },
  });
  if (!response.ok) {
    say(response.body?.error ?? 'Simulated AI interaction failed.', true);
    return;
  }
  if (ui.rehearsalAiOutput) ui.rehearsalAiOutput.textContent = JSON.stringify(response.body.result, null, 2);
  state.rehearsal.snapshot = response.body.snapshot;
  renderRehearsal();
}

// --- inspector binding ------------------------------------------------------

function bindSceneInspector() {
  const applyScene = (patch, options = {}) => {
    const scene = currentScene();
    if (!scene) return;
    commitManifest(updateSceneInManifest(state.manifest, scene.id, patch), options);
  };
  const applySettings = (mutate, options = {}) => {
    const scene = currentScene();
    if (!scene) return;
    const next = cloneManifest(state.manifest);
    const studio = ensureStudio(next);
    studio.scenes = studio.scenes && typeof studio.scenes === 'object' ? studio.scenes : {};
    const settings = studio.scenes[scene.id] && typeof studio.scenes[scene.id] === 'object' ? studio.scenes[scene.id] : {};
    mutate(settings, next, scene);
    studio.scenes[scene.id] = settings;
    commitManifest(next, options);
  };
  const applySceneAudio = (patch) => {
    const scene = currentScene();
    if (!scene) return;
    const next = cloneManifest(state.manifest);
    const targetScene = next.scenes?.find((entry) => entry.id === scene.id);
    if (!targetScene) return;
    if (!next.audio || typeof next.audio !== 'object') next.audio = { assets: [], presets: [], scenes: {}, cues: [] };
    if (!next.audio.scenes || typeof next.audio.scenes !== 'object') next.audio.scenes = {};
    const current = { ...(targetScene.audio ?? {}), ...(next.audio.scenes[scene.id] ?? {}) };
    for (const [key, value] of Object.entries(patch)) {
      if (value === '' || value === undefined || value === null) delete current[key];
      else current[key] = value;
    }
    targetScene.audio = cloneManifest(current);
    next.audio.scenes[scene.id] = cloneManifest(current);
    commitManifest(next, { inspector: false });
  };

  ui.sceneTitle?.addEventListener('input', () => applyScene({ title: ui.sceneTitle.value }, { inspector: false }));
  ui.sceneBody?.addEventListener('input', () => applyScene({ body: ui.sceneBody.value }, { inspector: false }));
  ui.sceneVisual?.addEventListener('change', () => {
    const value = ui.sceneVisual.value;
    applyScene(value ? { visual: value } : { visual: undefined });
  });
  ui.sceneWorld?.addEventListener('change', () => applySettings((settings) => {
    const value = ui.sceneWorld.value;
    if (!value) delete settings.world;
    else settings.world = { ...(settings.world ?? {}), sceneId: value };
  }));
  ui.scenePreset?.addEventListener('change', () => applySettings((settings) => {
    if (!settings.world) settings.world = {};
    if (ui.scenePreset.value.trim()) settings.world.preset = ui.scenePreset.value.trim();
    else delete settings.world.preset;
  }));
  ui.sceneWorldParams?.addEventListener('change', () => {
    const text = ui.sceneWorldParams.value.trim();
    if (!text) {
      applySettings((settings) => { if (settings.world) delete settings.world.params; });
      return;
    }
    try {
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('params must be a JSON object');
      applySettings((settings) => {
        if (!settings.world) settings.world = {};
        settings.world.params = parsed;
      });
    } catch (error) {
      say(`World params must be valid JSON: ${error.message}`, true);
    }
  });
  ui.sceneLookApply?.addEventListener('click', () => {
    const scene = currentScene();
    const lookName = ui.sceneLook?.value;
    if (!scene || !lookName) return;
    commitManifest(applyLookToScene(state.manifest, scene.id, lookName));
    say(`Applied saved look ${lookName} to ${scene.title}.`);
  });
  ui.sceneLookSave?.addEventListener('click', () => {
    const scene = currentScene();
    if (!scene) return;
    const settings = currentSceneSettings();
    const world = settings.world ?? {};
    const suggested = `${scene.title} Look`;
    let name = suggested;
    if (typeof window.prompt === 'function') {
      const answer = window.prompt('Save Effects Lab look as:', suggested);
      if (!answer) return;
      name = answer.trim();
    }
    if (!name) return;
    const next = saveEffectsLook(state.manifest, {
      name,
      sceneId: world.sceneId || 'cosmic-gravity',
      params: world.params || { density: 60, intensity: 75 },
    });
    commitManifest(next);
    say(`Saved look "${name}" into the cartridge studio configuration.`);
  });
  ui.sceneDuration?.addEventListener('change', () => {
    const scene = currentScene();
    if (!scene) return;
    commitManifest(setSceneDuration(state.manifest, scene.id, Number(ui.sceneDuration.value) || 8000), { inspector: false });
  });
  ui.sceneAdvance?.addEventListener('change', () => applySettings((settings) => { settings.advance = ui.sceneAdvance.value === 'timed' ? 'timed' : 'manual'; }));
  ui.sceneTransition?.addEventListener('change', () => applySettings((settings) => {
    settings.transition = { ...(settings.transition ?? {}), style: ui.sceneTransition.value, durationMs: Number(ui.sceneTransitionMs?.value) || 600 };
  }));
  ui.sceneTransitionMs?.addEventListener('change', () => applySettings((settings) => {
    settings.transition = { ...(settings.transition ?? {}), style: ui.sceneTransition?.value || 'crossfade', durationMs: clamp(Number(ui.sceneTransitionMs.value) || 0, 0, 8000) };
  }));
  ui.sceneBackground?.addEventListener('input', () => applySettings((settings) => {
    if (ui.sceneBackground.value.trim()) settings.background = ui.sceneBackground.value.trim();
    else delete settings.background;
  }, { inspector: false }));
  const applyTypography = () => applySettings((settings) => {
    const typography = { ...(settings.typography ?? {}) };
    typography.family = ui.sceneFontFamily?.value || 'display';
    const size = Number(ui.sceneFontSize?.value);
    if (Number.isFinite(size)) typography.size = clamp(size, 12, 160);
    if (ui.sceneFontColor?.value) typography.color = ui.sceneFontColor.value;
    typography.align = ui.sceneAlign?.value || 'left';
    settings.typography = typography;
  }, { inspector: false });
  ui.sceneFontFamily?.addEventListener('change', applyTypography);
  ui.sceneFontSize?.addEventListener('change', applyTypography);
  ui.sceneFontColor?.addEventListener('change', applyTypography);
  ui.sceneAlign?.addEventListener('change', applyTypography);

  ui.sceneMusic?.addEventListener('change', () => applySceneAudio({ music: ui.sceneMusic.value || undefined }));
  ui.sceneLoop?.addEventListener('change', () => applySceneAudio({ loop: ui.sceneLoop.checked }));
  ui.scenePersistent?.addEventListener('change', () => applySceneAudio({ persistent: ui.scenePersistent.checked }));
  ui.sceneIntermission?.addEventListener('change', () => applySceneAudio({ intermission: ui.sceneIntermission.checked }));
  ui.sceneVolume?.addEventListener('change', () => applySceneAudio({ volume: clamp(Number(ui.sceneVolume.value) || 0, 0, 1) }));
  ui.sceneCrossfade?.addEventListener('change', () => applySceneAudio({ crossfadeMs: clamp(Number(ui.sceneCrossfade.value) || 0, 0, 30000) }));
  ui.sceneNotes?.addEventListener('input', () => applyScene({ notes: ui.sceneNotes.value }, { inspector: false }));
  ui.sceneNarration?.addEventListener('input', () => {
    const scene = currentScene();
    if (!scene) return;
    const narration = { ...(scene.narration ?? {}), script: ui.sceneNarration.value };
    applyScene({ narration });
  });
  ui.sceneNarrationAudio?.addEventListener('change', () => {
    const scene = currentScene();
    if (!scene) return;
    const narration = { ...(scene.narration ?? {}) };
    if (ui.sceneNarrationAudio.value) narration.audio = ui.sceneNarrationAudio.value;
    else delete narration.audio;
    narration.audioState = narration.audio ? narration.audioState ?? 'current' : 'missing';
    applyScene({ narration });
  });
  ui.interactiveAdd?.addEventListener('click', () => {
    const scene = currentScene();
    if (!scene) return;
    const label = ui.interactiveLabel?.value?.trim() || 'Interactive cue';
    const kind = ui.interactiveKind?.value || 'ai-prompt';
    const next = cloneManifest(state.manifest);
    const studio = ensureStudio(next);
    studio.scenes = studio.scenes && typeof studio.scenes === 'object' ? studio.scenes : {};
    const settings = studio.scenes[scene.id] && typeof studio.scenes[scene.id] === 'object' ? studio.scenes[scene.id] : {};
    const list = Array.isArray(settings.interactive) ? settings.interactive : [];
    const id = `interactive-${scene.id}-${list.length + 1}`.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 60);
    list.push({ id, label, kind, enabled: true, sceneId: scene.id });
    settings.interactive = list;
    studio.scenes[scene.id] = settings;
    if (ui.interactiveLabel) ui.interactiveLabel.value = '';
    commitManifest(next);
  });
}

function bindAiInspector() {
  const applyAi = (mutate, options = {}) => {
    const next = cloneManifest(state.manifest);
    const studio = ensureStudio(next);
    studio.ai = studio.ai && typeof studio.ai === 'object' ? studio.ai : {};
    mutate(studio.ai, next);
    commitManifest(next, options);
  };
  const lines = (value) => String(value ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  ui.aiInstructions?.addEventListener('input', () => applyAi((ai) => { ai.presenterInstructions = ui.aiInstructions.value; }, { inspector: false }));
  ui.aiKnowledge?.addEventListener('input', () => applyAi((ai) => { ai.presentationKnowledge = ui.aiKnowledge.value; }, { inspector: false }));
  ui.aiSceneContext?.addEventListener('input', () => {
    const scene = currentScene();
    if (!scene) return;
    applyAi((ai) => {
      ai.sceneContext = ai.sceneContext && typeof ai.sceneContext === 'object' ? ai.sceneContext : {};
      if (ui.aiSceneContext.value.trim()) ai.sceneContext[scene.id] = ui.aiSceneContext.value;
      else delete ai.sceneContext[scene.id];
    }, { inspector: false });
  });
  ui.aiRules?.addEventListener('input', () => applyAi((ai) => { ai.interactionRules = lines(ui.aiRules.value); }, { inspector: false }));
  ui.aiPrompts?.addEventListener('input', () => applyAi((ai) => { ai.discussionPrompts = lines(ui.aiPrompts.value); }, { inspector: false }));
  ui.aiRehearsal?.addEventListener('input', () => applyAi((ai) => { ai.rehearsalInstructions = lines(ui.aiRehearsal.value); }, { inspector: false }));
  ui.aiVoiceModel?.addEventListener('input', () => applyAi((ai) => {
    ai.voice = ai.voice && typeof ai.voice === 'object' ? ai.voice : { speed: 1 };
    if (ui.aiVoiceModel.value.trim()) ai.voice.model = ui.aiVoiceModel.value.trim();
    else delete ai.voice.model;
  }, { inspector: false }));
  ui.aiVoiceName?.addEventListener('input', () => applyAi((ai) => {
    ai.voice = ai.voice && typeof ai.voice === 'object' ? ai.voice : { speed: 1 };
    if (ui.aiVoiceName.value.trim()) ai.voice.voice = ui.aiVoiceName.value.trim();
    else delete ai.voice.voice;
  }, { inspector: false }));
  ui.aiVoiceSpeed?.addEventListener('change', () => applyAi((ai) => {
    ai.voice = ai.voice && typeof ai.voice === 'object' ? ai.voice : { speed: 1 };
    ai.voice.speed = clamp(Number(ui.aiVoiceSpeed.value) || 1, 0.5, 2);
  }, { inspector: false }));
  ui.aiVoiceLanguage?.addEventListener('input', () => applyAi((ai) => {
    ai.voice = ai.voice && typeof ai.voice === 'object' ? ai.voice : { speed: 1 };
    if (ui.aiVoiceLanguage.value.trim()) ai.voice.language = ui.aiVoiceLanguage.value.trim();
    else delete ai.voice.language;
  }, { inspector: false }));
  ui.aiValidate?.addEventListener('click', () => {
    const findings = validateAiLocal();
    if (ui.aiValidation) {
      ui.aiValidation.textContent = findings.length === 0
        ? 'AI configuration is valid offline. No provider was contacted.'
        : `AI configuration issues: ${findings.join('; ')}`;
    }
    say(findings.length === 0 ? 'AI configuration valid (offline).' : 'AI configuration has validation findings.', findings.length > 0);
  });
  ui.aiSimulate?.addEventListener('click', () => void simulateAi());
}

function bindComposerControls() {
  ui.workspaceCartridge?.addEventListener('click', () => setWorkspace('cartridge'));
  ui.workspaceComposer?.addEventListener('click', () => setWorkspace('composer'));
  ui.openComposer?.addEventListener('click', () => setWorkspace('composer'));
  ui.composerCreateGraph?.addEventListener('click', () => {
    if (!state.manifest) return;
    const graph = starterGraph();
    state.selectedNodeId = 'scene-1';
    state.composer.pendingOutput = null;
    state.composer.panX = graph.viewport?.x ?? 24;
    state.composer.panY = graph.viewport?.y ?? 24;
    state.composer.zoom = graph.viewport?.zoom ?? 1;
    commitGraph(graph);
    setWorkspace('composer');
    say('Created an explicit node graph for this draft. Existing non-graph drafts are never migrated automatically.');
  });
  ui.composerValidate?.addEventListener('click', () => void validateComposerGraph());
  ui.composerCompile?.addEventListener('click', () => void compileComposerGraph());
  ui.composerFit?.addEventListener('click', () => fitComposerView());
  ui.composerZoomIn?.addEventListener('click', () => {
    state.composer.zoom = clamp(state.composer.zoom * 1.15, 0.25, 2.5);
    applyComposerViewport();
  });
  ui.composerZoomOut?.addEventListener('click', () => {
    state.composer.zoom = clamp(state.composer.zoom / 1.15, 0.25, 2.5);
    applyComposerViewport();
  });
  ui.composerPreviewScene?.addEventListener('change', () => {
    state.composer.previewSceneId = ui.composerPreviewScene.value || null;
    renderComposerPreview();
  });
  ui.composerDeleteNode?.addEventListener('click', () => {
    const graph = currentGraph();
    if (!graph || !state.selectedNodeId) return;
    const removed = state.selectedNodeId;
    state.selectedNodeId = null;
    state.composer.pendingOutput = null;
    commitGraph(deleteGraphNode(graph, removed));
    say(`Deleted node ${removed}.`);
  });
  ui.composerDisconnectNode?.addEventListener('click', () => {
    const graph = currentGraph();
    if (!graph || !state.selectedNodeId) return;
    const id = state.selectedNodeId;
    state.composer.pendingOutput = null;
    commitGraph(disconnectGraphNodeEdges(graph, id));
    say(`Disconnected all edges for node ${id}.`);
  });
  ui.composerConnect?.addEventListener('click', () => {
    const graph = currentGraph();
    if (!graph) return;
    const fromNode = ui.composerConnectFromNode?.value ?? '';
    const fromPort = ui.composerConnectFromPort?.value ?? '';
    const toNode = ui.composerConnectToNode?.value ?? '';
    const toPort = ui.composerConnectToPort?.value ?? '';
    const result = connectGraphPorts(graph, { nodeId: fromNode, portId: fromPort }, { nodeId: toNode, portId: toPort });
    if (!result.ok) {
      say(result.error ?? 'Connection refused.', true);
      return;
    }
    state.composer.pendingOutput = null;
    state.selectedEdgeId = result.edge?.id ?? null;
    commitGraph(result.graph);
    say(`Connected ${fromNode}.${fromPort} to ${toNode}.${toPort}.`);
  });
  ui.composerConnectFromNode?.addEventListener('change', () => renderComposerConnectControls());
  ui.composerConnectToNode?.addEventListener('change', () => renderComposerConnectControls());
  ui.composerCanvas?.addEventListener('pointerdown', (event) => {
    if (event.button !== undefined && event.button !== 0) return;
    if (event.target?.closest?.('.composer-node')) return;
    if (!currentGraph()) return;
    state.composer.panning = {
      startX: event.clientX,
      startY: event.clientY,
      originX: state.composer.panX,
      originY: state.composer.panY,
    };
    const move = (moveEvent) => {
      const panning = state.composer.panning;
      if (!panning) return;
      state.composer.panX = panning.originX + (moveEvent.clientX - panning.startX);
      state.composer.panY = panning.originY + (moveEvent.clientY - panning.startY);
      applyComposerViewport();
    };
    const up = () => {
      state.composer.panning = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  });
  ui.composerCanvas?.addEventListener('wheel', (event) => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const factor = event.deltaY < 0 ? 1.1 : 0.9;
    state.composer.zoom = clamp(state.composer.zoom * factor, 0.25, 2.5);
    applyComposerViewport();
  });
  ui.composerCanvas?.addEventListener('keydown', (event) => {
    const target = event.target;
    const tag = String(target?.tagName ?? '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return;
    const graph = currentGraph();
    if (!graph) return;
    const node = selectedGraphNode();
    if (event.key === 'Escape') {
      state.composer.pendingOutput = null;
      renderComposer({ preserveInspector: true });
      return;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (!node) return;
      event.preventDefault();
      const removed = node.id;
      state.selectedNodeId = null;
      state.composer.pendingOutput = null;
      commitGraph(deleteGraphNode(graph, removed));
      say(`Deleted node ${removed}.`);
      return;
    }
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      state.composer.zoom = clamp(state.composer.zoom * 1.15, 0.25, 2.5);
      applyComposerViewport();
      return;
    }
    if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      state.composer.zoom = clamp(state.composer.zoom / 1.15, 0.25, 2.5);
      applyComposerViewport();
      return;
    }
    if (event.key.toLowerCase() === 'f') {
      event.preventDefault();
      fitComposerView();
      return;
    }
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const delta = arrows[event.key];
    if (!delta || !node) return;
    event.preventDefault();
    const step = event.shiftKey ? 50 : 10;
    const next = moveGraphNode(graph, node.id, { x: node.position.x + delta[0] * step, y: node.position.y + delta[1] * step });
    commitGraph(next, { preserveInspector: true });
  });
}

function bindTabs() {
  for (const tab of ui.tabs) {
    tab.addEventListener('click', () => {
      const name = tab.dataset.studioTab;
      state.activeTab = name;
      for (const other of ui.tabs) other.setAttribute('aria-selected', String(other === tab));
      if (ui.tabScene) ui.tabScene.hidden = name !== 'scene';
      if (ui.tabAi) ui.tabAi.hidden = name !== 'ai';
      if (ui.tabAssets) ui.tabAssets.hidden = name !== 'assets';
      if (ui.tabHistory) ui.tabHistory.hidden = name !== 'history';
      if (name === 'assets') void refreshAssets();
      if (name === 'history') void refreshHistory();
    });
  }
}

function toggleStudioMode(mode) {
  const rehearse = mode === 'rehearse';
  if (ui.modeAuthor) ui.modeAuthor.setAttribute('aria-pressed', String(!rehearse));
  if (ui.modeRehearse) ui.modeRehearse.setAttribute('aria-pressed', String(rehearse));
  if (ui.rehearsalPanel) ui.rehearsalPanel.hidden = !rehearse;
  if (rehearse) {
    transportPause();
  } else {
    void stopRehearsal();
  }
}

function bindGlobalControls() {
  ui.save?.addEventListener('click', () => void saveDraft());
  ui.undo?.addEventListener('click', () => void undoDraft());
  ui.redo?.addEventListener('click', () => void redoDraft());
  ui.validate?.addEventListener('click', () => void validateDraft());
  ui.exportBtn?.addEventListener('click', () => void exportDraft());
  ui.publish?.addEventListener('click', () => void publishDraft());
  ui.duplicate?.addEventListener('click', () => {
    if (ui.duplicateId && !ui.duplicateId.value) ui.duplicateId.value = `${state.manifest?.id ?? 'show'}-remix`;
    void duplicateDraftFromInputs();
  });
  ui.duplicateCreate?.addEventListener('click', () => void duplicateDraftFromInputs());
  ui.historyRefresh?.addEventListener('click', () => void refreshHistory());

  ui.draftNew?.addEventListener('click', () => {
    if (state.dirty) void saveDraft({ autosave: true, quiet: true });
    void createDraftFromServer({ title: 'Untitled Studio presentation' }, 'Created a new isolated Studio draft.');
  });
  ui.draftFromProduction?.addEventListener('click', () => void editExistingProduction());
  ui.draftImport?.addEventListener('click', () => ui.draftImportFile?.click());
  ui.draftImportFile?.addEventListener('change', () => {
    const file = ui.draftImportFile.files?.[0];
    if (file) void importCartridgeFile(file).finally(() => { ui.draftImportFile.value = ''; });
  });
  ui.draftsSelect?.addEventListener('change', async () => {
    if (!ui.draftsSelect.value || ui.draftsSelect.value === state.draftId) return;
    if (state.dirty) await saveDraft({ autosave: true, quiet: true });
    await loadDraft(ui.draftsSelect.value);
  });

  ui.sceneList?.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const list = scenes();
    const index = list.findIndex((scene) => scene.id === state.selectedSceneId);
    const next = list[index + (event.key === 'ArrowDown' ? 1 : -1)];
    if (next) selectScene(next.id);
  });
  ui.sceneAdd?.addEventListener('click', () => {
    const result = addScene(state.manifest, { title: `Scene ${scenes().length + 1}` });
    state.selectedSceneId = result.sceneId;
    commitManifest(result.manifest);
    say(`Added scene ${result.sceneId}.`);
  });
  ui.sceneDuplicate?.addEventListener('click', () => {
    const scene = currentScene();
    if (!scene) return;
    const result = duplicateScene(state.manifest, scene.id);
    if (!result.sceneId) return;
    state.selectedSceneId = result.sceneId;
    commitManifest(result.manifest);
    say(`Duplicated scene as ${result.sceneId}.`);
  });
  ui.sceneDelete?.addEventListener('click', () => {
    const scene = currentScene();
    if (!scene) return;
    const result = deleteScene(state.manifest, scene.id);
    if (!result.deleted) {
      say(result.reason ?? 'Scene could not be deleted.', true);
      return;
    }
    state.selectedSceneId = result.nextSceneId;
    commitManifest(result.manifest);
    say(`Deleted scene ${scene.title || scene.id}.`);
  });
  ui.sceneUp?.addEventListener('click', () => {
    const scene = currentScene();
    if (!scene) return;
    const result = reorderScene(state.manifest, scene.id, 'up');
    if (result.moved) commitManifest(result.manifest, { inspector: false });
  });
  ui.sceneDown?.addEventListener('click', () => {
    const scene = currentScene();
    if (!scene) return;
    const result = reorderScene(state.manifest, scene.id, 'down');
    if (result.moved) commitManifest(result.manifest, { inspector: false });
  });

  ui.transportPlay?.addEventListener('click', transportPlay);
  ui.transportPause?.addEventListener('click', transportPause);
  ui.transportStop?.addEventListener('click', transportStop);
  ui.transportPrev?.addEventListener('click', () => transportStepScene(-1));
  ui.transportNext?.addEventListener('click', () => transportStepScene(1));
  ui.timelineZoom?.addEventListener('input', () => {
    state.zoom = clamp(Number(ui.timelineZoom.value) || 1, 0.35, 3);
    renderTimeline();
    updatePlayhead(clock.position());
  });
  ui.snapToggle?.addEventListener('change', () => { state.snapEnabled = ui.snapToggle.checked; });
  ui.loopApply?.addEventListener('click', () => {
    const start = Math.max(0, Math.round(Number(ui.loopStart?.value) || 0));
    const end = Math.max(0, Math.round(Number(ui.loopEnd?.value) || 0));
    if (end <= start) {
      say('Loop region must end after it starts.', true);
      return;
    }
    const next = cloneManifest(state.manifest);
    const studio = ensureStudio(next);
    studio.presentation = studio.presentation && typeof studio.presentation === 'object' ? studio.presentation : {};
    studio.presentation.loopRegion = { startMs: start, endMs: end };
    commitManifest(next, { inspector: false });
    say('Loop region applied to the timeline transport.');
  });
  ui.loopClear?.addEventListener('click', () => {
    const next = cloneManifest(state.manifest);
    const studio = ensureStudio(next);
    studio.presentation = studio.presentation && typeof studio.presentation === 'object' ? studio.presentation : {};
    studio.presentation.loopRegion = null;
    commitManifest(next, { inspector: false });
    say('Loop region cleared.');
  });
  ui.timelineRuler?.addEventListener('pointerdown', (event) => {
    if (event.target === ui.timelineRuler || event.target.classList?.contains('studio-ruler-tick')) beginScrub(event);
  });
  ui.timelineAddCue?.addEventListener('click', () => {
    const next = cloneManifest(state.manifest);
    const studio = ensureStudio(next);
    studio.tracks = Array.isArray(studio.tracks) ? studio.tracks : [];
    if (!studio.tracks.some((track) => track.id === STUDIO_DEFAULT_TRACK_IDS.ai)) {
      studio.tracks.push({ id: STUDIO_DEFAULT_TRACK_IDS.ai, name: STUDIO_TRACK_LABELS.ai, kind: 'ai' });
    }
    studio.cues = Array.isArray(studio.cues) ? studio.cues : [];
    const base = `studio-cue-${studio.cues.length + 1}`;
    const scene = currentScene();
    studio.cues.push({
      id: base,
      trackId: STUDIO_DEFAULT_TRACK_IDS.ai,
      kind: 'ai',
      label: 'GPT-Live interactive cue',
      startMs: Math.round(clock.position()),
      durationMs: 2000,
      ...(scene ? { sceneId: scene.id } : {}),
      prompt: 'Placeholder discussion prompt',
      action: 'simulate',
    });
    commitManifest(next, { inspector: false });
    say(`Added interactive cue at ${formatClock(clock.position())}.`);
  });

  ui.previewFullscreen?.addEventListener('click', async () => {
    try {
      if (ui.previewStage?.requestFullscreen) await ui.previewStage.requestFullscreen();
      if (ui.previewExitFullscreen) ui.previewExitFullscreen.hidden = false;
      if (ui.previewFullscreen) ui.previewFullscreen.hidden = true;
    } catch (error) {
      say(`Fullscreen unavailable: ${error?.message ?? error}`, true);
    }
  });
  ui.previewExitFullscreen?.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement && document.exitFullscreen) await document.exitFullscreen();
    } catch {
      // ignore
    }
  });
  document.addEventListener('fullscreenchange', () => {
    const active = Boolean(document.fullscreenElement);
    if (ui.previewExitFullscreen) ui.previewExitFullscreen.hidden = !active;
    if (ui.previewFullscreen) ui.previewFullscreen.hidden = active;
  });

  ui.assetImport?.addEventListener('click', () => void importSelectedAsset());
  ui.assetFile?.addEventListener('change', () => {
    const file = ui.assetFile.files?.[0];
    if (file) say(`Selected ${file.name} (${Math.round(file.size / 1024)} KiB).`);
  });

  ui.modeAuthor?.addEventListener('click', () => toggleStudioMode('author'));
  ui.modeRehearse?.addEventListener('click', () => toggleStudioMode('rehearse'));
  ui.rehearsalStart?.addEventListener('click', () => void startRehearsal());
  ui.rehearsalStop?.addEventListener('click', () => void stopRehearsal());
  ui.rehearsalPause?.addEventListener('click', () => void controlRehearsal('pause'));
  ui.rehearsalResume?.addEventListener('click', () => void controlRehearsal('resume'));
  ui.rehearsalPrev?.addEventListener('click', () => void controlRehearsal('previous'));
  ui.rehearsalNext?.addEventListener('click', () => void controlRehearsal('next'));
  ui.rehearsalSeekBtn?.addEventListener('click', () => void controlRehearsal('seek', { elapsedMs: Number(ui.rehearsalSeek?.value) || 0 }));
  ui.rehearsalAiRun?.addEventListener('click', () => void runRehearsalAi());

  window.addEventListener('keydown', (event) => {
    const target = event.target;
    const tag = String(target?.tagName ?? '').toLowerCase();
    const editing = tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable;
    const mod = event.metaKey || event.ctrlKey;
    if (mod && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void saveDraft();
      return;
    }
    if (mod && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) void redoDraft();
      else void undoDraft();
      return;
    }
    if (editing) return;
    if (event.key === ' ') {
      event.preventDefault();
      if (clock.isPlaying()) transportPause();
      else transportPlay();
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      transportStepScene(-1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      transportStepScene(1);
    } else if (event.key.toLowerCase() === 'f') {
      event.preventDefault();
      ui.previewFullscreen?.click();
    }
  });

  window.addEventListener('beforeunload', (event) => {
    if (!state.dirty) return;
    event.preventDefault();
    event.returnValue = '';
  });
}

async function boot() {
  bindTabs();
  bindSceneInspector();
  bindAiInspector();
  bindComposerControls();
  bindGlobalControls();
  await refreshDrafts();
  const requested = new URLSearchParams(location.search).get('draft');
  if (requested && state.drafts.some((draft) => draft.draftId === requested)) {
    await loadDraft(requested);
  } else if (state.drafts.length > 0) {
    await loadDraft(state.drafts[0].draftId);
  } else {
    await createDraftFromServer({ title: 'The Curiosity Engine: Studio Draft' }, 'Created your first isolated Studio draft.');
  }
  window.__studio = {
    state,
    clock,
    api,
    saveDraft,
    validateDraft,
    exportDraft,
    publishDraft,
    loadDraft,
    refreshDrafts,
    refreshAssets,
    refreshHistory,
    selectScene,
    renderAll,
    renderTimeline,
    renderPreview,
    currentScene,
    currentTimeline: () => state.timeline,
    startRehearsal,
    controlRehearsal,
    stopRehearsal,
    runRehearsalAi,
    transportPlay,
    transportPause,
    transportStop,
    toggleMode: toggleStudioMode,
    setWorkspace,
    renderComposer,
    validateComposerGraph,
    compileComposerGraph,
    fitComposerView,
    selectComposerNode,
    currentGraph,
  };
  if (new URLSearchParams(location.search).get('rehearse') === '1') {
    if (ui.modeRehearse) ui.modeRehearse.click();
  }
}

void boot().catch((error) => {
  say(`Cartridge Studio failed to start: ${error?.message ?? error}`, true);
});
