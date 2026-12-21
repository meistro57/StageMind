// StageMind Live Web Stage — Trusted Component Registry & Theme Tokens
// (Slice 2 / #46, parent Epic #44).
//
// Closed, locally bundled declarative component vocabulary and semantic theme
// token validators. Zero arbitrary HTML, CSS strings, inline event handlers,
// remote URLs, data:/javascript: URIs, or SVG-as-media payloads are permitted.

import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import {
  LIVING_SCENE_BLOCK_PROP_KEYS,
  validateLivingSceneBlockProps,
  type LivingSceneBlockProps,
} from './living-scenes.ts';

export const WEB_STAGE_LAYOUTS = [
  'hero-landing',
  'split-feature',
  'editorial-grid',
  'showcase-bento',
  'magazine-story',
  'data-brief',
  'focus-stage',
  'spatial-gallery',
  'stack',
] as const;
export type WebStageLayoutRole = (typeof WEB_STAGE_LAYOUTS)[number];

export const WEB_STAGE_THEMES = [
  'midnight-prism',
  'editorial-ink',
  'aurora-studio',
  'high-contrast',
  'awakening-dusk',
  'ivory-atelier',
] as const;
export type WebStageThemeRole = (typeof WEB_STAGE_THEMES)[number];

export const WEB_STAGE_ACCENTS = ['cyan', 'violet', 'amber', 'emerald', 'rose', 'gold'] as const;
export type WebStageAccentRole = (typeof WEB_STAGE_ACCENTS)[number];

export const WEB_STAGE_DENSITIES = ['comfortable', 'compact', 'spacious'] as const;
export type WebStageDensityRole = (typeof WEB_STAGE_DENSITIES)[number];

export const WEB_STAGE_SURFACES = ['glass', 'elevated', 'solid', 'minimal'] as const;
export type WebStageSurfaceRole = (typeof WEB_STAGE_SURFACES)[number];

export const WEB_STAGE_TYPOGRAPHIES = ['editorial', 'geometric', 'humanist'] as const;
export type WebStageTypographyRole = (typeof WEB_STAGE_TYPOGRAPHIES)[number];

export const WEB_STAGE_MOTIONS = ['smooth', 'crisp', 'none'] as const;
export type WebStageMotionRole = (typeof WEB_STAGE_MOTIONS)[number];

export const WEB_STAGE_RADII = ['sharp', 'soft', 'pill'] as const;
export type WebStageRadiusRole = (typeof WEB_STAGE_RADII)[number];

export const WEB_STAGE_REGIONS = ['main', 'header', 'aside', 'footer', 'overlay'] as const;
export type WebStageRegion = (typeof WEB_STAGE_REGIONS)[number];

export const WEB_STAGE_PRESENTATION_MODES = ['showcase', 'cinematic', 'overlay'] as const;
export type WebStagePresentationMode = (typeof WEB_STAGE_PRESENTATION_MODES)[number];

export const WEB_STAGE_PRESENTATION_APPEARANCES = ['fade', 'rise', 'none'] as const;
export type WebStagePresentationAppearance = (typeof WEB_STAGE_PRESENTATION_APPEARANCES)[number];

export const WEB_STAGE_BLOCK_KINDS = [
  'hero',
  'heading',
  'text',
  'rich-text',
  'bullets',
  'cards',
  'grid',
  'timeline',
  'chart',
  'callout',
  'metrics',
  'media',
  'overlay',
  'svg-canvas',
  'scene-3d',
  'living-scene',
] as const;
export type WebStageBlockKind = (typeof WEB_STAGE_BLOCK_KINDS)[number];

export const WEB_STAGE_CUSTOM_CODE_KIND = 'custom-code' as const;

export const WEB_STAGE_SANDBOX_LIBRARIES = [
  'stage-math',
  'stage-easing',
  'stage-svg',
] as const;
export type WebStageSandboxLibrary = (typeof WEB_STAGE_SANDBOX_LIBRARIES)[number];

export const MAX_CUSTOM_CODE_HTML_BYTES = 16 * 1024;
export const MAX_CUSTOM_CODE_CSS_BYTES = 16 * 1024;
export const MAX_CUSTOM_CODE_JS_BYTES = 24 * 1024;
export const MAX_CUSTOM_CODE_TOTAL_BYTES = 40 * 1024;
export const MAX_CUSTOM_CODE_DATA_BYTES = 8 * 1024;
export const MAX_CUSTOM_CODE_BLOCKS_PER_PAGE = 4;
export const MIN_CUSTOM_CODE_HEIGHT = 120;
export const MAX_CUSTOM_CODE_HEIGHT = 900;

export const MAX_SCENE3D_BLOCKS_PER_PAGE = 3;
export const MAX_SCENE3D_OBJECTS = 48;
export const MAX_SCENE3D_LIGHTS = 6;
export const MAX_SCENE3D_TEXTURES = 4;
export const MAX_SCENE3D_SEGMENTS = 48;
export const MAX_SCENE3D_POINTS = 32;
export const MAX_SCENE3D_GROUP_DEPTH = 4;
export const SCENE3D_OBJECT_KINDS = [
  'sphere',
  'box',
  'cylinder',
  'cone',
  'torus',
  'icosahedron',
  'octahedron',
  'plane',
  'line',
  'arrow',
  'ring',
  'group',
] as const;
export type Scene3DObjectKind = (typeof SCENE3D_OBJECT_KINDS)[number];

/** Permanently disallowed kinds — never accepted even when custom-code is opted in. */
export const PERMANENTLY_FORBIDDEN_BLOCK_KINDS = [
  'html',
  'raw-html',
  'raw',
  'script',
  'iframe',
  'custom',
  'embed',
  'svg-raw',
] as const;

/** Disallowed kinds by default — includes custom-code unless explicitly opted in. */
export const FORBIDDEN_BLOCK_KINDS = [
  ...PERMANENTLY_FORBIDDEN_BLOCK_KINDS,
  WEB_STAGE_CUSTOM_CODE_KIND,
] as const;

export const ALLOWED_WEB_IMAGE_EXTENSIONS = [
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.avif',
] as const;

export const ALLOWED_WEB_VIDEO_EXTENSIONS = ['.mp4', '.webm'] as const;

/** Backwards-compatible alias for all safe image + video local media extensions. */
export const ALLOWED_WEB_MEDIA_EXTENSIONS = [
  ...ALLOWED_WEB_IMAGE_EXTENSIONS,
  ...ALLOWED_WEB_VIDEO_EXTENSIONS,
] as const;

export const MAX_TEMPLATES = 12;
export const MAX_DATASETS = 16;

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export const FORBIDDEN_KEYS = new Set([
  'html',
  'rawhtml',
  'innerhtml',
  'outerhtml',
  'dangerouslysetinnerhtml',
  'script',
  'scripts',
  'js',
  'javascript',
  'css',
  'style',
  'styles',
  'onclick',
  'onload',
  'onerror',
  'onmouseover',
  'notes',
  'briefing',
  'directornotes',
]);

export interface WebStageThemeSpec {
  preset: WebStageThemeRole;
  accent?: WebStageAccentRole;
  density?: WebStageDensityRole;
  surface?: WebStageSurfaceRole;
  typography?: WebStageTypographyRole;
  motion?: WebStageMotionRole;
  radius?: WebStageRadiusRole;
}

export interface WebStageBrandSpec {
  name: string;
  tagline?: string;
  mark?: string;
}

export interface WebStageTemplateSpec {
  layout: WebStageLayoutRole;
  theme?: WebStageThemeSpec;
}

export interface WebStagePresentationSpec {
  mode: WebStagePresentationMode;
  title?: string;
  subtitle?: string;
  caption?: string;
  appearance?: WebStagePresentationAppearance;
  durationMs?: number;
  fadeMs?: number;
  /** Accepted for legacy cartridges; the audience no longer renders a dismiss control. */
  dismissible?: boolean;
}

export interface WebStageChartPoint {
  label: string;
  value: number;
  secondary?: number;
  tone?: 'default' | 'accent' | 'ok' | 'warn';
}

export interface WebStageDataSet {
  title?: string;
  units?: string;
  illustrative: boolean;
  source?: string;
  points: WebStageChartPoint[];
}

export interface HeroHighlight {
  label: string;
  value: string;
}

export interface HeroBlockProps {
  eyebrow?: string;
  headline: string;
  lead?: string;
  badge?: string;
  highlights?: HeroHighlight[];
  align?: 'left' | 'center';
}

export interface HeadingBlockProps {
  text: string;
  level?: 1 | 2 | 3;
  eyebrow?: string;
  subtitle?: string;
  align?: 'left' | 'center';
}

export interface TextBlockProps {
  heading?: string;
  body: string;
  emphasis?: 'normal' | 'lead' | 'muted';
}

export interface RichTextRun {
  text: string;
  tone?: 'normal' | 'strong' | 'accent' | 'muted' | 'code';
}

export interface RichTextEntry {
  kind: 'paragraph' | 'quote' | 'lead';
  text?: string;
  runs?: RichTextRun[];
  attribution?: string;
}

export interface RichTextBlockProps {
  heading?: string;
  eyebrow?: string;
  blocks: RichTextEntry[];
}

export interface BulletItem {
  title: string;
  detail?: string;
  tag?: string;
}

export interface BulletsBlockProps {
  heading?: string;
  items: BulletItem[];
  variant?: 'list' | 'cards' | 'steps';
}

export interface CardItem {
  id?: string;
  eyebrow?: string;
  title: string;
  body: string;
  tag?: string;
  metric?: string;
  mediaSrc?: string;
  mediaAlt?: string;
  tone?: 'default' | 'accent' | 'ok' | 'warn';
}

export interface CardsBlockProps {
  heading?: string;
  columns?: 2 | 3 | 4;
  variant?: 'elevated' | 'glass' | 'bordered';
  items: CardItem[];
}

export interface GridTile {
  id: string;
  span?: 1 | 2;
  eyebrow?: string;
  title: string;
  body?: string;
  value?: string;
  badge?: string;
  tone?: 'default' | 'accent' | 'ok' | 'warn';
}

export interface GridBlockProps {
  heading?: string;
  columns?: 2 | 3 | 4;
  tiles: GridTile[];
}

export interface TimelineItem {
  marker: string;
  title: string;
  detail?: string;
  status?: 'done' | 'active' | 'next';
}

export interface TimelineBlockProps {
  heading?: string;
  orientation?: 'horizontal' | 'vertical';
  items: TimelineItem[];
}

export interface ChartBlockProps {
  chartType: 'bar' | 'line' | 'donut' | 'comparison';
  title: string;
  subtitle?: string;
  units?: string;
  illustrative?: boolean;
  source?: string;
  dataRef?: string;
  points?: WebStageChartPoint[];
}

export interface CalloutBlockProps {
  label?: string;
  title: string;
  body: string;
  tone?: 'info' | 'accent' | 'ok' | 'warn';
}

export interface MetricItem {
  label: string;
  value: string;
  caption?: string;
  tone?: 'default' | 'accent' | 'ok';
}

export interface MetricsBlockProps {
  heading?: string;
  items: MetricItem[];
  illustrative?: boolean;
  source?: string;
}

export interface MediaBlockProps {
  mediaType?: 'image' | 'video';
  src: string;
  alt: string;
  poster?: string;
  caption?: string;
  fit?: 'contain' | 'cover';
  aspect?: '16:9' | '4:3' | '1:1' | 'auto';
  credit?: string;
  autoplay?: boolean;
  loop?: boolean;
}

export interface OverlayBlockProps {
  position: 'top-banner' | 'bottom-ribbon' | 'corner-card' | 'spotlight';
  eyebrow?: string;
  title: string;
  body?: string;
  tone?: 'info' | 'accent' | 'ok' | 'warn';
  visible?: boolean;
}

export interface SvgCanvasBlockProps {
  source?: 'live-sketch' | 'visual';
  visualId?: string;
  title?: string;
  caption?: string;
  aspectRatio?: '16:9' | '4:3' | '3:2' | '1:1' | 'auto';
  fit?: 'contain' | 'cover';
  emptyMessage?: string;
  showStatus?: boolean;
  illustrative?: boolean;
}

export type Vec3 = [number, number, number];

export interface Scene3DCameraSpec {
  position: Vec3;
  target?: Vec3;
  fov?: number;
  near?: number;
  far?: number;
  zoom?: number;
  autoRotate?: boolean;
  autoRotateSpeed?: number;
}

export interface Scene3DLightSpec {
  kind: 'ambient' | 'directional' | 'point' | 'hemisphere';
  color?: string;
  groundColor?: string;
  intensity?: number;
  position?: Vec3;
}

export interface Scene3DAxesSpec {
  visible?: boolean;
  size?: number;
  labels?: [string, string, string];
}

export interface Scene3DGridSpec {
  visible?: boolean;
  size?: number;
  divisions?: number;
  color?: string;
}

export interface Scene3DAnimationSpec {
  playing?: boolean;
  speed?: number;
  maxFps?: number;
}

export interface Scene3DControlsSpec {
  orbit?: boolean;
  zoom?: boolean;
  allowFocus?: boolean;
}

export interface Scene3DMaterialSpec {
  color?: string;
  emissive?: string;
  emissiveIntensity?: number;
  roughness?: number;
  metalness?: number;
  opacity?: number;
  wireframe?: boolean;
  textureSrc?: string;
}

export interface Scene3DMotionSpec {
  spin?: Vec3;
  orbit?: {
    radius: number;
    speed: number;
    phase?: number;
    tilt?: number;
    center?: Vec3;
  };
  bob?: {
    amplitude: number;
    speed: number;
    phase?: number;
  };
}

export interface Scene3DSizeSpec {
  radius?: number;
  width?: number;
  height?: number;
  depth?: number;
  tube?: number;
  innerRadius?: number;
  outerRadius?: number;
  segments?: number;
}

export interface Scene3DObjectSpec {
  id: string;
  kind: Scene3DObjectKind;
  parentId?: string;
  label?: string;
  position?: Vec3;
  rotation?: Vec3;
  scale?: Vec3;
  size?: Scene3DSizeSpec;
  points?: Vec3[];
  material?: Scene3DMaterialSpec;
  motion?: Scene3DMotionSpec;
}

export interface Scene3DBlockProps {
  title: string;
  caption?: string;
  illustrative: boolean;
  source?: string;
  aspectRatio?: '16:9' | '4:3' | '3:2' | '1:1' | 'auto';
  background?: string;
  camera: Scene3DCameraSpec;
  lights?: Scene3DLightSpec[];
  axes?: Scene3DAxesSpec;
  grid?: Scene3DGridSpec;
  animation?: Scene3DAnimationSpec;
  controls?: Scene3DControlsSpec;
  objects: Scene3DObjectSpec[];
}

export interface CustomCodeBlockProps {
  title: string;
  description?: string;
  html?: string;
  css?: string;
  js?: string;
  libraries?: WebStageSandboxLibrary[];
  height?: number;
  data?: Record<string, unknown>;
  illustrative?: boolean;
  caption?: string;
}

export type WebStageBlock =
  | { id: string; kind: 'hero'; region?: WebStageRegion; props: HeroBlockProps }
  | { id: string; kind: 'heading'; region?: WebStageRegion; props: HeadingBlockProps }
  | { id: string; kind: 'text'; region?: WebStageRegion; props: TextBlockProps }
  | { id: string; kind: 'rich-text'; region?: WebStageRegion; props: RichTextBlockProps }
  | { id: string; kind: 'bullets'; region?: WebStageRegion; props: BulletsBlockProps }
  | { id: string; kind: 'cards'; region?: WebStageRegion; props: CardsBlockProps }
  | { id: string; kind: 'grid'; region?: WebStageRegion; props: GridBlockProps }
  | { id: string; kind: 'timeline'; region?: WebStageRegion; props: TimelineBlockProps }
  | { id: string; kind: 'chart'; region?: WebStageRegion; props: ChartBlockProps }
  | { id: string; kind: 'callout'; region?: WebStageRegion; props: CalloutBlockProps }
  | { id: string; kind: 'metrics'; region?: WebStageRegion; props: MetricsBlockProps }
  | { id: string; kind: 'media'; region?: WebStageRegion; props: MediaBlockProps }
  | { id: string; kind: 'overlay'; region?: WebStageRegion; props: OverlayBlockProps }
  | { id: string; kind: 'svg-canvas'; region?: WebStageRegion; props: SvgCanvasBlockProps }
  | { id: string; kind: 'scene-3d'; region?: WebStageRegion; props: Scene3DBlockProps }
  | { id: string; kind: 'living-scene'; region?: WebStageRegion; props: LivingSceneBlockProps }
  | { id: string; kind: 'custom-code'; region?: WebStageRegion; props: CustomCodeBlockProps };

export type WebStageFindingCode =
  | 'webstage.invalid'
  | 'webstage.unsupported_version'
  | 'webstage.too_large'
  | 'webstage.forbidden_field'
  | 'webstage.invalid_theme'
  | 'webstage.invalid_template'
  | 'webstage.unknown_template'
  | 'webstage.invalid_dataset'
  | 'webstage.unknown_dataset'
  | 'webstage.invalid_pages'
  | 'webstage.duplicate_page_id'
  | 'webstage.unknown_initial_page'
  | 'webstage.unknown_scene'
  | 'webstage.duplicate_scene_binding'
  | 'webstage.invalid_layout'
  | 'webstage.invalid_presentation'
  | 'webstage.invalid_block'
  | 'webstage.duplicate_block_id'
  | 'webstage.block_kind_forbidden'
  | 'webstage.block_kind_unknown'
  | 'webstage.media_unsafe_src'
  | 'webstage.media_undeclared'
  | 'webstage.metrics_missing_source'
  | 'webstage.unknown_living_scene'
  | 'webstage.invalid_scene_params'
  | 'webstage.scene_budget'
  | 'webstage.custom_code_disabled'
  | 'webstage.custom_code_invalid';

export interface WebStageFinding {
  code: WebStageFindingCode;
  message: string;
  path?: string;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function cleanText(value: unknown, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\r\n/g, '\n').trim();
  if (trimmed.length === 0 || trimmed.length > maxLen) return null;
  if (trimmed.includes('\0')) return null;
  return trimmed;
}

export function optionalText(value: unknown, maxLen: number): { ok: true; value?: string } | { ok: false } {
  if (value === undefined) return { ok: true };
  if (typeof value !== 'string') return { ok: false };
  const trimmed = value.replace(/\r\n/g, '\n').trim();
  if (trimmed.includes('\0') || trimmed.length > maxLen) return { ok: false };
  return trimmed.length > 0 ? { ok: true, value: trimmed } : { ok: true };
}

export function checkAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: string,
  findings: WebStageFinding[],
): boolean {
  let ok = true;
  for (const key of Object.keys(obj)) {
    const lower = key.toLowerCase();
    if (FORBIDDEN_KEYS.has(lower) || lower.startsWith('on')) {
      findings.push({
        code: 'webstage.forbidden_field',
        path: `${path}.${key}`,
        message: `Field "${key}" is forbidden in Web Stage declarative documents.`,
      });
      ok = false;
      continue;
    }
    if (!allowed.has(key)) {
      findings.push({
        code: 'webstage.invalid',
        path: `${path}.${key}`,
        message: `Unknown field "${key}" at ${path}.`,
      });
      ok = false;
    }
  }
  return ok;
}

function isSafeRelativeMediaBase(file: string): boolean {
  if (typeof file !== 'string' || file.length === 0 || file.length > 200) return false;
  if (file.includes('\0') || file.includes('\\') || file.includes('?') || file.includes('#')) return false;
  if (file.startsWith('/') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(file)) return false;
  const parts = file.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return false;
  return true;
}

export function isSafeWebImagePath(file: string): boolean {
  if (!isSafeRelativeMediaBase(file)) return false;
  const ext = extname(file).toLowerCase();
  return (ALLOWED_WEB_IMAGE_EXTENSIONS as readonly string[]).includes(ext);
}

export function isSafeWebVideoPath(file: string): boolean {
  if (!isSafeRelativeMediaBase(file)) return false;
  const ext = extname(file).toLowerCase();
  return (ALLOWED_WEB_VIDEO_EXTENSIONS as readonly string[]).includes(ext);
}

/**
 * Safe local image or video media path for Web Stage.
 * Rejects remote URLs, data:/javascript: schemes, path traversal, absolute
 * paths, backslashes and active formats (.svg/.html/.js).
 */
export function isSafeWebMediaPath(file: string): boolean {
  return isSafeWebImagePath(file) || isSafeWebVideoPath(file);
}

export function validateThemeSpec(
  raw: unknown,
  path: string,
  findings: WebStageFinding[],
): WebStageThemeSpec | null {
  if (!isPlainObject(raw)) {
    findings.push({ code: 'webstage.invalid_theme', path, message: 'theme must be an object.' });
    return null;
  }
  if (!checkAllowedKeys(raw, new Set(['preset', 'accent', 'density', 'surface', 'typography', 'motion', 'radius']), path, findings)) {
    return null;
  }
  if (typeof raw.preset !== 'string' || !(WEB_STAGE_THEMES as readonly string[]).includes(raw.preset)) {
    findings.push({
      code: 'webstage.invalid_theme',
      path: `${path}.preset`,
      message: `theme.preset must be one of: ${WEB_STAGE_THEMES.join(', ')}.`,
    });
    return null;
  }
  const spec: WebStageThemeSpec = { preset: raw.preset as WebStageThemeRole };
  if (raw.accent !== undefined) {
    if (typeof raw.accent !== 'string' || !(WEB_STAGE_ACCENTS as readonly string[]).includes(raw.accent)) {
      findings.push({ code: 'webstage.invalid_theme', path: `${path}.accent`, message: `theme.accent must be one of: ${WEB_STAGE_ACCENTS.join(', ')}.` });
      return null;
    }
    spec.accent = raw.accent as WebStageAccentRole;
  }
  if (raw.density !== undefined) {
    if (typeof raw.density !== 'string' || !(WEB_STAGE_DENSITIES as readonly string[]).includes(raw.density)) {
      findings.push({ code: 'webstage.invalid_theme', path: `${path}.density`, message: `theme.density must be one of: ${WEB_STAGE_DENSITIES.join(', ')}.` });
      return null;
    }
    spec.density = raw.density as WebStageDensityRole;
  }
  if (raw.surface !== undefined) {
    if (typeof raw.surface !== 'string' || !(WEB_STAGE_SURFACES as readonly string[]).includes(raw.surface)) {
      findings.push({ code: 'webstage.invalid_theme', path: `${path}.surface`, message: `theme.surface must be one of: ${WEB_STAGE_SURFACES.join(', ')}.` });
      return null;
    }
    spec.surface = raw.surface as WebStageSurfaceRole;
  }
  if (raw.typography !== undefined) {
    if (typeof raw.typography !== 'string' || !(WEB_STAGE_TYPOGRAPHIES as readonly string[]).includes(raw.typography)) {
      findings.push({ code: 'webstage.invalid_theme', path: `${path}.typography`, message: `theme.typography must be one of: ${WEB_STAGE_TYPOGRAPHIES.join(', ')}.` });
      return null;
    }
    spec.typography = raw.typography as WebStageTypographyRole;
  }
  if (raw.motion !== undefined) {
    if (typeof raw.motion !== 'string' || !(WEB_STAGE_MOTIONS as readonly string[]).includes(raw.motion)) {
      findings.push({ code: 'webstage.invalid_theme', path: `${path}.motion`, message: `theme.motion must be one of: ${WEB_STAGE_MOTIONS.join(', ')}.` });
      return null;
    }
    spec.motion = raw.motion as WebStageMotionRole;
  }
  if (raw.radius !== undefined) {
    if (typeof raw.radius !== 'string' || !(WEB_STAGE_RADII as readonly string[]).includes(raw.radius)) {
      findings.push({ code: 'webstage.invalid_theme', path: `${path}.radius`, message: `theme.radius must be one of: ${WEB_STAGE_RADII.join(', ')}.` });
      return null;
    }
    spec.radius = raw.radius as WebStageRadiusRole;
  }
  return spec;
}


export function validatePresentationSpec(
  raw: unknown,
  path: string,
  findings: WebStageFinding[],
): WebStagePresentationSpec | null {
  if (!isPlainObject(raw)) {
    findings.push({ code: 'webstage.invalid_presentation', path, message: 'presentation must be an object.' });
    return null;
  }
  if (
    !checkAllowedKeys(
      raw,
      new Set(['mode', 'title', 'subtitle', 'caption', 'appearance', 'durationMs', 'fadeMs', 'dismissible']),
      path,
      findings,
    )
  ) {
    return null;
  }
  if (typeof raw.mode !== 'string' || !(WEB_STAGE_PRESENTATION_MODES as readonly string[]).includes(raw.mode)) {
    findings.push({
      code: 'webstage.invalid_presentation',
      path: `${path}.mode`,
      message: `presentation.mode must be one of: ${WEB_STAGE_PRESENTATION_MODES.join(', ')}.`,
    });
    return null;
  }
  const spec: WebStagePresentationSpec = { mode: raw.mode as WebStagePresentationMode };
  for (const [key, limit] of [['title', 120], ['subtitle', 240], ['caption', 240]] as const) {
    if (raw[key] === undefined) continue;
    const checked = optionalText(raw[key], limit);
    if (!checked.ok) {
      findings.push({
        code: 'webstage.invalid_presentation',
        path: `${path}.${key}`,
        message: `presentation.${key} must be a string of at most ${limit} characters.`,
      });
      return null;
    }
    if (checked.value) spec[key] = checked.value;
  }
  if (raw.appearance !== undefined) {
    if (
      typeof raw.appearance !== 'string' ||
      !(WEB_STAGE_PRESENTATION_APPEARANCES as readonly string[]).includes(raw.appearance)
    ) {
      findings.push({
        code: 'webstage.invalid_presentation',
        path: `${path}.appearance`,
        message: `presentation.appearance must be one of: ${WEB_STAGE_PRESENTATION_APPEARANCES.join(', ')}.`,
      });
      return null;
    }
    spec.appearance = raw.appearance as WebStagePresentationAppearance;
  }
  if (raw.durationMs !== undefined) {
    if (
      typeof raw.durationMs !== 'number' ||
      !Number.isInteger(raw.durationMs) ||
      raw.durationMs < 0 ||
      raw.durationMs > 600000
    ) {
      findings.push({
        code: 'webstage.invalid_presentation',
        path: `${path}.durationMs`,
        message: 'presentation.durationMs must be an integer between 0 and 600000 (0 = persistent).',
      });
      return null;
    }
    spec.durationMs = raw.durationMs;
  }
  if (raw.fadeMs !== undefined) {
    if (typeof raw.fadeMs !== 'number' || !Number.isInteger(raw.fadeMs) || raw.fadeMs < 0 || raw.fadeMs > 5000) {
      findings.push({
        code: 'webstage.invalid_presentation',
        path: `${path}.fadeMs`,
        message: 'presentation.fadeMs must be an integer between 0 and 5000.',
      });
      return null;
    }
    spec.fadeMs = raw.fadeMs;
  }
  if (raw.dismissible !== undefined) {
    if (typeof raw.dismissible !== 'boolean') {
      findings.push({
        code: 'webstage.invalid_presentation',
        path: `${path}.dismissible`,
        message: 'presentation.dismissible must be a boolean.',
      });
      return null;
    }
    spec.dismissible = raw.dismissible;
  }
  return spec;
}

export function validateBrandSpec(
  raw: unknown,
  path: string,
  findings: WebStageFinding[],
): WebStageBrandSpec | null {
  if (!isPlainObject(raw)) {
    findings.push({ code: 'webstage.invalid', path, message: 'brand must be an object.' });
    return null;
  }
  if (!checkAllowedKeys(raw, new Set(['name', 'tagline', 'mark']), path, findings)) return null;
  const name = cleanText(raw.name, 80);
  const tagline = optionalText(raw.tagline, 120);
  const mark = optionalText(raw.mark, 16);
  if (!name || !tagline.ok || !mark.ok) {
    findings.push({ code: 'webstage.invalid', path, message: 'brand.name must be a non-empty string (<=80 chars).' });
    return null;
  }
  return {
    name,
    ...(tagline.value ? { tagline: tagline.value } : {}),
    ...(mark.value ? { mark: mark.value } : {}),
  };
}

export function validateChartPoints(
  raw: unknown,
  path: string,
  findings: WebStageFinding[],
): WebStageChartPoint[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 16) {
    findings.push({ code: 'webstage.invalid_block', path, message: 'Chart points must contain 1..16 entries.' });
    return null;
  }
  const points: WebStageChartPoint[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i];
    const iPath = `${path}[${i}]`;
    if (!isPlainObject(entry) || !checkAllowedKeys(entry, new Set(['label', 'value', 'secondary', 'tone']), iPath, findings)) {
      return null;
    }
    const label = cleanText(entry.label, 48);
    if (!label || typeof entry.value !== 'number' || !Number.isFinite(entry.value)) {
      findings.push({ code: 'webstage.invalid_block', path: iPath, message: 'Chart point needs a non-empty label and finite numeric value.' });
      return null;
    }
    let secondary: number | undefined;
    if (entry.secondary !== undefined) {
      if (typeof entry.secondary !== 'number' || !Number.isFinite(entry.secondary)) {
        findings.push({ code: 'webstage.invalid_block', path: `${iPath}.secondary`, message: 'Chart point secondary must be a finite number.' });
        return null;
      }
      secondary = entry.secondary;
    }
    let tone: 'default' | 'accent' | 'ok' | 'warn' | undefined;
    if (entry.tone !== undefined) {
      if (entry.tone !== 'default' && entry.tone !== 'accent' && entry.tone !== 'ok' && entry.tone !== 'warn') {
        findings.push({ code: 'webstage.invalid_block', path: `${iPath}.tone`, message: 'Chart point tone is invalid.' });
        return null;
      }
      tone = entry.tone;
    }
    points.push({
      label,
      value: entry.value,
      ...(secondary !== undefined ? { secondary } : {}),
      ...(tone ? { tone } : {}),
    });
  }
  return points;
}

export function validateTemplatesMap(
  raw: unknown,
  path: string,
  findings: WebStageFinding[],
): Record<string, WebStageTemplateSpec> | null {
  if (!isPlainObject(raw)) {
    findings.push({ code: 'webstage.invalid_template', path, message: 'templates must be an object map.' });
    return null;
  }
  const keys = Object.keys(raw);
  if (keys.length > MAX_TEMPLATES) {
    findings.push({ code: 'webstage.invalid_template', path, message: `templates supports at most ${MAX_TEMPLATES} named entries.` });
    return null;
  }
  const out: Record<string, WebStageTemplateSpec> = {};
  for (const key of keys) {
    const tPath = `${path}.${key}`;
    if (!ID_PATTERN.test(key)) {
      findings.push({ code: 'webstage.invalid_template', path: tPath, message: `Template name "${key}" must match ${ID_PATTERN.source}.` });
      continue;
    }
    const entry = raw[key];
    if (!isPlainObject(entry) || !checkAllowedKeys(entry, new Set(['layout', 'theme']), tPath, findings)) continue;
    if (typeof entry.layout !== 'string' || !(WEB_STAGE_LAYOUTS as readonly string[]).includes(entry.layout)) {
      findings.push({ code: 'webstage.invalid_template', path: `${tPath}.layout`, message: `Template "${key}" layout is invalid.` });
      continue;
    }
    let theme: WebStageThemeSpec | undefined;
    if (entry.theme !== undefined) {
      const parsed = validateThemeSpec(entry.theme, `${tPath}.theme`, findings);
      if (!parsed) continue;
      theme = parsed;
    }
    out[key] = { layout: entry.layout as WebStageLayoutRole, ...(theme ? { theme } : {}) };
  }
  return out;
}

export function validateDatasetsMap(
  raw: unknown,
  path: string,
  findings: WebStageFinding[],
): Record<string, WebStageDataSet> | null {
  if (!isPlainObject(raw)) {
    findings.push({ code: 'webstage.invalid_dataset', path, message: 'data must be an object map of named datasets.' });
    return null;
  }
  const keys = Object.keys(raw);
  if (keys.length > MAX_DATASETS) {
    findings.push({ code: 'webstage.invalid_dataset', path, message: `data supports at most ${MAX_DATASETS} datasets.` });
    return null;
  }
  const out: Record<string, WebStageDataSet> = {};
  for (const key of keys) {
    const dPath = `${path}.${key}`;
    if (!ID_PATTERN.test(key)) {
      findings.push({ code: 'webstage.invalid_dataset', path: dPath, message: `Dataset key "${key}" must match ${ID_PATTERN.source}.` });
      continue;
    }
    const entry = raw[key];
    if (!isPlainObject(entry) || !checkAllowedKeys(entry, new Set(['title', 'units', 'illustrative', 'source', 'points']), dPath, findings)) {
      continue;
    }
    const title = optionalText(entry.title, 120);
    const units = optionalText(entry.units, 32);
    const source = optionalText(entry.source, 160);
    if (!title.ok || !units.ok || !source.ok) {
      findings.push({ code: 'webstage.invalid_dataset', path: dPath, message: `Dataset "${key}" metadata is invalid.` });
      continue;
    }
    if (entry.illustrative !== undefined && typeof entry.illustrative !== 'boolean') {
      findings.push({ code: 'webstage.invalid_dataset', path: `${dPath}.illustrative`, message: 'dataset.illustrative must be a boolean.' });
      continue;
    }
    const illustrative = entry.illustrative === true;
    if (!illustrative && !source.value) {
      findings.push({ code: 'webstage.metrics_missing_source', path: `${dPath}.source`, message: `Non-illustrative dataset "${key}" requires a provenance source.` });
      continue;
    }
    const points = validateChartPoints(entry.points, `${dPath}.points`, findings);
    if (!points) continue;
    out[key] = {
      ...(title.value ? { title: title.value } : {}),
      ...(units.value ? { units: units.value } : {}),
      illustrative,
      ...(source.value ? { source: source.value } : {}),
      points,
    };
  }
  return out;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map((item) => canonicalJson(item)).join(',') + ']';
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return '{' + keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',') + '}';
}

/**
 * Deterministic SHA-256 digest of a custom-code block's executable and data
 * payload. Used for Director code review and exact-revision approval matching
 * so a 1-byte change to HTML, CSS, JS, libraries or input data invalidates an
 * unreviewed approval.
 */
export function computeCustomCodeDigest(props: CustomCodeBlockProps): string {
  const payload = {
    title: props.title,
    html: props.html ?? '',
    css: props.css ?? '',
    js: props.js ?? '',
    libraries: props.libraries ? [...props.libraries].sort() : [],
    height: props.height ?? 360,
    data: props.data ?? null,
    illustrative: props.illustrative === true,
    caption: props.caption ?? '',
  };
  return createHash('sha256').update(canonicalJson(payload)).digest('hex');
}

const CUSTOM_CODE_DATA_FORBIDDEN = new Set(['notes', 'briefing', 'directornotes', '__proto__', 'prototype', 'constructor']);

function validateCustomCodeData(
  value: unknown,
  path: string,
  depth: number,
  findings: WebStageFinding[],
): boolean {
  if (depth > 4) {
    findings.push({
      code: 'webstage.custom_code_invalid',
      path,
      message: 'custom-code data exceeds maximum nesting depth of 4.',
    });
    return false;
  }
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    if (typeof value === 'string' && value.includes('\0')) {
      findings.push({ code: 'webstage.custom_code_invalid', path, message: 'custom-code data contains null byte.' });
      return false;
    }
    return true;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      findings.push({ code: 'webstage.custom_code_invalid', path, message: 'custom-code data numbers must be finite.' });
      return false;
    }
    return true;
  }
  if (Array.isArray(value)) {
    if (value.length > 64) {
      findings.push({ code: 'webstage.custom_code_invalid', path, message: 'custom-code data array exceeds 64 items.' });
      return false;
    }
    for (let i = 0; i < value.length; i += 1) {
      if (!validateCustomCodeData(value[i], `${path}[${i}]`, depth + 1, findings)) return false;
    }
    return true;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (keys.length > 32) {
      findings.push({ code: 'webstage.custom_code_invalid', path, message: 'custom-code data object exceeds 32 keys.' });
      return false;
    }
    for (const key of keys) {
      if (CUSTOM_CODE_DATA_FORBIDDEN.has(key.toLowerCase())) {
        findings.push({
          code: 'webstage.forbidden_field',
          path: `${path}.${key}`,
          message: `Field "${key}" is forbidden in custom-code data.`,
        });
        return false;
      }
      if (!validateCustomCodeData(value[key], `${path}.${key}`, depth + 1, findings)) return false;
    }
    return true;
  }
  findings.push({ code: 'webstage.custom_code_invalid', path, message: 'custom-code data must be plain JSON values.' });
  return false;
}

export function validateTrustedBlock(
  raw: unknown,
  path: string,
  findings: WebStageFinding[],
  options: {
    declaredMedia?: ReadonlySet<string>;
    datasets?: Readonly<Record<string, WebStageDataSet>>;
    visualIds?: ReadonlySet<string>;
    allowCustomCode?: boolean;
  } = {},
): WebStageBlock | null {
  if (!isPlainObject(raw)) {
    findings.push({ code: 'webstage.invalid_block', path, message: 'Block must be an object.' });
    return null;
  }
  if (!checkAllowedKeys(raw, new Set(['id', 'kind', 'region', 'props']), path, findings)) return null;

  const id = typeof raw.id === 'string' ? raw.id : '';
  if (!ID_PATTERN.test(id)) {
    findings.push({ code: 'webstage.invalid_block', path: `${path}.id`, message: `Block id must match ${ID_PATTERN.source}.` });
    return null;
  }

  const kind = typeof raw.kind === 'string' ? raw.kind : '';
  const lowerKind = kind.toLowerCase();
  if ((PERMANENTLY_FORBIDDEN_BLOCK_KINDS as readonly string[]).includes(lowerKind)) {
    findings.push({
      code: 'webstage.block_kind_forbidden',
      path: `${path}.kind`,
      message: `Block kind "${kind}" is forbidden in Web Stage v1 (no arbitrary raw HTML/script/iframe).`,
    });
    return null;
  }
  if (lowerKind === WEB_STAGE_CUSTOM_CODE_KIND) {
    if (options.allowCustomCode !== true) {
      findings.push({
        code: 'webstage.block_kind_forbidden',
        path: `${path}.kind`,
        message: 'Block kind "custom-code" is disabled by default (set WEB_STAGE_CUSTOM_CODE_ENABLED=1 to opt in).',
      });
      return null;
    }
  } else if (!(WEB_STAGE_BLOCK_KINDS as readonly string[]).includes(kind)) {
    findings.push({
      code: 'webstage.block_kind_unknown',
      path: `${path}.kind`,
      message: `Unknown block kind "${kind}". Allowed: ${WEB_STAGE_BLOCK_KINDS.join(', ')}.`,
    });
    return null;
  }

  let region: WebStageRegion | undefined;
  if (raw.region !== undefined) {
    if (typeof raw.region !== 'string' || !(WEB_STAGE_REGIONS as readonly string[]).includes(raw.region)) {
      findings.push({ code: 'webstage.invalid_block', path: `${path}.region`, message: `Block region must be one of: ${WEB_STAGE_REGIONS.join(', ')}.` });
      return null;
    }
    region = raw.region as WebStageRegion;
  }

  if (!isPlainObject(raw.props)) {
    findings.push({ code: 'webstage.invalid_block', path: `${path}.props`, message: 'Block props must be an object.' });
    return null;
  }
  const p = raw.props;
  const pPath = `${path}.props`;
  const { declaredMedia, datasets } = options;

  switch (kind as WebStageBlockKind | typeof WEB_STAGE_CUSTOM_CODE_KIND) {
    case 'hero': {
      if (!checkAllowedKeys(p, new Set(['eyebrow', 'headline', 'lead', 'badge', 'highlights', 'align']), pPath, findings)) return null;
      const headline = cleanText(p.headline, 180);
      if (!headline) {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.headline`, message: 'hero.headline must be a non-empty string (<=180 chars).' });
        return null;
      }
      const eyebrow = optionalText(p.eyebrow, 80);
      const lead = optionalText(p.lead, 500);
      const badge = optionalText(p.badge, 80);
      if (!eyebrow.ok || !lead.ok || !badge.ok) {
        findings.push({ code: 'webstage.invalid_block', path: pPath, message: 'hero optional text props exceed limits or are invalid.' });
        return null;
      }
      let align: 'left' | 'center' | undefined;
      if (p.align !== undefined) {
        if (p.align !== 'left' && p.align !== 'center') {
          findings.push({ code: 'webstage.invalid_block', path: `${pPath}.align`, message: 'hero.align must be left or center.' });
          return null;
        }
        align = p.align;
      }
      let highlights: HeroHighlight[] | undefined;
      if (p.highlights !== undefined) {
        if (!Array.isArray(p.highlights) || p.highlights.length > 6) {
          findings.push({ code: 'webstage.invalid_block', path: `${pPath}.highlights`, message: 'hero.highlights must be an array of at most 6 items.' });
          return null;
        }
        highlights = [];
        for (let i = 0; i < p.highlights.length; i += 1) {
          const item = p.highlights[i];
          const iPath = `${pPath}.highlights[${i}]`;
          if (!isPlainObject(item) || !checkAllowedKeys(item, new Set(['label', 'value']), iPath, findings)) return null;
          const label = cleanText(item.label, 48);
          const value = cleanText(item.value, 64);
          if (!label || !value) {
            findings.push({ code: 'webstage.invalid_block', path: iPath, message: 'Each highlight needs non-empty label and value.' });
            return null;
          }
          highlights.push({ label, value });
        }
      }
      return {
        id,
        kind: 'hero',
        ...(region ? { region } : {}),
        props: {
          headline,
          ...(eyebrow.value ? { eyebrow: eyebrow.value } : {}),
          ...(lead.value ? { lead: lead.value } : {}),
          ...(badge.value ? { badge: badge.value } : {}),
          ...(highlights && highlights.length > 0 ? { highlights } : {}),
          ...(align ? { align } : {}),
        },
      };
    }

    case 'heading': {
      if (!checkAllowedKeys(p, new Set(['text', 'level', 'eyebrow', 'subtitle', 'align']), pPath, findings)) return null;
      const text = cleanText(p.text, 180);
      if (!text) {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.text`, message: 'heading.text must be a non-empty string (<=180 chars).' });
        return null;
      }
      let level: 1 | 2 | 3 | undefined;
      if (p.level !== undefined) {
        if (p.level !== 1 && p.level !== 2 && p.level !== 3) {
          findings.push({ code: 'webstage.invalid_block', path: `${pPath}.level`, message: 'heading.level must be 1, 2, or 3.' });
          return null;
        }
        level = p.level;
      }
      const eyebrow = optionalText(p.eyebrow, 80);
      const subtitle = optionalText(p.subtitle, 240);
      if (!eyebrow.ok || !subtitle.ok) {
        findings.push({ code: 'webstage.invalid_block', path: pPath, message: 'heading eyebrow/subtitle is invalid.' });
        return null;
      }
      let align: 'left' | 'center' | undefined;
      if (p.align !== undefined) {
        if (p.align !== 'left' && p.align !== 'center') {
          findings.push({ code: 'webstage.invalid_block', path: `${pPath}.align`, message: 'heading.align must be left or center.' });
          return null;
        }
        align = p.align;
      }
      return {
        id,
        kind: 'heading',
        ...(region ? { region } : {}),
        props: {
          text,
          ...(level ? { level } : {}),
          ...(eyebrow.value ? { eyebrow: eyebrow.value } : {}),
          ...(subtitle.value ? { subtitle: subtitle.value } : {}),
          ...(align ? { align } : {}),
        },
      };
    }

    case 'text': {
      if (!checkAllowedKeys(p, new Set(['heading', 'body', 'emphasis']), pPath, findings)) return null;
      const body = cleanText(p.body, 1600);
      if (!body) {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.body`, message: 'text.body must be a non-empty string (<=1600 chars).' });
        return null;
      }
      const heading = optionalText(p.heading, 120);
      if (!heading.ok) {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.heading`, message: 'text.heading is invalid.' });
        return null;
      }
      let emphasis: 'normal' | 'lead' | 'muted' | undefined;
      if (p.emphasis !== undefined) {
        if (p.emphasis !== 'normal' && p.emphasis !== 'lead' && p.emphasis !== 'muted') {
          findings.push({ code: 'webstage.invalid_block', path: `${pPath}.emphasis`, message: 'text.emphasis must be normal, lead, or muted.' });
          return null;
        }
        emphasis = p.emphasis;
      }
      return {
        id,
        kind: 'text',
        ...(region ? { region } : {}),
        props: { body, ...(heading.value ? { heading: heading.value } : {}), ...(emphasis ? { emphasis } : {}) },
      };
    }

    case 'rich-text': {
      if (!checkAllowedKeys(p, new Set(['heading', 'eyebrow', 'blocks']), pPath, findings)) return null;
      const heading = optionalText(p.heading, 140);
      const eyebrow = optionalText(p.eyebrow, 80);
      if (!heading.ok || !eyebrow.ok) {
        findings.push({ code: 'webstage.invalid_block', path: pPath, message: 'rich-text heading/eyebrow is invalid.' });
        return null;
      }
      if (!Array.isArray(p.blocks) || p.blocks.length === 0 || p.blocks.length > 8) {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.blocks`, message: 'rich-text.blocks must contain 1..8 entries.' });
        return null;
      }
      const entries: RichTextEntry[] = [];
      for (let i = 0; i < p.blocks.length; i += 1) {
        const entry = p.blocks[i];
        const iPath = `${pPath}.blocks[${i}]`;
        if (!isPlainObject(entry) || !checkAllowedKeys(entry, new Set(['kind', 'text', 'runs', 'attribution']), iPath, findings)) {
          return null;
        }
        if (entry.kind !== 'paragraph' && entry.kind !== 'quote' && entry.kind !== 'lead') {
          findings.push({ code: 'webstage.invalid_block', path: `${iPath}.kind`, message: 'rich-text entry kind must be paragraph, quote, or lead.' });
          return null;
        }
        const text = optionalText(entry.text, 900);
        const attribution = optionalText(entry.attribution, 120);
        if (!text.ok || !attribution.ok) {
          findings.push({ code: 'webstage.invalid_block', path: iPath, message: 'rich-text entry text/attribution is invalid.' });
          return null;
        }
        let runs: RichTextRun[] | undefined;
        if (entry.runs !== undefined) {
          if (!Array.isArray(entry.runs) || entry.runs.length === 0 || entry.runs.length > 16) {
            findings.push({ code: 'webstage.invalid_block', path: `${iPath}.runs`, message: 'rich-text runs must contain 1..16 spans.' });
            return null;
          }
          runs = [];
          for (let r = 0; r < entry.runs.length; r += 1) {
            const run = entry.runs[r];
            const rPath = `${iPath}.runs[${r}]`;
            if (!isPlainObject(run) || !checkAllowedKeys(run, new Set(['text', 'tone']), rPath, findings)) return null;
            if (typeof run.text !== 'string' || run.text.length === 0 || run.text.length > 400 || run.text.includes('\0')) {
              findings.push({ code: 'webstage.invalid_block', path: rPath, message: 'rich-text run needs non-empty bounded text.' });
              return null;
            }
            let tone: RichTextRun['tone'];
            if (run.tone !== undefined) {
              if (!['normal', 'strong', 'accent', 'muted', 'code'].includes(String(run.tone))) {
                findings.push({ code: 'webstage.invalid_block', path: `${rPath}.tone`, message: 'rich-text run tone is invalid.' });
                return null;
              }
              tone = run.tone as RichTextRun['tone'];
            }
            runs.push({ text: run.text, ...(tone ? { tone } : {}) });
          }
        }
        if (!text.value && (!runs || runs.length === 0)) {
          findings.push({ code: 'webstage.invalid_block', path: iPath, message: 'rich-text entry requires text or runs.' });
          return null;
        }
        entries.push({
          kind: entry.kind,
          ...(text.value ? { text: text.value } : {}),
          ...(runs ? { runs } : {}),
          ...(attribution.value ? { attribution: attribution.value } : {}),
        });
      }
      return {
        id,
        kind: 'rich-text',
        ...(region ? { region } : {}),
        props: {
          ...(heading.value ? { heading: heading.value } : {}),
          ...(eyebrow.value ? { eyebrow: eyebrow.value } : {}),
          blocks: entries,
        },
      };
    }

    case 'bullets': {
      if (!checkAllowedKeys(p, new Set(['heading', 'items', 'variant']), pPath, findings)) return null;
      const heading = optionalText(p.heading, 120);
      if (!heading.ok) {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.heading`, message: 'bullets.heading is invalid.' });
        return null;
      }
      if (!Array.isArray(p.items) || p.items.length === 0 || p.items.length > 10) {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.items`, message: 'bullets.items must contain 1..10 items.' });
        return null;
      }
      let variant: 'list' | 'cards' | 'steps' | undefined;
      if (p.variant !== undefined) {
        if (p.variant !== 'list' && p.variant !== 'cards' && p.variant !== 'steps') {
          findings.push({ code: 'webstage.invalid_block', path: `${pPath}.variant`, message: 'bullets.variant must be list, cards, or steps.' });
          return null;
        }
        variant = p.variant;
      }
      const items: BulletItem[] = [];
      for (let i = 0; i < p.items.length; i += 1) {
        const entry = p.items[i];
        const iPath = `${pPath}.items[${i}]`;
        if (!isPlainObject(entry) || !checkAllowedKeys(entry, new Set(['title', 'detail', 'tag']), iPath, findings)) return null;
        const title = cleanText(entry.title, 120);
        const detail = optionalText(entry.detail, 360);
        const tag = optionalText(entry.tag, 32);
        if (!title || !detail.ok || !tag.ok) {
          findings.push({ code: 'webstage.invalid_block', path: iPath, message: 'Each bullet item needs a valid title and bounded optional detail/tag.' });
          return null;
        }
        items.push({ title, ...(detail.value ? { detail: detail.value } : {}), ...(tag.value ? { tag: tag.value } : {}) });
      }
      return {
        id,
        kind: 'bullets',
        ...(region ? { region } : {}),
        props: { ...(heading.value ? { heading: heading.value } : {}), items, ...(variant ? { variant } : {}) },
      };
    }

    case 'cards': {
      if (!checkAllowedKeys(p, new Set(['heading', 'columns', 'variant', 'items']), pPath, findings)) return null;
      const heading = optionalText(p.heading, 120);
      if (!heading.ok) {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.heading`, message: 'cards.heading is invalid.' });
        return null;
      }
      let columns: 2 | 3 | 4 | undefined;
      if (p.columns !== undefined) {
        if (p.columns !== 2 && p.columns !== 3 && p.columns !== 4) {
          findings.push({ code: 'webstage.invalid_block', path: `${pPath}.columns`, message: 'cards.columns must be 2, 3, or 4.' });
          return null;
        }
        columns = p.columns;
      }
      let variant: 'elevated' | 'glass' | 'bordered' | undefined;
      if (p.variant !== undefined) {
        if (p.variant !== 'elevated' && p.variant !== 'glass' && p.variant !== 'bordered') {
          findings.push({ code: 'webstage.invalid_block', path: `${pPath}.variant`, message: 'cards.variant must be elevated, glass, or bordered.' });
          return null;
        }
        variant = p.variant;
      }
      if (!Array.isArray(p.items) || p.items.length === 0 || p.items.length > 8) {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.items`, message: 'cards.items must contain 1..8 cards.' });
        return null;
      }
      const items: CardItem[] = [];
      for (let i = 0; i < p.items.length; i += 1) {
        const entry = p.items[i];
        const iPath = `${pPath}.items[${i}]`;
        if (!isPlainObject(entry) || !checkAllowedKeys(entry, new Set(['id', 'eyebrow', 'title', 'body', 'tag', 'metric', 'mediaSrc', 'mediaAlt', 'tone']), iPath, findings)) {
          return null;
        }
        const title = cleanText(entry.title, 120);
        const body = cleanText(entry.body, 360);
        const eyebrow = optionalText(entry.eyebrow, 48);
        const tag = optionalText(entry.tag, 32);
        const metric = optionalText(entry.metric, 32);
        const mediaAlt = optionalText(entry.mediaAlt, 160);
        if (!title || !body || !eyebrow.ok || !tag.ok || !metric.ok || !mediaAlt.ok) {
          findings.push({ code: 'webstage.invalid_block', path: iPath, message: 'Card needs valid title, body and bounded metadata.' });
          return null;
        }
        let cardId: string | undefined;
        if (entry.id !== undefined) {
          if (typeof entry.id !== 'string' || !ID_PATTERN.test(entry.id)) {
            findings.push({ code: 'webstage.invalid_block', path: `${iPath}.id`, message: 'Card id must match identifier pattern.' });
            return null;
          }
          cardId = entry.id;
        }
        let mediaSrc: string | undefined;
        if (entry.mediaSrc !== undefined) {
          const src = typeof entry.mediaSrc === 'string' ? entry.mediaSrc.trim() : '';
          if (!isSafeWebImagePath(src)) {
            findings.push({ code: 'webstage.media_unsafe_src', path: `${iPath}.mediaSrc`, message: `Card mediaSrc "${src}" must be a local raster image.` });
            return null;
          }
          if (declaredMedia && !declaredMedia.has(src)) {
            findings.push({ code: 'webstage.media_undeclared', path: `${iPath}.mediaSrc`, message: `Card mediaSrc "${src}" must be declared in production media.` });
            return null;
          }
          mediaSrc = src;
        }
        let tone: CardItem['tone'];
        if (entry.tone !== undefined) {
          if (!['default', 'accent', 'ok', 'warn'].includes(String(entry.tone))) {
            findings.push({ code: 'webstage.invalid_block', path: `${iPath}.tone`, message: 'Card tone is invalid.' });
            return null;
          }
          tone = entry.tone as CardItem['tone'];
        }
        items.push({
          ...(cardId ? { id: cardId } : {}),
          ...(eyebrow.value ? { eyebrow: eyebrow.value } : {}),
          title,
          body,
          ...(tag.value ? { tag: tag.value } : {}),
          ...(metric.value ? { metric: metric.value } : {}),
          ...(mediaSrc ? { mediaSrc } : {}),
          ...(mediaAlt.value ? { mediaAlt: mediaAlt.value } : {}),
          ...(tone ? { tone } : {}),
        });
      }
      return {
        id,
        kind: 'cards',
        ...(region ? { region } : {}),
        props: {
          ...(heading.value ? { heading: heading.value } : {}),
          ...(columns ? { columns } : {}),
          ...(variant ? { variant } : {}),
          items,
        },
      };
    }

    case 'grid': {
      if (!checkAllowedKeys(p, new Set(['heading', 'columns', 'tiles']), pPath, findings)) return null;
      const heading = optionalText(p.heading, 120);
      if (!heading.ok) {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.heading`, message: 'grid.heading is invalid.' });
        return null;
      }
      let columns: 2 | 3 | 4 | undefined;
      if (p.columns !== undefined) {
        if (p.columns !== 2 && p.columns !== 3 && p.columns !== 4) {
          findings.push({ code: 'webstage.invalid_block', path: `${pPath}.columns`, message: 'grid.columns must be 2, 3, or 4.' });
          return null;
        }
        columns = p.columns;
      }
      if (!Array.isArray(p.tiles) || p.tiles.length === 0 || p.tiles.length > 12) {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.tiles`, message: 'grid.tiles must contain 1..12 tiles.' });
        return null;
      }
      const tiles: GridTile[] = [];
      const seenTileIds = new Set<string>();
      for (let i = 0; i < p.tiles.length; i += 1) {
        const entry = p.tiles[i];
        const iPath = `${pPath}.tiles[${i}]`;
        if (!isPlainObject(entry) || !checkAllowedKeys(entry, new Set(['id', 'span', 'eyebrow', 'title', 'body', 'value', 'badge', 'tone']), iPath, findings)) {
          return null;
        }
        const tileId = typeof entry.id === 'string' ? entry.id : '';
        if (!ID_PATTERN.test(tileId) || seenTileIds.has(tileId)) {
          findings.push({ code: 'webstage.invalid_block', path: `${iPath}.id`, message: 'Each grid tile requires a unique valid id.' });
          return null;
        }
        seenTileIds.add(tileId);
        const title = cleanText(entry.title, 120);
        const eyebrow = optionalText(entry.eyebrow, 48);
        const body = optionalText(entry.body, 320);
        const value = optionalText(entry.value, 48);
        const badge = optionalText(entry.badge, 32);
        if (!title || !eyebrow.ok || !body.ok || !value.ok || !badge.ok) {
          findings.push({ code: 'webstage.invalid_block', path: iPath, message: 'Grid tile needs valid title and bounded fields.' });
          return null;
        }
        let span: 1 | 2 | undefined;
        if (entry.span !== undefined) {
          if (entry.span !== 1 && entry.span !== 2) {
            findings.push({ code: 'webstage.invalid_block', path: `${iPath}.span`, message: 'Grid tile span must be 1 or 2.' });
            return null;
          }
          span = entry.span;
        }
        let tone: GridTile['tone'];
        if (entry.tone !== undefined) {
          if (!['default', 'accent', 'ok', 'warn'].includes(String(entry.tone))) {
            findings.push({ code: 'webstage.invalid_block', path: `${iPath}.tone`, message: 'Grid tile tone is invalid.' });
            return null;
          }
          tone = entry.tone as GridTile['tone'];
        }
        tiles.push({
          id: tileId,
          ...(span ? { span } : {}),
          ...(eyebrow.value ? { eyebrow: eyebrow.value } : {}),
          title,
          ...(body.value ? { body: body.value } : {}),
          ...(value.value ? { value: value.value } : {}),
          ...(badge.value ? { badge: badge.value } : {}),
          ...(tone ? { tone } : {}),
        });
      }
      return {
        id,
        kind: 'grid',
        ...(region ? { region } : {}),
        props: { ...(heading.value ? { heading: heading.value } : {}), ...(columns ? { columns } : {}), tiles },
      };
    }

    case 'timeline': {
      if (!checkAllowedKeys(p, new Set(['heading', 'orientation', 'items']), pPath, findings)) return null;
      const heading = optionalText(p.heading, 120);
      if (!heading.ok) {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.heading`, message: 'timeline.heading is invalid.' });
        return null;
      }
      let orientation: 'horizontal' | 'vertical' | undefined;
      if (p.orientation !== undefined) {
        if (p.orientation !== 'horizontal' && p.orientation !== 'vertical') {
          findings.push({ code: 'webstage.invalid_block', path: `${pPath}.orientation`, message: 'timeline.orientation must be horizontal or vertical.' });
          return null;
        }
        orientation = p.orientation;
      }
      if (!Array.isArray(p.items) || p.items.length === 0 || p.items.length > 8) {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.items`, message: 'timeline.items must contain 1..8 milestones.' });
        return null;
      }
      const items: TimelineItem[] = [];
      for (let i = 0; i < p.items.length; i += 1) {
        const entry = p.items[i];
        const iPath = `${pPath}.items[${i}]`;
        if (!isPlainObject(entry) || !checkAllowedKeys(entry, new Set(['marker', 'title', 'detail', 'status']), iPath, findings)) return null;
        const marker = cleanText(entry.marker, 32);
        const title = cleanText(entry.title, 120);
        const detail = optionalText(entry.detail, 240);
        if (!marker || !title || !detail.ok) {
          findings.push({ code: 'webstage.invalid_block', path: iPath, message: 'Timeline item needs marker and title.' });
          return null;
        }
        let status: TimelineItem['status'];
        if (entry.status !== undefined) {
          if (entry.status !== 'done' && entry.status !== 'active' && entry.status !== 'next') {
            findings.push({ code: 'webstage.invalid_block', path: `${iPath}.status`, message: 'Timeline status must be done, active, or next.' });
            return null;
          }
          status = entry.status;
        }
        items.push({ marker, title, ...(detail.value ? { detail: detail.value } : {}), ...(status ? { status } : {}) });
      }
      return {
        id,
        kind: 'timeline',
        ...(region ? { region } : {}),
        props: { ...(heading.value ? { heading: heading.value } : {}), ...(orientation ? { orientation } : {}), items },
      };
    }

    case 'chart': {
      if (!checkAllowedKeys(p, new Set(['chartType', 'title', 'subtitle', 'units', 'illustrative', 'source', 'dataRef', 'points']), pPath, findings)) {
        return null;
      }
      if (p.chartType !== 'bar' && p.chartType !== 'line' && p.chartType !== 'donut' && p.chartType !== 'comparison') {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.chartType`, message: 'chart.chartType must be bar, line, donut, or comparison.' });
        return null;
      }
      const title = cleanText(p.title, 140);
      const subtitle = optionalText(p.subtitle, 200);
      const units = optionalText(p.units, 32);
      const source = optionalText(p.source, 160);
      if (!title || !subtitle.ok || !units.ok || !source.ok) {
        findings.push({ code: 'webstage.invalid_block', path: pPath, message: 'chart title/metadata is invalid.' });
        return null;
      }
      let dataRef: string | undefined;
      let resolvedPoints: WebStageChartPoint[] | undefined;
      let resolvedIllustrative = p.illustrative === true;
      let resolvedSource = source.value;
      let resolvedUnits = units.value;

      if (p.dataRef !== undefined) {
        if (typeof p.dataRef !== 'string' || !ID_PATTERN.test(p.dataRef)) {
          findings.push({ code: 'webstage.unknown_dataset', path: `${pPath}.dataRef`, message: 'chart.dataRef must be a valid dataset key.' });
          return null;
        }
        const ds = datasets?.[p.dataRef];
        if (!ds) {
          findings.push({ code: 'webstage.unknown_dataset', path: `${pPath}.dataRef`, message: `chart.dataRef "${p.dataRef}" is not declared in webStage.data.` });
          return null;
        }
        dataRef = p.dataRef;
        resolvedPoints = ds.points;
        if (p.illustrative === undefined) resolvedIllustrative = ds.illustrative;
        if (!resolvedSource && ds.source) resolvedSource = ds.source;
        if (!resolvedUnits && ds.units) resolvedUnits = ds.units;
      }
      if (p.points !== undefined) {
        const parsedPoints = validateChartPoints(p.points, `${pPath}.points`, findings);
        if (!parsedPoints) return null;
        resolvedPoints = parsedPoints;
      }
      if (!resolvedPoints || resolvedPoints.length === 0) {
        findings.push({ code: 'webstage.invalid_block', path: pPath, message: 'chart requires inline points or a valid dataRef.' });
        return null;
      }
      if (!resolvedIllustrative && !resolvedSource) {
        findings.push({
          code: 'webstage.metrics_missing_source',
          path: `${pPath}.source`,
          message: 'Non-illustrative charts must declare a provenance source (or set illustrative: true).',
        });
        return null;
      }
      return {
        id,
        kind: 'chart',
        ...(region ? { region } : {}),
        props: {
          chartType: p.chartType,
          title,
          ...(subtitle.value ? { subtitle: subtitle.value } : {}),
          ...(resolvedUnits ? { units: resolvedUnits } : {}),
          illustrative: resolvedIllustrative,
          ...(resolvedSource ? { source: resolvedSource } : {}),
          ...(dataRef ? { dataRef } : {}),
          points: resolvedPoints,
        },
      };
    }

    case 'callout': {
      if (!checkAllowedKeys(p, new Set(['label', 'title', 'body', 'tone']), pPath, findings)) return null;
      const title = cleanText(p.title, 140);
      const body = cleanText(p.body, 600);
      const label = optionalText(p.label, 48);
      if (!title || !body || !label.ok) {
        findings.push({ code: 'webstage.invalid_block', path: pPath, message: 'callout needs non-empty title and body.' });
        return null;
      }
      let tone: 'info' | 'accent' | 'ok' | 'warn' | undefined;
      if (p.tone !== undefined) {
        if (p.tone !== 'info' && p.tone !== 'accent' && p.tone !== 'ok' && p.tone !== 'warn') {
          findings.push({ code: 'webstage.invalid_block', path: `${pPath}.tone`, message: 'callout.tone must be info, accent, ok, or warn.' });
          return null;
        }
        tone = p.tone;
      }
      return {
        id,
        kind: 'callout',
        ...(region ? { region } : {}),
        props: { title, body, ...(label.value ? { label: label.value } : {}), ...(tone ? { tone } : {}) },
      };
    }

    case 'metrics': {
      if (!checkAllowedKeys(p, new Set(['heading', 'items', 'illustrative', 'source']), pPath, findings)) return null;
      const heading = optionalText(p.heading, 120);
      const source = optionalText(p.source, 160);
      if (!heading.ok || !source.ok) {
        findings.push({ code: 'webstage.invalid_block', path: pPath, message: 'metrics heading/source is invalid.' });
        return null;
      }
      if (p.illustrative !== undefined && typeof p.illustrative !== 'boolean') {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.illustrative`, message: 'metrics.illustrative must be a boolean.' });
        return null;
      }
      const illustrative = p.illustrative === true;
      if (!illustrative && !source.value) {
        findings.push({
          code: 'webstage.metrics_missing_source',
          path: `${pPath}.source`,
          message: 'Non-illustrative metrics must declare a provenance source (or set illustrative: true).',
        });
        return null;
      }
      if (!Array.isArray(p.items) || p.items.length === 0 || p.items.length > 6) {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.items`, message: 'metrics.items must contain 1..6 items.' });
        return null;
      }
      const items: MetricItem[] = [];
      for (let i = 0; i < p.items.length; i += 1) {
        const entry = p.items[i];
        const iPath = `${pPath}.items[${i}]`;
        if (!isPlainObject(entry) || !checkAllowedKeys(entry, new Set(['label', 'value', 'caption', 'tone']), iPath, findings)) return null;
        const label = cleanText(entry.label, 64);
        const value = cleanText(entry.value, 48);
        const caption = optionalText(entry.caption, 120);
        if (!label || !value || !caption.ok) {
          findings.push({ code: 'webstage.invalid_block', path: iPath, message: 'Each metric item needs non-empty label and value.' });
          return null;
        }
        let tone: 'default' | 'accent' | 'ok' | undefined;
        if (entry.tone !== undefined) {
          if (entry.tone !== 'default' && entry.tone !== 'accent' && entry.tone !== 'ok') {
            findings.push({ code: 'webstage.invalid_block', path: `${iPath}.tone`, message: 'metric item tone must be default, accent, or ok.' });
            return null;
          }
          tone = entry.tone;
        }
        items.push({ label, value, ...(caption.value ? { caption: caption.value } : {}), ...(tone ? { tone } : {}) });
      }
      return {
        id,
        kind: 'metrics',
        ...(region ? { region } : {}),
        props: {
          ...(heading.value ? { heading: heading.value } : {}),
          items,
          illustrative,
          ...(source.value ? { source: source.value } : {}),
        },
      };
    }

    case 'media': {
      if (!checkAllowedKeys(p, new Set(['mediaType', 'src', 'alt', 'poster', 'caption', 'fit', 'aspect', 'credit', 'autoplay', 'loop']), pPath, findings)) {
        return null;
      }
      const mediaType: 'image' | 'video' = p.mediaType === 'video' ? 'video' : 'image';
      if (p.mediaType !== undefined && p.mediaType !== 'image' && p.mediaType !== 'video') {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.mediaType`, message: 'media.mediaType must be image or video.' });
        return null;
      }
      const src = typeof p.src === 'string' ? p.src.trim() : '';
      const validPath = mediaType === 'video' ? isSafeWebVideoPath(src) : isSafeWebImagePath(src);
      if (!validPath) {
        findings.push({
          code: 'webstage.media_unsafe_src',
          path: `${pPath}.src`,
          message: `media.src "${src}" must be a local manifest-relative ${mediaType === 'video' ? 'video (.mp4, .webm)' : `raster image (${ALLOWED_WEB_IMAGE_EXTENSIONS.join(', ')})`} with no URL scheme or traversal.`,
        });
        return null;
      }
      if (declaredMedia && !declaredMedia.has(src)) {
        findings.push({
          code: 'webstage.media_undeclared',
          path: `${pPath}.src`,
          message: `media.src "${src}" must be declared in production "media" so preflight and cartridge packaging verify it.`,
        });
        return null;
      }
      let poster: string | undefined;
      if (p.poster !== undefined) {
        const posterSrc = typeof p.poster === 'string' ? p.poster.trim() : '';
        if (!isSafeWebImagePath(posterSrc)) {
          findings.push({ code: 'webstage.media_unsafe_src', path: `${pPath}.poster`, message: `media.poster "${posterSrc}" must be a local raster image.` });
          return null;
        }
        if (declaredMedia && !declaredMedia.has(posterSrc)) {
          findings.push({ code: 'webstage.media_undeclared', path: `${pPath}.poster`, message: `media.poster "${posterSrc}" must be declared in production "media".` });
          return null;
        }
        poster = posterSrc;
      }
      const alt = cleanText(p.alt, 240);
      const caption = optionalText(p.caption, 240);
      const credit = optionalText(p.credit, 120);
      if (!alt || !caption.ok || !credit.ok) {
        findings.push({ code: 'webstage.invalid_block', path: pPath, message: 'media block needs non-empty alt text and bounded caption/credit.' });
        return null;
      }
      let fit: 'contain' | 'cover' | undefined;
      if (p.fit !== undefined) {
        if (p.fit !== 'contain' && p.fit !== 'cover') {
          findings.push({ code: 'webstage.invalid_block', path: `${pPath}.fit`, message: 'media.fit must be contain or cover.' });
          return null;
        }
        fit = p.fit;
      }
      let aspect: '16:9' | '4:3' | '1:1' | 'auto' | undefined;
      if (p.aspect !== undefined) {
        if (p.aspect !== '16:9' && p.aspect !== '4:3' && p.aspect !== '1:1' && p.aspect !== 'auto') {
          findings.push({ code: 'webstage.invalid_block', path: `${pPath}.aspect`, message: 'media.aspect must be 16:9, 4:3, 1:1, or auto.' });
          return null;
        }
        aspect = p.aspect;
      }
      if (p.autoplay !== undefined && typeof p.autoplay !== 'boolean') {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.autoplay`, message: 'media.autoplay must be a boolean.' });
        return null;
      }
      if (p.loop !== undefined && typeof p.loop !== 'boolean') {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.loop`, message: 'media.loop must be a boolean.' });
        return null;
      }
      return {
        id,
        kind: 'media',
        ...(region ? { region } : {}),
        props: {
          ...(mediaType === 'video' ? { mediaType: 'video' } : {}),
          src,
          alt,
          ...(poster ? { poster } : {}),
          ...(caption.value ? { caption: caption.value } : {}),
          ...(fit ? { fit } : {}),
          ...(aspect ? { aspect } : {}),
          ...(credit.value ? { credit: credit.value } : {}),
          ...(typeof p.autoplay === 'boolean' ? { autoplay: p.autoplay } : {}),
          ...(typeof p.loop === 'boolean' ? { loop: p.loop } : {}),
        },
      };
    }

    case 'overlay': {
      if (!checkAllowedKeys(p, new Set(['position', 'eyebrow', 'title', 'body', 'tone', 'visible']), pPath, findings)) return null;
      if (!['top-banner', 'bottom-ribbon', 'corner-card', 'spotlight'].includes(String(p.position))) {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.position`, message: 'overlay.position must be top-banner, bottom-ribbon, corner-card, or spotlight.' });
        return null;
      }
      const title = cleanText(p.title, 140);
      const eyebrow = optionalText(p.eyebrow, 48);
      const body = optionalText(p.body, 280);
      if (!title || !eyebrow.ok || !body.ok) {
        findings.push({ code: 'webstage.invalid_block', path: pPath, message: 'overlay needs a non-empty title and bounded eyebrow/body.' });
        return null;
      }
      let tone: OverlayBlockProps['tone'];
      if (p.tone !== undefined) {
        if (!['info', 'accent', 'ok', 'warn'].includes(String(p.tone))) {
          findings.push({ code: 'webstage.invalid_block', path: `${pPath}.tone`, message: 'overlay.tone is invalid.' });
          return null;
        }
        tone = p.tone as OverlayBlockProps['tone'];
      }
      if (p.visible !== undefined && typeof p.visible !== 'boolean') {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.visible`, message: 'overlay.visible must be a boolean.' });
        return null;
      }
      return {
        id,
        kind: 'overlay',
        region: region ?? 'overlay',
        props: {
          position: p.position as OverlayBlockProps['position'],
          ...(eyebrow.value ? { eyebrow: eyebrow.value } : {}),
          title,
          ...(body.value ? { body: body.value } : {}),
          ...(tone ? { tone } : {}),
          ...(typeof p.visible === 'boolean' ? { visible: p.visible } : {}),
        },
      };
    }

    case 'svg-canvas': {
      if (
        !checkAllowedKeys(
          p,
          new Set(['source', 'visualId', 'title', 'caption', 'aspectRatio', 'fit', 'emptyMessage', 'showStatus', 'illustrative']),
          pPath,
          findings,
        )
      ) {
        return null;
      }
      const source = p.source === undefined ? 'live-sketch' : p.source;
      if (source !== 'live-sketch' && source !== 'visual') {
        findings.push({
          code: 'webstage.invalid_block',
          path: `${pPath}.source`,
          message: 'svg-canvas.source must be "live-sketch" or "visual".',
        });
        return null;
      }
      let visualId: string | undefined;
      if (source === 'visual') {
        if (typeof p.visualId !== 'string' || !ID_PATTERN.test(p.visualId)) {
          findings.push({
            code: 'webstage.invalid_block',
            path: `${pPath}.visualId`,
            message: 'svg-canvas with source "visual" requires a valid visualId.',
          });
          return null;
        }
        if (options.visualIds && !options.visualIds.has(p.visualId)) {
          findings.push({
            code: 'webstage.invalid_block',
            path: `${pPath}.visualId`,
            message: `svg-canvas visualId "${p.visualId}" is not declared in production visuals.`,
          });
          return null;
        }
        visualId = p.visualId;
      } else if (p.visualId !== undefined) {
        findings.push({
          code: 'webstage.invalid_block',
          path: `${pPath}.visualId`,
          message: 'svg-canvas with source "live-sketch" must not set visualId.',
        });
        return null;
      }

      const title = optionalText(p.title, 140);
      const caption = optionalText(p.caption, 240);
      const emptyMessage = optionalText(p.emptyMessage, 180);
      if (!title.ok || !caption.ok || !emptyMessage.ok) {
        findings.push({
          code: 'webstage.invalid_block',
          path: pPath,
          message: 'svg-canvas optional text props exceed limits or are invalid.',
        });
        return null;
      }

      let aspectRatio: SvgCanvasBlockProps['aspectRatio'];
      if (p.aspectRatio !== undefined) {
        if (!['16:9', '4:3', '3:2', '1:1', 'auto'].includes(String(p.aspectRatio))) {
          findings.push({
            code: 'webstage.invalid_block',
            path: `${pPath}.aspectRatio`,
            message: 'svg-canvas.aspectRatio must be 16:9, 4:3, 3:2, 1:1, or auto.',
          });
          return null;
        }
        aspectRatio = p.aspectRatio as SvgCanvasBlockProps['aspectRatio'];
      }
      let fit: SvgCanvasBlockProps['fit'];
      if (p.fit !== undefined) {
        if (p.fit !== 'contain' && p.fit !== 'cover') {
          findings.push({
            code: 'webstage.invalid_block',
            path: `${pPath}.fit`,
            message: 'svg-canvas.fit must be contain or cover.',
          });
          return null;
        }
        fit = p.fit;
      }
      if (p.showStatus !== undefined && typeof p.showStatus !== 'boolean') {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.showStatus`, message: 'svg-canvas.showStatus must be a boolean.' });
        return null;
      }
      if (p.illustrative !== undefined && typeof p.illustrative !== 'boolean') {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.illustrative`, message: 'svg-canvas.illustrative must be a boolean.' });
        return null;
      }
      return {
        id,
        kind: 'svg-canvas',
        ...(region ? { region } : {}),
        props: {
          source,
          ...(visualId ? { visualId } : {}),
          ...(title.value ? { title: title.value } : {}),
          ...(caption.value ? { caption: caption.value } : {}),
          ...(aspectRatio ? { aspectRatio } : {}),
          ...(fit ? { fit } : {}),
          ...(emptyMessage.value ? { emptyMessage: emptyMessage.value } : {}),
          ...(typeof p.showStatus === 'boolean' ? { showStatus: p.showStatus } : {}),
          ...(typeof p.illustrative === 'boolean' ? { illustrative: p.illustrative } : {}),
        },
      };
    }

    case 'scene-3d': {
      const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
      const parseNum = (v: unknown, min: number, max: number): number | null =>
        typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null;
      const parseVec3 = (v: unknown, min: number, max: number): Vec3 | null => {
        if (!Array.isArray(v) || v.length !== 3) return null;
        const a = parseNum(v[0], min, max);
        const b = parseNum(v[1], min, max);
        const c = parseNum(v[2], min, max);
        return a !== null && b !== null && c !== null ? [a, b, c] : null;
      };
      const parseHex = (v: unknown, allowTransparent = false): string | null => {
        if (typeof v !== 'string') return null;
        if (allowTransparent && v === 'transparent') return 'transparent';
        return HEX_COLOR.test(v) ? v : null;
      };

      if (
        !checkAllowedKeys(
          p,
          new Set([
            'title',
            'caption',
            'illustrative',
            'source',
            'aspectRatio',
            'background',
            'camera',
            'lights',
            'axes',
            'grid',
            'animation',
            'controls',
            'objects',
          ]),
          pPath,
          findings,
        )
      ) {
        return null;
      }

      const title = cleanText(p.title, 120);
      const caption = optionalText(p.caption, 240);
      const source = optionalText(p.source, 160);
      if (!title || !caption.ok || !source.ok) {
        findings.push({ code: 'webstage.invalid_block', path: pPath, message: 'scene-3d requires a non-empty title (<=120 chars) and bounded caption/source.' });
        return null;
      }
      if (p.illustrative !== undefined && typeof p.illustrative !== 'boolean') {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.illustrative`, message: 'scene-3d.illustrative must be a boolean.' });
        return null;
      }
      const illustrative = p.illustrative === true;
      if (!illustrative && !source.value) {
        findings.push({
          code: 'webstage.metrics_missing_source',
          path: `${pPath}.source`,
          message: 'Non-illustrative scene-3d blocks must declare a provenance source (or set illustrative: true).',
        });
        return null;
      }

      let aspectRatio: Scene3DBlockProps['aspectRatio'];
      if (p.aspectRatio !== undefined) {
        if (!['16:9', '4:3', '3:2', '1:1', 'auto'].includes(String(p.aspectRatio))) {
          findings.push({ code: 'webstage.invalid_block', path: `${pPath}.aspectRatio`, message: 'scene-3d.aspectRatio is invalid.' });
          return null;
        }
        aspectRatio = p.aspectRatio as Scene3DBlockProps['aspectRatio'];
      }
      let background: string | undefined;
      if (p.background !== undefined) {
        const bg = parseHex(p.background, true);
        if (!bg) {
          findings.push({ code: 'webstage.invalid_block', path: `${pPath}.background`, message: 'scene-3d.background must be #RRGGBB or "transparent".' });
          return null;
        }
        background = bg;
      }

      // Camera
      if (!isPlainObject(p.camera) || !checkAllowedKeys(p.camera, new Set(['position', 'target', 'fov', 'near', 'far', 'zoom', 'autoRotate', 'autoRotateSpeed']), `${pPath}.camera`, findings)) {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.camera`, message: 'scene-3d.camera must be an object with position.' });
        return null;
      }
      const camPos = parseVec3(p.camera.position, -120, 120);
      if (!camPos) {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.camera.position`, message: 'scene-3d.camera.position must be a finite [x,y,z] vector within -120..120.' });
        return null;
      }
      const camera: Scene3DCameraSpec = { position: camPos };
      if (p.camera.target !== undefined) {
        const tgt = parseVec3(p.camera.target, -100, 100);
        if (!tgt) {
          findings.push({ code: 'webstage.invalid_block', path: `${pPath}.camera.target`, message: 'scene-3d.camera.target must be [x,y,z].' });
          return null;
        }
        camera.target = tgt;
      }
      if (p.camera.fov !== undefined) {
        const fov = parseNum(p.camera.fov, 20, 85);
        if (fov === null) { findings.push({ code: 'webstage.invalid_block', path: `${pPath}.camera.fov`, message: 'camera.fov must be 20..85.' }); return null; }
        camera.fov = fov;
      }
      if (p.camera.near !== undefined) {
        const near = parseNum(p.camera.near, 0.01, 10);
        if (near === null) { findings.push({ code: 'webstage.invalid_block', path: `${pPath}.camera.near`, message: 'camera.near must be 0.01..10.' }); return null; }
        camera.near = near;
      }
      if (p.camera.far !== undefined) {
        const far = parseNum(p.camera.far, 20, 1000);
        if (far === null) { findings.push({ code: 'webstage.invalid_block', path: `${pPath}.camera.far`, message: 'camera.far must be 20..1000.' }); return null; }
        camera.far = far;
      }
      if (p.camera.zoom !== undefined) {
        const zoom = parseNum(p.camera.zoom, 0.4, 3);
        if (zoom === null) { findings.push({ code: 'webstage.invalid_block', path: `${pPath}.camera.zoom`, message: 'camera.zoom must be 0.4..3.' }); return null; }
        camera.zoom = zoom;
      }
      if (p.camera.autoRotate !== undefined) {
        if (typeof p.camera.autoRotate !== 'boolean') { findings.push({ code: 'webstage.invalid_block', path: `${pPath}.camera.autoRotate`, message: 'camera.autoRotate must be boolean.' }); return null; }
        camera.autoRotate = p.camera.autoRotate;
      }
      if (p.camera.autoRotateSpeed !== undefined) {
        const sp = parseNum(p.camera.autoRotateSpeed, -2, 2);
        if (sp === null) { findings.push({ code: 'webstage.invalid_block', path: `${pPath}.camera.autoRotateSpeed`, message: 'camera.autoRotateSpeed must be -2..2.' }); return null; }
        camera.autoRotateSpeed = sp;
      }

      // Lights (optional, max 6)
      let lights: Scene3DLightSpec[] | undefined;
      if (p.lights !== undefined) {
        if (!Array.isArray(p.lights) || p.lights.length === 0 || p.lights.length > MAX_SCENE3D_LIGHTS) {
          findings.push({ code: 'webstage.invalid_block', path: `${pPath}.lights`, message: `scene-3d.lights must have 1..${MAX_SCENE3D_LIGHTS} entries.` });
          return null;
        }
        lights = [];
        for (let i = 0; i < p.lights.length; i += 1) {
          const rawLight = p.lights[i];
          const lPath = `${pPath}.lights[${i}]`;
          if (!isPlainObject(rawLight) || !checkAllowedKeys(rawLight, new Set(['kind', 'color', 'groundColor', 'intensity', 'position']), lPath, findings)) return null;
          if (!['ambient', 'directional', 'point', 'hemisphere'].includes(String(rawLight.kind))) {
            findings.push({ code: 'webstage.invalid_block', path: `${lPath}.kind`, message: 'Invalid light kind.' });
            return null;
          }
          const light: Scene3DLightSpec = { kind: rawLight.kind as Scene3DLightSpec['kind'] };
          if (rawLight.color !== undefined) {
            const c = parseHex(rawLight.color);
            if (!c) { findings.push({ code: 'webstage.invalid_block', path: `${lPath}.color`, message: 'Light color must be #RRGGBB.' }); return null; }
            light.color = c;
          }
          if (rawLight.groundColor !== undefined) {
            const gc = parseHex(rawLight.groundColor);
            if (!gc) { findings.push({ code: 'webstage.invalid_block', path: `${lPath}.groundColor`, message: 'Light groundColor must be #RRGGBB.' }); return null; }
            light.groundColor = gc;
          }
          if (rawLight.intensity !== undefined) {
            const int = parseNum(rawLight.intensity, 0, 5);
            if (int === null) { findings.push({ code: 'webstage.invalid_block', path: `${lPath}.intensity`, message: 'Light intensity must be 0..5.' }); return null; }
            light.intensity = int;
          }
          if (rawLight.position !== undefined) {
            const pos = parseVec3(rawLight.position, -100, 100);
            if (!pos) { findings.push({ code: 'webstage.invalid_block', path: `${lPath}.position`, message: 'Light position must be [x,y,z].' }); return null; }
            light.position = pos;
          }
          lights.push(light);
        }
      }

      // Axes & Grid
      let axes: Scene3DAxesSpec | undefined;
      if (p.axes !== undefined) {
        if (!isPlainObject(p.axes) || !checkAllowedKeys(p.axes, new Set(['visible', 'size', 'labels']), `${pPath}.axes`, findings)) return null;
        axes = {};
        if (p.axes.visible !== undefined) {
          if (typeof p.axes.visible !== 'boolean') { findings.push({ code: 'webstage.invalid_block', path: `${pPath}.axes.visible`, message: 'axes.visible must be boolean.' }); return null; }
          axes.visible = p.axes.visible;
        }
        if (p.axes.size !== undefined) {
          const sz = parseNum(p.axes.size, 1, 20);
          if (sz === null) { findings.push({ code: 'webstage.invalid_block', path: `${pPath}.axes.size`, message: 'axes.size must be 1..20.' }); return null; }
          axes.size = sz;
        }
        if (p.axes.labels !== undefined) {
          if (!Array.isArray(p.axes.labels) || p.axes.labels.length !== 3) {
            findings.push({ code: 'webstage.invalid_block', path: `${pPath}.axes.labels`, message: 'axes.labels must be a 3-string tuple.' });
            return null;
          }
          const lx = cleanText(p.axes.labels[0], 32);
          const ly = cleanText(p.axes.labels[1], 32);
          const lz = cleanText(p.axes.labels[2], 32);
          if (!lx || !ly || !lz) {
            findings.push({ code: 'webstage.invalid_block', path: `${pPath}.axes.labels`, message: 'Each axis label must be 1..32 chars.' });
            return null;
          }
          axes.labels = [lx, ly, lz];
        }
      }

      let grid: Scene3DGridSpec | undefined;
      if (p.grid !== undefined) {
        if (!isPlainObject(p.grid) || !checkAllowedKeys(p.grid, new Set(['visible', 'size', 'divisions', 'color']), `${pPath}.grid`, findings)) return null;
        grid = {};
        if (p.grid.visible !== undefined) {
          if (typeof p.grid.visible !== 'boolean') { findings.push({ code: 'webstage.invalid_block', path: `${pPath}.grid.visible`, message: 'grid.visible must be boolean.' }); return null; }
          grid.visible = p.grid.visible;
        }
        if (p.grid.size !== undefined) {
          const sz = parseNum(p.grid.size, 2, 40);
          if (sz === null) { findings.push({ code: 'webstage.invalid_block', path: `${pPath}.grid.size`, message: 'grid.size must be 2..40.' }); return null; }
          grid.size = sz;
        }
        if (p.grid.divisions !== undefined) {
          const div = parseNum(p.grid.divisions, 2, 40);
          if (div === null || !Number.isInteger(div)) { findings.push({ code: 'webstage.invalid_block', path: `${pPath}.grid.divisions`, message: 'grid.divisions must be integer 2..40.' }); return null; }
          grid.divisions = div;
        }
        if (p.grid.color !== undefined) {
          const gc = parseHex(p.grid.color);
          if (!gc) { findings.push({ code: 'webstage.invalid_block', path: `${pPath}.grid.color`, message: 'grid.color must be #RRGGBB.' }); return null; }
          grid.color = gc;
        }
      }

      // Animation & Controls
      let animation: Scene3DAnimationSpec | undefined;
      if (p.animation !== undefined) {
        if (!isPlainObject(p.animation) || !checkAllowedKeys(p.animation, new Set(['playing', 'speed', 'maxFps']), `${pPath}.animation`, findings)) return null;
        animation = {};
        if (p.animation.playing !== undefined) {
          if (typeof p.animation.playing !== 'boolean') { findings.push({ code: 'webstage.invalid_block', path: `${pPath}.animation.playing`, message: 'animation.playing must be boolean.' }); return null; }
          animation.playing = p.animation.playing;
        }
        if (p.animation.speed !== undefined) {
          const sp = parseNum(p.animation.speed, 0, 4);
          if (sp === null) { findings.push({ code: 'webstage.invalid_block', path: `${pPath}.animation.speed`, message: 'animation.speed must be 0..4.' }); return null; }
          animation.speed = sp;
        }
        if (p.animation.maxFps !== undefined) {
          const fps = parseNum(p.animation.maxFps, 15, 60);
          if (fps === null || !Number.isInteger(fps)) { findings.push({ code: 'webstage.invalid_block', path: `${pPath}.animation.maxFps`, message: 'animation.maxFps must be integer 15..60.' }); return null; }
          animation.maxFps = fps;
        }
      }

      let controls: Scene3DControlsSpec | undefined;
      if (p.controls !== undefined) {
        if (!isPlainObject(p.controls) || !checkAllowedKeys(p.controls, new Set(['orbit', 'zoom', 'allowFocus']), `${pPath}.controls`, findings)) return null;
        controls = {};
        for (const key of ['orbit', 'zoom', 'allowFocus'] as const) {
          if (p.controls[key] !== undefined) {
            if (typeof p.controls[key] !== 'boolean') {
              findings.push({ code: 'webstage.invalid_block', path: `${pPath}.controls.${key}`, message: `controls.${key} must be boolean.` });
              return null;
            }
            controls[key] = p.controls[key] as boolean;
          }
        }
      }

      // Objects (1..48, unique ids, bounded textures, bounded segments, cycle-checked groups)
      if (!Array.isArray(p.objects) || p.objects.length === 0 || p.objects.length > MAX_SCENE3D_OBJECTS) {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.objects`, message: `scene-3d.objects must contain 1..${MAX_SCENE3D_OBJECTS} objects.` });
        return null;
      }
      const objects: Scene3DObjectSpec[] = [];
      const objMap = new Map<string, Scene3DObjectSpec>();
      let textureCount = 0;

      for (let i = 0; i < p.objects.length; i += 1) {
        const rawObj = p.objects[i];
        const oPath = `${pPath}.objects[${i}]`;
        if (
          !isPlainObject(rawObj) ||
          !checkAllowedKeys(
            rawObj,
            new Set(['id', 'kind', 'parentId', 'label', 'position', 'rotation', 'scale', 'size', 'points', 'material', 'motion']),
            oPath,
            findings,
          )
        ) {
          return null;
        }
        const objId = typeof rawObj.id === 'string' ? rawObj.id : '';
        if (!ID_PATTERN.test(objId) || objMap.has(objId)) {
          findings.push({ code: 'webstage.invalid_block', path: `${oPath}.id`, message: `scene-3d object id "${objId}" must be unique and match ${ID_PATTERN.source}.` });
          return null;
        }
        const objKind = typeof rawObj.kind === 'string' ? rawObj.kind : '';
        if (!(SCENE3D_OBJECT_KINDS as readonly string[]).includes(objKind)) {
          findings.push({ code: 'webstage.invalid_block', path: `${oPath}.kind`, message: `Unknown scene-3d object kind "${objKind}".` });
          return null;
        }
        const obj: Scene3DObjectSpec = { id: objId, kind: objKind as Scene3DObjectKind };

        if (rawObj.parentId !== undefined) {
          if (typeof rawObj.parentId !== 'string' || !ID_PATTERN.test(rawObj.parentId)) {
            findings.push({ code: 'webstage.invalid_block', path: `${oPath}.parentId`, message: 'Invalid parentId.' });
            return null;
          }
          obj.parentId = rawObj.parentId;
        }
        const lbl = optionalText(rawObj.label, 64);
        if (!lbl.ok) { findings.push({ code: 'webstage.invalid_block', path: `${oPath}.label`, message: 'Object label exceeds 64 chars.' }); return null; }
        if (lbl.value) obj.label = lbl.value;

        if (rawObj.position !== undefined) {
          const pos = parseVec3(rawObj.position, -100, 100);
          if (!pos) { findings.push({ code: 'webstage.invalid_block', path: `${oPath}.position`, message: 'Object position must be [x,y,z] in -100..100.' }); return null; }
          obj.position = pos;
        }
        if (rawObj.rotation !== undefined) {
          const rot = parseVec3(rawObj.rotation, -100, 100);
          if (!rot) { findings.push({ code: 'webstage.invalid_block', path: `${oPath}.rotation`, message: 'Object rotation must be [rx,ry,rz].' }); return null; }
          obj.rotation = rot;
        }
        if (rawObj.scale !== undefined) {
          const sc = parseVec3(rawObj.scale, 0.02, 20);
          if (!sc) { findings.push({ code: 'webstage.invalid_block', path: `${oPath}.scale`, message: 'Object scale must be [sx,sy,sz] in 0.02..20.' }); return null; }
          obj.scale = sc;
        }
        if (rawObj.size !== undefined) {
          if (!isPlainObject(rawObj.size) || !checkAllowedKeys(rawObj.size, new Set(['radius', 'width', 'height', 'depth', 'tube', 'innerRadius', 'outerRadius', 'segments']), `${oPath}.size`, findings)) return null;
          const size: Scene3DSizeSpec = {};
          for (const dimKey of ['radius', 'width', 'height', 'depth', 'tube', 'innerRadius', 'outerRadius'] as const) {
            if (rawObj.size[dimKey] !== undefined) {
              const v = parseNum(rawObj.size[dimKey], 0.02, 60);
              if (v === null) { findings.push({ code: 'webstage.invalid_block', path: `${oPath}.size.${dimKey}`, message: `size.${dimKey} must be 0.02..60.` }); return null; }
              size[dimKey] = v;
            }
          }
          if (rawObj.size.segments !== undefined) {
            const seg = parseNum(rawObj.size.segments, 4, MAX_SCENE3D_SEGMENTS);
            if (seg === null || !Number.isInteger(seg)) {
              findings.push({ code: 'webstage.invalid_block', path: `${oPath}.size.segments`, message: `size.segments must be integer 4..${MAX_SCENE3D_SEGMENTS}.` });
              return null;
            }
            size.segments = seg;
          }
          obj.size = size;
        }
        if (rawObj.points !== undefined) {
          if (!Array.isArray(rawObj.points) || rawObj.points.length < 2 || rawObj.points.length > MAX_SCENE3D_POINTS) {
            findings.push({ code: 'webstage.invalid_block', path: `${oPath}.points`, message: `Object points must contain 2..${MAX_SCENE3D_POINTS} Vec3 entries.` });
            return null;
          }
          const pts: Vec3[] = [];
          for (let pi = 0; pi < rawObj.points.length; pi += 1) {
            const pt = parseVec3(rawObj.points[pi], -100, 100);
            if (!pt) { findings.push({ code: 'webstage.invalid_block', path: `${oPath}.points[${pi}]`, message: 'Point must be [x,y,z].' }); return null; }
            pts.push(pt);
          }
          obj.points = pts;
        }
        if ((objKind === 'line' || objKind === 'arrow') && !obj.points) {
          findings.push({ code: 'webstage.invalid_block', path: `${oPath}.points`, message: `${objKind} object requires at least 2 points.` });
          return null;
        }
        if (rawObj.material !== undefined) {
          if (!isPlainObject(rawObj.material) || !checkAllowedKeys(rawObj.material, new Set(['color', 'emissive', 'emissiveIntensity', 'roughness', 'metalness', 'opacity', 'wireframe', 'textureSrc']), `${oPath}.material`, findings)) return null;
          const mat: Scene3DMaterialSpec = {};
          if (rawObj.material.color !== undefined) {
            const c = parseHex(rawObj.material.color);
            if (!c) { findings.push({ code: 'webstage.invalid_block', path: `${oPath}.material.color`, message: 'material.color must be #RRGGBB.' }); return null; }
            mat.color = c;
          }
          if (rawObj.material.emissive !== undefined) {
            const e = parseHex(rawObj.material.emissive);
            if (!e) { findings.push({ code: 'webstage.invalid_block', path: `${oPath}.material.emissive`, message: 'material.emissive must be #RRGGBB.' }); return null; }
            mat.emissive = e;
          }
          if (rawObj.material.emissiveIntensity !== undefined) {
            const ei = parseNum(rawObj.material.emissiveIntensity, 0, 2);
            if (ei === null) { findings.push({ code: 'webstage.invalid_block', path: `${oPath}.material.emissiveIntensity`, message: 'emissiveIntensity must be 0..2.' }); return null; }
            mat.emissiveIntensity = ei;
          }
          if (rawObj.material.roughness !== undefined) {
            const rg = parseNum(rawObj.material.roughness, 0, 1);
            if (rg === null) { findings.push({ code: 'webstage.invalid_block', path: `${oPath}.material.roughness`, message: 'roughness must be 0..1.' }); return null; }
            mat.roughness = rg;
          }
          if (rawObj.material.metalness !== undefined) {
            const mt = parseNum(rawObj.material.metalness, 0, 1);
            if (mt === null) { findings.push({ code: 'webstage.invalid_block', path: `${oPath}.material.metalness`, message: 'metalness must be 0..1.' }); return null; }
            mat.metalness = mt;
          }
          if (rawObj.material.opacity !== undefined) {
            const op = parseNum(rawObj.material.opacity, 0.05, 1);
            if (op === null) { findings.push({ code: 'webstage.invalid_block', path: `${oPath}.material.opacity`, message: 'opacity must be 0.05..1.' }); return null; }
            mat.opacity = op;
          }
          if (rawObj.material.wireframe !== undefined) {
            if (typeof rawObj.material.wireframe !== 'boolean') { findings.push({ code: 'webstage.invalid_block', path: `${oPath}.material.wireframe`, message: 'wireframe must be boolean.' }); return null; }
            mat.wireframe = rawObj.material.wireframe;
          }
          if (rawObj.material.textureSrc !== undefined) {
            const ts = typeof rawObj.material.textureSrc === 'string' ? rawObj.material.textureSrc : '';
            if (!isSafeWebImagePath(ts)) {
              findings.push({ code: 'webstage.media_unsafe_src', path: `${oPath}.material.textureSrc`, message: 'textureSrc must be a local raster image path.' });
              return null;
            }
            if (declaredMedia && !declaredMedia.has(ts)) {
              findings.push({ code: 'webstage.media_undeclared', path: `${oPath}.material.textureSrc`, message: `textureSrc "${ts}" is not declared in production.media.` });
              return null;
            }
            textureCount += 1;
            if (textureCount > MAX_SCENE3D_TEXTURES) {
              findings.push({ code: 'webstage.too_large', path: `${oPath}.material.textureSrc`, message: `scene-3d allows at most ${MAX_SCENE3D_TEXTURES} textures.` });
              return null;
            }
            mat.textureSrc = ts;
          }
          obj.material = mat;
        }
        if (rawObj.motion !== undefined) {
          if (!isPlainObject(rawObj.motion) || !checkAllowedKeys(rawObj.motion, new Set(['spin', 'orbit', 'bob']), `${oPath}.motion`, findings)) return null;
          const motion: Scene3DMotionSpec = {};
          if (rawObj.motion.spin !== undefined) {
            const sp = parseVec3(rawObj.motion.spin, -6, 6);
            if (!sp) { findings.push({ code: 'webstage.invalid_block', path: `${oPath}.motion.spin`, message: 'motion.spin must be [rx,ry,rz] in -6..6 rad/s.' }); return null; }
            motion.spin = sp;
          }
          if (rawObj.motion.orbit !== undefined) {
            if (!isPlainObject(rawObj.motion.orbit) || !checkAllowedKeys(rawObj.motion.orbit, new Set(['radius', 'speed', 'phase', 'tilt', 'center']), `${oPath}.motion.orbit`, findings)) return null;
            const radius = parseNum(rawObj.motion.orbit.radius, 0.1, 40);
            const speed = parseNum(rawObj.motion.orbit.speed, -4, 4);
            if (radius === null || speed === null) {
              findings.push({ code: 'webstage.invalid_block', path: `${oPath}.motion.orbit`, message: 'motion.orbit requires radius (0.1..40) and speed (-4..4).' });
              return null;
            }
            const phase = rawObj.motion.orbit.phase !== undefined ? parseNum(rawObj.motion.orbit.phase, -100, 100) : undefined;
            const tilt = rawObj.motion.orbit.tilt !== undefined ? parseNum(rawObj.motion.orbit.tilt, -1.6, 1.6) : undefined;
            const center = rawObj.motion.orbit.center !== undefined ? parseVec3(rawObj.motion.orbit.center, -50, 50) : undefined;
            if (phase === null || tilt === null || center === null) {
              findings.push({ code: 'webstage.invalid_block', path: `${oPath}.motion.orbit`, message: 'Invalid motion.orbit optional parameter.' });
              return null;
            }
            motion.orbit = {
              radius,
              speed,
              ...(phase !== undefined ? { phase } : {}),
              ...(tilt !== undefined ? { tilt } : {}),
              ...(center !== undefined ? { center } : {}),
            };
          }
          if (rawObj.motion.bob !== undefined) {
            if (!isPlainObject(rawObj.motion.bob) || !checkAllowedKeys(rawObj.motion.bob, new Set(['amplitude', 'speed', 'phase']), `${oPath}.motion.bob`, findings)) return null;
            const amplitude = parseNum(rawObj.motion.bob.amplitude, 0, 5);
            const speed = parseNum(rawObj.motion.bob.speed, 0, 6);
            if (amplitude === null || speed === null) {
              findings.push({ code: 'webstage.invalid_block', path: `${oPath}.motion.bob`, message: 'motion.bob requires amplitude (0..5) and speed (0..6).' });
              return null;
            }
            const phase = rawObj.motion.bob.phase !== undefined ? parseNum(rawObj.motion.bob.phase, -100, 100) : undefined;
            if (phase === null) { findings.push({ code: 'webstage.invalid_block', path: `${oPath}.motion.bob.phase`, message: 'Invalid motion.bob.phase.' }); return null; }
            motion.bob = { amplitude, speed, ...(phase !== undefined ? { phase } : {}) };
          }
          obj.motion = motion;
        }

        objMap.set(objId, obj);
        objects.push(obj);
      }

      // Validate parentId references, group target kind, cycles & max depth 4
      for (const obj of objects) {
        let depth = 0;
        let cur = obj.parentId;
        const visited = new Set([obj.id]);
        while (cur) {
          const parent = objMap.get(cur);
          if (!parent || parent.kind !== 'group') {
            findings.push({ code: 'webstage.invalid_block', path: `${pPath}.objects`, message: `Object "${obj.id}" references invalid or non-group parentId "${cur}".` });
            return null;
          }
          if (visited.has(cur)) {
            findings.push({ code: 'webstage.invalid_block', path: `${pPath}.objects`, message: `Cyclic parentId detected at "${cur}".` });
            return null;
          }
          visited.add(cur);
          depth += 1;
          if (depth > MAX_SCENE3D_GROUP_DEPTH) {
            findings.push({ code: 'webstage.invalid_block', path: `${pPath}.objects`, message: `Group nesting depth exceeds ${MAX_SCENE3D_GROUP_DEPTH}.` });
            return null;
          }
          cur = parent.parentId;
        }
      }

      return {
        id,
        kind: 'scene-3d',
        ...(region ? { region } : {}),
        props: {
          title,
          ...(caption.value ? { caption: caption.value } : {}),
          illustrative,
          ...(source.value ? { source: source.value } : {}),
          ...(aspectRatio ? { aspectRatio } : {}),
          ...(background ? { background } : {}),
          camera,
          ...(lights ? { lights } : {}),
          ...(axes ? { axes } : {}),
          ...(grid ? { grid } : {}),
          ...(animation ? { animation } : {}),
          ...(controls ? { controls } : {}),
          objects,
        },
      };
    }

    case 'living-scene': {
      if (!checkAllowedKeys(p, LIVING_SCENE_BLOCK_PROP_KEYS, pPath, findings)) return null;
      const parsed = validateLivingSceneBlockProps(p, pPath);
      if (!parsed.ok) {
        for (const finding of parsed.findings) {
          findings.push({
            code: finding.code as WebStageFindingCode,
            ...(finding.path ? { path: finding.path } : {}),
            message: finding.message,
          });
        }
        return null;
      }
      return {
        id,
        kind: 'living-scene',
        ...(region ? { region } : {}),
        props: parsed.props,
      };
    }

    case 'custom-code': {
      // Custom-code props have their own closed allowlist: html/css/js are
      // explicitly scoped ONLY to this isolated sandboxed block kind, while
      // director-private fields and raw handler fields remain forbidden.
      const allowedCustomKeys = new Set([
        'title',
        'description',
        'html',
        'css',
        'js',
        'libraries',
        'height',
        'data',
        'illustrative',
        'caption',
      ]);
      const customForbidden = new Set([
        'rawhtml',
        'innerhtml',
        'outerhtml',
        'dangerouslysetinnerhtml',
        'script',
        'scripts',
        'javascript',
        'style',
        'styles',
        'notes',
        'briefing',
        'directornotes',
      ]);
      for (const key of Object.keys(p)) {
        const lower = key.toLowerCase();
        if (customForbidden.has(lower) || lower.startsWith('on')) {
          findings.push({
            code: 'webstage.forbidden_field',
            path: `${pPath}.${key}`,
            message: `Field "${key}" is forbidden in custom-code props.`,
          });
          return null;
        }
        if (!allowedCustomKeys.has(key)) {
          findings.push({
            code: 'webstage.custom_code_invalid',
            path: `${pPath}.${key}`,
            message: `Unknown field "${key}" in custom-code props.`,
          });
          return null;
        }
      }

      const title = cleanText(p.title, 120);
      const description = optionalText(p.description, 240);
      const caption = optionalText(p.caption, 180);
      if (!title || !description.ok || !caption.ok) {
        findings.push({
          code: 'webstage.custom_code_invalid',
          path: pPath,
          message: 'custom-code requires a non-empty title (<=120 chars) and bounded description/caption.',
        });
        return null;
      }

      const parseCode = (
        rawCode: unknown,
        field: 'html' | 'css' | 'js',
        maxBytes: number,
      ): { ok: true; value?: string; bytes: number } | { ok: false } => {
        if (rawCode === undefined) return { ok: true, bytes: 0 };
        if (typeof rawCode !== 'string' || rawCode.includes('\0')) {
          findings.push({
            code: 'webstage.custom_code_invalid',
            path: `${pPath}.${field}`,
            message: `custom-code.${field} must be a UTF-8 string without null bytes.`,
          });
          return { ok: false };
        }
        const bytes = Buffer.byteLength(rawCode, 'utf8');
        if (bytes > maxBytes) {
          findings.push({
            code: 'webstage.too_large',
            path: `${pPath}.${field}`,
            message: `custom-code.${field} exceeds ${maxBytes} byte limit.`,
          });
          return { ok: false };
        }
        if (field === 'js' && /<\/script/i.test(rawCode)) {
          findings.push({
            code: 'webstage.custom_code_invalid',
            path: `${pPath}.js`,
            message: 'custom-code.js must not contain a closing </script sequence.',
          });
          return { ok: false };
        }
        if (field === 'css' && /<\/style/i.test(rawCode)) {
          findings.push({
            code: 'webstage.custom_code_invalid',
            path: `${pPath}.css`,
            message: 'custom-code.css must not contain a closing </style sequence.',
          });
          return { ok: false };
        }
        return rawCode.trim().length > 0 ? { ok: true, value: rawCode, bytes } : { ok: true, bytes: 0 };
      };

      const htmlRes = parseCode(p.html, 'html', MAX_CUSTOM_CODE_HTML_BYTES);
      const cssRes = parseCode(p.css, 'css', MAX_CUSTOM_CODE_CSS_BYTES);
      const jsRes = parseCode(p.js, 'js', MAX_CUSTOM_CODE_JS_BYTES);
      if (!htmlRes.ok || !cssRes.ok || !jsRes.ok) return null;
      if (!htmlRes.value && !jsRes.value) {
        findings.push({
          code: 'webstage.custom_code_invalid',
          path: pPath,
          message: 'custom-code must provide non-empty html or js.',
        });
        return null;
      }
      if (htmlRes.bytes + cssRes.bytes + jsRes.bytes > MAX_CUSTOM_CODE_TOTAL_BYTES) {
        findings.push({
          code: 'webstage.too_large',
          path: pPath,
          message: `custom-code combined html+css+js exceeds ${MAX_CUSTOM_CODE_TOTAL_BYTES} byte limit.`,
        });
        return null;
      }

      let libraries: WebStageSandboxLibrary[] | undefined;
      if (p.libraries !== undefined) {
        if (!Array.isArray(p.libraries) || p.libraries.length > 4) {
          findings.push({
            code: 'webstage.custom_code_invalid',
            path: `${pPath}.libraries`,
            message: 'custom-code.libraries must be an array of at most 4 vetted library IDs.',
          });
          return null;
        }
        const seenLibs = new Set<WebStageSandboxLibrary>();
        for (let i = 0; i < p.libraries.length; i += 1) {
          const lib = p.libraries[i];
          if (typeof lib !== 'string' || !(WEB_STAGE_SANDBOX_LIBRARIES as readonly string[]).includes(lib)) {
            findings.push({
              code: 'webstage.custom_code_invalid',
              path: `${pPath}.libraries[${i}]`,
              message: `Unknown or unvetted sandbox library "${String(lib)}". Allowed: ${WEB_STAGE_SANDBOX_LIBRARIES.join(', ')}.`,
            });
            return null;
          }
          seenLibs.add(lib as WebStageSandboxLibrary);
        }
        libraries = [...seenLibs];
      }

      let height: number | undefined;
      if (p.height !== undefined) {
        if (
          typeof p.height !== 'number' ||
          !Number.isInteger(p.height) ||
          p.height < MIN_CUSTOM_CODE_HEIGHT ||
          p.height > MAX_CUSTOM_CODE_HEIGHT
        ) {
          findings.push({
            code: 'webstage.custom_code_invalid',
            path: `${pPath}.height`,
            message: `custom-code.height must be an integer between ${MIN_CUSTOM_CODE_HEIGHT} and ${MAX_CUSTOM_CODE_HEIGHT}.`,
          });
          return null;
        }
        height = p.height;
      }

      let data: Record<string, unknown> | undefined;
      if (p.data !== undefined) {
        if (!isPlainObject(p.data)) {
          findings.push({
            code: 'webstage.custom_code_invalid',
            path: `${pPath}.data`,
            message: 'custom-code.data must be a plain JSON object.',
          });
          return null;
        }
        let dataBytes = 0;
        try {
          dataBytes = Buffer.byteLength(JSON.stringify(p.data), 'utf8');
        } catch {
          findings.push({
            code: 'webstage.custom_code_invalid',
            path: `${pPath}.data`,
            message: 'custom-code.data must be JSON-serializable.',
          });
          return null;
        }
        if (dataBytes > MAX_CUSTOM_CODE_DATA_BYTES) {
          findings.push({
            code: 'webstage.too_large',
            path: `${pPath}.data`,
            message: `custom-code.data exceeds ${MAX_CUSTOM_CODE_DATA_BYTES} byte limit.`,
          });
          return null;
        }
        if (!validateCustomCodeData(p.data, `${pPath}.data`, 0, findings)) return null;
        data = structuredClone(p.data);
      }

      if (p.illustrative !== undefined && typeof p.illustrative !== 'boolean') {
        findings.push({
          code: 'webstage.custom_code_invalid',
          path: `${pPath}.illustrative`,
          message: 'custom-code.illustrative must be a boolean.',
        });
        return null;
      }

      return {
        id,
        kind: 'custom-code',
        ...(region ? { region } : {}),
        props: {
          title,
          ...(description.value ? { description: description.value } : {}),
          ...(htmlRes.value !== undefined ? { html: htmlRes.value } : {}),
          ...(cssRes.value !== undefined ? { css: cssRes.value } : {}),
          ...(jsRes.value !== undefined ? { js: jsRes.value } : {}),
          ...(libraries && libraries.length > 0 ? { libraries } : {}),
          ...(height !== undefined ? { height } : {}),
          ...(data !== undefined ? { data } : {}),
          ...(typeof p.illustrative === 'boolean' ? { illustrative: p.illustrative } : {}),
          ...(caption.value ? { caption: caption.value } : {}),
        },
      };
    }
  }
}

export function collectBlockMediaPaths(blocks: readonly WebStageBlock[]): string[] {
  const paths = new Set<string>();
  for (const block of blocks) {
    if (block.kind === 'media') {
      paths.add(block.props.src);
      if (block.props.poster) paths.add(block.props.poster);
    } else if (block.kind === 'cards') {
      for (const item of block.props.items) {
        if (item.mediaSrc) paths.add(item.mediaSrc);
      }
    } else if (block.kind === 'scene-3d') {
      for (const obj of block.props.objects) {
        if (obj.material?.textureSrc) paths.add(obj.material.textureSrc);
      }
    }
  }
  return [...paths];
}
