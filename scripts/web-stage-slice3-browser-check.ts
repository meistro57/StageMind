// Offline Chromium browser demonstration & proof for Live Web Stage Slice 3 (#47 / Epic #44).
//
// Executes the complete 9-step offline multi-turn conversational authoring sequence
// on the Awakening Minds cartridge against a real loopback StageMind server and
// headless Chromium /stage display (zero paid inference calls):
//   1. Inspect Awakening Minds (read_web_stage) — capture before screenshot
//   2. Create a new page about curiosity (Preview mode -> private pending draft;
//      verify zero leakage to audience DOM)
//   3. Add heading, explanatory text, cards and an explicitly illustrative chart
//      (also prove fabricated non-illustrative chart is refused)
//   4. Review & approve exact pending revision -> live stage renders curiosity
//   5. Modify one component in Direct mode -> verify unchanged sibling DOM nodes
//      are preserved (exact === identity, zero remount)
//   6. Navigate to Atlas and return to Curiosity via request_show_action
//   7. Undo approved heading edit via request_show_action ('web-stage-undo')
//   8. Exercise provider session rollover (continuity checkpoint/handoff/resume,
//      advance generation, reject stale old-generation tool call, continue editing)
//   9. Verify rejection of stale, unauthorized, arbitrary HTML/JS and STOP mutations
//
// Run with:
//   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/web-stage-slice3-browser-check.ts

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { settingsFromEnv } from '../server/config.ts';
import { createHandler } from '../server/http.ts';
import { createBus } from '../server/events.ts';
import { createStage, createMusicHolder, handleStageRoute } from '../server/stage-http.ts';
import { createAudioHolder } from '../server/audio-state.ts';
import { createWitnessIssuer } from '../server/witness.ts';
import { createAdmissionDesk } from '../server/audience-admission.ts';
import { createProductionRuntime } from '../server/production-runtime.ts';
import { handleProductionRoute } from '../server/production-http.ts';
import { createShowControl, createShowToolRegistry, SHOW_TOOL_NAMES } from '../server/show-tools.ts';
import { createLiveCanvas, LIVE_VISUAL_ID, liveSketchPublishPayload } from '../server/live-visual.ts';
import { createWebStageController } from '../server/web-stage.ts';
import { handleWebStageRoute } from '../server/web-stage-http.ts';
import { createContinuity } from '../server/continuity.ts';
import { createMemoryCheckpointStore } from '../server/checkpoint-store.ts';
import { composePlanBriefing } from '../server/presentation-plan.ts';
import { launchChromium } from './browser-check-helpers.ts';
import type { Deck } from '../server/stage.ts';

const EVIDENCE_DIR = resolve('.stagemind/web-stage-slice3');
const SHOT_DIR = join(EVIDENCE_DIR, 'screenshots');

const defaultDeck: Deck = {
  slides: [{ title: 'StageMind Classic', body: 'Default fallback deck.' }],
};

async function postJson(origin: string, path: string, body: unknown) {
  const res = await fetch(`${origin}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

async function main() {
  await mkdir(SHOT_DIR, { recursive: true });
  const tempDir = await mkdtemp(join(tmpdir(), 'stagemind-ws-s3-browser-'));
  await cp(resolve('examples/web-stage/awakening-minds'), join(tempDir, 'awakening-minds'), { recursive: true });

  const settings = settingsFromEnv({ PORT: '3000', HOST: '127.0.0.1', WEB_STAGE_ENABLED: '1' });
  const bus = createBus();
  let wsRef: ReturnType<typeof createWebStageController> | undefined;
  const stage = createStage({
    settings,
    bus,
    deck: defaultDeck,
    onChange: (state) => wsRef?.syncFromStage({ sceneId: state.sceneId, stopped: state.stopped, mode: state.mode }),
  });

  let activationEpoch = 0;
  let sessionGeneration = 1;
  const liveCanvas = createLiveCanvas({
    initialScope: { productionId: 'default', productionRevision: 0, activationEpoch: 0, sessionGeneration },
    onPublish: (document, revision, _scope, info) => {
      if (document && stage.state().canvas?.documentId !== LIVE_VISUAL_ID) {
        stage.apply({ type: 'canvas', command: { type: 'set-document', documentId: LIVE_VISUAL_ID, steps: 1 } }, { privileged: true });
      }
      bus.publish({ type: 'visual-update', payload: liveSketchPublishPayload(document, revision, info, stage.state().revision) });
    },
  });
  const webStage = createWebStageController({
    enabled: true,
    initialScope: { productionId: 'default', productionRevision: 0, activationEpoch: 0, sessionGeneration },
    onPublish: (payload) => bus.publish({ type: 'web-stage', payload }),
  });
  wsRef = webStage;

  let runtimeRef: ReturnType<typeof createProductionRuntime> | null = null;
  const runtime = createProductionRuntime({
    directory: tempDir,
    stage,
    bus,
    defaultDeck,
    onActivate: (summary) => {
      activationEpoch += 1;
      const p = runtimeRef?.active() ?? null;
      liveCanvas.setProduction(summary?.id ?? 'default', summary?.revision ?? 0, activationEpoch);
      liveCanvas.setSessionGeneration(sessionGeneration);
      webStage.loadProduction({
        scope: {
          productionId: summary?.id ?? 'default',
          productionRevision: summary?.revision ?? 0,
          activationEpoch,
          sessionGeneration,
        },
        document: p?.webStage ?? null,
        declaredMedia: p?.media ?? [],
        activeSceneId: stage.state().sceneId,
      });
    },
  });
  runtimeRef = runtime;

  const continuity = createContinuity({
    store: createMemoryCheckpointStore(),
    mode: 'public',
    production: { id: 'awakening-minds#1', title: 'Awakening Minds' },
    retentionDefault: true,
    webStage: () => webStage.briefing(),
    plan: () => composePlanBriefing(stage.deck(), stage.state(), { deckTitle: 'Awakening Minds' }),
  });

  const showControl = createShowControl(true);
  const toolRegistry = createShowToolRegistry();
  const music = createMusicHolder(bus);
  const audio = createAudioHolder(bus);
  const witness = createWitnessIssuer();
  const admission = createAdmissionDesk();
  const safety = () => {
    const s = stage.state();
    return { stopped: s.stopped, muted: s.muted, mode: s.mode };
  };

  const server = createServer(
    createHandler({
      settings,
      createSession: async () => { throw new Error('offline only'); },
      hangupSession: async () => {},
      stage: async (req, res) => {
        const ws = await handleWebStageRoute(req, res, { webStage, runtime, stage, settings, safety });
        if (ws.handled) return ws;
        const prod = await handleProductionRoute(req, res, { runtime, settings, stage, showControl, liveCanvas, webStage, liveSafety: safety, toolRegistry });
        if (prod.handled) return prod;
        return handleStageRoute(req, res, { stage, bus, settings, music, audio, witness, admission, runtime, liveCanvas, webStage });
      },
    }),
  );

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const address = server.address() as { port: number };
  const origin = `http://127.0.0.1:${address.port}`;
  settings.port = address.port;
  settings.origin = origin;

  const { browser } = await launchChromium();
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const externalRequests: string[] = [];
  const screenshots: string[] = [];
  const toolTrace: Array<Record<string, unknown>> = [];
  const revisionHistory: Array<Record<string, unknown>> = [];
  const safetyChecks: Record<string, unknown> = {};

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    page.on('console', (msg: any) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
    page.on('pageerror', (err: any) => pageErrors.push(String(err)));
    page.on('request', (req: any) => {
      const url = req.url();
      if (!url.startsWith(origin) && !url.startsWith('data:')) externalRequests.push(url);
    });

    const shot = async (name: string) => {
      const path = join(SHOT_DIR, name);
      await page.screenshot({ path });
      screenshots.push(path);
      return path;
    };

    const recordRev = (step: string) => {
      const dir = webStage.directorState();
      revisionHistory.push({
        step,
        approvedRevision: dir.approvedRevision,
        pendingRevision: dir.pendingRevision,
        activePageId: dir.activePageId,
        pendingActivePageId: dir.pendingActivePageId,
        direct: dir.direct,
        sessionGeneration: dir.scope.sessionGeneration,
      });
    };

    const issueSessionGrant = () => {
      const s = webStage.scope();
      return toolRegistry.issueGrant({
        sessionGeneration: s.sessionGeneration,
        productionId: s.productionId,
        productionRevision: s.productionRevision,
        activationEpoch: s.activationEpoch,
        allowedTools: SHOW_TOOL_NAMES,
        showControlEnabled: true,
      });
    };

    const dispatchTool = async (step: string, grantId: string, callId: string, tool: string, args: Record<string, unknown>) => {
      const res = await postJson(origin, '/api/show/tools', { grantId, callId, tool, arguments: args });
      toolTrace.push({
        step,
        callId,
        tool,
        httpStatus: res.status,
        ok: res.body.ok,
        code: res.body.code ?? null,
        approvedRevision: res.body.approvedRevision ?? res.body.result?.approvedRevision ?? null,
        pendingRevision: res.body.pendingRevision ?? res.body.result?.pendingRevision ?? null,
        approvalRequired: res.body.approvalRequired ?? res.body.result?.approvalRequired ?? null,
        activePageId: res.body.result?.activePageId ?? null,
      });
      return res;
    };

    const checkLayoutFit = async (label: string) => {
      const m = await page.evaluate(() => {
        const ws = document.getElementById('web-stage');
        const blocks = [...document.querySelectorAll('#web-stage .ws-page .ws-block')].map((el) => {
          const r = el.getBoundingClientRect();
          return { id: (el as HTMLElement).dataset.blockId, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
        });
        const overlaps: string[] = [];
        for (let i = 0; i < blocks.length; i += 1) {
          for (let j = i + 1; j < blocks.length; j += 1) {
            const a = blocks[i]!;
            const b = blocks[j]!;
            if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2) {
              overlaps.push(`${a.id}<->${b.id}`);
            }
          }
        }
        return { wsHidden: ws?.hidden ?? true, clientW: ws?.clientWidth ?? 0, scrollW: ws?.scrollWidth ?? 0, clientH: ws?.clientHeight ?? 0, scrollH: ws?.scrollHeight ?? 0, overlaps };
      });
      assert.equal(m.wsHidden, false, `${label}: #web-stage must be visible`);
      assert.ok(m.scrollW <= m.clientW + 2, `${label}: horizontal overflow ${m.scrollW} > ${m.clientW}`);
      assert.ok(m.scrollH <= m.clientH + 2, `${label}: vertical overflow ${m.scrollH} > ${m.clientH}`);
      assert.deepEqual(m.overlaps, [], `${label}: overlapping blocks: ${m.overlaps.join(', ')}`);
      return m;
    };

    // Boot /stage and activate Awakening Minds
    await page.goto(`${origin}/stage`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.getElementById('title')?.textContent === 'StageMind Classic');
    await page.evaluate(() => document.getElementById('audio-prep')?.remove());

    assert.equal((await postJson(origin, '/api/production/activate', { id: 'awakening-minds' })).status, 200);
    await page.waitForSelector('#web-stage[data-page-id="home"]:not([hidden])');
    await page.waitForFunction(() => {
      const img = document.querySelector('#web-stage img.ws-media-img') as HTMLImageElement | null;
      return Boolean(img && img.complete && img.naturalWidth > 0);
    });
    await page.waitForTimeout(350);
    recordRev('initial-awakening-minds');
    await shot('01-before-home-720p.png');

    let grant = issueSessionGrant();

    // STEP 1: Inspect the current presentation
    const s1 = await dispatchTool('1-inspect', grant.id, 'demo-c1', 'read_web_stage', {});
    assert.equal(s1.status, 200);
    assert.equal(s1.body.ok, true);
    assert.equal(s1.body.result.activePageId, 'home');
    assert.equal(s1.body.result.pages.length, 5);

    // STEP 2: Create a new page about curiosity (Preview default -> private pending draft!)
    const s2 = await dispatchTool('2-create-curiosity-draft', grant.id, 'demo-c2', 'web_stage_patch', {
      baseRevision: s1.body.result.approvedRevision,
      requestId: 'demo-req-curiosity-page',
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
                props: {
                  eyebrow: '05 · CONVERSATIONAL AUTHORING · PREVIEW → APPROVE',
                  text: 'The Architecture Of Curiosity',
                  level: 1,
                },
              },
            ],
          },
        },
        { op: 'navigate', pageId: 'curiosity' },
      ],
    });
    assert.equal(s2.status, 200);
    assert.equal(s2.body.approvalRequired, true);
    recordRev('2-curiosity-pending');

    // Verify ZERO draft leakage on the live audience browser DOM!
    await page.waitForTimeout(150);
    const audienceDuringDraft = await page.evaluate(() => ({
      pageId: document.getElementById('web-stage')?.dataset.pageId,
      html: document.body.innerText,
    }));
    assert.equal(audienceDuringDraft.pageId, 'home', 'pending draft must NEVER change live audience page');
    assert.doesNotMatch(audienceDuringDraft.html, /The Architecture Of Curiosity/, 'pending text must NEVER leak to audience');
    safetyChecks.pendingDraftIsolated = true;

    // STEP 3: Add explanatory text, cards and an explicitly illustrative chart (first reject fabricated metric!)
    const s3Fabricated = await dispatchTool('3a-reject-fabricated-chart', grant.id, 'demo-c3bad', 'web_stage_patch', {
      baseRevision: s2.body.pendingRevision,
      requestId: 'demo-req-fabricated',
      ops: [
        {
          op: 'add-block',
          pageId: 'curiosity',
          block: {
            id: 'curiosity-fake',
            kind: 'chart',
            region: 'main',
            props: { chartType: 'bar', title: 'Unverified Claims', illustrative: false, points: [{ label: 'X', value: 99 }] },
          },
        },
      ],
    });
    assert.equal(s3Fabricated.status, 409);
    assert.equal(s3Fabricated.body.code, 'webstage.validation_failed');
    safetyChecks.fabricatedMetricRejected = true;

    const s3 = await dispatchTool('3b-populate-curiosity-draft', grant.id, 'demo-c3', 'web_stage_patch', {
      baseRevision: s2.body.pendingRevision,
      requestId: 'demo-req-curiosity-blocks',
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
              title: 'Curiosity Exploration Arc',
              subtitle: 'Conceptual inquiry depth across a live session',
              illustrative: true,
              source: 'Awakening Minds workshop concept model (illustrative)',
              points: [
                { label: 'Notice', value: 48, tone: 'default' },
                { label: 'Ask', value: 74, tone: 'accent' },
                { label: 'Probe', value: 89, tone: 'accent' },
                { label: 'Connect', value: 96, tone: 'ok' },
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
              heading: 'Curiosity As A Live Instrument',
              emphasis: 'lead',
              body: 'When a presenter follows a live question, the stage should grow with the room — drafting structured pages privately and publishing atomically only on Director approval.',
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
                { id: 'cur-c1', eyebrow: '01 · INQUIRY', tag: 'Live', title: 'Question-Led Flow', body: 'Author new pages mid-talk using typed declarative components.', tone: 'accent' },
                { id: 'cur-c2', eyebrow: '02 · HONESTY', tag: 'Provenance', title: 'Illustrative Labeling', body: 'Conceptual visuals are explicitly marked illustrative — never fabricated measurements.', tone: 'ok' },
                { id: 'cur-c3', eyebrow: '03 · CONTROL', tag: 'Director', title: 'Exact-Rev Governance', body: 'Preview drafts, approve exact revisions, undo cleanly, or STOP instantaneously.' },
              ],
            },
          },
        },
      ],
    });
    assert.equal(s3.status, 200);
    recordRev('3-curiosity-populated-pending');

    // STEP 6 (Review & Approve pending draft): prove stale approval rejected, then approve exact revision!
    const staleApp = await postJson(origin, '/api/web-stage/approve', { revision: s3.body.pendingRevision - 1 });
    assert.equal(staleApp.status, 409);
    safetyChecks.staleApprovalRejected = true;

    const appRes = await postJson(origin, '/api/web-stage/approve', { revision: s3.body.pendingRevision });
    assert.equal(appRes.status, 200);
    recordRev('4-curiosity-approved');

    await page.waitForSelector('#web-stage[data-page-id="curiosity"]:not([hidden])');
    await page.waitForSelector('#web-stage svg.ws-chart-svg');
    await page.waitForTimeout(380);
    await checkLayoutFit('curiosity-approved-720p');
    await shot('02-curiosity-approved-720p.png');

    // STEP 4: Enable Direct mode -> modify ONE component without remounting unchanged siblings!
    assert.equal((await postJson(origin, '/api/web-stage/direct', { enabled: true })).status, 200);
    await page.evaluate(() => {
      const chart = document.querySelector('[data-block-id="curiosity-chart"]') as any;
      const text = document.querySelector('[data-block-id="curiosity-text"]') as any;
      const cards = document.querySelector('[data-block-id="curiosity-cards"]') as any;
      chart.__sentinel = 'chart-alive';
      text.__sentinel = 'text-alive';
      cards.__sentinel = 'cards-alive';
      (window as any).__s3Saved = { chart, text, cards };
    });

    const revBeforePatch = webStage.directorState().approvedRevision;
    const s4 = await dispatchTool('4-direct-patch-one-block', grant.id, 'demo-c4', 'web_stage_patch', {
      baseRevision: revBeforePatch,
      requestId: 'demo-req-patch-head',
      ops: [
        {
          op: 'update-block',
          pageId: 'curiosity',
          blockId: 'curiosity-head',
          props: { text: 'Curiosity In Motion — Updated Without Remounting Siblings' },
        },
      ],
    });
    assert.equal(s4.status, 200);
    assert.equal(s4.body.direct, true);
    recordRev('5-direct-patched-heading');

    await page.waitForFunction(() =>
      document.querySelector('[data-block-id="curiosity-head"] .ws-heading')?.textContent?.includes('Curiosity In Motion'),
    );
    const preservedProof = await page.evaluate(() => {
      const saved = (window as any).__s3Saved;
      const chart = document.querySelector('[data-block-id="curiosity-chart"]') as any;
      const text = document.querySelector('[data-block-id="curiosity-text"]') as any;
      const cards = document.querySelector('[data-block-id="curiosity-cards"]') as any;
      return {
        chartSameNode: chart === saved.chart && chart.__sentinel === 'chart-alive',
        textSameNode: text === saved.text && text.__sentinel === 'text-alive',
        cardsSameNode: cards === saved.cards && cards.__sentinel === 'cards-alive',
        stats: (window as any).__webStage.stats(),
      };
    });
    assert.equal(preservedProof.chartSameNode, true);
    assert.equal(preservedProof.textSameNode, true);
    assert.equal(preservedProof.cardsSameNode, true);
    assert.equal(preservedProof.stats.preserved, 3);
    assert.equal(preservedProof.stats.patched, 1);
    safetyChecks.keyedPreservationDuringAiEdit = preservedProof;
    await page.waitForTimeout(260);
    await shot('03-curiosity-patched-720p.png');

    // STEP 5: Navigate to another page (atlas) and return to curiosity
    const s5a = await dispatchTool('5a-navigate-atlas', grant.id, 'demo-c5a', 'request_show_action', { action: 'web-stage-navigate', pageId: 'atlas' });
    assert.equal(s5a.status, 200);
    await page.waitForSelector('#web-stage[data-page-id="atlas"]:not([hidden])');
    await page.waitForTimeout(250);
    const s5b = await dispatchTool('5b-return-curiosity', grant.id, 'demo-c5b', 'request_show_action', { action: 'web-stage-navigate', pageId: 'curiosity' });
    assert.equal(s5b.status, 200);
    await page.waitForSelector('#web-stage[data-page-id="curiosity"]:not([hidden])');
    await page.waitForTimeout(300);
    recordRev('6-navigated-atlas-and-back');

    // STEP 7: Undo approved change -> heading reverts back to "The Architecture Of Curiosity"
    const s7 = await dispatchTool('7-undo-approved-change', grant.id, 'demo-c7', 'request_show_action', { action: 'web-stage-undo' });
    assert.equal(s7.status, 200);
    await page.waitForFunction(() =>
      document.querySelector('[data-block-id="curiosity-head"] .ws-heading')?.textContent === 'The Architecture Of Curiosity',
    );
    await page.waitForTimeout(300);
    recordRev('7-after-undo');
    await shot('04-curiosity-after-undo-720p.png');

    // STEP 8: Exercise session rollover & continue editing without losing page context!
    await continuity.checkpoint({
      turns: [
        { role: 'user', text: 'Create a curiosity page with a conceptual chart and cards.' },
        { role: 'assistant', text: 'Created, approved and verified the curiosity page.' },
      ],
      summary: 'Active curiosity page authored on Awakening Minds.',
    });
    await continuity.handoff('provider_rollover_demo');
    const resumed = await continuity.resume();
    assert.equal(resumed.ok, true);
    if (!resumed.ok) throw new Error('continuity resume failed');
    assert.match(resumed.briefing, /Approved Web Stage: revision \d+/);
    assert.match(resumed.briefing, /curiosity/);
    assert.match(resumed.briefing, /do not replay historical edits/i);
    safetyChecks.continuityBriefingExcerpt = resumed.briefing.slice(0, 600);

    // Advance generation -> old grant MUST be rejected as generation.stale
    const oldGrantId = grant.id;
    sessionGeneration += 1;
    liveCanvas.setSessionGeneration(sessionGeneration);
    webStage.setSessionGeneration(sessionGeneration);

    const staleGenRes = await dispatchTool('8a-stale-generation-rejected', oldGrantId, 'demo-c8-stale', 'web_stage_patch', {
      baseRevision: webStage.directorState().approvedRevision,
      requestId: 'demo-req-stale-gen',
      ops: [{ op: 'navigate', pageId: 'home' }],
    });
    assert.equal(staleGenRes.status, 409);
    assert.equal(staleGenRes.body.code, 'generation.stale');
    safetyChecks.staleGenerationRejected = true;

    // New session generation grant continues editing seamlessly on curiosity!
    grant = issueSessionGrant();
    const s8Read = await dispatchTool('8b-post-rollover-read', grant.id, 'demo-c8-read', 'read_web_stage', {});
    assert.equal(s8Read.status, 200);
    assert.equal(s8Read.body.result.activePageId, 'curiosity');

    const s8Edit = await dispatchTool('8c-post-rollover-theme-edit', grant.id, 'demo-c8-theme', 'web_stage_patch', {
      baseRevision: s8Read.body.result.approvedRevision,
      requestId: 'demo-req-post-rollover-theme',
      ops: [
        {
          op: 'set-theme',
          pageId: 'curiosity',
          theme: { preset: 'aurora-studio', accent: 'violet', surface: 'elevated', typography: 'editorial', motion: 'smooth', radius: 'soft' },
        },
      ],
    });
    assert.equal(s8Edit.status, 200);
    await page.waitForSelector('#web-stage[data-page-id="curiosity"][data-theme="aurora-studio"]:not([hidden])');
    await page.waitForTimeout(350);
    recordRev('8-post-rollover-theme-updated');
    await checkLayoutFit('curiosity-post-rollover-720p');
    await shot('05-curiosity-post-rollover-720p.png');

    // Also capture 1080p full-HD render of the AI-authored curiosity page
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.waitForTimeout(250);
    await checkLayoutFit('curiosity-post-rollover-1080p');
    await shot('06-curiosity-authored-1080p.png');
    await page.setViewportSize({ width: 1280, height: 720 });

    // STEP 9: Reject stale revision, forbidden HTML/JS, unauthorized AI control OFF, and STOP!
    const s9Stale = await dispatchTool('9a-stale-revision', grant.id, 'demo-c9-stale', 'web_stage_patch', {
      baseRevision: 1,
      requestId: 'demo-req-stale-rev',
      ops: [{ op: 'navigate', pageId: 'home' }],
    });
    assert.equal(s9Stale.status, 409);
    assert.equal(s9Stale.body.code, 'webstage.stale_revision');

    const s9Evil = await dispatchTool('9b-forbidden-script-block', grant.id, 'demo-c9-evil', 'web_stage_patch', {
      baseRevision: webStage.directorState().approvedRevision,
      requestId: 'demo-req-evil-script',
      ops: [{ op: 'add-block', pageId: 'curiosity', block: { id: 'evil-js', kind: 'script', props: { code: 'alert(1)' } } }],
    });
    assert.equal(s9Evil.status, 409);
    assert.equal(s9Evil.body.code, 'webstage.validation_failed');

    await postJson(origin, '/api/show/ai', { enabled: false });
    const s9Unauth = await dispatchTool('9c-unauthorized-ai-off', grant.id, 'demo-c9-unauth', 'web_stage_patch', {
      baseRevision: webStage.directorState().approvedRevision,
      requestId: 'demo-req-unauth',
      ops: [{ op: 'navigate', pageId: 'home' }],
    });
    assert.equal(s9Unauth.status, 409);
    assert.equal(s9Unauth.body.code, 'control.disabled');
    await postJson(origin, '/api/show/ai', { enabled: true });

    await postJson(origin, '/api/stage/command', { type: 'emergency-stop' });
    await page.waitForFunction(() => document.body.dataset.stopped === 'true' && document.getElementById('web-stage')?.hidden === true);
    const s9Stop = await dispatchTool('9d-stop-blocks-mutation', grant.id, 'demo-c9-stop', 'web_stage_patch', {
      baseRevision: webStage.directorState().approvedRevision,
      requestId: 'demo-req-stop-blocked',
      ops: [{ op: 'navigate', pageId: 'home' }],
    });
    assert.equal(s9Stop.status, 409);
    assert.equal(s9Stop.body.code, 'safety.stop');
    await page.waitForTimeout(150);
    await shot('07-stop-safety-720p.png');
    safetyChecks.stopBlockedMutationAndHidStage = true;

    assert.deepEqual(consoleErrors, [], `console errors: ${consoleErrors.join('; ')}`);
    assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(externalRequests, [], `external requests: ${externalRequests.join('; ')}`);

    await writeFile(
      join(EVIDENCE_DIR, 'report.json'),
      `${JSON.stringify({ ok: true, timestamp: new Date().toISOString(), screenshots, revisionHistory, toolTrace, safetyChecks }, null, 2)}\n`,
      'utf8',
    );
    console.log('Web Stage Slice 3 conversational authoring Chromium proof PASSED.');
    console.log(`Tool calls recorded: ${toolTrace.length} · Screenshots (${screenshots.length}): ${SHOT_DIR}`);
  } finally {
    await browser.close();
    bus.closeAll();
    server.closeIdleConnections();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    await rm(tempDir, { recursive: true, force: true });
  }
}

await main();
