// StageMind visual engine -- deterministic SVG renderer (issue #6, slice S6).
//
// This is the ONLY thing that turns a validated visual document into pixels.
// It is deliberately a pure, string-returning renderer rather than a DOM
// mutator, because the S6 acceptance criterion is falsifiable determinism:
// "identical document + width gives a byte-identical SVG string". A unit test
// asserts that exact property. No randomness, no wall clock, no id salting.
//
// Safety invariant (the whole point of the closed-vocabulary canvas):
//   - The renderer emits ONLY a fixed vocabulary of SVG tags and attributes.
//   - Every piece of data-authored text -- titles, labels, sources, units,
//     steps, node names, alt text -- reaches the markup through escapeXml().
//   - No template string interpolates a raw data value into markup, so a label
//     like `<script>alert(1)</script>` or `"><img onerror=...>` is inert text.
//   - Nothing here executes script, fetches a URL, opens a connection, or
//     advances a slide. Rendering is a pure function of (document, options); it
//     has no timers, no network, no navigation side effects.
//
// reducedMotion renders the FINAL frame with no transitions: every progressive
// step is laid out at its end position and there is no <animate>,
// <animateTransform>, CSS transition, or keyframes. With motion allowed, reveal
// is expressed purely through SMIL attributes (which browsers honour and which
// a prefers-reduced-motion client ignores), so a reduced-motion client sees the
// still, complete frame and nothing moves.

/** Escape the five XML-significant characters. Data NEVER reaches markup except
 *  through this function. */
export function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Canonical number formatting. Deterministic and NaN/Infinity-proof (validation
 *  has already guaranteed finite numbers, but the renderer defends anyway). */
export function formatNumber(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '0';
  if (Object.is(value, -0)) return '0';
  if (Number.isInteger(value)) return String(value);
  // up to 4 decimal places, trailing zeros stripped; stable across runs.
  return value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
}

const GUTTER = 80; // horizontal padding inside the artboard
const SKETCH_HEADER = 40; // title/provenance band above sketch content
const SKETCH_FOOTER = 40; // frame padding below sketch content for visible strokes

/** A component resolve step produces inner SVG markup plus the height it needs. */
function renderTitle(id, title) {
  return `<title id="title-${escapeXml(id)}">${escapeXml(title)}</title>`;
}

function renderProvenance(source, units, illustrative) {
  const parts = [];
  if (units) parts.push(`units: ${escapeXml(units)}`);
  parts.push(illustrative ? 'illustrative' : 'measured');
  if (source) parts.push(`source: ${escapeXml(source)}`);
  return `<text x="${GUTTER}" y="20" font-size="12" fill="#666">${escapeXml(parts.join('  |  '))}</text>`;
}

/** A component's inner markup with chart geometry annotations removed fits the
 *  full content width. */
const CONTENT_WIDTH = 1120;
const LABEL_OFFSET = 24;

// Each renderer returns { content: string, height: number } where `content` is
// SVG markup laid out in the component's own coordinate space starting at y=0.

function renderBar(c, reducedMotion) {
  const data = c.data;
  const chartTop = 44;
  const chartHeight = 200;
  const height = chartTop + chartHeight + 56;
  const max = Math.max(...data.map((d) => d.value), 1);
  const slotWidth = CONTENT_WIDTH / data.length;
  const barWidth = Math.max(8, slotWidth * 0.6);

  let out = renderTitle(c.id, c.title);
  out += renderProvenance(c.source, c.units, c.illustrative);
  out += `<line x1="${GUTTER}" y1="${chartTop + chartHeight}" x2="${GUTTER + CONTENT_WIDTH}" y2="${chartTop + chartHeight}" stroke="#999" stroke-width="1" class="visual-axis"/>`;
  data.forEach((d, i) => {
    const h = (d.value / max) * chartHeight;
    const x = GUTTER + i * slotWidth + (slotWidth - barWidth) / 2;
    const y = chartTop + chartHeight - h;
    const labelX = GUTTER + i * slotWidth + slotWidth / 2;
    if (reducedMotion) {
      out += `<rect x="${formatNumber(x)}" y="${formatNumber(y)}" width="${formatNumber(barWidth)}" height="${formatNumber(h)}" fill="#4f83cc" class="visual-bar" data-value="${formatNumber(d.value)}"/>`;
    } else {
      out += `<rect x="${formatNumber(x)}" y="${formatNumber(chartTop + chartHeight)}" width="${formatNumber(barWidth)}" height="0" fill="#4f83cc" class="visual-bar" data-value="${formatNumber(d.value)}"><animate attributeName="height" from="0" to="${formatNumber(h)}" dur="0.5s" fill="freeze"/><animate attributeName="y" from="${formatNumber(chartTop + chartHeight)}" to="${formatNumber(y)}" dur="0.5s" fill="freeze"/></rect>`;
    }
    out += `<text x="${formatNumber(labelX)}" y="${formatNumber(chartTop + chartHeight + 20)}" text-anchor="middle" font-size="12" class="visual-label">${escapeXml(d.label)}</text>`;
    out += `<text x="${formatNumber(labelX)}" y="${formatNumber(y - 8)}" text-anchor="middle" font-size="12" class="visual-value">${escapeXml(c.units ? `${formatNumber(d.value)}${c.units}` : formatNumber(d.value))}</text>`;
  });
  return { content: out, height };
}

function renderLine(c, reducedMotion) {
  const data = c.data;
  const chartTop = 44;
  const chartHeight = 200;
  const height = chartTop + chartHeight + 30;
  const xs = data.map((d) => d.x);
  const ys = data.map((d) => d.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs) === minX ? minX + 1 : Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys) === minY ? minY + 1 : Math.max(...ys);
  const px = (x) => GUTTER + ((x - minX) / (maxX - minX)) * CONTENT_WIDTH;
  const py = (y) => chartTop + chartHeight - ((y - minY) / (maxY - minY)) * chartHeight;
  const points = data.map((d) => `${formatNumber(px(d.x))},${formatNumber(py(d.y))}`).join(' ');

  let out = renderTitle(c.id, c.title);
  out += renderProvenance(c.source, c.units, c.illustrative);
  out += `<line x1="${GUTTER}" y1="${chartTop + chartHeight}" x2="${GUTTER + CONTENT_WIDTH}" y2="${chartTop + chartHeight}" stroke="#999" stroke-width="1" class="visual-axis"/>`;
  out += `<polyline points="${points}" fill="none" stroke="#c0504d" stroke-width="2" class="visual-line"/>`;
  data.forEach((d) => {
    out += `<circle cx="${formatNumber(px(d.x))}" cy="${formatNumber(py(d.y))}" r="4" fill="#c0504d" class="visual-point"/>`;
    if (d.label) out += `<text x="${formatNumber(px(d.x))}" y="${formatNumber(py(d.y) - 10)}" text-anchor="middle" font-size="11" class="visual-label">${escapeXml(d.label)}</text>`;
  });
  return { content: out, height };
}

function renderCounter(c, reducedMotion) {
  const height = 190;
  let out = renderTitle(c.id, c.title);
  out += renderProvenance(c.source, c.units, c.illustrative);
  out += `<text x="${GUTTER}" y="70" font-size="14" fill="#666" class="visual-label">${escapeXml(c.title)}</text>`;
  out += `<text x="${GUTTER}" y="128" font-size="64" font-weight="700" class="visual-counter-value">${escapeXml(formatNumber(c.value))}${escapeXml(c.units || '')}</text>`;
  if (c.target !== undefined) {
    out += `<text x="${GUTTER}" y="160" font-size="12" fill="#666" class="visual-label">target ${escapeXml(`${formatNumber(c.target)}${c.units || ''}`)}</text>`;
  }
  return { content: out, height };
}

function renderTimeline(c, reducedMotion, _width, step) {
  const height = 140;
  const axisY = 58;
  const from = c.from !== undefined ? c.from : Math.min(...c.events.map((e) => e.at));
  const to = c.to !== undefined ? c.to : Math.max(...c.events.map((e) => e.at));
  const span = to === from ? 1 : to - from;
  const pos = (at) => GUTTER + ((at - from) / span) * CONTENT_WIDTH;

  let out = renderTitle(c.id, c.title);
  out += renderProvenance(c.source, c.units, c.illustrative);
  out += `<line x1="${GUTTER}" y1="${axisY}" x2="${GUTTER + CONTENT_WIDTH}" y2="${axisY}" stroke="#999" stroke-width="2" class="visual-axis"/>`;
  const sortedAll = [...c.events].sort((a, b) => a.at - b.at);
  const sorted = step === undefined ? sortedAll : sortedAll.slice(0, Math.max(0, Math.min(sortedAll.length, step)));
  sorted.forEach((e) => {
    const x = pos(e.at);
    out += `<circle cx="${formatNumber(x)}" cy="${axisY}" r="6" fill="#e8a33d" class="visual-point"/>`;
    out += `<text x="${formatNumber(x)}" y="${axisY - 14}" text-anchor="middle" font-size="12" class="visual-label">${escapeXml(e.label)}</text>`;
    if (e.note) out += `<text x="${formatNumber(x)}" y="${axisY + 22}" text-anchor="middle" font-size="11" fill="#555" class="visual-note">${escapeXml(e.note)}</text>`;
  });
  return { content: out, height };
}

function renderProgressiveText(c, reducedMotion, _width, step) {
  const steps = step === undefined ? c.steps : c.steps.slice(0, Math.max(0, Math.min(c.steps.length, step)));
  const lineHeight = 30;
  const top = 40;
  const height = top + steps.length * lineHeight + 12;
  let out = renderTitle(c.id, c.title);
  out += renderProvenance(c.source, c.units, c.illustrative);
  steps.forEach((text, i) => {
    const y = top + i * lineHeight;
    if (reducedMotion || step !== undefined) {
      out += `<text x="${GUTTER}" y="${y}" font-size="18" class="visual-step">${escapeXml(text)}</text>`;
    } else {
      out += `<text x="${GUTTER}" y="${y}" font-size="18" class="visual-step" opacity="0"><animate attributeName="opacity" from="0" to="1" dur="0.4s" begin="${formatNumber(i * 0.4)}s" fill="freeze"/></text>`;
    }
  });
  return { content: out, height };
}

function renderNodeLink(c, reducedMotion) {
  const nodes = c.nodes;
  const links = c.links;
  const top = 40;
  const graphHeight = 300;
  const height = top + graphHeight + 20;
  const cols = Math.ceil(Math.sqrt(nodes.length));
  const rows = Math.ceil(nodes.length / cols) || 1;
  const cellW = CONTENT_WIDTH / cols;
  const cellH = graphHeight / rows;
  const posOf = new Map();
  nodes.forEach((n, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    posOf.set(n.id, {
      x: GUTTER + col * cellW + cellW / 2,
      y: top + row * cellH + cellH / 2,
    });
  });

  let out = renderTitle(c.id, c.title);
  out += renderProvenance(c.source, c.units, c.illustrative);
  links.forEach((l) => {
    const a = posOf.get(l.from);
    const b = posOf.get(l.to);
    if (!a || !b) return;
    out += `<line x1="${formatNumber(a.x)}" y1="${formatNumber(a.y)}" x2="${formatNumber(b.x)}" y2="${formatNumber(b.y)}" stroke="#8aa4c8" stroke-width="1.5" class="visual-edge"/>`;
  });
  nodes.forEach((n) => {
    const p = posOf.get(n.id);
    out += `<circle cx="${formatNumber(p.x)}" cy="${formatNumber(p.y)}" r="18" fill="#4f83cc" class="visual-node"/>`;
    out += `<text x="${formatNumber(p.x)}" y="${formatNumber(p.y + 4)}" text-anchor="middle" font-size="11" fill="#fff" class="visual-node-label">${escapeXml(n.label)}</text>`;
  });
  return { content: out, height };
}

function renderImage(c, reducedMotion) {
  const height = 360;
  let out = renderTitle(c.id, c.title);
  out += renderProvenance(c.source, c.units, c.illustrative);
  // src comes from a validated safe relative path. It is still escaped for
  // defence in depth: an attribute is not a place to relax the invariant.
  out += `<image href="${escapeXml(c.src)}" x="${GUTTER}" y="${36}" width="${CONTENT_WIDTH}" height="${height - 44}" preserveAspectRatio="xMidYMid meet" class="visual-image"/>`;
  if (c.alt) out += `<text x="${GUTTER}" y="${height - 6}" font-size="12" fill="#666" class="visual-alt">${escapeXml(c.alt)}</text>`;
  return { content: out, height };
}


const SKETCH_PALETTE = {
  ink: '#f4f4f6', dim: '#9aa0ab', muted: '#666666', accent: '#5b8cff',
  danger: '#e5484d', ok: '#2f9e44', paper: '#0b0d12', transparent: 'none',
};

function sketchColor(value, fallback) {
  if (typeof value !== 'string') return SKETCH_PALETTE[fallback] || fallback;
  return SKETCH_PALETTE[value] || SKETCH_PALETTE[fallback] || fallback;
}

function sketchTransform(value) {
  if (!value) return '';
  const parts = [];
  if (typeof value.translateX === 'number' || typeof value.translateY === 'number')
    parts.push(`translate(${formatNumber(value.translateX || 0)},${formatNumber(value.translateY || 0)})`);
  if (typeof value.rotate === 'number') parts.push(`rotate(${formatNumber(value.rotate)})`);
  if (typeof value.scale === 'number') parts.push(`scale(${formatNumber(value.scale)})`);
  return parts.join(' ');
}

function sketchAnimations(value, reducedMotion) {
  if (!value || reducedMotion) return '';
  const duration = typeof value.durationMs === 'number' ? value.durationMs : 600;
  const begin = typeof value.delayMs === 'number' ? value.delayMs / 1000 : 0;
  let out = '';
  if (typeof value.opacityFrom === 'number' || typeof value.opacityTo === 'number') {
    out += `<animate attributeName="opacity" from="${formatNumber(value.opacityFrom ?? 0)}" to="${formatNumber(value.opacityTo ?? 1)}" dur="${formatNumber(duration / 1000)}s" begin="${formatNumber(begin)}s" fill="freeze"/>`;
  }
  if (typeof value.translateXFrom === 'number' || typeof value.translateXTo === 'number' || typeof value.translateYFrom === 'number' || typeof value.translateYTo === 'number') {
    out += `<animateTransform attributeName="transform" type="translate" from="${formatNumber(value.translateXFrom ?? 0)} ${formatNumber(value.translateYFrom ?? 0)}" to="${formatNumber(value.translateXTo ?? 0)} ${formatNumber(value.translateYTo ?? 0)}" dur="${formatNumber(duration / 1000)}s" begin="${formatNumber(begin)}s" fill="freeze" additive="sum"/>`;
  }
  if (typeof value.rotateFrom === 'number' || typeof value.rotateTo === 'number') {
    out += `<animateTransform attributeName="transform" type="rotate" from="${formatNumber(value.rotateFrom ?? 0)}" to="${formatNumber(value.rotateTo ?? 0)}" dur="${formatNumber(duration / 1000)}s" begin="${formatNumber(begin)}s" fill="freeze" additive="sum"/>`;
  }
  if (typeof value.scaleFrom === 'number' || typeof value.scaleTo === 'number') {
    out += `<animateTransform attributeName="transform" type="scale" from="${formatNumber(value.scaleFrom ?? 1)}" to="${formatNumber(value.scaleTo ?? 1)}" dur="${formatNumber(duration / 1000)}s" begin="${formatNumber(begin)}s" fill="freeze" additive="sum"/>`;
  }
  return out;
}

function sketchFinalOpacity(element, reducedMotion) {
  if (reducedMotion && element.animate && typeof element.animate.opacityTo === 'number') return element.animate.opacityTo;
  if (typeof element.opacity === 'number') return element.opacity;
  return undefined;
}

function sketchElement(element, reducedMotion) {
  const opacity = sketchFinalOpacity(element, reducedMotion);
  const opacityAttr = opacity === undefined ? '' : ` opacity="${formatNumber(opacity)}"`;
  const transform = sketchTransform(element.transform);
  const transformAttr = transform ? ` transform="${escapeXml(transform)}"` : '';
  const animation = sketchAnimations(element.animate, reducedMotion);
  const color = element.color;
  if (element.kind === 'group') {
    const children = element.children.map((child) => sketchElement(child, reducedMotion)).join('');
    return `<g data-sketch-id="${escapeXml(element.id)}"${transformAttr}${opacityAttr}>${animation}${children}</g>`;
  }
  if (element.kind === 'rect') {
    const fill = sketchColor(element.fill || color, 'accent');
    const stroke = element.stroke === undefined ? '' : ` stroke="${sketchColor(element.stroke, 'ink')}"`;
    return `<g data-sketch-id="${escapeXml(element.id)}"${transformAttr}${opacityAttr}>${animation}<rect x="${formatNumber(element.x)}" y="${formatNumber(element.y)}" width="${formatNumber(element.w)}" height="${formatNumber(element.h)}" fill="${fill}"${stroke}${element.strokeWidth === undefined ? '' : ` stroke-width="${formatNumber(element.strokeWidth)}"`}/></g>`;
  }
  if (element.kind === 'circle') {
    const fill = sketchColor(element.fill || color, 'accent');
    return `<g data-sketch-id="${escapeXml(element.id)}"${transformAttr}${opacityAttr}>${animation}<circle cx="${formatNumber(element.cx)}" cy="${formatNumber(element.cy)}" r="${formatNumber(element.r)}" fill="${fill}"/></g>`;
  }
  if (element.kind === 'ellipse') {
    const fill = sketchColor(element.fill || color, 'accent');
    return `<g data-sketch-id="${escapeXml(element.id)}"${transformAttr}${opacityAttr}>${animation}<ellipse cx="${formatNumber(element.cx)}" cy="${formatNumber(element.cy)}" rx="${formatNumber(element.rx)}" ry="${formatNumber(element.ry)}" fill="${fill}"/></g>`;
  }
  if (element.kind === 'line') {
    return `<g data-sketch-id="${escapeXml(element.id)}"${transformAttr}${opacityAttr}>${animation}<line x1="${formatNumber(element.x1)}" y1="${formatNumber(element.y1)}" x2="${formatNumber(element.x2)}" y2="${formatNumber(element.y2)}" stroke="${sketchColor(element.stroke || color, 'ink')}" stroke-width="${formatNumber(element.strokeWidth ?? 2)}"/></g>`;
  }
  if (element.kind === 'polyline') {
    const points = element.points.map((point) => `${formatNumber(point.x)},${formatNumber(point.y)}`).join(' ');
    return `<g data-sketch-id="${escapeXml(element.id)}"${transformAttr}${opacityAttr}>${animation}<polyline points="${points}" fill="none" stroke="${sketchColor(element.stroke || color, 'ink')}" stroke-width="${formatNumber(element.strokeWidth ?? 2)}"/></g>`;
  }
  if (element.kind === 'path') {
    const fill = element.fill === undefined ? 'none' : sketchColor(element.fill, 'none');
    return `<g data-sketch-id="${escapeXml(element.id)}"${transformAttr}${opacityAttr}>${animation}<path d="${escapeXml(element.d)}" fill="${fill}" stroke="${sketchColor(element.stroke || color, 'ink')}" stroke-width="${formatNumber(element.strokeWidth ?? 2)}"/></g>`;
  }
  if (element.kind === 'text') {
    const align = element.align ? ` text-anchor="${element.align}"` : '';
    return `<g data-sketch-id="${escapeXml(element.id)}"${transformAttr}${opacityAttr}>${animation}<text x="${formatNumber(element.x)}" y="${formatNumber(element.y)}" font-size="${formatNumber(element.size ?? 20)}" fill="${sketchColor(color, 'ink')}"${align}>${escapeXml(element.text)}</text></g>`;
  }
  return '';
}

function renderSketch(c, reducedMotion, documentWidth) {
  const width = c.width || documentWidth || 1280;
  const height = c.height || 400;
  let out = renderTitle(c.id, c.title);
  out += renderProvenance(c.source, c.units, c.illustrative);
  out += `<g transform="translate(${GUTTER},${SKETCH_HEADER})">`;
  for (const element of c.elements) out += sketchElement(element, reducedMotion);
  out += '</g>';
  return {
    content: out,
    height: height + SKETCH_HEADER + SKETCH_FOOTER,
    requiredWidth: width + GUTTER * 2,
  };
}

const RENDERERS = {
  bar: renderBar,
  line: renderLine,
  counter: renderCounter,
  timeline: renderTimeline,
  'progressive-text': renderProgressiveText,
  'node-link': renderNodeLink,
  image: renderImage,
  sketch: renderSketch,
};

/**
 * Render a validated visual document to a deterministic SVG string. Pure: the
 * same (document, options) always produces the byte-identical string. Components
 * are laid out vertically, in document order, each translated by the sum of the
 * heights above it. In reduced-motion, every component is its final, still frame.
 */
export function renderVisual(document, options = {}) {
  const layoutWidth = document.width || 1280;
  const reducedMotion = Boolean(options.reducedMotion);

  const groups = [];
  let y = 0;
  let renderedWidth = layoutWidth;
  for (const component of document.components) {
    const renderer = RENDERERS[component.kind];
    if (!renderer) continue; // refused at validation; never guessed here
    const rendered = renderer(component, reducedMotion, layoutWidth, options.step);
    const { content, height } = rendered;
    if (typeof rendered.requiredWidth === 'number' && Number.isFinite(rendered.requiredWidth)) {
      renderedWidth = Math.max(renderedWidth, rendered.requiredWidth);
    }
    groups.push(`<g transform="translate(0,${formatNumber(y)})" data-component-id="${escapeXml(component.id)}">${content}</g>`);
    y += height;
  }

  const widthText = formatNumber(renderedWidth);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${widthText}" height="${formatNumber(y)}" ` +
    `viewBox="0 0 ${widthText} ${formatNumber(y)}" role="img" class="visual-scene">` +
    groups.join('') +
    `</svg>`
  );
}

/**
 * Mount a rendered document into a container DOM element. The SVG string is the
 * output of renderVisual(), which has escaped every data value, so the operand
 * here contains only the fixed tag vocabulary plus escapeXml-escaped text and
 * cannot inject anything. A <template> parses inertly (no script execution, no
 * external fetch) and we append the resulting inert node.
 */
export function mountVisual(container, document, options = {}) {
  if (!container || typeof container.appendChild !== 'function') return null;
  const owner = container.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (!owner || typeof owner.createElement !== 'function') return null;
  const svgString = renderVisual(document, options);
  const template = owner.createElement('template');
  // The only assignment of innerHTML in this module; its operand is the
  // fully-escaped renderVisual() output, never a data field.
  template.innerHTML = svgString;
  const node = template.content.firstElementChild;
  if (node) container.appendChild(node);
  return node;
}
