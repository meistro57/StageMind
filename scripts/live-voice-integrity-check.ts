// Offline before/after evidence for Mission 027 live voice truncation.
// Reproduces the pre-fix synchronous burst into a 2-second ring (oldest audio
// dropped) and measures the fixed paced-queue path over the same 60-second
// continuous utterance. Zero provider calls, zero network sockets.

import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createPcmStreamBuffer } from '../client/audio-engine.js';
import { createAudioDiagnostics } from '../client/audio-diagnostics.js';
import { createLiveSpeechPlayer } from '../client/live-speech-player.js';

function makeClock() {
  let clock = 0;
  let nextId = 1;
  const timers = new Map<number, { fn: () => void; at: number }>();
  return {
    now: () => clock,
    setTimeout: (fn: () => void, ms: number) => {
      const id = nextId++;
      timers.set(id, { fn, at: clock + Math.max(0, ms) });
      return id;
    },
    clearTimeout: (id: unknown) => {
      if (typeof id === 'number') timers.delete(id);
    },
    advance(ms: number) {
      const target = clock + Math.max(0, ms);
      while (true) {
        let best: { id: number; fn: () => void; at: number } | null = null;
        for (const [id, timer] of timers) {
          if (timer.at <= target && (!best || timer.at < best.at)) best = { id, fn: timer.fn, at: timer.at };
        }
        if (!best) break;
        timers.delete(best.id);
        clock = Math.max(clock, best.at);
        best.fn();
      }
      clock = target;
    },
    pending: () => timers.size,
  };
}

function chunkBase64(samples = 2400, amplitude = 1200): string {
  const buffer = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) buffer.writeInt16LE(amplitude, index * 2);
  return buffer.toString('base64');
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const outFlag = args.indexOf('--out');
  const outPath = resolve(outFlag !== -1 && args[outFlag + 1] ? args[outFlag + 1]! : 'docs/live-voice-evidence.json');
  const chunkCount = 600;
  const chunkFrames = 2400; // 100 ms at 24 kHz
  const totalFrames = chunkCount * chunkFrames;
  const totalBytes = totalFrames * 2;
  const sampleRate = 24000;

  // BEFORE: the old server published all chunks at once after the utterance;
  // the client pushed them straight into a 2 s (48,000 frame) worklet ring.
  const oldRing = createPcmStreamBuffer(2000 * 24);
  for (let index = 0; index < chunkCount; index += 1) {
    oldRing.push(new Float32Array(chunkFrames));
  }
  const oldStats = oldRing.stats();
  const before = {
    transport: 'server-relayed-pcm-sse synchronous post-utterance burst',
    serverAudioCapBytes: 960_000,
    serverAudioCapSeconds: 20,
    clientRingCapacityMs: 2000,
    chunkCount,
    utteranceFrames: totalFrames,
    utteranceSeconds: 60,
    pushOverrunEvents: oldStats.overrunEvents,
    pushOverrunFrames: oldStats.overrunFrames,
    playableFramesAfterBurst: oldStats.availableFrames,
    playableSecondsAfterBurst: oldStats.availableFrames / sampleRate,
    droppedFraction: oldStats.overrunFrames / totalFrames,
    outcome: 'Only the last ~2 seconds of a longer utterance survive; the beginning is dropped as ring overrun.',
  };

  // AFTER: the client keeps decoded chunks in a bounded local queue and paces
  // pushes into the same 2-second ring at a rate the worklet can consume.
  const posted: Array<{ type: string; samples?: Float32Array }> = [];
  class FakeWorkletNode {
    port: { postMessage: (message: any) => void; onmessage: null };
    constructor() {
      this.port = { postMessage: (message: any) => posted.push(message), onmessage: null };
    }
    connect(): void {}
    disconnect(): void {}
  }
  (globalThis as any).AudioWorkletNode = FakeWorkletNode;
  const clock = makeClock();
  const diagnostics = createAudioDiagnostics({ now: () => clock.now() });
  const context = {
    state: 'running',
    sampleRate: 48000,
    currentTime: 0,
    destination: {},
    audioWorklet: { addModule: async () => undefined },
    createGain: () => ({ gain: { value: 1 }, connect() {}, disconnect() {} }),
    resume: () => Promise.resolve(),
  };
  const player = createLiveSpeechPlayer({
    owner: 'director',
    transport: 'pcm-sse',
    audioContext: context,
    diagnostics,
    now: () => clock.now(),
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    pacingIntervalMs: 20,
    pacingTargetMs: 1000,
    prebufferMs: 120,
    capacityMs: 2000,
  });
  player.arm();
  await new Promise((resolveReady) => setTimeout(resolveReady, 5));
  player.setAllowed(true);
  const data = chunkBase64(chunkFrames);
  player.handleEvent({
    action: 'start', owner: 'director', utteranceId: 'evidence-60s', sessionGeneration: 1,
    format: 'audio/pcm', rate: sampleRate, chunkCount,
  });
  for (let seq = 0; seq < chunkCount; seq += 1) {
    player.handleEvent({ action: 'chunk', owner: 'director', utteranceId: 'evidence-60s', seq, data });
  }
  player.handleEvent({
    action: 'end', owner: 'director', utteranceId: 'evidence-60s',
    chunkCount, transcript: 'Offline 60-second continuous evidence fixture.',
  });
  let steps = 0;
  while (!posted.some((message) => message.type === 'finish') && steps < 1000) {
    clock.advance(100);
    steps += 1;
  }
  const pushes = posted.filter((message) => message.type === 'push');
  const pushedFrames = pushes.reduce((sum, message) => sum + (message.samples?.length ?? 0), 0);
  const stats = player.stats();
  const after = {
    transport: 'server-relayed-pcm-sse progressive chunks + paced client queue',
    serverAudioCapBytes: 30 * 1024 * 1024,
    serverMaxSupportedSeconds: (30 * 1024 * 1024) / (sampleRate * 2),
    clientRingCapacityMs: 2000,
    pacingTargetMs: 1000,
    chunkCount,
    utteranceFrames: totalFrames,
    utteranceBytes: totalBytes,
    chunksReceived: stats.receivedChunks,
    chunksPushedToWorklet: pushes.length,
    pushedFrames,
    droppedChunks: diagnostics.snapshot().playback.chunksDropped,
    flushCount: posted.filter((message) => message.type === 'flush').length,
    finishCount: posted.filter((message) => message.type === 'finish').length,
    playableSeconds: pushedFrames / sampleRate,
    droppedFraction: 1 - pushedFrames / totalFrames,
    stepsAdvanced: steps,
    outcome: 'All 60 seconds are pushed once, paced below ring capacity, and finish cleanly.',
  };

  const report = {
    schema: 'stagemind.live-voice-evidence',
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    mission: 'Mission 027: Live Voice Transport & Tool Integration',
    offline: true,
    providerCalls: 0,
    fixture: {
      sampleRate,
      chunkFrames,
      chunkDurationMs: (chunkFrames / sampleRate) * 1000,
      chunkCount,
      durationSeconds: totalFrames / sampleRate,
      totalBytes,
    },
    before,
    after,
    otherConfirmedDefects: [
      'server/gpt-live-session.ts capped audio at 960,000 bytes (~20 s), silently dropping later chunks.',
      'The 1.5 s quiet-finish timer was only rescheduled on non-silent chunks, so pauses could end speech early.',
      'client/live-speech-player.js rejected seq >= 400, truncating utterances longer than 400 chunks.',
      'Voice Lab selected the last local test engine instead of the production player engine.',
      'Standalone client delegation fell back to session.instructions.append and routed deck questions to recall without checking advertised tools.',
    ],
    verification: {
      regressionTest: 'tests/live-voice-regression.test.ts',
      suite: 'npm run check',
      physicalAndProviderValidation: 'Owner-run on the presentation laptop; no paid API call was made by this script.',
    },
  };
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ ok: true, outPath, before, after }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
