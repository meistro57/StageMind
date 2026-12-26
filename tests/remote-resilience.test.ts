// The controls must survive the network they run on.
//
// These run the SHIPPED client/remote.js and the shipped Director send() inside
// node:vm with fake timers and a fake fetch. Each case is a way a live show can
// go wrong: the Wi-Fi drops, a reply never comes, a thumb lands twice.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const remoteJs = readFileSync('client/remote.js', 'utf8');
const remoteHtml = readFileSync('client/remote.html', 'utf8');
const directorJs = readFileSync('client/director.js', 'utf8');
const activityKt = readFileSync(
  'android/app/src/main/java/com/meistro/stagemind/remote/MainActivity.kt',
  'utf8',
);

type Handler = (url: string, init: any) => unknown;
const HANG = Symbol('hang');

const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
};

/** Deterministic clock: nothing here sleeps for real. */
function clock() {
  let now = 100_000;
  let seq = 0;
  const timers = new Map<number, { at: number; every: number | null; fn: () => void }>();
  return {
    now: () => now,
    setTimeout: (fn: () => void, ms = 0) => (timers.set(++seq, { at: now + ms, every: null, fn }), seq),
    setInterval: (fn: () => void, ms: number) => (timers.set(++seq, { at: now + ms, every: ms, fn }), seq),
    clear: (id: number) => void timers.delete(id),
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        const [id, t] = due;
        now = Math.max(now, t.at);
        if (t.every === null) timers.delete(id);
        else t.at = now + t.every;
        t.fn();
        await flush();
      }
      now = end;
    },
  };
}

function fakeFetch(handler: Handler, calls: { url: string; body: any }[]) {
  return (url: string, init: any = {}) =>
    new Promise((resolve, reject) => {
      calls.push({ url, body: init.body ? JSON.parse(init.body) : null });
      init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      let answer: any;
      try {
        answer = handler(url, init);
      } catch (error) {
        reject(error);
        return;
      }
      if (answer === HANG) return;
      const { status = 200, body = {} } = answer;
      resolve({
        ok: status < 400,
        status,
        text: async () => JSON.stringify(body),
        json: async () => body,
      });
    });
}

const base = { mode: 'slides', slide: 1, total: 5, muted: false, stopped: false, revision: 10 };

function bootRemote(handler: Handler) {
  const time = clock();
  const calls: { url: string; body: any }[] = [];
  const streams: any[] = [];
  const docListeners = new Map<string, () => void>();
  function element(): any {
    const listeners = new Map<string, (e: any) => unknown>();
    const self: any = {
      hidden: false, disabled: false, dataset: {}, textContent: '', value: '', className: '', children: [],
      classList: { toggle() {}, add() {}, remove() {} },
      setAttribute() {}, focus() {}, select() {},
      addEventListener: (t: string, fn: (e: any) => unknown) => void listeners.set(t, fn),
      appendChild: (c: any) => self.children.push(c),
      querySelectorAll: () => self.children,
      fire: (t: string) => listeners.get(t)?.({ currentTarget: self, preventDefault() {} }),
    };
    return self;
  }
  const nodes = new Map<string, any>();
  const node = (id: string) => (nodes.has(id) || nodes.set(id, element()), nodes.get(id));
  const stop = element();
  stop.dataset.stop = '1';
  stop.textContent = 'STOP';
  const next = element();
  next.dataset.cmd = '{"type":"next"}';
  next.textContent = 'Next';
  const musicOn = element();
  musicOn.dataset.music = 'play';
  class ES {
    listeners = new Map<string, (e: any) => void>();
    closed = false;
    onopen: any; onerror: any;
    constructor() { streams.push(this); }
    addEventListener(t: string, fn: any) { this.listeners.set(t, fn); }
    close() { this.closed = true; }
  }
  class FakeDate extends Date { static override now() { return time.now(); } }
  const document: any = {
    visibilityState: 'visible',
    getElementById: node,
    querySelectorAll: () => [stop, next, musicOn],
    createElement: element,
    addEventListener: (t: string, fn: () => void) => void docListeners.set(t, fn),
  };
  const sandbox: any = {
    document, EventSource: ES, Date: FakeDate, AbortController, console,
    navigator: { userAgent: 'test' },
    fetch: fakeFetch(handler, calls),
    setTimeout: time.setTimeout, clearTimeout: time.clear,
    setInterval: time.setInterval, clearInterval: time.clear,
    addEventListener() {},
  };
  runInNewContext(remoteJs, sandbox);
  return { time, calls, streams, node, stop, next, musicOn, document, docListeners };
}

/** A server that is up, paired, and answers everything. */
const healthy = (state: () => any): Handler => (url) => {
  if (url.endsWith('/whoami')) return { body: { director: true } };
  if (url.endsWith('/layout')) return { body: { active: false } };
  if (url.endsWith('/music/state')) return { body: { music: null } };
  return { body: url.endsWith('/state') ? state() : { changed: true, state: state() } };
};

const swallow = (t: any) => {
  // The shipped bug WAS an unhandled rejection; keep it from killing the runner
  // so the assertion below is what reports it.
  const quiet = () => {};
  process.on('unhandledRejection', quiet);
  t.after(() => process.off('unhandledRejection', quiet));
};

test('the phone keeps retrying after the server disappears, and recovers', async (t) => {
  swallow(t);
  let up = true;
  const ok = healthy(() => base);
  const app = bootRemote((url, init) => {
    if (!up) throw new TypeError('Failed to fetch');
    return ok(url, init);
  });
  await flush();
  assert.equal(app.streams.length, 1);
  app.streams[0].onopen();
  await flush();

  up = false;
  app.streams[0].onerror();
  await flush();
  await app.time.advance(1500);
  assert.ok(app.streams.length > 1, 'a dead network must schedule another attempt');

  up = true;
  app.streams.at(-1).onerror();
  await flush();
  await app.time.advance(20_000);
  app.streams.at(-1).onopen();
  await flush();
  assert.equal(app.node('connection-text').textContent, 'Live');
});

test('a silently dead link is detected without waiting for a stream error', async (t) => {
  swallow(t);
  let up = true;
  const ok = healthy(() => base);
  const app = bootRemote((url, init) => (up ? ok(url, init) : HANG));
  await flush();
  app.streams[0].onopen();
  await flush();
  assert.equal(app.node('connection-text').textContent, 'Live');
  up = false;
  await app.time.advance(20_000);
  assert.notEqual(app.node('connection-text').textContent, 'Live', 'must not claim Live on a dead link');
});

test('waking the phone reconnects immediately', async (t) => {
  swallow(t);
  const app = bootRemote(healthy(() => base));
  await flush();
  app.streams[0].onopen();
  await flush();
  app.docListeners.get('visibilitychange')?.();
  await flush();
  assert.equal(app.streams.length, 2);
  assert.ok(app.streams[0].closed);
});

test('STOP is retried when the reply is lost, and says so if it never lands', async (t) => {
  swallow(t);
  let drops = 1;
  let stopped = false;
  const ok = healthy(() => ({ ...base, stopped, revision: stopped ? 11 : 10 }));
  const app = bootRemote((url, init) => {
    if (url.endsWith('/command')) {
      if (drops-- > 0) throw new TypeError('Failed to fetch');
      stopped = true;
    }
    return ok(url, init);
  });
  await flush();
  void app.stop.fire('click');
  await flush();
  await app.time.advance(1000);
  assert.equal(stopped, true, 'the second attempt must reach the server');

  stopped = false;
  drops = 99;
  // Long enough for the idle check to learn that the laptop cleared the stop.
  await app.time.advance(11_000);
  void app.stop.fire('click');
  await flush();
  await app.time.advance(15_000);
  assert.match(app.node('status').textContent, /NOT CONFIRMED/);
});

test('STOP cannot clear while its HTTP acknowledgement is pending, even if SSE already latched it', async () => {
  const latched = { ...base, stopped: true, revision: 11 };
  const ok = healthy(() => base);
  const app = bootRemote((url, init) => {
    if (url.endsWith('/command') && JSON.parse(init.body).type === 'emergency-stop') return HANG;
    return ok(url, init);
  });
  await flush();
  void app.stop.fire('click');
  await flush();
  void app.stop.fire('click'); // before either SSE or HTTP confirmation
  await flush();
  app.streams.at(-1).listeners.get('state')({ data: JSON.stringify({ payload: latched }) });
  void app.stop.fire('click');
  await flush();
  assert.equal(app.calls.filter(c => c.body?.type === 'clear-emergency').length, 0);
  assert.equal(app.calls.filter(c => c.body?.type === 'emergency-stop').length, 1);
});

test('a panicked double tap on STOP does not clear the stop', async (t) => {
  swallow(t);
  let stopped = false;
  let revision = 10;
  const app = bootRemote((url, init) => {
    if (url.endsWith('/command')) {
      stopped = JSON.parse(init.body).type === 'emergency-stop';
      revision++;
    }
    return healthy(() => ({ ...base, stopped, revision }))(url, init);
  });
  await flush();
  void app.stop.fire('click');
  await flush();
  assert.equal(stopped, true);
  void app.stop.fire('click');
  await flush();
  assert.equal(stopped, true, 'second tap of a double tap must not un-stop the show');
  await app.time.advance(2000);
  void app.stop.fire('click');
  await flush();
  assert.equal(stopped, false, 'a deliberate later tap still clears');
});

test('a restarted server, counting from zero again, is believed', async (t) => {
  swallow(t);
  let current: any = base;
  const app = bootRemote(healthy(() => current));
  await flush();
  assert.equal(app.node('slide-info').textContent, '2 / 5');
  current = { ...base, slide: 0, revision: 1 };
  void app.next.fire('click');
  await flush();
  assert.equal(app.node('slide-info').textContent, '1 / 5');
});

test('a lost navigation tap is reported, never blindly repeated', async (t) => {
  swallow(t);
  const ok = healthy(() => base);
  const app = bootRemote((url, init) => {
    if (url.endsWith('/command')) throw new TypeError('Failed to fetch');
    return ok(url, init);
  });
  await flush();
  void app.next.fire('click');
  await flush();
  await app.time.advance(10_000);
  assert.equal(app.calls.filter((c) => c.url.endsWith('/command')).length, 1);
  assert.equal(app.node('status').dataset.tone, 'error');
});

test('a refusal, a moved stage and a changed production are told apart', async (t) => {
  swallow(t);
  let answer: any;
  const ok = healthy(() => base);
  const app = bootRemote((url, init) => (url.endsWith('/command') ? { status: 409, body: answer } : ok(url, init)));
  await flush();
  const tap = async (body: any) => {
    answer = body;
    void app.next.fire('click');
    await flush();
    return app.node('status').textContent;
  };
  assert.match(await tap({ stale: true, state: base }), /Stage moved/);
  assert.match(await tap({ stale: true, layout: { active: false } }), /Production changed/);
  assert.match(await tap({ refused: 'already on the last slide', state: base }), /already on the last slide/);
});

test('the Android volume keys can find the page\'s Next and Previous buttons', () => {
  // The app selects with :not([data-alias]); a data-alias on the only Next
  // button left Volume Down doing nothing but a reject buzz.
  assert.match(activityKt, /NEXT_SEL = .*:not\(\[data-alias\]\)/);
  for (const type of ['next', 'previous']) {
    const button = remoteHtml.match(new RegExp(`<button[^>]*"type":"${type}"[^>]*>`))?.[0];
    assert.ok(button, `${type} button exists`);
    assert.doesNotMatch(button, /data-alias/);
  }
});

function directorSend(handler: Handler) {
  const time = clock();
  const calls: { url: string; body: any }[] = [];
  const rendered: any[] = [];
  const status: string[] = [];
  const from = directorJs.indexOf('// --- show commands');
  const code = directorJs.slice(from, directorJs.indexOf('// --- provider settings'));
  const sandbox: any = {
    AbortController, setTimeout: time.setTimeout, clearTimeout: time.clear,
    fetch: fakeFetch(handler, calls),
    record: (s: any) => rendered.push(s),
    setStatus: (s: string) => status.push(s),
  };
  runInNewContext(
    `let inFlight = false; let current = null; function render(s) { current = s; record(s); }\n${code}\nglobalThis.go = send;`,
    sandbox,
  );
  return { send: sandbox.go as (c: any) => Promise<void>, calls, rendered, status, time };
}

test('Director STOP is sent even while another command is waiting', async () => {
  const d = directorSend((_url, init) =>
    JSON.parse(init.body).type === 'next' ? HANG : { body: { changed: true, state: { ...base, stopped: true, revision: 11 } } });
  void d.send({ type: 'next' });
  void d.send({ type: 'previous' });
  void d.send({ type: 'emergency-stop' });
  await flush();
  assert.deepEqual(d.calls.map((c) => c.body.type), ['next', 'emergency-stop']);
  assert.equal(d.rendered.at(-1).stopped, true);
});

test('a hung Director command releases the console instead of locking it', async () => {
  let hang = true;
  const d = directorSend(() => (hang ? HANG : { body: { changed: true, state: base } }));
  void d.send({ type: 'next' });
  await flush();
  await d.time.advance(10_000);
  hang = false;
  void d.send({ type: 'next' });
  await flush();
  assert.equal(d.calls.length, 2);
});

test('a slow older reply cannot paint over a STOP', async () => {
  const d = directorSend((_url, init) => ({
    body: {
      changed: true,
      state: JSON.parse(init.body).type === 'emergency-stop' ? { ...base, stopped: true, revision: 11 } : base,
    },
  }));
  await d.send({ type: 'emergency-stop' });
  await d.send({ type: 'next' });
  assert.equal(d.rendered.at(-1).stopped, true, 'revision 10 must not replace revision 11');
});
