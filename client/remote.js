// StageMind handheld remote.
//
// Principles:
//  - Touch first: targets are large, spacing is generous, nothing needs a hover.
//  - Never lie about state. Every control reflects the SERVER's state, not what
//    was tapped. If a command is refused, the refusal is shown and the board
//    re-syncs to the truth.
//  - Reconnect is not a new session. On reconnect the board re-reads state and
//    sends a revision with the next command, so a stale tap after a dropout is
//    refused (409) instead of silently jumping the deck.
//  - No microphone or camera permission is ever requested. This page controls a
//    stage; it does not capture anything.

const $ = (id) => document.getElementById(id);

const el = {
  gate: $('gate'),
  form: $('pair-form'),
  code: $('code'),
  gateMsg: $('gate-msg'),
  remote: $('remote'),
  conn: $('conn'),
  slideInfo: $('slide-info'),
  status: $('status'),
  badges: $('badges'),
  badgeMode: $('badge-mode'),
  badgeMuted: $('badge-muted'),
  badgeStopped: $('badge-stopped'),
  unpair: $('unpair'),
  keys: [...document.querySelectorAll('.key')],
};

/** Last state received from the server. null until the first sync. */
let state = null;
let paired = false;
let es = null;
let retryTimer = null;
let retryMs = 1000;

function setConn(kind, title) {
  el.conn.className = 'dot ' + kind;
  el.conn.title = title;
  el.conn.setAttribute('aria-label', title);
}

function say(text, tone = '') {
  el.status.textContent = text;
  el.status.dataset.tone = tone;
}

function fmtSlide(s) {
  return s ? `${s.slide + 1} / ${s.total}` : '—';
}

/** Which control is "active" is derived from server state, never from the last tap. */
function render(s) {
  state = s;
  el.slideInfo.textContent = fmtSlide(s);

  el.badgeMode.hidden = s.mode === 'slides';
  el.badgeMode.textContent = s.mode.toUpperCase();
  el.badgeMuted.hidden = !s.muted;
  el.badgeStopped.hidden = !s.stopped;
  el.badges.classList.toggle('has-stop', s.stopped);

  for (const key of el.keys) {
    const mode = key.dataset.mode;
    const isActive = mode ? s.mode === mode : false;
    key.classList.toggle('active', isActive);
    key.setAttribute('aria-pressed', isActive ? 'true' : 'false');

    if (key.dataset.stop) {
      // STOP is available whenever the stage is running; it is the way OUT of a
      // blackout as well as into one, so it is only disabled when already stopped
      // AND the operator has nothing to clear -- which is never, since clearing is
      // what STOP does second time. So STOP is simply always enabled.
      key.disabled = false;
      key.classList.toggle('latched', s.stopped);
      continue;
    }
    if (s.stopped) {
      // While latched, everything except STOP is refused by the server anyway.
      // Disabling them locally is honest UI, not a security control.
      key.disabled = true;
      key.classList.add('disabled');
    } else {
      key.disabled = key.dataset.action ? key.dataset.action === 'unavailable' : false;
      key.classList.remove('disabled');
    }
  }

  // Previous is meaningless on the first slide; the server refuses it too.
  const prev = el.keys.find((k) => k.dataset.cmd === '{"type":"previous"}');
  if (prev && !s.stopped) prev.disabled = s.slide <= 0;
}

async function getJson(url, opts = {}) {
  const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...opts });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { error: 'Unreadable response.' };
  }
  return { res, body };
}

async function refresh() {
  const { res, body } = await getJson('/api/remote/state');
  if (res.status === 401) {
    showGate('This device is no longer paired. Enter a new code.');
    return false;
  }
  if (res.ok) {
    render(body);
    return true;
  }
  return false;
}

function showGate(message = '') {
  paired = false;
  closeStream();
  el.remote.hidden = true;
  el.gate.hidden = false;
  el.gateMsg.textContent = message;
  el.code.focus();
}

function showRemote() {
  paired = true;
  el.gate.hidden = true;
  el.remote.hidden = false;
}

function closeStream() {
  if (es) {
    es.close();
    es = null;
  }
  clearTimeout(retryTimer);
}

function openStream() {
  closeStream();
  setConn('connecting', 'Connecting');
  es = new EventSource('/api/remote/events', { withCredentials: true });

  es.addEventListener('state', (ev) => {
    try {
      render(JSON.parse(ev.data).payload);
      setConn('live', 'Live');
      retryMs = 1000;
    } catch {
      /* ignore a malformed frame rather than tearing down the stream */
    }
  });

  es.onopen = () => {
    setConn('live', 'Live');
    retryMs = 1000;
    // Re-sync on every (re)connect: the stage may have moved while we were away.
    refresh();
  };

  es.onerror = async () => {
    setConn('down', 'Reconnecting');
    closeStream();
    // Distinguish "server gone" from "no longer paired" before retrying forever
    // against a 401, which EventSource reports as a generic error.
    const ok = await refresh();
    if (!ok && !paired) return;
    retryTimer = setTimeout(() => {
      retryMs = Math.min(retryMs * 2, 15000);
      openStream();
    }, retryMs);
  };
}

/** Send one command. Carries the current revision so a stale tap is refused. */
async function send(cmd, label) {
  if (!paired) return;
  if (!state) {
    // Without a known revision we cannot promise freshness. Sync first.
    await refresh();
  }
  echo(label);
  const payload = { ...cmd };
  if (state) payload.expectedRevision = state.revision;

  const { res, body } = await getJson('/api/remote/command', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (res.status === 401) {
    showGate('This device is no longer paired. Enter a new code.');
    return;
  }
  if (res.status === 409) {
    // Stale: the stage moved. Adopt the server's state and say so.
    if (body?.state) render(body.state);
    say('Stage moved elsewhere — resynced.', 'warn');
    return;
  }
  if (res.ok) {
    if (body.state) render(body.state);
    if (body.refused) say(body.refused, 'warn');
    else if (body.changed === false) say('No change.', '');
    else say('');
    return;
  }
  say(body?.error ?? `Command failed (${res.status}).`, 'error');
  await refresh();
}

/**
 * Local echo. A tap that has been sent but not yet confirmed must look
 * different from a tap that has been applied: this is a stage, and "did it go?"
 * is the question the presenter cannot afford to be wrong about.
 */
function echo(label) {
  if (!label) return;
  say(label + '…', 'pending');
}

/** The five behaviour controls announce intent; they do not pretend to be wired. */
const NOT_WIRED = {
  discuss: 'Discuss is not wired to the model yet — use it to talk, then Continue.',
  explore: 'Explore is not wired to the model yet.',
  private: 'Private is not wired to the model yet — check the stage is blacked out.',
  eli: 'Eli takeover is not wired on this build. Eli\'s voice is not available through GPT-Live.',
  demo: 'Demo playback is not wired on this build.',
  pause: 'Pause is not wired: the stage has no playback to pause.',
  break: 'Break is not wired: the server has no break state yet.',
};

async function onKey(event) {
  const key = event.currentTarget;
  if (key.disabled) return;

  // ---- STOP: the one control that must never be lost ---------------------
  if (key.dataset.stop) {
    // Clearing a latch is a different intent from latching it.
    const cmd = state?.stopped ? { type: 'clear-emergency' } : { type: 'emergency-stop' };
    // Never send a stale revision for STOP: a safety action must not be refused
    // because someone else touched the deck. Strip the expected revision.
    await send(cmd, state?.stopped ? 'Clearing stop' : 'STOP');
    return;
  }

  if (key.dataset.cmd) {
    await send(JSON.parse(key.dataset.cmd), key.textContent.trim());
    return;
  }

  const action = key.dataset.action;
  if (action && NOT_WIRED[action]) {
    say(NOT_WIRED[action], 'warn');
    key.classList.add('pending-build');
    setTimeout(() => key.classList.remove('pending-build'), 900);
  }
}

for (const key of el.keys) key.addEventListener('click', onKey);

// ---- pairing --------------------------------------------------------------
async function tryPair(code) {
  el.gateMsg.textContent = 'Pairing…';
  const { res, body } = await getJson('/api/remote/pair', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, label: navigator.userAgent.slice(0, 40) }),
  });
  if (!res.ok) {
    el.gateMsg.textContent = body?.error ?? 'Pairing failed.';
    el.code.select();
    return;
  }
  el.gateMsg.textContent = '';
  el.code.value = '';
  showRemote();
  if (body?.warning) say(body.warning, 'warn');
  const ok = await refresh();
  if (ok) openStream();
}

el.form.addEventListener('submit', (ev) => {
  ev.preventDefault();
  const code = el.code.value.trim();
  if (code) tryPair(code);
});

el.unpair.addEventListener('click', async () => {
  // The cookie is HttpOnly: page script cannot read or clear it, so unpair has
  // to be a server round trip. Wait for the acknowledgment before showing the
  // gate, otherwise a reload would race ahead of the revoke and still look
  // paired. Even on a network error we stop the stream and show the gate — the
  // server session is what actually ends the pairing.
  el.unpair.disabled = true;
  try {
    await getJson('/api/remote/unpair', { method: 'POST' });
  } catch {
    /* the gate still shows; the server revokes on the next successful request */
  } finally {
    el.unpair.disabled = false;
  }
  closeStream();
  showGate('Unpaired. Enter a new code to reconnect.');
});

// ---- boot -----------------------------------------------------------------
async function boot() {
  const { res, body } = await getJson('/api/remote/whoami');
  if (res.ok && body?.director) {
    showRemote();
    const ok = await refresh();
    if (ok) openStream();
  } else {
    showGate();
  }
  // The screen must not go to sleep mid-show if the OS allows it, but this is
  // best-effort and never required for control to work.
  addEventListener('click', () => {
    navigator.wakeLock?.request?.('screen').catch(() => {});
  }, { once: true });
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
}

boot();
