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
  let qualityWindowElapsed = 0;
  const pool = createPool();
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
    if (destroyed || !canvas || !canvasCtx || !currentRenderer) return;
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

  function adaptQuality(rawDt, elapsedMs) {
    if (reducedMotion) return;
    qualityWindowSeconds += rawDt;
    qualityWindowFrames += 1;
    qualityWindowElapsed += elapsedMs;
    if (qualityWindowSeconds < 2) return;
    const avgMs = qualityWindowElapsed / Math.max(1, qualityWindowFrames);
    const fps = 1000 / Math.max(1, avgMs);
    if (fps < 42 && qualityScale > 0.36) {
      qualityScale = Math.max(0.36, qualityScale * 0.82);
      telemetry.adaptiveDowngrades += 1;
    } else if (fps > 56 && qualityScale < 1) {
      qualityScale = Math.min(1, qualityScale + 0.08);
    }
    qualityWindowSeconds = 0;
    qualityWindowFrames = 0;
    qualityWindowElapsed = 0;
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
      adaptQuality(rawDt, elapsed);
      drawFrame(rawDt);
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
    frame.dataset.enterStyle = style;
    frame.style.setProperty?.('--ws-living-transition-ms', `${durationMs}ms`);
    frame.classList?.remove?.('ws-living-enter');
    if (typeof frame.getBoundingClientRect === 'function') void frame.getBoundingClientRect();
    frame.classList?.add?.('ws-living-enter');
    telemetry.transitions += 1;
    if (transitionTimer !== null) clearTimeout(transitionTimer);
    transitionTimer = setTimeout(() => {
      transitionTimer = null;
      frame.classList?.remove?.('ws-living-enter');
    }, durationMs + 40);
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
      if (options.forceReinit) {
        snapPoolToTargets(pool);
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
    // Newly added particles (density grew) start directly on their target
    // position; existing identities keep moving smoothly.
    if (!seedChanged && pool.count > previousCount) {
      sampleScene(nextSceneId, pool, nextProps.params ?? {}, time, width, height);
      for (let i = previousCount; i < pool.count; i += 1) {
        pool.x[i] = pool.tx[i];
        pool.y[i] = pool.ty[i];
        pool.vx[i] = 0;
        pool.vy[i] = 0;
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
      const resizeTarget = frame;
      if (typeof win?.ResizeObserver === 'function') {
        resizeObserver = new win.ResizeObserver(() => {
          if (destroyed) return;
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
    if (destroyed) return;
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
          if (destroyed) return;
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
      telemetry.disposedRenderers += 1;
      telemetry.activeRenderers = Math.max(0, telemetry.activeRenderers - 1);
    },
  };
}
