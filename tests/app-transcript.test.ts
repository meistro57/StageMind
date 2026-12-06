// Does the SHIPPED bench client render a real interleaved conversation as
// chronological STACKED TURNS, not speaker-wide blocks? (public issue #3)
//
// The previous transcript keyed deltas by item_id/response_id only. The owner's
// first real conversation showed the failure: the presenter talks, the guide
// answers, the presenter interrupts the guide, the guide resumes -- and the log
// became one blue "you" block followed by one green "stagemind" block, with the
// actual order of the conversation destroyed.
//
// This runs client/app.js, the shipped file, against a minimal DOM stub. It is
// not a browser; it is the real code path with a fake document. If the client
// stops stacking turns, or folds diagnostics into the transcript, this fails.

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
      /* the buttons are not clicked in this test */
    },
  };
  return el;
}

/** Depth-first text of an element with its own textContent first, then children. */
function textOf(el: El | null | undefined): string {
  if (!el) return '';
  return el.textContent + el.children.map((c) => (c.tag === '#text' ? c.textContent : textOf(c))).join('');
}

function bootBench() {
  const byId = new Map<string, El>();
  const logEl = makeElement();
  for (const id of ['start', 'stop', 'status', 'config', 'log', 'player']) byId.set(id, makeElement());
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
  const win = {
    document: doc,
    addEventListener: () => undefined,
    isSecureContext: true,
    RTCPeerConnection: function Stub() {},
    navigator: { mediaDevices: { getUserMedia: () => Promise.resolve() }, sendBeacon: () => true },
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }),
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
    Error,
    setTimeout,
    clearTimeout,
  });
  const code =
    readFileSync(resolve('client/app.js'), 'utf8') +
    '\n;globalThis.__bench = { handleServerEvent, transcriptState, applyTranscriptDelta, createTranscript, closeTranscriptTurn, markInterrupted };';
  vm.runInContext(code, ctx);
  const bench = (ctx as unknown as { __bench: any }).__bench;
  const send = (event: unknown) => bench.handleServerEvent(JSON.stringify(event));
  // Turn rows are exactly the direct children of the log with a data-turn attr.
  const turns = () => logEl.children.filter((c) => c.dataset && 'turn' in c.dataset);
  return { bench, send, turns, logEl };
}

test('an interleaved conversation renders as chronological stacked turns', () => {
  const { send, turns } = bootBench();
  send({ type: 'session.started' });
  send({ type: 'session.input_transcript.delta', item_id: 'u1', delta: 'Show me the next slide.' });
  send({ type: 'session.input_transcript.done', item_id: 'u1' });
  send({ type: 'session.output_transcript.delta', item_id: 'a1', delta: 'This is the revenue chart.' });
  send({ type: 'session.output_transcript.done', item_id: 'a1' });
  send({ type: 'session.input_transcript.delta', item_id: 'u2', delta: 'No, the cost one.' });
  send({ type: 'session.input_transcript.done', item_id: 'u2' });
  send({ type: 'session.output_transcript.delta', item_id: 'a2', delta: 'Cost per unit, then.' });

  const rows = turns();
  assert.equal(rows.length, 4, `expected 4 stacked turns, got ${rows.length}: ${rows.map(textOf).join(' | ')}`);
  assert.deepEqual(rows.map((r) => r.dataset.speaker), ['user', 'agent', 'user', 'agent']);
  assert.equal(textOf(rows[0]).trim(), 'you: Show me the next slide.');
  assert.equal(textOf(rows[1]).trim(), 'stagemind: This is the revenue chart.');
  assert.equal(textOf(rows[2]).trim(), 'you: No, the cost one.');
  assert.equal(textOf(rows[3]).trim(), 'stagemind: Cost per unit, then.');
  // The whole point: the user does NOT collapse into one block.
  assert.ok(!textOf(rows[0]).includes('No, the cost one'), 'the second user utterance must be its own turn');
});

test('consecutive deltas from one speaker stay in ONE turn', () => {
  const { send, turns } = bootBench();
  send({ type: 'session.input_transcript.delta', item_id: 'u1', delta: 'Hello' });
  send({ type: 'session.input_transcript.delta', item_id: 'u1', delta: ' there' });
  send({ type: 'session.input_transcript.delta', item_id: 'u1', delta: ', Eli.' });
  const rows = turns();
  assert.equal(rows.length, 1);
  assert.equal(textOf(rows[0]).trim(), 'you: Hello there, Eli.');
});

test('a provider that sends no item_id still splits turns on speaker change', () => {
  const { send, turns } = bootBench();
  send({ type: 'session.input_transcript.delta', delta: 'First' });
  send({ type: 'session.output_transcript.delta', delta: 'Reply' });
  send({ type: 'session.input_transcript.delta', delta: 'Second' });
  const rows = turns();
  assert.equal(rows.length, 3, 'speaker changes alone must start new turns');
  assert.deepEqual(rows.map((r) => r.dataset.speaker), ['user', 'agent', 'user']);
  assert.equal(textOf(rows[2]).trim(), 'you: Second');
});

test('a new response id starts a new turn for the SAME speaker', () => {
  const { send, turns } = bootBench();
  send({ type: 'session.output_transcript.delta', item_id: 'a1', delta: 'One' });
  send({ type: 'session.output_transcript.delta', item_id: 'a2', delta: 'Two' });
  const rows = turns();
  assert.equal(rows.length, 2, 'two distinct utterances are two turns');
});

test('an interruption labels and closes the guide turn, and the next reply is a new turn', () => {
  const { send, turns } = bootBench();
  send({ type: 'session.output_transcript.delta', item_id: 'a1', delta: 'The chart shows' });
  send({ type: 'session.output_transcript.interrupted', item_id: 'a1' });
  send({ type: 'session.output_transcript.delta', item_id: 'a2', delta: 'Sure -- the cost chart.' });
  const rows = turns();
  assert.equal(rows.length, 2);
  assert.equal(rows[0]!.dataset.interrupted, 'true');
  assert.ok(textOf(rows[0]).includes('[interrupted]'), 'the cut-off turn must be marked');
  assert.equal(rows[1]!.dataset.interrupted, undefined);
  assert.equal(textOf(rows[1]).trim(), 'stagemind: Sure -- the cost chart.');
});

test('diagnostics never become transcript turns', () => {
  const { send, turns, logEl } = bootBench();
  send({ type: 'session.started' });
  send({ type: 'session.input_transcript.delta', item_id: 'u1', delta: 'Hi' });
  send({ type: 'error', error: { message: 'Live reported an error.', diagnostic: { family: 'rate', status: 429 } } });
  send({ type: 'session.delegation.created', delegation: { id: 'd1', target: 'client' } });
  const rows = turns();
  assert.equal(rows.length, 1, 'only the transcript delta is a turn');
  // ...but the diagnostics are visibly logged, in the same scrollback.
  const all = logEl.children.map(textOf).join('\n');
  assert.ok(/rate/.test(all) && /429/.test(all), 'the error diagnosis must be shown to the operator');
  assert.ok(/Delegation d1/.test(all));
});

test('the reducer itself keeps turns and diagnostics in separate lists', () => {
  const { bench } = bootBench();
  const state = bench.createTranscript();
  const t = bench.applyTranscriptDelta(state, 'user', 'you', { delta: 'x' });
  bench.markInterrupted(state, 'user');
  bench.closeTranscriptTurn(state, 'user');
  assert.equal(state.turns.length, 1);
  assert.equal(t.interrupted, true);
  assert.equal(JSON.stringify(state.diagnostics), '[]', 'transcript state carries no diagnostics');
});
