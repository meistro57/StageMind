// Offline tests for Live Web Stage Slice 3 (#47 / Epic #44):
//   - Typed Web Stage tools via show-tools.ts registry & live-voice-tools adapter
//   - Preview-by-default private pending drafts, exact-revision approval, reject,
//     Director-authorized Direct mode, working-draft inspection, and bounded undo
//   - Multi-turn Awakening Minds authoring sequence (create curiosity page, add
//     heading/text/cards/illustrative chart, modify 1 block, navigate away/back,
//     approve, undo, provider session rollover with continuity briefing)
//   - Rejection of stale, unauthorized, replayed, concurrent, fabricated-metric,
//     forbidden-HTML/JS, and STOP-blocked mutations; Pocket Remote constrained

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { cp, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { settingsFromEnv } from '../server/config.ts';
import { createHandler } from '../server/http.ts';
import { createBus } from '../server/events.ts';
import { createStage, handleStageRoute } from '../server/stage-http.ts';
import { createProductionRuntime } from '../server/production-runtime.ts';
import { handleProductionRoute } from '../server/production-http.ts';
import { createWebStageController, type WebStageDocument } from '../server/web-stage.ts';
import { handleWebStageRoute } from '../server/web-stage-http.ts';
import { createShowControl, createShowToolRegistry, SHOW_TOOL_NAMES, type ShowToolDeps } from '../server/show-tools.ts';
import { createLiveVoiceToolAdapter } from '../server/live-voice-tools.ts';
import { EVENTS } from '../server/protocol.ts';
import { createContinuity } from '../server/continuity.ts';
import { createMemoryCheckpointStore } from '../server/checkpoint-store.ts';
import { composePlanBriefing } from '../server/presentation-plan.ts';
import { preflightProduction, resolveProductionAsset } from '../server/production.ts';
import { createPairing } from '../server/pairing.ts';
import { handleRemoteRoute } from '../server/remote.ts';
import { initialStage, transition, type Deck } from '../server/stage.ts';

async function loadAwakeningMinds() {
  const root = resolve('examples/web-stage/awakening-minds');
  const raw = JSON.parse(await readFile(join(root, 'production.json'), 'utf8')) as unknown;
  const res = await preflightProduction(raw, root, {
    exists: async (file) => {
      const target = resolveProductionAsset(root, file);
      if (!target) return false;
      try {
        return (await stat(target)).isFile();
      } catch {
        return false;
      }
    },
  });
  assert.equal(res.ok, true);
  return res.production!;
}

function makeOfflineToolHarness(prod: Awaited<ReturnType<typeof loadAwakeningMinds>>) {
  const deck: Deck = {
    slides: prod.scenes.map((s) => ({
      sceneId: s.id,
      title: s.title,
      body: s.body,
      ...(s.notes ? { notes: s.notes } : {}),
      ...(s.visual ? { visual: s.visual } : {}),
    })),
  };
  let stageState = initialStage(deck);
  let sessionGen = 1;
  const publishedEvents: Array<{ webRevision: number; activePageId: string | null; reason?: string }> = [];
  const webStage = createWebStageController({
    enabled: true,
    initialScope: { productionId: prod.id, productionRevision: prod.revision, activationEpoch: 1, sessionGeneration: sessionGen },
    onPublish: (ev) => publishedEvents.push({ webRevision: ev.webRevision, activePageId: ev.activePageId, reason: ev.reason }),
  });
  webStage.loadProduction({
    scope: { productionId: prod.id, productionRevision: prod.revision, activationEpoch: 1, sessionGeneration: sessionGen },
    document: prod.webStage as WebStageDocument,
    declaredMedia: prod.media,
    activeSceneId: stageState.sceneId,
  });

  const showControl = createShowControl(true);
  const registry = createShowToolRegistry();
  const safety = () => ({ stopped: stageState.stopped, muted: stageState.muted, mode: stageState.mode });
  const deps = (): ShowToolDeps => ({
    deck,
    state: stageState,
    enabled: showControl.enabled(),
    visuals: prod.visuals,
    webStage,
    liveSafety: safety(),
    apply(command) {
      const r = transition(stageState, deck, command);
      if (r.changed) {
        stageState = r.state;
        webStage.syncFromStage({ sceneId: stageState.sceneId, stopped: stageState.stopped, mode: stageState.mode });
      }
      return { ok: r.changed, status: r.changed ? 200 : 409, body: { changed: r.changed, refused: r.refused } };
    },
  });

  const issueGrant = () =>
    registry.issueGrant({
      sessionGeneration: sessionGen,
      productionId: prod.id,
      productionRevision: prod.revision,
      activationEpoch: 1,
      allowedTools: SHOW_TOOL_NAMES,
      showControlEnabled: true,
    });

  const continuity = createContinuity({
    store: createMemoryCheckpointStore(),
    mode: 'public',
    production: { id: `${prod.id}#${prod.revision}`, title: prod.title },
    retentionDefault: true,
    webStage: () => webStage.briefing(),
    plan: () => composePlanBriefing(deck, stageState, { deckTitle: prod.title }),
  });

  return {
    deck,
    webStage,
    showControl,
    registry,
    continuity,
    publishedEvents,
    safety,
    deps,
    issueGrant,
    stageState: () => stageState,
    rolloverGeneration: () => {
      sessionGen += 1;
      webStage.setSessionGeneration(sessionGen);
      return sessionGen;
    },
    triggerStop: () => {
      stageState = transition(stageState, deck, { type: 'emergency-stop' }).state;
    },
    clearStop: () => {
      stageState = transition(stageState, deck, { type: 'clear-emergency' }).state;
    },
  };
}

test('full 9-step offline multi-turn conversational authoring sequence on Awakening Minds with mock live tool adapter & rollover', async () => {
  const prod = await loadAwakeningMinds();
  const h = makeOfflineToolHarness(prod);
  let grant = h.issueGrant();
  let adapter = createLiveVoiceToolAdapter({
    registry: h.registry,
    grantId: grant.id,
    resolveDeps: () => ({ deps: h.deps(), scope: h.webStage.scope(), safety: h.safety() }),
  });

  const callToolViaAdapter = (callId: string, name: string, args: Record<string, unknown>) => {
    const respId = `resp_${callId}`;
    adapter.handleEvent({
      type: EVENTS.responseEvent,
      event_id: `evt_created_${callId}`,
      delegation_id: 'dlg_s3',
      event: { type: 'response.created', response_id: respId, response: { id: respId, output: [] } },
    } as any);
    const fnRes = adapter.handleEvent({
      type: EVENTS.responseEvent,
      event_id: `evt_fn_${callId}`,
      delegation_id: 'dlg_s3',
      event: {
        type: 'response.output_item.done',
        response_id: respId,
        item: {
          type: 'function_call',
          id: `fc_${callId}`,
          call_id: callId,
          name,
          arguments: JSON.stringify(args),
        },
      },
    } as any);
    const completed = adapter.handleEvent({
      type: EVENTS.responseEvent,
      event_id: `evt_done_${callId}`,
      delegation_id: 'dlg_s3',
      event: { type: 'response.completed', response_id: respId, output: [] },
    } as any);
    const allActions = [...fnRes.actions, ...completed.actions];
    const out = allActions.find((a) => a.type === EVENTS.responseItemCreate) as { item?: { output?: string } } | undefined;
    assert.ok(out?.item?.output, `tool ${name} must return a correlated function_call_output`);
    return JSON.parse(out!.item!.output!) as Record<string, any>;
  };

  // 1. Inspect current presentation (read_web_stage)
  const inspect1 = callToolViaAdapter('c1', 'read_web_stage', {});
  assert.equal(inspect1.ok, true);
  assert.equal(inspect1.result.activePageId, 'home');
  assert.equal(inspect1.result.approvedRevision, 1);
  assert.equal(inspect1.result.pages.length, 4);
  assert.ok(inspect1.result.capabilities.blockKinds.includes('chart'));
  assert.ok(inspect1.result.capabilities.themes.includes('awakening-dusk'));
  assert.doesNotMatch(JSON.stringify(inspect1), /DIRECTOR-ONLY/, 'read_web_stage must never leak notes');

  // 2. Create a new page about curiosity (Preview mode default -> private pending draft!)
  const createCuriosity = callToolViaAdapter('c2', 'web_stage_patch', {
    baseRevision: inspect1.result.approvedRevision,
    requestId: 'req-create-curiosity',
    ops: [
      {
        op: 'add-page',
        page: {
          id: 'curiosity',
          title: 'Curiosity',
          eyebrow: '05 · LIVE AUTHORED',
          layout: 'data-brief',
          theme: { preset: 'awakening-dusk', accent: 'gold', surface: 'glass', typography: 'editorial', motion: 'smooth', radius: 'soft' },
          blocks: [
            {
              id: 'curiosity-head',
              kind: 'heading',
              region: 'header',
              props: { eyebrow: '05 · LIVE CONVERSATIONAL AUTHORING', text: 'The Architecture Of Curiosity', level: 1 },
            },
          ],
        },
      },
      { op: 'navigate', pageId: 'curiosity' },
    ],
  });
  assert.equal(createCuriosity.ok, true);
  assert.equal(createCuriosity.direct, false);
  assert.equal(createCuriosity.approvalRequired, true);
  assert.equal(createCuriosity.pendingRevision, 2);

  // Audience public snapshot MUST NOT contain the private pending curiosity page yet!
  assert.equal(h.webStage.publicState().pageCount, 4);
  assert.equal(h.webStage.publicState().activePageId, 'home');
  assert.doesNotMatch(JSON.stringify(h.webStage.publicState()), /The Architecture Of Curiosity/);

  // Pending draft inspection refused until Director explicitly authorizes it
  const unauthPendingRead = callToolViaAdapter('c2b', 'read_web_stage', { source: 'pending' });
  assert.equal(unauthPendingRead.ok, false);
  assert.equal(unauthPendingRead.code, 'draft.unauthorized');

  // Director enables working-draft inspection -> AI can inspect pending revision 2
  h.webStage.setWorkingDraftInspection(true);
  const authPendingRead = callToolViaAdapter('c2c', 'read_web_stage', { source: 'pending', revision: 2 });
  assert.equal(authPendingRead.ok, true);
  assert.equal(authPendingRead.result.activePageId, 'curiosity');

  // 3. Add explanatory text, cards and an explicitly illustrative chart onto pending page
  // First verify fabricated non-illustrative chart without source is REFUSED!
  const fabricatedChart = callToolViaAdapter('c3bad', 'web_stage_patch', {
    baseRevision: 2,
    requestId: 'req-fabricated-chart',
    ops: [
      {
        op: 'add-block',
        pageId: 'curiosity',
        block: {
          id: 'curiosity-fake-chart',
          kind: 'chart',
          region: 'main',
          props: {
            chartType: 'bar',
            title: 'Fabricated Metric',
            illustrative: false,
            points: [{ label: 'Q1', value: 99 }],
          },
        },
      },
    ],
  });
  assert.equal(fabricatedChart.ok, false);
  assert.equal(fabricatedChart.code, 'webstage.validation_failed');
  assert.equal(h.webStage.directorState().pendingRevision, 2, 'failed patch must leave pending revision intact');

  // Now submit valid explanatory text, cards and explicitly illustrative chart!
  const populateCuriosity = callToolViaAdapter('c3', 'web_stage_patch', {
    baseRevision: 2,
    requestId: 'req-populate-curiosity',
    ops: [
      {
        op: 'add-block',
        pageId: 'curiosity',
        block: {
          id: 'curiosity-chart',
          kind: 'chart',
          region: 'main',
          props: {
            chartType: 'bar',
            title: 'Curiosity Exploration Depth',
            subtitle: 'Illustrative conceptual model of question-driven learning',
            illustrative: true,
            source: 'Awakening Minds conceptual workshop model (illustrative)',
            points: [
              { label: 'Notice', value: 45, tone: 'default' },
              { label: 'Question', value: 78, tone: 'accent' },
              { label: 'Test', value: 88, tone: 'accent' },
              { label: 'Synthesize', value: 96, tone: 'ok' },
            ],
          },
        },
      },
      {
        op: 'add-block',
        pageId: 'curiosity',
        block: {
          id: 'curiosity-text',
          kind: 'text',
          region: 'aside',
          props: {
            heading: 'Why Curiosity Matters Live',
            emphasis: 'lead',
            body: 'Questions reshape a room in real time. With StageMind Web Stage, new pages and visual arguments emerge safely under Director approval.',
          },
        },
      },
      {
        op: 'add-block',
        pageId: 'curiosity',
        block: {
          id: 'curiosity-cards',
          kind: 'cards',
          region: 'footer',
          props: {
            columns: 3,
            variant: 'glass',
            items: [
              { id: 'c-notice', eyebrow: 'STEP 01', title: 'Open Inquiry', body: 'Start with genuine questions instead of fixed bullet points.', tone: 'accent' },
              { id: 'c-verify', eyebrow: 'STEP 02', title: 'Honest Evidence', body: 'Every chart declares provenance or an explicit illustrative label.', tone: 'ok' },
              { id: 'c-direct', eyebrow: 'STEP 03', title: 'Human Governance', body: 'Drafts stay private until exact-revision Director approval.' },
            ],
          },
        },
      },
    ],
  });
  assert.equal(populateCuriosity.ok, true);
  assert.equal(populateCuriosity.pendingRevision, 3);

  // 6 (part A). Review and approve exact pending revision; stale revision refused!
  const staleApprove = h.webStage.approve(2, h.safety());
  assert.equal(staleApprove.ok, false);
  if (!staleApprove.ok) assert.equal(staleApprove.code, 'stale_revision');

  const approved = h.webStage.approve(3, h.safety());
  assert.equal(approved.ok, true);
  assert.equal(h.webStage.publicState().activePageId, 'curiosity');
  assert.equal(h.webStage.publicState().pageCount, 5);
  const revAfterApprove = h.webStage.publicState().webRevision;
  assert.equal(revAfterApprove, 3);

  // 4. Enable Direct mode (explicit Director opt-in) & modify ONE component
  h.webStage.setDirectMode(true);
  const modifyOne = callToolViaAdapter('c4', 'web_stage_patch', {
    baseRevision: revAfterApprove,
    requestId: 'req-modify-heading',
    ops: [
      {
        op: 'update-block',
        pageId: 'curiosity',
        blockId: 'curiosity-head',
        props: { text: 'Curiosity In Action — Live Updated' },
      },
    ],
  });
  assert.equal(modifyOne.ok, true);
  assert.equal(modifyOne.direct, true);
  assert.equal(modifyOne.approvedRevision, 4);

  // 5. Navigate to another page (atlas) and return to curiosity
  const navAtlas = callToolViaAdapter('c5a', 'request_show_action', { action: 'web-stage-navigate', pageId: 'atlas' });
  assert.equal(navAtlas.ok, true);
  assert.equal(h.webStage.publicState().activePageId, 'atlas');
  assert.equal(h.stageState().sceneId, 'atlas', 'scene-bound navigation must sync stage.ts');

  const navBack = callToolViaAdapter('c5b', 'request_show_action', { action: 'web-stage-navigate', pageId: 'curiosity' });
  assert.equal(navBack.ok, true);
  assert.equal(h.webStage.publicState().activePageId, 'curiosity');

  // 7. Undo an approved change -> heading reverts from "Curiosity In Action — Live Updated" back to "The Architecture Of Curiosity"
  const undone = callToolViaAdapter('c7', 'request_show_action', { action: 'web-stage-undo' });
  assert.equal(undone.ok, true);
  const headAfterUndo = h.webStage.publicState().activePage?.blocks.find((b) => b.id === 'curiosity-head');
  assert.equal((headAfterUndo as any)?.props?.text, 'The Architecture Of Curiosity');

  // 8. Exercise provider session rollover via continuity + new generation grant
  await h.continuity.checkpoint({
    turns: [
      { role: 'user', text: 'Create a curiosity page and show an illustrative chart.' },
      { role: 'assistant', text: 'Created and published the curiosity page with heading, text, cards and chart.' },
    ],
    summary: 'Authored the curiosity page on Awakening Minds.',
  });
  await h.continuity.handoff('provider_session_rollover');
  const resumed = await h.continuity.resume();
  assert.equal(resumed.ok, true);
  if (!resumed.ok) return;
  assert.match(resumed.briefing, /Approved Web Stage: revision \d+/);
  assert.match(resumed.briefing, /curiosity/);
  assert.match(resumed.briefing, /do not replay historical edits/i);

  // Advance generation, revoke old grant, prove old grant is rejected as stale
  const oldGrantId = grant.id;
  h.rolloverGeneration();
  const staleGenCall = h.registry.dispatch({
    tool: 'web_stage_patch',
    arguments: { baseRevision: h.webStage.publicState().webRevision, requestId: 'req-stale-gen', ops: [{ op: 'navigate', pageId: 'home' }] },
    callId: 'c8-stale',
    grantId: oldGrantId,
    deps: h.deps(),
    safety: h.safety(),
    currentScope: h.webStage.scope(),
  });
  assert.equal(staleGenCall.ok, false);
  assert.equal(staleGenCall.code, 'generation.stale');

  // Expire old adapter, issue new grant on new generation and continue editing without losing curiosity page context!
  adapter.expire('session rollover');
  grant = h.issueGrant();
  adapter = createLiveVoiceToolAdapter({
    registry: h.registry,
    grantId: grant.id,
    resolveDeps: () => ({ deps: h.deps(), scope: h.webStage.scope(), safety: h.safety() }),
  });
  const postRolloverInspect = callToolViaAdapter('c8-read', 'read_web_stage', {});
  assert.equal(postRolloverInspect.ok, true);
  assert.equal(postRolloverInspect.result.activePageId, 'curiosity');

  const postRolloverEdit = callToolViaAdapter('c8-edit', 'web_stage_patch', {
    baseRevision: postRolloverInspect.result.approvedRevision,
    requestId: 'req-post-rollover',
    ops: [{ op: 'set-theme', pageId: 'curiosity', theme: { preset: 'aurora-studio', accent: 'violet', surface: 'elevated', typography: 'editorial', motion: 'smooth', radius: 'soft' } }],
  });
  assert.equal(postRolloverEdit.ok, true);

  // 9. Reject stale revision, concurrent conflict, arbitrary HTML/JS, unauthorized control OFF, and STOP!
  const staleRevEdit = callToolViaAdapter('c9-stale', 'web_stage_patch', {
    baseRevision: 1,
    requestId: 'req-stale-rev',
    ops: [{ op: 'navigate', pageId: 'home' }],
  });
  assert.equal(staleRevEdit.ok, false);
  assert.equal(staleRevEdit.code, 'webstage.stale_revision');

  const evilHtmlEdit = callToolViaAdapter('c9-evil', 'web_stage_patch', {
    baseRevision: h.webStage.publicState().webRevision,
    requestId: 'req-evil-html',
    ops: [{ op: 'add-block', pageId: 'curiosity', block: { id: 'evil-1', kind: 'html', props: { html: '<script>alert(1)</script>' } } }],
  });
  assert.equal(evilHtmlEdit.ok, false);
  assert.equal(evilHtmlEdit.code, 'webstage.validation_failed');

  h.showControl.set(false);
  const unauthEdit = callToolViaAdapter('c9-unauth', 'web_stage_patch', {
    baseRevision: h.webStage.publicState().webRevision,
    requestId: 'req-unauth',
    ops: [{ op: 'navigate', pageId: 'home' }],
  });
  assert.equal(unauthEdit.ok, false);
  assert.equal(unauthEdit.code, 'control.disabled');

  h.showControl.set(true);
  h.triggerStop();
  const stopMutate = callToolViaAdapter('c9-stop', 'web_stage_patch', {
    baseRevision: h.webStage.publicState().webRevision,
    requestId: 'req-stop-blocked',
    ops: [{ op: 'navigate', pageId: 'home' }],
  });
  assert.equal(stopMutate.ok, false);
  assert.equal(stopMutate.code, 'safety.stop');

  // Read-only inspection STILL works while STOP is latched
  const stopRead = callToolViaAdapter('c9-stop-read', 'read_web_stage', {});
  assert.equal(stopRead.ok, true);
});

test('Director HTTP governance endpoints enforce auth, exact approval, reject, undo, and keep Pocket Remote constrained', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stagemind-s3-http-'));
  try {
    await cp(resolve('examples/web-stage/awakening-minds'), join(dir, 'awakening-minds'), { recursive: true });
    const directorToken = 'director-secret-token-123456';
    const settings = settingsFromEnv({
      PORT: '3000',
      HOST: '127.0.0.1',
      DIRECTOR_TOKEN: directorToken,
      WEB_STAGE_ENABLED: '1',
    });
    const bus = createBus();
    const deck: Deck = { slides: [{ title: 'Default', body: 'Classic' }] };
    let wsRef: ReturnType<typeof createWebStageController> | undefined;
    const stage = createStage({
      settings,
      bus,
      deck,
      onChange: (state) => wsRef?.syncFromStage({ sceneId: state.sceneId, stopped: state.stopped, mode: state.mode }),
    });
    let epoch = 0;
    const webStage = createWebStageController({
      enabled: true,
      initialScope: { productionId: 'default', productionRevision: 0, activationEpoch: 0, sessionGeneration: 0 },
      onPublish: (payload) => bus.publish({ type: 'web-stage', payload }),
    });
    wsRef = webStage;
    let runtimeRef: ReturnType<typeof createProductionRuntime> | null = null;
    const runtime = createProductionRuntime({
      directory: dir,
      stage,
      bus,
      defaultDeck: deck,
      onActivate: (summary) => {
        epoch += 1;
        const p = runtimeRef?.active() ?? null;
        webStage.loadProduction({
          scope: { productionId: summary?.id ?? 'default', productionRevision: summary?.revision ?? 0, activationEpoch: epoch, sessionGeneration: 0 },
          document: p?.webStage ?? null,
          declaredMedia: p?.media ?? [],
          activeSceneId: stage.state().sceneId,
        });
      },
    });
    runtimeRef = runtime;
    const showControl = createShowControl(true);
    const toolRegistry = createShowToolRegistry();
    const pairing = createPairing();
    const safety = () => ({ stopped: stage.state().stopped, muted: stage.state().muted, mode: stage.state().mode });

    const server = createServer(
      createHandler({
        settings,
        createSession: async () => { throw new Error('offline'); },
        hangupSession: async () => {},
        stage: async (req, res) => {
          const ws = await handleWebStageRoute(req, res, { webStage, runtime, stage, settings, safety });
          if (ws.handled) return ws;
          const prod = await handleProductionRoute(req, res, { runtime, settings, stage, showControl, webStage, liveSafety: safety, toolRegistry });
          if (prod.handled) return prod;
          const rem = await handleRemoteRoute(req, res, { stage, bus, settings, pairing, runtime });
          if (rem.handled) return rem;
          return handleStageRoute(req, res, { stage, bus, settings, runtime, webStage });
        },
      }),
    );

    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    const origin = `http://127.0.0.1:${port}`;
    settings.port = port;
    settings.origin = origin;

    try {
      const post = (path: string, body: unknown, extraHeaders: Record<string, string> = {}) =>
        fetch(`${origin}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin, ...extraHeaders },
          body: JSON.stringify(body),
        });

      assert.equal((await post('/api/production/activate', { id: 'awakening-minds' })).status, 200);

      // AI patch via /api/show/tools creates a private pending draft (Preview default)
      const patchRes = await post('/api/show/tools', {
        tool: 'web_stage_patch',
        callId: 'http-c1',
        arguments: {
          baseRevision: 1,
          requestId: 'http-draft-1',
          ops: [{ op: 'update-block', pageId: 'home', blockId: 'am-home-hero', props: { badge: 'PENDING DRAFT BADGE' } }],
        },
      });
      assert.equal(patchRes.status, 200);
      const patchBody = (await patchRes.json()) as { ok: boolean; pendingRevision: number; approvalRequired: boolean };
      assert.equal(patchBody.ok, true);
      assert.equal(patchBody.approvalRequired, true);
      assert.equal(patchBody.pendingRevision, 2);

      // Audience state must NOT contain PENDING DRAFT BADGE
      const pubBefore = await (await fetch(`${origin}/api/stage/web/state`)).json();
      assert.doesNotMatch(JSON.stringify(pubBefore), /PENDING DRAFT BADGE/);

      // Director state exposes pending draft for review
      const dirState = (await (await fetch(`${origin}/api/web-stage/state`)).json()) as { hasPending: boolean; pendingRevision: number };
      assert.equal(dirState.hasPending, true);
      assert.equal(dirState.pendingRevision, 2);

      // Reject discards pending draft cleanly
      assert.equal((await post('/api/web-stage/reject', {})).status, 200);
      const afterReject = (await (await fetch(`${origin}/api/web-stage/state`)).json()) as { hasPending: boolean };
      assert.equal(afterReject.hasPending, false);

      // Re-create draft and approve exact revision
      const patch2 = await post('/api/show/tools', {
        tool: 'web_stage_patch',
        callId: 'http-c2',
        arguments: {
          baseRevision: 1,
          requestId: 'http-draft-2',
          ops: [{ op: 'update-block', pageId: 'home', blockId: 'am-home-hero', props: { badge: 'APPROVED LIVE BADGE' } }],
        },
      });
      assert.equal(patch2.status, 200);
      assert.equal((await post('/api/web-stage/approve', { revision: 99 })).status, 409, 'stale approval must return 409');
      assert.equal((await post('/api/web-stage/approve', { revision: 2 })).status, 200);

      const pubAfter = await (await fetch(`${origin}/api/stage/web/state`)).json();
      assert.match(JSON.stringify(pubAfter), /APPROVED LIVE BADGE/);

      // Undo restores original badge
      assert.equal((await post('/api/web-stage/undo', {})).status, 200);
      const pubUndone = await (await fetch(`${origin}/api/stage/web/state`)).json();
      assert.doesNotMatch(JSON.stringify(pubUndone), /APPROVED LIVE BADGE/);

      // Direct toggle and working-draft-inspection toggle work via Director routes
      const directOn = await post('/api/web-stage/direct', { enabled: true });
      assert.equal(directOn.status, 200);
      assert.equal(((await directOn.json()) as { direct: boolean }).direct, true);

      const inspectOn = await post('/api/web-stage/working-draft-inspection', { enabled: true });
      assert.equal(inspectOn.status, 200);
      assert.equal(((await inspectOn.json()) as { workingDraftInspection: boolean }).workingDraftInspection, true);

      // Non-loopback paired remote cookie MUST NOT authorize Director governance endpoints (/api/web-stage/*)
      const issued = pairing.issueCode();
      const paired = pairing.redeem(issued.code, 'Phone');
      assert.equal(paired.ok, true);
      if (paired.ok) {
        for (const guardedPath of ['/api/web-stage/state', '/api/web-stage/approve', '/api/web-stage/direct', '/api/web-stage/undo']) {
          let statusCode = 0;
          const fakeReq = {
            method: guardedPath.endsWith('/state') ? 'GET' : 'POST',
            url: guardedPath,
            headers: {
              host: '10.0.0.10:3000',
              origin: 'http://10.0.0.10:3000',
              cookie: `sm_remote=${paired.token}`,
            },
            socket: { remoteAddress: '10.0.0.99' },
            [Symbol.asyncIterator]: async function* () {
              yield Buffer.from('{}');
            },
          } as unknown as import('node:http').IncomingMessage;
          const fakeRes = {
            writeHead(code: number) { statusCode = code; },
            end() {},
          } as unknown as import('node:http').ServerResponse;
          const res = await handleWebStageRoute(fakeReq, fakeRes, { webStage, runtime, stage, settings, safety });
          assert.equal(res.handled, true);
          assert.equal(statusCode, 401, `paired remote must receive 401 on ${guardedPath}`);
        }
      }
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
