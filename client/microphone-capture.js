// Production Director microphone capture.
//
// The standalone voice bench proves getUserMedia constraints and device
// permission handling. The production conversation uses the server-side
// GPT-Live WebSocket, so this module captures locally, downsamples to 24 kHz
// mono PCM16, runs deterministic energy VAD and sends bounded packets to the
// director route. It never monitors microphone audio to the speakers, never
// opens automatically and never restarts after stop, STOP or disconnect.

import { resampleFloat32 } from './audio-engine.js';

export const MIC_INPUT_SAMPLE_RATE = 24000;
export const MIC_INPUT_CHANNELS = 1;

export function classifyMicrophoneError(error) {
  const name = error?.name ?? '';
  const rawMessage = typeof error?.message === 'string' ? error.message : String(error ?? 'Microphone error');
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return {
      code: name === 'SecurityError' ? 'insecure' : 'denied',
      message: name === 'SecurityError'
        ? 'Microphone access requires a secure context (HTTPS or localhost).'
        : 'Microphone permission was denied. Allow microphone access in the browser site settings and try again.',
    };
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return { code: 'not-found', message: 'No microphone was found.' };
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return { code: 'busy', message: 'The microphone is busy or could not be opened by the operating system.' };
  }
  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return { code: 'overconstrained', message: 'The selected microphone does not satisfy the requested audio constraints.' };
  }
  if (name === 'AbortError') {
    return { code: 'aborted', message: 'The microphone request was aborted.' };
  }
  if (name === 'TypeError') {
    return { code: 'unsupported', message: 'This browser cannot request a microphone with the requested constraints.' };
  }
  return { code: 'error', message: rawMessage.slice(0, 160) || 'Microphone request failed.' };
}

export function microphoneConstraints(input = {}) {
  const deviceId = typeof input.deviceId === 'string' && input.deviceId ? input.deviceId : null;
  const audio = {
    echoCancellation: input.echoCancellation !== false,
    noiseSuppression: input.noiseSuppression !== false,
    autoGainControl: input.autoGainControl !== false,
    channelCount: { ideal: MIC_INPUT_CHANNELS },
    sampleRate: { ideal: MIC_INPUT_SAMPLE_RATE },
  };
  if (deviceId) audio.deviceId = { exact: deviceId };
  return { audio };
}

export function resampleToInputRate(samples, inputRate, outputRate = MIC_INPUT_SAMPLE_RATE) {
  if (!samples || samples.length === 0) return new Float32Array(0);
  if (!Number.isFinite(inputRate) || inputRate <= 0) return Float32Array.from(samples);
  if (inputRate === outputRate) return Float32Array.from(samples);
  return resampleFloat32(samples, inputRate, outputRate);
}

export function computeInputLevels(samples) {
  if (!samples || samples.length === 0) return { peak: 0, rms: 0, clippedSamples: 0, clipping: false };
  let peak = 0;
  let sumSquares = 0;
  let clippedSamples = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const value = samples[index];
    const abs = Math.abs(value);
    if (abs > peak) peak = abs;
    if (abs >= 0.999) clippedSamples += 1;
    sumSquares += value * value;
  }
  return {
    peak: Math.round(peak * 1_000_000) / 1_000_000,
    rms: Math.round(Math.sqrt(sumSquares / samples.length) * 1_000_000) / 1_000_000,
    clippedSamples,
    clipping: clippedSamples > 0,
  };
}

function base64EncodeBytes(bytes) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let output = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const b0 = bytes[index];
    const b1 = index + 1 < bytes.length ? bytes[index + 1] : 0;
    const b2 = index + 2 < bytes.length ? bytes[index + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    output += alphabet[(triple >> 18) & 63];
    output += alphabet[(triple >> 12) & 63];
    output += index + 1 < bytes.length ? alphabet[(triple >> 6) & 63] : '=';
    output += index + 2 < bytes.length ? alphabet[triple & 63] : '=';
  }
  return output;
}

export function encodePcm16Base64(samples, gain = 1) {
  if (!samples || samples.length === 0) return '';
  const safeGain = Number.isFinite(gain) ? Math.min(2, Math.max(0, gain)) : 1;
  const bytes = new Uint8Array(samples.length * 2);
  for (let index = 0; index < samples.length; index += 1) {
    const scaled = Math.max(-1, Math.min(1, samples[index] * safeGain));
    const int16 = Math.round(scaled * 32767);
    bytes[index * 2] = int16 & 0xff;
    bytes[index * 2 + 1] = (int16 >> 8) & 0xff;
  }
  return base64EncodeBytes(bytes);
}

export function dbToLinear(db) {
  return Number.isFinite(db) ? 10 ** (db / 20) : 0;
}

export function linearToDb(value) {
  return Number.isFinite(value) && value > 0 ? 20 * Math.log10(value) : -Infinity;
}

export function createInputVad(options = {}) {
  const startThreshold = dbToLinear(Number.isFinite(options.thresholdDb) ? options.thresholdDb : -45);
  const releaseThreshold = dbToLinear(Number.isFinite(options.releaseDb) ? options.releaseDb : -52);
  const attackMs = Number.isFinite(options.attackMs) ? Math.max(0, options.attackMs) : 40;
  const releaseMs = Number.isFinite(options.releaseMs) ? Math.max(0, options.releaseMs) : 350;
  const now = options.now ?? (() => Date.now());
  let speaking = false;
  let aboveMs = 0;
  let belowMs = 0;
  let speechStarts = 0;
  let speechEnds = 0;
  let lastEvent = null;
  let lastEventAt = null;

  function process(input = {}) {
    const rms = Number.isFinite(input.rms) ? Math.max(0, input.rms) : 0;
    const durationMs = Number.isFinite(input.durationMs) ? Math.max(0, input.durationMs) : 0;
    const at = Number.isFinite(input.at) ? input.at : now();
    const loud = rms >= startThreshold;
    const sustaining = rms >= releaseThreshold;
    let speechStart = false;
    let speechEnd = false;
    if (!speaking) {
      if (loud) aboveMs += durationMs;
      else aboveMs = 0;
      if (loud && aboveMs >= attackMs) {
        speaking = true;
        speechStart = true;
        speechStarts += 1;
        lastEvent = 'speech-start';
        lastEventAt = at;
        belowMs = 0;
      }
    } else if (sustaining) {
      belowMs = 0;
    } else {
      belowMs += durationMs;
      if (belowMs >= releaseMs) {
        speaking = false;
        speechEnd = true;
        speechEnds += 1;
        lastEvent = 'speech-end';
        lastEventAt = at;
        aboveMs = 0;
      }
    }
    const level = linearToDb(rms);
    return {
      speech: speaking,
      speechStart,
      speechEnd,
      levelDb: Number.isFinite(level) ? Math.round(level * 100) / 100 : null,
      rms,
      at,
    };
  }

  return {
    process,
    active: () => speaking,
    stats: () => ({ active: speaking, speechStarts, speechEnds, lastEvent, lastEventAt }),
    reset() {
      speaking = false;
      aboveMs = 0;
      belowMs = 0;
      speechStarts = 0;
      speechEnds = 0;
      lastEvent = null;
      lastEventAt = null;
    },
  };
}

function defaultWaveform(samples, points = 64) {
  if (!samples || samples.length === 0) return [];
  const output = new Array(points).fill(0);
  const step = Math.max(1, Math.floor(samples.length / points));
  for (let point = 0; point < points; point += 1) {
    const start = point * step;
    let peak = 0;
    for (let index = start; index < Math.min(samples.length, start + step); index += 1) {
      const value = Math.abs(samples[index]);
      if (value > peak) peak = value;
    }
    output[point] = Math.round(peak * 1000) / 1000;
  }
  return output;
}

export function createMicrophoneCapture(options = {}) {
  const nav = options.navigator ?? (typeof navigator !== 'undefined' ? navigator : null);
  const AudioContextCtor = options.AudioContext
    ?? (typeof globalThis !== 'undefined' ? globalThis.AudioContext || globalThis.webkitAudioContext : null);
  const AudioWorkletNodeCtor = options.AudioWorkletNode
    ?? (typeof globalThis !== 'undefined' ? globalThis.AudioWorkletNode : null);
  const fetchImpl = options.fetchImpl ?? (typeof fetch !== 'undefined' ? fetch.bind(globalThis) : null);
  const now = options.now ?? (() => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()));
  const secureContext = options.secureContext ?? (typeof globalThis !== 'undefined' ? globalThis.isSecureContext !== false : true);
  const packetMs = Number.isFinite(options.packetMs) ? Math.max(20, Math.min(400, options.packetMs)) : 80;
  const workletUrl = typeof options.workletUrl === 'string' && options.workletUrl ? options.workletUrl : '/pcm-capture.worklet.js';
  const workletProcessor = typeof options.workletProcessor === 'string' ? options.workletProcessor : 'stagemind-pcm-capture';
  const maxQueuedPackets = Number.isFinite(options.maxQueuedPackets) ? Math.max(1, options.maxQueuedPackets) : 16;
  const vad = options.vad ?? createInputVad({ now });
  const onState = typeof options.onState === 'function' ? options.onState : null;
  const onLevels = typeof options.onLevels === 'function' ? options.onLevels : null;
  const onVad = typeof options.onVad === 'function' ? options.onVad : null;
  const onPacketResponse = typeof options.onPacketResponse === 'function' ? options.onPacketResponse : null;
  const onStopRequired = typeof options.onStopRequired === 'function' ? options.onStopRequired : null;

  let stream = null;
  let track = null;
  let audioContext = null;
  let sourceNode = null;
  let captureNode = null;
  let silentGain = null;
  let processNode = null;
  let stopping = false;
  let sequence = 0;
  let packetBuffer = [];
  let packetFrames = 0;
  let pendingPackets = [];
  let pumpingPackets = false;
  let deviceChangeHandler = null;
  const intervals = [];

  const state = {
    supported: Boolean(nav?.mediaDevices?.getUserMedia && AudioContextCtor),
    secure: Boolean(secureContext),
    permission: 'unknown',
    devices: [],
    deviceId: null,
    deviceLabel: null,
    active: false,
    capturing: false,
    transmitting: false,
    muted: false,
    mode: 'hands-free',
    pushToTalk: false,
    gain: 1,
    sampleRate: MIC_INPUT_SAMPLE_RATE,
    channels: MIC_INPUT_CHANNELS,
    channelCount: MIC_INPUT_CHANNELS,
    browserSampleRate: null,
    trackSampleRate: null,
    trackChannelCount: null,
    echoCancellation: null,
    noiseSuppression: null,
    autoGainControl: null,
    contextState: null,
    contextSampleRate: null,
    rms: 0,
    peak: 0,
    clipping: false,
    clippedSamples: 0,
    waveform: [],
    vadActive: false,
    speaking: false,
    chunksSent: 0,
    bytesSent: 0,
    packetsDropped: 0,
    lastPacketAt: null,
    lastIntervalMs: null,
    averageIntervalMs: null,
    minIntervalMs: null,
    maxIntervalMs: null,
    lastError: '',
    errorCode: '',
    stoppedReason: '',
    captureId: null,
    startedAt: null,
    vad: { active: false, speechStarts: 0, speechEnds: 0, lastEvent: null, lastEventAt: null },
  };

  function snapshot() {
    return {
      ...state,
      devices: state.devices.map((device) => ({ ...device })),
      waveform: state.waveform ? [...state.waveform] : [],
      vad: { ...state.vad },
    };
  }

  function notifyState() {
    if (onState) {
      try {
        onState(snapshot());
      } catch {
        // A UI callback must not break capture state.
      }
    }
  }

  function update(partial, notify = true) {
    Object.assign(state, partial);
    if (notify) notifyState();
  }

  function transmitAllowed() {
    return Boolean(state.active && state.captureId && !state.muted && (state.mode === 'hands-free' || state.pushToTalk));
  }

  function refreshTransmitting(notify = true) {
    const next = transmitAllowed();
    if (state.transmitting !== next) update({ transmitting: next }, notify);
  }

  async function refreshPermission() {
    try {
      const permissions = nav?.permissions;
      if (!permissions?.query) return state.permission;
      const status = await permissions.query({ name: 'microphone' });
      const next = status?.state === 'granted' || status?.state === 'denied' || status?.state === 'prompt' ? status.state : 'unknown';
      update({ permission: next });
      return next;
    } catch {
      return state.permission;
    }
  }

  async function listDevices() {
    try {
      const devices = await nav?.mediaDevices?.enumerateDevices?.();
      if (!Array.isArray(devices)) return [];
      const inputs = devices
        .filter((device) => device.kind === 'audioinput')
        .map((device, index) => ({
          deviceId: typeof device.deviceId === 'string' ? device.deviceId : '',
          label: typeof device.label === 'string' && device.label.trim() ? device.label.trim().slice(0, 80) : `Microphone ${index + 1}`,
          groupId: typeof device.groupId === 'string' ? device.groupId : '',
        }));
      update({ devices: inputs }, false);
      return inputs;
    } catch {
      return [];
    }
  }

  function onDeviceChange() {
    void listDevices().then((devices) => {
      if (!state.active) {
        notifyState();
        return;
      }
      const activeId = state.deviceId;
      if (activeId && !devices.some((device) => device.deviceId === activeId)) {
        stop('device-disconnected');
        return;
      }
      notifyState();
    });
  }

  function detachTrackEvents() {
    if (track && track.__stagemindEnded) {
      try {
        track.removeEventListener?.('ended', track.__stagemindEnded);
      } catch {
        // ignore
      }
      track.__stagemindEnded = null;
    }
  }

  function attachDeviceEvents() {
    if (deviceChangeHandler) return;
    deviceChangeHandler = onDeviceChange;
    try {
      nav?.mediaDevices?.addEventListener?.('devicechange', deviceChangeHandler);
    } catch {
      // Optional API.
    }
  }

  function applyGain(samples) {
    if (state.gain === 1) return samples;
    const output = new Float32Array(samples.length);
    for (let index = 0; index < samples.length; index += 1) {
      output[index] = samples[index] * state.gain;
    }
    return output;
  }

  async function sendPacket(packet, seq) {
    if (!fetchImpl) {
      update({ lastError: 'HTTP transport is unavailable.', errorCode: 'transport' });
      return;
    }
    const captureId = state.captureId;
    try {
      const response = await fetchImpl('/api/live-canvas/conversation/audio-input', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          chunk: packet.base64,
          seq,
          captureId,
          sampleRate: MIC_INPUT_SAMPLE_RATE,
          channels: MIC_INPUT_CHANNELS,
        }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || body?.ok === false) {
        const code = typeof body?.code === 'string' ? body.code : `http_${response.status}`;
        const error = typeof body?.error === 'string' ? body.error : `Microphone packet refused (${response.status}).`;
        update({ lastError: error.slice(0, 160), errorCode: code });
        if (onPacketResponse) {
          try {
            onPacketResponse({ ok: false, code, error });
          } catch {
            // ignore
          }
        }
        if (code === 'safety' || code === 'session.not_connected' || code === 'microphone.inactive' || code === 'microphone.stale_capture' || code === 'microphone.duplicate') {
          if (onStopRequired) {
            try {
              onStopRequired({ code, error });
            } catch {
              // ignore
            }
          }
          stop(code);
        }
        return;
      }
      const at = now();
      const interval = state.lastPacketAt === null ? null : Math.max(0, at - state.lastPacketAt);
      if (interval !== null) {
        intervals.push(interval);
        if (intervals.length > 64) intervals.splice(0, intervals.length - 64);
      }
      const average = intervals.length > 0 ? intervals.reduce((sum, value) => sum + value, 0) / intervals.length : null;
      update({
        chunksSent: state.chunksSent + 1,
        bytesSent: state.bytesSent + packet.bytes,
        lastPacketAt: at,
        lastIntervalMs: interval,
        averageIntervalMs: average === null ? null : Math.round(average * 1000) / 1000,
        minIntervalMs: intervals.length > 0 ? Math.min(...intervals) : null,
        maxIntervalMs: intervals.length > 0 ? Math.max(...intervals) : null,
      }, false);
      if (onPacketResponse) {
        try {
          onPacketResponse(body);
        } catch {
          // ignore
        }
      }
    } catch (error) {
      update({ lastError: String(error?.message ?? error).slice(0, 160), errorCode: 'network' });
      if (onPacketResponse) {
        try {
          onPacketResponse({ ok: false, code: 'network', error: state.lastError });
        } catch {
          // ignore
        }
      }
    }
  }

  async function pumpPackets() {
    if (pumpingPackets) return;
    pumpingPackets = true;
    try {
      while (pendingPackets.length > 0) {
        const entry = pendingPackets.shift();
        if (!entry) break;
        if (!state.active || !state.captureId) break;
        await sendPacket(entry, entry.seq);
      }
    } finally {
      pumpingPackets = false;
    }
  }

  function enqueuePacket(packet) {
    const seq = sequence;
    sequence += 1;
    if (pendingPackets.length >= maxQueuedPackets) {
      pendingPackets.shift();
      update({ packetsDropped: state.packetsDropped + 1 }, false);
    }
    pendingPackets.push({ ...packet, seq });
    void pumpPackets();
  }

  function handleFrame(rawSamples, sourceRate) {
    if (!state.active || !rawSamples || rawSamples.length === 0) return;
    const inputRate = Number.isFinite(sourceRate) && sourceRate > 0 ? sourceRate : (audioContext?.sampleRate ?? MIC_INPUT_SAMPLE_RATE);
    const resampled = resampleToInputRate(rawSamples, inputRate, MIC_INPUT_SAMPLE_RATE);
    if (resampled.length === 0) return;
    const rawLevels = computeInputLevels(resampled);
    const gained = applyGain(resampled);
    const levels = computeInputLevels(gained);
    const durationMs = (resampled.length / MIC_INPUT_SAMPLE_RATE) * 1000;
    const at = now();
    const vadResult = vad.process({ rms: rawLevels.rms, durationMs, at });
    const vadStats = vad.stats();
    update({
      browserSampleRate: inputRate,
      rms: levels.rms,
      peak: levels.peak,
      clipping: levels.clipping || state.clipping,
      clippedSamples: state.clippedSamples + levels.clippedSamples,
      waveform: defaultWaveform(gained, 64),
      vadActive: vadStats.active,
      speaking: vadStats.active,
      vad: vadStats,
    }, false);
    if (onLevels) {
      try {
        onLevels({ peak: levels.peak, rms: levels.rms, clipping: levels.clipping, waveform: state.waveform, vadActive: vadStats.active, durationMs });
      } catch {
        // ignore
      }
    }
    if (onVad && (vadResult.speechStart || vadResult.speechEnd)) {
      try {
        onVad(vadResult);
      } catch {
        // ignore
      }
    }
    if (state.vad.lastEvent !== vadStats.lastEvent || (vadResult.speechStart || vadResult.speechEnd)) {
      notifyState();
    }
    if (!transmitAllowed()) return;
    packetBuffer.push(gained);
    packetFrames += gained.length;
    const packetFramesTarget = Math.max(1, Math.round((packetMs / 1000) * MIC_INPUT_SAMPLE_RATE));
    while (packetFrames >= packetFramesTarget) {
      const packetSamples = new Float32Array(packetFramesTarget);
      let offset = 0;
      while (offset < packetFramesTarget && packetBuffer.length > 0) {
        const chunk = packetBuffer[0];
        const take = Math.min(chunk.length, packetFramesTarget - offset);
        packetSamples.set(chunk.subarray(0, take), offset);
        offset += take;
        if (take === chunk.length) packetBuffer.shift();
        else packetBuffer[0] = chunk.subarray(take);
      }
      packetFrames -= packetFramesTarget;
      const base64 = encodePcm16Base64(packetSamples, 1);
      enqueuePacket({ base64, bytes: packetSamples.length * 2, frames: packetSamples.length });
    }
  }

  function attachPipeline(ctx) {
    const source = ctx.createMediaStreamSource(stream);
    sourceNode = source;
    if (ctx.audioWorklet?.addModule && AudioWorkletNodeCtor) {
      return ctx.audioWorklet.addModule(workletUrl).then(() => {
        const node = new AudioWorkletNodeCtor(ctx, workletProcessor, {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [1],
          processorOptions: { frameMs: 40 },
        });
        captureNode = node;
        node.port.onmessage = (event) => {
          const data = event?.data;
          if (!data || data.type !== 'frame') return;
          handleFrame(data.samples, data.sampleRate ?? ctx.sampleRate);
        };
        source.connect(node);
        if (typeof ctx.createGain === 'function') {
          silentGain = ctx.createGain();
          silentGain.gain.value = 0;
          node.connect(silentGain);
          if (ctx.destination) silentGain.connect(ctx.destination);
        }
        return 'worklet';
      }).catch(() => attachScriptProcessor(ctx, source));
    }
    return attachScriptProcessor(ctx, source);
  }

  function attachScriptProcessor(ctx, source) {
    if (typeof ctx.createScriptProcessor === 'function') {
      const node = ctx.createScriptProcessor(2048, 1, 1);
      processNode = node;
      node.onaudioprocess = (event) => {
        const input = event?.inputBuffer?.getChannelData?.(0);
        if (input) handleFrame(input, ctx.sampleRate);
      };
      source.connect(node);
      if (typeof ctx.createGain === 'function') {
        silentGain = ctx.createGain();
        silentGain.gain.value = 0;
        node.connect(silentGain);
        if (ctx.destination) silentGain.connect(ctx.destination);
      }
      return Promise.resolve('script-processor');
    }
    return Promise.resolve('unavailable');
  }

  async function enable(config = {}) {
    if (state.active) {
      return { ok: false, code: 'duplicate', error: 'Microphone capture is already active.', state: snapshot() };
    }
    if (!state.secure) {
      const error = 'Microphone access requires a secure context (HTTPS or localhost).';
      update({ permission: 'unavailable', lastError: error, errorCode: 'insecure' });
      return { ok: false, code: 'insecure', error, state: snapshot() };
    }
    if (!nav?.mediaDevices?.getUserMedia || !AudioContextCtor) {
      const error = 'This browser cannot capture microphone audio for the production conversation.';
      update({ permission: 'unavailable', lastError: error, errorCode: 'unsupported' });
      return { ok: false, code: 'unsupported', error, state: snapshot() };
    }
    stopping = false;
    const requestedDeviceId = typeof config.deviceId === 'string' && config.deviceId ? config.deviceId : null;
    const mode = config.mode === 'push-to-talk' ? 'push-to-talk' : 'hands-free';
    const gain = Number.isFinite(config.gain) ? Math.min(2, Math.max(0, config.gain)) : state.gain;
    update({
      mode,
      gain,
      muted: config.muted === true,
      pushToTalk: false,
      captureId: null,
      lastError: '',
      errorCode: '',
      stoppedReason: '',
      clipping: false,
      clippedSamples: 0,
      rms: 0,
      peak: 0,
      waveform: [],
      chunksSent: 0,
      bytesSent: 0,
      packetsDropped: 0,
      lastPacketAt: null,
      lastIntervalMs: null,
      averageIntervalMs: null,
      minIntervalMs: null,
      maxIntervalMs: null,
      vad: { active: false, speechStarts: 0, speechEnds: 0, lastEvent: null, lastEventAt: null },
      permission: 'prompt',
    });
    attachDeviceEvents();
    let captured = null;
    try {
      const constraints = microphoneConstraints({
        ...(requestedDeviceId ? { deviceId: requestedDeviceId } : {}),
        echoCancellation: config.echoCancellation !== false,
        noiseSuppression: config.noiseSuppression !== false,
        autoGainControl: config.autoGainControl !== false,
      });
      captured = await nav.mediaDevices.getUserMedia(constraints);
    } catch (error) {
      let classified = classifyMicrophoneError(error);
      if (classified.code === 'overconstrained' && requestedDeviceId) {
        try {
          captured = await nav.mediaDevices.getUserMedia(microphoneConstraints({
            echoCancellation: config.echoCancellation !== false,
            noiseSuppression: config.noiseSuppression !== false,
            autoGainControl: config.autoGainControl !== false,
          }));
        } catch (retryError) {
          classified = classifyMicrophoneError(retryError);
        }
      }
      if (!captured) {
        update({
          permission: classified.code === 'denied' ? 'denied' : state.permission,
          lastError: classified.message,
          errorCode: classified.code,
          active: false,
          capturing: false,
          transmitting: false,
        });
        return { ok: false, ...classified, error: classified.message, state: snapshot() };
      }
    }
    stream = captured;
    track = stream.getAudioTracks?.()[0] ?? null;
    if (!track) {
      const error = 'No audio track was returned by the microphone.';
      try { stream.getTracks?.().forEach((entry) => entry.stop()); } catch { /* ignore */ }
      stream = null;
      update({ lastError: error, errorCode: 'not-found', permission: 'unavailable' });
      return { ok: false, code: 'not-found', error, state: snapshot() };
    }
    const settings = typeof track.getSettings === 'function' ? track.getSettings() : {};
    const resolvedDeviceId = typeof settings.deviceId === 'string' && settings.deviceId ? settings.deviceId : requestedDeviceId;
    const devices = await listDevices();
    const matched = devices.find((device) => device.deviceId === resolvedDeviceId);
    const trackLabel = typeof track.label === 'string' && track.label.trim() ? track.label.trim().slice(0, 80) : null;
    track.__stagemindEnded = () => {
      if (!stopping && state.active) stop('device-disconnected');
    };
    try { track.addEventListener?.('ended', track.__stagemindEnded); } catch { /* ignore */ }

    try {
      audioContext = new AudioContextCtor({ latencyHint: 'interactive' });
      try { await audioContext.resume?.(); } catch { /* browser may require gesture; enable is called from a gesture */ }
      update({
        permission: 'granted',
        deviceId: resolvedDeviceId,
        deviceLabel: matched?.label ?? trackLabel,
        trackSampleRate: Number.isFinite(settings.sampleRate) ? settings.sampleRate : null,
        trackChannelCount: Number.isFinite(settings.channelCount) ? settings.channelCount : (Number.isFinite(settings.channels) ? settings.channels : 1),
        channelCount: Number.isFinite(settings.channelCount) ? settings.channelCount : (Number.isFinite(settings.channels) ? settings.channels : MIC_INPUT_CHANNELS),
        browserSampleRate: Number.isFinite(audioContext.sampleRate) ? audioContext.sampleRate : (Number.isFinite(settings.sampleRate) ? settings.sampleRate : null),
        contextSampleRate: Number.isFinite(audioContext.sampleRate) ? audioContext.sampleRate : null,
        contextState: typeof audioContext.state === 'string' ? audioContext.state : null,
        echoCancellation: typeof settings.echoCancellation === 'boolean' ? settings.echoCancellation : config.echoCancellation !== false,
        noiseSuppression: typeof settings.noiseSuppression === 'boolean' ? settings.noiseSuppression : config.noiseSuppression !== false,
        autoGainControl: typeof settings.autoGainControl === 'boolean' ? settings.autoGainControl : config.autoGainControl !== false,
      }, false);
      const modeUsed = await attachPipeline(audioContext);
      if (modeUsed === 'unavailable') {
        stop('unsupported');
        const error = 'No audio capture pipeline (AudioWorklet or ScriptProcessor) is available.';
        update({ lastError: error, errorCode: 'unsupported', permission: 'unavailable' });
        return { ok: false, code: 'unsupported', error, state: snapshot() };
      }
      update({
        active: true,
        capturing: true,
        transmitting: false,
        startedAt: now(),
        stoppedReason: '',
        contextState: typeof audioContext.state === 'string' ? audioContext.state : state.contextState,
      });
      return { ok: true, state: snapshot(), mode: modeUsed };
    } catch (error) {
      const classified = classifyMicrophoneError(error);
      stop('pipeline-failed');
      update({ lastError: classified.message, errorCode: classified.code });
      return { ok: false, ...classified, error: classified.message, state: snapshot() };
    }
  }

  function beginStreaming(captureId) {
    if (!state.active) return false;
    if (typeof captureId !== 'string' || !captureId) return false;
    sequence = 0;
    pendingPackets = [];
    packetBuffer = [];
    packetFrames = 0;
    update({ captureId, stoppedReason: '', lastError: '', errorCode: '' });
    refreshTransmitting(true);
    return true;
  }

  function setGain(value) {
    const next = Number.isFinite(value) ? Math.min(2, Math.max(0, value)) : 1;
    update({ gain: next });
    return next;
  }

  function setMuted(muted) {
    update({ muted: Boolean(muted) });
    refreshTransmitting(true);
    return state.muted;
  }

  function setMode(mode) {
    const next = mode === 'push-to-talk' ? 'push-to-talk' : 'hands-free';
    if (next === 'hands-free') update({ mode: next, pushToTalk: false });
    else update({ mode: next, pushToTalk: false });
    refreshTransmitting(true);
    return state.mode;
  }

  function setPushToTalk(active) {
    update({ pushToTalk: Boolean(active) });
    refreshTransmitting(true);
    return state.pushToTalk;
  }

  function stop(reason = 'operator') {
    if (stopping) return;
    stopping = true;
    detachTrackEvents();
    try { captureNode?.port?.postMessage?.({ type: 'stop' }); } catch { /* ignore */ }
    if (sourceNode) { try { sourceNode.disconnect(); } catch { /* ignore */ } sourceNode = null; }
    if (captureNode) { try { captureNode.disconnect(); } catch { /* ignore */ } captureNode = null; }
    if (processNode) {
      try { processNode.onaudioprocess = null; } catch { /* ignore */ }
      try { processNode.disconnect(); } catch { /* ignore */ }
      processNode = null;
    }
    if (silentGain) { try { silentGain.disconnect(); } catch { /* ignore */ } silentGain = null; }
    if (stream) {
      try { stream.getTracks?.().forEach((entry) => entry.stop()); } catch { /* ignore */ }
      stream = null;
    }
    track = null;
    if (audioContext) {
      try { void audioContext.close?.()?.catch?.(() => undefined); } catch { /* ignore */ }
      audioContext = null;
    }
    pendingPackets = [];
    packetBuffer = [];
    packetFrames = 0;
    vad.reset();
    update({
      active: false,
      capturing: false,
      transmitting: false,
      captureId: null,
      contextState: null,
      vadActive: false,
      speaking: false,
      rms: 0,
      peak: 0,
      waveform: [],
      stoppedReason: reason,
      vad: vad.stats(),
    });
    stopping = false;
    return snapshot();
  }

  function dispose() {
    if (deviceChangeHandler) {
      try { nav?.mediaDevices?.removeEventListener?.('devicechange', deviceChangeHandler); } catch { /* ignore */ }
      deviceChangeHandler = null;
    }
    stop('dispose');
  }

  function diagnostics() {
    return {
      ...snapshot(),
      echoCancellation: state.echoCancellation,
      noiseSuppression: state.noiseSuppression,
      autoGainControl: state.autoGainControl,
      sampleRate: MIC_INPUT_SAMPLE_RATE,
      channels: MIC_INPUT_CHANNELS,
      browserSampleRate: state.browserSampleRate,
      packetMs,
      interrupts: state.vad,
    };
  }

  return {
    enable,
    beginStreaming,
    listDevices,
    refreshPermission,
    setGain,
    setMuted,
    setMode,
    setPushToTalk,
    stop,
    dispose,
    snapshot,
    diagnostics,
    refreshTransmitting,
    handleFrameForTest: handleFrame,
    state: () => state,
  };
}
