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
export const LIVING_BIOLOGY_PACK_ID = 'living-worlds-biology';
export const LIVING_BIOLOGY_PACK_VERSION = 1 as const;
export const LIVING_LAB_PACK_ID = 'living-lab-parity';
export const LIVING_LAB_PACK_VERSION = 1 as const;
export const LIVING_LAB_RENDERER = 'living-lab-renderer-v1' as const;
export const LIVING_SCENE_PACK_IDS = [LIVING_SCENES_PACK_ID, LIVING_BIOLOGY_PACK_ID, LIVING_LAB_PACK_ID] as const;
export const LIVING_SCENE_PHRASES = ['CURIOSITY', 'WONDER', 'CONNECTION', 'EMERGENCE', 'RESONANCE', 'AWAKENING', 'STAGEMIND', 'A space to explore…'] as const;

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

// The eleven canvas transitions the Living Lab parity renderer (client/living-lab.js)
// carries, in the original source ordering. These are a distinct vocabulary from the
// generic living-scenes renderer and are validated against lab scenes only.
export const LIVING_LAB_TRANSITIONS = [
  'honeycomb-bloom',
  'portal-iris',
  'liquid-glass',
  'prismatic-sweep',
  'star-dispersal',
  'depth-zoom',
  'gravity-burst',
  'living-morph',
  'gravitational-portal',
  'liquid-typography',
  'fractal-descent',
] as const;
export type LivingLabTransition = (typeof LIVING_LAB_TRANSITIONS)[number];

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

// Human-readable labels for the Living Lab parity transitions so the Director
// transition picker reads naturally for lab scenes (kepler review C1).
export const LIVING_LAB_TRANSITION_LABELS: Record<LivingLabTransition, string> = {
  'honeycomb-bloom': 'Honeycomb bloom',
  'portal-iris': 'Portal iris',
  'liquid-glass': 'Liquid glass',
  'prismatic-sweep': 'Prismatic sweep',
  'star-dispersal': 'Star dispersal',
  'depth-zoom': 'Depth zoom',
  'gravity-burst': 'Gravity burst',
  'living-morph': 'Living morph',
  'gravitational-portal': 'Gravitational portal',
  'liquid-typography': 'Liquid typography',
  'fractal-descent': 'Fractal descent',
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

export const LIVING_SCENE_CONTROL_VERBS = ['step', 'replay', 'reset'] as const;
export type LivingSceneControlVerb = (typeof LIVING_SCENE_CONTROL_VERBS)[number];

export interface LivingSceneControl {
  verb: LivingSceneControlVerb;
  sequence: number;
  deltaSeconds?: number;
}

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
  supported: readonly (LivingSceneTransition | LivingLabTransition)[];
  defaultStyle: LivingSceneTransition | LivingLabTransition;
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

export const LIVING_SCENE_MAX_LOOKS = 20;

export interface LivingSceneLook {
  name: string;
  sceneId: string;
  params: Record<string, LivingSceneParamValue>;
  transition?: LivingSceneTransitionSpec;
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
  control?: LivingSceneControl;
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
  'control',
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

function enumParam(
  key: string,
  label: string,
  defaultValue: string,
  values: readonly string[],
  description?: string,
): LivingSceneParameterSpec {
  return { key, label, type: 'enum', default: defaultValue, values, ...(description ? { description } : {}) };
}

function booleanParam(
  key: string,
  label: string,
  defaultValue: boolean,
  description?: string,
): LivingSceneParameterSpec {
  return { key, label, type: 'boolean', default: defaultValue, ...(description ? { description } : {}) };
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

// The lab parity pack uses its own eleven-source-name transition vocabulary
// (mirrored in client/living-lab.js TRANSITION_STYLES) rather than the generic
// living-scenes fade/dissolve/vortex set.
const labTransition: LivingSceneTransitionPolicy = {
  supported: LIVING_LAB_TRANSITIONS,
  defaultStyle: 'living-morph',
  defaultDurationMs: 1800,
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

const BIOLOGY_PROVENANCE_NOTE =
  'Illustrative educational model adapted from the Living Stage Laboratory and Eli Laboratory concepts. No upstream code is copied; behaviour is a stylistic teaching approximation, not a calibrated biological or physical simulation.';

const biologyProvenance = (label: string): LivingSceneProvenance => ({
  pack: LIVING_BIOLOGY_PACK_ID,
  packVersion: LIVING_BIOLOGY_PACK_VERSION,
  source: `StageMind Living Worlds biology pack — ${label}`,
  reference: 'Eli Living Stage Laboratory (stage-effects.html) and Eli Laboratory (lab.html)',
  upstreamCommit: '93020bb79c5278b481a1a36c1c7ce5d3853559e2',
  license: 'Original StageMind MIT implementation; conceptual reference only, no upstream code or assets copied.',
  illustrative: true,
  note: BIOLOGY_PROVENANCE_NOTE,
});

const LAB_PROVENANCE_NOTE =
  'Derived near-verbatim from the original Eli Effects Lab renderer (stage-effects.html), pinned at Eli commit b85b38abdc77fc28c3f8b8af8e767830ea89e72a (git blob ec5a0ed5c2126354c15882c09697f91146ebe668, 93660 bytes). Reproduces the source 6400-particle persistent pool, Gray-Scott reaction-diffusion background with its four diffusion presets and four spectrum hues, the illustrative biology layer (EM wave, cymatic plate, black-hole accretion, mycelium, membranes, microbes), vivid additive glow compositing, classic gravity N-body with gravity-burst exit, particle typography with cosmic-dust dispersal, the eleven canvas transitions and adaptive quality. This is a near-verbatim port adapted to StageMind\'s renderer interface, not a clean-room rewrite. The upstream repository declares no licence file; no upstream assets are vendored and the pinned HTML is kept locally only as a comparison reference.';

const labProvenance = (label: string): LivingSceneProvenance => ({
  pack: LIVING_LAB_PACK_ID,
  packVersion: LIVING_LAB_PACK_VERSION,
  source: `StageMind Living Worlds Effects Lab — ${label}`,
  reference: 'Eli Effects Lab (stage-effects.html) — pinned commit b85b38abdc77fc28c3f8b8af8e767830ea89e72a, blob ec5a0ed5c2126354c15882c09697f91146ebe668',
  upstreamCommit: 'b85b38abdc77fc28c3f8b8af8e767830ea89e72a',
  license: 'Near-verbatim derivation from Eli stage-effects.html at b85b38a; upstream repository declares no licence file, so reuse terms are unresolved. Not a clean-room rewrite; no upstream assets are vendored.',
  illustrative: true,
  note: LAB_PROVENANCE_NOTE,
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
  {
    registryVersion: LIVING_SCENE_REGISTRY_VERSION,
    id: 'mycelium',
    label: 'Mycelium',
    pack: LIVING_BIOLOGY_PACK_ID,
    packVersion: LIVING_BIOLOGY_PACK_VERSION,
    description: 'Illustrative branching mycelial growth with travelling nutrient pulses and bounded branch convergence.',
    tags: ['biology', 'mycelium', 'growth', 'network', 'fungal'],
    provenance: biologyProvenance('Mycelium'),
    parameters: [
      numberParam('density', 'Particle density', 65, 0, 100, 5),
      numberParam('intensity', 'Glow intensity', 75, 0, 100, 5),
      numberParam('growthRate', 'Growth rate', 1, 0.2, 3, 0.1, 'Illustrative branching growth speed, not a measured biological rate.'),
      numberParam('connection', 'Connection strength', 45, 0, 100, 5),
      numberParam('attraction', 'Branch attraction', 40, 0, 100, 5),
      numberParam('dispersion', 'Dispersion', 20, 0, 100, 5),
      colorParam('colorA', 'Primary colour', 'amber'),
      colorParam('colorB', 'Secondary colour', 'lavender'),
    ],
    presets: [
      {
        id: 'amber-mycelium',
        label: 'Amber Mycelium',
        description: 'Warm branching filaments with gentle nutrient pulses.',
        params: { density: 65, intensity: 75, growthRate: 1, connection: 45, attraction: 40, dispersion: 20, colorA: 'amber', colorB: 'lavender' },
      },
      {
        id: 'bioluminescent-web',
        label: 'Bioluminescent Web',
        description: 'Cooler cyan and emerald network with stronger connections.',
        params: { density: 78, intensity: 86, growthRate: 1.5, connection: 70, attraction: 55, dispersion: 25, colorA: 'cyan', colorB: 'emerald' },
      },
      {
        id: 'deep-roots',
        label: 'Deep Roots',
        description: 'Slower, sparse growth for restrained moments.',
        params: { density: 45, intensity: 58, growthRate: 0.6, connection: 30, attraction: 30, dispersion: 15, colorA: 'wax', colorB: 'amber' },
      },
    ],
    budgets: sharedBudgets({ maxParticles: 720, maxLinks: 1800, maxFps: 45 }),
    transitions: sharedTransition,
    staticFallback: { mode: 'static-frame', label: 'Deterministic branching mycelium still frame', reducedMotionInstant: true },
    lifecycleHooks: LIVING_SCENE_LIFECYCLE_HOOKS,
    renderer: 'canvas-2d-pool-v1',
    assets: [],
  },
  {
    registryVersion: LIVING_SCENE_REGISTRY_VERSION,
    id: 'cellular-membrane',
    label: 'Cellular Membrane',
    pack: LIVING_BIOLOGY_PACK_ID,
    packVersion: LIVING_BIOLOGY_PACK_VERSION,
    description: 'Illustrative flexible membrane boundary with interior particles, selective transport and organic motion.',
    tags: ['biology', 'cell', 'membrane', 'transport', 'diffusion'],
    provenance: biologyProvenance('Cellular Membrane'),
    parameters: [
      numberParam('density', 'Particle density', 65, 0, 100, 5),
      numberParam('intensity', 'Glow intensity', 72, 0, 100, 5),
      numberParam('permeability', 'Permeability', 45, 0, 100, 5, 'Illustrative selective-transport control, not a measured membrane property.'),
      numberParam('fluidity', 'Membrane fluidity', 50, 0, 100, 5),
      numberParam('transport', 'Transport pulses', 50, 0, 100, 5),
      numberParam('zoom', 'Camera zoom', 1, 0.6, 1.8, 0.05),
      colorParam('colorA', 'Primary colour', 'cyan'),
      colorParam('colorB', 'Secondary colour', 'emerald'),
    ],
    presets: [
      {
        id: 'resting-cell',
        label: 'Resting Cell',
        description: 'Calm membrane with slow diffusion.',
        params: { density: 60, intensity: 68, permeability: 35, fluidity: 40, transport: 35, zoom: 1, colorA: 'cyan', colorB: 'emerald' },
      },
      {
        id: 'active-transport',
        label: 'Active Transport',
        description: 'Lively membrane with frequent illustrative transport pulses.',
        params: { density: 72, intensity: 80, permeability: 62, fluidity: 65, transport: 78, zoom: 1.1, colorA: 'emerald', colorB: 'cyan' },
      },
      {
        id: 'permeable-membrane',
        label: 'Permeable Membrane',
        description: 'More open boundary with stronger exchange.',
        params: { density: 68, intensity: 76, permeability: 85, fluidity: 58, transport: 64, zoom: 1.0, colorA: 'lavender', colorB: 'cyan' },
      },
    ],
    budgets: sharedBudgets({ maxParticles: 760, maxLinks: 0, maxFps: 45 }),
    transitions: sharedTransition,
    staticFallback: { mode: 'static-frame', label: 'Deterministic membrane still frame', reducedMotionInstant: true },
    lifecycleHooks: LIVING_SCENE_LIFECYCLE_HOOKS,
    renderer: 'canvas-2d-pool-v1',
    assets: [],
  },
  {
    registryVersion: LIVING_SCENE_REGISTRY_VERSION,
    id: 'microbial-world',
    label: 'Microbial World',
    pack: LIVING_BIOLOGY_PACK_ID,
    packVersion: LIVING_BIOLOGY_PACK_VERSION,
    description: 'Illustrative microscopic organisms with organic swimming, attraction, avoidance and bounded division.',
    tags: ['biology', 'microbes', 'swimming', 'division', 'depth'],
    provenance: biologyProvenance('Microbial World'),
    parameters: [
      numberParam('density', 'Particle density', 65, 0, 100, 5),
      numberParam('intensity', 'Glow intensity', 75, 0, 100, 5),
      numberParam('swimSpeed', 'Swim speed', 0.8, 0.1, 2.5, 0.1, 'Illustrative motion speed, not a calibrated organism velocity.'),
      numberParam('attraction', 'Attraction', 45, 0, 100, 5),
      numberParam('dispersion', 'Dispersion', 50, 0, 100, 5),
      numberParam('division', 'Division activity', 40, 0, 100, 5, 'Bounded illustrative population control, not a growth model.'),
      numberParam('depth', 'Depth variation', 50, 0, 100, 5),
      numberParam('zoom', 'Camera zoom', 1, 0.6, 1.8, 0.05),
      colorParam('colorA', 'Primary colour', 'cyan'),
      colorParam('colorB', 'Secondary colour', 'emerald'),
    ],
    presets: [
      {
        id: 'quiet-pond',
        label: 'Quiet Pond',
        description: 'Slow drifting organisms with low division activity.',
        params: { density: 55, intensity: 66, swimSpeed: 0.45, attraction: 35, dispersion: 40, division: 20, depth: 40, zoom: 1, colorA: 'cyan', colorB: 'emerald' },
      },
      {
        id: 'active-culture',
        label: 'Active Culture',
        description: 'Lively swimming and illustrative division.',
        params: { density: 75, intensity: 82, swimSpeed: 1.25, attraction: 55, dispersion: 60, division: 65, depth: 55, zoom: 1.08, colorA: 'emerald', colorB: 'cyan' },
      },
      {
        id: 'deep-microcosm',
        label: 'Deep Microcosm',
        description: 'Stronger depth variation and soft focus.',
        params: { density: 68, intensity: 72, swimSpeed: 0.75, attraction: 42, dispersion: 52, division: 36, depth: 82, zoom: 0.92, colorA: 'lavender', colorB: 'rose' },
      },
    ],
    budgets: sharedBudgets({ maxParticles: 640, maxLinks: 0, maxFps: 45 }),
    transitions: sharedTransition,
    staticFallback: { mode: 'static-frame', label: 'Deterministic microbial still frame', reducedMotionInstant: true },
    lifecycleHooks: LIVING_SCENE_LIFECYCLE_HOOKS,
    renderer: 'canvas-2d-pool-v1',
    assets: [],
  },
  {
    registryVersion: LIVING_SCENE_REGISTRY_VERSION,
    id: 'particle-typography',
    label: 'Particle Typography',
    pack: LIVING_BIOLOGY_PACK_ID,
    packVersion: LIVING_BIOLOGY_PACK_VERSION,
    description: 'Illustrative particles form approved words and short phrases using locally bundled fonts, with gradual formation and dissolution.',
    tags: ['typography', 'particles', 'words', 'text', 'dissolution'],
    provenance: biologyProvenance('Particle Typography'),
    parameters: [
      numberParam('density', 'Particle density', 80, 20, 100, 5),
      numberParam('intensity', 'Glow intensity', 85, 0, 100, 5),
      enumParam('phrase', 'Approved phrase', 'CURIOSITY', LIVING_SCENE_PHRASES, 'Only approved locally bundled phrases are supported.'),
      numberParam('formation', 'Formation', 88, 0, 100, 1, '0 dissolves the particles into space; 100 fully forms the phrase.'),
      numberParam('dispersion', 'Dispersion', 25, 0, 100, 5),
      numberParam('zoom', 'Camera zoom', 1, 0.6, 1.8, 0.05),
      colorParam('colorA', 'Primary colour', 'wax'),
      colorParam('colorB', 'Secondary colour', 'honey'),
    ],
    presets: [
      {
        id: 'curiosity',
        label: 'Curiosity',
        description: 'Warm formed CURIOSITY with gentle dispersion.',
        params: { density: 84, intensity: 85, phrase: 'CURIOSITY', formation: 92, dispersion: 18, zoom: 1, colorA: 'wax', colorB: 'honey' },
      },
      {
        id: 'wonder',
        label: 'Wonder',
        description: 'Soft WONDER phrase for reflection.',
        params: { density: 78, intensity: 80, phrase: 'WONDER', formation: 88, dispersion: 22, zoom: 1, colorA: 'lavender', colorB: 'wax' },
      },
      {
        id: 'connection',
        label: 'Connection',
        description: 'Wide CONNECTION phrase with light dispersion.',
        params: { density: 86, intensity: 84, phrase: 'CONNECTION', formation: 90, dispersion: 20, zoom: 0.94, colorA: 'honey', colorB: 'lavender' },
      },
    ],
    budgets: sharedBudgets({ maxParticles: 900, maxLinks: 0, maxFps: 45 }),
    transitions: sharedTransition,
    staticFallback: { mode: 'static-frame', label: 'Deterministic typography still frame', reducedMotionInstant: true },
    lifecycleHooks: LIVING_SCENE_LIFECYCLE_HOOKS,
    renderer: 'canvas-2d-pool-v1',
    assets: ['client/fonts/fraunces-latin-var.woff2'],
  },
  {
    registryVersion: LIVING_SCENE_REGISTRY_VERSION,
    id: 'lab-fields',
    label: 'Effects Lab Fields',
    pack: LIVING_LAB_PACK_ID,
    packVersion: LIVING_LAB_PACK_VERSION,
    description: 'Authentic extraction of the original Eli Effects Lab governing fields: stars, growth, orbit, blackhole, waves, cymatics, em, network, mycelium, membrane, microbes, glyph, fluid, fractal and aurora, rendered from a persistent 6400-particle pool over a Gray-Scott reaction-diffusion atmosphere with its diffusion presets, spectrum hues and adaptive quality.',
    tags: ['lab', 'parity', 'fields', 'reaction-diffusion', 'gravity', 'additive', 'biology'],
    provenance: labProvenance('Governing fields'),
    parameters: [
      enumParam('world', 'Governing field', 'stars', ['stars', 'growth', 'orbit', 'blackhole', 'waves', 'cymatics', 'em', 'network', 'mycelium', 'membrane', 'microbes', 'glyph', 'fluid', 'fractal', 'aurora'], 'The governing field shaping the persistent particle population.'),
      numberParam('density', 'Particle density', 100, 0, 100, 5, 'Percentage of the 6400-particle pool in use.'),
      numberParam('atmo', 'Atmosphere strength', 75, 0, 100, 5, 'Vivid additive aurora/glow banding intensity.'),
      numberParam('speed', 'Speed', 1, 0.15, 2, 0.05, 'Global animation time-scale multiplier.'),
      numberParam('frequency', 'Field frequency', 180, 40, 360, 5, 'Governing field spatial frequency.'),
      numberParam('luminosity', 'Luminosity', 50, 0, 100, 1, 'Additive glow and bloom brightness around the source default (50 = original).'),
      numberParam('trail', 'Trail intensity', 50, 0, 100, 1, 'Luminous persistence of trajectories around the source default (50 = original).'),
      booleanParam('continuity', 'Preserve population', true, 'Keep the same persistent particle identities across field changes.'),
      enumParam('quality', 'Render budget', 'auto', ['auto', 'high', 'low'], 'Adaptive quality scales the particle pool to the measured frame rate on lower-powered GPUs.'),
      enumParam('spectrum', 'Diffusion spectrum', 'cyan', ['amber', 'cyan', 'violet', 'rose'], 'The reaction-diffusion background hue.'),
      enumParam('preset', 'Diffusion preset', 'maze', ['maze', 'pearls', 'coral', 'spots'], 'The reaction-diffusion feed/kill/diffusion preset.'),
    ],
    presets: [
      { id: 'spiral-stars', label: 'Spiral Stars', description: 'The classic three-arm star spiral with diffuse field.', params: { world: 'stars', density: 100, atmo: 75, speed: 1, frequency: 180, continuity: true } },
      { id: 'vivid-aurora', label: 'Vivid Aurora', description: 'Aurora governing field with strong additive banding.', params: { world: 'aurora', density: 100, atmo: 92, speed: 1, frequency: 180, continuity: true } },
      { id: 'fractal-descent', label: 'Fractal Descent', description: 'Bounded Mandelbrot atmosphere descent.', params: { world: 'fractal', density: 100, atmo: 88, speed: 1, frequency: 180, continuity: true } },
      { id: 'black-hole-accretion', label: 'Black Hole Accretion', description: 'Illustrative black-hole accretion and lensing over the particle field.', params: { world: 'blackhole', density: 100, atmo: 60, speed: 1, frequency: 180, continuity: true } },
      { id: 'electromagnetic-wave', label: 'Electromagnetic Wave', description: 'Two perpendicular oscillating field planes.', params: { world: 'em', density: 100, atmo: 55, speed: 1, frequency: 180, continuity: true } },
      { id: 'cymatic-plate', label: 'Cymatic Plate', description: 'Grains collecting along real nodal contours on a vibrating plate.', params: { world: 'cymatics', density: 100, atmo: 60, speed: 1, frequency: 180, continuity: true } },
    ],
    budgets: sharedBudgets({ maxParticles: 6400, maxLinks: 0, maxFps: 60 }),
    transitions: labTransition,
    staticFallback: { mode: 'static-frame', label: 'Deterministic living-lab still frame', reducedMotionInstant: true },
    lifecycleHooks: LIVING_SCENE_LIFECYCLE_HOOKS,
    renderer: LIVING_LAB_RENDERER,
    assets: [],
  },
  {
    registryVersion: LIVING_SCENE_REGISTRY_VERSION,
    id: 'lab-gravity-burst',
    label: 'Gravity Burst',
    pack: LIVING_LAB_PACK_ID,
    packVersion: LIVING_LAB_PACK_VERSION,
    description: 'The classic gravity N-body field (3000 bodies) collapsing and then bursting outward through a luminous snapshot burst — the original Lab exit transition.',
    tags: ['lab', 'parity', 'gravity', 'n-body', 'burst', 'transition'],
    provenance: labProvenance('Gravity burst'),
    parameters: [
      numberParam('density', 'Body population', 100, 0, 100, 5, 'Percentage of the 3000-body gravity field in use.'),
      numberParam('intensity', 'Glow intensity', 75, 0, 100, 5),
      numberParam('speed', 'Speed', 1, 0.15, 2, 0.05, 'Global animation time-scale multiplier.'),
      numberParam('atmo', 'Atmosphere strength', 75, 0, 100, 5, 'Available to shared Effects Lab looks; classic gravity does not draw the atmosphere canvas.'),
      numberParam('frequency', 'Field frequency', 180, 40, 360, 5, 'Available to shared Effects Lab looks.'),
      numberParam('luminosity', 'Luminosity', 50, 0, 100, 1, 'Additive glow brightness around the source default (50 = original).'),
      numberParam('trail', 'Trail intensity', 50, 0, 100, 1, 'Luminous persistence of gravity trajectories around the source default (50 = original).'),
      enumParam('quality', 'Render budget', 'auto', ['auto', 'high', 'low'], 'Adaptive quality mode. High never silently reduces the pool.'),
      enumParam('spectrum', 'Diffusion spectrum', 'violet', ['amber', 'cyan', 'violet', 'rose'], 'The reaction-diffusion background hue.'),
      enumParam('preset', 'Diffusion preset', 'coral', ['maze', 'pearls', 'coral', 'spots'], 'The reaction-diffusion feed/kill/diffusion preset.'),
    ],
    presets: [
      { id: 'collapse-burst', label: 'Collapse & Burst', description: 'Full gravity field that collapses then bursts.', params: { density: 100, intensity: 75 } },
    ],
    budgets: sharedBudgets({ maxParticles: 3000, maxLinks: 0, maxFps: 60 }),
    transitions: labTransition,
    staticFallback: { mode: 'static-frame', label: 'Deterministic gravity still frame', reducedMotionInstant: true },
    lifecycleHooks: LIVING_SCENE_LIFECYCLE_HOOKS,
    renderer: LIVING_LAB_RENDERER,
    assets: [],
  },
  {
    registryVersion: LIVING_SCENE_REGISTRY_VERSION,
    id: 'lab-particle-text',
    label: 'Particle Typography',
    pack: LIVING_LAB_PACK_ID,
    packVersion: LIVING_LAB_PACK_VERSION,
    description: 'Particle typography: the persistent population forms a phrase, then dissolves into cosmic dust dispersal — the original Lab glyph formation path.',
    tags: ['lab', 'parity', 'typography', 'glyph', 'dust', 'dispersal'],
    provenance: labProvenance('Particle typography'),
    parameters: [
      enumParam('phrase', 'Phrase', 'STAGEMIND', [...LIVING_SCENE_PHRASES], 'The phrase the particles form (approved audience-safe text only).'),
      numberParam('density', 'Particle density', 100, 0, 100, 5),
      numberParam('dispersion', 'Dispersion', 25, 0, 100, 5),
      numberParam('atmo', 'Atmosphere strength', 75, 0, 100, 5, 'Vivid additive aurora/glow banding intensity.'),
      numberParam('speed', 'Speed', 1, 0.15, 2, 0.05, 'Global animation time-scale multiplier.'),
      numberParam('frequency', 'Field frequency', 180, 40, 360, 5, 'Governing field spatial frequency.'),
      numberParam('luminosity', 'Luminosity', 50, 0, 100, 1, 'Additive glow brightness around the source default (50 = original).'),
      numberParam('trail', 'Trail intensity', 50, 0, 100, 1, 'Luminous persistence of typography trails around the source default (50 = original).'),
      enumParam('quality', 'Render budget', 'auto', ['auto', 'high', 'low'], 'Adaptive quality mode. High never silently reduces the pool.'),
      enumParam('spectrum', 'Diffusion spectrum', 'violet', ['amber', 'cyan', 'violet', 'rose'], 'The reaction-diffusion background hue.'),
      enumParam('preset', 'Diffusion preset', 'maze', ['maze', 'pearls', 'coral', 'spots'], 'The reaction-diffusion feed/kill/diffusion preset.'),
    ],
    presets: [
      { id: 'formed', label: 'Formed', description: 'Particles form the phrase, then disperse.', params: { phrase: 'STAGEMIND', density: 100, dispersion: 25 } },
    ],
    budgets: sharedBudgets({ maxParticles: 6400, maxLinks: 0, maxFps: 60 }),
    transitions: labTransition,
    staticFallback: { mode: 'static-frame', label: 'Deterministic typography still frame', reducedMotionInstant: true },
    lifecycleHooks: LIVING_SCENE_LIFECYCLE_HOOKS,
    renderer: LIVING_LAB_RENDERER,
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
      sceneIds: SCENES.filter((scene) => scene.pack === LIVING_SCENES_PACK_ID).map((scene) => scene.id),
    },
    {
      id: LIVING_BIOLOGY_PACK_ID,
      version: LIVING_BIOLOGY_PACK_VERSION,
      label: 'Living Worlds Biology',
      description: 'Illustrative biology teaching worlds (mycelium, membrane, microbes, particle typography) with bounded populations.',
      sceneIds: SCENES.filter((scene) => scene.pack === LIVING_BIOLOGY_PACK_ID).map((scene) => scene.id),
    },
    {
      id: LIVING_LAB_PACK_ID,
      version: LIVING_LAB_PACK_VERSION,
      label: 'Living Lab Parity',
      description: 'Faithful port of the original Eli Effects Lab renderer: 6400-particle pool, Gray-Scott reaction-diffusion, vivid additive compositing, classic gravity N-body with burst exit, particle typography and the eleven canvas transitions.',
      sceneIds: SCENES.filter((scene) => scene.pack === LIVING_LAB_PACK_ID).map((scene) => scene.id),
    },
  ];
}

/** Compact, audience-safe catalog for Director pickers and typed AI discovery. */
export function livingSceneCatalog() {
  return {
    registryVersion: LIVING_SCENE_REGISTRY_VERSION,
    pack: { id: LIVING_SCENES_PACK_ID, version: LIVING_SCENES_PACK_VERSION },
    packs: listLivingScenePacks(),
    transitions: [...LIVING_SCENE_TRANSITIONS],
    transitionLabels: { ...LIVING_SCENE_TRANSITION_LABELS, ...LIVING_LAB_TRANSITION_LABELS },
    transitionDurationMs: { default: 280, min: 0, max: 8000 },
    controlVerbs: [...LIVING_SCENE_CONTROL_VERBS],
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
    transitionDurationMs: [0, 8000],
    scenes: SCENES.map((scene) => ({
      id: scene.id,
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

const LOOK_NAME_FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);

export function validateLivingSceneLook(
  raw: unknown,
  path: string,
): { ok: true; look: LivingSceneLook } | { ok: false; findings: LivingSceneFinding[] } {
  const findings: LivingSceneFinding[] = [];
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, findings: [{ code: 'webstage.invalid_scene_params', path, message: `${path} must be a look object.` }] };
  }
  const input = raw as Record<string, unknown>;
  for (const key of Object.keys(input)) {
    if (!['name', 'sceneId', 'params', 'transition'].includes(key)) {
      findings.push({ code: 'webstage.invalid_scene_params', path: `${path}.${key}`, message: `Unknown look field "${key}".` });
      return { ok: false, findings };
    }
  }
  if (typeof input.name !== 'string') {
    findings.push({ code: 'webstage.invalid_scene_params', path: `${path}.name`, message: 'look.name must be a string.' });
    return { ok: false, findings };
  }
  const name = input.name.trim();
  if (!name || name.length > 40 || name.includes('\0') || LOOK_NAME_FORBIDDEN.has(name)) {
    findings.push({ code: 'webstage.invalid_scene_params', path: `${path}.name`, message: 'look.name must be 1..40 safe characters.' });
    return { ok: false, findings };
  }
  const sceneId = typeof input.sceneId === 'string' ? input.sceneId : '';
  if (!ID_PATTERN.test(sceneId)) {
    findings.push({ code: 'webstage.invalid_scene_params', path: `${path}.sceneId`, message: 'look.sceneId must be a valid Living Worlds scene id.' });
    return { ok: false, findings };
  }
  const scene = SCENES_BY_ID.get(sceneId);
  if (!scene) {
    findings.push({ code: 'webstage.unknown_living_scene', path: `${path}.sceneId`, message: `Unknown Living Worlds scene "${sceneId}".` });
    return { ok: false, findings };
  }
  if (input.params !== undefined && (typeof input.params !== 'object' || input.params === null || Array.isArray(input.params))) {
    findings.push({ code: 'webstage.invalid_scene_params', path: `${path}.params`, message: 'look.params must be a plain object.' });
    return { ok: false, findings };
  }
  const params = resolveLivingSceneParams(sceneId, input.params, findings, { path: `${path}.params` });
  if (!params) return { ok: false, findings };
  let transition: LivingSceneTransitionSpec | undefined;
  if (input.transition !== undefined) {
    const parsed = resolveTransition(scene, input.transition, `${path}.transition`, findings);
    if (!parsed) return { ok: false, findings };
    transition = parsed;
  }
  return { ok: true, look: { name, sceneId, params, ...(transition ? { transition } : {}) } };
}

export function validateLivingSceneLooks(
  raw: unknown,
  path: string,
): { ok: true; looks: LivingSceneLook[] } | { ok: false; findings: LivingSceneFinding[] } {
  if (raw === undefined) return { ok: true, looks: [] };
  if (!Array.isArray(raw)) {
    return { ok: false, findings: [{ code: 'webstage.invalid_scene_params', path, message: `${path} must be an array of saved looks.` }] };
  }
  if (raw.length > LIVING_SCENE_MAX_LOOKS) {
    return { ok: false, findings: [{ code: 'webstage.invalid_scene_params', path, message: `${path} may contain at most ${LIVING_SCENE_MAX_LOOKS} saved looks.` }] };
  }
  const looks: LivingSceneLook[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i += 1) {
    const checked = validateLivingSceneLook(raw[i], `${path}[${i}]`);
    if (!checked.ok) return { ok: false, findings: checked.findings };
    if (seen.has(checked.look.name)) {
      return { ok: false, findings: [{ code: 'webstage.invalid_scene_params', path: `${path}[${i}].name`, message: `Duplicate saved look name "${checked.look.name}".` }] };
    }
    seen.add(checked.look.name);
    looks.push(checked.look);
  }
  return { ok: true, looks };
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
  let control: LivingSceneControl | undefined;
  if (p.control !== undefined) {
    if (typeof p.control !== 'object' || p.control === null || Array.isArray(p.control)) {
      findings.push({ code: 'webstage.invalid_scene_params', path: `${path}.control`, message: 'living-scene.control must be a plain object.' });
      return { ok: false, findings };
    }
    const c = p.control as Record<string, unknown>;
    for (const key of Object.keys(c)) {
      if (!['verb', 'sequence', 'deltaSeconds'].includes(key)) {
        findings.push({ code: 'webstage.invalid_scene_params', path: `${path}.control.${key}`, message: `Unknown control field "${key}".` });
        return { ok: false, findings };
      }
    }
    if (typeof c.verb !== 'string' || !(LIVING_SCENE_CONTROL_VERBS as readonly string[]).includes(c.verb)) {
      findings.push({ code: 'webstage.invalid_scene_params', path: `${path}.control.verb`, message: `control.verb must be one of: ${LIVING_SCENE_CONTROL_VERBS.join(', ')}.` });
      return { ok: false, findings };
    }
    if (typeof c.sequence !== 'number' || !Number.isInteger(c.sequence) || c.sequence < 0 || c.sequence > 2147483647) {
      findings.push({ code: 'webstage.invalid_scene_params', path: `${path}.control.sequence`, message: 'control.sequence must be a non-negative integer.' });
      return { ok: false, findings };
    }
    let deltaSeconds: number | undefined;
    if (c.deltaSeconds !== undefined) {
      if (c.verb !== 'step') {
        findings.push({ code: 'webstage.invalid_scene_params', path: `${path}.control.deltaSeconds`, message: 'control.deltaSeconds is only valid for step.' });
        return { ok: false, findings };
      }
      if (typeof c.deltaSeconds !== 'number' || !Number.isFinite(c.deltaSeconds) || c.deltaSeconds < 0.016 || c.deltaSeconds > 0.5) {
        findings.push({ code: 'webstage.invalid_scene_params', path: `${path}.control.deltaSeconds`, message: 'control.deltaSeconds must be between 0.016 and 0.5.' });
        return { ok: false, findings };
      }
      deltaSeconds = c.deltaSeconds;
    }
    control = { verb: c.verb as LivingSceneControlVerb, sequence: c.sequence, ...(deltaSeconds !== undefined ? { deltaSeconds } : {}) };
  }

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
      ...(control ? { control } : {}),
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
