// Shared browser player for GPT-Live speech output routing.
//
// Output ownership is explicit on the server (director vs stage). Each page
// constructs a player with its own owner and ignores frames for any other role.
// Playback is gated by live presentation safety (STOP, mute, blackout/private)
// and cancelled on interrupt, owner/session change, stream loss or late frames.

export function liveSpeechAllowedState(state) {
  if (!state || typeof state !== 'object') return false;
  if (state.stopped === true || state.muted === true) return false;
  return ['slides', 'discuss', 'explore', 'break', 'demo', 'eli'].includes(state.mode ?? '');
}

function decodeBase64Pcm16(chunks) {
  const buffers = [];
  let totalSamples = 0;
  for (const chunk of chunks) {
    if (typeof chunk !== 'string' || !chunk) continue;
    const binary = atob(chunk);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    const sampleBytes = bytes.length - (bytes.length % 2);
    if (sampleBytes <= 0) continue;
    const samples = new Int16Array(bytes.buffer, 0, sampleBytes / 2);
    buffers.push(samples);
    totalSamples += samples.length;
  }
  if (totalSamples === 0) return null;
  const output = new Float32Array(totalSamples);
  let offset = 0;
  for (const samples of buffers) {
    for (let index = 0; index < samples.length; index += 1) output[offset + index] = samples[index] / 32768;
    offset += samples.length;
  }
  return output;
}

export function createLiveSpeechPlayer(options = {}) {
  const owner = options.owner === 'director' || options.owner === 'stage' ? options.owner : null;
  let allowed = false;
  let context = options.audioContext ?? null;
  let current = null;
  let playing = null;
  const stats = {
    started: 0,
    played: 0,
    blocked: 0,
    cancelled: 0,
    stopped: 0,
    ignoredLate: 0,
    lastReason: '',
    lastUtteranceId: null,
    lastTranscript: '',
    lastChunks: 0,
  };

  function getContext() {
    if (context) return context;
    const Ctor = typeof globalThis !== 'undefined' ? (globalThis.AudioContext || globalThis.webkitAudioContext) : null;
    if (!Ctor) return null;
    try {
      context = new Ctor();
    } catch {
      context = null;
    }
    return context;
  }

  function arm() {
    const ctx = getContext();
    if (ctx && typeof ctx.resume === 'function') {
      try {
        const started = ctx.resume();
        if (started && typeof started.catch === 'function') started.catch(() => {});
      } catch {
        // Autoplay policy may still refuse until a later gesture.
      }
    }
  }

  function stopSource() {
    if (playing) {
      try {
        playing.source.stop();
      } catch {
        // already stopped
      }
      playing = null;
    }
  }

  function cancelCurrent(reason) {
    const had = Boolean(current || playing);
    current = null;
    stopSource();
    if (had) {
      stats.cancelled += 1;
      stats.lastReason = reason;
    }
    return had;
  }

  function playChunks(utteranceId, chunks, rate, transcript) {
    const ctx = getContext();
    if (!ctx) {
      stats.blocked += 1;
      stats.lastReason = 'no-audio-context';
      return false;
    }
    const samples = decodeBase64Pcm16(chunks);
    if (!samples) {
      stats.blocked += 1;
      stats.lastReason = 'empty-audio';
      return false;
    }
    try {
      const audioBuffer = ctx.createBuffer(1, samples.length, rate);
      const channel = audioBuffer.getChannelData(0);
      channel.set(samples);
      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(ctx.destination);
      source.onended = () => {
        if (playing && playing.utteranceId === utteranceId) playing = null;
      };
      source.start();
      playing = { utteranceId, source };
      stats.played += 1;
      stats.lastUtteranceId = utteranceId;
      stats.lastTranscript = typeof transcript === 'string' ? transcript : '';
      stats.lastChunks = chunks.length;
      stats.lastReason = '';
      return true;
    } catch {
      stats.blocked += 1;
      stats.lastReason = 'playback-failed';
      return false;
    }
  }

  function handleEvent(payload) {
    if (!payload || typeof payload !== 'object') return;
    if (owner && payload.owner !== owner) {
      stats.ignoredLate += 1;
      stats.lastReason = 'wrong-owner';
      return;
    }
    const action = payload.action;
    if (action === 'start') {
      if (!allowed) {
        stats.blocked += 1;
        stats.lastReason = 'safety';
        return;
      }
      if (current || playing) stopSource();
      stats.started += 1;
      current = {
        utteranceId: String(payload.utteranceId ?? ''),
        owner: payload.owner ?? null,
        sessionGeneration: Number.isInteger(payload.sessionGeneration) ? payload.sessionGeneration : 0,
        format: payload.format === 'audio/pcm' ? 'audio/pcm' : 'audio/pcm',
        rate: Number.isFinite(payload.rate) && payload.rate > 0 ? payload.rate : 24000,
        chunkCount: Number.isInteger(payload.chunkCount) ? payload.chunkCount : 0,
        chunks: new Map(),
        ended: false,
        transcript: typeof payload.transcript === 'string' ? payload.transcript : '',
      };
      if (!current.utteranceId) current = null;
      return;
    }
    if (action === 'chunk') {
      if (!allowed) {
        stats.ignoredLate += 1;
        stats.lastReason = 'safety';
        return;
      }
      if (!current || current.ended || current.utteranceId !== payload.utteranceId) {
        stats.ignoredLate += 1;
        stats.lastReason = 'late-chunk';
        return;
      }
      const seq = payload.seq;
      if (!Number.isInteger(seq) || seq < 0 || seq >= 400 || typeof payload.data !== 'string' || current.chunks.has(seq)) {
        stats.ignoredLate += 1;
        stats.lastReason = 'invalid-or-duplicate-chunk';
        return;
      }
      current.chunks.set(seq, payload.data);
      return;
    }
    if (action === 'end') {
      if (!allowed) {
        if (current && current.utteranceId === payload.utteranceId) current = null;
        stats.blocked += 1;
        stats.lastReason = 'safety';
        return;
      }
      if (!current || current.utteranceId !== payload.utteranceId) {
        stats.ignoredLate += 1;
        stats.lastReason = 'late-end';
        return;
      }
      const finished = current;
      finished.ended = true;
      current = null;
      const ordered = [...finished.chunks.entries()].sort((left, right) => left[0] - right[0]).map((entry) => entry[1]);
      if (ordered.length === 0) {
        stats.blocked += 1;
        stats.lastReason = 'no-chunks';
        return;
      }
      if (typeof payload.transcript === 'string' && payload.transcript) finished.transcript = payload.transcript;
      playChunks(finished.utteranceId, ordered, finished.rate, finished.transcript);
      return;
    }
    if (action === 'cancel') {
      const id = typeof payload.utteranceId === 'string' ? payload.utteranceId : null;
      if (!id) {
        cancelCurrent(typeof payload.reason === 'string' ? payload.reason : 'cancelled');
        return;
      }
      const matchesCurrent = current && current.utteranceId === id;
      const matchesPlaying = playing && playing.utteranceId === id;
      if (matchesCurrent) current = null;
      if (matchesPlaying) stopSource();
      if (matchesCurrent || matchesPlaying) {
        stats.cancelled += 1;
        stats.lastReason = typeof payload.reason === 'string' ? payload.reason : 'cancelled';
      } else {
        stats.ignoredLate += 1;
        stats.lastReason = 'late-cancel';
      }
      return;
    }
  }

  function setAllowed(next) {
    allowed = Boolean(next);
    if (!allowed && (current || playing)) cancelCurrent('safety');
  }

  function stop(reason = 'stopped') {
    const had = Boolean(current || playing);
    current = null;
    stopSource();
    if (had) {
      stats.stopped += 1;
      stats.lastReason = reason;
    }
  }

  return {
    owner,
    arm,
    handleEvent,
    setAllowed,
    stop,
    cancel: cancelCurrent,
    setAllowedForTest: setAllowed,
    stats: () => ({
      ...stats,
      allowed,
      activeUtteranceId: current ? current.utteranceId : null,
      playingUtteranceId: playing ? playing.utteranceId : null,
    }),
  };
}
