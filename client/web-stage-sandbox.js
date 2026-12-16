// StageMind Live Web Stage — Isolated Custom-Code Sandbox Runtime
// (Slice 4 / #48, parent Epic #44).
//
// Security boundaries:
//   - Disabled by default; mounts ONLY when server snapshot declares
//     customCodeEnabled === true AND runtime browser process-isolation probe
//     confirms out-of-process sandboxed iframe hang containment.
//   - Opaque-origin sandboxed iframe with ONLY `sandbox="allow-scripts"`:
//     never `allow-same-origin`, forms, popups, top-navigation, modals,
//     downloads, pointer-lock, or media permissions.
//   - Restrictive per-mount nonce CSP with network deny by default
//     (`default-src 'none'; script-src 'nonce-...'; connect-src 'none';
//     img-src 'none'; font-src 'none'; media-src 'none'; frame-src 'none';
//     worker-src 'none'; form-action 'none'; base-uri 'none'`).
//   - Explicit bounded postMessage bridge with exact window source, opaque
//     origin ('null'), per-mount token, revision/epoch fencing, byte cap,
//     sliding-window rate limit, and zero privileged commands.
//   - Heartbeat watchdog terminates hung/crashed blocks cleanly; STOP,
//     blackout, blank, Private and page switches destroy iframes immediately.

export const SANDBOX_PROTOCOL = 'stagemind-sandbox-v1';
export const SANDBOX_ALLOWED_INBOUND_TYPES = new Set([
  'ready',
  'heartbeat',
  'status',
  'runtime-error',
]);
export const SANDBOX_MAX_MESSAGE_BYTES = 2048;
export const SANDBOX_MAX_MESSAGES_PER_SEC = 15;
export const SANDBOX_INIT_TIMEOUT_MS = 2000;
export const SANDBOX_HEARTBEAT_TIMEOUT_MS = 1200;
export const SANDBOX_HEARTBEAT_INTERVAL_MS = 350;
export const SANDBOX_MIN_HEIGHT = 120;
export const SANDBOX_MAX_HEIGHT = 900;

export const SANDBOX_PERMISSIONS_POLICY = [
  "microphone 'none'",
  "camera 'none'",
  "geolocation 'none'",
  "display-capture 'none'",
  "autoplay 'none'",
  "fullscreen 'none'",
  "clipboard-read 'none'",
  "clipboard-write 'none'",
  "usb 'none'",
  "serial 'none'",
  "hid 'none'",
  "bluetooth 'none'",
  "midi 'none'",
  "payment 'none'",
  "publickey-credentials-get 'none'",
  "screen-wake-lock 'none'",
  "xr-spatial-tracking 'none'",
].join('; ');

const ALLOWED_SANDBOX_LIBRARIES = new Set(['stage-math', 'stage-easing', 'stage-svg']);

const telemetry = {
  isolationStatus: 'unprobed',
  isolationDetail: null,
  mountsAttempted: 0,
  mountsBlockedByPolicy: 0,
  mountsBlockedByIsolation: 0,
  activeIframes: 0,
  destroyedCount: 0,
  droppedStale: 0,
  droppedOversized: 0,
  rejectedCommands: 0,
  rateLimitedCount: 0,
  hangTerminatedCount: 0,
  errorCount: 0,
  nonOpaqueViolations: 0,
  lastTerminationReason: null,
};

let cachedIsolationPromise = null;

export function getSandboxTelemetry() {
  return { ...telemetry };
}

export function resetSandboxProbeForTests() {
  cachedIsolationPromise = null;
  telemetry.isolationStatus = 'unprobed';
  telemetry.isolationDetail = null;
}

function randomHex(bytes = 16) {
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const arr = new Uint8Array(bytes);
    globalThis.crypto.getRandomValues(arr);
    return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  let out = '';
  for (let i = 0; i < bytes * 2; i += 1) {
    out += Math.floor(Math.random() * 16).toString(16);
  }
  return out;
}

function safeJsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function clampHeight(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 360;
  return Math.max(SANDBOX_MIN_HEIGHT, Math.min(SANDBOX_MAX_HEIGHT, Math.round(n)));
}

export function buildSandboxCsp(nonce) {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    "style-src 'unsafe-inline'",
    "img-src 'none'",
    "font-src 'none'",
    "connect-src 'none'",
    "media-src 'none'",
    "object-src 'none'",
    "child-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "manifest-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ');
}

function buildBundledLibrariesCode(libraries) {
  const requested = Array.isArray(libraries)
    ? libraries.filter((name) => ALLOWED_SANDBOX_LIBRARIES.has(name))
    : [];
  const parts = ['const __smLibs = Object.create(null);'];
  if (requested.includes('stage-math')) {
    parts.push(`
      __smLibs['stage-math'] = Object.freeze({
        clamp: (v, lo, hi) => Math.max(lo, Math.min(hi, Number(v) || 0)),
        lerp: (a, b, t) => a + (b - a) * t,
        mapRange: (v, inMin, inMax, outMin, outMax) => inMax === inMin ? outMin : outMin + ((v - inMin) / (inMax - inMin)) * (outMax - outMin),
        smoothstep: (edge0, edge1, x) => {
          const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0 || 1)));
          return t * t * (3 - 2 * t);
        },
        degToRad: (d) => (d * Math.PI) / 180,
        radToDeg: (r) => (r * 180) / Math.PI,
      });
    `);
  }
  if (requested.includes('stage-easing')) {
    parts.push(`
      __smLibs['stage-easing'] = Object.freeze({
        easeInOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
        easeOutQuart: (t) => 1 - Math.pow(1 - t, 4),
        easeOutBack: (t) => { const c1 = 1.70158; const c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); },
        easeInOutSine: (t) => -(Math.cos(Math.PI * t) - 1) / 2,
      });
    `);
  }
  if (requested.includes('stage-svg')) {
    parts.push(`
      __smLibs['stage-svg'] = Object.freeze({
        el: (tag, attrs, text) => {
          const allowed = new Set(['svg','g','path','circle','ellipse','rect','line','polyline','polygon','text','tspan','defs','linearGradient','radialGradient','stop']);
          if (typeof tag !== 'string' || !allowed.has(tag)) throw new Error('Disallowed SVG tag: ' + String(tag));
          const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
          if (attrs && typeof attrs === 'object') {
            for (const [k, v] of Object.entries(attrs)) {
              const lower = k.toLowerCase();
              if (lower.startsWith('on') || lower === 'href' || lower === 'xlink:href') continue;
              const str = String(v);
              if (/^(javascript|data|http|https):/i.test(str.trim())) continue;
              node.setAttribute(k, str);
            }
          }
          if (typeof text === 'string') node.textContent = text;
          return node;
        },
      });
    `);
  }
  parts.push('Object.freeze(__smLibs);');
  return parts.join('\n');
}

/**
 * Pure builder for the opaque-origin sandboxed iframe `srcdoc` document.
 * Places the per-mount nonce CSP `<meta>` first, strips nonces before user JS
 * runs, sanitizes HTML elements inside the sandbox container, and wraps user
 * JS inside a strict IIFE with bounded bridge access only.
 */
export function buildSandboxSrcdoc({
  block,
  mountToken,
  webRevision,
  activationEpoch,
  theme,
  reducedMotion,
  nonce = randomHex(16),
}) {
  const props = block?.props ?? {};
  const csp = buildSandboxCsp(nonce);
  const libraries = Array.isArray(props.libraries) ? props.libraries : [];
  const initPayload = {
    protocol: SANDBOX_PROTOCOL,
    mountToken,
    blockId: String(block?.id ?? ''),
    webRevision: Number(webRevision) || 0,
    activationEpoch: Number(activationEpoch) || 0,
    title: String(props.title ?? ''),
    html: typeof props.html === 'string' ? props.html : '',
    css: typeof props.css === 'string' ? props.css : '',
    data: props.data && typeof props.data === 'object' ? props.data : {},
    theme: {
      preset: String(theme?.preset ?? 'midnight-prism'),
      accent: String(theme?.accent ?? 'cyan'),
      reducedMotion: reducedMotion === true,
    },
    heartbeatMs: SANDBOX_HEARTBEAT_INTERVAL_MS,
  };

  // Defense-in-depth: never let a literal </script escape the user script tag.
  const safeUserJs = typeof props.js === 'string' ? props.js.replace(/<\/script/gi, '<\\/script') : '';
  const libsCode = buildBundledLibrariesCode(libraries);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="referrer" content="no-referrer">
<style>
  :root {
    color-scheme: dark;
    --sm-bg: transparent;
    --sm-fg: #f4f7fb;
    --sm-muted: #9eb0c9;
    --sm-accent: #38bdf8;
    --sm-border: rgba(255,255,255,0.14);
    font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: var(--sm-bg);
    color: var(--sm-fg);
  }
  #ws-custom-root {
    width: 100%;
    height: 100%;
    box-sizing: border-box;
    position: relative;
  }
</style>
<style id="ws-custom-style"></style>
</head>
<body>
<div id="ws-custom-root"></div>
<script nonce="${nonce}">
(function () {
  "use strict";
  const cfg = ${safeJsonForScript(initPayload)};
  // Strip script nonces before user code runs so user code cannot copy the nonce.
  for (const s of document.querySelectorAll('script[nonce]')) {
    s.removeAttribute('nonce');
  }
  const __smPost = (type, detail) => {
    try {
      window.parent.postMessage(
        Object.assign(
          {
            protocol: cfg.protocol,
            mountToken: cfg.mountToken,
            blockId: cfg.blockId,
            webRevision: cfg.webRevision,
            activationEpoch: cfg.activationEpoch,
            type,
          },
          detail || {},
        ),
        '*',
      );
    } catch (_) {}
  };
  const __smReportError = (err) => {
    const msg = err && typeof err.message === 'string' ? err.message : String(err || 'Runtime error');
    __smPost('runtime-error', { message: msg.slice(0, 200) });
  };
  window.addEventListener('error', (ev) => {
    __smReportError(ev.error || ev.message || 'Uncaught script error');
  });
  window.addEventListener('unhandledrejection', (ev) => {
    __smReportError(ev.reason || 'Unhandled promise rejection');
  });
  window.addEventListener('webglcontextlost', (ev) => {
    if (typeof ev.preventDefault === 'function') ev.preventDefault();
    __smPost('runtime-error', { message: 'WebGL context lost inside custom-code sandbox.' });
  }, true);

  const styleEl = document.getElementById('ws-custom-style');
  if (styleEl && cfg.css) {
    styleEl.textContent = cfg.css;
  }

  const root = document.getElementById('ws-custom-root');
  if (root && cfg.html) {
    const tpl = document.createElement('template');
    tpl.innerHTML = cfg.html;
    const blockedTags = tpl.content.querySelectorAll('script,iframe,object,embed,meta,base,link,form,portal,frame,frameset');
    for (const el of blockedTags) el.remove();
    const walk = document.createTreeWalker(tpl.content, NodeFilter.SHOW_ELEMENT);
    let node;
    while ((node = walk.nextNode())) {
      for (const attr of Array.from(node.attributes)) {
        const lower = attr.name.toLowerCase();
        if (lower.startsWith('on') || lower === 'srcdoc' || lower === 'formaction') {
          node.removeAttribute(attr.name);
          continue;
        }
        if ((lower === 'href' || lower === 'src' || lower === 'action') && /^(javascript|data|http|https|file|blob):/i.test(attr.value.trim())) {
          node.removeAttribute(attr.name);
        }
      }
    }
    root.appendChild(tpl.content);
  }

  ${libsCode}

  const themeListeners = new Set();
  let currentTheme = Object.freeze({ ...cfg.theme });
  window.addEventListener('message', (ev) => {
    if (ev.source !== window.parent || !ev.data || typeof ev.data !== 'object') return;
    if (ev.data.protocol !== cfg.protocol || ev.data.mountToken !== cfg.mountToken) return;
    if (ev.data.type === 'ping') {
      __smPost('heartbeat', {
        seq: Number(ev.data.seq) || 0,
        nonce: typeof ev.data.nonce === 'string' ? ev.data.nonce.slice(0, 40) : '',
      });
    } else if (ev.data.type === 'theme-sync' && ev.data.theme && typeof ev.data.theme === 'object') {
      currentTheme = Object.freeze({
        preset: String(ev.data.theme.preset || currentTheme.preset),
        accent: String(ev.data.theme.accent || currentTheme.accent),
        reducedMotion: ev.data.theme.reducedMotion === true,
      });
      for (const fn of themeListeners) {
        try { fn(currentTheme); } catch (e) { __smReportError(e); }
      }
    }
  });

  let hbSeq = 1;
  setInterval(() => {
    __smPost('heartbeat', { seq: hbSeq++ });
  }, cfg.heartbeatMs);

  const frozenInput = Object.freeze(structuredClone(cfg.data));
  const api = Object.freeze({
    blockId: cfg.blockId,
    title: cfg.title,
    input: frozenInput,
    libs: __smLibs,
    theme: () => currentTheme,
    onTheme: (fn) => {
      if (typeof fn === 'function') themeListeners.add(fn);
      return () => themeListeners.delete(fn);
    },
    status: (label) => {
      if (typeof label === 'string') __smPost('status', { label: label.slice(0, 80) });
    },
    reportError: (msg) => __smReportError(msg),
  });

  Object.defineProperty(window, '__SM_INTERNAL__', {
    value: Object.freeze({ api, root, input: frozenInput, libs: __smLibs, postReady: () => __smPost('ready', {}), reportError: __smReportError }),
    configurable: false,
    enumerable: false,
    writable: false,
  });
})();
</script>
<script nonce="${nonce}">
(function () {
  "use strict";
  const internal = window.__SM_INTERNAL__;
  if (!internal) return;
  try {
    (function (StageMindSandbox, root, input, libs) {
      "use strict";
${safeUserJs}
    })(internal.api, internal.root, internal.input, internal.libs);
    internal.postReady();
  } catch (err) {
    internal.reportError(err);
  }
})();
</script>
</body>
</html>`;
}

/**
 * Pure inbound message validator for the host <-> sandbox postMessage bridge.
 * Enforces opaque origin ('null'), protocol/token/block/revision/epoch match,
 * byte limit, closed inbound type allowlist (zero privileged commands), and
 * sanitized fields.
 */
export function validateSandboxMessage({
  origin,
  data,
  expectedMountToken,
  expectedBlockId,
  expectedRevision,
  expectedEpoch,
}) {
  if (origin !== 'null') {
    return { ok: false, reason: 'non_opaque_origin', fatal: true };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, reason: 'malformed', fatal: false };
  }
  let bytes = 0;
  try {
    bytes = JSON.stringify(data).length;
  } catch {
    return { ok: false, reason: 'unserializable', fatal: false };
  }
  if (bytes > SANDBOX_MAX_MESSAGE_BYTES) {
    return { ok: false, reason: 'oversized', fatal: false };
  }
  if (
    data.protocol !== SANDBOX_PROTOCOL ||
    data.mountToken !== expectedMountToken ||
    data.blockId !== expectedBlockId ||
    data.webRevision !== expectedRevision ||
    data.activationEpoch !== expectedEpoch
  ) {
    return { ok: false, reason: 'stale_or_mismatched', fatal: false };
  }
  if (typeof data.type !== 'string' || !SANDBOX_ALLOWED_INBOUND_TYPES.has(data.type)) {
    return { ok: false, reason: 'disallowed_command', fatal: false };
  }
  if (data.type === 'ready') {
    return { ok: true, type: 'ready' };
  }
  if (data.type === 'heartbeat') {
    const seq = typeof data.seq === 'number' && Number.isFinite(data.seq) ? data.seq : 0;
    const nonce = typeof data.nonce === 'string' ? data.nonce.slice(0, 40) : '';
    return { ok: true, type: 'heartbeat', seq, nonce };
  }
  if (data.type === 'status') {
    const label = typeof data.label === 'string' ? data.label.replace(/[\r\n\0]+/g, ' ').trim().slice(0, 80) : '';
    return { ok: true, type: 'status', label };
  }
  const message =
    typeof data.message === 'string' ? data.message.replace(/[\r\n\0]+/g, ' ').trim().slice(0, 200) : 'Sandbox runtime error';
  return { ok: true, type: 'runtime-error', message };
}

/**
 * Runtime self-test proving whether this browser isolates `<iframe sandbox="allow-scripts">`
 * in a separate OS renderer process/thread so an infinite loop inside custom code
 * CANNOT freeze `/stage` STOP/blackout handling.
 *
 * Fails closed whenever real isolation cannot be proven (e.g. non-browser DOM
 * stubs, unisolated Chromium launches, or browsers sharing the main thread).
 */
export function probeSandboxProcessIsolation(doc = globalThis.document, win = globalThis.window) {
  if (cachedIsolationPromise) return cachedIsolationPromise;

  if (
    !doc ||
    !win ||
    typeof doc.createElement !== 'function' ||
    !doc.body ||
    typeof win.addEventListener !== 'function' ||
    typeof globalThis.performance?.now !== 'function'
  ) {
    const detail = { isolated: false, maxGapMs: -1, ticks: 0, reason: 'no_browser_runtime' };
    telemetry.isolationStatus = 'failed';
    telemetry.isolationDetail = detail;
    cachedIsolationPromise = Promise.resolve(detail);
    return cachedIsolationPromise;
  }

  telemetry.isolationStatus = 'probing';
  cachedIsolationPromise = new Promise((resolve) => {
    const iframe = doc.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('allow', SANDBOX_PERMISSIONS_POLICY);
    iframe.setAttribute('referrerpolicy', 'no-referrer');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;opacity:0;pointer-events:none;border:0;';

    const token = `iso-${randomHex(12)}`;
    const nonce = randomHex(12);
    const SPIN_MS = 220;
    let maxGap = 0;
    let ticks = 0;
    let last = performance.now();
    let intervalId = null;
    let timeoutId = null;
    let finished = false;

    const finish = (reason) => {
      if (finished) return;
      finished = true;
      if (intervalId !== null) clearInterval(intervalId);
      if (timeoutId !== null) clearTimeout(timeoutId);
      win.removeEventListener('message', onMsg);
      try {
        iframe.srcdoc = '';
        iframe.remove();
      } catch {
        // Ignore cleanup errors
      }
      const isolated = reason === 'probe-complete' && maxGap < 120 && ticks >= 3;
      const detail = { isolated, maxGapMs: Math.round(maxGap), ticks, reason };
      telemetry.isolationStatus = isolated ? 'isolated' : 'failed';
      telemetry.isolationDetail = detail;
      resolve(detail);
    };

    const onMsg = (ev) => {
      if (ev.source !== iframe.contentWindow || ev.origin !== 'null') return;
      if (!ev.data || ev.data.token !== token) return;
      if (ev.data.type === 'start') {
        last = performance.now();
        intervalId = setInterval(() => {
          const now = performance.now();
          const gap = now - last;
          if (gap > maxGap) maxGap = gap;
          last = now;
          ticks += 1;
        }, 25);
      } else if (ev.data.type === 'done') {
        const now = performance.now();
        const gap = now - last;
        if (gap > maxGap) maxGap = gap;
        finish('probe-complete');
      }
    };

    win.addEventListener('message', onMsg);
    timeoutId = setTimeout(() => finish('probe-timeout'), 1500);

    iframe.srcdoc = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}';"></head><body><script nonce="${nonce}">
      parent.postMessage({ token: ${JSON.stringify(token)}, type: 'start' }, '*');
      setTimeout(function () {
        const end = performance.now() + ${SPIN_MS};
        while (performance.now() < end) {}
        parent.postMessage({ token: ${JSON.stringify(token)}, type: 'done' }, '*');
      }, 20);
    <\/script></body></html>`;

    doc.body.appendChild(iframe);
  });

  return cachedIsolationPromise;
}

function createEl(doc, tag, className, text) {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (typeof text === 'string') el.textContent = text;
  return el;
}

/**
 * Mounts an isolated `custom-code` block inside an opaque-origin sandboxed
 * iframe, guarded by policy opt-in, runtime process-isolation verification,
 * bounded postMessage validation, rate limiting, and hang watchdogs.
 */
export function mountCustomCodeBlock(doc, block, ctx = {}) {
  const win = doc?.defaultView ?? globalThis.window;
  const props = block?.props ?? {};
  const section = createEl(doc, 'section', 'ws-block ws-block-custom-code');
  section.dataset.blockId = block.id;
  section.dataset.blockKind = 'custom-code';
  section.dataset.region = block.region || 'main';
  section.dataset.sandboxState = 'pending';

  const header = createEl(doc, 'div', 'ws-custom-header');
  const titleWrap = createEl(doc, 'div', 'ws-custom-title-wrap');
  titleWrap.appendChild(createEl(doc, 'span', 'ws-custom-badge', 'SANDBOXED'));
  titleWrap.appendChild(createEl(doc, 'h3', 'ws-custom-title', props.title || 'Custom Component'));
  header.appendChild(titleWrap);
  const statusEl = createEl(doc, 'span', 'ws-custom-status', '');
  header.appendChild(statusEl);
  section.appendChild(header);

  const stageWrap = createEl(doc, 'div', 'ws-custom-frame-wrap');
  const heightPx = clampHeight(props.height);
  if (stageWrap.style) stageWrap.style.height = `${heightPx}px`;
  section.appendChild(stageWrap);

  if (props.caption || props.illustrative) {
    const parts = [];
    if (props.illustrative) parts.push('ILLUSTRATIVE');
    if (props.caption) parts.push(props.caption);
    section.appendChild(createEl(doc, 'p', 'ws-custom-caption', parts.join(' · ')));
  }

  let destroyed = false;
  let suspended = ctx.suspended === true;
  let activeIframe = null;
  let activeToken = null;
  let messageHandler = null;
  let loadHandler = null;
  let initTimer = null;
  let pingInterval = null;
  let watchdogTimer = null;
  let pendingPingNonce = null;
  let pingSeq = 0;
  let loadCount = 0;
  let oversizedStrikes = 0;
  const recentMessageTimes = [];

  const renderFallback = (state, reason, headline, detail) => {
    section.dataset.sandboxState = state;
    section.dataset.sandboxReason = reason;
    statusEl.textContent = headline;
    stageWrap.textContent = '';
    const card = createEl(doc, 'div', 'ws-custom-fallback');
    card.appendChild(createEl(doc, 'p', 'ws-custom-fallback-title', headline));
    card.appendChild(createEl(doc, 'p', 'ws-custom-fallback-detail', detail));
    stageWrap.appendChild(card);
  };

  const teardownIframe = (reason, fallbackHeadline, fallbackDetail, state = 'terminated') => {
    if (initTimer !== null) {
      clearTimeout(initTimer);
      initTimer = null;
    }
    if (pingInterval !== null) {
      clearInterval(pingInterval);
      pingInterval = null;
    }
    if (watchdogTimer !== null) {
      clearTimeout(watchdogTimer);
      watchdogTimer = null;
    }
    pendingPingNonce = null;
    loadCount = 0;
    if (messageHandler && win && typeof win.removeEventListener === 'function') {
      win.removeEventListener('message', messageHandler);
      messageHandler = null;
    }
    if (activeIframe) {
      if (loadHandler && typeof activeIframe.removeEventListener === 'function') {
        activeIframe.removeEventListener('load', loadHandler);
      }
      loadHandler = null;
      try {
        activeIframe.srcdoc = '';
      } catch {
        // Ignore cleanup errors
      }
      if (typeof activeIframe.remove === 'function') activeIframe.remove();
      activeIframe = null;
      telemetry.activeIframes = Math.max(0, telemetry.activeIframes - 1);
      telemetry.destroyedCount += 1;
      telemetry.lastTerminationReason = reason;
    }
    activeToken = null;
    recentMessageTimes.length = 0;
    oversizedStrikes = 0;
    if (fallbackHeadline) {
      renderFallback(state, reason, fallbackHeadline, fallbackDetail || '');
    }
  };

  const startMount = async () => {
    if (destroyed || suspended) return;
    telemetry.mountsAttempted += 1;

    // 1. Fail closed if server snapshot does not explicitly opt in.
    if (ctx.customCodeEnabled !== true) {
      telemetry.mountsBlockedByPolicy += 1;
      renderFallback(
        'disabled',
        'custom_code_disabled',
        'Custom code disabled',
        'Set WEB_STAGE_CUSTOM_CODE_ENABLED=1 and complete Director code review to run sandboxed blocks.',
      );
      return;
    }

    // 2. Fail closed unless browser process isolation is empirically verified.
    renderFallback('probing', 'probing_isolation', 'Verifying sandbox isolation…', 'Confirming out-of-process hang containment before execution.');
    const probe = await probeSandboxProcessIsolation(doc, win);
    if (destroyed || suspended) return;
    if (!probe.isolated) {
      telemetry.mountsBlockedByIsolation += 1;
      renderFallback(
        'isolation-blocked',
        `isolation_unverified:${probe.reason}`,
        'Sandbox blocked (fail-closed)',
        `Browser process isolation could not be verified (host lag ${probe.maxGapMs}ms) — STOP/blackout safety takes precedence over custom code.`,
      );
      return;
    }

    // 3. Create opaque-origin sandboxed iframe with scripts only.
    teardownIframe('remount');
    const mountToken = randomHex(16);
    activeToken = mountToken;
    const expectedRevision = Number(ctx.webRevision) || 0;
    const expectedEpoch = Number(ctx.activationEpoch) || 0;

    const iframe = doc.createElement('iframe');
    iframe.className = 'ws-custom-iframe';
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('allow', SANDBOX_PERMISSIONS_POLICY);
    iframe.setAttribute('referrerpolicy', 'no-referrer');
    iframe.setAttribute('credentialless', '');
    iframe.title = props.title || 'Sandboxed custom component';

    const sendChallengePing = () => {
      if (destroyed || !activeIframe?.contentWindow || !activeToken) return;
      if (pendingPingNonce !== null) return;
      pingSeq += 1;
      const nonce = `p-${pingSeq}-${randomHex(6)}`;
      pendingPingNonce = nonce;
      try {
        activeIframe.contentWindow.postMessage(
          {
            protocol: SANDBOX_PROTOCOL,
            mountToken: activeToken,
            type: 'ping',
            seq: pingSeq,
            nonce,
          },
          '*',
        );
      } catch {
        // Ignore postMessage failure on closing iframe
      }
      if (watchdogTimer !== null) clearTimeout(watchdogTimer);
      watchdogTimer = setTimeout(() => {
        if (destroyed || !activeIframe) return;
        telemetry.hangTerminatedCount += 1;
        teardownIframe(
          'unresponsive_hang',
          'Sandbox terminated (unresponsive)',
          'The custom component failed active challenge-response liveness checks and was terminated to protect the stage.',
          'terminated',
        );
      }, SANDBOX_HEARTBEAT_TIMEOUT_MS);
    };

    const startActiveWatchdog = () => {
      if (pingInterval !== null) return;
      sendChallengePing();
      pingInterval = setInterval(sendChallengePing, 450);
    };

    // Detect any unexpected second document load (e.g. location.reload() or
    // about:blank navigation) in addition to parent CSP frame-src 'none'.
    loadHandler = () => {
      loadCount += 1;
      if (loadCount > 1 && !destroyed && activeIframe) {
        teardownIframe(
          'self_navigation_detected',
          'Sandbox terminated (navigation blocked)',
          'Custom component attempted self-navigation and was destroyed.',
          'terminated',
        );
      }
    };
    if (typeof iframe.addEventListener === 'function') {
      iframe.addEventListener('load', loadHandler);
    }

    messageHandler = (ev) => {
      if (!activeIframe || ev.source !== activeIframe.contentWindow) return;

      // Rate-limit check per iframe before doing heavy work.
      const now = Date.now();
      recentMessageTimes.push(now);
      while (recentMessageTimes.length > 0 && now - recentMessageTimes[0] > 1000) {
        recentMessageTimes.shift();
      }
      if (recentMessageTimes.length > SANDBOX_MAX_MESSAGES_PER_SEC) {
        telemetry.rateLimitedCount += 1;
        teardownIframe(
          'message_rate_exceeded',
          'Sandbox terminated (message flood)',
          'Custom component exceeded the bounded message rate limit and was terminated.',
          'terminated',
        );
        return;
      }

      const checked = validateSandboxMessage({
        origin: ev.origin,
        data: ev.data,
        expectedMountToken: mountToken,
        expectedBlockId: block.id,
        expectedRevision,
        expectedEpoch,
      });

      if (!checked.ok) {
        if (checked.reason === 'non_opaque_origin') {
          telemetry.nonOpaqueViolations += 1;
          teardownIframe(
            'non_opaque_origin',
            'Sandbox terminated (origin violation)',
            'Opaque-origin isolation invariant failed; custom component destroyed immediately.',
            'terminated',
          );
          return;
        }
        if (checked.reason === 'oversized') {
          telemetry.droppedOversized += 1;
          oversizedStrikes += 1;
          if (oversizedStrikes >= 3) {
            teardownIframe(
              'oversized_messages',
              'Sandbox terminated (oversized messages)',
              'Custom component repeatedly exceeded the message size budget.',
              'terminated',
            );
          }
          return;
        }
        if (checked.reason === 'disallowed_command') {
          telemetry.rejectedCommands += 1;
          return;
        }
        telemetry.droppedStale += 1;
        return;
      }

      if (checked.type === 'ready') {
        if (initTimer !== null) {
          clearTimeout(initTimer);
          initTimer = null;
        }
        section.dataset.sandboxState = 'ready';
        section.dataset.sandboxReason = 'ok';
        statusEl.textContent = 'Isolated';
        startActiveWatchdog();
      } else if (checked.type === 'heartbeat') {
        if (initTimer !== null) {
          clearTimeout(initTimer);
          initTimer = null;
        }
        if (section.dataset.sandboxState !== 'ready') {
          section.dataset.sandboxState = 'ready';
          section.dataset.sandboxReason = 'ok';
          statusEl.textContent = 'Isolated';
          startActiveWatchdog();
        }
        if (pendingPingNonce !== null && checked.nonce === pendingPingNonce) {
          pendingPingNonce = null;
          if (watchdogTimer !== null) {
            clearTimeout(watchdogTimer);
            watchdogTimer = null;
          }
        }
      } else if (checked.type === 'status') {
        statusEl.textContent = checked.label || 'Isolated';
      } else if (checked.type === 'runtime-error') {
        telemetry.errorCount += 1;
        teardownIframe(
          'runtime_error',
          'Sandbox error (contained)',
          checked.message,
          'error',
        );
      }
    };

    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('message', messageHandler);
    }

    initTimer = setTimeout(() => {
      if (destroyed || !activeIframe) return;
      telemetry.hangTerminatedCount += 1;
      teardownIframe(
        'init_timeout',
        'Sandbox terminated (startup timeout)',
        'Custom component did not initialize within the 2s budget and was destroyed.',
        'terminated',
      );
    }, SANDBOX_INIT_TIMEOUT_MS);

    stageWrap.textContent = '';
    iframe.srcdoc = buildSandboxSrcdoc({
      block,
      mountToken,
      webRevision: expectedRevision,
      activationEpoch: expectedEpoch,
      theme: ctx.theme,
      reducedMotion: ctx.reducedMotion === true,
    });
    activeIframe = iframe;
    telemetry.activeIframes += 1;
    section.dataset.sandboxState = 'loading';
    section.dataset.sandboxReason = 'mounting';
    statusEl.textContent = 'Starting…';
    stageWrap.appendChild(iframe);
  };

  if (!suspended) {
    void startMount();
  } else {
    renderFallback('suspended', 'suspended', 'Paused', 'Stage is currently suspended.');
  }

  return {
    element: section,
    pause() {
      // On STOP / blackout / blank / Private, DESTROY the iframe completely so
      // zero background loops, timers, animations or GPU work can survive.
      suspended = true;
      teardownIframe('suspended', 'Paused', 'Destroyed while stage is suspended.', 'suspended');
    },
    resume(nextCtx = {}) {
      if (destroyed) return;
      const wasSuspended = suspended;
      suspended = nextCtx.suspended === true;
      if (wasSuspended && !suspended) {
        void startMount();
      }
    },
    unmount() {
      destroyed = true;
      teardownIframe('unmount');
    },
    syncTheme(nextTheme) {
      if (!activeIframe?.contentWindow || !activeToken) return;
      try {
        activeIframe.contentWindow.postMessage(
          {
            protocol: SANDBOX_PROTOCOL,
            mountToken: activeToken,
            type: 'theme-sync',
            theme: nextTheme,
          },
          '*',
        );
      } catch {
        // Ignore postMessage failure on closing iframe
      }
    },
  };
}
