import type {
  AiProvider,
  ProviderChatRequest,
  ProviderChatResponse,
  ProviderStatus,
  ToolCallRequest,
} from './ai-provider-types.ts';
import type { InspectedElement } from './drawing-inspection.ts';

export interface SimulatorRecentElement {
  id: string;
  kind: string;
  source: 'approved' | 'pending';
  revision: number | null;
  properties: Partial<InspectedElement>;
}

export interface SimulatorReference {
  status: 'resolved' | 'ambiguous' | 'missing' | 'none';
  targetId?: string;
  target?: Partial<InspectedElement>;
  candidates?: Array<{ id: string; kind: string; text?: string }>;
  clarification?: string;
}

export interface SimulatorContext {
  turnId: string;
  chatCallCount: number;
  requestId: string;
  approvedRevision: number;
  pendingRevision: number | null;
  historyLength: number;
  approvedElements: InspectedElement[];
  currentElements: InspectedElement[];
  selectedElementId: string | null;
  selectedSource: 'approved' | 'pending' | null;
  recentlyModified: SimulatorRecentElement[];
  reference: SimulatorReference;
  lastActionSummary: string | null;
}

export const SIMULATOR_COMMANDS = [
  'Draw a rectangle.',
  'Add a circle.',
  'Draw the solar system.',
  'Show the AI memory diagram.',
  'Move the selected object.',
  'Change its colour.',
  'Undo the last change.',
  'Inspect the drawing.',
  'Clear the canvas.',
] as const;

export const SIMULATOR_MODEL_ID = 'deterministic-scripted';
const CANVAS_WIDTH = 1280;
const CANVAS_HEIGHT = 400;
const PALETTE = ['accent', 'ok', 'danger', 'paper', 'dim', 'ink', 'muted'] as const;
const COLOUR_WORDS: Record<string, string> = {
  blue: 'accent',
  green: 'ok',
  red: 'danger',
  white: 'paper',
  grey: 'dim',
  gray: 'dim',
  black: 'ink',
  teal: 'ok',
  yellow: 'paper',
  orange: 'danger',
  purple: 'accent',
  accent: 'accent',
  ok: 'ok',
  danger: 'danger',
  paper: 'paper',
  dim: 'dim',
  ink: 'ink',
  muted: 'muted',
};

function normalise(text: string): string {
  return text.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function pickColour(message: string, current?: string): string {
  for (const word of Object.keys(COLOUR_WORDS)) {
    if (new RegExp(`\\b${word}\\b`).test(message)) return COLOUR_WORDS[word]!;
  }
  const currentIndex = current ? PALETTE.indexOf(current as (typeof PALETTE)[number]) : -1;
  return PALETTE[(currentIndex + 1 + PALETTE.length) % PALETTE.length]!;
}

function uniqueId(base: string, taken: Set<string>): string {
  if (!taken.has(base)) {
    taken.add(base);
    return base;
  }
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = `${base}-${suffix}`;
    if (!taken.has(candidate)) {
      taken.add(candidate);
      return candidate;
    }
  }
  const candidate = `${base}-${taken.size + 1}`;
  taken.add(candidate);
  return candidate;
}

function takenIds(context: SimulatorContext): Set<string> {
  const ids = new Set<string>();
  for (const entry of [...context.currentElements, ...context.approvedElements]) ids.add(entry.id);
  return ids;
}

function toolResponse(
  context: SimulatorContext,
  name: string,
  args: Record<string, unknown>,
  text = '',
): ProviderChatResponse {
  const call: ToolCallRequest = {
    id: `sim_call_${context.turnId}_${context.chatCallCount}`,
    name,
    arguments: JSON.stringify(args),
  };
  return {
    model: SIMULATOR_MODEL_ID,
    text,
    toolCalls: [call],
    simulated: true,
    finishReason: 'tool_calls',
  };
}

function reply(text: string): ProviderChatResponse {
  return {
    model: SIMULATOR_MODEL_ID,
    text: `Simulated assistant: ${text}`,
    toolCalls: [],
    simulated: true,
    finishReason: 'stop',
  };
}

function targetFromContext(context: SimulatorContext): Partial<InspectedElement> | null {
  if (context.reference?.status === 'resolved') {
    if (context.reference.target) return context.reference.target;
    const id = context.reference.targetId;
    if (id) {
      const found = [...context.currentElements, ...context.approvedElements].find((entry) => entry.id === id);
      if (found) return found;
      const recent = context.recentlyModified.find((entry) => entry.id === id);
      if (recent) return { id: recent.id, kind: recent.kind as InspectedElement['kind'], ...recent.properties };
    }
  }
  if (context.selectedElementId) {
    const found = [...context.currentElements, ...context.approvedElements].find((entry) => entry.id === context.selectedElementId);
    if (found) return found;
  }
  if (context.recentlyModified.length > 0) {
    const latest = context.recentlyModified[context.recentlyModified.length - 1]!;
    const found = [...context.currentElements, ...context.approvedElements].find((entry) => entry.id === latest.id);
    if (found) return found;
    return { id: latest.id, kind: latest.kind as InspectedElement['kind'], ...latest.properties };
  }
  if (context.currentElements.length === 1) return context.currentElements[0];
  return null;
}

function rectangularOps(context: SimulatorContext): Record<string, unknown> {
  const taken = takenIds(context);
  return {
    baseRevision: context.pendingRevision ?? context.approvedRevision,
    requestId: context.requestId,
    ops: [
      {
        op: 'add',
        element: {
          id: uniqueId('sim-rect', taken),
          kind: 'rect',
          x: 160,
          y: 110,
          w: 220,
          h: 130,
          fill: 'accent',
        },
      },
    ],
  };
}

function circleOps(context: SimulatorContext, labelled: boolean): Record<string, unknown> {
  const taken = takenIds(context);
  const ops: unknown[] = [];
  if (labelled) {
    const groupId = uniqueId('sim-circle-group', taken);
    const circleId = uniqueId('sim-circle', taken);
    const labelId = uniqueId('sim-circle-label', taken);
    ops.push({
      op: 'add',
      element: {
        id: groupId,
        kind: 'group',
        transform: { translateX: 300, translateY: 90 },
        children: [
          { id: circleId, kind: 'circle', cx: 80, cy: 80, r: 56, fill: 'ok' },
          { id: labelId, kind: 'text', x: 80, y: 174, text: 'Circle', size: 18, align: 'middle' },
        ],
      },
    });
  } else {
    ops.push({
      op: 'add',
      element: {
        id: uniqueId('sim-circle', taken),
        kind: 'circle',
        cx: 420,
        cy: 190,
        r: 64,
        fill: 'ok',
      },
    });
  }
  return {
    baseRevision: context.pendingRevision ?? context.approvedRevision,
    requestId: context.requestId,
    ops,
  };
}

function solarOps(context: SimulatorContext): Record<string, unknown> {
  const taken = takenIds(context);
  const id = (base: string) => uniqueId(base, taken);
  const caption = id('sim-solar-caption');
  const orbitInner = id('sim-solar-orbit-inner');
  const orbitOuter = id('sim-solar-orbit-outer');
  const sun = id('sim-solar-sun');
  const mercury = id('sim-solar-mercury');
  const earth = id('sim-solar-earth');
  const mars = id('sim-solar-mars');
  const sunLabel = id('sim-solar-label-sun');
  const earthLabel = id('sim-solar-label-earth');
  const note = id('sim-solar-note');
  return {
    baseRevision: context.pendingRevision ?? context.approvedRevision,
    requestId: context.requestId,
    ops: [
      { op: 'add', element: { id: caption, kind: 'text', x: 40, y: 34, text: 'Illustrative solar system - not to scale', size: 20 } },
      { op: 'add', element: { id: orbitInner, kind: 'path', d: 'M 480 200 A 160 60 0 1 0 800 200 A 160 60 0 1 0 480 200', fill: 'transparent', stroke: 'dim' } },
      { op: 'add', element: { id: orbitOuter, kind: 'path', d: 'M 400 200 A 240 100 0 1 0 880 200 A 240 100 0 1 0 400 200', fill: 'transparent', stroke: 'dim' } },
      { op: 'add', element: { id: sun, kind: 'circle', cx: 640, cy: 200, r: 36, fill: 'accent', animate: { scaleFrom: 0.92, scaleTo: 1.08, opacityFrom: 0.85, opacityTo: 1, durationMs: 1800 } } },
      { op: 'add', element: { id: mercury, kind: 'circle', cx: 520, cy: 200, r: 8, fill: 'ok' } },
      { op: 'add', element: { id: earth, kind: 'circle', cx: 640, cy: 260, r: 12, fill: 'accent', animate: { translateXFrom: -12, translateXTo: 12, durationMs: 2400 } } },
      { op: 'add', element: { id: mars, kind: 'circle', cx: 720, cy: 140, r: 10, fill: 'danger' } },
      { op: 'add', element: { id: sunLabel, kind: 'text', x: 612, y: 258, text: 'Sun', size: 14, align: 'middle' } },
      { op: 'add', element: { id: earthLabel, kind: 'text', x: 640, y: 292, text: 'Earth', size: 14, align: 'middle' } },
      { op: 'add', element: { id: note, kind: 'text', x: 40, y: 382, text: 'Orbits and sizes are illustrative, not to scale.', size: 14, color: 'dim' } },
    ],
  };
}

function memoryDiagramOps(context: SimulatorContext): Record<string, unknown> {
  const taken = takenIds(context);
  const id = (base: string) => uniqueId(base, taken);
  return {
    baseRevision: context.pendingRevision ?? context.approvedRevision,
    requestId: context.requestId,
    ops: [
      { op: 'add', element: { id: id('sim-memory-request-box'), kind: 'rect', x: 40, y: 80, w: 200, h: 70, fill: 'accent' } },
      { op: 'add', element: { id: id('sim-memory-request-text'), kind: 'text', x: 60, y: 122, text: 'User request', size: 18 } },
      { op: 'add', element: { id: id('sim-memory-store-box'), kind: 'rect', x: 360, y: 80, w: 240, h: 70, fill: 'ok' } },
      { op: 'add', element: { id: id('sim-memory-store-text'), kind: 'text', x: 380, y: 122, text: 'AI memory store', size: 18 } },
      { op: 'add', element: { id: id('sim-memory-response-box'), kind: 'rect', x: 760, y: 80, w: 220, h: 70, fill: 'accent' } },
      { op: 'add', element: { id: id('sim-memory-response-text'), kind: 'text', x: 780, y: 122, text: 'Response plan', size: 18 } },
      { op: 'add', element: { id: id('sim-memory-link-a'), kind: 'path', d: 'M 240 115 L 360 115', fill: 'transparent', stroke: 'dim' } },
      { op: 'add', element: { id: id('sim-memory-link-b'), kind: 'path', d: 'M 600 115 L 760 115', fill: 'transparent', stroke: 'dim' } },
      { op: 'add', element: { id: id('sim-memory-briefing-box'), kind: 'rect', x: 360, y: 240, w: 240, h: 60, fill: 'paper' } },
      { op: 'add', element: { id: id('sim-memory-briefing-text'), kind: 'text', x: 380, y: 276, text: 'Continuity briefing', size: 16 } },
      { op: 'add', element: { id: id('sim-memory-link-c'), kind: 'path', d: 'M 480 150 L 480 240', fill: 'transparent', stroke: 'dim' } },
      { op: 'add', element: { id: id('sim-memory-note'), kind: 'text', x: 40, y: 360, text: 'Illustrative architecture sketch - not a measured system diagram.', size: 14, color: 'dim' } },
    ],
  };
}

function updatePatchForTarget(
  context: SimulatorContext,
  target: Partial<InspectedElement>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  return {
    baseRevision: context.pendingRevision ?? context.approvedRevision,
    requestId: context.requestId,
    ops: [{ op: 'update', id: target.id, patch }],
  };
}

function movePatch(context: SimulatorContext, message: string, target: Partial<InspectedElement>): Record<string, unknown> | string {
  const step = 40;
  let dx = 0;
  let dy = 0;
  if (/\bleft\b/.test(message)) dx = -step;
  else if (/\bright\b/.test(message)) dx = step;
  else if (/\bup\b/.test(message)) dy = -step;
  else if (/\bdown\b/.test(message)) dy = step;
  else dx = -step;

  if (target.kind === 'rect' && typeof target.x === 'number' && typeof target.y === 'number' && typeof target.w === 'number' && typeof target.h === 'number') {
    const x = clamp(target.x + dx, 0, CANVAS_WIDTH - target.w);
    const y = clamp(target.y + dy, 0, CANVAS_HEIGHT - target.h);
    return updatePatchForTarget(context, target, { x, y });
  }
  if ((target.kind === 'circle' || target.kind === 'ellipse') && typeof target.cx === 'number' && typeof target.cy === 'number') {
    const radiusX = target.kind === 'circle' ? (target.r ?? 0) : (target.rx ?? 0);
    const radiusY = target.kind === 'circle' ? (target.r ?? 0) : (target.ry ?? 0);
    const cx = clamp(target.cx + dx, radiusX, CANVAS_WIDTH - radiusX);
    const cy = clamp(target.cy + dy, radiusY, CANVAS_HEIGHT - radiusY);
    return updatePatchForTarget(context, target, { cx, cy });
  }
  if (target.kind === 'text' && typeof target.x === 'number' && typeof target.y === 'number') {
    const x = clamp(target.x + dx, 0, CANVAS_WIDTH);
    const y = clamp(target.y + dy, 8, CANVAS_HEIGHT);
    return updatePatchForTarget(context, target, { x, y });
  }
  if (target.kind === 'line' && typeof target.x1 === 'number' && typeof target.y1 === 'number' && typeof target.x2 === 'number' && typeof target.y2 === 'number') {
    const minX = Math.min(target.x1, target.x2);
    const maxX = Math.max(target.x1, target.x2);
    const minY = Math.min(target.y1, target.y2);
    const maxY = Math.max(target.y1, target.y2);
    const actualDx = clamp(dx, -minX, CANVAS_WIDTH - maxX);
    const actualDy = clamp(dy, -minY, CANVAS_HEIGHT - maxY);
    return updatePatchForTarget(context, target, {
      x1: target.x1 + actualDx,
      y1: target.y1 + actualDy,
      x2: target.x2 + actualDx,
      y2: target.y2 + actualDy,
    });
  }
  return `Simulated assistant: I can move rectangles, circles, ellipses, text and lines, but "${target.id}" is a ${target.kind ?? 'complex element'}. I did not guess a mutation.`;
}

function resizePatch(context: SimulatorContext, message: string, target: Partial<InspectedElement>): Record<string, unknown> | string {
  const larger = !/\b(smaller|shrink|reduce)\b/.test(message);
  const delta = larger ? 24 : -24;
  if (target.kind === 'rect' && typeof target.x === 'number' && typeof target.y === 'number' && typeof target.w === 'number' && typeof target.h === 'number') {
    const w = clamp(target.w + delta * 2, 20, Math.max(20, CANVAS_WIDTH - target.x));
    const h = clamp(target.h + delta * 2, 20, Math.max(20, CANVAS_HEIGHT - target.y));
    return updatePatchForTarget(context, target, { w, h });
  }
  if (target.kind === 'circle' && typeof target.cx === 'number' && typeof target.cy === 'number' && typeof target.r === 'number') {
    const maxR = Math.min(target.cx, target.cy, CANVAS_WIDTH - target.cx, CANVAS_HEIGHT - target.cy);
    const r = clamp(target.r + delta, 4, Math.max(4, maxR));
    return updatePatchForTarget(context, target, { r });
  }
  if (target.kind === 'ellipse' && typeof target.rx === 'number' && typeof target.ry === 'number' && typeof target.cx === 'number' && typeof target.cy === 'number') {
    const maxRx = Math.min(target.cx, CANVAS_WIDTH - target.cx);
    const maxRy = Math.min(target.cy, CANVAS_HEIGHT - target.cy);
    const rx = clamp(target.rx + delta, 4, Math.max(4, maxRx));
    const ry = clamp(target.ry + delta, 4, Math.max(4, maxRy));
    return updatePatchForTarget(context, target, { rx, ry });
  }
  if (target.kind === 'text' && typeof target.size === 'number') {
    const size = clamp(target.size + (larger ? 4 : -4), 8, 200);
    return updatePatchForTarget(context, target, { size });
  }
  return `Simulated assistant: I could not resize "${target.id}" (${target.kind ?? 'unknown kind'}). No mutation was proposed.`;
}

function colourPatch(context: SimulatorContext, message: string, target: Partial<InspectedElement>): Record<string, unknown> {
  const current = target.kind === 'text' ? undefined : (target.fill ?? target.stroke);
  const colour = pickColour(message, target.kind === 'text' ? undefined : current);
  if (target.kind === 'text') return updatePatchForTarget(context, target, { color: colour });
  if (target.kind === 'line' || target.kind === 'polyline') return updatePatchForTarget(context, target, { stroke: colour });
  return updatePatchForTarget(context, target, { fill: colour });
}

function labelPatch(context: SimulatorContext, message: string, target: Partial<InspectedElement>, rawMessage = message): Record<string, unknown> {
  const colour = !/["']/.test(rawMessage) && Object.keys(COLOUR_WORDS).some((word) => new RegExp(`\\b${word}\\b`).test(message));
  if (colour) return updatePatchForTarget(context, target, { color: pickColour(message) });
  const quoted = /["']([^"']{1,120})["']/.exec(rawMessage);
  const toText = /\bto\s+(.{1,120})$/i.exec(rawMessage);
  const nextText = quoted?.[1]?.trim() || toText?.[1]?.trim().replace(/[.!?]+$/, '') || `${target.text ? `${target.text} ` : 'Label '}(changed)`;
  if (target.kind === 'text') return updatePatchForTarget(context, target, { text: nextText.slice(0, 200) });
  return updatePatchForTarget(context, target, { fill: pickColour(message) });
}

function removePatch(context: SimulatorContext, target: Partial<InspectedElement>): Record<string, unknown> {
  return {
    baseRevision: context.pendingRevision ?? context.approvedRevision,
    requestId: context.requestId,
    ops: [{ op: 'remove', id: target.id }],
  };
}

function describeToolResult(raw: string, context: SimulatorContext): string {
  let parsed: Record<string, unknown> | null = null;
  try {
    const value = JSON.parse(raw) as unknown;
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) parsed = value as Record<string, unknown>;
  } catch {
    return 'Simulated assistant: The tool returned an unreadable result.';
  }
  if (!parsed) return 'Simulated assistant: The tool returned an unreadable result.';
  const ok = parsed.ok === true;
  const tool = typeof parsed.tool === 'string' ? parsed.tool : 'tool';
  const refused = typeof parsed.refused === 'string' ? parsed.refused : typeof parsed.error === 'string' ? parsed.error : '';
  const code = typeof parsed.code === 'string' ? parsed.code : '';
  if (!ok) {
    return `Simulated assistant: ${tool} was refused${code ? ` (${code})` : ''}: ${refused || 'no reason was returned'}.`;
  }
  const resultShape = parsed.result && typeof parsed.result === 'object' && !Array.isArray(parsed.result)
    ? parsed.result as Record<string, unknown>
    : {};
  if (tool === 'read_live_canvas') {
    const approvedRevision = typeof resultShape.approvedRevision === 'number' ? resultShape.approvedRevision : context.approvedRevision;
    const pendingRevision = typeof resultShape.pendingRevision === 'number' ? resultShape.pendingRevision : context.pendingRevision;
    const summary = typeof resultShape.summary === 'string' ? resultShape.summary : 'no approved drawing';
    const inspection = resultShape.inspection && typeof resultShape.inspection === 'object'
      ? resultShape.inspection as { elementCount?: number; findings?: Array<{ code: string; message: string }> }
      : null;
    const findings = Array.isArray(inspection?.findings) ? inspection!.findings! : [];
    const findingText = findings.length > 0
      ? ` Inspection findings: ${findings.slice(0, 3).map((entry) => `${entry.code} (${entry.message})`).join('; ')}.`
      : ' Inspection findings: none.';
    const lastAction = context.lastActionSummary ? ` Last action: ${context.lastActionSummary}.` : '';
    const approvedEmpty = context.approvedElements.length === 0 && (inspection?.elementCount ?? 0) === 0;
    if (approvedEmpty) {
      return `Simulated assistant: Approved revision ${approvedRevision}${pendingRevision !== null ? `, pending revision ${pendingRevision} awaiting director approval` : ', no pending revision'}. The approved canvas is empty — no drawing elements currently exist.${findingText}${lastAction}`;
    }
    return `Simulated assistant: Approved revision ${approvedRevision}${pendingRevision !== null ? `, pending revision ${pendingRevision} awaiting director approval` : ', no pending revision'}. ${summary}.${findingText}${lastAction}`;
  }
  if (tool === 'canvas-patch') {
    const nested = resultShape.result && typeof resultShape.result === 'object' ? resultShape.result as Record<string, unknown> : resultShape;
    const approvedRevision = typeof nested.approvedRevision === 'number' ? nested.approvedRevision : context.approvedRevision;
    const pendingRevision = typeof nested.pendingRevision === 'number' ? nested.pendingRevision : context.pendingRevision;
    const direct = nested.direct === true;
    return `Simulated assistant: Patch accepted as ${direct ? 'direct publication' : 'a pending preview'}. Approved revision ${approvedRevision}${pendingRevision !== null ? `, pending revision ${pendingRevision}` : ''}.${direct ? '' : ' Director approval is required before the audience sees it.'}`;
  }
  if (tool === 'request_show_action') {
    const lastAction = context.lastActionSummary ? ` ${context.lastActionSummary}.` : '';
    return `Simulated assistant: The show action was accepted by the existing validated controller.${lastAction}`;
  }
  return `Simulated assistant: ${tool} completed.`;
}

export function createSimulatorProvider(): AiProvider {
  return {
    id: 'simulator',
    label: 'Offline Simulator',
    kind: 'simulated',
    simulated: true,
    defaultModel: SIMULATOR_MODEL_ID,
    async status(): Promise<ProviderStatus> {
      return {
        id: 'simulator',
        label: 'Offline Simulator',
        kind: 'simulated',
        state: 'ready',
        message: 'Deterministic scripted simulator. This is not a real AI model and makes no external calls.',
        simulated: true,
        selectedModel: SIMULATOR_MODEL_ID,
        models: [
          {
            id: SIMULATOR_MODEL_ID,
            name: 'Deterministic scripted simulator',
            local: true,
            capabilities: ['scripted', 'tools'],
            toolsCapable: true,
            selectable: true,
          },
        ],
        contextTokens: 8192,
        toolsCapable: true,
        capabilities: ['scripted', 'tools'],
        lastCheckedAt: Date.now(),
      };
    },
    async chat(request: ProviderChatRequest): Promise<ProviderChatResponse> {
      const context = request.simulatorContext as SimulatorContext;
      const last = request.messages[request.messages.length - 1];
      if (!context) return reply('Simulator context was missing.');
      if (last?.role === 'tool') return reply(describeToolResult(last.content, context).replace(/^Simulated assistant: /, ''));
      const userMessage = [...request.messages].reverse().find((entry) => entry.role === 'user')?.content ?? '';
      const rawMessage = userMessage.trim();
      const message = normalise(userMessage);
      if (!message) return reply('Ask me to draw, modify, inspect, undo or clear the live canvas. I am a deterministic simulator.');

      if (/\b(inspect|what did you (just )?draw|what is (currently )?(drawn|on( the canvas)?)|explain|describe|read|show me the drawing)\b/.test(message)) {
        return toolResponse(context, 'read_live_canvas', {}, 'Simulated assistant: inspecting the approved canvas.');
      }
      if (/\bundo\b|\brestore (the )?previous\b|\brevert\b|\bgo back\b/.test(message)) {
        return toolResponse(context, 'request_show_action', { action: 'live-canvas-undo' }, 'Simulated assistant: requesting an undo of the last approved revision.');
      }
      if (/\b(clear|erase|empty)\b.*\bcanvas\b|\bclear (it|everything|all)\b|\bclear the drawing\b/.test(message)) {
        return toolResponse(context, 'request_show_action', { action: 'live-canvas-clear' }, 'Simulated assistant: requesting a clear of the live canvas.');
      }
      if (/\bsolar system\b|\bplanets?\b/.test(message)) {
        return toolResponse(context, 'canvas-patch', solarOps(context), 'Simulated assistant: proposing an illustrative solar system sketch.');
      }
      if (/\bmemory diagram\b|\bai memory\b/.test(message)) {
        return toolResponse(context, 'canvas-patch', memoryDiagramOps(context), 'Simulated assistant: proposing an illustrative AI memory diagram.');
      }

      const referenceCommand = /\b(move|make|change|resize|enlarge|shrink|bigger|larger|smaller|delete|remove|colour|color)\b/.test(message)
        || /\b(move|make|change|resize)\s+(it|that|this|the selected|selected|the previous|previous)\b/.test(message);
      if (referenceCommand) {
        if (context.reference.status === 'ambiguous' || context.reference.status === 'missing') {
          return reply(context.reference.clarification ?? 'I could not identify which element you mean. Please name the element id.');
        }
        const target = targetFromContext(context);
        if (!target) {
          return reply('I could not identify a selected or recently modified element. Select an element or name its id first.');
        }
        if (/\b(move|shift|nudge)\b/.test(message)) {
          const patch = movePatch(context, message, target);
          if (typeof patch === 'string') return reply(patch.replace(/^Simulated assistant: /, ''));
          return toolResponse(context, 'canvas-patch', patch, `Simulated assistant: proposing a move for ${target.id}.`);
        }
        if (/\b(make|resize|enlarge|shrink|bigger|larger|smaller)\b/.test(message)) {
          const patch = resizePatch(context, message, target);
          if (typeof patch === 'string') return reply(patch.replace(/^Simulated assistant: /, ''));
          return toolResponse(context, 'canvas-patch', patch, `Simulated assistant: proposing a resize for ${target.id}.`);
        }
        if (/\b(colour|color)\b/.test(message)) {
          return toolResponse(context, 'canvas-patch', colourPatch(context, message, target), `Simulated assistant: proposing a colour change for ${target.id}.`);
        }
        if (/\blabel\b/.test(message) || target.kind === 'text' && /\bchange\b/.test(message)) {
          return toolResponse(context, 'canvas-patch', labelPatch(context, message, target, rawMessage), `Simulated assistant: proposing a label change for ${target.id}.`);
        }
        if (/\b(delete|remove)\b/.test(message)) {
          return toolResponse(context, 'canvas-patch', removePatch(context, target), `Simulated assistant: proposing removal of ${target.id}.`);
        }
      }

      if (/\b(rectangle|rect|box)\b/.test(message) && /\b(draw|add|create|make|place)\b/.test(message)) {
        return toolResponse(context, 'canvas-patch', rectangularOps(context), 'Simulated assistant: proposing a rectangle.');
      }
      if (/\b(circle)\b/.test(message) && /\b(draw|add|create|make|place)\b/.test(message)) {
        const labelled = /\blabel|text\b/.test(message) || /\blabelled\b|\blabeled\b/.test(message);
        return toolResponse(context, 'canvas-patch', circleOps(context, labelled), `Simulated assistant: proposing ${labelled ? 'a labelled circle' : 'a circle'}.`);
      }
      if (/\b(draw|add|create)\b/.test(message) && /\b(circle|rectangle|rect)\b/.test(message)) {
        if (/\bcircle\b/.test(message)) return toolResponse(context, 'canvas-patch', circleOps(context, /\blabell?ed\b/.test(message)), 'Simulated assistant: proposing a circle.');
        return toolResponse(context, 'canvas-patch', rectangularOps(context), 'Simulated assistant: proposing a rectangle.');
      }

      return reply(
        `I did not recognise that command. Supported scripted commands: ${SIMULATOR_COMMANDS.join(' ')} ` +
          'Modification commands also accept phrases such as "Move that circle to the left", "Make it larger" and "Change the previous label".',
      );
    },
  };
}
