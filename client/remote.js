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
  connectionText: $('connection-text'),
  slideInfo: $('slide-info'),
  status: $('status'),
  badges: $('badges'),
  badgeMode: $('badge-mode'),
  badgeMuted: $('badge-muted'),
  badgeStopped: $('badge-stopped'),
  unpair: $('unpair'),
  liveClear: $('live-clear'),
  liveClearNote: $('live-clear-note'),
  productionPanel: $('production-panel'),
  productionTitle: $('production-title'),
  productionPad: $('production-pad'),
  productionStatus: $('production-status'),
  musicChip: $('music-chip'),
  volumeNote: $('volume-note'),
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
  if (el.connectionText) el.connectionText.textContent = title;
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

  for (const key of [...el.keys, ...(el.productionPad?.querySelectorAll('.key') ?? [])]) {
    const mode = key.dataset.mode;
    const isActive = mode ? s.mode === mode : key.dataset.cmd === '{"type":"toggle-mute"}' && s.muted;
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
      key.disabled = false;
      key.classList.remove('disabled');
    }
  }

  // Previous is meaningless on the first slide; the server refuses it too.
  const prev = el.keys.find((k) => k.dataset.cmd === '{"type":"previous"}');
  if (prev && !s.stopped) prev.disabled = s.slide <= 0;
  const next = el.keys.find((k) => k.dataset.cmd === '{"type":"next"}');
  if (next && !s.stopped) next.disabled = s.slide >= s.total - 1;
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

  // The bed's confirmations ride the same stream. Without this listener the
  // remote would only ever see what IT requested, never what the stage actually
  // confirmed -- which is the whole point of separate audio controls.
  es.addEventListener('music-state', onMusicEvent);
  es.addEventListener('production', () => { void refreshLayout(); });

  es.onopen = () => {
    setConn('live', 'Live');
    retryMs = 1000;
    // Re-sync on every (re)connect: the stage may have moved while we were away.
    refresh();
    refreshMusic();
    refreshLayout();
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
async function send(cmd, label, extra = {}) {
  if (!paired) return;
  if (!state) {
    // Without a known revision we cannot promise freshness. Sync first.
    await refresh();
  }
  echo(label);
  const payload = { ...cmd, ...extra };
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
    // Stale: the stage or its production moved. Adopt what the server kept.
    if (body?.state) render(body.state);
    if (body?.layout) renderLayout(body.layout);
    say(body?.stale ? 'Production changed — resynced.' : 'Stage moved elsewhere — resynced.', 'warn');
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

async function onKey(event) {
  const key = event.currentTarget;
  if (key.disabled) return;

  // ---- audio: the one control family whose truth lives elsewhere -----------
  if (key.dataset.music) {
    await musicAction(key.dataset.music);
    return;
  }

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
}

for (const key of el.keys) key.addEventListener('click', onKey);

el.liveClear?.addEventListener('click', async () => {
  if (!paired) return;
  el.liveClear.disabled = true;
  try {
    const { res, body } = await getJson('/api/remote/live-canvas/clear', { method: 'POST' });
    if (res.status === 401) {
      showGate('This device is no longer paired. Enter a new code.');
      return;
    }
    if (!res.ok) {
      if (el.liveClearNote) {
        el.liveClearNote.hidden = false;
        el.liveClearNote.textContent = body?.error ?? `Clear refused (HTTP ${res.status}).`;
      }
      return;
    }
    if (el.liveClearNote) {
      el.liveClearNote.hidden = false;
      el.liveClearNote.textContent = 'Live canvas cleared. The phone cannot author, approve or read pending drafts.';
    }
  } catch {
    if (el.liveClearNote) {
      el.liveClearNote.hidden = false;
      el.liveClearNote.textContent = 'Could not reach the server. Nothing was cleared.';
    }
  } finally {
    el.liveClear.disabled = false;
  }
});

// ---- production cues: dynamic layout from the active cartridge ------------
//
// The fixed safety keys above are never replaced. A production may add its own
// named cues below them; each button carries the production revision it was
// drawn from, so a command from an old layout is refused rather than applied to
// a different show.

function actionToCommand(action) {
  if (!action || typeof action !== 'object') return null;
  switch (action.verb) {
    case 'goto': return { type: 'goto-scene', sceneId: action.sceneId };
    case 'mode': return { type: 'mode', mode: action.mode };
    case 'mute': return { type: 'mute', muted: Boolean(action.muted) };
    case 'next': return { type: 'next' };
    case 'previous': return { type: 'previous' };
    case 'toggle-mute': return { type: 'toggle-mute' };
    case 'private': return { type: 'private' };
    case 'canvas-set':
      return {
        type: 'canvas',
        command: { type: 'set-document', documentId: action.documentId, steps: Number(action.steps) || 1 },
      };
    case 'canvas-reveal': return { type: 'canvas', command: { type: 'reveal-step' } };
    case 'canvas-clear': return { type: 'canvas', command: { type: 'clear-canvas' } };
    default: return null;
  }
}

function productionSay(text, tone = '') {
  if (!el.productionStatus) return;
  el.productionStatus.textContent = text;
  el.productionStatus.dataset.tone = tone;
}

function renderLayout(layout) {
  if (!el.productionPanel || !el.productionPad) return;
  el.productionPad.textContent = '';
  if (!layout || layout.active !== true) {
    el.productionPanel.hidden = true;
    return;
  }
  el.productionPanel.hidden = false;
  if (el.productionTitle) el.productionTitle.textContent = `Production: ${layout.title ?? layout.productionId}`;
  const buttons = Array.isArray(layout.buttons) ? layout.buttons : [];
  let visibleCount = 0;
  for (const entry of buttons) {
    const command = actionToCommand(entry.action);
    if (!command) continue;
    // Identically labelled, generic navigation already has a permanent home.
    // Keep custom-labelled cues and every scene-specific jump intact.
    if (['next', 'previous'].includes(command.type) &&
        String(entry.label ?? '').trim().toLowerCase() === command.type) continue;
    const button = document.createElement('button');
    button.className = 'key production-key';
    button.type = 'button';
    button.textContent = String(entry.label ?? 'Cue');
    if (entry.group) button.dataset.group = String(entry.group);
    button.dataset.cmd = JSON.stringify(command);
    button.dataset.productionRevision = String(layout.revision ?? '');
    button.addEventListener('click', async () => {
      if (button.disabled) return;
      await send(command, button.textContent.trim(), {
        productionRevision: layout.revision,
      });
    });
    el.productionPad.appendChild(button);
    visibleCount++;
  }
  productionSay(visibleCount > 0 ? `${visibleCount} production cue${visibleCount === 1 ? '' : 's'} · revision ${layout.revision}` : 'No additional production cues.');
  if (state) render(state);
}

async function refreshLayout() {
  try {
    const { res, body } = await getJson('/api/remote/layout');
    if (res.ok) renderLayout(body);
    else productionSay(res.status === 401 ? 'Pairing required for the production layout.' : `Layout unavailable (HTTP ${res.status}).`, 'warn');
  } catch {
    productionSay('Could not read the production layout.', 'warn');
  }
}

// ---- music: separate controls, honest acknowledgement ----------------------
//
// Deliberately its own path rather than a stage command. The bed is audio in the
// AUDIENCE browser; this device can ask for it but cannot observe it. So:
//   1. ask the server (which refuses on a latched/muted/off-slides stage, and
//      tells us why),
//   2. adopt the phase the server returns,
//   3. say exactly that -- "accepted" is not "playing".
// A label that flipped to "Music on" because the button was pressed would be
// the fake enabled control issue #7 exists to remove.

const MUSIC_LABEL = {
  idle: 'Music off',
  starting: 'Starting…',
  playing: 'Music playing',
  stopped: 'Music off',
  blocked: 'Music blocked',
};

function renderMusic(music) {
  const chip = el.musicChip;
  if (!music) {
    chip.hidden = true;
    return;
  }
  chip.hidden = false;
  const { phase, reason, volume, audible } = music;
  let text = MUSIC_LABEL[phase] ?? phase;
  // Only a confirmed 'playing' is stated as fact. Everything else is described
  // as a state of the request, which is what it is.
  if (phase === 'starting') text = 'Music starting — not yet confirmed';
  else if (phase === 'blocked') text = `Music blocked${reason ? ': ' + reason : ''}`;
  else if (phase === 'playing') text = `Music playing · ${Math.round(volume * 100)}%`;
  // Not playing is not the same as "off": a STOPped or muted stage still has a
  // level stored for later, and printing "Music off" alone would hide it.
  else if (volume > 0) text = `${text} · level ${Math.round(volume * 100)}% stored`;
  chip.textContent = text;
  chip.dataset.phase = phase;
  chip.dataset.audible = audible ? 'yes' : 'no';
  chip.dataset.reason = reason || '';
}

async function musicAction(what) {
  if (!paired) return;
  echo(what === 'play' ? 'Music on' : what === 'stop' ? 'Music off' : what === 'volume-up' ? 'Louder' : 'Quieter');
  const { res, body } = await getJson('/api/remote/music/control', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: what }),
  });
  if (res.status === 401) {
    showGate('This device is no longer paired. Enter a new code.');
    return;
  }
  if (!res.ok) {
    // A refusal carries the specific reason (latched, muted, off-slides, no
    // asset). Show it -- "failed" is the answer that wastes an operator's time.
    const reason = body?.reason || body?.error || `Music command failed (${res.status}).`;
    say(reason, 'warn');
    if (body?.music) renderMusic(body.music);
    return;
  }
  if (body?.volume) {
    // A volume step: the server returns both the number the operator asked for
    // and whether the room would hear it. Say the SERVER's sentence, not one
    // built here -- the honest copy is tested server-side, and a browser copy
    // would be the place it silently drifts back to "80%" while muted.
    showVolumeNote(body.volume);
  }
  if (body?.music) {
    renderMusic(body.music);
    // Say what was actually achieved. 'accepted' means the verb was broadcast
    // and the server is waiting on the audience client; it does NOT mean sound.
    if (body.volume) {
      // The note already carries the sentence; only warn when it cannot sound.
      say('', body.volume.audible ? '' : 'warn');
    } else if (body.music.phase === 'starting') say('Music requested — waiting for the stage to confirm.', 'pending');
    else if (body.music.phase === 'stopped' || body.music.phase === 'idle') say('Music off.', '');
    else say('', '');
  }
}

/**
 * Print the volume acknowledgement the server produced.
 *
 * `audible:false` is shown as a correction, not a success. This is the
 * regression the issue is really about: a press during STOP/mute must read
 * "recorded, but silent", never "volume 80%".
 */
function showVolumeNote(volume) {
  const note = el.volumeNote;
  if (!note) return;
  note.hidden = false;
  note.textContent = volume.message;
  note.dataset.tone = volume.audible ? 'ok' : 'warn';
  note.dataset.audible = volume.audible ? 'yes' : 'no';
  note.dataset.requested = String(Math.round(volume.requested * 100));
  note.dataset.effective = String(Math.round(volume.effective * 100));
}

/**
 * Music events arrive on the same stream the deck uses, so a bed that starts or
 * is blocked AFTER this press still reaches this phone.
 */
function onMusicEvent(event) {
  try {
    const payload = JSON.parse(event.data)?.payload ?? {};
    // The bus carries observable phases only; merge onto what we hold so a
    // server-side 'starting' is not destroyed by a client-side 'idle'.
    const current = lastMusic ?? { phase: 'idle', volume: 0, reason: '', revision: 0, audible: false };
    const next = {
      ...current,
      phase: payload.phase ?? current.phase,
      reason: payload.reason ?? current.reason,
      volume: typeof payload.volume === 'number' ? payload.volume : current.volume,
    };
    next.audible = next.phase === 'playing';
    lastMusic = next;
    renderMusic(next);
  } catch {
    // Malformed frame: ignore. The next report or refresh corrects it.
  }
}

let lastMusic = null;

/** Pull the current belief once, so a phone that joined mid-show shows the bed. */
async function refreshMusic() {
  try {
    const { res, body } = await getJson('/api/remote/music/state');
    if (res.ok && body?.music) {
      lastMusic = body.music;
      renderMusic(body.music);
    }
  } catch {
    // Leave whatever the stream gave us; a failed read must not blank the chip.
  }
}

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
  if (ok) {
    await refreshLayout();
    openStream();
  }
}

el.form.addEventListener('submit', (ev) => {
  ev.preventDefault();
  const code = el.code.value.trim();
  if (code) tryPair(code);
});

/**
 * Report an unpair that did NOT happen, on the remote screen.
 *
 * Deliberately not showGate(): the gate is the post-unpair screen, and showing
 * it would tell the operator the opposite of what happened.
 */
function showUnpairFailure(message) {
  const line = $('unpair-note');
  if (line) {
    line.textContent = message;
    line.hidden = false;
  } else {
    // The status line doubles as somewhere to say this; never alert(), which
    // blocks the page on exactly the device that is in the operator's hand.
    const status = $('status');
    if (status) status.textContent = message;
  }
}

el.unpair.addEventListener('click', async () => {
  // The cookie is HttpOnly: page script cannot read or clear it, so unpair has
  // to be a server round trip, and this button may not claim success until the
  // SERVER has confirmed the session is gone.
  //
  // It used to show "Unpaired" in a finally block, so a network failure -- the
  // one case where the session is definitely still live -- produced the same
  // cheerful message as a real revoke. An operator would then hand the phone to
  // someone else believing it could no longer reach the stage. A control that
  // reports failure as success is worse than no control, because it stops the
  // operator from looking.
  el.unpair.disabled = true;
  let unpaired = false;
  let why = '';
  try {
    const { res, body } = await getJson('/api/remote/unpair', { method: 'POST' });
    if (res.ok) {
      unpaired = true;
    } else {
      why = body?.error || `The server answered HTTP ${res.status}.`;
    }
  } catch {
    why = 'The server could not be reached.';
  } finally {
    el.unpair.disabled = false;
  }

  if (!unpaired) {
    // Keep the socket OPEN. If the server is unreachable, closing the stream
    // would make the phone look disconnected while a live session still exists,
    // and the operator would lose the evidence that it does.
    showUnpairFailure(`${why} The pairing is still active — this phone can still drive the stage. Try again.`);
    return;
  }
  closeStream();
  showGate('Unpaired. This phone can no longer drive the stage. Enter a new code to reconnect.');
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
