// The generated ambient bed must keep the properties the operator was promised:
// stereo, a real loop seam (no click), headroom under speech (no clipping), and
// speech-friendly gain. This test runs the generator into a temp file and
// inspects the actual PCM, so a future edit that flattens it back into a drone
// or re-introduces a seam is caught rather than discovered in a live show.
//
// It is skipped when ffmpeg is not installed, because the generator writes WAV
// with the Python stdlib but the property checks here only need the file bytes.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function have(cmd: string): boolean {
  try {
    execFileSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const canRun = have('python3');

test('generated bed is stereo, loop-safe, and leaves headroom for speech', { skip: !canRun && 'python3 not installed' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'bed-'));
  const out = join(dir, 'bed.wav');
  try {
    execFileSync('python3', [new URL('../tools/make-bed.py', import.meta.url).pathname, out], { stdio: 'pipe' });

    const buf = readFileSync(out);
    // Parse the canonical 44-byte PCM WAV header rather than trusting the name.
    assert.equal(buf.toString('ascii', 0, 4), 'RIFF', 'must be a RIFF file');
    assert.equal(buf.toString('ascii', 8, 12), 'WAVE', 'must be WAVE');
    const channels = buf.readUInt16LE(22);
    const sampleRate = buf.readUInt32LE(24);
    const bits = buf.readUInt16LE(34);
    assert.equal(channels, 2, 'bed must be stereo');
    assert.equal(sampleRate, 44100, 'bed must be 44.1 kHz');
    assert.equal(bits, 16, 'bed must be 16-bit PCM');

    // Find the data chunk (header layout can differ if a LIST chunk is added).
    let off = 12;
    let dataOff = -1;
    let dataLen = 0;
    while (off + 8 <= buf.length) {
      const id = buf.toString('ascii', off, off + 4);
      const size = buf.readUInt32LE(off + 4);
      if (id === 'data') { dataOff = off + 8; dataLen = size; break; }
      off += 8 + size + (size % 2);
    }
    assert.ok(dataOff > 0 && dataLen > 0, 'must contain a data chunk');

    const frames = Math.floor(dataLen / 4);
    assert.ok(frames > 44100 * 20, `bed must be at least ~20 s, got ${frames / sampleRate} s`);

    const sample = (i: number): [number, number] => {
      const o = dataOff + i * 4;
      return [buf.readInt16LE(o), buf.readInt16LE(o + 2)];
    };

    // Headroom: never clip, and sit well below full scale so speech rides on top.
    let peak = 0;
    let sumSq = 0;
    let stereoDiff = 0;
    for (let i = 0; i < frames; i += 1) {
      const [l, r] = sample(i);
      peak = Math.max(peak, Math.abs(l), Math.abs(r));
      sumSq += l * l + r * r;
      stereoDiff += (l - r) * (l - r);
    }
    const rms = Math.sqrt(sumSq / (frames * 2));
    const diffRms = Math.sqrt(stereoDiff / frames);

    assert.ok(peak < 32767 * 0.6, `peak ${peak} must leave obvious clipping headroom`);
    assert.ok(rms > 500, 'bed must not be near-silent');
    assert.ok(diffRms > 200, 'stereo channels must genuinely differ (real width, not mono duplicated)');

    // Loop seam: the jump from the last frame back to the first must be no larger
    // than a normal step inside the waveform, or playback clicks every cycle.
    // Measure steps in the BODY (middle of the file), not near the start: the
    // start of the file is the fade-in region and is quieter than the body, so
    // sampling there measures the fade rather than the waveform's own slope.
    const typical: number[] = [];
    const mid = Math.floor(frames / 2);
    for (let i = mid; i < Math.min(frames - 1, mid + 4000); i += 1) {
      typical.push(Math.abs(sample(i + 1)[0] - sample(i)[0]));
    }
    typical.sort((a, b) => a - b);
    const typicalStep = typical[Math.floor(typical.length / 2)];
    const seam = Math.abs(sample(0)[0] - sample(frames - 1)[0]);
    assert.ok(
      seam <= typicalStep * 3 + 50,
      `loop seam jump ${seam} must be comparable to a normal step ${typicalStep}, not a click`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
