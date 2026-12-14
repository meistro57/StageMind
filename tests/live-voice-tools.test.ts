import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveVoiceToolAdapter } from '../server/live-voice-tools.ts';
import { createShowToolRegistry, SHOW_TOOL_NAMES, toResponsesToolDefinitions, type ShowToolDeps } from '../server/show-tools.ts';
import { createLiveCanvas } from '../server/live-visual.ts';
import { initialStage, transition, type Deck } from '../server/stage.ts';
import {
  EVENTS,
  functionCallOutputEvent,
  responseCreateEvent,
  sessionConfiguration,
} from '../server/protocol.ts';

const deck: Deck = {
  slides: [
    { sceneId: 'opening', title: 'Opening', body: 'Welcome' },
    { sceneId: 'problem', title: 'Problem', body: 'Problem' },
  ],
};

const RECT_OP = { op: 'add', element: { id: 'live-box', kind: 'rect', x: 24, y: 24, w: 100, h: 60, fill: 'accent' } };

function liveSetup() {
  const canvas = createLiveCanvas({
    initialScope: { productionId: 'prod-a', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 },
  });
  let state = initialStage(deck);
  let safety = { stopped: false, muted: false, mode: 'discuss' };
  const depsFor = (): ShowToolDeps & { liveSafety: typeof safety } => ({
    deck,
    state,
    enabled: true,
    visuals: [],
    liveCanvas: canvas,
    liveSafety: { ...safety },
    apply(command) {
      const result = transition(state, deck, command);
      if (result.changed) state = result.state;
      return { ok: result.changed, status: result.changed ? 200 : 409, body: { changed: result.changed, refused: result.refused } };
    },
  });
  canvas.syncSafety({ stopped: false, mode: 'discuss' });
  canvas.setAuthoring(true);
  return {
    canvas,
    setStopped() {
      state = transition(state, deck, { type: 'emergency-stop' }).state;
      safety = { stopped: state.stopped, muted: state.muted, mode: state.mode };
      canvas.syncSafety({ stopped: state.stopped, mode: state.mode });
    },
    resolveDeps() {
      return { deps: depsFor(), scope: canvas.scope(), safety: { ...safety } };
    },
  };
}

const responseEvent = (inner: Record<string, unknown>, delegationId = 'dlg_1') => ({
  type: EVENTS.responseEvent,
  event_id: `evt_${String(inner.type)}_${String(inner.response_id ?? 'r')}`,
  delegation_id: delegationId,
  event: inner,
});

const responseCreatedEvent = (responseId: string, delegationId = 'dlg_1') => responseEvent({
  type: 'response.created',
  response_id: responseId,
  response: { id: responseId, output: [] },
}, delegationId);

const functionCallEvent = (callId: string, name: string, args: unknown, responseId = 'resp_1', itemId = `fc_${callId}`) => responseEvent({
  type: 'response.output_item.done',
  response_id: responseId,
  item: {
    type: 'function_call',
    id: itemId,
    call_id: callId,
    name,
    arguments: typeof args === 'string' ? args : JSON.stringify(args),
  },
});

const responseCompletedEvent = (responseId = 'resp_1', output: unknown[] = [], delegationId = 'dlg_1') => responseEvent({
  type: 'response.completed',
  response_id: responseId,
  response: { id: responseId, output },
}, delegationId);

function outputsFrom(actions: Array<{ type: string; item?: unknown }>): any[] {
  return actions.filter((action) => action.type === EVENTS.responseItemCreate).map((action) => action.item as any);
}

test('responses delegation config advertises the shared show-tool definitions without client-delegation regression', () => {
  const defaultConfig = sessionConfiguration({ liveModel: 'gpt-live-1.1' }) as any;
  assert.deepEqual(defaultConfig.delegation, { type: 'client' });
  assert.equal(defaultConfig.tools, undefined);
  const config = sessionConfiguration({
    liveModel: 'gpt-live-1.1',
    delegation: 'responses',
    backendModel: 'gpt-5.4-mini',
    tools: toResponsesToolDefinitions(),
  }) as any;
  assert.equal(config.delegation.type, 'responses');
  assert.equal(config.delegation.responses.parallel_tool_calls, true);
  assert.deepEqual(
    config.delegation.responses.tools.map((tool: any) => tool.name).sort(),
    [...SHOW_TOOL_NAMES].sort(),
  );
  assert.ok(config.delegation.responses.tools.every((tool: any) => tool.strict === false));
  assert.deepEqual(functionCallOutputEvent('call_1', { ok: true }, 'evt_1'), {
    type: 'response.item.create',
    event_id: 'evt_1',
    item: { type: 'function_call_output', call_id: 'call_1', output: '{"ok":true}' },
  });
  assert.deepEqual(responseCreateEvent('continue_1'), { type: 'response.create', event_id: 'continue_1' });
  assert.throws(() => functionCallOutputEvent('', {}), /call_id/);
});

test('live voice adapter collects multiple nested function calls from one response and continues exactly once after empty response.completed output', () => {
  const setup = liveSetup();
  const registry = createShowToolRegistry();
  const grant = registry.issueGrant({
    sessionGeneration: 1,
    productionId: 'prod-a',
    productionRevision: 1,
    activationEpoch: 1,
    allowedTools: SHOW_TOOL_NAMES,
  });
  const adapter = createLiveVoiceToolAdapter({
    registry,
    grantId: grant.id,
    resolveDeps: () => setup.resolveDeps(),
  });

  const created = adapter.handleEvent(responseCreatedEvent('resp_multi') as any);
  assert.equal(created.handled, true);
  assert.equal(created.actions.length, 0);

  const first = adapter.handleEvent(functionCallEvent('call_1', 'canvas-patch', { baseRevision: 0, requestId: 'live-patch-1', ops: [RECT_OP] }, 'resp_multi'));
  assert.equal(first.handled, true);
  assert.equal(first.processedCalls.length, 1);
  assert.equal(first.processedCalls[0]!.ok, true);
  assert.equal(first.actions.length, 0, 'results wait for the response to complete so every call is returned before one continuation');
  assert.equal(setup.canvas.directorState().pendingRevision, 1);

  const second = adapter.handleEvent(functionCallEvent('call_2', 'read_live_canvas', {}, 'resp_multi'));
  assert.equal(second.handled, true);
  assert.equal(second.processedCalls[0]!.ok, true);
  assert.equal(second.actions.length, 0);

  const completed = adapter.handleEvent(responseCompletedEvent('resp_multi', []) as any);
  assert.equal(completed.handled, true);
  const outputs = outputsFrom(completed.actions);
  assert.equal(outputs.length, 2, 'every required tool result is returned');
  assert.deepEqual(outputs.map((item) => item.call_id), ['call_1', 'call_2'], 'call_id correlation is preserved for all calls');
  const patchOutput = JSON.parse(outputs[0]!.output);
  assert.equal(patchOutput.ok, true);
  assert.equal(patchOutput.callId, 'call_1');
  assert.equal(patchOutput.pendingRevision, 1);
  assert.equal(patchOutput.approvalRequired, true);
  const readOutput = JSON.parse(outputs[1]!.output);
  assert.equal(readOutput.ok, true);
  assert.equal(JSON.stringify(readOutput).includes('live-box'), false, 'approved read must not include pending draft contents');
  const creates = completed.actions.filter((action) => action.type === EVENTS.responseCreate);
  assert.equal(creates.length, 1, 'exactly one response.create continuation per response');
  assert.equal(completed.actions[completed.actions.length - 1]!.type, EVENTS.responseCreate, 'all results precede the continuation');

  const duplicateCompleted = adapter.handleEvent(responseCompletedEvent('resp_multi', []) as any);
  assert.equal(duplicateCompleted.actions.length, 0, 'duplicate empty response.completed produces no actions');
  assert.equal(duplicateCompleted.processedCalls.length, 0);

  const duplicateCall = adapter.handleEvent(functionCallEvent('call_1', 'canvas-patch', { baseRevision: 0, requestId: 'live-patch-1', ops: [RECT_OP] }, 'resp_multi'));
  assert.equal(duplicateCall.duplicate, true);
  assert.equal(duplicateCall.actions.length, 0);
  assert.equal(setup.canvas.directorState().pendingRevision, 1);

  const duplicateItem = adapter.handleEvent(functionCallEvent('call_3', 'read_live_canvas', {}, 'resp_multi', 'fc_call_1'));
  assert.equal(duplicateItem.duplicate, true);
  assert.equal(duplicateItem.actions.length, 0);

  const textOnlyCreated = adapter.handleEvent(responseCreatedEvent('resp_text') as any);
  assert.equal(textOnlyCreated.handled, true);
  const textOnlyCompleted = adapter.handleEvent(responseCompletedEvent('resp_text', []) as any);
  assert.equal(textOnlyCompleted.actions.length, 0, 'empty response.completed without calls does not send response.create');
  assert.equal(textOnlyCompleted.processedCalls.length, 0);

  const nextRound = adapter.handleEvent(functionCallEvent('call_4', 'read_show_state', {}, 'resp_round_2'));
  assert.equal(nextRound.processedCalls[0]!.ok, true);
  const nextCompleted = adapter.handleEvent(responseCompletedEvent('resp_round_2', []) as any);
  assert.equal(outputsFrom(nextCompleted.actions).length, 1);
  assert.equal(outputsFrom(nextCompleted.actions)[0]!.call_id, 'call_4');
  assert.equal(nextCompleted.actions.filter((action) => action.type === EVENTS.responseCreate).length, 1);
});

test('live voice adapter handles calls included in response.completed output arrays without duplicates', () => {
  const setup = liveSetup();
  const registry = createShowToolRegistry();
  const grant = registry.issueGrant({
    sessionGeneration: 1,
    productionId: 'prod-a',
    productionRevision: 1,
    activationEpoch: 1,
    allowedTools: SHOW_TOOL_NAMES,
  });
  const adapter = createLiveVoiceToolAdapter({ registry, grantId: grant.id, resolveDeps: () => setup.resolveDeps() });
  const completed = adapter.handleEvent(responseCompletedEvent('resp_output', [
    { type: 'function_call', id: 'fc_a', call_id: 'call_a', name: 'read_show_state', arguments: '{}' },
    { type: 'function_call', id: 'fc_b', call_id: 'call_b', name: 'read_show_outline', arguments: '{}' },
  ]) as any);
  assert.equal(completed.processedCalls.length, 2);
  const outputs = outputsFrom(completed.actions);
  assert.deepEqual(outputs.map((item) => item.call_id), ['call_a', 'call_b']);
  assert.equal(completed.actions.filter((action) => action.type === EVENTS.responseCreate).length, 1);
});

test('live voice adapter rejects malformed and unknown calls and preserves pending versus approved isolation', () => {
  const setup = liveSetup();
  const registry = createShowToolRegistry();
  const grant = registry.issueGrant({
    sessionGeneration: 1,
    productionId: 'prod-a',
    productionRevision: 1,
    activationEpoch: 1,
    allowedTools: SHOW_TOOL_NAMES,
  });
  const adapter = createLiveVoiceToolAdapter({ registry, grantId: grant.id, resolveDeps: () => setup.resolveDeps() });

  const invalid = adapter.handleEvent(functionCallEvent('call_invalid', 'read_show_state', { extra: true }, 'resp_invalid'));
  assert.equal(invalid.processedCalls[0]!.ok, false);
  assert.equal(invalid.processedCalls[0]!.code, 'arguments.invalid');
  const invalidCompleted = adapter.handleEvent(responseCompletedEvent('resp_invalid', []) as any);
  const invalidOutput = JSON.parse(outputsFrom(invalidCompleted.actions)[0]!.output);
  assert.equal(invalidOutput.ok, false);
  assert.equal(invalidOutput.code, 'arguments.invalid');

  const unknown = adapter.handleEvent(functionCallEvent('call_unknown', 'shell-exec', {}, 'resp_unknown'));
  assert.equal(unknown.processedCalls[0]!.code, 'tool.unknown');
  const unknownCompleted = adapter.handleEvent(responseCompletedEvent('resp_unknown', []) as any);
  assert.equal(JSON.parse(outputsFrom(unknownCompleted.actions)[0]!.output).code, 'tool.unknown');

  adapter.handleEvent(functionCallEvent('call_patch', 'canvas-patch', { baseRevision: 0, requestId: 'isolation-patch', ops: [RECT_OP] }, 'resp_patch'));
  assert.equal(setup.canvas.directorState().pendingRevision, 1);
  assert.equal(setup.canvas.directorState().approved, null);
  adapter.handleEvent(responseCompletedEvent('resp_patch', []) as any);

  adapter.handleEvent(functionCallEvent('call_read_pending', 'read_live_canvas', {}, 'resp_read_pending'));
  const readPendingCompleted = adapter.handleEvent(responseCompletedEvent('resp_read_pending', []) as any);
  const pendingRead = JSON.parse(outputsFrom(readPendingCompleted.actions)[0]!.output);
  assert.equal(pendingRead.ok, true);
  assert.equal(pendingRead.pendingRevision, 1);
  assert.equal(JSON.stringify(pendingRead).includes('live-box'), false);

  const approved = setup.canvas.approve(1, { stopped: false, muted: false, mode: 'discuss' });
  assert.equal(approved.ok, true);
  assert.equal(setup.canvas.directorState().pendingRevision, null);
  adapter.handleEvent(functionCallEvent('call_read_approved', 'read_live_canvas', {}, 'resp_read_approved'));
  const readApprovedCompleted = adapter.handleEvent(responseCompletedEvent('resp_read_approved', []) as any);
  const approvedRead = JSON.parse(outputsFrom(readApprovedCompleted.actions)[0]!.output);
  assert.equal(approvedRead.ok, true);
  assert.equal(approvedRead.approvedRevision, 1);
  assert.equal(JSON.stringify(approvedRead).includes('live-box'), true, 'approved drawing is readable after director approval');

  assert.equal(adapter.handleEvent({ type: 'session.delegation.created', delegation: { target: 'responses', response_id: 'resp_1' } }).handled, false);
  assert.equal(adapter.handleEvent({ type: 'session.output_transcript.delta', delta: 'hi' }).handled, false);
});

test('live voice adapter enforces generation fencing, STOP, grant revocation, and drops delayed events from expired sessions', () => {
  const setup = liveSetup();
  const registry = createShowToolRegistry();
  const grant = registry.issueGrant({
    sessionGeneration: 1,
    productionId: 'prod-a',
    productionRevision: 1,
    activationEpoch: 1,
    allowedTools: SHOW_TOOL_NAMES,
  });
  const adapter = createLiveVoiceToolAdapter({ registry, grantId: grant.id, resolveDeps: () => setup.resolveDeps() });

  setup.setStopped();
  const stopped = adapter.handleEvent(functionCallEvent('call_stop', 'canvas-patch', { baseRevision: 0, requestId: 'stop-patch', ops: [RECT_OP] }, 'resp_stop'));
  const stoppedCompleted = adapter.handleEvent(responseCompletedEvent('resp_stop', []) as any);
  const stoppedOutput = JSON.parse(outputsFrom(stoppedCompleted.actions)[0]!.output);
  assert.equal(stopped.processedCalls[0]!.code, 'safety.stop');
  assert.equal(stoppedOutput.ok, false);
  assert.equal(stoppedOutput.code, 'safety.stop');
  assert.equal(setup.canvas.directorState().pendingRevision, null);

  setup.canvas.setSessionGeneration(2);
  adapter.handleEvent(functionCallEvent('call_stale', 'read_live_canvas', {}, 'resp_stale'));
  const staleCompleted = adapter.handleEvent(responseCompletedEvent('resp_stale', []) as any);
  const staleOutput = JSON.parse(outputsFrom(staleCompleted.actions)[0]!.output);
  assert.equal(staleOutput.ok, false);
  assert.equal(staleOutput.code, 'generation.stale');

  const freshGrant = registry.issueGrant({
    sessionGeneration: 2,
    productionId: 'prod-a',
    productionRevision: 1,
    activationEpoch: 1,
    allowedTools: SHOW_TOOL_NAMES,
  });
  const freshAdapter = createLiveVoiceToolAdapter({ registry, grantId: freshGrant.id, resolveDeps: () => setup.resolveDeps() });
  registry.revoke(freshGrant.id, 'session closed');
  freshAdapter.handleEvent(functionCallEvent('call_revoked', 'read_show_state', {}, 'resp_revoked'));
  const revokedCompleted = freshAdapter.handleEvent(responseCompletedEvent('resp_revoked', []) as any);
  const revokedOutput = JSON.parse(outputsFrom(revokedCompleted.actions)[0]!.output);
  assert.equal(revokedOutput.ok, false);
  assert.equal(revokedOutput.code, 'grant.revoked');

  const pendingBeforeExpiry = adapter.handleEvent(functionCallEvent('call_delayed', 'canvas-patch', { baseRevision: 0, requestId: 'delayed-patch', ops: [RECT_OP] }, 'resp_delayed'));
  assert.equal(pendingBeforeExpiry.actions.length, 0);
  adapter.expire('session closed');
  assert.equal(adapter.isExpired(), true);
  const delayedCompleted = adapter.handleEvent(responseCompletedEvent('resp_delayed', []) as any);
  assert.equal(delayedCompleted.expired, true);
  assert.equal(delayedCompleted.handled, true);
  assert.equal(delayedCompleted.actions.length, 0, 'expired session emits no delayed tool results or continuation');
  assert.equal(delayedCompleted.processedCalls.length, 0);
  const delayedCall = adapter.handleEvent(functionCallEvent('call_after_expiry', 'canvas-patch', { baseRevision: 0, requestId: 'after-patch', ops: [RECT_OP] }, 'resp_after'));
  assert.equal(delayedCall.expired, true);
  assert.equal(delayedCall.actions.length, 0);
  assert.equal(setup.canvas.directorState().pendingRevision, null, 'expired session cannot mutate canvas state');
});
