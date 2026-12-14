import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { settingsFromEnv } from '../server/config.ts';
import { createBus } from '../server/events.ts';
import { createStage } from '../server/stage-http.ts';
import { createProductionRuntime } from '../server/production-runtime.ts';
import { createContinuity } from '../server/continuity.ts';
import { createMemoryCheckpointStore } from '../server/checkpoint-store.ts';
import type { Deck } from '../server/stage.ts';

const defaultDeck: Deck = { slides: [{ title: 'Default', body: 'Legacy' }] };

function manifest(id: string, revision: number, factSlide = 'Opening') {
  return {
    id,
    revision,
    title: `${id} show`,
    scenes: [
      { id: 'opening', title: factSlide, body: 'Opening body' },
      { id: 'problem', title: 'Problem', body: 'Problem body' },
    ],
    cues: [],
    remoteLayout: { buttons: [] },
    briefing: `${id} briefing`,
    directorNotes: `${id} notes`,
    media: [],
    references: [],
    visuals: [],
  };
}

test('continuity follows the active production and revision, so context never leaks across shows', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stagemind-production-context-'));
  try {
    await mkdir(join(dir, 'alpha'), { recursive: true });
    await mkdir(join(dir, 'bravo'), { recursive: true });
    await writeFile(join(dir, 'alpha', 'production.json'), JSON.stringify(manifest('alpha', 1)), 'utf8');
    await writeFile(join(dir, 'bravo', 'production.json'), JSON.stringify(manifest('bravo', 1)), 'utf8');
    const settings = settingsFromEnv({ PORT: '3039', HOST: '127.0.0.1' } as NodeJS.ProcessEnv);
    const bus = createBus();
    const stage = createStage({ settings, bus, deck: defaultDeck });
    const store = createMemoryCheckpointStore();
    const continuity = createContinuity({
      store,
      mode: 'private',
      production: { id: 'default' },
      retentionDefault: true,
    });
    const runtime = createProductionRuntime({
      directory: dir,
      stage,
      bus,
      defaultDeck,
      onActivate: async (summary) => {
        const scope = summary ? `${summary.id}#${summary.revision}` : 'default';
        await continuity.setProduction({ id: scope, ...(summary?.title ? { title: summary.title } : {}) });
      },
    });

    await runtime.activate('alpha');
    const saved = await continuity.checkpoint({
      turns: [{ role: 'user', text: 'ALPHA-ONLY-FACT', completed: true }],
    });
    assert.equal(saved.stored, true);

    await runtime.activate('bravo');
    const bravo = await continuity.status();
    assert.equal(bravo.checkpoint.exists, false, 'production B must not see production A context');

    await runtime.activate('alpha');
    const back = await continuity.status();
    assert.equal(back.checkpoint.exists, true, 'returning to A restores A scope');
    const view = await continuity.view();
    assert.doesNotMatch(JSON.stringify(view), /ALPHA-ONLY-FACT/);
    const resumed = await continuity.resume();
    assert.equal(resumed.ok, true);
    if (resumed.ok) assert.match(resumed.briefing, /ALPHA-ONLY-FACT/);

    runtime.deactivate();
    await writeFile(join(dir, 'alpha', 'production.json'), JSON.stringify(manifest('alpha', 2, 'Opening revised')), 'utf8');
    await runtime.activate('alpha');
    const replaced = await continuity.status();
    assert.equal(replaced.checkpoint.exists, false, 'a new production revision must not silently reuse an old checkpoint');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
