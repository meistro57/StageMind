import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { settingsFromEnv } from '../server/config.ts';
import { createBus } from '../server/events.ts';
import { createStage, type Stage } from '../server/stage-http.ts';
import { createProductionRuntime } from '../server/production-runtime.ts';
import type { Deck } from '../server/stage.ts';

const defaultDeck: Deck = { slides: [{ title: 'Default', body: 'Legacy deck' }] };

function chartVisual() {
  return {
    version: 1,
    id: 'chart',
    width: 1280,
    components: [
      {
        kind: 'progressive-text',
        id: 'points',
        title: 'Points',
        illustrative: true,
        source: 'author-authored',
        steps: ['One', 'Two'],
      },
    ],
  };
}

function production(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    revision: 1,
    title: `${id} show`,
    scenes: [
      { id: 'opening', title: 'Opening', body: 'Welcome', notes: 'secret scene note', visual: 'chart' },
      { id: 'problem', title: 'Problem', body: 'The problem' },
    ],
    cues: [{ name: 'Chart', action: { verb: 'canvas-set', documentId: 'chart' } }],
    remoteLayout: {
      buttons: [
        { label: 'Chart', action: { verb: 'canvas-set', documentId: 'chart' }, order: 0 },
        { label: 'Problem', action: { verb: 'goto', sceneId: 'problem' }, order: 1 },
      ],
    },
    briefing: 'secret briefing',
    directorNotes: 'secret director notes',
    media: [],
    references: [],
    visuals: [chartVisual()],
    ...overrides,
  };
}

async function makeLibrary(): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'stagemind-productions-'));
  for (const id of ['alpha', 'bravo']) {
    await mkdir(join(dir, id), { recursive: true });
    await writeFile(join(dir, id, 'production.json'), JSON.stringify(production(id, { revision: id === 'alpha' ? 1 : 2 })), 'utf8');
  }
  await mkdir(join(dir, 'broken'), { recursive: true });
  await writeFile(join(dir, 'broken', 'production.json'), '{not json', 'utf8');
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

function makeStage(): { stage: Stage; bus: ReturnType<typeof createBus>; settings: ReturnType<typeof settingsFromEnv> } {
  const settings = settingsFromEnv({ PORT: '3037', HOST: '127.0.0.1' } as NodeJS.ProcessEnv);
  const bus = createBus();
  return { stage: createStage({ settings, bus, deck: defaultDeck }), bus, settings };
}

test('the library lists only valid productions and preflights by id', async () => {
  const library = await makeLibrary();
  try {
    const { stage, bus } = makeStage();
    const runtime = createProductionRuntime({ directory: library.dir, stage, bus, defaultDeck });
    const list = await runtime.list();
    assert.deepEqual(list.map((entry) => entry.id).sort(), ['alpha', 'bravo']);
    assert.equal(list[0]!.visualCount, 1);
    const alpha = await runtime.preflight('alpha');
    assert.equal(alpha.ok, true);
    const missing = await runtime.preflight('missing');
    assert.equal(missing.ok, false);
    assert.equal(missing.findings[0]!.code, 'manifest.missing');
    const broken = await runtime.preflight('broken');
    assert.equal(broken.ok, false);
  } finally {
    await library.cleanup();
  }
});

test('activation swaps the deck, scene ids, visual and initial canvas without leaking private text', async () => {
  const library = await makeLibrary();
  try {
    const { stage, bus } = makeStage();
    const runtime = createProductionRuntime({ directory: library.dir, stage, bus, defaultDeck });
    const activated = await runtime.activate('alpha');
    assert.equal(activated.ok, true);
    if (!activated.ok) return;
    const state = stage.state();
    assert.equal(state.sceneId, 'opening');
    assert.equal(state.visualId, 'chart');
    assert.equal(state.canvas?.documentId, 'chart');
    assert.equal(state.canvas?.step, 2);
    assert.equal(stage.deck().slides.length, 2);
    const summary = JSON.stringify(runtime.summary());
    assert.doesNotMatch(summary, /secret/, 'briefing, director notes and scene notes must not enter the summary');
    const layout = runtime.layout();
    assert.equal(layout.active, true);
    assert.equal(layout.productionId, 'alpha');
    assert.equal(layout.buttons.length, 2);
    const chartButton = layout.buttons.find((button) => button.label === 'Chart');
    assert.equal((chartButton?.action as { steps?: number }).steps, 2);
    assert.ok(runtime.visual('chart'));
    assert.equal(runtime.visual('missing'), null);
  } finally {
    await library.cleanup();
  }
});

test('scene navigation is stable by scene id, and switching productions resets to the new first scene', async () => {
  const library = await makeLibrary();
  try {
    const { stage, bus } = makeStage();
    const runtime = createProductionRuntime({ directory: library.dir, stage, bus, defaultDeck });
    await runtime.activate('alpha');
    assert.equal(stage.state().canvas?.documentId, 'chart');
    const moved = stage.apply({ type: 'goto-scene', sceneId: 'problem' }, { privileged: true });
    assert.equal(moved.ok, true);
    assert.equal(stage.state().sceneId, 'problem');
    assert.equal(stage.state().visualId, undefined);
    assert.equal(stage.state().canvas, null, 'moving to a scene without a visual must clear the previous scene visual');
    const back = stage.apply({ type: 'goto-scene', sceneId: 'opening' }, { privileged: true });
    assert.equal(back.ok, true);
    assert.equal(stage.state().canvas?.documentId, 'chart', 'returning to a scene with a visual restores its scene visual');
    assert.equal(stage.state().canvas?.step, 2);
    // Live-sketch remains preserved across slide navigation until explicitly cleared.
    stage.apply({ type: 'canvas', command: { type: 'set-document', documentId: 'live-sketch', steps: 1 } }, { privileged: true });
    stage.apply({ type: 'goto-scene', sceneId: 'problem' }, { privileged: true });
    assert.equal(stage.state().canvas?.documentId, 'live-sketch', 'active live-sketch must survive scene navigation');
    const switched = await runtime.activate('bravo');
    assert.equal(switched.ok, true);
    assert.equal(runtime.summary()?.id, 'bravo');
    assert.equal(stage.state().sceneId, 'opening');
    assert.equal(stage.deck().slides.length, 2);
    const deactivated = runtime.deactivate();
    assert.equal(deactivated.ok, true);
    assert.equal(runtime.summary(), null);
    assert.equal(stage.deck().slides[0]!.title, 'Default');
  } finally {
    await library.cleanup();
  }
});

test('STOP refuses production activation and deactivation until it is cleared', async () => {
  const library = await makeLibrary();
  try {
    const { stage, bus } = makeStage();
    const runtime = createProductionRuntime({ directory: library.dir, stage, bus, defaultDeck });
    stage.apply({ type: 'emergency-stop' }, { privileged: true });
    const refused = await runtime.activate('alpha');
    assert.equal(refused.ok, false);
    if (refused.ok) return;
    assert.match(refused.refused ?? '', /stop/i);
    assert.deepEqual(runtime.deactivate(), { ok: false, refused: 'emergency stop is latched' });
    stage.apply({ type: 'clear-emergency' }, { privileged: true });
    assert.equal((await runtime.activate('alpha')).ok, true);
  } finally {
    await library.cleanup();
  }
});

test('a production may not name an undeclared visual or canvas document', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stagemind-productions-'));
  try {
    await mkdir(join(dir, 'bad'), { recursive: true });
    await writeFile(
      join(dir, 'bad', 'production.json'),
      JSON.stringify(production('bad', {
        scenes: [{ id: 'opening', title: 'Opening', body: '', visual: 'missing' }],
        cues: [{ name: 'Ghost', action: { verb: 'canvas-set', documentId: 'missing' } }],
        remoteLayout: { buttons: [{ label: 'Ghost', action: { verb: 'canvas-set', documentId: 'missing' }, order: 0 }] },
      })),
      'utf8',
    );
    const { stage, bus } = makeStage();
    const runtime = createProductionRuntime({ directory: dir, stage, bus, defaultDeck });
    const result = await runtime.preflight('bad');
    assert.equal(result.ok, false);
    assert.ok(result.findings.some((finding) => finding.code === 'scene.unknown_visual'));
    assert.ok(result.findings.some((finding) => finding.code === 'cue.unknown_visual'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the committed example productions preflight and expose different remote layouts', async () => {
  const dir = join(process.cwd(), 'examples', 'productions');
  const { stage, bus } = makeStage();
  const runtime = createProductionRuntime({ directory: dir, stage, bus, defaultDeck });
  const list = await runtime.list();
  assert.deepEqual(list.map((entry) => entry.id).sort(), ['awakening-minds-practice', 'curiosity-engine-studio', 'living-soundstage', 'node-composer-demo', 'showcase', 'stagemind-workshop', 'workshop']);
  const showcase = await runtime.activate('showcase');
  assert.equal(showcase.ok, true);
  const showcaseLayout = runtime.layout();
  assert.ok(showcaseLayout.buttons.some((button) => button.label === 'Reveal'));
  assert.ok(showcaseLayout.buttons.some((button) => (button.action as { documentId?: string }).documentId === 'showcase-data'));
  const workshop = await runtime.activate('workshop');
  assert.equal(workshop.ok, true);
  const workshopLayout = runtime.layout();
  assert.ok(workshopLayout.buttons.some((button) => button.label === 'Reveal agenda'));
  assert.notDeepEqual(
    workshopLayout.buttons.map((button) => button.label),
    showcaseLayout.buttons.map((button) => button.label),
    'the two productions must produce different remote layouts',
  );
});

test('the live canvas id is reserved and cannot be shipped in a production cartridge', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stagemind-productions-'));
  try {
    await mkdir(join(dir, 'alpha'), { recursive: true });
    await writeFile(
      join(dir, 'alpha', 'production.json'),
      JSON.stringify(production('alpha', {
        visuals: [{ version: 1, id: 'live-sketch', width: 1280, components: [{ kind: 'counter', id: 'c', title: 'C', illustrative: true, source: 'x', value: 1 }] }],
      })),
      'utf8',
    );
    const { stage, bus } = makeStage();
    const runtime = createProductionRuntime({ directory: dir, stage, bus, defaultDeck });
    const result = await runtime.preflight('alpha');
    assert.equal(result.ok, false);
    assert.ok(result.findings.some((finding) => finding.code === 'visual.reserved_id'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
