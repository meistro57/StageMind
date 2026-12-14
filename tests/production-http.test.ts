import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { settingsFromEnv } from '../server/config.ts';
import { createHandler } from '../server/http.ts';
import { createBus } from '../server/events.ts';
import { createStage, handleStageRoute, loadDeck } from '../server/stage-http.ts';
import { createPairing } from '../server/pairing.ts';
import { handleRemoteRoute } from '../server/remote.ts';
import { createProductionRuntime } from '../server/production-runtime.ts';
import { handleProductionRoute } from '../server/production-http.ts';
import { createShowControl } from '../server/show-tools.ts';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const deck = await loadDeck(resolve(root, 'client/deck.json'));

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

function manifest(id: string) {
  return {
    id,
    revision: 3,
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
  };
}

async function start() {
  const dir = await mkdtemp(join(tmpdir(), 'stagemind-production-http-'));
  await mkdir(join(dir, 'alpha'), { recursive: true });
  await writeFile(join(dir, 'alpha', 'production.json'), JSON.stringify(manifest('alpha')), 'utf8');
  const settings = settingsFromEnv({ PORT: '3038', HOST: '127.0.0.1' } as NodeJS.ProcessEnv);
  const bus = createBus();
  const stage = createStage({ settings, bus, deck });
  const pairing = createPairing();
  const runtime = createProductionRuntime({ directory: dir, stage, bus, defaultDeck: deck });
  const showControl = createShowControl(false);
  const handler = createHandler({
    settings,
    createSession: async () => ({ id: 'sess_p', sdp: 'v=0' }),
    hangupSession: async () => {},
    stage: async (req, res) => {
      const production = await handleProductionRoute(req, res, { runtime, settings, stage, showControl });
      if (production.handled) return production;
      const remote = await handleRemoteRoute(req, res, { stage, bus, settings, pairing, runtime });
      if (remote.handled) return remote;
      return handleStageRoute(req, res, { stage, bus, settings, runtime });
    },
  });
  const server = createServer(handler);
  const port = await new Promise<number>((ok) => server.listen(0, '127.0.0.1', () => ok((server.address() as { port: number }).port)));
  (settings as { port: number }).port = port;
  (settings as { origin: string }).origin = `http://127.0.0.1:${port}`;
  return {
    base: `http://127.0.0.1:${port}`,
    stage,
    runtime,
    dir,
    close: async () => {
      await new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections?.(); });
      await rm(dir, { recursive: true, force: true });
    },
  };
}

async function post(base: string, path: string, body: unknown) {
  return fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify(body),
  });
}

test('the director can list, preflight, activate and deactivate a production over HTTP', async () => {
  const app = await start();
  try {
    const list = await (await fetch(app.base + '/api/production/list')).json();
    assert.equal(list.productions.length, 1);
    assert.equal(list.productions[0].id, 'alpha');

    const preflight = await post(app.base, '/api/production/preflight', { id: 'alpha' });
    assert.equal(preflight.status, 200);
    assert.equal((await preflight.json()).ok, true);

    const activated = await post(app.base, '/api/production/activate', { id: 'alpha' });
    assert.equal(activated.status, 200);
    assert.equal(app.stage.state().sceneId, 'opening');
    const active = await (await fetch(app.base + '/api/production/active')).json();
    assert.equal(active.active.id, 'alpha');
    assert.doesNotMatch(JSON.stringify(active), /secret/);

    const visual = await (await fetch(app.base + '/api/stage/visual/chart')).json();
    assert.equal(visual.document.id, 'chart');

    const deactivated = await post(app.base, '/api/production/deactivate', {});
    assert.equal(deactivated.status, 200);
    assert.equal(app.stage.state().sceneId, undefined);
  } finally {
    await app.close();
  }
});

test('the paired remote receives the dynamic layout without private text and refuses stale revisions', async () => {
  const app = await start();
  try {
    await post(app.base, '/api/production/activate', { id: 'alpha' });
    const layout = await (await fetch(app.base + '/api/remote/layout')).json();
    assert.equal(layout.active, true);
    assert.equal(layout.productionId, 'alpha');
    assert.equal(layout.revision, 3);
    assert.equal(layout.buttons.length, 2);
    assert.doesNotMatch(JSON.stringify(layout), /secret|briefing|directorNotes|scene note/);

    const revision = app.stage.state().revision;
    const stale = await post(app.base, '/api/remote/command', {
      type: 'goto-scene',
      sceneId: 'problem',
      expectedRevision: revision,
      productionRevision: 999,
    });
    assert.equal(stale.status, 409);
    const staleBody = await stale.json();
    assert.equal(staleBody.stale, true);
    assert.equal(app.stage.state().sceneId, 'opening');

    const fresh = await post(app.base, '/api/remote/command', {
      type: 'goto-scene',
      sceneId: 'problem',
      expectedRevision: revision,
      productionRevision: 3,
    });
    assert.equal(fresh.status, 200);
    assert.equal(app.stage.state().sceneId, 'problem');
  } finally {
    await app.close();
  }
});

test('a non-director cannot read or activate productions', async () => {
  const app = await start();
  try {
    let status = 0;
    const req = {
      url: '/api/production/list',
      method: 'GET',
      headers: { host: '10.0.0.9:3038' },
      socket: { remoteAddress: '10.0.0.9' },
    } as unknown as import('node:http').IncomingMessage;
    const res = {
      writeHead(code: number) { status = code; },
      end() {},
    } as unknown as import('node:http').ServerResponse;
    const settings = settingsFromEnv({ PORT: '3038', HOST: '127.0.0.1' } as NodeJS.ProcessEnv);
    const result = await handleProductionRoute(req, res, { runtime: app.runtime, settings, stage: app.stage, showControl: createShowControl(false) });
    assert.equal(result.handled, true);
    assert.equal(status, 401);
  } finally {
    await app.close();
  }
});

test('the director and remote expose production selection and dynamic cues without private fields', () => {
  const directorHtml = readFileSync(resolve('client/director.html'), 'utf8');
  const directorJs = readFileSync(resolve('client/director.js'), 'utf8');
  const remoteHtml = readFileSync(resolve('client/remote.html'), 'utf8');
  const remoteJs = readFileSync(resolve('client/remote.js'), 'utf8');
  assert.match(directorHtml, /id="production-select"/);
  assert.match(directorHtml, /id="production-preflight"/);
  assert.match(directorHtml, /id="production-activate"/);
  assert.match(directorJs, /\/api\/production\/activate/);
  assert.match(remoteHtml, /id="production-pad"/);
  assert.match(remoteJs, /\/api\/remote\/layout/);
  assert.match(remoteJs, /productionRevision/);
  for (const text of [directorHtml, remoteHtml, remoteJs]) assert.doesNotMatch(text, /directorNotes/);
  assert.doesNotMatch(remoteHtml, /briefing/i);
  assert.doesNotMatch(remoteJs, /briefing/i);
});

test('AI show control is opt-in and uses the same reducer as the director and remote', async () => {
  const app = await start();
  try {
    const disabled = await (await fetch(app.base + '/api/show/ai')).json();
    assert.equal(disabled.enabled, false);
    const refused = await post(app.base, '/api/show/tools', { tool: 'read_show_state', arguments: '{}' });
    assert.equal(refused.status, 409);
    const enabled = await post(app.base, '/api/show/ai', { enabled: true });
    assert.equal(enabled.status, 200);
    const state = await post(app.base, '/api/show/tools', { tool: 'read_show_state', arguments: '{}' });
    assert.equal(state.status, 200);
    assert.doesNotMatch(JSON.stringify(await state.json()), /secret/);
    const before = app.stage.state().slide;
    const next = await post(app.base, '/api/show/tools', { tool: 'request_show_action', arguments: '{"action":"next"}' });
    assert.equal(next.status, 200);
    assert.equal(app.stage.state().slide, before + 1);
    const stop = await post(app.base, '/api/show/tools', { tool: 'request_show_action', arguments: '{"action":"emergency-stop"}' });
    assert.equal(stop.status, 409);
  } finally {
    await app.close();
  }
});
