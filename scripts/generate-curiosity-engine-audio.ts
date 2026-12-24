// Deterministic offline procedural audio fixtures for the Cartridge Studio
// demonstration cartridge "The Curiosity Engine: Studio Edition" (Mission 026).
//
// Every file is original sine/harmonic synthesis generated locally. No network,
// samples, paid service or copyrighted recording is used. The music tracks are
// loop-friendly; replace the WAV files with produced tracks (keeping filenames
// or updating audio.assets[].file) to swap in professional audio.
//
// Usage:
//   node scripts/generate-curiosity-engine-audio.ts
//   node scripts/generate-curiosity-engine-audio.ts --force

import { mkdir, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const SAMPLE_RATE = 24000;
const TRACK_SECONDS = 4;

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
  for (let index = 0; index < samples.length; index += 1) {
    const value = Math.max(-1, Math.min(1, samples[index] ?? 0));
    buffer.writeInt16LE(Math.round(value * 32767), 44 + index * 2);
  }
  return buffer;
}

function render(seconds: number, voice: (t: number, duration: number) => number): Float32Array {
  const frames = Math.round(seconds * SAMPLE_RATE);
  const output = new Float32Array(frames);
  for (let index = 0; index < frames; index += 1) {
    const t = index / SAMPLE_RATE;
    output[index] = Math.max(-0.94, Math.min(0.94, voice(t, seconds)));
  }
  return output;
}

function periodic(frequency: number, seconds: number): number {
  const cycles = Math.max(1, Math.round(frequency * seconds));
  return cycles / seconds;
}

function padChord(frequencies: number[], seconds: number, shimmer = 0.1): (t: number) => number {
  const roots = frequencies.map((frequency) => periodic(frequency, seconds));
  return (t) => {
    const loop = t / seconds;
    const swell = 0.62 + 0.22 * Math.sin(loop * Math.PI * 4);
    let sum = 0;
    roots.forEach((frequency, index) => {
      const weight = 0.32 / (1 + index * 0.42);
      sum += Math.sin(2 * Math.PI * frequency * t + index * 0.8) * weight;
      sum += Math.sin(2 * Math.PI * frequency * 2 * t) * weight * 0.16;
    });
    const glint = Math.sin(2 * Math.PI * periodic(frequencies[0] * 4.02, seconds) * t) * shimmer * (0.5 + 0.5 * Math.sin(loop * Math.PI * 6));
    return (sum + glint) * swell * 0.7;
  };
}

function arpeggio(notes: number[], seconds: number, stepSeconds: number): (t: number) => number {
  const snapped = notes.map((note) => periodic(note, seconds));
  const steps = Math.round(seconds / stepSeconds);
  return (t) => {
    let sum = 0;
    for (let step = 0; step < steps; step += 1) {
      const start = step * stepSeconds;
      const local = t - start;
      if (local < 0 || local >= stepSeconds * 1.9) continue;
      const frequency = snapped[step % snapped.length];
      const attack = Math.min(1, local / 0.012);
      const decay = Math.exp(-local * 5.2);
      sum += Math.sin(2 * Math.PI * frequency * local) * attack * decay * 0.34;
      sum += Math.sin(2 * Math.PI * frequency * 2 * local) * attack * decay * 0.08;
    }
    const pad = Math.sin(2 * Math.PI * snapped[0] * t) * 0.11;
    return sum + pad;
  };
}

function pulseBed(seconds: number): (t: number) => number {
  const base = periodic(65, seconds);
  const high = periodic(195, seconds);
  return (t) => {
    const loop = t / seconds;
    const phase = (loop * 8) % 1;
    const thump = Math.exp(-phase * 5.5);
    const sub = Math.sin(2 * Math.PI * base * t) * (0.26 + 0.32 * thump);
    const shimmer = Math.sin(2 * Math.PI * high * t + Math.sin(loop * Math.PI * 2) * 0.7) * 0.14 * (0.6 + 0.4 * Math.sin(loop * Math.PI * 4));
    return sub + shimmer;
  };
}

function chime(seconds: number, base = 660): Float32Array {
  return render(seconds, (t) => {
    const env = Math.exp(-t * 3.8);
    const attack = Math.min(1, t / 0.008);
    return (Math.sin(2 * Math.PI * base * t) * 0.4
      + Math.sin(2 * Math.PI * base * 1.5 * t) * 0.22
      + Math.sin(2 * Math.PI * base * 2 * t) * 0.12 * Math.exp(-t * 6)) * env * attack;
  });
}

function gong(seconds: number): Float32Array {
  return render(seconds, (t) => {
    const env = Math.exp(-t * 2.2);
    return (Math.sin(2 * Math.PI * 98 * t) * 0.34
      + Math.sin(2 * Math.PI * 147 * t) * 0.2
      + Math.sin(2 * Math.PI * 196 * t) * 0.12 * Math.exp(-t * 4)) * env;
  });
}

function typeClick(seconds: number): Float32Array {
  return render(seconds, (t) => {
    if (t > 0.42) return 0;
    const burst = Math.sin(2 * Math.PI * 1100 * t) * Math.exp(-t * 28);
    const second = t > 0.16 ? Math.sin(2 * Math.PI * 880 * (t - 0.16)) * Math.exp(-(t - 0.16) * 30) * 0.7 : 0;
    return (burst + second) * 0.5;
  });
}

function narrationTone(seconds: number, syllables: number): Float32Array {
  // Wordless narration fixture: soft formant-like pulses, not a real voice.
  return render(seconds, (t) => {
    const progress = t / seconds;
    const pulse = Math.max(0, Math.sin(progress * Math.PI * syllables)) ** 2;
    const base = 155 + 35 * Math.sin(progress * Math.PI * 3);
    return (Math.sin(2 * Math.PI * base * t) * 0.3
      + Math.sin(2 * Math.PI * base * 2 * t) * 0.12
      + Math.sin(2 * Math.PI * base * 3 * t) * 0.05) * pulse * 0.75;
  });
}

async function main(): Promise<void> {
  const force = process.argv.includes('--force');
  const outDir = resolve('examples/productions/curiosity-engine-studio/media/audio');
  await mkdir(outDir, { recursive: true });
  const files: Array<{ name: string; buffer: Buffer }> = [
    { name: 'curiosity-pulse.wav', buffer: writeWav(render(TRACK_SECONDS, padChord([110, 164.81, 220, 329.63], TRACK_SECONDS, 0.12))) },
    { name: 'glass-orbit.wav', buffer: writeWav(render(TRACK_SECONDS, padChord([146.83, 196, 293.66, 440], TRACK_SECONDS, 0.09))) },
    { name: 'question-mark.wav', buffer: writeWav(render(TRACK_SECONDS, arpeggio([196, 246.94, 293.66, 369.99, 440, 369.99, 293.66, 246.94], TRACK_SECONDS, 0.25))) },
    { name: 'studio-lantern.wav', buffer: writeWav(render(TRACK_SECONDS, pulseBed(TRACK_SECONDS))) },
    { name: 'curiosity-chime.wav', buffer: writeWav(chime(1.0, 660)) },
    { name: 'soft-gong.wav', buffer: writeWav(gong(1.6)) },
    { name: 'type-click.wav', buffer: writeWav(typeClick(0.5)) },
    { name: 'narration-welcome.wav', buffer: writeWav(narrationTone(2.4, 7)) },
    { name: 'narration-question.wav', buffer: writeWav(narrationTone(2.1, 6)) },
  ];
  for (const file of files) {
    const target = resolve(outDir, file.name);
    if (!force) {
      try {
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
