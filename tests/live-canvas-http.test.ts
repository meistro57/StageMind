import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { settingsFromEnv } from '../server/config.ts';
import { createHandler } from '../server/http.ts';
import { createBus } from '../server/events.ts';
import { createStage, handleStageRoute } from '../server/stage-http.ts';
import { createLiveCanvas, LIVE_VISUAL_ID } from '../server/live-visual.ts';
import { handleLiveCanvasRoute } from '../server/live-canvas-http.ts';
import { handleRemoteRoute } from '../server/remote.ts';
import { createPairing } from '../server/pairing.ts';
import type { Deck } from '../server/stage.ts';

const deck: Deck = { slides: [{ title: 'One', body: 'First' }] };

async function start() {
  const settings = settingsFromEnv({ PORT: '3043', HOST: '127.0.0.1' } as NodeJS.ProcessEnv);
  const bus = createBus();
  let liveCanvasController: ReturnType<typeof createLiveCanvas> | undefined;
  const stage = createStage({
    settings,
    bus,
    deck,
    onChange: (state) => liveCanvasController?.syncSafety({ stopped: state.stopped, mode: state.mode }),
  });
  const pairing = createPairing();
  const liveCanvas = createLiveCanvas({
    initialScope: { productionId: 'prod-a', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 },
    onPublish: (document, revision) => {
      if (document) {
        if (stage.state().canvas?.documentId !== LIVE_VISUAL_ID) {
          stage.apply({ type: 'canvas', command: { type: 'set-document', documentId: LIVE_VISUAL_ID, steps: 1 } }, { privileged: true });
        }
      } else if (stage.state().canvas?.documentId === LIVE_VISUAL_ID) {
        stage.apply({ type: 'canvas', command: { type: 'clear-canvas' } }, { privileged: true });
      }
      bus.publish({ type: 'visual-update', payload: { documentId: LIVE_VISUAL_ID, revision } });
    },
  });
  liveCanvasController = liveCanvas;
  liveCanvas.syncSafety({ stopped: stage.state().stopped, mode: stage.state().mode });
  liveCanvas.setAuthoring(true);
  const safety = () => {
    const state = stage.state();
    return { stopped: state.stopped, muted: state.muted, mode: state.mode };
  };
  const handler = createHandler({
    settings,
    createSession: async () => ({ id: 'sess_l', sdp: 'v=0' }),
    hangupSession: async () => {},
    stage: async (req, res) => {
      const live = await handleLiveCanvasRoute(req, res, { liveCanvas, settings, safety });
      if (live.handled) return live;
      const remote = await handleRemoteRoute(req, res, { stage, bus, settings, pairing, liveCanvas });
      if (remote.handled) return remote;
      return handleStageRoute(req, res, { stage, bus, settings, liveCanvas });
    },
  });
  const server = createServer(handler);
  const port = await new Promise<number>((ok) => server.listen(0, '127.0.0.1', () => ok((server.address() as { port: number }).port)));
  (settings as { port: number }).port = port;
  (settings as { origin: string }).origin = `http://127.0.0.1:${port}`;
  return {
    base: `http://127.0.0.1:${port}`,
    stage,
    bus,
    liveCanvas,
    settings,
    close: () => new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections?.(); }),
  };
}

async function post(base: string, path: string, body: unknown) {
  return fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify(body),
  });
}

const patchBody = (baseRevision = 0) => ({
  baseRevision,
  requestId: `req-${baseRevision}-${Math.random().toString(16).slice(2)}`,
  ops: [{ op: 'add', element: { id: `box-${baseRevision}`, kind: 'rect', x: 20, y: 20, w: 120, h: 80, fill: 'accent' } }],
});

test('pending live canvas is director-only, approval publishes the exact revision and a visual-update', async () => {
  const app = await start();
  const frames: string[] = [];
  app.bus.subscribe({
    writeHead() {},
    write(chunk: string) { frames.push(chunk); return true; },
    on() {},
    end() {},
  } as never, { privileged: false });
  try {
    await app.stage.apply({ type: 'mode', mode: 'discuss' }, { privileged: true });
    const patch = await post(app.base, '/api/live-canvas/patch', patchBody(0));
    assert.equal(patch.status, 200);
    const pending = await (await fetch(app.base + '/api/live-canvas/state')).json();
    assert.equal(pending.pendingRevision, 1);
    assert.ok(pending.pending, 'director sees the pending document');
    const hidden = await fetch(app.base + '/api/stage/visual/live-sketch');
    assert.equal(hidden.status, 404, 'pending content is not in the public visual route');
    assert.equal(app.stage.state().canvas, null, 'pending content is not projected');

    const stale = await post(app.base, '/api/live-canvas/approve', { revision: 0 });
    assert.equal(stale.status, 409);
    const approved = await post(app.base, '/api/live-canvas/approve', { revision: 1 });
    assert.equal(approved.status, 200);
    const publicDoc = await (await fetch(app.base + '/api/stage/visual/live-sketch')).json();
    assert.equal(publicDoc.document.id, LIVE_VISUAL_ID);
    assert.equal(app.stage.state().canvas?.documentId, LIVE_VISUAL_ID);
    assert.ok(frames.some((frame) => frame.includes('visual-update')));
    const exported = await fetch(app.base + '/api/live-canvas/export');
    assert.equal(exported.status, 200);
    assert.equal((await exported.json()).id, LIVE_VISUAL_ID);
  } finally {
    await app.close();
  }
});

test('direct mode commits immediately; STOP blocks patches and approval but clear still works', async () => {
  const app = await start();
  try {
    await app.stage.apply({ type: 'mode', mode: 'explore' }, { privileged: true });
    await post(app.base, '/api/live-canvas/direct', { enabled: true });
    const direct = await post(app.base, '/api/live-canvas/patch', patchBody(0));
    assert.equal(direct.status, 200);
    const state = await (await fetch(app.base + '/api/live-canvas/state')).json();
    assert.equal(state.approvedRevision, 1);
    assert.equal(state.pendingRevision, null);

    await app.stage.apply({ type: 'emergency-stop' }, { privileged: true });
    const blocked = await post(app.base, '/api/live-canvas/patch', patchBody(1));
    assert.equal(blocked.status, 409);
    const clear = await post(app.base, '/api/live-canvas/clear', {});
    assert.equal(clear.status, 200);
    assert.equal(app.liveCanvas.publicState().document, null);
    assert.equal(app.stage.state().stopped, true, 'clear must not clear STOP');
    const visual = await fetch(app.base + '/api/stage/visual/live-sketch');
    assert.equal(visual.status, 404);
  } finally {
    await app.close();
  }
});

test('the paired remote can clear but cannot author, approve or read pending content', async () => {
  const app = await start();
  try {
    await app.stage.apply({ type: 'mode', mode: 'discuss' }, { privileged: true });
    await post(app.base, '/api/live-canvas/patch', patchBody(0));
    const pendingState = await (await fetch(app.base + '/api/live-canvas/state')).json();
    assert.ok(pendingState.pending);
    // The remote layout and state surfaces do not expose pending content.
    const layout = await (await fetch(app.base + '/api/remote/layout')).json();
    assert.doesNotMatch(JSON.stringify(layout), /pending|box-0/);
    const clear = await fetch(app.base + '/api/remote/live-canvas/clear', {
      method: 'POST',
      headers: { origin: app.base },
    });
    assert.equal(clear.status, 200);
    assert.equal(app.liveCanvas.publicState().document, null);
    assert.equal(app.liveCanvas.directorState().pending, null);
    assert.equal(app.liveCanvas.directorState().approvedRevision, 1, 'clear is monotonic and does not reveal content');
    const remoteAuthor = await fetch(app.base + '/api/remote/live-canvas/patch', { method: 'POST' });
    assert.notEqual(remoteAuthor.status, 200, 'the remote has no authoring route');
  } finally {
    await app.close();
  }
});

test('disabling authoring resets direct mode in server and Director state', async () => {
  const app = await start();
  try {
    await app.stage.apply({ type: 'mode', mode: 'explore' }, { privileged: true });
    await post(app.base, '/api/live-canvas/direct', { enabled: true });
    let state = await (await fetch(app.base + '/api/live-canvas/state')).json();
    assert.equal(state.directMode, true);

    const off = await post(app.base, '/api/live-canvas/authoring', { enabled: false });
    assert.equal(off.status, 200);
    const offBody = await off.json();
    assert.equal(offBody.state.directMode, false, 'authoring response reflects the reset');
    state = await (await fetch(app.base + '/api/live-canvas/state')).json();
    assert.equal(state.authoring, false);
    assert.equal(state.directMode, false, 'Director state must reflect direct mode reset');

    await post(app.base, '/api/live-canvas/direct', { enabled: true });
    state = await (await fetch(app.base + '/api/live-canvas/state')).json();
    assert.equal(state.directMode, false, 'direct mode cannot be re-enabled without authoring');

    await post(app.base, '/api/live-canvas/authoring', { enabled: true });
    state = await (await fetch(app.base + '/api/live-canvas/state')).json();
    assert.equal(state.authoring, true);
    assert.equal(state.directMode, false, 're-enabling authoring requires explicit direct re-enablement');

    await post(app.base, '/api/live-canvas/direct', { enabled: true });
    state = await (await fetch(app.base + '/api/live-canvas/state')).json();
    assert.equal(state.directMode, true);
  } finally {
    await app.close();
  }
});

test('STOP resets direct mode immediately, blocks re-enablement, and clear does not re-arm it', async () => {
  const app = await start();
  try {
    await app.stage.apply({ type: 'mode', mode: 'explore' }, { privileged: true });
    await post(app.base, '/api/live-canvas/direct', { enabled: true });
    let state = await (await fetch(app.base + '/api/live-canvas/state')).json();
    assert.equal(state.directMode, true);

    await app.stage.apply({ type: 'emergency-stop' }, { privileged: true });
    state = await (await fetch(app.base + '/api/live-canvas/state')).json();
    assert.equal(state.safety.stopped, true);
    assert.equal(state.directMode, false, 'STOP must reset direct mode immediately');

    await post(app.base, '/api/live-canvas/direct', { enabled: true });
    state = await (await fetch(app.base + '/api/live-canvas/state')).json();
    assert.equal(state.directMode, false, 'direct mode cannot be enabled while STOP is latched');

    await app.stage.apply({ type: 'clear-emergency' }, { privileged: true });
    state = await (await fetch(app.base + '/api/live-canvas/state')).json();
    assert.equal(state.safety.stopped, false);
    assert.equal(state.directMode, false, 'clearing STOP must not silently restore direct mode');

    await app.stage.apply({ type: 'mode', mode: 'explore' }, { privileged: true });
    await post(app.base, '/api/live-canvas/direct', { enabled: true });
    state = await (await fetch(app.base + '/api/live-canvas/state')).json();
    assert.equal(state.directMode, true, 'explicit re-enablement after STOP is allowed');
  } finally {
    await app.close();
  }
});

test('clearing live canvas under STOP clears stage canvas state without releasing STOP or enabling authoring', async () => {
  const app = await start();
  try {
    await app.stage.apply({ type: 'mode', mode: 'explore' }, { privileged: true });
    await post(app.base, '/api/live-canvas/patch', patchBody(0));
    const approved = await post(app.base, '/api/live-canvas/approve', { revision: 1 });
    assert.equal(approved.status, 200);
    assert.equal(app.stage.state().canvas?.documentId, LIVE_VISUAL_ID);

    await post(app.base, '/api/live-canvas/authoring', { enabled: false });
    await app.stage.apply({ type: 'emergency-stop' }, { privileged: true });
    const before = app.stage.state();

    const clear = await post(app.base, '/api/live-canvas/clear', {});
    assert.equal(clear.status, 200);
    const after = app.stage.state();
    assert.equal(app.liveCanvas.publicState().document, null);
    assert.equal(after.canvas, null, 'stage canvas state must agree with the cleared live canvas');
    assert.equal(after.stopped, true, 'clear must not release STOP');
    assert.equal(after.mode, 'blackout', 'clear must not reveal the stage');
    assert.equal(after.muted, true, 'clear must not resume audio');
    assert.equal(after.revision, before.revision + 1, 'the accepted clear publishes one stage revision');
    assert.equal(app.liveCanvas.directorState().authoring, false, 'clear must not enable authoring');
    assert.equal(app.liveCanvas.directorState().directMode, false, 'clear must not enable direct mode');
    const visual = await fetch(app.base + '/api/stage/visual/live-sketch');
    assert.equal(visual.status, 404, 'no cleared content may remain publicly fetchable');
  } finally {
    await app.close();
  }
});

test('live canvas routes are director-only and the director UI exposes preview/approve/clear/export', async () => {
  const app = await start();
  try {
    let status = 0;
    const req = {
      url: '/api/live-canvas/state',
      method: 'GET',
      headers: { host: '10.0.0.9:3043' },
      socket: { remoteAddress: '10.0.0.9' },
    } as unknown as import('node:http').IncomingMessage;
    const res = { writeHead(code: number) { status = code; }, end() {} } as unknown as import('node:http').ServerResponse;
    const result = await handleLiveCanvasRoute(req, res, { liveCanvas: app.liveCanvas, settings: app.settings, safety: () => ({ stopped: false, muted: false, mode: 'slides' }) });
    assert.equal(result.handled, true);
    assert.equal(status, 401);

    const html = readFileSync(resolve('client/director.html'), 'utf8');
    const js = readFileSync(resolve('client/director.js'), 'utf8');
    assert.match(html, /id="live-canvas-panel"/);
    assert.match(html, /id="live-approve"/);
    assert.match(html, /id="live-direct"/);
    assert.match(html, /id="live-export"/);
    assert.match(js, /\/api\/live-canvas\/approve/);
    assert.match(js, /\/api\/live-canvas\/export/);
    assert.match(js, /renderVisual/);
    const remote = readFileSync(resolve('client/remote.html'), 'utf8');
    assert.match(remote, /id="live-clear"/);
  } finally {
    await app.close();
  }
});

test('the live sketch control route is director-gated, requires direct authoring and exposes public metadata', async () => {
  const app = await start();
  try {
    const before = await fetch(app.base + '/api/live-canvas/live-sketch', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: app.base },
      body: JSON.stringify({ action: 'enable' }),
    });
    assert.equal(before.status, 409, 'live sketch cannot start before authoring/direct/mode are enabled');
    const beforeBody = await before.json();
    assert.equal(beforeBody.code, 'live_sketch.unavailable');
    assert.equal(beforeBody.state.liveSketch.enabled, false);

    await post(app.base, '/api/live-canvas/authoring', { enabled: true });
    await post(app.base, '/api/live-canvas/direct', { enabled: true });
    const stillWrongMode = await fetch(app.base + '/api/live-canvas/live-sketch', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: app.base },
      body: JSON.stringify({ action: 'enable' }),
    });
    assert.equal(stillWrongMode.status, 409, 'slides mode is not an authoring mode');

    await app.stage.apply({ type: 'mode', mode: 'discuss' }, { privileged: true });
    await post(app.base, '/api/live-canvas/direct', { enabled: true });
    const enabled = await fetch(app.base + '/api/live-canvas/live-sketch', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: app.base },
      body: JSON.stringify({ action: 'enable' }),
    });
    assert.equal(enabled.status, 200);
    const enabledBody = await enabled.json();
    assert.equal(enabledBody.ok, true);
    assert.equal(enabledBody.state.liveSketch.enabled, true);
    assert.equal(enabledBody.state.liveSketch.speed, 1);

    const speed = await fetch(app.base + '/api/live-canvas/live-sketch', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: app.base },
      body: JSON.stringify({ action: 'speed', speed: 99 }),
    });
    assert.equal(speed.status, 200);
    assert.equal((await speed.json()).state.liveSketch.speed, 4, 'speed is clamped to the bounded maximum');
    const pause = await fetch(app.base + '/api/live-canvas/live-sketch', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: app.base },
      body: JSON.stringify({ action: 'pause' }),
    });
    assert.equal((await pause.json()).state.liveSketch.paused, true);
    const invalid = await fetch(app.base + '/api/live-canvas/live-sketch', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: app.base },
      body: JSON.stringify({ action: 'bogus' }),
    });
    assert.equal(invalid.status, 400);

    const patch = await post(app.base, '/api/live-canvas/patch', patchBody(0));
    assert.equal(patch.status, 200);
    const publicVisual = await fetch(app.base + '/api/stage/visual/live-sketch');
    assert.equal(publicVisual.status, 200);
    const publicBody = await publicVisual.json();
    assert.equal(publicBody.revision, 1);
    assert.equal(publicBody.liveSketch.enabled, true);
    assert.equal(typeof publicBody.scope.productionKey, 'string');
    assert.doesNotMatch(JSON.stringify(publicBody), /prod-a/, 'public visual metadata does not expose the production id');

    const state = await (await fetch(app.base + '/api/live-canvas/state')).json();
    assert.equal(state.liveSketch.enabled, true);
    assert.equal(state.liveSketch.paused, true);
  } finally {
    await app.close();
  }
});
