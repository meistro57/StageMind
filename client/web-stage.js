// StageMind Live Web Stage — Audience Client Engine & Safe Declarative Renderer
// (Slice 1 / issue #45).
//
// Security invariants:
//   - NEVER uses innerHTML, outerHTML, insertAdjacentHTML or eval.
//   - Constructs every DOM node explicitly via document.createElement and
//     textContent, with allowlisted semantic classes and attributes only.
//   - Local media paths are re-validated client-side before building a confined
//     /api/stage/web/asset/<path> URL. Remote URLs, data:, javascript:, SVG and
//     traversal paths are refused.
//   - Enforces epoch, revision, transaction idempotency and sequence-gap
//     fencing so stale, duplicate or gapped SSE frames never corrupt the stage.

const WS_ALLOWED_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif']);
const WS_ALLOWED_THEMES = new Set(['midnight-prism', 'editorial-ink', 'aurora-studio', 'high-contrast']);
const WS_ALLOWED_ACCENTS = new Set(['cyan', 'violet', 'amber', 'emerald', 'rose']);
const WS_ALLOWED_DENSITIES = new Set(['comfortable', 'compact', 'spacious']);
const WS_ALLOWED_LAYOUTS = new Set(['hero-landing', 'split-feature', 'editorial-grid', 'focus-stage', 'stack']);
const WS_ALLOWED_REGIONS = new Set(['main', 'header', 'aside', 'footer']);

export function isSafeWebStageAssetPath(src) {
  if (typeof src !== 'string' || src.length === 0 || src.length > 200) return false;
  if (src.includes('\0') || src.includes('\\') || src.includes('?') || src.includes('#')) return false;
  if (src.startsWith('/') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(src)) return false;
  const parts = src.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return false;
  const dot = src.lastIndexOf('.');
  if (dot <= 0) return false;
  return WS_ALLOWED_EXT.has(src.slice(dot).toLowerCase());
}

export function webStageAssetUrl(src) {
  if (!isSafeWebStageAssetPath(src)) return null;
  return '/api/stage/web/asset/' + src.split('/').map((seg) => encodeURIComponent(seg)).join('/');
}

function wsValidScope(scope) {
  return (
    scope &&
    typeof scope === 'object' &&
    typeof scope.productionKey === 'string' &&
    typeof scope.productionRevision === 'number' &&
    typeof scope.activationEpoch === 'number'
  );
}

/**
 * Pure client-side fence for Web Stage SSE events and authoritative snapshots.
 * Detects stale epochs, stale revisions, duplicate deliveries/transactions and
 * sequence gaps requiring snapshot resync.
 */
export function createWebStageClient() {
  let hasBaseline = false;
  let active = false;
  let activationEpoch = -1;
  let productionKey = '';
  let productionRevision = -1;
  let webRevision = -1;
  let seq = -1;
  let lastSnapshot = null;
  const seenTxIds = new Set();
  const txOrder = [];

  function rememberTx(txId) {
    if (typeof txId !== 'string' || !txId) return;
    seenTxIds.add(txId);
    txOrder.push(txId);
    while (txOrder.length > 200) {
      const oldest = txOrder.shift();
      if (oldest) seenTxIds.delete(oldest);
    }
  }

  function adopt(snapshot) {
    hasBaseline = true;
    active = snapshot.enabled === true && snapshot.active === true && Boolean(snapshot.activePage);
    activationEpoch = snapshot.scope.activationEpoch;
    productionKey = snapshot.scope.productionKey;
    productionRevision = snapshot.scope.productionRevision;
    webRevision = snapshot.webRevision;
    seq = snapshot.seq;
    lastSnapshot = active ? snapshot : null;
    if (snapshot.transactionId) rememberTx(snapshot.transactionId);
  }

  return {
    acceptEvent(payload) {
      if (!payload || typeof payload !== 'object') {
        return { action: 'ignore', reason: 'invalid' };
      }
      if (
        typeof payload.webRevision !== 'number' ||
        typeof payload.seq !== 'number' ||
        !wsValidScope(payload.scope)
      ) {
        return { action: 'ignore', reason: 'invalid' };
      }

      const incomingEpoch = payload.scope.activationEpoch;
      if (hasBaseline && incomingEpoch < activationEpoch) {
        return { action: 'ignore', reason: 'stale_scope' };
      }

      // Epoch advanced (production switch / deactivation): clear old tx window
      // and adopt the new authoritative epoch frame.
      if (hasBaseline && incomingEpoch > activationEpoch) {
        seenTxIds.clear();
        txOrder.length = 0;
        if (!payload.enabled || !payload.active) {
          adopt(payload);
          return { action: 'deactivate' };
        }
        if (!payload.activePage) {
          return { action: 'resync', reason: 'missing_snapshot' };
        }
        adopt(payload);
        return { action: 'render', snapshot: payload };
      }

      // Same epoch: check production key/revision and revision/sequence fences.
      if (hasBaseline) {
        if (payload.scope.productionKey !== productionKey || payload.scope.productionRevision < productionRevision) {
          return { action: 'ignore', reason: 'stale_scope' };
        }
        if (payload.webRevision < webRevision) {
          return { action: 'ignore', reason: 'stale_revision' };
        }
        if (typeof payload.transactionId === 'string' && payload.transactionId && seenTxIds.has(payload.transactionId)) {
          return { action: 'ignore', reason: 'duplicate' };
        }
        if (payload.webRevision === webRevision && payload.seq <= seq) {
          return { action: 'ignore', reason: 'duplicate' };
        }
        // Sequence gap within the same epoch: request an authoritative HTTP snapshot.
        if (seq >= 0 && payload.seq > seq + 1) {
          return {
            action: 'resync',
            reason: 'sequence_gap',
            expectedSeq: seq + 1,
            receivedSeq: payload.seq,
          };
        }
      }

      if (!payload.enabled || !payload.active) {
        adopt(payload);
        return { action: 'deactivate' };
      }
      if (!payload.activePage) {
        return { action: 'resync', reason: 'missing_snapshot' };
      }
      adopt(payload);
      return { action: 'render', snapshot: payload };
    },

    acceptSnapshot(snapshot) {
      if (!snapshot || typeof snapshot !== 'object') {
        return { action: 'ignore', reason: 'invalid' };
      }
      if (
        typeof snapshot.webRevision !== 'number' ||
        typeof snapshot.seq !== 'number' ||
        !wsValidScope(snapshot.scope)
      ) {
        return { action: 'ignore', reason: 'invalid' };
      }
      if (hasBaseline && snapshot.scope.activationEpoch < activationEpoch) {
        return { action: 'ignore', reason: 'stale_scope' };
      }
      if (
        hasBaseline &&
        snapshot.scope.activationEpoch === activationEpoch &&
        snapshot.webRevision < webRevision
      ) {
        return { action: 'ignore', reason: 'stale_revision' };
      }
      if (hasBaseline && snapshot.scope.activationEpoch > activationEpoch) {
        seenTxIds.clear();
        txOrder.length = 0;
      }
      adopt(snapshot);
      return active ? { action: 'render', snapshot } : { action: 'deactivate' };
    },

    state() {
      return {
        hasBaseline,
        active,
        activationEpoch,
        productionKey,
        productionRevision,
        webRevision,
        seq,
        activePageId: lastSnapshot?.activePageId ?? null,
      };
    },
    currentSnapshot() {
      return lastSnapshot;
    },
  };
}

function wsEl(doc, tag, className, text) {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (typeof text === 'string') el.textContent = text;
  return el;
}

function wsRenderBlock(doc, block) {
  const section = wsEl(doc, 'section', `ws-block ws-block-${block.kind}`);
  section.dataset.blockId = block.id;
  section.dataset.blockKind = block.kind;
  const region = WS_ALLOWED_REGIONS.has(block.region) ? block.region : 'main';
  section.dataset.region = region;
  const p = block.props ?? {};

  switch (block.kind) {
    case 'hero': {
      if (p.align === 'center') section.dataset.align = 'center';
      if (p.eyebrow || p.badge) {
        const metaRow = wsEl(doc, 'div', 'ws-hero-meta');
        if (p.eyebrow) metaRow.appendChild(wsEl(doc, 'span', 'ws-eyebrow', p.eyebrow));
        if (p.badge) metaRow.appendChild(wsEl(doc, 'span', 'ws-badge-pill', p.badge));
        section.appendChild(metaRow);
      }
      section.appendChild(wsEl(doc, 'h1', 'ws-hero-headline', p.headline ?? ''));
      if (p.lead) section.appendChild(wsEl(doc, 'p', 'ws-hero-lead', p.lead));
      if (Array.isArray(p.highlights) && p.highlights.length > 0) {
        const row = wsEl(doc, 'div', 'ws-hero-highlights');
        for (const item of p.highlights) {
          const pill = wsEl(doc, 'div', 'ws-highlight-pill');
          pill.appendChild(wsEl(doc, 'span', 'ws-highlight-label', item.label ?? ''));
          pill.appendChild(wsEl(doc, 'span', 'ws-highlight-value', item.value ?? ''));
          row.appendChild(pill);
        }
        section.appendChild(row);
      }
      break;
    }

    case 'heading': {
      if (p.align === 'center') section.dataset.align = 'center';
      if (p.eyebrow) section.appendChild(wsEl(doc, 'div', 'ws-eyebrow', p.eyebrow));
      const tag = p.level === 2 ? 'h2' : p.level === 3 ? 'h3' : 'h1';
      section.appendChild(wsEl(doc, tag, `ws-heading ws-heading-l${p.level ?? 1}`, p.text ?? ''));
      break;
    }

    case 'text': {
      const emphasis = p.emphasis === 'lead' || p.emphasis === 'muted' ? p.emphasis : 'normal';
      section.dataset.emphasis = emphasis;
      if (p.heading) section.appendChild(wsEl(doc, 'h3', 'ws-text-heading', p.heading));
      section.appendChild(wsEl(doc, 'p', 'ws-text-body', p.body ?? ''));
      break;
    }

    case 'bullets': {
      const variant = p.variant === 'cards' || p.variant === 'steps' ? p.variant : 'list';
      section.dataset.variant = variant;
      if (p.heading) section.appendChild(wsEl(doc, 'h3', 'ws-section-heading', p.heading));
      const list = wsEl(doc, variant === 'steps' ? 'ol' : 'ul', `ws-bullets ws-bullets-${variant}`);
      const items = Array.isArray(p.items) ? p.items : [];
      items.forEach((item, index) => {
        const li = wsEl(doc, 'li', 'ws-bullet-item');
        if (variant === 'steps') {
          li.appendChild(wsEl(doc, 'span', 'ws-step-num', String(index + 1).padStart(2, '0')));
        }
        const content = wsEl(doc, 'div', 'ws-bullet-content');
        const top = wsEl(doc, 'div', 'ws-bullet-top');
        top.appendChild(wsEl(doc, 'span', 'ws-bullet-title', item.title ?? ''));
        if (item.tag) top.appendChild(wsEl(doc, 'span', 'ws-bullet-tag', item.tag));
        content.appendChild(top);
        if (item.detail) content.appendChild(wsEl(doc, 'p', 'ws-bullet-detail', item.detail));
        li.appendChild(content);
        list.appendChild(li);
      });
      section.appendChild(list);
      break;
    }

    case 'callout': {
      const tone = ['info', 'accent', 'ok', 'warn'].includes(p.tone) ? p.tone : 'info';
      section.dataset.tone = tone;
      const box = wsEl(doc, 'div', 'ws-callout-box');
      if (p.label) box.appendChild(wsEl(doc, 'div', 'ws-callout-label', p.label));
      box.appendChild(wsEl(doc, 'div', 'ws-callout-title', p.title ?? ''));
      box.appendChild(wsEl(doc, 'p', 'ws-callout-body', p.body ?? ''));
      section.appendChild(box);
      break;
    }

    case 'metrics': {
      if (p.heading) section.appendChild(wsEl(doc, 'h3', 'ws-section-heading', p.heading));
      const grid = wsEl(doc, 'div', 'ws-metrics-grid');
      const items = Array.isArray(p.items) ? p.items : [];
      for (const item of items) {
        const card = wsEl(doc, 'div', 'ws-metric-card');
        if (item.tone === 'accent' || item.tone === 'ok') card.dataset.tone = item.tone;
        card.appendChild(wsEl(doc, 'div', 'ws-metric-value', item.value ?? ''));
        card.appendChild(wsEl(doc, 'div', 'ws-metric-label', item.label ?? ''));
        if (item.caption) card.appendChild(wsEl(doc, 'div', 'ws-metric-caption', item.caption));
        grid.appendChild(card);
      }
      section.appendChild(grid);
      if (p.illustrative || p.source) {
        const foot = wsEl(
          doc,
          'div',
          'ws-metrics-provenance',
          [p.illustrative ? 'Illustrative' : null, p.source ? p.source : null].filter(Boolean).join(' · '),
        );
        section.appendChild(foot);
      }
      break;
    }

    case 'media': {
      const safeUrl = webStageAssetUrl(p.src);
      const fig = wsEl(doc, 'figure', 'ws-media-figure');
      const frame = wsEl(doc, 'div', 'ws-media-frame');
      if (p.aspect && ['16:9', '4:3', '1:1', 'auto'].includes(p.aspect)) {
        frame.dataset.aspect = p.aspect;
      }
      if (p.fit === 'cover' || p.fit === 'contain') {
        frame.dataset.fit = p.fit;
      }
      if (safeUrl) {
        const img = doc.createElement('img');
        img.className = 'ws-media-img';
        img.setAttribute('src', safeUrl);
        img.setAttribute('alt', p.alt ?? '');
        img.setAttribute('decoding', 'async');
        frame.appendChild(img);
      } else {
        frame.appendChild(wsEl(doc, 'div', 'ws-media-fallback', 'Media asset unavailable'));
      }
      fig.appendChild(frame);
      if (p.caption || p.credit) {
        const cap = wsEl(doc, 'figcaption', 'ws-media-caption');
        if (p.caption) cap.appendChild(wsEl(doc, 'span', 'ws-media-caption-text', p.caption));
        if (p.credit) cap.appendChild(wsEl(doc, 'span', 'ws-media-credit', p.credit));
        fig.appendChild(cap);
      }
      section.appendChild(fig);
      break;
    }
  }

  return section;
}

/**
 * Render an authoritative Web Stage public snapshot into a container element
 * purely via DOM creation APIs (zero innerHTML).
 */
export function renderWebStageInto(container, snapshot, doc = document) {
  if (!container) return false;
  if (!snapshot || !snapshot.active || !snapshot.activePage) {
    container.textContent = '';
    container.hidden = true;
    delete container.dataset.pageId;
    delete container.dataset.webRevision;
    return false;
  }

  const page = snapshot.activePage;
  const docTheme = snapshot.document?.theme ?? { preset: 'midnight-prism', accent: 'cyan', density: 'comfortable' };
  const theme = page.theme ?? docTheme;
  const preset = WS_ALLOWED_THEMES.has(theme.preset) ? theme.preset : 'midnight-prism';
  const accent = WS_ALLOWED_ACCENTS.has(theme.accent) ? theme.accent : (WS_ALLOWED_ACCENTS.has(docTheme.accent) ? docTheme.accent : 'cyan');
  const density = WS_ALLOWED_DENSITIES.has(theme.density) ? theme.density : (WS_ALLOWED_DENSITIES.has(docTheme.density) ? docTheme.density : 'comfortable');
  const layout = WS_ALLOWED_LAYOUTS.has(page.layout) ? page.layout : 'stack';

  container.dataset.theme = preset;
  container.dataset.accent = accent;
  container.dataset.density = density;
  container.dataset.layout = layout;
  container.dataset.pageId = page.id;
  container.dataset.webRevision = String(snapshot.webRevision);
  container.dataset.seq = String(snapshot.seq);

  container.textContent = '';

  // Subtle compositor-only ambient backdrop
  const backdrop = wsEl(doc, 'div', 'ws-backdrop');
  backdrop.setAttribute('aria-hidden', 'true');
  backdrop.appendChild(wsEl(doc, 'div', 'ws-orb ws-orb-a'));
  backdrop.appendChild(wsEl(doc, 'div', 'ws-orb ws-orb-b'));
  backdrop.appendChild(wsEl(doc, 'div', 'ws-grid-sheen'));
  container.appendChild(backdrop);

  const shell = wsEl(doc, 'div', 'ws-shell');

  // Non-interactive top navigation progress bar (audience display stays read-only)
  const pages = Array.isArray(snapshot.pageOrder) ? snapshot.pageOrder : [];
  if (pages.length > 0) {
    const header = wsEl(doc, 'header', 'ws-chrome-top');
    const brand = wsEl(doc, 'div', 'ws-chrome-brand');
    brand.appendChild(wsEl(doc, 'span', 'ws-chrome-dot'));
    brand.appendChild(wsEl(doc, 'span', 'ws-chrome-label', page.eyebrow || page.title));
    header.appendChild(brand);

    const nav = wsEl(doc, 'nav', 'ws-page-progress');
    nav.setAttribute('aria-label', 'Presentation pages');
    pages.forEach((entry, idx) => {
      const pill = wsEl(doc, 'div', 'ws-page-pill');
      pill.dataset.pageRef = entry.id;
      if (entry.id === page.id) pill.dataset.active = 'true';
      pill.appendChild(wsEl(doc, 'span', 'ws-page-pill-num', String(idx + 1).padStart(2, '0')));
      pill.appendChild(wsEl(doc, 'span', 'ws-page-pill-title', entry.title));
      nav.appendChild(pill);
    });
    header.appendChild(nav);
    shell.appendChild(header);
  }

  const pageEl = wsEl(doc, 'article', `ws-page ws-layout-${layout}`);
  pageEl.dataset.pageId = page.id;

  const blocks = Array.isArray(page.blocks) ? page.blocks : [];
  for (const block of blocks) {
    pageEl.appendChild(wsRenderBlock(doc, block));
  }

  shell.appendChild(pageEl);
  container.appendChild(shell);
  container.hidden = false;
  return true;
}
