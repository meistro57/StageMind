// StageMind browser client.
// WebRTC is used where supported; older/Safari-constrained browsers may lack
// RTCPeerConnection or getUserMedia, and the UI reports that plainly instead of
// silently failing.

const startButton = document.getElementById('start');
const stopButton = document.getElementById('stop');
const statusEl = document.getElementById('status');
const configEl = document.getElementById('config');
const logEl = document.getElementById('log');
const player = document.getElementById('player');

let peer = null;
let channel = null;
let micStream = null;
let sessionId = null;
let starting = false;

function setStatus(state, text) {
  statusEl.dataset.state = state;
  statusEl.textContent = text;
}

function log(kind, who, text) {
  const line = document.createElement('div');
  line.className = `line ${kind}`;
  const label = document.createElement('span');
  label.className = `who ${who}`;
  label.textContent = `${who}: `;
  line.append(label, document.createTextNode(text));
  logEl.append(line);
  logEl.scrollTop = logEl.scrollHeight;
}

function supported() {
  const result = {
    rtc: typeof window.RTCPeerConnection === 'function',
    mic: Boolean(navigator.mediaDevices?.getUserMedia),
    secure: window.isSecureContext === true,
  };
  return { ...result, ok: result.rtc && result.mic && result.secure };
}

async function loadConfig() {
  try {
    const response = await fetch('/api/config', { headers: { accept: 'application/json' } });
    const config = await response.json();
    const who = config.conversationMode === 'eli' ? 'Eli (private persona)' : 'StageMind guide';
    configEl.textContent = config.keyConfigured
      ? `${who} · ${config.voice} voice · model ${config.liveModel} · ${config.maxSessionSeconds}s limit enforced by the server`
      : `${who} · ${config.voice} voice · model ${config.liveModel} · no API key on the server — set OPENAI_API_KEY in .env`;
    return config;
  } catch {
    configEl.textContent = 'Could not read /api/config.';
    return null;
  }
}

function teardown() {
  try { channel?.close(); } catch {}
  try { peer?.close(); } catch {}
  micStream?.getTracks().forEach((track) => track.stop());
  peer = null;
  channel = null;
  micStream = null;
  starting = false;
  player.srcObject = null;
  startButton.disabled = false;
  stopButton.disabled = true;
}

async function disconnect(reason) {
  const id = sessionId;
  sessionId = null;
  teardown();
  setStatus('idle', 'Idle');
  if (reason) log('sys', 'info', reason);
  if (!id) return;
  try {
    await fetch('/api/sessions/close', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    log('sys', 'info', 'Session closed on the server.');
  } catch {
    log('err', 'error', 'Could not confirm the session closed; check API usage.');
  }
}

async function connect() {
  if (starting) return;
  starting = true;
  startButton.disabled = true;

  const caps = supported();
  if (!caps.ok) {
    const missing = [];
    if (!caps.secure) missing.push('a secure context (https or localhost)');
    if (!caps.rtc) missing.push('RTCPeerConnection (WebRTC)');
    if (!caps.mic) missing.push('getUserMedia (microphone)');
    setStatus('error', 'Unsupported');
    log('err', 'error', `This browser cannot run the bench: missing ${missing.join(', ')}.`);
    starting = false;
    return;
  }

  setStatus('connecting', 'Requesting microphone…');
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (error) {
    const name = error?.name ?? 'Error';
    setStatus('error', 'Microphone denied');
    log(
      'err',
      'error',
      name === 'NotAllowedError'
        ? 'Microphone permission was denied. Allow it in the browser site settings and try again.'
        : name === 'NotFoundError'
          ? 'No microphone was found.'
          : `Microphone request failed: ${name}.`,
    );
    starting = false;
    startButton.disabled = false;
    return;
  }

  log('sys', 'info', 'Microphone open.');
  setStatus('connecting', 'Negotiating WebRTC…');

  try {
    peer = new RTCPeerConnection();
    channel = peer.createDataChannel('oai-events');
    channel.addEventListener('message', (event) => handleServerEvent(event.data));
    channel.addEventListener('open', () => log('sys', 'info', 'Data channel open; waiting for session.started.'));
    channel.addEventListener('close', () => log('sys', 'info', 'Data channel closed.'));

    peer.ontrack = (event) => {
      player.srcObject = event.streams[0];
      log('sys', 'info', 'Remote audio track attached.');
    };

    micStream.getAudioTracks().forEach((track) => peer.addTrack(track, micStream));

    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);

    const response = await fetch('/api/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sdp: offer.sdp }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      // The server distinguishes a depleted balance from throttling etc. and
      // includes a request id. Keep that sentence; append the handle if present.
      const extra = body.diagnostic?.requestId ? ` [req ${body.diagnostic.requestId}]` : '';
      throw new Error(`${body.error ?? `Server returned ${response.status}.`}${extra}`);
    }
    const created = await response.json();
    sessionId = created.id;
    log('sys', 'info', `Session created (${created.id}).`);

    await peer.setRemoteDescription({ type: 'answer', sdp: created.sdp });
    setStatus('connecting', 'Connected — waiting for session.started');
    stopButton.disabled = false;
  } catch (error) {
    log('err', 'error', error?.message ?? 'Connection failed.');
    setStatus('error', 'Failed');
    await disconnect('Connection attempt cleaned up.');
  } finally {
    starting = false;
    startButton.disabled = peer !== null && sessionId !== null;
  }
}

/**
 * Transcript rendering, kept as a pure reducer plus a thin DOM writer so it can
 * be tested with the shipped file (see tests/app-transcript.test.ts).
 *
 * WHY A TURN MODEL (public issue #3)
 * The naive version keyed every delta by item_id/response_id alone. In a real
 * conversation the provider interleaves speakers: the presenter talks over the
 * guide, the guide is interrupted, both sides finish. Grouping by speaker
 * produced two giant blocks -- all "you" text here, all "stagemind" text there --
 * with the chronology lost.
 *
 * This reducer keeps a chronological list of TURNS. A turn is a consecutive run
 * of deltas from ONE speaker. A new turn starts when the speaker changes, when
 * the provider defines the utterance as a different response/item, or when the
 * previous turn was closed. An interruption therefore lands where it actually
 * happened: user Y, guide S, user Y again -> three stacked turns in that order,
 * not one merged user block. Diagnostics (sys/err) are never folded into
 * transcript turns; they stay in their own parallel list.
 */

function createTranscript() {
  return { turns: [], diagnostics: [] };
}

/**
 * Apply one transcript delta. Returns the turn it landed in so the caller can
 * write it to the DOM; returns null when the delta is empty.
 */
function applyTranscriptDelta(state, kind, speaker, event) {
  const delta = typeof event?.delta === 'string' ? event.delta : '';
  if (!delta) return null;
  const rawId = event?.item_id ?? event?.response_id ?? null;
  const id = typeof rawId === 'string' && rawId ? rawId : null;
  const last = state.turns[state.turns.length - 1];
  // Continue the open turn only if same speaker AND not closed AND (no new id
  // was supplied, or the id matches -- a fresh id means a fresh utterance).
  const continues =
    last !== undefined &&
    !last.closed &&
    last.kind === kind &&
    last.speaker === speaker &&
    (id === null || last.id === null || last.id === id);
  if (continues) {
    last.text += delta;
    if (id !== null && last.id === null) last.id = id;
    return last;
  }
  const turn = { kind, speaker, id, closed: false, text: delta, interrupted: false };
  state.turns.push(turn);
  return turn;
}

/**
 * Close the open turn. Called when the provider signals the turn ended, when a
 * speaker is interrupted, or on disconnect. Returns the closed turn or null.
 */
function closeTranscriptTurn(state, kind) {
  for (let i = state.turns.length - 1; i >= 0; i -= 1) {
    const turn = state.turns[i];
    if (turn.closed) continue;
    if (kind && turn.kind !== kind) return null;
    turn.closed = true;
    return turn;
  }
  return null;
}

/** Mark the open turn as interrupted: it is closed and labelled, not deleted. */
function markInterrupted(state, kind) {
  const turn = closeTranscriptTurn(state, kind);
  if (turn) turn.interrupted = true;
  return turn;
}

// Live client state. The reducer above is pure; these bindings hold it and let
// the DOM nodes follow it. Diagnostics stay in state.diagnostics, never turns.
const transcriptState = createTranscript();
const turnNodes = new Map();

function renderTurn(turn) {
  if (!turn) return;
  let node = turnNodes.get(turn);
  if (!node) {
    node = document.createElement('div');
    node.className = `line ${turn.kind}`;
    node.dataset.turn = String(transcriptState.turns.indexOf(turn));
    node.dataset.speaker = turn.kind;
    const label = document.createElement('span');
    label.className = `who ${turn.speaker}`;
    label.textContent = `${turn.speaker}: `;
    node.append(label, document.createTextNode(''));
    logEl.append(node);
    turnNodes.set(turn, node);
  }
  node.lastChild.textContent = turn.text;
  if (turn.interrupted && !node.dataset.interrupted) {
    node.dataset.interrupted = 'true';
    const flag = document.createElement('span');
    flag.className = 'flag';
    flag.textContent = ' [interrupted]';
    node.append(flag);
  }
  logEl.scrollTop = logEl.scrollHeight;
}

function handleServerEvent(raw) {
  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    return;
  }
  switch (event.type) {
    case 'session.started':
      setStatus('live', 'Live');
      log('sys', 'info', 'session.started — you can speak now.');
      break;
    case 'session.input_transcript.delta':
      renderTurn(applyTranscriptDelta(transcriptState, 'user', 'you', event));
      break;
    case 'session.output_transcript.delta':
      renderTurn(applyTranscriptDelta(transcriptState, 'agent', 'stagemind', event));
      break;
    case 'session.input_transcript.done':
      closeTranscriptTurn(transcriptState, 'user');
      break;
    case 'session.output_transcript.done':
      closeTranscriptTurn(transcriptState, 'agent');
      break;
    case 'session.output_transcript.interrupted':
    case 'session.interruption':
      renderTurn(markInterrupted(transcriptState, 'agent'));
      break;
    case 'session.delegation.created':
      log('sys', 'info', `Delegation ${event.delegation?.id ?? '?'} created (target ${event.delegation?.target ?? '?'}).`);
      break;
    case 'session.closed':
      log('sys', 'info', 'session.closed from the server. Disconnecting.');
      void disconnect();
      break;
    case 'error': {
      // Provider-level errors carry the allowlisted diagnosis the server composed
      // (family/code/status/requestId). Show it verbatim; it already names no key,
      // SDP or body content. Fall back to a plain message if the shape is old.
      const err = event.error ?? {};
      const diag = err.diagnostic;
      const base = err.message ?? 'Live reported an error.';
      log('err', 'error', diag ? `${base} [${diag.family}${diag.code ? `/${diag.code}` : ''}${diag.status ? ` HTTP ${diag.status}` : ''}${diag.requestId ? ` req ${diag.requestId}` : ''}]` : base);
      break;
    }
    default:
      break;
  }
}

startButton.addEventListener('click', () => void connect());
stopButton.addEventListener('click', () => void disconnect('Disconnected by user.'));

// Best-effort only. This beacon does NOT bound billing: a closed lid, a killed
// browser or a dropped VPN never reaches this handler. The real cap is the
// server-side reaper, which hangs up at the same deadline regardless of what
// happens in this tab.
window.addEventListener('pagehide', () => {
  if (sessionId) navigator.sendBeacon?.(
    '/api/sessions/close',
    new Blob([JSON.stringify({ id: sessionId })], { type: 'application/json' }),
  );
  teardown();
});

void loadConfig();
