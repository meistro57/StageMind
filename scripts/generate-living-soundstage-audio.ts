// Deterministic offline procedural audio fixtures for the Living Soundstage
// demonstration cartridge (Mission 025).
//
// Every file is generated locally from sine/harmonic synthesis; no network,
// no samples, no paid generation service, no copyrighted recordings. Tracks
// are loop-friendly (periodic envelopes and integer-cycle tones) and can be
// replaced later by dropping professionally produced files over the same names
// and keeping the manifest asset entries unchanged.
//
// Usage:
//   node scripts/generate-living-soundstage-audio.ts
//   node scripts/generate-living-soundstage-audio.ts --force

import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const SAMPLE_RATE = 24000;
const TRACK_SECONDS = 8;

type Voice = (t: number, duration: number) => number;

function writeWav(samples: Float32Array, sampleRate = SAMPLE_RATE): Buffer {
  const dataBytes = samples.length * 2;
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataBytes, 40);
  let peak = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const value = Math.max(-1, Math.min(1, samples[index] ?? 0));
    const abs = Math.abs(value);
    if (abs > peak) peak = abs;
    buffer.writeInt16LE(Math.round(value * 32767), 44 + index * 2);
  }
  if (peak > 0.98) {
    // Normalise only when needed; the generators already target < 0.8 peak.
    for (let index = 0; index < samples.length; index += 1) {
      const value = (samples[index] ?? 0) * (0.9 / peak);
      buffer.writeInt16LE(Math.round(Math.max(-1, Math.min(1, value)) * 32767), 44 + index * 2);
    }
  }
  return buffer;
}

function render(seconds: number, voice: Voice): Float32Array {
  const frames = Math.round(seconds * SAMPLE_RATE);
  const output = new Float32Array(frames);
  for (let index = 0; index < frames; index += 1) {
    const t = index / SAMPLE_RATE;
    output[index] = voice(t, seconds);
  }
  return output;
}

function clampSample(value: number): number {
  return Math.max(-0.95, Math.min(0.95, value));
}

function smoothStep(value: number): number {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

function periodic(frequency: number, seconds: number): number {
  // Snap to the nearest whole cycle per loop so endpoints stay seamless.
  const cycles = Math.max(1, Math.round(frequency * seconds));
  return cycles / seconds;
}

function padChord(frequencies: number[], seconds: number, options: { shimmer?: number; pulse?: number } = {}): Voice {
  const roots = frequencies.map((frequency) => periodic(frequency, seconds));
  return (t) => {
    const loopPhase = t / seconds;
    const swell = 0.55 + 0.25 * Math.sin(loopPhase * Math.PI * 4);
    const breath = 0.15 * Math.sin(loopPhase * Math.PI * 2);
    let sum = 0;
    roots.forEach((frequency, index) => {
      const weight = 0.34 / (1 + index * 0.45);
      sum += Math.sin(2 * Math.PI * frequency * t + index * 0.7) * weight;
      sum += Math.sin(2 * Math.PI * frequency * 2 * t + index) * weight * 0.18;
    });
    sum *= swell * (1 + breath);
    if (options.shimmer) {
      const shimmerFreq = periodic(frequencies[0] * 4.01, seconds);
      sum += Math.sin(2 * Math.PI * shimmerFreq * t) * options.shimmer * (0.5 + 0.5 * Math.sin(loopPhase * Math.PI * 6));
    }
    if (options.pulse) {
      const pulsePhase = (loopPhase * 16) % 1;
      const pulse = Math.exp(-pulsePhase * 6);
      sum += Math.sin(2 * Math.PI * roots[0] * t) * pulse * options.pulse;
    }
    return clampSample(sum * 0.62);
  };
}

function arpeggio(notes: number[], seconds: number, stepSeconds: number): Voice {
  const snapped = notes.map((note) => periodic(note, seconds));
  const steps = Math.round(seconds / stepSeconds);
  return (t) => {
    let sum = 0;
    for (let step = 0; step < steps; step += 1) {
      const start = step * stepSeconds;
      const local = t - start;
      if (local < 0 || local >= stepSeconds * 1.8) continue;
      const frequency = snapped[step % snapped.length];
      const attack = Math.min(1, local / 0.012);
      const decay = Math.exp(-local * 5.5);
      sum += Math.sin(2 * Math.PI * frequency * local) * attack * decay * 0.36;
      sum += Math.sin(2 * Math.PI * frequency * 2 * local) * attack * decay * 0.1;
    }
    const pad = Math.sin(2 * Math.PI * snapped[0] * t) * 0.12 + Math.sin(2 * Math.PI * snapped[2] * t) * 0.08;
    return clampSample(sum + pad);
  };
}

function gravityWell(seconds: number): Voice {
  const base = periodic(55, seconds);
  const high = periodic(220, seconds);
  return (t) => {
    const loop = t / seconds;
    const pulsePhase = (loop * 8) % 1;
    const thump = Math.exp(-pulsePhase * 5);
    const sub = Math.sin(2 * Math.PI * base * t) * (0.28 + 0.34 * thump);
    const harmonic = Math.sin(2 * Math.PI * base * 2 * t) * 0.14 * thump;
    const shimmer = Math.sin(2 * Math.PI * high * t + Math.sin(loop * Math.PI * 2) * 0.8) * 0.16 * (0.6 + 0.4 * Math.sin(loop * Math.PI * 4));
    const sweep = Math.sin(2 * Math.PI * periodic(110, seconds) * t + loop * 2) * 0.12;
    return clampSample(sub + harmonic + shimmer + sweep);
  };
}

function beyondKnown(seconds: number): Voice {
  const voices = [146.83, 220, 329.63, 440].map((frequency) => periodic(frequency, seconds));
  return (t) => {
    const loop = t / seconds;
    const rise = 0.5 + 0.5 * Math.sin(loop * Math.PI * 2 - Math.PI / 2);
    let sum = 0;
    voices.forEach((frequency, index) => {
      const slow = 0.5 + 0.5 * Math.sin(loop * Math.PI * 2 + index * 0.9);
      sum += Math.sin(2 * Math.PI * frequency * t + index * 0.4) * (0.24 / (1 + index * 0.35)) * slow;
    });
    const sparkle = Math.sin(2 * Math.PI * periodic(880, seconds) * t) * 0.08 * Math.pow(rise, 2);
    const airy = Math.sin(2 * Math.PI * periodic(73.42, seconds) * t) * 0.12;
    return clampSample(sum + sparkle + airy);
  };
}

function chime(seconds: number): Float32Array {
  return render(seconds, (t) => {
    const env = Math.exp(-t * 3.6);
    const bell = Math.sin(2 * Math.PI * 660 * t) * 0.42
      + Math.sin(2 * Math.PI * 990 * t) * 0.24
      + Math.sin(2 * Math.PI * 1320 * t) * 0.14 * Math.exp(-t * 6);
    const attack = Math.min(1, t / 0.008);
    return clampSample(bell * env * attack);
  });
}

function gravityDrop(seconds: number): Float32Array {
  return render(seconds, (t) => {
    const progress = Math.min(1, t / seconds);
    const phase = 2 * Math.PI * (220 * (1 - Math.exp(-3.4 * progress)) / 3.4 / seconds * seconds + 55 * t);
    const env = Math.sin(Math.min(1, t / 0.02) * Math.PI / 2) * Math.exp(-t * 2.4);
    const thump = Math.sin(2 * Math.PI * 48 * t) * Math.exp(-t * 8) * 0.35;
    return clampSample((Math.sin(phase) * 0.55 + thump) * env + Math.sin(2 * Math.PI * 54 * t) * 0.1 * (1 - progress));
  });
}

function beyondSwell(seconds: number): Float32Array {
  return render(seconds, (t) => {
    const progress = Math.min(1, t / seconds);
    const freq = 180 + 520 * smoothStep(progress);
    const phase = 2 * Math.PI * (180 * t + 520 * (t * t) / (2 * seconds));
    const env = Math.sin(progress * Math.PI);
    const shimmer = Math.sin(2 * Math.PI * freq * 2 * t) * 0.18;
    return clampSample((Math.sin(phase) * 0.4 + Math.sin(2 * Math.PI * 90 * t) * 0.2 + shimmer) * env);
  });
}

async function main(): Promise<void> {
  const force = process.argv.includes('--force');
  const outDir = resolve('examples/productions/living-soundstage/media/audio');
  await mkdir(outDir, { recursive: true });
  const files: Array<{ name: string; buffer: Buffer }> = [
    { name: 'midnight-honey.wav', buffer: writeWav(render(TRACK_SECONDS, padChord([110, 164.81, 220, 329.63], TRACK_SECONDS, { shimmer: 0.12 }))) },
    { name: 'gravity-well.wav', buffer: writeWav(render(TRACK_SECONDS, gravityWell(TRACK_SECONDS))) },
    { name: 'living-hive.wav', buffer: writeWav(render(TRACK_SECONDS, arpeggio([220, 261.63, 329.63, 392, 440, 392, 329.63, 261.63], TRACK_SECONDS, 0.25))) },
    { name: 'beyond-the-known.wav', buffer: writeWav(render(TRACK_SECONDS, beyondKnown(TRACK_SECONDS))) },
    { name: 'honey-chime.wav', buffer: writeWav(chime(1.2)) },
    { name: 'gravity-drop.wav', buffer: writeWav(gravityDrop(1.5)) },
    { name: 'beyond-swell.wav', buffer: writeWav(beyondSwell(2.0)) },
  ];
  for (const file of files) {
    const target = resolve(outDir, file.name);
    if (!force) {
      try {
        const { stat } = await import('node:fs/promises');
        const info = await stat(target);
        if (info.size === file.buffer.length) {
          console.log(`exists ${file.name} (${file.buffer.length} bytes)`);
          continue;
        }
      } catch {
        // write below
      }
    }
    await writeFile(target, file.buffer);
    console.log(`wrote  ${file.name} (${file.buffer.length} bytes)`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
