// StageMind Live Web Stage — Locally Bundled Trusted Component Registry
// (Slice 2 / #46, parent Epic #44).
//
// Security invariants:
//   - Closed allowlist of 13 declarative trusted components.
//   - Zero HTML-string injection: every node is built via document.createElement
//     or document.createElementNS + textContent.
//   - Local image/video media URLs are validated client-side before mounting.
//   - Local videos are ALWAYS muted, playsInline, and expose pause/resume hooks
//     so STOP, blackout, Private and prefers-reduced-motion halt playback at once.

const WSR_SVG_NS = 'http://www.w3.org/2000/svg';
const WSR_IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif']);
const WSR_VIDEO_EXT = new Set(['.mp4', '.webm']);
const WSR_ALLOWED_REGIONS = new Set(['main', 'header', 'aside', 'footer', 'overlay']);

function wsrBasePathOk(src) {
  if (typeof src !== 'string' || src.length === 0 || src.length > 200) return false;
  if (src.includes('\0') || src.includes('\\') || src.includes('?') || src.includes('#')) return false;
  if (src.startsWith('/') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(src)) return false;
  const parts = src.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return false;
  return src.lastIndexOf('.') > 0;
}

export function isSafeWebStageImagePath(src) {
  if (!wsrBasePathOk(src)) return false;
  return WSR_IMAGE_EXT.has(src.slice(src.lastIndexOf('.')).toLowerCase());
}

export function isSafeWebStageVideoPath(src) {
  if (!wsrBasePathOk(src)) return false;
  return WSR_VIDEO_EXT.has(src.slice(src.lastIndexOf('.')).toLowerCase());
}

export function isSafeWebStageAssetPath(src) {
  return isSafeWebStageImagePath(src) || isSafeWebStageVideoPath(src);
}

export function webStageAssetUrl(src) {
  if (!isSafeWebStageAssetPath(src)) return null;
  return '/api/stage/web/asset/' + src.split('/').map((seg) => encodeURIComponent(seg)).join('/');
}

function wsrEl(doc, tag, className, text) {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (typeof text === 'string') el.textContent = text;
  return el;
}

function wsrSvg(doc, tag, attrs, text) {
  const el = typeof doc.createElementNS === 'function'
    ? doc.createElementNS(WSR_SVG_NS, tag)
    : doc.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, String(v));
    }
  }
  if (typeof text === 'string') el.textContent = text;
  return el;
}

function wsrSection(doc, block, defaultRegion = 'main') {
  const section = wsrEl(doc, 'section', `ws-block ws-block-${block.kind}`);
  section.dataset.blockId = block.id;
  section.dataset.blockKind = block.kind;
  const region = WSR_ALLOWED_REGIONS.has(block.region) ? block.region : defaultRegion;
  section.dataset.region = region;
  return section;
}

function wsrMountChartSvg(doc, props) {
  const points = Array.isArray(props.points) ? props.points : [];
  const chartType = props.chartType || 'bar';
  const W = 680;
  const H = 260;
  const svg = wsrSvg(doc, 'svg', {
    viewBox: `0 0 ${W} ${H}`,
    class: `ws-chart-svg ws-chart-${chartType}`,
    role: 'img',
    'aria-label': props.title || 'Chart',
  });

  if (points.length === 0) return svg;

  const toneColor = (tone) => {
    if (tone === 'ok') return 'var(--ws-ok)';
    if (tone === 'warn') return 'var(--ws-warn)';
    if (tone === 'accent') return 'var(--ws-accent)';
    return 'var(--ws-chart-bar, var(--ws-accent-2))';
  };

  if (chartType === 'donut') {
    const total = points.reduce((sum, pt) => sum + Math.max(0, Number(pt.value) || 0), 0) || 1;
    const cx = 155;
    const cy = 130;
    const r = 82;
    const circ = 2 * Math.PI * r;
    const palette = ['var(--ws-accent)', 'var(--ws-accent-2)', 'var(--ws-ok)', 'var(--ws-warn)', '#94a3b8'];
    let offset = 0;

    svg.appendChild(wsrSvg(doc, 'circle', {
      cx, cy, r, fill: 'none', stroke: 'var(--ws-border)', 'stroke-width': 24,
    }));

    points.forEach((pt, idx) => {
      const val = Math.max(0, Number(pt.value) || 0);
      const frac = val / total;
      const dash = frac * circ;
      const color = pt.tone && pt.tone !== 'default' ? toneColor(pt.tone) : palette[idx % palette.length];
      svg.appendChild(wsrSvg(doc, 'circle', {
        cx,
        cy,
        r,
        fill: 'none',
        stroke: color,
        'stroke-width': 24,
        'stroke-dasharray': `${dash.toFixed(2)} ${(circ - dash).toFixed(2)}`,
        'stroke-dashoffset': `${(-offset).toFixed(2)}`,
        transform: `rotate(-90 ${cx} ${cy})`,
      }));
      offset += dash;

      const ly = 56 + idx * 34;
      svg.appendChild(wsrSvg(doc, 'rect', { x: 300, y: ly - 11, width: 12, height: 12, rx: 3, fill: color }));
      svg.appendChild(wsrSvg(doc, 'text', { x: 322, y: ly, class: 'ws-chart-label' }, pt.label));
      svg.appendChild(wsrSvg(doc, 'text', { x: 644, y: ly, 'text-anchor': 'end', class: 'ws-chart-val' }, `${val}${props.units ? ' ' + props.units : ''}`));
    });
    svg.appendChild(wsrSvg(doc, 'text', { x: cx, y: cy + 6, 'text-anchor': 'middle', class: 'ws-chart-center' }, String(Math.round(total))));
    return svg;
  }

  const padL = 52;
  const padR = 24;
  const padT = 26;
  const padB = 46;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const allVals = points.flatMap((pt) => [
    Number(pt.value) || 0,
    ...(typeof pt.secondary === 'number' ? [pt.secondary] : []),
  ]);
  const maxVal = Math.max(1, ...allVals);

  // Subtle horizontal reference gridlines
  for (let i = 0; i <= 4; i += 1) {
    const y = padT + (plotH * i) / 4;
    const tick = Math.round(maxVal * (1 - i / 4));
    svg.appendChild(wsrSvg(doc, 'line', { x1: padL, y1: y, x2: W - padR, y2: y, class: 'ws-chart-grid' }));
    svg.appendChild(wsrSvg(doc, 'text', { x: padL - 10, y: y + 4, 'text-anchor': 'end', class: 'ws-chart-axis' }, String(tick)));
  }

  if (chartType === 'line') {
    const stepX = points.length > 1 ? plotW / (points.length - 1) : 0;
    const coords = points.map((pt, idx) => {
      const x = points.length > 1 ? padL + idx * stepX : padL + plotW / 2;
      const y = padT + plotH - (Math.max(0, Number(pt.value) || 0) / maxVal) * plotH;
      return { x, y, pt };
    });
    const polyPts = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
    const areaPts = `${padL},${padT + plotH} ${polyPts} ${coords[coords.length - 1].x.toFixed(1)},${padT + plotH}`;
    svg.appendChild(wsrSvg(doc, 'polygon', { points: areaPts, class: 'ws-chart-area' }));
    svg.appendChild(wsrSvg(doc, 'polyline', { points: polyPts, fill: 'none', class: 'ws-chart-line' }));
    coords.forEach(({ x, y, pt }) => {
      svg.appendChild(wsrSvg(doc, 'circle', { cx: x, cy: y, r: 5.5, fill: toneColor(pt.tone || 'accent'), class: 'ws-chart-dot' }));
      svg.appendChild(wsrSvg(doc, 'text', { x, y: y - 12, 'text-anchor': 'middle', class: 'ws-chart-val' }, `${pt.value}${props.units ? props.units : ''}`));
      svg.appendChild(wsrSvg(doc, 'text', { x, y: H - 16, 'text-anchor': 'middle', class: 'ws-chart-axis' }, pt.label));
    });
    return svg;
  }

  // Bar & comparison charts
  const slotW = plotW / points.length;
  const isComparison = chartType === 'comparison';
  points.forEach((pt, idx) => {
    const cx = padL + idx * slotW + slotW / 2;
    const val = Math.max(0, Number(pt.value) || 0);
    const barH = (val / maxVal) * plotH;
    const barW = Math.min(isComparison ? 28 : 54, slotW * (isComparison ? 0.34 : 0.56));
    const x1 = isComparison ? cx - barW - 3 : cx - barW / 2;
    const y1 = padT + plotH - barH;
    svg.appendChild(wsrSvg(doc, 'rect', {
      x: x1.toFixed(1),
      y: y1.toFixed(1),
      width: barW.toFixed(1),
      height: Math.max(2, barH).toFixed(1),
      rx: 6,
      fill: toneColor(pt.tone || 'accent'),
      class: 'ws-chart-bar-rect',
    }));
    svg.appendChild(wsrSvg(doc, 'text', {
      x: (x1 + barW / 2).toFixed(1),
      y: Math.max(14, y1 - 8).toFixed(1),
      'text-anchor': 'middle',
      class: 'ws-chart-val',
    }, String(val)));

    if (isComparison && typeof pt.secondary === 'number') {
      const val2 = Math.max(0, pt.secondary);
      const barH2 = (val2 / maxVal) * plotH;
      const x2 = cx + 3;
      const y2 = padT + plotH - barH2;
      svg.appendChild(wsrSvg(doc, 'rect', {
        x: x2.toFixed(1),
        y: y2.toFixed(1),
        width: barW.toFixed(1),
        height: Math.max(2, barH2).toFixed(1),
        rx: 6,
        fill: 'var(--ws-accent-2)',
        opacity: '0.82',
      }));
    }
    svg.appendChild(wsrSvg(doc, 'text', { x: cx.toFixed(1), y: H - 16, 'text-anchor': 'middle', class: 'ws-chart-axis' }, pt.label));
  });
  return svg;
}

/**
 * Closed allowlist of locally bundled trusted Web Stage components.
 * Every descriptor constructs DOM strictly via createElement/createElementNS
 * and textContent (zero arbitrary HTML or executable scripts).
 */
export const TRUSTED_COMPONENT_REGISTRY = Object.freeze({
  hero: {
    kind: 'hero',
    mount(doc, block) {
      const section = wsrSection(doc, block);
      const p = block.props ?? {};
      if (p.align === 'center') section.dataset.align = 'center';
      if (p.eyebrow || p.badge) {
        const metaRow = wsrEl(doc, 'div', 'ws-hero-meta');
        if (p.eyebrow) metaRow.appendChild(wsrEl(doc, 'span', 'ws-eyebrow', p.eyebrow));
        if (p.badge) metaRow.appendChild(wsrEl(doc, 'span', 'ws-badge-pill', p.badge));
        section.appendChild(metaRow);
      }
      section.appendChild(wsrEl(doc, 'h1', 'ws-hero-headline', p.headline ?? ''));
      if (p.lead) section.appendChild(wsrEl(doc, 'p', 'ws-hero-lead', p.lead));
      if (Array.isArray(p.highlights) && p.highlights.length > 0) {
        const row = wsrEl(doc, 'div', 'ws-hero-highlights');
        for (const item of p.highlights) {
          const pill = wsrEl(doc, 'div', 'ws-highlight-pill');
          pill.appendChild(wsrEl(doc, 'span', 'ws-highlight-label', item.label ?? ''));
          pill.appendChild(wsrEl(doc, 'span', 'ws-highlight-value', item.value ?? ''));
          row.appendChild(pill);
        }
        section.appendChild(row);
      }
      return { element: section };
    },
  },

  heading: {
    kind: 'heading',
    mount(doc, block) {
      const section = wsrSection(doc, block);
      const p = block.props ?? {};
      if (p.align === 'center') section.dataset.align = 'center';
      if (p.eyebrow) section.appendChild(wsrEl(doc, 'div', 'ws-eyebrow', p.eyebrow));
      const tag = p.level === 2 ? 'h2' : p.level === 3 ? 'h3' : 'h1';
      section.appendChild(wsrEl(doc, tag, `ws-heading ws-heading-l${p.level ?? 1}`, p.text ?? ''));
      if (p.subtitle) section.appendChild(wsrEl(doc, 'p', 'ws-heading-subtitle', p.subtitle));
      return { element: section };
    },
  },

  text: {
    kind: 'text',
    mount(doc, block) {
      const section = wsrSection(doc, block);
      const p = block.props ?? {};
      const emphasis = p.emphasis === 'lead' || p.emphasis === 'muted' ? p.emphasis : 'normal';
      section.dataset.emphasis = emphasis;
      if (p.heading) section.appendChild(wsrEl(doc, 'h3', 'ws-text-heading', p.heading));
      section.appendChild(wsrEl(doc, 'p', 'ws-text-body', p.body ?? ''));
      return { element: section };
    },
  },

  'rich-text': {
    kind: 'rich-text',
    mount(doc, block) {
      const section = wsrSection(doc, block);
      const p = block.props ?? {};
      if (p.eyebrow) section.appendChild(wsrEl(doc, 'div', 'ws-eyebrow', p.eyebrow));
      if (p.heading) section.appendChild(wsrEl(doc, 'h3', 'ws-richtext-heading', p.heading));
      const bodyWrap = wsrEl(doc, 'div', 'ws-richtext-body');
      const entries = Array.isArray(p.blocks) ? p.blocks : [];
      for (const entry of entries) {
        const tag = entry.kind === 'quote' ? 'blockquote' : 'p';
        const node = wsrEl(doc, tag, `ws-rt-entry ws-rt-${entry.kind || 'paragraph'}`);
        if (Array.isArray(entry.runs) && entry.runs.length > 0) {
          for (const run of entry.runs) {
            const tone = run.tone || 'normal';
            if (tone === 'strong') {
              node.appendChild(wsrEl(doc, 'strong', 'ws-run-strong', run.text ?? ''));
            } else if (tone === 'code') {
              node.appendChild(wsrEl(doc, 'code', 'ws-run-code', run.text ?? ''));
            } else {
              node.appendChild(wsrEl(doc, 'span', `ws-run-${tone}`, run.text ?? ''));
            }
          }
        } else {
          node.textContent = entry.text ?? '';
        }
        if (entry.kind === 'quote' && entry.attribution) {
          node.appendChild(wsrEl(doc, 'cite', 'ws-rt-cite', entry.attribution));
        }
        bodyWrap.appendChild(node);
      }
      section.appendChild(bodyWrap);
      return { element: section };
    },
  },

  bullets: {
    kind: 'bullets',
    mount(doc, block) {
      const section = wsrSection(doc, block);
      const p = block.props ?? {};
      const variant = p.variant === 'cards' || p.variant === 'steps' ? p.variant : 'list';
      section.dataset.variant = variant;
      if (p.heading) section.appendChild(wsrEl(doc, 'h3', 'ws-section-heading', p.heading));
      const list = wsrEl(doc, variant === 'steps' ? 'ol' : 'ul', `ws-bullets ws-bullets-${variant}`);
      const items = Array.isArray(p.items) ? p.items : [];
      items.forEach((item, index) => {
        const li = wsrEl(doc, 'li', 'ws-bullet-item');
        if (variant === 'steps') {
          li.appendChild(wsrEl(doc, 'span', 'ws-step-num', String(index + 1).padStart(2, '0')));
        }
        const content = wsrEl(doc, 'div', 'ws-bullet-content');
        const top = wsrEl(doc, 'div', 'ws-bullet-top');
        top.appendChild(wsrEl(doc, 'span', 'ws-bullet-title', item.title ?? ''));
        if (item.tag) top.appendChild(wsrEl(doc, 'span', 'ws-bullet-tag', item.tag));
        content.appendChild(top);
        if (item.detail) content.appendChild(wsrEl(doc, 'p', 'ws-bullet-detail', item.detail));
        li.appendChild(content);
        list.appendChild(li);
      });
      section.appendChild(list);
      return { element: section };
    },
  },

  cards: {
    kind: 'cards',
    mount(doc, block) {
      const section = wsrSection(doc, block);
      const p = block.props ?? {};
      const cols = [2, 3, 4].includes(p.columns) ? p.columns : Math.min(3, Math.max(2, (p.items?.length ?? 2)));
      const variant = ['elevated', 'glass', 'bordered'].includes(p.variant) ? p.variant : 'elevated';
      section.dataset.columns = String(cols);
      section.dataset.variant = variant;
      if (p.heading) section.appendChild(wsrEl(doc, 'h3', 'ws-section-heading', p.heading));
      const grid = wsrEl(doc, 'div', `ws-cards-grid ws-cols-${cols}`);
      const items = Array.isArray(p.items) ? p.items : [];
      for (const item of items) {
        const card = wsrEl(doc, 'article', `ws-card ws-card-${variant}`);
        if (item.id) card.dataset.cardId = item.id;
        if (item.tone && ['default', 'accent', 'ok', 'warn'].includes(item.tone)) card.dataset.tone = item.tone;
        if (item.mediaSrc && isSafeWebStageImagePath(item.mediaSrc)) {
          const thumbWrap = wsrEl(doc, 'div', 'ws-card-media');
          const img = doc.createElement('img');
          img.className = 'ws-card-img';
          img.setAttribute('src', webStageAssetUrl(item.mediaSrc));
          img.setAttribute('alt', item.mediaAlt ?? item.title ?? '');
          img.setAttribute('decoding', 'async');
          thumbWrap.appendChild(img);
          card.appendChild(thumbWrap);
        }
        const top = wsrEl(doc, 'div', 'ws-card-top');
        if (item.eyebrow) top.appendChild(wsrEl(doc, 'span', 'ws-card-eyebrow', item.eyebrow));
        if (item.tag) top.appendChild(wsrEl(doc, 'span', 'ws-bullet-tag', item.tag));
        if (top.childNodes?.length > 0 || item.eyebrow || item.tag) card.appendChild(top);
        if (item.metric) card.appendChild(wsrEl(doc, 'div', 'ws-card-metric', item.metric));
        card.appendChild(wsrEl(doc, 'h4', 'ws-card-title', item.title ?? ''));
        card.appendChild(wsrEl(doc, 'p', 'ws-card-body', item.body ?? ''));
        grid.appendChild(card);
      }
      section.appendChild(grid);
      return { element: section };
    },
  },

  grid: {
    kind: 'grid',
    mount(doc, block) {
      const section = wsrSection(doc, block);
      const p = block.props ?? {};
      const cols = [2, 3, 4].includes(p.columns) ? p.columns : 3;
      section.dataset.columns = String(cols);
      if (p.heading) section.appendChild(wsrEl(doc, 'h3', 'ws-section-heading', p.heading));
      const bento = wsrEl(doc, 'div', `ws-bento-grid ws-cols-${cols}`);
      const tiles = Array.isArray(p.tiles) ? p.tiles : [];
      for (const tile of tiles) {
        const el = wsrEl(doc, 'div', 'ws-bento-tile');
        el.dataset.tileId = tile.id;
        if (tile.span === 2) el.dataset.span = '2';
        if (tile.tone && ['default', 'accent', 'ok', 'warn'].includes(tile.tone)) el.dataset.tone = tile.tone;
        const head = wsrEl(doc, 'div', 'ws-bento-head');
        if (tile.eyebrow) head.appendChild(wsrEl(doc, 'span', 'ws-card-eyebrow', tile.eyebrow));
        if (tile.badge) head.appendChild(wsrEl(doc, 'span', 'ws-bullet-tag', tile.badge));
        if (tile.eyebrow || tile.badge) el.appendChild(head);
        if (tile.value) el.appendChild(wsrEl(doc, 'div', 'ws-bento-value', tile.value));
        el.appendChild(wsrEl(doc, 'h4', 'ws-bento-title', tile.title ?? ''));
        if (tile.body) el.appendChild(wsrEl(doc, 'p', 'ws-bento-body', tile.body));
        bento.appendChild(el);
      }
      section.appendChild(bento);
      return { element: section };
    },
  },

  timeline: {
    kind: 'timeline',
    mount(doc, block) {
      const section = wsrSection(doc, block);
      const p = block.props ?? {};
      const orientation = p.orientation === 'horizontal' ? 'horizontal' : 'vertical';
      section.dataset.orientation = orientation;
      if (p.heading) section.appendChild(wsrEl(doc, 'h3', 'ws-section-heading', p.heading));
      const track = wsrEl(doc, 'ol', `ws-timeline ws-timeline-${orientation}`);
      const items = Array.isArray(p.items) ? p.items : [];
      for (const item of items) {
        const status = ['done', 'active', 'next'].includes(item.status) ? item.status : 'next';
        const li = wsrEl(doc, 'li', `ws-tl-item ws-tl-${status}`);
        li.dataset.status = status;
        li.appendChild(wsrEl(doc, 'span', 'ws-tl-dot'));
        const body = wsrEl(doc, 'div', 'ws-tl-content');
        const head = wsrEl(doc, 'div', 'ws-tl-head');
        head.appendChild(wsrEl(doc, 'span', 'ws-tl-marker', item.marker ?? ''));
        head.appendChild(wsrEl(doc, 'span', 'ws-tl-title', item.title ?? ''));
        body.appendChild(head);
        if (item.detail) body.appendChild(wsrEl(doc, 'p', 'ws-tl-detail', item.detail));
        li.appendChild(body);
        track.appendChild(li);
      }
      section.appendChild(track);
      return { element: section };
    },
  },

  chart: {
    kind: 'chart',
    mount(doc, block) {
      const section = wsrSection(doc, block);
      const p = block.props ?? {};
      section.dataset.chartType = p.chartType || 'bar';
      const card = wsrEl(doc, 'div', 'ws-chart-card');
      const header = wsrEl(doc, 'div', 'ws-chart-header');
      header.appendChild(wsrEl(doc, 'h3', 'ws-chart-title', p.title ?? ''));
      if (p.subtitle) header.appendChild(wsrEl(doc, 'p', 'ws-chart-subtitle', p.subtitle));
      card.appendChild(header);
      card.appendChild(wsrMountChartSvg(doc, p));
      if (p.illustrative || p.source) {
        const prov = [p.illustrative ? 'Illustrative' : null, p.source ? p.source : null].filter(Boolean).join(' · ');
        card.appendChild(wsrEl(doc, 'div', 'ws-metrics-provenance', prov));
      }
      section.appendChild(card);
      return { element: section };
    },
  },

  callout: {
    kind: 'callout',
    mount(doc, block) {
      const section = wsrSection(doc, block);
      const p = block.props ?? {};
      const tone = ['info', 'accent', 'ok', 'warn'].includes(p.tone) ? p.tone : 'info';
      section.dataset.tone = tone;
      const box = wsrEl(doc, 'div', 'ws-callout-box');
      if (p.label) box.appendChild(wsrEl(doc, 'div', 'ws-callout-label', p.label));
      box.appendChild(wsrEl(doc, 'div', 'ws-callout-title', p.title ?? ''));
      box.appendChild(wsrEl(doc, 'p', 'ws-callout-body', p.body ?? ''));
      section.appendChild(box);
      return { element: section };
    },
  },

  metrics: {
    kind: 'metrics',
    mount(doc, block) {
      const section = wsrSection(doc, block);
      const p = block.props ?? {};
      if (p.heading) section.appendChild(wsrEl(doc, 'h3', 'ws-section-heading', p.heading));
      const grid = wsrEl(doc, 'div', 'ws-metrics-grid');
      const items = Array.isArray(p.items) ? p.items : [];
      for (const item of items) {
        const card = wsrEl(doc, 'div', 'ws-metric-card');
        if (item.tone === 'accent' || item.tone === 'ok') card.dataset.tone = item.tone;
        card.appendChild(wsrEl(doc, 'div', 'ws-metric-value', item.value ?? ''));
        card.appendChild(wsrEl(doc, 'div', 'ws-metric-label', item.label ?? ''));
        if (item.caption) card.appendChild(wsrEl(doc, 'div', 'ws-metric-caption', item.caption));
        grid.appendChild(card);
      }
      section.appendChild(grid);
      if (p.illustrative || p.source) {
        const foot = wsrEl(
          doc,
          'div',
          'ws-metrics-provenance',
          [p.illustrative ? 'Illustrative' : null, p.source ? p.source : null].filter(Boolean).join(' · '),
        );
        section.appendChild(foot);
      }
      return { element: section };
    },
  },

  media: {
    kind: 'media',
    mount(doc, block, ctx = {}) {
      const section = wsrSection(doc, block);
      const p = block.props ?? {};
      const isVideo = p.mediaType === 'video';
      const safeUrl = isVideo
        ? (isSafeWebStageVideoPath(p.src) ? webStageAssetUrl(p.src) : null)
        : (isSafeWebStageImagePath(p.src) ? webStageAssetUrl(p.src) : null);
      const fig = wsrEl(doc, 'figure', 'ws-media-figure');
      const frame = wsrEl(doc, 'div', 'ws-media-frame');
      if (p.aspect && ['16:9', '4:3', '1:1', 'auto'].includes(p.aspect)) frame.dataset.aspect = p.aspect;
      if (p.fit === 'cover' || p.fit === 'contain') frame.dataset.fit = p.fit;
      let videoEl = null;

      if (isVideo && safeUrl) {
        videoEl = doc.createElement('video');
        videoEl.className = 'ws-media-video';
        videoEl.muted = true;
        videoEl.playsInline = true;
        videoEl.loop = p.loop !== false;
        videoEl.setAttribute('muted', '');
        videoEl.setAttribute('playsinline', '');
        videoEl.setAttribute('aria-label', p.alt ?? '');
        videoEl.setAttribute('preload', 'auto');
        if (p.poster && isSafeWebStageImagePath(p.poster)) {
          videoEl.setAttribute('poster', webStageAssetUrl(p.poster));
        }
        videoEl.setAttribute('src', safeUrl);
        frame.appendChild(videoEl);
        if (p.autoplay !== false && !ctx.reducedMotion && !ctx.suspended && typeof videoEl.play === 'function') {
          const played = videoEl.play();
          if (played && typeof played.catch === 'function') played.catch(() => {});
        }
      } else if (!isVideo && safeUrl) {
        const img = doc.createElement('img');
        img.className = 'ws-media-img';
        img.setAttribute('src', safeUrl);
        img.setAttribute('alt', p.alt ?? '');
        img.setAttribute('decoding', 'async');
        frame.appendChild(img);
      } else {
        frame.appendChild(wsrEl(doc, 'div', 'ws-media-fallback', 'Media asset unavailable'));
      }

      fig.appendChild(frame);
      if (p.caption || p.credit) {
        const cap = wsrEl(doc, 'figcaption', 'ws-media-caption');
        if (p.caption) cap.appendChild(wsrEl(doc, 'span', 'ws-media-caption-text', p.caption));
        if (p.credit) cap.appendChild(wsrEl(doc, 'span', 'ws-media-credit', p.credit));
        fig.appendChild(cap);
      }
      section.appendChild(fig);

      return {
        element: section,
        videoEl,
        autoplay: isVideo && p.autoplay !== false,
        pause() {
          if (videoEl && typeof videoEl.pause === 'function') videoEl.pause();
        },
        resume(resumeCtx = {}) {
          if (videoEl && p.autoplay !== false && !resumeCtx.reducedMotion && !resumeCtx.suspended && typeof videoEl.play === 'function') {
            const played = videoEl.play();
            if (played && typeof played.catch === 'function') played.catch(() => {});
          }
        },
        unmount() {
          if (videoEl) {
            if (typeof videoEl.pause === 'function') videoEl.pause();
            videoEl.removeAttribute('src');
            if (typeof videoEl.load === 'function') videoEl.load();
          }
        },
      };
    },
  },

  overlay: {
    kind: 'overlay',
    mount(doc, block) {
      const section = wsrSection(doc, block, 'overlay');
      const p = block.props ?? {};
      const pos = ['top-banner', 'bottom-ribbon', 'corner-card', 'spotlight'].includes(p.position)
        ? p.position
        : 'bottom-ribbon';
      const tone = ['info', 'accent', 'ok', 'warn'].includes(p.tone) ? p.tone : 'accent';
      section.dataset.position = pos;
      section.dataset.tone = tone;
      if (p.visible === false) section.hidden = true;
      const box = wsrEl(doc, 'div', `ws-overlay-box ws-overlay-${pos}`);
      if (p.eyebrow) box.appendChild(wsrEl(doc, 'span', 'ws-overlay-eyebrow', p.eyebrow));
      box.appendChild(wsrEl(doc, 'span', 'ws-overlay-title', p.title ?? ''));
      if (p.body) box.appendChild(wsrEl(doc, 'span', 'ws-overlay-body', p.body));
      section.appendChild(box);
      return { element: section };
    },
  },

  'svg-canvas': {
    kind: 'svg-canvas',
    mount(doc, block) {
      const section = wsrSection(doc, block, 'main');
      const header = wsrEl(doc, 'div', 'ws-svg-canvas-header');
      const titleGroup = wsrEl(doc, 'div', 'ws-svg-canvas-title-group');
      const badgeEl = wsrEl(doc, 'span', 'ws-svg-canvas-badge', 'LIVE CANVAS');
      const titleEl = wsrEl(doc, 'h3', 'ws-svg-canvas-title', '');
      titleGroup.appendChild(badgeEl);
      titleGroup.appendChild(titleEl);
      header.appendChild(titleGroup);
      const statusEl = wsrEl(doc, 'span', 'ws-svg-canvas-status', 'Ready');
      header.appendChild(statusEl);
      section.appendChild(header);

      const frame = wsrEl(doc, 'div', 'ws-svg-canvas-frame');
      const viewport = wsrEl(doc, 'div', 'ws-svg-canvas-viewport');
      const emptyEl = wsrEl(doc, 'div', 'ws-svg-canvas-empty', '');
      frame.appendChild(viewport);
      frame.appendChild(emptyEl);
      section.appendChild(frame);

      const captionEl = wsrEl(doc, 'p', 'ws-svg-canvas-caption', '');
      section.appendChild(captionEl);

      let currentSource = 'live-sketch';
      let currentVisualId = null;
      let currentFocused = false;
      let currentHasSvg = false;
      let currentLiveLabel = 'empty';

      const applyProps = (nextBlock) => {
        const p = nextBlock?.props ?? {};
        currentSource = p.source === 'visual' ? 'visual' : 'live-sketch';
        currentVisualId = currentSource === 'visual' && typeof p.visualId === 'string' ? p.visualId : null;
        const aspectRatio = ['16:9', '4:3', '3:2', '1:1', 'auto'].includes(p.aspectRatio) ? p.aspectRatio : '16:9';
        const fit = p.fit === 'cover' ? 'cover' : 'contain';

        section.dataset.canvasSource = currentSource;
        section.dataset.visualId = currentVisualId ?? '';
        section.dataset.aspectRatio = aspectRatio;
        section.dataset.fit = fit;
        if (WSR_ALLOWED_REGIONS.has(nextBlock?.region)) {
          section.dataset.region = nextBlock.region;
        }
        badgeEl.textContent = currentSource === 'live-sketch' ? 'LIVE CANVAS' : 'SVG VISUAL';
        titleEl.textContent = typeof p.title === 'string' && p.title ? p.title : (currentSource === 'live-sketch' ? 'Live Sketch Canvas' : 'Visual Diagram');
        emptyEl.textContent = typeof p.emptyMessage === 'string' && p.emptyMessage
          ? p.emptyMessage
          : 'Ready for live diagram — awaiting approved sketch.';
        statusEl.hidden = p.showStatus === false;

        const capParts = [];
        if (p.illustrative) capParts.push('ILLUSTRATIVE');
        if (typeof p.caption === 'string' && p.caption) capParts.push(p.caption);
        captionEl.textContent = capParts.join(' · ');
        captionEl.hidden = capParts.length === 0;
      };

      const refreshStatusText = () => {
        const STATUS_MAP = {
          empty: 'Ready',
          idle: currentHasSvg ? 'Approved' : 'Ready',
          drawing: 'Drawing…',
          paused: 'Paused',
          final: 'Live',
          visual: 'Visual',
        };
        const base = STATUS_MAP[currentLiveLabel] || 'Ready';
        statusEl.textContent = currentFocused ? `${base} · Focus` : base;
        section.dataset.canvasState = currentHasSvg ? currentLiveLabel : 'empty';
        section.dataset.hasSvg = currentHasSvg ? 'true' : 'false';
        emptyEl.hidden = currentHasSvg;
      };

      applyProps(block);
      section.dataset.focused = 'false';
      refreshStatusText();

      return {
        element: section,
        viewport,
        blockId: block.id,
        get source() {
          return currentSource;
        },
        get visualId() {
          return currentVisualId;
        },
        /** In-place update preserves the mounted DOM node and rendered SVG! */
        update(nextBlock) {
          applyProps(nextBlock);
          refreshStatusText();
        },
        setFocused(focused) {
          currentFocused = focused === true;
          section.dataset.focused = currentFocused ? 'true' : 'false';
          refreshStatusText();
        },
        setLiveState(label, hasSvg) {
          currentLiveLabel = typeof label === 'string' && label ? label : 'idle';
          currentHasSvg = hasSvg === true;
          refreshStatusText();
        },
        clearVisual() {
          viewport.textContent = '';
          currentHasSvg = false;
          currentLiveLabel = 'empty';
          refreshStatusText();
        },
        unmount() {
          viewport.textContent = '';
        },
      };
    },
  },
});

export function listTrustedComponentKinds() {
  return [...Object.keys(TRUSTED_COMPONENT_REGISTRY), 'scene-3d', 'living-scene'];
}
