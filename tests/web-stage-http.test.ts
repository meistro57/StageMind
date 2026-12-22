// Offline HTTP, SSE, auth, asset confinement and cartridge roundtrip tests for
// Live Web Stage Slice 1 (#45 / Epic #44).

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { settingsFromEnv } from '../server/config.ts';
import { createHandler } from '../server/http.ts';
import { createBus } from '../server/events.ts';
import { createStage, handleStageRoute } from '../server/stage-http.ts';
import { createProductionRuntime } from '../server/production-runtime.ts';
import { handleProductionRoute } from '../server/production-http.ts';
import { createShowControl, createShowToolRegistry } from '../server/show-tools.ts';
import { createLiveCanvas, LIVE_VISUAL_ID, liveSketchPublishPayload } from '../server/live-visual.ts';
import { createWebStageController } from '../server/web-stage.ts';
import { handleWebStageRoute } from '../server/web-stage-http.ts';
import { createCartridgeService } from '../server/cartridge.ts';
import type { Deck } from '../server/stage.ts';

const defaultDeck: Deck = {
  slides: [
    { title: 'Default Welcome', body: 'Classic stage slide 1', notes: 'PRIVATE-DEFAULT-NOTE' },
    { title: 'Default Two', body: 'Classic stage slide 2' },
  ],
};

async function startHarness(options: { webStageEnabled: boolean; productionsDir: string; host?: string; directorToken?: string }) {
  const settings = settingsFromEnv({
    PORT: '3000',
    HOST: options.host ?? '127.0.0.1',
    ...(options.directorToken ? { DIRECTOR_TOKEN: options.directorToken } : {}),
    WEB_STAGE_ENABLED: options.webStageEnabled ? '1' : '0',
  });
  const bus = createBus();
  let webStageRef: ReturnType<typeof createWebStageController> | undefined;
  const stage = createStage({
    settings,
    bus,
    deck: defaultDeck,
    onChange: (state) => {
      webStageRef?.syncFromStage({ sceneId: state.sceneId, stopped: state.stopped, mode: state.mode });
    },
  });
  let activationEpoch = 0;
  const liveCanvas = createLiveCanvas({
    initialScope: { productionId: 'default', productionRevision: 0, activationEpoch: 0, sessionGeneration: 0 },
    onPublish: (document, revision, _scope, info) => {
      if (document && stage.state().canvas?.documentId !== LIVE_VISUAL_ID) {
        stage.apply({ type: 'canvas', command: { type: 'set-document', documentId: LIVE_VISUAL_ID, steps: 1 } }, { privileged: true });
      }
      bus.publish({ type: 'visual-update', payload: liveSketchPublishPayload(document, revision, info, stage.state().revision) });
    },
  });
  const webStage = createWebStageController({
    enabled: settings.webStageEnabled,
    initialScope: { productionId: 'default', productionRevision: 0, activationEpoch: 0, sessionGeneration: 0 },
    onPublish: (payload) => bus.publish({ type: 'web-stage', payload }),
  });
  webStageRef = webStage;

  let runtimeRef: ReturnType<typeof createProductionRuntime> | null = null;
  const runtime = createProductionRuntime({
    directory: options.productionsDir,
    stage,
    bus,
    defaultDeck,
    onActivate: (summary) => {
      activationEpoch += 1;
      const activeProd = runtimeRef?.active() ?? null;
      webStage.loadProduction({
        scope: {
          productionId: summary?.id ?? 'default',
          productionRevision: summary?.revision ?? 0,
          activationEpoch,
          sessionGeneration: 0,
        },
        document: activeProd?.webStage ?? null,
        declaredMedia: activeProd?.media ?? [],
        activeSceneId: stage.state().sceneId,
      });
    },
  });
  runtimeRef = runtime;
  const showControl = createShowControl(false);
  const toolRegistry = createShowToolRegistry();
  const safety = () => {
    const s = stage.state();
    return { stopped: s.stopped, muted: s.muted, mode: s.mode };
  };

  const server = createServer(
    createHandler({
      settings,
      createSession: async () => {
        throw new Error('no provider calls in offline tests');
      },
      hangupSession: async () => {},
      stage: async (req, res) => {
        const ws = await handleWebStageRoute(req, res, { webStage, runtime, stage, settings, safety });
        if (ws.handled) return ws;
        const prod = await handleProductionRoute(req, res, { runtime, settings, stage, showControl, liveCanvas, liveSafety: safety, toolRegistry });
        if (prod.handled) return prod;
        return handleStageRoute(req, res, { stage, bus, settings, runtime, liveCanvas, webStage });
      },
    }),
  );

  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address() as { port: number };
  const origin = `http://127.0.0.1:${address.port}`;
  settings.port = address.port;
  settings.origin = origin;
  return {
    origin,
    stage,
    runtime,
    webStage,
    bus,
    close: async () => {
      bus.closeAll();
      server.closeIdleConnections();
      server.closeAllConnections();
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    },
  };
}

async function readSseUntil(
  url: string,
  predicate: (events: Array<{ event: string; data: unknown }>) => boolean,
  timeoutMs = 2000,
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const events: Array<{ event: string; data: unknown }> = [];
  try {
    const res = await fetch(url, { signal: controller.signal });
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx = buffer.indexOf('\n\n');
      while (idx !== -1) {
        const raw = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const lines = raw.split('\n');
        let evName = '';
        let dataLine = '';
        for (const line of lines) {
          if (line.startsWith('event:')) evName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
        }
        if (evName && dataLine) {
          events.push({ event: evName, data: JSON.parse(dataLine) });
          if (predicate(events)) {
            controller.abort();
            return events;
          }
        }
        idx = buffer.indexOf('\n\n');
      }
    }
  } catch {
    // Expected on abort once predicate matches
  } finally {
    clearTimeout(timer);
  }
  return events;
}

test('default feature flag OFF preserves legacy stage and falls back cleanly on web-stage cartridge', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stagemind-ws-off-'));
  try {
    await cp(resolve('examples/web-stage/web-stage-demo'), join(dir, 'web-stage-demo'), { recursive: true });
    const h = await startHarness({ webStageEnabled: false, productionsDir: dir });
    try {
      // Activate web-stage-demo with flag OFF: succeeds as legacy scenes fallback!
      const act = await fetch(`${h.origin}/api/production/activate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: h.origin },
        body: JSON.stringify({ id: 'web-stage-demo' }),
      });
      assert.equal(act.status, 200);

      const wsState = await (await fetch(`${h.origin}/api/stage/web/state`)).json() as { enabled: boolean; active: boolean };
      assert.equal(wsState.enabled, false);
      assert.equal(wsState.active, false);

      // Director navigate refused when disabled
      const nav = await fetch(`${h.origin}/api/web-stage/navigate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: h.origin },
        body: JSON.stringify({ pageId: 'architecture' }),
      });
      assert.equal(nav.status, 409);

      // Asset route returns 404 when disabled
      const asset = await fetch(`${h.origin}/api/stage/web/asset/media/stage-prism.png`);
      assert.equal(asset.status, 404);

      // SSE initial stream does NOT emit web-stage frames when disabled
      const initial = await readSseUntil(`${h.origin}/api/stage/events?role=stage`, (evs) => evs.some((e) => e.event === 'state'), 500);
      assert.ok(initial.some((e) => e.event === 'state'));
      assert.equal(initial.some((e) => e.event === 'web-stage'), false);
    } finally {
      await h.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('WEB_STAGE_ENABLED=1 drives prototype pages, scene lockstep, atomic transactions, asset confinement, STOP/Private and legacy switch', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stagemind-ws-on-'));
  try {
    await cp(resolve('examples/web-stage/web-stage-demo'), join(dir, 'web-stage-demo'), { recursive: true });
    await cp(resolve('examples/productions/showcase'), join(dir, 'showcase'), { recursive: true });
    // Put an undeclared secret file inside the production folder to verify asset confinement
    await writeFile(join(dir, 'web-stage-demo', 'secret.png'), Buffer.from([137, 80, 78, 71]));
    const h = await startHarness({ webStageEnabled: true, productionsDir: dir });
    try {
      // 1. Activate legacy showcase first: Web Stage stays inactive
      const actLegacy = await fetch(`${h.origin}/api/production/activate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: h.origin },
        body: JSON.stringify({ id: 'showcase' }),
      });
      assert.equal(actLegacy.status, 200);
      const stateLegacy = await (await fetch(`${h.origin}/api/stage/web/state`)).json() as { enabled: boolean; active: boolean };
      assert.equal(stateLegacy.enabled, true);
      assert.equal(stateLegacy.active, false);

      // 2. Activate web-stage-demo: Web Stage activates on landing page
      const actWeb = await fetch(`${h.origin}/api/production/activate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: h.origin },
        body: JSON.stringify({ id: 'web-stage-demo' }),
      });
      assert.equal(actWeb.status, 200);

      const snap1 = await (await fetch(`${h.origin}/api/stage/web/state`)).json() as Record<string, unknown>;
      assert.equal(snap1.active, true);
      assert.equal(snap1.activePageId, 'landing');
      assert.doesNotMatch(JSON.stringify(snap1), /DIRECTOR-ONLY/, 'director notes/briefing must never enter audience snapshot');

      // 3. SSE late-joiner receives BOTH state and web-stage snapshots immediately
      const lateJoin = await readSseUntil(
        `${h.origin}/api/stage/events?role=stage`,
        (evs) => evs.some((e) => e.event === 'state') && evs.some((e) => e.event === 'web-stage'),
      );
      assert.ok(lateJoin.some((e) => e.event === 'web-stage'));
      assert.doesNotMatch(JSON.stringify(lateJoin), /DIRECTOR-ONLY/);

      // 4. Confined asset serving: declared PNG works with nosniff + sandbox CSP; undeclared/traversal/production.json fail
      const okAsset = await fetch(`${h.origin}/api/stage/web/asset/media/stage-prism.png`);
      assert.equal(okAsset.status, 200);
      assert.equal(okAsset.headers.get('content-type'), 'image/png');
      assert.equal(okAsset.headers.get('x-content-type-options'), 'nosniff');
      assert.match(okAsset.headers.get('content-security-policy') ?? '', /default-src 'none'/);

      for (const badAsset of [
        '/api/stage/web/asset/secret.png',
        '/api/stage/web/asset/production.json',
        '/api/stage/web/asset/..%2Fshowcase%2Fproduction.json',
      ]) {
        const res = await fetch(`${h.origin}${badAsset}`);
        assert.equal(res.status, 404, `asset route must block ${badAsset}`);
      }

      // 5. Navigating via legacy /api/stage/command ('next') advances Web Stage in lockstep
      const nextRes = await fetch(`${h.origin}/api/stage/command`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: h.origin },
        body: JSON.stringify({ type: 'next' }),
      });
      assert.equal(nextRes.status, 200);
      const afterNext = await (await fetch(`${h.origin}/api/stage/web/state`)).json() as { activePageId: string; webRevision: number };
      assert.equal(afterNext.activePageId, 'architecture');

      // 6. Navigating via /api/web-stage/navigate syncs stage.state().sceneId too
      const navRes = await fetch(`${h.origin}/api/web-stage/navigate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: h.origin },
        body: JSON.stringify({ pageId: 'roadmap' }),
      });
      assert.equal(navRes.status, 200);
      assert.equal(h.stage.state().sceneId, 'roadmap');

      // 7. Wrong origin rejected on POST
      const badOrigin = await fetch(`${h.origin}/api/web-stage/navigate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://evil.example' },
        body: JSON.stringify({ pageId: 'landing' }),
      });
      assert.equal(badOrigin.status, 403);

      // 8. Atomic transaction updates a block live
      const dirState = await (await fetch(`${h.origin}/api/web-stage/state`)).json() as {
        webRevision: number;
        scope: { productionId: string; productionRevision: number; activationEpoch: number; sessionGeneration: number };
      };
      const txRes = await fetch(`${h.origin}/api/web-stage/transaction`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: h.origin },
        body: JSON.stringify({
          transactionId: 'http-tx-1',
          baseRevision: dirState.webRevision,
          scope: dirState.scope,
          ops: [
            {
              op: 'update-block',
              pageId: 'roadmap',
              blockId: 'road-heading',
              props: { text: 'Live Atomic Update Verified' },
            },
          ],
        }),
      });
      assert.equal(txRes.status, 200);
      const afterTx = await (await fetch(`${h.origin}/api/stage/web/state`)).json() as { activePage: { blocks: Array<{ id: string; props: { text?: string } }> } };
      assert.equal(afterTx.activePage.blocks.find((b) => b.id === 'road-heading')?.props.text, 'Live Atomic Update Verified');

      // 9. STOP latches and blocks Web Stage navigation and transactions
      await fetch(`${h.origin}/api/stage/command`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: h.origin },
        body: JSON.stringify({ type: 'emergency-stop' }),
      });
      const navStopped = await fetch(`${h.origin}/api/web-stage/navigate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: h.origin },
        body: JSON.stringify({ pageId: 'landing' }),
      });
      assert.equal(navStopped.status, 409);

      // Clear STOP and switch back to legacy showcase -> Web Stage deactivates cleanly
      await fetch(`${h.origin}/api/stage/command`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: h.origin },
        body: JSON.stringify({ type: 'clear-emergency' }),
      });
      await fetch(`${h.origin}/api/production/activate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: h.origin },
        body: JSON.stringify({ id: 'showcase' }),
      });
      const afterSwitch = await (await fetch(`${h.origin}/api/stage/web/state`)).json() as { active: boolean; scope: { activationEpoch: number } };
      assert.equal(afterSwitch.active, false);
      assert.ok(afterSwitch.scope.activationEpoch > dirState.scope.activationEpoch);
    } finally {
      await h.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('portable .stagemind cartridge export/import roundtrip preserves webStage and strips private material when requested', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stagemind-ws-cartridge-'));
  try {
    await cp(resolve('examples/web-stage/web-stage-demo'), join(dir, 'web-stage-demo'), { recursive: true });
    const h = await startHarness({ webStageEnabled: true, productionsDir: dir });
    try {
      const cartridge = createCartridgeService({ productionsDir: dir, runtime: h.runtime });
      const exported = await cartridge.exportProduction('web-stage-demo', false);
      assert.equal(exported.ok, true);
      if (!exported.ok) return;
      try {
        const zipBuf = await readFile(exported.path);
        const preview = await cartridge.previewBuffer(zipBuf);
        assert.equal(preview.ok, true, `preview failed: ${JSON.stringify(preview)}`);
        if (!preview.ok) return;
        assert.equal(preview.preview.privateMaterial.included, false);
        const installed = await cartridge.install(preview.preview.previewId, { conflict: 'new-id', newId: 'web-stage-copy' });
        assert.equal(installed.ok, true);
        const preflighted = await h.runtime.preflight('web-stage-copy');
        assert.equal(preflighted.ok, true);
        assert.equal(preflighted.production?.webStage?.pages.length, 3);
        assert.equal(preflighted.production?.briefing, '');
        assert.equal(preflighted.production?.directorNotes, '');
      } finally {
        await exported.cleanup();
      }
    } finally {
      await h.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Awakening Minds cartridge serves local WebM video with byte ranges and roundtrips through .stagemind', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stagemind-am-http-'));
  try {
    await cp(resolve('examples/web-stage/awakening-minds'), join(dir, 'awakening-minds'), { recursive: true });
    const h = await startHarness({ webStageEnabled: true, productionsDir: dir });
    try {
      const act = await fetch(`${h.origin}/api/production/activate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: h.origin },
        body: JSON.stringify({ id: 'awakening-minds' }),
      });
      assert.equal(act.status, 200);

      // Verify /web-stage-registry.js is served
      const regRes = await fetch(`${h.origin}/web-stage-registry.js`);
      assert.equal(regRes.status, 200);
      assert.match(regRes.headers.get('content-type') ?? '', /text\/javascript/);

      // Verify local WebM video supports byte-range requests with strict security headers
      const vidFull = await fetch(`${h.origin}/api/stage/web/asset/media/ambient-pulse.webm`);
      assert.equal(vidFull.status, 200);
      assert.equal(vidFull.headers.get('content-type'), 'video/webm');
      assert.equal(vidFull.headers.get('x-content-type-options'), 'nosniff');
      assert.match(vidFull.headers.get('content-security-policy') ?? '', /default-src 'none'/);

      const vidRange = await fetch(`${h.origin}/api/stage/web/asset/media/ambient-pulse.webm`, {
        headers: { range: 'bytes=0-1023' },
      });
      assert.equal(vidRange.status, 206);
      assert.match(vidRange.headers.get('content-range') ?? '', /^bytes 0-1023\//);
      const chunk = Buffer.from(await vidRange.arrayBuffer());
      assert.equal(chunk.length, 1024);

      // Verify .stagemind export/import roundtrip preserves Awakening Minds templates, datasets, brand and media
      const cartridge = createCartridgeService({ productionsDir: dir, runtime: h.runtime });
      const exported = await cartridge.exportProduction('awakening-minds', false);
      assert.equal(exported.ok, true);
      if (!exported.ok) return;
      try {
        const preview = await cartridge.previewBuffer(await readFile(exported.path));
        assert.equal(preview.ok, true, `Awakening Minds preview failed: ${JSON.stringify(preview)}`);
        if (!preview.ok) return;
        const installed = await cartridge.install(preview.preview.previewId, { conflict: 'new-id', newId: 'awakening-copy' });
        assert.equal(installed.ok, true);
        const pf = await h.runtime.preflight('awakening-copy');
        assert.equal(pf.ok, true);
        assert.equal(pf.production?.webStage?.pages.length, 5);
        assert.equal(pf.production?.webStage?.brand?.name, 'Awakening Minds');
        assert.ok(pf.production?.webStage?.data?.['rehearsal-readiness']);
        assert.ok(pf.production?.webStage?.templates?.['story-light']);
      } finally {
        await exported.cleanup();
      }
    } finally {
      await h.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Living Worlds scenes expose catalog, pending preview approval, STOP fencing and cartridge roundtrip', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stagemind-lw-http-'));
  try {
    await cp(resolve('examples/web-stage/living-worlds'), join(dir, 'living-worlds'), { recursive: true });
    const h = await startHarness({ webStageEnabled: true, productionsDir: dir });
    const post = async (path: string, body: unknown, origin = h.origin) =>
      fetch(`${h.origin}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify(body),
      });
    try {
      const act = await post('/api/production/activate', { id: 'living-worlds' });
      assert.equal(act.status, 200);

      const jsRes = await fetch(`${h.origin}/living-scenes.js`);
      assert.equal(jsRes.status, 200);
      assert.match(jsRes.headers.get('content-type') ?? '', /text\/javascript/);
      assert.match(await jsRes.text(), /mountLivingSceneBlock/);

      const catalogRes = await fetch(`${h.origin}/api/web-stage/living-scenes`);
      assert.equal(catalogRes.status, 200);
      const catalog = await catalogRes.json() as { registryVersion: number; scenes: Array<{ id: string; parameters: Array<{ key: string }>; presets: unknown[] }>; packs: unknown[] };
      assert.equal(catalog.registryVersion, 1);
      assert.equal(catalog.scenes.length, 10);
      assert.equal((catalog as unknown as { packs: unknown[] }).packs.length, 3);
      assert.deepEqual(
        catalog.scenes.map((scene) => scene.id).sort(),
        ['cellular-membrane', 'cosmic-gravity', 'emergent-network', 'lab-fields', 'lab-gravity-burst', 'lab-particle-text', 'microbial-world', 'mycelium', 'particle-typography', 'resonance-field'],
      );
      assert.ok(catalog.scenes.find((scene) => scene.id === 'cosmic-gravity')?.parameters.some((param) => param.key === 'gravity'));
      assert.doesNotMatch(JSON.stringify(catalog), /DIRECTOR-ONLY/);

      const audienceBefore = await (await fetch(`${h.origin}/api/stage/web/state`)).json() as {
        active: boolean;
        activePageId: string;
        activePage: { blocks: Array<{ id: string; kind: string; props: Record<string, unknown> }> };
      };
      assert.equal(audienceBefore.active, true);
      assert.equal(audienceBefore.activePageId, 'cosmos');
      const livingBefore = audienceBefore.activePage.blocks.filter((block) => block.kind === 'living-scene');
      assert.equal(livingBefore.length, 1);
      assert.equal(livingBefore[0]!.props.sceneId, 'cosmic-gravity');
      assert.doesNotMatch(JSON.stringify(audienceBefore), /DIRECTOR-ONLY/);

      const badOrigin = await post(
        '/api/web-stage/living-scenes/preview',
        { sceneId: 'cosmic-gravity', pageId: 'cosmos' },
        'http://evil.example',
      );
      assert.equal(badOrigin.status, 403);

      const invalid = await post('/api/web-stage/living-scenes/preview', {
        sceneId: 'cosmic-gravity',
        pageId: 'cosmos',
        params: { density: 999 },
      });
      assert.equal(invalid.status, 400);
      const invalidBody = await invalid.json() as { findings?: Array<{ code: string }> };
      assert.ok(invalidBody.findings?.some((finding) => finding.code === 'webstage.invalid_scene_params'));

      const previewRes = await post('/api/web-stage/living-scenes/preview', {
        sceneId: 'emergent-network',
        presetId: 'violet-mesh',
        pageId: 'cosmos',
        title: 'Violet Mesh Preview',
        params: { density: 55, linkRadius: 0.26, colorA: 'cyan', colorB: 'violet' },
        playback: { playing: false, maxFps: 24, seed: 5 },
        transition: { style: 'dissolve', durationMs: 250 },
      });
      assert.equal(previewRes.status, 200);
      const previewBody = await previewRes.json() as {
        ok: boolean;
        preview: { pendingRevision: number; approvalRequired: boolean; direct: boolean; blockId: string };
      };
      assert.equal(previewBody.ok, true);
      assert.equal(previewBody.preview.approvalRequired, true);
      assert.equal(previewBody.preview.direct, false);
      assert.equal(typeof previewBody.preview.pendingRevision, 'number');
      assert.doesNotMatch(JSON.stringify(previewBody), /DIRECTOR-ONLY/);

      // Preview is a private pending draft: the audience view is unchanged.
      const audiencePending = await (await fetch(`${h.origin}/api/stage/web/state`)).json() as typeof audienceBefore;
      const livingPending = audiencePending.activePage.blocks.filter((block) => block.kind === 'living-scene');
      assert.equal(livingPending.length, 1);
      assert.equal(livingPending[0]!.props.sceneId, 'cosmic-gravity');

      const wrongRevision = await post('/api/web-stage/approve', { revision: previewBody.preview.pendingRevision + 1 });
      assert.equal(wrongRevision.status, 409);

      const approvedRes = await post('/api/web-stage/approve', { revision: previewBody.preview.pendingRevision });
      assert.equal(approvedRes.status, 200);
      const approvedBody = await approvedRes.json() as { ok: boolean; pendingRevision: number | null; approvedRevision: number };
      assert.equal(approvedBody.ok, true);
      assert.equal(approvedBody.pendingRevision, null);
      assert.equal(typeof approvedBody.approvedRevision, 'number');

      // Slice 2: action control and cinematic presentation stage privately
      // through the same exact-revision approval flow.
      const actionPreview = await post('/api/web-stage/living-scenes/preview', {
        sceneId: 'particle-typography',
        presetId: 'curiosity',
        pageId: 'cosmos',
        blockId: previewBody.preview.blockId,
        action: 'step',
        stepSeconds: 0.05,
        presentation: {
          mode: 'cinematic',
          title: 'CURIOSITY',
          subtitle: 'Illustrative particle typography',
          appearance: 'rise',
          durationMs: 5000,
          fadeMs: 600,
          dismissible: true,
        },
      });
      assert.equal(actionPreview.status, 200);
      const actionBody = await actionPreview.json() as { ok: boolean; preview: { pendingRevision: number; presentation?: { mode: string } } };
      assert.equal(actionBody.ok, true);
      assert.equal(actionBody.preview.presentation?.mode, 'cinematic');
      const stillPending = await (await fetch(`${h.origin}/api/stage/web/state`)).json() as typeof audienceBefore & { activePage: { presentation?: unknown } };
      assert.equal(stillPending.activePage.blocks.find((block) => block.id === previewBody.preview.blockId)?.props.sceneId, 'emergent-network');
      assert.equal(stillPending.activePage.presentation, undefined, 'pending cinematic layout must not leak to audience');
      const actionApprove = await post('/api/web-stage/approve', { revision: actionBody.preview.pendingRevision });
      assert.equal(actionApprove.status, 200);
      const afterAction = await (await fetch(`${h.origin}/api/stage/web/state`)).json() as typeof audienceBefore & {
        activePage: { presentation?: { mode: string; title?: string }; blocks: Array<{ id: string; props: Record<string, any> }> };
      };
      assert.equal(afterAction.activePage.presentation?.mode, 'cinematic');
      assert.equal(afterAction.activePage.presentation?.title, 'CURIOSITY');
      const typoBlock = afterAction.activePage.blocks.find((block) => block.id === previewBody.preview.blockId)!;
      const typoProps = typoBlock.props as Record<string, any>;
      assert.equal(typoProps.sceneId, 'particle-typography');
      assert.equal(typoProps.params.phrase, 'CURIOSITY');
      assert.equal(typoProps.playback.playing, false);
      assert.equal(typoProps.control.verb, 'step');

      const invalidPresentation = await post('/api/web-stage/living-scenes/presentation', {
        pageId: 'cosmos',
        presentation: { mode: 'evil-mode' },
      });
      assert.equal(invalidPresentation.status, 400);
      const returnPreview = await post('/api/web-stage/living-scenes/presentation', {
        pageId: 'cosmos',
        presentation: { mode: 'showcase' },
      });
      assert.equal(returnPreview.status, 200);
      const returnBody = await returnPreview.json() as { ok: boolean; preview: { pendingRevision: number } };
      assert.equal(returnBody.ok, true);
      assert.equal((await post('/api/web-stage/approve', { revision: returnBody.preview.pendingRevision })).status, 200);
      const afterReturn = await (await fetch(`${h.origin}/api/stage/web/state`)).json() as typeof audienceBefore & { activePage: { presentation?: { mode: string } } };
      assert.equal(afterReturn.activePage.presentation?.mode, 'showcase');

      const audienceAfter = await (await fetch(`${h.origin}/api/stage/web/state`)).json() as typeof audienceBefore;
      const livingAfter = audienceAfter.activePage.blocks.filter((block) => block.kind === 'living-scene');
      assert.equal(livingAfter.length, 2, 'approved preview adds one living-scene block to the page');
      const added = livingAfter.find((block) => block.id === previewBody.preview.blockId);
      assert.ok(added, 'approved living-scene preview must publish on the audience stage');
      assert.equal(added!.props.sceneId, 'particle-typography');
      assert.equal(added!.props.preset, 'curiosity');
      assert.equal((added!.props.params as Record<string, unknown>).phrase, 'CURIOSITY');
      assert.equal((added!.props.params as Record<string, unknown>).colorA, 'wax');
      assert.equal((added!.props.playback as Record<string, unknown>).maxFps, 24);
      assert.doesNotMatch(JSON.stringify(audienceAfter), /DIRECTOR-ONLY/);

      // STOP blocks preview and approval until cleared.
      const stopRes = await post('/api/stage/command', { type: 'emergency-stop' });
      assert.equal(stopRes.status, 200);
      const previewStopped = await post('/api/web-stage/living-scenes/preview', {
        sceneId: 'resonance-field',
        pageId: 'cosmos',
      });
      assert.equal(previewStopped.status, 409);
      assert.equal((await previewStopped.json() as { code: string }).code, 'stopped');
      const clearRes = await post('/api/stage/command', { type: 'clear-emergency' });
      assert.equal(clearRes.status, 200);

      // Cartridge roundtrip preserves the Living Worlds production and its blocks.
      const cartridge = createCartridgeService({ productionsDir: dir, runtime: h.runtime });
      const exported = await cartridge.exportProduction('living-worlds', false);
      assert.equal(exported.ok, true);
      if (!exported.ok) return;
      try {
        const preview = await cartridge.previewBuffer(await readFile(exported.path));
        assert.equal(preview.ok, true, `Living Worlds preview failed: ${JSON.stringify(preview)}`);
        if (!preview.ok) return;
        const installed = await cartridge.install(preview.preview.previewId, { conflict: 'new-id', newId: 'living-worlds-copy' });
        assert.equal(installed.ok, true);
        const pf = await h.runtime.preflight('living-worlds-copy');
        assert.equal(pf.ok, true);
        assert.equal(pf.production?.webStage?.pages.length, 4);
        const livingBlocks = pf.production!.webStage!.pages.flatMap((page) => page.blocks.filter((block) => block.kind === 'living-scene'));
        assert.equal(livingBlocks.length, 5);
      } finally {
        await exported.cleanup();
      }
    } finally {
      await h.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
