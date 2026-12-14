import { buildVisualQualityReport, evaluateSpatialExpectations } from './spatial.js';
import { evaluateVisualIntent, evaluateIntentModifications } from './intent.js';

export const CORRECTION_REPORT_SCHEMA_VERSION = 1;
export const CORRECTION_REPORT_TYPE = 'stagemind.canvas.correction-proposals';
export const CORRECTION_ENGINE_NAME = 'canvas-studio-closed-loop-correction';
export const MAX_CORRECTION_CANDIDATES = 16;
export const MAX_CORRECTION_ITERATIONS = 2;
export const MAX_CORRECTION_OPS = 12;
export const CORRECTION_LIMITATIONS = [
  'Correction proposals are deterministic bounded candidates generated from inspection findings; they are not automatically accepted or published.',
  'All candidates are applied to isolated session copies through the validated canvas-patch pipeline and must be explicitly accepted into pending preview by an operator.',
  'Candidate acceptance rejects new boundary violations, new high-severity conflicts, semantic regressions, identity changes, stale revisions and scope changes.',
  'Geometry and clearance checks use sampled or bounding-box measurements where exact geometry is unavailable; uncertainty is preserved in the report.',
  'Scale-origin stabilization removes scale animation as a bounded fallback while preserving other animation fields; the extended animation schema also supports explicit pivot coordinates for centred scaling.',
];

const BOUNDARY_CODES = new Set([
  'spatial.sketch-viewport-mismatch',
  'spatial.artboard-overflow',
  'spatial.transformed-group-overflow',
  'spatial.viewport-clipping',
  'spatial.document-overflow',
  'spatial.stroke-extent-overflow',
  'spatial.text-overflow',
]);
const VIEWPORT_DIAGNOSTIC_CODES = new Set(['spatial.viewport-clipping', 'spatial.document-overflow']);
const ARTBOARD_DIAGNOSTIC_CODES = new Set(['spatial.artboard-overflow']);
const SCALE_EXPECTATION_TYPES = new Set(['element-scale-centre-stable', 'element-centre-stable']);
const SUPPORTED_CORRECTION_TYPES = new Set([
  'label-repositioning',
  'minimum-clearance-recovery',
  'viewport-containment',
  'scale-origin-stabilization',
  'element-alignment',
]);

function round(value, digits = 3) {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  const result = Math.round(value * factor) / factor;
  return Object.is(result, -0) ? 0 : result;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function hexHash(text) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function stableDocumentFingerprint(document) {
  return hexHash(JSON.stringify(document));
}

function sanitizeRequestId(raw) {
  const cleaned = String(raw).replace(/[^A-Za-z0-9_.:-]/g, '-').slice(0, 100);
  return cleaned || 'correction-request';
}

function collectSketchElementMap(document) {
  const map = new Map();
  const duplicates = new Set();
  const component = document?.components?.find((entry) => entry.kind === 'sketch');
  const walk = (elements, ancestors) => {
    for (const element of elements || []) {
      if (!element || typeof element !== 'object') continue;
      if (map.has(element.id)) duplicates.add(element.id);
      else map.set(element.id, { element, ancestors, componentId: component.id });
      if (element.kind === 'group') walk(element.children || [], [...ancestors, element.id]);
    }
  };
  if (component) walk(component.elements || [], []);
  return { map, duplicates, componentId: component?.id ?? null };
}

export function documentElementIds(document) {
  const { map } = collectSketchElementMap(document);
  return [...map.keys()].sort();
}

function reportElementsById(spatialReport) {
  const map = new Map();
  for (const element of spatialReport?.elements || []) {
    if (!map.has(element.id)) map.set(element.id, element);
  }
  return map;
}

function docPointToLocalDelta(visualElement, delta) {
  const matrix = visualElement?.localToDocument;
  if (!Array.isArray(matrix) || matrix.length !== 6) return { x: delta.x, y: delta.y };
  const [a, b, c, d] = matrix;
  const determinant = a * d - b * c;
  if (!Number.isFinite(determinant) || Math.abs(determinant) <= 1e-9) return { x: delta.x, y: delta.y };
  return {
    x: round((d * delta.x - c * delta.y) / determinant),
    y: round((-b * delta.x + a * delta.y) / determinant),
  };
}

function patchForShift(element, localDelta) {
  const dx = round(localDelta.x);
  const dy = round(localDelta.y);
  if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) return null;
  switch (element.kind) {
    case 'rect':
    case 'text':
      return { x: round((element.x ?? 0) + dx), y: round((element.y ?? 0) + dy) };
    case 'circle':
    case 'ellipse':
      return { cx: round((element.cx ?? 0) + dx), cy: round((element.cy ?? 0) + dy) };
    case 'line':
      return {
        x1: round((element.x1 ?? 0) + dx),
        y1: round((element.y1 ?? 0) + dy),
        x2: round((element.x2 ?? 0) + dx),
        y2: round((element.y2 ?? 0) + dy),
      };
    case 'polyline':
      return {
        points: (element.points || []).map((point) => ({ x: round(point.x + dx), y: round(point.y + dy) })),
      };
    case 'path': {
      const transform = element.transform || {};
      const next = {
        ...transform,
        translateX: round((transform.translateX ?? 0) + dx),
        translateY: round((transform.translateY ?? 0) + dy),
      };
      return { transform: next };
    }
    default:
      return null;
  }
}

function candidateCanShift(element, localDelta) {
  return ['rect', 'text', 'circle', 'ellipse', 'line', 'polyline', 'path'].includes(element.kind)
    && patchForShift(element, localDelta) !== null;
}

function boxInside(box, bounds, margin = 0) {
  return box.x >= bounds.x + margin - 0.01
    && box.y >= bounds.y + margin - 0.01
    && box.x + box.width <= bounds.x + bounds.width - margin + 0.01
    && box.y + box.height <= bounds.y + bounds.height - margin + 0.01;
}

function findingTargetIds(finding) {
  return [...new Set([
    finding.elementId,
    finding.aId,
    finding.bId,
    finding.textId,
    finding.objectId,
    finding.containerId,
    finding.containedId,
  ].filter((value) => typeof value === 'string'))];
}

function findingOverflow(finding) {
  return finding.overflow || finding.documentOverflow || null;
}

function findingSignature(finding) {
  const ids = findingTargetIds(finding).sort().join('+');
  const times = Array.isArray(finding.timesMs) ? finding.timesMs.join(',') : '';
  return `${finding.code || 'unknown'}|${ids}|${times}`;
}

function qualityFindings(qualityReport) {
  if (!qualityReport) return [];
  const geometry = Array.isArray(qualityReport.geometryFindings) ? qualityReport.geometryFindings : [];
  const animation = Array.isArray(qualityReport.sampledAnimationFindings) ? qualityReport.sampledAnimationFindings : [];
  return [...geometry, ...animation].filter((finding) => finding && finding.code !== 'trajectory.sampled-coverage');
}

function boundaryFindings(qualityReport) {
  return qualityFindings(qualityReport).filter((finding) => BOUNDARY_CODES.has(finding.code));
}

function severityWeight(finding) {
  if (finding.severity === 'error') return 4;
  if (finding.severity === 'warning') return 2;
  return 1;
}

function isHighSeverityFinding(finding) {
  return finding.severity === 'error' || finding.severity === 'warning';
}

function semanticFailureSummary(expectationsReport) {
  const failed = (expectationsReport?.results || []).filter((result) => result.status === 'failed');
  return failed.map((result) => ({
    id: result.id,
    type: result.type,
    severity: result.severity || 'error',
    message: result.message,
  }));
}

function scopeMatches(left, right) {
  if (!left || !right) return false;
  return ['productionId', 'productionRevision', 'activationEpoch', 'sessionGeneration']
    .every((key) => left[key] === right[key]);
}

function baselineRevisionFromSnapshot(snapshot) {
  if (!snapshot) return null;
  return snapshot.pendingRevision ?? snapshot.approvedRevision ?? null;
}

function pushCandidate(list, seenFingerprints, descriptor) {
  const fingerprint = JSON.stringify(descriptor.ops);
  if (seenFingerprints.has(fingerprint)) {
    descriptor.skippedReason = 'repeated-candidate';
    return false;
  }
  if (list.length >= descriptor.maxCandidates) return false;
  seenFingerprints.add(fingerprint);
  list.push({
    id: `proposal-${String(list.length + 1).padStart(2, '0')}-${descriptor.type}`,
    type: descriptor.type,
    title: descriptor.title,
    explanation: descriptor.explanation,
    targetIds: [...new Set(descriptor.targetIds.filter(Boolean))],
    targetKeys: [...new Set((descriptor.targetKeys || []).filter(Boolean))],
    ops: descriptor.ops,
    resolvedFindings: descriptor.resolvedFindings || [],
    expectedResolvedFindingKeys: [...new Set((descriptor.resolvedFindings || []).map(findingSignature))],
    limitations: descriptor.limitations || [],
    approximate: true,
    automatic: false,
    order: list.length,
    patchEnvelope: {
      baseRevision: descriptor.baseRevision,
      requestId: sanitizeRequestId(`${descriptor.requestIdPrefix}-${descriptor.type}-${list.length + 1}`),
      ops: descriptor.ops,
    },
  });
  return true;
}

export function generateCorrectionCandidates(input) {
  const document = input.document;
  const spatialReport = input.spatialReport;
  const timelineReport = input.timelineReport || null;
  const qualityReport = input.qualityReport || buildVisualQualityReport(spatialReport, {
    timelineReport,
    expectationsReport: input.expectationsReport || null,
  });
  const expectations = Array.isArray(input.expectations) ? input.expectations : [];
  const expectationsReport = input.expectationsReport || null;
  const baseRevision = input.baseRevision;
  const requestIdPrefix = input.requestIdPrefix || `correction-r${baseRevision}`;
  const maxCandidates = clamp(Number.isFinite(input.maxCandidates) ? Math.trunc(input.maxCandidates) : MAX_CORRECTION_CANDIDATES, 1, MAX_CORRECTION_CANDIDATES);
  const minimumClearance = Number.isFinite(input.minimumClearance) ? Math.max(0, input.minimumClearance) : Number.isFinite(spatialReport?.freeSpace?.minimumClearance) ? spatialReport.freeSpace.minimumClearance : 12;
  const documentBounds = spatialReport?.document?.documentArtboard || { x: 0, y: 0, width: spatialReport?.document?.width ?? 1440, height: spatialReport?.document?.height ?? 480 };
  const sketchBounds = spatialReport?.coordinateSystem?.sketch?.artboards?.[0]?.documentBounds || null;
  const { map: documentElements, duplicates, componentId } = collectSketchElementMap(document);
  const reportById = reportElementsById(spatialReport);
  const candidates = [];
  const seenFingerprints = new Set();
  const unresolvedFindings = [];
  const seenUnresolved = new Set();
  const addUnresolved = (finding) => {
    const signature = findingSignature(finding);
    if (seenUnresolved.has(signature)) return;
    seenUnresolved.add(signature);
    unresolvedFindings.push({ ...finding, signature });
  };
  if (!document || !spatialReport || !Array.isArray(spatialReport.elements)) {
    return {
      candidates: [],
      unresolvedFindings: [],
      summary: { generated: 0, capped: false, types: [], unsupportedDocument: true },
      limitations: [...CORRECTION_LIMITATIONS],
    };
  }
  const diagnostics = [
    ...(spatialReport.diagnostics || []),
    ...(expectationsReport?.results || []).filter((result) => result.status === 'failed').map((result) => ({
      code: `semantic.${result.type}`,
      severity: result.severity || 'error',
      elementId: expectations.find((expectation) => expectation.id === result.id)?.elementId,
      aId: result.details?.worstPair?.id,
      message: result.message,
      details: result.details,
      expectationId: result.id,
      semantic: true,
    })),
  ];
  const allFindings = [...diagnostics, ...qualityFindings(qualityReport)];
  const uniqueFindingList = [];
  const findingKeys = new Set();
  for (const finding of allFindings) {
    const key = findingSignature(finding);
    if (findingKeys.has(key)) continue;
    findingKeys.add(key);
    uniqueFindingList.push(finding);
  }

  // 1. Scale-origin stabilization where representable in the existing animation schema.
  const scaleTargetIds = new Set();
  for (const entry of timelineReport?.scaleOriginDisplacements || []) if (entry?.id) scaleTargetIds.add(entry.id);
  for (const expectation of expectations) {
    if (!SCALE_EXPECTATION_TYPES.has(expectation.type)) continue;
    const result = (expectationsReport?.results || []).find((entry) => entry.id === expectation.id);
    if (result?.status === 'failed' && expectation.elementId) scaleTargetIds.add(expectation.elementId);
  }
  for (const id of [...scaleTargetIds].sort()) {
    const info = documentElements.get(id);
    const findingList = uniqueFindingList.filter((finding) => findingTargetIds(finding).includes(id) && (
      finding.code === 'trajectory.scale-origin-displacement'
      || finding.code.startsWith('semantic.')
      || finding.code === 'animation.review-scale-origin'
    ));
    if (!info || duplicates.has(id)) {
      addUnresolved({ code: 'correction.unsupported-target', elementId: id, message: `Scale correction target "${id}" is missing or ambiguous.` });
      continue;
    }
    const animate = info.element.animate;
    if (!animate || typeof animate !== 'object' || (!Number.isFinite(animate.scaleFrom) && !Number.isFinite(animate.scaleTo))) {
      addUnresolved({ code: 'correction.scale-origin-not-representable', elementId: id, message: 'Scale animation is inherited from an ancestor or cannot be updated directly by this bounded correction; the extended schema supports explicit pivot coordinates on the animated element.' });
      continue;
    }
    const remaining = { ...animate };
    delete remaining.scaleFrom;
    delete remaining.scaleTo;
    const hasOtherAnimatedField = ['opacityFrom', 'opacityTo', 'translateXFrom', 'translateXTo', 'translateYFrom', 'translateYTo', 'rotateFrom', 'rotateTo']
      .some((key) => remaining[key] !== undefined);
    const patchAnimate = hasOtherAnimatedField ? remaining : {};
    pushCandidate(candidates, seenFingerprints, {
      maxCandidates,
      type: 'scale-origin-stabilization',
      title: `Stabilize scaling centre for "${id}"`,
      explanation: hasOtherAnimatedField
        ? `Remove scale animation from "${id}" while preserving its other animation fields (${Object.keys(remaining).filter((key) => /From|To/.test(key)).join(', ')}). This bounded fallback removes scale rather than inventing a transform-origin, keeping the pulsing opacity centred; use the extended explicit pivot property when authored centred scaling is required.`
        : `Remove scale animation from "${id}". This bounded fallback removes scale rather than inventing a transform-origin; the extended schema now supports an explicit pivot property for authored centred scaling.`,
      targetIds: [id],
      targetKeys: [reportById.get(id)?.key],
      ops: [{ op: 'update', id, patch: { animate: cloneJson(patchAnimate) } }],
      resolvedFindings: findingList.length > 0 ? findingList : [{ code: 'trajectory.scale-origin-displacement', elementId: id }],
      baseRevision,
      requestIdPrefix,
      limitations: [
        'Existing animation schema scales around the SVG origin; removing scale animation trades away the scale pulse to stabilize the centre.',
        'If centred scaling is required, author an explicit pivot on the scale animation rather than relying on automatic scale removal.',
      ],
    });
  }

  // 2. Viewport and artboard containment.
  const containmentFindings = uniqueFindingList.filter((finding) => (
    VIEWPORT_DIAGNOSTIC_CODES.has(finding.code)
    || ARTBOARD_DIAGNOSTIC_CODES.has(finding.code)
    || finding.code === 'spatial.text-overflow'
  ));
  const containmentByTarget = new Map();
  for (const finding of containmentFindings) {
    const id = finding.elementId;
    if (!id) continue;
    if (!containmentByTarget.has(id)) containmentByTarget.set(id, []);
    containmentByTarget.get(id).push(finding);
  }
  for (const [id, findingList] of [...containmentByTarget.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    const info = documentElements.get(id);
    const visual = reportById.get(id);
    if (!info || !visual || duplicates.has(id)) {
      addUnresolved({ code: 'correction.unsupported-target', elementId: id, message: `Containment target "${id}" is missing or ambiguous.` });
      continue;
    }
    if (info.element.kind === 'group') {
      addUnresolved({ code: 'correction.unsupported-target', elementId: id, message: `Group containment for "${id}" is not automatically corrected; review group transform manually.` });
      for (const finding of findingList) addUnresolved(finding);
      continue;
    }
    const margin = 4;
    let dx = 0;
    let dy = 0;
    for (const finding of findingList) {
      const overflow = findingOverflow(finding);
      if (ARTBOARD_DIAGNOSTIC_CODES.has(finding.code) && visual.distanceToSketchArtboardEdges) {
        const edges = visual.distanceToSketchArtboardEdges;
        if (edges.right < 0) dx -= (-edges.right) + margin;
        if (edges.left < 0) dx += (-edges.left) + margin;
        if (edges.bottom < 0) dy -= (-edges.bottom) + margin;
        if (edges.top < 0) dy += (-edges.top) + margin;
      } else if (overflow) {
        if (overflow.right > 0) dx -= overflow.right + margin;
        if (overflow.left > 0) dx += overflow.left + margin;
        if (overflow.bottom > 0) dy -= overflow.bottom + margin;
        if (overflow.top > 0) dy += overflow.top + margin;
      }
    }
    if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) {
      for (const finding of findingList) addUnresolved(finding);
      continue;
    }
    const localDelta = docPointToLocalDelta(visual, { x: dx, y: dy });
    const patch = patchForShift(info.element, localDelta);
    if (!patch || !candidateCanShift(info.element, localDelta)) {
      addUnresolved({ code: 'correction.unsupported-target', elementId: id, message: `Element kind "${info.element.kind}" cannot be shifted with supported coordinate patch fields.` });
      for (const finding of findingList) addUnresolved(finding);
      continue;
    }
    const newBox = {
      x: visual.document.x + dx,
      y: visual.document.y + dy,
      width: visual.document.width,
      height: visual.document.height,
    };
    if (!boxInside(newBox, documentBounds, 0)) {
      addUnresolved({ code: 'correction.no-safe-position', elementId: id, message: `Computed containment shift for "${id}" does not place its bounding box inside the document artboard.` });
      continue;
    }
    pushCandidate(candidates, seenFingerprints, {
      maxCandidates,
      type: 'viewport-containment',
      title: `Move "${id}" inside the viewport`,
      explanation: `Shift "${id}" by (${round(dx)}, ${round(dy)}) document units into the document viewport with a ${margin}-unit margin, using authored coordinate fields only.`,
      targetIds: [id],
      targetKeys: [visual.key],
      ops: [{ op: 'update', id, patch }],
      resolvedFindings: findingList,
      baseRevision,
      requestIdPrefix,
      limitations: ['Proposal uses measured bounding boxes and half-stroke overflow approximations; simulation verifies exact validation and re-measurement.'],
    });
  }

  // 3. Label repositioning and minimum clearance recovery.
  const textTargets = new Map();
  const addTextTarget = (id, reason, finding) => {
    if (!id) return;
    const reportElement = reportById.get(id);
    if (reportElement && reportElement.kind !== 'text') return;
    if (!textTargets.has(id)) textTargets.set(id, { id, reasons: new Set(), findings: [] });
    const target = textTargets.get(id);
    target.reasons.add(reason);
    if (finding) target.findings.push(finding);
  };
  for (const finding of uniqueFindingList) {
    if (finding.code === 'spatial.text-text-overlap') {
      const a = reportById.get(finding.aId);
      const b = reportById.get(finding.bId);
      if (a?.kind === 'text') addTextTarget(a.id, 'overlap', finding);
      if (b?.kind === 'text') addTextTarget(b.id, 'overlap', finding);
    } else if (finding.code === 'spatial.text-object-overlap') {
      addTextTarget(finding.textId || finding.aId || finding.bId, 'overlap', finding);
    } else if (finding.code === 'spatial.confirmed-visible-interference') {
      for (const candidateId of [finding.aId, finding.bId]) {
        if (reportById.get(candidateId)?.kind === 'text') addTextTarget(candidateId, 'clearance', finding);
      }
    } else if (finding.code === 'spatial.text-clearance' || finding.code === 'semantic.text-clearance') {
      const expectation = expectations.find((entry) => entry.id === finding.expectationId);
      const textId = expectation?.elementId || finding.elementId;
      addTextTarget(textId, 'clearance', finding);
    }
  }
  const labelOffsets = [];
  for (const [id, target] of [...textTargets.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    const info = documentElements.get(id);
    const visual = reportById.get(id);
    if (!info || !visual || visual.kind !== 'text' || !visual.document) {
      for (const finding of target.findings) addUnresolved(finding);
      continue;
    }
    if (info.element.transform) {
      addUnresolved({ code: 'correction.unsupported-target', elementId: id, message: `Text "${id}" has a transform; automatic label repositioning is not applied to transformed labels.` });
      for (const finding of target.findings) addUnresolved(finding);
      continue;
    }
    const width = visual.document.width;
    const height = visual.document.height;
    const wanted = [];
    const stepX = width + minimumClearance;
    const stepY = height + minimumClearance;
    const offsetVectors = [
      [0, stepY],
      [0, -stepY],
      [stepX, 0],
      [-stepX, 0],
      [width * 0.6 + minimumClearance, height * 0.6 + minimumClearance],
      [-(width * 0.6 + minimumClearance), height * 0.6 + minimumClearance],
      [width * 0.6 + minimumClearance, -(height * 0.6 + minimumClearance)],
      [-(width * 0.6 + minimumClearance), -(height * 0.6 + minimumClearance)],
    ];
    const addPosition = (dx, dy, source) => {
      if (wanted.length >= 4) return;
      const newBox = { x: visual.document.x + dx, y: visual.document.y + dy, width, height };
      if (!boxInside(newBox, documentBounds, 4)) return;
      const localDelta = docPointToLocalDelta(visual, { x: dx, y: dy });
      if (Math.abs(localDelta.x) < 0.01 && Math.abs(localDelta.y) < 0.01) return;
      const signature = `${round(visual.document.x + dx)}:${round(visual.document.y + dy)}`;
      if (wanted.some((entry) => entry.signature === signature)) return;
      wanted.push({ dx, dy, source, signature, localDelta, newBox });
    };
    for (const [dx, dy] of offsetVectors) addPosition(dx, dy, 'local-offset');
    const regions = [
      ...(spatialReport.freeSpace?.suggestedLabelRegions || []),
      ...(spatialReport.freeSpace?.candidateEmptyRegions || []),
    ];
    let regionCount = 0;
    for (const region of regions) {
      if (regionCount >= 2 || wanted.length >= 4) break;
      const bbox = region.bbox || region;
      if (!bbox || !Number.isFinite(bbox.x) || !Number.isFinite(bbox.y) || !Number.isFinite(bbox.width) || !Number.isFinite(bbox.height)) continue;
      if (bbox.width < width + 4 || bbox.height < height + 4) continue;
      const targetX = bbox.x + Math.min(4, Math.max(0, (bbox.width - width) / 2));
      const targetY = bbox.y + Math.min(4, Math.max(0, (bbox.height - height) / 2));
      addPosition(targetX - visual.document.x, targetY - visual.document.y, 'free-space-region');
      regionCount += 1;
    }
    const type = target.reasons.has('clearance') ? 'minimum-clearance-recovery' : 'label-repositioning';
    for (const proposal of wanted) {
      pushCandidate(candidates, seenFingerprints, {
        maxCandidates,
        type,
        title: `${type === 'minimum-clearance-recovery' ? 'Recover minimum clearance' : 'Reposition label'} for "${id}"`,
        explanation: `Move label "${id}" by (${round(proposal.dx)}, ${round(proposal.dy)}) document units using ${proposal.source === 'free-space-region' ? 'an approximate suggested label region' : `a ${round(minimumClearance)}-unit clearance offset`}. The proposal is evaluated on an isolated copy and rejected if it introduces boundary, collision or semantic regressions.`,
        targetIds: [id],
        targetKeys: [visual.key],
        ops: [{ op: 'update', id, patch: { x: round((info.element.x ?? 0) + proposal.localDelta.x), y: round((info.element.y ?? 0) + proposal.localDelta.y) } }],
        resolvedFindings: target.findings,
        baseRevision,
        requestIdPrefix,
        limitations: [`Uses approximate measured text bounds and ${proposal.source === 'free-space-region' ? 'occupancy-grid free space' : 'local clearance offsets'}; operator preview is required.`],
      });
    }
    if (wanted.length === 0) {
      addUnresolved({ code: 'correction.no-safe-position', elementId: id, message: `No bounded candidate label position remained inside the document artboard for "${id}".` });
      for (const finding of target.findings) addUnresolved(finding);
    }
  }

  // 4. Simple element alignment to a selected/reference element.
  const selected = input.selectedElementKey
    ? (spatialReport.elements || []).find((entry) => entry.key === input.selectedElementKey || entry.id === input.selectedElementKey)
    : null;
  if (selected) {
    const reference = input.referenceKey
      ? (spatialReport.elements || []).find((entry) => entry.key === input.referenceKey || entry.id === input.referenceKey)
      : null;
    let referenceElement = reference;
    if (!referenceElement) {
      const candidatesRefs = (spatialReport.elements || [])
        .filter((entry) => entry.kind !== 'group' && entry.document && entry.document.center && entry.key !== selected.key
          && !(entry.ancestors || []).some((ancestor) => ancestor.key === selected.key)
          && !(selected.ancestors || []).some((ancestor) => ancestor.key === entry.key))
        .sort((left, right) => {
          const distanceLeft = Math.hypot(left.document.center.x - selected.document.center.x, left.document.center.y - selected.document.center.y);
          const distanceRight = Math.hypot(right.document.center.x - selected.document.center.x, right.document.center.y - selected.document.center.y);
          return distanceLeft - distanceRight || left.id.localeCompare(right.id);
        });
      referenceElement = candidatesRefs[0] || null;
    }
    if (referenceElement && referenceElement.key !== selected.key && selected.document?.center && referenceElement.document?.center) {
      const info = documentElements.get(selected.id);
      if (info && !duplicates.has(selected.id) && selected.kind !== 'group') {
        const dx = referenceElement.document.center.x - selected.document.center.x;
        const dy = referenceElement.document.center.y - selected.document.center.y;
        const alignments = [];
        if (Math.abs(dx) > 0.5) alignments.push({ axis: 'x', dx, dy: 0, label: 'horizontal' });
        if (Math.abs(dy) > 0.5) alignments.push({ axis: 'y', dx: 0, dy, label: 'vertical' });
        for (const alignment of alignments) {
          const localDelta = docPointToLocalDelta(selected, { x: alignment.dx, y: alignment.dy });
          const patch = patchForShift(info.element, localDelta);
          if (!patch) continue;
          const newBox = {
            x: selected.document.x + alignment.dx,
            y: selected.document.y + alignment.dy,
            width: selected.document.width,
            height: selected.document.height,
          };
          if (!boxInside(newBox, documentBounds, 0)) continue;
          const alignedFindings = uniqueFindingList.filter((finding) => findingTargetIds(finding).includes(selected.id));
          pushCandidate(candidates, seenFingerprints, {
            maxCandidates,
            type: 'element-alignment',
            title: `Align "${selected.id}" ${alignment.label} centre with "${referenceElement.id}"`,
            explanation: `Align the ${alignment.axis === 'x' ? 'horizontal' : 'vertical'} centre of "${selected.id}" to "${referenceElement.id}" by (${round(alignment.dx)}, ${round(alignment.dy)}) document units. Element ids are preserved.`,
            targetIds: [selected.id],
            targetKeys: [selected.key],
            ops: [{ op: 'update', id: selected.id, patch }],
            resolvedFindings: alignedFindings,
            baseRevision,
            requestIdPrefix,
            limitations: ['Alignment uses measured bounding-box centres; simulation and operator preview are required.'],
          });
        }
      }
    }
  }

  // Report baseline findings that no candidate is expected to target.
  for (const finding of uniqueFindingList) {
    if (!isHighSeverityFinding(finding) && finding.code !== 'spatial.object-containment') continue;
    const targeted = candidates.some((candidate) => candidate.resolvedFindings.some((entry) => findingSignature(entry) === findingSignature(finding)));
    if (!targeted) addUnresolved(finding);
  }

  return {
    candidates: candidates.slice(0, maxCandidates).map((candidate, index) => ({ ...candidate, order: index })),
    unresolvedFindings,
    summary: {
      generated: candidates.length,
      capped: candidates.length > maxCandidates,
      types: [...new Set(candidates.map((candidate) => candidate.type))],
      supportedTypes: [...SUPPORTED_CORRECTION_TYPES],
      componentId,
      minimumClearance,
    },
    limitations: [...CORRECTION_LIMITATIONS],
  };
}

export function evaluateCorrectionCandidate(input) {
  const baseline = input.baseline;
  const candidate = input.candidate;
  const baselineDocument = baseline.document;
  const candidateDocument = candidate.document;
  const simulation = candidate.simulation || {};
  const reasons = [];
  const addReason = (code, message, data = {}) => reasons.push({ code, message, data });

  if (!simulation.ok) {
    addReason('simulation-rejected', simulation.message || 'Candidate patch failed validation/simulation.', { findings: simulation.findings || [] });
  }
  if (!candidateDocument) addReason('missing-document', 'Simulation did not return a resulting document.');
  if (candidate.patchEnvelope?.baseRevision !== baseline.baseRevision) {
    addReason('revision-mismatch', `Candidate base revision ${candidate.patchEnvelope?.baseRevision} does not match baseline revision ${baseline.baseRevision}.`);
  }
  if (simulation.beforeSnapshot) {
    const beforeRevision = baselineRevisionFromSnapshot(simulation.beforeSnapshot);
    if (beforeRevision !== baseline.baseRevision) {
      addReason('revision-stale', `Current canvas revision ${beforeRevision} differs from proposal baseline revision ${baseline.baseRevision}.`);
    }
    if (baseline.scope && !scopeMatches(baseline.scope, simulation.beforeSnapshot.scope)) {
      addReason('scope-mismatch', 'Production or session scope changed between baseline inspection and candidate simulation.');
    }
    if (simulation.snapshot?.scope && baseline.scope && !scopeMatches(baseline.scope, simulation.snapshot.scope)) {
      addReason('scope-mismatch', 'Candidate simulation result reported a different production or session scope.');
    }
  } else if (baseline.scope && simulation.snapshot?.scope && !scopeMatches(baseline.scope, simulation.snapshot.scope)) {
    addReason('scope-mismatch', 'Candidate simulation result reported a different production or session scope.');
  }
  if (baselineDocument && candidateDocument) {
    const baselineIds = documentElementIds(baselineDocument);
    const candidateIds = documentElementIds(candidateDocument);
    const missing = baselineIds.filter((id) => !candidateIds.includes(id));
    const added = candidateIds.filter((id) => !baselineIds.includes(id));
    if (missing.length > 0 || added.length > 0) {
      addReason('element-identity-changed', 'Candidate changed element identity set; corrections must preserve element identities.', { missing, added });
    }
  }

  const baseResults = baseline.expectationsReport?.results || [];
  const candidateResults = candidate.expectationsReport?.results || [];
  const candidateResultById = new Map(candidateResults.map((result) => [result.id, result]));
  const missingExpectationResults = [];
  if (baseResults.length > 0 && candidateResults.length === 0) {
    addReason('expectations-not-evaluated', 'Candidate expectations report is missing; mandatory expectations cannot disappear from evaluation.', { expectedIds: baseResults.map((result) => result.id) });
  } else {
    for (const result of baseResults) {
      if (!candidateResultById.has(result.id)) {
        missingExpectationResults.push({ id: result.id, baselineStatus: result.status, candidateStatus: 'missing' });
      }
    }
    if (missingExpectationResults.length > 0) {
      addReason('expectation-missing', `${missingExpectationResults.length} baseline expectation result(s) disappeared from candidate evaluation.`, { missing: missingExpectationResults });
    }
  }
  const semanticRegressions = [];
  for (const result of baseResults) {
    if (result.status !== 'passed') continue;
    const after = candidateResultById.get(result.id);
    if (!after || after.status !== 'passed') {
      semanticRegressions.push({ id: result.id, baselineStatus: result.status, candidateStatus: after?.status || 'missing', reason: 'previously passing expectation regressed' });
    }
  }
  const immutableFailures = [];
  for (const expectation of baseline.expectations || []) {
    if (expectation.immutable !== true) continue;
    const after = candidateResultById.get(expectation.id);
    if (!after || after.status !== 'passed') {
      immutableFailures.push({ id: expectation.id, candidateStatus: after?.status || 'missing', message: after?.message || 'immutable expectation result missing' });
    }
  }
  for (const failure of semanticRegressions) addReason('semantic-regression', `Expectation "${failure.id}" regressed from ${failure.baselineStatus} to ${failure.candidateStatus}.`, failure);
  for (const failure of immutableFailures) addReason('immutable-semantic-constraint', `Immutable expectation "${failure.id}" is not passed by candidate (${failure.candidateStatus}).`, failure);

  let intentReport = null;
  let intentModifications = null;
  if (baseline.intentContract && baselineDocument && candidateDocument) {
    intentReport = candidate.intentReport || evaluateVisualIntent({
      document: candidateDocument,
      contract: baseline.intentContract,
      spatialReport: candidate.spatialReport || null,
      timelineReport: candidate.timelineReport || null,
      source: 'correction-candidate',
    });
    const declaredRequirementIds = [
      ...(baseline.intentContract.requiredElements || []).map((entry) => entry.requirementId),
      ...(baseline.intentContract.requiredLabels || []).map((entry) => entry.requirementId),
      ...(baseline.intentContract.requiredRelationships || []).map((entry) => entry.requirementId),
      ...(baseline.intentContract.requiredMotion || []).map((entry) => entry.requirementId),
      ...(baseline.intentContract.requiredAnimationProperties || []).map((entry) => entry.requirementId),
      ...(baseline.intentContract.traversal || []).map((entry) => entry.requirementId),
      ...(baseline.intentContract.associations || []).map((entry) => entry.requirementId),
      ...(baseline.intentContract.immutableConstraints || []).filter((entry) => typeof entry === 'object').map((entry) => entry.id),
    ].filter(Boolean);
    const resultById = new Map((intentReport.results || []).map((result) => [result.id, result]));
    const missingIntentResults = declaredRequirementIds.filter((id) => !resultById.has(id));
    if (missingIntentResults.length > 0) {
      addReason('intent-constraint-missing', `${missingIntentResults.length} mandatory intent constraint(s) disappeared from candidate evaluation.`, { missing: missingIntentResults });
    }
    const mandatoryResults = (intentReport.results || []).filter((result) => result.immutable !== false);
    const failedIntent = mandatoryResults.filter((result) => result.status === 'failed');
    const unknownIntent = mandatoryResults.filter((result) => result.status === 'unknown' || result.status === 'unsupported');
    if (failedIntent.length > 0) {
      addReason('intent-constraint-failed', `Candidate violates ${failedIntent.length} mandatory visual intent constraint(s).`, {
        failures: failedIntent.map((result) => ({ id: result.id, category: result.category, message: result.message })),
      });
    }
    if (unknownIntent.length > 0) {
      addReason('intent-measurement-unknown', `Candidate has ${unknownIntent.length} unmeasured mandatory intent constraint(s); unknown is not accepted as preserved.`, {
        unknown: unknownIntent.map((result) => ({ id: result.id, category: result.category, message: result.message })),
      });
    }
    intentModifications = evaluateIntentModifications({ baselineDocument, candidateDocument, contract: baseline.intentContract });
    if (!intentModifications.allowed) {
      addReason('intent-modification-not-allowed', `Candidate makes ${intentModifications.violations.length} disallowed modification(s) under the visual intent contract.`, { violations: intentModifications.violations });
    }
  }

  const baseFindings = qualityFindings(baseline.qualityReport);
  const candidateFindings = qualityFindings(candidate.qualityReport);
  const baseKeys = new Set(baseFindings.map(findingSignature));
  const candidateKeys = new Set(candidateFindings.map(findingSignature));
  const newBoundaryViolations = boundaryFindings(candidate.qualityReport).filter((finding) => !baseKeys.has(findingSignature(finding)));
  if (newBoundaryViolations.length > 0) {
    addReason('new-boundary-violation', `Candidate introduces ${newBoundaryViolations.length} new boundary violation(s).`, { findings: newBoundaryViolations });
  }
  const newHighSeverityConflicts = candidateFindings.filter((finding) => isHighSeverityFinding(finding) && !baseKeys.has(findingSignature(finding)));
  if (newHighSeverityConflicts.length > 0) {
    addReason('new-high-severity-conflict', `Candidate introduces ${newHighSeverityConflicts.length} new high-severity finding(s).`, { findings: newHighSeverityConflicts });
  }

  const resolvedFindings = baseFindings.filter((finding) => !candidateKeys.has(findingSignature(finding)));
  const introducedFindings = candidateFindings.filter((finding) => !baseKeys.has(findingSignature(finding)));
  const remainingFindings = candidateFindings.filter(isHighSeverityFinding);
  const semanticFailures = semanticFailureSummary(candidate.expectationsReport);
  const baselineSemanticFailures = semanticFailureSummary(baseline.expectationsReport);
  const semanticUnknown = (candidate.expectationsReport?.results || [])
    .filter((result) => result.status === 'unsupported')
    .map((result) => ({ id: result.id, type: result.type, severity: result.severity || 'warning', message: result.message }));
  const baselineSemanticUnknown = (baseline.expectationsReport?.results || [])
    .filter((result) => result.status === 'unsupported');
  const baseWeighted = baseFindings.filter(isHighSeverityFinding).reduce((sum, finding) => sum + severityWeight(finding), 0);
  const candidateWeighted = remainingFindings.reduce((sum, finding) => sum + severityWeight(finding), 0);
  const resolvedWeighted = resolvedFindings.filter(isHighSeverityFinding).reduce((sum, finding) => sum + severityWeight(finding), 0);
  const introducedWeighted = introducedFindings.filter(isHighSeverityFinding).reduce((sum, finding) => sum + severityWeight(finding), 0);
  const measurableImprovement = resolvedFindings.length > 0
    || candidateWeighted < baseWeighted
    || (semanticFailures.length + semanticUnknown.length) < (baselineSemanticFailures.length + baselineSemanticUnknown.length);
  if (reasons.length === 0 && !measurableImprovement) {
    addReason('no-measurable-improvement', 'Candidate did not resolve findings, reduce remaining severity or improve semantic expectations.');
  }
  const accepted = reasons.length === 0;
  return {
    accepted,
    rejectionReasons: reasons,
    status: accepted ? 'accepted' : 'rejected',
    resolvedFindings: resolvedFindings.map((finding) => ({ code: finding.code, severity: finding.severity || 'info', message: finding.message || '' })),
    introducedFindings: introducedFindings.map((finding) => ({ code: finding.code, severity: finding.severity || 'info', message: finding.message || '' })),
    newBoundaryViolations,
    newHighSeverityConflicts,
    remainingUnresolvedFindings: [
      ...remainingFindings.map((finding) => ({ code: finding.code, severity: finding.severity || 'warning', message: finding.message || '' })),
      ...semanticFailures.map((failure) => ({ code: 'semantic.expectation.failed', severity: failure.severity, message: `${failure.id}: ${failure.message}`, expectationId: failure.id })),
      ...semanticUnknown.map((failure) => ({ code: 'semantic.expectation.unknown', severity: failure.severity, message: `${failure.id}: ${failure.message}`, expectationId: failure.id })),
    ],
    semanticPreservation: {
      passed: semanticRegressions.length === 0 && immutableFailures.length === 0,
      semanticRegressions,
      immutableFailures,
      missingExpectations: missingExpectationResults,
      baselinePassed: baseResults.filter((result) => result.status === 'passed').length,
      candidatePassed: candidateResults.filter((result) => result.status === 'passed').length,
    },
    intentPreservation: baseline.intentContract ? {
      contractId: baseline.intentContract.id,
      contractFingerprint: baseline.intentContract.fingerprint || null,
      status: intentReport?.status || 'unknown',
      summary: intentReport?.summary || null,
      modifications: intentModifications,
    } : null,
    metrics: {
      resolvedCount: resolvedFindings.length,
      introducedCount: introducedFindings.length,
      remainingHighSeverityCount: remainingFindings.length,
      semanticFailedCount: semanticFailures.length,
      semanticUnknownCount: semanticUnknown.length,
      resolvedWeighted,
      introducedWeighted,
      remainingWeighted: candidateWeighted,
      baselineWeighted: baseWeighted,
    },
  };
}

export function rankCorrectionCandidates(candidates) {
  const survivors = candidates.filter((candidate) => candidate.acceptance?.accepted === true).slice();
  survivors.sort((left, right) => {
    const leftMetrics = left.acceptance.metrics;
    const rightMetrics = right.acceptance.metrics;
    const leftImmutableFailures = left.acceptance.semanticPreservation.immutableFailures.length + left.acceptance.semanticPreservation.semanticRegressions.length;
    const rightImmutableFailures = right.acceptance.semanticPreservation.immutableFailures.length + right.acceptance.semanticPreservation.semanticRegressions.length;
    return leftImmutableFailures - rightImmutableFailures
      || leftMetrics.introducedWeighted - rightMetrics.introducedWeighted
      || rightMetrics.resolvedWeighted - leftMetrics.resolvedWeighted
      || leftMetrics.remainingWeighted - rightMetrics.remainingWeighted
      || leftMetrics.remainingHighSeverityCount - rightMetrics.remainingHighSeverityCount
      || (left.order ?? 0) - (right.order ?? 0)
      || String(left.id).localeCompare(String(right.id));
  });
  return survivors.map((candidate, index) => ({
    ...candidate,
    rank: index + 1,
    rankKey: {
      immutableFailures: candidate.acceptance.semanticPreservation.immutableFailures.length + candidate.acceptance.semanticPreservation.semanticRegressions.length,
      introducedWeighted: candidate.acceptance.metrics.introducedWeighted,
      resolvedWeighted: candidate.acceptance.metrics.resolvedWeighted,
      remainingWeighted: candidate.acceptance.metrics.remainingWeighted,
      remainingHighSeverityCount: candidate.acceptance.metrics.remainingHighSeverityCount,
      order: candidate.order ?? 0,
    },
  }));
}

function normalizeBaseline(input) {
  const timelineReport = input.timelineReport || null;
  const expectations = Array.isArray(input.expectations) ? input.expectations : [];
  const expectationsReport = input.expectationsReport || (timelineReport && expectations.length > 0
    ? evaluateSpatialExpectations(timelineReport, expectations, { source: 'correction-baseline' })
    : null);
  const qualityReport = input.qualityReport || buildVisualQualityReport(input.spatialReport, {
    timelineReport,
    expectationsReport,
  });
  return {
    document: input.document,
    spatialReport: input.spatialReport,
    timelineReport,
    expectations,
    expectationsReport,
    qualityReport,
    baseRevision: input.baseRevision,
    scope: input.scope || null,
    stageRevision: Number.isFinite(input.stageRevision) ? input.stageRevision : null,
    intentContract: input.intentContract || null,
    intentReport: input.intentReport || null,
  };
}

function measuredCandidate(input) {
  const timelineReport = input.timelineReport || null;
  const expectations = Array.isArray(input.expectations) ? input.expectations : [];
  const expectationsReport = input.expectationsReport || (timelineReport && expectations.length > 0
    ? evaluateSpatialExpectations(timelineReport, expectations, { source: 'correction-candidate' })
    : null);
  const qualityReport = input.qualityReport || buildVisualQualityReport(input.spatialReport, {
    timelineReport,
    expectationsReport,
  });
  return {
    document: input.document,
    spatialReport: input.spatialReport,
    timelineReport,
    expectations,
    expectationsReport,
    qualityReport,
  };
}

export async function runCorrectionProposalEngine(options) {
  if (typeof options?.simulateCandidate !== 'function') throw new Error('runCorrectionProposalEngine requires simulateCandidate');
  if (typeof options?.measureCandidate !== 'function') throw new Error('runCorrectionProposalEngine requires measureCandidate');
  const baseline = normalizeBaseline(options);
  const baselineStageRevision = Number.isFinite(options.stageRevision) ? options.stageRevision : baseline.stageRevision;
  const maxCandidates = clamp(Number.isFinite(options.maxCandidates) ? Math.trunc(options.maxCandidates) : MAX_CORRECTION_CANDIDATES, 1, MAX_CORRECTION_CANDIDATES);
  const maxIterations = clamp(Number.isFinite(options.maxIterations) ? Math.trunc(options.maxIterations) : 1, 1, MAX_CORRECTION_ITERATIONS);
  const maxOps = clamp(Number.isFinite(options.maxOps) ? Math.trunc(options.maxOps) : MAX_CORRECTION_OPS, 1, MAX_CORRECTION_OPS);
  const requestPrefix = options.requestPrefix || `correction-r${baseline.baseRevision}`;
  const seenDocuments = new Map();
  const baselineFingerprint = stableDocumentFingerprint(baseline.document);
  seenDocuments.set(baselineFingerprint, 'baseline');
  const records = [];
  const unresolvedFindings = [];
  const seenUnresolved = new Set();
  const addUnresolved = (finding) => {
    const signature = findingSignature(finding);
    if (seenUnresolved.has(signature)) return;
    seenUnresolved.add(signature);
    unresolvedFindings.push({ ...finding, signature });
  };
  for (const finding of qualityFindings(baseline.qualityReport).filter(isHighSeverityFinding)) addUnresolved(finding);
  for (const failure of semanticFailureSummary(baseline.expectationsReport)) addUnresolved({ code: 'semantic.expectation.failed', elementId: failure.id, message: `${failure.id}: ${failure.message}`, semantic: true });
  let iterationsUsed = 0;
  let generatedCount = 0;
  let rejectedDuplicates = 0;
  let oscillationDetections = 0;
  let frontier = null;

  for (let round = 0; round < maxIterations; round += 1) {
    const remainingBudget = maxCandidates - records.length;
    if (remainingBudget <= 0) break;
    const source = round === 0
      ? baseline
      : frontier
        ? {
          document: frontier.document,
          spatialReport: frontier.spatialReport,
          timelineReport: frontier.timelineReport,
          expectationsReport: frontier.expectationsReport,
          qualityReport: frontier.qualityReport,
          baseRevision: baseline.baseRevision,
          scope: baseline.scope,
          expectations: baseline.expectations,
          intentContract: baseline.intentContract,
          intentReport: baseline.intentReport,
        }
        : null;
    if (!source) break;
    iterationsUsed += 1;
    const prefixOps = round === 0 ? [] : frontier.ops;
    const generated = generateCorrectionCandidates({
      document: source.document,
      spatialReport: source.spatialReport,
      timelineReport: source.timelineReport,
      qualityReport: source.qualityReport,
      expectationsReport: source.expectationsReport,
      expectations: baseline.expectations,
      baseRevision: baseline.baseRevision,
      requestIdPrefix: `${requestPrefix}-r${round + 1}`,
      maxCandidates: remainingBudget,
      minimumClearance: options.minimumClearance,
      selectedElementKey: round === 0 ? options.selectedElementKey : options.selectedElementKey,
      referenceKey: options.referenceKey,
    });
    if (generated.candidates.length === 0) break;
    let roundBest = null;
    for (const generatedCandidate of generated.candidates) {
      const combinedOps = [...prefixOps, ...generatedCandidate.ops];
      if (combinedOps.length > maxOps) {
        const record = {
          ...generatedCandidate,
          iteration: round + 1,
          ops: combinedOps,
          patchEnvelope: { ...generatedCandidate.patchEnvelope, ops: combinedOps },
          status: 'rejected',
          accepted: false,
          simulation: null,
          measurement: null,
          acceptance: {
            accepted: false,
            rejectionReasons: [{ code: 'candidate-op-budget', message: `Combined candidate exceeds ${maxOps} operations.` }],
            resolvedFindings: [],
            introducedFindings: [],
            remainingUnresolvedFindings: [],
            semanticPreservation: { passed: false, semanticRegressions: [], immutableFailures: [], baselinePassed: 0, candidatePassed: 0 },
            metrics: { resolvedCount: 0, introducedCount: 0, remainingHighSeverityCount: 0, semanticFailedCount: 0, resolvedWeighted: 0, introducedWeighted: 0, remainingWeighted: 0, baselineWeighted: 0 },
          },
        };
        records.push(record);
        continue;
      }
      const patchEnvelope = {
        ...generatedCandidate.patchEnvelope,
        requestId: sanitizeRequestId(`${requestPrefix}-r${round + 1}-${records.length + 1}-${generatedCandidate.type}`),
        ops: cloneJson(combinedOps),
      };
      const candidate = {
        ...generatedCandidate,
        iteration: round + 1,
        ops: cloneJson(combinedOps),
        patchEnvelope,
        order: records.length,
      };
      generatedCount += 1;
      let simulation = null;
      let measurement = null;
      let resultingDocument = null;
      try {
        simulation = await options.simulateCandidate(candidate, baseline);
      } catch (error) {
        simulation = { ok: false, message: error instanceof Error ? error.message : String(error), findings: [] };
      }
      candidate.simulation = {
        ok: simulation?.ok === true,
        message: simulation?.message || '',
        findings: simulation?.findings || [],
        beforeSnapshot: simulation?.beforeSnapshot || null,
        snapshot: simulation?.snapshot || null,
      };
      if (simulation?.ok) {
        resultingDocument = simulation.resultingDocument || null;
        if (resultingDocument) {
          const fingerprint = stableDocumentFingerprint(resultingDocument);
          if (seenDocuments.has(fingerprint)) {
            const previous = seenDocuments.get(fingerprint);
            if (previous === 'baseline') oscillationDetections += 1;
            else rejectedDuplicates += 1;
            candidate.acceptance = {
              accepted: false,
              rejectionReasons: [{ code: previous === 'baseline' ? 'oscillation-detected' : 'repeated-candidate-document', message: `Candidate resulting document matches ${previous}; rejecting repeated/oscillating proposal.` }],
              resolvedFindings: [],
              introducedFindings: [],
              remainingUnresolvedFindings: [],
              semanticPreservation: { passed: false, semanticRegressions: [], immutableFailures: [], baselinePassed: 0, candidatePassed: 0 },
              metrics: { resolvedCount: 0, introducedCount: 0, remainingHighSeverityCount: 0, semanticFailedCount: 0, resolvedWeighted: 0, introducedWeighted: 0, remainingWeighted: 0, baselineWeighted: 0 },
            };
            candidate.status = 'rejected';
            candidate.accepted = false;
            records.push(candidate);
            continue;
          }
          seenDocuments.set(fingerprint, `candidate:${candidate.id}`);
          try {
            measurement = await options.measureCandidate(resultingDocument, candidate, baseline);
          } catch (error) {
            measurement = null;
            candidate.acceptance = {
              accepted: false,
              rejectionReasons: [{ code: 'measurement-failed', message: error instanceof Error ? error.message : String(error) }],
              resolvedFindings: [],
              introducedFindings: [],
              remainingUnresolvedFindings: [],
              semanticPreservation: { passed: false, semanticRegressions: [], immutableFailures: [], baselinePassed: 0, candidatePassed: 0 },
              metrics: { resolvedCount: 0, introducedCount: 0, remainingHighSeverityCount: 0, semanticFailedCount: 0, resolvedWeighted: 0, introducedWeighted: 0, remainingWeighted: 0, baselineWeighted: 0 },
            };
            candidate.status = 'rejected';
            candidate.accepted = false;
            records.push(candidate);
            continue;
          }
        }
      }
      candidate.measurement = measurement ? {
        spatialReport: measurement.spatialReport,
        timelineReport: measurement.timelineReport || null,
        expectationsReport: measurement.expectationsReport || null,
        qualityReport: measurement.qualityReport,
        qualitySummary: measurement.qualityReport?.summary || null,
        documentFingerprint: resultingDocument ? stableDocumentFingerprint(resultingDocument) : null,
      } : null;
      const normalizedCandidate = measurement
        ? measuredCandidate({
          document: resultingDocument,
          spatialReport: measurement.spatialReport,
          timelineReport: measurement.timelineReport,
          expectationsReport: measurement.expectationsReport,
          qualityReport: measurement.qualityReport,
          expectations: baseline.expectations,
        })
        : { document: resultingDocument, spatialReport: null, timelineReport: null, expectationsReport: null, qualityReport: null };
      candidate.acceptance = evaluateCorrectionCandidate({
        baseline,
        candidate: {
          ...normalizedCandidate,
          patchEnvelope,
          simulation: {
            ok: simulation?.ok === true,
            message: simulation?.message || '',
            findings: simulation?.findings || [],
            beforeSnapshot: simulation?.beforeSnapshot || null,
            snapshot: simulation?.snapshot || null,
          },
        },
      });
      if (measurement) {
        candidate.document = resultingDocument;
        candidate.spatialReport = measurement.spatialReport;
        candidate.timelineReport = measurement.timelineReport || null;
        candidate.expectationsReport = measurement.expectationsReport || null;
        candidate.qualityReport = measurement.qualityReport;
      }
      candidate.accepted = candidate.acceptance.accepted;
      candidate.status = candidate.accepted ? 'accepted' : 'rejected';
      records.push(candidate);
      if (candidate.accepted) {
        if (!roundBest || candidate.acceptance.metrics.resolvedWeighted > roundBest.acceptance.metrics.resolvedWeighted
          || (candidate.acceptance.metrics.resolvedWeighted === roundBest.acceptance.metrics.resolvedWeighted
            && candidate.acceptance.metrics.remainingWeighted < roundBest.acceptance.metrics.remainingWeighted)) {
          roundBest = candidate;
        }
      }
    }
    for (const finding of generated.unresolvedFindings || []) addUnresolved(finding);
    if (roundBest && round + 1 < maxIterations && records.length < maxCandidates) {
      frontier = roundBest;
    } else {
      break;
    }
  }

  const accepted = records.filter((record) => record.accepted);
  const ranked = rankCorrectionCandidates(accepted);
  const rankedById = new Map(ranked.map((entry) => [entry.id, entry]));
  const publicRecords = records.map((record) => {
    const rankedEntry = rankedById.get(record.id);
    return {
      id: record.id,
      iteration: record.iteration,
      type: record.type,
      title: record.title,
      explanation: record.explanation,
      targetIds: record.targetIds,
      targetKeys: record.targetKeys,
      ops: record.ops,
      patchEnvelope: record.patchEnvelope,
      resolvedFindings: record.resolvedFindings,
      expectedResolvedFindingKeys: record.expectedResolvedFindingKeys,
      limitations: record.limitations,
      approximate: true,
      automatic: false,
      status: record.status,
      accepted: record.accepted,
      rank: rankedEntry?.rank ?? null,
      rankKey: rankedEntry?.rankKey ?? null,
      simulation: record.simulation,
      measurement: record.measurement ? {
        documentFingerprint: record.measurement.documentFingerprint,
        qualitySummary: record.measurement.qualitySummary,
        spatialSummary: record.measurement.spatialReport ? {
          diagnostics: (record.measurement.spatialReport.diagnostics || []).map((finding) => ({ code: finding.code, severity: finding.severity })),
          relationships: (record.measurement.spatialReport.relationships || [])
            .filter((relationship) => ['text-to-text-overlap', 'text-to-object-overlap', 'object-overlap', 'contains'].includes(relationship.type))
            .map((relationship) => ({ type: relationship.type, classification: relationship.classification, confirmedVisibleInterference: relationship.confirmedVisibleInterference === true })),
        } : null,
      } : null,
      acceptance: record.acceptance,
      measurementDocument: record.document || null,
    };
  });
  const rankedPublic = publicRecords
    .filter((record) => record.accepted)
    .sort((left, right) => left.rank - right.rank);
  const selectedProposal = rankedPublic[0] || null;
  const remaining = selectedProposal
    ? selectedProposal.acceptance.remainingUnresolvedFindings
    : publicRecords.flatMap((record) => record.acceptance.rejectionReasons.map((reason) => ({ code: reason.code, severity: 'warning', message: reason.message })));
  const report = {
    schemaVersion: CORRECTION_REPORT_SCHEMA_VERSION,
    reportType: CORRECTION_REPORT_TYPE,
    engine: CORRECTION_ENGINE_NAME,
    status: selectedProposal ? 'proposals-ready' : 'unresolved',
    baseline: {
      documentId: baseline.document?.id ?? null,
      baseRevision: baseline.baseRevision,
      scope: baseline.scope,
      stageRevision: baselineStageRevision,
      fingerprint: baselineFingerprint,
      qualitySummary: baseline.qualityReport?.summary || null,
      semanticSummary: baseline.expectationsReport?.summary || { total: 0, passed: 0, failed: 0, unsupported: 0 },
      expectations: baseline.expectations.map((expectation) => ({ id: expectation.id, type: expectation.type, immutable: expectation.immutable === true })),
      intentContract: baseline.intentContract ? {
        id: baseline.intentContract.id,
        schemaVersion: baseline.intentContract.schemaVersion,
        fingerprint: baseline.intentContract.fingerprint || null,
        summary: baseline.intentReport?.summary || null,
      } : null,
    },
    generation: {
      supportedTypes: [...SUPPORTED_CORRECTION_TYPES],
      maxCandidates,
      maxIterations,
      maxOps,
      iterationsUsed,
      generatedCount,
      evaluatedCount: publicRecords.length,
      acceptedCount: publicRecords.filter((record) => record.accepted).length,
      rejectedCount: publicRecords.filter((record) => !record.accepted).length,
      repeatedCandidatesRejected: rejectedDuplicates,
      oscillationDetections,
      bounded: true,
      automaticPublication: false,
    },
    candidates: publicRecords,
    proposals: rankedPublic.map((record) => ({
      id: record.id,
      rank: record.rank,
      rankKey: record.rankKey,
      type: record.type,
      title: record.title,
      explanation: record.explanation,
      targetIds: record.targetIds,
      ops: record.ops,
      patchEnvelope: record.patchEnvelope,
      resolvedFindings: record.acceptance.resolvedFindings,
      introducedFindings: record.acceptance.introducedFindings,
      remainingUnresolvedFindings: record.acceptance.remainingUnresolvedFindings,
      semanticPreservation: record.acceptance.semanticPreservation,
      metrics: record.acceptance.metrics,
      limitations: record.limitations,
      approximate: true,
      automatic: false,
    })),
    selectedProposalId: selectedProposal?.id ?? null,
    selectedProposal: selectedProposal ? {
      id: selectedProposal.id,
      rank: selectedProposal.rank,
      type: selectedProposal.type,
      title: selectedProposal.title,
      explanation: selectedProposal.explanation,
      targetIds: selectedProposal.targetIds,
      ops: selectedProposal.ops,
      patchEnvelope: selectedProposal.patchEnvelope,
      resolvedFindings: selectedProposal.acceptance.resolvedFindings,
      introducedFindings: selectedProposal.acceptance.introducedFindings,
      remainingUnresolvedFindings: selectedProposal.acceptance.remainingUnresolvedFindings,
      remainingUnresolvedCount: selectedProposal.acceptance.remainingUnresolvedFindings.length,
      semanticPreservation: selectedProposal.acceptance.semanticPreservation,
      beforePreviewDocument: baseline.document,
      afterPreviewDocument: selectedProposal.measurementDocument,
    } : null,
    unresolvedFindings: remaining,
    generationUnresolvedFindings: unresolvedFindings,
    resolvedFindings: selectedProposal ? selectedProposal.acceptance.resolvedFindings : [],
    introducedFindings: selectedProposal ? selectedProposal.acceptance.introducedFindings : [],
    remainingUnresolvedFindings: remaining,
    acceptance: {
      rules: [
        'preserve-immutable-semantic-constraints',
        'preserve-frozen-visual-intent-contract',
        'preserve-element-identities',
        'reject-new-boundary-violations',
        'reject-new-high-severity-conflicts',
        'reject-stale-document-revisions',
        'preserve-production-and-session-scope',
        'operator-acceptance-required-into-pending-preview',
      ],
      operatorAcceptanceRequired: true,
      automaticPublication: false,
      reportOnly: true,
    },
    limitations: [...CORRECTION_LIMITATIONS],
  };
  return report;
}
