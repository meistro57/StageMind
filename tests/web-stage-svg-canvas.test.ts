import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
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
  createWebStageController,
  validateWebStageDocument,
  type WebStageDocument,
} from '../server/web-stage.ts';
import { createWebStageRenderer } from '../client/web-stage.js';

const BASE_SCOPE = {
  productionId: 'awakening-minds',
  productionRevision: 1,
  activationEpoch: 1,
  sessionGeneration: 1,
};

const SAFE = { stopped: false, muted: false, mode: 'slides' };

function docWithEmbeddedCanvas(): WebStageDocument {
  return {
    version: WEB_STAGE_SCHEMA_VERSION,
    theme: { preset: 'awakening-dusk', accent: 'gold', density: 'comfortable' },
    initialPageId: 'studio-sketch',
    pages: [
      {
        id: 'studio-sketch',
        title: 'Living Diagram Studio',
        layout: 'split-feature',
        blocks: [
          {
            id: 'studio-text',
            kind: 'text',
            region: 'aside',
            props: { heading: 'Guided Inquiry', body: 'Explanatory narrative beside the live canvas.' },
          },
          {
            id: 'studio-canvas',
            kind: 'svg-canvas',
            region: 'main',
            props: {
              source: 'live-sketch',
              title: 'Live Architecture Sketch',
              aspectRatio: '16:9',
              fit: 'contain',
              caption: 'Single authoritative Live Sketch canvas',
              showStatus: true,
              illustrative: true,
            },
          },
        ],
      },
      {
        id: 'overview',
        title: 'Overview',
        layout: 'stack',
        blocks: [
          { id: 'ov-h1', kind: 'heading', props: { text: 'Overview', level: 1 } },
          {
            id: 'ov-visual',
            kind: 'svg-canvas',
            props: { source: 'visual', visualId: 'awakening-legacy-svg', title: 'Static Visual', aspectRatio: '4:3' },
          },
        ],
      },
    ],
  };
}

test('svg-canvas validation enforces source/visualId rules, single live-sketch block per page, and forbidden fields', () => {
  const valid = validateWebStageDocument(docWithEmbeddedCanvas(), {
    visualIds: new Set(['awakening-legacy-svg']),
  });
  assert.equal(valid.ok, true);

  // Unknown visualId rejected
  const badVisual = validateWebStageDocument(docWithEmbeddedCanvas(), {
    visualIds: new Set(['different-visual']),
  });
  assert.equal(badVisual.ok, false);

  // live-sketch must not declare visualId
  const badLiveWithId = validateWebStageDocument({
    ...docWithEmbeddedCanvas(),
    pages: [
      {
        id: 'p1',
        title: 'P1',
        layout: 'stack',
        blocks: [
          { id: 'c1', kind: 'svg-canvas', props: { source: 'live-sketch', visualId: 'awakening-legacy-svg' } },
        ],
      },
    ],
  });
  assert.equal(badLiveWithId.ok, false);

  // Two live-sketch svg-canvas blocks on the SAME page rejected (single drawing-state authority)
  const dualLive = validateWebStageDocument({
    ...docWithEmbeddedCanvas(),
    pages: [
      {
        id: 'p1',
        title: 'P1',
        layout: 'stack',
        blocks: [
          { id: 'c1', kind: 'svg-canvas', props: { source: 'live-sketch', title: 'First' } },
          { id: 'c2', kind: 'svg-canvas', props: { source: 'live-sketch', title: 'Second' } },
        ],
      },
    ],
  });
  assert.equal(dualLive.ok, false);

  // Forbidden director/raw fields rejected
  const hostile = validateWebStageDocument({
    ...docWithEmbeddedCanvas(),
    pages: [
      {
        id: 'p1',
        title: 'P1',
        layout: 'stack',
        blocks: [
          { id: 'c1', kind: 'svg-canvas', props: { source: 'live-sketch', html: '<svg/>', notes: 'secret' } },
        ],
      },
    ],
  });
  assert.equal(hostile.ok, false);
});

test('server-authoritative canvas focus, exit, page-navigation clear, STOP enforcement and show-tool actions', () => {
  const events: Array<{ reason?: string; focusedBlockId: string | null }> = [];
  const ctrl = createWebStageController({
    enabled: true,
    initialScope: BASE_SCOPE,
    onPublish: (ev) => events.push({ reason: ev.reason, focusedBlockId: ev.focusedBlockId }),
  });
  ctrl.loadProduction({ scope: BASE_SCOPE, document: docWithEmbeddedCanvas() });

  assert.equal(ctrl.publicState().focusedBlockId, null);
  assert.equal(ctrl.publicState().hasLiveCanvasBlock, true);

  // Focus non-svg-canvas block -> refused
  const badFocus = ctrl.setCanvasFocus('studio-text', SAFE);
  assert.equal(badFocus.ok, false);
  if (!badFocus.ok) assert.equal(badFocus.code, 'unknown_block');

  // Focus embedded svg-canvas -> succeeds and publishes reason: 'focus'
  const focused = ctrl.setCanvasFocus('studio-canvas', SAFE);
  assert.equal(focused.ok, true);
  assert.equal(ctrl.publicState().focusedBlockId, 'studio-canvas');
  assert.equal(events[events.length - 1]?.reason, 'focus');

  // Updating adjacent text in Direct mode preserves focus on same page
  ctrl.setDirectMode(true);
  const editAdj = ctrl.applyAuthoringPatch(
    {
      transactionId: 'tx-adj-1',
      baseRevision: ctrl.publicState().webRevision,
      scope: BASE_SCOPE,
      ops: [{ op: 'update-block', pageId: 'studio-sketch', blockId: 'studio-text', props: { body: 'Updated narrative.' } }],
    },
    SAFE,
  );
  assert.equal(editAdj.ok, true);
  assert.equal(ctrl.publicState().focusedBlockId, 'studio-canvas');

  // Navigating away clears focus cleanly
  const nav = ctrl.navigate('overview', SAFE);
  assert.equal(nav.ok, true);
  assert.equal(ctrl.publicState().focusedBlockId, null);

  // Navigating back & testing STOP refusal on focus
  assert.equal(ctrl.navigate('studio-sketch', SAFE).ok, true);
  const stopFocus = ctrl.setCanvasFocus('studio-canvas', { stopped: true, muted: true, mode: 'blackout' });
  assert.equal(stopFocus.ok, false);
  if (!stopFocus.ok) assert.equal(stopFocus.code, 'stopped');

  // Show tool actions: web-stage-focus-canvas (defaulting to active svg-canvas) and web-stage-exit-focus
  const control = createShowControl(true);
  const registry = createShowToolRegistry();
  const grant = registry.issueGrant({
    sessionGeneration: BASE_SCOPE.sessionGeneration,
    productionId: BASE_SCOPE.productionId,
    productionRevision: BASE_SCOPE.productionRevision,
    activationEpoch: BASE_SCOPE.activationEpoch,
  });
  const deps = {
    enabled: control.enabled(),
    state: { slide: 0, total: 1, title: 'T', body: 'B', mode: 'slides' as const, muted: false, stopped: false, revision: 1, canvas: null },
    deck: { slides: [{ title: 'T', body: 'B' }] },
    visuals: [],
    apply: () => ({ ok: true, status: 200, body: {} }),
    webStage: ctrl,
    liveSafety: SAFE,
  };
  const toolFocus = registry.dispatch({
    grantId: grant.id,
    callId: 'c-focus',
    tool: 'request_show_action',
    arguments: JSON.stringify({ action: 'web-stage-focus-canvas' }),
    deps,
  });
  assert.equal(toolFocus.ok, true);
  assert.equal(ctrl.publicState().focusedBlockId, 'studio-canvas');

  const toolExit = registry.dispatch({
    grantId: grant.id,
    callId: 'c-exit',
    tool: 'request_show_action',
    arguments: JSON.stringify({ action: 'web-stage-exit-focus' }),
    deps,
  });
  assert.equal(toolExit.ok, true);
  assert.equal(ctrl.publicState().focusedBlockId, null);
});

test('POST /api/web-stage/focus enforces Director auth and rejects non-loopback Pocket Remote', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stagemind-slice5-http-'));
  try {
    await cp(resolve('examples/web-stage/awakening-minds'), join(dir, 'awakening-minds'), { recursive: true });
    const settings = settingsFromEnv({
      HOST: '127.0.0.1',
      PORT: '3000',
      DIRECTOR_TOKEN: 'slice5-director-token-1234',
      WEB_STAGE_ENABLED: '1',
    });
    const bus = createBus();
    const deck = await loadDeck(resolve('client/deck.json'));
    const stage = createStage({ settings, bus, deck });
    const runtime = createProductionRuntime({ directory: dir, stage, bus, defaultDeck: deck });
    const webStage = createWebStageController({ enabled: true, initialScope: BASE_SCOPE });
    const pairing = createPairing();
    const safety = () => ({ stopped: stage.state().stopped, muted: stage.state().muted, mode: stage.state().mode });

    webStage.loadProduction({ scope: BASE_SCOPE, document: docWithEmbeddedCanvas() });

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
    try {
      const focusRes = await fetch(`${origin}/api/web-stage/focus`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify({ blockId: 'studio-canvas' }),
      });
      assert.equal(focusRes.status, 200);
      assert.equal(webStage.publicState().focusedBlockId, 'studio-canvas');

      const exitRes = await fetch(`${origin}/api/web-stage/focus`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify({ blockId: null }),
      });
      assert.equal(exitRes.status, 200);
      assert.equal(webStage.publicState().focusedBlockId, null);

      // Non-loopback paired remote must receive 401
      const issued = pairing.issueCode();
      const paired = pairing.redeem(issued.code, 'Phone');
      assert.equal(paired.ok, true);
      if (paired.ok) {
        let statusCode = 0;
        const fakeReq = {
          method: 'POST',
          url: '/api/web-stage/focus',
          headers: { host: '10.0.0.10:3000', origin: 'http://10.0.0.10:3000', cookie: `sm_remote=${paired.token}` },
          socket: { remoteAddress: '10.0.0.99' },
          [Symbol.asyncIterator]: async function* () {
            yield Buffer.from(JSON.stringify({ blockId: 'studio-canvas' }));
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

test('in-place update hook and focus toggle preserve svg-canvas DOM node and rendered SVG child untouched', () => {
  // Minimal DOM stub verifying node identity (===) across updates and focus changes
  function makeEl(tag: string) {
    const el: Record<string, any> = {
      tagName: tag.toUpperCase(),
      className: '',
      _text: '',
      get textContent() { return this._text; },
      set textContent(v: string) { this._text = v; if (v === '') this.children.length = 0; },
      hidden: false,
      dataset: {} as Record<string, string>,
      style: { setProperty() {} },
      classList: {
        _set: new Set<string>(),
        add(c: string) { this._set.add(c); },
        remove(c: string) { this._set.delete(c); },
      },
      children: [] as any[],
      parentNode: null as any,
      isConnected: false,
      setAttribute() {},
      removeAttribute() {},
      appendChild(child: any) {
        child.parentNode = this;
        child.isConnected = true;
        this.children.push(child);
        return child;
      },
      insertBefore(child: any, ref: any) {
        const oldIdx = this.children.indexOf(child);
        if (oldIdx !== -1) this.children.splice(oldIdx, 1);
        child.parentNode = this;
        child.isConnected = true;
        const refIdx = ref ? this.children.indexOf(ref) : -1;
        if (refIdx === -1) this.children.push(child);
        else this.children.splice(refIdx, 0, child);
        return child;
      },
      replaceWith(next: any) {
        if (!this.parentNode) return;
        const idx = this.parentNode.children.indexOf(this);
        if (idx !== -1) {
          next.parentNode = this.parentNode;
          next.isConnected = true;
          this.parentNode.children[idx] = next;
        }
      },
      remove() {
        if (!this.parentNode) return;
        const idx = this.parentNode.children.indexOf(this);
        if (idx !== -1) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
        this.isConnected = false;
      },
    };
    return el;
  }

  const fakeDoc = { createElement: makeEl } as unknown as Document;
  const container = makeEl('div') as unknown as HTMLElement;
  const renderer = createWebStageRenderer(container, fakeDoc);

  const ctrl = createWebStageController({ enabled: true, initialScope: BASE_SCOPE });
  ctrl.loadProduction({ scope: BASE_SCOPE, document: docWithEmbeddedCanvas() });

  renderer.reconcile(ctrl.publicState(), { reducedMotion: true });
  const target1 = renderer.activeLiveCanvasTarget();
  assert.ok(target1, 'svg-canvas target mounted');
  const canvasNodeBefore = target1.element;
  // Simulate an active SVG mounted inside viewport by stage.js
  const fakeSvg = makeEl('svg');
  target1.viewport.appendChild(fakeSvg as unknown as Node);
  target1.setLiveState('final', true);

  // 1. Update adjacent text -> canvas node & SVG untouched
  ctrl.setDirectMode(true);
  ctrl.applyAuthoringPatch(
    {
      transactionId: 'tx-adj',
      baseRevision: ctrl.publicState().webRevision,
      scope: BASE_SCOPE,
      ops: [{ op: 'update-block', pageId: 'studio-sketch', blockId: 'studio-text', props: { body: 'Changed sibling text.' } }],
    },
    SAFE,
  );
  const stats1 = renderer.reconcile(ctrl.publicState(), { reducedMotion: true });
  assert.equal(stats1.preserved, 1, `stats1=${JSON.stringify(stats1)}`);
  assert.equal(stats1.patched, 1, `stats1=${JSON.stringify(stats1)}`);
  assert.equal(renderer.activeLiveCanvasTarget()?.element, canvasNodeBefore);
  assert.equal((target1.viewport as any).children[0], fakeSvg);

  // 2. Update svg-canvas block's OWN title & aspectRatio -> in-place update preserves exact DOM node & SVG!
  ctrl.applyAuthoringPatch(
    {
      transactionId: 'tx-self-meta',
      baseRevision: ctrl.publicState().webRevision,
      scope: BASE_SCOPE,
      ops: [{ op: 'update-block', pageId: 'studio-sketch', blockId: 'studio-canvas', props: { title: 'Renamed Diagram', aspectRatio: '4:3' } }],
    },
    SAFE,
  );
  const stats2 = renderer.reconcile(ctrl.publicState(), { reducedMotion: true });
  assert.equal(stats2.patched, 1);
  assert.equal(renderer.activeLiveCanvasTarget()?.element, canvasNodeBefore, 'in-place update must preserve exact DOM node');
  assert.equal(canvasNodeBefore.dataset.aspectRatio, '4:3');
  assert.equal((target1.viewport as any).children[0], fakeSvg, 'rendered SVG inside viewport must survive in-place metadata update');

  // 3. Expand to full-screen focus & return -> exact DOM node & SVG untouched!
  ctrl.setCanvasFocus('studio-canvas', SAFE);
  renderer.reconcile(ctrl.publicState(), { reducedMotion: true });
  assert.equal(canvasNodeBefore.dataset.focused, 'true');
  assert.equal(container.dataset.canvasFocused, 'true');
  assert.equal((target1.viewport as any).children[0], fakeSvg);

  ctrl.setCanvasFocus(null, SAFE);
  renderer.reconcile(ctrl.publicState(), { reducedMotion: true });
  assert.equal(canvasNodeBefore.dataset.focused, 'false');
  assert.equal(container.dataset.canvasFocused, 'false');
  assert.equal((target1.viewport as any).children[0], fakeSvg);
});
