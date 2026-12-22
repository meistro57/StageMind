import test from 'node:test';
import assert from 'node:assert/strict';
import { CanvasStudioController, startCanvasStudio } from '../scripts/canvas-studio.ts';
import { createSimulatorProvider, SIMULATOR_MODEL_ID } from '../server/conversation-simulator.ts';
import { createRemoteTextProvider } from '../server/remote-text-provider.ts';
import type { AiProvider, ProviderChatResponse } from '../server/ai-provider-types.ts';
import { PROVIDER_ENV_KEYS, withoutEnv } from './helpers/test-env.ts';

async function post(base: string, path: string, body: unknown, origin = base) {
  return fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify(body ?? {}),
  });
}

function offlineProviders(): AiProvider[] {
  const simulator = createSimulatorProvider();
  const remote = createRemoteTextProvider({ apiKey: '', fetch: async () => new Response('{}', { status: 500 }) });
  return [simulator, remote];
}

test('studio conversation HTTP routes expose providers, chat, selection, approval, clear and stop behavior', async () => {
  // Provider readiness is decided by the environment unless the controller is
  // given explicit keys. Run this test against a controlled environment so a
  // developer's .env (or CI with a dummy key) cannot flip 'not-configured' to
  // 'ready' and turn a green suite into a false failure (issue #60 item 1).
  await withoutEnv(PROVIDER_ENV_KEYS, async () => {
  const controller = new CanvasStudioController({ providers: offlineProviders(), defaultProviderId: 'simulator' });
  const studio = await startCanvasStudio({ port: 0, controller });
  const base = `http://127.0.0.1:${studio.port}`;
  try {
    const providers = await (await fetch(`${base}/api/studio/ai/providers`)).json();
    assert.equal(providers.providers.length, 3);
    const simulator = providers.providers.find((entry: any) => entry.id === 'simulator');
    assert.equal(simulator.state, 'ready');
    assert.equal(simulator.simulated, true);
    assert.equal(simulator.selectedModel, SIMULATOR_MODEL_ID);
    const remote = providers.providers.find((entry: any) => entry.id === 'remote');
    assert.equal(remote.state, 'not-configured');
    assert.match(remote.message, /server-side|TEXT_PROVIDER_API_KEY/i);
    const live = providers.providers.find((entry: any) => entry.id === 'gpt-live');
    assert.equal(live.kind, 'live');
    assert.equal(live.state, 'not-configured');
    assert.match(live.message, /OPENAI_API_KEY|not configured/i);

    const selectedRemote = await post(base, '/api/studio/ai/provider', { providerId: 'remote', model: 'gpt-5.4-mini' });
    assert.equal(selectedRemote.status, 200);
    const selectedRemoteBody = await selectedRemote.json();
    assert.equal(selectedRemoteBody.ok, true);
    assert.equal(selectedRemoteBody.conversation.providerId, 'remote');
    assert.equal(selectedRemoteBody.conversation.providerStatus.state, 'not-configured');
    const invalidModel = await post(base, '/api/studio/ai/provider', { providerId: 'remote', model: 'not a model!' });
    assert.equal(invalidModel.status, 409);
    const unknown = await post(base, '/api/studio/ai/provider', { providerId: 'missing' });
    assert.equal(unknown.status, 409);
    const backToSimulator = await post(base, '/api/studio/ai/provider', { providerId: 'simulator' });
    assert.equal(backToSimulator.status, 200);
    assert.equal((await backToSimulator.json()).conversation.providerId, 'simulator');

    const invalid = await post(base, '/api/studio/chat', { message: '' });
    assert.equal(invalid.status, 400);
    const tooLong = await post(base, '/api/studio/chat', { message: 'x'.repeat(4001) });
    assert.equal(tooLong.status, 400);

    const draw = await post(base, '/api/studio/chat', { message: 'Draw a rectangle.' });
    assert.equal(draw.status, 200);
    const drawBody = await draw.json();
    assert.equal(drawBody.ok, true);
    assert.equal(drawBody.simulated, true);
    assert.match(drawBody.reply, /^Simulated assistant:/);
    assert.equal(drawBody.state.snapshot.pendingRevision, 1);
    assert.equal(drawBody.conversation.providerId, 'simulator');
    assert.equal(drawBody.conversation.pendingApproval.awaitingApproval, true);
    assert.equal(drawBody.conversation.toolActivity.length, 1);
    assert.equal(drawBody.conversation.toolActivity[0].tool, 'canvas-patch');
    assert.equal(drawBody.conversation.toolActivity[0].approvalRequired, true);
    assert.ok(drawBody.conversation.messages.some((message: any) => message.simulated === true));

    const approve = await post(base, '/api/studio/director', { action: 'approve', revision: 1 });
    assert.equal(approve.status, 200);
    const approvedState = (await approve.json()).state;
    const rectId = approvedState.documents.approved.components[0].elements[0].id as string;

    const selection = await post(base, '/api/studio/selection', { elementId: rectId, source: 'approved' });
    assert.equal(selection.status, 200);
    assert.equal((await selection.json()).conversation.references.selectedElementId, rectId);

    const move = await post(base, '/api/studio/chat', { message: 'Change its colour to red.', selectedElementId: rectId, selectedSource: 'approved' });
    assert.equal(move.status, 200);
    const moveBody = await move.json();
    assert.equal(moveBody.ok, true);
    assert.equal(moveBody.state.snapshot.pendingRevision, 2);
    assert.equal(moveBody.conversation.toolActivity.at(-1).affectedIds.includes(rectId), true);
    assert.equal(moveBody.conversation.toolActivity.at(-1).pendingRevision, 2);
    assert.equal(moveBody.conversation.toolActivity.at(-1).approvalRequired, true);
    assert.ok(moveBody.conversation.references.lastDrawingRevision);
    assert.equal(moveBody.conversation.references.lastDrawingRevision.state, 'pending');

    const beforeClear = moveBody.state;
    const cleared = await post(base, '/api/studio/conversation/clear', {});
    assert.equal(cleared.status, 200);
    const clearedBody = await cleared.json();
    assert.equal(clearedBody.conversation.messages.length, 0);
    assert.equal(clearedBody.conversation.toolActivity.length, 0);
    assert.equal(clearedBody.state.snapshot.pendingRevision, beforeClear.snapshot.pendingRevision);
    assert.equal(clearedBody.state.snapshot.approvedRevision, beforeClear.snapshot.approvedRevision);
    assert.deepEqual(clearedBody.state.documents.approved, beforeClear.documents.approved);
    assert.deepEqual(clearedBody.state.documents.pending, beforeClear.documents.pending);

    const inspect = await post(base, '/api/studio/chat', { message: 'Inspect the drawing.' });
    assert.equal(inspect.status, 200);
    assert.match((await inspect.json()).reply, /Approved revision 1/);

    const stop = await post(base, '/api/studio/stage', { command: { type: 'emergency-stop' } });
    assert.equal(stop.status, 200);
    const stoppedChat = await post(base, '/api/studio/chat', { message: 'Add a circle.' });
    assert.equal(stoppedChat.status, 200);
    const stoppedBody = await stoppedChat.json();
    assert.equal(stoppedBody.ok, true);
    assert.equal(stoppedBody.state.snapshot.pendingRevision, 2);
    assert.equal(stoppedBody.conversation.toolActivity.at(-1).code, 'safety.stop');
  } finally {
    await studio.close();
  }
  });
});

test('studio chat cancels an in-flight provider request and preserves provider errors for recovery', async () => {
  let mode: 'slow' | 'error' | 'ok' = 'slow';
  let calls = 0;
  const flaky: AiProvider = {
    id: 'simulator',
    label: 'Flaky fixture provider',
    kind: 'simulated',
    simulated: true,
    defaultModel: SIMULATOR_MODEL_ID,
    async status() {
      return {
        id: 'simulator', label: 'Flaky fixture provider', kind: 'simulated', state: 'ready', message: 'Fixture ready.',
        simulated: true, selectedModel: SIMULATOR_MODEL_ID,
        models: [{ id: SIMULATOR_MODEL_ID, name: SIMULATOR_MODEL_ID, local: true, capabilities: ['tools'], toolsCapable: true, selectable: true }],
        toolsCapable: true, lastCheckedAt: 1,
      };
    },
    async chat(): Promise<ProviderChatResponse> {
      calls += 1;
      if (mode === 'slow') {
        await new Promise((resolve) => setTimeout(resolve, 120));
        return { model: SIMULATOR_MODEL_ID, text: '', simulated: true, toolCalls: [{ id: `slow-${calls}`, name: 'canvas-patch', arguments: JSON.stringify({ baseRevision: 0, requestId: `slow-${calls}`, ops: [{ op: 'add', element: { id: 'slow-box', kind: 'rect', x: 10, y: 10, w: 20, h: 20, fill: 'ok' } }] }) }] };
      }
      if (mode === 'error') throw new Error('fixture provider failure');
      return { model: SIMULATOR_MODEL_ID, text: 'Recovered.', simulated: true, toolCalls: [] };
    },
  };
  const controller = new CanvasStudioController({ providers: [flaky], defaultProviderId: 'simulator' });
  const studio = await startCanvasStudio({ port: 0, controller });
  const base = `http://127.0.0.1:${studio.port}`;
  try {
    const slow = post(base, '/api/studio/chat', { message: 'Start a slow patch.' });
    const deadline = Date.now() + 1000;
    while (Date.now() < deadline) {
      const conv = await (await fetch(`${base}/api/studio/conversation`)).json();
      if (conv.conversation.generationState === 'generating') break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const cancel = await post(base, '/api/studio/chat/cancel', {});
    assert.equal(cancel.status, 200);
    assert.equal((await cancel.json()).cancelled, true);
    const slowResponse = await slow;
    assert.equal(slowResponse.status, 200);
    const slowBody = await slowResponse.json();
    assert.equal(slowBody.cancelled, true);
    assert.equal(controller.state().snapshot.pendingRevision, null);
    assert.equal(controller.conversationState().generationState, 'cancelled');

    mode = 'error';
    const failed = await post(base, '/api/studio/chat', { message: 'Fail now.' });
    assert.equal(failed.status, 502);
    const failedBody = await failed.json();
    assert.equal(failedBody.ok, false);
    assert.match(failedBody.error, /fixture provider failure/);
    assert.ok(failedBody.conversation.messages.some((message: any) => message.error === true));

    mode = 'ok';
    const recovered = await post(base, '/api/studio/chat', { message: 'Recover.' });
    assert.equal(recovered.status, 200);
    const recoveredBody = await recovered.json();
    assert.equal(recoveredBody.ok, true);
    assert.equal(recoveredBody.reply, 'Recovered.');
    assert.equal(recoveredBody.conversation.generationState, 'idle');
    assert.ok(recoveredBody.conversation.messages.length >= 5);
  } finally {
    await studio.close();
  }
});
