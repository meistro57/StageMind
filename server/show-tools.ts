import { createHash, randomBytes } from 'node:crypto';
import { canvasStepsFor } from './canvas.ts';
import { inspectDrawing } from './drawing-inspection.ts';
import type { Deck, StageState } from './stage.ts';
import type { Command } from './stage.ts';
import type { VisualDocument } from './visual.ts';
import type { CanvasPatch, LiveCanvasController, LiveSafety, LiveScope, PatchResult } from './live-visual.ts';
import {
  WEB_STAGE_ACCENTS,
  WEB_STAGE_BLOCK_KINDS,
  WEB_STAGE_CUSTOM_CODE_KIND,
  WEB_STAGE_DENSITIES,
  WEB_STAGE_LAYOUTS,
  WEB_STAGE_MOTIONS,
  WEB_STAGE_PRESENTATION_MODES,
  WEB_STAGE_RADII,
  WEB_STAGE_SANDBOX_LIBRARIES,
  WEB_STAGE_SURFACES,
  WEB_STAGE_THEMES,
  WEB_STAGE_TYPOGRAPHIES,
  type WebStageController,
} from './web-stage.ts';
import { livingSceneToolCatalog } from './living-scenes.ts';

export const SHOW_TOOL_NAMES = [
  'read_show_state',
  'read_show_outline',
  'read_live_canvas',
  'read_web_stage',
  'request_show_action',
  'canvas-patch',
  'web_stage_patch',
] as const;
export type ShowToolName = (typeof SHOW_TOOL_NAMES)[number];

export const READ_ONLY_SHOW_TOOLS: readonly ShowToolName[] = [
  'read_show_state',
  'read_show_outline',
  'read_live_canvas',
  'read_web_stage',
];

export const SHOW_ACTION_NAMES = [
  'next',
  'previous',
  'goto-scene',
  'mode',
  'canvas-set',
  'canvas-reveal',
  'canvas-clear',
  'live-canvas-undo',
  'live-canvas-pending-undo',
  'live-canvas-clear',
  'web-stage-navigate',
  'web-stage-undo',
  'web-stage-pending-undo',
  'web-stage-focus-canvas',
  'web-stage-exit-focus',
] as const;
export type ShowActionName = (typeof SHOW_ACTION_NAMES)[number];

export const MAX_TOOL_RESULT_BYTES = 8192;
export const MAX_TOOL_ARGUMENT_BYTES = 16 * 1024;
export const MAX_TOOL_CALL_ID_LENGTH = 128;
export const DEFAULT_MAX_CALLS_PER_GRANT = 64;
const MAX_REPLAY_KEYS = 500;
const MAX_TOOL_STRING_CHARS = 1200;

export const SHOW_TOOL_DEFINITIONS = [
  {
    type: 'function' as const,
    name: 'read_show_state',
    strict: true,
    description: 'Read the current show state from structured data only: active production/cartridge identity and revision, authorised cartridge briefing, current scene id/title/content, position and scene count, stage mode/mute/STOP, current visual/canvas and Web Stage metadata, available stage actions, and speaker notes only when the Director explicitly disclosed them. It does not see rendered pixels or images. Read-only.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    type: 'function' as const,
    name: 'read_show_outline',
    strict: true,
    description: 'Read the active show outline: scene ids and titles only. Read-only; no speaker notes and no visual perception.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    type: 'function' as const,
    name: 'read_live_canvas',
    strict: true,
    description: 'Read the live canvas scope, explicit source and revision, bounded drawing inspection and summary. Defaults to the approved source. Pending working-draft inspection requires explicit Director authorization and is refused otherwise. Private notes are never returned.',
    parameters: {
      type: 'object',
      properties: {
        source: { type: 'string', enum: ['approved', 'pending'], description: 'Document source to inspect. Defaults to approved. Pending requires Director-authorized working-draft inspection.' },
        revision: { type: 'number', description: 'Expected revision of the selected source. If the source has moved, the read is refused as stale.' },
      },
      additionalProperties: false,
    },
  },
  {
    type: 'function' as const,
    name: 'canvas-patch',
    strict: true,
    description: 'Request a bounded canvas patch. Pending by default; the director must approve the exact revision. STOP and production/session fencing outrank this.',
    parameters: {
      type: 'object',
      properties: {
        baseRevision: { type: 'number', description: 'Current canvas revision (pendingRevision if a pending draft exists, otherwise approvedRevision).' },
        requestId: { type: 'string', description: 'Unique bounded request id matching [A-Za-z0-9_.:-]{1,100}.' },
        ops: {
          type: 'array',
          description: '1-20 validated operations.',
          items: {
            type: 'object',
            properties: {
              op: { type: 'string', enum: ['add', 'update', 'remove', 'reorder'] },
              element: {
                type: 'object',
                description: 'For add: a complete bounded sketch element. MUST include a unique "id" and valid "kind" plus geometry: rect {x,y,w,h}; circle {cx,cy,r}; ellipse {cx,cy,rx,ry}; line {x1,y1,x2,y2}; polyline {points:[{x,y}]}; path {d}; text {x,y,text,size?}; group {children}. Every element id must be unique lowercase [a-z0-9._-]. Colours: accent, ok, danger, paper, dim, ink, muted, transparent, sun, amber, gold. Keep geometry inside 1280x400.',
                properties: {
                  id: { type: 'string', description: 'Unique stable element id.' },
                  kind: { type: 'string', enum: ['rect', 'circle', 'ellipse', 'line', 'polyline', 'path', 'text', 'group'] },
                  x: { type: 'number' },
                  y: { type: 'number' },
                  w: { type: 'number' },
                  h: { type: 'number' },
                  cx: { type: 'number' },
                  cy: { type: 'number' },
                  r: { type: 'number' },
                  rx: { type: 'number' },
                  ry: { type: 'number' },
                  x1: { type: 'number' },
                  y1: { type: 'number' },
                  x2: { type: 'number' },
                  y2: { type: 'number' },
                  d: { type: 'string' },
                  points: { type: 'array', items: { type: 'object' } },
                  text: { type: 'string' },
                  size: { type: 'number' },
                  align: { type: 'string', enum: ['start', 'middle', 'end'] },
                  fill: { type: 'string' },
                  stroke: { type: 'string' },
                  color: { type: 'string' },
                  strokeWidth: { type: 'number' },
                  children: { type: 'array', items: { type: 'object' } },
                },
                required: ['id', 'kind'],
              },
              index: { type: 'number' },
              id: { type: 'string', description: 'Existing element id for update/remove/reorder.' },
              patch: { type: 'object', description: 'For update: allowed property changes (fill, stroke, color, x, y, w, h, text, size, transform, etc.).' },
              toIndex: { type: 'number' },
            },
            required: ['op'],
          },
        },
      },
      required: ['baseRevision', 'requestId', 'ops'],
      additionalProperties: false,
    },
  },
  {
    type: 'function' as const,
    name: 'read_web_stage',
    strict: true,
    description: 'Read the active Web Stage presentation: approved or Director-authorized pending draft, active page, block IDs, available trusted component kinds, layout roles, semantic theme tokens and current revision. Read-only; never returns speaker notes or private briefings.',
    parameters: {
      type: 'object',
      properties: {
        source: { type: 'string', enum: ['approved', 'pending'], description: 'Document source to inspect. Defaults to approved. Pending requires explicit Director authorization.' },
        pageId: { type: 'string', description: 'Optional page id to inspect in detail; defaults to the active page.' },
        revision: { type: 'number', description: 'Optional expected revision of the selected source; refuses as stale if moved.' },
      },
      additionalProperties: false,
    },
  },
  {
    type: 'function' as const,
    name: 'web_stage_patch',
    strict: true,
    description: 'Submit an atomic, typed Web Stage patch (1-20 ops: add-page, update-page, remove-page, reorder-page, set-layout, set-presentation, navigate, add-block, update-block, remove-block, reorder-block, set-theme, patch-3d, patch-scene). patch-scene can select a trusted Living Worlds scene, presets, bounded parameters, playback speed/playing, transition style/duration and pause/resume/step/replay/reset actions; set-presentation switches between showcase, cinematic and overlay layouts with bounded overlay text. Writes to a private pending draft by default unless Direct mode is explicitly enabled by the Director. Only trusted declarative component kinds (including bounded living-scene worlds) are allowed; arbitrary HTML/CSS/JS is refused. Non-illustrative charts/metrics/3D scenes must declare a source.',
    parameters: {
      type: 'object',
      properties: {
        baseRevision: { type: 'number', description: 'Exact base revision (pendingRevision if a pending draft exists in Preview mode, otherwise approvedRevision).' },
        requestId: { type: 'string', description: 'Unique bounded idempotency request id matching [A-Za-z0-9_.:-]{1,100}.' },
        ops: {
          type: 'array',
          description: '1-20 atomic validated Web Stage operations.',
          items: {
            type: 'object',
            properties: {
              op: {
                type: 'string',
                enum: ['navigate', 'add-page', 'update-page', 'remove-page', 'reorder-page', 'set-layout', 'set-presentation', 'add-block', 'update-block', 'remove-block', 'reorder-block', 'set-theme', 'patch-3d', 'patch-scene'],
              },
              pageId: { type: 'string' },
              blockId: { type: 'string' },
              page: { type: 'object' },
              block: { type: 'object' },
              props: { type: 'object' },
              region: { type: 'string' },
              layout: { type: 'string' },
              template: { type: 'string' },
              title: { type: 'string' },
              subtitle: { type: 'string' },
              eyebrow: { type: 'string' },
              theme: { type: 'object' },
              camera: { type: 'object' },
              animation: { type: 'object' },
              axes: { type: 'object' },
              grid: { type: 'object' },
              upsertObjects: { type: 'array', items: { type: 'object' } },
              removeObjectIds: { type: 'array', items: { type: 'string' } },
              sceneId: { type: 'string', description: 'For patch-scene: trusted Living Worlds scene id to select.' },
              preset: { type: 'string', description: 'For patch-scene: named Living Worlds preset id.' },
              caption: { type: 'string' },
              illustrative: { type: 'boolean' },
              source: { type: 'string' },
              aspectRatio: { type: 'string' },
              background: { type: 'string' },
              params: { type: 'object', description: 'For patch-scene: bounded scene parameter overrides validated against the trusted scene registry.' },
              playback: { type: 'object', description: 'For patch-scene: playing, speed, maxFps and seed bounds.' },
              transition: { type: 'object', description: 'For patch-scene: supported transition style and durationMs (0-8000).' },
              action: { type: 'string', enum: ['pause', 'resume', 'step', 'replay', 'reset'], description: 'For patch-scene: bounded playback action.' },
              stepSeconds: { type: 'number', description: 'For patch-scene with action step: 0.016-0.5 seconds.' },
              presentation: { type: 'object', description: 'For set-presentation or update-page: { mode: showcase|cinematic|overlay, title?, subtitle?, caption?, appearance?: fade|rise|none, durationMs?: 0-600000, fadeMs?: 0-5000 }.' },
              index: { type: 'number' },
              toIndex: { type: 'number' },
            },
            required: ['op'],
          },
        },
      },
      required: ['baseRevision', 'requestId', 'ops'],
      additionalProperties: false,
    },
  },
  {
    type: 'function' as const,
    name: 'request_show_action',
    strict: true,
    description: 'Request one allowlisted show action. Human control and STOP always outrank this. Supports deck/canvas controls, live-canvas undo/clear, and Web Stage navigation/undo (web-stage-navigate with pageId, web-stage-undo, web-stage-pending-undo). Supply only action plus the single parameter it requires.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: [...SHOW_ACTION_NAMES] },
        sceneId: { type: 'string', description: 'Only for action goto-scene; omit otherwise.' },
        pageId: { type: 'string', description: 'Only for action web-stage-navigate; omit otherwise.' },
        blockId: { type: 'string', description: 'Optional svg-canvas block id for action web-stage-focus-canvas; omit otherwise.' },
        mode: { type: 'string', enum: ['slides', 'discuss', 'demo', 'eli', 'break'], description: 'Only for action mode; omit otherwise.' },
        documentId: { type: 'string', description: 'Only for action canvas-set; omit otherwise.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
];

export interface ShowToolProductionInfo {
  id: string;
  revision: number;
  title: string;
  sceneCount?: number;
  visualCount?: number;
  cueCount?: number;
  visualIds?: string[];
}

export interface ShowToolDeps {
  deck: Deck;
  state: StageState;
  enabled: boolean;
  visuals: VisualDocument[];
  liveCanvas?: LiveCanvasController;
  webStage?: WebStageController;
  liveSafety?: LiveSafety;
  /** Active production/cartridge metadata, read from the production runtime. */
  production?: ShowToolProductionInfo | null;
  /** Authorised cartridge AI briefing for the active production. Never director notes. */
  briefing?: string | null;
  /** Presenter-note disclosure; notes are returned only for explicit 'current'. */
  noteDisclosure?: 'off' | 'current';
  apply(command: Command): { ok: boolean; status: number; body: unknown };
  /** Overrides the controller's current scope for fenced dispatch (grant-owned). */
  scopeOverride?: LiveScope;
}

export interface ShowToolResult {
  ok: boolean;
  result?: unknown;
  error?: string;
  refused?: string;
  code?: string;
  tool?: string;
  callId?: string;
  status?: 'ok' | 'refused' | 'error';
  scope?: LiveScope;
  approvedRevision?: number;
  pendingRevision?: number | null;
  direct?: boolean;
  approvalRequired?: boolean;
  truncated?: boolean;
}

function recordOf(raw: string): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  if (typeof raw !== 'string') return { ok: false, error: 'Arguments must be a JSON object.' };
  if (Buffer.byteLength(raw, 'utf8') > MAX_TOOL_ARGUMENT_BYTES) return { ok: false, error: 'Arguments exceed the size limit.' };
  try {
    const parsed = JSON.parse(raw || '{}') as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
      return { ok: false, error: 'Arguments must be an object.' };
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, error: 'Arguments were not valid JSON.' };
  }
}

const REQUEST_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,100}$/;
const SHOW_MODES = ['slides', 'discuss', 'demo', 'eli', 'break'] as const;

export function validateShowToolArguments(name: string, argumentsValue: unknown): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  if (!(SHOW_TOOL_NAMES as readonly string[]).includes(name)) return { ok: false, error: 'Unknown show tool.' };
  let value: unknown = argumentsValue;
  if (typeof value === 'string') {
    const parsed = recordOf(value);
    if (!parsed.ok) return parsed;
    value = parsed.value;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { ok: false, error: 'Arguments must be an object.' };
  const record = value as Record<string, unknown>;
  if (name === 'read_show_state' || name === 'read_show_outline') {
    if (Object.keys(record).length > 0) return { ok: false, error: `${name} takes no arguments.` };
    return { ok: true, value: record };
  }
  if (name === 'read_live_canvas') {
    const extras = Object.keys(record).filter((key) => !['source', 'revision'].includes(key));
    if (extras.length > 0) return { ok: false, error: 'Only source and revision may be supplied to read_live_canvas.' };
    if (record.source !== undefined && record.source !== 'approved' && record.source !== 'pending')
      return { ok: false, error: 'source must be approved or pending.' };
    if (record.revision !== undefined && (!Number.isInteger(record.revision) || (record.revision as number) < 0))
      return { ok: false, error: 'revision must be a non-negative integer.' };
    return { ok: true, value: record };
  }
  if (name === 'read_web_stage') {
    const extras = Object.keys(record).filter((key) => !['source', 'pageId', 'revision'].includes(key));
    if (extras.length > 0) return { ok: false, error: 'Only source, pageId and revision may be supplied to read_web_stage.' };
    if (record.source !== undefined && record.source !== 'approved' && record.source !== 'pending')
      return { ok: false, error: 'source must be approved or pending.' };
    if (record.pageId !== undefined && (typeof record.pageId !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(record.pageId)))
      return { ok: false, error: 'pageId must be a valid page identifier.' };
    if (record.revision !== undefined && (!Number.isInteger(record.revision) || (record.revision as number) < 0))
      return { ok: false, error: 'revision must be a non-negative integer.' };
    return { ok: true, value: record };
  }
  if (name === 'canvas-patch' || name === 'web_stage_patch') {
    const extras = Object.keys(record).filter((key) => !['baseRevision', 'requestId', 'ops'].includes(key));
    if (extras.length > 0) return { ok: false, error: 'Only baseRevision, requestId and ops may be supplied.' };
    if (!Number.isInteger(record.baseRevision) || (record.baseRevision as number) < 0)
      return { ok: false, error: 'baseRevision must be a non-negative integer.' };
    if (typeof record.requestId !== 'string' || !REQUEST_ID_PATTERN.test(record.requestId))
      return { ok: false, error: 'requestId must match the bounded request id pattern.' };
    if (!Array.isArray(record.ops) || record.ops.length === 0 || record.ops.length > 20)
      return { ok: false, error: 'ops must be an array with 1-20 operations.' };
    for (const op of record.ops) {
      if (!op || typeof op !== 'object' || Array.isArray(op)) return { ok: false, error: 'Every patch op must be an object.' };
    }
    return { ok: true, value: record };
  }
  const action = record.action;
  if (typeof action !== 'string' || !(SHOW_ACTION_NAMES as readonly string[]).includes(action))
    return { ok: false, error: 'Unknown show action.' };
  const extras = Object.keys(record).filter((key) => !['action', 'sceneId', 'pageId', 'blockId', 'mode', 'documentId'].includes(key));
  if (extras.length > 0) return { ok: false, error: 'Only action, sceneId, pageId, blockId, mode and documentId may be supplied.' };
  if (record.sceneId !== undefined && (typeof record.sceneId !== 'string' || !record.sceneId || record.sceneId.length > 128))
    return { ok: false, error: 'sceneId must be a non-empty bounded string.' };
  if (record.pageId !== undefined && (typeof record.pageId !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(record.pageId)))
    return { ok: false, error: 'pageId must be a valid Web Stage page id.' };
  if (record.blockId !== undefined && (typeof record.blockId !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(record.blockId)))
    return { ok: false, error: 'blockId must be a valid Web Stage block id.' };
  if (record.documentId !== undefined && (typeof record.documentId !== 'string' || !record.documentId || record.documentId.length > 128))
    return { ok: false, error: 'documentId must be a non-empty bounded string.' };
  if (record.mode !== undefined && (typeof record.mode !== 'string' || !(SHOW_MODES as readonly string[]).includes(record.mode)))
    return { ok: false, error: 'That mode is not available to AI control.' };
  if (action === 'goto-scene' && typeof record.sceneId !== 'string') return { ok: false, error: 'sceneId is required.' };
  if (action === 'web-stage-navigate' && typeof record.pageId !== 'string') return { ok: false, error: 'pageId is required.' };
  if (action === 'canvas-set' && typeof record.documentId !== 'string') return { ok: false, error: 'documentId is required.' };
  if (action === 'mode' && typeof record.mode !== 'string') return { ok: false, error: 'mode is required.' };
  return { ok: true, value: record };
}

function parseAction(raw: string): { ok: true; action: Record<string, unknown> } | { ok: false; error: string } {
  const validated = validateShowToolArguments('request_show_action', raw);
  if (!validated.ok) return validated;
  return { ok: true, action: validated.value };
}

function collectElementIds(element: unknown, ids: string[], depth = 0): void {
  if (!element || typeof element !== 'object' || depth > 4) return;
  const record = element as Record<string, unknown>;
  if (Array.isArray(record.children)) {
    for (const child of record.children.slice(0, 40)) collectElementIds(child, ids, depth + 1);
  }
  if (typeof record.id === 'string' && record.id) ids.push(record.id);
}

function affectedIdsFromOps(ops: unknown): string[] {
  if (!Array.isArray(ops)) return [];
  const ids: string[] = [];
  for (const op of ops.slice(0, 20)) {
    if (!op || typeof op !== 'object') continue;
    const record = op as Record<string, unknown>;
    if (record.op === 'add' && record.element) {
      collectElementIds(record.element, ids);
    } else if (typeof record.id === 'string' && record.id) {
      ids.push(record.id);
    }
  }
  return [...new Set(ids)].slice(0, 40);
}

function compactPagePropsForTool(value: unknown, depth = 0, maxString = 120, maxArray = 10): unknown {
  if (typeof value === 'string') return value.length > maxString ? `${value.slice(0, maxString - 3)}...` : value;
  if (Array.isArray(value)) {
    if (depth > 3) return [];
    return value.slice(0, maxArray).map((entry) => compactPagePropsForTool(entry, depth + 1, maxString, maxArray));
  }
  if (value && typeof value === 'object') {
    if (depth > 3) return {};
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>).slice(0, 24)) {
      out[key] = compactPagePropsForTool(entry, depth + 1, maxString, maxArray);
    }
    return out;
  }
  return value;
}

const TOOL_BLOCK_SUMMARY_KEYS = ['title', 'heading', 'text', 'label', 'body', 'lead', 'headline', 'eyebrow', 'subtitle', 'badge', 'src', 'alt', 'mediaType', 'illustrative', 'source', 'units', 'tone', 'emphasis'];

function compactBlockForTool(block: { kind: string; props: unknown }): unknown {
  const props = (block.props && typeof block.props === 'object' ? block.props : {}) as Record<string, unknown>;
  if (block.kind === 'living-scene') return compactPagePropsForTool(props, 0, 140, 10);
  const summary: Record<string, unknown> = {};
  for (const key of TOOL_BLOCK_SUMMARY_KEYS) {
    if (props[key] === undefined) continue;
    const entry = props[key];
    if (typeof entry === 'string') summary[key] = entry.length > 64 ? `${entry.slice(0, 61)}...` : entry;
    else if (typeof entry === 'number' || typeof entry === 'boolean') summary[key] = entry;
  }
  return summary;
}

export function executeShowTool(name: string, rawArguments: string, deps: ShowToolDeps): ShowToolResult {
  if (!(SHOW_TOOL_NAMES as readonly string[]).includes(name)) return { ok: false, error: 'Unknown show tool.', code: 'tool.unknown' };
  if (!deps.enabled) return { ok: false, refused: 'AI show control is disabled by the director.', code: 'control.disabled' };
  const validated = validateShowToolArguments(name, rawArguments);
  if (!validated.ok) return { ok: false, error: validated.error, code: 'arguments.invalid' };
  if (name === 'read_show_state') {
    const slides = deps.deck?.slides ?? [];
    const index = Math.min(Math.max(deps.state.slide, 0), Math.max(0, slides.length - 1));
    const currentSlide = slides[index];
    const notesDisclosed = deps.noteDisclosure === 'current';
    const rawNote = typeof currentSlide?.notes === 'string' ? currentSlide.notes.trim() : '';
    const anyNotes = slides.some((slide) => typeof slide.notes === 'string' && slide.notes.trim() !== '');
    const visualDocument = deps.visuals.find((entry) => entry.id === deps.state.visualId)
      ?? deps.visuals.find((entry) => entry.id === deps.state.canvas?.documentId);
    const webStageBrief = deps.webStage?.briefing?.() ?? null;
    const canvasState = deps.liveCanvas?.directorState?.() ?? null;
    const availableActions = deps.state.stopped ? [] : [...SHOW_ACTION_NAMES];
    return {
      ok: true,
      result: {
        slide: deps.state.slide,
        position: { index, number: index + 1, total: deps.state.total },
        total: deps.state.total,
        sceneCount: deps.state.total,
        sceneId: deps.state.sceneId ?? null,
        title: deps.state.title,
        content: boundedText(deps.state.body ?? '', 800),
        notes: notesDisclosed && rawNote ? boundedText(rawNote, 600) : null,
        notesDisclosed: notesDisclosed && Boolean(rawNote),
        notesWithheld: anyNotes && !notesDisclosed,
        mode: deps.state.mode,
        muted: deps.state.muted,
        stopped: deps.state.stopped,
        production: deps.production ? { ...deps.production, ...(deps.production.visualIds ? { visualIds: deps.production.visualIds.slice(0, 40) } : {}) } : null,
        briefing: typeof deps.briefing === 'string' && deps.briefing.trim() ? boundedText(deps.briefing.trim(), 1600) : null,
        canvas: deps.state.canvas,
        visualId: deps.state.visualId ?? null,
        visual: visualDocument
          ? {
              id: visualDocument.id,
              width: visualDocument.width,
              componentCount: visualDocument.components.length,
              componentKinds: [...new Set(visualDocument.components.map((component) => component.kind))].slice(0, 20),
            }
          : null,
        liveCanvas: canvasState
          ? {
              approvedRevision: canvasState.approvedRevision,
              pendingRevision: canvasState.pendingRevision,
              directMode: canvasState.directMode,
              authoring: canvasState.authoring,
              workingDraftInspection: canvasState.workingDraftInspection,
              liveSketchEnabled: Boolean(canvasState.liveSketch?.enabled),
            }
          : null,
        webStage: webStageBrief
          ? {
              revision: webStageBrief.revision,
              activePageId: webStageBrief.activePageId,
              activePageTitle: webStageBrief.activePageTitle,
              pageCount: webStageBrief.pageCount,
            }
          : null,
        availableActions,
        actionNote: deps.state.stopped
          ? 'STOP is latched; no mutating stage action is available until the director clears it.'
          : 'Use request_show_action to ask for one allowlisted action. Human control and STOP outrank AI requests.',
        perception: 'structured-state-only; rendered pixels and images are not visible',
      },
    };
  }
  if (name === 'read_show_outline') {
    return {
      ok: true,
      result: deps.deck.slides.slice(0, 100).map((slide, index) => ({
        index,
        sceneId: slide.sceneId ?? null,
        title: slide.title,
      })),
    };
  }
  if (name === 'read_live_canvas') {
    if (!deps.liveCanvas) return { ok: false, error: 'Live canvas is not wired.', code: 'canvas.unwired' };
    const state = deps.liveCanvas.directorState();
    const args = validated.value;
    const source: 'approved' | 'pending' = args.source === 'pending' ? 'pending' : 'approved';
    const expectedRevision = typeof args.revision === 'number' ? args.revision : undefined;
    if (source === 'pending' && !deps.liveCanvas.workingDraftInspection()) {
      return {
        ok: false,
        refused: 'Working-draft inspection is not authorized by the director.',
        code: 'draft.unauthorized',
        result: {
          source,
          approvedRevision: state.approvedRevision,
          pendingRevision: state.pendingRevision,
        },
      };
    }
    const document = source === 'pending' ? state.pending : state.approved;
    const revision = source === 'pending' ? state.pendingRevision : state.approvedRevision;
    if (expectedRevision !== undefined && expectedRevision !== revision) {
      return {
        ok: false,
        refused: `The ${source} canvas inspection is stale: expected revision ${expectedRevision}, current revision ${revision === null ? 'none' : revision}.`,
        code: 'inspection.stale',
        result: {
          source,
          revision,
          expectedRevision,
          approvedRevision: state.approvedRevision,
          pendingRevision: state.pendingRevision,
        },
      };
    }
    const inspection = inspectDrawing(document);
    const summary = source === 'pending'
      ? (document
          ? `pending draft r${revision}: ${inspection.elementCount} element(s)${inspection.elements.some((entry) => typeof entry.text === 'string') ? `; labels: ${inspection.elements.filter((entry) => typeof entry.text === 'string').map((entry) => entry.text!.slice(0, 40)).slice(0, 6).join(', ')}` : ''}`
          : 'no pending draft')
      : deps.liveCanvas.briefing()?.summary ?? 'no approved live canvas';
    return {
      ok: true,
      result: {
        scope: state.scope,
        source,
        revision,
        approvedRevision: state.approvedRevision,
        pendingRevision: state.pendingRevision,
        hasPending: state.pending !== null,
        documentId: document ? document.id : null,
        documentDigest: document ? createHash('sha256').update(JSON.stringify(document)).digest('hex').slice(0, 16) : null,
        summary,
        ...(source === 'approved' ? { intent: state.intent } : {}),
        inspection,
        ...(source === 'pending' ? { pendingHistory: state.pendingHistory } : {}),
      },
    };
  }
  if (name === 'read_web_stage') {
    if (!deps.webStage) return { ok: false, error: 'Web Stage is not wired.', code: 'webstage.unwired' };
    const state = deps.webStage.directorState();
    if (!state.enabled) return { ok: false, refused: 'Web Stage is disabled (set WEB_STAGE_ENABLED=1).', code: 'webstage.disabled' };
    if (!state.active || !state.document) return { ok: false, refused: 'No Web Stage production is active.', code: 'webstage.inactive' };
    const args = validated.value;
    const source: 'approved' | 'pending' = args.source === 'pending' ? 'pending' : 'approved';
    const expectedRevision = typeof args.revision === 'number' ? args.revision : undefined;
    if (source === 'pending' && !deps.webStage.workingDraftInspection()) {
      return {
        ok: false,
        refused: 'Working-draft inspection for Web Stage is not authorized by the director.',
        code: 'draft.unauthorized',
        result: {
          source,
          approvedRevision: state.approvedRevision,
          pendingRevision: state.pendingRevision,
          hasPending: state.hasPending,
        },
      };
    }
    const doc = source === 'pending' ? state.pendingDocument : state.document;
    const revision = source === 'pending' ? state.pendingRevision : state.approvedRevision;
    if (expectedRevision !== undefined && expectedRevision !== revision) {
      return {
        ok: false,
        refused: `The ${source} Web Stage inspection is stale: expected revision ${expectedRevision}, current revision ${revision === null ? 'none' : revision}.`,
        code: 'inspection.stale',
        result: {
          source,
          revision,
          expectedRevision,
          approvedRevision: state.approvedRevision,
          pendingRevision: state.pendingRevision,
        },
      };
    }
    const targetPageId =
      typeof args.pageId === 'string'
        ? args.pageId
        : (source === 'pending' ? state.pendingActivePageId : state.activePageId) ?? doc?.initialPageId ?? null;
    const targetPage = doc && targetPageId ? doc.pages.find((entry) => entry.id === targetPageId) ?? null : null;
    if (doc && typeof args.pageId === 'string' && !targetPage) {
      return {
        ok: false,
        error: `Unknown Web Stage page "${args.pageId}".`,
        code: 'webstage.unknown_page',
      };
    }
    return {
      ok: true,
      result: {
        scope: state.scope,
        source,
        revision,
        approvedRevision: state.approvedRevision,
        pendingRevision: state.pendingRevision,
        hasPending: state.hasPending,
        focusedBlockId: state.focusedBlockId,
        direct: state.direct,
        activePageId: source === 'pending' ? state.pendingActivePageId : state.activePageId,
        theme: doc?.theme ?? null,
        brand: doc?.brand ?? null,
        pages: doc
          ? doc.pages.map((page) => ({
              id: page.id,
              title: page.title,
              layout: page.layout,
              ...(page.sceneId ? { sceneId: page.sceneId } : {}),
              blockIds: page.blocks.map((b) => b.id),
            }))
          : [],
        page: targetPage
          ? {
              id: targetPage.id,
              title: targetPage.title,
              layout: targetPage.layout,
              ...(targetPage.template ? { template: targetPage.template } : {}),
              ...(targetPage.presentation ? { presentation: targetPage.presentation } : {}),
              ...(targetPage.theme ? { theme: targetPage.theme } : {}),
              blocks: targetPage.blocks.map((b) => ({
                id: b.id,
                kind: b.kind,
                region: b.region ?? 'main',
                ...(b.kind === 'living-scene' ? { props: compactBlockForTool(b) } : {}),
              })),
            }
          : null,
        capabilities: {
          blockKinds: state.customCodeEnabled
            ? [...WEB_STAGE_BLOCK_KINDS, WEB_STAGE_CUSTOM_CODE_KIND]
            : [...WEB_STAGE_BLOCK_KINDS],
          customCodeEnabled: state.customCodeEnabled,
          customCodeDirectAllowed: false,
          sandboxLibraries: state.customCodeEnabled ? [...WEB_STAGE_SANDBOX_LIBRARIES] : [],
          layouts: [...WEB_STAGE_LAYOUTS],
          themes: [...WEB_STAGE_THEMES],
          accents: [...WEB_STAGE_ACCENTS],
          densities: [...WEB_STAGE_DENSITIES],
          surfaces: [...WEB_STAGE_SURFACES],
          typographies: [...WEB_STAGE_TYPOGRAPHIES],
          motions: [...WEB_STAGE_MOTIONS],
          radii: [...WEB_STAGE_RADII],
          presentationModes: [...WEB_STAGE_PRESENTATION_MODES],
          livingScenes: livingSceneToolCatalog(),
        },
      },
    };
  }
  if (name === 'web_stage_patch') {
    if (!deps.webStage || !deps.liveSafety) return { ok: false, error: 'Web Stage is not wired.', code: 'webstage.unwired' };
    const record = validated.value;
    const scope = deps.scopeOverride ?? deps.webStage.scope();
    const outcome = deps.webStage.applyAuthoringPatch(
      {
        transactionId: record.requestId as string,
        baseRevision: Number(record.baseRevision),
        scope,
        ops: record.ops,
      },
      deps.liveSafety,
    );
    if (!outcome.ok) {
      return {
        ok: false,
        refused: outcome.error,
        code: `webstage.${outcome.code}`,
        result: {
          code: outcome.code,
          error: outcome.error,
          findings: outcome.findings ?? [],
          approvedRevision: outcome.approvedRevision,
          pendingRevision: outcome.pendingRevision,
          activePageId: outcome.activePageId,
        },
      };
    }
    if (outcome.direct) {
      const nextSceneId = outcome.snapshot.activePage?.sceneId;
      if (nextSceneId && deps.state.sceneId !== nextSceneId && !deps.state.stopped) {
        deps.apply({ type: 'goto-scene', sceneId: nextSceneId });
      }
    }
    return {
      ok: true,
      result: {
        approvedRevision: outcome.approvedRevision,
        pendingRevision: outcome.pendingRevision,
        direct: outcome.direct,
        approvalRequired: outcome.approvalRequired,
        ...(outcome.customCodeReviewRequired
          ? {
              customCodeReviewRequired: true,
              customCodeReview: (outcome.customCodeReview ?? []).map((item) => ({
                blockId: item.blockId,
                pageId: item.pageId,
                change: item.change,
                title: item.title,
                libraries: item.libraries,
                bytes: item.bytes,
                digest: item.digest,
              })),
            }
          : {}),
        activePageId: outcome.activePageId,
        affectedIds: outcome.affectedIds,
        pageCount: outcome.snapshot.pageCount,
      },
    };
  }
  if (name === 'canvas-patch') {
    if (!deps.liveCanvas || !deps.liveSafety) return { ok: false, error: 'Live canvas is not wired.', code: 'canvas.unwired' };
    const record = validated.value;
    const scope = deps.scopeOverride ?? deps.liveCanvas.scope();
    const patch: CanvasPatch = {
      productionId: scope.productionId,
      productionRevision: scope.productionRevision,
      activationEpoch: scope.activationEpoch,
      sessionGeneration: scope.sessionGeneration,
      baseRevision: Number(record.baseRevision),
      requestId: record.requestId as string,
      ops: record.ops as CanvasPatch['ops'],
    };
    const result = deps.liveCanvas.applyPatch(patch, deps.liveSafety);
    const affectedIds = affectedIdsFromOps(record.ops);
    return {
      ok: result.ok,
      result: {
        ...result,
        affectedIds,
        approvalRequired: result.ok && !result.direct,
      },
      ...(result.ok
        ? {}
        : {
            refused: result.findings?.[0]?.message ?? result.findings?.[0]?.code ?? 'patch refused',
            code: result.findings?.[0]?.code ?? 'patch.refused',
          }),
    };
  }
  if (deps.state.stopped) return { ok: false, refused: 'emergency stop is latched', code: 'safety.stop' };
  const parsed = parseAction(rawArguments);
  if (!parsed.ok) return { ok: false, error: parsed.error, code: 'arguments.invalid' };
  const action = parsed.action;
  const kind = action.action as ShowActionName;
  let command: Command;
  switch (kind) {
    case 'next':
      command = { type: 'next' };
      break;
    case 'previous':
      command = { type: 'previous' };
      break;
    case 'goto-scene':
      command = { type: 'goto-scene', sceneId: action.sceneId as string };
      break;
    case 'mode':
      command = { type: 'mode', mode: action.mode as 'slides' | 'discuss' | 'demo' | 'eli' | 'break' };
      break;
    case 'canvas-set': {
      const visual = deps.visuals.find((entry) => entry.id === action.documentId);
      if (!visual) return { ok: false, error: 'That visual is not in the active production.', code: 'canvas.visual_missing' };
      command = {
        type: 'canvas',
        command: { type: 'set-document', documentId: visual.id, steps: canvasStepsFor(visual) },
      };
      break;
    }
    case 'canvas-reveal':
      command = { type: 'canvas', command: { type: 'reveal-step' } };
      break;
    case 'canvas-clear':
      command = { type: 'canvas', command: { type: 'clear-canvas' } };
      break;
    case 'live-canvas-undo': {
      if (!deps.liveCanvas || !deps.liveSafety) return { ok: false, error: 'Live canvas is not wired.', code: 'canvas.unwired' };
      const result = deps.liveCanvas.undo(deps.liveSafety);
      return {
        ok: result.ok,
        result: {
          ...result,
          affectedIds: [],
          approvalRequired: false,
        },
        ...(result.ok
          ? {}
          : {
              refused: result.findings?.[0]?.message ?? result.findings?.[0]?.code ?? 'undo refused',
              code: result.findings?.[0]?.code ?? 'undo.refused',
            }),
      };
    }
    case 'live-canvas-pending-undo': {
      if (!deps.liveCanvas || !deps.liveSafety) return { ok: false, error: 'Live canvas is not wired.', code: 'canvas.unwired' };
      const result = deps.liveCanvas.undoPending(deps.liveSafety);
      return {
        ok: result.ok,
        result: {
          ...result,
          affectedIds: [],
          approvalRequired: result.ok,
        },
        ...(result.ok
          ? {}
          : {
              refused: result.findings?.[0]?.message ?? result.findings?.[0]?.code ?? 'pending undo refused',
              code: result.findings?.[0]?.code ?? 'undo.pending_refused',
            }),
      };
    }
    case 'live-canvas-clear': {
      if (!deps.liveCanvas) return { ok: false, error: 'Live canvas is not wired.', code: 'canvas.unwired' };
      const result = deps.liveCanvas.clear();
      return { ok: true, result: { ...result, approvalRequired: false } };
    }
    case 'web-stage-navigate': {
      if (!deps.webStage || !deps.liveSafety) return { ok: false, error: 'Web Stage is not wired.', code: 'webstage.unwired' };
      const pageId = action.pageId as string;
      const dirState = deps.webStage.directorState();
      if (!dirState.enabled) return { ok: false, refused: 'Web Stage is disabled.', code: 'webstage.disabled' };
      if (!dirState.active || !dirState.document) return { ok: false, refused: 'No Web Stage production is active.', code: 'webstage.inactive' };
      const target = dirState.document.pages.find((entry) => entry.id === pageId);
      if (!target) return { ok: false, error: `Unknown Web Stage page "${pageId}".`, code: 'webstage.unknown_page' };
      if (target.sceneId && deps.state.sceneId !== target.sceneId) {
        const applied = deps.apply({ type: 'goto-scene', sceneId: target.sceneId });
        if (!applied.ok && deps.webStage.directorState().activePageId !== target.id) {
          const fallback = deps.webStage.navigate(target.id, deps.liveSafety);
          if (!fallback.ok) return { ok: false, refused: fallback.error, code: `webstage.${fallback.code}` };
        }
        const after = deps.webStage.directorState();
        return {
          ok: true,
          result: {
            activePageId: after.activePageId,
            approvedRevision: after.approvedRevision,
            pendingRevision: after.pendingRevision,
            approvalRequired: false,
          },
        };
      }
      const nav = deps.webStage.navigate(target.id, deps.liveSafety);
      if (!nav.ok) return { ok: false, refused: nav.error, code: `webstage.${nav.code}` };
      return {
        ok: true,
        result: {
          activePageId: nav.activePageId,
          approvedRevision: nav.approvedRevision,
          pendingRevision: nav.pendingRevision,
          approvalRequired: false,
        },
      };
    }
    case 'web-stage-undo': {
      if (!deps.webStage || !deps.liveSafety) return { ok: false, error: 'Web Stage is not wired.', code: 'webstage.unwired' };
      const undone = deps.webStage.undo(deps.liveSafety);
      if (!undone.ok) return { ok: false, refused: undone.error, code: `webstage.${undone.code}` };
      return {
        ok: true,
        result: {
          approvedRevision: undone.approvedRevision,
          pendingRevision: undone.pendingRevision,
          activePageId: undone.activePageId,
          approvalRequired: false,
        },
      };
    }
    case 'web-stage-pending-undo': {
      if (!deps.webStage || !deps.liveSafety) return { ok: false, error: 'Web Stage is not wired.', code: 'webstage.unwired' };
      const undone = deps.webStage.undoPending(deps.liveSafety);
      if (!undone.ok) return { ok: false, refused: undone.error, code: `webstage.${undone.code}` };
      return {
        ok: true,
        result: {
          approvedRevision: undone.approvedRevision,
          pendingRevision: undone.pendingRevision,
          activePageId: undone.activePageId,
          approvalRequired: undone.approvalRequired,
        },
      };
    }
    case 'web-stage-focus-canvas': {
      if (!deps.webStage || !deps.liveSafety) return { ok: false, error: 'Web Stage is not wired.', code: 'webstage.unwired' };
      const dir = deps.webStage.directorState();
      const page = dir.document?.pages.find((p) => p.id === dir.activePageId);
      const targetBlockId =
        typeof action.blockId === 'string'
          ? action.blockId
          : page?.blocks.find((b) => b.kind === 'svg-canvas' || b.kind === 'scene-3d' || b.kind === 'living-scene')?.id;
      if (!targetBlockId) {
        return { ok: false, refused: 'No focusable svg-canvas, scene-3d or living-scene block is mounted on the active Web Stage page.', code: 'webstage.unknown_block' };
      }
      const focused = deps.webStage.setCanvasFocus(targetBlockId, deps.liveSafety);
      if (!focused.ok) return { ok: false, refused: focused.error, code: `webstage.${focused.code}` };
      return {
        ok: true,
        result: {
          focusedBlockId: focused.snapshot.focusedBlockId,
          approvedRevision: focused.approvedRevision,
          activePageId: focused.activePageId,
          approvalRequired: false,
        },
      };
    }
    case 'web-stage-exit-focus': {
      if (!deps.webStage || !deps.liveSafety) return { ok: false, error: 'Web Stage is not wired.', code: 'webstage.unwired' };
      const cleared = deps.webStage.setCanvasFocus(null, deps.liveSafety);
      if (!cleared.ok) return { ok: false, refused: cleared.error, code: `webstage.${cleared.code}` };
      return {
        ok: true,
        result: {
          focusedBlockId: null,
          approvedRevision: cleared.approvedRevision,
          activePageId: cleared.activePageId,
          approvalRequired: false,
        },
      };
    }
    default:
      return { ok: false, error: 'Unknown show action.', code: 'action.unknown' };
  }
  const applied = deps.apply(command);
  return {
    ok: applied.ok,
    result: applied.body,
    ...(applied.ok ? {} : { refused: (applied.body as { refused?: string })?.refused ?? `HTTP ${applied.status}`, code: 'action.refused' }),
  };
}

export function createShowControl(initial = false) {
  let enabled = initial;
  return {
    enabled: () => enabled,
    set(value: boolean) {
      enabled = value;
      return enabled;
    },
  };
}

export interface ShowToolGrant {
  id: string;
  sessionGeneration: number;
  productionId: string;
  productionRevision: number;
  activationEpoch: number;
  allowedTools: ShowToolName[];
  showControlEnabled: boolean;
  issuedAt: number;
  expiresAt: number | null;
  maxCalls: number;
  callCount: number;
  revoked: boolean;
  revokedReason: string | null;
}

export interface GrantIssueInput {
  sessionGeneration: number;
  productionId?: string;
  productionRevision?: number;
  activationEpoch?: number;
  allowedTools?: readonly string[];
  showControlEnabled?: boolean;
  maxCalls?: number;
  ttlMs?: number;
}

export interface ShowToolDispatchInput {
  tool: string;
  arguments: string | Record<string, unknown>;
  callId?: string;
  grantId: string;
  deps: ShowToolDeps;
  safety?: LiveSafety;
  currentScope?: LiveScope;
}

export interface ShowToolRegistryOptions {
  now?: () => number;
  maxCallsPerGrant?: number;
}

export interface ShowToolRegistry {
  issueGrant(input: GrantIssueInput): ShowToolGrant;
  getGrant(grantId: string): ShowToolGrant | undefined;
  revoke(grantId: string, reason?: string): boolean;
  revokeAll(reason?: string): number;
  dispatch(input: ShowToolDispatchInput): ShowToolResult;
  isCallSeen(grantId: string, callId: string): boolean;
}

function boundedText(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function boundValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return boundedText(value, MAX_TOOL_STRING_CHARS);
  if (typeof value === 'number' || typeof value === 'boolean' || value === null || value === undefined) return value;
  if (depth >= 8) return '[depth limited]';
  if (Array.isArray(value)) return value.slice(0, 30).map((entry) => boundValue(entry, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>).slice(0, 40)) {
      if (key === 'pending' || key === 'approved') continue;
      out[key] = boundValue(entry, depth + 1);
    }
    return out;
  }
  return '[unserialisable]';
}

export function boundToolResult(value: unknown, maxBytes = MAX_TOOL_RESULT_BYTES): { value: unknown; truncated: boolean } {
  const rawSerialized = JSON.stringify(value);
  const rawTruncated = typeof rawSerialized === 'string' && Buffer.byteLength(rawSerialized, 'utf8') > maxBytes;
  const bounded = boundValue(value);
  let serialized = JSON.stringify(bounded);
  if (serialized === undefined) return { value: null, truncated: rawTruncated };
  if (Buffer.byteLength(serialized, 'utf8') <= maxBytes) return { value: bounded, truncated: rawTruncated };
  const previewLimit = Math.max(64, maxBytes - 160);
  let preview = serialized.slice(0, previewLimit);
  let fallback = JSON.stringify({ truncated: true, preview });
  while (Buffer.byteLength(fallback, 'utf8') > maxBytes && preview.length > 32) {
    preview = preview.slice(0, Math.max(32, Math.floor(preview.length * 0.8)));
    fallback = JSON.stringify({ truncated: true, preview });
  }
  return { value: { truncated: true, preview }, truncated: true };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function revisionMetadata(result: ShowToolResult): Pick<ShowToolResult, 'approvedRevision' | 'pendingRevision' | 'direct' | 'approvalRequired'> {
  const shape = isPlainRecord(result.result) ? result.result : {};
  const patch = isPlainRecord(shape.result) ? shape.result : shape;
  const approvedRevision = Number.isInteger(patch.approvedRevision) ? (patch.approvedRevision as number) : undefined;
  const pendingRevision = patch.pendingRevision === null || Number.isInteger(patch.pendingRevision)
    ? (patch.pendingRevision as number | null)
    : undefined;
  const direct = typeof patch.direct === 'boolean' ? patch.direct : undefined;
  const approvalRequired = typeof patch.approvalRequired === 'boolean' ? patch.approvalRequired : undefined;
  return {
    ...(approvedRevision === undefined ? {} : { approvedRevision }),
    ...(pendingRevision === undefined ? {} : { pendingRevision }),
    ...(direct === undefined ? {} : { direct }),
    ...(approvalRequired === undefined ? {} : { approvalRequired }),
  };
}

export function createShowToolRegistry(options: ShowToolRegistryOptions = {}): ShowToolRegistry {
  const now = options.now ?? Date.now;
  const defaultMaxCalls = options.maxCallsPerGrant ?? DEFAULT_MAX_CALLS_PER_GRANT;
  const grants = new Map<string, ShowToolGrant>();
  const seenCalls = new Map<string, true>();
  let sequence = 0;

  const registry: ShowToolRegistry = {
    issueGrant(input) {
      if (!Number.isInteger(input.sessionGeneration) || input.sessionGeneration < 0)
        throw new Error('sessionGeneration must be a non-negative integer.');
      const allowedRaw = input.allowedTools ?? SHOW_TOOL_NAMES;
      if (!Array.isArray(allowedRaw) || allowedRaw.some((name) => !(SHOW_TOOL_NAMES as readonly string[]).includes(name)))
        throw new Error('Grant contains an unknown tool name.');
      const allowedTools = [...new Set(allowedRaw)] as ShowToolName[];
      const at = now();
      sequence += 1;
      const grant: ShowToolGrant = {
        id: `grant-${sequence}-${randomBytes(4).toString('hex')}`,
        sessionGeneration: input.sessionGeneration,
        productionId: input.productionId ?? 'default',
        productionRevision: input.productionRevision ?? 0,
        activationEpoch: input.activationEpoch ?? 0,
        allowedTools,
        showControlEnabled: input.showControlEnabled !== false,
        issuedAt: at,
        expiresAt: typeof input.ttlMs === 'number' && input.ttlMs > 0 ? at + input.ttlMs : null,
        maxCalls: Number.isInteger(input.maxCalls) && (input.maxCalls as number) > 0 ? (input.maxCalls as number) : defaultMaxCalls,
        callCount: 0,
        revoked: false,
        revokedReason: null,
      };
      grants.set(grant.id, grant);
      if (grants.size > 200) {
        const oldest = grants.keys().next().value as string | undefined;
        if (oldest) grants.delete(oldest);
      }
      return { ...grant, allowedTools: [...grant.allowedTools] };
    },
    getGrant(grantId) {
      const grant = grants.get(grantId);
      return grant ? { ...grant, allowedTools: [...grant.allowedTools] } : undefined;
    },
    revoke(grantId, reason = 'revoked') {
      const grant = grants.get(grantId);
      if (!grant || grant.revoked) return false;
      grant.revoked = true;
      grant.revokedReason = reason;
      return true;
    },
    revokeAll(reason = 'revoked') {
      let count = 0;
      for (const grant of grants.values()) {
        if (!grant.revoked) {
          grant.revoked = true;
          grant.revokedReason = reason;
          count += 1;
        }
      }
      return count;
    },
    isCallSeen(grantId, callId) {
      return seenCalls.has(`${grantId}:${callId}`);
    },
    dispatch(input) {
      const grant = grants.get(input.grantId);
      const callId = input.callId ?? `call-${sequence + 1}-${Math.floor(now())}`;
      const finish = (result: ShowToolResult): ShowToolResult => {
        const base: ShowToolResult = {
          ...result,
          tool: input.tool,
          callId,
          ...(grant
            ? {
                scope: {
                  productionId: grant.productionId,
                  productionRevision: grant.productionRevision,
                  activationEpoch: grant.activationEpoch,
                  sessionGeneration: grant.sessionGeneration,
                },
              }
            : {}),
        };
        const meta = revisionMetadata(base);
        const bounded = base.result === undefined ? { value: undefined, truncated: false } : boundToolResult(base.result);
        return {
          ...base,
          ...meta,
          ...(bounded.value === undefined ? {} : { result: bounded.value }),
          ...(bounded.truncated ? { truncated: true } : {}),
          error: base.error ? boundedText(base.error, 500) : undefined,
          refused: base.refused ? boundedText(base.refused, 500) : undefined,
          status: base.ok ? 'ok' : base.refused ? 'refused' : 'error',
        };
      };
      if (!grant) return finish({ ok: false, refused: 'Unknown or expired tool capability grant.', code: 'grant.unknown' });
      if (grant.revoked) return finish({ ok: false, refused: `Tool capability grant was revoked${grant.revokedReason ? `: ${grant.revokedReason}` : '.'}`, code: 'grant.revoked' });
      if (grant.expiresAt !== null && now() > grant.expiresAt) return finish({ ok: false, refused: 'Tool capability grant has expired.', code: 'grant.expired' });
      if (typeof callId !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(callId))
        return finish({ ok: false, error: 'callId is invalid.', code: 'call.invalid' });
      const replayKey = `${grant.id}:${callId}`;
      if (seenCalls.has(replayKey)) return finish({ ok: false, refused: 'Duplicate or replayed tool call.', code: 'tool.replay' });
      if (seenCalls.size >= MAX_REPLAY_KEYS) {
        const oldest = seenCalls.keys().next().value as string | undefined;
        if (oldest) seenCalls.delete(oldest);
      }
      seenCalls.set(replayKey, true);
      if (!(SHOW_TOOL_NAMES as readonly string[]).includes(input.tool))
        return finish({ ok: false, error: 'Unknown show tool.', code: 'tool.unknown' });
      if (!grant.showControlEnabled || !input.deps.enabled)
        return finish({ ok: false, refused: 'AI show control is disabled by the director.', code: 'control.disabled' });
      if (!grant.allowedTools.includes(input.tool as ShowToolName))
        return finish({ ok: false, refused: `The tool "${input.tool}" is not granted to this session.`, code: 'capability.denied' });
      const currentScope = input.currentScope ?? input.deps.liveCanvas?.scope();
      if (currentScope) {
        if (
          currentScope.productionId !== grant.productionId ||
          currentScope.productionRevision !== grant.productionRevision ||
          currentScope.activationEpoch !== grant.activationEpoch
        ) {
          return finish({ ok: false, refused: 'The production or activation scope has changed; the tool call is stale.', code: 'scope.stale' });
        }
        if (currentScope.sessionGeneration !== grant.sessionGeneration)
          return finish({ ok: false, refused: 'This tool call belongs to an older session generation.', code: 'generation.stale' });
      }
      const safety = input.safety ?? input.deps.liveSafety;
      const readOnly = (READ_ONLY_SHOW_TOOLS as readonly string[]).includes(input.tool);
      if (safety?.stopped && !readOnly)
        return finish({ ok: false, refused: 'STOP is latched; no mutating tool call is allowed.', code: 'safety.stop' });
      if (grant.callCount >= grant.maxCalls)
        return finish({ ok: false, refused: 'The session tool-call budget is exhausted.', code: 'tool.budget' });
      const validated = validateShowToolArguments(input.tool, input.arguments);
      if (!validated.ok) return finish({ ok: false, error: validated.error, code: 'arguments.invalid' });
      grant.callCount += 1;
      const scopeOverride: LiveScope = {
        productionId: grant.productionId,
        productionRevision: grant.productionRevision,
        activationEpoch: grant.activationEpoch,
        sessionGeneration: grant.sessionGeneration,
      };
      const result = executeShowTool(input.tool, JSON.stringify(validated.value), {
        ...input.deps,
        scopeOverride,
      });
      return finish({ ...result, tool: input.tool });
    },
  };
  return registry;
}

export function toOllamaToolDefinitions(definitions = SHOW_TOOL_DEFINITIONS) {
  return definitions.map((definition) => ({
    type: 'function' as const,
    function: {
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
    },
  }));
}

/**
 * Responses/Live function-tool registration derived from the same authoritative
 * definitions. Responses strict mode rejects schemas with arbitrary nested
 * object payloads (such as canvas-patch ops), so provider registration is
 * explicit non-strict while StageMind enforces strict validation server-side.
 */
export function toResponsesToolDefinitions(definitions = SHOW_TOOL_DEFINITIONS) {
  return definitions.map((definition) => ({
    type: definition.type,
    name: definition.name,
    description: definition.description,
    parameters: definition.parameters,
    strict: false,
  }));
}
