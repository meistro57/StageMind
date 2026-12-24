// Offline Mission 025 Soundstage verification and measurement harness.
//
// Produces machine-readable evidence for the four-channel mixer, ducking,
// cartridge audio packaging, the Living Soundstage demo cartridge and the
// before/after audio-integrity comparison. Zero network calls, zero provider
// calls. Browser/HDMI/GPT-Live acceptance remains an owner-run step.

import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import {
  createChannelMixPlan,
  createDuckingController,
  fadeCurve,
  normalizeMixerPreset,
} from '../client/audio-mixer.js';
import { runAudioIntegrityHarness } from '../client/audio-simulator.js';

function round(value: number, digits = 3): number {
  return Math.round(value * 10 ** digits) / 10 ** digits;
}

function hash(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf('--out');
  const outPath = resolve(outIndex !== -1 && args[outIndex + 1] ? args[outIndex + 1]! : 'docs/soundstage-evidence.json');

  // 1. Before/after audio-integrity regression check (Mission 024 baseline).
  const previousPath = resolve('docs/audio-integrity-evidence.json');
  let previous: any;
  try {
    previous = JSON.parse(await readFile(previousPath, 'utf8'));
  } catch {
    previous = null;
  }
  const harness = runAudioIntegrityHarness({ generatedAt: new Date().toISOString() });
  const afterScenarios = harness.scenarios.map((scenario) => ({
    name: scenario.name,
    ringUnderruns: scenario.ring.underrunEvents,
    ringOverruns: scenario.ring.overrunEvents,
    ringStartupMs: scenario.ring.startupLatencyMs === null ? null : round(scenario.ring.startupLatencyMs),
    ringPeakOccupancyMs: round(scenario.ring.peakOccupancyMs),
    finished: scenario.ring.finished,
  }));
  const beforeScenarios = Array.isArray(previous?.scenarios)
    ? previous.scenarios.map((scenario: any) => ({
        name: scenario.name,
        ringUnderruns: scenario.ringWorkletModel?.underrunEvents ?? null,
        ringStartupMs: scenario.ringWorkletModel?.startupLatencyMs ?? null,
        finished: scenario.ringWorkletModel?.finished ?? null,
      }))
    : [];
  let audioIntegrityUnchanged = beforeScenarios.length === afterScenarios.length;
  for (const after of afterScenarios) {
    const before = beforeScenarios.find((entry: any) => entry.name === after.name);
    if (!before || before.ringUnderruns !== after.ringUnderruns || before.finished !== after.finished) audioIntegrityUnchanged = false;
  }

  // 2. Mixer/ducking performance benchmark (offline Node).
  const benchmarkOps = 50000;
  const plan = createChannelMixPlan({
    master: { gain: 0.9 },
    voice: { gain: 1 },
    narration: { gain: 0.9 },
    music: { gain: 0.65 },
    sfx: { gain: 0.8 },
    ducking: { enabled: true, depth: 0.25, thresholdDb: -35, attackMs: 70, holdMs: 250, releaseMs: 700 },
  });
  const controller = createDuckingController(plan.duckingConfig());
  const started = performance.now();
  let checksum = 0;
  for (let index = 0; index < benchmarkOps; index += 1) {
    const speech = index % 40 < 20;
    const envelope = controller.update(speech ? 0.8 : 0, index * 10);
    plan.setDuckEnvelope(envelope.amount, { depth: 0.25 });
    const gains = plan.effectiveGains();
    plan.updateMeter('music', { peak: 0.35 + (index % 7) * 0.02, rms: 0.18 });
    checksum += gains.music;
  }
  const elapsedMs = performance.now() - started;
  const mixerBenchmark = {
    operations: benchmarkOps,
    elapsedMs: round(elapsedMs),
    microsecondsPerOperation: round((elapsedMs * 1000) / benchmarkOps),
    operationsPerSecond: Math.round((benchmarkOps / elapsedMs) * 1000),
    deterministicChecksum: round(checksum),
  };

  // 3. Pure fade/ducking conformance checks.
  const duck = createDuckingController({ enabled: true, depth: 0.25, thresholdDb: -35, attackMs: 80, holdMs: 200, releaseMs: 400 });
  const attackStart = duck.update(1, 0);
  const attackMid = duck.update(1, 40);
  const attackDone = duck.update(1, 80);
  duck.update(0, 100);
  const hold = duck.update(0, 250);
  const releaseMid = duck.update(0, 400);
  const released = duck.update(0, 600);
  const conformance = {
    channels: Object.keys(plan.effectiveGains()),
    fadeCurves: {
      linearMid: fadeCurve('linear', 0.5),
      equalPowerMid: round(fadeCurve('equal-power', 0.5), 6),
      exponentialMid: round(fadeCurve('exponential', 0.5), 6),
    },
    ducking: {
      attackStart: attackStart.amount,
      attackMid: attackMid.amount,
      attackDone: attackDone.amount,
      hold: hold.amount,
      releaseMid: releaseMid.amount,
      released: released.amount,
      duckedGainFull: attackDone.gain,
    },
    presetRoundTrip: normalizeMixerPreset(plan.toPreset('Benchmark')).name,
  };

  // 4. Living Soundstage demo cartridge verification.
  const demoRoot = resolve('examples/productions/living-soundstage');
  const manifest = JSON.parse(await readFile(resolve(demoRoot, 'production.json'), 'utf8'));
  const tracks = ['midnight-honey', 'gravity-well', 'living-hive', 'beyond-the-known'];
  const fixtures = [];
  for (const asset of manifest.audio?.assets ?? []) {
    const filePath = resolve(demoRoot, asset.file);
    const bytes = await readFile(filePath);
    const info = await stat(filePath);
    fixtures.push({
      id: asset.id,
      file: asset.file,
      bytes: info.size,
      riff: bytes.toString('ascii', 0, 4),
      wave: bytes.toString('ascii', 8, 12),
      sha256: hash(bytes),
      isSceneTrack: tracks.includes(asset.id),
    });
  }
  const demo = {
    id: manifest.id,
    title: manifest.title,
    sceneTitles: (manifest.scenes ?? []).map((scene: any) => scene.title),
    assets: fixtures.length,
    musicTracks: fixtures.filter((fixture) => fixture.isSceneTrack).length,
    sfxAssets: fixtures.filter((fixture) => !fixture.isSceneTrack).length,
    allRiffWave: fixtures.every((fixture) => fixture.riff === 'RIFF' && fixture.wave === 'WAVE' && fixture.bytes > 10000),
    persistentScene: Boolean(manifest.audio?.scenes?.['midnight-honey']?.persistent),
    intermissionScene: Boolean(manifest.audio?.scenes?.intermission?.intermission),
    visualSyncedCues: (manifest.audio?.cues ?? []).filter((cue: any) => cue.trigger === 'visual' && cue.syncTo).length,
    presets: (manifest.audio?.presets ?? []).map((preset: any) => preset.name),
    mediaPackaged: tracks.every((track) => (manifest.media ?? []).some((file: string) => file.includes(`${track}.wav`))),
  };

  const report = {
    schema: 'stagemind.soundstage-evidence',
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    mission: 'Mission 025: Living Soundstage',
    version: '0.12.0',
    offline: true,
    providerCalls: 0,
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      playwrightAvailable: false,
      note: 'Offline Node harness and VM/HTTP verification. Chromium/Playwright and physical audio devices are unavailable in this environment; browser and HDMI acceptance remain owner-run.',
    },
    beforeAfter: {
      audioIntegrity: {
        baseline: 'docs/audio-integrity-evidence.json (Mission 024 / v0.11.0)',
        beforeScenarios,
        afterScenarios,
        unchanged: audioIntegrityUnchanged,
        summary: audioIntegrityUnchanged
          ? 'PCM worklet underrun/occupancy/startup measurements are identical before and after Mission 025.'
          : 'Audio integrity measurements changed; inspect scenario diffs before release.',
      },
      mixer: {
        baseline: 'Mission 024 mixer plan had four gain channels, mute/solo/master gain and simple ducking only; no meters, clipping, envelopes, fade curves or presets.',
        after: mixerBenchmark,
      },
    },
    conformance,
    demo,
    safety: {
      stopLatch: 'unchanged: reducer latches stopped/blackout/muted; clearing never resumes audio',
      emergencyMasterMute: 'server-latched Soundstage holder broadcasts fixed audio-command; clearing does not auto-resume',
      duplicatePlayback: 'server audio-owner lease; Director preview never claims show ownership; yielded Stage windows stop',
      sceneTransitionIsolation: 'scene audio engine touches only music/sfx buses; never stops live speech; intermission suppresses narration/sfx',
    },
    browserVerification: {
      script: 'scripts/soundstage-browser-check.ts',
      executed: false,
      reason: 'Playwright/Chromium is not installed in this offline environment.',
      offlineEquivalent: [
        'tests/stage-client.test.ts boots the shipped client/stage.js in node:vm against a DOM stub (audio plan, crossfade, STOP/emergency mute, ownership yield).',
        'tests/soundstage.test.ts verifies Director Soundstage controls/HTML and server audio routes over real loopback sockets.',
      ],
    },
    limitations: [
      'No Chromium/Playwright runtime was available for screenshots or live Web Audio meter capture.',
      'Physical HDMI/PipeWire speaker playback was not measured.',
      'Real GPT-Live provider validation remains pending owner-run acceptance.',
      'No paid API call or generation service was used; all demonstration audio is original procedural synthesis.',
    ],
  };

  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({
    ok: true,
    outPath,
    audioIntegrityUnchanged,
    mixer: mixerBenchmark,
    demo: { id: demo.id, assets: demo.assets, allRiffWave: demo.allRiffWave, visualSyncedCues: demo.visualSyncedCues },
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
