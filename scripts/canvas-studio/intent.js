import { evaluateSpatialExpectations } from './spatial.js';

export const VISUAL_INTENT_SCHEMA_VERSION = 1;
export const VISUAL_INTENT_TYPE = 'stagemind.canvas.visual-intent';
export const VISUAL_INTENT_EVALUATION_SCHEMA_VERSION = 1;
export const VISUAL_INTENT_EVALUATION_TYPE = 'stagemind.canvas.visual-intent-evaluation';

const ID_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,95}$/;
const ELEMENT_KINDS = new Set(['rect', 'circle', 'ellipse', 'line', 'polyline', 'path', 'text', 'group']);
const MOTION_TYPES = new Set([
  'orbit', 'elliptical-orbit', 'path-follow', 'rotate', 'rotation', 'scale', 'centred-scale',
  'centered-scale', 'translate', 'translation', 'pulse', 'opacity',
]);
const ANIMATION_PROPERTIES = new Set([
  'pivot', 'repeatCount', 'orbit', 'pathFollow', 'opacityFrom', 'opacityTo',
  'translateXFrom', 'translateXTo', 'translateYFrom', 'translateYTo',
  'rotateFrom', 'rotateTo', 'scaleFrom', 'scaleTo', 'durationMs', 'delayMs',
]);
const RELATIONSHIP_TYPES = new Set(['proximity', 'path-proximity', 'containment', 'relative-position']);
const OPERATIONS = new Set(['add', 'update', 'remove', 'reorder']);

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function round(value, digits = 3) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  const result = Math.round(value * factor) / factor;
  return Object.is(result, -0) ? 0 : result;
}

function hexHash(text) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function visualIntentFingerprint(contract) {
  return hexHash(JSON.stringify(contract));
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function copyJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function validateRequirementId(raw, fallback, findings, path) {
  if (raw === undefined) return fallback;
  if (typeof raw !== 'string' || !ID_PATTERN.test(raw)) {
    findings.push({ code: 'intent.invalid_id', path, message: 'requirement id must match the bounded id pattern' });
    return null;
  }
  return raw;
}

function validateOptionalPoint(raw, findings, path) {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw) || !Number.isFinite(raw.x) || !Number.isFinite(raw.y)) {
    findings.push({ code: 'intent.invalid_contract', path, message: 'point must have finite x and y' });
    return undefined;
  }
  return { x: raw.x, y: raw.y };
}

export function validateVisualIntent(input) {
  const findings = [];
  if (!isPlainObject(input)) {
    return { ok: false, findings: [{ code: 'intent.malformed', path: '$', message: 'visual intent contract must be a JSON object' }] };
  }
  if (input.schemaVersion !== VISUAL_INTENT_SCHEMA_VERSION) {
    findings.push({ code: 'intent.invalid_version', path: 'schemaVersion', message: `schemaVersion must be ${VISUAL_INTENT_SCHEMA_VERSION}` });
  }
  const id = typeof input.id === 'string' && ID_PATTERN.test(input.id) ? input.id : null;
  if (!id) findings.push({ code: 'intent.invalid_id', path: 'id', message: 'id must match the bounded id pattern' });
  const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 160) : null;
  if (!title) findings.push({ code: 'intent.invalid_title', path: 'title', message: 'title must be a non-empty string' });
  const allowedTop = new Set([
    'schemaVersion', 'id', 'title', 'description', 'disclaimer', 'illustrative',
    'requiredElements', 'requiredLabels', 'requiredRelationships', 'requiredMotion',
    'requiredAnimationProperties', 'traversal', 'associations', 'allowedModifications',
    'optionalElements', 'immutableConstraints',
  ]);
  for (const key of Object.keys(input)) {
    if (!allowedTop.has(key)) findings.push({ code: 'intent.unknown_key', path: key, message: `unknown contract key "${key}"` });
  }
  const arrayField = (key) => {
    if (input[key] === undefined) return [];
    if (!Array.isArray(input[key]) || input[key].length > 200) {
      findings.push({ code: 'intent.invalid_contract', path: key, message: `${key} must be an array of at most 200 entries` });
      return [];
    }
    return input[key];
  };
  const contract = {
    schemaVersion: VISUAL_INTENT_SCHEMA_VERSION,
    id: id ?? 'invalid',
    title: title ?? 'Invalid contract',
  };
  if (typeof input.description === 'string') contract.description = input.description.slice(0, 1200);
  if (typeof input.disclaimer === 'string') contract.disclaimer = input.disclaimer.slice(0, 600);
  if (typeof input.illustrative === 'boolean') contract.illustrative = input.illustrative;

  const requirementIds = new Set();
  const registerId = (value, fallback, path) => {
    const normalized = validateRequirementId(value, fallback, findings, path);
    if (!normalized) return null;
    if (requirementIds.has(normalized)) {
      findings.push({ code: 'intent.duplicate_id', path, message: `requirement id "${normalized}" is duplicated` });
      return null;
    }
    requirementIds.add(normalized);
    return normalized;
  };

  const requiredElements = [];
  for (const [index, raw] of arrayField('requiredElements').entries()) {
    const path = `requiredElements[${index}]`;
    if (!isPlainObject(raw) || typeof raw.id !== 'string' || !ID_PATTERN.test(raw.id)) {
      findings.push({ code: 'intent.invalid_contract', path, message: 'required element needs an element id' });
      continue;
    }
    if (raw.kind !== undefined && !ELEMENT_KINDS.has(raw.kind)) {
      findings.push({ code: 'intent.invalid_contract', path: `${path}.kind`, message: 'required element kind is not an allowlisted sketch kind' });
      continue;
    }
    const requirementId = registerId(raw.requirementId, `element:${raw.id}`, `${path}.requirementId`);
    if (!requirementId) continue;
    requiredElements.push({
      requirementId,
      id: raw.id,
      ...(raw.kind ? { kind: raw.kind } : {}),
      immutable: raw.immutable !== false,
      ...(typeof raw.title === 'string' ? { title: raw.title.slice(0, 160) } : {}),
    });
  }

  const requiredLabels = [];
  for (const [index, raw] of arrayField('requiredLabels').entries()) {
    const path = `requiredLabels[${index}]`;
    if (!isPlainObject(raw) || typeof raw.elementId !== 'string' || !ID_PATTERN.test(raw.elementId)) {
      findings.push({ code: 'intent.invalid_contract', path, message: 'required label needs an elementId' });
      continue;
    }
    if (typeof raw.text !== 'string' || raw.text.length === 0 || raw.text.length > 400) {
      findings.push({ code: 'intent.invalid_contract', path: `${path}.text`, message: 'required label needs a bounded text string' });
      continue;
    }
    if (raw.match !== undefined && raw.match !== 'exact' && raw.match !== 'contains') {
      findings.push({ code: 'intent.invalid_contract', path: `${path}.match`, message: 'label match must be exact or contains' });
      continue;
    }
    const requirementId = registerId(raw.requirementId ?? raw.id, `label:${raw.elementId}`, `${path}.id`);
    if (!requirementId) continue;
    requiredLabels.push({
      requirementId,
      elementId: raw.elementId,
      text: raw.text,
      match: raw.match ?? 'exact',
      immutable: raw.immutable !== false,
    });
  }

  const requiredRelationships = [];
  for (const [index, raw] of arrayField('requiredRelationships').entries()) {
    const path = `requiredRelationships[${index}]`;
    if (!isPlainObject(raw) || !RELATIONSHIP_TYPES.has(raw.type)) {
      findings.push({ code: 'intent.invalid_contract', path, message: `relationship type must be one of ${[...RELATIONSHIP_TYPES].join(', ')}` });
      continue;
    }
    if (typeof raw.sourceId !== 'string' || !ID_PATTERN.test(raw.sourceId)) {
      findings.push({ code: 'intent.invalid_contract', path: `${path}.sourceId`, message: 'relationship needs sourceId' });
      continue;
    }
    if (raw.targetId !== undefined && (typeof raw.targetId !== 'string' || !ID_PATTERN.test(raw.targetId))) {
      findings.push({ code: 'intent.invalid_contract', path: `${path}.targetId`, message: 'targetId must be a bounded element id' });
      continue;
    }
    if (raw.pathElementId !== undefined && (typeof raw.pathElementId !== 'string' || !ID_PATTERN.test(raw.pathElementId))) {
      findings.push({ code: 'intent.invalid_contract', path: `${path}.pathElementId`, message: 'pathElementId must be a bounded element id' });
      continue;
    }
    const requirementId = registerId(raw.requirementId ?? raw.id, `relationship:${raw.sourceId}:${raw.type}:${index + 1}`, `${path}.id`);
    if (!requirementId) continue;
    for (const numericKey of ['maxBBoxGap', 'maxCentreDistance', 'tolerance', 'minClearance']) {
      if (raw[numericKey] !== undefined && !(Number.isFinite(raw[numericKey]) && raw[numericKey] >= 0)) {
        findings.push({ code: 'intent.invalid_contract', path: `${path}.${numericKey}`, message: `${numericKey} must be a non-negative finite number` });
      }
    }
    requiredRelationships.push({
      requirementId,
      type: raw.type,
      sourceId: raw.sourceId,
      ...(raw.targetId ? { targetId: raw.targetId } : {}),
      ...(raw.pathElementId ? { pathElementId: raw.pathElementId } : {}),
      ...(Number.isFinite(raw.maxBBoxGap) ? { maxBBoxGap: raw.maxBBoxGap } : {}),
      ...(Number.isFinite(raw.maxCentreDistance) ? { maxCentreDistance: raw.maxCentreDistance } : {}),
      ...(Number.isFinite(raw.tolerance) ? { tolerance: raw.tolerance } : {}),
      ...(Number.isFinite(raw.minClearance) ? { minClearance: raw.minClearance } : {}),
      ...(typeof raw.relation === 'string' ? { relation: raw.relation } : {}),
      ...(raw.axis === 'x' || raw.axis === 'y' ? { axis: raw.axis } : {}),
      immutable: raw.immutable !== false,
    });
  }

  const requiredMotion = [];
  for (const [index, raw] of arrayField('requiredMotion').entries()) {
    const path = `requiredMotion[${index}]`;
    if (!isPlainObject(raw) || typeof raw.elementId !== 'string' || !ID_PATTERN.test(raw.elementId)) {
      findings.push({ code: 'intent.invalid_contract', path, message: 'required motion needs elementId' });
      continue;
    }
    if (!MOTION_TYPES.has(raw.motionType)) {
      findings.push({ code: 'intent.invalid_contract', path: `${path}.motionType`, message: `motionType must be one of ${[...MOTION_TYPES].join(', ')}` });
      continue;
    }
    const requirementId = registerId(raw.requirementId ?? raw.id, `motion:${raw.elementId}:${raw.motionType}`, `${path}.id`);
    if (!requirementId) continue;
    if (raw.minDisplacement !== undefined && !(Number.isFinite(raw.minDisplacement) && raw.minDisplacement >= 0)) {
      findings.push({ code: 'intent.invalid_contract', path: `${path}.minDisplacement`, message: 'minDisplacement must be a non-negative finite number' });
    }
    requiredMotion.push({
      requirementId,
      elementId: raw.elementId,
      motionType: raw.motionType,
      ...(Number.isFinite(raw.minDisplacement) ? { minDisplacement: raw.minDisplacement } : {}),
      ...(Number.isFinite(raw.tolerance) ? { tolerance: raw.tolerance } : {}),
      immutable: raw.immutable !== false,
    });
  }

  const requiredAnimationProperties = [];
  for (const [index, raw] of arrayField('requiredAnimationProperties').entries()) {
    const path = `requiredAnimationProperties[${index}]`;
    if (!isPlainObject(raw) || typeof raw.elementId !== 'string' || !ID_PATTERN.test(raw.elementId)) {
      findings.push({ code: 'intent.invalid_contract', path, message: 'required animation property needs elementId' });
      continue;
    }
    if (!ANIMATION_PROPERTIES.has(raw.property)) {
      findings.push({ code: 'intent.invalid_contract', path: `${path}.property`, message: `property must be one of ${[...ANIMATION_PROPERTIES].join(', ')}` });
      continue;
    }
    const requirementId = registerId(raw.requirementId ?? raw.id, `animation:${raw.elementId}:${raw.property}`, `${path}.id`);
    if (!requirementId) continue;
    requiredAnimationProperties.push({
      requirementId,
      elementId: raw.elementId,
      property: raw.property,
      ...(raw.equals !== undefined ? { equals: raw.equals } : {}),
      ...(Number.isFinite(raw.min) ? { min: raw.min } : {}),
      ...(Number.isFinite(raw.max) ? { max: raw.max } : {}),
      immutable: raw.immutable !== false,
    });
  }

  const traversal = [];
  for (const [index, raw] of arrayField('traversal').entries()) {
    const path = `traversal[${index}]`;
    if (!isPlainObject(raw) || typeof raw.elementId !== 'string' || typeof raw.pathElementId !== 'string') {
      findings.push({ code: 'intent.invalid_contract', path, message: 'traversal needs elementId and pathElementId' });
      continue;
    }
    const requirementId = registerId(raw.requirementId ?? raw.id, `traversal:${raw.elementId}:${raw.pathElementId}`, `${path}.id`);
    if (!requirementId) continue;
    if (raw.minCoverageFraction !== undefined && !(Number.isFinite(raw.minCoverageFraction) && raw.minCoverageFraction >= 0 && raw.minCoverageFraction <= 1)) {
      findings.push({ code: 'intent.invalid_contract', path: `${path}.minCoverageFraction`, message: 'minCoverageFraction must be between 0 and 1' });
      continue;
    }
    if (raw.traversalMode !== undefined && raw.traversalMode !== 'complete' && raw.traversalMode !== 'partial') {
      findings.push({ code: 'intent.invalid_contract', path: `${path}.traversalMode`, message: 'traversalMode must be complete or partial' });
      continue;
    }
    traversal.push({
      requirementId,
      elementId: raw.elementId,
      pathElementId: raw.pathElementId,
      ...(Number.isFinite(raw.minCoverageFraction) ? { minCoverageFraction: raw.minCoverageFraction } : {}),
      ...(raw.traversalMode ? { traversalMode: raw.traversalMode } : {}),
      ...(raw.expectedDirection ? { expectedDirection: raw.expectedDirection } : {}),
      ...(Number.isFinite(raw.requiredProgress) ? { requiredProgress: raw.requiredProgress } : {}),
      immutable: raw.immutable !== false,
    });
  }

  const associations = [];
  for (const [index, raw] of arrayField('associations').entries()) {
    const path = `associations[${index}]`;
    if (!isPlainObject(raw) || typeof raw.labelId !== 'string' || typeof raw.targetId !== 'string') {
      findings.push({ code: 'intent.invalid_contract', path, message: 'association needs labelId and targetId' });
      continue;
    }
    const requirementId = registerId(raw.requirementId ?? raw.id, `association:${raw.labelId}:${raw.targetId}`, `${path}.id`);
    if (!requirementId) continue;
    if (raw.orientation !== undefined && raw.orientation !== 'upright') {
      findings.push({ code: 'intent.invalid_contract', path: `${path}.orientation`, message: 'association orientation must be upright when specified' });
      continue;
    }
    for (const numericKey of ['maxBBoxGap', 'maxCentreDistance', 'minClearance']) {
      if (raw[numericKey] !== undefined && !(Number.isFinite(raw[numericKey]) && raw[numericKey] >= 0)) {
        findings.push({ code: 'intent.invalid_contract', path: `${path}.${numericKey}`, message: `${numericKey} must be a non-negative finite number` });
      }
    }
    associations.push({
      requirementId,
      labelId: raw.labelId,
      targetId: raw.targetId,
      ...(Number.isFinite(raw.maxBBoxGap) ? { maxBBoxGap: raw.maxBBoxGap } : {}),
      ...(Number.isFinite(raw.maxCentreDistance) ? { maxCentreDistance: raw.maxCentreDistance } : {}),
      ...(Number.isFinite(raw.minClearance) ? { minClearance: raw.minClearance } : {}),
      ...(raw.orientation ? { orientation: raw.orientation } : {}),
      immutable: raw.immutable !== false,
    });
  }

  let allowedModifications;
  if (input.allowedModifications !== undefined) {
    if (!isPlainObject(input.allowedModifications)) {
      findings.push({ code: 'intent.invalid_contract', path: 'allowedModifications', message: 'allowedModifications must be an object' });
    } else {
      const raw = input.allowedModifications;
      for (const key of Object.keys(raw)) {
        if (!['elementIds', 'fields', 'allowAdd', 'allowRemove', 'allowOperations'].includes(key)) {
          findings.push({ code: 'intent.unknown_key', path: `allowedModifications.${key}`, message: `unknown allowedModifications key "${key}"` });
        }
      }
      const stringArray = (key) => {
        if (raw[key] === undefined) return undefined;
        if (!Array.isArray(raw[key]) || raw[key].some((entry) => typeof entry !== 'string' || entry.length === 0)) {
          findings.push({ code: 'intent.invalid_contract', path: `allowedModifications.${key}`, message: `${key} must be an array of non-empty strings` });
          return undefined;
        }
        return [...new Set(raw[key])];
      };
      const elementIds = stringArray('elementIds');
      const fields = stringArray('fields');
      let allowOperations;
      if (raw.allowOperations !== undefined) {
        if (!Array.isArray(raw.allowOperations) || raw.allowOperations.some((entry) => !OPERATIONS.has(entry))) {
          findings.push({ code: 'intent.invalid_contract', path: 'allowedModifications.allowOperations', message: `allowOperations must only contain ${[...OPERATIONS].join(', ')}` });
        } else allowOperations = [...new Set(raw.allowOperations)];
      }
      allowedModifications = {
        ...(elementIds ? { elementIds } : {}),
        ...(fields ? { fields } : {}),
        allowAdd: raw.allowAdd === true,
        allowRemove: raw.allowRemove === true,
        ...(allowOperations ? { allowOperations } : {}),
      };
    }
  } else {
    allowedModifications = { allowAdd: false, allowRemove: false };
  }

  const optionalElements = [];
  for (const [index, raw] of arrayField('optionalElements').entries()) {
    if (typeof raw !== 'string' || !ID_PATTERN.test(raw)) {
      findings.push({ code: 'intent.invalid_contract', path: `optionalElements[${index}]`, message: 'optional element must be a bounded element id' });
      continue;
    }
    if (!optionalElements.includes(raw)) optionalElements.push(raw);
  }

  const immutableConstraints = [];
  for (const [index, raw] of arrayField('immutableConstraints').entries()) {
    const path = `immutableConstraints[${index}]`;
    if (typeof raw === 'string') {
      if (!ID_PATTERN.test(raw)) findings.push({ code: 'intent.invalid_contract', path, message: 'immutable constraint reference must be a requirement id' });
      else immutableConstraints.push(raw);
    } else if (isPlainObject(raw) && typeof raw.type === 'string' && typeof raw.id === 'string' && ID_PATTERN.test(raw.id)) {
      immutableConstraints.push(copyJson(raw));
    } else {
      findings.push({ code: 'intent.invalid_contract', path, message: 'immutable constraint must be a requirement id string or typed expectation object' });
    }
  }
  for (const constraint of immutableConstraints) {
    if (typeof constraint === 'string' && !requirementIds.has(constraint)) {
      findings.push({ code: 'intent.unknown_constraint_reference', path: 'immutableConstraints', message: `immutable constraint "${constraint}" does not match any declared requirement id` });
    }
  }

  contract.requiredElements = requiredElements;
  contract.requiredLabels = requiredLabels;
  contract.requiredRelationships = requiredRelationships;
  contract.requiredMotion = requiredMotion;
  contract.requiredAnimationProperties = requiredAnimationProperties;
  contract.traversal = traversal;
  contract.associations = associations;
  contract.allowedModifications = allowedModifications;
  contract.optionalElements = optionalElements;
  contract.immutableConstraints = immutableConstraints;
  if (findings.length > 0) return { ok: false, findings };
  return { ok: true, contract };
}

export function freezeVisualIntent(input) {
  const cleanInput = isPlainObject(input) ? { ...input } : input;
  if (isPlainObject(cleanInput)) delete cleanInput.fingerprint;
  const validation = validateVisualIntent(cleanInput);
  if (!validation.ok) {
    throw new Error(`visual intent contract is invalid: ${validation.findings.map((finding) => `${finding.code} at ${finding.path}: ${finding.message}`).join('; ')}`);
  }
  const copied = copyJson(validation.contract);
  copied.fingerprint = visualIntentFingerprint(copied);
  return deepFreeze(copied);
}

function collectElements(document) {
  const map = new Map();
  const walk = (elements, ancestors) => {
    for (const element of elements || []) {
      if (!element || typeof element !== 'object' || typeof element.id !== 'string') continue;
      if (!map.has(element.id)) map.set(element.id, { element, ancestors: [...ancestors] });
      if (element.kind === 'group') walk(element.children || [], [...ancestors, element]);
    }
  };
  for (const component of document?.components || []) {
    if (component.kind === 'sketch') walk(component.elements || [], []);
  }
  return map;
}

function animationChain(entry) {
  if (!entry) return [];
  const chain = [];
  if (entry.element.animate) chain.push({ elementId: entry.element.id, animate: entry.element.animate });
  for (let index = entry.ancestors.length - 1; index >= 0; index -= 1) {
    const ancestor = entry.ancestors[index];
    if (ancestor && ancestor.animate) chain.push({ elementId: ancestor.id, animate: ancestor.animate });
  }
  return chain;
}

function findTimelineElement(frame, elementId) {
  return (frame.elements || []).find((entry) => entry.id === elementId) || null;
}

function boxDistance(a, b) {
  const gapX = Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.width, b.x + b.width));
  const gapY = Math.max(0, Math.max(a.y, b.y) - Math.min(a.y + a.height, b.y + b.height));
  return Math.hypot(gapX, gapY);
}

function boxSignedClearance(a, b) {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  if (x2 - x1 > 0.01 && y2 - y1 > 0.01) return -Math.min(x2 - x1, y2 - y1);
  return boxDistance(a, b);
}

function boxContains(outer, inner, tolerance = 0.5) {
  return inner.x >= outer.x - tolerance
    && inner.y >= outer.y - tolerance
    && inner.x + inner.width <= outer.x + outer.width + tolerance
    && inner.y + inner.height <= outer.y + outer.height + tolerance;
}

function jsonEqual(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function makeResult(category, requirementId, status, message, details = {}, immutable = true) {
  return {
    id: requirementId,
    category,
    requirementId,
    status,
    immutable,
    message,
    details,
  };
}

function evaluateTraversal(entry, timelineReport, evaluationOptions) {
  const expectations = [];
  const coverageId = `${entry.requirementId}:coverage`;
  const progressId = `${entry.requirementId}:direction`;
  const mode = entry.traversalMode ?? 'partial';
  expectations.push({
    id: coverageId,
    type: 'element-path-coverage',
    elementId: entry.elementId,
    pathElementId: entry.pathElementId,
    traversalMode: entry.traversalMode ?? (entry.minCoverageFraction !== undefined && entry.minCoverageFraction >= 0.95 ? 'complete' : 'partial'),
    ...(entry.minCoverageFraction !== undefined ? { minCoverageFraction: entry.minCoverageFraction } : {}),
  });
  if (entry.expectedDirection) {
    expectations.push({
      id: progressId,
      type: 'element-path-progress',
      elementId: entry.elementId,
      pathElementId: entry.pathElementId,
      expectedDirection: entry.expectedDirection,
    });
  }
  if (mode === 'complete' || entry.requiredProgress !== undefined) {
    expectations.push({
      id: `${entry.requirementId}:completion`,
      type: 'element-path-completion',
      elementId: entry.elementId,
      pathElementId: entry.pathElementId,
      traversalMode: mode === 'partial' ? 'partial' : 'complete',
      ...(entry.minCoverageFraction !== undefined ? { minCoverageFraction: entry.minCoverageFraction } : {}),
      ...(entry.expectedDirection ? { expectedDirection: entry.expectedDirection } : {}),
      ...(entry.requiredProgress !== undefined ? { requiredProgress: entry.requiredProgress } : {}),
    });
  }
  const report = evaluateSpatialExpectations(timelineReport, expectations, evaluationOptions);
  const failed = report.results.filter((result) => result.status === 'failed');
  const unknown = report.results.filter((result) => result.status === 'unsupported');
  const details = {
    results: report.results.map((result) => ({ id: result.id, type: result.type, status: result.status, message: result.message, details: result.details })),
    coverage: report.results.find((result) => result.id === coverageId)?.details?.coverageFraction ?? null,
    signedProgressDelta: report.results.find((result) => result.id === progressId)?.details?.signedProgressDelta ?? null,
  };
  if (failed.length > 0) return makeResult('traversal', entry.requirementId, 'failed', failed.map((result) => result.message).join('; '), details, entry.immutable);
  if (unknown.length > 0) return makeResult('traversal', entry.requirementId, 'unknown', unknown.map((result) => result.message).join('; '), details, entry.immutable);
  return makeResult('traversal', entry.requirementId, 'passed', 'Traversal coverage and direction satisfy the intent contract.', details, entry.immutable);
}

function distancePointToBox(pointX, pointY, box) {
  const dx = Math.max(box.x - pointX, 0, pointX - (box.x + box.width));
  const dy = Math.max(box.y - pointY, 0, pointY - (box.y + box.height));
  return Math.hypot(dx, dy);
}

function evaluateAssociation(entry, timelineReport, category = 'associations') {
  const frames = timelineReport.frames;
  const pathGeometryByKey = new Map((timelineReport.pathGeometry || []).map((entry) => [entry.key, entry]));
  let maxGap = 0;
  let maxCentre = 0;
  let minClearance = Infinity;
  let worstFrame = null;
  let comparisons = 0;
  let orientationMissing = false;
  const failures = [];
  for (const frame of frames) {
    const label = findTimelineElement(frame, entry.labelId ?? entry.sourceId);
    const target = findTimelineElement(frame, entry.targetId);
    if (!label || !label.document) {
      failures.push(`Label "${entry.labelId ?? entry.sourceId}" is missing at ${frame.timeMs} ms.`);
      continue;
    }
    if (!target || !target.document) {
      failures.push(`Target "${entry.targetId}" is missing at ${frame.timeMs} ms.`);
      continue;
    }
    if (entry.orientation === 'upright') {
      if (!label.orientation) {
        orientationMissing = true;
      } else if (label.orientation.upright !== true) {
        failures.push(`Label "${label.id}" is rotated ${label.orientation.rotationDegrees} degrees at ${frame.timeMs} ms.`);
        worstFrame = frame.timeMs;
      }
    }
    const gap = boxDistance(label.document, target.document);
    const centre = Math.hypot(label.center.x - target.center.x, label.center.y - target.center.y);
    maxGap = Math.max(maxGap, gap);
    maxCentre = Math.max(maxCentre, centre);
    if (entry.maxBBoxGap !== undefined && gap > entry.maxBBoxGap + 0.001) failures.push(`BBox gap ${round(gap)} exceeds ${entry.maxBBoxGap} at ${frame.timeMs} ms.`);
    if (entry.maxCentreDistance !== undefined && centre > entry.maxCentreDistance + 0.001) failures.push(`Centre distance ${round(centre)} exceeds ${entry.maxCentreDistance} at ${frame.timeMs} ms.`);
    if (entry.minClearance !== undefined) {
      const others = frame.elements.filter((other) => (
        other.kind !== 'group'
        && other.id !== label.id
        && other.document
        && other.confidence !== 'unsupported'
        && !(label.ancestors || []).some((ancestor) => ancestor.id === other.id)
      ));
      for (const other of others) {
        let clearance;
        if (other.kind === 'path') {
          const path = pathGeometryByKey.get(other.key) || (timelineReport.pathGeometry || []).find((candidate) => candidate.id === other.id);
          if (!path || !Array.isArray(path.points) || path.points.length === 0) {
            orientationMissing = true;
            continue;
          }
          const halfStroke = Number(other.stroke?.width ?? 0) / 2;
          let nearest = Infinity;
          for (const point of path.points) {
            const distance = distancePointToBox(point[0], point[1], label.document);
            nearest = Math.min(nearest, distance);
          }
          clearance = nearest - halfStroke;
        } else {
          clearance = boxSignedClearance(label.document, other.document);
        }
        comparisons += 1;
        if (clearance < minClearance) {
          minClearance = clearance;
          worstFrame = frame.timeMs;
        }
        if (clearance < entry.minClearance - 0.001) failures.push(`Label "${label.id}" clearance ${round(clearance)} below ${entry.minClearance} with "${other.id}" at ${frame.timeMs} ms.`);
      }
    }
  }
  const details = {
    labelId: entry.labelId ?? entry.sourceId,
    targetId: entry.targetId ?? null,
    maxBBoxGap: round(maxGap),
    maxCentreDistance: round(maxCentre),
    minClearance: Number.isFinite(minClearance) ? round(minClearance) : null,
    comparisons,
    orientationChecked: entry.orientation === 'upright',
    framesChecked: frames.length,
    worstFrameMs: worstFrame,
    failures: failures.slice(0, 20),
  };
  if (failures.length > 0) return makeResult(category, entry.requirementId, 'failed', failures[0], details, entry.immutable);
  if (orientationMissing || (entry.minClearance !== undefined && comparisons === 0)) {
    return makeResult(category, entry.requirementId, 'unknown', 'Required association measurement was unavailable; unknown is not treated as passed.', details, entry.immutable);
  }
  return makeResult(category, entry.requirementId, 'passed', 'Association threshold and orientation expectations are satisfied across sampled frames.', details, entry.immutable);
}

function evaluateRelationship(entry, timelineReport, documentMap, evaluationOptions) {
  if (!documentMap.has(entry.sourceId)) {
    return makeResult('requiredRelationships', entry.requirementId, 'failed', `Source element "${entry.sourceId}" is missing from the drawing.`, {}, entry.immutable);
  }
  if (entry.targetId && !documentMap.has(entry.targetId)) {
    return makeResult('requiredRelationships', entry.requirementId, 'failed', `Target element "${entry.targetId}" is missing from the drawing.`, {}, entry.immutable);
  }
  if (entry.type === 'path-proximity') {
    if (!entry.pathElementId || !documentMap.has(entry.pathElementId)) {
      return makeResult('requiredRelationships', entry.requirementId, 'failed', `Path element "${entry.pathElementId ?? 'unknown'}" is missing from the drawing.`, {}, entry.immutable);
    }
    if (!timelineReport) {
      return makeResult('requiredRelationships', entry.requirementId, 'unknown', 'Timeline measurement is unavailable for path proximity; unknown is not treated as passed.', {}, entry.immutable);
    }
    const expectation = {
      id: entry.requirementId,
      type: 'element-path-proximity',
      elementId: entry.sourceId,
      pathElementId: entry.pathElementId,
      tolerance: entry.tolerance ?? 2,
    };
    const report = evaluateSpatialExpectations(timelineReport, [expectation], evaluationOptions);
    const result = report.results[0];
    return makeResult(
      'requiredRelationships',
      entry.requirementId,
      result.status === 'passed' ? 'passed' : result.status === 'failed' ? 'failed' : 'unknown',
      result.message,
      result.details,
      entry.immutable,
    );
  }
  if (!timelineReport) {
    return makeResult('requiredRelationships', entry.requirementId, 'unknown', 'Timeline measurement is unavailable for the required relationship; unknown is not treated as passed.', {}, entry.immutable);
  }
  if (entry.type === 'proximity') {
    return evaluateAssociation({
      requirementId: entry.requirementId,
      labelId: entry.sourceId,
      targetId: entry.targetId,
      maxBBoxGap: entry.maxBBoxGap,
      maxCentreDistance: entry.maxCentreDistance,
      minClearance: entry.minClearance,
      immutable: entry.immutable,
    }, timelineReport, 'requiredRelationships');
  }
  const frames = timelineReport.frames;
  const failures = [];
  const observations = [];
  for (const frame of frames) {
    const source = findTimelineElement(frame, entry.sourceId);
    const target = entry.targetId ? findTimelineElement(frame, entry.targetId) : null;
    if (!source || !source.document || (entry.targetId && (!target || !target.document))) {
      failures.push(`Relationship elements missing at ${frame.timeMs} ms.`);
      continue;
    }
    if (entry.type === 'containment') {
      const contained = boxContains(target.document, source.document, entry.tolerance ?? 0.5);
      observations.push({ timeMs: frame.timeMs, contained });
      if (!contained) failures.push(`"${entry.sourceId}" is not contained by "${entry.targetId}" at ${frame.timeMs} ms.`);
    } else if (entry.type === 'relative-position') {
      const relation = entry.relation || 'left-of';
      const axis = entry.axis || (['left-of', 'right-of'].includes(relation) ? 'x' : 'y');
      const delta = source.center[axis] - target.center[axis];
      let ok = true;
      if (relation === 'left-of' || relation === 'above') ok = delta < -(entry.tolerance ?? 0);
      else if (relation === 'right-of' || relation === 'below') ok = delta > (entry.tolerance ?? 0);
      observations.push({ timeMs: frame.timeMs, delta: round(delta), relation });
      if (!ok) failures.push(`Relative position ${relation} failed at ${frame.timeMs} ms (delta ${round(delta)}).`);
    }
  }
  const details = { type: entry.type, relation: entry.relation ?? null, framesChecked: frames.length, observations: observations.slice(0, 30), failures: failures.slice(0, 20) };
  if (failures.length > 0) return makeResult('requiredRelationships', entry.requirementId, 'failed', failures[0], details, entry.immutable);
  return makeResult('requiredRelationships', entry.requirementId, 'passed', 'Required relationship holds across sampled frames.', details, entry.immutable);
}

function evaluateRequiredMotion(entry, documentMap, timelineReport) {
  const source = documentMap.get(entry.elementId);
  if (!source) {
    return makeResult('requiredMotion', entry.requirementId, 'failed', `Motion target element "${entry.elementId}" is missing from the drawing.`, {}, entry.immutable);
  }
  const chain = animationChain(source);
  const animateEntries = chain.map((entryItem) => entryItem.animate);
  const type = entry.motionType;
  let propertyFound = false;
  let propertySource = null;
  let propertyDetails = {};
  const hasRotate = (a) => typeof a.rotateFrom === 'number' || typeof a.rotateTo === 'number';
  const hasTranslate = (a) => typeof a.translateXFrom === 'number' || typeof a.translateXTo === 'number' || typeof a.translateYFrom === 'number' || typeof a.translateYTo === 'number';
  const hasScale = (a) => typeof a.scaleFrom === 'number' || typeof a.scaleTo === 'number';
  const hasOpacity = (a) => typeof a.opacityFrom === 'number' || typeof a.opacityTo === 'number';
  for (const item of chain) {
    const a = item.animate;
    let matches = false;
    if (type === 'orbit' || type === 'elliptical-orbit') {
      matches = Boolean(a.orbit);
      if (matches && type === 'elliptical-orbit') {
        if (!(Number.isFinite(a.orbit.rx) && Number.isFinite(a.orbit.ry) && Math.abs(a.orbit.rx - a.orbit.ry) > 0.001)) matches = false;
      }
      if (matches) propertyDetails = { orbit: a.orbit };
    } else if (type === 'path-follow') {
      matches = Boolean(a.pathFollow);
      if (matches) propertyDetails = { pathFollow: a.pathFollow };
    } else if (type === 'scale' || type === 'centred-scale' || type === 'centered-scale') {
      matches = hasScale(a);
      if (matches && (type === 'centred-scale' || type === 'centered-scale')) matches = Boolean(a.pivot);
      if (matches) propertyDetails = { scaleFrom: a.scaleFrom, scaleTo: a.scaleTo, pivot: a.pivot ?? null };
    } else if (type === 'rotate' || type === 'rotation') {
      matches = hasRotate(a);
      if (matches) propertyDetails = { rotateFrom: a.rotateFrom, rotateTo: a.rotateTo, pivot: a.pivot ?? null };
    } else if (type === 'translate' || type === 'translation') {
      matches = hasTranslate(a);
      if (matches) propertyDetails = { translateXFrom: a.translateXFrom, translateXTo: a.translateXTo, translateYFrom: a.translateYFrom, translateYTo: a.translateYTo };
    } else if (type === 'pulse') {
      matches = hasOpacity(a) || hasScale(a);
      if (matches) propertyDetails = { opacityFrom: a.opacityFrom, opacityTo: a.opacityTo, scaleFrom: a.scaleFrom, scaleTo: a.scaleTo };
    } else if (type === 'opacity') {
      matches = hasOpacity(a);
      if (matches) propertyDetails = { opacityFrom: a.opacityFrom, opacityTo: a.opacityTo };
    }
    if (matches) {
      propertyFound = true;
      propertySource = item.elementId;
      break;
    }
  }
  if (!propertyFound) {
    return makeResult('requiredMotion', entry.requirementId, 'failed', `Element "${entry.elementId}" does not declare required motion type "${type}"${type === 'centred-scale' || type === 'centered-scale' ? ' with an explicit pivot' : ''}.`, { motionType: type, animationChain: chain.map((item) => item.elementId) }, entry.immutable);
  }
  if (!timelineReport) {
    return makeResult('requiredMotion', entry.requirementId, 'unknown', `Motion property "${type}" is declared, but runtime measurement is unavailable; unknown is not treated as passed.`, { motionType: type, propertySource, propertyDetails }, entry.immutable);
  }
  const trajectory = (timelineReport.trajectories || []).find((candidate) => candidate.id === entry.elementId)
    || (trajectoryFindByAncestor(timelineReport, entry.elementId));
  if (!trajectory) {
    return makeResult('requiredMotion', entry.requirementId, 'unknown', `Trajectory for "${entry.elementId}" is unavailable; unknown is not treated as passed.`, { motionType: type, propertySource, propertyDetails }, entry.immutable);
  }
  const minDisplacement = entry.minDisplacement ?? 1;
  if (type === 'scale' || type === 'centred-scale' || type === 'centered-scale') {
    const scale = trajectory.scaleAnimation;
    if (!scale || scale.present !== true || scale.changing !== true) {
      return makeResult('requiredMotion', entry.requirementId, 'failed', `Required scale motion for "${entry.elementId}" was not measured as changing.`, { motionType: type, scaleAnimation: scale || null }, entry.immutable);
    }
    if (type === 'centred-scale' || type === 'centered-scale') {
      const tolerance = entry.tolerance ?? 1;
      const displacement = trajectory.centerDisplacement?.maxFromInitial ?? 0;
      if (displacement > tolerance) {
        return makeResult('requiredMotion', entry.requirementId, 'failed', `Centred scaling moved the centre by ${round(displacement)} units (tolerance ${tolerance}).`, { motionType: type, maxCentreDisplacement: round(displacement), tolerance, scaleAnimation: scale }, entry.immutable);
      }
      return makeResult('requiredMotion', entry.requirementId, 'passed', `Centred scale motion changes size while keeping the centre within ${tolerance} units.`, { motionType: type, maxCentreDisplacement: round(displacement), tolerance, scaleAnimation: scale, propertySource }, entry.immutable);
    }
    return makeResult('requiredMotion', entry.requirementId, 'passed', `Scale motion is declared and measured as changing for "${entry.elementId}".`, { motionType: type, scaleAnimation: scale, propertySource }, entry.immutable);
  }
  if (type === 'pulse' || type === 'opacity') {
    const frames = timelineReport.frames || [];
    const opacities = frames.map((frame) => findTimelineElement(frame, entry.elementId)?.visibility?.opacity).filter((value) => Number.isFinite(value));
    const range = opacities.length > 0 ? Math.max(...opacities) - Math.min(...opacities) : 0;
    if (hasOpacity(animateEntries[0] || {}) || propertyDetails.opacityFrom !== undefined || propertyDetails.opacityTo !== undefined) {
      if (opacities.length === 0) {
        return makeResult('requiredMotion', entry.requirementId, 'unknown', `Opacity samples for "${entry.elementId}" are unavailable; unknown is not treated as passed.`, { motionType: type, propertySource }, entry.immutable);
      }
      if (range <= 0.001 && propertyDetails.scaleFrom === undefined) {
        return makeResult('requiredMotion', entry.requirementId, 'failed', `Required pulse for "${entry.elementId}" did not change opacity across sampled frames.`, { motionType: type, opacityRange: round(range), propertySource }, entry.immutable);
      }
      return makeResult('requiredMotion', entry.requirementId, 'passed', `Pulse motion is declared and measured across sampled frames.`, { motionType: type, opacityRange: round(range), propertySource }, entry.immutable);
    }
  }
  const displacement = trajectory.centerDisplacement?.maxFromInitial ?? 0;
  if (displacement < minDisplacement) {
    return makeResult('requiredMotion', entry.requirementId, 'failed', `Required motion "${type}" for "${entry.elementId}" measured displacement ${round(displacement)} below ${minDisplacement}.`, { motionType: type, maxDisplacement: round(displacement), minDisplacement, propertySource }, entry.immutable);
  }
  return makeResult('requiredMotion', entry.requirementId, 'passed', `Required motion "${type}" is declared and measured for "${entry.elementId}".`, { motionType: type, maxDisplacement: round(displacement), minDisplacement, propertySource, propertyDetails }, entry.immutable);
}

function trajectoryFindByAncestor(timelineReport, elementId) {
  const trajectory = (timelineReport.trajectories || []).find((candidate) => candidate.id === elementId);
  if (trajectory) return trajectory;
  const frameWithElement = (timelineReport.frames || []).find((frame) => findTimelineElement(frame, elementId));
  if (!frameWithElement) return null;
  const element = findTimelineElement(frameWithElement, elementId);
  const ancestorIds = new Set((element.ancestors || []).map((ancestor) => ancestor.id));
  return (timelineReport.trajectories || []).find((candidate) => ancestorIds.has(candidate.id)) || null;
}

function evaluateInlineConstraint(raw, timelineReport, documentMap, evaluationOptions) {
  const id = raw.id;
  const immutable = true;
  if (raw.type === 'animation-property-present') {
    const source = documentMap.get(raw.elementId);
    if (!source) return makeResult('immutableConstraints', id, 'failed', `Element "${raw.elementId}" is missing.`, {}, immutable);
    const chain = animationChain(source);
    const found = chain.some((item) => item.animate && item.animate[raw.property] !== undefined);
    return found
      ? makeResult('immutableConstraints', id, 'passed', `Animation property "${raw.property}" is present.`, { elementId: raw.elementId }, immutable)
      : makeResult('immutableConstraints', id, 'failed', `Animation property "${raw.property}" is missing from "${raw.elementId}".`, { elementId: raw.elementId }, immutable);
  }
  if (raw.type === 'label-orientation-upright') {
    if (!documentMap.has(raw.elementId)) return makeResult('immutableConstraints', id, 'failed', `Label "${raw.elementId}" is missing.`, {}, immutable);
    if (!timelineReport) return makeResult('immutableConstraints', id, 'unknown', 'Timeline measurement is unavailable for label orientation; unknown is not treated as passed.', {}, immutable);
    return evaluateAssociation({ requirementId: id, labelId: raw.elementId, targetId: raw.targetId ?? raw.elementId, orientation: 'upright', immutable }, timelineReport, 'immutableConstraints');
  }
  const expectation = copyJson(raw);
  delete expectation.immutable;
  if (!timelineReport) {
    const referencedIds = [raw.elementId, raw.key, ...(Array.isArray(raw.elementIds) ? raw.elementIds : [])].filter(Boolean);
    const missing = referencedIds.find((elementId) => !documentMap.has(String(elementId).split(':').pop()));
    if (missing) return makeResult('immutableConstraints', id, 'failed', `Element "${missing}" is missing from the drawing.`, {}, immutable);
    return makeResult('immutableConstraints', id, 'unknown', 'Timeline measurement is unavailable for the immutable constraint; unknown is not treated as passed.', {}, immutable);
  }
  const report = evaluateSpatialExpectations(timelineReport, [expectation], evaluationOptions);
  const result = report.results[0];
  const status = result.status === 'passed' ? 'passed' : result.status === 'failed' ? 'failed' : 'unknown';
  return makeResult('immutableConstraints', id, status, result.message, result.details, immutable);
}

export function evaluateVisualIntent(input) {
  const contract = input?.contract;
  const document = input?.document;
  const spatialReport = input?.spatialReport || null;
  const timelineReport = input?.timelineReport || null;
  const evaluationOptions = { source: input?.source ?? 'visual-intent' };
  if (!contract || !isPlainObject(contract) || contract.schemaVersion !== VISUAL_INTENT_SCHEMA_VERSION) {
    throw new Error('evaluateVisualIntent requires a versioned visual intent contract');
  }
  const documentMap = collectElements(document);
  const results = [];
  const immutableReferences = new Set((contract.immutableConstraints || []).filter((entry) => typeof entry === 'string'));
  const applyImmutableReference = (entry) => ({ ...entry, immutable: entry.immutable !== false || immutableReferences.has(entry.requirementId) });

  for (const rawEntry of contract.requiredElements || []) {
    const entry = applyImmutableReference(rawEntry);
    const found = documentMap.get(entry.id);
    if (!found) {
      results.push(makeResult('requiredElements', entry.requirementId, 'failed', `Required element "${entry.id}" is missing from the drawing.`, {}, entry.immutable));
    } else if (entry.kind && found.element.kind !== entry.kind) {
      results.push(makeResult('requiredElements', entry.requirementId, 'failed', `Required element "${entry.id}" is a ${found.element.kind}, expected ${entry.kind}.`, {}, entry.immutable));
    } else {
      results.push(makeResult('requiredElements', entry.requirementId, 'passed', `Required element "${entry.id}" is present as ${found.element.kind}.`, { kind: found.element.kind }, entry.immutable));
    }
  }

  for (const rawEntry of contract.requiredLabels || []) {
    const entry = applyImmutableReference(rawEntry);
    const found = documentMap.get(entry.elementId);
    if (!found) {
      results.push(makeResult('requiredLabels', entry.requirementId, 'failed', `Required label element "${entry.elementId}" is missing from the drawing.`, {}, entry.immutable));
      continue;
    }
    if (found.element.kind !== 'text') {
      results.push(makeResult('requiredLabels', entry.requirementId, 'failed', `Required label "${entry.elementId}" is not a text element.`, { kind: found.element.kind }, entry.immutable));
      continue;
    }
    const actual = String(found.element.text ?? '');
    const matches = entry.match === 'contains' ? actual.includes(entry.text) : actual === entry.text;
    if (!matches) {
      results.push(makeResult('requiredLabels', entry.requirementId, 'failed', `Required label "${entry.elementId}" text "${actual}" does not match "${entry.text}".`, { expected: entry.text, actual, match: entry.match }, entry.immutable));
    } else {
      results.push(makeResult('requiredLabels', entry.requirementId, 'passed', `Required label "${entry.elementId}" contains the required text.`, { expected: entry.text, actual, match: entry.match }, entry.immutable));
    }
  }

  for (const rawEntry of contract.requiredAnimationProperties || []) {
    const entry = applyImmutableReference(rawEntry);
    const source = documentMap.get(entry.elementId);
    if (!source) {
      results.push(makeResult('requiredAnimationProperties', entry.requirementId, 'failed', `Element "${entry.elementId}" is missing from the drawing.`, {}, entry.immutable));
      continue;
    }
    const chain = animationChain(source);
    let foundValue;
    let foundOn = null;
    for (const item of chain) {
      if (item.animate && item.animate[entry.property] !== undefined) {
        foundValue = item.animate[entry.property];
        foundOn = item.elementId;
        break;
      }
    }
    if (foundOn === null) {
      results.push(makeResult('requiredAnimationProperties', entry.requirementId, 'failed', `Required animation property "${entry.property}" is missing from "${entry.elementId}".`, { animationChain: chain.map((item) => item.elementId) }, entry.immutable));
      continue;
    }
    let constraintFailure = null;
    if (entry.equals !== undefined && !jsonEqual(foundValue, entry.equals)) constraintFailure = `expected value ${JSON.stringify(entry.equals)} but found ${JSON.stringify(foundValue)}`;
    if (Number.isFinite(entry.min) || Number.isFinite(entry.max)) {
      if (!Number.isFinite(foundValue)) constraintFailure = `property is not numeric for range constraint`;
      else if (Number.isFinite(entry.min) && foundValue < entry.min) constraintFailure = `${foundValue} is below minimum ${entry.min}`;
      else if (Number.isFinite(entry.max) && foundValue > entry.max) constraintFailure = `${foundValue} exceeds maximum ${entry.max}`;
    }
    if (constraintFailure) {
      results.push(makeResult('requiredAnimationProperties', entry.requirementId, 'failed', `Animation property "${entry.property}" on "${entry.elementId}" failed its constraint: ${constraintFailure}.`, { property: entry.property, value: foundValue, foundOn }, entry.immutable));
    } else {
      results.push(makeResult('requiredAnimationProperties', entry.requirementId, 'passed', `Required animation property "${entry.property}" is present on "${entry.elementId}".`, { property: entry.property, value: foundValue, foundOn }, entry.immutable));
    }
  }

  for (const rawEntry of contract.requiredMotion || []) {
    const entry = applyImmutableReference(rawEntry);
    results.push(evaluateRequiredMotion(entry, documentMap, timelineReport));
  }

  for (const rawEntry of contract.traversal || []) {
    const entry = applyImmutableReference(rawEntry);
    if (!documentMap.has(entry.elementId)) {
      results.push(makeResult('traversal', entry.requirementId, 'failed', `Traversal element "${entry.elementId}" is missing from the drawing.`, {}, entry.immutable));
    } else if (!documentMap.has(entry.pathElementId)) {
      results.push(makeResult('traversal', entry.requirementId, 'failed', `Traversal path element "${entry.pathElementId}" is missing from the drawing.`, {}, entry.immutable));
    } else if (!timelineReport) {
      results.push(makeResult('traversal', entry.requirementId, 'unknown', 'Timeline measurement is unavailable for traversal; unknown is not treated as passed.', {}, entry.immutable));
    } else {
      results.push(evaluateTraversal(entry, timelineReport, evaluationOptions));
    }
  }

  for (const rawEntry of contract.associations || []) {
    const entry = applyImmutableReference(rawEntry);
    if (!documentMap.has(entry.labelId)) {
      results.push(makeResult('associations', entry.requirementId, 'failed', `Association label "${entry.labelId}" is missing from the drawing.`, {}, entry.immutable));
    } else if (!documentMap.has(entry.targetId)) {
      results.push(makeResult('associations', entry.requirementId, 'failed', `Association target "${entry.targetId}" is missing from the drawing.`, {}, entry.immutable));
    } else if (!timelineReport) {
      results.push(makeResult('associations', entry.requirementId, 'unknown', 'Timeline measurement is unavailable for the association; unknown is not treated as passed.', {}, entry.immutable));
    } else {
      results.push(evaluateAssociation(entry, timelineReport, 'associations'));
    }
  }

  for (const rawEntry of contract.requiredRelationships || []) {
    const entry = applyImmutableReference(rawEntry);
    results.push(evaluateRelationship(entry, timelineReport, documentMap, evaluationOptions));
  }

  for (const constraint of contract.immutableConstraints || []) {
    if (typeof constraint === 'string') continue;
    results.push(evaluateInlineConstraint(constraint, timelineReport, documentMap, evaluationOptions));
  }

  const passed = results.filter((result) => result.status === 'passed').length;
  const failed = results.filter((result) => result.status === 'failed');
  const unknown = results.filter((result) => result.status === 'unknown');
  const byCategory = {};
  for (const result of results) {
    byCategory[result.category] = byCategory[result.category] || { total: 0, passed: 0, failed: 0, unknown: 0 };
    byCategory[result.category].total += 1;
    byCategory[result.category][result.status] += 1;
  }
  return {
    schemaVersion: VISUAL_INTENT_EVALUATION_SCHEMA_VERSION,
    reportType: VISUAL_INTENT_EVALUATION_TYPE,
    contractId: contract.id,
    contractVersion: contract.schemaVersion,
    contractFingerprint: contract.fingerprint || visualIntentFingerprint(contract),
    frozenContract: Object.isFrozen(contract),
    documentId: document?.id ?? null,
    measurement: {
      spatialReportProvided: Boolean(spatialReport),
      timelineReportProvided: Boolean(timelineReport),
      sampled: Boolean(timelineReport && Array.isArray(timelineReport.frames)),
      limitations: [
        'Intent evaluation uses structural document data and measured spatial timeline frames where provided.',
        'Unsupported or unmeasured requirements report unknown and are never treated as passed.',
        'Sampled geometry measures the listed frames only; continuous motion between samples is not mathematically guaranteed.',
      ],
    },
    status: failed.length > 0 ? 'failed' : unknown.length > 0 ? 'unknown' : 'passed',
    summary: {
      total: results.length,
      passed,
      failed: failed.length,
      unknown: unknown.length,
      failedIds: failed.map((result) => result.id),
      unknownIds: unknown.map((result) => result.id),
      byCategory,
    },
    results,
    limitations: [
      'Visual intent contracts declare mandatory requirements symmetrically; the same frozen contract is evaluated for original and corrected drawings.',
      'Missing required elements, labels, properties, relationships, motion or traversal requirements fail.',
      'Measurements that cannot be supported are reported as unknown rather than passed.',
    ],
  };
}

export function evaluateIntentModifications(input) {
  const baselineDocument = input?.baselineDocument;
  const candidateDocument = input?.candidateDocument;
  const contract = input?.contract;
  if (!baselineDocument || !candidateDocument || !contract) {
    throw new Error('evaluateIntentModifications requires baselineDocument, candidateDocument and contract');
  }
  const baselineMap = collectElements(baselineDocument);
  const candidateMap = collectElements(candidateDocument);
  const allowed = contract.allowedModifications || { allowAdd: false, allowRemove: false };
  const optional = new Set(contract.optionalElements || []);
  const allowedIds = Array.isArray(allowed.elementIds) ? new Set(allowed.elementIds) : null;
  const allowedFields = Array.isArray(allowed.fields) ? new Set(allowed.fields) : null;
  const violations = [];
  const removedElementIds = [];
  const addedElementIds = [];
  const changedElementIds = [];
  for (const [id] of baselineMap) {
    if (!candidateMap.has(id)) {
      removedElementIds.push(id);
      if (!optional.has(id) && !allowed.allowRemove) {
        violations.push({ code: 'intent.remove-not-allowed', elementId: id, message: `Element "${id}" is not optional and removal is not allowed.` });
      }
    }
  }
  for (const [id] of candidateMap) {
    if (!baselineMap.has(id)) {
      addedElementIds.push(id);
      if (!allowed.allowAdd) {
        violations.push({ code: 'intent.add-not-allowed', elementId: id, message: `Element "${id}" was added but additions are not allowed.` });
      }
    }
  }
  for (const [id, baselineEntry] of baselineMap) {
    const candidateEntry = candidateMap.get(id);
    if (!candidateEntry) continue;
    const left = baselineEntry.element;
    const right = candidateEntry.element;
    if (jsonEqual(left, right)) continue;
    changedElementIds.push(id);
    if (allowedIds && !allowedIds.has(id)) {
      violations.push({ code: 'intent.element-modification-not-allowed', elementId: id, message: `Element "${id}" is not in allowedModifications.elementIds.` });
      continue;
    }
    const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
    for (const key of keys) {
      if (key === 'id' || key === 'kind') continue;
      if (jsonEqual(left[key], right[key])) continue;
      if (allowedFields && !allowedFields.has(key)) {
        violations.push({ code: 'intent.field-modification-not-allowed', elementId: id, field: key, message: `Field "${key}" on "${id}" is not in allowedModifications.fields.` });
      }
    }
  }
  return {
    schemaVersion: 1,
    reportType: 'stagemind.canvas.visual-intent-modifications',
    contractId: contract.id,
    contractFingerprint: contract.fingerprint || visualIntentFingerprint(contract),
    allowed: violations.length === 0,
    removedElementIds,
    addedElementIds,
    changedElementIds,
    violations,
    allowedModifications: allowed,
    optionalElements: [...optional],
  };
}
