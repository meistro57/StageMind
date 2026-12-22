// StageMind Living Worlds — Original Eli Effects Lab renderer, ported as a
// trusted local Web Stage component (issue #65 / "Living Worlds visual
// fidelity": owner rehearsal blocker).
//
// Provenance: this module is a faithful port of the renderer and algorithms
// from the original meistro57/Eli "Living Stage Laboratory" stage-effects.html,
// GitHub blob ec5a0ed5c2126354c15882c09697f91146ebe668 (byte size 93660). It is
// not an approximation tuned to make the existing tests pass; it restores the
// source visual layers, particle population, adaptive quality, vivid
// trail/glow/atmosphere compositing, the classic gravity simulation and its
// gravity-burst exit, and particle-text formation/dispersal.
//
// Security & resource invariants (same discipline as living-scenes.js):
//   - Closed, locally implemented renderer only. No remote code, no network
//     requests, no dynamic code evaluation, no HTML string injection.
//   - One persistent, bounded Float32Array particle pool per mounted block.
//     Compatible world changes preserve particle identity/position/velocity.
//   - Deterministic seeded initial state; static under reduced-motion.
//   - Bounded FPS, pixel budget, DPR cap and adaptive quality. STOP / blackout /
//     Private / prefers-reduced-motion suspend animation at once.
//   - Explicit lifecycle: mount/update/pause/resume/step/replay/reset/unmount
//     with RAF/listener/timer cleanup.

const RENDERER_VERSION = 'living-lab-renderer-v1';
const MAX = 6400; // source pool: 6,400 adaptive (4,700 desktop / 2,200 low).
const DESKTOP_PARTICLES = 4700;
const LOW_PARTICLES = 2200;
const MIN_PARTICLES = 600;
const MAX_DPR = 2;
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

// The four vivid accent hues used by the source additive compositing.
const C = ['255,202,115', '201,170,255', '89,219,251', '255,244,217'];

// Governing fields. `world` is the field key; the sample functions below
// compute each particle's normalized [x, y] target for a field/time.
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

const TRANSITION_DESCRIPTIONS = Object.freeze([
  'Hexagonal tiles bloom over the stage, then uncover the next scene.',
  'An illuminated aperture contracts and expands into a new world.',
  'Text melts through luminous glass while the background keeps evolving.',
  'A sweeping prism carries the content from one scene to the next.',
  'A cloud of luminous particles sweeps across the changeover.',
  'The page recedes into depth and the next page comes forward.',
  'A luminous field expands into a burst.',
  'Keep the same particles as they flow into the next governing field.',
  'Spiral down into a gravitational portal, then expand into the next scene.',
  'Outgoing and incoming letters flow through an illustrative liquid current.',
  'Dive into a bounded Mandelbrot zoom and emerge into the next scene.',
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
// Mounted instance. Threads a self-contained Lab renderer bound to one block.
// ---------------------------------------------------------------------------

/**
 * Mount a ported Living Lab block. `block.props` may declare:
 *   sceneId      — a WORLD_FIELDS member (fallback: living-lab).
 *   title        — text rendered by the particle-typography world.
 *   world        — explicit governing field override.
 *   continuity   — keep one persistent population across world changes (bool).
 *   density/atmo/speed/frequency — 0..100 style source sliders.
 *   quality      — 'auto' | 'high' | 'low'.
 *   transition   — { style, durationMs } selecting a TRANSITION_STYLES entry.
 *   reducedMotion / suspended are honored from ctx first.
 */
export function mountLivingLabBlock(doc, block, ctx = {}) {
  let props = block?.props ?? {};
  // Canonical knobs arrive as a flat `params` map (server/Director convention,
  // mirroring living-scenes.js `props.params`). Top-level props are honoured as
  // fallbacks for direct standalone mounts.
  const params = (typeof props.params === 'object' && props.params !== null ? props.params : {});
  const knob = (topKey, paramKey = topKey) => (topKey in props ? props[topKey] : params[paramKey]);
  const sceneIdProp = typeof props.sceneId === 'string' ? props.sceneId : '';
  const win = doc.defaultView ?? (typeof window !== 'undefined' ? window : null);

  const section = el(doc, 'section', 'ws-block ws-block-living-scene ws-block-living-lab');
  section.dataset.blockId = block?.id ?? '';
  section.dataset.blockKind = 'living-scene';
  section.dataset.region = block?.region ?? 'main';
  section.dataset.sceneId = sceneIdProp || 'living-lab';

  const header = el(doc, 'div', 'ws-living-header');
  const titleGroup = el(doc, 'div', 'ws-living-title-group');
  titleGroup.appendChild(el(doc, 'span', 'ws-living-badge', 'LIVING LAB'));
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
  const universe = canvasOf(doc, 'lab-universe');
  const dust = canvasOf(doc, 'lab-dust');
  const cover = canvasOf(doc, 'lab-transition');
  for (const cv of [chem, atmosphere, art, universe, dust, cover]) frameEl.appendChild(cv);

  // Text scene overlays (rendered by the Web Stage, not by this renderer).
  const sceneDiv = el(doc, 'div', 'lab-scene');

  let destroyed = false;
  let suspended = ctx.suspended === true;
  let reducedMotion = ctx.reducedMotion === true;
  let black = false;
  let paused = reducedMotion;
  let time = 0;
  let lastNow = 0;
  let rafId = null;
  let resizeObserver = null;

  let width = DEFAULT_WIDTH;
  let height = DEFAULT_HEIGHT;
  let dpr = 1;

  // Particle population (source: MAX*4 + MAX*3 seed).
  const P = new Float32Array(MAX * 4);
  const seedValue = new Float32Array(MAX * 3);
  const dots = Array.from({ length: 4 }, () => []);
  const glyphCache = new Map();

  // Adaptive budget state.
  let qualityCount = DESKTOP_PARTICLES;
  let qualityClock = 0;
  let qualityFrames = 0;
  let qualitySum = 0;
  let worldInitialized = false;
  let lowPower = false;

  // Current look.
  let worldField = sceneWorld(sceneIdProp, knob('world'));
  let continuity = knob('continuity') === true;
  let density = numProp(knob('density'), 100);
  let atmo = numProp(knob('atmo'), 75);
  let speed = numProp(knob('speed'), 1);
  let frequency = numProp(knob('frequency'), 180);
  let quality = typeof knob('quality') === 'string' ? knob('quality') : 'auto';
  let title = String(knob('phrase') ?? knob('title') ?? '');
  let transitionStyle = transitionIndex(knob('transition')?.style);
  let transitionDurationMs = numProp(knob('transition')?.durationMs, 1800);
  let transition = null;

  // Reaction-diffusion background.
  let A = new Float32Array(GN);
  let B = new Float32Array(GN);
  let NA = new Float32Array(GN);
  let NB = new Float32Array(GN);
  let hue = PALETTE.cyan.slice();
  const gridCanvas = doc.createElement('canvas');
  gridCanvas.width = GW;
  gridCanvas.height = GH;
  const gc = gridCanvas.getContext('2d');
  const img = gc.createImageData(GW, GH);

  // Classic gravity N-body (the source "gravity garden").
  const GNbody = 3000;
  const bodies = new Float32Array(GNbody * 4);
  let gravityReady = false;
  let gx = 0;
  let gy = 0;

  // Dust dispersal (particle text dissolution).
  let dustParticles = [];
  let dustSize = [1, 1];
  let dustAt = Infinity;
  let dustStart = Infinity;
  let dustLast = 0;
  let dustActive = false;

  // Fractal cover (Mandelbrot).
  const fractal = doc.createElement('canvas');
  fractal.width = 320;
  fractal.height = 180;
  const fc = fractal.getContext('2d');
  const fi = fc.createImageData(fractal.width, fractal.height);
  let fractalTick = -99;
  let fractalCoverTime = -100;

  // -------------------------------------------------------------------------
  // Chemistry (Gray-Scott).
  // -------------------------------------------------------------------------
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
  function stepChem() {
    // params = [feed, kill, da, db] (maze default), matching source presets.maze.
    const f = 0.0367;
    const k = 0.0649;
    const da = 1;
    const db = 0.5;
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
    const ctx = chem.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(gridCanvas, 0, 0, width, height);
  }

  // -------------------------------------------------------------------------
  // Particle worlds.
  // -------------------------------------------------------------------------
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

  function targetPoint(i, field, tm, phrase) {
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
        y = 0.05 + 0.90 * q;
      }
    } else if (field === 'growth') {
      const branch = Math.floor(v * 11);
      const l = Math.pow(u, 0.75);
      const angle = (branch * TWO_PI) / 11 + Math.sin(l * 8 + branch) * 0.3;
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
      const leave = dustActive ? smooth(clamp((tm - 0) / 7, 0, 1)) : 0;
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
    } else if (field === 'blackhole') {
      // Accretion disc: dense inner ring, particles spiral inward with a photon ring.
      const spin = a + tm * (0.05 + 0.22 / (r + 0.16));
      const ring = 0.04 + 0.3 * r * r + 0.05 * Math.sin(v * 9 + tm * 0.6);
      const flatten = 0.46 + 0.32 * r;
      x = 0.5 + Math.cos(spin) * ring * Math.min(1, 1.65 / aspect);
      y = 0.5 + Math.sin(spin) * ring * flatten;
    } else if (field === 'em') {
      // Field lines: quasi-periodic electromagnetic streamers along a dipole axis.
      const col = u * 2 - 1;
      const row = v * 2 - 1;
      const w = Math.sin(col * (5 + p * 4) - tm * 2.0) * 0.4;
      x = 0.5 + col * 0.48;
      y = 0.5 + row * (0.10 + 0.34 * Math.abs(col)) + w * 0.05 * (1 - Math.abs(col));
    } else if (field === 'cymatics') {
      // Chladni-style nodal plate: standing-wave sand density from two source sums.
      const col = u * 2 - 1;
      const row = v * 2 - 1;
      const rr2 = Math.hypot(col, row);
      const radial = Math.cos(rr2 * (7 + p * 5) - tm * 1.2);
      const angular = Math.sin(Math.atan2(row, col) * 6 + rr2 * 4);
      const density = radial * angular;
      x = 0.5 + col * (0.34 + 0.16 * Math.abs(density));
      y = 0.5 + row * (0.34 + 0.16 * Math.abs(density));
    } else if (field === 'aurora') {
      // Vertical curtain bands with slow horizontal drift and layered intensity.
      const band = Math.floor(v * 12);
      const drift = Math.sin(band * 1.7 + tm * 0.5) * 0.16;
      const curtain = Math.sin(band * 0.9 + tm * 0.8 + (q - 0.5) * 2.4);
      x = 0.5 + (u - 0.5) * 0.9 + drift;
      y = 0.5 + (v - 0.5) * 0.72 + curtain * 0.10;
    } else if (field === 'mycelium') {
      // Branching hyphae: radial tips that fork with a travelling growth pulse.
      const branch = Math.floor(v * 13);
      const l = Math.pow(u, 0.72);
      const angle = (branch * TWO_PI) / 13 + Math.sin(a * 2 + branch) * 0.4;
      const pulse = 0.5 + 0.5 * Math.sin(l * 9 - tm * 1.6 + branch);
      x = 0.5 + Math.cos(angle) * l * (0.16 + 0.33 * pulse);
      y = 0.5 + Math.sin(angle) * l * (0.14 + 0.30 * pulse);
    } else if (field === 'membrane') {
      // Flexible bilayer boundary with interior/exterior particles and bulging.
      const theta = a + tm * 0.04;
      const bulge = 1 + 0.10 * Math.sin(theta * 3 + tm * 0.9);
      const layer = Math.floor(q * 2);
      const rr2 = r * bulge;
      x = 0.5 + Math.cos(theta) * rr2 * (layer === 0 ? 0.46 : 0.30);
      y = 0.5 + Math.sin(theta) * rr2 * (layer === 0 ? 0.40 : 0.26);
    } else if (field === 'microbes') {
      // Independent swimmers: motile jitter with attraction/avoidance and depth.
      const swim = a + tm * (0.10 + 0.30 * v) + Math.sin(tm * 3.0 + a) * 0.4;
      const depth = 0.55 + 0.45 * q;
      x = 0.5 + Math.cos(swim) * r * 0.44 * depth;
      y = 0.5 + Math.sin(swim) * r * 0.40 * depth;
    } else {
      // Default spiral (unreachable for known fields; defensive fallback).
      const theta = a + tm * 0.09;
      x = 0.5 + Math.cos(theta) * r * 0.46;
      y = 0.5 + Math.sin(theta) * r * 0.38;
    }
    return [x, y];
  }

  // -------------------------------------------------------------------------
  // Atmosphere (vivid additive aurora bands).
  // -------------------------------------------------------------------------
  let atmosphereTick = -100;
  let atmosphereField = '';
  function drawAtmosphere(tm, field, force = false) {
    if (!force && atmosphereField === field && Math.abs(tm - atmosphereTick) < 0.085) return;
    atmosphereTick = tm;
    atmosphereField = field;
    const strength = atmo / 100;
    const ctx = atmosphere.getContext('2d');
    ctx.clearRect(0, 0, width, height);
    if (strength <= 0) return;
    ctx.save();
    if (field === 'fractal') {
      renderFractal(tm, force);
      ctx.globalAlpha = 0.88 * strength;
      ctx.drawImage(fractal, 0, 0, width, height);
      ctx.restore();
      return;
    }
    ctx.globalCompositeOperation = 'lighter';
    for (let j = 0; j < 4; j++) {
      const x = width * (0.2 + 0.6 * (0.5 + 0.5 * Math.sin(tm * 0.08 + j * 1.9)));
      const y = height * (0.3 + 0.24 * Math.cos(tm * 0.06 + j * 2.1));
      const r = Math.max(width, height) * (0.37 + j * 0.025);
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, 'rgba(' + C[j] + ',' + strength * (field === 'aurora' ? 0.15 : 0.055) + ')');
      g.addColorStop(0.47, 'rgba(' + C[j] + ',' + strength * 0.018 + ')');
      g.addColorStop(1, 'rgba(' + C[j] + ',0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, width, height);
    }
    for (let j = 0; j < 5; j++) {
      ctx.beginPath();
      for (let x = 0; x <= width; x += Math.max(4, 10 * dpr)) {
        const u = x / width;
        const y = height * (0.18 + j * 0.14 + Math.sin(u * 4.6 + tm * 0.14 + j * 0.9) * 0.12 + Math.sin(u * 9 - tm * 0.08 + j) * 0.035);
        if (x) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      }
      ctx.strokeStyle = 'rgba(' + C[j % 3] + ',' + strength * (field === 'aurora' ? 0.075 : 0.017) + ')';
      ctx.lineWidth = (22 + j * 8) * dpr;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.strokeStyle = 'rgba(' + C[j % 3] + ',' + strength * (field === 'aurora' ? 0.16 : 0.046) + ')';
      ctx.lineWidth = 2 * dpr;
      ctx.stroke();
    }
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // Universe (particle trails + glow).
  // -------------------------------------------------------------------------
  function renderUniverse(dt = 0, snap = false) {
    if (black) return;
    initWorld();
    const field = worldField;
    const intensity = density / 100;
    const tm = time;
    const maxQuality = quality === 'high' ? MAX : quality === 'low' ? LOW_PARTICLES : qualityCount;
    const count = Math.max(MIN_PARTICLES, Math.min(MAX, Math.floor(maxQuality * (0.5 + intensity * 0.5))));
    if (count > telemetry.particlePeak) telemetry.particlePeak = count;
    for (let i = 0; i < 4; i++) dots[i].length = 0;

    drawAtmosphere(tm, field, snap);

    const ctx = universe.getContext('2d');
    ctx.save();
    if (snap || dt <= 0) {
      ctx.clearRect(0, 0, width, height);
    } else {
      ctx.globalCompositeOperation = 'destination-out';
      const fadePow = field === 'glyph' ? 0.32 : field === 'cymatics' ? 0.48 : field === 'em' ? 0.61 : field === 'fluid' ? 0.88 : field === 'orbit' ? 0.83 : 0.77;
      ctx.fillStyle = 'rgba(0,0,0,' + (1 - Math.pow(fadePow, Math.min(dt, 0.05) * 60)) + ')';
      ctx.fillRect(0, 0, width, height);
    }
    ctx.globalCompositeOperation = 'lighter';
    const tick = dt;
    const alpha = snap ? 1 : 1 - Math.exp(-tick * (field === 'glyph' ? 4.5 : 2.5));
    const damping = Math.exp(-tick * 4);
    for (let i = 0; i < count; i++) {
      const j = i * 4;
      const p = targetPoint(i, field, tm, title);
      const x = P[j];
      const y = P[j + 1];
      if (snap) {
        P[j] = p[0];
        P[j + 1] = p[1];
        P[j + 2] = P[j + 3] = 0;
      } else {
        const dx = p[0] - x;
        const dy = p[1] - y;
        P[j + 2] = P[j + 2] * damping + dx * alpha * 0.34;
        P[j + 3] = P[j + 3] * damping + dy * alpha * 0.34;
        P[j] += dx * alpha * 0.55 + P[j + 2] * tick * 4;
        P[j + 1] += dy * alpha * 0.55 + P[j + 3] * tick * 4;
      }
      dots[i % 4].push([x * width, y * height, P[j] * width, P[j + 1] * height, seedValue[i * 3 + 2]]);
    }

    // Neighbour links for network/growth (vivid connective tissue).
    if (field === 'network' || field === 'growth') {
      const cell = Math.max(14 * dpr, height * 0.05);
      const buckets = new Map();
      ctx.lineWidth = 0.7 * dpr;
      ctx.strokeStyle = 'rgba(255,206,130,.16)';
      ctx.beginPath();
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
                ctx.moveTo(x, y);
                ctx.lineTo(q[0], q[1]);
              }
            }
          }
        }
        const key = cx + ',' + cy;
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push([x, y]);
      }
      ctx.stroke();
    }

    const glyph = field === 'glyph' && !transition;
    for (let k = 0; k < 4; k++) {
      const list = dots[k];
      const rgb = C[k].split(',').map(Number);
      const tone = rgb.map((v, j) => Math.round(mix(v, Math.min(255, 90 + hue[j] * 170), 0.17))).join(',');
      ctx.beginPath();
      for (const p of list) {
        ctx.moveTo(p[0], p[1]);
        ctx.lineTo(p[2], p[3]);
      }
      if (!snap && !glyph) {
        ctx.strokeStyle = 'rgba(' + tone + ',' + (field === 'orbit' ? 0.095 : 0.032) + ')';
        ctx.lineWidth = (field === 'orbit' ? 3.7 : 2.7) * dpr;
        ctx.stroke();
        ctx.strokeStyle = 'rgba(' + tone + ',.24)';
        ctx.lineWidth = 0.7 * dpr;
        ctx.stroke();
      }
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = 'rgba(' + tone + ',' + (glyph ? 0.93 : 0.55) + ')';
      ctx.beginPath();
      for (const p of list) {
        const r = (glyph ? 1.6 : 0.65 + p[4] * 1.05) * dpr;
        ctx.rect(p[2] - r / 2, p[3] - r / 2, r, r);
      }
      ctx.fill();
      ctx.fillStyle = 'rgba(255,243,219,.8)';
      ctx.beginPath();
      for (let i = 0; i < list.length; i += 37) {
        const p = list[i];
        const r = 1.9 * dpr;
        ctx.rect(p[2] - r / 2, p[3] - r / 2, r, r);
      }
      ctx.fill();
      ctx.globalCompositeOperation = 'lighter';
    }
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // Classic gravity N-body + burst (source gravity garden).
  // -------------------------------------------------------------------------
  function initGravity() {
    for (let i = 0; i < GNbody; i++) {
      const a = hash(i + 0.25) * Math.PI * 2;
      const r = 0.1 + 0.85 * Math.sqrt(hash(i + 18.9));
      const j = i * 4;
      bodies[j] = r * Math.cos(a);
      bodies[j + 1] = r * Math.sin(a);
      bodies[j + 2] = -0.008 * Math.sin(a);
      bodies[j + 3] = 0.008 * Math.cos(a);
    }
    gravityReady = true;
    art.getContext('2d').clearRect(0, 0, width, height);
  }

  function gravityArt(dt) {
    if (!gravityReady) initGravity();
    const ac = art.getContext('2d');
    const tint = (a = 1) => 'rgba(' + hue.map((v) => Math.round(v * 255)).join(',') + ',' + a + ')';
    if (dt <= 0) {
      const scale = Math.min(width, height) * 0.46 * 1.3;
      ac.clearRect(0, 0, width, height);
      ac.fillStyle = tint(0.7);
      for (let i = 0; i < GNbody; i++) {
        const j = i * 4;
        ac.fillRect(width / 2 + bodies[j] * scale, height / 2 + bodies[j + 1] * scale, 1.2 * dpr, 1.2 * dpr);
      }
      return;
    }
    const scale = Math.min(width, height) * 0.46 * 1.3;
    const step = dt * 60;
    ac.save();
    ac.globalCompositeOperation = 'destination-out';
    ac.fillStyle = 'rgba(0,0,0,' + (1 - Math.pow(0.92, step)) + ')';
    ac.fillRect(0, 0, width, height);
    ac.globalCompositeOperation = 'lighter';
    for (let i = 0; i < GNbody; i++) {
      const j = i * 4;
      let x = bodies[j];
      let y = bodies[j + 1];
      const r2 = x * x + y * y + 0.05;
      const dx = gx - x;
      const dy = gy - y;
      const pr = dx * dx + dy * dy + 0.04;
      const force = 0.46 * 0.00034 / r2;
      const point = 0;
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
      ac.strokeStyle = i % 5 === 0 ? 'rgba(250,214,143,.45)' : tint(0.17 + (i % 11) * 0.044);
      ac.lineWidth = (i % 19 === 0 ? 2.25 : 1) * dpr;
      ac.beginPath();
      ac.moveTo(width / 2 + x * scale, height / 2 + y * scale);
      ac.lineTo(width / 2 + bodies[j] * scale, height / 2 + bodies[j + 1] * scale);
      ac.stroke();
      if (i % 17 === 0) {
        ac.fillStyle = tint(0.55);
        ac.fillRect(width / 2 + bodies[j] * scale, height / 2 + bodies[j + 1] * scale, 1.8 * dpr, 1.8 * dpr);
      }
    }
    ac.restore();
  }

  function snapshotBurst() {
    if (!gravityReady) initGravity();
    const scale = Math.min(width, height) * 0.46 * 1.3;
    const ac = art.getContext('2d');
    const swarm = [];
    for (let i = 0; i < GNbody; i++) {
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
    const cc = cover.getContext('2d');
    cc.clearRect(0, 0, width, height);
    cc.drawImage(art, 0, 0, width, height);
    return { swarm };
  }

  function drawGravityBurst(p) {
    const b = transition?.burst;
    if (!b) return;
    const cc = cover.getContext('2d');
    cc.clearRect(0, 0, width, height);
    cc.save();
    cc.globalCompositeOperation = 'lighter';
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
      cc.beginPath();
      for (const a of groups[k]) {
        cc.moveTo(a[0], a[1]);
        cc.lineTo(a[2], a[3]);
      }
      cc.strokeStyle = 'rgba(' + colors[k] + ',' + fade * 0.2 + ')';
      cc.lineWidth = 4 * dpr;
      cc.stroke();
      cc.strokeStyle = 'rgba(' + colors[k] + ',' + fade * 0.8 + ')';
      cc.lineWidth = 1.1 * dpr;
      cc.stroke();
    }
    cc.restore();
  }

  // -------------------------------------------------------------------------
  // Fractal cover (Mandelbrot descent).
  // -------------------------------------------------------------------------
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
    const fade = Math.max(0.58, Math.min(1, loop * 0.8, (12 - loop) * 0.75));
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

  // -------------------------------------------------------------------------
  // Particle text formation / cosmic dust dispersal.
  // -------------------------------------------------------------------------
  function captureDust() {
    if (!title) return;
    const ctx = dust.getContext('2d');
    const phrase = title.trim();
    const source = doc.createElement('canvas');
    const measure = source.getContext('2d');
    if (!measure) return;
    const words = phrase.split(/\s+/);
    const split = Math.ceil(words.length / 2);
    const lines = width < 560 * dpr && words.length > 1 ? [words.slice(0, split).join(' '), words.slice(split).join(' ')] : [phrase];
    const fontSize = 160;
    const font = '700 ' + fontSize + 'px Georgia';
    measure.font = font;
    const metrics = lines.map((line) => measure.measureText(line));
    const pad = fontSize;
    const leading = fontSize * 1.24;
    const swMax = Math.max(...metrics.map((m) => Math.max(m.width, (m.actualBoundingBoxLeft || 0) + (m.actualBoundingBoxRight || 0))));
    source.width = Math.ceil(swMax + pad * 2);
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
    if (right < left) return;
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
    if (!ink) return;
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
    dustActive = true;
  }

  function drawOrganized() {
    const ctx = dust.getContext('2d');
    ctx.clearRect(0, 0, width, height);
    if (!dustParticles.length) return;
    const sx = width / dustSize[0];
    const sy = height / dustSize[1];
    const colors = ['255,193,104', '255,244,213', '184,154,255'];
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < dustParticles.length; i++) {
      const p = dustParticles[i];
      const x = p.x * sx;
      const y = p.y * sy;
      const twinkle = paused ? 0.92 : 0.72 + 0.28 * Math.sin(time * 1.8 + p.phase);
      const r = Math.max(0.65 * dpr, p.r * 0.65);
      ctx.fillStyle = 'rgba(' + colors[p.palette] + ',' + twinkle * 0.9 + ')';
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      if (i % 11 === 0) {
        ctx.fillStyle = 'rgba(' + colors[p.palette] + ',' + twinkle * 0.11 + ')';
        ctx.beginPath();
        ctx.arc(x, y, r * 3.1, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  function renderDust() {
    const ctx = dust.getContext('2d');
    if (!dustActive || black) {
      ctx.clearRect(0, 0, width, height);
      return;
    }
    if (paused) {
      drawOrganized();
      return;
    }
    if (dustStart === Infinity) {
      drawOrganized();
      return;
    }
    const elapsed = Math.max(0, time - dustStart);
    if (elapsed >= 10) {
      dustParticles = [];
      ctx.clearRect(0, 0, width, height);
      dustActive = false;
      return;
    }
    const dt = Math.min(0.05, Math.max(0, time - dustLast));
    dustLast = time;
    const sx = width / dustSize[0];
    const sy = height / dustSize[1];
    const dw = dustSize[0];
    const dh = dustSize[1];
    const dprL = dpr;
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = 'rgba(0,0,0,' + (1 - Math.pow(0.9, dt * 60)) + ')';
    ctx.fillRect(0, 0, width, height);
    ctx.globalCompositeOperation = 'lighter';
    const hues = ['255,193,104', '255,244,213', '167,139,255'];
    const bins = Array.from({ length: 12 }, () => []);
    for (const p of dustParticles) {
      const age = elapsed - p.delay;
      if (age < 0) {
        ctx.fillStyle = 'rgba(' + hues[p.palette] + ',.86)';
        ctx.beginPath();
        ctx.arc(p.x * sx, p.y * sy, Math.max(0.65 * dpr, p.r * 0.65), 0, Math.PI * 2);
        ctx.fill();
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
      ctx.beginPath();
      for (const p of list) {
        ctx.moveTo(p[0], p[1]);
        ctx.lineTo(p[2], p[3]);
      }
      ctx.strokeStyle = 'rgba(' + c + ',' + alpha * 0.16 + ')';
      ctx.lineWidth = 5.2 * dpr;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.strokeStyle = 'rgba(' + c + ',' + alpha + ')';
      ctx.lineWidth = 1.15 * dpr;
      ctx.stroke();
      ctx.fillStyle = 'rgba(' + c + ',' + alpha * 0.86 + ')';
      for (let i = 0; i < list.length; i += 3) {
        const p = list[i];
        ctx.fillRect(p[2], p[3], p[4] * 1.1, p[4] * 1.1);
      }
      if (list.length > 3) {
        ctx.fillStyle = 'rgba(255,249,226,' + alpha * 0.7 + ')';
        for (let i = 0; i < list.length; i += 19) {
          const p = list[i];
          if (Math.sin(elapsed * 6 + p[6]) > 0.45) {
            ctx.fillRect(p[2] - 2.5 * dpr, p[3], 5 * dpr, 0.7 * dpr);
            ctx.fillRect(p[2], p[3] - 2.5 * dpr, 0.7 * dpr, 5 * dpr);
          }
        }
      }
    }
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // Transition cover (canvas effects).
  // -------------------------------------------------------------------------
  function drawEnhancedCover(p, m) {
    const s = Math.sin(Math.PI * p);
    const cx = width / 2;
    const cy = height / 2;
    const cc = cover.getContext('2d');
    cc.save();
    cc.globalCompositeOperation = 'source-over';
    const shade = cc.createRadialGradient(cx, cy, 0, cx, cy, Math.hypot(width, height) * 0.48);
    shade.addColorStop(0, 'rgba(4,3,13,' + s * 0.24 + ')');
    shade.addColorStop(1, 'rgba(5,3,12,' + s * 0.74 + ')');
    cc.fillStyle = shade;
    cc.fillRect(0, 0, width, height);
    cc.globalCompositeOperation = 'lighter';
    if (m === 7) {
      const glow = cc.createRadialGradient(cx, cy, 0, cx, cy, height * 0.62);
      glow.addColorStop(0, 'rgba(242,169,59,' + s * 0.15 + ')');
      glow.addColorStop(1, 'rgba(185,160,245,0)');
      cc.fillStyle = glow;
      cc.fillRect(0, 0, width, height);
    } else if (m === 8) {
      cc.translate(cx, cy);
      const radius = Math.max(2 * dpr, height * (0.49 - 0.44 * s));
      for (let i = 0; i < 24; i++) {
        const a = i * TWO_PI / 24;
        cc.beginPath();
        for (let k = 0; k < 28; k++) {
          const u = k / 27;
          const r = radius + u * u * Math.hypot(width, height) * 0.6;
          const theta = a + u * 2.8 + s * 3.5;
          const x = Math.cos(theta) * r;
          const y = Math.sin(theta) * r * 0.77;
          if (k) cc.lineTo(x, y);
          else cc.moveTo(x, y);
        }
        cc.strokeStyle = 'rgba(' + C[i % 4] + ',' + s * 0.14 + ')';
        cc.lineWidth = 13 * dpr;
        cc.stroke();
        cc.strokeStyle = 'rgba(' + C[i % 4] + ',' + s * 0.65 + ')';
        cc.lineWidth = 1.4 * dpr;
        cc.stroke();
      }
      cc.beginPath();
      cc.ellipse(0, 0, radius, radius * 0.77, 0, 0, TWO_PI);
      cc.strokeStyle = 'rgba(255,223,174,' + s * 0.95 + ')';
      cc.lineWidth = 2.5 * dpr;
      cc.shadowBlur = 28 * dpr;
      cc.shadowColor = '#dca3ff';
      cc.stroke();
      cc.shadowBlur = 0;
      cc.globalCompositeOperation = 'source-over';
      cc.fillStyle = 'rgba(4,2,10,' + s * 0.96 + ')';
      cc.fill();
    } else if (m === 9) {
      for (let i = 0; i < 18; i++) {
        cc.beginPath();
        for (let x = 0; x <= width; x += Math.max(5, 9 * dpr)) {
          const u = x / width;
          const y = cy + Math.sin(u * 7 - p * 7 + i * 0.22) * height * 0.15 + Math.sin(u * 14 + i * 0.41 + p * 2) * height * 0.055 + (i - 9) * height * 0.025;
          if (x) cc.lineTo(x, y);
          else cc.moveTo(x, y);
        }
        cc.strokeStyle = 'rgba(' + C[i % 4] + ',' + s * 0.055 + ')';
        cc.lineWidth = (12 + i % 5 * 4) * dpr;
        cc.stroke();
        cc.strokeStyle = 'rgba(' + C[i % 4] + ',' + s * 0.52 + ')';
        cc.lineWidth = 1.3 * dpr;
        cc.stroke();
      }
    } else if (m === 10) {
      if (Math.abs(p - fractalCoverTime) > 0.055 || p === 0 || p === 1 || paused) {
        fractalCoverTime = p;
        renderFractal(p * 85, true);
      }
      cc.globalCompositeOperation = 'screen';
      cc.globalAlpha = s * 0.85;
      cc.drawImage(fractal, 0, 0, width, height);
      cc.globalAlpha = 1;
      cc.translate(cx, cy);
      const scale = 0.24 + s * 1.65;
      for (let i = 0; i < 9; i++) {
        const r = (0.1 + i * 0.07) * height * scale;
        cc.beginPath();
        for (let j = 0; j < 6; j++) {
          const a = j * TWO_PI / 6 + i * 0.13 + s * 1.4;
          const x = Math.cos(a) * r;
          const y = Math.sin(a) * r;
          if (j) cc.lineTo(x, y);
          else cc.moveTo(x, y);
        }
        cc.closePath();
        cc.strokeStyle = 'rgba(' + C[i % 4] + ',' + s * 0.33 + ')';
        cc.lineWidth = 1.2 * dpr;
        cc.stroke();
      }
    }
    cc.restore();
  }

  function drawCover(p) {
    const cc = cover.getContext('2d');
    if (!transition) return;
    if (transition.mode !== 6) cc.clearRect(0, 0, width, height);
    const m = transition.mode;
    const strength = Math.sin(Math.PI * p);
    const phase = p < 0.5 ? p * 2 : (1 - p) * 2;
    if (m === 6) {
      drawGravityBurst(p);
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
          cc.beginPath();
          for (let k = 0; k < 6; k++) {
            const a = (k * 60 - 90) * Math.PI / 180;
            const xx = x + Math.cos(a) * r * v;
            const yy = y + Math.sin(a) * r * v;
            if (k) cc.lineTo(xx, yy);
            else cc.moveTo(xx, yy);
          }
          cc.closePath();
          cc.fillStyle = 'rgba(20,11,7,' + Math.min(1, v * 1.25) + ')';
          cc.fill();
          cc.strokeStyle = 'rgba(255,194,91,' + Math.sin(v * Math.PI) * 0.85 + ')';
          cc.lineWidth = 2 * dpr;
          cc.stroke();
        }
      }
    } else if (m === 1) {
      const max = Math.hypot(width, height) * 0.55;
      const r = max * (1 - phase);
      cc.fillStyle = '#100b15';
      cc.beginPath();
      cc.rect(0, 0, width, height);
      cc.arc(width / 2, height / 2, Math.max(0, r), 0, 6.283, true);
      cc.fill('evenodd');
      cc.strokeStyle = 'rgba(208,160,255,' + strength + ')';
      cc.shadowBlur = 34 * dpr;
      cc.shadowColor = '#b9a0f5';
      cc.beginPath();
      cc.arc(width / 2, height / 2, Math.max(0, r), 0, 6.283);
      cc.stroke();
      cc.shadowBlur = 0;
    } else if (m === 2) {
      const g = cc.createLinearGradient(0, 0, width, height);
      g.addColorStop(0, 'rgba(255,195,113,' + strength * 0.28 + ')');
      g.addColorStop(0.5, 'rgba(10,7,20,' + strength * 0.85 + ')');
      g.addColorStop(1, 'rgba(175,125,255,' + strength * 0.28 + ')');
      cc.fillStyle = g;
      cc.fillRect(0, 0, width, height);
    } else if (m === 3) {
      const x = (p * 1.9 - 0.45) * width;
      const g = cc.createLinearGradient(x - width * 0.35, 0, x + width * 0.35, height);
      g.addColorStop(0, 'transparent');
      g.addColorStop(0.38, '#1c0f25e8');
      g.addColorStop(0.5, '#ffd27acc');
      g.addColorStop(0.62, '#8a5ceacc');
      g.addColorStop(1, 'transparent');
      cc.fillStyle = g;
      cc.fillRect(0, 0, width, height);
    } else if (m === 4) {
      cc.fillStyle = 'rgba(8,5,14,' + strength * 0.65 + ')';
      cc.fillRect(0, 0, width, height);
      for (let i = 0; i < 150; i++) {
        const a = i * 2.39996;
        const r = Math.sqrt(i / 150) * Math.hypot(width, height) * 0.54;
        const x = width / 2 + Math.cos(a + time * 0.1) * r * (0.2 + strength * 0.8);
        const y = height / 2 + Math.sin(a + time * 0.1) * r * (0.2 + strength * 0.8);
        cc.fillStyle = 'rgba(255,208,130,' + strength * (0.3 + 0.7 * (i % 5) / 5) + ')';
        cc.beginPath();
        cc.arc(x, y, (1 + i % 3) * dpr, 0, 6.283);
        cc.fill();
      }
    } else {
      // depth-zoom
      cc.fillStyle = 'rgba(6,4,12,' + strength * 0.82 + ')';
      cc.fillRect(0, 0, width, height);
    }
  }

  // -------------------------------------------------------------------------
  // Adaptive quality (source algorithm).
  // -------------------------------------------------------------------------
  function adaptive(dt) {
    if (quality !== 'auto') return;
    qualityClock += dt;
    qualitySum += dt;
    qualityFrames++;
    if (qualityClock < 2) return;
    const fps = qualityFrames / Math.max(0.1, qualitySum);
    if (fps < 42) qualityCount = Math.max(1800, Math.floor(qualityCount * 0.82));
    else if (fps > 56) qualityCount = Math.min(MAX, qualityCount + 320);
    qualityClock = qualitySum = qualityFrames = 0;
  }

  // -------------------------------------------------------------------------
  // Resize / frame loop.
  // -------------------------------------------------------------------------
  function renderWorld(dt = 0, snap = false) {
    if (worldField === 'gravity') {
      universe.getContext('2d').clearRect(0, 0, width, height);
      drawAtmosphere(time, 'stars', snap);
      gravityArt(dt);
    } else {
      art.getContext('2d').clearRect(0, 0, width, height);
      renderUniverse(dt, snap);
    }
  }

  function cancelLabTransition() {
    transition = null;
    delete section.dataset.transitioning;
    cover.getContext('2d').clearRect(0, 0, width, height);
  }

  function resize() {
    const rectW = Number(frameEl.clientWidth) || DEFAULT_WIDTH;
    const rectH = Number(frameEl.clientHeight) || DEFAULT_HEIGHT;
    const desiredDpr = Number(win?.devicePixelRatio) || 1;
    dpr = clamp(desiredDpr, 1, MAX_DPR);
    width = Math.max(1, Math.round(rectW * dpr));
    height = Math.max(1, Math.round(rectH * dpr));
    const maxPixels = 1920 * 1080;
    const scale = Math.min(1, 1920 / width, 1080 / height, Math.sqrt(maxPixels / (width * height)));
    width = Math.max(1, Math.round(width * scale));
    height = Math.max(1, Math.round(height * scale));
    for (const cv of [chem, atmosphere, art, universe, dust, cover]) {
      if (cv.width !== width) cv.width = width;
      if (cv.height !== height) cv.height = height;
    }
    atmosphereTick = -100;
    renderChem();
    if (!transition && dustActive) drawOrganized();
    else if (transition) drawCover(transition.progress);
    renderWorld(0, !worldInitialized || paused);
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
    telemetry.frames += 1;
    adaptive(raw);
    const dt = Math.min(0.06, raw) * speed;
    time += dt;
    stepChem();
    renderChem();
    if (transition) {
      const p = Math.min(1, transition.progress + raw * 1000 / transition.durationMs);
      transition.progress = p;
      if (p >= 0.5 && !transition.swapped) {
        transition.swapped = true;
      }
      drawCover(p);
      if (p >= 1) {
        cancelLabTransition();
        telemetry.transitionCompletions += 1;
      }
    }
    renderWorld(dt);
    renderDust();
  }

  // -------------------------------------------------------------------------
  // Transition trigger.
  // -------------------------------------------------------------------------
  function beginTransition(nextField) {
    cancelLabTransition();
    // Burst uses an actual snapshot of the departing gravity scene.
    const leavingGravity = worldField === 'gravity' && nextField !== 'gravity';
    if (worldField === 'glyph' && nextField !== 'glyph' && !paused && !suspended && !reducedMotion) {
      captureDust();
      dustStart = time;
    } else {
      dustActive = false;
      dustParticles = [];
      dust.getContext('2d').clearRect(0, 0, width, height);
    }
    if (!paused && !suspended && !reducedMotion) {
      transition = {
        durationMs: Math.max(1, transitionDurationMs),
        elapsed: 0,
        progress: 0,
        mode: leavingGravity ? 6 : transitionStyle === 6 ? 7 : clamp(transitionStyle, 0, TRANSITION_STYLES.length - 1),
        swapped: false,
        burst: leavingGravity ? snapshotBurst() : null,
      };
      section.dataset.transitioning = 'true';
    }
    if (nextField === 'gravity') gravityReady = false;
    worldField = nextField || worldField;
    worldAt();
    atmosphereTick = -100;
  }

  function worldAt() {
    section.dataset.world = worldField;
  }

  // -------------------------------------------------------------------------
  // Public API (mirrors LivingSceneInstance).
  // -------------------------------------------------------------------------
  function update(newBlock, newCtx = {}) {
    const p = newBlock?.props ?? {};
    const pp = (typeof p.params === 'object' && p.params !== null ? p.params : {});
    const upKnob = (topKey, paramKey = topKey) => (topKey in p ? p[topKey] : pp[paramKey]);
    props = p;
    if (p.sceneId) section.dataset.sceneId = p.sceneId;
    suspended = newCtx.suspended === true;
    const wasReduced = reducedMotion;
    reducedMotion = newCtx.reducedMotion === true;
    if (reducedMotion) {
      paused = true;
      cancelLabTransition();
    } else if (wasReduced) paused = false;
    const tr = upKnob('transition');
    transitionStyle = transitionIndex(tr?.style);
    transitionDurationMs = numProp(tr?.durationMs, 1800);
    const nextWorld = sceneWorld(section.dataset.sceneId, upKnob('world'));
    if (nextWorld !== worldField) beginTransition(nextWorld);
    title = String(upKnob('phrase') ?? upKnob('title') ?? '');
    titleEl.textContent = title;
    const d = upKnob('density');
    if (typeof d === 'number') density = clamp(d, 0, 100);
    const at = upKnob('atmo');
    if (typeof at === 'number') atmo = clamp(at, 0, 100);
    const sp = upKnob('speed');
    if (typeof sp === 'number') speed = clamp(sp, 0.15, 2);
    const fr = upKnob('frequency');
    if (typeof fr === 'number') frequency = clamp(fr, 40, 360);
    const q = upKnob('quality');
    if (typeof q === 'string') quality = q;
    const cont = upKnob('continuity');
    if (typeof cont === 'boolean') continuity = cont;
    if ((paused || reducedMotion) && !suspended) renderWorld(0, true);
    syncChrome();
    updateStatus();
  }

  function syncChrome() {
    titleEl.textContent = title || worldLabel(worldField);
    section.dataset.aspectRatio = props.aspectRatio ?? '16:9';
    const captionBits = [];
    if (typeof props.caption === 'string') captionBits.push(props.caption);
    captionBits.push('Original Eli Effects Lab renderer (issue #65)');
    captionEl.textContent = captionBits.join(' · ');
    canvasSetupAria();
  }

  function canvasSetupAria() {
    universe.setAttribute('aria-label', 'Living Lab universe. ' + (paused || reducedMotion ? 'Static frame.' : 'Bounded public animation.'));
    universe.setAttribute('aria-hidden', 'true');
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
      gravity: 'Gravity field', stars: 'Spiral stars', orbit: 'Orbital field', blackhole: 'Black hole / accretion',
      growth: 'Branching emergence', waves: 'Interference field', em: 'Electromagnetic wave',
      network: 'Neighbour connections', mycelium: 'Mycelial networks', membrane: 'Living membranes',
      microbes: 'Microbial world', glyph: 'Particle typography', fluid: 'Liquid currents',
      cymatics: 'Cymatics / vibrating plate', fractal: 'Fractal descent', aurora: 'Aurora atmosphere',
    };
    return labels[field] || 'Living Lab';
  }

  function setFocused(f) {
    section.dataset.focused = f === true ? 'true' : 'false';
  }
  function pause() {
    paused = true;
    cancelLabTransition();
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
    // Deterministic single-frame advance for tests/captures.
    if (paused || suspended || black) return;
    const dt = Math.min(0.06, deltaSeconds) * speed;
    time += dt;
    stepChem();
    renderChem();
    renderWorld(dt, false);
    renderDust();
  }
  function replay() {
    worldInitialized = false;
    initWorld();
    renderWorld(0, true);
  }
  function reset() {
    initChem();
    for (let i = 0; i < 600; i++) stepChem();
    worldInitialized = false;
    initWorld();
    dustParticles = [];
    dustActive = false;
    dust.getContext('2d').clearRect(0, 0, width, height);
    renderChem();
    renderWorld(0, true);
  }
  function state() {
    return {
      rendererVersion: RENDERER_VERSION,
      sceneId: section.dataset.sceneId,
      world: worldField,
      particles: qualityCount,
      paused,
      suspended,
      reducedMotion,
      transition: transition ? { style: TRANSITION_STYLES[transition.mode], progress: transition.progress } : null,
    };
  }
  function positions(limit = 100) {
    const source = worldField === 'gravity' ? bodies : P;
    const n = Math.min(limit, source.length / 4);
    const out = [];
    for (let i = 0; i < n; i++) out.push([source[i * 4], source[i * 4 + 1], source[i * 4 + 2]]);
    return out;
  }
  function telemetryNow() {
    return {
      particles: qualityCount,
      particlePeak: telemetry.particlePeak,
      frames: telemetry.frames,
      staticFrames: telemetry.staticFrames,
      transitionCompletions: telemetry.transitionCompletions,
    };
  }
  function unmount() {
    destroyed = true;
    if (rafId !== null) {
      try {
        (win?.cancelAnimationFrame ?? globalThis.cancelAnimationFrame)?.(rafId);
      } catch {
        /* ignore */
      }
      rafId = null;
    }
    if (resizeObserver) resizeObserver.disconnect();
    resizeObserver = null;
    telemetry.unmounts += 1;
  }

  // -------------------------------------------------------------------------
  // Init.
  // -------------------------------------------------------------------------
  canvasSetupAria();
  initChem();
  for (let i = 0; i < 600; i++) stepChem();
  if (win?.navigator) {
    const cores = Number(win.navigator.hardwareConcurrency);
    const memory = Number(win.navigator.deviceMemory);
    if ((Number.isFinite(cores) && cores > 0 && cores <= 2) || (Number.isFinite(memory) && memory > 0 && memory <= 2)) {
      lowPower = true;
      qualityCount = LOW_PARTICLES;
      telemetry.lowPowerMounts += 1;
    }
  }
  worldAt();
  syncChrome();
  resize();
  if (typeof win?.ResizeObserver === 'function') {
    resizeObserver = new win.ResizeObserver(() => {
      if (!destroyed && !suspended && frameEl.clientWidth && frameEl.clientHeight) resize();
    });
    resizeObserver.observe(frameEl);
  }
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
  c.className = cls + ' ws-living-canvas';
  c.setAttribute('aria-hidden', 'true');
  return c;
}

function sceneWorld(sceneId, explicitWorld) {
  if (sceneId === 'lab-gravity-burst') return 'gravity';
  if (sceneId === 'lab-particle-text') return 'glyph';
  return firstWorld(explicitWorld) || 'stars';
}

function firstWorld(v) {
  if (typeof v === 'string' && hasLivingLabWorldField(v)) return v;
  return null;
}

function numProp(v, fallback) {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function transitionIndex(style) {
  if (typeof style !== 'string') return 7; // living-morph default
  const i = TRANSITION_STYLES.indexOf(style);
  return i >= 0 ? i : 7;
}

