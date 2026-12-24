import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  AUDIO_CHANNELS,
  CLIPPING_THRESHOLD,
  createChannelMixPlan,
  createDuckingController,
  createAudioMixGraph,
  crossfadeCurveGains,
  dbToLinear,
  fadeCurve,
  normalizeDuckingConfig,
  normalizeMixerPreset,
} from '../client/audio-mixer.js';
import {
  formatDb,
  formatGainPercent,
  metersFromAnalyser,
  readStoredPresets,
  writeStoredPresets,
} from '../client/soundstage.js';
import { preflightProduction } from '../server/production.ts';
import { createProductionRuntime } from '../server/production-runtime.ts';
import { createCartridgeService } from '../server/cartridge.ts';
import { buildAudioPlan, createSoundstageHolder } from '../server/soundstage.ts';
import { settingsFromEnv } from '../server/config.ts';
import { createBus } from '../server/events.ts';
import { createStage, handleStageRoute, loadDeck } from '../server/stage-http.ts';
import { createHandler } from '../server/http.ts';
import type { Bus } from '../server/events.ts';
import type { Deck } from '../server/stage.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const exampleDir = resolve(root, 'examples/productions');
const defaultDeck: Deck = { slides: [{ title: 'Default', body: 'Legacy' }] };

function fakeResolver(files: string[]) {
  const set = new Set(files);
  return { exists: (file: string) => set.has(file) };
}

function audioProduction(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sounding',
    revision: 1,
    title: 'Sounding Show',
    scenes: [
      { id: 'opening', title: 'Opening', body: 'Welcome' },
      { id: 'middle', title: 'Middle', body: 'Middle' },
    ],
    cues: [],
    remoteLayout: { buttons: [] },
    briefing: 'PRIVATE-BRIEFING',
    directorNotes: 'PRIVATE-DIRECTOR-NOTE',
    media: [],
    references: [],
    audio: {
      assets: [
        { id: 'bed', file: 'media/audio/bed.wav', label: 'Bed', kind: 'music', loop: true, volume: 0.5, license: 'Original' },
        { id: 'ping', file: 'media/audio/ping.wav', label: 'Ping', kind: 'sfx', loop: false },
      ],
      mixer: {
        name: 'Test Mix',
        master: { gain: 0.8, muted: false },
        channels: {
          voice: { gain: 1, muted: false, solo: false },
          narration: { gain: 0.9, muted: false, solo: false },
          music: { gain: 0.6, muted: false, solo: false },
          sfx: { gain: 0.7, muted: false, solo: false },
        },
        ducking: { enabled: true, depth: 0.3, thresholdDb: -30, attackMs: 40, holdMs: 100, releaseMs: 200 },
        transitions: { durationMs: 800, crossfadeMs: 1000, curve: 'linear' },
      },
      presets: [
        { name: 'Default', master: { gain: 0.9 }, channels: { music: { gain: 0.5 } }, ducking: { depth: 0.2 } },
      ],
      scenes: {
        opening: { music: 'bed', persistent: true, loop: true, volume: 0.4, fadeCurve: 'linear' },
        middle: { music: 'bed', intermission: true, sfx: ['ping'] },
      },
      cues: [
        { id: 'ping-cue', name: 'Ping', asset: 'ping', channel: 'sfx', sceneId: 'opening', offsetMs: 250, trigger: 'scene-enter' },
        { id: 'visual-ping', name: 'Visual ping', asset: 'ping', channel: 'sfx', sceneId: 'middle', trigger: 'manual', action: 'play' },
      ],
      transitions: { durationMs: 900, crossfadeMs: 1100, curve: 'equal-power' },
    },
    ...overrides,
  };
}

test('four-channel mixer exposes master, per-channel gain/mute/solo, emergency mute and independent mixes', () => {
  assert.deepEqual(AUDIO_CHANNELS, ['voice', 'narration', 'music', 'sfx']);
  const plan = createChannelMixPlan({
    master: { gain: 0.8 },
    voice: { gain: 1 },
    narration: { gain: 0.9 },
    music: { gain: 0.6 },
    sfx: { gain: 0.7 },
  });
  assert.deepEqual(Object.keys(plan.effectiveGains()), ['voice', 'narration', 'music', 'sfx']);
  assert.equal(plan.masterGain(), 0.8);
  plan.setChannelGain('music', 0.5);
  assert.equal(plan.effectiveGains().music, 0.5);
  plan.setMuted('sfx', true);
  assert.equal(plan.effectiveGains().sfx, 0);
  plan.setMuted('sfx', false);
  plan.setSolo('narration', true);
  assert.equal(plan.effectiveGains().narration, 0.9);
  assert.equal(plan.effectiveGains().music, 0);
  assert.equal(plan.effectiveGains().voice, 0);
  plan.setSolo('narration', false);
  plan.setMasterMuted(true);
  assert.equal(plan.masterGain(), 0);
  assert.equal(plan.effectiveGains().voice, 0);
  plan.setMasterMuted(false);
  assert.equal(plan.effectiveGains().voice, 1);
  plan.setEmergencyMute(true);
  assert.equal(plan.masterMuted(), true);
  assert.equal(plan.effectiveGains().music, 0);
  assert.equal(plan.masterGain(), 0);
  // Emergency mute survives preset recall.
  plan.applyPreset({ name: 'Recall', master: { gain: 0.7 }, channels: { music: { gain: 0.4 } } });
  assert.equal(plan.masterMuted(), true);
  assert.equal(plan.snapshot().channels.music.gain, 0.4);
  plan.clearEmergencyMute();
  assert.equal(plan.masterGain(), 0.7);
  assert.equal(plan.effectiveGains().music, 0.4);
  plan.setTransitions({ durationMs: 500, crossfadeMs: 700, curve: 'linear' });
  assert.equal(plan.transitionConfig().curve, 'linear');
  assert.equal(plan.crossfade('voice', 'music', 0.5, { curve: 'linear' })!.fromGain, 0.5);
});

test('meters report peak/RMS and clipping per channel and on the master bus', () => {
  const plan = createChannelMixPlan({ music: { gain: 0.5 }, master: { gain: 1 } });
  plan.updateMeter('music', { peak: 0.5, rms: 0.25, at: 10 });
  let snapshot = plan.snapshot();
  assert.equal(snapshot.channels.music.meter.peak, 0.5);
  assert.equal(snapshot.channels.music.meter.rms, 0.25);
  assert.equal(snapshot.channels.music.clipped, false);
  // Post-fader master peak is 0.5 * 0.5 = 0.25, not clipped.
  assert.ok(Math.abs(snapshot.meters.master.peak - 0.25) < 1e-6);
  assert.equal(snapshot.meters.master.clipped, false);
  // A pre-fader peak above unity is detected as clipping.
  plan.updateMeter('music', { peak: CLIPPING_THRESHOLD + 0.01, rms: 0.4, at: 20 });
  snapshot = plan.snapshot();
  assert.equal(snapshot.channels.music.clipped, true);
  assert.equal(snapshot.channels.music.meter.clippedCount, 1);
  assert.equal(snapshot.channels.music.meter.lastClippedAt, 20);
  assert.equal(snapshot.meters.master.clipped, true);
  plan.resetMeter('music');
  assert.equal(plan.snapshot().channels.music.clipped, false);
  assert.equal(plan.snapshot().channels.music.meter.peak, 0);
  // Master clipping can happen from summed channel meters even without one channel peaking.
  const summed = createChannelMixPlan();
  summed.updateMeter('narration', { peak: 0.6 });
  summed.updateMeter('music', { peak: 0.6 });
  assert.equal(summed.snapshot().meters.master.clipped, true);
});

test('fade curves, crossfades and preset normalisation are bounded and deterministic', () => {
  assert.equal(fadeCurve('linear', 0.25), 0.25);
  assert.ok(Math.abs(fadeCurve('equal-power', 0.5) - Math.SQRT1_2) < 1e-9);
  assert.ok(fadeCurve('exponential', 0.5) > 0.25 && fadeCurve('exponential', 0.5) < 0.75);
  for (const curve of ['linear', 'equal-power', 'exponential']) {
    assert.equal(fadeCurve(curve, 0), 0);
    assert.equal(fadeCurve(curve, 1), 1);
  }
  const equal = crossfadeCurveGains(1, 1, 0.5, 'equal-power');
  assert.ok(Math.abs(equal.fromGain - Math.SQRT1_2) < 1e-9);
  assert.ok(Math.abs(equal.toGain - Math.SQRT1_2) < 1e-9);
  const linear = crossfadeCurveGains(1, 1, 0.25, 'linear');
  assert.equal(linear.fromGain, 0.75);
  assert.equal(linear.toGain, 0.25);
  const preset = normalizeMixerPreset({
    name: '  Loud  ',
    master: { gain: 2, muted: true },
    channels: { music: { gain: -1, solo: true }, unknown: { gain: 0.5 } },
    ducking: { depth: 4, attackMs: -5, releaseMs: 999999 },
  });
  assert.equal(preset.name, 'Loud');
  assert.equal(preset.master.gain, 1);
  assert.equal(preset.master.muted, true);
  assert.equal(preset.channels.music.gain, 0);
  assert.equal(preset.channels.music.solo, true);
  assert.equal(preset.ducking.depth, 1);
  assert.equal(preset.ducking.attackMs, 0);
  assert.equal(preset.ducking.releaseMs, 10000);
  assert.equal(Object.keys(preset.channels).length, 4);
});

test('ducking envelope honours threshold, attack, hold and release without frame-rate dependence', () => {
  const config = normalizeDuckingConfig({
    enabled: true,
    depth: 0.25,
    thresholdDb: -30,
    attackMs: 100,
    holdMs: 200,
    releaseMs: 400,
  });
  const controller = createDuckingController(config);
  const threshold = dbToLinear(-30);
  // Below threshold is silent/unducked.
  assert.equal(controller.update(threshold * 0.5, 0).amount, 0);
  // Speech attack: 50 ms into a 100 ms attack.
  const attackStart = controller.update(threshold * 2, 100);
  assert.equal(attackStart.speech, true);
  assert.equal(attackStart.amount, 0);
  const attackHalf = controller.update(threshold * 2, 150);
  assert.ok(Math.abs(attackHalf.amount - 0.5) < 1e-6);
  const attackFull = controller.update(threshold * 2, 200);
  assert.equal(attackFull.amount, 1);
  assert.ok(Math.abs(attackFull.gain - 0.25) < 1e-6);
  // Hold: speech stops at t=250, hold lasts until t=450.
  controller.update(0, 250);
  const duringHold = controller.update(0, 350);
  assert.equal(duringHold.amount, 1);
  assert.equal(duringHold.speech, false);
  // Release: t=650 is 200/400 through release.
  const releasing = controller.update(0, 650);
  assert.ok(Math.abs(releasing.amount - 0.5) < 1e-6);
  // Complete release.
  const released = controller.update(0, 900);
  assert.equal(released.amount, 0);
  assert.equal(released.gain, 1);
  // Speech detection threshold is respected.
  assert.equal(controller.update(threshold * 0.9, 1000).amount, 0);
  const disabled = createDuckingController({ ...config, enabled: false });
  assert.equal(disabled.update(1, 1000).amount, 0);
  assert.equal(disabled.update(1, 2000).gain, 1);
});

test('mixer plan applies a duck envelope to the music bus only', () => {
  const plan = createChannelMixPlan();
  plan.setChannelGain('music', 0.8);
  plan.configureDucking({ enabled: true, depth: 0.25, thresholdDb: -40, attackMs: 0, holdMs: 0, releaseMs: 0 });
  const ducked = plan.updateDuckEnvelope(1, 100);
  assert.equal(ducked.amount, 1);
  assert.ok(Math.abs(plan.effectiveGains().music - 0.2) < 1e-6);
  assert.equal(plan.effectiveGains().voice, 1);
  assert.equal(plan.snapshot().ducking.state.active, true);
  const released = plan.updateDuckEnvelope(0, 200);
  assert.equal(released.amount, 0);
  assert.ok(Math.abs(plan.effectiveGains().music - 0.8) < 1e-6);
});

test('audio mix graph remains compatible with basic contexts and samples analyser meters when available', () => {
  const ctx = {
    destination: {},
    createGain: () => ({ gain: { value: 1 }, connect() {}, disconnect() {} }),
    createAnalyser: () => ({
      fftSize: 4,
      getFloatTimeDomainData(buffer: Float32Array) {
        buffer.set([0.1, -0.5, 0.25, 0]);
      },
    }),
  };
  const plan = createChannelMixPlan({ music: { gain: 0.5 } });
  const graph = createAudioMixGraph(ctx, plan);
  assert.equal(graph.available, true);
  graph.channel('music');
  const meters = graph.sampleMeters();
  assert.ok(meters && meters.music);
  assert.equal(plan.snapshot().channels.music.meter.peak, 0.5);
  assert.equal(plan.snapshot().channels.music.clipped, false);
  graph.disconnect();
});

test('Soundstage formatting and stored preset helpers stay local and bounded', () => {
  assert.equal(formatGainPercent(0.425), '43%');
  assert.equal(formatGainPercent(2), '100%');
  assert.equal(formatDb(0), '-∞ dB');
  assert.match(formatDb(0.5), /-6\.0 dB/);
  const storage = new Map<string, string>();
  const adapter = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) };
  assert.deepEqual(readStoredPresets(adapter), []);
  writeStoredPresets(adapter, [normalizeMixerPreset({ name: 'One', master: { gain: 0.5 } })]);
  const read = readStoredPresets(adapter);
  assert.equal(read.length, 1);
  assert.equal(read[0]!.name, 'One');
  assert.equal(read[0]!.master.gain, 0.5);
  const analyser = {
    fftSize: 2,
    getFloatTimeDomainData(buffer: Float32Array) {
      buffer.set([0.5, -0.5]);
    },
  };
  assert.deepEqual(metersFromAnalyser(analyser, new Float32Array(2)), { peak: 0.5, rms: 0.5 });
});

test('production preflight accepts audio assets, mixer presets, scene assignments and timed cues', async () => {
  const result = await preflightProduction(
    audioProduction(),
    '/productions/sounding',
    fakeResolver(['media/audio/bed.wav', 'media/audio/ping.wav']),
  );
  assert.equal(result.ok, true, JSON.stringify(result.findings));
  const production = result.production!;
  assert.ok(production.audio);
  assert.equal(production.audio!.assets.length, 2);
  assert.equal(production.audio!.assets[0]!.kind, 'music');
  assert.equal(production.audio!.mixer?.master.gain, 0.8);
  assert.equal(production.audio!.presets.length, 1);
  assert.equal(production.audio!.presets[0]!.name, 'Default');
  assert.equal(production.audio!.scenes.opening!.music, 'bed');
  assert.equal(production.audio!.scenes.middle!.intermission, true);
  assert.equal(production.audio!.cues.length, 2);
  assert.equal(production.audio!.cues[0]!.offsetMs, 250);
  assert.ok(production.media.includes('media/audio/bed.wav'));
  assert.ok(production.media.includes('media/audio/ping.wav'));
  const plan = buildAudioPlan(production)!;
  assert.equal(plan.active, true);
  assert.equal(plan.assets.length, 2);
  assert.equal(plan.assets[0]!.url, '/api/stage/production/audio/bed');
  assert.deepEqual(plan.sceneIds, ['opening', 'middle']);
  assert.equal(plan.scenes.opening!.persistent, true);
  assert.deepEqual(plan.scenes.middle!.sfx, ['ping']);
  assert.equal(plan.cues.length, 2);
  assert.doesNotMatch(JSON.stringify(plan), /PRIVATE-BRIEFING|PRIVATE-DIRECTOR-NOTE/);
});

test('legacy productions without an audio block are unchanged and rejected audio references fail closed', async () => {
  const legacy = audioProduction();
  delete (legacy as Record<string, unknown>).audio;
  const legacyResult = await preflightProduction(legacy, '/productions/legacy', fakeResolver([]));
  assert.equal(legacyResult.ok, true);
  assert.equal(legacyResult.production!.audio, undefined);
  assert.equal(buildAudioPlan(legacyResult.production), null);

  const missing = await preflightProduction(audioProduction(), '/productions/missing', fakeResolver(['media/audio/bed.wav']));
  assert.equal(missing.ok, false);
  assert.ok(missing.findings.some((finding) => finding.code === 'asset.missing' && /ping\.wav/.test(finding.message)));

  const escape = audioProduction();
  (escape.audio as { assets: Array<Record<string, unknown>> }).assets[0]!.file = '../secret.wav';
  const escaped = await preflightProduction(escape, '/productions/escape', fakeResolver(['../secret.wav', 'media/audio/ping.wav']));
  assert.equal(escaped.ok, false);
  assert.ok(escaped.findings.some((finding) => finding.code === 'asset.escape'));

  const badExt = audioProduction();
  (badExt.audio as { assets: Array<Record<string, unknown>> }).assets[0]!.file = 'media/audio/bed.exe';
  const badExtResult = await preflightProduction(badExt, '/productions/ext', fakeResolver(['media/audio/bed.exe', 'media/audio/ping.wav']));
  assert.equal(badExtResult.ok, false);
  assert.ok(badExtResult.findings.some((finding) => finding.code === 'audio.invalid'));

  const unknownAsset = audioProduction();
  (unknownAsset.audio as { scenes: Record<string, Record<string, unknown>> }).scenes.opening!.music = 'ghost';
  const unknownAssetResult = await preflightProduction(unknownAsset, '/productions/ghost', fakeResolver(['media/audio/bed.wav', 'media/audio/ping.wav']));
  assert.equal(unknownAssetResult.ok, false);
  assert.ok(unknownAssetResult.findings.some((finding) => finding.code === 'audio.invalid' && /ghost/.test(finding.message)));

  const unknownCueScene = audioProduction();
  (unknownCueScene.audio as { cues: Array<Record<string, unknown>> }).cues[0]!.sceneId = 'nowhere';
  const unknownCue = await preflightProduction(unknownCueScene, '/productions/cue', fakeResolver(['media/audio/bed.wav', 'media/audio/ping.wav']));
  assert.equal(unknownCue.ok, false);
  assert.ok(unknownCue.findings.some((finding) => finding.code === 'audio.invalid' && /nowhere/.test(finding.message)));

  const inline = audioProduction({
    scenes: [
      { id: 'opening', title: 'Opening', body: '', audio: { music: 'bed', loop: true, persistent: true } },
      { id: 'middle', title: 'Middle', body: '' },
    ],
    audio: {
      assets: [
        { id: 'bed', file: 'media/audio/bed.wav', kind: 'music' },
      ],
    },
  });
  const inlineResult = await preflightProduction(inline, '/productions/inline', fakeResolver(['media/audio/bed.wav']));
  assert.equal(inlineResult.ok, true, JSON.stringify(inlineResult.findings));
  assert.equal(inlineResult.production!.scenes[0]!.audio!.music, 'bed');
  assert.equal(buildAudioPlan(inlineResult.production)!.scenes.opening!.music, 'bed');
});

test('cartridges package audio assets declared only in the audio block and preserve them on import', async () => {
  const sourceRoot = await mkdtemp(join(tmpdir(), 'stagemind-soundstage-src-'));
  const destRoot = await mkdtemp(join(tmpdir(), 'stagemind-soundstage-dst-'));
  try {
    const dir = join(sourceRoot, 'sounding');
    await mkdir(join(dir, 'media', 'audio'), { recursive: true });
    const manifest = audioProduction({ media: [], references: [] });
    await writeFile(join(dir, 'production.json'), JSON.stringify(manifest, null, 2), 'utf8');
    await writeFile(join(dir, 'media', 'audio', 'bed.wav'), Buffer.from('RIFF-BED-AUDIO'), { mode: 0o600 });
    await writeFile(join(dir, 'media', 'audio', 'ping.wav'), Buffer.from('RIFF-PING-AUDIO'), { mode: 0o600 });

    const settings = settingsFromEnv({ PORT: '3051', HOST: '127.0.0.1' } as NodeJS.ProcessEnv);
    const bus = createBus();
    const stage = createStage({ settings, bus, deck: defaultDeck });
    const sourceRuntime = createProductionRuntime({ directory: sourceRoot, stage, bus, defaultDeck });
    const service = createCartridgeService({ productionsDir: sourceRoot, runtime: sourceRuntime });
    const exported = await service.exportProduction('sounding', false);
    assert.equal(exported.ok, true);
    if (!exported.ok) return;
    let archive: Buffer;
    try {
      archive = await readFile(exported.path);
    } finally {
      await exported.cleanup();
    }
    const archiveText = archive.toString('latin1');
    assert.ok(archiveText.includes('media/audio/bed.wav'), 'audio asset must be packaged');
    assert.ok(archiveText.includes('media/audio/ping.wav'), 'sfx asset must be packaged');
    assert.ok(!archiveText.includes('PRIVATE-BRIEFING'), 'private briefing must stay out of sanitized cartridges');

    const destRuntime = createProductionRuntime({ directory: destRoot, stage, bus, defaultDeck });
    const destService = createCartridgeService({ productionsDir: destRoot, runtime: destRuntime });
    const preview = await destService.previewBuffer(archive);
    assert.equal(preview.ok, true, JSON.stringify(preview));
    if (!preview.ok) return;
    assert.equal(preview.preview.summary.id, 'sounding');
    const installed = await destService.install(preview.preview.previewId, {});
    assert.equal(installed.ok, true, JSON.stringify(installed));
    if (!installed.ok) return;
    assert.equal(await readFile(join(destRoot, 'sounding', 'media', 'audio', 'bed.wav'), 'utf8'), 'RIFF-BED-AUDIO');
    const installedManifest = JSON.parse(await readFile(join(destRoot, 'sounding', 'production.json'), 'utf8'));
    assert.equal(installedManifest.audio.assets.length, 2);
    assert.equal(installedManifest.audio.scenes.opening.music, 'bed');
  } finally {
    await rm(sourceRoot, { recursive: true, force: true });
    await rm(destRoot, { recursive: true, force: true });
  }
});

test('the Living Soundstage demonstration cartridge preflights with real offline procedural WAV fixtures', async () => {
  const settings = settingsFromEnv({ PORT: '3052', HOST: '127.0.0.1' } as NodeJS.ProcessEnv);
  const bus = createBus();
  const stage = createStage({ settings, bus, deck: defaultDeck });
  const runtime = createProductionRuntime({ directory: exampleDir, stage, bus, defaultDeck });
  const result = await runtime.preflight('living-soundstage');
  assert.equal(result.ok, true, JSON.stringify(result.findings));
  const production = result.production!;
  assert.equal(production.title, 'Living Soundstage');
  assert.equal(production.audio!.assets.length, 7);
  const titles = new Set(production.scenes.map((scene) => scene.title));
  for (const name of ['Midnight Honey', 'Gravity Well', 'Living Hive', 'Beyond the Known']) {
    assert.ok(titles.has(name), `demo must include scene ${name}`);
  }
  const expectedIds = ['midnight-honey', 'gravity-well', 'living-hive', 'beyond-the-known'];
  for (const id of expectedIds) {
    const asset = production.audio!.assets.find((entry) => entry.id === id);
    assert.ok(asset, `demo must declare ${id}`);
    const bytes = await readFile(resolve(exampleDir, 'living-soundstage', asset!.file));
    assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
    assert.equal(bytes.toString('ascii', 8, 12), 'WAVE');
    assert.ok(bytes.length > 10000, `${id} fixture must contain real audio`);
    assert.doesNotMatch(asset!.license ?? '', /commercial/i);
  }
  assert.equal(production.audio!.scenes['midnight-honey']!.persistent, true);
  assert.equal(production.audio!.scenes.intermission!.intermission, true);
  assert.ok(production.audio!.cues.some((cue) => cue.trigger === 'visual' && cue.syncTo === 'living-hive-visual'));
  assert.ok(production.audio!.presets.length >= 2);
});

test('Soundstage holder latches emergency mute, broadcasts controls and fences show-audio ownership', () => {
  const events: Array<{ type: string; payload: unknown }> = [];
  const bus = { publish: (event: { type: string; payload: unknown }) => events.push(event) } as unknown as Bus;
  const holder = createSoundstageHolder(bus);
  assert.equal(holder.state().emergencyMuted, false);
  const muted = holder.apply({ kind: 'emergency-mute' });
  assert.equal(muted.changed, true);
  assert.equal(holder.state().emergencyMuted, true);
  assert.ok(events.some((event) => event.type === 'audio-command' && (event.payload as { action?: string }).action === 'emergency-mute'));
  assert.equal(holder.apply({ kind: 'emergency-mute' }).changed, false);
  assert.equal(holder.apply({ kind: 'trigger-cue', cueId: 'ping-cue' }).refused, 'emergency master mute is engaged');
  const cleared = holder.apply({ kind: 'clear-emergency-mute' });
  assert.equal(cleared.changed, true);
  assert.equal(holder.state().emergencyMuted, false);

  const first = holder.apply({ kind: 'claim-owner', role: 'stage', clientId: 'stage-one' });
  assert.equal(first.changed, true);
  assert.equal(holder.isOwner('stage-one'), true);
  assert.equal(holder.isOwner('stage-two'), false);
  const second = holder.apply({ kind: 'claim-owner', role: 'stage', clientId: 'stage-two' });
  assert.equal(second.changed, true);
  assert.equal(holder.state().playbackOwner, 'stage-two');
  assert.equal(holder.isOwner('stage-one'), false);
  const ownerEvent = events.filter((event) => event.type === 'audio-owner').at(-1);
  assert.equal((ownerEvent?.payload as { owner?: string; previous?: string }).owner, 'stage-two');
  assert.equal((ownerEvent?.payload as { previous?: string }).previous, 'stage-one');
  assert.equal(holder.apply({ kind: 'claim-owner', role: 'director', clientId: 'dir-client' }).refused, undefined);
  assert.equal(holder.state().playbackRole, 'director');
  assert.equal(holder.apply({ kind: 'claim-owner', role: 'stage', clientId: 'x' }).refused !== undefined, true);
  holder.apply({ kind: 'release-owner', clientId: 'dir-client' });
  assert.equal(holder.state().playbackOwner, null);
  const cue = holder.apply({ kind: 'trigger-cue', cueId: 'ping-cue' });
  assert.equal(cue.changed, true);
  assert.ok(events.some((event) => event.type === 'audio-command' && (event.payload as { action?: string; cueId?: string }).cueId === 'ping-cue'));
});

async function startStageServer(productionsDir: string) {
  const deck = await loadDeck(resolve(root, 'client/deck.json'));
  const settings = settingsFromEnv({ PORT: '3053', HOST: '127.0.0.1' } as NodeJS.ProcessEnv);
  const bus = createBus();
  const stage = createStage({ settings, bus, deck });
  const runtime = createProductionRuntime({ directory: productionsDir, stage, bus, defaultDeck: deck });
  const soundstage = createSoundstageHolder(bus);
  const handler = createHandler({
    settings,
    createSession: async () => ({ id: 'sess_s', sdp: 'v=0' }),
    hangupSession: async () => {},
    stage: (req, res) => handleStageRoute(req, res, { stage, bus, settings, runtime, soundstage }),
  });
  const server = createServer(handler);
  const port = await new Promise<number>((ok) => server.listen(0, '127.0.0.1', () => ok((server.address() as { port: number }).port)));
  (settings as { port: number }).port = port;
  (settings as { origin: string }).origin = `http://127.0.0.1:${port}`;
  return {
    base: `http://127.0.0.1:${port}`,
    stage,
    runtime,
    soundstage,
    close: () => new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections?.(); }),
  };
}

test('stage HTTP serves the active audio plan, declared audio assets, emergency mute and ownership fencing', async () => {
  const app = await startStageServer(exampleDir);
  try {
    const activated = await app.runtime.activate('living-soundstage');
    assert.equal(activated.ok, true);
    const planResponse = await fetch(app.base + '/api/stage/audio/plan');
    assert.equal(planResponse.status, 200);
    const planBody = await planResponse.json();
    assert.equal(planBody.active, true);
    assert.equal(planBody.plan.productionId, 'living-soundstage');
    assert.equal(planBody.plan.assets.length, 7);
    assert.equal(planBody.plan.sceneIds.includes('beyond-the-known'), true);
    assert.doesNotMatch(JSON.stringify(planBody), /Physical HDMI|Living Soundstage demo|briefing/i);

    const audioResponse = await fetch(app.base + '/api/stage/production/audio/midnight-honey');
    assert.equal(audioResponse.status, 200);
    assert.equal(audioResponse.headers.get('content-type'), 'audio/wav');
    assert.equal(audioResponse.headers.get('cache-control'), 'no-store');
    const bytes = Buffer.from(await audioResponse.arrayBuffer());
    assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
    assert.ok(bytes.length > 1000);
    const missing = await fetch(app.base + '/api/stage/production/audio/not-real');
    assert.equal(missing.status, 404);
    const traversal = await fetch(app.base + '/api/stage/production/audio/..%2Fproduction.json');
    assert.equal(traversal.status, 404);

    const mute = await fetch(app.base + '/api/stage/audio/control', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: app.base },
      body: JSON.stringify({ action: 'emergency-mute' }),
    });
    assert.equal(mute.status, 200);
    assert.equal((await mute.json()).changed, true);
    assert.equal(app.soundstage.state().emergencyMuted, true);
    const clear = await fetch(app.base + '/api/stage/audio/control', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: app.base },
      body: JSON.stringify({ action: 'clear-emergency-mute' }),
    });
    assert.equal(clear.status, 200);
    assert.equal(app.soundstage.state().emergencyMuted, false);

    const cue = await fetch(app.base + '/api/stage/audio/control', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: app.base },
      body: JSON.stringify({ action: 'cue', cueId: 'hive-chime-cue' }),
    });
    assert.equal(cue.status, 200);
    const unknownCue = await fetch(app.base + '/api/stage/audio/control', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: app.base },
      body: JSON.stringify({ action: 'cue', cueId: 'ghost-cue' }),
    });
    assert.equal(unknownCue.status, 404);

    const claim = (clientId: string) =>
      fetch(app.base + '/api/stage/audio/owner', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: app.base },
        body: JSON.stringify({ clientId, role: 'stage' }),
      });
    const first = await claim('stage-alpha');
    assert.equal(first.status, 200);
    assert.equal((await first.json()).owns, true);
    const second = await claim('stage-bravo');
    assert.equal(second.status, 200);
    assert.equal((await second.json()).owns, true);
    assert.equal(app.soundstage.state().playbackOwner, 'stage-bravo');
    const release = await fetch(app.base + '/api/stage/audio/owner', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: app.base },
      body: JSON.stringify({ clientId: 'stage-bravo', release: true }),
    });
    assert.equal(release.status, 200);
    assert.equal(app.soundstage.state().playbackOwner, null);
  } finally {
    await app.close();
  }
});

test('production audio import and save package local audio, bump revision, refresh active plan and refuse stale revisions', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stagemind-soundstage-edit-'));
  try {
    const productionDir = join(dir, 'editable');
    await mkdir(join(productionDir, 'media', 'audio'), { recursive: true });
    const manifest = audioProduction({ id: 'editable', revision: 1, media: [], references: [] });
    // Start with a single existing asset so preflight passes.
    await writeFile(join(productionDir, 'production.json'), JSON.stringify({
      ...manifest,
      audio: {
        assets: [{ id: 'bed', file: 'media/audio/bed.wav', kind: 'music', loop: true }],
        scenes: {},
        cues: [],
      },
    }, null, 2), 'utf8');
    await writeFile(join(productionDir, 'media', 'audio', 'bed.wav'), Buffer.from('RIFF-BED'), { mode: 0o600 });

    const settings = settingsFromEnv({ PORT: '3054', HOST: '127.0.0.1' } as NodeJS.ProcessEnv);
    const bus = createBus();
    const stage = createStage({ settings, bus, deck: defaultDeck });
    const runtime = createProductionRuntime({ directory: dir, stage, bus, defaultDeck });
    const activated = await runtime.activate('editable');
    assert.equal(activated.ok, true);

    const imported = await runtime.importAudioAsset!('editable', 'local chime.wav', Buffer.from('RIFF-LOCAL'), { label: 'Local Chime' });
    assert.equal(imported.ok, true, JSON.stringify(imported));
    if (!imported.ok) return;
    assert.equal(imported.asset.label, 'Local Chime');
    assert.equal(imported.revision, 2);
    assert.equal(imported.active, true);
    assert.equal((await stat(join(productionDir, imported.file))).isFile(), true);
    assert.equal(await readFile(join(productionDir, imported.file), 'utf8'), 'RIFF-LOCAL');
    const liveAudio = runtime.active()!.audio!;
    assert.ok(liveAudio.assets.some((asset) => asset.id === imported.asset.id));
    assert.equal(runtime.active()!.revision, 2);

    const saved = await runtime.saveAudioConfig!(
      'editable',
      { ...runtime.active()!.audio!, scenes: { opening: { music: 'bed', persistent: true, loop: true } } },
      2,
    );
    assert.equal(saved.ok, true, JSON.stringify(saved));
    if (!saved.ok) return;
    assert.equal(saved.revision, 3);
    assert.equal(saved.active, true);
    const plan = buildAudioPlan(runtime.active())!;
    assert.equal(plan.scenes.opening!.music, 'bed');
    assert.equal(plan.productionRevision, 3);

    const stale = await runtime.saveAudioConfig!('editable', runtime.active()!.audio!, 2);
    assert.equal(stale.ok, false);
    assert.equal(stale.conflict, true);

    const badExt = await runtime.importAudioAsset!('editable', 'evil.exe', Buffer.from('MZ'));
    assert.equal(badExt.ok, false);
    const traversal = await runtime.importAudioAsset!('editable', '../escape.wav', Buffer.from('RIFF-X'));
    // basename() neutralises the path to escape.wav inside media/audio; it must never land outside.
    if (traversal.ok) {
      assert.match(traversal.file, /^media\/audio\//);
      assert.equal(await readFile(join(productionDir, traversal.file), 'utf8'), 'RIFF-X');
    }
    await assert.rejects(stat(join(dir, 'escape.wav')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Director Soundstage workspace is a honey-themed dedicated workspace with mixer, import, preview, scene, ducking and preset controls', async () => {
  const html = await readFile(resolve(root, 'client/director.html'), 'utf8');
  const directorJs = await readFile(resolve(root, 'client/director.js'), 'utf8');
  const soundstageJs = await readFile(resolve(root, 'client/soundstage.js'), 'utf8');
  const stageJs = await readFile(resolve(root, 'client/stage.js'), 'utf8');
  assert.match(html, /<section class="workspace" data-workspace="soundstage"/);
  assert.match(html, /id="workspace-soundstage-title"[^>]*>Director Soundstage</);
  assert.match(html, /data-workspace-link="soundstage"/);
  assert.match(html, /workspace\[data-workspace="soundstage"\]/);
  assert.match(html, /var\(--hive-honey\)/);
  assert.match(directorJs, /import \{ mountSoundstage \} from '\.\/soundstage\.js'/);
  assert.match(directorJs, /mountSoundstage\(/);
  assert.match(directorJs, /'soundstage'/);
  assert.match(soundstageJs, /createChannelMixPlan/);
  assert.match(soundstageJs, /\/api\/stage\/audio\/plan/);
  assert.match(soundstageJs, /\/api\/production\/audio\/import/);
  assert.match(soundstageJs, /\/api\/stage\/audio\/control/);
  assert.doesNotMatch(soundstageJs, /<script|innerHTML\s*=/i, 'workspace must use safe DOM APIs');

  for (const channel of ['voice', 'narration', 'music', 'sfx']) {
    for (const suffix of ['gain', 'mute', 'solo', 'meter', 'clip']) {
      assert.ok(html.includes(`id="soundstage-${channel}-${suffix}"`), `missing channel control soundstage-${channel}-${suffix}`);
    }
  }
  for (const id of [
    'soundstage-root', 'soundstage-active', 'soundstage-status', 'soundstage-master-gain',
    'soundstage-master-mute', 'soundstage-master-meter', 'soundstage-master-clip',
    'soundstage-emergency-mute', 'soundstage-asset-select', 'soundstage-asset-list',
    'soundstage-import-file', 'soundstage-import-btn', 'soundstage-preview-play',
    'soundstage-preview-stop', 'soundstage-preview-loop', 'soundstage-preview-channel',
    'soundstage-scene-select', 'soundstage-scene-music', 'soundstage-scene-loop',
    'soundstage-scene-persistent', 'soundstage-scene-intermission', 'soundstage-scene-crossfade',
    'soundstage-scene-apply', 'soundstage-scene-save', 'soundstage-crossfade-duration',
    'soundstage-crossfade-curve', 'soundstage-ducking-enabled', 'soundstage-ducking-depth',
    'soundstage-ducking-threshold', 'soundstage-ducking-attack', 'soundstage-ducking-hold',
    'soundstage-ducking-release', 'soundstage-preset-name', 'soundstage-preset-save',
    'soundstage-preset-select', 'soundstage-preset-recall', 'soundstage-cue-list',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `Director Soundstage missing #${id}`);
  }
  assert.match(stageJs, /audio-plan/);
  assert.match(stageJs, /audio-command/);
  assert.match(stageJs, /audio-owner/);
  assert.match(stageJs, /emergency-mute/);
});

test('Soundstage module and audio mixer are served by exact local routes', async () => {
  const app = await startStageServer(exampleDir);
  try {
    const response = await fetch(app.base + '/soundstage.js');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /javascript/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(await response.text(), /mountSoundstage/);
    const unknown = await fetch(app.base + '/soundstage-private.js');
    assert.equal(unknown.status, 404);
  } finally {
    await app.close();
  }
});
