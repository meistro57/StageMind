import test from 'node:test';
import assert from 'node:assert/strict';
import { accessSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  HIVE_DEFAULTS,
  HIVE_PALETTE,
  HIVE_STORAGE_KEY,
  applyHivePreferences,
  createHiveBackground,
  loadHivePreferences,
  normaliseHivePreferences,
  resolveHiveConfig,
  saveHivePreferences,
} from '../client/hive.js';

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem(key: string) {
      return values.has(key) ? values.get(key)! : null;
    },
    setItem(key: string, value: string) {
      values.set(key, String(value));
    },
  };
}

function fakeRafWindow(overrides: Record<string, unknown> = {}) {
  const listeners = new Map<string, Set<unknown>>();
  const frames = new Map<number, (now: number) => void>();
  let nextId = 1;
  let now = 0;
  const win: Record<string, unknown> = {
    innerWidth: 640,
    innerHeight: 360,
    devicePixelRatio: 3,
    document: { hidden: false },
    performance: { now: () => now },
    addEventListener(type: string, fn: unknown) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: unknown) {
      listeners.get(type)?.delete(fn);
    },
    requestAnimationFrame(fn: (t: number) => void) {
      const id = nextId++;
      frames.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id: number) {
      frames.delete(id);
    },
    setTimeout(fn: () => void) {
      fn();
      return 1;
    },
    clearTimeout() {},
    ...overrides,
  };
  return {
    win,
    listeners,
    frames,
    step(ms = 16) {
      now += ms;
      const pending = [...frames.entries()];
      frames.clear();
      for (const [, fn] of pending) fn(now);
    },
  };
}

function fakeCanvas(win: ReturnType<typeof fakeRafWindow>['win']) {
  const doc = { defaultView: win, hidden: false, createElement: () => fakeContextCanvas() };
  (win as Record<string, unknown>).document = doc;
  const ctx = fakeContext();
  const canvas: Record<string, unknown> = {
    ownerDocument: doc,
    style: {},
    dataset: {},
    width: 0,
    height: 0,
    getContext: () => ctx,
  };
  return { canvas, ctx, doc };
}

function fakeContext() {
  return {
    setTransform() {},
    clearRect() {},
    stroke() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    fill() {},
    drawImage() {},
    arc() {},
    createRadialGradient() {
      return { addColorStop() {} };
    },
    lineWidth: 0,
    strokeStyle: '',
    fillStyle: '',
  };
}

function fakeContextCanvas() {
  const ctx = fakeContext();
  return {
    width: 0,
    height: 0,
    getContext: () => ctx,
  };
}

test('Living Hive palette uses the QMU colours and local font bundles', () => {
  assert.equal(HIVE_PALETTE.bg, '#120c07');
  assert.equal(HIVE_PALETTE.bg2, '#1b120a');
  assert.equal(HIVE_PALETTE.honey, '#f2a93b');
  assert.equal(HIVE_PALETTE.honeyBright, '#ffd27a');
  assert.equal(HIVE_PALETTE.amber, '#e07b1a');
  assert.equal(HIVE_PALETTE.wax, '#f6e9d2');
  assert.equal(HIVE_PALETTE.violet, '#9b7bea');
  assert.equal(HIVE_PALETTE.violetSoft, '#b9a0f5');

  const css = readFileSync(resolve('client/hive.css'), 'utf8');
  for (const value of Object.values(HIVE_PALETTE)) {
    assert.ok(css.toLowerCase().includes(value), `hive.css must define ${value}`);
  }
  assert.match(css, /font-family:\s*'Fraunces'/);
  assert.match(css, /font-family:\s*'Inter'/);
  assert.match(css, /font-family:\s*'JetBrains Mono'/);
  assert.match(css, /url\('\/fonts\/fraunces-latin-var\.woff2'\)/);
  assert.doesNotMatch(css, /url\(\s*['"]?https?:\/\/|@import/, 'design system CSS must not reference external resources');
  assert.match(css, /\[data-hive-contrast="projector"\]/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  for (const file of [
    'client/fonts/fraunces-latin-var.woff2',
    'client/fonts/inter-latin-var.woff2',
    'client/fonts/jetbrains-mono-latin-var.woff2',
    'client/fonts/fraunces-OFL.txt',
    'client/fonts/inter-OFL.txt',
    'client/fonts/jetbrains-mono-OFL.txt',
  ]) {
    accessSync(resolve(file));
  }
  const js = readFileSync(resolve('client/hive.js'), 'utf8');
  assert.doesNotMatch(js, /\bfetch\s*\(|XMLHttpRequest|WebSocket|https?:\/\//, 'hive engine must stay offline');
  assert.match(js, /const HEX_RADIUS = 34;/);
  assert.match(js, /const MAX_DPR = 2;/);
});

test('preferences normalise, persist and resolve reduced-motion/static overrides', () => {
  assert.deepEqual(normaliseHivePreferences({ intensity: 250, static: true, contrast: 'projector' }), {
    intensity: 100,
    static: true,
    contrast: 'projector',
  });
  assert.deepEqual(normaliseHivePreferences({ intensity: -5, contrast: 'nope' }), {
    intensity: 0,
    static: false,
    contrast: 'standard',
  });
  assert.deepEqual(loadHivePreferences(memoryStorage()), HIVE_DEFAULTS);

  const storage = memoryStorage();
  const dispatched: unknown[] = [];
  const dispatchEvent = (event: unknown) => {
    dispatched.push(event);
    return true;
  };
  const saved = saveHivePreferences({ intensity: 55, contrast: 'projector' }, storage, {
    dispatchEvent,
    CustomEvent: class {
      type: string;
      detail: unknown;
      constructor(type: string, init?: { detail?: unknown }) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
  });
  assert.deepEqual(saved, { intensity: 55, static: false, contrast: 'projector' });
  assert.equal(storage.values.get(HIVE_STORAGE_KEY), JSON.stringify(saved));
  assert.equal(dispatched.length, 1);
  assert.deepEqual(loadHivePreferences(storage), saved);

  assert.equal(resolveHiveConfig({ preferences: saved, reducedMotion: true }).static, true);
  assert.equal(resolveHiveConfig({ preferences: saved, search: '?hive=static' }).static, true);
  assert.equal(resolveHiveConfig({ preferences: { ...saved, static: true }, search: '?hive=animated' }).static, false);
  assert.deepEqual(resolveHiveConfig({ preferences: saved, search: '?hive-intensity=35&hive-contrast=standard' }), {
    intensity: 35,
    static: false,
    contrast: 'standard',
    reducedMotion: false,
  });
});

test('applyHivePreferences publishes static and contrast state on the document', () => {
  const documentElement = { dataset: {} as Record<string, string> };
  applyHivePreferences({ documentElement }, { intensity: 40, static: true, contrast: 'projector' });
  assert.equal(documentElement.dataset.hiveMotion, 'static');
  assert.equal(documentElement.dataset.hiveContrast, 'projector');
  assert.equal(documentElement.dataset.hiveIntensity, '40');
});

test('hive background caps DPR, animates independently, stops in static mode and cleans up', () => {
  const harness = fakeRafWindow();
  const { canvas } = fakeCanvas(harness.win);
  const bg = createHiveBackground(canvas, { window: harness.win, interactive: true, intensity: 100 });
  assert.ok(bg);
  assert.equal(canvas.width, 640 * 2, 'DPR is capped at 2');
  assert.equal(canvas.height, 360 * 2);
  assert.equal(bg.stats().running, false);

  bg.start();
  assert.equal(bg.stats().running, true);
  assert.equal(harness.frames.size, 1, 'only one RAF loop is scheduled');
  harness.step(16);
  harness.step(16);
  assert.ok(bg.stats().frames >= 2);
  assert.equal(bg.stats().bees > 0, true);
  assert.equal(harness.frames.size, 1, 'each frame schedules exactly one successor');

  bg.setConfig({ static: true });
  assert.equal(bg.stats().running, false);
  assert.equal(bg.stats().static, true);
  assert.equal(harness.frames.size, 0, 'static mode leaves no animation loop');
  const staticFrames = bg.stats().frames;
  harness.step(100);
  assert.equal(bg.stats().frames, staticFrames, 'static mode does not draw new frames on a timer');

  bg.setConfig({ static: false, intensity: 0 });
  assert.equal(bg.stats().running, false, 'zero intensity behaves as a still frame');

  bg.setConfig({ static: false, intensity: 60 });
  assert.equal(bg.stats().running, true);

  bg.destroy();
  assert.equal(harness.frames.size, 0, 'destroy cancels the RAF loop');
  assert.equal(harness.listeners.get('resize')?.size ?? 0, 0);
  assert.equal(harness.listeners.get('pointermove')?.size ?? 0, 0);
  assert.equal(harness.listeners.get('pointerleave')?.size ?? 0, 0);
  assert.equal(canvas.width, 0);
});
