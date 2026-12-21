import test from 'node:test';
import assert from 'node:assert/strict';
import { createGptLiveSession, GPT_LIVE_WS_URL, type LiveSocketLike } from '../server/gpt-live-session.ts';
import { createLiveCanvas } from '../server/live-visual.ts';
import { createShowToolRegistry, SHOW_TOOL_NAMES, type ShowToolDeps } from '../server/show-tools.ts';
import { initialStage, type Deck } from '../server/stage.ts';
import { CanvasStudioController } from '../scripts/canvas-studio.ts';

const deck: Deck = {
  slides: [{ sceneId: 'opening', title: 'Opening', body: 'Welcome' }],
};

const RECT_OP = { op: 'add', element: { id: 'box', kind: 'rect', x: 40, y: 40, w: 120, h: 80, fill: 'accent' } };

class FakeSocket implements LiveSocketLike {
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  listeners = new Map<string, Array<(event: any) => void>>();
  closed: { code?: number; reason?: string } | null = null;
  url: string;
  init: { headers: Record<string, string> };
  constructor(url: string, init: { headers: Record<string, string> }) {
    this.url = url;
    this.init = init;
  }
  addEventListener(type: string, listener: (event: any) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  private emit(type: string, event: any): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.closed = { code, reason };
    this.emit('close', { code: code ?? 1000, reason: reason ?? '' });
  }
  open(): void {
    this.readyState = 1;
    this.emit('open', {});
  }
  message(payload: unknown): void {
    this.emit('message', { data: JSON.stringify(payload) });
  }
  sessionStarted(id = 'live_test_session'): void {
    this.message({
      type: 'session.started',
      session: { id, model: 'gpt-live-1.1', audio: { format: { type: 'audio/pcm', rate: 24000 }, output: { voice: 'halo' } }, delegation: { type: 'responses' } },
    });
  }
}

const settle = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate: () => boolean, label = 'condition', timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await settle(2);
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

function nestedEvent(inner: Record<string, unknown>, delegationId = 'dlg_1'): Record<string, unknown> {
  return {
    type: 'response.event',
    event_id: `evt_${String(inner.type)}_${String(inner.response_id ?? inner.id ?? 'r')}_${Math.random().toString(16).slice(2, 6)}`,
    delegation_id: delegationId,
    event: inner,
  };
}

function responseCreated(responseId: string): Record<string, unknown> {
  return nestedEvent({ type: 'response.created', response_id: responseId, response: { id: responseId, output: [] } });
}

function functionCallDone(callId: string, name: string, args: unknown, responseId: string): Record<string, unknown> {
  return nestedEvent({
    type: 'response.output_item.done',
    response_id: responseId,
    item: {
      type: 'function_call',
      id: `fc_${callId}`,
      call_id: callId,
      name,
      arguments: typeof args === 'string' ? args : JSON.stringify(args),
    },
  });
}

function responseCompleted(responseId: string, usage: Record<string, unknown> = { input_tokens: 100, output_tokens: 10, total_tokens: 110 }): Record<string, unknown> {
  return nestedEvent({
    type: 'response.completed',
    response_id: responseId,
    response: { id: responseId, status: 'completed', output: [], usage },
  });
}

function functionCallOutputs(socket: FakeSocket): Array<{ call_id: string; output: any }> {
  return socket.sent
    .filter((payload) => payload.type === 'response.item.create' && (payload.item as any)?.type === 'function_call_output')
    .map((payload) => {
      const item = payload.item as any;
      let output: any = item.output;
      try { output = JSON.parse(item.output); } catch { /* keep string */ }
      return { call_id: item.call_id, output };
    });
}

function fakeAudioBase64(amplitude = 1200, samples = 240): string {
  const buffer = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) buffer.writeInt16LE(amplitude, index * 2);
  return buffer.toString('base64');
}

test('GPT-Live manager typed flow routes genuine canvas-patch and read_live_canvas calls, speaks audio and reports bounded cost', async () => {
  const canvas = createLiveCanvas({
    initialScope: { productionId: 'rehearsal-m013', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 },
  });
  canvas.syncSafety({ stopped: false, mode: 'discuss' });
  canvas.setAuthoring(true);
  const state = initialStage(deck);
  const safety = { stopped: false, muted: false, mode: 'discuss' };
  const deps: ShowToolDeps = {
    deck,
    state,
    enabled: true,
    visuals: [],
    liveCanvas: canvas,
    liveSafety: { ...safety },
    apply: () => ({ ok: true, status: 200, body: {} }),
  };
  const registry = createShowToolRegistry();
  const sockets: FakeSocket[] = [];
  const session = createGptLiveSession({
    apiKey: 'sk-test-secret-key',
    registry,
    resolveContext: () => ({ deps, scope: canvas.scope(), safety }),
    createSocket: (url, init) => {
      const socket = new FakeSocket(url, init);
      sockets.push(socket);
      return socket;
    },
    silentFrameCount: 0,
    connectTimeoutMs: 1000,
    messageTimeoutMs: 1000,
    speakQuietMs: 10,
  });
  const connectPromise = session.connect();
  await waitFor(() => sockets.length === 1, 'socket creation');
  const socket = sockets[0]!;
  socket.open();
  await waitFor(() => socket.sent.some((payload) => payload.type === 'session.start'), 'session.start');
  assert.equal(socket.url, GPT_LIVE_WS_URL);
  assert.equal(socket.init.headers.Authorization, 'Bearer sk-test-secret-key');
  const startPayload = socket.sent.find((payload) => payload.type === 'session.start')! as any;
  assert.equal(startPayload.session.delegation.type, 'responses');
  assert.equal(startPayload.session.delegation.responses.parallel_tool_calls, true);
  assert.deepEqual(
    startPayload.session.delegation.responses.tools.map((tool: any) => tool.name).sort(),
    [...SHOW_TOOL_NAMES].sort(),
  );
  assert.match(startPayload.session.delegation.responses.instructions, /source":"pending/);
  socket.sessionStarted('sess-typed');
  const connected = await connectPromise;
  assert.equal(connected.ok, true);
  assert.equal(connected.state.status, 'connected');
  assert.equal(connected.state.sessionId, 'sess-typed');
  assert.equal(typeof connected.state.metrics.connectLatencyMs, 'number');

  const sendPromise = session.sendMessage('Draw a human feedback loop.', { speak: true });
  await waitFor(() => socket.sent.some((payload) => payload.type === 'response.create'), 'initial response.create');
  const userItem = socket.sent.find((payload) => payload.type === 'response.item.create' && (payload.item as any)?.type === 'message') as any;
  assert.equal(userItem.item.content[0].text, 'Draw a human feedback loop.');

  socket.message(responseCreated('resp_1'));
  socket.message(functionCallDone('call_patch_1', 'canvas-patch', { baseRevision: 0, requestId: 'live-patch-1', ops: [RECT_OP] }, 'resp_1'));
  socket.message(responseCompleted('resp_1', { input_tokens: 200, output_tokens: 20, total_tokens: 220, input_tokens_details: { cached_tokens: 40 } }));
  await waitFor(() => functionCallOutputs(socket).length === 1, 'function_call_output');
  assert.equal(canvas.directorState().pendingRevision, 1);
  assert.equal(canvas.directorState().approved, null);
  assert.equal(canvas.publicState().document, null, 'pending draft is not audience-visible');
  const patchOutput = functionCallOutputs(socket)[0]!;
  assert.equal(patchOutput.call_id, 'call_patch_1');
  assert.equal(patchOutput.output.ok, true);
  assert.equal(patchOutput.output.pendingRevision, 1);
  assert.equal(patchOutput.output.approvalRequired, true);
  assert.equal(socket.sent.filter((payload) => payload.type === 'response.create').length, 2, 'one continuation response.create after tool results');

  socket.message(responseCreated('resp_2'));
  socket.message(nestedEvent({ type: 'response.output_text.delta', response_id: 'resp_2', delta: 'Here is ' }));
  socket.message(nestedEvent({ type: 'response.output_text.delta', response_id: 'resp_2', delta: 'a pending feedback loop.' }));
  socket.message(responseCompleted('resp_2', { input_tokens: 60, output_tokens: 10, total_tokens: 70, input_tokens_details: { cached_tokens: 10 } }));
  await waitFor(() => socket.sent.some((payload) => payload.type === 'session.thinking.append'), 'speaking thinking.append');
  const speaking = socket.sent.find((payload) => payload.type === 'session.thinking.append') as any;
  assert.equal(speaking.delegation_id, null);
  assert.match(speaking.content, /pending feedback loop/);
  socket.message({ type: 'session.thinking.appended', client_event_id: speaking.event_id });
  socket.message({ type: 'session.output_transcript.delta', delta: 'Saved the draft.' });
  socket.message({ type: 'session.output_audio.delta', delta: fakeAudioBase64() });
  const result = await sendPromise;
  assert.equal(result.ok, true);
  assert.equal(result.reply, 'Here is a pending feedback loop.');
  assert.equal(result.toolCalls, 1);
  assert.equal(result.tools.length, 1);
  assert.equal(result.tools[0]!.tool, 'canvas-patch');
  assert.equal(result.tools[0]!.ok, true);
  assert.equal(result.tools[0]!.pendingRevision, 1);
  assert.equal(result.audio?.nonSilentChunks, 1);
  assert.equal(result.audio?.transcript, 'Saved the draft.');
  assert.ok((result.audio?.bytes ?? 0) > 0);
  assert.equal(result.turnUsage.inputTokens, 260);
  assert.equal(result.turnUsage.outputTokens, 30);
  assert.equal(result.turnUsage.cachedInputTokens, 50);
  assert.equal(result.turnUsage.responses, 2);
  assert.equal(result.state.usage.inputTokens, 260);
  assert.equal(result.state.usage.outputTokens, 30);
  assert.equal(result.state.usage.totalTokens, 290);
  assert.equal(result.state.usage.responses, 2);
  assert.ok((result.state.usage.estimatedCostUsd.backendTokens ?? 0) > 0);
  assert.equal(result.state.audio.lastNonSilentChunks, 1);
  assert.equal(typeof result.state.metrics.firstResponseLatencyMs, 'number');
  assert.equal(typeof result.state.metrics.lastToolRoundTripMs, 'number');
  assert.equal(typeof result.state.metrics.lastDrawingGenerationMs, 'number');
  assert.equal(typeof result.state.metrics.lastAudioResponseLatencyMs, 'number');
  assert.equal(result.state.messages.filter((entry) => entry.role === 'assistant').length, 1);

  const terminatePromise = session.terminate();
  await waitFor(() => socket.sent.some((payload) => payload.type === 'session.close'), 'session.close');
  socket.message({ type: 'session.closed', reason: 'close_requested', usage: { seconds: 2 } });
  const terminated = await terminatePromise;
  assert.equal(terminated.ok, true);
  assert.equal(terminated.state.sessionClosed, true);
  assert.equal(terminated.state.closeReason, 'close_requested');
  assert.equal(terminated.state.usage.liveSeconds, 2);
  assert.ok((terminated.state.usage.estimatedCostUsd.liveDuration ?? 0) > 0);
});

test('Canvas Studio GPT-Live integration uses the running controller, authorized pending inspection, Studio tool log and clean termination', async () => {
  const sockets: FakeSocket[] = [];
  const controller = new CanvasStudioController({
    gptLive: {
      apiKey: 'sk-controller-test',
      createSocket: (url, init) => {
        const socket = new FakeSocket(url, init);
        sockets.push(socket);
        return socket;
      },
      silentFrameCount: 0,
      connectTimeoutMs: 1000,
      messageTimeoutMs: 1000,
      audioTimeoutMs: 300,
      terminateTimeoutMs: 500,
    },
  });
  const loaded = controller.loadCustom({
    schemaVersion: 1,
    id: 'mission-013-isolated',
    title: 'Mission 013 isolated rehearsal',
    description: 'Isolated production scope for typed GPT-Live verification.',
    initial: {
      mode: 'explore',
      authoring: true,
      aiEnabled: true,
      productionId: 'rehearsal-m013',
      productionRevision: 1,
      activationEpoch: 1,
      sessionGeneration: 1,
    },
    steps: [{ kind: 'director', action: 'intent', value: 'isolated GPT-Live rehearsal', expect: { ok: true } }],
  });
  assert.equal(loaded.ok, true);

  const connectPromise = controller.liveConnect();
  await waitFor(() => sockets.length === 1, 'controller socket');
  const socket = sockets[0]!;
  socket.open();
  await waitFor(() => socket.sent.some((payload) => payload.type === 'session.start'), 'session.start');
  socket.sessionStarted('sess-controller');
  const connected = await connectPromise;
  assert.equal(connected.ok, true);
  assert.equal(connected.state.snapshot.scope.productionId, 'rehearsal-m013');
  assert.equal(connected.state.snapshot.scope.sessionGeneration, 2, 'connect rolls to a fresh session generation');
  assert.equal(connected.state.liveSelected, true);
  const providers = await controller.conversationProviders();
  const liveProvider = providers.find((entry) => entry.id === 'gpt-live');
  assert.ok(liveProvider);
  assert.equal(liveProvider!.state, 'connected');
  assert.equal((liveProvider!.metadata as any).backendModel, 'gpt-5.4-mini');

  const drawPromise = controller.liveMessage({ message: 'Draw a feedback loop.', speak: true });
  await waitFor(() => socket.sent.some((payload) => payload.type === 'response.create'), 'typed response.create');
  socket.message(responseCreated('resp_draw'));
  socket.message(functionCallDone('call_draw', 'canvas-patch', { baseRevision: 0, requestId: 'studio-live-patch', ops: [RECT_OP] }, 'resp_draw'));
  socket.message(responseCompleted('resp_draw', { input_tokens: 120, output_tokens: 12, total_tokens: 132 }));
  await waitFor(() => functionCallOutputs(socket).length === 1, 'controller patch output');
  const afterDraw = controller.state();
  assert.equal(afterDraw.snapshot.pendingRevision, 1);
  assert.equal(afterDraw.snapshot.approvedRevision, 0);
  assert.equal(afterDraw.documents.approved, null, 'Studio audience/approved state stays isolated from pending draft');
  assert.ok(afterDraw.history.some((event) => event.kind === 'tool' && event.action.includes('canvas-patch') && event.ok));
  socket.message(responseCreated('resp_draw_2'));
  socket.message(nestedEvent({ type: 'response.output_text.done', response_id: 'resp_draw_2', text: 'Drew a pending feedback loop.' }));
  socket.message(responseCompleted('resp_draw_2', { input_tokens: 40, output_tokens: 8, total_tokens: 48 }));
  await waitFor(() => socket.sent.some((payload) => payload.type === 'session.thinking.append'), 'controller thinking append');
  socket.message({ type: 'session.thinking.appended', client_event_id: 'ack' });
  socket.message({ type: 'session.output_transcript.delta', delta: 'Drew it.' });
  socket.message({ type: 'session.output_audio.delta', delta: fakeAudioBase64(900, 120) });
  const drawResult = await drawPromise;
  assert.equal(drawResult.ok, true);
  assert.equal(drawResult.reply, 'Drew a pending feedback loop.');
  assert.equal(drawResult.audio?.nonSilentChunks, 1);
  assert.equal(drawResult.state.snapshot.pendingRevision, 1);
  assert.equal(drawResult.state.live.turnInFlight, false);

  // Pending draft inspection stays refused until the Director authorizes it.
  const deniedRead = controller.performInteractive({
    kind: 'tool',
    tool: 'read_live_canvas',
    arguments: { source: 'pending' },
  });
  assert.equal(deniedRead.actual.ok, false);
  assert.match(deniedRead.actual.refused ?? '', /not authorized/);
  assert.doesNotMatch(JSON.stringify(deniedRead.actual), /"box"/);

  const authorized = controller.performInteractive({ kind: 'director', action: 'working-draft-inspection', enabled: true });
  assert.equal(authorized.actual.ok, true);
  assert.equal(controller.state().snapshot.workingDraftInspection, true);

  const createsBefore = socket.sent.filter((payload) => payload.type === 'response.create').length;
  const inspectPromise = controller.liveMessage({ message: 'Inspect the pending drawing.' });
  await waitFor(() => socket.sent.some((payload) => payload.type === 'response.item.create' && (payload.item as any)?.type === 'message' && String((payload.item as any).content?.[0]?.text).includes('Inspect')), 'inspect user item');
  await waitFor(() => socket.sent.filter((payload) => payload.type === 'response.create').length > createsBefore, 'inspect response.create');
  socket.message(responseCreated('resp_inspect'));
  socket.message(functionCallDone('call_inspect', 'read_live_canvas', { source: 'pending', revision: 1 }, 'resp_inspect'));
  socket.message(responseCompleted('resp_inspect', { input_tokens: 50, output_tokens: 8, total_tokens: 58 }));
  await waitFor(() => functionCallOutputs(socket).some((entry) => entry.call_id === 'call_inspect'), 'inspect output');
  const inspectOutput = functionCallOutputs(socket).find((entry) => entry.call_id === 'call_inspect')!.output;
  assert.equal(inspectOutput.ok, true);
  assert.equal(inspectOutput.result.source, 'pending');
  assert.equal(inspectOutput.result.revision, 1);
  assert.ok(inspectOutput.result.inspection.elements.some((entry: any) => entry.id === 'box'));
  socket.message(responseCreated('resp_inspect_2'));
  socket.message(nestedEvent({ type: 'response.output_text.done', response_id: 'resp_inspect_2', text: 'The pending draft has one rectangle.' }));
  socket.message(responseCompleted('resp_inspect_2', { input_tokens: 30, output_tokens: 8, total_tokens: 38 }));
  const inspectResult = await inspectPromise;
  assert.equal(inspectResult.ok, true);
  assert.equal(inspectResult.state.snapshot.pendingRevision, 1, 'inspection does not mutate revisions');
  assert.equal(inspectResult.state.snapshot.approvedRevision, 0);
  assert.ok(inspectResult.state.live.toolActivity.some((entry) => entry.tool === 'read_live_canvas' && entry.ok));

  const terminatePromise = controller.liveTerminate();
  await waitFor(() => socket.sent.some((payload) => payload.type === 'session.close'), 'controller terminate session.close');
  socket.message({ type: 'session.closed', reason: 'close_requested', usage: { seconds: 1.5 } });
  const terminated = await terminatePromise;
  assert.equal(terminated.ok, true);
  assert.equal(terminated.state.live.sessionClosed, true);
  assert.equal(terminated.state.live.closeReason, 'close_requested');
  assert.ok(terminated.state.live.terminatedAt);
  assert.ok((terminated.state.live.usage.estimatedCostUsd.total ?? 0) > 0);
  const sentBeforeLate = socket.sent.length;
  socket.message(functionCallDone('call_late', 'canvas-patch', { baseRevision: 0, requestId: 'late-after-terminate', ops: [RECT_OP] }, 'resp_late'));
  await settle(20);
  assert.equal(socket.sent.length, sentBeforeLate, 'late events after termination produce no tool output or continuation');
  assert.equal(controller.state().snapshot.pendingRevision, 1, 'late tool call cannot mutate canvas');
});

test('typed GPT-Live rollover preserves approved continuity, clears pending drafts and keeps old session calls stale', async () => {
  const sockets: FakeSocket[] = [];
  const controller = new CanvasStudioController({
    gptLive: {
      apiKey: 'sk-rollover-test',
      liveModel: 'gpt-live-1.2',
      speechEagerness: 'low',
      createSocket: (url, init) => {
        const socket = new FakeSocket(url, init);
        sockets.push(socket);
        return socket;
      },
      silentFrameCount: 0,
      connectTimeoutMs: 1000,
      messageTimeoutMs: 1000,
      terminateTimeoutMs: 500,
    },
  });
  controller.loadCustom({
    schemaVersion: 1,
    id: 'mission-013-rollover',
    title: 'Mission 013 rollover',
    description: 'Rollover continuity fixture.',
    initial: {
      mode: 'explore',
      authoring: true,
      aiEnabled: true,
      productionId: 'rehearsal-rollover',
      productionRevision: 1,
      activationEpoch: 1,
      sessionGeneration: 1,
    },
    steps: [{ kind: 'director', action: 'intent', value: 'rollover rehearsal', expect: { ok: true } }],
  });
  assert.equal(controller.state().scenario.id, 'mission-013-rollover');
  controller.performInteractive({ kind: 'tool', tool: 'canvas-patch', arguments: { baseRevision: 0, requestId: 'base-approved', ops: [RECT_OP] } });
  controller.performInteractive({ kind: 'director', action: 'approve', revision: 1 });
  assert.equal(controller.state().snapshot.approvedRevision, 1);
  assert.equal(controller.state().snapshot.pendingRevision, null);

  const firstConnectPromise = controller.liveConnect();
  await waitFor(() => sockets.length === 1, 'first socket');
  const firstSocket = sockets[0]!;
  firstSocket.open();
  await waitFor(() => firstSocket.sent.some((payload) => payload.type === 'session.start'), 'first session.start');
  const firstStart = firstSocket.sent.find((payload) => payload.type === 'session.start') as any;
  assert.equal(firstStart.session.model, 'gpt-live-1.2');
  assert.equal(firstStart.session.speech_eagerness, 'low');
  assert.equal(firstStart.session.delegation.responses.model, 'gpt-5.4-mini');
  firstSocket.sessionStarted('sess-rollover-1');
  const firstConnected = await firstConnectPromise;
  assert.equal(firstConnected.ok, true);
  assert.equal(firstConnected.state.snapshot.scope.sessionGeneration, 2);
  assert.equal(firstConnected.state.snapshot.approvedRevision, 1);
  assert.equal(firstConnected.state.live.speechEagerness, 'low');

  const draftPromise = controller.liveMessage({ message: 'Add a pending draft element.' });
  await waitFor(() => firstSocket.sent.some((payload) => payload.type === 'response.create'), 'first draft response.create');
  firstSocket.message(responseCreated('resp_draft'));
  firstSocket.message(functionCallDone('call_draft', 'canvas-patch', {
    baseRevision: 1,
    requestId: 'pending-before-rollover',
    ops: [{ op: 'add', element: { id: 'draft-only', kind: 'text', x: 400, y: 200, text: 'draft', size: 18 } }],
  }, 'resp_draft'));
  firstSocket.message(responseCompleted('resp_draft', { input_tokens: 20, output_tokens: 5, total_tokens: 25 }));
  await waitFor(() => functionCallOutputs(firstSocket).length === 1, 'first draft output');
  firstSocket.message(responseCreated('resp_draft_2'));
  firstSocket.message(nestedEvent({ type: 'response.output_text.done', response_id: 'resp_draft_2', text: 'Added a pending draft element.' }));
  firstSocket.message(responseCompleted('resp_draft_2', { input_tokens: 10, output_tokens: 4, total_tokens: 14 }));
  await draftPromise;
  assert.equal(controller.state().snapshot.pendingRevision, 2);
  assert.equal(controller.state().snapshot.approvedRevision, 1);

  const disconnect = await controller.liveDisconnect();
  assert.equal(disconnect.ok, true);
  assert.equal(disconnect.state.live.status, 'disconnected');
  const firstSentBeforeLate = firstSocket.sent.length;
  firstSocket.message(functionCallDone('call_old_session', 'canvas-patch', {
    baseRevision: 2,
    requestId: 'old-generation-mutation',
    ops: [{ op: 'add', element: { id: 'stale-addition', kind: 'rect', x: 200, y: 60, w: 60, h: 60, fill: 'danger' } }],
  }, 'resp_old'));
  await settle(20);
  assert.equal(firstSocket.sent.length, firstSentBeforeLate, 'old session socket emits nothing after disconnect');
  assert.equal(controller.state().snapshot.pendingRevision, 2, 'old session event cannot mutate');

  const secondConnectPromise = controller.liveConnect();
  await waitFor(() => sockets.length === 2, 'second socket');
  const secondSocket = sockets[1]!;
  secondSocket.open();
  await waitFor(() => secondSocket.sent.some((payload) => payload.type === 'session.start'), 'second session.start');
  const secondStart = secondSocket.sent.find((payload) => payload.type === 'session.start') as any;
  assert.equal(secondStart.session.model, 'gpt-live-1.2');
  assert.equal(secondStart.session.speech_eagerness, 'low');
  assert.equal(secondStart.session.delegation.responses.model, 'gpt-5.4-mini');
  secondSocket.sessionStarted('sess-rollover-2');
  const secondConnected = await secondConnectPromise;
  assert.equal(secondConnected.ok, true);
  assert.equal(secondConnected.state.snapshot.scope.sessionGeneration, 3);
  assert.equal(secondConnected.state.snapshot.approvedRevision, 1, 'approved drawing survives provider rollover');
  assert.equal(secondConnected.state.snapshot.pendingRevision, null, 'pending draft is cleared by rollover policy');
  assert.equal(secondConnected.state.documents.pending, null);
  assert.equal(secondConnected.state.documents.approved !== null, true);
  assert.ok((controller.conversationState().references.historicalDrawings?.length ?? 0) >= 1, 'historical approved drawing reference retained');

  const askPromise = controller.liveMessage({ message: 'What drawing is approved right now?' });
  await waitFor(() => secondSocket.sent.some((payload) => payload.type === 'response.create'), 'second response.create');
  secondSocket.message(responseCreated('resp_ask'));
  secondSocket.message(functionCallDone('call_ask', 'read_live_canvas', {}, 'resp_ask'));
  secondSocket.message(responseCompleted('resp_ask', { input_tokens: 25, output_tokens: 5, total_tokens: 30 }));
  await waitFor(() => functionCallOutputs(secondSocket).length === 1, 'second read output');
  const askOutput = functionCallOutputs(secondSocket)[0]!.output;
  assert.equal(askOutput.ok, true);
  assert.equal(askOutput.result.source, 'approved');
  assert.equal(askOutput.result.revision, 1, 'current canvas description is accurate after rollover');
  assert.equal(askOutput.result.pendingRevision, null);
  assert.ok(askOutput.result.inspection.elements.some((entry: any) => entry.id === 'box'));
  assert.doesNotMatch(JSON.stringify(askOutput), /draft-only/);
  secondSocket.message(responseCreated('resp_ask_2'));
  secondSocket.message(nestedEvent({ type: 'response.output_text.done', response_id: 'resp_ask_2', text: 'One approved rectangle is on the canvas.' }));
  secondSocket.message(responseCompleted('resp_ask_2', { input_tokens: 12, output_tokens: 5, total_tokens: 17 }));
  const askResult = await askPromise;
  assert.equal(askResult.ok, true);
  assert.equal(askResult.reply, 'One approved rectangle is on the canvas.');
  assert.equal(askResult.state.live.generation, 3);
  assert.ok(askResult.state.live.toolActivity.some((entry) => entry.tool === 'read_live_canvas' && entry.ok));

  const termPromise = controller.liveTerminate();
  await waitFor(() => secondSocket.sent.some((payload) => payload.type === 'session.close'), 'second session.close');
  secondSocket.message({ type: 'session.closed', reason: 'close_requested', usage: { seconds: 1 } });
  const terminated = await termPromise;
  assert.equal(terminated.ok, true);
  assert.equal(terminated.state.live.sessionClosed, true);
});

test('GPT-Live disconnect/terminate revokes the session grant so late tool calls are refused', async () => {
  const canvas = createLiveCanvas({
    initialScope: { productionId: 'rehearsal-m013', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 },
  });
  canvas.syncSafety({ stopped: false, mode: 'discuss' });
  canvas.setAuthoring(true);
  const state = initialStage(deck);
  const safety = { stopped: false, muted: false, mode: 'discuss' };
  const deps: ShowToolDeps = {
    deck,
    state,
    enabled: true,
    visuals: [],
    liveCanvas: canvas,
    liveSafety: { ...safety },
    apply: () => ({ ok: true, status: 200, body: {} }),
  };
  const baseRegistry = createShowToolRegistry();
  const issued: string[] = [];
  const registry = {
    ...baseRegistry,
    issueGrant(input: Parameters<typeof baseRegistry.issueGrant>[0]) {
      const grant = baseRegistry.issueGrant(input);
      issued.push(grant.id);
      return grant;
    },
  };
  const sockets: FakeSocket[] = [];
  const session = createGptLiveSession({
    apiKey: 'sk-revoke-test',
    registry,
    resolveContext: () => ({ deps, scope: canvas.scope(), safety }),
    createSocket: (url, init) => {
      const socket = new FakeSocket(url, init);
      sockets.push(socket);
      return socket;
    },
    silentFrameCount: 0,
    connectTimeoutMs: 1000,
  });
  const connectPromise = session.connect();
  await waitFor(() => sockets.length === 1, 'revoke test socket');
  const socket = sockets[0]!;
  socket.open();
  await waitFor(() => socket.sent.some((payload) => payload.type === 'session.start'), 'session.start');
  socket.sessionStarted('sess-revoke');
  const connected = await connectPromise;
  assert.equal(connected.ok, true);
  assert.equal(issued.length, 1);
  const oldGrant = issued[0]!;
  const termPromise = session.terminate();
  await waitFor(() => socket.sent.some((payload) => payload.type === 'session.close'), 'terminate close');
  socket.message({ type: 'session.closed', reason: 'close_requested', usage: { seconds: 1 } });
  const terminated = await termPromise;
  assert.equal(terminated.ok, true);
  assert.equal(baseRegistry.getGrant(oldGrant)?.revoked, true);
  const staleCall = baseRegistry.dispatch({
    tool: 'canvas-patch',
    arguments: { baseRevision: 0, requestId: 'late-after-revoke', ops: [RECT_OP] },
    callId: 'late-call-1',
    grantId: oldGrant,
    deps,
    safety,
    currentScope: canvas.scope(),
  });
  assert.equal(staleCall.ok, false);
  assert.equal(staleCall.code, 'grant.revoked');
  assert.equal(canvas.directorState().pendingRevision, null);
});
