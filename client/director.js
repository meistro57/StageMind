// Director console. The only client that sends commands.
//
// Everything it shows is derived from the server's state: it never assumes a
// command succeeded. If the server refuses, the refusal is printed and the UI
// re-renders from the state the server kept -- which is why a double-click
// cannot skip a slide or a stray keypress cannot quietly un-Stop the house.

const body = document.body;
const statusEl = document.getElementById('status');
const previewEl = document.getElementById('preview');
const previewBodyEl = document.getElementById('preview-body');
const notesEl = document.getElementById('notes');
const counterEl = document.getElementById('counter');
const linkEl = document.getElementById('link');

const nextBtn = document.getElementById('next');
const prevBtn = document.getElementById('prev');
const muteBtn = document.getElementById('mute');
const stopBtn = document.getElementById('stop');
const clearBtn = document.getElementById('clear');
const modeButtons = {
  slides: document.getElementById('mode-slides'),
  blank: document.getElementById('mode-blank'),
  blackout: document.getElementById('mode-blackout'),
  discuss: document.getElementById('mode-discuss'),
  explore: document.getElementById('mode-explore'),
  break: document.getElementById('mode-break'),
};

let current = null;
let inFlight = false;
let notesFor = null; // slide index whose notes are on screen

function setStatus(text, error = false) {
  statusEl.textContent = text;
  statusEl.dataset.error = String(error);
}

function render(state) {
  current = state;
  previewEl.textContent = state.title || '(untitled slide)';
  previewBodyEl.textContent = state.body || '';
  counterEl.textContent = `${state.slide + 1} / ${state.total}`;
  body.dataset.stopped = String(Boolean(state.stopped));

  for (const [mode, button] of Object.entries(modeButtons)) {
    button.setAttribute('aria-pressed', String(state.mode === mode));
    button.disabled = state.stopped;
  }
  muteBtn.setAttribute('aria-pressed', String(Boolean(state.muted)));
  muteBtn.textContent = state.muted ? 'Unmute voice' : 'Mute voice';
  muteBtn.disabled = state.stopped;
  nextBtn.disabled = state.stopped;
  prevBtn.disabled = state.stopped;
  stopBtn.disabled = Boolean(state.stopped);
  stopBtn.dataset.armed = String(!state.stopped);
  clearBtn.disabled = !state.stopped;

  if (notesFor !== state.slide) void loadNotes(state.slide);

  // Let the narration panel re-evaluate its buttons: a stop, mute or blackout
  // makes Play unavailable, and the console should show that rather than
  // letting the operator press something the server will refuse.
  window.dispatchEvent(new CustomEvent('stagemind:state-changed', { detail: state }));
}

async function loadNotes(slide) {
  notesFor = slide;
  try {
    const response = await fetch(`/api/stage/notes?slide=${slide}`);
    if (!response.ok) {
      notesEl.textContent = response.status === 401 ? 'Director authentication required for notes.' : '';
      return;
    }
    const data = await response.json();
    // Guard against a slower response for a slide we have already left.
    if (notesFor === slide) notesEl.textContent = data.notes ?? '';
  } catch {
    notesEl.textContent = '';
  }
}

async function send(command) {
  if (inFlight) return;
  inFlight = true;
  try {
    const response = await fetch('/api/stage/command', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(command),
    });
    const data = await response.json().catch(() => ({}));
    if (data.state) render(data.state);
    if (!response.ok) {
      // 409 is a legitimate refusal (end of deck, stopped). Show the reason.
      setStatus(data.refused ?? data.error ?? `Refused (${response.status}).`, response.status >= 500);
    } else if (data.changed) {
      setStatus(`${command.type} ok · rev ${data.state.revision}`);
    } else {
      setStatus(`No change: ${data.refused ?? 'nothing to do'}.`);
    }
  } catch (error) {
    setStatus(`Command failed: ${error?.message ?? 'network error'}. The stage may not have changed.`, true);
  } finally {
    inFlight = false;
  }
}

// --- events ---------------------------------------------------------------
function connect() {
  const source = new EventSource('/api/stage/events');
  source.addEventListener('open', () => {
    linkEl.dataset.live = 'true';
    linkEl.textContent = 'linked';
  });
  source.addEventListener('state', (event) => {
    try {
      render(JSON.parse(event.data).payload);
    } catch {
      // ignore a malformed frame
    }
  });
  source.addEventListener('error', () => {
    linkEl.dataset.live = 'false';
    linkEl.textContent = 'reconnecting';
    setStatus('Lost the stage stream; reconnecting.', true);
  });
  return source;
}

// --- controls -------------------------------------------------------------
nextBtn.addEventListener('click', () => void send({ type: 'next' }));
prevBtn.addEventListener('click', () => void send({ type: 'previous' }));
muteBtn.addEventListener('click', () => void send({ type: 'toggle-mute' }));
for (const [mode, button] of Object.entries(modeButtons)) {
  button.addEventListener('click', () => void send({ type: 'mode', mode }));
}
stopBtn.addEventListener('click', () => void send({ type: 'emergency-stop' }));
clearBtn.addEventListener('click', () => void send({ type: 'clear-emergency' }));

window.addEventListener('keydown', (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const target = event.target;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
  switch (event.key) {
    case 'ArrowRight':
      event.preventDefault();
      void send({ type: 'next' });
      break;
    case 'ArrowLeft':
      event.preventDefault();
      void send({ type: 'previous' });
      break;
    case 'b':
    case 'B':
      void send({ type: 'mode', mode: 'blank' });
      break;
    case 'k':
    case 'K':
      void send({ type: 'mode', mode: 'blackout' });
      break;
    case 'm':
    case 'M':
      void send({ type: 'toggle-mute' });
      break;
    case 's':
    case 'S':
      // Stop is the one shortcut that does not need a confirm: an emergency
      // stop that asks "are you sure" is not an emergency stop.
      void send({ type: 'emergency-stop' });
      break;
    default:
      break;
  }
});

const source = connect();
window.addEventListener('pagehide', () => source.close());

void fetch('/api/stage/state')
  .then((r) => (r.ok ? r.json() : null))
  .then((state) => {
    if (state) render(state);
  })
  .catch(() => setStatus('Could not read the initial stage state.', true));

// --- pairing --------------------------------------------------------------
//
// The code is fetched only on demand and never auto-refreshed: minting codes
// without a human present is how you end up with a pile of live codes. The
// endpoint is director-authenticated server-side, so an unauthenticated caller
// gets a 401 printed here rather than a code.

const pairBtn = document.getElementById('pair');
const pairCodeEl = document.getElementById('pair-code');
const pairTtlEl = document.getElementById('pair-ttl');
const pairHintEl = document.getElementById('pair-hint');

let pairTimer = null;

function clearPairTimer() {
  if (pairTimer !== null) {
    clearInterval(pairTimer);
    pairTimer = null;
  }
}

function expirePair() {
  clearPairTimer();
  pairCodeEl.hidden = true;
  pairCodeEl.textContent = '';
  pairTtlEl.textContent = 'Code expired — ask for a new one.';
  pairBtn.disabled = false;
  pairBtn.textContent = 'Pair a phone';
}

async function pairPhone() {
  clearPairTimer();
  pairBtn.disabled = true;
  pairBtn.textContent = 'Getting a code…';
  pairTtlEl.textContent = '';
  try {
    const response = await fetch('/api/remote/pair-code', { method: 'POST' });
    if (response.status === 401) {
      pairTtlEl.textContent = 'Director authentication required to mint a code.';
      pairBtn.textContent = 'Pair a phone';
      pairBtn.disabled = false;
      return;
    }
    if (!response.ok) {
      pairTtlEl.textContent = `Could not issue a code (HTTP ${response.status}).`;
      pairBtn.textContent = 'Pair a phone';
      pairBtn.disabled = false;
      return;
    }
    const data = await response.json();
    pairCodeEl.textContent = data.code ?? '';
    pairCodeEl.hidden = false;
    pairHintEl.textContent = 'Enter this on the phone:';
    pairBtn.textContent = 'Pair a phone';
    pairBtn.disabled = false;

    // Derive the remaining time from the server's own expiry, not from the
    // TTL alone, so a slow clock on this laptop cannot drift the countdown.
    const deadline = Number(data.expiresAt) || Date.now() + Number(data.ttlMs || 0);
    const tick = () => {
      const left = Math.max(0, Math.round((deadline - Date.now()) / 1000));
      if (left <= 0) {
        expirePair();
        return;
      }
      pairTtlEl.textContent = `Works once · expires in ${left}s`;
    };
    tick();
    pairTimer = setInterval(tick, 1000);
  } catch {
    pairTtlEl.textContent = 'Could not reach the server.';
    pairBtn.textContent = 'Pair a phone';
    pairBtn.disabled = false;
  }
}

pairBtn.addEventListener('click', () => { void pairPhone(); });
clearPairTimer();

// --- scripted narration controls -------------------------------------------
//
// The director commands playback; the audience laptop performs it. This console
// never plays audio itself: if it did, the room and the operator's desk would
// both make sound, which is exactly the double-playback defect to avoid.

const narrEnableBtn = document.getElementById('narration-enable');
const narrPlayBtn = document.getElementById('narration-play');
const narrPauseBtn = document.getElementById('narration-pause');
const narrStopBtn = document.getElementById('narration-stop');
const narrStatusEl = document.getElementById('narration-status');
const narrHintEl = document.getElementById('narration-hint');

const narration = { enabled: false, playing: false, problem: '', count: 0 };

function narrStatus(text, error = false) {
  narrStatusEl.textContent = text;
  narrStatusEl.dataset.error = String(error);
}

function narrButtons() {
  const stopped = Boolean(current?.stopped);
  const playable = narration.enabled && !stopped && !current?.muted && (current?.mode ?? 'slides') === 'slides';
  if (narrPlayBtn) narrPlayBtn.disabled = !playable;
  if (narrPauseBtn) narrPauseBtn.disabled = !narration.enabled || !narration.playing;
  if (narrStopBtn) narrStopBtn.disabled = !narration.enabled;
}

async function narrationCommand(action) {
  try {
    const response = await fetch('/api/stage/narration/control', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action }),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      narrStatus(data.error ?? `Narration ${action} refused (HTTP ${response.status}).`, true);
      return;
    }
    narration.playing = action === 'play';
    narrStatus(action === 'play' ? 'Playing on the audience laptop.' : action === 'pause' ? 'Paused.' : 'Stopped.');
    narrButtons();
  } catch {
    narrStatus('Could not reach the server.', true);
  }
}

// Ask the server what narration exists. Missing clips are reported plainly --
// a slide that should be narrated and is not is information, not a crash.
async function loadNarration() {
  try {
    const response = await fetch('/api/stage/narration');
    if (response.status === 401) {
      narrHintEl.textContent = 'Director authentication required to read narration.';
      return;
    }
    if (!response.ok) {
      narrHintEl.textContent = `Narration unavailable (HTTP ${response.status}).`;
      return;
    }
    const data = await response.json();
    narration.enabled = Boolean(data.enabled);
    narration.count = Object.keys(data.slides ?? {}).length;
    narration.problem = typeof data.problem === 'string' ? data.problem : '';

    if (narration.enabled) {
      narrEnableBtn.setAttribute('aria-pressed', 'true');
      narrEnableBtn.textContent = 'Narration enabled';
      narrHintEl.textContent = `${narration.count} narrated slide${narration.count === 1 ? '' : 's'}. Played on the audience laptop only.`;
      narrStatus(narration.problem ? `Note: ${narration.problem}` : '', Boolean(narration.problem));
    } else {
      narrEnableBtn.setAttribute('aria-pressed', 'false');
      narrEnableBtn.textContent = 'Enable narration';
      // Absent audio is the normal state until clips are rendered. Say so, and
      // keep every slide control working.
      narrHintEl.textContent = 'No narration clips installed. Slides work normally without them.';
      narrStatus(narration.problem ?? 'No narration.json found in the narration directory.', Boolean(narration.problem));
    }
    narrButtons();
  } catch {
    narrHintEl.textContent = 'Could not read narration status.';
  }
}

narrEnableBtn?.addEventListener('click', () => {
  if (narration.enabled) {
    narrStatus('Narration is already available. Use Play.');
    return;
  }
  void loadNarration();
});
narrPlayBtn?.addEventListener('click', () => void narrationCommand('play'));
narrPauseBtn?.addEventListener('click', () => void narrationCommand('pause'));
narrStopBtn?.addEventListener('click', () => void narrationCommand('stop'));

// --- ambient score controls ------------------------------------------------
//
// Same division as narration: this console sends verbs, the audience laptop
// makes the sound. The volume slider is the one control that writes a value
// rather than a verb, and it is clamped server-side as well as here.

const musicPlayBtn = document.getElementById('music-play');
const musicStopBtn = document.getElementById('music-stop');
const musicVolumeEl = document.getElementById('music-volume');
const musicStatusEl = document.getElementById('music-status');
const musicHintEl = document.getElementById('music-hint');

const music = { available: false, playing: false, problem: '', volume: 0.3 };

function musicStatus(text, error = false) {
  if (!musicStatusEl) return;
  musicStatusEl.textContent = text;
  musicStatusEl.dataset.error = String(error);
}

function musicButtons() {
  const stopped = Boolean(current?.stopped) || Boolean(current?.muted) || (current?.mode ?? 'slides') !== 'slides';
  const usable = music.available && !stopped;
  if (musicPlayBtn) musicPlayBtn.disabled = !usable || music.playing;
  if (musicStopBtn) musicStopBtn.disabled = !music.available || !music.playing;
  if (musicVolumeEl) musicVolumeEl.disabled = !music.available;
}

async function musicCommand(action, extra = {}) {
  try {
    const response = await fetch('/api/stage/music/control', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, ...extra }),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      musicStatus(data.error ?? `Music ${action} refused (HTTP ${response.status}).`, true);
      return;
    }
    if (action === 'play') music.playing = true;
    if (action === 'stop') music.playing = false;
    if (action !== 'volume') {
      musicStatus(action === 'play' ? 'Music playing on the audience laptop.' : 'Music stopped.');
    }
    musicButtons();
  } catch {
    musicStatus('Could not reach the server.', true);
  }
}

async function loadMusic() {
  try {
    const response = await fetch('/api/stage/music');
    if (response.status === 401) {
      if (musicHintEl) musicHintEl.textContent = 'Director authentication required to read music status.';
      return;
    }
    if (!response.ok) {
      if (musicHintEl) musicHintEl.textContent = `Music unavailable (HTTP ${response.status}).`;
      return;
    }
    const data = await response.json();
    music.available = Boolean(data.available);
    music.problem = typeof data.problem === 'string' ? data.problem : '';
    if (typeof data.volume === 'number') music.volume = data.volume;

    if (music.available) {
      if (musicHintEl) {
        musicHintEl.textContent = 'A looping bed under the whole show, played on the audience laptop. Ducks under narration and recovers after.';
      }
      if (musicVolumeEl) musicVolumeEl.value = String(Math.round(music.volume * 100));
      musicStatus(music.problem ? `Note: ${music.problem}` : '', Boolean(music.problem));
    } else {
      // Absent score is the normal state before the pack is copied across. The
      // controls disable and say why; the deck and narration are unaffected.
      if (musicHintEl) musicHintEl.textContent = 'No ambient score installed. The deck and narration work normally without one.';
      musicStatus(music.problem ?? 'No music.json found in the narration directory.', true);
    }
    musicButtons();
  } catch {
    if (musicHintEl) musicHintEl.textContent = 'Could not read music status.';
  }
}

musicPlayBtn?.addEventListener('click', () => void musicCommand('play'));
musicStopBtn?.addEventListener('click', () => void musicCommand('stop'));
// Live volume: send on input so the operator hears the change while dragging,
// with the server clamping the value regardless of what the slider emits.
musicVolumeEl?.addEventListener('input', () => {
  const v = Number(musicVolumeEl.value) / 100;
  music.volume = v;
  void musicCommand('volume', { volume: v });
});

// STOP, mute and blackout must silence immediately: the server already refused
// a play command in those states, and the audience client cuts sound on state.
// Here we only reflect it so the console cannot offer a control that will fail.
const narrSyncOnState = () => narrButtons();
window.addEventListener('stagemind:state-changed', narrSyncOnState);

// The score lives or dies on the same state: a stop, mute or blackout makes
// Start unavailable before the operator can press it.
const musicSyncOnState = () => musicButtons();
window.addEventListener('stagemind:state-changed', musicSyncOnState);

void loadNarration();
void loadMusic();

// --- update panel ----------------------------------------------------------
//
// Two different audiences share this panel, and they get different powers:
//
//   the phone (paired remote)  may SEE availability. It cannot install, and the
//                              button says so rather than failing on press.
//   the laptop (loopback)      may arm an install, after a typed confirmation.
//
// The server enforces both; this code only reflects the decision so nobody
// presses a button that was never going to work.
const updStatusEl = document.getElementById('update-status');
const updRefreshBtn = document.getElementById('update-refresh');
const updInstallBtn = document.getElementById('update-install');
const updNoteEl = document.getElementById('update-note');

/** Minimal HTML escape. The panel builds strings, so this must exist locally. */
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const UPD_PHASES = {
  idle: 'Idle.',
  validating: 'Validating.',
  fetching: 'Fetching the release.',
  testing: 'Running tests on the candidate.',
  probing: 'Checking the candidate starts.',
  activating: 'Installing and restarting.',
  verifying: 'Verifying the new version.',
  done: 'Update complete.',
  rolled_back: 'Update rolled back.',
  failed: 'Update failed.',
  rollback_failed: 'Update failed and rollback failed.',
};

const UPD_FINAL = new Set(['done', 'rolled_back', 'failed', 'rollback_failed']);

/** Render whatever the server last reported. Never invents a phase. */
function renderUpdate(info) {
  if (!updStatusEl) return;
  const s = info.status;
  const phase = s?.phase ?? (info.queued ? 'fetching' : 'idle');
  const label = UPD_PHASES[phase] ?? phase;
  const bits = [];
  bits.push(`<span class="upd-phase">${escapeHtml(label)}</span>`);
  if (s?.message) bits.push(escapeHtml(s.message));
  else if (statusEl) bits.push('Running ' + escapeHtml(info.runningVersion || ''));
  const detail = [];
  if (s?.version) detail.push('version ' + escapeHtml(s.version));
  if (s?.commit) detail.push('commit ' + escapeHtml(String(s.commit).slice(0, 8)));
  if (detail.length) bits.push('<span class="upd-phase">' + detail.join(' · ') + '</span>');
  updStatusEl.innerHTML = bits.filter(Boolean).join('<br>');
  updStatusEl.classList.toggle('is-final', phase === 'done');
  updStatusEl.classList.toggle('is-bad', phase === 'failed' || phase === 'rollback_failed');

  // The install button is offered only where it can actually succeed.
  if (updInstallBtn) {
    const local = location.hostname === '127.0.0.1' || location.hostname === 'localhost' || location.hostname === '::1';
    const busy = info.queued || (s && !UPD_FINAL.has(s.phase) && s.phase !== 'idle');
    updInstallBtn.disabled = !local || busy || info.remoteInstall === false && !local;
    updInstallBtn.title = local
      ? 'Arms an update at this laptop, then queues it.'
      : 'Installs can only be started at the laptop. This remote can see availability and follow progress.';
  }

  if (updNoteEl) {
    const notes = [];
    if (info.remoteInstall === false) {
      // Say the limitation in the UI, not only in the README. Mark asked for a
      // phone control; the honest answer is that the phone cannot safely hold
      // this authority over plain HTTP, and the panel should admit it.
      notes.push(
        location.hostname === '127.0.0.1' || location.hostname === 'localhost'
          ? 'Installs run here at the laptop. The phone can watch but not install, because the stage is plain HTTP on the LAN.'
          : 'This remote can see updates but cannot install them: the install has to be armed at the laptop.',
      );
    }
    if (s?.requiresRepair) notes.push('Re-pair the phone after the restart.');
    if (s?.detail) notes.push(s.detail.slice(-400));
    updNoteEl.hidden = notes.length === 0;
    updNoteEl.classList.toggle('is-warn', Boolean(info.remoteInstall === false));
    updNoteEl.textContent = notes.join(' ');
  }
}

async function loadUpdate() {
  try {
    const res = await fetch('/api/update/status');
    if (!res.ok) {
      if (updStatusEl) updStatusEl.textContent = 'Update status unavailable.';
      return;
    }
    renderUpdate(await res.json());
  } catch {
    if (updStatusEl) updStatusEl.textContent = 'Update status unavailable.';
  }
}

updRefreshBtn?.addEventListener('click', () => void loadUpdate());

updInstallBtn?.addEventListener('click', async () => {
  // Typed confirmation, deliberately not a browser confirm(): this restarts the
  // server and drops every paired phone, so the operator should have to mean it.
  const typed = window.prompt(
    'This restarts the server and every paired phone must pair again.\n\nType confirm to continue.',
    '',
  );
  if (typed !== 'confirm') return;

  const arm = await fetch('/api/update/confirm', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm: 'confirm' }),
  });
  if (!arm.ok) {
    if (updNoteEl) {
      updNoteEl.hidden = false;
      updNoteEl.classList.add('is-warn');
      updNoteEl.textContent = 'This must be done at the laptop.';
    }
    return;
  }

  const queued = await fetch('/api/update/queue', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ repo: 'https://github.com/meistro57/StageMind.git', ref: 'main' }),
  });
  const body = await queued.json().catch(() => ({}));
  if (!queued.ok) {
    if (updNoteEl) {
      updNoteEl.hidden = false;
      updNoteEl.classList.add('is-warn');
      updNoteEl.textContent = body.error || 'The update was refused.';
    }
    return;
  }
  await loadUpdate();
});

// Poll while an update is in flight, stop when it reaches a final state.
void loadUpdate();
setInterval(() => {
  const text = updStatusEl?.textContent ?? '';
  if (/Install|Verifying|Testing|Fetching/i.test(text)) void loadUpdate();
}, 3000);
