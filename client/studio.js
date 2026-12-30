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
  NODE_CARD_WIDTH,
  NODE_COMPOSER_NODE_TYPES,
  NODE_COMPOSER_PORT_META,
  NODE_COMPOSER_REGISTRY,
  NODE_COMPOSER_VISUAL_TEMPLATES,
  addNode as addGraphNode,
  autoLayoutGraph,
  cloneGraph,
  connectPorts as connectGraphPorts,
  deleteNode as deleteGraphNode,
  describeGraphFinding,
  disconnectEdge as disconnectGraphEdge,
  disconnectNodeEdges as disconnectGraphNodeEdges,
  estimateNodeSize,
  findEdgeFromPort,
  findEdgeIntoPort,
  graphNodeLabel,
  moveNode as moveGraphNode,
  portCompatibility,
  resolvePortConnection,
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
  audioMute: byId('studio-audio-mute'),
  playbackStatus: byId('studio-playback-status'),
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
  // workspace + node composer + help/tour
  tourStart: byId('studio-tour-start'),
  helpToggle: byId('studio-help-toggle'),
  helpDrawer: byId('studio-help-drawer'),
  helpClose: byId('studio-help-close'),
  firstRunBanner: byId('studio-first-run-banner'),
  firstRunTour: byId('studio-first-run-tour'),
  firstRunHelp: byId('studio-first-run-help'),
  firstRunDismiss: byId('studio-first-run-dismiss'),
  tourPopover: byId('studio-tour-popover'),
  tourStep: byId('studio-tour-step'),
  tourTitle: byId('studio-tour-title'),
  tourBody: byId('studio-tour-body'),
  tourPrev: byId('studio-tour-prev'),
  tourNext: byId('studio-tour-next'),
  tourClose: byId('studio-tour-close'),
  manifestTitle: byId('studio-manifest-title'),
  manifestId: byId('studio-manifest-id'),
  workspaceCartridge: byId('studio-workspace-cartridge'),
  workspaceComposer: byId('studio-workspace-composer'),
  cartridgeWorkspace: byId('studio-cartridge-workspace'),
  graphOwnership: byId('studio-graph-ownership'),
  openComposer: byId('studio-open-composer'),
  composerPanel: byId('studio-composer-panel'),
  composerCompileStatus: byId('composer-compile-status'),
  composerCreateGraph: byId('composer-create-graph'),
  composerCreateGraphCta: byId('composer-create-graph-cta'),
  composerEmptyState: byId('composer-empty-state'),
  composerValidate: byId('composer-validate'),
  composerCompile: byId('composer-compile'),
  composerTidy: byId('composer-tidy'),
  composerTidyGrid: byId('composer-tidy-grid'),
  composerFit: byId('composer-fit'),
  composerFocusSelected: byId('composer-focus-selected'),
  composerZoomOut: byId('composer-zoom-out'),
  composerZoomReset: byId('composer-zoom-reset'),
  composerZoomIn: byId('composer-zoom-in'),
  composerZoomLabel: byId('composer-zoom-label'),
  composerMinimapToggle: byId('composer-minimap-toggle'),
  composerFullscreen: byId('composer-fullscreen'),
  composerCenter: byId('composer-center'),
  composerFsControls: byId('composer-fs-controls'),
  composerFsTidyGrid: byId('composer-fs-tidy-grid'),
  composerFsFit: byId('composer-fs-fit'),
  composerFsCenter: byId('composer-fs-center'),
  composerFsZoomOut: byId('composer-fs-zoom-out'),
  composerFsZoomReset: byId('composer-fs-zoom-reset'),
  composerFsZoomIn: byId('composer-fs-zoom-in'),
  composerFsZoomLabel: byId('composer-fs-zoom-label'),
  composerFsExit: byId('composer-fs-exit'),
  composerMinimap: byId('composer-minimap'),
  composerMinimapSvg: byId('composer-minimap-svg'),
  composerNotice: byId('composer-notice'),
  composerPalette: byId('composer-palette'),
  composerNodeCount: byId('composer-node-count'),
  composerNodeFilter: byId('composer-node-filter'),
  composerNodeList: byId('composer-node-list'),
  composerEdgeCount: byId('composer-edge-count'),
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
  composerCanvasHud: byId('composer-canvas-hud'),
  composerCanvasHudText: byId('composer-canvas-hud-text'),
  composerDisconnectSelectedEdge: byId('composer-disconnect-selected-edge'),
  composerCancelWire: byId('composer-cancel-wire'),
  composerInspectorTitle: byId('composer-inspector-title'),
  composerInspectorType: byId('composer-inspector-type'),
  composerInspectorHelp: byId('composer-inspector-help'),
  composerInspector: byId('composer-inspector'),
  composerDeleteNode: byId('composer-delete-node'),
  composerDisconnectNode: byId('composer-disconnect-node'),
  composerValidationPanel: byId('composer-validation-panel'),
  composerFindingsBadge: byId('composer-findings-badge'),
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
  playbackLastElapsedMs: 0,
  playbackHoldSceneId: null,
  playbackTransitionTimer: null,
  mode: 'author',
  playbackOwner: 'none', // 'none' | 'transport' | 'rehearsal'
  playbackAudio: {
    muted: false,
    epoch: 0,
    bedAudio: null,
    bedAssetId: null,
    bedFile: null,
    bedPersistent: false,
    narrationAudio: null,
    activeSfx: [],
    activeElements: new Set(),
    playedCueIds: new Set(),
    rehearsalPlayedSeq: 0,
    rehearsalSceneId: null,
    firedHistory: [],
    lastError: null,
  },
  rehearsal: {
    sessionId: null,
    draftId: null,
    draftSessionId: 0,
    generation: 0,
    starting: false,
    controlSeq: 0,
    appliedControlSeq: 0,
    pollSeq: 0,
    appliedSeq: 0,
    snapshot: null,
    pollTimer: null,
    isolated: true,
  },
  saving: false,
  compiling: false,
  compileQueued: false,
  importingAssets: 0,
  pendingMutations: 0,
  editGeneration: 0,
  draftSessionId: 0,
  loadSequence: 0,
  lastSavedAt: 0,
  workspace: 'cartridge',
  selectedNodeId: null,
  selectedEdgeId: null,
  composer: {
    panX: 24,
    panY: 24,
    zoom: 1,
    pendingOutput: null,
    pendingPort: null,
    rubberBand: null,
    nodeFilter: '',
    compileBusy: null,
    compiledGraphKey: null,
    hudToast: null,
    hudToastError: false,
    hudTimer: null,
    findings: [],
    preflightFindings: [],
    compiled: null,
    previewSceneId: null,
    dragging: null,
    panning: null,
    fullscreen: false,
    minimapVisible: true,
    minimapBounds: null,
    spacePressed: false,
  },
  tour: {
    active: false,
    step: 0,
    highlightedEl: null,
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
  try {
    const response = await fetch(path, init);
    let body;
    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) body = await response.json().catch(() => null);
    else body = await response.text().catch(() => '');
    return { ok: response.ok, status: response.status, body };
  } catch (error) {
    return { ok: false, status: 0, networkError: true, body: { error: `Request failed: ${error?.message ?? error}` } };
  }
}

// --- Single FIFO per-draft mutation queue (Mission 030.2) ------------------
//
// All server-mutating draft operations (save, compile, asset import/delete,
// undo, redo, restore, validate, export, publish) serialize through one FIFO
// chain per draftId. Internal *Core helpers NEVER re-enter enqueueDraftMutation,
// making circular waits and nested self-deadlocks structurally impossible.

const draftMutationQueues = new Map();

function hasPendingMutations(draftId = state.draftId) {
  if (!draftId) return false;
  return (draftMutationQueues.get(draftId)?.depth ?? 0) > 0;
}

function enqueueDraftMutation(targetDraftId, kind, task) {
  if (!targetDraftId) return Promise.resolve(false);
  const entry = draftMutationQueues.get(targetDraftId) ?? { tail: Promise.resolve(), depth: 0 };
  entry.depth += 1;
  state.pendingMutations += 1;
  draftMutationQueues.set(targetDraftId, entry);

  const run = entry.tail.then(
    () => task(),
    () => task(),
  );
  const settled = run.finally(() => {
    entry.depth = Math.max(0, entry.depth - 1);
    state.pendingMutations = Math.max(0, state.pendingMutations - 1);
    if (entry.depth === 0 && draftMutationQueues.get(targetDraftId) === entry) {
      draftMutationQueues.delete(targetDraftId);
    }
  });
  // Always keep the queue tail fulfilled so a failed operation never blocks later ones.
  entry.tail = settled.then(() => undefined, () => undefined);
  return settled;
}

function markDirty(dirty = true, options = {}) {
  if (dirty && options.bumpGeneration !== false) state.editGeneration += 1;
  state.dirty = dirty;
  if (ui.dirty) {
    ui.dirty.dataset.dirty = String(dirty);
    ui.dirty.textContent = dirty ? 'Unsaved changes' : 'Saved';
  }
}

function scheduleAutosave(delayMs = 1200) {
  if (state.autosaveTimer) clearTimeout(state.autosaveTimer);
  state.autosaveTimer = setTimeout(() => {
    state.autosaveTimer = null;
    if (!state.dirty || !state.draftId) return;
    if (hasPendingMutations(state.draftId) || state.saving || state.compiling || state.importingAssets > 0) {
      scheduleAutosave(400);
      return;
    }
    void saveDraft({ autosave: true, quiet: true });
  }, delayMs);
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

function triggerPreviewTransition(transition) {
  if (!ui.previewStage) return;
  const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const style = transition?.style ?? 'crossfade';
  const durationMs = clamp(Number(transition?.durationMs) || 420, 0, 2000);
  if (state.playbackTransitionTimer) {
    clearTimeout(state.playbackTransitionTimer);
    state.playbackTransitionTimer = null;
  }
  ui.previewStage.classList.remove('is-transitioning');
  if (reduced || style === 'none' || durationMs <= 0) {
    delete ui.previewStage.dataset.transition;
    return;
  }
  ui.previewStage.dataset.transition = style;
  ui.previewStage.style.setProperty('--studio-transition-ms', `${durationMs}ms`);
  // Force style flush so successive scene switches re-trigger the CSS animation.
  void ui.previewStage.offsetWidth;
  ui.previewStage.classList.add('is-transitioning');
  state.playbackTransitionTimer = setTimeout(() => {
    ui.previewStage?.classList.remove('is-transitioning');
    state.playbackTransitionTimer = null;
  }, durationMs + 40);
}

function selectScene(sceneId, options = {}) {
  if (!sceneId) return;
  if (!options.fromRehearsal && state.playbackOwner === 'rehearsal' && state.rehearsal.sessionId) {
    void controlRehearsal('goto', { sceneId });
    return;
  }
  const changed = sceneId !== state.selectedSceneId;
  state.selectedSceneId = sceneId;
  state.selectedClipId = null;
  if (options.syncClock !== false && state.playbackOwner !== 'rehearsal') {
    const span = (state.timeline?.scenes ?? []).find((entry) => entry.sceneId === sceneId);
    if (span) {
      clock.seek(span.startMs);
      state.playbackLastElapsedMs = span.startMs;
      state.playbackHoldSceneId = null;
      resetFiredCuesFrom(span.startMs);
    }
  }
  renderSceneList();
  renderPreview();
  if (changed && options.transition !== false) {
    const settings = state.manifest?.studio?.scenes?.[sceneId] ?? {};
    triggerPreviewTransition(settings.transition ?? { style: 'crossfade', durationMs: 420 });
  }
  renderInspector();
  hydrateWaveforms();
  if (!options.fromRehearsal) updatePlayhead(clock.position());
  if (state.playbackOwner === 'transport' && clock.isPlaying() && options.syncAudio !== false) {
    syncStudioSceneAudio(sceneId);
    const pos = clock.position();
    triggerDueAudioCues(pos - 1, pos);
  }
  updatePlaybackStatus();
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
  const reducedMotion = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const isSketchOnly = Boolean(
    visualDoc && Array.isArray(visualDoc.components) && visualDoc.components.length > 0 &&
    visualDoc.components.every((component) => component?.kind === 'sketch'),
  );
  if (ui.previewStage) {
    ui.previewStage.dataset.hasVisual = !hasWorld && visualDoc && !isSketchOnly ? 'true' : 'false';
  }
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
            state.livingInstance = mountLivingLabBlock(doc, block, { reducedMotion });
          } else if (typeof mountLivingSceneBlock === 'function') {
            state.livingInstance = mountLivingSceneBlock(doc, block, { reducedMotion });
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
          const renderOptions = {
            reducedMotion,
            ...(!isSketchOnly && typeof scene.title === 'string' && scene.title.trim() ? { omitDuplicateTitle: scene.title } : {}),
          };
          mountVisual(ui.previewVisual, visualDoc, renderOptions);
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


// --- Node Composer workspace (Mission 029 & 030) ----------------------------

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

function selectedGraphEdge() {
  const graph = currentGraph();
  if (!graph || !state.selectedEdgeId) return null;
  return (graph.edges ?? []).find((edge) => edge?.id === state.selectedEdgeId) ?? null;
}

function clearPendingWire() {
  state.composer.pendingPort = null;
  state.composer.pendingOutput = null;
  state.composer.rubberBand = null;
}

function showComposerHudToast(message, error = false, durationMs = 3800) {
  if (state.composer.hudTimer) {
    clearTimeout(state.composer.hudTimer);
    state.composer.hudTimer = null;
  }
  state.composer.hudToast = message;
  state.composer.hudToastError = Boolean(error);
  renderComposerCanvasHud();
  if (durationMs > 0) {
    state.composer.hudTimer = setTimeout(() => {
      state.composer.hudTimer = null;
      state.composer.hudToast = null;
      state.composer.hudToastError = false;
      renderComposerCanvasHud();
    }, durationMs);
  }
}

function renderComposerCanvasHud() {
  if (!ui.composerCanvasHud || !ui.composerCanvasHudText) return;
  const pending = state.composer.pendingPort;
  const selectedEdge = selectedGraphEdge();
  if (state.composer.hudToast && state.composer.hudToastError) {
    ui.composerCanvasHud.hidden = false;
    ui.composerCanvasHud.dataset.error = 'true';
    ui.composerCanvasHudText.textContent = state.composer.hudToast;
    if (ui.composerDisconnectSelectedEdge) ui.composerDisconnectSelectedEdge.hidden = true;
    if (ui.composerCancelWire) ui.composerCancelWire.hidden = !pending;
    return;
  }
  if (pending) {
    const portMeta = NODE_COMPOSER_PORT_META[pending.type] ?? { shortLabel: pending.type };
    const wantDir = pending.direction === 'output' ? 'input' : 'output';
    ui.composerCanvasHud.hidden = false;
    ui.composerCanvasHud.dataset.error = 'false';
    ui.composerCanvasHudText.textContent = `Wiring ${pending.nodeId}.${pending.portId} (${portMeta.shortLabel}) → click a highlighted ${portMeta.shortLabel} ${wantDir} port`;
    if (ui.composerDisconnectSelectedEdge) ui.composerDisconnectSelectedEdge.hidden = true;
    if (ui.composerCancelWire) ui.composerCancelWire.hidden = false;
    return;
  }
  if (selectedEdge) {
    ui.composerCanvasHud.hidden = false;
    ui.composerCanvasHud.dataset.error = 'false';
    ui.composerCanvasHudText.textContent = `Selected wire: ${selectedEdge.from.nodeId}.${selectedEdge.from.portId} → ${selectedEdge.to.nodeId}.${selectedEdge.to.portId} (press Delete to disconnect)`;
    if (ui.composerDisconnectSelectedEdge) ui.composerDisconnectSelectedEdge.hidden = false;
    if (ui.composerCancelWire) ui.composerCancelWire.hidden = true;
    return;
  }
  if (state.composer.hudToast) {
    ui.composerCanvasHud.hidden = false;
    ui.composerCanvasHud.dataset.error = String(Boolean(state.composer.hudToastError));
    ui.composerCanvasHudText.textContent = state.composer.hudToast;
    if (ui.composerDisconnectSelectedEdge) ui.composerDisconnectSelectedEdge.hidden = true;
    if (ui.composerCancelWire) ui.composerCancelWire.hidden = true;
    return;
  }
  ui.composerCanvasHud.hidden = true;
  if (ui.composerDisconnectSelectedEdge) ui.composerDisconnectSelectedEdge.hidden = true;
  if (ui.composerCancelWire) ui.composerCancelWire.hidden = true;
}

function allComposerFindings() {
  return [
    ...(state.composer.findings ?? []).map((entry) => ({ ...entry, source: 'graph' })),
    ...(state.composer.preflightFindings ?? []).map((entry) => ({ ...entry, source: 'preflight' })),
  ];
}

function invalidNodeFindingCounts() {
  const counts = new Map();
  for (const entry of allComposerFindings()) {
    if (entry.nodeId) counts.set(entry.nodeId, (counts.get(entry.nodeId) ?? 0) + 1);
  }
  return counts;
}

function updateComposerCompileStatus() {
  if (!ui.composerCompileStatus) return;
  const graph = currentGraph();
  if (!graph) {
    ui.composerCompileStatus.dataset.state = 'idle';
    ui.composerCompileStatus.textContent = 'No graph yet';
    return;
  }
  if (state.composer.compileBusy) {
    ui.composerCompileStatus.dataset.state = 'busy';
    ui.composerCompileStatus.textContent = state.composer.compileBusy;
    return;
  }
  const findings = allComposerFindings();
  if (state.composer.validated && findings.length > 0) {
    ui.composerCompileStatus.dataset.state = 'invalid';
    ui.composerCompileStatus.textContent = `${findings.length} issue${findings.length === 1 ? '' : 's'} to fix`;
    return;
  }
  const graphKey = JSON.stringify(graph);
  if (!state.dirty && state.composer.compiledGraphKey === graphKey) {
    ui.composerCompileStatus.dataset.state = 'compiled';
    ui.composerCompileStatus.textContent = `Compiled & saved · r${state.revision}`;
    return;
  }
  if (state.composer.validated && findings.length === 0) {
    ui.composerCompileStatus.dataset.state = 'valid';
    ui.composerCompileStatus.textContent = 'Valid · click Compile & save';
    return;
  }
  ui.composerCompileStatus.dataset.state = 'dirty';
  ui.composerCompileStatus.textContent = 'Uncompiled graph edits';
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
  applyOwnershipLock();
}

function applyOwnershipLock() {
  const locked = Boolean(currentGraph());
  if (ui.graphOwnership) ui.graphOwnership.hidden = !locked || state.workspace === 'composer';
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
  if (ui.tabScene) ui.tabScene.classList.toggle('studio-graph-locked', locked);
  if (ui.cartridgeWorkspace) ui.cartridgeWorkspace.classList.remove('studio-graph-locked');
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

function openStudioTabInCartridge(tabName) {
  setWorkspace('cartridge');
  const button = ui.tabs.find((entry) => entry.dataset.studioTab === tabName);
  if (button) button.click();
}

function composerNodeBox(node) {
  return estimateNodeSize(node?.type ?? 'scene');
}

function composerPortAnchor(node, direction, portId) {
  const definition = NODE_COMPOSER_REGISTRY[node.type];
  const list = direction === 'input' ? definition?.inputs ?? [] : definition?.outputs ?? [];
  const index = Math.max(0, list.findIndex((port) => port.id === portId));
  const box = composerNodeBox(node);
  // Prefer exact rendered DOM position of the port button when mounted
  const nodeEl = ui.composerNodes?.querySelector?.(`.composer-node[data-node-id="${CSS.escape(node.id)}"]`);
  const portEl = nodeEl?.querySelector?.(`.composer-port[data-direction="${direction}"][data-port-id="${CSS.escape(portId)}"]`);
  if (nodeEl && portEl && portEl.offsetHeight > 0) {
    const portTop = portEl.offsetTop + (portEl.offsetParent && portEl.offsetParent !== nodeEl ? portEl.offsetParent.offsetTop : 0);
    const width = nodeEl.offsetWidth || box.width;
    return {
      x: direction === 'output' ? node.position.x + width : node.position.x,
      y: node.position.y + portTop + portEl.offsetHeight / 2,
    };
  }
  return {
    x: direction === 'output' ? node.position.x + box.width : node.position.x,
    y: node.position.y + 66 + index * 27 + 12,
  };
}

function composerGraphBounds(graph) {
  const nodes = graph?.nodes ?? [];
  if (nodes.length === 0) return { minX: 0, minY: 0, maxX: 800, maxY: 500, width: 800, height: 500 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of nodes) {
    const box = composerNodeBox(node);
    minX = Math.min(minX, node.position.x);
    minY = Math.min(minY, node.position.y);
    maxX = Math.max(maxX, node.position.x + box.width);
    maxY = Math.max(maxY, node.position.y + box.height);
  }
  const pad = 80;
  minX -= pad;
  minY -= pad;
  maxX += pad;
  maxY += pad;
  return { minX, minY, maxX, maxY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

function renderComposerMinimap() {
  if (!ui.composerMinimap || !ui.composerMinimapSvg || !ui.composerCanvas) return;
  const graph = currentGraph();
  const visible = Boolean(graph && (graph.nodes ?? []).length > 0 && state.composer.minimapVisible);
  ui.composerMinimap.hidden = !visible;
  if (ui.composerMinimapToggle) ui.composerMinimapToggle.setAttribute('aria-pressed', String(state.composer.minimapVisible));
  if (!visible) return;

  const mapW = 180;
  const mapH = 112;
  const bounds = composerGraphBounds(graph);
  const scale = Math.min((mapW - 12) / bounds.width, (mapH - 12) / bounds.height);
  const offsetX = (mapW - bounds.width * scale) / 2;
  const offsetY = (mapH - bounds.height * scale) / 2;
  state.composer.minimapBounds = { bounds, scale, offsetX, offsetY, mapW, mapH };

  const svgNs = 'http://www.w3.org/2000/svg';
  ui.composerMinimapSvg.replaceChildren();
  const colors = {
    start: '#f2a93b',
    scene: '#e07b1a',
    visual: '#7fd6e8',
    world: '#b9a0f5',
    audio: '#60c896',
    end: '#d6c5a7',
  };
  for (const node of graph.nodes) {
    const box = composerNodeBox(node);
    const rect = document.createElementNS(svgNs, 'rect');
    rect.setAttribute('x', String(offsetX + (node.position.x - bounds.minX) * scale));
    rect.setAttribute('y', String(offsetY + (node.position.y - bounds.minY) * scale));
    rect.setAttribute('width', String(Math.max(3.5, box.width * scale)));
    rect.setAttribute('height', String(Math.max(2.5, box.height * scale)));
    rect.setAttribute('rx', '1.5');
    rect.setAttribute('fill', colors[node.type] ?? '#f2a93b');
    rect.setAttribute('opacity', node.id === state.selectedNodeId ? '1' : '0.82');
    ui.composerMinimapSvg.appendChild(rect);
  }
  const canvasW = ui.composerCanvas.clientWidth || 720;
  const canvasH = ui.composerCanvas.clientHeight || 540;
  const viewWorldX = -state.composer.panX / state.composer.zoom;
  const viewWorldY = -state.composer.panY / state.composer.zoom;
  const viewWorldW = canvasW / state.composer.zoom;
  const viewWorldH = canvasH / state.composer.zoom;
  const vx = offsetX + (viewWorldX - bounds.minX) * scale;
  const vy = offsetY + (viewWorldY - bounds.minY) * scale;
  const vw = Math.max(8, viewWorldW * scale);
  const vh = Math.max(6, viewWorldH * scale);
  const vp = document.createElementNS(svgNs, 'rect');
  vp.setAttribute('class', 'composer-minimap-viewport');
  vp.setAttribute('x', String(clamp(vx, 1, mapW - 9)));
  vp.setAttribute('y', String(clamp(vy, 1, mapH - 7)));
  vp.setAttribute('width', String(Math.min(mapW - 2, vw)));
  vp.setAttribute('height', String(Math.min(mapH - 2, vh)));
  vp.setAttribute('rx', '2');
  ui.composerMinimapSvg.appendChild(vp);
}

function jumpComposerFromMinimap(clientX, clientY) {
  if (!ui.composerMinimapSvg || !ui.composerCanvas || !state.composer.minimapBounds) return;
  const { bounds, scale, offsetX, offsetY, mapW, mapH } = state.composer.minimapBounds;
  const rect = ui.composerMinimapSvg.getBoundingClientRect();
  if (!(rect.width > 0 && rect.height > 0 && scale > 0)) return;
  const mx = ((clientX - rect.left) / rect.width) * mapW;
  const my = ((clientY - rect.top) / rect.height) * mapH;
  const worldX = bounds.minX + (mx - offsetX) / scale;
  const worldY = bounds.minY + (my - offsetY) / scale;
  const canvasW = ui.composerCanvas.clientWidth || 720;
  const canvasH = ui.composerCanvas.clientHeight || 540;
  state.composer.panX = Math.round(canvasW / 2 - worldX * state.composer.zoom);
  state.composer.panY = Math.round(canvasH / 2 - worldY * state.composer.zoom);
  applyComposerViewport();
}

function applyComposerViewport() {
  const { panX, panY, zoom } = state.composer;
  if (ui.composerViewport) ui.composerViewport.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
  const label = `${Math.round(zoom * 100)}%`;
  if (ui.composerZoomLabel) ui.composerZoomLabel.textContent = label;
  if (ui.composerFsZoomLabel) ui.composerFsZoomLabel.textContent = label;
  renderComposerMinimap();
}

function zoomComposerBy(factor, clientX = null, clientY = null) {
  if (!ui.composerCanvas) return;
  const oldZoom = state.composer.zoom;
  const newZoom = clamp(oldZoom * factor, 0.08, 2.5);
  if (Math.abs(newZoom - oldZoom) < 0.0001) return;
  const rect = ui.composerCanvas.getBoundingClientRect();
  const anchorX = clientX !== null ? clientX - rect.left : rect.width / 2;
  const anchorY = clientY !== null ? clientY - rect.top : rect.height / 2;
  const worldX = (anchorX - state.composer.panX) / oldZoom;
  const worldY = (anchorY - state.composer.panY) / oldZoom;
  state.composer.zoom = newZoom;
  state.composer.panX = Math.round(anchorX - worldX * newZoom);
  state.composer.panY = Math.round(anchorY - worldY * newZoom);
  applyComposerViewport();
}

function resetComposerZoom() {
  if (!ui.composerCanvas) return;
  const oldZoom = state.composer.zoom;
  const rect = ui.composerCanvas.getBoundingClientRect();
  const cx = (rect.width || 720) / 2;
  const cy = (rect.height || 540) / 2;
  const worldX = (cx - state.composer.panX) / oldZoom;
  const worldY = (cy - state.composer.panY) / oldZoom;
  state.composer.zoom = 1;
  state.composer.panX = Math.round(cx - worldX);
  state.composer.panY = Math.round(cy - worldY);
  if (state.selectedNodeId) focusComposerNode(state.selectedNodeId, { force: true, exactZoom: 1 });
  else applyComposerViewport();
}

function toggleComposerFullscreen(force = null) {
  const next = force === null ? !state.composer.fullscreen : Boolean(force);
  state.composer.fullscreen = next;
  document.body.dataset.composerFullscreen = String(next);
  if (ui.composerCenter) ui.composerCenter.dataset.fullscreen = String(next);
  if (ui.composerFsControls) ui.composerFsControls.hidden = !next;
  if (ui.composerFullscreen) {
    ui.composerFullscreen.setAttribute('aria-pressed', String(next));
    ui.composerFullscreen.textContent = next ? 'Exit fullscreen' : 'Fullscreen';
  }
  if (next) ui.composerCanvas?.focus?.();
  applyComposerViewport();
}

function tidyComposerGrid() {
  const graph = currentGraph();
  if (!graph) return;
  clearPendingWire();
  commitGraph(autoLayoutGraph(graph, { mode: 'grid' }));
  fitComposerView();
  say('Arranged graph in a multi-row grid (editor positions only; scene order is unchanged).');
  showComposerHudToast('Arranged nodes in compact multi-row grid and fit to view.');
}

function focusComposerNode(nodeId, options = {}) {
  const graph = currentGraph();
  if (!graph || !ui.composerCanvas) return;
  const node = (graph.nodes ?? []).find((entry) => entry.id === nodeId);
  if (!node) return;
  const box = composerNodeBox(node);
  const canvasWidth = ui.composerCanvas.clientWidth || 720;
  const canvasHeight = ui.composerCanvas.clientHeight || 540;
  const cx = node.position.x + box.width / 2;
  const cy = node.position.y + box.height / 2;
  const screenX = cx * state.composer.zoom + state.composer.panX;
  const screenY = cy * state.composer.zoom + state.composer.panY;
  const isOutOfView = screenX < 60 || screenX > canvasWidth - 60 || screenY < 60 || screenY > canvasHeight - 60;
  const isTooTiny = state.composer.zoom < 0.55;
  if (!options.force && !isOutOfView && !isTooTiny) return;
  const targetZoom = typeof options.exactZoom === 'number'
    ? clamp(options.exactZoom, 0.08, 2.5)
    : options.force
      ? clamp(Math.max(state.composer.zoom, 0.9), 0.75, 1.25)
      : clamp(Math.max(state.composer.zoom, 0.85), 0.75, 1.2);
  state.composer.zoom = targetZoom;
  state.composer.panX = Math.round(canvasWidth / 2 - cx * targetZoom);
  state.composer.panY = Math.round(canvasHeight / 2 - cy * targetZoom);
  applyComposerViewport();
}

function selectComposerNode(nodeId, options = {}) {
  state.selectedNodeId = nodeId;
  state.selectedEdgeId = null;
  clearPendingWire();
  renderComposer();
  if (options.focus) focusComposerNode(nodeId, { force: options.forceFocus === true });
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
    showComposerHudToast(`${label} is not valid JSON.`, true);
    return { ok: false };
  }
}

function renderComposerPalette() {
  if (!ui.composerPalette) return;
  ui.composerPalette.replaceChildren();
  for (const type of NODE_COMPOSER_NODE_TYPES) {
    const definition = NODE_COMPOSER_REGISTRY[type];
    const button = el('button', null);
    button.type = 'button';
    button.dataset.addNodeType = type;
    button.title = definition.description ?? `Add ${definition.label} node`;
    button.setAttribute('aria-label', `Add ${definition.label} node`);
    const dot = el('span', 'composer-dot');
    dot.dataset.type = type;
    dot.setAttribute('aria-hidden', 'true');
    button.appendChild(dot);
    button.appendChild(document.createTextNode(definition.label));
    button.addEventListener('click', () => {
      const graph = currentGraph();
      if (!graph) return;
      const result = addGraphNode(graph, type, { manifest: state.manifest, selectedNodeId: state.selectedNodeId });
      if (!result.nodeId) return;
      state.selectedNodeId = result.nodeId;
      state.selectedEdgeId = null;
      clearPendingWire();
      commitGraph(result.graph);
      if ((result.graph.nodes ?? []).length <= 14) fitComposerView();
      else focusComposerNode(result.nodeId);
      const hint = type === 'scene'
        ? 'Wire its Flow input/output into the Start → End chain.'
        : type === 'audio'
          ? 'Choose a local audio asset, then wire its Audio output to a Scene.'
          : type === 'visual' || type === 'world'
            ? `Wire its ${definition.label} output to a Scene’s matching colored input.`
            : '';
      say(`Added ${definition.label} node ${result.nodeId}. ${hint}`.trim());
      showComposerHudToast(`Added ${definition.label} (${result.nodeId}). ${hint}`.trim(), false, 4500);
    });
    ui.composerPalette.appendChild(button);
  }
}

function renderComposerNodeList() {
  if (!ui.composerNodeList) return;
  const graph = currentGraph();
  ui.composerNodeList.replaceChildren();
  const nodes = graph?.nodes ?? [];
  if (ui.composerNodeCount) ui.composerNodeCount.textContent = String(nodes.length);
  if (!graph) return;
  const invalidCounts = invalidNodeFindingCounts();
  const query = (state.composer.nodeFilter ?? '').trim().toLowerCase();
  const filtered = query
    ? nodes.filter((node) => {
      const def = NODE_COMPOSER_REGISTRY[node.type]?.label ?? node.type;
      const hay = `${def} ${graphNodeLabel(node)} ${node.id} ${node.properties?.title ?? ''}`.toLowerCase();
      return hay.includes(query);
    })
    : nodes;
  if (filtered.length === 0) {
    ui.composerNodeList.appendChild(el('li', 'studio-empty', 'No matching nodes.'));
    return;
  }
  for (const node of filtered) {
    const definition = NODE_COMPOSER_REGISTRY[node.type] ?? { label: node.type };
    const li = el('li');
    const button = el('button', 'composer-node-select');
    button.type = 'button';
    button.dataset.selectNodeId = node.id;
    button.setAttribute('aria-current', String(node.id === state.selectedNodeId));
    if (invalidCounts.has(node.id)) button.dataset.invalid = 'true';
    const dot = el('span', 'composer-dot');
    dot.dataset.type = node.type;
    dot.setAttribute('aria-hidden', 'true');
    button.appendChild(dot);
    button.appendChild(document.createTextNode(`${definition.label} · ${graphNodeLabel(node)} (${node.id})`));
    button.addEventListener('click', () => selectComposerNode(node.id, { focus: true }));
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
  const outputNodes = (graph.nodes ?? []).filter((node) => (NODE_COMPOSER_REGISTRY[node.type]?.outputs?.length ?? 0) > 0);
  const inputNodes = (graph.nodes ?? []).filter((node) => (NODE_COMPOSER_REGISTRY[node.type]?.inputs?.length ?? 0) > 0);
  for (const node of outputNodes) {
    const label = `${NODE_COMPOSER_REGISTRY[node.type]?.label ?? node.type} · ${graphNodeLabel(node)} (${node.id})`;
    const fromOption = el('option', null, label);
    fromOption.value = node.id;
    ui.composerConnectFromNode.appendChild(fromOption);
  }
  for (const node of inputNodes) {
    const label = `${NODE_COMPOSER_REGISTRY[node.type]?.label ?? node.type} · ${graphNodeLabel(node)} (${node.id})`;
    const toOption = el('option', null, label);
    toOption.value = node.id;
    ui.composerConnectToNode.appendChild(toOption);
  }
  const restore = (select, value) => {
    if (!select) return;
    if (value && Array.from(select.options).some((option) => option.value === value)) select.value = value;
  };
  restore(ui.composerConnectFromNode, prev.fromNode);
  if (!ui.composerConnectFromNode.value && outputNodes[0]) ui.composerConnectFromNode.value = outputNodes[0].id;
  restore(ui.composerConnectToNode, prev.toNode);
  if (!ui.composerConnectToNode.value && inputNodes[0]) ui.composerConnectToNode.value = inputNodes[0].id;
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
  const edges = graph?.edges ?? [];
  if (ui.composerEdgeCount) ui.composerEdgeCount.textContent = String(edges.length);
  ui.composerEdgeList.replaceChildren();
  if (!graph) return;
  if (edges.length === 0) {
    ui.composerEdgeList.appendChild(el('li', 'studio-empty', 'No connections yet.'));
    return;
  }
  for (const edge of edges) {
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
      clearPendingWire();
      if (state.selectedEdgeId === edge.id) state.selectedEdgeId = null;
      commitGraph(disconnectGraphEdge(current, edge.id));
      say('Disconnected edge.');
      showComposerHudToast(`Disconnected ${edge.from.nodeId}.${edge.from.portId} → ${edge.to.nodeId}.${edge.to.portId}.`);
    });
    li.appendChild(remove);
    ui.composerEdgeList.appendChild(li);
  }
}

function handleComposerPortClick(nodeId, portId, direction, portType) {
  const graph = currentGraph();
  if (!graph) return;
  const clicked = { nodeId, portId, direction, type: portType };
  const pending = state.composer.pendingPort;
  if (!pending) {
    state.selectedEdgeId = null;
    state.composer.pendingPort = clicked;
    state.composer.pendingOutput = direction === 'output' ? clicked : null;
    renderComposer({ preserveInspector: true });
    const want = direction === 'output' ? 'input' : 'output';
    say(`Selected ${direction} ${nodeId}.${portId} (${portType}). Choose a matching ${want} port.`);
    return;
  }
  // Clicking the same port again cancels wiring
  if (pending.nodeId === nodeId && pending.portId === portId && pending.direction === direction) {
    clearPendingWire();
    renderComposer({ preserveInspector: true });
    say('Cancelled port selection.');
    return;
  }
  // Clicking another port of the same direction switches the starting port
  if (pending.direction === direction) {
    state.composer.pendingPort = clicked;
    state.composer.pendingOutput = direction === 'output' ? clicked : null;
    renderComposer({ preserveInspector: true });
    const want = direction === 'output' ? 'input' : 'output';
    say(`Selected ${direction} ${nodeId}.${portId} (${portType}). Choose a matching ${want} port.`);
    return;
  }
  const result = resolvePortConnection(graph, pending, clicked);
  if (!result.ok) {
    const err = result.error ?? 'Connection refused.';
    say(err, true);
    showComposerHudToast(err, true, 4800);
    return;
  }
  clearPendingWire();
  state.selectedEdgeId = result.edge?.id ?? null;
  commitGraph(result.graph);
  const edge = result.edge;
  const msg = edge
    ? `Connected ${edge.from.nodeId}.${edge.from.portId} → ${edge.to.nodeId}.${edge.to.portId}.`
    : 'Connected matching typed ports.';
  say(msg);
  showComposerHudToast(msg, false, 3200);
}

function edgeCurvePath(start, end) {
  const dx = end.x - start.x;
  const bend = dx >= 20 ? Math.max(54, Math.min(220, Math.abs(dx) * 0.45)) : Math.max(90, Math.min(200, Math.abs(dx) * 0.5 + 70));
  return `M ${start.x} ${start.y} C ${start.x + bend} ${start.y}, ${end.x - bend} ${end.y}, ${end.x} ${end.y}`;
}

function renderComposerEdgesSvg() {
  if (!ui.composerEdges) return;
  const graph = currentGraph();
  ui.composerEdges.replaceChildren();
  if (!graph) return;
  const nodeById = new Map((graph.nodes ?? []).map((node) => [node.id, node]));
  let maxX = 1400;
  let maxY = 900;
  for (const node of graph.nodes ?? []) {
    maxX = Math.max(maxX, node.position.x + NODE_CARD_WIDTH + 220);
    maxY = Math.max(maxY, node.position.y + 320);
  }
  const edges = graph.edges ?? [];
  const shouldDimUnrelated = edges.length > 5 && Boolean(state.selectedNodeId) && !state.selectedEdgeId;
  for (const edge of edges) {
    const source = nodeById.get(edge.from.nodeId);
    const target = nodeById.get(edge.to.nodeId);
    if (!source || !target) continue;
    const start = composerPortAnchor(source, 'output', edge.from.portId);
    const end = composerPortAnchor(target, 'input', edge.to.portId);
    const sourcePort = NODE_COMPOSER_REGISTRY[source.type]?.outputs?.find((port) => port.id === edge.from.portId);
    const portType = sourcePort?.type ?? 'flow';
    const portColor = NODE_COMPOSER_PORT_META[portType]?.color ?? '#f2a93b';
    const d = edgeCurvePath(start, end);

    const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    group.setAttribute('class', 'composer-edge-group');
    group.dataset.edgeId = edge.id;
    const connectedToSelected = Boolean(state.selectedNodeId && (edge.from.nodeId === state.selectedNodeId || edge.to.nodeId === state.selectedNodeId));
    if (state.selectedEdgeId === edge.id) group.classList.add('is-selected');
    else if (connectedToSelected) group.classList.add('is-connected-selected');
    else if (shouldDimUnrelated) group.classList.add('is-dimmed');

    const hit = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    hit.setAttribute('d', d);
    hit.setAttribute('class', 'composer-edge-hit');
    hit.dataset.edgeId = edge.id;
    hit.addEventListener('pointerdown', (event) => {
      if (event.button !== 1 && !state.composer.spacePressed) event.stopPropagation();
    });
    hit.addEventListener('click', (event) => {
      event.stopPropagation();
      clearPendingWire();
      state.selectedEdgeId = state.selectedEdgeId === edge.id ? null : edge.id;
      renderComposerEdgesSvg();
      renderComposerCanvasHud();
      if (state.selectedEdgeId) {
        say(`Selected wire ${edge.from.nodeId}.${edge.from.portId} → ${edge.to.nodeId}.${edge.to.portId}. Press Delete or click Disconnect wire.`);
      }
    });

    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    path.setAttribute('class', 'composer-edge-path');
    path.dataset.edgeId = edge.id;
    path.dataset.type = portType;

    const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    title.textContent = `${edge.from.nodeId}.${edge.from.portId} → ${edge.to.nodeId}.${edge.to.portId} (${portType}) · Click to select or disconnect`;
    hit.appendChild(title);

    const startDot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    startDot.setAttribute('cx', String(start.x));
    startDot.setAttribute('cy', String(start.y));
    startDot.setAttribute('r', '4');
    startDot.setAttribute('fill', portColor);
    startDot.setAttribute('class', 'composer-edge-dot');

    const endDot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    endDot.setAttribute('cx', String(end.x));
    endDot.setAttribute('cy', String(end.y));
    endDot.setAttribute('r', '4');
    endDot.setAttribute('fill', portColor);
    endDot.setAttribute('class', 'composer-edge-dot');

    group.appendChild(hit);
    group.appendChild(path);
    group.appendChild(startDot);
    group.appendChild(endDot);
    ui.composerEdges.appendChild(group);
  }

  // Live rubber-band preview wire during port click or drag
  const pending = state.composer.pendingPort;
  const cursor = state.composer.rubberBand;
  if (pending && cursor) {
    const sourceNode = nodeById.get(pending.nodeId);
    if (sourceNode) {
      const origin = composerPortAnchor(sourceNode, pending.direction, pending.portId);
      const fromPt = pending.direction === 'output' ? origin : cursor;
      const toPt = pending.direction === 'output' ? cursor : origin;
      const preview = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      preview.setAttribute('d', edgeCurvePath(fromPt, toPt));
      preview.setAttribute('class', 'composer-edge-pending');
      const color = NODE_COMPOSER_PORT_META[pending.type]?.color ?? '#f2a93b';
      preview.style.stroke = color;
      ui.composerEdges.appendChild(preview);
    }
  }
  ui.composerEdges.setAttribute('width', String(maxX));
  ui.composerEdges.setAttribute('height', String(maxY));
}

function renderComposerNodesAndEdges() {
  if (!ui.composerNodes || !ui.composerEdges) return;
  const graph = currentGraph();
  ui.composerNodes.replaceChildren();
  ui.composerEdges.replaceChildren();
  if (!graph) return;
  const invalidCounts = invalidNodeFindingCounts();
  const pending = state.composer.pendingPort;

  for (const node of graph.nodes ?? []) {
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
    const errCount = invalidCounts.get(node.id) ?? 0;
    if (errCount > 0) nodeEl.dataset.invalid = 'true';

    const head = el('div', 'composer-node-head');
    const headTitle = el('span', 'composer-node-head-title');
    const typeDot = el('span', 'composer-dot');
    typeDot.dataset.type = node.type;
    typeDot.setAttribute('aria-hidden', 'true');
    headTitle.appendChild(typeDot);
    headTitle.appendChild(el('strong', null, definition.label));
    head.appendChild(headTitle);
    if (errCount > 0) {
      head.appendChild(el('span', 'composer-node-error-badge', `${errCount} issue${errCount === 1 ? '' : 's'}`));
    } else {
      head.appendChild(el('small', null, node.id));
    }
    nodeEl.appendChild(head);

    const props = node.properties ?? {};
    const summary = node.type === 'scene'
      ? `${props.title ?? 'Untitled'} · ${props.sceneId ?? node.id}`
      : node.type === 'visual'
        ? `${props.template ?? 'visual'} · ${props.title || props.visualId || node.id}`
        : node.type === 'world'
          ? `${props.sceneId ?? 'world'}${props.preset ? ` · ${props.preset}` : ''}`
          : node.type === 'audio'
            ? `${props.channel ?? 'audio'} · ${props.label || props.assetId || 'select asset'}`
            : node.type === 'start'
              ? 'Begins the show chain'
              : node.type === 'end'
                ? 'Ends the show chain'
                : definition.description ?? '';
    nodeEl.appendChild(el('div', 'composer-node-summary', summary));

    const portsGrid = el('div', 'composer-node-ports-grid');
    const inputsCol = el('div', 'composer-port-col composer-port-col-inputs');
    const outputsCol = el('div', 'composer-port-col composer-port-col-outputs');

    const makePortButton = (port, direction) => {
      const connected = direction === 'input'
        ? Boolean(findEdgeIntoPort(graph, node.id, port.id))
        : Boolean(findEdgeFromPort(graph, node.id, port.id));
      const compat = portCompatibility(graph, pending, { nodeId: node.id, portId: port.id, direction });
      const button = el('button', 'composer-port');
      button.type = 'button';
      button.dataset.nodeId = node.id;
      button.dataset.portId = port.id;
      button.dataset.direction = direction;
      button.dataset.portType = port.type;
      button.dataset.connected = String(connected);
      button.dataset.required = String(Boolean(port.required));
      if (compat !== 'idle') button.dataset.compat = compat;
      const meta = NODE_COMPOSER_PORT_META[port.type];
      button.title = `${direction === 'input' ? 'Input' : 'Output'}: ${port.label} (${port.type})${port.required ? ' · required' : ' · optional'}${connected ? ' · connected' : ''}. ${meta?.description ?? ''}`;
      button.setAttribute('aria-label', `${direction} port ${port.id} (${port.type}) on node ${node.id}`);
      button.setAttribute('aria-pressed', String(compat === 'selected'));

      const socket = el('span', 'composer-port-socket');
      socket.setAttribute('aria-hidden', 'true');
      const shortText = port.id === 'in' || port.id === 'out'
        ? `${port.id} · ${port.type}`
        : `${port.id}`;
      if (direction === 'input') {
        button.appendChild(socket);
        button.appendChild(document.createTextNode(shortText));
      } else {
        button.appendChild(document.createTextNode(shortText));
        button.appendChild(socket);
      }

      // Support both click-to-wire AND drag-from-port-to-port
      let dragHandled = false;
      button.addEventListener('pointerdown', (event) => {
        if (event.button !== undefined && event.button !== 0) return;
        event.stopPropagation();
        const startX = event.clientX;
        const startY = event.clientY;
        let draggingWire = false;
        const onMove = (moveEvent) => {
          if (!draggingWire && Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 6) return;
          if (!draggingWire) {
            draggingWire = true;
            state.selectedEdgeId = null;
            state.composer.pendingPort = { nodeId: node.id, portId: port.id, direction, type: port.type };
            state.composer.pendingOutput = direction === 'output' ? state.composer.pendingPort : null;
            renderComposerNodesAndEdges();
            renderComposerCanvasHud();
          }
          if (ui.composerCanvas) {
            const rect = ui.composerCanvas.getBoundingClientRect();
            state.composer.rubberBand = {
              x: (moveEvent.clientX - rect.left - state.composer.panX) / state.composer.zoom,
              y: (moveEvent.clientY - rect.top - state.composer.panY) / state.composer.zoom,
            };
            renderComposerEdgesSvg();
          }
        };
        const onUp = (upEvent) => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          if (!draggingWire) return;
          dragHandled = true;
          const targetEl = document.elementFromPoint?.(upEvent.clientX, upEvent.clientY)?.closest?.('.composer-port');
          if (targetEl && targetEl.dataset.nodeId) {
            const targetPort = {
              nodeId: targetEl.dataset.nodeId,
              portId: targetEl.dataset.portId,
              direction: targetEl.dataset.direction,
              type: targetEl.dataset.portType,
            };
            const current = currentGraph();
            if (current && !(targetPort.nodeId === node.id && targetPort.portId === port.id && targetPort.direction === direction)) {
              const res = resolvePortConnection(current, { nodeId: node.id, portId: port.id, direction }, targetPort);
              clearPendingWire();
              if (res.ok) {
                state.selectedEdgeId = res.edge?.id ?? null;
                commitGraph(res.graph);
                say(`Connected ${res.edge.from.nodeId}.${res.edge.from.portId} → ${res.edge.to.nodeId}.${res.edge.to.portId}.`);
                showComposerHudToast(`Connected ${res.edge.from.nodeId}.${res.edge.from.portId} → ${res.edge.to.nodeId}.${res.edge.to.portId}.`);
                return;
              }
              say(res.error ?? 'Connection refused.', true);
              showComposerHudToast(res.error ?? 'Connection refused.', true, 4500);
            }
          }
          clearPendingWire();
          renderComposer({ preserveInspector: true });
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      });
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        if (dragHandled) {
          dragHandled = false;
          return;
        }
        handleComposerPortClick(node.id, port.id, direction, port.type);
      });
      return button;
    };

    for (const port of definition.inputs ?? []) inputsCol.appendChild(makePortButton(port, 'input'));
    for (const port of definition.outputs ?? []) outputsCol.appendChild(makePortButton(port, 'output'));
    portsGrid.appendChild(inputsCol);
    portsGrid.appendChild(outputsCol);
    nodeEl.appendChild(portsGrid);

    nodeEl.addEventListener('pointerdown', (event) => {
      if (state.composer.spacePressed) return;
      if (event.button !== undefined && event.button !== 0) return;
      if (event.target?.closest?.('.composer-port')) return;
      event.stopPropagation();
      if (state.selectedNodeId !== node.id || state.selectedEdgeId) {
        state.selectedNodeId = node.id;
        state.selectedEdgeId = null;
        clearPendingWire();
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
        // Update node element + wires cleanly without losing drag smoothness
        const movedNode = nextGraph.nodes.find((entry) => entry.id === dragging.nodeId);
        const liveEl = ui.composerNodes?.querySelector?.(`.composer-node[data-node-id="${CSS.escape(dragging.nodeId)}"]`);
        if (movedNode && liveEl) {
          liveEl.style.left = `${movedNode.position.x}px`;
          liveEl.style.top = `${movedNode.position.y}px`;
          renderComposerEdgesSvg();
          updateComposerCompileStatus();
        } else {
          renderComposer({ preserveInspector: true });
        }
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
          renderComposer({ preserveInspector: false });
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
  renderComposerEdgesSvg();
  renderComposerCanvasHud();
}

function renderComposerInspector() {
  if (!ui.composerInspector) return;
  ui.composerInspector.replaceChildren();
  const graph = currentGraph();
  if (!graph) {
    if (ui.composerInspectorTitle) ui.composerInspectorTitle.textContent = 'Node inspector';
    if (ui.composerInspectorType) ui.composerInspectorType.hidden = true;
    if (ui.composerInspectorHelp) ui.composerInspectorHelp.hidden = true;
    if (ui.composerDeleteNode) ui.composerDeleteNode.disabled = true;
    if (ui.composerDisconnectNode) ui.composerDisconnectNode.disabled = true;
    return;
  }
  const node = selectedGraphNode();
  if (!node) {
    if (ui.composerInspectorTitle) ui.composerInspectorTitle.textContent = 'Graph inspector';
    if (ui.composerInspectorType) ui.composerInspectorType.hidden = true;
    if (ui.composerInspectorHelp) {
      ui.composerInspectorHelp.hidden = false;
      ui.composerInspectorHelp.textContent = 'Select any node on the canvas to edit its properties. Positions are layout only; edges define scene order.';
    }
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
    return;
  }
  const definition = NODE_COMPOSER_REGISTRY[node.type] ?? { label: node.type, description: '' };
  if (ui.composerInspectorTitle) ui.composerInspectorTitle.textContent = `${definition.label} · ${node.id}`;
  if (ui.composerInspectorType) {
    ui.composerInspectorType.hidden = false;
    ui.composerInspectorType.textContent = node.type;
  }
  if (ui.composerInspectorHelp) {
    ui.composerInspectorHelp.hidden = !definition.description;
    ui.composerInspectorHelp.textContent = definition.description ?? '';
  }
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
  const labelFor = (text, input, container = ui.composerInspector) => {
    const label = el('label', null, text);
    label.appendChild(input);
    container.appendChild(label);
    return input;
  };

  const props = node.properties ?? {};
  // Semantic properties FIRST for creator ergonomics
  if (node.type === 'scene') {
    labelFor('Title', textInput(props.title ?? '', (value) => patchComposerNode({ title: value }, { preserveInspector: true })));
    labelFor('Body', textareaInput(props.body ?? '', (value) => patchComposerNode({ body: value }, { preserveInspector: true })));
    labelFor('Scene ID (stable)', textInput(props.sceneId ?? node.id, (value) => patchComposerNode({ sceneId: value }, { preserveInspector: true })));
    const timingRow = el('div', 'studio-grid-2');
    labelFor('Duration ms', numberInput(props.durationMs, (value) => patchComposerNode({ durationMs: value }, { preserveInspector: true }), 500, 600000, 100), timingRow);
    labelFor('Advance', selectInput([{ value: 'manual', label: 'Manual' }, { value: 'timed', label: 'Timed' }], props.advance ?? 'manual', (value) => patchComposerNode({ advance: value }, { preserveInspector: true })), timingRow);
    ui.composerInspector.appendChild(timingRow);
    labelFor('Presenter notes (private)', textareaInput(props.notes ?? '', (value) => patchComposerNode({ notes: value }, { preserveInspector: true })));
  } else if (node.type === 'visual') {
    labelFor('Title', textInput(props.title ?? '', (value) => patchComposerNode({ title: value }, { preserveInspector: true })));
    labelFor('Template', selectInput(
      NODE_COMPOSER_VISUAL_TEMPLATES.map((value) => ({ value, label: value })),
      props.template ?? 'progressive-text',
      (value) => patchComposerNode({ template: value }),
    ));
    labelFor('Visual ID (stable)', textInput(props.visualId ?? node.id, (value) => patchComposerNode({ visualId: value }, { preserveInspector: true })));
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
    if (assetOptions.length === 0) {
      const hintBox = el('div', 'composer-audio-hint-box');
      hintBox.appendChild(el('span', null, 'No local audio assets imported into this draft yet. Import a WAV/MP3/OGG file in the Assets tab (your unsaved node graph is preserved).'));
      const jumpBtn = el('button', null, 'Open Assets tab to import audio →');
      jumpBtn.type = 'button';
      jumpBtn.addEventListener('click', () => {
        openStudioTabInCartridge('assets');
        say('Import your audio file here, then click Node Composer to wire it to your scene.');
      });
      hintBox.appendChild(jumpBtn);
      ui.composerInspector.appendChild(hintBox);
    }
    labelFor('Local audio asset', selectInput(assetOptions, props.assetId ?? '', (value) => patchComposerNode({ assetId: value }, { preserveInspector: true })));
    if (assetOptions.length > 0) {
      const manageBtn = el('button', null, 'Manage / import audio assets');
      manageBtn.type = 'button';
      manageBtn.addEventListener('click', () => openStudioTabInCartridge('assets'));
      ui.composerInspector.appendChild(manageBtn);
    }
    labelFor('Channel', selectInput([{ value: 'music', label: 'Music bed' }, { value: 'sfx', label: 'Sound effect cue' }], props.channel ?? 'sfx', (value) => patchComposerNode({ channel: value }, { preserveInspector: true })));
    labelFor('Label', textInput(props.label ?? '', (value) => patchComposerNode({ label: value }, { preserveInspector: true })));
    const togglesRow = el('div', 'studio-row');
    const loopLabel = el('label', 'studio-toggle');
    const loop = checkboxInput(props.loop === true, (value) => patchComposerNode({ loop: value }, { preserveInspector: true }));
    loopLabel.appendChild(loop);
    loopLabel.appendChild(document.createTextNode('Loop'));
    togglesRow.appendChild(loopLabel);
    const persistentLabel = el('label', 'studio-toggle');
    const persistent = checkboxInput(props.persistent === true, (value) => patchComposerNode({ persistent: value }, { preserveInspector: true }));
    persistentLabel.appendChild(persistent);
    persistentLabel.appendChild(document.createTextNode('Persistent'));
    togglesRow.appendChild(persistentLabel);
    ui.composerInspector.appendChild(togglesRow);
    const audioMetricsRow = el('div', 'studio-grid-2');
    labelFor('Volume', numberInput(props.volume ?? 0.7, (value) => patchComposerNode({ volume: value }, { preserveInspector: true }), 0, 1, 0.05), audioMetricsRow);
    labelFor('Fade ms', numberInput(props.fadeMs ?? 40, (value) => patchComposerNode({ fadeMs: value }, { preserveInspector: true }), 0, 30000, 10), audioMetricsRow);
    ui.composerInspector.appendChild(audioMetricsRow);
    const audioTimingRow = el('div', 'studio-grid-2');
    labelFor('Offset ms', numberInput(props.offsetMs ?? 0, (value) => patchComposerNode({ offsetMs: value }, { preserveInspector: true }), 0, 600000, 50), audioTimingRow);
    labelFor('Trigger', selectInput(
      [{ value: 'scene-enter', label: 'Scene enter' }, { value: 'scene-exit', label: 'Scene exit' }, { value: 'manual', label: 'Manual' }],
      props.trigger ?? 'scene-enter',
      (value) => patchComposerNode({ trigger: value }, { preserveInspector: true }),
    ), audioTimingRow);
    ui.composerInspector.appendChild(audioTimingRow);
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

  // Compact layout coordinates tucked neatly at bottom of inspector
  const coordsRow = el('div', 'studio-grid-2 composer-coords-row');
  labelFor('Position X', numberInput(node.position.x, (value) => {
    if (!Number.isFinite(value)) return;
    const graphNow = currentGraph();
    if (!graphNow) return;
    commitGraph(moveGraphNode(graphNow, node.id, { x: value, y: node.position.y }), { preserveInspector: true });
  }, undefined, undefined, 10), coordsRow);
  labelFor('Position Y', numberInput(node.position.y, (value) => {
    if (!Number.isFinite(value)) return;
    const graphNow = currentGraph();
    if (!graphNow) return;
    commitGraph(moveGraphNode(graphNow, node.id, { x: node.position.x, y: value }), { preserveInspector: true });
  }, undefined, undefined, 10), coordsRow);
  ui.composerInspector.appendChild(coordsRow);
}

function renderComposerFindings() {
  if (!ui.composerFindings) return;
  ui.composerFindings.replaceChildren();
  const all = allComposerFindings();
  if (!state.composer.validated) {
    ui.composerFindings.dataset.valid = 'false';
    ui.composerFindings.textContent = 'Run Validate & preview to check connections and preview compiled visuals.';
    if (ui.composerFindingsBadge) ui.composerFindingsBadge.textContent = 'Not run';
    if (ui.composerCompileSummary) ui.composerCompileSummary.textContent = '';
    updateComposerCompileStatus();
    return;
  }
  if (all.length === 0) {
    ui.composerFindings.dataset.valid = 'true';
    ui.composerFindings.textContent = 'Graph validates cleanly offline. Compile & save persists the isolated draft.';
    if (ui.composerFindingsBadge) ui.composerFindingsBadge.textContent = 'Clean';
    const compiledScenes = state.composer.compiled?.scenes?.length ?? state.manifest?.scenes?.length ?? 0;
    if (ui.composerCompileSummary) {
      ui.composerCompileSummary.textContent = `Ready: ${compiledScenes} scene${compiledScenes === 1 ? '' : 's'} compiled in preview.`;
    }
    updateComposerCompileStatus();
    return;
  }
  ui.composerFindings.dataset.valid = 'false';
  ui.composerFindings.textContent = `${all.length} validation issue${all.length === 1 ? '' : 's'} (click an issue to focus the node):`;
  if (ui.composerFindingsBadge) ui.composerFindingsBadge.textContent = `${all.length} issue${all.length === 1 ? '' : 's'}`;
  const list = el('ul', 'composer-findings-list');
  for (const entry of all) {
    const described = describeGraphFinding(entry);
    const li = el('li');
    li.appendChild(el('strong', null, `${described.code}: ${described.message}${described.nodeId ? ` [node ${described.nodeId}]` : ''}`));
    if (described.fixHint) li.appendChild(el('span', 'composer-finding-fix', `Fix: ${described.fixHint}`));
    if (described.nodeId) {
      li.tabIndex = 0;
      li.addEventListener('click', () => selectComposerNode(described.nodeId, { focus: true, forceFocus: true }));
      li.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          selectComposerNode(described.nodeId, { focus: true, forceFocus: true });
        }
      });
    }
    list.appendChild(li);
  }
  ui.composerFindings.appendChild(list);
  updateComposerCompileStatus();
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
      mountVisual(ui.composerPreviewStage, visualDoc, { reducedMotion: true });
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
  if (ui.composerEmptyState) ui.composerEmptyState.hidden = Boolean(graph);
  if (ui.composerValidate) ui.composerValidate.disabled = !graph;
  if (ui.composerCompile) ui.composerCompile.disabled = !graph || state.compiling || state.compileQueued;
  if (ui.composerTidy) ui.composerTidy.disabled = !graph;
  if (ui.composerTidyGrid) ui.composerTidyGrid.disabled = !graph;
  if (ui.composerFit) ui.composerFit.disabled = !graph;
  if (ui.composerFocusSelected) ui.composerFocusSelected.disabled = !graph;
  if (ui.composerZoomIn) ui.composerZoomIn.disabled = !graph;
  if (ui.composerZoomReset) ui.composerZoomReset.disabled = !graph;
  if (ui.composerZoomOut) ui.composerZoomOut.disabled = !graph;
  if (ui.composerMinimapToggle) ui.composerMinimapToggle.disabled = !graph;
  if (ui.composerFullscreen) ui.composerFullscreen.disabled = !graph;
  if (ui.composerConnect) ui.composerConnect.disabled = !graph;
  if (ui.composerNotice) {
    ui.composerNotice.textContent = graph
      ? `${(graph.nodes ?? []).length} node(s) · ${(graph.edges ?? []).length} wire(s). Compiling updates this isolated draft only; the live Stage is never activated automatically.`
      : 'This draft has no node graph yet. Create one explicitly to build visually; existing non-graph drafts stay untouched.';
  }
  updateComposerCompileStatus();
  if (!graph) {
    if (ui.composerMinimap) ui.composerMinimap.hidden = true;
    if (state.composer.fullscreen) toggleComposerFullscreen(false);
    if (ui.composerNodes) ui.composerNodes.replaceChildren();
    if (ui.composerEdges) ui.composerEdges.replaceChildren();
    if (ui.composerPalette) ui.composerPalette.replaceChildren();
    if (ui.composerNodeList) ui.composerNodeList.replaceChildren();
    if (ui.composerEdgeList) ui.composerEdgeList.replaceChildren();
    if (ui.composerNodeCount) ui.composerNodeCount.textContent = '0';
    if (ui.composerEdgeCount) ui.composerEdgeCount.textContent = '0';
    if (ui.composerInspector) ui.composerInspector.replaceChildren();
    renderComposerCanvasHud();
    renderComposerFindings();
    renderComposerPreview();
    return;
  }
  if (!state.selectedNodeId || !(graph.nodes ?? []).some((node) => node.id === state.selectedNodeId)) {
    state.selectedNodeId = (graph.nodes ?? []).find((node) => node.type === 'scene')?.id ?? graph.nodes?.[0]?.id ?? null;
  }
  if (state.selectedEdgeId && !(graph.edges ?? []).some((edge) => edge.id === state.selectedEdgeId)) {
    state.selectedEdgeId = null;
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
  const canvasHeight = ui.composerCanvas.clientHeight || 540;
  const contentW = Math.max(1, maxX - minX);
  const contentH = Math.max(1, maxY - minY);
  const pad = 48;
  const zoom = clamp(Math.min((canvasWidth - pad * 2) / contentW, (canvasHeight - pad * 2) / contentH), 0.08, 1.35);
  state.composer.zoom = zoom;
  state.composer.panX = Math.round((canvasWidth - contentW * zoom) / 2 - minX * zoom);
  state.composer.panY = Math.round((canvasHeight - contentH * zoom) / 2 - minY * zoom);
  applyComposerViewport();
}

async function validateComposerGraph() {
  if (!state.draftId) return;
  const graph = currentGraph();
  if (!graph) {
    say('Create a node graph first.', true);
    return;
  }
  state.composer.compileBusy = 'Validating…';
  updateComposerCompileStatus();
  try {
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
    renderComposerNodesAndEdges();
    renderComposerNodeList();
    renderComposerFindings();
    renderComposerPreview();
    const total = (state.composer.findings.length + state.composer.preflightFindings.length);
    const msg = total === 0
      ? 'Graph validates cleanly offline and previews with the real visual renderer.'
      : `Graph validation found ${total} issue${total === 1 ? '' : 's'}. Click an issue to focus the node.`;
    say(msg, total > 0);
    showComposerHudToast(msg, total > 0, 4500);
  } finally {
    state.composer.compileBusy = null;
    updateComposerCompileStatus();
  }
}

async function compileGraphCore(targetDraftId) {
  if (state.draftId !== targetDraftId) return false;
  const graph = currentGraph();
  if (!graph) {
    say('Create a node graph first.', true);
    return false;
  }
  if (state.autosaveTimer) {
    clearTimeout(state.autosaveTimer);
    state.autosaveTimer = null;
  }

  const sessionAtStart = state.draftSessionId;
  const sentGeneration = state.editGeneration;
  const sentGraph = cloneGraph(graph);
  const sentManifest = cloneManifest(state.manifest);
  const sentRevision = state.revision;
  const sentTitle = typeof sentManifest?.title === 'string' ? sentManifest.title.trim() : undefined;
  const sentId = typeof sentManifest?.id === 'string' ? sentManifest.id.trim() : undefined;

  const response = await api(`/api/studio/drafts/${targetDraftId}/graph/compile`, {
    method: 'POST',
    body: {
      graph: sentGraph,
      expectedRevision: sentRevision,
      manifest: sentManifest,
      ...(sentTitle ? { title: sentTitle } : {}),
      ...(sentId ? { id: sentId } : {}),
    },
  });

  // Ignore late response if the user switched to a different draft while compiling.
  if (state.draftId !== targetDraftId) return Boolean(response.ok);

  if (!response.ok) {
    const findings = response.body?.findings ?? [];
    state.composer.validated = findings.length > 0;
    state.composer.findings = findings;
    state.composer.preflightFindings = [];
    // Keep all local edits (graph, title, ID, AI, notes, settings) intact & recoverable.
    markDirty(true, { bumpGeneration: false });
    renderComposerNodesAndEdges();
    renderComposerNodeList();
    renderComposerFindings();
    const errMsg = response.status === 409
      ? (response.body?.error ?? 'Draft conflict while compiling; your local edits were preserved. Reload or retry.')
      : (response.body?.error ?? 'Node graph compile failed; nothing was saved.');
    say(errMsg, true);
    showComposerHudToast(errMsg, true, 5500);
    return false;
  }

  const serverView = response.body.view;
  if (serverView.draft.revision >= state.revision) state.revision = serverView.draft.revision;
  const serverManifest = cloneManifest(serverView.manifest);
  const serverGraphKey = JSON.stringify(serverManifest?.nodeGraph ?? null);

  // Defense-in-depth: verify requested show title & production ID persisted on the server.
  const sameSessionAndGen = state.draftSessionId === sessionAtStart && state.editGeneration === sentGeneration;
  const titleNeedsFollowup = Boolean(sentTitle && serverManifest.title !== sentTitle);
  const idNeedsFollowup = Boolean(sentId && serverManifest.id !== sentId);
  if (titleNeedsFollowup || idNeedsFollowup) {
    const nextManifest = sameSessionAndGen ? cloneManifest(serverManifest) : cloneManifest(state.manifest);
    if (titleNeedsFollowup) nextManifest.title = sentTitle;
    if (idNeedsFollowup) nextManifest.id = sentId;
    state.manifest = nextManifest;
    const identitySaved = await saveDraftCore(targetDraftId, {
      quiet: true,
      label: 'Update show identity',
      requireExactGeneration: true,
    });
    if (!identitySaved) {
      state.composer.compiled = null;
      state.composer.compiledGraphKey = null;
      markDirty(true, { bumpGeneration: false });
      renderAll();
      renderComposer();
      const failMsg = 'Graph compiled, but saving Show title/Production ID failed. Your edits are still unsaved locally.';
      say(failMsg, true);
      showComposerHudToast(failMsg, true, 5500);
      return false;
    }
    if (state.draftId !== targetDraftId) return true;
    if (state.draftSessionId === sessionAtStart && state.editGeneration === sentGeneration) {
      state.composer.compiled = state.manifest;
      state.composer.compiledGraphKey = JSON.stringify(state.manifest?.nodeGraph ?? null);
      state.composer.validated = true;
      state.composer.findings = [];
      state.composer.preflightFindings = [];
      markDirty(false);
      renderAll();
      renderComposer();
      await refreshDrafts(targetDraftId);
      const okMsg = `Compiled & saved node graph (revision ${state.revision}). Live stage untouched.`;
      say(okMsg);
      showComposerHudToast(okMsg, false, 4000);
      scheduleHistoryRefresh();
      return true;
    }
  }

  // If newer local edits arrived while compile was in flight (or user switched away & back with new edits),
  // preserve local edits, keep dirty=true, never claim green Compiled & saved, and reschedule autosave!
  const newerLocalEdits = state.draftSessionId === sessionAtStart
    ? state.editGeneration !== sentGeneration
    : state.dirty;
  if (newerLocalEdits) {
    state.composer.compiled = serverManifest;
    state.composer.compiledGraphKey = serverGraphKey;
    markDirty(true, { bumpGeneration: false });
    updateComposerCompileStatus();
    scheduleAutosave(400);
    const newerMsg = `Compiled revision ${state.revision}, preserving your newer unsaved edits.`;
    say(newerMsg);
    showComposerHudToast(newerMsg, false, 4000);
    return true;
  }

  state.manifest = serverManifest;
  state.composer.compiled = serverManifest;
  state.composer.compiledGraphKey = serverGraphKey;
  state.composer.validated = true;
  state.composer.findings = [];
  state.composer.preflightFindings = [];
  markDirty(false);
  renderAll();
  renderComposer();
  await refreshDrafts(targetDraftId);
  const okMsg = `Compiled & saved node graph (revision ${state.revision}). Live stage untouched.`;
  say(okMsg);
  showComposerHudToast(okMsg, false, 4000);
  scheduleHistoryRefresh();
  return true;
}

async function compileComposerGraph() {
  if (!state.draftId) return false;
  if (state.compiling || state.compileQueued) {
    say('Compilation is already in progress…');
    return false;
  }
  if (!currentGraph()) {
    say('Create a node graph first.', true);
    return false;
  }
  if (state.autosaveTimer) {
    clearTimeout(state.autosaveTimer);
    state.autosaveTimer = null;
  }
  const targetDraftId = state.draftId;
  state.compileQueued = true;
  state.composer.compileBusy = 'Compiling…';
  if (ui.composerCompile) ui.composerCompile.disabled = true;
  updateComposerCompileStatus();

  return enqueueDraftMutation(targetDraftId, 'compile', async () => {
    state.compiling = true;
    try {
      return await compileGraphCore(targetDraftId);
    } finally {
      state.compiling = false;
      state.compileQueued = false;
      state.composer.compileBusy = null;
      if (ui.composerCompile) ui.composerCompile.disabled = !currentGraph();
      updateComposerCompileStatus();
    }
  });
}

// --- pointer timeline interactions ---------------------------------------

function beginScrub(event) {
  if (event.button !== undefined && event.button !== 0) return;
  if (!ui.timelineContent || !state.timeline) return;
  if (state.playbackOwner === 'rehearsal' || state.rehearsal.sessionId || state.rehearsal.starting) {
    void terminateRehearsal({ notifyServer: true, clearOwner: true });
  }
  event.preventDefault();
  const rect = ui.timelineContent.getBoundingClientRect();
  const seek = (clientX) => {
    const ms = clamp((clientX - rect.left - 152) / state.pixelsPerMs, 0, state.timeline?.durationMs ?? 0);
    const targetMs = state.snapEnabled && !event.shiftKey
      ? snapMs(ms, { sceneBoundaries: (state.timeline?.scenes ?? []).map((span) => span.startMs), stepMs: state.timeline?.snapToTimeMs ?? 250 })
      : Math.round(ms);
    clock.seek(targetMs);
    state.playbackLastElapsedMs = targetMs;
    state.playbackHoldSceneId = null;
    resetFiredCuesFrom(targetMs);
    updatePlayhead(clock.position());
    const span = sceneAtElapsed(clock.position());
    if (span && span.sceneId !== state.selectedSceneId) {
      selectScene(span.sceneId, { syncClock: false, syncAudio: clock.isPlaying() });
    } else if (clock.isPlaying() && span) {
      syncStudioSceneAudio(span.sceneId);
    }
    updatePlaybackStatus();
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
  if (event.button !== undefined && event.button !== 0) return;
  if (state.playbackOwner === 'rehearsal' || state.rehearsal.sessionId || state.rehearsal.starting) {
    void terminateRehearsal({ notifyServer: true, clearOwner: true });
  }
  if (currentGraph()) {
    // Playback selection & seeking remain fully functional on graph-owned cartridges;
    // only structural clip editing stays owned by Node Composer.
    event.preventDefault();
    event.stopPropagation();
    state.selectedClipId = clip.id;
    for (const other of ui.timelineTracks.querySelectorAll('.studio-clip')) {
      other.setAttribute('aria-selected', String(other.dataset.clipId === clip.id));
    }
    const seekMs = Math.max(0, Number(clip.startMs) || 0);
    clock.seek(seekMs);
    state.playbackLastElapsedMs = seekMs;
    state.playbackHoldSceneId = null;
    resetFiredCuesFrom(seekMs);
    if (clip.sceneId && clip.sceneId !== state.selectedSceneId) {
      selectScene(clip.sceneId, { syncClock: false, syncAudio: clock.isPlaying() });
    } else {
      updatePlayhead(seekMs);
      updatePlaybackStatus();
    }
    say(`Selected "${clip.label}" at ${formatClock(seekMs)} (edit graph structure in Node Composer).`);
    return;
  }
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

// --- local Studio rehearsal audio (isolated to Studio tab; never owns live /stage audio) ---

function resolveStudioAudioFile(assetIdOrPath) {
  if (!assetIdOrPath || typeof assetIdOrPath !== 'string') return null;
  const assets = audioAssets();
  const match = assets.find((entry) => entry?.id === assetIdOrPath || entry?.file === assetIdOrPath);
  if (match?.file) return { assetId: match.id ?? assetIdOrPath, file: match.file, volume: Number.isFinite(match.volume) ? match.volume : 0.7, loop: match.loop === true };
  if (assetIdOrPath.includes('/') || /\.(wav|mp3|m4a|ogg|opus|aac|flac)$/i.test(assetIdOrPath)) {
    return { assetId: assetIdOrPath, file: assetIdOrPath, volume: 0.7, loop: false };
  }
  return null;
}

function resetFiredCuesFrom(ms = 0) {
  if (ms <= 0) {
    state.playbackAudio.playedCueIds.clear();
    return;
  }
  for (const track of state.timeline?.tracks ?? []) {
    for (const clip of track.clips ?? []) {
      if (clip.startMs >= ms) state.playbackAudio.playedCueIds.delete(clip.id);
    }
  }
}

function disposeStudioAudioElement(audio) {
  if (!audio) return;
  const pa = state.playbackAudio;
  pa.activeElements.delete(audio);
  pa.activeSfx = pa.activeSfx.filter((item) => item !== audio);
  if (pa.bedAudio === audio) {
    pa.bedAudio = null;
    pa.bedAssetId = null;
    pa.bedFile = null;
    pa.bedPersistent = false;
  }
  if (pa.narrationAudio === audio) {
    pa.narrationAudio = null;
  }
  try {
    audio.pause();
    audio.currentTime = 0;
  } catch {
    // ignore media reset errors
  }
}

function stopStudioAudio(options = {}) {
  const pa = state.playbackAudio;
  pa.epoch += 1;
  const toStop = new Set(pa.activeElements);
  if (pa.bedAudio) toStop.add(pa.bedAudio);
  if (pa.narrationAudio) toStop.add(pa.narrationAudio);
  for (const entry of pa.activeSfx) toStop.add(entry);

  pa.activeElements.clear();
  pa.activeSfx = [];
  pa.bedAudio = null;
  pa.bedAssetId = null;
  pa.bedFile = null;
  pa.bedPersistent = false;
  pa.narrationAudio = null;

  for (const audio of toStop) {
    try {
      audio.pause();
      audio.currentTime = 0;
    } catch {
      // ignore media reset errors
    }
  }
  if (options.clearError !== false) pa.lastError = null;
  if (options.resetPlayed) pa.playedCueIds.clear();
}

function recordStudioAudioEvent(event) {
  state.playbackAudio.firedHistory.push(event);
  if (state.playbackAudio.firedHistory.length > 80) {
    state.playbackAudio.firedHistory.splice(0, state.playbackAudio.firedHistory.length - 80);
  }
}

function playLocalStudioAudio({ id, kind, assetIdOrPath, volume = 0.7, loop = false, label = '', atMs = 0, replaceChannel = false }) {
  if (!state.draftId) return null;
  const pa = state.playbackAudio;
  const draftIdAtPlay = state.draftId;
  const draftSessionAtPlay = state.draftSessionId;
  const audioEpochAtPlay = pa.epoch;
  const ownerAtPlay = state.playbackOwner;

  const resolved = resolveStudioAudioFile(assetIdOrPath);
  if (!resolved) {
    const err = `Audio asset "${assetIdOrPath}" not found in this draft.`;
    pa.lastError = err;
    recordStudioAudioEvent({ id, kind, assetId: assetIdOrPath, file: null, label, status: 'missing', error: err, atMs });
    updatePlaybackStatus();
    return null;
  }

  if (replaceChannel && kind === 'music' && pa.bedAudio) {
    disposeStudioAudioElement(pa.bedAudio);
  } else if (replaceChannel && kind === 'narration' && pa.narrationAudio) {
    disposeStudioAudioElement(pa.narrationAudio);
  }

  const url = assetUrl(draftIdAtPlay, resolved.file);
  const audio = document.createElement('audio');
  audio.preload = 'auto';
  audio.src = url;
  audio.loop = Boolean(loop);
  audio.volume = clamp(Number.isFinite(volume) ? volume : resolved.volume, 0, 1);
  audio.muted = pa.muted === true;
  const record = {
    id,
    kind,
    assetId: resolved.assetId,
    file: resolved.file,
    url,
    label: label || resolved.assetId,
    loop: Boolean(loop),
    status: pa.muted ? 'muted' : 'starting',
    error: null,
    atMs: Math.round(atMs),
  };
  recordStudioAudioEvent(record);

  // Track EVERY created audio element regardless of kind so Pause, Stop, Mute,
  // Draft switch, Rehearsal termination, Playback completion, and Teardown
  // can never leave an orphaned element playing.
  pa.activeElements.add(audio);
  if (kind === 'sfx') {
    pa.activeSfx.push(audio);
  } else if (replaceChannel && kind === 'music') {
    pa.bedAudio = audio;
    pa.bedAssetId = resolved.assetId;
    pa.bedFile = resolved.file;
  } else if (replaceChannel && kind === 'narration') {
    pa.narrationAudio = audio;
  }

  const isAudioCurrent = () =>
    state.draftId === draftIdAtPlay &&
    state.draftSessionId === draftSessionAtPlay &&
    state.playbackAudio.epoch === audioEpochAtPlay &&
    state.playbackOwner === ownerAtPlay &&
    state.playbackAudio.activeElements.has(audio);

  audio.addEventListener('ended', () => {
    const stillCurrent = isAudioCurrent();
    pa.activeElements.delete(audio);
    pa.activeSfx = pa.activeSfx.filter((item) => item !== audio);
    if (pa.narrationAudio === audio) pa.narrationAudio = null;
    if (pa.bedAudio === audio && !audio.loop) {
      pa.bedAudio = null;
      pa.bedAssetId = null;
      pa.bedFile = null;
      pa.bedPersistent = false;
    }
    if (stillCurrent) updatePlaybackStatus();
  });

  audio.addEventListener('error', () => {
    const stillCurrent = isAudioCurrent();
    pa.activeElements.delete(audio);
    pa.activeSfx = pa.activeSfx.filter((item) => item !== audio);
    if (pa.bedAudio === audio) {
      pa.bedAudio = null;
      pa.bedAssetId = null;
      pa.bedFile = null;
      pa.bedPersistent = false;
    }
    if (pa.narrationAudio === audio) pa.narrationAudio = null;
    if (!stillCurrent) return;
    const err = `Could not decode local audio ${resolved.file}.`;
    record.status = 'error';
    record.error = err;
    pa.lastError = err;
    updatePlaybackStatus();
  });

  try {
    const promise = audio.play();
    if (promise && typeof promise.then === 'function') {
      promise.then(
        () => {
          if (!isAudioCurrent()) {
            try {
              audio.pause();
              audio.currentTime = 0;
            } catch {
              // ignore
            }
            pa.activeElements.delete(audio);
            pa.activeSfx = pa.activeSfx.filter((item) => item !== audio);
            return;
          }
          record.status = pa.muted ? 'muted' : 'playing';
          pa.lastError = null;
          updatePlaybackStatus();
        },
        (error) => {
          const stillCurrent = isAudioCurrent();
          pa.activeElements.delete(audio);
          pa.activeSfx = pa.activeSfx.filter((item) => item !== audio);
          if (pa.bedAudio === audio) {
            pa.bedAudio = null;
            pa.bedAssetId = null;
            pa.bedFile = null;
            pa.bedPersistent = false;
          }
          if (pa.narrationAudio === audio) pa.narrationAudio = null;
          if (!stillCurrent || error?.name === 'AbortError') return;
          const errMsg = error?.name === 'NotAllowedError'
            ? `Browser blocked autoplay for ${resolved.file} — click Play to allow local audio.`
            : `Audio playback failed for ${resolved.file}: ${error?.message ?? error}`;
          record.status = error?.name === 'NotAllowedError' ? 'blocked' : 'error';
          record.error = errMsg;
          pa.lastError = errMsg;
          updatePlaybackStatus();
        },
      );
    } else {
      record.status = pa.muted ? 'muted' : 'playing';
    }
  } catch (error) {
    disposeStudioAudioElement(audio);
    if (!isAudioCurrent()) return null;
    const errMsg = `Audio playback unavailable: ${error?.message ?? error}`;
    record.status = 'error';
    record.error = errMsg;
    pa.lastError = errMsg;
    updatePlaybackStatus();
  }
  return audio;
}

function resumeStudioAudioElement(audio) {
  if (!audio) return;
  const pa = state.playbackAudio;
  const draftIdAtPlay = state.draftId;
  const draftSessionAtPlay = state.draftSessionId;
  const audioEpochAtPlay = pa.epoch;
  const ownerAtPlay = state.playbackOwner;
  audio.muted = pa.muted === true;
  try {
    const promise = audio.play();
    if (promise && typeof promise.then === 'function') {
      promise.then(
        () => {
          const stillCurrent =
            state.draftId === draftIdAtPlay &&
            state.draftSessionId === draftSessionAtPlay &&
            state.playbackAudio.epoch === audioEpochAtPlay &&
            state.playbackOwner === ownerAtPlay &&
            state.playbackAudio.activeElements.has(audio);
          if (!stillCurrent) {
            try {
              audio.pause();
              audio.currentTime = 0;
            } catch {
              // ignore
            }
          }
        },
        () => undefined,
      );
    }
  } catch {
    // ignore
  }
}

function syncStudioSceneAudio(sceneId) {
  if (!sceneId || !state.manifest) return;
  const pa = state.playbackAudio;
  const scene = scenes().find((entry) => entry.id === sceneId);
  const sceneAudio = scene?.audio ?? state.manifest?.audio?.scenes?.[sceneId] ?? null;
  const musicAsset = typeof sceneAudio?.music === 'string' && sceneAudio.music.trim() ? sceneAudio.music.trim() : null;
  const persistent = sceneAudio?.persistent === true;
  if (musicAsset) {
    const resolved = resolveStudioAudioFile(musicAsset);
    if (!pa.bedAudio || pa.bedAssetId !== (resolved?.assetId ?? musicAsset)) {
      if (pa.bedAudio) disposeStudioAudioElement(pa.bedAudio);
      pa.bedAudio = playLocalStudioAudio({
        id: `bed:${sceneId}:${musicAsset}`,
        kind: 'music',
        assetIdOrPath: musicAsset,
        volume: Number.isFinite(sceneAudio?.volume) ? sceneAudio.volume : 0.45,
        loop: sceneAudio?.loop !== false,
        label: `Music bed · ${musicAsset}`,
        atMs: clock.position(),
        replaceChannel: true,
      });
      pa.bedAssetId = resolved?.assetId ?? musicAsset;
      pa.bedFile = resolved?.file ?? null;
      pa.bedPersistent = persistent;
    } else if (pa.bedAudio.paused) {
      resumeStudioAudioElement(pa.bedAudio);
    }
  } else if (pa.bedAudio && !pa.bedPersistent) {
    disposeStudioAudioElement(pa.bedAudio);
  }

  // Prerecorded scene narration clip
  if (pa.narrationAudio) {
    disposeStudioAudioElement(pa.narrationAudio);
  }
  const narrationFile = typeof scene?.narration?.audio === 'string' && scene.narration.audio.trim()
    ? scene.narration.audio.trim()
    : null;
  if (narrationFile) {
    pa.narrationAudio = playLocalStudioAudio({
      id: `narration:${sceneId}`,
      kind: 'narration',
      assetIdOrPath: narrationFile,
      volume: 0.9,
      loop: false,
      label: `Narration · ${scene.title ?? sceneId}`,
      atMs: clock.position(),
      replaceChannel: true,
    });
  }
}

function resolveCueActionAndOptions(clip) {
  const manifestCues = Array.isArray(state.manifest?.audio?.cues) ? state.manifest.audio.cues : [];
  const studioCues = Array.isArray(state.manifest?.studio?.cues) ? state.manifest.studio.cues : [];
  const rawAudioCue = clip.audioCueId ? manifestCues.find((entry) => entry?.id === clip.audioCueId) : null;
  const rawStudioCue = studioCues.find((entry) => entry?.id === clip.id);
  const action = (typeof clip.action === 'string' && clip.action)
    || (typeof rawAudioCue?.action === 'string' && rawAudioCue.action)
    || (typeof rawStudioCue?.action === 'string' && rawStudioCue.action)
    || 'play';
  const volume = Number.isFinite(rawAudioCue?.volume)
    ? rawAudioCue.volume
    : Number.isFinite(rawStudioCue?.volume)
      ? rawStudioCue.volume
      : 0.7;
  const loop = rawAudioCue?.loop === true || rawStudioCue?.loop === true || clip.loop === true;
  return { action, volume, loop };
}

function executeAudioCue(clip, { id = clip.id, kind = clip.kind, label = clip.label ?? clip.id, atMs = 0 } = {}) {
  const { action, volume, loop } = resolveCueActionAndOptions(clip);
  if (action === 'stop') {
    // Authored stop cues stop all playing Studio audio even when no assetId is specified
    // (matching Living Soundstage's playShowCue stop semantics).
    stopStudioAudio({ clearError: false });
    recordStudioAudioEvent({
      id,
      kind,
      assetId: clip.assetId ?? null,
      file: null,
      label,
      loop: false,
      status: 'stopped',
      error: null,
      atMs: Math.round(atMs),
    });
    updatePlaybackStatus();
    return;
  }
  if (action === 'duck') {
    if (state.playbackAudio.bedAudio) {
      state.playbackAudio.bedAudio.volume = clamp(volume * 0.35, 0, 1);
    }
    recordStudioAudioEvent({
      id,
      kind,
      assetId: clip.assetId ?? null,
      file: null,
      label,
      loop: false,
      status: 'duck',
      error: null,
      atMs: Math.round(atMs),
    });
    updatePlaybackStatus();
    return;
  }
  if (!clip.assetId) return;
  playLocalStudioAudio({
    id,
    kind,
    assetIdOrPath: clip.assetId,
    volume,
    loop,
    label,
    atMs,
    replaceChannel: kind === 'music' || kind === 'narration',
  });
}

function triggerDueAudioCues(prevMs, nextMs) {
  if (state.playbackOwner !== 'transport') return;
  const tracks = state.timeline?.tracks ?? [];
  for (const track of tracks) {
    if (track.muted) continue;
    if (track.kind !== 'sfx' && track.kind !== 'music' && track.kind !== 'narration') continue;
    for (const clip of track.clips ?? []) {
      if (clip.source === 'scene' || clip.source === 'narration') continue;
      if (state.playbackAudio.playedCueIds.has(clip.id)) continue;
      const due = clip.startMs <= nextMs && (clip.startMs > prevMs || (prevMs < 0 && clip.startMs === 0));
      if (!due) continue;
      state.playbackAudio.playedCueIds.add(clip.id);
      executeAudioCue(clip, {
        id: clip.id,
        kind: track.kind,
        label: clip.label ?? clip.id,
        atMs: nextMs,
      });
    }
  }
}

function toggleStudioAudioMute() {
  state.playbackAudio.muted = !state.playbackAudio.muted;
  const muted = state.playbackAudio.muted;
  for (const el of state.playbackAudio.activeElements) el.muted = muted;
  if (state.playbackAudio.bedAudio) state.playbackAudio.bedAudio.muted = muted;
  if (state.playbackAudio.narrationAudio) state.playbackAudio.narrationAudio.muted = muted;
  for (const sfx of state.playbackAudio.activeSfx) sfx.muted = muted;
  if (ui.audioMute) {
    ui.audioMute.setAttribute('aria-pressed', String(muted));
    ui.audioMute.textContent = muted ? 'Sound: Muted' : 'Sound: On';
  }
  updatePlaybackStatus();
}

function updatePlaybackStatus() {
  if (!ui.playbackStatus) return;
  const pa = state.playbackAudio;
  const reh = state.rehearsal.snapshot;
  if (reh && state.rehearsal.sessionId) {
    const modeLabel = reh.mode === 'timed' ? 'timed' : 'manual';
    const audioSuffix = pa.lastError
      ? ` · ${pa.lastError}`
      : pa.muted
        ? ' · muted'
        : pa.bedAssetId
          ? ` · bed ${pa.bedAssetId}`
          : '';
    ui.playbackStatus.dataset.state = pa.lastError ? 'error' : reh.playing ? 'playing' : 'paused';
    ui.playbackStatus.textContent = `Rehearsal (${modeLabel}) · ${reh.playing ? 'Playing' : 'Paused'}${audioSuffix}`;
    return;
  }
  if (pa.lastError) {
    ui.playbackStatus.dataset.state = 'error';
    ui.playbackStatus.textContent = pa.lastError;
    return;
  }
  if (state.playbackHoldSceneId) {
    const span = (state.timeline?.scenes ?? []).find((entry) => entry.sceneId === state.playbackHoldSceneId);
    ui.playbackStatus.dataset.state = 'hold';
    ui.playbackStatus.textContent = `Manual hold · end of ${span?.title ?? state.playbackHoldSceneId} (click Next scene or Play)`;
    return;
  }
  const pos = clock.position();
  const span = sceneAtElapsed(pos);
  const advanceTag = span ? span.advance : 'manual';
  const audioInfo = pa.muted
    ? ' · muted'
    : pa.bedAssetId
      ? ` · bed: ${pa.bedAssetId}`
      : pa.firedHistory.length > 0 && clock.isPlaying()
        ? ` · cue: ${pa.firedHistory[pa.firedHistory.length - 1].label}`
        : '';
  if (clock.isPlaying()) {
    ui.playbackStatus.dataset.state = 'playing';
    ui.playbackStatus.textContent = `Playing · ${advanceTag}${audioInfo}`;
  } else if (pos > 0) {
    ui.playbackStatus.dataset.state = 'paused';
    ui.playbackStatus.textContent = `Paused · ${formatClock(pos)} (${advanceTag})`;
  } else {
    ui.playbackStatus.dataset.state = 'idle';
    ui.playbackStatus.textContent = `Stopped (${advanceTag})`;
  }
}

// --- transport -------------------------------------------------------------

function stopTicker() {
  if (state.transportTicker) {
    clearInterval(state.transportTicker);
    state.transportTicker = null;
  }
}

function stopLocalTransport({ resetClock = false, clearOwner = true } = {}) {
  stopTicker();
  if (resetClock) {
    clock.stop();
    state.playbackLastElapsedMs = 0;
    state.playbackHoldSceneId = null;
  } else {
    clock.pause();
    state.playbackLastElapsedMs = clock.position();
  }
  stopStudioAudio({ resetPlayed: resetClock, clearError: resetClock });
  updatePlayhead(clock.position());
  if (ui.transportPlay) {
    ui.transportPlay.textContent = 'Play';
    ui.transportPlay.setAttribute('aria-pressed', 'false');
  }
  if (clearOwner && state.playbackOwner === 'transport') {
    state.playbackOwner = 'none';
  }
  updatePlaybackStatus();
}

function startTicker() {
  if (state.transportTicker) return;
  if (state.playbackOwner !== 'transport') return;
  state.transportTicker = setInterval(() => {
    if (state.playbackOwner !== 'transport') {
      stopTicker();
      return;
    }
    const prevElapsed = state.playbackLastElapsedMs;
    const elapsed = clock.position();
    const spans = state.timeline?.scenes ?? [];
    const currentSpan = spans.find((entry) => entry.sceneId === state.selectedSceneId) ?? sceneAtElapsed(prevElapsed);

    // Honor manual vs timed scene advancement: a manual scene holds at its end
    // boundary until the operator clicks Next scene or Play again; a timed scene
    // advances automatically into the next scene with its visual transition.
    if (
      currentSpan &&
      currentSpan.advance === 'manual' &&
      elapsed >= currentSpan.endMs &&
      currentSpan.index < spans.length - 1 &&
      !state.timeline?.loopRegion
    ) {
      triggerDueAudioCues(prevElapsed, currentSpan.endMs);
      clock.seek(currentSpan.endMs);
      clock.pause();
      stopTicker();
      stopStudioAudio({ clearError: false });
      state.playbackLastElapsedMs = currentSpan.endMs;
      state.playbackHoldSceneId = currentSpan.sceneId;
      state.playbackOwner = 'none';
      updatePlayhead(currentSpan.endMs);
      if (ui.transportPlay) {
        ui.transportPlay.textContent = 'Play';
        ui.transportPlay.setAttribute('aria-pressed', 'false');
      }
      updatePlaybackStatus();
      say(`Paused at manual scene hold (${currentSpan.title}). Click Next scene or Play to continue.`);
      return;
    }

    // Handle loop wrap resetting played cues cleanly
    if (elapsed < prevElapsed) {
      resetFiredCuesFrom(elapsed);
      triggerDueAudioCues(elapsed - 1, elapsed);
    } else {
      triggerDueAudioCues(prevElapsed, elapsed);
    }
    state.playbackLastElapsedMs = elapsed;
    updatePlayhead(elapsed);

    const span = sceneAtElapsed(elapsed);
    if (span && span.sceneId !== state.selectedSceneId) {
      selectScene(span.sceneId, { syncClock: false, syncAudio: true });
    }
    if (!clock.isPlaying()) {
      stopTicker();
      stopStudioAudio({ clearError: false });
      if (state.playbackOwner === 'transport') state.playbackOwner = 'none';
      if (ui.transportPlay) {
        ui.transportPlay.textContent = 'Play';
        ui.transportPlay.setAttribute('aria-pressed', 'false');
      }
      updatePlaybackStatus();
    } else {
      updatePlaybackStatus();
    }
  }, 50);
}

function transportPlay() {
  if (!state.timeline) return;
  // Exclusive playback ownership: starting local transport terminates any active or
  // starting server rehearsal immediately so they can never compete for preview/audio.
  if (state.playbackOwner === 'rehearsal' || state.rehearsal.sessionId || state.rehearsal.starting) {
    void terminateRehearsal({ notifyServer: true, clearOwner: true });
  }
  state.playbackOwner = 'transport';
  const spans = state.timeline.scenes ?? [];
  // If paused at a manual scene hold, Play advances into the next scene cleanly.
  if (state.playbackHoldSceneId) {
    const heldIdx = spans.findIndex((entry) => entry.sceneId === state.playbackHoldSceneId);
    state.playbackHoldSceneId = null;
    const nextSpan = heldIdx >= 0 ? spans[heldIdx + 1] : null;
    if (nextSpan) {
      clock.seek(nextSpan.startMs);
      state.playbackLastElapsedMs = nextSpan.startMs;
      resetFiredCuesFrom(nextSpan.startMs);
      selectScene(nextSpan.sceneId, { syncClock: false, syncAudio: false });
    }
  }
  if (clock.position() >= (state.timeline.durationMs || 0) && state.timeline.durationMs > 0) {
    clock.seek(0);
    state.playbackLastElapsedMs = 0;
    resetFiredCuesFrom(0);
    if (spans[0]) selectScene(spans[0].sceneId, { syncClock: false, syncAudio: false });
  }
  const startPos = clock.position();
  const activeSpan = sceneAtElapsed(startPos);
  if (activeSpan && activeSpan.sceneId !== state.selectedSceneId) {
    selectScene(activeSpan.sceneId, { syncClock: false, syncAudio: false });
  } else if (activeSpan && Math.abs(startPos - activeSpan.startMs) < 120) {
    // Re-trigger declarative visual animation when starting playback from scene start.
    renderPreview();
    triggerPreviewTransition(activeSpan.transition);
  }
  state.playbackAudio.lastError = null;
  clock.play();
  state.playbackLastElapsedMs = startPos;
  if (activeSpan) syncStudioSceneAudio(activeSpan.sceneId);
  triggerDueAudioCues(startPos - 1, startPos);
  if (ui.transportPlay) {
    ui.transportPlay.textContent = 'Playing…';
    ui.transportPlay.setAttribute('aria-pressed', 'true');
  }
  updatePlaybackStatus();
  startTicker();
}

function transportPause() {
  if (state.playbackOwner === 'rehearsal' && state.rehearsal.sessionId) {
    void controlRehearsal('pause');
    return;
  }
  stopLocalTransport({ resetClock: false, clearOwner: true });
}

function transportStop() {
  if (state.playbackOwner === 'rehearsal' || state.rehearsal.sessionId || state.rehearsal.starting) {
    void terminateRehearsal({ notifyServer: true, clearOwner: true });
  }
  stopLocalTransport({ resetClock: true, clearOwner: true });
  const first = (state.timeline?.scenes ?? [])[0];
  if (first && first.sceneId !== state.selectedSceneId) {
    selectScene(first.sceneId, { syncClock: false, syncAudio: false });
  }
  updatePlaybackStatus();
}

function transportStepScene(direction) {
  if (state.playbackOwner === 'rehearsal' && state.rehearsal.sessionId) {
    void controlRehearsal(direction > 0 ? 'next' : 'previous');
    return;
  }
  const spans = state.timeline?.scenes ?? [];
  if (spans.length === 0) return;
  const currentId = state.selectedSceneId ?? sceneAtElapsed(clock.position())?.sceneId;
  const index = Math.max(0, spans.findIndex((span) => span.sceneId === currentId));
  const target = spans[clamp(index + direction, 0, spans.length - 1)];
  if (!target) return;
  state.playbackHoldSceneId = null;
  clock.seek(target.startMs);
  state.playbackLastElapsedMs = target.startMs;
  resetFiredCuesFrom(target.startMs);
  updatePlayhead(target.startMs);
  const playing = state.playbackOwner === 'transport' && clock.isPlaying();
  selectScene(target.sceneId, { syncClock: false, syncAudio: playing });
  if (playing) triggerDueAudioCues(target.startMs - 1, target.startMs);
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
  // Isolate every loaded draft/revision: terminate any active or in-flight
  // rehearsal session and stop local transport & audio synchronously before
  // swapping manifest state.
  void terminateRehearsal({ notifyServer: true, clearOwner: true });
  stopLocalTransport({ resetClock: true, clearOwner: true });
  state.playbackOwner = 'none';
  if (state.autosaveTimer) {
    clearTimeout(state.autosaveTimer);
    state.autosaveTimer = null;
  }
  state.loadSequence += 1;
  state.draftSessionId += 1;
  state.editGeneration += 1;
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
  clearPendingWire();
  state.selectedEdgeId = null;
  if (state.composer.hudTimer) {
    clearTimeout(state.composer.hudTimer);
    state.composer.hudTimer = null;
  }
  state.composer.hudToast = null;
  state.composer.hudToastError = false;
  state.composer.compiled = null;
  state.composer.compiledGraphKey = graph ? JSON.stringify(graph) : null;
  state.composer.dragging = null;
  state.composer.panning = null;
  if (graph) {
    const viewport = graph.viewport && typeof graph.viewport === 'object' ? graph.viewport : null;
    state.composer.panX = Number.isFinite(viewport?.x) ? viewport.x : 24;
    state.composer.panY = Number.isFinite(viewport?.y) ? viewport.y : 24;
    state.composer.zoom = clamp(Number(viewport?.zoom) || 1, 0.12, 2.5);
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
  if (graph) fitComposerView();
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
  updatePlaybackStatus();
  if (ui.manifestTitle && document.activeElement !== ui.manifestTitle) {
    ui.manifestTitle.value = state.manifest?.title ?? '';
  }
  if (ui.manifestId && document.activeElement !== ui.manifestId) {
    ui.manifestId.value = state.manifest?.id ?? '';
  }
  if (ui.duplicateId && !ui.duplicateId.value && state.manifest?.id) ui.duplicateId.value = `${state.manifest.id}-remix`;
  if (ui.previewTitle) ui.previewTitle.tabIndex = -1;
}

async function loadDraft(draftId) {
  if (draftId !== state.draftId) {
    void terminateRehearsal({ notifyServer: true, clearOwner: true });
    stopLocalTransport({ resetClock: false, clearOwner: true });
  }
  const seq = state.loadSequence + 1;
  state.loadSequence = seq;
  say('Loading draft…');
  const response = await api(`/api/studio/drafts/${encodeURIComponent(draftId)}`);
  if (state.loadSequence !== seq) return;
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
  void terminateRehearsal({ notifyServer: true, clearOwner: true });
  stopLocalTransport({ resetClock: false, clearOwner: true });
  const seq = state.loadSequence + 1;
  state.loadSequence = seq;
  const response = await api('/api/studio/drafts/create', { method: 'POST', body: payload });
  if (state.loadSequence !== seq) return;
  if (!response.ok) {
    say(response.body?.error ?? 'Could not create draft.', true);
    return;
  }
  state.draftId = response.body.draft.draftId;
  await refreshDrafts(state.draftId);
  loadView(response.body.view);
  say(message ?? response.body.message ?? 'Created draft.');
}

async function saveDraftCore(targetDraftId, options = {}) {
  if (!targetDraftId || state.draftId !== targetDraftId || !state.manifest) return false;
  if (options.onlyIfDirty && !state.dirty) return true;
  if (state.autosaveTimer) {
    clearTimeout(state.autosaveTimer);
    state.autosaveTimer = null;
  }

  const sessionAtStart = state.draftSessionId;
  const sentGeneration = state.editGeneration;
  const sentManifest = cloneManifest(state.manifest);
  const sentRevision = state.revision;

  state.saving = true;
  try {
    const response = await api(`/api/studio/drafts/${targetDraftId}/save`, {
      method: 'POST',
      body: {
        manifest: sentManifest,
        expectedRevision: sentRevision,
        ...(options.label ? { label: options.label } : {}),
        ...(options.autosave ? { autosave: true } : {}),
      },
    });
    // Ignore late response if the user switched to a different draft while saving.
    if (state.draftId !== targetDraftId) return Boolean(response.ok);

    if (!response.ok) {
      markDirty(true, { bumpGeneration: false });
      updateComposerCompileStatus();
      if (response.status === 409) {
        say('Draft conflict: another window or tab changed this draft. Your local edits were preserved; reload before saving.', true);
      } else if (!options.quiet) {
        say(response.body?.error ?? 'Save failed.', true);
      }
      return false;
    }

    if (response.body.view.draft.revision >= state.revision) {
      state.revision = response.body.view.draft.revision;
    }
    state.lastSavedAt = Date.now();
    const returnedManifest = response.body.view?.manifest;

    const sameSession = state.draftSessionId === sessionAtStart;
    const exactMatch = sameSession ? state.editGeneration === sentGeneration : !state.dirty;

    // Only adopt server manifest and clear dirty if NO newer local edits occurred while saving!
    if (exactMatch) {
      if (returnedManifest) {
        state.manifest = cloneManifest(returnedManifest);
        if (state.manifest?.nodeGraph) {
          state.composer.compiled = state.manifest;
          state.composer.compiledGraphKey = JSON.stringify(state.manifest.nodeGraph);
        }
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
      updateComposerCompileStatus();
      if (ui.undo) ui.undo.disabled = false;
      if (ui.redo) ui.redo.disabled = false;
      if (!options.quiet) say(options.autosave ? 'Autosaved draft.' : 'Saved draft.');
      scheduleHistoryRefresh();
      return true;
    }

    // Newer local edits arrived during this save: preserve them, keep dirty, and reschedule save!
    markDirty(true, { bumpGeneration: false });
    updateComposerCompileStatus();
    if (ui.undo) ui.undo.disabled = false;
    if (ui.redo) ui.redo.disabled = false;
    scheduleAutosave(400);
    return options.requireExactGeneration ? false : true;
  } finally {
    state.saving = false;
  }
}

async function saveDraft(options = {}) {
  const targetDraftId = state.draftId;
  if (!targetDraftId || !state.manifest) return false;
  if (options.autosave && hasPendingMutations(targetDraftId)) {
    scheduleAutosave(400);
    return false;
  }
  return enqueueDraftMutation(targetDraftId, 'save', () => saveDraftCore(targetDraftId, options));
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
  const targetDraftId = state.draftId;
  if (!targetDraftId) return;
  return enqueueDraftMutation(targetDraftId, 'undo', async () => {
    if (state.draftId !== targetDraftId) return;
    if (state.dirty) await saveDraftCore(targetDraftId, { autosave: true, quiet: true });
    if (state.draftId !== targetDraftId) return;
    const response = await api(`/api/studio/drafts/${targetDraftId}/undo`, {
      method: 'POST',
      body: { expectedRevision: state.revision },
    });
    if (state.draftId !== targetDraftId) return;
    if (!response.ok) {
      say(response.body?.error ?? 'Undo unavailable.', true);
      return;
    }
    loadView(response.body.view);
    say('Undid the last draft edit.');
  });
}

async function redoDraft() {
  const targetDraftId = state.draftId;
  if (!targetDraftId) return;
  return enqueueDraftMutation(targetDraftId, 'redo', async () => {
    if (state.draftId !== targetDraftId) return;
    if (state.dirty) await saveDraftCore(targetDraftId, { autosave: true, quiet: true });
    if (state.draftId !== targetDraftId) return;
    const response = await api(`/api/studio/drafts/${targetDraftId}/redo`, {
      method: 'POST',
      body: { expectedRevision: state.revision },
    });
    if (state.draftId !== targetDraftId) return;
    if (!response.ok) {
      say(response.body?.error ?? 'Redo unavailable.', true);
      return;
    }
    loadView(response.body.view);
    say('Redid the last draft edit.');
  });
}

// --- validation, export, publish, duplicate -------------------------------

async function validateDraft() {
  const targetDraftId = state.draftId;
  if (!targetDraftId) return;
  return enqueueDraftMutation(targetDraftId, 'validate', async () => {
    if (state.draftId !== targetDraftId) return;
    if (state.dirty) await saveDraftCore(targetDraftId, { autosave: true, quiet: true });
    if (state.draftId !== targetDraftId) return;
    const response = await api(`/api/studio/drafts/${targetDraftId}/validate`);
    if (state.draftId !== targetDraftId) return;
    const result = response.body?.result;
    if (!result) {
      say(response.body?.error ?? 'Validation failed.', true);
      return;
    }
    renderFindings([...(result.findings ?? []), ...(result.studioFindings ?? [])]);
    if (response.ok) say('Draft validates cleanly and is ready to publish or export.');
    else say(`Validation found ${(result.findings?.length ?? 0) + (result.studioFindings?.length ?? 0)} issue(s).`, true);
  });
}

async function exportDraft() {
  const targetDraftId = state.draftId;
  if (!targetDraftId) return false;
  const includePrivate = ui.exportPrivate?.checked ? '1' : '0';
  return enqueueDraftMutation(targetDraftId, 'export', async () => {
    if (state.draftId !== targetDraftId) return false;
    if (state.dirty) {
      const saved = await saveDraftCore(targetDraftId, { quiet: true });
      if (!saved) return false;
    }
    if (state.draftId !== targetDraftId) return false;
    say('Building portable .stagemind cartridge…');
    try {
      const response = await fetch(`/api/studio/export?id=${encodeURIComponent(targetDraftId)}&includePrivate=${includePrivate}`, { cache: 'no-store' });
      if (state.draftId !== targetDraftId) return response.ok;
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        renderFindings(body.findings ?? []);
        say(body.error ?? body.findings?.map((finding) => `${finding.code}: ${finding.message}`).join('; ') ?? 'Export refused.', true);
        return false;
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
      return true;
    } catch (error) {
      say(`Export failed: ${error?.message ?? error}`, true);
      return false;
    }
  });
}

async function publishDraft() {
  const targetDraftId = state.draftId;
  if (!targetDraftId) return false;
  return enqueueDraftMutation(targetDraftId, 'publish', async () => {
    if (state.draftId !== targetDraftId) return false;
    if (state.dirty) {
      const saved = await saveDraftCore(targetDraftId, { quiet: true });
      if (!saved) return false;
    }
    if (state.draftId !== targetDraftId) return false;
    const send = async (payload) => api(`/api/studio/drafts/${targetDraftId}/publish`, {
      method: 'POST',
      body: { expectedRevision: state.revision, ...payload },
    });
    let response = await send({});
    if (state.draftId !== targetDraftId) return Boolean(response.ok);
    if (!response.ok && response.status === 409 && response.body?.findings?.some((finding) => finding.code === 'conflict.exists')) {
      const confirmed = typeof window.confirm === 'function' ? window.confirm(`Production ${state.manifest.id} exists. Replace it with a staged backup?`) : false;
      if (confirmed) response = await send({ confirmReplace: true });
    }
    if (state.draftId !== targetDraftId) return Boolean(response.ok);
    if (!response.ok) {
      renderFindings(response.body?.findings ?? []);
      say(response.body?.findings?.map((finding) => `${finding.code}: ${finding.message}`).join('; ') ?? response.body?.error ?? 'Publish refused.', true);
      return false;
    }
    if (response.body?.draft) {
      state.manifest = cloneManifest(response.body.draft.manifest);
      state.revision = response.body.draft.revision;
      state.dirty = false;
      markDirty(false);
      renderAll();
    }
    await refreshDrafts(targetDraftId);
    say(response.body.message ?? 'Published revision. The live stage was not activated.');
    scheduleHistoryRefresh();
    return true;
  });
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

function mergeServerAssetsIntoLocalManifest(localManifest, serverManifest) {
  const merged = cloneManifest(localManifest);
  merged.media = cloneManifest(serverManifest?.media ?? merged.media ?? []);
  merged.references = cloneManifest(serverManifest?.references ?? merged.references ?? []);
  if (serverManifest?.audio) {
    merged.audio = merged.audio && typeof merged.audio === 'object' ? merged.audio : {};
    merged.audio.assets = cloneManifest(serverManifest.audio.assets ?? []);
  }
  return merged;
}

async function refreshAssets(expectedDraftId = state.draftId) {
  if (!expectedDraftId) return;
  const response = await api(`/api/studio/drafts/${expectedDraftId}/assets`);
  if (!response.ok || state.draftId !== expectedDraftId) return;
  state.assetReport = response.body;
  renderAssetReport();
  if (ui.sceneNarrationAudio) renderInspector();
}

async function refreshHistory(expectedDraftId = state.draftId) {
  if (!expectedDraftId) return;
  const response = await api(`/api/studio/drafts/${expectedDraftId}/history`);
  if (!response.ok || state.draftId !== expectedDraftId) return;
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
    restore.addEventListener('click', () => {
      const targetDraftId = state.draftId;
      if (!targetDraftId) return;
      void enqueueDraftMutation(targetDraftId, 'restore', async () => {
        if (state.draftId !== targetDraftId) return;
        if (state.dirty) await saveDraftCore(targetDraftId, { autosave: true, quiet: true });
        if (state.draftId !== targetDraftId) return;
        const response = await api(`/api/studio/drafts/${targetDraftId}/restore`, {
          method: 'POST',
          body: { entryId: entry.id, expectedRevision: state.revision },
        });
        if (state.draftId !== targetDraftId) return;
        if (!response.ok) {
          say(response.body?.error ?? 'Restore failed.', true);
          return;
        }
        loadView(response.body.view);
        say(`Restored history snapshot: ${entry.label}.`);
      });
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
    remove.addEventListener('click', () => {
      const targetDraftId = state.draftId;
      if (!targetDraftId) return;
      if (state.autosaveTimer) {
        clearTimeout(state.autosaveTimer);
        state.autosaveTimer = null;
      }
      state.importingAssets += 1;
      void enqueueDraftMutation(targetDraftId, 'asset-delete', async () => {
        try {
          const onSameDraftBefore = state.draftId === targetDraftId;
          const sessionAtStart = state.draftSessionId;
          const hadDirty = onSameDraftBefore ? state.dirty : false;
          const genBefore = state.editGeneration;
          const response = await api(`/api/studio/drafts/${targetDraftId}/assets?path=${encodeURIComponent(asset.path)}&detach=${asset.declared ? '1' : '0'}`, { method: 'DELETE' });
          if (state.draftId !== targetDraftId) return Boolean(response.ok);
          if (!response.ok) {
            say(response.body?.error ?? 'Could not remove asset.', true);
            return false;
          }
          const view = await api(`/api/studio/drafts/${targetDraftId}`);
          if (state.draftId !== targetDraftId) return true;
          if (view.ok && view.body?.view) {
            const serverView = view.body.view;
            const sameSession = state.draftSessionId === sessionAtStart;
            const hasUnsaved = sameSession
              ? (hadDirty || state.dirty || state.editGeneration !== genBefore)
              : state.dirty;
            if (hasUnsaved) {
              if (serverView.draft.revision >= state.revision) state.revision = serverView.draft.revision;
              state.manifest = mergeServerAssetsIntoLocalManifest(state.manifest, serverView.manifest);
              markDirty(true, { bumpGeneration: false });
              renderAll();
            } else {
              const currentWs = state.workspace;
              loadView(serverView);
              if (currentWs !== state.workspace) setWorkspace(currentWs);
            }
          }
          await refreshAssets(targetDraftId);
          say(`Removed ${asset.path}.`);
          return true;
        } finally {
          state.importingAssets = Math.max(0, state.importingAssets - 1);
          if (state.dirty && state.draftId === targetDraftId) scheduleAutosave();
        }
      });
    });
    actions.appendChild(remove);
    card.appendChild(actions);
    ui.assetList.appendChild(card);
  }
}

async function importAssetCore(targetDraftId, { fileName, buffer, params }) {
  // Flush cleanable edits to the originating draft before upload if still active & dirty.
  if (state.draftId === targetDraftId && state.dirty) {
    await saveDraftCore(targetDraftId, { autosave: true, quiet: true });
  }

  const onTargetBeforeUpload = state.draftId === targetDraftId;
  const sessionAtStart = state.draftSessionId;
  const hadDirtyBeforeUpload = onTargetBeforeUpload ? state.dirty : false;
  const generationBeforeUpload = state.editGeneration;

  if (state.draftId === targetDraftId) say(`Importing ${fileName}…`);
  const response = await api(`/api/studio/drafts/${targetDraftId}/assets?${params.toString()}`, { method: 'POST', body: buffer });

  // Never allow a late upload response to mutate or hijack a different active draft!
  if (state.draftId !== targetDraftId) {
    if (response.ok) {
      void refreshDrafts(state.draftId);
      say(`Imported ${fileName} into draft ${targetDraftId}; current draft unchanged.`);
    }
    return Boolean(response.ok);
  }

  if (!response.ok) {
    say(response.body?.error ?? 'Asset import refused.', true);
    return false;
  }

  if (response.body.view) {
    const serverView = response.body.view;
    const sameSession = state.draftSessionId === sessionAtStart;
    const hasUnsavedLocalChanges = sameSession
      ? (hadDirtyBeforeUpload || state.dirty || state.editGeneration !== generationBeforeUpload)
      : state.dirty;
    if (hasUnsavedLocalChanges) {
      // Preserve ALL live unsaved local edits (incomplete graph, newer graph edits, title/ID/scenes/AI)
      // and merge only the server's updated asset declarations + revision.
      const currentWs = state.workspace;
      if (serverView.draft.revision >= state.revision) state.revision = serverView.draft.revision;
      state.manifest = mergeServerAssetsIntoLocalManifest(state.manifest, serverView.manifest);
      markDirty(true, { bumpGeneration: false });
      renderAll();
      if (currentWs !== state.workspace) setWorkspace(currentWs);
    } else {
      const currentWs = state.workspace;
      loadView(serverView);
      if (currentWs !== state.workspace) setWorkspace(currentWs);
    }
  }
  await refreshAssets(targetDraftId);
  if (state.draftId === targetDraftId) {
    say(response.body.message ?? `Imported ${fileName}.`);
  }
  return true;
}

async function importSelectedAsset() {
  const file = ui.assetFile?.files?.[0];
  if (!file) {
    say('Choose a local asset file first.', true);
    return false;
  }
  const targetDraftId = state.draftId;
  if (!targetDraftId) {
    say('Load or create a draft before importing assets.', true);
    return false;
  }
  const params = new URLSearchParams({ filename: file.name });
  if (ui.assetKind?.value) params.set('kind', ui.assetKind.value);
  if (ui.assetLabel?.value?.trim()) params.set('label', ui.assetLabel.value.trim());
  if (ui.assetAudioKind?.value) params.set('audioKind', ui.assetAudioKind.value);

  if (state.autosaveTimer) {
    clearTimeout(state.autosaveTimer);
    state.autosaveTimer = null;
  }
  // Read file bytes upfront so switching/re-selecting the file input never corrupts queued uploads.
  const buffer = await file.arrayBuffer();
  const fileName = file.name;
  state.importingAssets += 1;

  return enqueueDraftMutation(targetDraftId, 'asset-import', async () => {
    try {
      return await importAssetCore(targetDraftId, { fileName, buffer, params });
    } finally {
      state.importingAssets = Math.max(0, state.importingAssets - 1);
      if (state.dirty && state.draftId === targetDraftId) scheduleAutosave();
    }
  });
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

function resetRehearsalUi() {
  if (ui.rehearsalClock) ui.rehearsalClock.textContent = formatClock(0);
  if (ui.rehearsalDuration) ui.rehearsalDuration.textContent = `/ ${formatClock(state.timeline?.durationMs ?? 0)}`;
  if (ui.rehearsalProgress) ui.rehearsalProgress.style.width = '0%';
  if (ui.rehearsalScene) ui.rehearsalScene.textContent = 'No active rehearsal.';
  if (ui.rehearsalNotes) ui.rehearsalNotes.textContent = 'Start a rehearsal to view presenter notes.';
  if (ui.rehearsalUpcoming) {
    ui.rehearsalUpcoming.replaceChildren(el('li', 'studio-empty', 'No upcoming cues.'));
  }
  if (ui.rehearsalLog) ui.rehearsalLog.replaceChildren();
  if (ui.rehearsalAiOutput) ui.rehearsalAiOutput.textContent = '';
}

function sendRehearsalStop(sessionId, { keepalive = false } = {}) {
  if (!sessionId) return Promise.resolve();
  if (keepalive && typeof fetch === 'function') {
    return fetch('/api/studio/rehearsal/stop', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId }),
      keepalive: true,
    }).catch(() => undefined);
  }
  return api('/api/studio/rehearsal/stop', { method: 'POST', body: { sessionId } }).catch(() => undefined);
}

function terminateRehearsal({ notifyServer = true, keepalive = false, clearOwner = true } = {}) {
  const previousSessionId = state.rehearsal.sessionId;
  // Synchronously invalidate all in-flight start/poll/control/ai requests and
  // clear local rehearsal state before any async server cleanup.
  state.rehearsal.generation += 1;
  stopRehearsalPolling();
  state.rehearsal.sessionId = null;
  state.rehearsal.draftId = null;
  state.rehearsal.draftSessionId = 0;
  state.rehearsal.starting = false;
  state.rehearsal.snapshot = null;
  state.rehearsal.appliedSeq = 0;
  state.rehearsal.appliedControlSeq = 0;
  stopStudioAudio({ resetPlayed: true });
  state.playbackAudio.rehearsalPlayedSeq = 0;
  state.playbackAudio.rehearsalSceneId = null;
  if (clearOwner && state.playbackOwner === 'rehearsal') {
    state.playbackOwner = 'none';
  }
  resetRehearsalUi();
  updatePlaybackStatus();
  if (notifyServer && previousSessionId) {
    return sendRehearsalStop(previousSessionId, { keepalive });
  }
  return Promise.resolve();
}

function isRehearsalContextCurrent({ generation, sessionId, draftId, draftSessionId }) {
  return (
    state.playbackOwner === 'rehearsal' &&
    state.rehearsal.generation === generation &&
    state.rehearsal.sessionId === sessionId &&
    state.rehearsal.draftId === draftId &&
    state.rehearsal.draftSessionId === draftSessionId &&
    state.draftId === draftId &&
    state.draftSessionId === draftSessionId
  );
}

function isSnapshotMatchingContext(snapshot, { sessionId, draftId }) {
  return Boolean(snapshot && snapshot.id === sessionId && snapshot.draftId === draftId);
}

async function refreshRehearsalSnapshot() {
  if (!state.rehearsal.sessionId || state.playbackOwner !== 'rehearsal') return;
  const ctx = {
    generation: state.rehearsal.generation,
    sessionId: state.rehearsal.sessionId,
    draftId: state.rehearsal.draftId,
    draftSessionId: state.rehearsal.draftSessionId,
  };
  const pollId = ++state.rehearsal.pollSeq;
  const controlSeqAtStart = state.rehearsal.controlSeq;
  const response = await api(`/api/studio/rehearsal?sessionId=${encodeURIComponent(ctx.sessionId)}`);
  if (!response.ok) return;
  if (!isRehearsalContextCurrent(ctx)) return;
  if (state.rehearsal.controlSeq !== controlSeqAtStart) return;
  if (pollId < state.rehearsal.appliedSeq) return;
  const snapshot = response.body?.snapshot;
  if (!isSnapshotMatchingContext(snapshot, ctx)) return;
  state.rehearsal.appliedSeq = pollId;
  state.rehearsal.snapshot = snapshot;
  renderRehearsal();
}

function syncRehearsalPreviewAndAudio(snapshot) {
  if (!snapshot || state.playbackOwner !== 'rehearsal') return;
  if (snapshot.id !== state.rehearsal.sessionId || snapshot.draftId !== state.draftId) return;
  const pa = state.playbackAudio;
  const sceneId = snapshot.sceneId;
  if (sceneId && sceneId !== state.selectedSceneId) {
    selectScene(sceneId, { syncClock: false, syncAudio: false, transition: true, fromRehearsal: true });
  }
  updatePlayhead(snapshot.elapsedMs ?? 0);

  if (!snapshot.playing) {
    // Pause or rehearsal completion must silence EVERY playing audio element
    // (bed, narration, sfx, timed music/narration cues) and mark existing log
    // entries seen so resume does not replay old cues.
    if (pa.activeElements.size > 0 || pa.bedAudio || pa.narrationAudio || pa.activeSfx.length > 0) {
      stopStudioAudio({ clearError: false });
    }
    pa.rehearsalSceneId = null;
    for (const entry of snapshot.log ?? []) {
      if (entry.seq > pa.rehearsalPlayedSeq) pa.rehearsalPlayedSeq = entry.seq;
    }
    updatePlaybackStatus();
    return;
  }

  if (sceneId && pa.rehearsalSceneId !== sceneId) {
    pa.rehearsalSceneId = sceneId;
    syncStudioSceneAudio(sceneId);
  } else if (pa.bedAudio && pa.bedAudio.paused) {
    resumeStudioAudioElement(pa.bedAudio);
  }

  const timelineClips = (state.timeline?.tracks ?? []).flatMap((track) => track.clips ?? []);
  for (const entry of snapshot.log ?? []) {
    if (entry.seq <= pa.rehearsalPlayedSeq) continue;
    pa.rehearsalPlayedSeq = entry.seq;
    if (entry.type !== 'cue' || !entry.cueId) continue;
    const clip = timelineClips.find((c) => c.id === entry.cueId);
    if (!clip) continue;
    if (clip.kind !== 'sfx' && clip.kind !== 'music' && clip.kind !== 'narration') continue;
    executeAudioCue(clip, {
      id: `rehearsal:${entry.seq}:${clip.id}`,
      kind: clip.kind,
      label: clip.label ?? entry.label ?? clip.id,
      atMs: entry.elapsedMs ?? snapshot.elapsedMs ?? 0,
    });
  }
  updatePlaybackStatus();
}

function renderRehearsal() {
  const snapshot = state.rehearsal.snapshot;
  if (!snapshot || !state.rehearsal.sessionId || state.playbackOwner !== 'rehearsal') return;
  if (snapshot.id !== state.rehearsal.sessionId || snapshot.draftId !== state.draftId) return;
  syncRehearsalPreviewAndAudio(snapshot);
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
  // Exclusive playback ownership: synchronously stop local transport AND any
  // previous/in-flight rehearsal before issuing a new rehearsal start.
  stopLocalTransport({ resetClock: false, clearOwner: true });
  void terminateRehearsal({ notifyServer: true, clearOwner: true });

  state.playbackOwner = 'rehearsal';
  state.rehearsal.starting = true;
  const startGeneration = state.rehearsal.generation;
  const startDraftId = state.draftId;
  const startDraftSessionId = state.draftSessionId;

  const isStartStillValid = () =>
    state.playbackOwner === 'rehearsal' &&
    state.rehearsal.generation === startGeneration &&
    state.draftId === startDraftId &&
    state.draftSessionId === startDraftSessionId;

  if (state.dirty) {
    await saveDraft({ autosave: true, quiet: true });
    if (!isStartStillValid()) return;
  }

  const response = await api('/api/studio/rehearsal/start', {
    method: 'POST',
    body: {
      draftId: startDraftId,
      mode: ui.rehearsalMode?.value === 'timed' ? 'timed' : 'manual',
      ...(currentScene() ? { sceneId: currentScene().id } : {}),
    },
  });

  if (!isStartStillValid()) {
    // Discard stale start response and clean up the orphaned server session.
    if (response.ok && response.body?.sessionId) {
      void sendRehearsalStop(response.body.sessionId);
    }
    return;
  }

  state.rehearsal.starting = false;
  if (!response.ok || response.body?.snapshot?.draftId !== startDraftId) {
    if (response.ok && response.body?.sessionId) {
      void sendRehearsalStop(response.body.sessionId);
    }
    if (state.playbackOwner === 'rehearsal') state.playbackOwner = 'none';
    updatePlaybackStatus();
    say(response.body?.error ?? 'Could not start rehearsal.', true);
    return;
  }

  state.rehearsal.sessionId = response.body.sessionId;
  state.rehearsal.draftId = startDraftId;
  state.rehearsal.draftSessionId = startDraftSessionId;
  state.rehearsal.appliedSeq = 0;
  state.rehearsal.appliedControlSeq = 0;
  state.rehearsal.snapshot = response.body.snapshot;
  stopStudioAudio({ resetPlayed: true });
  state.playbackAudio.rehearsalPlayedSeq = 0;
  state.playbackAudio.rehearsalSceneId = null;
  renderRehearsal();
  stopRehearsalPolling();
  state.rehearsal.pollTimer = setInterval(() => void refreshRehearsalSnapshot(), 150);
  say('Rehearsal started in isolation. The live audience stage is untouched.');
}

async function controlRehearsal(action, extra = {}) {
  if (!state.rehearsal.sessionId || state.playbackOwner !== 'rehearsal') {
    say('Start a rehearsal first.', true);
    return;
  }
  const ctx = {
    generation: state.rehearsal.generation,
    sessionId: state.rehearsal.sessionId,
    draftId: state.rehearsal.draftId,
    draftSessionId: state.rehearsal.draftSessionId,
  };
  const reqSeq = ++state.rehearsal.controlSeq;
  // Silence local audio immediately on pause/stop/seek/reset so nothing keeps
  // playing while the server control request is in flight.
  if (action === 'pause' || action === 'stop') {
    stopStudioAudio({ clearError: false });
    state.playbackAudio.rehearsalSceneId = null;
  } else if (action === 'seek' || action === 'reset') {
    stopStudioAudio({ clearError: false });
    state.playbackAudio.rehearsalSceneId = null;
  }
  const response = await api('/api/studio/rehearsal/control', {
    method: 'POST',
    body: { sessionId: ctx.sessionId, action, ...extra },
  });
  if (!isRehearsalContextCurrent(ctx)) return;
  if (reqSeq < state.rehearsal.appliedControlSeq) return;
  if (!response.ok) {
    say(response.body?.error ?? 'Rehearsal control failed.', true);
    return;
  }
  const snapshot = response.body?.snapshot;
  if (!isSnapshotMatchingContext(snapshot, ctx)) return;
  state.rehearsal.appliedControlSeq = reqSeq;
  state.rehearsal.appliedSeq = Math.max(state.rehearsal.appliedSeq, state.rehearsal.pollSeq);
  if (action === 'pause' || action === 'stop') {
    stopStudioAudio({ clearError: false });
    state.playbackAudio.rehearsalSceneId = null;
  } else if (action === 'seek' || action === 'reset') {
    stopStudioAudio({ clearError: false });
    state.playbackAudio.rehearsalSceneId = null;
    for (const entry of snapshot.log ?? []) {
      if (entry.seq > state.playbackAudio.rehearsalPlayedSeq) {
        state.playbackAudio.rehearsalPlayedSeq = entry.seq;
      }
    }
  }
  state.rehearsal.snapshot = snapshot;
  renderRehearsal();
}

async function stopRehearsal() {
  const stopPromise = terminateRehearsal({ notifyServer: true, clearOwner: true });
  say('Rehearsal ended. Live stage was never touched.');
  await stopPromise;
}

async function runRehearsalAi() {
  if (!state.rehearsal.sessionId || state.playbackOwner !== 'rehearsal') {
    say('Start a rehearsal first.', true);
    return;
  }
  const ctx = {
    generation: state.rehearsal.generation,
    sessionId: state.rehearsal.sessionId,
    draftId: state.rehearsal.draftId,
    draftSessionId: state.rehearsal.draftSessionId,
  };
  const reqSeq = ++state.rehearsal.controlSeq;
  const prompt = ui.rehearsalAiPrompt?.value ?? '';
  const response = await api('/api/studio/rehearsal/ai', {
    method: 'POST',
    body: { sessionId: ctx.sessionId, ...(prompt ? { prompt } : {}) },
  });
  if (!isRehearsalContextCurrent(ctx)) return;
  if (reqSeq < state.rehearsal.appliedControlSeq) return;
  if (!response.ok) {
    say(response.body?.error ?? 'Simulated AI interaction failed.', true);
    return;
  }
  const snapshot = response.body?.snapshot;
  if (!isSnapshotMatchingContext(snapshot, ctx)) return;
  state.rehearsal.appliedControlSeq = reqSeq;
  state.rehearsal.appliedSeq = Math.max(state.rehearsal.appliedSeq, state.rehearsal.pollSeq);
  if (ui.rehearsalAiOutput) ui.rehearsalAiOutput.textContent = JSON.stringify(response.body.result, null, 2);
  state.rehearsal.snapshot = snapshot;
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

function createStarterNodeGraph() {
  if (!state.manifest) return;
  const graph = starterGraph();
  state.selectedNodeId = 'scene-1';
  state.selectedEdgeId = null;
  clearPendingWire();
  state.composer.panX = graph.viewport?.x ?? 24;
  state.composer.panY = graph.viewport?.y ?? 24;
  state.composer.zoom = graph.viewport?.zoom ?? 1;
  commitGraph(graph);
  setWorkspace('composer');
  fitComposerView();
  say('Created an explicit node graph for this draft. Existing non-graph drafts are never migrated automatically.');
  showComposerHudToast('Starter graph ready! Edit nodes, add scenes, then click Validate & preview and Compile & save.', false, 5000);
}

function bindComposerControls() {
  ui.workspaceCartridge?.addEventListener('click', () => setWorkspace('cartridge'));
  ui.workspaceComposer?.addEventListener('click', () => setWorkspace('composer'));
  ui.openComposer?.addEventListener('click', () => setWorkspace('composer'));
  ui.composerCreateGraph?.addEventListener('click', createStarterNodeGraph);
  ui.composerCreateGraphCta?.addEventListener('click', createStarterNodeGraph);
  ui.composerValidate?.addEventListener('click', () => void validateComposerGraph());
  ui.composerCompile?.addEventListener('click', () => void compileComposerGraph());
  ui.composerCompileStatus?.addEventListener('click', () => {
    const graph = currentGraph();
    if (!graph) {
      createStarterNodeGraph();
      return;
    }
    const findings = allComposerFindings();
    if (findings.length > 0) {
      const firstNode = findings.find((entry) => entry.nodeId)?.nodeId;
      if (firstNode) selectComposerNode(firstNode, { focus: true, forceFocus: true });
      ui.composerValidationPanel?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
      return;
    }
    if (!state.composer.validated) void validateComposerGraph();
    else if (state.dirty) void compileComposerGraph();
  });
  ui.composerTidy?.addEventListener('click', () => {
    const graph = currentGraph();
    if (!graph) return;
    clearPendingWire();
    commitGraph(autoLayoutGraph(graph, { mode: 'row' }));
    fitComposerView();
    say('Tidied graph layout (editor positions only; scene order is unchanged).');
    showComposerHudToast('Tidied node layout and fit graph to view.');
  });
  ui.composerTidyGrid?.addEventListener('click', tidyComposerGrid);
  ui.composerFit?.addEventListener('click', () => fitComposerView());
  ui.composerFocusSelected?.addEventListener('click', () => {
    if (state.selectedNodeId) focusComposerNode(state.selectedNodeId, { force: true });
  });
  ui.composerZoomIn?.addEventListener('click', () => zoomComposerBy(1.18));
  ui.composerZoomOut?.addEventListener('click', () => zoomComposerBy(1 / 1.18));
  ui.composerZoomReset?.addEventListener('click', resetComposerZoom);
  ui.composerMinimapToggle?.addEventListener('click', () => {
    state.composer.minimapVisible = !state.composer.minimapVisible;
    renderComposerMinimap();
  });
  ui.composerFullscreen?.addEventListener('click', () => toggleComposerFullscreen());
  ui.composerFsTidyGrid?.addEventListener('click', tidyComposerGrid);
  ui.composerFsFit?.addEventListener('click', () => fitComposerView());
  ui.composerFsCenter?.addEventListener('click', () => {
    if (state.selectedNodeId) focusComposerNode(state.selectedNodeId, { force: true });
  });
  ui.composerFsZoomIn?.addEventListener('click', () => zoomComposerBy(1.18));
  ui.composerFsZoomOut?.addEventListener('click', () => zoomComposerBy(1 / 1.18));
  ui.composerFsZoomReset?.addEventListener('click', resetComposerZoom);
  ui.composerFsExit?.addEventListener('click', () => toggleComposerFullscreen(false));
  ui.composerMinimap?.addEventListener('pointerdown', (event) => {
    if (event.button !== undefined && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    jumpComposerFromMinimap(event.clientX, event.clientY);
    const move = (moveEvent) => jumpComposerFromMinimap(moveEvent.clientX, moveEvent.clientY);
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  });
  ui.composerNodeFilter?.addEventListener('input', () => {
    state.composer.nodeFilter = ui.composerNodeFilter.value;
    renderComposerNodeList();
  });
  ui.composerDisconnectSelectedEdge?.addEventListener('click', () => {
    const graph = currentGraph();
    const edge = selectedGraphEdge();
    if (!graph || !edge) return;
    state.selectedEdgeId = null;
    clearPendingWire();
    commitGraph(disconnectGraphEdge(graph, edge.id));
    say(`Disconnected wire ${edge.from.nodeId}.${edge.from.portId} → ${edge.to.nodeId}.${edge.to.portId}.`);
    showComposerHudToast(`Disconnected wire.`);
  });
  ui.composerCancelWire?.addEventListener('click', () => {
    clearPendingWire();
    renderComposer({ preserveInspector: true });
    say('Cancelled wiring.');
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
    state.selectedEdgeId = null;
    clearPendingWire();
    commitGraph(deleteGraphNode(graph, removed));
    say(`Deleted node ${removed}.`);
    showComposerHudToast(`Deleted node ${removed}.`);
  });
  ui.composerDisconnectNode?.addEventListener('click', () => {
    const graph = currentGraph();
    if (!graph || !state.selectedNodeId) return;
    const id = state.selectedNodeId;
    state.selectedEdgeId = null;
    clearPendingWire();
    commitGraph(disconnectGraphNodeEdges(graph, id));
    say(`Disconnected all edges for node ${id}.`);
    showComposerHudToast(`Disconnected all wires on ${id}.`);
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
      showComposerHudToast(result.error ?? 'Connection refused.', true, 4500);
      return;
    }
    clearPendingWire();
    state.selectedEdgeId = result.edge?.id ?? null;
    commitGraph(result.graph);
    say(`Connected ${fromNode}.${fromPort} to ${toNode}.${toPort}.`);
    showComposerHudToast(`Connected ${fromNode}.${fromPort} → ${toNode}.${toPort}.`);
  });
  ui.composerConnectFromNode?.addEventListener('change', () => renderComposerConnectControls());
  ui.composerConnectToNode?.addEventListener('change', () => renderComposerConnectControls());
  ui.composerCanvas?.addEventListener('pointermove', (event) => {
    if (!state.composer.pendingPort || !ui.composerCanvas) return;
    const rect = ui.composerCanvas.getBoundingClientRect();
    state.composer.rubberBand = {
      x: (event.clientX - rect.left - state.composer.panX) / state.composer.zoom,
      y: (event.clientY - rect.top - state.composer.panY) / state.composer.zoom,
    };
    renderComposerEdgesSvg();
  });
  ui.composerCanvas?.addEventListener('mousedown', (event) => {
    // Suppress browser middle-click autoscroll so middle-mouse drag pans cleanly.
    if (event.button === 1) event.preventDefault();
  });
  ui.composerCanvas?.addEventListener('pointerdown', (event) => {
    const isMiddle = event.button === 1;
    const isLeft = event.button === undefined || event.button === 0;
    if (!isMiddle && !isLeft) return;
    if (!currentGraph()) return;
    if (event.target?.closest?.('.composer-minimap')) return;
    if (!isMiddle && !state.composer.spacePressed) {
      if (event.target?.closest?.('.composer-node') || event.target?.closest?.('.composer-edge-hit') || event.target?.closest?.('.composer-canvas-hud')) return;
    }
    if (isMiddle || state.composer.spacePressed) event.preventDefault();
    if (!isMiddle && (state.selectedEdgeId || state.composer.pendingPort)) {
      state.selectedEdgeId = null;
      clearPendingWire();
      renderComposer({ preserveInspector: true });
    }
    ui.composerCanvas.classList.add('is-panning');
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
      ui.composerCanvas?.classList.remove('is-panning');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  });
  ui.composerCanvas?.addEventListener('wheel', (event) => {
    if (!currentGraph()) return;
    event.preventDefault();
    const dx = Number(event.deltaX) || 0;
    const dy = Number(event.deltaY) || 0;
    if (event.ctrlKey || event.metaKey) {
      // Trackpad pinch-to-zoom (smooth exponential scaling anchored at pointer)
      const factor = clamp(Math.exp(-dy * 0.01), 0.72, 1.38);
      zoomComposerBy(factor, event.clientX, event.clientY);
      return;
    }
    if (event.shiftKey) {
      state.composer.panX -= (dx || dy);
      applyComposerViewport();
      return;
    }
    // Trackpad two-finger horizontal/diagonal scroll pans cleanly without stealing vertical wheel zoom
    if (Math.abs(dx) > 0 && Math.abs(dx) >= Math.abs(dy) * 0.4) {
      state.composer.panX -= dx;
      state.composer.panY -= dy;
      applyComposerViewport();
      return;
    }
    if (dy !== 0) {
      // Normal mouse wheel zooms directly toward the pointer.
      const stepFactor = Math.abs(dy) < 40 ? clamp(Math.exp(-dy * 0.008), 0.82, 1.22) : (dy < 0 ? 1.14 : 1 / 1.14);
      zoomComposerBy(stepFactor, event.clientX, event.clientY);
    }
  }, { passive: false });
  ui.composerCanvas?.addEventListener('keyup', (event) => {
    if (event.code === 'Space') state.composer.spacePressed = false;
  });
  ui.composerCanvas?.addEventListener('keydown', (event) => {
    const target = event.target;
    const tag = String(target?.tagName ?? '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return;
    const graph = currentGraph();
    if (!graph) return;
    const node = selectedGraphNode();
    if (event.code === 'Space') {
      event.preventDefault();
      state.composer.spacePressed = true;
      return;
    }
    if (event.key === 'Escape') {
      if (state.composer.fullscreen) {
        toggleComposerFullscreen(false);
        return;
      }
      clearPendingWire();
      state.selectedEdgeId = null;
      renderComposer({ preserveInspector: true });
      return;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      const edge = selectedGraphEdge();
      if (edge) {
        event.preventDefault();
        state.selectedEdgeId = null;
        clearPendingWire();
        commitGraph(disconnectGraphEdge(graph, edge.id));
        say(`Disconnected wire ${edge.from.nodeId}.${edge.from.portId} → ${edge.to.nodeId}.${edge.to.portId}.`);
        showComposerHudToast('Disconnected wire.');
        return;
      }
      if (!node) return;
      event.preventDefault();
      const removed = node.id;
      state.selectedNodeId = null;
      clearPendingWire();
      commitGraph(deleteGraphNode(graph, removed));
      say(`Deleted node ${removed}.`);
      showComposerHudToast(`Deleted node ${removed}.`);
      return;
    }
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      zoomComposerBy(1.18);
      return;
    }
    if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      zoomComposerBy(1 / 1.18);
      return;
    }
    if (event.key === '0') {
      event.preventDefault();
      resetComposerZoom();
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

// --- Contextual Help & Optional First-Run Guided Tour (Mission 030) --------

const STUDIO_TOUR_STORAGE_KEY = 'stagemind.studio.tour.v1';

const STUDIO_TOUR_STEPS = [
  {
    title: '1. Isolated local drafts',
    body: 'Switch drafts, start a new show, or edit Show title & Production ID here. Every edit stays inside an isolated Studio draft — your live audience Stage is never touched.',
    target: () => document.querySelector('.studio-header-controls'),
    prepare: () => {},
  },
  {
    title: '2. Cartridge workspace & Node Composer',
    body: 'Build shows either with scenes + timeline in Cartridge workspace, or visually with typed nodes in Node Composer. Toggle between them anytime.',
    target: () => ui.workspaceComposer,
    prepare: () => {},
  },
  {
    title: '3. Colored typed ports & wires',
    body: 'Match port colors: Flow (amber) orders Start → Scene → End, Visual (cyan) attaches SVG visuals, World (violet) attaches Living Worlds, and Audio (green) attaches local sound cues. Click or drag ports to wire; click any wire to disconnect.',
    target: () => ui.composerCanvas,
    prepare: () => setWorkspace('composer'),
  },
  {
    title: '4. Validate, preview & compile status',
    body: 'Use Validate & preview to inspect findings and preview visuals offline, then click Compile & save. The status pill always shows whether your graph is compiled, valid, or needs fixes.',
    target: () => ui.composerCompileStatus ?? ui.composerCompile,
    prepare: () => setWorkspace('composer'),
  },
  {
    title: '5. Export, publish & safe performance',
    body: 'Export a portable .stagemind cartridge (uncheck "Include private content" for a sanitized share) or Publish revision. Activation always happens separately in Director so STOP, blackout, and mute stay authoritative.',
    target: () => ui.publish,
    prepare: () => {},
  },
];

function clearTourHighlight() {
  if (state.tour.highlightedEl) {
    state.tour.highlightedEl.classList.remove('studio-tour-highlight');
    state.tour.highlightedEl = null;
  }
}

function dismissFirstRunBanner() {
  if (ui.firstRunBanner) ui.firstRunBanner.hidden = true;
  try {
    localStorage.setItem(STUDIO_TOUR_STORAGE_KEY, 'dismissed');
  } catch {
    // ignore storage errors
  }
}

function initFirstRunWelcome() {
  if (!ui.firstRunBanner) return;
  let seen;
  try {
    seen = Boolean(localStorage.getItem(STUDIO_TOUR_STORAGE_KEY));
  } catch {
    seen = false;
  }
  ui.firstRunBanner.hidden = seen;
}

function toggleHelpDrawer(force = null) {
  if (!ui.helpDrawer) return;
  const open = force === null ? ui.helpDrawer.hidden : Boolean(force);
  ui.helpDrawer.hidden = !open;
  if (ui.helpToggle) ui.helpToggle.setAttribute('aria-expanded', String(open));
}

function renderTourStep() {
  if (!ui.tourPopover || !state.tour.active) return;
  clearTourHighlight();
  const step = STUDIO_TOUR_STEPS[state.tour.step];
  if (!step) {
    endTour();
    return;
  }
  step.prepare?.();
  if (ui.tourStep) ui.tourStep.textContent = `Step ${state.tour.step + 1} of ${STUDIO_TOUR_STEPS.length}`;
  if (ui.tourTitle) ui.tourTitle.textContent = step.title;
  if (ui.tourBody) ui.tourBody.textContent = step.body;
  if (ui.tourPrev) ui.tourPrev.disabled = state.tour.step === 0;
  if (ui.tourNext) ui.tourNext.textContent = state.tour.step === STUDIO_TOUR_STEPS.length - 1 ? 'Done' : 'Next';
  ui.tourPopover.hidden = false;
  const target = step.target?.();
  if (target) {
    target.classList.add('studio-tour-highlight');
    state.tour.highlightedEl = target;
    target.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  }
}

function startTour() {
  dismissFirstRunBanner();
  state.tour.active = true;
  state.tour.step = 0;
  renderTourStep();
}

function endTour() {
  clearTourHighlight();
  state.tour.active = false;
  if (ui.tourPopover) ui.tourPopover.hidden = true;
  dismissFirstRunBanner();
}

function bindHelpAndTour() {
  ui.helpToggle?.addEventListener('click', () => toggleHelpDrawer());
  ui.helpClose?.addEventListener('click', () => toggleHelpDrawer(false));
  ui.tourStart?.addEventListener('click', () => startTour());
  ui.firstRunTour?.addEventListener('click', () => startTour());
  ui.firstRunHelp?.addEventListener('click', () => {
    dismissFirstRunBanner();
    toggleHelpDrawer(true);
  });
  ui.firstRunDismiss?.addEventListener('click', () => dismissFirstRunBanner());
  ui.tourClose?.addEventListener('click', () => endTour());
  ui.tourPrev?.addEventListener('click', () => {
    if (state.tour.step > 0) {
      state.tour.step -= 1;
      renderTourStep();
    }
  });
  ui.tourNext?.addEventListener('click', () => {
    if (state.tour.step >= STUDIO_TOUR_STEPS.length - 1) endTour();
    else {
      state.tour.step += 1;
      renderTourStep();
    }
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
  state.mode = rehearse ? 'rehearse' : 'author';
  if (ui.modeAuthor) ui.modeAuthor.setAttribute('aria-pressed', String(!rehearse));
  if (ui.modeRehearse) ui.modeRehearse.setAttribute('aria-pressed', String(rehearse));
  if (ui.rehearsalPanel) ui.rehearsalPanel.hidden = !rehearse;
  if (rehearse) {
    stopLocalTransport({ resetClock: false, clearOwner: true });
  } else {
    void stopRehearsal();
  }
}

function bindGlobalControls() {
  ui.save?.addEventListener('click', () => void saveDraft({ waitForInFlight: true }));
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
  ui.audioMute?.addEventListener('click', toggleStudioAudioMute);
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
    if (
      event.target === ui.timelineRuler ||
      event.target.classList?.contains('studio-ruler-tick') ||
      event.target.classList?.contains('studio-ruler-marker')
    ) {
      beginScrub(event);
    }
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

  ui.manifestTitle?.addEventListener('input', () => {
    if (!state.manifest) return;
    const next = cloneManifest(state.manifest);
    next.title = ui.manifestTitle.value;
    state.manifest = next;
    markDirty(true);
    updateComposerCompileStatus();
    scheduleAutosave();
  });
  ui.manifestId?.addEventListener('change', () => {
    if (!state.manifest) return;
    const cleaned = ui.manifestId.value.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(cleaned)) {
      say('Production ID must start with a lowercase letter or digit and use only a-z, 0-9, ".", "_" or "-".', true);
      ui.manifestId.value = state.manifest.id ?? '';
      return;
    }
    const next = cloneManifest(state.manifest);
    next.id = cleaned;
    ui.manifestId.value = cleaned;
    state.manifest = next;
    markDirty(true);
    updateComposerCompileStatus();
    if (ui.duplicateId) ui.duplicateId.value = `${cleaned}-remix`;
    scheduleAutosave();
    say(`Updated draft production ID to "${cleaned}".`);
  });

  window.addEventListener('keydown', (event) => {
    const target = event.target;
    const tag = String(target?.tagName ?? '').toLowerCase();
    const editing = tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable;
    const mod = event.metaKey || event.ctrlKey;
    if (event.key === 'Escape' && state.composer.fullscreen) {
      toggleComposerFullscreen(false);
      return;
    }
    if (event.key === 'Escape' && state.tour.active) {
      endTour();
      return;
    }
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
    if (editing || state.workspace === 'composer') return;
    if (event.key === ' ') {
      event.preventDefault();
      if (state.playbackOwner === 'rehearsal' && state.rehearsal.sessionId) {
        void controlRehearsal(state.rehearsal.snapshot?.playing ? 'pause' : 'resume');
      } else if (clock.isPlaying()) {
        transportPause();
      } else {
        transportPlay();
      }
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

  window.addEventListener('resize', () => {
    if (state.workspace === 'composer' && currentGraph()) renderComposerMinimap();
  });

  const teardownPlaybackLifecycle = () => {
    stopLocalTransport({ resetClock: true, clearOwner: true });
    void terminateRehearsal({ notifyServer: true, keepalive: true, clearOwner: true });
  };

  window.addEventListener('pagehide', teardownPlaybackLifecycle);

  window.addEventListener('beforeunload', (event) => {
    teardownPlaybackLifecycle();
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
  bindHelpAndTour();
  bindGlobalControls();
  initFirstRunWelcome();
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
    importSelectedAsset,
    loadDraft,
    hasPendingMutations,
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
    focusComposerNode,
    selectComposerNode,
    zoomComposerBy,
    resetComposerZoom,
    toggleComposerFullscreen,
    tidyComposerGrid,
    jumpComposerFromMinimap,
    toggleStudioAudioMute,
    stopStudioAudio,
    currentGraph,
    startTour,
    endTour,
    toggleHelpDrawer,
  };
  if (new URLSearchParams(location.search).get('rehearse') === '1') {
    if (ui.modeRehearse) ui.modeRehearse.click();
  }
}

void boot().catch((error) => {
  say(`Cartridge Studio failed to start: ${error?.message ?? error}`, true);
});
