import test from 'node:test';
import assert from 'node:assert/strict';
import { CanvasStudioController } from '../scripts/canvas-studio.ts';
import { createSimulatorProvider, SIMULATOR_COMMANDS, SIMULATOR_MODEL_ID } from '../server/conversation-simulator.ts';
import { createOllamaProvider } from '../server/ollama-provider.ts';
import { createRemoteTextProvider } from '../server/remote-text-provider.ts';
import {
  ProviderCancelledError,
  ProviderTimeoutError,
  type AiProvider,
  type ProviderChatRequest,
  type ProviderChatResponse,
  type ProviderStatus,
} from '../server/ai-provider-types.ts';
import { resolveConversationReference } from '../server/ai-conversation.ts';

const RECT_OP = { op: 'add', element: { id: 'manual-box', kind: 'rect', x: 40, y: 40, w: 100, h: 80, fill: 'accent' } };

function sketchElements(document: any): any[] {
  const component = document?.components?.find((entry: any) => entry.kind === 'sketch');
  return component?.elements ?? [];
}

function approvePending(controller: CanvasStudioController): number {
  const revision = controller.state().snapshot.pendingRevision;
  assert.notEqual(revision, null, 'expected a pending revision to approve');
  const outcome = controller.performInteractive({ kind: 'director', action: 'approve', revision: revision as number });
  assert.equal(outcome.actual.ok, true, `approve failed: ${outcome.actual.refused ?? outcome.actual.error}`);
  return revision as number;
}

function mockProvider(
  handler: (request: ProviderChatRequest) => Promise<ProviderChatResponse> | ProviderChatResponse,
  options: { id?: AiProvider['id']; simulated?: boolean; label?: string; model?: string } = {},
): AiProvider {
  const id = options.id ?? 'simulator';
  const model = options.model ?? SIMULATOR_MODEL_ID;
  return {
    id,
    label: options.label ?? 'Mock Provider',
    kind: id === 'simulator' ? 'simulated' : id === 'ollama' ? 'local' : 'remote',
    simulated: options.simulated ?? true,
    defaultModel: model,
    async status(): Promise<ProviderStatus> {
      return {
        id,
        label: options.label ?? 'Mock Provider',
        kind: id === 'simulator' ? 'simulated' : id === 'ollama' ? 'local' : 'remote',
        state: 'ready',
        message: 'Mock provider ready.',
        simulated: options.simulated ?? true,
        selectedModel: model,
        models: [{ id: model, name: model, local: true, capabilities: ['tools'], toolsCapable: true, selectable: true }],
        toolsCapable: true,
        lastCheckedAt: 1,
      };
    },
    async chat(request) {
      return handler(request);
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

test('the offline simulator supports every documented command and clearly labels simulated responses', async () => {
  const controller = new CanvasStudioController();
  const statuses = await controller.conversationProviders();
  const simulator = statuses.find((entry) => entry.id === 'simulator');
  assert.equal(simulator?.simulated, true);
  assert.match(simulator?.message ?? '', /not a real AI model/i);
  assert.deepEqual([...SIMULATOR_COMMANDS], [
    'Draw a rectangle.',
    'Add a circle.',
    'Draw the solar system.',
    'Show the AI memory diagram.',
    'Move the selected object.',
    'Change its colour.',
    'Undo the last change.',
    'Inspect the drawing.',
    'Clear the canvas.',
  ]);

  let result = await controller.chat({ message: 'Draw a rectangle.' });
  assert.equal(result.ok, true);
  assert.equal(result.simulated, true);
  assert.match(result.reply, /^Simulated assistant:/);
  assert.equal(controller.state().snapshot.pendingRevision, 1);
  assert.equal(controller.state().snapshot.approvedRevision, 0);
  assert.equal(controller.conversationState().pendingApproval.awaitingApproval, true);
  assert.ok(controller.conversationState().messages.every((message) => message.role === 'user' || message.simulated === true));
  approvePending(controller);
  assert.equal(controller.state().snapshot.approvedRevision, 1);
  assert.deepEqual(sketchElements(controller.state().documents.approved).map((element) => element.kind), ['rect']);

  result = await controller.chat({ message: 'Add a circle.' });
  assert.equal(result.ok, true);
  approvePending(controller);
  const circleId = sketchElements(controller.state().documents.approved).find((element) => element.kind === 'circle')!.id as string;

  result = await controller.chat({ message: 'Move the selected object.', selectedElementId: circleId, selectedSource: 'approved' });
  assert.equal(result.ok, true);
  assert.equal(controller.state().snapshot.pendingRevision, 3);
  const beforeCircle = sketchElements(controller.state().documents.approved).find((element) => element.id === circleId)!;
  const movedCircle = sketchElements(controller.state().documents.pending).find((element) => element.id === circleId)!;
  assert.ok(movedCircle.cx < beforeCircle.cx, 'move selected object shifts the selected circle left');
  approvePending(controller);

  result = await controller.chat({ message: 'Change its colour to red.' });
  assert.equal(result.ok, true);
  approvePending(controller);
  const coloured = sketchElements(controller.state().documents.approved).find((element) => element.id === circleId)!;
  assert.equal(coloured.fill, 'danger');

  result = await controller.chat({ message: 'Inspect the drawing.' });
  assert.equal(result.ok, true);
  assert.match(result.reply, /Approved revision 4/);
  assert.match(result.reply, /1 rect, 1 circle/);
  assert.match(result.reply, /Inspection findings/);

  result = await controller.chat({ message: 'Undo the last change.' });
  assert.equal(result.ok, true);
  assert.ok(controller.state().snapshot.approvedRevision > 4);

  result = await controller.chat({ message: 'Clear the canvas.' });
  assert.equal(result.ok, true);
  assert.equal(controller.state().documents.approved, null);

  const solarController = new CanvasStudioController();
  result = await solarController.chat({ message: 'Draw the solar system.' });
  assert.equal(result.ok, true);
  assert.equal(solarController.state().snapshot.pendingRevision, 1);
  const solarElements = sketchElements(solarController.state().documents.pending);
  assert.ok(solarElements.some((element) => element.kind === 'circle'));
  assert.ok(solarElements.some((element) => element.kind === 'path'));

  const diagramController = new CanvasStudioController();
  result = await diagramController.chat({ message: 'Show the AI memory diagram.' });
  assert.equal(result.ok, true);
  assert.ok(sketchElements(diagramController.state().documents.pending).some((element) => element.text === 'AI memory store'));
});

test('ambiguous and missing references request clarification without mutating arbitrary elements', async () => {
  const controller = new CanvasStudioController();
  let result = await controller.chat({ message: 'Change the previous label.' });
  assert.equal(result.ok, true);
  assert.equal(result.clarification, true);
  assert.match(result.reply, /could not find a text|No element/i);
  assert.equal(controller.state().snapshot.pendingRevision, null);

  const added = controller.performInteractive({
    kind: 'tool',
    tool: 'canvas-patch',
    arguments: {
      baseRevision: 0,
      requestId: 'two-circles',
      ops: [
        { op: 'add', element: { id: 'circle-a', kind: 'circle', cx: 120, cy: 120, r: 30, fill: 'ok' } },
        { op: 'add', element: { id: 'circle-b', kind: 'circle', cx: 320, cy: 120, r: 30, fill: 'ok' } },
      ],
    },
  });
  assert.equal(added.actual.ok, true);
  const pendingBefore = controller.state().snapshot.pendingRevision;
  const stateBefore = JSON.stringify(controller.state().documents.pending);
  result = await controller.chat({ message: 'Move that circle to the left.' });
  assert.equal(result.ok, true);
  assert.equal(result.clarification, true);
  assert.match(result.reply, /more than one circle.*circle-a.*circle-b/i);
  assert.equal(controller.state().snapshot.pendingRevision, pendingBefore);
  assert.equal(JSON.stringify(controller.state().documents.pending), stateBefore);
  const ambiguity = controller.conversationState().toolActivity.at(-1);
  assert.equal(ambiguity?.code, 'reference.ambiguous');

  result = await controller.chat({ message: 'Move that circle to the left.', selectedElementId: 'circle-b', selectedSource: 'pending' });
  assert.equal(result.ok, true);
  assert.equal(result.clarification, undefined);
  assert.equal(controller.state().snapshot.pendingRevision, 2);
  const updated = sketchElements(controller.state().documents.pending).find((element) => element.id === 'circle-b')!;
  assert.equal(updated.cx, 280);
  const other = sketchElements(controller.state().documents.pending).find((element) => element.id === 'circle-a')!;
  assert.equal(other.cx, 120);
});

test('conversation continuity resolves selected, recent and previous-label references and keeps pending separated from approved', async () => {
  const controller = new CanvasStudioController();
  await controller.chat({ message: 'Add a labelled circle.' });
  approvePending(controller);
  const pending = controller.state().documents.pending;
  assert.equal(pending, null);
  const approved = controller.state().documents.approved;
  const group = sketchElements(approved).find((element) => element.kind === 'group')!;
  assert.ok(group.children.some((child: any) => child.kind === 'text'));

  await controller.chat({ message: 'Draw a rectangle.' });
  assert.equal(controller.state().snapshot.pendingRevision, 2);
  assert.equal(controller.state().snapshot.approvedRevision, 1);
  assert.equal(controller.conversationState().pendingApproval.awaitingApproval, true);
  assert.equal(sketchElements(controller.state().documents.approved).some((element) => element.id === 'sim-rect'), false);
  const inspectPending = await controller.chat({ message: 'What did you just draw?' });
  assert.equal(inspectPending.ok, true);
  assert.match(inspectPending.reply, /pending revision 2/i);
  assert.match(inspectPending.reply, /Last action/);
  assert.match(inspectPending.reply, /1 group, 1 circle, 1 text/);

  approvePending(controller);
  await controller.chat({ message: 'Add a labelled circle.' });
  approvePending(controller);
  const labels = sketchElements(controller.state().documents.approved).flatMap((element) => element.kind === 'group' ? element.children : [element]).filter((element: any) => element.kind === 'text');
  const label = labels[labels.length - 1];
  assert.ok(label);
  const changed = await controller.chat({ message: `Change the previous label to "Updated label".` });
  assert.equal(changed.ok, true);
  approvePending(controller);
  const updatedLabel = sketchElements(controller.state().documents.approved).flatMap((element) => element.kind === 'group' ? element.children : [element]).find((element: any) => element.id === label.id);
  assert.equal(updatedLabel.text, 'Updated label');
  assert.equal(controller.conversationState().references.recentlyModified.at(-1)?.id, label.id);
  assert.ok(controller.conversationState().references.lastDrawingRevision);
  assert.ok(controller.conversationState().references.lastRequestId);

  const resolver = resolveConversationReference('Move it left', {
    selectedElementId: null,
    approved: null,
    pending: null,
    recentlyModified: [{ id: 'missing', kind: 'circle', source: 'approved', revision: 1, summary: '', updatedAtTurn: 1 }],
  });
  assert.equal(resolver.status, 'missing');
});

test('STOP prevents conversational mutations while read-only inspection still works', async () => {
  const controller = new CanvasStudioController();
  await controller.chat({ message: 'Draw a rectangle.' });
  approvePending(controller);
  const stop = controller.performInteractive({ kind: 'stage', command: { type: 'emergency-stop' } });
  assert.equal(stop.actual.ok, true);
  const before = controller.state().snapshot.approvedRevision;
  const result = await controller.chat({ message: 'Add a circle.' });
  assert.equal(result.ok, true);
  assert.match(result.reply, /refused/i);
  assert.equal(controller.state().snapshot.pendingRevision, null);
  assert.equal(controller.state().snapshot.approvedRevision, before);
  const activity = controller.conversationState().toolActivity.at(-1);
  assert.equal(activity?.ok, false);
  assert.equal(activity?.code, 'safety.stop');
  const inspect = await controller.chat({ message: 'Inspect the drawing.' });
  assert.equal(inspect.ok, true);
  assert.match(inspect.reply, /Approved revision/);
});

test('session rollover rejects stale tool calls from an in-flight generation', async () => {
  let calls = 0;
  let releaseGate: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { releaseGate = resolve; });
  const provider = mockProvider(async () => {
    calls += 1;
    if (calls === 1) {
      await gate;
      return {
        model: SIMULATOR_MODEL_ID,
        text: '',
        toolCalls: [{
          id: 'stale-call-1',
          name: 'canvas-patch',
          arguments: JSON.stringify({ baseRevision: 0, requestId: 'stale-patch', ops: [RECT_OP] }),
        }],
      };
    }
    return { model: SIMULATOR_MODEL_ID, text: 'Stale call handled.', toolCalls: [] };
  });
  const controller = new CanvasStudioController({ providers: [provider], defaultProviderId: 'simulator' });
  const promise = controller.chat({ message: 'Draw a rectangle.' });
  while (calls < 1) await settle();
  const rollover = controller.performInteractive({ kind: 'rollover', generation: 2 });
  assert.equal(rollover.actual.ok, true);
  releaseGate();
  const result = await promise;
  assert.equal(result.ok, true);
  assert.equal(controller.state().snapshot.pendingRevision, null);
  assert.equal(controller.state().snapshot.scope.sessionGeneration, 2);
  const activity = controller.conversationState().toolActivity.find((entry) => entry.callId === 'stale-call-1');
  assert.equal(activity?.ok, false);
  assert.equal(activity?.code, 'generation.stale');
});

test('cancellation, busy rejection and provider error recovery keep conversation state coherent', async () => {
  let mode: 'slow' | 'error' | 'ok' = 'slow';
  let calls = 0;
  const provider = mockProvider(async (request) => {
    calls += 1;
    if (mode === 'slow') {
      await new Promise((resolve) => setTimeout(resolve, 60));
      return {
        model: SIMULATOR_MODEL_ID,
        text: '',
        toolCalls: [{
          id: `late-call-${calls}`,
          name: 'canvas-patch',
          arguments: JSON.stringify({ baseRevision: 0, requestId: `late-${calls}`, ops: [RECT_OP] }),
        }],
      };
    }
    if (mode === 'error') throw new Error('mock provider exploded');
    return { model: SIMULATOR_MODEL_ID, text: 'Recovered response.', toolCalls: [] };
  });
  const controller = new CanvasStudioController({ providers: [provider], defaultProviderId: 'simulator' });
  const first = controller.chat({ message: 'Draw a rectangle.' });
  const busy = await controller.chat({ message: 'Second message while busy.' });
  assert.equal(busy.ok, false);
  assert.equal(busy.busy, true);
  await settle();
  const cancel = controller.cancelConversation();
  assert.equal(cancel.cancelled, true);
  const cancelled = await first;
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.cancelled, true);
  assert.equal(controller.state().snapshot.pendingRevision, null);
  assert.equal(controller.conversationState().generationState, 'cancelled');

  mode = 'error';
  const failed = await controller.chat({ message: 'Trigger an error.' });
  assert.equal(failed.ok, false);
  assert.match(failed.error ?? '', /mock provider exploded/);
  assert.equal(controller.conversationState().generationState, 'error');
  assert.ok(controller.conversationState().messages.some((message) => message.error === true));
  const historyLength = controller.conversationState().messages.length;

  mode = 'ok';
  const recovered = await controller.chat({ message: 'Try again.' });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.reply, 'Recovered response.');
  assert.equal(controller.conversationState().generationState, 'idle');
  assert.ok(controller.conversationState().messages.length > historyLength);
});

test('bounded tool loops, invalid arguments, duplicate calls and token/tool budgets are enforced', async () => {
  let calls = 0;
  const provider = mockProvider(async (request) => {
    calls += 1;
    const last = request.messages[request.messages.length - 1];
    if (calls === 1) {
      return {
        model: SIMULATOR_MODEL_ID,
        text: '',
        toolCalls: [
          { id: 'bad-args', name: 'read_show_state', arguments: JSON.stringify({ extra: true }) },
          { id: 'unknown-tool', name: 'shell-exec', arguments: '{}' },
          { id: 'dup-call', name: 'read_live_canvas', arguments: '{}' },
          { id: 'dup-call', name: 'read_live_canvas', arguments: '{}' },
        ],
        usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
      };
    }
    if (calls === 2) {
      return {
        model: SIMULATOR_MODEL_ID,
        text: '',
        toolCalls: [
          { id: 'loop-call-1', name: 'read_live_canvas', arguments: '{}' },
        ],
      };
    }
    if (calls === 3) {
      return { model: SIMULATOR_MODEL_ID, text: '', toolCalls: Array.from({ length: 8 }, (_, index) => ({ id: `burst-${index}`, name: 'read_live_canvas', arguments: '{}' })) };
    }
    return { model: SIMULATOR_MODEL_ID, text: 'Final bounded reply.', toolCalls: [] };
  });
  const controller = new CanvasStudioController({ providers: [provider], defaultProviderId: 'simulator' });
  const result = await controller.chat({ message: 'Exercise budgets.' });
  assert.equal(result.ok, true);
  assert.equal(result.reply, 'Final bounded reply.');
  assert.ok(result.toolCalls <= 6, `total tool calls ${result.toolCalls} must respect the turn budget`);
  const activity = controller.conversationState().toolActivity;
  assert.ok(activity.some((entry) => entry.code === 'arguments.invalid'));
  assert.ok(activity.some((entry) => entry.code === 'tool.unknown'));
  assert.ok(activity.some((entry) => entry.code === 'tool.replay'));
  assert.ok(activity.some((entry) => entry.code === 'tool.budget'));
  assert.equal(controller.state().snapshot.pendingRevision, null);

  let endless = 0;
  const endlessProvider = mockProvider(async () => {
    endless += 1;
    return {
      model: SIMULATOR_MODEL_ID,
      text: '',
      toolCalls: [{ id: `endless-${endless}`, name: 'read_show_state', arguments: '{}' }],
    };
  });
  const loopController = new CanvasStudioController({ providers: [endlessProvider], defaultProviderId: 'simulator' });
  const looped = await loopController.chat({ message: 'Loop forever.' });
  assert.equal(looped.ok, true);
  assert.match(looped.reply, /bounded tool loop/i);
  assert.ok(endless <= 6);
});

test('local Ollama adapter discovers local models via tags/show, filters cloud models, and uses native /api/chat tool calling', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchStub: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.endsWith('/api/tags')) {
      return new Response(JSON.stringify({
        models: [
          { name: 'gpt-oss:20b', model: 'gpt-oss:20b', size: 13793441244, details: { parameter_size: '20.9B', quantization_level: 'MXFP4', context_length: 131072 }, capabilities: ['completion', 'tools', 'thinking'] },
          { name: 'glm-4.7:cloud', model: 'glm-4.7:cloud', remote_host: 'https://ollama.com:443', capabilities: ['tools'] },
          { name: 'embed:latest', model: 'embed:latest', capabilities: ['embedding'] },
        ],
      }), { status: 200 });
    }
    if (url.endsWith('/api/show')) {
      return new Response(JSON.stringify({
        capabilities: ['completion', 'tools', 'thinking'],
        thinking: { values: ['low', 'medium', 'high'], default: 'medium' },
        details: { context_length: 131072 },
        model_info: { 'gptoss.context_length': 131072 },
        parameters: 'temperature 1',
      }), { status: 200 });
    }
    if (url.endsWith('/api/ps')) {
      return new Response(JSON.stringify({ models: [{ name: 'gpt-oss:20b', size: 2000, size_vram: 1800, context_length: 8192 }] }), { status: 200 });
    }
    if (url.endsWith('/api/chat')) {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.model, 'gpt-oss:20b');
      assert.equal(body.stream, false);
      assert.equal(body.options.num_ctx, 8192);
      assert.equal(body.tools[0].type, 'function');
      assert.equal(body.tools[0].function.name, 'read_show_state');
      assert.equal(body.tools[0].strict, undefined);
      assert.equal(body.think, 'low', 'thinking-capable local models default to bounded low reasoning when OLLAMA_THINK is unspecified');
      const toolMessage = body.messages.find((entry: any) => entry.role === 'tool');
      assert.equal(toolMessage.content, '{"ok":true}');
      const assistant = body.messages.find((entry: any) => entry.role === 'assistant' && entry.tool_calls);
      assert.equal(assistant.tool_calls[0].function.name, 'canvas-patch');
      assert.deepEqual(assistant.tool_calls[0].function.arguments, { baseRevision: 0, requestId: 'r1', ops: [] });
      return new Response(JSON.stringify({
        model: 'gpt-oss:20b',
        message: {
          role: 'assistant',
          content: 'Proposed.',
          tool_calls: [{
            id: 'call_abc',
            function: { name: 'canvas-patch', arguments: { baseRevision: 0, requestId: 'r1', ops: [] } },
          }],
        },
        done: true,
        done_reason: 'stop',
        total_duration: 2_000_000_000,
        load_duration: 500_000_000,
        prompt_eval_count: 100,
        eval_count: 20,
        eval_duration: 1_000_000_000,
      }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };
  const provider = createOllamaProvider({ baseUrl: 'http://127.0.0.1:11434', defaultModel: 'gpt-oss:20b', fetch: fetchStub, contextTokens: 8192 });
  const status = await provider.status({ refresh: true });
  assert.equal(status.state, 'connected');
  assert.equal(status.selectedModel, 'gpt-oss:20b');
  assert.equal(status.toolsCapable, true);
  assert.deepEqual(status.capabilities, ['completion', 'tools', 'thinking']);
  const cloud = status.models.find((entry) => entry.id === 'glm-4.7:cloud');
  assert.equal(cloud?.local, false);
  assert.equal(cloud?.selectable, false);
  const embed = status.models.find((entry) => entry.id === 'embed:latest');
  assert.equal(embed?.selectable, false);
  assert.ok(calls.some((entry) => entry.url.endsWith('/api/show')));
  assert.deepEqual(await provider.validateModel!('glm-4.7:cloud'), { ok: false, error: 'Cloud-tagged models are not allowed for local Ollama.' });
  assert.equal((await provider.validateModel!('gpt-oss:20b')).ok, true);
  assert.equal((await provider.validateModel!('not-installed:latest')).ok, false);

  const chat = await provider.chat({
    model: 'gpt-oss:20b',
    system: 'Use tools.',
    messages: [
      { role: 'user', content: 'Draw a rectangle.' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'canvas-patch', arguments: JSON.stringify({ baseRevision: 0, requestId: 'r1', ops: [] }) }] },
      { role: 'tool', toolCallId: 'call_1', name: 'canvas-patch', content: '{"ok":true}' },
    ],
    tools: [],
    maxOutputTokens: 512,
    contextTokens: 8192,
    timeoutMs: 5000,
  });
  assert.equal(chat.model, 'gpt-oss:20b');
  assert.equal(chat.text, 'Proposed.');
  assert.equal(chat.toolCalls.length, 1);
  assert.equal(chat.toolCalls[0]!.id, 'call_abc');
  assert.equal(chat.toolCalls[0]!.name, 'canvas-patch');
  assert.equal(chat.toolCalls[0]!.arguments, JSON.stringify({ baseRevision: 0, requestId: 'r1', ops: [] }));
  assert.equal(chat.usage?.promptTokens, 100);
  assert.equal(chat.usage?.completionTokens, 20);
  assert.equal(chat.usage?.loadDurationMs, 500);
  assert.equal(chat.usage?.evalTokensPerSecond, 20);
  assert.equal(chat.diagnostics?.doneReason, 'stop');
  assert.equal(chat.diagnostics?.evalCount, 20);
  assert.equal(chat.diagnostics?.promptEvalCount, 100);
  assert.equal(chat.diagnostics?.visibleContentLength, 'Proposed.'.length);
  assert.equal(chat.diagnostics?.toolCallCount, 1);
  assert.equal(chat.diagnostics?.thinkingPresent, false);
  assert.deepEqual(chat.diagnostics?.effectiveOptions, { think: 'low', numCtx: 8192, numPredict: 512 });

  const cloudSelected = await provider.status({ model: 'glm-4.7:cloud' });
  assert.equal(cloudSelected.state, 'error');
  assert.match(cloudSelected.message, /cloud-tagged/i);
  const missing = await provider.status({ model: 'not-installed:latest' });
  assert.equal(missing.state, 'error');
  assert.match(missing.message, /not installed/i);
  await assert.rejects(provider.chat({
    model: 'glm-4.7:cloud', system: '', messages: [], tools: [], maxOutputTokens: 100, contextTokens: 8192, timeoutMs: 1000,
  }), /Cloud-tagged/i);

  const invalidBase = createOllamaProvider({ baseUrl: 'http://192.168.1.5:11434', fetch: fetchStub });
  const invalidStatus = await invalidBase.status();
  assert.equal(invalidStatus.state, 'error');
  assert.match(invalidStatus.message, /loopback/i);

  const unreachable = createOllamaProvider({
    fetch: async () => { throw new Error('connect ECONNREFUSED'); },
    statusTimeoutMs: 50,
  });
  const unavailable = await unreachable.status();
  assert.equal(unavailable.state, 'unavailable');
  assert.match(unavailable.message, /not reachable/i);

  const aborting = createOllamaProvider({
    fetch: async (_input, init) => {
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
      });
    },
    timeoutMs: 5000,
  });
  const controller = new AbortController();
  const pending = aborting.chat({
    model: 'gpt-oss:20b', system: '', messages: [], tools: [], maxOutputTokens: 100, contextTokens: 8192, timeoutMs: 5000, signal: controller.signal,
  });
  controller.abort();
  await assert.rejects(pending, (error: unknown) => error instanceof ProviderCancelledError);

  const timingOut = createOllamaProvider({
    fetch: async (_input, init) => {
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
      });
    },
  });
  await assert.rejects(timingOut.chat({
    model: 'gpt-oss:20b', system: '', messages: [], tools: [], maxOutputTokens: 100, contextTokens: 8192, timeoutMs: 20,
  }), (error: unknown) => error instanceof ProviderTimeoutError);
});

test('remote text provider uses server-side Responses protocol with fixture mocks and sanitized recovery', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  let mode: 'ok' | 'fail' = 'ok';
  const fetchStub: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push({ url, init });
    if (mode === 'fail') {
      return new Response(JSON.stringify({ error: { message: 'bad request sk-secret-looking-value', code: 'invalid_request' } }), { status: 400 });
    }
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, 'gpt-5.4-mini');
    assert.equal(body.store, false);
    assert.equal(body.tool_choice, 'auto');
    assert.equal(body.parallel_tool_calls, false);
    assert.equal(body.max_output_tokens, 700);
    assert.ok(body.tools.some((tool: any) => tool.name === 'canvas-patch' && tool.strict === false));
    assert.equal(body.input.some((item: any) => item.type === 'function_call_output' && item.call_id === 'call_1'), true);
    assert.equal(body.input.some((item: any) => item.type === 'function_call' && item.call_id === 'call_1'), true);
    return new Response(JSON.stringify({
      id: 'resp_1',
      model: 'gpt-5.4-mini',
      output: [
        {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'Ready.' }],
        },
        {
          type: 'function_call',
          call_id: 'call_2',
          name: 'read_live_canvas',
          arguments: '{}',
        },
      ],
      usage: { input_tokens: 12, output_tokens: 4, total_tokens: 16 },
    }), { status: 200 });
  };
  const unconfigured = createRemoteTextProvider({ apiKey: '', fetch: fetchStub });
  const unconfiguredStatus = await unconfigured.status();
  assert.equal(unconfiguredStatus.state, 'not-configured');
  assert.match(unconfiguredStatus.message, /TEXT_PROVIDER_API_KEY/);
  assert.equal((await unconfigured.validateModel!('gpt-5.4-mini')).ok, true);

  const provider = createRemoteTextProvider({ apiKey: 'sk-server-only-fixture', model: 'gpt-5.4-mini', fetch: fetchStub });
  const ready = await provider.status();
  assert.equal(ready.state, 'ready');
  assert.doesNotMatch(JSON.stringify(ready), /sk-server-only/);
  assert.equal((await provider.validateModel!('gpt-5.4-mini')).ok, true);
  assert.equal((await provider.validateModel!('bad model id!')).ok, false);

  const chat = await provider.chat({
    model: 'gpt-5.4-mini',
    system: 'Canvas assistant.',
    messages: [
      { role: 'user', content: 'Draw it.' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'canvas-patch', arguments: '{}' }] },
      { role: 'tool', toolCallId: 'call_1', name: 'canvas-patch', content: '{"ok":true}' },
    ],
    tools: [],
    maxOutputTokens: 700,
    contextTokens: 8192,
    timeoutMs: 2000,
  });
  assert.equal(calls[0]!.url, 'https://api.openai.com/v1/responses');
  const auth = (calls[0]!.init?.headers as Record<string, string>).authorization;
  assert.equal(auth, 'Bearer sk-server-only-fixture');
  assert.equal(chat.text, 'Ready.');
  assert.equal(chat.toolCalls[0]!.id, 'call_2');
  assert.equal(chat.toolCalls[0]!.name, 'read_live_canvas');
  assert.equal(chat.usage?.totalTokens, 16);
  const connected = await provider.status();
  assert.equal(connected.state, 'connected');

  mode = 'fail';
  await assert.rejects(provider.chat({
    model: 'gpt-5.4-mini', system: '', messages: [{ role: 'user', content: 'x' }], tools: [], maxOutputTokens: 100, contextTokens: 8192, timeoutMs: 1000,
  }), /HTTP 400/);
  const failed = await provider.status();
  assert.equal(failed.state, 'error');
  assert.doesNotMatch(JSON.stringify(failed), /sk-secret-looking-value/);
  assert.ok(failed.error && !failed.error.includes('sk-secret'));

  const cancelled = new AbortController();
  mode = 'ok';
  const slow = createRemoteTextProvider({
    apiKey: 'sk-server-only-fixture',
    fetch: async (_input, init) => await new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
    }),
  });
  const pending = slow.chat({
    model: 'gpt-5.4-mini', system: '', messages: [], tools: [], maxOutputTokens: 100, contextTokens: 8192, timeoutMs: 2000, signal: cancelled.signal,
  });
  cancelled.abort();
  await assert.rejects(pending, (error: unknown) => error instanceof ProviderCancelledError);
  const afterCancel = await slow.status();
  assert.notEqual(afterCancel.state, 'error');
});

test('provider selection rejects unavailable models and keeps conversation history across switches', async () => {
  const simulator = createSimulatorProvider();
  const remote = createRemoteTextProvider({ apiKey: '', fetch: async () => new Response('{}', { status: 500 }) });
  const controller = new CanvasStudioController({ providers: [simulator, remote], defaultProviderId: 'simulator' });
  const first = await controller.chat({ message: 'Draw a rectangle.' });
  assert.equal(first.ok, true);
  const selectedRemote = await controller.selectConversationProvider('remote', 'gpt-5.4-mini');
  assert.equal(selectedRemote.ok, true);
  assert.equal(selectedRemote.conversation.providerId, 'remote');
  assert.equal(controller.conversationState().providerStatus?.state, 'not-configured');
  const unknown = await controller.selectConversationProvider('missing', 'x');
  assert.equal(unknown.ok, false);
  const afterSwitch = controller.conversationState();
  assert.equal(afterSwitch.providerId, 'remote');
  assert.equal(afterSwitch.messages.length, 2, 'history is preserved across provider switches');
  assert.equal(controller.state().snapshot.pendingRevision, 1);
  const back = await controller.selectConversationProvider('simulator');
  assert.equal(back.ok, true);
  assert.equal(back.conversation.messages.length, 2);
});


test('ollama provider returns sanitized diagnostics without reasoning content and defaults max output budget to a bounded larger allowance', async () => {
  const seenBodies: any[] = [];
  const fetchStub: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith('/api/show')) {
      return new Response(JSON.stringify({ capabilities: ['completion', 'tools', 'thinking'], thinking: { values: ['low', 'medium', 'high'], default: 'medium' } }), { status: 200 });
    }
    if (url.endsWith('/api/chat')) {
      const body = JSON.parse(String(init?.body));
      seenBodies.push(body);
      return new Response(JSON.stringify({
        model: 'gpt-oss:20b',
        message: { role: 'assistant', content: '', thinking: 'private chain of thought that must never be exposed', tool_calls: [] },
        done: true,
        done_reason: 'length',
        prompt_eval_count: 1237,
        eval_count: 4096,
      }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };
  const provider = createOllamaProvider({ baseUrl: 'http://127.0.0.1:11434', defaultModel: 'gpt-oss:20b', fetch: fetchStub, contextTokens: 8192 });
  const chat = await provider.chat({
    model: 'gpt-oss:20b',
    system: 'Use tools.',
    messages: [{ role: 'user', content: 'Draw a diagram.' }],
    tools: [],
    maxOutputTokens: 4096,
    contextTokens: 8192,
    timeoutMs: 5000,
  });
  assert.equal(seenBodies[0].think, 'low');
  assert.equal(seenBodies[0].options.num_predict, 4096);
  assert.equal(seenBodies[0].options.num_ctx, 8192);
  assert.equal(chat.text, '');
  assert.equal(chat.toolCalls.length, 0);
  assert.equal(chat.finishReason, 'length');
  assert.equal(chat.diagnostics?.doneReason, 'length');
  assert.equal(chat.diagnostics?.evalCount, 4096);
  assert.equal(chat.diagnostics?.promptEvalCount, 1237);
  assert.equal(chat.diagnostics?.visibleContentLength, 0);
  assert.equal(chat.diagnostics?.toolCallCount, 0);
  assert.equal(chat.diagnostics?.thinkingPresent, true);
  assert.ok((chat.diagnostics?.thinkingLength ?? 0) > 0);
  assert.equal(JSON.stringify(chat.diagnostics).includes('private chain of thought'), false, 'diagnostics never include reasoning content');

  const explicitHigh = createOllamaProvider({ baseUrl: 'http://127.0.0.1:11434', defaultModel: 'gpt-oss:20b', fetch: fetchStub, think: 'high' });
  await explicitHigh.chat({
    model: 'gpt-oss:20b', system: '', messages: [{ role: 'user', content: 'x' }], tools: [], maxOutputTokens: 100, contextTokens: 8192, timeoutMs: 5000,
  });
  assert.equal(seenBodies[1].think, 'high', 'an explicit reasoning effort still overrides the default');
});

test('empty length-limited responses return actionable diagnostic errors instead of the generic empty message', async () => {
  const provider = mockProvider(async () => ({
    model: 'gpt-oss:20b',
    text: '',
    toolCalls: [],
    finishReason: 'length',
    diagnostics: {
      doneReason: 'length',
      evalCount: 1024,
      promptEvalCount: 1237,
      visibleContentLength: 0,
      toolCallCount: 0,
      thinkingPresent: true,
      thinkingLength: 3942,
      effectiveOptions: { think: 'medium', numCtx: 8192, numPredict: 1024 },
    },
  }), { id: 'ollama', simulated: false, label: 'Local Ollama', model: 'gpt-oss:20b' });
  const controller = new CanvasStudioController({
    providers: [createSimulatorProvider(), provider],
    defaultProviderId: 'ollama',
    defaultModel: 'gpt-oss:20b',
  });
  const result = await controller.chat({ message: 'Draw a diagram.' });
  assert.equal(result.ok, false);
  assert.equal(result.reply, result.error);
  assert.match(result.reply, /done_reason=length/);
  assert.match(result.reply, /eval_count=1024\/1024/);
  assert.match(result.reply, /prompt_eval_count=1237/);
  assert.match(result.reply, /visible content 0 chars/);
  assert.match(result.reply, /tool calls 0/);
  assert.match(result.reply, /thinking output present \(3942 chars\)/);
  assert.match(result.reply, /reasoning effort medium/);
  assert.match(result.reply, /OLLAMA_THINK=low/);
  assert.equal(result.reply.includes('The provider returned no text response.'), false);
  const conversation = controller.conversationState();
  assert.equal(conversation.generationState, 'error');
  assert.equal(conversation.lastProviderDiagnostics?.doneReason, 'length');
  assert.equal(conversation.lastProviderDiagnostics?.evalCount, 1024);
  assert.equal(conversation.lastProviderDiagnostics?.thinkingPresent, true);
  assert.equal(JSON.stringify(conversation).includes('private chain of thought'), false);
});

test('ollama malformed tool-call parse failures retry once and then return an actionable sanitized provider error', async () => {
  let chatCalls = 0;
  const fetchStub: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/api/show')) return new Response(JSON.stringify({ capabilities: ['completion', 'tools', 'thinking'] }), { status: 200 });
    if (url.endsWith('/api/chat')) {
      chatCalls += 1;
      return new Response(JSON.stringify({ error: 'error parsing tool call: raw=\'{"baseRevision":0,"ops":[' }), { status: 500 });
    }
    return new Response('{}', { status: 404 });
  };
  const provider = createOllamaProvider({ baseUrl: 'http://127.0.0.1:11434', defaultModel: 'gpt-oss:20b', fetch: fetchStub });
  await assert.rejects(provider.chat({
    model: 'gpt-oss:20b', system: '', messages: [{ role: 'user', content: 'x' }], tools: [], maxOutputTokens: 4096, contextTokens: 8192, timeoutMs: 5000,
  }), (error: unknown) => /malformed tool-call JSON/i.test(error instanceof Error ? error.message : String(error))
    && !/raw=/.test(error instanceof Error ? error.message : String(error)));
  assert.equal(chatCalls, 2, 'one bounded retry is attempted for malformed tool-call JSON');

  let retryCalls = 0;
  const recoverStub: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/api/show')) return new Response(JSON.stringify({ capabilities: ['completion', 'tools', 'thinking'] }), { status: 200 });
    if (url.endsWith('/api/chat')) {
      retryCalls += 1;
      if (retryCalls === 1) return new Response(JSON.stringify({ error: 'error parsing tool call: raw=\'{' }), { status: 500 });
      return new Response(JSON.stringify({ model: 'gpt-oss:20b', message: { role: 'assistant', content: 'Recovered.' }, done: true, done_reason: 'stop' }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };
  const recovering = createOllamaProvider({ baseUrl: 'http://127.0.0.1:11434', defaultModel: 'gpt-oss:20b', fetch: recoverStub });
  const recovered = await recovering.chat({
    model: 'gpt-oss:20b', system: '', messages: [{ role: 'user', content: 'x' }], tools: [], maxOutputTokens: 4096, contextTokens: 8192, timeoutMs: 5000,
  });
  assert.equal(recovered.text, 'Recovered.');
  assert.equal(retryCalls, 2);
});

test('manual clear reconciles stale references, reports an empty canvas, and preserves historical drawing info for restoration', async () => {
  const controller = new CanvasStudioController();
  await controller.chat({ message: 'Draw a rectangle.' });
  approvePending(controller);
  const approvedBefore = controller.state().snapshot.approvedRevision;
  await controller.chat({ message: "Change the rectangle's colour to red." });
  approvePending(controller);
  const rect = sketchElements(controller.state().documents.approved).find((element) => element.kind === 'rect')!;
  assert.ok(rect);
  const beforeClearState = controller.conversationState();
  assert.ok(beforeClearState.references.recentlyModified.some((entry) => entry.id === rect.id));

  const cleared = controller.performInteractive({ kind: 'director', action: 'clear' });
  assert.equal(cleared.actual.ok, true);
  assert.equal(controller.state().snapshot.pendingRevision, null);
  assert.equal(controller.state().documents.approved, null);

  const inspect = await controller.chat({ message: 'What is currently drawn?' });
  assert.equal(inspect.ok, true);
  assert.match(inspect.reply, /approved canvas is empty/i);
  assert.match(inspect.reply, /no drawing elements currently exist/i);
  assert.equal(inspect.reply.includes(rect.id), false, 'empty-canvas reply must not claim cleared elements currently exist');
  const afterClear = controller.conversationState();
  assert.equal(afterClear.references.recentlyModified.some((entry) => entry.id === rect.id), false, 'deleted element references are invalidated');
  assert.equal(afterClear.references.selectedElementId, null);
  assert.equal(afterClear.references.resolvedReference, null);
  assert.equal(afterClear.references.lastDrawingRevision, null);
  assert.ok(afterClear.references.historicalDrawings.some((entry) => entry.current === false && entry.reason === 'cleared' && entry.elementIds.includes(rect.id)));
  assert.ok(controller.state().snapshot.approvedRevision > approvedBefore);

  const restore = await controller.chat({ message: 'Restore the previous drawing.' });
  assert.equal(restore.ok, true);
  assert.match(restore.reply, /Undid the previous approved canvas revision/i);
  assert.ok(controller.state().documents.approved, 'restore uses the actual retained canvas history');
  assert.ok(sketchElements(controller.state().documents.approved).some((element) => element.id === rect.id));
  const afterRestore = controller.conversationState();
  assert.equal(afterRestore.references.recentlyModified.some((entry) => entry.id === rect.id), false, 'stale references do not target a restored element that reused the old id');
  assert.equal(afterRestore.references.selectedElementId, null);
});

test('ai-initiated clear matches manual clear reconciliation and external approval, rejection and replacements stay synchronized', async () => {
  const controller = new CanvasStudioController();
  await controller.chat({ message: 'Draw a rectangle.' });
  approvePending(controller);
  const rect = sketchElements(controller.state().documents.approved).find((element) => element.kind === 'rect')!;
  await controller.chat({ message: "Change the rectangle's colour to red." });
  approvePending(controller);
  const clear = await controller.chat({ message: 'Clear the canvas.' });
  assert.equal(clear.ok, true);
  assert.equal(controller.state().documents.approved, null);
  const inspect = await controller.chat({ message: 'What is currently drawn?' });
  assert.match(inspect.reply, /approved canvas is empty/i);
  const afterAiClear = controller.conversationState();
  assert.equal(afterAiClear.references.recentlyModified.length, 0);
  assert.equal(afterAiClear.references.selectedElementId, null);
  assert.ok(afterAiClear.references.historicalDrawings.some((entry) => entry.reason === 'cleared' && entry.elementIds.includes(rect.id)));

  await controller.chat({ message: 'Draw a rectangle.' });
  const pendingRect = sketchElements(controller.state().documents.pending).find((element) => element.kind === 'rect')!;
  assert.ok(controller.conversationState().references.recentlyModified.some((entry) => entry.id === pendingRect.id && entry.source === 'pending'));
  const rejected = controller.performInteractive({ kind: 'director', action: 'reject' });
  assert.equal(rejected.actual.ok, true);
  const afterReject = await controller.chat({ message: 'What is currently drawn?' });
  assert.match(afterReject.reply, /approved canvas is empty/i);
  assert.equal(controller.conversationState().references.recentlyModified.length, 0, 'manual rejection clears pending references');

  await controller.chat({ message: 'Draw a rectangle.' });
  assert.ok(controller.conversationState().references.recentlyModified.at(-1)?.id);
  approvePending(controller);
  const inspectAfterApprove = await controller.chat({ message: 'Inspect the drawing.' });
  assert.equal(inspectAfterApprove.ok, true);
  assert.ok(sketchElements(controller.state().documents.approved).some((element) => element.kind === 'rect'));
  const afterManualApprove = controller.conversationState();
  assert.equal(afterManualApprove.references.recentlyModified.at(-1)?.source, 'approved', 'manual approval migrates pending references to approved');
});

test('every provider receives explicit empty-canvas and historical context after a manual clear', async () => {
  const systems: string[] = [];
  const provider = mockProvider(async (request) => {
    systems.push(request.system);
    return { model: 'mock', text: 'The canvas is empty.', toolCalls: [], simulated: false };
  }, { id: 'ollama', simulated: false, label: 'Mock Model', model: 'gpt-oss:20b' });
  const controller = new CanvasStudioController({
    providers: [createSimulatorProvider(), provider],
    defaultProviderId: 'simulator',
    defaultModel: SIMULATOR_MODEL_ID,
  });
  await controller.chat({ message: 'Draw a rectangle.' });
  approvePending(controller);
  const rect = sketchElements(controller.state().documents.approved).find((element) => element.kind === 'rect')!;
  await controller.chat({ message: 'Change the rectangle\'s colour to red.' });
  approvePending(controller);
  assert.equal(controller.conversationState().references.recentlyModified.some((entry) => entry.id === rect.id), true);
  controller.performInteractive({ kind: 'director', action: 'clear' });
  await controller.selectConversationProvider('ollama');
  const result = await controller.chat({ message: 'What is currently drawn?' });
  assert.equal(result.ok, true);
  const system = systems[0] ?? '';
  assert.match(system, /Current approved canvas state: EMPTY/);
  assert.match(system, /Historical drawings \(NOT current state/);
  assert.match(system, /Approved canvas elements \(bounded, read-only\): \[\]/);
  assert.match(system, /Recently modified current elements: none/);
  assert.equal(system.includes(rect.id), false, 'stale deleted element id must not appear as current reference context');
  assert.match(system, /live-canvas-undo/);
});

test('remote Responses input never contains an orphaned function_call_output after history trimming', async () => {
  const requests: ProviderChatRequest[] = [];
  let callSequence = 0;
  const provider = mockProvider(async (request) => {
    requests.push(request);
    const last = request.messages[request.messages.length - 1];
    if (last?.role === 'tool') {
      return { model: 'gpt-5.4-mini', text: 'Observed the canvas.', toolCalls: [], simulated: false };
    }
    callSequence += 1;
    return {
      model: 'gpt-5.4-mini',
      text: '',
      toolCalls: [{ id: `call_${callSequence}`, name: 'read_live_canvas', arguments: '{}' }],
      simulated: false,
    };
  }, { id: 'remote', simulated: false, label: 'Remote Text Provider', model: 'gpt-5.4-mini' });
  const controller = new CanvasStudioController({
    providers: [createSimulatorProvider(), provider],
    defaultProviderId: 'remote',
    defaultModel: 'gpt-5.4-mini',
    contextTokens: 1024,
    maxOutputTokens: 512,
  });
  for (let index = 0; index < 6; index += 1) {
    const result = await controller.chat({ message: `Inspect the drawing. ${'padding '.repeat(40)} request ${index}` });
    assert.equal(result.ok, true);
  }
  assert.ok(requests.length >= 12);
  for (const request of requests) {
    const declared = new Set<string>();
    for (const message of request.messages) {
      if (message.role === 'assistant' && message.toolCalls) {
        for (const call of message.toolCalls) declared.add(call.id);
      }
      if (message.role === 'tool') {
        assert.ok(message.toolCallId && declared.has(message.toolCallId), 'trimmed history must keep the assistant tool call paired with every tool result');
      }
    }
  }

  const seen: any[] = [];
  const remote = createRemoteTextProvider({
    apiKey: 'sk-server-only-fixture',
    model: 'gpt-5.4-mini',
    fetch: async (_input, init) => {
      seen.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ model: 'gpt-5.4-mini', output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }], usage: { input_tokens: 10, output_tokens: 1, total_tokens: 11 } }), { status: 200 });
    },
  });
  await remote.chat({
    model: 'gpt-5.4-mini',
    system: 's',
    messages: [
      { role: 'tool', toolCallId: 'orphan_call', name: 'read_live_canvas', content: '{"ok":true}' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'call_keep', name: 'read_live_canvas', arguments: '{}' }] },
      { role: 'tool', toolCallId: 'call_keep', name: 'read_live_canvas', content: '{"ok":true}' },
    ],
    tools: [],
    maxOutputTokens: 100,
    contextTokens: 8192,
    timeoutMs: 1000,
  });
  const inputItems = seen[0].input as any[];
  assert.equal(inputItems.some((item) => item.type === 'function_call_output' && item.call_id === 'orphan_call'), false);
  assert.equal(inputItems.some((item) => item.type === 'function_call' && item.call_id === 'call_keep'), true);
  assert.equal(inputItems.some((item) => item.type === 'function_call_output' && item.call_id === 'call_keep'), true);
});
