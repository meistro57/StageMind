// Audience display. Renders the stage state it is told and nothing else.
//
// No buttons, no keyboard handlers that change state, no direct writes. If the
// server is unreachable it says so rather than showing a stale slide that looks
// live. The revision is tracked so a late or out-of-order render is ignored.

import { mayPlayNarration, onPlayResolved, mayMakeSound, shouldDuck, musicGain } from './narration-rules.js';
import { createChannelMixPlan, fadeCurve, normalizeMixerPreset, normalizeTransitionConfig } from './audio-mixer.js';
import { renderVisual, mountVisual } from './visual.js';
import { createLiveSketchEngine } from './live-sketch.js';
import { createLiveSpeechPlayer, liveSpeechAllowedState } from './live-speech-player.js';
import { createWebStageClient, createWebStageRenderer } from './web-stage.js';

const body = document.body;
const titleEl = document.getElementById('title');
const bodyEl = document.getElementById('body');
const slideNo = document.getElementById('slide-no');
const badge = document.getElementById('badge');
const modeWord = document.getElementById('mode-word');
const canvasEl = document.getElementById('canvas');
const webStageEl = document.getElementById('web-stage');
const hiveBackground = globalThis.StageMindHive?.attachHiveBackground?.({
  canvas: document.getElementById('hive-bg'),
  interactive: true,
}) ?? null;

let lastRevision = -1;
let lastState = null;
const liveSpeechPlayer = createLiveSpeechPlayer({ owner: 'stage' });
const liveSketchEngine = createLiveSketchEngine();
const webStageClient = createWebStageClient();
const webStageRenderer = webStageEl ? createWebStageRenderer(webStageEl, document) : null;
let webStageResyncInFlight = false;
let liveSketchTimer = null;

function syncHiveActivity() {
  if (!hiveBackground) return;
  const stopped = lastState?.stopped === true;
  const mode = lastState?.mode ?? 'slides';
  const webStageActive = webStageClient.state().active;
  const canvasOverlay = body.dataset.canvas === 'true';
  hiveBackground.setActive(!(stopped || mode === 'blackout' || webStageActive || canvasOverlay));
}

function render(state) {
  if (typeof state.revision === 'number') {
    if (state.revision < lastRevision) return; // stale render, ignore
    lastRevision = state.revision;
  }
  lastState = state;
  titleEl.textContent = state.title ?? '';
  bodyEl.textContent = state.body ?? '';
  slideNo.textContent = `${(state.slide ?? 0) + 1} / ${state.total ?? 1}`;
  body.dataset.mode = state.mode ?? 'slides';
  body.dataset.muted = String(Boolean(state.muted));
  body.dataset.stopped = String(Boolean(state.stopped));
  // The intro ambience belongs to the title slide and nothing else. Derived
  // from state rather than held in a flag, so there is no "return on previous"
  // bug to have: navigation is the only thing that can turn it off, and it
  // turns off the moment slide 1 is no longer the current slide. The deck does
  // not advance by itself -- only an explicit Present/Next moves off slide 1 --
  // so the intro stays up for as long as the operator leaves it there.
  body.dataset.intro = String(
    (state.mode ?? 'slides') === 'slides' && (state.slide ?? 0) === 0,
  );
  badge.textContent = state.stopped ? 'Stopped' : state.muted ? 'Muted' : '';

  // The conversational modes get a single visible word so the audience knows
  // the stage is deliberately off-slides, not broken. Slides/blank/blackout do
  // not: those are either fully visible or silent/dark by design.
  const WORD = { discuss: 'Discuss', explore: 'Explore', break: 'Break', paused: 'Paused', demo: 'Demo', eli: 'Eli takeover' };
  if (modeWord) modeWord.textContent = WORD[state.mode ?? ''] ?? '';

  syncLiveSpeechGate();
  syncWebStageVisibility();
  syncHiveActivity();
  void renderCanvas(state);
  applyNarrationState(state);
  // Music is re-derived from the same authoritative state, in the same render,
  // so a STOP can never close the gate for one stream and leave the other
  // sounding. This call is the reason the gate is shared.
  applyMusicState();
  // Production scene audio uses the same authoritative state and the same
  // permission gate. It never touches narration or live-speech ownership.
  applySoundstageState(state);
}

function syncLiveSpeechGate() {
  liveSpeechPlayer.setAllowed(liveSpeechAllowedState(lastState) && narration.unlocked === true);
}

function webStageAllowedBySafety() {
  if (!lastState) return true;
  if (lastState.stopped === true) return false;
  const mode = lastState.mode ?? 'slides';
  return mode !== 'blackout' && mode !== 'blank';
}

function embeddedLiveCanvasTarget() {
  if (!webStageRenderer || !webStageAllowedBySafety()) return null;
  if (!webStageClient.state().active) return null;
  return webStageRenderer.activeLiveCanvasTarget();
}

function webStageOwnsLiveCanvas() {
  return webStageClient.state().active && webStageRenderer?.hasLiveCanvasInDocument?.() === true;
}

let embeddedSyncSeq = 0;

async function syncEmbeddedCanvases() {
  if (!webStageRenderer || !webStageClient.state().active || !webStageAllowedBySafety()) return;
  const mySeq = ++embeddedSyncSeq;
  const reducedMotion = prefersReducedMotion();

  // 1. Hydrate any inline production visual blocks (`source: 'visual'`).
  const visualTargets = webStageRenderer.visualCanvasTargets();
  for (const target of visualTargets) {
    if (!target.visualId) continue;
    try {
      const loaded = await loadVisual(target.visualId, null, canvasRenderSeq);
      if (mySeq !== embeddedSyncSeq) return;
      const visualDoc = loaded?.document ?? loaded;
      if (visualDoc) {
        target.viewport.textContent = '';
        mountVisual(target.viewport, visualDoc, { reducedMotion });
        target.setLiveState('visual', true);
      }
    } catch {
      target.clearVisual();
    }
  }

  // 2. Hydrate or sync the single authoritative Live Sketch canvas slot.
  const liveTarget = embeddedLiveCanvasTarget();
  if (!liveTarget) {
    // Navigated to a Web Stage page without an embedded live-canvas block:
    // keep the legacy full-screen overlay hidden when Web Stage owns live-sketch.
    if (webStageOwnsLiveCanvas() && lastState?.canvas?.documentId === 'live-sketch' && canvasEl) {
      canvasRenderSeq += 1;
      canvasEl.hidden = true;
      canvasEl.textContent = '';
      body.dataset.canvas = 'false';
    }
    return;
  }

  // Cancel any in-flight legacy full-screen renderCanvas() started before the
  // initial web-stage SSE event arrived.
  canvasRenderSeq += 1;
  if (canvasEl) {
    canvasEl.hidden = true;
    canvasEl.textContent = '';
  }

  if (liveSketchEngine.hasQueue()) {
    const frame = liveSketchEngine.currentFrame();
    if (frame?.document) {
      renderLiveSketchDocument(frame.document, {
        final: frame.phase === 'final',
        label: liveSketchEngine.isPaused() ? 'paused' : frame.phase === 'final' ? 'final' : 'drawing',
      });
      return;
    }
  }

  // Always read the authoritative approved live-sketch document from server
  // so navigating away and back (or reconnecting) restores the exact approved drawing.
  try {
    const response = await fetch('/api/stage/visual/live-sketch', { cache: 'no-store' });
    if (mySeq !== embeddedSyncSeq) return;
    if (!response.ok) {
      liveTarget.clearVisual();
      body.dataset.canvas = 'false';
      return;
    }
    const payload = await response.json();
    if (mySeq !== embeddedSyncSeq) return;
    if (!payload?.document) {
      liveTarget.clearVisual();
      body.dataset.canvas = 'false';
      return;
    }
    if (payload.scope) {
      liveSketchEngine.setBaseline(payload.document, typeof payload.revision === 'number' ? payload.revision : 0, {
        scope: payload.scope,
        liveSketch: payload.liveSketch ?? null,
      });
    }
    if (liveSketchEngine.hasQueue()) return;
    liveTarget.viewport.textContent = '';
    mountVisual(liveTarget.viewport, payload.document, { reducedMotion });
    liveTarget.setLiveState('final', true);
    body.dataset.canvas = 'embedded';
  } catch {
    // Keep last-good visual on transient fetch failure.
  }
}

function syncWebStageVisibility() {
  const snap = webStageClient.currentSnapshot();
  const active = Boolean(snap && snap.active && snap.activePage);
  body.dataset.webStage = String(active);
  syncHiveActivity();
  if (!webStageEl || !webStageRenderer) return;
  const allowed = webStageAllowedBySafety();
  if (!active || !allowed) {
    webStageRenderer.setSuspended(true);
    return;
  }
  webStageRenderer.setSuspended(false);
  const needsReconcile =
    webStageEl.dataset.pageId !== snap.activePage.id ||
    webStageEl.dataset.webRevision !== String(snap.webRevision);
  let stats = null;
  if (needsReconcile) {
    stats = webStageRenderer.reconcile(snap, { reducedMotion: prefersReducedMotion() });
  } else {
    webStageEl.hidden = false;
  }
  // Hydrate embedded canvases on page switches, new mounts, or returning from STOP/suspend
  // without re-rendering when an unchanged svg-canvas block was preserved in place.
  const liveTarget = embeddedLiveCanvasTarget();
  const liveNeedsHydrate = Boolean(liveTarget && liveTarget.viewport.childElementCount === 0);
  if (stats?.mode === 'page-switch' || (stats && stats.mounted > 0) || liveNeedsHydrate || webStageOwnsLiveCanvas()) {
    if (stats?.mode === 'page-switch' || liveNeedsHydrate || !liveTarget) {
      void syncEmbeddedCanvases();
    }
  }
}

async function resyncWebStage() {
  if (webStageResyncInFlight) return;
  webStageResyncInFlight = true;
  try {
    const res = await fetch('/api/stage/web/state', { cache: 'no-store' });
    if (!res.ok) return;
    const snap = await res.json();
    const advice = webStageClient.acceptSnapshot(snap);
    if (advice.action === 'render') {
      if (webStageRenderer && webStageAllowedBySafety()) {
        const stats = webStageRenderer.reconcile(advice.snapshot, { reducedMotion: prefersReducedMotion() });
        if (stats.mode === 'page-switch' || stats.mounted > 0) void syncEmbeddedCanvases();
      }
      syncWebStageVisibility();
    } else if (advice.action === 'deactivate') {
      if (webStageRenderer) webStageRenderer.reconcile(null, { reducedMotion: prefersReducedMotion() });
      syncWebStageVisibility();
      if (lastState) void renderCanvas(lastState);
    }
  } catch {
    // Keep last-good stage on transient fetch failure.
  } finally {
    webStageResyncInFlight = false;
  }
}

function handleWebStagePayload(payload) {
  const advice = webStageClient.acceptEvent(payload);
  if (advice.action === 'ignore') return;
  if (advice.action === 'resync') {
    void resyncWebStage();
    return;
  }
  if (advice.action === 'deactivate') {
    if (webStageRenderer) webStageRenderer.reconcile(null, { reducedMotion: prefersReducedMotion() });
    syncWebStageVisibility();
    if (lastState) void renderCanvas(lastState);
    return;
  }
  if (advice.action === 'render') {
    if (webStageRenderer && webStageAllowedBySafety()) {
      const stats = webStageRenderer.reconcile(advice.snapshot, { reducedMotion: prefersReducedMotion() });
      if (stats.mode === 'page-switch' || stats.mounted > 0) void syncEmbeddedCanvases();
    }
    syncWebStageVisibility();
  }
}

const visualCache = new Map();
let canvasRenderSeq = 0;

async function loadVisual(id, revision, seq) {
  const cached = visualCache.get(id);
  if (typeof revision === 'number' && cached && cached.revision === revision) {
    return {
      document: cached.document,
      revision: typeof cached.liveRevision === 'number' ? cached.liveRevision : cached.revision,
      scope: cached.scope ?? null,
      liveSketch: cached.liveSketch ?? null,
    };
  }
  const response = await fetch(`/api/stage/visual/${encodeURIComponent(id)}`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`visual ${id} unavailable`);
  const body = await response.json();
  if (!body?.document) throw new Error(`visual ${id} malformed`);
  const liveRevision = typeof body.revision === 'number' ? body.revision : revision;
  const entry = {
    document: body.document,
    revision,
    liveRevision,
    scope: body.scope ?? null,
    liveSketch: body.liveSketch ?? null,
  };
  if (seq === canvasRenderSeq) {
    const latestCached = visualCache.get(id);
    if (
      typeof revision !== 'number' ||
      !latestCached ||
      typeof latestCached.revision !== 'number' ||
      latestCached.revision <= revision
    ) {
      visualCache.set(id, entry);
    }
  }
  return {
    document: body.document,
    revision: liveRevision,
    scope: body.scope ?? null,
    liveSketch: body.liveSketch ?? null,
  };
}

function prefersReducedMotion() {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function isFullCanvasVisual(document, id) {
  if (id === 'live-sketch') return true;
  const components = Array.isArray(document?.components) ? document.components : [];
  if (components.length === 0) return true;
  return components.every((component) => component?.kind === 'sketch');
}

function clearCanvasLayout() {
  delete body.dataset.canvasLayout;
  if (canvasEl) canvasEl.setAttribute('aria-hidden', 'true');
}

function clearLiveSketchTimer() {
  if (liveSketchTimer !== null) {
    clearTimeout(liveSketchTimer);
    liveSketchTimer = null;
  }
}

function renderLiveSketchDocument(document, options = {}) {
  canvasRenderSeq += 1;
  const embedded = embeddedLiveCanvasTarget();
  if (embedded) {
    if (canvasEl) {
      canvasEl.hidden = true;
      canvasEl.textContent = '';
    }
    if (!document) {
      embedded.clearVisual();
      body.dataset.canvas = 'false';
      return;
    }
    const reducedMotion = options.final === true ? prefersReducedMotion() : true;
    embedded.viewport.textContent = '';
    mountVisual(embedded.viewport, document, { reducedMotion });
    embedded.setLiveState(options.label ?? (options.final === true ? 'final' : 'drawing'), true);
    body.dataset.canvas = 'embedded';
    return;
  }
  if (webStageOwnsLiveCanvas()) {
    if (canvasEl) {
      canvasEl.hidden = true;
      canvasEl.textContent = '';
    }
    body.dataset.canvas = 'false';
    return;
  }
  if (!canvasEl) return;
  if (!document) {
    canvasEl.hidden = true;
    canvasEl.textContent = '';
    body.dataset.canvas = 'false';
    clearCanvasLayout();
    return;
  }
  const reducedMotion = options.final === true ? prefersReducedMotion() : true;
  canvasEl.innerHTML = renderVisual(document, { reducedMotion });
  canvasEl.hidden = false;
  canvasEl.setAttribute('aria-hidden', 'false');
  body.dataset.canvas = 'true';
  body.dataset.canvasLayout = 'full';
  syncHiveActivity();
}

function applyLiveSketchFrame(frame) {
  if (!frame) return;
  const label = frame.phase === 'final' ? 'final' : 'drawing';
  renderLiveSketchDocument(frame.document, { final: frame.phase === 'final', label });
  body.dataset.liveSketch = label;
}

function scheduleLiveSketchFrame() {
  clearLiveSketchTimer();
  if (!liveSketchEngine.hasQueue()) return;
  if (liveSketchEngine.isPaused()) {
    body.dataset.liveSketch = 'paused';
    const embedded = embeddedLiveCanvasTarget();
    if (embedded) embedded.setLiveState('paused', embedded.viewport.childElementCount > 0);
    return;
  }
  const frame = liveSketchEngine.currentFrame();
  if (!frame) return;
  liveSketchTimer = setTimeout(() => {
    liveSketchTimer = null;
    if (!liveSketchEngine.hasQueue() || liveSketchEngine.isPaused()) return;
    const next = liveSketchEngine.advanceStep();
    if (!next) {
      body.dataset.liveSketch = 'idle';
      return;
    }
    applyLiveSketchFrame(next);
    scheduleLiveSketchFrame();
  }, Math.max(16, frame.delayMs));
}

function beginLiveSketchAnimation() {
  clearLiveSketchTimer();
  if (!liveSketchEngine.hasQueue()) return;
  if (liveSketchEngine.isPaused()) {
    body.dataset.liveSketch = 'paused';
    const embedded = embeddedLiveCanvasTarget();
    if (embedded) embedded.setLiveState('paused', embedded.viewport.childElementCount > 0);
    return;
  }
  const frame = liveSketchEngine.currentFrame();
  if (!frame) return;
  applyLiveSketchFrame(frame);
  scheduleLiveSketchFrame();
}

function stageCanvasVisible() {
  if (!lastState) return false;
  if (lastState.stopped) return false;
  const mode = lastState.mode ?? 'slides';
  if (!['slides', 'discuss', 'explore', 'eli'].includes(mode)) return false;
  if (embeddedLiveCanvasTarget()) return true;
  const id = lastState.canvas?.documentId ?? lastState.visualId;
  return Boolean(id);
}

function hideStageCanvas() {
  canvasRenderSeq += 1;
  clearLiveSketchTimer();
  if (canvasEl) {
    canvasEl.hidden = true;
    canvasEl.textContent = '';
  }
  const embedded = webStageRenderer?.activeLiveCanvasTarget?.();
  if (embedded) embedded.clearVisual();
  body.dataset.canvas = 'false';
  clearCanvasLayout();
  syncHiveActivity();
}

function settleLiveSketchDocument(document, label = 'final') {
  clearLiveSketchTimer();
  if (!document) {
    hideStageCanvas();
    body.dataset.liveSketch = 'idle';
    return false;
  }
  if (!stageCanvasVisible()) {
    if (lastState) void renderCanvas(lastState);
    else hideStageCanvas();
    body.dataset.liveSketch = 'idle';
    return false;
  }
  renderLiveSketchDocument(document, { final: true, label });
  body.dataset.liveSketch = label;
  return true;
}

async function renderCanvas(state) {
  if (!canvasEl) return;
  const seq = ++canvasRenderSeq;
  const mode = state.mode ?? 'slides';
  const canvas = state.canvas;
  const id = canvas?.documentId ?? state.visualId;
  const visible = Boolean(id) && ['slides', 'discuss', 'explore', 'eli'].includes(mode) && !state.stopped;
  const stageAdvice = liveSketchEngine.observeStage({
    stopped: state.stopped === true,
    muted: state.muted === true,
    mode,
    stageRevision: typeof state.revision === 'number' ? state.revision : undefined,
    documentId: id ?? null,
  });
  if (stageAdvice?.cancel) clearLiveSketchTimer();
  if (!visible) {
    clearLiveSketchTimer();
    canvasEl.hidden = true;
    canvasEl.textContent = '';
    if (state.stopped || mode === 'blackout' || mode === 'blank') {
      const embedded = webStageRenderer?.activeLiveCanvasTarget?.();
      if (embedded) embedded.clearVisual();
    }
    body.dataset.canvas = 'false';
    clearCanvasLayout();
    syncHiveActivity();
    return;
  }
  if (id === 'live-sketch' && liveSketchEngine.hasQueue()) {
    if (liveSketchEngine.isPaused()) {
      body.dataset.liveSketch = 'paused';
      const embedded = embeddedLiveCanvasTarget();
      if (embedded) embedded.setLiveState('paused', embedded.viewport.childElementCount > 0);
    }
    return;
  }
  // When Web Stage owns live-sketch via an embedded svg-canvas block, route
  // live-sketch exclusively through the embedded slot (never duplicate overlay).
  if (id === 'live-sketch' && webStageOwnsLiveCanvas()) {
    canvasEl.hidden = true;
    canvasEl.textContent = '';
    const embedded = embeddedLiveCanvasTarget();
    if (!embedded) {
      body.dataset.canvas = 'false';
      return;
    }
    const revision = typeof state.revision === 'number' ? state.revision : null;
    try {
      const loaded = await loadVisual(id, revision, seq);
      if (seq !== canvasRenderSeq) return;
      const document = loaded?.document ?? loaded;
      if (loaded?.scope) {
        liveSketchEngine.setBaseline(document, loaded.revision, {
          scope: loaded.scope,
          liveSketch: loaded.liveSketch ?? null,
        });
      }
      if (liveSketchEngine.hasQueue()) return;
      embedded.viewport.textContent = '';
      mountVisual(embedded.viewport, document, { reducedMotion: prefersReducedMotion() });
      embedded.setLiveState('final', true);
      body.dataset.canvas = 'embedded';
    } catch {
      if (seq !== canvasRenderSeq) return;
      embedded.clearVisual();
      body.dataset.canvas = 'false';
    }
    return;
  }
  body.dataset.canvas = String(visible);
  syncHiveActivity();
  const revision = typeof state.revision === 'number' ? state.revision : null;
  try {
    const loaded = await loadVisual(id, revision, seq);
    if (seq !== canvasRenderSeq) return;
    const document = loaded?.document ?? loaded;
    if (id === 'live-sketch' && loaded?.scope) {
      liveSketchEngine.setBaseline(document, loaded.revision, {
        scope: loaded.scope,
        liveSketch: loaded.liveSketch ?? null,
      });
    }
    if (id === 'live-sketch' && liveSketchEngine.hasQueue()) return;
    if (id === 'live-sketch' && webStageOwnsLiveCanvas()) {
      canvasEl.hidden = true;
      canvasEl.textContent = '';
      void syncEmbeddedCanvases();
      return;
    }
    const step = canvas ? canvas.step : undefined;
    const reducedMotion = prefersReducedMotion();
    const fullCanvas = isFullCanvasVisual(document, id);
    const hasSlideContext = Boolean(String(state.title ?? '').trim() || String(state.body ?? '').trim());
    const contextual = !fullCanvas && mode === 'slides' && hasSlideContext;
    body.dataset.canvasLayout = contextual ? 'contextual' : 'full';
    const renderOptions = {
      reducedMotion,
      ...(step === undefined ? {} : { step }),
      ...(contextual && typeof state.title === 'string' && state.title.trim() ? { omitDuplicateTitle: state.title } : {}),
    };
    canvasEl.innerHTML = renderVisual(document, renderOptions);
    canvasEl.hidden = false;
    canvasEl.setAttribute('aria-hidden', 'false');
  } catch {
    if (seq !== canvasRenderSeq) return;
    canvasEl.hidden = true;
    canvasEl.textContent = '';
    clearCanvasLayout();
  }
}

function handleVisualUpdatePayload(payload) {
  const advice = liveSketchEngine.acceptVisualUpdate(payload, { reducedMotion: prefersReducedMotion() });
  if (!advice || advice.action === 'ignore') return;
  if (advice.action === 'legacy') {
    if (advice.cancel && advice.hasDocument) {
      settleLiveSketchDocument(advice.document);
      return;
    }
    if (typeof payload.documentId === 'string') visualCache.delete(payload.documentId);
    if (lastState) void renderCanvas(lastState);
    return;
  }
  if (typeof payload.documentId === 'string') visualCache.delete(payload.documentId);
  if (advice.action === 'enqueue') {
    beginLiveSketchAnimation();
    return;
  }
  if (advice.action === 'instant') {
    clearLiveSketchTimer();
    if (advice.hasDocument) {
      if (advice.document) settleLiveSketchDocument(advice.document, 'final');
      else settleLiveSketchDocument(null);
    } else if (lastState) {
      void renderCanvas(lastState);
    }
    return;
  }
  if (advice.action === 'resync') {
    clearLiveSketchTimer();
    if (advice.hasDocument && advice.document) settleLiveSketchDocument(advice.document, 'final');
    else if (lastState) void renderCanvas(lastState);
    else body.dataset.liveSketch = 'idle';
  }
}

function handleLiveSketchControlPayload(payload) {
  const advice = liveSketchEngine.controlEvent(payload);
  if (!advice || advice.action === 'ignore') return;
  if (advice.action === 'pause') {
    clearLiveSketchTimer();
    body.dataset.liveSketch = 'paused';
    const embedded = embeddedLiveCanvasTarget();
    if (embedded) embedded.setLiveState('paused', embedded.viewport.childElementCount > 0);
    return;
  }
  if (advice.action === 'resume') {
    beginLiveSketchAnimation();
    return;
  }
  if (advice.action === 'speed') {
    if (liveSketchEngine.hasQueue() && !liveSketchEngine.isPaused()) {
      clearLiveSketchTimer();
      scheduleLiveSketchFrame();
    }
    return;
  }
  if (advice.action === 'finish') {
    clearLiveSketchTimer();
    if (advice.hasDocument && advice.settleDocument) settleLiveSketchDocument(advice.settleDocument, 'final');
    else if (lastState) void renderCanvas(lastState);
    return;
  }
  if (advice.action === 'disable') {
    clearLiveSketchTimer();
    if (payload.reason === 'stopped' || payload.reason === 'mode') {
      hideStageCanvas();
      body.dataset.liveSketch = 'idle';
      return;
    }
    if (advice.hasDocument && advice.settleDocument) settleLiveSketchDocument(advice.settleDocument, 'final');
    else if (lastState) void renderCanvas(lastState);
    body.dataset.liveSketch = 'idle';
    return;
  }
  if (advice.action === 'resync') {
    clearLiveSketchTimer();
    const settled = advice.settleDocument ?? advice.document;
    if (settled && advice.hasDocument !== false) settleLiveSketchDocument(settled, 'final');
    else if (lastState) void renderCanvas(lastState);
    body.dataset.liveSketch = 'idle';
    return;
  }
  if (advice.action === 'enable') {
    body.dataset.liveSketch = 'idle';
  }
}

// Narration reacts to the authoritative state, it does not keep its own idea of
// it. Every render re-derives: if the state says mute, audio is cut now.
function applyNarrationState(state) {
  const wasSlide = narration.slide;
  narration.muted = Boolean(state.muted);
  narration.stopped = Boolean(state.stopped);
  narration.mode = state.mode ?? 'slides';
  narration.slide = typeof state.slide === 'number' ? state.slide : -1;

  // STOP, blackout and mute cut sound immediately and unconditionally.
  if (!mayPlay()) {
    if (narration.playingSlide !== -1) cancelClip();
    // The gate closed for narration, so it closed for the bed too; re-derive
    // now rather than waiting for the next render to do it.
    if (!musicAllowed()) stopMusic(true);
    return;
  }

  // The slide changed: the old clip must not continue under a new slide.
  if (narration.slide !== wasSlide) {
    cancelClip();
    if (narration.enabled && narration.unlocked) playSlide(narration.slide);
    return;
  }

  // Same slide, narration just became allowed (unmute does NOT reach here --
  // mayPlay() is false while muted, and clearing mute only re-enables the
  // ABILITY to play; we do not start a clip that was cancelled by a mute).
}

// --- scripted narration playback ------------------------------------------
//
// This laptop is the ONE playback owner. Paired phones drive the deck but never
// play audio: two devices playing the same clip is a round, not a presentation.
//
// The rules this enforces, in the order they matter:
//   - one <audio> element, ever. Starting a clip cancels the previous one, so
//     overlap is structurally impossible rather than merely discouraged.
//   - narration NEVER advances a slide. It plays and stops. The director moves
//     the deck; a runaway or corrupted clip must not be able to hijack a talk.
//   - stop/blackout/mute silence immediately, and unmute or clear does NOT
//     resume: audio coming back on its own during a recovery is worse than
//     silence, because the room hears it before the operator does.
//   - playback starts only after the operator explicitly unlocks audio, since
//     browsers refuse to play without a gesture anyway.

const AUDIO = document.createElement('audio');
AUDIO.preload = 'none';

const narration = {
  enabled: false,
  unlocked: false,
  muted: false,
  stopped: false,
  mode: 'slides',
  slide: -1,
  playingSlide: -1,
  clips: {},      // slide index (string) -> { url, label? }
  problem: '',
};

function cancelClip() {
  if (!AUDIO.paused) AUDIO.pause();
  // Rewind so a re-play of the same slide starts at the beginning rather than
  // resuming mid-sentence, which reads as a glitch to the room.
  try {
    AUDIO.currentTime = 0;
  } catch {
    // Some browsers refuse to seek before metadata; harmless.
  }
  AUDIO.removeAttribute('src');
  AUDIO.load();
  narration.playingSlide = -1;
  body.dataset.narrating = 'false';
}

function clipFor(slide) {
  return narration.clips[String(slide)];
}

// Whether audio is ALLOWED right now. The rule itself lives in
// narration-rules.js so it can be tested without a browser; this is just the
// binding to current state.
function mayPlay() {
  return mayPlayNarration(narration);
}

function playSlide(slide) {
  if (!mayPlay()) {
    cancelClip();
    return;
  }
  const clip = clipFor(slide);
  if (!clip) {
    cancelClip();
    // Absence is reported, not silently ignored: a slide that is supposed to
    // have narration and does not is a defect the operator wants to know about.
    // It ALSO must not duck: there is no speech to make room for, so the bed
    // carries on. Re-derive the gain explicitly -- nothing else will fire.
    reportNarration('missing', slide);
    if (music.playing) applyMusicGain(false);
    return;
  }
  if (narration.playingSlide === slide && !AUDIO.paused) return; // already playing this one

  cancelClip(); // one owner: kill anything else before starting
  AUDIO.src = clip.url;
  narration.playingSlide = slide;
  body.dataset.narrating = 'true';

  // play() is asynchronous, so a STOP can land between calling it and the
  // browser actually starting. Re-check on BOTH outcomes: a resolve that
  // arrives after cancelClip() must not be treated as "audio is running", and
  // if it somehow is running, cut it. The catch alone left that window open.
  const started = AUDIO.play();
  if (started && typeof started.then === 'function') {
    started.then(
      () => {
        // A resolve arriving after a cancel is not permission to be audible.
        const verdict = onPlayResolved({ allowed: mayPlay(), playingSlide: narration.playingSlide, slide });
        if (verdict === 'silence') cancelClip();
        // Speech is genuinely sounding: duck the bed now. Driven by this
        // resolve -- an actual playback fact -- not by the slide index.
        if (music.playing) applyMusicGain(false);
        reportAudio('playing', 'narration started');
      },
      () => {
        // Autoplay was refused: the operator never unlocked, or the gesture was
        // too far back. Report it rather than looping attempts that will also fail.
        narration.playingSlide = -1;
        body.dataset.narrating = 'false';
        reportNarration('blocked', slide);
        reportAudio('blocked', 'autoplay blocked');
      },
    );
  }
  // Stops at the end of the clip. It does not ask for the next slide.
  AUDIO.onended = () => {
    narration.playingSlide = -1;
    body.dataset.narrating = 'false';
    reportNarration('ended', slide);
    reportAudio('idle', 'narration ended');
    // Speech stopped: recover the bed. The `ended` event is the only thing that
    // tells us the duck should end, which is exactly why the missing-clip path
    // above has to re-derive the gain itself rather than wait for this.
    if (music.playing) applyMusicGain(false);
  };
}

function reportNarration(kind, slide) {
  body.dataset.narrationEvent = kind;
  body.dataset.narrationSlide = String(slide);
}

// --- ambient score ----------------------------------------------------------
//
// A second stream, the SAME permission gate. Mark's requirement is "shared
// audio safety gate", and the follow-up spec explains why it is shared rather
// than parallel: a second copy of the rule would miss every future fix to the
// first one, which is how the original Stop race survived review.
//
// Differences from narration, all of them intentional:
//   - it loops continuously instead of playing per slide
//   - it ducks under speech and recovers, rather than cutting
//   - a missing score disables the controls; it never stops the deck
//
// It is NOT a second playback owner: both elements live in this one client, and
// only this client may produce sound at all.

const MUSIC = document.createElement('audio');
MUSIC.preload = 'none';
MUSIC.loop = true;

const music = {
  url: '',
  available: false,
  requested: false,   // operator asked for music; the gate decides if it sounds
  volume: 0.3,        // operator-set, 0..1 -- quiet by default
  playing: false,
  problem: '',
};

// Duck depth as a linear multiplier. Grommet's manifest measured 8.46 dB of
// duck on a 8:1 ratio; 0.25 linear is ~12 dB, comfortably deep enough that the
// bed cannot compete with speech without becoming audible as a hole when it
// recovers.
const DUCK_DEPTH = 0.25;
const MUSIC_RAMP_MS = 120;   // STOP must read as instant; this is below perception-as-lag

let musicRamp = null;
let musicAttempt = 0;

function invalidateMusicRequest() {
  music.requested = false;
  musicAttempt += 1;
}

function musicAllowed() {
  return mayMakeSound(narration);
}

/** Ramp the element toward the gain the rules say is correct. */
function applyMusicGain(immediate) {
  const legacyDuck = showAudio.plan ? showAudio.duckAmount : (shouldDuck(narration.playingSlide >= 0 && !AUDIO.paused) ? 1 : 0);
  mixPlan.setDuckEnvelope(legacyDuck, { depth: DUCK_DEPTH });
  const mixGain = mixPlan.effectiveGains().music * mixPlan.masterGain();
  const target = mixGain <= 0
    ? 0
    : musicGain({ volume: music.volume, ducking: false, duckDepth: DUCK_DEPTH }) * mixGain;

  if (musicRamp) clearInterval(musicRamp);
  if (immediate) {
    MUSIC.volume = target;
    return;
  }
  const from = MUSIC.volume;
  const steps = Math.max(1, Math.round(MUSIC_RAMP_MS / 16));
  let i = 0;
  musicRamp = setInterval(() => {
    i += 1;
    const t = Math.min(1, i / steps);
    MUSIC.volume = Math.min(1, Math.max(0, from + (target - from) * t));
    if (t >= 1) {
      clearInterval(musicRamp);
      musicRamp = null;
    }
  }, 16);
}

function stopMusic(immediate) {
  music.playing = false;
  body.dataset.music = 'idle';
  if (!MUSIC.paused) MUSIC.pause();
  applyMusicGain(immediate === true);
}

function killMusic() {
  if (!MUSIC.paused) MUSIC.pause();
  try {
    MUSIC.currentTime = 0;
  } catch {
    // Seeking before metadata is refused by some browsers; harmless.
  }
  MUSIC.removeAttribute('src');
  MUSIC.load();
  music.playing = false;
  body.dataset.music = 'idle';
}

function startMusic() {
  if (!music.available) {
    // Absence is reported, not silently ignored -- but it must never stop the
    // deck. The controls are disabled and the operator is told why.
    music.problem = 'no music asset';
    body.dataset.music = 'unavailable';
    return;
  }
  if (!music.requested) {
    stopMusic(true);
    return;
  }
  if (!musicAllowed()) {
    // A play request received while the document is locked, muted, stopped or
    // off-slides is not queued for later. Preparation or recovery must never
    // make a stale request audible later.
    invalidateMusicRequest();
    music.playing = false;
    music.problem = 'audio locked';
    stopMusic(true);
    body.dataset.music = 'blocked';
    reportAudio('blocked', 'autoplay blocked');
    reportMusic();
    return;
  }
  const attempt = ++musicAttempt;
  if (!MUSIC.src) MUSIC.src = music.url;
  MUSIC.volume = 0;               // fade in from silence rather than popping
  applyMusicGain(true);
  const started = MUSIC.play();
  if (started && typeof started.then === 'function') {
    started.then(
      () => {
        // Same race as narration: a STOP or a newer attempt between play() and
        // resolve must not leave the bed audible. This is the fix that already
        // had to be made once for narration; the gate is shared precisely so it
        // is not missed.
        if (attempt !== musicAttempt || !musicAllowed() || !music.requested) {
          killMusic();
          return;
        }
        music.playing = true;
        music.problem = '';
        body.dataset.music = 'playing';
        applyMusicGain(false);
        reportAudio('playing', 'music started');
      },
      () => {
        // Autoplay refused: the explicit request was not honoured. Drop it so
        // preparation or a later render cannot retry it silently.
        if (attempt !== musicAttempt) return;
        music.playing = false;
        music.problem = 'audio locked';
        invalidateMusicRequest();
        body.dataset.music = 'blocked';
        reportAudio('blocked', 'autoplay blocked');
        reportMusic();
      },
    );
  }
}

/**
 * Re-derive the music from authoritative state. Called on every render, like
 * narration, so a mute or STOP closes the gate in this same code path instead
 * of a second, forgettable one.
 */
function applyMusicState() {
  const allowed = musicAllowed();

  // STOP, blackout, mute and Private close the gate for BOTH streams, here.
  // They also cancel any operator request: recovery must not start sound that
  // was requested before the interruption.
  if (!allowed) {
    if (music.requested || music.playing) invalidateMusicRequest();
    stopMusic(true);
    // STOP, blackout or mute just silenced the bed. The server must hear that:
    // otherwise it keeps telling every reader "playing" while the room is
    // quiet, which is the exact false acknowledgement this slice removes.
    reportMusic();
    return;
  }
  if (!music.requested) {
    if (music.playing) stopMusic(false);
    return;
  }
  if (!music.playing) {
    startMusic();
    return;
  }
  // Already playing: keep it running but re-derive the gain, because a
  // narration clip may have started or ended since the last render.
  applyMusicGain(false);
}

function setMusicVolume(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return;
  music.volume = Math.min(1, Math.max(0, n));
  if (music.playing) applyMusicGain(false);
}


// --- production soundstage: scene audio, crossfades, cues and ducking ------
//
// The audience Stage is the single show-audio playback owner. The Director
// Soundstage previews assets in its own element and never claims ownership, so
// two windows cannot double-play show tracks. All fades/ducking use wall-clock
// time, never animation frames, so visual frame rate cannot change audio timing.

const showAudio = {
  plan: null,
  assets: new Map(),
  planKey: null,
  planEpoch: 0,
  current: null,
  outgoing: new Set(),
  sfx: new Set(),
  timers: new Set(),
  ticker: null,
  lastSceneId: null,
  lastVisualId: null,
  blockedSceneKey: null,
  duckAmount: 0,
  emergencyMuted: false,
  ownerState: 'unknown',
  clientId: `stage-${Math.random().toString(36).slice(2, 10)}`,
  mixerVoice: 1,
};

const mixPlan = createChannelMixPlan();
let showGainListenerBound = false;

function showAudioNow() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
}

function showAudioAllowed() {
  return mayMakeSound(narration) && !showAudio.emergencyMuted && !mixPlan.emergencyMuted();
}

function showAudioOwnsPlayback() {
  return showAudio.ownerState !== 'yielded';
}

function clampGain(value) {
  return Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
}

function trackVolume(track) {
  const gains = mixPlan.effectiveGains();
  const channelGain = gains[track.channel] ?? 0;
  return clampGain(channelGain * mixPlan.masterGain() * track.baseVolume * track.envelope);
}

function applyTrackVolume(track) {
  try {
    track.audio.volume = trackVolume(track);
  } catch {
    // A detached element may refuse volume writes; nothing else to do.
  }
}

function applyShowAudioGains() {
  if (showAudio.current) applyTrackVolume(showAudio.current);
  for (const track of showAudio.outgoing) applyTrackVolume(track);
  for (const track of showAudio.sfx) applyTrackVolume(track);
  const narrationGain = clampGain(mixPlan.effectiveGains().narration * mixPlan.masterGain());
  try {
    AUDIO.volume = narrationGain;
  } catch {
    // ignore
  }
  const voiceGain = clampGain(mixPlan.effectiveGains().voice * mixPlan.masterGain());
  if (Math.abs(voiceGain - showAudio.mixerVoice) > 1e-4) {
    showAudio.mixerVoice = voiceGain;
    if (typeof liveSpeechPlayer.setGain === 'function') liveSpeechPlayer.setGain(voiceGain);
  }
}

function bindShowGainListener() {
  if (showGainListenerBound) return;
  showGainListenerBound = true;
  mixPlan.subscribe(() => applyShowAudioGains());
}

function cleanupTrack(track) {
  if (!track || track.cleaned) return;
  track.cleaned = true;
  try {
    if (!track.audio.paused) track.audio.pause();
  } catch {
    // ignore
  }
  try {
    track.audio.removeAttribute?.('src');
    track.audio.load?.();
  } catch {
    // ignore
  }
}

function clearShowTimers() {
  for (const id of showAudio.timers) clearTimeout(id);
  showAudio.timers.clear();
}

function scheduleShowTimer(fn, delayMs) {
  const id = setTimeout(() => {
    showAudio.timers.delete(id);
    fn();
  }, Math.max(0, delayMs));
  id?.unref?.();
  showAudio.timers.add(id);
  return id;
}

function stopShowAudio(_immediate = true, reason = 'stop') {
  clearShowTimers();
  const all = [];
  if (showAudio.current) all.push(showAudio.current);
  for (const track of showAudio.outgoing) all.push(track);
  for (const track of showAudio.sfx) all.push(track);
  showAudio.current = null;
  showAudio.outgoing.clear();
  showAudio.sfx.clear();
  for (const track of all) cleanupTrack(track);
  void reason;
  ensureShowTicker();
}

function createShowTrack(asset, options = {}) {
  const audio = document.createElement('audio');
  audio.preload = 'auto';
  audio.loop = Boolean(options.loop);
  audio.src = asset.url;
  audio.volume = 0;
  if (typeof audio.addEventListener === 'function') {
    audio.addEventListener('ended', () => {
      if (options.onEnded) options.onEnded();
    });
  }
  return audio;
}

function fadeEnvelope(from, to, durationMs, curve) {
  const duration = Math.max(0, Number.isFinite(durationMs) ? durationMs : 0);
  return {
    from,
    to,
    start: showAudioNow(),
    duration,
    curve: curve || 'equal-power',
  };
}

function updateEnvelope(track, now) {
  const fade = track.fade;
  if (!fade) {
    track.envelope = 1;
    return true;
  }
  const progress = fade.duration <= 0 ? 1 : Math.min(1, Math.max(0, (now - fade.start) / fade.duration));
  const shaped = fadeCurve(fade.curve, progress);
  track.envelope = fade.from + (fade.to - fade.from) * shaped;
  if (progress >= 1) {
    track.envelope = fade.to;
    track.fade = null;
    return true;
  }
  return false;
}

function ensureShowTicker() {
  if (showAudio.ticker !== null) return;
  if (!showAudio.plan && !showAudio.current && showAudio.outgoing.size === 0 && showAudio.sfx.size === 0) return;
  const timer = setTimeout(showAudioTick, 50);
  timer?.unref?.();
  showAudio.ticker = timer;
}

function speechLevelNow() {
  let level = 0;
  try {
    const speech = liveSpeechPlayer.stats();
    const active = Boolean(speech?.activeUtteranceId || speech?.playingUtteranceId || speech?.engine?.state === 'playing');
    if (active) {
      const peak = speech?.engine?.peak;
      level = Math.max(level, Number.isFinite(peak) && peak > 0 ? peak : 1);
    }
  } catch {
    // Diagnostics absence is not evidence of speech.
  }
  if (narration.playingSlide >= 0 && !AUDIO.paused) level = Math.max(level, 1);
  return level;
}

function showAudioTick() {
  showAudio.ticker = null;
  const now = showAudioNow();
  let anyActive = false;

  if (showAudio.current) {
    updateEnvelope(showAudio.current, now);
    applyTrackVolume(showAudio.current);
    anyActive = true;
  }
  for (const track of [...showAudio.outgoing]) {
    const done = updateEnvelope(track, now);
    applyTrackVolume(track);
    if (done && track.envelope <= 1e-4) {
      showAudio.outgoing.delete(track);
      cleanupTrack(track);
    } else {
      anyActive = true;
    }
  }
  for (const track of [...showAudio.sfx]) {
    const done = updateEnvelope(track, now);
    applyTrackVolume(track);
    if (done && track.fade && track.fade.to === 0) {
      showAudio.sfx.delete(track);
      cleanupTrack(track);
    } else {
      anyActive = true;
    }
  }

  const level = showAudio.plan ? speechLevelNow() : 0;
  const ducking = mixPlan.snapshot().ducking.state;
  if (showAudio.plan && (level > 0 || ducking.active || ducking.mode !== 'idle')) {
    const envelope = mixPlan.updateDuckEnvelope(level, now);
    showAudio.duckAmount = envelope.amount;
    if (music.playing) applyMusicGain(false);
    applyShowAudioGains();
  }

  if (anyActive || (showAudio.plan && speechLevelNow() > 0)) ensureShowTicker();
}

function claimShowAudioOwner() {
  if (!narration.unlocked) return;
  if (showAudio.ownerState === 'owner') return;
  fetch('/api/stage/audio/owner', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...witnessHeaders() },
    body: JSON.stringify({ clientId: showAudio.clientId, role: 'stage' }),
  }).then((res) => {
    if (!res?.ok) return;
    return res.json().then((data) => {
      if (data?.owns === true) showAudio.ownerState = 'owner';
      else if (data?.state?.playbackOwner && data.state.playbackOwner !== showAudio.clientId) {
        showAudio.ownerState = 'yielded';
        stopShowAudio(true, 'yielded');
      }
      body.dataset.audioOwner = showAudio.ownerState;
    });
  }).catch(() => {
    // Ownership is a duplicate-playback guard, not a playback prerequisite.
  });
}

function releaseShowAudioOwner() {
  if (showAudio.ownerState !== 'owner') return;
  showAudio.ownerState = 'unknown';
  try {
    fetch('/api/stage/audio/owner', {
      method: 'POST',
      keepalive: true,
      headers: { 'content-type': 'application/json', ...witnessHeaders() },
      body: JSON.stringify({ clientId: showAudio.clientId, release: true }),
    }).catch(() => {});
  } catch {
    // ignore
  }
}

function startShowMusic(assetId, assignment, sceneId) {
  const asset = showAudio.assets.get(assetId);
  if (!asset) return null;
  if (showAudio.current && showAudio.current.assetId === assetId) {
    if (assignment?.persistent !== undefined) showAudio.current.persistent = assignment.persistent === true;
    if (assignment?.volume !== undefined) showAudio.current.baseVolume = assignment.volume;
    return showAudio.current;
  }
  const transitions = normalizeTransitionConfig(showAudio.plan?.transitions ?? showAudio.plan?.mixer?.transitions ?? {});
  const crossfadeMs = assignment?.crossfadeMs ?? asset.crossfadeMs ?? transitions.crossfadeMs;
  const fadeInMs = assignment?.fadeInMs ?? asset.fadeInMs ?? transitions.durationMs;
  const curve = assignment?.fadeCurve ?? asset.fadeCurve ?? transitions.curve;
  if (showAudio.current) {
    const previous = showAudio.current;
    previous.fade = fadeEnvelope(previous.envelope, 0, crossfadeMs, curve);
    showAudio.outgoing.add(previous);
    showAudio.current = null;
  }
  const audio = createShowTrack(asset, { loop: assignment?.loop !== false && asset.loop !== false });
  const track = {
    assetId,
    url: asset.url,
    audio,
    channel: 'music',
    baseVolume: clampGain(assignment?.volume ?? asset.volume ?? 0.7),
    persistent: assignment?.persistent === true,
    sceneId,
    envelope: 0,
    fade: fadeEnvelope(0, 1, fadeInMs, curve),
  };
  showAudio.current = track;
  const started = audio.play();
  if (started && typeof started.catch === 'function') started.catch(() => {
    if (showAudio.current === track) showAudio.current = null;
    cleanupTrack(track);
  });
  ensureShowTicker();
  applyShowAudioGains();
  return track;
}

function stopShowMusic(fadeMs = 0, curve = 'equal-power') {
  if (!showAudio.current) return;
  const current = showAudio.current;
  if (fadeMs > 0) {
    current.fade = fadeEnvelope(current.envelope, 0, fadeMs, curve);
    showAudio.outgoing.add(current);
    showAudio.current = null;
    ensureShowTicker();
  } else {
    showAudio.current = null;
    cleanupTrack(current);
    ensureShowTicker();
  }
}

function playShowSfx(assetId, options = {}) {
  const asset = showAudio.assets.get(assetId);
  if (!asset) return null;
  const channel = options.channel === 'narration' ? 'narration' : 'sfx';
  const fadeMs = options.fadeMs ?? asset.fadeInMs ?? 0;
  const curve = options.fadeCurve ?? asset.fadeCurve ?? 'equal-power';
  const audio = createShowTrack(asset, { loop: options.loop === true || asset.loop === true });
  if (options.loop !== true && asset.kind !== 'music') audio.loop = false;
  const track = {
    assetId,
    url: asset.url,
    audio,
    channel,
    baseVolume: clampGain(options.volume ?? asset.volume ?? 0.8),
    envelope: 0,
    fade: fadeEnvelope(0, 1, fadeMs, curve),
    loop: audio.loop,
  };
  showAudio.sfx.add(track);
  if (typeof audio.addEventListener === 'function') {
    audio.addEventListener('ended', () => {
      if (!track.loop) {
        showAudio.sfx.delete(track);
        cleanupTrack(track);
        ensureShowTicker();
      }
    });
  }
  const started = audio.play();
  if (started && typeof started.catch === 'function') started.catch(() => {
    showAudio.sfx.delete(track);
    cleanupTrack(track);
  });
  ensureShowTicker();
  applyShowAudioGains();
  return track;
}

function playShowCue(cue) {
  if (!cue || !showAudio.plan || !showAudioAllowed() || !showAudioOwnsPlayback()) return;
  const asset = showAudio.assets.get(cue.asset);
  if (!asset) return;
  if (cue.action === 'stop') {
    stopShowAudio(true, `cue:${cue.id}`);
    return;
  }
  if (cue.action === 'duck') {
    mixPlan.duckMusic(true, { depth: cue.volume ?? mixPlan.duckingConfig().depth, amount: 1 });
    return;
  }
  if (cue.channel === 'music' && cue.action !== 'stop') {
    if (cue.action === 'crossfade') {
      startShowMusic(cue.asset, {
        volume: cue.volume,
        loop: cue.loop,
        crossfadeMs: cue.fadeMs,
        fadeInMs: cue.fadeMs,
        fadeCurve: cue.fadeCurve,
      }, showAudio.lastSceneId);
    } else {
      startShowMusic(cue.asset, {
        volume: cue.volume,
        loop: cue.loop,
        fadeInMs: cue.fadeMs,
        fadeCurve: cue.fadeCurve,
      }, showAudio.lastSceneId);
    }
    return;
  }
  playShowSfx(cue.asset, {
    channel: cue.channel === 'narration' ? 'narration' : 'sfx',
    volume: cue.volume,
    fadeMs: cue.fadeMs,
    fadeCurve: cue.fadeCurve,
    loop: cue.loop === true,
  });
}

function fireAudioCues(sceneId, trigger, visualId = null) {
  if (!showAudio.plan) return;
  const cues = showAudio.plan.cues.filter((cue) => cue.sceneId === sceneId && cue.trigger === trigger);
  for (const cue of cues) {
    if (trigger === 'visual' && cue.syncTo && visualId && cue.syncTo !== visualId) continue;
    if (cue.offsetMs > 0) scheduleShowTimer(() => playShowCue(cue), cue.offsetMs);
    else playShowCue(cue);
  }
}

function applyShowSceneAssignment(sceneId) {
  if (!showAudio.plan) return;
  const assignment = showAudio.plan.scenes?.[sceneId] ?? null;
  if (assignment?.intermission) {
    // Music-only intermission: suppress narration/SFX, keep the bed.
    if (narration.playingSlide !== -1) cancelClip();
  }
  const desired = assignment?.music ?? (showAudio.current?.persistent ? showAudio.current.assetId : null);
  if (desired) {
    startShowMusic(desired, assignment, sceneId);
  } else if (showAudio.current && !showAudio.current.persistent) {
    const transitions = normalizeTransitionConfig(showAudio.plan?.transitions ?? showAudio.plan?.mixer?.transitions ?? {});
    const fadeOutMs = assignment?.fadeOutMs ?? transitions.durationMs;
    const curve = assignment?.fadeCurve ?? transitions.curve;
    stopShowMusic(fadeOutMs, curve);
  }
  if (!assignment?.intermission) {
    for (const assetId of assignment?.sfx ?? []) playShowSfx(assetId);
    fireAudioCues(sceneId, 'scene-enter');
  }
}

function applySoundstageState(state) {
  if (!showAudio.plan) {
    if (showAudio.current || showAudio.outgoing.size || showAudio.sfx.size) stopShowAudio(true, 'no-plan');
    return;
  }
  const sceneId = typeof state?.sceneId === 'string' ? state.sceneId : null;
  const visualId = typeof state?.visualId === 'string' ? state.visualId : null;
  const sceneKey = `${showAudio.plan.productionId}#${showAudio.plan.productionRevision}#${sceneId ?? ''}`;
  if (!showAudioAllowed()) {
    if (sceneId && showAudio.blockedSceneKey !== sceneKey) showAudio.blockedSceneKey = sceneKey;
    if (showAudio.current || showAudio.outgoing.size || showAudio.sfx.size) stopShowAudio(true, 'gate');
    return;
  }
  if (!showAudioOwnsPlayback()) {
    if (showAudio.current || showAudio.outgoing.size || showAudio.sfx.size) stopShowAudio(true, 'yielded');
    return;
  }
  if (showAudio.blockedSceneKey === sceneKey) return;
  if (showAudio.blockedSceneKey && showAudio.blockedSceneKey !== sceneKey) showAudio.blockedSceneKey = null;

  const sceneChanged = sceneId !== showAudio.lastSceneId;
  const visualChanged = visualId !== showAudio.lastVisualId;

  if (sceneChanged) {
    if (showAudio.lastSceneId) fireAudioCues(showAudio.lastSceneId, 'scene-exit');
    clearShowTimers();
    applyShowSceneAssignment(sceneId);
  } else if (showAudio.planEpoch !== showAudio.appliedEpoch) {
    applyShowSceneAssignment(sceneId);
  } else if (!showAudio.current && showAudio.plan.scenes?.[sceneId]?.music) {
    const assignment = showAudio.plan.scenes[sceneId];
    if (assignment.music) startShowMusic(assignment.music, assignment, sceneId);
  }
  if (sceneChanged || visualChanged) {
    if (sceneId && !showAudio.plan.scenes?.[sceneId]?.intermission) fireAudioCues(sceneId, 'visual', visualId);
  }
  showAudio.lastSceneId = sceneId;
  showAudio.lastVisualId = visualId;
  showAudio.appliedEpoch = showAudio.planEpoch;
  body.dataset.soundstage = showAudio.current ? 'playing' : showAudio.plan ? 'ready' : 'idle';
  ensureShowTicker();
}

function applyAudioPlan(plan) {
  if (!plan || plan.active === false) {
    stopShowAudio(true, 'plan-cleared');
    showAudio.plan = null;
    showAudio.assets.clear();
    showAudio.planKey = null;
    showAudio.planEpoch += 1;
    showAudio.lastSceneId = null;
    showAudio.lastVisualId = null;
    showAudio.blockedSceneKey = null;
    body.dataset.soundstage = 'idle';
    return;
  }
  const key = `${plan.productionId}#${plan.productionRevision}`;
  if (showAudio.planKey === key) {
    showAudio.plan = plan;
    return;
  }
  stopShowAudio(true, 'plan-changed');
  showAudio.plan = plan;
  showAudio.planKey = key;
  showAudio.planEpoch += 1;
  showAudio.lastSceneId = null;
  showAudio.lastVisualId = null;
  showAudio.blockedSceneKey = null;
  showAudio.assets.clear();
  for (const asset of plan.assets ?? []) {
    if (asset && typeof asset.id === 'string' && typeof asset.url === 'string') showAudio.assets.set(asset.id, asset);
  }
  if (plan.mixer) {
    const preset = normalizeMixerPreset({
      ...plan.mixer,
      master: { ...(plan.mixer.master ?? {}), emergencyMuted: undefined },
    });
    mixPlan.applyPreset(preset);
  }
  if (plan.ducking) mixPlan.configureDucking(plan.ducking);
  if (plan.transitions) mixPlan.setTransitions(plan.transitions);
  body.dataset.soundstage = 'ready';
  bindShowGainListener();
  applyShowAudioGains();
  if (lastState) applySoundstageState(lastState);
}

function blockShowSceneForSafety() {
  if (showAudio.plan && lastState) {
    const sceneId = typeof lastState.sceneId === 'string' ? lastState.sceneId : '';
    showAudio.blockedSceneKey = `${showAudio.plan.productionId}#${showAudio.plan.productionRevision}#${sceneId}`;
  }
}

function applyAudioCommand(payload) {
  if (!payload || typeof payload !== 'object') return;
  if (payload.action === 'emergency-mute') {
    showAudio.emergencyMuted = true;
    mixPlan.setEmergencyMute(true);
    invalidateMusicRequest();
    stopMusic(true);
    blockShowSceneForSafety();
    stopShowAudio(true, 'emergency-mute');
    liveSpeechPlayer.stop('emergency-mute');
    if (narration.playingSlide !== -1) cancelClip();
    body.dataset.emergencyMute = 'true';
    return;
  }
  if (payload.action === 'clear-emergency-mute') {
    showAudio.emergencyMuted = false;
    mixPlan.clearEmergencyMute();
    body.dataset.emergencyMute = 'false';
    if (lastState) applySoundstageState(lastState);
    return;
  }
  if (payload.action === 'stop-all') {
    invalidateMusicRequest();
    stopMusic(true);
    blockShowSceneForSafety();
    stopShowAudio(true, 'stop-all');
    liveSpeechPlayer.stop('stop-all');
    if (narration.playingSlide !== -1) cancelClip();
    return;
  }
  if (payload.action === 'cue' && typeof payload.cueId === 'string' && showAudio.plan) {
    const cue = showAudio.plan.cues.find((entry) => entry.id === payload.cueId);
    if (cue) playShowCue(cue);
  }
}

function applyAudioOwner(payload) {
  if (!payload || typeof payload !== 'object') return;
  if (payload.owner && payload.owner !== showAudio.clientId) {
    showAudio.ownerState = 'yielded';
    stopShowAudio(true, 'yielded');
    body.dataset.audioOwner = 'yielded';
    return;
  }
  if (payload.owner === showAudio.clientId) {
    showAudio.ownerState = 'owner';
    body.dataset.audioOwner = 'owner';
    if (lastState) applySoundstageState(lastState);
    return;
  }
  showAudio.ownerState = 'unknown';
  body.dataset.audioOwner = 'unknown';
}

bindShowGainListener();

// --- pre-show audio preparation -------------------------------------------
//
// Browser autoplay is document-specific: a director click in another window
// cannot grant playback to this page. The audience document therefore exposes
// one pre-show gesture, then removes it so the projection is clean while the
// show is running. The director console reports whether this document is armed,
// blocked or unknown; it never claims a click elsewhere made this page audible.

let lastAudioReport = '';

function reportAudio(phase, reason = '') {
  const key = `${phase}|${reason}`;
  if (key === lastAudioReport) return;
  lastAudioReport = key;
  fetch('/api/stage/audio/report', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...witnessHeaders() },
    body: JSON.stringify({ phase, reason }),
  }).catch(() => {
    lastAudioReport = '';
  });
}

function ensureAudioPrep() {
  if (narration.unlocked) return;
  if (document.getElementById('audio-prep')) return;
  const strip = document.createElement('div');
  strip.id = 'audio-prep';
  strip.setAttribute('role', 'status');
  strip.textContent = 'Click once to prepare audio for this screen.';
  Object.assign(strip.style, {
    position: 'fixed', left: '50%', bottom: '1.6rem', transform: 'translateX(-50%)',
    padding: '.6rem 1rem',
    font: '500 14px/1.3 Inter, ui-sans-serif, system-ui, sans-serif',
    color: '#f6e9d2', background: 'rgba(35, 22, 11, 0.88)',
    border: '1px solid rgba(242, 169, 59, 0.55)',
    borderRadius: '999px', zIndex: '10', pointerEvents: 'none',
    boxShadow: '0 10px 30px rgba(0, 0, 0, 0.35), 0 0 22px rgba(242, 169, 59, 0.16)',
  });
  document.body.appendChild(strip);
  const unlock = () => {
    if (narration.unlocked) return;
    narration.unlocked = true;
    strip.remove();
    document.removeEventListener('pointerdown', unlock, true);
    // Preparing audio grants permission; it does not start narration or music.
    // Any play request that arrived before preparation is invalidated here so
    // this gesture (or a later state render/recovery) cannot make it audible.
    if (music.requested || music.playing) {
      invalidateMusicRequest();
      stopMusic(true);
      reportMusic();
    }
    stopShowAudio(true, 'unlock');
    showAudio.blockedSceneKey = null;
    liveSpeechPlayer.arm();
    syncLiveSpeechGate();
    claimShowAudioOwner();
    reportAudio('armed', 'pre-show gesture accepted');
  };
  document.addEventListener('pointerdown', unlock, { once: true, capture: true });
  reportAudio('locked', 'pre-show gesture required');
}

function applyNarrationInfo(detail) {
  const info = detail ?? {};
  if (typeof info.enabled === 'boolean') narration.enabled = info.enabled;
  // The manifest calls this `slides`, and that is the name on the wire
  // (server/narration.ts, and the narration-available frame in
  // server/stage-http.ts). This function also accepts `clips` for the in-page
  // API that used it first; `slides` wins when both are present.
  //
  // HISTORY, because an earlier version of this comment was wrong and shipped:
  // this was once described as a fix for "the client read `clips` while the
  // server writes `slides`". No such defect existed. At 5c56891 and 04c4870
  // this function already read info.slides; it was simply never called from
  // the stage event stream, because no narration-available listener existed.
  // That missing listener -- F12 -- was the entire live defect, and it is the
  // line inside connect() that actually made narration work. The rewrite in
  // this function was a refactor with no behavioural change. Full retraction:
  // tests/stage-client.test.ts, above "the real 8-slide frame" test.
  const map = info.slides ?? info.clips;
  if (map && typeof map === 'object') narration.clips = map;
  if (typeof info.problem === 'string') narration.problem = info.problem;
  if (info.enabled && !narration.unlocked) ensureAudioPrep();
  if (!info.enabled) cancelClip();
}

window.addEventListener('stagemind:narration', (event) => {
  applyNarrationInfo(event.detail);
});

// --- music control from the director ---------------------------------------

function applyMusicInfo(detail) {
  const info = detail ?? {};
  if (typeof info.available === 'boolean') {
    music.available = info.available;
    if (!info.available) music.problem = 'no music asset';
  }
  if (info.available && !narration.unlocked) ensureAudioPrep();
  if (typeof info.url === 'string' && info.url) music.url = info.url;
  if (typeof info.volume === 'number') setMusicVolume(info.volume);
  if (!music.available) {
    invalidateMusicRequest();
    killMusic();
    body.dataset.music = 'unavailable';
  }
}

function applyMusicCommand(action) {
  switch (action) {
    case 'play':
      music.requested = true;
      if (music.playing) break;
      music.problem = '';
      // An unlock may have been pressed before the operator reached this
      // control; startMusic re-checks the gate itself, so this is safe either
      // way. It never bypasses the gate -- a stopped or muted deck stays silent.
      startMusic();
      break;
    case 'stop':
      invalidateMusicRequest();
      stopMusic(false);
      break;
    case 'volume':
      break; // handled by applyMusicInfo carrying the value
    default:
      break;
  }
  reportMusic();
}

function reportMusic() {
  window.dispatchEvent(new CustomEvent('stagemind:music-state', {
    detail: {
      available: music.available,
      requested: music.requested,
      playing: music.playing,
      volume: music.volume,
      problem: music.problem,
    },
  }));
  // Tell the SERVER what we observed. The audience client owns the <audio>
  // element, so it is the only thing on the network that can say "yes, it is
  // really sounding" -- without this, the server's 'starting' never resolves
  // and the remote operator is left guessing. Fire-and-forget: an ack we could
  // not deliver must never disturb playback, so a failure is swallowed and the
  // next report will correct the record.
  const phase = music.playing ? 'playing' : music.problem ? 'blocked' : 'idle';
  postMusicReport({ phase, reason: music.problem || '', volume: music.volume });
}

let lastReport = '';


/**
 * The witness credential, read from the meta tag the server put on this page.
 *
 * It is re-read rather than cached in memory because a scheduled reload of the
 * page is the only way to renew it; a stale value in a variable would keep
 * knocking at a door that has closed.
 */
function witnessToken() {
  const meta = document.querySelector('meta[name="stage-witness"]');
  return meta ? meta.getAttribute('content') : '';
}

/**
 * Was this browser SERVED WITHOUT AUTHORITY to speak?
 *
 * The server still serves the page to any LAN device -- it is a screen in a
 * room, and the shell has to load before anyone can decide whether that browser
 * belongs there. What it withholds is the credential. So a browser that is not
 * admitted gets `stage-witness-denied` instead of a token, and it must SAY SO on
 * the screen.
 *
 * A blank stage that looks identical to a working one is the failure this
 * exists to prevent: an operator with an unadmitted laptop would see a calm,
 * empty console and assume silence, when what they have is blindness.
 */
function witnessDenied() {
  try {
    return document.querySelector('meta[name="stage-witness-denied"]') !== null;
  } catch {
    return false;
  }
}

function announceNotAdmitted() {
  // A missing notice must never take down the audio or the stream. The server
  // side is the actual boundary; this is a courtesy to the person in the room,
  // so every step here is allowed to fail quietly.
  try {
    if (!witnessDenied()) return;
    if (document.getElementById('not-admitted')) return;
    const host = document.getElementById('stage') ?? document.body;
    if (!host || typeof host.appendChild !== 'function') return;
    const note = document.createElement('p');
    note.id = 'not-admitted';
    note.setAttribute('role', 'alert');
    // Deliberately plain and factual: it names what is wrong and who fixes it,
    // without blaming the person standing in front of the screen.
    note.textContent =
      'This browser is not admitted to the audience seat, so it cannot confirm what the room is hearing. Ask the operator to admit it from the director console.';
    host.appendChild(note);
  } catch {
    /* see above */
  }
}

function witnessHeaders() {
  const token = witnessToken();
  return token ? { 'x-stage-witness': token } : {};
}

/**
 * Get a fresh witness without reloading the page.
 *
 * Reloading would restart the audio element and interrupt exactly the sound we
 * are trying to describe, so renewal must not go through the page. This swaps
 * the meta tag in place; the next report carries the new credential.
 */
function refreshWitness() {
  fetch('/api/stage/witness', { cache: 'no-store' })
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => {
      if (!data || !data.token) return;
      let meta = document.querySelector('meta[name="stage-witness"]');
      if (!meta) {
        meta = document.createElement('meta');
        meta.setAttribute('name', 'stage-witness');
        document.head.appendChild(meta);
      }
      meta.setAttribute('content', data.token);
      meta.setAttribute('data-expires', String(data.expiresAt));
    })
    .catch(() => {
      // No witness means no reports until the page is reloaded. Silence here is
      // honest: the server will keep the last belief rather than be told wrong.
    });
}

function postMusicReport(payload) {
  // De-duplicate: reportMusic is called from the render path, which runs often.
  // Re-posting an identical observation on every render would be noise on the
  // wire and would bump nothing server-side anyway (confirmed -> same phase is
  // a no-op there), but the bytes are free to save.
  const key = `${payload.phase}|${payload.reason}|${payload.volume}`;
  if (key === lastReport) return;
  lastReport = key;
  // The server will not accept a report from an anonymous caller: anyone on the
  // LAN could otherwise announce "idle" over a sounding rehearsal and the
  // operator's console would display a calm, wrong answer. We present the
  // short-lived credential the page was served with. It expires in seconds and
  // authorises nothing except describing the bed we already hear.
  fetch('/api/stage/music/report', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...witnessHeaders() },
    body: JSON.stringify(payload),
  }).then((res) => {
    // 403 is not an expired credential, it is a browser that was never admitted.
    // Refreshing would be the purest form of asking the same door politely in a
    // loop: the answer cannot change without the OPERATOR acting. So this one
    // stops asking and puts the reason on the screen.
    if (res.status === 403) {
      lastReport = '';
      announceNotAdmitted();
      return;
    }
    // An expired witness is not a failed report of the world, it is a stale
    // permission to speak. Refresh it so the NEXT change is heard, and say so
    // only once rather than looping on a 401.
    if (res.status === 401) {
      lastReport = '';
      refreshWitness();
    }
  }).catch(() => {
    // Not reported. Let the next real transition try again rather than
    // retrying in a loop -- the narration autoplay bug, repeated.
    lastReport = '';
  });
}

window.addEventListener('stagemind:music', (event) => {
  const detail = event.detail ?? {};
  applyMusicInfo(detail);
  if (typeof detail.action === 'string') applyMusicCommand(detail.action);
});

// The clip map arrives on the stage event stream, as a narration-available
// event sent to each subscriber when it connects. It is NOT fetched over HTTP:
// /api/stage/narration is director-only, so a real audience laptop on the LAN
// would get 401 and narration would be permanently silent -- which is exactly
// what happened when this page tried to fetch it. The stream is open to the
// room, so the map reaches the room.

// Expose the engine for the director console when it shares this page. The
// director usually talks over the event stream instead; this is the same state.
window.__narration = { state: narration, cancel: cancelClip, play: playSlide };
window.__liveSpeech = liveSpeechPlayer;
window.__syncLiveSpeechGate = syncLiveSpeechGate;
ensureAudioPrep();
window.__music = { state: music, start: startMusic, stop: stopMusic, setVolume: setMusicVolume };
window.__soundstage = {
  state: () => showAudio,
  mixer: mixPlan,
  plan: () => showAudio.plan,
  applyPlan: applyAudioPlan,
  command: applyAudioCommand,
  tick: showAudioTick,
  stop: () => stopShowAudio(true, 'operator'),
};
window.__liveSketch = { engine: liveSketchEngine, snapshot: () => liveSketchEngine.snapshot(), finish: () => liveSketchEngine.finishNow(), isEnabled: () => liveSketchEngine.isEnabled(), isPaused: () => liveSketchEngine.isPaused(), hasQueue: () => liveSketchEngine.hasQueue() };
window.__webStage = { client: webStageClient, renderer: webStageRenderer, state: () => webStageClient.state(), stats: () => webStageRenderer?.stats() ?? null, resync: () => resyncWebStage(), handlePayload: (p) => handleWebStagePayload(p) };
window.__applyMusicGain = applyMusicGain;
window.__setSlide = (n) => { narration.playingSlide = n; };

function connect() {
  const source = new EventSource('/api/stage/events?role=stage');
  source.addEventListener('open', () => {
    body.dataset.link = 'live';
    syncLiveSpeechGate();
    claimShowAudioOwner();
    if (webStageClient.state().hasBaseline) void resyncWebStage();
  });
  source.addEventListener('state', (event) => {
    try {
      const parsed = JSON.parse(event.data);
      render(parsed.payload ?? {});
    } catch {
      // A malformed frame is ignored; the next one will fix the screen.
    }
  });
  // The clip map arrives here, pushed by the server to every subscriber on
  // connect. Without this listener the map never reaches narration.clips, and
  // however correct the server is, nothing can play. This listener IS the fix
  // for the seam that failed twice -- F1 (map never delivered) and F12 (map
  // delivered, nothing subscribed). A third failure was once claimed here
  // against applyNarrationInfo's key handling; that defect did not exist. See
  // the HISTORY note in applyNarrationInfo.
  source.addEventListener('narration-available', (event) => {
    try {
      applyNarrationInfo(JSON.parse(event.data)?.payload ?? {});
    } catch {
      // A malformed frame is not worth breaking the stage over; the next
      // connect will resend the map.
    }
  });
  // Whether a score exists arrives the same way, per subscriber, so a laptop
  // that joins late learns it without polling and without a director fetch.
  source.addEventListener('music-available', (event) => {
    try {
      applyMusicInfo(JSON.parse(event.data)?.payload ?? {});
    } catch {
      // Malformed frame: ignore, the next connect resends.
    }
  });
  // Director verbs for the bed. The audience client owns the audio element, so
  // it is the only thing that can act on these.
  source.addEventListener('visual-update', (event) => {
    try {
      const payload = JSON.parse(event.data)?.payload ?? {};
      handleVisualUpdatePayload(payload);
    } catch {
      // A malformed update is ignored; the next state render re-syncs.
    }
  });
  source.addEventListener('live-sketch', (event) => {
    try {
      const payload = JSON.parse(event.data)?.payload ?? {};
      handleLiveSketchControlPayload(payload);
    } catch {
      // A malformed control frame is ignored; the next control/state re-syncs.
    }
  });
  source.addEventListener('web-stage', (event) => {
    try {
      const payload = JSON.parse(event.data)?.payload ?? {};
      handleWebStagePayload(payload);
    } catch {
      // A malformed Web Stage frame is ignored; snapshot resync restores truth.
    }
  });
  source.addEventListener('music-command', (event) => {
    try {
      const payload = JSON.parse(event.data)?.payload ?? {};
      if (typeof payload.volume === 'number') setMusicVolume(payload.volume);
      if (typeof payload.action === 'string') applyMusicCommand(payload.action);
    } catch {
      // Ignore; a bad verb must not throw inside the stream handler.
    }
  });
  source.addEventListener('audio-plan', (event) => {
    try {
      applyAudioPlan(JSON.parse(event.data)?.payload ?? null);
    } catch {
      // A malformed plan must not break the stage stream.
    }
  });
  source.addEventListener('audio-command', (event) => {
    try {
      applyAudioCommand(JSON.parse(event.data)?.payload ?? {});
    } catch {
      // A malformed control verb is ignored.
    }
  });
  source.addEventListener('audio-owner', (event) => {
    try {
      applyAudioOwner(JSON.parse(event.data)?.payload ?? {});
    } catch {
      // ignore malformed ownership metadata
    }
  });
  source.addEventListener('live-speech', (event) => {
    try {
      liveSpeechPlayer.handleEvent(JSON.parse(event.data)?.payload ?? {});
    } catch {
      // A malformed speech frame is ignored; late frames are dropped by the player.
    }
  });

  source.addEventListener('narration-command', (event) => {
    try {
      const action = JSON.parse(event.data)?.payload?.action;
      // Maybe: play is still gated by mayPlay() inside playSlide(), so a stale
      // or hostile play command during a stop cannot make sound.
      if (action === 'play') {
        // Resume the paused clip if it is still this slide's; pause keeps
        // playingSlide set precisely so that play() continues mid-sentence
        // instead of restarting from the top, which reads as a fault.
        if (narration.playingSlide === narration.slide && AUDIO.src) {
          const resumed = AUDIO.play();
          if (resumed && typeof resumed.catch === 'function') resumed.catch(() => {});
          body.dataset.narrating = 'true';
        } else {
          playSlide(narration.slide);
        }
      } else if (action === 'pause') {
        if (!AUDIO.paused) AUDIO.pause();
        // Keep playingSlide: this clip is paused, not abandoned. Clearing it
        // would make the next Play start the slide again from the beginning.
        body.dataset.narrating = 'false';
      } else if (action === 'stop') cancelClip();
    } catch {
      // A malformed frame is ignored; state frames keep the stage correct.
    }
  });
  source.addEventListener('error', () => {
    // EventSource retries on its own. We only report the gap honestly.
    body.dataset.link = 'lost';
    liveSpeechPlayer.stop('stream-lost');
  });
  return source;
}

const source = connect();

// Say it up front, not after the first failed report: a browser that was served
// without authority should not present a calm, working-looking console for even
// one second longer than necessary.
announceNotAdmitted();

// Ask for a fresh state on focus: a screen that has been asleep may have missed
// revisions while its connection silently died.
window.addEventListener('focus', () => {
  void fetch('/api/stage/state')
    .then((r) => (r.ok ? r.json() : null))
    .then((state) => {
      if (state) {
        render(state);
        body.dataset.link = 'live';
      }
    })
    .catch(() => {
      body.dataset.link = 'lost';
    });
  if (webStageClient.state().hasBaseline) void resyncWebStage();
});

// Best-effort cleanup on unload. The server drops a subscriber whose socket
// closes, so a missed call here leaks nothing.
window.addEventListener('pagehide', () => {
  releaseShowAudioOwner();
  stopShowAudio(true, 'pagehide');
  source.close();
});
