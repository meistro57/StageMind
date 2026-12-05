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
