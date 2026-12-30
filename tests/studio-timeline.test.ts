import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { preflightProduction, resolveProductionAsset } from '../server/production.ts';
import {
  buildTimelineSchedule,
  computeSceneSpans,
  computeWaveform,
  simulateStudioAi,
  snapTimeMs,
  trimClip,
} from '../server/studio.ts';
import {
  addScene,
  applyLookToScene,
  createTransportClock,
  deleteScene,
  duplicateScene,
  ensureStudio,
  moveClipInManifest,
  reorderScene,
  saveEffectsLook,
  setSceneDuration,
  snapMs,
  trimClipInManifest,
} from '../client/studio-core.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const demoRoot = resolve(root, 'examples/productions/curiosity-engine-studio');

async function loadDemo(): Promise<Record<string, any>> {
  return JSON.parse(await readFile(join(demoRoot, 'production.json'), 'utf8')) as Record<string, any>;
}

test('Curiosity Engine: Studio Edition demo cartridge preflights with eight scenes, studio config and web stage', async () => {
  const manifest = await loadDemo();
  const result = await preflightProduction(manifest, demoRoot, {
    exists: async (file) => {
      const target = resolveProductionAsset(demoRoot, file);
      if (!target) return false;
      try {
        return (await stat(target)).isFile();
      } catch {
        return false;
      }
    },
  });
  assert.equal(result.ok, true, JSON.stringify(result.findings));
  assert.equal(result.production?.id, 'curiosity-engine-studio');
  assert.equal(result.production?.title, 'The Curiosity Engine: Studio Edition');
  assert.equal(result.production?.scenes.length, 8);
  assert.equal(result.production?.studio?.schemaVersion, 1);
  assert.equal(result.production?.studio?.tracks.length, 5);
  assert.equal(result.production?.studio?.cues.length, 3);
  assert.equal(result.production?.studio?.looks.length, 3);
  assert.equal(result.production?.studio?.ai.voice.model, 'gpt-live-1.2');
  assert.equal(result.production?.audio?.assets.length, 9);
  assert.equal(result.production?.audio?.mixer?.ducking.enabled, true);
  assert.equal(result.production?.webStage?.pages.length, 8);
  assert.ok(result.production?.scenes.some((scene) => scene.narration?.audioState === 'current'));
  assert.ok(result.production?.studio?.scenes.workshop?.interactive?.length === 1);
  assert.ok(result.production?.scenes.some((scene) => scene.id === 'intermission'));
});

test('multitrack timeline derives synchronized scene spans, tracks, clips and markers', () => {
  const manifest = {
    id: 'timeline-demo',
    revision: 1,
    title: 'Timeline',
    scenes: [
      { id: 'one', title: 'One', body: 'First', visual: 'v1' },
      { id: 'two', title: 'Two', body: 'Second', narration: { script: 'spoken', audio: 'media/audio/n.wav', audioState: 'current' } },
    ],
    visuals: [{ version: 1, id: 'v1', width: 1280, components: [{ kind: 'counter', id: 'c', title: 'C', illustrative: true, source: 's', value: 1 }] }],
    audio: {
      assets: [
        { id: 'bed', file: 'media/audio/bed.wav', kind: 'music', loop: true },
        { id: 'ping', file: 'media/audio/ping.wav', kind: 'sfx' },
      ],
      scenes: { one: { music: 'bed', loop: true } },
      cues: [
        { id: 'ping-cue', name: 'Ping', asset: 'ping', channel: 'sfx', sceneId: 'two', offsetMs: 400, trigger: 'scene-enter', action: 'play' },
        { id: 'exit-cue', name: 'Exit', asset: 'ping', channel: 'sfx', sceneId: 'one', offsetMs: 100, trigger: 'scene-exit', action: 'play' },
      ],
    },
    studio: {
      presentation: { defaultSceneDurationMs: 5000, snapToTimeMs: 250, snapToScenes: true },
      scenes: {
        one: { durationMs: 4000, advance: 'timed', transition: { style: 'fade', durationMs: 300 } },
        two: { durationMs: 6000, advance: 'manual', transition: { style: 'dissolve', durationMs: 500 } },
      },
      tracks: [{ id: 'track-ai', name: 'AI', kind: 'ai' }],
      cues: [
        { id: 'ai-cue', trackId: 'track-ai', kind: 'ai', label: 'Prompt', startMs: 4500, durationMs: 1200, sceneId: 'two', prompt: 'Ask the room' },
        { id: 'visual-cue', trackId: 'track-visual', kind: 'visual', label: 'Reveal', startMs: 1000, durationMs: 500, sceneId: 'one', action: 'canvas-reveal' },
      ],
    },
  };
  const spans = computeSceneSpans(manifest);
  assert.deepEqual(spans.map((span) => [span.sceneId, span.startMs, span.endMs, span.advance]), [
    ['one', 0, 4000, 'timed'],
    ['two', 4000, 10000, 'manual'],
  ]);
  const schedule = buildTimelineSchedule(manifest);
  assert.equal(schedule.durationMs, 10000);
  assert.deepEqual(schedule.tracks.map((track) => track.kind).sort(), ['ai', 'music', 'narration', 'sfx', 'visual']);
  assert.deepEqual(schedule.markers.map((marker) => [marker.sceneId, marker.startMs]), [['one', 0], ['two', 4000]]);
  const allClips = schedule.tracks.flatMap((track) => track.clips);
  const ping = allClips.find((clip) => clip.id === 'audio:ping-cue');
  assert.ok(ping);
  assert.equal(ping?.startMs, 4400);
  const exitCue = allClips.find((clip) => clip.id === 'audio:exit-cue');
  assert.equal(exitCue?.startMs, 4100, 'scene-exit offset is relative to scene end');
  const narration = allClips.find((clip) => clip.id === 'narration:two');
  assert.equal(narration?.startMs, 4000);
  assert.equal(narration?.durationMs, 6000);
  const ai = allClips.find((clip) => clip.id === 'ai-cue');
  assert.equal(ai?.startMs, 4500);
  assert.equal(ai?.prompt, 'Ask the room');
  const visualClip = allClips.find((clip) => clip.id === 'scene:one');
  assert.equal(visualClip?.source, 'scene');
  assert.equal(visualClip?.durationMs, 4000);
});

test('timeline snapping, trimming and waveform previews are deterministic', async () => {
  assert.equal(snapTimeMs(1780, { sceneBoundaries: [0, 2000, 4000], stepMs: 250, thresholdMs: 220 }), 2000);
  assert.equal(snapTimeMs(1180, { sceneBoundaries: [0, 2000, 4000], stepMs: 250, thresholdMs: 220 }), 1250);
  assert.equal(snapTimeMs(900, { sceneBoundaries: [0, 2000], stepMs: 250, thresholdMs: 120 }), 1000);
  assert.equal(snapTimeMs(1240, { sceneBoundaries: [0, 2000], stepMs: 250, thresholdMs: 200 }), 1250);
  const movedStart = trimClip({ startMs: 1000, durationMs: 2000 }, 'start', 300, { minDurationMs: 100 });
  assert.deepEqual(movedStart, { startMs: 1300, durationMs: 1700, trimStartMs: 300, trimEndMs: 0 });
  const trimmedEnd = trimClip({ startMs: 1000, durationMs: 2000 }, 'end', -5000, { minDurationMs: 200 });
  assert.equal(trimmedEnd.durationMs, 200);
  assert.equal(trimmedEnd.startMs, 1000);

  const wav = await readFile(join(demoRoot, 'media/audio/curiosity-pulse.wav'));
  const waveform = computeWaveform(wav, 32);
  assert.equal(waveform.source, 'wav-pcm16');
  assert.equal(waveform.peaks.length, 32);
  assert.ok(waveform.durationMs && waveform.durationMs > 3000);
  assert.ok(waveform.peaks.every((peak) => peak >= 0 && peak <= 1));
  const fallback = computeWaveform(Buffer.from('not a wav file'), 16);
  assert.equal(fallback.source, 'deterministic-fallback');
  assert.equal(fallback.peaks.length, 16);
  assert.deepEqual(fallback, computeWaveform(Buffer.from('not a wav file'), 16));
});

test('offline AI simulation respects allowed actions, scene ids and safety exclusions', async () => {
  const manifest = await loadDemo();
  const next = simulateStudioAi(manifest, { prompt: 'go to next scene', sceneId: 'signal' });
  assert.equal(next.simulated, true);
  assert.equal(next.network, false);
  assert.equal(next.paid, false);
  assert.equal(next.accepted, true);
  assert.equal(next.proposedAction, 'next');
  assert.match(next.reply, /Offline simulation/);

  const goto = simulateStudioAi(manifest, { action: 'goto', actionArgs: { sceneId: 'workshop' } });
  assert.equal(goto.accepted, true);
  assert.equal(goto.proposedAction, 'goto:workshop');

  const unknownScene = simulateStudioAi(manifest, { action: 'goto', actionArgs: { sceneId: 'nowhere' } });
  assert.equal(unknownScene.accepted, false);
  assert.match(unknownScene.refused ?? '', /not part of this presentation/);

  const forbidden = simulateStudioAi(manifest, { action: 'emergency-stop' });
  assert.equal(forbidden.accepted, false);
  assert.match(forbidden.refused ?? '', /outside the safe studio AI action surface/);

  const minimal = JSON.parse(JSON.stringify(manifest));
  minimal.studio.ai.allowedActions = ['previous'];
  const disabled = simulateStudioAi(minimal, { action: 'next' });
  assert.equal(disabled.accepted, false);
  assert.match(disabled.refused ?? '', /not enabled/);
});

test('studio schema validation rejects unknown references and forbidden AI actions', async () => {
  const base = await loadDemo();
  const unknown = JSON.parse(JSON.stringify(base));
  unknown.studio.scenes.missing = { durationMs: 1000 };
  unknown.studio.cues.push({ id: 'bad-cue', trackId: 'track-missing', kind: 'ai', label: 'Bad', startMs: 0, sceneId: 'missing', assetId: 'missing' });
  const result = await preflightProduction(unknown, demoRoot, { exists: () => true });
  assert.equal(result.ok, false);
  const messages = result.findings.map((finding) => finding.message).join('\n');
  assert.match(messages, /studio\.unknown_scene/);
  assert.match(messages, /studio\.cue\.unknown_track/);
  assert.match(messages, /studio\.cue\.unknown_asset/);

  const forbidden = JSON.parse(JSON.stringify(base));
  forbidden.studio.ai.allowedActions = ['next', 'emergency-stop'];
  const checked = await preflightProduction(forbidden, demoRoot, { exists: () => true });
  assert.equal(checked.ok, false);
  assert.ok(checked.findings.some((finding) => finding.code === 'studio.invalid' && finding.message.includes('emergency-stop')));
});

test('client editor helpers mutate scenes, durations, cues, looks and transport deterministically', () => {
  const manifest: any = {
    id: 'client-demo',
    revision: 1,
    title: 'Client demo',
    scenes: [{ id: 'opening', title: 'Opening', body: 'Body', visual: 'opening-visual' }],
    visuals: [{ version: 1, id: 'opening-visual', width: 1280, components: [{ kind: 'counter', id: 'c', title: 'C', illustrative: true, source: 's', value: 1 }] }],
    cues: [{ name: 'Open', action: { verb: 'goto', sceneId: 'opening' } }],
    remoteLayout: { buttons: [{ label: 'Open', action: { verb: 'goto', sceneId: 'opening' }, order: 0 }] },
    media: [],
    references: [],
  };
  ensureStudio(manifest);
  const added = addScene(manifest, { title: 'Second Scene' });
  assert.equal(added.sceneId, 'second-scene');
  assert.equal(added.manifest.scenes.length, 2);
  const duplicated = duplicateScene(added.manifest, added.sceneId);
  assert.equal(duplicated.manifest.scenes.length, 3);
  assert.ok(duplicated.visualId);
  const reordered = reorderScene(duplicated.manifest, added.sceneId, 'up');
  assert.equal(reordered.manifest.scenes[0].id, 'second-scene');
  const timed = setSceneDuration(reordered.manifest, 'second-scene', 12345);
  assert.equal(timed.studio.scenes['second-scene'].durationMs, 12345);
  const deleted = deleteScene(timed, duplicated.sceneId!);
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.manifest.scenes.length, 2);

  const clip = { id: 'cue-1', source: 'studio', kind: 'ai', label: 'Cue', startMs: 1000, durationMs: 2000, trackId: 'track-ai' };
  const withCue = { ...manifest, studio: { ...manifest.studio, cues: [clip] } };
  assert.equal(snapMs(1100, { boundaries: [1000, 2000], thresholdMs: 150 }), 1000);
  const moved = moveClipInManifest(withCue, clip, 1960, { boundaries: [1000, 2000], thresholdMs: 100, stepMs: 0, snapToScenes: false });
  assert.equal(moved.studio.cues[0].startMs, 2000);
  const trimmed = trimClipInManifest(moved, moved.studio.cues[0], 'end', -500);
  assert.equal(trimmed.studio.cues[0].durationMs, 1500);
  const looked = saveEffectsLook(manifest, { name: 'Honey', sceneId: 'lab-fields', params: { world: 'stars' } });
  const applied = applyLookToScene(looked, 'opening', 'Honey');
  assert.equal(applied.studio.scenes.opening.world.sceneId, 'lab-fields');
  assert.equal(applied.studio.scenes.opening.world.look, 'Honey');

  let t = 1000;
  const clock = createTransportClock({ now: () => t, durationMs: 10000 });
  clock.seek(500);
  clock.play();
  t += 2250;
  assert.equal(clock.position(), 2750);
  // Calling setDuration while playing (e.g. during autosave) must preserve elapsed progress.
  clock.setDuration(12000);
  t += 250;
  assert.equal(clock.position(), 3000);
  clock.pause();
  t += 5000;
  assert.equal(clock.position(), 3000);
  clock.setLoopRegion({ startMs: 1000, endMs: 2000 });
  clock.seek(1900);
  clock.play();
  t += 300;
  assert.equal(clock.position(), 1200);
  clock.stop();
  assert.equal(clock.position(), 0);
});
