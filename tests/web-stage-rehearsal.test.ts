// StageMind Live Web Stage — Slice 7 (#51) Integrated Rehearsal & Release Readiness Tests.
//
// Offline verification of the full 10-scenario two-hour Awakening Minds rehearsal
// lifecycle across all seven slices:
//   1. Complete Awakening Minds cartridge preflight & activation (custom-code OFF)
//   2. Navigation across editorial, scientific, spatial, and multimedia pages
//   3. Typed conversational page/block edits with Preview approval, rejection, undo
//   4. Live Sketch diagram authoring alongside Web Stage
//   5. Typed Three.js patch-3d mutations
//   6. Embedded <-> full-screen focus switching (svg-canvas and scene-3d)
//   7. STOP, blackout, Private, and safe recovery without unintended playback
//   8. Repeated provider session expiry & rollover (gen 1 -> gen 2 -> gen 3)
//   9. Revision ownership, stale-event rejection & reconnect resync fencing
//  10. 100% offline presentation operation with zero AI providers configured

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { settingsFromEnv } from '../server/config.ts';
import { createBus } from '../server/events.ts';
import { createStage, createMusicHolder, handleStageRoute, loadDeck } from '../server/stage-http.ts';
import { createAudioHolder } from '../server/audio-state.ts';
import { createWitnessIssuer } from '../server/witness.ts';
import { createAdmissionDesk } from '../server/audience-admission.ts';
import { createProductionRuntime } from '../server/production-runtime.ts';
import { handleProductionRoute } from '../server/production-http.ts';
import { createLiveCanvas, LIVE_VISUAL_ID, liveSketchPublishPayload } from '../server/live-visual.ts';
import { handleLiveCanvasRoute } from '../server/live-canvas-http.ts';
import { createShowControl, createShowToolRegistry } from '../server/show-tools.ts';
import { createContinuity } from '../server/continuity.ts';
import { createMemoryCheckpointStore } from '../server/checkpoint-store.ts';
import { composePlanBriefing } from '../server/presentation-plan.ts';
import { createWebStageController } from '../server/web-stage.ts';
import { handleWebStageRoute } from '../server/web-stage-http.ts';
import { createWebStageClient } from '../client/web-stage.js';

test('Slice 7 integrated offline rehearsal: 10-scenario Awakening Minds lifecycle, repeated rollovers & offline resilience', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stagemind-slice7-rehearsal-'));
  try {
    await cp(resolve('examples/web-stage/awakening-minds'), join(dir, 'awakening-minds'), { recursive: true });

    // Explicitly NO OPENAI_API_KEY, NO OLLAMA, NO WEB_STAGE_CUSTOM_CODE_ENABLED (default OFF)
    const settings = settingsFromEnv({
      HOST: '127.0.0.1',
      PORT: '3000',
      DIRECTOR_TOKEN: 'slice7-director-secret-token',
      WEB_STAGE_ENABLED: '1',
      PRODUCTIONS_DIR: dir,
    });
    assert.equal(settings.webStageEnabled, true);
    assert.equal(settings.webStageCustomCodeEnabled, false, 'custom executable components must remain disabled by default');

    const bus = createBus();
    const defaultDeck = await loadDeck(resolve('client/deck.json'));
    let liveCanvasRef: ReturnType<typeof createLiveCanvas> | null = null;
    let webStageRef: ReturnType<typeof createWebStageController> | null = null;

    const stage = createStage({
      settings,
      bus,
      deck: defaultDeck,
      onChange: (state) => {
        liveCanvasRef?.syncSafety({ stopped: state.stopped, mode: state.mode });
        webStageRef?.syncFromStage({ sceneId: state.sceneId, stopped: state.stopped, mode: state.mode });
      },
    });
    const music = createMusicHolder(bus);
    const audio = createAudioHolder(bus);
    const witness = createWitnessIssuer();
    const admission = createAdmissionDesk();
    const showControl = createShowControl(true);
    const toolRegistry = createShowToolRegistry();

    let activationEpoch = 0;
    let sessionGeneration = 1;

    const liveCanvas = createLiveCanvas({
      initialScope: { productionId: 'default', productionRevision: 0, activationEpoch: 0, sessionGeneration },
      onPublish: (document, revision, _scope, info) => {
        if (document) {
          if (stage.state().canvas?.documentId !== LIVE_VISUAL_ID) {
            stage.apply(
              { type: 'canvas', command: { type: 'set-document', documentId: LIVE_VISUAL_ID, steps: 1 } },
              { privileged: true },
            );
          }
        } else if (stage.state().canvas?.documentId === LIVE_VISUAL_ID) {
          stage.apply({ type: 'canvas', command: { type: 'clear-canvas' } }, { privileged: true });
        }
        bus.publish({
          type: 'visual-update',
          payload: liveSketchPublishPayload(document, revision, info, stage.state().revision),
        });
      },
      onLiveSketch: (event) => bus.publish({ type: 'live-sketch', payload: event }),
    });
    liveCanvasRef = liveCanvas;
    liveCanvas.syncSafety({ stopped: stage.state().stopped, mode: stage.state().mode });

    const webStage = createWebStageController({
      enabled: settings.webStageEnabled,
      customCodeEnabled: settings.webStageCustomCodeEnabled,
      initialScope: { productionId: 'default', productionRevision: 0, activationEpoch: 0, sessionGeneration },
      onPublish: (payload) => bus.publish({ type: 'web-stage', payload }),
    });
    webStageRef = webStage;

    const liveSafety = () => {
      const s = stage.state();
      return { stopped: s.stopped, muted: s.muted, mode: s.mode };
    };

    const continuity = createContinuity({
      store: createMemoryCheckpointStore(),
      mode: 'public',
      production: { id: 'awakening-minds#1', title: 'Awakening Minds' },
      retentionDefault: true,
      plan: () => composePlanBriefing(stage.deck(), stage.state(), { deckTitle: 'Awakening Minds' }),
      webStage: () => webStage.briefing(),
    });

    const runtime = createProductionRuntime({
      directory: dir,
      stage,
      bus,
      defaultDeck,
      allowCustomCode: settings.webStageCustomCodeEnabled,
      onActivate: (summary) => {
        activationEpoch += 1;
        const active = runtime.active();
        liveCanvas.setProduction(summary?.id ?? 'default', summary?.revision ?? 0, activationEpoch);
        liveCanvas.setSessionGeneration(sessionGeneration);
        webStage.loadProduction({
          scope: {
            productionId: summary?.id ?? 'default',
            productionRevision: summary?.revision ?? 0,
            activationEpoch,
            sessionGeneration,
          },
          document: active?.webStage ?? null,
          declaredMedia: active?.media,
          activeSceneId: stage.state().sceneId,
        });
      },
    });

    const server = http.createServer(async (req, res) => {
      const w = await handleWebStageRoute(req, res, { webStage, runtime, stage, settings, safety: liveSafety });
      if (w.handled) return;
      const lc = await handleLiveCanvasRoute(req, res, { liveCanvas, settings, safety: liveSafety });
      if (lc.handled) return;
      const prod = await handleProductionRoute(req, res, {
        runtime,
        stage,
        settings,
        showControl,
        toolRegistry,
        liveCanvas,
        webStage,
        liveSafety,
      });
      if (prod.handled) return;
      const s = await handleStageRoute(req, res, {
        stage, bus, settings, narrationDir: resolve('narration'), music, audio, witness, admission, runtime, liveCanvas, webStage,
      });
      if (s.handled) return;
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    const post = async (path: string, body: unknown) => {
      const res = await fetch(`${origin}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json().catch(() => ({})) };
    };
    const getJson = async (path: string) => {
      const res = await fetch(`${origin}${path}`);
      return { status: res.status, body: await res.json().catch(() => ({})) };
    };

    try {
      // Scenario 1: Load complete Awakening Minds cartridge
      const activated = await runtime.activate('awakening-minds');
      assert.equal(activated.ok, true);

      // Scenario 2: Navigate across editorial, scientific, multimedia & spatial pages
      for (const pageId of ['home', 'atlas', 'insights', 'studio', 'spatial']) {
        const nav = await post('/api/web-stage/navigate', { pageId });
        assert.equal(nav.status, 200, `navigate to ${pageId}`);
        const pub = await getJson('/api/stage/web/state');
        assert.equal(pub.body.activePage.id, pageId);
      }

      // Scenario 3: Conversational page modification (Preview -> pending hidden -> Approve -> Reject -> Undo)
      const g1 = toolRegistry.issueGrant({
        sessionGeneration,
        productionId: 'awakening-minds',
        productionRevision: 1,
        activationEpoch,
      });
      const readRes = await post('/api/show/tools', {
        grantId: g1.id,
        callId: 'r-read',
        tool: 'read_web_stage',
        arguments: JSON.stringify({}),
      });
      assert.equal(readRes.status, 200);

      // Draft in Preview mode (default direct = false)
      const draft1 = await post('/api/show/tools', {
        grantId: g1.id,
        callId: 'r-draft-1',
        tool: 'web_stage_patch',
        arguments: JSON.stringify({
          requestId: 'reh-draft-1',
          baseRevision: webStage.directorState().approvedRevision,
          ops: [
            {
              op: 'add-page',
              page: {
                id: 'rehearsal-curiosity',
                title: 'Curiosity Live',
                layout: 'split-feature',
                blocks: [
                  { id: 'reh-cur-h', kind: 'heading', region: 'header', props: { level: 1, text: 'Curiosity Live' } },
                  { id: 'reh-cur-t', kind: 'text', region: 'main', props: { body: 'Added live during rehearsal.' } },
                ],
              },
            },
          ],
        }),
      });
      assert.equal(draft1.status, 200, JSON.stringify(draft1.body));
      // Audience still does not see pending page before Director approval
      assert.equal((await getJson('/api/stage/web/state')).body.pageCount, 5);

      // Director approves exact pending revision
      const pendingRev = webStage.directorState().pendingRevision!;
      const approved = await post('/api/web-stage/approve', { revision: pendingRev });
      assert.equal(approved.status, 200);
      assert.equal((await getJson('/api/stage/web/state')).body.pageCount, 6);

      // Draft a second edit and reject it
      const draft2 = await post('/api/show/tools', {
        grantId: g1.id,
        callId: 'r-draft-2',
        tool: 'web_stage_patch',
        arguments: JSON.stringify({
          requestId: 'reh-draft-2',
          baseRevision: webStage.directorState().approvedRevision,
          ops: [{ op: 'update-block', pageId: 'rehearsal-curiosity', blockId: 'reh-cur-t', props: { body: 'Should be rejected' } }],
        }),
      });
      assert.equal(draft2.status, 200);
      assert.equal((await post('/api/web-stage/reject', {})).status, 200);
      assert.equal(webStage.directorState().hasPending, false);

      // Undo approved page creation, then verify audience synced back
      assert.equal((await post('/api/web-stage/undo', {})).status, 200);
      assert.equal((await getJson('/api/stage/web/state')).body.pageCount, 5);

      // Scenario 4 & 5: Live Sketch (draft -> approve) + Three.js patch-3d in Direct mode
      assert.equal((await post('/api/web-stage/direct', { enabled: true })).status, 200);
      stage.apply({ type: 'mode', mode: 'discuss' }, { privileged: true });
      assert.equal((await post('/api/live-canvas/authoring', { enabled: true })).status, 200);

      const sketchRes = await post('/api/show/tools', {
        grantId: g1.id,
        callId: 'r-sketch',
        tool: 'canvas-patch',
        arguments: JSON.stringify({
          requestId: 'reh-sketch-1',
          baseRevision: liveCanvas.directorState().approvedRevision,
          ops: [
            { op: 'add', element: { id: 'reh-box', kind: 'rect', x: 120, y: 120, w: 220, h: 80, fill: 'paper', stroke: 'accent', strokeWidth: 3 } },
            { op: 'add', element: { id: 'reh-lbl', kind: 'text', x: 230, y: 168, text: 'Rehearsal Diagram', size: 20, align: 'middle', color: 'ink' } },
          ],
        }),
      });
      assert.equal(sketchRes.status, 200, JSON.stringify(sketchRes.body));
      const pendingSketchRev = liveCanvas.directorState().pendingRevision!;
      assert.equal(pendingSketchRev, 1);
      assert.equal((await post('/api/live-canvas/approve', { revision: pendingSketchRev })).status, 200);
      assert.equal(liveCanvas.directorState().approvedRevision, 1);

      // Audience /stage recovers the authoritative approved sketch through the stage route
      const liveSketchAudience = await getJson('/api/stage/visual/live-sketch');
      assert.equal(liveSketchAudience.status, 200);
      assert.equal(liveSketchAudience.body.revision, 1);
      assert.ok(liveSketchAudience.body.document, 'approved live sketch must be recoverable for audience reload');

      const patch3d = await post('/api/show/tools', {
        grantId: g1.id,
        callId: 'r-3d',
        tool: 'web_stage_patch',
        arguments: JSON.stringify({
          requestId: 'reh-3d-1',
          baseRevision: webStage.directorState().approvedRevision,
          ops: [
            {
              op: 'patch-3d',
              pageId: 'spatial',
              blockId: 'am-spatial-solar',
              upsertObjects: [
                { id: 'planet-terra', kind: 'sphere', label: 'Terra (Live)', material: { color: '#fb7185' } },
              ],
            },
          ],
        }),
      });
      assert.equal(patch3d.status, 200, JSON.stringify(patch3d.body));

      // Scenario 6: Focus & exit focus on both scene-3d and svg-canvas
      assert.equal((await post('/api/web-stage/focus', { blockId: 'am-spatial-solar' })).status, 200);
      assert.equal((await getJson('/api/stage/web/state')).body.focusedBlockId, 'am-spatial-solar');
      assert.equal((await post('/api/web-stage/focus', { blockId: 'am-spatial-sketch' })).status, 200);
      assert.equal((await getJson('/api/stage/web/state')).body.focusedBlockId, 'am-spatial-sketch');
      assert.equal((await post('/api/web-stage/focus', { blockId: null })).status, 200);
      assert.equal((await getJson('/api/stage/web/state')).body.focusedBlockId, null);

      // Scenario 7: Blackout + STOP block mutations and recovery never resumes audio/playback
      stage.apply({ type: 'mode', mode: 'blackout' }, { privileged: true });
      assert.equal(stage.state().mode, 'blackout');
      stage.apply({ type: 'emergency-stop' }, { privileged: true });
      assert.equal(stage.state().stopped, true);
      assert.equal(stage.state().muted, true);
      const blockedUnderStop = await post('/api/show/tools', {
        grantId: g1.id,
        callId: 'r-stop-blocked',
        tool: 'web_stage_patch',
        arguments: JSON.stringify({
          requestId: 'reh-stop-blocked',
          baseRevision: webStage.directorState().approvedRevision,
          ops: [{ op: 'patch-3d', pageId: 'spatial', blockId: 'am-spatial-solar', animation: { speed: 2 } }],
        }),
      });
      assert.equal(blockedUnderStop.status, 409);
      assert.equal(blockedUnderStop.body.code, 'safety.stop');

      stage.apply({ type: 'clear-emergency' }, { privileged: true });
      assert.equal(stage.state().stopped, false);
      assert.equal(stage.state().mode, 'slides');
      assert.notEqual(music.state().phase, 'playing', 'clear-emergency must never auto-resume music playback');
      assert.equal(liveCanvas.directorState().liveSketch.enabled, false, 'clear-emergency must never auto-resume Live Sketch animation');

      // Scenario 8: Repeated provider session expiry & rollover (gen 1 -> gen 2 -> gen 3)
      for (const expectedGen of [2, 3]) {
        const ck = await continuity.checkpoint({
          turns: [{ role: 'assistant', text: `Rehearsal rollover checkpoint before generation ${expectedGen}.` }],
          summary: `Active on spatial page before rollover to gen ${expectedGen}.`,
        });
        assert.equal(ck.stored, true);
        sessionGeneration = expectedGen;
        liveCanvas.setSessionGeneration(sessionGeneration);
        webStage.setSessionGeneration(sessionGeneration);
        await continuity.handoff(`rehearsal_rollover_gen_${expectedGen}`);
        const resumed = await continuity.resume();
        assert.equal(resumed.ok, true);
        if (resumed.ok) assert.match(resumed.briefing, /spatial/);
        assert.equal(webStage.scope().sessionGeneration, expectedGen);
        assert.equal(liveCanvas.scope().sessionGeneration, expectedGen);
      }

      // Stale gen 1 grant is rejected after repeated rollovers
      const stale = await post('/api/show/tools', {
        grantId: g1.id,
        callId: 'r-stale-gen1',
        tool: 'web_stage_patch',
        arguments: JSON.stringify({
          requestId: 'reh-stale-gen1',
          baseRevision: webStage.directorState().approvedRevision,
          ops: [{ op: 'patch-3d', pageId: 'spatial', blockId: 'am-spatial-vectors', animation: { speed: 1.5 } }],
        }),
      });
      assert.equal(stale.status, 409);
      assert.equal(stale.body.code, 'generation.stale');

      // Fresh gen 3 grant works cleanly and preserves prior approved 3D/sketch state
      const g3 = toolRegistry.issueGrant({
        sessionGeneration: 3,
        productionId: 'awakening-minds',
        productionRevision: 1,
        activationEpoch,
      });
      const gen3Edit = await post('/api/show/tools', {
        grantId: g3.id,
        callId: 'r-gen3-edit',
        tool: 'web_stage_patch',
        arguments: JSON.stringify({
          requestId: 'reh-gen3-edit',
          baseRevision: webStage.directorState().approvedRevision,
          ops: [{ op: 'patch-3d', pageId: 'spatial', blockId: 'am-spatial-vectors', animation: { speed: 1.25 } }],
        }),
      });
      assert.equal(gen3Edit.status, 200);

      // Scenario 9: Client fence rejects stale/duplicate events and requests resync on sequence gap
      const fence = createWebStageClient();
      const snap = (await getJson('/api/stage/web/state')).body;
      assert.equal(fence.acceptSnapshot(snap).action, 'render');
      assert.equal(fence.acceptEvent(snap).action, 'ignore');
      assert.equal(fence.acceptEvent({ ...snap, seq: Math.max(0, snap.seq - 1) }).action, 'ignore');
      assert.equal(fence.acceptEvent({ ...snap, seq: snap.seq + 5 }).action, 'resync');

      // Scenario 10: Custom-code remains rejected by default at final integration stage
      const customCodeAttempt = await post('/api/show/tools', {
        grantId: g3.id,
        callId: 'r-cc-blocked',
        tool: 'web_stage_patch',
        arguments: JSON.stringify({
          requestId: 'reh-cc-blocked',
          baseRevision: webStage.directorState().approvedRevision,
          ops: [
            {
              op: 'add-block',
              pageId: 'home',
              block: { id: 'evil', kind: 'custom-code', props: { html: '<p>x</p>' } },
            },
          ],
        }),
      });
      assert.equal(customCodeAttempt.status, 409);
      assert.equal(customCodeAttempt.body.ok, false);
    } finally {
      bus.closeAll();
      server.closeIdleConnections();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
