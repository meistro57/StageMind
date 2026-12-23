import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  LIVING_SCENE_KIND,
  LIVING_SCENE_LIFECYCLE_HOOKS,
  LIVING_SCENE_REGISTRY_VERSION,
  LIVING_SCENES_PACK_ID,
  LIVING_BIOLOGY_PACK_ID,
  LIVING_LAB_PACK_ID,
  LIVING_SCENE_PACK_IDS,
  listLivingScenePacks,
  MAX_LIVING_SCENE_BLOCKS_PER_PAGE,
  getLivingScene,
  listLivingScenes,
  livingSceneCatalog,
  resolveLivingScenePreset,
  validateLivingSceneBlockProps,
  validateLivingSceneLooks,
  LIVING_SCENE_TRANSITIONS,
  LIVING_LAB_TRANSITIONS,
} from '../server/living-scenes.ts';
import {
  WEB_STAGE_SCHEMA_VERSION,
  WEB_STAGE_PRESENTATION_MODES,
  createWebStageController,
  validateWebStageDocument,
  type LivingSceneBlockProps,
  type WebStageDocument,
} from '../server/web-stage.ts';
import { preflightProduction, resolveProductionAsset } from '../server/production.ts';
import { createShowControl, createShowToolRegistry } from '../server/show-tools.ts';
import {
  getLivingSceneTelemetry,
  listLivingSceneRendererIds,
  mountLivingSceneBlock,
  resetLivingSceneTelemetryForTests,
} from '../client/living-scenes.js';
import {
  LIVING_LAB_SCENE_IDS,
  LIVING_LAB_RENDERER,
  isLivingLabSceneId,
  rendererForSceneId,
} from '../client/living-worlds-renderers.js';
import { listLivingLabTransitionStyles, listLivingLabWorldFields, mountLivingLabBlock } from '../client/living-lab.js';
import { createWebStageRenderer } from '../client/web-stage.js';

const BASE_SCOPE = {
  productionId: 'living-worlds',
  productionRevision: 1,
  activationEpoch: 1,
  sessionGeneration: 1,
};
const SAFE = { stopped: false, muted: false, mode: 'slides' };

function livingProps(overrides: Record<string, unknown> = {}): LivingSceneBlockProps {
  const result = validateLivingSceneBlockProps(
    {
      sceneId: 'cosmic-gravity',
      title: 'Cosmic Gravity',
      illustrative: true,
      params: { density: 60, intensity: 75, gravity: 0.9, orbital: 0.55, trail: 40, colorA: 'violet', colorB: 'honey' },
      playback: { playing: true, speed: 1, maxFps: 30, seed: 7 },
      transition: { style: 'fade', durationMs: 280 },
      ...overrides,
    },
    'props',
  );
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.findings));
  if (!result.ok) throw new Error('fixture invalid');
  return result.props;
}

function docWithLivingScene(overrides: Partial<LivingSceneBlockProps> = {}): WebStageDocument {
  return {
    version: WEB_STAGE_SCHEMA_VERSION,
    theme: { preset: 'awakening-dusk', accent: 'gold' },
    initialPageId: 'cosmos',
    pages: [
      {
        id: 'cosmos',
        sceneId: 'cosmos',
        title: 'Cosmos',
        layout: 'split-feature',
        blocks: [
          {
            id: 'world-1',
            kind: 'living-scene',
            region: 'main',
            props: livingProps(overrides),
          },
        ],
      },
    ],
  };
}

test('Living Worlds registry is versioned, complete, portable and matches trusted client renderers', () => {
  assert.equal(LIVING_SCENE_REGISTRY_VERSION, 1);
  assert.equal(LIVING_SCENE_KIND, 'living-scene');
  const scenes = listLivingScenes();
  assert.ok(scenes.length >= 3);
  const allClientRendererIds = [...listLivingSceneRendererIds(), ...LIVING_LAB_SCENE_IDS].sort();
  assert.deepEqual(
    scenes.map((scene) => scene.id).sort(),
    allClientRendererIds,
    'server manifests and trusted client implementations must expose identical stable IDs',
  );
  for (const scene of scenes) {
    assert.equal(scene.registryVersion, 1);
    assert.ok((LIVING_SCENE_PACK_IDS as readonly string[]).includes(scene.pack));
    assert.ok(scene.label.length > 0);
    assert.ok(scene.description.length > 0);
    assert.equal(scene.provenance.illustrative, true);
    assert.match(scene.provenance.upstreamCommit ?? '', /^(93020bb|ec5a0ed5|b85b38a)/);
    assert.ok(scene.provenance.license.length > 0);
    assert.ok(scene.provenance.note.length > 0);
    for (const asset of scene.assets) {
      assert.match(asset, /^client\/fonts\/[a-z0-9.-]+\.woff2$/, 'scene assets must be local bundled fonts only');
    }
    if (scene.id !== 'particle-typography') assert.deepEqual([...scene.assets], []);
    assert.equal(scene.staticFallback.mode, 'static-frame');
    assert.equal(scene.staticFallback.reducedMotionInstant, true);
    for (const hook of LIVING_SCENE_LIFECYCLE_HOOKS) {
      assert.ok((scene.lifecycleHooks as readonly string[]).includes(hook), `${scene.id} must declare lifecycle hook ${hook}`);
    }
    if (isLivingLabSceneId(scene.id)) {
      // The faithful original-Lab port reasons over a larger persistent pool:
      // 6400 for the fields/typography packs and 3000 for the gravity burst.
      assert.ok([6400, 3000].includes(scene.budgets.maxParticles), `${scene.id} must declare a lab-budget particle pool`);
      assert.equal(scene.renderer, LIVING_LAB_RENDERER);
    } else {
      assert.ok(scene.budgets.maxParticles > 0 && scene.budgets.maxParticles <= 900);
    }
    assert.ok(scene.budgets.maxFps >= 15 && scene.budgets.maxFps <= 60);
    assert.equal(scene.budgets.maxBlocksPerPage, MAX_LIVING_SCENE_BLOCKS_PER_PAGE);
    assert.ok((scene.transitions.supported as readonly string[]).includes(scene.transitions.defaultStyle));
    for (const param of scene.parameters) {
      if (param.type === 'number') {
        assert.equal(typeof param.default, 'number');
        assert.ok(Number.isFinite(param.default as number));
        assert.ok((param.default as number) >= (param.min ?? -Infinity));
        assert.ok((param.default as number) <= (param.max ?? Infinity));
      } else if (param.type === 'boolean') {
        assert.equal(typeof param.default, 'boolean');
      } else {
        assert.ok((param.values ?? []).includes(String(param.default)));
      }
    }
    assert.ok(scene.presets.length >= (isLivingLabSceneId(scene.id) ? 1 : 2));
    for (const preset of scene.presets) {
      const keys = new Set(scene.parameters.map((param) => param.key));
      for (const key of Object.keys(preset.params)) assert.ok(keys.has(key), `${scene.id}/${preset.id} unknown param ${key}`);
      const resolved = resolveLivingScenePreset(scene.id, preset.id);
      assert.ok(resolved, `${scene.id}/${preset.id} must resolve`);
    }
  }
  assert.ok(scenes.length >= 10);
  assert.ok(scenes.some((scene) => scene.pack === LIVING_BIOLOGY_PACK_ID));
  assert.ok(scenes.filter((scene) => scene.pack === LIVING_LAB_PACK_ID).length === LIVING_LAB_SCENE_IDS.length);
  const packs = listLivingScenePacks();
  assert.equal(packs.length, 3);
  assert.deepEqual(
    packs.flatMap((pack) => pack.sceneIds).sort(),
    scenes.map((scene) => scene.id).sort(),
  );
  const catalog = livingSceneCatalog();
  assert.equal(catalog.registryVersion, 1);
  assert.equal(catalog.scenes.length, scenes.length);
  assert.equal(catalog.packs.length, 3);
  // Catalog copies are isolated from registry mutations.
  catalog.scenes[0].parameters[0].default = 999;
  assert.notEqual(getLivingScene('cosmic-gravity')!.parameters[0]!.default, 999);
});

test('living-scene parameter validation rejects unknown scenes, bounds, nonfinite values and injection', () => {
  const valid = validateLivingSceneBlockProps({ sceneId: 'emergent-network', preset: 'violet-mesh' }, 'props');
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.props.sceneId, 'emergent-network');
    assert.equal(valid.props.preset, 'violet-mesh');
    assert.equal(valid.props.params.colorA, 'violet');
    assert.equal(valid.props.params.linkRadius, 0.24);
    assert.equal(valid.props.illustrative, true);
    assert.equal(valid.props.playback.playing, true);
  }

  const cases: Array<[Record<string, unknown>, string]> = [
    [{ sceneId: 'not-a-scene' }, 'webstage.unknown_living_scene'],
    [{ sceneId: 'cosmic-gravity', params: { density: 101 } }, 'webstage.invalid_scene_params'],
    [{ sceneId: 'cosmic-gravity', params: { density: -1 } }, 'webstage.invalid_scene_params'],
    [{ sceneId: 'cosmic-gravity', params: { density: Number.NaN } }, 'webstage.invalid_scene_params'],
    [{ sceneId: 'cosmic-gravity', params: { density: Number.POSITIVE_INFINITY } }, 'webstage.invalid_scene_params'],
    [{ sceneId: 'cosmic-gravity', params: { density: '50' } }, 'webstage.invalid_scene_params'],
    [{ sceneId: 'cosmic-gravity', params: { gravity: 9 } }, 'webstage.invalid_scene_params'],
    [{ sceneId: 'cosmic-gravity', params: { unknown: 1 } }, 'webstage.invalid_scene_params'],
    [{ sceneId: 'cosmic-gravity', params: { colorA: '<script>alert(1)</script>' } }, 'webstage.invalid_scene_params'],
    [{ sceneId: 'cosmic-gravity', params: { colorA: 'https://evil.example/x' } }, 'webstage.invalid_scene_params'],
    [{ sceneId: 'cosmic-gravity', params: [] }, 'webstage.invalid_scene_params'],
    [{ sceneId: 'cosmic-gravity', preset: 'missing-preset' }, 'webstage.invalid_scene_params'],
    [{ sceneId: 'cosmic-gravity', playback: { speed: 10 } }, 'webstage.invalid_scene_params'],
    [{ sceneId: 'cosmic-gravity', playback: { maxFps: 60 } }, 'webstage.scene_budget'],
    [{ sceneId: 'cosmic-gravity', playback: { seed: -1 } }, 'webstage.invalid_scene_params'],
    [{ sceneId: 'cosmic-gravity', playback: { unknown: 1 } }, 'webstage.invalid_scene_params'],
    [{ sceneId: 'cosmic-gravity', transition: { style: 'explode' } }, 'webstage.invalid_scene_params'],
    [{ sceneId: 'cosmic-gravity', transition: { durationMs: 9999 } }, 'webstage.invalid_scene_params'],
    [{ sceneId: 'cosmic-gravity', background: 'url(https://evil.example/a.png)' }, 'webstage.invalid_scene_params'],
    [{ sceneId: 'cosmic-gravity', illustrative: false }, 'webstage.metrics_missing_source'],
  ];
  for (const [input, expectedCode] of cases) {
    const result = validateLivingSceneBlockProps(input, 'props');
    assert.equal(result.ok, false, `expected rejection for ${JSON.stringify(input)}`);
    if (!result.ok) {
      assert.ok(result.findings.some((finding) => finding.code === expectedCode), `${JSON.stringify(input)} -> ${JSON.stringify(result.findings)}`);
    }
  }
  const sourced = validateLivingSceneBlockProps(
    { sceneId: 'cosmic-gravity', illustrative: false, source: 'Original illustrative concept' },
    'props',
  );
  assert.equal(sourced.ok, true);
});

test('document validation enforces living-scene budget, registry membership and forbidden fields', () => {
  assert.equal(validateWebStageDocument(docWithLivingScene()).ok, true);

  // Forbidden keys and unknown fields remain fail-closed.
  for (const key of ['html', 'innerHTML', 'notes', 'onload', 'style']) {
    const doc = docWithLivingScene() as unknown as { pages: Array<{ blocks: Array<{ props: Record<string, unknown> }> }> };
    doc.pages[0]!.blocks[0]!.props[key] = 'injected';
    const result = validateWebStageDocument(doc);
    assert.equal(result.ok, false, `forbidden prop ${key} must be refused`);
  }
  const unknownScene = docWithLivingScene() as unknown as { pages: Array<{ blocks: Array<{ props: Record<string, unknown> }> }> };
  unknownScene.pages[0]!.blocks[0]!.props.sceneId = 'evil-scene';
  const rejected = validateWebStageDocument(unknownScene);
  assert.equal(rejected.ok, false);
  if (!rejected.ok) assert.ok(rejected.findings.some((finding) => finding.code === 'webstage.unknown_living_scene'));

  // Per-page living-scene block budget.
  const over = docWithLivingScene();
  for (let i = 2; i <= MAX_LIVING_SCENE_BLOCKS_PER_PAGE + 1; i += 1) {
    over.pages[0]!.blocks.push({ id: `world-${i}`, kind: 'living-scene', region: 'main', props: livingProps() });
  }
  const tooMany = validateWebStageDocument(over);
  assert.equal(tooMany.ok, false);
  if (!tooMany.ok) assert.ok(tooMany.findings.some((finding) => finding.code === 'webstage.scene_budget'));

  // Same static-validation rule covers client-facing three.js and SVG fields: remote URLs still rejected.
  const unsafe = docWithLivingScene() as unknown as { pages: Array<{ blocks: Array<{ props: Record<string, unknown> }> }> };
  unsafe.pages[0]!.blocks[0]!.props.params = { density: 50, colorA: 'data:image/png;base64,AAAA' };
  assert.equal(validateWebStageDocument(unsafe).ok, false);
});

test('transactions patch-scene, preview approval, undo, STOP and stale-generation fencing preserve authority', () => {
  const events: Array<{ reason?: string }> = [];
  const ctrl = createWebStageController({
    enabled: true,
    initialScope: BASE_SCOPE,
    onPublish: (event) => events.push({ reason: event.reason }),
  });
  ctrl.loadProduction({ scope: BASE_SCOPE, document: docWithLivingScene() });
  const initialRev = ctrl.publicState().webRevision;

  // Preview is default: private pending draft, audience unchanged.
  const staged = ctrl.applyAuthoringPatch(
    {
      transactionId: 'scene-patch-1',
      baseRevision: initialRev,
      scope: BASE_SCOPE,
      ops: [
        {
          op: 'patch-scene',
          pageId: 'cosmos',
          blockId: 'world-1',
          params: { gravity: 1.25, density: 70 },
          playback: { playing: false, seed: 9 },
          transition: { style: 'dissolve', durationMs: 400 },
        },
      ],
    },
    SAFE,
  );
  assert.equal(staged.ok, true, JSON.stringify(staged));
  assert.equal(ctrl.directorState().hasPending, true);
  assert.equal(ctrl.publicState().activePage!.blocks[0]!.kind, 'living-scene');
  const publicBefore = ctrl.publicState().activePage!.blocks[0]!.props as LivingSceneBlockProps;
  assert.equal(publicBefore.params.gravity, 0.9);
  assert.equal(publicBefore.playback.playing, true);

  // Invalid update leaves pending revision untouched (atomic rejection).
  const pendingRev = ctrl.directorState().pendingRevision!;
  const bad = ctrl.applyAuthoringPatch(
    {
      transactionId: 'scene-patch-bad',
      baseRevision: pendingRev,
      scope: BASE_SCOPE,
      ops: [{ op: 'patch-scene', pageId: 'cosmos', blockId: 'world-1', params: { gravity: 99 } }],
    },
    SAFE,
  );
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.ok((bad.findings ?? []).some((finding) => finding.code === 'webstage.invalid_scene_params'));
  assert.equal(ctrl.directorState().pendingRevision, pendingRev);

  // Preset change resets unspecified params to preset defaults.
  const presetStaged = ctrl.applyAuthoringPatch(
    {
      transactionId: 'scene-patch-preset',
      baseRevision: pendingRev,
      scope: BASE_SCOPE,
      ops: [{ op: 'patch-scene', pageId: 'cosmos', blockId: 'world-1', preset: 'amber-accretion' }],
    },
    SAFE,
  );
  assert.equal(presetStaged.ok, true, JSON.stringify(presetStaged));
  const pendingProps = ctrl.directorState().pendingDocument!.pages[0]!.blocks[0]!.props as LivingSceneBlockProps;
  assert.equal(pendingProps.preset, 'amber-accretion');
  assert.equal(pendingProps.params.gravity, 1.2);
  assert.equal(pendingProps.params.colorA, 'amber');

  // Exact revision approval publishes; stale revision is refused.
  const wrongRev = ctrl.approve(pendingRev, SAFE);
  assert.equal(wrongRev.ok, false);
  const approved = ctrl.approve(ctrl.directorState().pendingRevision!, SAFE);
  assert.equal(approved.ok, true);
  assert.equal(ctrl.directorState().hasPending, false);
  const pub = ctrl.publicState().activePage!.blocks[0]!.props as LivingSceneBlockProps;
  assert.equal(pub.params.gravity, 1.2);
  assert.equal(pub.params.colorA, 'amber');

  // Direct preview method always stages pending even when Direct mode is enabled.
  ctrl.setDirectMode(true);
  const previewRev = ctrl.directorState().approvedRevision;
  const preview = ctrl.applyPreviewTransaction(
    {
      transactionId: 'director-preview-1',
      baseRevision: previewRev,
      scope: BASE_SCOPE,
      ops: [{ op: 'patch-scene', pageId: 'cosmos', blockId: 'world-1', params: { density: 45 } }],
    },
    SAFE,
  );
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.equal(ctrl.directorState().hasPending, true, 'Director preview must remain pending even in Direct mode');
  assert.equal((ctrl.publicState().activePage!.blocks[0]!.props as LivingSceneBlockProps).params.density, 80);
  assert.equal(ctrl.reject().cleared, true);
  ctrl.setDirectMode(false);

  // STOP blocks mutations and approval until clear.
  ctrl.applyAuthoringPatch(
    { transactionId: 'scene-stop-draft', baseRevision: ctrl.publicState().webRevision, scope: BASE_SCOPE, ops: [{ op: 'patch-scene', pageId: 'cosmos', blockId: 'world-1', params: { density: 30 } }] },
    SAFE,
  );
  const stop = { stopped: true, muted: true, mode: 'blackout' };
  assert.equal(ctrl.applyAuthoringPatch({ transactionId: 'scene-stop-test', baseRevision: ctrl.directorState().pendingRevision, scope: BASE_SCOPE, ops: [{ op: 'navigate', pageId: 'cosmos' }] }, stop).ok, false);
  assert.equal(ctrl.approve(ctrl.directorState().pendingRevision!, stop).ok, false);
  ctrl.reject();

  // Session generation fence rejects stale scopes.
  const staleScope = { ...BASE_SCOPE, sessionGeneration: 99 };
  const stale = ctrl.applyAuthoringPatch(
    { transactionId: 'scene-stale', baseRevision: ctrl.publicState().webRevision, scope: staleScope, ops: [{ op: 'navigate', pageId: 'cosmos' }] },
    SAFE,
  );
  assert.equal(stale.ok, false);
  if (!stale.ok) assert.equal(stale.code, 'stale_scope');

  // Undo restores the earlier approved scene parameters.
  assert.equal(ctrl.undo(SAFE).ok, true);
  assert.equal((ctrl.publicState().activePage!.blocks[0]!.props as LivingSceneBlockProps).params.gravity, 0.9);
});

test('typed AI capabilities discover the scene catalog and patch bounded parameters with governance', () => {
  const ctrl = createWebStageController({ enabled: true, initialScope: BASE_SCOPE });
  ctrl.loadProduction({ scope: BASE_SCOPE, document: docWithLivingScene() });
  const registry = createShowToolRegistry();
  const grant = registry.issueGrant({
    sessionGeneration: BASE_SCOPE.sessionGeneration,
    productionId: BASE_SCOPE.productionId,
    productionRevision: BASE_SCOPE.productionRevision,
    activationEpoch: BASE_SCOPE.activationEpoch,
  });
  const deps = {
    enabled: true,
    state: { slide: 0, total: 1, title: 'T', body: 'B', mode: 'slides' as const, muted: false, stopped: false, revision: 1, canvas: null },
    deck: { slides: [{ title: 'T', body: 'B' }] },
    visuals: [],
    apply: () => ({ ok: true, status: 200, body: {} }),
    webStage: ctrl,
    liveSafety: SAFE,
  };

  const read = registry.dispatch({ grantId: grant.id, callId: 'disc-1', tool: 'read_web_stage', arguments: '{}', deps });
  assert.equal(read.ok, true);
  const caps = (read.result as { capabilities: Record<string, any> }).capabilities;
  assert.ok(caps.blockKinds.includes('living-scene'));
  assert.equal(caps.livingScenes.registryVersion, 1);
  const cosmic = caps.livingScenes.scenes.find((scene: { id: string }) => scene.id === 'cosmic-gravity');
  assert.ok(cosmic);
  assert.deepEqual(cosmic.parameters.gravity, [0.9, 0.2, 1.8]);
  assert.deepEqual(cosmic.parameters.colorA, ['violet', 'colors']);
  assert.ok(cosmic.presets.length >= 2);
  assert.equal(cosmic.provenance.illustrative, true);
  assert.doesNotMatch(JSON.stringify(read.result), /DIRECTOR-ONLY/);

  const patched = registry.dispatch({
    grantId: grant.id,
    callId: 'scene-ai-1',
    tool: 'web_stage_patch',
    arguments: JSON.stringify({
      baseRevision: ctrl.publicState().webRevision,
      requestId: 'req-living-1',
      ops: [
        {
          op: 'patch-scene',
          pageId: 'cosmos',
          blockId: 'world-1',
          params: { orbital: 0.8, density: 55 },
          playback: { speed: 1.4, maxFps: 24 },
          transition: { style: 'crossfade', durationMs: 300 },
        },
      ],
    }),
    deps,
  });
  assert.equal(patched.ok, true, JSON.stringify(patched));
  assert.equal((patched.result as { approvalRequired: boolean }).approvalRequired, true);
  assert.equal(ctrl.directorState().hasPending, true);

  // Reject hostile/out-of-range/injection attempts before any pending change.
  const before = ctrl.directorState().pendingRevision;
  for (const badParams of [
    { density: 1000 },
    { density: Number.MAX_VALUE },
    { density: '55; <script>alert(1)</script>' },
    { colorA: 'javascript:alert(1)' },
    { gravity: 1e309 },
  ]) {
    const refused = registry.dispatch({
      grantId: grant.id,
      callId: `scene-ai-bad-${JSON.stringify(badParams)}`,
      tool: 'web_stage_patch',
      arguments: JSON.stringify({
        baseRevision: ctrl.directorState().pendingRevision,
        requestId: `req-bad-${Math.random().toString(36).slice(2)}`,
        ops: [{ op: 'patch-scene', pageId: 'cosmos', blockId: 'world-1', params: badParams }],
      }),
      deps,
    });
    assert.equal(refused.ok, false, `hostile params must be refused: ${JSON.stringify(badParams)}`);
  }
  assert.equal(ctrl.directorState().pendingRevision, before, 'rejected AI patches must not mutate pending draft');

  // Unknown block / wrong kind refused by patch-scene.
  const wrongKind = registry.dispatch({
    grantId: grant.id,
    callId: 'scene-ai-wrong-kind',
    tool: 'web_stage_patch',
    arguments: JSON.stringify({
      baseRevision: ctrl.directorState().pendingRevision,
      requestId: 'req-wrong-kind',
      ops: [{ op: 'patch-scene', pageId: 'cosmos', blockId: 'not-a-block', params: { density: 50 } }],
    }),
    deps,
  });
  assert.equal(wrongKind.ok, false);
});

test('cosmos-to-consciousness demonstration cartridge preflights with eleven cinematic worlds and director-only notes', async () => {
  const root = resolve('examples/web-stage/cosmos-to-consciousness');
  const raw = JSON.parse(await readFile(join(root, 'production.json'), 'utf8')) as {
    id: string;
    title: string;
    scenes: Array<{ id: string; title: string; notes: string }>;
    cues: Array<{ name: string; action: { verb: string; sceneId: string } }>;
    briefing: string;
    directorNotes: string;
    media: string[];
    references: string[];
  };
  assert.equal(raw.id, 'cosmos-to-consciousness');
  assert.equal(raw.title, 'From Cosmos to Consciousness');
  assert.equal(raw.scenes.length, 11);
  assert.equal(raw.cues.length, 11);
  assert.deepEqual(raw.media, []);
  assert.deepEqual(raw.references, []);
  assert.match(raw.briefing, /DIRECTOR-ONLY/);
  assert.match(raw.briefing, /exploratory metaphors/i);
  assert.match(raw.directorNotes, /discussion prompt/i);
  assert.match(raw.directorNotes, /not a calibrated|illustrative|exploratory/i);
  for (const scene of raw.scenes) assert.match(scene.notes, /DIRECTOR-ONLY/);
  const expectedTitles = [
    'The Quiet Universe',
    'Gravity and Formation',
    'Emergent Connections',
    'Resonance',
    'The Living Network',
    'Mycelium',
    'The Cellular Boundary',
    'Microscopic Life',
    'The Emergence of Questions',
    'CURIOSITY',
    'Return to the Cosmos',
  ];
  assert.deepEqual(raw.scenes.map((scene) => scene.title.replace(/^\d+ · /, '')), expectedTitles);
  const result = await preflightProduction(raw, root, {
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
  assert.equal(result.ok, true, JSON.stringify(result.findings));
  const doc = result.production!.webStage!;
  assert.equal(doc.pages.length, 11);
  assert.equal(doc.initialPageId, 'quiet-universe');
  const presentations = doc.pages.map((page) => page.presentation?.mode ?? 'showcase');
  assert.ok(presentations.includes('cinematic'));
  assert.ok(presentations.includes('overlay'));
  assert.equal(presentations[0], 'cinematic');
  assert.equal(presentations[10], 'cinematic');
  for (const page of doc.pages) {
    const living = page.blocks.filter((block) => block.kind === 'living-scene');
    assert.equal(living.length, 1, `${page.id} must carry one reusable living-scene component`);
    const props = living[0]!.props as LivingSceneBlockProps;
    assert.equal(props.illustrative, true);
    assert.ok(props.transition.durationMs >= 1200, `${page.id} should use a cinematic transition duration`);
    assert.ok(['ease', 'attract', 'gather', 'expand', 'vortex', 'converge', 'dissolve', 'fade'].includes(props.transition.style));
    assert.ok(getLivingScene(props.sceneId));
    assert.equal(props.control, undefined, 'cartridge must not ship transient playback control commands');
  }
  // The journey reuses the same trusted scene IDs as the legacy showcase cartridge.
  const usedIds = new Set(
    doc.pages.flatMap((page) =>
      page.blocks
        .filter((block) => block.kind === 'living-scene')
        .map((block) => (block.props as LivingSceneBlockProps).sceneId),
    ),
  );
  for (const id of ['cosmic-gravity', 'emergent-network', 'resonance-field', 'mycelium', 'cellular-membrane', 'microbial-world', 'particle-typography']) {
    assert.ok(usedIds.has(id), `journey must reuse trusted scene ${id}`);
  }
  // Speaker notes and director briefing never enter the declarative Web Stage document.
  assert.doesNotMatch(JSON.stringify(doc), /DIRECTOR-ONLY|discussion prompt/i);
  // No automatic narration, microphone or provider configuration is present
  // in the webStage plan; the briefing explicitly notes none is configured.
  assert.doesNotMatch(JSON.stringify(doc), /narration|microphone|openai|api_key/i);
  assert.match(raw.briefing, /no automatic narration/i);
});

test('Living Worlds example cartridge passes preflight and reuses the same component in multiple cues', async () => {
  const root = resolve('examples/web-stage/living-worlds');
  const raw = JSON.parse(await readFile(join(root, 'production.json'), 'utf8')) as unknown;
  const result = await preflightProduction(raw, root, {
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
  assert.equal(result.ok, true, JSON.stringify(result.findings));
  const doc = result.production!.webStage!;
  assert.equal(doc.pages.length, 4);
  const livingBlocks = doc.pages.flatMap((page) => page.blocks.filter((block) => block.kind === 'living-scene'));
  assert.equal(livingBlocks.length, 5);
  const sceneIds = livingBlocks.map((block) => (block.kind === 'living-scene' ? block.props.sceneId : ''));
  assert.ok(sceneIds.includes('cosmic-gravity'));
  assert.ok(sceneIds.includes('emergent-network'));
  assert.ok(sceneIds.includes('resonance-field'));
  // Same scene ID is used by two different cues with different presets.
  const cosmicBlocks = livingBlocks.filter((block) => block.kind === 'living-scene' && block.props.sceneId === 'cosmic-gravity');
  assert.equal(cosmicBlocks.length, 2);
  assert.notEqual(
    cosmicBlocks[0]!.kind === 'living-scene' ? cosmicBlocks[0]!.props.preset : '',
    cosmicBlocks[1]!.kind === 'living-scene' ? cosmicBlocks[1]!.props.preset : '',
  );
  // Two cues (network and duet) reuse the same library component in one cartridge.
  const networkPages = doc.pages.filter((page) => page.blocks.some((block) => block.kind === 'living-scene' && block.props.sceneId === 'emergent-network'));
  assert.equal(networkPages.length, 2);
  // No private director material in the validated webStage document.
  assert.doesNotMatch(JSON.stringify(doc), /DIRECTOR-ONLY/);
});


test('slice 2 cinematic transition styles and bounded slow durations validate', () => {
  for (const style of ['ease', 'attract', 'gather', 'expand', 'vortex', 'converge', 'dissolve']) {
    assert.ok((LIVING_SCENE_TRANSITIONS as readonly string[]).includes(style), `transition ${style} must be supported`);
    const checked = validateLivingSceneBlockProps(
      { sceneId: 'cosmic-gravity', transition: { style, durationMs: 4200 } },
      'props',
    );
    assert.equal(checked.ok, true, `${style}: ${checked.ok ? '' : JSON.stringify(checked.findings)}`);
    if (checked.ok) assert.deepEqual(checked.props.transition, { style, durationMs: 4200 });
  }
  const tooLong = validateLivingSceneBlockProps({ sceneId: 'cosmic-gravity', transition: { durationMs: 8001 } }, 'props');
  assert.equal(tooLong.ok, false);
  const legacyDefault = validateLivingSceneBlockProps({ sceneId: 'cosmic-gravity' }, 'props');
  assert.equal(legacyDefault.ok, true);
  if (legacyDefault.ok) assert.deepEqual(legacyDefault.props.transition, { style: 'fade', durationMs: 280 });
});

test('cinematic presentation page spec validates, stages via pending approval and rejects injection', () => {
  assert.deepEqual([...WEB_STAGE_PRESENTATION_MODES], ['showcase', 'cinematic', 'overlay']);
  const withPresentation = () => {
    const doc = docWithLivingScene();
    doc.pages[0]!.presentation = {
      mode: 'cinematic',
      title: 'The Quiet Universe',
      subtitle: 'An illustrative particle field',
      caption: 'Illustrative simulation',
      appearance: 'rise',
      durationMs: 4000,
      fadeMs: 800,
      dismissible: true,
    };
    return doc;
  };
  const valid = validateWebStageDocument(withPresentation());
  assert.equal(valid.ok, true, valid.ok ? '' : JSON.stringify(valid.findings));
  if (valid.ok) {
    assert.equal(valid.document.pages[0]!.presentation?.mode, 'cinematic');
    assert.equal(valid.document.pages[0]!.presentation?.durationMs, 4000);
    assert.equal(valid.document.pages[0]!.presentation?.dismissible, true);
  }
  for (const bad of [
    { mode: 'fullscreen-blur' },
    { mode: 'cinematic', title: 'x'.repeat(121) },
    { mode: 'cinematic', durationMs: -1 },
    { mode: 'cinematic', fadeMs: 9999 },
    { mode: 'cinematic', appearance: 'explode' },
    { mode: 'cinematic', style: 'injected' },
    { mode: 'cinematic', html: '<b>x</b>' },
    { mode: 'cinematic', dismissible: 'yes' },
  ]) {
    const doc = docWithLivingScene();
    (doc.pages[0] as unknown as { presentation: unknown }).presentation = bad;
    const rejected = validateWebStageDocument(doc);
    assert.equal(rejected.ok, false, `expected rejection for ${JSON.stringify(bad)}`);
  }

  const ctrl = createWebStageController({ enabled: true, initialScope: BASE_SCOPE });
  ctrl.loadProduction({ scope: BASE_SCOPE, document: docWithLivingScene() });
  const staged = ctrl.applyAuthoringPatch(
    {
      transactionId: 'presentation-stage-1',
      baseRevision: ctrl.publicState().webRevision,
      scope: BASE_SCOPE,
      ops: [
        {
          op: 'set-presentation',
          pageId: 'cosmos',
          presentation: { mode: 'cinematic', title: 'Cosmos', subtitle: 'Cinematic', durationMs: 5000, dismissible: true },
        },
      ],
    },
    SAFE,
  );
  assert.equal(staged.ok, true, JSON.stringify(staged));
  assert.equal(ctrl.publicState().activePage!.presentation, undefined, 'pending presentation must not leak to audience');
  assert.equal(ctrl.directorState().pendingDocument!.pages[0]!.presentation?.mode, 'cinematic');
  const approved = ctrl.approve(ctrl.directorState().pendingRevision!, SAFE);
  assert.equal(approved.ok, true);
  assert.equal(ctrl.publicState().activePage!.presentation?.mode, 'cinematic');

  const refused = ctrl.applyAuthoringPatch(
    {
      transactionId: 'presentation-bad-1',
      baseRevision: ctrl.directorState().approvedRevision,
      scope: BASE_SCOPE,
      ops: [{ op: 'set-presentation', pageId: 'cosmos', presentation: { mode: 'evil' as never } }],
    },
    SAFE,
  );
  assert.equal(refused.ok, false);
});

test('simulated offline AI co-presenter discovers and manipulates Living Worlds within approval and safety fences', () => {
  const ctrl = createWebStageController({ enabled: true, initialScope: BASE_SCOPE });
  ctrl.loadProduction({ scope: BASE_SCOPE, document: docWithLivingScene() });
  const registry = createShowToolRegistry();
  const grant = registry.issueGrant({
    sessionGeneration: BASE_SCOPE.sessionGeneration,
    productionId: BASE_SCOPE.productionId,
    productionRevision: BASE_SCOPE.productionRevision,
    activationEpoch: BASE_SCOPE.activationEpoch,
  });
  const deps = {
    enabled: true,
    state: { slide: 0, total: 1, title: 'T', body: 'B', mode: 'slides' as const, muted: false, stopped: false, revision: 1, canvas: null },
    deck: { slides: [{ title: 'T', body: 'B' }] },
    visuals: [],
    apply: () => ({ ok: true, status: 200, body: {} }),
    webStage: ctrl,
    liveSafety: SAFE,
  };
  const baseRevision = () => ctrl.directorState().pendingRevision ?? ctrl.publicState().webRevision;
  let callCounter = 0;
  const simulateToolCall = (intent: string, ops: unknown[], extraDeps = deps) => {
    callCounter += 1;
    const callId = `sim-${callCounter}`;
    const result = registry.dispatch({
      grantId: grant.id,
      callId,
      tool: 'web_stage_patch',
      arguments: JSON.stringify({
        baseRevision: baseRevision(),
        requestId: `sim-req-${callCounter}`,
        ops,
      }),
      deps: extraDeps,
    });
    return { intent, callId, result };
  };

  const discovered = registry.dispatch({ grantId: grant.id, callId: 'sim-discover', tool: 'read_web_stage', arguments: '{}', deps });
  assert.equal(discovered.ok, true);
  assert.ok(!discovered.truncated, 'compact discovery must fit the tool output budget');
  const caps = (discovered.result as { capabilities: Record<string, any> }).capabilities;
  assert.deepEqual(caps.presentationModes, ['showcase', 'cinematic', 'overlay']);
  assert.deepEqual(caps.livingScenes.transitions, ['fade', 'dissolve', 'crossfade', 'none', 'ease', 'attract', 'gather', 'expand', 'vortex', 'converge']);
  assert.deepEqual(caps.livingScenes.transitionDurationMs, [0, 8000]);
  const catalogIds = caps.livingScenes.scenes.map((scene: { id: string }) => scene.id);
  for (const id of ['cosmic-gravity', 'emergent-network', 'resonance-field', 'mycelium', 'cellular-membrane', 'microbial-world', 'particle-typography']) {
    assert.ok(catalogIds.includes(id), `AI discovery must include ${id}`);
  }

  const steps = [
    simulateToolCall('Slow everything down.', [{ op: 'patch-scene', pageId: 'cosmos', blockId: 'world-1', playback: { speed: 0.4 } }]),
    simulateToolCall('Turn those stars into a neural network.', [
      {
        op: 'patch-scene',
        pageId: 'cosmos',
        blockId: 'world-1',
        sceneId: 'emergent-network',
        preset: 'golden-web',
        transition: { style: 'vortex', durationMs: 4200 },
      },
    ]),
    simulateToolCall('Take us inside a living cell.', [
      { op: 'patch-scene', pageId: 'cosmos', blockId: 'world-1', sceneId: 'cellular-membrane', preset: 'resting-cell' },
    ]),
    simulateToolCall('Make the membrane more permeable.', [
      { op: 'patch-scene', pageId: 'cosmos', blockId: 'world-1', params: { permeability: 82 } },
    ]),
    simulateToolCall('Form the word CURIOSITY from those particles.', [
      {
        op: 'patch-scene',
        pageId: 'cosmos',
        blockId: 'world-1',
        sceneId: 'particle-typography',
        params: { phrase: 'CURIOSITY', formation: 94 },
      },
    ]),
    simulateToolCall('Pause the environment.', [{ op: 'patch-scene', pageId: 'cosmos', blockId: 'world-1', action: 'pause' }]),
    simulateToolCall('Resume the environment.', [{ op: 'patch-scene', pageId: 'cosmos', blockId: 'world-1', action: 'resume' }]),
    simulateToolCall('Advance one visual step.', [{ op: 'patch-scene', pageId: 'cosmos', blockId: 'world-1', action: 'step', stepSeconds: 0.05 }]),
    simulateToolCall('Replay the environment.', [{ op: 'patch-scene', pageId: 'cosmos', blockId: 'world-1', action: 'replay' }]),
    simulateToolCall('Reset the environment.', [{ op: 'patch-scene', pageId: 'cosmos', blockId: 'world-1', action: 'reset' }]),
    simulateToolCall('Enter cinematic presentation mode.', [
      {
        op: 'set-presentation',
        pageId: 'cosmos',
        presentation: {
          mode: 'cinematic',
          title: 'CURIOSITY',
          subtitle: 'An illustrative particle meditation',
          appearance: 'rise',
          durationMs: 6000,
          fadeMs: 700,
          dismissible: true,
        },
      },
    ]),
    simulateToolCall('Return us to the presentation.', [
      { op: 'set-presentation', pageId: 'cosmos', presentation: { mode: 'showcase' } },
    ]),
  ];
  for (const step of steps) {
    assert.equal(step.result.ok, true, `${step.intent} refused: ${JSON.stringify(step.result)}`);
    assert.equal((step.result.result as { approvalRequired: boolean }).approvalRequired, true, `${step.intent} must require approval`);
  }
  // Audience stays on the approved cosmic scene until exact-revision approval.
  assert.equal((ctrl.publicState().activePage!.blocks[0]!.props as LivingSceneBlockProps).sceneId, 'cosmic-gravity');
  assert.equal(ctrl.publicState().activePage!.presentation, undefined);

  const pending = ctrl.directorState().pendingDocument!;
  const pendingProps = pending.pages[0]!.blocks[0]!.props as LivingSceneBlockProps;
  assert.equal(pendingProps.sceneId, 'particle-typography');
  assert.equal(pendingProps.params.phrase, 'CURIOSITY');
  assert.equal(pendingProps.params.formation, 94);
  assert.equal(pendingProps.playback.speed, 0.4);
  assert.equal(pendingProps.control?.verb, 'reset');
  assert.ok((pendingProps.control?.sequence ?? 0) >= 3);
  assert.equal(pending.pages[0]!.presentation?.mode, 'showcase');

  // Hostile, stale, unauthorized and STOP cases are refused without mutating pending.
  const frozenPending = ctrl.directorState().pendingRevision;
  const badCalls = [
    simulateToolCall('Unknown scene', [{ op: 'patch-scene', pageId: 'cosmos', blockId: 'world-1', sceneId: 'evil-world' }]),
    simulateToolCall('Out of range', [{ op: 'patch-scene', pageId: 'cosmos', blockId: 'world-1', params: { permeability: 900 } }]),
    simulateToolCall('Injection', [{ op: 'patch-scene', pageId: 'cosmos', blockId: 'world-1', params: { phrase: '<script>x</script>' } }]),
  ];
  assert.equal(badCalls[0]!.result.ok, false);
  assert.equal(badCalls[1]!.result.ok, false);
  assert.equal(badCalls[2]!.result.ok, false);
  const staleBase = registry.dispatch({
    grantId: grant.id,
    callId: 'sim-stale',
    tool: 'web_stage_patch',
    arguments: JSON.stringify({ baseRevision: 0, requestId: 'sim-stale-req', ops: [{ op: 'set-presentation', pageId: 'cosmos', presentation: { mode: 'showcase' } }] }),
    deps,
  });
  assert.equal(staleBase.ok, false);
  const stopDeps = { ...deps, liveSafety: { stopped: true, muted: true, mode: 'blackout' } };
  const stoppedCall = registry.dispatch({
    grantId: grant.id,
    callId: 'sim-stop',
    tool: 'web_stage_patch',
    arguments: JSON.stringify({ baseRevision: baseRevision(), requestId: 'sim-stop-req', ops: [{ op: 'set-presentation', pageId: 'cosmos', presentation: { mode: 'showcase' } }] }),
    deps: stopDeps,
  });
  assert.equal(stoppedCall.ok, false);
  assert.equal(ctrl.directorState().pendingRevision, frozenPending, 'refused calls must not mutate pending draft');

  const limitedRegistry = createShowToolRegistry();
  const limitedGrant = limitedRegistry.issueGrant({
    sessionGeneration: BASE_SCOPE.sessionGeneration,
    productionId: BASE_SCOPE.productionId,
    productionRevision: BASE_SCOPE.productionRevision,
    activationEpoch: BASE_SCOPE.activationEpoch,
    allowedTools: ['read_web_stage'],
  });
  const unauthorized = limitedRegistry.dispatch({
    grantId: limitedGrant.id,
    callId: 'sim-unauth',
    tool: 'web_stage_patch',
    arguments: JSON.stringify({ baseRevision: baseRevision(), requestId: 'sim-unauth-req', ops: [] }),
    deps,
  });
  assert.equal(unauthorized.ok, false);

  // Replay of an already seen tool call is refused.
  const replay = registry.dispatch({
    grantId: grant.id,
    callId: 'sim-1',
    tool: 'web_stage_patch',
    arguments: JSON.stringify({ baseRevision: baseRevision(), requestId: 'sim-replay-req', ops: [] }),
    deps,
  });
  assert.equal(replay.ok, false);

  // Exact-revision approval publishes the final state.
  assert.equal(ctrl.approve(ctrl.directorState().pendingRevision!, SAFE).ok, true);
  const live = ctrl.publicState().activePage!;
  const liveProps = live.blocks[0]!.props as LivingSceneBlockProps;
  assert.equal(liveProps.sceneId, 'particle-typography');
  assert.equal(liveProps.params.phrase, 'CURIOSITY');
  assert.equal(live.presentation?.mode, 'showcase');
});

function makeFakeDom(options: { canvasContext?: boolean } = {}) {
  const listeners = new Map<string, Set<unknown>>();
  const rafQueue = new Map<number, (now: number) => void>();
  let rafId = 1;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalCompositeOperation: 'source-over',
    globalAlpha: 1,
    clearRect() {},
    fillRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    stroke() {},
    fill() {},
    save() {},
    restore() {},
    createRadialGradient() {
      return { addColorStop() {} };
    },
  };
  const makeNode = (tag: string): Record<string, unknown> => {
    const node: any = {
      tagName: String(tag).toUpperCase(),
      className: '',
      textContent: '',
      hidden: false,
      dataset: {},
      style: {
        props: new Map<string, string>(),
        setProperty(key: string, value: string) {
          this.props.set(key, String(value));
        },
        getPropertyValue(key: string) {
          return this.props.get(key) ?? '';
        },
      },
      children: [],
      parentNode: null,
      clientWidth: 640,
      clientHeight: 360,
      width: 0,
      height: 0,
      classList: {
        set: new Set<string>(),
        add(...names: string[]) {
          for (const name of names) this.set.add(name);
        },
        remove(...names: string[]) {
          for (const name of names) this.set.delete(name);
        },
        contains(name: string) {
          return this.set.has(name);
        },
      },
      appendChild(child: Record<string, unknown>) {
        node.children.push(child);
        child.parentNode = node;
        return child;
      },
      remove() {
        const parent = node.parentNode as Record<string, unknown> | null;
        if (parent && Array.isArray(parent.children)) {
          parent.children = parent.children.filter((entry) => entry !== node);
        }
        node.parentNode = null;
      },
      setAttribute(key: string, value: unknown) {
        (node.attrs ??= {}) as Record<string, unknown>;
        (node.attrs as Record<string, unknown>)[key] = String(value);
      },
      getAttribute(key: string) {
        return (node.attrs as Record<string, unknown> | undefined)?.[key] ?? null;
      },
      addEventListener(type: string, fn: unknown) {
        if (!listeners.has(`${tag}:${type}`)) listeners.set(`${tag}:${type}`, new Set());
        listeners.get(`${tag}:${type}`)!.add(fn);
      },
      removeEventListener(type: string, fn: unknown) {
        listeners.get(`${tag}:${type}`)?.delete(fn);
      },
      getBoundingClientRect() {
        return { width: 640, height: 360, left: 0, top: 0 };
      },
      removeEventListener2() {},
    };
    if (String(tag).toLowerCase() === 'canvas') {
      node.getContext = () => (options.canvasContext === false ? null : ctx);
      node.toDataURL = () => 'data:image/png;base64,AAAA';
    }
    return node;
  };
  const docListeners = new Map<string, Set<unknown>>();
  const fakeDoc: Record<string, unknown> = {
    hidden: false,
    defaultView: null as Record<string, unknown> | null,
    createElement: (tag: string) => makeNode(tag),
    addEventListener(type: string, fn: unknown) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: unknown) {
      docListeners.get(type)?.delete(fn);
    },
  };
  const win: Record<string, unknown> = {
    devicePixelRatio: 2,
    requestAnimationFrame(fn: (now: number) => void) {
      const id = rafId++;
      rafQueue.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id: number) {
      rafQueue.delete(id);
    },
    addEventListener(type: string, fn: unknown) {
      if (!listeners.has(`window:${type}`)) listeners.set(`window:${type}`, new Set());
      listeners.get(`window:${type}`)!.add(fn);
    },
    removeEventListener(type: string, fn: unknown) {
      listeners.get(`window:${type}`)?.delete(fn);
    },
    setTimeout(fn: () => void, ms: number) {
      const timer = setTimeout(fn, ms);
      timers.add(timer);
      return timer;
    },
    clearTimeout(timer: ReturnType<typeof setTimeout>) {
      timers.delete(timer);
      clearTimeout(timer);
    },
  };
  (fakeDoc as Record<string, unknown>).defaultView = win;
  return {
    doc: fakeDoc,
    makeNode,
    listeners,
    docListeners,
    rafQueue,
    timers,
    stepRaf(now: number) {
      const pending = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, fn] of pending) fn(now);
    },
  };
}

function blockForRender(props: LivingSceneBlockProps, id = 'world-1') {
  return { id, kind: 'living-scene' as const, region: 'main' as const, props };
}

test('client living-scene renderer reuses canvas and bounded pool, supports lifecycle and cleans up', () => {
  resetLivingSceneTelemetryForTests();
  const fake = makeFakeDom();
  const props = livingProps({ params: { density: 60, intensity: 75, gravity: 0.9, orbital: 0.55, trail: 40, colorA: 'violet', colorB: 'honey' } });
  const inst = mountLivingSceneBlock(fake.doc, blockForRender(props), { reducedMotion: false, suspended: false });
  assert.equal(inst.element.dataset.sceneId, 'cosmic-gravity');
  assert.equal(inst.element.dataset.blockKind, 'living-scene');
  const canvas = inst.element.children[1].children[0];
  assert.ok(canvas);
  assert.ok(Number(canvas.width) > 0 && Number(canvas.width) <= 1920);
  assert.ok(Number(canvas.height) > 0 && Number(canvas.height) <= 1080);
  let state = inst.state();
  assert.equal(state.particles, 540, 'density 60% of 900 max particles');
  assert.equal(state.running, true);
  assert.equal(getLivingSceneTelemetry().createdRenderers, 1);
  assert.equal(getLivingSceneTelemetry().activeRenderers, 1);

  const framesBefore = inst.state().frames;
  fake.stepRaf(1000);
  assert.ok(inst.state().frames > framesBefore);
  assert.equal(fake.rafQueue.size, 1, 'one RAF loop');

  // Same scene update preserves the exact canvas node and particle pool, and supports pause/resume.
  const updatedProps = livingProps({ params: { density: 60, intensity: 80, gravity: 1.1, orbital: 0.55, trail: 40, colorA: 'amber', colorB: 'wax' } });
  inst.update(blockForRender(updatedProps), { reducedMotion: false, suspended: false });
  assert.equal(inst.element.children[1].children[0], canvas, 'canvas node preserved across in-place updates');
  assert.ok(getLivingSceneTelemetry().inPlaceUpdates >= 1);
  inst.pause();
  assert.equal(inst.state().running, false);
  assert.equal(fake.rafQueue.size, 0);
  inst.resume({ reducedMotion: false, suspended: false });
  assert.equal(inst.state().running, true);

  // Reduced motion / static hold renders a deterministic frame and schedules no RAF loop.
  const staticProps = livingProps({ playback: { playing: false, speed: 1, maxFps: 30, seed: 7 } });
  inst.update(blockForRender(staticProps), { reducedMotion: true, suspended: false });
  state = inst.state();
  assert.equal(state.static, true);
  assert.equal(state.running, false);
  assert.equal(fake.rafQueue.size, 0);
  const staticFrameCount = state.frames;
  fake.stepRaf(2000);
  assert.equal(inst.state().frames, staticFrameCount);

  // Step and replay hooks are deterministic and bounded.
  inst.step(1 / 30);
  assert.ok(inst.state().frames > staticFrameCount);
  inst.replay();
  assert.equal(inst.state().time, 0);

  // Compatible scene switch reuses the canvas and pool; transition class is bounded/teardown-safe.
  const networkProps = livingProps({
    sceneId: 'emergent-network',
    title: 'Emergent Network',
    preset: 'violet-mesh',
    params: { density: 50, intensity: 70, linkRadius: 0.28, drift: 0.65, nodeSize: 1.2, glow: 60, colorA: 'honey', colorB: 'violet' },
  });
  inst.update(blockForRender(networkProps), { reducedMotion: false, suspended: false });
  assert.equal(inst.element.children[1].children[0], canvas, 'canvas reused across compatible worlds');
  assert.equal(inst.element.dataset.sceneId, 'emergent-network', 'in-place update refreshes the scene identity');
  assert.equal(inst.state().sceneId, 'emergent-network');
  assert.ok(inst.state().particles > 0);
  assert.ok(getLivingSceneTelemetry().preservedPools >= 1);
  inst.unmount();
  assert.equal(getLivingSceneTelemetry().activeRenderers, 0);
  assert.equal(getLivingSceneTelemetry().disposedRenderers, 1);
  assert.equal(fake.rafQueue.size, 0);
  assert.equal(canvas.width, 0);
  assert.equal(fake.docListeners.get('visibilitychange')?.size ?? 0, 0);
  for (const timer of fake.timers) clearTimeout(timer);
});

test('particle transformation engine morphs, interrupts and retargets without canvas recreation', () => {
  resetLivingSceneTelemetryForTests();
  const fake = makeFakeDom();
  const props = livingProps({ transition: { style: 'attract', durationMs: 1000 } });
  const inst = mountLivingSceneBlock(fake.doc, blockForRender(props), { reducedMotion: false, suspended: false });
  const canvas = inst.element.children[1].children[0];
  fake.stepRaf(1000);
  fake.stepRaf(1034);
  const network = livingProps({
    sceneId: 'emergent-network',
    title: 'Network',
    params: { density: 60, intensity: 75, linkRadius: 0.3, drift: 0.7, nodeSize: 1.2, glow: 65, colorA: 'honey', colorB: 'violet' },
    transition: { style: 'attract', durationMs: 1000 },
  });
  inst.update(blockForRender(network), { reducedMotion: false, suspended: false });
  assert.equal(inst.element.children[1].children[0], canvas, 'canvas must be reused across compatible scenes');
  let state = inst.state();
  assert.equal(state.transitioning, true, 'scene change must start a particle morph');
  assert.equal(state.transitionStyle, 'attract');
  assert.equal(state.particles, 288, 'network density 60% of 480');
  fake.stepRaf(1068);
  fake.stepRaf(1102);
  assert.ok(inst.state().transitionProgress > 0, 'transition must advance frames');
  // Interrupt mid-morph and retarget to another scene/style.
  const resonance = livingProps({
    sceneId: 'resonance-field',
    title: 'Resonance',
    params: { density: 60, intensity: 75, frequency: 1.6, damping: 0.4, separation: 0.32, waveAmp: 0.16, colorA: 'honey', colorB: 'lavender' },
    transition: { style: 'vortex', durationMs: 800 },
  });
  inst.update(blockForRender(resonance), { reducedMotion: false, suspended: false });
  state = inst.state();
  assert.equal(state.transitioning, true);
  assert.equal(state.transitionStyle, 'vortex');
  assert.ok(getLivingSceneTelemetry().transitionInterruptions >= 1, 'mid-transition retarget must be counted');
  assert.equal(inst.element.children[1].children[0], canvas);
  // Let the transition complete; no automatic page advance exists in the renderer.
  let now = 1102;
  for (let i = 0; i < 30; i += 1) {
    now += 34;
    fake.stepRaf(now);
  }
  state = inst.state();
  assert.equal(state.transitioning, false, 'bounded transition must complete');
  assert.equal(state.sceneId, 'resonance-field');
  assert.ok(getLivingSceneTelemetry().transitionCompletions >= 1);
  // Reduced motion during a morph resolves instantly to the deterministic frame.
  inst.update(blockForRender(network), { reducedMotion: false, suspended: false });
  assert.equal(inst.state().transitioning, true);
  inst.update(blockForRender(network), { reducedMotion: true, suspended: false });
  assert.equal(inst.state().transitioning, false);
  assert.equal(inst.state().running, false);
  inst.unmount();
  assert.equal(fake.rafQueue.size, 0);
  for (const timer of fake.timers) clearTimeout(timer);
});

test('multi-second particle morphs never use a long CSS fade to an empty background', () => {
  resetLivingSceneTelemetryForTests();
  const fake = makeFakeDom();
  const quiet = livingProps({
    params: { density: 40, intensity: 55, gravity: 0.5, orbital: 0.25, trail: 25, colorA: 'lavender', colorB: 'violet' },
    playback: { playing: true, speed: 0.8, maxFps: 30, seed: 3 },
    transition: { style: 'fade', durationMs: 1200 },
  });
  const inst = mountLivingSceneBlock(fake.doc, blockForRender(quiet), { reducedMotion: false, suspended: false });
  const frame = inst.element.children[1] as any;
  fake.stepRaf(1000);
  fake.stepRaf(1034);
  const emergent = livingProps({
    sceneId: 'emergent-network',
    title: 'Emergent Connections',
    params: { density: 100, intensity: 75, linkRadius: 0.3, drift: 0.7, nodeSize: 1.2, glow: 65, colorA: 'honey', colorB: 'violet' },
    playback: { playing: true, speed: 0.9, maxFps: 30, seed: 7 },
    transition: { style: 'attract', durationMs: 3800 },
  });
  inst.update(blockForRender(emergent), { reducedMotion: false, suspended: false });
  assert.equal(inst.state().transitioning, true);
  assert.equal(frame.style.getPropertyValue('--ws-living-transition-ms'), '360ms', 'CSS crossfade must stay brief while the particle engine owns the morph');
  assert.ok(frame.classList.contains('ws-living-enter'));
  const positions = inst.positions(inst.state().particles);
  assert.equal(inst.state().particles, 480, 'density grew from 360 to 480 particles');
  for (let i = 360; i < 480; i += 1) {
    const [x, y] = positions[i]!;
    assert.ok(x! > 0.05 && y! > 0.05, 'new particles must spawn on their target field, not at the origin');
  }
  let now = 1034;
  for (let i = 0; i < 160; i += 1) {
    now += 34;
    fake.stepRaf(now);
  }
  assert.equal(inst.state().transitioning, false, 'bounded transition must complete');
  assert.equal(inst.element.dataset.transitioning, undefined, 'transition marker must clear on completion');
  inst.unmount();
  assert.equal(fake.rafQueue.size, 0);
  for (const timer of fake.timers) clearTimeout(timer);
});

test('Director retains overlay title control while audience Hide title controls are removed', async () => {
  const directorHtml = await readFile('client/director.html', 'utf8');
  const directorJs = await readFile('client/director.js', 'utf8');
  const stageHtml = await readFile('client/stage.html', 'utf8');
  const livingCss = await readFile('client/living-worlds.css', 'utf8');
  assert.match(directorHtml, /id="ws-dir-scene-overlay-title"/, 'Director must keep the overlay title input');
  assert.doesNotMatch(directorHtml, /ws-dir-scene-overlay-dismissible|Allow overlay dismissal/);
  assert.doesNotMatch(directorJs, /ws-dir-scene-overlay-dismissible|presentation\.dismissible/);
  assert.doesNotMatch(stageHtml, /ws-pres-dismiss|Hide title/);
  assert.doesNotMatch(livingCss, /ws-pres-dismiss/);
});

test('biological Living Worlds pack declares bounded presets, provenance and deterministic client renderers', () => {
  const biological = ['mycelium', 'cellular-membrane', 'microbial-world', 'particle-typography'];
  for (const sceneId of biological) {
    const scene = getLivingScene(sceneId);
    assert.ok(scene, `${sceneId} must be registered`);
    assert.equal(scene!.pack, LIVING_BIOLOGY_PACK_ID);
    assert.equal(scene!.provenance.illustrative, true);
    assert.match(scene!.provenance.note, /Illustrative educational model/i);
    assert.ok(scene!.budgets.maxParticles <= 900);
    assert.ok(scene!.budgets.maxLinks <= 1800);
    for (const preset of scene!.presets) {
      const resolved = resolveLivingScenePreset(sceneId, preset.id);
      assert.ok(resolved, `${sceneId}/${preset.id} must resolve`);
      assert.ok((resolved!.density as number) <= 100);
    }
  }
  // Particle typography only accepts approved phrases and local bundled fonts.
  const typography = getLivingScene('particle-typography')!;
  assert.ok(typography.assets.some((asset) => asset.includes('fonts/') && asset.endsWith('.woff2')));
  const rejectedPhrase = validateLivingSceneBlockProps(
    { sceneId: 'particle-typography', params: { phrase: '<script>alert(1)</script>' } },
    'props',
  );
  assert.equal(rejectedPhrase.ok, false);
  const approvedPhrase = validateLivingSceneBlockProps(
    { sceneId: 'particle-typography', preset: 'curiosity' },
    'props',
  );
  assert.equal(approvedPhrase.ok, true);
  if (approvedPhrase.ok) {
    assert.equal(approvedPhrase.props.params.phrase, 'CURIOSITY');
    assert.equal(approvedPhrase.props.params.formation, 92);
  }
  // Injection / out-of-range controls on the biology pack are refused.
  for (const bad of [
    { sceneId: 'cellular-membrane', params: { permeability: 101 } },
    { sceneId: 'cellular-membrane', params: { permeability: 'https://evil.example' } },
    { sceneId: 'microbial-world', params: { swimSpeed: Number.NaN } },
    { sceneId: 'microbial-world', params: { division: -1 } },
    { sceneId: 'mycelium', params: { growthRate: 9 } },
    { sceneId: 'mycelium', params: { unknownControl: 1 } },
  ]) {
    const refused = validateLivingSceneBlockProps(bad, 'props');
    assert.equal(refused.ok, false, `expected refusal for ${JSON.stringify(bad)}`);
  }

  // Every biological scene mounts through the single trusted renderer with
  // bounded populations, renders frames and cleans up listeners/timers/RAF.
  for (const sceneId of biological) {
    resetLivingSceneTelemetryForTests();
    const fake = makeFakeDom();
    const scene = getLivingScene(sceneId)!;
    const preset = scene.presets[0]!;
    const resolved = resolveLivingScenePreset(sceneId, preset.id)!;
    const props = livingProps({
      sceneId,
      title: scene.label,
      preset: preset.id,
      params: resolved,
      playback: { playing: true, speed: 1, maxFps: 30, seed: 5 },
      transition: { style: 'dissolve', durationMs: 600 },
    });
    const inst = mountLivingSceneBlock(fake.doc, blockForRender(props), { reducedMotion: false, suspended: false });
    assert.equal(inst.element.dataset.sceneId, sceneId);
    const state = inst.state();
    assert.ok(state.particles > 0 && state.particles <= scene.budgets.maxParticles, `${sceneId} particles bounded`);
    assert.equal(state.width <= 1920 && state.height <= 1080, true);
    fake.stepRaf(1000);
    fake.stepRaf(1034);
    assert.ok(inst.state().frames >= 2);
    assert.ok(inst.state().links <= Math.max(1, scene.budgets.maxLinks), `${sceneId} links bounded`);
    inst.pause();
    assert.equal(inst.state().running, false);
    inst.resume({ reducedMotion: false, suspended: false });
    inst.step(1 / 30);
    inst.replay();
    assert.equal(inst.state().time, 0);
    inst.unmount();
    assert.equal(fake.rafQueue.size, 0);
    assert.equal(getLivingSceneTelemetry().activeRenderers, 0);
    for (const timer of fake.timers) clearTimeout(timer);
  }

  // Reduced motion determinism for particle typography (static frame, no RAF).
  const fakeA = makeFakeDom();
  const fakeB = makeFakeDom();
  const typoProps = livingProps({
    sceneId: 'particle-typography',
    title: 'Curiosity',
    preset: 'curiosity',
    params: resolveLivingScenePreset('particle-typography', 'curiosity')!,
    playback: { playing: true, speed: 1, maxFps: 30, seed: 3 },
  });
  const a = mountLivingSceneBlock(fakeA.doc, blockForRender(typoProps), { reducedMotion: true, suspended: false });
  const b = mountLivingSceneBlock(fakeB.doc, blockForRender(typoProps), { reducedMotion: true, suspended: false });
  assert.equal(a.state().static, true);
  assert.equal(a.state().running, false);
  assert.equal(a.state().frames, b.state().frames);
  assert.equal(a.state().time, 0);
  assert.equal(fakeA.rafQueue.size, 0);
  a.unmount();
  b.unmount();
  for (const timer of [...fakeA.timers, ...fakeB.timers]) clearTimeout(timer);
});

test('particle identity, position and colour continue across scene transformations and pause safely', () => {
  resetLivingSceneTelemetryForTests();
  const fake = makeFakeDom();
  const cosmic = livingProps({ transition: { style: 'attract', durationMs: 1200 } });
  const inst = mountLivingSceneBlock(fake.doc, blockForRender(cosmic), { reducedMotion: false, suspended: false });
  for (let i = 0; i < 8; i += 1) fake.stepRaf(1000 + i * 34);
  const before = inst.positions(12);
  assert.equal(before.length, 12);
  const network = livingProps({
    sceneId: 'emergent-network',
    title: 'Network',
    params: { density: 60, intensity: 75, linkRadius: 0.3, drift: 0.7, nodeSize: 1.2, glow: 65, colorA: 'honey', colorB: 'violet' },
    transition: { style: 'attract', durationMs: 1200 },
  });
  inst.update(blockForRender(network), { reducedMotion: false, suspended: false });
  const after = inst.positions(12);
  for (let i = 0; i < before.length; i += 1) {
    assert.ok(Math.abs(before[i]![0] - after[i]![0]) < 1e-5, `particle ${i} x must not teleport`);
    assert.ok(Math.abs(before[i]![1] - after[i]![1]) < 1e-5, `particle ${i} y must not teleport`);
    assert.equal(after[i]![2], before[i]![2], `particle ${i} colour identity continues`);
  }
  fake.stepRaf(1300);
  fake.stepRaf(1334);
  const mid = inst.positions(6);
  assert.ok(mid.some((p, i) => Math.abs(p[0] - after[i]![0]) > 1e-6 || Math.abs(p[1] - after[i]![1]) > 1e-6), 'morph must advance');
  // Pause during an active transformation suspends the loop and resumes the morph.
  inst.pause();
  const pausedFrames = inst.state().frames;
  fake.stepRaf(1400);
  assert.equal(inst.state().frames, pausedFrames);
  assert.equal(inst.state().transitioning, true);
  inst.resume({ reducedMotion: false, suspended: false });
  assert.equal(inst.state().running, true);
  inst.unmount();
  assert.equal(fake.rafQueue.size, 0);
  for (const timer of fake.timers) clearTimeout(timer);
});

test('client living-scene renderer degrades safely when Canvas 2D is unavailable', () => {
  resetLivingSceneTelemetryForTests();
  const fake = makeFakeDom({ canvasContext: false });
  const inst = mountLivingSceneBlock(fake.doc, blockForRender(livingProps()), { reducedMotion: false });
  const frame = inst.element.children[1];
  assert.ok(frame.children.some((child: Record<string, unknown>) => child.className === 'ws-living-fallback'));
  assert.equal(inst.element.dataset.sceneState, 'fallback');
  assert.equal(getLivingSceneTelemetry().fallbackMounts, 1);
  inst.unmount();
  assert.equal(getLivingSceneTelemetry().activeRenderers, 0);
});

test('client/living-scenes.js stays offline and free of executable injection primitives', () => {
  const src = readFileSync(resolve('client/living-scenes.js'), 'utf8');
  for (const banned of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'eval(', 'new Function', 'fetch(', 'XMLHttpRequest', 'WebSocket']) {
    assert.equal(src.includes(banned), false, `client/living-scenes.js must not contain ${banned}`);
  }
  const httpMatches = (src.match(/https?:\/\/[^\s'"`]+/g) ?? []).filter((u) => u === 'http://www.w3.org/2000/svg');
  assert.deepEqual(httpMatches, [], 'no external URLs');
});

test('the shipped Living Lab Parity Demo passes the same offline preflight as the production picker', async () => {
  const root = resolve('examples/web-stage/living-lab-parity');
  const raw = JSON.parse(await readFile(join(root, 'production.json'), 'utf8')) as unknown;
  const result = await preflightProduction(raw, root, {
    exists: async (file) => {
      const target = resolveProductionAsset(root, file);
      if (!target) return false;
      try { return (await stat(target)).isFile(); } catch { return false; }
    },
  }, { allowCustomCode: false });
  assert.equal(result.ok, true, JSON.stringify(result.findings));
  const pages = result.production!.webStage!.pages;
  assert.equal(pages.length, 4);
  const living = pages.flatMap((page) => page.blocks.filter((block) => block.kind === 'living-scene'));
  assert.equal(living.length, 4);
  assert.deepEqual(living.map((block) => block.kind === 'living-scene' ? block.props.transition.style : ''), [
    'living-morph', 'gravity-burst', 'star-dispersal', 'fractal-descent',
  ]);
});

test('the authentic Effects Lab showcase preflights with the original twelve-scene sequence', async () => {
  const root = resolve('examples/web-stage/effects-lab-authentic');
  const raw = JSON.parse(await readFile(join(root, 'production.json'), 'utf8')) as unknown;
  const result = await preflightProduction(raw, root, {
    exists: async (file) => {
      const target = resolveProductionAsset(root, file);
      if (!target) return false;
      try { return (await stat(target)).isFile(); } catch { return false; }
    },
  }, { allowCustomCode: false });
  assert.equal(result.ok, true, JSON.stringify(result.findings));
  const pages = result.production!.webStage!.pages;
  assert.equal(pages.length, 12, 'twelve-scene source sequence');
  const living = pages.flatMap((page) => page.blocks.filter((block) => block.kind === 'living-scene'));
  assert.equal(living.length, 12);
  // Every block binds a registry lab scene id, and the governing fields span the
  // source sequence including the specialised biology/black-hole/EM/cymatics fields.
  for (const block of living) {
    assert.ok(isLivingLabSceneId(block.props.sceneId), `block sceneId ${block.props.sceneId} must be a lab scene`);
  }
  const worlds = living
    .filter((block) => block.props.sceneId === 'lab-fields')
    .map((block) => block.props.params?.world)
    .filter((w) => typeof w === 'string');
  assert.deepEqual(worlds, [
    'stars', 'growth', 'blackhole', 'waves', 'cymatics', 'em', 'network',
    'mycelium', 'membrane', 'microbes',
  ], 'the showcase walks the source governing-field sequence');
  // The showcase demonstrates the full eleven-transition vocabulary.
  const styles = living.map((block) => block.props.transition?.style);
  assert.deepEqual(new Set(styles), new Set(listLivingLabTransitionStyles()));
  // A portable saved look travels inside the cartridge manifest.
  assert.equal(result.production!.webStage!.looks?.[0]?.name, 'Warm cymatics');
});

test('lab parity pack exposes its own 11-transition vocabulary (not the generic set)', () => {
  // The client renderer's eleven source transition names must be exactly what the
  // server validates against lab scenes; the generic fade/dissolve/vortex set must
  // NOT be accepted for a lab scene (regression for review blocker BLOCK-1).
  const client = [...listLivingLabTransitionStyles()].sort();
  const server = [...LIVING_LAB_TRANSITIONS].sort();
  assert.deepEqual(client, server, 'server LIVING_LAB_TRANSITIONS must mirror client TRANSITION_STYLES');
  assert.equal(client.length, 11, 'eleven canvas transitions');

  for (const scene of listLivingScenes().filter((s) => isLivingLabSceneId(s.id))) {
    assert.deepEqual(
      [...scene.transitions.supported].sort(),
      client,
      `${scene.id} must support the eleven source transition names`,
    );
    assert.equal(scene.transitions.defaultStyle, 'living-morph', `${scene.id} default transition is living-morph`);
    // Generic-only styles must be rejected for lab scenes.
    for (const generic of ['fade', 'dissolve', 'vortex', 'ease']) {
      const rejected = validateLivingSceneBlockProps({ sceneId: scene.id, transition: { style: generic } }, 'props');
      assert.equal(rejected.ok, false, `${scene.id} must reject generic transition "${generic}"`);
    }
    // The eleven source names must validate.
    for (const style of client) {
      const accepted = validateLivingSceneBlockProps({ sceneId: scene.id, transition: { style } }, 'props');
      assert.equal(accepted.ok, true, `${scene.id} must accept lab transition "${style}"`);
    }
  }
});

test('non-lab living scenes keep the generic transition vocabulary', () => {
  // Regression guard: the widened LivingSceneTransitionPolicy union must not leak
  // lab transition names into generic scenes.
  const core = getLivingScene('cosmic-gravity');
  assert.ok(core, 'cosmic-gravity exists');
  const rejectLabStyle = validateLivingSceneBlockProps(
    { sceneId: 'cosmic-gravity', transition: { style: 'honeycomb-bloom' } },
    'props',
  );
  assert.equal(rejectLabStyle.ok, false, 'generic scene must reject a lab-only transition');
});

// Regression for review blocker C1: the Director transition picker must be able to
// hold a lab transition. livingSceneCatalog() exposes lab transition labels and each
// scene carries its own `transitions.supported` (and defaultStyle), which is what
// populateSceneTransitions() reads to build the <select>.
test('catalog serves lab transition labels and per-scene supported vocabularies (C1)', () => {
  const catalog = livingSceneCatalog();
  const labScene = catalog.scenes.find((scene) => isLivingLabSceneId(scene.id));
  assert.ok(labScene, 'catalog must include a lab scene');

  // The catalog's transitionLabels map must include the lab names so the Director
  // picker renders human-readable options instead of raw ids.
  const labNames = [...labScene!.transitions.supported].sort();
  for (const name of labNames) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(catalog.transitionLabels, name),
      `catalog.transitionLabels must carry lab transition "${name}"`,
    );
  }

  // Every lab scene must declare its own supported vocabulary plus a defaultStyle
  // inside `transitions`, which populateSceneTransitions() now reads directly.
  for (const scene of catalog.scenes.filter((s) => isLivingLabSceneId(s.id))) {
    assert.deepEqual([...scene.transitions.supported].sort(), labNames, `${scene.id} supported vocab`);
    assert.equal(scene.transitions.defaultStyle, 'living-morph', `${scene.id} default style`);
  }
});

test('lab fields renderer restores the source specialized fields (no inert world fallback)', () => {
  // Regression for review blocker BLOCK-2, now asserted against the authentic
  // source dispatch: the three specialized particle fields (EM / cymatics /
  // blackhole) route to their own particle functions, the three biology fields
  // flow through bioField -> bioParticle, and the remaining governing fields keep
  // explicit targetPoint branches. Aurora and fractal are atmosphere fields
  // dispatched in drawAtmosphere, exactly as in the original source.
  const src = readFileSync(resolve('client/living-lab.js'), 'utf8');
  assert.equal(listLivingLabWorldFields().length, 15, 'fifteen governing fields');
  for (const world of ['em', 'cymatics', 'blackhole']) {
    assert.ok(src.includes(`field === '${world}'`), `targetPoint must dispatch "${world}"`);
  }
  assert.ok(src.includes("field === 'mycelium'"), 'bioParticle must branch mycelium');
  assert.ok(src.includes("field === 'membrane'"), 'bioParticle must branch membrane');
  assert.ok(src.includes("new Set(['mycelium', 'membrane', 'microbes'])"), 'BIO set must carry the three biology fields');
  for (const world of ['stars', 'growth', 'orbit', 'waves', 'network', 'glyph', 'fluid', 'fractal']) {
    assert.ok(src.includes(`field === '${world}'`), `targetPoint must branch "${world}"`);
  }
  assert.ok(src.includes("field === 'aurora'"), 'drawAtmosphere must branch aurora');
  assert.ok(src.includes("field === 'fractal'"), 'drawAtmosphere must branch fractal');
  for (const fn of ['drawEM', 'drawCymaticPlate', 'drawBlackHole', 'drawMycelium', 'drawMembrane', 'drawMicrobes']) {
    assert.ok(src.includes(`function ${fn}`), `must include the ${fn} biology drawing`);
  }
});

test('client lab step() honors paused and reduced-motion (regression for BLOCK-3)', () => {
  // Minimal canvas stub so the lab renderer's step() guard runs normally.
  const doc = makeMinimalLabDom();
  const props = { sceneId: 'lab-fields', world: 'stars', density: 50, atmo: 50, speed: 1, frequency: 180, continuity: true };

  const pausedInst = mountLivingLabBlock(doc, { props });
  pausedInst.pause();
  const before = JSON.stringify(pausedInst.positions(1));
  pausedInst.step(0.016);
  assert.equal(JSON.stringify(pausedInst.positions(1)), before, 'paused step must not advance particles');

  const reducedInst = mountLivingLabBlock(doc, { props });
  reducedInst.resume({ reducedMotion: true });
  const beforeReduced = JSON.stringify(reducedInst.positions(1));
  reducedInst.step(0.016);
  assert.equal(JSON.stringify(reducedInst.positions(1)), beforeReduced, 'reduced-motion step must not advance particles');

  const liveInst = mountLivingLabBlock(doc, { props });
  const beforeLive = JSON.stringify(liveInst.positions(1));
  liveInst.step(0.016);
  assert.notEqual(JSON.stringify(liveInst.positions(1)), beforeLive, 'un-paused step must advance particles');
});

test('every governing field, including the biology layer, steps without throwing', () => {
  // The authentic renderer routes em / cymatics / blackhole to their own particle
  // functions and mycelium / membrane / microbes through the biology drawing layer.
  // A minimal DOM stub exercises all fifteen fields (and the gravity art mode) so a
  // regression that references a missing Canvas 2D method surfaces immediately.
  const doc = makeMinimalLabDom();
  for (const world of listLivingLabWorldFields()) {
    const inst = mountLivingLabBlock(doc, { props: { sceneId: 'lab-fields', world, density: 100, atmo: 60, speed: 1, frequency: 180, continuity: true } });
    assert.doesNotThrow(() => {
      inst.step(0.016);
      inst.step(0.016);
    }, `world "${world}" must step`);
    assert.equal(inst.state().world, world);
  }
  // Gravity art mode (lab-gravity-burst) also steps without throwing.
  const gravity = mountLivingLabBlock(doc, { props: { sceneId: 'lab-gravity-burst', density: 100, intensity: 75 } });
  assert.doesNotThrow(() => {
    gravity.step(0.016);
    gravity.step(0.016);
  });
});


test('audience and Director styles stack all eight Effects Lab canvases as layers', () => {
  const css = readFileSync(resolve('client/living-worlds.css'), 'utf8');
  const stageHtml = readFileSync(resolve('client/stage.html'), 'utf8');
  const directorHtml = readFileSync(resolve('client/director.html'), 'utf8');
  assert.match(stageHtml, /href="\/living-worlds\.css"/, 'audience stage loads the production living-worlds stylesheet');
  const stackRule = css.match(/\.ws-block-living-lab \.ws-living-frame canvas\s*\{([^}]*)\}/s);
  assert.ok(stackRule, 'production audience CSS must target the lab canvas stack');
  assert.match(stackRule![1]!, /position:\s*absolute/);
  assert.match(stackRule![1]!, /inset:\s*0/);
  for (const layer of ['lab-chem', 'lab-atmosphere', 'lab-art', 'lab-bio', 'lab-universe', 'lab-horizon', 'lab-dust', 'lab-transition']) {
    assert.ok(css.includes(`.${layer}`), `production CSS must position ${layer}`);
  }
  assert.match(css, /\.lab-transition\s*\{[^}]*z-index:\s*5/s);
  assert.match(css, /\.lab-dust\s*\{[^}]*z-index:\s*4/s);
  assert.match(css, /\.lab-universe\s*\{[^}]*z-index:\s*1/s);
  assert.match(css, /\.ws-block-living-lab\[data-universe="true"\][^{]*\.lab-art[^{]*\{[^}]*display:\s*none/s);
  const previewRule = directorHtml.match(/\.ws-scene-live-preview \.ws-block-living-lab \.ws-living-frame canvas\s*\{([^}]*)\}/s);
  assert.ok(previewRule, 'Director private preview CSS must stack the lab canvases');
  assert.match(previewRule![1]!, /position:\s*absolute/);
  for (const layer of ['lab-chem', 'lab-atmosphere', 'lab-art', 'lab-bio', 'lab-universe', 'lab-horizon', 'lab-dust', 'lab-transition']) {
    assert.ok(directorHtml.includes(`.ws-scene-live-preview .ws-block-living-lab .ws-living-frame .${layer}`), `Director preview must position ${layer}`);
  }
});

test('Effects Lab update resolves the incoming transition style and duration before starting the transition', () => {
  const fake = makeFakeLabDom();
  const inst = mountLivingLabBlock(fake.doc, {
    props: {
      sceneId: 'lab-fields',
      world: 'stars',
      params: { world: 'stars', density: 20, quality: 'low', preset: 'maze' },
      transition: { style: 'honeycomb-bloom', durationMs: 500 },
    },
  });
  const updated = inst.update({
    props: {
      sceneId: 'lab-fields',
      world: 'growth',
      params: { world: 'growth', density: 20, quality: 'low', preset: 'maze' },
      transition: { style: 'liquid-typography', durationMs: 2500 },
    },
  }, {});
  assert.equal(updated, undefined);
  const state = inst.state();
  assert.ok(state.transition, 'world change must start a transition');
  assert.equal(state.transition.style, 'liquid-typography', 'incoming transition style must be used');
  assert.equal(state.transition.durationMs, 2500, 'incoming transition duration must be used');
  assert.equal(state.transition.fromWorld, 'stars');
  assert.equal(state.transition.toWorld, 'growth');
  assert.equal(state.transition.progress, 0);
  inst.unmount();
});

test('entering lab-particle-text through update() selects glyph and restarts formation then dispersal timing', () => {
  const fake = makeFakeLabDom();
  const inst = mountLivingLabBlock(fake.doc, {
    props: {
      sceneId: 'lab-fields',
      world: 'stars',
      params: { world: 'stars', density: 0, quality: 'low', preset: 'maze' },
      transition: { style: 'living-morph', durationMs: 200 },
    },
  });
  // Advance well past the previous scene's clock so a missing reset would
  // immediately read as dispersed dust instead of forming the phrase.
  for (let i = 0; i < 170; i += 1) inst.step(0.05);
  inst.update({
    props: {
      sceneId: 'lab-particle-text',
      title: 'FAREWELL',
      params: { phrase: 'FAREWELL', density: 0, quality: 'low', preset: 'maze' },
      transition: { style: 'star-dispersal', durationMs: 200 },
    },
  }, {});
  let state = inst.state();
  assert.equal(state.sceneId, 'lab-particle-text');
  assert.equal(state.world, 'glyph', 'entering the finale must explicitly select glyph');
  assert.ok(state.transition, 'finale transition must start');
  assert.equal(state.transition.fromWorld, 'stars');
  assert.equal(state.transition.toWorld, 'glyph');
  assert.equal(state.transition.style, 'star-dispersal');
  // Finish the transition (0.2s) and settle during the formation hold.
  for (let i = 0; i < 150; i += 1) inst.step(0.016);
  state = inst.state();
  assert.equal(state.transition, null, 'finale transition completes');
  const formation = inst.positions(80);
  const avgDuringFormation = formation.reduce((sum, p) => sum + Math.hypot(p[0] - 0.5, p[1] - 0.5), 0) / formation.length;
  assert.ok(avgDuringFormation < 0.12, `particles should form around the glyph before dispersal (avg=${avgDuringFormation})`);
  // Advance past the 4.5s hold + dispersal ramp; particles must drift away.
  for (let i = 0; i < 240; i += 1) inst.step(0.05);
  const dispersed = inst.positions(80);
  const avgDispersed = dispersed.reduce((sum, p) => sum + Math.hypot(p[0] - 0.5, p[1] - 0.5), 0) / dispersed.length;
  assert.ok(avgDispersed > avgDuringFormation + 0.05, `finale particles must disperse after the hold (formation=${avgDuringFormation}, dispersed=${avgDispersed})`);
  inst.unmount();
});

test('Effects Lab resize observer, focus responsiveness and teardown cleanup are wired', async () => {
  const fake = makeFakeLabDom();
  const inst = mountLivingLabBlock(fake.doc, {
    props: { sceneId: 'lab-fields', world: 'stars', params: { world: 'stars', density: 15, quality: 'low', preset: 'maze' } },
  });
  const frame = inst.element.children[1];
  const canvases = frame.children;
  assert.equal(canvases.length, 8);
  assert.equal(fake.resizeObservers.length, 1, 'one ResizeObserver must be initialized');
  const observer = fake.resizeObservers[0]!;
  assert.equal(observer.observed[0], frame, 'observer watches the living frame');
  assert.equal(canvases[0].width, 640, 'initial resize sizes the canvases from the frame');
  frame.clientWidth = 420;
  frame.clientHeight = 240;
  observer.callback();
  assert.equal(canvases[0].width, 420, 'resize observer callback resizes canvases');
  assert.equal(canvases[7].height, 240);

  frame.clientWidth = 510;
  frame.clientHeight = 300;
  inst.setFocused(true);
  assert.equal(inst.element.dataset.focused, 'true');
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(canvases[0].width, 510, 'setFocused schedules a resize for the focused layout');
  inst.setFocused(false);
  assert.equal(inst.element.dataset.focused, 'false');

  inst.unmount();
  assert.equal(observer.disconnected, true, 'unmount disconnects the ResizeObserver');
  assert.equal(fake.rafCancelled.length >= 1, true, 'unmount cancels the animation frame');

  // Fallback path when ResizeObserver is unavailable: window resize is used and removed.
  const fallbackFake = makeFakeLabDom({ resizeObserver: false });
  const fallbackInst = mountLivingLabBlock(fallbackFake.doc, {
    props: { sceneId: 'lab-fields', world: 'stars', params: { world: 'stars', density: 15, quality: 'low', preset: 'maze' } },
  });
  assert.equal(fallbackFake.resizeObservers.length, 0);
  const resizeListeners = fallbackFake.winListeners.get('resize') ?? new Set();
  assert.equal(resizeListeners.size, 1, 'window resize fallback must be bound once');
  const fallbackFrame = fallbackInst.element.children[1];
  fallbackFrame.clientWidth = 360;
  fallbackFrame.clientHeight = 200;
  for (const listener of resizeListeners) (listener as () => void)();
  assert.equal(fallbackFrame.children[0].width, 360, 'window resize updates canvas dimensions');
  fallbackInst.unmount();
  assert.equal(resizeListeners.size, 0, 'unmount removes the window resize listener');
});

test('reaction-diffusion presets come from params, not the outer scene preset id', () => {
  const fake = makeFakeLabDom();
  const showcase = JSON.parse(readFileSync(resolve('examples/web-stage/effects-lab-authentic/production.json'), 'utf8')) as {
    webStage: { pages: Array<{ blocks: Array<{ kind: string; props: Record<string, any> }> }> };
  };
  const blocks = showcase.webStage.pages.flatMap((page) => page.blocks).filter((block) => block.kind === 'living-scene');
  assert.equal(blocks.length, 12);
  const expectedWeights: Record<string, number[]> = {
    maze: [0.0367, 0.0649, 1, 0.5],
    pearls: [0.0225, 0.0595, 0.51, 0.23],
    coral: [0.031, 0.057, 0.98, 0.48],
    spots: [0.026, 0.06, 0.8, 0.36],
  };
  const inst = mountLivingLabBlock(fake.doc, blocks[0]);
  for (const block of blocks) {
    assert.ok(block.props.preset, 'showcase blocks keep an outer scene preset id');
    inst.update(block, {});
    const state = inst.state();
    const nested = block.props.params.preset;
    assert.equal(state.preset, nested, `showcase diffusion preset ${nested} must be applied for ${block.props.title}`);
    assert.deepEqual(state.diffusionWeights, expectedWeights[nested], `chemistry weights for ${nested} must be applied`);
    assert.equal(state.spectrum, block.props.params.spectrum);
  }
  inst.unmount();
});

test('web-stage carries living-scene instances across pages only when renderer families are compatible', () => {
  const fake = makeFakeLabDom();
  const container = fake.createElement('div');
  const renderer = createWebStageRenderer(container, fake.doc);
  const scope = { productionKey: 'k1', productionRevision: 1, activationEpoch: 1, sessionGeneration: 0 };
  const snap = (pageId: string, block: Record<string, unknown>) => ({
    enabled: true,
    active: true,
    webRevision: 1,
    seq: 1,
    scope,
    activePageId: pageId,
    pageOrder: [{ id: pageId, title: pageId }],
    document: { version: 1, theme: { preset: 'awakening-dusk', accent: 'gold' }, initialPageId: pageId, pages: [] },
    activePage: { id: pageId, title: pageId, layout: 'stack', blocks: [block] },
  });
  const labProps = (sceneId: string, world: string) => ({
    sceneId,
    ...(sceneId === 'lab-fields' ? { world } : {}),
    params: { ...(sceneId === 'lab-fields' ? { world } : { phrase: 'STAGEMIND' }), density: 15, quality: 'low', preset: 'maze' },
    transition: { style: 'living-morph', durationMs: 120 },
  });
  const labBlock1 = { id: 'lab-1', kind: 'living-scene', region: 'main', props: labProps('lab-fields', 'stars') };
  const poolBlock = {
    id: 'pool-1',
    kind: 'living-scene',
    region: 'main',
    props: livingProps({ params: { density: 40, intensity: 55, gravity: 0.5, orbital: 0.25, trail: 25, colorA: 'lavender', colorB: 'violet' } }),
  };
  const labBlock2 = { id: 'lab-2', kind: 'living-scene', region: 'main', props: labProps('lab-particle-text', 'glyph') };
  const labBlock3 = { id: 'lab-3', kind: 'living-scene', region: 'main', props: labProps('lab-fields', 'growth') };

  const s1 = renderer.reconcile(snap('p1', labBlock1), { reducedMotion: false });
  assert.equal(s1.mounted, 1);
  const findBlock = (root: any, id: string): any => {
    if (root?.dataset?.blockId === id) return root;
    for (const child of root?.children ?? []) {
      const hit = findBlock(child, id);
      if (hit) return hit;
    }
    return null;
  };
  const labEl1 = findBlock(container, 'lab-1');
  assert.ok(labEl1 && labEl1.className.includes('ws-block-living-lab'));

  const s2 = renderer.reconcile(snap('p2', poolBlock), { reducedMotion: false });
  assert.equal(s2.preserved, 0, 'lab renderer must not be carried into a pooled renderer page');
  const poolEl = findBlock(container, 'pool-1');
  assert.ok(poolEl && !poolEl.className.includes('ws-block-living-lab'));
  assert.notStrictEqual(poolEl, labEl1);

  const s3 = renderer.reconcile(snap('p3', labBlock2), { reducedMotion: false });
  assert.equal(s3.preserved, 0, 'pooled renderer must not be carried into a lab scene');
  const labEl2 = findBlock(container, 'lab-2');
  assert.ok(labEl2 && labEl2.className.includes('ws-block-living-lab'));

  const s4 = renderer.reconcile(snap('p4', labBlock3), { reducedMotion: false });
  assert.equal(s4.preserved, 1, 'compatible lab instances are carried across pages');
  const labEl3 = findBlock(container, 'lab-3');
  assert.strictEqual(labEl3, labEl2, 'compatible lab renderer preserves the persistent canvas element');
});

test('comparison harness uses matched stage regions/config and exercises the audience route', () => {
  const src = readFileSync(resolve('scripts/effects-lab-comparison-check.ts'), 'utf8');
  assert.doesNotMatch(src, /world:\s*'orbit'/, 'harness must not force every integrated capture to orbit');
  assert.match(src, /STAGE_WIDTH\s*=\s*960/);
  assert.match(src, /STAGE_HEIGHT\s*=\s*540/);
  assert.match(src, /clip:\s*\{\s*x:[^}]*width:\s*STAGE_WIDTH,\s*height:\s*STAGE_HEIGHT\s*\}/s, 'both captures clip to the same stage region');
  assert.match(src, /selectOption\('#quality', QUALITY\)/, 'original renderer receives the shared quality setting');
  assert.match(src, /quality:\s*QUALITY/, 'integrated renderer receives the same quality setting');
  assert.match(src, /const TRANSITION_STYLE = 'living-morph'/, 'one shared transition mode');
  assert.match(src, /TRANSITION_INDEX/, 'both renderers select the same transition index');
  assert.match(src, /const TRANSITION_STAGES = \[0, 0\.25, 0\.5, 0\.75, 1\]/);
  assert.match(src, /const SCENE_FIELDS = \[/, 'source/destination pairs are defined for parity');
  assert.match(src, /destinationFor\(field\)|transitionFor\(field\)/);
  assert.doesNotMatch(src, /\.ws-living-frame canvas\s*\{[^}]*position:\s*absolute/, 'harness must not mask missing production stacking CSS');
  assert.match(src, /living-worlds\.css/, 'standalone page uses the production stylesheet');
  assert.match(src, /\/api\/production\/activate/, 'harness activates the real showcase production');
  assert.match(src, /effects-lab-authentic/);
  assert.match(src, /\/stage/, 'harness exercises the actual StageMind audience route');
  assert.match(src, /audienceRoute/);
});

test('lab provenance is honest about near-verbatim derivation and unresolved licence terms', () => {
  const scene = getLivingScene('lab-fields');
  assert.ok(scene);
  const text = `${scene!.provenance.note} ${scene!.provenance.license}`;
  assert.match(text, /near-verbatim/i);
  assert.match(text, /not a clean-room/i);
  assert.match(text, /no licence file/i);
  assert.doesNotMatch(text, /no upstream code/i);
  const doc = readFileSync(resolve('docs/effects-lab-authentic-evidence.md'), 'utf8');
  assert.match(doc, /near-verbatim derivation/i);
  assert.doesNotMatch(doc, /no upstream code or assets are copied/i);
});


test('Effects Lab clears inactive canvas layers and sets the gravity art dataset when leaving continuity mode', () => {
  const fake = makeFakeLabDom();
  const inst = mountLivingLabBlock(fake.doc, {
    props: { sceneId: 'lab-fields', world: 'stars', params: { world: 'stars', density: 20, quality: 'low', preset: 'maze' } },
  });
  inst.step(0.016);
  assert.equal(inst.state().world, 'stars');
  assert.equal(inst.state().art, null);
  assert.equal(inst.element.dataset.universe, 'true');
  fake.clearCalls.length = 0;

  inst.update({ props: { sceneId: 'lab-gravity-burst', density: 20, quality: 'low', spectrum: 'violet', preset: 'coral' } }, {});
  assert.equal(inst.state().world, 'gravity', 'classic art world reports the gravity art mode');
  assert.equal(inst.state().art, 'gravity');
  assert.equal(inst.element.dataset.universe, 'false');
  assert.equal(inst.element.dataset.world, 'gravity');
  assert.equal(inst.element.dataset.art, 'gravity');
  for (const layer of ['lab-universe', 'lab-atmosphere']) {
    assert.ok(fake.clearCalls.some((call) => call.className === layer), `${layer} must be cleared when leaving continuity mode`);
  }
  assert.ok(fake.clearCalls.some((call) => call.className === 'lab-bio'), 'biology layer must be cleared when leaving continuity mode');

  inst.step(0.016);
  assert.equal(inst.state().art, 'gravity');
  assert.ok(inst.state().renderedParticles > 0, 'gravity renders bodies after the mode switch');
  inst.unmount();
});

test('Effects Lab restores authentic backgrounds, vignette and inactive-layer CSS (cymatics parity)', () => {
  const css = readFileSync(resolve('client/living-worlds.css'), 'utf8');
  const directorHtml = readFileSync(resolve('client/director.html'), 'utf8');
  assert.match(css, /\.ws-block-living-lab\[data-world="cymatics"\]\s*\{\s*--lab-world-bg:\s*radial-gradient\(ellipse at 50% 66%,\s*#21180e/);
  assert.match(css, /\.ws-block-living-lab \.ws-living-frame::after\s*\{[^}]*radial-gradient/s, 'vignette layer must exist');
  assert.match(css, /\.ws-block-living-lab\[data-world="cymatics"\] \.ws-living-frame::after\s*\{\s*opacity:\s*\.26/);
  assert.match(css, /\.ws-block-living-lab\[data-universe="false"\] \.ws-living-frame \.lab-universe/);
  assert.match(css, /\.ws-block-living-lab\[data-universe="false"\] \.ws-living-frame \.lab-atmosphere[^{]*\{\s*display:\s*none/);
  assert.match(css, /\.ws-block-living-lab\[data-world="cymatics"\] \.ws-living-frame \.lab-chem\s*\{[^}]*filter:\s*blur\(5px\)/s);
  assert.match(directorHtml, /\.ws-scene-live-preview \.ws-block-living-lab\[data-world="cymatics"\]\s*\{\s*--lab-world-bg:\s*radial-gradient\(ellipse at 50% 66%,\s*#21180e/);
  assert.match(directorHtml, /\.ws-scene-live-preview \.ws-block-living-lab\[data-universe="false"\] \.ws-living-frame \.lab-universe/);
});

test('Effects Lab suppresses the ordinary presentation title while glyph typography forms and disperses', () => {
  const css = readFileSync(resolve('client/living-worlds.css'), 'utf8');
  assert.match(css, /#web-stage:has\(\.ws-block-living-lab\[data-world="glyph"\]\[data-universe="true"\]\) \.ws-presentation-overlay\s*\{\s*opacity:\s*0/s);
  const fake = makeFakeLabDom();
  const inst = mountLivingLabBlock(fake.doc, {
    props: { sceneId: 'lab-particle-text', title: 'FAREWELL', params: { phrase: 'FAREWELL', density: 10, quality: 'low', preset: 'maze' }, transition: { style: 'living-morph', durationMs: 100 } },
  });
  assert.equal(inst.element.dataset.world, 'glyph');
  assert.equal(inst.element.dataset.universe, 'true');
  const header = inst.element.children[0]!;
  const titleNode = header.children[0]!.children[1]!;
  assert.equal(titleNode.style.opacity, '0', 'renderer title is hidden for glyph formation/dispersal');

  inst.update({ props: { sceneId: 'lab-fields', world: 'stars', params: { world: 'stars', density: 10, quality: 'low', preset: 'maze' }, transition: { style: 'living-morph', durationMs: 100 } } }, {});
  assert.ok(inst.state().transition, 'leaving glyph starts the requested transition');
  for (let i = 0; i < 10; i += 1) inst.step(0.02);
  assert.equal(inst.state().transition, null);
  assert.equal(inst.element.dataset.world, 'stars');
  assert.notEqual(titleNode.style.opacity, '0', 'ordinary title returns after glyph typography ends');
  inst.unmount();
});

test('Effects Lab numeric controls tween smoothly and luminosity/trail preserve source defaults', () => {
  const fake = makeFakeLabDom();
  const inst = mountLivingLabBlock(fake.doc, {
    props: { sceneId: 'lab-fields', world: 'stars', params: { world: 'stars', density: 20, quality: 'low', preset: 'maze', luminosity: 50, trail: 50 } },
  });
  let st = inst.state();
  assert.equal(st.luminosity, 50);
  assert.equal(st.trail, 50);
  assert.equal(st.brightness, 1, 'luminosity 50 is the exact original source brightness');
  assert.equal(st.adaptiveQuality.mode, 'low');

  inst.update({ props: { sceneId: 'lab-fields', world: 'stars', params: { world: 'stars', density: 80, quality: 'low', preset: 'maze', luminosity: 90, trail: 20, speed: 1.5 } } }, {});
  st = inst.state();
  assert.equal(st.controls.density, 20, 'target update must not jump the current value');
  assert.equal(st.targets.density, 80);
  inst.step(0.016);
  st = inst.state();
  assert.ok(st.controls.density > 20 && st.controls.density < 80, 'density tweens smoothly');
  assert.ok(st.controls.luminosity > 50 && st.controls.luminosity < 90, 'luminosity tweens smoothly');
  assert.ok(st.controls.trail < 50 && st.controls.trail > 20, 'trail tweens smoothly');
  assert.ok(st.brightness > 1, 'luminosity above default increases brightness');
  assert.equal(inst.element.style.getPropertyValue('--lab-luminosity'), st.brightness.toFixed(3));
  for (let i = 0; i < 120; i += 1) inst.step(0.016);
  st = inst.state();
  assert.ok(Math.abs(st.controls.density - 80) < 0.5, `density converges (got ${st.controls.density})`);
  assert.ok(Math.abs(st.controls.luminosity - 90) < 0.5);
  assert.ok(Math.abs(st.controls.trail - 20) < 0.5);
  inst.unmount();
});

test('Effects Lab exposes measured FPS/frame time/rendered particles and High never silently reduces', () => {
  const fake = makeFakeLabDom();
  const auto = mountLivingLabBlock(fake.doc, {
    props: { sceneId: 'lab-fields', world: 'stars', params: { world: 'stars', density: 100, quality: 'auto', preset: 'maze' } },
  });
  fake.runFrame(16);
  fake.runFrame(32);
  fake.runFrame(48);
  let st = auto.state();
  assert.ok(st.fps > 55 && st.fps < 70, `measured FPS should be ~60 (got ${st.fps})`);
  assert.ok(st.frameTimeMs > 12 && st.frameTimeMs < 20, `measured frame time should be ~16ms (got ${st.frameTimeMs})`);
  assert.equal(st.renderedParticles, 4700, 'desktop auto renders the source 4700 particle budget at density 100');
  assert.equal(st.adaptiveQuality.adaptive, true);
  assert.equal(st.adaptiveQuality.mode, 'auto');
  assert.equal(auto.telemetry().fps, st.fps);
  assert.equal(auto.telemetry().renderedParticles, 4700);
  auto.unmount();

  const highFake = makeFakeLabDom();
  const high = mountLivingLabBlock(highFake.doc, {
    props: { sceneId: 'lab-fields', world: 'stars', params: { world: 'stars', density: 100, quality: 'high', preset: 'maze' } },
  });
  high.step(0.016);
  st = high.state();
  assert.equal(st.renderedParticles, 6400, 'High renders the full 6400 pool');
  assert.equal(st.adaptiveQuality.adaptive, false);
  assert.equal(st.adaptiveQuality.mode, 'high');
  // Slow frames must not silently reduce High mode.
  for (let i = 0; i < 20; i += 1) high.step(0.09);
  assert.equal(high.state().renderedParticles, 6400, 'High mode never silently reduces particle count');
  high.unmount();
});

test('Effects Lab interrupted transitions restart cleanly and preserve particles across rapid scene changes', () => {
  const fake = makeFakeLabDom();
  const inst = mountLivingLabBlock(fake.doc, {
    props: { sceneId: 'lab-fields', world: 'stars', params: { world: 'stars', density: 15, quality: 'low', preset: 'maze' }, transition: { style: 'living-morph', durationMs: 1000 } },
  });
  for (let i = 0; i < 4; i += 1) inst.step(0.016);
  const before = inst.positions(8);

  inst.update({ props: { sceneId: 'lab-fields', world: 'growth', params: { world: 'growth', density: 15, quality: 'low', preset: 'maze' }, transition: { style: 'living-morph', durationMs: 1000 } } }, {});
  assert.deepEqual(inst.positions(8), before, 'starting a transition must not reseed the particle pool');
  for (let i = 0; i < 10; i += 1) inst.step(0.02);
  let st = inst.state();
  assert.ok(st.transition && st.transition.progress > 0.1 && st.transition.progress < 0.5);

  fake.clearCalls.length = 0;
  inst.update({ props: { sceneId: 'lab-fields', world: 'waves', params: { world: 'waves', density: 15, quality: 'low', preset: 'maze' }, transition: { style: 'depth-zoom', durationMs: 500 } } }, {});
  st = inst.state();
  assert.ok(st.transition, 'rapid change starts a fresh transition');
  assert.equal(st.transition.style, 'depth-zoom');
  assert.equal(st.transition.durationMs, 500);
  assert.equal(st.transition.fromWorld, 'stars', 'interrupted transition resumes from the currently visible source');
  assert.equal(st.transition.toWorld, 'waves');
  assert.equal(st.transition.progress, 0);
  assert.ok(fake.clearCalls.some((call) => call.className === 'lab-transition'), 'stale transition cover is cleared');

  // Advance past the midpoint, then interrupt again from the destination side.
  for (let i = 0; i < 20; i += 1) inst.step(0.02);
  assert.equal(inst.state().world, 'waves');
  inst.update({ props: { sceneId: 'lab-fields', world: 'fluid', params: { world: 'fluid', density: 15, quality: 'low', preset: 'maze' }, transition: { style: 'portal-iris', durationMs: 200 } } }, {});
  st = inst.state();
  assert.equal(st.transition.fromWorld, 'waves');
  assert.equal(st.transition.toWorld, 'fluid');
  for (let i = 0; i < 30; i += 1) inst.step(0.02);
  assert.equal(inst.state().transition, null, 'rapidly retargeted transition still settles cleanly');
  assert.equal(inst.state().world, 'fluid');
  inst.unmount();
});

test('Effects Lab replayTransition replays the current transition over the preserved population', () => {
  const fake = makeFakeLabDom();
  const inst = mountLivingLabBlock(fake.doc, {
    props: { sceneId: 'lab-fields', world: 'stars', params: { world: 'stars', density: 10, quality: 'low', preset: 'maze' }, transition: { style: 'prismatic-sweep', durationMs: 120 } },
  });
  const before = inst.positions(4);
  inst.replayTransition();
  const st = inst.state();
  assert.ok(st.transition);
  assert.equal(st.transition.style, 'prismatic-sweep');
  assert.equal(st.transition.fromWorld, 'stars');
  assert.equal(st.transition.toWorld, 'stars');
  assert.deepEqual(inst.positions(4), before, 'replaying a transition does not reseed particles');
  for (let i = 0; i < 20; i += 1) inst.step(0.02);
  assert.equal(inst.state().transition, null);

  // Replaying mid-transition repeats the selected source -> destination morph
  // instead of collapsing back to the current world.
  inst.update({ props: { sceneId: 'lab-fields', world: 'growth', params: { world: 'growth', density: 10, quality: 'low', preset: 'maze' }, transition: { style: 'prismatic-sweep', durationMs: 300 } } }, {});
  inst.step(0.04);
  inst.replayTransition();
  const replayed = inst.state().transition;
  assert.ok(replayed);
  assert.equal(replayed.fromWorld, 'stars');
  assert.equal(replayed.toWorld, 'growth');
  assert.equal(replayed.progress, 0);
  inst.unmount();
});

test('Effects Lab catalog and validation expose luminosity, trail and original 1800ms lab transition default', () => {
  const scene = getLivingScene('lab-fields');
  assert.ok(scene);
  const params = new Map(scene!.parameters.map((param) => [param.key, param]));
  assert.equal(params.get('luminosity')?.default, 50);
  assert.equal(params.get('trail')?.default, 50);
  assert.equal(params.get('density')?.default, 100);
  assert.equal(scene!.transitions.defaultDurationMs, 1800, 'original lab transition duration default');
  for (const id of ['lab-gravity-burst', 'lab-particle-text']) {
    const lab = getLivingScene(id)!;
    const keys = new Set(lab.parameters.map((param) => param.key));
    for (const key of ['luminosity', 'trail', 'quality']) assert.ok(keys.has(key), `${id} exposes ${key}`);
  }
  const ok = validateLivingSceneBlockProps({ sceneId: 'lab-fields', params: { luminosity: 70, trail: 30, world: 'cymatics' } }, 'props');
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.props.params.luminosity, 70);
    assert.equal(ok.props.params.trail, 30);
  }
  assert.equal(validateLivingSceneBlockProps({ sceneId: 'lab-fields', params: { luminosity: 101 } }, 'props').ok, false);
  assert.equal(validateLivingSceneBlockProps({ sceneId: 'lab-fields', params: { trail: -1 } }, 'props').ok, false);
});

test('saved Effects Lab looks validate, stage into Web Stage and preflight portably with the production', async () => {
  const validated = validateLivingSceneLooks([
    {
      name: 'Midnight nebula',
      sceneId: 'lab-fields',
      params: { world: 'cymatics', luminosity: 70, trail: 35, quality: 'high', spectrum: 'violet', preset: 'coral' },
      transition: { style: 'fractal-descent', durationMs: 2200 },
    },
  ], 'looks');
  assert.equal(validated.ok, true, validated.ok ? '' : JSON.stringify(validated.findings));
  if (validated.ok) {
    assert.equal(validated.looks[0]!.name, 'Midnight nebula');
    assert.equal(validated.looks[0]!.params.world, 'cymatics');
    assert.equal(validated.looks[0]!.params.density, 100, 'look params resolve defaults portably');
    assert.equal(validated.looks[0]!.transition?.style, 'fractal-descent');
  }
  assert.equal(validateLivingSceneLooks([{ name: '__proto__', sceneId: 'lab-fields' }], 'looks').ok, false);
  assert.equal(validateLivingSceneLooks(
    Array.from({ length: 21 }, (_, i) => ({ name: `Look ${i}`, sceneId: 'lab-fields' })),
    'looks',
  ).ok, false);

  const events: Array<{ reason?: string }> = [];
  const ctrl = createWebStageController({
    enabled: true,
    initialScope: BASE_SCOPE,
    onPublish: (event) => events.push({ reason: event.reason }),
  });
  ctrl.loadProduction({ scope: BASE_SCOPE, document: docWithLivingScene() });
  const rev = ctrl.publicState().webRevision;
  const staged = ctrl.applyPreviewTransaction(
    {
      transactionId: 'looks-save-1',
      baseRevision: rev,
      scope: BASE_SCOPE,
      ops: [{ op: 'set-looks', looks: validated.ok ? validated.looks : [] }],
    },
    SAFE,
  );
  assert.equal(staged.ok, true, JSON.stringify(staged));
  assert.equal(ctrl.publicState().document?.looks, undefined, 'unapproved looks stay out of the audience snapshot');
  const approved = ctrl.approve(ctrl.directorState().pendingRevision!, SAFE);
  assert.equal(approved.ok, true);
  assert.equal(ctrl.publicState().document?.looks?.[0]?.name, 'Midnight nebula');

  // Production preflight keeps webStage.looks intact so cartridge export/import is portable.
  const root = resolve('examples/web-stage/effects-lab-authentic');
  const raw = JSON.parse(await readFile(join(root, 'production.json'), 'utf8')) as Record<string, any>;
  raw.webStage.looks = validated.ok ? validated.looks : [];
  const preflight = await preflightProduction(raw, root, {
    exists: async (file) => {
      const target = resolveProductionAsset(root, file);
      if (!target) return false;
      try { return (await stat(target)).isFile(); } catch { return false; }
    },
  }, { allowCustomCode: false });
  assert.equal(preflight.ok, true, JSON.stringify(preflight.findings));
  assert.equal(preflight.production?.webStage?.looks?.[0]?.name, 'Midnight nebula');
  assert.equal(preflight.production?.webStage?.looks?.[0]?.params.trail, 35);
});

test('Director Effects Lab panel is collapsible, complete and absent from the audience page', () => {
  const directorHtml = readFileSync(resolve('client/director.html'), 'utf8');
  const stageHtml = readFileSync(resolve('client/stage.html'), 'utf8');
  const directorJs = readFileSync(resolve('client/director.js'), 'utf8');
  assert.match(directorHtml, /<details id="ws-dir-lab-panel"[^>]*>/);
  for (const id of [
    'ws-dir-lab-world', 'ws-dir-lab-transition', 'ws-dir-lab-duration', 'ws-dir-lab-density',
    'ws-dir-lab-speed', 'ws-dir-lab-atmo', 'ws-dir-lab-frequency', 'ws-dir-lab-spectrum',
    'ws-dir-lab-preset', 'ws-dir-lab-quality', 'ws-dir-lab-luminosity', 'ws-dir-lab-trail',
    'ws-dir-lab-reset', 'ws-dir-lab-save', 'ws-dir-lab-load', 'ws-dir-lab-replay',
    'ws-dir-lab-diagnostics',
  ]) {
    assert.ok(directorHtml.includes(`id="${id}"`), `Director lab panel missing ${id}`);
    assert.ok(!stageHtml.includes(`id="${id}"`), `audience page must not contain ${id}`);
  }
  for (const label of [
    'Governing field', 'Transition effect', 'Transition duration', 'Particle density', 'Motion speed',
    'Atmosphere', 'Frequency', 'Spectrum hue', 'Diffusion preset', 'Render quality',
    'Luminosity', 'Trail intensity', 'Reset to Original', 'Save Look', 'Load Look', 'Replay Transition',
  ]) {
    assert.ok(directorHtml.includes(label), `Director lab panel missing label "${label}"`);
  }
  for (const style of listLivingLabTransitionStyles()) {
    assert.ok(directorHtml.includes(`value="${style}"`), `lab transition picker missing ${style}`);
  }
  for (const field of listLivingLabWorldFields()) {
    assert.ok(directorHtml.includes(`value="${field}"`), `lab field picker missing ${field}`);
  }
  assert.match(directorJs, /WS_LAB_LOOKS_STORAGE_KEY/, 'Director must persist looks locally in localStorage');
  assert.match(directorJs, /\/api\/web-stage\/looks/, 'Director must stage saved looks into Web Stage');
  assert.match(directorJs, /replayTransition/, 'Director must expose Replay Transition');
  assert.match(directorJs, /renderedParticles/, 'Director diagnostics must expose rendered particle count');
  assert.match(directorJs, /currentIsLab !== nextIsLab/, 'Director preview must remount when switching renderer families');
});

function makeFakeLabDom(options: { resizeObserver?: boolean } = {}) {
  const winListeners = new Map<string, Set<unknown>>();
  const resizeObservers: Array<{ callback: () => void; observed: any[]; disconnected: boolean }> = [];
  const rafQueue = new Map<number, (now: number) => void>();
  const rafCancelled: number[] = [];
  const clearCalls: Array<{ className: string }> = [];
  let rafId = 1;
  const runFrame = (now: number) => {
    const pending = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, fn] of pending) fn(now);
  };
  const mkCtx = () => ({
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    fillRect() {}, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, arc() {}, rect() {}, closePath() {}, clip() {},
    ellipse() {}, quadraticCurveTo() {}, bezierCurveTo() {}, setLineDash() {}, getLineDash: () => [],
    fill() {}, stroke() {}, fillText() {}, translate() {}, rotate() {}, scale() {}, save() {}, restore() {}, drawImage() {},
    putImageData() {}, globalCompositeOperation: 'source-over', globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1, font: '',
    shadowBlur: 0, shadowColor: '', lineCap: '', lineJoin: '', textAlign: '', textBaseline: '',
    measureText: (t: string) => ({ width: (t || '').length * 8 }),
    getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4), width: w, height: h }),
    createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(Math.max(1, w * h) * 4), width: w, height: h }),
  });
  const fake = { doc: null as any, createElement: null as any, resizeObservers, rafCancelled, winListeners, rafQueue, clearCalls, runFrame };
  const createElement = (tag: string): any => {
    if (String(tag).toLowerCase() === 'canvas') {
      const canvas: any = {
        tagName: 'CANVAS', className: '', width: 0, height: 0,
        setAttribute() {}, getAttribute: () => null, remove() {},
      };
      let cached: any = null;
      canvas.getContext = () => {
        if (!cached) {
          cached = mkCtx();
          const original = cached.clearRect;
          cached.clearRect = (...args: any[]) => {
            clearCalls.push({ className: canvas.className });
            original(...args);
          };
        }
        return cached;
      };
      return canvas;
    }
    const node: any = {
      tagName: String(tag).toUpperCase(), className: '', _text: '',
      dataset: {}, hidden: false, width: 0, height: 0, clientWidth: 640, clientHeight: 360,
      style: {
        props: new Map<string, string>(),
        setProperty(key: string, value: string) { this.props.set(key, String(value)); },
        getPropertyValue(key: string) { return this.props.get(key) ?? ''; },
      },
      children: [], parentNode: null,
      classList: {
        set: new Set<string>(),
        add(...names: string[]) { for (const name of names) this.set.add(name); },
        remove(...names: string[]) { for (const name of names) this.set.delete(name); },
        contains(name: string) { return this.set.has(name); },
      },
      appendChild(child: any) {
        if (child.parentNode && Array.isArray(child.parentNode.children)) {
          child.parentNode.children = child.parentNode.children.filter((entry: any) => entry !== child);
        }
        child.parentNode = node;
        node.children.push(child);
        return child;
      },
      insertBefore(child: any, ref: any) {
        if (child.parentNode && Array.isArray(child.parentNode.children)) {
          child.parentNode.children = child.parentNode.children.filter((entry: any) => entry !== child);
        }
        child.parentNode = node;
        const idx = ref ? node.children.indexOf(ref) : -1;
        if (idx === -1) node.children.push(child);
        else node.children.splice(idx, 0, child);
        return child;
      },
      remove() {
        if (node.parentNode && Array.isArray(node.parentNode.children)) {
          node.parentNode.children = node.parentNode.children.filter((entry: any) => entry !== node);
        }
        node.parentNode = null;
      },
      replaceWith(next: any) {
        if (!node.parentNode) return;
        const idx = node.parentNode.children.indexOf(node);
        next.parentNode = node.parentNode;
        if (idx !== -1) node.parentNode.children[idx] = next;
        node.parentNode = null;
      },
      setAttribute() {}, getAttribute: () => null,
      querySelector: () => null, querySelectorAll: () => [],
    };
    Object.defineProperty(node, 'textContent', {
      get() { return node._text; },
      set(v: string) {
        node._text = String(v);
        if (v === '') {
          for (const c of node.children) c.parentNode = null;
          node.children.length = 0;
        }
      },
    });
    return node;
  };
  fake.createElement = createElement;
  const win: any = {
    devicePixelRatio: 1,
    navigator: { hardwareConcurrency: 8, deviceMemory: 8 },
    performance: { now: () => 0 },
    requestAnimationFrame(fn: (now: number) => void) {
      const id = rafId++;
      rafQueue.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id: number) {
      rafCancelled.push(id);
      rafQueue.delete(id);
    },
    addEventListener(type: string, fn: unknown) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: unknown) {
      winListeners.get(type)?.delete(fn);
    },
  };
  if (options.resizeObserver !== false) {
    win.ResizeObserver = class {
      callback: () => void;
      observed: any[] = [];
      disconnected = false;
      constructor(callback: () => void) {
        this.callback = callback;
        resizeObservers.push(this as any);
      }
      observe(target: any) { this.observed.push(target); }
      disconnect() { this.disconnected = true; }
    };
  }
  const doc: any = {
    hidden: false,
    defaultView: win,
    createElement,
    addEventListener() {},
    removeEventListener() {},
  };
  fake.doc = doc;
  return fake;
}

function makeMinimalLabDom() {
  const mkCtx = () => ({
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    fillRect() {}, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, arc() {}, rect() {}, closePath() {}, clip() {},
    ellipse() {}, quadraticCurveTo() {}, bezierCurveTo() {}, setLineDash() {}, getLineDash: () => [],
    fill() {}, stroke() {}, fillText() {}, translate() {}, rotate() {}, scale() {}, save() {}, restore() {}, drawImage() {},
    putImageData() {}, globalCompositeOperation: '', globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1, font: '',
    shadowBlur: 0, shadowColor: '', lineCap: '', lineJoin: '', textAlign: '', textBaseline: '',
    measureText: (t: string) => ({ width: (t || '').length * 8 }),
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
  });
  const mkEl = (tag: string): any => ({
    tagName: String(tag).toUpperCase(), style: {}, dataset: {}, className: '', textContent: '',
    setAttribute() {}, getAttribute: () => null, appendChild() {}, append() {}, remove() {},
    querySelector: () => mkEl('span'), querySelectorAll: () => [], children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  });
  const mkCanvas = () => ({ width: 800, height: 600, setAttribute() {}, getContext: () => mkCtx() });
  const win = {
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    performance: { now: () => 0 },
    devicePixelRatio: 1,
  };
  return {
    createElement: (t: string) => (t === 'canvas' ? mkCanvas() : mkEl(t)),
    createTextNode: () => ({}),
    documentElement: mkEl('html'),
    body: mkEl('body'),
    querySelector: () => null,
    defaultView: win,
  };
}
