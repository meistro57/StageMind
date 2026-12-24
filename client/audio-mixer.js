// Four-channel audio mixer, ducking and transition planning for StageMind.
//
// Mission 024 established the channel names, gain planning and a small Web
// Audio graph helper. Mission 025 turns this into the real four-bus mixer:
// voice, narration, music and sound effects, with master gain, per-channel
// gain/mute/solo, peak/RMS meters, clipping detection, configurable ducking
// attack/hold/release and fade curves. Everything here is pure and injectable
// so the same rules are testable offline and shared by the audience stage, the
// Director Soundstage workspace and the Voice Diagnostics Lab.

export const AUDIO_CHANNELS = ['voice', 'narration', 'music', 'sfx'];

export const FADE_CURVES = ['linear', 'equal-power', 'exponential'];

export const CLIPPING_THRESHOLD = 0.999;

export const DEFAULT_DUCKING = {
  enabled: true,
  depth: 0.25,
  thresholdDb: -35,
  attackMs: 80,
  holdMs: 250,
  releaseMs: 650,
};

export const DEFAULT_TRANSITIONS = {
  durationMs: 1200,
  crossfadeMs: 1200,
  curve: 'equal-power',
};

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function clampNumber(value, fallback, min, max) {
  return finite(value) ? clamp(value, min, max) : fallback;
}

function round(value, digits = 4) {
  if (!finite(value)) return 0;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function dbToLinear(db) {
  if (!finite(db)) return 0;
  return 10 ** (db / 20);
}

export function linearToDb(value) {
  if (!finite(value) || value <= 0) return -Infinity;
  return 20 * Math.log10(value);
}

export function normalizeDuckingConfig(input = {}, base = DEFAULT_DUCKING) {
  const source = input && typeof input === 'object' ? input : {};
  const depth = clampNumber(source.depth, base.depth, 0, 1);
  return {
    enabled: source.enabled === undefined ? base.enabled !== false : source.enabled !== false,
    depth,
    thresholdDb: clampNumber(source.thresholdDb, base.thresholdDb, -90, 0),
    attackMs: clampNumber(source.attackMs, base.attackMs, 0, 5000),
    holdMs: clampNumber(source.holdMs, base.holdMs, 0, 5000),
    releaseMs: clampNumber(source.releaseMs, base.releaseMs, 0, 10000),
  };
}

export function normalizeTransitionConfig(input = {}, base = DEFAULT_TRANSITIONS) {
  const source = input && typeof input === 'object' ? input : {};
  const curve = typeof source.curve === 'string' && FADE_CURVES.includes(source.curve) ? source.curve : base.curve;
  const durationMs = clampNumber(source.durationMs, base.durationMs, 0, 30000);
  return {
    durationMs,
    crossfadeMs: clampNumber(source.crossfadeMs, Math.max(base.crossfadeMs, durationMs), 0, 30000),
    curve,
  };
}

export function normalizeFadeCurve(curve, fallback = 'equal-power') {
  return typeof curve === 'string' && FADE_CURVES.includes(curve) ? curve : fallback;
}

/**
 * Evaluate a normalized 0..1 fade progress through a named curve.
 * Every curve maps 0 -> 0 and 1 -> 1 and is monotonic.
 */
export function fadeCurve(curve, progress) {
  const t = clampNumber(progress, 0, 0, 1);
  switch (curve) {
    case 'linear':
      return t;
    case 'exponential': {
      // Smooth, perceptually gentle curve with a finite slope at both ends.
      const k = 2;
      return (Math.exp(k * t) - 1) / (Math.exp(k) - 1);
    }
    case 'equal-power':
    default:
      return Math.sin((t * Math.PI) / 2);
  }
}

export function crossfadeCurveGains(fromGain, toGain, mix, curve = 'equal-power') {
  const amount = clampNumber(mix, 0, 0, 1);
  const fromBase = finite(fromGain) ? Math.max(0, fromGain) : 0;
  const toBase = finite(toGain) ? Math.max(0, toGain) : 0;
  if (curve === 'equal-power' || curve === undefined) {
    // Classic constant-power crossfade: cos/sin keep perceived loudness stable
    // when the two tracks are uncorrelated. This also preserves the original
    // plan.crossfade() arithmetic.
    return {
      fromGain: fromBase * Math.cos((amount * Math.PI) / 2),
      toGain: toBase * Math.sin((amount * Math.PI) / 2),
    };
  }
  const shaped = fadeCurve(curve, amount);
  return {
    fromGain: fromBase * (1 - shaped),
    toGain: toBase * shaped,
  };
}

/**
 * Speech-triggered ducking envelope. It takes a measured/observed speech level
 * and wall-clock milliseconds (never animation frames), so music ducking is
 * independent of visual frame rate and testable deterministically.
 */
export function createDuckingController(initialConfig = {}, options = {}) {
  let config = normalizeDuckingConfig(initialConfig);
  const now = options.now ?? (() => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()));
  let mode = 'idle';
  let amount = 0;
  let attackFrom = 0;
  let attackStart = 0;
  let holdUntil = 0;
  let releaseFrom = 0;
  let releaseStart = 0;
  let speechLevel = 0;
  let lastSpeech = false;

  function reset() {
    mode = 'idle';
    amount = 0;
    attackFrom = 0;
    attackStart = 0;
    holdUntil = 0;
    releaseFrom = 0;
    releaseStart = 0;
    speechLevel = 0;
    lastSpeech = false;
  }

  function update(level, at) {
    const t = finite(at) ? at : now();
    const measured = finite(level) ? Math.max(0, level) : 0;
    speechLevel = measured;
    const threshold = dbToLinear(config.thresholdDb);
    const speech = config.enabled !== false && measured >= threshold;

    if (!config.enabled) {
      reset();
      return result(false, measured, t);
    }

    const wasSpeech = lastSpeech;
    if (speech) {
      lastSpeech = true;
      if (!wasSpeech || mode === 'idle' || mode === 'release' || (mode === 'hold' && t > holdUntil)) {
        // Resume or start the attack from the current depth; never jump.
        mode = 'attack';
        attackFrom = amount;
        attackStart = t;
      }
      if (mode === 'attack') {
        const elapsed = Math.max(0, t - attackStart);
        const progress = config.attackMs <= 0 ? 1 : Math.min(1, elapsed / config.attackMs);
        amount = attackFrom + (1 - attackFrom) * progress;
        if (progress >= 1) {
          amount = 1;
          mode = 'hold';
        }
      }
      holdUntil = t + config.holdMs;
      return result(true, measured, t);
    }

    lastSpeech = false;
    if (mode === 'attack' || mode === 'hold') {
      mode = 'hold';
      // Hold is measured from the first silent observation after speech, then
      // release starts. This matches how a level detector behaves over time.
      if (wasSpeech) holdUntil = t + config.holdMs;
      if (t < holdUntil) return result(false, measured, t);
      mode = 'release';
      releaseFrom = amount;
      releaseStart = holdUntil;
    }
    if (mode === 'release') {
      const elapsed = Math.max(0, t - releaseStart);
      const progress = config.releaseMs <= 0 ? 1 : Math.min(1, elapsed / config.releaseMs);
      amount = releaseFrom * (1 - progress);
      if (progress >= 1 || amount <= 1e-6) {
        amount = 0;
        mode = 'idle';
      }
    }
    return result(false, measured, t);
  }

  function result(speech, measured, at) {
    const gain = config.enabled
      ? clamp(1 - (1 - config.depth) * amount, 0, 1)
      : 1;
    return {
      active: amount > 0 || speech,
      speech,
      mode,
      amount: round(amount, 5),
      gain: round(gain, 5),
      depth: config.depth,
      thresholdDb: config.thresholdDb,
      thresholdLinear: round(dbToLinear(config.thresholdDb), 6),
      speechLevel: measured,
      attackMs: config.attackMs,
      holdMs: config.holdMs,
      releaseMs: config.releaseMs,
      at,
    };
  }

  return {
    update,
    reset,
    configure(next = {}) {
      config = normalizeDuckingConfig({ ...config, ...next }, config);
      return { ...config };
    },
    config: () => ({ ...config }),
    state: () => result(lastSpeech, speechLevel, now()),
  };
}

/**
 * Create the mixing plan. Backward compatible with Mission 024's shape while
 * adding master mute, emergency mute, meters, clipping and ducking controls.
 */
export function createChannelMixPlan(initial = {}) {
  const channels = {};
  for (const channel of AUDIO_CHANNELS) {
    channels[channel] = {
      gain: clampNumber(initial?.[channel]?.gain, 1, 0, 1),
      muted: initial?.[channel]?.muted === true,
      solo: initial?.[channel]?.solo === true,
    };
  }
  let masterGainValue = clampNumber(initial?.master?.gain, 1, 0, 1);
  let masterMuted = initial?.master?.muted === true;
  let emergencyMuted = initial?.master?.emergencyMuted === true;
  const musicDuck = { active: false, depth: 0.25, amount: 1 };
  let duckingConfig = normalizeDuckingConfig(initial?.ducking ?? {});
  let transitions = normalizeTransitionConfig(initial?.transitions ?? {});
  let duckingState = { active: false, amount: 0, gain: 1, speech: false, mode: 'idle' };
  const envelope = createDuckingController(duckingConfig);

  function updateDuckEnvelope(level, at) {
    const next = envelope.update(level, at);
    if (duckingConfig.enabled) {
      musicDuck.depth = duckingConfig.depth;
      musicDuck.amount = next.amount;
      musicDuck.active = next.amount > 0;
      duckingState = {
        active: next.active,
        amount: next.amount,
        gain: musicDuck.active ? 1 - (1 - musicDuck.depth) * musicDuck.amount : 1,
        speech: next.speech,
        mode: next.mode,
        speechLevel: next.speechLevel,
        at: next.at,
      };
    } else {
      musicDuck.active = false;
      musicDuck.amount = 0;
      duckingState = { active: false, amount: 0, gain: 1, speech: false, mode: 'idle', speechLevel: next.speechLevel, at: next.at };
    }
    emit();
    return next;
  }

  const meters = {};
  for (const channel of AUDIO_CHANNELS) {
    meters[channel] = { peak: 0, rms: 0, clipped: false, clippedCount: 0, lastClippedAt: null };
  }
  let masterClip = { clipped: false, clippedCount: 0, lastClippedAt: null };
  const listeners = new Set();

  function emit() {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // A UI listener must never break audio state changes.
      }
    }
  }

  function masterMutedEffective() {
    return masterMuted || emergencyMuted;
  }

  function effectiveGains() {
    const anySolo = AUDIO_CHANNELS.some((channel) => channels[channel].solo);
    const output = {};
    for (const channel of AUDIO_CHANNELS) {
      const state = channels[channel];
      let gain = state.gain;
      if (state.muted || masterMutedEffective()) gain = 0;
      if (anySolo && !state.solo) gain = 0;
      if (channel === 'music' && musicDuck.active) gain *= 1 - (1 - musicDuck.depth) * musicDuck.amount;
      output[channel] = Math.min(1, Math.max(0, gain));
    }
    return output;
  }

  function masterMeter() {
    const gains = effectiveGains();
    const master = masterMutedEffective() ? 0 : masterGainValue;
    let peak = 0;
    let rmsSum = 0;
    for (const channel of AUDIO_CHANNELS) {
      peak += meters[channel].peak * gains[channel] * master;
      rmsSum += (meters[channel].rms * gains[channel] * master) ** 2;
    }
    const channelClip = AUDIO_CHANNELS.some((channel) => meters[channel].clipped && gains[channel] > 0 && master > 0);
    const clippedNow = peak >= CLIPPING_THRESHOLD || channelClip;
    if (clippedNow) {
      masterClip.clipped = true;
    }
    return {
      peak: round(peak, 5),
      rms: round(Math.sqrt(rmsSum), 5),
      clipped: masterClip.clipped || clippedNow,
      clippedNow,
      clippedCount: masterClip.clippedCount,
      lastClippedAt: masterClip.lastClippedAt,
      gain: master,
    };
  }

  function channelSnapshot(channel) {
    const gains = effectiveGains();
    const state = channels[channel];
    const meter = meters[channel];
    return {
      gain: state.gain,
      effectiveGain: gains[channel],
      muted: state.muted,
      solo: state.solo,
      meter: { ...meter },
      clipped: meter.clipped || meter.peak >= CLIPPING_THRESHOLD,
    };
  }

  function snapshot() {
    const gains = effectiveGains();
    const channelStates = {};
    for (const channel of AUDIO_CHANNELS) channelStates[channel] = channelSnapshot(channel);
    return {
      version: 1,
      master: {
        gain: masterGainValue,
        effectiveGain: masterMutedEffective() ? 0 : masterGainValue,
        muted: masterMuted,
        emergencyMuted,
      },
      channels: channelStates,
      gains,
      ducking: {
        config: { ...duckingConfig },
        state: { ...duckingState },
        active: musicDuck.active,
        depth: musicDuck.depth,
        amount: musicDuck.amount,
        gain: gains.music,
      },
      transitions: { ...transitions },
      meters: { master: masterMeter(), channels: Object.fromEntries(AUDIO_CHANNELS.map((channel) => [channel, { ...meters[channel] }])) },
    };
  }

  return {
    channels: () => JSON.parse(JSON.stringify(channels)),
    masters: () => ({ gain: masterGainValue, muted: masterMuted, emergencyMuted, effectiveGain: masterMutedEffective() ? 0 : masterGainValue }),
    masterGain: () => (masterMutedEffective() ? 0 : masterGainValue),
    masterMuted: () => masterMutedEffective(),
    emergencyMuted: () => emergencyMuted,
    setChannelGain(channel, gain) {
      if (!channels[channel] || !finite(gain)) return false;
      channels[channel].gain = clamp(gain, 0, 1);
      emit();
      return true;
    },
    setMuted(channel, muted) {
      if (!channels[channel]) return false;
      channels[channel].muted = Boolean(muted);
      emit();
      return true;
    },
    setSolo(channel, solo) {
      if (!channels[channel]) return false;
      channels[channel].solo = Boolean(solo);
      emit();
      return true;
    },
    setMasterGain(gain) {
      if (!finite(gain)) return false;
      masterGainValue = clamp(gain, 0, 1);
      emit();
      return true;
    },
    setMasterMuted(muted) {
      masterMuted = Boolean(muted);
      emit();
      return true;
    },
    setEmergencyMute(muted) {
      emergencyMuted = Boolean(muted);
      emit();
      return true;
    },
    clearEmergencyMute() {
      emergencyMuted = false;
      emit();
      return true;
    },
    configureDucking(next = {}) {
      duckingConfig = normalizeDuckingConfig({ ...duckingConfig, ...next }, duckingConfig);
      envelope.configure(duckingConfig);
      if (!duckingConfig.enabled) {
        envelope.reset();
        musicDuck.active = false;
        musicDuck.amount = 0;
        duckingState = { active: false, amount: 0, gain: 1, speech: false, mode: 'idle' };
      }
      emit();
      return { ...duckingConfig };
    },
    duckingConfig: () => ({ ...duckingConfig }),
    applyDucking(level, at) {
      return updateDuckEnvelope(level, at);
    },
    updateDuckEnvelope,
    setDuckEnvelope(amount, options = {}) {
      const nextAmount = clampNumber(options.amount ?? amount, 0, 0, 1);
      musicDuck.amount = nextAmount;
      musicDuck.active = nextAmount > 0;
      if (finite(options.depth)) musicDuck.depth = clamp(options.depth, 0, 1);
      duckingState = {
        ...duckingState,
        active: musicDuck.active,
        amount: nextAmount,
        gain: effectiveGains().music,
      };
      emit();
      return musicDuck;
    },
    setTransitions(next = {}) {
      transitions = normalizeTransitionConfig({ ...transitions, ...next }, transitions);
      emit();
      return { ...transitions };
    },
    transitionConfig: () => ({ ...transitions }),
    duckMusic(active, options = {}) {
      if (Number.isFinite(options.depth)) musicDuck.depth = clamp(options.depth, 0, 1);
      if (Number.isFinite(options.amount)) musicDuck.amount = clamp(options.amount, 0, 1);
      musicDuck.active = Boolean(active);
      if (!musicDuck.active) duckingState = { ...duckingState, active: false, amount: 0 };
      emit();
      return effectiveGains().music;
    },
    crossfade(fromChannel, toChannel, mix, options = {}) {
      if (!channels[fromChannel] || !channels[toChannel]) return null;
      const amount = finite(mix) ? clamp(mix, 0, 1) : 0;
      const fromBase = channels[fromChannel].gain;
      const toBase = channels[toChannel].gain;
      const base = Math.max(fromBase, toBase, 1);
      const curve = normalizeFadeCurve(options?.curve ?? transitions.curve);
      const gains = crossfadeCurveGains(base, base, amount, curve);
      return {
        fromGain: gains.fromGain,
        toGain: gains.toGain,
        from: fromChannel,
        to: toChannel,
        mix: amount,
        curve,
      };
    },
    updateMeter(channel, input = {}) {
      if (!meters[channel]) return null;
      const meter = meters[channel];
      if (finite(input.peak)) meter.peak = Math.max(0, input.peak);
      if (finite(input.rms)) meter.rms = Math.max(0, input.rms);
      const clippedNow = meter.peak >= CLIPPING_THRESHOLD;
      if (clippedNow) {
        meter.clipped = true;
        meter.clippedCount += 1;
        if (finite(input.at)) meter.lastClippedAt = input.at;
        // If the summed master would clip as a result, record that too.
        const master = masterMeter();
        if (master.clippedNow) {
          masterClip.clipped = true;
          masterClip.clippedCount += 1;
          if (finite(input.at)) masterClip.lastClippedAt = input.at;
        }
      } else if (finite(input.at)) {
        const master = masterMeter();
        if (master.clippedNow) {
          masterClip.clipped = true;
          masterClip.clippedCount += 1;
          masterClip.lastClippedAt = input.at;
        }
      }
      emit();
      return { ...meter };
    },
    resetMeter(channel) {
      if (channel && meters[channel]) {
        meters[channel] = { peak: 0, rms: 0, clipped: false, clippedCount: 0, lastClippedAt: null };
        emit();
        return true;
      }
      if (!channel) {
        for (const name of AUDIO_CHANNELS) meters[name] = { peak: 0, rms: 0, clipped: false, clippedCount: 0, lastClippedAt: null };
        masterClip = { clipped: false, clippedCount: 0, lastClippedAt: null };
        emit();
        return true;
      }
      return false;
    },
    meter(channel) {
      return channel ? (meters[channel] ? { ...meters[channel] } : null) : snapshot().meters;
    },
    snapshot,
    effectiveGains,
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    toPreset(name = 'Custom') {
      const presetChannels = {};
      for (const channel of AUDIO_CHANNELS) {
        presetChannels[channel] = {
          gain: channels[channel].gain,
          muted: channels[channel].muted,
          solo: channels[channel].solo,
        };
      }
      return normalizeMixerPreset({
        name,
        master: { gain: masterGainValue, muted: masterMuted },
        channels: presetChannels,
        ducking: duckingConfig,
        transitions,
      });
    },
    applyPreset(preset) {
      const next = normalizeMixerPreset(preset);
      masterGainValue = next.master.gain;
      masterMuted = next.master.muted;
      for (const channel of AUDIO_CHANNELS) {
        channels[channel].gain = next.channels[channel].gain;
        channels[channel].muted = next.channels[channel].muted;
        channels[channel].solo = next.channels[channel].solo;
      }
      duckingConfig = { ...next.ducking };
      transitions = { ...next.transitions };
      envelope.configure(duckingConfig);
      envelope.reset();
      musicDuck.active = false;
      musicDuck.amount = 0;
      musicDuck.depth = duckingConfig.depth;
      duckingState = { active: false, amount: 0, gain: 1, speech: false, mode: 'idle' };
      emit();
      return snapshot();
    },
  };
}

export function normalizeMixerPreset(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const rawChannels = source.channels && typeof source.channels === 'object' ? source.channels : {};
  const channels = {};
  for (const channel of AUDIO_CHANNELS) {
    channels[channel] = {
      gain: clampNumber(rawChannels?.[channel]?.gain, 1, 0, 1),
      muted: rawChannels?.[channel]?.muted === true,
      solo: rawChannels?.[channel]?.solo === true,
    };
  }
  return {
    version: 1,
    name: typeof source.name === 'string' && source.name.trim() ? source.name.trim().slice(0, 80) : 'Custom',
    master: {
      gain: clampNumber(source.master?.gain, 1, 0, 1),
      muted: source.master?.muted === true,
    },
    channels,
    ducking: normalizeDuckingConfig(source.ducking ?? {}),
    transitions: normalizeTransitionConfig(source.transitions ?? {}),
  };
}

export function createAudioMixGraph(audioContext, plan = createChannelMixPlan()) {
  if (!audioContext || typeof audioContext.createGain !== 'function') {
    return {
      available: false,
      plan,
      channel() {
        return null;
      },
      master: () => null,
      apply() {
        return null;
      },
      connect() {
        return null;
      },
      disconnect() {},
      sampleMeters() {
        return null;
      },
    };
  }
  const master = audioContext.createGain();
  master.gain.value = plan.masterGain();
  if (audioContext.destination) master.connect(audioContext.destination);
  const nodes = new Map();
  const analysers = new Map();
  const meterBuffers = new Map();
  const canAnalyse = typeof audioContext.createAnalyser === 'function';

  function makeAnalyser(channelName) {
    if (!canAnalyse) return null;
    if (analysers.has(channelName)) return analysers.get(channelName);
    try {
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 1024;
      analysers.set(channelName, analyser);
      meterBuffers.set(channelName, new Float32Array(analyser.fftSize));
      return analyser;
    } catch {
      return null;
    }
  }

  function channel(name) {
    if (!AUDIO_CHANNELS.includes(name)) return null;
    if (!nodes.has(name)) {
      const node = audioContext.createGain();
      node.gain.value = plan.effectiveGains()[name];
      const analyser = makeAnalyser(name);
      if (analyser && typeof node.connect === 'function') node.connect(analyser);
      node.connect(master);
      nodes.set(name, node);
    }
    return nodes.get(name);
  }

  function apply() {
    const gains = plan.effectiveGains();
    for (const [name, node] of nodes) node.gain.value = gains[name] ?? 0;
    master.gain.value = plan.masterGain();
    return gains;
  }

  function sampleMeters() {
    if (!canAnalyse) return null;
    const output = {};
    let measured = false;
    for (const channelName of AUDIO_CHANNELS) {
      const analyser = analysers.get(channelName);
      const buffer = meterBuffers.get(channelName);
      if (!analyser || !buffer) {
        output[channelName] = null;
        continue;
      }
      try {
        if (typeof analyser.getFloatTimeDomainData === 'function') {
          analyser.getFloatTimeDomainData(buffer);
        } else if (typeof analyser.getByteTimeDomainData === 'function') {
          const bytes = new Uint8Array(analyser.fftSize);
          analyser.getByteTimeDomainData(bytes);
          for (let index = 0; index < bytes.length; index += 1) buffer[index] = (bytes[index] - 128) / 128;
        } else {
          output[channelName] = null;
          continue;
        }
        let peak = 0;
        let sumSquares = 0;
        for (let index = 0; index < buffer.length; index += 1) {
          const abs = Math.abs(buffer[index]);
          if (abs > peak) peak = abs;
          sumSquares += buffer[index] * buffer[index];
        }
        const rms = Math.sqrt(sumSquares / buffer.length);
        plan.updateMeter(channelName, { peak, rms });
        output[channelName] = { peak, rms };
        measured = true;
      } catch {
        output[channelName] = null;
      }
    }
    return measured ? output : null;
  }

  return {
    available: true,
    plan,
    channel,
    master: () => master,
    apply,
    connect(source, name = 'voice') {
      const target = channel(name);
      if (!target || !source || typeof source.connect !== 'function') return null;
      source.connect(target);
      apply();
      return target;
    },
    sampleMeters,
    disconnect() {
      for (const node of nodes.values()) {
        try {
          node.disconnect();
        } catch {
          // Already disconnected.
        }
      }
      nodes.clear();
      for (const analyser of analysers.values()) {
        try {
          analyser.disconnect();
        } catch {
          // Already disconnected.
        }
      }
      analysers.clear();
      try {
        master.disconnect();
      } catch {
        // Already disconnected.
      }
    },
  };
}
