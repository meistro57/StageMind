export const SPATIAL_REPORT_SCHEMA_VERSION = 2;
export const SPATIAL_REPORT_TYPE = 'stagemind.canvas.spatial-inspection';
export const SPATIAL_TIMELINE_SCHEMA_VERSION = 1;
export const SPATIAL_TIMELINE_TYPE = 'stagemind.canvas.spatial-timeline';
export const SPATIAL_QUALITY_REPORT_SCHEMA_VERSION = 1;
export const SPATIAL_QUALITY_REPORT_TYPE = 'stagemind.canvas.visual-quality';

const EPSILON = 0.01;
const CONTAINMENT_TOLERANCE = 0.5;
const NEARBY_DISTANCE = 48;
const NEARBY_LIMIT = 5;
const TIMELINE_DEFAULT_INTERVAL_MS = 250;
const TIMELINE_MIN_INTERVAL_MS = 25;
const TIMELINE_MAX_INTERVAL_MS = 5000;
const TIMELINE_DEFAULT_MAX_FRAMES = 24;
const TIMELINE_MAX_FRAMES = 64;
const TIMELINE_MAX_DURATION_MS = 30000;
const DEFAULT_MINIMUM_CLEARANCE = 12;
const MAX_FREE_SPACE_REGIONS = 8;
const SUGGESTED_LABEL_WIDTH = 90;
const SUGGESTED_LABEL_HEIGHT = 28;
const MAX_GRID_CELLS = 6400;
const PATH_SAMPLE_COUNT = 128;
const SEPARATION_CHANGE_THRESHOLD = 2;
const SCALE_ORIGIN_DISPLACEMENT_TOLERANCE = 0.5;

export async function waitForSpatialReady(view = typeof document !== 'undefined' ? document : null) {
  const fonts = view && view.fonts ? view.fonts : null;
  let fontsReady = false;
  let fontsStatus = 'unsupported';
  if (fonts && fonts.ready) {
    try {
      await fonts.ready;
      fontsReady = true;
      fontsStatus = fonts.status || 'loaded';
    } catch {
      fontsStatus = 'error';
    }
  }
  await new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    } else {
      setTimeout(resolve, 0);
    }
  });
  return {
    fontsReady,
    fontsStatus,
    animationFrames: 2,
    settled: true,
    measuredAfterFonts: fontsReady,
  };
}

function round(value, digits = 3) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  const result = Math.round(value * factor) / factor;
  return Object.is(result, -0) ? 0 : result;
}

function roundPoint(point, digits = 3) {
  return { x: round(point.x, digits), y: round(point.y, digits) };
}

function roundBox(box, digits = 3) {
  if (!box) return null;
  return {
    x: round(box.x, digits),
    y: round(box.y, digits),
    width: round(box.width, digits),
    height: round(box.height, digits),
  };
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function expandBox(box, amount) {
  return {
    x: box.x - amount,
    y: box.y - amount,
    width: box.width + amount * 2,
    height: box.height + amount * 2,
  };
}

function pointInBox(point, box) {
  return point.x >= box.x - EPSILON
    && point.y >= box.y - EPSILON
    && point.x <= box.x + box.width + EPSILON
    && point.y <= box.y + box.height + EPSILON;
}

function pointToBoxDistance(point, box) {
  const dx = Math.max(box.x - point.x, 0, point.x - (box.x + box.width));
  const dy = Math.max(box.y - point.y, 0, point.y - (box.y + box.height));
  return Math.hypot(dx, dy);
}

function pointToSegmentDistance(point, start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared <= EPSILON) return Math.hypot(point.x - start.x, point.y - start.y);
  const t = clamp(((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared, 0, 1);
  const projected = { x: start.x + t * dx, y: start.y + t * dy };
  return Math.hypot(point.x - projected.x, point.y - projected.y);
}

function boxSignedClearance(a, b) {
  const overlap = boxIntersection(a, b);
  if (!overlap) return boxDistance(a, b);
  return -Math.min(overlap.width, overlap.height);
}

function invertAffineMatrix(matrix) {
  if (!Array.isArray(matrix) || matrix.length !== 6) return null;
  const [a, b, c, d, e, f] = matrix;
  const determinant = a * d - b * c;
  if (!Number.isFinite(determinant) || Math.abs(determinant) <= EPSILON) return null;
  return {
    a: d / determinant,
    b: -b / determinant,
    c: -c / determinant,
    d: a / determinant,
    e: (c * f - d * e) / determinant,
    f: (b * e - a * f) / determinant,
  };
}

function effectiveOpacity(group, svg) {
  let value = 1;
  let node = group;
  while (node && node !== svg) {
    let opacity = 1;
    try {
      if (typeof getComputedStyle === 'function') {
        const style = getComputedStyle(node);
        const parsedStyle = Number.parseFloat(style.opacity || '');
        if (Number.isFinite(parsedStyle)) opacity = parsedStyle;
      }
    } catch {
      opacity = 1;
    }
    if (opacity === 1 && node.getAttribute) {
      const attr = node.getAttribute('opacity');
      if (attr !== null) {
        const parsedAttr = Number.parseFloat(attr);
        if (Number.isFinite(parsedAttr)) opacity = parsedAttr;
      }
    }
    value *= opacity;
    node = node.parentElement;
  }
  return clamp(value, 0, 1);
}

function measurePathSamples(pathNode, documentMatrix) {
  if (!pathNode || typeof pathNode.getTotalLength !== 'function' || typeof pathNode.getPointAtLength !== 'function') return null;
  let totalLength = 0;
  try {
    totalLength = pathNode.getTotalLength();
  } catch {
    return null;
  }
  if (!Number.isFinite(totalLength) || totalLength <= 0) return null;
  const points = [];
  const count = PATH_SAMPLE_COUNT;
  try {
    for (let index = 0; index < count; index += 1) {
      const distance = count === 1 ? 0 : (totalLength * index) / (count - 1);
      const point = pathNode.getPointAtLength(distance);
      const transformed = transformPoint(documentMatrix, point.x, point.y);
      points.push([round(transformed.x), round(transformed.y)]);
    }
  } catch {
    return null;
  }
  return {
    length: round(totalLength),
    sampleCount: points.length,
    points,
    method: 'SVGGeometryElement.getPointAtLength',
    confidence: 'approximate-sampled-path',
    note: 'Sampled for generic path proximity checks; not an exact continuous curve representation.',
  };
}


function documentPointToGeometryLocal(geometry, docPoint) {
  if (!geometry || !geometry.documentMatrix || !docPoint) return null;
  const inverse = invertAffineMatrix(matrixArray(geometry.documentMatrix));
  if (!inverse) return null;
  return {
    x: inverse.a * docPoint.x + inverse.c * docPoint.y + inverse.e,
    y: inverse.b * docPoint.x + inverse.d * docPoint.y + inverse.f,
  };
}

function nativePointInFill(geometry, docPoint) {
  if (!geometry || !geometry.visual || geometry.kind === 'text') return null;
  if (typeof geometry.visual.isPointInFill !== 'function') return null;
  const local = documentPointToGeometryLocal(geometry, docPoint);
  if (!local) return null;
  try {
    const point = typeof DOMPoint === 'function' ? new DOMPoint(local.x, local.y) : local;
    return Boolean(geometry.visual.isPointInFill(point));
  } catch {
    return null;
  }
}

function nativePointInStroke(geometry, docPoint) {
  if (!geometry || !geometry.visual || geometry.kind === 'text') return null;
  if (typeof geometry.visual.isPointInStroke !== 'function') return null;
  const local = documentPointToGeometryLocal(geometry, docPoint);
  if (!local) return null;
  try {
    const point = typeof DOMPoint === 'function' ? new DOMPoint(local.x, local.y) : local;
    return Boolean(geometry.visual.isPointInStroke(point));
  } catch {
    return null;
  }
}

function nativeOutlinePoints(geometry, count = 48) {
  if (!geometry || !geometry.visual || geometry.kind === 'text') return null;
  if (geometry.cachedOutline) return geometry.cachedOutline;
  const visual = geometry.visual;
  if (typeof visual.getTotalLength !== 'function' || typeof visual.getPointAtLength !== 'function') return null;
  let length = 0;
  try {
    length = visual.getTotalLength();
  } catch {
    return null;
  }
  if (!Number.isFinite(length) || length <= 0) return null;
  const points = [];
  try {
    for (let index = 0; index < count; index += 1) {
      const distance = count === 1 ? 0 : (length * index) / (count - 1);
      const local = visual.getPointAtLength(distance);
      const doc = transformPoint(geometry.documentMatrix, local.x, local.y);
      if (Number.isFinite(doc.x) && Number.isFinite(doc.y)) points.push({ x: doc.x, y: doc.y });
    }
  } catch {
    return null;
  }
  if (points.length === 0) return null;
  geometry.cachedOutline = points;
  return points;
}

function gridSamplePoints(box, divisions = 5) {
  if (!finiteBox(box)) return [];
  const points = [];
  for (let row = 0; row < divisions; row += 1) {
    for (let column = 0; column < divisions; column += 1) {
      const fx = (column + 0.5) / divisions;
      const fy = (row + 0.5) / divisions;
      points.push({
        x: box.x + box.width * fx,
        y: box.y + box.height * fy,
      });
    }
  }
  return points;
}

function nativeStrokeOrFillContact(source, target) {
  if (!source || !target || source.kind === 'text' || target.kind === 'text') return null;
  if (!source.strokeVisible && !source.fillVisible) return null;
  if (!target.strokeVisible && !target.fillVisible) return null;
  const outline = nativeOutlinePoints(source, 48);
  if (!outline) return null;
  for (const point of outline) {
    if (target.strokeVisible) {
      const inStroke = nativePointInStroke(target, point);
      if (inStroke === true) {
        return {
          method: 'SVGGeometryElement.isPointInStroke sampled from source outline',
          sourcePoint: roundPoint(point),
          targetHit: 'stroke',
          sourcePaint: 'stroke',
          targetPaint: 'stroke',
        };
      }
    }
    if (target.fillVisible && source.strokeVisible) {
      const inFill = nativePointInFill(target, point);
      if (inFill === true) {
        return {
          method: 'SVGGeometryElement.isPointInFill target at sampled source outline point',
          sourcePoint: roundPoint(point),
          targetHit: 'fill',
          sourcePaint: 'stroke',
          targetPaint: 'fill',
        };
      }
    }
  }
  return null;
}

function classifyNativeContainment(container, contained, geometryMap) {
  const containerGeometry = geometryMap.get(container.key);
  const uncertainty = [];
  if (container.visibility?.fillVisible !== true) {
    uncertainty.push('container has no visible filled region; bounding-box containment does not demonstrate painted containment');
    return {
      filledRegionContainment: 'not-applicable',
      filledRegionContainmentEvidence: null,
      samplingBased: true,
      exactShapeContainment: false,
      uncertainty,
    };
  }
  if (!containerGeometry || typeof containerGeometry.visual?.isPointInFill !== 'function') {
    uncertainty.push('native isPointInFill is unavailable for the container');
    return {
      filledRegionContainment: 'unsupported',
      filledRegionContainmentEvidence: null,
      samplingBased: true,
      exactShapeContainment: false,
      uncertainty,
    };
  }
  const points = gridSamplePoints(contained.document, 5);
  let tested = 0;
  let allInside = true;
  for (const point of points) {
    const hit = nativePointInFill(containerGeometry, point);
    if (hit === null) continue;
    tested += 1;
    if (!hit) {
      allInside = false;
      break;
    }
  }
  if (tested === 0) {
    uncertainty.push('native container fill sampling returned no supported points');
    return {
      filledRegionContainment: 'unsupported',
      filledRegionContainmentEvidence: null,
      samplingBased: true,
      exactShapeContainment: false,
      uncertainty,
    };
  }
  const confirmed = allInside;
  uncertainty.push('containment samples the contained bounding box at grid points; exact child/glyph geometry is not fully enumerated');
  return {
    filledRegionContainment: confirmed ? 'sample-confirmed' : 'not-demonstrated',
    filledRegionContainmentEvidence: {
      method: 'SVGGeometryElement.isPointInFill for points sampled inside contained bounding box',
      pointsTested: tested,
      allSampledPointsInside: confirmed,
      sampledFrom: 'contained bounding box grid',
    },
    samplingBased: true,
    exactShapeContainment: false,
    uncertainty,
  };
}

function classifyNativePairGeometry(a, b, overlapBox, geometryMap) {
  const geometryA = geometryMap.get(a.key);
  const geometryB = geometryMap.get(b.key);
  const aFill = a.visibility?.fillVisible === true;
  const bFill = b.visibility?.fillVisible === true;
  const bothVisible = a.visibility?.visible !== false && b.visibility?.visible !== false;
  const textInvolved = a.kind === 'text' || b.kind === 'text';
  const uncertainty = [];
  let filledRegionOverlap = 'not-applicable';
  let filledRegionEvidence = null;

  if (aFill && bFill) {
    if (textInvolved) {
      filledRegionOverlap = 'uncertain-text-geometry';
      const geometry = a.kind === 'text' ? geometryB : geometryA;
      const textBox = a.kind === 'text' ? a.document : b.document;
      if (geometry && typeof geometry.visual?.isPointInFill === 'function') {
        const points = gridSamplePoints(overlapBox, 5);
        let tested = 0;
        let insideCount = 0;
        for (const point of points) {
          const hit = nativePointInFill(geometry, point);
          if (hit === null) continue;
          tested += 1;
          if (hit) insideCount += 1;
        }
        if (tested > 0) {
          filledRegionEvidence = {
            method: 'SVGGeometryElement.isPointInFill of non-text object at points sampled in overlap bounding box',
            pointsTested: tested,
            pointsInsideFilledObject: insideCount,
            note: 'Text glyph ink geometry is unavailable; this samples the overlap box against the non-text object fill only.',
          };
        }
      }
      uncertainty.push('text glyph geometry cannot be tested with native isPointInFill/isPointInStroke');
    } else if (geometryA && geometryB && typeof geometryA.visual?.isPointInFill === 'function' && typeof geometryB.visual?.isPointInFill === 'function') {
      let tested = 0;
      let confirmed = null;
      for (const point of gridSamplePoints(overlapBox, 5)) {
        const inA = nativePointInFill(geometryA, point);
        const inB = nativePointInFill(geometryB, point);
        if (inA === null || inB === null) continue;
        tested += 1;
        if (inA && inB) {
          confirmed = point;
          break;
        }
      }
      if (confirmed) {
        filledRegionOverlap = 'sample-confirmed';
        filledRegionEvidence = {
          method: 'SVGGeometryElement.isPointInFill for both elements at sampled point in overlap bounding box',
          point: roundPoint(confirmed),
          pointsTested: tested,
        };
      } else {
        filledRegionOverlap = 'not-demonstrated';
        filledRegionEvidence = {
          method: 'SVGGeometryElement.isPointInFill for both elements at sampled points in overlap bounding box',
          pointsTested: tested,
        };
        uncertainty.push('no sampled point in the bounding-box overlap was inside both filled regions');
      }
    } else {
      filledRegionOverlap = 'unsupported';
      uncertainty.push('native isPointInFill is unavailable for one or both elements');
    }
  } else if (!aFill && !bFill) {
    uncertainty.push('neither element has a visible filled region');
  } else {
    filledRegionOverlap = 'not-applicable';
    uncertainty.push('one element has no visible filled region; filled-region overlap does not apply');
  }

  let strokePathProximity = 'not-demonstrated';
  let strokePathEvidence = null;
  if (textInvolved) {
    const nonTextGeometry = a.kind === 'text' ? geometryB : geometryA;
    const textElement = a.kind === 'text' ? a : b;
    const outline = nonTextGeometry ? nativeOutlinePoints(nonTextGeometry, 48) : null;
    if (outline) {
      const expandedTextBox = expandBox(textElement.document, (nonTextGeometry.strokeWidth || 0) / 2);
      const contact = outline.find((point) => pointInBox(point, expandedTextBox));
      if (contact) {
        strokePathProximity = 'sample-contact';
        strokePathEvidence = {
          method: 'non-text element outline sampled against text bounding box expanded by half stroke width',
          point: roundPoint(contact),
          note: 'Text ink geometry is unavailable; this is a bounding-box/native-outline contact sample, not proof of glyph intersection.',
        };
      } else {
        strokePathProximity = 'not-demonstrated';
        uncertainty.push('non-text outline samples did not enter the text bounding box; hollow/outline bounding-box overlap alone does not establish text interference');
      }
    } else {
      strokePathProximity = 'uncertain-text-geometry';
      uncertainty.push('text glyph geometry cannot be tested with native isPointInFill/isPointInStroke');
    }
  } else if (!geometryA || !geometryB) {
    strokePathProximity = 'unsupported';
    uncertainty.push('native geometry descriptions are unavailable for one or both elements');
  } else {
    const contact = nativeStrokeOrFillContact(geometryA, geometryB) || nativeStrokeOrFillContact(geometryB, geometryA);
    if (contact) {
      strokePathProximity = 'sample-contact';
      strokePathEvidence = {
        ...contact,
        note: 'Contact is established only at sampled outline points, not as a continuous exact intersection.',
      };
    } else {
      strokePathProximity = 'not-demonstrated';
      uncertainty.push('no sampled outline point demonstrated stroke/path contact');
    }
  }

  const filledConfirmed = filledRegionOverlap === 'sample-confirmed';
  const strokeConfirmed = strokePathProximity === 'sample-contact';
  const strokeStrokeConfirmed = Boolean(strokeConfirmed && strokePathEvidence?.targetHit === 'stroke' && strokePathEvidence?.sourcePaint === 'stroke');
  const strokeFillContact = Boolean(strokeConfirmed && strokePathEvidence?.targetHit === 'fill');
  const confirmedVisibleInterference = Boolean(!textInvolved && bothVisible && (filledConfirmed || strokeStrokeConfirmed));
  let classification = 'bbox-overlap-only';
  if (textInvolved) {
    classification = strokeConfirmed
      ? 'text-bbox-outline-contact-sample-uncertain'
      : 'bbox-overlap-candidate-text-geometry-uncertain';
  } else if (filledConfirmed && strokeConfirmed) classification = 'filled-and-stroke-visible-interference';
  else if (filledConfirmed) classification = 'filled-region-overlap-sample-confirmed';
  else if (strokeStrokeConfirmed) classification = 'stroke-path-contact-sample-confirmed';
  else if (strokeFillContact) {
    classification = 'stroke-fill-contact-sample';
    uncertainty.push('a stroked outline passes through a sampled filled region; this may be intentional layering or a connector, so it is not treated as confirmed interference automatically');
  } else if (strokeConfirmed) classification = 'stroke-path-contact-sample';
  else {
    uncertainty.push('bounding boxes overlap, but no visible filled-region overlap or stroke/path contact was demonstrated by native sampling');
  }
  uncertainty.push('native geometry classification uses sampled points/outlines; exact continuous intersection is not mathematically proven');

  return {
    bboxOverlap: true,
    filledRegionOverlap,
    filledRegionEvidence,
    strokePathProximity,
    strokePathEvidence,
    intentionalContainment: false,
    confirmedVisibleInterference,
    classification,
    exactIntersection: false,
    samplingBased: true,
    confidence: confirmedVisibleInterference ? 'native-geometry-sample' : 'candidate-bbox',
    uncertainty,
  };
}

function finiteBox(box) {
  return Boolean(box) && ['x', 'y', 'width', 'height'].every((key) => Number.isFinite(box[key]));
}

function matrixArray(matrix) {
  if (!matrix) return null;
  return [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f].map((value) => round(value, 6));
}

function orientationFromMatrix(matrix) {
  if (!matrix) return null;
  const a = Number(matrix.a);
  const b = Number(matrix.b);
  const c = Number(matrix.c);
  const d = Number(matrix.d);
  if (![a, b, c, d].every((value) => Number.isFinite(value))) return null;
  const rotationDegrees = round((Math.atan2(b, a) * 180) / Math.PI);
  const upright = Math.abs(b) <= 0.001 && Math.abs(c) <= 0.001 && a > 0 && d > 0;
  const labelUpright = Math.abs(((rotationDegrees % 360) + 360) % 360) <= 0.1 || Math.abs((((rotationDegrees % 360) + 360) % 360) - 360) <= 0.1;
  return {
    rotationDegrees,
    upright: upright && labelUpright,
    mirrored: a * d - b * c < 0,
    method: 'document transform matrix rotation and axis alignment',
    confidence: 'measured',
    limitations: ['Orientation is derived from the sampled element transform matrix; text baseline glyph rotation is not separately measured.'],
  };
}

function transformPoint(matrix, x, y) {
  if (!matrix) return { x, y };
  if (typeof DOMPoint === 'function') {
    const point = new DOMPoint(x, y).matrixTransform(matrix);
    return { x: point.x, y: point.y };
  }
  return {
    x: matrix.a * x + matrix.c * y + matrix.e,
    y: matrix.b * x + matrix.d * y + matrix.f,
  };
}

function boundsOfPoints(points) {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const maxX = Math.max(...xs);
  const maxY = Math.max(...ys);
  return {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

function transformBox(localBox, matrix) {
  const corners = [
    { x: localBox.x, y: localBox.y },
    { x: localBox.x + localBox.width, y: localBox.y },
    { x: localBox.x + localBox.width, y: localBox.y + localBox.height },
    { x: localBox.x, y: localBox.y + localBox.height },
  ].map((point) => transformPoint(matrix, point.x, point.y));
  const box = boundsOfPoints(corners);
  const center = transformPoint(matrix, localBox.x + localBox.width / 2, localBox.y + localBox.height / 2);
  return {
    box,
    corners,
    center,
  };
}

function relativeToSvgRoot(element, svg) {
  if (!element || typeof element.getCTM !== 'function') return null;
  let ctm = null;
  try {
    ctm = element.getCTM();
  } catch {
    return null;
  }
  if (!ctm) return null;
  try {
    if (typeof svg.getCTM === 'function') {
      const rootCtm = svg.getCTM();
      if (rootCtm && typeof rootCtm.inverse === 'function' && typeof rootCtm.multiply === 'function') {
        return rootCtm.inverse().multiply(ctm);
      }
    }
  } catch {
    // The element CTM is still the best available native measurement.
  }
  return ctm;
}

function directSketchGroup(componentGroup) {
  if (!componentGroup) return null;
  for (const child of Array.from(componentGroup.children || [])) {
    if (child.tagName && child.tagName.toLowerCase() === 'g') return child;
  }
  return null;
}

function findElementGroup(componentGroup, id) {
  if (!componentGroup) return null;
  const candidates = componentGroup.querySelectorAll('[data-sketch-id]');
  for (const candidate of candidates) {
    if (candidate.getAttribute('data-sketch-id') === id) return candidate;
  }
  return null;
}

function measureNativeGroup(element, svg) {
  if (!element || typeof element.getBBox !== 'function') {
    return { ok: false, reason: 'getBBox unavailable' };
  }
  let local = null;
  try {
    local = element.getBBox();
  } catch {
    return { ok: false, reason: 'getBBox threw' };
  }
  if (!finiteBox(local)) return { ok: false, reason: 'getBBox returned non-finite geometry' };
  const localBox = { x: local.x, y: local.y, width: local.width, height: local.height };
  const documentMatrix = relativeToSvgRoot(element, svg);
  if (!documentMatrix) {
    return { ok: false, reason: 'getCTM unavailable', localBox };
  }
  const documentTransform = transformBox(localBox, documentMatrix);
  let viewportMatrix = null;
  if (typeof element.getScreenCTM === 'function') {
    try {
      viewportMatrix = element.getScreenCTM();
    } catch {
      viewportMatrix = null;
    }
  }
  const viewportTransform = viewportMatrix ? transformBox(localBox, viewportMatrix) : null;
  return {
    ok: true,
    localBox,
    documentMatrix,
    viewportMatrix,
    documentBox: documentTransform.box,
    documentCorners: documentTransform.corners,
    documentCenter: documentTransform.center,
    viewportBox: viewportTransform ? viewportTransform.box : null,
    viewportCorners: viewportTransform ? viewportTransform.corners : null,
    viewportCenter: viewportTransform ? viewportTransform.center : null,
  };
}

function strokeInfoFor(group, element) {
  if (!group || element.kind === 'group') return null;
  const visual = group.querySelector('rect,circle,ellipse,line,polyline,path,text');
  if (!visual) return null;
  let computed = null;
  try {
    computed = typeof getComputedStyle === 'function' ? getComputedStyle(visual) : null;
  } catch {
    computed = null;
  }
  const strokeValue = (computed && computed.stroke) || visual.getAttribute('stroke') || 'none';
  const fillValue = (computed && computed.fill) || visual.getAttribute('fill') || 'none';
  const widthValue = (computed && computed.strokeWidth) || visual.getAttribute('stroke-width') || '0';
  const width = Number.parseFloat(widthValue);
  const hasStroke = strokeValue !== 'none' && strokeValue !== '' && Number.isFinite(width) && width > 0;
  return {
    hasStroke,
    strokeColor: strokeValue,
    fillColor: fillValue,
    width: Number.isFinite(width) ? round(width) : 0,
    method: computed ? 'getComputedStyle' : 'attribute',
    includesStrokeInBBox: false,
  };
}

function boxDistance(a, b) {
  const gapX = Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.width, b.x + b.width));
  const gapY = Math.max(0, Math.max(a.y, b.y) - Math.min(a.y + a.height, b.y + b.height));
  return Math.hypot(gapX, gapY);
}

function boxIntersection(a, b) {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  const width = x2 - x1;
  const height = y2 - y1;
  if (width <= EPSILON || height <= EPSILON) return null;
  return { x: x1, y: y1, width, height, area: width * height };
}

function boxContains(outer, inner, tolerance = CONTAINMENT_TOLERANCE) {
  return inner.x >= outer.x - tolerance
    && inner.y >= outer.y - tolerance
    && inner.x + inner.width <= outer.x + outer.width + tolerance
    && inner.y + inner.height <= outer.y + outer.height + tolerance;
}

function outsideAmounts(box, bounds) {
  return {
    left: Math.max(0, bounds.x - box.x),
    top: Math.max(0, bounds.y - box.y),
    right: Math.max(0, box.x + box.width - (bounds.x + bounds.width)),
    bottom: Math.max(0, box.y + box.height - (bounds.y + bounds.height)),
  };
}

function hasOutsideAmount(amounts) {
  return Math.max(amounts.left, amounts.top, amounts.right, amounts.bottom) > EPSILON;
}

function isAncestorPair(a, b) {
  return a.ancestors.some((ancestor) => ancestor.key === b.key)
    || b.ancestors.some((ancestor) => ancestor.key === a.key);
}

function hasTransform(element) {
  return Boolean(element && element.transform && typeof element.transform === 'object');
}

function componentOffsetFromMatrix(matrix) {
  if (!matrix) return { x: 0, y: 0 };
  return { x: round(matrix.e), y: round(matrix.f) };
}

function readSvgDimensions(svg, visualDocument) {
  let viewBox = null;
  try {
    if (svg.viewBox && svg.viewBox.baseVal && svg.viewBox.baseVal.width > 0) {
      viewBox = {
        x: svg.viewBox.baseVal.x,
        y: svg.viewBox.baseVal.y,
        width: svg.viewBox.baseVal.width,
        height: svg.viewBox.baseVal.height,
      };
    }
  } catch {
    viewBox = null;
  }
  if (!viewBox) {
    const width = Number.parseFloat(svg.getAttribute('width') || '');
    const height = Number.parseFloat(svg.getAttribute('height') || '');
    viewBox = {
      x: 0,
      y: 0,
      width: Number.isFinite(width) ? width : (visualDocument.width || 1280),
      height: Number.isFinite(height) ? height : 0,
    };
  }
  return {
    documentArtboard: { x: viewBox.x, y: viewBox.y, width: viewBox.width, height: viewBox.height },
    viewBox,
  };
}

function readAnimationState(svg, options) {
  let hasAnimation = false;
  try {
    hasAnimation = Boolean(svg.querySelector('animate,animateTransform,animateMotion'));
  } catch {
    hasAnimation = false;
  }
  let currentTimeMs = null;
  let paused = null;
  try {
    if (typeof svg.getCurrentTime === 'function') {
      const current = svg.getCurrentTime();
      if (Number.isFinite(current)) currentTimeMs = round(current * 1000);
    }
  } catch {
    currentTimeMs = null;
  }
  try {
    if (typeof svg.animationsPaused === 'function') paused = Boolean(svg.animationsPaused());
  } catch {
    paused = null;
  }
  const sampleTimeMs = typeof options.sampleTimeMs === 'number' && Number.isFinite(options.sampleTimeMs)
    ? round(options.sampleTimeMs)
    : null;
  const deterministicSample = options.deterministicSample === true || sampleTimeMs !== null;
  return {
    mode: options.reducedMotion ? 'reduced-motion' : 'animated',
    hasAnimation,
    paused: paused === null ? Boolean(options.paused) : paused,
    currentTimeMs,
    sampleTimeMs,
    deterministicSample,
    method: sampleTimeMs !== null
      ? 'SVGSVGElement.pauseAnimations + setCurrentTime'
      : paused
        ? 'SVGSVGElement.pauseAnimations'
        : 'live SMIL playback',
    trajectoryScope: 'single-sampled-frame',
    note: 'Geometry describes one sampled frame, not the complete animation trajectory.',
  };
}

export function measureSpatialScene(svg, visualDocument, options = {}) {
  if (!svg || !visualDocument || !Array.isArray(visualDocument.components)) {
    throw new Error('measureSpatialScene requires a mounted SVG element and a visual document');
  }
  const dimensionInfo = readSvgDimensions(svg, visualDocument);
  const documentArtboard = dimensionInfo.documentArtboard;
  const rootScreenMatrix = typeof svg.getScreenCTM === 'function' ? svg.getScreenCTM() : null;
  let rootRect = null;
  try {
    const rect = svg.getBoundingClientRect();
    rootRect = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  } catch {
    rootRect = null;
  }
  let computedOverflow = { overflowX: 'visible', overflowY: 'visible' };
  try {
    if (typeof getComputedStyle === 'function') {
      const style = getComputedStyle(svg);
      computedOverflow = { overflowX: style.overflowX || style.overflow || 'visible', overflowY: style.overflowY || style.overflow || 'visible' };
    }
  } catch {
    computedOverflow = { overflowX: 'visible', overflowY: 'visible' };
  }
  const svgClipsOverflow = computedOverflow.overflowX !== 'visible' || computedOverflow.overflowY !== 'visible';

  const componentGroups = new Map();
  for (const group of Array.from(svg.querySelectorAll('[data-component-id]'))) {
    componentGroups.set(group.getAttribute('data-component-id'), group);
  }

  const diagnostics = [];
  const relationships = [];
  const nativeGeometryByKey = new Map();
  const components = [];
  const sketchArtboards = [];
  const elements = [];

  const addDiagnostic = (code, severity, message, details = {}) => {
    diagnostics.push({ code, severity, message, ...details });
  };

  for (const component of visualDocument.components) {
    const componentGroup = componentGroups.get(component.id) || null;
    if (componentGroup) {
      const measured = measureNativeGroup(componentGroup, svg);
      if (measured.ok) {
        components.push({
          id: component.id,
          kind: component.kind,
          illustrative: component.illustrative === true,
          documentBounds: {
            ...roundBox(measured.documentBox),
            corners: measured.documentCorners.map((point) => roundPoint(point)),
            center: roundPoint(measured.documentCenter),
          },
          viewportBounds: measured.viewportBox ? {
            ...roundBox(measured.viewportBox),
            corners: measured.viewportCorners.map((point) => roundPoint(point)),
            center: roundPoint(measured.viewportCenter),
          } : null,
          localToDocument: matrixArray(measured.documentMatrix),
          localToViewport: matrixArray(measured.viewportMatrix),
          confidence: measured.viewportMatrix ? 'measured' : 'approximate',
          limitations: measured.viewportMatrix ? [] : ['getScreenCTM unavailable; viewport coordinates omitted'],
        });
      } else {
        components.push({
          id: component.id,
          kind: component.kind,
          illustrative: component.illustrative === true,
          documentBounds: null,
          viewportBounds: null,
          confidence: 'unsupported',
          limitations: [measured.reason],
        });
      }
    } else {
      components.push({
        id: component.id,
        kind: component.kind,
        illustrative: component.illustrative === true,
        documentBounds: null,
        viewportBounds: null,
        confidence: 'unsupported',
        limitations: ['component group not found in mounted SVG'],
      });
    }
    if (component.kind !== 'sketch') continue;

    const sketchWidth = Number.isFinite(component.width) ? component.width : (visualDocument.width || documentArtboard.width || 1280);
    const sketchHeight = Number.isFinite(component.height) ? component.height : 400;
    const sketchGroup = directSketchGroup(componentGroup);
    let sketchBoundsDocument = null;
    let sketchMatrix = null;
    if (sketchGroup) {
      sketchMatrix = relativeToSvgRoot(sketchGroup, svg);
      if (sketchMatrix) {
        const mapped = transformBox({ x: 0, y: 0, width: sketchWidth, height: sketchHeight }, sketchMatrix);
        sketchBoundsDocument = {
          ...roundBox(mapped.box),
          corners: mapped.corners.map((point) => roundPoint(point)),
          center: roundPoint(mapped.center),
        };
        const overhang = outsideAmounts(mapped.box, documentArtboard);
        sketchArtboards.push({
          componentId: component.id,
          width: sketchWidth,
          height: sketchHeight,
          documentBounds: sketchBoundsDocument,
          viewportBounds: (() => {
            if (typeof sketchGroup.getScreenCTM !== 'function') return null;
            const matrix = sketchGroup.getScreenCTM();
            if (!matrix) return null;
            const view = transformBox({ x: 0, y: 0, width: sketchWidth, height: sketchHeight }, matrix);
            return {
              ...roundBox(view.box),
              corners: view.corners.map((point) => roundPoint(point)),
              center: roundPoint(view.center),
            };
          })(),
          localToDocument: matrixArray(sketchMatrix),
          overhangFromDocumentArtboard: {
            left: round(overhang.left),
            top: round(overhang.top),
            right: round(overhang.right),
            bottom: round(overhang.bottom),
          },
          exceedsDocumentViewport: hasOutsideAmount(overhang),
          note: 'Sketch artboard is mapped through renderSketch translate offsets and the component vertical offset.',
        });
        if (hasOutsideAmount(overhang)) {
          addDiagnostic(
            'spatial.sketch-viewport-mismatch',
            'info',
            `Sketch component "${component.id}" maps ${round(overhang.right)} right / ${round(overhang.bottom)} bottom units beyond the document viewport because of renderer layout offsets.`,
            {
              componentId: component.id,
              overhang: {
                left: round(overhang.left),
                top: round(overhang.top),
                right: round(overhang.right),
                bottom: round(overhang.bottom),
              },
              confidence: 'measured',
              readOnly: true,
              note: 'Reported for investigation only; production layout semantics were not changed.',
            },
          );
        }
      }
    }

    const walk = (elementList, parentMeta, basePath) => {
      elementList.forEach((element, index) => {
        const path = `${basePath}[${index}]`;
        const key = `${component.id}:${element.id}`;
        const parentId = parentMeta ? parentMeta.id : null;
        const parentKey = parentMeta ? parentMeta.key : null;
        const ancestors = parentMeta ? [...parentMeta.ancestors, { key: parentMeta.key, id: parentMeta.id, kind: parentMeta.kind }] : [];
        const group = findElementGroup(componentGroup, element.id);
        const meta = { key, id: element.id, kind: element.kind };

        if (!group) {
          elements.push({
            key,
            id: element.id,
            kind: element.kind,
            componentId: component.id,
            path,
            parentId,
            parentKey,
            depth: ancestors.length,
            ancestors,
            local: null,
            document: null,
            viewport: null,
            center: null,
            width: null,
            height: null,
            distanceToArtboardEdges: null,
            distanceToSketchArtboardEdges: null,
            nearby: [],
            text: null,
            stroke: null,
            confidence: 'unsupported',
            limitations: ['matching SVG group not found in mounted document'],
          });
          addDiagnostic('spatial.measurement-unsupported', 'warning', `Element "${element.id}" could not be matched to mounted SVG geometry.`, {
            elementKey: key,
            elementId: element.id,
            componentId: component.id,
            confidence: 'unsupported',
          });
          if (element.kind === 'group') walk(element.children || [], { ...meta, ancestors }, `${path}.children`);
          return;
        }

        const measured = measureNativeGroup(group, svg);
        if (!measured.ok) {
          elements.push({
            key,
            id: element.id,
            kind: element.kind,
            componentId: component.id,
            path,
            parentId,
            parentKey,
            depth: ancestors.length,
            ancestors,
            local: measured.localBox ? roundBox(measured.localBox) : null,
            document: null,
            viewport: null,
            center: null,
            width: null,
            height: null,
            distanceToArtboardEdges: null,
            distanceToSketchArtboardEdges: null,
            nearby: [],
            text: null,
            stroke: null,
            confidence: 'unsupported',
            limitations: [measured.reason],
          });
          addDiagnostic('spatial.measurement-unsupported', 'warning', `Element "${element.id}" geometry is unsupported: ${measured.reason}.`, {
            elementKey: key,
            elementId: element.id,
            componentId: component.id,
            confidence: 'unsupported',
          });
          if (element.kind === 'group') walk(element.children || [], { ...meta, ancestors }, `${path}.children`);
          return;
        }

        const limitations = [
          'getBBox excludes stroke, markers, filters and some text ink extents.',
        ];
        const confidence = measured.viewportMatrix ? 'measured' : 'approximate';
        if (!measured.viewportMatrix) limitations.push('getScreenCTM unavailable; viewport coordinates omitted.');

        const strokeBase = strokeInfoFor(group, element);
        let stroke = null;
        if (strokeBase) {
          let adjustedDocumentBox = null;
          let adjustedViewportBox = null;
          if (strokeBase.hasStroke) {
            const half = strokeBase.width / 2;
            const expanded = {
              x: measured.localBox.x - half,
              y: measured.localBox.y - half,
              width: measured.localBox.width + strokeBase.width,
              height: measured.localBox.height + strokeBase.width,
            };
            const docAdjusted = transformBox(expanded, measured.documentMatrix);
            adjustedDocumentBox = roundBox(docAdjusted.box);
            if (measured.viewportMatrix) {
              const viewAdjusted = transformBox(expanded, measured.viewportMatrix);
              adjustedViewportBox = roundBox(viewAdjusted.box);
            }
          }
          stroke = {
            ...strokeBase,
            halfStroke: round(strokeBase.width / 2),
            adjustedDocumentBounds: adjustedDocumentBox,
            adjustedViewportBounds: adjustedViewportBox,
            approximation: 'half-stroke expansion of the fill bounding box; joins, caps and markers are not exact',
            confidence: strokeBase.hasStroke ? 'approximate' : 'measured',
          };
          if (strokeBase.hasStroke) limitations.push('Stroke-extent bounds are an approximation from half-stroke bbox expansion.');
        }

        let text = null;
        if (element.kind === 'text') {
          const textNode = group.querySelector('text');
          let computedTextLength = null;
          let computedSupported = false;
          if (textNode && typeof textNode.getComputedTextLength === 'function') {
            try {
              const value = textNode.getComputedTextLength();
              if (Number.isFinite(value)) {
                computedTextLength = round(value);
                computedSupported = true;
              }
            } catch {
              computedSupported = false;
            }
          }
          const fontSize = Number.parseFloat((textNode && textNode.getAttribute('font-size')) || '') || element.size || 20;
          const anchor = (textNode && textNode.getAttribute('text-anchor')) || element.align || 'start';
          text = {
            content: element.text,
            fontSize: round(fontSize),
            anchor,
            computedTextLength,
            computedTextLengthSupported: computedSupported,
            bboxWidth: round(measured.localBox.width),
            bboxHeight: round(measured.localBox.height),
            method: computedSupported ? 'getBBox+getComputedTextLength' : 'getBBox only',
            limitations: computedSupported ? [] : ['getComputedTextLength unavailable; text advance width is unmeasured.'],
          };
          if (!computedSupported) limitations.push('getComputedTextLength unavailable; text advance width is unmeasured.');
        }

        let sampledPath = null;
        if (element.kind === 'path') {
          sampledPath = measurePathSamples(group.querySelector('path'), measured.documentMatrix);
          if (sampledPath) limitations.push('Path proximity uses sampled points along the path, not an exact continuous curve.');
        }

        const docBox = measured.documentBox;
        const docCorners = measured.documentCorners;
        const docCenter = measured.documentCenter;
        const viewBox = measured.viewportBox;
        const viewCorners = measured.viewportCorners;
        const viewCenter = measured.viewportCenter;
        const artboardEdges = {
          left: round(docBox.x - documentArtboard.x),
          top: round(docBox.y - documentArtboard.y),
          right: round((documentArtboard.x + documentArtboard.width) - (docBox.x + docBox.width)),
          bottom: round((documentArtboard.y + documentArtboard.height) - (docBox.y + docBox.height)),
        };
        let sketchEdges = null;
        if (sketchBoundsDocument) {
          sketchEdges = {
            left: round(docBox.x - sketchBoundsDocument.x),
            top: round(docBox.y - sketchBoundsDocument.y),
            right: round((sketchBoundsDocument.x + sketchBoundsDocument.width) - (docBox.x + docBox.width)),
            bottom: round((sketchBoundsDocument.y + sketchBoundsDocument.height) - (docBox.y + docBox.height)),
          };
        }
        const opacity = effectiveOpacity(group, svg);
        const fillVisible = Boolean(strokeBase && strokeBase.fillColor && !['none', 'transparent', 'rgba(0, 0, 0, 0)'].includes(strokeBase.fillColor));
        const strokeVisible = Boolean(strokeBase && strokeBase.hasStroke);
        const documentViewportOverflow = outsideAmounts(docBox, documentArtboard);
        const visibility = {
          opacity: round(opacity),
          fillColor: strokeBase ? strokeBase.fillColor : null,
          strokeColor: strokeBase ? strokeBase.strokeColor : null,
          fillVisible,
          strokeVisible,
          visible: opacity > 0.01 && (element.kind === 'group' ? (docBox.width > 0 || docBox.height > 0) : (fillVisible || strokeVisible)),
          fullyInsideDocumentViewport: !hasOutsideAmount(documentViewportOverflow),
          method: 'computed opacity and paint attributes plus measured bounds',
          limitations: ['Paint occlusion and z-order visibility are not evaluated.'],
        };
        if (element.kind !== 'group') {
          const visualNode = Array.from(group.children || []).find((child) => {
            const tag = child.tagName ? child.tagName.toLowerCase() : '';
            return tag && !tag.startsWith('animate');
          }) || null;
          nativeGeometryByKey.set(key, {
            visual: visualNode,
            documentMatrix: measured.documentMatrix,
            localBox: measured.localBox,
            kind: element.kind,
            fillVisible,
            strokeVisible,
            strokeWidth: stroke ? stroke.width : 0,
          });
        }

        const record = {
          key,
          id: element.id,
          kind: element.kind,
          componentId: component.id,
          path,
          parentId,
          parentKey,
          depth: ancestors.length,
          ancestors,
          local: roundBox(measured.localBox),
          document: {
            ...roundBox(docBox),
            corners: docCorners.map((point) => roundPoint(point)),
            center: roundPoint(docCenter),
          },
          viewport: viewBox ? {
            ...roundBox(viewBox),
            corners: viewCorners.map((point) => roundPoint(point)),
            center: roundPoint(viewCenter),
          } : null,
          center: roundPoint(docCenter),
          width: round(docBox.width),
          height: round(docBox.height),
          localToDocument: matrixArray(measured.documentMatrix),
          localToViewport: matrixArray(measured.viewportMatrix),
          orientation: orientationFromMatrix(measured.documentMatrix),
          distanceToArtboardEdges: artboardEdges,
          distanceToSketchArtboardEdges: sketchEdges,
          nearby: [],
          text,
          path: sampledPath,
          stroke,
          visibility,
          confidence,
          limitations,
        };
        elements.push(record);

        const viewportOverflow = viewBox ? outsideAmounts(viewBox, rootRect || documentArtboard) : null;
        const elementClippedBySvgViewport = Boolean(
          svgClipsOverflow
          && viewBox
          && rootRect
          && (
            viewBox.x < rootRect.x - CONTAINMENT_TOLERANCE
            || viewBox.y < rootRect.y - CONTAINMENT_TOLERANCE
            || viewBox.x + viewBox.width > rootRect.x + rootRect.width + CONTAINMENT_TOLERANCE
            || viewBox.y + viewBox.height > rootRect.y + rootRect.height + CONTAINMENT_TOLERANCE
          ),
        );
        void viewportOverflow;

        const sketchOverflow = sketchBoundsDocument
          ? {
            left: Math.max(0, sketchBoundsDocument.x - docBox.x),
            top: Math.max(0, sketchBoundsDocument.y - docBox.y),
            right: Math.max(0, docBox.x + docBox.width - (sketchBoundsDocument.x + sketchBoundsDocument.width)),
            bottom: Math.max(0, docBox.y + docBox.height - (sketchBoundsDocument.y + sketchBoundsDocument.height)),
          }
          : null;
        const sketchOverflowActive = sketchOverflow ? hasOutsideAmount(sketchOverflow) : false;
        const documentArtboardOverflow = outsideAmounts(docBox, documentArtboard);
        const documentOverflowActive = hasOutsideAmount(documentArtboardOverflow);

        if (sketchOverflowActive) {
          if (element.kind === 'group') {
            addDiagnostic(
              'spatial.transformed-group-overflow',
              'warning',
              `Group "${element.id}" transformed bounds extend outside its sketch artboard.`,
              {
                elementKey: key,
                elementId: element.id,
                componentId: component.id,
                overflow: {
                  left: round(sketchOverflow.left),
                  top: round(sketchOverflow.top),
                  right: round(sketchOverflow.right),
                  bottom: round(sketchOverflow.bottom),
                },
                hasTransform: hasTransform(element),
                confidence,
              },
            );
          } else {
            addDiagnostic(
              'spatial.artboard-overflow',
              'warning',
              `Element "${element.id}" extends outside its sketch artboard.`,
              {
                elementKey: key,
                elementId: element.id,
                componentId: component.id,
                overflow: {
                  left: round(sketchOverflow.left),
                  top: round(sketchOverflow.top),
                  right: round(sketchOverflow.right),
                  bottom: round(sketchOverflow.bottom),
                },
                confidence,
              },
            );
          }
        }

        if (documentOverflowActive) {
          if (elementClippedBySvgViewport) {
            addDiagnostic(
              'spatial.viewport-clipping',
              'warning',
              `Element "${element.id}" extends beyond the document viewport and is clipped by the outer SVG (${computedOverflow.overflowX}/${computedOverflow.overflowY}).`,
              {
                elementKey: key,
                elementId: element.id,
                componentId: component.id,
                overflow: {
                  left: round(documentArtboardOverflow.left),
                  top: round(documentArtboardOverflow.top),
                  right: round(documentArtboardOverflow.right),
                  bottom: round(documentArtboardOverflow.bottom),
                },
                clippedBySvgViewport: true,
                svgOverflow: computedOverflow,
                confidence: 'measured',
              },
            );
          } else {
            addDiagnostic(
              'spatial.document-overflow',
              'warning',
              `Element "${element.id}" extends beyond the document artboard bounds.`,
              {
                elementKey: key,
                elementId: element.id,
                componentId: component.id,
                overflow: {
                  left: round(documentArtboardOverflow.left),
                  top: round(documentArtboardOverflow.top),
                  right: round(documentArtboardOverflow.right),
                  bottom: round(documentArtboardOverflow.bottom),
                },
                clippedBySvgViewport: false,
                svgOverflow: computedOverflow,
                confidence: 'measured',
              },
            );
          }
        }

        if (stroke && stroke.adjustedDocumentBounds) {
          const strokeOverflowSketch = sketchBoundsDocument ? outsideAmounts(stroke.adjustedDocumentBounds, sketchBoundsDocument) : null;
          const strokeOverflowDocument = outsideAmounts(stroke.adjustedDocumentBounds, documentArtboard);
          const strokeOverflowActive = hasOutsideAmount(strokeOverflowDocument);
          if (strokeOverflowActive && !documentOverflowActive) {
            addDiagnostic(
              'spatial.stroke-extent-overflow',
              'warning',
              `Element "${element.id}" stroke extent may extend beyond the document viewport (approximate half-stroke expansion).`,
              {
                elementKey: key,
                elementId: element.id,
                componentId: component.id,
                strokeWidth: stroke.width,
                approximation: stroke.approximation,
                confidence: 'approximate',
                sketchOverflow: strokeOverflowSketch ? {
                  left: round(strokeOverflowSketch.left),
                  top: round(strokeOverflowSketch.top),
                  right: round(strokeOverflowSketch.right),
                  bottom: round(strokeOverflowSketch.bottom),
                } : null,
                documentOverflow: {
                  left: round(strokeOverflowDocument.left),
                  top: round(strokeOverflowDocument.top),
                  right: round(strokeOverflowDocument.right),
                  bottom: round(strokeOverflowDocument.bottom),
                },
              },
            );
          }
        }

        if (element.kind === 'text' && (sketchOverflowActive || documentOverflowActive)) {
          addDiagnostic(
            'spatial.text-overflow',
            'warning',
            `Text "${element.text}" ("${element.id}") overflows its available bounds.`,
            {
              elementKey: key,
              elementId: element.id,
              componentId: component.id,
              text: text ? {
                content: text.content,
                fontSize: text.fontSize,
                anchor: text.anchor,
                computedTextLength: text.computedTextLength,
                bboxWidth: text.bboxWidth,
                bboxHeight: text.bboxHeight,
              } : null,
              sketchOverflow: sketchOverflowActive ? {
                left: round(sketchOverflow.left),
                top: round(sketchOverflow.top),
                right: round(sketchOverflow.right),
                bottom: round(sketchOverflow.bottom),
              } : null,
              documentOverflow: documentOverflowActive ? {
                left: round(documentArtboardOverflow.left),
                top: round(documentArtboardOverflow.top),
                right: round(documentArtboardOverflow.right),
                bottom: round(documentArtboardOverflow.bottom),
              } : null,
              confidence,
            },
          );
        }

        if (element.kind === 'group') walk(element.children || [], { ...meta, ancestors }, `${path}.children`);
      });
    };
    walk(component.elements || [], null, `components[${visualDocument.components.indexOf(component)}].elements`);
  }

  for (const element of elements) {
    if (!element.parentKey) continue;
    relationships.push({
      type: 'parent-child',
      parentKey: element.parentKey,
      childKey: element.key,
      parentId: element.parentId,
      childId: element.id,
      classification: 'hierarchy',
      intentionalContainment: true,
      excludedFromCollisionChecks: true,
      note: 'Parent-child hierarchy relationship; excluded from self-collision diagnostics.',
    });
  }

  const measuredLeaves = elements.filter((entry) => entry.kind !== 'group' && entry.document && entry.confidence !== 'unsupported');
  const nearbyLists = new Map(measuredLeaves.map((entry) => [entry.key, []]));

  for (let i = 0; i < measuredLeaves.length; i += 1) {
    const a = measuredLeaves[i];
    for (let j = i + 1; j < measuredLeaves.length; j += 1) {
      const b = measuredLeaves[j];
      if (isAncestorPair(a, b)) continue;
      const overlap = boxIntersection(a.document, b.document);
      const aContainsB = boxContains(a.document, b.document);
      const bContainsA = boxContains(b.document, a.document);
      const strictContainment = (aContainsB && !bContainsA) || (bContainsA && !aContainsB);
      const distance = boxDistance(a.document, b.document);

      if (strictContainment && !(a.kind === 'text' && b.kind === 'text')) {
        const container = aContainsB ? a : b;
        const contained = aContainsB ? b : a;
        const textualContainment = contained.kind === 'text' && container.kind !== 'text';
        const containerHasAreaPaint = container.visibility?.fillVisible === true;
        const containerShape = ['rect', 'circle', 'ellipse', 'path'].includes(container.kind) && containerHasAreaPaint;
        const intentionalContainment = containerHasAreaPaint && (textualContainment || containerShape);
        const nativeContainment = classifyNativeContainment(container, contained, nativeGeometryByKey);
        const relationship = {
          type: 'contains',
          containerKey: container.key,
          containedKey: contained.key,
          containerId: container.id,
          containedId: contained.id,
          classification: nativeContainment.filledRegionContainment === 'sample-confirmed'
            ? 'bbox-containment-filled-region-sample-confirmed'
            : containerHasAreaPaint
              ? 'bbox-containment-candidate'
              : 'bbox-containment-hollow-or-unpainted-container-candidate',
          intentionalContainment,
          containmentReason: !containerHasAreaPaint
            ? 'bounding box containment only; container has no visible filled region'
            : textualContainment
              ? 'text bounding box is contained by a larger visibly filled object bounding box'
              : containerShape
                ? 'smaller object bounding box is contained by a closed visibly filled shape container bounding box'
                : 'bounding box containment candidate; exact shape containment not established',
          filledRegionContainment: nativeContainment.filledRegionContainment,
          filledRegionContainmentEvidence: nativeContainment.filledRegionContainmentEvidence,
          samplingBased: nativeContainment.samplingBased,
          uncertainty: nativeContainment.uncertainty,
          exactShapeContainment: false,
          confidence: nativeContainment.filledRegionContainment === 'sample-confirmed' ? 'native-geometry-sample' : 'candidate-bbox',
          note: 'Containment is derived from measured bounding boxes and optional native fill sampling; exact continuous shape containment is not proven.',
        };
        relationships.push(relationship);
        addDiagnostic(
          'spatial.object-containment',
          'info',
          `${intentionalContainment ? 'Likely intentional containment' : 'Containment candidate'}: "${contained.id}" is inside the bounding box of "${container.id}".`,
          {
            containerKey: container.key,
            containedKey: contained.key,
            containerId: container.id,
            containedId: contained.id,
            intentionalContainment,
            filledRegionContainment: nativeContainment.filledRegionContainment,
            filledRegionContainmentEvidence: nativeContainment.filledRegionContainmentEvidence,
            samplingBased: nativeContainment.samplingBased,
            uncertainty: nativeContainment.uncertainty,
            confidence: relationship.confidence,
            exactShapeContainment: false,
          },
        );
        continue;
      }

      if (overlap) {
        const overlapBox = roundBox(overlap);
        const bothText = a.kind === 'text' && b.kind === 'text';
        const oneText = a.kind === 'text' || b.kind === 'text';
        const nativeClassification = classifyNativePairGeometry(a, b, overlap, nativeGeometryByKey);
        if (bothText) {
          relationships.push({
            type: 'text-to-text-overlap',
            aKey: a.key,
            bKey: b.key,
            aId: a.id,
            bId: b.id,
            overlapBox,
            ...nativeClassification,
            note: 'Bounding-box overlap is a candidate warning; exact glyph intersection was not established.',
          });
          addDiagnostic('spatial.text-text-overlap', 'warning', `Text "${a.id}" and "${b.id}" have overlapping bounding boxes (candidate warning).`, {
            aKey: a.key,
            bKey: b.key,
            aId: a.id,
            bId: b.id,
            overlapBox,
            ...nativeClassification,
          });
        } else if (oneText) {
          const textElement = a.kind === 'text' ? a : b;
          const objectElement = a.kind === 'text' ? b : a;
          relationships.push({
            type: 'text-to-object-overlap',
            textKey: textElement.key,
            objectKey: objectElement.key,
            textId: textElement.id,
            objectId: objectElement.id,
            overlapBox,
            ...nativeClassification,
            note: 'Bounding-box overlap is a candidate warning; exact text/shape intersection was not established.',
          });
          const textObjectSeverity = nativeClassification.filledRegionOverlap === 'uncertain-text-geometry'
            || nativeClassification.filledRegionOverlap === 'sample-confirmed'
            || nativeClassification.filledRegionOverlap === 'not-demonstrated'
            || nativeClassification.strokePathProximity === 'sample-contact'
            ? 'warning'
            : 'info';
          addDiagnostic('spatial.text-object-overlap', textObjectSeverity, `Text "${textElement.id}" partially overlaps object "${objectElement.id}" (${nativeClassification.classification}).`, {
            textKey: textElement.key,
            objectKey: objectElement.key,
            textId: textElement.id,
            objectId: objectElement.id,
            overlapBox,
            ...nativeClassification,
          });
        } else {
          relationships.push({
            type: 'object-overlap',
            aKey: a.key,
            bKey: b.key,
            aId: a.id,
            bId: b.id,
            overlapBox,
            ...nativeClassification,
            note: 'Object relationship is classified using native sampled geometry where available; exact continuous intersection is not proven.',
          });
          const objectOverlapSeverity = nativeClassification.confirmedVisibleInterference
            || nativeClassification.filledRegionOverlap === 'sample-confirmed'
            || nativeClassification.classification === 'stroke-path-contact-sample-confirmed'
            ? 'warning'
            : 'info';
          addDiagnostic('spatial.potential-object-interference', objectOverlapSeverity, `Objects "${a.id}" and "${b.id}" have overlapping bounding boxes (${nativeClassification.classification}).`, {
            aKey: a.key,
            bKey: b.key,
            aId: a.id,
            bId: b.id,
            overlapBox,
            ...nativeClassification,
          });
          if (nativeClassification.confirmedVisibleInterference) {
            addDiagnostic('spatial.confirmed-visible-interference', 'warning', `Native geometry sampling indicates visible interference between "${a.id}" and "${b.id}" (${nativeClassification.classification}).`, {
              aKey: a.key,
              bKey: b.key,
              aId: a.id,
              bId: b.id,
              overlapBox,
              ...nativeClassification,
            });
          }
        }
        continue;
      }

      if (distance <= NEARBY_DISTANCE) {        continue;
      }

      if (distance <= NEARBY_DISTANCE) {
        relationships.push({
          type: 'nearby',
          aKey: a.key,
          bKey: b.key,
          aId: a.id,
          bId: b.id,
          distance: round(distance),
          classification: 'bbox-proximity',
          note: 'Measured bounding-box proximity; objects do not overlap by measured bounding boxes.',
        });
        nearbyLists.get(a.key).push({ key: b.key, id: b.id, kind: b.kind, componentId: b.componentId, distance: round(distance), relationship: 'nearby' });
        nearbyLists.get(b.key).push({ key: a.key, id: a.id, kind: a.kind, componentId: a.componentId, distance: round(distance), relationship: 'nearby' });
      }
    }
  }

  for (const element of measuredLeaves) {
    const list = nearbyLists.get(element.key) || [];
    list.sort((left, right) => (left.distance ?? 0) - (right.distance ?? 0) || left.id.localeCompare(right.id));
    element.nearby = list.slice(0, NEARBY_LIMIT);
  }

  let contentBounds = null;
  if (measuredLeaves.length > 0) {
    const xs1 = measuredLeaves.map((entry) => entry.document.x);
    const ys1 = measuredLeaves.map((entry) => entry.document.y);
    const xs2 = measuredLeaves.map((entry) => entry.document.x + entry.document.width);
    const ys2 = measuredLeaves.map((entry) => entry.document.y + entry.document.height);
    contentBounds = roundBox({
      x: Math.min(...xs1),
      y: Math.min(...ys1),
      width: Math.max(...xs2) - Math.min(...xs1),
      height: Math.max(...ys2) - Math.min(...ys1),
    });
  }
  const margins = contentBounds ? {
    left: round(contentBounds.x - documentArtboard.x),
    top: round(contentBounds.y - documentArtboard.y),
    right: round((documentArtboard.x + documentArtboard.width) - (contentBounds.x + contentBounds.width)),
    bottom: round((documentArtboard.y + documentArtboard.height) - (contentBounds.y + contentBounds.height)),
  } : null;

  const animation = readAnimationState(svg, options);
  const measurement = {
    method: 'native SVG DOM geometry APIs in the browser',
    usedApis: [
      'getBBox',
      'getCTM',
      'getScreenCTM',
      elementTextApiAvailable(elements) ? 'getComputedTextLength' : null,
      typeof DOMPoint === 'function' ? 'DOMPoint' : null,
      typeof DOMMatrix === 'function' ? 'DOMMatrix' : null,
    ].filter(Boolean),
    availability: {
      getBBox: elements.some((entry) => entry.local !== null),
      getCTM: elements.some((entry) => entry.localToDocument !== null),
      getScreenCTM: elements.some((entry) => entry.localToViewport !== null),
      getComputedTextLength: elements.some((entry) => entry.kind === 'text' && entry.text && entry.text.computedTextLengthSupported),
      DOMPoint: typeof DOMPoint === 'function',
      DOMMatrix: typeof DOMMatrix === 'function',
    },
    readiness: options.readiness || null,
    confidenceSummary: {
      measuredElements: elements.filter((entry) => entry.confidence === 'measured').length,
      approximateElements: elements.filter((entry) => entry.confidence === 'approximate').length,
      unsupportedElements: elements.filter((entry) => entry.confidence === 'unsupported').length,
      strokeExtentsAreApproximate: true,
      textMetrics: 'getBBox plus getComputedTextLength where available',
    },
    limitations: [
      'getBBox measures fill geometry and excludes stroke, markers, filters and some text ink extents.',
      'Stroke extents are approximations using half-stroke expansion of the fill bounding box.',
      'Text metrics depend on loaded system fonts and browser layout; getComputedTextLength is checked where supported.',
      'Text bounding boxes can vary slightly with browser font hinting and studio CSS zoom; non-text artboard geometry stays invariant.',
      'Bounding-box overlaps are candidate warnings, not proof of exact geometric intersection.',
      'getBBox/getCTM measurement describes the current rendered frame after fonts and layout are ready.',
    ],
  };

  const viewportInfo = {
    origin: 'browser viewport top-left CSS pixels',
    browserViewport: typeof window !== 'undefined' ? { width: window.innerWidth, height: window.innerHeight } : null,
    svgScreenRect: rootRect ? roundBox(rootRect) : null,
    svgScreenMatrix: matrixArray(rootScreenMatrix),
    svgComputedOverflow: computedOverflow,
    svgClipsOverflow,
    note: 'Viewport coordinates include studio CSS zoom/pan and browser viewport origin; document coordinates are SVG user units and stay invariant under those CSS transforms.',
  };
  const minimumClearance = clamp(
    typeof options.minimumClearance === 'number' && Number.isFinite(options.minimumClearance)
      ? options.minimumClearance
      : DEFAULT_MINIMUM_CLEARANCE,
    0,
    500,
  );
  const freeSpace = analyzeFreeSpaceFromElements(elements, documentArtboard, {
    minimumClearance,
    cellSize: options.cellSize,
    maxRegions: options.maxRegions,
    labelWidth: options.labelWidth,
    labelHeight: options.labelHeight,
    separationChangeThreshold: options.separationChangeThreshold,
  });

  return {
    schemaVersion: SPATIAL_REPORT_SCHEMA_VERSION,
    reportType: SPATIAL_REPORT_TYPE,
    document: {
      id: visualDocument.id,
      revision: options.revision ?? null,
      source: options.source ?? null,
      authoredWidth: visualDocument.width ?? documentArtboard.width,
      width: documentArtboard.width,
      height: documentArtboard.height,
      componentCount: visualDocument.components.length,
      sketchComponentCount: components.filter((component) => component.kind === 'sketch').length,
      documentArtboard: roundBox(documentArtboard),
    },
    coordinateSystem: {
      units: 'SVG user units (CSS pixels at 1:1 scale)',
      document: {
        origin: 'document artboard top-left',
        axes: 'x right, y down',
        authoredLayoutWidth: visualDocument.width ?? documentArtboard.width,
        artboard: roundBox(documentArtboard),
        viewBox: roundBox(documentArtboard),
      },
      sketch: {
        note: 'Sketch element coordinates are mapped through nested transforms, component vertical offsets and renderSketch translate offsets.',
        artboards: sketchArtboards,
      },
      viewport: viewportInfo,
    },
    measurement,
    animation,
    boundaryAnalysis: {
      productionRenderer: 'client/visual.js renderSketch',
      documentArtboard: roundBox(documentArtboard),
      sketchArtboards,
      discrepancyObserved: sketchArtboards.some((artboard) => artboard.exceedsDocumentViewport),
      note: 'Read-only measurement of the mounted renderer. Sketch artboards are framed with left/right gutters and a footer so authored local coordinates fit the rendered viewport.',
    },
    components,
    elements,
    relationships,
    diagnostics,
    availableSpace: {
      contentBounds,
      margins,
      note: 'Bounding-box margins to the document artboard, not a complete free-space polygon.',
    },
    interaction: {
      hitTesting: {
        method: 'bounding-box candidate hit testing',
        exactShapeHitTest: false,
        note: 'Use hitTestSpatialPoint(report, point) for point queries; results are bounding-box candidates unless exact shape testing is added separately.',
      },
      freeSpace: {
        method: freeSpace.method,
        approximate: true,
        minimumClearance: freeSpace.minimumClearance,
      },
    },
    freeSpace,
  };
}

function sanitizeGridCellSize(bounds, requested) {
  const boundsWidth = Math.max(1, bounds.width);
  const boundsHeight = Math.max(1, bounds.height);
  let cellSize = clamp(typeof requested === 'number' && Number.isFinite(requested) ? requested : 20, 8, 200);
  for (let guard = 0; guard < 20; guard += 1) {
    const columns = Math.max(1, Math.ceil(boundsWidth / cellSize));
    const rows = Math.max(1, Math.ceil(boundsHeight / cellSize));
    if (columns * rows <= MAX_GRID_CELLS) return { cellSize, columns, rows };
    cellSize *= 1.5;
  }
  const columns = Math.max(1, Math.ceil(boundsWidth / cellSize));
  const rows = Math.max(1, Math.ceil(boundsHeight / cellSize));
  return { cellSize, columns, rows };
}

function analyzeFreeSpaceFromElements(elements, bounds, options = {}) {
  const minimumClearance = clamp(
    typeof options.minimumClearance === 'number' && Number.isFinite(options.minimumClearance)
      ? options.minimumClearance
      : DEFAULT_MINIMUM_CLEARANCE,
    0,
    500,
  );
  const labelWidth = clamp(typeof options.labelWidth === 'number' && Number.isFinite(options.labelWidth) ? options.labelWidth : SUGGESTED_LABEL_WIDTH, 1, bounds.width);
  const labelHeight = clamp(typeof options.labelHeight === 'number' && Number.isFinite(options.labelHeight) ? options.labelHeight : SUGGESTED_LABEL_HEIGHT, 1, bounds.height);
  const maxRegions = clamp(
    typeof options.maxRegions === 'number' && Number.isFinite(options.maxRegions) ? Math.floor(options.maxRegions) : MAX_FREE_SPACE_REGIONS,
    1,
    MAX_FREE_SPACE_REGIONS,
  );
  const occupiedRegions = elements
    .filter((entry) => entry.kind !== 'group' && entry.document && entry.confidence !== 'unsupported')
    .map((entry) => {
      const occupiedBox = entry.stroke?.adjustedDocumentBounds || entry.document;
      return {
        key: entry.key,
        id: entry.id,
        kind: entry.kind,
        componentId: entry.componentId,
        bbox: roundBox(occupiedBox),
        measuredBbox: roundBox(entry.document),
        usesStrokeApproximation: Boolean(entry.stroke?.adjustedDocumentBounds),
        approximate: Boolean(entry.stroke?.adjustedDocumentBounds),
      };
    });
  const { cellSize, columns, rows } = sanitizeGridCellSize(bounds, options.cellSize);
  const blocked = Array.from({ length: rows }, () => new Array(columns).fill(false));
  const expanded = occupiedRegions.map((region) => ({ ...region, expandedBBox: expandBox(region.bbox, minimumClearance) }));
  for (let row = 0; row < rows; row += 1) {
    const y = bounds.y + row * cellSize;
    const height = Math.min(cellSize, bounds.y + bounds.height - y);
    for (let col = 0; col < columns; col += 1) {
      const x = bounds.x + col * cellSize;
      const width = Math.min(cellSize, bounds.x + bounds.width - x);
      const cellBox = { x, y, width, height };
      blocked[row][col] = expanded.some((region) => Boolean(boxIntersection(cellBox, region.expandedBBox)));
    }
  }
  const totalCells = columns * rows;
  let blockedCellCount = 0;
  const gridRows = [];
  for (let row = 0; row < rows; row += 1) {
    let line = '';
    for (let col = 0; col < columns; col += 1) {
      if (blocked[row][col]) {
        line += '#';
        blockedCellCount += 1;
      } else {
        line += '.';
      }
    }
    gridRows.push(line);
  }
  const heights = new Array(columns).fill(0);
  const rectangles = [];
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < columns; col += 1) {
      heights[col] = blocked[row][col] ? 0 : heights[col] + 1;
    }
    const stack = [];
    for (let col = 0; col <= columns; col += 1) {
      const height = col === columns ? 0 : heights[col];
      let start = col;
      while (stack.length > 0 && stack[stack.length - 1].height > height) {
        const item = stack.pop();
        start = item.start;
        const width = col - item.start;
        if (width > 0 && item.height > 0) {
          rectangles.push({
            col: item.start,
            row: row - item.height + 1,
            cols: width,
            rows: item.height,
            areaCells: width * item.height,
          });
        }
      }
      if (height > 0 && (stack.length === 0 || stack[stack.length - 1].height < height)) {
        stack.push({ start, height });
      }
    }
  }
  rectangles.sort((a, b) => b.areaCells - a.areaCells || b.cols - a.cols || b.rows - a.rows || a.row - b.row || a.col - b.col);
  const selectedCells = [];
  const candidateEmptyRegions = [];
  const overlapsSelected = (rect) => selectedCells.some((selected) => (
    rect.col < selected.col + selected.cols
    && rect.col + rect.cols > selected.col
    && rect.row < selected.row + selected.rows
    && rect.row + rect.rows > selected.row
  ));
  for (const rect of rectangles) {
    if (candidateEmptyRegions.length >= maxRegions) break;
    if (overlapsSelected(rect)) continue;
    selectedCells.push(rect);
    const x = bounds.x + rect.col * cellSize;
    const y = bounds.y + rect.row * cellSize;
    const width = Math.min(rect.cols * cellSize, bounds.x + bounds.width - x);
    const height = Math.min(rect.rows * cellSize, bounds.y + bounds.height - y);
    const regionBox = { x, y, width, height };
    let nearest = null;
    for (const occupied of occupiedRegions) {
      const distance = boxDistance(regionBox, occupied.bbox);
      if (!nearest || distance < nearest.distance) {
        nearest = { key: occupied.key, id: occupied.id, kind: occupied.kind, distance: round(distance) };
      }
    }
    candidateEmptyRegions.push({
      key: `free-${candidateEmptyRegions.length + 1}`,
      bbox: roundBox(regionBox),
      area: round(width * height),
      gridCells: { columns: rect.cols, rows: rect.rows },
      minimumClearance,
      clearanceRespected: true,
      nearestObject: nearest,
      approximate: true,
      method: 'occupancy-grid-maximal-rectangle',
    });
  }
  const suggestedLabelRegions = candidateEmptyRegions
    .filter((region) => region.bbox.width >= labelWidth && region.bbox.height >= labelHeight)
    .slice(0, 4)
    .map((region) => ({
      ...region,
      suggested: true,
      labelFit: { width: labelWidth, height: labelHeight },
      note: 'Approximate placement suggestion only; no drawing was modified.',
    }));
  return {
    schemaVersion: 1,
    approximate: true,
    method: 'occupancy-grid-maximal-rectangle',
    bounds: roundBox(bounds),
    minimumClearance,
    occupiedRegions,
    grid: {
      cellSize: round(cellSize),
      columns,
      rowCount: rows,
      totalCellCount: totalCells,
      blockedCellCount,
      freeCellCount: totalCells - blockedCellCount,
      blockedRatio: totalCells > 0 ? round(blockedCellCount / totalCells) : 0,
      legend: { '#': 'blocked by occupied bbox plus minimum clearance', '.': 'free grid cell' },
      rows: gridRows,
      note: 'Conservative occupancy grid; cells intersecting occupied stroke-adjusted bboxes expanded by minimum clearance are blocked.',
    },
    candidateEmptyRegions,
    suggestedLabelRegions,
    limitations: [
      'Free-space regions are grid approximations, not exact continuous free-space polygons.',
      'Occupied regions use measured fill bounds, expanded approximately for stroke width where present.',
      'Suggested label regions use a fixed minimum label rectangle and do not perform text layout.',
      'No drawing or placement is applied automatically.',
    ],
  };
}

export function analyzeFreeSpace(report, options = {}) {
  if (!report || !Array.isArray(report.elements)) {
    throw new Error('analyzeFreeSpace requires a spatial report with elements');
  }
  const bounds = report.document?.documentArtboard || report.coordinateSystem?.document?.artboard;
  return analyzeFreeSpaceFromElements(report.elements, bounds, {
    minimumClearance: options.minimumClearance ?? report.freeSpace?.minimumClearance,
    ...options,
  });
}

export function hitTestSpatialPoint(report, point, options = {}) {
  if (!report || !Array.isArray(report.elements)) {
    throw new Error('hitTestSpatialPoint requires a spatial report with elements');
  }
  const input = { x: Number(point?.x), y: Number(point?.y) };
  if (!Number.isFinite(input.x) || !Number.isFinite(input.y)) {
    throw new Error('hitTestSpatialPoint requires a finite x/y point');
  }
  const space = options.space === 'viewport' ? 'viewport' : 'document';
  let documentPoint = { x: input.x, y: input.y };
  let conversion = null;
  if (space === 'viewport') {
    const screenMatrix = report.coordinateSystem?.viewport?.svgScreenMatrix;
    const inverse = invertAffineMatrix(screenMatrix);
    if (inverse) {
      documentPoint = {
        x: inverse.a * input.x + inverse.c * input.y + inverse.e,
        y: inverse.b * input.x + inverse.d * input.y + inverse.f,
      };
      conversion = 'inverse(svg.getScreenCTM())';
    } else {
      conversion = 'unavailable; point treated as document coordinates';
    }
  }
  const leaves = report.elements
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => entry.kind !== 'group' && entry.document && entry.confidence !== 'unsupported');
  const hits = leaves
    .filter(({ entry }) => pointInBox(documentPoint, entry.document))
    .sort((a, b) => b.index - a.index)
    .map(({ entry, index }) => ({
      key: entry.key,
      id: entry.id,
      kind: entry.kind,
      componentId: entry.componentId,
      drawOrder: index,
      bbox: roundBox(entry.document),
      area: round(entry.document.width * entry.document.height),
      method: 'bbox-candidate',
      exactShapeHitTest: false,
      approximate: true,
      confidence: 'approximate',
    }));
  let nearestObject = null;
  for (const { entry } of leaves) {
    const distance = pointToBoxDistance(documentPoint, entry.document);
    if (!nearestObject || distance < nearestObject.distance) {
      nearestObject = {
        key: entry.key,
        id: entry.id,
        kind: entry.kind,
        componentId: entry.componentId,
        distance: round(distance),
        inside: distance <= EPSILON,
        bbox: roundBox(entry.document),
      };
    }
  }
  return {
    schemaVersion: 1,
    reportType: 'stagemind.canvas.spatial-hit-test',
    approximate: true,
    method: 'bounding-box candidate hit testing',
    exactShapeHitTest: false,
    point: {
      input: { x: round(input.x), y: round(input.y) },
      space,
      document: roundPoint(documentPoint),
      conversion,
    },
    hits,
    topCandidate: hits[0] || null,
    nearestObject,
    limitations: [
      'Hit testing uses measured document bounding boxes; exact fill/stroke geometry intersection is not established.',
      'Groups are represented by their leaf elements for point hits.',
      'Draw order is reported as a candidate ordering, not a guarantee of topmost painted geometry.',
    ],
  };
}

function parseTimeStringToMs(value, defaultUnit = 's') {
  if (typeof value !== 'string') return null;
  const first = value.split(';')[0].trim();
  const match = /^(-?\d+(?:\.\d+)?)\s*(ms|s)?$/i.exec(first);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return null;
  const unit = (match[2] || defaultUnit).toLowerCase();
  return unit === 'ms' ? amount : amount * 1000;
}

function detectAnimationDurationMs(svg, visualDocument, reducedMotion) {
  if (reducedMotion) return 0;
  let max = 0;
  for (const animation of Array.from(svg.querySelectorAll('animate,animateTransform,animateMotion'))) {
    const duration = parseTimeStringToMs(animation.getAttribute('dur') || '', 's');
    const begin = parseTimeStringToMs(animation.getAttribute('begin') || '0s', 's') ?? 0;
    const repeatRaw = animation.getAttribute('repeatCount');
    const repeatParsed = repeatRaw === null ? 1 : Number(repeatRaw);
    const repeat = Number.isFinite(repeatParsed) && repeatParsed >= 1 ? Math.min(100, Math.floor(repeatParsed)) : 1;
    if (duration !== null && duration >= 0) max = Math.max(max, begin + duration * repeat);
  }
  const walk = (elements) => {
    for (const element of elements || []) {
      if (element && element.animate) {
        const duration = typeof element.animate.durationMs === 'number' ? element.animate.durationMs : 600;
        const delay = typeof element.animate.delayMs === 'number' ? element.animate.delayMs : 0;
        const repeat = Number.isFinite(element.animate.repeatCount) && element.animate.repeatCount >= 1
          ? Math.min(100, Math.floor(element.animate.repeatCount))
          : 1;
        max = Math.max(max, delay + duration * repeat);
      }
      if (element && element.kind === 'group') walk(element.children);
    }
  };
  for (const component of visualDocument.components || []) {
    if (component.kind === 'sketch') walk(component.elements);
  }
  return clamp(max, 0, TIMELINE_MAX_DURATION_MS);
}

function buildTimelinePlan(durationMs, options = {}) {
  const requestedRaw = typeof options.intervalMs === 'number' && Number.isFinite(options.intervalMs)
    ? options.intervalMs
    : TIMELINE_DEFAULT_INTERVAL_MS;
  const requestedIntervalMs = clamp(requestedRaw, TIMELINE_MIN_INTERVAL_MS, TIMELINE_MAX_INTERVAL_MS);
  const maxFrames = clamp(
    typeof options.maxFrames === 'number' && Number.isFinite(options.maxFrames)
      ? Math.floor(options.maxFrames)
      : TIMELINE_DEFAULT_MAX_FRAMES,
    2,
    TIMELINE_MAX_FRAMES,
  );
  const duration = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
  let sampleTimesMs = [];
  let framesCompressed = false;
  if (duration === 0) {
    sampleTimesMs = [0];
  } else if (duration <= requestedIntervalMs) {
    sampleTimesMs = [0, round(duration)];
  } else {
    for (let time = 0; time < duration - EPSILON; time += requestedIntervalMs) sampleTimesMs.push(round(time));
    if (sampleTimesMs.length === 0 || sampleTimesMs[0] !== 0) sampleTimesMs.unshift(0);
    sampleTimesMs.push(round(duration));
    sampleTimesMs = [...new Set(sampleTimesMs)].sort((a, b) => a - b);
    if (sampleTimesMs.length > maxFrames) {
      framesCompressed = true;
      const compressedStep = duration / (maxFrames - 1);
      sampleTimesMs = [];
      for (let index = 0; index < maxFrames - 1; index += 1) sampleTimesMs.push(round(index * compressedStep));
      sampleTimesMs.push(round(duration));
    }
  }
  const gaps = sampleTimesMs.slice(1).map((time, index) => time - sampleTimesMs[index]);
  const effectiveIntervalMs = gaps.length > 0 ? round(Math.max(...gaps)) : 0;
  return {
    durationMs: round(duration),
    requestedIntervalMs: round(requestedIntervalMs),
    effectiveIntervalMs,
    maxFrames,
    framesCompressed,
    sampleCount: sampleTimesMs.length,
    sampleTimesMs,
    startMs: sampleTimesMs[0] ?? 0,
    endMs: sampleTimesMs[sampleTimesMs.length - 1] ?? 0,
    deterministic: true,
    method: 'SVGSVGElement.pauseAnimations + setCurrentTime',
    restorePlaybackState: true,
    coverage: {
      type: 'sampled',
      sampledFrameCount: sampleTimesMs.length,
      mathematicallyGuaranteed: false,
      note: 'Findings and trajectory bounds are sampled at deterministic timestamps; motion between samples is not mathematically guaranteed to be covered.',
    },
  };
}

async function awaitAnimationFrames(ownerDocument, count = 2) {
  const view = ownerDocument && ownerDocument.defaultView
    ? ownerDocument.defaultView
    : (typeof window !== 'undefined' ? window : null);
  await new Promise((resolve) => {
    if (view && typeof view.requestAnimationFrame === 'function') {
      let remaining = Math.max(1, count);
      const tick = () => {
        remaining -= 1;
        if (remaining <= 0) resolve();
        else view.requestAnimationFrame(tick);
      };
      view.requestAnimationFrame(tick);
    } else {
      setTimeout(resolve, 0);
    }
  });
}

function unionBoxes(boxes) {
  const valid = boxes.filter(Boolean);
  if (valid.length === 0) return null;
  const minX = Math.min(...valid.map((box) => box.x));
  const minY = Math.min(...valid.map((box) => box.y));
  const maxX = Math.max(...valid.map((box) => box.x + box.width));
  const maxY = Math.max(...valid.map((box) => box.y + box.height));
  return {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

function compactElementForTimeline(element) {
  return {
    key: element.key,
    id: element.id,
    kind: element.kind,
    componentId: element.componentId,
    parentKey: element.parentKey,
    ancestors: element.ancestors,
    local: element.local,
    localToDocument: element.localToDocument,
    orientation: element.orientation,
    document: element.document,
    viewport: element.viewport,
    center: element.center,
    width: element.width,
    height: element.height,
    distanceToArtboardEdges: element.distanceToArtboardEdges,
    distanceToSketchArtboardEdges: element.distanceToSketchArtboardEdges,
    text: element.text,
    stroke: element.stroke,
    visibility: element.visibility,
    confidence: element.confidence,
    limitations: element.limitations,
  };
}

function collectScaleAnimationMap(svg) {
  const map = new Map();
  if (!svg) return map;
  for (const group of Array.from(svg.querySelectorAll('[data-sketch-id]'))) {
    const componentEl = group.closest ? group.closest('[data-component-id]') : null;
    const componentId = componentEl ? componentEl.getAttribute('data-component-id') : '';
    const id = group.getAttribute('data-sketch-id') || '';
    const key = `${componentId}:${id}`;
    const scales = [];
    const animatedDescendants = Array.from(group.querySelectorAll('animateTransform')).filter((node) => {
      const owner = node.closest ? node.closest('[data-sketch-id]') : null;
      return owner === group;
    });
    for (const child of animatedDescendants) {
      if ((child.getAttribute('type') || '') !== 'scale') continue;
      const parseScale = (raw) => {
        if (raw === null || raw === undefined) return null;
        const parsed = Number.parseFloat(String(raw).split(/\s+/)[0]);
        return Number.isFinite(parsed) ? parsed : null;
      };
      const from = parseScale(child.getAttribute('from'));
      const to = parseScale(child.getAttribute('to'));
      const values = [from, to].filter((value) => value !== null);
      if (values.length === 0) {
        scales.push({ from: 1, to: 1, min: 1, max: 1, changing: false });
        continue;
      }
      const min = Math.min(...values);
      const max = Math.max(...values);
      scales.push({ from: from ?? values[0], to: to ?? values[values.length - 1], min, max, changing: max - min > EPSILON });
    }
    if (scales.length > 0) map.set(key, scales);
  }
  return map;
}

function scaleAnimationForElement(element, scaleMap) {
  const keys = [...(element.ancestors || []).map((ancestor) => ancestor.key), element.key];
  const found = [];
  const sources = [];
  for (const key of keys) {
    const scales = scaleMap.get(key);
    if (scales && scales.length > 0) {
      found.push(...scales);
      sources.push(key);
    }
  }
  if (found.length === 0) {
    return { present: false, changing: false, minScale: 1, maxScale: 1, sources: [] };
  }
  const minScale = Math.min(...found.map((entry) => entry.min));
  const maxScale = Math.max(...found.map((entry) => entry.max));
  return {
    present: true,
    changing: found.some((entry) => entry.changing) || maxScale - minScale > EPSILON,
    minScale: round(minScale),
    maxScale: round(maxScale),
    sources,
  };
}

export async function measureSpatialTimeline(svg, visualDocument, options = {}) {
  if (!svg || !visualDocument || !Array.isArray(visualDocument.components)) {
    throw new Error('measureSpatialTimeline requires a mounted SVG element and a visual document');
  }
  const ownerDocument = svg.ownerDocument || (typeof document !== 'undefined' ? document : null);
  const readiness = options.readiness ?? (ownerDocument ? await waitForSpatialReady(ownerDocument) : null);
  const durationMs = detectAnimationDurationMs(svg, visualDocument, Boolean(options.reducedMotion));
  const plan = buildTimelinePlan(durationMs, options);
  const wasPaused = typeof svg.animationsPaused === 'function' ? Boolean(svg.animationsPaused()) : null;
  let originalTime = 0;
  try {
    if (typeof svg.getCurrentTime === 'function') originalTime = svg.getCurrentTime();
  } catch {
    originalTime = 0;
  }
  const frameReports = [];
  try {
    if (typeof svg.pauseAnimations === 'function') svg.pauseAnimations();
    for (const timeMs of plan.sampleTimesMs) {
      if (typeof svg.setCurrentTime === 'function') svg.setCurrentTime(timeMs / 1000);
      if (ownerDocument) await awaitAnimationFrames(ownerDocument, 2);
      const report = measureSpatialScene(svg, visualDocument, {
        revision: options.revision,
        source: options.source,
        reducedMotion: Boolean(options.reducedMotion),
        sampleTimeMs: timeMs,
        deterministicSample: true,
        paused: true,
        readiness,
        minimumClearance: options.minimumClearance,
        cellSize: options.cellSize,
        maxRegions: options.maxRegions,
        labelWidth: options.labelWidth,
        labelHeight: options.labelHeight,
      });
      frameReports.push({ timeMs, report });
    }
  } finally {
    try {
      if (typeof svg.setCurrentTime === 'function') svg.setCurrentTime(originalTime);
    } catch {
      // Best-effort playback restoration.
    }
    try {
      if (wasPaused === true) {
        if (typeof svg.pauseAnimations === 'function') svg.pauseAnimations();
      } else if (wasPaused === false) {
        if (typeof svg.unpauseAnimations === 'function') svg.unpauseAnimations();
      }
    } catch {
      // Best-effort playback restoration.
    }
  }

  const firstFrame = frameReports[0];
  if (!firstFrame) {
    throw new Error('spatial timeline sampling produced no frames');
  }
  const scaleMap = collectScaleAnimationMap(svg);
  const pathGeometry = [];
  const pathKeys = new Set();
  const frames = frameReports.map((frame, index) => {
    for (const element of frame.report.elements) {
      if (element.path && !pathKeys.has(element.key)) {
        pathKeys.add(element.key);
        pathGeometry.push({
          key: element.key,
          id: element.id,
          componentId: element.componentId,
          kind: element.kind,
          ...element.path,
        });
      }
    }
    return {
      index,
      timeMs: frame.timeMs,
      elementCount: frame.report.elements.length,
      diagnostics: frame.report.diagnostics,
      relationships: frame.report.relationships,
      elements: frame.report.elements.map(compactElementForTimeline),
    };
  });

  const metaByKey = new Map();
  const orderedKeys = [];
  for (const frame of frameReports) {
    for (const element of frame.report.elements) {
      if (!metaByKey.has(element.key)) {
        metaByKey.set(element.key, {
          key: element.key,
          id: element.id,
          kind: element.kind,
          componentId: element.componentId,
          ancestors: element.ancestors,
        });
        orderedKeys.push(element.key);
      }
    }
  }
  const timelinesByKey = new Map(orderedKeys.map((key) => [key, []]));
  for (const frame of frameReports) {
    for (const element of frame.report.elements) {
      const list = timelinesByKey.get(element.key);
      if (list) {
        list.push({
          timeMs: frame.timeMs,
          documentBox: element.document,
          center: element.document.center,
          width: element.document.width,
          height: element.document.height,
          localWidth: element.local?.width ?? null,
          localHeight: element.local?.height ?? null,
          strokeAdjustedDocumentBounds: element.stroke?.adjustedDocumentBounds || null,
          visible: element.visibility?.visible ?? null,
          fullyInsideDocumentViewport: element.visibility?.fullyInsideDocumentViewport ?? null,
          confidence: element.confidence,
        });
      }
    }
  }
  const trajectories = orderedKeys.map((key) => {
    const meta = metaByKey.get(key);
    const samples = timelinesByKey.get(key) || [];
    const documentBoxes = samples.map((sample) => sample.documentBox).filter(Boolean);
    const strokeBoxes = samples.map((sample) => sample.strokeAdjustedDocumentBounds || sample.documentBox).filter(Boolean);
    const centers = samples.map((sample) => sample.center).filter(Boolean);
    const initialCenter = centers[0] || null;
    const finalCenter = centers[centers.length - 1] || null;
    let maxFromInitial = 0;
    let pathLength = 0;
    for (let index = 0; index < centers.length; index += 1) {
      if (initialCenter) maxFromInitial = Math.max(maxFromInitial, Math.hypot(centers[index].x - initialCenter.x, centers[index].y - initialCenter.y));
      if (index > 0) pathLength += Math.hypot(centers[index].x - centers[index - 1].x, centers[index].y - centers[index - 1].y);
    }
    const widths = samples.map((sample) => sample.width).filter((value) => Number.isFinite(value));
    const heights = samples.map((sample) => sample.height).filter((value) => Number.isFinite(value));
    const localWidths = samples.map((sample) => sample.localWidth).filter((value) => Number.isFinite(value));
    const localHeights = samples.map((sample) => sample.localHeight).filter((value) => Number.isFinite(value));
    const widthRange = widths.length > 0 ? { min: Math.min(...widths), max: Math.max(...widths) } : { min: 0, max: 0 };
    const heightRange = heights.length > 0 ? { min: Math.min(...heights), max: Math.max(...heights) } : { min: 0, max: 0 };
    const localWidthRange = localWidths.length > 0 ? { min: Math.min(...localWidths), max: Math.max(...localWidths) } : { min: 0, max: 0 };
    const localHeightRange = localHeights.length > 0 ? { min: Math.min(...localHeights), max: Math.max(...localHeights) } : { min: 0, max: 0 };
    const scaleAnimation = scaleAnimationForElement(meta, scaleMap);
    const localSizeChanged = (localWidthRange.max - localWidthRange.min) > 0.1 || (localHeightRange.max - localHeightRange.min) > 0.1;
    const sizeChanged = localSizeChanged || scaleAnimation.changing;
    const documentBoundsSizeChanged = (widthRange.max - widthRange.min) > 0.1 || (heightRange.max - heightRange.min) > 0.1;
    const scaleOriginDisplacementCandidate = Boolean(
      (scaleAnimation.changing || sizeChanged)
      && maxFromInitial > SCALE_ORIGIN_DISPLACEMENT_TOLERANCE,
    );
    const displacement = initialCenter && finalCenter ? {
      initial: roundPoint(initialCenter),
      final: roundPoint(finalCenter),
      delta: { x: round(finalCenter.x - initialCenter.x), y: round(finalCenter.y - initialCenter.y) },
      total: round(Math.hypot(finalCenter.x - initialCenter.x, finalCenter.y - initialCenter.y)),
      maxFromInitial: round(maxFromInitial),
      pathLength: round(pathLength),
    } : null;
    return {
      key,
      id: meta.id,
      kind: meta.kind,
      componentId: meta.componentId,
      sampleCount: samples.length,
      samples: samples.map((sample) => ({
        timeMs: sample.timeMs,
        document: roundBox(sample.documentBox),
        center: roundPoint(sample.center),
        width: round(sample.width),
        height: round(sample.height),
        localWidth: sample.localWidth === null ? null : round(sample.localWidth),
        localHeight: sample.localHeight === null ? null : round(sample.localHeight),
        strokeAdjustedDocumentBounds: sample.strokeAdjustedDocumentBounds ? roundBox(sample.strokeAdjustedDocumentBounds) : null,
        visible: sample.visible,
        fullyInsideDocumentViewport: sample.fullyInsideDocumentViewport,
        confidence: sample.confidence,
      })),
      trajectoryBounds: roundBox(unionBoxes(documentBoxes)),
      strokeAdjustedTrajectoryBounds: roundBox(unionBoxes(strokeBoxes)),
      centerDisplacement: displacement,
      sizeRange: {
        width: { min: round(widthRange.min), max: round(widthRange.max) },
        height: { min: round(heightRange.min), max: round(heightRange.max) },
        localWidth: { min: round(localWidthRange.min), max: round(localWidthRange.max) },
        localHeight: { min: round(localHeightRange.min), max: round(localHeightRange.max) },
        documentBoundsChanged: documentBoundsSizeChanged,
        changed: sizeChanged,
        note: 'changed reflects local size or explicit scale animation; document bounding boxes can change under rotation without scaling.',
      },
      scaleAnimation,
      scaleOriginDisplacementCandidate,
      confidence: 'sampled',
      limitations: [
        'Trajectory bounds and displacement are derived from deterministic sampled frames.',
        'Motion between sampled timestamps is not mathematically guaranteed.',
      ],
    };
  });

  const scaleOriginDisplacements = trajectories
    .filter((trajectory) => trajectory.scaleOriginDisplacementCandidate)
    .map((trajectory) => ({
      key: trajectory.key,
      id: trajectory.id,
      kind: trajectory.kind,
      componentId: trajectory.componentId,
      maxCentreDisplacement: trajectory.centerDisplacement?.maxFromInitial ?? 0,
      initialCenter: trajectory.centerDisplacement?.initial ?? null,
      finalCenter: trajectory.centerDisplacement?.final ?? null,
      scaleAnimation: trajectory.scaleAnimation,
      sizeChanged: trajectory.sizeRange.changed,
      confidence: 'sampled',
      note: 'Element size or scale changes while its sampled centre moves; verify the intended scale origin or explicit translation.',
    }));

  const collisionMap = new Map();
  for (const frame of frameReports) {
    for (const relationship of frame.report.relationships || []) {
      if (!['text-to-text-overlap', 'text-to-object-overlap', 'object-overlap'].includes(relationship.type)) continue;
      const isTextObject = relationship.type === 'text-to-object-overlap';
      const pairFields = isTextObject
        ? { textKey: relationship.textKey, textId: relationship.textId, objectKey: relationship.objectKey, objectId: relationship.objectId }
        : { aKey: relationship.aKey, aId: relationship.aId, bKey: relationship.bKey, bId: relationship.bId };
      const pairKey = isTextObject
        ? `${relationship.type}:${[relationship.textKey, relationship.objectKey].sort().join('|')}`
        : `${relationship.type}:${[relationship.aKey, relationship.bKey].sort().join('|')}`;
      let entry = collisionMap.get(pairKey);
      if (!entry) {
        entry = {
          type: relationship.type,
          ...pairFields,
          timesMs: new Set(),
          maximumOverlapArea: 0,
          overlapBox: relationship.overlapBox || null,
          classification: 'sampled-bbox-collision-candidate',
          exactIntersection: false,
          confidence: 'sampled',
          bboxOverlap: true,
          confirmedVisibleInterference: false,
          geometryClassifications: [],
          filledRegionOverlapObservations: [],
          strokePathProximityObservations: [],
          samplingBased: true,
          uncertainty: [],
        };
        collisionMap.set(pairKey, entry);
      }
      entry.timesMs.add(frame.timeMs);
      if (relationship.confirmedVisibleInterference === true) entry.confirmedVisibleInterference = true;
      if (relationship.classification && !entry.geometryClassifications.includes(relationship.classification)) entry.geometryClassifications.push(relationship.classification);
      if (relationship.filledRegionOverlap && !entry.filledRegionOverlapObservations.includes(relationship.filledRegionOverlap)) entry.filledRegionOverlapObservations.push(relationship.filledRegionOverlap);
      if (relationship.strokePathProximity && !entry.strokePathProximityObservations.includes(relationship.strokePathProximity)) entry.strokePathProximityObservations.push(relationship.strokePathProximity);
      for (const note of relationship.uncertainty || []) {
        if (!entry.uncertainty.includes(note)) entry.uncertainty.push(note);
      }
      const area = relationship.overlapBox ? relationship.overlapBox.width * relationship.overlapBox.height : 0;
      if (area > entry.maximumOverlapArea) {
        entry.maximumOverlapArea = area;
        entry.overlapBox = relationship.overlapBox || entry.overlapBox;
      }
    }
  }
  const timeIndexedCollisions = Array.from(collisionMap.values()).map((entry) => {
    const times = Array.from(entry.timesMs).sort((a, b) => a - b);
    return {
      ...entry,
      timesMs: times,
      sampleCount: times.length,
      persistentAcrossSamples: times.length === frameReports.length && frameReports.length > 1,
      maximumOverlapArea: round(entry.maximumOverlapArea),
      mathematicallyGuaranteed: false,
      note: 'Collision candidate detected at sampled timestamps only; continuous collision between samples is not guaranteed.',
    };
  });

  const separationMap = new Map();
  for (const frame of frameReports) {
    const leaves = frame.report.elements.filter((entry) => entry.kind !== 'group' && entry.document && entry.confidence !== 'unsupported');
    const texts = leaves.filter((entry) => entry.kind === 'text');
    const objects = leaves.filter((entry) => entry.kind !== 'text');
    for (const text of texts) {
      for (const object of objects) {
        if (text.key === object.key) continue;
        const pairKey = `${text.key}|${object.key}`;
        let entry = separationMap.get(pairKey);
        if (!entry) {
          entry = {
            textKey: text.key,
            textId: text.id,
            objectKey: object.key,
            objectId: object.id,
            samples: [],
          };
          separationMap.set(pairKey, entry);
        }
        entry.samples.push({
          timeMs: frame.timeMs,
          clearance: boxSignedClearance(text.document, object.document),
          centerDistance: Math.hypot(text.center.x - object.center.x, text.center.y - object.center.y),
        });
      }
    }
  }
  const separationThreshold = typeof options.separationChangeThreshold === 'number' && Number.isFinite(options.separationChangeThreshold)
    ? Math.max(0, options.separationChangeThreshold)
    : SEPARATION_CHANGE_THRESHOLD;
  const separationChangesAll = [];
  for (const entry of separationMap.values()) {
    if (entry.samples.length === 0) continue;
    const clearances = entry.samples.map((sample) => sample.clearance);
    const centerDistances = entry.samples.map((sample) => sample.centerDistance);
    const clearanceMin = Math.min(...clearances);
    const clearanceMax = Math.max(...clearances);
    const centerMin = Math.min(...centerDistances);
    const centerMax = Math.max(...centerDistances);
    const clearanceRange = clearanceMax - clearanceMin;
    const centerRange = centerMax - centerMin;
    const maxChange = Math.max(clearanceRange, centerRange);
    if (maxChange <= separationThreshold) continue;
    separationChangesAll.push({
      textKey: entry.textKey,
      textId: entry.textId,
      objectKey: entry.objectKey,
      objectId: entry.objectId,
      type: 'text-object-separation-change',
      timesMs: entry.samples.map((sample) => sample.timeMs),
      sampleCount: entry.samples.length,
      clearance: {
        initial: round(clearances[0]),
        final: round(clearances[clearances.length - 1]),
        min: round(clearanceMin),
        max: round(clearanceMax),
        range: round(clearanceRange),
      },
      centreDistance: {
        initial: round(centerDistances[0]),
        final: round(centerDistances[centerDistances.length - 1]),
        min: round(centerMin),
        max: round(centerMax),
        range: round(centerRange),
      },
      maxChange: round(maxChange),
      classification: 'sampled-bbox-separation-change',
      exactIntersection: false,
      confidence: 'sampled',
      note: 'Separation values are bounding-box approximations at sampled timestamps; continuous separation is not mathematically guaranteed.',
    });
  }
  separationChangesAll.sort((a, b) => b.maxChange - a.maxChange || a.textId.localeCompare(b.textId) || a.objectId.localeCompare(b.objectId));
  const textObjectSeparationChanges = separationChangesAll.slice(0, 200);

  const timelineDiagnostics = [];
  const addTimelineDiagnostic = (code, severity, message, details = {}) => {
    timelineDiagnostics.push({ code, severity, message, ...details });
  };
  addTimelineDiagnostic(
    'trajectory.sampled-coverage',
    'info',
    `Animation inspection sampled ${plan.sampleCount} deterministic frame(s) across ${plan.durationMs} ms; coverage is sampled, not mathematically guaranteed.`,
    {
      sampling: {
        sampleTimesMs: plan.sampleTimesMs,
        effectiveIntervalMs: plan.effectiveIntervalMs,
        requestedIntervalMs: plan.requestedIntervalMs,
        framesCompressed: plan.framesCompressed,
      },
      coverage: plan.coverage,
      confidence: 'sampled',
    },
  );
  for (const displacement of scaleOriginDisplacements) {
    addTimelineDiagnostic(
      'trajectory.scale-origin-displacement',
      'warning',
      `Element "${displacement.id}" changes scale/size while its sampled centre moves by ${displacement.maxCentreDisplacement} units; check the intended scale origin.`,
      {
        elementKey: displacement.key,
        elementId: displacement.id,
        componentId: displacement.componentId,
        maxCentreDisplacement: displacement.maxCentreDisplacement,
        initialCenter: displacement.initialCenter,
        finalCenter: displacement.finalCenter,
        scaleAnimation: displacement.scaleAnimation,
        sizeChanged: displacement.sizeChanged,
        confidence: 'sampled',
        note: 'Sampled multi-frame candidate; verify intended transform semantics explicitly.',
      },
    );
  }
  for (const collision of timeIndexedCollisions) {
    addTimelineDiagnostic(
      'trajectory.time-indexed-collision',
      collision.confirmedVisibleInterference === true ? 'warning' : 'info',
      `Potential ${collision.type} between "${collision.aId || collision.textId}" and "${collision.bId || collision.objectId}" at sampled times ${collision.timesMs.join(', ')} ms.`,
      {
        ...collision,
        confidence: 'sampled',
        exactIntersection: false,
      },
    );
  }
  for (const change of separationChangesAll.slice(0, 50)) {
    addTimelineDiagnostic(
      'trajectory.text-object-separation-change',
      'info',
      `Bounding-box separation between text "${change.textId}" and object "${change.objectId}" changes by ${change.maxChange} units across sampled frames.`,
      {
        ...change,
        confidence: 'sampled',
        exactIntersection: false,
      },
    );
  }

  return {
    schemaVersion: SPATIAL_TIMELINE_SCHEMA_VERSION,
    reportType: SPATIAL_TIMELINE_TYPE,
    document: firstFrame.report.document,
    coordinateSystem: firstFrame.report.coordinateSystem,
    animation: {
      mode: frameReports[0].report.animation.mode,
      hasAnimation: frameReports.some((frame) => frame.report.animation.hasAnimation),
      durationMs: plan.durationMs,
      sampling: plan,
      trajectoryScope: 'sampled-frame-sequence',
      note: 'Sampled frames describe discrete timestamps, not a mathematically guaranteed continuous trajectory.',
    },
    sampling: plan,
    pathGeometry,
    frames,
    trajectories,
    scaleOriginDisplacements,
    timeIndexedCollisions,
    textObjectSeparationChanges,
    diagnostics: timelineDiagnostics,
    limitations: [
      'Trajectory bounds, collisions and separation changes are derived from deterministic samples at the listed timestamps.',
      'Motion between sampled timestamps is not mathematically guaranteed.',
      'Collision and separation results remain bounding-box candidates, not exact geometric intersections.',
      'Path proximity uses sampled path points; exact curve-to-point distance is approximate.',
      'Playback state is restored after sampling on a best-effort basis.',
    ],
  };
}

function timelineFindElement(frame, spec) {
  if (!frame || !Array.isArray(frame.elements)) return null;
  if (spec.key) return frame.elements.find((entry) => entry.key === spec.key) || null;
  const matches = frame.elements.filter((entry) => entry.id === spec.elementId && (!spec.componentId || entry.componentId === spec.componentId));
  return matches[0] || null;
}

function timelineFindPath(timelineReport, spec) {
  const paths = timelineReport.pathGeometry || [];
  if (spec.pathKey) return paths.find((entry) => entry.key === spec.pathKey) || null;
  return paths.find((entry) => entry.id === spec.pathElementId && (!spec.pathComponentId || entry.componentId === spec.pathComponentId)) || null;
}

function distancePointToSampledPath(point, points) {
  if (!Array.isArray(points) || points.length === 0) return Infinity;
  if (points.length === 1) return Math.hypot(point.x - points[0][0], point.y - points[0][1]);
  let minimum = Infinity;
  for (let index = 1; index < points.length; index += 1) {
    const start = { x: points[index - 1][0], y: points[index - 1][1] };
    const end = { x: points[index][0], y: points[index][1] };
    minimum = Math.min(minimum, pointToSegmentDistance(point, start, end));
  }
  return minimum;
}


function preparePathPolyline(path) {
  const points = Array.isArray(path?.points)
    ? path.points
      .filter((entry) => Array.isArray(entry) && entry.length >= 2 && Number.isFinite(entry[0]) && Number.isFinite(entry[1]))
      .map((entry) => ({ x: entry[0], y: entry[1] }))
    : [];
  if (points.length === 0) return { points: [], cumulative: [], totalLength: 0, closed: false };
  const cumulative = [0];
  for (let index = 1; index < points.length; index += 1) {
    cumulative.push(cumulative[index - 1] + Math.hypot(points[index].x - points[index - 1].x, points[index].y - points[index - 1].y));
  }
  const totalLength = cumulative[cumulative.length - 1];
  const first = points[0];
  const last = points[points.length - 1];
  const closed = points.length > 2 && Math.hypot(last.x - first.x, last.y - first.y) <= Math.max(1, totalLength * 0.01);
  return { points, cumulative, totalLength, closed };
}

function projectPointToPathPolyline(center, polyline) {
  if (!center || !Number.isFinite(center.x) || !Number.isFinite(center.y)) return null;
  if (polyline.points.length === 0 || !(polyline.totalLength > 0)) {
    if (polyline.points.length === 1) {
      const distance = Math.hypot(center.x - polyline.points[0].x, center.y - polyline.points[0].y);
      return { distance, arcPosition: 0, progress: 0 };
    }
    return null;
  }
  let bestDistance = Infinity;
  let bestPosition = 0;
  for (let index = 1; index < polyline.points.length; index += 1) {
    const start = polyline.points[index - 1];
    const end = polyline.points[index];
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const lengthSquared = dx * dx + dy * dy;
    if (lengthSquared <= EPSILON) continue;
    const t = Math.max(0, Math.min(1, ((center.x - start.x) * dx + (center.y - start.y) * dy) / lengthSquared));
    const px = start.x + dx * t;
    const py = start.y + dy * t;
    const distance = Math.hypot(center.x - px, center.y - py);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestPosition = polyline.cumulative[index - 1] + Math.sqrt(lengthSquared) * t;
    }
  }
  if (!Number.isFinite(bestDistance)) return null;
  return {
    distance: bestDistance,
    arcPosition: bestPosition,
    progress: Math.max(0, Math.min(1, bestPosition / polyline.totalLength)),
  };
}

function analyzeSampledPathMotion(timelineReport, expectation, options = {}) {
  const elementSpec = {
    elementId: expectation.elementId,
    key: expectation.key,
    componentId: expectation.componentId,
  };
  const path = timelineFindPath(timelineReport, expectation);
  if (!path || !Array.isArray(path.points) || path.points.length === 0) {
    return {
      ok: false,
      unsupported: true,
      reason: `Path "${expectation.pathElementId || expectation.pathKey}" geometry is unavailable.`,
      details: { pathElementId: expectation.pathElementId || null, pathKey: expectation.pathKey || null },
    };
  }
  const polyline = preparePathPolyline(path);
  if (!(polyline.totalLength > 0)) {
    return {
      ok: false,
      unsupported: true,
      reason: `Path "${path.id}" has zero sampled length.`,
      details: { pathElementId: path.id, pathKey: path.key, pathLength: 0 },
    };
  }
  const samples = [];
  for (const frame of timelineReport.frames) {
    const element = timelineFindElement(frame, elementSpec);
    if (!element || !element.center) {
      return {
        ok: false,
        unsupported: false,
        reason: `Element "${expectation.elementId || expectation.key}" was not found at ${frame.timeMs} ms.`,
        details: { timeMs: frame.timeMs, pathElementId: path.id, pathKey: path.key },
      };
    }
    const projection = projectPointToPathPolyline(element.center, polyline);
    if (!projection) {
      return {
        ok: false,
        unsupported: false,
        reason: `Element "${expectation.elementId || expectation.key}" could not be projected onto path "${path.id}" at ${frame.timeMs} ms.`,
        details: { timeMs: frame.timeMs },
      };
    }
    samples.push({
      timeMs: frame.timeMs,
      center: { x: round(element.center.x), y: round(element.center.y) },
      progress: projection.progress,
      arcPosition: projection.arcPosition,
      distance: projection.distance,
    });
  }
  if (samples.length === 0) {
    return { ok: false, unsupported: true, reason: 'Timeline contains no samples.', details: {} };
  }
  const unwrappedSamples = [];
  let unwrapped = samples[0].progress;
  let signedProgressDelta = 0;
  let totalVariation = 0;
  let monotonicForward = true;
  let monotonicReverse = true;
  unwrappedSamples.push({ ...samples[0], progressDelta: 0, unwrappedProgress: unwrapped });
  for (let index = 1; index < samples.length; index += 1) {
    let delta = samples[index].progress - samples[index - 1].progress;
    if (polyline.closed) {
      while (delta > 0.5) delta -= 1;
      while (delta < -0.5) delta += 1;
    }
    if (delta < -EPSILON) monotonicForward = false;
    if (delta > EPSILON) monotonicReverse = false;
    signedProgressDelta += delta;
    totalVariation += Math.abs(delta);
    unwrapped += delta;
    unwrappedSamples.push({ ...samples[index], progressDelta: delta, unwrappedProgress: unwrapped });
  }
  const binCount = Math.max(20, Math.min(500, Math.round(Number.isFinite(options.coverageBins) ? options.coverageBins : 100)));
  const maxInterpolationStep = Math.max(0.01, Math.min(0.5, Number.isFinite(options.maxInterpolationStep) ? options.maxInterpolationStep : (Number.isFinite(expectation.maxInterpolationStep) ? expectation.maxInterpolationStep : 0.25)));
  const covered = new Array(binCount).fill(false);
  const markProgress = (progressValue) => {
    const normalized = ((progressValue % 1) + 1) % 1;
    const bin = Math.min(binCount - 1, Math.max(0, Math.floor(normalized * binCount)));
    covered[bin] = true;
  };
  markProgress(unwrappedSamples[0].progress);
  const nonInterpolatedJumps = [];
  for (let index = 1; index < unwrappedSamples.length; index += 1) {
    const previous = unwrappedSamples[index - 1];
    const current = unwrappedSamples[index];
    markProgress(current.progress);
    const delta = current.progressDelta;
    if (Math.abs(delta) <= maxInterpolationStep + EPSILON) {
      const steps = Math.max(1, Math.ceil(Math.abs(delta) * binCount * 2));
      for (let step = 0; step <= steps; step += 1) {
        markProgress(previous.unwrappedProgress + (delta * step) / steps);
      }
    } else {
      nonInterpolatedJumps.push({
        fromTimeMs: previous.timeMs,
        toTimeMs: current.timeMs,
        progressDelta: round(delta),
      });
    }
  }
  const coveredBins = covered.filter(Boolean).length;
  const coverageFraction = coveredBins / binCount;
  const distances = samples.map((sample) => sample.distance);
  const rawProgresses = samples.map((sample) => sample.progress);
  const netDelta = signedProgressDelta;
  const direction = netDelta > 0.01 ? 'forward' : netDelta < -0.01 ? 'reverse' : 'stationary';
  return {
    ok: true,
    pathElementId: path.id,
    pathKey: path.key,
    pathLength: round(polyline.totalLength),
    pathClosed: polyline.closed,
    pathSampleCount: path.sampleCount ?? polyline.points.length,
    samples: unwrappedSamples.map((sample) => ({
      timeMs: sample.timeMs,
      center: sample.center,
      progress: round(sample.progress),
      arcPosition: round(sample.arcPosition),
      distance: round(sample.distance),
      progressDelta: round(sample.progressDelta),
      unwrappedProgress: round(sample.unwrappedProgress),
    })),
    startProgress: round(rawProgresses[0]),
    endProgress: round(rawProgresses[rawProgresses.length - 1]),
    minProgress: round(Math.min(...rawProgresses)),
    maxProgress: round(Math.max(...rawProgresses)),
    signedProgressDelta: round(netDelta),
    totalProgressVariation: round(totalVariation),
    direction,
    monotonicForward,
    monotonicReverse,
    maxPathDistance: round(Math.max(...distances)),
    averagePathDistance: round(distances.reduce((sum, value) => sum + value, 0) / distances.length),
    coverageFraction: round(coverageFraction),
    coveredBins,
    binCount,
    maxInterpolationStep,
    nonInterpolatedJumps,
    method: 'nearest projection onto sampled path polyline; arc-length progress and coverage bins',
    approximate: true,
    confidence: 'sampled-approximate',
    note: 'Progress and coverage are sampled approximations along a sampled path polyline; off-path and between-sample motion are not guaranteed.',
  };
}

export function evaluateSpatialExpectations(timelineReport, expectations, options = {}) {
  if (!timelineReport || !Array.isArray(timelineReport.frames)) {
    throw new Error('evaluateSpatialExpectations requires a spatial timeline report');
  }
  const list = Array.isArray(expectations) ? expectations : [];
  const results = list.map((expectation, index) => {
    const id = typeof expectation.id === 'string' && expectation.id ? expectation.id : `expectation-${index + 1}`;
    const type = typeof expectation.type === 'string' ? expectation.type : '';
    const base = {
      id,
      title: typeof expectation.title === 'string' && expectation.title ? expectation.title : id,
      type,
      explicitExpectation: true,
      severity: expectation.severity || 'error',
      confidence: 'sampled',
      details: {},
    };
    const fail = (message, details = {}) => ({ ...base, status: 'failed', message, details: { ...base.details, ...details } });
    const pass = (message, details = {}) => ({ ...base, status: 'passed', message, details: { ...base.details, ...details } });
    const unsupported = (message, details = {}) => ({ ...base, status: 'unsupported', message, details: { ...base.details, ...details } });
    const frames = timelineReport.frames;

    if (type === 'element-centre-stable') {
      const tolerance = Number.isFinite(expectation.tolerance) ? Math.max(0, expectation.tolerance) : 1;
      const reference = expectation.expectedCenter && Number.isFinite(expectation.expectedCenter.x) && Number.isFinite(expectation.expectedCenter.y)
        ? { x: expectation.expectedCenter.x, y: expectation.expectedCenter.y }
        : null;
      let maxDistance = 0;
      let worstTimeMs = null;
      let firstCenter = null;
      let checked = 0;
      for (const frame of frames) {
        const element = timelineFindElement(frame, expectation);
        if (!element || !element.center) return fail(`Element "${expectation.elementId || expectation.key}" was not found at ${frame.timeMs} ms.`, { timeMs: frame.timeMs });
        const target = reference || firstCenter || element.center;
        if (!firstCenter) firstCenter = element.center;
        const distance = Math.hypot(element.center.x - target.x, element.center.y - target.y);
        checked += 1;
        if (distance > maxDistance) {
          maxDistance = distance;
          worstTimeMs = frame.timeMs;
        }
      }
      const details = {
        reference: reference || firstCenter,
        referenceSource: reference ? 'explicit expectedCenter' : 'first sampled center',
        tolerance,
        maxDistance: round(maxDistance),
        worstTimeMs,
        framesChecked: checked,
      };
      return maxDistance <= tolerance
        ? pass(`Centre remains within ${tolerance} units of the reference across sampled frames.`, details)
        : fail(`Centre moved ${round(maxDistance)} units from the reference (tolerance ${tolerance}).`, details);
    }

    if (type === 'element-path-proximity') {
      const tolerance = Number.isFinite(expectation.tolerance) ? Math.max(0, expectation.tolerance) : 2;
      const path = timelineFindPath(timelineReport, expectation);
      if (!path || !Array.isArray(path.points) || path.points.length === 0) {
        return unsupported(`Path "${expectation.pathElementId || expectation.pathKey}" geometry is unavailable.`, { pathElementId: expectation.pathElementId || null });
      }
      let maxDistance = 0;
      let worstTimeMs = null;
      let checked = 0;
      for (const frame of frames) {
        const element = timelineFindElement(frame, expectation);
        if (!element || !element.center) return fail(`Element "${expectation.elementId || expectation.key}" was not found at ${frame.timeMs} ms.`, { timeMs: frame.timeMs });
        const distance = distancePointToSampledPath(element.center, path.points);
        checked += 1;
        if (distance > maxDistance) {
          maxDistance = distance;
          worstTimeMs = frame.timeMs;
        }
      }
      const details = {
        pathElementId: path.id,
        pathKey: path.key,
        tolerance,
        maxDistance: round(maxDistance),
        worstTimeMs,
        framesChecked: checked,
        pathSampleCount: path.sampleCount,
        method: 'point-to-sampled-path-polyline',
        approximate: true,
        confidence: 'approximate-sampled-path',
      };
      return maxDistance <= tolerance
        ? pass(`Element centre stays within ${tolerance} units of the sampled path across frames.`, details)
        : fail(`Element centre strayed ${round(maxDistance)} units from the sampled path (tolerance ${tolerance}).`, details);
    }

    if (type === 'element-proximity') {
      const maxBBoxGap = Number.isFinite(expectation.maxBBoxGap) ? Math.max(0, expectation.maxBBoxGap) : null;
      const maxCentreDistance = Number.isFinite(expectation.maxCentreDistance) ? Math.max(0, expectation.maxCentreDistance) : null;
      let maxGap = 0;
      let maxCenter = 0;
      let worstGapTimeMs = null;
      let worstCenterTimeMs = null;
      let checked = 0;
      const gaps = [];
      const centers = [];
      for (const frame of frames) {
        const element = timelineFindElement(frame, expectation);
        const target = timelineFindElement(frame, expectation.targetKey ? { key: expectation.targetKey } : { elementId: expectation.targetId, componentId: expectation.targetComponentId });
        if (!element || !target || !element.document || !target.document) {
          return fail(`Proximity pair could not be resolved at ${frame.timeMs} ms.`, { timeMs: frame.timeMs });
        }
        const gap = boxDistance(element.document, target.document);
        const centerDistance = Math.hypot(element.center.x - target.center.x, element.center.y - target.center.y);
        gaps.push(gap);
        centers.push(centerDistance);
        checked += 1;
        if (gap > maxGap) {
          maxGap = gap;
          worstGapTimeMs = frame.timeMs;
        }
        if (centerDistance > maxCenter) {
          maxCenter = centerDistance;
          worstCenterTimeMs = frame.timeMs;
        }
      }
      const failedReasons = [];
      if (maxBBoxGap !== null && maxGap > maxBBoxGap) failedReasons.push(`bbox gap ${round(maxGap)} > ${maxBBoxGap}`);
      if (maxCentreDistance !== null && maxCenter > maxCentreDistance) failedReasons.push(`centre distance ${round(maxCenter)} > ${maxCentreDistance}`);
      const details = {
        targetId: expectation.targetId || expectation.targetKey,
        tolerance: { maxBBoxGap, maxCentreDistance },
        maxBBoxGapObserved: round(maxGap),
        maxCentreDistanceObserved: round(maxCenter),
        worstGapTimeMs,
        worstCentreTimeMs: worstCenterTimeMs,
        minBBoxGapObserved: round(Math.min(...gaps)),
        maxCentreRange: round(Math.max(...centers) - Math.min(...centers)),
        framesChecked: checked,
        method: 'bbox gap and centre distance across sampled frames',
        approximate: true,
      };
      return failedReasons.length === 0
        ? pass('Proximity relationship remains within configured thresholds across sampled frames.', details)
        : fail(`Proximity relationship exceeded thresholds: ${failedReasons.join('; ')}.`, details);
    }

    if (type === 'text-clearance') {
      const required = Number.isFinite(expectation.minClearance) ? expectation.minClearance : 4;
      const ignoreIds = new Set(Array.isArray(expectation.ignoreIds) ? expectation.ignoreIds : []);
      const ignoreKeys = new Set(Array.isArray(expectation.ignoreKeys) ? expectation.ignoreKeys : []);
      let minClearance = Infinity;
      let worstPair = null;
      let worstTimeMs = null;
      let checked = 0;
      for (const frame of frames) {
        const text = timelineFindElement(frame, expectation);
        if (!text || !text.document) return fail(`Text element "${expectation.elementId || expectation.key}" was not found at ${frame.timeMs} ms.`, { timeMs: frame.timeMs });
        const others = frame.elements.filter((entry) => (
          entry.kind !== 'group'
          && entry.key !== text.key
          && entry.document
          && entry.confidence !== 'unsupported'
          && !ignoreKeys.has(entry.key)
          && !ignoreIds.has(entry.id)
          && !text.ancestors?.some((ancestor) => ancestor.key === entry.key)
        ));
        for (const other of others) {
          let clearance;
          let method = 'bbox';
          if (other.kind === 'path' && expectation.clearanceMethod !== 'bbox') {
            const path = timelineFindPath(timelineReport, { pathKey: other.key });
            if (path && Array.isArray(path.points) && path.points.length > 0) {
              const halfStroke = Number(other.stroke?.width || 0) / 2;
              let nearest = Infinity;
              for (const point of path.points) {
                const distance = Math.hypot(
                  Math.max(text.document.x - point[0], 0, point[0] - (text.document.x + text.document.width)),
                  Math.max(text.document.y - point[1], 0, point[1] - (text.document.y + text.document.height)),
                );
                nearest = Math.min(nearest, distance);
              }
              clearance = nearest - halfStroke;
              method = 'sampled-path-stroke';
            } else {
              clearance = boxSignedClearance(text.document, other.document);
            }
          } else {
            clearance = boxSignedClearance(text.document, other.document);
          }
          checked += 1;
          if (clearance < minClearance) {
            minClearance = clearance;
            worstPair = { key: other.key, id: other.id, kind: other.kind, method };
            worstTimeMs = frame.timeMs;
          }
        }
      }
      if (checked === 0) return unsupported('No comparison elements were available for text clearance.', { requiredMinClearance: required });
      const details = {
        requiredMinClearance: required,
        minClearanceObserved: round(minClearance),
        worstPair,
        worstTimeMs,
        comparisonsChecked: checked,
        method: expectation.clearanceMethod === 'bbox'
          ? 'signed bounding-box clearance (negative means overlap)'
          : 'signed bounding-box clearance, with path objects measured against sampled path stroke geometry (negative means stroke overlap)',
        pathStrokeAware: expectation.clearanceMethod !== 'bbox',
        approximate: true,
        confidence: 'sampled-approximate',
      };
      return minClearance >= required
        ? pass(`Text keeps at least ${required} units of signed bbox clearance across sampled frames.`, details)
        : fail(`Text clearance ${round(minClearance)} is below required ${required} (worst with "${worstPair?.id}").`, details);
    }


    if (type === 'element-path-progress') {
      const motion = analyzeSampledPathMotion(timelineReport, expectation);
      if (!motion.ok) return motion.unsupported ? unsupported(motion.reason, motion.details) : fail(motion.reason, motion.details);
      const failures = [];
      const direction = expectation.expectedDirection;
      if (direction !== undefined && !['forward', 'reverse', 'either'].includes(direction)) {
        return unsupported(`Unknown expectedDirection "${direction}" for path progress.`, { expectedDirection: direction });
      }
      if (direction === 'forward' && motion.signedProgressDelta <= 0.01) failures.push(`net progress ${motion.signedProgressDelta} is not forward`);
      if (direction === 'reverse' && motion.signedProgressDelta >= -0.01) failures.push(`net progress ${motion.signedProgressDelta} is not reverse`);
      const numericChecks = [
        ['minStartProgress', 'startProgress', (a, b) => a >= b],
        ['maxStartProgress', 'startProgress', (a, b) => a <= b],
        ['minEndProgress', 'endProgress', (a, b) => a >= b],
        ['maxEndProgress', 'endProgress', (a, b) => a <= b],
        ['minSignedProgressDelta', 'signedProgressDelta', (a, b) => a >= b],
        ['minAbsProgressDelta', 'signedProgressDelta', (a, b) => Math.abs(a) >= b],
      ];
      for (const [option, field, check] of numericChecks) {
        if (Number.isFinite(expectation[option])) {
          const observed = field === 'signedProgressDelta' ? motion[field] : motion[field];
          if (!check(observed, expectation[option])) failures.push(`${option} ${expectation[option]} not met (${field} ${observed})`);
        }
      }
      if (expectation.requireMonotonic === true && !motion.monotonicForward && !motion.monotonicReverse) {
        failures.push('progress is not monotonic across sampled frames');
      }
      const details = {
        ...motion,
        expectedDirection: direction ?? 'either',
        requireMonotonic: expectation.requireMonotonic === true,
        checks: numericChecks.filter(([option]) => Number.isFinite(expectation[option])).map(([option]) => option),
        limitations: ['Progress requires sampled path geometry and does not by itself prove completed traversal.'],
      };
      return failures.length === 0
        ? pass(`Path progress is consistent with expectations (net ${motion.signedProgressDelta}, direction ${motion.direction}).`, details)
        : fail(`Path progress expectation failed: ${failures.join('; ')}.`, details);
    }

    if (type === 'element-path-coverage') {
      const motion = analyzeSampledPathMotion(timelineReport, expectation);
      if (!motion.ok) return motion.unsupported ? unsupported(motion.reason, motion.details) : fail(motion.reason, motion.details);
      const mode = expectation.traversalMode === 'complete' ? 'complete' : expectation.traversalMode === 'partial' ? 'partial' : 'explicit';
      const requiredCoverage = Number.isFinite(expectation.minCoverageFraction)
        ? Math.max(0, Math.min(1, expectation.minCoverageFraction))
        : mode === 'complete' ? 0.95 : 0.05;
      const failures = [];
      if (motion.coverageFraction < requiredCoverage - EPSILON) {
        failures.push(`path coverage ${motion.coverageFraction} below required ${requiredCoverage}`);
      }
      if (Number.isFinite(expectation.maxPathDistance) && motion.maxPathDistance > expectation.maxPathDistance) {
        failures.push(`max path distance ${motion.maxPathDistance} exceeds ${expectation.maxPathDistance}`);
      }
      const details = {
        ...motion,
        traversalMode: mode,
        requiredCoverageFraction: requiredCoverage,
        expectedDirection: expectation.expectedDirection ?? 'either',
        note: 'Coverage is estimated from sampled progress bins with bounded interpolation between continuous consecutive samples; jumps above the interpolation step are not counted as coverage.',
      };
      return failures.length === 0
        ? pass(`Sampled path coverage ${motion.coverageFraction} meets required ${requiredCoverage} (${mode}).`, details)
        : fail(`Path coverage expectation failed: ${failures.join('; ')}.`, details);
    }

    if (type === 'element-path-completion' || type === 'element-traversal-completion') {
      const motion = analyzeSampledPathMotion(timelineReport, expectation);
      if (!motion.ok) return motion.unsupported ? unsupported(motion.reason, motion.details) : fail(motion.reason, motion.details);
      const mode = expectation.traversalMode === 'partial' ? 'partial' : 'complete';
      const requiredCoverage = Number.isFinite(expectation.minCoverageFraction)
        ? Math.max(0, Math.min(1, expectation.minCoverageFraction))
        : mode === 'complete' ? 0.95 : 0.05;
      const requiredProgress = Number.isFinite(expectation.requiredProgress)
        ? Math.max(0, expectation.requiredProgress)
        : mode === 'complete' ? 0.9 : null;
      const expectedDirection = expectation.expectedDirection;
      const failures = [];
      if (motion.coverageFraction < requiredCoverage - EPSILON) failures.push(`coverage ${motion.coverageFraction} below ${requiredCoverage}`);
      if (requiredProgress !== null) {
        const progressObserved = expectedDirection === 'forward'
          ? motion.signedProgressDelta
          : expectedDirection === 'reverse'
            ? -motion.signedProgressDelta
            : Math.abs(motion.signedProgressDelta);
        if (progressObserved < requiredProgress - EPSILON) failures.push(`progress ${round(progressObserved)} below required ${requiredProgress}`);
      }
      if (expectedDirection === 'forward' && motion.signedProgressDelta <= 0.01) failures.push('traversal did not proceed forward');
      if (expectedDirection === 'reverse' && motion.signedProgressDelta >= -0.01) failures.push('traversal did not proceed in reverse');
      const details = {
        ...motion,
        traversalMode: mode,
        requiredCoverageFraction: requiredCoverage,
        requiredProgress,
        expectedDirection: expectedDirection ?? 'either',
      };
      return failures.length === 0
        ? pass(`Intended ${mode} traversal completed within sampled coverage requirements.`, details)
        : fail(`Traversal completion failed: ${failures.join('; ')}.`, details);
    }

    if (type === 'element-angular-displacement') {
      const hasReferencePoint = expectation.referencePoint && Number.isFinite(expectation.referencePoint.x) && Number.isFinite(expectation.referencePoint.y);
      const referenceSpec = expectation.referenceKey
        ? { key: expectation.referenceKey }
        : expectation.referenceElementId
          ? { elementId: expectation.referenceElementId, componentId: expectation.referenceComponentId }
          : null;
      if (!hasReferencePoint && !referenceSpec) {
        return unsupported('Angular displacement requires referencePoint or referenceElementId/referenceKey.', {});
      }
      const samples = [];
      for (const frame of frames) {
        const element = timelineFindElement(frame, expectation);
        if (!element || !element.center) return fail(`Element "${expectation.elementId || expectation.key}" was not found at ${frame.timeMs} ms.`, { timeMs: frame.timeMs });
        let reference = hasReferencePoint ? { x: expectation.referencePoint.x, y: expectation.referencePoint.y } : null;
        if (!reference) {
          const refElement = timelineFindElement(frame, referenceSpec);
          if (!refElement || !refElement.center) {
            return fail(`Reference element was not found at ${frame.timeMs} ms.`, { timeMs: frame.timeMs, referenceElementId: expectation.referenceElementId || null, referenceKey: expectation.referenceKey || null });
          }
          reference = { x: refElement.center.x, y: refElement.center.y };
        }
        const dx = element.center.x - reference.x;
        const dy = element.center.y - reference.y;
        if (Math.hypot(dx, dy) <= EPSILON) {
          return fail(`Element and reference point coincide at ${frame.timeMs} ms; angle is undefined.`, { timeMs: frame.timeMs });
        }
        samples.push({
          timeMs: frame.timeMs,
          center: { x: round(element.center.x), y: round(element.center.y) },
          reference: { x: round(reference.x), y: round(reference.y) },
          angleDegrees: Math.atan2(dy, dx) * 180 / Math.PI,
        });
      }
      let signedDegrees = 0;
      let absoluteDegrees = 0;
      let maxAngularStepDegrees = 0;
      for (let index = 1; index < samples.length; index += 1) {
        let delta = samples[index].angleDegrees - samples[index - 1].angleDegrees;
        while (delta > 180) delta -= 360;
        while (delta < -180) delta += 360;
        signedDegrees += delta;
        absoluteDegrees += Math.abs(delta);
        maxAngularStepDegrees = Math.max(maxAngularStepDegrees, Math.abs(delta));
        samples[index].angularDeltaDegrees = round(delta);
      }
      samples[0].angularDeltaDegrees = 0;
      const direction = signedDegrees > 0.1 ? 'clockwise' : signedDegrees < -0.1 ? 'counterclockwise' : 'stationary';
      const expectedDirection = expectation.expectedDirection && expectation.expectedDirection !== 'either' ? expectation.expectedDirection : null;
      const minDegrees = Number.isFinite(expectation.minDegrees)
        ? Math.max(0, expectation.minDegrees)
        : Number.isFinite(expectation.minAbsoluteDegrees)
          ? Math.max(0, expectation.minAbsoluteDegrees)
          : null;
      const maxDegrees = Number.isFinite(expectation.maxDegrees) ? Math.max(0, expectation.maxDegrees) : null;
      const failures = [];
      if (minDegrees !== null && absoluteDegrees < minDegrees - EPSILON) failures.push(`angular displacement ${round(absoluteDegrees)}° below ${minDegrees}°`);
      if (maxDegrees !== null && absoluteDegrees > maxDegrees + EPSILON) failures.push(`angular displacement ${round(absoluteDegrees)}° exceeds ${maxDegrees}°`);
      if (expectedDirection) {
        if (expectedDirection !== 'clockwise' && expectedDirection !== 'counterclockwise') {
          return unsupported(`Unknown angular expectedDirection "${expectedDirection}".`, { expectedDirection });
        }
        if (!(Math.abs(signedDegrees) > 0.1)) failures.push('angular motion is stationary');
        else if (direction !== expectedDirection) failures.push(`direction ${direction} does not match expected ${expectedDirection}`);
      }
      const details = {
        reference: hasReferencePoint ? { x: expectation.referencePoint.x, y: expectation.referencePoint.y } : { key: expectation.referenceKey || null, elementId: expectation.referenceElementId || null },
        samples: samples.map((sample) => ({
          timeMs: sample.timeMs,
          center: sample.center,
          reference: sample.reference,
          angleDegrees: round(sample.angleDegrees),
          angularDeltaDegrees: sample.angularDeltaDegrees,
        })),
        totalSignedDegrees: round(signedDegrees),
        totalAbsoluteDegrees: round(absoluteDegrees),
        maxAngularStepDegrees: round(maxAngularStepDegrees),
        direction,
        expectedDirection: expectedDirection || 'either',
        minDegrees,
        maxDegrees,
        screenCoordinateNote: 'Angles use screen coordinates (x right, y down), where increasing atan2 angle is visually clockwise.',
        method: 'sampled element centre angle around a fixed or per-frame reference point with shortest-step unwrapping',
        approximate: true,
        confidence: 'sampled-approximate',
        limitations: ['Angular displacement is sampled; revolutions larger than the sampling resolution or between-sample jumps cannot be guaranteed.'],
      };
      return failures.length === 0
        ? pass(`Angular displacement ${round(absoluteDegrees)}° (${direction}) satisfies expectations.`, details)
        : fail(`Angular displacement expectation failed: ${failures.join('; ')}.`, details);
    }

    if (type === 'element-direction-of-travel') {
      const axis = expectation.axis === 'y' ? 'y' : 'x';
      const expectedRaw = expectation.expectedDirection ?? (expectation.expectedSign === -1 ? 'negative' : 'positive');
      const expectedDirection = ['positive', 'increasing', 'forward', '+'].includes(expectedRaw)
        ? 'positive'
        : ['negative', 'decreasing', 'reverse', '-'].includes(expectedRaw)
          ? 'negative'
          : expectedRaw === 'either' ? 'either' : null;
      if (!expectedDirection) return unsupported(`Unknown expectedDirection "${expectedRaw}" for travel direction.`, { expectedDirection: expectedRaw });
      const centers = [];
      for (const frame of frames) {
        const element = timelineFindElement(frame, expectation);
        if (!element || !element.center) return fail(`Element "${expectation.elementId || expectation.key}" was not found at ${frame.timeMs} ms.`, { timeMs: frame.timeMs });
        centers.push({ timeMs: frame.timeMs, center: element.center });
      }
      if (centers.length < 2) return unsupported('At least two sampled frames are required to measure travel direction.', { sampleCount: centers.length });
      const start = centers[0].center;
      const end = centers[centers.length - 1].center;
      const delta = axis === 'x' ? end.x - start.x : end.y - start.y;
      const minDisplacement = Number.isFinite(expectation.minDisplacement) ? Math.max(0, expectation.minDisplacement) : 0;
      const observedDirection = delta > 0.01 ? 'positive' : delta < -0.01 ? 'negative' : 'stationary';
      const failures = [];
      if (expectedDirection !== 'either' && observedDirection !== expectedDirection) failures.push(`observed ${observedDirection} travel on ${axis}, expected ${expectedDirection}`);
      if (Math.abs(delta) < minDisplacement - EPSILON) failures.push(`displacement ${round(Math.abs(delta))} below minimum ${minDisplacement}`);
      const details = {
        axis,
        expectedDirection,
        minDisplacement,
        startCenter: { x: round(start.x), y: round(start.y) },
        endCenter: { x: round(end.x), y: round(end.y) },
        signedDisplacement: round(delta),
        observedDirection,
        samplesChecked: centers.length,
        method: 'first-to-last sampled centre displacement along one axis',
        approximate: true,
        confidence: 'sampled-approximate',
      };
      return failures.length === 0
        ? pass(`Travel direction along ${axis} is ${observedDirection} (displacement ${round(delta)}).`, details)
        : fail(`Travel direction expectation failed: ${failures.join('; ')}.`, details);
    }

    if (type === 'element-motion-continuity') {
      const specs = Array.isArray(expectation.elements)
        ? expectation.elements
        : Array.isArray(expectation.elementIds)
          ? expectation.elementIds.map((elementId) => ({ elementId, componentId: expectation.componentId }))
          : expectation.elementId || expectation.key
            ? [{ elementId: expectation.elementId, key: expectation.key, componentId: expectation.componentId }]
            : [];
      if (specs.length === 0) return unsupported('No targets configured for motion continuity.', {});
      const maxStepDistance = Number.isFinite(expectation.maxStepDistance) ? Math.max(0, expectation.maxStepDistance) : null;
      const maxSpeed = Number.isFinite(expectation.maxSpeed) ? Math.max(0, expectation.maxSpeed) : null;
      let maxStepFractionOfPath = Number.isFinite(expectation.maxStepFractionOfPath) ? Math.max(0, expectation.maxStepFractionOfPath) : null;
      let pathLength = null;
      if (maxStepFractionOfPath !== null) {
        const path = timelineFindPath(timelineReport, expectation);
        if (!path || !Array.isArray(path.points) || path.points.length < 2) {
          return unsupported('maxStepFractionOfPath requires available path geometry.', { pathElementId: expectation.pathElementId || null });
        }
        pathLength = path.length ?? preparePathPolyline(path).totalLength;
        if (!(pathLength > 0)) return unsupported('Path has zero length for maxStepFractionOfPath.', { pathElementId: path.id });
      }
      if (maxStepDistance === null && maxSpeed === null && maxStepFractionOfPath === null) {
        return unsupported('Motion continuity requires maxStepDistance, maxSpeed or maxStepFractionOfPath.', {});
      }
      const violations = [];
      const targetResults = [];
      let maxStepObserved = 0;
      let maxSpeedObserved = 0;
      let stepsChecked = 0;
      for (const spec of specs) {
        const centers = [];
        for (const frame of frames) {
          const element = timelineFindElement(frame, spec);
          if (!element || !element.center) {
            return fail(`Element "${spec.elementId || spec.key}" was not found at ${frame.timeMs} ms.`, { timeMs: frame.timeMs });
          }
          centers.push({ timeMs: frame.timeMs, center: element.center });
        }
        let maxForTarget = 0;
        for (let index = 1; index < centers.length; index += 1) {
          const previous = centers[index - 1];
          const current = centers[index];
          const dtSeconds = (current.timeMs - previous.timeMs) / 1000;
          if (!(dtSeconds > 0)) continue;
          const distance = Math.hypot(current.center.x - previous.center.x, current.center.y - previous.center.y);
          const speed = distance / dtSeconds;
          stepsChecked += 1;
          maxStepObserved = Math.max(maxStepObserved, distance);
          maxSpeedObserved = Math.max(maxSpeedObserved, speed);
          maxForTarget = Math.max(maxForTarget, distance);
          const limits = [];
          if (maxStepDistance !== null) limits.push(maxStepDistance);
          if (maxSpeed !== null) limits.push(maxSpeed * dtSeconds);
          if (maxStepFractionOfPath !== null && pathLength !== null) limits.push(maxStepFractionOfPath * pathLength);
          const allowed = Math.min(...limits);
          if (distance > allowed + EPSILON) {
            violations.push({
              elementId: spec.elementId,
              key: spec.key,
              fromTimeMs: previous.timeMs,
              toTimeMs: current.timeMs,
              distance: round(distance),
              speed: round(speed),
              allowedStepDistance: round(allowed),
              progressStepEstimate: pathLength ? round(distance / pathLength) : null,
            });
          }
        }
        targetResults.push({ elementId: spec.elementId || null, key: spec.key || null, maxStepObserved: round(maxForTarget), samplesChecked: centers.length });
      }
      const details = {
        targets: targetResults,
        thresholds: {
          maxStepDistance,
          maxSpeed,
          maxStepFractionOfPath,
          pathElementId: expectation.pathElementId || expectation.pathKey || null,
          pathLength: pathLength === null ? null : round(pathLength),
        },
        stepsChecked,
        maxStepObserved: round(maxStepObserved),
        maxSpeedObserved: round(maxSpeedObserved),
        violationCount: violations.length,
        violations: violations.slice(0, 50),
        method: 'sampled consecutive centre displacement thresholds',
        confidence: 'sampled',
        limitations: ['Teleportation or high-speed motion between sampled timestamps cannot be ruled out when it happens to land on valid sampled positions.'],
      };
      return violations.length === 0
        ? pass('Sampled motion is continuous within configured step thresholds.', details)
        : fail(`${violations.length} sampled motion jump(s) exceeded continuity thresholds.`, details);
    }

    if (type === 'element-scale-centre-stable') {
      const trajectory = (timelineReport.trajectories || []).find((entry) => (
        expectation.key
          ? entry.key === expectation.key
          : entry.id === expectation.elementId && (!expectation.componentId || entry.componentId === expectation.componentId)
      ));
      if (!trajectory) {
        return unsupported(`Trajectory for element "${expectation.elementId || expectation.key}" is unavailable.`, {});
      }
      const scalePresent = trajectory.scaleAnimation?.present === true;
      const scaleChanging = trajectory.scaleAnimation?.changing === true || trajectory.scaleAnimation?.present === true && trajectory.scaleAnimation?.minScale !== trajectory.scaleAnimation?.maxScale;
      const sizeChanged = trajectory.sizeRange?.changed === true;
      if (!scaleChanging && !sizeChanged) {
        return unsupported('No sampled scale or size change was present to evaluate scale-centre stability.', {
          scaleAnimation: trajectory.scaleAnimation || null,
          sizeRange: trajectory.sizeRange || null,
        });
      }
      const tolerance = Number.isFinite(expectation.tolerance) ? Math.max(0, expectation.tolerance) : 1;
      const expectedCenter = expectation.expectedCenter && Number.isFinite(expectation.expectedCenter.x) && Number.isFinite(expectation.expectedCenter.y)
        ? { x: expectation.expectedCenter.x, y: expectation.expectedCenter.y }
        : null;
      const samples = Array.isArray(trajectory.samples) ? trajectory.samples : [];
      if (samples.length === 0) return unsupported('Trajectory has no samples.', {});
      const reference = expectedCenter || samples[0].center;
      let maxDistance = 0;
      let worstTimeMs = null;
      for (const sample of samples) {
        if (!sample.center) continue;
        const distance = Math.hypot(sample.center.x - reference.x, sample.center.y - reference.y);
        if (distance > maxDistance) {
          maxDistance = distance;
          worstTimeMs = sample.timeMs;
        }
      }
      const details = {
        reference,
        referenceSource: expectedCenter ? 'explicit expectedCenter' : 'first sampled center',
        tolerance,
        maxDistance: round(maxDistance),
        worstTimeMs,
        framesChecked: samples.length,
        scaleAnimation: trajectory.scaleAnimation,
        sizeRange: trajectory.sizeRange,
        scalePresent,
        method: 'sampled trajectory centre displacement during scale or size change',
        confidence: 'sampled',
      };
      return maxDistance <= tolerance
        ? pass(`Scale or size change keeps the centre within ${tolerance} units of the reference across sampled frames.`, details)
        : fail(`Centre moved ${round(maxDistance)} units while scaling (tolerance ${tolerance}).`, details);
    }

    if (type === 'elements-visible') {
      const specs = Array.isArray(expectation.elements)
        ? expectation.elements
        : (expectation.elementIds || []).map((elementId) => ({ elementId, key: undefined, componentId: expectation.componentId }));
      if (specs.length === 0) return unsupported('No target elements were configured for visibility.');
      const minOpacity = Number.isFinite(expectation.minOpacity) ? expectation.minOpacity : 0.5;
      const requireStroke = expectation.requireStroke === true;
      const failures = [];
      let checked = 0;
      for (const frame of frames) {
        for (const spec of specs) {
          const element = timelineFindElement(frame, spec);
          const id = spec.elementId || spec.key;
          checked += 1;
          if (!element) {
            failures.push({ elementId: id, timeMs: frame.timeMs, reason: 'element missing' });
            continue;
          }
          const visibility = element.visibility;
          if (!visibility || visibility.visible !== true) failures.push({ elementId: id, timeMs: frame.timeMs, reason: 'not visible' });
          if (!visibility || visibility.opacity < minOpacity) failures.push({ elementId: id, timeMs: frame.timeMs, reason: `opacity below ${minOpacity}`, opacity: visibility?.opacity ?? null });
          if (requireStroke && !visibility?.strokeVisible) failures.push({ elementId: id, timeMs: frame.timeMs, reason: 'stroke not visible' });
          if (expectation.requireFill === true && !visibility?.fillVisible) failures.push({ elementId: id, timeMs: frame.timeMs, reason: 'fill not visible' });
        }
      }
      const details = {
        targetIds: specs.map((spec) => spec.elementId || spec.key),
        minOpacity,
        requireStroke,
        framesChecked: frames.length,
        checks: checked,
        failures: failures.slice(0, 50),
        failureCount: failures.length,
        method: 'sampled opacity and paint visibility plus measured bounds',
        confidence: 'sampled',
      };
      return failures.length === 0
        ? pass(`${specs.length} element(s) remain visible across sampled frames.`, details)
        : fail(`${failures.length} visibility check(s) failed across sampled frames.`, details);
    }

    if (type === 'elements-within-viewport') {
      const bounds = timelineReport.document?.documentArtboard || timelineReport.coordinateSystem?.document?.artboard;
      const includeStrokes = expectation.includeStrokes !== false;
      const margin = Number.isFinite(expectation.margin) ? Math.max(0, expectation.margin) : 0;
      const targetSpecs = Array.isArray(expectation.elements)
        ? expectation.elements
        : Array.isArray(expectation.elementIds)
          ? expectation.elementIds.map((elementId) => ({ elementId, componentId: expectation.componentId }))
          : null;
      const targetKeys = Array.isArray(expectation.keys) ? new Set(expectation.keys) : null;
      const violations = [];
      let checked = 0;
      for (const frame of frames) {
        const candidates = targetSpecs
          ? targetSpecs.map((spec) => ({ spec, element: timelineFindElement(frame, spec) }))
          : frame.elements
            .filter((entry) => entry.kind !== 'group' && entry.document && entry.confidence !== 'unsupported' && (!targetKeys || targetKeys.has(entry.key)))
            .map((entry) => ({ spec: { key: entry.key }, element: entry }));
        for (const { spec, element } of candidates) {
          const id = spec.elementId || spec.key || 'unknown';
          if (!element) {
            violations.push({ elementId: id, timeMs: frame.timeMs, reason: 'element missing' });
            continue;
          }
          const box = includeStrokes ? (element.stroke?.adjustedDocumentBounds || element.document) : element.document;
          const overflow = outsideAmounts(box, bounds);
          const adjusted = {
            left: Math.max(0, overflow.left - margin),
            top: Math.max(0, overflow.top - margin),
            right: Math.max(0, overflow.right - margin),
            bottom: Math.max(0, overflow.bottom - margin),
          };
          checked += 1;
          if (hasOutsideAmount(adjusted)) {
            violations.push({
              elementId: element.id,
              elementKey: element.key,
              timeMs: frame.timeMs,
              overflow: {
                left: round(adjusted.left),
                top: round(adjusted.top),
                right: round(adjusted.right),
                bottom: round(adjusted.bottom),
              },
              approximate: includeStrokes && Boolean(element.stroke?.adjustedDocumentBounds),
            });
          }
        }
      }
      const details = {
        bounds: roundBox(bounds),
        includeStrokes,
        margin,
        checks: checked,
        violationCount: violations.length,
        violations: violations.slice(0, 50),
        method: 'measured document bounds at sampled frames',
      };
      return violations.length === 0
        ? pass('All target geometry remains inside the document viewport across sampled frames.', details)
        : fail(`${violations.length} viewport containment check(s) failed across sampled frames.`, details);
    }

    return unsupported(`Unsupported semantic expectation type "${type}".`, {});
  });

  const passed = results.filter((result) => result.status === 'passed').length;
  const failed = results.filter((result) => result.status === 'failed').length;
  const unsupportedCount = results.filter((result) => result.status === 'unsupported').length;
  return {
    schemaVersion: 1,
    reportType: 'stagemind.canvas.semantic-expectations',
    source: options.source ?? null,
    status: results.length === 0 ? 'not_evaluated' : failed > 0 ? 'failed' : unsupportedCount > 0 ? 'partial' : 'passed',
    summary: {
      total: results.length,
      passed,
      failed,
      unsupported: unsupportedCount,
      failedIds: results.filter((result) => result.status === 'failed').map((result) => result.id),
    },
    results,
    limitations: [
      'Semantic expectations are evaluated against sampled timeline frames and approximate geometry.',
      'Explicit expectations are supplied as data; the generic inspection engine contains no scenario-specific rules.',
    ],
  };
}

function actionForFinding(finding) {
  const targetIds = [finding.elementId, finding.aId, finding.bId, finding.textId, finding.objectId].filter((value) => typeof value === 'string');
  const base = {
    severity: finding.severity || 'warning',
    confidence: finding.confidence || 'measured',
    targetIds: [...new Set(targetIds)],
    automatic: false,
    evidenceCode: finding.code,
  };
  switch (finding.code) {
    case 'spatial.sketch-viewport-mismatch':
      return { ...base, code: 'boundary.review-sketch-framing', action: 'Review sketch framing and viewport mapping; a sketch artboard extends beyond the document viewport.', data: { overhang: finding.overhang || null } };
    case 'spatial.object-containment':
      return { ...base, code: 'objects.review-containment', action: 'Review the candidate containment relationship; intentional containment and accidental overlap require explicit semantic confirmation.', data: { containerId: finding.containerId || null, containedId: finding.containedId || null, intentionalContainment: finding.intentionalContainment ?? null } };
    case 'spatial.measurement-unsupported':
      return { ...base, code: 'measurement.review-unsupported', action: 'Review the element whose geometry could not be measured natively.', data: { elementId: finding.elementId || null } };
    case 'spatial.viewport-clipping':
    case 'spatial.document-overflow':
      return { ...base, code: 'geometry.move-or-resize-inside-viewport', action: 'Move or resize the element so measured geometry fits inside the rendered document viewport.', data: { overflow: finding.overflow || null } };
    case 'spatial.artboard-overflow':
      return { ...base, code: 'geometry.fit-inside-artboard', action: 'Adjust the element or its transform so it fits inside its sketch artboard.', data: { overflow: finding.overflow || null } };
    case 'spatial.transformed-group-overflow':
      return { ...base, code: 'geometry.review-group-transform', action: 'Review the group transform or child placement; transformed bounds exceed the sketch artboard.', data: { overflow: finding.overflow || null } };
    case 'spatial.text-overflow':
      return { ...base, code: 'text.fit-or-move', action: 'Shorten the text, reduce font size, or move it so measured text bounds fit available space.', data: { text: finding.text || null } };
    case 'spatial.text-text-overlap':
      return { ...base, code: 'text.increase-separation', action: 'Move overlapping labels apart to increase readable clearance.', data: { overlapBox: finding.overlapBox || null } };
    case 'spatial.text-object-overlap':
      return { ...base, code: 'text.move-away-from-object', action: 'Reposition the label or object to remove the candidate bounding-box overlap.', data: { overlapBox: finding.overlapBox || null } };
    case 'spatial.potential-object-interference':
      return { ...base, code: 'objects.review-bbox-overlap', action: 'Review the overlapping objects; bounding boxes overlap, but exact shape intersection is not established.', data: { overlapBox: finding.overlapBox || null, classification: finding.classification || null, filledRegionOverlap: finding.filledRegionOverlap || null, strokePathProximity: finding.strokePathProximity || null, confirmedVisibleInterference: finding.confirmedVisibleInterference === true, uncertainty: finding.uncertainty || [] } };
    case 'spatial.confirmed-visible-interference':
      return { ...base, code: 'objects.review-confirmed-visible-interference', action: 'Review the sampled native-geometry evidence for visible interference; sampled proof is not a mathematically exact continuous intersection.', data: { overlapBox: finding.overlapBox || null, classification: finding.classification || null, filledRegionOverlap: finding.filledRegionOverlap || null, filledRegionEvidence: finding.filledRegionEvidence || null, strokePathProximity: finding.strokePathProximity || null, strokePathEvidence: finding.strokePathEvidence || null, uncertainty: finding.uncertainty || [] } };
    case 'spatial.stroke-extent-overflow':
      return { ...base, code: 'stroke.review-boundary-extent', action: 'Review stroke width or element placement near the viewport boundary.', data: { strokeWidth: finding.strokeWidth ?? null } };
    case 'trajectory.scale-origin-displacement':
      return { ...base, code: 'animation.review-scale-origin', action: 'Verify the intended scale origin or adjust the transform/animation so scaling does not unexpectedly displace the element centre.', data: { maxCentreDisplacement: finding.maxCentreDisplacement ?? null, scaleAnimation: finding.scaleAnimation || null } };
    case 'trajectory.time-indexed-collision':
      return { ...base, code: 'animation.review-collision-times', action: 'Review the trajectory around the sampled timestamps where a candidate collision occurs.', data: { timesMs: finding.timesMs || [], overlapBox: finding.overlapBox || null } };
    case 'trajectory.text-object-separation-change':
      return { ...base, code: 'animation.review-label-association', action: 'Check whether the label remains associated with its intended object throughout the animation.', data: { textId: finding.textId, objectId: finding.objectId, clearance: finding.clearance || null, centreDistance: finding.centreDistance || null } };
    default:
      return { ...base, code: 'inspection.review-finding', action: 'Review this inspection finding with the director or author.', data: {} };
  }
}

export function buildVisualQualityReport(spatialReport, options = {}) {
  if (!spatialReport || !Array.isArray(spatialReport.elements)) {
    throw new Error('buildVisualQualityReport requires a spatial report');
  }
  const timelineReport = options.timelineReport || null;
  const expectationsReport = options.expectationsReport || null;
  const geometryFindings = Array.isArray(spatialReport.diagnostics) ? spatialReport.diagnostics : [];
  const boundaryCodes = new Set([
    'spatial.sketch-viewport-mismatch',
    'spatial.artboard-overflow',
    'spatial.transformed-group-overflow',
    'spatial.viewport-clipping',
    'spatial.document-overflow',
    'spatial.stroke-extent-overflow',
    'spatial.text-overflow',
  ]);
  const boundaryViolations = geometryFindings.filter((finding) => boundaryCodes.has(finding.code));
  const potentialCollisions = (spatialReport.relationships || [])
    .filter((relationship) => ['text-to-text-overlap', 'text-to-object-overlap', 'object-overlap'].includes(relationship.type))
    .map((relationship) => ({ ...relationship, severity: 'warning', confidence: relationship.confidence || 'candidate-bbox' }));
  const animationFindings = timelineReport && Array.isArray(timelineReport.diagnostics) ? timelineReport.diagnostics : [];
  const semanticFailed = expectationsReport && Array.isArray(expectationsReport.results)
    ? expectationsReport.results.filter((result) => result.status === 'failed')
    : [];
  const semanticUnsupported = expectationsReport && Array.isArray(expectationsReport.results)
    ? expectationsReport.results.filter((result) => result.status === 'unsupported')
    : [];
  const semanticPassed = expectationsReport && Array.isArray(expectationsReport.results)
    ? expectationsReport.results.filter((result) => result.status === 'passed')
    : [];
  const placement = spatialReport.freeSpace ? {
    approximate: true,
    method: spatialReport.freeSpace.method,
    minimumClearance: spatialReport.freeSpace.minimumClearance,
    bounds: spatialReport.freeSpace.bounds,
    occupiedRegionCount: spatialReport.freeSpace.occupiedRegions?.length ?? 0,
    candidateEmptyRegions: spatialReport.freeSpace.candidateEmptyRegions || [],
    suggestedLabelRegions: spatialReport.freeSpace.suggestedLabelRegions || [],
    limitations: spatialReport.freeSpace.limitations || [],
  } : null;
  const suggestedCorrectiveActions = [];
  for (const finding of [...geometryFindings, ...animationFindings]) {
    if (finding.code === 'trajectory.sampled-coverage') continue;
    suggestedCorrectiveActions.push(actionForFinding(finding));
  }
  for (const result of semanticFailed) {
    const targetIds = [
      result.details?.worstPair?.id,
      ...(Array.isArray(result.details?.targetIds) ? result.details.targetIds : []),
      ...(result.details?.violations || []).map((entry) => entry.elementId),
    ].filter((value) => typeof value === 'string');
    suggestedCorrectiveActions.push({
      code: 'semantic.review-expectation-failure',
      action: `Review failed explicit expectation "${result.id}": ${result.message}`,
      severity: 'error',
      confidence: result.confidence || 'sampled',
      targetIds: [...new Set(targetIds)],
      automatic: false,
      evidenceCode: 'semantic.expectation.failed',
      data: { expectationId: result.id, type: result.type, details: result.details || {} },
    });
  }
  if (placement) {
    for (const region of (placement.suggestedLabelRegions || []).slice(0, 2)) {
      suggestedCorrectiveActions.push({
        code: 'placement.consider-label-region',
        action: 'Consider an approximate candidate empty region for label placement; no drawing was modified.',
        severity: 'info',
        confidence: 'approximate',
        targetIds: [],
        automatic: false,
        evidenceCode: 'freeSpace.suggestedLabelRegion',
        data: { region },
      });
    }
  }
  const severityCounts = { error: 0, warning: 0, info: 0 };
  for (const finding of [...geometryFindings, ...animationFindings]) {
    const key = finding.severity === 'error' ? 'error' : finding.severity === 'warning' ? 'warning' : 'info';
    severityCounts[key] += 1;
  }
  severityCounts.error += semanticFailed.length;
  const animationDetails = timelineReport ? {
    schemaVersion: timelineReport.schemaVersion,
    sampling: timelineReport.sampling,
    trajectoryCount: timelineReport.trajectories?.length ?? 0,
    trajectories: (timelineReport.trajectories || []).map((trajectory) => ({
      key: trajectory.key,
      id: trajectory.id,
      kind: trajectory.kind,
      centerDisplacement: trajectory.centerDisplacement,
      trajectoryBounds: trajectory.trajectoryBounds,
      sizeRange: trajectory.sizeRange,
      scaleAnimation: trajectory.scaleAnimation,
      scaleOriginDisplacementCandidate: trajectory.scaleOriginDisplacementCandidate,
    })),
    scaleOriginDisplacements: timelineReport.scaleOriginDisplacements || [],
    timeIndexedCollisions: timelineReport.timeIndexedCollisions || [],
    textObjectSeparationChanges: timelineReport.textObjectSeparationChanges || [],
  } : {
    status: 'not_sampled',
    note: 'No multi-frame timeline inspection was attached to this quality report.',
  };
  const semantic = expectationsReport || {
    status: 'not_evaluated',
    summary: { total: 0, passed: 0, failed: 0, unsupported: 0, failedIds: [] },
    results: [],
    note: 'No explicit semantic expectations were evaluated for this report.',
  };
  return {
    schemaVersion: SPATIAL_QUALITY_REPORT_SCHEMA_VERSION,
    reportType: SPATIAL_QUALITY_REPORT_TYPE,
    document: spatialReport.document,
    summary: {
      status: semanticFailed.length > 0 || severityCounts.error > 0 ? 'failed' : severityCounts.warning > 0 ? 'warning' : 'passed',
      counts: {
        geometryFindings: geometryFindings.length,
        boundaryViolations: boundaryViolations.length,
        potentialCollisions: potentialCollisions.length,
        animationFindings: animationFindings.length,
        scaleOriginDisplacements: timelineReport?.scaleOriginDisplacements?.length ?? 0,
        timeIndexedCollisions: timelineReport?.timeIndexedCollisions?.length ?? 0,
        textObjectSeparationChanges: timelineReport?.textObjectSeparationChanges?.length ?? 0,
        suggestedLabelRegions: placement?.suggestedLabelRegions?.length ?? 0,
        semanticPassed: semanticPassed.length,
        semanticFailed: semanticFailed.length,
        semanticUnsupported: semanticUnsupported.length,
        suggestedActions: suggestedCorrectiveActions.length,
      },
      severityCounts,
    },
    geometryFindings,
    boundaryViolations,
    potentialCollisions,
    sampledAnimationFindings: animationFindings,
    animationSampling: timelineReport ? {
      mode: timelineReport.animation?.mode ?? 'unknown',
      sampling: timelineReport.sampling,
      trajectoryScope: timelineReport.animation?.trajectoryScope || 'sampled-frame-sequence',
      coverage: timelineReport.sampling?.coverage || null,
    } : { status: 'not_sampled' },
    sampledAnimationDetails: animationDetails,
    availablePlacementRegions: placement,
    semanticExpectations: semantic,
    semanticExpectationFailures: semanticFailed,
    severityCounts,
    measurementConfidence: {
      singleFrame: spatialReport.measurement?.confidenceSummary || null,
      animation: timelineReport ? 'sampled-frame-sequence (not mathematically guaranteed)' : 'not sampled',
      freeSpace: placement ? 'approximate occupancy grid' : 'unavailable',
      hitTesting: options.hitTest ? 'approximate bounding-box candidate' : 'not requested',
    },
    hitTest: options.hitTest || null,
    suggestedCorrectiveActions,
    limitations: [
      'Read-only inspection report; no automatic drawing modifications are performed.',
      'Bounding-box overlaps and containment are candidates, not exact geometric intersections.',
      'Free-space and label-placement regions are approximate occupancy-grid results.',
      'Animation results cover sampled timestamps only; motion between samples is not mathematically guaranteed.',
      'Semantic expectations are supplied explicitly as data and evaluated independently of scenario-specific hardcoded rules.',
    ],
  };
}

function elementTextApiAvailable(elements) {
  return elements.some((entry) => entry.kind === 'text' && entry.text && entry.text.computedTextLengthSupported);
}

function findDocumentElement(visualDocument, componentId, elementId) {
  const component = visualDocument.components.find((entry) => entry.id === componentId);
  if (!component || component.kind !== 'sketch') return null;
  const search = (list) => {
    for (const element of list || []) {
      if (!element || typeof element !== 'object') continue;
      if (element.id === elementId) return element;
      if (element.kind === 'group') {
        const nested = search(element.children);
        if (nested) return nested;
      }
    }
    return null;
  };
  return search(component.elements || []);
}
