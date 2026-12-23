// StageMind Live Web Stage — Audience Client Engine, Keyed Block Reconciler &
// Smooth Cancellable Transitions (Slices 1–2 / #45–#46).
//
// Security & reliability invariants:
//   - Zero HTML-string injection: delegates all rendering to the closed
//     TRUSTED_COMPONENT_REGISTRY using pure DOM creation + textContent.
//   - Keyed block reconciliation: patches only changed blocks on the active
//     page while preserving exact DOM node identity and internal state of
//     unchanged sibling components.
//   - Bounded page/block transitions cancel synchronously on STOP, blackout,
//     blank, Private or prefers-reduced-motion.
//   - Enforces epoch, revision, transaction idempotency and sequence-gap
//     fencing so stale, duplicate or gapped SSE frames never corrupt the stage.

import {
  TRUSTED_COMPONENT_REGISTRY,
  isSafeWebStageAssetPath,
  isSafeWebStageImagePath,
  isSafeWebStageVideoPath,
  webStageAssetUrl,
  listTrustedComponentKinds,
} from './web-stage-registry.js';
import {
  mountCustomCodeBlock,
  getSandboxTelemetry,
} from './web-stage-sandbox.js';
import {
  mountScene3DBlock,
  getScene3DTelemetry,
} from './web-stage-3d.js';
import {
  mountLivingSceneBlock,
  getLivingSceneTelemetry,
} from './living-scenes.js';
import { mountLivingLabBlock } from './living-lab.js';
import { isLivingLabSceneId } from './living-worlds-renderers.js';

export {
  TRUSTED_COMPONENT_REGISTRY,
  isSafeWebStageAssetPath,
  isSafeWebStageImagePath,
  isSafeWebStageVideoPath,
  webStageAssetUrl,
  listTrustedComponentKinds,
  getSandboxTelemetry,
  getScene3DTelemetry,
  getLivingSceneTelemetry,
};

const WS_ALLOWED_THEMES = new Set([
  'midnight-prism',
  'editorial-ink',
  'aurora-studio',
  'high-contrast',
  'awakening-dusk',
  'ivory-atelier',
]);
const WS_ALLOWED_ACCENTS = new Set(['cyan', 'violet', 'amber', 'emerald', 'rose', 'gold']);
const WS_ALLOWED_DENSITIES = new Set(['comfortable', 'compact', 'spacious']);
const WS_ALLOWED_SURFACES = new Set(['glass', 'elevated', 'solid', 'minimal']);
const WS_ALLOWED_TYPOGRAPHIES = new Set(['editorial', 'geometric', 'humanist']);
const WS_ALLOWED_MOTIONS = new Set(['smooth', 'crisp', 'none']);
const WS_ALLOWED_RADII = new Set(['sharp', 'soft', 'pill']);
const WS_ALLOWED_PRESENTATION_MODES = new Set(['showcase', 'cinematic', 'overlay']);
const WS_ALLOWED_PRESENTATION_APPEARANCES = new Set(['fade', 'rise', 'none']);
const WS_ALLOWED_LAYOUTS = new Set([
  'hero-landing',
  'split-feature',
  'editorial-grid',
  'showcase-bento',
  'magazine-story',
  'data-brief',
  'focus-stage',
  'spatial-gallery',
  'stack',
]);

const WS_TRANSITION_MS = 340;

function wsValidScope(scope) {
  return (
    scope &&
    typeof scope === 'object' &&
    typeof scope.productionKey === 'string' &&
    typeof scope.productionRevision === 'number' &&
    typeof scope.activationEpoch === 'number'
  );
}

function wsCanonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(wsCanonicalJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => `${JSON.stringify(k)}:${wsCanonicalJson(value[k])}`).join(',') + '}';
}

/**
 * Deterministic signature for keyed block diffing. Two blocks with identical
 * id, kind, region and props (regardless of JSON key order) produce the exact
 * same signature so unchanged mounted components keep their DOM node and
 * internal state intact.
 */
export function wsBlockSignature(block) {
  return wsCanonicalJson({
    id: block?.id ?? '',
    kind: block?.kind ?? '',
    region: block?.region ?? '',
    props: block?.props ?? {},
  });
}

/**
 * Pure client-side fence for Web Stage SSE events and authoritative snapshots.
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

function wsCreateEl(doc, tag, className, text) {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (typeof text === 'string') el.textContent = text;
  return el;
}

function wsPickToken(value, fallback, allowSet, defaultValue) {
  if (allowSet.has(value)) return value;
  if (allowSet.has(fallback)) return fallback;
  return defaultValue;
}

function wsLivingRendererFamily(block) {
  return isLivingLabSceneId(block?.props?.sceneId) ? 'living-lab' : 'pool';
}

/**
 * Stateful keyed DOM reconciler for Web Stage.
 * Keeps unchanged blocks mounted across partial updates & reorders, runs
 * bounded page/block transitions, and cancels all transitions & pauses video
 * media synchronously on STOP / blackout / Private / reduced motion.
 */
export function createWebStageRenderer(container, doc = document) {
  let activePageId = null;
  let activeLayout = null;
  let focusedBlockId = null;
  let hasLiveCanvasInDoc = false;
  let shellEl = null;
  let headerEl = null;
  let pageEl = null;
  let overlayEl = null;
  let presentationOverlayEl = null;
  let suspended = false;
  let lastReducedMotion = false;
  let lastStats = { mode: 'idle', pageId: null, preserved: 0, patched: 0, mounted: 0, removed: 0 };
  const mountedBlocks = new Map();
  const transitionTimers = new Set();
  const presentationTimers = new Set();

  function cancelPresentationTimers() {
    for (const timer of presentationTimers) clearTimeout(timer);
    presentationTimers.clear();
  }

  function cancelTransitions() {
    for (const timer of transitionTimers) clearTimeout(timer);
    transitionTimers.clear();
    cancelPresentationTimers();
    if (pageEl?.classList) pageEl.classList.remove('ws-page-enter');
    for (const rec of mountedBlocks.values()) {
      rec.element?.classList?.remove('ws-block-enter');
      rec.element?.classList?.remove('ws-block-updated');
    }
  }

  function scheduleClassClear(el, className) {
    if (!el?.classList) return;
    el.classList.add(className);
    const id = setTimeout(() => {
      transitionTimers.delete(id);
      el.classList.remove(className);
    }, WS_TRANSITION_MS);
    transitionTimers.add(id);
  }

  function unmountAllBlocks() {
    for (const rec of mountedBlocks.values()) {
      try {
        rec.instance?.unmount?.();
      } catch {
        // Best-effort cleanup
      }
      if (typeof rec.element?.remove === 'function') rec.element.remove();
    }
    mountedBlocks.clear();
  }

  function ensureShell() {
    if (shellEl && shellEl.parentNode === container) return;
    container.textContent = '';

    const backdrop = wsCreateEl(doc, 'div', 'ws-backdrop');
    backdrop.setAttribute('aria-hidden', 'true');
    backdrop.appendChild(wsCreateEl(doc, 'div', 'ws-orb ws-orb-a'));
    backdrop.appendChild(wsCreateEl(doc, 'div', 'ws-orb ws-orb-b'));
    backdrop.appendChild(wsCreateEl(doc, 'div', 'ws-grid-sheen'));
    container.appendChild(backdrop);

    shellEl = wsCreateEl(doc, 'div', 'ws-shell');
    headerEl = wsCreateEl(doc, 'header', 'ws-chrome-top');
    shellEl.appendChild(headerEl);

    overlayEl = wsCreateEl(doc, 'div', 'ws-overlay-layer');
    presentationOverlayEl = wsCreateEl(doc, 'div', 'ws-presentation-overlay');
    presentationOverlayEl.hidden = true;
    container.appendChild(shellEl);
    container.appendChild(overlayEl);
    container.appendChild(presentationOverlayEl);
  }

  function presentationSpecFor(page) {
    const spec = page?.presentation;
    if (!spec || typeof spec !== 'object') return null;
    const mode = WS_ALLOWED_PRESENTATION_MODES.has(spec.mode) ? spec.mode : 'showcase';
    const appearance = WS_ALLOWED_PRESENTATION_APPEARANCES.has(spec.appearance) ? spec.appearance : 'fade';
    const title = typeof spec.title === 'string' ? spec.title.trim() : '';
    const subtitle = typeof spec.subtitle === 'string' ? spec.subtitle.trim() : '';
    const caption = typeof spec.caption === 'string' ? spec.caption.trim() : '';
    const durationMs = Number.isInteger(spec.durationMs) && spec.durationMs >= 0 ? Math.min(600000, spec.durationMs) : 0;
    const fadeMs = Number.isInteger(spec.fadeMs) && spec.fadeMs >= 0 ? Math.min(5000, spec.fadeMs) : 600;
    return { mode, appearance, title, subtitle, caption, durationMs, fadeMs };
  }

  function syncPresentationOverlay(snapshot, animate) {
    const page = snapshot.activePage;
    const spec = presentationSpecFor(page);
    const mode = spec?.mode ?? 'showcase';
    container.dataset.presentationMode = mode;
    if (pageEl) pageEl.dataset.presentation = mode;
    if (!presentationOverlayEl) return;
    cancelPresentationTimers();
    presentationOverlayEl.textContent = '';
    presentationOverlayEl.className = 'ws-presentation-overlay';
    presentationOverlayEl.dataset.mode = mode;
    if (!spec || mode === 'showcase' || (!spec.title && !spec.subtitle && !spec.caption)) {
      presentationOverlayEl.hidden = true;
      return;
    }
    const content = wsCreateEl(doc, 'div', 'ws-pres-content');
    content.dataset.appearance = spec.appearance;
    if (spec.title) content.appendChild(wsCreateEl(doc, 'h1', 'ws-pres-title', spec.title));
    if (spec.subtitle) content.appendChild(wsCreateEl(doc, 'p', 'ws-pres-subtitle', spec.subtitle));
    if (spec.caption) content.appendChild(wsCreateEl(doc, 'p', 'ws-pres-caption', spec.caption));
    presentationOverlayEl.appendChild(content);
    presentationOverlayEl.dataset.appearance = spec.appearance;
    presentationOverlayEl.style.setProperty?.('--ws-pres-fade-ms', `${spec.fadeMs}ms`);
    presentationOverlayEl.hidden = false;
    if (spec.durationMs > 0) {
      const fade = animate && spec.appearance !== 'none' ? spec.fadeMs : 0;
      const hideTimer = setTimeout(() => {
        presentationTimers.delete(hideTimer);
        if (fade > 0) {
          presentationOverlayEl.classList?.add?.('ws-presentation-leaving');
          const leaveTimer = setTimeout(() => {
            presentationTimers.delete(leaveTimer);
            if (presentationOverlayEl) presentationOverlayEl.hidden = true;
          }, fade);
          presentationTimers.add(leaveTimer);
          if (leaveTimer.unref) leaveTimer.unref();
        } else if (presentationOverlayEl) {
          presentationOverlayEl.hidden = true;
        }
      }, spec.durationMs);
      presentationTimers.add(hideTimer);
      if (hideTimer.unref) hideTimer.unref();
    }
  }

  function syncChrome(snapshot) {
    if (!headerEl) return;
    headerEl.textContent = '';
    const page = snapshot.activePage;
    const brand = snapshot.document?.brand;
    const brandWrap = wsCreateEl(doc, 'div', 'ws-chrome-brand');
    if (brand?.mark) {
      brandWrap.appendChild(wsCreateEl(doc, 'span', 'ws-brand-mark', brand.mark));
    } else {
      brandWrap.appendChild(wsCreateEl(doc, 'span', 'ws-chrome-dot'));
    }
    const brandText = wsCreateEl(doc, 'div', 'ws-brand-text');
    brandText.appendChild(wsCreateEl(doc, 'span', 'ws-chrome-label', brand?.name || page.eyebrow || page.title));
    if (brand?.tagline) {
      brandText.appendChild(wsCreateEl(doc, 'span', 'ws-chrome-tagline', brand.tagline));
    }
    brandWrap.appendChild(brandText);
    headerEl.appendChild(brandWrap);

    const pages = Array.isArray(snapshot.pageOrder) ? snapshot.pageOrder : [];
    if (pages.length > 0) {
      const nav = wsCreateEl(doc, 'nav', 'ws-page-progress');
      nav.setAttribute('aria-label', 'Presentation pages');
      pages.forEach((entry, idx) => {
        const pill = wsCreateEl(doc, 'div', 'ws-page-pill');
        pill.dataset.pageRef = entry.id;
        if (entry.id === page.id) pill.dataset.active = 'true';
        pill.appendChild(wsCreateEl(doc, 'span', 'ws-page-pill-num', String(idx + 1).padStart(2, '0')));
        pill.appendChild(wsCreateEl(doc, 'span', 'ws-page-pill-title', entry.title));
        nav.appendChild(pill);
      });
      headerEl.appendChild(nav);
    }
  }

  function applyThemeTokens(snapshot, reducedMotion) {
    const page = snapshot.activePage;
    const docTheme = snapshot.document?.theme ?? {};
    const pageTheme = page.theme ?? {};
    const preset = wsPickToken(pageTheme.preset, docTheme.preset, WS_ALLOWED_THEMES, 'midnight-prism');
    const accent = wsPickToken(pageTheme.accent, docTheme.accent, WS_ALLOWED_ACCENTS, 'cyan');
    const density = wsPickToken(pageTheme.density, docTheme.density, WS_ALLOWED_DENSITIES, 'comfortable');
    const surface = wsPickToken(pageTheme.surface, docTheme.surface, WS_ALLOWED_SURFACES, 'glass');
    const typography = wsPickToken(pageTheme.typography, docTheme.typography, WS_ALLOWED_TYPOGRAPHIES, 'geometric');
    const motion = reducedMotion
      ? 'none'
      : wsPickToken(pageTheme.motion, docTheme.motion, WS_ALLOWED_MOTIONS, 'smooth');
    const radius = wsPickToken(pageTheme.radius, docTheme.radius, WS_ALLOWED_RADII, 'soft');
    const layout = WS_ALLOWED_LAYOUTS.has(page.layout) ? page.layout : 'stack';

    container.dataset.theme = preset;
    container.dataset.accent = accent;
    container.dataset.density = density;
    container.dataset.surface = surface;
    container.dataset.typography = typography;
    container.dataset.motion = motion;
    container.dataset.radius = radius;
    container.dataset.layout = layout;
    container.dataset.pageId = page.id;
    container.dataset.webRevision = String(snapshot.webRevision);
    container.dataset.seq = String(snapshot.seq);
    return {
      layout,
      animate: !reducedMotion && !suspended && motion !== 'none',
      theme: { preset, accent, reducedMotion: reducedMotion === true },
    };
  }

  function syncChildOrder(host, desiredElements) {
    if (!host || typeof host.appendChild !== 'function') return;
    // Check if host supports real DOM childNodes + insertBefore (browser)
    if (typeof host.insertBefore === 'function' && host.children) {
      for (let i = 0; i < desiredElements.length; i += 1) {
        const wanted = desiredElements[i];
        const current = host.children[i];
        if (current !== wanted) {
          host.insertBefore(wanted, current ?? null);
        }
      }
      return;
    }
    // Minimal DOM stub fallback (tests/stage-client.test.ts)
    for (const wanted of desiredElements) {
      if (!wanted.isConnected) host.appendChild(wanted);
    }
  }

  function mountBlock(block, ctx) {
    if (block.kind === 'custom-code') {
      const instance = mountCustomCodeBlock(doc, block, ctx);
      return {
        id: block.id,
        kind: block.kind,
        region: block.region ?? '',
        signature: wsBlockSignature(block),
        element: instance.element,
        instance,
        descriptor: null,
      };
    }
    if (block.kind === 'scene-3d') {
      const instance = mountScene3DBlock(doc, block, ctx);
      return {
        id: block.id,
        kind: block.kind,
        region: block.region ?? '',
        signature: wsBlockSignature(block),
        element: instance.element,
        instance,
        descriptor: null,
      };
    }
    if (block.kind === 'living-scene') {
      const sceneId = block?.props?.sceneId;
      const lab = isLivingLabSceneId(sceneId);
      const instance = lab
        ? mountLivingLabBlock(doc, block, ctx)
        : mountLivingSceneBlock(doc, block, ctx);
      return {
        id: block.id,
        kind: block.kind,
        region: block.region ?? '',
        rendererFamily: wsLivingRendererFamily(block),
        signature: wsBlockSignature(block),
        element: instance.element,
        instance,
        descriptor: null,
      };
    }
    const descriptor = TRUSTED_COMPONENT_REGISTRY[block.kind];
    if (!descriptor) return null;
    const instance = descriptor.mount(doc, block, ctx);
    return {
      id: block.id,
      kind: block.kind,
      region: block.region ?? '',
      signature: wsBlockSignature(block),
      element: instance.element,
      instance,
      descriptor,
    };
  }

  return {
    reconcile(snapshot, options = {}) {
      const reducedMotion = options.reducedMotion === true;
      lastReducedMotion = reducedMotion;
      if (!container) return { mode: 'idle', pageId: null, preserved: 0, patched: 0, mounted: 0, removed: 0 };

      if (!snapshot || !snapshot.active || !snapshot.activePage) {
        cancelTransitions();
        unmountAllBlocks();
        activePageId = null;
        activeLayout = null;
        focusedBlockId = null;
        hasLiveCanvasInDoc = false;
        shellEl = null;
        headerEl = null;
        pageEl = null;
        overlayEl = null;
        container.textContent = '';
        container.hidden = true;
        delete container.dataset.pageId;
        delete container.dataset.webRevision;
        delete container.dataset.canvasFocused;
        container.dataset.presentationMode = 'showcase';
        if (presentationOverlayEl) {
          presentationOverlayEl.hidden = true;
          presentationOverlayEl.textContent = '';
        }
        lastStats = { mode: 'unmount', pageId: null, preserved: 0, patched: 0, mounted: 0, removed: 0 };
        return lastStats;
      }

      const page = snapshot.activePage;
      const blocks = Array.isArray(page.blocks) ? page.blocks : [];
      focusedBlockId = typeof snapshot.focusedBlockId === 'string' && snapshot.focusedBlockId ? snapshot.focusedBlockId : null;
      hasLiveCanvasInDoc = snapshot.hasLiveCanvasBlock === true;
      ensureShell();
      const { layout, animate, theme } = applyThemeTokens(snapshot, reducedMotion);
      container.dataset.canvasFocused = focusedBlockId ? 'true' : 'false';
      syncChrome(snapshot);
      syncPresentationOverlay(snapshot, animate);

      const isSamePage = activePageId === page.id && activeLayout === layout && Boolean(pageEl);
      const ctx = {
        reducedMotion,
        suspended,
        customCodeEnabled: snapshot.customCodeEnabled === true,
        webRevision: snapshot.webRevision,
        activationEpoch: snapshot.scope?.activationEpoch ?? 0,
        theme,
      };

      if (!isSamePage) {
        const prevCount = mountedBlocks.size;
        cancelTransitions();
        // Preserve a compatible living-scene renderer, canvas and particle
        // pool across page-level world transformations so cinematic journeys
        // morph particles instead of recreating the canvas.
        const oldLiving = [...mountedBlocks.values()].filter((rec) => rec.kind === 'living-scene');
        // Carry a living-scene instance across a page switch only when the
        // incoming block belongs to the same renderer family. A lab scene must
        // never inherit a pooled renderer (or vice versa); an incompatible
        // pairing is unmounted and mounted fresh.
        const carriedByBlock = new Map();
        const carriedSet = new Set();
        for (const block of blocks) {
          if (block.kind !== 'living-scene') continue;
          const family = wsLivingRendererFamily(block);
          const match = oldLiving.find(
            (rec) => !carriedSet.has(rec) && rec.rendererFamily === family && typeof rec.instance?.update === 'function',
          );
          if (match) {
            carriedSet.add(match);
            carriedByBlock.set(block, match);
          }
        }
        for (const rec of [...mountedBlocks.values()]) {
          if (carriedSet.has(rec)) {
            if (typeof rec.element?.remove === 'function') rec.element.remove();
            continue;
          }
          try {
            rec.instance?.unmount?.();
          } catch {
            // Best-effort cleanup
          }
          if (typeof rec.element?.remove === 'function') rec.element.remove();
        }
        mountedBlocks.clear();
        if (pageEl && typeof pageEl.remove === 'function') pageEl.remove();

        pageEl = wsCreateEl(doc, 'article', `ws-page ws-layout-${layout}`);
        pageEl.dataset.pageId = page.id;
        pageEl.dataset.presentation = presentationSpecFor(page)?.mode ?? 'showcase';
        shellEl.appendChild(pageEl);

        const pageNodes = [];
        const overlayNodes = [];
        const carriedUpdates = [];
        let mounted = 0;
        let preserved = 0;

        blocks.forEach((block, index) => {
          let rec;
          if (block.kind === 'living-scene' && carriedByBlock.has(block)) {
            rec = carriedByBlock.get(block);
            rec.id = block.id;
            rec.region = block.region ?? '';
            rec.signature = wsBlockSignature(block);
            if (rec.element?.dataset) {
              rec.element.dataset.blockId = block.id;
              rec.element.dataset.region = block.region ?? 'main';
            }
            carriedUpdates.push({ rec, block });
            mountedBlocks.set(block.id, rec);
            preserved += 1;
          } else {
            rec = mountBlock(block, ctx);
            if (!rec) return;
            if (animate && rec.element?.style) {
              rec.element.style.setProperty?.('--ws-stagger', String(Math.min(index, 6)));
            }
            rec.instance?.setFocused?.(rec.id === focusedBlockId);
            mountedBlocks.set(block.id, rec);
            mounted += 1;
          }
          if (block.kind === 'overlay') overlayNodes.push(rec.element);
          else pageNodes.push(rec.element);
        });

        syncChildOrder(pageEl, pageNodes);
        syncChildOrder(overlayEl, overlayNodes);
        // Update carried renderers after the persistent canvas is reattached so
        // sizing reads the new page's real projection dimensions.
        for (const entry of carriedUpdates) {
          entry.rec.instance?.update?.(entry.block, ctx);
          entry.rec.instance?.syncTheme?.(ctx.theme);
          entry.rec.instance?.setFocused?.(entry.rec.id === focusedBlockId);
        }
        if (animate) scheduleClassClear(pageEl, 'ws-page-enter');

        activePageId = page.id;
        activeLayout = layout;
        container.hidden = suspended;
        lastStats = { mode: 'page-switch', pageId: page.id, preserved, patched: 0, mounted, removed: prevCount - preserved };
        return lastStats;
      }

      // Same page: keyed block reconciliation!
      const incomingIds = new Set(blocks.map((b) => b.id));
      let removed = 0;
      for (const [id, rec] of [...mountedBlocks.entries()]) {
        if (!incomingIds.has(id)) {
          try {
            rec.instance?.unmount?.();
          } catch {
            // Best-effort cleanup
          }
          if (typeof rec.element?.remove === 'function') rec.element.remove();
          mountedBlocks.delete(id);
          removed += 1;
        }
      }

      const pageNodes = [];
      const overlayNodes = [];
      let preserved = 0;
      let patched = 0;
      let mounted = 0;

      for (const block of blocks) {
        const sig = wsBlockSignature(block);
        const existing = mountedBlocks.get(block.id);
        let rec;

        if (existing && existing.signature === sig) {
          // Exact match: preserve live DOM element and internal state untouched!
          existing.instance?.syncTheme?.(ctx.theme);
          existing.instance?.setFocused?.(existing.id === focusedBlockId);
          rec = existing;
          preserved += 1;
        } else if (existing && existing.kind === block.kind && typeof existing.instance?.update === 'function') {
          // In-place update hook: mutate component metadata without unmounting
          // or losing internal state (e.g. embedded SVG / Live Sketch canvas).
          existing.instance.update(block, ctx);
          existing.instance?.syncTheme?.(ctx.theme);
          existing.instance?.setFocused?.(existing.id === focusedBlockId);
          existing.signature = sig;
          existing.region = block.region ?? '';
          if (animate) scheduleClassClear(existing.element, 'ws-block-updated');
          rec = existing;
          patched += 1;
        } else if (existing) {
          // Changed block without in-place hook: unmount old and mount replacement cleanly
          try {
            existing.instance?.unmount?.();
          } catch {
            // Best-effort cleanup
          }
          const nextRec = mountBlock(block, ctx);
          if (!nextRec) continue;
          nextRec.instance?.setFocused?.(nextRec.id === focusedBlockId);
          if (typeof existing.element?.replaceWith === 'function' && existing.kind === block.kind) {
            existing.element.replaceWith(nextRec.element);
          } else if (typeof existing.element?.remove === 'function') {
            existing.element.remove();
          }
          if (animate) scheduleClassClear(nextRec.element, 'ws-block-updated');
          mountedBlocks.set(block.id, nextRec);
          rec = nextRec;
          patched += 1;
        } else {
          const nextRec = mountBlock(block, ctx);
          if (!nextRec) continue;
          nextRec.instance?.setFocused?.(nextRec.id === focusedBlockId);
          if (animate) scheduleClassClear(nextRec.element, 'ws-block-enter');
          mountedBlocks.set(block.id, nextRec);
          rec = nextRec;
          mounted += 1;
        }

        if (block.kind === 'overlay') overlayNodes.push(rec.element);
        else pageNodes.push(rec.element);
      }

      syncChildOrder(pageEl, pageNodes);
      syncChildOrder(overlayEl, overlayNodes);
      container.hidden = suspended;

      lastStats = { mode: 'patch', pageId: page.id, preserved, patched, mounted, removed };
      return lastStats;
    },

    setSuspended(nextSuspended) {
      const flag = nextSuspended === true;
      suspended = flag;
      if (flag) {
        cancelTransitions();
        for (const rec of mountedBlocks.values()) {
          try {
            rec.instance?.pause?.();
          } catch {
            // Ignore pause error
          }
        }
        if (container) container.hidden = true;
      } else {
        if (container && activePageId) container.hidden = false;
        for (const rec of mountedBlocks.values()) {
          try {
            rec.instance?.resume?.({ reducedMotion: lastReducedMotion, suspended: false });
          } catch {
            // Ignore resume error
          }
        }
      }
    },

    cancelTransitions,
    stats: () => ({ ...lastStats }),
    mountedBlockIds: () => [...mountedBlocks.keys()],
    sandboxTelemetry: () => getSandboxTelemetry(),
    scene3DTelemetry: () => getScene3DTelemetry(),
    livingSceneTelemetry: () => getLivingSceneTelemetry(),
    activeLiveCanvasTarget() {
      for (const rec of mountedBlocks.values()) {
        if (rec.kind === 'svg-canvas' && rec.instance?.source === 'live-sketch') {
          return rec.instance;
        }
      }
      return null;
    },
    visualCanvasTargets() {
      const out = [];
      for (const rec of mountedBlocks.values()) {
        if (rec.kind === 'svg-canvas' && rec.instance?.source === 'visual' && rec.instance?.visualId) {
          out.push(rec.instance);
        }
      }
      return out;
    },
    hasLiveCanvasInDocument: () => hasLiveCanvasInDoc,
    focusedBlockId: () => focusedBlockId,
  };
}

const wsRenderers = new WeakMap();

/**
 * Convenience entry point backed by a per-container keyed renderer so repeated
 * calls on the same container reconcile changed blocks and preserve unchanged DOM.
 */
export function renderWebStageInto(container, snapshot, doc = document, options = {}) {
  if (!container) return false;
  let renderer = wsRenderers.get(container);
  if (!renderer) {
    renderer = createWebStageRenderer(container, doc);
    wsRenderers.set(container, renderer);
  }
  const res = renderer.reconcile(snapshot, options);
  return res.mode === 'page-switch' || res.mode === 'patch';
}
