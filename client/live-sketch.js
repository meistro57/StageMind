// Live Sketch presentation planning and bounded reveal queue.
//
// Pure helpers plus a DOM-free engine so the deterministic reveal order, queue
// limits and fencing can be tested without a browser. The stage client drives
// frames with timers and renders each returned valid VisualDocument through the
// existing deterministic renderer. The last frame is the canonical next
// document, so the settled visual is identical to Direct mode.

export const LIVE_SKETCH_MIN_SPEED = 0.5;
export const LIVE_SKETCH_MAX_SPEED = 4;
export const LIVE_SKETCH_DEFAULT_SPEED = 1;
export const LIVE_SKETCH_MAX_QUEUE = 4;
export const LIVE_SKETCH_MAX_PLAN_FRAMES = 36;
export const LIVE_SKETCH_FALLBACK_ELEMENTS = 10;
export const LIVE_SKETCH_FALLBACK_STEPS = 8;
export const LIVE_SKETCH_FINAL_DELAY_MS = 70;
export const LIVE_SKETCH_FALLBACK_DELAY_MS = 140;
const MAX_SEEN_OPERATIONS = 128;
const OUTLINE_DELAY_MS = 90;
const FILL_DELAY_MS = 100;
const LABEL_DELAY_MS = 110;
const OUTLINE_FRACTIONS = [0.25, 0.5, 0.75, 1];

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

export function normaliseLiveSketchSpeed(value) {
  const numeric = typeof value === 'number' && Number.isFinite(value) ? value : LIVE_SKETCH_DEFAULT_SPEED;
  const clamped = Math.min(LIVE_SKETCH_MAX_SPEED, Math.max(LIVE_SKETCH_MIN_SPEED, numeric));
  return Math.round(clamped * 100) / 100;
}

function sketchComponent(document) {
  if (!document || !Array.isArray(document.components)) return null;
  return document.components.find((component) => component && component.kind === 'sketch') ?? null;
}

function cloneWithElements(template, targetElements, states) {
  const document = clone(template);
  const sketch = sketchComponent(document);
  if (!sketch) return document;
  const next = [];
  for (const element of targetElements) {
    if (!states.has(element.id)) continue;
    next.push(clone(states.get(element.id)));
  }
  sketch.elements = next;
  return document;
}

function strokeColor(element) {
  const value = element.stroke ?? element.fill ?? element.color;
  return typeof value === 'string' && value !== 'transparent' ? value : 'ink';
}

function fillColor(element) {
  const value = element.fill ?? element.color;
  return typeof value === 'string' ? value : 'accent';
}

function strokeWidthOf(element) {
  return typeof element.strokeWidth === 'number' ? element.strokeWidth : 2;
}

function partialPolylinePoints(points, fraction) {
  if (!Array.isArray(points) || points.length === 0) return [];
  if (fraction >= 1) return points.map((point) => ({ x: point.x, y: point.y }));
  if (points.length === 1) return [{ x: points[0].x, y: points[0].y }];
  const lengths = [];
  let total = 0;
  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1];
    const to = points[index];
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    lengths.push(length);
    total += length;
  }
  if (!(total > 0)) return [{ x: points[0].x, y: points[0].y }];
  const target = total * Math.max(0, Math.min(1, fraction));
  const out = [{ x: points[0].x, y: points[0].y }];
  let walked = 0;
  for (let index = 1; index < points.length; index += 1) {
    const length = lengths[index - 1];
    const from = points[index - 1];
    const to = points[index];
    if (walked + length <= target + 1e-9) {
      out.push({ x: to.x, y: to.y });
      walked += length;
      continue;
    }
    const remaining = target - walked;
    if (remaining > 0 && length > 0) {
      const t = remaining / length;
      out.push({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t });
    }
    break;
  }
  return out;
}

function rectOutlinePoints(element, subdivisions = 4) {
  const corners = [
    { x: element.x, y: element.y },
    { x: element.x + element.w, y: element.y },
    { x: element.x + element.w, y: element.y + element.h },
    { x: element.x, y: element.y + element.h },
    { x: element.x, y: element.y },
  ];
  const points = [];
  for (let edge = 0; edge < corners.length - 1; edge += 1) {
    const from = corners[edge];
    const to = corners[edge + 1];
    for (let step = 0; step < subdivisions; step += 1) {
      const t = step / subdivisions;
      points.push({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t });
    }
  }
  points.push({ x: corners[0].x, y: corners[0].y });
  return points;
}

function ellipseOutlinePoints(cx, cy, rx, ry, steps = 24) {
  const points = [];
  for (let index = 0; index <= steps; index += 1) {
    const angle = -Math.PI / 2 + (index / steps) * Math.PI * 2;
    points.push({ x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry });
  }
  return points;
}

function pathCommandArity(command) {
  switch (command) {
    case 'M':
    case 'L':
    case 'T':
      return 2;
    case 'H':
    case 'V':
      return 1;
    case 'C':
      return 6;
    case 'S':
    case 'Q':
      return 4;
    case 'A':
      return 7;
    case 'Z':
      return 0;
    default:
      return -1;
  }
}

function parsePathCommands(data) {
  if (typeof data !== 'string') return [];
  const tokens = data.match(/[MLHVCSQTAZmlhvcsqtaz]|-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g) ?? [];
  const commands = [];
  let index = 0;
  let current = '';
  while (index < tokens.length) {
    const token = tokens[index];
    if (/^[A-Za-z]$/.test(token)) {
      const upper = token.toUpperCase();
      const arity = pathCommandArity(upper);
      if (arity < 0) break;
      current = upper;
      index += 1;
      if (arity === 0) {
        commands.push({ cmd: current, args: [] });
        continue;
      }
      const args = [];
      for (let count = 0; count < arity && index < tokens.length; count += 1) {
        const numeric = Number(tokens[index]);
        if (!Number.isFinite(numeric)) break;
        args.push(numeric);
        index += 1;
      }
      if (args.length === arity) commands.push({ cmd: current, args });
      continue;
    }
    index += 1;
  }
  return commands;
}

function pathEndpoint(command, start) {
  const { cmd, args } = command;
  if (cmd === 'M' || cmd === 'L' || cmd === 'T') return { x: args[0], y: args[1] };
  if (cmd === 'H') return { x: args[0], y: start.y };
  if (cmd === 'V') return { x: start.x, y: args[0] };
  if (cmd === 'C') return { x: args[4], y: args[5] };
  if (cmd === 'S' || cmd === 'Q') return { x: args[2], y: args[3] };
  if (cmd === 'A') return { x: args[5], y: args[6] };
  return start;
}

function partialPathData(data, fraction) {
  const commands = parsePathCommands(data);
  if (commands.length === 0) return '';
  if (fraction >= 1) return data;
  const commandCount = commands.length;
  const position = Math.max(0, Math.min(1, fraction)) * commandCount;
  const fullCount = Math.floor(position);
  const remainder = position - fullCount;
  const parts = [];
  let current = { x: 0, y: 0 };
  let subpathStart = { x: 0, y: 0 };
  for (let index = 0; index < fullCount; index += 1) {
    const command = commands[index];
    parts.push(`${command.cmd}${command.args.length ? ` ${command.args.join(' ')}` : ''}`);
    if (command.cmd === 'M') subpathStart = { x: command.args[0], y: command.args[1] };
    current = pathEndpoint(command, current);
  }
  if (fullCount < commandCount && remainder > 0.001) {
    const command = commands[fullCount];
    if (command.cmd === 'M') {
      parts.push(`M ${command.args[0]} ${command.args[1]}`);
      current = { x: command.args[0], y: command.args[1] };
      subpathStart = { ...current };
    } else if (command.cmd === 'Z') {
      // Closing segment is included only at completion.
    } else {
      const endpoint = pathEndpoint(command, current);
      const t = remainder;
      const point = { x: current.x + (endpoint.x - current.x) * t, y: current.y + (endpoint.y - current.y) * t };
      if (command.cmd === 'H') {
        parts.push(`H ${point.x}`);
      } else if (command.cmd === 'V') {
        parts.push(`V ${point.y}`);
      } else if (command.cmd === 'C') {
        const p0 = current;
        const p1 = { x: command.args[0], y: command.args[1] };
        const p2 = { x: command.args[2], y: command.args[3] };
        const p3 = { x: command.args[4], y: command.args[5] };
        const q0 = { x: p0.x + (p1.x - p0.x) * t, y: p0.y + (p1.y - p0.y) * t };
        const q1 = { x: p1.x + (p2.x - p1.x) * t, y: p1.y + (p2.y - p1.y) * t };
        const q2 = { x: p2.x + (p3.x - p2.x) * t, y: p2.y + (p3.y - p2.y) * t };
        const r0 = { x: q0.x + (q1.x - q0.x) * t, y: q0.y + (q1.y - q0.y) * t };
        const r1 = { x: q1.x + (q2.x - q1.x) * t, y: q1.y + (q2.y - q1.y) * t };
        const s = { x: r0.x + (r1.x - r0.x) * t, y: r0.y + (r1.y - r0.y) * t };
        parts.push(`C ${q0.x} ${q0.y} ${r0.x} ${r0.y} ${s.x} ${s.y}`);
      } else if (command.cmd === 'Q') {
        const p0 = current;
        const p1 = { x: command.args[0], y: command.args[1] };
        const p2 = { x: command.args[2], y: command.args[3] };
        const q0 = { x: p0.x + (p1.x - p0.x) * t, y: p0.y + (p1.y - p0.y) * t };
        const s = { x: q0.x + (endpoint.x - q0.x) * t, y: q0.y + (endpoint.y - q0.y) * t };
        parts.push(`Q ${q0.x} ${q0.y} ${s.x} ${s.y}`);
      } else {
        parts.push(`L ${point.x} ${point.y}`);
      }
    }
  }
  if (parts.length === 0) {
    if (commands[0]?.cmd === 'M') parts.push(`M ${commands[0].args[0]} ${commands[0].args[1]}`);
    else return '';
  }
  if (fraction >= 0.999 && commands[commands.length - 1]?.cmd === 'Z') parts.push('Z');
  return parts.join(' ');
}

function stage(element, phase, delayMs) {
  return { element, phase, delayMs };
}

function finaliseStages(stages, finalElement) {
  const deduped = [];
  for (const entry of stages) {
    if (!entry || !entry.element) continue;
    const previous = deduped[deduped.length - 1];
    if (previous && JSON.stringify(previous.element) === JSON.stringify(entry.element)) continue;
    deduped.push(entry);
  }
  const finalSerialised = JSON.stringify(finalElement);
  const last = deduped[deduped.length - 1];
  if (!last || JSON.stringify(last.element) !== finalSerialised) {
    deduped.push(stage(clone(finalElement), 'element-final', LIVE_SKETCH_FINAL_DELAY_MS));
  } else {
    last.element = clone(finalElement);
  }
  return deduped;
}

function planOutlineStages(element, points) {
  const stages = [];
  for (const fraction of OUTLINE_FRACTIONS) {
    const partial = partialPolylinePoints(points, fraction);
    if (partial.length < 2 && fraction < 1) continue;
    stages.push(stage({
      id: element.id,
      kind: 'polyline',
      points: partial,
      stroke: strokeColor(element),
      strokeWidth: strokeWidthOf(element),
      ...(element.color ? { color: element.color } : {}),
    }, 'outline', OUTLINE_DELAY_MS));
  }
  const fill = fillColor(element);
  if (fill !== 'transparent') {
    stages.push(stage({
      ...clone(element),
      fill,
      stroke: 'transparent',
    }, 'fill', FILL_DELAY_MS));
  }
  stages.push(stage(clone(element), 'element-final', LIVE_SKETCH_FINAL_DELAY_MS));
  return finaliseStages(stages, element);
}

function planAddedStages(element) {
  if (element.kind === 'group') {
    const stages = [];
    const completed = [];
    for (const child of Array.isArray(element.children) ? element.children : []) {
      const childStages = planAddedStages(child);
      for (const childStage of childStages) {
        const children = [...completed.map(clone), clone(childStage.element)];
        stages.push(stage({ ...clone(element), children }, childStage.phase, childStage.delayMs));
      }
      completed.push(clone(child));
    }
    if (stages.length === 0) stages.push(stage(clone(element), 'element-final', LIVE_SKETCH_FINAL_DELAY_MS));
    return finaliseStages(stages, element);
  }
  if (element.kind === 'text') {
    const dimmed = typeof element.opacity === 'number' ? Math.min(element.opacity, 0.35) : 0.35;
    return finaliseStages([
      stage({ ...clone(element), opacity: dimmed }, 'label', LABEL_DELAY_MS),
      stage(clone(element), 'element-final', LIVE_SKETCH_FINAL_DELAY_MS),
    ], element);
  }
  if (element.kind === 'rect') {
    return planOutlineStages(element, rectOutlinePoints(element));
  }
  if (element.kind === 'circle') {
    return planOutlineStages(element, ellipseOutlinePoints(element.cx, element.cy, element.r, element.r));
  }
  if (element.kind === 'ellipse') {
    return planOutlineStages(element, ellipseOutlinePoints(element.cx, element.cy, element.rx, element.ry));
  }
  if (element.kind === 'line') {
    const stages = [];
    for (const fraction of [0.33, 0.66]) {
      stages.push(stage({
        ...clone(element),
        x2: element.x1 + (element.x2 - element.x1) * fraction,
        y2: element.y1 + (element.y2 - element.y1) * fraction,
      }, 'outline', OUTLINE_DELAY_MS));
    }
    stages.push(stage(clone(element), 'element-final', LIVE_SKETCH_FINAL_DELAY_MS));
    return finaliseStages(stages, element);
  }
  if (element.kind === 'polyline') {
    const stages = [];
    for (const fraction of OUTLINE_FRACTIONS.slice(0, 3)) {
      stages.push(stage({ ...clone(element), points: partialPolylinePoints(element.points, fraction) }, 'outline', OUTLINE_DELAY_MS));
    }
    stages.push(stage(clone(element), 'element-final', LIVE_SKETCH_FINAL_DELAY_MS));
    return finaliseStages(stages, element);
  }
  if (element.kind === 'path') {
    const stages = [];
    for (const fraction of [0.33, 0.66]) {
      const partial = partialPathData(element.d, fraction);
      if (partial) stages.push(stage({ ...clone(element), d: partial, fill: 'none' }, 'outline', OUTLINE_DELAY_MS));
    }
    const hasFill = element.fill !== undefined && element.fill !== 'none' && element.fill !== 'transparent';
    if (hasFill) {
      stages.push(stage({ ...clone(element), fill: 'none' }, 'outline', OUTLINE_DELAY_MS));
      stages.push(stage({ ...clone(element), stroke: 'transparent' }, 'fill', FILL_DELAY_MS));
    }
    stages.push(stage(clone(element), 'element-final', LIVE_SKETCH_FINAL_DELAY_MS));
    return finaliseStages(stages, element);
  }
  return [stage(clone(element), 'element-final', LIVE_SKETCH_FINAL_DELAY_MS)];
}

function planUpdateStages(previous, next) {
  if (next.kind === 'text' || previous.kind === 'text') {
    const dimmed = typeof next.opacity === 'number' ? Math.min(next.opacity, 0.4) : 0.4;
    return finaliseStages([
      stage({ ...clone(next), opacity: dimmed }, 'label', LABEL_DELAY_MS),
      stage(clone(next), 'element-final', LIVE_SKETCH_FINAL_DELAY_MS),
    ], next);
  }
  const styleChanged = previous.fill !== next.fill || previous.stroke !== next.stroke || previous.color !== next.color;
  return [stage(clone(next), styleChanged ? 'fill' : 'update', styleChanged ? FILL_DELAY_MS : OUTLINE_DELAY_MS)];
}

function buildFallbackPlan({
  previousElements,
  nextElements,
  nextDocument,
  changedEntries,
  removedIds,
  changedIds,
  maxFrames,
}) {
  const states = new Map(previousElements.map((element) => [element.id, clone(element)]));
  for (const id of removedIds) states.delete(id);
  if (changedEntries.length === 0) {
    return {
      frames: [{ document: clone(nextDocument), delayMs: LIVE_SKETCH_FINAL_DELAY_MS, phase: 'final' }],
      mode: 'fallback',
      changedIds,
      fallback: true,
    };
  }
  const steps = Math.max(1, Math.min(LIVE_SKETCH_FALLBACK_STEPS, maxFrames));
  const frames = [];
  for (let step = 1; step <= steps; step += 1) {
    const upto = Math.ceil((changedEntries.length * step) / steps);
    for (let index = 0; index < upto; index += 1) {
      const entry = changedEntries[index];
      states.set(entry.id, clone(entry.element));
    }
    const last = step === steps;
    frames.push({
      document: last ? clone(nextDocument) : cloneWithElements(nextDocument, nextElements, states),
      delayMs: last ? LIVE_SKETCH_FINAL_DELAY_MS : LIVE_SKETCH_FALLBACK_DELAY_MS,
      phase: last ? 'final' : 'fallback',
    });
  }
  return { frames, mode: 'fallback', changedIds, fallback: true };
}

export function buildSketchRevealPlan(previousDocument, nextDocument, options = {}) {
  const maxFrames = Math.max(1, Math.trunc(options.maxFrames ?? LIVE_SKETCH_MAX_PLAN_FRAMES));
  const fallbackThreshold = Math.max(1, Math.trunc(options.fallbackThreshold ?? LIVE_SKETCH_FALLBACK_ELEMENTS));
  if (!nextDocument) return { frames: [], mode: 'clear', changedIds: [] };
  const nextSketch = sketchComponent(nextDocument);
  const previousSketch = sketchComponent(previousDocument);
  if (!nextSketch) {
    return {
      frames: [{ document: clone(nextDocument), delayMs: LIVE_SKETCH_FINAL_DELAY_MS, phase: 'final' }],
      mode: 'noop',
      changedIds: [],
    };
  }
  const previousElements = previousSketch && Array.isArray(previousSketch.elements) ? previousSketch.elements : [];
  const nextElements = Array.isArray(nextSketch.elements) ? nextSketch.elements : [];
  const previousById = new Map(previousElements.map((element) => [element.id, element]));
  const nextIds = new Set(nextElements.map((element) => element.id));
  const removedIds = previousElements.filter((element) => !nextIds.has(element.id)).map((element) => element.id);
  const changedEntries = [];
  for (const element of nextElements) {
    const previous = previousById.get(element.id);
    if (!previous) changedEntries.push({ id: element.id, kind: 'add', element, previous: null });
    else if (JSON.stringify(previous) !== JSON.stringify(element)) {
      changedEntries.push({ id: element.id, kind: 'update', element, previous });
    }
  }
  const changedIds = [...changedEntries.map((entry) => entry.id), ...removedIds];
  if (changedEntries.length === 0 && removedIds.length === 0) {
    return {
      frames: [{ document: clone(nextDocument), delayMs: LIVE_SKETCH_FINAL_DELAY_MS, phase: 'final' }],
      mode: 'noop',
      changedIds: [],
    };
  }
  if (changedEntries.length > fallbackThreshold) {
    return buildFallbackPlan({
      previousElements,
      nextElements,
      nextDocument,
      changedEntries,
      removedIds,
      changedIds,
      maxFrames,
    });
  }
  const states = new Map(previousElements.map((element) => [element.id, clone(element)]));
  for (const id of removedIds) states.delete(id);
  const frames = [];
  for (const entry of changedEntries) {
    const stages = entry.kind === 'add'
      ? planAddedStages(entry.element)
      : planUpdateStages(entry.previous, entry.element);
    for (const entryStage of stages) {
      states.set(entry.id, clone(entryStage.element));
      frames.push({
        document: cloneWithElements(nextDocument, nextElements, states),
        delayMs: entryStage.delayMs,
        phase: entryStage.phase,
      });
    }
  }
  if (frames.length === 0) {
    frames.push({ document: clone(nextDocument), delayMs: LIVE_SKETCH_FINAL_DELAY_MS, phase: 'final' });
  } else {
    const last = frames[frames.length - 1];
    if (JSON.stringify(last.document) !== JSON.stringify(nextDocument)) {
      frames.push({ document: clone(nextDocument), delayMs: LIVE_SKETCH_FINAL_DELAY_MS, phase: 'final' });
    } else {
      last.document = clone(nextDocument);
      last.phase = 'final';
      last.delayMs = LIVE_SKETCH_FINAL_DELAY_MS;
    }
  }
  if (frames.length > maxFrames) {
    return buildFallbackPlan({
      previousElements,
      nextElements,
      nextDocument,
      changedEntries,
      removedIds,
      changedIds,
      maxFrames,
    });
  }
  return { frames, mode: 'progressive', changedIds, fallback: false };
}

function scopeKeyOf(scope) {
  if (!scope) return '';
  return `${scope.productionKey}:${scope.productionRevision}:${scope.activationEpoch}:${scope.sessionGeneration}`;
}

function compareScopes(incoming, current) {
  if (!incoming) return 'same';
  if (!current) return 'newer';
  if (incoming.activationEpoch !== current.activationEpoch) {
    return incoming.activationEpoch > current.activationEpoch ? 'newer' : 'stale';
  }
  if (incoming.productionKey !== current.productionKey) return 'newer';
  if (incoming.productionRevision !== current.productionRevision) {
    return incoming.productionRevision > current.productionRevision ? 'newer' : 'stale';
  }
  if (incoming.sessionGeneration !== current.sessionGeneration) {
    return incoming.sessionGeneration > current.sessionGeneration ? 'newer' : 'stale';
  }
  return 'same';
}

function isProductionScopeChange(previous, next) {
  if (!previous || !next) return true;
  return previous.productionKey !== next.productionKey
    || previous.productionRevision !== next.productionRevision
    || previous.activationEpoch !== next.activationEpoch;
}

function isGenerationChange(previous, next) {
  return Boolean(previous && next && !isProductionScopeChange(previous, next) && previous.sessionGeneration !== next.sessionGeneration);
}

export function createLiveSketchEngine(options = {}) {
  const maxQueue = Math.max(1, Math.trunc(options.maxQueue ?? LIVE_SKETCH_MAX_QUEUE));
  const maxPlanFrames = Math.max(1, Math.trunc(options.maxPlanFrames ?? LIVE_SKETCH_MAX_PLAN_FRAMES));
  const fallbackThreshold = Math.max(1, Math.trunc(options.fallbackThreshold ?? LIVE_SKETCH_FALLBACK_ELEMENTS));
  let control = {
    enabled: false,
    paused: false,
    speed: LIVE_SKETCH_DEFAULT_SPEED,
    available: false,
    unavailableReason: null,
    revision: 0,
    scope: null,
  };
  let queue = [];
  let canonical = { document: null, revision: 0, scope: null };
  let tail = { document: null, revision: 0, scope: null };
  let seenOperations = [];
  let seenSet = new Set();
  let lastStageRevision = -1;
  let lastMode = null;
  let lastStopped = false;
  let lastCanvasDocumentId = null;

  function markSeen(key) {
    if (!key) return;
    if (seenSet.has(key)) return;
    seenSet.add(key);
    seenOperations.push(key);
    while (seenOperations.length > MAX_SEEN_OPERATIONS) {
      const oldest = seenOperations.shift();
      if (oldest) seenSet.delete(oldest);
    }
  }

  function clearSeen() {
    seenOperations = [];
    seenSet = new Set();
  }

  function cancelQueueToTail() {
    queue = [];
    if (tail.document) {
      canonical = { document: clone(tail.document), revision: tail.revision, scope: tail.scope ? { ...tail.scope } : null };
      return clone(tail.document);
    }
    canonical = { document: null, revision: tail.revision, scope: tail.scope ? { ...tail.scope } : null };
    return null;
  }

  function resetForScope(scope) {
    queue = [];
    clearSeen();
    control = {
      ...control,
      scope: scope ? { ...scope } : null,
      revision: 0,
    };
    canonical = { document: null, revision: 0, scope: scope ? { ...scope } : null };
    tail = { document: null, revision: 0, scope: scope ? { ...scope } : null };
    lastMode = null;
  }

  function applyControlFields(payload) {
    if (typeof payload.enabled === 'boolean') control.enabled = payload.enabled === true;
    if (typeof payload.paused === 'boolean') control.paused = payload.paused === true;
    if (typeof payload.speed === 'number') control.speed = normaliseLiveSketchSpeed(payload.speed);
    if (typeof payload.available === 'boolean') control.available = payload.available === true;
    if (payload.unavailableReason === null || typeof payload.unavailableReason === 'string') {
      control.unavailableReason = payload.unavailableReason;
    }
    if (typeof payload.revision === 'number' && Number.isFinite(payload.revision)) {
      control.revision = Math.max(0, Math.trunc(payload.revision));
    }
  }

  function controlEvent(payload) {
    if (!payload || typeof payload !== 'object') return { action: 'ignore', reason: 'invalid-control' };
    const incomingScope = payload.scope ?? null;
    const previousScope = control.scope;
    if (incomingScope) {
      const comparison = compareScopes(incomingScope, previousScope);
      if (comparison === 'stale') return { action: 'ignore', reason: 'stale-scope' };
      if (comparison === 'newer') {
        if (!previousScope) {
          control.scope = { ...incomingScope };
        } else {
          const productionChange = isProductionScopeChange(previousScope, incomingScope);
          const generationChange = isGenerationChange(previousScope, incomingScope);
          if (productionChange) {
            resetForScope(incomingScope);
            applyControlFields(payload);
            return {
              action: 'resync',
              resync: true,
              clear: true,
              hasDocument: false,
              reason: payload.reason ?? 'scope-changed',
            };
          }
          if (generationChange) {
            control.scope = { ...incomingScope };
            applyControlFields(payload);
            const settled = cancelQueueToTail();
            canonical = { document: settled ? clone(settled) : null, revision: control.revision, scope: { ...incomingScope } };
            tail = { document: settled ? clone(settled) : null, revision: control.revision, scope: { ...incomingScope } };
            return {
              action: 'resync',
              resync: true,
              hasDocument: Boolean(settled),
              settleDocument: settled,
              ...(settled ? { document: clone(settled) } : {}),
              reason: payload.reason ?? 'generation-changed',
            };
          }
        }
      }
    }
    applyControlFields(payload);
    const action = typeof payload.action === 'string' ? payload.action : 'state';
    if (action === 'enable') return { action: 'enable', state: snapshot() };
    if (action === 'pause') {
      control.paused = true;
      return { action: 'pause', state: snapshot() };
    }
    if (action === 'resume') {
      control.paused = false;
      return { action: 'resume', state: snapshot() };
    }
    if (action === 'speed') return { action: 'speed', state: snapshot() };
    if (action === 'finish') {
      const settled = cancelQueueToTail();
      const revision = tail.revision;
      canonical = { document: settled ? clone(settled) : null, revision, scope: control.scope ? { ...control.scope } : null };
      return {
        action: 'finish',
        settleDocument: settled,
        hasDocument: settled !== null,
        revision,
        state: snapshot(),
      };
    }
    if (action === 'disable') {
      const settled = cancelQueueToTail();
      control.enabled = false;
      control.paused = false;
      return {
        action: 'disable',
        settleDocument: settled,
        hasDocument: settled !== null,
        state: snapshot(),
      };
    }
    if (action === 'resync') {
      const settled = cancelQueueToTail();
      return {
        action: 'resync',
        resync: true,
        settleDocument: settled,
        hasDocument: settled !== null,
        reason: payload.reason ?? 'resync',
        state: snapshot(),
      };
    }
    return { action: 'state', state: snapshot() };
  }

  function observeStage(input = {}) {
    if (typeof input.stageRevision === 'number' && Number.isFinite(input.stageRevision)) {
      if (input.stageRevision < lastStageRevision) return { stale: true, cancel: false };
      lastStageRevision = input.stageRevision;
    }
    const nextMode = typeof input.mode === 'string' ? input.mode : lastMode;
    const modeChanged = lastMode !== null && nextMode !== null && nextMode !== lastMode;
    const stoppedNow = input.stopped === true;
    const allowedMode = ['slides', 'discuss', 'explore', 'eli'].includes(nextMode ?? '');
    const documentId = input.documentId === undefined ? lastCanvasDocumentId : input.documentId;
    const visible = Boolean(documentId) && allowedMode && !stoppedNow;
    lastStopped = stoppedNow;
    if (nextMode !== null) lastMode = nextMode;
    if (documentId !== undefined) lastCanvasDocumentId = documentId ?? null;
    if (queue.length > 0 && (stoppedNow || !visible || modeChanged)) {
      const settled = cancelQueueToTail();
      return {
        cancel: true,
        resync: true,
        reason: stoppedNow ? 'safety-stopped' : (modeChanged ? 'mode-changed' : 'canvas-hidden'),
        hasDocument: settled !== null,
        ...(settled ? { document: clone(settled) } : {}),
      };
    }
    return { cancel: false, stale: false, visible };
  }

  function setBaseline(document, revision, meta = {}) {
    const incomingScope = meta.scope ?? null;
    if (incomingScope) {
      const comparison = compareScopes(incomingScope, control.scope);
      if (comparison === 'stale') return { action: 'ignore', reason: 'stale-scope' };
      if (!control.scope || comparison === 'newer') {
        if (control.scope && isProductionScopeChange(control.scope, incomingScope)) {
          resetForScope(incomingScope);
        } else {
          control.scope = { ...incomingScope };
        }
      }
    }
    if (meta.liveSketch && typeof meta.liveSketch === 'object') {
      control.enabled = meta.liveSketch.enabled === true;
      control.paused = meta.liveSketch.paused === true;
      if (typeof meta.liveSketch.speed === 'number') control.speed = normaliseLiveSketchSpeed(meta.liveSketch.speed);
    }
    const revisionValue = typeof revision === 'number' && Number.isFinite(revision) ? Math.max(0, Math.trunc(revision)) : tail.revision;
    const documentValue = document ? clone(document) : null;
    cancelQueueToTail();
    queue = [];
    canonical = { document: documentValue ? clone(documentValue) : null, revision: revisionValue, scope: control.scope ? { ...control.scope } : null };
    tail = { document: documentValue ? clone(documentValue) : null, revision: revisionValue, scope: control.scope ? { ...control.scope } : null };
    control.revision = revisionValue;
    return { action: 'baseline', state: snapshot() };
  }

  function acceptVisualUpdate(payload, updateOptions = {}) {
    if (!payload || typeof payload !== 'object') return { action: 'ignore', reason: 'invalid-update' };
    if (!payload.liveSketch || typeof payload.liveSketch !== 'object' || payload.liveSketch.enabled !== true) {
      if (queue.length > 0) {
        const settled = cancelQueueToTail();
        return {
          action: 'legacy',
          cancel: true,
          hasDocument: settled !== null,
          ...(settled ? { document: clone(settled) } : {}),
        };
      }
      return { action: 'legacy' };
    }
    const incomingScope = payload.scope ?? null;
    if (incomingScope) {
      const comparison = compareScopes(incomingScope, control.scope);
      if (comparison === 'stale') return { action: 'ignore', reason: 'stale-scope' };
      if (comparison === 'newer') {
        if (!control.scope) {
          control.scope = { ...incomingScope };
        } else {
          const productionChange = isProductionScopeChange(control.scope, incomingScope);
          const generationChange = isGenerationChange(control.scope, incomingScope);
          if (productionChange) {
            resetForScope(incomingScope);
            applyControlFields({ ...payload, enabled: true, paused: false });
            return { action: 'resync', resync: true, clear: true, reason: 'scope-changed', hasDocument: false };
          }
          if (generationChange) {
            control.scope = { ...incomingScope };
            applyControlFields({ ...payload, enabled: true, paused: false });
            cancelQueueToTail();
            const documentValue = payload.document ? clone(payload.document) : null;
            const revisionValue = typeof payload.revision === 'number' ? payload.revision : tail.revision;
            canonical = { document: documentValue ? clone(documentValue) : null, revision: revisionValue, scope: { ...incomingScope } };
            tail = { document: documentValue ? clone(documentValue) : null, revision: revisionValue, scope: { ...incomingScope } };
            control.revision = revisionValue;
            const hasDocument = Object.prototype.hasOwnProperty.call(payload, 'document');
            if (payload.operationId) markSeen(`${scopeKeyOf(incomingScope)}|${revisionValue}|${payload.operationId}`);
            return {
              action: 'resync',
              resync: true,
              reason: 'generation-changed',
              hasDocument,
              ...(hasDocument ? { document: payload.document } : {}),
              revision: revisionValue,
            };
          }
        }
      }
    } else if (!control.scope) {
      control.scope = null;
    }
    control.enabled = payload.liveSketch.enabled === true;
    control.available = true;
    if (typeof payload.liveSketch.paused === 'boolean') control.paused = payload.liveSketch.paused === true;
    if (typeof payload.liveSketch.speed === 'number') control.speed = normaliseLiveSketchSpeed(payload.liveSketch.speed);
    if (typeof payload.revision === 'number' && Number.isFinite(payload.revision)) {
      control.revision = Math.max(control.revision, Math.trunc(payload.revision));
    }
    if (typeof payload.stageRevision === 'number' && Number.isFinite(payload.stageRevision)) {
      if (lastStageRevision >= 0 && payload.stageRevision < lastStageRevision) {
        return { action: 'ignore', reason: 'stale-stage-revision' };
      }
      lastStageRevision = payload.stageRevision;
    }
    const revision = typeof payload.revision === 'number' && Number.isFinite(payload.revision) ? Math.trunc(payload.revision) : -1;
    if (revision < 0) return { action: 'ignore', reason: 'invalid-revision' };
    const operationKey = `${scopeKeyOf(control.scope)}|${revision}|${payload.operationId ?? ''}`;
    if (payload.operationId && seenSet.has(operationKey)) {
      return { action: 'ignore', reason: 'duplicate-operation' };
    }
    if (payload.reason && payload.reason !== 'patch') {
      cancelQueueToTail();
      queue = [];
      const hasDocument = Object.prototype.hasOwnProperty.call(payload, 'document');
      if (hasDocument) {
        const documentValue = payload.document ? clone(payload.document) : null;
        canonical = { document: documentValue ? clone(documentValue) : null, revision, scope: control.scope ? { ...control.scope } : null };
        tail = { document: documentValue ? clone(documentValue) : null, revision, scope: control.scope ? { ...control.scope } : null };
        control.revision = revision;
      }
      if (payload.operationId) markSeen(operationKey);
      return {
        action: 'instant',
        instantReason: payload.reason,
        hasDocument,
        ...(hasDocument ? { document: payload.document } : {}),
        revision,
      };
    }
    if (!Object.prototype.hasOwnProperty.call(payload, 'document')) {
      return { action: 'legacy' };
    }
    if (payload.document === null) {
      cancelQueueToTail();
      queue = [];
      canonical = { document: null, revision, scope: control.scope ? { ...control.scope } : null };
      tail = { document: null, revision, scope: control.scope ? { ...control.scope } : null };
      control.revision = revision;
      if (payload.operationId) markSeen(operationKey);
      return { action: 'instant', instantReason: 'clear', hasDocument: true, document: null, revision };
    }
    if (revision < tail.revision) return { action: 'ignore', reason: 'stale-revision' };
    if (revision === tail.revision) {
      const documentValue = clone(payload.document);
      queue = [];
      canonical = { document: clone(documentValue), revision, scope: control.scope ? { ...control.scope } : null };
      tail = { document: clone(documentValue), revision, scope: control.scope ? { ...control.scope } : null };
      control.revision = revision;
      if (payload.operationId) markSeen(operationKey);
      return {
        action: 'resync',
        resync: true,
        reason: 'duplicate-revision',
        hasDocument: true,
        document: payload.document,
        revision,
      };
    }
    if (revision !== tail.revision + 1) {
      const documentValue = clone(payload.document);
      cancelQueueToTail();
      queue = [];
      canonical = { document: clone(documentValue), revision, scope: control.scope ? { ...control.scope } : null };
      tail = { document: clone(documentValue), revision, scope: control.scope ? { ...control.scope } : null };
      control.revision = revision;
      if (payload.operationId) markSeen(operationKey);
      return {
        action: 'resync',
        resync: true,
        reason: 'revision-gap',
        hasDocument: true,
        document: payload.document,
        revision,
      };
    }
    if (queue.length >= maxQueue) {
      const documentValue = clone(payload.document);
      cancelQueueToTail();
      queue = [];
      canonical = { document: clone(documentValue), revision, scope: control.scope ? { ...control.scope } : null };
      tail = { document: clone(documentValue), revision, scope: control.scope ? { ...control.scope } : null };
      control.revision = revision;
      if (payload.operationId) markSeen(operationKey);
      return {
        action: 'instant',
        instantReason: 'queue-limit',
        hasDocument: true,
        document: payload.document,
        revision,
      };
    }
    const plan = buildSketchRevealPlan(tail.document, payload.document, {
      maxFrames: maxPlanFrames,
      fallbackThreshold,
    });
    if (updateOptions.reducedMotion === true || plan.frames.length <= 1 || plan.mode === 'noop') {
      const documentValue = clone(payload.document);
      cancelQueueToTail();
      queue = [];
      canonical = { document: clone(documentValue), revision, scope: control.scope ? { ...control.scope } : null };
      tail = { document: clone(documentValue), revision, scope: control.scope ? { ...control.scope } : null };
      control.revision = revision;
      if (payload.operationId) markSeen(operationKey);
      return {
        action: 'instant',
        instantReason: updateOptions.reducedMotion === true ? 'reduced-motion' : 'single-frame',
        hasDocument: true,
        document: payload.document,
        revision,
      };
    }
    const job = {
      revision,
      operationId: typeof payload.operationId === 'string' ? payload.operationId : '',
      frames: plan.frames,
      index: 0,
      finalDocument: clone(payload.document),
      mode: plan.mode,
      changedIds: plan.changedIds,
    };
    queue.push(job);
    tail = { document: clone(payload.document), revision, scope: control.scope ? { ...control.scope } : null };
    control.revision = revision;
    if (payload.operationId) markSeen(operationKey);
    return {
      action: 'enqueue',
      job,
      revision,
      frames: plan.frames.length,
      planMode: plan.mode,
      changedIds: plan.changedIds,
    };
  }

  function currentFrame() {
    const job = queue[0];
    if (!job) return null;
    const frame = job.frames[job.index];
    if (!frame) return null;
    return {
      document: frame.document,
      delayMs: Math.max(16, Math.round((frame.delayMs ?? 80) / control.speed)),
      phase: frame.phase,
      jobRevision: job.revision,
      frameIndex: job.index,
      frameCount: job.frames.length,
      planMode: job.mode,
    };
  }

  function advanceStep() {
    const job = queue[0];
    if (!job) return null;
    job.index += 1;
    if (job.index >= job.frames.length) {
      queue.shift();
      canonical = {
        document: clone(job.finalDocument),
        revision: job.revision,
        scope: control.scope ? { ...control.scope } : null,
      };
      if (queue.length === 0) {
        tail = {
          document: clone(job.finalDocument),
          revision: job.revision,
          scope: control.scope ? { ...control.scope } : null,
        };
      }
      return currentFrame();
    }
    return currentFrame();
  }

  function finishNow() {
    const settled = cancelQueueToTail();
    const revision = tail.revision;
    return {
      action: 'finish',
      hasDocument: settled !== null,
      document: settled,
      revision,
      state: snapshot(),
    };
  }

  function snapshot() {
    return {
      control: {
        ...control,
        scope: control.scope ? { ...control.scope } : null,
      },
      queueLength: queue.length,
      frameCount: queue.reduce((sum, job) => sum + job.frames.length, 0),
      current: queue[0]
        ? {
            revision: queue[0].revision,
            operationId: queue[0].operationId,
            index: queue[0].index,
            frames: queue[0].frames.length,
            mode: queue[0].mode,
          }
        : null,
      canonical: {
        revision: canonical.revision,
        hasDocument: canonical.document !== null,
        scope: canonical.scope ? { ...canonical.scope } : null,
      },
      tail: {
        revision: tail.revision,
        hasDocument: tail.document !== null,
        scope: tail.scope ? { ...tail.scope } : null,
      },
      seenOperations: seenOperations.length,
    };
  }

  function reset() {
    resetForScope(null);
    control = {
      enabled: false,
      paused: false,
      speed: LIVE_SKETCH_DEFAULT_SPEED,
      available: false,
      unavailableReason: null,
      revision: 0,
      scope: null,
    };
    lastStageRevision = -1;
    lastMode = null;
    lastStopped = false;
    lastCanvasDocumentId = null;
  }

  return {
    controlEvent,
    observeStage,
    setBaseline,
    acceptVisualUpdate,
    currentFrame,
    advanceStep,
    finishNow,
    snapshot,
    reset,
    hasQueue: () => queue.length > 0,
    isPaused: () => control.paused === true,
    isEnabled: () => control.enabled === true,
    setSpeed(value) {
      control.speed = normaliseLiveSketchSpeed(value);
      return control.speed;
    },
    tailDocument: () => (tail.document ? clone(tail.document) : null),
    canonicalDocument: () => (canonical.document ? clone(canonical.document) : null),
  };
}
