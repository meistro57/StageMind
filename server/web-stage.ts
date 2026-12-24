// StageMind Live Web Stage — Versioned Page/Block Contract, Authoritative
// Controller & Director Governance (Slices 1–3 / #45–#47, parent Epic #44).
//
// Trust boundaries:
//   - Locally bundled declarative trusted component registry ONLY (no arbitrary
//     HTML, CSS strings, JavaScript, iframes, remote URLs, data: URLs or SVG
//     media uploads).
//   - Preview by default for conversational AI patches: pending drafts remain
//     strictly Director-private until exact-revision approval or explicit
//     Director-authorized Direct mode (trusted declarative blocks only).
//   - No speaker notes, briefings, directorNotes or pending drafts ever enter
//     audience snapshots or SSE events.
//   - Single source of truth: StageState (server/stage.ts) owns STOP, blackout,
//     Private, mute, mode and scene progression. STOP blocks all mutations,
//     approvals, navigation and undo.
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
  WEB_STAGE_PRESENTATION_MODES,
  WEB_STAGE_PRESENTATION_APPEARANCES,
  WEB_STAGE_BLOCK_KINDS,
  WEB_STAGE_CUSTOM_CODE_KIND,
  WEB_STAGE_SANDBOX_LIBRARIES,
  PERMANENTLY_FORBIDDEN_BLOCK_KINDS,
  FORBIDDEN_BLOCK_KINDS,
  MAX_CUSTOM_CODE_BLOCKS_PER_PAGE,
  MAX_SCENE3D_BLOCKS_PER_PAGE,
  SCENE3D_OBJECT_KINDS,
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
  computeCustomCodeDigest,
  validateThemeSpec,
  validateBrandSpec,
  validatePresentationSpec,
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
  type WebStagePresentationMode,
  type WebStagePresentationAppearance,
  type WebStagePresentationSpec,
  type WebStageBlockKind,
  type WebStageSandboxLibrary,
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
  type SvgCanvasBlockProps,
  type Scene3DBlockProps,
  type Scene3DObjectSpec,
  type Scene3DCameraSpec,
  type Scene3DAnimationSpec,
  type Scene3DAxesSpec,
  type Scene3DGridSpec,
  type Scene3DObjectKind,
  type CustomCodeBlockProps,
  type WebStageBlock,
  type WebStageFindingCode,
  type WebStageFinding,
} from './web-stage-registry.ts';
import {
  LIVING_SCENE_KIND,
  MAX_LIVING_SCENE_BLOCKS_PER_PAGE,
  LIVING_SCENES_PACK_ID,
  LIVING_SCENE_REGISTRY_VERSION,
  livingSceneCatalog,
  listLivingScenes,
  validateLivingSceneLooks,
  type LivingSceneBlockProps,
  type LivingSceneLook,
} from './living-scenes.ts';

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
  WEB_STAGE_PRESENTATION_MODES,
  WEB_STAGE_PRESENTATION_APPEARANCES,
  WEB_STAGE_BLOCK_KINDS,
  WEB_STAGE_CUSTOM_CODE_KIND,
  WEB_STAGE_SANDBOX_LIBRARIES,
  PERMANENTLY_FORBIDDEN_BLOCK_KINDS,
  FORBIDDEN_BLOCK_KINDS,
  MAX_CUSTOM_CODE_BLOCKS_PER_PAGE,
  MAX_SCENE3D_BLOCKS_PER_PAGE,
  SCENE3D_OBJECT_KINDS,
  ALLOWED_WEB_IMAGE_EXTENSIONS,
  ALLOWED_WEB_VIDEO_EXTENSIONS,
  ALLOWED_WEB_MEDIA_EXTENSIONS,
  MAX_TEMPLATES,
  MAX_DATASETS,
  isSafeWebImagePath,
  isSafeWebVideoPath,
  isSafeWebMediaPath,
  computeCustomCodeDigest,
  LIVING_SCENE_KIND,
  MAX_LIVING_SCENE_BLOCKS_PER_PAGE,
  LIVING_SCENES_PACK_ID,
  LIVING_SCENE_REGISTRY_VERSION,
  livingSceneCatalog,
  listLivingScenes,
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
  WebStagePresentationMode,
  WebStagePresentationAppearance,
  WebStagePresentationSpec,
  WebStageBlockKind,
  WebStageSandboxLibrary,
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
  SvgCanvasBlockProps,
  Scene3DBlockProps,
  Scene3DObjectSpec,
  Scene3DCameraSpec,
  Scene3DAnimationSpec,
  Scene3DAxesSpec,
  Scene3DGridSpec,
  Scene3DObjectKind,
  LivingSceneBlockProps,
  CustomCodeBlockProps,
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
export const MAX_WEB_HISTORY = 20;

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
  presentation?: WebStagePresentationSpec;
  theme?: WebStageThemeSpec;
  blocks: WebStageBlock[];
}

export interface WebStageDocument {
  version: typeof WEB_STAGE_SCHEMA_VERSION;
  brand?: WebStageBrandSpec;
  theme: WebStageThemeSpec;
  templates?: Record<string, WebStageTemplateSpec>;
  data?: Record<string, WebStageDataSet>;
  looks?: LivingSceneLook[];
  initialPageId: string;
  pages: WebStagePage[];
}

export type WebStageValidationResult =
  | { ok: true; document: WebStageDocument; findings: [] }
  | { ok: false; findings: WebStageFinding[] };

export type WebStageOp =
  | { op: 'navigate'; pageId: string }
  | { op: 'add-page'; page: WebStagePage; index?: number }
  | {
      op: 'update-page';
      pageId: string;
      title?: string;
      subtitle?: string;
      eyebrow?: string;
      layout?: WebStageLayoutRole;
      template?: string;
      theme?: WebStageThemeSpec;
      presentation?: WebStagePresentationSpec;
    }
  | { op: 'remove-page'; pageId: string }
  | { op: 'reorder-page'; pageId: string; toIndex: number }
  | { op: 'set-layout'; pageId: string; layout: WebStageLayoutRole }
  | { op: 'set-presentation'; pageId: string; presentation: WebStagePresentationSpec }
  | { op: 'add-block'; pageId: string; block: WebStageBlock; index?: number }
  | { op: 'update-block'; pageId: string; blockId: string; props: Record<string, unknown>; region?: WebStageRegion }
  | { op: 'remove-block'; pageId: string; blockId: string }
  | { op: 'reorder-block'; pageId: string; blockId: string; toIndex: number }
  | { op: 'set-theme'; pageId?: string; theme: WebStageThemeSpec }
  | { op: 'set-looks'; looks: LivingSceneLook[] }
  | {
      op: 'patch-3d';
      pageId: string;
      blockId: string;
      camera?: Partial<Scene3DCameraSpec>;
      animation?: Partial<Scene3DAnimationSpec>;
      axes?: Partial<Scene3DAxesSpec>;
      grid?: Partial<Scene3DGridSpec>;
      upsertObjects?: Array<Record<string, unknown>>;
      removeObjectIds?: string[];
    }
  | {
      op: 'patch-scene';
      pageId: string;
      blockId: string;
      sceneId?: string;
      preset?: string;
      title?: string;
      caption?: string;
      illustrative?: boolean;
      source?: string;
      aspectRatio?: '16:9' | '4:3' | '3:2' | '1:1' | 'auto';
      background?: string;
      params?: Record<string, unknown>;
      playback?: Record<string, unknown>;
      transition?: Record<string, unknown>;
      action?: 'pause' | 'resume' | 'step' | 'replay' | 'reset';
      stepSeconds?: number;
    };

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
  | 'no_pending'
  | 'no_history'
  | 'custom_code_disabled'
  | 'custom_code_direct_forbidden'
  | 'custom_code_review_required'
  | 'validation_failed';

export interface CustomCodeReviewItem {
  blockId: string;
  pageId: string;
  change: 'added' | 'modified';
  title: string;
  description?: string;
  libraries: WebStageSandboxLibrary[];
  bytes: { html: number; css: number; js: number; data: number; total: number };
  digest: string;
  html: string;
  css: string;
  js: string;
  data?: Record<string, unknown>;
}

export interface CustomCodeApprovalOptions {
  approveCustomCode?: boolean;
  customCodeDigests?: Record<string, string>;
}

export interface WebStagePublicSnapshot {
  enabled: boolean;
  customCodeEnabled: boolean;
  active: boolean;
  schemaVersion: typeof WEB_STAGE_SCHEMA_VERSION;
  webRevision: number;
  seq: number;
  scope: WebStagePublicScope;
  activePageId: string | null;
  focusedBlockId: string | null;
  hasLiveCanvasBlock: boolean;
  pageCount: number;
  pageOrder: Array<{ id: string; title: string; eyebrow?: string; sceneId?: string }>;
  document: WebStageDocument | null;
  activePage: WebStagePage | null;
  transactionId?: string;
  reason?: 'activate' | 'deactivate' | 'navigate' | 'stage-sync' | 'transaction' | 'approve' | 'undo' | 'focus' | 'snapshot';
}

export interface WebStageEventPayload extends WebStagePublicSnapshot {}

export interface WebStageDirectorState {
  enabled: boolean;
  customCodeEnabled: boolean;
  active: boolean;
  webRevision: number;
  approvedRevision: number;
  pendingRevision: number | null;
  hasPending: boolean;
  pendingActivePageId: string | null;
  focusedBlockId: string | null;
  direct: boolean;
  workingDraftInspection: boolean;
  approvedHistoryCount: number;
  pendingHistoryCount: number;
  customCodeReview: CustomCodeReviewItem[];
  seq: number;
  scope: WebStageScope;
  activePageId: string | null;
  lastGoodRevision: number;
  pages: Array<{ id: string; title: string; layout: WebStageLayoutRole; sceneId?: string; blockCount: number }>;
  pendingPages: Array<{ id: string; title: string; layout: WebStageLayoutRole; sceneId?: string; blockCount: number }>;
  document: WebStageDocument | null;
  pendingDocument: WebStageDocument | null;
}

export interface WebStageBriefingSummary {
  revision: number;
  activePageId: string;
  activePageTitle: string;
  pageCount: number;
  pages: Array<{ id: string; title: string; layout: WebStageLayoutRole; blockCount: number }>;
  summary: string;
}

export type WebStageMutationResult =
  | {
      ok: true;
      changed: boolean;
      webRevision: number;
      approvedRevision: number;
      pendingRevision: number | null;
      direct: boolean;
      approvalRequired: boolean;
      customCodeReviewRequired?: boolean;
      customCodeReview?: CustomCodeReviewItem[];
      seq: number;
      activePageId: string | null;
      affectedIds: string[];
      snapshot: WebStagePublicSnapshot;
    }
  | {
      ok: false;
      code: WebStageErrorCode;
      error: string;
      findings?: WebStageFinding[];
      customCodeReview?: CustomCodeReviewItem[];
      webRevision: number;
      approvedRevision: number;
      pendingRevision: number | null;
      seq: number;
      activePageId: string | null;
    };

export interface WebStageController {
  enabled(): boolean;
  customCodeEnabled(): boolean;
  active(): boolean;
  scope(): WebStageScope;
  directMode(): boolean;
  setDirectMode(enabled: boolean): boolean;
  workingDraftInspection(): boolean;
  setWorkingDraftInspection(enabled: boolean): boolean;
  publicState(): WebStagePublicSnapshot;
  directorState(): WebStageDirectorState;
  briefing(): WebStageBriefingSummary | null;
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
  /** Expand an embedded svg-canvas block to full-screen focus, or pass null to return to inline layout. */
  setCanvasFocus(blockId: string | null, safety: WebStageSafety): WebStageMutationResult;
  /** Director direct atomic transaction (publishes immediately and records undo history). */
  applyTransaction(tx: unknown, safety: WebStageSafety, review?: CustomCodeApprovalOptions): WebStageMutationResult;
  /**
   * Conversational AI authoring patch:
   * - Preview mode (default): stages in private pending draft, requires exact-revision approval.
   * - Direct mode (explicit Director opt-in): commits atomically to approved stage for declarative blocks ONLY;
   *   custom-code blocks are ALWAYS refused in Direct mode.
   */
  applyAuthoringPatch(tx: unknown, safety: WebStageSafety): WebStageMutationResult;
  /**
   * Deterministic Director preview transaction: always stages in the private
   * pending draft for exact-revision approval, even if Direct mode is enabled.
   */
  applyPreviewTransaction(tx: unknown, safety: WebStageSafety): WebStageMutationResult;
  approve(expectedRevision: number, safety: WebStageSafety, review?: CustomCodeApprovalOptions): WebStageMutationResult;
  reject(): { ok: true; cleared: boolean; approvedRevision: number; pendingRevision: null };
  undo(safety: WebStageSafety): WebStageMutationResult;
  undoPending(safety: WebStageSafety): WebStageMutationResult;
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

export function diffCustomCodeBlocks(
  baseDoc: WebStageDocument | null,
  nextDoc: WebStageDocument | null,
): CustomCodeReviewItem[] {
  if (!nextDoc) return [];
  const baseDigests = new Map<string, string>();
  if (baseDoc) {
    for (const page of baseDoc.pages) {
      for (const block of page.blocks) {
        if (block.kind === 'custom-code') {
          baseDigests.set(block.id, computeCustomCodeDigest(block.props));
        }
      }
    }
  }
  const items: CustomCodeReviewItem[] = [];
  for (const page of nextDoc.pages) {
    for (const block of page.blocks) {
      if (block.kind !== 'custom-code') continue;
      const digest = computeCustomCodeDigest(block.props);
      const prev = baseDigests.get(block.id);
      if (prev === digest) continue;
      const html = block.props.html ?? '';
      const css = block.props.css ?? '';
      const js = block.props.js ?? '';
      const htmlBytes = Buffer.byteLength(html, 'utf8');
      const cssBytes = Buffer.byteLength(css, 'utf8');
      const jsBytes = Buffer.byteLength(js, 'utf8');
      const dataBytes = block.props.data ? Buffer.byteLength(JSON.stringify(block.props.data), 'utf8') : 0;
      items.push({
        blockId: block.id,
        pageId: page.id,
        change: prev === undefined ? 'added' : 'modified',
        title: block.props.title,
        ...(block.props.description ? { description: block.props.description } : {}),
        libraries: block.props.libraries ? [...block.props.libraries] : [],
        bytes: {
          html: htmlBytes,
          css: cssBytes,
          js: jsBytes,
          data: dataBytes,
          total: htmlBytes + cssBytes + jsBytes + dataBytes,
        },
        digest,
        html,
        css,
        js,
        ...(block.props.data ? { data: clone(block.props.data) } : {}),
      });
    }
  }
  return items;
}

export function hasCustomCodeBlocks(doc: WebStageDocument | null): boolean {
  if (!doc) return false;
  return doc.pages.some((page) => page.blocks.some((block) => block.kind === 'custom-code'));
}

function verifyCustomCodeApproval(
  reviewItems: readonly CustomCodeReviewItem[],
  review: CustomCodeApprovalOptions | undefined,
): { ok: true } | { ok: false; error: string } {
  if (reviewItems.length === 0) return { ok: true };
  if (!review || review.approveCustomCode !== true) {
    return {
      ok: false,
      error: `Director code review and explicit approveCustomCode confirmation are required for ${reviewItems.length} custom-code block(s): ${reviewItems.map((i) => i.blockId).join(', ')}.`,
    };
  }
  const digests = review.customCodeDigests;
  if (!digests || typeof digests !== 'object') {
    return {
      ok: false,
      error: 'customCodeDigests map with exact SHA-256 digests is required for every added or modified custom-code block.',
    };
  }
  for (const item of reviewItems) {
    const provided = digests[item.blockId];
    if (typeof provided !== 'string' || provided !== item.digest) {
      return {
        ok: false,
        error: `Custom-code digest mismatch for block "${item.blockId}" (expected reviewed SHA-256 ${item.digest.slice(0, 12)}...).`,
      };
    }
  }
  return { ok: true };
}

export function validateWebStageDocument(
  payload: unknown,
  options: {
    sceneIds?: ReadonlySet<string>;
    declaredMedia?: ReadonlySet<string>;
    visualIds?: ReadonlySet<string>;
    allowCustomCode?: boolean;
  } = {},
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
    new Set(['version', 'brand', 'theme', 'templates', 'data', 'looks', 'initialPageId', 'pages']),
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

  let looks: LivingSceneLook[] | undefined;
  if (payload.looks !== undefined) {
    const parsedLooks = validateLivingSceneLooks(payload.looks, 'webStage.looks');
    if (!parsedLooks.ok) {
      findings.push(...parsedLooks.findings);
    } else if (parsedLooks.looks.length > 0) {
      looks = parsedLooks.looks;
    }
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
        new Set(['id', 'sceneId', 'template', 'title', 'subtitle', 'eyebrow', 'layout', 'presentation', 'theme', 'blocks']),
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

      let pagePresentation: WebStagePresentationSpec | undefined;
      if (entry.presentation !== undefined) {
        const parsedPresentation = validatePresentationSpec(entry.presentation, `${pagePath}.presentation`, findings);
        if (parsedPresentation) pagePresentation = parsedPresentation;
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

      let customCodeCount = 0;
      let liveCanvasCount = 0;
      let scene3dCount = 0;
      let livingSceneCount = 0;
      for (let bIndex = 0; bIndex < entry.blocks.length; bIndex += 1) {
        const block = validateTrustedBlock(entry.blocks[bIndex], `${pagePath}.blocks[${bIndex}]`, findings, {
          declaredMedia: options.declaredMedia,
          datasets: data,
          visualIds: options.visualIds,
          allowCustomCode: options.allowCustomCode === true,
        });
        if (!block) continue;
        if (block.kind === 'svg-canvas' && (block.props.source ?? 'live-sketch') === 'live-sketch') {
          liveCanvasCount += 1;
          if (liveCanvasCount > 1) {
            findings.push({
              code: 'webstage.invalid_block',
              path: `${pagePath}.blocks[${bIndex}]`,
              message: `Page "${pageId}" may contain at most one live-sketch svg-canvas block (single drawing-state authority).`,
            });
            continue;
          }
        }
        if (block.kind === 'scene-3d') {
          scene3dCount += 1;
          if (scene3dCount > MAX_SCENE3D_BLOCKS_PER_PAGE) {
            findings.push({
              code: 'webstage.too_large',
              path: `${pagePath}.blocks[${bIndex}]`,
              message: `Page "${pageId}" exceeds maximum of ${MAX_SCENE3D_BLOCKS_PER_PAGE} scene-3d blocks per page.`,
            });
            continue;
          }
        }
        if (block.kind === 'living-scene') {
          livingSceneCount += 1;
          if (livingSceneCount > MAX_LIVING_SCENE_BLOCKS_PER_PAGE) {
            findings.push({
              code: 'webstage.scene_budget',
              path: `${pagePath}.blocks[${bIndex}]`,
              message: `Page "${pageId}" exceeds maximum of ${MAX_LIVING_SCENE_BLOCKS_PER_PAGE} living-scene blocks per page.`,
            });
            continue;
          }
        }
        if (block.kind === 'custom-code') {
          customCodeCount += 1;
          if (customCodeCount > MAX_CUSTOM_CODE_BLOCKS_PER_PAGE) {
            findings.push({
              code: 'webstage.too_large',
              path: `${pagePath}.blocks[${bIndex}]`,
              message: `Page "${pageId}" exceeds maximum of ${MAX_CUSTOM_CODE_BLOCKS_PER_PAGE} custom-code blocks per page.`,
            });
            continue;
          }
        }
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
        ...(pagePresentation ? { presentation: pagePresentation } : {}),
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
      ...(looks ? { looks } : {}),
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
      case 'add-page':
        if (!isPlainObject(entry.page)) {
          return { ok: false, error: `ops[${i}].page must be an object.` };
        }
        if (entry.index !== undefined && (!Number.isInteger(entry.index) || (entry.index as number) < 0)) {
          return { ok: false, error: `ops[${i}].index must be a non-negative integer.` };
        }
        ops.push({
          op: 'add-page',
          page: entry.page as unknown as WebStagePage,
          ...(typeof entry.index === 'number' ? { index: entry.index } : {}),
        });
        break;
      case 'update-page':
        if (typeof entry.pageId !== 'string' || !ID_PATTERN.test(entry.pageId)) {
          return { ok: false, error: `ops[${i}].pageId must be a valid page id.` };
        }
        let pagePresentation: WebStagePresentationSpec | undefined;
        if (entry.presentation !== undefined) {
          const presentationFindings: WebStageFinding[] = [];
          const parsedPresentation = validatePresentationSpec(entry.presentation, `ops[${i}].presentation`, presentationFindings);
          if (!parsedPresentation) return { ok: false, error: presentationFindings.map((f) => f.message).join('; ') };
          pagePresentation = parsedPresentation;
        }
        ops.push({
          op: 'update-page',
          pageId: entry.pageId,
          ...(typeof entry.title === 'string' ? { title: entry.title } : {}),
          ...(typeof entry.subtitle === 'string' ? { subtitle: entry.subtitle } : {}),
          ...(typeof entry.eyebrow === 'string' ? { eyebrow: entry.eyebrow } : {}),
          ...(typeof entry.layout === 'string' ? { layout: entry.layout as WebStageLayoutRole } : {}),
          ...(typeof entry.template === 'string' ? { template: entry.template } : {}),
          ...(isPlainObject(entry.theme) ? { theme: entry.theme as unknown as WebStageThemeSpec } : {}),
          ...(pagePresentation ? { presentation: pagePresentation } : {}),
        });
        break;
      case 'remove-page':
        if (typeof entry.pageId !== 'string' || !ID_PATTERN.test(entry.pageId)) {
          return { ok: false, error: `ops[${i}].pageId must be a valid page id.` };
        }
        ops.push({ op: 'remove-page', pageId: entry.pageId });
        break;
      case 'reorder-page':
        if (typeof entry.pageId !== 'string' || !ID_PATTERN.test(entry.pageId)) {
          return { ok: false, error: `ops[${i}].pageId must be a valid page id.` };
        }
        if (typeof entry.toIndex !== 'number' || !Number.isInteger(entry.toIndex) || entry.toIndex < 0) {
          return { ok: false, error: `ops[${i}].toIndex must be a non-negative integer.` };
        }
        ops.push({ op: 'reorder-page', pageId: entry.pageId, toIndex: entry.toIndex });
        break;
      case 'set-layout':
        if (typeof entry.pageId !== 'string' || !ID_PATTERN.test(entry.pageId)) {
          return { ok: false, error: `ops[${i}].pageId must be a valid page id.` };
        }
        if (typeof entry.layout !== 'string' || !(WEB_STAGE_LAYOUTS as readonly string[]).includes(entry.layout)) {
          return { ok: false, error: `ops[${i}].layout must be one of: ${WEB_STAGE_LAYOUTS.join(', ')}.` };
        }
        ops.push({ op: 'set-layout', pageId: entry.pageId, layout: entry.layout as WebStageLayoutRole });
        break;
      case 'set-presentation': {
        if (typeof entry.pageId !== 'string' || !ID_PATTERN.test(entry.pageId)) {
          return { ok: false, error: `ops[${i}].pageId must be a valid page id.` };
        }
        const presentationFindings: WebStageFinding[] = [];
        const parsedPresentation = validatePresentationSpec(entry.presentation, `ops[${i}].presentation`, presentationFindings);
        if (!parsedPresentation) return { ok: false, error: presentationFindings.map((f) => f.message).join('; ') };
        ops.push({ op: 'set-presentation', pageId: entry.pageId, presentation: parsedPresentation });
        break;
      }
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
      case 'patch-3d': {
        if (typeof entry.pageId !== 'string' || !ID_PATTERN.test(entry.pageId)) {
          return { ok: false, error: `ops[${i}].pageId must be a valid page id.` };
        }
        if (typeof entry.blockId !== 'string' || !ID_PATTERN.test(entry.blockId)) {
          return { ok: false, error: `ops[${i}].blockId must be a valid block id.` };
        }
        if (entry.camera !== undefined && !isPlainObject(entry.camera)) {
          return { ok: false, error: `ops[${i}].camera must be an object.` };
        }
        if (entry.animation !== undefined && !isPlainObject(entry.animation)) {
          return { ok: false, error: `ops[${i}].animation must be an object.` };
        }
        if (entry.axes !== undefined && !isPlainObject(entry.axes)) {
          return { ok: false, error: `ops[${i}].axes must be an object.` };
        }
        if (entry.grid !== undefined && !isPlainObject(entry.grid)) {
          return { ok: false, error: `ops[${i}].grid must be an object.` };
        }
        if (entry.upsertObjects !== undefined && (!Array.isArray(entry.upsertObjects) || entry.upsertObjects.length > 24)) {
          return { ok: false, error: `ops[${i}].upsertObjects must be an array of at most 24 objects.` };
        }
        if (
          entry.removeObjectIds !== undefined &&
          (!Array.isArray(entry.removeObjectIds) || !entry.removeObjectIds.every((id) => typeof id === 'string' && ID_PATTERN.test(id)))
        ) {
          return { ok: false, error: `ops[${i}].removeObjectIds must be an array of valid object ids.` };
        }
        ops.push({
          op: 'patch-3d',
          pageId: entry.pageId,
          blockId: entry.blockId,
          ...(isPlainObject(entry.camera) ? { camera: entry.camera as Partial<Scene3DCameraSpec> } : {}),
          ...(isPlainObject(entry.animation) ? { animation: entry.animation as Partial<Scene3DAnimationSpec> } : {}),
          ...(isPlainObject(entry.axes) ? { axes: entry.axes as Partial<Scene3DAxesSpec> } : {}),
          ...(isPlainObject(entry.grid) ? { grid: entry.grid as Partial<Scene3DGridSpec> } : {}),
          ...(Array.isArray(entry.upsertObjects) ? { upsertObjects: entry.upsertObjects as Array<Record<string, unknown>> } : {}),
          ...(Array.isArray(entry.removeObjectIds) ? { removeObjectIds: entry.removeObjectIds as string[] } : {}),
        });
        break;
      }
      case 'set-looks': {
        const checkedLooks = validateLivingSceneLooks(entry.looks, `ops[${i}].looks`);
        if (!checkedLooks.ok) {
          return { ok: false, error: checkedLooks.findings.map((finding) => finding.message).join('; ') };
        }
        ops.push({ op: 'set-looks', looks: checkedLooks.looks });
        break;
      }
      case 'patch-scene': {
        if (typeof entry.pageId !== 'string' || !ID_PATTERN.test(entry.pageId)) {
          return { ok: false, error: `ops[${i}].pageId must be a valid page id.` };
        }
        if (typeof entry.blockId !== 'string' || !ID_PATTERN.test(entry.blockId)) {
          return { ok: false, error: `ops[${i}].blockId must be a valid block id.` };
        }
        if (entry.sceneId !== undefined && (typeof entry.sceneId !== 'string' || !ID_PATTERN.test(entry.sceneId))) {
          return { ok: false, error: `ops[${i}].sceneId must be a valid Living Worlds scene id.` };
        }
        if (entry.preset !== undefined && (typeof entry.preset !== 'string' || !ID_PATTERN.test(entry.preset))) {
          return { ok: false, error: `ops[${i}].preset must be a valid preset id.` };
        }
        if (
          entry.action !== undefined &&
          (typeof entry.action !== 'string' || !['pause', 'resume', 'step', 'replay', 'reset'].includes(entry.action))
        ) {
          return { ok: false, error: `ops[${i}].action must be one of: pause, resume, step, replay, reset.` };
        }
        if (
          entry.stepSeconds !== undefined &&
          (typeof entry.stepSeconds !== 'number' || !Number.isFinite(entry.stepSeconds) || entry.stepSeconds < 0.016 || entry.stepSeconds > 0.5)
        ) {
          return { ok: false, error: `ops[${i}].stepSeconds must be between 0.016 and 0.5.` };
        }
        if (entry.params !== undefined && !isPlainObject(entry.params)) {
          return { ok: false, error: `ops[${i}].params must be an object.` };
        }
        if (entry.playback !== undefined && !isPlainObject(entry.playback)) {
          return { ok: false, error: `ops[${i}].playback must be an object.` };
        }
        if (entry.transition !== undefined && !isPlainObject(entry.transition)) {
          return { ok: false, error: `ops[${i}].transition must be an object.` };
        }
        if (entry.title !== undefined && typeof entry.title !== 'string') {
          return { ok: false, error: `ops[${i}].title must be a string.` };
        }
        if (entry.caption !== undefined && typeof entry.caption !== 'string') {
          return { ok: false, error: `ops[${i}].caption must be a string.` };
        }
        if (entry.illustrative !== undefined && typeof entry.illustrative !== 'boolean') {
          return { ok: false, error: `ops[${i}].illustrative must be a boolean.` };
        }
        if (entry.source !== undefined && typeof entry.source !== 'string') {
          return { ok: false, error: `ops[${i}].source must be a string.` };
        }
        if (
          entry.aspectRatio !== undefined &&
          (typeof entry.aspectRatio !== 'string' || !['16:9', '4:3', '3:2', '1:1', 'auto'].includes(entry.aspectRatio))
        ) {
          return { ok: false, error: `ops[${i}].aspectRatio is invalid.` };
        }
        if (entry.background !== undefined && typeof entry.background !== 'string') {
          return { ok: false, error: `ops[${i}].background must be a string.` };
        }
        ops.push({
          op: 'patch-scene',
          pageId: entry.pageId,
          blockId: entry.blockId,
          ...(typeof entry.sceneId === 'string' ? { sceneId: entry.sceneId } : {}),
          ...(typeof entry.action === 'string' ? { action: entry.action as 'pause' | 'resume' | 'step' | 'replay' | 'reset' } : {}),
          ...(typeof entry.stepSeconds === 'number' ? { stepSeconds: entry.stepSeconds } : {}),
          ...(typeof entry.preset === 'string' ? { preset: entry.preset } : {}),
          ...(typeof entry.title === 'string' ? { title: entry.title } : {}),
          ...(typeof entry.caption === 'string' ? { caption: entry.caption } : {}),
          ...(typeof entry.illustrative === 'boolean' ? { illustrative: entry.illustrative } : {}),
          ...(typeof entry.source === 'string' ? { source: entry.source } : {}),
          ...(typeof entry.aspectRatio === 'string' ? { aspectRatio: entry.aspectRatio as '16:9' | '4:3' | '3:2' | '1:1' | 'auto' } : {}),
          ...(typeof entry.background === 'string' ? { background: entry.background } : {}),
          ...(isPlainObject(entry.params) ? { params: entry.params } : {}),
          ...(isPlainObject(entry.playback) ? { playback: entry.playback } : {}),
          ...(isPlainObject(entry.transition) ? { transition: entry.transition } : {}),
        });
        break;
      }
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

interface HistoryEntry {
  document: WebStageDocument;
  activePageId: string;
  revision: number;
}

function summarizePages(doc: WebStageDocument | null) {
  if (!doc) return [];
  return doc.pages.map((page) => ({
    id: page.id,
    title: page.title,
    layout: page.layout,
    ...(page.sceneId ? { sceneId: page.sceneId } : {}),
    blockCount: page.blocks.length,
  }));
}

export function createWebStageController(options: {
  enabled: boolean;
  customCodeEnabled?: boolean;
  initialScope: WebStageScope;
  onPublish?: (event: WebStageEventPayload) => void;
}): WebStageController {
  const featureEnabled = options.enabled === true;
  const customCodeOptIn = featureEnabled && options.customCodeEnabled === true;
  let currentScope: WebStageScope = { ...options.initialScope };
  let activeDoc: WebStageDocument | null = null;
  let lastGoodDoc: WebStageDocument | null = null;
  let activePageId: string | null = null;
  let lastSyncedSceneId: string | null = null;
  let focusedBlockId: string | null = null;
  let pendingDoc: WebStageDocument | null = null;
  let pendingRevision: number | null = null;
  let pendingActivePageId: string | null = null;
  let direct = false;
  let workingDraftInspect = false;
  let declaredMedia = new Set<string>();
  let webRevision = 0;
  let lastGoodRevision = 0;
  let seq = 0;
  const approvedHistory: HistoryEntry[] = [];
  const pendingHistory: HistoryEntry[] = [];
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

  const pushHistory = (stack: HistoryEntry[], doc: WebStageDocument, pageId: string, rev: number) => {
    stack.push({ document: clone(doc), activePageId: pageId, revision: rev });
    while (stack.length > MAX_WEB_HISTORY) stack.shift();
  };

  const fail = (
    code: WebStageErrorCode,
    error: string,
    findings?: WebStageFinding[],
    customCodeReview?: CustomCodeReviewItem[],
  ): WebStageMutationResult => ({
    ok: false,
    code,
    error,
    ...(findings ? { findings } : {}),
    ...(customCodeReview && customCodeReview.length > 0 ? { customCodeReview } : {}),
    webRevision,
    approvedRevision: webRevision,
    pendingRevision,
    seq,
    activePageId,
  });

  const isFocusableBlock = (b: WebStageBlock) => b.kind === 'svg-canvas' || b.kind === 'scene-3d' || b.kind === 'living-scene';

  const sanitizeFocus = () => {
    if (!focusedBlockId || !activeDoc) {
      focusedBlockId = null;
      return;
    }
    const page = activeDoc.pages.find((entry) => entry.id === activePageId);
    const stillValid = page?.blocks.some((b) => b.id === focusedBlockId && isFocusableBlock(b));
    if (!stillValid) focusedBlockId = null;
  };

  const docHasLiveCanvas = (doc: WebStageDocument | null): boolean =>
    Boolean(
      doc?.pages.some((p) =>
        p.blocks.some((b) => b.kind === 'svg-canvas' && (b.props.source ?? 'live-sketch') === 'live-sketch'),
      ),
    );

  const buildSnapshot = (
    reason: WebStagePublicSnapshot['reason'] = 'snapshot',
    transactionId?: string,
  ): WebStagePublicSnapshot => {
    const isActive = featureEnabled && activeDoc !== null;
    const page = isActive && activeDoc
      ? activeDoc.pages.find((entry) => entry.id === activePageId) ?? activeDoc.pages[0] ?? null
      : null;
    sanitizeFocus();
    return {
      enabled: featureEnabled,
      customCodeEnabled: customCodeOptIn,
      active: isActive,
      schemaVersion: WEB_STAGE_SCHEMA_VERSION,
      webRevision,
      seq,
      scope: publicWebStageScope(currentScope),
      activePageId: page ? page.id : null,
      focusedBlockId: isActive ? focusedBlockId : null,
      hasLiveCanvasBlock: isActive ? docHasLiveCanvas(activeDoc) : false,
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

  const executeOps = (
    baseDoc: WebStageDocument,
    basePageId: string,
    ops: WebStageOp[],
  ):
    | { ok: true; document: WebStageDocument; nextPageId: string; affectedIds: string[] }
    | { ok: false; code: WebStageErrorCode; error: string; findings?: WebStageFinding[] } => {
    const draft = clone(baseDoc);
    let nextPageId = basePageId;
    const affected: string[] = [];

    for (let i = 0; i < ops.length; i += 1) {
      const op = ops[i]!;
      switch (op.op) {
        case 'navigate': {
          const page = draft.pages.find((entry) => entry.id === op.pageId);
          if (!page) return { ok: false, code: 'unknown_page', error: `ops[${i}]: unknown page "${op.pageId}".` };
          nextPageId = page.id;
          affected.push(page.id);
          break;
        }
        case 'add-page': {
          const idx = op.index === undefined ? draft.pages.length : Math.min(op.index, draft.pages.length);
          const nextPage = clone(op.page);
          draft.pages.splice(idx, 0, nextPage);
          if (typeof nextPage.id === 'string') affected.push(nextPage.id);
          break;
        }
        case 'update-page': {
          const page = draft.pages.find((entry) => entry.id === op.pageId);
          if (!page) return { ok: false, code: 'unknown_page', error: `ops[${i}]: unknown page "${op.pageId}".` };
          if (op.title !== undefined) page.title = op.title;
          if (op.subtitle !== undefined) page.subtitle = op.subtitle;
          if (op.eyebrow !== undefined) page.eyebrow = op.eyebrow;
          if (op.template !== undefined) page.template = op.template;
          if (op.layout !== undefined) page.layout = op.layout;
          if (op.theme !== undefined) page.theme = clone(op.theme);
          if (op.presentation !== undefined) page.presentation = clone(op.presentation);
          affected.push(page.id);
          break;
        }
        case 'remove-page': {
          const idx = draft.pages.findIndex((entry) => entry.id === op.pageId);
          if (idx === -1) return { ok: false, code: 'unknown_page', error: `ops[${i}]: unknown page "${op.pageId}".` };
          if (draft.pages.length <= 1) {
            return { ok: false, code: 'validation_failed', error: 'Cannot remove the last remaining Web Stage page.' };
          }
          draft.pages.splice(idx, 1);
          if (draft.initialPageId === op.pageId) draft.initialPageId = draft.pages[0]!.id;
          if (nextPageId === op.pageId) {
            nextPageId = draft.pages[Math.max(0, Math.min(idx, draft.pages.length - 1))]!.id;
          }
          affected.push(op.pageId);
          break;
        }
        case 'reorder-page': {
          const fromIdx = draft.pages.findIndex((entry) => entry.id === op.pageId);
          if (fromIdx === -1) return { ok: false, code: 'unknown_page', error: `ops[${i}]: unknown page "${op.pageId}".` };
          const [moved] = draft.pages.splice(fromIdx, 1);
          const target = Math.min(op.toIndex, draft.pages.length);
          draft.pages.splice(target, 0, moved!);
          affected.push(op.pageId);
          break;
        }
        case 'set-layout': {
          const page = draft.pages.find((entry) => entry.id === op.pageId);
          if (!page) return { ok: false, code: 'unknown_page', error: `ops[${i}]: unknown page "${op.pageId}".` };
          page.layout = op.layout;
          affected.push(page.id);
          break;
        }
        case 'set-presentation': {
          const page = draft.pages.find((entry) => entry.id === op.pageId);
          if (!page) return { ok: false, code: 'unknown_page', error: `ops[${i}]: unknown page "${op.pageId}".` };
          page.presentation = clone(op.presentation);
          affected.push(page.id);
          break;
        }
        case 'add-block': {
          const page = draft.pages.find((entry) => entry.id === op.pageId);
          if (!page) return { ok: false, code: 'unknown_page', error: `ops[${i}]: unknown page "${op.pageId}".` };
          const idx = op.index === undefined ? page.blocks.length : Math.min(op.index, page.blocks.length);
          const nextBlock = clone(op.block);
          page.blocks.splice(idx, 0, nextBlock);
          if (typeof nextBlock.id === 'string') affected.push(nextBlock.id);
          break;
        }
        case 'update-block': {
          const page = draft.pages.find((entry) => entry.id === op.pageId);
          if (!page) return { ok: false, code: 'unknown_page', error: `ops[${i}]: unknown page "${op.pageId}".` };
          const block = page.blocks.find((entry) => entry.id === op.blockId);
          if (!block) return { ok: false, code: 'unknown_block', error: `ops[${i}]: unknown block "${op.blockId}" on page "${op.pageId}".` };
          if (block.kind === 'living-scene' && Object.prototype.hasOwnProperty.call(op.props, 'sceneId')) {
            // Living-scene previews and full-block updates replace the closed
            // prop set so a stale preset or control from the previous scene
            // can never leak into the new trusted scene.
            block.props = clone(op.props) as unknown as typeof block.props;
          } else {
            block.props = { ...(block.props as unknown as Record<string, unknown>), ...clone(op.props) } as unknown as typeof block.props;
          }
          if (op.region !== undefined) block.region = op.region;
          affected.push(block.id);
          break;
        }
        case 'remove-block': {
          const page = draft.pages.find((entry) => entry.id === op.pageId);
          if (!page) return { ok: false, code: 'unknown_page', error: `ops[${i}]: unknown page "${op.pageId}".` };
          const index = page.blocks.findIndex((entry) => entry.id === op.blockId);
          if (index === -1) return { ok: false, code: 'unknown_block', error: `ops[${i}]: unknown block "${op.blockId}" on page "${op.pageId}".` };
          page.blocks.splice(index, 1);
          affected.push(op.blockId);
          break;
        }
        case 'reorder-block': {
          const page = draft.pages.find((entry) => entry.id === op.pageId);
          if (!page) return { ok: false, code: 'unknown_page', error: `ops[${i}]: unknown page "${op.pageId}".` };
          const fromIndex = page.blocks.findIndex((entry) => entry.id === op.blockId);
          if (fromIndex === -1) return { ok: false, code: 'unknown_block', error: `ops[${i}]: unknown block "${op.blockId}" on page "${op.pageId}".` };
          const [moved] = page.blocks.splice(fromIndex, 1);
          const target = Math.min(op.toIndex, page.blocks.length);
          page.blocks.splice(target, 0, moved!);
          affected.push(op.blockId);
          break;
        }
        case 'set-theme': {
          if (op.pageId) {
            const page = draft.pages.find((entry) => entry.id === op.pageId);
            if (!page) return { ok: false, code: 'unknown_page', error: `ops[${i}]: unknown page "${op.pageId}".` };
            page.theme = clone(op.theme);
            affected.push(page.id);
          } else {
            draft.theme = clone(op.theme);
            affected.push('theme');
          }
          break;
        }
        case 'set-looks': {
          if (op.looks.length > 0) draft.looks = clone(op.looks);
          else delete draft.looks;
          affected.push('looks');
          break;
        }
        case 'patch-scene': {
          const page = draft.pages.find((entry) => entry.id === op.pageId);
          if (!page) return { ok: false, code: 'unknown_page', error: `ops[${i}]: unknown page "${op.pageId}".` };
          const block = page.blocks.find((entry) => entry.id === op.blockId);
          if (!block || block.kind !== 'living-scene') {
            return { ok: false, code: 'unknown_block', error: `ops[${i}]: unknown living-scene block "${op.blockId}" on page "${op.pageId}".` };
          }
          if (op.sceneId !== undefined && op.sceneId !== block.props.sceneId) {
            block.props.sceneId = op.sceneId;
            delete (block.props as unknown as Record<string, unknown>).preset;
            delete (block.props as unknown as Record<string, unknown>).params;
            delete (block.props as unknown as Record<string, unknown>).control;
          }
          if (op.preset !== undefined) block.props.preset = op.preset;
          if (op.title !== undefined) block.props.title = op.title;
          if (op.caption !== undefined) block.props.caption = op.caption;
          if (op.illustrative !== undefined) block.props.illustrative = op.illustrative;
          if (op.source !== undefined) block.props.source = op.source;
          if (op.aspectRatio !== undefined) block.props.aspectRatio = op.aspectRatio;
          if (op.background !== undefined) block.props.background = op.background;
          if (op.params) {
            if (op.preset !== undefined) block.props.params = clone(op.params) as Record<string, number | boolean | string>;
            else block.props.params = { ...block.props.params, ...clone(op.params) } as Record<string, number | boolean | string>;
          } else if (op.preset !== undefined) {
            // A preset change without explicit params resets to the preset defaults.
            delete (block.props as unknown as Record<string, unknown>).params;
          }
          if (op.playback) block.props.playback = { ...block.props.playback, ...clone(op.playback) } as typeof block.props.playback;
          if (op.transition) {
            block.props.transition = { ...block.props.transition, ...clone(op.transition) } as typeof block.props.transition;
          }
          if (op.action) {
            const existingSeq = Number((block.props as unknown as Record<string, any>).control?.sequence) || 0;
            if (op.action === 'pause') {
              block.props.playback.playing = false;
            } else if (op.action === 'resume') {
              block.props.playback.playing = true;
            } else if (op.action === 'step') {
              block.props.playback.playing = false;
              block.props.control = {
                verb: 'step',
                sequence: Math.min(2147483647, existingSeq + 1),
                deltaSeconds: op.stepSeconds ?? 1 / 30,
              };
            } else {
              block.props.control = {
                verb: op.action,
                sequence: Math.min(2147483647, existingSeq + 1),
              };
            }
          }
          affected.push(block.id);
          break;
        }
        case 'patch-3d': {
          const page = draft.pages.find((entry) => entry.id === op.pageId);
          if (!page) return { ok: false, code: 'unknown_page', error: `ops[${i}]: unknown page "${op.pageId}".` };
          const block = page.blocks.find((entry) => entry.id === op.blockId);
          if (!block || block.kind !== 'scene-3d') {
            return { ok: false, code: 'unknown_block', error: `ops[${i}]: unknown scene-3d block "${op.blockId}" on page "${op.pageId}".` };
          }
          if (op.camera) block.props.camera = { ...block.props.camera, ...clone(op.camera) };
          if (op.animation) block.props.animation = { ...(block.props.animation ?? {}), ...clone(op.animation) };
          if (op.axes) block.props.axes = { ...(block.props.axes ?? {}), ...clone(op.axes) };
          if (op.grid) block.props.grid = { ...(block.props.grid ?? {}), ...clone(op.grid) };
          if (op.removeObjectIds && op.removeObjectIds.length > 0) {
            const drop = new Set(op.removeObjectIds);
            block.props.objects = block.props.objects.filter((o) => !drop.has(o.id));
          }
          if (op.upsertObjects) {
            for (const rawUpsert of op.upsertObjects) {
              if (!isPlainObject(rawUpsert) || typeof rawUpsert.id !== 'string') {
                return { ok: false, code: 'validation_failed', error: `ops[${i}].upsertObjects entries require a string id.` };
              }
              const idx = block.props.objects.findIndex((o) => o.id === rawUpsert.id);
              if (idx === -1) {
                block.props.objects.push(clone(rawUpsert) as unknown as Scene3DObjectSpec);
              } else {
                const existing = block.props.objects[idx]!;
                const patch = clone(rawUpsert);
                const merged: Record<string, unknown> = {
                  ...existing,
                  ...patch,
                  ...(isPlainObject(patch.material)
                    ? { material: { ...(existing.material ?? {}), ...patch.material } }
                    : {}),
                  ...(isPlainObject(patch.size)
                    ? { size: { ...(existing.size ?? {}), ...patch.size } }
                    : {}),
                  ...(isPlainObject(patch.motion)
                    ? {
                        motion: {
                          ...(existing.motion ?? {}),
                          ...patch.motion,
                          ...(isPlainObject(patch.motion.orbit)
                            ? { orbit: { ...(existing.motion?.orbit ?? {}), ...patch.motion.orbit } }
                            : {}),
                          ...(isPlainObject(patch.motion.bob)
                            ? { bob: { ...(existing.motion?.bob ?? {}), ...patch.motion.bob } }
                            : {}),
                        },
                      }
                    : {}),
                };
                block.props.objects[idx] = merged as unknown as Scene3DObjectSpec;
              }
            }
          }
          affected.push(block.id);
          break;
        }
      }
    }

    const validated = validateWebStageDocument(draft, {
      declaredMedia,
      allowCustomCode: customCodeOptIn,
    });
    if (!validated.ok) {
      return {
        ok: false,
        code: 'validation_failed',
        error: validated.findings.map((f) => f.message).join('; '),
        findings: validated.findings,
      };
    }
    const resolvedPage = validated.document.pages.some((p) => p.id === nextPageId)
      ? nextPageId
      : validated.document.initialPageId;
    return {
      ok: true,
      document: validated.document,
      nextPageId: resolvedPage,
      affectedIds: [...new Set(affected)],
    };
  };

  const runTransaction = (
    raw: unknown,
    safety: WebStageSafety,
    mode: 'direct' | 'authoring' | 'preview',
    review?: CustomCodeApprovalOptions,
  ): WebStageMutationResult => {
    if (!featureEnabled) return fail('disabled', 'Web Stage is disabled (set WEB_STAGE_ENABLED=1).');
    if (!activeDoc) return fail('inactive', 'No Web Stage production is active.');
    if (safety.stopped) return fail('stopped', 'Emergency STOP is latched.');

    const parsed = parseTransaction(raw);
    if (!parsed.ok) return fail('invalid_transaction', parsed.error);
    const tx = parsed.tx;

    if (!sameScope(tx.scope, currentScope)) {
      return fail('stale_scope', 'Transaction scope does not match the active production, revision, epoch or session generation.');
    }
    if (appliedTransactionSet.has(tx.transactionId)) {
      return fail('duplicate_transaction', `Transaction "${tx.transactionId}" was already applied.`);
    }

    const commitDirect = mode === 'direct' || (mode === 'authoring' && direct);
    const expectedBase = !commitDirect && pendingDoc !== null && pendingRevision !== null ? pendingRevision : webRevision;
    if (tx.baseRevision !== expectedBase) {
      return fail('stale_revision', `Expected baseRevision ${expectedBase}, got ${tx.baseRevision}.`);
    }

    const sourceDoc = !commitDirect && pendingDoc !== null ? pendingDoc : activeDoc;
    const sourcePageId = (!commitDirect && pendingActivePageId) || activePageId || sourceDoc.initialPageId;
    const executed = executeOps(sourceDoc, sourcePageId, tx.ops);
    if (!executed.ok) {
      activeDoc = lastGoodDoc ? clone(lastGoodDoc) : activeDoc;
      return fail(executed.code, executed.error, executed.findings);
    }

    const touchedCustomCode = diffCustomCodeBlocks(sourceDoc, executed.document);
    const pendingCustomReview = diffCustomCodeBlocks(activeDoc, executed.document);

    // Slice 4 (#48) governance:
    // - Direct AI authoring can NEVER publish new or modified custom-code blocks.
    // - Direct Director transactions adding/modifying custom-code require explicit
    //   code review & matching SHA-256 digest confirmation.
    if (mode === 'authoring' && commitDirect && touchedCustomCode.length > 0) {
      return fail(
        'custom_code_direct_forbidden',
        'Direct mode cannot publish custom-code blocks; disable Direct mode to draft in Preview for Director code review and exact-revision approval.',
        undefined,
        touchedCustomCode,
      );
    }
    if (mode === 'direct' && pendingCustomReview.length > 0) {
      const checked = verifyCustomCodeApproval(pendingCustomReview, review);
      if (!checked.ok) {
        return fail('custom_code_review_required', checked.error, undefined, pendingCustomReview);
      }
    }

    recordTransactionId(tx.transactionId);

    if (commitDirect) {
      pushHistory(approvedHistory, activeDoc, activePageId ?? activeDoc.initialPageId, webRevision);
      activeDoc = executed.document;
      lastGoodDoc = clone(executed.document);
      activePageId = executed.nextPageId;
      pendingDoc = null;
      pendingRevision = null;
      pendingActivePageId = null;
      sanitizeFocus();
      pendingHistory.length = 0;
      webRevision += 1;
      lastGoodRevision = webRevision;
      const snapshot = publish('transaction', tx.transactionId);
      return {
        ok: true,
        changed: true,
        webRevision,
        approvedRevision: webRevision,
        pendingRevision: null,
        direct: true,
        approvalRequired: false,
        seq,
        activePageId,
        affectedIds: executed.affectedIds,
        snapshot,
      };
    }

    // Preview mode: keep private pending draft isolated from audience stage!
    if (pendingDoc !== null && pendingRevision !== null) {
      pushHistory(pendingHistory, pendingDoc, pendingActivePageId ?? pendingDoc.initialPageId, pendingRevision);
    }
    pendingDoc = executed.document;
    pendingActivePageId = executed.nextPageId;
    pendingRevision = (pendingRevision ?? webRevision) + 1;
    return {
      ok: true,
      changed: true,
      webRevision,
      approvedRevision: webRevision,
      pendingRevision,
      direct: false,
      approvalRequired: true,
      ...(pendingCustomReview.length > 0
        ? { customCodeReviewRequired: true, customCodeReview: pendingCustomReview }
        : {}),
      seq,
      activePageId: pendingActivePageId,
      affectedIds: executed.affectedIds,
      snapshot: buildSnapshot('snapshot'),
    };
  };

  return {
    enabled: () => featureEnabled,
    customCodeEnabled: () => customCodeOptIn,
    active: () => featureEnabled && activeDoc !== null,
    scope: () => ({ ...currentScope }),
    directMode: () => direct,
    setDirectMode(value) {
      direct = value === true;
      return direct;
    },
    workingDraftInspection: () => workingDraftInspect,
    setWorkingDraftInspection(value) {
      workingDraftInspect = value === true;
      return workingDraftInspect;
    },
    publicState: () => buildSnapshot('snapshot'),
    directorState: () => {
      const isActive = featureEnabled && activeDoc !== null;
      return {
        enabled: featureEnabled,
        customCodeEnabled: customCodeOptIn,
        active: isActive,
        webRevision,
        approvedRevision: webRevision,
        pendingRevision: isActive ? pendingRevision : null,
        hasPending: isActive && pendingDoc !== null,
        pendingActivePageId: isActive ? pendingActivePageId : null,
        focusedBlockId: isActive ? focusedBlockId : null,
        direct,
        workingDraftInspection: workingDraftInspect,
        approvedHistoryCount: approvedHistory.length,
        pendingHistoryCount: pendingHistory.length,
        customCodeReview: isActive && pendingDoc ? diffCustomCodeBlocks(activeDoc, pendingDoc) : [],
        seq,
        scope: { ...currentScope },
        activePageId: isActive ? activePageId : null,
        lastGoodRevision,
        pages: isActive ? summarizePages(activeDoc) : [],
        pendingPages: isActive ? summarizePages(pendingDoc) : [],
        document: isActive && activeDoc ? clone(activeDoc) : null,
        pendingDocument: isActive && pendingDoc ? clone(pendingDoc) : null,
      };
    },
    briefing() {
      if (!featureEnabled || !activeDoc) return null;
      const activePage = activeDoc.pages.find((p) => p.id === activePageId) ?? activeDoc.pages[0];
      if (!activePage) return null;
      const pages = summarizePages(activeDoc);
      const list = pages.map((p) => `${p.id} ("${p.title}", ${p.layout}, ${p.blockCount} blocks)`).join('; ');
      return {
        revision: webRevision,
        activePageId: activePage.id,
        activePageTitle: activePage.title,
        pageCount: pages.length,
        pages,
        summary: `Active page "${activePage.id}" (${activePage.title}, ${activePage.layout}) of ${pages.length} page(s): ${list}.`,
      };
    },
    isDeclaredMedia: (relPath) => featureEnabled && activeDoc !== null && declaredMedia.has(relPath),

    loadProduction({ scope, document, declaredMedia: mediaList, activeSceneId }) {
      const wasActive = featureEnabled && activeDoc !== null;
      currentScope = { ...scope };
      appliedTransactionIds.length = 0;
      appliedTransactionSet.clear();
      pendingDoc = null;
      pendingRevision = null;
      pendingActivePageId = null;
      focusedBlockId = null;
      pendingHistory.length = 0;
      approvedHistory.length = 0;
      workingDraftInspect = false;

      if (!featureEnabled || !document || (!customCodeOptIn && hasCustomCodeBlocks(document))) {
        activeDoc = null;
        lastGoodDoc = null;
        activePageId = null;
        declaredMedia = new Set();
        webRevision += 1;
        lastGoodRevision = webRevision;
        if (wasActive) return publish('deactivate');
        return buildSnapshot('deactivate');
      }

      activeDoc = clone(document);
      lastGoodDoc = clone(document);
      declaredMedia = new Set(mediaList ?? collectWebStageMediaPaths(activeDoc));
      const matchedScene = activeSceneId
        ? activeDoc.pages.find((page) => page.sceneId === activeSceneId || page.id === activeSceneId)
        : null;
      activePageId = matchedScene?.id ?? activeDoc.initialPageId;
      lastSyncedSceneId = activeSceneId ?? matchedScene?.sceneId ?? null;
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
      // Only follow genuine scene navigation changes — non-navigation stage
      // transitions (mode: discuss/explore/eli, mute, canvas cues, clear-emergency)
      // must NOT pull the presenter off an unbound Web Stage page!
      if (stage.sceneId === lastSyncedSceneId) return false;
      lastSyncedSceneId = stage.sceneId;
      const target = activeDoc.pages.find((page) => page.sceneId === stage.sceneId || page.id === stage.sceneId);
      if (!target || target.id === activePageId) return false;
      activePageId = target.id;
      focusedBlockId = null;
      webRevision += 1;
      lastGoodRevision = webRevision;
      publish('stage-sync');
      return true;
    },

    navigate(pageId, safety) {
      if (!featureEnabled) return fail('disabled', 'Web Stage is disabled (set WEB_STAGE_ENABLED=1).');
      if (!activeDoc) return fail('inactive', 'No Web Stage production is active.');
      if (safety.stopped) return fail('stopped', 'Emergency STOP is latched.');
      const target = activeDoc.pages.find((page) => page.id === pageId);
      if (!target) return fail('unknown_page', `Unknown Web Stage page "${pageId}".`);
      if (activePageId === target.id) {
        return {
          ok: true,
          changed: false,
          webRevision,
          approvedRevision: webRevision,
          pendingRevision,
          direct: true,
          approvalRequired: false,
          seq,
          activePageId,
          affectedIds: [target.id],
          snapshot: buildSnapshot('navigate'),
        };
      }
      activePageId = target.id;
      focusedBlockId = null;
      webRevision += 1;
      lastGoodRevision = webRevision;
      const snapshot = publish('navigate');
      return {
        ok: true,
        changed: true,
        webRevision,
        approvedRevision: webRevision,
        pendingRevision,
        direct: true,
        approvalRequired: false,
        seq,
        activePageId,
        affectedIds: [target.id],
        snapshot,
      };
    },

    setCanvasFocus(blockId, safety) {
      if (!featureEnabled) return fail('disabled', 'Web Stage is disabled (set WEB_STAGE_ENABLED=1).');
      if (!activeDoc) return fail('inactive', 'No Web Stage production is active.');
      if (safety.stopped) return fail('stopped', 'Emergency STOP is latched.');
      const page = activeDoc.pages.find((entry) => entry.id === activePageId);
      if (!page) return fail('unknown_page', 'No active Web Stage page.');

      if (blockId !== null) {
        const block = page.blocks.find((entry) => entry.id === blockId && isFocusableBlock(entry));
        if (!block) {
          return fail('unknown_block', `No focusable svg-canvas, scene-3d or living-scene block "${blockId}" exists on active page "${page.id}".`);
        }
      }
      if (focusedBlockId === blockId) {
        return {
          ok: true,
          changed: false,
          webRevision,
          approvedRevision: webRevision,
          pendingRevision,
          direct: true,
          approvalRequired: false,
          seq,
          activePageId,
          affectedIds: blockId ? [blockId] : [],
          snapshot: buildSnapshot('focus'),
        };
      }
      focusedBlockId = blockId;
      webRevision += 1;
      lastGoodRevision = webRevision;
      const snapshot = publish('focus');
      return {
        ok: true,
        changed: true,
        webRevision,
        approvedRevision: webRevision,
        pendingRevision,
        direct: true,
        approvalRequired: false,
        seq,
        activePageId,
        affectedIds: blockId ? [blockId] : [page.id],
        snapshot,
      };
    },

    applyTransaction: (raw, safety, review) => runTransaction(raw, safety, 'direct', review),
    applyAuthoringPatch: (raw, safety) => runTransaction(raw, safety, 'authoring'),
    applyPreviewTransaction: (raw, safety) => runTransaction(raw, safety, 'preview'),

    approve(expectedRevision, safety, review) {
      if (!featureEnabled) return fail('disabled', 'Web Stage is disabled.');
      if (!activeDoc) return fail('inactive', 'No Web Stage production is active.');
      if (safety.stopped) return fail('stopped', 'Emergency STOP is latched.');
      if (!pendingDoc || pendingRevision === null) return fail('no_pending', 'There is no pending Web Stage draft to approve.');
      if (expectedRevision !== pendingRevision) {
        return fail('stale_revision', `Pending draft is at revision ${pendingRevision}, not ${expectedRevision}.`);
      }
      const reviewItems = diffCustomCodeBlocks(activeDoc, pendingDoc);
      if (reviewItems.length > 0) {
        if (!customCodeOptIn) {
          return fail('custom_code_disabled', 'Custom-code execution is disabled (set WEB_STAGE_CUSTOM_CODE_ENABLED=1).', undefined, reviewItems);
        }
        const checked = verifyCustomCodeApproval(reviewItems, review);
        if (!checked.ok) {
          return fail('custom_code_review_required', checked.error, undefined, reviewItems);
        }
      }
      pushHistory(approvedHistory, activeDoc, activePageId ?? activeDoc.initialPageId, webRevision);
      activeDoc = clone(pendingDoc);
      lastGoodDoc = clone(pendingDoc);
      activePageId = pendingActivePageId ?? activeDoc.initialPageId;
      webRevision = Math.max(webRevision + 1, pendingRevision);
      lastGoodRevision = webRevision;
      pendingDoc = null;
      pendingRevision = null;
      pendingActivePageId = null;
      sanitizeFocus();
      pendingHistory.length = 0;
      const snapshot = publish('approve');
      return {
        ok: true,
        changed: true,
        webRevision,
        approvedRevision: webRevision,
        pendingRevision: null,
        direct: false,
        approvalRequired: false,
        seq,
        activePageId,
        affectedIds: activePageId ? [activePageId] : [],
        snapshot,
      };
    },

    reject() {
      const cleared = pendingDoc !== null;
      pendingDoc = null;
      pendingRevision = null;
      pendingActivePageId = null;
      pendingHistory.length = 0;
      return { ok: true, cleared, approvedRevision: webRevision, pendingRevision: null };
    },

    undo(safety) {
      if (!featureEnabled) return fail('disabled', 'Web Stage is disabled.');
      if (!activeDoc) return fail('inactive', 'No Web Stage production is active.');
      if (safety.stopped) return fail('stopped', 'Emergency STOP is latched.');
      const previous = approvedHistory.pop();
      if (!previous) return fail('no_history', 'No prior approved Web Stage revision is available to undo.');
      activeDoc = clone(previous.document);
      lastGoodDoc = clone(previous.document);
      activePageId = previous.activePageId;
      webRevision += 1;
      lastGoodRevision = webRevision;
      const snapshot = publish('undo');
      return {
        ok: true,
        changed: true,
        webRevision,
        approvedRevision: webRevision,
        pendingRevision,
        direct: true,
        approvalRequired: false,
        seq,
        activePageId,
        affectedIds: activePageId ? [activePageId] : [],
        snapshot,
      };
    },

    undoPending(safety) {
      if (!featureEnabled) return fail('disabled', 'Web Stage is disabled.');
      if (!activeDoc) return fail('inactive', 'No Web Stage production is active.');
      if (safety.stopped) return fail('stopped', 'Emergency STOP is latched.');
      if (!pendingDoc || pendingRevision === null) return fail('no_pending', 'There is no pending Web Stage draft to undo.');
      const previous = pendingHistory.pop();
      if (!previous) {
        // Reverting the first pending step clears the pending draft cleanly without touching approved.
        pendingDoc = null;
        pendingRevision = null;
        pendingActivePageId = null;
        return {
          ok: true,
          changed: true,
          webRevision,
          approvedRevision: webRevision,
          pendingRevision: null,
          direct: false,
          approvalRequired: false,
          seq,
          activePageId,
          affectedIds: [],
          snapshot: buildSnapshot('snapshot'),
        };
      }
      pendingDoc = clone(previous.document);
      pendingActivePageId = previous.activePageId;
      pendingRevision = Math.max((pendingRevision ?? webRevision) + 1, previous.revision + 1);
      return {
        ok: true,
        changed: true,
        webRevision,
        approvedRevision: webRevision,
        pendingRevision,
        direct: false,
        approvalRequired: true,
        seq,
        activePageId: pendingActivePageId,
        affectedIds: pendingActivePageId ? [pendingActivePageId] : [],
        snapshot: buildSnapshot('snapshot'),
      };
    },
  };
}
