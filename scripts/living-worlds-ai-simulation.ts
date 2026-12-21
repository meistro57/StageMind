// Offline simulated AI co-presenter demonstration for Living Worlds (issue #57 slice 2).
//
// Uses the real closed show-tool registry and Web Stage controller with a
// simulated grant and scripted tool calls. No provider, network call, microphone,
// save action or paid API is used. Every mutation stays in the private pending
// draft and requires exact-revision Director approval.

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { validateLivingSceneBlockProps } from '../server/living-scenes.ts';
import { createWebStageController, type WebStageDocument } from '../server/web-stage.ts';
import { createShowControl, createShowToolRegistry, type ShowToolDeps } from '../server/show-tools.ts';
import type { StageState } from '../server/stage.ts';

const scope = {
  productionId: 'cosmos-to-consciousness',
  productionRevision: 1,
  activationEpoch: 1,
  sessionGeneration: 1,
};
const safety = { stopped: false, muted: false, mode: 'slides' };
const props = validateLivingSceneBlockProps(
  {
    sceneId: 'cosmic-gravity',
    preset: 'deep-orbit',
    title: 'Cosmic Gravity',
    illustrative: true,
    params: { density: 65, intensity: 75, gravity: 0.95, orbital: 0.65, trail: 45, colorA: 'violet', colorB: 'honey' },
    playback: { playing: true, speed: 1, maxFps: 30, seed: 7 },
    transition: { style: 'fade', durationMs: 280 },
  },
  'sim.props',
);
if (!props.ok) throw new Error(`simulation fixture invalid: ${JSON.stringify(props.findings)}`);

const document: WebStageDocument = {
  version: 1,
  theme: { preset: 'awakening-dusk', accent: 'gold' },
  initialPageId: 'quiet-universe',
  pages: [
    {
      id: 'quiet-universe',
      sceneId: 'quiet-universe',
      title: 'The Quiet Universe',
      subtitle: 'An illustrative opening',
      layout: 'focus-stage',
      presentation: { mode: 'cinematic', title: 'The Quiet Universe' },
      blocks: [{ id: 'world-1', kind: 'living-scene', region: 'main', props: props.props }],
    },
  ],
};

const controller = createWebStageController({ enabled: true, initialScope: scope });
controller.loadProduction({ scope, document });
const registry = createShowToolRegistry();
const grant = registry.issueGrant({
  sessionGeneration: scope.sessionGeneration,
  productionId: scope.productionId,
  productionRevision: scope.productionRevision,
  activationEpoch: scope.activationEpoch,
});
const state: StageState = {
  slide: 0,
  total: 1,
  title: 'The Quiet Universe',
  body: '',
  mode: 'slides',
  muted: false,
  stopped: false,
  revision: 1,
  canvas: null,
};
const deps: ShowToolDeps = {
  enabled: true,
  state,
  deck: { slides: [{ title: state.title, body: '' }] },
  visuals: [],
  apply: () => ({ ok: true, status: 200, body: {} }),
  webStage: controller,
  liveSafety: safety,
};

const baseRevision = () => controller.directorState().pendingRevision ?? controller.publicState().webRevision;
const events: Array<Record<string, unknown>> = [];
let callCounter = 0;

function simulatedCall(request: string, ops: unknown[]) {
  callCounter += 1;
  const argumentsValue = {
    baseRevision: baseRevision(),
    requestId: `sim-${callCounter}`,
    ops,
  };
  const result = registry.dispatch({
    grantId: grant.id,
    callId: `sim-call-${callCounter}`,
    tool: 'web_stage_patch',
    arguments: JSON.stringify(argumentsValue),
    deps,
  });
  events.push({
    mode: 'simulated-offline-tool-call',
    request,
    tool: 'web_stage_patch',
    arguments: argumentsValue,
    ok: result.ok,
    approvalRequired: result.ok ? (result.result as { approvalRequired?: boolean })?.approvalRequired ?? false : null,
    refused: result.ok ? null : result.refused ?? result.error ?? result.code ?? 'refused',
  });
  return result;
}

const discovery = registry.dispatch({ grantId: grant.id, callId: 'sim-discover', tool: 'read_web_stage', arguments: '{}', deps });
if (!discovery.ok) throw new Error(`discovery refused: ${JSON.stringify(discovery)}`);
events.push({
  mode: 'simulated-offline-tool-call',
  request: 'Show me what Living Worlds are available.',
  tool: 'read_web_stage',
  ok: true,
  scenes: (discovery.result as { capabilities: { livingScenes: { scenes: Array<{ id: string }> } } }).capabilities.livingScenes.scenes.map((scene) => scene.id),
  presentationModes: (discovery.result as { capabilities: { presentationModes: string[] } }).capabilities.presentationModes,
});

const operations: Array<[string, unknown[]]> = [
  ['Slow everything down.', [{ op: 'patch-scene', pageId: 'quiet-universe', blockId: 'world-1', playback: { speed: 0.45 } }]],
  [
    'Turn those stars into a neural network.',
    [
      {
        op: 'patch-scene',
        pageId: 'quiet-universe',
        blockId: 'world-1',
        sceneId: 'emergent-network',
        preset: 'golden-web',
        transition: { style: 'attract', durationMs: 3600 },
      },
    ],
  ],
  [
    'Follow one connection into a mycelium network.',
    [
      {
        op: 'patch-scene',
        pageId: 'quiet-universe',
        blockId: 'world-1',
        sceneId: 'mycelium',
        preset: 'bioluminescent-web',
        transition: { style: 'ease', durationMs: 4000 },
      },
    ],
  ],
  [
    'Take us inside a living cell.',
    [
      {
        op: 'patch-scene',
        pageId: 'quiet-universe',
        blockId: 'world-1',
        sceneId: 'cellular-membrane',
        preset: 'resting-cell',
        transition: { style: 'gather', durationMs: 3800 },
      },
    ],
  ],
  [
    'Make the membrane more permeable.',
    [{ op: 'patch-scene', pageId: 'quiet-universe', blockId: 'world-1', params: { permeability: 84, transport: 72 } }],
  ],
  ['Pause the environment.', [{ op: 'patch-scene', pageId: 'quiet-universe', blockId: 'world-1', action: 'pause' }]],
  ['Resume the environment.', [{ op: 'patch-scene', pageId: 'quiet-universe', blockId: 'world-1', action: 'resume' }]],
  [
    'Form the word CURIOSITY from those particles.',
    [
      {
        op: 'patch-scene',
        pageId: 'quiet-universe',
        blockId: 'world-1',
        sceneId: 'particle-typography',
        params: { phrase: 'CURIOSITY', formation: 95, dispersion: 18 },
        transition: { style: 'dissolve', durationMs: 4200 },
      },
    ],
  ],
  [
    'Return us to the presentation.',
    [
      {
        op: 'set-presentation',
        pageId: 'quiet-universe',
        presentation: {
          mode: 'overlay',
          title: 'CURIOSITY',
          subtitle: 'An illustrative exploration of emergence',
          caption: 'Illustrative educational model',
          appearance: 'rise',
          durationMs: 7000,
          fadeMs: 800,
          dismissible: true,
        },
      },
    ],
  ],
  ['Return us to the showcase presentation.', [{ op: 'set-presentation', pageId: 'quiet-universe', presentation: { mode: 'showcase' } }]],
];

let allOk = true;
for (const [request, ops] of operations) {
  const result = simulatedCall(request, ops);
  if (!result.ok) allOk = false;
}

const pendingApproval = controller.approve(controller.directorState().pendingRevision!, safety);
allOk = allOk && pendingApproval.ok;
const audit = {
  ok: allOk,
  simulated: true,
  providerCalls: 0,
  networkCalls: 0,
  note: 'Offline simulated AI tool calls only; no provider call, microphone, network request or paid API was used.',
  steps: events,
  finalApproved: {
    revision: controller.directorState().approvedRevision,
    activePageId: controller.publicState().activePageId,
    sceneId: (controller.publicState().activePage!.blocks[0]!.props as { sceneId?: string }).sceneId,
    phrase: (controller.publicState().activePage!.blocks[0]!.props as { params?: { phrase?: string } }).params?.phrase,
    presentationMode: controller.publicState().activePage!.presentation?.mode,
  },
};

const outArg = process.argv.find((arg) => arg.startsWith('--out='));
if (outArg) {
  const outPath = resolve(outArg.slice('--out='.length));
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, `${JSON.stringify(audit, null, 2)}\n`, 'utf8');
}
console.log(JSON.stringify(audit, null, 2));
if (!allOk) process.exitCode = 1;
