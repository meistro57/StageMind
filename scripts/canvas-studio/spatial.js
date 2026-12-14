export const SPATIAL_REPORT_SCHEMA_VERSION = 1;
export const SPATIAL_REPORT_TYPE = 'stagemind.canvas.spatial-inspection';

const EPSILON = 0.01;
const CONTAINMENT_TOLERANCE = 0.5;
const NEARBY_DISTANCE = 48;
const NEARBY_LIMIT = 5;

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

function finiteBox(box) {
  return Boolean(box) && ['x', 'y', 'width', 'height'].every((key) => Number.isFinite(box[key]));
}

function matrixArray(matrix) {
  if (!matrix) return null;
  return [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f].map((value) => round(value, 6));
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
  const widthValue = (computed && computed.strokeWidth) || visual.getAttribute('stroke-width') || '0';
  const width = Number.parseFloat(widthValue);
  const hasStroke = strokeValue !== 'none' && strokeValue !== '' && Number.isFinite(width) && width > 0;
  return {
    hasStroke,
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
    hasAnimation = Boolean(svg.querySelector('animate,animateTransform'));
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
          distanceToArtboardEdges: artboardEdges,
          distanceToSketchArtboardEdges: sketchEdges,
          nearby: [],
          text,
          stroke,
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
          const strokeOverflowActive = (strokeOverflowSketch && hasOutsideAmount(strokeOverflowSketch))
            || hasOutsideAmount(strokeOverflowDocument);
          if (strokeOverflowActive && !sketchOverflowActive && !documentOverflowActive) {
            addDiagnostic(
              'spatial.stroke-extent-overflow',
              'warning',
              `Element "${element.id}" stroke extent may extend beyond the artboard or document viewport (approximate half-stroke expansion).`,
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
        const containerElement = findDocumentElement(visualDocument, container.componentId, container.id);
        const textualContainment = contained.kind === 'text' && container.kind !== 'text';
        const containerShape = container.kind === 'rect' || container.kind === 'circle' || container.kind === 'ellipse'
          || (container.kind === 'path' && containerElement && containerElement.fill !== undefined && containerElement.fill !== 'none');
        const intentionalContainment = textualContainment || Boolean(containerShape);
        const relationship = {
          type: 'contains',
          containerKey: container.key,
          containedKey: contained.key,
          containerId: container.id,
          containedId: contained.id,
          classification: 'bbox-containment-candidate',
          intentionalContainment,
          containmentReason: textualContainment
            ? 'text bounding box is contained by a larger object bounding box'
            : containerShape
              ? 'smaller object bounding box is contained by a closed shape container bounding box'
              : 'bounding box containment candidate; exact shape containment not established',
          exactShapeContainment: false,
          confidence: 'candidate-bbox',
          note: 'Containment is derived from measured bounding boxes, not exact geometry intersection.',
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
            confidence: 'candidate-bbox',
            exactShapeContainment: false,
          },
        );
        continue;
      }

      if (overlap) {
        const overlapBox = roundBox(overlap);
        const bothText = a.kind === 'text' && b.kind === 'text';
        const oneText = a.kind === 'text' || b.kind === 'text';
        if (bothText) {
          relationships.push({
            type: 'text-to-text-overlap',
            aKey: a.key,
            bKey: b.key,
            aId: a.id,
            bId: b.id,
            overlapBox,
            classification: 'bbox-overlap-candidate',
            exactIntersection: false,
            confidence: 'candidate-bbox',
            note: 'Bounding-box overlap is a candidate warning; exact glyph intersection was not established.',
          });
          addDiagnostic('spatial.text-text-overlap', 'warning', `Text "${a.id}" and "${b.id}" have overlapping bounding boxes (candidate warning).`, {
            aKey: a.key,
            bKey: b.key,
            aId: a.id,
            bId: b.id,
            overlapBox,
            exactIntersection: false,
            confidence: 'candidate-bbox',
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
            classification: 'bbox-overlap-candidate',
            exactIntersection: false,
            confidence: 'candidate-bbox',
            note: 'Bounding-box overlap is a candidate warning; exact text/shape intersection was not established.',
          });
          addDiagnostic('spatial.text-object-overlap', 'warning', `Text "${textElement.id}" partially overlaps object "${objectElement.id}" (candidate warning).`, {
            textKey: textElement.key,
            objectKey: objectElement.key,
            textId: textElement.id,
            objectId: objectElement.id,
            overlapBox,
            exactIntersection: false,
            confidence: 'candidate-bbox',
          });
        } else {
          relationships.push({
            type: 'object-overlap',
            aKey: a.key,
            bKey: b.key,
            aId: a.id,
            bId: b.id,
            overlapBox,
            classification: 'bbox-overlap-candidate',
            exactIntersection: false,
            confidence: 'candidate-bbox',
            note: 'Bounding-box overlap is a candidate warning; exact geometric intersection was not established.',
          });
          addDiagnostic('spatial.potential-object-interference', 'warning', `Objects "${a.id}" and "${b.id}" have overlapping bounding boxes (candidate interference).`, {
            aKey: a.key,
            bKey: b.key,
            aId: a.id,
            bId: b.id,
            overlapBox,
            exactIntersection: false,
            confidence: 'candidate-bbox',
          });
        }
        continue;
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

  return {
    schemaVersion: SPATIAL_REPORT_SCHEMA_VERSION,
    reportType: SPATIAL_REPORT_TYPE,
    document: {
      id: visualDocument.id,
      revision: options.revision ?? null,
      source: options.source ?? null,
      width: visualDocument.width ?? documentArtboard.width,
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
      note: 'Read-only boundary investigation. Production layout semantics were not changed.',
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
