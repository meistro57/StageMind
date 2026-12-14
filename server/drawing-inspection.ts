import { validateVisual, type SketchElement, type VisualDocument } from './visual.ts';

export const MAX_INSPECT_ELEMENTS = 40;
export const MAX_INSPECT_FINDINGS = 12;
const MAX_TEXT_CHARS = 120;

export interface InspectedElement {
  id: string;
  kind: SketchElement['kind'];
  parentId?: string;
  bounds?: { x: number; y: number; w: number; h: number };
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  cx?: number;
  cy?: number;
  r?: number;
  rx?: number;
  ry?: number;
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  points?: Array<{ x: number; y: number }>;
  d?: string;
  text?: string;
  size?: number;
  align?: string;
  fill?: string;
  stroke?: string;
  color?: string;
  strokeWidth?: number;
  opacity?: number;
}

export interface DrawingInspection {
  illustrative: boolean;
  elementCount: number;
  elements: InspectedElement[];
  findings: Array<{ code: string; message: string }>;
  truncated: boolean;
}

interface Box { x: number; y: number; w: number; h: number }

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function clampText(value: string, max = MAX_TEXT_CHARS): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function boxFor(element: SketchElement): Box | undefined {
  switch (element.kind) {
    case 'rect': return { x: element.x, y: element.y, w: element.w, h: element.h };
    case 'circle': return { x: element.cx - element.r, y: element.cy - element.r, w: element.r * 2, h: element.r * 2 };
    case 'ellipse': return { x: element.cx - element.rx, y: element.cy - element.ry, w: element.rx * 2, h: element.ry * 2 };
    case 'line': return { x: Math.min(element.x1, element.x2), y: Math.min(element.y1, element.y2), w: Math.abs(element.x2 - element.x1), h: Math.abs(element.y2 - element.y1) };
    case 'polyline': {
      const xs = element.points.map((point) => point.x);
      const ys = element.points.map((point) => point.y);
      if (xs.length === 0 || ys.length === 0) return undefined;
      const minX = Math.min(...xs);
      const minY = Math.min(...ys);
      return { x: minX, y: minY, w: Math.max(...xs) - minX, h: Math.max(...ys) - minY };
    }
    case 'text': {
      const size = finite(element.size) ? element.size : 16;
      const width = Math.min(600, Math.max(size, element.text.length * size * 0.55));
      return { x: element.x, y: element.y - size, w: width, h: size * 1.25 };
    }
    default: return undefined;
  }
}

function overlaps(a: Box, b: Box): boolean {
  if (a.w <= 0 || a.h <= 0 || b.w <= 0 || b.h <= 0) return false;
  const x = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const y = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return x > 2 && y > 2;
}

export function inspectDrawing(document: VisualDocument | null): DrawingInspection {
  if (!document) {
    return { illustrative: true, elementCount: 0, elements: [], findings: [], truncated: false };
  }
  const component = document.components.find((entry) => entry.kind === 'sketch');
  if (!component || component.kind !== 'sketch') {
    return { illustrative: true, elementCount: 0, elements: [], findings: [], truncated: false };
  }
  const elements: InspectedElement[] = [];
  let total = 0;
  let truncated = false;
  const walk = (items: SketchElement[], parentId?: string): void => {
    for (const element of items) {
      total += 1;
      if (elements.length >= MAX_INSPECT_ELEMENTS) {
        truncated = true;
        if (element.kind === 'group') walk(element.children, element.id);
        continue;
      }
      const summary: InspectedElement = { id: element.id, kind: element.kind, ...(parentId ? { parentId } : {}) };
      const record = element as unknown as Record<string, unknown>;
      for (const key of ['x', 'y', 'w', 'h', 'cx', 'cy', 'r', 'rx', 'ry', 'x1', 'y1', 'x2', 'y2', 'size', 'strokeWidth', 'opacity'] as const) {
        if (finite(record[key])) (summary as unknown as Record<string, unknown>)[key] = record[key];
      }
      for (const key of ['text', 'align', 'fill', 'stroke', 'color'] as const) {
        if (typeof record[key] === 'string') (summary as unknown as Record<string, unknown>)[key] = key === 'text' ? clampText(record[key] as string) : record[key];
      }
      if (element.kind === 'polyline') summary.points = element.points.slice(0, 12).map((point) => ({ x: point.x, y: point.y }));
      if (element.kind === 'path') summary.d = clampText(element.d, 160);
      const bounds = boxFor(element);
      if (bounds) summary.bounds = bounds;
      elements.push(summary);
      if (element.kind === 'group') walk(element.children, element.id);
    }
  };
  walk(component.elements);

  const validation = validateVisual(document);
  const findings: Array<{ code: string; message: string }> = validation.ok
    ? []
    : validation.findings.slice(0, MAX_INSPECT_FINDINGS).map((finding) => ({ code: finding.code, message: finding.message }));

  if (findings.length < MAX_INSPECT_FINDINGS) {
    const shapes = elements.filter((entry) => entry.bounds && entry.kind !== 'text' && entry.kind !== 'group');
    for (let index = 0; index < shapes.length && findings.length < MAX_INSPECT_FINDINGS; index += 1) {
      for (let other = index + 1; other < shapes.length && findings.length < MAX_INSPECT_FINDINGS; other += 1) {
        const left = shapes[index]!;
        const right = shapes[other]!;
        if (left.bounds && right.bounds && overlaps(left.bounds, right.bounds)) {
          findings.push({ code: 'inspection.overlap', message: `Elements ${left.id} and ${right.id} overlap.` });
        }
      }
    }
    const labels = elements.filter((entry) => entry.bounds && entry.kind === 'text' && typeof entry.text === 'string');
    for (let index = 0; index < labels.length && findings.length < MAX_INSPECT_FINDINGS; index += 1) {
      for (let other = index + 1; other < labels.length && findings.length < MAX_INSPECT_FINDINGS; other += 1) {
        const left = labels[index]!;
        const right = labels[other]!;
        if (left.bounds && right.bounds && overlaps(left.bounds, right.bounds)) {
          findings.push({ code: 'inspection.overlap', message: `Labels ${left.id} and ${right.id} overlap.` });
        }
      }
    }
  }

  return {
    illustrative: true,
    elementCount: total,
    elements,
    findings,
    truncated,
  };
}
