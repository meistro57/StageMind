/* global AudioWorkletProcessor, registerProcessor, sampleRate, currentTime */
// StageMind PCM ring-buffer AudioWorklet processor.
//
// Runs on the audio rendering thread so continuous playback is independent of
// main-thread rendering, scene transitions and particle animation. The ring is
// bounded, resamples incoming PCM (for example 24 kHz GPT-Live audio) to the
// context sample rate with linear interpolation, waits for a configurable
// prebuffer, counts real underruns/overruns, adapts the prebuffer after
// starvation and applies a short gain ramp to avoid clicks.

const DEFAULT_CONFIG = {
  inputSampleRate: 24000,
  prebufferMs: 120,
  lowWaterMs: 40,
  highWaterMs: 800,
  capacityMs: 2000,
  rampMs: 6,
  adaptive: true,
  statsIntervalBlocks: 16,
};

class PcmRingPlayerProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const initial = { ...DEFAULT_CONFIG, ...(options?.processorOptions ?? {}) };
    this.config = { ...DEFAULT_CONFIG };
    this.storage = new Float32Array(1024);
    this.capacityFrames = 1024;
    this.contextRate = typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : 48000;
    this.inputRate = DEFAULT_CONFIG.inputSampleRate;
    this.blockCount = 0;
    this.port.onmessage = (event) => this.handleMessage(event.data);
    this.applyConfig(initial, true);
    this.resetState(this.inputRate);
    this.postStats('idle');
  }

  applyConfig(input, initial = false) {
    const next = { ...this.config, ...(input ?? {}) };
    const prebufferMs = this.clamp(next.prebufferMs, 0, 5000, DEFAULT_CONFIG.prebufferMs);
    const lowWaterMs = this.clamp(next.lowWaterMs, 0, 5000, DEFAULT_CONFIG.lowWaterMs);
    const highWaterMs = Math.max(prebufferMs, this.clamp(next.highWaterMs, prebufferMs, 10000, DEFAULT_CONFIG.highWaterMs));
    const capacityMs = Math.max(highWaterMs, this.clamp(next.capacityMs, highWaterMs, 20000, DEFAULT_CONFIG.capacityMs));
    const inputSampleRate = Math.round(this.clamp(next.inputSampleRate, 8000, 192000, DEFAULT_CONFIG.inputSampleRate));
    const rampMs = this.clamp(next.rampMs, 0, 50, DEFAULT_CONFIG.rampMs);
    const statsIntervalBlocks = Math.round(this.clamp(next.statsIntervalBlocks, 1, 200, DEFAULT_CONFIG.statsIntervalBlocks));
    const nextConfig = {
      inputSampleRate,
      prebufferMs,
      lowWaterMs,
      highWaterMs,
      capacityMs,
      rampMs,
      adaptive: next.adaptive !== false,
      statsIntervalBlocks,
    };
    this.config = nextConfig;
    this.inputRate = inputSampleRate;
    this.basePrebufferFrames = Math.max(1, Math.round((prebufferMs / 1000) * inputSampleRate));
    this.lowWaterFrames = Math.max(1, Math.round((lowWaterMs / 1000) * inputSampleRate));
    this.highWaterFrames = Math.max(this.basePrebufferFrames, Math.round((highWaterMs / 1000) * inputSampleRate));
    const capacityFrames = Math.max(16, Math.round((capacityMs / 1000) * inputSampleRate));
    if (initial || capacityFrames !== this.capacityFrames) this.resizeCapacity(capacityFrames);
    if (initial) this.prebufferFrames = this.basePrebufferFrames;
    this.rampFrames = Math.max(1, Math.round((rampMs / 1000) * this.contextRate));
    this.gainStep = 1 / this.rampFrames;
    this.step = this.inputRate / this.contextRate;
  }

  clamp(value, min, max, fallback) {
    return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
  }

  resizeCapacity(nextCapacity) {
    const capacity = Math.max(16, Math.floor(nextCapacity));
    if (capacity === this.capacityFrames && this.storage.length === capacity) return;
    const oldStorage = this.storage;
    const oldCapacity = this.capacityFrames;
    const oldBase = this.baseAbs ?? 0;
    const oldEnd = this.endAbs ?? 0;
    const oldRead = this.readAbs ?? 0;
    const startAbs = Math.max(oldBase, Math.floor(oldRead));
    const unread = Math.max(0, oldEnd - startAbs);
    const keep = Math.min(unread, capacity);
    const nextStorage = new Float32Array(capacity);
    const sourceStart = oldEnd - keep;
    for (let index = 0; index < keep; index += 1) {
      const abs = sourceStart + index;
      nextStorage[index % capacity] = oldStorage[abs % oldCapacity];
    }
    this.storage = nextStorage;
    this.capacityFrames = capacity;
    this.baseAbs = 0;
    this.endAbs = keep;
    this.readAbs = this.started ? Math.min(keep, Math.max(0, oldRead - oldBase)) : 0;
  }

  resetState(inputRate) {
    this.inputRate = typeof inputRate === 'number' && inputRate > 0 ? Math.round(inputRate) : this.config.inputSampleRate;
    this.step = this.inputRate / this.contextRate;
    this.baseAbs = 0;
    this.endAbs = 0;
    this.readAbs = 0;
    this.started = false;
    this.starved = false;
    this.ended = false;
    this.finished = false;
    this.flushed = false;
    this.prebufferFrames = this.basePrebufferFrames;
    this.gainCurrent = 0;
    this.gainTarget = 1;
    this.underrunEvents = 0;
    this.underrunFrames = 0;
    this.overrunEvents = 0;
    this.overrunFrames = 0;
    this.chunksReceived = 0;
    this.framesReceived = 0;
    this.consumedInputFrames = 0;
    this.outputFramesSinceStart = 0;
    this.framesSinceUnderrun = 0;
    this.peakWindow = 0;
    this.rmsWindowSquares = 0;
    this.rmsWindowSamples = 0;
    this.occupancySum = 0;
    this.occupancySamples = 0;
    this.maxOccupancyFrames = 0;
    this.waveform = new Array(64).fill(0);
    this.lastStatsState = 'idle';
    this.lastStatsUtteranceId = this.utteranceId ?? null;
    this.utteranceId = this.utteranceId ?? null;
  }

  handleMessage(message) {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'reset') {
      this.utteranceId = typeof message.utteranceId === 'string' ? message.utteranceId : null;
      if (message.config) this.applyConfig({ ...message.config, inputSampleRate: message.inputSampleRate ?? message.config.inputSampleRate });
      this.resetState(message.inputSampleRate ?? this.inputRate);
      this.started = false;
      this.flushed = false;
      this.postStats('idle');
      return;
    }
    if (message.type === 'configure') {
      if (message.config) this.applyConfig(message.config);
      return;
    }
    if (message.type === 'push') {
      if (this.flushed) return;
      this.writeSamples(message.samples);
      return;
    }
    if (message.type === 'finish') {
      this.ended = true;
      return;
    }
    if (message.type === 'flush') {
      this.flushed = true;
      this.started = false;
      this.starved = false;
      this.ended = false;
      this.finished = true;
      this.gainTarget = 0;
      this.baseAbs = 0;
      this.endAbs = 0;
      this.readAbs = 0;
      this.postStats('idle');
      return;
    }
    if (message.type === 'setGain') {
      const value = this.clamp(message.gain, 0, 1, 1);
      this.gainTarget = value;
      return;
    }
    if (message.type === 'resetStats') {
      this.underrunEvents = 0;
      this.underrunFrames = 0;
      this.overrunEvents = 0;
      this.overrunFrames = 0;
      this.chunksReceived = 0;
      this.framesReceived = 0;
      this.peakWindow = 0;
      this.rmsWindowSquares = 0;
      this.rmsWindowSamples = 0;
      this.occupancySum = 0;
      this.occupancySamples = 0;
      this.maxOccupancyFrames = 0;
    }
  }

  writeSamples(samples) {
    if (!samples || typeof samples.length !== 'number' || samples.length === 0) return;
    const input = samples instanceof Float32Array ? samples : Float32Array.from(samples);
    const newEnd = this.endAbs + input.length;
    const protectedStart = this.started ? Math.max(this.baseAbs, Math.floor(this.readAbs)) : this.baseAbs;
    if (newEnd - protectedStart > this.capacityFrames) {
      const drop = newEnd - this.capacityFrames - protectedStart;
      this.baseAbs = protectedStart + drop;
      this.overrunFrames += drop;
      this.overrunEvents += 1;
      if (this.readAbs < this.baseAbs) this.readAbs = this.baseAbs;
      this.postInterruption('overrun', drop);
    }
    for (let index = 0; index < input.length; index += 1) {
      this.storage[(this.endAbs + index) % this.capacityFrames] = input[index];
    }
    this.endAbs += input.length;
    this.chunksReceived += 1;
    this.framesReceived += input.length;
  }

  availableFrames() {
    if (!this.started) return Math.max(0, this.endAbs - this.baseAbs);
    return Math.max(0, this.endAbs - Math.min(this.readAbs, this.endAbs));
  }

  sampleAt(abs) {
    if (abs < this.baseAbs || abs >= this.endAbs) return 0;
    return this.storage[abs % this.capacityFrames];
  }

  readSample() {
    const i0 = Math.floor(this.readAbs);
    const i1 = i0 + 1;
    const s0 = this.sampleAt(i0);
    const s1 = this.sampleAt(i1);
    const frac = this.readAbs - i0;
    return s0 + (s1 - s0) * frac;
  }

  advanceGain() {
    if (this.gainCurrent < this.gainTarget) this.gainCurrent = Math.min(this.gainTarget, this.gainCurrent + this.gainStep);
    else if (this.gainCurrent > this.gainTarget) this.gainCurrent = Math.max(this.gainTarget, this.gainCurrent - this.gainStep);
    return this.gainCurrent;
  }

  postInterruption(reason, frames) {
    this.port.postMessage({
      type: 'interruption',
      reason,
      component: 'pcm-ring-player',
      utteranceId: this.utteranceId,
      at: typeof currentTime === 'number' ? currentTime * 1000 : 0,
      count: 1,
      frames,
    });
  }

  process(inputs, outputs) {
    const output = outputs && outputs[0];
    if (!output || output.length === 0) return true;
    const channel0 = output[0];
    const channels = output.length;
    const frames = channel0.length;
    const block = new Float32Array(frames);

    if (this.flushed || this.finished) {
      for (let channel = 0; channel < channels; channel += 1) output[channel].fill(0);
      this.blockCount += 1;
      if (this.blockCount % this.config.statsIntervalBlocks === 0) {
        this.postStats(this.flushed ? 'idle' : 'ended');
      }
      return true;
    }

    if (!this.started) {
      const available = Math.max(0, this.endAbs - this.baseAbs);
      if ((this.ended && available > 0) || available >= this.prebufferFrames) {
        this.started = true;
        this.readAbs = this.baseAbs;
        this.starved = false;
      }
    }

    if (this.started) {
      for (let frame = 0; frame < frames; frame += 1) {
        if (this.finished) {
          block[frame] = 0;
          continue;
        }
        const available = Math.max(0, this.endAbs - Math.min(this.readAbs, this.endAbs));
        if (this.starved) {
          const resumeAt = Math.max(1, this.lowWaterFrames);
          if (available >= resumeAt) this.starved = false;
          else if (this.ended && available <= 0) {
            this.finished = true;
            continue;
          } else {
            this.outputFramesSinceStart += 1;
            block[frame] = 0;
            continue;
          }
        }
        if (available <= 0.0001) {
          if (this.ended) {
            this.finished = true;
            continue;
          }
          if (!this.starved) {
            this.starved = true;
            this.underrunEvents += 1;
            if (this.config.adaptive && this.prebufferFrames < this.highWaterFrames) {
              this.prebufferFrames = Math.min(
                this.highWaterFrames,
                this.prebufferFrames + Math.max(1, Math.round(this.inputRate * 0.02)),
              );
            }
            this.postInterruption('underrun', 1);
          }
          this.underrunFrames += 1;
          this.outputFramesSinceStart += 1;
          block[frame] = 0;
          continue;
        }
        const sample = this.readSample();
        this.readAbs += this.step;
        this.consumedInputFrames += this.step;
        this.outputFramesSinceStart += 1;
        if (this.ended && this.readAbs >= this.endAbs - 0.0001) this.finished = true;
        const gain = this.advanceGain();
        const value = sample * gain;
        block[frame] = value;
        const abs = Math.abs(value);
        if (abs > this.peakWindow) this.peakWindow = abs;
        this.rmsWindowSquares += value * value;
        this.rmsWindowSamples += 1;
        this.framesSinceUnderrun += this.step;
        if (this.config.adaptive && this.prebufferFrames > this.basePrebufferFrames && this.framesSinceUnderrun >= this.inputRate * 10) {
          this.prebufferFrames = Math.max(
            this.basePrebufferFrames,
            this.prebufferFrames - Math.max(1, Math.round(this.inputRate * 0.01)),
          );
          this.framesSinceUnderrun = 0;
        }
      }
    }

    for (let channel = 0; channel < channels; channel += 1) output[channel].set(block);
    this.recordOccupancy();
    this.captureWaveform(block);
    this.blockCount += 1;
    if (this.blockCount % this.config.statsIntervalBlocks === 0) this.postStats(this.currentState());
    return true;
  }

  recordOccupancy() {
    const occupancy = this.availableFrames();
    if (occupancy > this.maxOccupancyFrames) this.maxOccupancyFrames = occupancy;
    this.occupancySum += occupancy;
    this.occupancySamples += 1;
  }

  captureWaveform(block) {
    const points = 64;
    const step = Math.max(1, Math.floor(block.length / points));
    for (let index = 0; index < points; index += 1) {
      const value = block[Math.min(block.length - 1, index * step)] ?? 0;
      this.waveform[index] = value;
    }
  }

  currentState() {
    if (this.finished || this.flushed) return 'ended';
    if (this.starved) return 'starved';
    if (this.started) return 'playing';
    if (this.ended && this.availableFrames() > 0) return 'playing';
    if (this.availableFrames() > 0) return 'prebuffering';
    return 'idle';
  }

  postStats(state) {
    const occupancyFrames = this.availableFrames();
    const occupancyMs = (occupancyFrames / this.inputRate) * 1000;
    const peak = this.peakWindow;
    const rms = this.rmsWindowSamples > 0 ? Math.sqrt(this.rmsWindowSquares / this.rmsWindowSamples) : 0;
    const driftMs = ((this.outputFramesSinceStart / this.contextRate) - (this.consumedInputFrames / this.inputRate)) * 1000;
    const maxOccupancyMs = (this.maxOccupancyFrames / this.inputRate) * 1000;
    const averageOccupancyMs = this.occupancySamples > 0 ? (this.occupancySum / this.occupancySamples / this.inputRate) * 1000 : 0;
    this.lastStatsState = state;
    this.port.postMessage({
      type: 'stats',
      stats: {
        state,
        utteranceId: this.utteranceId,
        contextSampleRate: this.contextRate,
        inputSampleRate: this.inputRate,
        occupancyFrames,
        occupancyMs,
        maxOccupancyMs,
        averageOccupancyMs,
        prebufferMs: (this.prebufferFrames / this.inputRate) * 1000,
        lowWaterMs: this.config.lowWaterMs,
        highWaterMs: this.config.highWaterMs,
        capacityMs: this.config.capacityMs,
        underrunEvents: this.underrunEvents,
        underrunFrames: this.underrunFrames,
        overrunEvents: this.overrunEvents,
        overrunFrames: this.overrunFrames,
        chunksReceived: this.chunksReceived,
        framesReceived: this.framesReceived,
        consumedInputFrames: this.consumedInputFrames,
        outputFramesSinceStart: this.outputFramesSinceStart,
        driftMs,
        latencyMs: occupancyMs,
        peak,
        rms,
        waveform: this.waveform.slice(),
      },
    });
    this.peakWindow = 0;
    this.rmsWindowSquares = 0;
    this.rmsWindowSamples = 0;
  }
}

registerProcessor('stagemind-pcm-ring-player', PcmRingPlayerProcessor);
