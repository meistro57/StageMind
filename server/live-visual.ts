import { createHash } from 'node:crypto';
import { createId, sanitiseText } from './context-contract.ts';
import { validateVisual, type SketchElement, type VisualDocument, type VisualFinding } from './visual.ts';

export const LIVE_VISUAL_ID = 'live-sketch';
export const LIVE_COMPONENT_ID = 'live';
export const MAX_PATCH_OPS = 20;
export const MAX_HISTORY = 20;
export const MAX_REQUEST_IDS = 200;
export const MAX_PATCHES_PER_MINUTE = 30;
export const LIVE_SKETCH_MIN_SPEED = 0.5;
export const LIVE_SKETCH_MAX_SPEED = 4;
export const LIVE_SKETCH_DEFAULT_SPEED = 1;

export interface LiveScope {
  productionId: string;
  productionRevision: number;
  activationEpoch: number;
  sessionGeneration: number;
}

export interface LiveSafety {
  stopped: boolean;
  muted: boolean;
  mode: string;
}

export interface LiveSketchPublicScope {
  productionKey: string;
  productionRevision: number;
  activationEpoch: number;
  sessionGeneration: number;
}

export interface LiveSketchState {
  enabled: boolean;
  paused: boolean;
  speed: number;
  available: boolean;
  unavailableReason: string | null;
  revision: number;
  scope: LiveSketchPublicScope;
}

export type LiveSketchControlAction = 'enable' | 'pause' | 'resume' | 'speed' | 'finish' | 'disable' | 'resync';

export interface LiveSketchControlEvent extends LiveSketchState {
  documentId: string;
  action: LiveSketchControlAction;
  reason?: string;
}

export interface LiveSketchCommandResult {
  ok: boolean;
  error?: string;
  code?: string;
  state: LiveSketchState;
}

export interface LivePublishInfo {
  reason: 'patch' | 'approve' | 'undo' | 'clear';
  requestId?: string;
  liveSketch: LiveSketchState | null;
}

export function publicLiveSketchScope(scope: LiveScope): LiveSketchPublicScope {
  return {
    productionKey: createHash('sha256').update(scope.productionId).digest('hex').slice(0, 16),
    productionRevision: scope.productionRevision,
    activationEpoch: scope.activationEpoch,
    sessionGeneration: scope.sessionGeneration,
  };
}

export function liveSketchPublishPayload(
  document: VisualDocument | null,
  revision: number,
  info: LivePublishInfo | undefined,
  stageRevision?: number,
): {
  documentId: string;
  revision: number;
  document?: VisualDocument | null;
  liveSketch?: { enabled: boolean; paused: boolean; speed: number };
  scope?: LiveSketchPublicScope;
  operationId?: string;
  reason?: LivePublishInfo['reason'];
  stageRevision?: number;
} {
  if (!info?.liveSketch?.enabled) return { documentId: LIVE_VISUAL_ID, revision };
  return {
    documentId: LIVE_VISUAL_ID,
    revision,
    document: document ? clone(document) : null,
    liveSketch: {
      enabled: info.liveSketch.enabled,
      paused: info.liveSketch.paused,
      speed: info.liveSketch.speed,
    },
    scope: info.liveSketch.scope,
    operationId: info.requestId ?? info.reason,
    reason: info.reason,
    ...(typeof stageRevision === 'number' ? { stageRevision } : {}),
  };
}

export interface CanvasPatch {
  productionId: string;
  productionRevision: number;
  activationEpoch: number;
  sessionGeneration: number;
  baseRevision: number;
  requestId: string;
  ops: CanvasPatchOp[];
}

export type CanvasPatchOp =
  | { op: 'add'; element: SketchElement; index?: number }
  | { op: 'update'; id: string; patch: Record<string, unknown> }
  | { op: 'remove'; id: string }
  | { op: 'reorder'; id: string; toIndex: number };

export interface LiveCanvasDirectorState {
  approved: VisualDocument | null;
  pending: VisualDocument | null;
  approvedRevision: number;
  pendingRevision: number | null;
  scope: LiveScope;
  directMode: boolean;
  authoring: boolean;
  historyLength: number;
  pendingHistoryLength: number;
  pendingHistory: Array<{ revision: number | null; summary: string }>;
  workingDraftInspection: boolean;
  intent: string;
  lastFindings: VisualFinding[];
  liveSketch: LiveSketchState;
}

export interface LiveCanvasPublicState {
  document: VisualDocument | null;
  revision: number;
  scope: LiveScope;
}

export interface PatchResult {
  ok: boolean;
  direct: boolean;
  approvedRevision: number;
  pendingRevision: number | null;
  scope: LiveScope;
  findings?: Array<{ code: string; message: string }>;
  resync?: LiveCanvasPublicState;
}

export interface LiveCanvasController {
  setProduction(productionId: string, productionRevision: number, activationEpoch: number): void;
  setSessionGeneration(generation: number): void;
  syncSafety(safety: Pick<LiveSafety, 'stopped' | 'mode'>): void;
  setDirectMode(value: boolean): void;
  setAuthoring(value: boolean): void;
  setWorkingDraftInspection(value: boolean): void;
  workingDraftInspection(): boolean;
  setIntent(value: string): void;
  scope(): LiveScope;
  publicState(): LiveCanvasPublicState;
  directorState(): LiveCanvasDirectorState;
  liveSketchState(): LiveSketchState;
  liveSketchCommand(action: string, input?: { speed?: number }): LiveSketchCommandResult;
  invalidateLiveSketch(reason: string): LiveSketchState;
  applyPatch(patch: CanvasPatch, safety: LiveSafety): PatchResult;
  proposeDocument(document: VisualDocument, safety: LiveSafety): PatchResult;
  proposeRestoredDocument(document: VisualDocument, safety: LiveSafety): PatchResult;
  approve(revision: number, safety: LiveSafety): PatchResult;
  reject(): { ok: true; pendingRevision: null };
  clear(): { ok: true; approvedRevision: number };
  undo(safety: LiveSafety): PatchResult;
  undoPending(safety: LiveSafety): PatchResult;
  exportVisual(): VisualDocument | null;
  briefing(): { revision: number; summary: string; intent: string } | null;
}

const ALLOWED_PATCH_KEYS = new Set([
  'color', 'opacity', 'transform', 'animate', 'x', 'y', 'w', 'h', 'cx', 'cy', 'r', 'rx', 'ry',
  'x1', 'y1', 'x2', 'y2', 'points', 'd', 'text', 'size', 'align', 'fill', 'stroke', 'strokeWidth', 'children',
]);
const AUTHORING_MODES = new Set(['discuss', 'explore', 'eli']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function emptyDocument(elements: SketchElement[] = []): VisualDocument {
  return {
    version: 1,
    id: LIVE_VISUAL_ID,
    width: 1280,
    components: [
      {
        kind: 'sketch',
        id: LIVE_COMPONENT_ID,
        title: 'Live canvas',
        illustrative: true,
        source: 'AI-authored illustrative sketch; not measured data',
        height: 400,
        elements,
      },
    ],
  };
}

function sketchElements(document: VisualDocument | null): SketchElement[] {
  const component = document?.components.find((entry) => entry.kind === 'sketch');
  return component && component.kind === 'sketch' ? component.elements : [];
}

function withElements(document: VisualDocument | null, elements: SketchElement[]): VisualDocument {
  const base = document ? clone(document) : emptyDocument();
  return {
    ...base,
    id: LIVE_VISUAL_ID,
    components: base.components.map((component) =>
      component.kind === 'sketch' && component.id === LIVE_COMPONENT_ID ? { ...component, elements } : component,
    ),
  };
}

function findElement(elements: SketchElement[], id: string): { parent: SketchElement[]; index: number } | null {
  for (let index = 0; index < elements.length; index += 1) {
    const element = elements[index]!;
    if (element.id === id) return { parent: elements, index };
    if (element.kind === 'group') {
      const nested = findElement(element.children, id);
      if (nested) return nested;
    }
  }
  return null;
}

function hasForbiddenKey(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  if (Array.isArray(value)) return value.some(hasForbiddenKey);
  return Object.entries(value).some(([key, entry]) => FORBIDDEN_KEYS.has(key) || hasForbiddenKey(entry));
}

function updateElement(elements: SketchElement[], id: string, patch: Record<string, unknown>): boolean {
  const found = findElement(elements, id);
  if (!found) return false;
  const target = found.parent[found.index]! as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'id' || key === 'kind' || !ALLOWED_PATCH_KEYS.has(key)) return false;
    target[key] = clone(value);
  }
  return true;
}

function summaryOf(document: VisualDocument | null, emptyLabel = 'no approved live canvas'): string {
  if (!document) return emptyLabel;
  const elements = sketchElements(document);
  const counts: Record<string, number> = {};
  let text = '';
  const walk = (items: SketchElement[]) => {
    for (const element of items) {
      counts[element.kind] = (counts[element.kind] ?? 0) + 1;
      if (element.kind === 'text' && !text) text = element.text;
      if (element.kind === 'group') walk(element.children);
    }
  };
  walk(elements);
  const parts = Object.entries(counts).map(([kind, count]) => `${count} ${kind}`);
  return `${parts.join(', ') || 'empty'}${text ? `; first text: ${sanitiseText(text, 120)}` : ''}`;
}

function finding(message: string, code = 'patch.invalid'): { code: string; message: string } {
  return { code, message };
}

function resultFrom(self: LiveCanvasController, safety: LiveSafety, findings?: Array<{ code: string; message: string }>, direct = false): PatchResult {
  const director = self.directorState();
  return {
    ok: !findings || findings.length === 0,
    direct,
    approvedRevision: director.approvedRevision,
    pendingRevision: director.pendingRevision,
    scope: director.scope,
    ...(findings && findings.length > 0 ? { findings } : {}),
    ...(findings && findings.length > 0 ? { resync: self.publicState() } : {}),
  };
}

export function createLiveCanvas(options: {
  initialScope?: Partial<LiveScope>;
  now?: () => number;
  onPublish?: (document: VisualDocument | null, revision: number, scope: LiveScope, info?: LivePublishInfo) => void;
  onLiveSketch?: (event: LiveSketchControlEvent) => void;
} = {}): LiveCanvasController {
  const now = options.now ?? Date.now;
  let scope: LiveScope = {
    productionId: options.initialScope?.productionId ?? 'default',
    productionRevision: options.initialScope?.productionRevision ?? 0,
    activationEpoch: options.initialScope?.activationEpoch ?? 0,
    sessionGeneration: options.initialScope?.sessionGeneration ?? 0,
  };
  let approved: VisualDocument | null = null;
  let pending: VisualDocument | null = null;
  let approvedRevision = 0;
  let pendingRevision: number | null = null;
  let directMode = false;
  let authoring = false;
  let workingDraftInspection = false;
  let stopped = false;
  let authoringMode = true;
  let lastMode: string | null = null;
  let intent = '';
  let lastFindings: VisualFinding[] = [];
  let liveSketchEnabled = false;
  let liveSketchPaused = false;
  let liveSketchSpeed = LIVE_SKETCH_DEFAULT_SPEED;
  const history: Array<{ document: VisualDocument | null; revision: number }> = [];
  const pendingHistory: Array<{ document: VisualDocument | null; revision: number | null; summary: string }> = [];
  const requestIds = new Map<string, number>();
  const patchTimes: number[] = [];

  function liveSketchUnavailableReason(): string | null {
    if (stopped) return 'stopped';
    if (!authoringMode) return 'mode';
    if (!authoring) return 'authoring-off';
    if (!directMode) return 'direct-mode-off';
    return null;
  }

  function currentLiveSketchState(): LiveSketchState {
    const unavailableReason = liveSketchUnavailableReason();
    return {
      enabled: liveSketchEnabled,
      paused: liveSketchPaused,
      speed: liveSketchSpeed,
      available: unavailableReason === null,
      unavailableReason,
      revision: approvedRevision,
      scope: publicLiveSketchScope(scope),
    };
  }

  function announceLiveSketch(action: LiveSketchControlAction, reason?: string): void {
    options.onLiveSketch?.({
      documentId: LIVE_VISUAL_ID,
      action,
      ...currentLiveSketchState(),
      ...(reason ? { reason } : {}),
    });
  }

  function disableLiveSketch(reason: string): boolean {
    if (!liveSketchEnabled && !liveSketchPaused) return false;
    liveSketchEnabled = false;
    liveSketchPaused = false;
    announceLiveSketch('disable', reason);
    return true;
  }

  const syncSafetyState = (safety: Pick<LiveSafety, 'stopped' | 'mode'>): void => {
    const previousMode = lastMode;
    stopped = safety.stopped === true;
    if (typeof safety.mode === 'string') {
      authoringMode = AUTHORING_MODES.has(safety.mode);
      lastMode = safety.mode;
    }
    if (stopped || !authoringMode) directMode = false;
    const unavailable = liveSketchUnavailableReason();
    if (liveSketchEnabled && unavailable) {
      liveSketchEnabled = false;
      liveSketchPaused = false;
      announceLiveSketch('disable', unavailable);
    } else if (
      liveSketchEnabled &&
      previousMode !== null &&
      lastMode !== null &&
      previousMode !== lastMode
    ) {
      announceLiveSketch('resync', 'mode-changed');
    }
  };

  const controller: LiveCanvasController = {
    setProduction(productionId, productionRevision, activationEpoch) {
      if (
        scope.productionId === productionId &&
        scope.productionRevision === productionRevision &&
        scope.activationEpoch === activationEpoch
      ) return;
      scope = { ...scope, productionId, productionRevision, activationEpoch };
      approved = null;
      pending = null;
      approvedRevision = 0;
      pendingRevision = null;
      directMode = false;
      authoring = false;
      workingDraftInspection = false;
      intent = '';
      lastFindings = [];
      history.length = 0;
      pendingHistory.length = 0;
      requestIds.clear();
      liveSketchEnabled = false;
      liveSketchPaused = false;
      liveSketchSpeed = LIVE_SKETCH_DEFAULT_SPEED;
      lastMode = null;
      announceLiveSketch('resync', 'production-changed');
    },
    setSessionGeneration(generation) {
      const next = Math.max(0, Math.trunc(generation));
      const changed = next !== scope.sessionGeneration;
      if (changed) {
        pending = null;
        pendingRevision = null;
        pendingHistory.length = 0;
        lastFindings = [];
      }
      scope = { ...scope, sessionGeneration: next };
      if (changed && liveSketchEnabled) announceLiveSketch('resync', 'generation-changed');
    },
    syncSafety(safety) {
      syncSafetyState(safety);
    },
    setDirectMode(value) {
      directMode = value === true && authoring && !stopped && authoringMode;
      if (liveSketchEnabled && !directMode) disableLiveSketch('direct-mode-off');
    },
    setAuthoring(value) {
      authoring = value === true;
      if (!authoring) directMode = false;
      if (liveSketchEnabled && (!authoring || !directMode)) disableLiveSketch('authoring-off');
    },
    setWorkingDraftInspection(value) {
      workingDraftInspection = value === true;
    },
    workingDraftInspection() {
      return workingDraftInspection;
    },
    setIntent(value) {
      intent = sanitiseText(value, 500);
    },
    scope: () => ({ ...scope }),
    liveSketchState: () => currentLiveSketchState(),
    invalidateLiveSketch(reason) {
      if (liveSketchEnabled) announceLiveSketch('resync', sanitiseText(reason, 80) || 'invalidated');
      return currentLiveSketchState();
    },
    liveSketchCommand(action, input = {}) {
      if (action === 'enable') {
        const reason = liveSketchUnavailableReason();
        if (reason) {
          return {
            ok: false,
            error: `Live sketch requires direct authoring in Discuss, Explore or Eli takeover (${reason}).`,
            code: 'live_sketch.unavailable',
            state: currentLiveSketchState(),
          };
        }
        if (!liveSketchEnabled || liveSketchPaused) {
          liveSketchEnabled = true;
          liveSketchPaused = false;
          announceLiveSketch('enable');
        }
        return { ok: true, state: currentLiveSketchState() };
      }
      if (action === 'disable') {
        const changed = liveSketchEnabled || liveSketchPaused;
        liveSketchEnabled = false;
        liveSketchPaused = false;
        if (changed) announceLiveSketch('disable', 'operator-exit');
        return { ok: true, state: currentLiveSketchState() };
      }
      if (action === 'pause') {
        if (!liveSketchEnabled) return { ok: false, error: 'Start live sketch first.', code: 'live_sketch.disabled', state: currentLiveSketchState() };
        if (!liveSketchPaused) {
          liveSketchPaused = true;
          announceLiveSketch('pause');
        }
        return { ok: true, state: currentLiveSketchState() };
      }
      if (action === 'resume') {
        if (!liveSketchEnabled) return { ok: false, error: 'Start live sketch first.', code: 'live_sketch.disabled', state: currentLiveSketchState() };
        if (liveSketchPaused) {
          liveSketchPaused = false;
          announceLiveSketch('resume');
        }
        return { ok: true, state: currentLiveSketchState() };
      }
      if (action === 'speed') {
        if (typeof input.speed !== 'number' || !Number.isFinite(input.speed)) {
          return { ok: false, error: 'speed must be a finite number.', code: 'live_sketch.invalid', state: currentLiveSketchState() };
        }
        const next = Math.round(Math.min(LIVE_SKETCH_MAX_SPEED, Math.max(LIVE_SKETCH_MIN_SPEED, input.speed)) * 100) / 100;
        if (next !== liveSketchSpeed) {
          liveSketchSpeed = next;
          if (liveSketchEnabled) announceLiveSketch('speed');
        }
        return { ok: true, state: currentLiveSketchState() };
      }
      if (action === 'finish') {
        if (!liveSketchEnabled) return { ok: false, error: 'Start live sketch first.', code: 'live_sketch.disabled', state: currentLiveSketchState() };
        announceLiveSketch('finish');
        return { ok: true, state: currentLiveSketchState() };
      }
      return { ok: false, error: 'Unknown live sketch action.', code: 'live_sketch.invalid', state: currentLiveSketchState() };
    },
    publicState: () => ({ document: approved ? clone(approved) : null, revision: approvedRevision, scope: { ...scope } }),
    directorState: () => ({
      approved: approved ? clone(approved) : null,
      pending: pending ? clone(pending) : null,
      approvedRevision,
      pendingRevision,
      scope: { ...scope },
      directMode,
      authoring,
      historyLength: history.length,
      pendingHistoryLength: pendingHistory.length,
      pendingHistory: pendingHistory.map((entry) => ({ revision: entry.revision, summary: entry.summary })),
      workingDraftInspection,
      intent,
      lastFindings: clone(lastFindings),
      liveSketch: currentLiveSketchState(),
    }),
    applyPatch(patch, safety) {
      const findings: Array<{ code: string; message: string }> = [];
      syncSafetyState(safety);
      if (safety.stopped) {
        return resultFrom(controller, safety, [finding('STOP is latched; no canvas patch is allowed.', 'safety.stop')]);
      }
      if (!authoring) return resultFrom(controller, safety, [finding('Live canvas authoring is disabled.', 'authoring.disabled')]);
      if (!AUTHORING_MODES.has(safety.mode)) {
        return resultFrom(controller, safety, [finding('Authoring is only available in Discuss, Explore or Eli takeover.', 'authoring.mode')]);
      }
      if (hasForbiddenKey(patch)) return resultFrom(controller, safety, [finding('Patch contains a forbidden object key.', 'patch.forbidden_key')]);
      if (patch.productionId !== scope.productionId || patch.productionRevision !== scope.productionRevision || patch.activationEpoch !== scope.activationEpoch) {
        return resultFrom(controller, safety, [finding('The production or activation scope has changed.', 'scope.stale')]);
      }
      if (patch.sessionGeneration !== scope.sessionGeneration) {
        return resultFrom(controller, safety, [finding('This patch belongs to an older session generation.', 'generation.stale')]);
      }
      if (typeof patch.requestId !== 'string' || !/^[A-Za-z0-9_.:-]{1,100}$/.test(patch.requestId)) {
        return resultFrom(controller, safety, [finding('requestId is invalid.', 'request.invalid')]);
      }
      const currentBase = pendingRevision ?? approvedRevision;
      if (patch.baseRevision !== currentBase) {
        return resultFrom(controller, safety, [finding(`The canvas is at revision ${currentBase}, not ${patch.baseRevision}.`, 'revision.stale')]);
      }
      if (requestIds.has(patch.requestId)) {
        return resultFrom(controller, safety, [finding('This requestId has already been applied.', 'request.replay')]);
      }
      if (!Array.isArray(patch.ops) || patch.ops.length === 0 || patch.ops.length > MAX_PATCH_OPS) {
        return resultFrom(controller, safety, [finding(`A patch must contain 1-${MAX_PATCH_OPS} operations.`, 'patch.budget')]);
      }
      const at = now();
      while (patchTimes.length > 0 && at - patchTimes[0]! > 60_000) patchTimes.shift();
      if (patchTimes.length >= MAX_PATCHES_PER_MINUTE) return resultFrom(controller, safety, [finding('Canvas patch rate limit reached.', 'patch.rate')]);

      const previousPending = pending ? clone(pending) : null;
      const previousPendingRevision = pendingRevision;
      const working = pending ? clone(pending) : approved ? clone(approved) : emptyDocument();
      const elements = sketchElements(working);
      for (const [index, op] of patch.ops.entries()) {
        if (!op || typeof op !== 'object' || hasForbiddenKey(op)) {
          findings.push(finding(`Operation ${index} is not a safe object.`, 'patch.invalid'));
          break;
        }
        if (op.op === 'add') {
          if (!op.element || typeof op.element !== 'object') { findings.push(finding(`Operation ${index} add needs an element.`, 'patch.invalid')); break; }
          const atIndex = op.index === undefined ? elements.length : Math.trunc(op.index);
          if (!Number.isInteger(atIndex) || atIndex < 0 || atIndex > elements.length) { findings.push(finding(`Operation ${index} add index is out of range.`, 'patch.invalid')); break; }
          elements.splice(atIndex, 0, clone(op.element));
        } else if (op.op === 'update') {
          if (typeof op.id !== 'string' || !op.patch || typeof op.patch !== 'object') { findings.push(finding(`Operation ${index} update needs id and patch.`, 'patch.invalid')); break; }
          if (!updateElement(elements, op.id, op.patch)) { findings.push(finding(`Operation ${index} update names an unknown element or field.`, 'patch.invalid')); break; }
        } else if (op.op === 'remove') {
          if (typeof op.id !== 'string') { findings.push(finding(`Operation ${index} remove needs id.`, 'patch.invalid')); break; }
          const found = findElement(elements, op.id);
          if (!found) { findings.push(finding(`Operation ${index} remove names an unknown element.`, 'patch.invalid')); break; }
          found.parent.splice(found.index, 1);
        } else if (op.op === 'reorder') {
          if (typeof op.id !== 'string' || !Number.isInteger(op.toIndex)) { findings.push(finding(`Operation ${index} reorder needs id and toIndex.`, 'patch.invalid')); break; }
          const from = elements.findIndex((element) => element.id === op.id);
          if (from === -1) { findings.push(finding(`Operation ${index} reorder names an element that is not top-level.`, 'patch.invalid')); break; }
          if (op.toIndex < 0 || op.toIndex >= elements.length) { findings.push(finding(`Operation ${index} reorder target is out of range.`, 'patch.invalid')); break; }
          const [moved] = elements.splice(from, 1);
          elements.splice(op.toIndex, 0, moved!);
        } else {
          findings.push(finding(`Operation ${index} has an unknown op.`, 'patch.invalid'));
          break;
        }
      }
      if (findings.length > 0) return resultFrom(controller, safety, findings);

      const candidate = withElements(working, elements);
      const validation = validateVisual(candidate);
      if (!validation.ok || validation.document.id !== LIVE_VISUAL_ID) {
        lastFindings = validation.ok ? [] : validation.findings;
        return resultFrom(controller, safety, (validation.ok ? [] : validation.findings).map((entry) => ({ code: entry.code, message: entry.message })));
      }
      requestIds.set(patch.requestId, at);
      while (requestIds.size > MAX_REQUEST_IDS) {
        const oldest = requestIds.keys().next().value as string | undefined;
        if (!oldest) break;
        requestIds.delete(oldest);
      }
      patchTimes.push(at);
      lastFindings = [];
      if (directMode) {
        history.push({ document: approved, revision: approvedRevision });
        if (history.length > MAX_HISTORY) history.shift();
        approved = validation.document;
        approvedRevision = currentBase + 1;
        pending = null;
        pendingRevision = null;
        pendingHistory.length = 0;
        options.onPublish?.(approved, approvedRevision, { ...scope }, {
          reason: 'patch',
          requestId: patch.requestId,
          liveSketch: liveSketchEnabled ? currentLiveSketchState() : null,
        });
        return resultFrom(controller, safety, undefined, true);
      }
      pendingHistory.push({
        document: previousPending,
        revision: previousPendingRevision,
        summary: summaryOf(previousPending, 'no pending draft'),
      });
      if (pendingHistory.length > MAX_HISTORY) pendingHistory.shift();
      pending = validation.document;
      pendingRevision = currentBase + 1;
      return resultFrom(controller, safety);
    },
    proposeDocument(document, safety) {
      syncSafetyState(safety);
      if (safety.stopped) {
        return resultFrom(controller, safety, [finding('STOP is latched; restoring a saved drawing is not allowed.', 'safety.stop')]);
      }
      if (!authoring) return resultFrom(controller, safety, [finding('Live canvas authoring is disabled.', 'authoring.disabled')]);
      if (!AUTHORING_MODES.has(safety.mode)) {
        return resultFrom(controller, safety, [finding('Authoring is only available in Discuss, Explore or Eli takeover.', 'authoring.mode')]);
      }
      if (pendingRevision !== null) {
        return resultFrom(controller, safety, [finding('A pending draft already exists; resolve it before restoring a saved drawing.', 'pending.exists')]);
      }
      const validation = validateVisual(document);
      if (!validation.ok || validation.document.id !== LIVE_VISUAL_ID) {
        lastFindings = validation.ok ? [] : validation.findings;
        return resultFrom(controller, safety, (validation.ok ? [] : validation.findings).map((entry) => ({ code: entry.code, message: entry.message })));
      }
      const currentBase = pendingRevision ?? approvedRevision;
      pendingHistory.push({
        document: pending ? clone(pending) : null,
        revision: pendingRevision,
        summary: summaryOf(pending, 'no pending draft'),
      });
      if (pendingHistory.length > MAX_HISTORY) pendingHistory.shift();
      pending = clone(validation.document);
      pendingRevision = currentBase + 1;
      lastFindings = [];
      return resultFrom(controller, safety);
    },
    proposeRestoredDocument(document, safety) {
      syncSafetyState(safety);
      if (safety.stopped) {
        return resultFrom(controller, safety, [finding('STOP is latched; restoring a saved drawing is not allowed.', 'safety.stop')]);
      }
      if (pendingRevision !== null) {
        return resultFrom(controller, safety, [finding('A pending draft already exists; resolve it before restoring a saved drawing.', 'pending.exists')]);
      }
      const validation = validateVisual(document);
      if (!validation.ok || validation.document.id !== LIVE_VISUAL_ID) {
        lastFindings = validation.ok ? [] : validation.findings;
        return resultFrom(controller, safety, (validation.ok ? [] : validation.findings).map((entry) => ({ code: entry.code, message: entry.message })));
      }
      pendingHistory.push({
        document: pending ? clone(pending) : null,
        revision: pendingRevision,
        summary: summaryOf(pending, 'no pending draft'),
      });
      if (pendingHistory.length > MAX_HISTORY) pendingHistory.shift();
      pending = clone(validation.document);
      pendingRevision = approvedRevision + 1;
      lastFindings = [];
      return resultFrom(controller, safety);
    },
    approve(revision, safety) {
      syncSafetyState(safety);
      if (safety.stopped) {
        return resultFrom(controller, safety, [finding('STOP is latched; approval is not allowed.', 'safety.stop')]);
      }
      if (!pending || pendingRevision === null || pendingRevision !== revision) {
        return resultFrom(controller, safety, [finding('The pending revision is stale or missing.', 'approval.stale')]);
      }
      const validation = validateVisual(pending);
      if (!validation.ok) {
        return resultFrom(controller, safety, validation.findings.map((entry) => ({ code: entry.code, message: entry.message })));
      }
      history.push({ document: approved, revision: approvedRevision });
      if (history.length > MAX_HISTORY) history.shift();
      approved = validation.document;
      approvedRevision = revision;
      pending = null;
      pendingRevision = null;
      pendingHistory.length = 0;
      options.onPublish?.(approved, approvedRevision, { ...scope }, {
        reason: 'approve',
        liveSketch: liveSketchEnabled ? currentLiveSketchState() : null,
      });
      return resultFrom(controller, safety);
    },
    reject() {
      pending = null;
      pendingRevision = null;
      pendingHistory.length = 0;
      lastFindings = [];
      return { ok: true, pendingRevision: null };
    },
    clear() {
      if (approved) {
        history.push({ document: approved, revision: approvedRevision });
        if (history.length > MAX_HISTORY) history.shift();
      }
      approved = null;
      pending = null;
      pendingRevision = null;
      pendingHistory.length = 0;
      approvedRevision += 1;
      lastFindings = [];
      options.onPublish?.(null, approvedRevision, { ...scope }, {
        reason: 'clear',
        liveSketch: liveSketchEnabled ? currentLiveSketchState() : null,
      });
      return { ok: true, approvedRevision };
    },
    undo(safety) {
      syncSafetyState(safety);
      if (safety.stopped) {
        return resultFrom(controller, safety, [finding('STOP is latched; undo is not allowed.', 'safety.stop')]);
      }
      const previous = history.pop();
      if (!previous) return resultFrom(controller, safety, [finding('There is no canvas revision to undo.', 'undo.empty')]);
      approved = previous.document;
      approvedRevision += 1;
      pending = null;
      pendingRevision = null;
      pendingHistory.length = 0;
      options.onPublish?.(approved, approvedRevision, { ...scope }, {
        reason: 'undo',
        liveSketch: liveSketchEnabled ? currentLiveSketchState() : null,
      });
      return resultFrom(controller, safety);
    },
    undoPending(safety) {
      syncSafetyState(safety);
      if (safety.stopped) {
        return resultFrom(controller, safety, [finding('STOP is latched; pending draft undo is not allowed.', 'safety.stop')]);
      }
      if (!authoring) return resultFrom(controller, safety, [finding('Live canvas authoring is disabled.', 'authoring.disabled')]);
      const previous = pendingHistory.pop();
      if (!previous) {
        return resultFrom(controller, safety, [finding('There is no pending revision to undo.', 'undo.pending_empty')]);
      }
      if (previous.document) {
        const validation = validateVisual(previous.document);
        if (!validation.ok) {
          pendingHistory.push(previous);
          return resultFrom(controller, safety, validation.findings.map((entry) => ({ code: entry.code, message: entry.message })));
        }
        pending = clone(validation.document);
        pendingRevision = previous.revision;
      } else {
        pending = null;
        pendingRevision = null;
      }
      lastFindings = [];
      return resultFrom(controller, safety);
    },
    exportVisual: () => (approved ? clone(approved) : null),
    briefing: () => (approved ? { revision: approvedRevision, summary: summaryOf(approved), intent } : null),
  };
  return controller;
}

export function newRequestId(): string {
  return createId('req');
}
