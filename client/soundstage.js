// Director Soundstage workspace controller (Mission 025).
//
// The Soundstage is a honey-themed audio workspace: four-channel mixer with
// master meters and clipping detection, asset browser, local import, track
// preview, loop controls, scene assignment, crossfade and ducking controls and
// mixer presets. It previews assets in ONE local element and never auto-plays
// show cues; the audience Stage remains the single show-audio playback owner.

import {
  AUDIO_CHANNELS,
  createChannelMixPlan,
  createAudioMixGraph,
  linearToDb,
  normalizeDuckingConfig,
  normalizeMixerPreset,
  normalizeTransitionConfig,
} from './audio-mixer.js';

export const SOUNDSTAGE_SCHEMA = 'stagemind.soundstage-preset';
export const SOUNDSTAGE_STORAGE_KEY = 'stagemind.soundstage.presets';
export const SOUNDSTAGE_CHANNELS = AUDIO_CHANNELS;

export function formatGainPercent(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '0%';
  return `${Math.round(Math.min(1, Math.max(0, number)) * 100)}%`;
}

export function formatDb(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '-∞ dB';
  if (number <= 0) return '-∞ dB';
  return `${linearToDb(number).toFixed(1)} dB`;
}

export function metersFromAnalyser(analyser, buffer) {
  if (!analyser) return null;
  try {
    if (typeof analyser.getFloatTimeDomainData === 'function') {
      if (!buffer || buffer.length !== analyser.fftSize) return null;
      analyser.getFloatTimeDomainData(buffer);
    } else if (typeof analyser.getByteTimeDomainData === 'function') {
      if (!buffer || buffer.length !== analyser.fftSize) return null;
      const bytes = new Uint8Array(analyser.fftSize);
      analyser.getByteTimeDomainData(bytes);
      for (let index = 0; index < bytes.length; index += 1) buffer[index] = (bytes[index] - 128) / 128;
    } else {
      return null;
    }
    let peak = 0;
    let sumSquares = 0;
    for (let index = 0; index < buffer.length; index += 1) {
      const value = buffer[index];
      const abs = Math.abs(value);
      if (abs > peak) peak = abs;
      sumSquares += value * value;
    }
    return { peak, rms: Math.sqrt(sumSquares / buffer.length) };
  } catch {
    return null;
  }
}

export function readStoredPresets(storage) {
  try {
    const raw = storage?.getItem?.(SOUNDSTAGE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((entry) => normalizeMixerPreset(entry)).filter(Boolean);
  } catch {
    return [];
  }
}

export function writeStoredPresets(storage, presets) {
  try {
    storage?.setItem?.(SOUNDSTAGE_STORAGE_KEY, JSON.stringify(presets.slice(0, 40)));
    return true;
  } catch {
    return false;
  }
}

export function mountSoundstage(options = {}) {
  const doc = options.document ?? (typeof document !== 'undefined' ? document : null);
  const root = options.root ?? doc?.getElementById('soundstage-root') ?? null;
  if (!doc || !root) return null;
  const byId = options.getElementById ?? ((id) => doc.getElementById(id));
  const win = options.window ?? (typeof window !== 'undefined' ? window : null);
  const fetchImpl = options.fetch ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
  const storage = options.storage ?? (() => {
    try {
      return win?.localStorage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    } catch {
      return null;
    }
  })();
  const diagnostics = options.diagnostics ?? null;
  const now = options.now ?? (() => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()));

  const ui = {
    status: byId('soundstage-status'),
    active: byId('soundstage-active'),
    masterGain: byId('soundstage-master-gain'),
    masterGainOut: byId('soundstage-master-gain-output'),
    masterMute: byId('soundstage-master-mute'),
    masterMeter: byId('soundstage-master-meter'),
    masterClip: byId('soundstage-master-clip'),
    emergencyMute: byId('soundstage-emergency-mute'),
    assetSelect: byId('soundstage-asset-select'),
    assetList: byId('soundstage-asset-list'),
    importFile: byId('soundstage-import-file'),
    importBtn: byId('soundstage-import-btn'),
    importNote: byId('soundstage-import-note'),
    previewPlay: byId('soundstage-preview-play'),
    previewStop: byId('soundstage-preview-stop'),
    previewLoop: byId('soundstage-preview-loop'),
    previewChannel: byId('soundstage-preview-channel'),
    previewVolume: byId('soundstage-preview-volume'),
    previewMeter: byId('soundstage-preview-meter'),
    previewStatus: byId('soundstage-preview-status'),
    sceneSelect: byId('soundstage-scene-select'),
    sceneMusic: byId('soundstage-scene-music'),
    sceneLoop: byId('soundstage-scene-loop'),
    scenePersistent: byId('soundstage-scene-persistent'),
    sceneIntermission: byId('soundstage-scene-intermission'),
    sceneCrossfade: byId('soundstage-scene-crossfade'),
    sceneVolume: byId('soundstage-scene-volume'),
    sceneApply: byId('soundstage-scene-apply'),
    sceneSave: byId('soundstage-scene-save'),
    crossfadeDuration: byId('soundstage-crossfade-duration'),
    crossfadeCurve: byId('soundstage-crossfade-curve'),
    duckingEnabled: byId('soundstage-ducking-enabled'),
    duckingDepth: byId('soundstage-ducking-depth'),
    duckingDepthOut: byId('soundstage-ducking-depth-output'),
    duckingThreshold: byId('soundstage-ducking-threshold'),
    duckingThresholdOut: byId('soundstage-ducking-threshold-output'),
    duckingAttack: byId('soundstage-ducking-attack'),
    duckingAttackOut: byId('soundstage-ducking-attack-output'),
    duckingHold: byId('soundstage-ducking-hold'),
    duckingHoldOut: byId('soundstage-ducking-hold-output'),
    duckingRelease: byId('soundstage-ducking-release'),
    duckingReleaseOut: byId('soundstage-ducking-release-output'),
    presetName: byId('soundstage-preset-name'),
    presetSave: byId('soundstage-preset-save'),
    presetSelect: byId('soundstage-preset-select'),
    presetRecall: byId('soundstage-preset-recall'),
    presetDelete: byId('soundstage-preset-delete'),
    presetList: byId('soundstage-preset-list'),
    cueList: byId('soundstage-cue-list'),
  };

  for (const channel of AUDIO_CHANNELS) {
    ui[channel] = {
      gain: byId(`soundstage-${channel}-gain`),
      gainOut: byId(`soundstage-${channel}-gain-output`),
      mute: byId(`soundstage-${channel}-mute`),
      solo: byId(`soundstage-${channel}-solo`),
      meter: byId(`soundstage-${channel}-meter`),
      clip: byId(`soundstage-${channel}-clip`),
    };
  }

  const mixPlan = createChannelMixPlan();
  const state = {
    plan: null,
    audio: null,
    draft: null,
    scenes: [],
    assets: [],
    localAssets: [],
    selectedAssetId: null,
    previewAsset: null,
    previewAudio: null,
    previewUrl: null,
    previewObjectUrl: null,
    previewContext: null,
    previewGraph: null,
    previewAnalyser: null,
    previewAnalyserBuffer: null,
    previewChannel: 'music',
    previewPlaying: false,
    preset: null,
    emergencyMuted: false,
    disposed: false,
  };

  function say(text, isError = false) {
    if (!ui.status) return;
    ui.status.textContent = text;
    ui.status.dataset.error = String(Boolean(isError));
  }

  function setValue(element, value) {
    if (element && 'value' in element) element.value = String(value);
  }

  function setText(element, text) {
    if (element) element.textContent = text;
  }

  function clampNumber(value, fallback, min, max) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
  }

  function applyDraftFromPlan(plan) {
    state.plan = plan;
    state.assets = Array.isArray(plan?.assets) ? [...plan.assets] : [];
    state.scenes = Array.isArray(plan?.sceneIds) ? [...plan.sceneIds] : [];
    state.audio = plan?.audio && typeof plan.audio === 'object' ? JSON.parse(JSON.stringify(plan.audio)) : null;
    if (!state.audio) {
      state.audio = {
        assets: [],
        scenes: {},
        cues: [],
        presets: [],
      };
    }
    if (!Array.isArray(state.audio.assets)) state.audio.assets = [];
    if (!state.audio.scenes || typeof state.audio.scenes !== 'object') state.audio.scenes = {};
    if (!Array.isArray(state.audio.cues)) state.audio.cues = [];
    if (!Array.isArray(state.audio.presets)) state.audio.presets = [];
    state.draft = state.audio;
  }

  function renderAssets() {
    const choices = [...state.assets, ...state.localAssets];
    if (ui.assetSelect) {
      ui.assetSelect.textContent = '';
      for (const asset of choices) {
        const option = doc.createElement('option');
        option.value = asset.id;
        option.textContent = `${asset.label ?? asset.id} (${asset.kind ?? 'music'}${asset.local ? ' · local' : ''})`;
        ui.assetSelect.appendChild?.(option);
      }
      if (state.selectedAssetId) setValue(ui.assetSelect, state.selectedAssetId);
    }
    if (!ui.assetList) return;
    ui.assetList.textContent = '';
    if (choices.length === 0) {
      const empty = doc.createElement('p');
      empty.className = 'pair-hint';
      empty.textContent = 'No audio assets yet. Import a local audio file or activate a production with audio.';
      ui.assetList.appendChild?.(empty);
      return;
    }
    for (const asset of choices) {
      const row = doc.createElement('div');
      row.className = 'soundstage-asset-row';
      row.dataset.assetId = asset.id;
      const label = doc.createElement('span');
      label.className = 'soundstage-asset-name';
      label.textContent = `${asset.label ?? asset.id}`;
      const meta = doc.createElement('span');
      meta.className = 'soundstage-asset-meta';
      meta.textContent = `${asset.kind ?? 'music'} · ${asset.loop === false ? 'one-shot' : 'loop'}${asset.license ? ` · ${asset.license}` : ''}`;
      const select = doc.createElement('button');
      select.type = 'button';
      select.textContent = state.selectedAssetId === asset.id ? 'Selected' : 'Select';
      select.addEventListener?.('click', () => {
        state.selectedAssetId = asset.id;
        state.previewAsset = asset;
        setValue(ui.assetSelect, asset.id);
        renderAssets();
        say(`Selected ${asset.label ?? asset.id}. Press Preview to audition.`);
      });
      row.appendChild?.(label);
      row.appendChild?.(meta);
      row.appendChild?.(select);
      ui.assetList.appendChild?.(row);
    }
  }

  function renderScenes() {
    if (ui.sceneSelect) {
      ui.sceneSelect.textContent = '';
      const sceneList = state.scenes.length > 0 ? state.scenes : Object.keys(state.plan?.scenes ?? {});
      for (const sceneId of sceneList) {
        const option = doc.createElement('option');
        option.value = sceneId;
        option.textContent = sceneId;
        ui.sceneSelect.appendChild?.(option);
      }
    }
    if (ui.sceneMusic) {
      ui.sceneMusic.textContent = '';
      const none = doc.createElement('option');
      none.value = '';
      none.textContent = '(no scene music)';
      ui.sceneMusic.appendChild?.(none);
      for (const asset of state.assets) {
        const option = doc.createElement('option');
        option.value = asset.id;
        option.textContent = asset.label ?? asset.id;
        ui.sceneMusic.appendChild?.(option);
      }
    }
    renderSceneAssignment();
  }

  function renderSceneAssignment() {
    const sceneId = ui.sceneSelect?.value || state.scenes[0] || '';
    const assignment = state.plan?.scenes?.[sceneId] ?? null;
    setValue(ui.sceneMusic, assignment?.music ?? '');
    if (ui.sceneLoop) ui.sceneLoop.checked = assignment?.loop !== false;
    if (ui.scenePersistent) ui.scenePersistent.checked = assignment?.persistent === true;
    if (ui.sceneIntermission) ui.sceneIntermission.checked = assignment?.intermission === true;
    setValue(ui.sceneCrossfade, assignment?.crossfadeMs ?? state.plan?.transitions?.crossfadeMs ?? 1200);
    setValue(ui.sceneVolume, assignment?.volume ?? 0.7);
  }

  function renderPresets() {
    const stored = readStoredPresets(storage);
    const productionPresets = state.plan?.presets ?? [];
    const combined = [...productionPresets, ...stored];
    if (ui.presetSelect) {
      ui.presetSelect.textContent = '';
      for (const preset of combined) {
        const option = doc.createElement('option');
        option.value = preset.name;
        option.textContent = preset.name;
        ui.presetSelect.appendChild?.(option);
      }
    }
    if (!ui.presetList) return;
    ui.presetList.textContent = '';
    for (const preset of combined) {
      const row = doc.createElement('div');
      row.className = 'soundstage-preset-row';
      const name = doc.createElement('span');
      name.textContent = preset.name;
      const detail = doc.createElement('span');
      detail.className = 'soundstage-asset-meta';
      detail.textContent = `master ${formatGainPercent(preset.master?.gain ?? 1)} · duck ${formatGainPercent(preset.ducking?.depth ?? 0.25)}`;
      row.appendChild?.(name);
      row.appendChild?.(detail);
      ui.presetList.appendChild?.(row);
    }
  }

  function renderCues() {
    if (!ui.cueList) return;
    ui.cueList.textContent = '';
    const cues = state.plan?.cues ?? [];
    if (cues.length === 0) {
      const empty = doc.createElement('p');
      empty.className = 'pair-hint';
      empty.textContent = 'No timed audio cues in the active production.';
      ui.cueList.appendChild?.(empty);
      return;
    }
    for (const cue of cues) {
      const row = doc.createElement('div');
      row.className = 'soundstage-cue-row';
      const name = doc.createElement('span');
      name.textContent = `${cue.name ?? cue.id} · ${cue.channel} · ${cue.sceneId ?? 'manual'}${cue.offsetMs ? ` +${cue.offsetMs}ms` : ''}`;
      const fire = doc.createElement('button');
      fire.type = 'button';
      fire.textContent = 'Trigger';
      fire.addEventListener?.('click', () => void triggerCue(cue.id));
      row.appendChild?.(name);
      row.appendChild?.(fire);
      ui.cueList.appendChild?.(row);
    }
  }

  function syncUiFromMixer() {
    const snapshot = mixPlan.snapshot();
    setValue(ui.masterGain, snapshot.master.gain);
    setText(ui.masterGainOut, formatGainPercent(snapshot.master.gain));
    if (ui.masterMute) {
      ui.masterMute.checked = snapshot.master.muted;
      ui.masterMute.setAttribute?.('aria-pressed', String(snapshot.master.muted));
    }
    if (ui.emergencyMute) {
      ui.emergencyMute.setAttribute?.('aria-pressed', String(state.emergencyMuted));
      ui.emergencyMute.textContent = state.emergencyMuted ? 'Clear emergency master mute' : 'Emergency master mute';
      ui.emergencyMute.dataset.armed = String(state.emergencyMuted);
    }
    for (const channel of AUDIO_CHANNELS) {
      const controls = ui[channel];
      const info = snapshot.channels[channel];
      setValue(controls.gain, info.gain);
      setText(controls.gainOut, formatGainPercent(info.gain));
      if (controls.mute) {
        controls.mute.checked = info.muted;
        controls.mute.setAttribute?.('aria-pressed', String(info.muted));
      }
      if (controls.solo) {
        controls.solo.checked = info.solo;
        controls.solo.setAttribute?.('aria-pressed', String(info.solo));
      }
      if (controls.meter) {
        const percent = Math.round(Math.min(1, info.meter.peak) * 100);
        controls.meter.style.width = `${percent}%`;
        controls.meter.dataset.peak = String(info.meter.peak);
        controls.meter.dataset.rms = String(info.meter.rms);
      }
      if (controls.clip) {
        controls.clip.hidden = !info.clipped;
        controls.clip.textContent = info.clipped ? 'CLIP' : '';
      }
    }
    if (ui.masterMeter) {
      const master = snapshot.meters.master;
      ui.masterMeter.style.width = `${Math.round(Math.min(1, master.peak) * 100)}%`;
      ui.masterMeter.dataset.peak = String(master.peak);
      ui.masterMeter.dataset.rms = String(master.rms);
    }
    if (ui.masterClip) {
      ui.masterClip.hidden = !snapshot.meters.master.clipped;
      ui.masterClip.textContent = snapshot.meters.master.clipped ? 'CLIP' : '';
    }
    if (ui.duckingEnabled) ui.duckingEnabled.checked = snapshot.ducking.config.enabled;
    setValue(ui.duckingDepth, snapshot.ducking.config.depth);
    setText(ui.duckingDepthOut, `${Math.round(snapshot.ducking.config.depth * 100)}% (${(20 * Math.log10(Math.max(0.0001, snapshot.ducking.config.depth))).toFixed(1)} dB)`);
    setValue(ui.duckingThreshold, snapshot.ducking.config.thresholdDb);
    setText(ui.duckingThresholdOut, `${snapshot.ducking.config.thresholdDb} dB`);
    setValue(ui.duckingAttack, snapshot.ducking.config.attackMs);
    setText(ui.duckingAttackOut, `${snapshot.ducking.config.attackMs} ms`);
    setValue(ui.duckingHold, snapshot.ducking.config.holdMs);
    setText(ui.duckingHoldOut, `${snapshot.ducking.config.holdMs} ms`);
    setValue(ui.duckingRelease, snapshot.ducking.config.releaseMs);
    setText(ui.duckingReleaseOut, `${snapshot.ducking.config.releaseMs} ms`);
    setValue(ui.crossfadeDuration, snapshot.transitions.crossfadeMs);
    setValue(ui.crossfadeCurve, snapshot.transitions.curve);
    if (ui.previewAudio && !state.previewGraph) {
      const channel = state.previewChannel;
      ui.previewAudio.volume = Math.min(1, Math.max(0, (snapshot.channels[channel].effectiveGain * snapshot.master.effectiveGain * (Number.isFinite(state.previewVolumeValue) ? state.previewVolumeValue : 1))));
    }
  }

  function updateDraftMixer() {
    if (!state.draft) return;
    const preset = mixPlan.toPreset(state.draft.mixer?.name ?? state.plan?.mixer?.name ?? 'Soundstage');
    state.draft.mixer = preset;
    state.draft.ducking = preset.ducking;
    state.draft.transitions = preset.transitions;
    setValue(ui.crossfadeDuration, preset.transitions.crossfadeMs);
    setValue(ui.crossfadeCurve, preset.transitions.curve);
  }

  function bindMixer() {
    if (ui.masterGain) {
      ui.masterGain.addEventListener?.('input', () => {
        mixPlan.setMasterGain(clampNumber(ui.masterGain.value, 1, 0, 1));
        updateDraftMixer();
      });
    }
    ui.masterMute?.addEventListener?.('change', () => {
      mixPlan.setMasterMuted(Boolean(ui.masterMute.checked));
      updateDraftMixer();
    });
    for (const channel of AUDIO_CHANNELS) {
      const controls = ui[channel];
      controls.gain?.addEventListener?.('input', () => {
        mixPlan.setChannelGain(channel, clampNumber(controls.gain.value, 1, 0, 1));
        updateDraftMixer();
      });
      controls.mute?.addEventListener?.('change', () => {
        mixPlan.setMuted(channel, Boolean(controls.mute.checked));
        updateDraftMixer();
      });
      controls.solo?.addEventListener?.('change', () => {
        mixPlan.setSolo(channel, Boolean(controls.solo.checked));
        updateDraftMixer();
      });
    }
    const bindDucking = () => {
      const config = normalizeDuckingConfig({
        enabled: ui.duckingEnabled ? Boolean(ui.duckingEnabled.checked) : true,
        depth: clampNumber(ui.duckingDepth?.value, 0.25, 0, 1),
        thresholdDb: clampNumber(ui.duckingThreshold?.value, -35, -90, 0),
        attackMs: clampNumber(ui.duckingAttack?.value, 80, 0, 5000),
        holdMs: clampNumber(ui.duckingHold?.value, 250, 0, 5000),
        releaseMs: clampNumber(ui.duckingRelease?.value, 650, 0, 10000),
      });
      mixPlan.configureDucking(config);
      updateDraftMixer();
    };
    for (const element of [ui.duckingEnabled, ui.duckingDepth, ui.duckingThreshold, ui.duckingAttack, ui.duckingHold, ui.duckingRelease]) {
      element?.addEventListener?.('input', bindDucking);
      element?.addEventListener?.('change', bindDucking);
    }
    const bindTransitions = () => {
      mixPlan.setTransitions(normalizeTransitionConfig({
        durationMs: clampNumber(ui.crossfadeDuration?.value, 1200, 0, 30000),
        crossfadeMs: clampNumber(ui.crossfadeDuration?.value, 1200, 0, 30000),
        curve: ui.crossfadeCurve?.value ?? 'equal-power',
      }));
      updateDraftMixer();
    };
    ui.crossfadeDuration?.addEventListener?.('input', bindTransitions);
    ui.crossfadeDuration?.addEventListener?.('change', bindTransitions);
    ui.crossfadeCurve?.addEventListener?.('change', bindTransitions);
  }

  function selectedAsset() {
    if (state.previewAsset) return state.previewAsset;
    const id = ui.assetSelect?.value || state.selectedAssetId;
    return [...state.assets, ...state.localAssets].find((asset) => asset.id === id) ?? null;
  }

  function cleanupPreviewContext() {
    try {
      state.previewGraph?.disconnect?.();
    } catch {
      // ignore
    }
    state.previewGraph = null;
    state.previewAnalyser = null;
    state.previewAnalyserBuffer = null;
    state.previewContext = null;
  }

  function stopPreview(reason = '') {
    if (state.previewAudio) {
      try {
        if (!state.previewAudio.paused) state.previewAudio.pause();
      } catch {
        // ignore
      }
      try {
        state.previewAudio.currentTime = 0;
      } catch {
        // ignore
      }
    }
    state.previewPlaying = false;
    setText(ui.previewStatus, reason ? `Preview stopped (${reason}).` : 'Preview stopped.');
  }

  function ensurePreviewAudio() {
    if (state.previewAudio) return state.previewAudio;
    if (typeof doc.createElement !== 'function') return null;
    const audio = doc.createElement('audio');
    audio.preload = 'auto';
    audio.loop = Boolean(ui.previewLoop?.checked);
    audio.addEventListener?.('ended', () => {
      if (!audio.loop) {
        state.previewPlaying = false;
        setText(ui.previewStatus, 'Preview ended.');
      }
    });
    state.previewAudio = audio;
    return audio;
  }

  function ensurePreviewGraph(ctx) {
    if (!ctx || state.previewGraph) return state.previewGraph;
    const Ctor = win?.AudioContext ?? globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (!Ctor) return null;
    try {
      state.previewContext = state.previewContext ?? new Ctor();
      const context = state.previewContext;
      if (!context) return null;
      const graph = createAudioMixGraph(context, mixPlan);
      if (!graph.available) return null;
      state.previewGraph = graph;
      if (typeof context.createAnalyser === 'function' && typeof context.createMediaElementSource === 'function') {
        const analyser = context.createAnalyser();
        analyser.fftSize = 1024;
        state.previewAnalyser = analyser;
        state.previewAnalyserBuffer = new Float32Array(analyser.fftSize);
        if (state.previewSource) {
          state.previewSource.disconnect?.();
        }
        state.previewSource = context.createMediaElementSource(state.previewAudio);
        state.previewSource.connect(analyser);
        const target = graph.channel(state.previewChannel) ?? graph.channel('music');
        analyser.connect(target);
        graph.apply();
      }
      return graph;
    } catch {
      cleanupPreviewContext();
      return null;
    }
  }

  function startPreview() {
    const asset = selectedAsset();
    if (!asset) {
      say('Choose an audio asset to preview.', true);
      return false;
    }
    const audio = ensurePreviewAudio();
    if (!audio) {
      say('Audio preview is unavailable in this browser.', true);
      return false;
    }
    stopPreview();
    state.previewAsset = asset;
    state.selectedAssetId = asset.id;
    state.previewChannel = ui.previewChannel?.value || asset.kind || 'music';
    state.previewVolumeValue = clampNumber(ui.previewVolume?.value, 1, 0, 1);
    audio.loop = Boolean(ui.previewLoop?.checked);
    if (audio.src !== asset.url) audio.src = asset.url;
    audio.volume = 0;
    const graph = ensurePreviewGraph();
    if (graph && state.previewAnalyser) {
      // Web Audio graph owns the preview gain and meters.
      audio.volume = 1;
      try {
        state.previewContext?.resume?.();
      } catch {
        // Autoplay policy reports through the element promise.
      }
      graph.apply();
    }
    const started = audio.play?.();
    const markPlaying = () => {
      state.previewPlaying = true;
      setText(ui.previewStatus, `Previewing ${asset.label ?? asset.id} on the ${state.previewChannel} bus. The Stage window owns show playback, so this preview cannot double-play the show.`);
    };
    if (started && typeof started.then === 'function') {
      started.then(markPlaying, () => {
        state.previewPlaying = false;
        setText(ui.previewStatus, 'Preview was blocked by the browser audio policy. Press Preview again to grant it.');
      });
    } else {
      markPlaying();
    }
    syncUiFromMixer();
    return true;
  }

  async function postControl(path, body) {
    if (!fetchImpl) return { ok: false, status: 0, body: { error: 'Network unavailable.' } };
    try {
      const response = await fetchImpl(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const payload = await response.json().catch(() => ({}));
      return { ok: response.ok, status: response.status, body: payload };
    } catch {
      return { ok: false, status: 0, body: { error: 'Could not reach the server.' } };
    }
  }

  async function toggleEmergencyMute() {
    const action = state.emergencyMuted ? 'clear-emergency-mute' : 'emergency-mute';
    const result = await postControl('/api/stage/audio/control', { action });
    if (!result.ok) {
      say(result.body?.error ?? `Emergency master mute failed (HTTP ${result.status}).`, true);
      return;
    }
    state.emergencyMuted = action === 'emergency-mute';
    mixPlan.setEmergencyMute(state.emergencyMuted);
    if (state.emergencyMuted) stopPreview('emergency master mute');
    syncUiFromMixer();
    say(state.emergencyMuted ? 'Emergency master mute engaged. Show audio and preview are silent.' : 'Emergency master mute cleared. Nothing restarts automatically.');
  }

  async function triggerCue(cueId) {
    const result = await postControl('/api/stage/audio/control', { action: 'cue', cueId });
    if (!result.ok) {
      say(result.body?.error ?? `Audio cue refused (HTTP ${result.status}).`, true);
      return;
    }
    say(`Audio cue ${cueId} sent to the Stage.`);
  }

  function applySceneAssignment() {
    const sceneId = ui.sceneSelect?.value;
    if (!sceneId || !state.draft) return;
    const assignment = {
      ...(state.draft.scenes[sceneId] ?? {}),
      loop: ui.sceneLoop ? Boolean(ui.sceneLoop.checked) : true,
      persistent: ui.scenePersistent ? Boolean(ui.scenePersistent.checked) : false,
      intermission: ui.sceneIntermission ? Boolean(ui.sceneIntermission.checked) : false,
      crossfadeMs: clampNumber(ui.sceneCrossfade?.value, 1200, 0, 30000),
      volume: clampNumber(ui.sceneVolume?.value, 0.7, 0, 1),
    };
    const music = ui.sceneMusic?.value ?? '';
    if (music) assignment.music = music;
    else delete assignment.music;
    state.draft.scenes[sceneId] = assignment;
    if (state.plan) {
      if (!state.plan.scenes) state.plan.scenes = {};
      state.plan.scenes[sceneId] = {
        ...(state.plan.scenes[sceneId] ?? {}),
        ...(music ? { music } : {}),
        loop: assignment.loop,
        persistent: assignment.persistent,
        intermission: assignment.intermission,
        crossfadeMs: assignment.crossfadeMs,
        volume: assignment.volume,
        sfx: assignment.sfx ?? state.plan.scenes[sceneId]?.sfx ?? [],
      };
    }
    say(`Scene ${sceneId} assignment updated in the draft.${music ? ` Music: ${music}.` : ' No scene music.'}`);
  }

  async function saveAudioPlan() {
    if (!state.plan?.productionId) {
      say('No active production to save audio assignments into.', true);
      return;
    }
    updateDraftMixer();
    const result = await postControl('/api/production/audio/save', {
      id: state.plan.productionId,
      expectedRevision: state.plan.productionRevision,
      audio: state.draft,
    });
    if (!result.ok) {
      say(result.body?.error ?? `Audio plan save refused (HTTP ${result.status}).`, true);
      return;
    }
    say(result.body?.message ?? 'Audio plan saved. Deactivate and re-activate if the production was already active.');
    await loadPlan();
  }

  function storedPresets() {
    return readStoredPresets(storage);
  }

  function savePreset() {
    const name = (ui.presetName?.value ?? '').trim() || `Preset ${storedPresets().length + 1}`;
    const preset = mixPlan.toPreset(name);
    const existing = storedPresets().filter((entry) => entry.name !== name);
    const next = [preset, ...existing];
    writeStoredPresets(storage, next);
    setValue(ui.presetName, '');
    renderPresets();
    say(`Saved mixer preset "${preset.name}".`);
    return preset;
  }

  function recallPreset() {
    const name = ui.presetSelect?.value;
    if (!name) return null;
    const productionPresets = state.plan?.presets ?? [];
    const stored = storedPresets();
    const preset = [...productionPresets, ...stored].find((entry) => entry.name === name);
    if (!preset) return null;
    mixPlan.applyPreset(preset);
    updateDraftMixer();
    syncUiFromMixer();
    say(`Recalled mixer preset "${preset.name}".`);
    return preset;
  }

  function deletePreset() {
    const name = ui.presetSelect?.value;
    if (!name) return;
    const next = storedPresets().filter((entry) => entry.name !== name);
    writeStoredPresets(storage, next);
    renderPresets();
    say(`Deleted stored preset "${name}". Production presets are read-only here.`);
  }

  async function importAudio() {
    const file = ui.importFile?.files?.[0] ?? null;
    if (!file) {
      say('Choose a local audio file first.', true);
      return null;
    }
    if (ui.importNote) ui.importNote.textContent = `Selected ${file.name} (${Math.round((file.size ?? 0) / 1024)} KiB).`;
    try {
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        const localAsset = {
          id: `local-${String(file.name).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'audio'}`,
          label: file.name,
          kind: 'music',
          loop: true,
          url: URL.createObjectURL(file),
          local: true,
        };
        state.localAssets = state.localAssets.filter((entry) => entry.id !== localAsset.id);
        state.localAssets.push(localAsset);
        state.selectedAssetId = localAsset.id;
        state.previewAsset = localAsset;
        renderAssets();
        say(`Loaded local audio "${file.name}" for preview. ${state.plan?.productionId ? 'Sending to the production media library…' : 'Activate a production to package it in a cartridge.'}`);
      }
    } catch {
      // Object URL creation is optional; server import can still proceed.
    }
    if (!state.plan?.productionId || !fetchImpl) {
      if (ui.importNote) ui.importNote.textContent = `${file.name} is available for local preview. Activate a production to import it into production media.`;
      return { localOnly: true };
    }
    try {
      const response = await fetchImpl(`/api/production/audio/import?id=${encodeURIComponent(state.plan.productionId)}&filename=${encodeURIComponent(file.name)}`, {
        method: 'POST',
        headers: { 'content-type': file.type || 'application/octet-stream' },
        body: file,
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (ui.importNote) ui.importNote.textContent = body.error ?? `Import refused (HTTP ${response.status}). Local preview is still available.`;
        say(body.error ?? `Audio import refused (HTTP ${response.status}).`, true);
        return { ok: false, status: response.status, body };
      }
      if (ui.importNote) ui.importNote.textContent = `Imported ${file.name} as ${body.asset?.id ?? 'audio asset'} (production revision ${body.revision ?? '?'}).`;
      say(`Imported ${file.name} into production ${state.plan.productionId}.`);
      await loadPlan();
      return body;
    } catch {
      if (ui.importNote) ui.importNote.textContent = 'Import failed. Local preview is still available.';
      return { ok: false };
    }
  }

  function bindControls() {
    if (ui.sceneSelect) ui.sceneSelect.addEventListener?.('change', renderSceneAssignment);
    ui.sceneApply?.addEventListener?.('click', applySceneAssignment);
    ui.sceneSave?.addEventListener?.('click', () => void saveAudioPlan());
    ui.presetSave?.addEventListener?.('click', savePreset);
    ui.presetRecall?.addEventListener?.('click', recallPreset);
    ui.presetDelete?.addEventListener?.('click', deletePreset);
    ui.emergencyMute?.addEventListener?.('click', () => void toggleEmergencyMute());
    ui.importBtn?.addEventListener?.('click', () => void importAudio());
    ui.importFile?.addEventListener?.('change', () => {
      if (ui.importNote) ui.importNote.textContent = ui.importFile.files?.[0]?.name ? `Ready to import ${ui.importFile.files[0].name}.` : '';
    });
    ui.previewPlay?.addEventListener?.('click', startPreview);
    ui.previewStop?.addEventListener?.('click', () => stopPreview('operator'));
    ui.previewLoop?.addEventListener?.('change', () => {
      if (state.previewAudio) state.previewAudio.loop = Boolean(ui.previewLoop.checked);
    });
    ui.previewChannel?.addEventListener?.('change', () => {
      state.previewChannel = ui.previewChannel.value || 'music';
      syncUiFromMixer();
    });
    ui.previewVolume?.addEventListener?.('input', () => {
      state.previewVolumeValue = clampNumber(ui.previewVolume.value, 1, 0, 1);
      syncUiFromMixer();
    });
    ui.assetSelect?.addEventListener?.('change', () => {
      state.selectedAssetId = ui.assetSelect.value;
      state.previewAsset = [...state.assets, ...state.localAssets].find((asset) => asset.id === state.selectedAssetId) ?? null;
      renderAssets();
    });
  }

  function sampleMeters() {
    if (state.disposed) return;
    if (diagnostics?.snapshot) {
      try {
        const snapshot = diagnostics.snapshot();
        const engine = snapshot.engine;
        if (engine && Number.isFinite(engine.peak)) {
          mixPlan.updateMeter('voice', { peak: engine.peak, rms: Number.isFinite(engine.rms) ? engine.rms : 0, at: now() });
        }
      } catch {
        // Diagnostics absence is honest; meters remain zero until measured.
      }
    }
    if (state.previewPlaying && state.previewAnalyser && state.previewAnalyserBuffer) {
      const levels = metersFromAnalyser(state.previewAnalyser, state.previewAnalyserBuffer);
      if (levels) {
        mixPlan.updateMeter(state.previewChannel, { peak: levels.peak, rms: levels.rms, at: now() });
        if (ui.previewMeter) {
          ui.previewMeter.style.width = `${Math.round(Math.min(1, levels.peak) * 100)}%`;
          ui.previewMeter.dataset.peak = String(levels.peak);
        }
      }
    }
    syncUiFromMixer();
  }

  async function loadPlan() {
    if (!fetchImpl) {
      say('Soundstage unavailable: fetch is missing.', true);
      return null;
    }
    try {
      const response = await fetchImpl('/api/stage/audio/plan', { cache: 'no-store' });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        say(response.status === 401 ? 'Director authentication required.' : `Soundstage plan unavailable (HTTP ${response.status}).`, true);
        return null;
      }
      applyDraftFromPlan(body.plan ?? null);
      if (body.plan?.mixer) {
        const preset = normalizeMixerPreset(body.plan.mixer);
        mixPlan.applyPreset(preset);
      }
      if (body.plan?.transitions) mixPlan.setTransitions(body.plan.transitions);
      if (body.plan?.ducking) mixPlan.configureDucking(body.plan.ducking);
      state.emergencyMuted = body.soundstage?.emergencyMuted === true;
      mixPlan.setEmergencyMute(state.emergencyMuted);
      if (ui.active) {
        ui.active.textContent = body.plan
          ? `Active production: ${body.title ?? body.plan.title ?? body.productionId} (revision ${body.productionRevision ?? body.plan.productionRevision})`
          : 'No active production with an audio plan. Activate a production to browse its assets and assign scenes.';
      }
      if (body.audio) {
        const raw = JSON.parse(JSON.stringify(body.audio));
        if (raw && typeof raw === 'object') {
          state.audio = raw;
          state.draft = raw;
        }
      }
      updateDraftMixer();
      renderAssets();
      renderScenes();
      renderPresets();
      renderCues();
      syncUiFromMixer();
      if (body.plan) say(`Loaded ${body.plan.assets.length} audio asset(s) and ${body.plan.cues.length} cue(s) from ${body.plan.title}.`);
      else say('Soundstage ready. No active production audio plan; import audio or activate a production.');
      return body;
    } catch {
      say('Could not reach the Soundstage plan endpoint.', true);
      return null;
    }
  }

  bindMixer();
  bindControls();
  renderAssets();
  renderScenes();
  renderPresets();
  syncUiFromMixer();

  const meterTimer = setInterval(sampleMeters, 100);
  meterTimer?.unref?.();

  const controller = {
    mixPlan,
    state,
    loadPlan,
    applyAudioPlan: applyDraftFromPlan,
    startPreview,
    stopPreview,
    importAudio,
    savePreset,
    recallPreset,
    deletePreset,
    toggleEmergencyMute,
    triggerCue,
    handleCommand(payload) {
      if (!payload || typeof payload !== 'object') return;
      if (payload.action === 'emergency-mute') {
        state.emergencyMuted = true;
        mixPlan.setEmergencyMute(true);
        stopPreview('emergency master mute');
        syncUiFromMixer();
      } else if (payload.action === 'clear-emergency-mute') {
        state.emergencyMuted = false;
        mixPlan.setEmergencyMute(false);
        syncUiFromMixer();
      }
    },
    handlePlan(plan) {
      if (!plan) return;
      if (plan.active === false) {
        applyDraftFromPlan(null);
        if (ui.active) ui.active.textContent = 'No active production with an audio plan. Activate a production to browse its assets and assign scenes.';
        renderAssets();
        renderScenes();
        renderPresets();
        renderCues();
        syncUiFromMixer();
        return;
      }
      applyDraftFromPlan(plan);
      if (plan.mixer) mixPlan.applyPreset(normalizeMixerPreset(plan.mixer));
      if (plan.transitions) mixPlan.setTransitions(plan.transitions);
      renderAssets();
      renderScenes();
      renderPresets();
      renderCues();
      syncUiFromMixer();
    },
    snapshot: () => ({
      plan: state.plan,
      draft: state.draft,
      mixer: mixPlan.snapshot(),
      previewPlaying: state.previewPlaying,
      previewAssetId: state.previewAsset?.id ?? null,
      emergencyMuted: state.emergencyMuted,
      localAssetCount: state.localAssets.length,
    }),
    dispose() {
      state.disposed = true;
      clearInterval(meterTimer);
      stopPreview('dispose');
      cleanupPreviewContext();
      for (const asset of state.localAssets) {
        if (asset.url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
          try {
            URL.revokeObjectURL(asset.url);
          } catch {
            // ignore
          }
        }
      }
    },
  };

  void loadPlan();
  return controller;
}
