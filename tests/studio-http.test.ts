import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { settingsFromEnv } from '../server/config.ts';
import { createHandler } from '../server/http.ts';
import { createBus } from '../server/events.ts';
import { createStage, handleStageRoute } from '../server/stage-http.ts';
import { createProductionRuntime } from '../server/production-runtime.ts';
import { handleProductionRoute } from '../server/production-http.ts';
import { createShowControl } from '../server/show-tools.ts';
import { createStudioService } from '../server/studio.ts';
import { createStudioRehearsalManager } from '../server/studio-rehearsal.ts';
import { handleStudioRoute } from '../server/studio-http.ts';
import type { Deck } from '../server/stage.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const demoRoot = resolve(root, 'examples/productions/curiosity-engine-studio');
const defaultDeck: Deck = { slides: [{ title: 'Default', body: 'Legacy' }] };

async function startServer() {
  const baseDir = await mkdtemp(join(tmpdir(), 'stagemind-studio-http-'));
  const productionsDir = join(baseDir, 'productions');
  const studioDir = join(baseDir, 'studio');
  await cp(demoRoot, join(productionsDir, 'curiosity-engine-studio'), { recursive: true });
  const settings = settingsFromEnv({ PORT: '3093', HOST: '127.0.0.1' } as NodeJS.ProcessEnv);
  const bus = createBus();
  const stage = createStage({ settings, bus, deck: defaultDeck });
  const runtime = createProductionRuntime({ directory: productionsDir, stage, bus, defaultDeck });
  const showControl = createShowControl(false);
  const service = createStudioService({ productionsDir, studioDir, runtime });
  const rehearsal = createStudioRehearsalManager();
  const handler = createHandler({
    settings,
    createSession: async () => ({ id: 'sess_s', sdp: 'v=0' }),
    hangupSession: async () => {},
    stage: async (req, res) => {
      const studio = await handleStudioRoute(req, res, { service, rehearsal, settings });
      if (studio.handled) return studio;
      const production = await handleProductionRoute(req, res, { runtime, settings, stage, showControl });
      if (production.handled) return production;
      return handleStageRoute(req, res, { stage, bus, settings, runtime });
    },
  });
  const server = createServer(handler);
  const port = await new Promise<number>((ok) => server.listen(0, '127.0.0.1', () => ok((server.address() as { port: number }).port)));
  (settings as { port: number }).port = port;
  (settings as { origin: string }).origin = `http://127.0.0.1:${port}`;
  const base = `http://127.0.0.1:${port}`;
  return {
    base,
    stage,
    runtime,
    service,
    rehearsal,
    productionsDir,
    close: async () => {
      bus.closeAll();
      await new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections?.(); });
      await rm(baseDir, { recursive: true, force: true });
    },
  };
}

function post(app: { base: string }, path: string, body: unknown, withOrigin = true) {
  return fetch(app.base + path, {
    method: 'POST',
    headers: { ...(withOrigin ? { origin: app.base } : {}), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('studio HTTP workspace supports drafts, assets, validation, offline AI, rehearsal, export/import and isolated publish', async () => {
  const app = await startServer();
  try {
    const liveBefore = app.stage.state();

    const studioPage = await fetch(app.base + '/studio');
    assert.equal(studioPage.status, 200);
    const studioHtml = await studioPage.text();
    assert.match(studioHtml, /Cartridge Studio/);
    assert.match(studioHtml, /app-version/);
    assert.equal((await fetch(app.base + '/studio.js')).status, 200);
    assert.equal((await fetch(app.base + '/studio-core.js')).status, 200);
    assert.equal((await fetch(app.base + '/studio.css')).status, 200);

    const missingOrigin = await post(app, '/api/studio/drafts/create', { title: 'No origin' }, false);
    assert.equal(missingOrigin.status, 403);

    const created = await post(app, '/api/studio/drafts/create', { title: 'HTTP Studio Draft' });
    assert.equal(created.status, 200);
    const createdBody = await created.json();
    const draftId = createdBody.draft.draftId as string;
    assert.equal(createdBody.view.manifest.title, 'HTTP Studio Draft');
    assert.ok(createdBody.view.timeline.tracks.length >= 5);

    const listed = await (await fetch(app.base + '/api/studio/drafts')).json();
    assert.equal(listed.drafts.length, 1);

    const saved = await post(app, `/api/studio/drafts/${draftId}/save`, {
      manifest: { ...createdBody.view.manifest, title: 'Saved over HTTP' },
      expectedRevision: createdBody.view.draft.revision,
      autosave: true,
    });
    assert.equal(saved.status, 200);
    const savedBody = await saved.json();
    assert.equal(savedBody.view.manifest.title, 'Saved over HTTP');

    const undone = await post(app, `/api/studio/drafts/${draftId}/undo`, { expectedRevision: savedBody.view.draft.revision });
    assert.equal(undone.status, 200);
    const undoneBody = await undone.json();
    assert.equal(undoneBody.view.manifest.title, 'HTTP Studio Draft');
    const redone = await post(app, `/api/studio/drafts/${draftId}/redo`, { expectedRevision: undoneBody.view.draft.revision });
    assert.equal(redone.status, 200);
    assert.equal((await redone.json()).view.manifest.title, 'Saved over HTTP');

    const wav = await readFile(join(demoRoot, 'media/audio/curiosity-chime.wav'));
    const upload = await fetch(`${app.base}/api/studio/drafts/${draftId}/assets?filename=chime-upload.wav&kind=audio&audioKind=sfx`, {
      method: 'POST',
      headers: { origin: app.base, 'content-type': 'audio/wav' },
      body: wav,
    });
    assert.equal(upload.status, 200);
    const uploadBody = await upload.json();
    assert.equal(uploadBody.duplicate, false);
    assert.equal(uploadBody.asset.path, 'media/audio/chime-upload.wav');
    const secondUpload = await fetch(`${app.base}/api/studio/drafts/${draftId}/assets?filename=chime-copy.wav&kind=audio`, {
      method: 'POST',
      headers: { origin: app.base, 'content-type': 'audio/wav' },
      body: wav,
    });
    const secondBody = await secondUpload.json();
    assert.equal(secondBody.duplicate, true);
    assert.equal(secondBody.duplicateOf, 'media/audio/chime-upload.wav');

    const assetReport = await (await fetch(`${app.base}/api/studio/drafts/${draftId}/assets`)).json();
    assert.ok(assetReport.assets.some((asset: any) => asset.path === 'media/audio/chime-upload.wav' && asset.declared === true));
    const waveform = await (await fetch(`${app.base}/api/studio/waveform?draftId=${draftId}&path=media%2Faudio%2Fchime-upload.wav&bins=16`)).json();
    assert.equal(waveform.waveform.peaks.length, 16);
    assert.equal(waveform.waveform.source, 'wav-pcm16');
    const assetResponse = await fetch(`${app.base}/api/studio/asset?draftId=${draftId}&path=media%2Faudio%2Fchime-upload.wav`);
    assert.equal(assetResponse.status, 200);
    assert.equal(assetResponse.headers.get('content-type'), 'audio/wav');
    assert.equal((await assetResponse.arrayBuffer()).byteLength, wav.length);

    const validation = await fetch(`${app.base}/api/studio/drafts/${draftId}/validate`);
    assert.equal(validation.status, 200);
    assert.equal((await validation.json()).ok, true);

    const simulated = await post(app, `/api/studio/drafts/${draftId}/ai/simulate`, { prompt: 'next scene' });
    assert.equal(simulated.status, 200);
    const simulatedBody = await simulated.json();
    assert.equal(simulatedBody.simulated, true);
    assert.equal(simulatedBody.paid, false);
    assert.equal(simulatedBody.result.accepted, true);

    // Import the demo cartridge as an editable draft.
    const opened = await post(app, '/api/studio/drafts/from-production', { productionId: 'curiosity-engine-studio' });
    assert.equal(opened.status, 200);
    const openedBody = await opened.json();
    const demoDraftId = openedBody.draft.draftId as string;
    assert.equal(openedBody.view.manifest.scenes.length, 8);

    const rehearsalStart = await post(app, '/api/studio/rehearsal/start', { draftId: demoDraftId, mode: 'timed' });
    assert.equal(rehearsalStart.status, 200);
    const rehearsalBody = await rehearsalStart.json();
    assert.equal(rehearsalBody.isolated, true);
    assert.equal(rehearsalBody.snapshot.sceneCount, 8);
    assert.equal(rehearsalBody.snapshot.sceneId, 'signal');
    const sessionId = rehearsalBody.sessionId as string;
    const paused = await post(app, '/api/studio/rehearsal/control', { sessionId, action: 'pause' });
    assert.equal(paused.status, 200);
    assert.equal((await paused.json()).snapshot.playing, false);
    const jumped = await post(app, '/api/studio/rehearsal/control', { sessionId, action: 'goto', sceneId: 'workshop' });
    assert.equal(jumped.status, 200);
    assert.equal((await jumped.json()).snapshot.sceneId, 'workshop');
    const aiTurn = await post(app, '/api/studio/rehearsal/ai', { sessionId, prompt: 'next' });
    assert.equal(aiTurn.status, 200);
    const aiTurnBody = await aiTurn.json();
    assert.equal(aiTurnBody.isolated, true);
    assert.equal(aiTurnBody.result.accepted, true);
    const stop = await post(app, '/api/studio/rehearsal/stop', { sessionId });
    assert.equal(stop.status, 200);
    assert.deepEqual(app.stage.state(), liveBefore, 'rehearsal and authoring must not move the live stage');

    const exportResponse = await fetch(`${app.base}/api/studio/export?id=${demoDraftId}&includePrivate=1`);
    assert.equal(exportResponse.status, 200);
    assert.equal(exportResponse.headers.get('content-type'), 'application/zip');
    const zip = Buffer.from(await exportResponse.arrayBuffer());
    assert.ok(zip.length > 1000);
    const importResponse = await fetch(`${app.base}/api/studio/drafts/import`, {
      method: 'POST',
      headers: { origin: app.base, 'content-type': 'application/zip' },
      body: zip,
    });
    assert.equal(importResponse.status, 200);
    const importBody = await importResponse.json();
    assert.equal(importBody.draft.manifest.scenes.length, 8);
    assert.equal(importBody.draft.manifest.id, 'curiosity-engine-studio');
    const reimportValidate = await fetch(`${app.base}/api/studio/drafts/${importBody.draft.draftId}/validate`);
    assert.equal(reimportValidate.status, 200);

    // Publishing creates an installed production without activating or moving the stage.
    const published = await post(app, `/api/studio/drafts/${demoDraftId}/publish`, { newId: 'curiosity-engine-http-remix' });
    assert.equal(published.status, 200);
    const publishedBody = await published.json();
    assert.equal(publishedBody.installed.id, 'curiosity-engine-http-remix');
    assert.deepEqual(app.stage.state(), liveBefore);
    assert.equal(app.runtime.active(), null);
    const productions = await (await fetch(app.base + '/api/production/list')).json();
    assert.ok(productions.productions.some((entry: any) => entry.id === 'curiosity-engine-http-remix'));

    const duplicate = await post(app, `/api/studio/drafts/${demoDraftId}/duplicate`, { newId: 'curiosity-engine-http-clone', title: 'HTTP Clone' });
    assert.equal(duplicate.status, 200);
    assert.equal((await duplicate.json()).draft.manifest.id, 'curiosity-engine-http-clone');
  } finally {
    await app.close();
  }
});
