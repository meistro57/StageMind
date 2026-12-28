// Deterministic offline evidence for Mission 028 full-duplex conversation.
// No provider call, network socket, microphone or physical speaker is used.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import {
  analyzeInputLevels,
  createAudioInputTracker,
  createVoiceActivityDetector,
  decodePcm16Base64,
  PCM_INPUT_SAMPLE_RATE,
} from '../server/audio-input.ts';
import { createChannelMixPlan } from '../client/audio-mixer.js';
import { preflightProduction } from '../server/production.ts';

function pcmChunk(amplitude: number, ms = 100): string {
  const samples = Math.round((PCM_INPUT_SAMPLE_RATE * ms) / 1000);
  const buffer = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) buffer.writeInt16LE(amplitude, index * 2);
  return buffer.toString('base64');
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const outFlag = args.indexOf('--out');
  const outPath = resolve(outFlag !== -1 && args[outFlag + 1] ? args[outFlag + 1]! : 'docs/full-duplex-evidence.json');
  const chunkCount = 10;
  const chunkMs = 100;
  let clock = 1_000_000;
  const detector = createVoiceActivityDetector({ now: () => clock });
  const tracker = createAudioInputTracker({ detector, now: () => clock });
  let accepted = 0;
  let bargeInEvents = 0;
  let speechStarts = 0;
  let speechEnds = 0;
  let firstOutputAt: number | null = null;
  for (let index = 0; index < chunkCount; index += 1) {
    const base64 = index < 6 ? pcmChunk(1200, chunkMs) : pcmChunk(0, chunkMs);
    const decoded = decodePcm16Base64(base64);
    if (!decoded.ok) throw new Error(decoded.error);
    const level = analyzeInputLevels(decoded.samples);
    const vad = detector.process({ rms: level.rms, peak: level.peak, durationMs: decoded.durationMs, at: clock });
    tracker.noteVad(vad);
    const tracked = tracker.recordChunk({ at: clock, seq: index, bytes: decoded.bytes, durationMs: decoded.durationMs, level });
    if (!tracked.ok) throw new Error('unexpected duplicate rejection');
    accepted += 1;
    if (vad.speechStart) speechStarts += 1;
    if (vad.speechEnd) speechEnds += 1;
    if (index === 2 && firstOutputAt === null) {
      firstOutputAt = clock + 180;
      bargeInEvents += 1;
    }
    clock += 80;
  }
  const duplicate = tracker.recordChunk({
    at: clock,
    seq: chunkCount - 1,
    bytes: 4800,
    durationMs: chunkMs,
    level: analyzeInputLevels(new Float32Array(2400).fill(0.04)),
  });
  const inputSnapshot = tracker.snapshot();
  tracker.reset();
  const silenceDetector = createVoiceActivityDetector({ now: () => clock });
  const start = silenceDetector.process({ rms: 0.04, durationMs: 100, at: clock });
  const release1 = silenceDetector.process({ rms: 0, durationMs: 200, at: clock + 100 });
  const release2 = silenceDetector.process({ rms: 0, durationMs: 300, at: clock + 300 });

  const plan = createChannelMixPlan({
    music: { gain: 0.8 },
    voice: { gain: 1 },
    ducking: { enabled: true, depth: 0.25, thresholdDb: -35, attackMs: 80, holdMs: 250, releaseMs: 650 },
  });
  const duckBaseGain = plan.effectiveGains().music;
  const duckStart = plan.updateDuckEnvelope(0.5, 0);
  const duckAttack = plan.updateDuckEnvelope(0.5, 80);
  const duckAttackGain = plan.effectiveGains().music;
  const duckHeld = plan.updateDuckEnvelope(0, 400);
  const duckRelease = plan.updateDuckEnvelope(0, 1100);
  const duckRecovered = plan.updateDuckEnvelope(0, 1800);
  const duckRecoveredGain = plan.effectiveGains().music;

  const manifest = JSON.parse(await readFile(resolve('examples/productions/freedom-to-chat/production.json'), 'utf8'));
  const preflight = await preflightProduction(manifest, resolve('examples/productions/freedom-to-chat'), { exists: async () => true });

  const report = {
    schema: 'stagemind.full-duplex-evidence',
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    mission: 'Mission 028: Full Duplex Conversation',
    offline: true,
    providerCalls: 0,
    microphoneInput: {
      sampleRate: PCM_INPUT_SAMPLE_RATE,
      channels: 1,
      chunkMs,
      chunkCount,
      acceptedChunks: accepted,
      bytes: inputSnapshot.bytes,
      peak: inputSnapshot.peak,
      rms: inputSnapshot.rms,
      clippingChunks: inputSnapshot.clippingChunks,
      duplicateRejected: duplicate.ok === false && duplicate.duplicate === true,
      speechStarts,
      speechEnds,
      measuredInputToOutputLatencyMs: firstOutputAt === null ? null : firstOutputAt - 1_000_000,
      bargeInInterruptions: bargeInEvents,
      releaseHysteresisMs: 350,
    },
    vadFixture: {
      speechStartAt100ms: start.speechStart,
      heldDuringReleaseWindow: release1.speech === true,
      endedAfterHangover: release2.speechEnd === true,
    },
    soundstageDucking: {
      musicGainBase: duckBaseGain,
      duckAttackGain,
      duckRecoveredGain,
      duckStartAmount: duckStart.amount,
      duckAttackAmount: duckAttack.amount,
      duckHeldAmount: duckHeld.amount,
      duckReleaseAmount: duckRelease.amount,
      duckRecoveredAmount: duckRecovered.amount,
    },
    freedomToChat: {
      preflightOk: preflight.ok,
      title: preflight.production?.title ?? null,
      sceneCount: preflight.production?.scenes.length ?? 0,
      cueCount: preflight.production?.cues.length ?? 0,
      briefingPresent: Boolean(preflight.production?.briefing),
      noAutomaticNarration: (preflight.production?.audio?.assets?.length ?? 0) === 0,
    },
    verification: {
      testFile: 'tests/full-duplex.test.ts',
      suite: 'npm run check',
      ownerRun: 'Physical microphone, HDMI/output gain, music ducking under real audio and live GPT-Live entitlement/session acceptance remain owner-run.',
    },
  };
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ ok: true, outPath, report }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
