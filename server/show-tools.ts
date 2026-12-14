import { canvasStepsFor } from './canvas.ts';
import type { Deck, StageState } from './stage.ts';
import type { Command } from './stage.ts';
import type { VisualDocument } from './visual.ts';

export const SHOW_TOOL_NAMES = ['read_show_state', 'read_show_outline', 'request_show_action'] as const;
export type ShowToolName = (typeof SHOW_TOOL_NAMES)[number];

export const SHOW_ACTION_NAMES = [
  'next',
  'previous',
  'goto-scene',
  'mode',
  'canvas-set',
  'canvas-reveal',
  'canvas-clear',
] as const;
export type ShowActionName = (typeof SHOW_ACTION_NAMES)[number];

export const SHOW_TOOL_DEFINITIONS = [
  {
    type: 'function' as const,
    name: 'read_show_state',
    strict: true,
    description: 'Read the current slide, scene id, mode, mute, STOP and visual state. Read-only; no notes.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    type: 'function' as const,
    name: 'read_show_outline',
    strict: true,
    description: 'Read the active show outline: scene ids and titles only. Read-only; no speaker notes.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    type: 'function' as const,
    name: 'request_show_action',
    strict: true,
    description: 'Request one allowlisted show action. Human control and STOP always outrank this.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: [...SHOW_ACTION_NAMES] },
        sceneId: { type: 'string' },
        mode: { type: 'string', enum: ['slides', 'discuss', 'demo', 'eli', 'break'] },
        documentId: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
];

export interface ShowToolDeps {
  deck: Deck;
  state: StageState;
  enabled: boolean;
  visuals: VisualDocument[];
  apply(command: Command): { ok: boolean; status: number; body: unknown };
}

export interface ShowToolResult {
  ok: boolean;
  result?: unknown;
  error?: string;
  refused?: string;
}

function recordOf(raw: string): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  try {
    const parsed = JSON.parse(raw || '{}') as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
      return { ok: false, error: 'Arguments must be an object.' };
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, error: 'Arguments were not valid JSON.' };
  }
}

function parseAction(raw: string): { ok: true; action: Record<string, unknown> } | { ok: false; error: string } {
  const parsed = recordOf(raw);
  if (!parsed.ok) return parsed;
  const action = parsed.value;
  const allowed = new Set<string>(SHOW_ACTION_NAMES);
  if (typeof action.action !== 'string' || !allowed.has(action.action))
    return { ok: false, error: 'Unknown show action.' };
  const extras = Object.keys(action).filter((key) => !['action', 'sceneId', 'mode', 'documentId'].includes(key));
  if (extras.length > 0) return { ok: false, error: 'Only action, sceneId, mode and documentId may be supplied.' };
  return { ok: true, action };
}

export function executeShowTool(name: string, rawArguments: string, deps: ShowToolDeps): ShowToolResult {
  if (!(SHOW_TOOL_NAMES as readonly string[]).includes(name)) return { ok: false, error: 'Unknown show tool.' };
  if (!deps.enabled) return { ok: false, refused: 'AI show control is disabled by the director.' };
  if (name === 'read_show_state') {
    return {
      ok: true,
      result: {
        slide: deps.state.slide,
        total: deps.state.total,
        sceneId: deps.state.sceneId ?? null,
        title: deps.state.title,
        mode: deps.state.mode,
        muted: deps.state.muted,
        stopped: deps.state.stopped,
        canvas: deps.state.canvas,
        visualId: deps.state.visualId ?? null,
      },
    };
  }
  if (name === 'read_show_outline') {
    return {
      ok: true,
      result: deps.deck.slides.map((slide, index) => ({
        index,
        sceneId: slide.sceneId ?? null,
        title: slide.title,
      })),
    };
  }
  if (deps.state.stopped) return { ok: false, refused: 'emergency stop is latched' };
  const parsed = parseAction(rawArguments);
  if (!parsed.ok) return { ok: false, error: parsed.error };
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
      if (typeof action.sceneId !== 'string' || !action.sceneId) return { ok: false, error: 'sceneId is required.' };
      command = { type: 'goto-scene', sceneId: action.sceneId };
      break;
    case 'mode':
      if (typeof action.mode !== 'string' || !['slides', 'discuss', 'demo', 'eli', 'break'].includes(action.mode))
        return { ok: false, error: 'That mode is not available to AI control.' };
      command = { type: 'mode', mode: action.mode as 'slides' | 'discuss' | 'demo' | 'eli' | 'break' };
      break;
    case 'canvas-set': {
      if (typeof action.documentId !== 'string' || !action.documentId)
        return { ok: false, error: 'documentId is required.' };
      const visual = deps.visuals.find((entry) => entry.id === action.documentId);
      if (!visual) return { ok: false, error: 'That visual is not in the active production.' };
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
    default:
      return { ok: false, error: 'Unknown show action.' };
  }
  const applied = deps.apply(command);
  return {
    ok: applied.ok,
    result: applied.body,
    ...(applied.ok ? {} : { refused: (applied.body as { refused?: string })?.refused ?? `HTTP ${applied.status}` }),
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
