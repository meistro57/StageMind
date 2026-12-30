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
const composerDemoRoot = resolve(root, 'examples/productions/node-composer-demo');
const showcaseRoot = resolve(root, 'examples/productions/showcase');
const validGraphPath = resolve(root, 'examples/node-graphs/demo-valid.json');
const defaultDeck: Deck = { slides: [{ title: 'Default', body: 'Legacy' }] };

async function startServer() {
  const baseDir = await mkdtemp(join(tmpdir(), 'stagemind-composer-http-'));
  const productionsDir = join(baseDir, 'productions');
  const studioDir = join(baseDir, 'studio');
  await cp(composerDemoRoot, join(productionsDir, 'node-composer-demo'), { recursive: true });
  await cp(showcaseRoot, join(productionsDir, 'showcase'), { recursive: true });
  const settings = settingsFromEnv({ PORT: '3097', HOST: '127.0.0.1' } as NodeJS.ProcessEnv);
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
    productionsDir,
    close: async () => {
      bus.closeAll();
      await new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections?.(); });
      await rm(baseDir, { recursive: true, force: true });
    },
  };
}

function post(app: { base: string }, path: string, body: unknown) {
  return fetch(app.base + path, {
    method: 'POST',
    headers: { origin: app.base, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('Node Composer HTTP workspace validates, compiles, guards ownership, exports/imports cartridges and activates explicitly', async () => {
  const app = await startServer();
  try {
    const liveBefore = app.stage.state();
    const studioPage = await fetch(app.base + '/studio');
    assert.equal(studioPage.status, 200);
    const html = await studioPage.text();
    assert.match(html, /Node Composer/);
    assert.match(html, /studio-composer-panel/);
    assert.equal((await fetch(app.base + '/node-composer.js')).status, 200);

    const opened = await post(app, '/api/studio/drafts/from-production', { productionId: 'node-composer-demo' });
    assert.equal(opened.status, 200);
    const openedBody = await opened.json();
    const draftId = openedBody.draft.draftId as string;
    assert.equal(openedBody.view.manifest.nodeGraph.schemaVersion, 1);

    const graphView = await (await fetch(`${app.base}/api/studio/drafts/${draftId}/graph`)).json();
    assert.equal(graphView.ok, true);
    assert.equal(graphView.view.present, true);
    assert.equal(graphView.view.findings.length, 0);
    assert.equal(graphView.view.compiled.scenes.length, 2);

    const graph = JSON.parse(await readFile(validGraphPath, 'utf8'));
    const validated = await post(app, `/api/studio/drafts/${draftId}/graph/validate`, { graph });
    assert.equal(validated.status, 200);
    const validatedBody = await validated.json();
    assert.equal(validatedBody.ok, true);
    assert.equal(validatedBody.result.ok, true);
    assert.equal(validatedBody.result.compiled.scenes[0].title, 'Welcome to Node Composer');

    const mismatch = structuredClone(graph);
    mismatch.edges.find((edge: any) => edge.id === 'edge-visual-out-scene-welcome-visual').to.portId = 'world';
    const mismatchResponse = await post(app, `/api/studio/drafts/${draftId}/graph/validate`, { graph: mismatch });
    assert.equal(mismatchResponse.status, 422);
    const mismatchBody = await mismatchResponse.json();
    assert.ok(mismatchBody.result.findings.some((finding: any) => finding.code === 'graph.edge.type_mismatch'));
    assert.equal((await app.service.read(draftId))!.draft.revision, 0, 'validation preview does not persist');

    const edited = structuredClone(graph);
    const visualNode = edited.nodes.find((node: any) => node.id === 'visual-welcome');
    visualNode.properties.steps = ['Browser wired', 'Server compiled', 'Audience rendered'];
    edited.nodes.find((node: any) => node.id === 'scene-welcome').position = { x: 340, y: 140 };

    const staleCompile = await post(app, `/api/studio/drafts/${draftId}/graph/compile`, { graph: edited, expectedRevision: 9 });
    assert.equal(staleCompile.status, 409);
    assert.equal((await app.service.read(draftId))!.draft.revision, 0);

    const compiled = await post(app, `/api/studio/drafts/${draftId}/graph/compile`, { graph: edited, expectedRevision: 0 });
    assert.equal(compiled.status, 200, JSON.stringify(await compiled.clone().json()));
    const compiledBody = await compiled.json();
    assert.equal(compiledBody.view.draft.revision, 1);
    assert.equal(compiledBody.view.manifest.nodeGraph.nodes.find((node: any) => node.id === 'scene-welcome').position.x, 340);
    assert.deepEqual(compiledBody.view.manifest.visuals.find((visual: any) => visual.id === 'welcome-visual').components[0].steps, ['Browser wired', 'Server compiled', 'Audience rendered']);
    assert.deepEqual(app.stage.state(), liveBefore, 'graph compile never moves the live stage');

    const invalid = structuredClone(edited);
    invalid.nodes.find((node: any) => node.id === 'audio-chime').properties.assetId = 'does-not-exist';
    const failed = await post(app, `/api/studio/drafts/${draftId}/graph/compile`, { graph: invalid, expectedRevision: 1 });
    assert.equal(failed.status, 422);
    assert.ok((await failed.json()).findings.some((finding: any) => finding.code === 'graph.node.unknown_asset'));
    assert.equal((await app.service.read(draftId))!.draft.revision, 1, 'failed compile is not partially persisted');

    const drift = structuredClone(compiledBody.view.manifest);
    drift.scenes[0].title = 'Silently changed scene';
    const refused = await post(app, `/api/studio/drafts/${draftId}/save`, { manifest: drift, expectedRevision: 1 });
    assert.equal(refused.status, 409);
    assert.ok((await refused.json()).findings.some((finding: any) => finding.code === 'graph.owned_field'));

    const sanitizedExport = await fetch(`${app.base}/api/studio/export?id=${draftId}&includePrivate=0`);
    assert.equal(sanitizedExport.status, 200);
    const zip = Buffer.from(await sanitizedExport.arrayBuffer());
    assert.ok(zip.length > 1000);
    const imported = await fetch(`${app.base}/api/studio/drafts/import`, {
      method: 'POST',
      headers: { origin: app.base, 'content-type': 'application/zip' },
      body: zip,
    });
    assert.equal(imported.status, 200, JSON.stringify(await imported.clone().json()));
    const importedBody = await imported.json();
    const importedManifest = (await app.service.read(importedBody.draft.draftId))!.manifest as any;
    assert.equal(JSON.stringify(importedManifest).includes('PRIVATE'), false);
    assert.deepEqual(importedManifest.nodeGraph.nodes.find((node: any) => node.id === 'scene-welcome').position, { x: 340, y: 140 });
    assert.deepEqual(importedManifest.nodeGraph.edges, edited.edges);
    assert.equal(importedManifest.scenes[0].title, 'Welcome to Node Composer');
    assert.equal(importedManifest.visuals.find((visual: any) => visual.id === 'welcome-visual').components[0].steps[0], 'Browser wired');

    // Publish installs without activation; activation is a separate explicit command.
    const published = await post(app, `/api/studio/drafts/${draftId}/publish`, {
      newId: 'node-composer-http-show',
      expectedRevision: 1,
    });
    assert.equal(published.status, 200, JSON.stringify(await published.clone().json()));
    assert.deepEqual(app.stage.state(), liveBefore);
    assert.equal(app.runtime.active(), null);
    assert.equal((await fetch(`${app.base}/api/production/list`)).status, 200);

    const activated = await post(app, '/api/production/activate', { id: 'node-composer-http-show' });
    assert.equal(activated.status, 200, JSON.stringify(await activated.clone().json()));

    const stageState = await (await fetch(`${app.base}/api/stage/state`)).json();
    assert.equal(stageState.title, 'Welcome to Node Composer');
    assert.equal(stageState.sceneId, 'welcome');
    assert.equal(stageState.visualId, 'welcome-visual');
    assert.equal(JSON.stringify(stageState).includes('PRIVATE'), false);
    assert.equal(JSON.stringify(stageState).includes('nodeGraph'), false);

    const visualResponse = await fetch(`${app.base}/api/stage/visual/welcome-visual`);
    assert.equal(visualResponse.status, 200);
    const visualPayload = await visualResponse.json();
    const visualDoc = visualPayload.document ?? visualPayload;
    assert.equal(visualDoc.id, 'welcome-visual');
    assert.equal(visualDoc.components[0].steps[0], 'Browser wired');

    const audioPlan = await (await fetch(`${app.base}/api/stage/audio/plan`)).json();
    const plan = audioPlan.plan ?? audioPlan;
    assert.equal(plan.active, true);
    assert.equal(plan.productionId, 'node-composer-http-show');
    assert.equal(plan.cues[0].id, 'graph-audio-chime');
    assert.equal(plan.cues[0].trigger, 'scene-enter');
    assert.equal(plan.scenes.welcome.sfx[0], 'chime');
    assert.equal(JSON.stringify(plan).includes('PRIVATE'), false);

    const assetResponse = await fetch(`${app.base}/api/stage/production/audio/chime`);
    assert.equal(assetResponse.status, 200);
    assert.equal(assetResponse.headers.get('content-type'), 'audio/wav');

    // Private/blackout remains the existing stage authority after compiled activation.
    const privateResponse = await post(app, '/api/stage/command', { type: 'private' });
    assert.equal(privateResponse.status, 200);
    assert.equal(app.stage.state().mode, 'blackout');
    assert.equal(app.stage.state().muted, true);
    assert.equal(app.stage.state().stopped, false);

    // STOP remains authoritative over explicit activation and remote/cue execution.
    await post(app, '/api/stage/command', { type: 'emergency-stop' });
    assert.equal(app.stage.state().stopped, true);
    const deactivateStopped = await post(app, '/api/production/deactivate', {});
    assert.equal(deactivateStopped.status, 409);
    const activateStopped = await post(app, '/api/production/activate', { id: 'node-composer-demo' });
    assert.equal(activateStopped.status, 409);
    await post(app, '/api/stage/command', { type: 'clear-emergency' });
    const deactivated = await post(app, '/api/production/deactivate', {});
    assert.equal(deactivated.status, 200);

    // Legacy cartridge still imports and validates cleanly through the same pipeline.
    const legacy = await post(app, '/api/studio/drafts/from-production', { productionId: 'showcase' });
    assert.equal(legacy.status, 200);
    const legacyBody = await legacy.json();
    assert.equal(legacyBody.view.manifest.nodeGraph, undefined);
    const legacyValidation = await fetch(`${app.base}/api/studio/drafts/${legacyBody.draft.draftId}/validate`);
    assert.equal(legacyValidation.status, 200);
  } finally {
    await app.close();
  }
});

test('POST /graph/compile persists title and production id atomically and rejects invalid identity without writing', async () => {
  const app = await startServer();
  try {
    const opened = await post(app, '/api/studio/drafts/from-production', { productionId: 'node-composer-demo' });
    assert.equal(opened.status, 200);
    const openedBody = await opened.json();
    const draftId = openedBody.draft.draftId as string;
    const initialRevision = openedBody.draft.revision as number;
    const graph = structuredClone(openedBody.view.manifest.nodeGraph);

    // Invalid production ID is rejected atomically (422) without bumping revision or writing to disk.
    const badId = await post(app, `/api/studio/drafts/${draftId}/graph/compile`, {
      graph,
      expectedRevision: initialRevision,
      id: '../INVALID ID!',
      title: 'Should Not Persist',
    });
    assert.equal(badId.status, 422);
    const afterBadId = await (await fetch(`${app.base}/api/studio/drafts/${draftId}`)).json();
    assert.equal(afterBadId.view.draft.revision, initialRevision);
    assert.equal(afterBadId.view.manifest.id, 'node-composer-demo');

    // Empty title is rejected atomically (422) without writing.
    const badTitle = await post(app, `/api/studio/drafts/${draftId}/graph/compile`, {
      graph,
      expectedRevision: initialRevision,
      title: '   ',
    });
    assert.equal(badTitle.status, 422);
    const afterBadTitle = await (await fetch(`${app.base}/api/studio/drafts/${draftId}`)).json();
    assert.equal(afterBadTitle.view.draft.revision, initialRevision);

    // Valid graph + title + id persist together in ONE single atomic revision bump.
    const welcomeNode = graph.nodes.find((node: any) => node.id === 'scene-welcome');
    welcomeNode.properties.title = 'Atomic Compile Welcome';
    const compiled = await post(app, `/api/studio/drafts/${draftId}/graph/compile`, {
      graph,
      expectedRevision: initialRevision,
      title: 'Atomic Show Title',
      id: 'atomic-show-id',
    });
    assert.equal(compiled.status, 200, JSON.stringify(await compiled.clone().json()));
    const compiledBody = await compiled.json();
    assert.equal(compiledBody.view.draft.revision, initialRevision + 1, 'single atomic revision bump');
    assert.equal(compiledBody.view.manifest.title, 'Atomic Show Title');
    assert.equal(compiledBody.view.manifest.id, 'atomic-show-id');
    assert.equal(compiledBody.view.manifest.scenes[0].title, 'Atomic Compile Welcome');

    // Verify persisted on disk via fresh GET.
    const reread = await (await fetch(`${app.base}/api/studio/drafts/${draftId}`)).json();
    assert.equal(reread.view.draft.revision, initialRevision + 1);
    assert.equal(reread.view.manifest.title, 'Atomic Show Title');
    assert.equal(reread.view.manifest.id, 'atomic-show-id');

    // Stale revision conflict (409) leaves persisted manifest untouched.
    const stale = await post(app, `/api/studio/drafts/${draftId}/graph/compile`, {
      graph,
      expectedRevision: initialRevision,
      title: 'Stale Overwrite',
    });
    assert.equal(stale.status, 409);
    const afterStale = await (await fetch(`${app.base}/api/studio/drafts/${draftId}`)).json();
    assert.equal(afterStale.view.manifest.title, 'Atomic Show Title');

    // Non-graph-owned manifest edits (AI config, briefing, directorNotes, presentation settings,
    // looks, custom metadata) persist atomically alongside compile, while tampered graph-owned
    // fields (scenes, cues, remoteLayout, forged media) are ignored/regenerated strictly from graph.
    const revBeforeMeta = afterStale.view.draft.revision as number;
    const incomingManifest = structuredClone(afterStale.view.manifest);
    incomingManifest.briefing = 'Updated private briefing during compile';
    incomingManifest.directorNotes = 'Updated director notes during compile';
    incomingManifest.customMetadata = { presenter: 'Mark', track: 'Awakening Minds' };
    incomingManifest.studio = {
      ...(incomingManifest.studio ?? {}),
      presentation: { ...(incomingManifest.studio?.presentation ?? {}), targetDurationMs: 240000 },
      looks: [{ name: 'Warm Orbit', sceneId: 'cosmic-gravity', params: { density: 55 } }],
      ai: {
        presenterInstructions: 'Explain Awakening Minds clearly.',
        presentationKnowledge: 'Three-scene graph presentation.',
        allowedActions: ['next', 'previous', 'goto'],
        voice: { model: 'gpt-live-1.2', voice: 'honey', speed: 1, language: 'en' },
      },
      // Attempt to tamper with graph-owned scene world settings:
      scenes: { welcome: { durationMs: 999999, world: { sceneId: 'mycelium' } } },
    };
    // Attempt to tamper with graph-owned scenes & forged media:
    incomingManifest.scenes = [{ id: 'tampered', title: 'TAMPERED SCENE', body: 'Should be ignored' }];
    incomingManifest.cues = [{ name: 'Tampered cue', action: { verb: 'goto', sceneId: 'tampered' } }];
    incomingManifest.media = ['media/forged-does-not-exist.png'];

    const compiledWithMeta = await post(app, `/api/studio/drafts/${draftId}/graph/compile`, {
      graph,
      expectedRevision: revBeforeMeta,
      manifest: incomingManifest,
    });
    assert.equal(compiledWithMeta.status, 200, JSON.stringify(await compiledWithMeta.clone().json()));
    const metaBody = await compiledWithMeta.json();
    assert.equal(metaBody.view.draft.revision, revBeforeMeta + 1);
    assert.equal(metaBody.view.manifest.briefing, 'Updated private briefing during compile');
    assert.equal(metaBody.view.manifest.directorNotes, 'Updated director notes during compile');
    assert.deepEqual(metaBody.view.manifest.customMetadata, { presenter: 'Mark', track: 'Awakening Minds' });
    assert.equal(metaBody.view.manifest.studio.presentation.targetDurationMs, 240000);
    assert.equal(metaBody.view.manifest.studio.looks[0].name, 'Warm Orbit');
    assert.equal(metaBody.view.manifest.studio.ai.presenterInstructions, 'Explain Awakening Minds clearly.');
    // Graph-owned fields stayed strictly compiled from graph, NOT from tampered manifest!
    assert.equal(metaBody.view.manifest.scenes[0].id, 'welcome');
    assert.equal(metaBody.view.manifest.scenes[0].title, 'Atomic Compile Welcome');
    assert.equal(metaBody.view.manifest.media.includes('media/forged-does-not-exist.png'), false);

    // Invalid studio.ai (forbidden safety action) in manifest is rejected atomically (422) without writing.
    const revBeforeBadAi = metaBody.view.draft.revision as number;
    const badAiManifest = structuredClone(metaBody.view.manifest);
    badAiManifest.studio.ai.allowedActions = ['emergency-stop'];
    const badAi = await post(app, `/api/studio/drafts/${draftId}/graph/compile`, {
      graph,
      expectedRevision: revBeforeBadAi,
      manifest: badAiManifest,
    });
    assert.equal(badAi.status, 422);
    const afterBadAi = await (await fetch(`${app.base}/api/studio/drafts/${draftId}`)).json();
    assert.equal(afterBadAi.view.draft.revision, revBeforeBadAi, 'rejected AI manifest must not bump revision');
  } finally {
    await app.close();
  }
});
