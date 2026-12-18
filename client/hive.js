// Living Hive background engine — extracted from Quantum Minds United's
// `hive-bg` Canvas 2D animation (pointy-top radius 34, DPR capped at 2,
// pre-rendered grid, ambient lit cells and drifting bee/firefly particles).
// Analytics, website behavior and network dependencies are intentionally absent.

export const HIVE_PALETTE = Object.freeze({
  bg: '#120c07',
  bg2: '#1b120a',
  honey: '#f2a93b',
  honeyBright: '#ffd27a',
  amber: '#e07b1a',
  wax: '#f6e9d2',
  violet: '#9b7bea',
  violetSoft: '#b9a0f5',
});

export const HIVE_STORAGE_KEY = 'stagemind.atmosphere';
export const HIVE_DEFAULTS = Object.freeze({ intensity: 100, static: false, contrast: 'standard' });

const HEX_RADIUS = 34;
const HEX_WIDTH = Math.sqrt(3) * HEX_RADIUS;
const HEX_VERTICAL = 1.5 * HEX_RADIUS;
const MAX_DPR = 2;

export function normaliseHivePreferences(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const rawIntensity = Number(input.intensity);
  const intensity = Number.isFinite(rawIntensity)
    ? Math.max(0, Math.min(100, Math.round(rawIntensity)))
    : HIVE_DEFAULTS.intensity;
  const contrast = input.contrast === 'projector' ? 'projector' : 'standard';
  const staticMode = input.static === true || input.static === 'true';
  return { intensity, static: staticMode, contrast };
}

export function loadHivePreferences(storage) {
  try {
    if (storage && typeof storage.getItem === 'function') {
      const raw = storage.getItem(HIVE_STORAGE_KEY);
      if (raw) return normaliseHivePreferences(JSON.parse(raw));
    }
  } catch {
    // Corrupt or unavailable storage falls back to defaults.
  }
  return normaliseHivePreferences(HIVE_DEFAULTS);
}

export function saveHivePreferences(preferences, storage, eventTarget) {
  const next = normaliseHivePreferences({ ...loadHivePreferences(storage), ...preferences });
  try {
    if (storage && typeof storage.setItem === 'function') {
      storage.setItem(HIVE_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Private browsing/storage refusal still applies the preference in-page.
  }
  if (eventTarget && typeof eventTarget.dispatchEvent === 'function') {
    try {
      const EventCtor = eventTarget.CustomEvent ?? globalThis.CustomEvent;
      if (typeof EventCtor === 'function') {
        eventTarget.dispatchEvent(new EventCtor('stagemind:atmosphere', { detail: next }));
      }
    } catch {
      // CustomEvent may be unavailable in constrained environments.
    }
  }
  return next;
}

export function resolveHiveConfig({ preferences, reducedMotion = false, search = '' } = {}) {
  const prefs = normaliseHivePreferences(preferences ?? HIVE_DEFAULTS);
  let params = null;
  try {
    params = new URLSearchParams(String(search ?? ''));
  } catch {
    params = null;
  }
  let intensity = prefs.intensity;
  const override = params?.get('hive-intensity');
  if (override !== null && override !== undefined && override !== '') {
    const parsed = Number(override);
    if (Number.isFinite(parsed)) intensity = Math.max(0, Math.min(100, Math.round(parsed)));
  }
  const queryStatic = params?.get('hive') === 'static' || params?.get('motion') === 'static';
  const queryAnimated = params?.get('hive') === 'animated';
  let contrast = prefs.contrast;
  const queryContrast = params?.get('hive-contrast');
  if (queryContrast === 'projector' || queryContrast === 'standard') contrast = queryContrast;
  const staticMode = reducedMotion || queryStatic || (prefs.static && !queryAnimated);
  return { intensity, static: staticMode, contrast, reducedMotion: Boolean(reducedMotion) };
}

export function applyHivePreferences(documentLike, preferences) {
  const root = documentLike?.documentElement;
  if (!root || !root.dataset) return;
  const prefs = normaliseHivePreferences(preferences);
  root.dataset.hiveMotion = prefs.static ? 'static' : 'animated';
  root.dataset.hiveContrast = prefs.contrast;
  root.dataset.hiveIntensity = String(prefs.intensity);
}

function makeRng(seed = 0x5eed1e) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function hexPath(ctx, cx, cy, radius) {
  ctx.beginPath();
  for (let k = 0; k < 6; k += 1) {
    const angle = (Math.PI / 180) * (60 * k - 90);
    const px = cx + radius * Math.cos(angle);
    const py = cy + radius * Math.sin(angle);
    if (k) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  }
  ctx.closePath();
}

function cellCenter(col, row) {
  return [col * HEX_WIDTH + (row % 2 ? HEX_WIDTH / 2 : 0), row * HEX_VERTICAL];
}

export function createHiveBackground(canvas, options = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') return null;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const ownerDocument = canvas.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
  const win = options.window ?? ownerDocument?.defaultView ?? (typeof window !== 'undefined' ? window : null);
  if (!win) return null;
  const grid = (ownerDocument ?? win.document)?.createElement?.('canvas') ?? null;
  const gctx = grid && typeof grid.getContext === 'function' ? grid.getContext('2d') : null;
  if (!grid || !gctx) return null;

  let config = normaliseHivePreferences({
    intensity: options.intensity ?? HIVE_DEFAULTS.intensity,
    static: options.static === true,
    contrast: options.contrast ?? HIVE_DEFAULTS.contrast,
  });
  const interactive = options.interactive !== false;
  const onStats = typeof options.onStats === 'function' ? options.onStats : null;
  let W = 0;
  let H = 0;
  let DPR = 1;
  let cols = 0;
  let rows = 0;
  let lit = [];
  let bees = [];
  let rafId = null;
  let resizeTimer = null;
  let started = false;
  let active = true;
  let destroyed = false;
  let last = 0;
  let spawnAcc = 0;
  let frames = 0;
  let rng = makeRng(options.seed ?? 0x5eed1e);
  const mouse = { x: -9999, y: -9999, cell: null };

  const intensityFactor = () => Math.max(0, Math.min(1.5, config.intensity / 100));
  const isStatic = () => config.static || config.intensity <= 0;

  function resetRng() {
    rng = makeRng(options.seed ?? 0x5eed1e);
  }

  function seedBees() {
    const factor = intensityFactor();
    const base = Math.round(Math.min(22, Math.max(10, (W * H) / 70000)));
    const count = Math.max(4, Math.round(base * Math.min(1, 0.3 + factor * 0.7)));
    bees = Array.from({ length: count }, () => ({
      x: rng() * W,
      y: rng() * H,
      a: rng() * Math.PI * 2,
      s: 0.25 + rng() * 0.45,
      r: 1.2 + rng() * 1.6,
      violet: rng() < 0.3,
      ph: rng() * 6.28,
    }));
  }

  function resize() {
    if (destroyed) return;
    DPR = Math.min(Number(win.devicePixelRatio) || 1, MAX_DPR);
    W = win.innerWidth;
    H = win.innerHeight;
    for (const target of [canvas, grid]) {
      target.width = Math.round(W * DPR);
      target.height = Math.round(H * DPR);
    }
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    gctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    cols = Math.ceil(W / HEX_WIDTH) + 2;
    rows = Math.ceil(H / HEX_VERTICAL) + 2;
    gctx.clearRect(0, 0, W, H);
    gctx.lineWidth = 1;
    gctx.strokeStyle = 'rgba(242,169,59,0.055)';
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const [x, y] = cellCenter(c, r);
        hexPath(gctx, x, y, HEX_RADIUS - 2);
        gctx.stroke();
      }
    }
    resetRng();
    seedBees();
    if (isStatic()) {
      seedStatic();
      drawStatic();
    } else {
      lit = [];
      for (let i = 0; i < 6; i += 1) {
        light(Math.floor(rng() * cols), Math.floor(rng() * rows), { dur: 3 + rng() * 3.5 });
        const entry = lit[lit.length - 1];
        if (entry) entry.t = rng() * 0.35;
      }
    }
  }

  function light(col, row, opts = {}) {
    if (lit.some((entry) => entry.col === col && entry.row === row && entry.t < 0.6)) return;
    lit.push({
      col,
      row,
      t: 0,
      dur: opts.dur ?? 2.5 + rng() * 3.5,
      violet: opts.violet ?? rng() < 0.18,
      peak: opts.peak ?? 0.12 + rng() * 0.2,
    });
  }

  function seedStatic() {
    lit = [];
    const factor = Math.max(0.35, Math.min(1, intensityFactor()));
    const count = Math.round(18 * factor);
    for (let i = 0; i < count; i += 1) {
      light(Math.floor(rng() * cols), Math.floor(rng() * rows), { dur: 2 });
    }
    for (const entry of lit) entry.t = 0.5;
  }

  function nearestCell(x, y) {
    const r0 = Math.round(y / HEX_VERTICAL);
    let best = null;
    let bestDistance = Infinity;
    for (let r = r0 - 1; r <= r0 + 1; r += 1) {
      const c0 = Math.round((x - (r % 2 ? HEX_WIDTH / 2 : 0)) / HEX_WIDTH);
      for (let c = c0 - 1; c <= c0 + 1; c += 1) {
        const [cx, cy] = cellCenter(c, r);
        const d = (cx - x) ** 2 + (cy - y) ** 2;
        if (d < bestDistance) {
          bestDistance = d;
          best = { col: c, row: r };
        }
      }
    }
    return best;
  }

  function draw(now, advance = true) {
    if (destroyed || W <= 0 || H <= 0) return;
    const dt = advance ? Math.min(0.05, (now - last) / 1000 || 0) : 0;
    last = now;
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(grid, 0, 0, W, H);
    const factor = intensityFactor();

    if (advance && !isStatic()) {
      spawnAcc += dt * (0.45 + factor * 0.9);
      const maxLit = Math.round(12 + factor * 14);
      if (spawnAcc > 0.22) {
        spawnAcc = 0;
        if (lit.length < maxLit) light(Math.floor(rng() * cols), Math.floor(rng() * rows));
      }
    }

    lit = lit.filter((entry) => entry.t < 1);
    for (const entry of lit) {
      if (advance && !isStatic()) entry.t += dt / entry.dur;
      const alpha = Math.sin(Math.PI * Math.min(1, entry.t)) * entry.peak * Math.min(1.25, 0.5 + factor);
      const [x, y] = cellCenter(entry.col, entry.row);
      hexPath(ctx, x, y, HEX_RADIUS - 3);
      ctx.fillStyle = entry.violet
        ? `rgba(155,123,234,${alpha.toFixed(4)})`
        : `rgba(242,169,59,${alpha.toFixed(4)})`;
      ctx.fill();
      ctx.strokeStyle = entry.violet
        ? `rgba(185,160,245,${(alpha * 1.8).toFixed(4)})`
        : `rgba(255,210,122,${(alpha * 1.8).toFixed(4)})`;
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    for (const bee of bees) {
      if (advance && !isStatic()) {
        const jitter = (rng() - 0.5) * 0.25;
        bee.a += jitter;
        if (interactive && mouse.x > -9000) {
          const dx = mouse.x - bee.x;
          const dy = mouse.y - bee.y;
          const d2 = dx * dx + dy * dy;
          if (d2 < 220 * 220) {
            bee.a += Math.sign(Math.sin(Math.atan2(dy, dx) - bee.a)) * 0.04;
          }
        }
        const boost = 1 + factor * 0.5;
        bee.x += Math.cos(bee.a) * bee.s * 60 * dt * boost;
        bee.y += Math.sin(bee.a) * bee.s * 60 * dt * boost;
        if (bee.x < -20) bee.x = W + 20;
        if (bee.x > W + 20) bee.x = -20;
        if (bee.y < -20) bee.y = H + 20;
        if (bee.y > H + 20) bee.y = -20;
        bee.ph += dt * 3;
        if (rng() < 0.002 * factor) {
          const cell = nearestCell(bee.x, bee.y);
          if (cell) light(cell.col, cell.row, { violet: bee.violet, peak: 0.3, dur: 2.2 });
        }
      }
      const glow = 0.55 + 0.45 * Math.sin(bee.ph);
      const col = bee.violet ? '185,160,245' : '255,210,122';
      const g = ctx.createRadialGradient(bee.x, bee.y, 0, bee.x, bee.y, bee.r * 6);
      g.addColorStop(0, `rgba(${col},${(0.55 * glow * Math.min(1, 0.35 + factor * 0.65)).toFixed(4)})`);
      g.addColorStop(1, `rgba(${col},0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(bee.x, bee.y, bee.r * 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgba(${col},${(0.9 * glow * Math.min(1, 0.35 + factor * 0.65)).toFixed(4)})`;
      ctx.beginPath();
      ctx.arc(bee.x, bee.y, bee.r, 0, Math.PI * 2);
      ctx.fill();
    }
    frames += 1;
    onStats?.({ running: rafId !== null, frames, lit: lit.length, bees: bees.length, cols, rows });
  }

  function drawStatic() {
    draw(0, false);
  }

  function shouldRun() {
    if (destroyed || !started || !active || isStatic()) return false;
    if (ownerDocument?.hidden === true) return false;
    return true;
  }

  function schedule() {
    if (rafId !== null || !shouldRun()) return;
    if (typeof win.requestAnimationFrame !== 'function') return;
    rafId = win.requestAnimationFrame(frame);
  }

  function frame(now) {
    rafId = null;
    if (!shouldRun()) return;
    draw(now, true);
    schedule();
  }

  function stopLoop() {
    if (rafId !== null) {
      try {
        win.cancelAnimationFrame?.(rafId);
      } catch {
        // Ignore cancellation failures during teardown.
      }
      rafId = null;
    }
  }

  function start() {
    if (destroyed) return;
    started = true;
    if (isStatic()) {
      stopLoop();
      seedStatic();
      drawStatic();
      return;
    }
    schedule();
  }

  function stop() {
    started = false;
    stopLoop();
  }

  function redraw() {
    if (isStatic()) {
      seedStatic();
      drawStatic();
    } else if (W > 0) {
      draw(typeof win.performance?.now === 'function' ? win.performance.now() : Date.now(), false);
    }
  }

  function setConfig(next = {}) {
    const merged = normaliseHivePreferences({
      intensity: next.intensity ?? config.intensity,
      static: next.static ?? config.static,
      contrast: next.contrast ?? config.contrast,
    });
    const wasStatic = isStatic();
    const intensityChanged = merged.intensity !== config.intensity;
    config = merged;
    canvas.dataset.hiveMotion = config.static ? 'static' : 'animated';
    if (isStatic()) {
      stopLoop();
      seedStatic();
      drawStatic();
      return;
    }
    if (wasStatic) {
      lit = [];
      resetRng();
      seedBees();
    } else if (intensityChanged) {
      seedBees();
    }
    if (started) schedule();
  }

  function setActive(next) {
    active = Boolean(next);
    if (!active) {
      stopLoop();
    } else if (started) {
      if (isStatic()) drawStatic();
      else schedule();
    }
  }

  function onResize() {
    if (resizeTimer !== null) win.clearTimeout?.(resizeTimer);
    resizeTimer = win.setTimeout?.(() => {
      resizeTimer = null;
      resize();
      if (!isStatic() && started) draw(nowMs(), false);
    }, 120) ?? null;
  }

  function nowMs() {
    return typeof win.performance?.now === 'function' ? win.performance.now() : Date.now();
  }

  function onVisibility() {
    if (ownerDocument?.hidden === true) stopLoop();
    else if (started) {
      last = nowMs();
      if (isStatic()) drawStatic();
      else schedule();
    }
  }

  function onPointerMove(event) {
    if (!interactive || isStatic()) return;
    mouse.x = event.clientX;
    mouse.y = event.clientY;
    const cell = nearestCell(event.clientX, event.clientY);
    if (cell && (!mouse.cell || cell.col !== mouse.cell.col || cell.row !== mouse.cell.row)) {
      mouse.cell = cell;
      light(cell.col, cell.row, { peak: 0.28, dur: 1.6, violet: rng() < 0.25 });
    }
  }

  function onPointerLeave() {
    mouse.x = -9999;
    mouse.y = -9999;
    mouse.cell = null;
  }

  win.addEventListener?.('resize', onResize);
  ownerDocument?.addEventListener?.('visibilitychange', onVisibility);
  if (interactive) {
    win.addEventListener?.('pointermove', onPointerMove, { passive: true });
    win.addEventListener?.('pointerleave', onPointerLeave);
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    started = false;
    stopLoop();
    if (resizeTimer !== null) {
      try {
        win.clearTimeout?.(resizeTimer);
      } catch {
        // Ignore timer cleanup failures during teardown.
      }
      resizeTimer = null;
    }
    win.removeEventListener?.('resize', onResize);
    ownerDocument?.removeEventListener?.('visibilitychange', onVisibility);
    if (interactive) {
      win.removeEventListener?.('pointermove', onPointerMove);
      win.removeEventListener?.('pointerleave', onPointerLeave);
    }
    lit = [];
    bees = [];
    grid.width = 0;
    grid.height = 0;
    canvas.width = 0;
    canvas.height = 0;
  }

  resize();

  return {
    start,
    stop,
    destroy,
    redraw,
    setConfig,
    setActive,
    resize,
    stats: () => ({
      running: rafId !== null,
      started,
      active,
      static: config.static,
      intensity: config.intensity,
      contrast: config.contrast,
      frames,
      lit: lit.length,
      bees: bees.length,
      cols,
      rows,
      width: W,
      height: H,
      dpr: DPR,
    }),
  };
}

export function attachHiveBackground(options = {}) {
  const documentLike = options.document ?? (typeof document !== 'undefined' ? document : null);
  const win = options.window ?? documentLike?.defaultView ?? (typeof window !== 'undefined' ? window : null);
  if (!documentLike || !win) return null;
  const canvas = options.canvas ?? documentLike.getElementById?.(options.canvasId ?? 'hive-bg');
  if (!canvas) return null;
  let storage = null;
  try {
    storage = options.storage ?? win.localStorage ?? null;
  } catch {
    storage = null;
  }
  let preferences = loadHivePreferences(storage);
  const media = typeof win.matchMedia === 'function' ? win.matchMedia('(prefers-reduced-motion: reduce)') : null;
  const controller = createHiveBackground(canvas, {
    window: win,
    interactive: options.interactive,
    intensity: preferences.intensity,
    static: options.static === true,
    contrast: preferences.contrast,
    seed: options.seed,
    onStats: options.onStats,
  });
  if (!controller) return null;

  function currentConfig() {
    return resolveHiveConfig({
      preferences,
      reducedMotion: Boolean(media?.matches) || options.static === true,
      search: win.location?.search ?? '',
    });
  }

  function apply() {
    const config = currentConfig();
    applyHivePreferences(documentLike, config);
    controller.setConfig(config);
    options.onChange?.(config);
    return config;
  }

  function onStorage(event) {
    if (event?.key && event.key !== HIVE_STORAGE_KEY) return;
    preferences = loadHivePreferences(storage);
    apply();
  }

  function onCustom(event) {
    preferences = normaliseHivePreferences(event?.detail ?? loadHivePreferences(storage));
    apply();
  }

  function onMotionChange() {
    apply();
  }

  function setPreferences(partial) {
    preferences = saveHivePreferences({ ...preferences, ...partial }, storage, win);
    apply();
    return preferences;
  }

  win.addEventListener?.('storage', onStorage);
  win.addEventListener?.('stagemind:atmosphere', onCustom);
  if (media?.addEventListener) media.addEventListener('change', onMotionChange);
  else media?.addListener?.(onMotionChange);

  apply();
  if (options.autoStart !== false) controller.start();

  return {
    controller,
    getConfig: currentConfig,
    getPreferences: () => ({ ...preferences }),
    setPreferences,
    setActive: (next) => controller.setActive(next),
    redraw: () => controller.redraw(),
    refresh: apply,
    destroy() {
      win.removeEventListener?.('storage', onStorage);
      win.removeEventListener?.('stagemind:atmosphere', onCustom);
      if (media?.removeEventListener) media.removeEventListener('change', onMotionChange);
      else media?.removeListener?.(onMotionChange);
      controller.destroy();
    },
  };
}

if (typeof globalThis !== 'undefined') {
  globalThis.StageMindHive = {
    HIVE_PALETTE,
    HIVE_STORAGE_KEY,
    HIVE_DEFAULTS,
    normaliseHivePreferences,
    loadHivePreferences,
    saveHivePreferences,
    resolveHiveConfig,
    applyHivePreferences,
    createHiveBackground,
    attachHiveBackground,
  };
}
