// Audio diagnostics shared by the live-speech player, the PCM engine and the
// Director Voice Diagnostics Lab. Values are recorded only from events that
// actually happened in this browser; absent measurements are null rather than
// optimistic zeroes.

const SECRET_KEY_PATTERN = /(authorization|proxy-authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|token|secret|password|bearer|credential|cookie)/i;

export function redactDiagnosticText(value, maxLength = 400) {
  if (typeof value !== 'string') return '';
  const text = value
    .replace(/\bsk-[A-Za-z0-9_-]{4,}\b/g, '[redacted-key]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{4,}/gi, 'Bearer [redacted]')
    .replace(/\b(authorization|api[-_]?key|token|secret|password)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]');
  let sanitized = '';
  for (const character of text) {
    const code = character.charCodeAt(0);
    sanitized += code < 32 || code === 127 ? ' ' : character;
  }
  return sanitized.slice(0, maxLength);
}

export function sanitizeDiagnosticValue(value, depth = 0, seen = new WeakSet()) {
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return redactDiagnosticText(value, 500);
  if (typeof value === 'undefined' || typeof value === 'function' || typeof value === 'symbol') return null;
  if (depth > 8) return '[truncated]';
  if (typeof value !== 'object') return redactDiagnosticText(String(value), 500);
  if (seen.has(value)) return '[circular]';
  seen.add(value);
  if (Array.isArray(value)) {
    return value.slice(0, 500).map((entry) => sanitizeDiagnosticValue(entry, depth + 1, seen));
  }
  const output = {};
  for (const [key, entry] of Object.entries(value)) {
    if (SECRET_KEY_PATTERN.test(key) && !/keyCount|keyFrames|token.*count/i.test(key)) {
      output[key] = '[redacted]';
      continue;
    }
    output[key] = sanitizeDiagnosticValue(entry, depth + 1, seen);
  }
  return output;
}

export function computeArrivalMetrics(timestamps) {
  const times = Array.isArray(timestamps) ? timestamps.filter((value) => Number.isFinite(value)) : [];
  const intervals = [];
  for (let index = 1; index < times.length; index += 1) {
    intervals.push(Math.max(0, times[index] - times[index - 1]));
  }
  if (intervals.length === 0) {
    return {
      chunkCount: times.length,
      lastIntervalMs: null,
      minIntervalMs: null,
      maxIntervalMs: null,
      averageIntervalMs: null,
      jitterMs: null,
      intervals: [],
    };
  }
  const average = intervals.reduce((sum, value) => sum + value, 0) / intervals.length;
  let jitter = null;
  if (intervals.length > 1) {
    let total = 0;
    for (let index = 1; index < intervals.length; index += 1) total += Math.abs(intervals[index] - intervals[index - 1]);
    jitter = total / (intervals.length - 1);
  }
  return {
    chunkCount: times.length,
    lastIntervalMs: intervals[intervals.length - 1],
    minIntervalMs: Math.min(...intervals),
    maxIntervalMs: Math.max(...intervals),
    averageIntervalMs: average,
    jitterMs: jitter,
    intervals: intervals.slice(-64),
  };
}

function finiteOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function copyStats(input) {
  if (!input || typeof input !== 'object') return null;
  return sanitizeDiagnosticValue(input);
}

export function createAudioDiagnostics(options = {}) {
  const now = options.now ?? (() => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()));
  const maxArrivals = 256;
  let arrivals = [];
  let chunkCount = 0;
  let bytes = 0;
  let droppedChunks = 0;
  let duplicateChunks = 0;
  let lastChunkAt = null;
  let interruptions = [];
  let interruptionCounts = { byReason: {}, byComponent: {} };
  let ownership = {
    owner: null,
    sessionGeneration: null,
    utteranceId: null,
    playing: false,
    allowed: false,
    lastReason: '',
    updatedAt: null,
  };
  let engine = null;
  let waveform = null;
  let latency = {
    contextBaseLatencyMs: null,
    contextOutputLatencyMs: null,
    queuedBufferMs: null,
    lastChunkToPlaybackMs: null,
    measuredAt: null,
  };
  let firstChunkAtForUtterance = null;
  let lastUtteranceId = null;
  let playback = {
    transport: null,
    owner: null,
    utteranceId: null,
    receivedMs: null,
    playedMs: null,
    queuedMs: null,
    responseCompletedAt: null,
    playbackCompletedAt: null,
    responseToPlaybackMs: null,
    cancellationReason: '',
    chunksReceived: 0,
    chunksDropped: 0,
    chunksDuplicate: 0,
    playbackCompleted: false,
  };
  let delegation = {
    requests: 0,
    results: 0,
    failures: 0,
    lastTarget: null,
    lastDelegationId: null,
    lastAt: null,
  };

  function reset() {
    arrivals = [];
    chunkCount = 0;
    bytes = 0;
    droppedChunks = 0;
    duplicateChunks = 0;
    lastChunkAt = null;
    interruptions = [];
    interruptionCounts = { byReason: {}, byComponent: {} };
    ownership = {
      owner: null,
      sessionGeneration: null,
      utteranceId: null,
      playing: false,
      allowed: false,
      lastReason: '',
      updatedAt: null,
    };
    engine = null;
    waveform = null;
    latency = {
      contextBaseLatencyMs: null,
      contextOutputLatencyMs: null,
      queuedBufferMs: null,
      lastChunkToPlaybackMs: null,
      measuredAt: null,
    };
    firstChunkAtForUtterance = null;
    lastUtteranceId = null;
    playback = {
      transport: null,
      owner: null,
      utteranceId: null,
      receivedMs: null,
      playedMs: null,
      queuedMs: null,
      responseCompletedAt: null,
      playbackCompletedAt: null,
      responseToPlaybackMs: null,
      cancellationReason: '',
      chunksReceived: 0,
      chunksDropped: 0,
      chunksDuplicate: 0,
      playbackCompleted: false,
    };
    delegation = { requests: 0, results: 0, failures: 0, lastTarget: null, lastDelegationId: null, lastAt: null };
  }

  function recordChunkArrival(entry = {}) {
    const at = Number.isFinite(entry.at) ? entry.at : now();
    const intervalMs = lastChunkAt === null ? null : Math.max(0, at - lastChunkAt);
    lastChunkAt = at;
    const utteranceId = typeof entry.utteranceId === 'string' ? entry.utteranceId : null;
    if (utteranceId !== lastUtteranceId) {
      lastUtteranceId = utteranceId;
      firstChunkAtForUtterance = at;
    }
    chunkCount += 1;
    const duplicate = entry.duplicate === true;
    if (!duplicate) playback.chunksReceived += 1;
    bytes += Number.isFinite(entry.bytes) ? Math.max(0, entry.bytes) : 0;
    if (!duplicate && Number.isFinite(entry.bytes)) playback.receivedMs = (playback.receivedMs ?? 0) + (Math.max(0, entry.bytes) / 2 / 24000) * 1000;
    if (duplicate) {
      duplicateChunks += 1;
      playback.chunksDuplicate += 1;
    }
    arrivals.push({ at, intervalMs, bytes: Number.isFinite(entry.bytes) ? entry.bytes : null, seq: Number.isInteger(entry.seq) ? entry.seq : null });
    if (arrivals.length > maxArrivals) arrivals = arrivals.slice(-maxArrivals);
    return { at, intervalMs };
  }

  function recordDuplicateChunk() {
    duplicateChunks += 1;
  }

  function recordDroppedChunk() {
    droppedChunks += 1;
    playback.chunksDropped += 1;
  }

  function recordInterruption(entry = {}) {
    const at = Number.isFinite(entry.at) ? entry.at : now();
    const reason = redactDiagnosticText(String(entry.reason ?? 'unknown'), 120) || 'unknown';
    const component = redactDiagnosticText(String(entry.component ?? 'audio'), 80) || 'audio';
    const record = {
      at,
      reason,
      component,
      utteranceId: typeof entry.utteranceId === 'string' ? entry.utteranceId : null,
      count: Number.isFinite(entry.count) ? Math.max(1, Math.round(entry.count)) : 1,
    };
    interruptions.push(record);
    if (interruptions.length > 128) interruptions = interruptions.slice(-128);
    interruptionCounts.byReason[reason] = (interruptionCounts.byReason[reason] ?? 0) + record.count;
    interruptionCounts.byComponent[component] = (interruptionCounts.byComponent[component] ?? 0) + record.count;
    return record;
  }

  function setOwnership(next = {}) {
    ownership = {
      owner: next.owner ?? ownership.owner ?? null,
      sessionGeneration: Number.isFinite(next.sessionGeneration) ? next.sessionGeneration : ownership.sessionGeneration,
      utteranceId: typeof next.utteranceId === 'string' ? next.utteranceId : ownership.utteranceId,
      playing: typeof next.playing === 'boolean' ? next.playing : ownership.playing,
      allowed: typeof next.allowed === 'boolean' ? next.allowed : ownership.allowed,
      lastReason: typeof next.lastReason === 'string' ? redactDiagnosticText(next.lastReason, 120) : ownership.lastReason,
      updatedAt: Number.isFinite(next.updatedAt) ? next.updatedAt : now(),
    };
  }

  function recordPlaybackStarted(entry = {}) {
    const at = Number.isFinite(entry.at) ? entry.at : now();
    if (typeof entry.utteranceId === 'string') lastUtteranceId = entry.utteranceId;
    if (firstChunkAtForUtterance !== null) {
      latency.lastChunkToPlaybackMs = Math.max(0, at - firstChunkAtForUtterance);
      latency.measuredAt = at;
    }
    setOwnership({ playing: true, utteranceId: entry.utteranceId, updatedAt: at });
  }

  function recordPlaybackEnded(entry = {}) {
    const at = Number.isFinite(entry.at) ? entry.at : now();
    setOwnership({ playing: false, utteranceId: entry.utteranceId, updatedAt: at });
    playback.playbackCompletedAt = at;
    playback.playbackCompleted = true;
    if (playback.responseCompletedAt !== null) {
      playback.responseToPlaybackMs = Math.max(0, at - playback.responseCompletedAt);
    }
  }

  function updatePlayback(entry = {}) {
    if (!entry || typeof entry !== 'object') return;
    const next = { ...playback };
    for (const [key, value] of Object.entries(entry)) {
      if (SECRET_KEY_PATTERN.test(key)) continue;
      if (typeof value === 'string') next[key] = redactDiagnosticText(value, 200);
      else if (typeof value === 'number' && Number.isFinite(value)) next[key] = value;
      else if (typeof value === 'boolean' || value === null) next[key] = value;
    }
    playback = next;
  }

  function updateDelegation(entry = {}) {
    if (!entry || typeof entry !== 'object') return;
    const next = { ...delegation };
    for (const [key, value] of Object.entries(entry)) {
      if (SECRET_KEY_PATTERN.test(key)) continue;
      if (typeof value === 'string') next[key] = redactDiagnosticText(value, 200);
      else if (typeof value === 'number' && Number.isFinite(value)) next[key] = value;
      else if (typeof value === 'boolean' || value === null) next[key] = value;
    }
    delegation = next;
  }

  function updateEngine(stats, entry = {}) {
    if (!stats || typeof stats !== 'object') return;
    engine = copyStats(stats);
    if (Array.isArray(stats.waveform)) waveform = stats.waveform.map((value) => finiteOrNull(value) ?? 0).slice(-128);
    if (Number.isFinite(stats.occupancyMs)) latency.queuedBufferMs = stats.occupancyMs;
    const context = stats.context;
    if (context && typeof context === 'object') {
      latency.contextBaseLatencyMs = finiteOrNull(context.baseLatencyMs);
      latency.contextOutputLatencyMs = finiteOrNull(context.outputLatencyMs);
    }
    if (entry && entry.at !== undefined) latency.measuredAt = entry.at;
  }

  function snapshot() {
    const arrivalStats = computeArrivalMetrics(arrivals.map((entry) => entry.at));
    const lastInterruption = interruptions.length > 0 ? { ...interruptions[interruptions.length - 1] } : null;
    const occupancyMs = engine && Number.isFinite(engine.occupancyMs) ? engine.occupancyMs : null;
    const baseLatency = latency.contextBaseLatencyMs;
    const outputLatency = latency.contextOutputLatencyMs;
    const queueLatency = occupancyMs;
    const totalLatencyMs =
      baseLatency !== null && outputLatency !== null && queueLatency !== null
        ? baseLatency + outputLatency + queueLatency
        : null;
    return {
      measuredAt: now(),
      chunkArrivals: {
        count: chunkCount,
        bytes,
        droppedChunks,
        duplicateChunks,
        lastIntervalMs: arrivalStats.lastIntervalMs,
        minIntervalMs: arrivalStats.minIntervalMs,
        maxIntervalMs: arrivalStats.maxIntervalMs,
        averageIntervalMs: arrivalStats.averageIntervalMs,
        jitterMs: arrivalStats.jitterMs,
        intervals: arrivalStats.intervals,
      },
      interruptions: {
        count: interruptions.length,
        byReason: { ...interruptionCounts.byReason },
        byComponent: { ...interruptionCounts.byComponent },
        last: lastInterruption,
      },
      ownership: { ...ownership },
      playback: { ...playback },
      delegation: { ...delegation },
      engine: engine ? JSON.parse(JSON.stringify(engine)) : null,
      waveform: waveform ? [...waveform] : null,
      latency: {
        contextBaseLatencyMs: baseLatency,
        contextOutputLatencyMs: outputLatency,
        queuedBufferMs: queueLatency,
        totalLatencyMs,
        lastChunkToPlaybackMs: latency.lastChunkToPlaybackMs,
        measuredAt: latency.measuredAt,
      },
    };
  }

  return {
    now,
    reset,
    recordChunkArrival,
    recordDuplicateChunk,
    recordDroppedChunk,
    recordInterruption,
    setOwnership,
    recordPlaybackStarted,
    recordPlaybackEnded,
    updatePlayback,
    updateDelegation,
    updateEngine,
    snapshot,
  };
}

const SHARED_KEY = Symbol.for('stagemind.audioDiagnostics.shared');

export function getSharedAudioDiagnostics() {
  if (!globalThis[SHARED_KEY]) globalThis[SHARED_KEY] = createAudioDiagnostics();
  return globalThis[SHARED_KEY];
}
