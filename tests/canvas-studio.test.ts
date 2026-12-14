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
    for (const id of ['scenario-list', 'canvas-viewport', 'canvas-mount', 'source-pending', 'element-tree', 'event-history', 'patch-json', 'validate-patch', 'apply-patch', 'approve-pending', 'simulate-rollover', 'stop-show', 'recover-show', 'spatial-overlay', 'overlay-bboxes', 'overlay-centers', 'overlay-ids', 'overlay-rulers', 'overlay-collisions', 'overlay-overflow', 'overlay-dimensions', 'spatial-inspector', 'spatial-diagnostics', 'export-spatial-report', 'toggle-pause-animation', 'sample-animation', 'animation-time', 'timeline-interval', 'run-timeline', 'timeline-status', 'timeline-summary', 'clearance-input', 'apply-clearance', 'free-space-summary', 'hit-test-result', 'quality-summary', 'export-quality-report']) {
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
