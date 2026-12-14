import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRehydrationBriefing } from '../server/context-builder.ts';
import { executeShowTool, SHOW_TOOL_NAMES, type ShowToolDeps } from '../server/show-tools.ts';
import {
  createLiveCanvas,
  LIVE_VISUAL_ID,
  type CanvasPatch,
  type LiveCanvasController,
  type LiveSafety,
  type LiveScope,
} from '../server/live-visual.ts';
import { audienceCanvas } from '../server/canvas.ts';
import {
  audienceView,
  initialStage,
  MODES,
  parseCommand,
  transition,
  type Command,
  type Deck,
  type Mode,
  type StageState,
} from '../server/stage.ts';
import { validateVisual, type SketchElement, type VisualDocument } from '../server/visual.ts';
import { renderVisual } from '../client/visual.js';

export const PLAYGROUND_SCHEMA_VERSION = 1;
export const DEFAULT_PLAYGROUND_OUT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '.stagemind', 'canvas-playground');
const SCENARIO_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,100}$/;
const MAX_SCENARIO_STEPS = 64;
const MAX_SCENARIO_BYTES = 256 * 1024;

export interface PlaygroundDeckSlide {
  sceneId?: string;
  title: string;
  body: string;
}

export const PLAYGROUND_DECK: Deck = {
  slides: [
    {
      sceneId: 'playground',
      title: 'Canvas Playground',
      body: 'Offline deterministic drawing scenarios.',
    },
  ],
};

export interface ScenarioInitial {
  mode?: Mode;
  authoring?: boolean;
  directMode?: boolean;
  aiEnabled?: boolean;
  intent?: string;
  productionId?: string;
  productionRevision?: number;
  activationEpoch?: number;
  sessionGeneration?: number;
}

export interface StepExpectation {
  ok?: boolean;
  findingCodes?: string[];
  pendingRevision?: number | null;
  approvedRevision?: number;
  directMode?: boolean;
  authoring?: boolean;
  stageStopped?: boolean;
  stageMode?: Mode;
  stageCanvasId?: string | null;
  canvasVisible?: boolean;
  approvedElementIds?: string[];
  pendingElementIds?: string[];
  refusedIncludes?: string;
  briefingIncludes?: string[];
  resultIncludes?: string[];
}

export interface ToolStep {
  kind: 'tool';
  label?: string;
  tool: string;
  arguments?: Record<string, unknown>;
  expect?: StepExpectation;
}

export interface DirectorStep {
  kind: 'director';
  label?: string;
  action: 'authoring' | 'direct' | 'working-draft-inspection' | 'approve' | 'reject' | 'clear' | 'undo' | 'pending-undo' | 'intent';
  enabled?: boolean;
  revision?: number;
  value?: string;
  expect?: StepExpectation;
}

export interface PatchStep {
  kind: 'patch';
  label?: string;
  baseRevision: number;
  requestId: string;
  ops: unknown[];
  scope?: Partial<LiveScope>;
  expect?: StepExpectation;
}

export interface StageStep {
  kind: 'stage';
  label?: string;
  command: Record<string, unknown>;
  expect?: StepExpectation;
}

export interface RolloverStep {
  kind: 'rollover';
  label?: string;
  generation: number;
  expect?: StepExpectation;
}

export type ScenarioStep = ToolStep | DirectorStep | PatchStep | StageStep | RolloverStep;

export interface PlaygroundScenario {
  schemaVersion: typeof PLAYGROUND_SCHEMA_VERSION;
  id: string;
  title: string;
  description: string;
  illustrative?: boolean;
  disclaimer?: string;
  initial?: ScenarioInitial;
  steps: ScenarioStep[];
}

export interface ValidationFinding {
  code: string;
  path: string;
  message: string;
}

export type ScenarioValidation =
  | { ok: true; scenario: PlaygroundScenario }
  | { ok: false; findings: ValidationFinding[] };

export interface NamedFinding {
  code: string;
  message: string;
}

export interface StateSnapshot {
  stageRevision: number;
  stageMode: Mode;
  stageStopped: boolean;
  stageMuted: boolean;
  stageCanvasId: string | null;
  canvasVisible: boolean;
  approvedRevision: number;
  pendingRevision: number | null;
  approvedSummary: string;
  pendingSummary: string;
  approvedElementIds: string[];
  pendingElementIds: string[];
  directMode: boolean;
  authoring: boolean;
  workingDraftInspection: boolean;
  pendingHistoryLength: number;
  scope: LiveScope;
  intent: string;
}

export interface ActualResult {
  ok: boolean;
  status?: number;
  refused?: string;
  error?: string;
  findings: NamedFinding[];
  result?: unknown;
}

export interface StepResult {
  step: number;
  kind: ScenarioStep['kind'];
  action: string;
  expected: StepExpectation;
  actual: ActualResult;
  passed: boolean;
  failureReasons: string[];
  before: StateSnapshot;
  after: StateSnapshot;
}

export interface ScenarioPreviews {
  approved?: {
    animated: string;
    reducedMotion: string;
  };
  pending?: {
    animated: string;
    reducedMotion: string;
  };
}

export interface ScenarioResult {
  schemaVersion: typeof PLAYGROUND_SCHEMA_VERSION;
  id: string;
  title: string;
  description: string;
  illustrative: boolean;
  disclaimer?: string;
  status: 'passed' | 'failed';
  stepCount: number;
  passedSteps: number;
  failedSteps: number;
  steps: StepResult[];
  findings: Array<NamedFinding & { step: number }>;
  final: StateSnapshot;
  previews: ScenarioPreviews;
  publications: Array<{ revision: number; scope: LiveScope; documentPresent: boolean }>;
}

export interface ScenarioExecution {
  result: ScenarioResult;
  approvedDocument: VisualDocument | null;
  pendingDocument: VisualDocument | null;
}

export interface AggregateResult {
  schemaVersion: typeof PLAYGROUND_SCHEMA_VERSION;
  status: 'passed' | 'failed';
  scenarioCount: number;
  passed: number;
  failed: number;
  scenarios: ScenarioResult[];
}

export interface PlaygroundOutputPaths {
  outDir: string;
  galleryPath: string;
  summaryPath: string;
  resultsPath: string;
}

export interface PlaygroundRun {
  aggregate: AggregateResult;
  output: PlaygroundOutputPaths;
  executions: ScenarioExecution[];
}

interface StageApplyResult {
  ok: boolean;
  status: number;
  body: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasKey(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isJsonValue(value: unknown, depth = 0): boolean {
  if (depth > 20) return false;
  if (value === null) return true;
  if (typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((entry) => isJsonValue(entry, depth + 1));
  if (isPlainObject(value)) return Object.entries(value).every(([key, entry]) => key !== '__proto__' && key !== 'constructor' && key !== 'prototype' && isJsonValue(entry, depth + 1));
  return false;
}

function stringArray(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string')) return null;
  return [...value];
}

function nonEmptyString(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function validateInitial(raw: unknown, path: string, findings: ValidationFinding[]): ScenarioInitial | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    findings.push({ code: 'scenario.invalid_initial', path, message: 'initial must be an object' });
    return undefined;
  }
  const allowed = new Set(['mode', 'authoring', 'directMode', 'aiEnabled', 'intent', 'productionId', 'productionRevision', 'activationEpoch', 'sessionGeneration']);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) findings.push({ code: 'scenario.unknown_key', path: `${path}.${key}`, message: `unknown initial key "${key}"` });
  }
  const out: ScenarioInitial = {};
  if (raw.mode !== undefined) {
    if (typeof raw.mode !== 'string' || !(MODES as readonly string[]).includes(raw.mode)) {
      findings.push({ code: 'scenario.invalid_mode', path: `${path}.mode`, message: 'mode must be a known stage mode' });
    } else out.mode = raw.mode as Mode;
  }
  for (const key of ['authoring', 'directMode', 'aiEnabled'] as const) {
    if (raw[key] !== undefined) {
      if (typeof raw[key] !== 'boolean') findings.push({ code: 'scenario.invalid_boolean', path: `${path}.${key}`, message: `${key} must be a boolean` });
      else out[key] = raw[key] as boolean;
    }
  }
  if (raw.intent !== undefined) {
    if (typeof raw.intent !== 'string' || raw.intent.length > 500) findings.push({ code: 'scenario.invalid_intent', path: `${path}.intent`, message: 'intent must be a string of at most 500 characters' });
    else out.intent = raw.intent;
  }
  if (raw.productionId !== undefined) {
    if (typeof raw.productionId !== 'string' || !SCENARIO_ID_PATTERN.test(raw.productionId)) findings.push({ code: 'scenario.invalid_scope', path: `${path}.productionId`, message: 'productionId must be a path-safe identifier' });
    else out.productionId = raw.productionId;
  }
  for (const key of ['productionRevision', 'activationEpoch', 'sessionGeneration'] as const) {
    if (raw[key] !== undefined) {
      if (!isNonNegativeInteger(raw[key])) findings.push({ code: 'scenario.invalid_scope', path: `${path}.${key}`, message: `${key} must be a non-negative integer` });
      else out[key] = raw[key] as number;
    }
  }
  return out;
}

function validateExpectation(raw: unknown, path: string, findings: ValidationFinding[]): StepExpectation | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    findings.push({ code: 'scenario.invalid_expectation', path, message: 'expect must be an object' });
    return undefined;
  }
  const allowed = new Set([
    'ok', 'findingCodes', 'pendingRevision', 'approvedRevision', 'directMode', 'authoring',
    'stageStopped', 'stageMode', 'stageCanvasId', 'canvasVisible', 'approvedElementIds',
    'pendingElementIds', 'refusedIncludes', 'briefingIncludes', 'resultIncludes',
  ]);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) findings.push({ code: 'scenario.unknown_key', path: `${path}.${key}`, message: `unknown expectation key "${key}"` });
  }
  const out: StepExpectation = {};
  if (raw.ok !== undefined) {
    if (typeof raw.ok !== 'boolean') findings.push({ code: 'scenario.invalid_expectation', path: `${path}.ok`, message: 'ok must be a boolean' });
    else out.ok = raw.ok;
  }
  for (const key of ['directMode', 'authoring', 'stageStopped', 'canvasVisible'] as const) {
    if (raw[key] !== undefined) {
      if (typeof raw[key] !== 'boolean') findings.push({ code: 'scenario.invalid_expectation', path: `${path}.${key}`, message: `${key} must be a boolean` });
      else out[key] = raw[key] as boolean;
    }
  }
  for (const key of ['findingCodes', 'approvedElementIds', 'pendingElementIds', 'briefingIncludes', 'resultIncludes'] as const) {
    if (raw[key] !== undefined) {
      const values = stringArray(raw[key]);
      if (!values) findings.push({ code: 'scenario.invalid_expectation', path: `${path}.${key}`, message: `${key} must be an array of strings` });
      else out[key] = values;
    }
  }
  if (raw.pendingRevision !== undefined) {
    if (raw.pendingRevision !== null && !isNonNegativeInteger(raw.pendingRevision)) findings.push({ code: 'scenario.invalid_expectation', path: `${path}.pendingRevision`, message: 'pendingRevision must be a non-negative integer or null' });
    else out.pendingRevision = raw.pendingRevision as number | null;
  }
  if (raw.approvedRevision !== undefined) {
    if (!isNonNegativeInteger(raw.approvedRevision)) findings.push({ code: 'scenario.invalid_expectation', path: `${path}.approvedRevision`, message: 'approvedRevision must be a non-negative integer' });
    else out.approvedRevision = raw.approvedRevision;
  }
  if (raw.stageMode !== undefined) {
    if (typeof raw.stageMode !== 'string' || !(MODES as readonly string[]).includes(raw.stageMode)) findings.push({ code: 'scenario.invalid_expectation', path: `${path}.stageMode`, message: 'stageMode must be a known stage mode' });
    else out.stageMode = raw.stageMode as Mode;
  }
  if (raw.stageCanvasId !== undefined) {
    if (raw.stageCanvasId !== null && typeof raw.stageCanvasId !== 'string') findings.push({ code: 'scenario.invalid_expectation', path: `${path}.stageCanvasId`, message: 'stageCanvasId must be a string or null' });
    else out.stageCanvasId = raw.stageCanvasId as string | null;
  }
  for (const key of ['refusedIncludes'] as const) {
    if (raw[key] !== undefined) {
      if (typeof raw[key] !== 'string') findings.push({ code: 'scenario.invalid_expectation', path: `${path}.${key}`, message: `${key} must be a string` });
      else out[key] = raw[key] as string;
    }
  }
  return out;
}

function checkStepKeys(raw: Record<string, unknown>, allowed: Set<string>, path: string, findings: ValidationFinding[]): void {
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) findings.push({ code: 'scenario.unknown_key', path: `${path}.${key}`, message: `unknown step key "${key}"` });
  }
}

function validateStep(raw: unknown, index: number, findings: ValidationFinding[]): ScenarioStep | null {
  const path = `steps[${index}]`;
  if (!isPlainObject(raw)) {
    findings.push({ code: 'scenario.invalid_step', path, message: 'step must be an object' });
    return null;
  }
  if (typeof raw.kind !== 'string') {
    findings.push({ code: 'scenario.invalid_step', path: `${path}.kind`, message: 'step kind is required' });
    return null;
  }
  const expect = validateExpectation(raw.expect, `${path}.expect`, findings);
  const common = ['kind', 'label', 'expect'];
  const label = raw.label === undefined ? undefined : nonEmptyString(raw.label, 120);
  if (raw.label !== undefined && !label) findings.push({ code: 'scenario.invalid_label', path: `${path}.label`, message: 'label must be a short non-empty string' });

  if (raw.kind === 'tool') {
    checkStepKeys(raw, new Set([...common, 'tool', 'arguments']), path, findings);
    if (typeof raw.tool !== 'string' || !(SHOW_TOOL_NAMES as readonly string[]).includes(raw.tool)) {
      findings.push({ code: 'scenario.unknown_tool', path: `${path}.tool`, message: `tool must be one of ${SHOW_TOOL_NAMES.join(', ')}` });
    }
    if (raw.arguments !== undefined && (!isPlainObject(raw.arguments) || !isJsonValue(raw.arguments))) {
      findings.push({ code: 'scenario.invalid_arguments', path: `${path}.arguments`, message: 'arguments must be a JSON object' });
    }
    if (findings.length > 0) return null;
    return {
      kind: 'tool',
      tool: raw.tool as string,
      ...(label ? { label } : {}),
      ...(raw.arguments !== undefined ? { arguments: cloneJson(raw.arguments as Record<string, unknown>) } : {}),
      ...(expect ? { expect } : {}),
    };
  }

  if (raw.kind === 'director') {
    checkStepKeys(raw, new Set([...common, 'action', 'enabled', 'revision', 'value']), path, findings);
    const actions = ['authoring', 'direct', 'working-draft-inspection', 'approve', 'reject', 'clear', 'undo', 'pending-undo', 'intent'];
    if (typeof raw.action !== 'string' || !actions.includes(raw.action)) {
      findings.push({ code: 'scenario.unknown_director_action', path: `${path}.action`, message: `action must be one of ${actions.join(', ')}` });
      return null;
    }
    if (raw.action === 'authoring' || raw.action === 'direct' || raw.action === 'working-draft-inspection') {
      if (typeof raw.enabled !== 'boolean') findings.push({ code: 'scenario.invalid_director_action', path: `${path}.enabled`, message: `${raw.action} requires a boolean enabled flag` });
    }
    if (raw.action === 'approve' && !isNonNegativeInteger(raw.revision)) findings.push({ code: 'scenario.invalid_director_action', path: `${path}.revision`, message: 'approve requires a non-negative integer revision' });
    if (raw.action === 'intent' && (typeof raw.value !== 'string' || raw.value.length > 500)) findings.push({ code: 'scenario.invalid_director_action', path: `${path}.value`, message: 'intent requires a string value of at most 500 characters' });
    if (findings.length > 0) return null;
    return {
      kind: 'director',
      action: raw.action as DirectorStep['action'],
      ...(label ? { label } : {}),
      ...(typeof raw.enabled === 'boolean' ? { enabled: raw.enabled } : {}),
      ...(isNonNegativeInteger(raw.revision) ? { revision: raw.revision } : {}),
      ...(typeof raw.value === 'string' ? { value: raw.value } : {}),
      ...(expect ? { expect } : {}),
    };
  }

  if (raw.kind === 'patch') {
    checkStepKeys(raw, new Set([...common, 'baseRevision', 'requestId', 'ops', 'scope']), path, findings);
    if (!isNonNegativeInteger(raw.baseRevision)) findings.push({ code: 'scenario.invalid_patch', path: `${path}.baseRevision`, message: 'baseRevision must be a non-negative integer' });
    if (typeof raw.requestId !== 'string' || !REQUEST_ID_PATTERN.test(raw.requestId)) findings.push({ code: 'scenario.invalid_patch', path: `${path}.requestId`, message: 'requestId must match the production request id pattern' });
    if (!Array.isArray(raw.ops) || raw.ops.length === 0 || raw.ops.length > 20 || !isJsonValue(raw.ops)) {
      findings.push({ code: 'scenario.invalid_patch', path: `${path}.ops`, message: 'ops must be a JSON array of 1-20 operations' });
    }
    let scope: Partial<LiveScope> | undefined;
    if (raw.scope !== undefined) {
      if (!isPlainObject(raw.scope)) {
        findings.push({ code: 'scenario.invalid_patch', path: `${path}.scope`, message: 'scope must be an object' });
      } else {
        const allowed = new Set(['productionId', 'productionRevision', 'activationEpoch', 'sessionGeneration']);
        for (const key of Object.keys(raw.scope)) {
          if (!allowed.has(key)) findings.push({ code: 'scenario.unknown_key', path: `${path}.scope.${key}`, message: `unknown scope key "${key}"` });
        }
        scope = {};
        if (raw.scope.productionId !== undefined) {
          if (typeof raw.scope.productionId !== 'string' || !SCENARIO_ID_PATTERN.test(raw.scope.productionId)) findings.push({ code: 'scenario.invalid_scope', path: `${path}.scope.productionId`, message: 'productionId must be a path-safe identifier' });
          else scope.productionId = raw.scope.productionId;
        }
        for (const key of ['productionRevision', 'activationEpoch', 'sessionGeneration'] as const) {
          if (raw.scope[key] !== undefined) {
            if (!isNonNegativeInteger(raw.scope[key])) findings.push({ code: 'scenario.invalid_scope', path: `${path}.scope.${key}`, message: `${key} must be a non-negative integer` });
            else scope[key] = raw.scope[key] as number;
          }
        }
      }
    }
    if (findings.length > 0) return null;
    return {
      kind: 'patch',
      baseRevision: raw.baseRevision as number,
      requestId: raw.requestId as string,
      ops: cloneJson(raw.ops as unknown[]),
      ...(label ? { label } : {}),
      ...(scope && Object.keys(scope).length > 0 ? { scope } : {}),
      ...(expect ? { expect } : {}),
    };
  }

  if (raw.kind === 'stage') {
    checkStepKeys(raw, new Set([...common, 'command']), path, findings);
    if (!isPlainObject(raw.command) || !isJsonValue(raw.command) || !parseCommand(raw.command)) {
      findings.push({ code: 'scenario.invalid_stage_command', path: `${path}.command`, message: 'command must be a valid stage reducer command' });
    }
    if (findings.length > 0) return null;
    return {
      kind: 'stage',
      command: cloneJson(raw.command as Record<string, unknown>),
      ...(label ? { label } : {}),
      ...(expect ? { expect } : {}),
    };
  }

  if (raw.kind === 'rollover') {
    checkStepKeys(raw, new Set([...common, 'generation']), path, findings);
    if (!isNonNegativeInteger(raw.generation) || raw.generation > 1_000_000) {
      findings.push({ code: 'scenario.invalid_rollover', path: `${path}.generation`, message: 'generation must be a non-negative integer' });
    }
    if (findings.length > 0) return null;
    return {
      kind: 'rollover',
      generation: raw.generation as number,
      ...(label ? { label } : {}),
      ...(expect ? { expect } : {}),
    };
  }

  findings.push({ code: 'scenario.unknown_step_kind', path: `${path}.kind`, message: `unknown step kind "${raw.kind}"` });
  return null;
}

export function validateScenario(input: unknown): ScenarioValidation {
  const findings: ValidationFinding[] = [];
  if (!isPlainObject(input)) {
    return { ok: false, findings: [{ code: 'scenario.malformed', path: '$', message: 'scenario must be a JSON object' }] };
  }
  const allowed = new Set(['schemaVersion', 'id', 'title', 'description', 'illustrative', 'disclaimer', 'initial', 'steps']);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) findings.push({ code: 'scenario.unknown_key', path: key, message: `unknown scenario key "${key}"` });
  }
  if (input.schemaVersion !== PLAYGROUND_SCHEMA_VERSION) {
    findings.push({ code: 'scenario.invalid_version', path: 'schemaVersion', message: `schemaVersion must be ${PLAYGROUND_SCHEMA_VERSION}` });
  }
  const id = typeof input.id === 'string' && SCENARIO_ID_PATTERN.test(input.id) ? input.id : null;
  if (!id) findings.push({ code: 'scenario.invalid_id', path: 'id', message: `id must match ${SCENARIO_ID_PATTERN.source}` });
  const title = nonEmptyString(input.title, 160);
  if (!title) findings.push({ code: 'scenario.invalid_title', path: 'title', message: 'title must be a non-empty string of at most 160 characters' });
  const description = nonEmptyString(input.description, 1200);
  if (!description) findings.push({ code: 'scenario.invalid_description', path: 'description', message: 'description must be a non-empty string of at most 1200 characters' });
  if (input.illustrative !== undefined && typeof input.illustrative !== 'boolean') {
    findings.push({ code: 'scenario.invalid_illustrative', path: 'illustrative', message: 'illustrative must be a boolean' });
  }
  if (input.disclaimer !== undefined && (typeof input.disclaimer !== 'string' || input.disclaimer.length > 600)) {
    findings.push({ code: 'scenario.invalid_disclaimer', path: 'disclaimer', message: 'disclaimer must be a string of at most 600 characters' });
  }
  const initial = validateInitial(input.initial, 'initial', findings);
  if (!Array.isArray(input.steps) || input.steps.length === 0 || input.steps.length > MAX_SCENARIO_STEPS) {
    findings.push({ code: 'scenario.invalid_steps', path: 'steps', message: `steps must contain 1-${MAX_SCENARIO_STEPS} entries` });
    return { ok: false, findings };
  }
  const steps: ScenarioStep[] = [];
  for (const [index, raw] of input.steps.entries()) {
    const before = findings.length;
    const step = validateStep(raw, index, findings);
    if (step) steps.push(step);
    else if (findings.length === before) findings.push({ code: 'scenario.invalid_step', path: `steps[${index}]`, message: 'step could not be validated' });
  }
  if (isJsonValue(input)) {
    const bytes = Buffer.byteLength(JSON.stringify(input), 'utf8');
    if (bytes > MAX_SCENARIO_BYTES) findings.push({ code: 'scenario.too_large', path: '$', message: `scenario exceeds ${MAX_SCENARIO_BYTES} bytes` });
  } else {
    findings.push({ code: 'scenario.invalid_json', path: '$', message: 'scenario contains non-JSON content' });
  }
  if (findings.length > 0 || !id || !title || !description) return { ok: false, findings };
  const scenario: PlaygroundScenario = {
    schemaVersion: PLAYGROUND_SCHEMA_VERSION,
    id,
    title,
    description,
    steps,
  };
  if (typeof input.illustrative === 'boolean') scenario.illustrative = input.illustrative;
  if (typeof input.disclaimer === 'string') scenario.disclaimer = input.disclaimer;
  if (initial) scenario.initial = initial;
  return { ok: true, scenario };
}

export function validatePatchInput(input: unknown): { ok: true; step: PatchStep } | { ok: false; findings: ValidationFinding[] } {
  if (!isPlainObject(input)) {
    return { ok: false, findings: [{ code: 'scenario.invalid_patch', path: 'patch', message: 'patch input must be a JSON object' }] };
  }
  const findings: ValidationFinding[] = [];
  const allowed = new Set(['baseRevision', 'requestId', 'ops', 'scope']);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) findings.push({ code: 'scenario.unknown_key', path: `patch.${key}`, message: `unknown patch key "${key}"` });
  }
  const step = validateStep({ ...input, kind: 'patch' }, 0, findings);
  if (findings.length > 0 || !step || step.kind !== 'patch') {
    return { ok: false, findings: findings.length > 0 ? findings : [{ code: 'scenario.invalid_patch', path: 'patch', message: 'patch input could not be validated' }] };
  }
  return { ok: true, step };
}

function elementIds(document: VisualDocument | null): string[] {
  if (!document) return [];
  const component = document.components.find((entry) => entry.kind === 'sketch');
  return component && component.kind === 'sketch' ? component.elements.map((element) => element.id) : [];
}

function countElements(elements: SketchElement[], counts: Record<string, number>): number {
  let total = 0;
  for (const element of elements) {
    counts[element.kind] = (counts[element.kind] ?? 0) + 1;
    total += 1;
    if (element.kind === 'group') total += countElements(element.children, counts);
  }
  return total;
}

function documentSummary(document: VisualDocument | null): string {
  if (!document) return 'none';
  const component = document.components.find((entry) => entry.kind === 'sketch');
  if (!component || component.kind !== 'sketch') return `${document.components.length} component(s)`;
  const counts: Record<string, number> = {};
  const total = countElements(component.elements, counts);
  const parts = Object.entries(counts).map(([kind, count]) => `${count} ${kind}`);
  return `${total} element(s): ${parts.join(', ') || 'empty'}`;
}

function snapshot(state: StageState, liveCanvas: LiveCanvasController): StateSnapshot {
  const director = liveCanvas.directorState();
  const canvas = audienceCanvas(state.canvas, { stopped: state.stopped, mode: state.mode });
  return {
    stageRevision: state.revision,
    stageMode: state.mode,
    stageStopped: state.stopped,
    stageMuted: state.muted,
    stageCanvasId: state.canvas?.documentId ?? null,
    canvasVisible: canvas?.visible ?? false,
    approvedRevision: director.approvedRevision,
    pendingRevision: director.pendingRevision,
    approvedSummary: documentSummary(director.approved),
    pendingSummary: documentSummary(director.pending),
    approvedElementIds: elementIds(director.approved),
    pendingElementIds: elementIds(director.pending),
    directMode: director.directMode,
    authoring: director.authoring,
    workingDraftInspection: director.workingDraftInspection === true,
    pendingHistoryLength: director.pendingHistoryLength ?? 0,
    scope: director.scope,
    intent: director.intent,
  };
}

function directorSummary(liveCanvas: LiveCanvasController): Record<string, unknown> {
  const director = liveCanvas.directorState();
  return {
    approvedRevision: director.approvedRevision,
    pendingRevision: director.pendingRevision,
    directMode: director.directMode,
    authoring: director.authoring,
    workingDraftInspection: director.workingDraftInspection === true,
    scope: director.scope,
    historyLength: director.historyLength,
    pendingHistoryLength: director.pendingHistoryLength ?? 0,
    pendingHistory: director.pendingHistory ?? [],
    intent: director.intent,
    lastFindings: director.lastFindings,
  };
}

function stripDocuments(value: unknown, depth = 0): unknown {
  if (depth > 12) return '[truncated]';
  if (Array.isArray(value)) return value.map((entry) => stripDocuments(entry, depth + 1));
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (key === 'document' || key === 'approved' || key === 'pending') continue;
      out[key] = stripDocuments(entry, depth + 1);
    }
    return out;
  }
  return value;
}

function normalizeActual(raw: unknown): ActualResult {
  const record = isPlainObject(raw) ? raw : {};
  const findings: NamedFinding[] = [];
  const addFindings = (value: unknown) => {
    if (!Array.isArray(value)) return;
    for (const entry of value) {
      if (isPlainObject(entry) && typeof entry.code === 'string' && typeof entry.message === 'string') {
        findings.push({ code: entry.code, message: entry.message });
      }
    }
  };
  addFindings(record.findings);
  if (isPlainObject(record.result)) addFindings(record.result.findings);
  if (isPlainObject(record.body)) addFindings(record.body.findings);
  const nestedResult = isPlainObject(record.result) ? record.result : undefined;
  const nestedBody = isPlainObject(record.body) ? record.body : undefined;
  const refused = typeof record.refused === 'string'
    ? record.refused
    : typeof nestedResult?.refused === 'string'
      ? nestedResult.refused
      : typeof nestedBody?.refused === 'string'
        ? nestedBody.refused
        : undefined;
  const error = typeof record.error === 'string'
    ? record.error
    : typeof nestedResult?.error === 'string'
      ? nestedResult.error
      : undefined;
  if (findings.length === 0 && refused) findings.push({ code: 'refused', message: refused });
  if (findings.length === 0 && error) findings.push({ code: 'error', message: error });
  const seen = new Set<string>();
  const uniqueFindings = findings.filter((finding) => {
    const key = `${finding.code}\u0000${finding.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const resultValue = record.result !== undefined ? stripDocuments(record.result) : record.body !== undefined ? stripDocuments(record.body) : undefined;
  return {
    ok: record.ok === true,
    ...(typeof record.status === 'number' ? { status: record.status } : {}),
    ...(refused ? { refused } : {}),
    ...(error ? { error } : {}),
    findings: uniqueFindings,
    ...(resultValue !== undefined ? { result: resultValue } : {}),
  };
}

function sameStringArray(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((entry, index) => entry === b[index]);
}

function evaluateExpectation(expect: StepExpectation | undefined, actual: ActualResult, after: StateSnapshot): string[] {
  const expected = expect ?? { ok: true };
  const reasons: string[] = [];
  const expectedOk = expected.ok ?? true;
  if (actual.ok !== expectedOk) reasons.push(`expected ok=${String(expectedOk)} but got ok=${String(actual.ok)}${actual.refused ? ` (${actual.refused})` : actual.error ? ` (${actual.error})` : ''}`);
  if (expected.findingCodes) {
    for (const code of expected.findingCodes) {
      if (!actual.findings.some((finding) => finding.code === code)) reasons.push(`expected finding "${code}" but got [${actual.findings.map((finding) => finding.code).join(', ') || 'none'}]`);
    }
  }
  if (expected.pendingRevision !== undefined && after.pendingRevision !== expected.pendingRevision) {
    reasons.push(`expected pendingRevision ${String(expected.pendingRevision)} but got ${String(after.pendingRevision)}`);
  }
  if (expected.approvedRevision !== undefined && after.approvedRevision !== expected.approvedRevision) {
    reasons.push(`expected approvedRevision ${expected.approvedRevision} but got ${after.approvedRevision}`);
  }
  for (const key of ['directMode', 'authoring', 'stageStopped', 'canvasVisible'] as const) {
    if (expected[key] !== undefined && after[key] !== expected[key]) reasons.push(`expected ${key} ${String(expected[key])} but got ${String(after[key])}`);
  }
  if (expected.stageMode !== undefined && after.stageMode !== expected.stageMode) reasons.push(`expected stageMode ${expected.stageMode} but got ${after.stageMode}`);
  if (expected.stageCanvasId !== undefined && after.stageCanvasId !== expected.stageCanvasId) reasons.push(`expected stageCanvasId ${String(expected.stageCanvasId)} but got ${String(after.stageCanvasId)}`);
  if (expected.approvedElementIds && !sameStringArray(after.approvedElementIds, expected.approvedElementIds)) {
    reasons.push(`expected approvedElementIds [${expected.approvedElementIds.join(', ')}] but got [${after.approvedElementIds.join(', ')}]`);
  }
  if (expected.pendingElementIds && !sameStringArray(after.pendingElementIds, expected.pendingElementIds)) {
    reasons.push(`expected pendingElementIds [${expected.pendingElementIds.join(', ')}] but got [${after.pendingElementIds.join(', ')}]`);
  }
  if (expected.refusedIncludes !== undefined) {
    const text = `${actual.refused ?? ''} ${actual.error ?? ''}`;
    if (!text.includes(expected.refusedIncludes)) reasons.push(`expected refusal containing "${expected.refusedIncludes}" but got "${text.trim()}"`);
  }
  const resultText = JSON.stringify(actual.result ?? null);
  if (expected.resultIncludes) {
    for (const needle of expected.resultIncludes) {
      if (!resultText.includes(needle)) reasons.push(`expected result to include "${needle}"`);
    }
  }
  if (expected.briefingIncludes) {
    const briefing = isPlainObject(actual.result) && typeof actual.result.briefing === 'string' ? actual.result.briefing : '';
    for (const needle of expected.briefingIncludes) {
      if (!briefing.includes(needle)) reasons.push(`expected briefing to include "${needle}"`);
    }
  }
  return reasons;
}

export function actionLabel(step: ScenarioStep): string {
  if (step.label) return step.label;
  switch (step.kind) {
    case 'tool': return `tool ${step.tool}`;
    case 'director': return `director ${step.action}`;
    case 'patch': return `patch ${step.requestId}`;
    case 'stage': return `stage ${String(step.command.type ?? 'command')}`;
    case 'rollover': return `rollover generation ${step.generation}`;
  }
}

function toolInitial(overrides: Partial<ScenarioInitial> = {}): ScenarioInitial {
  return {
    mode: 'explore',
    authoring: true,
    directMode: false,
    aiEnabled: true,
    sessionGeneration: 1,
    intent: '',
    ...overrides,
  };
}

const BUILT_IN_SCENARIOS: PlaygroundScenario[] = [
  {
    schemaVersion: 1,
    id: '01-basic-shapes',
    title: 'Basic shapes and labelled geometry',
    description: 'A labelled artboard containing the closed sketch primitives and one nested group.',
    illustrative: true,
    initial: toolInitial(),
    steps: [
      {
        kind: 'tool',
        tool: 'canvas-patch',
        label: 'Submit basic shapes',
        arguments: {
          baseRevision: 0,
          requestId: 's01-shapes',
          ops: [
            { op: 'add', element: { id: 'frame', kind: 'rect', x: 20, y: 40, w: 160, h: 80, fill: 'accent' } },
            { op: 'add', element: { id: 'dot', kind: 'circle', cx: 280, cy: 80, r: 30, fill: 'ok' } },
            { op: 'add', element: { id: 'oval', kind: 'ellipse', cx: 420, cy: 80, rx: 50, ry: 28, fill: 'danger' } },
            { op: 'add', element: { id: 'baseline', kind: 'line', x1: 20, y1: 180, x2: 260, y2: 180, color: 'dim' } },
            { op: 'add', element: { id: 'curve', kind: 'polyline', points: [{ x: 300, y: 180 }, { x: 340, y: 140 }, { x: 380, y: 180 }], color: 'ink' } },
            { op: 'add', element: { id: 'triangle', kind: 'path', d: 'M 440 160 L 500 160 L 470 210 Z', fill: 'accent' } },
            { op: 'add', element: { id: 'caption', kind: 'text', x: 20, y: 250, text: 'Labelled geometry', size: 24, align: 'start' } },
            { op: 'add', element: { id: 'badge', kind: 'group', transform: { translateX: 700, translateY: 40 }, children: [
              { id: 'badge-frame', kind: 'rect', x: 0, y: 0, w: 160, h: 60, fill: 'ok' },
              { id: 'badge-text', kind: 'text', x: 16, y: 38, text: 'nested group', size: 18 },
            ] } },
          ],
        },
        expect: { ok: true, pendingRevision: 1, approvedRevision: 0 },
      },
      { kind: 'director', action: 'approve', revision: 1, expect: { ok: true, approvedRevision: 1, pendingRevision: null } },
    ],
  },
  {
    schemaVersion: 1,
    id: '02-animated-solar-system',
    title: 'Animated solar system illustration',
    description: 'A clearly illustrative solar-system sketch with animated orbital elements.',
    illustrative: true,
    disclaimer: 'Illustrative solar-system model: distances, sizes and orbital paths are not to scale and are not measured data.',
    initial: toolInitial(),
    steps: [
      {
        kind: 'tool',
        tool: 'canvas-patch',
        label: 'Submit animated solar system sketch',
        arguments: {
          baseRevision: 0,
          requestId: 's02-solar-system',
          ops: [
            { op: 'add', element: { id: 'caption', kind: 'text', x: 40, y: 34, text: 'Illustrative solar system - not to scale', size: 20 } },
            { op: 'add', element: { id: 'orbit-inner', kind: 'path', d: 'M 480 200 A 160 60 0 1 0 800 200 A 160 60 0 1 0 480 200', fill: 'transparent', stroke: 'dim' } },
            { op: 'add', element: { id: 'orbit-outer', kind: 'path', d: 'M 400 200 A 240 100 0 1 0 880 200 A 240 100 0 1 0 400 200', fill: 'transparent', stroke: 'dim' } },
            { op: 'add', element: { id: 'sun', kind: 'circle', cx: 640, cy: 200, r: 36, fill: 'accent', animate: { scaleFrom: 0.92, scaleTo: 1.08, opacityFrom: 0.85, opacityTo: 1, durationMs: 1800 } } },
            { op: 'add', element: { id: 'planet-mercury', kind: 'circle', cx: 520, cy: 200, r: 8, fill: 'ok', animate: { opacityFrom: 0.4, opacityTo: 1, durationMs: 1200 } } },
            { op: 'add', element: { id: 'planet-earth', kind: 'circle', cx: 640, cy: 260, r: 12, fill: 'accent', animate: { translateXFrom: -12, translateXTo: 12, durationMs: 2400 } } },
            { op: 'add', element: { id: 'planet-mars', kind: 'circle', cx: 720, cy: 140, r: 10, fill: 'danger', animate: { opacityFrom: 0.5, opacityTo: 1, durationMs: 2000 } } },
            { op: 'add', element: { id: 'label-sun', kind: 'text', x: 612, y: 258, text: 'Sun', size: 14, align: 'middle' } },
            { op: 'add', element: { id: 'label-earth', kind: 'text', x: 640, y: 292, text: 'Earth', size: 14, align: 'middle' } },
            { op: 'add', element: { id: 'note', kind: 'text', x: 40, y: 382, text: 'Orbits and sizes are illustrative, not to scale.', size: 14, color: 'dim' } },
          ],
        },
        expect: { ok: true, pendingRevision: 1, approvedRevision: 0 },
      },
      { kind: 'director', action: 'approve', revision: 1, expect: { ok: true, approvedRevision: 1, pendingRevision: null } },
    ],
  },
  {
    schemaVersion: 1,
    id: '03-ai-memory-flowchart',
    title: 'AI memory architecture flowchart',
    description: 'An illustrative flowchart linking a request, a memory store, a continuity briefing and a response plan.',
    illustrative: true,
    disclaimer: 'Illustrative architecture sketch only; it does not describe a measured or deployed system topology.',
    initial: toolInitial(),
    steps: [
      {
        kind: 'tool',
        tool: 'canvas-patch',
        label: 'Submit architecture flowchart',
        arguments: {
          baseRevision: 0,
          requestId: 's03-memory-flowchart',
          ops: [
            { op: 'add', element: { id: 'request-box', kind: 'rect', x: 40, y: 80, w: 200, h: 70, fill: 'accent' } },
            { op: 'add', element: { id: 'request-text', kind: 'text', x: 60, y: 122, text: 'User request', size: 18 } },
            { op: 'add', element: { id: 'memory-box', kind: 'rect', x: 360, y: 80, w: 240, h: 70, fill: 'ok' } },
            { op: 'add', element: { id: 'memory-text', kind: 'text', x: 380, y: 122, text: 'AI memory store', size: 18 } },
            { op: 'add', element: { id: 'response-box', kind: 'rect', x: 760, y: 80, w: 220, h: 70, fill: 'accent' } },
            { op: 'add', element: { id: 'response-text', kind: 'text', x: 780, y: 122, text: 'Response plan', size: 18 } },
            { op: 'add', element: { id: 'link-request-memory', kind: 'path', d: 'M 240 115 L 360 115', fill: 'transparent', stroke: 'dim' } },
            { op: 'add', element: { id: 'link-memory-response', kind: 'path', d: 'M 600 115 L 760 115', fill: 'transparent', stroke: 'dim' } },
            { op: 'add', element: { id: 'briefing-box', kind: 'rect', x: 360, y: 240, w: 240, h: 60, fill: 'paper' } },
            { op: 'add', element: { id: 'briefing-text', kind: 'text', x: 380, y: 276, text: 'Continuity briefing', size: 16 } },
            { op: 'add', element: { id: 'link-memory-briefing', kind: 'path', d: 'M 480 150 L 480 240', fill: 'transparent', stroke: 'dim' } },
            { op: 'add', element: { id: 'note', kind: 'text', x: 40, y: 360, text: 'Illustrative architecture sketch - not a measured system diagram.', size: 14, color: 'dim' } },
          ],
        },
        expect: { ok: true, pendingRevision: 1, approvedRevision: 0 },
      },
      { kind: 'director', action: 'approve', revision: 1, expect: { ok: true, approvedRevision: 1, pendingRevision: null } },
    ],
  },
  {
    schemaVersion: 1,
    id: '04-incremental-modification',
    title: 'Incremental drawing modification',
    description: 'An approved drawing is updated in place through a second typed patch.',
    illustrative: true,
    initial: toolInitial(),
    steps: [
      {
        kind: 'tool',
        tool: 'canvas-patch',
        label: 'Create base drawing',
        arguments: {
          baseRevision: 0,
          requestId: 's04-base',
          ops: [
            { op: 'add', element: { id: 'box', kind: 'rect', x: 60, y: 80, w: 220, h: 120, fill: 'dim' } },
            { op: 'add', element: { id: 'label', kind: 'text', x: 80, y: 240, text: 'Initial label', size: 22 } },
          ],
        },
        expect: { ok: true, pendingRevision: 1, approvedRevision: 0, approvedElementIds: [] },
      },
      { kind: 'director', action: 'approve', revision: 1, expect: { ok: true, approvedRevision: 1, pendingRevision: null, approvedElementIds: ['box', 'label'] } },
      {
        kind: 'tool',
        tool: 'canvas-patch',
        label: 'Update fill and label',
        arguments: {
          baseRevision: 1,
          requestId: 's04-update',
          ops: [
            { op: 'update', id: 'box', patch: { fill: 'ok' } },
            { op: 'update', id: 'label', patch: { text: 'Updated label' } },
          ],
        },
        expect: { ok: true, pendingRevision: 2, approvedRevision: 1, approvedElementIds: ['box', 'label'] },
      },
      { kind: 'director', action: 'approve', revision: 2, expect: { ok: true, approvedRevision: 2, pendingRevision: null } },
    ],
  },
  {
    schemaVersion: 1,
    id: '05-remove-reorder-undo',
    title: 'Remove, reorder and undo',
    description: 'A second patch removes one element and reorders another; bounded undo restores the prior approved revision.',
    illustrative: true,
    initial: toolInitial(),
    steps: [
      {
        kind: 'tool',
        tool: 'canvas-patch',
        label: 'Create three ordered blocks',
        arguments: {
          baseRevision: 0,
          requestId: 's05-base',
          ops: [
            { op: 'add', element: { id: 'alpha', kind: 'rect', x: 20, y: 40, w: 120, h: 80, fill: 'accent' } },
            { op: 'add', element: { id: 'beta', kind: 'rect', x: 180, y: 40, w: 120, h: 80, fill: 'ok' } },
            { op: 'add', element: { id: 'gamma', kind: 'rect', x: 340, y: 40, w: 120, h: 80, fill: 'danger' } },
          ],
        },
        expect: { ok: true, pendingRevision: 1 },
      },
      { kind: 'director', action: 'approve', revision: 1, expect: { ok: true, approvedRevision: 1, approvedElementIds: ['alpha', 'beta', 'gamma'] } },
      {
        kind: 'tool',
        tool: 'canvas-patch',
        label: 'Remove beta and move gamma first',
        arguments: {
          baseRevision: 1,
          requestId: 's05-mutate',
          ops: [
            { op: 'remove', id: 'beta' },
            { op: 'reorder', id: 'gamma', toIndex: 0 },
          ],
        },
        expect: { ok: true, pendingRevision: 2, approvedRevision: 1 },
      },
      { kind: 'director', action: 'approve', revision: 2, expect: { ok: true, approvedRevision: 2, approvedElementIds: ['gamma', 'alpha'] } },
      { kind: 'director', action: 'undo', label: 'Undo to prior approved drawing', expect: { ok: true, approvedRevision: 3, pendingRevision: null, approvedElementIds: ['alpha', 'beta', 'gamma'] } },
    ],
  },
  {
    schemaVersion: 1,
    id: '06-pending-approved-isolation',
    title: 'Pending versus approved isolation',
    description: 'A pending revision remains director-only while the prior approved drawing stays published to the stage.',
    illustrative: true,
    initial: toolInitial(),
    steps: [
      {
        kind: 'tool',
        tool: 'canvas-patch',
        label: 'Create approved drawing',
        arguments: {
          baseRevision: 0,
          requestId: 's06-approved',
          ops: [
            { op: 'add', element: { id: 'approved-box', kind: 'rect', x: 30, y: 40, w: 180, h: 100, fill: 'accent' } },
          ],
        },
        expect: { ok: true, pendingRevision: 1 },
      },
      { kind: 'director', action: 'approve', revision: 1, expect: { ok: true, approvedRevision: 1, pendingRevision: null, stageCanvasId: LIVE_VISUAL_ID, canvasVisible: true, approvedElementIds: ['approved-box'] } },
      {
        kind: 'tool',
        tool: 'canvas-patch',
        label: 'Create pending draft revision',
        arguments: {
          baseRevision: 1,
          requestId: 's06-pending',
          ops: [
            { op: 'add', element: { id: 'pending-note', kind: 'text', x: 40, y: 190, text: 'Pending draft - not public', size: 20 } },
          ],
        },
        expect: { ok: true, pendingRevision: 2, approvedRevision: 1, approvedElementIds: ['approved-box'], pendingElementIds: ['approved-box', 'pending-note'], stageCanvasId: LIVE_VISUAL_ID },
      },
      { kind: 'tool', tool: 'read_live_canvas', label: 'Inspect live canvas summary', arguments: {}, expect: { ok: true, pendingRevision: 2, approvedRevision: 1, resultIncludes: ['"hasPending":true'] } },
    ],
  },
  {
    schemaVersion: 1,
    id: '07-invalid-geometry-paths',
    title: 'Invalid geometry and malformed paths',
    description: 'Invalid geometry, malformed paths, out-of-bounds horizontal paths and atomic patch rejection return named findings without changing the approved revision.',
    illustrative: true,
    initial: toolInitial(),
    steps: [
      {
        kind: 'tool',
        tool: 'canvas-patch',
        label: 'Create valid baseline',
        arguments: {
          baseRevision: 0,
          requestId: 's07-base',
          ops: [
            { op: 'add', element: { id: 'base-box', kind: 'rect', x: 20, y: 20, w: 120, h: 80, fill: 'accent' } },
          ],
        },
        expect: { ok: true, pendingRevision: 1 },
      },
      { kind: 'director', action: 'approve', revision: 1, expect: { ok: true, approvedRevision: 1, pendingRevision: null } },
      {
        kind: 'tool',
        tool: 'canvas-patch',
        label: 'Reject out-of-bounds rectangle',
        arguments: {
          baseRevision: 1,
          requestId: 's07-bounds',
          ops: [
            { op: 'add', element: { id: 'too-wide', kind: 'rect', x: 1200, y: 10, w: 200, h: 20 } },
          ],
        },
        expect: { ok: false, findingCodes: ['component.invalid_bounds'], approvedRevision: 1, pendingRevision: null },
      },
      {
        kind: 'tool',
        tool: 'canvas-patch',
        label: 'Reject relative path command',
        arguments: {
          baseRevision: 1,
          requestId: 's07-relative',
          ops: [
            { op: 'add', element: { id: 'relative-path', kind: 'path', d: 'm 10 10 l 20 20' } },
          ],
        },
        expect: { ok: false, findingCodes: ['component.invalid_path'], approvedRevision: 1, pendingRevision: null },
      },
      {
        kind: 'tool',
        tool: 'canvas-patch',
        label: 'Reject out-of-bounds H path',
        arguments: {
          baseRevision: 1,
          requestId: 's07-h-bound',
          ops: [
            { op: 'add', element: { id: 'bad-h', kind: 'path', d: 'H 2000' } },
          ],
        },
        expect: { ok: false, findingCodes: ['component.invalid_bounds'], approvedRevision: 1, pendingRevision: null },
      },
      {
        kind: 'tool',
        tool: 'canvas-patch',
        label: 'Reject a mixed patch atomically',
        arguments: {
          baseRevision: 1,
          requestId: 's07-atomic',
          ops: [
            { op: 'add', element: { id: 'good-addition', kind: 'rect', x: 40, y: 140, w: 60, h: 40, fill: 'ok' } },
            { op: 'add', element: { id: 'bad-path', kind: 'path', d: 'M 10' } },
          ],
        },
        expect: { ok: false, findingCodes: ['component.invalid_path'], approvedRevision: 1, pendingRevision: null, approvedElementIds: ['base-box'] },
      },
    ],
  },
  {
    schemaVersion: 1,
    id: '08-stale-revisions-duplicates',
    title: 'Stale revisions and duplicate requests',
    description: 'Stale base revisions, replayed request ids and wrong production scope are refused with named findings.',
    illustrative: true,
    initial: toolInitial(),
    steps: [
      {
        kind: 'tool',
        tool: 'canvas-patch',
        label: 'Create pending revision one',
        arguments: {
          baseRevision: 0,
          requestId: 's08-first',
          ops: [
            { op: 'add', element: { id: 'first-box', kind: 'rect', x: 30, y: 30, w: 140, h: 80, fill: 'accent' } },
          ],
        },
        expect: { ok: true, pendingRevision: 1, approvedRevision: 0 },
      },
      {
        kind: 'tool',
        tool: 'canvas-patch',
        label: 'Reject stale base revision',
        arguments: {
          baseRevision: 0,
          requestId: 's08-stale-base',
          ops: [
            { op: 'add', element: { id: 'stale-box', kind: 'rect', x: 200, y: 30, w: 80, h: 80, fill: 'ok' } },
          ],
        },
        expect: { ok: false, findingCodes: ['revision.stale'], pendingRevision: 1 },
      },
      {
        kind: 'tool',
        tool: 'canvas-patch',
        label: 'Reject duplicate requestId',
        arguments: {
          baseRevision: 1,
          requestId: 's08-first',
          ops: [
            { op: 'add', element: { id: 'duplicate-box', kind: 'rect', x: 300, y: 30, w: 80, h: 80, fill: 'danger' } },
          ],
        },
        expect: { ok: false, findingCodes: ['request.replay'], pendingRevision: 1 },
      },
      {
        kind: 'patch',
        label: 'Reject wrong production revision scope',
        baseRevision: 1,
        requestId: 's08-scope-stale',
        scope: { productionRevision: 2 },
        ops: [
          { op: 'add', element: { id: 'scope-box', kind: 'rect', x: 400, y: 30, w: 80, h: 80, fill: 'dim' } },
        ],
        expect: { ok: false, findingCodes: ['scope.stale'], pendingRevision: 1, approvedRevision: 0 },
      },
      { kind: 'director', action: 'approve', revision: 1, expect: { ok: true, approvedRevision: 1, pendingRevision: null, approvedElementIds: ['first-box'] } },
    ],
  },
  {
    schemaVersion: 1,
    id: '09-stop-blackout-recovery',
    title: 'STOP, blackout and recovery',
    description: 'Blackout hides the visible canvas, STOP resets Direct mode, refuses AI patches and clears safely, and the show recovers with a new approved drawing.',
    illustrative: true,
    initial: toolInitial(),
    steps: [
      {
        kind: 'tool',
        tool: 'canvas-patch',
        label: 'Create initial approved drawing',
        arguments: {
          baseRevision: 0,
          requestId: 's09-initial',
          ops: [
            { op: 'add', element: { id: 'initial-box', kind: 'rect', x: 40, y: 50, w: 180, h: 90, fill: 'accent' } },
          ],
        },
        expect: { ok: true, pendingRevision: 1 },
      },
      { kind: 'director', action: 'approve', revision: 1, expect: { ok: true, approvedRevision: 1, pendingRevision: null, canvasVisible: true, stageCanvasId: LIVE_VISUAL_ID } },
      { kind: 'stage', command: { type: 'mode', mode: 'blackout' }, expect: { ok: true, stageMode: 'blackout', canvasVisible: false, stageCanvasId: LIVE_VISUAL_ID } },
      { kind: 'stage', command: { type: 'mode', mode: 'explore' }, expect: { ok: true, stageMode: 'explore', canvasVisible: true } },
      { kind: 'director', action: 'authoring', enabled: false, expect: { ok: true, authoring: false, directMode: false } },
      { kind: 'director', action: 'direct', enabled: true, expect: { ok: true, directMode: false, authoring: false } },
      { kind: 'director', action: 'authoring', enabled: true, expect: { ok: true, authoring: true, directMode: false } },
      { kind: 'director', action: 'direct', enabled: true, expect: { ok: true, directMode: true, authoring: true } },
      { kind: 'stage', command: { type: 'emergency-stop' }, expect: { ok: true, stageStopped: true, stageMode: 'blackout', canvasVisible: false, directMode: false } },
      {
        kind: 'tool',
        tool: 'canvas-patch',
        label: 'Refuse AI patch under STOP',
        arguments: {
          baseRevision: 1,
          requestId: 's09-stopped-patch',
          ops: [
            { op: 'add', element: { id: 'blocked-box', kind: 'rect', x: 260, y: 50, w: 80, h: 80, fill: 'danger' } },
          ],
        },
        expect: { ok: false, findingCodes: ['safety.stop'], approvedRevision: 1, pendingRevision: null, stageStopped: true },
      },
      { kind: 'director', action: 'authoring', enabled: false, expect: { ok: true, authoring: false, directMode: false, stageStopped: true } },
      { kind: 'director', action: 'clear', label: 'Clear live canvas while STOP remains latched', expect: { ok: true, approvedRevision: 2, pendingRevision: null, stageStopped: true, stageMode: 'blackout', canvasVisible: false, stageCanvasId: null, authoring: false, directMode: false } },
      { kind: 'stage', command: { type: 'clear-emergency' }, expect: { ok: true, stageStopped: false, stageMode: 'slides', stageCanvasId: null, canvasVisible: false, authoring: false, directMode: false } },
      { kind: 'stage', command: { type: 'mode', mode: 'explore' }, expect: { ok: true, stageMode: 'explore' } },
      { kind: 'director', action: 'authoring', enabled: true, expect: { ok: true, authoring: true, directMode: false } },
      {
        kind: 'tool',
        tool: 'canvas-patch',
        label: 'Create recovered drawing',
        arguments: {
          baseRevision: 2,
          requestId: 's09-recovery',
          ops: [
            { op: 'add', element: { id: 'recovered-box', kind: 'rect', x: 70, y: 70, w: 200, h: 110, fill: 'ok' } },
            { op: 'add', element: { id: 'recovered-label', kind: 'text', x: 90, y: 225, text: 'Recovered drawing', size: 22 } },
          ],
        },
        expect: { ok: true, pendingRevision: 3, approvedRevision: 2 },
      },
      { kind: 'director', action: 'approve', revision: 3, expect: { ok: true, approvedRevision: 3, pendingRevision: null, stageCanvasId: LIVE_VISUAL_ID, canvasVisible: true } },
    ],
  },
  {
    schemaVersion: 1,
    id: '10-session-rollover-continuity',
    title: 'Simulated session rollover with continuity',
    description: 'A new session generation drops stale pending drafts, preserves the approved canvas and retained intent, fences an old-generation patch and accepts a new-generation update.',
    illustrative: true,
    initial: toolInitial(),
    steps: [
      {
        kind: 'tool',
        tool: 'canvas-patch',
        label: 'Create approved diagram',
        arguments: {
          baseRevision: 0,
          requestId: 's10-base',
          ops: [
            { op: 'add', element: { id: 'box', kind: 'rect', x: 40, y: 60, w: 180, h: 100, fill: 'accent' } },
            { op: 'add', element: { id: 'label', kind: 'text', x: 60, y: 185, text: 'Approved diagram', size: 20 } },
          ],
        },
        expect: { ok: true, pendingRevision: 1 },
      },
      { kind: 'director', action: 'approve', revision: 1, expect: { ok: true, approvedRevision: 1, pendingRevision: null, approvedElementIds: ['box', 'label'] } },
      { kind: 'director', action: 'intent', value: 'Connect the arrow to the second box', expect: { ok: true, approvedRevision: 1, resultIncludes: ['Connect the arrow to the second box'] } },
      {
        kind: 'tool',
        tool: 'canvas-patch',
        label: 'Create pending draft before rollover',
        arguments: {
          baseRevision: 1,
          requestId: 's10-pending',
          ops: [
            { op: 'add', element: { id: 'unfinished', kind: 'text', x: 260, y: 120, text: 'Unfinished draft', size: 18 } },
          ],
        },
        expect: { ok: true, pendingRevision: 2, approvedRevision: 1 },
      },
      {
        kind: 'rollover',
        label: 'Roll to a new session generation',
        generation: 2,
        expect: {
          ok: true,
          approvedRevision: 1,
          pendingRevision: null,
          briefingIncludes: [
            'Approved live canvas: revision 1.',
            'Unfinished intent retained by the director: Connect the arrow to the second box',
          ],
        },
      },
      {
        kind: 'tool',
        tool: 'read_live_canvas',
        label: 'Read canvas after rollover',
        arguments: {},
        expect: { ok: true, approvedRevision: 1, pendingRevision: null, resultIncludes: ['"hasPending":false', 'Connect the arrow to the second box'] },
      },
      {
        kind: 'patch',
        label: 'Reject old-generation patch after rollover',
        baseRevision: 1,
        requestId: 's10-old-generation',
        scope: { sessionGeneration: 1 },
        ops: [
          { op: 'add', element: { id: 'old-generation-box', kind: 'rect', x: 300, y: 60, w: 80, h: 80, fill: 'danger' } },
        ],
        expect: { ok: false, findingCodes: ['generation.stale'], approvedRevision: 1, pendingRevision: null },
      },
      {
        kind: 'tool',
        tool: 'canvas-patch',
        label: 'Apply new-generation continuation',
        arguments: {
          baseRevision: 1,
          requestId: 's10-continued',
          ops: [
            { op: 'add', element: { id: 'continued-box', kind: 'rect', x: 280, y: 60, w: 160, h: 90, fill: 'ok' } },
            { op: 'add', element: { id: 'continued-arrow', kind: 'path', d: 'M 220 110 L 280 110', fill: 'transparent', stroke: 'ink' } },
          ],
        },
        expect: { ok: true, pendingRevision: 2, approvedRevision: 1 },
      },
      { kind: 'director', action: 'approve', revision: 2, expect: { ok: true, approvedRevision: 2, pendingRevision: null, approvedElementIds: ['box', 'label', 'continued-box', 'continued-arrow'] } },
    ],
  },
];

export function builtInScenarios(): PlaygroundScenario[] {
  return cloneJson(BUILT_IN_SCENARIOS);
}

export interface ActionOutcome {
  kind: ScenarioStep['kind'];
  action: string;
  actual: ActualResult;
  before: StateSnapshot;
  after: StateSnapshot;
}

export class CanvasPlaygroundSession {
  readonly scenario: PlaygroundScenario;
  private deck: Deck;
  private stageState: StageState;
  private aiEnabled: boolean;
  private clock = { value: 1_000_000_000 };
  private publications: ScenarioResult['publications'] = [];
  private canvasRef: LiveCanvasController | null = null;
  private liveCanvas: LiveCanvasController;
  private actionLog: ScenarioStep[] = [];

  constructor(scenario: PlaygroundScenario) {
    this.scenario = scenario;
    this.deck = cloneJson(PLAYGROUND_DECK);
    this.stageState = initialStage(this.deck);
    this.aiEnabled = scenario.initial?.aiEnabled === true;
    this.liveCanvas = createLiveCanvas({
      initialScope: {
        productionId: scenario.initial?.productionId ?? 'playground',
        productionRevision: scenario.initial?.productionRevision ?? 1,
        activationEpoch: scenario.initial?.activationEpoch ?? 1,
        sessionGeneration: scenario.initial?.sessionGeneration ?? 1,
      },
      now: () => {
        const value = this.clock.value;
        this.clock.value += 1000;
        return value;
      },
      onPublish: (document, revision, scope) => {
        this.publications.push({ revision, scope, documentPresent: Boolean(document) });
        if (document) {
          if (this.stageState.canvas?.documentId !== LIVE_VISUAL_ID) {
            this.applyStageCommand({ type: 'canvas', command: { type: 'set-document', documentId: LIVE_VISUAL_ID, steps: 1 } });
          }
        } else if (this.stageState.canvas?.documentId === LIVE_VISUAL_ID) {
          this.applyStageCommand({ type: 'canvas', command: { type: 'clear-canvas' } });
        }
      },
    });
    this.canvasRef = this.liveCanvas;
    this.liveCanvas.syncSafety(this.liveSafety());

    const initial = scenario.initial ?? {};
    if (initial.mode && initial.mode !== this.stageState.mode) {
      this.applyStageCommand({ type: 'mode', mode: initial.mode });
    }
    this.liveCanvas.syncSafety(this.liveSafety());
    this.liveCanvas.setAuthoring(initial.authoring === true);
    if (initial.directMode === true) this.liveCanvas.setDirectMode(true);
    if (initial.intent) this.liveCanvas.setIntent(initial.intent);
  }

  private liveSafety(): LiveSafety {
    return {
      stopped: this.stageState.stopped,
      muted: this.stageState.muted,
      mode: this.stageState.mode,
    };
  }

  private applyStageCommand(raw: unknown): StageApplyResult {
    const command = parseCommand(raw);
    if (!command) return { ok: false, status: 400, body: { error: 'Not a stage command.' } };
    const result = transition(this.stageState, this.deck, command as Command);
    if (!result.changed) {
      return {
        ok: false,
        status: result.refused ? 409 : 200,
        body: { changed: false, refused: result.refused, state: audienceView(result.state) },
      };
    }
    this.stageState = result.state;
    this.canvasRef?.syncSafety(this.liveSafety());
    return { ok: true, status: 200, body: { changed: true, state: audienceView(this.stageState) } };
  }

  private showDeps(): ShowToolDeps {
    return {
      deck: this.deck,
      state: this.stageState,
      enabled: this.aiEnabled,
      visuals: [],
      liveCanvas: this.liveCanvas,
      liveSafety: this.liveSafety(),
      apply: (command: Command) => this.applyStageCommand(command),
    };
  }

  private executeStep(step: ScenarioStep): unknown {
    if (step.kind === 'tool') {
      return executeShowTool(step.tool, JSON.stringify(step.arguments ?? {}), this.showDeps());
    }
    if (step.kind === 'stage') {
      return this.applyStageCommand(step.command);
    }
    if (step.kind === 'patch') {
      const scope = { ...this.liveCanvas.scope(), ...(step.scope ?? {}) };
      const patch: CanvasPatch = {
        productionId: scope.productionId,
        productionRevision: scope.productionRevision,
        activationEpoch: scope.activationEpoch,
        sessionGeneration: scope.sessionGeneration,
        baseRevision: step.baseRevision,
        requestId: step.requestId,
        ops: step.ops as CanvasPatch['ops'],
      };
      const result = this.liveCanvas.applyPatch(patch, this.liveSafety());
      return { ...result, result };
    }
    if (step.kind === 'director') {
      const safety = this.liveSafety();
      this.liveCanvas.syncSafety(safety);
      if (step.action === 'authoring') {
        this.liveCanvas.setAuthoring(step.enabled === true);
        return { ok: true, result: directorSummary(this.liveCanvas) };
      }
      if (step.action === 'direct') {
        this.liveCanvas.setDirectMode(step.enabled === true);
        return { ok: true, result: directorSummary(this.liveCanvas) };
      }
      if (step.action === 'working-draft-inspection') {
        this.liveCanvas.setWorkingDraftInspection(step.enabled === true);
        return { ok: true, result: directorSummary(this.liveCanvas) };
      }
      if (step.action === 'intent') {
        this.liveCanvas.setIntent(step.value ?? '');
        return { ok: true, result: directorSummary(this.liveCanvas) };
      }
      if (step.action === 'approve') {
        const result = this.liveCanvas.approve(step.revision ?? -1, safety);
        return { ...result, result };
      }
      if (step.action === 'reject') {
        const result = this.liveCanvas.reject();
        return { ok: true, result };
      }
      if (step.action === 'clear') {
        const result = this.liveCanvas.clear();
        return { ok: true, result };
      }
      if (step.action === 'pending-undo') {
        const result = this.liveCanvas.undoPending(safety);
        return { ...result, result };
      }
      const result = this.liveCanvas.undo(safety);
      return { ...result, result };
    }
    this.liveCanvas.setSessionGeneration(step.generation);
    const briefing = buildRehydrationBriefing({
      mode: 'public',
      checkpoint: null,
      plan: null,
      liveCanvas: this.liveCanvas.briefing(),
      budgetChars: 1600,
    });
    const director = this.liveCanvas.directorState();
    return {
      ok: true,
      result: {
        generation: this.liveCanvas.scope().sessionGeneration,
        approvedRevision: director.approvedRevision,
        pendingRevision: director.pendingRevision,
        briefing: briefing.text,
        sections: briefing.sections,
      },
    };
  }

  snapshot(): StateSnapshot {
    return snapshot(this.stageState, this.liveCanvas);
  }

  currentDocuments(): { approved: VisualDocument | null; pending: VisualDocument | null } {
    const director = this.liveCanvas.directorState();
    return {
      approved: director.approved ? cloneJson(director.approved) : null,
      pending: director.pending ? cloneJson(director.pending) : null,
    };
  }

  directorSummary(): Record<string, unknown> {
    return directorSummary(this.liveCanvas);
  }

  scope(): LiveScope {
    return this.liveCanvas.scope();
  }

  publicationTrace(): ScenarioResult['publications'] {
    return cloneJson(this.publications);
  }

  audienceState(): {
    document: VisualDocument | null;
    approvedRevision: number;
    stageCanvasId: string | null;
    canvasVisible: boolean;
    stageRevision: number;
    publications: ScenarioResult['publications'];
  } {
    const publicState = this.liveCanvas.publicState();
    const canvas = audienceCanvas(this.stageState.canvas, { stopped: this.stageState.stopped, mode: this.stageState.mode });
    return {
      document: publicState.document ? cloneJson(publicState.document) : null,
      approvedRevision: publicState.revision,
      stageCanvasId: this.stageState.canvas?.documentId ?? null,
      canvasVisible: canvas?.visible ?? false,
      stageRevision: this.stageState.revision,
      publications: this.publicationTrace(),
    };
  }

  perform(step: ScenarioStep): ActionOutcome {
    this.actionLog.push(cloneJson(step));
    const before = this.snapshot();
    const raw = this.executeStep(step);
    const actual = normalizeActual(raw);
    const after = this.snapshot();
    return { kind: step.kind, action: actionLabel(step), actual, before, after };
  }

  toolDeps(): ShowToolDeps {
    return this.showDeps();
  }

  /**
   * Execute a tool call through an injected dispatcher (the shared registry)
   * while keeping the replay action log consistent with scenario execution.
   */
  restoreSnapshot(document: VisualDocument): ActionOutcome {
    const before = this.snapshot();
    const raw = this.liveCanvas.proposeDocument(document, this.liveSafety());
    const actual = normalizeActual(raw);
    const after = this.snapshot();
    return { kind: 'director', action: 'restore saved drawing into pending preview', actual, before, after };
  }

  performTool(tool: string, args: Record<string, unknown>, executor: (deps: ShowToolDeps) => unknown): ActionOutcome {
    const step: ToolStep = { kind: 'tool', tool, arguments: cloneJson(args) };
    this.actionLog.push(cloneJson(step));
    const before = this.snapshot();
    const raw = executor(this.showDeps());
    const actual = normalizeActual(raw);
    const after = this.snapshot();
    return { kind: 'tool', action: actionLabel(step), actual, before, after };
  }

  executeScenarioStep(step: ScenarioStep, stepNumber: number): StepResult {
    const outcome = this.perform(step);
    const reasons = evaluateExpectation(step.expect, outcome.actual, outcome.after);
    return {
      step: stepNumber,
      kind: outcome.kind,
      action: outcome.action,
      expected: step.expect ?? { ok: true },
      actual: outcome.actual,
      passed: reasons.length === 0,
      failureReasons: reasons,
      before: outcome.before,
      after: outcome.after,
    };
  }

  dryRunStep(step: ScenarioStep): ActionOutcome {
    return this.simulateStep(step).outcome;
  }

  simulateStep(step: ScenarioStep): {
    outcome: ActionOutcome;
    documents: { approved: VisualDocument | null; pending: VisualDocument | null };
    snapshot: StateSnapshot;
  } {
    const clone = new CanvasPlaygroundSession(this.scenario);
    for (const applied of this.actionLog) clone.perform(applied);
    const outcome = clone.perform(step);
    return {
      outcome,
      documents: clone.currentDocuments(),
      snapshot: clone.snapshot(),
    };
  }
}

export function executeScenario(scenario: PlaygroundScenario): ScenarioExecution {
  const session = new CanvasPlaygroundSession(scenario);
  const steps: StepResult[] = [];
  const allFindings: ScenarioResult['findings'] = [];
  for (const [index, step] of scenario.steps.entries()) {
    const stepResult = session.executeScenarioStep(step, index + 1);
    steps.push(stepResult);
    for (const finding of stepResult.actual.findings) {
      allFindings.push({ step: index + 1, code: finding.code, message: finding.message });
    }
  }

  const { approved: approvedDocument, pending: pendingDocument } = session.currentDocuments();
  const documents = [approvedDocument, pendingDocument].filter((entry): entry is VisualDocument => entry !== null);
  const illustrative = scenario.illustrative === true || documents.some((document) => document.components.some((component) => component.illustrative === true));
  const previews: ScenarioPreviews = {};
  if (approvedDocument) {
    previews.approved = {
      animated: `scenarios/${scenario.id}/approved.animated.svg`,
      reducedMotion: `scenarios/${scenario.id}/approved.reduced-motion.svg`,
    };
  }
  if (pendingDocument) {
    previews.pending = {
      animated: `scenarios/${scenario.id}/pending.animated.svg`,
      reducedMotion: `scenarios/${scenario.id}/pending.reduced-motion.svg`,
    };
  }
  const passedSteps = steps.filter((step) => step.passed).length;
  const result: ScenarioResult = {
    schemaVersion: PLAYGROUND_SCHEMA_VERSION,
    id: scenario.id,
    title: scenario.title,
    description: scenario.description,
    illustrative,
    ...(scenario.disclaimer ? { disclaimer: scenario.disclaimer } : {}),
    status: passedSteps === steps.length ? 'passed' : 'failed',
    stepCount: steps.length,
    passedSteps,
    failedSteps: steps.length - passedSteps,
    steps,
    findings: allFindings,
    final: session.snapshot(),
    previews,
    publications: session.publicationTrace(),
  };
  return { result, approvedDocument, pendingDocument };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderGallery(aggregate: AggregateResult): string {
  const rows = aggregate.scenarios.map((scenario) => {
    const statusClass = scenario.status === 'passed' ? 'pass' : 'fail';
    const previewBlocks: string[] = [];
    if (scenario.previews.approved) {
      previewBlocks.push(
        `<figure><img src="${escapeHtml(scenario.previews.approved.animated)}" alt="${escapeHtml(`${scenario.title} approved animated preview`)}" loading="lazy"><figcaption>Approved - animated SVG</figcaption></figure>`,
        `<figure><img src="${escapeHtml(scenario.previews.approved.reducedMotion)}" alt="${escapeHtml(`${scenario.title} approved reduced-motion preview`)}" loading="lazy"><figcaption>Approved - reduced motion</figcaption></figure>`,
      );
    }
    if (scenario.previews.pending) {
      previewBlocks.push(
        `<figure><img src="${escapeHtml(scenario.previews.pending.animated)}" alt="${escapeHtml(`${scenario.title} pending director-only preview`)}" loading="lazy"><figcaption>Pending - director-only, not published</figcaption></figure>`,
        `<figure><img src="${escapeHtml(scenario.previews.pending.reducedMotion)}" alt="${escapeHtml(`${scenario.title} pending reduced-motion preview`)}" loading="lazy"><figcaption>Pending - reduced motion</figcaption></figure>`,
      );
    }
    const findings = scenario.findings.length === 0
      ? '<p class="muted">No findings.</p>'
      : `<ul class="findings">${scenario.findings.map((finding) => `<li><code>${escapeHtml(finding.code)}</code> (step ${finding.step}): ${escapeHtml(finding.message)}</li>`).join('')}</ul>`;
    const stepItems = scenario.steps.map((step) => `<li class="${step.passed ? 'pass' : 'fail'}"><strong>${escapeHtml(step.action)}</strong> - ${step.passed ? 'passed' : `failed: ${escapeHtml(step.failureReasons.join('; '))}`}</li>`).join('');
    const previewHtml = previewBlocks.length > 0 ? `<div class="previews">${previewBlocks.join('')}</div>` : '<p class="muted">No approved or pending preview.</p>';
    const links = [
      `<a href="${escapeHtml(`scenarios/${scenario.id}/result.json`)}">Scenario result JSON</a>`,
      ...(scenario.previews.approved ? [`<a href="${escapeHtml(scenario.previews.approved.animated)}">Approved animated SVG</a>`, `<a href="${escapeHtml(scenario.previews.approved.reducedMotion)}">Approved reduced-motion SVG</a>`] : []),
      ...(scenario.previews.pending ? [`<a href="${escapeHtml(scenario.previews.pending.animated)}">Pending animated SVG</a>`, `<a href="${escapeHtml(scenario.previews.pending.reducedMotion)}">Pending reduced-motion SVG</a>`] : []),
    ].join(' | ');
    return `<section class="scenario" id="${escapeHtml(scenario.id)}">
<h2>${escapeHtml(scenario.id)} - ${escapeHtml(scenario.title)} <span class="badge ${statusClass}">${scenario.status.toUpperCase()}</span></h2>
<p>${escapeHtml(scenario.description)}</p>
${scenario.disclaimer ? `<p class="disclaimer">${escapeHtml(scenario.disclaimer)}</p>` : ''}
<p class="meta">Steps: ${scenario.passedSteps}/${scenario.stepCount} passed | Final approved r${scenario.final.approvedRevision}, pending ${scenario.final.pendingRevision ?? 'none'} | Stage r${scenario.final.stageRevision}, mode ${escapeHtml(scenario.final.stageMode)}, stopped ${scenario.final.stageStopped} | Illustrative: ${scenario.illustrative}</p>
${previewHtml}
<details><summary>Steps and revisions</summary><ol>${stepItems}</ol></details>
<details><summary>Validation findings</summary>${findings}</details>
<p class="links">${links}</p>
</section>`;
  });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>StageMind Canvas Playground</title>
<style>
:root { color-scheme: dark; --bg: #0b0d12; --panel: #141923; --line: #2b3445; --text: #f4f4f6; --muted: #9aa0ab; --accent: #5b8cff; --ok: #2f9e44; --bad: #e5484d; }
* { box-sizing: border-box; }
body { margin: 0; padding: 2rem; background: var(--bg); color: var(--text); font-family: system-ui, sans-serif; line-height: 1.5; }
main { max-width: 1200px; margin: 0 auto; }
header, footer { max-width: 1200px; margin: 0 auto 2rem; }
h1 { margin: 0 0 .5rem; }
.scenario { background: var(--panel); border: 1px solid var(--line); border-radius: .75rem; padding: 1.25rem; margin: 1.25rem 0; }
h2 { margin-top: 0; font-size: 1.15rem; }
.badge { display: inline-block; border-radius: 999px; padding: .15rem .55rem; font-size: .75rem; vertical-align: middle; }
.badge.pass { background: var(--ok); color: white; }
.badge.fail { background: var(--bad); color: white; }
.previews { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 1rem; margin: 1rem 0; }
figure { margin: 0; padding: .75rem; background: var(--bg); border: 1px solid var(--line); border-radius: .5rem; }
figure img { display: block; width: 100%; height: auto; background: #11151d; }
figcaption { margin-top: .5rem; color: var(--muted); font-size: .85rem; }
.muted { color: var(--muted); }
.disclaimer { border-left: 3px solid var(--accent); padding-left: .75rem; color: var(--muted); }
.meta { color: var(--muted); font-size: .9rem; }
.findings { color: var(--bad); }
.links { font-size: .9rem; }
a { color: var(--accent); }
code { color: var(--text); }
</style>
</head>
<body>
<header>
<h1>StageMind Canvas Playground</h1>
<p>Offline deterministic drawing scenarios generated through the production live-canvas controller, show tools, stage reducers and SVG renderer. <strong>Status: ${escapeHtml(aggregate.status.toUpperCase())}</strong> (${aggregate.passed}/${aggregate.scenarioCount} scenarios passed).</p>
<p class="muted">All live sketches are illustrative, not measured data. Pending previews are director-only fixtures and are not published to the audience stage.</p>
</header>
<main>
${rows.join('\n')}
</main>
<footer class="muted">Generated by scripts/canvas-playground.ts. No server, network, microphone, credentials or paid provider calls are required.</footer>
</body>
</html>
`;
}

function renderSummary(aggregate: AggregateResult): string {
  const lines: string[] = [
    'StageMind Canvas Playground (offline)',
    `Status: ${aggregate.status.toUpperCase()}`,
    `Scenarios: ${aggregate.scenarioCount} total, ${aggregate.passed} passed, ${aggregate.failed} failed`,
    '',
  ];
  for (const scenario of aggregate.scenarios) {
    lines.push(`[${scenario.status.toUpperCase()}] ${scenario.id} - ${scenario.title}`);
    lines.push(`  steps: ${scenario.passedSteps} passed, ${scenario.failedSteps} failed`);
    lines.push(`  final: approved r${scenario.final.approvedRevision}, pending ${scenario.final.pendingRevision ?? 'none'}, stage r${scenario.final.stageRevision}, mode ${scenario.final.stageMode}, stopped ${scenario.final.stageStopped}`);
    const previews = [
      ...(scenario.previews.approved ? [`approved animated=${scenario.previews.approved.animated}`, `approved reduced=${scenario.previews.approved.reducedMotion}`] : []),
      ...(scenario.previews.pending ? [`pending animated=${scenario.previews.pending.animated}`, `pending reduced=${scenario.previews.pending.reducedMotion}`] : []),
    ];
    lines.push(`  previews: ${previews.length > 0 ? previews.join('; ') : 'none'}`);
    const codes = [...new Set(scenario.findings.map((finding) => finding.code))];
    lines.push(`  findings: ${codes.length > 0 ? codes.join(', ') : 'none'}`);
    for (const step of scenario.steps) {
      if (!step.passed) lines.push(`  FAIL step ${step.step} (${step.action}): ${step.failureReasons.join('; ')}`);
    }
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

function assertSvgDocument(svg: string, label: string): void {
  if (!svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')) throw new Error(`${label} did not render as an SVG document`);
  if (!svg.includes('class="visual-scene"')) throw new Error(`${label} is missing the visual-scene class`);
}

export async function writePlaygroundOutput(executions: ScenarioExecution[], outDir: string): Promise<PlaygroundOutputPaths> {
  await mkdir(outDir, { recursive: true });
  await rm(join(outDir, 'scenarios'), { recursive: true, force: true });
  await mkdir(join(outDir, 'scenarios'), { recursive: true });

  for (const execution of executions) {
    const { result, approvedDocument, pendingDocument } = execution;
    const scenarioDir = join(outDir, 'scenarios', result.id);
    await mkdir(scenarioDir, { recursive: true });
    const writePreviews = async (prefix: 'approved' | 'pending', document: VisualDocument | null) => {
      if (!document) return;
      const checked = validateVisual(document);
      if (!checked.ok) throw new Error(`${result.id} ${prefix} document failed validation: ${checked.findings.map((finding) => finding.code).join(', ')}`);
      const animated = renderVisual(checked.document, { reducedMotion: false });
      const reduced = renderVisual(checked.document, { reducedMotion: true });
      assertSvgDocument(animated, `${result.id} ${prefix} animated`);
      assertSvgDocument(reduced, `${result.id} ${prefix} reduced-motion`);
      await writeFile(join(scenarioDir, `${prefix}.animated.svg`), `${animated}\n`, 'utf8');
      await writeFile(join(scenarioDir, `${prefix}.reduced-motion.svg`), `${reduced}\n`, 'utf8');
    };
    await writePreviews('approved', approvedDocument);
    await writePreviews('pending', pendingDocument);
    await writeFile(join(scenarioDir, 'result.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  }

  const scenarios = executions.map((execution) => execution.result);
  const passed = scenarios.filter((scenario) => scenario.status === 'passed').length;
  const aggregate: AggregateResult = {
    schemaVersion: PLAYGROUND_SCHEMA_VERSION,
    status: passed === scenarios.length ? 'passed' : 'failed',
    scenarioCount: scenarios.length,
    passed,
    failed: scenarios.length - passed,
    scenarios,
  };
  await writeFile(join(outDir, 'results.json'), `${JSON.stringify(aggregate, null, 2)}\n`, 'utf8');
  await writeFile(join(outDir, 'summary.txt'), renderSummary(aggregate), 'utf8');
  await writeFile(join(outDir, 'index.html'), renderGallery(aggregate), 'utf8');
  return {
    outDir,
    galleryPath: join(outDir, 'index.html'),
    summaryPath: join(outDir, 'summary.txt'),
    resultsPath: join(outDir, 'results.json'),
  };
}

export async function runPlayground(scenarios: PlaygroundScenario[], options: { outDir?: string } = {}): Promise<PlaygroundRun> {
  const executions: ScenarioExecution[] = [];
  for (const scenario of scenarios) {
    try {
      executions.push(executeScenario(scenario));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const emptySnapshot: StateSnapshot = {
        stageRevision: 0,
        stageMode: 'slides',
        stageStopped: false,
        stageMuted: false,
        stageCanvasId: null,
        canvasVisible: false,
        approvedRevision: 0,
        pendingRevision: null,
        approvedSummary: 'none',
        pendingSummary: 'none',
        approvedElementIds: [],
        pendingElementIds: [],
        directMode: false,
        authoring: false,
        workingDraftInspection: false,
        pendingHistoryLength: 0,
        scope: { productionId: 'playground', productionRevision: 1, activationEpoch: 1, sessionGeneration: 1 },
        intent: '',
      };
      executions.push({
        approvedDocument: null,
        pendingDocument: null,
        result: {
          schemaVersion: PLAYGROUND_SCHEMA_VERSION,
          id: scenario.id,
          title: scenario.title,
          description: scenario.description,
          illustrative: scenario.illustrative === true,
          ...(scenario.disclaimer ? { disclaimer: scenario.disclaimer } : {}),
          status: 'failed',
          stepCount: scenario.steps.length,
          passedSteps: 0,
          failedSteps: scenario.steps.length,
          steps: [],
          findings: [{ step: 0, code: 'scenario.execution_error', message }],
          final: emptySnapshot,
          previews: {},
          publications: [],
        },
      });
    }
  }
  const outDir = resolve(options.outDir ?? DEFAULT_PLAYGROUND_OUT_DIR);
  const output = await writePlaygroundOutput(executions, outDir);
  const scenarioResults = executions.map((execution) => execution.result);
  const passed = scenarioResults.filter((scenario) => scenario.status === 'passed').length;
  const aggregate: AggregateResult = {
    schemaVersion: PLAYGROUND_SCHEMA_VERSION,
    status: passed === scenarioResults.length ? 'passed' : 'failed',
    scenarioCount: scenarioResults.length,
    passed,
    failed: scenarioResults.length - passed,
    scenarios: scenarioResults,
  };
  return { aggregate, output, executions };
}

function parseArgs(argv: string[]): { ok: true; inputPath?: string; outDir?: string; help: boolean } | { ok: false; error: string } {
  let inputPath: string | undefined;
  let outDir: string | undefined;
  let help = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--input') {
      const value = argv[index + 1];
      if (!value) return { ok: false, error: '--input requires a path' };
      inputPath = resolve(value);
      index += 1;
    } else if (arg === '--out') {
      const value = argv[index + 1];
      if (!value) return { ok: false, error: '--out requires a directory path' };
      outDir = resolve(value);
      index += 1;
    } else {
      return { ok: false, error: `unknown argument: ${arg}` };
    }
  }
  return { ok: true, inputPath, outDir, help };
}

function usage(): string {
  return [
    'Usage: node scripts/canvas-playground.ts [--input <scenario.json>] [--out <directory>]',
    '',
    'Runs the deterministic offline canvas playground and writes SVG previews,',
    'scenario result JSON, summary.txt and an offline index.html gallery.',
    '',
    'Options:',
    '  --input <path>  Run one scenario or an array of scenarios from validated JSON',
    '  --out <dir>     Output directory (default: .stagemind/canvas-playground)',
    '  --help          Show this help',
  ].join('\n');
}

export async function loadScenarioFile(path: string): Promise<{ ok: true; scenarios: PlaygroundScenario[] } | { ok: false; findings: ValidationFinding[] }> {
  const rawText = await readFile(path, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText) as unknown;
  } catch {
    return { ok: false, findings: [{ code: 'scenario.invalid_json', path: '$', message: 'scenario file is not valid JSON' }] };
  }
  const inputs = Array.isArray(parsed) ? parsed : [parsed];
  if (inputs.length === 0) return { ok: false, findings: [{ code: 'scenario.empty', path: '$', message: 'scenario file contains no scenarios' }] };
  const scenarios: PlaygroundScenario[] = [];
  const findings: ValidationFinding[] = [];
  for (const [index, input] of inputs.entries()) {
    const result = validateScenario(input);
    if (!result.ok) {
      for (const finding of result.findings) findings.push({ ...finding, path: `scenarios[${index}].${finding.path}` });
    } else {
      scenarios.push(result.scenario);
    }
  }
  if (findings.length > 0) return { ok: false, findings };
  return { ok: true, scenarios };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const args = parseArgs(argv);
  if (!args.ok) {
    console.error(`canvas-playground: ${args.error}`);
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  if (args.help) {
    console.log(usage());
    return;
  }
  let scenarios: PlaygroundScenario[];
  if (args.inputPath) {
    const loaded = await loadScenarioFile(args.inputPath);
    if (!loaded.ok) {
      console.error('canvas-playground: scenario input refused.');
      for (const finding of loaded.findings) console.error(`  - ${finding.code} at ${finding.path}: ${finding.message}`);
      process.exitCode = 1;
      return;
    }
    scenarios = loaded.scenarios;
  } else {
    scenarios = builtInScenarios();
  }
  const run = await runPlayground(scenarios, { ...(args.outDir ? { outDir: args.outDir } : {}) });
  console.log(`StageMind Canvas Playground: ${run.aggregate.status.toUpperCase()} (${run.aggregate.passed}/${run.aggregate.scenarioCount} passed)`);
  console.log(`Gallery: ${run.output.galleryPath}`);
  console.log(`Summary: ${run.output.summaryPath}`);
  if (run.aggregate.status !== 'passed') {
    for (const scenario of run.aggregate.scenarios) {
      if (scenario.status === 'passed') continue;
      console.error(`FAIL ${scenario.id}: ${scenario.failedSteps} failed step(s)`);
      for (const step of scenario.steps) {
        if (!step.passed) console.error(`  step ${step.step} (${step.action}): ${step.failureReasons.join('; ')}`);
      }
    }
    process.exitCode = 1;
  }
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error) => {
    console.error(`canvas-playground: unexpected failure: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
