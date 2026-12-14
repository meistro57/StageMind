import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  CanvasStudioController,
  handleStudioRequest,
  startCanvasStudio,
} from '../scripts/canvas-studio.ts';
import type { PlaygroundScenario } from '../scripts/canvas-playground.ts';

const execFileAsync = promisify(execFile);

async function post(base: string, path: string, body: unknown, origin = base) {
  return fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify(body ?? {}),
  });
}

async function getState(base: string) {
  const response = await fetch(base + '/api/studio/state');
  assert.equal(response.status, 200);
  return response.json();
}

function mockRequest(url: string, options: { method?: string; host?: string; origin?: string; remoteAddress?: string } = {}): IncomingMessage {
  return {
    method: options.method ?? 'GET',
    url,
    headers: {
      host: options.host ?? '127.0.0.1:3010',
      ...(options.origin ? { origin: options.origin } : {}),
    },
    socket: { remoteAddress: options.remoteAddress ?? '127.0.0.1' },
  } as unknown as IncomingMessage;
}

function mockResponse(): { res: ServerResponse; result: { status: number; body: string } } {
  const result = { status: 0, body: '' };
  const res = {
    writeHead(status: number) {
      result.status = status;
      return this;
    },
    end(chunk?: unknown) {
      if (chunk !== undefined) result.body += String(chunk);
      return this;
    },
  } as unknown as ServerResponse;
  return { res, result };
}

function customStudioScenario(): PlaygroundScenario {
  return {
    schemaVersion: 1,
    id: 'studio-custom',
    title: 'Studio custom scenario',
    description: 'A tiny custom scenario loaded through the studio.',
    illustrative: true,
    initial: { mode: 'explore', authoring: true, aiEnabled: true },
    steps: [
      {
        kind: 'tool',
        tool: 'canvas-patch',
        arguments: {
          baseRevision: 0,
          requestId: 'studio-custom-1',
          ops: [{ op: 'add', element: { id: 'custom-box', kind: 'rect', x: 20, y: 20, w: 120, h: 80, fill: 'accent' } }],
        },
        expect: { ok: true, pendingRevision: 1 },
      },
      { kind: 'director', action: 'approve', revision: 1, expect: { ok: true, approvedRevision: 1 } },
    ],
  };
}


function approvedDrawingScenario(id = 'studio-approved'): PlaygroundScenario {
  return {
    schemaVersion: 1,
    id,
    title: 'Studio approved drawing',
    description: 'A custom scenario producing one approved drawing for correction acceptance tests.',
    illustrative: true,
    initial: { mode: 'explore', authoring: true, aiEnabled: true },
    steps: [
      {
        kind: 'tool',
        tool: 'canvas-patch',
        arguments: {
          baseRevision: 0,
          requestId: `${id}-base`,
          ops: [
            { op: 'add', element: { id: 'box', kind: 'rect', x: 40, y: 40, w: 120, h: 80, fill: 'accent' } },
            { op: 'add', element: { id: 'label', kind: 'text', x: 60, y: 160, text: 'Label', size: 20 } },
          ],
        },
        expect: { ok: true, pendingRevision: 1 },
      },
      { kind: 'director', action: 'approve', revision: 1, expect: { ok: true, approvedRevision: 1, pendingRevision: null } },
    ],
  };
}

async function loadApprovedDrawing(base: string, id: string) {
  const loaded = await post(base, '/api/studio/load', { scenario: approvedDrawingScenario(id) });
  assert.equal(loaded.status, 200);
  const run = await post(base, '/api/studio/run', {});
  assert.equal(run.status, 200);
  const body = await run.json();
  assert.equal(body.state.snapshot.approvedRevision, 1);
  return body.state;
}

function correctionAcceptanceBody(state: any, requestId: string) {
  return {
    patch: {
      baseRevision: state.snapshot.approvedRevision,
      requestId,
      ops: [{ op: 'update', id: 'label', patch: { x: 80, y: 180 } }],
    },
    baseline: {
      baseRevision: state.snapshot.approvedRevision,
      scope: state.snapshot.scope,
      stageRevision: state.snapshot.stageRevision,
    },
  };
}

test('studio binds loopback only, serves assets and rejects foreign hosts, origins and remote clients', async () => {
  const studio = await startCanvasStudio({ port: 0 });
  const base = `http://127.0.0.1:${studio.port}`;
  try {
    const address = studio.server.address();
    assert.equal(typeof address === 'object' && address ? address.address : null, '127.0.0.1');
    assert.equal(studio.url, `${base}/studio`);

    const page = await fetch(`${base}/studio`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type') ?? '', /text\/html/);
    const html = await page.text();
    for (const id of ['scenario-list', 'canvas-viewport', 'canvas-mount', 'source-pending', 'element-tree', 'event-history', 'patch-json', 'validate-patch', 'apply-patch', 'approve-pending', 'simulate-rollover', 'stop-show', 'recover-show', 'spatial-overlay', 'overlay-bboxes', 'overlay-centers', 'overlay-ids', 'overlay-rulers', 'overlay-collisions', 'overlay-overflow', 'overlay-dimensions', 'spatial-inspector', 'spatial-diagnostics', 'export-spatial-report', 'toggle-pause-animation', 'sample-animation', 'animation-time', 'timeline-interval', 'run-timeline', 'timeline-status', 'timeline-summary', 'clearance-input', 'apply-clearance', 'free-space-summary', 'hit-test-result', 'quality-summary', 'export-quality-report', 'inspect-drawing', 'generate-proposals', 'correction-status', 'correction-before-preview', 'correction-after-preview', 'correction-proposals', 'correction-summary', 'correction-explanation', 'accept-proposal', 'reject-proposal', 'undo-correction', 'export-correction-report', 'correction-message', 'draft-inspection-toggle', 'undo-pending', 'live-panel', 'live-connect', 'live-disconnect', 'live-terminate', 'live-speak-toggle', 'live-transcript', 'live-tool-activity', 'live-usage', 'live-metrics']) {
      assert.match(html, new RegExp(`id="${id}"`), `studio HTML must include #${id}`);
    }
    assert.doesNotMatch(html, /https?:\/\//, 'studio page must not load external resources');

    const jsResponse = await fetch(`${base}/studio.js`);
    assert.equal(jsResponse.status, 200);
    const studioJs = await jsResponse.text();
    assert.match(studioJs, /mountVisual/);
    assert.doesNotMatch(studioJs, /\beval\s*\(/);
    assert.doesNotMatch(studioJs, /new Function/);
    assert.doesNotMatch(studioJs, /innerHTML\s*=/);
    assert.doesNotMatch(studioJs, /getUserMedia/);
    assert.doesNotMatch(studioJs.replaceAll('http://www.w3.org/2000/svg', ''), /https?:\/\//);

    const cssResponse = await fetch(`${base}/studio.css`);
    assert.equal(cssResponse.status, 200);
    assert.match(cssResponse.headers.get('content-type') ?? '', /text\/css/);

    const visualResponse = await fetch(`${base}/studio/visual.js`);
    assert.equal(visualResponse.status, 200);
    assert.match(await visualResponse.text(), /renderVisual/);

    const spatialResponse = await fetch(`${base}/studio/spatial.js`);
    assert.equal(spatialResponse.status, 200);
    assert.match(spatialResponse.headers.get('content-type') ?? '', /text\/javascript/);
    const spatialJs = await spatialResponse.text();
    for (const api of ['getBBox', 'getCTM', 'getScreenCTM', 'getComputedTextLength', 'DOMPoint', 'DOMMatrix', 'measureSpatialTimeline', 'hitTestSpatialPoint', 'buildVisualQualityReport']) {
      assert.match(spatialJs, new RegExp(api), `spatial.js must use ${api}`);
    }
    assert.doesNotMatch(spatialJs, /\beval\s*\(/);
    assert.doesNotMatch(spatialJs, /innerHTML\s*=/);
    assert.doesNotMatch(spatialJs, /getUserMedia/);
    assert.doesNotMatch(spatialJs, /https?:\/\//);

    const correctionsResponse = await fetch(`${base}/studio/corrections.js`);
    assert.equal(correctionsResponse.status, 200);
    assert.match(correctionsResponse.headers.get('content-type') ?? '', /text\/javascript/);
    const correctionsJs = await correctionsResponse.text();
    for (const api of ['generateCorrectionCandidates', 'evaluateCorrectionCandidate', 'rankCorrectionCandidates', 'runCorrectionProposalEngine', 'operatorAcceptanceRequired']) {
      assert.match(correctionsJs, new RegExp(api), `corrections.js must expose ${api}`);
    }
    assert.doesNotMatch(correctionsJs, /\beval\s*\(/);
    assert.doesNotMatch(correctionsJs, /innerHTML\s*=/);
    assert.doesNotMatch(correctionsJs, /getUserMedia/);
    assert.doesNotMatch(correctionsJs, /https?:\/\//);

    const intentResponse = await fetch(`${base}/studio/intent.js`);
    assert.equal(intentResponse.status, 200);
    assert.match(intentResponse.headers.get('content-type') ?? '', /text\/javascript/);
    const intentJs = await intentResponse.text();
    for (const api of ['validateVisualIntent', 'freezeVisualIntent', 'evaluateVisualIntent', 'evaluateIntentModifications']) {
      assert.match(intentJs, new RegExp(api), `intent.js must expose ${api}`);
    }
    assert.doesNotMatch(intentJs, /\beval\s*\(/);
    assert.doesNotMatch(intentJs, /innerHTML\s*=/);
    assert.doesNotMatch(intentJs, /getUserMedia/);
    assert.doesNotMatch(intentJs, /https?:\/\//);

    const foreignOrigin = await post(base, '/api/studio/run', {}, 'https://evil.example');
    assert.equal(foreignOrigin.status, 403);
    const missingOrigin = await fetch(`${base}/api/studio/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(missingOrigin.status, 403);
    const sameOrigin = await post(base, '/api/studio/run', {});
    assert.equal(sameOrigin.status, 200);

    const remote = mockResponse();
    await handleStudioRequest(mockRequest('/api/studio/state', { remoteAddress: '10.0.0.9' }), remote.res, new CanvasStudioController());
    assert.equal(remote.result.status, 403);
    assert.match(remote.result.body, /loopback/i);

    const badHost = mockResponse();
    await handleStudioRequest(mockRequest('/api/studio/state', { host: 'evil.example:3010' }), badHost.res, new CanvasStudioController());
    assert.equal(badHost.result.status, 403);
    assert.match(badHost.result.body, /host/i);

    await assert.rejects(
      execFileAsync(process.execPath, ['scripts/canvas-studio.ts', '--host', '0.0.0.0']),
      (error: unknown) => {
        const failure = error as { code?: number; stderr?: string };
        assert.notEqual(failure.code, 0);
        assert.match(String(failure.stderr), /unknown argument/);
        return true;
      },
    );
  } finally {
    await studio.close();
  }
});

test('studio keeps a persistent chat composer outside the scrollable conversation feed', async () => {
  const studio = await startCanvasStudio({ port: 0 });
  const base = `http://127.0.0.1:${studio.port}`;
  try {
    const html = await (await fetch(`${base}/studio`)).text();
    const scrollStart = html.indexOf('id="chat-scroll"');
    const composerStart = html.indexOf('id="chat-composer"');
    assert.ok(scrollStart > 0, 'studio HTML must include #chat-scroll');
    assert.ok(composerStart > scrollStart, '#chat-composer must come after #chat-scroll');

    const feedHtml = html.slice(scrollStart, composerStart);
    for (const id of ['live-panel', 'chat-conversation', 'chat-tool-activity', 'chat-examples']) {
      assert.match(feedHtml, new RegExp(`id="${id}"`), `scrollable feed must contain #${id}`);
    }
    assert.match(feedHtml, /class="chat-meta-row"/, 'scrollable feed must contain the revision indicators');
    assert.doesNotMatch(feedHtml, /id="chat-input"/, 'composer input must not live inside the scrollable feed');

    const composerEnd = html.indexOf('</aside>', composerStart);
    assert.ok(composerEnd > composerStart, 'composer must be inside the chat panel');
    const composerHtml = html.slice(composerStart, composerEnd);
    for (const id of ['chat-input', 'chat-send', 'chat-stop', 'chat-clear', 'chat-message']) {
      assert.match(composerHtml, new RegExp(`id="${id}"`), `persistent composer must contain #${id}`);
    }
    assert.doesNotMatch(composerHtml, /id="chat-conversation"/, 'conversation feed must stay outside the composer');

    const css = await (await fetch(`${base}/studio.css`)).text();
    const block = (selector: string) => css.match(new RegExp(`${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
    const bodyBlock = block('.chat-body');
    const scrollBlock = block('.chat-scroll');
    const composerBlock = block('.chat-composer');
    assert.match(bodyBlock, /overflow:\s*hidden/, '.chat-body must clip without scrolling the composer away');
    assert.match(bodyBlock, /flex-direction:\s*column/);
    assert.match(scrollBlock, /min-height:\s*0/);
    assert.match(scrollBlock, /overflow-y:\s*auto/, '.chat-scroll must own feed scrolling');
    assert.match(composerBlock, /flex:\s*0 0 auto/, '.chat-composer must not shrink away');
    assert.match(composerBlock, /border-top:/, '.chat-composer must remain visually anchored');
    assert.match(composerBlock, /z-index:/);

    const js = await (await fetch(`${base}/studio.js`)).text();
    assert.match(js, /chatScroll\s*=\s*\$\('chat-scroll'\)/);
    assert.match(js, /function scrollChatToBottom/);
    assert.match(js, /function resizeChatInput/);
    assert.match(js, /chatScroll\.addEventListener\('scroll'/);
  } finally {
    await studio.close();
  }
});

test('studio steps runs scenarios and exposes approval, rejection, undo, clear, rollover, STOP and recovery', async () => {
  const studio = await startCanvasStudio({ port: 0 });
  const base = `http://127.0.0.1:${studio.port}`;
  try {
    const scenarios = await (await fetch(`${base}/api/studio/scenarios`)).json();
    assert.equal(scenarios.scenarios.length, 10);
    assert.ok(scenarios.scenarios.every((scenario: { id: string; title: string; description: string }) => scenario.id && scenario.title && scenario.description));

    let state = await getState(base);
    assert.equal(state.scenario.id, '01-basic-shapes');
    assert.equal(state.position, 0);
    assert.equal(state.snapshot.approvedRevision, 0);
    assert.equal(state.snapshot.pendingRevision, null);
    assert.equal(state.findings.length, 0);

    const load04 = await post(base, '/api/studio/load', { scenarioId: '04-incremental-modification' });
    assert.equal(load04.status, 200);
    state = (await load04.json()).state;
    assert.equal(state.scenario.id, '04-incremental-modification');
    assert.equal(state.documents.approved, null);
    assert.equal(state.documents.pending, null);

    const step1 = await post(base, '/api/studio/step', {});
    assert.equal(step1.status, 200);
    const step1Body = await step1.json();
    assert.equal(step1Body.step.passed, true);
    assert.equal(step1Body.state.position, 1);
    assert.equal(step1Body.state.snapshot.pendingRevision, 1);
    assert.ok(step1Body.state.documents.pending);
    assert.equal(step1Body.state.documents.approved, null);

    const step2 = await post(base, '/api/studio/step', {});
    const step2Body = await step2.json();
    assert.equal(step2Body.step.passed, true);
    assert.equal(step2Body.state.snapshot.approvedRevision, 1);
    assert.equal(step2Body.state.snapshot.pendingRevision, null);
    assert.ok(step2Body.state.documents.approved);

    const run04 = await post(base, '/api/studio/load', { scenarioId: '04-incremental-modification' });
    assert.equal(run04.status, 200);
    const run04Result = await post(base, '/api/studio/run', {});
    assert.equal(run04Result.status, 200);
    const run04Body = await run04Result.json();
    assert.equal(run04Body.state.scenarioStatus, 'passed');
    assert.equal(run04Body.state.position, 4);
    assert.equal(run04Body.state.snapshot.approvedRevision, 2);

    const load06 = await post(base, '/api/studio/load', { scenarioId: '06-pending-approved-isolation' });
    assert.equal(load06.status, 200);
    await post(base, '/api/studio/run', {});
    state = await getState(base);
    assert.equal(state.snapshot.approvedRevision, 1);
    assert.equal(state.snapshot.pendingRevision, 2);
    assert.ok(state.documents.approved);
    assert.ok(state.documents.pending);

    const reject = await post(base, '/api/studio/director', { action: 'reject' });
    assert.equal(reject.status, 200);
    state = (await reject.json()).state;
    assert.equal(state.snapshot.pendingRevision, null);
    assert.equal(state.documents.pending, null);
    assert.equal(state.snapshot.approvedRevision, 1);
    assert.ok(state.documents.approved);

    const rollover = await post(base, '/api/studio/rollover', {});
    assert.equal(rollover.status, 200);
    const rolloverBody = await rollover.json();
    state = rolloverBody.state;
    assert.equal(state.snapshot.scope.sessionGeneration, 2);
    assert.equal(state.snapshot.approvedRevision, 1);
    assert.match(JSON.stringify(rolloverBody.outcome.actual.result), /Approved live canvas: revision 1/);

    const stop = await post(base, '/api/studio/stage', { command: { type: 'emergency-stop' } });
    assert.equal(stop.status, 200);
    state = (await stop.json()).state;
    assert.equal(state.snapshot.stageStopped, true);
    assert.equal(state.snapshot.stageMode, 'blackout');
    assert.equal(state.snapshot.canvasVisible, false);

    const blockedPatch = await post(base, '/api/studio/patch', {
      baseRevision: 1,
      requestId: 'studio-stopped',
      ops: [{ op: 'add', element: { id: 'blocked', kind: 'rect', x: 10, y: 10, w: 20, h: 20 } }],
    });
    assert.equal(blockedPatch.status, 409);
    const blockedBody = await blockedPatch.json();
    assert.equal(blockedBody.ok, false);
    assert.ok(blockedBody.findings.some((finding: { code: string }) => finding.code === 'safety.stop'));
    assert.equal(blockedBody.state.snapshot.approvedRevision, 1);

    const recover = await post(base, '/api/studio/stage', { command: { type: 'clear-emergency' } });
    assert.equal(recover.status, 200);
    state = (await recover.json()).state;
    assert.equal(state.snapshot.stageStopped, false);
    assert.equal(state.snapshot.stageMode, 'slides');
    assert.equal(state.snapshot.approvedRevision, 1);

    const load05 = await post(base, '/api/studio/load', { scenarioId: '05-remove-reorder-undo' });
    assert.equal(load05.status, 200);
    await post(base, '/api/studio/run', {});
    const undo = await post(base, '/api/studio/director', { action: 'undo' });
    assert.equal(undo.status, 200);
    state = (await undo.json()).state;
    assert.equal(state.snapshot.approvedRevision, 4);
    assert.equal(state.documents.approved, null);

    const clear = await post(base, '/api/studio/director', { action: 'clear' });
    assert.equal(clear.status, 200);
    state = (await clear.json()).state;
    assert.equal(state.snapshot.pendingRevision, null);
    assert.ok(state.history.length > 0);
    assert.equal((await post(base, '/api/studio/step', {})).status, 409, 'completed scenario step is refused');
  } finally {
    await studio.close();
  }
});

test('studio validates and applies JSON patches through the production controller without mutating on validate', async () => {
  const studio = await startCanvasStudio({ port: 0 });
  const base = `http://127.0.0.1:${studio.port}`;
  try {
    await post(base, '/api/studio/load', { scenarioId: '01-basic-shapes' });
    const initialState = await getState(base);
    assert.equal(initialState.snapshot.pendingRevision, null);

    const validPatch = {
      baseRevision: 0,
      requestId: 'studio-patch-1',
      ops: [{ op: 'add', element: { id: 'studio-box', kind: 'rect', x: 20, y: 20, w: 120, h: 80, fill: 'accent' } }],
    };
    const validate = await post(base, '/api/studio/patch/validate', validPatch);
    assert.equal(validate.status, 200);
    const validateBody = await validate.json();
    assert.equal(validateBody.ok, true);
    assert.equal(validateBody.findings.length, 0);
    assert.match(validateBody.message, /not been applied/i);
    const afterValidate = await getState(base);
    assert.equal(afterValidate.snapshot.pendingRevision, null, 'validation must not mutate live state');
    assert.equal(afterValidate.history.length, initialState.history.length);

    const invalidPatch = {
      baseRevision: 0,
      requestId: 'studio-patch-bad',
      ops: [{ op: 'add', element: { id: 'bad', kind: 'path', d: 'H 2000' } }],
    };
    const invalid = await post(base, '/api/studio/patch/validate', invalidPatch);
    assert.equal(invalid.status, 200);
    const invalidBody = await invalid.json();
    assert.equal(invalidBody.ok, false);
    assert.ok(invalidBody.findings.some((finding: { code: string }) => finding.code === 'component.invalid_bounds'));
    assert.match(invalidBody.message, /component\.invalid_bounds/);

    const simulated = await post(base, '/api/studio/corrections/simulate', validPatch);
    assert.equal(simulated.status, 200);
    const simulatedBody = await simulated.json();
    assert.equal(simulatedBody.ok, true);
    assert.ok(simulatedBody.resultingDocument);
    assert.ok(simulatedBody.resultingDocument.components[0].elements.some((element: { id: string }) => element.id === 'studio-box'));
    assert.equal(simulatedBody.beforeSnapshot.pendingRevision, null);
    assert.equal(simulatedBody.snapshot.pendingRevision, 1);
    assert.match(simulatedBody.message, /isolated copy/i);
    const afterSimulation = await getState(base);
    assert.equal(afterSimulation.snapshot.pendingRevision, null, 'simulation must not mutate live state');
    assert.equal(afterSimulation.history.length, initialState.history.length, 'simulation must not add history entries');

    const apply = await post(base, '/api/studio/patch', validPatch);
    assert.equal(apply.status, 200);
    const applyBody = await apply.json();
    assert.equal(applyBody.ok, true);
    assert.equal(applyBody.state.snapshot.pendingRevision, 1);
    assert.ok(applyBody.state.documents.pending);
    assert.ok(applyBody.state.history.some((event: { kind: string }) => event.kind === 'patch'));

    const replay = await post(base, '/api/studio/patch', { ...validPatch, baseRevision: 1 });
    assert.equal(replay.status, 409);
    const replayBody = await replay.json();
    assert.equal(replayBody.ok, false);
    assert.ok(replayBody.findings.some((finding: { code: string }) => finding.code === 'request.replay'));
    assert.match(replayBody.message, /requestId has already been applied/);

    const approve = await post(base, '/api/studio/director', { action: 'approve', revision: 1 });
    assert.equal(approve.status, 200);
    const approveBody = await approve.json();
    assert.equal(approveBody.state.snapshot.approvedRevision, 1);
    assert.equal(approveBody.state.snapshot.pendingRevision, null);
    assert.ok(approveBody.state.documents.approved);
    assert.equal(approveBody.state.documents.pending, null);

    const malformed = await post(base, '/api/studio/patch', { baseRevision: 0, requestId: 'missing-ops', ops: [] });
    assert.equal(malformed.status, 400);
    const malformedBody = await malformed.json();
    assert.equal(malformedBody.ok, false);
    assert.ok(malformedBody.findings.length > 0);
  } finally {
    await studio.close();
  }
});

test('studio loads validated custom scenarios and rejects malformed scenario input', async () => {
  const studio = await startCanvasStudio({ port: 0 });
  const base = `http://127.0.0.1:${studio.port}`;
  try {
    const custom = customStudioScenario();
    const loaded = await post(base, '/api/studio/load', { scenario: custom });
    assert.equal(loaded.status, 200);
    let state = (await loaded.json()).state;
    assert.equal(state.scenario.id, 'studio-custom');
    assert.equal(state.scenarioSteps.length, 2);
    assert.equal(state.documents.approved, null);

    const run = await post(base, '/api/studio/run', {});
    assert.equal(run.status, 200);
    state = (await run.json()).state;
    assert.equal(state.scenarioStatus, 'passed');
    assert.equal(state.snapshot.approvedRevision, 1);
    assert.ok(state.documents.approved);

    const malformed = await post(base, '/api/studio/load', { scenario: { ...custom, id: 'bad', steps: [{ kind: 'eval', code: 'process.exit(1)' }] } });
    assert.equal(malformed.status, 400);
    const malformedBody = await malformed.json();
    assert.equal(malformedBody.ok, false);
    assert.ok(malformedBody.findings.some((finding: { code: string }) => finding.code === 'scenario.unknown_step_kind' || finding.code === 'scenario.invalid_step'));

    const stillCustom = await getState(base);
    assert.equal(stillCustom.scenario.id, 'studio-custom', 'a rejected custom scenario must not replace live state');

    await assert.rejects(
      execFileAsync(process.execPath, ['scripts/canvas-studio.ts', '--port', 'not-a-port']),
      (error: unknown) => {
        const failure = error as { code?: number; stderr?: string };
        assert.notEqual(failure.code, 0);
        assert.match(String(failure.stderr), /--port requires an integer/);
        return true;
      },
    );
  } finally {
    await studio.close();
  }
});

test('correction acceptance cannot publish directly in Direct mode or overwrite an unrelated pending revision', async () => {
  const studio = await startCanvasStudio({ port: 0 });
  const base = `http://127.0.0.1:${studio.port}`;
  try {
    let state = await loadApprovedDrawing(base, 'studio-direct-guard');
    const baselineApproved = structuredClone(state.documents.approved);
    const direct = await post(base, '/api/studio/director', { action: 'direct', enabled: true });
    assert.equal(direct.status, 200);
    state = (await direct.json()).state;
    assert.equal(state.snapshot.directMode, true);
    const directAttempt = await post(base, '/api/studio/corrections/accept', correctionAcceptanceBody(state, 'corr-direct'));
    assert.equal(directAttempt.status, 409);
    const directBody = await directAttempt.json();
    assert.equal(directBody.ok, false);
    assert.ok(directBody.findings.some((finding: any) => finding.code === 'correction.direct-mode'));
    assert.equal(directBody.state.snapshot.approvedRevision, 1, 'Direct mode acceptance must not publish a new approved revision');
    assert.deepEqual(directBody.state.documents.approved, baselineApproved, 'Direct mode acceptance must not mutate the approved drawing');
    assert.equal(directBody.state.snapshot.pendingRevision, null);

    const directOff = await post(base, '/api/studio/director', { action: 'direct', enabled: false });
    assert.equal(directOff.status, 200);
    state = (await directOff.json()).state;

    const pendingPatch = await post(base, '/api/studio/patch', {
      baseRevision: 1,
      requestId: 'unrelated-pending',
      ops: [{ op: 'add', element: { id: 'unrelated', kind: 'circle', cx: 300, cy: 120, r: 18, fill: 'ok' } }],
    });
    assert.equal(pendingPatch.status, 200);
    const pendingBody = await pendingPatch.json();
    const pendingDocument = structuredClone(pendingBody.state.documents.pending);
    assert.equal(pendingBody.state.snapshot.pendingRevision, 2);
    const staleAcceptance = await post(base, '/api/studio/corrections/accept', correctionAcceptanceBody({ ...state, snapshot: { ...state.snapshot, approvedRevision: 1 } }, 'corr-pending'));
    assert.equal(staleAcceptance.status, 409);
    const staleBody = await staleAcceptance.json();
    assert.equal(staleBody.ok, false);
    assert.ok(staleBody.findings.some((finding: any) => finding.code === 'correction.pending-exists'));
    assert.equal(staleBody.state.snapshot.pendingRevision, 2, 'unrelated pending revision must be preserved');
    assert.deepEqual(staleBody.state.documents.pending, pendingDocument, 'unrelated pending document must not be overwritten');
    assert.equal(staleBody.state.snapshot.approvedRevision, 1);
  } finally {
    await studio.close();
  }
});

test('correction acceptance rejects stale proposals after rollover, STOP and production scope changes', async () => {
  const studio = await startCanvasStudio({ port: 0 });
  const base = `http://127.0.0.1:${studio.port}`;
  try {
    let state = await loadApprovedDrawing(base, 'studio-stale-proposal');
    const baseline = correctionAcceptanceBody(state, 'corr-baseline');
    const rollover = await post(base, '/api/studio/rollover', {});
    assert.equal(rollover.status, 200);
    state = (await rollover.json()).state;
    const afterRollover = await post(base, '/api/studio/corrections/accept', baseline);
    assert.equal(afterRollover.status, 409);
    const rolloverBody = await afterRollover.json();
    assert.ok(rolloverBody.findings.some((finding: any) => finding.code === 'correction.stale-scope'));
    assert.equal(rolloverBody.state.snapshot.pendingRevision, null);

    state = await loadApprovedDrawing(base, 'studio-stopped-proposal');
    const beforeStop = correctionAcceptanceBody(state, 'corr-stop');
    const stop = await post(base, '/api/studio/stage', { command: { type: 'emergency-stop' } });
    assert.equal(stop.status, 200);
    state = (await stop.json()).state;
    const afterStop = await post(base, '/api/studio/corrections/accept', beforeStop);
    assert.equal(afterStop.status, 409);
    const stopBody = await afterStop.json();
    assert.ok(stopBody.findings.some((finding: any) => finding.code === 'correction.stale-stop'));
    assert.equal(stopBody.state.snapshot.approvedRevision, 1);
    assert.equal(stopBody.state.snapshot.pendingRevision, null);

    const recover = await post(base, '/api/studio/stage', { command: { type: 'clear-emergency' } });
    assert.equal(recover.status, 200);
    state = (await recover.json()).state;
    const afterRecover = await post(base, '/api/studio/corrections/accept', beforeStop);
    assert.equal(afterRecover.status, 409);
    const recoverBody = await afterRecover.json();
    assert.ok(recoverBody.findings.some((finding: any) => finding.code === 'correction.stale-stage'));
    assert.equal(recoverBody.state.snapshot.pendingRevision, null);

    const wrongProduction = correctionAcceptanceBody(state, 'corr-production');
    wrongProduction.baseline.scope = { ...wrongProduction.baseline.scope, productionId: 'previous-production' };
    const afterActivation = await post(base, '/api/studio/corrections/accept', wrongProduction);
    assert.equal(afterActivation.status, 409);
    const activationBody = await afterActivation.json();
    assert.ok(activationBody.findings.some((finding: any) => finding.code === 'correction.stale-scope'));
    assert.equal(activationBody.state.snapshot.pendingRevision, null);
  } finally {
    await studio.close();
  }
});
