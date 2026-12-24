import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStudioRehearsalManager } from '../server/studio-rehearsal.ts';
import { createBus } from '../server/events.ts';
import { settingsFromEnv } from '../server/config.ts';
import { createStage } from '../server/stage-http.ts';
import type { Deck } from '../server/stage.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const demoRoot = resolve(root, 'examples/productions/curiosity-engine-studio');

function fixtureManifest(): any {
  return {
    id: 'rehearsal-fixture',
    revision: 1,
    title: 'Rehearsal Fixture',
    scenes: [
      { id: 'one', title: 'One', body: 'First', notes: 'PRIVATE ONE NOTES' },
      { id: 'two', title: 'Two', body: 'Second', notes: 'PRIVATE TWO NOTES' },
    ],
    visuals: [{ version: 1, id: 'v-one', width: 1280, components: [{ kind: 'counter', id: 'c', title: 'C', illustrative: true, source: 's', value: 1 }] }],
    audio: {
      assets: [{ id: 'bed', file: 'media/audio/bed.wav', kind: 'music', loop: true }],
      mixer: { name: 'Mix', master: { gain: 0.9, muted: false }, channels: { voice: { gain: 1, muted: false, solo: false }, narration: { gain: 1, muted: false, solo: false }, music: { gain: 0.5, muted: false, solo: false }, sfx: { gain: 0.8, muted: false, solo: false } }, ducking: { enabled: true, depth: 0.25, thresholdDb: -35, attackMs: 80, holdMs: 250, releaseMs: 650 }, transitions: { durationMs: 1000, crossfadeMs: 1200, curve: 'equal-power' } },
      presets: [],
      scenes: { one: { music: 'bed', loop: true } },
      cues: [{ id: 'ping', name: 'Ping', asset: 'bed', channel: 'sfx', sceneId: 'one', offsetMs: 500, trigger: 'scene-enter', action: 'play' }],
    },
    studio: {
      presentation: { defaultSceneDurationMs: 2000, snapToScenes: true, snapToTimeMs: 250, zoom: 1 },
      scenes: {
        one: { durationMs: 2000, advance: 'timed', transition: { style: 'fade', durationMs: 300 }, world: { sceneId: 'cosmic-gravity', preset: 'deep-orbit' } },
        two: { durationMs: 3000, advance: 'timed', transition: { style: 'dissolve', durationMs: 400 } },
      },
      tracks: [],
      cues: [{ id: 'ai-two', trackId: 'track-ai', kind: 'ai', label: 'Ask room', startMs: 2500, durationMs: 1000, sceneId: 'two', prompt: 'Ask the room' }],
      looks: [],
      ai: {
        presenterInstructions: 'Be brief.',
        presentationKnowledge: 'Knowledge',
        sceneContext: { one: 'Opening context' },
        interactionRules: [],
        allowedActions: ['next', 'previous', 'goto'],
        voice: { speed: 1 },
        discussionPrompts: ['What next?'],
        rehearsalInstructions: ['Rehearse quietly.'],
      },
    },
    media: [],
    references: [],
  };
}

test('isolated rehearsal clock supports timed advancement, pause/resume, seek and cue log', () => {
  let t = 1000;
  const manager = createStudioRehearsalManager({ now: () => t });
  const snapshot = manager.start({ draftId: 'draft-1', manifest: fixtureManifest(), mode: 'timed', playing: true });
  assert.equal(snapshot.sceneId, 'one');
  assert.equal(snapshot.elapsedMs, 0);
  assert.equal(snapshot.playing, true);
  assert.equal(snapshot.mode, 'timed');
  assert.equal(snapshot.durationMs, 5000);
  assert.ok(snapshot.upcomingCues.some((cue) => cue.id === 'audio:ping' && cue.inMs === 500));
  assert.equal(snapshot.notes, 'PRIVATE ONE NOTES\nRehearse quietly.');
  assert.equal((snapshot.mixer as any)?.name, 'Mix');
  assert.equal((snapshot.visual.world as any).sceneId, 'cosmic-gravity');

  t += 600;
  const tick = manager.control(snapshot.id, 'tick')!;
  assert.equal(tick.elapsedMs, 600);
  assert.equal(tick.sceneId, 'one');
  assert.ok(tick.log.some((entry) => entry.type === 'cue' && entry.cueId === 'audio:ping'));

  t += 1500;
  const second = manager.control(snapshot.id, 'tick')!;
  assert.equal(second.elapsedMs, 2100);
  assert.equal(second.sceneId, 'two');
  assert.ok(second.log.some((entry) => entry.type === 'scene-exit' && entry.sceneId === 'one'));
  assert.ok(second.log.some((entry) => entry.type === 'scene-enter' && entry.sceneId === 'two'));
  assert.ok(second.sceneProgress > 0 && second.sceneProgress < 1);

  const paused = manager.control(snapshot.id, 'pause')!;
  assert.equal(paused.playing, false);
  const pausedAt = paused.elapsedMs;
  t += 4000;
  assert.equal(manager.snapshot(snapshot.id)!.elapsedMs, pausedAt);
  const resumed = manager.control(snapshot.id, 'resume')!;
  assert.equal(resumed.playing, true);
  t += 300;
  assert.equal(manager.snapshot(snapshot.id)!.elapsedMs, pausedAt + 300);

  const sought = manager.control(snapshot.id, 'seek', { elapsedMs: 1200 })!;
  assert.equal(sought.elapsedMs, 1200);
  assert.equal(sought.sceneId, 'one');
  assert.ok(sought.log.some((entry) => entry.type === 'seek'));
});

test('manual rehearsal advancement, loop region, simulated AI and cancellation stay isolated from the live stage', async () => {
  let t = 5000;
  const manager = createStudioRehearsalManager({ now: () => t });
  const manifest = fixtureManifest();
  const snapshot = manager.start({ draftId: 'draft-2', manifest, mode: 'manual', playing: false });
  assert.equal(snapshot.sceneId, 'one');
  const next = manager.control(snapshot.id, 'next')!;
  assert.equal(next.sceneId, 'two');
  assert.equal(next.elapsedMs, 2000);
  const previous = manager.control(snapshot.id, 'previous')!;
  assert.equal(previous.sceneId, 'one');
  assert.equal(previous.elapsedMs, 0);
  const goto = manager.control(snapshot.id, 'goto', { sceneId: 'two' })!;
  assert.equal(goto.sceneId, 'two');

  const ai = manager.simulateAi(snapshot.id, { prompt: 'go to next scene' })!;
  assert.equal(ai.result.accepted, true);
  assert.equal(ai.result.proposedAction, 'next');
  assert.ok(ai.snapshot.log.some((entry) => entry.type === 'ai'));
  assert.equal(ai.snapshot.sceneId, 'two');

  const refused = manager.simulateAi(snapshot.id, { action: 'emergency-stop' })!;
  assert.equal(refused.result.accepted, false);

  // Loop regions wrap the authoritative clock in a separate rehearsal session.
  const loopManifest = fixtureManifest();
  loopManifest.studio.presentation.loopRegion = { startMs: 500, endMs: 2000 };
  const loopSession = manager.start({ draftId: 'draft-loop', manifest: loopManifest, mode: 'manual', playing: true });
  t += 2200;
  const looped = manager.control(loopSession.id, 'tick')!;
  assert.ok(looped.elapsedMs >= 500 && looped.elapsedMs < 2000);
  assert.ok(looped.log.some((entry) => entry.type === 'loop'));
  manager.stop(loopSession.id);

  // Real stage + bus on the same process must be untouched by rehearsal.
  const deck: Deck = { slides: [{ title: 'Live', body: 'Live body' }] };
  const settings = settingsFromEnv({ PORT: '3092', HOST: '127.0.0.1' } as NodeJS.ProcessEnv);
  const bus = createBus();
  const events: string[] = [];
  const originalPublish = bus.publish.bind(bus);
  bus.publish = (event) => { events.push(event.type); originalPublish(event); };
  const stage = createStage({ settings, bus, deck });
  const before = stage.state();
  const live = manager.start({ draftId: 'draft-3', manifest: (() => { const m = fixtureManifest(); m.studio.presentation.loopRegion = null; return m; })(), mode: 'timed', playing: true });
  t += 6000;
  manager.control(live.id, 'tick');
  manager.control(live.id, 'next');
  manager.simulateAi(live.id, { prompt: 'next' });
  assert.deepEqual(stage.state(), before, 'rehearsal must not move the live stage');
  assert.deepEqual(events, [], 'rehearsal must not publish live bus events');
  assert.equal(manager.stop(live.id), true);
  assert.equal(manager.snapshot(live.id), null);
  bus.closeAll();
});

test('demo cartridge rehearsal exposes eight scenes, upcoming cues, notes, mixer and visual monitoring', async () => {
  const manifest = JSON.parse(await readFile(join(demoRoot, 'production.json'), 'utf8')) as Record<string, unknown>;
  let t = 0;
  const manager = createStudioRehearsalManager({ now: () => t });
  const snapshot = manager.start({ draftId: 'demo-draft', manifest, mode: 'timed', playing: true });
  assert.equal(snapshot.sceneCount, 8);
  assert.equal(snapshot.sceneId, 'signal');
  assert.ok(snapshot.upcomingCues.length > 0);
  assert.match(snapshot.notes, /Open with the room quiet/);
  assert.ok(snapshot.rehearsalInstructions.length >= 4);
  assert.ok(snapshot.discussionPrompts.length >= 3);
  assert.equal((snapshot.mixer as any).name, 'Curiosity Studio');
  assert.equal((snapshot.visual.world as any).sceneId, 'lab-fields');
  assert.equal(snapshot.visual.documentId, 'signal-visual');
  t = 10000;
  const tick = manager.control(snapshot.id, 'tick')!;
  assert.equal(tick.elapsedMs, 10000);
  assert.equal(tick.sceneId, 'pattern');
  assert.ok(tick.log.filter((entry) => entry.type === 'scene-enter').length >= 2);
});
