import { renderVisual } from './visual.js';
import { createLiveSpeechPlayer, liveSpeechAllowedState } from './live-speech-player.js';
import { mountVoiceLab } from './voice-lab.js';
import { createMicrophoneCapture } from './microphone-capture.js';
import { mountSoundstage } from './soundstage.js';
import { mountLivingSceneBlock } from './living-scenes.js';
import { mountLivingLabBlock } from './living-lab.js';
import { isLivingLabSceneId } from './living-worlds-renderers.js';

// Director console. The only client that sends commands.
//
// Everything it shows is derived from the server's state: it never assumes a
// command succeeded. If the server refuses, the refusal is printed and the UI
// re-renders from the state the server kept -- which is why a double-click
// cannot skip a slide or a stray keypress cannot quietly un-Stop the house.

const body = document.body;
const statusEl = document.getElementById('status');
const previewEl = document.getElementById('preview');
const previewBodyEl = document.getElementById('preview-body');
const notesEl = document.getElementById('notes');
const counterEl = document.getElementById('counter');
const linkEl = document.getElementById('link');
const stripProductionEl = document.getElementById('strip-production');
const stripSceneEl = document.getElementById('strip-scene');
const stripModeEl = document.getElementById('strip-mode');
const providerSummaryEl = document.getElementById('provider-summary');
const workspaceNavEl = document.getElementById('workspace-nav');
const firstRunEl = document.getElementById('first-run');
const firstRunHideBtn = document.getElementById('first-run-hide');

const nextBtn = document.getElementById('next');
const prevBtn = document.getElementById('prev');
const muteBtn = document.getElementById('mute');
const stopBtn = document.getElementById('stop');
const clearBtn = document.getElementById('clear');
const modeButtons = {
  slides: document.getElementById('mode-slides'),
  blank: document.getElementById('mode-blank'),
  blackout: document.getElementById('mode-blackout'),
  discuss: document.getElementById('mode-discuss'),
  explore: document.getElementById('mode-explore'),
  break: document.getElementById('mode-break'),
  paused: document.getElementById('pause'),
  demo: document.getElementById('demo'),
  eli: document.getElementById('eli'),
};
const modeIds = {
  slides: 'mode-slides',
  blank: 'mode-blank',
  blackout: 'mode-blackout',
  discuss: 'mode-discuss',
  explore: 'mode-explore',
  break: 'mode-break',
  paused: 'pause',
  demo: 'demo',
  eli: 'eli',
};
const welcomeBtn = document.getElementById('welcome');
const startShowBtn = document.getElementById('start-show');
const continueBtn = document.getElementById('continue');

const providerStatusEl = document.getElementById('provider-status');
const providerDetailsEl = document.getElementById('provider-details');
const providerKeyEl = document.getElementById('provider-key');
const providerRevealBtn = document.getElementById('provider-reveal');
const providerTestCurrentBtn = document.getElementById('provider-test-current');
const providerTestCandidateBtn = document.getElementById('provider-test-candidate');
const providerApplyBtn = document.getElementById('provider-apply');
const providerDiagEl = document.getElementById('provider-diag');

let current = null;
let inFlight = false;
let notesFor = null; // slide index whose notes are on screen
const directorLiveSpeech = createLiveSpeechPlayer({ owner: 'director' });
window.__directorLiveSpeech = directorLiveSpeech;
let productionMicController = null;
let productionConversationActivity = null;
window.addEventListener('pointerdown', () => directorLiveSpeech.arm(), { once: true });
window.addEventListener('keydown', () => directorLiveSpeech.arm(), { once: true });

const reportedProblems = new Set();

function reportDirectorProblem(message) {
  const text = String(message);
  if (reportedProblems.has(text)) return;
  reportedProblems.add(text);
  let alertEl = document.getElementById('director-alert');
  if (!alertEl) {
    const host = document.body ?? document.documentElement;
    if (!host || typeof document.createElement !== 'function') return;
    alertEl = document.createElement('div');
    alertEl.id = 'director-alert';
    alertEl.setAttribute('role', 'alert');
    alertEl.style.cssText =
      'position:sticky;top:0;z-index:1000;background:#5a1a1d;color:#fff;padding:.6rem;border-bottom:1px solid #e5484d;font-weight:600;';
    if (typeof host.prepend === 'function') host.prepend(alertEl);
    else host.appendChild(alertEl);
  }
  if (alertEl) {
    alertEl.hidden = false;
    alertEl.textContent = alertEl.textContent ? `${alertEl.textContent} ${text}` : text;
  }
}

function requireElement(el, id, purpose) {
  if (!el) {
    reportDirectorProblem(
      `Director console: required element #${id} (${purpose}) is missing. Other ready controls, including STOP when present, remain active.`,
    );
    return null;
  }
  return el;
}

function initializePanel(name, fn) {
  try {
    const result = fn();
    if (result && typeof result.catch === 'function') {
      result.catch((error) => reportDirectorProblem(`Director panel ${name} failed: ${error?.message ?? error}`));
    }
    return result;
  } catch (error) {
    reportDirectorProblem(`Director panel ${name} failed: ${error?.message ?? error}`);
    return null;
  }
}

// --- Living Hive atmosphere controls ---------------------------------------
// Locally persisted preferences; the same origin's audience stage reads them.
// Reduced-motion from the OS always wins and is reflected in the status text.

const atmosphereRefs = {
  intensity: document.getElementById('hive-intensity'),
  intensityValue: document.getElementById('hive-intensity-value'),
  staticMode: document.getElementById('hive-static-motion'),
  projector: document.getElementById('hive-projector-contrast'),
  status: document.getElementById('atmosphere-status'),
  reducedNote: document.getElementById('atmosphere-reduced-note'),
};

function syncAtmosphereUi(config) {
  const next = config ?? { intensity: 100, static: false, contrast: 'standard', reducedMotion: false };
  const intensity = Number.isFinite(Number(next.intensity)) ? Math.max(0, Math.min(100, Number(next.intensity))) : 100;
  if (atmosphereRefs.intensity && typeof atmosphereRefs.intensity.value === 'string') {
    if (document.activeElement !== atmosphereRefs.intensity) atmosphereRefs.intensity.value = String(intensity);
  }
  if (atmosphereRefs.intensityValue) atmosphereRefs.intensityValue.textContent = `${intensity}%`;
  if (atmosphereRefs.staticMode) atmosphereRefs.staticMode.checked = Boolean(next.static);
  if (atmosphereRefs.projector) atmosphereRefs.projector.checked = next.contrast === 'projector';
  if (atmosphereRefs.status) {
    const motionText = next.reducedMotion
      ? 'Reduced motion: static frame'
      : next.static
        ? 'Static mode'
        : 'Animation on';
    const contrastText = next.contrast === 'projector' ? 'projector contrast' : 'standard contrast';
    atmosphereRefs.status.textContent = `${motionText} · intensity ${intensity}% · ${contrastText}`;
    atmosphereRefs.status.dataset.state = next.static ? 'static' : 'animated';
  }
  if (atmosphereRefs.reducedNote) {
    atmosphereRefs.reducedNote.textContent = next.reducedMotion
      ? 'Reduced-motion preference detected — the background is holding a still frame.'
      : 'Reduced-motion preference from the operating system always enables static mode.';
  }
}

initializePanel('atmosphere', () => {
  const api = globalThis.StageMindHive;
  let hiveHandle = null;
  if (api && typeof api.attachHiveBackground === 'function') {
    hiveHandle = api.attachHiveBackground({
      canvas: document.getElementById('hive-bg'),
      interactive: false,
      onChange: (config) => syncAtmosphereUi(config),
    });
  }
  let fallbackPrefs = { intensity: 100, static: false, contrast: 'standard' };
  if (hiveHandle?.getPreferences) fallbackPrefs = hiveHandle.getPreferences();
  const update = (partial) => {
    if (hiveHandle?.setPreferences) {
      hiveHandle.setPreferences(partial);
      return;
    }
    fallbackPrefs = { ...fallbackPrefs, ...partial };
    syncAtmosphereUi({ ...fallbackPrefs, reducedMotion: false });
  };
  const onIntensity = () => {
    const value = Number(atmosphereRefs.intensity?.value);
    if (Number.isFinite(value)) update({ intensity: value });
  };
  atmosphereRefs.intensity?.addEventListener('input', onIntensity);
  atmosphereRefs.intensity?.addEventListener('change', onIntensity);
  atmosphereRefs.staticMode?.addEventListener('change', () => {
    update({ static: Boolean(atmosphereRefs.staticMode?.checked) });
  });
  atmosphereRefs.projector?.addEventListener('change', () => {
    update({ contrast: atmosphereRefs.projector?.checked ? 'projector' : 'standard' });
  });
  if (hiveHandle?.getConfig) syncAtmosphereUi(hiveHandle.getConfig());
  else syncAtmosphereUi({ ...fallbackPrefs, reducedMotion: false });
});

function setStatus(text, error = false) {
  if (!statusEl) {
    if (error) reportDirectorProblem(text);
    return;
  }
  statusEl.textContent = text;
  statusEl.dataset.error = String(error);
}

function render(state) {
  if (!state || typeof state !== 'object') return;
  current = state;
  if (previewEl) previewEl.textContent = state.title || '(untitled slide)';
  if (previewBodyEl) previewBodyEl.textContent = state.body || '';
  if (counterEl) counterEl.textContent = `${state.slide + 1} / ${state.total}`;
  if (stripSceneEl) {
    const title = state.title || '(untitled scene)';
    stripSceneEl.textContent = `${state.slide + 1}/${state.total} · ${title}`;
  }
  if (stripModeEl) stripModeEl.textContent = state.stopped ? 'EMERGENCY STOP' : String(state.mode ?? 'slides');
  if (body) body.dataset.stopped = String(Boolean(state.stopped));

  for (const [mode, button] of Object.entries(modeButtons)) {
    if (!button) continue;
    button.setAttribute('aria-pressed', String(state.mode === mode));
    button.disabled = Boolean(state.stopped);
  }
  if (muteBtn) {
    muteBtn.setAttribute('aria-pressed', String(Boolean(state.muted)));
    muteBtn.textContent = state.muted ? 'Unmute voice' : 'Mute voice';
    muteBtn.disabled = Boolean(state.stopped);
  }
  if (nextBtn) nextBtn.disabled = Boolean(state.stopped);
  if (prevBtn) prevBtn.disabled = Boolean(state.stopped);
  if (stopBtn) {
    stopBtn.disabled = Boolean(state.stopped);
    stopBtn.dataset.armed = String(!state.stopped);
  }
  if (clearBtn) clearBtn.disabled = !state.stopped;

  if (notesEl && notesFor !== state.slide) void loadNotes(state.slide);
  directorLiveSpeech.setAllowed(liveSpeechAllowedState(state));
  if (!liveSpeechAllowedState(state) && productionMicController) {
    stopProductionMicrophoneLocal('safety', { notifyServer: false });
  }

  // Let the narration panel re-evaluate its buttons: a stop, mute or blackout
  // makes Play unavailable, and the console should show that rather than
  // letting the operator press something the server will refuse.
  window.dispatchEvent(new CustomEvent('stagemind:state-changed', { detail: state }));
}

async function loadNotes(slide) {
  notesFor = slide;
  if (!notesEl) return;
  try {
    const response = await fetch(`/api/stage/notes?slide=${slide}`);
    if (!response.ok) {
      notesEl.textContent = response.status === 401 ? 'Director authentication required for notes.' : '';
      return;
    }
    const data = await response.json();
    // Guard against a slower response for a slide we have already left.
    if (notesFor === slide) notesEl.textContent = data.notes ?? '';
  } catch {
    notesEl.textContent = '';
  }
}

async function send(command) {
  if (inFlight) return;
  inFlight = true;
  try {
    const response = await fetch('/api/stage/command', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(command),
    });
    const data = await response.json().catch(() => ({}));
    if (data.state) render(data.state);
    if (!response.ok) {
      // 409 is a legitimate refusal (end of deck, stopped). Show the reason.
      setStatus(data.refused ?? data.error ?? `Refused (${response.status}).`, response.status >= 500);
    } else if (data.changed) {
      setStatus(`${command.type} ok · rev ${data.state?.revision ?? '?'}`);
    } else {
      setStatus(`No change: ${data.refused ?? 'nothing to do'}.`);
    }
  } catch (error) {
    setStatus(`Command failed: ${error?.message ?? 'network error'}. The stage may not have changed.`, true);
  } finally {
    inFlight = false;
  }
}

// --- provider settings ------------------------------------------------------
//
// Status is a read: loading this panel never contacts the provider. Testing is
// an explicit metadata-only request. The input is never prefilled, is cleared
// the moment a test or apply is submitted, and is never written to storage,
// logs or a URL. Applied keys are session-only and the panel says so.

let providerState = null;

function providerWhen(ms) {
  if (typeof ms !== 'number') return 'never';
  try {
    return new Date(ms).toISOString();
  } catch {
    return 'unknown';
  }
}

function providerDiag(text, error = false) {
  if (!providerDiagEl) return;
  providerDiagEl.textContent = text;
  providerDiagEl.dataset.error = String(error);
}

function providerProbeSummary(probe) {
  if (!probe) return 'not checked';
  const bits = [
    probe.family,
    probe.status === null ? null : `HTTP ${probe.status}`,
    probe.code ? `code ${probe.code}` : null,
    probe.latencyMs === null ? null : `${probe.latencyMs} ms`,
    probe.requestId ? `req ${probe.requestId}` : null,
    probe.retryAfterSeconds === null ? null : `retry after ${probe.retryAfterSeconds}s`,
  ].filter(Boolean);
  return bits.join(' · ');
}

function renderProviderProbe(probe) {
  if (!probe) return;
  providerDiag(`${probe.message} [${providerProbeSummary(probe)}]`, probe.family !== 'authenticated');
}

function syncProviderButtons() {
  const hasCandidate = Boolean(providerKeyEl?.value);
  const blocked = providerState ? providerState.replacementAllowed === false : false;
  if (providerTestCandidateBtn) providerTestCandidateBtn.disabled = !hasCandidate;
  if (providerApplyBtn) providerApplyBtn.disabled = !hasCandidate || blocked;
}

function renderProviderStatus(status) {
  providerState = status;
  syncProviderSummary();
  updateFirstRunChecklist();
  if (!providerStatusEl || !providerDetailsEl) return;
  providerStatusEl.textContent = status.configured
    ? `Configured (${status.source}). Configured is not the same as valid.`
    : 'No API key configured in this process.';
  const probe = status.lastProbe;
  const lines = [
    `Configured: ${status.configured ? 'yes (not proof of validity)' : 'no'}`,
    `Effective source: ${status.source} · startup source: ${status.startupSource}`,
    `Model: ${status.model}`,
    `Last checked: ${providerWhen(status.lastCheckedAt)}`,
    `Latency: ${probe && probe.latencyMs !== null ? `${probe.latencyMs} ms` : 'unknown'}`,
    `Credential authentication: ${
      probe ? (probe.metadataAuthenticated ? 'metadata authenticated' : probe.credentialAccepted ? 'accepted but metadata restricted' : 'not authenticated') : 'not checked'
    }`,
    `Model visibility: ${probe && probe.modelVisible !== null ? (probe.modelVisible ? 'visible' : 'hidden or unavailable') : 'unknown'}`,
    `Live readiness: ${status.liveReadiness} (metadata never proves entitlement, balance or capacity)`,
    `Persistence: ${status.persistence} · restart restores: ${status.restartRestores}`,
    `Precedence: ${status.precedence}`,
    `Replacement: ${status.replacementAllowed ? 'allowed' : `blocked — ${status.replacementBlockedReason}`}`,
    `Sessions: ${status.activeSessions} active or pending · rollover armed: ${status.rolloverArmed ? 'yes' : 'no'}`,
  ];
  if (probe) lines.push(`Last result: ${providerProbeSummary(probe)}`);
  providerDetailsEl.textContent = lines.join('\n');
  syncProviderButtons();
}

async function loadProviderStatus() {
  if (!providerStatusEl) return;
  try {
    const response = await fetch('/api/provider/status', { cache: 'no-store' });
    if (!response.ok) {
      providerStatusEl.textContent =
        response.status === 403
          ? 'Provider settings are available only at the laptop.'
          : `Provider status unavailable (HTTP ${response.status}).`;
      return;
    }
    const data = await response.json();
    renderProviderStatus(data.provider);
  } catch {
    providerStatusEl.textContent = 'Could not read provider status. The settings panel remains closed.';
  }
}

function clearProviderCandidate() {
  if (!providerKeyEl) return;
  providerKeyEl.value = '';
  if (providerKeyEl.type !== 'password') {
    providerKeyEl.type = 'password';
    if (providerRevealBtn) {
      providerRevealBtn.setAttribute('aria-pressed', 'false');
      providerRevealBtn.textContent = 'Reveal';
    }
  }
  syncProviderButtons();
}

async function testProviderKey(candidate) {
  const key = candidate ? providerKeyEl?.value ?? '' : null;
  if (candidate) {
    if (!key) {
      providerDiag('Enter a replacement key before testing it.', true);
      return;
    }
    // Clear immediately after submission. The request keeps its local copy;
    // the DOM and any later reader do not.
    clearProviderCandidate();
  }
  if (providerTestCurrentBtn) providerTestCurrentBtn.disabled = true;
  if (providerTestCandidateBtn) providerTestCandidateBtn.disabled = true;
  if (providerApplyBtn) providerApplyBtn.disabled = true;
  providerDiag(candidate ? 'Testing replacement key metadata…' : 'Testing current key metadata…');
  try {
    const response = await fetch('/api/provider/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(candidate ? { key } : {}),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      providerDiag(data.error ?? `The test was refused (HTTP ${response.status}).`, true);
      return;
    }
    renderProviderProbe(data.probe);
    await loadProviderStatus();
  } catch {
    providerDiag('The metadata test could not reach this server. The key was not retained.', true);
  } finally {
    if (providerTestCurrentBtn) providerTestCurrentBtn.disabled = false;
    syncProviderButtons();
  }
}

async function applyProviderKey() {
  const key = providerKeyEl?.value ?? '';
  if (!key) {
    providerDiag('Enter a replacement key before applying it.', true);
    return;
  }
  clearProviderCandidate();
  if (providerApplyBtn) providerApplyBtn.disabled = true;
  providerDiag('Testing the replacement before swapping the runtime credential…');
  try {
    const response = await fetch('/api/provider/apply', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key, confirm: true }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      providerDiag(data.error ?? `The replacement was refused (HTTP ${response.status}).`, true);
      if (data.probe) renderProviderProbe(data.probe);
      return;
    }
    if (data.probe) renderProviderProbe(data.probe);
    providerDiag('Replacement applied to subsequent sessions in this process. A restart restores the startup credential.');
    if (data.status) renderProviderStatus(data.status);
  } catch {
    providerDiag('The replacement request failed. The previous key was not changed by this panel.', true);
  } finally {
    syncProviderButtons();
  }
}

initializePanel('provider', () => {
  providerKeyEl?.addEventListener('input', syncProviderButtons);
  providerRevealBtn?.addEventListener('click', () => {
    if (!providerKeyEl) return;
    const reveal = providerKeyEl.type === 'password';
    providerKeyEl.type = reveal ? 'text' : 'password';
    providerRevealBtn.setAttribute('aria-pressed', String(reveal));
    providerRevealBtn.textContent = reveal ? 'Hide' : 'Reveal';
  });
  providerTestCurrentBtn?.addEventListener('click', () => void testProviderKey(false));
  providerTestCandidateBtn?.addEventListener('click', () => void testProviderKey(true));
  providerApplyBtn?.addEventListener('click', () => void applyProviderKey());
  void loadProviderStatus();
});

// --- events ---------------------------------------------------------------
let streamRecovered = false;
let streamWasLost = false;

function markStreamLive() {
  if (linkEl) {
    linkEl.dataset.live = 'true';
    linkEl.textContent = 'linked';
  }
  if (streamWasLost) {
    streamWasLost = false;
    streamRecovered = true;
    setStatus('Stage stream reconnected.');
  }
}

function connect() {
  let source;
  try {
    source = new EventSource('/api/stage/events?role=director');
  } catch (error) {
    if (linkEl) {
      linkEl.dataset.live = 'false';
      linkEl.textContent = 'disconnected';
    }
    setStatus(`Could not open the stage stream: ${error?.message ?? 'EventSource unavailable'}.`, true);
    return { close() {} };
  }
  source.addEventListener('open', () => {
    markStreamLive();
    void loadWebStageDirectorState();
  });
  source.addEventListener('state', (event) => {
    try {
      const next = JSON.parse(event.data).payload;
      render(next);
      syncWebStageSafetyUi(next);
    } catch {
      // ignore a malformed frame
    }
  });
  source.addEventListener('web-stage', () => {
    void loadWebStageDirectorState();
  });
  source.addEventListener('audio-state', (event) => {
    try {
      renderAudio(JSON.parse(event.data).payload);
    } catch {
      // ignore a malformed frame; the panel keeps its last honest status
    }
  });
  source.addEventListener('audio-command', (event) => {
    try {
      window.__soundstage?.handleCommand?.(JSON.parse(event.data)?.payload ?? {});
    } catch {
      // ignore a malformed audio control frame
    }
  });
  source.addEventListener('audio-plan', (event) => {
    try {
      window.__soundstage?.handlePlan?.(JSON.parse(event.data)?.payload ?? null);
    } catch {
      // ignore a malformed audio plan frame
    }
  });
  source.addEventListener('production', () => {
    initializePanel('production-refresh', () => {
      void loadActiveProduction();
      void loadProductions();
      void loadWebStageDirectorState();
    });
  });
  source.addEventListener('live-speech', (event) => {
    try {
      directorLiveSpeech.handleEvent(JSON.parse(event.data)?.payload ?? {});
    } catch {
      // Ignore a malformed speech frame; late packets are dropped by the player.
    }
  });
  source.addEventListener('conversation-activity', (event) => {
    try {
      productionConversationActivity = JSON.parse(event.data)?.payload ?? null;
      renderConversationMic();
    } catch {
      // Ignore a malformed activity frame.
    }
  });
  source.addEventListener('error', () => {
    streamWasLost = true;
    streamRecovered = false;
    directorLiveSpeech.stop('stream-lost');
    if (linkEl) {
      linkEl.dataset.live = 'false';
      linkEl.textContent = 'reconnecting';
    }
    setStatus('Lost the stage stream; reconnecting.', true);
  });
  return source;
}

// --- controls -------------------------------------------------------------
initializePanel('core-required-elements', () => {
  const required = [
    ['status', statusEl, 'director status'],
    ['preview', previewEl, 'slide preview'],
    ['preview-body', previewBodyEl, 'slide preview body'],
    ['counter', counterEl, 'slide counter'],
    ['link', linkEl, 'stream link indicator'],
    ['next', nextBtn, 'next slide'],
    ['prev', prevBtn, 'previous slide'],
    ['mute', muteBtn, 'mute voice'],
    ['stop', stopBtn, 'emergency stop'],
    ['clear', clearBtn, 'clear emergency stop'],
    ['welcome', welcomeBtn, 'welcome command'],
    ['start-show', startShowBtn, 'present command'],
    ['continue', continueBtn, 'continue command'],
    ...Object.entries(modeButtons).map(([mode, button]) => [modeIds[mode], button, `${mode} mode`]),
  ];
  for (const [id, el, purpose] of required) requireElement(el, id, purpose);
});

function bindControl(el, id, purpose, handler) {
  if (!requireElement(el, id, purpose)) return;
  try {
    el.addEventListener('click', handler);
  } catch (error) {
    reportDirectorProblem(`Director console: could not bind #${id} (${purpose}): ${error?.message ?? error}`);
  }
}

bindControl(nextBtn, 'next', 'next slide', () => void send({ type: 'next' }));
bindControl(prevBtn, 'prev', 'previous slide', () => void send({ type: 'previous' }));
bindControl(muteBtn, 'mute', 'mute voice', () => void send({ type: 'toggle-mute' }));
for (const [mode, button] of Object.entries(modeButtons)) {
  bindControl(button, modeIds[mode], `${mode} mode`, () => void send({ type: 'mode', mode }));
}
bindControl(stopBtn, 'stop', 'emergency stop', () => void send({ type: 'emergency-stop' }));
bindControl(clearBtn, 'clear', 'clear emergency stop', () => void send({ type: 'clear-emergency' }));
bindControl(welcomeBtn, 'welcome', 'welcome command', () => void send({ type: 'welcome' }));
bindControl(startShowBtn, 'start-show', 'present command', () => void send({ type: 'present' }));
bindControl(continueBtn, 'continue', 'continue command', () => void send({ type: 'continue' }));

window.addEventListener('keydown', (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const target = event.target;
  if (typeof HTMLInputElement !== 'undefined' && target instanceof HTMLInputElement) return;
  if (typeof HTMLTextAreaElement !== 'undefined' && target instanceof HTMLTextAreaElement) return;
  switch (event.key) {
    case 'ArrowRight':
      event.preventDefault();
      void send({ type: 'next' });
      break;
    case 'ArrowLeft':
      event.preventDefault();
      void send({ type: 'previous' });
      break;
    case 'b':
    case 'B':
      void send({ type: 'mode', mode: 'blank' });
      break;
    case 'k':
    case 'K':
      void send({ type: 'mode', mode: 'blackout' });
      break;
    case 'm':
    case 'M':
      void send({ type: 'toggle-mute' });
      break;
    case 's':
    case 'S':
      // Stop is the one shortcut that does not need a confirm: an emergency
      // stop that asks "are you sure" is not an emergency stop.
      void send({ type: 'emergency-stop' });
      break;
    default:
      break;
  }
});

const source = connect();
window.addEventListener('pagehide', () => {
  try {
    source.close();
  } catch {
    // A failed close during unload has nothing left to recover.
  }
});

void fetch('/api/stage/state')
  .then((r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  })
  .then((state) => {
    if (state) render(state);
  })
  .catch(() => setStatus('Could not read the initial stage state.', true));

// --- pairing --------------------------------------------------------------
//
// The code is fetched only on demand and never auto-refreshed: minting codes
// without a human present is how you end up with a pile of live codes. The
// endpoint is director-authenticated server-side, so an unauthenticated caller
// gets a 401 printed here rather than a code.

const pairBtn = document.getElementById('pair');
const pairCodeEl = document.getElementById('pair-code');
const pairTtlEl = document.getElementById('pair-ttl');
const pairHintEl = document.getElementById('pair-hint');

let pairTimer = null;

function clearPairTimer() {
  if (pairTimer !== null) {
    clearInterval(pairTimer);
    pairTimer = null;
  }
}

function expirePair() {
  clearPairTimer();
  if (pairCodeEl) {
    pairCodeEl.hidden = true;
    pairCodeEl.textContent = '';
  }
  if (pairTtlEl) pairTtlEl.textContent = 'Code expired — ask for a new one.';
  if (pairBtn) {
    pairBtn.disabled = false;
    pairBtn.textContent = 'Pair a phone';
  }
}

async function pairPhone() {
  if (!pairBtn) return;
  clearPairTimer();
  pairBtn.disabled = true;
  pairBtn.textContent = 'Getting a code…';
  if (pairTtlEl) pairTtlEl.textContent = '';
  try {
    const response = await fetch('/api/remote/pair-code', { method: 'POST' });
    if (response.status === 401) {
      if (pairTtlEl) pairTtlEl.textContent = 'Director authentication required to mint a code.';
      pairBtn.textContent = 'Pair a phone';
      pairBtn.disabled = false;
      return;
    }
    if (!response.ok) {
      if (pairTtlEl) pairTtlEl.textContent = `Could not issue a code (HTTP ${response.status}).`;
      pairBtn.textContent = 'Pair a phone';
      pairBtn.disabled = false;
      return;
    }
    const data = await response.json();
    if (pairCodeEl) {
      pairCodeEl.textContent = data.code ?? '';
      pairCodeEl.hidden = false;
    }
    if (pairHintEl) pairHintEl.textContent = 'Enter this on the phone:';
    pairBtn.textContent = 'Pair a phone';
    pairBtn.disabled = false;

    // Derive the remaining time from the server's own expiry, not from the
    // TTL alone, so a slow clock on this laptop cannot drift the countdown.
    const deadline = Number(data.expiresAt) || Date.now() + Number(data.ttlMs || 0);
    const tick = () => {
      const left = Math.max(0, Math.round((deadline - Date.now()) / 1000));
      if (left <= 0) {
        expirePair();
        return;
      }
      if (pairTtlEl) pairTtlEl.textContent = `Works once · expires in ${left}s`;
    };
    tick();
    pairTimer = setInterval(tick, 1000);
  } catch {
    if (pairTtlEl) pairTtlEl.textContent = 'Could not reach the server.';
    if (pairBtn) {
      pairBtn.textContent = 'Pair a phone';
      pairBtn.disabled = false;
    }
  }
}

initializePanel('pairing', () => {
  pairBtn?.addEventListener('click', () => { void pairPhone(); });
  clearPairTimer();
});

// --- scripted narration controls -------------------------------------------
//
// The director commands playback; the audience laptop performs it. This console
// never plays audio itself: if it did, the room and the operator's desk would
// both make sound, which is exactly the double-playback defect to avoid.

const narrEnableBtn = document.getElementById('narration-enable');
const narrPlayBtn = document.getElementById('narration-play');
const narrPauseBtn = document.getElementById('narration-pause');
const narrStopBtn = document.getElementById('narration-stop');
const narrStatusEl = document.getElementById('narration-status');
const narrHintEl = document.getElementById('narration-hint');

const narration = { enabled: false, playing: false, problem: '', count: 0 };

function narrStatus(text, error = false) {
  if (!narrStatusEl) return;
  narrStatusEl.textContent = text;
  narrStatusEl.dataset.error = String(error);
}

function narrButtons() {
  const stopped = Boolean(current?.stopped);
  const playable = narration.enabled && !stopped && !current?.muted && (current?.mode ?? 'slides') === 'slides';
  if (narrPlayBtn) narrPlayBtn.disabled = !playable;
  if (narrPauseBtn) narrPauseBtn.disabled = !narration.enabled || !narration.playing;
  if (narrStopBtn) narrStopBtn.disabled = !narration.enabled;
}

async function narrationCommand(action) {
  try {
    const response = await fetch('/api/stage/narration/control', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action }),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      narrStatus(data.error ?? `Narration ${action} refused (HTTP ${response.status}).`, true);
      return;
    }
    narration.playing = action === 'play';
    narrStatus(action === 'play' ? 'Playing on the audience laptop.' : action === 'pause' ? 'Paused.' : 'Stopped.');
    narrButtons();
  } catch {
    narrStatus('Could not reach the server.', true);
  }
}

// Ask the server what narration exists. Missing clips are reported plainly --
// a slide that should be narrated and is not is information, not a crash.
async function loadNarration() {
  try {
    const response = await fetch('/api/stage/narration');
    if (response.status === 401) {
      if (narrHintEl) narrHintEl.textContent = 'Director authentication required to read narration.';
      return;
    }
    if (!response.ok) {
      if (narrHintEl) narrHintEl.textContent = `Narration unavailable (HTTP ${response.status}).`;
      return;
    }
    const data = await response.json();
    narration.enabled = Boolean(data.enabled);
    narration.count = Object.keys(data.slides ?? {}).length;
    narration.problem = typeof data.problem === 'string' ? data.problem : '';

    if (narration.enabled) {
      if (narrEnableBtn) {
        narrEnableBtn.setAttribute('aria-pressed', 'true');
        narrEnableBtn.textContent = 'Narration enabled';
      }
      if (narrHintEl) {
        narrHintEl.textContent = `${narration.count} narrated slide${narration.count === 1 ? '' : 's'}. Played on the audience laptop only.`;
      }
      narrStatus(narration.problem ? `Note: ${narration.problem}` : '', Boolean(narration.problem));
    } else {
      if (narrEnableBtn) {
        narrEnableBtn.setAttribute('aria-pressed', 'false');
        narrEnableBtn.textContent = 'Enable narration';
      }
      // Absent audio is the normal state until clips are rendered. Say so, and
      // keep every slide control working.
      if (narrHintEl) narrHintEl.textContent = 'No narration clips installed. Slides work normally without them.';
      narrStatus(narration.problem ?? 'No narration.json found in the narration directory.', Boolean(narration.problem));
    }
    narrButtons();
  } catch {
    if (narrHintEl) narrHintEl.textContent = 'Could not read narration status.';
  }
}

initializePanel('narration', () => {
  narrEnableBtn?.addEventListener('click', () => {
    if (narration.enabled) {
      narrStatus('Narration is already available. Use Play.');
      return;
    }
    void loadNarration();
  });
  narrPlayBtn?.addEventListener('click', () => void narrationCommand('play'));
  narrPauseBtn?.addEventListener('click', () => void narrationCommand('pause'));
  narrStopBtn?.addEventListener('click', () => void narrationCommand('stop'));
});

// --- ambient score controls ------------------------------------------------
//
// Same division as narration: this console sends verbs, the audience laptop
// makes the sound. The volume slider is the one control that writes a value
// rather than a verb, and it is clamped server-side as well as here.

const musicPlayBtn = document.getElementById('music-play');
const musicStopBtn = document.getElementById('music-stop');
const musicVolumeEl = document.getElementById('music-volume');
const musicStatusEl = document.getElementById('music-status');
const musicHintEl = document.getElementById('music-hint');

const music = { available: false, playing: false, problem: '', volume: 0.3 };

function musicStatus(text, error = false) {
  if (!musicStatusEl) return;
  musicStatusEl.textContent = text;
  musicStatusEl.dataset.error = String(error);
}

function musicButtons() {
  const stopped = Boolean(current?.stopped) || Boolean(current?.muted) || (current?.mode ?? 'slides') !== 'slides';
  const usable = music.available && !stopped;
  if (musicPlayBtn) musicPlayBtn.disabled = !usable || music.playing;
  if (musicStopBtn) musicStopBtn.disabled = !music.available || !music.playing;
  if (musicVolumeEl) musicVolumeEl.disabled = !music.available;
}

async function musicCommand(action, extra = {}) {
  try {
    const response = await fetch('/api/stage/music/control', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, ...extra }),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      musicStatus(data.error ?? `Music ${action} refused (HTTP ${response.status}).`, true);
      return;
    }
    if (action === 'play') music.playing = true;
    if (action === 'stop') music.playing = false;
    if (action !== 'volume') {
      musicStatus(action === 'play' ? 'Music playing on the audience laptop.' : 'Music stopped.');
    }
    musicButtons();
  } catch {
    musicStatus('Could not reach the server.', true);
  }
}

async function loadMusic() {
  try {
    const response = await fetch('/api/stage/music');
    if (response.status === 401) {
      if (musicHintEl) musicHintEl.textContent = 'Director authentication required to read music status.';
      return;
    }
    if (!response.ok) {
      if (musicHintEl) musicHintEl.textContent = `Music unavailable (HTTP ${response.status}).`;
      return;
    }
    const data = await response.json();
    music.available = Boolean(data.available);
    music.problem = typeof data.problem === 'string' ? data.problem : '';
    if (typeof data.volume === 'number') music.volume = data.volume;

    if (music.available) {
      if (musicHintEl) {
        musicHintEl.textContent = 'A looping bed under the whole show, played on the audience laptop. Ducks under narration and recovers after.';
      }
      if (musicVolumeEl) musicVolumeEl.value = String(Math.round(music.volume * 100));
      musicStatus(music.problem ? `Note: ${music.problem}` : '', Boolean(music.problem));
    } else {
      // Absent score is the normal state before the pack is copied across. The
      // controls disable and say why; the deck and narration are unaffected.
      if (musicHintEl) musicHintEl.textContent = 'No ambient score installed. The deck and narration work normally without one.';
      musicStatus(music.problem ?? 'No music.json found in the narration directory.', true);
    }
    musicButtons();
  } catch {
    if (musicHintEl) musicHintEl.textContent = 'Could not read music status.';
  }
}

initializePanel('music', () => {
  musicPlayBtn?.addEventListener('click', () => void musicCommand('play'));
  musicStopBtn?.addEventListener('click', () => void musicCommand('stop'));
  // Live volume: send on input so the operator hears the change while dragging,
  // with the server clamping the value regardless of what the slider emits.
  musicVolumeEl?.addEventListener('input', () => {
    const v = Number(musicVolumeEl.value) / 100;
    music.volume = v;
    void musicCommand('volume', { volume: v });
  });

  // STOP, mute and blackout must silence immediately: the server already refused
  // a play command in those states, and the audience client cuts sound on state.
  // Here we only reflect it so the console cannot offer a control that will fail.
  const narrSyncOnState = () => narrButtons();
  window.addEventListener('stagemind:state-changed', narrSyncOnState);

  // The score lives or dies on the same state: a stop, mute or blackout makes
  // Start unavailable before the operator can press it.
  const musicSyncOnState = () => musicButtons();
  window.addEventListener('stagemind:state-changed', musicSyncOnState);

  void loadNarration();
  void loadMusic();
});

// --- update panel ----------------------------------------------------------
//
// Two different audiences share this panel, and they get different powers:
//
//   the phone (paired remote)  may SEE availability. It cannot install, and the
//                              button says so rather than failing on press.
//   the laptop (loopback)      may arm an install, after a typed confirmation.
//
// The server enforces both; this code only reflects the decision so nobody
// presses a button that was never going to work.
const updStatusEl = document.getElementById('update-status');
const updRefreshBtn = document.getElementById('update-refresh');
const updInstallBtn = document.getElementById('update-install');
const updNoteEl = document.getElementById('update-note');

/** Minimal HTML escape. The panel builds strings, so this must exist locally. */
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const UPD_PHASES = {
  idle: 'Idle.',
  validating: 'Validating.',
  fetching: 'Fetching the release.',
  testing: 'Running tests on the candidate.',
  probing: 'Checking the candidate starts.',
  activating: 'Installing and restarting.',
  verifying: 'Verifying the new version.',
  done: 'Update complete.',
  rolled_back: 'Update rolled back.',
  failed: 'Update failed.',
  rollback_failed: 'Update failed and rollback failed.',
};

const UPD_FINAL = new Set(['done', 'rolled_back', 'failed', 'rollback_failed']);

/** Render whatever the server last reported. Never invents a phase. */
function renderUpdate(info) {
  if (!updStatusEl) return;
  const s = info.status;
  const phase = s?.phase ?? (info.queued ? 'fetching' : 'idle');
  const label = UPD_PHASES[phase] ?? phase;
  const bits = [];
  bits.push(`<span class="upd-phase">${escapeHtml(label)}</span>`);
  if (s?.message) bits.push(escapeHtml(s.message));
  else if (statusEl) bits.push('Running ' + escapeHtml(info.runningVersion || ''));
  const detail = [];
  if (s?.version) detail.push('version ' + escapeHtml(s.version));
  if (s?.commit) detail.push('commit ' + escapeHtml(String(s.commit).slice(0, 8)));
  if (detail.length) bits.push('<span class="upd-phase">' + detail.join(' · ') + '</span>');
  updStatusEl.innerHTML = bits.filter(Boolean).join('<br>');
  updStatusEl.classList.toggle('is-final', phase === 'done');
  updStatusEl.classList.toggle('is-bad', phase === 'failed' || phase === 'rollback_failed');

  // The install button is offered only where it can actually succeed.
  if (updInstallBtn) {
    const local = location.hostname === '127.0.0.1' || location.hostname === 'localhost' || location.hostname === '::1';
    const busy = info.queued || (s && !UPD_FINAL.has(s.phase) && s.phase !== 'idle');
    updInstallBtn.disabled = !local || busy || info.remoteInstall === false && !local;
    updInstallBtn.title = local
      ? 'Arms an update at this laptop, then queues it.'
      : 'Installs can only be started at the laptop. This remote can see availability and follow progress.';
  }

  if (updNoteEl) {
    const notes = [];
    if (info.remoteInstall === false) {
      // Say the limitation in the UI, not only in the README. Mark asked for a
      // phone control; the honest answer is that the phone cannot safely hold
      // this authority over plain HTTP, and the panel should admit it.
      notes.push(
        location.hostname === '127.0.0.1' || location.hostname === 'localhost'
          ? 'Installs run here at the laptop. The phone can watch but not install, because the stage is plain HTTP on the LAN.'
          : 'This remote can see updates but cannot install them: the install has to be armed at the laptop.',
      );
    }
    if (s?.requiresRepair) notes.push('Re-pair the phone after the restart.');
    if (s?.detail) notes.push(s.detail.slice(-400));
    updNoteEl.hidden = notes.length === 0;
    updNoteEl.classList.toggle('is-warn', Boolean(info.remoteInstall === false));
    updNoteEl.textContent = notes.join(' ');
  }
}

async function loadUpdate() {
  try {
    const res = await fetch('/api/update/status');
    if (!res.ok) {
      if (updStatusEl) updStatusEl.textContent = 'Update status unavailable.';
      return;
    }
    renderUpdate(await res.json());
  } catch {
    if (updStatusEl) updStatusEl.textContent = 'Update status unavailable.';
  }
}

initializePanel('update', () => {
  updRefreshBtn?.addEventListener('click', () => void loadUpdate());

  updInstallBtn?.addEventListener('click', async () => {
  // Typed confirmation, deliberately not a browser confirm(): this restarts the
  // server and drops every paired phone, so the operator should have to mean it.
  const typed = window.prompt(
    'This restarts the server and every paired phone must pair again.\n\nType confirm to continue.',
    '',
  );
  if (typed !== 'confirm') return;

  const arm = await fetch('/api/update/confirm', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm: 'confirm' }),
  });
  if (!arm.ok) {
    if (updNoteEl) {
      updNoteEl.hidden = false;
      updNoteEl.classList.add('is-warn');
      updNoteEl.textContent = 'This must be done at the laptop.';
    }
    return;
  }

  const queued = await fetch('/api/update/queue', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ repo: 'https://github.com/meistro57/StageMind.git', ref: 'main' }),
  });
  const body = await queued.json().catch(() => ({}));
  if (!queued.ok) {
    if (updNoteEl) {
      updNoteEl.hidden = false;
      updNoteEl.classList.add('is-warn');
      updNoteEl.textContent = body.error || 'The update was refused.';
    }
    return;
  }
    await loadUpdate();
  });

  // Poll while an update is in flight, stop when it reaches a final state.
  void loadUpdate();
  setInterval(() => {
    const text = updStatusEl?.textContent ?? '';
    if (/Install|Verifying|Testing|Fetching/i.test(text)) void loadUpdate();
  }, 3000);
});

// --- audience seat ----------------------------------------------------------
//
// This panel exists because the audience page TELLS the operator to come here.
// Until now it told them to use a control that did not exist, which is worse
// than saying nothing: a note that points at an empty space reads as a
// misconfigured screen, and the operator goes looking for a bug in the laptop
// instead of admitting it.
//
// Two decisions are encoded in this markup and are worth stating because both
// are easy to "improve" wrongly:
//
//   1. The button is DISABLED off the director's own machine, and the note says
//      why. Admission over plain HTTP requires the director token; a phone
//      holding only a session cookie cannot supply it, and pretending otherwise
//      would produce a button that always fails.
//   2. The cookie lands on the browser that PRESSES THIS BUTTON. So the panel
//      says "admit THIS browser" rather than "admit a browser", because the
//      operator must be looking at the audience screen when they press it.
const audAdmitBtn = document.getElementById('audience-admit');
const audRefreshBtn = document.getElementById('audience-refresh');
const audListEl = document.getElementById('audience-list');
const audNoteEl = document.getElementById('audience-note');

function audienceIsLocal() {
  const h = location.hostname;
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

function audienceSay(text, warn) {
  if (!audNoteEl) return;
  audNoteEl.textContent = text;
  audNoteEl.hidden = text === '';
  audNoteEl.classList.toggle('is-warn', Boolean(warn));
}

function renderAudience(admitted) {
  if (!audListEl) return;
  if (!Array.isArray(admitted)) {
    audListEl.innerHTML = '<div class="audience-empty">Admission list unavailable.</div>';
    return;
  }
  if (admitted.length === 0) {
    audListEl.innerHTML = '<div class="audience-empty">No browser is admitted. The room can see the slides; nothing can report sound.</div>';
    return;
  }
  // Never render a token: the list carries ids and labels only, and this must
  // stay true even if a future server change starts sending more.
  audListEl.innerHTML = admitted
    .map((entry) => {
      const expires = new Date(entry.expiresAt);
      const mins = Math.max(0, Math.round((expires.getTime() - Date.now()) / 60000));
      const who = escapeHtml(entry.label || 'unlabelled browser');
      const until = escapeHtml(`${String(mins)} min left (${expires.toLocaleTimeString()})`);
      return `<div class="audience-row">
        <span class="who">${who}<br><span class="when">${until}</span></span>
        <button type="button" class="danger" data-revoke="${escapeHtml(entry.id)}">Revoke</button>
      </div>`;
    })
    .join('');
}

async function loadAudience() {
  if (!audListEl) return;
  try {
    const res = await fetch('/api/stage/audience');
    if (res.status === 401) {
      renderAudience([]);
      audienceSay(
        audienceIsLocal()
          ? 'This console is not authenticated as the director, so it cannot see who is admitted.'
          : 'Only the laptop console can admit an audience browser: admission needs the director token, and this remote does not hold it.',
        true,
      );
      if (audAdmitBtn) audAdmitBtn.disabled = true;
      return;
    }
    if (!res.ok) {
      renderAudience([]);
      audienceSay('Admission list unavailable from the server.', true);
      return;
    }
    const body = await res.json().catch(() => ({}));
    renderAudience(body.admitted);
    if (audNoteEl && audNoteEl.dataset.keep !== 'true') audienceSay('', false);
  } catch {
    renderAudience([]);
    audienceSay('Could not reach the server for the admission list.', true);
  }
}

if (audAdmitBtn) {
  if (!audienceIsLocal()) {
    audAdmitBtn.disabled = true;
    audAdmitBtn.title = 'Admission is granted at the laptop that drives the stage.';
    audienceSay(
      'Admit the audience laptop from the console running on that laptop. The phone can watch the list but cannot grant admission.',
      true,
    );
  } else {
    // The button ships disabled in the markup so it can never be pressed before
    // this module has decided whether this machine may admit. Nothing else in
    // the file re-enables it, so this line is the ONLY thing that makes
    // admission operable at the console -- and the first live drill found it
    // missing, which is why the panel rendered correctly and did nothing.
    audAdmitBtn.disabled = false;
  }
  audAdmitBtn.addEventListener('click', async () => {
    audAdmitBtn.disabled = true;
    audienceSay('Admitting this browser…', false);
    try {
      // A label helps the operator tell two browsers apart in the list. It is
      // the only body field; a token here would be refused by the server and
      // must never be added "for convenience".
      const res = await fetch('/api/stage/audience', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: `admitted from ${location.hostname}` }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.status === 201) {
        const mins = Math.max(1, Math.round((body.admitted.expiresAt - Date.now()) / 60000));
        audienceSay(`Admitted. This browser may report the room for the next ${mins} minutes. Reload the audience page to pick up its witness.`, false);
      } else if (res.status === 401) {
        audienceSay('Refused: this console is not authenticated as the director.', true);
      } else {
        audienceSay(body.error || `Refused (${res.status}).`, true);
      }
    } catch {
      audienceSay('Could not reach the server to admit this browser.', true);
    } finally {
      audAdmitBtn.disabled = !audienceIsLocal();
      void loadAudience();
    }
  });
}

if (audRefreshBtn) audRefreshBtn.addEventListener('click', () => void loadAudience());

if (audListEl) {
  audListEl.addEventListener('click', async (event) => {
    const btn = event.target instanceof HTMLElement ? event.target.closest('[data-revoke]') : null;
    if (!btn) return;
    const id = btn.getAttribute('data-revoke');
    btn.disabled = true;
    try {
      const res = await fetch('/api/stage/audience/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      if (res.ok) audienceSay('Revoked. That browser can no longer report the room.', false);
      else if (res.status === 404) audienceSay('That admission had already expired.', false);
      else audienceSay('Revoke was refused. Needs the director at the laptop.', true);
    } catch {
      audienceSay('Could not reach the server to revoke.', true);
    } finally {
      void loadAudience();
    }
  });
}

initializePanel('audience', () => {
  void loadAudience();
  setInterval(() => void loadAudience(), 20000);
});

// --- continuity controls --------------------------------------------------
//
// Director-only. Retention is opt-in and defaults off; these controls never
// start a provider session, reopen a microphone or move the show. Resume only
// arms the next session's bounded briefing, and the operator still presses
// Connect on the voice bench.

const contStatusEl = document.getElementById('continuity-status');
const contRetentionBtn = document.getElementById('continuity-retention');
const contResumeBtn = document.getElementById('continuity-resume');
const contClearBtn = document.getElementById('continuity-clear');
const contQuestionsEl = document.getElementById('continuity-questions');
const contNotesEl = document.getElementById('continuity-notes');
const contConsentEl = document.getElementById('continuity-consent');
const contSaveBtn = document.getElementById('continuity-save-notes');
const contDraftBtn = document.getElementById('continuity-draft');
const contFollowUpEl = document.getElementById('continuity-followup');

let continuityState = null;

function continuitySay(text, error = false) {
  if (!contStatusEl) return;
  contStatusEl.textContent = text;
  contStatusEl.dataset.error = String(error);
}

function continuityRender(status) {
  continuityState = status;
  if (!status || typeof status !== 'object' || !status.checkpoint || typeof status.checkpoint !== 'object') {
    continuitySay('Continuity status unavailable.', true);
    return;
  }
  const age = status.checkpoint.ageSeconds === null ? 'no checkpoint' : `${status.checkpoint.ageSeconds}s old`;
  const usage = status.checkpoint.exists
    ? `${status.checkpoint.estimatedContextChars} chars (~${status.checkpoint.estimatedTokens} estimated tokens)`
    : 'no retained context';
  const ready = status.resumeReady ? 'ready' : 'not ready';
  continuitySay(
    `Retention ${status.retentionEnabled ? 'on' : 'off'} · ${age} · ${usage} · resume ${ready}` +
      (status.handoffReason ? ` · handoff: ${status.handoffReason}` : '') +
      (status.lastError ? ` · ${status.lastError}` : ''),
    Boolean(status.lastError),
  );
  if (contRetentionBtn) {
    contRetentionBtn.textContent = status.retentionEnabled ? 'Retention on' : 'Retention off';
    contRetentionBtn.setAttribute('aria-pressed', String(status.retentionEnabled));
  }
  if (contResumeBtn) contResumeBtn.disabled = !status.resumeReady;
  if (contClearBtn) contClearBtn.disabled = !status.checkpoint.exists;
}

async function loadContinuity() {
  try {
    const response = await fetch('/api/continuity/status');
    if (!response.ok) {
      continuitySay(response.status === 401 ? 'Director authentication required.' : `Continuity unavailable (HTTP ${response.status}).`, true);
      return;
    }
    continuityRender(await response.json());
    await loadContinuityNotes();
  } catch {
    continuitySay('Could not reach the continuity service.', true);
  }
}

async function loadContinuityNotes() {
  try {
    const response = await fetch('/api/continuity/notes');
    if (!response.ok) return;
    const data = await response.json();
    if (contNotesEl && typeof data.meetingNotes === 'string') contNotesEl.value = data.meetingNotes;
    if (contQuestionsEl) {
      const items = Array.isArray(data.openQuestions) ? data.openQuestions : [];
      contQuestionsEl.textContent = items.length > 0 ? `Open questions: ${items.join(' · ')}` : '';
    }
    if (contFollowUpEl && typeof data.followUpDraft === 'string' && data.followUpDraft) {
      contFollowUpEl.hidden = false;
      contFollowUpEl.textContent = data.followUpDraft;
    }
  } catch {
    // A notes read failure is reported by the status line on the next refresh.
  }
}

async function continuityCommand(path, body) {
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      continuitySay(data.error ?? data.reason ?? `Refused (HTTP ${response.status}).`, true);
      return null;
    }
    if (data.status) continuityRender(data.status);
    else if (typeof data.retentionEnabled === 'boolean' && data.checkpoint) continuityRender(data);
    return data;
  } catch {
    continuitySay('Could not reach the continuity service.', true);
    return null;
  }
}

initializePanel('continuity', () => {
  contRetentionBtn?.addEventListener('click', () => {
    const enabled = !(continuityState?.retentionEnabled === true);
    void continuityCommand('/api/continuity/retention', { enabled }).then((data) => {
      if (!data) return;
      continuityRender(data.status ?? data);
      if (enabled) {
        continuitySay('Retention on. Completed turns will be checkpointed locally until you clear or disable it.');
      }
    });
  });

  contResumeBtn?.addEventListener('click', () => {
    void continuityCommand('/api/continuity/resume', {}).then((data) => {
      if (data?.ok) {
        continuitySay('Resume armed. Open the voice bench and press Connect; it will receive one bounded briefing.');
      }
    });
  });

  contClearBtn?.addEventListener('click', () => {
    if (typeof window.confirm === 'function' && !window.confirm('Delete this production checkpoint? This cannot be undone.')) return;
    void continuityCommand('/api/continuity/clear', {}).then((data) => {
      if (data?.status) continuityRender(data.status);
      else if (data?.checkpoint) continuityRender(data);
      if (contNotesEl) contNotesEl.value = '';
      if (contQuestionsEl) contQuestionsEl.textContent = '';
      if (contFollowUpEl) {
        contFollowUpEl.hidden = true;
        contFollowUpEl.textContent = '';
      }
    });
  });

  contSaveBtn?.addEventListener('click', () => {
    const consent = contConsentEl?.checked === true;
    void continuityCommand('/api/continuity/notes', {
      text: contNotesEl?.value ?? '',
      consent,
      followUp: false,
    }).then((data) => {
      if (!data) return;
      if (!consent) continuitySay('Notes were not saved: explicit consent is required.', true);
      else continuitySay('Meeting notes saved for this production.');
    });
  });

  contDraftBtn?.addEventListener('click', () => {
    const consent = contConsentEl?.checked === true;
    void continuityCommand('/api/continuity/notes', {
      text: contNotesEl?.value ?? '',
      consent,
      followUp: true,
    }).then((data) => {
      if (!data?.ok) {
        if (!consent) continuitySay('Follow-up draft not made: explicit consent is required.', true);
        return;
      }
      if (contFollowUpEl) {
        contFollowUpEl.hidden = false;
        contFollowUpEl.textContent = data.followUpDraft ?? 'No retained decisions or open questions.';
      }
      continuitySay('Follow-up draft created locally. Nothing is sent or printed automatically.');
    });
  });

  void loadContinuity();
  setInterval(() => void loadContinuity(), 10000);
});


// --- continuous voice rollover -------------------------------------------
//
// Director-only. Arming is an explicit consent action; the browser never
// reconnects on its own until the server reports an armed policy. The policy
// is disarmed by STOP, mute, a mode change, a production/mode switch, a failure
// or an operator disarm; the server owns those decisions.

const rollStatusEl = document.getElementById('rollover-status');
const rollConsentEl = document.getElementById('rollover-consent');
const rollMaxEl = document.getElementById('rollover-max');
const rollArmBtn = document.getElementById('rollover-arm');
const rollDisarmBtn = document.getElementById('rollover-disarm');
let rolloverState = null;

function rolloverSay(text, error = false) {
  if (!rollStatusEl) return;
  rollStatusEl.textContent = text;
  rollStatusEl.dataset.error = String(error);
}

function renderRollover(rollover) {
  rolloverState = rollover;
  if (!rollover || typeof rollover !== 'object' || typeof rollover.state !== 'string') {
    rolloverSay('Unavailable.', true);
    return;
  }
  const remaining = rollover.remainingSeconds === null ? '—' : `${rollover.remainingSeconds}s`;
  const expires = rollover.expiresInSeconds === null ? '—' : `${rollover.expiresInSeconds}s`;
  const active = rollover.activeSessionId ? 'one active session' : 'no active session';
  rolloverSay(
    `${rollover.state.toUpperCase()} · sessions ${rollover.sessionCount}/${rollover.maxSessions} · handoff in ${remaining} · ${active}` +
      (rollover.handoffReason ? ` · ${rollover.handoffReason}` : '') +
      (rollover.lastError ? ` · ${rollover.lastError}` : '') +
      ` · budget ${expires}`,
    Boolean(rollover.lastError),
  );
  if (rollDisarmBtn) rollDisarmBtn.disabled = !(rollover.armed || rollover.state === 'transitioning');
  if (rollArmBtn) rollArmBtn.disabled = rollover.armed || rollover.state === 'transitioning';
}

async function loadRollover() {
  try {
    const response = await fetch('/api/continuity/rollover');
    if (!response.ok) {
      rolloverSay(response.status === 401 ? 'Director authentication required.' : `Unavailable (HTTP ${response.status}).`, true);
      return;
    }
    const body = await response.json();
    renderRollover(body.rollover);
  } catch {
    rolloverSay('Could not reach the rollover service.', true);
  }
}

async function rolloverCommand(path, body) {
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      rolloverSay(data.error ?? data.reason ?? `Refused (HTTP ${response.status}).`, true);
      if (data.rollover) renderRollover(data.rollover);
      return;
    }
    if (data.rollover) renderRollover(data.rollover);
    return data;
  } catch {
    rolloverSay('Could not reach the rollover service.', true);
    return null;
  }
}

initializePanel('rollover', () => {
  rollArmBtn?.addEventListener('click', () => {
    if (!rollConsentEl?.checked) {
      rolloverSay('Consent is required before arming continuous voice.', true);
      return;
    }
    const maxSessions = Number(rollMaxEl?.value);
    void rolloverCommand('/api/continuity/rollover/arm', {
      consent: true,
      ...(Number.isInteger(maxSessions) ? { maxSessions } : {}),
    });
  });

  rollDisarmBtn?.addEventListener('click', () => {
    void rolloverCommand('/api/continuity/rollover/disarm', { reason: 'director disarm' });
  });

  void loadRollover();
  setInterval(() => void loadRollover(), 2000);
});


// --- audience audio status -------------------------------------------------
//
// The audience document owns the gesture and reports what it observed. This
// panel never derives "ready" from a director action in another window, and it
// never starts sound. If the report says locked, the operator is told exactly
// where to click and that a click here will not help.

const audAudioStatusEl = document.getElementById('audio-status');
let lastAudioState = null;

function audioSay(text, error = false) {
  if (!audAudioStatusEl) return;
  audAudioStatusEl.textContent = text;
  audAudioStatusEl.dataset.error = String(error);
}

function renderAudio(audio) {
  lastAudioState = audio;
  updateFirstRunChecklist();
  if (!audAudioStatusEl) return;
  if (!audio || typeof audio.phase !== 'string') {
    audioSay('No audience audio report yet. Open the stage page and prepare it once before the show.', true);
    return;
  }
  const reason = audio.reason ? ` (${audio.reason})` : '';
  switch (audio.phase) {
    case 'armed':
      audAudioStatusEl.dataset.phase = 'armed';
      audioSay('Armed in the audience document. Explicit Play controls still decide every sound.');
      break;
    case 'playing':
      audAudioStatusEl.dataset.phase = 'playing';
      audioSay(`Playing, as reported by the audience document${reason}.`);
      break;
    case 'blocked':
      audAudioStatusEl.dataset.phase = 'blocked';
      audioSay(`Blocked${reason}. Click once on the audience screen; a director click here cannot grant it.`, true);
      break;
    case 'idle':
      audAudioStatusEl.dataset.phase = 'idle';
      audioSay(`Idle${reason}. Audio is armed but nothing is playing.`);
      break;
    case 'locked':
      audAudioStatusEl.dataset.phase = 'locked';
      audioSay('Not prepared. Click once on the audience screen before the show.', true);
      break;
    default:
      audAudioStatusEl.dataset.phase = 'unknown';
      audioSay(`Unknown${reason}. Reload the audience page and prepare it once.`, true);
      break;
  }
}

async function loadAudioStatus() {
  try {
    const response = await fetch('/api/stage/audio');
    if (!response.ok) {
      audioSay(response.status === 401 ? 'Director authentication required.' : `Audio status unavailable (HTTP ${response.status}).`, true);
      return;
    }
    const body = await response.json();
    renderAudio(body.audio);
  } catch {
    audioSay('Could not read audience audio status.', true);
  }
}

initializePanel('audience-audio', () => {
  void loadAudioStatus();
});


// --- production cartridge selection ---------------------------------------
//
// Director-only. Activation is a deliberate two-step preflight then activate.
// The remote layout and stage deck are replaced together by the server; this
// panel never sends a private briefing or scene note anywhere.

const prodSelect = document.getElementById('production-select');
const prodPreflightBtn = document.getElementById('production-preflight');
const prodActivateBtn = document.getElementById('production-activate');
const prodDeactivateBtn = document.getElementById('production-deactivate');
const prodStatusEl = document.getElementById('production-status');
const prodFindingsEl = document.getElementById('production-findings');
let activeProduction = null;
let productionList = [];
let productionsLoaded = false;

function productionSay(text, error = false) {
  if (!prodStatusEl) return;
  prodStatusEl.textContent = text;
  prodStatusEl.dataset.error = String(error);
}

function renderFindings(findings) {
  if (!prodFindingsEl) return;
  prodFindingsEl.textContent = '';
  const list = Array.isArray(findings) ? findings : [];
  if (list.length === 0) return;
  for (const finding of list) {
    const line = document.createElement('div');
    line.textContent = `${finding.code}: ${finding.message}`;
    line.dataset.error = 'true';
    prodFindingsEl.appendChild(line);
  }
}

function renderActiveProduction(active) {
  activeProduction = active;
  if (stripProductionEl) {
    stripProductionEl.textContent = active ? `${active.title} (${active.id}) rev ${active.revision}` : 'Default deck';
  }
  if (!active) {
    productionSay('No production active. The default deck and fixed remote layout are in use.');
    if (prodDeactivateBtn) prodDeactivateBtn.disabled = true;
    updateFirstRunChecklist();
    return;
  }
  productionSay(
    `Active: ${active.title} (${active.id}) · revision ${active.revision} · ${active.sceneCount} scenes · ${active.visualCount} visuals · ${active.remoteButtonCount} remote cues`,
  );
  if (prodDeactivateBtn) prodDeactivateBtn.disabled = false;
  updateFirstRunChecklist();
}

async function loadProductions() {
  try {
    const response = await fetch('/api/production/list');
    if (!response.ok) {
      productionSay(response.status === 401 ? 'Director authentication required.' : `Production list unavailable (HTTP ${response.status}).`, true);
      return;
    }
    const body = await response.json();
    productionList = Array.isArray(body.productions) ? body.productions : [];
    productionsLoaded = true;
    updateFirstRunChecklist();
    if (!prodSelect) return;
    prodSelect.textContent = '';
    if (productionList.length === 0) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = 'No valid productions found';
      prodSelect.appendChild(option);
      renderCartridgeExportOptions();
      return;
    }
    for (const production of productionList) {
      const option = document.createElement('option');
      option.value = production.id;
      option.textContent = `${production.title} · rev ${production.revision} · ${production.sceneCount} scenes`;
      prodSelect.appendChild(option);
    }
    renderCartridgeExportOptions();
  } catch {
    productionSay('Could not read the production list.', true);
  }
}

async function loadActiveProduction() {
  try {
    const response = await fetch('/api/production/active');
    if (!response.ok) return;
    const body = await response.json();
    renderActiveProduction(body.active);
  } catch {
    // The next stage event or manual refresh will retry.
  }
}

async function productionCommand(path, body) {
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      renderFindings(data.findings ?? []);
      productionSay(data.refused ?? data.error ?? `Refused (HTTP ${response.status}).`, true);
      return null;
    }
    renderFindings(data.findings ?? []);
    return data;
  } catch {
    productionSay('Could not reach the production service.', true);
    return null;
  }
}

initializePanel('production', () => {
prodPreflightBtn?.addEventListener('click', async () => {
  const id = prodSelect?.value ?? '';
  if (!id) return productionSay('Select a production first.', true);
  const data = await productionCommand('/api/production/preflight', { id });
  if (!data) return;
  renderFindings(data.findings ?? []);
  productionSay(data.ok ? `Preflight passed for ${id}.` : `Preflight refused ${id}; see findings.`, !data.ok);
});

prodActivateBtn?.addEventListener('click', async () => {
  const id = prodSelect?.value ?? '';
  if (!id) return productionSay('Select a production first.', true);
  const data = await productionCommand('/api/production/activate', { id });
  if (!data) return;
  renderFindings(data.findings ?? []);
  if (data.ok) {
    renderActiveProduction(data.summary);
    productionSay(`Activated ${data.summary.title} (${data.summary.id}).`);
  }
});

prodDeactivateBtn?.addEventListener('click', async () => {
  const data = await productionCommand('/api/production/deactivate', {});
  if (data?.ok) {
    renderActiveProduction(null);
    productionSay('Returned to the default deck and fixed remote layout.');
  }
});

const aiControlEl = document.getElementById('ai-control');
const aiControlStatusEl = document.getElementById('ai-control-status');

function renderAiControl(enabled) {
  if (aiControlEl) aiControlEl.checked = enabled;
  if (aiControlStatusEl) {
    aiControlStatusEl.textContent = enabled
      ? 'AI show actions are enabled. Reading scenes and requesting allowlisted actions is permitted.'
      : 'AI show actions are disabled. Offline/manual control remains available.';
  }
}

async function loadAiControl() {
  try {
    const response = await fetch('/api/show/ai');
    if (!response.ok) return;
    const body = await response.json();
    renderAiControl(body.enabled === true);
  } catch {
    // The next manual action or reload retries.
  }
}

aiControlEl?.addEventListener('change', async () => {
  try {
    const response = await fetch('/api/show/ai', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: aiControlEl.checked }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (aiControlStatusEl) aiControlStatusEl.textContent = body.error ?? 'Could not change AI control.';
      return;
    }
    renderAiControl(body.enabled === true);
  } catch {
    if (aiControlStatusEl) aiControlStatusEl.textContent = 'Could not reach the AI control service.';
  }
});

void loadProductions();
void loadActiveProduction();
void loadAiControl();
});


// --- portable cartridge import/export -------------------------------------
//
// Director-only. Preview is a full validation pass in staging; install never
// activates. Export writes only manifest-declared assets plus the integrity
// metadata, never runtime state.

const cartFileEl = document.getElementById('cartridge-file');
const cartPreviewBtn = document.getElementById('cartridge-preview');
const cartInstallBtn = document.getElementById('cartridge-install');
const cartCancelBtn = document.getElementById('cartridge-cancel');
const cartStatusEl = document.getElementById('cartridge-status');
const cartSummaryEl = document.getElementById('cartridge-preview-summary');
const cartFindingsEl = document.getElementById('cartridge-findings');
const cartConflictEl = document.getElementById('cartridge-conflict');
const cartNewIdEl = document.getElementById('cartridge-new-id');
const cartConfirmEl = document.getElementById('cartridge-confirm-replace');
const cartExportSelect = document.getElementById('cartridge-export-select');
const cartIncludePrivateEl = document.getElementById('cartridge-include-private');
const cartExportBtn = document.getElementById('cartridge-export');
const cartExportStatusEl = document.getElementById('cartridge-export-status');
let cartridgePreview = null;

function cartridgeSay(text, error = false) {
  if (!cartStatusEl) return;
  cartStatusEl.textContent = text;
  cartStatusEl.dataset.error = String(error);
}

function cartridgeFindings(findings) {
  if (!cartFindingsEl) return;
  cartFindingsEl.textContent = '';
  for (const finding of Array.isArray(findings) ? findings : []) {
    const line = document.createElement('div');
    line.textContent = `${finding.code}: ${finding.message}`;
    line.dataset.error = 'true';
    cartFindingsEl.appendChild(line);
  }
}

function renderCartridgePreview(preview) {
  cartridgePreview = preview;
  cartridgeFindings([]);
  if (!preview) {
    if (cartSummaryEl) cartSummaryEl.textContent = '';
    if (cartInstallBtn) cartInstallBtn.disabled = true;
    if (cartCancelBtn) cartCancelBtn.disabled = true;
    if (cartConflictEl) cartConflictEl.disabled = true;
    if (cartNewIdEl) cartNewIdEl.disabled = true;
    return;
  }
  const s = preview.summary;
  const warnings = Array.isArray(preview.warnings) ? preview.warnings : [];
  if (cartSummaryEl) {
    cartSummaryEl.textContent =
      `${s.title} (${s.id}) · revision ${s.revision} · ${s.sceneCount} scenes · ` +
      `${s.mediaCount} media · ${s.referenceCount} references · ${s.visualCount} visuals · ` +
      `${s.cueCount} cues · ${s.remoteButtonCount} remote buttons`;
  }
  cartridgeFindings(warnings.map((warning) => ({ code: 'warning', message: warning })));
  if (cartInstallBtn) cartInstallBtn.disabled = false;
  if (cartCancelBtn) cartCancelBtn.disabled = false;
  if (cartConflictEl) {
    cartConflictEl.disabled = !preview.conflict.exists;
    cartConflictEl.value = 'reject';
  }
  if (cartNewIdEl) cartNewIdEl.disabled = true;
  if (cartConfirmEl) cartConfirmEl.checked = false;
  cartridgeSay(preview.conflict.exists
    ? `Preview ready. Conflicts with revision ${preview.conflict.installedRevision ?? 'unknown'}${preview.conflict.active ? ' (currently active)' : ''}; choose an install option.`
    : 'Preview ready. No existing production has this ID.');
}

function previewCartridge() {
  const file = cartFileEl?.files?.[0];
  if (!file) return cartridgeSay('Choose a .stagemind file first.', true);
  if (!cartPreviewBtn) return;
  cartPreviewBtn.disabled = true;
  cartridgeSay('Uploading and validating…');
  const xhr = new XMLHttpRequest();
  xhr.open('POST', '/api/cartridge/preview');
  xhr.setRequestHeader('content-type', 'application/zip');
  xhr.upload.onprogress = (event) => {
    if (!event.lengthComputable) return;
    cartridgeSay(`Uploading… ${Math.round((event.loaded / event.total) * 100)}%`);
  };
  xhr.onload = () => {
    cartPreviewBtn.disabled = false;
    let body = null;
    try { body = xhr.responseText ? JSON.parse(xhr.responseText) : null; } catch { body = null; }
    if (xhr.status === 200 && body?.ok) {
      renderCartridgePreview(body.preview);
    } else {
      renderCartridgePreview(null);
      cartridgeFindings(body?.findings ?? []);
      cartridgeSay(body?.error ?? `Preview refused (HTTP ${xhr.status}).`, true);
    }
  };
  xhr.onerror = () => {
    cartPreviewBtn.disabled = false;
    cartridgeSay('The upload failed. Nothing was installed.', true);
  };
  xhr.send(file);
}

function installCartridge() {
  if (!cartridgePreview?.previewId) return cartridgeSay('Preview a cartridge first.', true);
  const conflict = cartConflictEl?.value ?? 'reject';
  const newId = cartNewIdEl?.value?.trim() ?? '';
  if (conflict === 'new-id' && !newId) return cartridgeSay('Enter a new production ID.', true);
  if (conflict === 'replace' && !cartConfirmEl?.checked) return cartridgeSay('Confirm replacement before installing.', true);
  if (cartPreviewBtn) cartPreviewBtn.disabled = true;
  if (cartInstallBtn) cartInstallBtn.disabled = true;
  cartridgeSay('Installing…');
  fetch('/api/cartridge/install', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      previewId: cartridgePreview.previewId,
      conflict,
      ...(newId ? { newId } : {}),
      ...(cartConfirmEl?.checked ? { confirmReplace: true } : {}),
    }),
  })
    .then(async (response) => {
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.ok) {
        cartridgeFindings(body.findings ?? []);
        cartridgeSay(body.error ?? `Install refused (HTTP ${response.status}). Nothing was activated.`, true);
        return;
      }
      cartridgeSay(`Installed ${body.installed.id} revision ${body.installed.revision}${body.backup ? `; backup at ${body.backup}` : ''}. It is not active.`);
      renderCartridgePreview(null);
      if (cartFileEl) cartFileEl.value = '';
      await loadProductions();
    })
    .catch(() => cartridgeSay('Install failed; the previous production was left intact.', true))
    .finally(() => {
      if (cartPreviewBtn) cartPreviewBtn.disabled = false;
    });
}

function cancelCartridgePreview() {
  if (!cartridgePreview?.previewId) return;
  const id = cartridgePreview.previewId;
  renderCartridgePreview(null);
  void fetch(`/api/cartridge/preview/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => undefined);
  cartridgeSay('Preview cancelled; staging cleaned.');
}

function renderCartridgeExportOptions() {
  if (!cartExportSelect) return;
  const current = cartExportSelect.value;
  cartExportSelect.textContent = '';
  for (const production of productionList) {
    const option = document.createElement('option');
    option.value = production.id;
    option.textContent = `${production.title} (${production.id}) · rev ${production.revision}`;
    cartExportSelect.appendChild(option);
  }
  if (current) cartExportSelect.value = current;
}

function exportCartridge() {
  const id = cartExportSelect?.value ?? '';
  if (!id) return;
  const includePrivate = cartIncludePrivateEl?.checked === true;
  if (cartExportStatusEl) cartExportStatusEl.textContent = 'Preparing download…';
  const url = `/api/cartridge/export?id=${encodeURIComponent(id)}&includePrivate=${includePrivate ? '1' : '0'}`;
  fetch(url)
    .then(async (response) => {
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error ?? `Export refused (HTTP ${response.status}).`);
      }
      const blob = await response.blob();
      const disposition = response.headers.get('content-disposition') ?? '';
      const filename = /filename="?([^";]+)"?/.exec(disposition)?.[1] ?? `${id}.stagemind`;
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = filename;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      if (cartExportStatusEl) cartExportStatusEl.textContent = `Downloaded ${filename}${includePrivate ? ' (private content included)' : ' (sanitized)'}.`;
    })
    .catch((error) => {
      if (cartExportStatusEl) cartExportStatusEl.textContent = error?.message ?? 'Export failed.';
    });
}

initializePanel('cartridge', () => {
cartPreviewBtn?.addEventListener('click', previewCartridge);
cartInstallBtn?.addEventListener('click', installCartridge);
cartCancelBtn?.addEventListener('click', cancelCartridgePreview);
cartExportBtn?.addEventListener('click', exportCartridge);
cartConflictEl?.addEventListener('change', () => {
  if (cartNewIdEl) cartNewIdEl.disabled = cartConflictEl.value !== 'new-id';
  if (cartConfirmEl) cartConfirmEl.disabled = cartConflictEl.value !== 'replace';
});
});


// --- live AI-authored canvas ----------------------------------------------
//
// Director-only. Pending content is never rendered by the audience or remote;
// this panel renders it locally from the server's typed document. Approval is
// exact-revision and is revalidated against the current scope and safety state.

const lcStatusEl = document.getElementById('live-canvas-status');
const lcPanelEl = document.getElementById('live-canvas-panel');
const lcBadgeEl = document.getElementById('live-canvas-state-badge');
const lcAuthoringEl = document.getElementById('live-authoring');
const lcDirectEl = document.getElementById('live-direct');
const lcSummaryEl = document.getElementById('live-canvas-summary');
const lcPreviewEl = document.getElementById('live-canvas-preview');
const lcViewportEl = document.getElementById('live-canvas-viewport');
const lcFitBtn = document.getElementById('live-canvas-fit');
const lcZoomInBtn = document.getElementById('live-canvas-zoom-in');
const lcZoomOutBtn = document.getElementById('live-canvas-zoom-out');
const lcRestoreBtn = document.getElementById('live-canvas-restore');
const lcExpandBtn = document.getElementById('live-canvas-expand');
const lcZoomLabelEl = document.getElementById('live-canvas-zoom-label');
const liveSketchStartBtn = document.getElementById('live-sketch-start');
const liveSketchPauseBtn = document.getElementById('live-sketch-pause');
const liveSketchResumeBtn = document.getElementById('live-sketch-resume');
const liveSketchFinishBtn = document.getElementById('live-sketch-finish');
const liveSketchExitBtn = document.getElementById('live-sketch-exit');
const liveSketchSpeedEl = document.getElementById('live-sketch-speed');
const liveSketchStatusEl = document.getElementById('live-sketch-status');
const lcApproveBtn = document.getElementById('live-approve');
const lcRejectBtn = document.getElementById('live-reject');
const lcClearBtn = document.getElementById('live-clear');
const lcUndoBtn = document.getElementById('live-undo');
const lcExportBtn = document.getElementById('live-export');
const lcIntentEl = document.getElementById('live-intent');
const lcFindingsEl = document.getElementById('live-canvas-findings');
const lcDraftInspectionEl = document.getElementById('live-draft-inspection');
const lcPendingUndoBtn = document.getElementById('live-pending-undo');
let liveCanvasState = null;
let liveCanvasDocument = null;
let liveCanvasRenderedSignature = '';
let canvasZoom = 1;
let canvasExpanded = false;
let canvasViewportObserver = null;
const CANVAS_MIN_ZOOM = 0.5;
const CANVAS_MAX_ZOOM = 4;

function liveCanvasSay(text, error = false) {
  if (!lcStatusEl) return;
  lcStatusEl.textContent = text;
  lcStatusEl.dataset.error = String(error);
}

function liveCanvasFindings(findings) {
  if (!lcFindingsEl) return;
  lcFindingsEl.textContent = '';
  for (const finding of Array.isArray(findings) ? findings : []) {
    const line = document.createElement('div');
    line.textContent = typeof finding === 'string' ? finding : `${finding.code}: ${finding.message}`;
    line.dataset.error = 'true';
    lcFindingsEl.appendChild(line);
  }
}

function updateCanvasViewControls() {
  const hasDocument = Boolean(liveCanvasDocument);
  if (lcFitBtn) lcFitBtn.disabled = !hasDocument || Math.abs(canvasZoom - 1) < 0.001;
  if (lcZoomInBtn) lcZoomInBtn.disabled = !hasDocument || canvasZoom >= CANVAS_MAX_ZOOM - 0.001;
  if (lcZoomOutBtn) lcZoomOutBtn.disabled = !hasDocument || canvasZoom <= CANVAS_MIN_ZOOM + 0.001;
  if (lcRestoreBtn) lcRestoreBtn.disabled = !hasDocument && !canvasExpanded;
  if (lcExpandBtn) {
    lcExpandBtn.disabled = !hasDocument && !canvasExpanded;
    lcExpandBtn.textContent = canvasExpanded ? 'Exit expanded' : 'Expand canvas';
    lcExpandBtn.setAttribute('aria-pressed', String(canvasExpanded));
  }
  if (lcZoomLabelEl) {
    const zoomText = Math.abs(canvasZoom - 1) < 0.001 ? 'Fit' : `${Math.round(canvasZoom * 100)}%`;
    lcZoomLabelEl.textContent = canvasExpanded ? `${zoomText} · expanded` : zoomText;
  }
}

function sizeLiveCanvas(options = {}) {
  if (!lcPreviewEl || !lcViewportEl) {
    updateCanvasViewControls();
    return;
  }
  const svg = typeof lcPreviewEl.querySelector === 'function' ? lcPreviewEl.querySelector('svg') : null;
  if (!svg) {
    updateCanvasViewControls();
    return;
  }
  const viewBox = String(svg.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  const viewBoxWidth = viewBox.length === 4 && viewBox[2] > 0 ? viewBox[2] : 0;
  const viewBoxHeight = viewBox.length === 4 && viewBox[3] > 0 ? viewBox[3] : 0;
  const attrWidth = Number(svg.getAttribute('width'));
  const attrHeight = Number(svg.getAttribute('height'));
  const naturalWidth = viewBoxWidth || (Number.isFinite(attrWidth) && attrWidth > 0 ? attrWidth : 1280);
  const naturalHeight = viewBoxHeight || (Number.isFinite(attrHeight) && attrHeight > 0 ? attrHeight : 720);
  const viewportWidth = lcViewportEl.clientWidth;
  const viewportHeight = lcViewportEl.clientHeight;
  if (!(viewportWidth > 0) || !(viewportHeight > 0)) {
    updateCanvasViewControls();
    return;
  }
  const caption = typeof lcPreviewEl.querySelector === 'function' ? lcPreviewEl.querySelector('.canvas-caption') : null;
  const captionHeight = Math.max(18, caption?.offsetHeight ?? 0) + 6;
  const padding = 16;
  const availableWidth = Math.max(80, viewportWidth - padding);
  const availableHeight = Math.max(80, viewportHeight - padding - captionHeight);
  const fitScale = Math.min(availableWidth / naturalWidth, availableHeight / naturalHeight);
  const displayWidth = Math.max(1, Math.floor(naturalWidth * fitScale * canvasZoom));
  const displayHeight = Math.max(1, Math.floor(naturalHeight * fitScale * canvasZoom));
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  if (svg.style) {
    svg.style.width = `${displayWidth}px`;
    svg.style.height = `${displayHeight}px`;
    svg.style.maxWidth = 'none';
    svg.style.maxHeight = 'none';
    svg.style.display = 'block';
  }
  if (lcPreviewEl.style) {
    if (canvasZoom > 1) {
      lcPreviewEl.style.width = `${Math.max(availableWidth + padding, displayWidth + padding)}px`;
      lcPreviewEl.style.height = `${Math.max(availableHeight + padding + captionHeight, displayHeight + padding + captionHeight)}px`;
      lcPreviewEl.style.justifyContent = 'flex-start';
    } else {
      lcPreviewEl.style.width = '100%';
      lcPreviewEl.style.height = '100%';
      lcPreviewEl.style.justifyContent = 'center';
    }
  }
  if (options.resetScroll) {
    lcViewportEl.scrollTop = 0;
    lcViewportEl.scrollLeft = 0;
  }
  updateCanvasViewControls();
}

function setCanvasZoom(nextZoom, options = {}) {
  const clamped = Math.min(CANVAS_MAX_ZOOM, Math.max(CANVAS_MIN_ZOOM, nextZoom));
  canvasZoom = Math.round(clamped * 100) / 100;
  sizeLiveCanvas({ resetScroll: options.resetScroll !== false });
}

function setCanvasExpanded(expanded) {
  canvasExpanded = Boolean(expanded);
  const layout = document.getElementById('conversation-layout');
  if (layout && layout.classList) layout.classList.toggle('canvas-expanded', canvasExpanded);
  if (canvasExpanded) {
    canvasZoom = 1;
  }
  updateCanvasViewControls();
  sizeLiveCanvas({ resetScroll: true });
}

function restoreCanvasWorkspace() {
  if (canvasExpanded) setCanvasExpanded(false);
  setCanvasZoom(1, { resetScroll: true });
  applyConversationSplit();
}

function liveCanvasDraw(visualDocument, label) {
  liveCanvasDocument = visualDocument || null;
  if (!lcPreviewEl) {
    updateCanvasViewControls();
    return;
  }
  if (!visualDocument) {
    liveCanvasRenderedSignature = '';
    lcPreviewEl.textContent = 'No live canvas document.';
    if (lcPreviewEl.style) {
      lcPreviewEl.style.width = '100%';
      lcPreviewEl.style.height = '100%';
    }
    updateCanvasViewControls();
    return;
  }
  let signature = '';
  try {
    signature = `${JSON.stringify(visualDocument)}|${label}`;
  } catch {
    signature = '';
  }
  if (signature && signature === liveCanvasRenderedSignature) {
    sizeLiveCanvas();
    return;
  }
  liveCanvasRenderedSignature = signature;
  try {
    lcPreviewEl.textContent = '';
    lcPreviewEl.innerHTML = renderVisual(visualDocument, { reducedMotion: true });
    const caption = document.createElement('div');
    caption.className = 'pair-ttl canvas-caption';
    caption.textContent = label;
    lcPreviewEl.appendChild(caption);
    const svg = typeof lcPreviewEl.querySelector === 'function' ? lcPreviewEl.querySelector('svg') : null;
    if (svg) svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    sizeLiveCanvas({ resetScroll: false });
  } catch {
    liveCanvasRenderedSignature = '';
    liveCanvasDocument = null;
    lcPreviewEl.textContent = 'The live canvas document could not be rendered locally.';
    updateCanvasViewControls();
  }
}

function renderLiveSketchControls(liveSketch) {
  const sketch = liveSketch && typeof liveSketch === 'object' ? liveSketch : {};
  const enabled = sketch.enabled === true;
  const paused = sketch.paused === true;
  const available = sketch.available === true;
  const speed = typeof sketch.speed === 'number' ? sketch.speed : 1;
  if (liveSketchStartBtn) liveSketchStartBtn.disabled = enabled || !available;
  if (liveSketchPauseBtn) liveSketchPauseBtn.disabled = !enabled || paused;
  if (liveSketchResumeBtn) liveSketchResumeBtn.disabled = !enabled || !paused;
  if (liveSketchFinishBtn) liveSketchFinishBtn.disabled = !enabled;
  if (liveSketchExitBtn) liveSketchExitBtn.disabled = !enabled;
  if (liveSketchSpeedEl) {
    const value = String(speed);
    if (![...liveSketchSpeedEl.options ?? []].some((option) => String(option.value) === value)) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = `${value}×`;
      liveSketchSpeedEl.appendChild(option);
    }
    liveSketchSpeedEl.value = value;
  }
  if (liveSketchStatusEl) {
    let text = 'Preview mode (default).';
    if (enabled) {
      text = paused
        ? `Live sketch paused · ${speed}× · approved r${sketch.revision ?? '?'}`
        : `Live sketch active · ${speed}× · approved r${sketch.revision ?? '?'}`;
    } else if (!available) {
      const reason = sketch.unavailableReason;
      if (reason === 'stopped') text = 'Live sketch unavailable while STOP is latched.';
      else if (reason === 'mode') text = 'Live sketch is available only in Discuss, Explore or Eli takeover.';
      else if (reason === 'authoring-off') text = 'Enable Allow authoring before starting live sketch.';
      else if (reason === 'direct-mode-off') text = 'Enable Direct mode before starting live sketch. Preview remains the default.';
      else text = 'Live sketch unavailable.';
    }
    liveSketchStatusEl.textContent = text;
    liveSketchStatusEl.dataset.error = String(!enabled && !available && sketch.unavailableReason === 'stopped');
  }
}

async function liveSketchControlCommand(action, extra = {}) {
  try {
    const response = await fetch('/api/live-canvas/live-sketch', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, ...extra }),
    });
    const data = await response.json().catch(() => ({}));
    if (data.state) renderLiveCanvas(data.state);
    if (!response.ok || data.ok === false) {
      if (liveSketchStatusEl) {
        liveSketchStatusEl.textContent = data.error ?? `Live sketch ${action} refused (HTTP ${response.status}).`;
        liveSketchStatusEl.dataset.error = 'true';
      }
      return null;
    }
    return data;
  } catch {
    if (liveSketchStatusEl) {
      liveSketchStatusEl.textContent = 'Could not reach the live sketch service.';
      liveSketchStatusEl.dataset.error = 'true';
    }
    return null;
  }
}

function renderLiveCanvas(state) {
  liveCanvasState = state;
  if (!state) {
    liveCanvasSay('Live canvas unavailable.', true);
    return;
  }
  renderLiveSketchControls(state.liveSketch);
  const safety = state.safety ?? {};
  liveCanvasSay(
    `Approved r${state.approvedRevision} · pending ${state.pendingRevision ?? 'none'} · ` +
      `direct ${state.directMode ? 'on' : 'off'} · authoring ${state.authoring ? 'on' : 'off'} · ` +
      `draft inspection ${state.workingDraftInspection ? 'authorized' : 'off'} · ` +
      `pending history ${state.pendingHistoryLength ?? 0} · ` +
      `mode ${safety.mode ?? '?'}${safety.stopped ? ' · STOP' : ''} · history ${state.historyLength}`,
    Boolean(safety.stopped),
  );
  if (lcAuthoringEl) lcAuthoringEl.checked = state.authoring === true;
  if (lcDirectEl) lcDirectEl.checked = state.directMode === true;
  if (lcDraftInspectionEl) lcDraftInspectionEl.checked = state.workingDraftInspection === true;
  if (lcPendingUndoBtn) lcPendingUndoBtn.disabled = safety.stopped === true || (state.pendingHistoryLength ?? 0) === 0;
  if (lcIntentEl && document.activeElement !== lcIntentEl) lcIntentEl.value = state.intent ?? '';
  if (lcApproveBtn) lcApproveBtn.disabled = state.pendingRevision === null || safety.stopped === true;
  if (lcRejectBtn) lcRejectBtn.disabled = state.pendingRevision === null;
  if (lcUndoBtn) lcUndoBtn.disabled = safety.stopped === true || state.historyLength === 0;
  const liveDocument = state.pending ?? state.approved;
  if (lcPanelEl) lcPanelEl.dataset.pending = String(Boolean(state.pending));
  if (lcBadgeEl) {
    lcBadgeEl.textContent = state.pending
      ? `Pending r${state.pendingRevision} · Director only`
      : state.approved
        ? `Live r${state.approvedRevision}`
        : 'No drawing';
    lcBadgeEl.dataset.state = state.pending ? 'pending' : state.approved ? 'live' : 'empty';
  }
  if (lcSummaryEl) {
    lcSummaryEl.textContent = state.pending
      ? `Pending revision ${state.pendingRevision} (director-only; not published).`
      : state.approved
        ? `Approved revision ${state.approvedRevision} is public.`
        : 'No approved live canvas.';
  }
  liveCanvasDraw(liveDocument, state.pending ? `Pending r${state.pendingRevision} — not published` : state.approved ? `Approved r${state.approvedRevision}` : '');
  liveCanvasFindings(state.lastFindings ?? []);
}

async function loadLiveCanvas() {
  try {
    const response = await fetch('/api/live-canvas/state');
    if (!response.ok) {
      liveCanvasSay(response.status === 401 ? 'Director authentication required.' : `Live canvas unavailable (HTTP ${response.status}).`, true);
      return;
    }
    renderLiveCanvas(await response.json());
  } catch {
    liveCanvasSay('Could not reach the live canvas service.', true);
  }
}

async function liveCanvasCommand(path, body) {
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      liveCanvasFindings([...(data.findings ?? []), ...(data.error ? [{ code: 'refused', message: data.error }] : [])]);
      if (data.resync) liveCanvasSay('The live canvas moved; the preview has been resynced.', true);
      else liveCanvasSay(data.error ?? `Refused (HTTP ${response.status}).`, true);
      return null;
    }
    if (data.state) renderLiveCanvas(data.state);
    else await loadLiveCanvas();
    return data;
  } catch {
    liveCanvasSay('Could not reach the live canvas service.', true);
    return null;
  }
}

initializePanel('live-canvas', () => {
lcApproveBtn?.addEventListener('click', () => {
  if (!liveCanvasState?.pendingRevision) return;
  void liveCanvasCommand('/api/live-canvas/approve', { revision: liveCanvasState.pendingRevision });
});
lcRejectBtn?.addEventListener('click', () => void liveCanvasCommand('/api/live-canvas/reject', {}));
lcClearBtn?.addEventListener('click', () => void liveCanvasCommand('/api/live-canvas/clear', {}));
lcUndoBtn?.addEventListener('click', () => void liveCanvasCommand('/api/live-canvas/undo', {}));
lcPendingUndoBtn?.addEventListener('click', () => void liveCanvasCommand('/api/live-canvas/pending-undo', {}));
lcDraftInspectionEl?.addEventListener('change', () => void liveCanvasCommand('/api/live-canvas/working-draft-inspection', { enabled: lcDraftInspectionEl.checked }));
lcAuthoringEl?.addEventListener('change', () => void liveCanvasCommand('/api/live-canvas/authoring', { enabled: lcAuthoringEl.checked }));
lcDirectEl?.addEventListener('change', () => void liveCanvasCommand('/api/live-canvas/direct', { enabled: lcDirectEl.checked }));
liveSketchStartBtn?.addEventListener('click', () => void liveSketchControlCommand('enable'));
liveSketchPauseBtn?.addEventListener('click', () => void liveSketchControlCommand('pause'));
liveSketchResumeBtn?.addEventListener('click', () => void liveSketchControlCommand('resume'));
liveSketchFinishBtn?.addEventListener('click', () => void liveSketchControlCommand('finish'));
liveSketchExitBtn?.addEventListener('click', () => void liveSketchControlCommand('disable'));
liveSketchSpeedEl?.addEventListener('change', () => void liveSketchControlCommand('speed', { speed: Number(liveSketchSpeedEl.value) }));
lcFitBtn?.addEventListener('click', () => setCanvasZoom(1));
lcZoomInBtn?.addEventListener('click', () => setCanvasZoom(canvasZoom * 1.25, { resetScroll: false }));
lcZoomOutBtn?.addEventListener('click', () => setCanvasZoom(canvasZoom / 1.25, { resetScroll: false }));
lcRestoreBtn?.addEventListener('click', restoreCanvasWorkspace);
lcExpandBtn?.addEventListener('click', () => setCanvasExpanded(!canvasExpanded));
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && canvasExpanded) {
    event.preventDefault?.();
    restoreCanvasWorkspace();
  }
});
window.addEventListener('resize', () => sizeLiveCanvas());
if (typeof ResizeObserver !== 'undefined' && lcViewportEl) {
  canvasViewportObserver = new ResizeObserver(() => sizeLiveCanvas());
  canvasViewportObserver.observe(lcViewportEl);
}
document.getElementById('live-save-intent')?.addEventListener('click', () => {
  void liveCanvasCommand('/api/live-canvas/intent', { intent: lcIntentEl?.value ?? '' }).then((data) => {
    if (data) liveCanvasSay('Retained intent saved as a summary. No drawing was persisted.');
  });
});
lcExportBtn?.addEventListener('click', () => {
  fetch('/api/live-canvas/export')
    .then(async (response) => {
      if (!response.ok) throw new Error(`Export refused (HTTP ${response.status}).`);
      const blob = await response.blob();
      const disposition = response.headers.get('content-disposition') ?? '';
      const filename = /filename="?([^";]+)"?/.exec(disposition)?.[1] ?? 'live-sketch.json';
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = filename;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      liveCanvasSay(`Exported the approved visual as ${filename}. This is a Reassemble integration hook, not an automatic save.`);
    })
    .catch((error) => liveCanvasSay(error?.message ?? 'Live canvas export failed.', true));
});

void loadLiveCanvas();
setInterval(() => void loadLiveCanvas(), 2500);
updateCanvasViewControls();
});


// --- rehearsal studio ------------------------------------------------------
//
// Director-only. Rehearsal state lives on disk under the server's rehearsal
// directory, keyed by production id and revision, so an open draft survives a
// provider renewal, model swap or server restart. Reassemble is a pure diff of
// accepted items: it builds a new revision in staging, validates it and installs
// it with a backup, but never activates the show or moves the live stage.

const rehSelectEl = document.getElementById('rehearsal-select');
const rehStartBtn = document.getElementById('rehearsal-start');
const rehStatusEl = document.getElementById('rehearsal-status');
const rehNoteSceneEl = document.getElementById('rehearsal-note-scene');
const rehNoteTextEl = document.getElementById('rehearsal-note-text');
const rehAddNoteBtn = document.getElementById('rehearsal-add-note');
const rehNotesEl = document.getElementById('rehearsal-notes');
const rehCorrectionKindEl = document.getElementById('rehearsal-correction-kind');
const rehCorrectionSceneEl = document.getElementById('rehearsal-correction-scene');
const rehCorrectionValueEl = document.getElementById('rehearsal-correction-value');
const rehAddCorrectionBtn = document.getElementById('rehearsal-add-correction');
const rehAudioFileEl = document.getElementById('rehearsal-audio-file');
const rehUploadAudioBtn = document.getElementById('rehearsal-upload-audio');
const rehCaptureVisualBtn = document.getElementById('rehearsal-capture-visual');
const rehCorrectionsEl = document.getElementById('rehearsal-corrections');
const rehVisualsEl = document.getElementById('rehearsal-visuals');
const rehNewIdEl = document.getElementById('rehearsal-new-id');
const rehConfirmEl = document.getElementById('rehearsal-confirm-replace');
const rehPreviewBtn = document.getElementById('rehearsal-preview');
const rehReassembleBtn = document.getElementById('rehearsal-reassemble');
const rehResetBtn = document.getElementById('rehearsal-reset');
const rehPreviewSummaryEl = document.getElementById('rehearsal-preview-summary');
const rehNarrationEl = document.getElementById('rehearsal-narration');
const rehFindingsEl = document.getElementById('rehearsal-findings');

let rehearsalTarget = null;
let rehearsalDraft = null;
let rehearsalScenes = [];

function rehearsalSay(text, error = false) {
  if (!rehStatusEl) return;
  rehStatusEl.textContent = text;
  rehStatusEl.dataset.error = String(error);
}

function rehearsalFindings(findings) {
  if (!rehFindingsEl) return;
  rehFindingsEl.textContent = '';
  for (const finding of Array.isArray(findings) ? findings : []) {
    const line = document.createElement('div');
    line.textContent = typeof finding === 'string' ? finding : `${finding.code}: ${finding.message}`;
    line.dataset.error = 'true';
    rehFindingsEl.appendChild(line);
  }
}

function fillSceneSelect(select, scenes) {
  if (!select) return;
  const previous = select.value;
  select.textContent = '';
  for (const scene of scenes) {
    const option = document.createElement('option');
    option.value = scene.id;
    option.textContent = scene.title;
    select.appendChild(option);
  }
  if (previous && scenes.some((scene) => scene.id === previous)) select.value = previous;
}

function rehearsalItemRow(label, item, onChange) {
  const row = document.createElement('div');
  row.style.borderTop = '1px solid var(--line)';
  row.style.padding = '.3rem 0';
  const text = document.createElement('div');
  text.textContent = label;
  row.appendChild(text);
  const controls = document.createElement('div');
  controls.className = 'row';
  const add = (name, handler, disabled = false) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = name;
    button.disabled = disabled;
    button.addEventListener('click', handler);
    controls.appendChild(button);
  };
  add('Accept', () => onChange(item.id, 'accepted'), item.status === 'accepted');
  add('Reject', () => onChange(item.id, 'rejected'), item.status === 'rejected');
  add('Delete', () => onChange(item.id, 'delete'));
  row.appendChild(controls);
  return row;
}

function describeCorrection(correction) {
  const at = correction.sceneId ? ` · ${correction.sceneId}` : correction.cueName ? ` · ${correction.cueName}` : '';
  const value = correction.value !== undefined ? ` → ${String(correction.value).slice(0, 80)}` : correction.assetId ? ` → audio ${correction.assetId}` : correction.visualId ? ` → visual ${correction.visualId}` : '';
  return `${correction.kind}${at} [${correction.status}]${value}`;
}

function renderRehearsal() {
  const draft = rehearsalDraft;
  const open = Boolean(draft);
  if (rehAddNoteBtn) rehAddNoteBtn.disabled = !open;
  if (rehAddCorrectionBtn) rehAddCorrectionBtn.disabled = !open;
  if (rehUploadAudioBtn) rehUploadAudioBtn.disabled = !open;
  if (rehCaptureVisualBtn) rehCaptureVisualBtn.disabled = !open;
  if (rehPreviewBtn) rehPreviewBtn.disabled = !open;
  if (rehReassembleBtn) rehReassembleBtn.disabled = !open;
  if (rehResetBtn) rehResetBtn.disabled = !open;

  if (!draft) {
    if (rehNotesEl) rehNotesEl.textContent = 'No rehearsal open.';
    if (rehCorrectionsEl) rehCorrectionsEl.textContent = '';
    if (rehVisualsEl) rehVisualsEl.textContent = '';
    if (rehPreviewSummaryEl) rehPreviewSummaryEl.textContent = '';
    if (rehNarrationEl) rehNarrationEl.textContent = '';
    return;
  }

  fillSceneSelect(rehNoteSceneEl, rehearsalScenes);
  fillSceneSelect(rehCorrectionSceneEl, rehearsalScenes);

  if (rehNotesEl) {
    rehNotesEl.textContent = '';
    if (draft.notes.length === 0) rehNotesEl.textContent = 'No notes yet.';
    for (const note of draft.notes) {
      rehNotesEl.appendChild(rehearsalItemRow(
        `${note.sceneId ? `${note.sceneId}: ` : ''}${note.text} [${note.status}]`,
        note,
        (id, status) => void rehearsalItemStatus(id, status),
      ));
    }
  }

  if (rehCorrectionsEl) {
    rehCorrectionsEl.textContent = '';
    if (draft.corrections.length === 0) rehCorrectionsEl.textContent = 'No corrections yet.';
    for (const correction of draft.corrections) {
      rehCorrectionsEl.appendChild(rehearsalItemRow(
        describeCorrection(correction),
        correction,
        (id, status) => void rehearsalItemStatus(id, status),
      ));
    }
  }

  if (rehVisualsEl) {
    rehVisualsEl.textContent = draft.visuals.length === 0
      ? 'No captured visuals.'
      : `Captured visuals: ${draft.visuals.map((visual) => visual.visualId).join(', ')}`;
  }

  rehearsalSay(
    `Draft r${draft.revision} · ${draft.notes.length} notes · ${draft.corrections.length} corrections · ${draft.visuals.length} visuals · ${draft.assets.length} assets · ${draft.status}`,
  );
}

function rehearsalTargetFromSelect() {
  const id = rehSelectEl?.value ?? '';
  if (!id) return null;
  const found = productionList.find((production) => production.id === id);
  return { id, revision: found?.revision ?? undefined };
}

async function rehearsalCommand(path, extra = {}, method = 'POST') {
  if (!rehearsalTarget) {
    rehearsalSay('Start a rehearsal first.', true);
    return null;
  }
  const body = {
    productionId: rehearsalTarget.id,
    productionRevision: rehearsalTarget.revision,
    ...(rehearsalDraft ? { expectedRevision: rehearsalDraft.revision } : {}),
    ...extra,
  };
  try {
    const response = await fetch(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      rehearsalFindings(data.findings ?? []);
      rehearsalSay(data.error ?? `Refused (HTTP ${response.status}).`, true);
      return null;
    }
    return data;
  } catch {
    rehearsalSay('Could not reach the rehearsal service.', true);
    return null;
  }
}

async function loadRehearsalProductions() {
  try {
    const response = await fetch('/api/production/list');
    if (!response.ok) return;
    const body = await response.json();
    const productions = Array.isArray(body.productions) ? body.productions : [];
    if (!rehSelectEl) return;
    rehSelectEl.textContent = '';
    for (const production of productions) {
      const option = document.createElement('option');
      option.value = production.id;
      option.textContent = `${production.title} · rev ${production.revision}`;
      rehSelectEl.appendChild(option);
    }
    if (productions.length === 0) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = 'No valid productions found';
      rehSelectEl.appendChild(option);
    }
  } catch {
    // The operator can still start a rehearsal once the service is reachable.
  }
}

async function startRehearsal() {
  const target = rehearsalTargetFromSelect();
  if (!target) return rehearsalSay('Choose a production first.', true);
  if (rehStartBtn) rehStartBtn.disabled = true;
  try {
    const response = await fetch('/api/rehearsal/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ productionId: target.id, ...(target.revision ? { productionRevision: target.revision } : {}) }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      rehearsalSay(body.error ?? `Could not start a rehearsal (HTTP ${response.status}).`, true);
      return;
    }
    rehearsalTarget = target;
    rehearsalDraft = body.draft;
    rehearsalScenes = Array.isArray(body.sourceScenes) ? body.sourceScenes : [];
    rehearsalFindings([]);
    if (rehPreviewSummaryEl) rehPreviewSummaryEl.textContent = '';
    if (rehNarrationEl) rehNarrationEl.textContent = '';
    renderRehearsal();
  } catch {
    rehearsalSay('Could not reach the rehearsal service.', true);
  } finally {
    if (rehStartBtn) rehStartBtn.disabled = false;
  }
}

async function rehearsalItemStatus(id, status) {
  if (!rehearsalDraft) return;
  const data = status === 'delete'
    ? await rehearsalCommand('/api/rehearsal/delete', { id })
    : await rehearsalCommand('/api/rehearsal/status', { id, status });
  if (data?.draft) {
    rehearsalDraft = data.draft;
    renderRehearsal();
  }
}

async function addRehearsalNote() {
  const text = rehNoteTextEl?.value?.trim() ?? '';
  if (!text) return rehearsalSay('Write a note first.', true);
  const data = await rehearsalCommand('/api/rehearsal/note', {
    text,
    ...(rehNoteSceneEl?.value ? { sceneId: rehNoteSceneEl.value } : {}),
  });
  if (data?.draft) {
    rehearsalDraft = data.draft;
    if (rehNoteTextEl) rehNoteTextEl.value = '';
    renderRehearsal();
  }
}

async function addRehearsalCorrection() {
  const kind = rehCorrectionKindEl?.value ?? 'scene-title';
  const value = rehCorrectionValueEl?.value ?? '';
  const needsScene = kind.startsWith('scene-') || kind === 'narration-script';
  const needsValue = kind !== 'narration-audio' && kind !== 'visual';
  if (needsValue && value.trim() === '') return rehearsalSay('Enter a value for this correction.', true);
  const data = await rehearsalCommand('/api/rehearsal/correction', {
    kind,
    ...(needsScene && rehCorrectionSceneEl?.value ? { sceneId: rehCorrectionSceneEl.value } : {}),
    ...(needsValue || kind === 'cue' || kind === 'layout' || kind === 'briefing' ? { value } : {}),
  });
  if (data?.draft) {
    rehearsalDraft = data.draft;
    if (rehCorrectionValueEl) rehCorrectionValueEl.value = '';
    renderRehearsal();
  }
}

async function uploadRehearsalAudio() {
  const file = rehAudioFileEl?.files?.[0];
  if (!file) return rehearsalSay('Choose a local audio file first.', true);
  if (!rehearsalTarget || !rehearsalDraft) return rehearsalSay('Start a rehearsal first.', true);
  const sceneId = rehCorrectionSceneEl?.value ?? rehearsalScenes[0]?.id ?? '';
  if (!sceneId) return rehearsalSay('Choose a scene for the narration.', true);
  const params = new URLSearchParams({
    productionId: rehearsalTarget.id,
    productionRevision: String(rehearsalTarget.revision ?? ''),
    expectedRevision: String(rehearsalDraft.revision),
  });
  try {
    rehearsalSay('Uploading audio…');
    const response = await fetch(`/api/rehearsal/asset?${params.toString()}`, {
      method: 'POST',
      headers: {
        'content-type': file.type || 'application/octet-stream',
        'x-filename': file.name,
      },
      body: await file.arrayBuffer(),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      rehearsalSay(body.error ?? `Audio upload refused (HTTP ${response.status}).`, true);
      return;
    }
    rehearsalDraft = body.draft;
    const data = await rehearsalCommand('/api/rehearsal/correction', {
      kind: 'narration-audio',
      sceneId,
      assetId: body.asset.id,
    });
    if (data?.draft) {
      rehearsalDraft = data.draft;
      if (rehAudioFileEl) rehAudioFileEl.value = '';
      renderRehearsal();
      rehearsalSay('Narration audio staged. Accept the correction to apply it.');
    }
  } catch {
    rehearsalSay('The audio upload failed. Nothing was changed.', true);
  }
}

async function captureRehearsalVisual() {
  const sceneId = rehCorrectionSceneEl?.value ?? rehearsalScenes[0]?.id ?? '';
  const data = await rehearsalCommand('/api/rehearsal/visual', {
    ...(sceneId ? { sceneId } : {}),
    visualId: `rehearsal-${(rehearsalDraft?.rehearsalId ?? 'draft').slice(-8)}-${(rehearsalDraft?.visuals.length ?? 0) + 1}`,
  });
  if (!data?.draft) return;
  rehearsalDraft = data.draft;
  const visual = rehearsalDraft.visuals.at(-1);
  if (visual && sceneId) {
    const added = await rehearsalCommand('/api/rehearsal/correction', {
      kind: 'visual',
      sceneId,
      visualId: visual.id,
    });
    if (added?.draft) rehearsalDraft = added.draft;
  }
  renderRehearsal();
  rehearsalSay('Captured the approved live canvas. Accept its visual correction to apply it.');
}

async function previewRehearsal() {
  if (!rehearsalDraft) return;
  const newId = rehNewIdEl?.value?.trim() ?? '';
  const data = await rehearsalCommand('/api/rehearsal/preview', newId ? { newId } : {});
  if (!data) return;
  const preview = data.preview;
  rehearsalFindings(preview.findings ?? []);
  if (rehPreviewSummaryEl) {
    const changes = Array.isArray(preview.changes) ? preview.changes.length : 0;
    rehPreviewSummaryEl.textContent = preview.ok
      ? `Ready: ${changes} accepted change(s) → ${preview.target.id} revision ${preview.target.revision}` +
        `${preview.target.requiresNewId ? ' (source is active; a new id is required)' : ''}` +
        `${preview.target.targetExists ? ` · existing revision ${preview.target.installedRevision ?? 'unknown'}` : ''}`
      : 'Preview refused — see findings.';
  }
  if (rehNarrationEl) {
    rehNarrationEl.textContent = '';
    for (const flag of Array.isArray(preview.narrationFlags) ? preview.narrationFlags : []) {
      const line = document.createElement('div');
      line.textContent = `narration · ${flag.sceneId} · ${flag.state}${flag.audio ? ` · ${flag.audio}` : ''}`;
      rehNarrationEl.appendChild(line);
    }
  }
}

async function reassembleRehearsal() {
  if (!rehearsalDraft) return;
  const newId = rehNewIdEl?.value?.trim() ?? '';
  const data = await rehearsalCommand('/api/rehearsal/commit', {
    ...(newId ? { newId } : {}),
    ...(rehConfirmEl?.checked ? { confirmReplace: true } : {}),
  });
  if (!data) {
    await previewRehearsal();
    return;
  }
  rehearsalFindings([]);
  rehearsalDraft = null;
  rehearsalScenes = [];
  renderRehearsal();
  if (rehPreviewSummaryEl) {
    rehPreviewSummaryEl.textContent = `Installed ${data.installed.id} revision ${data.installed.revision}${data.backup ? `; backup at ${data.backup}` : ''}. Not activated.`;
  }
  rehearsalSay(`Reassembled ${data.installed.id} revision ${data.installed.revision}. The live show was not touched.`);
}

async function resetRehearsal() {
  if (!rehearsalDraft) return;
  const data = await rehearsalCommand('/api/rehearsal/draft', {}, 'DELETE');
  if (!data?.ok) return;
  rehearsalDraft = null;
  rehearsalScenes = [];
  rehearsalFindings([]);
  renderRehearsal();
  if (rehPreviewSummaryEl) rehPreviewSummaryEl.textContent = 'Draft discarded.';
  if (rehNarrationEl) rehNarrationEl.textContent = '';
}

initializePanel('rehearsal', () => {
rehStartBtn?.addEventListener('click', startRehearsal);
rehAddNoteBtn?.addEventListener('click', addRehearsalNote);
rehAddCorrectionBtn?.addEventListener('click', addRehearsalCorrection);
rehUploadAudioBtn?.addEventListener('click', uploadRehearsalAudio);
rehCaptureVisualBtn?.addEventListener('click', captureRehearsalVisual);
rehPreviewBtn?.addEventListener('click', previewRehearsal);
rehReassembleBtn?.addEventListener('click', reassembleRehearsal);
rehResetBtn?.addEventListener('click', resetRehearsal);

void loadRehearsalProductions();
});

// --- production conversational canvas (typed GPT-Live) ---------------------
//
// One authoritative live canvas per active production. This panel is the
// production Director surface; Canvas Studio remains a separate loopback
// development workspace. Speech output is routed to exactly one explicit owner
// (Director browser or stage) through the SSE stream and is cut by STOP, mute,
// blackout and Private.

const convStatusEl = document.getElementById('live-conv-status');
const convConnectBtn = document.getElementById('live-conv-connect');
const convDisconnectBtn = document.getElementById('live-conv-disconnect');
const convTerminateBtn = document.getElementById('live-conv-terminate');
const convInterruptBtn = document.getElementById('live-conv-interrupt');
const convAudioOwnerEl = document.getElementById('live-conv-audio-owner');
const convSpeakEl = document.getElementById('live-conv-speak');
const convMessagesEl = document.getElementById('live-conv-messages');
const convInputEl = document.getElementById('live-conv-input');
const convSendBtn = document.getElementById('live-conv-send');
const convRefreshBtn = document.getElementById('live-conv-refresh');
const convToolsEl = document.getElementById('live-conv-tools');
const convUsageEl = document.getElementById('live-conv-usage');
const convMessageEl = document.getElementById('live-conv-message');
const convMicEnableBtn = document.getElementById('live-conv-mic-enable');
const convMicDisableBtn = document.getElementById('live-conv-mic-disable');
const convMicMuteBtn = document.getElementById('live-conv-mic-mute');
const convMicDeviceEl = document.getElementById('live-conv-mic-device');
const convMicRefreshBtn = document.getElementById('live-conv-mic-refresh');
const convMicModeEl = document.getElementById('live-conv-mic-mode');
const convMicGainEl = document.getElementById('live-conv-mic-gain');
const convMicGainOut = document.getElementById('live-conv-mic-gain-output');
const convMicPttBtn = document.getElementById('live-conv-mic-ptt');
const convMicWaveformEl = document.getElementById('live-conv-mic-waveform');
const convMicMeterEl = document.getElementById('live-conv-mic-meter');
const convMicMeterFillEl = document.getElementById('live-conv-mic-meter-fill');
const convMicIndicatorEl = document.getElementById('live-conv-mic-indicator');
const convMicPermissionEl = document.getElementById('live-conv-mic-permission');
const convMicConnectionEl = document.getElementById('live-conv-mic-connection');
const convMicSessionTimeEl = document.getElementById('live-conv-mic-session-time');
const convMicTransmitEl = document.getElementById('live-conv-mic-transmit');
const convMicLevelEl = document.getElementById('live-conv-mic-level');
const convMicEchoEl = document.getElementById('live-conv-mic-echo');
const convMicStatusEl = document.getElementById('live-conv-mic-status');
let productionConversation = null;
let conversationSending = false;
let productionMicState = { active: false, transmitting: false, permission: 'unknown', devices: [], waveform: [] };
let microphoneStarting = false;
let micDeviceSignature = '';
let lastMicInterruptedAt = 0;
let lastVoiceInterruptionCount = 0;
let micStatusOverride = null;

function conversationSay(text, error = false) {
  if (!convMessageEl) return;
  convMessageEl.textContent = text;
  convMessageEl.dataset.error = String(error);
}

function drawMicWaveform(samples) {
  if (!convMicWaveformEl || typeof convMicWaveformEl.getContext !== 'function') return;
  const ctx = convMicWaveformEl.getContext('2d');
  if (!ctx) return;
  const width = convMicWaveformEl.width || 480;
  const height = convMicWaveformEl.height || 64;
  ctx.fillStyle = '#0b0805';
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = 'rgba(242, 169, 59, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, height / 2);
  ctx.lineTo(width, height / 2);
  for (let x = 0; x <= width; x += 48) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
  }
  ctx.stroke();
  const values = Array.isArray(samples) ? samples : [];
  if (values.length === 0) {
    ctx.fillStyle = 'rgba(244, 233, 210, 0.4)';
    ctx.font = '11px ui-monospace, monospace';
    ctx.fillText('Microphone is off', 10, height / 2 + 4);
    return;
  }
  ctx.strokeStyle = '#ffd27a';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  for (let index = 0; index < values.length; index += 1) {
    const value = Math.max(-1, Math.min(1, Number(values[index]) || 0));
    const x = (index / Math.max(1, values.length - 1)) * width;
    const y = height / 2 - value * (height * 0.4);
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
}

function updateMicMeter(levels = {}) {
  const peak = Number.isFinite(levels.peak) ? levels.peak : 0;
  const rms = Number.isFinite(levels.rms) ? levels.rms : 0;
  if (convMicMeterFillEl) convMicMeterFillEl.style.width = `${Math.min(100, Math.round(peak * 100))}%`;
  if (convMicMeterEl) convMicMeterEl.dataset.clipping = String(Boolean(levels.clipping || productionMicState.clipping));
  if (convMicLevelEl) convMicLevelEl.textContent = `${rms.toFixed(3)} RMS / ${peak.toFixed(3)} peak`;
  drawMicWaveform(levels.waveform ?? productionMicState.waveform ?? []);
}

function micPermissionLabel(permission) {
  switch (permission) {
    case 'granted': return 'Granted';
    case 'denied': return 'Denied';
    case 'prompt': return 'Prompt required';
    case 'unavailable': return 'Unavailable';
    default: return 'Unknown';
  }
}

function formatSessionTime(session) {
  if (!session || session.maxSeconds === null || session.maxSeconds === undefined) return 'No fixed limit reported';
  if (session.remainingSeconds === null || session.remainingSeconds === undefined) return 'Not connected';
  const seconds = Math.max(0, Math.round(session.remainingSeconds));
  const minutes = Math.floor(seconds / 60);
  const rest = String(seconds % 60).padStart(2, '0');
  return `${minutes}:${rest} remaining of ${Math.round(session.maxSeconds)}s`;
}

function renderConversationMic() {
  const local = productionMicController?.snapshot?.() ?? productionMicState ?? {};
  const serverMic = productionConversation?.microphone ?? {};
  const live = productionConversation?.live ?? {};
  const status = live.status ?? 'disconnected';
  const session = productionConversation?.session ?? null;
  const voice = productionConversation?.voice ?? {};
  const safetyAllowed = !current || liveSpeechAllowedState(current);
  const active = Boolean(local.active || serverMic.active);
  const transmitting = Boolean(local.active && local.transmitting && serverMic.active && serverMic.transmitting && safetyAllowed);
  const speaking = Boolean(
    productionConversation?.speech?.activeUtteranceId ||
    voice.outputActive ||
    productionConversationActivity?.speaking ||
    directorLiveSpeech.stats?.().playingUtteranceId,
  );
  const thinking = Boolean(live.turnInFlight || voice.thinking || productionConversationActivity?.thinking);
  const justInterrupted = Date.now() - lastMicInterruptedAt < 3500;
  const denied = local.permission === 'denied' || local.errorCode === 'denied';
  let indicatorState = 'idle';
  let indicatorText = 'Idle';
  if (denied || local.errorCode === 'insecure' || local.errorCode === 'unsupported') {
    indicatorState = 'error';
    indicatorText = 'Permission issue';
  } else if (justInterrupted) {
    indicatorState = 'interrupted';
    indicatorText = 'Interrupted';
  } else if (speaking) {
    indicatorState = 'speaking';
    indicatorText = 'Speaking';
  } else if (thinking) {
    indicatorState = 'thinking';
    indicatorText = 'Thinking';
  } else if (transmitting) {
    indicatorState = 'listening';
    indicatorText = local.muted ? 'Muted' : 'Listening';
  } else if (active) {
    indicatorState = 'idle';
    indicatorText = local.muted ? 'Muted' : 'Microphone ready';
  }
  if (convMicIndicatorEl) {
    convMicIndicatorEl.dataset.state = indicatorState;
    convMicIndicatorEl.textContent = indicatorText;
  }
  const blocked = Boolean(current && !liveSpeechAllowedState(current));
  if (convMicEnableBtn) {
    convMicEnableBtn.disabled = microphoneStarting || active || status !== 'connected' || blocked;
  }
  if (convMicDisableBtn) convMicDisableBtn.disabled = !active && !microphoneStarting;
  if (convMicMuteBtn) {
    convMicMuteBtn.disabled = !active;
    convMicMuteBtn.setAttribute('aria-pressed', String(Boolean(local.muted)));
    convMicMuteBtn.textContent = local.muted ? 'Unmute input' : 'Mute input';
  }
  if (convMicPttBtn) {
    convMicPttBtn.disabled = !active || local.mode !== 'push-to-talk';
    convMicPttBtn.setAttribute('aria-pressed', String(Boolean(local.pushToTalk)));
  }
  if (convMicDeviceEl) convMicDeviceEl.disabled = active;
  if (convMicRefreshBtn) convMicRefreshBtn.disabled = active;
  if (convMicModeEl) {
    if (local.mode && convMicModeEl.value !== local.mode) convMicModeEl.value = local.mode;
  }
  if (convMicGainEl && !convMicGainEl.dataset.dragging) {
    const percent = Math.round((Number.isFinite(local.gain) ? local.gain : 1) * 100);
    if (convMicGainEl.value !== String(percent)) convMicGainEl.value = String(percent);
    if (convMicGainOut) convMicGainOut.textContent = `${percent}%`;
  } else if (convMicGainOut) {
    convMicGainOut.textContent = `${convMicGainEl?.value ?? 100}%`;
  }
  if (convMicPermissionEl) convMicPermissionEl.textContent = micPermissionLabel(local.permission);
  if (convMicConnectionEl) convMicConnectionEl.textContent = status === 'connected' ? (transmitting ? 'Connected · microphone live' : 'Connected') : status;
  if (convMicSessionTimeEl) convMicSessionTimeEl.textContent = formatSessionTime(session);
  if (convMicTransmitEl) {
    convMicTransmitEl.textContent = transmitting
      ? `Transmitting${local.captureId || serverMic.captureId ? ` (${String(local.captureId || serverMic.captureId).slice(0, 12)})` : ''}`
      : active ? 'Open, not transmitting' : 'Not transmitting';
  }
  if (convMicEchoEl) {
    const echo = local.echoCancellation ?? serverMic.constraints?.echoCancellation;
    const noise = local.noiseSuppression ?? serverMic.constraints?.noiseSuppression;
    const agc = local.autoGainControl ?? serverMic.constraints?.autoGainControl;
    convMicEchoEl.textContent = echo === false ? 'Off' : `${echo === true ? 'On' : 'Not reported'}${noise === true ? ' · noise suppression' : ''}${agc === true ? ' · AGC' : ''}`;
  }
  if (convMicStatusEl) {
    let message;
    let isError = false;
    if (micStatusOverride) {
      message = micStatusOverride.text;
      isError = micStatusOverride.error === true;
    } else if (local.lastError || serverMic.stoppedReason || (local.stoppedReason && local.stoppedReason !== 'operator' && local.stoppedReason !== 'pagehide')) {
      const reason = local.lastError || serverMic.stoppedReason || local.stoppedReason;
      message = local.errorCode === 'denied' || blocked || local.stoppedReason === 'device-disconnected'
        ? `Microphone stopped: ${reason}`
        : `Microphone: ${reason}`;
      isError = Boolean(local.lastError) || blocked || local.stoppedReason === 'device-disconnected';
    } else if (transmitting) {
      message = local.muted ? 'Microphone is open but muted.' : 'Microphone is transmitting to the active GPT-Live session.';
    } else if (active) {
      message = local.mode === 'push-to-talk'
        ? 'Microphone is open. Hold the talk button (or key) to transmit.'
        : 'Microphone is open. Speak naturally; the assistant listens and can be interrupted.';
    } else if (status !== 'connected') {
      message = 'Connect GPT-Live, then press Enable microphone to open capture explicitly.';
    } else {
      message = 'Microphone is off. It opens only when you choose Enable microphone.';
    }
    convMicStatusEl.textContent = message;
    convMicStatusEl.dataset.error = String(isError);
  }
  updateMicMeter({ peak: local.peak ?? 0, rms: local.rms ?? 0, clipping: local.clipping, waveform: local.waveform ?? [] });
  syncMicDeviceOptions(local.devices ?? []);
}

function syncMicDeviceOptions(devices) {
  if (!convMicDeviceEl) return;
  const local = productionMicController?.snapshot?.() ?? productionMicState ?? {};
  const list = Array.isArray(devices) ? devices : [];
  const signature = JSON.stringify(list.map((device) => [device.deviceId, device.label])) + `|${local.deviceId ?? ''}`;
  if (signature === micDeviceSignature) return;
  micDeviceSignature = signature;
  const currentValue = convMicDeviceEl.value;
  convMicDeviceEl.textContent = '';
  const defaultOption = document.createElement('option');
  defaultOption.value = '';
  defaultOption.textContent = 'System default';
  convMicDeviceEl.appendChild(defaultOption);
  for (const device of list) {
    if (!device?.deviceId) continue;
    const option = document.createElement('option');
    option.value = device.deviceId;
    option.textContent = device.label || 'Microphone';
    convMicDeviceEl.appendChild(option);
  }
  const desired = local.deviceId || currentValue;
  if (desired && Array.from(convMicDeviceEl.options ?? []).some((option) => option.value === desired)) {
    convMicDeviceEl.value = desired;
  }
}

function handleMicState(nextState) {
  const wasActive = Boolean(productionMicState?.active);
  productionMicState = nextState;
  if (wasActive && !nextState.active && nextState.stoppedReason && !microphoneStarting) {
    const localOnlyReasons = new Set(['operator', 'safety', 'session-disconnected', 'server-start-refused', 'server-start-failed', 'dispose', 'pagehide', 'pipeline-failed']);
    if (!localOnlyReasons.has(nextState.stoppedReason)) {
      const reason = nextState.stoppedReason;
      micStatusOverride = { text: `Microphone stopped: ${reason}.`, error: true };
      void productionConversationCommand('/api/live-canvas/conversation/microphone/stop', { reason }, 'Microphone stopped; capture tracks closed.');
    }
  }
  renderConversationMic();
}

function handleMicLevels(levels) {
  updateMicMeter(levels);
}

function handleMicVad(event) {
  if (event?.speechStart) {
    const speakingNow = Boolean(
      productionConversation?.speech?.activeUtteranceId ||
      productionConversation?.voice?.outputActive ||
      directorLiveSpeech.stats?.().playingUtteranceId,
    );
    if (speakingNow) {
      lastMicInterruptedAt = Date.now();
      try { directorLiveSpeech.cancel?.('barge-in'); } catch { /* ignore */ }
      void productionConversationCommand('/api/live-canvas/conversation/interrupt', { reason: 'barge-in' }, '');
    }
  }
  renderConversationMic();
}

function handleMicPacketResponse(response) {
  if (response && response.ok === true && response.bargeIn) {
    lastMicInterruptedAt = Date.now();
  }
  renderConversationMic();
}

function stopProductionMicrophoneLocal(reason = 'operator', options = {}) {
  const { notifyServer = true } = options;
  if (!productionMicController) return;
  const before = productionMicController.snapshot();
  if (!before.active && !before.capturing && !before.transmitting) return;
  productionMicController.stop(reason);
  productionMicState = productionMicController.snapshot();
  if (notifyServer) {
    void productionConversationCommand('/api/live-canvas/conversation/microphone/stop', { reason }, '');
  }
  renderConversationMic();
}

async function enableProductionMicrophone() {
  if (!productionMicController || microphoneStarting) return;
  const status = productionConversation?.live?.status ?? 'disconnected';
  if (status !== 'connected') {
    conversationSay('Connect GPT-Live before enabling the microphone.', true);
    return;
  }
  if (current && !liveSpeechAllowedState(current)) {
    conversationSay('Microphone is blocked by the current stage safety state. Clear STOP/mute/Private first.', true);
    return;
  }
  microphoneStarting = true;
  micStatusOverride = null;
  renderConversationMic();
  directorLiveSpeech.arm();
  const mode = convMicModeEl?.value === 'push-to-talk' ? 'push-to-talk' : 'hands-free';
  const gain = Number(convMicGainEl?.value ?? 100) / 100;
  const deviceId = convMicDeviceEl?.value || undefined;
  const enabled = await productionMicController.enable({ deviceId, mode, gain });
  if (!enabled.ok) {
    microphoneStarting = false;
    micStatusOverride = { text: `Microphone: ${enabled.error}`, error: true };
    conversationSay(enabled.error, true);
    renderConversationMic();
    return;
  }
  const local = productionMicController.snapshot();
  const started = await productionConversationCommand('/api/live-canvas/conversation/microphone/start', {
    mode: local.mode,
    gain: local.gain,
    muted: local.muted,
    echoCancellation: local.echoCancellation !== false,
    noiseSuppression: local.noiseSuppression !== false,
    autoGainControl: local.autoGainControl !== false,
    sampleRate: local.sampleRate,
    channels: local.channels,
    deviceSelected: Boolean(local.deviceId),
    ...(local.deviceLabel ? { deviceLabel: local.deviceLabel } : {}),
    permission: local.permission,
    ...(Number.isFinite(local.browserSampleRate) ? { browserSampleRate: local.browserSampleRate } : {}),
  }, 'Microphone ready. Speak naturally; press Stop microphone to close capture.');
  microphoneStarting = false;
  if (!started?.captureId) {
    productionMicController.stop('server-start-refused');
    productionMicState = productionMicController.snapshot();
    renderConversationMic();
    return;
  }
  productionMicController.beginStreaming(started.captureId);
  productionMicState = productionMicController.snapshot();
  renderConversationMic();
}

async function disableProductionMicrophone(reason = 'operator') {
  if (!productionMicController) return;
  productionMicController.stop(reason);
  productionMicState = productionMicController.snapshot();
  micStatusOverride = null;
  await productionConversationCommand('/api/live-canvas/conversation/microphone/stop', { reason }, 'Microphone stopped; capture tracks closed.');
  renderConversationMic();
}

async function toggleProductionMicrophoneMute() {
  if (!productionMicController) return;
  const next = !productionMicController.snapshot().muted;
  productionMicController.setMuted(next);
  productionMicState = productionMicController.snapshot();
  await productionConversationCommand('/api/live-canvas/conversation/microphone/mute', { muted: next }, next ? 'Microphone input muted.' : 'Microphone input unmuted.');
  renderConversationMic();
}

async function refreshConversationMicDevices() {
  if (!productionMicController) return;
  const devices = await productionMicController.listDevices();
  await productionMicController.refreshPermission();
  productionMicState = productionMicController.snapshot();
  syncMicDeviceOptions(devices);
  renderConversationMic();
}

function renderProductionConversation(state) {
  if (!state) return;
  productionConversation = state;
  syncProviderSummary();
  updateFirstRunChecklist();
  const live = state.live ?? {};
  const status = live.status ?? 'disconnected';
  const voice = state.voice ?? {};
  if (Number.isFinite(voice.interruptionCount) && voice.interruptionCount > lastVoiceInterruptionCount) {
    lastVoiceInterruptionCount = voice.interruptionCount;
    lastMicInterruptedAt = Date.now();
  } else if (Number.isFinite(voice.interruptionCount)) {
    lastVoiceInterruptionCount = voice.interruptionCount;
  }
  if (productionMicController && !microphoneStarting) {
    const local = productionMicController.snapshot();
    if ((local.active || local.transmitting) && status !== 'connected') {
      productionMicController.stop('session-disconnected');
      productionMicState = productionMicController.snapshot();
    } else if ((local.active || local.transmitting) && state.microphone && state.microphone.active === false && state.microphone.stoppedReason) {
      productionMicController.stop(state.microphone.stoppedReason);
      productionMicState = productionMicController.snapshot();
    }
  }
  if (convStatusEl) {
    const usage = live.usage ?? {};
    const metrics = live.metrics ?? {};
    const aiNote = state.showControlEnabled ? '' : ' AI show actions are disabled (enable Allow AI show actions for drawing tool calls).';
    convStatusEl.textContent =
      `GPT-Live ${status} · ${live.model ?? '?'} / backend ${live.backendModel ?? '?'}${live.speechEagerness ? ` / eagerness ${live.speechEagerness}` : ''} · ` +
      `generation ${live.generation ?? 'none'} · session ${live.sessionId ?? 'none'} · ` +
      `output owner ${state.audioOutput ?? 'off'} · speech ${state.speech?.activeUtteranceId ? 'active' : 'idle'}` +
      `${live.lastError ? ` · ${live.lastError}` : ''}${aiNote}`;
    convStatusEl.dataset.error = String(status === 'error' || Boolean(live.lastError));
  }
  if (convAudioOwnerEl && state.audioOutput) convAudioOwnerEl.value = state.audioOutput;
  if (convConnectBtn) convConnectBtn.disabled = conversationSending || status === 'connected' || status === 'connecting';
  if (convDisconnectBtn) convDisconnectBtn.disabled = conversationSending || (status !== 'connected' && status !== 'connecting');
  if (convTerminateBtn) convTerminateBtn.disabled = conversationSending || (status !== 'connected' && status !== 'connecting' && status !== 'closing');
  if (convInterruptBtn) convInterruptBtn.disabled = !(state.speech?.activeUtteranceId || live.turnInFlight);
  if (convSendBtn) convSendBtn.disabled = conversationSending || status !== 'connected' || !(convInputEl?.value ?? '').trim();
  if (convMessagesEl) {
    convMessagesEl.textContent = '';
    const messages = Array.isArray(live.messages) ? live.messages : [];
    if (messages.length === 0) {
      const empty = document.createElement('div');
      empty.textContent = 'No GPT-Live messages yet. Enable Allow AI show actions, connect, then enable the microphone or type a request.';
      convMessagesEl.appendChild(empty);
    } else {
      for (const message of messages) {
        const row = document.createElement('div');
        row.className = 'pair-ttl';
        const text = message.role === 'user'
          ? `You: ${message.content}`
          : message.role === 'system'
            ? message.content
            : `GPT-Live: ${message.content}${message.transcript ? ` [spoken: ${message.transcript}]` : ''}`;
        row.textContent = text;
        convMessagesEl.appendChild(row);
      }
      convMessagesEl.scrollTop = convMessagesEl.scrollHeight;
    }
  }
  if (convToolsEl) {
    convToolsEl.textContent = '';
    const tools = Array.isArray(live.toolActivity) ? live.toolActivity : [];
    if (tools.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'pair-ttl';
      empty.textContent = 'No tool calls yet.';
      convToolsEl.appendChild(empty);
    } else {
      for (const entry of tools) {
        const row = document.createElement('div');
        row.className = 'pair-ttl';
        row.textContent =
          `${entry.tool} ${entry.ok ? 'ok' : 'refused/error'}${entry.code ? ` [${entry.code}]` : ''} · ` +
          `${entry.summary ?? ''} · ${entry.durationMs ?? '?'}ms` +
          `${entry.inspectionSource ? ` · source ${entry.inspectionSource} r${entry.inspectionRevision ?? '?'}` : ''}` +
          `${entry.pendingRevision !== undefined && entry.pendingRevision !== null ? ` · pending r${entry.pendingRevision}` : ''}`;
        row.dataset.error = String(!entry.ok);
        convToolsEl.appendChild(row);
      }
      convToolsEl.scrollTop = convToolsEl.scrollHeight;
    }
  }
  if (convUsageEl) {
    const usage = live.usage ?? {};
    const metrics = live.metrics ?? {};
    const cost = usage.estimatedCostUsd ?? {};
    convUsageEl.textContent =
      `Usage: in ${usage.inputTokens ?? 0} (cached ${usage.cachedInputTokens ?? 0}), out ${usage.outputTokens ?? 0}, ` +
      `responses ${usage.responses ?? 0}, live ${usage.liveSeconds ?? '?'}s (wall ${usage.liveWallSeconds ?? '?'}s) · ` +
      `estimated cost $${Number(cost.total ?? 0).toFixed(6)} · ` +
      `connect ${metrics.connectLatencyMs ?? '?'}ms, first ${metrics.firstResponseLatencyMs ?? '?'}ms, ` +
      `audio ${metrics.lastAudioResponseLatencyMs ?? '?'}ms, tool avg ${metrics.averageToolRoundTripMs ?? '?'}ms`;
  }
  directorLiveSpeech.setAllowed(liveSpeechAllowedState(current));
  renderConversationMic();
}

async function loadProductionConversation() {
  try {
    const response = await fetch('/api/live-canvas/conversation/state');
    if (!response.ok) {
      if (convStatusEl) convStatusEl.textContent = response.status === 401 ? 'Director authentication required.' : `Conversation unavailable (HTTP ${response.status}).`;
      return;
    }
    const data = await response.json();
    if (data.canvas) renderLiveCanvas(data.canvas);
    if (data.conversation) renderProductionConversation(data.conversation);
  } catch {
    if (convStatusEl) convStatusEl.textContent = 'Could not reach the conversational canvas service.';
  }
}

async function productionConversationCommand(path, body, successMessage = '') {
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    const data = await response.json().catch(() => ({}));
    if (data.canvas) renderLiveCanvas(data.canvas);
    if (data.conversation) renderProductionConversation(data.conversation);
    else if (data.state?.conversation) renderProductionConversation(data.state.conversation);
    else if (data.state?.live) renderProductionConversation(data.state);
    if (!response.ok || data.ok === false) {
      conversationSay(data.error ?? data.message ?? `Refused (HTTP ${response.status}).`, true);
      return null;
    }
    if (successMessage) conversationSay(successMessage);
    return data;
  } catch {
    conversationSay('Could not reach the conversational canvas service.', true);
    return null;
  }
}

async function sendProductionConversationMessage() {
  if (conversationSending || !convInputEl) return;
  const message = convInputEl.value.trim();
  if (!message) return;
  conversationSending = true;
  directorLiveSpeech.arm();
  conversationSay('Sending typed request...');
  if (convSendBtn) convSendBtn.disabled = true;
  try {
    const data = await productionConversationCommand(
      '/api/live-canvas/conversation/message',
      { message, speak: Boolean(convSpeakEl?.checked) },
      '',
    );
    if (data?.ok) {
      convInputEl.value = '';
      const audioNote = data.audio
        ? data.audio.delivered
          ? ` Speech routed to ${data.audio.owner}.`
          : data.audio.suppressedReason
            ? ` Speech suppressed (${data.audio.suppressedReason}).`
            : ''
        : '';
      conversationSay(`${data.reply ?? 'Response received.'}${audioNote}`);
      await loadLiveCanvas();
      await loadProductionMemory();
    }
  } finally {
    conversationSending = false;
    if (productionConversation) renderProductionConversation(productionConversation);
  }
}

initializePanel('live-conversation', () => {
  if (!productionMicController) {
    productionMicController = createMicrophoneCapture({
      onState: handleMicState,
      onLevels: handleMicLevels,
      onVad: handleMicVad,
      onPacketResponse: handleMicPacketResponse,
      onStopRequired: ({ code, error }) => {
        conversationSay(error || `Microphone stopped (${code}).`, true);
        void productionConversationCommand('/api/live-canvas/conversation/microphone/stop', { reason: code }, '');
      },
    });
    productionMicState = productionMicController.snapshot();
  }
  convConnectBtn?.addEventListener('click', () => void productionConversationCommand('/api/live-canvas/conversation/connect', {}, 'GPT-Live session connected.'));
  convDisconnectBtn?.addEventListener('click', () => void productionConversationCommand('/api/live-canvas/conversation/disconnect', {}, 'GPT-Live disconnected.'));
  convTerminateBtn?.addEventListener('click', () => void productionConversationCommand('/api/live-canvas/conversation/terminate', {}, 'GPT-Live session ended cleanly.'));
  convInterruptBtn?.addEventListener('click', () => void productionConversationCommand('/api/live-canvas/conversation/interrupt', { reason: 'director' }, 'Speech interrupted.'));
  convAudioOwnerEl?.addEventListener('change', () => {
    void productionConversationCommand('/api/live-canvas/conversation/audio-output', { owner: convAudioOwnerEl.value }, `Speech output owner: ${convAudioOwnerEl.value}.`);
  });
  convMicEnableBtn?.addEventListener('click', () => void enableProductionMicrophone());
  convMicDisableBtn?.addEventListener('click', () => void disableProductionMicrophone('operator'));
  convMicMuteBtn?.addEventListener('click', () => void toggleProductionMicrophoneMute());
  convMicRefreshBtn?.addEventListener('click', () => void refreshConversationMicDevices());
  convMicDeviceEl?.addEventListener('change', () => {
    if (productionMicController?.snapshot?.().active) return;
    renderConversationMic();
  });
  convMicModeEl?.addEventListener('change', () => {
    const mode = convMicModeEl.value === 'push-to-talk' ? 'push-to-talk' : 'hands-free';
    productionMicController?.setMode?.(mode);
    productionMicState = productionMicController?.snapshot?.() ?? productionMicState;
    renderConversationMic();
  });
  convMicGainEl?.addEventListener('input', () => {
    convMicGainEl.dataset.dragging = 'true';
    const percent = Number(convMicGainEl.value);
    if (convMicGainOut) convMicGainOut.textContent = `${Number.isFinite(percent) ? percent : 100}%`;
    productionMicController?.setGain?.(Number.isFinite(percent) ? percent / 100 : 1);
    productionMicState = productionMicController?.snapshot?.() ?? productionMicState;
  });
  convMicGainEl?.addEventListener('change', () => {
    delete convMicGainEl.dataset.dragging;
    renderConversationMic();
  });
  const pttStart = (event) => {
    if (event?.pointerType !== undefined) event.preventDefault?.();
    if (productionMicController?.snapshot?.().mode !== 'push-to-talk') return;
    directorLiveSpeech.arm();
    productionMicController.setPushToTalk(true);
    productionMicState = productionMicController.snapshot();
    renderConversationMic();
  };
  const pttEnd = () => {
    if (productionMicController?.snapshot?.().mode !== 'push-to-talk') return;
    productionMicController.setPushToTalk(false);
    productionMicState = productionMicController.snapshot();
    renderConversationMic();
  };
  convMicPttBtn?.addEventListener('pointerdown', pttStart);
  convMicPttBtn?.addEventListener('pointerup', pttEnd);
  convMicPttBtn?.addEventListener('pointerleave', pttEnd);
  convMicPttBtn?.addEventListener('pointercancel', pttEnd);
  convMicPttBtn?.addEventListener('blur', pttEnd);
  convMicPttBtn?.addEventListener('keydown', (event) => {
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      pttStart(event);
    }
  });
  convMicPttBtn?.addEventListener('keyup', (event) => {
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      pttEnd();
    }
  });
  convSendBtn?.addEventListener('click', () => void sendProductionConversationMessage());
  convInputEl?.addEventListener('input', () => {
    if (productionConversation) renderProductionConversation(productionConversation);
  });
  convInputEl?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void sendProductionConversationMessage();
    }
  });
  convRefreshBtn?.addEventListener('click', () => void loadProductionConversation());
  void loadProductionConversation();
  void refreshConversationMicDevices();
  setInterval(() => {
    void loadProductionConversation();
    renderConversationMic();
  }, 2500);
  window.addEventListener('pagehide', () => {
    if (productionMicController?.snapshot?.().active) {
      productionMicController.stop('pagehide');
      try {
        navigator.sendBeacon?.(
          '/api/live-canvas/conversation/microphone/stop',
          new Blob([JSON.stringify({ reason: 'pagehide' })], { type: 'application/json' }),
        );
      } catch {
        // Best-effort stop; the server also stops on disconnect/shutdown.
      }
    }
  });
});

// --- production visual memory ----------------------------------------------

const memStatusEl = document.getElementById('live-memory-status');
const memTitleEl = document.getElementById('live-memory-title');
const memTagsEl = document.getElementById('live-memory-tags');
const memSaveBtn = document.getElementById('live-memory-save');
const memSaveNewBtn = document.getElementById('live-memory-save-new');
const memSearchEl = document.getElementById('live-memory-search');
const memRefreshBtn = document.getElementById('live-memory-refresh');
const memListEl = document.getElementById('live-memory-list');
const memMessageEl = document.getElementById('live-memory-message');
let productionMemory = null;

function memorySay(text, error = false) {
  if (!memMessageEl) return;
  memMessageEl.textContent = text;
  memMessageEl.dataset.error = String(error);
}

function renderProductionMemory() {
  if (memStatusEl) {
    const memory = productionMemory;
    const enabled = memory?.enabled === true;
    memStatusEl.textContent = memory
      ? `${enabled ? 'Enabled' : 'Disabled'} · production ${memory.scope?.productionId ?? '?'}#${memory.scope?.productionRevision ?? '?'} · ` +
        `approved r${memory.approvedRevision ?? '?'} · pending ${memory.pendingRevision === null || memory.pendingRevision === undefined ? 'none' : `r${memory.pendingRevision}`} · ` +
        `${memory.status?.message ?? ''}`
      : 'Visual memory status loading...';
  }
  const enabled = productionMemory?.enabled === true;
  if (memSaveBtn) memSaveBtn.disabled = !enabled;
  if (memSaveNewBtn) memSaveNewBtn.disabled = !enabled;
  if (!memListEl) return;
  memListEl.textContent = '';
  const drawings = Array.isArray(productionMemory?.drawings) ? productionMemory.drawings : [];
  if (!enabled) {
    const empty = document.createElement('div');
    empty.className = 'pair-ttl';
    empty.textContent = productionMemory?.status?.message ?? 'Visual memory is disabled. Set VISUAL_MEMORY_ENABLED=1 to store approved drawings locally.';
    memListEl.appendChild(empty);
    return;
  }
  if (drawings.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'pair-ttl';
    empty.textContent = memSearchEl?.value?.trim() ? 'No saved drawings match that search.' : 'No saved drawings yet.';
    memListEl.appendChild(empty);
    return;
  }
  for (const drawing of drawings) {
    const card = document.createElement('div');
    card.style.cssText = 'border:1px solid var(--line);border-radius:.4rem;padding:.5rem;margin-bottom:.4rem;background:#0b0d12';
    const title = document.createElement('div');
    title.textContent = `${drawing.title} · v${drawing.latest?.version ?? '?'} · approved r${drawing.latest?.approvedRevision ?? '?'}`;
    card.appendChild(title);
    const meta = document.createElement('div');
    meta.className = 'pair-ttl';
    meta.textContent = `${drawing.latest?.semanticDescription ?? ''}${Array.isArray(drawing.tags) && drawing.tags.length ? ` · tags: ${drawing.tags.join(', ')}` : ''}`;
    card.appendChild(meta);
    if (drawing.latest?.document) {
      const thumb = document.createElement('div');
      thumb.className = 'memory-thumb';
      try {
        thumb.innerHTML = renderVisual(drawing.latest.document, { reducedMotion: true });
        const thumbSvg = typeof thumb.querySelector === 'function' ? thumb.querySelector('svg') : null;
        if (thumbSvg) thumbSvg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
      } catch {
        thumb.textContent = 'Thumbnail unavailable.';
      }
      card.appendChild(thumb);
    }
    const row = document.createElement('div');
    row.className = 'row';
    const restore = document.createElement('button');
    restore.type = 'button';
    restore.textContent = 'Restore into pending preview';
    restore.addEventListener('click', () => void restoreProductionMemory({ drawingId: drawing.drawingId, recordId: drawing.latest?.recordId }));
    row.appendChild(restore);
    for (const version of (Array.isArray(drawing.versions) ? drawing.versions : []).slice(0, 6)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = `Restore v${version.version}`;
      button.addEventListener('click', () => void restoreProductionMemory({ drawingId: drawing.drawingId, recordId: version.recordId }));
      row.appendChild(button);
    }
    card.appendChild(row);
    memListEl.appendChild(card);
  }
}

async function loadProductionMemory(search = memSearchEl?.value ?? '') {
  try {
    const query = typeof search === 'string' && search.trim() ? `?q=${encodeURIComponent(search.trim())}` : '';
    const response = await fetch(`/api/live-canvas/memory${query}`);
    if (!response.ok) {
      if (memStatusEl) memStatusEl.textContent = response.status === 401 ? 'Director authentication required.' : `Visual memory unavailable (HTTP ${response.status}).`;
      return;
    }
    const data = await response.json();
    productionMemory = data.memory;
    renderProductionMemory();
  } catch {
    if (memStatusEl) memStatusEl.textContent = 'Could not reach visual memory.';
  }
}

async function saveProductionMemory(newDrawing = false) {
  try {
    const response = await fetch('/api/live-canvas/memory/save', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...(memTitleEl?.value?.trim() ? { title: memTitleEl.value.trim() } : {}),
        ...(memTagsEl?.value?.trim() ? { tags: memTagsEl.value.trim() } : {}),
        ...(newDrawing ? { newDrawing: true } : {}),
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (data.canvas) renderLiveCanvas(data.canvas);
    if (response.ok && data.ok !== false) {
      memorySay(data.message ?? 'Saved approved drawing.');
      if (memTitleEl) memTitleEl.value = '';
      if (memTagsEl) memTagsEl.value = '';
      await loadProductionMemory();
    } else {
      memorySay(data.error ?? data.message ?? 'Visual memory save refused.', true);
    }
  } catch {
    memorySay('Could not reach visual memory.', true);
  }
}

async function restoreProductionMemory(payload) {
  try {
    const response = await fetch('/api/live-canvas/memory/restore', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload ?? {}),
    });
    const data = await response.json().catch(() => ({}));
    if (data.canvas) renderLiveCanvas(data.canvas);
    if (response.ok && data.ok !== false) {
      memorySay(data.message ?? 'Restored into pending preview.');
      await loadLiveCanvas();
      await loadProductionMemory();
    } else {
      memorySay(data.error ?? data.message ?? 'Restore refused.', true);
    }
  } catch {
    memorySay('Could not reach visual memory.', true);
  }
}

initializePanel('live-memory', () => {
  memSaveBtn?.addEventListener('click', () => void saveProductionMemory(false));
  memSaveNewBtn?.addEventListener('click', () => void saveProductionMemory(true));
  memRefreshBtn?.addEventListener('click', () => void loadProductionMemory());
  memSearchEl?.addEventListener('input', () => void loadProductionMemory(memSearchEl.value));
  void loadProductionMemory();
});

// --- workspaces, persistent shell and first-run checklist -----------------
//
// Navigation only toggles hidden sections in this already-loaded document.
// It never reloads the page, restarts a stream/session, clears a draft or
// sends a show/provider/audio command. The persistent strip lives outside the
// workspace sections so STOP, mute, blackout, navigation and the live link
// cannot be hidden by a workspace or a failed panel.

const WORKSPACES = ['show', 'conversation', 'productions', 'rehearsal', 'setup', 'voice-lab', 'soundstage', 'diagnostics'];
let activeWorkspace = 'show';
let firstRunDismissed = false;
try {
  if (typeof localStorage !== 'undefined') {
    firstRunDismissed = localStorage.getItem('stagemind.director.firstRunHidden') === '1';
  }
} catch {
  firstRunDismissed = false;
}

function workspaceSections() {
  if (typeof document.querySelectorAll !== 'function') return [];
  return Array.from(document.querySelectorAll('section[data-workspace]'));
}

function workspaceLinks() {
  if (typeof document.querySelectorAll !== 'function') return [];
  return Array.from(document.querySelectorAll('[data-workspace-link]'));
}

function focusTargetElement(targetId) {
  if (!targetId) return;
  const target = document.getElementById(targetId);
  if (!target) return;
  try {
    if (typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'start' });
  } catch {
    // Scrolling is best effort; focus below still identifies the panel.
  }
  if (typeof target.focus === 'function') {
    try {
      if (typeof target.hasAttribute === 'function' && !target.hasAttribute('tabindex')) {
        target.setAttribute('tabindex', '-1');
      }
      target.focus({ preventScroll: true });
    } catch {
      try {
        target.focus();
      } catch {
        // Focus is best effort for non-focusable panel hosts.
      }
    }
  }
}

function setWorkspace(name, options = {}) {
  const next = WORKSPACES.includes(name) ? name : 'show';
  activeWorkspace = next;
  for (const section of workspaceSections()) {
    const match = section.dataset?.workspace === next;
    section.hidden = !match;
    if (typeof section.setAttribute === 'function') section.setAttribute('aria-hidden', String(!match));
  }
  for (const button of workspaceLinks()) {
    const match = button.dataset?.workspaceLink === next;
    if (match) {
      if (typeof button.setAttribute === 'function') button.setAttribute('aria-current', 'page');
    } else if (typeof button.removeAttribute === 'function') {
      button.removeAttribute('aria-current');
    }
  }
  if (body) body.dataset.activeWorkspace = next;
  if (options.focusHeading) {
    const section = workspaceSections().find((entry) => entry.dataset?.workspace === next);
    const heading = section?.querySelector?.('.workspace-title');
    if (heading && typeof heading.focus === 'function') {
      try {
        heading.focus();
      } catch {
        // Heading focus is a convenience, not a requirement.
      }
    }
  }
  if (options.hash !== false) {
    const wanted = `#${next}`;
    try {
      if (location && location.hash !== wanted) {
        if (typeof history !== 'undefined' && typeof history.pushState === 'function') {
          history.pushState(null, '', wanted);
        } else {
          location.hash = wanted;
        }
      }
    } catch {
      // A restricted environment may not allow hash updates.
    }
  }
  if (next === 'conversation') {
    applyConversationSplit();
    sizeLiveCanvas();
  }
}

function resolveWorkspaceHash() {
  const raw = (() => {
    try {
      return decodeURIComponent(String(location?.hash ?? '').replace(/^#/, ''));
    } catch {
      return String(location?.hash ?? '').replace(/^#/, '');
    }
  })();
  if (!raw) return null;
  if (WORKSPACES.includes(raw)) return { workspace: raw, target: null };
  const target = document.getElementById(raw);
  if (target && typeof target.closest === 'function') {
    const section = target.closest('[data-workspace]');
    const workspace = section?.dataset?.workspace;
    if (workspace && WORKSPACES.includes(workspace)) return { workspace, target: raw };
  }
  return null;
}

function syncProviderSummary() {
  if (!providerSummaryEl) return;
  let state = 'unknown';
  let text = 'Provider unchecked';
  const liveStatus = productionConversation?.live?.status;
  if (liveStatus === 'connected') {
    state = 'live';
    text = 'Live connected';
  } else if (liveStatus === 'connecting') {
    state = 'live';
    text = 'Live connecting';
  } else if (!providerState) {
    state = 'unknown';
    text = 'Provider unchecked';
  } else if (!providerState.configured) {
    state = 'missing';
    text = 'Provider not configured';
  } else {
    const probe = providerState.lastProbe;
    if (probe && (probe.metadataAuthenticated === true || probe.credentialAccepted === true)) {
      state = 'verified';
      text = 'Metadata verified';
    } else if (probe) {
      state = 'failed';
      text = 'Metadata check failed';
    } else {
      state = 'unknown';
      text = 'Provider unchecked';
    }
  }
  providerSummaryEl.dataset.state = state;
  providerSummaryEl.textContent = text;
  providerSummaryEl.title = `${text}. Open provider settings.`;
}

function setFirstRunItem(name, done) {
  if (typeof document.querySelector !== 'function') return;
  const item = document.querySelector(`[data-first-run-item="${name}"]`);
  if (!item) return;
  item.dataset.done = String(Boolean(done));
  const badge = item.querySelector?.('.check-state');
  if (badge) badge.textContent = done ? 'Done' : 'To do';
}

function updateFirstRunChecklist() {
  const providerDone = Boolean(providerState?.configured);
  const productionDone = Boolean(activeProduction) || productionsLoaded;
  const audioPhase = lastAudioState?.phase;
  const audioDone = audioPhase === 'armed' || audioPhase === 'playing' || audioPhase === 'idle';
  const conversationDone = productionConversation?.live?.status === 'connected';
  setFirstRunItem('provider', providerDone);
  setFirstRunItem('production', productionDone);
  setFirstRunItem('audio', audioDone);
  setFirstRunItem('conversation', conversationDone);
  const allDone = providerDone && productionDone && audioDone && conversationDone;
  if (firstRunEl) firstRunEl.hidden = firstRunDismissed || allDone;
}

// --- draggable conversation/canvas divider --------------------------------

const convLayoutEl = document.getElementById('conversation-layout');
const convDividerEl = document.getElementById('conversation-divider');
let conversationSplitPercent = 48;
let dividerDragging = false;

function applyConversationSplit() {
  if (!convLayoutEl || !convDividerEl) return;
  if (convLayoutEl.classList?.contains?.('canvas-expanded')) {
    convDividerEl.setAttribute('aria-valuenow', String(Math.round(conversationSplitPercent)));
    return;
  }
  const width = typeof convLayoutEl.getBoundingClientRect === 'function' ? convLayoutEl.getBoundingClientRect().width : 0;
  let clamped = conversationSplitPercent;
  if (width > 0) {
    const dividerWidth = 11;
    const minLeft = Math.min(300, Math.max(240, width * 0.26));
    const minRight = Math.min(360, Math.max(260, width * 0.3));
    const minPercent = (minLeft / width) * 100;
    const maxPercent = Math.max(minPercent, ((width - minRight - dividerWidth) / width) * 100);
    clamped = Math.min(maxPercent, Math.max(minPercent, conversationSplitPercent));
    conversationSplitPercent = clamped;
  }
  if (typeof convLayoutEl.style?.setProperty === 'function') {
    convLayoutEl.style.setProperty('--conv-left', `${clamped.toFixed(2)}%`);
  }
  convDividerEl.setAttribute('aria-valuenow', String(Math.round(clamped)));
}

function moveConversationDivider(clientX) {
  if (!convLayoutEl || typeof convLayoutEl.getBoundingClientRect !== 'function') return;
  const rect = convLayoutEl.getBoundingClientRect();
  if (!(rect.width > 0)) return;
  conversationSplitPercent = ((clientX - rect.left) / rect.width) * 100;
  applyConversationSplit();
}

function setupConversationResize() {
  applyConversationSplit();
  convDividerEl?.addEventListener('pointerdown', (event) => {
    if (event.button !== undefined && event.button !== 0) return;
    dividerDragging = true;
    convDividerEl.dataset.dragging = 'true';
    try {
      convDividerEl.setPointerCapture?.(event.pointerId);
    } catch {
      // Pointer capture is optional; window listeners still follow the drag.
    }
    event.preventDefault?.();
  });
  window.addEventListener('pointermove', (event) => {
    if (!dividerDragging) return;
    event.preventDefault?.();
    moveConversationDivider(event.clientX);
  });
  const endDividerDrag = (event) => {
    if (!dividerDragging) return;
    dividerDragging = false;
    delete convDividerEl.dataset.dragging;
    try {
      convDividerEl.releasePointerCapture?.(event.pointerId);
    } catch {
      // Capture may already be released.
    }
  };
  window.addEventListener('pointerup', endDividerDrag);
  window.addEventListener('pointercancel', endDividerDrag);
  convDividerEl?.addEventListener('dblclick', () => {
    conversationSplitPercent = 48;
    applyConversationSplit();
  });
  convDividerEl?.addEventListener('keydown', (event) => {
    let next = null;
    if (event.key === 'ArrowLeft') next = conversationSplitPercent - 3;
    else if (event.key === 'ArrowRight') next = conversationSplitPercent + 3;
    else if (event.key === 'Home') next = 28;
    else if (event.key === 'End') next = 68;
    else return;
    event.preventDefault();
    conversationSplitPercent = next;
    applyConversationSplit();
    sizeLiveCanvas();
  });
  window.addEventListener('resize', () => {
    applyConversationSplit();
    sizeLiveCanvas();
  });
}

initializePanel('conversation-resize', setupConversationResize);

function voiceLabProductionDiagnostics() {
  const live = productionConversation?.live ?? null;
  const tools = Array.isArray(live?.toolActivity) ? live.toolActivity : [];
  const delegation = live?.delegations ?? null;
  const playerStats = (() => {
    try {
      return directorLiveSpeech.stats();
    } catch {
      return null;
    }
  })();
  const localMic = (() => {
    try {
      return productionMicController?.diagnostics?.() ?? productionMicController?.snapshot?.() ?? productionMicState;
    } catch {
      return productionMicState;
    }
  })();
  const serverMic = productionConversation?.microphone ?? live?.audioInput ?? null;
  const localVoice = productionConversation?.voice ?? live?.voiceSession ?? null;
  const mergedMic = serverMic
    ? {
        ...serverMic,
        local: localMic,
        error: localMic?.lastError ?? localMic?.error ?? null,
        permission: localMic?.permission ?? serverMic.permission ?? null,
        deviceLabel: localMic?.deviceLabel ?? serverMic.deviceLabel ?? null,
        echoCancellation: localMic?.echoCancellation ?? serverMic.constraints?.echoCancellation ?? null,
      }
    : localMic;
  return {
    transport: 'server-relayed-pcm-sse',
    microphoneTransport: serverMic?.transport ?? null,
    playbackOwner: directorLiveSpeech.owner,
    outputOwner: productionConversation?.audioOutput ?? null,
    conversationStatus: live?.status ?? null,
    sessionOwner: productionConversation?.session?.scope?.productionId ?? null,
    microphone: mergedMic,
    voice: localVoice,
    voiceSession: localVoice,
    session: productionConversation?.session
      ? { ...productionConversation.session, status: live?.status ?? null, sessionGeneration: live?.generation ?? null }
      : null,
    remoteMediaTrack: { available: false, state: 'not-present', transport: 'server-relayed-pcm-sse' },
    playerStats,
    delegation: {
      requests: Number.isFinite(delegation?.requests) ? delegation.requests : null,
      results: Number.isFinite(delegation?.results)
        ? delegation.results
        : tools.length > 0 ? tools.filter((entry) => entry.ok).length : null,
      failures: Number.isFinite(delegation?.failures)
        ? delegation.failures
        : tools.length > 0 ? tools.filter((entry) => !entry.ok).length : null,
      lastTarget: delegation?.lastTarget ?? null,
      lastDelegationId: delegation?.lastDelegationId ?? null,
      lastAt: delegation?.lastAt ?? null,
      recent: tools.slice(-5).map((entry) => ({
        tool: entry.tool,
        ok: entry.ok,
        status: entry.status,
        code: entry.code ?? null,
        timestamp: entry.timestamp,
      })),
    },
  };
}

initializePanel('voice-lab', () => {
  const root = document.getElementById('voice-lab-root');
  if (!root) return null;
  void loadProductionConversation();
  const controller = mountVoiceLab({
    root,
    liveSpeechPlayer: directorLiveSpeech,
    getProductionDiagnostics: voiceLabProductionDiagnostics,
    diagnostics: directorLiveSpeech.diagnostics,
    appVersion: document.querySelector?.('#app-version')?.textContent ?? null,
  });
  window.__voiceLab = controller;
  return controller;
});

initializePanel('soundstage', () => {
  const root = document.getElementById('soundstage-root');
  if (!root || typeof mountSoundstage !== 'function') return null;
  const controller = mountSoundstage({
    root,
    document,
    diagnostics: directorLiveSpeech?.diagnostics ?? null,
    appVersion: document.querySelector?.('#app-version')?.textContent ?? null,
  });
  window.__soundstage = controller;
  return controller;
});

initializePanel('workspaces', () => {
  for (const button of workspaceLinks()) {
    button.addEventListener('click', () => {
      const name = button.dataset?.workspaceLink ?? 'show';
      setWorkspace(name, { hash: true });
    });
  }
  workspaceNavEl?.addEventListener('keydown', (event) => {
    const buttons = workspaceLinks();
    if (buttons.length === 0) return;
    const currentIndex = buttons.indexOf(document.activeElement);
    if (currentIndex < 0) return;
    let nextIndex = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = (currentIndex + 1) % buttons.length;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIndex = (currentIndex - 1 + buttons.length) % buttons.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = buttons.length - 1;
    else return;
    event.preventDefault();
    const target = buttons[nextIndex];
    if (!target) return;
    if (typeof target.focus === 'function') target.focus();
    setWorkspace(target.dataset?.workspaceLink ?? 'show', { hash: true });
  });
  if (typeof document.querySelectorAll === 'function') {
    for (const shortcut of document.querySelectorAll('[data-go-workspace]')) {
      shortcut.addEventListener('click', (event) => {
        event?.preventDefault?.();
        const workspace = shortcut.dataset?.goWorkspace;
        if (!WORKSPACES.includes(workspace)) return;
        setWorkspace(workspace, { hash: true, focusHeading: workspace === 'show' });
        if (shortcut.dataset?.goTarget) focusTargetElement(shortcut.dataset.goTarget);
      });
    }
  }
  firstRunHideBtn?.addEventListener('click', () => {
    firstRunDismissed = true;
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem('stagemind.director.firstRunHidden', '1');
    } catch {
      // Dismissal still applies to this page view.
    }
    updateFirstRunChecklist();
  });
  window.addEventListener('hashchange', () => {
    const resolved = resolveWorkspaceHash();
    if (!resolved) return;
    setWorkspace(resolved.workspace, { hash: false });
    if (resolved.target) focusTargetElement(resolved.target);
  });
  window.addEventListener('popstate', () => {
    const resolved = resolveWorkspaceHash();
    if (!resolved) return;
    setWorkspace(resolved.workspace, { hash: false });
    if (resolved.target) focusTargetElement(resolved.target);
  });
  const initial = resolveWorkspaceHash();
  if (initial) {
    setWorkspace(initial.workspace, { hash: false });
    if (initial.target) focusTargetElement(initial.target);
  } else {
    setWorkspace('show', { hash: true });
  }
  syncProviderSummary();
  updateFirstRunChecklist();
});

// --- Web Stage unified presenter controls (Slice 7 / #51) -----------------
//
// Automatically hidden when WEB_STAGE_ENABLED is off or no Web Stage cartridge
// is active. Uses safe DOM APIs only (zero innerHTML), enforces exact-revision
// approval, and respects STOP / blackout / Private safety states.

const wsPanelEl = document.getElementById('web-stage-panel');
const wsMetaEl = document.getElementById('ws-dir-meta');
const wsPagesEl = document.getElementById('ws-dir-pages');
const wsFocusWrapEl = document.getElementById('ws-dir-focus-wrap');
const wsFocusEl = document.getElementById('ws-dir-focus');
const wsDirectEl = document.getElementById('ws-dir-direct');
const wsPendingEl = document.getElementById('ws-dir-pending');
const wsBadgeEl = document.getElementById('ws-dir-state-badge');
const wsApproveBtn = document.getElementById('ws-dir-approve');
const wsRejectBtn = document.getElementById('ws-dir-reject');
const wsUndoBtn = document.getElementById('ws-dir-undo');
const wsRefreshBtn = document.getElementById('ws-dir-refresh');
const wsMsgEl = document.getElementById('ws-dir-message');
const wsSceneSearchEl = document.getElementById('ws-dir-scene-search');
const wsScenesRefreshBtn = document.getElementById('ws-dir-scenes-refresh');
const wsSceneListEl = document.getElementById('ws-dir-scene-list');
const wsSceneDetailEl = document.getElementById('ws-dir-scene-detail');
const wsSceneSelectedEl = document.getElementById('ws-dir-scene-selected');
const wsScenePresetEl = document.getElementById('ws-dir-scene-preset');
const wsSceneParamsEl = document.getElementById('ws-dir-scene-params');
const wsScenePreviewBtn = document.getElementById('ws-dir-scene-preview');
const wsSceneStatusEl = document.getElementById('ws-dir-scene-status');
const wsScenePreviewHostEl = document.getElementById('ws-dir-scene-live-preview');
const wsSceneSpeedEl = document.getElementById('ws-dir-scene-speed');
const wsSceneSpeedOutEl = document.getElementById('ws-dir-scene-speed-out');
const wsSceneTransitionEl = document.getElementById('ws-dir-scene-transition');
const wsSceneDurationEl = document.getElementById('ws-dir-scene-duration');
const wsSceneDurationOutEl = document.getElementById('ws-dir-scene-duration-out');
const wsScenePauseBtn = document.getElementById('ws-dir-scene-pause');
const wsSceneResumeBtn = document.getElementById('ws-dir-scene-resume');
const wsSceneStepBtn = document.getElementById('ws-dir-scene-step');
const wsSceneReplayBtn = document.getElementById('ws-dir-scene-replay');
const wsSceneResetBtn = document.getElementById('ws-dir-scene-reset');
const wsScenePresentationEl = document.getElementById('ws-dir-scene-presentation');
const wsSceneOverlayTitleEl = document.getElementById('ws-dir-scene-overlay-title');
const wsSceneOverlaySubtitleEl = document.getElementById('ws-dir-scene-overlay-subtitle');
const wsSceneOverlayCaptionEl = document.getElementById('ws-dir-scene-overlay-caption');
const wsSceneOverlayAppearanceEl = document.getElementById('ws-dir-scene-overlay-appearance');
const wsSceneOverlayDurationEl = document.getElementById('ws-dir-scene-overlay-duration');
const wsSceneOverlayFadeEl = document.getElementById('ws-dir-scene-overlay-fade');
const wsScenePresentationStageBtn = document.getElementById('ws-dir-scene-presentation-stage');
const wsScenePresentationReturnBtn = document.getElementById('ws-dir-scene-presentation-return');
const wsLabPanelEl = document.getElementById('ws-dir-lab-panel');
const wsLabWorldEl = document.getElementById('ws-dir-lab-world');
const wsLabTransitionEl = document.getElementById('ws-dir-lab-transition');
const wsLabDurationEl = document.getElementById('ws-dir-lab-duration');
const wsLabDurationOutEl = document.getElementById('ws-dir-lab-duration-out');
const wsLabDensityEl = document.getElementById('ws-dir-lab-density');
const wsLabDensityOutEl = document.getElementById('ws-dir-lab-density-out');
const wsLabSpeedEl = document.getElementById('ws-dir-lab-speed');
const wsLabSpeedOutEl = document.getElementById('ws-dir-lab-speed-out');
const wsLabAtmoEl = document.getElementById('ws-dir-lab-atmo');
const wsLabAtmoOutEl = document.getElementById('ws-dir-lab-atmo-out');
const wsLabFrequencyEl = document.getElementById('ws-dir-lab-frequency');
const wsLabFrequencyOutEl = document.getElementById('ws-dir-lab-frequency-out');
const wsLabSpectrumEl = document.getElementById('ws-dir-lab-spectrum');
const wsLabPresetEl = document.getElementById('ws-dir-lab-preset');
const wsLabQualityEl = document.getElementById('ws-dir-lab-quality');
const wsLabLuminosityEl = document.getElementById('ws-dir-lab-luminosity');
const wsLabLuminosityOutEl = document.getElementById('ws-dir-lab-luminosity-out');
const wsLabTrailEl = document.getElementById('ws-dir-lab-trail');
const wsLabTrailOutEl = document.getElementById('ws-dir-lab-trail-out');
const wsLabResetBtn = document.getElementById('ws-dir-lab-reset');
const wsLabReplayBtn = document.getElementById('ws-dir-lab-replay');
const wsLabLookNameEl = document.getElementById('ws-dir-lab-look-name');
const wsLabSaveBtn = document.getElementById('ws-dir-lab-save');
const wsLabLoadBtn = document.getElementById('ws-dir-lab-load');
const wsLabDeleteBtn = document.getElementById('ws-dir-lab-delete');
const wsLabLooksEl = document.getElementById('ws-dir-lab-looks');
const wsLabStatusEl = document.getElementById('ws-dir-lab-status');
const wsLabDiagnosticsEl = document.getElementById('ws-dir-lab-diagnostics');
let wsLastState = null;
let wsStageStopped = false;
let wsLivingCatalog = null;
let wsCatalogLoading = false;
let wsSelectedSceneId = null;
let wsSelectedPresetId = '';
let wsSceneParamValues = {};
let wsScenePlayback = { playing: true, speed: 1, seed: 1 };
let wsSceneTransition = { style: 'fade', durationMs: 280 };
let wsScenePendingAction = null;
let wsScenePreviewInstance = null;
let wsScenePreviewSceneId = '';
let wsSceneOverlayDirty = false;
let wsScenePresentationInitialized = false;
const WS_LAB_LOOKS_STORAGE_KEY = 'stagemind.effects-lab-looks.v1';
const wsLabLooks = Object.create(null);

function wsSay(text, error = false) {
  if (!wsMsgEl) return;
  wsMsgEl.textContent = text;
  wsMsgEl.style.color = error ? '#ff9d9d' : '';
}

function wsSceneStatus(text, error = false) {
  if (!wsSceneStatusEl) return;
  wsSceneStatusEl.textContent = text;
  wsSceneStatusEl.dataset.error = String(error);
}

function wsSceneDefaults(scene, presetId = '') {
  const values = {};
  for (const param of scene.parameters ?? []) values[param.key] = param.default;
  const preset = (scene.presets ?? []).find((entry) => entry.id === presetId);
  if (preset) {
    for (const [key, value] of Object.entries(preset.params ?? {})) values[key] = value;
  }
  return values;
}


function wsLabScene() {
  return (wsLivingCatalog?.scenes ?? []).find((entry) => entry.id === wsSelectedSceneId) ?? null;
}
function wsLabSelected() {
  const scene = wsLabScene();
  return Boolean(scene && isLivingLabSceneId(scene.id));
}
function wsLabAllowedKeys(scene) {
  return new Set((scene?.parameters ?? []).map((param) => param.key));
}
function wsLabSay(text, error = false) {
  if (!wsLabStatusEl) return;
  wsLabStatusEl.textContent = text;
  wsLabStatusEl.dataset.error = String(error);
}
function wsLabPersistLooks() {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(WS_LAB_LOOKS_STORAGE_KEY, JSON.stringify(wsLabLooks));
    return true;
  } catch {
    return false;
  }
}
function wsLabLoadStoredLooks() {
  try {
    if (typeof localStorage === 'undefined') return;
    const raw = localStorage.getItem(WS_LAB_LOOKS_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    let count = 0;
    for (const [name, look] of Object.entries(parsed)) {
      if (count >= 20) break;
      if (!name || name.length > 40 || ['__proto__', 'constructor', 'prototype'].includes(name)) continue;
      if (!look || typeof look !== 'object' || Array.isArray(look)) continue;
      wsLabLooks[name] = { ...look, name };
      count += 1;
    }
  } catch {
    // Ignore unavailable or corrupt local storage.
  }
}
function wsLabMergeDocumentLooks() {
  const doc = wsLastState?.pendingDocument ?? wsLastState?.document;
  const looks = Array.isArray(doc?.looks) ? doc.looks : [];
  let changed = false;
  for (const look of looks) {
    if (!look || typeof look !== 'object' || typeof look.name !== 'string') continue;
    const name = look.name.trim();
    if (!name || name.length > 40 || ['__proto__', 'constructor', 'prototype'].includes(name)) continue;
    if (!wsLabLooks[name]) {
      wsLabLooks[name] = { ...look, name };
      changed = true;
    }
    if (Object.keys(wsLabLooks).length >= 20) break;
  }
  if (changed) wsLabPersistLooks();
  wsLabRefreshLooks(wsLabLooksEl?.value ?? '');
}
function wsLabRefreshLooks(selected = '') {
  if (!wsLabLooksEl) return;
  wsLabLooksEl.textContent = '';
  const names = Object.keys(wsLabLooks);
  const first = document.createElement('option');
  first.value = '';
  first.textContent = names.length ? 'Choose saved look' : 'No saved looks';
  wsLabLooksEl.appendChild(first);
  for (const name of names) {
    const option = document.createElement('option');
    option.value = name;
    option.textContent = name;
    wsLabLooksEl.appendChild(option);
  }
  wsLabLooksEl.value = names.includes(selected) ? selected : '';
}
function wsLabCurrentLook(scene) {
  const allowed = wsLabAllowedKeys(scene);
  const params = {};
  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(wsSceneParamValues, key)) params[key] = wsSceneParamValues[key];
  }
  return {
    name: '',
    sceneId: scene?.id ?? '',
    params,
    transition: { style: wsSceneTransition.style, durationMs: wsSceneTransition.durationMs },
  };
}
function wsLabApplyLook(look) {
  const scene = wsLabScene();
  if (!scene || !look || typeof look !== 'object') return;
  const allowed = wsLabAllowedKeys(scene);
  for (const [key, value] of Object.entries(look.params ?? {})) {
    if (allowed.has(key)) wsSceneParamValues[key] = value;
  }
  if (look.transition && typeof look.transition.style === 'string') {
    const supported = scene.transitions?.supported ?? [];
    if (!supported.length || supported.includes(look.transition.style)) wsSceneTransition.style = look.transition.style;
    const duration = Number(look.transition.durationMs);
    if (Number.isFinite(duration)) wsSceneTransition.durationMs = Math.max(0, Math.min(8000, Math.round(duration)));
  }
  wsScenePendingAction = null;
}
function wsLabSyncOutputs() {
  if (wsLabDurationOutEl && wsLabDurationEl) wsLabDurationOutEl.textContent = `${(Number(wsLabDurationEl.value) / 1000).toFixed(2)} s`;
  if (wsLabDensityOutEl && wsLabDensityEl) wsLabDensityOutEl.textContent = `${Math.round(Number(wsLabDensityEl.value))}%`;
  if (wsLabSpeedOutEl && wsLabSpeedEl) wsLabSpeedOutEl.textContent = `${Number(wsLabSpeedEl.value).toFixed(2)}×`;
  if (wsLabAtmoOutEl && wsLabAtmoEl) wsLabAtmoOutEl.textContent = `${Math.round(Number(wsLabAtmoEl.value))}%`;
  if (wsLabFrequencyOutEl && wsLabFrequencyEl) wsLabFrequencyOutEl.textContent = `${Math.round(Number(wsLabFrequencyEl.value))} Hz`;
  if (wsLabLuminosityOutEl && wsLabLuminosityEl) wsLabLuminosityOutEl.textContent = String(Math.round(Number(wsLabLuminosityEl.value)));
  if (wsLabTrailOutEl && wsLabTrailEl) wsLabTrailOutEl.textContent = String(Math.round(Number(wsLabTrailEl.value)));
}
function syncLabPanel(scene = wsLabScene()) {
  if (!wsLabPanelEl) return;
  const lab = Boolean(scene && isLivingLabSceneId(scene.id));
  wsLabPanelEl.hidden = !lab;
  if (wsSceneParamsEl) wsSceneParamsEl.hidden = lab;
  if (!lab || !scene) return;
  const allowed = wsLabAllowedKeys(scene);
  if (wsLabWorldEl) {
    if (allowed.has('world')) {
      wsLabWorldEl.disabled = false;
      wsLabWorldEl.value = String(wsSceneParamValues.world ?? 'stars');
    } else {
      wsLabWorldEl.disabled = true;
      wsLabWorldEl.value = String(wsSceneParamValues.world ?? wsLabWorldEl.value ?? 'stars');
    }
  }
  if (wsLabTransitionEl) {
    const supported = scene.transitions?.supported ?? [];
    if (supported.length) {
      const options = new Set([...wsLabTransitionEl.options].map((option) => option.value));
      if (!supported.some((style) => options.has(style))) {
        wsLabTransitionEl.textContent = '';
        for (const style of supported) {
          const option = document.createElement('option');
          option.value = style;
          option.textContent = wsSceneTransitionLabel(style);
          wsLabTransitionEl.appendChild(option);
        }
      }
      wsLabTransitionEl.value = supported.includes(wsSceneTransition.style) ? wsSceneTransition.style : supported[0];
    }
  }
  if (wsLabDurationEl) wsLabDurationEl.value = String(Math.max(500, Math.min(4000, Number(wsSceneTransition.durationMs) || 1800)));
  if (wsLabDensityEl) wsLabDensityEl.value = String(Math.max(0, Math.min(100, Number(wsSceneParamValues.density ?? 100))));
  if (wsLabSpeedEl) wsLabSpeedEl.value = String(Math.max(0.15, Math.min(2, Number(wsSceneParamValues.speed ?? 1))));
  if (wsLabAtmoEl) wsLabAtmoEl.value = String(Math.max(0, Math.min(100, Number(wsSceneParamValues.atmo ?? 75))));
  if (wsLabFrequencyEl) wsLabFrequencyEl.value = String(Math.max(40, Math.min(360, Number(wsSceneParamValues.frequency ?? 180))));
  if (wsLabSpectrumEl) wsLabSpectrumEl.value = String(wsSceneParamValues.spectrum ?? 'cyan');
  if (wsLabPresetEl) wsLabPresetEl.value = String(wsSceneParamValues.preset ?? 'maze');
  if (wsLabQualityEl) wsLabQualityEl.value = String(wsSceneParamValues.quality ?? 'auto');
  if (wsLabLuminosityEl) wsLabLuminosityEl.value = String(Math.max(0, Math.min(100, Number(wsSceneParamValues.luminosity ?? 50))));
  if (wsLabTrailEl) wsLabTrailEl.value = String(Math.max(0, Math.min(100, Number(wsSceneParamValues.trail ?? 50))));
  wsLabSyncOutputs();
  wsLabRefreshLooks(wsLabLooksEl?.value ?? '');
}
function wsLabParamsFromControls() {
  const scene = wsLabScene();
  if (!scene || !isLivingLabSceneId(scene.id)) return;
  const allowed = wsLabAllowedKeys(scene);
  const assign = (key, value) => {
    if (allowed.has(key)) wsSceneParamValues[key] = value;
  };
  if (wsLabWorldEl && !wsLabWorldEl.disabled) assign('world', wsLabWorldEl.value);
  if (wsLabDensityEl) assign('density', Number(wsLabDensityEl.value));
  if (wsLabSpeedEl) assign('speed', Number(wsLabSpeedEl.value));
  if (wsLabAtmoEl) assign('atmo', Number(wsLabAtmoEl.value));
  if (wsLabFrequencyEl) assign('frequency', Number(wsLabFrequencyEl.value));
  if (wsLabSpectrumEl) assign('spectrum', wsLabSpectrumEl.value);
  if (wsLabPresetEl) assign('preset', wsLabPresetEl.value);
  if (wsLabQualityEl) assign('quality', wsLabQualityEl.value);
  if (wsLabLuminosityEl) assign('luminosity', Number(wsLabLuminosityEl.value));
  if (wsLabTrailEl) assign('trail', Number(wsLabTrailEl.value));
  if (wsLabTransitionEl) wsSceneTransition.style = wsLabTransitionEl.value;
  if (wsLabDurationEl) wsSceneTransition.durationMs = Math.max(0, Math.min(8000, Number(wsLabDurationEl.value)));
  wsLabSyncOutputs();
  if (wsSceneSpeedEl) wsSceneSpeedEl.value = String(wsScenePlayback.speed);
  if (wsSceneTransitionEl) wsSceneTransitionEl.value = wsSceneTransition.style;
  if (wsSceneDurationEl) wsSceneDurationEl.value = String(wsSceneTransition.durationMs);
  if (wsSceneDurationOutEl) wsSceneDurationOutEl.textContent = `${wsSceneTransition.durationMs} ms`;
  wsScenePendingAction = null;
  updateLivingPreview();
}
function wsLabUpdateDiagnostics() {
  if (!wsLabDiagnosticsEl) return;
  if (!wsLabSelected() || !wsScenePreviewInstance) {
    wsLabDiagnosticsEl.textContent = 'FPS — · Frame — ms · Rendered particles — · Adaptive —';
    return;
  }
  const labState = wsScenePreviewInstance.state?.();
  if (!labState) return;
  const aq = labState.adaptiveQuality ?? { mode: labState.quality ?? 'auto', adaptive: labState.quality === 'auto', reduced: false, particleBudget: labState.particles };
  const fps = Number.isFinite(labState.fps) && labState.fps > 0 ? labState.fps.toFixed(1) : '—';
  const ft = Number.isFinite(labState.frameTimeMs) && labState.frameTimeMs > 0 ? labState.frameTimeMs.toFixed(1) : '—';
  const rendered = Number.isFinite(labState.renderedParticles) ? labState.renderedParticles : (labState.particles ?? '—');
  const adaptiveLabel = aq.adaptive ? (aq.reduced ? 'reduced' : 'active') : `fixed-${aq.mode}`;
  wsLabDiagnosticsEl.textContent = `FPS ${fps} · Frame ${ft} ms · Rendered particles ${rendered} · Adaptive ${adaptiveLabel} (${aq.mode}, budget ${aq.particleBudget ?? '—'})`;
  wsLabDiagnosticsEl.dataset.fps = String(fps);
  wsLabDiagnosticsEl.dataset.frameTimeMs = String(ft);
  wsLabDiagnosticsEl.dataset.renderedParticles = String(rendered);
  wsLabDiagnosticsEl.dataset.adaptiveQuality = adaptiveLabel;
  wsLabDiagnosticsEl.dataset.quality = String(aq.mode);
}
function wsLabSyncLooksToDocument(statusText) {
  if (!wsLabLooks || !wsLastState?.active) return;
  const looks = Object.values(wsLabLooks).slice(0, 20);
  void postWebStageAction('/api/web-stage/looks', { looks }, statusText);
}
function saveLabLook() {
  const scene = wsLabScene();
  if (!scene || !isLivingLabSceneId(scene.id)) return;
  const name = String(wsLabLookNameEl?.value ?? '').trim();
  if (!name || name.length > 40 || ['__proto__', 'constructor', 'prototype'].includes(name)) {
    wsLabSay('Enter a unique look name.', true);
    return;
  }
  if (Object.keys(wsLabLooks).length >= 20 && !Object.prototype.hasOwnProperty.call(wsLabLooks, name)) {
    wsLabSay('20-look limit reached; delete an old look.', true);
    return;
  }
  const look = { ...wsLabCurrentLook(scene), name };
  wsLabLooks[name] = look;
  wsLabRefreshLooks(name);
  const persisted = wsLabPersistLooks();
  wsLabSay(persisted ? `Saved "${name}" locally and staged for the cartridge.` : `Saved "${name}" for this session; storage unavailable.`);
  wsLabSyncLooksToDocument(`Saved look "${name}". Approve the pending draft to publish it with the cartridge.`);
}
function loadLabLook() {
  const name = String(wsLabLooksEl?.value ?? '');
  const look = Object.prototype.hasOwnProperty.call(wsLabLooks, name) ? wsLabLooks[name] : null;
  if (!look) {
    wsLabSay('Choose a saved look first.', true);
    return;
  }
  const targetSceneId = typeof look.sceneId === 'string' ? look.sceneId : wsSelectedSceneId;
  const targetScene = (wsLivingCatalog?.scenes ?? []).find((entry) => entry.id === targetSceneId);
  if (targetScene && targetScene.id !== wsSelectedSceneId) {
    selectLivingScene(targetScene.id, { resetControls: false });
  }
  wsLabApplyLook(look);
  syncLabPanel(wsLabScene());
  syncSceneAdvancedControls(wsLabScene());
  updateLivingPreview();
  wsLabSay(`Loaded "${name}".`);
}
function deleteLabLook() {
  const name = String(wsLabLooksEl?.value ?? '');
  if (!name || !Object.prototype.hasOwnProperty.call(wsLabLooks, name)) {
    wsLabSay('Choose a saved look first.', true);
    return;
  }
  delete wsLabLooks[name];
  wsLabRefreshLooks();
  const persisted = wsLabPersistLooks();
  wsLabSay(persisted ? `Deleted "${name}".` : `Removed "${name}" for this session.`);
  wsLabSyncLooksToDocument(`Deleted look "${name}". Approve the pending draft to remove it from the cartridge.`);
}
function resetLabToOriginal() {
  const scene = wsLabScene();
  if (!scene || !isLivingLabSceneId(scene.id)) return;
  const defaults = wsSceneDefaults(scene, '');
  wsSceneParamValues = { ...wsSceneParamValues, ...defaults };
  const allowed = wsLabAllowedKeys(scene);
  if (allowed.has('density')) wsSceneParamValues.density = 100;
  if (allowed.has('atmo')) wsSceneParamValues.atmo = 75;
  if (allowed.has('speed')) wsSceneParamValues.speed = 1;
  if (allowed.has('frequency')) wsSceneParamValues.frequency = 180;
  if (allowed.has('quality')) wsSceneParamValues.quality = 'auto';
  if (allowed.has('luminosity')) wsSceneParamValues.luminosity = 50;
  if (allowed.has('trail')) wsSceneParamValues.trail = 50;
  if (allowed.has('spectrum')) wsSceneParamValues.spectrum = 'cyan';
  if (allowed.has('preset')) wsSceneParamValues.preset = 'maze';
  if (allowed.has('world')) wsSceneParamValues.world = 'stars';
  if (allowed.has('continuity')) wsSceneParamValues.continuity = true;
  wsSceneTransition = {
    style: scene.transitions?.defaultStyle ?? 'living-morph',
    durationMs: scene.transitions?.defaultDurationMs ?? 1800,
  };
  wsScenePendingAction = 'reset';
  syncLabPanel(scene);
  syncSceneAdvancedControls(scene);
  renderSceneDetail(scene);
  wsScenePreviewInstance?.reset?.();
  wsLabSay('Reset to the original Effects Lab defaults.');
}
function replayLabTransition() {
  if (!wsLabSelected() || !wsScenePreviewInstance?.replayTransition) return;
  wsScenePreviewInstance.replayTransition();
  wsSceneStatus('Replayed the current transition in the private preview.');
}

function wsSceneTransitionLabel(style) {
  return wsLivingCatalog?.transitionLabels?.[style] ?? style;
}

function populateSceneTransitions() {
  if (!wsSceneTransitionEl || !wsLivingCatalog) return;
  const current = wsSceneTransitionEl.value;
  const scene = (wsLivingCatalog.scenes ?? []).find((entry) => entry.id === wsSelectedSceneId);
  // A lab scene supports its own eleven-transition vocabulary; the generic set does
  // not validate against it (and vice versa). Build the picker from the scene's own
  // supported list so a lab scene can actually select and hold a lab transition.
  const supported = scene?.transitions?.supported ?? wsLivingCatalog.transitions ?? [];
  const fallback = scene?.transitions?.defaultStyle ?? 'fade';
  wsSceneTransitionEl.textContent = '';
  for (const style of supported) {
    const option = document.createElement('option');
    option.value = style;
    option.textContent = wsSceneTransitionLabel(style);
    wsSceneTransitionEl.appendChild(option);
  }
  wsSceneTransitionEl.value = current && supported.includes(current) ? current : fallback;
}

function syncSceneAdvancedControls(scene) {
  if (wsSceneSpeedEl) wsSceneSpeedEl.value = String(wsScenePlayback.speed);
  if (wsSceneSpeedOutEl) wsSceneSpeedOutEl.textContent = `${Number(wsScenePlayback.speed).toFixed(2)}×`;
  if (wsSceneTransitionEl) {
    populateSceneTransitions();
    wsSceneTransitionEl.value = wsSceneTransition.style;
  }
  if (wsSceneDurationEl) wsSceneDurationEl.value = String(wsSceneTransition.durationMs);
  if (wsSceneDurationOutEl) wsSceneDurationOutEl.textContent = `${wsSceneTransition.durationMs} ms`;
  if (scene && !wsSceneOverlayDirty) {
    if (wsSceneOverlayTitleEl) wsSceneOverlayTitleEl.value = scene.label;
    if (wsSceneOverlaySubtitleEl) wsSceneOverlaySubtitleEl.value = scene.description;
    if (wsSceneOverlayCaptionEl) wsSceneOverlayCaptionEl.value = 'Illustrative educational model';
  }
}

function buildLivingScenePreviewBlock() {
  const scene = (wsLivingCatalog?.scenes ?? []).find((entry) => entry.id === wsSelectedSceneId);
  if (!scene) return null;
  return {
    id: 'director-private-preview',
    kind: 'living-scene',
    region: 'main',
    props: {
      sceneId: scene.id,
      ...(wsSelectedPresetId ? { preset: wsSelectedPresetId } : {}),
      title: scene.label,
      caption: 'Illustrative educational model',
      illustrative: true,
      aspectRatio: '16:9',
      background: '#0b0704',
      params: { ...wsSceneParamValues },
      playback: { playing: wsScenePlayback.playing, speed: wsScenePlayback.speed, maxFps: 30, seed: wsScenePlayback.seed },
      transition: { style: wsSceneTransition.style, durationMs: wsSceneTransition.durationMs },
    },
  };
}

function updateLivingPreview() {
  if (!wsScenePreviewHostEl || !wsLivingCatalog || !wsSelectedSceneId) return;
  const block = buildLivingScenePreviewBlock();
  if (!block) return;
  const reducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const nextIsLab = isLivingLabSceneId(block.props.sceneId);
  const currentIsLab = wsScenePreviewSceneId ? isLivingLabSceneId(wsScenePreviewSceneId) : null;
  if (wsScenePreviewInstance && currentIsLab !== null && currentIsLab !== nextIsLab) {
    try {
      wsScenePreviewInstance.unmount?.();
    } catch {
      // Best-effort teardown before mounting another renderer family.
    }
    wsScenePreviewInstance = null;
    wsScenePreviewHostEl.textContent = '';
  }
  if (!wsScenePreviewInstance) {
    wsScenePreviewHostEl.textContent = '';
    const mountFn = nextIsLab ? mountLivingLabBlock : mountLivingSceneBlock;
    wsScenePreviewInstance = mountFn(document, block, {
      reducedMotion,
      suspended: false,
      animate: false,
    });
    wsScenePreviewHostEl.appendChild(wsScenePreviewInstance.element);
  } else {
    wsScenePreviewInstance.update(block, { reducedMotion, suspended: false, animate: false });
  }
  wsScenePreviewSceneId = block.props.sceneId;
  wsLabUpdateDiagnostics();
}

function buildPresentationFromControls() {
  const modeRaw = wsScenePresentationEl?.value ?? 'showcase';
  const mode = ['showcase', 'cinematic', 'overlay'].includes(modeRaw) ? modeRaw : 'showcase';
  const presentation = { mode };
  const title = String(wsSceneOverlayTitleEl?.value ?? '').trim();
  const subtitle = String(wsSceneOverlaySubtitleEl?.value ?? '').trim();
  const caption = String(wsSceneOverlayCaptionEl?.value ?? '').trim();
  if (title) presentation.title = title.slice(0, 120);
  if (subtitle) presentation.subtitle = subtitle.slice(0, 240);
  if (caption) presentation.caption = caption.slice(0, 240);
  const appearance = wsSceneOverlayAppearanceEl?.value;
  if (['fade', 'rise', 'none'].includes(appearance)) presentation.appearance = appearance;
  const durationMs = Number(wsSceneOverlayDurationEl?.value ?? 0);
  presentation.durationMs = Number.isFinite(durationMs) ? Math.max(0, Math.min(600000, Math.round(durationMs))) : 0;
  const fadeMs = Number(wsSceneOverlayFadeEl?.value ?? 600);
  presentation.fadeMs = Number.isFinite(fadeMs) ? Math.max(0, Math.min(5000, Math.round(fadeMs))) : 600;
  return presentation;
}

function buildScenePreviewPayload(extra = {}) {
  const scene = (wsLivingCatalog?.scenes ?? []).find((entry) => entry.id === wsSelectedSceneId);
  if (!scene) return null;
  const activePageId = wsLastState?.activePageId;
  const activePage = (wsLastState?.document?.pages ?? []).find((page) => page.id === activePageId);
  const existingLivingBlock = (activePage?.blocks ?? []).find((block) => block.kind === 'living-scene');
  return {
    sceneId: scene.id,
    ...(wsSelectedPresetId ? { presetId: wsSelectedPresetId } : {}),
    ...(activePageId ? { pageId: activePageId } : {}),
    ...(existingLivingBlock ? { blockId: existingLivingBlock.id } : {}),
    title: scene.label,
    caption: scene.description,
    params: { ...wsSceneParamValues },
    playback: {
      playing: wsScenePlayback.playing,
      speed: wsScenePlayback.speed,
      maxFps: 30,
      seed: wsScenePlayback.seed,
    },
    transition: { style: wsSceneTransition.style, durationMs: wsSceneTransition.durationMs },
    ...(wsScenePendingAction ? { action: wsScenePendingAction } : {}),
    ...extra,
  };
}

function renderSceneDetail(scene) {
  if (!scene || !wsSceneDetailEl) return;
  wsSceneDetailEl.hidden = false;
  if (wsSceneSelectedEl) {
    wsSceneSelectedEl.textContent = `${scene.label} · ${scene.provenance?.pack ?? 'living-worlds'} v${scene.packVersion ?? 1} · ${scene.provenance?.illustrative === false ? 'sourced' : 'illustrative'}`;
  }
  if (wsScenePresetEl) {
    wsScenePresetEl.textContent = '';
    const defaultOption = document.createElement('option');
    defaultOption.value = '';
    defaultOption.textContent = 'Default preset';
    wsScenePresetEl.appendChild(defaultOption);
    for (const preset of scene.presets ?? []) {
      const option = document.createElement('option');
      option.value = preset.id;
      option.textContent = preset.label;
      wsScenePresetEl.appendChild(option);
    }
    wsScenePresetEl.value = wsSelectedPresetId;
  }
  if (wsSceneParamsEl) {
    wsSceneParamsEl.textContent = '';
    for (const param of scene.parameters ?? []) {
      const row = document.createElement('label');
      row.className = 'ws-scene-param';
      const labelText = document.createElement('span');
      labelText.textContent = param.label;
      row.appendChild(labelText);
      const current = wsSceneParamValues[param.key] ?? param.default;
      if (param.type === 'number') {
        const controlRow = document.createElement('div');
        controlRow.className = 'row';
        controlRow.style.flexWrap = 'nowrap';
        const input = document.createElement('input');
        input.type = 'range';
        input.min = String(param.min ?? 0);
        input.max = String(param.max ?? 100);
        input.step = String(param.step ?? 1);
        input.value = String(current);
        input.dataset.sceneParam = param.key;
        input.setAttribute('aria-label', `${scene.label} ${param.label}`);
        if (param.description) input.title = param.description;
        const output = document.createElement('output');
        output.textContent = String(current);
        input.addEventListener('input', () => {
          const next = Number(input.value);
          if (Number.isFinite(next)) {
            wsSceneParamValues[param.key] = next;
            output.textContent = String(next);
            wsScenePendingAction = null;
            updateLivingPreview();
          }
        });
        controlRow.appendChild(input);
        controlRow.appendChild(output);
        row.appendChild(controlRow);
      } else if (param.type === 'boolean') {
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = current === true;
        input.dataset.sceneParam = param.key;
        input.addEventListener('change', () => {
          wsSceneParamValues[param.key] = input.checked === true;
          wsScenePendingAction = null;
          updateLivingPreview();
        });
        row.appendChild(input);
      } else {
        const select = document.createElement('select');
        select.dataset.sceneParam = param.key;
        select.setAttribute('aria-label', `${scene.label} ${param.label}`);
        for (const value of param.values ?? []) {
          const option = document.createElement('option');
          option.value = value;
          option.textContent = value;
          select.appendChild(option);
        }
        select.value = String(current);
        select.addEventListener('change', () => {
          wsSceneParamValues[param.key] = select.value;
          wsScenePendingAction = null;
          updateLivingPreview();
        });
        row.appendChild(select);
      }
      wsSceneParamsEl.appendChild(row);
    }
  }
  if (wsScenePreviewBtn) {
    wsScenePreviewBtn.disabled = Boolean(wsStageStopped || wsLastState?.safety?.stopped);
  }
  if (wsScenePresentationStageBtn) {
    wsScenePresentationStageBtn.disabled = Boolean(wsStageStopped || wsLastState?.safety?.stopped);
  }
  if (wsScenePresentationReturnBtn) {
    wsScenePresentationReturnBtn.disabled = Boolean(wsStageStopped || wsLastState?.safety?.stopped);
  }
  syncLabPanel(scene);
  updateLivingPreview();
  wsLabUpdateDiagnostics();
}

function renderSceneList() {
  if (!wsSceneListEl) return;
  wsSceneListEl.textContent = '';
  if (!wsLivingCatalog) return;
  const query = String(wsSceneSearchEl?.value ?? '').trim().toLowerCase();
  const scenes = (wsLivingCatalog.scenes ?? []).filter((scene) => {
    if (!query) return true;
    const haystack = [scene.id, scene.label, scene.description, ...(scene.tags ?? [])].join(' ').toLowerCase();
    return haystack.includes(query);
  });
  if (scenes.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'pair-ttl';
    empty.textContent = 'No trusted scenes match this search.';
    wsSceneListEl.appendChild(empty);
    return;
  }
  for (const scene of scenes) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ws-scene-card';
    button.dataset.wsSceneId = scene.id;
    button.setAttribute('role', 'listitem');
    button.setAttribute('aria-pressed', String(scene.id === wsSelectedSceneId));
    const title = document.createElement('span');
    title.className = 'ws-scene-card-title';
    title.textContent = scene.label;
    const desc = document.createElement('span');
    desc.className = 'ws-scene-card-desc';
    desc.textContent = scene.description;
    const meta = document.createElement('span');
    meta.className = 'ws-scene-card-meta';
    meta.textContent = `${scene.id} · ${scene.budgets?.maxParticles ?? '?'} particles max · ${(scene.presets ?? []).length} presets`;
    button.appendChild(title);
    button.appendChild(desc);
    button.appendChild(meta);
    button.addEventListener('click', () => selectLivingScene(scene.id));
    wsSceneListEl.appendChild(button);
  }
}

function selectLivingScene(sceneId, options = {}) {
  if (!wsLivingCatalog) return;
  const scene = (wsLivingCatalog.scenes ?? []).find((entry) => entry.id === sceneId);
  if (!scene) return;
  const sceneChanged = wsSelectedSceneId !== scene.id;
  wsSelectedSceneId = scene.id;
  const requestedPreset =
    typeof options.presetId === 'string' ? options.presetId : sceneChanged ? '' : wsSelectedPresetId;
  wsSelectedPresetId = (scene.presets ?? []).some((preset) => preset.id === requestedPreset) ? requestedPreset : '';
  wsSceneParamValues = wsSceneDefaults(scene, wsSelectedPresetId);
  if (sceneChanged || options.resetControls !== false) {
    wsScenePlayback = { playing: true, speed: 1, seed: 1 };
    wsSceneTransition = {
      style: scene.transitions?.defaultStyle ?? 'fade',
      durationMs: scene.transitions?.defaultDurationMs ?? 280,
    };
    wsScenePendingAction = null;
    if (sceneChanged) wsSceneOverlayDirty = false;
  }
  syncSceneAdvancedControls(scene);
  renderSceneDetail(scene);
  renderSceneList();
  wsSceneStatus(`Selected ${scene.label}. Preview stages a Director-only pending draft.`);
}

async function loadLivingSceneCatalog() {
  if (wsCatalogLoading) return;
  wsCatalogLoading = true;
  wsSceneStatus('Loading Living Worlds catalog…');
  try {
    const response = await fetch('/api/web-stage/living-scenes', { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    wsLivingCatalog = data;
    populateSceneTransitions();
    const scenes = data.scenes ?? [];
    wsSceneStatus(`${scenes.length} trusted scene${scenes.length === 1 ? '' : 's'} · registry v${data.registryVersion ?? 1} · offline`);
    renderSceneList();
    if (wsSelectedSceneId) {
      const existing = scenes.find((scene) => scene.id === wsSelectedSceneId);
      if (existing) selectLivingScene(existing.id, { presetId: wsSelectedPresetId, resetControls: false });
      else wsSelectedSceneId = null;
    } else if (scenes.length > 0) {
      selectLivingScene(scenes[0].id, { resetControls: false });
    } else {
      populateSceneTransitions();
    }
  } catch {
    wsSceneStatus('Could not load Living Worlds catalog.', true);
  } finally {
    wsCatalogLoading = false;
  }
}

function syncWebStageSafetyUi(stageState) {
  wsStageStopped = Boolean(stageState?.stopped);
  if (wsLastState) renderWebStageDirectorState(wsLastState);
}

function renderWebStageDirectorState(data) {
  wsLastState = data;
  wsLabMergeDocumentLooks();
  if (!wsPanelEl) return;
  if (!data || !data.enabled || !data.active || !data.document) {
    wsPanelEl.hidden = true;
    return;
  }
  wsPanelEl.hidden = false;
  if (!wsLivingCatalog && !wsCatalogLoading) void loadLivingSceneCatalog();
  const doc = data.document;
  const activePageId = data.activePageId;
  const activePage = (doc.pages ?? []).find((p) => p.id === activePageId) ?? doc.pages?.[0] ?? null;
  const stopped = wsStageStopped || Boolean(data.safety?.stopped);

  if (wsMetaEl) {
    const modeLabel = data.direct ? 'Direct' : 'Preview';
    const focusNote = data.focusedBlockId ? ` · Focused: ${data.focusedBlockId}` : '';
    wsMetaEl.textContent =
      `Page: ${activePage?.title ?? activePageId ?? '—'} · Rev ${data.approvedRevision} · ${modeLabel}${focusNote} · Offline-ready (AI optional)`;
  }

  if (wsPagesEl) {
    wsPagesEl.textContent = '';
    for (const p of doc.pages ?? []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = p.navLabel || p.title || p.id;
      btn.dataset.wsPageId = p.id;
      const isCurrent = p.id === activePageId;
      btn.setAttribute('aria-pressed', String(isCurrent));
      if (isCurrent) btn.className = 'primary';
      btn.disabled = stopped;
      btn.addEventListener('click', () => {
        void postWebStageAction('/api/web-stage/navigate', { pageId: p.id }, `Switched to ${p.title || p.id}.`);
      });
      wsPagesEl.appendChild(btn);
    }
  }

  if (wsFocusWrapEl && wsFocusEl) {
    const focusable = (activePage?.blocks ?? []).filter((b) => b.kind === 'svg-canvas' || b.kind === 'scene-3d' || b.kind === 'living-scene');
    wsFocusEl.textContent = '';
    if (focusable.length === 0 && !data.focusedBlockId) {
      wsFocusWrapEl.hidden = true;
    } else {
      wsFocusWrapEl.hidden = false;
      for (const b of focusable) {
        const btn = document.createElement('button');
        btn.type = 'button';
        const isFocused = data.focusedBlockId === b.id;
        const label = b.props?.title || b.id;
        btn.textContent = isFocused ? `Focused: ${label}` : `Focus ${label}`;
        btn.dataset.wsFocusBlockId = b.id;
        btn.setAttribute('aria-pressed', String(isFocused));
        if (isFocused) btn.className = 'primary';
        btn.disabled = stopped;
        btn.addEventListener('click', () => {
          void postWebStageAction(
            '/api/web-stage/focus',
            { blockId: isFocused ? null : b.id },
            isFocused ? 'Returned to embedded layout.' : `Focused ${label} full-screen.`,
          );
        });
        wsFocusEl.appendChild(btn);
      }
      if (data.focusedBlockId) {
        const exitBtn = document.createElement('button');
        exitBtn.type = 'button';
        exitBtn.id = 'ws-dir-exit-focus';
        exitBtn.textContent = 'Exit focus';
        exitBtn.disabled = stopped;
        exitBtn.addEventListener('click', () => {
          void postWebStageAction('/api/web-stage/focus', { blockId: null }, 'Returned to embedded layout.');
        });
        wsFocusEl.appendChild(exitBtn);
      }
    }
  }

  if (wsDirectEl) {
    wsDirectEl.checked = data.direct === true;
    wsDirectEl.disabled = stopped;
  }

  const hasPending = Boolean(data.hasPending && typeof data.pendingRevision === 'number');
  const needsCustomReview = Array.isArray(data.customCodeReview) && data.customCodeReview.length > 0;
  if (wsPanelEl) wsPanelEl.dataset.pending = String(hasPending);
  if (wsBadgeEl) {
    wsBadgeEl.textContent = hasPending
      ? `Pending r${data.pendingRevision} · Director only`
      : `Live r${data.approvedRevision}`;
    wsBadgeEl.dataset.state = hasPending ? 'pending' : 'live';
  }
  if (wsPendingEl) {
    if (stopped) {
      wsPendingEl.textContent = 'STOP engaged — clear emergency stop before editing or navigating Web Stage.';
    } else if (hasPending && needsCustomReview) {
      wsPendingEl.textContent = `Pending draft rev ${data.pendingRevision} includes custom code — explicit SHA-256 code review required before approval.`;
    } else if (hasPending) {
      wsPendingEl.textContent = `Pending draft rev ${data.pendingRevision} ready for Director approval (hidden from audience).`;
    } else {
      wsPendingEl.textContent = `Live approved rev ${data.approvedRevision} · no pending draft.`;
    }
  }

  if (wsApproveBtn) wsApproveBtn.disabled = stopped || !hasPending || needsCustomReview;
  if (wsRejectBtn) wsRejectBtn.disabled = stopped || !hasPending;
  if (wsUndoBtn) wsUndoBtn.disabled = stopped || !(data.approvedHistoryCount > 0);
  if (wsScenePreviewBtn) wsScenePreviewBtn.disabled = stopped || !wsSelectedSceneId;
  if (wsScenePresentationStageBtn) wsScenePresentationStageBtn.disabled = stopped || !wsSelectedSceneId;
  if (wsScenePresentationReturnBtn) wsScenePresentationReturnBtn.disabled = stopped;
  if (activePage && !wsScenePresentationInitialized) {
    wsScenePresentationInitialized = true;
    const spec = activePage.presentation;
    if (spec && wsScenePresentationEl) {
      wsScenePresentationEl.value = spec.mode ?? 'showcase';
      if (wsSceneOverlayTitleEl) wsSceneOverlayTitleEl.value = spec.title ?? '';
      if (wsSceneOverlaySubtitleEl) wsSceneOverlaySubtitleEl.value = spec.subtitle ?? '';
      if (wsSceneOverlayCaptionEl) wsSceneOverlayCaptionEl.value = spec.caption ?? '';
      if (wsSceneOverlayAppearanceEl) wsSceneOverlayAppearanceEl.value = spec.appearance ?? 'fade';
      if (wsSceneOverlayDurationEl) wsSceneOverlayDurationEl.value = String(spec.durationMs ?? 0);
      if (wsSceneOverlayFadeEl) wsSceneOverlayFadeEl.value = String(spec.fadeMs ?? 600);
      wsSceneOverlayDirty = true;
    }
  }
}

async function loadWebStageDirectorState() {
  if (!wsPanelEl) return;
  try {
    const res = await fetch('/api/web-stage/state', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    renderWebStageDirectorState(data);
  } catch {
    // Keep last-known status if temporarily offline; next SSE reconnect retries.
  }
}

async function postWebStageAction(path, payload, okMessage) {
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload ?? {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      wsSay(data.error ?? `Action refused (HTTP ${res.status}).`, true);
      await loadWebStageDirectorState();
      return false;
    }
    if (data.state) renderWebStageDirectorState(data.state);
    else await loadWebStageDirectorState();
    if (okMessage) wsSay(okMessage, false);
    return true;
  } catch {
    wsSay('Could not reach Web Stage service.', true);
    return false;
  }
}

initializePanel('web-stage', () => {
  wsDirectEl?.addEventListener('change', () => {
    void postWebStageAction(
      '/api/web-stage/direct',
      { enabled: wsDirectEl.checked },
      wsDirectEl.checked ? 'Direct mode enabled.' : 'Preview mode restored.',
    );
  });
  wsApproveBtn?.addEventListener('click', () => {
    if (!wsLastState?.hasPending || typeof wsLastState.pendingRevision !== 'number') return;
    void postWebStageAction(
      '/api/web-stage/approve',
      { revision: wsLastState.pendingRevision },
      `Approved draft rev ${wsLastState.pendingRevision}.`,
    );
  });
  wsRejectBtn?.addEventListener('click', () => {
    void postWebStageAction('/api/web-stage/reject', {}, 'Rejected pending draft.');
  });
  wsUndoBtn?.addEventListener('click', () => {
    void postWebStageAction('/api/web-stage/undo', {}, 'Reverted last approved change.');
  });
  wsRefreshBtn?.addEventListener('click', () => {
    void loadWebStageDirectorState();
    void loadLivingSceneCatalog();
    wsSay('Refreshed Web Stage status.', false);
  });
  wsSceneSearchEl?.addEventListener('input', () => renderSceneList());
  wsScenesRefreshBtn?.addEventListener('click', () => {
    wsLivingCatalog = null;
    void loadLivingSceneCatalog();
  });
  wsScenePresetEl?.addEventListener('change', () => {
    if (!wsLivingCatalog || !wsSelectedSceneId) return;
    const scene = (wsLivingCatalog.scenes ?? []).find((entry) => entry.id === wsSelectedSceneId);
    if (!scene) return;
    wsSelectedPresetId = wsScenePresetEl.value ?? '';
    wsSceneParamValues = wsSceneDefaults(scene, wsSelectedPresetId);
    wsScenePendingAction = null;
    renderSceneDetail(scene);
  });
  wsSceneSpeedEl?.addEventListener('input', () => {
    const speed = Number(wsSceneSpeedEl.value);
    if (!Number.isFinite(speed)) return;
    wsScenePlayback.speed = Math.max(0.1, Math.min(2, speed));
    if (wsSceneSpeedOutEl) wsSceneSpeedOutEl.textContent = `${wsScenePlayback.speed.toFixed(2)}×`;
    wsScenePendingAction = null;
    updateLivingPreview();
  });
  wsSceneTransitionEl?.addEventListener('change', () => {
    const scene = (wsLivingCatalog?.scenes ?? []).find((entry) => entry.id === wsSelectedSceneId);
    wsSceneTransition.style = wsSceneTransitionEl.value || scene?.transitions?.defaultStyle || 'fade';
    wsScenePendingAction = null;
    updateLivingPreview();
  });
  wsSceneDurationEl?.addEventListener('input', () => {
    const duration = Number(wsSceneDurationEl.value);
    if (!Number.isFinite(duration)) return;
    wsSceneTransition.durationMs = Math.max(0, Math.min(8000, Math.round(duration)));
    if (wsSceneDurationOutEl) wsSceneDurationOutEl.textContent = `${wsSceneTransition.durationMs} ms`;
    wsScenePendingAction = null;
    updateLivingPreview();
  });
  wsScenePauseBtn?.addEventListener('click', () => {
    wsScenePlayback.playing = false;
    wsScenePendingAction = 'pause';
    updateLivingPreview();
    wsSceneStatus('Private preview paused. Stage pending preview to hold the audience scene.');
  });
  wsSceneResumeBtn?.addEventListener('click', () => {
    wsScenePlayback.playing = true;
    wsScenePendingAction = 'resume';
    updateLivingPreview();
    wsSceneStatus('Private preview resumed. Stage pending preview to resume the audience scene.');
  });
  wsSceneStepBtn?.addEventListener('click', () => {
    wsScenePlayback.playing = false;
    wsScenePendingAction = 'step';
    updateLivingPreview();
    wsScenePreviewInstance?.step?.(1 / 30);
    wsSceneStatus('Private preview advanced one bounded step.');
  });
  wsSceneReplayBtn?.addEventListener('click', () => {
    wsScenePendingAction = 'replay';
    wsScenePreviewInstance?.replay?.();
    wsSceneStatus('Private preview replayed from its deterministic start.');
  });
  wsSceneResetBtn?.addEventListener('click', () => {
    wsScenePendingAction = 'reset';
    wsScenePreviewInstance?.reset?.();
    wsSceneStatus('Private preview reset.');
  });
  for (const el of [wsSceneOverlayTitleEl, wsSceneOverlaySubtitleEl, wsSceneOverlayCaptionEl]) {
    el?.addEventListener('input', () => {
      wsSceneOverlayDirty = true;
    });
  }
  wsScenePresentationStageBtn?.addEventListener('click', () => {
    const payload = buildScenePreviewPayload({ presentation: buildPresentationFromControls() });
    if (!payload) return;
    const mode = payload.presentation.mode;
    void postWebStageAction(
      '/api/web-stage/living-scenes/preview',
      payload,
      `Staged private pending ${mode} layout. Approve the exact revision to cue it.`,
    ).then((ok) => {
      if (ok) {
        wsScenePendingAction = null;
        wsSceneStatus(`Pending ${mode} layout staged. Approve exact revision to publish.`);
      }
    });
  });
  wsScenePresentationReturnBtn?.addEventListener('click', () => {
    const activePageId = wsLastState?.activePageId;
    if (!activePageId) return;
    if (wsScenePresentationEl) wsScenePresentationEl.value = 'showcase';
    void postWebStageAction(
      '/api/web-stage/living-scenes/presentation',
      { pageId: activePageId, presentation: { mode: 'showcase' } },
      'Staged return to the showcase presentation layout. Approve the exact revision to cue it.',
    );
  });
  for (const control of [wsLabDensityEl, wsLabSpeedEl, wsLabAtmoEl, wsLabFrequencyEl, wsLabLuminosityEl, wsLabTrailEl]) {
    control?.addEventListener('input', () => wsLabParamsFromControls());
  }
  if (wsLabDurationEl) {
    wsLabDurationEl.min = '0';
    wsLabDurationEl.max = '8000';
    wsLabDurationEl.step = '100';
    wsLabDurationEl.addEventListener('input', () => wsLabParamsFromControls());
  }
  for (const control of [wsLabWorldEl, wsLabSpectrumEl, wsLabPresetEl, wsLabQualityEl, wsLabTransitionEl]) {
    control?.addEventListener('change', () => wsLabParamsFromControls());
  }
  wsLabResetBtn?.addEventListener('click', () => resetLabToOriginal());
  wsLabSaveBtn?.addEventListener('click', () => saveLabLook());
  wsLabLoadBtn?.addEventListener('click', () => loadLabLook());
  wsLabDeleteBtn?.addEventListener('click', () => deleteLabLook());
  wsLabReplayBtn?.addEventListener('click', () => replayLabTransition());
  wsLabLoadStoredLooks();
  wsLabRefreshLooks();
  wsScenePreviewBtn?.addEventListener('click', () => {
    if (!wsLivingCatalog || !wsSelectedSceneId) return;
    const scene = (wsLivingCatalog.scenes ?? []).find((entry) => entry.id === wsSelectedSceneId);
    if (!scene) return;
    const payload = buildScenePreviewPayload();
    if (!payload) return;
    void postWebStageAction(
      '/api/web-stage/living-scenes/preview',
      payload,
      `Staged private pending preview for ${scene.label}. Approve the exact revision to cue it.`,
    ).then((ok) => {
      if (ok) {
        wsScenePendingAction = null;
        wsSceneStatus(`Pending preview staged for ${scene.label}. Approve exact revision to publish.`);
      }
    });
  });
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('beforeunload', () => {
      wsScenePreviewInstance?.unmount?.();
      wsScenePreviewInstance = null;
    });
  }
  void loadWebStageDirectorState();
  // Lightweight poll while Web Stage is active so Director-private pending AI
  // drafts (which intentionally never broadcast on the audience SSE stream)
  // surface automatically for exact-revision approval.
  if (typeof window !== 'undefined' && typeof window.setInterval === 'function') {
    const wsPollTimer = window.setInterval(() => {
      if (wsPanelEl && !wsPanelEl.hidden) {
        void loadWebStageDirectorState();
        wsLabUpdateDiagnostics();
      }
    }, 1000);
    window.addEventListener?.('beforeunload', () => window.clearInterval(wsPollTimer));
  }
});
