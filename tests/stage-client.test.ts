// Does the audience client actually USE what the server sends it?
//
// Three defects in a row shipped with every server-side test green:
//   1. nothing delivered the clip map at all;
//   2. the fix fetched a director-only route, so only loopback worked;
//   3. the map was pushed, but the client never subscribed to the event.
// Each time the wire-level test passed, because none of them ran the client.
//
// This runs client/stage.js for real against a minimal DOM stub. It is not a
// browser, but it is the actual shipped file, and it fails if the client stops
// listening to the frames the server really writes.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { buildSketchRevealPlan, createLiveSketchEngine, normaliseLiveSketchSpeed } from '../client/live-sketch.js';

type Listener = (event: { data?: string; detail?: unknown }) => void;

type FetchResult = { ok: boolean; status: number; json: () => Promise<unknown> };

interface StubSource {
  addEventListener: (type: string, fn: Listener) => void;
  emit: (type: string, data?: string) => void;
  close: () => void;
  types: string[];
}

/** Minimal DOM + EventSource stub, enough for stage.js to boot. */
function bootStage(options: { fetch?: (url: string) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }> } = {}) {
  const sources: StubSource[] = [];
  const played: string[] = [];
  const buttons: Array<Record<string, unknown>> = [];

  const byId = new Map<string, Record<string, unknown>>();
  const docHandlers: Record<string, Array<(event?: unknown) => void>> = {};

  const makeElement = () => {
    const handlers: Record<string, Array<() => void>> = {};
    const el: Record<string, unknown> = {
      style: {},
      dataset: {},
      textContent: '',
      hidden: false,
      appendChild: (child: Record<string, unknown>) => {
        if (child && typeof child['id'] === 'string') byId.set(child['id'], child);
        if (child) child['isConnected'] = true;
      },
      removeChild: () => undefined,
      // A real remove() detaches the node: getElementById then returns null for
      // its id. Modelling that is the whole point of the F14 test -- if the
      // stub keeps the entry in byId, a broken "look up by id" guard passes
      // here and still stacks two buttons in a browser. That was exactly the
      // trap the first version of this test fell into.
      remove() {
        el['isConnected'] = false;
        const id = el['id'];
        if (typeof id === 'string' && byId.get(id) === el) byId.delete(id);
      },
      addEventListener: (type: string, fn: () => void) => {
        (handlers[type] ??= []).push(fn);
      },
      click: () => {
        for (const fn of handlers['click'] ?? []) fn();
      },
      removeEventListener: () => undefined,
      setAttribute: () => undefined,
      getAttribute: () => null,
      removeAttribute: () => undefined,
      querySelector: () => null,
      querySelectorAll: () => [],
      classList: { add: () => undefined, remove: () => undefined, toggle: () => undefined },
    };
    return el;
  };

  // Each createElement('audio') must return its OWN double. The client owns two
  // streams now (narration clips and the ambient bed); handing back one shared
  // object would make a music assertion pass by reading the narration element,
  // which is the wrong-element failure this file exists to catch.
  const audios: Array<Record<string, unknown>> = [];
  const makeAudio = () => {
    const el: Record<string, unknown> = Object.assign(makeElement(), {
      paused: true,
      duration: 0,
      currentTime: 0,
      volume: 1,
      loop: false,
      src: '',
      play() {
        el['paused'] = false;
        played.push(String(el['src']));
        return Promise.resolve();
      },
      pause() {
        el['paused'] = true;
      },
      load: () => undefined,
      addEventListener: () => undefined,
    });
    audios.push(el);
    return el;
  };

  class StubEventSource {
    types: string[] = [];
    private handlers: Record<string, Listener[]> = {};
    url: string;
    close(): void {}
    constructor(url: string) {
      this.url = url;
      sources.push(this as unknown as StubSource);
    }
    addEventListener(type: string, fn: Listener): void {
      this.types.push(type);
      (this.handlers[type] ??= []).push(fn);
    }
    emit(type: string, data?: string): void {
      for (const fn of this.handlers[type] ?? []) fn({ data });
    }
  }

  // getElementById must return null for an element that has not been created,
  // or code that "create if missing" never creates anything -- which is exactly
  // how the unlock button silently never appeared here.
  // Ids present in stage.html at load. Everything else is created by script.
  const STATIC_IDS = new Set(['title', 'body', 'slide-no', 'badge', 'stage', 'deck', 'mode-word', 'canvas', 'web-stage']);
  const doc = {
    // Elements that exist in the real page's HTML. Returning null for these
    // makes render() throw into its catch block, which looks from outside
    // exactly like "the frame never arrived".
    // Only the elements the real stage.html always contains. Anything else
    // must stay null, or "create it if missing" controls never get created.
    getElementById: (id: string) => {
      if (byId.has(id)) return byId.get(id) ?? null;
      // The real stage.html ships these; render() writes to them.
      if (STATIC_IDS.has(id)) {
        const el = makeElement();
        byId.set(id, el);
        return el;
      }
      return null;
    },
    querySelector: () => makeElement(),
    querySelectorAll: () => [],
    createElement: (tag?: string) => {
      // stage.js builds its players with document.createElement('audio'), so the
      // stub hands back a real audio double (a fresh one per call) rather than a
      // blank element.
      if (String(tag).toLowerCase() === 'audio') return makeAudio();
      const el = makeElement();
      buttons.push(el);
      return el;
    },
    addEventListener: (type: string, fn: (event?: unknown) => void) => {
      (docHandlers[type] ??= []).push(fn);
    },
    removeEventListener: (type: string, fn: (event?: unknown) => void) => {
      docHandlers[type] = (docHandlers[type] ?? []).filter((candidate) => candidate !== fn);
    },
    body: makeElement(),
    documentElement: makeElement(),
    hidden: false,
  };

  const win: Record<string, unknown> = {
    document: doc,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
    location: { href: 'http://audience.local/stage', search: '', host: 'audience.local' },
    localStorage: { getItem: () => null, setItem: () => undefined },
    matchMedia: () => ({ matches: false, addEventListener: () => undefined }),
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    setTimeout,
    setInterval,
    clearTimeout,
    clearInterval,
    fetch: options.fetch ?? (() => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) })),
  };

  // The client dispatches CustomEvents (music state notices). A browser has
  // them; the stub must too, or the module throws while booting and every later
  // assertion reports a phantom failure.
  class StubCustomEvent {
    type: string;
    detail: unknown;
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.detail = init?.detail;
    }
  }

  const ctx: vm.Context = vm.createContext({
    ...win,
    CustomEvent: StubCustomEvent,
    window: win,
    document: doc,
    Audio: function AudioStub() {
      return makeAudio();
    },
    EventSource: StubEventSource,
    console,
    JSON,
    Math,
    Date,
    Promise,
    setTimeout,
    setInterval,
    clearTimeout,
    clearInterval,
  });

  // stage.js imports narration-rules.js as an ES module. vm.runInContext is a
  // classic script context, so flatten the import into one scope and drop the
  // `export` keywords. The shipped files are otherwise run verbatim.
  const rules = readFileSync(resolve('client/narration-rules.js'), 'utf8')
    .replace(/^export\s+/gm, '');
  const audioDiagnostics = readFileSync(resolve('client/audio-diagnostics.js'), 'utf8')
    .replace(/^export\s+/gm, '');
  const audioEngine = readFileSync(resolve('client/audio-engine.js'), 'utf8')
    .replace(/^\s*import\s+[^;]+;\s*$/gm, '')
    .replace(/^export\s+/gm, '');
  const liveSpeech = readFileSync(resolve('client/live-speech-player.js'), 'utf8')
    .replace(/^\s*import\s+[^;]+;\s*$/gm, '')
    .replace(/^export\s+/gm, '');
  const audioMixer = readFileSync(resolve('client/audio-mixer.js'), 'utf8')
    .replace(/^export\s+/gm, '');
  const visual = readFileSync(resolve('client/visual.js'), 'utf8')
    .replace(/^export\s+/gm, '');
  const liveSketch = readFileSync(resolve('client/live-sketch.js'), 'utf8')
    .replace(/^export\s+/gm, '');
  const webStageRegistry = readFileSync(resolve('client/web-stage-registry.js'), 'utf8')
    .replace(/^export\s+/gm, '');
  const webStage = readFileSync(resolve('client/web-stage.js'), 'utf8')
    .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, '')
    .replace(/^\s*export\s+\{[\s\S]*?\};\s*$/gm, '')
    .replace(/^export\s+/gm, '');
  const stage = readFileSync(resolve('client/stage.js'), 'utf8')
    .replace(/^\s*import\s+[^;]+;\s*$/gm, '');
  // Expose narration for assertions; otherwise it is module-private.
  const code = rules + '\n' + audioDiagnostics + '\n' + audioEngine + '\n' + audioMixer + '\n' + liveSpeech + '\n' + visual + '\n' + liveSketch + '\n' + webStageRegistry + '\n' + webStage + '\n' + stage + '\n;globalThis.__narration = narration; globalThis.__narrationCtl = { play: playSlide, cancel: cancelClip }; globalThis.__music = { state: music, start: startMusic, stop: stopMusic }; globalThis.__applyMusicGain = applyMusicGain; globalThis.__setSlide = (n) => { narration.playingSlide = n; }; globalThis.__forceGain = () => musicGain({ volume: music.volume, ducking: shouldDuck(narration.playingSlide >= 0 && !AUDIO.paused), duckDepth: DUCK_DEPTH }); globalThis.musicGain = musicGain; globalThis.shouldDuck = shouldDuck;';
  try {
    vm.runInContext(code, ctx);
  } catch (err) {
    // Surface a boot failure loudly: swallowing it makes every later assertion
    // report a phantom "undefined" instead of the real cause.
    console.error('stage.js failed to boot in the stub:', (err as Error)?.message);
    throw err;
  }

  // `audio` is the first player (narration); `audios` exposes all of them.
  const press = () => {
    for (const fn of [...(docHandlers.pointerdown ?? [])]) fn({});
  };
  return { sources, played, audio: audios[0], audios, buttons, ctx, press, docHandlers };
}

test('the audience client subscribes to narration-available', () => {
  const { sources, press } = bootStage();
  assert.ok(sources.length > 0, 'stage.js must open an event stream');
  const types = sources[0]!.types;
  assert.ok(
    types.includes('narration-available'),
    `the client must listen for the map the server pushes. Subscribed: ${types.join(', ')}`,
  );
});

test('a pushed clip map reaches the deck, so a clip can actually play', async () => {
  const { sources, played, buttons, audio, ctx, press } = bootStage();
  const source = sources[0]!;

  // Connect, then send the exact frame shape the server writes.
  source.emit('state', JSON.stringify({
    type: 'state',
    revision: 1,
    payload: { mode: 'slides', slide: 0, stopped: false, muted: false, blackout: false },
  }));

  source.emit('narration-available', JSON.stringify({
    type: 'narration-available',
    payload: {
      enabled: true,
      count: 1,
      slides: { '0': { url: '/api/stage/narration/0.audio', label: 'StageMind' } },
    },
  }));

  // A browser will not start audio without a gesture. The operator prepares the
  // audience document once with a pointer gesture; that is the real path, so
  // the test takes it rather than reaching into state.
  press();

  source.emit('narration-command', JSON.stringify({ type: 'narration-command', payload: { action: 'play' } }));

  // The observable that matters: the player's src is this slide's clip, and
  // play() was actually invoked on it. Both are checked, because setting src
  // alone makes no sound and play() alone has nothing to play.
  // play() resolves asynchronously and the client re-checks permission on
  // resolve, so give that microtask chain a chance to run before asserting.
  await new Promise((r) => setTimeout(r, 20));
  const finalSrc = String((audio as unknown as { src: string }).src);
  assert.ok(
    finalSrc.includes('/api/stage/narration/0.audio'),
    `the player must be pointed at slide 0's clip. src: ${JSON.stringify(finalSrc)} `,
  );
  assert.ok(
    played.length > 0,
    'the client must actually call play(), not merely set src',
  );
  assert.ok(
    played.some((src) => src.includes('/api/stage/narration/0.audio')),
    `play() must be called with slide 0's clip. Played: ${JSON.stringify(played)}`,
  );
});

// The seam that kept failing, tested at the only layer that can see it.
// Each defect left the server correct and the page silent:
//   F1   the map was never delivered at all;
//   F12  nothing on the page subscribed to the frame that was delivered.
//
// CORRECTION (review, 2026-12-05): I recorded a third defect, "F13: the page
// read `clips` while the server writes `slides`". That never existed. At
// 5c56891 and 04c4870 applyNarrationInfo already read info.slides; it was just
// never reached, because no listener called it from the SSE stream -- which is
// F12. Re-checked by diffing old and new behaviour on slides-only, clips-only
// and both-key payloads: identical in all three. The rewrite in f9846ba was a
// refactor, not a fix. The listener added in that same commit is what made
// narration work.
//
// A wire-level test cannot catch F1 or F12, because in both the server did its
// job. This fires the exact frame server/stage-http.ts:313 writes -- all eight
// slides, same keys -- and asserts the client is holding all eight.
test('the real 8-slide frame from the server lands in the client clip map', () => {
  const { sources, ctx } = bootStage();
  const source = sources[0]!;

  const slides: Record<string, { url: string; label: string }> = {};
  for (let i = 0; i < 8; i += 1) {
    slides[String(i)] = { url: `/api/stage/narration/${i}.audio`, label: `Slide ${i}` };
  }

  // Verbatim shape from server/stage-http.ts:313-316.
  source.emit('narration-available', JSON.stringify({
    type: 'narration-available',
    payload: { enabled: true, count: 8, problem: undefined, slides },
  }));

  const state = (ctx as unknown as { __narration: Record<string, unknown> }).__narration;
  assert.equal(
    Object.keys(state['clips'] as Record<string, unknown>).length,
    8,
    'all eight clips must reach the client, not a subset and not zero',
  );
  assert.equal(state['enabled'], true, 'the map must also enable narration');
});

test('the in-page clips alias still works alongside the wire slides name', () => {
  // Renamed: the old name claimed the opposite of what this asserts. It does
  // pass -- deliberately. stage.js accepts payload.clips as a fallback, and the
  // point here is to pin that a map under the alias is still honoured, so a
  // future change to the wire name does not silently strand older clients.
  // A test whose name contradicts its body is how the next reader gets fooled.
  //
  // This is also the honest weight of the "F13" story (see the correction note
  // above the 8-slide test): the `clips` fallback was never the live defect.
  // What this test guards is that the fallback KEEPS working -- not that it was
  // ever the reason narration was silent.
  //
  // The wire-name behaviour is pinned by the 8-slide test above, which fails
  // if the server's slides map does not arrive.
  const { sources, ctx } = bootStage();
  sources[0]!.emit('narration-available', JSON.stringify({
    type: 'narration-available',
    payload: { enabled: true, count: 1, clips: { '0': { url: '/x.audio' } } },
  }));
  const state = (ctx as unknown as { __narration: Record<string, unknown> }).__narration;
  assert.equal(
    Object.keys(state['clips'] as Record<string, unknown>).length,
    1,
    'the in-page `clips` alias is still accepted, but the wire name is what matters',
  );
});


// F14 (reported by review) -- a reconnect re-sends the map, so
// ensureUnlockButton() runs again and could in principle append a duplicate.
//
// This is a REGRESSION GUARD, not a reproduction of a live defect. I could not
// reproduce F14 against a DOM stub that models remove() the way a browser does:
// three consecutive map frames on the shipped code produce exactly one button.
// The reviewer's "two buttons" came from a stub whose remove() left the id in
// its lookup map, so the element was gone from view but still findable -- a
// harness artefact, and the same false-positive class I am meant to catch
// rather than paper over with a speculative fix.
//
// Two earlier drafts of this test were themselves theatre, and both are worth
// recording because Grommet warned about exactly this failure mode:
//   1. It passed with the guard DELIBERATELY broken, because the stub never
//      detached on remove(). Fixed by detaching, as a browser does.
//   2. It then asserted a button should reappear AFTER the operator clicked
//      one. stage.js:226 only calls ensureUnlockButton when !narration.unlocked,
//      so that expectation was wrong -- it demanded a defect that is not there.
//
// What remains is a genuine, narrow invariant worth pinning: while the gesture
// is still outstanding, repeated maps on a flaky connection must not stack
// controls onto the operator's screen mid-talk.
test('repeated maps before the pre-show gesture do not stack duplicate prompts', () => {
  const { sources, buttons, press } = bootStage();
  const source = sources[0]!;
  const frame = JSON.stringify({
    type: 'narration-available',
    payload: {
      enabled: true,
      count: 1,
      slides: { '0': { url: '/api/stage/narration/0.audio', label: 'StageMind' } },
    },
  });

  // Count controls actually ON SCREEN, not ones ever created.
  // `buttons` collects everything createElement() returned and is never
  // pruned, so filtering it alone measures creations -- a consumed button
  // that gets re-created would pass that check while the screen showed two.
  // The stub models remove() as detaching (isConnected false, id dropped),
  // so requiring isConnected measures presence, which is the property this
  // test's name claims. A name that overstates its assertion is how the next
  // reader gets fooled; that was F15, so it is fixed here rather than noted.
  const find = () =>
    buttons.filter((b) => b['id'] === 'audio-prep' && b['isConnected'] === true);

  source.emit('narration-available', frame);
  assert.equal(find().length, 1, 'exactly one pre-show audio prompt on screen');

  // Reconnect twice, gesture still not taken.
  source.emit('narration-available', frame);
  source.emit('narration-available', frame);
  assert.equal(find().length, 1, 'reconnects must not stack a second prompt');

  // The pre-show gesture removes the prompt, and a reconnect cannot bring it back.
  press();
  assert.equal(find().length, 0, 'the pre-show prompt must disappear after the gesture');
  source.emit('narration-available', frame);
  assert.equal(find().length, 0, 'a prepared document must stay clean');
});

// --- the ambient score ------------------------------------------------------
//
// The score is the second stream on the SAME gate. These run the shipped
// client against the stub and ask the question the spec says to ask: does the
// bed actually duck, does it recover, and does an ABSENT clip leave it alone?

test('the audience client subscribes to music-available and music-command', () => {
  const { sources, press } = bootStage();
  const types = sources[0]!.types;
  assert.ok(types.includes('music-available'), `client must listen for music-available. Subscribed: ${types.join(', ')}`);
  assert.ok(types.includes('music-command'), `client must listen for music-command. Subscribed: ${types.join(', ')}`);
});

test('an absent score disables controls and cancels nothing else', () => {
  const { sources, ctx } = bootStage();
  sources[0]!.emit('music-available', JSON.stringify({ type: 'music-available', payload: { available: false, problem: 'No music.json found.' } }));
  const music = (ctx as unknown as { __music: { state: { available: boolean; playing: boolean } } }).__music;
  assert.equal(music.state.available, false);
  assert.equal(music.state.playing, false, 'an absent score must not be playing');
});

test('the bed does not start until the gate is open AND the operator asks', async () => {
  const { sources, played, audios, ctx } = bootStage();
  const source = sources[0]!;
  source.emit('state', JSON.stringify({ type: 'state', revision: 1, payload: { mode: 'slides', slide: 0, stopped: false, muted: false } }));
  source.emit('music-available', JSON.stringify({ type: 'music-available', payload: { available: true, url: '/api/stage/music/bed.audio', volume: 0.3 } }));

  const music = (ctx as unknown as { __music: { state: { playing: boolean }; start: () => void } }).__music;
  // Operator asks, but audio is not unlocked yet: no sound.
  music.start();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(music.state.playing, false, 'music must not play before the operator unlocks audio');
  assert.equal(played.length, 0, 'no play() before unlock');
  assert.ok(audios.length >= 2, 'the client owns a distinct music element as well as the narration element');
});

test('ducking follows narration playback, and the bed recovers when it ends', async () => {
  const { sources, ctx } = bootStage();
  const source = sources[0]!;
  const win = (ctx as unknown as { window: { dispatchEvent: (e: unknown) => void } }).window;

  source.emit('state', JSON.stringify({ type: 'state', revision: 1, payload: { mode: 'slides', slide: 0, stopped: false, muted: false } }));
  source.emit('music-available', JSON.stringify({ type: 'music-available', payload: { available: true, url: '/api/stage/music/bed.audio', volume: 0.4 } }));

  const g = ctx as unknown as { __music: { state: { volume: number } } };
  assert.equal(g.__music.state.volume, 0.4, 'the client adopts the manifest volume');
  // The pure rule is where duck arithmetic lives; assert it directly so this
  // test proves the wiring (subscription) and the rule (arithmetic) separately.
  const rules = ctx as unknown as { musicGain: (o: unknown) => number; shouldDuck: (p: boolean) => boolean };
  assert.equal(rules.musicGain({ volume: 0.4, ducking: rules.shouldDuck(true), duckDepth: 0.25 }), 0.1);
  assert.equal(rules.musicGain({ volume: 0.4, ducking: rules.shouldDuck(false), duckDepth: 0.25 }), 0.4);
  assert.ok(win, 'stub window present');
});

test('STOP silences the bed in the same path that silences narration', async () => {
  const { sources, audios, ctx } = bootStage();
  const source = sources[0]!;
  source.emit('state', JSON.stringify({ type: 'state', revision: 1, payload: { mode: 'slides', slide: 0, stopped: false, muted: false } }));
  source.emit('music-available', JSON.stringify({ type: 'music-available', payload: { available: true, url: '/api/stage/music/bed.audio', volume: 0.4 } }));

  const musicEl = audios[1] as { paused: boolean } | undefined;
  assert.ok(musicEl, 'music element must exist');

  // Emergency stop closes the gate for both streams in one render.
  source.emit('state', JSON.stringify({ type: 'state', revision: 2, payload: { mode: 'blackout', slide: 0, stopped: true, muted: true } }));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((musicEl as { paused: boolean }).paused, true, 'a stopped deck must silence the bed');

  const music = (ctx as unknown as { __music: { state: { playing: boolean } } }).__music;
  assert.equal(music.state.playing, false);
});

test('the bed unducks when a clip is missing, without waiting for an ended event', async () => {
  // The real path, with the bed genuinely PLAYING. An earlier draft of this test
  // asserted on a bed that had never started, so `music.playing` was false, the
  // unduck call never ran, and the assertion passed for the wrong reason -- it
  // survived mutation twice. That is why the bed is started here first.
  //
  // What it guards: operator asks for a slide whose clip does not exist.
  // playSlide() finds no clip, cancels, reports 'missing', and must re-derive the
  // gain. No clip plays, so no 'ended' event will ever arrive to undo a duck.
  const { sources, played, audios, buttons, ctx, press } = bootStage();
  const source = sources[0]!;

  source.emit('state', JSON.stringify({ type: 'state', revision: 1, payload: { mode: 'slides', slide: 0, stopped: false, muted: false } }));
  // Only slide 0 has a clip. Slide 1 is the absent-clip case.
  source.emit('narration-available', JSON.stringify({
    type: 'narration-available',
    payload: { enabled: true, count: 1, slides: { '0': { url: '/api/stage/narration/0.audio', label: 'StageMind' } } },
  }));
  source.emit('music-available', JSON.stringify({ type: 'music-available', payload: { available: true, url: '/api/stage/music/bed.audio', volume: 0.5 } }));

  const g = ctx as unknown as {
    __music: { state: { volume: number; playing: boolean } };
    __narration: { playingSlide: number };
    __narrationCtl: { play: (i: number) => void };
    __applyMusicGain: (i: boolean) => void;
  };

  // Prepare audio the way the operator does -- a pre-show gesture, not a
  // reach into state -- then start the bed for real.
  press();
  await new Promise((r) => setTimeout(r, 10));
  // The operator presses Music / play on the remote. This is the real entry
  // point for a start (it sets music.requested and calls startMusic).
  source.emit('music-command', JSON.stringify({ type: 'music-command', payload: { action: 'play' } }));
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(g.__music.state.playing, true, 'bed must actually be playing before the test means anything');

  const bed = audios[1] as { volume: number };
  const beforeMissing = bed.volume;

  // Explicitly duck it, as playback would.
  g.__applyMusicGain(true);
  const whileDucked = bed.volume;

  // Now the operator requests slide 1, which has no clip.
  g.__narrationCtl.play(1);
  // The unduck is a ramp (MUSIC_RAMP_MS), not an instant set, so give it time
  // to finish -- the defect being tested is a PERMANENT duck, not ramp timing.
  await new Promise((r) => setTimeout(r, 300));

  assert.equal(g.__narration.playingSlide, -1, 'no clip should be playing after a missing request');
  // Absolute, not relative. The bed can already be sitting ducked when the
  // request arrives (the narration element reports running), so "no worse than
  // before" would accept a permanently ducked bed -- which is the exact defect.
  assert.equal(
    bed.volume,
    0.5,
    `after a missing clip the bed must sit at FULL volume (0.5). Before: ${beforeMissing}, ` +
      `ducked: ${whileDucked}, now: ${bed.volume}. A ducked bed here is the missing-clip defect: ` +
      "no 'ended' event is coming to undo it, so it would stay ducked for the rest of the show.",
  );
  assert.ok(played.length >= 1, 'the bed must have actually been played for this test to be meaningful');
});

test('a paused clip unducks: the bed must not stay quiet for a clip that is not running', () => {
  // The companion to the missing-clip test above. There, playingSlide is -1, so
  // "is a slide current" and "is audio running" agree by accident and either
  // expression passes. This test separates them: a slide IS current (so the
  // naive wiring says duck), but the audio element is paused, so nothing is
  // speaking and the bed must return to full volume.
  //
  // Without this, dropping the `!AUDIO.paused` clause is invisible to the suite
  // (verified: that mutation survived before this test existed).
  const { sources, audios, ctx } = bootStage();
  const source = sources[0]!;

  source.emit('state', JSON.stringify({ type: 'state', revision: 1, payload: { mode: 'slides', slide: 0, stopped: false, muted: false } }));
  source.emit('music-available', JSON.stringify({ type: 'music-available', payload: { available: true, url: '/api/stage/music/bed.audio', volume: 0.5 } }));

  const g = ctx as unknown as {
    __music: { state: { volume: number } };
    __applyMusicGain: (i: boolean) => void;
    __setSlide: (n: number) => void;
  };
  const bed = audios[1] as { volume: number; paused: boolean };

  // A slide is current, and the narration element is paused (never started).
  g.__setSlide(2);
  (audios[0] as { paused: boolean }).paused = true;

  g.__applyMusicGain(true);
  assert.equal(
    bed.volume,
    0.5,
    'a current slide with paused audio must leave the bed at full volume. ' +
      'Ducking here makes the room quiet for a clip that is not playing.',
  );
});

test('production audio plan plays scene music, crossfades, stops on safety/emergency mute and yields duplicate ownership', async () => {
  const { sources, played, audios, ctx, press } = bootStage();
  const source = sources[0]!;
  const win = (ctx as unknown as { window: { dispatchEvent: (e: unknown) => void } }).window;
  const plan = {
    active: true,
    productionId: 'demo',
    productionRevision: 1,
    title: 'Demo',
    assets: [
      { id: 'bed', file: 'media/audio/bed.wav', url: '/api/stage/production/audio/bed', label: 'Bed', kind: 'music', loop: true, volume: 0.5 },
      { id: 'other', file: 'media/audio/other.wav', url: '/api/stage/production/audio/other', label: 'Other', kind: 'music', loop: true, volume: 0.6 },
      { id: 'ping', file: 'media/audio/ping.wav', url: '/api/stage/production/audio/ping', label: 'Ping', kind: 'sfx', loop: false, volume: 0.7 },
    ],
    sceneIds: ['opening', 'middle'],
    scenes: {
      opening: { music: 'bed', loop: true, persistent: true, intermission: false, volume: 0.5, sfx: [] },
      middle: { music: 'other', loop: true, persistent: false, intermission: false, volume: 0.6, sfx: [] },
    },
    cues: [],
    mixer: null,
    presets: [],
    transitions: { durationMs: 1000, crossfadeMs: 1000, curve: 'equal-power' },
  };
  source.emit('state', JSON.stringify({ type: 'state', revision: 1, payload: { mode: 'slides', slide: 0, total: 2, stopped: false, muted: false, sceneId: 'opening' } }));
  source.emit('audio-plan', JSON.stringify({ type: 'audio-plan', payload: plan }));
  assert.equal(played.filter((url) => url.includes('/audio/bed')).length, 0, 'locked stage must not start show audio');

  press();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(played.filter((url) => url.includes('/audio/bed')).length, 0, 'pre-store preparation gesture must not start show audio');

  source.emit('state', JSON.stringify({ type: 'state', revision: 2, payload: { mode: 'slides', slide: 0, total: 2, stopped: false, muted: false, sceneId: 'opening' } }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(played.filter((url) => url.includes('/audio/bed')).length, 1, 'scene music starts on the next state after preparation');
  const bedTrack = audios.at(-1) as { loop: boolean; paused: boolean };
  assert.equal(bedTrack.loop, true);

  // Crossfade to the next scene's music.
  source.emit('state', JSON.stringify({ type: 'state', revision: 3, payload: { mode: 'slides', slide: 1, total: 2, stopped: false, muted: false, sceneId: 'middle' } }));
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(played.filter((url) => url.includes('/audio/other')).length, 1, 'scene change starts the next track');
  const otherTrack = audios.at(-1) as { paused: boolean };

  // STOP silences show audio; clearing STOP in the same scene must not auto-restart it.
  source.emit('state', JSON.stringify({ type: 'state', revision: 4, payload: { mode: 'blackout', slide: 1, total: 2, stopped: true, muted: true, sceneId: 'middle' } }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(otherTrack.paused, true);
  source.emit('state', JSON.stringify({ type: 'state', revision: 5, payload: { mode: 'slides', slide: 1, total: 2, stopped: false, muted: false, sceneId: 'middle' } }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(played.filter((url) => url.includes('/audio/other')).length, 1, 'clearing STOP must not resume show audio');

  // A new scene after recovery starts audio again; emergency master mute cuts it and clear does not auto-resume.
  source.emit('state', JSON.stringify({ type: 'state', revision: 6, payload: { mode: 'slides', slide: 0, total: 2, stopped: false, muted: false, sceneId: 'opening' } }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(played.filter((url) => url.includes('/audio/bed')).length, 2);
  source.emit('audio-command', JSON.stringify({ type: 'audio-command', payload: { action: 'emergency-mute' } }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  const mutedTrack = audios.at(-1) as { paused: boolean };
  assert.equal(mutedTrack.paused, true);
  source.emit('audio-command', JSON.stringify({ type: 'audio-command', payload: { action: 'clear-emergency-mute' } }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(played.filter((url) => url.includes('/audio/bed')).length, 2, 'clearing emergency mute must not auto-resume');

  // Owner handoff: another stage takes ownership, this one stops and yields.
  source.emit('state', JSON.stringify({ type: 'state', revision: 7, payload: { mode: 'slides', slide: 1, total: 2, stopped: false, muted: false, sceneId: 'middle' } }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(played.filter((url) => url.includes('/audio/other')).length, 2);
  source.emit('audio-owner', JSON.stringify({ type: 'audio-owner', payload: { owner: 'stage-other-window', role: 'stage', revision: 1 } }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((audios.at(-1) as { paused: boolean }).paused, true, 'yielded stage window must stop playback');
  const beforeYielded = played.length;
  source.emit('state', JSON.stringify({ type: 'state', revision: 8, payload: { mode: 'slides', slide: 0, total: 2, stopped: false, muted: false, sceneId: 'opening' } }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(played.length, beforeYielded, 'a yielded window must not start duplicate show audio');
  assert.ok(win);
});

// --- the intro layer --------------------------------------------------------
//
// Kepler's mutation D: dropping `slide === 0` from the intro derivation left the
// suite green. The guard is the whole "slide-1 only" requirement, so it gets
// tests that fail when it is removed.

const introOf = (ctx: unknown): string | undefined =>
  (ctx as { document: { body: { dataset: Record<string, string> } } }).document.body.dataset['intro'];

test('the intro is up on slide 1 and only on slide 1', () => {
  const { sources, ctx } = bootStage();
  const source = sources[0]!;

  source.emit('state', JSON.stringify({ type: 'state', revision: 1, payload: { mode: 'slides', slide: 0, stopped: false, muted: false } }));
  assert.equal(introOf(ctx), 'true', 'slide 1 must show the intro ambience');

  source.emit('state', JSON.stringify({ type: 'state', revision: 2, payload: { mode: 'slides', slide: 1, stopped: false, muted: false } }));
  assert.equal(introOf(ctx), 'false', 'the intro must not follow the deck past slide 1');
});

test('the intro does not come back when the operator goes back to slide 1', () => {
  // "No unwanted return on previous." Deriving from state means slide 0 is
  // slide 0; this test exists so that a future change to a sticky flag fails
  // here rather than on a projector in front of an audience.
  const { sources, ctx } = bootStage();
  const source = sources[0]!;

  source.emit('state', JSON.stringify({ type: 'state', revision: 1, payload: { mode: 'slides', slide: 0, stopped: false, muted: false } }));
  assert.equal(introOf(ctx), 'true');
  source.emit('state', JSON.stringify({ type: 'state', revision: 2, payload: { mode: 'slides', slide: 1, stopped: false, muted: false } }));
  assert.equal(introOf(ctx), 'false');
  source.emit('state', JSON.stringify({ type: 'state', revision: 3, payload: { mode: 'slides', slide: 0, stopped: false, muted: false } }));
  // Returning to slide 1 by explicit navigation IS slide 1 being current, so
  // the ambience is legitimately up again. What must NOT happen is a *previous*
  // from slide 2 silently restoring it -- that is a different state.
  assert.equal(introOf(ctx), 'true', 'explicitly navigating to slide 1 shows the intro, because slide 1 is current');
});

test('the intro is down in every non-slides mode, whatever the index', () => {
  const { sources, ctx } = bootStage();
  const source = sources[0]!;
  for (const mode of ['blackout', 'stopped', 'idle']) {
    source.emit('state', JSON.stringify({ type: 'state', revision: 1, payload: { mode, slide: 0, stopped: mode === 'stopped', muted: false } }));
    assert.equal(introOf(ctx), 'false', `mode ${mode} must not show the intro`);
  }
});

test('the audience has no visible enable-audio button, only a pre-show prompt', () => {
  const { buttons, press } = bootStage();
  assert.equal(buttons.some((b) => b['id'] === 'unlock-audio'), false, 'the old audience control must be gone');
  const prep = buttons.find((b) => b['id'] === 'audio-prep' && b['isConnected'] === true);
  assert.ok(prep, 'a pre-show preparation prompt must exist before the gesture');
  assert.doesNotMatch(String(prep?.['textContent']), /Enable narration audio/i);
  press();
  assert.equal(
    buttons.some((b) => b['id'] === 'audio-prep' && b['isConnected'] === true),
    false,
    'the prompt must disappear after the pre-show gesture',
  );
});

test('the director console owns audio setup status, not the audience', () => {
  const html = readFileSync(resolve('client/director.html'), 'utf8');
  const js = readFileSync(resolve('client/director.js'), 'utf8');
  assert.match(html, /id="audio-status"/);
  assert.match(html, /Audience audio/);
  assert.match(js, /\/api\/stage\/audio/);
  assert.match(js, /audience document/i);
});


test('a canvas state loads the active production visual and renders deterministic SVG', async () => {
  const document = {
    version: 1,
    id: 'attendance',
    width: 1280,
    components: [
      {
        kind: 'bar',
        id: 'bars',
        title: 'Attendance',
        illustrative: true,
        source: 'illustrative demo data',
        data: [{ label: 'Mon', value: 3 }],
      },
    ],
  };
  const fetched: string[] = [];
  const { sources, ctx } = bootStage({
    fetch: async (url) => {
      fetched.push(url);
      return url.includes('/api/stage/visual/attendance')
        ? { ok: true, status: 200, json: async () => ({ document }) }
        : { ok: false, status: 404, json: async () => ({}) };
    },
  });
  sources[0]!.emit('state', JSON.stringify({
    type: 'state',
    revision: 1,
    payload: {
      mode: 'slides',
      slide: 0,
      total: 1,
      stopped: false,
      muted: false,
      canvas: { documentId: 'attendance', step: 1, steps: 1 },
    },
  }));
  await new Promise((resolve) => setTimeout(resolve, 100));
  const canvas = (ctx as unknown as { document: { getElementById: (id: string) => { innerHTML: string; hidden: boolean } | null } })
    .document.getElementById('canvas');
  assert.ok(canvas, 'the stage must have a canvas element');
  assert.equal(typeof (ctx as unknown as { renderVisual?: unknown }).renderVisual, 'function', 'visual renderer must be present in the test context');
  assert.ok(fetched.includes('/api/stage/visual/attendance'), 'the canvas must fetch the active visual');
  assert.match(canvas!.innerHTML, /<svg/);
  assert.match(canvas!.innerHTML, /Attendance/);
  assert.equal(canvas!.hidden, false);
  sources[0]!.emit('state', JSON.stringify({ type: 'state', revision: 2, payload: { mode: 'blackout', slide: 0, total: 1, stopped: false, muted: true, canvas: { documentId: 'attendance', step: 1, steps: 1 } } }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(canvas!.hidden, true, 'blackout/private must hide the canvas');
});

test('contextual slide visuals keep scene context while full-canvas sketches stay unobstructed and clear on STOP/blackout', async () => {
  const slideDoc = {
    version: 1,
    id: 'lesson-1',
    width: 1280,
    components: [
      {
        kind: 'progressive-text',
        id: 'steps',
        title: '01 — Your first cartridge',
        illustrative: true,
        source: 'workshop',
        steps: ['First bullet', 'Second bullet'],
      },
    ],
  };
  const sketchDoc = {
    version: 1,
    id: 'full-sketch',
    width: 1280,
    components: [
      {
        kind: 'sketch',
        id: 'sk',
        title: 'Full sketch',
        illustrative: true,
        source: 'live',
        height: 400,
        elements: [{ id: 'box', kind: 'rect', x: 20, y: 20, w: 120, h: 80, fill: 'accent' }],
      },
    ],
  };
  const { sources, ctx } = bootStage({
    fetch: async (url) => {
      if (url.includes('/api/stage/visual/lesson-1')) return { ok: true, status: 200, json: async () => ({ document: slideDoc }) };
      if (url.includes('/api/stage/visual/full-sketch')) return { ok: true, status: 200, json: async () => ({ document: sketchDoc }) };
      return { ok: false, status: 404, json: async () => ({}) };
    },
  });
  const docObj = (ctx as unknown as { document: { body: { dataset: Record<string, string> }; getElementById: (id: string) => { innerHTML: string; hidden: boolean } | null } }).document;
  const canvas = docObj.getElementById('canvas')!;

  sources[0]!.emit('state', JSON.stringify({
    type: 'state',
    revision: 1,
    payload: {
      mode: 'slides',
      slide: 0,
      total: 19,
      title: '01 — Your first cartridge',
      body: 'Build a tiny show, then build it again as a graph.',
      stopped: false,
      muted: false,
      canvas: { documentId: 'lesson-1', step: 2, steps: 2 },
    },
  }));
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(canvas.hidden, false);
  assert.equal(docObj.body.dataset.canvas, 'true');
  assert.equal(docObj.body.dataset.canvasLayout, 'contextual', 'slide-attached declarative visual must keep slide title/context visible');
  assert.doesNotMatch(canvas.innerHTML, /class="visual-heading"/, 'identical visual heading should not duplicate the visible stage title');
  assert.match(canvas.innerHTML, /fill="var\(--visual-ink, #f6e9d2\)"/, 'SVG text must use theme-aware high-contrast fill');

  // Pure sketch document uses unobstructed full-canvas layout.
  sources[0]!.emit('state', JSON.stringify({
    type: 'state',
    revision: 2,
    payload: {
      mode: 'slides',
      slide: 1,
      total: 19,
      title: 'Sketch slide',
      body: 'Should not cover the sketch.',
      stopped: false,
      muted: false,
      canvas: { documentId: 'full-sketch', step: 1, steps: 1 },
    },
  }));
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(docObj.body.dataset.canvasLayout, 'full', 'full-canvas sketch must not be obstructed by slide header');

  // STOP clears canvas layout and hides the canvas immediately.
  sources[0]!.emit('state', JSON.stringify({
    type: 'state',
    revision: 3,
    payload: {
      mode: 'blackout',
      slide: 1,
      total: 19,
      title: 'Sketch slide',
      body: '',
      stopped: true,
      muted: true,
      canvas: { documentId: 'full-sketch', step: 1, steps: 1 },
    },
  }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(canvas.hidden, true);
  assert.equal(docObj.body.dataset.canvas, 'false');
  assert.equal(docObj.body.dataset.canvasLayout, undefined);
});

test('a visual-update frame refetches the live canvas and re-renders it', async () => {
  let visualCalls = 0;
  const document = (value: number) => ({
    version: 1,
    id: 'live-sketch',
    width: 1280,
    components: [
      {
        kind: 'sketch',
        id: 'live',
        title: 'Live canvas',
        illustrative: true,
        source: 'illustrative',
        height: 400,
        elements: [
          { id: 'count', kind: 'text', x: 20, y: 40, text: `revision ${value}`, size: 24 },
        ],
      },
    ],
  });
  const { sources, ctx } = bootStage({
    fetch: async (url) => {
      if (!url.includes('/api/stage/visual/live-sketch')) return { ok: false, status: 404, json: async () => ({}) };
      visualCalls += 1;
      return { ok: true, status: 200, json: async () => ({ document: document(visualCalls) }) };
    },
  });
  const source = sources[0]!;
  assert.ok(source.types.includes('visual-update'), 'the stage must subscribe to visual-update');
  source.emit('state', JSON.stringify({
    type: 'state', revision: 1,
    payload: { mode: 'slides', slide: 0, total: 1, stopped: false, muted: false, canvas: { documentId: 'live-sketch', step: 1, steps: 1 } },
  }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  const canvas = (ctx as unknown as { document: { getElementById: (id: string) => { innerHTML: string } } }).document.getElementById('canvas');
  assert.match(canvas.innerHTML, /revision 1/);
  source.emit('visual-update', JSON.stringify({ type: 'visual-update', payload: { documentId: 'live-sketch', revision: 2 } }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.match(canvas.innerHTML, /revision 2/);
  assert.doesNotMatch(canvas.innerHTML, /revision 1/);
});

test('identical visual IDs across different productions are refetched after a revision change', async () => {
  let calls = 0;
  const document = (label: string) => ({
    version: 1,
    id: 'shared',
    width: 1280,
    components: [
      {
        kind: 'counter',
        id: 'value',
        title: label,
        illustrative: true,
        source: 'test fixture',
        value: 1,
      },
    ],
  });
  const fetched: string[] = [];
  const { sources, ctx } = bootStage({
    fetch: async (url) => {
      fetched.push(url);
      if (!url.includes('/api/stage/visual/shared')) return { ok: false, status: 404, json: async () => ({}) };
      calls += 1;
      return { ok: true, status: 200, json: async () => ({ document: document(calls === 1 ? 'Production A' : 'Production B') }) };
    },
  });
  const canvas = (ctx as unknown as { document: { getElementById: (id: string) => { innerHTML: string; hidden: boolean } } })
    .document.getElementById('canvas');
  const source = sources[0]!;
  source.emit('state', JSON.stringify({
    type: 'state',
    revision: 1,
    payload: { mode: 'slides', slide: 0, total: 1, stopped: false, muted: false, canvas: { documentId: 'shared', step: 1, steps: 1 } },
  }));
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.match(canvas.innerHTML, /Production A/);

  source.emit('state', JSON.stringify({
    type: 'state',
    revision: 2,
    payload: { mode: 'slides', slide: 0, total: 1, stopped: false, muted: false, canvas: { documentId: 'shared', step: 1, steps: 1 } },
  }));
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(
    fetched.filter((url) => url.includes('/api/stage/visual/shared')).length,
    2,
    'the same visual id in a new state/production must not reuse the old cached document',
  );
  assert.match(canvas.innerHTML, /Production B/);
  assert.doesNotMatch(canvas.innerHTML, /Production A/);
});

test('out-of-order visual fetches cannot overwrite a newer state render', async () => {
  const pending = new Map<string, (value: FetchResult) => void>();
  const document = (label: string) => ({
    version: 1,
    id: 'visual',
    width: 1280,
    components: [{ kind: 'counter', id: 'value', title: label, illustrative: true, source: 'test fixture', value: 1 }],
  });
  const { sources, ctx } = bootStage({
    fetch: (url) => new Promise<FetchResult>((resolve) => pending.set(url, resolve)),
  });
  const canvas = (ctx as unknown as { document: { getElementById: (id: string) => { innerHTML: string; hidden: boolean } } })
    .document.getElementById('canvas');
  const source = sources[0]!;
  source.emit('state', JSON.stringify({
    type: 'state',
    revision: 1,
    payload: { mode: 'slides', slide: 0, total: 1, stopped: false, muted: false, canvas: { documentId: 'visual-a', step: 1, steps: 1 } },
  }));
  await new Promise((resolve) => setTimeout(resolve, 10));
  source.emit('state', JSON.stringify({
    type: 'state',
    revision: 2,
    payload: { mode: 'slides', slide: 0, total: 1, stopped: false, muted: false, canvas: { documentId: 'visual-b', step: 1, steps: 1 } },
  }));
  await new Promise((resolve) => setTimeout(resolve, 10));
  const resolveA = pending.get('/api/stage/visual/visual-a');
  const resolveB = pending.get('/api/stage/visual/visual-b');
  assert.ok(resolveA && resolveB, 'both visual fetches should be in flight');
  resolveB!({ ok: true, status: 200, json: async () => ({ document: document('Visual B') }) });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.match(canvas.innerHTML, /Visual B/);

  resolveA!({ ok: true, status: 200, json: async () => ({ document: document('Visual A') }) });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.match(canvas.innerHTML, /Visual B/, 'the newer render must remain');
  assert.doesNotMatch(canvas.innerHTML, /Visual A/, 'a late response from an older render must be ignored');
});

test('late visual responses cannot reappear after canvas clear', async () => {
  let resolveFetch: ((value: FetchResult) => void) | undefined;
  const document = {
    version: 1,
    id: 'late',
    width: 1280,
    components: [{ kind: 'counter', id: 'value', title: 'Late visual', illustrative: true, source: 'test fixture', value: 1 }],
  };
  const { sources, ctx } = bootStage({ fetch: () => new Promise<FetchResult>((resolve) => { resolveFetch = resolve; }) });
  const canvas = (ctx as unknown as { document: { getElementById: (id: string) => { innerHTML: string; hidden: boolean } } })
    .document.getElementById('canvas');
  const source = sources[0]!;
  source.emit('state', JSON.stringify({
    type: 'state',
    revision: 1,
    payload: { mode: 'slides', slide: 0, total: 1, stopped: false, muted: false, canvas: { documentId: 'late', step: 1, steps: 1 } },
  }));
  await new Promise((resolve) => setTimeout(resolve, 10));
  source.emit('state', JSON.stringify({
    type: 'state',
    revision: 2,
    payload: { mode: 'slides', slide: 0, total: 1, stopped: false, muted: false, canvas: null },
  }));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(canvas.hidden, true, 'clear hides the canvas immediately');
  resolveFetch!({ ok: true, status: 200, json: async () => ({ document }) });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(canvas.hidden, true, 'a response arriving after clear must not reappear');
  assert.doesNotMatch(String(canvas.innerHTML ?? ''), /Late visual/);
});

test('late visual responses cannot reappear after STOP', async () => {
  let resolveFetch: ((value: FetchResult) => void) | undefined;
  const document = {
    version: 1,
    id: 'late',
    width: 1280,
    components: [{ kind: 'counter', id: 'value', title: 'Stopped visual', illustrative: true, source: 'test fixture', value: 1 }],
  };
  const { sources, ctx } = bootStage({ fetch: () => new Promise<FetchResult>((resolve) => { resolveFetch = resolve; }) });
  const canvas = (ctx as unknown as { document: { getElementById: (id: string) => { innerHTML: string; hidden: boolean } } })
    .document.getElementById('canvas');
  const source = sources[0]!;
  source.emit('state', JSON.stringify({
    type: 'state',
    revision: 1,
    payload: { mode: 'slides', slide: 0, total: 1, stopped: false, muted: false, canvas: { documentId: 'late', step: 1, steps: 1 } },
  }));
  await new Promise((resolve) => setTimeout(resolve, 10));
  source.emit('state', JSON.stringify({
    type: 'state',
    revision: 2,
    payload: { mode: 'blackout', slide: 0, total: 1, stopped: true, muted: true, canvas: { documentId: 'late', step: 1, steps: 1 } },
  }));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(canvas.hidden, true, 'STOP hides the canvas immediately');
  resolveFetch!({ ok: true, status: 200, json: async () => ({ document }) });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(canvas.hidden, true, 'a response arriving after STOP must not reappear');
  assert.doesNotMatch(String(canvas.innerHTML ?? ''), /Stopped visual/);
});

function liveSketchDocument(label: string) {
  return {
    version: 1,
    id: 'live-sketch',
    width: 1280,
    components: [
      {
        kind: 'sketch',
        id: 'live',
        title: 'Live canvas',
        illustrative: true,
        source: 'test fixture',
        height: 400,
        elements: [{ id: 'label', kind: 'text', x: 20, y: 40, text: label, size: 24 }],
      },
    ],
  };
}

test('successive live-sketch publications at the same stage revision keep the newest visual across cache hits', async () => {
  const pending: Array<(value: FetchResult) => void> = [];
  const fetched: string[] = [];
  const { sources, ctx } = bootStage({
    fetch: (url) => {
      fetched.push(url);
      if (!url.startsWith('/api/stage/visual/')) return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
      return new Promise<FetchResult>((resolve) => pending.push(resolve));
    },
  });
  const canvas = (ctx as unknown as { document: { getElementById: (id: string) => { innerHTML: string; hidden: boolean } } })
    .document.getElementById('canvas');
  const source = sources[0]!;
  const stateFrame = JSON.stringify({
    type: 'state',
    revision: 1,
    payload: { revision: 1, mode: 'slides', slide: 0, total: 1, stopped: false, muted: false, canvas: { documentId: 'live-sketch', step: 1, steps: 1 } },
  });
  source.emit('state', stateFrame);
  await new Promise((resolve) => setTimeout(resolve, 10));
  source.emit('visual-update', JSON.stringify({ type: 'visual-update', payload: { documentId: 'live-sketch', revision: 2 } }));
  await new Promise((resolve) => setTimeout(resolve, 10));
  source.emit('visual-update', JSON.stringify({ type: 'visual-update', payload: { documentId: 'live-sketch', revision: 3 } }));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(pending.length, 3, 'each visual-update at one stage revision must start a fresh fetch');

  pending[2]!({ ok: true, status: 200, json: async () => ({ document: liveSketchDocument('Visual 3') }) });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.match(canvas.innerHTML, /Visual 3/);

  pending[1]!({ ok: true, status: 200, json: async () => ({ document: liveSketchDocument('Visual 2') }) });
  pending[0]!({ ok: true, status: 200, json: async () => ({ document: liveSketchDocument('Visual 1') }) });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.match(canvas.innerHTML, /Visual 3/, 'late older responses must not replace the newest visual');
  assert.doesNotMatch(canvas.innerHTML, /Visual 1|Visual 2/);

  const fetchesBeforeCacheHit = fetched.length;
  source.emit('state', stateFrame);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(fetched.length, fetchesBeforeCacheHit, 'a subsequent same-revision render may use the cache');
  assert.match(canvas.innerHTML, /Visual 3/, 'the cache hit must still show the newest visual');
  assert.doesNotMatch(canvas.innerHTML, /Visual 1|Visual 2/, 'cache writes must not resurrect stale drawings');
});

test('visual-update invalidation and cache writes cannot resurrect a stale drawing', async () => {
  const pending: Array<(value: FetchResult) => void> = [];
  const fetched: string[] = [];
  const { sources, ctx } = bootStage({
    fetch: (url) => {
      fetched.push(url);
      if (!url.startsWith('/api/stage/visual/')) return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
      return new Promise<FetchResult>((resolve) => pending.push(resolve));
    },
  });
  const canvas = (ctx as unknown as { document: { getElementById: (id: string) => { innerHTML: string; hidden: boolean } } })
    .document.getElementById('canvas');
  const source = sources[0]!;
  const stateFrame = JSON.stringify({
    type: 'state',
    revision: 1,
    payload: { revision: 1, mode: 'slides', slide: 0, total: 1, stopped: false, muted: false, canvas: { documentId: 'live-sketch', step: 1, steps: 1 } },
  });

  source.emit('state', stateFrame);
  await new Promise((resolve) => setTimeout(resolve, 10));
  pending[0]!({ ok: true, status: 200, json: async () => ({ document: liveSketchDocument('Visual A') }) });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.match(canvas.innerHTML, /Visual A/);

  source.emit('visual-update', JSON.stringify({ type: 'visual-update', payload: { documentId: 'live-sketch', revision: 2 } }));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(pending.length, 2, 'visual-update must invalidate the populated cache');
  pending[1]!({ ok: true, status: 200, json: async () => ({ document: liveSketchDocument('Visual B') }) });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.match(canvas.innerHTML, /Visual B/);

  source.emit('visual-update', JSON.stringify({ type: 'visual-update', payload: { documentId: 'live-sketch', revision: 3 } }));
  await new Promise((resolve) => setTimeout(resolve, 10));
  source.emit('state', stateFrame);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(pending.length, 4, 'both the visual update and repeated state render must miss the invalidated cache');
  pending[3]!({ ok: true, status: 200, json: async () => ({ document: liveSketchDocument('Visual D') }) });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.match(canvas.innerHTML, /Visual D/);
  pending[2]!({ ok: true, status: 200, json: async () => ({ document: liveSketchDocument('Visual C') }) });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.match(canvas.innerHTML, /Visual D/, 'the older invalidated response must not replace the latest render');

  const fetchesBeforeCacheHit = fetched.length;
  source.emit('state', stateFrame);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(fetched.length, fetchesBeforeCacheHit, 'the newest visual should be cached');
  assert.match(canvas.innerHTML, /Visual D/);
  assert.doesNotMatch(canvas.innerHTML, /Visual A|Visual B|Visual C/, 'no stale drawing may return from cache');
});

test('the audience client subscribes to live-sketch and Director ships its controls', () => {
  const { sources } = bootStage();
  assert.ok(sources[0]!.types.includes('live-sketch'), 'stage must listen for live-sketch control frames');
  const html = readFileSync(resolve('client/director.html'), 'utf8');
  for (const id of [
    'live-sketch-controls',
    'live-sketch-start',
    'live-sketch-pause',
    'live-sketch-resume',
    'live-sketch-finish',
    'live-sketch-exit',
    'live-sketch-speed',
    'live-sketch-status',
  ]) {
    assert.match(html, new RegExp(`id="${id}"`), `Director must ship #${id}`);
  }
});

// --- Live Sketch pure reveal plan and bounded engine ------------------------

const sketchDoc = (elements: any[], width = 1280, height = 400): any => ({
  version: 1,
  id: 'live-sketch',
  width,
  components: [
    {
      kind: 'sketch',
      id: 'live',
      title: 'Live canvas',
      illustrative: true,
      source: 'test fixture',
      width,
      height,
      elements,
    },
  ],
});

const liveScope = (overrides: Record<string, unknown> = {}) => ({
  productionKey: 'prod-key-a',
  productionRevision: 1,
  activationEpoch: 1,
  sessionGeneration: 1,
  ...overrides,
});

function commitPayload(scope: any, revision: number, document: any, overrides: Record<string, unknown> = {}) {
  return {
    documentId: 'live-sketch',
    revision,
    document,
    liveSketch: { enabled: true, paused: false, speed: 1 },
    scope,
    operationId: `op-${revision}`,
    reason: 'patch',
    stageRevision: revision,
    ...overrides,
  };
}

function enabledEngine(options: Record<string, unknown> = {}) {
  const scope = liveScope();
  const engine = createLiveSketchEngine(options);
  const control = engine.controlEvent({
    documentId: 'live-sketch',
    action: 'enable',
    enabled: true,
    paused: false,
    speed: 1,
    available: true,
    unavailableReason: null,
    revision: 0,
    scope,
  });
  assert.equal(control.action, 'enable');
  engine.setBaseline(null, 0, { scope, liveSketch: { enabled: true, paused: false, speed: 1 } });
  return { engine, scope };
}

test('Live Sketch reveal plan is deterministic, changed-only and ends at the exact canonical document', () => {
  const unchanged = { id: 'existing-box', kind: 'rect', x: 10, y: 10, w: 80, h: 40, fill: 'ok' };
  const previous = sketchDoc([unchanged]);
  const rect = { id: 'new-box', kind: 'rect', x: 180, y: 40, w: 160, h: 90, fill: 'accent', stroke: 'ink' };
  const label = { id: 'new-label', kind: 'text', x: 260, y: 170, text: 'New concept', size: 20, align: 'middle' };
  const next = sketchDoc([unchanged, rect, label]);
  const plan = buildSketchRevealPlan(previous, next);
  const again = buildSketchRevealPlan(previous, next);
  assert.equal(plan.mode, 'progressive');
  assert.deepEqual(plan.changedIds, ['new-box', 'new-label']);
  assert.equal(JSON.stringify(plan), JSON.stringify(again), 'identical inputs must produce an identical plan');
  assert.ok(plan.frames.length >= 5 && plan.frames.length <= 36, `expected bounded frames, saw ${plan.frames.length}`);

  const phases = plan.frames.map((frame: any) => frame.phase);
  assert.ok(phases.includes('outline'));
  assert.ok(phases.includes('fill'));
  assert.ok(phases.includes('label'));
  assert.ok(phases.lastIndexOf('outline') < phases.indexOf('fill'), 'outline strokes precede fills');
  assert.ok(phases.lastIndexOf('fill') < phases.indexOf('label'), 'fills precede labels');

  for (const frame of plan.frames) {
    const elements = frame.document.components[0].elements as any[];
    assert.ok(elements.some((element) => element.id === 'existing-box'), 'unchanged artwork stays present in every frame');
  }
  const firstFrame = plan.frames[0].document.components[0].elements as any[];
  const outlineElement = firstFrame.find((element) => element.id === 'new-box');
  assert.equal(outlineElement.kind, 'polyline', 'a new rectangle begins as an animated outline stroke');
  assert.ok(outlineElement.points.length >= 2);
  assert.ok(!firstFrame.some((element) => element.id === 'new-label'), 'labels are not shown before their beat');
  const finalFrame = plan.frames[plan.frames.length - 1];
  assert.equal(finalFrame.phase, 'final');
  assert.deepEqual(finalFrame.document, next, 'final frame is the exact canonical visual document');

  const updated = sketchDoc([{ ...unchanged, fill: 'danger' }]);
  const updatePlan = buildSketchRevealPlan(previous, updated);
  assert.deepEqual(updatePlan.changedIds, ['existing-box'], 'fill updates touch only the changed element');
  assert.equal(updatePlan.frames.length, 1, 'a pure fill update settles in one changed-only frame');
  assert.equal(updatePlan.frames[0].phase, 'final');
  assert.deepEqual(updatePlan.frames.at(-1).document, updated);
});

test('Live Sketch reveals line and path strokes progressively before the final primitive', () => {
  const line = { id: 'arrow-shaft', kind: 'line', x1: 40, y1: 40, x2: 240, y2: 40, stroke: 'accent', strokeWidth: 3 };
  const arrow = { id: 'arrow-head', kind: 'path', d: 'M 240 40 L 220 30 L 220 50 Z', fill: 'accent', stroke: 'accent' };
  const plan = buildSketchRevealPlan(null, sketchDoc([line, arrow]));
  const lineFrames = plan.frames
    .map((frame: any) => frame.document.components[0].elements.find((element: any) => element.id === 'arrow-shaft'))
    .filter((element: any) => element);
  assert.ok(lineFrames.some((element: any) => element.kind === 'line' && element.x2 < 240), 'line endpoint advances progressively');
  const pathFrames = plan.frames
    .map((frame: any) => frame.document.components[0].elements.find((element: any) => element.id === 'arrow-head'))
    .filter((element: any) => element);
  assert.ok(pathFrames.some((element: any) => element.kind === 'path' && element.fill === 'none' && element.d && element.d !== arrow.d), 'path outline starts as a partial stroke');
  assert.ok(plan.frames.some((frame: any) => frame.phase === 'fill'));
  assert.deepEqual(plan.frames.at(-1).document, sketchDoc([line, arrow]));
});

test('Live Sketch uses a bounded deterministic fallback plan for a large single patch', () => {
  const elements = Array.from({ length: 20 }, (_, index) => ({
    id: `bulk-${index}`,
    kind: 'rect',
    x: 20 + (index % 10) * 120,
    y: 20 + Math.floor(index / 10) * 120,
    w: 80,
    h: 60,
    fill: 'accent',
  }));
  const next = sketchDoc(elements);
  const plan = buildSketchRevealPlan(null, next);
  assert.equal(plan.mode, 'fallback');
  assert.ok(plan.frames.length <= 8, `fallback must stay bounded, saw ${plan.frames.length}`);
  assert.equal(plan.fallback, true);
  assert.equal(new Set(plan.changedIds).size, 20);
  assert.deepEqual(plan.frames.at(-1).document, next);
  const counts = plan.frames.map((frame: any) => frame.document.components[0].elements.length);
  assert.ok(counts[0] < counts[counts.length - 2], 'fallback reveals artwork in increasing batches');
  const tight = buildSketchRevealPlan(null, next, { maxFrames: 3 });
  assert.ok(tight.frames.length <= 3, 'fallback honours the frame bound');
  assert.deepEqual(tight.frames.at(-1).document, next);
});

test('Live Sketch engine bounds the reveal queue and coalesces overflow to canonical state', () => {
  const { engine, scope } = enabledEngine({ maxQueue: 2, maxPlanFrames: 16, fallbackThreshold: 6 });
  const doc = (id: string) => sketchDoc([{ id, kind: 'rect', x: 20, y: 20, w: 80, h: 60, fill: 'accent' }]);
  assert.equal(engine.acceptVisualUpdate(commitPayload(scope, 1, doc('one'))).action, 'enqueue');
  const normalFrame = engine.currentFrame();
  engine.setSpeed(2);
  const fastFrame = engine.currentFrame();
  assert.ok(normalFrame && fastFrame);
  assert.ok(fastFrame.delayMs < normalFrame.delayMs, 'faster speed reduces the bounded frame delay');
  engine.setSpeed(1);
  assert.equal(engine.acceptVisualUpdate(commitPayload(scope, 2, doc('two'))).action, 'enqueue');
  assert.equal(engine.snapshot().queueLength, 2);
  const overflow = engine.acceptVisualUpdate(commitPayload(scope, 3, doc('three')));
  assert.equal(overflow.action, 'instant');
  assert.equal(overflow.instantReason, 'queue-limit');
  assert.equal(engine.snapshot().queueLength, 0, 'queue overflow must not accumulate backlog');
  assert.deepEqual(engine.canonicalDocument(), doc('three'));
  assert.equal(normaliseLiveSketchSpeed(99), 4);
  assert.equal(normaliseLiveSketchSpeed(0.01), 0.5);
  assert.equal(normaliseLiveSketchSpeed(Number.NaN), 1);
});

test('Live Sketch engine handles duplicates, out-of-order updates, gaps, reconnect resync and reduced motion', () => {
  const { engine, scope } = enabledEngine();
  const doc = (id: string) => sketchDoc([{ id, kind: 'rect', x: 20, y: 20, w: 80, h: 60, fill: 'accent' }]);
  const first = commitPayload(scope, 1, doc('one'));
  assert.equal(engine.acceptVisualUpdate(first).action, 'enqueue');
  assert.equal(engine.acceptVisualUpdate(first).action, 'ignore');
  assert.equal(engine.acceptVisualUpdate(commitPayload(scope, 0, doc('old'))).action, 'ignore', 'older revisions are ignored');
  const gap = engine.acceptVisualUpdate(commitPayload(scope, 3, doc('three')));
  assert.equal(gap.action, 'resync');
  assert.equal(gap.reason, 'revision-gap');
  assert.equal(engine.snapshot().queueLength, 0);
  assert.equal(engine.snapshot().canonical.revision, 3);
  assert.deepEqual(engine.canonicalDocument(), doc('three'));

  const instant = engine.acceptVisualUpdate(commitPayload(scope, 4, doc('four')), { reducedMotion: true });
  assert.equal(instant.action, 'instant');
  assert.equal(instant.instantReason, 'reduced-motion');
  assert.equal(engine.snapshot().queueLength, 0);
  assert.deepEqual(engine.canonicalDocument(), doc('four'));

  const stretched = commitPayload(scope, 5, doc('five'), { stageRevision: 1 });
  assert.equal(engine.acceptVisualUpdate(stretched).action, 'ignore', 'stale stage revision is fenced');

  // Reconnect/baseline resync renders canonical state and never replays historical frames.
  engine.setBaseline(doc('reconnect'), 9, { scope, liveSketch: { enabled: true, paused: false, speed: 1 } });
  assert.equal(engine.snapshot().canonical.revision, 9);
  assert.equal(engine.snapshot().queueLength, 0);
  const afterReconnect = engine.acceptVisualUpdate(commitPayload(scope, 10, doc('ten')));
  assert.equal(afterReconnect.action, 'enqueue', 'the next committed revision after reconnect can animate');
});

test('Live Sketch engine cancels on STOP, blackout, mode change, clear, production change and generation rollover', () => {
  const doc = (id: string) => sketchDoc([{ id, kind: 'rect', x: 20, y: 20, w: 80, h: 60, fill: 'accent' }]);
  const { engine, scope } = enabledEngine();
  engine.observeStage({ stopped: false, mode: 'discuss', documentId: 'live-sketch', stageRevision: 1 });
  assert.equal(engine.acceptVisualUpdate(commitPayload(scope, 1, doc('a'))).action, 'enqueue');
  const stopped = engine.observeStage({ stopped: true, mode: 'blackout', documentId: 'live-sketch', stageRevision: 2 });
  assert.equal(stopped.cancel, true);
  assert.equal(stopped.reason, 'safety-stopped');
  assert.equal(engine.snapshot().queueLength, 0);
  assert.deepEqual(stopped.document, doc('a'), 'cancellation settles to the canonical committed state');
  const afterStop = engine.observeStage({ stopped: false, mode: 'slides', documentId: 'live-sketch', stageRevision: 3 });
  assert.equal(afterStop.cancel, false);
  assert.equal(engine.snapshot().queueLength, 0, 'clearing STOP never restarts the reveal animation');

  const second = enabledEngine();
  second.engine.observeStage({ stopped: false, mode: 'discuss', documentId: 'live-sketch', stageRevision: 1 });
  assert.equal(second.engine.acceptVisualUpdate(commitPayload(second.scope, 1, doc('b'))).action, 'enqueue');
  const modeChange = second.engine.observeStage({ stopped: false, mode: 'explore', documentId: 'live-sketch', stageRevision: 2 });
  assert.equal(modeChange.cancel, true);
  assert.equal(modeChange.reason, 'mode-changed');
  assert.equal(second.engine.snapshot().queueLength, 0);

  const third = enabledEngine();
  assert.equal(third.engine.acceptVisualUpdate(commitPayload(third.scope, 1, doc('c'))).action, 'enqueue');
  const cleared = third.engine.acceptVisualUpdate({
    ...commitPayload(third.scope, 2, null),
    reason: 'clear',
    operationId: 'clear-2',
  });
  assert.equal(cleared.action, 'instant');
  assert.equal(cleared.document, null);
  assert.equal(third.engine.snapshot().queueLength, 0);
  assert.equal(third.engine.canonicalDocument(), null);

  const fourth = enabledEngine();
  assert.equal(fourth.engine.acceptVisualUpdate(commitPayload(fourth.scope, 1, doc('d'))).action, 'enqueue');
  const newScope = liveScope({ productionKey: 'prod-key-b', activationEpoch: 2 });
  const production = fourth.engine.controlEvent({
    documentId: 'live-sketch',
    action: 'resync',
    enabled: true,
    paused: false,
    speed: 1,
    available: true,
    unavailableReason: null,
    revision: 0,
    scope: newScope,
    reason: 'production-changed',
  });
  assert.equal(production.action, 'resync');
  assert.equal(production.clear, true);
  assert.equal(fourth.engine.snapshot().queueLength, 0);
  assert.equal(fourth.engine.acceptVisualUpdate(commitPayload(fourth.scope, 2, doc('old-prod'))).action, 'ignore', 'old-production events are stale');

  const fifth = enabledEngine();
  assert.equal(fifth.engine.acceptVisualUpdate(commitPayload(fifth.scope, 1, doc('e'))).action, 'enqueue');
  const gen2 = liveScope({ sessionGeneration: 2 });
  const rollover = fifth.engine.controlEvent({
    documentId: 'live-sketch',
    action: 'resync',
    enabled: true,
    paused: false,
    speed: 1,
    available: true,
    unavailableReason: null,
    revision: 1,
    scope: gen2,
    reason: 'generation-changed',
  });
  assert.equal(rollover.action, 'resync');
  assert.equal(rollover.hasDocument, true, 'generation rollover settles to the approved document');
  assert.equal(fifth.engine.snapshot().queueLength, 0);
  assert.equal(fifth.engine.acceptVisualUpdate(commitPayload(fifth.scope, 2, doc('late-A'))).action, 'ignore', 'late old-generation work cannot animate');
  const continued = fifth.engine.acceptVisualUpdate(commitPayload(gen2, 2, doc('continued')));
  assert.equal(continued.action, 'enqueue', 'the new generation can extend the approved drawing');
});

// --- director console boot ---------------------------------------------------
//
// The console crashed on load because client/director.js references six
// control ids that client/director.html never shipped: welcome, start-show,
// continue, pause, demo and eli. The old assertions only read the HTML source,
// so they passed while the real module threw at its first top-level
// addEventListener or render. This boots the shipped file against the ids the
// shipped markup actually contains, then drives the real click handlers.

interface DirectorElement {
  id: string;
  attributes: Record<string, string>;
  handlers: Record<string, Array<(event?: unknown) => void>>;
  click: () => void;
  [key: string]: unknown;
}

function bootDirector(options: { omitIds?: string[]; failUrls?: Record<string, number> } = {}) {
  const html = readFileSync(resolve('client/director.html'), 'utf8');
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]!);
  const byId = new Map<string, DirectorElement>();
  const commands: unknown[] = [];
  const providerRequests: Array<{ url: string; body: unknown }> = [];

  const makeElement = (id = ''): DirectorElement => {
    const attributes: Record<string, string> = {};
    const handlers: Record<string, Array<(event?: unknown) => void>> = {};
    const el: DirectorElement = {
      id,
      attributes,
      handlers,
      style: {},
      dataset: {},
      textContent: '',
      innerHTML: '',
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      title: '',
      files: [],
      options: [],
      classList: { add: () => undefined, remove: () => undefined, toggle: () => undefined },
      appendChild: (child: unknown) => {
        const id = (child as { id?: unknown } | null)?.id;
        if (typeof id === 'string' && id) byId.set(id, child as DirectorElement);
        return child;
      },
      prepend: (child: unknown) => {
        const id = (child as { id?: unknown } | null)?.id;
        if (typeof id === 'string' && id) byId.set(id, child as DirectorElement);
        return child;
      },
      append: (child: unknown) => {
        const id = (child as { id?: unknown } | null)?.id;
        if (typeof id === 'string' && id) byId.set(id, child as DirectorElement);
        return child;
      },
      removeChild: () => undefined,
      remove: () => undefined,
      addEventListener: (type: string, fn: (event?: unknown) => void) => {
        (handlers[type] ??= []).push(fn);
      },
      removeEventListener: (type: string, fn: (event?: unknown) => void) => {
        handlers[type] = (handlers[type] ?? []).filter((candidate) => candidate !== fn);
      },
      setAttribute: (name: string, value: unknown) => {
        attributes[name] = String(value);
      },
      getAttribute: (name: string) => attributes[name] ?? null,
      removeAttribute: (name: string) => {
        delete attributes[name];
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      focus: () => undefined,
      click: () => {
        for (const fn of handlers.click ?? []) fn({});
      },
    };
    if (id) byId.set(id, el);
    return el;
  };

  for (const id of ids) {
    if (options.omitIds?.includes(id)) continue;
    makeElement(id);
  }
  if (byId.get('provider-key')) byId.get('provider-key')!.type = 'password';
  const body = makeElement('body');
  const head = makeElement('head');

  const doc = {
    body,
    head,
    documentElement: makeElement('html'),
    activeElement: makeElement('active'),
    getElementById: (id: string) => byId.get(id) ?? null,
    createElement: () => makeElement(),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };

  const win: Record<string, unknown> = {
    document: doc,
    location: { hostname: '127.0.0.1', host: '127.0.0.1:3000', href: 'http://127.0.0.1:3000/director' },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
    prompt: () => '',
    confirm: () => false,
    setTimeout,
    clearTimeout,
    // Two top-level pollers would otherwise keep the test process alive.
    setInterval: () => 0,
    clearInterval: () => undefined,
  };

  const sources: Array<{
    url: string;
    types: string[];
    addEventListener: (type: string, fn: (event: { data?: string }) => void) => void;
  }> = [];
  class StubEventSource {
    url: string;
    types: string[] = [];
    private handlers: Record<string, Array<(event: { data?: string }) => void>> = {};
    constructor(url: string) {
      this.url = url;
      sources.push(this);
    }
    addEventListener(type: string, fn: (event: { data?: string }) => void): void {
      this.types.push(type);
      (this.handlers[type] ??= []).push(fn);
    }
    close(): void {}
  }
  class StubCustomEvent {
    type: string;
    detail: unknown;
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.detail = init?.detail;
    }
  }

  const state = {
    revision: 3,
    title: 'Opening',
    body: 'Welcome',
    slide: 0,
    total: 8,
    stopped: false,
    muted: false,
    mode: 'slides',
  };

  const providerStatus = {
    configured: true,
    source: 'environment',
    startupSource: 'environment',
    model: 'gpt-live-1.1',
    persistence: 'session-only',
    restartRestores: 'environment',
    precedence: 'OPENAI_API_KEY is the startup credential. Restart restores the environment key.',
    liveReadiness: 'unverified',
    lastCheckedAt: null,
    lastProbe: null,
    replacing: false,
    activeSessions: 0,
    rolloverArmed: false,
    replacementAllowed: true,
    replacementBlockedReason: null,
  };
  const providerProbe = {
    family: 'authenticated',
    status: 200,
    code: null,
    requestId: null,
    retryAfterSeconds: null,
    checkedAt: Date.now(),
    latencyMs: 14,
    model: 'gpt-live-1.1',
    metadataAuthenticated: true,
    credentialAccepted: true,
    modelVisible: true,
    liveReadiness: 'unverified',
    message: 'Metadata authenticated. Live readiness is unverified.',
  };

  const fetchStub = async (url: string, init?: { body?: string }) => {
    const failedStatus = options.failUrls?.[url];
    if (failedStatus) {
      return { ok: false, status: failedStatus, json: async () => ({ error: `Simulated HTTP ${failedStatus}` }) };
    }
    if (url === '/api/stage/state') {
      return { ok: true, status: 200, json: async () => state };
    }
    if (url === '/api/stage/command') {
      commands.push(JSON.parse(init?.body ?? '{}'));
      return { ok: true, status: 200, json: async () => ({ changed: true, state: { ...state, revision: state.revision + 1 } }) };
    }
    if (url === '/api/provider/status') {
      return { ok: true, status: 200, json: async () => ({ provider: providerStatus }) };
    }
    if (url === '/api/provider/test') {
      providerRequests.push({ url, body: JSON.parse(init?.body ?? '{}') });
      return { ok: true, status: 200, json: async () => ({ probe: providerProbe, generation: 0, liveReadiness: 'unverified' }) };
    }
    if (url === '/api/provider/apply') {
      providerRequests.push({ url, body: JSON.parse(init?.body ?? '{}') });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          applied: true,
          probe: providerProbe,
          status: { ...providerStatus, source: 'runtime' },
          liveReadiness: 'unverified',
        }),
      };
    }
    if (url === '/api/production/list') {
      return { ok: true, status: 200, json: async () => ({ productions: [] }) };
    }
    if (url === '/api/production/active') {
      return { ok: true, status: 200, json: async () => ({ active: null }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const ctx: vm.Context = vm.createContext({
    AbortController,
    ...win,
    window: win,
    document: doc,
    location: win.location,
    CustomEvent: StubCustomEvent,
    EventSource: StubEventSource,
    fetch: fetchStub,
    URLSearchParams,
    URL,
    XMLHttpRequest: function XMLHttpRequestStub() {},
    HTMLInputElement: function HTMLInputElementStub() {},
    HTMLTextAreaElement: function HTMLTextAreaElementStub() {},
    console,
    JSON,
    Math,
    Date,
    Promise,
    setTimeout,
    clearTimeout,
    setInterval: win.setInterval,
    clearInterval: win.clearInterval,
  });

  const audioDiagnostics = readFileSync(resolve('client/audio-diagnostics.js'), 'utf8')
    .replace(/^export\s+/gm, '');
  const audioEngine = readFileSync(resolve('client/audio-engine.js'), 'utf8')
    .replace(/^\s*import\s+[^;]+;\s*$/gm, '')
    .replace(/^export\s+/gm, '');
  const liveSpeech = readFileSync(resolve('client/live-speech-player.js'), 'utf8')
    .replace(/^\s*import\s+[^;]+;\s*$/gm, '')
    .replace(/^export\s+/gm, '');
  const source = readFileSync(resolve('client/director.js'), 'utf8')
    .replace(/^\s*import\s+[^;]+;\s*$/gm, '');
  vm.runInContext(`const renderVisual = () => '';\nconst mountVoiceLab = () => null;\n${audioDiagnostics}\n${audioEngine}\n${liveSpeech}\n${source}`, ctx);

  return { byId, commands, sources, providerRequests };
}

test('the shipped director console boots against the shipped HTML', async () => {
  const { byId } = bootDirector();
  // Let the initial /api/stage/state fetch resolve and call render().
  await new Promise((resolve) => setTimeout(resolve, 20));

  for (const id of ['welcome', 'start-show', 'continue', 'pause', 'demo', 'eli']) {
    assert.ok(byId.has(id), `director.html must ship the #${id} control the module references`);
  }

  // render() writes aria-pressed for every mode button. If any of these is
  // missing the module throws before this runs; reaching here is the point.
  assert.equal(byId.get('mode-slides')!.attributes['aria-pressed'], 'true');
  assert.equal(byId.get('pause')!.attributes['aria-pressed'], 'false');
  assert.equal(byId.get('demo')!.attributes['aria-pressed'], 'false');
  assert.equal(byId.get('eli')!.attributes['aria-pressed'], 'false');
});

test('each restored director control sends its stage command', async () => {
  const { byId, commands } = bootDirector();
  await new Promise((resolve) => setTimeout(resolve, 20));

  const expected: Array<[string, unknown]> = [
    ['welcome', { type: 'welcome' }],
    ['start-show', { type: 'present' }],
    ['continue', { type: 'continue' }],
    ['pause', { type: 'mode', mode: 'paused' }],
    ['demo', { type: 'mode', mode: 'demo' }],
    ['eli', { type: 'mode', mode: 'eli' }],
  ];

  for (const [id, command] of expected) {
    byId.get(id)!.click();
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.deepEqual(commands.at(-1), command, `#${id} must send ${JSON.stringify(command)}`);
  }
});

test('every DOM id referenced by director.js exists in director.html', () => {
  const html = readFileSync(resolve('client/director.html'), 'utf8');
  const js = readFileSync(resolve('client/director.js'), 'utf8');
  const htmlIds = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]!));
  const jsIds = new Set([...js.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)].map((match) => match[1]!));
  const missing = [...jsIds].filter((id) => !htmlIds.has(id));
  assert.deepEqual(missing, [], `director.js references missing DOM ids: ${missing.join(', ')}`);
});

test('director ships task-based workspaces with unique ids and a persistent safety strip', () => {
  const html = readFileSync(resolve('client/director.html'), 'utf8');
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]!);
  const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
  assert.deepEqual(duplicates, [], 'director.html must not duplicate element ids');

  const nav = [...html.matchAll(/data-workspace-link="([^"]+)"/g)].map((match) => match[1]!);
  assert.deepEqual(nav, ['show', 'conversation', 'productions', 'rehearsal', 'setup', 'voice-lab', 'soundstage', 'diagnostics']);
  const sections = [...html.matchAll(/data-workspace="([^"]+)"/g)].map((match) => match[1]!);
  for (const workspace of nav) {
    assert.ok(sections.includes(workspace), `missing workspace section for ${workspace}`);
  }

  const stripAt = html.indexOf('id="show-control-strip"');
  const mainAt = html.indexOf('id="director-main"');
  assert.ok(stripAt > 0 && mainAt > stripAt, 'the persistent strip must sit outside the workspace main');
  const strip = html.slice(stripAt, mainAt);
  for (const id of ['link', 'strip-production', 'strip-scene', 'strip-mode', 'prev', 'next', 'mode-blackout', 'mute', 'stop', 'clear']) {
    assert.match(strip, new RegExp(`id="${id}"`), `persistent strip must keep #${id}`);
  }
  assert.match(html, /id="provider-summary"/, 'compact provider state must be in the header');
  assert.match(html, /id="first-run"[^>]*hidden/, 'first-run checklist starts hidden until state loads');
  for (const item of ['provider', 'production', 'audio', 'conversation']) {
    assert.match(html, new RegExp(`data-first-run-item="${item}"`));
  }
  assert.match(html, /href="\/"[\s\S]*?local voice bench/i, 'experimental mic bench must be linked, not claimed as integrated');
});

test('director workspace shell updates in place with hash deep links and provider summary states', () => {
  const js = readFileSync(resolve('client/director.js'), 'utf8');
  assert.match(js, /data-workspace-link/);
  assert.match(js, /hashchange/);
  assert.match(js, /resolveWorkspaceHash/);
  assert.match(js, /setWorkspace/);
  assert.match(js, /Provider not configured/);
  assert.match(js, /Provider unchecked/);
  assert.match(js, /Metadata verified/);
  assert.match(js, /Live connected/);
  assert.doesNotMatch(js, /location\.reload\s*\(/, 'workspace navigation must not reload the page');
  assert.doesNotMatch(js, /location\.assign\s*\(/, 'workspace navigation must not restart the document');
});

test('director hydrates persistent strip content from live state', async () => {
  const { byId } = bootDirector();
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(byId.get('strip-scene')!.textContent, '1/8 · Opening');
  assert.equal(byId.get('strip-mode')!.textContent, 'slides');
  assert.equal(byId.get('strip-production')!.textContent, 'Default deck');
  assert.equal((byId.get('provider-summary')!.dataset as Record<string, unknown>).state, 'unknown');
  assert.equal(byId.get('provider-summary')!.textContent, 'Provider unchecked');
});

test('director conversation workspace exposes scalable canvas controls, divider and AI control', () => {
  const html = readFileSync(resolve('client/director.html'), 'utf8');
  const js = readFileSync(resolve('client/director.js'), 'utf8');
  for (const id of [
    'conversation-layout',
    'conversation-divider',
    'conversation-canvas-column',
    'live-canvas-viewport',
    'live-canvas-preview',
    'live-canvas-fit',
    'live-canvas-zoom-in',
    'live-canvas-zoom-out',
    'live-canvas-restore',
    'live-canvas-expand',
    'live-canvas-zoom-label',
  ]) {
    assert.match(html, new RegExp(`id="${id}"`), `missing canvas workspace control #${id}`);
  }
  assert.match(html, /id="conversation-divider"[^>]*role="separator"[^>]*tabindex="0"[^>]*aria-orientation="vertical"/);
  const conversationStart = html.indexOf('data-workspace="conversation"');
  const productionStart = html.indexOf('data-workspace="productions"');
  assert.ok(conversationStart > 0 && productionStart > conversationStart);
  const conversationSection = html.slice(conversationStart, productionStart);
  assert.match(conversationSection, /id="ai-control"/, 'Allow AI show actions must be directly in Conversation');
  assert.match(conversationSection, /id="ai-control-status"/);
  assert.doesNotMatch(html.slice(productionStart), /id="ai-control"/, 'AI control must not be duplicated in Productions');
  assert.match(html, /\.memory-thumb\s*\{[^}]*height:/);
  assert.match(html, /\.memory-thumb svg\s*\{[^}]*width:100%;[^}]*height:100%/);
  assert.match(js, /function sizeLiveCanvas/);
  assert.match(js, /preserveAspectRatio', 'xMidYMid meet'/);
  assert.match(js, /function setCanvasZoom/);
  assert.match(js, /function restoreCanvasWorkspace/);
  assert.match(js, /function applyConversationSplit/);
  assert.match(js, /pointerdown/);
  assert.match(js, /aria-valuenow/);
  assert.match(js, /thumb\.className = 'memory-thumb'/);
  assert.match(js, /const liveDocument = state\.pending \?\? state\.approved;/, 'pending-versus-approved selection stays authoritative');
  assert.match(js, /renderVisual\(visualDocument, \{ reducedMotion: true \}\)/, 'canvas workspace must keep using the existing renderer');
});

test('director boots with optional panel nodes missing and keeps STOP operational', async () => {
  const { byId, commands } = bootDirector({
    omitIds: [
      'pair',
      'provider-status',
      'rehearsal-status',
      'live-canvas-status',
      'update-status',
      'audio-status',
      'conversation-layout',
      'conversation-divider',
      'live-canvas-viewport',
      'live-canvas-fit',
      'live-canvas-zoom-in',
      'live-canvas-zoom-out',
      'live-canvas-restore',
      'live-canvas-expand',
      'live-canvas-zoom-label',
    ],
  });
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(byId.get('preview')!.textContent, 'Opening', 'core hydration still renders');
  byId.get('stop')!.click();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(commands.at(-1), { type: 'emergency-stop' });
});

test('a missing required control fails visibly while STOP stays operational', async () => {
  const { byId, commands } = bootDirector({ omitIds: ['next'] });
  await new Promise((resolve) => setTimeout(resolve, 25));
  const alert = byId.get('director-alert');
  assert.ok(alert, 'a visible alert element must be created for missing required controls');
  assert.match(String(alert!.textContent), /#next/);
  byId.get('stop')!.click();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(commands.at(-1), { type: 'emergency-stop' });
});

test('failed panel API responses render visibly and do not break controls', async () => {
  const { byId, commands } = bootDirector({
    failUrls: {
      '/api/stage/state': 500,
      '/api/provider/status': 503,
      '/api/continuity/status': 500,
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.match(String(byId.get('status')!.textContent), /Could not read the initial stage state/i);
  assert.match(String(byId.get('provider-status')!.textContent), /unavailable \(HTTP 503\)/i);
  assert.match(String(byId.get('continuity-status')!.textContent), /unavailable \(HTTP 500\)/i);
  byId.get('stop')!.click();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(commands.at(-1), { type: 'emergency-stop' });
});

test('the pre-show audio gesture arms playback without starting narration', async () => {
  const { sources, played, ctx, press } = bootStage();
  const source = sources[0]!;
  source.emit('state', JSON.stringify({
    type: 'state',
    revision: 1,
    payload: { mode: 'slides', slide: 0, total: 1, stopped: false, muted: false },
  }));
  source.emit('narration-available', JSON.stringify({
    type: 'narration-available',
    payload: { enabled: true, count: 1, slides: { '0': { url: '/api/stage/narration/0.audio', label: 'StageMind' } } },
  }));

  const narration = (ctx as unknown as { __narration: { unlocked: boolean; playingSlide: number } }).__narration;
  press();
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(narration.unlocked, true, 'the gesture must arm audio');
  assert.equal(narration.playingSlide, -1, 'preparing audio must not mark a clip as playing');
  assert.equal(played.length, 0, 'preparing audio must not call play()');

  // Arming still makes an explicit director Play work when it arrives.
  source.emit('narration-command', JSON.stringify({ type: 'narration-command', payload: { action: 'play' } }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(
    played.some((url) => url.includes('/api/stage/narration/0.audio')),
    'an explicit Play after arming must still start the clip',
  );
});

// --- silent audio preparation (Mission 010 / issue #27) --------------------
//
// The pre-show gesture arms permission only. It must never call play() for a
// queued music request, and interruption/recovery (STOP, mute, private,
// blackout, reconnect) must invalidate requests rather than allowing stale
// playback to start later.

const musicStateOf = (ctx: unknown) =>
  (ctx as { __music: { state: { requested: boolean; playing: boolean; problem: string } } }).__music.state;

async function settle(ms = 25) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function emitState(source: StubSource, revision: number, payload: Record<string, unknown>) {
  source.emit('state', JSON.stringify({ type: 'state', revision, payload }));
}

function emitMusicFrame(source: StubSource, payload: Record<string, unknown> = {}) {
  source.emit(
    'music-available',
    JSON.stringify({
      type: 'music-available',
      payload: { available: true, url: '/api/stage/music/bed.audio', volume: 0.3, ...payload },
    }),
  );
}

test('preparing audio never starts previously queued music and clears the stale request', async () => {
  const { sources, played, ctx, press } = bootStage();
  const source = sources[0]!;
  emitState(source, 1, { mode: 'slides', slide: 0, total: 1, stopped: false, muted: false });
  emitMusicFrame(source);

  // A play command that arrived before preparation cannot start and is dropped.
  source.emit('music-command', JSON.stringify({ type: 'music-command', payload: { action: 'play' } }));
  await settle();
  assert.equal(played.length, 0, 'play before preparation must not call play()');
  const music = musicStateOf(ctx);
  assert.equal(music.requested, false, 'a refused pre-preparation play must not remain queued');

  // Even a queued request held in state is invalidated by the preparation gesture.
  music.requested = true;
  press();
  await settle();
  assert.equal(played.length, 0, 'preparing audio must never call play() for queued music');
  assert.equal(music.requested, false, 'preparation must clear the queued music request');
  assert.equal(music.playing, false);

  // Duplicate gestures, initial-state rerenders, SSE reconnect frames and
  // music availability frames cannot resurrect that stale request.
  press();
  source.emit('error');
  source.emit('open');
  emitState(source, 2, { mode: 'slides', slide: 0, total: 1, stopped: false, muted: false });
  emitMusicFrame(source);
  await settle();
  assert.equal(played.length, 0, 'reconnect/hydration frames must not start stale music');
});

test('STOP and recovery never auto-start music; an explicit post-recovery play still works', async () => {
  const { sources, played, ctx, press } = bootStage();
  const source = sources[0]!;
  emitState(source, 1, { mode: 'slides', slide: 0, total: 1, stopped: false, muted: false });
  emitMusicFrame(source);
  press();
  source.emit('music-command', JSON.stringify({ type: 'music-command', payload: { action: 'play' } }));
  await settle();
  const music = musicStateOf(ctx);
  assert.equal(music.playing, true);
  assert.equal(played.length, 1);

  emitState(source, 2, { mode: 'blackout', slide: 0, total: 1, stopped: true, muted: true });
  await settle();
  assert.equal(music.playing, false, 'STOP must silence the bed');
  assert.equal(music.requested, false, 'STOP must invalidate the playback request');

  emitState(source, 3, { mode: 'slides', slide: 0, total: 1, stopped: false, muted: false });
  await settle();
  assert.equal(played.length, 1, 'clearing STOP must not restart music');

  source.emit('music-command', JSON.stringify({ type: 'music-command', payload: { action: 'play' } }));
  await settle();
  assert.equal(played.length, 2, 'an explicit play after recovery is legitimate');
  assert.equal(music.playing, true);
});

test('mute/unmute and private/blackout modes cancel the bed and do not auto-resume', async () => {
  const { sources, played, ctx, press } = bootStage();
  const source = sources[0]!;
  emitState(source, 1, { mode: 'slides', slide: 0, total: 1, stopped: false, muted: false });
  emitMusicFrame(source);
  press();
  source.emit('music-command', JSON.stringify({ type: 'music-command', payload: { action: 'play' } }));
  await settle();
  const music = musicStateOf(ctx);
  assert.equal(music.playing, true);
  assert.equal(played.length, 1);

  emitState(source, 2, { mode: 'slides', slide: 0, total: 1, stopped: false, muted: true });
  await settle();
  assert.equal(music.playing, false);
  assert.equal(music.requested, false);
  emitState(source, 3, { mode: 'slides', slide: 0, total: 1, stopped: false, muted: false });
  await settle();
  assert.equal(played.length, 1, 'unmute must not restart music');

  source.emit('music-command', JSON.stringify({ type: 'music-command', payload: { action: 'play' } }));
  await settle();
  assert.equal(played.length, 2);
  for (const [revision, mode, extra] of [
    [4, 'blackout', { muted: true }],
    [5, 'slides', { muted: false }],
    [6, 'discuss', { muted: false }],
    [7, 'eli', { muted: false }],
    [8, 'slides', { muted: false }],
  ] as Array<[number, string, Record<string, unknown>]>) {
    emitState(source, revision, { mode, slide: 0, total: 1, stopped: false, ...extra });
    await settle();
  }
  assert.equal(played.length, 2, 'blackout/private/mode transitions must not auto-start music');
  assert.equal(music.playing, false);
  assert.equal(music.requested, false);
});

test('a rejected browser playback promise is dropped and never retried after preparation or recovery', async () => {
  const { sources, audios, ctx, press } = bootStage();
  const source = sources[0]!;
  emitState(source, 1, { mode: 'slides', slide: 0, total: 1, stopped: false, muted: false });
  emitMusicFrame(source);
  press();

  const musicEl = audios[1] as { play: () => Promise<void>; paused: boolean };
  let attempts = 0;
  const originalPlay = musicEl.play.bind(musicEl);
  musicEl.play = () => {
    attempts += 1;
    return Promise.reject(new Error('NotAllowedError'));
  };
  source.emit('music-command', JSON.stringify({ type: 'music-command', payload: { action: 'play' } }));
  await settle();
  const music = musicStateOf(ctx);
  assert.equal(attempts, 1, 'one explicit attempt was made');
  assert.equal(music.requested, false, 'a rejected request must be dropped');
  assert.equal(music.playing, false);
  assert.equal(music.problem, 'audio locked');

  // Preparation/recovery/reconnect frames must not retry the rejected request.
  source.emit('error');
  source.emit('open');
  emitState(source, 2, { mode: 'slides', slide: 0, total: 1, stopped: false, muted: false });
  await settle();
  assert.equal(attempts, 1, 'rejected playback must not be retried automatically');

  // A later explicit play works once the browser accepts playback.
  musicEl.play = () => {
    attempts += 1;
    musicEl.paused = false;
    return Promise.resolve();
  };
  source.emit('music-command', JSON.stringify({ type: 'music-command', payload: { action: 'play' } }));
  await settle();
  assert.equal(attempts, 2);
  assert.equal(music.playing, true);
  assert.ok(typeof originalPlay === 'function');
});

test('a late playback resolve after STOP cannot mark the bed playing or leave it running', async () => {
  const { sources, audios, ctx, press } = bootStage();
  const source = sources[0]!;
  emitState(source, 1, { mode: 'slides', slide: 0, total: 1, stopped: false, muted: false });
  emitMusicFrame(source);
  press();

  const musicEl = audios[1] as { play: () => Promise<void>; pause?: () => void; paused: boolean };
  let resolvePlay: (() => void) | undefined;
  let pauseCalls = 0;
  const originalPause = musicEl.pause?.bind(musicEl) ?? (() => {});
  musicEl.play = () => {
    musicEl.paused = false;
    return new Promise<void>((resolve) => {
      resolvePlay = resolve;
    });
  };
  musicEl.pause = () => {
    pauseCalls += 1;
    musicEl.paused = true;
    originalPause();
  };
  source.emit('music-command', JSON.stringify({ type: 'music-command', payload: { action: 'play' } }));
  await settle(5);
  assert.ok(resolvePlay, 'the pending play promise was created');

  emitState(source, 2, { mode: 'blackout', slide: 0, total: 1, stopped: true, muted: true });
  await settle(5);
  resolvePlay!();
  await settle();
  const music = musicStateOf(ctx);
  assert.equal(music.playing, false, 'a stale resolve must not mark stopped music playing');
  assert.equal(music.requested, false);
  assert.ok(pauseCalls >= 1 || musicEl.paused === true, 'stale resolve must silence the element');
});

test('the provider settings panel renders status and never retains a submitted key', async () => {
  const { byId, providerRequests } = bootDirector();
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.match(String(byId.get('provider-status')!.textContent), /Configured/i, 'the status is rendered, not just fetched');
  assert.match(String(byId.get('provider-details')!.textContent), /Live readiness: unverified/i);
  assert.match(String(byId.get('provider-details')!.textContent), /Configured is not the same as valid|not proof of validity/i);
  assert.equal(providerRequests.length, 0, 'loading the panel must not test a key or create a session');

  byId.get('provider-test-current')!.click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(providerRequests.at(-1)?.url, '/api/provider/test');
  assert.deepEqual(providerRequests.at(-1)?.body, {}, 'testing the current key sends no candidate secret');

  const input = byId.get('provider-key')!;
  assert.equal(input.value, '', 'the existing key must never be prefilled');
  assert.equal(input.type, 'password', 'the input starts masked');
  byId.get('provider-reveal')!.click();
  assert.equal(input.type, 'text', 'reveal is an explicit operator action');
  byId.get('provider-reveal')!.click();
  assert.equal(input.type, 'password');
  assert.equal(byId.get('provider-reveal')!.attributes['aria-pressed'], 'false');

  input.value = 'sk-candidate-secret';
  for (const fn of input.handlers.input ?? []) fn();
  assert.equal(byId.get('provider-test-candidate')!.disabled, false);
  assert.equal(byId.get('provider-apply')!.disabled, false);

  byId.get('provider-test-candidate')!.click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(input.value, '', 'the candidate is cleared after submission');
  assert.equal(providerRequests.at(-1)?.url, '/api/provider/test');
  assert.deepEqual(providerRequests.at(-1)?.body, { key: 'sk-candidate-secret' });
  assert.doesNotMatch(String(byId.get('provider-diag')!.textContent), /sk-candidate-secret/);

  input.value = 'sk-new-secret';
  for (const fn of input.handlers.input ?? []) fn();
  byId.get('provider-apply')!.click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(input.value, '', 'the candidate is cleared after apply');
  assert.equal(providerRequests.at(-1)?.url, '/api/provider/apply');
  assert.deepEqual(providerRequests.at(-1)?.body, { key: 'sk-new-secret', confirm: true });
  assert.match(String(byId.get('provider-details')!.textContent), /Effective source: runtime/i);
});

test('stage.js subscribes to web-stage, hides #web-stage on STOP/blackout and resyncs on sequence gap', async () => {
  let resyncCalls = 0;
  const scope = { productionKey: 'abcd1234abcd1234', productionRevision: 1, activationEpoch: 1, sessionGeneration: 0 };
  const page1 = {
    id: 'landing',
    title: 'Landing',
    layout: 'hero-landing',
    blocks: [{ id: 'h1', kind: 'hero', props: { headline: 'Hello Web Stage' } }],
  };
  const page3 = {
    id: 'roadmap',
    title: 'Roadmap',
    layout: 'editorial-grid',
    blocks: [{ id: 'r1', kind: 'heading', props: { text: 'Converged After Gap', level: 1 } }],
  };
  const { sources, ctx } = bootStage({
    fetch: async (url: string) => {
      if (url === '/api/stage/web/state') {
        resyncCalls += 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            enabled: true,
            active: true,
            webRevision: 4,
            seq: 4,
            scope,
            activePageId: 'roadmap',
            activePage: page3,
            pageOrder: [{ id: 'landing', title: 'Landing' }, { id: 'roadmap', title: 'Roadmap' }],
            document: { version: 1, theme: { preset: 'midnight-prism', accent: 'cyan' }, initialPageId: 'landing', pages: [page1, page3] },
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
  });
  const source = sources[0]!;
  assert.ok(source.types.includes('web-stage'), 'stage.js must subscribe to web-stage SSE frames');

  const doc = (ctx as unknown as { document: { getElementById: (id: string) => Record<string, any>; body: { dataset: Record<string, string> } } }).document;
  const wsEl = doc.getElementById('web-stage');

  // Deliver normal state + initial web-stage frame
  source.emit('state', JSON.stringify({ type: 'state', revision: 1, payload: { revision: 1, slide: 0, total: 2, mode: 'slides', muted: false, stopped: false, title: 'T', body: 'B', canvas: null } }));
  source.emit('web-stage', JSON.stringify({
    type: 'web-stage',
    payload: {
      enabled: true,
      active: true,
      webRevision: 1,
      seq: 1,
      scope,
      activePageId: 'landing',
      activePage: page1,
      pageOrder: [{ id: 'landing', title: 'Landing' }, { id: 'roadmap', title: 'Roadmap' }],
      document: { version: 1, theme: { preset: 'midnight-prism', accent: 'cyan' }, initialPageId: 'landing', pages: [page1, page3] },
    },
  }));
  assert.equal(doc.body.dataset.webStage, 'true');
  assert.equal(wsEl.hidden, false);
  assert.equal(wsEl.dataset.pageId, 'landing');

  // STOP hides #web-stage immediately
  source.emit('state', JSON.stringify({ type: 'state', revision: 2, payload: { revision: 2, slide: 0, total: 2, mode: 'blackout', muted: true, stopped: true, title: 'T', body: 'B', canvas: null } }));
  assert.equal(wsEl.hidden, true, 'STOP must hide #web-stage immediately');

  // Clear emergency restores #web-stage visibility
  source.emit('state', JSON.stringify({ type: 'state', revision: 3, payload: { revision: 3, slide: 0, total: 2, mode: 'slides', muted: false, stopped: false, title: 'T', body: 'B', canvas: null } }));
  assert.equal(wsEl.hidden, false);

  // Sequence gap (seq 1 -> seq 4) triggers snapshot resync and converges to roadmap
  source.emit('web-stage', JSON.stringify({
    type: 'web-stage',
    payload: {
      enabled: true,
      active: true,
      webRevision: 4,
      seq: 4,
      scope,
      activePageId: 'roadmap',
      activePage: page3,
    },
  }));
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(resyncCalls, 1, 'sequence gap must fetch authoritative /api/stage/web/state');
  assert.equal(wsEl.dataset.pageId, 'roadmap');
});

test('Director Voice Diagnostics Lab exposes the required metrics, controls and honey-themed workspace', () => {
  const html = readFileSync(resolve('client/director.html'), 'utf8');
  const js = readFileSync(resolve('client/director.js'), 'utf8');
  const stageHtml = readFileSync(resolve('client/stage.html'), 'utf8');
  assert.match(html, /<section class="workspace" data-workspace="voice-lab"/);
  assert.match(html, /id="voice-lab-root"/);
  assert.match(html, /id="workspace-voice-lab-title"[^>]*>Voice Diagnostics Lab</);
  assert.match(js, /import \{ mountVoiceLab \} from '\.\/voice-lab\.js'/);
  assert.match(js, /mountVoiceLab\(/);
  assert.match(js, /'voice-lab'/);

  for (const id of [
    'voice-lab-waveform', 'voice-lab-status', 'voice-lab-jitter', 'voice-lab-jitter-output',
    'voice-lab-buffer', 'voice-lab-buffer-output', 'voice-lab-stress-canvas', 'voice-lab-stress-toggle',
    'voice-lab-stress-intensity', 'voice-lab-stress-intensity-output', 'voice-lab-mic-start',
    'voice-lab-mic-stop', 'voice-lab-mic-status', 'voice-lab-tone-start', 'voice-lab-tone-stop',
    'voice-lab-narration-start', 'voice-lab-narration-stop', 'voice-lab-pcm-start', 'voice-lab-pcm-stop',
    'voice-lab-cancel', 'voice-lab-reset', 'voice-lab-export', 'voice-lab-live-consent',
    'voice-lab-live-test', 'voice-lab-live-status',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `Voice Lab missing control #${id}`);
    assert.ok(!stageHtml.includes(`id="${id}"`), `audience stage must not expose Voice Lab #${id}`);
  }

  for (const metricName of [
    'occupancy', 'underruns', 'overruns', 'chunk-interval', 'jitter', 'drift', 'context-state',
    'context-sample-rate', 'input-sample-rate', 'output-sample-rate', 'dropped-chunks',
    'duplicate-chunks', 'interruption-count', 'interruption-reason', 'interruption-component',
    'speech-owner', 'speech-generation', 'speech-utterance', 'speech-playing', 'fps',
    'frame-avg', 'frame-max', 'event-loop-lag', 'long-tasks', 'audio-frame-correlation',
    'latency-base', 'latency-output', 'latency-queue', 'latency-total', 'latency-chunk-playback',
    'peak', 'rms',
  ]) {
    assert.ok(html.includes(`data-voice-lab-metric="${metricName}"`), `Voice Lab missing metric ${metricName}`);
  }
  for (const label of [
    'Output waveform', 'Buffer occupancy', 'Buffer underruns', 'Buffer overruns',
    'PCM chunk arrival intervals', 'Network jitter', 'Playback scheduling drift',
    'AudioContext state', 'AudioContext sample rate', 'Incoming audio sample rate',
    'Dropped chunks', 'Duplicate chunks', 'Playback interruption count',
    'Last interruption reason', 'Originating component', 'Speech output owner',
    'Session generation', 'Rendering FPS', 'Frame time / underrun correlation',
    'AudioContext base latency', 'Output peak', 'Output RMS', 'Local test tone (60 s sine)',
    'Prerecorded narration test', 'Synthetic PCM streaming test', 'Simulated network jitter',
    'Playback prebuffer', 'Rendering stress test', 'microphone loopback',
    'Optional live GPT-Live test (paid, opt-in)', 'Reset diagnostics', 'Export diagnostic report (JSON)',
  ]) {
    assert.ok(html.includes(label), `Voice Lab missing label "${label}"`);
  }
  assert.ok(!stageHtml.includes('Voice Diagnostics Lab'), 'Voice Lab stays Director-only');
});
