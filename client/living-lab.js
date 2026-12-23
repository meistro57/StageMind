// StageMind Living Worlds — the authentic Eli Effects Lab renderer (mission 023).
//
// Provenance: this module is a near-verbatim extraction of the renderer and
// algorithms from the original meistro57/Eli "Living Stage Laboratory"
// stage-effects.html. It replaces the earlier living-lab parity port, which
// simplified the black-hole / EM / cymatics / mycelium / membrane / microbes
// fields and dropped the dedicated biology drawing layer. This module restores
// the source verbatim:
//
//   - the Gray-Scott reaction-diffusion background with its four diffusion
//     presets (maze / pearls / coral / spots) and four spectrum hues;
//   - the persistent 6,400-particle pool with the full governing-field sample
//     set (stars, growth, orbit, blackhole, waves, cymatics, em, network,
//     mycelium, membrane, microbes, glyph, fluid, fractal, aurora);
//   - the atmospheric reaction-diffusion / aurora / fractal layer;
//   - the illustrative biology drawing layer (EM wave, cymatic plate, black
//     hole accretion, mycelial networks, living membranes, microbes);
//   - the classic gravity N-body field and its gravity-burst exit;
//   - particle typography (glyph) with cosmic-dust dispersal;
//   - the eleven canvas page-transition effects with their source timing and
//     easing, and the adaptive quality budget.
//
// Pinned source: https://github.com/meistro57/Eli/blob/b85b38abdc77fc28c3f8b8af8e767830ea89e72a/stage-effects.html
// Git blob: ec5a0ed5c2126354c15882c09697f91146ebe668 (93660 bytes).
//
// Security & resource invariants:
//   - Closed, locally implemented renderer only. No remote code, no network
//     requests, no dynamic code evaluation, no HTML string injection.
//   - One persistent, bounded Float32Array particle pool per mounted block.
//     Compatible world changes preserve particle identity/position/velocity.
//   - Deterministic seeded initial state; static under reduced-motion.
//   - Bounded FPS, DPR cap and adaptive quality. STOP / blackout / Private /
//     prefers-reduced-motion suspend animation at once.
//   - Explicit lifecycle: mount/update/pause/resume/step/replay/reset/unmount
//     with RAF/listener cleanup.

const RENDERER_VERSION = 'effects-lab-renderer-v1';
const MAX = 6400; // source pool: 6,400 adaptive (4,700 desktop / 2,200 low).
const DESKTOP_PARTICLES = 4700;
const LOW_PARTICLES = 2200;
const MIN_PARTICLES = 600;
const MAX_DPR = 1.7; // source cap: Math.min(devicePixelRatio || 1, 1.7).
const DEFAULT_WIDTH = 960;
const DEFAULT_HEIGHT = 540;
const TWO_PI = Math.PI * 2;

// Gray-Scott reaction-diffusion grid (the "living background" layer).
const GW = 180;
const GH = 120;
const GN = GW * GH;

const PALETTE = Object.freeze({
  amber: [1, 0.55, 0.12],
  cyan: [0.12, 0.85, 0.95],
  violet: [0.55, 0.36, 1],
  rose: [0.97, 0.25, 0.46],
});

// The four reaction-diffusion presets [feed, kill, da, db] (source values).
const PRESETS = Object.freeze({
  maze: [0.0367, 0.0649, 1, 0.5],
  pearls: [0.0225, 0.0595, 0.51, 0.23],
  coral: [0.031, 0.057, 0.98, 0.48],
  spots: [0.026, 0.06, 0.8, 0.36],
});

// The four vivid accent hues used by the source additive compositing.
const C = ['255,202,115', '201,170,255', '89,219,251', '255,244,217'];

// Governing fields (the source `world` select, minus the "auto" sentinel).
const WORLD_FIELDS = Object.freeze([
  'stars', 'orbit', 'blackhole', 'growth', 'waves', 'em', 'network',
  'mycelium', 'membrane', 'microbes', 'glyph', 'fluid', 'cymatics',
  'fractal', 'aurora',
]);

// The eleven transition effects, in the source ordering.
const TRANSITION_STYLES = Object.freeze([
  'honeycomb-bloom', 'portal-iris', 'liquid-glass', 'prismatic-sweep',
  'star-dispersal', 'depth-zoom', 'gravity-burst', 'living-morph',
  'gravitational-portal', 'liquid-typography', 'fractal-descent',
]);

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const mix = (a, b, u) => a + (b - a) * u;
const smooth = (u) => u * u * (3 - 2 * u);

function hash(n) {
  let x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

// ---------------------------------------------------------------------------
// Telemetry (mirrors living-scenes.js so Director can report honest receipts).
// ---------------------------------------------------------------------------
const telemetry = {
  mounts: 0,
  unmounts: 0,
  frames: 0,
  staticFrames: 0,
  transitionCompletions: 0,
  lowPowerMounts: 0,
  particlePeak: 0,
};

export function getLivingLabTelemetry() {
  return { ...telemetry };
}

export function resetLivingLabTelemetryForTests() {
  telemetry.mounts = 0;
  telemetry.unmounts = 0;
  telemetry.frames = 0;
  telemetry.staticFrames = 0;
  telemetry.transitionCompletions = 0;
  telemetry.lowPowerMounts = 0;
  telemetry.particlePeak = 0;
}

export function listLivingLabWorldFields() {
  return WORLD_FIELDS.slice();
}

export function listLivingLabTransitionStyles() {
  return TRANSITION_STYLES.slice();
}

export function hasLivingLabWorldField(field) {
  return WORLD_FIELDS.includes(field);
}

// ---------------------------------------------------------------------------
// Mounted instance. Threads a self-contained authentic Effects Lab renderer.
// ---------------------------------------------------------------------------

/**
 * Mount an authentic Effects Lab block. `block.props` may declare:
 *   sceneId      — one of lab-fields | lab-gravity-burst | lab-particle-text.
 *   title        — text rendered by the particle-typography world.
 *   world        — explicit governing field override (WORLD_FIELDS member).
 *   continuity   — keep one persistent population across world changes (bool).
 *   density/atmo/speed/frequency — 0..100 style source sliders.
 *   quality      — 'auto' | 'high' | 'low'.
 *   spectrum     — 'amber' | 'cyan' | 'violet' | 'rose' (diffusion hue).
 *   params.preset — 'maze' | 'pearls' | 'coral' | 'spots' (reaction-diffusion
 *                  preset). A top-level `props.preset` is the outer scene preset
 *                  id selected by the registry/showcase and is not a diffusion
 *                  preset; only nested `params.preset` (or an explicit
 *                  `props.diffusionPreset`) selects the chemistry weights.
 *   transition   — { style, durationMs } selecting a TRANSITION_STYLES entry.
 *   reducedMotion / suspended are honored from ctx first.
 */
export function mountLivingLabBlock(doc, block, ctx = {}) {
  const props = block?.props ?? {};
  const params = (typeof props.params === 'object' && props.params !== null ? props.params : {});
  const knob = (topKey, paramKey = topKey) => (topKey in props ? props[topKey] : params[paramKey]);
  let sceneIdProp = typeof props.sceneId === 'string' ? props.sceneId : 'lab-fields';
  const win = doc.defaultView ?? (typeof window !== 'undefined' ? window : null);

  const section = el(doc, 'section', 'ws-block ws-block-living-scene ws-block-living-lab');
  section.dataset.blockId = block?.id ?? '';
  section.dataset.blockKind = 'living-scene';
  section.dataset.region = block?.region ?? 'main';
  section.dataset.sceneId = sceneIdProp;

  const header = el(doc, 'div', 'ws-living-header');
  const titleGroup = el(doc, 'div', 'ws-living-title-group');
  titleGroup.appendChild(el(doc, 'span', 'ws-living-badge', 'EFFECTS LAB'));
  const titleEl = el(doc, 'h3', 'ws-living-title', '');
  titleGroup.appendChild(titleEl);
  header.appendChild(titleGroup);
  const statusEl = el(doc, 'span', 'ws-living-status', 'Ready');
  header.appendChild(statusEl);
  section.appendChild(header);

  const frameEl = el(doc, 'div', 'ws-living-frame');
  section.appendChild(frameEl);
  const captionEl = el(doc, 'p', 'ws-living-caption', '');
  section.appendChild(captionEl);

  // Canvas stack (mirrors the source layer order).
  const chem = canvasOf(doc, 'lab-chem');
  const atmosphere = canvasOf(doc, 'lab-atmosphere');
  const art = canvasOf(doc, 'lab-art');
  const bio = canvasOf(doc, 'lab-bio');
  const universe = canvasOf(doc, 'lab-universe');
  const horizon = canvasOf(doc, 'lab-horizon');
  const dust = canvasOf(doc, 'lab-dust');
  const cover = canvasOf(doc, 'lab-transition');
  for (const cv of [chem, atmosphere, art, bio, universe, horizon, dust, cover]) frameEl.appendChild(cv);

  let destroyed = false;
  let suspended = ctx.suspended === true;
  let reducedMotion = ctx.reducedMotion === true;
  let black = false;
  let paused = reducedMotion;
  let time = 0;
  let lastNow = 0;
  let rafId = null;
  let resizeObserver = null;
  let windowResizeBound = false;
  let focusTimer = null;
  let focused = false;
  let drag = false;
  let pointerX = 0.5;
  let pointerY = 0.5;

  let width = DEFAULT_WIDTH;
  let height = DEFAULT_HEIGHT;
  let dpr = 1;

  // Current look.
  let worldField = firstWorld(knob('world')) || 'stars';
  let continuity = typeof knob('continuity') === 'boolean' ? knob('continuity') : sceneIdProp !== 'lab-gravity-burst';
  let density = clamp(numProp(knob('density'), 100), 0, 100);
  let densityTarget = density;
  let atmo = clamp(numProp(knob('atmo'), 75), 0, 100);
  let atmoTarget = atmo;
  let speed = clamp(numProp(knob('speed'), 1), 0.15, 2);
  let speedTarget = speed;
  let frequency = clamp(numProp(knob('frequency'), 180), 40, 360);
  let frequencyTarget = frequency;
  let luminosity = clamp(numProp(knob('luminosity'), 50), 0, 100);
  let luminosityTarget = luminosity;
  let trail = clamp(numProp(knob('trail'), 50), 0, 100);
  let trailTarget = trail;
  let measuredFps = 0;
  let frameTimeMs = 0;
  let renderedParticles = 0;
  let adaptiveReduced = false;
  let quality = typeof knob('quality') === 'string' ? knob('quality') : 'auto';
  let spectrum = typeof knob('spectrum') === 'string' && PALETTE[knob('spectrum')] ? knob('spectrum') : 'cyan';
  let preset = diffusionPresetOf(props, params) ?? 'maze';
  let title = typeof knob('title') === 'string' ? knob('title') : (typeof knob('phrase') === 'string' ? knob('phrase') : '');
  let transitionStyle = transitionIndex(knob('transition')?.style);
  let transitionDurationMs = numProp(knob('transition')?.durationMs, 1800);
  let transition = null;

  function applyLuminosity() {
    const factor = 0.4 + (luminosity / 100) * 1.2;
    if (section.style) {
      if (typeof section.style.setProperty === 'function') section.style.setProperty('--lab-luminosity', factor.toFixed(3));
      else section.style['--lab-luminosity'] = factor.toFixed(3);
    }
    if (frameEl.style) {
      frameEl.style.filter = Math.abs(factor - 1) < 0.004 ? '' : 'brightness(' + factor.toFixed(3) + ')';
    }
  }

  function tweenControls(rawDt) {
    const dt = Math.min(0.1, Math.max(0, rawDt));
    if (dt <= 0) return;
    const k = 1 - Math.exp(-dt * 6);
    density += (densityTarget - density) * k;
    atmo += (atmoTarget - atmo) * k;
    speed += (speedTarget - speed) * k;
    frequency += (frequencyTarget - frequency) * k;
    luminosity += (luminosityTarget - luminosity) * k;
    trail += (trailTarget - trail) * k;
    if (Math.abs(densityTarget - density) < 0.001) density = densityTarget;
    if (Math.abs(atmoTarget - atmo) < 0.001) atmo = atmoTarget;
    if (Math.abs(speedTarget - speed) < 0.001) speed = speedTarget;
    if (Math.abs(frequencyTarget - frequency) < 0.01) frequency = frequencyTarget;
    if (Math.abs(luminosityTarget - luminosity) < 0.001) luminosity = luminosityTarget;
    if (Math.abs(trailTarget - trail) < 0.001) trail = trailTarget;
    applyLuminosity();
  }

  function snapControls() {
    density = densityTarget;
    atmo = atmoTarget;
    speed = speedTarget;
    frequency = frequencyTarget;
    luminosity = luminosityTarget;
    trail = trailTarget;
    applyLuminosity();
  }

  function setDatasetWorld() {
    if (!section.dataset) return;
    const active = activeWorld();
    const field = active ? currentWorldField() : artField();
    section.dataset.world = field;
    section.dataset.universe = String(active);
    section.dataset.art = active ? '' : field;
  }

  function syncTitleVisibility() {
    if (!titleEl.style) return;
    if (activeWorld() && worldField === 'glyph') {
      titleEl.style.opacity = '0';
    } else if (dustStart === Infinity && !dustParticles.length) {
      titleEl.style.opacity = '';
    }
  }

  function clearInactiveLayers(enteringUniverse) {
    if (enteringUniverse) {
      artCtx.clearRect(0, 0, width, height);
      bioCtx.clearRect(0, 0, width, height);
      horizonCtx.clearRect(0, 0, width, height);
      bioLast = '';
      bioTick = -100;
      dustParticles = [];
      dustStart = Infinity;
      dustAt = Infinity;
      dustCtx.clearRect(0, 0, width, height);
      if (section.dataset) section.dataset.dust = '';
    } else {
      universeCtx.clearRect(0, 0, width, height);
      atmosCtx.clearRect(0, 0, width, height);
      horizonCtx.clearRect(0, 0, width, height);
      bioCtx.clearRect(0, 0, width, height);
      bioLast = '';
      bioTick = -100;
      atmosphereTick = -100;
      atmosphereField = '';
      renderedParticles = 0;
    }
    syncTitleVisibility();
  }

  // -------------------------------------------------------------------------
  // Reaction-diffusion background.
  // -------------------------------------------------------------------------
  let A = new Float32Array(GN);
  let B = new Float32Array(GN);
  let NA = new Float32Array(GN);
  let NB = new Float32Array(GN);
  let hue = PALETTE[spectrum].slice();
  let targetHue = hue.slice();
  let chemParams = PRESETS[preset].slice();
  let chemTarget = chemParams.slice();
  let chemBudget = 0;
  const gridCanvas = doc.createElement('canvas');
  gridCanvas.width = GW;
  gridCanvas.height = GH;
  const gc = gridCanvas.getContext('2d');
  const img = gc.createImageData(GW, GH);
  const chemCtx = chem.getContext('2d');

  function seedChem(x, y, r = 6) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r) continue;
        const i = ((y + dy + GH) % GH) * GW + ((x + dx + GW) % GW);
        A[i] = 0.3;
        B[i] = 0.95;
      }
    }
  }
  function initChem() {
    A.fill(1);
    B.fill(0);
    for (let i = 0; i < 17; i++) {
      seedChem(10 + Math.floor(Math.random() * (GW - 20)), 10 + Math.floor(Math.random() * (GH - 20)), 4 + Math.floor(Math.random() * 7));
    }
  }
  let growthNext = Infinity;
  let growthRemaining = 0;
  function plantGrowth() {
    for (let attempt = 0; attempt < 40; attempt++) {
      const x = 12 + Math.floor(Math.random() * (GW - 24));
      const y = 12 + Math.floor(Math.random() * (GH - 24));
      if (B[y * GW + x] < 0.035) {
        seedChem(x, y, 3 + Math.floor(Math.random() * 4));
        return true;
      }
    }
    return false;
  }
  function startGrowth() {
    A.fill(1);
    B.fill(0);
    chemParams = chemTarget.slice();
    for (let i = 0; i < 7; i++) plantGrowth();
    for (let i = 0; i < 24; i++) stepChem();
    growthNext = time + 2.4;
    growthRemaining = 5;
    renderChem();
  }
  function stepChem() {
    const [f, k, da, db] = chemParams;
    for (let y = 0; y < GH; y++) {
      const row = y * GW;
      const u = ((y + GH - 1) % GH) * GW;
      const d = ((y + 1) % GH) * GW;
      for (let x = 0; x < GW; x++) {
        const i = row + x;
        const l = row + (x + GW - 1) % GW;
        const r = row + (x + 1) % GW;
        const a = A[i];
        const b = B[i];
        const reaction = a * b * b;
        const la = (A[l] + A[r] + A[u + x] + A[d + x]) * 0.25 - a;
        const lb = (B[l] + B[r] + B[u + x] + B[d + x]) * 0.25 - b;
        NA[i] = Math.max(0, Math.min(1, a + da * la - reaction + f * (1 - a)));
        NB[i] = Math.max(0, Math.min(1, b + db * lb + reaction - (k + f) * b));
      }
    }
    [A, NA] = [NA, A];
    [B, NB] = [NB, B];
  }
  function renderChem() {
    const data = img.data;
    for (let i = 0; i < GN; i++) {
      const v = Math.min(1, B[i] * 3.5);
      const edge = Math.pow(v, 0.65);
      const j = i * 4;
      data[j] = Math.min(255, 8 + edge * hue[0] * 225 + v * v * 35);
      data[j + 1] = Math.min(255, 7 + edge * hue[1] * 225 + v * v * 35);
      data[j + 2] = Math.min(255, 16 + edge * hue[2] * 225 + v * v * 35);
      data[j + 3] = 255;
    }
    gc.putImageData(img, 0, 0);
    chemCtx.imageSmoothingEnabled = true;
    chemCtx.drawImage(gridCanvas, 0, 0, width, height);
  }

  // -------------------------------------------------------------------------
  // Persistent particle population.
  // -------------------------------------------------------------------------
  const P = new Float32Array(MAX * 4);
  const seedValue = new Float32Array(MAX * 3);
  const dots = Array.from({ length: 4 }, () => []);
  const glyphCache = new Map();
  let worldInitialized = false;
  let qualityCount = DESKTOP_PARTICLES;
  let qualityClock = 0;
  let qualityFrames = 0;
  let qualitySum = 0;
  let lowPower = false;

  // Fractal atmosphere (Mandelbrot).
  const fractal = doc.createElement('canvas');
  fractal.width = 320;
  fractal.height = 180;
  const fc = fractal.getContext('2d');
  const fi = fc.createImageData(fractal.width, fractal.height);
  let fractalTick = -99;
  let fractalCoverTime = -100;
  let atmosphereTick = -100;
  let atmosphereField = '';

  // Biology state.
  const bioCtx = bio.getContext('2d');
  const artCtx = art.getContext('2d');
  const coverCtx = cover.getContext('2d');
  const dustCtx = dust.getContext('2d');
  const universeCtx = universe.getContext('2d');
  const atmosCtx = atmosphere.getContext('2d');
  const horizonCtx = horizon.getContext('2d');
  let bioTick = -100;
  let bioLast = '';
  let bioGraph = [];
  const BIO = new Set(['mycelium', 'membrane', 'microbes']);
  let holeX = 0.5;
  let holeY = 0.64;

  // Gravity N-body.
  const GNbody = 3000;
  const bodies = new Float32Array(GNbody * 4);
  let gx = 0;
  let gy = 0;
  let gravityReady = false;

  // Dust dispersal (particle text dissolution).
  let dustParticles = [];
  let dustSize = [1, 1];
  let dustAt = Infinity;
  let dustStart = Infinity;
  let dustLast = 0;

  function initWorld() {
    if (worldInitialized) return;
    worldInitialized = true;
    for (let i = 0; i < MAX; i++) {
      const j = i * 4;
      const k = i * 3;
      seedValue[k] = hash(i + 0.4);
      seedValue[k + 1] = hash(i + 31);
      seedValue[k + 2] = hash(i + 77);
      const a = i * 2.399963229728653;
      const r = Math.sqrt((i + 0.5) / MAX);
      P[j] = 0.5 + Math.cos(a) * r * 0.49;
      P[j + 1] = 0.5 + Math.sin(a) * r * 0.39;
      P[j + 2] = P[j + 3] = 0;
    }
  }

  function activeWorld() {
    return continuity;
  }
  function currentWorldField() {
    return worldField;
  }

  function glyphPoints(phrase) {
    const key = phrase + '|' + (width / height < 1.25 ? 'narrow' : 'wide');
    if (glyphCache.has(key)) return glyphCache.get(key);
    const canvas = doc.createElement('canvas');
    canvas.width = 1000;
    canvas.height = 290;
    const g = canvas.getContext('2d', { willReadFrequently: true });
    const words = phrase.split(' ');
    let lines = [phrase];
    if (width / height < 1.25 && words.length > 2) {
      const cut = Math.ceil(words.length / 2);
      lines = [words.slice(0, cut).join(' '), words.slice(cut).join(' ')];
    }
    let size = 120;
    g.font = '700 ' + size + 'px Georgia';
    while (Math.max(...lines.map((l) => g.measureText(l).width)) > 910 || lines.length * size * 1.12 > 240) {
      size -= 3;
      g.font = '700 ' + size + 'px Georgia';
    }
    g.fillStyle = '#fff';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    lines.forEach((l, z) => g.fillText(l, 500, 145 + (z - (lines.length - 1) / 2) * size * 1.1));
    const pixels = g.getImageData(0, 0, 1000, 290).data;
    const points = [];
    for (let y = 0; y < 290; y += 2) {
      for (let x = 0; x < 1000; x += 2) {
        if (pixels[(y * 1000 + x) * 4 + 3] > 120) points.push([x / 1000, y / 290]);
      }
    }
    if (points.length === 0) points.push([0.5, 0.5]);
    glyphCache.set(key, points);
    return points;
  }

  // -------------------------------------------------------------------------
  // Biology: illustrative teaching visuals (not quantitative models).
  // -------------------------------------------------------------------------
  function bioField(field) {
    return BIO.has(field) || field === 'blackhole' || field === 'em' || field === 'cymatics';
  }
  function emGeo() {
    return { cx: width * 0.5, cy: height * 0.64, length: width * 0.78, e: height * 0.205, bx: Math.min(height * 0.217, width * 0.13), by: height * 0.126 };
  }
  function emFrequency() {
    return frequency;
  }
  function emValue(u, tm) {
    const cycles = 1.25 + 4.1 * (emFrequency() - 40) / 320;
    return Math.sin(TWO_PI * (cycles * u - tm * (0.28 + emFrequency() * 0.0025)));
  }
  function emPoint(g, u, z, kind) {
    const x = g.cx + (u - 0.5) * g.length;
    const y = g.cy + (u - 0.5) * height * 0.05;
    return kind === 0 ? [x, y - z * g.e] : [x + z * g.bx, y + z * g.by];
  }
  function emParticle(i, tm) {
    const k = i * 3;
    const u = seedValue[k];
    const v = seedValue[k + 1];
    const q = seedValue[k + 2];
    const g = emGeo();
    const kind = i % 4 < 2 ? 0 : 1;
    const phase = (u + tm * 0.038) % 1;
    const wave = emValue(phase, tm);
    const z = wave * (0.9 + 0.12 * v) + (q - 0.5) * 0.06;
    const p = emPoint(g, phase, z, kind);
    return [p[0] / width, p[1] / height];
  }
  function line(c, a, b, color, w) {
    c.beginPath();
    c.moveTo(a[0], a[1]);
    c.lineTo(b[0], b[1]);
    c.strokeStyle = color;
    c.lineWidth = w;
    c.stroke();
  }
  function emVector(c, a, b, color) {
    line(c, a, b, color, 1.05 * dpr);
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l = Math.hypot(dx, dy);
    if (l < 7 * dpr) return;
    const ux = dx / l;
    const uy = dy / l;
    const s = Math.min(5 * dpr, l * 0.25);
    c.beginPath();
    c.moveTo(b[0], b[1]);
    c.lineTo(b[0] - s * ux + s * 0.53 * uy, b[1] - s * uy - s * 0.53 * ux);
    c.moveTo(b[0], b[1]);
    c.lineTo(b[0] - s * ux - s * 0.53 * uy, b[1] - s * uy + s * 0.53 * ux);
    c.stroke();
  }
  function drawEM(tm) {
    const g = emGeo();
    const electric = '77,222,255';
    const magnetic = '219,133,255';
    bioCtx.save();
    bioCtx.lineCap = 'round';
    bioCtx.lineJoin = 'round';
    for (const kind of [1, 0]) {
      const rgb = kind === 0 ? electric : magnetic;
      const quad = [emPoint(g, 0, -1, kind), emPoint(g, 1, -1, kind), emPoint(g, 1, 1, kind), emPoint(g, 0, 1, kind)];
      bioCtx.beginPath();
      quad.forEach((p, i) => (i ? bioCtx.lineTo(...p) : bioCtx.moveTo(...p)));
      bioCtx.closePath();
      bioCtx.fillStyle = 'rgba(' + rgb + ',.025)';
      bioCtx.fill();
      bioCtx.strokeStyle = 'rgba(' + rgb + ',.12)';
      bioCtx.lineWidth = 0.8 * dpr;
      bioCtx.stroke();
      for (let j = 0; j <= 12; j++) {
        const u = j / 12;
        line(bioCtx, emPoint(g, u, -1, kind), emPoint(g, u, 1, kind), 'rgba(' + rgb + ',.075)', 0.7 * dpr);
      }
      for (const v of [-0.5, 0, 0.5]) line(bioCtx, emPoint(g, 0, v, kind), emPoint(g, 1, v, kind), 'rgba(' + rgb + ',.055)', 0.65 * dpr);
      bioCtx.beginPath();
      bioCtx.moveTo(...emPoint(g, 0, 0, kind));
      for (let j = 0; j <= 180; j++) {
        const u = j / 180;
        bioCtx.lineTo(...emPoint(g, u, emValue(u, tm), kind));
      }
      bioCtx.lineTo(...emPoint(g, 1, 0, kind));
      bioCtx.closePath();
      const fill = bioCtx.createLinearGradient(g.cx - g.length / 2, g.cy, g.cx + g.length / 2, g.cy);
      fill.addColorStop(0, 'rgba(' + rgb + ',.02)');
      fill.addColorStop(0.35, 'rgba(' + rgb + ',.17)');
      fill.addColorStop(0.7, 'rgba(' + rgb + ',.12)');
      fill.addColorStop(1, 'rgba(' + rgb + ',.03)');
      bioCtx.fillStyle = fill;
      bioCtx.fill();
      for (let j = 0; j <= 35; j++) {
        const u = j / 35;
        const v = emValue(u, tm);
        emVector(bioCtx, emPoint(g, u, 0, kind), emPoint(g, u, v, kind), 'rgba(' + rgb + ',.42)');
      }
      for (const [w, alpha] of [[15, 0.034], [8, 0.085], [3.6, 0.42], [1.65, 0.95]]) {
        bioCtx.beginPath();
        for (let j = 0; j <= 240; j++) {
          const u = j / 240;
          const p = emPoint(g, u, emValue(u, tm), kind);
          if (j) bioCtx.lineTo(...p);
          else bioCtx.moveTo(...p);
        }
        bioCtx.lineWidth = w * dpr;
        bioCtx.strokeStyle = 'rgba(' + rgb + ',' + alpha + ')';
        bioCtx.stroke();
      }
    }
    const a = emPoint(g, 0, 0, 0);
    const b = emPoint(g, 1, 0, 0);
    emVector(bioCtx, a, b, 'rgba(255,239,188,.85)');
    const pulse = (tm * 0.24) % 1;
    for (let j = 0; j < 7; j++) {
      const u = pulse - j * 0.009;
      if (u < 0) continue;
      for (const kind of [0, 1]) {
        const p = emPoint(g, u, emValue(u, tm), kind);
        bioCtx.beginPath();
        bioCtx.arc(...p, (3.2 - j * 0.32) * dpr, 0, TWO_PI);
        bioCtx.fillStyle = kind === 0 ? 'rgba(160,244,255,' + (0.82 - j * 0.1) + ')' : 'rgba(250,182,255,' + (0.82 - j * 0.1) + ')';
        bioCtx.fill();
      }
    }
    bioCtx.font = Math.max(9, Math.min(13, height * 0.023)) + 'px ui-monospace, monospace';
    bioCtx.textAlign = 'center';
    bioCtx.textBaseline = 'middle';
    bioCtx.fillStyle = 'rgba(' + electric + ',.95)';
    bioCtx.fillText('E · ELECTRIC', width * 0.28, height * 0.92);
    bioCtx.fillStyle = 'rgba(' + magnetic + ',.95)';
    bioCtx.fillText('B · MAGNETIC', width * 0.72, height * 0.92);
    bioCtx.fillStyle = 'rgba(255,239,188,.75)';
    bioCtx.fillText('PROPAGATION →', width * 0.5, height * 0.96);
    bioCtx.restore();
  }

  const plateModes = [[1, 3, 1], [1, 5, -1], [2, 6, 1], [2, 6, -1], [3, 7, -1], [2, 8, 1], [4, 8, 1], [3, 9, 1], [4, 9, 1], [5, 10, -1]];
  const plateCache = new Map();
  function plateMode() {
    return Math.max(0, Math.min(plateModes.length - 1, Math.floor((emFrequency() - 40) / 321 * plateModes.length)));
  }
  function plateValue(u, v, mode) {
    const [m, n, s] = plateModes[mode];
    return Math.cos(m * Math.PI * u) * Math.cos(n * Math.PI * v) + s * Math.cos(n * Math.PI * u) * Math.cos(m * Math.PI * v);
  }
  function plateSegments(mode) {
    if (plateCache.has(mode)) return plateCache.get(mode);
    const N = 72;
    const d = 1 / N;
    const grid = Array.from({ length: N + 1 }, (_, y) => Array.from({ length: N + 1 }, (_, x) => plateValue(x * d, y * d, mode)));
    const segments = [];
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const a = [x * d, y * d, grid[y][x]];
        const b = [(x + 1) * d, y * d, grid[y][x + 1]];
        const c = [(x + 1) * d, (y + 1) * d, grid[y + 1][x + 1]];
        const e = [x * d, (y + 1) * d, grid[y + 1][x]];
        const corners = [a, b, c, e];
        const cross = [];
        for (let j = 0; j < 4; j++) {
          const p = corners[j];
          const q = corners[(j + 1) % 4];
          if ((p[2] < 0) !== (q[2] < 0)) {
            const f = p[2] / (p[2] - q[2]);
            cross.push([mix(p[0], q[0], f), mix(p[1], q[1], f)]);
          }
        }
        for (let j = 0; j + 1 < cross.length; j += 2) segments.push([cross[j], cross[j + 1]]);
      }
    }
    const points = [];
    for (const [a, b] of segments) {
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const n = Math.max(1, Math.ceil(len * 270));
      for (let j = 0; j < n; j++) {
        const f = (j + 0.5) / n;
        points.push([mix(a[0], b[0], f), mix(a[1], b[1], f)]);
      }
    }
    const res = { segments, points };
    plateCache.set(mode, res);
    return res;
  }
  function plateGeo() {
    return { cx: width * 0.5, cy: height * 0.635, sx: Math.min(width * 0.375, height * 0.44), sy: Math.min(height * 0.264, width * 0.29), slant: 0.09 };
  }
  function platePoint(g, u, v) {
    const x = (u - 0.5) * 2 * g.sx;
    const y = (v - 0.5) * 2 * g.sy;
    return [g.cx + x + y * g.slant, g.cy + y - x * 0.045];
  }
  function plateParticle(i, tm) {
    const k = i * 3;
    const u = seedValue[k];
    const v = seedValue[k + 1];
    const q = seedValue[k + 2];
    const g = plateGeo();
    const set = plateSegments(plateMode()).points;
    const p = set[Math.min(set.length - 1, Math.floor(u * set.length))] || [u, v];
    const spread = 0.007 + 0.003 * Math.sin(tm * 3 + q * 30);
    const a = v * TWO_PI;
    const rr = Math.sqrt(q) * spread;
    let x = p[0] + Math.cos(a) * rr;
    let y = p[1] + Math.sin(a) * rr;
    if (i % 21 === 0) {
      x = u;
      y = v;
    }
    const pos = platePoint(g, clamp(x, 0.006, 0.994), clamp(y, 0.006, 0.994));
    return [pos[0] / width, pos[1] / height];
  }
  function platePath(c, g, border = 0, drop = 0) {
    c.beginPath();
    for (const [i, p] of [[0, [-border, -border]], [1, [1 + border, -border]], [2, [1 + border, 1 + border]], [3, [-border, 1 + border]]]) {
      const a = platePoint(g, p[0], p[1]);
      if (i) c.lineTo(a[0], a[1] + drop);
      else c.moveTo(a[0], a[1] + drop);
    }
    c.closePath();
  }
  function drawCymaticPlate(tm) {
    const g = plateGeo();
    const mode = plateMode();
    const m = plateModes[mode];
    const data = plateSegments(mode);
    bioCtx.save();
    bioCtx.lineJoin = 'round';
    platePath(bioCtx, g, 0.032, 7 * dpr);
    bioCtx.fillStyle = '#08070b';
    bioCtx.fill();
    bioCtx.strokeStyle = '#48321a';
    bioCtx.lineWidth = 3 * dpr;
    bioCtx.stroke();
    platePath(bioCtx, g, 0.023);
    const rim = bioCtx.createLinearGradient(g.cx - g.sx, g.cy - g.sy, g.cx + g.sx, g.cy + g.sy);
    rim.addColorStop(0, '#4f3518');
    rim.addColorStop(0.2, '#bd9355');
    rim.addColorStop(0.45, '#62401f');
    rim.addColorStop(0.78, '#e3ba73');
    rim.addColorStop(1, '#49311a');
    bioCtx.fillStyle = rim;
    bioCtx.fill();
    platePath(bioCtx, g, 0);
    const surface = bioCtx.createRadialGradient(g.cx, g.cy, 0, g.cx, g.cy, g.sx * 1.3);
    surface.addColorStop(0, '#25190f');
    surface.addColorStop(0.53, '#161315');
    surface.addColorStop(1, '#07090e');
    bioCtx.fillStyle = surface;
    bioCtx.fill();
    bioCtx.strokeStyle = '#cfab6a80';
    bioCtx.lineWidth = 0.8 * dpr;
    bioCtx.stroke();
    bioCtx.save();
    platePath(bioCtx, g);
    bioCtx.clip();
    for (let j = 0; j < 30; j++) {
      const u = j / 29;
      line(bioCtx, platePoint(g, u, 0), platePoint(g, u, 1), 'rgba(255,220,150,.025)', 0.8 * dpr);
      line(bioCtx, platePoint(g, 0, u), platePoint(g, 1, u), 'rgba(255,220,150,.025)', 0.8 * dpr);
    }
    const beat = 0.5 + 0.5 * Math.sin(TWO_PI * tm * 0.7);
    for (let y = 0; y < 12; y++) {
      for (let x = 0; x < 12; x++) {
        const u = (x + 0.5) / 12;
        const v = (y + 0.5) / 12;
        const w = Math.abs(plateValue(u, v, mode));
        if (w < 0.28) continue;
        const p = platePoint(g, u, v);
        const r = Math.min(g.sx, g.sy) * 0.12;
        const light = bioCtx.createRadialGradient(...p, 0, ...p, r);
        light.addColorStop(0, 'rgba(148,85,33,' + (w * 0.012 * (0.45 + beat)) + ')');
        light.addColorStop(1, 'rgba(148,85,33,0)');
        bioCtx.fillStyle = light;
        bioCtx.fillRect(p[0] - r, p[1] - r, 2 * r, 2 * r);
      }
    }
    for (const [w, alpha] of [[8, 0.038], [3, 0.14], [0.85, 0.46]]) {
      bioCtx.beginPath();
      for (const [a, b] of data.segments) {
        bioCtx.moveTo(...platePoint(g, ...a));
        bioCtx.lineTo(...platePoint(g, ...b));
      }
      bioCtx.strokeStyle = 'rgba(255,198,93,' + alpha + ')';
      bioCtx.lineWidth = w * dpr;
      bioCtx.stroke();
    }
    bioCtx.fillStyle = 'rgba(255,222,143,.48)';
    for (let k = 0; k < data.points.length; k += 2) {
      const p = data.points[k];
      const a = hash(k + 9) * TWO_PI;
      const r = hash(k + 88) * 0.005 * (0.8 + 0.3 * Math.sin(tm * 8 + k));
      const pos = platePoint(g, p[0] + Math.cos(a) * r, p[1] + Math.sin(a) * r);
      bioCtx.fillRect(pos[0], pos[1], 0.9 * dpr, 0.9 * dpr);
    }
    bioCtx.restore();
    bioCtx.font = Math.max(9, Math.min(12, height * 0.023)) + 'px ui-monospace, monospace';
    bioCtx.textAlign = 'center';
    bioCtx.textBaseline = 'middle';
    bioCtx.fillStyle = '#e5bc7d';
    bioCtx.fillText('MODE ' + m[0] + ' × ' + m[1] + '   ·   NODAL CONTOURS', g.cx, height * 0.965);
    bioCtx.restore();
  }

  const HOLE_TILT = -0.13;
  function holeGeometry() {
    const unit = Math.min(height, width * 0.68);
    return { x: holeX * width, y: holeY * height, r: unit * 0.156, outer: unit * 0.69, tilt: HOLE_TILT };
  }
  function holeProject(g, r, a, flat = 0.255) {
    const x = r * Math.cos(a);
    const y = r * Math.sin(a) * flat;
    const c = Math.cos(g.tilt);
    const s = Math.sin(g.tilt);
    return [g.x + x * c - y * s, g.y + x * s + y * c];
  }
  function blackHoleParticle(i, tm) {
    const g = holeGeometry();
    const k = i * 3;
    const u = seedValue[k];
    const v = seedValue[k + 1];
    const q = seedValue[k + 2];
    if (i % 13 === 0) {
      const x = 0.03 + 0.94 * u;
      const y = 0.23 + 0.74 * v;
      const dx = x * width - g.x;
      const dy = y * height - g.y;
      const d = Math.hypot(dx, dy);
      const b = Math.max(g.r * 1.24, d);
      return [(g.x + dx / Math.max(0.001, d) * b) / width, (g.y + dy / Math.max(0.001, d) * b) / height];
    }
    const phase = (u + tm * (0.024 + 0.016 * q)) % 1;
    const rr = g.r * 1.16 + (g.outer - g.r * 1.16) * Math.pow(1 - phase, 1.45);
    const a = v * TWO_PI + tm * (0.26 + 0.32 / (0.25 + rr / g.outer)) + phase * 5.8;
    let [x, y] = holeProject(g, rr, a, 0.25 + 0.055 * q);
    if (i % 17 === 0) {
      const a2 = v * TWO_PI + tm * 0.12;
      const rad = g.r * (1.09 + 0.21 * q);
      x = g.x + Math.cos(a2) * rad;
      y = g.y + Math.sin(a2) * rad;
    }
    return [x / width, y / height];
  }
  function holeEllipse(c, g, r, a0, a1, flat = 0.255) {
    c.beginPath();
    c.ellipse(g.x, g.y, r, Math.max(0.1, r * flat), g.tilt, a0, a1);
  }
  function holeArc(c, g, r, a0, a1, w, color, flat = 0.255) {
    holeEllipse(c, g, r, a0, a1, flat);
    c.strokeStyle = color;
    c.lineWidth = w;
    c.stroke();
  }
  function drawBlackHole(c, tm, frontOnly = false) {
    const g = holeGeometry();
    const r = g.r;
    c.save();
    c.lineCap = 'round';
    c.lineJoin = 'round';
    if (!frontOnly) {
      c.save();
      c.translate(g.x, g.y);
      c.rotate(g.tilt);
      c.scale(1, 0.35);
      const halo = c.createRadialGradient(0, 0, r * 0.5, 0, 0, g.outer * 1.12);
      halo.addColorStop(0, 'rgba(255,183,64,.04)');
      halo.addColorStop(0.2, 'rgba(255,173,58,.20)');
      halo.addColorStop(0.38, 'rgba(255,103,25,.22)');
      halo.addColorStop(0.66, 'rgba(129,33,23,.12)');
      halo.addColorStop(1, 'rgba(50,10,15,0)');
      c.fillStyle = halo;
      c.fillRect(-g.outer * 1.2, -g.outer * 1.2, g.outer * 2.4, g.outer * 2.4);
      c.restore();
      c.globalCompositeOperation = 'lighter';
      for (let j = 0; j < 105; j++) {
        const u = j / 104;
        const rr = r * (1.2 + 3.3 * u);
        if (rr > g.outer) continue;
        const a = tm * (0.11 + 0.36 * (1 - u)) + hash(j + 21) * TWO_PI;
        const pulse = 0.67 + 0.33 * Math.sin(tm * 0.45 + j * 0.57);
        const inner = Math.pow(1 - u, 1.7);
        const rgb = inner > 0.65 ? '255,235,162' : inner > 0.31 ? '255,156,55' : '221,68,29';
        const flat = 0.22 + 0.04 * hash(j + 125);
        holeArc(c, g, rr, a, a + 1.3 + hash(j + 62) * 2.2, (1.3 + 2.8 * inner) * dpr, 'rgba(' + rgb + ',' + (0.025 + 0.09 * inner) * pulse + ')', flat);
      }
      for (let j = 0; j < 18; j++) {
        const rad = r * (1.035 + j * 0.022);
        const alpha = (1 - j / 18) ** 2 * 0.18;
        c.beginPath();
        c.ellipse(g.x, g.y + r * 0.04, rad, rad * 1.05, g.tilt, Math.PI * 1.03, Math.PI * 1.98);
        c.lineWidth = (1.2 + 3 * (1 - j / 18)) * dpr;
        c.strokeStyle = 'rgba(255,125,32,' + alpha + ')';
        c.stroke();
      }
      c.globalCompositeOperation = 'source-over';
    }
    const shade = c.createRadialGradient(g.x, g.y, r * 0.75, g.x, g.y, r * 1.09);
    shade.addColorStop(0, '#000001');
    shade.addColorStop(0.84, '#010103');
    shade.addColorStop(1, 'rgba(0,0,2,.65)');
    c.fillStyle = shade;
    c.beginPath();
    c.arc(g.x, g.y, r * 1.005, 0, TWO_PI);
    c.fill();
    c.globalCompositeOperation = 'lighter';
    for (let j = 0; j < 9; j++) {
      const rad = r * (1.025 + j * 0.017);
      c.beginPath();
      c.arc(g.x, g.y, rad, 0, TWO_PI);
      c.strokeStyle = 'rgba(255,151,53,' + (0.082 * (1 - j / 9)) + ')';
      c.lineWidth = (1.5 + 3 * (1 - j / 9)) * dpr;
      c.stroke();
    }
    const lens = c.createLinearGradient(g.x - r * 1.35, g.y - r, g.x + r * 1.35, g.y - r * 0.2);
    lens.addColorStop(0, 'rgba(248,93,22,.10)');
    lens.addColorStop(0.24, 'rgba(255,169,52,.82)');
    lens.addColorStop(0.49, 'rgba(255,240,190,.88)');
    lens.addColorStop(0.72, 'rgba(255,171,55,.60)');
    lens.addColorStop(1, 'rgba(232,65,15,.05)');
    const lensAlpha = c.globalAlpha;
    for (let j = 8; j >= 0; j--) {
      const rad = r * (1.065 + j * 0.027);
      c.globalAlpha = lensAlpha * (j === 0 ? 0.95 : 0.11);
      c.beginPath();
      c.ellipse(g.x, g.y + r * 0.035, rad, rad * 1.035, g.tilt, Math.PI * 1.07, Math.PI * 1.96);
      c.lineWidth = (j === 0 ? 2.8 : 4.8 - j * 0.24) * dpr;
      c.strokeStyle = lens;
      c.stroke();
    }
    c.globalAlpha = lensAlpha;
    const ring = c.createLinearGradient(g.x - r, g.y - r, g.x + r, g.y + r);
    ring.addColorStop(0, '#fff1be');
    ring.addColorStop(0.36, '#ffbc59');
    ring.addColorStop(0.65, '#b83a14');
    ring.addColorStop(1, '#ffb64f');
    c.strokeStyle = ring;
    c.lineWidth = 1.7 * dpr;
    c.beginPath();
    c.arc(g.x, g.y, r * 1.044, 0, TWO_PI);
    c.stroke();
    for (let j = 0; j < 35; j++) {
      const u = j / 34;
      const rr = r * (1.28 + 2.6 * u);
      if (rr > g.outer) continue;
      const a0 = 0.02 + 0.2 * hash(j + 810);
      const a1 = Math.PI - 0.02 - 0.14 * hash(j + 851);
      const pulse = 0.7 + 0.3 * Math.sin(tm * 0.6 + j * 0.73);
      const rgb = u < 0.25 ? '255,224,151' : u < 0.53 ? '255,144,42' : '171,52,29';
      const alpha = (0.018 + 0.1 * (1 - u) ** 1.8) * pulse;
      holeArc(c, g, rr, a0, a1, (1.4 + 4.7 * (1 - u)) * dpr, 'rgba(' + rgb + ',' + alpha + ')', 0.235);
    }
    const grad = c.createLinearGradient(g.x - g.outer, g.y, g.x + g.outer, g.y);
    grad.addColorStop(0, 'rgba(255,116,24,0)');
    grad.addColorStop(0.18, 'rgba(255,175,64,.44)');
    grad.addColorStop(0.44, 'rgba(255,234,168,.82)');
    grad.addColorStop(0.62, 'rgba(241,120,31,.24)');
    grad.addColorStop(1, 'rgba(218,65,20,0)');
    holeEllipse(c, g, r * 2.2, 0.06, Math.PI - 0.06, 0.235);
    c.strokeStyle = grad;
    c.lineWidth = 2.8 * dpr;
    c.stroke();
    c.restore();
  }

  function buildMycelium() {
    if (bioGraph.length) return bioGraph;
    let serial = 0;
    const roots = [0.14, 0.37, 0.64, 0.86];
    function branch(x, y, angle, len, depth, maxDepth, root) {
      if (depth > maxDepth || len < 0.016) return;
      const id = ++serial;
      const nx = clamp(x + Math.cos(angle) * len, 0.035, 0.965);
      const ny = clamp(y + Math.sin(angle) * len, 0.29, 0.95);
      if (Math.hypot(nx - x, ny - y) < 0.012) return;
      const bend = (hash(id + 88) - 0.5) * len * 0.75;
      const seg = { x, y, nx, ny, cx: (x + nx) / 2 - Math.sin(angle) * bend, cy: (y + ny) / 2 + Math.cos(angle) * bend, depth, root, id };
      bioGraph.push(seg);
      const delta = 0.34 + hash(id + 189) * 0.52;
      branch(nx, ny, angle - delta, len * (0.68 + hash(id + 82) * 0.19), depth + 1, maxDepth, root);
      branch(nx, ny, angle + delta * 0.87, len * (0.7 + hash(id + 46) * 0.17), depth + 1, maxDepth, root);
      if (depth < 3 && id % 2 === 0) branch(nx, ny, angle + (hash(id + 7) - 0.5) * 0.4, len * 0.79, depth + 1, maxDepth, root);
    }
    roots.forEach((x, i) => {
      for (let j = 0; j < 3; j++) {
        const a = -Math.PI * 0.5 + (j - 1) * 0.86 + (hash(i * 13 + j) - 0.5) * 0.18;
        branch(x, 0.91, a, 0.145 + i % 2 * 0.012, 0, 5, i);
      }
    });
    return bioGraph;
  }
  function bioAge() {
    return paused ? 15 : Math.max(0, time);
  }
  function branchGrowth(seg, age) {
    return smooth(clamp((age - seg.depth * 0.67 - (seg.root % 2) * 0.15) / 1.4, 0, 1));
  }
  function branchPoint(seg, p) {
    const inv = 1 - p;
    return [inv * inv * seg.x + 2 * inv * p * seg.cx + p * p * seg.nx, inv * inv * seg.y + 2 * inv * p * seg.cy + p * p * seg.ny];
  }
  const MICRO = [
    { x: 0.23, y: 0.49, w: 0.2, h: 0.087, a: -0.38, k: 0 },
    { x: 0.72, y: 0.43, w: 0.17, h: 0.076, a: 0.6, k: 1 },
    { x: 0.44, y: 0.75, w: 0.22, h: 0.088, a: 0.17, k: 2 },
    { x: 0.81, y: 0.77, w: 0.14, h: 0.069, a: -0.58, k: 3 },
    { x: 0.12, y: 0.77, w: 0.1, h: 0.073, a: 0.9, k: 4 },
    { x: 0.48, y: 0.47, w: 0.12, h: 0.062, a: 1.12, k: 5 },
  ];
  function microPose(i, tm) {
    const m = MICRO[i % MICRO.length];
    const phase = m.k * 2.12;
    return { x: m.x + Math.sin(tm * 0.35 + phase) * 0.026, y: m.y + Math.cos(tm * 0.39 + phase) * 0.024, w: m.w, h: m.h, a: m.a + Math.sin(tm * 0.32 + phase) * 0.24, k: m.k };
  }
  function microLocal(m, u, v) {
    const a = m.a;
    const x = u * m.w * width;
    const y = v * m.h * height;
    return [m.x + (Math.cos(a) * x - Math.sin(a) * y) / width, m.y + (Math.sin(a) * x + Math.cos(a) * y) / height];
  }
  const channelAngles = [-0.48, 1.18, 2.75];
  function membraneGeometry(tm) {
    return { cx: 0.5, cy: 0.64, rx: Math.min(0.33, 0.49 * height / width), ry: 0.265, phase: tm * 0.32 };
  }
  function membranePoint(g, a, offset = 0) {
    const wav = 1 + 0.023 * Math.sin(a * 5 + g.phase) + 0.017 * Math.sin(a * 9 - g.phase * 0.7);
    return [g.cx + (g.rx * wav + offset * height / width) * Math.cos(a), g.cy + (g.ry * wav + offset) * Math.sin(a)];
  }
  function bioParticle(field, i, tm) {
    const k = i * 3;
    const u = seedValue[k];
    const v = seedValue[k + 1];
    const q = seedValue[k + 2];
    if (field === 'mycelium') {
      const segs = buildMycelium();
      const seg = segs[Math.min(segs.length - 1, Math.floor(u * segs.length))];
      const progress = branchGrowth(seg, bioAge());
      const pulse = (v + tm * 0.09) % 1;
      return branchPoint(seg, progress * pulse);
    }
    if (field === 'membrane') {
      const g = membraneGeometry(tm);
      const a = u * TWO_PI;
      const mode = i % 8;
      if (mode < 5) {
        const off = (mode % 2 === 0 ? -0.016 : 0.016) + (q - 0.5) * 0.006;
        return membranePoint(g, a, off);
      }
      if (mode === 5) {
        const channel = channelAngles[Math.floor(v * channelAngles.length)];
        const phase = (u + tm * 0.15) % 1;
        return membranePoint(g, channel + (q - 0.5) * 0.045, 0.13 - phase * 0.25);
      }
      const theta = u * TWO_PI;
      const rr = Math.sqrt(v) * 0.86;
      return [g.cx + Math.cos(theta) * g.rx * rr, g.cy + Math.sin(theta) * g.ry * rr];
    }
    const m = microPose(Math.floor(u * MICRO.length), tm);
    const angle = q * TWO_PI;
    const rad = Math.sqrt(v);
    if (i % 5 === 0) {
      const uu = (v - 0.5) * 1.8;
      const vv = Math.sin(q * 8 + tm * 0.9) * 0.58;
      return microLocal(m, uu, vv);
    }
    return microLocal(m, Math.cos(angle) * rad * 0.43, Math.sin(angle) * rad * 0.36);
  }
  function circle(c, x, y, r, fill, stroke) {
    c.beginPath();
    c.arc(x, y, r, 0, TWO_PI);
    if (fill) {
      c.fillStyle = fill;
      c.fill();
    }
    if (stroke) {
      c.strokeStyle = stroke;
      c.stroke();
    }
  }
  function drawMycelium(tm) {
    const segs = buildMycelium();
    const age = bioAge();
    const colors = ['255,191,93', '184,150,255', '122,232,194', '255,218,147'];
    bioCtx.lineCap = 'round';
    bioCtx.lineJoin = 'round';
    for (const seg of segs) {
      const p = branchGrowth(seg, age);
      if (p <= 0.001) continue;
      const [ex, ey] = branchPoint(seg, p);
      const cx = seg.x + (seg.cx - seg.x) * p;
      const cy = seg.y + (seg.cy - seg.y) * p;
      const c = colors[seg.root];
      const w = Math.max(0.65, 3.9 - seg.depth * 0.58) * dpr;
      bioCtx.beginPath();
      bioCtx.moveTo(seg.x * width, seg.y * height);
      bioCtx.quadraticCurveTo(cx * width, cy * height, ex * width, ey * height);
      bioCtx.strokeStyle = 'rgba(' + c + ',.11)';
      bioCtx.lineWidth = w * 3.9;
      bioCtx.stroke();
      bioCtx.strokeStyle = 'rgba(' + c + ',' + (0.52 - seg.depth * 0.045) + ')';
      bioCtx.lineWidth = w;
      bioCtx.stroke();
      if (seg.depth >= 2 && seg.id % 5 === 0 && p > 0.65) {
        const phase = (tm * 0.28 + hash(seg.id)) % 1;
        const [px, py] = branchPoint(seg, phase * p);
        circle(bioCtx, px * width, py * height, 1.9 * dpr, 'rgba(' + c + ',.8)');
      }
    }
    for (let j = 0; j < 4; j++) {
      const x = [0.14, 0.37, 0.64, 0.86][j] * width;
      const y = 0.91 * height;
      const c = colors[j];
      const rad = 15 * dpr;
      const g = bioCtx.createRadialGradient(x, y, 0, x, y, rad * 3);
      g.addColorStop(0, 'rgba(' + c + ',.38)');
      g.addColorStop(1, 'rgba(' + c + ',0)');
      bioCtx.fillStyle = g;
      bioCtx.fillRect(x - rad * 3, y - rad * 3, rad * 6, rad * 6);
      circle(bioCtx, x, y, 3.5 * dpr, 'rgba(' + c + ',.9)');
    }
  }
  function nearChannel(a) {
    return channelAngles.some((ch) => Math.abs(Math.atan2(Math.sin(a - ch), Math.cos(a - ch))) < 0.125);
  }
  function drawMembrane(tm) {
    const g = membraneGeometry(tm);
    const cx = g.cx * width;
    const cy = g.cy * height;
    const r = Math.max(g.rx * width, g.ry * height);
    const grad = bioCtx.createRadialGradient(cx, cy, 0, cx, cy, r);
    grad.addColorStop(0, 'rgba(70,195,177,.14)');
    grad.addColorStop(0.75, 'rgba(53,124,144,.14)');
    grad.addColorStop(1, 'rgba(154,227,207,0)');
    bioCtx.fillStyle = grad;
    bioCtx.beginPath();
    for (let n = 0; n <= 120; n++) {
      const [x, y] = membranePoint(g, n * TWO_PI / 120, -0.017);
      if (n) bioCtx.lineTo(x * width, y * height);
      else bioCtx.moveTo(x * width, y * height);
    }
    bioCtx.closePath();
    bioCtx.fill();
    for (const side of [-1, 1]) {
      bioCtx.lineWidth = 1.1 * dpr;
      const color = side < 0 ? '135,222,220' : '240,190,103';
      for (let i = 0; i < 86; i++) {
        const a = i * TWO_PI / 86;
        if (nearChannel(a)) continue;
        const head = membranePoint(g, a, side * 0.017);
        const tail1 = membranePoint(g, a - 0.012, -side * 0.001);
        const tail2 = membranePoint(g, a + 0.012, -side * 0.001);
        bioCtx.strokeStyle = 'rgba(' + color + ',.59)';
        bioCtx.beginPath();
        bioCtx.moveTo(head[0] * width, head[1] * height);
        bioCtx.lineTo(tail1[0] * width, tail1[1] * height);
        bioCtx.moveTo(head[0] * width, head[1] * height);
        bioCtx.lineTo(tail2[0] * width, tail2[1] * height);
        bioCtx.stroke();
        circle(bioCtx, head[0] * width, head[1] * height, 2.8 * dpr, 'rgba(' + color + ',.78)');
      }
    }
    for (let j = 0; j < channelAngles.length; j++) {
      const a = channelAngles[j];
      const [x, y] = membranePoint(g, a, 0);
      const theta = Math.atan2(Math.sin(a) * g.ry * height, Math.cos(a) * g.rx * width);
      bioCtx.save();
      bioCtx.translate(x * width, y * height);
      bioCtx.rotate(theta);
      const len = height * 0.075;
      const wide = height * 0.024;
      for (const sign of [-1, 1]) {
        bioCtx.beginPath();
        bioCtx.ellipse(0, sign * wide * 0.65, len * 0.52, wide * 0.46, 0, 0, TWO_PI);
        bioCtx.fillStyle = 'rgba(132,114,220,.58)';
        bioCtx.fill();
        bioCtx.strokeStyle = 'rgba(221,203,255,.9)';
        bioCtx.lineWidth = 1.5 * dpr;
        bioCtx.stroke();
      }
      bioCtx.restore();
      const phase = (tm * 0.2 + j * 0.29) % 1;
      const [px, py] = membranePoint(g, a, 0.09 - phase * 0.17);
      circle(bioCtx, px * width, py * height, 4.2 * dpr, 'rgba(232,255,195,.68)');
    }
    for (let i = 0; i < 28; i++) {
      const a = i * 2.39996 + tm * 0.11;
      const rr = Math.sqrt(hash(i + 44)) * 0.68;
      const x = cx + Math.cos(a) * g.rx * width * rr;
      const y = cy + Math.sin(a) * g.ry * height * rr;
      circle(bioCtx, x, y, (1.1 + i % 3 * 0.55) * dpr, 'rgba(143,238,211,.49)');
    }
  }
  function roundedCapsule(c, x, y, w, h) {
    const r = Math.min(w, h) * 0.5;
    c.beginPath();
    c.moveTo(x + r, y);
    c.lineTo(x + w - r, y);
    c.quadraticCurveTo(x + w, y, x + w, y + r);
    c.lineTo(x + w, y + h - r);
    c.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    c.lineTo(x + r, y + h);
    c.quadraticCurveTo(x, y + h, x, y + h - r);
    c.lineTo(x, y + r);
    c.quadraticCurveTo(x, y, x + r, y);
    c.closePath();
  }
  function drawMicrobes(tm) {
    const colors = ['142,244,193', '135,213,252', '255,188,117', '199,163,255', '148,242,178', '232,217,129'];
    for (let i = 0; i < MICRO.length; i++) {
      const m = microPose(i, tm);
      const c = colors[i];
      const w = m.w * width;
      const h = m.h * height;
      bioCtx.save();
      bioCtx.translate(m.x * width, m.y * height);
      bioCtx.rotate(m.a);
      const splitting = i === 2 ? 0.5 + 0.5 * Math.sin(tm * 0.55) : 0;
      if (i === 4) {
        for (let j = 0; j < 3; j++) {
          const a = j * TWO_PI / 3;
          const R = h * 0.43;
          const x = Math.cos(a) * h * 0.47;
          const y = Math.sin(a) * h * 0.47;
          circle(bioCtx, x, y, R, 'rgba(' + c + ',.16)');
          bioCtx.lineWidth = 1.7 * dpr;
          circle(bioCtx, x, y, R, null, 'rgba(' + c + ',.78)');
          circle(bioCtx, x, y, R * 0.55, 'rgba(' + c + ',.08)');
        }
        bioCtx.restore();
        continue;
      }
      const grad = bioCtx.createLinearGradient(0, -h / 2, 0, h / 2);
      grad.addColorStop(0, 'rgba(' + c + ',.30)');
      grad.addColorStop(0.48, 'rgba(' + c + ',.08)');
      grad.addColorStop(1, 'rgba(' + c + ',.25)');
      const halves = splitting > 0.52 ? 2 : 1;
      for (let j = 0; j < halves; j++) {
        const ww = halves === 2 ? w * 0.46 : w;
        const offset = halves === 2 ? (j === 0 ? -1 : 1) * w * (0.235 + 0.11 * splitting) : 0;
        roundedCapsule(bioCtx, offset - ww * 0.5, -h * 0.5, ww, h);
        bioCtx.fillStyle = grad;
        bioCtx.fill();
        bioCtx.strokeStyle = 'rgba(' + c + ',.13)';
        bioCtx.lineWidth = 9 * dpr;
        bioCtx.stroke();
        bioCtx.strokeStyle = 'rgba(' + c + ',.91)';
        bioCtx.lineWidth = 1.8 * dpr;
        bioCtx.stroke();
        roundedCapsule(bioCtx, offset - ww * 0.46, -h * 0.38, ww * 0.92, h * 0.76);
        bioCtx.strokeStyle = 'rgba(' + c + ',.32)';
        bioCtx.lineWidth = 0.9 * dpr;
        bioCtx.stroke();
        bioCtx.beginPath();
        for (let k = 0; k < 28; k++) {
          const u = k / 27;
          const x = offset + (u - 0.5) * ww * 0.72;
          const y = Math.sin(u * 19 + i + tm * 0.23) * h * 0.19 + Math.sin(u * 43) * h * 0.065;
          if (k) bioCtx.lineTo(x, y);
          else bioCtx.moveTo(x, y);
        }
        bioCtx.strokeStyle = 'rgba(' + c + ',.55)';
        bioCtx.lineWidth = 1.2 * dpr;
        bioCtx.stroke();
        for (let k = 0; k < 13; k++) {
          const x = offset + (hash(i * 11 + k) - 0.5) * ww * 0.75;
          const y = (hash(k * 19 + i) - 0.5) * h * 0.62;
          circle(bioCtx, x, y, 0.7 * dpr, 'rgba(' + c + ',.6)');
        }
      }
      if (i !== 2) {
        for (let j = 0; j < 3; j++) {
          bioCtx.beginPath();
          for (let n = 0; n <= 28; n++) {
            const u = n / 28;
            const x = -w * 0.49 - u * w * 0.55;
            const y = (j - 1) * h * 0.22 + Math.sin(u * 12 - tm * 1.5 + j) * h * 0.2 * u;
            if (n) bioCtx.lineTo(x, y);
            else bioCtx.moveTo(x, y);
          }
          bioCtx.strokeStyle = 'rgba(' + c + ',.38)';
          bioCtx.lineWidth = 1.0 * dpr;
          bioCtx.stroke();
        }
      }
      bioCtx.restore();
    }
  }
  function drawBiology(tm, field, force = false) {
    if (!bioField(field)) {
      if (bioLast) {
        bioCtx.clearRect(0, 0, width, height);
        bioLast = '';
      }
      return;
    }
    if (!force && bioLast === field && Math.abs(tm - bioTick) < 0.055) return;
    bioTick = tm;
    bioLast = field;
    bioCtx.clearRect(0, 0, width, height);
    bioCtx.save();
    bioCtx.globalAlpha = transition ? Math.max(0.1, Math.abs(1 - 2 * transition.progress)) : 1;
    if (field === 'em') drawEM(tm);
    else if (field === 'cymatics') drawCymaticPlate(tm);
    else if (field === 'blackhole') drawBlackHole(bioCtx, tm);
    else if (field === 'mycelium') drawMycelium(tm);
    else if (field === 'membrane') drawMembrane(tm);
    else drawMicrobes(tm);
    bioCtx.restore();
  }

  // -------------------------------------------------------------------------
  // Governing-field particle targets (source `targetPoint`).
  // -------------------------------------------------------------------------
  function targetPoint(i, field, tm, phrase) {
    if (field === 'em') return emParticle(i, tm);
    if (field === 'cymatics') return plateParticle(i, tm);
    if (field === 'blackhole') return blackHoleParticle(i, tm);
    if (bioField(field)) return bioParticle(field, i, tm);
    const k = i * 3;
    const u = seedValue[k];
    const v = seedValue[k + 1];
    const q = seedValue[k + 2];
    const a = i * 2.399963229728653;
    const aspect = width / Math.max(1, height);
    const sx = Math.min(0.47, (0.44 / aspect) * 1.65);
    const r = Math.sqrt(u);
    const p = frequency / 180;
    let x = 0.5;
    let y = 0.5;
    if (field === 'stars') {
      const spiral = Math.floor(v * 3) * TWO_PI / 3 + r * 5 + tm * 0.15 + (q - 0.5) * 0.92;
      const diffuse = i % 7 === 0 ? 1 : 0;
      x = 0.5 + Math.cos(spiral) * r * 0.49;
      y = 0.5 + Math.sin(spiral) * r * 0.42;
      if (diffuse) {
        x = 0.03 + 0.94 * v;
        y = 0.05 + 0.9 * q;
      }
    } else if (field === 'growth') {
      const branch = Math.floor(v * 11);
      const l = Math.pow(u, 0.75);
      const angle = branch * TWO_PI / 11 + Math.sin(l * 8 + branch) * 0.3;
      const fray = (q - 0.5) * 0.3 * l;
      x = 0.5 + Math.cos(angle + fray) * l * 0.49;
      y = 0.5 + Math.sin(angle + fray) * l * 0.45;
    } else if (field === 'orbit') {
      const orbit = 0.06 + 0.4 * r;
      const theta = a + tm * (0.15 + 0.48 / (r + 0.22));
      x = 0.5 + Math.cos(theta) * orbit * Math.min(1, 1.65 / aspect);
      y = 0.5 + Math.sin(theta) * orbit;
    } else if (field === 'waves') {
      const col = u * 2 - 1;
      const row = v * 2 - 1;
      const f = 5 + p * 6;
      const dist1 = Math.hypot(col + 0.5, row * 0.95);
      const dist2 = Math.hypot(col - 0.5, row * 0.95);
      const inter = Math.sin(dist1 * f - tm * 2.3) + Math.sin(dist2 * f - tm * 2.3);
      x = 0.5 + col * 0.48;
      y = 0.5 + row * 0.43 + inter * 0.031;
    } else if (field === 'network') {
      const branch = Math.floor(u * 22);
      const radius = 0.13 + 0.32 * hash(branch + 1);
      const theta = branch * 2.399963 + tm * 0.07;
      const spread = 0.024 + 0.019 * q;
      x = 0.5 + Math.cos(theta) * radius + Math.cos(a) * spread * Math.sqrt(v);
      y = 0.5 + Math.sin(theta) * radius * 0.88 + Math.sin(a) * spread * Math.sqrt(v);
    } else if (field === 'glyph') {
      const points = glyphPoints(phrase || title || 'StageMind');
      const dot = points[Math.min(points.length - 1, Math.floor(u * points.length))];
      const baseX = 0.5 + (dot[0] - 0.5) * 0.96;
      const baseY = 0.5 + (dot[1] - 0.5) * Math.min(0.43, 0.29 * aspect);
      const driftX = 0.56 + Math.cos(a + tm * 0.45) * 0.46;
      const driftY = 0.48 + Math.sin(a + tm * 0.36) * 0.37;
      const leave = glyphLeave ? smooth(clamp((tm - worldAt - 4.5) / 7, 0, 1)) : 0;
      x = mix(baseX, driftX, leave);
      y = mix(baseY, driftY, leave);
    } else if (field === 'fluid') {
      const theta = a + Math.sin(v * 14 + tm * 0.16) * 1.2;
      const timePhase = tm * 0.28 + v * 6;
      x = 0.5 + (u - 0.5) * 0.96;
      y = 0.5 + Math.sin(u * 9 + timePhase) * 0.14 + Math.cos(theta) * 0.13 * (0.3 + q);
    } else if (field === 'fractal') {
      const theta = a + tm * 0.05;
      const rr = Math.pow(u, 2.0) * 0.49;
      x = 0.5 + Math.cos(theta) * rr;
      y = 0.5 + Math.sin(theta) * rr * 0.84;
    } else {
      const theta = a + tm * 0.09;
      x = 0.5 + Math.cos(theta) * r * 0.46;
      y = 0.5 + Math.sin(theta) * r * 0.38;
    }
    return [x, y];
  }

  let worldAt = 0;
  let glyphLeave = false;
  function transitionTarget(i, tm, field) {
    const p = transition ? transition.progress : 0;
    if (!transition || !activeWorld()) return targetPoint(i, field, tm);
    const a = i * 2.399963 + tm * 0.55;
    const u = seedValue[i * 3];
    const v = seedValue[i * 3 + 1];
    const q = seedValue[i * 3 + 2];
    const m = transition.mode;
    const s = Math.sin(Math.PI * p);
    let base = targetPoint(i, field, tm);
    if (transition.fromWorld && transition.toWorld) {
      const from = targetPoint(i, transition.fromWorld, tm, transition.fromTitle);
      const to = targetPoint(i, transition.toWorld, tm, transition.toTitle);
      const uu = smooth(p);
      base = [mix(from[0], to[0], uu), mix(from[1], to[1], uu)];
    }
    if (m === 8) {
      const rr = 0.44 * Math.pow(u, 0.7) * (1 - 0.89 * s);
      const turn = a + 4 * s;
      return [mix(base[0], 0.5 + Math.cos(turn) * rr, s), mix(base[1], 0.5 + Math.sin(turn) * rr * 0.76, s)];
    }
    if (m === 9) {
      const phrase = p < 0.5 ? transition.fromTitle : transition.toTitle;
      const word = targetPoint(i, 'glyph', tm, phrase);
      const drift = [0.5 + (u - 0.5) * 1.15, 0.5 + Math.sin(u * 10 + v * 5 + tm * 0.4) * 0.24 + (q - 0.5) * 0.16];
      return [mix(word[0], drift[0], Math.pow(s, 0.65)), mix(word[1], drift[1], Math.pow(s, 0.65))];
    }
    if (m === 10) {
      const rr = 0.02 + 0.52 * Math.pow(u, 0.9) * (1 + s * 1.7);
      return [mix(base[0], 0.5 + rr * Math.cos(a), s), mix(base[1], 0.5 + rr * Math.sin(a) * 0.7, s)];
    }
    if (m === 6) {
      const rr = 0.4 + s * 0.75;
      return [mix(base[0], 0.5 + rr * Math.cos(a), s), mix(base[1], 0.5 + rr * Math.sin(a) * 0.72, s)];
    }
    return base;
  }

  function renderFractal(tm, force = false) {
    if (!force && Math.abs(tm - fractalTick) < 0.16) return;
    fractalTick = tm;
    const ww = fractal.width;
    const hh = fractal.height;
    const data = fi.data;
    const loop = (tm * 0.11) % 12;
    const zoom = Math.pow(2, loop);
    const cx = -0.743643887037151;
    const cy = 0.13182590420533;
    const span = 3.1 / zoom;
    const fade = Math.min(1, loop * 0.8, (12 - loop) * 0.75);
    for (let yy = 0; yy < hh; yy++) {
      for (let xx = 0; xx < ww; xx++) {
        const cr = cx + (xx / ww - 0.5) * span;
        const ci = cy + (yy / hh - 0.5) * span * hh / ww;
        let a = 0;
        let b = 0;
        let n = 0;
        while (n < 80 && a * a + b * b < 4) {
          const z = a * a - b * b + cr;
          b = 2 * a * b + ci;
          a = z;
          n++;
        }
        const j = (yy * ww + xx) * 4;
        if (n === 80) {
          data[j] = 4;
          data[j + 1] = 4;
          data[j + 2] = 13;
        } else {
          const k = n + 1 - Math.log2(Math.max(1, Math.log2(Math.hypot(a, b))));
          const pp = k * 0.19;
          data[j] = Math.floor((65 + 58 * Math.cos(pp) + 44 * Math.cos(pp * 0.43)) * fade);
          data[j + 1] = Math.floor((45 + 36 * Math.cos(pp + 1.4)) * fade);
          data[j + 2] = Math.floor((95 + 73 * Math.cos(pp + 2.5)) * fade);
        }
        data[j + 3] = 255;
      }
    }
    fc.putImageData(fi, 0, 0);
  }

  function drawAtmosphere(tm, field, force = false) {
    if (!force && atmosphereField === field && Math.abs(tm - atmosphereTick) < 0.085) return;
    atmosphereTick = tm;
    atmosphereField = field;
    const strength = atmo / 100;
    atmosCtx.clearRect(0, 0, width, height);
    if (!activeWorld() || strength <= 0) return;
    atmosCtx.save();
    if (field === 'fractal') {
      renderFractal(tm, force);
      atmosCtx.globalAlpha = 0.88 * strength;
      atmosCtx.drawImage(fractal, 0, 0, width, height);
      atmosCtx.restore();
      return;
    }
    atmosCtx.globalCompositeOperation = 'lighter';
    for (let j = 0; j < 4; j++) {
      const x = width * (0.2 + 0.6 * (0.5 + 0.5 * Math.sin(tm * 0.08 + j * 1.9)));
      const y = height * (0.3 + 0.24 * Math.cos(tm * 0.06 + j * 2.1));
      const r = Math.max(width, height) * (0.37 + j * 0.025);
      const g = atmosCtx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, 'rgba(' + C[j] + ',' + strength * (field === 'aurora' ? 0.15 : 0.055) + ')');
      g.addColorStop(0.47, 'rgba(' + C[j] + ',' + strength * 0.018 + ')');
      g.addColorStop(1, 'rgba(' + C[j] + ',0)');
      atmosCtx.fillStyle = g;
      atmosCtx.fillRect(0, 0, width, height);
    }
    for (let j = 0; j < 5; j++) {
      atmosCtx.beginPath();
      for (let x = 0; x <= width; x += Math.max(4, 10 * dpr)) {
        const u = x / width;
        const y = height * (0.18 + j * 0.14 + Math.sin(u * 4.6 + tm * 0.14 + j * 0.9) * 0.12 + Math.sin(u * 9 - tm * 0.08 + j) * 0.035);
        if (x) atmosCtx.lineTo(x, y);
        else atmosCtx.moveTo(x, y);
      }
      atmosCtx.strokeStyle = 'rgba(' + C[j % 3] + ',' + strength * (field === 'aurora' ? 0.075 : 0.017) + ')';
      atmosCtx.lineWidth = (22 + j * 8) * dpr;
      atmosCtx.lineCap = 'round';
      atmosCtx.stroke();
      atmosCtx.strokeStyle = 'rgba(' + C[j % 3] + ',' + strength * (field === 'aurora' ? 0.16 : 0.046) + ')';
      atmosCtx.lineWidth = 2 * dpr;
      atmosCtx.stroke();
    }
    atmosCtx.restore();
  }

  function renderUniverse(dt = 0, snap = false) {
    if (!activeWorld() || black) return;
    initWorld();
    const field = currentWorldField();
    const intensity = density / 100;
    const tm = time;
    section.dataset.world = field;
    if (section.dataset) {
      section.dataset.universe = 'true';
      section.dataset.art = '';
    }
    syncTitleVisibility();
    const maxQuality = quality === 'high' ? MAX : quality === 'low' ? LOW_PARTICLES : qualityCount;
    const count = Math.max(MIN_PARTICLES, Math.min(MAX, Math.floor(maxQuality * (0.5 + intensity * 0.5))));
    renderedParticles = count;
    if (count > telemetry.particlePeak) telemetry.particlePeak = count;
    for (let i = 0; i < 4; i++) dots[i].length = 0;

    drawAtmosphere(tm, field, snap);
    drawBiology(tm, field, snap);

    universeCtx.save();
    if (snap || dt <= 0) {
      universeCtx.clearRect(0, 0, width, height);
    } else {
      universeCtx.globalCompositeOperation = 'destination-out';
      const baseFade = field === 'glyph' ? 0.32 : field === 'cymatics' ? 0.48 : field === 'em' ? 0.61 : field === 'fluid' ? 0.88 : field === 'orbit' ? 0.83 : 0.77;
      const fadePow = clamp(baseFade + (trail - 50) * 0.004, 0.12, 0.985);
      universeCtx.fillStyle = 'rgba(0,0,0,' + (1 - Math.pow(fadePow, Math.min(dt, 0.05) * 60)) + ')';
      universeCtx.fillRect(0, 0, width, height);
    }
    universeCtx.globalCompositeOperation = 'lighter';
    const tick = dt;
    const alpha = snap ? 1 : 1 - Math.exp(-tick * (field === 'glyph' ? 4.5 : 2.5));
    const damping = Math.exp(-tick * 4);
    for (let i = 0; i < count; i++) {
      const j = i * 4;
      const p = transitionTarget(i, tm, field);
      const x = P[j];
      const y = P[j + 1];
      if (snap) {
        P[j] = p[0];
        P[j + 1] = p[1];
        P[j + 2] = P[j + 3] = 0;
      } else {
        let dx = p[0] - x;
        let dy = p[1] - y;
        if (drag && field !== 'blackhole' && field !== 'cymatics' && field !== 'em') {
          const ex = pointerX - x;
          const ey = pointerY - y;
          const dist = ex * ex + ey * ey + 0.016;
          dx += ex * 0.032 / dist;
          dy += ey * 0.032 / dist;
        }
        P[j + 2] = P[j + 2] * damping + dx * alpha * 0.34;
        P[j + 3] = P[j + 3] * damping + dy * alpha * 0.34;
        P[j] += dx * alpha * 0.55 + P[j + 2] * tick * 4;
        P[j + 1] += dy * alpha * 0.55 + P[j + 3] * tick * 4;
      }
      dots[i % 4].push([x * width, y * height, P[j] * width, P[j + 1] * height, seedValue[i * 3 + 2]]);
    }

    if (field === 'network' || field === 'growth') {
      const cell = Math.max(14 * dpr, height * 0.05);
      const buckets = new Map();
      universeCtx.lineWidth = 0.7 * dpr;
      universeCtx.strokeStyle = 'rgba(255,206,130,.16)';
      universeCtx.beginPath();
      for (let i = 0; i < count; i += 11) {
        const x = P[i * 4] * width;
        const y = P[i * 4 + 1] * height;
        const cx = Math.floor(x / cell);
        const cy = Math.floor(y / cell);
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            const list = buckets.get((cx + dx) + ',' + (cy + dy)) || [];
            for (const q of list) {
              if ((x - q[0]) ** 2 + (y - q[1]) ** 2 < cell * cell) {
                universeCtx.moveTo(x, y);
                universeCtx.lineTo(q[0], q[1]);
              }
            }
          }
        }
        const key = cx + ',' + cy;
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push([x, y]);
      }
      universeCtx.stroke();
    }

    const glyph = field === 'glyph' && !transition;
    for (let k = 0; k < 4; k++) {
      const list = dots[k];
      const rgb = C[k].split(',').map(Number);
      const tone = field === 'cymatics'
        ? ['255,193,84', '255,233,168', '231,153,65', '255,245,208'][k]
        : field === 'em'
          ? (k < 2 ? '105,228,255' : '221,148,255')
          : rgb.map((v, j) => Math.round(mix(v, Math.min(255, 90 + hue[j] * 170), bioField(field) ? 0.3 : 0.17))).join(',');
      universeCtx.beginPath();
      for (const p of list) {
        universeCtx.moveTo(p[0], p[1]);
        universeCtx.lineTo(p[2], p[3]);
      }
      if (!snap && !glyph) {
        universeCtx.strokeStyle = 'rgba(' + tone + ',' + (field === 'orbit' ? 0.095 : 0.032) + ')';
        universeCtx.lineWidth = (field === 'orbit' ? 3.7 : 2.7) * dpr;
        universeCtx.stroke();
        universeCtx.strokeStyle = 'rgba(' + tone + ',.24)';
        universeCtx.lineWidth = 0.7 * dpr;
        universeCtx.stroke();
      }
      universeCtx.globalCompositeOperation = 'source-over';
      universeCtx.fillStyle = 'rgba(' + tone + ',' + (glyph ? 0.93 : 0.55) + ')';
      universeCtx.beginPath();
      for (const p of list) {
        const r = (glyph ? 1.6 : 0.65 + p[4] * 1.05) * dpr;
        universeCtx.rect(p[2] - r / 2, p[3] - r / 2, r, r);
      }
      universeCtx.fill();
      universeCtx.fillStyle = 'rgba(255,243,219,.8)';
      universeCtx.beginPath();
      for (let i = 0; i < list.length; i += 37) {
        const p = list[i];
        const r = 1.9 * dpr;
        universeCtx.rect(p[2] - r / 2, p[3] - r / 2, r, r);
      }
      universeCtx.fill();
      universeCtx.globalCompositeOperation = 'lighter';
    }
    universeCtx.restore();

    horizonCtx.clearRect(0, 0, width, height);
    if (field === 'blackhole' && !transition) {
      universeCtx.save();
      universeCtx.globalCompositeOperation = 'destination-out';
      const g = holeGeometry();
      universeCtx.beginPath();
      universeCtx.arc(g.x, g.y, g.r * 1.02, 0, TWO_PI);
      universeCtx.fill();
      universeCtx.restore();
      drawBlackHole(horizonCtx, tm, true);
    }
  }

  function adaptive(dt) {
    if (!activeWorld() || quality !== 'auto') return;
    qualityClock += dt;
    qualitySum += dt;
    qualityFrames++;
    if (qualityClock < 2) return;
    const fps = qualityFrames / Math.max(0.1, qualitySum);
    if (fps < 42) {
      const next = Math.max(1800, Math.floor(qualityCount * 0.82));
      if (next < qualityCount) {
        qualityCount = next;
        adaptiveReduced = true;
      }
    } else if (fps > 56) {
      qualityCount = Math.min(MAX, qualityCount + 320);
      if (qualityCount >= MAX) adaptiveReduced = false;
    }
    qualityClock = qualitySum = qualityFrames = 0;
  }

  // -------------------------------------------------------------------------
  // Classic gravity N-body + burst (source gravity garden).
  // -------------------------------------------------------------------------
  function initGravity() {
    for (let i = 0; i < GNbody; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 0.1 + 0.85 * Math.sqrt(Math.random());
      const j = i * 4;
      bodies[j] = r * Math.cos(a);
      bodies[j + 1] = r * Math.sin(a);
      bodies[j + 2] = -0.008 * Math.sin(a);
      bodies[j + 3] = 0.008 * Math.cos(a);
    }
    gravityReady = true;
    artCtx.clearRect(0, 0, width, height);
  }
  function tint(a = 1) {
    return 'rgba(' + hue.map((v) => Math.round(v * 255)).join(',') + ',' + a + ')';
  }
  function gravityBodyCount() {
    return Math.max(1, Math.min(GNbody, Math.floor(GNbody * (density / 100))));
  }
  function gravityArt(dt) {
    if (!gravityReady) initGravity();
    const bodyCount = gravityBodyCount();
    renderedParticles = bodyCount;
    if (dt <= 0) {
      const scale = Math.min(width, height) * 0.46 * 1.3;
      artCtx.clearRect(0, 0, width, height);
      artCtx.fillStyle = tint(0.7);
      for (let i = 0; i < bodyCount; i++) {
        const j = i * 4;
        artCtx.fillRect(width / 2 + bodies[j] * scale, height / 2 + bodies[j + 1] * scale, 1.2 * dpr, 1.2 * dpr);
      }
      return;
    }
    const scale = Math.min(width, height) * 0.46 * 1.3;
    const step = dt * 60;
    const gravityRetention = clamp(0.92 + (trail - 50) * 0.001, 0.7, 0.99);
    artCtx.save();
    artCtx.globalCompositeOperation = 'destination-out';
    artCtx.fillStyle = 'rgba(0,0,0,' + (1 - Math.pow(gravityRetention, step)) + ')';
    artCtx.fillRect(0, 0, width, height);
    artCtx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < bodyCount; i++) {
      const j = i * 4;
      let x = bodies[j];
      let y = bodies[j + 1];
      const r2 = x * x + y * y + 0.05;
      const dx = gx - x;
      const dy = gy - y;
      const pr = dx * dx + dy * dy + 0.04;
      const force = 0.46 * 0.00034 / r2;
      const point = drag ? 1.8 * 0.0008 / pr : 0;
      bodies[j + 2] = (bodies[j + 2] + (-x * force + dx * point - y * 0.0001) * step) * Math.pow(0.991, step);
      bodies[j + 3] = (bodies[j + 3] + (-y * force + dy * point + x * 0.0001) * step) * Math.pow(0.991, step);
      bodies[j] += bodies[j + 2] * step;
      bodies[j + 1] += bodies[j + 3] * step;
      if (Math.abs(bodies[j]) > 2 || Math.abs(bodies[j + 1]) > 2) {
        bodies[j] = x * 0.2;
        bodies[j + 1] = y * 0.2;
        bodies[j + 2] *= -0.3;
        bodies[j + 3] *= -0.3;
        x = bodies[j];
        y = bodies[j + 1];
      }
      artCtx.strokeStyle = i % 5 === 0 ? 'rgba(250,214,143,.45)' : tint(0.17 + (i % 11) * 0.044);
      artCtx.lineWidth = (i % 19 === 0 ? 2.25 : 1) * dpr;
      artCtx.beginPath();
      artCtx.moveTo(width / 2 + x * scale, height / 2 + y * scale);
      artCtx.lineTo(width / 2 + bodies[j] * scale, height / 2 + bodies[j + 1] * scale);
      artCtx.stroke();
      if (i % 17 === 0) {
        artCtx.fillStyle = tint(0.55);
        artCtx.fillRect(width / 2 + bodies[j] * scale, height / 2 + bodies[j + 1] * scale, 1.8 * dpr, 1.8 * dpr);
      }
    }
    artCtx.restore();
  }
  function snapshotBurst() {
    if (!gravityReady) initGravity();
    const scale = Math.min(width, height) * 0.46 * 1.3;
    const swarm = [];
    const bodyCount = gravityBodyCount();
    for (let i = 0; i < bodyCount; i++) {
      const j = i * 4;
      const x = bodies[j];
      const y = bodies[j + 1];
      const vx = bodies[j + 2];
      const vy = bodies[j + 3];
      let angle = Math.atan2(y, x);
      const r = Math.hypot(x, y);
      const energy = 0.7 + 1.25 * Math.random();
      if (r < 0.018) angle = i * 2.39996;
      swarm.push({
        x: (width / 2 + x * scale) / width,
        y: (height / 2 + y * scale) / height,
        dx: Math.cos(angle) * energy * scale / width,
        dy: Math.sin(angle) * energy * scale / height,
        vx: vx * scale / width * 28,
        vy: vy * scale / height * 28,
        twist: (i % 2 ? 1 : -1) * (0.06 + Math.random() * 0.14),
        group: i % 5 === 0 ? 0 : i % 3 === 0 ? 1 : 2,
      });
    }
    coverCtx.clearRect(0, 0, width, height);
    coverCtx.drawImage(art, 0, 0, width, height);
    return { swarm };
  }

  // -------------------------------------------------------------------------
  // Non-world "art" renderer (gravity / orbit / wave / network / none).
  // -------------------------------------------------------------------------
  function renderArt(dt = 0) {
    if (activeWorld()) return;
    const mode = artField();
    drawBiology(time, mode, dt === 0);
    if (bioField(mode)) {
      artCtx.clearRect(0, 0, width, height);
      renderedParticles = 0;
      return;
    }
    if (mode === 'gravity') {
      gravityArt(dt);
      return;
    }
    artCtx.clearRect(0, 0, width, height);
    renderedParticles = 0;
    if (mode === 'none') return;
    const cx = width * 0.5;
    const cy = height * 0.5;
    artCtx.save();
    artCtx.lineWidth = 1.2 * dpr;
    if (mode === 'orbit') {
      for (let i = 0; i < 6; i++) {
        const rx = width * (0.09 + i * 0.059);
        const ry = height * (0.055 + i * 0.046);
        const a = time * (0.38 + i * 0.09) + i * 1.3;
        artCtx.save();
        artCtx.translate(cx, cy);
        artCtx.rotate(i * 0.31 - 0.65);
        artCtx.strokeStyle = tint(0.33);
        artCtx.beginPath();
        artCtx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        artCtx.stroke();
        const x = Math.cos(a) * rx;
        const y = Math.sin(a) * ry;
        artCtx.shadowBlur = 24 * dpr;
        artCtx.shadowColor = tint(0.9);
        artCtx.fillStyle = tint(0.95);
        artCtx.beginPath();
        artCtx.arc(x, y, 3.5 * dpr + i * 0.4, 0, 6.283);
        artCtx.fill();
        artCtx.restore();
      }
    }
    if (mode === 'wave') {
      const spacing = height * 0.095;
      const travel = (time * height * 0.19) % spacing;
      const maxR = Math.hypot(width, height);
      const sources = [{ x: width * 0.24, y: height * 0.57, c: '102,220,255' }, { x: width * 0.76, y: height * 0.57, c: '255,188,104' }];
      artCtx.save();
      artCtx.globalCompositeOperation = 'lighter';
      for (const source of sources) {
        for (let r = travel; r < maxR; r += spacing) {
          if (r < 1) continue;
          const fade = Math.max(0.13, 1 - r / maxR);
          const alpha = 0.22 + 0.44 * fade;
          artCtx.beginPath();
          artCtx.arc(source.x, source.y, r, 0, Math.PI * 2);
          artCtx.lineWidth = 8 * dpr;
          artCtx.strokeStyle = 'rgba(' + source.c + ',' + (0.065 * fade) + ')';
          artCtx.stroke();
          artCtx.lineWidth = 3.4 * dpr;
          artCtx.strokeStyle = 'rgba(' + source.c + ',' + (0.2 * fade) + ')';
          artCtx.stroke();
          artCtx.lineWidth = 1.25 * dpr;
          artCtx.strokeStyle = 'rgba(' + source.c + ',' + alpha + ')';
          artCtx.stroke();
        }
        artCtx.shadowBlur = 16 * dpr;
        artCtx.shadowColor = 'rgb(' + source.c + ')';
        artCtx.fillStyle = 'rgba(' + source.c + ',.95)';
        artCtx.beginPath();
        artCtx.arc(source.x, source.y, 3.6 * dpr, 0, Math.PI * 2);
        artCtx.fill();
        artCtx.shadowBlur = 0;
      }
      const lineY = height * 0.83;
      const amp = height * 0.038;
      const k = 2 * Math.PI / spacing;
      const phase = k * time * height * 0.19;
      const signal = (x, source) => Math.cos(k * Math.hypot(x - source.x, lineY - source.y) - phase);
      artCtx.lineWidth = 1.1 * dpr;
      for (const source of sources) {
        artCtx.strokeStyle = 'rgba(' + source.c + ',.34)';
        artCtx.beginPath();
        for (let x = 0; x <= width; x += 2 * dpr) {
          const y = lineY + amp * signal(x, source);
          if (x) artCtx.lineTo(x, y);
          else artCtx.moveTo(x, y);
        }
        artCtx.stroke();
      }
      artCtx.strokeStyle = '#f3ecffcc';
      artCtx.lineWidth = 1.8 * dpr;
      artCtx.beginPath();
      for (let x = 0; x <= width; x += 2 * dpr) {
        const y = lineY + amp * (signal(x, sources[0]) + signal(x, sources[1]));
        if (x) artCtx.lineTo(x, y);
        else artCtx.moveTo(x, y);
      }
      artCtx.stroke();
      artCtx.restore();
    }
    if (mode === 'network') {
      const pts = Array.from({ length: 25 }, (_, i) => [
        cx + Math.cos(i * 2.399 + time * 0.08) * width * (0.1 + (i % 8) * 0.045),
        cy + Math.sin(i * 2.399 - time * 0.07) * height * (0.12 + (i % 7) * 0.05),
      ]);
      for (let i = 0; i < pts.length; i++) {
        for (let j = i + 1; j < pts.length; j++) {
          const dist = Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]);
          if (dist < width * 0.16) {
            artCtx.strokeStyle = tint(0.25 * (1 - dist / (width * 0.16)));
            artCtx.beginPath();
            artCtx.moveTo(...pts[i]);
            artCtx.lineTo(...pts[j]);
            artCtx.stroke();
          }
        }
        artCtx.fillStyle = tint(0.82);
        artCtx.beginPath();
        artCtx.arc(...pts[i], 2.4 * dpr, 0, 6.283);
        artCtx.fill();
      }
    }
    artCtx.restore();
  }

  // -------------------------------------------------------------------------
  // Dust dispersal (particle text dissolution).
  // -------------------------------------------------------------------------
  function clearDust(restore = true) {
    dustAt = Infinity;
    dustStart = Infinity;
    dustParticles = [];
    dustLast = 0;
    dustCtx.clearRect(0, 0, width, height);
    section.dataset.dust = '';
    if (restore) titleEl.style.opacity = '';
  }
  function captureDust() {
    const phrase = (title || '').trim();
    if (!phrase) return;
    const lines = width < 560 * dpr ? ['A space', 'to explore…'] : [phrase];
    const fontSize = 160;
    const source = doc.createElement('canvas');
    const measure = source.getContext('2d');
    if (!measure) return;
    const font = '700 ' + fontSize + 'px Georgia, serif';
    measure.font = font;
    const metrics = lines.map((line) => measure.measureText(line));
    const pad = fontSize;
    const leading = fontSize * 1.24;
    const inkWidth = Math.max(...metrics.map((m) => Math.max(m.width, (m.actualBoundingBoxLeft || 0) + (m.actualBoundingBoxRight || 0))));
    source.width = Math.ceil(inkWidth + pad * 2);
    source.height = Math.ceil(leading * lines.length + pad * 2);
    const sc = source.getContext('2d');
    sc.font = font;
    sc.textBaseline = 'alphabetic';
    sc.fillStyle = '#fff';
    lines.forEach((line, i) => {
      const m = metrics[i];
      const left = m.actualBoundingBoxLeft ?? 0;
      const right = m.actualBoundingBoxRight ?? m.width;
      const asc = m.actualBoundingBoxAscent ?? fontSize;
      const des = m.actualBoundingBoxDescent ?? fontSize * 0.3;
      sc.fillText(line, (source.width - left - right) / 2 + left, pad + leading * (i + 0.5) + (asc - des) / 2);
    });
    const raw = sc.getImageData(0, 0, source.width, source.height).data;
    let left = source.width;
    let top = source.height;
    let right = -1;
    let bottom = -1;
    for (let y = 0; y < source.height; y++) {
      for (let x = 0; x < source.width; x++) {
        if (raw[(y * source.width + x) * 4 + 3] > 12) {
          left = Math.min(left, x);
          right = Math.max(right, x);
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
        }
      }
    }
    if (right < left) {
      titleEl.style.opacity = '';
      return;
    }
    const sw = right - left + 1;
    const sh = bottom - top + 1;
    const scale = Math.min(width * 0.86 / sw, height * 0.34 / sh);
    const tw = sw * scale;
    const th = sh * scale;
    const mask = doc.createElement('canvas');
    mask.width = width;
    mask.height = height;
    const mc = mask.getContext('2d', { willReadFrequently: true });
    if (!mc) return;
    mc.drawImage(source, left, top, sw, sh, (width - tw) / 2, (height - th) / 2, tw, th);
    const pixels = mc.getImageData(0, 0, width, height).data;
    let minX = width;
    let maxX = -1;
    let minY = height;
    let maxY = -1;
    let ink = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (pixels[(y * width + x) * 4 + 3] > 12) {
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
          minY = Math.min(minY, y);
          maxY = Math.max(maxY, y);
          ink++;
        }
      }
    }
    dustParticles = [];
    dustSize = [width, height];
    if (!ink) {
      titleEl.style.opacity = '';
      dustAt = Infinity;
      dustStart = Infinity;
      return;
    }
    const step = Math.max(1, Math.ceil(Math.sqrt(ink / 12500)));
    const cells = [];
    for (let y = minY; y <= maxY; y += step) {
      for (let x = minX; x <= maxX; x += step) {
        let weight = 0;
        let xx = 0;
        let yy = 0;
        for (let dy = 0; dy < step && y + dy <= maxY; dy++) {
          for (let dx = 0; dx < step && x + dx <= maxX; dx++) {
            const a = pixels[((y + dy) * width + x + dx) * 4 + 3];
            if (a <= 12) continue;
            weight += a;
            xx += (x + dx) * a;
            yy += (y + dy) * a;
          }
        }
        if (weight) cells.push({ x: xx / weight, y: yy / weight });
      }
    }
    const cap = 12500;
    const ratio = Math.min(1, cap / cells.length);
    for (let i = 0; i < cells.length; i++) {
      if (ratio < 1 && Math.floor((i + 1) * ratio) === Math.floor(i * ratio)) continue;
      const c = cells[i];
      const random = Math.random();
      dustParticles.push({
        x: c.x,
        y: c.y,
        delay: 1.2 * (1 - (c.x - minX) / Math.max(1, maxX - minX)) + random * 0.65,
        vx: (22 + random * 67) * dpr,
        vy: (-12 - Math.random() * 36) * dpr,
        phase: Math.random() * Math.PI * 2,
        r: (0.72 + Math.random() * 1.05) * dpr,
        palette: random < 0.42 ? 0 : random < 0.72 ? 1 : 2,
        weight: 0.5 + random * 0.9,
      });
    }
    dustStart = Infinity;
    dustLast = time;
    titleEl.style.opacity = '0';
    section.dataset.dust = 'organized';
  }
  function drawOrganized() {
    dustCtx.clearRect(0, 0, width, height);
    if (!dustParticles.length) return;
    const sx = width / dustSize[0];
    const sy = height / dustSize[1];
    const colors = ['255,193,104', '255,244,213', '184,154,255'];
    dustCtx.save();
    dustCtx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < dustParticles.length; i++) {
      const p = dustParticles[i];
      const x = p.x * sx;
      const y = p.y * sy;
      const twinkle = paused ? 0.92 : 0.72 + 0.28 * Math.sin(time * 1.8 + p.phase);
      const r = Math.max(0.65 * dpr, p.r * 0.65);
      dustCtx.fillStyle = 'rgba(' + colors[p.palette] + ',' + twinkle * 0.9 + ')';
      dustCtx.beginPath();
      dustCtx.arc(x, y, r, 0, Math.PI * 2);
      dustCtx.fill();
      if (i % 11 === 0) {
        dustCtx.fillStyle = 'rgba(' + colors[p.palette] + ',' + twinkle * 0.11 + ')';
        dustCtx.beginPath();
        dustCtx.arc(x, y, r * 3.1, 0, Math.PI * 2);
        dustCtx.fill();
      }
    }
    dustCtx.restore();
  }
  function renderDust() {
    if (activeWorld()) return;
    if (dustStart === Infinity && !dustParticles.length) {
      dustCtx.clearRect(0, 0, width, height);
      return;
    }
    if (transition) {
      drawOrganized();
      return;
    }
    if (dustStart === Infinity) {
      if (!paused && time >= dustAt) {
        dustAt = Infinity;
        dustStart = time;
        dustLast = time;
        section.dataset.dust = 'active';
      } else {
        drawOrganized();
        return;
      }
    }
    const elapsed = Math.max(0, time - dustStart);
    const dt = Math.min(0.05, Math.max(0, time - dustLast));
    dustLast = time;
    titleEl.style.opacity = '0';
    if (elapsed >= 10) {
      dustParticles = [];
      dustCtx.clearRect(0, 0, width, height);
      return;
    }
    if (dt <= 0) return;
    const sx = width / dustSize[0];
    const sy = height / dustSize[1];
    const dw = dustSize[0];
    const dh = dustSize[1];
    const dprL = dpr;
    dustCtx.save();
    dustCtx.globalCompositeOperation = 'destination-out';
    const dustRetention = clamp(0.9 + (trail - 50) * 0.001, 0.7, 0.985);
    dustCtx.fillStyle = 'rgba(0,0,0,' + (1 - Math.pow(dustRetention, dt * 60)) + ')';
    dustCtx.fillRect(0, 0, width, height);
    dustCtx.globalCompositeOperation = 'lighter';
    const hues = ['255,193,104', '255,244,213', '167,139,255'];
    const bins = Array.from({ length: 12 }, () => []);
    for (const p of dustParticles) {
      const age = elapsed - p.delay;
      if (age < 0) {
        dustCtx.fillStyle = 'rgba(' + hues[p.palette] + ',.86)';
        dustCtx.beginPath();
        dustCtx.arc(p.x * sx, p.y * sy, Math.max(0.65 * dpr, p.r * 0.65), 0, Math.PI * 2);
        dustCtx.fill();
        continue;
      }
      const fade = Math.max(0, 1 - age / 8.2) * Math.min(1, elapsed / 0.8);
      if (fade <= 0) continue;
      const oldX = p.x;
      const oldY = p.y;
      const cx = dw * (0.69 + 0.1 * Math.sin(elapsed * 0.35));
      const cy = dh * (0.37 + 0.15 * Math.sin(elapsed * 0.53));
      const dx = cx - p.x;
      const dy = cy - p.y;
      const dist = Math.hypot(dx, dy) + 1;
      const force = 44 * dprL / (1 + dist / (dh * 0.25));
      const curl = 1.05 + Math.sin(p.phase) * 0.32;
      const turbulence = Math.sin(p.y / dh * 19 + elapsed * 1.2 + p.phase);
      p.vx += (26 * dprL + dx / dist * force - dy / dist * force * curl + turbulence * 12 * dprL) * dt;
      p.vy += (-10 * dprL + dy / dist * force + dx / dist * force * curl + Math.cos(p.x / dw * 14 + elapsed + p.phase) * 10 * dprL) * dt;
      const damp = Math.pow(0.996, dt * 60);
      p.vx *= damp;
      p.vy *= damp;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      const flicker = 0.74 + 0.26 * Math.sin(elapsed * 5 + p.phase);
      const level = Math.max(0, Math.min(3, Math.floor(fade * flicker * 4)));
      bins[p.palette * 4 + level].push([oldX * sx, oldY * sy, p.x * sx, p.y * sy, p.r, fade, p.phase]);
    }
    for (let b = 0; b < bins.length; b++) {
      const list = bins[b];
      if (!list.length) continue;
      const c = hues[Math.floor(b / 4)];
      const alpha = 0.13 + (b % 4) * 0.19;
      dustCtx.beginPath();
      for (const p of list) {
        dustCtx.moveTo(p[0], p[1]);
        dustCtx.lineTo(p[2], p[3]);
      }
      dustCtx.strokeStyle = 'rgba(' + c + ',' + alpha * 0.16 + ')';
      dustCtx.lineWidth = 5.2 * dpr;
      dustCtx.lineCap = 'round';
      dustCtx.stroke();
      dustCtx.strokeStyle = 'rgba(' + c + ',' + alpha + ')';
      dustCtx.lineWidth = 1.15 * dpr;
      dustCtx.stroke();
      dustCtx.fillStyle = 'rgba(' + c + ',' + alpha * 0.86 + ')';
      for (let i = 0; i < list.length; i += 3) {
        const p = list[i];
        dustCtx.fillRect(p[2], p[3], p[4] * 1.1, p[4] * 1.1);
      }
      if (list.length > 3) {
        dustCtx.fillStyle = 'rgba(255,249,226,' + alpha * 0.7 + ')';
        for (let i = 0; i < list.length; i += 19) {
          const p = list[i];
          if (Math.sin(elapsed * 6 + p[6]) > 0.45) {
            dustCtx.fillRect(p[2] - 2.5 * dpr, p[3], 5 * dpr, 0.7 * dpr);
            dustCtx.fillRect(p[2], p[3] - 2.5 * dpr, 0.7 * dpr, 5 * dpr);
          }
        }
      }
    }
    dustCtx.restore();
  }

  // -------------------------------------------------------------------------
  // Transition cover (canvas effects, source `drawCover`/`drawEnhancedCover`).
  // -------------------------------------------------------------------------
  function drawEnhancedCover(p, m) {
    const s = Math.sin(Math.PI * p);
    const cx = width / 2;
    const cy = height / 2;
    coverCtx.save();
    coverCtx.globalCompositeOperation = 'source-over';
    const shade = coverCtx.createRadialGradient(cx, cy, 0, cx, cy, Math.hypot(width, height) * 0.48);
    shade.addColorStop(0, 'rgba(4,3,13,' + s * 0.24 + ')');
    shade.addColorStop(1, 'rgba(5,3,12,' + s * 0.74 + ')');
    coverCtx.fillStyle = shade;
    coverCtx.fillRect(0, 0, width, height);
    coverCtx.globalCompositeOperation = 'lighter';
    if (m === 7) {
      const glow = coverCtx.createRadialGradient(cx, cy, 0, cx, cy, height * 0.62);
      glow.addColorStop(0, 'rgba(242,169,59,' + s * 0.15 + ')');
      glow.addColorStop(1, 'rgba(185,160,245,0)');
      coverCtx.fillStyle = glow;
      coverCtx.fillRect(0, 0, width, height);
    } else if (m === 8) {
      coverCtx.translate(cx, cy);
      const radius = Math.max(2 * dpr, height * (0.49 - 0.44 * s));
      for (let i = 0; i < 24; i++) {
        const a = i * TWO_PI / 24;
        coverCtx.beginPath();
        for (let k = 0; k < 28; k++) {
          const u = k / 27;
          const r = radius + u * u * Math.hypot(width, height) * 0.6;
          const theta = a + u * 2.8 + s * 3.5;
          const x = Math.cos(theta) * r;
          const y = Math.sin(theta) * r * 0.77;
          if (k) coverCtx.lineTo(x, y);
          else coverCtx.moveTo(x, y);
        }
        coverCtx.strokeStyle = 'rgba(' + C[i % 4] + ',' + s * 0.14 + ')';
        coverCtx.lineWidth = 13 * dpr;
        coverCtx.stroke();
        coverCtx.strokeStyle = 'rgba(' + C[i % 4] + ',' + s * 0.65 + ')';
        coverCtx.lineWidth = 1.4 * dpr;
        coverCtx.stroke();
      }
      coverCtx.beginPath();
      coverCtx.ellipse(0, 0, radius, radius * 0.77, 0, 0, TWO_PI);
      coverCtx.strokeStyle = 'rgba(255,223,174,' + s * 0.95 + ')';
      coverCtx.lineWidth = 2.5 * dpr;
      coverCtx.shadowBlur = 28 * dpr;
      coverCtx.shadowColor = '#dca3ff';
      coverCtx.stroke();
      coverCtx.shadowBlur = 0;
      coverCtx.globalCompositeOperation = 'source-over';
      coverCtx.fillStyle = 'rgba(4,2,10,' + s * 0.96 + ')';
      coverCtx.fill();
    } else if (m === 9) {
      for (let i = 0; i < 18; i++) {
        coverCtx.beginPath();
        for (let x = 0; x <= width; x += Math.max(5, 9 * dpr)) {
          const u = x / width;
          const y = cy + Math.sin(u * 7 - p * 7 + i * 0.22) * height * 0.15 + Math.sin(u * 14 + i * 0.41 + p * 2) * height * 0.055 + (i - 9) * height * 0.025;
          if (x) coverCtx.lineTo(x, y);
          else coverCtx.moveTo(x, y);
        }
        coverCtx.strokeStyle = 'rgba(' + C[i % 4] + ',' + s * 0.055 + ')';
        coverCtx.lineWidth = (12 + i % 5 * 4) * dpr;
        coverCtx.stroke();
        coverCtx.strokeStyle = 'rgba(' + C[i % 4] + ',' + s * 0.52 + ')';
        coverCtx.lineWidth = 1.3 * dpr;
        coverCtx.stroke();
      }
    } else if (m === 10) {
      if (Math.abs(p - fractalCoverTime) > 0.055 || p === 0 || p === 1 || paused) {
        fractalCoverTime = p;
        renderFractal(p * 85, true);
      }
      coverCtx.globalCompositeOperation = 'screen';
      coverCtx.globalAlpha = s * 0.85;
      coverCtx.drawImage(fractal, 0, 0, width, height);
      coverCtx.globalAlpha = 1;
      coverCtx.translate(cx, cy);
      const scale = 0.24 + s * 1.65;
      for (let i = 0; i < 9; i++) {
        const r = (0.1 + i * 0.07) * height * scale;
        coverCtx.beginPath();
        for (let j = 0; j < 6; j++) {
          const a = j * TWO_PI / 6 + i * 0.13 + s * 1.4;
          const x = Math.cos(a) * r;
          const y = Math.sin(a) * r;
          if (j) coverCtx.lineTo(x, y);
          else coverCtx.moveTo(x, y);
        }
        coverCtx.closePath();
        coverCtx.strokeStyle = 'rgba(' + C[i % 4] + ',' + s * 0.33 + ')';
        coverCtx.lineWidth = 1.2 * dpr;
        coverCtx.stroke();
      }
    }
    coverCtx.restore();
  }

  function drawGravityBurst(p) {
    const b = transition?.burst;
    if (!b) return;
    coverCtx.clearRect(0, 0, width, height);
    coverCtx.save();
    coverCtx.globalCompositeOperation = 'lighter';
    const groups = [[], [], []];
    const spread = p * p * (2.6 - 0.7 * p);
    const momentum = Math.sin(p * Math.PI / 2);
    const old = Math.max(0, p - 0.035);
    const oldSpread = old * old * (2.6 - 0.7 * old);
    const oldMomentum = Math.sin(old * Math.PI / 2);
    for (const a of b.swarm) {
      const swirl = a.twist * Math.sin(p * Math.PI) * 2;
      const prior = a.twist * Math.sin(old * Math.PI) * 2;
      const x = (a.x + a.dx * spread - a.dy * swirl + a.vx * momentum) * width;
      const y = (a.y + a.dy * spread + a.dx * swirl + a.vy * momentum) * height;
      const px = (a.x + a.dx * oldSpread - a.dy * prior + a.vx * oldMomentum) * width;
      const py = (a.y + a.dy * oldSpread + a.dx * prior + a.vy * oldMomentum) * height;
      groups[a.group].push([px, py, x, y]);
    }
    const colors = ['255,213,136', '205,172,255', '147,206,255'];
    const fade = p > 0.72 ? Math.max(0, (1 - p) / 0.28) : 1;
    for (let k = 0; k < 3; k++) {
      coverCtx.beginPath();
      for (const a of groups[k]) {
        coverCtx.moveTo(a[0], a[1]);
        coverCtx.lineTo(a[2], a[3]);
      }
      coverCtx.strokeStyle = 'rgba(' + colors[k] + ',' + fade * 0.2 + ')';
      coverCtx.lineWidth = 4 * dpr;
      coverCtx.stroke();
      coverCtx.strokeStyle = 'rgba(' + colors[k] + ',' + fade * 0.8 + ')';
      coverCtx.lineWidth = 1.1 * dpr;
      coverCtx.stroke();
    }
    coverCtx.restore();
  }

  function drawCover(p) {
    if (!transition) return;
    if (transition.mode !== 6 || activeWorld()) coverCtx.clearRect(0, 0, width, height);
    const m = transition.mode;
    const strength = Math.sin(Math.PI * p);
    const phase = p < 0.5 ? p * 2 : (1 - p) * 2;
    if (m === 6) {
      if (transition.burst) {
        drawGravityBurst(p);
      } else {
        drawEnhancedCover(p, 7);
      }
      return;
    }
    if (m >= 7) {
      drawEnhancedCover(p, m);
      return;
    }
    if (m === 0) {
      const r = 25 * dpr;
      const hw = Math.sqrt(3) * r;
      for (let row = -1; row < height / (r * 1.5) + 1; row++) {
        for (let col = -1; col < width / hw + 1; col++) {
          const x = col * hw + (row % 2 ? hw / 2 : 0);
          const y = row * r * 1.5;
          const delay = (Math.sin(row * 12.9898 + col * 78.233) * 43758.5453) % 1;
          const v = Math.max(0, Math.min(1, phase * 1.65 - Math.abs(delay) * 0.65));
          if (v <= 0) continue;
          coverCtx.beginPath();
          for (let k = 0; k < 6; k++) {
            const a = (k * 60 - 90) * Math.PI / 180;
            const xx = x + Math.cos(a) * r * v;
            const yy = y + Math.sin(a) * r * v;
            if (k) coverCtx.lineTo(xx, yy);
            else coverCtx.moveTo(xx, yy);
          }
          coverCtx.closePath();
          coverCtx.fillStyle = 'rgba(20,11,7,' + Math.min(1, v * 1.25) + ')';
          coverCtx.fill();
          coverCtx.strokeStyle = 'rgba(255,194,91,' + Math.sin(v * Math.PI) * 0.85 + ')';
          coverCtx.lineWidth = 2 * dpr;
          coverCtx.stroke();
        }
      }
    } else if (m === 1) {
      const max = Math.hypot(width, height) * 0.55;
      const r = max * (1 - phase);
      coverCtx.fillStyle = '#100b15';
      coverCtx.beginPath();
      coverCtx.rect(0, 0, width, height);
      coverCtx.arc(width / 2, height / 2, Math.max(0, r), 0, 6.283, true);
      coverCtx.fill('evenodd');
      coverCtx.strokeStyle = 'rgba(208,160,255,' + strength + ')';
      coverCtx.shadowBlur = 34 * dpr;
      coverCtx.shadowColor = '#b9a0f5';
      coverCtx.beginPath();
      coverCtx.arc(width / 2, height / 2, Math.max(0, r), 0, 6.283);
      coverCtx.stroke();
      coverCtx.shadowBlur = 0;
    } else if (m === 2) {
      const g = coverCtx.createLinearGradient(0, 0, width, height);
      g.addColorStop(0, 'rgba(255,195,113,' + strength * 0.28 + ')');
      g.addColorStop(0.5, 'rgba(10,7,20,' + strength * 0.85 + ')');
      g.addColorStop(1, 'rgba(175,125,255,' + strength * 0.28 + ')');
      coverCtx.fillStyle = g;
      coverCtx.fillRect(0, 0, width, height);
    } else if (m === 3) {
      const x = (p * 1.9 - 0.45) * width;
      const g = coverCtx.createLinearGradient(x - width * 0.35, 0, x + width * 0.35, height);
      g.addColorStop(0, 'transparent');
      g.addColorStop(0.38, '#1c0f25e8');
      g.addColorStop(0.5, '#ffd27acc');
      g.addColorStop(0.62, '#8a5ceacc');
      g.addColorStop(1, 'transparent');
      coverCtx.fillStyle = g;
      coverCtx.fillRect(0, 0, width, height);
    } else if (m === 4) {
      coverCtx.fillStyle = 'rgba(8,5,14,' + strength * 0.65 + ')';
      coverCtx.fillRect(0, 0, width, height);
      for (let i = 0; i < 150; i++) {
        const a = i * 2.39996;
        const r = Math.sqrt(i / 150) * Math.hypot(width, height) * 0.54;
        const x = width / 2 + Math.cos(a + time * 0.1) * r * (0.2 + strength * 0.8);
        const y = height / 2 + Math.sin(a + time * 0.1) * r * (0.2 + strength * 0.8);
        coverCtx.fillStyle = 'rgba(255,208,130,' + strength * (0.3 + 0.7 * (i % 5) / 5) + ')';
        coverCtx.beginPath();
        coverCtx.arc(x, y, (1 + i % 3) * dpr, 0, 6.283);
        coverCtx.fill();
      }
    } else {
      coverCtx.fillStyle = 'rgba(6,4,12,' + strength * 0.82 + ')';
      coverCtx.fillRect(0, 0, width, height);
    }
  }

  // -------------------------------------------------------------------------
  // Scene state and transitions.
  // -------------------------------------------------------------------------
  function artField() {
    return sceneIdProp === 'lab-gravity-burst' ? 'gravity' : 'none';
  }

  function beginTransition(nextWorld, nextTitle, options = {}) {
    const gravityExit = options.forceGravityBurst === true || (artField() === 'gravity' && nextWorld !== null);
    const mode = gravityExit ? 6 : clamp(transitionStyle, 0, TRANSITION_STYLES.length - 1);
    const fromWorld = options.fromWorld !== undefined
      ? options.fromWorld
      : (activeWorld() ? currentWorldField() : null);
    let burst = options.burst ?? null;
    if (mode === 6 && burst === null && !activeWorld()) burst = snapshotBurst();
    clearDust(false);
    coverCtx.clearRect(0, 0, width, height);
    transition = {
      dur: Math.max(1, transitionDurationMs),
      elapsed: 0,
      fromWorld,
      toWorld: nextWorld,
      fromTitle: title,
      toTitle: nextTitle ?? title,
      mode,
      swapped: false,
      progress: 0,
      burst,
    };
    if (section.dataset) section.dataset.transitioning = 'true';
    syncTitleVisibility();
  }

  function setProgress(p, seek = false) {
    if (!transition) return;
    transition.progress = clamp(p, 0, 1);
    transition.elapsed = transition.progress * transition.dur;
    const desired = p >= 0.5;
    if (desired !== transition.swapped) {
      transition.swapped = desired;
      if (desired) {
        if (transition.toWorld) {
          worldField = transition.toWorld;
          if (worldField === 'glyph' && glyphLeave) worldAt = time;
        }
        title = transition.toTitle ?? title;
        setDatasetWorld();
        syncTitleVisibility();
      }
    }
    if (seek && activeWorld()) renderUniverse(0, true);
    drawCover(transition.progress);
  }

  function finish() {
    transition = null;
    coverCtx.clearRect(0, 0, width, height);
    titleEl.style.opacity = '';
    delete section.dataset.transitioning;
    setDatasetWorld();
    syncTitleVisibility();
  }

  // -------------------------------------------------------------------------
  // Resize / frame loop.
  // -------------------------------------------------------------------------
  function resize() {
    if (destroyed) return;
    const rectW = Number(frameEl.clientWidth) || DEFAULT_WIDTH;
    const rectH = Number(frameEl.clientHeight) || DEFAULT_HEIGHT;
    const desiredDpr = Number(win?.devicePixelRatio) || 1;
    dpr = clamp(desiredDpr, 1, MAX_DPR);
    width = Math.max(1, Math.round(rectW * dpr));
    height = Math.max(1, Math.round(rectH * dpr));
    for (const cv of [chem, atmosphere, art, bio, universe, horizon, dust, cover]) {
      if (cv.width !== width) cv.width = width;
      if (cv.height !== height) cv.height = height;
    }
    atmosphereTick = -100;
    bioTick = -100;
    renderChem();
    if (!transition) {
      if (activeWorld()) renderUniverse(0, !worldInitialized || paused);
      else {
        renderArt(0);
        if (dustParticles.length) drawOrganized();
        else renderDust();
      }
    } else {
      drawCover(transition.progress);
    }
  }

  function onWindowResize() {
    if (destroyed || suspended) return;
    if (doc.hidden === true) return;
    resize();
  }

  function attachResizeHandling() {
    if (destroyed) return;
    if (typeof win?.ResizeObserver === 'function') {
      resizeObserver = new win.ResizeObserver(() => {
        if (destroyed || suspended) return;
        if (doc.hidden === true) return;
        resize();
      });
      resizeObserver.observe?.(frameEl);
    } else if (typeof win?.addEventListener === 'function') {
      win.addEventListener('resize', onWindowResize);
      windowResizeBound = true;
    }
  }

  function frame(now) {
    if (destroyed) return;
    rafId = win?.requestAnimationFrame
      ? win.requestAnimationFrame(frame)
      : globalThis.requestAnimationFrame(frame);
    if (black) {
      lastNow = now;
      return;
    }
    const raw = Math.min(0.1, Math.max(0, (now - lastNow) / 1000 || 0.016));
    lastNow = now;
    if (paused || suspended || reducedMotion) {
      telemetry.staticFrames += 1;
      return;
    }
    frameTimeMs = frameTimeMs > 0 ? frameTimeMs + (raw * 1000 - frameTimeMs) * 0.15 : raw * 1000;
    measuredFps = frameTimeMs > 0 ? 1000 / frameTimeMs : 0;
    telemetry.frames += 1;
    tweenControls(raw);
    adaptive(raw);
    const dt = Math.min(0.06, raw) * speed;
    time += dt;
    if (growthRemaining > 0 && time >= growthNext) {
      plantGrowth();
      growthRemaining--;
      growthNext = time + 2.4;
    }
    for (let i = 0; i < 4; i++) chemParams[i] += (chemTarget[i] - chemParams[i]) * Math.min(1, dt * 0.8);
    for (let i = 0; i < 3; i++) hue[i] += (targetHue[i] - hue[i]) * Math.min(1, dt * 1.5);
    chemBudget = Math.min(12, chemBudget + dt * 360);
    while (chemBudget >= 1) {
      stepChem();
      chemBudget--;
    }
    renderChem();
    if (transition) {
      const p = Math.min(1, transition.progress + raw * 1000 / transition.dur);
      setProgress(p);
      if (p >= 1) {
        finish();
        telemetry.transitionCompletions += 1;
      }
    }
    if (activeWorld()) renderUniverse(dt);
    else {
      renderArt(dt);
      if (!transition) renderDust();
    }
  }

  // -------------------------------------------------------------------------
  // Public API (mirrors LivingSceneInstance).
  // -------------------------------------------------------------------------
  function update(newBlock, newCtx = {}) {
    if (destroyed) return;
    const p = newBlock?.props ?? {};
    const pp = (typeof p.params === 'object' && p.params !== null ? p.params : {});
    const upKnob = (topKey, paramKey = topKey) => (topKey in p ? p[topKey] : pp[paramKey]);
    const prevSceneId = sceneIdProp;
    const newSceneId = typeof p.sceneId === 'string' ? p.sceneId : prevSceneId;
    const sceneChanged = newSceneId !== prevSceneId;
    const prevWorld = worldField;
    const prevActive = activeWorld();
    const prevArt = artField();
    const hadTransition = transition !== null;
    const runningFrom = transition ? (transition.fromWorld ?? null) : null;
    const runningTarget = transition ? (transition.toWorld ?? null) : null;
    const runningEffective = transition
      ? (transition.progress < 0.5 ? runningFrom : runningTarget)
      : (prevActive ? prevWorld : null);
    const leavingGravity = prevSceneId === 'lab-gravity-burst' && newSceneId !== 'lab-gravity-burst';
    // Snapshot while the gravity N-body state is still intact; the transition
    // itself starts only after the complete incoming configuration is applied.
    const gravityBurst = leavingGravity ? snapshotBurst() : null;

    // 1. Resolve the complete incoming scene configuration before touching any
    // transition state, so a new transition uses the incoming style, duration,
    // title and destination rather than the previous scene's values.
    sceneIdProp = newSceneId;
    if (newSceneId) section.dataset.sceneId = newSceneId;
    // Gravity-burst is art mode; the other lab scenes are continuity (universe) mode.
    const cont = upKnob('continuity');
    continuity = typeof cont === 'boolean' ? cont : newSceneId !== 'lab-gravity-burst';

    const nextTitle = upKnob('title') ?? upKnob('phrase');
    if (typeof nextTitle === 'string' && nextTitle !== title) {
      title = nextTitle;
      titleEl.textContent = title;
    }

    const d = upKnob('density');
    if (typeof d === 'number') densityTarget = clamp(d, 0, 100);
    const at = upKnob('atmo');
    if (typeof at === 'number') atmoTarget = clamp(at, 0, 100);
    const sp = upKnob('speed');
    if (typeof sp === 'number') speedTarget = clamp(sp, 0.15, 2);
    const fr = upKnob('frequency');
    if (typeof fr === 'number') frequencyTarget = clamp(fr, 40, 360);
    const lum = upKnob('luminosity');
    if (typeof lum === 'number') luminosityTarget = clamp(lum, 0, 100);
    const tl = upKnob('trail');
    if (typeof tl === 'number') trailTarget = clamp(tl, 0, 100);
    const q = upKnob('quality');
    if (typeof q === 'string') quality = q;
    const spec = upKnob('spectrum');
    if (typeof spec === 'string' && PALETTE[spec]) setHue(spec);
    const pre = diffusionPresetOf(p, pp);
    if (pre) setPreset(pre);
    const tr = upKnob('transition');
    if (tr?.style) transitionStyle = transitionIndex(tr.style);
    if (typeof tr?.durationMs === 'number') transitionDurationMs = tr.durationMs;

    suspended = newCtx.suspended === true;
    reducedMotion = newCtx.reducedMotion === true;
    if (reducedMotion) paused = true;

    // 2. Resolve the incoming governing field. Entering lab-particle-text always
    // selects the glyph field and restarts its scene-relative timing so
    // formation and dispersal run from the moment the finale arrives.
    const nextWorld = upKnob('world');
    let desiredWorld = typeof nextWorld === 'string' && hasLivingLabWorldField(nextWorld) ? nextWorld : null;
    const enteringParticleText = newSceneId === 'lab-particle-text' && prevSceneId !== 'lab-particle-text';
    if (newSceneId === 'lab-particle-text') {
      continuity = true;
      glyphLeave = true;
      desiredWorld = 'glyph';
      if (enteringParticleText || worldField !== 'glyph') {
        worldField = 'glyph';
        worldAt = time;
      }
    } else {
      glyphLeave = false;
    }

    const nowActive = activeWorld();
    const targetWorld = nowActive ? (desiredWorld ?? worldField) : null;
    const incomingArt = artField();
    const modeSwitched = prevActive !== nowActive;
    if (modeSwitched) {
      clearInactiveLayers(nowActive);
    } else if (sceneChanged && !nowActive && prevArt !== incomingArt) {
      artCtx.clearRect(0, 0, width, height);
      if (bioLast) {
        bioCtx.clearRect(0, 0, width, height);
        bioLast = '';
      }
      renderedParticles = 0;
    }

    // 3. Start or replace the intended transition only after the full incoming
    // scene configuration (including its transition style and duration) is
    // applied. Rapid scene changes cancel the stale cover and start a fresh
    // transition from the currently visible field while preserving particles.
    const fieldChanged = nowActive ? targetWorld !== prevWorld : modeSwitched || prevArt !== incomingArt;
    const shouldTransition = sceneChanged || modeSwitched || fieldChanged;
    if (hadTransition) {
      const sameTarget = !leavingGravity && targetWorld === runningTarget && !sceneChanged && !modeSwitched;
      if (!sameTarget) {
        transition = null;
        if (coverCtx.clearRect) coverCtx.clearRect(0, 0, width, height);
        delete section.dataset.transitioning;
        if (leavingGravity) {
          beginTransition(targetWorld, title, {
            forceGravityBurst: true,
            fromWorld: prevActive ? prevWorld : null,
            burst: gravityBurst,
          });
        } else if (shouldTransition) {
          beginTransition(targetWorld, title, {
            fromWorld: runningEffective ?? (prevActive ? prevWorld : null),
          });
        }
      }
    } else if (leavingGravity) {
      beginTransition(targetWorld, title, {
        forceGravityBurst: true,
        fromWorld: prevActive ? prevWorld : null,
        burst: gravityBurst,
      });
    } else if (shouldTransition) {
      beginTransition(targetWorld, title, { fromWorld: prevActive ? prevWorld : null });
    }

    if (!transition && nowActive && desiredWorld && worldField !== desiredWorld) worldField = desiredWorld;
    setDatasetWorld();
    syncTitleVisibility();
    if (paused || reducedMotion) {
      snapControls();
      if (nowActive) renderUniverse(0, true);
      else renderArt(0);
    }
    syncChrome();
    updateStatus();
  }

  function setHue(p) {
    spectrum = p;
    targetHue = PALETTE[p].slice();
  }
  function setPreset(p) {
    preset = p;
    chemTarget = PRESETS[p].slice();
  }

  function syncChrome() {
    titleEl.textContent = title || worldLabel(worldField);
    section.dataset.aspectRatio = props.aspectRatio ?? '16:9';
    const captionBits = [];
    if (typeof props.caption === 'string') captionBits.push(props.caption);
    captionBits.push('Authentic Eli Effects Lab renderer (mission 023)');
    captionEl.textContent = captionBits.join(' · ');
  }

  function updateStatus() {
    if (reducedMotion) {
      statusEl.textContent = 'Reduced motion still';
      section.dataset.sceneState = 'static';
    } else if (suspended) {
      statusEl.textContent = 'Suspended';
      section.dataset.sceneState = 'paused';
    } else if (paused) {
      statusEl.textContent = 'Paused hold';
      section.dataset.sceneState = 'paused';
    } else {
      statusEl.textContent = worldLabel(worldField) + ' · ' + qualityCount + ' particles';
      section.dataset.sceneState = 'ready';
    }
  }

  function worldLabel(field) {
    const labels = {
      stars: 'Spiral stars', orbit: 'Orbital field', blackhole: 'Black hole / accretion',
      growth: 'Branching emergence', waves: 'Interference field', em: 'Electromagnetic wave',
      network: 'Neighbour connections', mycelium: 'Mycelial networks', membrane: 'Living membranes',
      microbes: 'Microbial world', glyph: 'Particle typography', fluid: 'Liquid currents',
      cymatics: 'Cymatics / vibrating plate', fractal: 'Fractal descent', aurora: 'Aurora atmosphere',
    };
    return labels[field] || 'Effects Lab';
  }

  function setFocused(nextFocused) {
    focused = nextFocused === true;
    if (section.dataset) section.dataset.focused = focused ? 'true' : 'false';
    if (focusTimer !== null) {
      clearTimeout(focusTimer);
      focusTimer = null;
    }
    if (destroyed) return;
    focusTimer = setTimeout(() => {
      focusTimer = null;
      if (destroyed || suspended) return;
      resize();
    }, 20);
    if (focusTimer && typeof focusTimer.unref === 'function') focusTimer.unref();
  }
  function pause() {
    paused = true;
    updateStatus();
  }
  function resume(c = {}) {
    reducedMotion = c.reducedMotion === true;
    suspended = c.suspended === true;
    paused = reducedMotion;
    if (!paused && !suspended) lastNow = globalThis.performance?.now?.() ?? Date.now();
    updateStatus();
  }
  function step(deltaSeconds = 0.016) {
    if (paused || suspended || black) return;
    const raw = Math.min(0.06, Math.max(0, deltaSeconds));
    if (raw > 0) {
      frameTimeMs = frameTimeMs > 0 ? frameTimeMs + (raw * 1000 - frameTimeMs) * 0.15 : raw * 1000;
      measuredFps = frameTimeMs > 0 ? 1000 / frameTimeMs : 0;
    }
    tweenControls(raw);
    const dt = raw * speed;
    time += dt;
    renderChem();
    if (transition) {
      const p = Math.min(1, transition.progress + deltaSeconds * 1000 / transition.dur);
      setProgress(p);
      if (p >= 1) {
        finish();
        telemetry.transitionCompletions += 1;
      }
    }
    if (activeWorld()) renderUniverse(dt, false);
    else {
      renderArt(dt);
      if (!transition) renderDust();
    }
  }
  function replay() {
    worldInitialized = false;
    initWorld();
    renderUniverse(0, true);
  }
  function replayTransition() {
    if (destroyed) return;
    if (transition) {
      const from = transition.fromWorld ?? null;
      const to = transition.toWorld ?? null;
      const mode = transition.mode;
      const dur = transition.dur;
      transition = null;
      if (coverCtx.clearRect) coverCtx.clearRect(0, 0, width, height);
      delete section.dataset.transitioning;
      const savedStyle = transitionStyle;
      const savedDuration = transitionDurationMs;
      transitionStyle = mode;
      transitionDurationMs = dur;
      beginTransition(to, title, { fromWorld: from });
      transitionStyle = savedStyle;
      transitionDurationMs = savedDuration;
      return;
    }
    const targetWorld = activeWorld() ? worldField : null;
    beginTransition(targetWorld, title, { fromWorld: activeWorld() ? worldField : null });
  }
  function reset() {
    initChem();
    for (let i = 0; i < 600; i++) stepChem();
    worldInitialized = false;
    initWorld();
    dustParticles = [];
    dustCtx.clearRect(0, 0, width, height);
    renderChem();
    renderUniverse(0, true);
  }
  function state() {
    const factor = 0.4 + (luminosity / 100) * 1.2;
    const particleBudget = quality === 'high' ? MAX : quality === 'low' ? LOW_PARTICLES : qualityCount;
    return {
      rendererVersion: RENDERER_VERSION,
      sceneId: section.dataset.sceneId,
      world: activeWorld() ? worldField : artField(),
      governingField: worldField,
      art: activeWorld() ? null : artField(),
      spectrum,
      preset,
      diffusionWeights: chemTarget.slice(),
      quality,
      particles: particleBudget,
      renderedParticles,
      fps: measuredFps,
      frameTimeMs,
      luminosity,
      trail,
      luminosityTarget,
      trailTarget,
      brightness: factor,
      controls: {
        density,
        atmo,
        speed,
        frequency,
        luminosity,
        trail,
      },
      targets: {
        density: densityTarget,
        atmo: atmoTarget,
        speed: speedTarget,
        frequency: frequencyTarget,
        luminosity: luminosityTarget,
        trail: trailTarget,
      },
      adaptiveQuality: {
        mode: quality,
        adaptive: quality === 'auto',
        reduced: adaptiveReduced,
        lowPower,
        particleBudget,
        renderedParticles,
      },
      paused,
      suspended,
      reducedMotion,
      focused,
      width,
      height,
      transition: transition
        ? {
            style: TRANSITION_STYLES[transition.mode],
            progress: transition.progress,
            fromWorld: transition.fromWorld,
            toWorld: transition.toWorld,
            durationMs: transition.dur,
          }
        : null,
    };
  }
  function positions(limit = 100) {
    const n = Math.min(limit, MAX);
    const out = [];
    for (let i = 0; i < n; i++) out.push([P[i * 4], P[i * 4 + 1], P[i * 4 + 2]]);
    return out;
  }
  function telemetryNow() {
    const particleBudget = quality === 'high' ? MAX : quality === 'low' ? LOW_PARTICLES : qualityCount;
    return {
      particles: particleBudget,
      renderedParticles,
      fps: measuredFps,
      frameTimeMs,
      adaptiveQuality: {
        mode: quality,
        adaptive: quality === 'auto',
        reduced: adaptiveReduced,
        lowPower,
        particleBudget,
      },
      particlePeak: telemetry.particlePeak,
      frames: telemetry.frames,
      staticFrames: telemetry.staticFrames,
      transitionCompletions: telemetry.transitionCompletions,
    };
  }
  function unmount() {
    if (destroyed) return;
    destroyed = true;
    if (rafId !== null) {
      try {
        (win?.cancelAnimationFrame ?? globalThis.cancelAnimationFrame)?.(rafId);
      } catch {
        /* ignore */
      }
      rafId = null;
    }
    if (focusTimer !== null) {
      clearTimeout(focusTimer);
      focusTimer = null;
    }
    if (resizeObserver) {
      try {
        resizeObserver.disconnect?.();
      } catch {
        /* ignore */
      }
      resizeObserver = null;
    }
    if (windowResizeBound) {
      win?.removeEventListener?.('resize', onWindowResize);
      windowResizeBound = false;
    }
    telemetry.unmounts += 1;
  }

  // -------------------------------------------------------------------------
  // Init.
  // -------------------------------------------------------------------------
  initChem();
  for (let i = 0; i < 600; i++) stepChem();
  if (win?.navigator) {
    const cores = Number(win.navigator.hardwareConcurrency);
    const memory = Number(win.navigator.deviceMemory);
    if ((Number.isFinite(cores) && cores > 0 && cores <= 2) || (Number.isFinite(memory) && memory > 0 && memory <= 2)) {
      lowPower = true;
      qualityCount = LOW_PARTICLES;
      adaptiveReduced = true;
      telemetry.lowPowerMounts += 1;
    }
  }
  worldAt = time;
  glyphLeave = sceneIdProp === 'lab-particle-text';
  if (sceneIdProp === 'lab-particle-text') {
    continuity = true;
    worldField = 'glyph';
  }
  applyLuminosity();
  setDatasetWorld();
  section.dataset.focused = 'false';
  syncChrome();
  syncTitleVisibility();
  resize();
  attachResizeHandling();
  updateStatus();
  telemetry.mounts += 1;
  lastNow = globalThis.performance?.now?.() ?? Date.now();
  rafId = win?.requestAnimationFrame
    ? win.requestAnimationFrame(frame)
    : globalThis.requestAnimationFrame(frame);

  return Object.freeze({
    element: section,
    rendererVersion: RENDERER_VERSION,
    sceneId: () => section.dataset.sceneId,
    update,
    setFocused,
    pause,
    resume,
    step,
    replay,
    replayTransition,
    reset,
    state,
    positions,
    telemetry: telemetryNow,
    unmount,
  });
}

// ---------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------
function el(doc, tag, className, text) {
  const n = doc.createElement(tag);
  if (className) n.className = className;
  if (typeof text === 'string') n.textContent = text;
  return n;
}

function canvasOf(doc, cls) {
  const c = doc.createElement('canvas');
  c.className = cls;
  c.setAttribute('aria-hidden', 'true');
  return c;
}

function firstWorld(v) {
  if (typeof v === 'string' && hasLivingLabWorldField(v)) return v;
  return null;
}

// The outer scene preset (block.props.preset, e.g. "spiral-stars") and the inner
// reaction-diffusion preset (block.props.params.preset, e.g. "coral") share a
// key name. Only the nested parameter (or an explicit diffusionPreset) selects
// the Gray-Scott chemistry weights.
function diffusionPresetOf(sourceProps, sourceParams) {
  const nested = sourceParams && typeof sourceParams.preset === 'string' ? sourceParams.preset : null;
  const explicit = sourceProps && typeof sourceProps.diffusionPreset === 'string' ? sourceProps.diffusionPreset : null;
  const candidate = nested ?? explicit;
  return typeof candidate === 'string' && Object.prototype.hasOwnProperty.call(PRESETS, candidate) ? candidate : null;
}

function numProp(v, fallback) {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function transitionIndex(style) {
  if (typeof style !== 'string') return 7; // living-morph default
  const i = TRANSITION_STYLES.indexOf(style);
  return i >= 0 ? i : 7;
}
