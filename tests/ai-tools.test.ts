import test from 'node:test';
import assert from 'node:assert/strict';
import {
  boundToolResult,
  createShowToolRegistry,
  executeShowTool,
  MAX_TOOL_RESULT_BYTES,
  SHOW_TOOL_DEFINITIONS,
  SHOW_TOOL_NAMES,
  toOllamaToolDefinitions,
  toResponsesToolDefinitions,
  validateShowToolArguments,
  type ShowToolDeps,
} from '../server/show-tools.ts';
import { createLiveCanvas } from '../server/live-visual.ts';
import { initialStage, transition, type Deck, type StageState } from '../server/stage.ts';

const deck: Deck = {
  slides: [
    { sceneId: 'opening', title: 'Opening', body: 'Welcome', notes: 'SECRET NOTE' },
    { sceneId: 'problem', title: 'Problem', body: 'Problem body' },
  ],
};

function makeDeps(state: StageState, canvas = createLiveCanvas({
  initialScope: { productionId: 'prod-a', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 },
})) {
  canvas.syncSafety({ stopped: state.stopped, mode: state.mode });
  canvas.setAuthoring(true);
  const deps: ShowToolDeps & { liveSafety: { stopped: boolean; muted: boolean; mode: string } } = {
    deck,
    state,
    enabled: true,
    visuals: [],
    liveCanvas: canvas,
    liveSafety: { stopped: state.stopped, muted: state.muted, mode: state.mode === 'slides' ? 'discuss' : state.mode },
    apply(command) {
      const result = transition(state, deck, command);
      return { ok: result.changed, status: result.changed ? 200 : 409, body: { changed: result.changed, refused: result.refused, state: result.state } };
    },
  };
  return { deps, canvas };
}

const RECT_OP = { op: 'add', element: { id: 'box', kind: 'rect', x: 20, y: 20, w: 100, h: 80, fill: 'accent' } };

test('strict argument validation rejects malformed and extra arguments before dispatch', () => {
  assert.equal(validateShowToolArguments('read_show_state', '{"extra":true}').ok, false);
  assert.equal(validateShowToolArguments('read_show_state', '[]').ok, false);
  assert.equal(validateShowToolArguments('canvas-patch', '{"baseRevision":0,"requestId":"r1","ops":[]}').ok, false);
  assert.equal(validateShowToolArguments('canvas-patch', '{"baseRevision":0,"requestId":"r 1","ops":[{"op":"add"}]}').ok, false);
  assert.equal(validateShowToolArguments('canvas-patch', JSON.stringify({ baseRevision: 0, requestId: 'r1', ops: [RECT_OP], extra: 1 })).ok, false);
  assert.equal(validateShowToolArguments('request_show_action', '{"action":"next","extra":1}').ok, false);
  assert.equal(validateShowToolArguments('request_show_action', '{"action":"mode"}').ok, false);
  assert.equal(validateShowToolArguments('request_show_action', '{"action":"mode","mode":"blackout"}').ok, false);
  assert.equal(validateShowToolArguments('request_show_action', '{"action":"next"}').ok, true);
  const state = initialStage(deck);
  const { deps } = makeDeps(state);
  const malformed = executeShowTool('read_show_state', '{"slide":1}', deps);
  assert.equal(malformed.ok, false);
  assert.equal(malformed.code, 'arguments.invalid');
});

test('session capability grants enforce allowlists, replay, budgets, revocation, STOP, and scope/generation fencing', () => {
  const state = initialStage(deck);
  const { deps, canvas } = makeDeps(state);
  let at = 1_000;
  const registry = createShowToolRegistry({ now: () => at });
  const grant = registry.issueGrant({
    sessionGeneration: 1,
    productionId: 'prod-a',
    productionRevision: 1,
    activationEpoch: 1,
    allowedTools: SHOW_TOOL_NAMES,
    maxCalls: 3,
  });
  const dispatch = (tool: string, args: unknown, callId: string, extra: Record<string, unknown> = {}) =>
    registry.dispatch({
      tool,
      arguments: args as string | Record<string, unknown>,
      callId,
      grantId: (extra.grantId as string) ?? grant.id,
      deps,
      safety: deps.liveSafety,
      currentScope: canvas.scope(),
      ...extra,
    });
  const read = dispatch('read_live_canvas', {}, 'call-1');
  assert.equal(read.ok, true);
  assert.equal(read.tool, 'read_live_canvas');
  assert.equal(read.callId, 'call-1');
  assert.deepEqual(read.scope, { productionId: 'prod-a', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 });

  const replay = dispatch('read_live_canvas', {}, 'call-1');
  assert.equal(replay.ok, false);
  assert.equal(replay.code, 'tool.replay');

  const patch = dispatch('canvas-patch', { baseRevision: 0, requestId: 'req-1', ops: [RECT_OP] }, 'call-2');
  assert.equal(patch.ok, true);
  assert.equal(patch.pendingRevision, 1);
  assert.equal(patch.approvalRequired, true);
  // read_live_canvas never returns pending draft contents.
  const pendingRead = dispatch('read_live_canvas', {}, 'call-3');
  assert.equal(pendingRead.ok, true);
  assert.equal((pendingRead.result as { hasPending: boolean }).hasPending, true);
  assert.doesNotMatch(JSON.stringify(pendingRead.result), /"box"/);

  const budget = dispatch('read_show_state', {}, 'call-4');
  assert.equal(budget.ok, false);
  assert.equal(budget.code, 'tool.budget');

  const limited = registry.issueGrant({
    sessionGeneration: 1,
    productionId: 'prod-a',
    productionRevision: 1,
    activationEpoch: 1,
    allowedTools: ['read_show_state'],
  });
  const denied = dispatch('canvas-patch', { baseRevision: 1, requestId: 'req-2', ops: [RECT_OP] }, 'call-5', { grantId: limited.id });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'capability.denied');

  const staleGrant = registry.issueGrant({
    sessionGeneration: 1,
    productionId: 'prod-a',
    productionRevision: 1,
    activationEpoch: 1,
    allowedTools: ['read_show_state'],
  });
  canvas.setSessionGeneration(2);
  const stale = registry.dispatch({
    tool: 'read_show_state',
    arguments: {},
    callId: 'call-6',
    grantId: staleGrant.id,
    deps,
    safety: deps.liveSafety,
    currentScope: canvas.scope(),
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'generation.stale');

  const stoppedState = transition(state, deck, { type: 'emergency-stop' }).state;
  const stopped = makeDeps(stoppedState, createLiveCanvas({
    initialScope: { productionId: 'prod-a', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 },
  }));
  const stopGrant = registry.issueGrant({
    sessionGeneration: 1,
    productionId: 'prod-a',
    productionRevision: 1,
    activationEpoch: 1,
    allowedTools: SHOW_TOOL_NAMES,
  });
  const stopRead = registry.dispatch({
    tool: 'read_live_canvas',
    arguments: {},
    callId: 'call-7',
    grantId: stopGrant.id,
    deps: stopped.deps,
    safety: stopped.deps.liveSafety,
    currentScope: stopped.canvas.scope(),
  });
  assert.equal(stopRead.ok, true, 'read-only tools remain available under STOP');
  const stopPatch = registry.dispatch({
    tool: 'canvas-patch',
    arguments: { baseRevision: 0, requestId: 'req-stop', ops: [RECT_OP] },
    callId: 'call-8',
    grantId: stopGrant.id,
    deps: stopped.deps,
    safety: stopped.deps.liveSafety,
    currentScope: stopped.canvas.scope(),
  });
  assert.equal(stopPatch.ok, false);
  assert.equal(stopPatch.code, 'safety.stop');
  assert.equal(stopped.canvas.directorState().pendingRevision, null);

  const revokeGrant = registry.issueGrant({
    sessionGeneration: 1,
    productionId: 'prod-a',
    productionRevision: 1,
    activationEpoch: 1,
  });
  assert.equal(registry.revoke(revokeGrant.id, 'session closed'), true);
  const revoked = registry.dispatch({
    tool: 'read_show_state',
    arguments: {},
    callId: 'call-9',
    grantId: revokeGrant.id,
    deps,
    safety: deps.liveSafety,
    currentScope: canvas.scope(),
  });
  assert.equal(revoked.ok, false);
  assert.equal(revoked.code, 'grant.revoked');

  const unknown = registry.dispatch({
    tool: 'read_show_state',
    arguments: {},
    callId: 'call-10',
    grantId: 'missing-grant',
    deps,
    safety: deps.liveSafety,
  });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, 'grant.unknown');
  at += 1;
});

test('tool results are bounded and request_show_action supports validated live-canvas undo and clear', () => {
  const state = initialStage(deck);
  const { deps, canvas } = makeDeps(state);
  const patch = executeShowTool('canvas-patch', JSON.stringify({ baseRevision: 0, requestId: 'base', ops: [RECT_OP] }), deps);
  assert.equal(patch.ok, true);
  const approve = canvas.approve(1, deps.liveSafety);
  assert.equal(approve.ok, true);
  const undo = executeShowTool('request_show_action', '{"action":"live-canvas-undo"}', deps);
  assert.equal(undo.ok, true);
  assert.equal(canvas.directorState().approved, null);
  assert.equal(canvas.directorState().approvedRevision, 2);
  const clear = executeShowTool('request_show_action', '{"action":"live-canvas-clear"}', deps);
  assert.equal(clear.ok, true);

  const huge = 'x'.repeat(MAX_TOOL_RESULT_BYTES * 2);
  const bounded = boundToolResult({ value: huge });
  assert.equal(bounded.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(bounded.value), 'utf8') <= MAX_TOOL_RESULT_BYTES);
  assert.equal(toOllamaToolDefinitions().length, SHOW_TOOL_DEFINITIONS.length);
  assert.deepEqual(toOllamaToolDefinitions().map((tool) => tool.function.name).sort(), [...SHOW_TOOL_NAMES].sort());
  assert.ok(toResponsesToolDefinitions().every((tool) => tool.type === 'function' && tool.strict === false));
  assert.deepEqual(toResponsesToolDefinitions().map((tool) => tool.name).sort(), [...SHOW_TOOL_NAMES].sort());
});
