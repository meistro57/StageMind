import test from 'node:test';
import assert from 'node:assert/strict';
import { executeShowTool, SHOW_TOOL_DEFINITIONS, SHOW_TOOL_NAMES } from '../server/show-tools.ts';
import { initialStage, transition, type Deck, type StageState } from '../server/stage.ts';
import { createLiveCanvas } from '../server/live-visual.ts';
import type { VisualDocument } from '../server/visual.ts';

const deck: Deck = {
  slides: [
    { sceneId: 'opening', title: 'Opening', body: 'Welcome', notes: 'SECRET NOTE' },
    { sceneId: 'problem', title: 'Problem', body: 'The problem', notes: 'SECRET NOTE 2' },
  ],
};
const visuals: VisualDocument[] = [
  {
    version: 1,
    id: 'chart',
    width: 1280,
    components: [
      {
        kind: 'progressive-text',
        id: 'steps',
        title: 'Steps',
        illustrative: true,
        source: 'author-authored',
        steps: ['One', 'Two'],
      },
    ],
  },
];

function runtimeDeps(state: StageState, enabled = true) {
  const calls: unknown[] = [];
  return {
    calls,
    deps: {
      deck,
      state,
      enabled,
      visuals,
      apply(command: unknown) {
        calls.push(command);
        const result = transition(state, deck, command as never);
        return {
          ok: result.changed,
          status: result.changed ? 200 : 409,
          body: { changed: result.changed, refused: result.refused, state: result.state },
        };
      },
    },
  };
}

test('the AI show surface is a closed allowlist and disabled by default', () => {
  assert.deepEqual([...SHOW_TOOL_NAMES].sort(), ['canvas-patch', 'read_live_canvas', 'read_show_outline', 'read_show_state', 'read_web_stage', 'request_show_action', 'web_stage_patch']);
  const state = initialStage(deck);
  const { calls, deps } = runtimeDeps(state, false);
  assert.equal(executeShowTool('read_show_state', '{}', deps).ok, false);
  assert.equal(executeShowTool('request_show_action', '{"action":"next"}', deps).ok, false);
  assert.equal(calls.length, 0);
  assert.ok(SHOW_TOOL_DEFINITIONS.every((definition) => definition.strict === true));
});

test('read tools expose the show but never speaker notes', () => {
  const state = initialStage(deck);
  const { deps } = runtimeDeps(state);
  const current = executeShowTool('read_show_state', '{}', deps);
  assert.equal(current.ok, true);
  assert.equal((current.result as { sceneId: string }).sceneId, 'opening');
  assert.doesNotMatch(JSON.stringify(current.result), /SECRET/);
  const outline = executeShowTool('read_show_outline', '{}', deps);
  assert.equal(outline.ok, true);
  assert.deepEqual((outline.result as Array<{ sceneId: string }>).map((entry) => entry.sceneId), ['opening', 'problem']);
  assert.doesNotMatch(JSON.stringify(outline.result), /SECRET/);
});

test('allowlisted actions share the reducer; unknown visuals and safety commands are refused', () => {
  const state = initialStage(deck);
  const { calls, deps } = runtimeDeps(state);
  const next = executeShowTool('request_show_action', '{"action":"next"}', deps);
  assert.equal(next.ok, true);
  assert.deepEqual(calls[0], { type: 'next' });
  const goto = executeShowTool('request_show_action', '{"action":"goto-scene","sceneId":"problem"}', deps);
  assert.equal(goto.ok, true);
  assert.deepEqual(calls[1], { type: 'goto-scene', sceneId: 'problem' });
  const visual = executeShowTool('request_show_action', '{"action":"canvas-set","documentId":"chart"}', deps);
  assert.equal(visual.ok, true);
  assert.deepEqual(calls[2], {
    type: 'canvas',
    command: { type: 'set-document', documentId: 'chart', steps: 2 },
  });
  const missing = executeShowTool('request_show_action', '{"action":"canvas-set","documentId":"missing"}', deps);
  assert.equal(missing.ok, false);
  for (const raw of [
    '{"action":"emergency-stop"}',
    '{"action":"private"}',
    '{"action":"mute","muted":true}',
    '{"action":"mode","mode":"blackout"}',
    '{"action":"mode","mode":"paused"}',
    '{"action":"run-script"}',
  ]) {
    assert.equal(executeShowTool('request_show_action', raw, deps).ok, false, raw);
  }
});

test('STOP outranks every AI action', () => {
  const stopped = transition(initialStage(deck), deck, { type: 'emergency-stop' }).state;
  const { calls, deps } = runtimeDeps(stopped);
  const result = executeShowTool('request_show_action', '{"action":"next"}', deps);
  assert.equal(result.ok, false);
  assert.match(result.refused ?? '', /stop/i);
  assert.equal(calls.length, 0);
});


test('read_live_canvas and canvas-patch use the server-owned scope and generation', () => {
  const state = initialStage(deck);
  const canvas = createLiveCanvas({
    initialScope: { productionId: 'prod-a', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 },
  });
  canvas.setAuthoring(true);
  const deps = {
    deck,
    state,
    enabled: true,
    visuals: [],
    liveCanvas: canvas,
    liveSafety: { stopped: false, muted: false, mode: 'discuss' },
    apply: () => ({ ok: true, status: 200, body: {} }),
  };
  const read = executeShowTool('read_live_canvas', '{}', deps);
  assert.equal(read.ok, true);
  assert.equal((read.result as { approvedRevision: number }).approvedRevision, 0);
  const patch = executeShowTool('canvas-patch', JSON.stringify({
    baseRevision: 0,
    requestId: 'tool-1',
    ops: [{ op: 'add', element: { id: 'box', kind: 'rect', x: 10, y: 10, w: 50, h: 50, fill: 'accent' } }],
  }), deps);
  assert.equal(patch.ok, true);
  assert.equal(canvas.directorState().pendingRevision, 1);
  const pendingRead = executeShowTool('read_live_canvas', '{}', deps);
  assert.equal((pendingRead.result as { hasPending: boolean }).hasPending, true);
  assert.equal((pendingRead.result as { pendingRevision: number }).pendingRevision, 1);
  deps.liveSafety = { stopped: true, muted: false, mode: 'discuss' };
  const blocked = executeShowTool('canvas-patch', JSON.stringify({ baseRevision: 1, requestId: 'tool-2', ops: [{ op: 'add', element: { id: 'x', kind: 'rect', x: 18, y: 18, w: 10, h: 10, fill: 'ok' } }] }), deps);
  assert.equal(blocked.ok, false);
  assert.match(blocked.refused ?? '', /STOP/);
});
