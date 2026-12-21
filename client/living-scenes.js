// StageMind Living Worlds — Trusted Client Scene Renderer (issue #57 / slice 1-2).
//
// Security & resource invariants:
//   - Closed registry of locally implemented Canvas 2D worlds keyed by the same
//     stable scene IDs declared in server/living-scenes.ts. No remote code,
//     network requests, dynamic code evaluation or HTML string injection.
//   - One persistent, bounded Float32Array particle pool and canvas per block.
//     Compatible world changes preserve particle identity, position, velocity
//     and tone and morph through bounded interpolated transitions.
//   - Deterministic seeded initial state and static/reduced-motion frame.
//   - Bounded FPS, pixel budget, DPR cap, link budget and adaptive quality.
//   - Explicit lifecycle: mount/update/pause/resume/step/replay/reset/setFocused/
//     unmount, with RAF/listener/timer cleanup and safety suspension via Web Stage.

const RENDERER_VERSION = 'canvas-2d-pool-v2';
const MAX_POOL_PARTICLES = 900;
const MAX_POOL_LINKS = 1600;
const MAX_DPR = 2;
const DEFAULT_WIDTH = 960;
const DEFAULT_HEIGHT = 540;
const MAX_CSS_TRANSITION_MS = 360;
const TWO_PI = Math.PI * 2;

const PALETTE = Object.freeze({
  honey: [242, 169, 59],
  amber: [224, 123, 26],
  wax: [246, 233, 210],
  violet: [155, 123, 234],
  lavender: [185, 160, 245],
  rose: [239, 110, 145],
  emerald: [96, 200, 150],
  cyan: [86, 200, 220],
});

const TRANSITION_STYLES = Object.freeze({
  fade: true,
  crossfade: true,
  dissolve: true,
  none: false,
  ease: true,
  attract: true,
  gather: true,
  expand: true,
  vortex: true,
  converge: true,
});

const SCENE_RENDERERS = Object.freeze({
  'cosmic-gravity': {
    maxParticles: 900,
    maxLinks: 0,
    maxFps: 45,
    maxDpr: 2,
    compatible: true,
    family: 'pool',
    sample: sampleCosmicGravity,
    draw: drawCosmicGravity,
    label: 'Cosmic Gravity',
    particleStyle: cosmicParticleStyle,
  },
  'emergent-network': {
    maxParticles: 480,
    maxLinks: 1600,
    maxFps: 45,
    maxDpr: 2,
    compatible: true,
    family: 'pool',
    sample: sampleEmergentNetwork,
    draw: drawEmergentNetwork,
    label: 'Emergent Network',
    particleStyle: networkParticleStyle,
  },
  'resonance-field': {
    maxParticles: 800,
    maxLinks: 0,
    maxFps: 45,
    maxDpr: 2,
    compatible: true,
    family: 'pool',
    sample: sampleResonanceField,
    draw: drawResonanceField,
    label: 'Resonance Field',
    particleStyle: resonanceParticleStyle,
  },
  mycelium: {
    maxParticles: 720,
    maxLinks: 1800,
    maxFps: 45,
    maxDpr: 2,
    compatible: true,
    family: 'pool',
    sample: sampleMycelium,
    draw: drawMycelium,
    label: 'Mycelium',
    particleStyle: null,
  },
  'cellular-membrane': {
    maxParticles: 760,
    maxLinks: 0,
    maxFps: 45,
    maxDpr: 2,
    compatible: true,
    family: 'pool',
    sample: sampleMembrane,
    draw: drawMembrane,
    label: 'Cellular Membrane',
    particleStyle: null,
  },
  'microbial-world': {
    maxParticles: 640,
    maxLinks: 0,
    maxFps: 45,
    maxDpr: 2,
    compatible: true,
    family: 'pool',
    sample: sampleMicrobialWorld,
    draw: drawMicrobialWorld,
    label: 'Microbial World',
    particleStyle: null,
  },
  'particle-typography': {
    maxParticles: 900,
    maxLinks: 0,
    maxFps: 45,
    maxDpr: 2,
    compatible: true,
    family: 'pool',
    sample: sampleParticleTypography,
    draw: drawParticleTypography,
    label: 'Particle Typography',
    particleStyle: null,
  },
});

const telemetry = {
  createdRenderers: 0,
  activeRenderers: 0,
  disposedRenderers: 0,
  framesRendered: 0,
  inPlaceUpdates: 0,
  transitions: 0,
  transitionCompletions: 0,
  transitionInterruptions: 0,
  morphTransitions: 0,
  preservedPools: 0,
  fallbackMounts: 0,
  staticFrames: 0,
  pausedLoops: 0,
  adaptiveDowngrades: 0,
  lowPowerMounts: 0,
  crossfades: 0,
};

export function getLivingSceneTelemetry() {
  return { ...telemetry };
}

export function resetLivingSceneTelemetryForTests() {
  for (const key of Object.keys(telemetry)) telemetry[key] = 0;
}

export function listLivingSceneRendererIds() {
  return Object.keys(SCENE_RENDERERS);
}

export function hasLivingSceneRenderer(sceneId) {
  return Object.prototype.hasOwnProperty.call(SCENE_RENDERERS, sceneId);
}

export function listLivingSceneTransitionStyles() {
  return Object.keys(TRANSITION_STYLES);
}

function rng(seed) {
  let state = (Number(seed) >>> 0) || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function mix(a, b, t) {
  return a + (b - a) * t;
}

function rgb(colorName, fallback = PALETTE.honey) {
  return PALETTE[colorName] ?? fallback;
}

function rgba(colorName, alpha) {
  const c = rgb(colorName);
  return `rgba(${c[0]},${c[1]},${c[2]},${clamp(alpha, 0, 1).toFixed(4)})`;
}

function el(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (typeof text === 'string') node.textContent = text;
  return node;
}

function setAttrs(node, attrs) {
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== undefined && value !== null) node.setAttribute(key, String(value));
  }
}

function sceneLabel(sceneId) {
  return SCENE_RENDERERS[sceneId]?.label ?? sceneId;
}

function aspectFit(W, H) {
  const ratio = W / Math.max(1, H);
  return clamp(ratio / (16 / 9), 0.55, 1);
}

function createPool() {
  const size = MAX_POOL_PARTICLES;
  return {
    count: 0,
    capacity: size,
    x: new Float32Array(size),
    y: new Float32Array(size),
    vx: new Float32Array(size),
    vy: new Float32Array(size),
    fromX: new Float32Array(size),
    fromY: new Float32Array(size),
    tx: new Float32Array(size),
    ty: new Float32Array(size),
    phase: new Float32Array(size),
    size: new Float32Array(size),
    tone: new Uint8Array(size),
    seedA: new Float32Array(size),
    seedB: new Float32Array(size),
    glyphX: new Float32Array(size),
    glyphY: new Float32Array(size),
    microbePoses: new Float32Array(6 * 6),
    cache: new Map(),
    doc: null,
    links: new Uint16Array(MAX_POOL_LINKS * 2),
  };
}

function resetPool(pool, count) {
  pool.count = clamp(Math.floor(count), 0, MAX_POOL_PARTICLES);
}

function seedPool(pool, seed) {
  const rand = rng(seed);
  for (let i = 0; i < pool.capacity; i += 1) {
    pool.seedA[i] = rand();
    pool.seedB[i] = rand();
    pool.phase[i] = rand() * TWO_PI;
    pool.size[i] = 0.55 + rand() * 0.9;
    pool.tone[i] = rand() < 0.5 ? 0 : 1;
  }
}

function sceneCount(sceneId, params) {
  const def = SCENE_RENDERERS[sceneId];
  if (!def) return 0;
  const density = clamp(Number(params.density) || 0, 0, 100);
  return Math.max(0, Math.min(MAX_POOL_PARTICLES, Math.round((def.maxParticles * density) / 100)));
}

function resizePoolForScene(sceneId, pool, params) {
  const next = sceneCount(sceneId, params);
  const previous = pool.count;
  pool.count = next;
  return { previous, next };
}

function sampleScene(sceneId, pool, params, time, W, H) {
  const def = SCENE_RENDERERS[sceneId];
  if (!def) return;
  def.sample(pool, params, time, W, H);
}

function snapPoolToTargets(pool) {
  for (let i = 0; i < pool.count; i += 1) {
    pool.x[i] = pool.tx[i];
    pool.y[i] = pool.ty[i];
    pool.vx[i] = 0;
    pool.vy[i] = 0;
  }
}

function easeInOut(t) {
  const p = clamp(t, 0, 1);
  return p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
}

/**
 * Transform a blended (from -> to) coordinate according to the transition
 * style. Every modifier is weighted by sin(pi * progress), so the path lands
 * exactly on the live target at progress = 1 with no discontinuity.
 */
function applyTransitionShape(style, p, i, pool, bx, by, out) {
  const mid = Math.sin(Math.PI * clamp(p, 0, 1));
  const cx = 0.5;
  const cy = 0.5;
  let dx = bx - cx;
  let dy = by - cy;
  const seed = pool.seedA[i];
  const grain = pool.seedB[i];
  if (style === 'dissolve') {
    const angle = pool.phase[i] + seed * TWO_PI;
    const radius = 0.05 + 0.18 * mid * (0.4 + grain);
    out[0] = bx + Math.cos(angle) * radius * mid;
    out[1] = by + Math.sin(angle) * radius * mid * 0.8;
    return;
  }
  if (style === 'attract') {
    const swirl = mid * (0.9 + seed * 0.75);
    const c = Math.cos(swirl);
    const s = Math.sin(swirl);
    const pull = 1 - 0.28 * mid;
    out[0] = cx + (dx * c - dy * s) * pull + Math.cos(pool.phase[i]) * 0.014 * mid;
    out[1] = cy + (dx * s + dy * c) * pull + Math.sin(pool.phase[i]) * 0.014 * mid;
    return;
  }
  if (style === 'gather') {
    const pull = 1 - 0.74 * mid;
    const swirl = mid * (1.5 + seed * 0.8);
    const c = Math.cos(swirl);
    const s = Math.sin(swirl);
    out[0] = cx + (dx * c - dy * s) * pull;
    out[1] = cy + (dx * s + dy * c) * pull * 0.92;
    return;
  }
  if (style === 'expand') {
    const push = 1 + 0.62 * mid;
    const angle = mid * 0.35 * (seed - 0.5);
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    out[0] = cx + (dx * c - dy * s) * push;
    out[1] = cy + (dx * s + dy * c) * push;
    return;
  }
  if (style === 'vortex') {
    const spin = mid * (2.6 + seed * 2.4);
    const pull = 1 - 0.58 * mid;
    const c = Math.cos(spin);
    const s = Math.sin(spin);
    out[0] = cx + (dx * c - dy * s) * pull;
    out[1] = cy + (dx * s + dy * c) * pull;
    return;
  }
  if (style === 'converge') {
    const pull = 1 - 0.55 * mid;
    const spin = mid * 0.22 * (seed - 0.5);
    const c = Math.cos(spin);
    const s = Math.sin(spin);
    out[0] = cx + (dx * c - dy * s) * pull;
    out[1] = cy + (dx * s + dy * c) * pull;
    return;
  }
  out[0] = bx;
  out[1] = by;
}

function updateTransitionPositions(pool, style, progress, count) {
  const shaped = [0, 0];
  const e = easeInOut(progress);
  for (let i = 0; i < count; i += 1) {
    const bx = mix(pool.fromX[i], pool.tx[i], e);
    const by = mix(pool.fromY[i], pool.ty[i], e);
    applyTransitionShape(style, progress, i, pool, bx, by, shaped);
    const desiredX = shaped[0];
    const desiredY = shaped[1];
    pool.tx[i] = desiredX;
    pool.ty[i] = desiredY;
  }
}

/* --------------------------------------------------------------------------
 * Existing core scenes
 * ------------------------------------------------------------------------ */

function cosmicParticleStyle(pool, params) {
  return {
    colorFor: (i) => (pool.tone[i] === 0 ? params.colorA ?? 'violet' : params.colorB ?? 'honey'),
    brightness: (0.3 + 0.5 * clamp(Number(params.intensity) || 0, 0, 100) / 100) * 0.85,
    sizeScale: 0.6 + 0.9,
    trail: clamp(Number(params.trail) || 0, 0, 100) / 100,
  };
}

function sampleCosmicGravity(pool, params, time, W, H) {
  const orbital = clamp(Number(params.orbital) || 0, 0, 1);
  const gravity = clamp(Number(params.gravity) || 0, 0.2, 1.8);
  const fit = aspectFit(W, H);
  const squash = 1 - 0.05 * (gravity - 0.9);
  for (let i = 0; i < pool.count; i += 1) {
    const a = pool.seedA[i];
    const r0 = pool.seedB[i];
    const radius = (0.07 + Math.sqrt(r0) * 0.42) * squash;
    const angle = a * TWO_PI + time * orbital * (0.18 + 0.42 / (radius + 0.22));
    pool.tx[i] = 0.5 + Math.cos(angle) * radius * fit;
    pool.ty[i] = 0.5 + Math.sin(angle) * radius * 0.74;
  }
}

function drawCosmicGravity(ctx, pool, params, W, H, background, time, info) {
  const intensity = clamp(Number(params.intensity) || 0, 0, 100) / 100;
  const trail = clamp(Number(params.trail) || 0, 0, 100) / 100;
  const colorA = params.colorA ?? 'violet';
  const colorB = params.colorB ?? 'honey';
  drawBackground(ctx, W, H, background, colorA, intensity * 100);
  const count = info.renderCount;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < count; i += 1) {
    const x = pool.x[i] * W;
    const y = pool.y[i] * H;
    const color = pool.tone[i] === 0 ? colorA : colorB;
    const brightness = (0.3 + 0.5 * intensity) * (0.72 + 0.28 * Math.sin(time * 1.4 + pool.phase[i]));
    if (trail > 0.02) {
      const vx = pool.vx[i] * W;
      const vy = pool.vy[i] * H;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x - vx * trail * 0.075, y - vy * trail * 0.075);
      ctx.strokeStyle = rgba(color, brightness * 0.42);
      ctx.lineWidth = Math.max(0.6, (0.35 + pool.size[i] * 0.45) * (W / 640));
      ctx.stroke();
    }
    const s = Math.max(1, (0.6 + pool.size[i] * 1.5) * (W / 640));
    ctx.fillStyle = rgba(color, brightness * 0.85);
    ctx.fillRect(x - s / 2, y - s / 2, s, s);
    if (i % 17 === 0) {
      ctx.fillStyle = rgba('wax', brightness * 0.68);
      ctx.fillRect(x - s * 0.75, y - s * 0.75, s * 1.5, s * 1.5);
    }
  }
  ctx.restore();
}

function networkParticleStyle(pool, params) {
  return {
    colorFor: (i) => (pool.tone[i] === 0 ? params.colorA ?? 'honey' : params.colorB ?? 'violet'),
    brightness: 0.7,
    sizeScale: 1,
    trail: 0,
  };
}

function sampleEmergentNetwork(pool, params, time, W, H) {
  const drift = clamp(Number(params.drift) || 0, 0, 1);
  for (let i = 0; i < pool.count; i += 1) {
    const baseX = 0.08 + pool.seedA[i] * 0.84;
    const baseY = 0.08 + pool.seedB[i] * 0.84;
    const p = pool.phase[i];
    const wobble = drift * 0.045;
    const span = 0.7 + pool.size[i] * 0.5;
    let x = baseX + Math.sin(time * 0.33 * span + p) * wobble;
    let y = baseY + Math.cos(time * 0.27 * span + p * 1.3) * wobble;
    x = 0.08 + ((((x - 0.08) % 0.84) + 0.84) % 0.84);
    y = 0.08 + ((((y - 0.08) % 0.84) + 0.84) % 0.84);
    pool.tx[i] = x;
    pool.ty[i] = y;
  }
}

function drawEmergentNetwork(ctx, pool, params, W, H, background, time, info) {
  const intensity = clamp(Number(params.intensity) || 0, 0, 100) / 100;
  const glow = clamp(Number(params.glow) || 0, 0, 100) / 100;
  const linkRadius = clamp(Number(params.linkRadius) || 0.28, 0.12, 0.5);
  const nodeSize = clamp(Number(params.nodeSize) || 1.2, 0.5, 2.5);
  const colorA = params.colorA ?? 'honey';
  const colorB = params.colorB ?? 'violet';
  drawBackground(ctx, W, H, background, colorA, intensity * 100);
  const count = info.renderCount;
  const minDim = Math.min(W, H);
  const linkPx = linkRadius * minDim;
  const cellPx = Math.max(8, linkPx);
  const cols = Math.max(1, Math.ceil(W / cellPx));
  const rows = Math.max(1, Math.ceil(H / cellPx));
  const buckets = new Map();
  const px = info.px;
  const py = info.py;
  for (let i = 0; i < count; i += 1) {
    const x = pool.x[i] * W;
    const y = pool.y[i] * H;
    px[i] = x;
    py[i] = y;
    const key = `${Math.min(cols - 1, Math.floor(x / cellPx))},${Math.min(rows - 1, Math.floor(y / cellPx))}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = [];
      buckets.set(key, bucket);
    }
    bucket.push(i);
  }
  const maxLinks = Math.min(MAX_POOL_LINKS, SCENE_RENDERERS['emergent-network'].maxLinks);
  let linkCount = 0;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineWidth = Math.max(0.6, 0.7 * (W / 960));
  for (let i = 0; i < count && linkCount < maxLinks; i += 1) {
    const x = px[i];
    const y = py[i];
    const cx = Math.min(cols - 1, Math.floor(x / cellPx));
    const cy = Math.min(rows - 1, Math.floor(y / cellPx));
    for (let ox = -1; ox <= 1 && linkCount < maxLinks; ox += 1) {
      for (let oy = -1; oy <= 1 && linkCount < maxLinks; oy += 1) {
        const list = buckets.get(`${cx + ox},${cy + oy}`);
        if (!list) continue;
        for (const j of list) {
          if (j <= i) continue;
          const dx = x - px[j];
          const dy = y - py[j];
          const d2 = dx * dx + dy * dy;
          if (d2 > linkPx * linkPx || d2 < 1) continue;
          const distance = Math.sqrt(d2);
          const alpha = (1 - distance / linkPx) * (0.08 + 0.3 * intensity) * (pool.tone[i] === 0 ? 1 : 0.8);
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(px[j], py[j]);
          ctx.strokeStyle = rgba(pool.tone[i] === 0 ? colorA : colorB, alpha);
          ctx.stroke();
          pool.links[linkCount * 2] = i;
          pool.links[linkCount * 2 + 1] = j;
          linkCount += 1;
          if (linkCount >= maxLinks) break;
        }
      }
    }
  }
  for (let i = 0; i < count; i += 1) {
    const color = pool.tone[i] === 0 ? colorA : colorB;
    const pulse = 0.65 + 0.35 * Math.sin(time * 1.1 + pool.phase[i]);
    const r = Math.max(1, (1.0 + pool.size[i] * 1.8) * nodeSize * (minDim / 540));
    if (glow > 0.05) {
      const halo = ctx.createRadialGradient(px[i], py[i], 0, px[i], py[i], r * 4.2);
      halo.addColorStop(0, rgba(color, 0.22 * glow * pulse * intensity));
      halo.addColorStop(1, rgba(color, 0));
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(px[i], py[i], r * 4.2, 0, TWO_PI);
      ctx.fill();
    }
    ctx.fillStyle = rgba(color, 0.48 + 0.42 * pulse * intensity);
    ctx.beginPath();
    ctx.arc(px[i], py[i], r, 0, TWO_PI);
    ctx.fill();
  }
  ctx.restore();
  return linkCount;
}

function resonanceParticleStyle(pool, params) {
  const colorA = params.colorA ?? 'honey';
  const colorB = params.colorB ?? 'lavender';
  return {
    colorFor: (i) => (i % 2 === 0 ? colorA : colorB),
    brightness: 0.6,
    sizeScale: 1,
    trail: 0,
  };
}

function resonanceDisplacement(x, y, params, time) {
  const sep = clamp(Number(params.separation) || 0.3, 0.15, 0.55) * 0.5;
  const freq = clamp(Number(params.frequency) || 1.4, 0.5, 4);
  const damping = clamp(Number(params.damping) || 0.45, 0.1, 1.2);
  const amp = clamp(Number(params.waveAmp) || 0.14, 0.05, 0.3);
  const d1 = Math.hypot(x - sep, y);
  const d2 = Math.hypot(x + sep, y);
  const k = 6.5 * freq;
  const w = time * (0.7 + freq * 0.35);
  const wave1 = Math.sin(k * d1 - w);
  const wave2 = Math.sin(k * d2 - w);
  const falloff = Math.exp(-damping * 2.2 * Math.hypot(x, y));
  return { value: (wave1 + wave2) * 0.5 * amp * falloff, phase: (wave1 + wave2) * 0.5 };
}

function sampleResonanceField(pool, params, time, W, H) {
  const fit = aspectFit(W, H);
  for (let i = 0; i < pool.count; i += 1) {
    const angle = pool.seedA[i] * TWO_PI + time * 0.01;
    const baseR = pool.seedB[i] * 0.46;
    const wave = resonanceDisplacement(Math.cos(angle) * baseR, Math.sin(angle) * baseR * 0.78, params, time);
    const r = Math.max(0.01, baseR + wave.value * 0.45);
    pool.tx[i] = 0.5 + Math.cos(angle) * r * fit;
    pool.ty[i] = 0.5 + Math.sin(angle) * r * 0.78;
  }
}

function drawResonanceField(ctx, pool, params, W, H, background, time, info) {
  const intensity = clamp(Number(params.intensity) || 0, 0, 100) / 100;
  const colorA = params.colorA ?? 'honey';
  const colorB = params.colorB ?? 'lavender';
  const sep = clamp(Number(params.separation) || 0.3, 0.15, 0.55) * 0.5;
  drawBackground(ctx, W, H, background, colorA, intensity * 100);
  const cx = W * 0.5;
  const cy = H * 0.5;
  const scale = Math.min(W, H) * 1.08;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let ring = 1; ring <= 3; ring += 1) {
    const phase = (time * (0.35 + ring * 0.08)) % 1;
    const radius = (ring * 0.14 + phase * 0.26) * scale;
    const alpha = (1 - phase) * 0.1 * intensity;
    for (const sign of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(cx + sign * sep * scale, cy, radius, 0, TWO_PI);
      ctx.strokeStyle = rgba(sign < 0 ? colorA : colorB, alpha);
      ctx.lineWidth = Math.max(0.7, 1.1 * (W / 960));
      ctx.stroke();
    }
  }
  for (const [sign, color] of [
    [-1, colorA],
    [1, colorB],
  ]) {
    const sx = cx + sign * sep * scale;
    const glow = ctx.createRadialGradient(sx, cy, 0, sx, cy, Math.min(W, H) * 0.11);
    glow.addColorStop(0, rgba(color, 0.28 * intensity));
    glow.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(sx, cy, Math.min(W, H) * 0.11, 0, TWO_PI);
    ctx.fill();
  }
  const count = info.renderCount;
  for (let i = 0; i < count; i += 1) {
    const x = pool.x[i] * W;
    const y = pool.y[i] * H;
    const wave = resonanceDisplacement((x / W - 0.5) * 1.1, (y / H - 0.5) * 0.9, params, time);
    const color = wave.phase >= 0 ? colorA : colorB;
    const brightness = (0.3 + 0.5 * intensity) * (0.58 + 0.42 * Math.abs(wave.phase));
    const s = Math.max(1, (0.65 + pool.size[i] * 1.35) * (W / 640));
    ctx.fillStyle = rgba(color, brightness * 0.82);
    ctx.fillRect(x - s / 2, y - s / 2, s, s);
  }
  ctx.restore();
}

function drawBackground(ctx, W, H, background, colorA, intensity) {
  ctx.globalCompositeOperation = 'source-over';
  ctx.clearRect(0, 0, W, H);
  if (background && background !== 'transparent') {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, W, H);
  }
  const cx = W * 0.5;
  const cy = H * 0.5;
  const radius = Math.max(W, H) * 0.58;
  const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
  glow.addColorStop(0, rgba(colorA, 0.08 * (clamp(intensity, 0, 100) / 100)));
  glow.addColorStop(0.55, rgba(colorA, 0.025 * (clamp(intensity, 0, 100) / 100)));
  glow.addColorStop(1, rgba(colorA, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);
}


/* --------------------------------------------------------------------------
 * Biological Living Worlds pack (illustrative educational teaching models)
 * ------------------------------------------------------------------------ */

function smoothStep(u) {
  const p = clamp(u, 0, 1);
  return p * p * (3 - 2 * p);
}

function hash01(n) {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

function myceliumGraph(pool) {
  const cached = pool.cache.get('mycelium-graph');
  if (cached) return cached;
  const segments = [];
  let serial = 0;
  const roots = [0.14, 0.37, 0.64, 0.86];
  const branch = (x, y, angle, len, depth, maxDepth, root) => {
    if (depth > maxDepth || len < 0.016 || segments.length >= 420) return;
    const id = ++serial;
    const nx = clamp(x + Math.cos(angle) * len, 0.035, 0.965);
    const ny = clamp(y + Math.sin(angle) * len, 0.29, 0.95);
    if (Math.hypot(nx - x, ny - y) < 0.012) return;
    const bend = (hash01(id + 88) - 0.5) * len * 0.75;
    segments.push({
      x,
      y,
      nx,
      ny,
      cx: (x + nx) / 2 - Math.sin(angle) * bend,
      cy: (y + ny) / 2 + Math.cos(angle) * bend,
      depth,
      root,
      id,
    });
    const delta = 0.34 + hash01(id + 189) * 0.52;
    branch(nx, ny, angle - delta, len * (0.68 + hash01(id + 82) * 0.19), depth + 1, maxDepth, root);
    branch(nx, ny, angle + delta * 0.87, len * (0.70 + hash01(id + 46) * 0.17), depth + 1, maxDepth, root);
    if (depth < 3 && id % 2 === 0) {
      branch(nx, ny, angle + (hash01(id + 7) - 0.5) * 0.4, len * 0.79, depth + 1, maxDepth, root);
    }
  };
  roots.forEach((x, i) => {
    for (let j = 0; j < 3; j += 1) {
      const a = -Math.PI * 0.5 + (j - 1) * 0.86 + (hash01(i * 13 + j) - 0.5) * 0.18;
      branch(x, 0.91, a, 0.145 + (i % 2) * 0.012, 0, 4, i);
    }
  });
  const graph = Uint16Array.from([segments.length]);
  pool.cache.set('mycelium-graph', segments);
  void graph;
  return segments;
}

function myceliumAge(time, params) {
  const growthRate = clamp(Number(params.growthRate) || 1, 0.2, 3);
  return 0.55 + time * 0.5 * growthRate;
}

function myceliumBranchGrowth(seg, age) {
  return smoothStep(clamp((age - seg.depth * 0.67 - (seg.root % 2) * 0.15) / 1.4, 0, 1));
}

function sampleMycelium(pool, params, time, W, H) {
  const segments = myceliumGraph(pool);
  if (segments.length === 0) return;
  const age = myceliumAge(time, params);
  const connection = clamp(Number(params.connection) || 0, 0, 100) / 100;
  const attraction = clamp(Number(params.attraction) || 0, 0, 100) / 100;
  const dispersion = clamp(Number(params.dispersion) || 0, 0, 100) / 100;
  const fit = aspectFit(W, H);
  const pulseSpeed = 0.08 + connection * 0.08;
  for (let i = 0; i < pool.count; i += 1) {
    const seg = segments[Math.min(segments.length - 1, Math.floor(pool.seedA[i] * segments.length))];
    const grow = myceliumBranchGrowth(seg, age);
    const pulse = (pool.seedB[i] + time * pulseSpeed) % 1;
    const p = grow * pulse;
    const inv = 1 - p;
    let x = inv * inv * seg.x + 2 * inv * p * seg.cx + p * p * seg.nx;
    let y = inv * inv * seg.y + 2 * inv * p * seg.cy + p * p * seg.ny;
    // Attraction converges the network gently toward the central colony while
    // dispersion adds bounded organic jitter around the branch.
    const conv = attraction * 0.055 * Math.sin(p * Math.PI);
    x = mix(x, 0.5, conv);
    y = mix(y, 0.54, conv);
    const jitter = dispersion * 0.03;
    x += Math.cos(pool.phase[i]) * jitter;
    y += Math.sin(pool.phase[i]) * jitter;
    pool.tx[i] = 0.5 + (x - 0.5) * fit;
    pool.ty[i] = y;
  }
}

function drawMycelium(ctx, pool, params, W, H, background, time, info) {
  const intensity = clamp(Number(params.intensity) || 0, 0, 100) / 100;
  const connection = clamp(Number(params.connection) || 0, 0, 100) / 100;
  const colorA = params.colorA ?? 'amber';
  const colorB = params.colorB ?? 'lavender';
  const colors = [colorA, colorB, 'emerald', params.colorA ?? 'amber'];
  drawBackground(ctx, W, H, background, colorA, intensity * 100);
  const segments = myceliumGraph(pool);
  const age = myceliumAge(time, params);
  const scale = Math.min(W, H) * (W / Math.max(1, H) > 1.2 ? 1.12 : 1.35);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  // Branch filaments (bounded by cached segment graph).
  for (let s = 0; s < segments.length; s += 1) {
    const seg = segments[s];
    const grow = myceliumBranchGrowth(seg, age);
    if (grow <= 0.001) continue;
    const ex = mix(seg.x, seg.nx, grow);
    const ey = mix(seg.y, seg.ny, grow);
    const cx = mix(seg.x, seg.cx, grow);
    const cy = mix(seg.y, seg.cy, grow);
    const color = colors[seg.root % colors.length];
    const width = Math.max(0.65, (3.4 - seg.depth * 0.5) * (W / 960));
    // Approximate the quadratic bend with three linear spans (bounded cost,
    // works with simple 2D contexts).
    ctx.beginPath();
    ctx.moveTo(seg.x * W, seg.y * H);
    const mx = 0.5 * seg.x + 0.5 * cx;
    const my = 0.5 * seg.y + 0.5 * cy;
    const nx1 = 0.5 * cx + 0.5 * ex;
    const ny1 = 0.5 * cy + 0.5 * ey;
    ctx.lineTo(mx * W, my * H);
    ctx.lineTo(nx1 * W, ny1 * H);
    ctx.lineTo(ex * W, ey * H);
    ctx.strokeStyle = rgba(color, (0.16 + 0.3 * connection) * (0.55 - seg.depth * 0.04));
    ctx.lineWidth = width * 3.2;
    ctx.stroke();
    ctx.strokeStyle = rgba(color, 0.42 + 0.28 * connection - seg.depth * 0.035);
    ctx.lineWidth = width;
    ctx.stroke();
    if (seg.depth >= 2 && seg.id % 5 === 0 && grow > 0.65) {
      const phase = (time * (0.2 + connection * 0.15) + hash01(seg.id)) % 1;
      const p = phase * grow;
      const inv = 1 - p;
      const px = inv * inv * seg.x + 2 * inv * p * seg.cx + p * p * seg.nx;
      const py = inv * inv * seg.y + 2 * inv * p * seg.cy + p * p * seg.ny;
      ctx.beginPath();
      ctx.arc(px * W, py * H, Math.max(1.2, 1.9 * (W / 960)), 0, TWO_PI);
      ctx.fillStyle = rgba('wax', 0.78 * intensity);
      ctx.fill();
    }
  }
  // Root glow anchors.
  const rootsX = [0.14, 0.37, 0.64, 0.86];
  for (let j = 0; j < rootsX.length; j += 1) {
    const x = rootsX[j] * W;
    const y = 0.91 * H;
    const rad = Math.min(W, H) * 0.045;
    const glow = ctx.createRadialGradient(x, y, 0, x, y, rad);
    glow.addColorStop(0, rgba(colors[j % colors.length], 0.34 * intensity));
    glow.addColorStop(1, rgba(colors[j % colors.length], 0));
    ctx.fillStyle = glow;
    ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    ctx.beginPath();
    ctx.arc(x, y, Math.max(1.5, 3.4 * (W / 960)), 0, TWO_PI);
    ctx.fillStyle = rgba(colors[j % colors.length], 0.86);
    ctx.fill();
  }
  // Particles travelling along filaments.
  const count = info.renderCount;
  for (let i = 0; i < count; i += 1) {
    const x = pool.x[i] * W;
    const y = pool.y[i] * H;
    const color = pool.tone[i] === 0 ? colorA : colorB;
    const pulse = 0.55 + 0.45 * Math.sin(time * 1.4 + pool.phase[i]);
    const s = Math.max(1, (0.7 + pool.size[i] * 1.2) * (W / 960));
    ctx.fillStyle = rgba(color, (0.42 + 0.35 * intensity) * pulse);
    ctx.fillRect(x - s / 2, y - s / 2, s, s);
  }
  ctx.restore();
  void scale;
}

const MEMBRANE_CHANNELS = [-0.48, 1.18, 2.75];

function membranePoint(g, angle, offset, zoom, W, H) {
  const phase = g.phase;
  const wav = 1 + 0.024 * Math.sin(angle * 5 + phase) + 0.018 * Math.sin(angle * 9 - phase * 0.7);
  const aspect = W / Math.max(1, H);
  const xr = g.rx * zoom;
  const yr = g.ry * zoom;
  const offScale = offset * (aspect > 1.2 ? 1 : 1 / aspect);
  return [
    g.cx + (xr * wav + offScale) * Math.cos(angle),
    g.cy + (yr * wav + offset) * Math.sin(angle),
  ];
}

function membraneGeometry(time, params) {
  const fluidity = clamp(Number(params.fluidity) || 0, 0, 100) / 100;
  const zoom = clamp(Number(params.zoom) || 1, 0.6, 1.8);
  return {
    cx: 0.5,
    cy: 0.54,
    rx: Math.min(0.36, 0.57 * (0.63 * 0.75)) * zoom,
    ry: 0.255 * zoom,
    phase: time * (0.18 + fluidity * 0.44),
  };
}

function channelActive(index, params) {
  const permeability = clamp(Number(params.permeability) || 0, 0, 100) / 100;
  const thresholds = [0.18, 0.45, 0.72];
  return permeability >= thresholds[index] * 0.9;
}

function sampleMembrane(pool, params, time, W, H) {
  const g = membraneGeometry(time, params);
  const fluidity = clamp(Number(params.fluidity) || 0, 0, 100) / 100;
  const transport = clamp(Number(params.transport) || 0, 0, 100) / 100;
  const zoom = clamp(Number(params.zoom) || 1, 0.6, 1.8);
  const aspect = W / Math.max(1, H);
  for (let i = 0; i < pool.count; i += 1) {
    const u = pool.seedA[i];
    const v = pool.seedB[i];
    const q = pool.phase[i] / TWO_PI;
    const mode = i % 8;
    let x;
    let y;
    if (mode < 5) {
      const angle = u * TWO_PI;
      const side = mode % 2 === 0 ? -1 : 1;
      const offset = side * (0.018 + fluidity * 0.006 + (q - 0.5) * 0.004);
      [x, y] = membranePoint(g, angle, offset, zoom, W, H);
    } else if (mode === 5) {
      const channelIndex = Math.floor(v * MEMBRANE_CHANNELS.length);
      const channel = MEMBRANE_CHANNELS[channelIndex];
      const active = channelActive(channelIndex, params);
      const phase = (u + time * (0.12 + transport * 0.22)) % 1;
      const offset = active ? 0.14 - phase * 0.28 : (phase < 0.5 ? 0.13 : 0.09);
      [x, y] = membranePoint(g, channel + (q - 0.5) * 0.06, offset, zoom, W, H);
    } else if (mode === 6) {
      const angle = u * TWO_PI + time * 0.05;
      const rr = Math.sqrt(v) * 0.74;
      x = g.cx + Math.cos(angle) * g.rx * rr;
      y = g.cy + Math.sin(angle) * g.ry * rr;
    } else {
      const angle = u * TWO_PI - time * 0.03;
      const rr = 1.18 + Math.sqrt(v) * 0.55;
      x = g.cx + Math.cos(angle) * g.rx * rr;
      y = g.cy + Math.sin(angle) * g.ry * rr;
    }
    if (aspect > 1.15) x = 0.5 + (x - 0.5) * 0.9;
    pool.tx[i] = clamp(x, 0.015, 0.985);
    pool.ty[i] = clamp(y, 0.02, 0.98);
  }
}

function drawMembrane(ctx, pool, params, W, H, background, time, info) {
  const intensity = clamp(Number(params.intensity) || 0, 0, 100) / 100;
  const permeability = clamp(Number(params.permeability) || 0, 0, 100) / 100;
  const fluidity = clamp(Number(params.fluidity) || 0, 0, 100) / 100;
  const transport = clamp(Number(params.transport) || 0, 0, 100) / 100;
  const zoom = clamp(Number(params.zoom) || 1, 0.6, 1.8);
  const colorA = params.colorA ?? 'cyan';
  const colorB = params.colorB ?? 'emerald';
  drawBackground(ctx, W, H, background, colorA, intensity * 100);
  const g = membraneGeometry(time, params);
  const cx = g.cx * W;
  const cy = g.cy * H;
  const radius = Math.max(g.rx * W, g.ry * H);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const fill = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(1, radius));
  fill.addColorStop(0, rgba(colorA, 0.14 * intensity));
  fill.addColorStop(0.72, rgba(colorB, 0.1 * intensity));
  fill.addColorStop(1, rgba(colorA, 0));
  ctx.fillStyle = fill;
  ctx.beginPath();
  const samples = 96;
  for (let n = 0; n <= samples; n += 1) {
    const angle = (n / samples) * TWO_PI;
    const pt = membranePoint(g, angle, -0.017, zoom, W, H);
    const px = pt[0] * W;
    const py = pt[1] * H;
    if (n === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.fill();
  // Phospholipid heads on inner and outer leaflets, leaving channel gaps.
  for (const side of [-1, 1]) {
    const color = side < 0 ? colorA : colorB;
    for (let i = 0; i < 76; i += 1) {
      const angle = (i / 76) * TWO_PI;
      let nearChannel = false;
      for (let c = 0; c < MEMBRANE_CHANNELS.length; c += 1) {
        const diff = Math.atan2(
          Math.sin(angle - MEMBRANE_CHANNELS[c]),
          Math.cos(angle - MEMBRANE_CHANNELS[c]),
        );
        if (Math.abs(diff) < 0.12) nearChannel = true;
      }
      if (nearChannel) continue;
      const pt = membranePoint(g, angle, side * (0.018 + fluidity * 0.004), zoom, W, H);
      const r = Math.max(1.2, 2.7 * (W / 960));
      ctx.beginPath();
      ctx.arc(pt[0] * W, pt[1] * H, r, 0, TWO_PI);
      ctx.fillStyle = rgba(color, 0.42 + 0.32 * intensity);
      ctx.fill();
    }
  }
  // Selective transport channels.
  for (let j = 0; j < MEMBRANE_CHANNELS.length; j += 1) {
    const channel = MEMBRANE_CHANNELS[j];
    const active = channelActive(j, params);
    const pt = membranePoint(g, channel, 0, zoom, W, H);
    const channelColor = active ? 'lavender' : 'wax';
    const r = Math.max(2, 4.2 * (W / 960));
    ctx.beginPath();
    ctx.arc(pt[0] * W, pt[1] * H, r, 0, TWO_PI);
    ctx.fillStyle = rgba(channelColor, active ? 0.72 : 0.24);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(pt[0] * W, pt[1] * H, r * 1.7, 0, TWO_PI);
    ctx.strokeStyle = rgba(channelColor, active ? 0.36 : 0.12);
    ctx.lineWidth = Math.max(0.7, 1.1 * (W / 960));
    ctx.stroke();
    if (active) {
      const phase = (time * (0.12 + transport * 0.2) + j * 0.29) % 1;
      const pass = membranePoint(g, channel, 0.13 - phase * 0.26, zoom, W, H);
      ctx.beginPath();
      ctx.arc(pass[0] * W, pass[1] * H, Math.max(1.4, 3.1 * (W / 960)), 0, TWO_PI);
      ctx.fillStyle = rgba('wax', 0.62 + 0.25 * permeability);
      ctx.fill();
    }
  }
  // Interior drift molecules.
  for (let i = 0; i < 20; i += 1) {
    const angle = i * 2.39996 + time * 0.11 * (0.4 + fluidity);
    const rr = Math.sqrt(hash01(i + 44)) * 0.64;
    const x = cx + Math.cos(angle) * g.rx * W * rr;
    const y = cy + Math.sin(angle) * g.ry * H * rr;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(0.8, (1.1 + (i % 3) * 0.45) * (W / 960)), 0, TWO_PI);
    ctx.fillStyle = rgba(colorB, 0.42 * intensity);
    ctx.fill();
  }
  // Persistent particles (transport + membrane + interior/exterior).
  const count = info.renderCount;
  for (let i = 0; i < count; i += 1) {
    const x = pool.x[i] * W;
    const y = pool.y[i] * H;
    const color = pool.tone[i] === 0 ? colorA : colorB;
    const pulse = 0.6 + 0.4 * Math.sin(time * 1.2 + pool.phase[i]);
    const s = Math.max(1, (0.65 + pool.size[i] * 1.25) * (W / 960));
    ctx.fillStyle = rgba(color, (0.34 + 0.38 * intensity) * pulse);
    ctx.fillRect(x - s / 2, y - s / 2, s, s);
  }
  ctx.restore();
}

const MICROBE_BASES = [
  { x: 0.23, y: 0.47, w: 0.2, h: 0.087, a: -0.38, k: 0 },
  { x: 0.72, y: 0.42, w: 0.17, h: 0.076, a: 0.6, k: 1 },
  { x: 0.44, y: 0.72, w: 0.22, h: 0.088, a: 0.17, k: 2 },
  { x: 0.81, y: 0.74, w: 0.14, h: 0.069, a: -0.58, k: 3 },
  { x: 0.15, y: 0.75, w: 0.1, h: 0.073, a: 0.9, k: 4 },
  { x: 0.52, y: 0.3, w: 0.12, h: 0.062, a: 1.12, k: 5 },
];

function updateMicrobePoses(pool, params, time) {
  const swim = clamp(Number(params.swimSpeed) || 0.8, 0.1, 2.5);
  const attraction = clamp(Number(params.attraction) || 0, 0, 100) / 100;
  const dispersion = clamp(Number(params.dispersion) || 0, 0, 100) / 100;
  const zoom = clamp(Number(params.zoom) || 1, 0.6, 1.8);
  const poses = pool.microbePoses;
  for (let i = 0; i < MICROBE_BASES.length; i += 1) {
    const m = MICROBE_BASES[i];
    const phase = m.k * 2.12;
    let px = m.x + Math.sin(time * 0.35 * swim + phase) * (0.02 + dispersion * 0.018);
    let py = m.y + Math.cos(time * 0.39 * swim + phase) * (0.018 + dispersion * 0.016);
    // Illustrative attraction/avoidance field around the centre.
    const dx = 0.5 - px;
    const dy = 0.5 - py;
    const dist = Math.hypot(dx, dy) + 0.001;
    const pull = (attraction - dispersion * 0.55) * 0.11;
    px += (dx / dist) * pull;
    py += (dy / dist) * pull;
    px = 0.5 + (px - 0.5) * zoom;
    py = 0.5 + (py - 0.5) * zoom;
    const angle = m.a + Math.sin(time * 0.32 * swim + phase) * (0.18 + dispersion * 0.12);
    const offset = i * 6;
    poses[offset] = px;
    poses[offset + 1] = py;
    poses[offset + 2] = m.w * zoom;
    poses[offset + 3] = m.h * zoom;
    poses[offset + 4] = angle;
    poses[offset + 5] = m.k;
  }
}

function sampleMicrobialWorld(pool, params, time, W, H) {
  updateMicrobePoses(pool, params, time);
  const poses = pool.microbePoses;
  const aspect = W / Math.max(1, H);
  for (let i = 0; i < pool.count; i += 1) {
    const u = pool.seedA[i];
    const v = pool.seedB[i];
    const q = pool.phase[i] / TWO_PI;
    const oi = Math.min(MICROBE_BASES.length - 1, Math.floor(u * MICROBE_BASES.length));
    const base = oi * 6;
    const ox = poses[base];
    const oy = poses[base + 1];
    const w = poses[base + 2];
    const h = poses[base + 3];
    const angle = poses[base + 4];
    let lx;
    let ly;
    if (i % 5 === 0) {
      lx = (v - 0.5) * 1.8;
      ly = Math.sin(q * 8 + time * 0.9) * 0.58;
    } else {
      const a = q * TWO_PI;
      const rad = Math.sqrt(v);
      lx = Math.cos(a) * rad * 0.44;
      ly = Math.sin(a) * rad * 0.36;
    }
    const x = ox + Math.cos(angle) * lx * w * (aspect > 1.2 ? 0.9 : 1.1) - Math.sin(angle) * ly * h * 2.2;
    const y = oy + Math.sin(angle) * lx * w * (aspect > 1.2 ? 0.9 : 1.1) + Math.cos(angle) * ly * h * 2.2;
    pool.tx[i] = clamp(x, 0.02, 0.98);
    pool.ty[i] = clamp(y, 0.02, 0.98);
  }
}

function drawMicrobialWorld(ctx, pool, params, W, H, background, time, info) {
  const intensity = clamp(Number(params.intensity) || 0, 0, 100) / 100;
  const division = clamp(Number(params.division) || 0, 0, 100) / 100;
  const depth = clamp(Number(params.depth) || 0, 0, 100) / 100;
  const colorA = params.colorA ?? 'cyan';
  const colorB = params.colorB ?? 'emerald';
  const colors = [colorA, colorB, 'rose', 'lavender', 'emerald', 'wax'];
  drawBackground(ctx, W, H, background, colorA, intensity * 100);
  updateMicrobePoses(pool, params, time);
  const poses = pool.microbePoses;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < MICROBE_BASES.length; i += 1) {
    const base = i * 6;
    const ox = poses[base] * W;
    const oy = poses[base + 1] * H;
    const w = poses[base + 2] * W * (W > H ? 0.9 : 1.1);
    const h = poses[base + 3] * H * 2.2;
    const angle = poses[base + 4];
    const color = colors[i % colors.length];
    const depthFactor = 1 - depth * 0.45 * (0.5 + ((i * 37) % 10) / 20);
    const alpha = clamp((0.28 + 0.42 * intensity) * depthFactor, 0.08, 0.85);
    const bodyLength = w * 0.78;
    const dx = Math.cos(angle) * bodyLength * 0.5;
    const dy = Math.sin(angle) * bodyLength * 0.5;
    const splitting = i === 2 && division > 0.15 ? 0.5 + 0.5 * Math.sin(time * 0.55) : 0;
    const halves = splitting > 0.52 ? 2 : 1;
    for (let h2 = 0; h2 < halves; h2 += 1) {
      const shift = halves === 2 ? (h2 === 0 ? -1 : 1) * bodyLength * (0.18 + 0.08 * splitting) : 0;
      const sx = ox + Math.cos(angle + Math.PI / 2) * shift;
      const sy = oy + Math.sin(angle + Math.PI / 2) * shift;
      const endA = [sx - dx * (halves === 2 ? 0.62 : 1), sy - dy * (halves === 2 ? 0.62 : 1)];
      const endB = [sx + dx * (halves === 2 ? 0.62 : 1), sy + dy * (halves === 2 ? 0.62 : 1)];
      ctx.beginPath();
      ctx.moveTo(endA[0], endA[1]);
      ctx.lineTo(endB[0], endB[1]);
      ctx.strokeStyle = rgba(color, alpha);
      ctx.lineWidth = Math.max(2, h * 0.86);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(endA[0], endA[1], Math.max(1.5, h * 0.43), 0, TWO_PI);
      ctx.fillStyle = rgba(color, alpha);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(endB[0], endB[1], Math.max(1.5, h * 0.43), 0, TWO_PI);
      ctx.fill();
    }
    if (i !== 2 && halves === 1) {
      // Flagella-like wiggles behind the organism.
      ctx.strokeStyle = rgba(color, alpha * 0.55);
      ctx.lineWidth = Math.max(0.7, 1.1 * (W / 960));
      for (let j = 0; j < 3; j += 1) {
        ctx.beginPath();
        ctx.moveTo(ox - Math.cos(angle) * w * 0.42, oy - Math.sin(angle) * w * 0.42 + (j - 1) * h * 0.22);
        for (let n = 1; n <= 10; n += 1) {
          const u = n / 10;
          const px = ox - Math.cos(angle) * w * (0.42 + u * 0.5) + Math.sin(angle) * (j - 1) * h * 0.2;
          const py =
            oy -
            Math.sin(angle) * w * (0.42 + u * 0.5) +
            (j - 1) * h * 0.22 +
            Math.sin(u * 12 - time * 1.5 * clamp(Number(params.swimSpeed) || 0.8, 0.1, 2.5) + j) * h * 0.18 * u;
          ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
    }
  }
  const count = info.renderCount;
  for (let i = 0; i < count; i += 1) {
    const x = pool.x[i] * W;
    const y = pool.y[i] * H;
    const color = pool.tone[i] === 0 ? colorA : colorB;
    const pulse = 0.65 + 0.35 * Math.sin(time * 1.1 + pool.phase[i]);
    const s = Math.max(1, (0.6 + pool.size[i] * 1.1) * (W / 960));
    ctx.fillStyle = rgba(color, (0.34 + 0.34 * intensity) * pulse);
    ctx.fillRect(x - s / 2, y - s / 2, s, s);
  }
  ctx.restore();
}

function fallbackGlyphPoints(phrase) {
  const points = [];
  const chars = Math.max(1, phrase.length);
  for (let row = 0; row < 16; row += 1) {
    for (let col = 0; col < 46; col += 1) {
      const h = hash01(col * 13 + row * 71 + chars);
      if (h > 0.32) {
        points.push([0.12 + (col / 45) * 0.76, 0.2 + (row / 15) * 0.6 + (h - 0.5) * 0.03]);
      }
    }
  }
  return points;
}

function glyphPoints(pool, phrase, narrow) {
  const key = `glyph:${phrase}:${narrow ? 'narrow' : 'wide'}`;
  const cached = pool.cache.get(key);
  if (cached) return cached;
  let points = null;
  try {
    const doc = pool.doc;
    const canvas = doc?.createElement ? doc.createElement('canvas') : null;
    const g = canvas?.getContext ? canvas.getContext('2d', { willReadFrequently: true }) : null;
    if (g && typeof g.measureText === 'function' && typeof g.getImageData === 'function') {
      canvas.width = 1000;
      canvas.height = 290;
      let size = 132;
      g.font = `700 ${size}px Fraunces, Georgia, "Times New Roman", serif`;
      const words = phrase.split(' ');
      let lines = [phrase];
      if (narrow && words.length > 2) {
        const cut = Math.ceil(words.length / 2);
        lines = [words.slice(0, cut).join(' '), words.slice(cut).join(' ')];
      }
      while (size > 28) {
        g.font = `700 ${size}px Fraunces, Georgia, "Times New Roman", serif`;
        let widest = 0;
        for (const line of lines) widest = Math.max(widest, g.measureText(line).width);
        if (widest <= 910 && lines.length * size * 1.12 <= 242) break;
        size -= 4;
      }
      g.fillStyle = '#fff';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      lines.forEach((line, idx) => {
        g.fillText(line, 500, 145 + (idx - (lines.length - 1) / 2) * size * 1.1);
      });
      const data = g.getImageData(0, 0, 1000, 290).data;
      const found = [];
      for (let y = 0; y < 290; y += 3) {
        for (let x = 0; x < 1000; x += 3) {
          if (data[(y * 1000 + x) * 4 + 3] > 110) found.push([x / 1000, y / 290]);
        }
      }
      if (found.length > 0) points = found;
    }
  } catch {
    points = null;
  }
  if (!points || points.length === 0) points = fallbackGlyphPoints(phrase);
  pool.cache.set(key, points);
  // Keep cache bounded to a small number of phrases.
  if (pool.cache.size > 16) {
    const firstKey = pool.cache.keys().next().value;
    if (typeof firstKey === 'string' && firstKey.startsWith('glyph:')) pool.cache.delete(firstKey);
  }
  return points;
}

function sampleParticleTypography(pool, params, time, W, H) {
  const phrase = typeof params.phrase === 'string' ? params.phrase : 'CURIOSITY';
  const narrow = W / Math.max(1, H) < 1.25;
  const points = glyphPoints(pool, phrase, narrow);
  if (points.length === 0) return;
  const formation = clamp(Number(params.formation) || 0, 0, 100) / 100;
  const dispersion = clamp(Number(params.dispersion) || 0, 0, 100) / 100;
  const zoom = clamp(Number(params.zoom) || 1, 0.6, 1.8);
  const form = smoothStep(formation);
  const xScale = 0.86 * zoom;
  // Preserve the font's pixel aspect ratio rather than squashing the phrase.
  const yScale = xScale * (W / Math.max(1, H)) * 0.29 * (narrow ? 1.05 : 1);
  const count = Math.max(1, pool.count);
  for (let i = 0; i < pool.count; i += 1) {
    // Stratified coverage of glyph samples keeps every letter legible with a
    // bounded particle population while preserving index identity.
    const pointIndex = Math.min(points.length - 1, Math.floor((i / count) * points.length));
    const point = points[pointIndex];
    const jitter = dispersion * 0.007;
    const baseX = 0.5 + (point[0] - 0.5) * xScale + (pool.seedB[i] - 0.5) * jitter + Math.cos(pool.phase[i]) * jitter * 0.35;
    const baseY = 0.5 + (point[1] - 0.5) * yScale + (pool.phase[i] / TWO_PI - 0.5) * jitter * 0.7;
    const angle = pool.phase[i] + time * 0.16 * (0.5 + pool.seedB[i]);
    const driftR = 0.1 + pool.seedB[i] * 0.33;
    const driftX = 0.5 + Math.cos(angle) * driftR * aspectFit(W, H);
    const driftY = 0.5 + Math.sin(angle) * driftR * 0.7;
    // Slight shimmer keeps the phrase alive while preserving readability.
    const shimmer = formation > 0.4 ? Math.sin(time * 0.7 + pool.phase[i]) * 0.0018 : 0;
    pool.tx[i] = mix(driftX, baseX + shimmer, form);
    pool.ty[i] = mix(driftY, baseY, form);
  }
}

function drawParticleTypography(ctx, pool, params, W, H, background, time, info) {
  const intensity = clamp(Number(params.intensity) || 0, 0, 100) / 100;
  const formation = clamp(Number(params.formation) || 0, 0, 100) / 100;
  const colorA = params.colorA ?? 'wax';
  const colorB = params.colorB ?? 'honey';
  drawBackground(ctx, W, H, background, colorA, intensity * 100);
  const count = info.renderCount;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  // Subtle central glow behind the phrase.
  const glow = ctx.createRadialGradient(W * 0.5, H * 0.5, 0, W * 0.5, H * 0.5, Math.max(W, H) * 0.35);
  glow.addColorStop(0, rgba(colorB, 0.06 * intensity * formation));
  glow.addColorStop(1, rgba(colorB, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);
  for (let i = 0; i < count; i += 1) {
    const x = pool.x[i] * W;
    const y = pool.y[i] * H;
    const color = pool.tone[i] === 0 ? colorA : colorB;
    const pulse = 0.82 + 0.18 * Math.sin(time * 1.25 + pool.phase[i]);
    const s = Math.max(1.5, (1.05 + pool.size[i] * 0.7) * (W / 960) * (formation > 0.5 ? 1.1 : 1));
    ctx.fillStyle = rgba(color, (0.62 + 0.34 * intensity) * pulse);
    ctx.fillRect(x - s / 2, y - s / 2, s, s);
  }
  ctx.restore();
}

function buildFallback(doc, frame, block, reason) {
  const props = block.props ?? {};
  const wrap = el(doc, 'div', 'ws-living-fallback');
  wrap.appendChild(el(doc, 'strong', 'ws-living-fallback-title', props.title || sceneLabel(props.sceneId || 'Living World')));
  wrap.appendChild(
    el(
      doc,
      'p',
      'ws-living-fallback-detail',
      reason || 'This illustrative scene is unavailable in this browser. The stage remains safe and STOP/blackout still apply.',
    ),
  );
  frame.appendChild(wrap);
  return wrap;
}

export function mountLivingSceneBlock(doc, block, ctx = {}) {
  const props = block?.props ?? {};
  const sceneId = typeof props.sceneId === 'string' ? props.sceneId : '';
  const rendererDef = SCENE_RENDERERS[sceneId];
  const section = el(doc, 'section', `ws-block ws-block-living-scene`);
  section.dataset.blockId = block?.id ?? '';
  section.dataset.blockKind = 'living-scene';
  section.dataset.region = block?.region ?? 'main';
  section.dataset.sceneId = sceneId || 'unknown';
  section.dataset.presentation = 'showcase';

  const header = el(doc, 'div', 'ws-living-header');
  const titleGroup = el(doc, 'div', 'ws-living-title-group');
  titleGroup.appendChild(el(doc, 'span', 'ws-living-badge', 'LIVING WORLD'));
  const titleEl = el(doc, 'h3', 'ws-living-title', '');
  titleGroup.appendChild(titleEl);
  header.appendChild(titleGroup);
  const statusEl = el(doc, 'span', 'ws-living-status', 'Ready');
  header.appendChild(statusEl);
  section.appendChild(header);

  const frame = el(doc, 'div', 'ws-living-frame');
  section.appendChild(frame);
  const captionEl = el(doc, 'p', 'ws-living-caption', '');
  section.appendChild(captionEl);

  let destroyed = false;
  let suspended = ctx.suspended === true;
  let reducedMotion = ctx.reducedMotion === true;
  let focused = false;
  let currentProps = props;
  let currentBlock = block;
  let currentRenderer = rendererDef || null;
  let canvas = null;
  let canvasCtx = null;
  let fallbackEl = null;
  let rafId = null;
  let resizeObserver = null;
  let transitionTimer = null;
  let focusTimer = null;
  let width = DEFAULT_WIDTH;
  let height = DEFAULT_HEIGHT;
  let dpr = 1;
  let time = 0;
  let lastNow = 0;
  let frames = 0;
  let activeLinks = 0;
  let wasStatic = false;
  let transition = null;
  let lastSeed = undefined;
  let lastControlSequence = 0;
  let lastDensity = undefined;
  let lastSceneId = '';
  let qualityScale = 1;
  let lowPower = false;
  let qualityWindowSeconds = 0;
  let qualityWindowFrames = 0;
  let qualityWindowCostMs = 0;
  let qualitySlowWindows = 0;
  const pool = createPool();
  pool.doc = doc;
  const particleX = new Float32Array(MAX_POOL_PARTICLES);
  const particleY = new Float32Array(MAX_POOL_PARTICLES);
  const win = doc.defaultView ?? (typeof window !== 'undefined' ? window : null);

  if (win?.navigator) {
    const cores = Number(win.navigator.hardwareConcurrency);
    const memory = Number(win.navigator.deviceMemory);
    if ((Number.isFinite(cores) && cores > 0 && cores <= 2) || (Number.isFinite(memory) && memory > 0 && memory <= 2)) {
      lowPower = true;
      qualityScale = 0.72;
      telemetry.lowPowerMounts += 1;
    }
  }

  function computeSize() {
    if (!currentRenderer) return;
    const rectW = Number(frame.clientWidth) || DEFAULT_WIDTH;
    const rectH = Number(frame.clientHeight) || DEFAULT_HEIGHT;
    const desiredDpr = Number(win?.devicePixelRatio) || 1;
    const maxDpr = Math.min(MAX_DPR, currentRenderer.maxDpr || MAX_DPR);
    dpr = clamp(desiredDpr, 1, maxDpr);
    let w = Math.max(1, Math.round(rectW * dpr));
    let h = Math.max(1, Math.round(rectH * dpr));
    const maxW = 1920;
    const maxH = 1080;
    const maxPixels = 1920 * 1080;
    const scale = Math.min(1, maxW / w, maxH / h, Math.sqrt(maxPixels / (w * h)));
    w = Math.max(1, Math.round(w * scale));
    h = Math.max(1, Math.round(h * scale));
    width = w;
    height = h;
    if (canvas) {
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
    }
  }

  function renderCount() {
    return Math.max(1, Math.min(pool.count, Math.floor(pool.count * qualityScale)));
  }

  function updateStatus() {
    if (!currentRenderer || !canvasCtx) {
      statusEl.textContent = 'Unavailable';
      section.dataset.sceneState = 'fallback';
      return;
    }
    if (reducedMotion) {
      statusEl.textContent = 'Reduced motion still';
      section.dataset.sceneState = 'static';
    } else if (!currentProps.playback?.playing) {
      statusEl.textContent = 'Paused hold';
      section.dataset.sceneState = 'paused';
    } else if (suspended) {
      statusEl.textContent = 'Suspended';
      section.dataset.sceneState = 'paused';
    } else {
      const label = sceneLabel(currentProps.sceneId);
      statusEl.textContent = `${label} · ${pool.count} particles`;
      section.dataset.sceneState = 'ready';
    }
    if (transition) {
      section.dataset.transitioning = 'true';
    } else {
      delete section.dataset.transitioning;
    }
  }

  function syncChrome() {
    const p = currentProps;
    const label = p.title || sceneLabel(p.sceneId || 'Living world');
    titleEl.textContent = label;
    section.dataset.aspectRatio = p.aspectRatio ?? '16:9';
    section.dataset.transition = p.transition?.style ?? 'fade';
    if (p.background) {
      frame.style.backgroundColor = p.background === 'transparent' ? 'transparent' : p.background;
    } else {
      frame.style.backgroundColor = '';
    }
    const captionBits = [];
    if (p.caption) captionBits.push(p.caption);
    if (p.illustrative === false && p.source) captionBits.push(p.source);
    else if (p.illustrative !== false) captionBits.push('Illustrative simulation');
    captionEl.textContent = captionBits.join(' · ');
    captionEl.hidden = captionBits.length === 0;
    canvas?.setAttribute(
      'aria-label',
      `${label}. Illustrative Living Worlds scene. ${
        p.playback?.playing === false || reducedMotion ? 'Static frame.' : 'Bounded public animation.'
      }`,
    );
  }

  function stopLoop() {
    if (rafId !== null) {
      try {
        (win?.cancelAnimationFrame ?? globalThis.cancelAnimationFrame)?.(rafId);
      } catch {
        // Ignore cancellation failures during teardown.
      }
      rafId = null;
    }
  }

  function applyForces(dt, transitioning) {
    // Compute current goal targets, then blend them through the active
    // transition path before applying bounded smoothing dynamics.
    const p = currentProps;
    sampleScene(p.sceneId, pool, p.params ?? {}, time, width, height);
    if (transition) {
      const duration = Math.max(1, transition.durationMs);
      transition.elapsed += dt * 1000 * clamp(p.playback?.speed ?? 1, 0.1, 4);
      const progress = clamp(transition.elapsed / duration, 0, 1);
      updateTransitionPositions(pool, transition.style, progress, pool.count);
      if (progress >= 1) {
        transition = null;
        telemetry.transitionCompletions += 1;
        if (section.dataset) delete section.dataset.transitioning;
      }
    }
    const count = pool.count;
    if (dt <= 0) return;
    const response = 1 - Math.exp(-dt * (transition ? 7.5 : 9.5));
    const maxStep = dt * 3.4;
    const countToUpdate = count;
    for (let i = 0; i < countToUpdate; i += 1) {
      const oldX = pool.x[i];
      const oldY = pool.y[i];
      let dx = (pool.tx[i] - oldX) * response;
      let dy = (pool.ty[i] - oldY) * response;
      const magnitude = Math.hypot(dx, dy);
      if (magnitude > maxStep) {
        const k = maxStep / magnitude;
        dx *= k;
        dy *= k;
      }
      const nx = oldX + dx;
      const ny = oldY + dy;
      pool.x[i] = nx;
      pool.y[i] = ny;
      pool.vx[i] = clamp((nx - oldX) / dt, -4, 4);
      pool.vy[i] = clamp((ny - oldY) / dt, -4, 4);
    }
  }

  function drawFrame(dt, force = false) {
    if (destroyed || suspended || !canvas || !canvasCtx || !currentRenderer) return;
    const p = currentProps;
    const isStatic = reducedMotion || p.playback?.playing === false || suspended;
    if (isStatic) {
      // Paused / reduced-motion / suspended holds the deterministic goal frame.
      sampleScene(p.sceneId, pool, p.params ?? {}, time, width, height);
      if (transition) {
        transition = null;
        telemetry.transitionCompletions += 1;
      }
      snapPoolToTargets(pool);
    } else if (dt > 0) {
      time += dt * (p.playback?.speed ?? 1);
      applyForces(dt, transition !== null);
    } else {
      // Initial/update paint: show current particle positions blended through
      // the active morph path (no teleport, no transition cancel).
      sampleScene(p.sceneId, pool, p.params ?? {}, time, width, height);
      if (transition) {
        const progress = clamp(transition.elapsed / Math.max(1, transition.durationMs), 0, 1);
        updateTransitionPositions(pool, transition.style, progress, pool.count);
      }
    }
    if (reducedMotion || p.playback?.playing === false) {
      telemetry.staticFrames += 1;
    }
    activeLinks = 0;
    const count = renderCount();
    const info = {
      renderCount: count,
      px: particleX,
      py: particleY,
      time,
      width,
      height,
      qualityScale,
    };
    activeLinks = currentRenderer.draw(canvasCtx, pool, p.params ?? {}, width, height, p.background, time, info) ?? 0;
    frames += 1;
    telemetry.framesRendered += 1;
    if (isStatic && force) updateStatus();
  }

  function shouldAnimate() {
    if (destroyed || suspended || reducedMotion || !currentRenderer || !canvasCtx) return false;
    if (!currentProps.playback?.playing) return false;
    if (doc.hidden === true) return false;
    return true;
  }

  function schedule() {
    if (rafId !== null || !shouldAnimate()) return;
    const raf = win?.requestAnimationFrame ?? globalThis.requestAnimationFrame;
    if (typeof raf !== 'function') return;
    rafId = raf(loop);
  }

  function adaptQuality(rawDt, minInterval, renderCostMs) {
    if (reducedMotion) return;
    qualityWindowSeconds += rawDt;
    qualityWindowFrames += 1;
    qualityWindowCostMs += Math.max(0, Number(renderCostMs) || 0);
    if (qualityWindowSeconds < 2) return;
    const achievedFps = qualityWindowFrames / Math.max(0.1, qualityWindowSeconds);
    const targetFps = 1000 / Math.max(1, minInterval);
    const avgCostMs = qualityWindowCostMs / Math.max(1, qualityWindowFrames);
    if (achievedFps < targetFps * 0.65 || avgCostMs > 15) {
      qualitySlowWindows += 1;
    } else {
      qualitySlowWindows = 0;
      if (achievedFps >= targetFps * 0.9 && avgCostMs < 9 && qualityScale < 1) {
        qualityScale = Math.min(1, qualityScale + 0.08);
      }
    }
    if (qualitySlowWindows >= 2 && qualityScale > 0.36) {
      qualityScale = Math.max(0.36, qualityScale * 0.82);
      telemetry.adaptiveDowngrades += 1;
      qualitySlowWindows = 0;
    }
    qualityWindowSeconds = 0;
    qualityWindowFrames = 0;
    qualityWindowCostMs = 0;
  }

  function loop(now) {
    rafId = null;
    if (!shouldAnimate()) {
      updateStatus();
      return;
    }
    const maxFps = Math.min(
      currentRenderer?.maxFps ?? 45,
      Number(currentProps.playback?.maxFps) || 30,
    );
    const minInterval = 1000 / Math.max(15, maxFps);
    if (lastNow === 0) lastNow = now - minInterval;
    const elapsed = now - lastNow;
    if (elapsed >= minInterval) {
      const rawDt = Math.min(0.05, Math.max(0, elapsed / 1000));
      lastNow = now;
      const perfNow = win?.performance?.now ?? globalThis.performance?.now;
      const renderStart = typeof perfNow === 'function' ? perfNow.call(win?.performance ?? globalThis.performance) : 0;
      drawFrame(rawDt);
      const renderCostMs = typeof perfNow === 'function' ? Math.max(0, perfNow.call(win?.performance ?? globalThis.performance) - renderStart) : 0;
      adaptQuality(rawDt, minInterval, renderCostMs);
    }
    schedule();
  }

  function startLoop() {
    lastNow = 0;
    schedule();
  }

  function applyTransition(animate) {
    if (!animate || reducedMotion || destroyed) return;
    const style = currentProps.transition?.style ?? 'fade';
    const durationMs = clamp(Number(currentProps.transition?.durationMs) || 0, 0, 8000);
    if (style === 'none' || durationMs <= 0) return;
    // The particle engine owns long cinematic morphs. Keep any CSS frame
    // crossfade brief so a multi-second transition never fades the scene to
    // black; incompatible renderer families use the same bounded crossfade.
    const cssMs = Math.min(durationMs, MAX_CSS_TRANSITION_MS);
    frame.dataset.enterStyle = style;
    frame.style.setProperty?.('--ws-living-transition-ms', `${cssMs}ms`);
    frame.classList?.remove?.('ws-living-enter');
    if (typeof frame.getBoundingClientRect === 'function') void frame.getBoundingClientRect();
    frame.classList?.add?.('ws-living-enter');
    telemetry.transitions += 1;
    if (transitionTimer !== null) clearTimeout(transitionTimer);
    transitionTimer = setTimeout(() => {
      transitionTimer = null;
      frame.classList?.remove?.('ws-living-enter');
    }, cssMs + 40);
    if (transitionTimer && typeof transitionTimer.unref === 'function') transitionTimer.unref();
  }

  function beginMorph(prevSceneId, nextProps, options = {}) {
    const styleRaw = nextProps.transition?.style ?? 'fade';
    const durationMs = clamp(Number(nextProps.transition?.durationMs) || 0, 0, 8000);
    const supported = Object.prototype.hasOwnProperty.call(TRANSITION_STYLES, styleRaw) && TRANSITION_STYLES[styleRaw];
    if (!supported || durationMs <= 0 || reducedMotion || suspended || options.instant || !prevSceneId) {
      transition = null;
      return false;
    }
    if (transition) telemetry.transitionInterruptions += 1;
    const count = pool.count;
    for (let i = 0; i < count; i += 1) {
      pool.fromX[i] = pool.x[i];
      pool.fromY[i] = pool.y[i];
    }
    transition = { style: styleRaw, durationMs, elapsed: 0, fromSceneId: prevSceneId, toSceneId: nextProps.sceneId };
    telemetry.morphTransitions += 1;
    return true;
  }

  function handleControl(control) {
    if (!control || typeof control !== 'object') return;
    const seq = Number(control.sequence);
    if (!Number.isFinite(seq) || seq <= lastControlSequence) return;
    lastControlSequence = seq;
    if (control.verb === 'step') {
      const delta = clamp(Number(control.deltaSeconds) || 1 / 30, 0.016, 0.5);
      stepInternal(delta);
    } else if (control.verb === 'replay') {
      replayInternal();
    } else if (control.verb === 'reset') {
      replayInternal();
    }
  }

  function stepInternal(deltaSeconds) {
    if (destroyed) return;
    const dt = clamp(Number(deltaSeconds) || 0, 0, 0.5);
    const wasPlaying = currentProps.playback?.playing;
    currentProps = { ...currentProps, playback: { ...currentProps.playback, playing: false } };
    time += dt * (currentProps.playback?.speed ?? 1);
    applyForces(dt, transition !== null);
    // During a manual step the engine advances deterministic targets directly.
    sampleScene(currentProps.sceneId, pool, currentProps.params ?? {}, time, width, height);
    snapPoolToTargets(pool);
    transition = null;
    drawFrame(0, true);
    currentProps = { ...currentProps, playback: { ...currentProps.playback, playing: wasPlaying } };
    updateStatus();
  }

  function replayInternal() {
    if (destroyed) return;
    time = 0;
    transition = null;
    if (currentRenderer) {
      lastSeed = currentProps.playback?.seed ?? 1;
      seedPool(pool, lastSeed);
      resizePoolForScene(currentProps.sceneId, pool, currentProps.params ?? {});
      sampleScene(currentProps.sceneId, pool, currentProps.params ?? {}, 0, width, height);
      snapPoolToTargets(pool);
    }
    drawFrame(0, true);
    updateStatus();
    if (shouldAnimate()) startLoop();
  }

  function applyScene(nextProps, nextCtx, options = {}) {
    const prevSceneId = currentProps.sceneId;
    const prevRenderer = currentRenderer;
    const prevSeed = lastSeed;
    const nextSceneId = nextProps.sceneId;
    const nextRenderer = SCENE_RENDERERS[nextSceneId] ?? null;
    const sceneChanged = lastSceneId !== nextSceneId || prevRenderer !== nextRenderer;
    currentProps = nextProps;
    currentRenderer = nextRenderer;
    section.dataset.sceneId = nextSceneId || 'unknown';
    section.dataset.region = currentBlock?.region ?? 'main';
    if (typeof nextCtx.reducedMotion === 'boolean') reducedMotion = nextCtx.reducedMotion === true;
    if (typeof nextCtx.suspended === 'boolean') suspended = nextCtx.suspended === true;

    syncChrome();
    if (!currentRenderer || !canvasCtx) {
      stopLoop();
      transition = null;
      if (!fallbackEl) {
        fallbackEl = buildFallback(
          doc,
          frame,
          currentBlock ?? block,
          currentRenderer ? 'Canvas 2D unavailable; showing a static fallback description.' : 'Unknown trusted scene.',
        );
        telemetry.fallbackMounts += 1;
      }
      updateStatus();
      return;
    }
    if (fallbackEl && fallbackEl.remove) {
      fallbackEl.remove();
      fallbackEl = null;
    }
    if (sceneChanged && prevRenderer && pool.count > 0) telemetry.preservedPools += 1;
    const seed = nextProps.playback?.seed ?? 1;
    const seedChanged = options.forceReinit || (prevSeed !== undefined && seed !== prevSeed);
    const familyChanged = Boolean(prevRenderer && nextRenderer && prevRenderer.family !== nextRenderer.family);

    const previousCount = pool.count;
    if (seedChanged) {
      lastSeed = seed;
      seedPool(pool, seed);
      time = 0;
    }
    resizePoolForScene(nextSceneId, pool, nextProps.params ?? {});
    computeSize();

    if (sceneChanged || seedChanged) {
      // Initialize new particle indices deterministically onto the target field
      // before any morph starts so identity/position continuity is preserved.
      sampleScene(nextSceneId, pool, nextProps.params ?? {}, time, width, height);
      // Newly added particles (density or seed grew) start directly on their
      // target position; existing identities keep moving smoothly from their
      // current positions so a transition never flashes an empty field.
      const spawnFrom = options.forceReinit ? 0 : previousCount;
      for (let i = spawnFrom; i < pool.count; i += 1) {
        pool.x[i] = pool.tx[i];
        pool.y[i] = pool.ty[i];
        pool.vx[i] = 0;
        pool.vy[i] = 0;
      }
      if (sceneChanged && prevSceneId && !options.forceReinit) {
        const instant = reducedMotion || suspended || familyChanged;
        if (familyChanged) telemetry.crossfades += 1;
        const started = beginMorph(prevSceneId, nextProps, { instant });
        if (!started) {
          sampleScene(nextSceneId, pool, nextProps.params ?? {}, time, width, height);
          snapPoolToTargets(pool);
        }
      } else if (sceneChanged && !prevSceneId) {
        sampleScene(nextSceneId, pool, nextProps.params ?? {}, time, width, height);
        snapPoolToTargets(pool);
      }
    }
    lastSceneId = nextSceneId;
    lastDensity = nextProps.params?.density;
    handleControl(nextProps.control);
    drawFrame(0, true);
    updateStatus();
    if (shouldAnimate()) startLoop();
    else stopLoop();
    if (options.animate) applyTransition(true);
  }

  function ensureCanvas() {
    if (!currentRenderer) return;
    if (!canvas) {
      canvas = doc.createElement('canvas');
      canvas.className = 'ws-living-canvas';
      setAttrs(canvas, { role: 'img', 'aria-label': 'Illustrative Living Worlds scene' });
      frame.appendChild(canvas);
      try {
        canvasCtx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
      } catch {
        canvasCtx = null;
      }
    }
    if (canvasCtx) {
      if (doc.fonts && typeof doc.fonts.ready?.then === 'function') {
        doc.fonts.ready
          .then(() => {
            if (destroyed) return;
            for (const key of [...pool.cache.keys()]) {
              if (typeof key === 'string' && key.startsWith('glyph:')) pool.cache.delete(key);
            }
            computeSize();
            drawFrame(0, true);
          })
          .catch(() => {});
      }
      const resizeTarget = frame;
      if (typeof win?.ResizeObserver === 'function') {
        resizeObserver = new win.ResizeObserver(() => {
          if (destroyed || suspended) return;
          if (doc.hidden === true) return;
          computeSize();
          drawFrame(0, true);
        });
        resizeObserver.observe(resizeTarget);
      } else if (win?.addEventListener) {
        win.addEventListener('resize', onWindowResize);
      }
    }
  }

  function onWindowResize() {
    if (destroyed || suspended) return;
    computeSize();
    drawFrame(0, true);
  }

  function onVisibility() {
    if (destroyed) return;
    if (doc.hidden === true) {
      stopLoop();
      telemetry.pausedLoops += 1;
    } else if (shouldAnimate()) {
      startLoop();
    }
  }

  titleEl.textContent = props.title || sceneLabel(sceneId || 'Living world');
  ensureCanvas();
  if (doc.addEventListener) doc.addEventListener('visibilitychange', onVisibility);
  const transitionOnMount = ctx.animate !== false;
  applyScene(props, ctx, { forceReinit: true, animate: transitionOnMount });
  lastSceneId = props.sceneId || '';
  telemetry.createdRenderers += 1;
  telemetry.activeRenderers += 1;
  wasStatic = reducedMotion || props.playback?.playing === false;

  return {
    element: section,
    rendererVersion: RENDERER_VERSION,
    sceneId: () => currentProps.sceneId,
    update(nextBlock, nextCtx = {}) {
      if (destroyed) return;
      telemetry.inPlaceUpdates += 1;
      if (nextBlock) currentBlock = nextBlock;
      const nextProps = nextBlock?.props ?? {};
      const prevScene = currentProps.sceneId;
      applyScene(nextProps, nextCtx, {
        animate: prevScene !== nextProps.sceneId,
      });
    },
    setFocused(nextFocused) {
      focused = nextFocused === true;
      section.dataset.focused = focused ? 'true' : 'false';
      if (!destroyed && canvasCtx) {
        if (focusTimer !== null) clearTimeout(focusTimer);
        focusTimer = setTimeout(() => {
          focusTimer = null;
          if (destroyed || suspended) return;
          computeSize();
          drawFrame(0, true);
        }, 20);
        if (focusTimer && typeof focusTimer.unref === 'function') focusTimer.unref();
      }
    },
    pause() {
      suspended = true;
      stopLoop();
      telemetry.pausedLoops += 1;
      updateStatus();
    },
    resume(nextCtx = {}) {
      if (destroyed) return;
      suspended = nextCtx.suspended === true;
      if (typeof nextCtx.reducedMotion === 'boolean') reducedMotion = nextCtx.reducedMotion;
      updateStatus();
      if (shouldAnimate()) startLoop();
      else {
        drawFrame(0, true);
        updateStatus();
      }
    },
    step(deltaSeconds = 1 / 30) {
      stepInternal(deltaSeconds);
    },
    replay() {
      replayInternal();
    },
    reset() {
      replayInternal();
    },
    positions(limit = 8) {
      const count = Math.min(pool.count, Math.max(0, Math.floor(Number(limit) || 0)));
      const out = [];
      for (let i = 0; i < count; i += 1) out.push([pool.x[i], pool.y[i], pool.tone[i]]);
      return out;
    },
    state() {
      return {
        sceneId: currentProps.sceneId,
        running: rafId !== null,
        static: reducedMotion || currentProps.playback?.playing === false,
        suspended,
        particles: pool.count,
        renderParticles: renderCount(),
        links: activeLinks,
        frames,
        width,
        height,
        dpr,
        time,
        wasStatic,
        transitioning: transition !== null,
        transitionStyle: transition?.style ?? null,
        transitionProgress: transition ? clamp(transition.elapsed / transition.durationMs, 0, 1) : null,
        qualityScale,
        lowPower,
      };
    },
    telemetry: () => ({ ...telemetry }),
    unmount() {
      if (destroyed) return;
      destroyed = true;
      stopLoop();
      transition = null;
      if (transitionTimer !== null) {
        clearTimeout(transitionTimer);
        transitionTimer = null;
      }
      if (focusTimer !== null) {
        clearTimeout(focusTimer);
        focusTimer = null;
      }
      if (doc.removeEventListener) doc.removeEventListener('visibilitychange', onVisibility);
      if (win?.removeEventListener) win.removeEventListener('resize', onWindowResize);
      if (resizeObserver) {
        resizeObserver.disconnect?.();
        resizeObserver = null;
      }
      if (fallbackEl?.remove) fallbackEl.remove();
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
        if (canvas.remove) canvas.remove();
      }
      canvas = null;
      canvasCtx = null;
      currentRenderer = null;
      pool.count = 0;
      pool.cache.clear();
      telemetry.disposedRenderers += 1;
      telemetry.activeRenderers = Math.max(0, telemetry.activeRenderers - 1);
    },
  };
}
