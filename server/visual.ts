// StageMind Phase 2 -- visual engine (issue #6, slice S6): schema + validation.
//
// The audience canvas is today blank: `stage.html`/`stage.js` render slides and
// `server/stage.ts` holds no visual state. This slice adds the FOUNDATION of the
// visual subsystem and nothing else: the versioned, declarative document schema
// that a visual scene must conform to, and the pure validator that turns
// untrusted input into either a typed VisualDocument or a precise named finding.
//
// Boundaries (Kepler's S6 spec, read at d5ab7f6):
//   - This is the SERVER side of the schema only. Rendering lives in
//     client/visual.js (deterministic, SVG/CSS-only), and wiring a visual
//     document into stage state (canvas:{documentId,step}, the set-document /
//     reveal-step / clear / return-to-plan ops) is a LATER slice (S7).
//   - NO route, NO network, NO clock, NO writes. Validation is a pure function
//     of its input, so every security claim is testable offline.
//   - The AI and a paired phone select from an allowlisted component set and
//     supply data this validator has already constrained. Arbitrary HTML/JS and
//     external executable code never reach the page, by construction: the
//     renderer emits a fixed SVG tag vocabulary and escapes every data value,
//     and this validator refuses anything that is not one of the known kinds.
//   - Every component carries provenance. A number is either backed by a
//     `source` reference or explicitly flagged `illustrative: true`; an
//     unverified number cannot be presented as measured fact.

/** Component kinds the canvas can show. S6 ships all seven; none may be added
 *  without a matching renderer and validation branch. */
export const VISUAL_COMPONENT_KINDS = [
  'bar',
  'line',
  'counter',
  'timeline',
  'progressive-text',
  'node-link',
  'image',
  'sketch',
] as const;

export type VisualComponentKind = (typeof VISUAL_COMPONENT_KINDS)[number];

/** The one document schema version. Bumped only by a breaking, deliberate change. */
export const VISUAL_SCHEMA_VERSION = 1;

/** A stable, path-safe identifier used for cue ids and node/link keys. */
const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** The fixed canvas width the renderer is told, in CSS px. Content is authored
 *  against this width so the SVG is deterministic at a given width. */
export const VISUAL_DEFAULT_WIDTH = 1280;
export const MAX_VISUAL_COMPONENTS = 20;
export const MAX_VISUAL_BYTES = 128 * 1024;
export const MAX_SKETCH_ELEMENTS = 200;
export const MAX_SKETCH_DEPTH = 4;
export const MAX_SKETCH_POINTS = 1000;
export const MAX_SKETCH_TEXT = 4000;
export const MAX_SKETCH_PATH_CHARS = 2000;
export const MAX_SKETCH_ANIMATION_MS = 5000;
export const MAX_SKETCH_ANIMATION_REPEAT = 8;

export const SKETCH_COLORS = ['ink', 'dim', 'muted', 'accent', 'danger', 'ok', 'paper', 'transparent', 'sun', 'amber', 'gold'] as const;
export type SketchColor = (typeof SKETCH_COLORS)[number];

export interface SketchTransform {
  translateX?: number;
  translateY?: number;
  rotate?: number;
  scale?: number;
}

export interface SketchPoint {
  x: number;
  y: number;
}

export interface SketchOrbitAnimation {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  startAngleDeg?: number;
  direction?: 'clockwise' | 'counterclockwise';
  anchor?: SketchPoint;
}

export interface SketchPathFollowAnimation {
  path: string;
  anchor?: SketchPoint;
  orientation?: 'upright' | 'follow-path';
}

export interface SketchAnimation {
  opacityFrom?: number;
  opacityTo?: number;
  translateXFrom?: number;
  translateXTo?: number;
  translateYFrom?: number;
  translateYTo?: number;
  rotateFrom?: number;
  rotateTo?: number;
  scaleFrom?: number;
  scaleTo?: number;
  durationMs?: number;
  delayMs?: number;
  pivot?: SketchPoint;
  repeatCount?: number;
  orbit?: SketchOrbitAnimation;
  pathFollow?: SketchPathFollowAnimation;
}

interface SketchBase {
  id: string;
  color?: SketchColor;
  opacity?: number;
  transform?: SketchTransform;
  animate?: SketchAnimation;
}

export type SketchElement =
  | (SketchBase & { kind: 'rect'; x: number; y: number; w: number; h: number; fill?: SketchColor; stroke?: SketchColor; strokeWidth?: number })
  | (SketchBase & { kind: 'circle'; cx: number; cy: number; r: number; fill?: SketchColor; stroke?: SketchColor; strokeWidth?: number })
  | (SketchBase & { kind: 'ellipse'; cx: number; cy: number; rx: number; ry: number; fill?: SketchColor; stroke?: SketchColor; strokeWidth?: number })
  | (SketchBase & { kind: 'line'; x1: number; y1: number; x2: number; y2: number; strokeWidth?: number })
  | (SketchBase & { kind: 'polyline'; points: Array<{ x: number; y: number }>; strokeWidth?: number })
  | (SketchBase & { kind: 'path'; d: string; fill?: SketchColor; stroke?: SketchColor; strokeWidth?: number })
  | (SketchBase & { kind: 'text'; x: number; y: number; text: string; size?: number; align?: 'start' | 'middle' | 'end' })
  | (SketchBase & { kind: 'group'; children: SketchElement[] });

export interface SketchComponent extends VisualComponentBase {
  kind: 'sketch';
  width?: number;
  height?: number;
  elements: SketchElement[];
}

/** Data shared by every component. `source` is provenance; `units` is the
 *  measurement unit; `illustrative` is mandatory and cannot default. */
export interface VisualComponentBase {
  /** Stable cue id. Unique within a document; never an array index. */
  id: string;
  /** Where the numbers came from. Required unless illustrative is true. */
  source?: string;
  /** The measurement unit ("%", "ms", "people"), or undefined for unitless. */
  units?: string;
  /** Mandatory. true = a labelled illustration; false = asserted as real data,
   *  which then REQUIRES a `source`. There is no "maybe". */
  illustrative: boolean;
  /** Human label. Shown on the canvas and on the director console. */
  title: string;
}

export interface BarDatum {
  label: string;
  value: number;
}

export interface LineDatum {
  x: number;
  y: number;
  label?: string;
}

export interface CounterComponent extends VisualComponentBase {
  kind: 'counter';
  value: number;
  /** Optional target for a filled-vs-goal style display. */
  target?: number;
}

export interface TimelineEvent {
  label: string;
  /** A monotonic position on the timeline. Unit comes from the component. */
  at: number;
  note?: string;
}

export interface NodeLinkNode {
  id: string;
  label: string;
}

export interface NodeLinkLink {
  from: string;
  to: string;
}

export type VisualComponent =
  | SketchComponent
  | (VisualComponentBase & { kind: 'bar'; data: BarDatum[] })
  | (VisualComponentBase & { kind: 'line'; data: LineDatum[] })
  | CounterComponent
  | (VisualComponentBase & { kind: 'timeline'; events: TimelineEvent[]; from?: number; to?: number })
  | (VisualComponentBase & { kind: 'progressive-text'; steps: string[] })
  | (VisualComponentBase & { kind: 'node-link'; nodes: NodeLinkNode[]; links: NodeLinkLink[] })
  | (VisualComponentBase & { kind: 'image'; src: string; alt?: string });

/** A versioned visual document: the declarative scene the canvas shows. */
export interface VisualDocument {
  version: typeof VISUAL_SCHEMA_VERSION;
  /** Stable document id. Unique within a production; used as the cue address. */
  id: string;
  /** The authored canvas width in px. Defaults to VISUAL_DEFAULT_WIDTH. */
  width: number;
  components: VisualComponent[];
}

export interface VisualFinding {
  code:
    | 'document.malformed'
    | 'document.invalid_version'
    | 'document.invalid_id'
    | 'document.invalid_width'
    | 'component.missing'
    | 'component.unknown_kind'
    | 'component.invalid'
    | 'component.missing_id'
    | 'component.duplicate_id'
    | 'component.missing_title'
    | 'component.invalid_illustrative'
    | 'component.missing_source'
    | 'component.invalid_data'
    | 'component.invalid_number'
    | 'component.invalid_path'
    | 'component.invalid_bounds'
    | 'component.invalid_color'
    | 'component.invalid_transform'
    | 'component.invalid_animation'
    | 'component.invalid_depth'
    | 'component.budget'
    | 'document.too_large'
    | 'node-link.unknown_node';
  message: string;
}

export type VisualValidation =
  | { ok: true; document: VisualDocument }
  | { ok: false; findings: VisualFinding[] };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** A resource path (image src) must be relative, traversal-free, and free of
 *  URL schemes and backslashes. The resolved-path confinement happens at the
 *  serving layer; here we refuse anything that could smuggle a scheme or climb. */
function isSafeResourcePath(p: string): boolean {
  if (typeof p !== 'string' || p.length === 0) return false;
  if (p.includes('\0') || p.includes('\\')) return false;
  if (p.startsWith('/') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(p)) return false;
  return !p.split('/').some((seg) => seg === '..');
}

function stringField(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (s.length === 0) return null;
  return s.slice(0, max);
}

/** Validate common fields shared by every component. */
function validateBase(
  raw: Record<string, unknown>,
  findings: VisualFinding[],
  path: string,
): VisualComponentBase | null {
  const id = stringField(raw.id, 64);
  if (!id || !ID_PATTERN.test(id)) {
    findings.push({ code: 'component.missing_id', message: `${path} needs a stable "id" matching ${ID_PATTERN.source}` });
    return null;
  }
  const title = stringField(raw.title, 160);
  if (!title) {
    findings.push({ code: 'component.missing_title', message: `${path} "${id}" needs a non-empty "title"` });
    return null;
  }
  const illustrative = raw.illustrative;
  if (typeof illustrative !== 'boolean') {
    findings.push({ code: 'component.invalid_illustrative', message: `${path} "${id}" must declare "illustrative" as true or false` });
    return null;
  }
  const source = stringField(raw.source, 200);
  if (!illustrative && !source) {
    findings.push({
      code: 'component.missing_source',
      message: `${path} "${id}" is illustrative:false but has no "source" -- an unverified number cannot be presented as measured`,
    });
    return null;
  }
  const units = stringField(raw.units, 24);
  const base: VisualComponentBase = { id, title, illustrative };
  if (source) base.source = source;
  if (units) base.units = units;
  return base;
}

function validateDataPoints(
  raw: unknown,
  findings: VisualFinding[],
  path: string,
  makePoint: (entry: Record<string, unknown>, index: number) => BarDatum | null,
): BarDatum[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    findings.push({ code: 'component.invalid_data', message: `${path} needs a non-empty "data" array` });
    return [];
  }
  const out: BarDatum[] = [];
  raw.forEach((entry, i) => {
    if (!isPlainObject(entry)) {
      findings.push({ code: 'component.invalid_data', message: `${path} data[${i}] is not an object` });
      return;
    }
    const point = makePoint(entry, i);
    if (point) out.push(point);
  });
  return out;
}

const PATH_COMMANDS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

function validSketchColor(value: unknown): SketchColor | undefined {
  return typeof value === 'string' && (SKETCH_COLORS as readonly string[]).includes(value) ? (value as SketchColor) : undefined;
}

function inRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function validateTransform(raw: unknown, width: number, height: number, path: string, findings: VisualFinding[]): SketchTransform | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    findings.push({ code: 'component.invalid_transform', message: `${path} transform must be an object` });
    return undefined;
  }
  const out: SketchTransform = {};
  if (raw.translateX !== undefined) {
    if (!inRange(raw.translateX, -width, width)) { findings.push({ code: 'component.invalid_transform', message: `${path} translateX is out of bounds` }); return undefined; }
    out.translateX = raw.translateX;
  }
  if (raw.translateY !== undefined) {
    if (!inRange(raw.translateY, -height, height)) { findings.push({ code: 'component.invalid_transform', message: `${path} translateY is out of bounds` }); return undefined; }
    out.translateY = raw.translateY;
  }
  if (raw.rotate !== undefined) {
    if (!inRange(raw.rotate, -360, 360)) { findings.push({ code: 'component.invalid_transform', message: `${path} rotate is out of bounds` }); return undefined; }
    out.rotate = raw.rotate;
  }
  if (raw.scale !== undefined) {
    if (!inRange(raw.scale, 0.1, 5)) { findings.push({ code: 'component.invalid_transform', message: `${path} scale is out of bounds` }); return undefined; }
    out.scale = raw.scale;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function validatePointField(raw: unknown, width: number, height: number, path: string, findings: VisualFinding[]): SketchPoint | undefined {
  if (!isPlainObject(raw)) {
    findings.push({ code: 'component.invalid_animation', message: `${path} must be an object with x and y` });
    return undefined;
  }
  const before = findings.length;
  const allowed = new Set(['x', 'y']);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) findings.push({ code: 'component.invalid_animation', message: `${path} has unknown key "${key}"` });
  }
  const x = raw.x;
  const y = raw.y;
  if (!inRange(x, 0, width) || !inRange(y, 0, height)) {
    findings.push({ code: 'component.invalid_animation', message: `${path} point is out of bounds` });
    return undefined;
  }
  if (findings.length > before) return undefined;
  return { x, y };
}

function validateAnimation(raw: unknown, width: number, height: number, path: string, findings: VisualFinding[]): SketchAnimation | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    findings.push({ code: 'component.invalid_animation', message: `${path} animate must be an object` });
    return undefined;
  }
  const allowedKeys = new Set([
    'opacityFrom', 'opacityTo', 'translateXFrom', 'translateXTo', 'translateYFrom', 'translateYTo',
    'rotateFrom', 'rotateTo', 'scaleFrom', 'scaleTo', 'durationMs', 'delayMs', 'pivot', 'repeatCount',
    'orbit', 'pathFollow',
  ]);
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) {
      findings.push({ code: 'component.invalid_animation', message: `${path} animate has unknown key "${key}"` });
      return undefined;
    }
  }
  const out: SketchAnimation = {};
  const opacity = ['opacityFrom', 'opacityTo'] as const;
  const translateX = ['translateXFrom', 'translateXTo'] as const;
  const translateY = ['translateYFrom', 'translateYTo'] as const;
  const rotate = ['rotateFrom', 'rotateTo'] as const;
  const scale = ['scaleFrom', 'scaleTo'] as const;
  for (const key of opacity) {
    if (raw[key] !== undefined) {
      if (!inRange(raw[key], 0, 1)) { findings.push({ code: 'component.invalid_animation', message: `${path} ${key} is out of bounds` }); return undefined; }
      out[key] = raw[key];
    }
  }
  for (const key of translateX) {
    if (raw[key] !== undefined) {
      if (!inRange(raw[key], -width, width)) { findings.push({ code: 'component.invalid_animation', message: `${path} ${key} is out of bounds` }); return undefined; }
      out[key] = raw[key];
    }
  }
  for (const key of translateY) {
    if (raw[key] !== undefined) {
      if (!inRange(raw[key], -height, height)) { findings.push({ code: 'component.invalid_animation', message: `${path} ${key} is out of bounds` }); return undefined; }
      out[key] = raw[key];
    }
  }
  for (const key of rotate) {
    if (raw[key] !== undefined) {
      if (!inRange(raw[key], -360, 360)) { findings.push({ code: 'component.invalid_animation', message: `${path} ${key} is out of bounds` }); return undefined; }
      out[key] = raw[key];
    }
  }
  for (const key of scale) {
    if (raw[key] !== undefined) {
      if (!inRange(raw[key], 0.1, 5)) { findings.push({ code: 'component.invalid_animation', message: `${path} ${key} is out of bounds` }); return undefined; }
      out[key] = raw[key];
    }
  }
  if (raw.durationMs !== undefined) {
    if (!inRange(raw.durationMs, 0, MAX_SKETCH_ANIMATION_MS)) { findings.push({ code: 'component.invalid_animation', message: `${path} durationMs is out of bounds` }); return undefined; }
    out.durationMs = raw.durationMs;
  }
  if (raw.delayMs !== undefined) {
    if (!inRange(raw.delayMs, 0, MAX_SKETCH_ANIMATION_MS)) { findings.push({ code: 'component.invalid_animation', message: `${path} delayMs is out of bounds` }); return undefined; }
    out.delayMs = raw.delayMs;
  }
  if (raw.pivot !== undefined) {
    const pivot = validatePointField(raw.pivot, width, height, `${path}.pivot`, findings);
    if (!pivot) return undefined;
    out.pivot = pivot;
  }
  if (raw.repeatCount !== undefined) {
    const repeatCount = raw.repeatCount;
    if (typeof repeatCount !== 'number' || !Number.isInteger(repeatCount) || repeatCount < 1 || repeatCount > MAX_SKETCH_ANIMATION_REPEAT) {
      findings.push({ code: 'component.invalid_animation', message: `${path} repeatCount must be an integer from 1 to ${MAX_SKETCH_ANIMATION_REPEAT}` });
      return undefined;
    }
    out.repeatCount = repeatCount;
  }
  if (raw.orbit !== undefined) {
    if (!isPlainObject(raw.orbit)) {
      findings.push({ code: 'component.invalid_animation', message: `${path} orbit must be an object` });
      return undefined;
    }
    const allowedOrbit = new Set(['cx', 'cy', 'rx', 'ry', 'startAngleDeg', 'direction', 'anchor']);
    for (const key of Object.keys(raw.orbit)) {
      if (!allowedOrbit.has(key)) {
        findings.push({ code: 'component.invalid_animation', message: `${path} orbit has unknown key "${key}"` });
        return undefined;
      }
    }
    const orbit = raw.orbit;
    if (!inRange(orbit.cx, 0, width) || !inRange(orbit.cy, 0, height) || !inRange(orbit.rx, 0, width) || !inRange(orbit.ry, 0, height)) {
      findings.push({ code: 'component.invalid_animation', message: `${path} orbit centre or radii are out of bounds` });
      return undefined;
    }
    if (!(orbit.rx > 0) || !(orbit.ry > 0) || orbit.cx - orbit.rx < 0 || orbit.cx + orbit.rx > width || orbit.cy - orbit.ry < 0 || orbit.cy + orbit.ry > height) {
      findings.push({ code: 'component.invalid_bounds', message: `${path} orbit ellipse leaves the sketch bounds` });
      return undefined;
    }
    if (orbit.startAngleDeg !== undefined && !inRange(orbit.startAngleDeg, 0, 360)) {
      findings.push({ code: 'component.invalid_animation', message: `${path} orbit startAngleDeg is out of bounds` });
      return undefined;
    }
    if (orbit.direction !== undefined && orbit.direction !== 'clockwise' && orbit.direction !== 'counterclockwise') {
      findings.push({ code: 'component.invalid_animation', message: `${path} orbit direction must be clockwise or counterclockwise` });
      return undefined;
    }
    const orbitOut: SketchOrbitAnimation = { cx: orbit.cx, cy: orbit.cy, rx: orbit.rx, ry: orbit.ry };
    if (orbit.startAngleDeg !== undefined) orbitOut.startAngleDeg = orbit.startAngleDeg;
    if (orbit.direction !== undefined) orbitOut.direction = orbit.direction;
    if (orbit.anchor !== undefined) {
      const anchor = validatePointField(orbit.anchor, width, height, `${path}.orbit.anchor`, findings);
      if (!anchor) return undefined;
      orbitOut.anchor = anchor;
    }
    out.orbit = orbitOut;
  }
  if (raw.pathFollow !== undefined) {
    if (!isPlainObject(raw.pathFollow)) {
      findings.push({ code: 'component.invalid_animation', message: `${path} pathFollow must be an object` });
      return undefined;
    }
    const allowedPath = new Set(['path', 'anchor', 'orientation']);
    for (const key of Object.keys(raw.pathFollow)) {
      if (!allowedPath.has(key)) {
        findings.push({ code: 'component.invalid_animation', message: `${path} pathFollow has unknown key "${key}"` });
        return undefined;
      }
    }
    if (raw.pathFollow.orientation !== undefined && raw.pathFollow.orientation !== 'upright' && raw.pathFollow.orientation !== 'follow-path') {
      findings.push({ code: 'component.invalid_animation', message: `${path} pathFollow orientation must be upright or follow-path` });
      return undefined;
    }
    const before = findings.length;
    const validatedPath = validatePathData(raw.pathFollow.path, width, height, `${path}.pathFollow.path`, findings);
    if (findings.length > before || !validatedPath) return undefined;
    const pathOut: SketchPathFollowAnimation = { path: validatedPath };
    if (raw.pathFollow.orientation !== undefined) pathOut.orientation = raw.pathFollow.orientation;
    if (raw.pathFollow.anchor !== undefined) {
      const anchor = validatePointField(raw.pathFollow.anchor, width, height, `${path}.pathFollow.anchor`, findings);
      if (!anchor) return undefined;
      pathOut.anchor = anchor;
    }
    out.pathFollow = pathOut;
  }
  if (out.orbit && out.pathFollow) {
    findings.push({ code: 'component.invalid_animation', message: `${path} animate cannot combine orbit and pathFollow` });
    return undefined;
  }
  if ((out.orbit || out.pathFollow) && (out.translateXFrom !== undefined || out.translateXTo !== undefined || out.translateYFrom !== undefined || out.translateYTo !== undefined || out.rotateFrom !== undefined || out.rotateTo !== undefined || out.scaleFrom !== undefined || out.scaleTo !== undefined)) {
    findings.push({ code: 'component.invalid_animation', message: `${path} animate cannot combine orbit/pathFollow with translate, rotate or scale` });
    return undefined;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function validatePathData(value: unknown, width: number, height: number, path: string, findings: VisualFinding[]): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_SKETCH_PATH_CHARS) {
    findings.push({ code: 'component.invalid_path', message: `${path} path d must be a bounded string` });
    return undefined;
  }
  if (!/^[MLHVCSQTAZ0-9eE+.,\-\s]+$/.test(value)) {
    findings.push({ code: 'component.invalid_path', message: `${path} path d contains unsupported characters` });
    return undefined;
  }
  let index = 0;
  let commands = 0;
  while (index < value.length) {
    while (index < value.length && /\s|,/.test(value[index]!)) index += 1;
    if (index >= value.length) break;
    const command = value[index]!;
    const arity = PATH_COMMANDS[command];
    if (arity === undefined) {
      findings.push({ code: 'component.invalid_path', message: `${path} path command ${command} is not allowlisted` });
      return undefined;
    }
    commands += 1;
    if (commands > 200) {
      findings.push({ code: 'component.invalid_path', message: `${path} path has too many commands` });
      return undefined;
    }
    index += 1;
    const numbers: number[] = [];
    for (let i = 0; i < arity; i += 1) {
      while (index < value.length && /\s|,/.test(value[index]!)) index += 1;
      const match = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(value.slice(index));
      if (!match) {
        findings.push({ code: 'component.invalid_path', message: `${path} path command ${command} needs ${arity} numbers` });
        return undefined;
      }
      const number = Number(match[0]);
      if (!Number.isFinite(number)) {
        findings.push({ code: 'component.invalid_path', message: `${path} path has a non-finite number` });
        return undefined;
      }
      numbers.push(number);
      index += match[0].length;
    }
    const fmt = command;
    if (fmt === 'H') {
      if (!inRange(numbers[0], 0, width)) {
        findings.push({ code: 'component.invalid_bounds', message: `${path} horizontal path coordinate is out of bounds` });
        return undefined;
      }
    } else if (fmt === 'V') {
      if (!inRange(numbers[0], 0, height)) {
        findings.push({ code: 'component.invalid_bounds', message: `${path} vertical path coordinate is out of bounds` });
        return undefined;
      }
    } else if (fmt === 'A') {
      if (!inRange(numbers[0], 0, width) || !inRange(numbers[1], 0, height) || !inRange(numbers[2], 0, 360) || (numbers[3] !== 0 && numbers[3] !== 1) || (numbers[4] !== 0 && numbers[4] !== 1) || !inRange(numbers[5], 0, width) || !inRange(numbers[6], 0, height)) {
        findings.push({ code: 'component.invalid_bounds', message: `${path} arc is out of bounds` });
        return undefined;
      }
    } else if (fmt !== 'Z') {
      const pairs = Math.floor(numbers.length / 2);
      for (let p = 0; p < pairs; p += 1) {
        if (!inRange(numbers[p * 2], 0, width) || !inRange(numbers[p * 2 + 1], 0, height)) {
          findings.push({ code: 'component.invalid_bounds', message: `${path} path coordinate is out of bounds` });
          return undefined;
        }
      }
    }
  }
  if (commands === 0) {
    findings.push({ code: 'component.invalid_path', message: `${path} path d must contain at least one command` });
    return undefined;
  }
  return value;
}

function sketchStrokeWidth(value: unknown): number | undefined {
  return inRange(value, 0, 20) ? value : undefined;
}

function sketchColorField(raw: Record<string, unknown>, key: string, findings: VisualFinding[], path: string): SketchColor | undefined | null {
  if (raw[key] === undefined) return undefined;
  const color = validSketchColor(raw[key]);
  if (!color) {
    findings.push({ code: 'component.invalid_color', message: `${path} ${key} uses a colour outside the fixed palette` });
    return null;
  }
  return color;
}

function validateSketchElement(
  raw: unknown,
  width: number,
  height: number,
  path: string,
  findings: VisualFinding[],
  budget: { count: number; points: number; text: number; ids: Set<string> },
  depth: number,
): SketchElement | null {
  if (!isPlainObject(raw)) {
    findings.push({ code: 'component.invalid', message: `${path} is not an object` });
    return null;
  }
  const id = stringField(raw.id, 64);
  if (!id || !ID_PATTERN.test(id)) {
    findings.push({ code: 'component.missing_id', message: `${path} needs a stable id` });
    return null;
  }
  if (budget.ids.has(id)) {
    findings.push({ code: 'component.duplicate_id', message: `${path} duplicates id ${id}` });
    return null;
  }
  budget.ids.add(id);
  budget.count += 1;
  if (budget.count > MAX_SKETCH_ELEMENTS) {
    findings.push({ code: 'component.budget', message: `${path} exceeds the sketch element limit` });
    return null;
  }
  const color = raw.color === undefined ? undefined : validSketchColor(raw.color);
  if (raw.color !== undefined && color === undefined) {
    findings.push({ code: 'component.invalid_color', message: `${path} uses a colour outside the fixed palette` });
    return null;
  }
  const opacity = raw.opacity === undefined ? undefined : raw.opacity;
  if (opacity !== undefined && !inRange(opacity, 0, 1)) {
    findings.push({ code: 'component.invalid_bounds', message: `${path} opacity is out of bounds` });
    return null;
  }
  const transform = validateTransform(raw.transform, width, height, path, findings);
  const animate = validateAnimation(raw.animate, width, height, path, findings);
  const base = { id, ...(color ? { color } : {}), ...(opacity !== undefined ? { opacity } : {}), ...(transform ? { transform } : {}), ...(animate ? { animate } : {}) };

  switch (raw.kind) {
    case 'rect': {
      if (!inRange(raw.x, 0, width) || !inRange(raw.y, 0, height) || !inRange(raw.w, 0, width) || !inRange(raw.h, 0, height) || raw.x + raw.w > width || raw.y + raw.h > height) {
        findings.push({ code: 'component.invalid_bounds', message: `${path} rect is out of bounds` });
        return null;
      }
      const fill = sketchColorField(raw, 'fill', findings, path);
      const stroke = sketchColorField(raw, 'stroke', findings, path);
      if (fill === null || stroke === null) return null;
      const strokeWidth = raw.strokeWidth === undefined ? undefined : sketchStrokeWidth(raw.strokeWidth);
      if (raw.strokeWidth !== undefined && strokeWidth === undefined) {
        findings.push({ code: 'component.invalid_bounds', message: `${path} rect strokeWidth is out of bounds` });
        return null;
      }
      return { ...base, kind: 'rect', x: raw.x, y: raw.y, w: raw.w, h: raw.h, ...(fill ? { fill } : {}), ...(stroke ? { stroke } : {}), ...(strokeWidth !== undefined ? { strokeWidth } : {}) };
    }
    case 'circle': {
      if (!inRange(raw.cx, 0, width) || !inRange(raw.cy, 0, height) || !inRange(raw.r, 0, Math.min(width, height)) || raw.cx - raw.r < 0 || raw.cx + raw.r > width || raw.cy - raw.r < 0 || raw.cy + raw.r > height) {
        findings.push({ code: 'component.invalid_bounds', message: `${path} circle is out of bounds` });
        return null;
      }
      const fill = sketchColorField(raw, 'fill', findings, path);
      const stroke = sketchColorField(raw, 'stroke', findings, path);
      if (fill === null || stroke === null) return null;
      if (raw.strokeWidth !== undefined && sketchStrokeWidth(raw.strokeWidth) === undefined) { findings.push({ code: 'component.invalid_bounds', message: `${path} circle strokeWidth is out of bounds` }); return null; }
      return { ...base, kind: 'circle', cx: raw.cx, cy: raw.cy, r: raw.r, ...(fill ? { fill } : {}), ...(stroke ? { stroke } : {}), ...(raw.strokeWidth !== undefined ? { strokeWidth: raw.strokeWidth as number } : {}) };
    }
    case 'ellipse': {
      if (!inRange(raw.cx, 0, width) || !inRange(raw.cy, 0, height) || !inRange(raw.rx, 0, width) || !inRange(raw.ry, 0, height) || raw.cx - raw.rx < 0 || raw.cx + raw.rx > width || raw.cy - raw.ry < 0 || raw.cy + raw.ry > height) {
        findings.push({ code: 'component.invalid_bounds', message: `${path} ellipse is out of bounds` });
        return null;
      }
      const fill = sketchColorField(raw, 'fill', findings, path);
      const stroke = sketchColorField(raw, 'stroke', findings, path);
      if (fill === null || stroke === null) return null;
      if (raw.strokeWidth !== undefined && sketchStrokeWidth(raw.strokeWidth) === undefined) { findings.push({ code: 'component.invalid_bounds', message: `${path} ellipse strokeWidth is out of bounds` }); return null; }
      return { ...base, kind: 'ellipse', cx: raw.cx, cy: raw.cy, rx: raw.rx, ry: raw.ry, ...(fill ? { fill } : {}), ...(stroke ? { stroke } : {}), ...(raw.strokeWidth !== undefined ? { strokeWidth: raw.strokeWidth as number } : {}) };
    }
    case 'line': {
      if (!inRange(raw.x1, 0, width) || !inRange(raw.y1, 0, height) || !inRange(raw.x2, 0, width) || !inRange(raw.y2, 0, height)) {
        findings.push({ code: 'component.invalid_bounds', message: `${path} line is out of bounds` });
        return null;
      }
      const stroke = sketchColorField(raw, 'stroke', findings, path);
      if (stroke === null) return null;
      if (raw.strokeWidth !== undefined && sketchStrokeWidth(raw.strokeWidth) === undefined) { findings.push({ code: 'component.invalid_bounds', message: `${path} line strokeWidth is out of bounds` }); return null; }
      return { ...base, kind: 'line', x1: raw.x1, y1: raw.y1, x2: raw.x2, y2: raw.y2, ...(stroke ? { stroke } : {}), ...(raw.strokeWidth !== undefined ? { strokeWidth: raw.strokeWidth as number } : {}) };
    }
    case 'polyline': {
      if (!Array.isArray(raw.points) || raw.points.length < 2 || raw.points.length > 200) {
        findings.push({ code: 'component.invalid_data', message: `${path} polyline needs 2-200 points` });
        return null;
      }
      const points: Array<{ x: number; y: number }> = [];
      for (const entry of raw.points) {
        if (!isPlainObject(entry) || !inRange(entry.x, 0, width) || !inRange(entry.y, 0, height)) {
          findings.push({ code: 'component.invalid_bounds', message: `${path} polyline point is out of bounds` });
          return null;
        }
        points.push({ x: entry.x, y: entry.y });
      }
      budget.points += points.length;
      if (budget.points > MAX_SKETCH_POINTS) {
        findings.push({ code: 'component.budget', message: `${path} exceeds the sketch point limit` });
        return null;
      }
      const stroke = sketchColorField(raw, 'stroke', findings, path);
      if (stroke === null) return null;
      if (raw.strokeWidth !== undefined && sketchStrokeWidth(raw.strokeWidth) === undefined) { findings.push({ code: 'component.invalid_bounds', message: `${path} polyline strokeWidth is out of bounds` }); return null; }
      return { ...base, kind: 'polyline', points, ...(stroke ? { stroke } : {}), ...(raw.strokeWidth !== undefined ? { strokeWidth: raw.strokeWidth as number } : {}) };
    }
    case 'path': {
      const d = validatePathData(raw.d, width, height, path, findings);
      if (!d) return null;
      const fill = sketchColorField(raw, 'fill', findings, path);
      const stroke = sketchColorField(raw, 'stroke', findings, path);
      if (fill === null || stroke === null) return null;
      if (raw.strokeWidth !== undefined && sketchStrokeWidth(raw.strokeWidth) === undefined) { findings.push({ code: 'component.invalid_bounds', message: `${path} path strokeWidth is out of bounds` }); return null; }
      return { ...base, kind: 'path', d, ...(fill ? { fill } : {}), ...(stroke ? { stroke } : {}), ...(raw.strokeWidth !== undefined ? { strokeWidth: raw.strokeWidth as number } : {}) };
    }
    case 'text': {
      const text = stringField(raw.text, 200);
      if (!text || !inRange(raw.x, 0, width) || !inRange(raw.y, 0, height)) {
        findings.push({ code: 'component.invalid_bounds', message: `${path} text is missing or out of bounds` });
        return null;
      }
      budget.text += text.length;
      if (budget.text > MAX_SKETCH_TEXT) {
        findings.push({ code: 'component.budget', message: `${path} exceeds the sketch text limit` });
        return null;
      }
      if (raw.align !== undefined && raw.align !== 'start' && raw.align !== 'middle' && raw.align !== 'end') {
        findings.push({ code: 'component.invalid', message: `${path} text align is not allowlisted` });
        return null;
      }
      if (raw.size !== undefined && !inRange(raw.size, 8, 200)) {
        findings.push({ code: 'component.invalid_bounds', message: `${path} text size is out of bounds` });
        return null;
      }
      const align = raw.align as 'start' | 'middle' | 'end' | undefined;
      return { ...base, kind: 'text', x: raw.x, y: raw.y, text, ...(raw.size !== undefined ? { size: raw.size as number } : {}), ...(align ? { align } : {}) };
    }
    case 'group': {
      if (depth + 1 > MAX_SKETCH_DEPTH) {
        findings.push({ code: 'component.invalid_depth', message: `${path} exceeds the sketch nesting limit` });
        return null;
      }
      if (!Array.isArray(raw.children) || raw.children.length === 0) {
        findings.push({ code: 'component.invalid_data', message: `${path} group needs children` });
        return null;
      }
      const children: SketchElement[] = [];
      for (const [index, child] of raw.children.entries()) {
        const before = findings.length;
        const built = validateSketchElement(child, width, height, `${path}.children[${index}]`, findings, budget, depth + 1);
        if (built) children.push(built);
        else if (findings.length === before) {
          findings.push({ code: 'component.invalid', message: `${path}.children[${index}] could not be validated` });
        }
      }
      if (children.length === 0) {
        findings.push({ code: 'component.invalid_data', message: `${path} group has no valid children` });
        return null;
      }
      return { ...base, kind: 'group', children };
    }
    default:
      findings.push({ code: 'component.unknown_kind', message: `${path} has unknown sketch kind` });
      return null;
  }
}

function validateSketch(raw: Record<string, unknown>, base: VisualComponentBase, documentWidth: number, path: string, findings: VisualFinding[]): SketchComponent | null {
  const width = raw.width === undefined ? documentWidth : raw.width;
  const height = raw.height === undefined ? 400 : raw.height;
  if (!inRange(width, 100, 8192) || !inRange(height, 100, 2000)) {
    findings.push({ code: 'component.invalid_bounds', message: `${path} sketch width/height are out of bounds` });
    return null;
  }
  if (!Array.isArray(raw.elements) || raw.elements.length === 0) {
    findings.push({ code: 'component.invalid_data', message: `${path} sketch needs a non-empty elements array` });
    return null;
  }
  const budget = { count: 0, points: 0, text: 0, ids: new Set<string>() };
  const elements: SketchElement[] = [];
  for (const [index, element] of raw.elements.entries()) {
    const before = findings.length;
    const built = validateSketchElement(element, width, height, `${path}.elements[${index}]`, findings, budget, 0);
    if (built) elements.push(built);
    else if (findings.length === before) {
      findings.push({ code: 'component.invalid', message: `${path}.elements[${index}] could not be validated` });
    }
  }
  if (elements.length === 0) {
    findings.push({ code: 'component.invalid_data', message: `${path} "${base.id}" has no valid elements after validation` });
    return null;
  }
  return { ...base, kind: 'sketch', width, height, elements };
}

/** Validate an untrusted payload into a typed, safe VisualDocument. Pure. */
export function validateVisual(payload: unknown): VisualValidation {
  const findings: VisualFinding[] = [];

  if (!isPlainObject(payload)) {
    return { ok: false, findings: [{ code: 'document.malformed', message: 'a visual document must be a JSON object' }] };
  }

  if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > MAX_VISUAL_BYTES) {
    return { ok: false, findings: [{ code: 'document.too_large', message: `visual document exceeds ${MAX_VISUAL_BYTES} bytes` }] };
  }

  // -- version ------------------------------------------------------------
  if (payload.version !== VISUAL_SCHEMA_VERSION) {
    findings.push({
      code: 'document.invalid_version',
      message: `unsupported "version" (expected ${VISUAL_SCHEMA_VERSION}); an unknown schema must not be guessed at`,
    });
  }

  // -- id -----------------------------------------------------------------
  const docId = stringField(payload.id, 64);
  if (!docId || !ID_PATTERN.test(docId)) {
    findings.push({ code: 'document.invalid_id', message: `a visual document needs a stable "id" matching ${ID_PATTERN.source}` });
  }

  // -- width ---------------------------------------------------------------
  const width: unknown = payload.width === undefined ? VISUAL_DEFAULT_WIDTH : payload.width;
  if (typeof width !== 'number' || !Number.isInteger(width) || width < 1 || width > 8192) {
    findings.push({ code: 'document.invalid_width', message: '"width" must be an integer between 1 and 8192' });
  }
  const safeWidth: number = typeof width === 'number' ? width : VISUAL_DEFAULT_WIDTH;

  // -- components ----------------------------------------------------------
  let components: VisualComponent[] = [];
  if (!Array.isArray(payload.components) || payload.components.length === 0) {
    findings.push({ code: 'component.missing', message: 'a visual document needs a non-empty "components" array' });
  } else {
    if (payload.components.length > MAX_VISUAL_COMPONENTS) {
      findings.push({ code: 'component.budget', message: `visual document exceeds ${MAX_VISUAL_COMPONENTS} components` });
    }
    const seenIds = new Set<string>();
    payload.components.forEach((entry, index) => {
      const path = `components[${index}]`;
      if (!isPlainObject(entry)) {
        findings.push({ code: 'component.invalid', message: `${path} is not an object` });
        return;
      }
      const raw = entry as Record<string, unknown>;
      if (typeof raw.kind !== 'string' || !(VISUAL_COMPONENT_KINDS as readonly string[]).includes(raw.kind)) {
        findings.push({ code: 'component.unknown_kind', message: `${path} has unknown "kind"` });
        return;
      }
      const base = validateBase(raw, findings, path);
      if (!base) return;

      if (seenIds.has(base.id)) {
        findings.push({ code: 'component.duplicate_id', message: `"${base.id}" is declared more than once` });
        return;
      }
      seenIds.add(base.id);

      let built: VisualComponent | null = null;
      switch (raw.kind) {
        case 'bar': {
          const data = validateDataPoints(raw.data, findings, `${path} "${base.id}"`, (e, i) => {
            const label = stringField(e.label, 120);
            if (!label) { findings.push({ code: 'component.invalid_data', message: `${path} "${base.id}" data[${i}] needs a label` }); return null; }
            if (!isFiniteNumber(e.value)) { findings.push({ code: 'component.invalid_number', message: `${path} "${base.id}" data[${i}] value must be a finite number` }); return null; }
            return { label, value: e.value };
          });
          built = { ...base, kind: 'bar', data };
          break;
        }
        case 'line': {
          const dataRaw = raw.data;
          if (!Array.isArray(dataRaw) || dataRaw.length < 2) {
            findings.push({ code: 'component.invalid_data', message: `${path} "${base.id}" needs a "data" array with at least two points` });
            break;
          }
          const lineData: LineDatum[] = [];
          dataRaw.forEach((e, i) => {
            if (!isPlainObject(e)) return;
            if (!isFiniteNumber(e.x) || !isFiniteNumber(e.y)) { findings.push({ code: 'component.invalid_number', message: `${path} "${base.id}" data[${i}] x/y must be finite numbers` }); return; }
            const d: LineDatum = { x: e.x as number, y: e.y as number };
            const label = stringField(e.label, 120);
            if (label) d.label = label;
            lineData.push(d);
          });
          built = { ...base, kind: 'line', data: lineData };
          break;
        }
        case 'counter': {
          if (!isFiniteNumber(raw.value)) {
            findings.push({ code: 'component.invalid_number', message: `${path} "${base.id}" "value" must be a finite number` });
            break;
          }
          const c: CounterComponent = { ...base, kind: 'counter', value: raw.value as number };
          if (raw.target !== undefined) {
            if (!isFiniteNumber(raw.target)) { findings.push({ code: 'component.invalid_number', message: `${path} "${base.id}" "target" must be a finite number` }); break; }
            c.target = raw.target as number;
          }
          built = c;
          break;
        }
        case 'timeline': {
          const eventsRaw = raw.events;
          if (!Array.isArray(eventsRaw) || eventsRaw.length === 0) {
            findings.push({ code: 'component.invalid_data', message: `${path} "${base.id}" needs a non-empty "events" array` });
            break;
          }
          const events: TimelineEvent[] = [];
          eventsRaw.forEach((e, i) => {
            if (!isPlainObject(e)) { findings.push({ code: 'component.invalid_data', message: `${path} "${base.id}" events[${i}] is not an object` }); return; }
            const label = stringField(e.label, 120);
            if (!label) { findings.push({ code: 'component.invalid_data', message: `${path} "${base.id}" events[${i}] needs a label` }); return; }
            if (!isFiniteNumber(e.at)) { findings.push({ code: 'component.invalid_number', message: `${path} "${base.id}" events[${i}] "at" must be a finite number` }); return; }
            const ev: TimelineEvent = { label, at: e.at as number };
            const note = stringField(e.note, 240);
            if (note) ev.note = note;
            events.push(ev);
          });
          const tl: VisualComponent = { ...base, kind: 'timeline', events };
          if (isFiniteNumber(raw.from)) (tl as unknown as Record<string, unknown>).from = raw.from;
          if (isFiniteNumber(raw.to)) (tl as unknown as Record<string, unknown>).to = raw.to;
          built = tl;
          break;
        }
        case 'progressive-text': {
          const stepsRaw = raw.steps;
          if (!Array.isArray(stepsRaw) || stepsRaw.length === 0) {
            findings.push({ code: 'component.invalid_data', message: `${path} "${base.id}" needs a non-empty "steps" array` });
            break;
          }
          const steps: string[] = [];
          for (const s of stepsRaw) {
            const t = stringField(s, 400);
            if (t) steps.push(t);
          }
          if (steps.length === 0) {
            findings.push({ code: 'component.invalid_data', message: `${path} "${base.id}" "steps" has no usable text` });
            break;
          }
          built = { ...base, kind: 'progressive-text', steps };
          break;
        }
        case 'node-link': {
          const nodesRaw = raw.nodes;
          const linksRaw = raw.links;
          if (!Array.isArray(nodesRaw) || nodesRaw.length === 0) {
            findings.push({ code: 'component.invalid_data', message: `${path} "${base.id}" needs a non-empty "nodes" array` });
            break;
          }
          const nodes: NodeLinkNode[] = [];
          const nodeIds = new Set<string>();
          nodesRaw.forEach((n, i) => {
            if (!isPlainObject(n)) return;
            const nid = stringField(n.id, 64);
            const label = stringField(n.label, 120);
            if (!nid || !label) { findings.push({ code: 'component.invalid_data', message: `${path} "${base.id}" nodes[${i}] needs id and label` }); return; }
            nodeIds.add(nid);
            nodes.push({ id: nid, label });
          });
          const links: NodeLinkLink[] = [];
          if (Array.isArray(linksRaw)) {
            linksRaw.forEach((l, i) => {
              if (!isPlainObject(l)) return;
              const from = stringField(l.from, 64);
              const to = stringField(l.to, 64);
              if (!from || !to) { findings.push({ code: 'component.invalid_data', message: `${path} "${base.id}" links[${i}] needs from and to` }); return; }
              if (!nodeIds.has(from) || !nodeIds.has(to)) {
                findings.push({ code: 'node-link.unknown_node', message: `${path} "${base.id}" link ${from}->${to} names a node that is not declared` });
                return;
              }
              links.push({ from, to });
            });
          }
          built = { ...base, kind: 'node-link', nodes, links };
          break;
        }
        case 'sketch': {
          const sketch = validateSketch(raw, base, safeWidth, `${path} "${base.id}"`, findings);
          if (sketch) built = sketch;
          break;
        }
        case 'image': {
          const src = stringField(raw.src, 400);
          if (!src || !isSafeResourcePath(src)) {
            findings.push({ code: 'component.invalid_path', message: `${path} "${base.id}" "src" must be a safe relative resource path` });
            break;
          }
          const img: VisualComponent = { ...base, kind: 'image', src };
          const alt = stringField(raw.alt, 240);
          if (alt) (img as unknown as Record<string, unknown>).alt = alt;
          built = img;
          break;
        }
      }
      if (built) components.push(built);
    });
  }

  if (findings.length > 0) {
    return { ok: false, findings };
  }

  return {
    ok: true,
    document: {
      version: VISUAL_SCHEMA_VERSION,
      id: docId as string,
      width: safeWidth,
      components,
    },
  };
}
