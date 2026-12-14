import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { settingsFromEnv } from '../server/config.ts';
import { createHandler } from '../server/http.ts';
import { createBus } from '../server/events.ts';
import { createStage, handleStageRoute } from '../server/stage-http.ts';
import { createProductionRuntime } from '../server/production-runtime.ts';
import { createRehearsalService } from '../server/rehearsal.ts';
import { handleRehearsalRoute } from '../server/rehearsal-http.ts';
import { createLiveCanvas } from '../server/live-visual.ts';
import type { Deck } from '../server/stage.ts';

const defaultDeck: Deck = { slides: [{ title: 'Default', body: 'Legacy' }] };

function manifest(id = 'alpha', revision = 1) {
  return {
    id,
    revision,
    title: `${id} show`,
    scenes: [
      {
        id: 'opening', title: 'Opening', body: 'Opening body', notes: 'private note',
        narration: { script: 'old narration', audio: 'media/narration/opening.wav', audioState: 'current' },
      },
      { id: 'problem', title: 'Problem', body: 'Problem body' },
    ],
    cues: [{ name: 'Problem', action: { verb: 'goto', sceneId: 'problem' } }],
    remoteLayout: { buttons: [{ label: 'Problem', action: { verb: 'goto', sceneId: 'problem' }, order: 0 }] },
    briefing: 'old briefing',
    directorNotes: 'private director notes',
    media: ['media/hero.png', 'media/narration/opening.wav'],
    references: [],
  };
}

async function makeSource(root: string, id = 'alpha') {
  const dir = join(root, id);
  await mkdir(join(dir, 'media', 'narration'), { recursive: true });
  await writeFile(join(dir, 'production.json'), JSON.stringify(manifest(id), null, 2), 'utf8');
  await writeFile(join(dir, 'media', 'hero.png'), 'PNG', 'utf8');
  await writeFile(join(dir, 'media', 'narration', 'opening.wav'), 'OLD-AUDIO', 'utf8');
}

async function startServer(productionsDir: string, draftDir: string) {
  const settings = settingsFromEnv({ PORT: '3045', HOST: '127.0.0.1' } as NodeJS.ProcessEnv);
  const bus = createBus();
  const stage = createStage({ settings, bus, deck: defaultDeck });
  const runtime = createProductionRuntime({ directory: productionsDir, stage, bus, defaultDeck });
  const liveCanvas = createLiveCanvas({
    initialScope: { productionId: 'alpha', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 },
  });
  liveCanvas.setAuthoring(true);
  const service = createRehearsalService({ productionsDir, dir: draftDir, runtime, liveCanvas });
  const handler = createHandler({
    settings,
    createSession: async () => ({ id: 'sess_r', sdp: 'v=0' }),
    hangupSession: async () => {},
    stage: async (req, res) => {
      const rehearsal = await handleRehearsalRoute(req, res, { service, settings });
      if (rehearsal.handled) return rehearsal;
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
    service,
    liveCanvas,
    settings,
    close: () => new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections?.(); }),
  };
}

function post(app: { base: string }, path: string, body: unknown) {
  return fetch(app.base + path, {
    method: 'POST',
    headers: { origin: app.base, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('the director can rehearse and reassemble a new revision over HTTP', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stagemind-rehearsal-http-src-'));
  const drafts = await mkdtemp(join(tmpdir(), 'stagemind-rehearsal-http-drafts-'));
  try {
    await makeSource(root);
    const app = await startServer(root, drafts);
    try {
      const before = app.stage.state();
      const missing = await fetch(app.base + '/api/rehearsal/draft?productionId=alpha&productionRevision=1');
      assert.equal(missing.status, 404);

      const startRes = await post(app, '/api/rehearsal/start', { productionId: 'alpha' });
      assert.equal(startRes.status, 200);
      const started = await startRes.json();
      assert.equal(started.draft.revision, 0);
      assert.equal(started.sourceScenes.length, 2);

      const noteRes = await post(app, '/api/rehearsal/note', {
        productionId: 'alpha', productionRevision: 1, expectedRevision: started.draft.revision,
        sceneId: 'opening', text: 'Slow the opening down',
      });
      assert.equal(noteRes.status, 200);
      const noted = await noteRes.json();

      const correctionRes = await post(app, '/api/rehearsal/correction', {
        productionId: 'alpha', productionRevision: 1, expectedRevision: noted.draft.revision,
        kind: 'scene-title', sceneId: 'opening', value: 'A better opening',
      });
      const corrected = await correctionRes.json();
      const correction = corrected.draft.corrections[0];

      const acceptRes = await post(app, '/api/rehearsal/status', {
        productionId: 'alpha', productionRevision: 1, expectedRevision: corrected.draft.revision,
        id: correction.id, status: 'accepted',
      });
      const accepted = await acceptRes.json();

      const previewRes = await post(app, '/api/rehearsal/preview', {
        productionId: 'alpha', productionRevision: 1, expectedRevision: accepted.draft.revision,
      });
      assert.equal(previewRes.status, 200);
      const preview = await previewRes.json();
      assert.equal(preview.preview.ok, true);
      assert.equal(preview.preview.changes.length, 1);
      assert.equal(preview.preview.target.revision, 2);

      const commitRes = await post(app, '/api/rehearsal/commit', {
        productionId: 'alpha', productionRevision: 1, expectedRevision: accepted.draft.revision, confirmReplace: true,
      });
      assert.equal(commitRes.status, 200);
      const committed = await commitRes.json();
      assert.equal(committed.ok, true);
      assert.equal(committed.installed.revision, 2);
      const installed = JSON.parse(await readFile(join(root, 'alpha', 'production.json'), 'utf8'));
      assert.equal(installed.revision, 2);
      assert.equal(installed.scenes[0].title, 'A better opening');
      assert.deepEqual(app.stage.state(), before, 'rehearsal must not move the live show');
      assert.equal(app.runtime.active(), null, 'rehearsal must not activate');
    } finally {
      await app.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(drafts, { recursive: true, force: true });
  }
});

test('narration audio uploads flow from asset to narration correction', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stagemind-rehearsal-http-audio-'));
  const drafts = await mkdtemp(join(tmpdir(), 'stagemind-rehearsal-http-audio-drafts-'));
  try {
    await makeSource(root);
    const app = await startServer(root, drafts);
    try {
      const startRes = await post(app, '/api/rehearsal/start', { productionId: 'alpha' });
      const started = await startRes.json();

      const assetRes = await fetch(
        `${app.base}/api/rehearsal/asset?productionId=alpha&productionRevision=1&expectedRevision=${started.draft.revision}`,
        {
          method: 'POST',
          headers: { origin: app.base, 'content-type': 'audio/wav', 'x-filename': 'fresh.wav' },
          body: Buffer.from('FRESH-AUDIO'),
        },
      );
      assert.equal(assetRes.status, 200);
      const uploaded = await assetRes.json();
      assert.equal(uploaded.asset.extension, '.wav');

      const correctionRes = await post(app, '/api/rehearsal/correction', {
        productionId: 'alpha', productionRevision: 1, expectedRevision: uploaded.draft.revision,
        kind: 'narration-audio', sceneId: 'opening', assetId: uploaded.asset.id,
      });
      const corrected = await correctionRes.json();
      const correction = corrected.draft.corrections[0];
      const acceptRes = await post(app, '/api/rehearsal/status', {
        productionId: 'alpha', productionRevision: 1, expectedRevision: corrected.draft.revision,
        id: correction.id, status: 'accepted',
      });
      const accepted = await acceptRes.json();

      const previewRes = await post(app, '/api/rehearsal/preview', {
        productionId: 'alpha', productionRevision: 1, expectedRevision: accepted.draft.revision,
      });
      const preview = await previewRes.json();
      assert.equal(preview.preview.ok, true, JSON.stringify(preview.preview.findings));
      assert.ok(preview.preview.narrationFlags.some((flag: { sceneId: string; state: string }) => flag.sceneId === 'opening' && flag.state === 'current'));

      const nonAudio = await fetch(
        `${app.base}/api/rehearsal/asset?productionId=alpha&productionRevision=1&expectedRevision=${accepted.draft.revision}`,
        {
          method: 'POST',
          headers: { origin: app.base, 'content-type': 'image/png', 'x-filename': 'evil.png' },
          body: Buffer.from('PNG'),
        },
      );
      assert.equal(nonAudio.status, 400, 'only local audio replacements are accepted');
    } finally {
      await app.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(drafts, { recursive: true, force: true });
  }
});

test('rehearsal routes require director auth and an exact origin', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stagemind-rehearsal-http-auth-'));
  const drafts = await mkdtemp(join(tmpdir(), 'stagemind-rehearsal-http-auth-drafts-'));
  try {
    await makeSource(root);
    const app = await startServer(root, drafts);
    try {
      const noOrigin = await fetch(app.base + '/api/rehearsal/start', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ productionId: 'alpha' }),
      });
      assert.equal(noOrigin.status, 403);

      let status = 0;
      const req = {
        url: '/api/rehearsal/draft?productionId=alpha&productionRevision=1',
        method: 'GET',
        headers: { host: '10.0.0.9:3045' },
        socket: { remoteAddress: '10.0.0.9' },
      } as unknown as import('node:http').IncomingMessage;
      const res = {
        writeHead(code: number) { status = code; },
        end() {},
      } as unknown as import('node:http').ServerResponse;
      const result = await handleRehearsalRoute(req, res, { service: app.service, settings: app.settings });
      assert.equal(result.handled, true);
      assert.equal(status, 401);
    } finally {
      await app.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(drafts, { recursive: true, force: true });
  }
});

test('the director UI exposes the rehearsal studio workflow', () => {
  const html = readFileSync(resolve('client/director.html'), 'utf8');
  const js = readFileSync(resolve('client/director.js'), 'utf8');
  assert.match(html, /id="rehearsal-start"/);
  assert.match(html, /id="rehearsal-notes"/);
  assert.match(html, /id="rehearsal-reassemble"/);
  assert.match(js, /\/api\/rehearsal\/start/);
});
