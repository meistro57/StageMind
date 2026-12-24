// Mixing plan for future independent audio channels. Mission 024 does not
// replace narration or music playback; it establishes channel names, gain
// planning and a small Web Audio graph helper that the PCM voice channel and
// Voice Diagnostics Lab can share. Musically complete mixing (effects buses,
// EQ, production workflows) stays out of scope.

export const AUDIO_CHANNELS = ['voice', 'narration', 'music', 'sfx'];

export function createChannelMixPlan(initial = {}) {
  const channels = {};
  for (const channel of AUDIO_CHANNELS) {
    channels[channel] = {
      gain: Number.isFinite(initial?.[channel]?.gain) ? Math.min(1, Math.max(0, initial[channel].gain)) : 1,
      muted: initial?.[channel]?.muted === true,
      solo: initial?.[channel]?.solo === true,
    };
  }
  let masterGain = Number.isFinite(initial?.master?.gain) ? Math.min(1, Math.max(0, initial.master.gain)) : 1;
  let masterMuted = initial?.master?.muted === true;
  const musicDuck = { active: false, depth: 0.25, amount: 1 };

  function effectiveGains() {
    const anySolo = AUDIO_CHANNELS.some((channel) => channels[channel].solo);
    const output = {};
    for (const channel of AUDIO_CHANNELS) {
      const state = channels[channel];
      let gain = state.gain;
      if (state.muted || masterMuted) gain = 0;
      if (anySolo && !state.solo) gain = 0;
      if (channel === 'music' && musicDuck.active) gain *= 1 - (1 - musicDuck.depth) * musicDuck.amount;
      output[channel] = Math.min(1, Math.max(0, gain));
    }
    return output;
  }

  return {
    channels: () => JSON.parse(JSON.stringify(channels)),
    masterGain: () => (masterMuted ? 0 : masterGain),
    setChannelGain(channel, gain) {
      if (!channels[channel] || !Number.isFinite(gain)) return false;
      channels[channel].gain = Math.min(1, Math.max(0, gain));
      return true;
    },
    setMuted(channel, muted) {
      if (!channels[channel]) return false;
      channels[channel].muted = Boolean(muted);
      return true;
    },
    setSolo(channel, solo) {
      if (!channels[channel]) return false;
      channels[channel].solo = Boolean(solo);
      return true;
    },
    setMasterGain(gain) {
      if (!Number.isFinite(gain)) return false;
      masterGain = Math.min(1, Math.max(0, gain));
      return true;
    },
    setMasterMuted(muted) {
      masterMuted = Boolean(muted);
      return true;
    },
    duckMusic(active, options = {}) {
      if (Number.isFinite(options.depth)) musicDuck.depth = Math.min(1, Math.max(0, options.depth));
      if (Number.isFinite(options.amount)) musicDuck.amount = Math.min(1, Math.max(0, options.amount));
      musicDuck.active = Boolean(active);
      return effectiveGains().music;
    },
    crossfade(fromChannel, toChannel, mix) {
      if (!channels[fromChannel] || !channels[toChannel]) return null;
      const amount = Number.isFinite(mix) ? Math.min(1, Math.max(0, mix)) : 0;
      const fromBase = channels[fromChannel].gain;
      const toBase = channels[toChannel].gain;
      const base = Math.max(fromBase, toBase, 1);
      const fromGain = Math.max(0, base * Math.cos((amount * Math.PI) / 2));
      const toGain = Math.max(0, base * Math.sin((amount * Math.PI) / 2));
      return {
        fromGain,
        toGain,
        from: fromChannel,
        to: toChannel,
        mix: amount,
      };
    },
    effectiveGains,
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
    };
  }
  const master = audioContext.createGain();
  master.gain.value = plan.masterGain();
  if (audioContext.destination) master.connect(audioContext.destination);
  const nodes = new Map();

  function channel(name) {
    if (!AUDIO_CHANNELS.includes(name)) return null;
    if (!nodes.has(name)) {
      const node = audioContext.createGain();
      node.gain.value = plan.effectiveGains()[name];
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
    disconnect() {
      for (const node of nodes.values()) {
        try {
          node.disconnect();
        } catch {
          // Already disconnected.
        }
      }
      nodes.clear();
      try {
        master.disconnect();
      } catch {
        // Already disconnected.
      }
    },
  };
}
