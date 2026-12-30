import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  NODE_GRAPH_MAX_NODES,
  compileNodeGraph,
  starterNodeGraph,
  validateNodeGraph,
  validateNodeGraphCompilation,
  type NodeGraphV1,
} from '../server/node-composer.ts';
import { preflightProduction, resolveProductionAsset } from '../server/production.ts';
import { buildAudioPlan } from '../server/soundstage.ts';
import { settingsFromEnv } from '../server/config.ts';
import { createBus } from '../server/events.ts';
import { createStage } from '../server/stage-http.ts';
import { createProductionRuntime } from '../server/production-runtime.ts';
import { createStudioService } from '../server/studio.ts';
import type { Deck } from '../server/stage.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const validGraphPath = resolve(root, 'examples/node-graphs/demo-valid.json');
const invalidGraphPath = resolve(root, 'examples/node-graphs/demo-invalid.json');
const demoProductionDir = resolve(root, 'examples/productions/node-composer-demo');
const demoManifestPath = resolve(demoProductionDir, 'production.json');
const defaultDeck: Deck = { slides: [{ title: 'Default', body: 'Legacy' }] };

async function demoGraph(): Promise<NodeGraphV1> {
  return JSON.parse(await readFile(validGraphPath, 'utf8')) as NodeGraphV1;
}

function baseManifest(graph: NodeGraphV1): Record<string, unknown> {
  return {
    id: 'composer-unit',
    revision: 1,
    title: 'Composer Unit Fixture',
    scenes: [],
    visuals: [],
    cues: [],
    remoteLayout: { buttons: [] },
    briefing: 'PRIVATE BRIEFING',
    directorNotes: 'PRIVATE DIRECTOR NOTES',
    media: ['media/audio/node-composer-chime.wav'],
    references: [],
    customLegacyField: { keep: true },
    audio: {
      assets: [
        {
          id: 'chime',
          file: 'media/audio/node-composer-chime.wav',
          label: 'Chime',
          kind: 'sfx',
          loop: false,
          volume: 0.6,
          license: 'Original fixture',
        },
      ],
      presets: [],
      scenes: {},
      cues: [],
    },
    nodeGraph: graph,
  };
}

async function setupStudio() {
  const base = await mkdtemp(join(tmpdir(), 'stagemind-composer-'));
  const productionsDir = join(base, 'productions');
  const studioDir = join(base, 'studio');
  await cp(demoProductionDir, join(productionsDir, 'node-composer-demo'), { recursive: true });
  await cp(resolve(root, 'examples/productions/showcase'), join(productionsDir, 'showcase'), { recursive: true });
  const settings = settingsFromEnv({ PORT: '3096', HOST: '127.0.0.1' } as NodeJS.ProcessEnv);
  const bus = createBus();
  const stage = createStage({ settings, bus, deck: defaultDeck });
  const runtime = createProductionRuntime({ directory: productionsDir, stage, bus, defaultDeck });
  const service = createStudioService({ productionsDir, studioDir, runtime });
  return {
    base,
    productionsDir,
    studioDir,
    stage,
    bus,
    runtime,
    service,
    close: async () => {
      bus.closeAll();
      await rm(base, { recursive: true, force: true });
    },
  };
}

test('graph schema accepts matched typed ports and rejects mismatched, unknown, duplicate, cyclic, disconnected and oversized input', async () => {
  const graph = await demoGraph();
  const context = { audioAssetIds: new Set(['chime']) };
  const clean = validateNodeGraph(graph, context);
  assert.equal(clean.ok, true, JSON.stringify(clean.findings));
  assert.deepEqual(clean.graph, graph, 'valid graph round-trips positions, IDs, properties and edges');

  const mismatch = structuredClone(graph);
  mismatch.edges.find((edge) => edge.id === 'edge-visual-out-scene-welcome-visual')!.to.portId = 'world';
  assert.ok(validateNodeGraph(mismatch, context).findings.some((finding) => finding.code === 'graph.edge.type_mismatch'));

  const unknownNode = structuredClone(graph);
  unknownNode.nodes.push({ id: 'ghost-1', type: 'ghost' as any, position: { x: 0, y: 0 }, properties: {} });
  assert.ok(validateNodeGraph(unknownNode, context).findings.some((finding) => finding.code === 'graph.node.unknown_type'));

  const unknownPort = structuredClone(graph);
  unknownPort.edges[0]!.from.portId = 'nope';
  assert.ok(validateNodeGraph(unknownPort, context).findings.some((finding) => finding.code === 'graph.edge.unknown_port'));

  const duplicateNode = structuredClone(graph);
  duplicateNode.nodes.push(structuredClone(duplicateNode.nodes[0]!));
  assert.ok(validateNodeGraph(duplicateNode, context).findings.some((finding) => finding.code === 'graph.node.duplicate_id'));

  const duplicateEdge = structuredClone(graph);
  duplicateEdge.edges.push(structuredClone(duplicateEdge.edges[0]!));
  assert.ok(validateNodeGraph(duplicateEdge, context).findings.some((finding) => finding.code === 'graph.edge.duplicate_id'));

  const disconnected = structuredClone(graph);
  disconnected.edges = disconnected.edges.filter((edge) => edge.id !== 'edge-start-out-scene-welcome-in');
  assert.ok(validateNodeGraph(disconnected, context).findings.some((finding) => finding.code === 'graph.disconnected_input' && finding.nodeId === 'scene-welcome'));

  const unknownAsset = structuredClone(graph);
  (unknownAsset.nodes.find((node) => node.id === 'audio-chime')!.properties as any).assetId = 'missing';
  assert.ok(validateNodeGraph(unknownAsset, context).findings.some((finding) => finding.code === 'graph.node.unknown_asset'));

  const cycle = {
    schemaVersion: 1,
    nodes: [
      { id: 'start-1', type: 'start', position: { x: 0, y: 0 }, properties: {} },
      { id: 'scene-a', type: 'scene', position: { x: 100, y: 0 }, properties: { sceneId: 'a', title: 'A' } },
      { id: 'scene-b', type: 'scene', position: { x: 200, y: 0 }, properties: { sceneId: 'b', title: 'B' } },
      { id: 'end-1', type: 'end', position: { x: 300, y: 0 }, properties: {} },
    ],
    edges: [
      { id: 'edge-a-b', from: { nodeId: 'scene-a', portId: 'out' }, to: { nodeId: 'scene-b', portId: 'in' } },
      { id: 'edge-b-a', from: { nodeId: 'scene-b', portId: 'out' }, to: { nodeId: 'scene-a', portId: 'in' } },
    ],
  };
  assert.ok(validateNodeGraph(cycle).findings.some((finding) => finding.code === 'graph.cycle'));

  const unsupported = structuredClone(graph) as any;
  unsupported.schemaVersion = 2;
  assert.ok(validateNodeGraph(unsupported, context).findings.some((finding) => finding.code === 'graph.unsupported_version'));

  const oversize = structuredClone(graph) as any;
  while (oversize.nodes.length <= NODE_GRAPH_MAX_NODES) {
    oversize.nodes.push({ id: `extra-${oversize.nodes.length}`, type: 'start', position: { x: 0, y: 0 }, properties: {} });
  }
  assert.ok(validateNodeGraph(oversize, context).findings.some((finding) => finding.code === 'graph.too_many_nodes'));

  const invalidDemo = JSON.parse(await readFile(invalidGraphPath, 'utf8'));
  assert.equal(validateNodeGraph(invalidDemo, context).ok, false);
});

test('compiler is deterministic, preserves unrelated fields and private notes, and produces preflight-clean audio and visual output', async () => {
  const graph = await demoGraph();
  const base = baseManifest(graph);
  base.visuals = [
    {
      version: 1,
      id: 'legacy-visual',
      width: 1280,
      components: [{ kind: 'counter', id: 'legacy-counter', title: 'Legacy', illustrative: true, source: 'legacy', value: 3 }],
    },
  ];
  const compileOptions = { previousGraph: graph };
  const first = compileNodeGraph(graph, base, compileOptions);
  assert.equal(first.ok, true, JSON.stringify(first.findings));
  const second = compileNodeGraph(graph, base, compileOptions);
  assert.equal(second.ok, true);
  assert.deepEqual(first.manifest, second.manifest, 'compilation is deterministic');

  const manifest = first.manifest!;
  assert.deepEqual((manifest.scenes as any[]).map((scene) => scene.id), ['welcome', 'closing']);
  assert.equal((manifest.scenes as any[])[0].title, 'Welcome to Node Composer');
  assert.equal((manifest.scenes as any[])[0].notes, 'PRIVATE DEMO SCENE NOTE - director only.');
  assert.equal((manifest.scenes as any[])[0].visual, 'welcome-visual');
  assert.equal((manifest.visuals as any[]).some((visual) => visual.id === 'legacy-visual'), true, 'unrelated visuals are preserved');
  assert.equal((manifest.visuals as any[]).some((visual) => visual.id === 'welcome-visual'), true);
  assert.equal((manifest.briefing as string), 'PRIVATE BRIEFING');
  assert.equal((manifest.directorNotes as string), 'PRIVATE DIRECTOR NOTES');
  assert.deepEqual(manifest.customLegacyField, { keep: true });
  assert.equal((manifest.studio as any).scenes.welcome.durationMs, 8000);
  assert.equal((manifest.studio as any).scenes.closing.world.sceneId, 'cosmic-gravity');
  assert.deepEqual((manifest.audio as any).scenes.welcome.sfx, ['chime']);
  assert.equal((manifest.audio as any).cues[0].id, 'graph-audio-chime');
  assert.equal((manifest.audio as any).cues[0].trigger, 'scene-enter');
  assert.equal((manifest.audio as any).cues[0].offsetMs, 200);
  assert.deepEqual((manifest.nodeGraph as any).nodes.map((node: any) => [node.id, node.position.x, node.position.y]), graph.nodes.map((node) => [node.id, node.position.x, node.position.y]));
  assert.deepEqual(validateNodeGraphCompilation(manifest, graph), []);

  const preflight = await preflightProduction(manifest, demoProductionDir, {
    exists: async (file) => {
      const target = resolveProductionAsset(demoProductionDir, file);
      return target ? (await stat(target).catch(() => null))?.isFile() === true : false;
    },
  });
  assert.equal(preflight.ok, true, JSON.stringify(preflight.findings));

  const plan = buildAudioPlan(preflight.production);
  assert.ok(plan);
  assert.equal(plan.assets[0]?.id, 'chime');
  assert.equal(plan.cues[0]?.id, 'graph-audio-chime');
  assert.equal(plan.scenes.welcome?.sfx[0], 'chime');

  // Removing the audio node cleans up prior graph-owned cues and assignments.
  const withoutAudio = structuredClone(graph);
  withoutAudio.nodes = withoutAudio.nodes.filter((node) => node.id !== 'audio-chime');
  withoutAudio.edges = withoutAudio.edges.filter((edge) => edge.from.nodeId !== 'audio-chime');
  const cleaned = compileNodeGraph(withoutAudio, manifest, { previousGraph: graph });
  assert.equal(cleaned.ok, true, JSON.stringify(cleaned.findings));
  assert.equal((cleaned.manifest!.audio as any).cues.length, 0);
  assert.deepEqual((cleaned.manifest!.audio as any).scenes, {});
  assert.equal((cleaned.manifest!.audio as any).assets.length, 1, 'audio assets are preserved');
});

test('demo production validates through real preflight and starter graph compiles', async () => {
  const manifest = JSON.parse(await readFile(demoManifestPath, 'utf8')) as Record<string, unknown>;
  const preflight = await preflightProduction(manifest, demoProductionDir, {
    exists: async (file) => {
      const target = resolveProductionAsset(demoProductionDir, file);
      return target ? (await stat(target).catch(() => null))?.isFile() === true : false;
    },
  });
  assert.equal(preflight.ok, true, JSON.stringify(preflight.findings));
  assert.equal(preflight.production?.nodeGraph?.nodes.length, 7);

  const starter = starterNodeGraph();
  const compiled = compileNodeGraph(starter, {
    id: 'starter',
    revision: 1,
    title: 'Starter',
    scenes: [],
    visuals: [],
    cues: [],
    remoteLayout: { buttons: [] },
    briefing: '',
    directorNotes: '',
    media: [],
    references: [],
  });
  assert.equal(compiled.ok, true, JSON.stringify(compiled.findings));
  assert.equal((compiled.manifest!.scenes as any[])[0].id, 'scene-one');
});

test('graph draft compile, ownership guard, stale revision, undo/redo, cartridge round-trip and sanitized private handling', async () => {
  const app = await setupStudio();
  try {
    const opened = await app.service.createFromProduction('node-composer-demo');
    assert.equal(opened.ok, true);
    if (!opened.ok) return;
    const draftId = opened.draft.draftId;
    const initialView = await app.service.read(draftId);
    assert.ok(initialView);
    assert.equal(initialView!.draft.revision, 0);

    const editedGraph = structuredClone((initialView!.manifest.nodeGraph as unknown) as NodeGraphV1);
    const sceneNode = editedGraph.nodes.find((node) => node.id === 'scene-welcome')!;
    sceneNode.position = { x: 321, y: 177 };
    sceneNode.properties.title = 'Welcome Edited Graph';
    const visualNode = editedGraph.nodes.find((node) => node.id === 'visual-welcome')!;
    (visualNode.properties.steps as string[]).push('Fourth compiled step');
    (editedGraph as any).privateNotes = 'PRIVATE GRAPH NOTE';
    sceneNode.privateNotes = 'PRIVATE NODE NOTE';

    const stale = await app.service.compileGraph(draftId, editedGraph, { expectedRevision: 99 });
    assert.equal(stale.ok, false);
    if (!stale.ok) assert.equal(stale.conflict, true);
    const untouched = await app.service.read(draftId);
    assert.equal(untouched!.draft.revision, 0, 'stale revision compile writes nothing');

    const compiled = await app.service.compileGraph(draftId, editedGraph, { expectedRevision: 0 });
    assert.equal(compiled.ok, true, JSON.stringify(compiled));
    if (!compiled.ok) return;
    assert.equal(compiled.view.draft.revision, 1);
    const compiledManifest = compiled.view.manifest;
    assert.equal((compiledManifest.scenes as any[])[0].title, 'Welcome Edited Graph');
    assert.deepEqual((compiledManifest.visuals as any[]).find((visual) => visual.id === 'welcome-visual').components[0].steps, [
      'Type a graph',
      'Compile deterministically',
      'Perform on Stage',
      'Fourth compiled step',
    ]);
    assert.deepEqual((compiledManifest.nodeGraph as any).nodes.find((node: any) => node.id === 'scene-welcome').position, { x: 321, y: 177 });

    // Failed compile is rejected without partial persistence.
    const invalid = structuredClone(editedGraph);
    (invalid.nodes.find((node) => node.id === 'audio-chime')!.properties as any).assetId = 'unknown-asset';
    const failed = await app.service.compileGraph(draftId, invalid, { expectedRevision: 1 });
    assert.equal(failed.ok, false);
    if (!failed.ok) assert.ok(failed.findings.some((finding) => finding.code === 'graph.node.unknown_asset'));
    const afterFailed = await app.service.read(draftId);
    assert.equal(afterFailed!.draft.revision, 1);
    assert.deepEqual(afterFailed!.manifest, compiledManifest);

    // Generic scene/timeline save cannot silently change graph-owned fields.
    const drifted = structuredClone(compiledManifest) as any;
    drifted.scenes[0].title = 'Manual scene edit';
    const refused = await app.service.save(draftId, drifted, { expectedRevision: 1 });
    assert.equal(refused.ok, false);
    if (!refused.ok) {
      assert.equal(refused.status, 409);
      assert.ok(refused.findings?.some((finding) => finding.code === 'graph.owned_field'));
    }
    assert.equal((await app.service.read(draftId))!.draft.revision, 1, 'refused owned-field save did not persist');

    // Non-owned edits remain allowed and preserve compiled graph fields.
    const nonOwned = structuredClone(compiledManifest) as any;
    nonOwned.briefing = 'Updated private briefing only';
    const saved = await app.service.save(draftId, nonOwned, { expectedRevision: 1 });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    if (!saved.ok) return;
    assert.equal((saved.view.manifest as any).briefing, 'Updated private briefing only');
    assert.equal((saved.view.manifest as any).scenes[0].title, 'Welcome Edited Graph');
    const revisionAfterNonOwned = saved.view.draft.revision;

    // Undo and redo remain revision-fenced and restore graph/compiled state.
    const undone = await app.service.undo(draftId, revisionAfterNonOwned);
    assert.equal(undone.ok, true);
    if (!undone.ok) return;
    assert.equal((undone.view.manifest as any).briefing, 'PRIVATE DEMO BRIEFING - director only.');
    const redone = await app.service.redo(draftId, undone.view.draft.revision);
    assert.equal(redone.ok, true);
    if (redone.ok) assert.equal((redone.view.manifest as any).briefing, 'Updated private briefing only');

    // Full cartridge round-trip preserves graph positions, IDs, edges, properties and compiled result.
    const current = (await app.service.read(draftId))!;
    const full = await app.service.exportDraft(draftId, true);
    assert.equal(full.ok, true);
    if (!full.ok) return;
    const fullBuffer = await readFile(full.path);
    await full.cleanup();
    const reimported = await app.service.importCartridge(fullBuffer);
    assert.equal(reimported.ok, true, JSON.stringify(reimported));
    if (!reimported.ok) return;
    const round = (await app.service.read(reimported.draft.draftId))!;
    assert.deepEqual((round.manifest as any).nodeGraph, (current.manifest as any).nodeGraph);
    assert.deepEqual((round.manifest as any).scenes, (current.manifest as any).scenes);
    assert.deepEqual((round.manifest as any).visuals, (current.manifest as any).visuals);
    assert.deepEqual((round.manifest as any).audio, (current.manifest as any).audio);
    assert.deepEqual((round.manifest as any).studio, (current.manifest as any).studio);
    const validation = await app.service.validate(reimported.draft.draftId);
    assert.equal(validation.ok, true);
    if (validation.ok) assert.equal(validation.result.ok, true, JSON.stringify(validation.result.findings));

    // Sanitized export keeps the editable graph but strips all private graph/scene fields.
    const sanitized = await app.service.exportDraft(draftId, false);
    assert.equal(sanitized.ok, true, JSON.stringify(sanitized));
    if (!sanitized.ok) return;
    const sanitizedBuffer = await readFile(sanitized.path);
    await sanitized.cleanup();
    const sanitizedImport = await app.service.importCartridge(sanitizedBuffer);
    assert.equal(sanitizedImport.ok, true, JSON.stringify(sanitizedImport));
    if (!sanitizedImport.ok) return;
    const cleanManifest = (await app.service.read(sanitizedImport.draft.draftId))!.manifest as any;
    assert.equal(cleanManifest.briefing, undefined);
    assert.equal(cleanManifest.directorNotes, undefined);
    assert.equal(cleanManifest.scenes[0].notes, undefined);
    assert.equal(cleanManifest.nodeGraph.privateNotes, undefined);
    assert.equal(cleanManifest.nodeGraph.nodes.find((node: any) => node.id === 'scene-welcome').privateNotes, undefined);
    assert.equal(cleanManifest.nodeGraph.nodes.find((node: any) => node.id === 'scene-welcome').properties.notes, undefined);
    assert.equal(JSON.stringify(cleanManifest).includes('PRIVATE'), false, 'no private graph text survives sanitized export');
    assert.deepEqual(cleanManifest.nodeGraph.edges, (current.manifest as any).nodeGraph.edges);
    assert.deepEqual(cleanManifest.nodeGraph.nodes.map((node: any) => node.position), (current.manifest as any).nodeGraph.nodes.map((node: any) => node.position));
  } finally {
    await app.close();
  }
});

test('legacy non-graph drafts are unaffected and explicit graph creation compiles without automatic activation', async () => {
  const app = await setupStudio();
  try {
    const legacy = await app.service.createFromProduction('showcase');
    assert.equal(legacy.ok, true);
    if (!legacy.ok) return;
    const legacyDraftId = legacy.draft.draftId;
    const legacyView = (await app.service.read(legacyDraftId))!;
    assert.equal(legacyView.manifest.nodeGraph, undefined);
    const edited = { ...legacyView.manifest, title: 'Legacy Still Works' };
    const saved = await app.service.save(legacyDraftId, edited, { expectedRevision: 0 });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    if (!saved.ok) return;
    assert.equal((saved.view.manifest as any).title, 'Legacy Still Works');

    // Explicit graph creation is the only way a legacy draft gains a graph.
    const starter = starterNodeGraph();
    const compiled = await app.service.compileGraph(legacyDraftId, starter, { expectedRevision: saved.view.draft.revision });
    assert.equal(compiled.ok, true, JSON.stringify(compiled));
    if (!compiled.ok) return;
    assert.equal((compiled.view.manifest as any).nodeGraph.schemaVersion, 1);
    assert.equal((compiled.view.manifest as any).scenes[0].id, 'scene-one');
    assert.equal(app.stage.state().slide, 0);
    assert.equal(app.runtime.active(), null, 'authoring and compile never activate');

    // Generic save cannot drop a graph.
    const dropped = structuredClone(compiled.view.manifest) as any;
    delete dropped.nodeGraph;
    const refused = await app.service.save(legacyDraftId, dropped, { expectedRevision: compiled.view.draft.revision });
    assert.equal(refused.ok, false);
    if (!refused.ok) assert.equal(refused.status, 409);
  } finally {
    await app.close();
  }
});

test('compiled demo production activates only explicitly, renders deck/visual/audio plan, and respects STOP latch', async () => {
  const app = await setupStudio();
  try {
    const activated = await app.runtime.activate('node-composer-demo');
    assert.equal(activated.ok, true, JSON.stringify(activated));
    const state = app.stage.state();
    const deck = app.stage.deck();
    assert.equal(deck.slides[0]?.title, 'Welcome to Node Composer');
    assert.equal(deck.slides[1]?.title, 'Closing Thought');
    assert.equal(state.slide, 0);
    assert.equal(state.canvas?.documentId, 'welcome-visual');
    const visual = app.runtime.visual('welcome-visual');
    assert.ok(visual);
    assert.equal(visual!.components[0]?.kind, 'progressive-text');
    const plan = buildAudioPlan(app.runtime.active());
    assert.equal(plan?.productionId, 'node-composer-demo');
    assert.equal(plan?.cues[0]?.id, 'graph-audio-chime');
    assert.equal(JSON.stringify(plan).includes('PRIVATE'), false, 'audio plan and public payloads contain no private graph material');
    const summary = app.runtime.summary();
    assert.equal(JSON.stringify(summary).includes('nodeGraph'), false);
    assert.equal(JSON.stringify(summary).includes('PRIVATE'), false);

    // STOP remains authoritative over activation.
    app.stage.apply({ type: 'emergency-stop' }, { privileged: true });
    const refused = await app.runtime.activate('node-composer-demo');
    assert.equal(refused.ok, false);
    if (!refused.ok) assert.match(refused.refused ?? '', /stop/i);
    app.stage.apply({ type: 'clear-emergency' }, { privileged: true });
  } finally {
    await app.close();
  }
});

test('expanded stagemind-workshop and Awakening Minds 3-scene practice project compile, round-trip and preserve live-stage isolation', async () => {
  const workshopDir = resolve(root, 'examples/productions/stagemind-workshop');
  const practiceDir = resolve(root, 'examples/productions/awakening-minds-practice');
  const workshopManifest = JSON.parse(await readFile(join(workshopDir, 'production.json'), 'utf8')) as Record<string, any>;
  const practiceManifest = JSON.parse(await readFile(join(practiceDir, 'production.json'), 'utf8')) as Record<string, any>;

  // Expanded workshop preserves all 16 original lessons plus the 3 Awakening Minds practice lessons (19 total).
  assert.equal(workshopManifest.scenes.length, 19);
  assert.equal(workshopManifest.nodeGraph.nodes.length, 43);
  assert.equal(workshopManifest.nodeGraph.edges.length, 42);
  assert.deepEqual(
    workshopManifest.scenes.slice(-3).map((s: any) => s.id),
    ['am-spark', 'am-connection', 'am-awakening'],
  );
  assert.deepEqual(validateNodeGraphCompilation(workshopManifest, workshopManifest.nodeGraph), []);
  const workshopPreflight = await preflightProduction(workshopManifest, workshopDir, {
    exists: async (file) => {
      try {
        await readFile(join(workshopDir, file));
        return true;
      } catch {
        return false;
      }
    },
  });
  assert.equal(workshopPreflight.ok, true, JSON.stringify(workshopPreflight.findings));

  // Awakening Minds 3-scene practice project validates, compiles deterministically, and passes preflight.
  assert.equal(practiceManifest.scenes.length, 3);
  assert.deepEqual(practiceManifest.scenes.map((s: any) => s.id), ['spark', 'connection', 'awakening']);
  assert.equal(practiceManifest.nodeGraph.nodes.length, 11);
  assert.equal(practiceManifest.nodeGraph.edges.length, 10);
  assert.equal(practiceManifest.studio.scenes.connection.world.sceneId, 'emergent-network');
  assert.deepEqual(validateNodeGraphCompilation(practiceManifest, practiceManifest.nodeGraph), []);
  const practicePreflight = await preflightProduction(practiceManifest, practiceDir, {
    exists: async (file) => {
      try {
        await readFile(join(practiceDir, file));
        return true;
      } catch {
        return false;
      }
    },
  });
  assert.equal(practicePreflight.ok, true, JSON.stringify(practicePreflight.findings));

  // Full export/import round-trip (sanitized & private) while an active presentation stays completely untouched.
  const app = await setupStudio();
  try {
    await cp(practiceDir, join(app.productionsDir, 'awakening-minds-practice'), { recursive: true });
    await cp(workshopDir, join(app.productionsDir, 'stagemind-workshop'), { recursive: true });

    // Activate stagemind-workshop on the live stage before doing any Studio authoring.
    const activated = await app.runtime.activate('stagemind-workshop');
    assert.equal(activated.ok, true);
    const activeBefore = { ...app.stage.state(), activeId: app.runtime.active()?.id };

    const opened = await app.service.createFromProduction('awakening-minds-practice');
    assert.equal(opened.ok, true);
    if (!opened.ok) return;
    const draftId = opened.draft.draftId;

    // Modify a node position & title, compile & save into the isolated draft.
    const editedGraph = structuredClone((opened.draft.manifest as any).nodeGraph);
    const sparkNode = editedGraph.nodes.find((n: any) => n.id === 'scene-spark');
    sparkNode.position.x += 45;
    sparkNode.properties.title = '01 · Spark Rehearsed';
    const compiled = await app.service.compileGraph(draftId, editedGraph, { expectedRevision: opened.draft.revision });
    assert.equal(compiled.ok, true);
    if (!compiled.ok) return;

    // Sanitized export strips PRIVATE notes while preserving the full editable graph and edited positions.
    const sanitized = await app.service.exportDraft(draftId, false);
    assert.equal(sanitized.ok, true);
    if (!sanitized.ok) return;
    const sanitizedBuffer = await readFile(sanitized.path);
    await sanitized.cleanup();
    const reimported = await app.service.importCartridge(sanitizedBuffer);
    assert.equal(reimported.ok, true);
    if (!reimported.ok) return;
    const reManifest = reimported.draft.manifest as any;
    assert.equal(reManifest.scenes.length, 3);
    assert.equal(reManifest.scenes[0].title, '01 · Spark Rehearsed');
    assert.equal(reManifest.nodeGraph.nodes.length, 11);
    assert.equal(reManifest.nodeGraph.edges.length, 10);
    assert.equal(reManifest.nodeGraph.nodes.find((n: any) => n.id === 'scene-spark').position.x, sparkNode.position.x);
    assert.equal(JSON.stringify(reManifest).includes('PRIVATE'), false, 'sanitized round-trip must not retain PRIVATE notes');

    // Private export retains graph and scene private notes.
    const fullExport = await app.service.exportDraft(draftId, true);
    assert.equal(fullExport.ok, true);
    if (!fullExport.ok) return;
    const fullBuffer = await readFile(fullExport.path);
    await fullExport.cleanup();
    const reimportedFull = await app.service.importCartridge(fullBuffer);
    assert.equal(reimportedFull.ok, true);
    if (!reimportedFull.ok) return;
    assert.match((reimportedFull.draft.manifest as any).nodeGraph.privateNotes ?? '', /PRIVATE/);

    // Active audience presentation must be byte-for-byte unchanged throughout authoring, compiling and round-trip.
    assert.deepEqual({ ...app.stage.state(), activeId: app.runtime.active()?.id }, activeBefore);
  } finally {
    await app.close();
  }
});
