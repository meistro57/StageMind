// StageMind Live Web Stage — Trusted Locally Bundled Three.js 3D Runtime
// (Slice 6 / #50, parent Epic #44).
//
// Security & resource invariants:
//   - Zero CDN: loads pinned local Three.js ESM from /vendor/three/three.module.min.js.
//   - Zero HTML-string injection: builds every DOM and fallback SVG node via
//     createElement / createElementNS + textContent.
//   - Preserves the WebGL context and unchanged THREE.Object3D instances across
//     in-place parameter/object/camera/focus updates.
//   - Explicitly disposes geometries, materials, textures, renderers, observers
//     and listeners on unmount; handles webglcontextlost/restored and static
//     no-WebGL fallback cleanly.
//   - Suspends all animation and rendering immediately on STOP, blackout,
//     Private, page deactivation, or prefers-reduced-motion.

import { webStageAssetUrl, isSafeWebStageImagePath } from './web-stage-registry.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_DPR = 2;
const MAX_CANVAS_W = 1920;
const MAX_CANVAS_H = 1080;

const telemetry = {
  createdRenderers: 0,
  activeRenderers: 0,
  disposedRenderers: 0,
  disposedGeometries: 0,
  disposedMaterials: 0,
  disposedTextures: 0,
  inPlaceUpdates: 0,
  preservedObjects: 0,
  contextLostEvents: 0,
  contextRestoredEvents: 0,
  fallbackMounts: 0,
  framesRendered: 0,
};

let threeModulePromise = null;

export function getScene3DTelemetry() {
  return { ...telemetry };
}

export function resetScene3DTelemetryForTests() {
  for (const k of Object.keys(telemetry)) telemetry[k] = 0;
}

async function loadThree() {
  if (typeof globalThis.window === 'undefined') return null;
  if (!threeModulePromise) {
    threeModulePromise = import('/vendor/three/three.module.min.js').catch(() => null);
  }
  return threeModulePromise;
}

function el(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (typeof text === 'string') node.textContent = text;
  return node;
}

function svgEl(doc, tag, attrs, text) {
  const node = typeof doc.createElementNS === 'function'
    ? doc.createElementNS(SVG_NS, tag)
    : doc.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  }
  if (typeof text === 'string') node.textContent = text;
  return node;
}

function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',') + '}';
}

function geometrySignature(spec) {
  return canonical({ kind: spec.kind, size: spec.size ?? {}, points: spec.points ?? null });
}

function materialSignature(spec) {
  return canonical({ kind: spec.kind, material: spec.material ?? {} });
}

function buildStaticFallback(doc, props, reason) {
  const wrap = el(doc, 'div', 'ws-3d-fallback');
  const svg = svgEl(doc, 'svg', {
    viewBox: '0 0 640 320',
    class: 'ws-3d-fallback-svg',
    role: 'img',
    'aria-label': props?.title || '3D scene static fallback',
  });
  svg.appendChild(svgEl(doc, 'rect', { x: 0, y: 0, width: 640, height: 320, fill: 'rgba(6,11,24,0.9)', rx: 10 }));
  const project = (pt) => {
    const x = Number(pt?.[0]) || 0;
    const y = Number(pt?.[1]) || 0;
    const z = Number(pt?.[2]) || 0;
    return [
      Math.max(36, Math.min(604, 320 + x * 34 - z * 22)),
      Math.max(32, Math.min(286, 178 - y * 34 + z * 13)),
    ];
  };
  // Subtle isometric reference axes
  svg.appendChild(svgEl(doc, 'line', { x1: 320, y1: 178, x2: 470, y2: 215, stroke: '#f87171', 'stroke-width': 1.5, opacity: 0.55 }));
  svg.appendChild(svgEl(doc, 'line', { x1: 320, y1: 178, x2: 320, y2: 48, stroke: '#34d399', 'stroke-width': 1.5, opacity: 0.55 }));
  svg.appendChild(svgEl(doc, 'line', { x1: 320, y1: 178, x2: 170, y2: 215, stroke: '#38bdf8', 'stroke-width': 1.5, opacity: 0.55 }));

  const objects = Array.isArray(props?.objects) ? props.objects : [];
  objects.slice(0, 24).forEach((obj) => {
    const color = obj.material?.color || '#38bdf8';
    if ((obj.kind === 'arrow' || obj.kind === 'line') && Array.isArray(obj.points) && obj.points.length >= 2) {
      const pts = obj.points.map(project);
      const d = pts.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
      svg.appendChild(svgEl(doc, 'path', { d, fill: 'none', stroke: color, 'stroke-width': obj.kind === 'arrow' ? 2.6 : 1.5, opacity: 0.85 }));
      const tip = pts[pts.length - 1];
      if (obj.kind === 'arrow') {
        svg.appendChild(svgEl(doc, 'circle', { cx: tip[0].toFixed(1), cy: tip[1].toFixed(1), r: 4.5, fill: color }));
      }
      if (obj.label) {
        svg.appendChild(svgEl(doc, 'text', { x: tip[0].toFixed(1), y: (tip[1] - 9).toFixed(1), 'text-anchor': 'middle', fill: '#e2e8f0', 'font-size': 11 }, obj.label));
      }
      return;
    }
    if (obj.kind === 'ring' || (obj.kind === 'torus' && !obj.label)) {
      const rad = Number(obj.size?.radius) || 1.8;
      svg.appendChild(svgEl(doc, 'ellipse', {
        cx: 320, cy: 178,
        rx: Math.min(250, rad * 36).toFixed(1),
        ry: Math.min(115, rad * 16).toFixed(1),
        fill: 'none', stroke: color, 'stroke-width': 1.2, opacity: 0.4,
      }));
      return;
    }
    if (obj.kind === 'group') return;
    let pos = Array.isArray(obj.position) ? obj.position : [0, 0, 0];
    if (obj.motion?.orbit) {
      const o = obj.motion.orbit;
      const a = Number(o.phase) || 0;
      const r = Number(o.radius) || 2;
      pos = [Math.cos(a) * r, Number(pos[1]) || 0, Math.sin(a) * r];
    }
    const [px, py] = project(pos);
    const r = Math.max(5, Math.min(26, (obj.size?.radius || obj.size?.width || 0.7) * 14));
    svg.appendChild(svgEl(doc, 'circle', {
      cx: px.toFixed(1), cy: py.toFixed(1), r: r.toFixed(1),
      fill: obj.material?.wireframe ? 'none' : color,
      stroke: color, 'stroke-width': obj.material?.wireframe ? 1.8 : 0,
      opacity: 0.88,
    }));
    if (obj.label) {
      svg.appendChild(svgEl(doc, 'text', { x: px.toFixed(1), y: (py - r - 6).toFixed(1), 'text-anchor': 'middle', fill: '#e2e8f0', 'font-size': 11 }, obj.label));
    }
  });
  wrap.appendChild(svg);
  const note = el(
    doc,
    'p',
    'ws-3d-fallback-note',
    `${reason || 'WebGL unavailable'} — static 2D projection (${objects.length} objects)`,
  );
  wrap.appendChild(note);
  return wrap;
}

function createGeometry(THREE, spec) {
  const s = spec.size || {};
  const seg = Math.min(48, Math.max(6, Math.round(Number(s.segments) || 24)));
  switch (spec.kind) {
    case 'sphere':
      return new THREE.SphereGeometry(s.radius ?? 0.6, seg, Math.max(8, Math.round(seg * 0.75)));
    case 'box':
      return new THREE.BoxGeometry(s.width ?? 1, s.height ?? 1, s.depth ?? 1);
    case 'cylinder':
      return new THREE.CylinderGeometry(s.radius ?? 0.45, s.radius ?? 0.45, s.height ?? 1.4, seg);
    case 'cone':
      return new THREE.ConeGeometry(s.radius ?? 0.55, s.height ?? 1.3, seg);
    case 'torus':
      return new THREE.TorusGeometry(s.radius ?? 1.0, s.tube ?? 0.14, Math.min(24, seg), seg);
    case 'icosahedron':
      return new THREE.IcosahedronGeometry(s.radius ?? 0.9, 0);
    case 'octahedron':
      return new THREE.OctahedronGeometry(s.radius ?? 0.9, 0);
    case 'plane':
      return new THREE.PlaneGeometry(s.width ?? 4, s.height ?? 4);
    case 'ring': {
      const inner = s.innerRadius ?? Math.max(0.1, (s.radius ?? 2) - 0.04);
      const outer = s.outerRadius ?? (s.radius ?? 2) + 0.04;
      const g = new THREE.RingGeometry(inner, outer, Math.min(48, Math.max(16, seg)));
      g.rotateX(-Math.PI / 2);
      return g;
    }
    case 'line': {
      const pts = (spec.points || [[0, 0, 0], [1, 0, 0]]).map((p) => new THREE.Vector3(p[0], p[1], p[2]));
      return new THREE.BufferGeometry().setFromPoints(pts);
    }
    default:
      return null;
  }
}

function createMaterial(THREE, spec, textureLoader, onTextureReady) {
  const m = spec.material || {};
  const color = m.color || '#38bdf8';
  if (spec.kind === 'line') {
    return {
      material: new THREE.LineBasicMaterial({
        color,
        transparent: typeof m.opacity === 'number' && m.opacity < 1,
        opacity: m.opacity ?? 1,
      }),
      texture: null,
      markTextureDisposed: null,
    };
  }
  let texture = null;
  let textureDisposed = false;
  if (typeof m.textureSrc === 'string' && isSafeWebStageImagePath(m.textureSrc) && textureLoader) {
    const url = webStageAssetUrl(m.textureSrc);
    if (url) {
      texture = textureLoader.load(
        url,
        (loadedTex) => {
          if (textureDisposed) {
            loadedTex?.dispose?.();
            return;
          }
          onTextureReady?.();
        },
        undefined,
        () => {
          // Ignore missing/failed texture gracefully without breaking the 3D scene.
        },
      );
    }
  }
  const mat = new THREE.MeshStandardMaterial({
    color,
    emissive: m.emissive || '#000000',
    emissiveIntensity: m.emissiveIntensity ?? (m.emissive ? 0.55 : 0),
    roughness: m.roughness ?? 0.42,
    metalness: m.metalness ?? 0.18,
    wireframe: m.wireframe === true,
    transparent: typeof m.opacity === 'number' && m.opacity < 1,
    opacity: m.opacity ?? 1,
    side: spec.kind === 'ring' || spec.kind === 'plane' ? THREE.DoubleSide : THREE.FrontSide,
    ...(texture ? { map: texture } : {}),
  });
  return {
    material: mat,
    texture,
    markTextureDisposed: () => { textureDisposed = true; },
  };
}

function disposeObjectRecord(rec) {
  if (!rec) return;
  if (typeof rec.markTextureDisposed === 'function') rec.markTextureDisposed();
  if (rec.arrowHelper) {
    if (rec.arrowHelper.line?.geometry) { rec.arrowHelper.line.geometry.dispose(); telemetry.disposedGeometries += 1; }
    if (rec.arrowHelper.line?.material) { rec.arrowHelper.line.material.dispose(); telemetry.disposedMaterials += 1; }
    if (rec.arrowHelper.cone?.geometry) { rec.arrowHelper.cone.geometry.dispose(); telemetry.disposedGeometries += 1; }
    if (rec.arrowHelper.cone?.material) { rec.arrowHelper.cone.material.dispose(); telemetry.disposedMaterials += 1; }
  }
  if (rec.geometry) {
    rec.geometry.dispose();
    telemetry.disposedGeometries += 1;
  }
  if (rec.material) {
    rec.material.dispose();
    telemetry.disposedMaterials += 1;
  }
  if (rec.texture) {
    rec.texture.dispose();
    telemetry.disposedTextures += 1;
  }
  if (rec.labelEl && typeof rec.labelEl.remove === 'function') {
    rec.labelEl.remove();
  }
}

/**
 * Mount a trusted declarative `scene-3d` block with locally bundled Three.js,
 * in-place diffing that preserves the WebGL context and unchanged Object3Ds,
 * spherical orbit/zoom/reset controls, context-loss handling, explicit disposal
 * and a static 2D fallback when WebGL is unavailable.
 */
export function mountScene3DBlock(doc, block, ctx = {}) {
  const win = doc?.defaultView ?? globalThis.window;
  const section = el(doc, 'section', 'ws-block ws-block-scene-3d');
  section.dataset.blockId = block.id;
  section.dataset.blockKind = 'scene-3d';
  section.dataset.region = block.region || 'main';
  section.dataset.focused = 'false';
  section.dataset.sceneState = 'loading';

  const header = el(doc, 'div', 'ws-3d-header');
  const titleGroup = el(doc, 'div', 'ws-3d-title-group');
  titleGroup.appendChild(el(doc, 'span', 'ws-3d-badge', '3D SCENE'));
  const titleEl = el(doc, 'h3', 'ws-3d-title', block.props?.title || 'Spatial 3D Scene');
  titleGroup.appendChild(titleEl);
  header.appendChild(titleGroup);

  const controlsBar = el(doc, 'div', 'ws-3d-controls');
  const pauseBtn = el(doc, 'button', 'ws-3d-btn', 'Pause');
  pauseBtn.type = 'button';
  pauseBtn.setAttribute('aria-label', 'Pause or resume 3D animation');
  const resetBtn = el(doc, 'button', 'ws-3d-btn', 'Reset');
  resetBtn.type = 'button';
  resetBtn.setAttribute('aria-label', 'Reset 3D camera');
  const statusEl = el(doc, 'span', 'ws-3d-status', 'Loading…');
  controlsBar.appendChild(pauseBtn);
  controlsBar.appendChild(resetBtn);
  controlsBar.appendChild(statusEl);
  header.appendChild(controlsBar);
  section.appendChild(header);

  const frame = el(doc, 'div', 'ws-3d-frame');
  const viewport = el(doc, 'div', 'ws-3d-viewport');
  const labelsLayer = el(doc, 'div', 'ws-3d-labels');
  const overlayNotice = el(doc, 'div', 'ws-3d-notice', '');
  overlayNotice.hidden = true;
  frame.appendChild(viewport);
  frame.appendChild(labelsLayer);
  frame.appendChild(overlayNotice);
  section.appendChild(frame);

  const captionEl = el(doc, 'p', 'ws-3d-caption', '');
  section.appendChild(captionEl);

  let currentProps = block.props || {};
  let reducedMotion = ctx.reducedMotion === true;
  let suspended = ctx.suspended === true;
  let focused = false;
  let localPaused = false;
  let destroyed = false;
  let contextLost = false;
  let fallbackActive = false;

  let THREE = null;
  let renderer = null;
  let canvas = null;
  let scene = null;
  let camera = null;
  let textureLoader = null;
  let resizeObserver = null;
  let rafId = null;
  let focusResizeTimer = null;
  let lastTickMs = 0;
  let simTime = 0;

  const objectRecords = new Map();
  let lightNodes = [];
  let helperNodes = [];
  let axisLabelNodes = [];

  // Spherical orbit camera state
  const orbitState = {
    target: [0, 0, 0],
    radius: 10,
    theta: 0.6,
    phi: 1.1,
    dragging: false,
    lastX: 0,
    lastY: 0,
  };

  function syncChromeFromProps() {
    const p = currentProps || {};
    section.dataset.aspectRatio = ['16:9', '4:3', '3:2', '1:1', 'auto'].includes(p.aspectRatio) ? p.aspectRatio : '16:9';
    titleEl.textContent = p.title || 'Spatial 3D Scene';
    const capParts = [];
    if (p.illustrative !== false) capParts.push('ILLUSTRATIVE');
    if (p.caption) capParts.push(p.caption);
    else if (p.source) capParts.push(p.source);
    captionEl.textContent = capParts.join(' · ');
    captionEl.hidden = capParts.length === 0;
    refreshStatus();
  }

  function isAnimating() {
    if (destroyed || suspended || contextLost || fallbackActive || reducedMotion || localPaused) return false;
    return currentProps?.animation?.playing !== false;
  }

  function refreshStatus() {
    const anim = isAnimating();
    pauseBtn.textContent = localPaused ? 'Resume' : 'Pause';
    if (fallbackActive) {
      statusEl.textContent = focused ? 'Static · Focus' : 'Static';
      section.dataset.sceneState = 'fallback';
      return;
    }
    if (contextLost) {
      statusEl.textContent = 'Context Lost';
      section.dataset.sceneState = 'context-lost';
      return;
    }
    if (suspended) {
      statusEl.textContent = 'Suspended';
      section.dataset.sceneState = 'suspended';
      return;
    }
    if (!renderer) {
      statusEl.textContent = 'Loading…';
      return;
    }
    const base = reducedMotion ? 'Reduced Motion' : anim ? 'Live' : 'Paused';
    statusEl.textContent = focused ? `${base} · Focus` : base;
    section.dataset.sceneState = reducedMotion ? 'static' : anim ? 'ready' : 'paused';
  }

  function applyCameraSpecToOrbit(camSpec) {
    const pos = Array.isArray(camSpec?.position) ? camSpec.position : [0, 5, 12];
    const tgt = Array.isArray(camSpec?.target) ? camSpec.target : [0, 0, 0];
    orbitState.target = [tgt[0], tgt[1], tgt[2]];
    const dx = pos[0] - tgt[0];
    const dy = pos[1] - tgt[1];
    const dz = pos[2] - tgt[2];
    const r = Math.max(1.5, Math.hypot(dx, dy, dz));
    orbitState.radius = r;
    orbitState.theta = Math.atan2(dx, dz);
    orbitState.phi = Math.max(0.12, Math.min(Math.PI - 0.12, Math.acos(Math.max(-1, Math.min(1, dy / r)))));
  }

  function syncCameraFromOrbit() {
    if (!camera) return;
    const { target, radius, theta, phi } = orbitState;
    const sinPhi = Math.sin(phi);
    camera.position.set(
      target[0] + radius * sinPhi * Math.sin(theta),
      target[1] + radius * Math.cos(phi),
      target[2] + radius * sinPhi * Math.cos(theta),
    );
    camera.lookAt(target[0], target[1], target[2]);
    const camSpec = currentProps?.camera || {};
    const nextFov = typeof camSpec.fov === 'number' ? camSpec.fov : 45;
    const nextZoom = typeof camSpec.zoom === 'number' ? camSpec.zoom : 1;
    if (camera.fov !== nextFov || camera.zoom !== nextZoom) {
      camera.fov = nextFov;
      camera.zoom = nextZoom;
      camera.updateProjectionMatrix();
    }
  }

  function rebuildLightsAndHelpers() {
    if (!THREE || !scene) return;
    for (const l of lightNodes) scene.remove(l);
    lightNodes = [];
    for (const h of helperNodes) {
      scene.remove(h);
      if (h.geometry) { h.geometry.dispose(); telemetry.disposedGeometries += 1; }
      if (h.material) {
        if (Array.isArray(h.material)) h.material.forEach((m) => { m.dispose(); telemetry.disposedMaterials += 1; });
        else { h.material.dispose(); telemetry.disposedMaterials += 1; }
      }
    }
    helperNodes = [];
    for (const al of axisLabelNodes) al.el.remove();
    axisLabelNodes = [];

    const bg = currentProps?.background;
    scene.background = bg && bg !== 'transparent' ? new THREE.Color(bg) : new THREE.Color('#060b18');

    const lightsSpec = Array.isArray(currentProps?.lights) && currentProps.lights.length > 0
      ? currentProps.lights
      : [
          { kind: 'ambient', color: '#94a3b8', intensity: 0.75 },
          { kind: 'directional', color: '#ffffff', intensity: 1.4, position: [8, 12, 10] },
          { kind: 'point', color: '#38bdf8', intensity: 0.9, position: [-8, 4, -6] },
        ];

    for (const l of lightsSpec) {
      let node;
      if (l.kind === 'ambient') node = new THREE.AmbientLight(l.color || '#ffffff', l.intensity ?? 0.7);
      else if (l.kind === 'hemisphere') node = new THREE.HemisphereLight(l.color || '#dbeafe', l.groundColor || '#0f172a', l.intensity ?? 0.8);
      else if (l.kind === 'point') node = new THREE.PointLight(l.color || '#ffffff', l.intensity ?? 1.2, 80);
      else node = new THREE.DirectionalLight(l.color || '#ffffff', l.intensity ?? 1.3);
      if (Array.isArray(l.position) && node.position) node.position.set(l.position[0], l.position[1], l.position[2]);
      scene.add(node);
      lightNodes.push(node);
    }

    if (currentProps?.grid?.visible) {
      const gridHelper = new THREE.GridHelper(
        currentProps.grid.size ?? 12,
        currentProps.grid.divisions ?? 12,
        currentProps.grid.color || '#334155',
        currentProps.grid.color || '#1e293b',
      );
      scene.add(gridHelper);
      helperNodes.push(gridHelper);
    }

    if (currentProps?.axes?.visible) {
      const sz = currentProps.axes.size ?? 4;
      const makeAxis = (end, color) => {
        const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(end[0], end[1], end[2])]);
        const m = new THREE.LineBasicMaterial({ color });
        const line = new THREE.Line(g, m);
        scene.add(line);
        helperNodes.push(line);
      };
      makeAxis([sz, 0, 0], '#f87171');
      makeAxis([0, sz, 0], '#34d399');
      makeAxis([0, 0, sz], '#38bdf8');
      const labels = currentProps.axes.labels || ['X', 'Y', 'Z'];
      const ends = [[sz * 1.08, 0, 0], [0, sz * 1.08, 0], [0, 0, sz * 1.08]];
      labels.forEach((text, i) => {
        const span = el(doc, 'span', 'ws-3d-axis-label', text);
        labelsLayer.appendChild(span);
        axisLabelNodes.push({ el: span, pos: new THREE.Vector3(ends[i][0], ends[i][1], ends[i][2]) });
      });
    }
  }

  function reconcileObjects() {
    if (!THREE || !scene) return;
    const incoming = Array.isArray(currentProps?.objects) ? currentProps.objects : [];
    const incomingIds = new Set(incoming.map((o) => o.id));

    // 1. Dispose removed objects cleanly
    for (const [id, rec] of [...objectRecords.entries()]) {
      if (!incomingIds.has(id)) {
        if (rec.obj3d.parent) rec.obj3d.parent.remove(rec.obj3d);
        disposeObjectRecord(rec);
        objectRecords.delete(id);
      }
    }

    // 2. Create or update objects in place (preserving unchanged Object3D identity!)
    for (const spec of incoming) {
      const existing = objectRecords.get(spec.id);
      const nextFullSig = canonical(spec);
      const nextGeomSig = geometrySignature(spec);
      const nextMatSig = materialSignature(spec);

      if (existing && existing.fullSig === nextFullSig) {
        telemetry.preservedObjects += 1;
        continue;
      }

      if (existing && existing.spec.kind === spec.kind && spec.kind !== 'arrow') {
        // In-place update on existing THREE.Object3D!
        if (existing.geomSig !== nextGeomSig && spec.kind !== 'group') {
          const newGeom = createGeometry(THREE, spec);
          if (newGeom && existing.obj3d.geometry) {
            existing.obj3d.geometry.dispose();
            telemetry.disposedGeometries += 1;
            existing.obj3d.geometry = newGeom;
            existing.geometry = newGeom;
          }
          existing.geomSig = nextGeomSig;
        }
        if (existing.matSig !== nextMatSig && spec.kind !== 'group') {
          if (typeof existing.markTextureDisposed === 'function') existing.markTextureDisposed();
          if (existing.material) { existing.material.dispose(); telemetry.disposedMaterials += 1; }
          if (existing.texture) { existing.texture.dispose(); telemetry.disposedTextures += 1; }
          const built = createMaterial(THREE, spec, textureLoader, () => renderOnce());
          existing.obj3d.material = built.material;
          existing.material = built.material;
          existing.texture = built.texture;
          existing.markTextureDisposed = built.markTextureDisposed;
          existing.matSig = nextMatSig;
        }
        applyStaticTransform(existing.obj3d, spec);
        existing.spec = spec;
        existing.fullSig = nextFullSig;
        syncObjectLabel(existing, spec);
        continue;
      }

      // Replace or mount new Object3D
      if (existing) {
        if (existing.obj3d.parent) existing.obj3d.parent.remove(existing.obj3d);
        disposeObjectRecord(existing);
        objectRecords.delete(spec.id);
      }

      let obj3d;
      let geometry = null;
      let material = null;
      let texture = null;
      let markTextureDisposed = null;
      let arrowHelper = null;

      if (spec.kind === 'group') {
        obj3d = new THREE.Group();
      } else if (spec.kind === 'arrow') {
        const pts = spec.points || [[0, 0, 0], [0, 1, 0]];
        const from = new THREE.Vector3(pts[0][0], pts[0][1], pts[0][2]);
        const to = new THREE.Vector3(pts[pts.length - 1][0], pts[pts.length - 1][1], pts[pts.length - 1][2]);
        const dir = to.clone().sub(from);
        const len = Math.max(0.05, dir.length());
        dir.normalize();
        const colorHex = spec.material?.color || '#38bdf8';
        arrowHelper = new THREE.ArrowHelper(dir, from, len, new THREE.Color(colorHex).getHex(), Math.min(0.45, len * 0.24), Math.min(0.24, len * 0.14));
        obj3d = arrowHelper;
      } else {
        geometry = createGeometry(THREE, spec);
        const built = createMaterial(THREE, spec, textureLoader, () => renderOnce());
        material = built.material;
        texture = built.texture;
        markTextureDisposed = built.markTextureDisposed;
        obj3d = spec.kind === 'line' ? new THREE.Line(geometry, material) : new THREE.Mesh(geometry, material);
      }

      obj3d.name = spec.id;
      applyStaticTransform(obj3d, spec);
      const rec = {
        id: spec.id,
        obj3d,
        geometry,
        material,
        texture,
        markTextureDisposed,
        arrowHelper,
        spec,
        fullSig: nextFullSig,
        geomSig: nextGeomSig,
        matSig: nextMatSig,
        labelEl: null,
      };
      syncObjectLabel(rec, spec);
      objectRecords.set(spec.id, rec);
    }

    // 3. Attach parent/child hierarchy cleanly
    for (const spec of incoming) {
      const rec = objectRecords.get(spec.id);
      if (!rec) continue;
      const desiredParent = spec.parentId && objectRecords.has(spec.parentId)
        ? objectRecords.get(spec.parentId).obj3d
        : scene;
      if (rec.obj3d.parent !== desiredParent) {
        desiredParent.add(rec.obj3d);
      }
    }
  }

  function applyStaticTransform(obj3d, spec) {
    if (spec.kind === 'arrow') return;
    if (Array.isArray(spec.position)) obj3d.position.set(spec.position[0], spec.position[1], spec.position[2]);
    else obj3d.position.set(0, 0, 0);
    if (Array.isArray(spec.rotation)) obj3d.rotation.set(spec.rotation[0], spec.rotation[1], spec.rotation[2]);
    else obj3d.rotation.set(0, 0, 0);
    if (Array.isArray(spec.scale)) obj3d.scale.set(spec.scale[0], spec.scale[1], spec.scale[2]);
    else obj3d.scale.set(1, 1, 1);
  }

  function syncObjectLabel(rec, spec) {
    if (spec.label) {
      if (!rec.labelEl) {
        rec.labelEl = el(doc, 'span', 'ws-3d-obj-label', spec.label);
        labelsLayer.appendChild(rec.labelEl);
      } else {
        rec.labelEl.textContent = spec.label;
      }
    } else if (rec.labelEl) {
      rec.labelEl.remove();
      rec.labelEl = null;
    }
  }

  function updateSize() {
    if (!renderer || !camera || !viewport) return;
    const rect = viewport.getBoundingClientRect?.();
    const w = Math.max(160, Math.min(MAX_CANVAS_W, Math.round(rect?.width || 640)));
    const h = Math.max(120, Math.min(MAX_CANVAS_H, Math.round(rect?.height || 360)));
    const dpr = Math.min(MAX_DPR, win?.devicePixelRatio || 1);
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  const tmpVec = () => (THREE ? new THREE.Vector3() : null);

  function projectLabels() {
    if (!THREE || !camera || !viewport) return;
    const rect = viewport.getBoundingClientRect?.();
    const w = rect?.width || 640;
    const h = rect?.height || 360;
    const v = tmpVec();

    const place = (domEl, worldPos) => {
      v.copy(worldPos).project(camera);
      const visible = v.z >= -1 && v.z <= 1;
      domEl.hidden = !visible;
      if (!visible) return;
      const x = (v.x * 0.5 + 0.5) * w;
      const y = (-v.y * 0.5 + 0.5) * h;
      domEl.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -120%)`;
    };

    for (const rec of objectRecords.values()) {
      if (!rec.labelEl) continue;
      const wp = new THREE.Vector3();
      if (rec.spec.kind === 'arrow' && Array.isArray(rec.spec.points)) {
        const end = rec.spec.points[rec.spec.points.length - 1];
        wp.set(end[0], end[1], end[2]);
      } else {
        rec.obj3d.getWorldPosition(wp);
      }
      place(rec.labelEl, wp);
    }
    for (const al of axisLabelNodes) {
      place(al.el, al.pos);
    }
  }

  function stepAnimation(dt) {
    const speed = typeof currentProps?.animation?.speed === 'number' ? currentProps.animation.speed : 1;
    simTime += dt * speed;

    if (currentProps?.camera?.autoRotate && !orbitState.dragging) {
      const rs = typeof currentProps.camera.autoRotateSpeed === 'number' ? currentProps.camera.autoRotateSpeed : 0.25;
      orbitState.theta += dt * rs * speed;
      syncCameraFromOrbit();
    }

    for (const rec of objectRecords.values()) {
      const m = rec.spec.motion;
      if (!m) continue;
      if (m.spin) {
        rec.obj3d.rotation.x += m.spin[0] * dt * speed;
        rec.obj3d.rotation.y += m.spin[1] * dt * speed;
        rec.obj3d.rotation.z += m.spin[2] * dt * speed;
      }
      if (m.orbit) {
        const angle = (m.orbit.phase ?? 0) + simTime * m.orbit.speed;
        const cx = m.orbit.center?.[0] ?? 0;
        const cy = m.orbit.center?.[1] ?? 0;
        const cz = m.orbit.center?.[2] ?? 0;
        const tilt = m.orbit.tilt ?? 0;
        const ox = Math.cos(angle) * m.orbit.radius;
        const oz = Math.sin(angle) * m.orbit.radius;
        const oy = Math.sin(angle) * m.orbit.radius * Math.sin(tilt);
        rec.obj3d.position.set(cx + ox, cy + oy, cz + oz);
      }
      if (m.bob) {
        const baseY = rec.spec.position?.[1] ?? 0;
        rec.obj3d.position.y = baseY + Math.sin((m.bob.phase ?? 0) + simTime * m.bob.speed) * m.bob.amplitude;
      }
    }
  }

  function renderOnce() {
    if (!renderer || !scene || !camera || contextLost || destroyed || suspended) return;
    scene.updateMatrixWorld(true);
    renderer.render(scene, camera);
    projectLabels();
    telemetry.framesRendered += 1;
  }

  function stopLoop() {
    if (rafId !== null && typeof win?.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function startLoop() {
    if (rafId !== null || !isAnimating() || typeof win?.requestAnimationFrame !== 'function') return;
    lastTickMs = win.performance?.now?.() ?? Date.now();
    const tick = (now) => {
      rafId = null;
      if (!isAnimating()) return;
      const maxFps = Math.min(60, Math.max(15, currentProps?.animation?.maxFps ?? 45));
      const minInterval = 1000 / maxFps;
      const elapsed = now - lastTickMs;
      if (elapsed >= minInterval) {
        const dt = Math.min(0.1, elapsed / 1000);
        lastTickMs = now;
        stepAnimation(dt);
        renderOnce();
      }
      if (isAnimating()) rafId = win.requestAnimationFrame(tick);
    };
    rafId = win.requestAnimationFrame(tick);
  }

  // Interactive pointer / wheel / context-loss listeners
  const onPointerDown = (ev) => {
    if (destroyed || suspended || contextLost || currentProps?.controls?.orbit === false) return;
    orbitState.dragging = true;
    orbitState.lastX = ev.clientX;
    orbitState.lastY = ev.clientY;
    canvas?.setPointerCapture?.(ev.pointerId);
  };
  const onPointerMove = (ev) => {
    if (!orbitState.dragging || destroyed || suspended || contextLost) return;
    const dx = ev.clientX - orbitState.lastX;
    const dy = ev.clientY - orbitState.lastY;
    orbitState.lastX = ev.clientX;
    orbitState.lastY = ev.clientY;
    orbitState.theta -= dx * 0.008;
    orbitState.phi = Math.max(0.12, Math.min(Math.PI - 0.12, orbitState.phi - dy * 0.008));
    syncCameraFromOrbit();
    renderOnce();
  };
  const onPointerUp = () => {
    orbitState.dragging = false;
  };
  const onWheel = (ev) => {
    if (destroyed || suspended || contextLost || currentProps?.controls?.zoom === false) return;
    ev.preventDefault?.();
    const factor = ev.deltaY > 0 ? 1.08 : 0.92;
    orbitState.radius = Math.max(1.8, Math.min(80, orbitState.radius * factor));
    syncCameraFromOrbit();
    renderOnce();
  };
  const onDblClick = () => {
    if (destroyed || suspended || contextLost) return;
    applyCameraSpecToOrbit(currentProps?.camera);
    syncCameraFromOrbit();
    renderOnce();
  };
  const onContextLost = (ev) => {
    ev.preventDefault?.();
    if (destroyed) return;
    contextLost = true;
    orbitState.dragging = false;
    telemetry.contextLostEvents += 1;
    stopLoop();
    overlayNotice.textContent = 'WebGL context lost — preserving scene state for recovery.';
    overlayNotice.hidden = false;
    refreshStatus();
  };
  const onContextRestored = () => {
    if (destroyed || !renderer || !scene) return;
    contextLost = false;
    telemetry.contextRestoredEvents += 1;
    overlayNotice.hidden = true;
    // Rebuild GPU buffers/textures cleanly against the restored WebGL context.
    for (const rec of objectRecords.values()) {
      if (rec.obj3d.parent) rec.obj3d.parent.remove(rec.obj3d);
      disposeObjectRecord(rec);
    }
    objectRecords.clear();
    rebuildLightsAndHelpers();
    reconcileObjects();
    updateSize();
    syncCameraFromOrbit();
    stepAnimation(0);
    refreshStatus();
    if (!suspended) {
      renderOnce();
      if (isAnimating()) startLoop();
    }
  };
  const onPauseClick = () => {
    if (destroyed || suspended || contextLost) return;
    localPaused = !localPaused;
    if (localPaused) stopLoop();
    else startLoop();
    refreshStatus();
  };
  const onResetClick = () => {
    if (destroyed || suspended || contextLost) return;
    applyCameraSpecToOrbit(currentProps?.camera);
    syncCameraFromOrbit();
    renderOnce();
  };

  pauseBtn.addEventListener?.('click', onPauseClick);
  resetBtn.addEventListener?.('click', onResetClick);

  function activateFallback(reason) {
    fallbackActive = true;
    telemetry.fallbackMounts += 1;
    stopLoop();
    viewport.textContent = '';
    labelsLayer.textContent = '';
    viewport.appendChild(buildStaticFallback(doc, currentProps, reason));
    pauseBtn.hidden = true;
    resetBtn.hidden = true;
    refreshStatus();
  }

  async function initRenderer() {
    syncChromeFromProps();
    if (destroyed) return;
    if (win?.__STAGEMIND_FORCE_NO_WEBGL === true) {
      activateFallback('WebGL disabled');
      return;
    }
    THREE = await loadThree();
    if (destroyed) return;
    if (!THREE || !win) {
      activateFallback('WebGL runtime unavailable');
      return;
    }

    const c = doc.createElement('canvas');
    c.className = 'ws-3d-canvas';
    try {
      renderer = new THREE.WebGLRenderer({ canvas: c, antialias: true, alpha: true, powerPreference: 'default' });
    } catch {
      activateFallback('WebGL unavailable');
      return;
    }

    canvas = c;
    telemetry.createdRenderers += 1;
    telemetry.activeRenderers += 1;
    textureLoader = new THREE.TextureLoader();
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(currentProps?.camera?.fov ?? 45, 16 / 9, currentProps?.camera?.near ?? 0.1, currentProps?.camera?.far ?? 300);

    viewport.textContent = '';
    viewport.appendChild(canvas);

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('dblclick', onDblClick);
    canvas.addEventListener('webglcontextlost', onContextLost, false);
    canvas.addEventListener('webglcontextrestored', onContextRestored, false);

    if (typeof win.ResizeObserver === 'function') {
      resizeObserver = new win.ResizeObserver(() => {
        updateSize();
        renderOnce();
      });
      resizeObserver.observe(viewport);
    }

    applyCameraSpecToOrbit(currentProps?.camera);
    rebuildLightsAndHelpers();
    reconcileObjects();
    updateSize();
    syncCameraFromOrbit();
    // Apply initial orbit positions even for static/reduced-motion frame!
    stepAnimation(0);
    renderOnce();
    refreshStatus();
    if (isAnimating()) startLoop();
  }

  void initRenderer();

  return {
    element: section,
    get canvas() { return canvas; },
    /** In-place update preserves the WebGL context & unchanged THREE.Object3D instances! */
    update(nextBlock, nextCtx = {}) {
      const prevCamSig = canonical(currentProps?.camera ?? {});
      const prevLightsHelpersSig = canonical({
        background: currentProps?.background,
        lights: currentProps?.lights,
        axes: currentProps?.axes,
        grid: currentProps?.grid,
      });
      currentProps = nextBlock?.props || {};
      if (typeof nextCtx.reducedMotion === 'boolean') reducedMotion = nextCtx.reducedMotion;
      telemetry.inPlaceUpdates += 1;
      syncChromeFromProps();

      if (fallbackActive) {
        viewport.textContent = '';
        viewport.appendChild(buildStaticFallback(doc, currentProps, 'WebGL unavailable'));
        return;
      }
      if (!renderer || !scene || !camera || contextLost) return;

      const nextLightsHelpersSig = canonical({
        background: currentProps?.background,
        lights: currentProps?.lights,
        axes: currentProps?.axes,
        grid: currentProps?.grid,
      });
      if (nextLightsHelpersSig !== prevLightsHelpersSig) {
        rebuildLightsAndHelpers();
      }
      reconcileObjects();
      if (canonical(currentProps?.camera ?? {}) !== prevCamSig) {
        applyCameraSpecToOrbit(currentProps?.camera);
        syncCameraFromOrbit();
      }
      stepAnimation(0);
      renderOnce();
      if (isAnimating()) startLoop();
      else stopLoop();
      refreshStatus();
    },
    setFocused(nextFocused) {
      focused = nextFocused === true;
      section.dataset.focused = focused ? 'true' : 'false';
      refreshStatus();
      if (focusResizeTimer !== null) {
        clearTimeout(focusResizeTimer);
        focusResizeTimer = null;
      }
      if (renderer && !suspended) {
        // Resize cleanly on next microtask/frame after CSS fixed-position focus applies
        focusResizeTimer = setTimeout(() => {
          focusResizeTimer = null;
          if (!destroyed && !suspended && renderer) {
            updateSize();
            renderOnce();
          }
        }, 20);
      }
    },
    pause() {
      suspended = true;
      orbitState.dragging = false;
      stopLoop();
      refreshStatus();
    },
    resume(nextCtx = {}) {
      if (destroyed) return;
      suspended = nextCtx.suspended === true;
      if (typeof nextCtx.reducedMotion === 'boolean') reducedMotion = nextCtx.reducedMotion;
      refreshStatus();
      if (!suspended && renderer && !contextLost) {
        updateSize();
        renderOnce();
        if (isAnimating()) startLoop();
      }
    },
    orbitBy(dTheta, dPhi) {
      orbitState.theta += Number(dTheta) || 0;
      orbitState.phi = Math.max(0.12, Math.min(Math.PI - 0.12, orbitState.phi + (Number(dPhi) || 0)));
      syncCameraFromOrbit();
      renderOnce();
    },
    zoomBy(factor) {
      orbitState.radius = Math.max(1.8, Math.min(80, orbitState.radius * (Number(factor) || 1)));
      syncCameraFromOrbit();
      renderOnce();
    },
    resetCamera: onResetClick,
    setLocalPaused(flag) {
      localPaused = flag === true;
      if (localPaused) stopLoop();
      else startLoop();
      refreshStatus();
    },
    objectCount: () => objectRecords.size,
    unmount() {
      destroyed = true;
      orbitState.dragging = false;
      stopLoop();
      if (focusResizeTimer !== null) {
        clearTimeout(focusResizeTimer);
        focusResizeTimer = null;
      }
      pauseBtn.removeEventListener?.('click', onPauseClick);
      resetBtn.removeEventListener?.('click', onResetClick);
      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
      }
      if (canvas) {
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointermove', onPointerMove);
        canvas.removeEventListener('pointerup', onPointerUp);
        canvas.removeEventListener('pointercancel', onPointerUp);
        canvas.removeEventListener('wheel', onWheel);
        canvas.removeEventListener('dblclick', onDblClick);
        canvas.removeEventListener('webglcontextlost', onContextLost);
        canvas.removeEventListener('webglcontextrestored', onContextRestored);
      }
      for (const rec of objectRecords.values()) disposeObjectRecord(rec);
      objectRecords.clear();
      for (const h of helperNodes) {
        if (h.geometry) { h.geometry.dispose(); telemetry.disposedGeometries += 1; }
        if (h.material) {
          if (Array.isArray(h.material)) h.material.forEach((m) => { m.dispose(); telemetry.disposedMaterials += 1; });
          else { h.material.dispose(); telemetry.disposedMaterials += 1; }
        }
      }
      helperNodes = [];
      lightNodes = [];
      for (const al of axisLabelNodes) al.el.remove();
      axisLabelNodes = [];
      if (renderer) {
        renderer.renderLists?.dispose?.();
        renderer.dispose();
        telemetry.disposedRenderers += 1;
        telemetry.activeRenderers = Math.max(0, telemetry.activeRenderers - 1);
        renderer = null;
      }
      if (canvas && typeof canvas.remove === 'function') canvas.remove();
      canvas = null;
      scene = null;
      camera = null;
    },
  };
}
