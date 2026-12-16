// StageMind Live Web Stage — Versioned Page/Block Contract & Authoritative Controller
// (Slices 1–2 / #45–#46, parent Epic #44).
//
// Trust boundaries:
//   - Locally bundled declarative trusted component registry ONLY (no arbitrary
//     HTML, CSS strings, JavaScript, iframes, remote URLs, data: URLs or SVG
//     media uploads).
//   - No speaker notes, briefings, directorNotes or pending drafts exist on
//     this contract. The audience snapshot is structurally safe.
//   - Single source of truth: StageState (server/stage.ts) owns STOP, blackout,
//     Private, mute, mode and scene progression. Web Stage syncs with stage
//     transitions and refuses all mutations while STOP is latched.
//   - Feature flag default OFF (WEB_STAGE_ENABLED). Legacy decks, productions,
//     SVG visuals and Live Sketch remain completely untouched.

import { createHash } from 'node:crypto';
import {
  WEB_STAGE_LAYOUTS,
  WEB_STAGE_THEMES,
  WEB_STAGE_ACCENTS,
  WEB_STAGE_DENSITIES,
  WEB_STAGE_SURFACES,
  WEB_STAGE_TYPOGRAPHIES,
  WEB_STAGE_MOTIONS,
  WEB_STAGE_RADII,
  WEB_STAGE_REGIONS,
  WEB_STAGE_BLOCK_KINDS,
  FORBIDDEN_BLOCK_KINDS,
  ALLOWED_WEB_IMAGE_EXTENSIONS,
  ALLOWED_WEB_VIDEO_EXTENSIONS,
  ALLOWED_WEB_MEDIA_EXTENSIONS,
  MAX_TEMPLATES,
  MAX_DATASETS,
  isPlainObject,
  cleanText,
  optionalText,
  checkAllowedKeys,
  isSafeWebImagePath,
  isSafeWebVideoPath,
  isSafeWebMediaPath,
  validateThemeSpec,
  validateBrandSpec,
  validateTemplatesMap,
  validateDatasetsMap,
  validateTrustedBlock,
  collectBlockMediaPaths,
  type WebStageLayoutRole,
  type WebStageThemeRole,
  type WebStageAccentRole,
  type WebStageDensityRole,
  type WebStageSurfaceRole,
  type WebStageTypographyRole,
  type WebStageMotionRole,
  type WebStageRadiusRole,
  type WebStageRegion,
  type WebStageBlockKind,
  type WebStageThemeSpec,
  type WebStageBrandSpec,
  type WebStageTemplateSpec,
  type WebStageChartPoint,
  type WebStageDataSet,
  type HeroHighlight,
  type HeroBlockProps,
  type HeadingBlockProps,
  type TextBlockProps,
  type RichTextRun,
  type RichTextEntry,
  type RichTextBlockProps,
  type BulletItem,
  type BulletsBlockProps,
  type CardItem,
  type CardsBlockProps,
  type GridTile,
  type GridBlockProps,
  type TimelineItem,
  type TimelineBlockProps,
  type ChartBlockProps,
  type CalloutBlockProps,
  type MetricItem,
  type MetricsBlockProps,
  type MediaBlockProps,
  type OverlayBlockProps,
  type WebStageBlock,
  type WebStageFindingCode,
  type WebStageFinding,
} from './web-stage-registry.ts';

export {
  WEB_STAGE_LAYOUTS,
  WEB_STAGE_THEMES,
  WEB_STAGE_ACCENTS,
  WEB_STAGE_DENSITIES,
  WEB_STAGE_SURFACES,
  WEB_STAGE_TYPOGRAPHIES,
  WEB_STAGE_MOTIONS,
  WEB_STAGE_RADII,
  WEB_STAGE_REGIONS,
  WEB_STAGE_BLOCK_KINDS,
  FORBIDDEN_BLOCK_KINDS,
  ALLOWED_WEB_IMAGE_EXTENSIONS,
  ALLOWED_WEB_VIDEO_EXTENSIONS,
  ALLOWED_WEB_MEDIA_EXTENSIONS,
  MAX_TEMPLATES,
  MAX_DATASETS,
  isSafeWebImagePath,
  isSafeWebVideoPath,
  isSafeWebMediaPath,
};

export type {
  WebStageLayoutRole,
  WebStageThemeRole,
  WebStageAccentRole,
  WebStageDensityRole,
  WebStageSurfaceRole,
  WebStageTypographyRole,
  WebStageMotionRole,
  WebStageRadiusRole,
  WebStageRegion,
  WebStageBlockKind,
  WebStageThemeSpec,
  WebStageBrandSpec,
  WebStageTemplateSpec,
  WebStageChartPoint,
  WebStageDataSet,
  HeroHighlight,
  HeroBlockProps,
  HeadingBlockProps,
  TextBlockProps,
  RichTextRun,
  RichTextEntry,
  RichTextBlockProps,
  BulletItem,
  BulletsBlockProps,
  CardItem,
  CardsBlockProps,
  GridTile,
  GridBlockProps,
  TimelineItem,
  TimelineBlockProps,
  ChartBlockProps,
  CalloutBlockProps,
  MetricItem,
  MetricsBlockProps,
  MediaBlockProps,
  OverlayBlockProps,
  WebStageBlock,
  WebStageFindingCode,
  WebStageFinding,
};

export const WEB_STAGE_SCHEMA_VERSION = 1 as const;
export const MAX_WEB_PAGES = 24;
export const MAX_BLOCKS_PER_PAGE = 24;
export const MAX_WEB_STAGE_BYTES = 256 * 1024;
export const MAX_TX_OPS = 20;
export const MAX_TX_HISTORY = 200;

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const TX_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,100}$/;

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

export interface WebStagePage {
  id: string;
  sceneId?: string;
  template?: string;
  title: string;
  subtitle?: string;
  eyebrow?: string;
  layout: WebStageLayoutRole;
  theme?: WebStageThemeSpec;
  blocks: WebStageBlock[];
}

export interface WebStageDocument {
  version: typeof WEB_STAGE_SCHEMA_VERSION;
  brand?: WebStageBrandSpec;
  theme: WebStageThemeSpec;
  templates?: Record<string, WebStageTemplateSpec>;
  data?: Record<string, WebStageDataSet>;
  initialPageId: string;
  pages: WebStagePage[];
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

export function publicWebStageScope(scope: WebStageScope): WebStagePublicScope {
  return {
    productionKey: createHash('sha256').update(scope.productionId).digest('hex').slice(0, 16),
    productionRevision: scope.productionRevision,
    activationEpoch: scope.activationEpoch,
    sessionGeneration: scope.sessionGeneration,
  };
}

export function collectWebStageMediaPaths(document: WebStageDocument): string[] {
  const paths = new Set<string>();
  for (const page of document.pages) {
    for (const file of collectBlockMediaPaths(page.blocks)) paths.add(file);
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

  checkAllowedKeys(
    payload,
    new Set(['version', 'brand', 'theme', 'templates', 'data', 'initialPageId', 'pages']),
    'webStage',
    findings,
  );

  if (payload.version !== WEB_STAGE_SCHEMA_VERSION) {
    findings.push({
      code: 'webstage.unsupported_version',
      path: 'webStage.version',
      message: `webStage.version must be ${WEB_STAGE_SCHEMA_VERSION}.`,
    });
  }

  let brand: WebStageBrandSpec | undefined;
  if (payload.brand !== undefined) {
    const parsedBrand = validateBrandSpec(payload.brand, 'webStage.brand', findings);
    if (parsedBrand) brand = parsedBrand;
  }

  const theme: WebStageThemeSpec =
    payload.theme === undefined
      ? { preset: 'midnight-prism', accent: 'cyan', density: 'comfortable' }
      : (validateThemeSpec(payload.theme, 'webStage.theme', findings) ?? { preset: 'midnight-prism' });

  let templates: Record<string, WebStageTemplateSpec> | undefined;
  if (payload.templates !== undefined) {
    const parsedTemplates = validateTemplatesMap(payload.templates, 'webStage.templates', findings);
    if (parsedTemplates && Object.keys(parsedTemplates).length > 0) templates = parsedTemplates;
  }

  let data: Record<string, WebStageDataSet> | undefined;
  if (payload.data !== undefined) {
    const parsedData = validateDatasetsMap(payload.data, 'webStage.data', findings);
    if (parsedData && Object.keys(parsedData).length > 0) data = parsedData;
  }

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
        new Set(['id', 'sceneId', 'template', 'title', 'subtitle', 'eyebrow', 'layout', 'theme', 'blocks']),
        pagePath,
        findings,
      );

      const pageId = typeof entry.id === 'string' ? entry.id : '';
      if (!ID_PATTERN.test(pageId)) {
        findings.push({ code: 'webstage.invalid_pages', path: `${pagePath}.id`, message: `Page id must match ${ID_PATTERN.source}.` });
        continue;
      }
      if (seenPageIds.has(pageId)) {
        findings.push({ code: 'webstage.duplicate_page_id', path: `${pagePath}.id`, message: `Page id "${pageId}" is declared more than once.` });
        continue;
      }
      seenPageIds.add(pageId);

      let sceneId: string | undefined;
      if (entry.sceneId !== undefined) {
        if (typeof entry.sceneId !== 'string' || !ID_PATTERN.test(entry.sceneId)) {
          findings.push({ code: 'webstage.unknown_scene', path: `${pagePath}.sceneId`, message: `Page "${pageId}" sceneId must be a valid scene identifier.` });
          continue;
        }
        if (options.sceneIds && !options.sceneIds.has(entry.sceneId)) {
          findings.push({ code: 'webstage.unknown_scene', path: `${pagePath}.sceneId`, message: `Page "${pageId}" binds to unknown scene "${entry.sceneId}".` });
          continue;
        }
        if (seenSceneBindings.has(entry.sceneId)) {
          findings.push({ code: 'webstage.duplicate_scene_binding', path: `${pagePath}.sceneId`, message: `Scene "${entry.sceneId}" is bound to more than one Web Stage page.` });
          continue;
        }
        seenSceneBindings.add(entry.sceneId);
        sceneId = entry.sceneId;
      }

      let templateName: string | undefined;
      let templateDef: WebStageTemplateSpec | undefined;
      if (entry.template !== undefined) {
        if (typeof entry.template !== 'string' || !ID_PATTERN.test(entry.template) || !templates?.[entry.template]) {
          findings.push({
            code: 'webstage.unknown_template',
            path: `${pagePath}.template`,
            message: `Page "${pageId}" references unknown template "${String(entry.template)}".`,
          });
          continue;
        }
        templateName = entry.template;
        templateDef = templates[entry.template];
      }

      const title = cleanText(entry.title, 140);
      const subtitle = optionalText(entry.subtitle, 240);
      const eyebrow = optionalText(entry.eyebrow, 80);
      if (!title || !subtitle.ok || !eyebrow.ok) {
        findings.push({ code: 'webstage.invalid_pages', path: pagePath, message: `Page "${pageId}" needs a non-empty title and valid optional subtitle/eyebrow.` });
        continue;
      }

      const layout =
        typeof entry.layout === 'string'
          ? entry.layout
          : (templateDef?.layout ?? 'stack');
      if (!(WEB_STAGE_LAYOUTS as readonly string[]).includes(layout)) {
        findings.push({
          code: 'webstage.invalid_layout',
          path: `${pagePath}.layout`,
          message: `Page "${pageId}" layout "${layout}" must be one of: ${WEB_STAGE_LAYOUTS.join(', ')}.`,
        });
        continue;
      }

      let pageTheme: WebStageThemeSpec | undefined = templateDef?.theme ? { ...templateDef.theme } : undefined;
      if (entry.theme !== undefined) {
        const parsedTheme = validateThemeSpec(entry.theme, `${pagePath}.theme`, findings);
        if (parsedTheme) pageTheme = parsedTheme;
      }

      const blocks: WebStageBlock[] = [];
      if (!Array.isArray(entry.blocks) || entry.blocks.length === 0 || entry.blocks.length > MAX_BLOCKS_PER_PAGE) {
        findings.push({ code: 'webstage.invalid_block', path: `${pagePath}.blocks`, message: `Page "${pageId}" must have 1..${MAX_BLOCKS_PER_PAGE} blocks.` });
        continue;
      }

      for (let bIndex = 0; bIndex < entry.blocks.length; bIndex += 1) {
        const block = validateTrustedBlock(entry.blocks[bIndex], `${pagePath}.blocks[${bIndex}]`, findings, {
          declaredMedia: options.declaredMedia,
          datasets: data,
        });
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
        ...(templateName ? { template: templateName } : {}),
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
      ...(brand ? { brand } : {}),
      theme,
      ...(templates ? { templates } : {}),
      ...(data ? { data } : {}),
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

      const draft = clone(activeDoc);
      let nextPageId = activePageId ?? draft.initialPageId;

      for (let i = 0; i < tx.ops.length; i += 1) {
        const op = tx.ops[i]!;
        switch (op.op) {
          case 'navigate': {
            const page = draft.pages.find((entry) => entry.id === op.pageId);
            if (!page) {
              return { ok: false, code: 'unknown_page', error: `ops[${i}]: unknown page "${op.pageId}".`, webRevision, seq, activePageId };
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

      const validated = validateWebStageDocument(draft, { declaredMedia });
      if (!validated.ok) {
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
