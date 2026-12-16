// StageMind Live Web Stage — Slice 1 (#45 / Epic #44).
//
// Versioned page/block contract, strict declarative validation, scope fencing,
// and atomic transaction controller for opt-in HTML presentations.
//
// Trust boundaries for Slice 1:
//   - Declarative typed blocks ONLY. Arbitrary HTML, CSS, JavaScript, iframes,
//     inline event handlers, remote URLs, data: URLs and SVG-as-image assets
//     are rejected at validation time (fail-closed).
//   - No speaker notes, briefings, directorNotes or pending drafts exist on
//     this contract. The audience snapshot is structurally safe.
//   - Single source of truth: StageState (server/stage.ts) still owns STOP,
//     blackout, Private, mute, mode and scene progression. Web Stage syncs with
//     stage transitions and refuses all mutations while STOP is latched.
//   - Feature flag default OFF (WEB_STAGE_ENABLED). Legacy decks, productions,
//     SVG visuals and Live Sketch remain completely untouched.

import { createHash } from 'node:crypto';
import { extname } from 'node:path';

export const WEB_STAGE_SCHEMA_VERSION = 1 as const;

export const WEB_STAGE_LAYOUTS = [
  'hero-landing',
  'split-feature',
  'editorial-grid',
  'focus-stage',
  'stack',
] as const;
export type WebStageLayoutRole = (typeof WEB_STAGE_LAYOUTS)[number];

export const WEB_STAGE_THEMES = [
  'midnight-prism',
  'editorial-ink',
  'aurora-studio',
  'high-contrast',
] as const;
export type WebStageThemeRole = (typeof WEB_STAGE_THEMES)[number];

export const WEB_STAGE_ACCENTS = ['cyan', 'violet', 'amber', 'emerald', 'rose'] as const;
export type WebStageAccentRole = (typeof WEB_STAGE_ACCENTS)[number];

export const WEB_STAGE_DENSITIES = ['comfortable', 'compact', 'spacious'] as const;
export type WebStageDensityRole = (typeof WEB_STAGE_DENSITIES)[number];

export const WEB_STAGE_REGIONS = ['main', 'header', 'aside', 'footer'] as const;
export type WebStageRegion = (typeof WEB_STAGE_REGIONS)[number];

export const WEB_STAGE_BLOCK_KINDS = [
  'hero',
  'heading',
  'text',
  'bullets',
  'callout',
  'metrics',
  'media',
] as const;
export type WebStageBlockKind = (typeof WEB_STAGE_BLOCK_KINDS)[number];

/** Explicitly disallowed kinds in Slice 1 — fail-closed with a named finding. */
export const FORBIDDEN_BLOCK_KINDS = [
  'html',
  'raw-html',
  'raw',
  'script',
  'iframe',
  'custom',
  'custom-code',
  'embed',
  'svg-raw',
] as const;

/** Safe raster image extensions allowed for local media blocks in Slice 1. */
export const ALLOWED_WEB_MEDIA_EXTENSIONS = [
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.avif',
] as const;

export const MAX_WEB_PAGES = 24;
export const MAX_BLOCKS_PER_PAGE = 24;
export const MAX_WEB_STAGE_BYTES = 192 * 1024;
export const MAX_TX_OPS = 20;
export const MAX_TX_HISTORY = 200;

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const TX_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,100}$/;

const FORBIDDEN_KEYS = new Set([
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

export interface WebStageScope {
  productionId: string;
  productionRevision: number;
  activationEpoch: number;
  sessionGeneration: number;
}

export interface WebStagePublicScope {
  productionKey: string;
  productionRevision: number;
  activationEpoch: number;
  sessionGeneration: number;
}

export interface WebStageSafety {
  stopped: boolean;
  muted: boolean;
  mode: string;
}

export interface WebStageThemeSpec {
  preset: WebStageThemeRole;
  accent?: WebStageAccentRole;
  density?: WebStageDensityRole;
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
  align?: 'left' | 'center';
}

export interface TextBlockProps {
  heading?: string;
  body: string;
  emphasis?: 'normal' | 'lead' | 'muted';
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
  src: string;
  alt: string;
  caption?: string;
  fit?: 'contain' | 'cover';
  aspect?: '16:9' | '4:3' | '1:1' | 'auto';
  credit?: string;
}

export type WebStageBlock =
  | { id: string; kind: 'hero'; region?: WebStageRegion; props: HeroBlockProps }
  | { id: string; kind: 'heading'; region?: WebStageRegion; props: HeadingBlockProps }
  | { id: string; kind: 'text'; region?: WebStageRegion; props: TextBlockProps }
  | { id: string; kind: 'bullets'; region?: WebStageRegion; props: BulletsBlockProps }
  | { id: string; kind: 'callout'; region?: WebStageRegion; props: CalloutBlockProps }
  | { id: string; kind: 'metrics'; region?: WebStageRegion; props: MetricsBlockProps }
  | { id: string; kind: 'media'; region?: WebStageRegion; props: MediaBlockProps };

export interface WebStagePage {
  id: string;
  sceneId?: string;
  title: string;
  subtitle?: string;
  eyebrow?: string;
  layout: WebStageLayoutRole;
  theme?: WebStageThemeSpec;
  blocks: WebStageBlock[];
}

export interface WebStageDocument {
  version: typeof WEB_STAGE_SCHEMA_VERSION;
  theme: WebStageThemeSpec;
  initialPageId: string;
  pages: WebStagePage[];
}

export type WebStageFindingCode =
  | 'webstage.invalid'
  | 'webstage.unsupported_version'
  | 'webstage.too_large'
  | 'webstage.forbidden_field'
  | 'webstage.invalid_theme'
  | 'webstage.invalid_pages'
  | 'webstage.duplicate_page_id'
  | 'webstage.unknown_initial_page'
  | 'webstage.unknown_scene'
  | 'webstage.duplicate_scene_binding'
  | 'webstage.invalid_layout'
  | 'webstage.invalid_block'
  | 'webstage.duplicate_block_id'
  | 'webstage.block_kind_forbidden'
  | 'webstage.block_kind_unknown'
  | 'webstage.media_unsafe_src'
  | 'webstage.media_undeclared'
  | 'webstage.metrics_missing_source';

export interface WebStageFinding {
  code: WebStageFindingCode;
  message: string;
  path?: string;
}

export type WebStageValidationResult =
  | { ok: true; document: WebStageDocument; findings: [] }
  | { ok: false; findings: WebStageFinding[] };

export type WebStageOp =
  | { op: 'navigate'; pageId: string }
  | { op: 'add-block'; pageId: string; block: WebStageBlock; index?: number }
  | { op: 'update-block'; pageId: string; blockId: string; props: Record<string, unknown>; region?: WebStageRegion }
  | { op: 'remove-block'; pageId: string; blockId: string }
  | { op: 'reorder-block'; pageId: string; blockId: string; toIndex: number }
  | { op: 'set-theme'; pageId?: string; theme: WebStageThemeSpec };

export interface WebStageTransaction {
  transactionId: string;
  baseRevision: number;
  scope: WebStageScope;
  ops: WebStageOp[];
}

export type WebStageErrorCode =
  | 'disabled'
  | 'inactive'
  | 'stopped'
  | 'stale_scope'
  | 'stale_revision'
  | 'duplicate_transaction'
  | 'invalid_transaction'
  | 'unknown_page'
  | 'unknown_block'
  | 'validation_failed';

export interface WebStagePublicSnapshot {
  enabled: boolean;
  active: boolean;
  schemaVersion: typeof WEB_STAGE_SCHEMA_VERSION;
  webRevision: number;
  seq: number;
  scope: WebStagePublicScope;
  activePageId: string | null;
  pageCount: number;
  pageOrder: Array<{ id: string; title: string; eyebrow?: string; sceneId?: string }>;
  document: WebStageDocument | null;
  activePage: WebStagePage | null;
  transactionId?: string;
  reason?: 'activate' | 'deactivate' | 'navigate' | 'stage-sync' | 'transaction' | 'snapshot';
}

export interface WebStageEventPayload extends WebStagePublicSnapshot {}

export interface WebStageDirectorState {
  enabled: boolean;
  active: boolean;
  webRevision: number;
  seq: number;
  scope: WebStageScope;
  activePageId: string | null;
  lastGoodRevision: number;
  pages: Array<{ id: string; title: string; layout: WebStageLayoutRole; sceneId?: string; blockCount: number }>;
  document: WebStageDocument | null;
}

export type WebStageMutationResult =
  | {
      ok: true;
      changed: boolean;
      webRevision: number;
      seq: number;
      activePageId: string | null;
      snapshot: WebStagePublicSnapshot;
    }
  | {
      ok: false;
      code: WebStageErrorCode;
      error: string;
      findings?: WebStageFinding[];
      webRevision: number;
      seq: number;
      activePageId: string | null;
    };

export interface WebStageController {
  enabled(): boolean;
  active(): boolean;
  scope(): WebStageScope;
  publicState(): WebStagePublicSnapshot;
  directorState(): WebStageDirectorState;
  isDeclaredMedia(relPath: string): boolean;
  loadProduction(options: {
    scope: WebStageScope;
    document: WebStageDocument | null;
    declaredMedia?: readonly string[];
    activeSceneId?: string;
  }): WebStagePublicSnapshot;
  setSessionGeneration(generation: number): void;
  syncFromStage(stage: { sceneId?: string; stopped: boolean; mode: string }): boolean;
  navigate(pageId: string, safety: WebStageSafety): WebStageMutationResult;
  applyTransaction(tx: unknown, safety: WebStageSafety): WebStageMutationResult;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanText(value: unknown, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\r\n/g, '\n').trim();
  if (trimmed.length === 0 || trimmed.length > maxLen) return null;
  if (trimmed.includes('\0')) return null;
  return trimmed;
}

function optionalText(value: unknown, maxLen: number): { ok: true; value?: string } | { ok: false } {
  if (value === undefined) return { ok: true };
  if (typeof value !== 'string') return { ok: false };
  const trimmed = value.replace(/\r\n/g, '\n').trim();
  if (trimmed.includes('\0') || trimmed.length > maxLen) return { ok: false };
  return trimmed.length > 0 ? { ok: true, value: trimmed } : { ok: true };
}

function checkAllowedKeys(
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

export function publicWebStageScope(scope: WebStageScope): WebStagePublicScope {
  return {
    productionKey: createHash('sha256').update(scope.productionId).digest('hex').slice(0, 16),
    productionRevision: scope.productionRevision,
    activationEpoch: scope.activationEpoch,
    sessionGeneration: scope.sessionGeneration,
  };
}

/**
 * Safe local raster media path for Slice 1.
 * Rejects remote URLs, data:/javascript: schemes, path traversal, absolute
 * paths, backslashes and non-raster extensions (including .svg/.html/.js).
 */
export function isSafeWebMediaPath(file: string): boolean {
  if (typeof file !== 'string' || file.length === 0 || file.length > 200) return false;
  if (file.includes('\0') || file.includes('\\') || file.includes('?') || file.includes('#')) return false;
  if (file.startsWith('/') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(file)) return false;
  const parts = file.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return false;
  const ext = extname(file).toLowerCase();
  return (ALLOWED_WEB_MEDIA_EXTENSIONS as readonly string[]).includes(ext);
}

function validateTheme(
  raw: unknown,
  path: string,
  findings: WebStageFinding[],
): WebStageThemeSpec | null {
  if (!isPlainObject(raw)) {
    findings.push({ code: 'webstage.invalid_theme', path, message: 'theme must be an object.' });
    return null;
  }
  if (!checkAllowedKeys(raw, new Set(['preset', 'accent', 'density']), path, findings)) return null;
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
      findings.push({
        code: 'webstage.invalid_theme',
        path: `${path}.accent`,
        message: `theme.accent must be one of: ${WEB_STAGE_ACCENTS.join(', ')}.`,
      });
      return null;
    }
    spec.accent = raw.accent as WebStageAccentRole;
  }
  if (raw.density !== undefined) {
    if (typeof raw.density !== 'string' || !(WEB_STAGE_DENSITIES as readonly string[]).includes(raw.density)) {
      findings.push({
        code: 'webstage.invalid_theme',
        path: `${path}.density`,
        message: `theme.density must be one of: ${WEB_STAGE_DENSITIES.join(', ')}.`,
      });
      return null;
    }
    spec.density = raw.density as WebStageDensityRole;
  }
  return spec;
}

function validateBlock(
  raw: unknown,
  path: string,
  findings: WebStageFinding[],
  declaredMedia?: ReadonlySet<string>,
): WebStageBlock | null {
  if (!isPlainObject(raw)) {
    findings.push({ code: 'webstage.invalid_block', path, message: 'Block must be an object.' });
    return null;
  }
  if (!checkAllowedKeys(raw, new Set(['id', 'kind', 'region', 'props']), path, findings)) return null;

  const id = typeof raw.id === 'string' ? raw.id : '';
  if (!ID_PATTERN.test(id)) {
    findings.push({
      code: 'webstage.invalid_block',
      path: `${path}.id`,
      message: `Block id must match ${ID_PATTERN.source}.`,
    });
    return null;
  }

  const kind = typeof raw.kind === 'string' ? raw.kind : '';
  if ((FORBIDDEN_BLOCK_KINDS as readonly string[]).includes(kind.toLowerCase())) {
    findings.push({
      code: 'webstage.block_kind_forbidden',
      path: `${path}.kind`,
      message: `Block kind "${kind}" is forbidden in Web Stage v1 (no arbitrary HTML/JS/iframe).`,
    });
    return null;
  }
  if (!(WEB_STAGE_BLOCK_KINDS as readonly string[]).includes(kind)) {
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
      findings.push({
        code: 'webstage.invalid_block',
        path: `${path}.region`,
        message: `Block region must be one of: ${WEB_STAGE_REGIONS.join(', ')}.`,
      });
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

  switch (kind as WebStageBlockKind) {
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
      const props: HeroBlockProps = {
        headline,
        ...(eyebrow.value ? { eyebrow: eyebrow.value } : {}),
        ...(lead.value ? { lead: lead.value } : {}),
        ...(badge.value ? { badge: badge.value } : {}),
        ...(highlights && highlights.length > 0 ? { highlights } : {}),
        ...(align ? { align } : {}),
      };
      return { id, kind: 'hero', ...(region ? { region } : {}), props };
    }

    case 'heading': {
      if (!checkAllowedKeys(p, new Set(['text', 'level', 'eyebrow', 'align']), pPath, findings)) return null;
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
      if (!eyebrow.ok) {
        findings.push({ code: 'webstage.invalid_block', path: `${pPath}.eyebrow`, message: 'heading.eyebrow is invalid.' });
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
        props: {
          body,
          ...(heading.value ? { heading: heading.value } : {}),
          ...(emphasis ? { emphasis } : {}),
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
        items.push({
          title,
          ...(detail.value ? { detail: detail.value } : {}),
          ...(tag.value ? { tag: tag.value } : {}),
        });
      }
      return {
        id,
        kind: 'bullets',
        ...(region ? { region } : {}),
        props: {
          ...(heading.value ? { heading: heading.value } : {}),
          items,
          ...(variant ? { variant } : {}),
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
        props: {
          title,
          body,
          ...(label.value ? { label: label.value } : {}),
          ...(tone ? { tone } : {}),
        },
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
        items.push({
          label,
          value,
          ...(caption.value ? { caption: caption.value } : {}),
          ...(tone ? { tone } : {}),
        });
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
      if (!checkAllowedKeys(p, new Set(['src', 'alt', 'caption', 'fit', 'aspect', 'credit']), pPath, findings)) return null;
      const src = typeof p.src === 'string' ? p.src.trim() : '';
      if (!isSafeWebMediaPath(src)) {
        findings.push({
          code: 'webstage.media_unsafe_src',
          path: `${pPath}.src`,
          message: `media.src "${src}" must be a local manifest-relative raster image (${ALLOWED_WEB_MEDIA_EXTENSIONS.join(', ')}) with no URL scheme or traversal.`,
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
      return {
        id,
        kind: 'media',
        ...(region ? { region } : {}),
        props: {
          src,
          alt,
          ...(caption.value ? { caption: caption.value } : {}),
          ...(fit ? { fit } : {}),
          ...(aspect ? { aspect } : {}),
          ...(credit.value ? { credit: credit.value } : {}),
        },
      };
    }
  }
}

export function collectWebStageMediaPaths(document: WebStageDocument): string[] {
  const paths = new Set<string>();
  for (const page of document.pages) {
    for (const block of page.blocks) {
      if (block.kind === 'media') paths.add(block.props.src);
    }
  }
  return [...paths];
}

export function validateWebStageDocument(
  payload: unknown,
  options: { sceneIds?: ReadonlySet<string>; declaredMedia?: ReadonlySet<string> } = {},
): WebStageValidationResult {
  const findings: WebStageFinding[] = [];
  if (!isPlainObject(payload)) {
    return { ok: false, findings: [{ code: 'webstage.invalid', message: 'webStage must be a JSON object.' }] };
  }

  let serializedBytes = 0;
  try {
    serializedBytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');
  } catch {
    return { ok: false, findings: [{ code: 'webstage.invalid', message: 'webStage is not serializable JSON.' }] };
  }
  if (serializedBytes > MAX_WEB_STAGE_BYTES) {
    return {
      ok: false,
      findings: [{ code: 'webstage.too_large', message: `webStage exceeds ${MAX_WEB_STAGE_BYTES} byte limit.` }],
    };
  }

  checkAllowedKeys(payload, new Set(['version', 'theme', 'initialPageId', 'pages']), 'webStage', findings);

  if (payload.version !== WEB_STAGE_SCHEMA_VERSION) {
    findings.push({
      code: 'webstage.unsupported_version',
      path: 'webStage.version',
      message: `webStage.version must be ${WEB_STAGE_SCHEMA_VERSION}.`,
    });
  }

  const theme: WebStageThemeSpec =
    payload.theme === undefined
      ? { preset: 'midnight-prism', accent: 'cyan', density: 'comfortable' }
      : (validateTheme(payload.theme, 'webStage.theme', findings) ?? { preset: 'midnight-prism' });

  const pages: WebStagePage[] = [];
  const seenPageIds = new Set<string>();
  const seenBlockIds = new Set<string>();
  const seenSceneBindings = new Set<string>();

  if (!Array.isArray(payload.pages) || payload.pages.length === 0 || payload.pages.length > MAX_WEB_PAGES) {
    findings.push({
      code: 'webstage.invalid_pages',
      path: 'webStage.pages',
      message: `webStage.pages must be an array of 1..${MAX_WEB_PAGES} pages.`,
    });
  } else {
    for (let pIndex = 0; pIndex < payload.pages.length; pIndex += 1) {
      const entry = payload.pages[pIndex];
      const pagePath = `webStage.pages[${pIndex}]`;
      if (!isPlainObject(entry)) {
        findings.push({ code: 'webstage.invalid_pages', path: pagePath, message: 'Each page must be an object.' });
        continue;
      }
      checkAllowedKeys(
        entry,
        new Set(['id', 'sceneId', 'title', 'subtitle', 'eyebrow', 'layout', 'theme', 'blocks']),
        pagePath,
        findings,
      );

      const pageId = typeof entry.id === 'string' ? entry.id : '';
      if (!ID_PATTERN.test(pageId)) {
        findings.push({
          code: 'webstage.invalid_pages',
          path: `${pagePath}.id`,
          message: `Page id must match ${ID_PATTERN.source}.`,
        });
        continue;
      }
      if (seenPageIds.has(pageId)) {
        findings.push({
          code: 'webstage.duplicate_page_id',
          path: `${pagePath}.id`,
          message: `Page id "${pageId}" is declared more than once.`,
        });
        continue;
      }
      seenPageIds.add(pageId);

      let sceneId: string | undefined;
      if (entry.sceneId !== undefined) {
        if (typeof entry.sceneId !== 'string' || !ID_PATTERN.test(entry.sceneId)) {
          findings.push({
            code: 'webstage.unknown_scene',
            path: `${pagePath}.sceneId`,
            message: `Page "${pageId}" sceneId must be a valid scene identifier.`,
          });
          continue;
        }
        if (options.sceneIds && !options.sceneIds.has(entry.sceneId)) {
          findings.push({
            code: 'webstage.unknown_scene',
            path: `${pagePath}.sceneId`,
            message: `Page "${pageId}" binds to unknown scene "${entry.sceneId}".`,
          });
          continue;
        }
        if (seenSceneBindings.has(entry.sceneId)) {
          findings.push({
            code: 'webstage.duplicate_scene_binding',
            path: `${pagePath}.sceneId`,
            message: `Scene "${entry.sceneId}" is bound to more than one Web Stage page.`,
          });
          continue;
        }
        seenSceneBindings.add(entry.sceneId);
        sceneId = entry.sceneId;
      }

      const title = cleanText(entry.title, 140);
      const subtitle = optionalText(entry.subtitle, 240);
      const eyebrow = optionalText(entry.eyebrow, 80);
      if (!title || !subtitle.ok || !eyebrow.ok) {
        findings.push({
          code: 'webstage.invalid_pages',
          path: pagePath,
          message: `Page "${pageId}" needs a non-empty title and valid optional subtitle/eyebrow.`,
        });
        continue;
      }

      const layout = typeof entry.layout === 'string' ? entry.layout : 'stack';
      if (!(WEB_STAGE_LAYOUTS as readonly string[]).includes(layout)) {
        findings.push({
          code: 'webstage.invalid_layout',
          path: `${pagePath}.layout`,
          message: `Page "${pageId}" layout "${layout}" must be one of: ${WEB_STAGE_LAYOUTS.join(', ')}.`,
        });
        continue;
      }

      let pageTheme: WebStageThemeSpec | undefined;
      if (entry.theme !== undefined) {
        const parsedTheme = validateTheme(entry.theme, `${pagePath}.theme`, findings);
        if (parsedTheme) pageTheme = parsedTheme;
      }

      const blocks: WebStageBlock[] = [];
      if (!Array.isArray(entry.blocks) || entry.blocks.length === 0 || entry.blocks.length > MAX_BLOCKS_PER_PAGE) {
        findings.push({
          code: 'webstage.invalid_block',
          path: `${pagePath}.blocks`,
          message: `Page "${pageId}" must have 1..${MAX_BLOCKS_PER_PAGE} blocks.`,
        });
        continue;
      }

      for (let bIndex = 0; bIndex < entry.blocks.length; bIndex += 1) {
        const block = validateBlock(entry.blocks[bIndex], `${pagePath}.blocks[${bIndex}]`, findings, options.declaredMedia);
        if (!block) continue;
        if (seenBlockIds.has(block.id)) {
          findings.push({
            code: 'webstage.duplicate_block_id',
            path: `${pagePath}.blocks[${bIndex}].id`,
            message: `Block id "${block.id}" must be unique across the Web Stage document.`,
          });
          continue;
        }
        seenBlockIds.add(block.id);
        blocks.push(block);
      }

      pages.push({
        id: pageId,
        ...(sceneId ? { sceneId } : {}),
        title,
        ...(subtitle.value ? { subtitle: subtitle.value } : {}),
        ...(eyebrow.value ? { eyebrow: eyebrow.value } : {}),
        layout: layout as WebStageLayoutRole,
        ...(pageTheme ? { theme: pageTheme } : {}),
        blocks,
      });
    }
  }

  let initialPageId = pages[0]?.id ?? '';
  if (payload.initialPageId !== undefined) {
    if (typeof payload.initialPageId !== 'string' || !seenPageIds.has(payload.initialPageId)) {
      findings.push({
        code: 'webstage.unknown_initial_page',
        path: 'webStage.initialPageId',
        message: `initialPageId "${String(payload.initialPageId)}" does not match any declared page.`,
      });
    } else {
      initialPageId = payload.initialPageId;
    }
  }

  if (findings.length > 0 || pages.length === 0) {
    return { ok: false, findings };
  }

  return {
    ok: true,
    findings: [],
    document: {
      version: WEB_STAGE_SCHEMA_VERSION,
      theme,
      initialPageId,
      pages,
    },
  };
}

function sameScope(a: WebStageScope, b: WebStageScope): boolean {
  return (
    a.productionId === b.productionId &&
    a.productionRevision === b.productionRevision &&
    a.activationEpoch === b.activationEpoch &&
    a.sessionGeneration === b.sessionGeneration
  );
}

function parseTransaction(raw: unknown): { ok: true; tx: WebStageTransaction } | { ok: false; error: string } {
  if (!isPlainObject(raw)) return { ok: false, error: 'Transaction must be a JSON object.' };
  const transactionId = typeof raw.transactionId === 'string' ? raw.transactionId.trim() : '';
  if (!TX_ID_PATTERN.test(transactionId)) {
    return { ok: false, error: 'transactionId must match [A-Za-z0-9_.:-]{1,100}.' };
  }
  if (typeof raw.baseRevision !== 'number' || !Number.isInteger(raw.baseRevision) || raw.baseRevision < 0) {
    return { ok: false, error: 'baseRevision must be a non-negative integer.' };
  }
  if (!isPlainObject(raw.scope)) return { ok: false, error: 'scope is required.' };
  const s = raw.scope;
  if (
    typeof s.productionId !== 'string' ||
    s.productionId.length === 0 ||
    typeof s.productionRevision !== 'number' ||
    !Number.isInteger(s.productionRevision) ||
    typeof s.activationEpoch !== 'number' ||
    !Number.isInteger(s.activationEpoch) ||
    typeof s.sessionGeneration !== 'number' ||
    !Number.isInteger(s.sessionGeneration)
  ) {
    return { ok: false, error: 'scope must include valid productionId, productionRevision, activationEpoch and sessionGeneration.' };
  }
  if (!Array.isArray(raw.ops) || raw.ops.length === 0 || raw.ops.length > MAX_TX_OPS) {
    return { ok: false, error: `ops must be an array of 1..${MAX_TX_OPS} operations.` };
  }
  const ops: WebStageOp[] = [];
  for (let i = 0; i < raw.ops.length; i += 1) {
    const entry = raw.ops[i];
    if (!isPlainObject(entry) || typeof entry.op !== 'string') {
      return { ok: false, error: `ops[${i}] must be an object with an "op" verb.` };
    }
    switch (entry.op) {
      case 'navigate':
        if (typeof entry.pageId !== 'string' || !ID_PATTERN.test(entry.pageId)) {
          return { ok: false, error: `ops[${i}].pageId must be a valid page id.` };
        }
        ops.push({ op: 'navigate', pageId: entry.pageId });
        break;
      case 'add-block':
        if (typeof entry.pageId !== 'string' || !ID_PATTERN.test(entry.pageId)) {
          return { ok: false, error: `ops[${i}].pageId must be a valid page id.` };
        }
        if (!isPlainObject(entry.block)) {
          return { ok: false, error: `ops[${i}].block must be an object.` };
        }
        if (entry.index !== undefined && (!Number.isInteger(entry.index) || (entry.index as number) < 0)) {
          return { ok: false, error: `ops[${i}].index must be a non-negative integer.` };
        }
        ops.push({
          op: 'add-block',
          pageId: entry.pageId,
          block: entry.block as unknown as WebStageBlock,
          ...(typeof entry.index === 'number' ? { index: entry.index } : {}),
        });
        break;
      case 'update-block':
        if (typeof entry.pageId !== 'string' || !ID_PATTERN.test(entry.pageId)) {
          return { ok: false, error: `ops[${i}].pageId must be a valid page id.` };
        }
        if (typeof entry.blockId !== 'string' || !ID_PATTERN.test(entry.blockId)) {
          return { ok: false, error: `ops[${i}].blockId must be a valid block id.` };
        }
        if (!isPlainObject(entry.props)) {
          return { ok: false, error: `ops[${i}].props must be an object.` };
        }
        if (
          entry.region !== undefined &&
          (typeof entry.region !== 'string' || !(WEB_STAGE_REGIONS as readonly string[]).includes(entry.region))
        ) {
          return { ok: false, error: `ops[${i}].region is invalid.` };
        }
        ops.push({
          op: 'update-block',
          pageId: entry.pageId,
          blockId: entry.blockId,
          props: entry.props,
          ...(typeof entry.region === 'string' ? { region: entry.region as WebStageRegion } : {}),
        });
        break;
      case 'remove-block':
        if (typeof entry.pageId !== 'string' || !ID_PATTERN.test(entry.pageId)) {
          return { ok: false, error: `ops[${i}].pageId must be a valid page id.` };
        }
        if (typeof entry.blockId !== 'string' || !ID_PATTERN.test(entry.blockId)) {
          return { ok: false, error: `ops[${i}].blockId must be a valid block id.` };
        }
        ops.push({ op: 'remove-block', pageId: entry.pageId, blockId: entry.blockId });
        break;
      case 'reorder-block':
        if (typeof entry.pageId !== 'string' || !ID_PATTERN.test(entry.pageId)) {
          return { ok: false, error: `ops[${i}].pageId must be a valid page id.` };
        }
        if (typeof entry.blockId !== 'string' || !ID_PATTERN.test(entry.blockId)) {
          return { ok: false, error: `ops[${i}].blockId must be a valid block id.` };
        }
        if (typeof entry.toIndex !== 'number' || !Number.isInteger(entry.toIndex) || entry.toIndex < 0) {
          return { ok: false, error: `ops[${i}].toIndex must be a non-negative integer.` };
        }
        ops.push({ op: 'reorder-block', pageId: entry.pageId, blockId: entry.blockId, toIndex: entry.toIndex });
        break;
      case 'set-theme':
        if (entry.pageId !== undefined && (typeof entry.pageId !== 'string' || !ID_PATTERN.test(entry.pageId))) {
          return { ok: false, error: `ops[${i}].pageId must be a valid page id.` };
        }
        if (!isPlainObject(entry.theme)) {
          return { ok: false, error: `ops[${i}].theme must be an object.` };
        }
        ops.push({
          op: 'set-theme',
          ...(typeof entry.pageId === 'string' ? { pageId: entry.pageId } : {}),
          theme: entry.theme as unknown as WebStageThemeSpec,
        });
        break;
      default:
        return { ok: false, error: `ops[${i}].op "${entry.op}" is not supported.` };
    }
  }
  return {
    ok: true,
    tx: {
      transactionId,
      baseRevision: raw.baseRevision,
      scope: {
        productionId: s.productionId,
        productionRevision: s.productionRevision,
        activationEpoch: s.activationEpoch,
        sessionGeneration: s.sessionGeneration,
      },
      ops,
    },
  };
}

export function createWebStageController(options: {
  enabled: boolean;
  initialScope: WebStageScope;
  onPublish?: (event: WebStageEventPayload) => void;
}): WebStageController {
  const featureEnabled = options.enabled === true;
  let currentScope: WebStageScope = { ...options.initialScope };
  let activeDoc: WebStageDocument | null = null;
  let lastGoodDoc: WebStageDocument | null = null;
  let activePageId: string | null = null;
  let declaredMedia = new Set<string>();
  let webRevision = 0;
  let lastGoodRevision = 0;
  let seq = 0;
  const appliedTransactionIds: string[] = [];
  const appliedTransactionSet = new Set<string>();

  const recordTransactionId = (id: string) => {
    appliedTransactionSet.add(id);
    appliedTransactionIds.push(id);
    while (appliedTransactionIds.length > MAX_TX_HISTORY) {
      const oldest = appliedTransactionIds.shift();
      if (oldest) appliedTransactionSet.delete(oldest);
    }
  };

  const buildSnapshot = (
    reason: WebStagePublicSnapshot['reason'] = 'snapshot',
    transactionId?: string,
  ): WebStagePublicSnapshot => {
    const isActive = featureEnabled && activeDoc !== null;
    const page = isActive && activeDoc
      ? activeDoc.pages.find((entry) => entry.id === activePageId) ?? activeDoc.pages[0] ?? null
      : null;
    return {
      enabled: featureEnabled,
      active: isActive,
      schemaVersion: WEB_STAGE_SCHEMA_VERSION,
      webRevision,
      seq,
      scope: publicWebStageScope(currentScope),
      activePageId: page ? page.id : null,
      pageCount: isActive && activeDoc ? activeDoc.pages.length : 0,
      pageOrder:
        isActive && activeDoc
          ? activeDoc.pages.map((entry) => ({
              id: entry.id,
              title: entry.title,
              ...(entry.eyebrow ? { eyebrow: entry.eyebrow } : {}),
              ...(entry.sceneId ? { sceneId: entry.sceneId } : {}),
            }))
          : [],
      document: isActive && activeDoc ? clone(activeDoc) : null,
      activePage: page ? clone(page) : null,
      ...(transactionId ? { transactionId } : {}),
      reason,
    };
  };

  const publish = (reason: WebStagePublicSnapshot['reason'], transactionId?: string): WebStagePublicSnapshot => {
    seq += 1;
    const snapshot = buildSnapshot(reason, transactionId);
    options.onPublish?.(snapshot);
    return snapshot;
  };

  return {
    enabled: () => featureEnabled,
    active: () => featureEnabled && activeDoc !== null,
    scope: () => ({ ...currentScope }),
    publicState: () => buildSnapshot('snapshot'),
    directorState: () => {
      const isActive = featureEnabled && activeDoc !== null;
      return {
        enabled: featureEnabled,
        active: isActive,
        webRevision,
        seq,
        scope: { ...currentScope },
        activePageId: isActive ? activePageId : null,
        lastGoodRevision,
        pages:
          isActive && activeDoc
            ? activeDoc.pages.map((page) => ({
                id: page.id,
                title: page.title,
                layout: page.layout,
                ...(page.sceneId ? { sceneId: page.sceneId } : {}),
                blockCount: page.blocks.length,
              }))
            : [],
        document: isActive && activeDoc ? clone(activeDoc) : null,
      };
    },
    isDeclaredMedia: (relPath) => featureEnabled && activeDoc !== null && declaredMedia.has(relPath),

    loadProduction({ scope, document, declaredMedia: mediaList, activeSceneId }) {
      const wasActive = featureEnabled && activeDoc !== null;
      currentScope = { ...scope };
      appliedTransactionIds.length = 0;
      appliedTransactionSet.clear();

      if (!featureEnabled || !document) {
        activeDoc = null;
        lastGoodDoc = null;
        activePageId = null;
        declaredMedia = new Set();
        webRevision += 1;
        lastGoodRevision = webRevision;
        // Only publish a deactivation event when transitioning away from an
        // active Web Stage (or when the feature flag is enabled). Keeping legacy
        // mode completely silent preserves 100% of legacy SSE streams.
        if (wasActive) {
          return publish('deactivate');
        }
        return buildSnapshot('deactivate');
      }

      activeDoc = clone(document);
      lastGoodDoc = clone(document);
      declaredMedia = new Set(mediaList ?? collectWebStageMediaPaths(activeDoc));
      const matchedScene = activeSceneId
        ? activeDoc.pages.find((page) => page.sceneId === activeSceneId || page.id === activeSceneId)
        : null;
      activePageId = matchedScene?.id ?? activeDoc.initialPageId;
      webRevision += 1;
      lastGoodRevision = webRevision;
      return publish('activate');
    },

    setSessionGeneration(generation) {
      currentScope = { ...currentScope, sessionGeneration: generation };
    },

    syncFromStage(stage) {
      if (!featureEnabled || !activeDoc) return false;
      if (stage.stopped) return false;
      if (!stage.sceneId) return false;
      const target = activeDoc.pages.find((page) => page.sceneId === stage.sceneId || page.id === stage.sceneId);
      if (!target || target.id === activePageId) return false;
      activePageId = target.id;
      webRevision += 1;
      lastGoodRevision = webRevision;
      publish('stage-sync');
      return true;
    },

    navigate(pageId, safety) {
      if (!featureEnabled) {
        return { ok: false, code: 'disabled', error: 'Web Stage is disabled (set WEB_STAGE_ENABLED=1).', webRevision, seq, activePageId };
      }
      if (!activeDoc) {
        return { ok: false, code: 'inactive', error: 'No Web Stage production is active.', webRevision, seq, activePageId };
      }
      if (safety.stopped) {
        return { ok: false, code: 'stopped', error: 'Emergency STOP is latched.', webRevision, seq, activePageId };
      }
      const target = activeDoc.pages.find((page) => page.id === pageId);
      if (!target) {
        return { ok: false, code: 'unknown_page', error: `Unknown Web Stage page "${pageId}".`, webRevision, seq, activePageId };
      }
      if (activePageId === target.id) {
        return { ok: true, changed: false, webRevision, seq, activePageId, snapshot: buildSnapshot('navigate') };
      }
      activePageId = target.id;
      webRevision += 1;
      lastGoodRevision = webRevision;
      const snapshot = publish('navigate');
      return { ok: true, changed: true, webRevision, seq, activePageId, snapshot };
    },

    applyTransaction(raw, safety) {
      if (!featureEnabled) {
        return { ok: false, code: 'disabled', error: 'Web Stage is disabled (set WEB_STAGE_ENABLED=1).', webRevision, seq, activePageId };
      }
      if (!activeDoc) {
        return { ok: false, code: 'inactive', error: 'No Web Stage production is active.', webRevision, seq, activePageId };
      }
      if (safety.stopped) {
        return { ok: false, code: 'stopped', error: 'Emergency STOP is latched.', webRevision, seq, activePageId };
      }

      const parsed = parseTransaction(raw);
      if (!parsed.ok) {
        return { ok: false, code: 'invalid_transaction', error: parsed.error, webRevision, seq, activePageId };
      }
      const tx = parsed.tx;

      if (!sameScope(tx.scope, currentScope)) {
        return {
          ok: false,
          code: 'stale_scope',
          error: 'Transaction scope does not match the active production, revision, epoch or session generation.',
          webRevision,
          seq,
          activePageId,
        };
      }
      if (appliedTransactionSet.has(tx.transactionId)) {
        return {
          ok: false,
          code: 'duplicate_transaction',
          error: `Transaction "${tx.transactionId}" was already applied.`,
          webRevision,
          seq,
          activePageId,
        };
      }
      if (tx.baseRevision !== webRevision) {
        return {
          ok: false,
          code: 'stale_revision',
          error: `Expected baseRevision ${webRevision}, got ${tx.baseRevision}.`,
          webRevision,
          seq,
          activePageId,
        };
      }

      // Apply all operations atomically against a deep copy. Any failure aborts
      // the entire transaction and preserves lastGoodDoc untouched.
      const draft = clone(activeDoc);
      let nextPageId = activePageId ?? draft.initialPageId;

      for (let i = 0; i < tx.ops.length; i += 1) {
        const op = tx.ops[i]!;
        switch (op.op) {
          case 'navigate': {
            const page = draft.pages.find((entry) => entry.id === op.pageId);
            if (!page) {
              return {
                ok: false,
                code: 'unknown_page',
                error: `ops[${i}]: unknown page "${op.pageId}".`,
                webRevision,
                seq,
                activePageId,
              };
            }
            nextPageId = page.id;
            break;
          }
          case 'add-block': {
            const page = draft.pages.find((entry) => entry.id === op.pageId);
            if (!page) {
              return { ok: false, code: 'unknown_page', error: `ops[${i}]: unknown page "${op.pageId}".`, webRevision, seq, activePageId };
            }
            const idx = op.index === undefined ? page.blocks.length : Math.min(op.index, page.blocks.length);
            page.blocks.splice(idx, 0, clone(op.block));
            break;
          }
          case 'update-block': {
            const page = draft.pages.find((entry) => entry.id === op.pageId);
            if (!page) {
              return { ok: false, code: 'unknown_page', error: `ops[${i}]: unknown page "${op.pageId}".`, webRevision, seq, activePageId };
            }
            const block = page.blocks.find((entry) => entry.id === op.blockId);
            if (!block) {
              return { ok: false, code: 'unknown_block', error: `ops[${i}]: unknown block "${op.blockId}" on page "${op.pageId}".`, webRevision, seq, activePageId };
            }
            block.props = { ...(block.props as unknown as Record<string, unknown>), ...clone(op.props) } as unknown as typeof block.props;
            if (op.region !== undefined) block.region = op.region;
            break;
          }
          case 'remove-block': {
            const page = draft.pages.find((entry) => entry.id === op.pageId);
            if (!page) {
              return { ok: false, code: 'unknown_page', error: `ops[${i}]: unknown page "${op.pageId}".`, webRevision, seq, activePageId };
            }
            const index = page.blocks.findIndex((entry) => entry.id === op.blockId);
            if (index === -1) {
              return { ok: false, code: 'unknown_block', error: `ops[${i}]: unknown block "${op.blockId}" on page "${op.pageId}".`, webRevision, seq, activePageId };
            }
            page.blocks.splice(index, 1);
            break;
          }
          case 'reorder-block': {
            const page = draft.pages.find((entry) => entry.id === op.pageId);
            if (!page) {
              return { ok: false, code: 'unknown_page', error: `ops[${i}]: unknown page "${op.pageId}".`, webRevision, seq, activePageId };
            }
            const fromIndex = page.blocks.findIndex((entry) => entry.id === op.blockId);
            if (fromIndex === -1) {
              return { ok: false, code: 'unknown_block', error: `ops[${i}]: unknown block "${op.blockId}" on page "${op.pageId}".`, webRevision, seq, activePageId };
            }
            const [moved] = page.blocks.splice(fromIndex, 1);
            const target = Math.min(op.toIndex, page.blocks.length);
            page.blocks.splice(target, 0, moved!);
            break;
          }
          case 'set-theme': {
            if (op.pageId) {
              const page = draft.pages.find((entry) => entry.id === op.pageId);
              if (!page) {
                return { ok: false, code: 'unknown_page', error: `ops[${i}]: unknown page "${op.pageId}".`, webRevision, seq, activePageId };
              }
              page.theme = clone(op.theme);
            } else {
              draft.theme = clone(op.theme);
            }
            break;
          }
        }
      }

      // Re-validate the entire resulting document before committing.
      const validated = validateWebStageDocument(draft, { declaredMedia });
      if (!validated.ok) {
        // Explicit rollback guarantee: activeDoc remains lastGoodDoc.
        activeDoc = lastGoodDoc ? clone(lastGoodDoc) : activeDoc;
        return {
          ok: false,
          code: 'validation_failed',
          error: validated.findings.map((f) => f.message).join('; '),
          findings: validated.findings,
          webRevision,
          seq,
          activePageId,
        };
      }

      activeDoc = validated.document;
      lastGoodDoc = clone(validated.document);
      activePageId = nextPageId;
      webRevision += 1;
      lastGoodRevision = webRevision;
      recordTransactionId(tx.transactionId);
      const snapshot = publish('transaction', tx.transactionId);
      return { ok: true, changed: true, webRevision, seq, activePageId, snapshot };
    },
  };
}
