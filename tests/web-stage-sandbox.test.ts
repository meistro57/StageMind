import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { mkdtemp, cp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { settingsFromEnv } from '../server/config.ts';
import { createBus } from '../server/events.ts';
import { createStage, loadDeck } from '../server/stage-http.ts';
import { createProductionRuntime } from '../server/production-runtime.ts';
import { createPairing } from '../server/pairing.ts';
import { createShowControl, createShowToolRegistry } from '../server/show-tools.ts';
import { handleWebStageRoute } from '../server/web-stage-http.ts';
import {
  WEB_STAGE_SCHEMA_VERSION,
  computeCustomCodeDigest,
  createWebStageController,
  validateWebStageDocument,
  type CustomCodeBlockProps,
  type WebStageDocument,
} from '../server/web-stage.ts';
import {
  SANDBOX_PROTOCOL,
  buildSandboxCsp,
  buildSandboxSrcdoc,
  mountCustomCodeBlock,
  resetSandboxProbeForTests,
  validateSandboxMessage,
} from '../client/web-stage-sandbox.js';

const BASE_SCOPE = {
  productionId: 'awakening-minds',
  productionRevision: 1,
  activationEpoch: 1,
  sessionGeneration: 1,
};

const SAFE = { stopped: false, muted: false, mode: 'slides' };

function baseDoc(): WebStageDocument {
  return {
    version: WEB_STAGE_SCHEMA_VERSION,
    theme: { preset: 'awakening-dusk', accent: 'gold', density: 'comfortable' },
    initialPageId: 'home',
    pages: [
      {
        id: 'home',
        title: 'Home',
        layout: 'stack',
        blocks: [
          { id: 'home-h1', kind: 'heading', props: { text: 'Awakening Minds', level: 1 } },
        ],
      },
    ],
  };
}

function sampleCustomProps(overrides: Partial<CustomCodeBlockProps> = {}): CustomCodeBlockProps {
  return {
    title: 'Interactive Wave Field',
    description: 'Bounded SVG oscillation visualizer using vetted local math library.',
    html: '<div id="wave-box" class="wave-box"></div>',
    css: '.wave-box { width: 100%; height: 100%; display: grid; place-items: center; }',
    js: 'const m = libs["stage-math"]; const svgLib = libs["stage-svg"]; const svg = svgLib.el("svg", { viewBox: "0 0 200 80", width: "200", height: "80" }); svg.appendChild(svgLib.el("circle", { cx: String(m.clamp(100, 10, 190)), cy: "40", r: "22", fill: "#38bdf8" })); root.querySelector("#wave-box").appendChild(svg); StageMindSandbox.status("Wave ready");',
    libraries: ['stage-math', 'stage-svg'],
    height: 320,
    data: { amplitude: 24, frequency: 2 },
    illustrative: true,
    caption: 'Illustrative sandbox demo',
    ...overrides,
  };
}

test('WEB_STAGE_CUSTOM_CODE_ENABLED is disabled by default and requires WEB_STAGE_ENABLED=1', () => {
  assert.equal(settingsFromEnv({}).webStageEnabled, false);
  assert.equal(settingsFromEnv({}).webStageCustomCodeEnabled, false);
  assert.equal(settingsFromEnv({ WEB_STAGE_CUSTOM_CODE_ENABLED: '1' }).webStageCustomCodeEnabled, false);
  assert.equal(settingsFromEnv({ WEB_STAGE_ENABLED: '1' }).webStageCustomCodeEnabled, false);
  assert.equal(
    settingsFromEnv({ WEB_STAGE_ENABLED: '1', WEB_STAGE_CUSTOM_CODE_ENABLED: '1' }).webStageCustomCodeEnabled,
    true,
  );
});

test('custom-code is rejected by default at schema validation and permanently forbidden kinds stay rejected even when opted in', () => {
  const docWithCustom = {
    ...baseDoc(),
    pages: [
      {
        ...baseDoc().pages[0]!,
        blocks: [
          ...baseDoc().pages[0]!.blocks,
          { id: 'cc-1', kind: 'custom-code', props: sampleCustomProps() },
        ],
      },
    ],
  };

  // Default (allowCustomCode omitted / false): fail closed
  const defaultRes = validateWebStageDocument(docWithCustom);
  assert.equal(defaultRes.ok, false);
  if (!defaultRes.ok) {
    assert.ok(defaultRes.findings.some((f) => f.code === 'webstage.block_kind_forbidden'));
  }

  // Explicit opt-in: valid custom-code passes
  const optInRes = validateWebStageDocument(docWithCustom, { allowCustomCode: true });
  assert.equal(optInRes.ok, true);

  // Permanently forbidden kinds remain rejected even with allowCustomCode: true
  for (const kind of ['html', 'raw-html', 'raw', 'script', 'iframe', 'custom', 'embed', 'svg-raw']) {
    const hostile = {
      ...baseDoc(),
      pages: [
        {
          ...baseDoc().pages[0]!,
          blocks: [{ id: 'bad-1', kind, props: { title: 'x', html: '<p>x</p>' } }],
        },
      ],
    };
    const res = validateWebStageDocument(hostile, { allowCustomCode: true });
    assert.equal(res.ok, false, `kind "${kind}" must remain permanently forbidden`);
    if (!res.ok) assert.ok(res.findings.some((f) => f.code === 'webstage.block_kind_forbidden'));
  }
});

test('custom-code validation enforces byte budgets, library allowlist, </script breakout guard, data depth and block count cap', () => {
  const wrap = (blocks: unknown[]) =>
    validateWebStageDocument(
      {
        ...baseDoc(),
        pages: [{ ...baseDoc().pages[0]!, blocks }],
      },
      { allowCustomCode: true },
    );

  // Unvetted library rejected
  assert.equal(
    wrap([{ id: 'cc-lib', kind: 'custom-code', props: sampleCustomProps({ libraries: ['https://cdn.evil/x.js' as never] }) }]).ok,
    false,
  );

  // Oversized JS rejected (> 24 KiB)
  assert.equal(
    wrap([{ id: 'cc-big', kind: 'custom-code', props: sampleCustomProps({ js: 'a'.repeat(25 * 1024) }) }]).ok,
    false,
  );

  // Combined HTML + CSS + JS > 40 KiB rejected
  assert.equal(
    wrap([
      {
        id: 'cc-combo',
        kind: 'custom-code',
        props: sampleCustomProps({
          html: 'x'.repeat(15 * 1024),
          css: 'y'.repeat(15 * 1024),
          js: 'z'.repeat(15 * 1024),
        }),
      },
    ]).ok,
    false,
  );

  // </script breakout in JS rejected; </style breakout in CSS rejected
  assert.equal(
    wrap([{ id: 'cc-break1', kind: 'custom-code', props: sampleCustomProps({ js: 'const s = "</script><script>alert(1)</script>";' }) }]).ok,
    false,
  );
  assert.equal(
    wrap([{ id: 'cc-break2', kind: 'custom-code', props: sampleCustomProps({ css: 'body {} </style><script>alert(1)</script>' }) }]).ok,
    false,
  );

  // Forbidden director fields and inline handlers in custom-code props/data rejected
  assert.equal(
    wrap([{ id: 'cc-notes', kind: 'custom-code', props: { ...sampleCustomProps(), notes: 'secret' } }]).ok,
    false,
  );
  assert.equal(
    wrap([{ id: 'cc-data-notes', kind: 'custom-code', props: sampleCustomProps({ data: { nested: { directorNotes: 'secret' } } }) }]).ok,
    false,
  );
  assert.equal(
    wrap([{ id: 'cc-depth', kind: 'custom-code', props: sampleCustomProps({ data: { a: { b: { c: { d: { e: 1 } } } } } }) }]).ok,
    false,
  );

  // Height bounds enforced
  assert.equal(wrap([{ id: 'cc-h1', kind: 'custom-code', props: sampleCustomProps({ height: 50 }) }]).ok, false);
  assert.equal(wrap([{ id: 'cc-h2', kind: 'custom-code', props: sampleCustomProps({ height: 1400 }) }]).ok, false);

  // Max 4 custom-code blocks per page enforced
  const fiveBlocks = Array.from({ length: 5 }, (_, i) => ({
    id: `cc-${i + 1}`,
    kind: 'custom-code',
    props: sampleCustomProps({ title: `Block ${i + 1}` }),
  }));
  const capped = wrap(fiveBlocks);
  assert.equal(capped.ok, false);
  if (!capped.ok) assert.ok(capped.findings.some((f) => f.code === 'webstage.too_large'));

  // Digest changes on 1-byte code mutation
  const d1 = computeCustomCodeDigest(sampleCustomProps());
  const d2 = computeCustomCodeDigest(sampleCustomProps({ js: sampleCustomProps().js + ' ' }));
  assert.notEqual(d1, d2);
});

test('Direct mode cannot publish custom-code blocks; Preview requires Director code review + exact SHA-256 digest approval', () => {
  const ctrl = createWebStageController({
    enabled: true,
    customCodeEnabled: true,
    initialScope: BASE_SCOPE,
  });
  ctrl.loadProduction({ scope: BASE_SCOPE, document: baseDoc() });
  assert.equal(ctrl.publicState().customCodeEnabled, true);

  // 1. Even with Direct mode enabled, AI authoring patch adding custom-code is REFUSED!
  ctrl.setDirectMode(true);
  const directAttempt = ctrl.applyAuthoringPatch(
    {
      transactionId: 'tx-direct-cc',
      baseRevision: ctrl.publicState().webRevision,
      scope: BASE_SCOPE,
      ops: [{ op: 'add-block', pageId: 'home', block: { id: 'cc-wave', kind: 'custom-code', props: sampleCustomProps() } }],
    },
    SAFE,
  );
  assert.equal(directAttempt.ok, false);
  if (!directAttempt.ok) assert.equal(directAttempt.code, 'custom_code_direct_forbidden');
  assert.equal(ctrl.publicState().activePage?.blocks.length, 1, 'audience stage untouched after Direct refusal');

  // 2. Switch back to Preview mode -> custom-code drafts privately and surfaces review metadata
  ctrl.setDirectMode(false);
  const staged = ctrl.applyAuthoringPatch(
    {
      transactionId: 'tx-preview-cc',
      baseRevision: ctrl.publicState().webRevision,
      scope: BASE_SCOPE,
      ops: [{ op: 'add-block', pageId: 'home', block: { id: 'cc-wave', kind: 'custom-code', props: sampleCustomProps() } }],
    },
    SAFE,
  );
  assert.equal(staged.ok, true);
  if (!staged.ok) return;
  assert.equal(staged.approvalRequired, true);
  assert.equal(staged.customCodeReviewRequired, true);
  assert.equal(staged.customCodeReview?.length, 1);
  const digest = staged.customCodeReview![0]!.digest;
  assert.equal(digest, computeCustomCodeDigest(sampleCustomProps()));

  // Audience public snapshot never leaks pending custom code
  assert.equal(ctrl.publicState().activePage?.blocks.length, 1);
  assert.equal(ctrl.directorState().customCodeReview.length, 1);

  // 3. Approve WITHOUT approveCustomCode -> REFUSED
  const noReview = ctrl.approve(staged.pendingRevision!, SAFE);
  assert.equal(noReview.ok, false);
  if (!noReview.ok) assert.equal(noReview.code, 'custom_code_review_required');

  // 4. Approve with WRONG digest -> REFUSED
  const badDigest = ctrl.approve(staged.pendingRevision!, SAFE, {
    approveCustomCode: true,
    customCodeDigests: { 'cc-wave': '0'.repeat(64) },
  });
  assert.equal(badDigest.ok, false);
  if (!badDigest.ok) assert.equal(badDigest.code, 'custom_code_review_required');

  // 5. Approve under STOP -> REFUSED
  const underStop = ctrl.approve(
    staged.pendingRevision!,
    { stopped: true, muted: true, mode: 'blackout' },
    { approveCustomCode: true, customCodeDigests: { 'cc-wave': digest } },
  );
  assert.equal(underStop.ok, false);
  if (!underStop.ok) assert.equal(underStop.code, 'stopped');

  // 6. Approve with EXACT revision + approveCustomCode + exact SHA-256 digest -> PUBLISHED
  const approved = ctrl.approve(staged.pendingRevision!, SAFE, {
    approveCustomCode: true,
    customCodeDigests: { 'cc-wave': digest },
  });
  assert.equal(approved.ok, true);
  assert.equal(ctrl.publicState().activePage?.blocks.length, 2);
  assert.equal(ctrl.directorState().customCodeReview.length, 0);

  // 7. In Direct mode, editing an UNRELATED declarative sibling block still succeeds,
  //    while modifying the approved custom-code block is still REFUSED in Direct mode!
  ctrl.setDirectMode(true);
  const siblingEdit = ctrl.applyAuthoringPatch(
    {
      transactionId: 'tx-sibling-heading',
      baseRevision: ctrl.publicState().webRevision,
      scope: BASE_SCOPE,
      ops: [{ op: 'update-block', pageId: 'home', blockId: 'home-h1', props: { text: 'Updated Sibling' } }],
    },
    SAFE,
  );
  assert.equal(siblingEdit.ok, true);

  const directModifyCc = ctrl.applyAuthoringPatch(
    {
      transactionId: 'tx-direct-modify-cc',
      baseRevision: ctrl.publicState().webRevision,
      scope: BASE_SCOPE,
      ops: [{ op: 'update-block', pageId: 'home', blockId: 'cc-wave', props: { js: 'StageMindSandbox.status("mutated");' } }],
    },
    SAFE,
  );
  assert.equal(directModifyCc.ok, false);
  if (!directModifyCc.ok) assert.equal(directModifyCc.code, 'custom_code_direct_forbidden');
});

test('Director HTTP approve/transaction routes enforce SHA-256 code review and reject paired Pocket Remote', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stagemind-slice4-http-'));
  try {
    await cp(resolve('examples/web-stage/awakening-minds'), join(dir, 'awakening-minds'), { recursive: true });
    const settings = settingsFromEnv({
      HOST: '127.0.0.1',
      PORT: '3000',
      DIRECTOR_TOKEN: 'slice4-secret-token-1234',
      WEB_STAGE_ENABLED: '1',
      WEB_STAGE_CUSTOM_CODE_ENABLED: '1',
    });
    const bus = createBus();
    const deck = await loadDeck(resolve('client/deck.json'));
    const stage = createStage({ settings, bus, deck });
    const runtime = createProductionRuntime({ directory: dir, stage, bus, defaultDeck: deck, allowCustomCode: true });
    const webStage = createWebStageController({
      enabled: true,
      customCodeEnabled: true,
      initialScope: BASE_SCOPE,
      onPublish: (payload) => bus.publish({ type: 'web-stage', payload }),
    });
    const pairing = createPairing();
    const safety = () => ({ stopped: stage.state().stopped, muted: stage.state().muted, mode: stage.state().mode });

    const activated = await runtime.activate('awakening-minds');
    assert.equal(activated.ok, true);
    const activeProd = runtime.active()!;
    webStage.loadProduction({
      scope: BASE_SCOPE,
      document: activeProd.webStage!,
      declaredMedia: activeProd.media,
      activeSceneId: stage.state().sceneId,
    });

    const server = http.createServer(async (req, res) => {
      const handled = await handleWebStageRoute(req, res, { webStage, runtime, stage, settings, safety });
      if (!handled.handled) {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    const origin = `http://127.0.0.1:${port}`;
    const post = (p: string, body: unknown) =>
      fetch(`${origin}${p}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify(body),
      });

    try {
      // Stage custom-code via show-tool registry
      const control = createShowControl(true);
      const registry = createShowToolRegistry();
      const grant = registry.issueGrant({
        sessionGeneration: BASE_SCOPE.sessionGeneration,
        productionId: BASE_SCOPE.productionId,
        productionRevision: BASE_SCOPE.productionRevision,
        activationEpoch: BASE_SCOPE.activationEpoch,
      });
      const resTool = registry.dispatch({
        grantId: grant.id,
        callId: 'call-cc-1',
        tool: 'web_stage_patch',
        arguments: JSON.stringify({
          requestId: 'req-cc-1',
          baseRevision: webStage.publicState().webRevision,
          ops: [{ op: 'add-block', pageId: 'home', block: { id: 'cc-http-1', kind: 'custom-code', props: sampleCustomProps() } }],
        }),
        deps: {
          enabled: control.enabled(),
          state: stage.state(),
          deck: stage.deck(),
          visuals: [],
          apply: (cmd) => stage.apply(cmd, { privileged: true }),
          webStage,
          liveSafety: safety(),
        },
      });
      assert.equal(resTool.ok, true, JSON.stringify(resTool));

      // Director state surfaces review metadata with SHA-256 digest
      const dirState = (await (await fetch(`${origin}/api/web-stage/state`)).json()) as {
        pendingRevision: number;
        customCodeReview: Array<{ blockId: string; digest: string }>;
      };
      assert.equal(dirState.customCodeReview.length, 1);
      const rev = dirState.pendingRevision;
      const digest = dirState.customCodeReview[0]!.digest;

      // Approve without digest -> 409 custom_code_review_required
      const noReview = await post('/api/web-stage/approve', { revision: rev });
      assert.equal(noReview.status, 409);

      // Approve with exact revision + approveCustomCode + exact digest -> 200
      const okApprove = await post('/api/web-stage/approve', {
        revision: rev,
        approveCustomCode: true,
        customCodeDigests: { 'cc-http-1': digest },
      });
      assert.equal(okApprove.status, 200);

      // Non-loopback paired Pocket Remote cookie MUST receive 401 on /api/web-stage/approve
      const issued = pairing.issueCode();
      const paired = pairing.redeem(issued.code, 'Phone');
      assert.equal(paired.ok, true);
      if (paired.ok) {
        let statusCode = 0;
        const fakeReq = {
          method: 'POST',
          url: '/api/web-stage/approve',
          headers: {
            host: '10.0.0.10:3000',
            origin: 'http://10.0.0.10:3000',
            cookie: `sm_remote=${paired.token}`,
          },
          socket: { remoteAddress: '10.0.0.99' },
          [Symbol.asyncIterator]: async function* () {
            yield Buffer.from(JSON.stringify({ revision: rev, approveCustomCode: true }));
          },
        } as unknown as http.IncomingMessage;
        const fakeRes = { writeHead(code: number) { statusCode = code; }, end() {} } as unknown as http.ServerResponse;
        await handleWebStageRoute(fakeReq, fakeRes, { webStage, runtime, stage, settings, safety });
        assert.equal(statusCode, 401);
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

test('sandbox CSP, srcdoc envelope, message bridge validation and fail-closed non-browser isolation', async () => {
  const csp = buildSandboxCsp('abc123nonce');
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'nonce-abc123nonce'/);
  assert.doesNotMatch(csp, /script-src[^;]*'unsafe-inline'/);
  assert.doesNotMatch(csp, /'unsafe-eval'/);
  assert.match(csp, /connect-src 'none'/);
  assert.match(csp, /img-src 'none'/);
  assert.match(csp, /font-src 'none'/);
  assert.match(csp, /media-src 'none'/);
  assert.match(csp, /frame-src 'none'/);
  assert.match(csp, /worker-src 'none'/);
  assert.match(csp, /form-action 'none'/);
  assert.match(csp, /base-uri 'none'/);

  const srcdoc = buildSandboxSrcdoc({
    block: { id: 'cc-1', props: sampleCustomProps() as unknown as Record<string, unknown> },
    mountToken: 'tok-1',
    webRevision: 3,
    activationEpoch: 1,
    nonce: 'nonce-xyz',
  });
  assert.ok(srcdoc.indexOf('Content-Security-Policy') < srcdoc.indexOf('<script'), 'CSP meta must appear before any script');
  assert.doesNotMatch(srcdoc, /DIRECTOR_TOKEN|127\.0\.0\.1/);

  // Inbound message bridge checks
  const baseCheck = {
    expectedMountToken: 'tok-1',
    expectedBlockId: 'cc-1',
    expectedRevision: 3,
    expectedEpoch: 1,
  };
  assert.deepEqual(
    validateSandboxMessage({
      ...baseCheck,
      origin: 'null',
      data: { protocol: SANDBOX_PROTOCOL, mountToken: 'tok-1', blockId: 'cc-1', webRevision: 3, activationEpoch: 1, type: 'ready' },
    }),
    { ok: true, type: 'ready' },
  );
  // Non-opaque origin -> fatal violation
  const nonOpaque = validateSandboxMessage({
    ...baseCheck,
    origin: 'http://127.0.0.1:3000',
    data: { protocol: SANDBOX_PROTOCOL, mountToken: 'tok-1', blockId: 'cc-1', webRevision: 3, activationEpoch: 1, type: 'ready' },
  });
  assert.equal(nonOpaque.ok, false);
  if (!nonOpaque.ok) {
    assert.equal(nonOpaque.reason, 'non_opaque_origin');
    assert.equal(nonOpaque.fatal, true);
  }
  // Stale revision / epoch / wrong token rejected
  for (const stale of [
    { webRevision: 2 },
    { activationEpoch: 0 },
    { mountToken: 'old-tok' },
    { blockId: 'other-block' },
  ]) {
    const res = validateSandboxMessage({
      ...baseCheck,
      origin: 'null',
      data: { protocol: SANDBOX_PROTOCOL, mountToken: 'tok-1', blockId: 'cc-1', webRevision: 3, activationEpoch: 1, type: 'heartbeat', ...stale },
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.reason, 'stale_or_mismatched');
  }
  // Privileged commands rejected
  for (const cmd of ['navigate', 'stop', 'clear-emergency', 'approve', 'command', 'tool', 'fetch', 'eval', 'set-mode']) {
    const res = validateSandboxMessage({
      ...baseCheck,
      origin: 'null',
      data: { protocol: SANDBOX_PROTOCOL, mountToken: 'tok-1', blockId: 'cc-1', webRevision: 3, activationEpoch: 1, type: cmd },
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.reason, 'disallowed_command');
  }
  // Oversized message rejected
  const oversized = validateSandboxMessage({
    ...baseCheck,
    origin: 'null',
    data: { protocol: SANDBOX_PROTOCOL, mountToken: 'tok-1', blockId: 'cc-1', webRevision: 3, activationEpoch: 1, type: 'status', label: 'x'.repeat(2500) },
  });
  assert.equal(oversized.ok, false);
  if (!oversized.ok) assert.equal(oversized.reason, 'oversized');

  // Fail closed when mounting in a non-browser DOM stub (never creates an iframe!)
  resetSandboxProbeForTests();
  const createdTags: string[] = [];
  const fakeDoc = {
    createElement(tag: string) {
      createdTags.push(tag);
      const children: unknown[] = [];
      return {
        tagName: tag.toUpperCase(),
        className: '',
        textContent: '',
        dataset: {} as Record<string, string>,
        style: {} as Record<string, string>,
        children,
        appendChild(c: unknown) { children.push(c); return c; },
        setAttribute() {},
        remove() {},
      };
    },
  } as unknown as Document;

  const disabledInst = mountCustomCodeBlock(
    fakeDoc,
    { id: 'cc-disabled', kind: 'custom-code', props: sampleCustomProps() as unknown as Record<string, unknown> },
    { customCodeEnabled: false },
  );
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(disabledInst.element.dataset.sandboxState, 'disabled');
  assert.ok(!createdTags.includes('iframe'), 'must never create iframe when customCodeEnabled is false');

  const noBrowserInst = mountCustomCodeBlock(
    fakeDoc,
    { id: 'cc-nobrowser', kind: 'custom-code', props: sampleCustomProps() as unknown as Record<string, unknown> },
    { customCodeEnabled: true },
  );
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(noBrowserInst.element.dataset.sandboxState, 'isolation-blocked');
  assert.ok(!createdTags.includes('iframe'), 'must never create iframe when process isolation cannot be proven');
});

test('server Web Stage modules contain no eval, Function constructor, child_process or vm execution', () => {
  for (const file of ['server/web-stage.ts', 'server/web-stage-registry.ts', 'server/web-stage-http.ts']) {
    const src = readFileSync(resolve(file), 'utf8');
    assert.doesNotMatch(src, /\beval\s*\(/, `${file} must not call eval`);
    assert.doesNotMatch(src, /\bnew\s+Function\b/, `${file} must not construct Function`);
    assert.doesNotMatch(src, /node:child_process|node:vm/, `${file} must not import child_process or vm`);
  }
});
