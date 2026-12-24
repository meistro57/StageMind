// Deterministic offline model of the PCM delivery and playback pipeline.
//
// This is a measurement harness, not a browser audio implementation:
//   - `naive` models main-thread scheduling of one AudioBuffer per arriving
//     chunk with no jitter buffer (start immediately on arrival).
//   - `endBuffered` models the pre-Mission-024 live-speech-player behavior that
//     waits for the whole utterance before creating one AudioBuffer.
//   - `ring` models the AudioWorklet/ring-buffer player: bounded memory,
//     startup prebuffer, watermarks, adaptive prebuffer and recovery.
//
// The model is intentionally simple enough to be verified and reproducible;
// physical speaker output still needs the Director Voice Diagnostics Lab.

export function createSeededRandom(seed = 1) {
  let state = (Number(seed) >>> 0) || 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function normalizeChunkFrames(chunks) {
  if (!Array.isArray(chunks)) return [];
  return chunks.map((entry) => {
    if (typeof entry === 'number') return Math.max(1, Math.round(entry));
    if (entry && typeof entry === 'object' && typeof entry.frames === 'number') {
      return Math.max(1, Math.round(entry.frames));
    }
    return 1;
  });
}

export function planChunkDelivery(options = {}) {
  const sampleRate = Number.isFinite(options.sampleRate) && options.sampleRate > 0
    ? Math.round(options.sampleRate)
    : 24000;
  const frames = normalizeChunkFrames(options.chunks);
  const jitterMs = Math.max(0, Number(options.jitterMs) || 0);
  const fixedDelayMs = Math.max(0, Number(options.fixedDelayMs) || 0);
  const burstIntervalMs = Math.max(0, Number(options.burstIntervalMs) || 0);
  const burstSize = Number.isInteger(options.burstSize) && options.burstSize > 0 ? options.burstSize : 0;
  const duplicateEvery = Number.isInteger(options.duplicateEvery) && options.duplicateEvery > 0 ? options.duplicateEvery : 0;
  const dropEvery = Number.isInteger(options.dropEvery) && options.dropEvery > 0 ? options.dropEvery : 0;
  const random = createSeededRandom(options.seed ?? 1);
  const deliveries = [];
  const droppedSeqs = [];
  const duplicateSeqs = [];
  let productionMs = 0;
  let lastArrivalMs = 0;
  let groupEndMs = 0;

  for (let seq = 0; seq < frames.length; seq += 1) {
    const chunkMs = (frames[seq] / sampleRate) * 1000;
    productionMs += chunkMs;
    if (dropEvery > 0 && (seq + 1) % dropEvery === 0) {
      droppedSeqs.push(seq);
      continue;
    }
    let arrivalMs;
    if (burstSize > 0) {
      const indexInGroup = seq % burstSize;
      if (indexInGroup === 0) groupEndMs = productionMs + burstIntervalMs * (seq / burstSize + 1);
      arrivalMs = (seq / burstSize | 0) * burstIntervalMs + (burstIntervalMs * (groupEndMs ? 1 : 1));
      // Deliver a group together after the production time of its last member.
      arrivalMs = Math.max(arrivalMs, productionMs + fixedDelayMs);
    } else {
      const offset = jitterMs > 0 ? (random() * 2 - 1) * jitterMs : 0;
      arrivalMs = Math.max(lastArrivalMs, productionMs + offset + fixedDelayMs);
    }
    if (arrivalMs < 0) arrivalMs = 0;
    lastArrivalMs = arrivalMs;
    deliveries.push({ seq, frames: frames[seq], durationMs: chunkMs, arrivalMs, duplicate: false, dropped: false });
    if (duplicateEvery > 0 && (seq + 1) % duplicateEvery === 0) {
      duplicateSeqs.push(seq);
      deliveries.push({
        seq,
        frames: frames[seq],
        durationMs: chunkMs,
        arrivalMs: arrivalMs + Math.min(25, Math.max(1, chunkMs * 0.25)),
        duplicate: true,
        dropped: false,
      });
    }
  }
  deliveries.sort((left, right) => (left.arrivalMs - right.arrivalMs) || (left.duplicate ? 1 : 0) - (right.duplicate ? 1 : 0) || left.seq - right.seq);
  return {
    sampleRate,
    chunkFrames: frames,
    deliveries,
    droppedSeqs,
    duplicateSeqs,
    totalFrames: frames.reduce((sum, value) => sum + value, 0),
    totalDurationMs: (frames.reduce((sum, value) => sum + value, 0) / sampleRate) * 1000,
    lastArrivalMs: deliveries.length > 0 ? deliveries[deliveries.length - 1].arrivalMs : 0,
  };
}

export function computeDeliveryMetrics(deliveries) {
  const unique = deliveries.filter((entry) => !entry.duplicate);
  const intervals = [];
  for (let index = 1; index < unique.length; index += 1) {
    intervals.push(Math.max(0, unique[index].arrivalMs - unique[index - 1].arrivalMs));
  }
  const average = intervals.length > 0 ? intervals.reduce((sum, value) => sum + value, 0) / intervals.length : null;
  let jitterMs = null;
  if (intervals.length > 1) {
    let total = 0;
    for (let index = 1; index < intervals.length; index += 1) total += Math.abs(intervals[index] - intervals[index - 1]);
    jitterMs = total / (intervals.length - 1);
  }
  return {
    deliveredChunks: unique.length,
    duplicateChunks: deliveries.filter((entry) => entry.duplicate).length,
    droppedChunks: 0,
    intervals,
    lastIntervalMs: intervals.length > 0 ? intervals[intervals.length - 1] : null,
    minIntervalMs: intervals.length > 0 ? Math.min(...intervals) : null,
    maxIntervalMs: intervals.length > 0 ? Math.max(...intervals) : null,
    averageIntervalMs: average,
    jitterMs,
  };
}

function stallDelayMs(timeMs, stalls) {
  if (!Array.isArray(stalls) || stalls.length === 0) return timeMs;
  let current = timeMs;
  for (const stall of stalls) {
    const start = Number(stall.startMs);
    const end = Number(stall.endMs);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    if (current >= start && current < end) current = end;
  }
  return current;
}

function emptyResult(overrides = {}) {
  return {
    mode: 'ring',
    underrunEvents: 0,
    underrunFrames: 0,
    underrunMs: 0,
    overrunEvents: 0,
    overrunFrames: 0,
    droppedChunks: 0,
    duplicateChunks: 0,
    startupLatencyMs: null,
    playbackDurationMs: 0,
    endToEndMs: null,
    peakOccupancyMs: 0,
    averageOccupancyMs: 0,
    finalOccupancyMs: 0,
    finished: false,
    ...overrides,
  };
}

export function simulatePcmPlayback(options = {}) {
  const sampleRate = Number.isFinite(options.sampleRate) && options.sampleRate > 0
    ? Math.round(options.sampleRate)
    : 24000;
  const deliveries = Array.isArray(options.deliveries) ? options.deliveries : [];
  const mode = options.mode === 'naive' || options.mode === 'endBuffered' ? options.mode : 'ring';
  const stalls = Array.isArray(options.mainThreadStallsMs) ? options.mainThreadStallsMs : [];
  const processed = deliveries
    .map((entry) => ({ ...entry, processedMs: stallDelayMs(entry.arrivalMs, stalls) }))
    .filter((entry) => !entry.duplicate)
    .sort((left, right) => left.processedMs - right.processedMs || left.seq - right.seq);
  const duplicateChunks = deliveries.filter((entry) => entry.duplicate).length;
  const totalInputFrames = processed.reduce((sum, entry) => sum + entry.frames, 0);

  if (mode === 'endBuffered') {
    const lastProcessed = processed.length > 0 ? processed[processed.length - 1].processedMs : 0;
    const playbackDurationMs = (totalInputFrames / sampleRate) * 1000;
    return emptyResult({
      mode,
      duplicateChunks,
      startupLatencyMs: lastProcessed,
      playbackDurationMs,
      endToEndMs: lastProcessed + playbackDurationMs,
      finished: processed.length > 0,
      peakOccupancyMs: playbackDurationMs,
      averageOccupancyMs: playbackDurationMs,
      finalOccupancyMs: 0,
    });
  }

  if (mode === 'naive') {
    let cursorMs = 0;
    let started = false;
    let startupLatencyMs = null;
    let underrunEvents = 0;
    let underrunFrames = 0;
    let playbackEndMs = 0;
    for (const chunk of processed) {
      const chunkMs = (chunk.frames / sampleRate) * 1000;
      if (!started) {
        started = true;
        startupLatencyMs = chunk.processedMs;
        cursorMs = chunk.processedMs;
      } else if (chunk.processedMs > cursorMs + 0.001) {
        const gapMs = chunk.processedMs - cursorMs;
        underrunEvents += 1;
        underrunFrames += Math.round((gapMs / 1000) * sampleRate);
        cursorMs = chunk.processedMs;
      }
      cursorMs += chunkMs;
      if (cursorMs > playbackEndMs) playbackEndMs = cursorMs;
    }
    const underrunMs = (underrunFrames / sampleRate) * 1000;
    return emptyResult({
      mode,
      underrunEvents,
      underrunFrames,
      underrunMs,
      duplicateChunks,
      startupLatencyMs,
      playbackDurationMs: started ? playbackEndMs - (startupLatencyMs ?? 0) : 0,
      endToEndMs: started ? playbackEndMs : null,
      finished: processed.length > 0,
    });
  }

  // Ring-buffer / AudioWorklet model.
  const prebufferMs = Math.max(0, Number(options.prebufferMs ?? 120));
  const lowWaterMs = Math.max(0, Number(options.lowWaterMs ?? 40));
  const highWaterMs = Math.max(prebufferMs, Number(options.highWaterMs ?? 800));
  const capacityMs = Math.max(highWaterMs, Number(options.capacityMs ?? 2000));
  const adaptive = options.adaptive !== false;
  const basePrebufferFrames = Math.max(1, Math.round((prebufferMs / 1000) * sampleRate));
  const lowWaterFrames = Math.max(1, Math.round((lowWaterMs / 1000) * sampleRate));
  const highWaterFrames = Math.max(basePrebufferFrames, Math.round((highWaterMs / 1000) * sampleRate));
  const capacityFrames = Math.max(16, Math.round((capacityMs / 1000) * sampleRate));
  const stepMs = 0.5;
  const frameStep = (stepMs / 1000) * sampleRate;

  let prebufferFrames = basePrebufferFrames;
  let baseAbs = 0;
  let endAbs = 0;
  let readAbs = 0;
  let started = false;
  let starved = false;
  let finished = false;
  let ended = false;
  let cursor = 0;
  let startupLatencyMs = null;
  let underrunEvents = 0;
  let underrunFrames = 0;
  let overrunEvents = 0;
  let overrunFrames = 0;
  let occupancySum = 0;
  let occupancySamples = 0;
  let peakOccupancyFrames = 0;
  let framesSinceUnderrun = 0;
  let nextDelivery = 0;
  let lastProcessedMs = 0;
  let outputMs = 0;

  const available = () => Math.max(0, endAbs - Math.min(readAbs, endAbs));
  const occupancyFrames = () => (started ? Math.max(0, endAbs - Math.floor(readAbs)) : Math.max(0, endAbs - baseAbs));

  const maxTime = Math.max(
    1000,
    (processed.length > 0 ? processed[processed.length - 1].processedMs : 0) +
      ((totalInputFrames / sampleRate) * 1000) +
      capacityMs +
      highWaterMs * 2 +
      5000,
  );

  while (cursor <= maxTime && !finished) {
    while (nextDelivery < processed.length && processed[nextDelivery].processedMs <= cursor) {
      const chunk = processed[nextDelivery];
      nextDelivery += 1;
      lastProcessedMs = Math.max(lastProcessedMs, chunk.processedMs);
      const newEnd = endAbs + chunk.frames;
      const protectedStart = started ? Math.max(baseAbs, Math.floor(readAbs)) : baseAbs;
      if (newEnd - protectedStart > capacityFrames) {
        const drop = newEnd - capacityFrames - protectedStart;
        baseAbs = protectedStart + drop;
        overrunFrames += drop;
        overrunEvents += 1;
        if (!started) readAbs = baseAbs;
        else if (readAbs < baseAbs) readAbs = baseAbs;
      }
      endAbs = newEnd;
    }
    if (processed.length === 0) {
      finished = true;
      break;
    }
    if (nextDelivery >= processed.length && lastProcessedMs <= cursor) ended = true;

    const currentOccupancy = occupancyFrames();
    if (currentOccupancy > peakOccupancyFrames) peakOccupancyFrames = currentOccupancy;
    occupancySum += currentOccupancy;
    occupancySamples += 1;

    if (!started) {
      if ((ended && currentOccupancy > 0) || currentOccupancy >= prebufferFrames) {
        started = true;
        readAbs = baseAbs;
        startupLatencyMs = cursor;
        starved = false;
      } else if (ended && currentOccupancy === 0) {
        finished = true;
        break;
      } else {
        cursor += stepMs;
        continue;
      }
    }

    if (starved) {
      const resumeThreshold = Math.max(1, lowWaterFrames);
      if (currentOccupancy >= resumeThreshold) {
        starved = false;
      } else if (ended && currentOccupancy === 0) {
        finished = true;
        break;
      } else {
        cursor += stepMs;
        continue;
      }
    }

    const avail = available();
    if (avail <= 0.001) {
      if (ended) {
        finished = true;
        break;
      }
      if (nextDelivery >= processed.length && lastProcessedMs <= cursor) {
        finished = true;
        break;
      }
      if (!starved) {
        starved = true;
        underrunEvents += 1;
        if (adaptive && prebufferFrames < highWaterFrames) {
          prebufferFrames = Math.min(highWaterFrames, prebufferFrames + Math.max(1, Math.round(sampleRate * 0.02)));
        }
      }
      const frames = Math.min(frameStep, capacityFrames);
      underrunFrames += frames;
      outputMs += stepMs;
      cursor += stepMs;
      continue;
    }

    const consumed = Math.min(frameStep, avail);
    readAbs += consumed;
    framesSinceUnderrun += consumed;
    outputMs += stepMs;
    if (adaptive && prebufferFrames > basePrebufferFrames && framesSinceUnderrun >= sampleRate * 10) {
      prebufferFrames = Math.max(basePrebufferFrames, prebufferFrames - Math.max(1, Math.round(sampleRate * 0.01)));
      framesSinceUnderrun = 0;
    }
    if (ended && readAbs >= endAbs - 0.001) {
      finished = true;
      break;
    }
    cursor += stepMs;
  }

  const underrunMs = (underrunFrames / sampleRate) * 1000;
  return emptyResult({
    mode,
    underrunEvents,
    underrunFrames,
    underrunMs,
    overrunEvents,
    overrunFrames,
    duplicateChunks,
    startupLatencyMs,
    playbackDurationMs: outputMs + (startupLatencyMs !== null ? 0 : 0),
    endToEndMs: startupLatencyMs !== null ? startupLatencyMs + outputMs : null,
    peakOccupancyMs: (peakOccupancyFrames / sampleRate) * 1000,
    averageOccupancyMs: occupancySamples > 0 ? (occupancySum / occupancySamples / sampleRate) * 1000 : 0,
    finalOccupancyMs: (occupancyFrames() / sampleRate) * 1000,
    finished,
    adaptivePrebufferMs: (prebufferFrames / sampleRate) * 1000,
  });
}

export function runAudioIntegrityHarness(options = {}) {
  const sampleRate = Number.isFinite(options.sampleRate) && options.sampleRate > 0 ? Math.round(options.sampleRate) : 24000;
  const durationSeconds = Number.isFinite(options.durationSeconds) && options.durationSeconds > 0 ? options.durationSeconds : 8;
  const pattern = Array.isArray(options.pattern) ? options.pattern : [240, 480, 120, 960, 720, 360, 1440, 300];
  const chunks = [];
  let frames = 0;
  let patternIndex = 0;
  const targetFrames = Math.round(sampleRate * durationSeconds);
  while (frames < targetFrames) {
    const next = Math.min(pattern[patternIndex % pattern.length], targetFrames - frames);
    chunks.push(next);
    frames += next;
    patternIndex += 1;
  }

  const plan = (planOptions) => planChunkDelivery({ chunks, sampleRate, ...planOptions });
  const scenarios = [];

  const jitterPlan = plan({ jitterMs: 180, seed: 11 });
  scenarios.push({
    name: 'jitter-180ms',
    description: 'Variable PCM chunks with ±180 ms seeded arrival jitter.',
    delivery: computeDeliveryMetrics(jitterPlan.deliveries),
    naive: simulatePcmPlayback({ deliveries: jitterPlan.deliveries, sampleRate, mode: 'naive' }),
    endBuffered: simulatePcmPlayback({ deliveries: jitterPlan.deliveries, sampleRate, mode: 'endBuffered' }),
    ring: simulatePcmPlayback({ deliveries: jitterPlan.deliveries, sampleRate, mode: 'ring', prebufferMs: 220, lowWaterMs: 50, highWaterMs: 900, capacityMs: 2200, adaptive: true }),
  });

  const burstPlan = plan({ burstIntervalMs: 140, burstSize: 6, fixedDelayMs: 80, duplicateEvery: 9, seed: 23 });
  scenarios.push({
    name: 'burst-duplicate-delay',
    description: 'Bursty delivery, fixed 80 ms delay, one repeated chunk every 9 chunks.',
    delivery: computeDeliveryMetrics(burstPlan.deliveries),
    naive: simulatePcmPlayback({ deliveries: burstPlan.deliveries, sampleRate, mode: 'naive' }),
    endBuffered: simulatePcmPlayback({ deliveries: burstPlan.deliveries, sampleRate, mode: 'endBuffered' }),
    ring: simulatePcmPlayback({ deliveries: burstPlan.deliveries, sampleRate, mode: 'ring', prebufferMs: 160, lowWaterMs: 40, highWaterMs: 900, capacityMs: 2200, adaptive: true }),
  });

  const stressPlan = plan({ jitterMs: 70, seed: 37 });
  const heavyStalls = [
    { startMs: 1800, endMs: 1950 },
    { startMs: 3600, endMs: 3800 },
    { startMs: 5200, endMs: 5350 },
  ];
  scenarios.push({
    name: 'heavy-render-stalls',
    description: '±70 ms jitter plus three main-thread stalls (150–200 ms) during playback.',
    delivery: computeDeliveryMetrics(stressPlan.deliveries),
    stalls: heavyStalls,
    naive: simulatePcmPlayback({ deliveries: stressPlan.deliveries, sampleRate, mode: 'naive', mainThreadStallsMs: heavyStalls }),
    endBuffered: simulatePcmPlayback({ deliveries: stressPlan.deliveries, sampleRate, mode: 'endBuffered', mainThreadStallsMs: heavyStalls }),
    ring: simulatePcmPlayback({ deliveries: stressPlan.deliveries, sampleRate, mode: 'ring', prebufferMs: 220, lowWaterMs: 60, highWaterMs: 1000, capacityMs: 2400, adaptive: true, mainThreadStallsMs: heavyStalls }),
  });

  const extremePlan = plan({ jitterMs: 520, seed: 53 });
  scenarios.push({
    name: 'extreme-jitter-recovery',
    description: '±520 ms jitter exceeding a small prebuffer; the ring player must count underruns and recover.',
    delivery: computeDeliveryMetrics(extremePlan.deliveries),
    naive: simulatePcmPlayback({ deliveries: extremePlan.deliveries, sampleRate, mode: 'naive' }),
    endBuffered: simulatePcmPlayback({ deliveries: extremePlan.deliveries, sampleRate, mode: 'endBuffered' }),
    ring: simulatePcmPlayback({ deliveries: extremePlan.deliveries, sampleRate, mode: 'ring', prebufferMs: 80, lowWaterMs: 30, highWaterMs: 700, capacityMs: 1800, adaptive: true }),
  });

  return {
    schema: 'stagemind.audio-integrity-harness',
    schemaVersion: 1,
    generatedAt: options.generatedAt ?? null,
    fixture: {
      kind: 'synthetic-pcm16-variable-chunks',
      sampleRate,
      durationSeconds,
      chunkCount: chunks.length,
      totalFrames: frames,
      minChunkFrames: Math.min(...chunks),
      maxChunkFrames: Math.max(...chunks),
      pattern,
    },
    scenarios,
  };
}
