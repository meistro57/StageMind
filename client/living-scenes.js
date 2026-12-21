// StageMind Living Worlds — Trusted Client Scene Renderer (issue #57 / slice 1).
//
// Security & resource invariants:
//   - Closed registry of locally implemented Canvas 2D worlds keyed by the same
//     stable scene IDs declared in server/living-scenes.ts. No remote code,
//     network requests, dynamic code evaluation or HTML string injection.
//   - Reuses a persistent, bounded Float32Array particle pool and canvas across
//     compatible world changes; graceful bounded fade for incompatible scenes.
//   - Deterministic seeded initial state and static/reduced-motion frame.
//   - Bounded FPS, pixel budget, DPR cap and link budget.
//   - Explicit lifecycle: mount/update/pause/resume/step/replay/reset/setFocused/
//     unmount, with RAF/listener/timer cleanup and safety suspension via Web Stage.

const RENDERER_VERSION = 'canvas-2d-pool-v1';
const MAX_POOL_PARTICLES = 900;
const MAX_POOL_LINKS = 1600;
const MAX_DPR = 2;
const DEFAULT_WIDTH = 960;
const DEFAULT_HEIGHT = 540;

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

const SCENE_RENDERERS = Object.freeze({
  'cosmic-gravity': {
    maxParticles: 900,
    maxLinks: 0,
    maxFps: 45,
    maxDpr: 2,
    init: initCosmicGravity,
    step: stepCosmicGravity,
    draw: drawCosmicGravity,
  },
  'emergent-network': {
    maxParticles: 480,
    maxLinks: 1600,
    maxFps: 45,
    maxDpr: 2,
    init: initEmergentNetwork,
    step: stepEmergentNetwork,
    draw: drawEmergentNetwork,
  },
  'resonance-field': {
    maxParticles: 800,
    maxLinks: 0,
    maxFps: 45,
    maxDpr: 2,
    init: initResonanceField,
    step: stepResonanceField,
    draw: drawResonanceField,
  },
});

const telemetry = {
  createdRenderers: 0,
  activeRenderers: 0,
  disposedRenderers: 0,
  framesRendered: 0,
  inPlaceUpdates: 0,
  transitions: 0,
  preservedPools: 0,
  fallbackMounts: 0,
  staticFrames: 0,
  pausedLoops: 0,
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
  if (sceneId === 'cosmic-gravity') return 'Cosmic Gravity';
  if (sceneId === 'emergent-network') return 'Emergent Network';
  if (sceneId === 'resonance-field') return 'Resonance Field';
  return sceneId;
}

function createPool() {
  const size = MAX_POOL_PARTICLES;
  return {
    count: 0,
    x: new Float32Array(size),
    y: new Float32Array(size),
    vx: new Float32Array(size),
    vy: new Float32Array(size),
    phase: new Float32Array(size),
    size: new Float32Array(size),
    tone: new Uint8Array(size),
    links: new Uint16Array(MAX_POOL_LINKS * 2),
  };
}

function resetPool(pool, count) {
  pool.count = clamp(Math.floor(count), 0, MAX_POOL_PARTICLES);
}

function initParticles(sceneId, pool, params, seed) {
  const rand = rng(seed);
  const maxP = SCENE_RENDERERS[sceneId].maxParticles;
  const density = clamp(Number(params.density) || 0, 0, 100);
  const count = Math.max(0, Math.min(pool.x.length, Math.round((maxP * density) / 100)));
  resetPool(pool, count);
  for (let i = 0; i < count; i += 1) {
    pool.x[i] = 0;
    pool.y[i] = 0;
    pool.vx[i] = 0;
    pool.vy[i] = 0;
    pool.phase[i] = rand() * Math.PI * 2;
    pool.size[i] = rand();
    pool.tone[i] = rand() < 0.5 ? 0 : 1;
  }
  if (sceneId === 'cosmic-gravity') initCosmicGravity(pool, params, rand);
  else if (sceneId === 'emergent-network') initEmergentNetwork(pool, params, rand);
  else if (sceneId === 'resonance-field') initResonanceField(pool, params, rand);
}

function initCosmicGravity(pool, params, rand) {
  const orbital = clamp(Number(params.orbital) || 0, 0, 1);
  for (let i = 0; i < pool.count; i += 1) {
    const angle = rand() * Math.PI * 2;
    const radius = 0.07 + Math.sqrt(rand()) * 0.42;
    const x = Math.cos(angle) * radius;
    const y = Math.sin(angle) * radius * 0.74;
    const tangential = orbital * (0.2 + (0.12 + pool.size[i] * 0.08) / (radius + 0.12));
    pool.x[i] = x;
    pool.y[i] = y;
    pool.vx[i] = -y * tangential + Math.cos(angle) * 0.012;
    pool.vy[i] = x * tangential + Math.sin(angle) * 0.012;
    pool.phase[i] = rand() * Math.PI * 2;
    pool.size[i] = 0.55 + rand() * 0.9;
  }
}

function stepCosmicGravity(pool, params, dt, time) {
  const gravity = clamp(Number(params.gravity) || 0, 0.2, 1.8);
  const orbital = clamp(Number(params.orbital) || 0, 0, 1);
  const step = clamp(dt, 0, 0.05);
  for (let i = 0; i < pool.count; i += 1) {
    let x = pool.x[i];
    let y = pool.y[i];
    let vx = pool.vx[i];
    let vy = pool.vy[i];
    const r = Math.hypot(x, y);
    if (r < 0.025 || r > 0.62 || !Number.isFinite(r)) {
      const angle = pool.phase[i] + time * 0.31;
      const nr = 0.14 + ((i * 37) % 100) / 260;
      x = Math.cos(angle) * nr;
      y = Math.sin(angle) * nr * 0.74;
      vx = -y * orbital * 0.55;
      vy = x * orbital * 0.55;
    }
    const pull = (0.075 * gravity) / (r + 0.11);
    const swirl = orbital * 0.24 * (0.4 + Math.sin(pool.phase[i] + time * 0.6) * 0.12);
    vx += (-(x / (r + 1e-4)) * pull - y * swirl) * step;
    vy += (-(y / (r + 1e-4)) * pull * 0.78 + x * swirl) * step;
    const drag = Math.pow(0.996, step * 60);
    vx *= drag;
    vy *= drag;
    x += vx * step * 1.35;
    y += vy * step * 1.35;
    pool.x[i] = x;
    pool.y[i] = y;
    pool.vx[i] = vx;
    pool.vy[i] = vy;
  }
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
  glow.addColorStop(0, rgba(colorA, 0.08 * (intensity / 100)));
  glow.addColorStop(0.55, rgba(colorA, 0.025 * (intensity / 100)));
  glow.addColorStop(1, rgba(colorA, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);
}

function drawCosmicGravity(ctx, pool, params, W, H, background, time) {
  const intensity = clamp(Number(params.intensity) || 0, 0, 100) / 100;
  const trail = clamp(Number(params.trail) || 0, 0, 100) / 100;
  const colorA = params.colorA ?? 'violet';
  const colorB = params.colorB ?? 'honey';
  drawBackground(ctx, W, H, background, colorA, intensity * 100);
  const cx = W * 0.5;
  const cy = H * 0.5;
  const scale = Math.min(W, H) * 1.08;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < pool.count; i += 1) {
    const x = cx + pool.x[i] * scale;
    const y = cy + pool.y[i] * scale;
    const vx = pool.vx[i] * scale;
    const vy = pool.vy[i] * scale;
    const brightness = (0.3 + 0.5 * intensity) * (0.72 + 0.28 * Math.sin(time * 1.4 + pool.phase[i]));
    const color = pool.tone[i] === 0 ? colorA : colorB;
    if (trail > 0.02) {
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

function initEmergentNetwork(pool, params, rand) {
  const drift = clamp(Number(params.drift) || 0, 0, 1);
  for (let i = 0; i < pool.count; i += 1) {
    pool.x[i] = 0.08 + rand() * 0.84;
    pool.y[i] = 0.08 + rand() * 0.84;
    const angle = rand() * Math.PI * 2;
    const speed = (0.008 + rand() * 0.018) * drift;
    pool.vx[i] = Math.cos(angle) * speed;
    pool.vy[i] = Math.sin(angle) * speed;
    pool.phase[i] = rand() * Math.PI * 2;
    pool.size[i] = 0.55 + rand() * 0.8;
  }
}

function stepEmergentNetwork(pool, params, dt, time) {
  const drift = clamp(Number(params.drift) || 0, 0, 1);
  const step = clamp(dt, 0, 0.05);
  const speedScale = 0.35 + drift * 1.3;
  for (let i = 0; i < pool.count; i += 1) {
    let x = pool.x[i];
    let y = pool.y[i];
    const wobble = Math.sin(time * 0.45 + pool.phase[i]) * 0.012;
    x += (pool.vx[i] * speedScale + wobble) * step;
    y += (pool.vy[i] * speedScale - wobble) * step;
    if (x < 0.06 || x > 0.94) {
      pool.vx[i] *= -1;
      x = clamp(x, 0.06, 0.94);
    }
    if (y < 0.06 || y > 0.94) {
      pool.vy[i] *= -1;
      y = clamp(y, 0.06, 0.94);
    }
    pool.x[i] = x;
    pool.y[i] = y;
  }
}

function drawEmergentNetwork(ctx, pool, params, W, H, background, time) {
  const intensity = clamp(Number(params.intensity) || 0, 0, 100) / 100;
  const glow = clamp(Number(params.glow) || 0, 0, 100) / 100;
  const linkRadius = clamp(Number(params.linkRadius) || 0.28, 0.12, 0.5);
  const nodeSize = clamp(Number(params.nodeSize) || 1.2, 0.5, 2.5);
  const colorA = params.colorA ?? 'honey';
  const colorB = params.colorB ?? 'violet';
  drawBackground(ctx, W, H, background, colorA, intensity * 100);
  const minDim = Math.min(W, H);
  const linkPx = linkRadius * minDim;
  const cellPx = Math.max(8, linkPx);
  const cols = Math.max(1, Math.ceil(W / cellPx));
  const rows = Math.max(1, Math.ceil(H / cellPx));
  const buckets = new Map();
  const px = new Float32Array(pool.count);
  const py = new Float32Array(pool.count);
  for (let i = 0; i < pool.count; i += 1) {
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
  for (let i = 0; i < pool.count && linkCount < maxLinks; i += 1) {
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
  for (let i = 0; i < pool.count; i += 1) {
    const color = pool.tone[i] === 0 ? colorA : colorB;
    const pulse = 0.65 + 0.35 * Math.sin(time * 1.1 + pool.phase[i]);
    const r = Math.max(1, (1.0 + pool.size[i] * 1.8) * nodeSize * (minDim / 540));
    if (glow > 0.05) {
      const halo = ctx.createRadialGradient(px[i], py[i], 0, px[i], py[i], r * 4.2);
      halo.addColorStop(0, rgba(color, 0.22 * glow * pulse * intensity));
      halo.addColorStop(1, rgba(color, 0));
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(px[i], py[i], r * 4.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = rgba(color, 0.48 + 0.42 * pulse * intensity);
    ctx.beginPath();
    ctx.arc(px[i], py[i], r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
  return linkCount;
}

function initResonanceField(pool, params, rand) {
  for (let i = 0; i < pool.count; i += 1) {
    pool.x[i] = rand() * Math.PI * 2; // angle
    pool.y[i] = Math.sqrt(rand()) * 0.46; // base radius
    pool.vx[i] = rand() * Math.PI * 2;
    pool.vy[i] = 0;
    pool.phase[i] = rand() * Math.PI * 2;
    pool.size[i] = 0.5 + rand() * 0.9;
  }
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

function stepResonanceField(pool, params, dt, time) {
  // Resonance positions are closed-form functions of time and angle/radius;
  // keep the pool arrays as persistent seeds and store a subtle orbital drift.
  const step = clamp(dt, 0, 0.05);
  for (let i = 0; i < pool.count; i += 1) {
    pool.x[i] += 0.01 * step;
    pool.vy[i] = time;
  }
}

function drawResonanceField(ctx, pool, params, W, H, background, time) {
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
  // Soft interference rings.
  for (let ring = 1; ring <= 3; ring += 1) {
    const phase = ((time * (0.35 + ring * 0.08)) % 1);
    const radius = (ring * 0.14 + phase * 0.26) * scale;
    const alpha = (1 - phase) * 0.1 * intensity;
    for (const sign of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(cx + sign * sep * scale, cy, radius, 0, Math.PI * 2);
      ctx.strokeStyle = rgba(sign < 0 ? colorA : colorB, alpha);
      ctx.lineWidth = Math.max(0.7, 1.1 * (W / 960));
      ctx.stroke();
    }
  }
  // Source cores.
  for (const [sign, color] of [[-1, colorA], [1, colorB]]) {
    const sx = cx + sign * sep * scale;
    const glow = ctx.createRadialGradient(sx, cy, 0, sx, cy, Math.min(W, H) * 0.11);
    glow.addColorStop(0, rgba(color, 0.28 * intensity));
    glow.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(sx, cy, Math.min(W, H) * 0.11, 0, Math.PI * 2);
    ctx.fill();
  }
  for (let i = 0; i < pool.count; i += 1) {
    const angle = pool.x[i];
    const baseR = pool.y[i];
    const wave = resonanceDisplacement(Math.cos(angle) * baseR, Math.sin(angle) * baseR * 0.78, params, time);
    const r = Math.max(0.01, baseR + wave.value * 0.45);
    const x = cx + Math.cos(angle) * r * scale;
    const y = cy + Math.sin(angle) * r * 0.78 * scale;
    const color = wave.phase >= 0 ? colorA : colorB;
    const brightness = (0.3 + 0.5 * intensity) * (0.58 + 0.42 * Math.abs(wave.phase));
    const s = Math.max(1, (0.65 + pool.size[i] * 1.35) * (W / 640));
    ctx.fillStyle = rgba(color, brightness * 0.82);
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
  const pool = createPool();
  const win = doc.defaultView ?? (typeof window !== 'undefined' ? window : null);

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
  }

  function syncChrome() {
    const p = currentProps;
    const label = p.title || sceneLabel(p.sceneId || 'Living world');
    titleEl.textContent = label;
    section.dataset.aspectRatio = p.aspectRatio ?? '16:9';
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
      `${label}. Illustrative Living Worlds scene. ${p.playback?.playing === false || reducedMotion ? 'Static frame.' : 'Bounded public animation.'}`,
    );
    section.dataset.transition = p.transition?.style ?? 'fade';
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

  function drawFrame(dt, force = false) {
    if (destroyed || !canvas || !canvasCtx || !currentRenderer) return;
    const p = currentProps;
    const isStatic = reducedMotion || p.playback?.playing === false || suspended;
    if (!isStatic && dt > 0) {
      currentRenderer.step(pool, p.params ?? {}, dt, time);
    }
    time += isStatic ? 0 : dt * (p.playback?.speed ?? 1);
    activeLinks = 0;
    if (reducedMotion || p.playback?.playing === false) {
      telemetry.staticFrames += 1;
    }
    ctxSaveTransform();
    activeLinks = currentRenderer.draw(canvasCtx, pool, p.params ?? {}, width, height, p.background, time) ?? 0;
    frames += 1;
    telemetry.framesRendered += 1;
    if (isStatic && force) updateStatus();
  }

  function ctxSaveTransform() {
    // Canvas backing dimensions already include DPR scaling; drawing uses pixels.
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
      const dt = Math.min(0.05, elapsed / 1000);
      lastNow = now;
      drawFrame(dt);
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
    const durationMs = clamp(Number(currentProps.transition?.durationMs) || 0, 0, 1200);
    if (style === 'none' || durationMs <= 0) return;
    frame.dataset.enterStyle = style;
    frame.style.setProperty?.('--ws-living-transition-ms', `${durationMs}ms`);
    frame.classList?.remove?.('ws-living-enter');
    // Restart the bounded compositor fade/dissolve without retaining a loop.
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

  function applyScene(nextProps, nextCtx, options = {}) {
    const prevSceneId = currentProps.sceneId;
    const prevRenderer = currentRenderer;
    const prevSeed = currentProps.playback?.seed;
    const prevDensity = currentProps.params?.density;
    const nextSceneId = nextProps.sceneId;
    const nextRenderer = SCENE_RENDERERS[nextSceneId] ?? null;
    const sceneChanged = prevSceneId !== nextSceneId || prevRenderer !== nextRenderer;
    currentProps = nextProps;
    currentRenderer = nextRenderer;
    section.dataset.sceneId = nextSceneId || 'unknown';
    section.dataset.region = currentBlock?.region ?? 'main';
    if (typeof nextCtx.reducedMotion === 'boolean') reducedMotion = nextCtx.reducedMotion === true;
    if (typeof nextCtx.suspended === 'boolean') suspended = nextCtx.suspended === true;

    syncChrome();
    if (!currentRenderer || !canvasCtx) {
      stopLoop();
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
    const seedChanged = prevSeed !== undefined && nextProps.playback?.seed !== prevSeed;
    const densityChanged = prevDensity !== undefined && nextProps.params?.density !== prevDensity;
    if (sceneChanged || seedChanged || densityChanged || options.forceReinit) {
      time = 0;
      initParticles(nextSceneId, pool, nextProps.params ?? {}, nextProps.playback?.seed ?? 1);
    }
    computeSize();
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
      applyScene(nextProps, nextCtx, { animate: prevScene !== nextProps.sceneId });
    },
    setFocused(nextFocused) {
      focused = nextFocused === true;
      section.dataset.focused = focused ? 'true' : 'false';
      if (!destroyed && canvasCtx) {
        if (focusTimer !== null) clearTimeout(focusTimer);
        // Recompute after fixed-position focus styles settle.
        focusTimer = setTimeout(() => {
          focusTimer = null;
          if (destroyed) return;
          computeSize();
          drawFrame(0, true);
        }, 20);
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
      if (destroyed) return;
      const dt = clamp(Number(deltaSeconds) || 0, 0, 0.5);
      const wasPlaying = currentProps.playback?.playing;
      currentProps = { ...currentProps, playback: { ...currentProps.playback, playing: false } };
      time += dt * (currentProps.playback?.speed ?? 1);
      if (currentRenderer) currentRenderer.step(pool, currentProps.params ?? {}, dt, time - dt);
      drawFrame(0, true);
      currentProps = { ...currentProps, playback: { ...currentProps.playback, playing: wasPlaying } };
      updateStatus();
    },
    replay() {
      if (destroyed) return;
      time = 0;
      if (currentRenderer) initParticles(currentProps.sceneId, pool, currentProps.params ?? {}, currentProps.playback?.seed ?? 1);
      drawFrame(0, true);
      updateStatus();
      if (shouldAnimate()) startLoop();
    },
    reset() {
      this.replay();
    },
    state() {
      return {
        sceneId: currentProps.sceneId,
        running: rafId !== null,
        static: reducedMotion || currentProps.playback?.playing === false,
        suspended,
        particles: pool.count,
        links: activeLinks,
        frames,
        width,
        height,
        dpr,
        time,
        wasStatic,
      };
    },
    telemetry: () => ({ ...telemetry }),
    unmount() {
      if (destroyed) return;
      destroyed = true;
      stopLoop();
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
