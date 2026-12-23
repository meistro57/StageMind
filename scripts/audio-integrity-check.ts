// Offline audio-integrity harness (Mission 024).
//
// Generates deterministic fixtures, runs the browser-independent playback
// model across jitter/burst/render-stall scenarios and writes a machine-readable
// report. It makes zero provider calls and opens zero network sockets.
//
// Usage:
//   node scripts/audio-integrity-check.ts
//   node scripts/audio-integrity-check.ts --out docs/audio-integrity-evidence.json

import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import {
  base64ToInt16,
  createSpeechFixture,
  createSyntheticPcmChunks,
  fixtureSummary,
  generateSinePcm16,
  int16ToBytes,
} from '../client/audio-fixtures.js';
import { runAudioIntegrityHarness } from '../client/audio-simulator.js';

function hashBytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function round(value: number, digits = 3): number {
  return Math.round(value * 10 ** digits) / 10 ** digits;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const outFlag = args.indexOf('--out');
  const outPath = resolve(outFlag !== -1 && args[outFlag + 1] ? args[outFlag + 1]! : 'docs/audio-integrity-evidence.json');

  const sine = generateSinePcm16();
  const speech = createSpeechFixture({ durationSeconds: 6, sampleRate: 24000 });
  const pcm = createSyntheticPcmChunks({ durationSeconds: 8, sampleRate: 24000 });
  const decodedChunks = pcm.chunks.map((chunk) => base64ToInt16(chunk));
  const decoded = new Int16Array(pcm.totalFrames);
  let decodedOffset = 0;
  for (const chunk of decodedChunks) {
    decoded.set(chunk, decodedOffset);
    decodedOffset += chunk.length;
  }
  const workletSource = await readFile(resolve('client/pcm-ring-player.worklet.js'), 'utf8');
  const harness = runAudioIntegrityHarness({ generatedAt: new Date().toISOString() });

  const scenarios = harness.scenarios.map((scenario) => ({
    name: scenario.name,
    description: scenario.description,
    delivery: scenario.delivery,
    baselineNaive: {
      underrunEvents: scenario.naive.underrunEvents,
      underrunMs: round(scenario.naive.underrunMs),
      startupLatencyMs: scenario.naive.startupLatencyMs === null ? null : round(scenario.naive.startupLatencyMs),
      endToEndMs: scenario.naive.endToEndMs === null ? null : round(scenario.naive.endToEndMs),
    },
    baselineEndBuffered: {
      underrunEvents: scenario.endBuffered.underrunEvents,
      startupLatencyMs: scenario.endBuffered.startupLatencyMs === null ? null : round(scenario.endBuffered.startupLatencyMs),
      endToEndMs: scenario.endBuffered.endToEndMs === null ? null : round(scenario.endBuffered.endToEndMs),
      note: 'Waits for the whole utterance before sound starts; no mid-buffer underrun but no streaming.',
    },
    ringWorkletModel: {
      underrunEvents: scenario.ring.underrunEvents,
      underrunMs: round(scenario.ring.underrunMs),
      overrunEvents: scenario.ring.overrunEvents,
      overrunFrames: scenario.ring.overrunFrames,
      startupLatencyMs: scenario.ring.startupLatencyMs === null ? null : round(scenario.ring.startupLatencyMs),
      endToEndMs: scenario.ring.endToEndMs === null ? null : round(scenario.ring.endToEndMs),
      peakOccupancyMs: round(scenario.ring.peakOccupancyMs),
      averageOccupancyMs: round(scenario.ring.averageOccupancyMs),
      adaptivePrebufferMs: scenario.ring.adaptivePrebufferMs === undefined ? null : round(scenario.ring.adaptivePrebufferMs),
      finished: scenario.ring.finished,
    },
  }));

  const report = {
    schema: 'stagemind.audio-integrity-evidence',
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    mission: 'Mission 024: Audio Integrity & Voice Diagnostics Lab',
    offline: true,
    providerCalls: 0,
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      note: 'Offline model and fixture measurements. Physical browser/PipeWire/HDMI behavior is measured in the Director Voice Diagnostics Lab.',
    },
    fixtures: [
      {
        kind: 'continuous-sine',
        sampleRate: 24000,
        durationSeconds: 60,
        frames: sine.length,
        bytes: sine.length * 2,
        sha256: hashBytes(int16ToBytes(sine)),
      },
      { ...fixtureSummary(speech), sha256: hashBytes(speech.wav) },
      { ...fixtureSummary(pcm), sha256: hashBytes(int16ToBytes(decoded)) },
    ],
    beforeAfter: {
      baselineCurrentPlayer: {
        behavior: 'live-speech-player waits for end, then creates one AudioBufferSourceNode; narration uses a single HTML audio element.',
        measurableRisk: 'no streaming start, abrupt cancellation/supersede, AudioContext worklet meters unavailable',
      },
      changedPlayer: {
        behavior: 'live-speech-player streams ordered PCM into AudioWorklet ring buffer when available; AudioBufferSourceNode fallback remains.',
        workletChecks: {
          ringBuffer: /this\.storage/.test(workletSource),
          sampleRateConversion: /this\.step = this\.inputRate \/ this\.contextRate/.test(workletSource),
          adaptivePrebuffer: /this\.prebufferFrames/.test(workletSource) && /adaptive/.test(workletSource),
          underrunRecovery: /underrunEvents/.test(workletSource) && /starved/.test(workletSource),
          boundedOverrun: /overrunEvents/.test(workletSource),
          gainRamp: /gainCurrent/.test(workletSource),
        },
      },
    },
    scenarios,
    voiceLab: {
      workspace: 'voice-lab',
      controls: [
        'local test tone (60 s sine)',
        'prerecorded narration test',
        'synthetic PCM streaming test',
        'simulated network jitter',
        'playback prebuffer',
        'rendering stress test',
        'optional microphone loopback',
        'optional live GPT-Live test (explicit approval required)',
        'reset diagnostics',
        'export diagnostic report as JSON',
      ],
      metrics: [
        'output waveform',
        'buffer occupancy ms',
        'underrun/overrun counters',
        'PCM chunk arrival intervals',
        'network jitter',
        'playback scheduling drift',
        'AudioContext state/sample rate',
        'incoming sample rate',
        'dropped/duplicate chunk counters',
        'interruption counters and reason/component',
        'speech ownership/generation',
        'main-thread performance',
        'FPS/frame-time correlation',
        'audio latency',
        'output peak/RMS',
      ],
    },
    limitations: [
      'This environment has no Chromium/Playwright runtime, so no browser screenshots or physical speaker capture were produced.',
      'No paid GPT-Live call was made; live-provider validation remains owner-approved work.',
      'Physical PipeWire 1.5.85/HDMI 48 kHz behavior must be confirmed in the Director Voice Lab on the presentation laptop.',
    ],
  };

  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({
    ok: true,
    outPath,
    scenarios: scenarios.map((scenario) => ({
      name: scenario.name,
      naiveUnderruns: scenario.baselineNaive.underrunEvents,
      ringUnderruns: scenario.ringWorkletModel.underrunEvents,
      ringStartupMs: scenario.ringWorkletModel.startupLatencyMs,
      endBufferedStartupMs: scenario.baselineEndBuffered.startupLatencyMs,
    })),
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
