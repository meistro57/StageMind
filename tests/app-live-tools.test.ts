import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';

interface El {
  tag: string;
  className: string;
  dataset: Record<string, string>;
  textContent: string;
  children: El[];
  lastChild: El | null;
  append: (...nodes: unknown[]) => void;
  appendChild: (child: El) => void;
  addEventListener: (type: string, fn: () => void) => void;
  parent: El | null;
  scrollTop: number;
  scrollHeight: number;
  disabled: boolean;
  srcObject?: unknown;
}

function makeElement(tag = 'div'): El {
  const el: El = {
    tag,
    className: '',
    dataset: {},
    textContent: '',
    children: [],
    lastChild: null,
    scrollTop: 0,
    scrollHeight: 100,
    disabled: false,
    parent: null,
    append(...nodes: unknown[]) {
      for (const n of nodes) {
        if (typeof n === 'string') {
          const t = makeElement('#text');
          t.textContent = n;
          el.children.push(t);
        } else {
          const e = n as El;
          e.parent = el;
          el.children.push(e);
        }
        el.lastChild = el.children[el.children.length - 1] ?? null;
      }
    },
    appendChild(child: El) {
      el.append(child);
    },
    addEventListener() {
      /* not clicked here */
    },
  };
  return el;
}

type Reply = { status?: number; body?: unknown; delayMs?: number } | 'network-error';

function boot(replies: Record<string, Reply>) {
  const byId = new Map<string, El>();
  for (const id of ['start', 'stop', 'status', 'config', 'log', 'player']) byId.set(id, makeElement());
  const logEl = makeElement();
  byId.set('log', logEl);
  const doc = {
    getElementById: (id: string) => byId.get(id) ?? null,
    createElement: (tag: string) => makeElement(tag),
    createTextNode: (text: string) => {
      const t = makeElement('#text');
      t.textContent = text;
      return t;
    },
  };
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchStub = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const key = Object.keys(replies).sort((a, b) => b.length - a.length).find((entry) => url.includes(entry));
    const reply = key ? replies[key]! : ({ body: {} } as Reply);
    if (reply === 'network-error') throw new TypeError('connect ECONNREFUSED');
    if (reply.delayMs) await new Promise((resolve) => setTimeout(resolve, reply.delayMs));
    return {
      ok: (reply.status ?? 200) < 400,
      status: reply.status ?? 200,
      json: async () => reply.body ?? {},
    };
  };
  const win = {
    document: doc,
    addEventListener: () => undefined,
    isSecureContext: true,
    RTCPeerConnection: function Stub() {},
    navigator: { mediaDevices: { getUserMedia: () => Promise.resolve() }, sendBeacon: () => true },
    fetch: fetchStub,
    setTimeout,
    clearTimeout,
    console,
  };
  const ctx = vm.createContext({
    ...win,
    window: win,
    document: doc,
    navigator: win.navigator,
    console,
    JSON,
    Math,
    Date,
    Promise,
    Map,
    Set,
    Error,
    TypeError,
    TextEncoder,
    setTimeout,
    clearTimeout,
  });
  const code =
    readFileSync(resolve('client/app.js'), 'utf8') +
    '\n;globalThis.__bench = { handleServerEvent, setChannel: (c) => { channel = c; }, setToolGrant: (g) => { sessionToolGrantId = g; }, expire: () => expireLiveToolState(), getSeen: () => Array.from(liveToolCallsSeen) };';
  vm.runInContext(code, ctx);
  const bench = (ctx as unknown as { __bench: any }).__bench;
  const sent: any[] = [];
  const channel = { readyState: 'open', send: (payload: string) => sent.push(JSON.parse(payload)) };
  bench.setChannel(channel);
  const send = (event: unknown) => bench.handleServerEvent(JSON.stringify(event));
  return { bench, send, sent, calls, logEl };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

const responseEvent = (inner: Record<string, unknown>, delegationId = 'dlg_resp') => ({
  type: 'response.event',
  event_id: `evt_${String(inner.type)}`,
  delegation_id: delegationId,
  event: inner,
});

const responseCreatedEvent = (responseId = 'resp_1') => responseEvent({
  type: 'response.created',
  response_id: responseId,
  response: { id: responseId, output: [] },
});

const functionCallEvent = (callId: string, args = '{}', responseId = 'resp_1', itemId = `fc_${callId}`) => responseEvent({
  type: 'response.output_item.done',
  response_id: responseId,
  item: {
    type: 'function_call',
    id: itemId,
    call_id: callId,
    name: 'canvas-patch',
    arguments: args,
  },
});

const responseCompletedEvent = (responseId = 'resp_1', output: unknown[] = []) => responseEvent({
  type: 'response.completed',
  response_id: responseId,
  response: { id: responseId, output },
});

test('shipped voice client collects multiple function calls in one response and continues exactly once after empty response.completed output', async () => {
  const { bench, send, sent, calls } = boot({
    '/api/show/tools': { status: 200, body: { ok: true, tool: 'canvas-patch', callId: 'call_1', status: 'ok', result: { pendingRevision: 1 }, approvedRevision: 0, pendingRevision: 1, approvalRequired: true } },
  });
  bench.setToolGrant('grant-fixture');
  send({ type: 'session.delegation.created', delegation: { id: 'dlg_resp', target: 'responses', response_id: 'resp_1' } });
  send(responseCreatedEvent('resp_1'));
  send(functionCallEvent('call_1', '{"baseRevision":0,"requestId":"live-1","ops":[]}'));
  send(functionCallEvent('call_2', '{"baseRevision":1,"requestId":"live-2","ops":[]}'));
  await settle();
  assert.equal(calls.filter((entry) => entry.url.includes('/api/show/tools')).length, 2);
  assert.equal(sent.length, 0, 'no tool results or continuation are sent before the response completes and all calls settle');
  send(responseCompletedEvent('resp_1', []));
  await settle();
  assert.equal(sent.length, 3);
  assert.equal(sent[0].type, 'response.item.create');
  assert.equal(sent[0].item.type, 'function_call_output');
  assert.equal(sent[0].item.call_id, 'call_1');
  assert.equal(sent[1].type, 'response.item.create');
  assert.equal(sent[1].item.call_id, 'call_2');
  assert.equal(sent[2].type, 'response.create');
  assert.equal(sent.filter((frame) => frame.type === 'response.create').length, 1, 'exactly one continuation for the response');
  const output = JSON.parse(sent[0].item.output);
  assert.equal(output.ok, true);
  assert.equal(output.pendingRevision, 1);
  const dispatchBody = JSON.parse(String(calls.find((entry) => entry.url.includes('/api/show/tools'))!.init?.body));
  assert.equal(dispatchBody.grantId, 'grant-fixture');
  assert.equal(dispatchBody.callId, 'call_1');

  send(functionCallEvent('call_1', '{"baseRevision":0,"requestId":"live-1","ops":[]}'));
  send(responseCompletedEvent('resp_1', []));
  await settle();
  assert.equal(calls.filter((entry) => entry.url.includes('/api/show/tools')).length, 2, 'duplicate call_id is not dispatched again');
  assert.equal(sent.length, 3, 'duplicate call and duplicate empty completion produce no extra frames');

  send(functionCallEvent('call_3', '{}', 'resp_2'));
  send(responseCompletedEvent('resp_2', []));
  await settle();
  assert.equal(calls.filter((entry) => entry.url.includes('/api/show/tools')).length, 3);
  assert.equal(sent.length, 5);
  assert.equal(sent[3].type, 'response.item.create');
  assert.equal(sent[3].item.call_id, 'call_3');
  assert.equal(sent[4].type, 'response.create');
  assert.deepEqual([...bench.getSeen()].sort(), ['call_1', 'call_2', 'call_3']);

  send(responseCreatedEvent('resp_text'));
  send(responseCompletedEvent('resp_text', []));
  await settle();
  assert.equal(sent.length, 5, 'empty response.completed without function calls sends nothing');
});

test('shipped voice client reports dispatch failures as tool outputs and ignores responses delegations for context lookup', async () => {
  const { bench, send, sent, calls } = boot({
    '/api/show/tools': 'network-error',
    '/api/context/recall': { status: 200, body: { ok: true, result: { spoken: 'should not be called' } } },
  });
  bench.setToolGrant(null);
  send({ type: 'session.delegation.created', delegation: { id: 'dlg_resp', target: 'responses', response_id: 'resp_1' } });
  await settle();
  assert.equal(calls.filter((entry) => entry.url.includes('/api/context/recall')).length, 0);
  send(functionCallEvent('call_fail', '{}', 'resp_fail'));
  send(responseCompletedEvent('resp_fail', []));
  await settle();
  assert.equal(sent.length, 2);
  assert.equal(sent[0].type, 'response.item.create');
  const output = JSON.parse(sent[0].item.output);
  assert.equal(output.ok, false);
  assert.equal(output.code, 'dispatch.failed');
  assert.equal(sent[1].type, 'response.create');
});

test('shipped voice client drops delayed function calls and in-flight results after session expiry', async () => {
  const { bench, send, sent, calls } = boot({
    '/api/show/tools': { status: 200, body: { ok: true }, delayMs: 40 },
  });
  bench.setToolGrant('grant-expiring');
  send(responseCreatedEvent('resp_delayed'));
  send(functionCallEvent('call_delayed', '{}', 'resp_delayed'));
  await new Promise((resolve) => setTimeout(resolve, 5));
  bench.expire();
  await new Promise((resolve) => setTimeout(resolve, 70));
  assert.equal(calls.filter((entry) => entry.url.includes('/api/show/tools')).length, 1);
  assert.equal(sent.length, 0, 'in-flight result from an expired session is discarded');
  send(responseCompletedEvent('resp_delayed', []));
  send(functionCallEvent('call_after', '{}', 'resp_after'));
  send(responseCreatedEvent('resp_after'));
  await settle();
  assert.equal(calls.filter((entry) => entry.url.includes('/api/show/tools')).length, 1, 'delayed function call after expiry is not dispatched');
  assert.equal(sent.length, 0, 'delayed events from an expired session produce no frames');
});
