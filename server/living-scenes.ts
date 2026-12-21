// StageMind Living Worlds — Trusted Scene Registry (issue #57 / slice 1).
//
// A small, versioned, declarative registry of locally rendered scenes used by
// the Web Stage `living-scene` block. Every scene entry is declarative metadata:
// stable ID, human label, provenance, bounded parameter schema, presets,
// render budget, supported transitions, static fallback and lifecycle hooks.
//
// There is no second state authority, no arbitrary JavaScript, and no remote
// dependency. The authoritative Web Stage document (server/web-stage.ts) and
// StageState safety controls remain the sole source of truth. Future packs
// (#54 Echo Chamber / #55 opening cues and other laboratories) add a manifest
// entry here plus a matching trusted client renderer, tests and provenance.

export const LIVING_SCENE_REGISTRY_VERSION = 1 as const;
export const LIVING_SCENE_KIND = 'living-scene' as const;
export const LIVING_SCENES_PACK_ID = 'living-worlds-core';
export const LIVING_SCENES_PACK_VERSION = 1 as const;

export const MAX_LIVING_SCENE_BLOCKS_PER_PAGE = 3;

export const LIVING_SCENE_TRANSITIONS = [
  'fade',
  'dissolve',
  'crossfade',
  'none',
  'ease',
  'attract',
  'gather',
  'expand',
  'vortex',
  'converge',
] as const;
export type LivingSceneTransition = (typeof LIVING_SCENE_TRANSITIONS)[number];

export const LIVING_SCENE_TRANSITION_LABELS: Record<LivingSceneTransition, string> = {
  fade: 'Soft fade',
  dissolve: 'Dissolution',
  crossfade: 'Crossfade',
  none: 'Instant',
  ease: 'Ease in / ease out',
  attract: 'Organic attraction',
  gather: 'Gravitational gathering',
  expand: 'Expansion',
  vortex: 'Vortex',
  converge: 'Controlled convergence',
};

export const LIVING_SCENE_COLORS = [
  'honey',
  'amber',
  'wax',
  'violet',
  'lavender',
  'rose',
  'emerald',
  'cyan',
] as const;
export type LivingSceneColor = (typeof LIVING_SCENE_COLORS)[number];

export const LIVING_SCENE_PARAM_TYPES = ['number', 'boolean', 'enum', 'color'] as const;
export type LivingSceneParamType = (typeof LIVING_SCENE_PARAM_TYPES)[number];

export const LIVING_SCENE_LIFECYCLE_HOOKS = [
  'mount',
  'update',
  'pause',
  'resume',
  'step',
  'replay',
  'reset',
  'setFocused',
  'unmount',
] as const;
export type LivingSceneLifecycleHook = (typeof LIVING_SCENE_LIFECYCLE_HOOKS)[number];

export type LivingSceneParamValue = number | boolean | string;

export interface LivingSceneFinding {
  code: 'webstage.unknown_living_scene' | 'webstage.invalid_scene_params' | 'webstage.scene_budget' | 'webstage.metrics_missing_source';
  path?: string;
  message: string;
}

export interface LivingSceneParameterSpec {
  key: string;
  label: string;
  type: LivingSceneParamType;
  default: LivingSceneParamValue;
  min?: number;
  max?: number;
  step?: number;
  values?: readonly string[];
  description?: string;
}

export interface LivingScenePreset {
  id: string;
  label: string;
  description?: string;
  params: Record<string, LivingSceneParamValue>;
}

export interface LivingSceneBudgets {
  maxParticles: number;
  maxLinks: number;
  maxFps: number;
  maxCanvasWidth: number;
  maxCanvasHeight: number;
  maxCanvasPixels: number;
  maxDpr: number;
  maxBlocksPerPage: number;
}

export interface LivingSceneTransitionPolicy {
  supported: readonly LivingSceneTransition[];
  defaultStyle: LivingSceneTransition;
  defaultDurationMs: number;
  minDurationMs: number;
  maxDurationMs: number;
}

export interface LivingSceneStaticFallback {
  mode: 'static-frame';
  label: string;
  reducedMotionInstant: boolean;
}

export interface LivingSceneProvenance {
  pack: string;
  packVersion: number;
  source: string;
  reference: string;
  upstreamCommit?: string;
  license: string;
  illustrative: boolean;
  note: string;
}

export interface LivingSceneDefinition {
  registryVersion: typeof LIVING_SCENE_REGISTRY_VERSION;
  id: string;
  label: string;
  pack: string;
  packVersion: number;
  description: string;
  tags: readonly string[];
  provenance: LivingSceneProvenance;
  parameters: readonly LivingSceneParameterSpec[];
  presets: readonly LivingScenePreset[];
  budgets: LivingSceneBudgets;
  transitions: LivingSceneTransitionPolicy;
  staticFallback: LivingSceneStaticFallback;
  lifecycleHooks: readonly LivingSceneLifecycleHook[];
  renderer: string;
  assets: readonly string[];
}

export interface LivingScenePlayback {
  playing: boolean;
  speed: number;
  maxFps: number;
  seed: number;
}

export interface LivingSceneTransitionSpec {
  style: LivingSceneTransition;
  durationMs: number;
}

export interface LivingSceneBlockProps {
  sceneId: string;
  preset?: string;
  title?: string;
  caption?: string;
  illustrative: boolean;
  source?: string;
  aspectRatio?: '16:9' | '4:3' | '3:2' | '1:1' | 'auto';
  background?: string;
  params: Record<string, LivingSceneParamValue>;
  playback: LivingScenePlayback;
  transition: LivingSceneTransitionSpec;
}

export const LIVING_SCENE_BLOCK_PROP_KEYS = new Set([
  'sceneId',
  'preset',
  'title',
  'caption',
  'illustrative',
  'source',
  'aspectRatio',
  'background',
  'params',
  'playback',
  'transition',
]);

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const PROVENANCE_NOTE =
  'Conceptual reference: Eli Living Stage Laboratory (stage-effects.html). No upstream code or assets are copied; this is an original StageMind Canvas 2D implementation of the illustrative Living Worlds idea.';
const PALETTE_COLORS = LIVING_SCENE_COLORS;

function numberParam(
  key: string,
  label: string,
  defaultValue: number,
  min: number,
  max: number,
  step: number,
  description?: string,
): LivingSceneParameterSpec {
  return { key, label, type: 'number', default: defaultValue, min, max, step, ...(description ? { description } : {}) };
}

function colorParam(key: string, label: string, defaultValue: LivingSceneColor, description?: string): LivingSceneParameterSpec {
  return {
    key,
    label,
    type: 'color',
    default: defaultValue,
    values: PALETTE_COLORS,
    ...(description ? { description } : {}),
  };
}

function sharedBudgets(overrides: Partial<LivingSceneBudgets> = {}): LivingSceneBudgets {
  return {
    maxParticles: 900,
    maxLinks: 0,
    maxFps: 45,
    maxCanvasWidth: 1920,
    maxCanvasHeight: 1080,
    maxCanvasPixels: 1920 * 1080,
    maxDpr: 2,
    maxBlocksPerPage: MAX_LIVING_SCENE_BLOCKS_PER_PAGE,
    ...overrides,
  };
}

const sharedTransition: LivingSceneTransitionPolicy = {
  supported: LIVING_SCENE_TRANSITIONS,
  defaultStyle: 'fade',
  defaultDurationMs: 280,
  minDurationMs: 0,
  maxDurationMs: 8000,
};

const sharedProvenance = (label: string): LivingSceneProvenance => ({
  pack: LIVING_SCENES_PACK_ID,
  packVersion: LIVING_SCENES_PACK_VERSION,
  source: `StageMind Living Worlds core pack — ${label}`,
  reference: 'Eli Living Stage Laboratory (stage-effects.html)',
  upstreamCommit: '93020bb79c5278b481a1a36c1c7ce5d3853559e2',
  license: 'Original StageMind MIT implementation; upstream reference repository declares no licence file, so no upstream code or assets are copied.',
  illustrative: true,
  note: PROVENANCE_NOTE,
});

const SCENES: readonly LivingSceneDefinition[] = [
  {
    registryVersion: LIVING_SCENE_REGISTRY_VERSION,
    id: 'cosmic-gravity',
    label: 'Cosmic Gravity',
    pack: LIVING_SCENES_PACK_ID,
    packVersion: LIVING_SCENES_PACK_VERSION,
    description: 'Illustrative orbital particle field with a bounded central gravity and soft drift trails.',
    tags: ['cosmic', 'gravity', 'particles', 'waves'],
    provenance: sharedProvenance('Cosmic Gravity'),
    parameters: [
      numberParam('density', 'Particle density', 60, 0, 100, 5, 'Percentage of the bounded particle pool in use.'),
      numberParam('intensity', 'Glow intensity', 75, 0, 100, 5),
      numberParam('gravity', 'Gravity', 0.9, 0.2, 1.8, 0.05),
      numberParam('orbital', 'Orbital swirl', 0.55, 0, 1, 0.05),
      numberParam('trail', 'Trail length', 40, 0, 100, 5),
      colorParam('colorA', 'Primary colour', 'violet'),
      colorParam('colorB', 'Secondary colour', 'honey'),
    ],
    presets: [
      {
        id: 'deep-orbit',
        label: 'Deep Orbit',
        description: 'Violet and honey orbital drift with a balanced central pull.',
        params: { density: 65, intensity: 75, gravity: 0.95, orbital: 0.65, trail: 45, colorA: 'violet', colorB: 'honey' },
      },
      {
        id: 'amber-accretion',
        label: 'Amber Accretion',
        description: 'Warmer, denser field with stronger trails.',
        params: { density: 80, intensity: 82, gravity: 1.2, orbital: 0.85, trail: 55, colorA: 'amber', colorB: 'wax' },
      },
      {
        id: 'quiet-nebula',
        label: 'Quiet Nebula',
        description: 'Calmer low-density field for restrained projection.',
        params: { density: 40, intensity: 55, gravity: 0.5, orbital: 0.25, trail: 25, colorA: 'lavender', colorB: 'violet' },
      },
    ],
    budgets: sharedBudgets({ maxParticles: 900, maxFps: 45 }),
    transitions: sharedTransition,
    staticFallback: { mode: 'static-frame', label: 'Deterministic orbital still frame', reducedMotionInstant: true },
    lifecycleHooks: LIVING_SCENE_LIFECYCLE_HOOKS,
    renderer: 'canvas-2d-pool-v1',
    assets: [],
  },
  {
    registryVersion: LIVING_SCENE_REGISTRY_VERSION,
    id: 'emergent-network',
    label: 'Emergent Network',
    pack: LIVING_SCENES_PACK_ID,
    packVersion: LIVING_SCENES_PACK_VERSION,
    description: 'Illustrative connected particle nodes that draw nearby links as the field drifts.',
    tags: ['emergence', 'network', 'particles', 'connections'],
    provenance: sharedProvenance('Emergent Network'),
    parameters: [
      numberParam('density', 'Node density', 55, 0, 100, 5),
      numberParam('intensity', 'Glow intensity', 70, 0, 100, 5),
      numberParam('linkRadius', 'Link radius', 0.28, 0.12, 0.5, 0.01),
      numberParam('drift', 'Drift', 0.65, 0, 1, 0.05),
      numberParam('nodeSize', 'Node size', 1.2, 0.5, 2.5, 0.1),
      numberParam('glow', 'Node glow', 60, 0, 100, 5),
      colorParam('colorA', 'Primary colour', 'honey'),
      colorParam('colorB', 'Secondary colour', 'violet'),
    ],
    presets: [
      {
        id: 'golden-web',
        label: 'Golden Web',
        description: 'Warm honey links with gentle violet accents.',
        params: { density: 60, intensity: 75, linkRadius: 0.3, drift: 0.7, nodeSize: 1.2, glow: 65, colorA: 'honey', colorB: 'violet' },
      },
      {
        id: 'violet-mesh',
        label: 'Violet Mesh',
        description: 'Dense lavender mesh with shorter links.',
        params: { density: 70, intensity: 78, linkRadius: 0.24, drift: 0.7, nodeSize: 1.1, glow: 70, colorA: 'violet', colorB: 'lavender' },
      },
      {
        id: 'quiet-constellation',
        label: 'Quiet Constellation',
        description: 'Sparse, slower network for low-motion contexts.',
        params: { density: 35, intensity: 55, linkRadius: 0.2, drift: 0.4, nodeSize: 1.0, glow: 45, colorA: 'wax', colorB: 'lavender' },
      },
    ],
    budgets: sharedBudgets({ maxParticles: 480, maxLinks: 1600, maxFps: 45 }),
    transitions: sharedTransition,
    staticFallback: { mode: 'static-frame', label: 'Deterministic connected-node still frame', reducedMotionInstant: true },
    lifecycleHooks: LIVING_SCENE_LIFECYCLE_HOOKS,
    renderer: 'canvas-2d-pool-v1',
    assets: [],
  },
  {
    registryVersion: LIVING_SCENE_REGISTRY_VERSION,
    id: 'resonance-field',
    label: 'Resonance Field',
    pack: LIVING_SCENES_PACK_ID,
    packVersion: LIVING_SCENES_PACK_VERSION,
    description: 'Illustrative two-source interference field with bounded wave rings and particle glow.',
    tags: ['resonance', 'waves', 'interference', 'particles'],
    provenance: sharedProvenance('Resonance Field'),
    parameters: [
      numberParam('density', 'Particle density', 60, 0, 100, 5),
      numberParam('intensity', 'Glow intensity', 75, 0, 100, 5),
      numberParam('frequency', 'Wave frequency', 1.4, 0.5, 4, 0.1, 'Illustrative visual frequency, not a measured physical value.'),
      numberParam('damping', 'Damping', 0.45, 0.1, 1.2, 0.05),
      numberParam('separation', 'Source separation', 0.3, 0.15, 0.55, 0.01),
      numberParam('waveAmp', 'Wave amplitude', 0.14, 0.05, 0.3, 0.01),
      colorParam('colorA', 'Primary colour', 'honey'),
      colorParam('colorB', 'Secondary colour', 'lavender'),
    ],
    presets: [
      {
        id: 'interference-bloom',
        label: 'Interference Bloom',
        description: 'Balanced two-source honey and lavender interference.',
        params: { density: 60, intensity: 75, frequency: 1.6, damping: 0.4, separation: 0.32, waveAmp: 0.16, colorA: 'honey', colorB: 'lavender' },
      },
      {
        id: 'low-tide',
        label: 'Low Tide',
        description: 'Slower, softer field for quiet moments.',
        params: { density: 45, intensity: 60, frequency: 0.75, damping: 0.7, separation: 0.22, waveAmp: 0.11, colorA: 'cyan', colorB: 'lavender' },
      },
      {
        id: 'harmonic-pulse',
        label: 'Harmonic Pulse',
        description: 'Higher-frequency field with tighter damping.',
        params: { density: 72, intensity: 82, frequency: 2.4, damping: 0.3, separation: 0.4, waveAmp: 0.18, colorA: 'rose', colorB: 'honey' },
      },
    ],
    budgets: sharedBudgets({ maxParticles: 800, maxFps: 45 }),
    transitions: sharedTransition,
    staticFallback: { mode: 'static-frame', label: 'Deterministic interference still frame', reducedMotionInstant: true },
    lifecycleHooks: LIVING_SCENE_LIFECYCLE_HOOKS,
    renderer: 'canvas-2d-pool-v1',
    assets: [],
  },
];

const SCENES_BY_ID = new Map<string, LivingSceneDefinition>(SCENES.map((scene) => [scene.id, scene]));

function cloneScene(scene: LivingSceneDefinition): LivingSceneDefinition {
  return structuredClone(scene);
}

export function listLivingScenes(): LivingSceneDefinition[] {
  return SCENES.map(cloneScene);
}

export function getLivingScene(sceneId: string): LivingSceneDefinition | undefined {
  const scene = SCENES_BY_ID.get(sceneId);
  return scene ? cloneScene(scene) : undefined;
}

export function listLivingScenePacks() {
  return [
    {
      id: LIVING_SCENES_PACK_ID,
      version: LIVING_SCENES_PACK_VERSION,
      label: 'Living Worlds Core',
      description: 'Local illustrative Canvas 2D particle worlds with bounded pools and declarative parameters.',
      sceneIds: SCENES.map((scene) => scene.id),
    },
  ];
}

/** Compact, audience-safe catalog for Director pickers and typed AI discovery. */
export function livingSceneCatalog() {
  return {
    registryVersion: LIVING_SCENE_REGISTRY_VERSION,
    pack: { id: LIVING_SCENES_PACK_ID, version: LIVING_SCENES_PACK_VERSION },
    transitions: [...LIVING_SCENE_TRANSITIONS],
    colors: [...LIVING_SCENE_COLORS],
    lifecycleHooks: [...LIVING_SCENE_LIFECYCLE_HOOKS],
    scenes: SCENES.map((scene) => ({
      id: scene.id,
      label: scene.label,
      pack: scene.pack,
      packVersion: scene.packVersion,
      description: scene.description,
      tags: [...scene.tags],
      provenance: { ...scene.provenance },
      parameters: scene.parameters.map((param) => ({
        ...param,
        ...(param.values ? { values: [...param.values] } : {}),
      })),
      presets: scene.presets.map((preset) => ({ ...preset, params: { ...preset.params } })),
      budgets: { ...scene.budgets },
      transitions: { ...scene.transitions, supported: [...scene.transitions.supported] },
      staticFallback: { ...scene.staticFallback },
      lifecycleHooks: [...scene.lifecycleHooks],
      renderer: scene.renderer,
      assets: [...scene.assets],
    })),
  };
}

/**
 * Compact discovery view for typed AI tools, sized under the 6 KiB tool-output
 * budget. Each scene's parameters are a keyed map of tuples: numbers are
 * [default, min, max], colors are [default, 'colors'] referencing the shared
 * palette, booleans are [default], and other enums list their values after the
 * default. The Director picker uses the full livingSceneCatalog().
 */
export function livingSceneToolCatalog() {
  return {
    registryVersion: LIVING_SCENE_REGISTRY_VERSION,
    colors: [...LIVING_SCENE_COLORS],
    transitions: [...LIVING_SCENE_TRANSITIONS],
    scenes: SCENES.map((scene) => ({
      id: scene.id,
      label: scene.label,
      provenance: { illustrative: scene.provenance.illustrative },
      parameters: Object.fromEntries(
        scene.parameters.map((param) => [
          param.key,
          param.type === 'number'
            ? [param.default, param.min, param.max]
            : param.type === 'color'
              ? [param.default, 'colors']
              : param.type === 'boolean'
                ? [param.default]
                : [param.default, ...(param.values ?? [])],
        ]),
      ),
      presets: scene.presets.map((preset) => preset.id),
      limits: [scene.budgets.maxParticles, scene.budgets.maxFps, scene.budgets.maxBlocksPerPage],
    })),
  };
}

function cloneValue<T>(value: T): T {
  return structuredClone(value);
}

export function defaultLivingSceneParams(sceneId: string, presetId?: string): Record<string, LivingSceneParamValue> | null {
  const scene = SCENES_BY_ID.get(sceneId);
  if (!scene) return null;
  const params: Record<string, LivingSceneParamValue> = {};
  for (const spec of scene.parameters) params[spec.key] = spec.default;
  if (presetId) {
    const preset = scene.presets.find((entry) => entry.id === presetId);
    if (!preset) return null;
    for (const [key, value] of Object.entries(preset.params)) params[key] = value;
  }
  return params;
}

function validateParamValue(
  spec: LivingSceneParameterSpec,
  raw: unknown,
  path: string,
  findings: LivingSceneFinding[],
): LivingSceneParamValue | null {
  if (spec.type === 'number') {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      findings.push({ code: 'webstage.invalid_scene_params', path, message: `${path} must be a finite number.` });
      return null;
    }
    if ((spec.min !== undefined && raw < spec.min) || (spec.max !== undefined && raw > spec.max)) {
      findings.push({
        code: 'webstage.invalid_scene_params',
        path,
        message: `${path} must be between ${spec.min ?? '-inf'} and ${spec.max ?? 'inf'}.`,
      });
      return null;
    }
    return raw;
  }
  if (spec.type === 'boolean') {
    if (typeof raw !== 'boolean') {
      findings.push({ code: 'webstage.invalid_scene_params', path, message: `${path} must be a boolean.` });
      return null;
    }
    return raw;
  }
  if (spec.type === 'enum' || spec.type === 'color') {
    if (typeof raw !== 'string' || !(spec.values ?? []).includes(raw)) {
      findings.push({
        code: 'webstage.invalid_scene_params',
        path,
        message: `${path} must be one of: ${(spec.values ?? []).join(', ')}.`,
      });
      return null;
    }
    return raw;
  }
  findings.push({ code: 'webstage.invalid_scene_params', path, message: `${path} has an unsupported parameter type.` });
  return null;
}

export function resolveLivingSceneParams(
  sceneId: string,
  rawParams: unknown,
  findings: LivingSceneFinding[],
  options: { preset?: string; path?: string } = {},
): Record<string, LivingSceneParamValue> | null {
  const scene = SCENES_BY_ID.get(sceneId);
  const basePath = options.path ?? 'params';
  if (!scene) {
    findings.push({ code: 'webstage.unknown_living_scene', path: basePath.replace(/\.params$/, '.sceneId'), message: `Unknown Living Worlds scene "${sceneId}".` });
    return null;
  }
  if (rawParams !== undefined && (typeof rawParams !== 'object' || rawParams === null || Array.isArray(rawParams))) {
    findings.push({ code: 'webstage.invalid_scene_params', path: basePath, message: 'living-scene.params must be a plain object.' });
    return null;
  }
  const input = (rawParams ?? {}) as Record<string, unknown>;
  const byKey = new Map(scene.parameters.map((spec) => [spec.key, spec]));
  for (const key of Object.keys(input)) {
    if (!byKey.has(key)) {
      findings.push({ code: 'webstage.invalid_scene_params', path: `${basePath}.${key}`, message: `Unknown parameter "${key}" for scene "${scene.id}".` });
      return null;
    }
  }
  let preset: LivingScenePreset | undefined;
  if (options.preset !== undefined) {
    preset = scene.presets.find((entry) => entry.id === options.preset);
    if (!preset) {
      findings.push({ code: 'webstage.invalid_scene_params', path: basePath.replace(/\.params$/, '.preset'), message: `Unknown preset "${options.preset}" for scene "${scene.id}".` });
      return null;
    }
  }
  const resolved: Record<string, LivingSceneParamValue> = {};
  for (const spec of scene.parameters) {
    let value: unknown = spec.default;
    if (preset && Object.prototype.hasOwnProperty.call(preset.params, spec.key)) value = preset.params[spec.key];
    if (Object.prototype.hasOwnProperty.call(input, spec.key)) value = input[spec.key];
    const checked = validateParamValue(spec, value, `${basePath}.${spec.key}`, findings);
    if (checked === null) return null;
    resolved[spec.key] = checked;
  }
  return resolved;
}

function resolvePlayback(
  scene: LivingSceneDefinition,
  raw: unknown,
  path: string,
  findings: LivingSceneFinding[],
): LivingScenePlayback | null {
  if (raw !== undefined && (typeof raw !== 'object' || raw === null || Array.isArray(raw))) {
    findings.push({ code: 'webstage.invalid_scene_params', path, message: 'living-scene.playback must be a plain object.' });
    return null;
  }
  const input = (raw ?? {}) as Record<string, unknown>;
  const allowed = new Set(['playing', 'speed', 'maxFps', 'seed']);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) {
      findings.push({ code: 'webstage.invalid_scene_params', path: `${path}.${key}`, message: `Unknown playback field "${key}".` });
      return null;
    }
  }
  const playing = input.playing === undefined ? true : input.playing;
  if (typeof playing !== 'boolean') {
    findings.push({ code: 'webstage.invalid_scene_params', path: `${path}.playing`, message: 'playback.playing must be a boolean.' });
    return null;
  }
  const speed = input.speed === undefined ? 1 : input.speed;
  if (typeof speed !== 'number' || !Number.isFinite(speed) || speed < 0.1 || speed > 2) {
    findings.push({ code: 'webstage.invalid_scene_params', path: `${path}.speed`, message: 'playback.speed must be a finite number between 0.1 and 2.' });
    return null;
  }
  const maxFps = input.maxFps === undefined ? Math.min(30, scene.budgets.maxFps) : input.maxFps;
  if (typeof maxFps !== 'number' || !Number.isInteger(maxFps) || maxFps < 15 || maxFps > 60) {
    findings.push({ code: 'webstage.invalid_scene_params', path: `${path}.maxFps`, message: 'playback.maxFps must be an integer between 15 and 60.' });
    return null;
  }
  if (maxFps > scene.budgets.maxFps) {
    findings.push({
      code: 'webstage.scene_budget',
      path: `${path}.maxFps`,
      message: `Scene "${scene.id}" allows at most ${scene.budgets.maxFps} fps.`,
    });
    return null;
  }
  const seed = input.seed === undefined ? 1 : input.seed;
  if (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 0 || seed > 2147483647) {
    findings.push({ code: 'webstage.invalid_scene_params', path: `${path}.seed`, message: 'playback.seed must be an integer between 0 and 2147483647.' });
    return null;
  }
  return { playing, speed, maxFps, seed };
}

function resolveTransition(
  scene: LivingSceneDefinition,
  raw: unknown,
  path: string,
  findings: LivingSceneFinding[],
): LivingSceneTransitionSpec | null {
  if (raw !== undefined && (typeof raw !== 'object' || raw === null || Array.isArray(raw))) {
    findings.push({ code: 'webstage.invalid_scene_params', path, message: 'living-scene.transition must be a plain object.' });
    return null;
  }
  const input = (raw ?? {}) as Record<string, unknown>;
  const allowed = new Set(['style', 'durationMs']);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) {
      findings.push({ code: 'webstage.invalid_scene_params', path: `${path}.${key}`, message: `Unknown transition field "${key}".` });
      return null;
    }
  }
  const style = input.style === undefined ? scene.transitions.defaultStyle : input.style;
  if (typeof style !== 'string' || !(scene.transitions.supported as readonly string[]).includes(style)) {
    findings.push({
      code: 'webstage.invalid_scene_params',
      path: `${path}.style`,
      message: `Scene "${scene.id}" supports transitions: ${scene.transitions.supported.join(', ')}.`,
    });
    return null;
  }
  const durationMs = input.durationMs === undefined ? scene.transitions.defaultDurationMs : input.durationMs;
  if (
    typeof durationMs !== 'number' ||
    !Number.isInteger(durationMs) ||
    durationMs < scene.transitions.minDurationMs ||
    durationMs > scene.transitions.maxDurationMs
  ) {
    findings.push({
      code: 'webstage.invalid_scene_params',
      path: `${path}.durationMs`,
      message: `transition.durationMs must be an integer between ${scene.transitions.minDurationMs} and ${scene.transitions.maxDurationMs}.`,
    });
    return null;
  }
  return { style: style as LivingSceneTransition, durationMs };
}

export function validateLivingSceneBlockProps(
  rawProps: unknown,
  path: string,
): { ok: true; props: LivingSceneBlockProps } | { ok: false; findings: LivingSceneFinding[] } {
  const findings: LivingSceneFinding[] = [];
  if (typeof rawProps !== 'object' || rawProps === null || Array.isArray(rawProps)) {
    return { ok: false, findings: [{ code: 'webstage.invalid_scene_params', path, message: 'living-scene props must be an object.' }] };
  }
  const p = rawProps as Record<string, unknown>;
  const sceneId = typeof p.sceneId === 'string' ? p.sceneId : '';
  if (!ID_PATTERN.test(sceneId)) {
    findings.push({ code: 'webstage.invalid_scene_params', path: `${path}.sceneId`, message: 'living-scene.sceneId is required and must be a valid scene id.' });
    return { ok: false, findings };
  }
  const scene = SCENES_BY_ID.get(sceneId);
  if (!scene) {
    findings.push({
      code: 'webstage.unknown_living_scene',
      path: `${path}.sceneId`,
      message: `Unknown Living Worlds scene "${sceneId}".`,
    });
    return { ok: false, findings };
  }

  const title = p.title === undefined ? undefined : cleanTextValue(p.title, 120, `${path}.title`, findings);
  const caption = p.caption === undefined ? undefined : optionalTextValue(p.caption, 240, `${path}.caption`, findings);
  const source = p.source === undefined ? undefined : optionalTextValue(p.source, 200, `${path}.source`, findings);
  if (findings.length > 0) return { ok: false, findings };

  if (p.illustrative !== undefined && typeof p.illustrative !== 'boolean') {
    findings.push({ code: 'webstage.invalid_scene_params', path: `${path}.illustrative`, message: 'living-scene.illustrative must be a boolean.' });
    return { ok: false, findings };
  }
  const illustrative = p.illustrative === undefined ? true : p.illustrative;
  if (!illustrative && !source) {
    findings.push({
      code: 'webstage.metrics_missing_source',
      path: `${path}.source`,
      message: 'Non-illustrative living-scene blocks must declare a provenance source (or set illustrative: true).',
    });
    return { ok: false, findings };
  }

  let aspectRatio: LivingSceneBlockProps['aspectRatio'];
  if (p.aspectRatio !== undefined) {
    if (!['16:9', '4:3', '3:2', '1:1', 'auto'].includes(String(p.aspectRatio))) {
      findings.push({ code: 'webstage.invalid_scene_params', path: `${path}.aspectRatio`, message: 'living-scene.aspectRatio must be 16:9, 4:3, 3:2, 1:1, or auto.' });
      return { ok: false, findings };
    }
    aspectRatio = p.aspectRatio as LivingSceneBlockProps['aspectRatio'];
  }

  let background: string | undefined;
  if (p.background !== undefined) {
    if (typeof p.background !== 'string' || (p.background !== 'transparent' && !HEX_COLOR.test(p.background))) {
      findings.push({ code: 'webstage.invalid_scene_params', path: `${path}.background`, message: 'living-scene.background must be #RRGGBB or "transparent".' });
      return { ok: false, findings };
    }
    background = p.background;
  }

  let preset: string | undefined;
  if (p.preset !== undefined) {
    if (typeof p.preset !== 'string' || !ID_PATTERN.test(p.preset)) {
      findings.push({ code: 'webstage.invalid_scene_params', path: `${path}.preset`, message: 'living-scene.preset must be a valid preset id.' });
      return { ok: false, findings };
    }
    preset = p.preset;
  }

  const params = resolveLivingSceneParams(sceneId, p.params, findings, { preset, path: `${path}.params` });
  if (!params) return { ok: false, findings };
  const playback = resolvePlayback(scene, p.playback, `${path}.playback`, findings);
  if (!playback) return { ok: false, findings };
  const transition = resolveTransition(scene, p.transition, `${path}.transition`, findings);
  if (!transition) return { ok: false, findings };

  return {
    ok: true,
    props: {
      sceneId,
      ...(preset ? { preset } : {}),
      ...(title ? { title } : {}),
      ...(caption ? { caption } : {}),
      illustrative,
      ...(source ? { source } : {}),
      ...(aspectRatio ? { aspectRatio } : {}),
      ...(background ? { background } : {}),
      params,
      playback,
      transition,
    },
  };
}

function cleanTextValue(value: unknown, maxLen: number, path: string, findings: LivingSceneFinding[]): string | undefined {
  if (typeof value !== 'string') {
    findings.push({ code: 'webstage.invalid_scene_params', path, message: `${path} must be a string.` });
    return undefined;
  }
  const trimmed = value.replace(/\r\n/g, '\n').trim();
  if (trimmed.length === 0 || trimmed.length > maxLen || trimmed.includes('\0')) {
    findings.push({ code: 'webstage.invalid_scene_params', path, message: `${path} must be 1..${maxLen} characters.` });
    return undefined;
  }
  return trimmed;
}

function optionalTextValue(value: unknown, maxLen: number, path: string, findings: LivingSceneFinding[]): string | undefined {
  if (typeof value !== 'string') {
    findings.push({ code: 'webstage.invalid_scene_params', path, message: `${path} must be a string.` });
    return undefined;
  }
  const trimmed = value.replace(/\r\n/g, '\n').trim();
  if (trimmed.length > maxLen || trimmed.includes('\0')) {
    findings.push({ code: 'webstage.invalid_scene_params', path, message: `${path} exceeds ${maxLen} characters or contains a null byte.` });
    return undefined;
  }
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Resolve a named preset's full parameter object plus optional overrides. */
export function resolveLivingScenePreset(sceneId: string, presetId: string): Record<string, LivingSceneParamValue> | null {
  const findings: LivingSceneFinding[] = [];
  return resolveLivingSceneParams(sceneId, {}, findings, { preset: presetId });
}

export { cloneValue as cloneLivingSceneValue };
