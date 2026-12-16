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
        assert.equal(pf.production?.webStage?.pages.length, 4);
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
