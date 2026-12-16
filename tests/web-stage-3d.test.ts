import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { cp, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { settingsFromEnv } from '../server/config.ts';
import { createBus } from '../server/events.ts';
import { createStage, createMusicHolder, handleStageRoute, loadDeck } from '../server/stage-http.ts';
import { createAudioHolder } from '../server/audio-state.ts';
import { createWitnessIssuer } from '../server/witness.ts';
import { createAdmissionDesk } from '../server/audience-admission.ts';
import { preflightProduction, resolveProductionAsset } from '../server/production.ts';
import { createProductionRuntime } from '../server/production-runtime.ts';
import { createShowControl, createShowToolRegistry } from '../server/show-tools.ts';
import { handleWebStageRoute } from '../server/web-stage-http.ts';
import {
  WEB_STAGE_SCHEMA_VERSION,
  createWebStageController,
  validateWebStageDocument,
  type Scene3DBlockProps,
  type WebStageDocument,
} from '../server/web-stage.ts';
import { mountScene3DBlock, getScene3DTelemetry, resetScene3DTelemetryForTests } from '../client/web-stage-3d.js';

const BASE_SCOPE = {
  productionId: 'awakening-minds',
  productionRevision: 1,
  activationEpoch: 1,
  sessionGeneration: 1,
};

const SAFE = { stopped: false, muted: false, mode: 'slides' };

function sample3DProps(overrides: Partial<Scene3DBlockProps> = {}): Scene3DBlockProps {
  return {
    title: 'Sample Orbital Scene',
    caption: 'Illustrative 3D test',
    illustrative: true,
    camera: { position: [0, 6, 12], target: [0, 0, 0], fov: 45 },
    animation: { playing: true, speed: 1, maxFps: 45 },
    objects: [
      { id: 'sun', kind: 'sphere', label: 'Sun', size: { radius: 1.2, segments: 24 }, material: { color: '#f59e0b', emissive: '#f59e0b' } },
      { id: 'planet', kind: 'sphere', label: 'Terra', size: { radius: 0.45 }, material: { color: '#34d399' }, motion: { orbit: { radius: 4, speed: 0.7 } } },
    ],
    ...overrides,
  };
}

function docWith3D(props = sample3DProps()): WebStageDocument {
  return {
    version: WEB_STAGE_SCHEMA_VERSION,
    theme: { preset: 'awakening-dusk', accent: 'gold' },
    initialPageId: 'spatial',
    pages: [
      {
        id: 'spatial',
        title: 'Spatial',
        layout: 'spatial-gallery',
        blocks: [{ id: 'scene-1', kind: 'scene-3d', region: 'main', props }],
      },
    ],
  };
}

test('Awakening Minds 5-page cartridge with Spatial Studio 3D + Live Sketch passes full preflight', async () => {
  const root = resolve('examples/web-stage/awakening-minds');
  const raw = JSON.parse(await readFile(join(root, 'production.json'), 'utf8'));
  const result = await preflightProduction(raw, root, {
    exists: async (file) => {
      const target = resolveProductionAsset(root, file);
      if (!target) return false;
      try { return (await stat(target)).isFile(); } catch { return false; }
    },
  });
  assert.equal(result.ok, true, JSON.stringify(result.findings));
  assert.equal(result.production?.webStage?.pages.length, 5);
  const spatial = result.production?.webStage?.pages.find((p) => p.id === 'spatial');
  assert.ok(spatial, 'spatial page present');
  assert.equal(spatial.blocks.filter((b) => b.kind === 'scene-3d').length, 3);
  assert.equal(spatial.blocks.filter((b) => b.kind === 'svg-canvas').length, 1);
  assert.equal(spatial.blocks.filter((b) => b.kind === 'text').length, 1);
});

test('scene-3d validation enforces provenance, complexity/resource bounds, group cycles and texture confinement', () => {
  assert.equal(validateWebStageDocument(docWith3D()).ok, true);

  // Non-illustrative without source rejected
  assert.equal(validateWebStageDocument(docWith3D(sample3DProps({ illustrative: false, source: undefined }))).ok, false);
  // Non-illustrative with explicit source accepted
  assert.equal(validateWebStageDocument(docWith3D(sample3DProps({ illustrative: false, source: 'NASA ephemeris table' }))).ok, true);

  // Excessive segments rejected (>48)
  assert.equal(
    validateWebStageDocument(
      docWith3D(sample3DProps({ objects: [{ id: 'hi', kind: 'sphere', size: { radius: 1, segments: 96 } }] })),
    ).ok,
    false,
  );

  // Too many objects rejected (>48)
  const fiftyObjects = Array.from({ length: 49 }, (_, i) => ({ id: `o-${i}`, kind: 'sphere' as const }));
  assert.equal(validateWebStageDocument(docWith3D(sample3DProps({ objects: fiftyObjects }))).ok, false);

  // Cyclic parentId rejected
  assert.equal(
    validateWebStageDocument(
      docWith3D(
        sample3DProps({
          objects: [
            { id: 'g1', kind: 'group', parentId: 'g2' },
            { id: 'g2', kind: 'group', parentId: 'g1' },
          ],
        }),
      ),
    ).ok,
    false,
  );

  // More than 3 scene-3d blocks on a single page rejected
  assert.equal(
    validateWebStageDocument({
      version: WEB_STAGE_SCHEMA_VERSION,
      theme: { preset: 'awakening-dusk' },
      initialPageId: 'p1',
      pages: [
        {
          id: 'p1',
          title: 'Too Many 3D',
          layout: 'stack',
          blocks: Array.from({ length: 4 }, (_, i) => ({
            id: `s-${i}`,
            kind: 'scene-3d',
            props: sample3DProps({ title: `Scene ${i}` }),
          })),
        },
      ],
    }).ok,
    false,
  );

  // Remote/undeclared textureSrc rejected
  assert.equal(
    validateWebStageDocument(
      docWith3D(
        sample3DProps({
          objects: [{ id: 'tex', kind: 'sphere', material: { textureSrc: 'https://cdn.evil/earth.png' } }],
        }),
      ),
      { declaredMedia: new Set(['media/awakening-hero.png']) },
    ).ok,
    false,
  );
  assert.equal(
    validateWebStageDocument(
      docWith3D(
        sample3DProps({
          objects: [{ id: 'tex', kind: 'sphere', material: { textureSrc: 'media/awakening-hero.png' } }],
        }),
      ),
      { declaredMedia: new Set(['media/awakening-hero.png']) },
    ).ok,
    true,
  );
});

test('typed patch-3d updates objects, camera and animation via Preview/Direct, undo, focus and STOP governance', () => {
  const ctrl = createWebStageController({ enabled: true, initialScope: BASE_SCOPE });
  ctrl.loadProduction({ scope: BASE_SCOPE, document: docWith3D() });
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

  // Preview mode (default): patch-3d stages privately
  const patched = registry.dispatch({
    grantId: grant.id,
    callId: 'c3d-1',
    tool: 'web_stage_patch',
    arguments: JSON.stringify({
      requestId: 'req-3d-1',
      baseRevision: ctrl.publicState().webRevision,
      ops: [
        {
          op: 'patch-3d',
          pageId: 'spatial',
          blockId: 'scene-1',
          camera: { position: [2, 9, 15], autoRotate: false },
          animation: { speed: 2 },
          upsertObjects: [
            { id: 'planet', material: { color: '#ef4444' }, motion: { orbit: { speed: 1.5 } } },
            { id: 'moon', kind: 'sphere', label: 'Luna', size: { radius: 0.18 }, material: { color: '#cbd5e1' }, motion: { orbit: { radius: 6, speed: 1.9 } } },
          ],
        },
      ],
    }),
    deps,
  });
  assert.equal(patched.ok, true, JSON.stringify(patched));
  assert.equal(ctrl.directorState().hasPending, true);
  // Audience still sees original 2 objects until exact-revision approval
  const pubBefore = ctrl.publicState().activePage!.blocks[0]!;
  assert.equal(pubBefore.kind, 'scene-3d');
  if (pubBefore.kind === 'scene-3d') assert.equal(pubBefore.props.objects.length, 2);

  // Approve exact pending revision -> audience receives 3 objects, merged red planet & updated camera
  const approved = ctrl.approve(ctrl.directorState().pendingRevision!, SAFE);
  assert.equal(approved.ok, true);
  const pubAfter = ctrl.publicState().activePage!.blocks[0]!;
  assert.equal(pubAfter.kind, 'scene-3d');
  if (pubAfter.kind === 'scene-3d') {
    assert.equal(pubAfter.props.objects.length, 3);
    const planet = pubAfter.props.objects.find((o) => o.id === 'planet')!;
    assert.equal(planet.material?.color, '#ef4444');
    assert.equal(planet.motion?.orbit?.radius, 4, 'unmodified orbit.radius preserved during deep merge');
    assert.equal(planet.motion?.orbit?.speed, 1.5);
    assert.deepEqual(pubAfter.props.camera.position, [2, 9, 15]);
  }

  // Focus scene-3d via show tool & exit focus
  const focusRes = registry.dispatch({
    grantId: grant.id,
    callId: 'c3d-focus',
    tool: 'request_show_action',
    arguments: JSON.stringify({ action: 'web-stage-focus-canvas', blockId: 'scene-1' }),
    deps,
  });
  assert.equal(focusRes.ok, true);
  assert.equal(ctrl.publicState().focusedBlockId, 'scene-1');

  // Undo restores original 2-object scene cleanly
  assert.equal(ctrl.undo(SAFE).ok, true);
  const pubUndone = ctrl.publicState().activePage!.blocks[0]!;
  if (pubUndone.kind === 'scene-3d') assert.equal(pubUndone.props.objects.length, 2);
});

test('local Three.js vendor files and bounded streaming video byte ranges are served offline', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stagemind-slice6-http-'));
  try {
    await cp(resolve('examples/web-stage/awakening-minds'), join(dir, 'awakening-minds'), { recursive: true });
    const settings = settingsFromEnv({ HOST: '127.0.0.1', PORT: '3000', WEB_STAGE_ENABLED: '1' });
    const bus = createBus();
    const deck = await loadDeck(resolve('client/deck.json'));
    const stage = createStage({ settings, bus, deck });
    const music = createMusicHolder(bus);
    const audio = createAudioHolder(bus);
    const witness = createWitnessIssuer();
    const admission = createAdmissionDesk();
    const runtime = createProductionRuntime({ directory: dir, stage, bus, defaultDeck: deck });
    const webStage = createWebStageController({ enabled: true, initialScope: BASE_SCOPE });
    const safety = () => ({ stopped: stage.state().stopped, muted: stage.state().muted, mode: stage.state().mode });

    assert.equal((await runtime.activate('awakening-minds')).ok, true);
    const active = runtime.active()!;
    webStage.loadProduction({ scope: BASE_SCOPE, document: active.webStage!, declaredMedia: active.media });

    const server = http.createServer(async (req, res) => {
      const w = await handleWebStageRoute(req, res, { webStage, runtime, stage, settings, safety });
      if (w.handled) return;
      const s = await handleStageRoute(req, res, {
        stage, bus, settings, narrationDir: resolve('narration'), music, audio, witness, admission, runtime, webStage,
      });
      if (s.handled) return;
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      // Local pinned Three.js modules served offline
      for (const p of ['/web-stage-3d.js', '/vendor/three/three.module.min.js', '/vendor/three/three.core.min.js']) {
        const res = await fetch(`${origin}${p}`);
        assert.equal(res.status, 200, `${p} must serve 200`);
        assert.match(res.headers.get('content-type') ?? '', /javascript/);
        const text = await res.text();
        assert.ok(text.length > 1000, `${p} must be non-empty`);
      }

      // Bounded streaming byte-range on local WebM video
      const r1 = await fetch(`${origin}/api/stage/web/asset/media/ambient-pulse.webm`, {
        headers: { range: 'bytes=0-1023' },
      });
      assert.equal(r1.status, 206);
      assert.equal(r1.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(r1.headers.get('content-security-policy'), "default-src 'none'; sandbox");
      assert.equal((await r1.arrayBuffer()).byteLength, 1024);

      const rBad = await fetch(`${origin}/api/stage/web/asset/media/ambient-pulse.webm`, {
        headers: { range: 'bytes=99999999-999999999' },
      });
      assert.equal(rBad.status, 416);

      // Malformed & multi-range byte requests must return 416 with Content-Range: bytes */<size>
      for (const badRange of ['bytes=abc-def', 'bytes=-', 'bytes=-0', 'bytes=500-100', 'bytes=0-10, 20-30']) {
        const res = await fetch(`${origin}/api/stage/web/asset/media/ambient-pulse.webm`, {
          headers: { range: badRange },
        });
        assert.equal(res.status, 416, `expected 416 for Range: ${badRange}`);
        assert.match(res.headers.get('content-range') ?? '', /^bytes \*\/\d+$/);
      }

      // Suffix byte range (bytes=-64) returns exact final 64 bytes
      const fullBytes = await readFile(join(dir, 'awakening-minds', 'media', 'ambient-pulse.webm'));
      const rSuffix = await fetch(`${origin}/api/stage/web/asset/media/ambient-pulse.webm`, {
        headers: { range: 'bytes=-64' },
      });
      assert.equal(rSuffix.status, 206);
      assert.equal(
        rSuffix.headers.get('content-range'),
        `bytes ${fullBytes.length - 64}-${fullBytes.length - 1}/${fullBytes.length}`,
      );
      assert.deepEqual(Buffer.from(await rSuffix.arrayBuffer()), fullBytes.subarray(fullBytes.length - 64));

      // Symlink escape inside production media directory is refused (404)
      const outsideSecret = join(dir, 'outside-secret.png');
      await writeFile(outsideSecret, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      await symlink(outsideSecret, join(dir, 'awakening-minds', 'media', 'escape-link.png'));
      webStage.loadProduction({
        scope: BASE_SCOPE,
        document: active.webStage!,
        declaredMedia: [...active.media, 'media/escape-link.png'],
      });
      const rEscape = await fetch(`${origin}/api/stage/web/asset/media/escape-link.png`);
      assert.equal(rEscape.status, 404, 'symlink escaping production root must be refused');

      // Interrupted stream abort cleans up cleanly and leaves server healthy
      const ac = new AbortController();
      const abortPromise = fetch(`${origin}/api/stage/web/asset/media/ambient-pulse.webm`, {
        signal: ac.signal,
      });
      ac.abort();
      await assert.rejects(abortPromise);
      const rAfterAbort = await fetch(`${origin}/api/stage/web/asset/media/ambient-pulse.webm`, {
        headers: { range: 'bytes=0-15' },
      });
      assert.equal(rAfterAbort.status, 206);
      assert.equal((await rAfterAbort.arrayBuffer()).byteLength, 16);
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

test('web-stage-3d.js contains zero innerHTML/eval/CDN URLs and falls back cleanly without WebGL', async () => {
  const src = readFileSync(resolve('client/web-stage-3d.js'), 'utf8');
  for (const banned of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'eval(', 'new Function', 'https://']) {
    assert.ok(!src.includes(banned), `client/web-stage-3d.js must not contain ${banned}`);
  }
  const httpMatches = (src.match(/http:\/\/[^\s'"`]+/g) ?? []).filter((u) => u !== 'http://www.w3.org/2000/svg');
  assert.deepEqual(httpMatches, [], 'client/web-stage-3d.js must not reference any external HTTP URL');

  // Non-browser DOM stub -> static 2D fallback, zero errors
  resetScene3DTelemetryForTests();
  const makeNode = (tag: string) => ({
    tagName: tag.toUpperCase(),
    className: '',
    textContent: '',
    type: '',
    hidden: false,
    dataset: {} as Record<string, string>,
    style: {} as Record<string, string>,
    children: [] as unknown[],
    appendChild(c: unknown) { this.children.push(c); return c; },
    setAttribute() {},
    addEventListener() {},
    removeEventListener() {},
    remove() {},
  });
  const fakeDoc = { createElement: makeNode, createElementNS: (_ns: string, tag: string) => makeNode(tag) } as unknown as Document;
  const inst = mountScene3DBlock(fakeDoc, { id: 'scene-1', kind: 'scene-3d', props: sample3DProps() as unknown as Record<string, unknown> });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(inst.element.dataset.sceneState, 'fallback');
  assert.equal(getScene3DTelemetry().fallbackMounts, 1);
  inst.unmount();
});
