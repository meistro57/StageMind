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
let lastSessionId = null;
let starting = false;
let manualDisconnect = false;
let rolloverStatus = null;
let rolloverInFlight = false;
let rolloverTimer = null;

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
    const tuning = config.speechEagerness ? ` · reply timing ${config.speechEagerness}` : '';
    configEl.textContent = config.keyConfigured
      ? `${who} · ${config.voice} voice · model ${config.liveModel}${tuning} · ${config.maxSessionSeconds}s limit enforced by the server`
      : `${who} · ${config.voice} voice · model ${config.liveModel}${tuning} · no API key on the server — set OPENAI_API_KEY in .env`;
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
  openingContext = null;
  continuityOpening = null;
  micStream = null;
  starting = false;
  player.srcObject = null;
  startButton.disabled = false;
  stopButton.disabled = true;
  expireLiveToolState();
}

async function disconnect(reason, options = {}) {
  const { manual = false, keepMic = false } = options;
  const id = sessionId;
  sessionId = null;
  if (manual) {
    manualDisconnect = true;
    stopRolloverPolling();
    void fetch('/api/continuity/rollover/disarm', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reason: reason || 'manual disconnect' }),
    }).catch(() => undefined);
  }
  void checkpointContinuity(reason || 'disconnect').then(() => markContinuityHandoff(reason || 'disconnect'));
  if (keepMic) {
    try { channel?.close(); } catch {}
    try { peer?.close(); } catch {}
    peer = null;
    channel = null;
    openingContext = null;
    continuityOpening = null;
    player.srcObject = null;
    startButton.disabled = false;
    stopButton.disabled = true;
    expireLiveToolState();
  } else {
    teardown();
    lastSessionId = null;
    stopRolloverPolling();
  }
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

async function connect(reuseMic = false) {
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

  if (reuseMic) {
    const live = micStream && micStream.getAudioTracks().some((track) => track.readyState === 'live');
    if (!live) {
      log('err', 'error', 'Automatic rollover stopped: the microphone is no longer open. Press Connect to resume explicitly.');
      starting = false;
      startButton.disabled = false;
      void reportRolloverFailure('microphone is no longer open');
      return;
    }
    log('sys', 'info', 'Reusing the open microphone for rollover.');
  } else {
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
    lastSessionId = created.id;
    manualDisconnect = false;
    resetLiveToolState();
    if (typeof created?.toolGrant?.grantId === 'string' && created.toolGrant.grantId) {
      sessionToolGrantId = created.toolGrant.grantId;
      const grantedTools = Array.isArray(created.toolGrant.allowedTools) ? created.toolGrant.allowedTools.join(', ') : 'show tools';
      log('sys', 'info', `Show tools granted for this session: ${grantedTools}.`);
    }
    log('sys', 'info', `Session created (${created.id}).`);
    void notifyRolloverSession(created.id);
    startRolloverPolling();
    // The server may hand back the opening presentation briefing, read from the
    // live stage at creation time. Hold it until the channel opens, then send it
    // once as an instruction append so the first "what are we doing" is answerable.
    openingContext = typeof created?.context?.opening === 'string' ? created.context.opening : null;
    continuityOpening = created?.context?.rehydration && typeof created.context.rehydration === 'object'
      ? created.context.rehydration
      : null;

    await peer.setRemoteDescription({ type: 'answer', sdp: created.sdp });
    setStatus('connecting', 'Connected — waiting for session.started');
    stopButton.disabled = false;
  } catch (error) {
    log('err', 'error', error?.message ?? 'Connection failed.');
    setStatus('error', 'Failed');
    void reportRolloverFailure(error?.message ?? 'connection failed');
    await disconnect('Connection attempt cleaned up.', { manual: true });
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
  const turn = { kind, speaker, id, closed: false, text: delta, interrupted: false, createdAt: Date.now() };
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
    turn.completedAt = Date.now();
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

// --- Private context lookup (Eli Context Gateway) ---------------------------
//
// In private mode the server advertises one read-only lookup. When the live
// model delegates a request to "client", the browser does NOT reason on its own:
// it asks the server, which alone holds the bridge credential. The browser needs
// only the event JSON we send through the data channel.
//
// What the browser must never receive: the bridge token, the bridge URL, or the
// raw credential. /api/context returns a shape flag; /api/context/recall returns
// records already sanitised and provenance-labelled by the server.
//
// If the lookup is unavailable or empty, we answer with that fact. We never
// invent a result to keep the conversation moving.

let contextAvailable = false;
/** Opening presentation briefing from session creation, sent once on connect. */
let openingContext = null;
let continuityOpening = null;
let continuityCheckpointTimer = null;
let lastContinuityCheckpoint = '';
/** Tool names this session was actually granted, as reported by the server. */
let availableTools = [];
/** True when the live presentation plan is part of the granted surface. */
let planAvailable = false;
/** Session-scoped show-tool capability grant returned by the server at session creation. */
let sessionToolGrantId = null;
const liveToolCallsSeen = new Set();
const liveToolItemsSeen = new Set();
const liveResponsesContinued = new Set();
const liveResponseIdByDelegation = new Map();
const liveToolBatches = new Map();
let liveToolGeneration = 0;
let liveToolSessionExpired = false;
let lastLiveResponseId = null;
let liveToolCallSequence = 0;

function clearLiveToolCollections() {
  sessionToolGrantId = null;
  liveToolCallsSeen.clear();
  liveToolItemsSeen.clear();
  liveResponsesContinued.clear();
  liveResponseIdByDelegation.clear();
  liveToolBatches.clear();
  lastLiveResponseId = null;
  liveToolCallSequence = 0;
}

function resetLiveToolState() {
  liveToolGeneration += 1;
  liveToolSessionExpired = false;
  clearLiveToolCollections();
}

function expireLiveToolState() {
  liveToolGeneration += 1;
  liveToolSessionExpired = true;
  clearLiveToolCollections();
}

/** Read the gateway shape once at start. Absent route or guide mode = unavailable. */
async function loadContextAvailability() {
  try {
    const response = await fetch('/api/context', { headers: { accept: 'application/json' } });
    if (!response.ok) return;
    const body = await response.json();
    availableTools = Array.isArray(body?.tools) ? body.tools.filter((t) => typeof t === 'string') : [];
    planAvailable = body?.plan?.available === true && availableTools.includes('read_presentation_plan');
    contextAvailable = body?.enabled === true && availableTools.includes('recall_project_context');
    if (contextAvailable || planAvailable) {
      const what = [planAvailable ? 'presentation plan' : null, contextAvailable ? 'project notes' : null].filter(Boolean).join(' and ');
      log('sys', 'info', `Private context is available (read-only): ${what}.`);
    }
  } catch {
    contextAvailable = false;
    planAvailable = false;
    availableTools = [];
  }
}

function looksLikeDeckQuestion(text) {
  return /\b(deck|slide|slides|scene|scenes|outline|agenda|presentation|presenting|current show|on screen|what are we showing|which slide|what slide|how far|progress|next slide|coming up|speaker notes?|presenter notes?|script)\b/.test(String(text ?? '').toLowerCase());
}

function looksLikeMemoryQuestion(text) {
  return /\b(remember|recall|decided|decision|shipped|built|verified|measured|earlier|previously|history|project memory|stored notes?)\b/.test(String(text ?? '').toLowerCase());
}

/**
 * Which authorised lookup a client delegation is asking for. The event may carry
 * a tool hint, an explicit tool name, or only metadata; never call a lookup that
 * is not advertised for this session. When only one tool is available, use it.
 */
function toolForDelegation(delegation) {
  const hint = [
    delegation?.name,
    delegation?.tool,
    delegation?.requested_tool,
    delegation?.call?.name,
    delegation?.schema?.name,
  ].filter((value) => typeof value === 'string' && value).join(' ').toLowerCase();
  const transcript = recallTopicFromTranscript();
  if (planAvailable && (hint.includes('read_presentation_plan') || /plan|slide|outline|progress|presentation|deck|scene/.test(hint))) {
    return 'read_presentation_plan';
  }
  if (contextAvailable && (hint.includes('recall_project_context') || /context|memory|recall/.test(hint))) {
    return 'recall_project_context';
  }
  if (planAvailable && contextAvailable) {
    if (looksLikeDeckQuestion(transcript)) return 'read_presentation_plan';
    if (looksLikeMemoryQuestion(transcript)) return 'recall_project_context';
    return 'recall_project_context';
  }
  if (planAvailable) return 'read_presentation_plan';
  if (contextAvailable) return 'recall_project_context';
  return null;
}

/**
 * Read the presentation plan from the server. `what` is a closed enum; the server
 * answers from live stage state, so the reply is the actual show, not a memory.
 */
async function fetchPresentationPlan(what) {
  const response = await fetch('/api/context/recall', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tool: 'read_presentation_plan', arguments: JSON.stringify({ what }) }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.ok !== true)
    return { spoke: body?.result?.error ?? 'The plan could not be read. Say you could not check.', ok: false };
  const text = body?.result?.text;
  if (typeof text !== 'string' || !text) return { spoke: 'The plan returned nothing usable. Say you could not check.', ok: false };
  return { spoke: text, ok: true };
}

/**
 * Ask the server for stored project records on a topic. Returns the spoken block
 * on success, or an honest failure sentence. Never throws to the caller.
 */
async function fetchContextRecall(topic) {
  const response = await fetch('/api/context/recall', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tool: 'recall_project_context', arguments: JSON.stringify({ topic }) }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.ok !== true)
    return { spoke: body?.result?.error ?? 'The context lookup was refused. Say you could not check.', ok: false };
  const spoken = body?.result?.spoken;
  if (typeof spoken !== 'string' || !spoken)
    return { spoke: 'The lookup returned nothing usable. Say you could not check.', ok: false };
  return { spoke: spoken, ok: true };
}

/**
 * The topic is the operator's recent words, not the model's paraphrase: the
 * delegation event carries metadata only. We take the last user turn's text,
 * capped, and strip anything that looks like an instruction to the tool.
 */
function recallTopicFromTranscript() {
  for (let i = transcriptState.turns.length - 1; i >= 0; i -= 1) {
    const turn = transcriptState.turns[i];
    if (turn.kind !== 'user') continue;
    const text = turn.text.replace(/\s+/g, ' ').trim();
    if (text) return text.slice(0, 300);
  }
  return '';
}

/**
 * Which plan question the operator is really asking. Deliberately keyword-based
 * and closed: it can only return one of the server's five questions, so a strange
 * utterance degrades to the full briefing rather than to an invented answer.
 */
function planQuestionFromTranscript() {
  const topic = recallTopicFromTranscript().toLowerCase();
  if (/\bnext\b|coming up|what.s after/.test(topic)) return 'briefing';
  if (/\bnote|notes|script|say next\b/.test(topic)) return 'notes';
  if (/outline|agenda|slides list|whole deck|structure/.test(topic)) return 'outline';
  if (/progress|how far|how many left|where are we|which slide|what slide/.test(topic)) return 'progress';
  return 'briefing';
}

function utf8ByteLength(text) {
  if (typeof TextEncoder === 'function') return new TextEncoder().encode(text).length;
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return bytes;
}

/** Split a spoken block into protocol-legal commentary appends (400 UTF-8 bytes). */
function commentaryAppends(delegationId, text) {
  const chunks = [];
  let chunk = '';
  let chunkBytes = 0;
  for (const char of text) {
    const charBytes = utf8ByteLength(char);
    if (chunk && chunkBytes + charBytes > 400) {
      chunks.push(chunk);
      chunk = '';
      chunkBytes = 0;
    }
    chunk += char;
    chunkBytes += charBytes;
  }
  if (chunk) chunks.push(chunk);
  return chunks.map((content) => ({ type: 'session.commentary.append', delegation_id: delegationId, content }));
}

/**
 * Answer a client delegation. Only the one allowlisted lookup exists; every
 * other delegation target is answered with "I could not check" rather than a
 * guess, so the spoken side never claims work it did not do.
 */
async function answerDelegation(delegation) {
  const id = typeof delegation?.id === 'string' && delegation.id
    ? delegation.id
    : typeof delegation?.delegation_id === 'string' && delegation.delegation_id
      ? delegation.delegation_id
      : '';
  if (!id) return;
  const send = (payload) => {
    if (channel && channel.readyState === 'open') channel.send(JSON.stringify(payload));
  };
  const sendCommentary = (text) => {
    for (const append of commentaryAppends(id, text)) send(append);
  };
  if (!contextAvailable && !planAvailable) {
    sendCommentary('No lookup is available in this session. Say plainly that you could not check.');
    return;
  }
  const requested = toolForDelegation(delegation);
  // The plan is answered from live stage state, so "what are we presenting" and
  // "where are we" never depend on what the operator happened to say last.
  if (requested === 'read_presentation_plan' && planAvailable) {
    const what = planQuestionFromTranscript();
    let planOutcome;
    try {
      planOutcome = await fetchPresentationPlan(what);
    } catch {
      planOutcome = { spoke: 'The plan lookup failed to reach the server. Say you could not check.', ok: false };
    }
    log('sys', 'info', `Plan lookup (${what}): ${planOutcome.ok ? 'answered' : 'no result'}.`);
    sendCommentary(planOutcome.spoke);
    return;
  }
  if (requested === 'recall_project_context' && contextAvailable) {
    const topic = recallTopicFromTranscript();
    if (!topic) {
      sendCommentary('I did not catch what to look up. Ask again in a few words.');
      return;
    }
    let outcome;
    try {
      outcome = await fetchContextRecall(topic);
    } catch {
      outcome = { spoke: 'The lookup failed to reach the server. Say you could not check.', ok: false };
    }
    log('sys', 'info', `Context lookup: ${outcome.ok ? 'records returned' : 'no result'} for "${topic.slice(0, 60)}".`);
    sendCommentary(outcome.spoke);
    return;
  }
  sendCommentary('That lookup is not available in this session. Say plainly that you could not check.');
}

function continuityTurns() {
  return transcriptState.turns
    .filter((turn) => turn.closed && typeof turn.text === 'string' && turn.text.trim() !== '')
    .map((turn) => ({
      role: turn.kind === 'agent' ? 'assistant' : 'user',
      text: turn.text,
      completed: true,
      interrupted: Boolean(turn.interrupted),
      ...(typeof turn.id === 'string' && turn.id ? { providerRef: turn.id } : {}),
      ...(Number.isFinite(turn.createdAt) ? { startedAt: turn.createdAt } : {}),
      ...(Number.isFinite(turn.completedAt) ? { completedAt: turn.completedAt } : {}),
    }));
}

async function checkpointContinuity(reason) {
  const turns = continuityTurns();
  if (turns.length === 0) return;
  const signature = JSON.stringify(turns);
  if (signature === lastContinuityCheckpoint) return;
  lastContinuityCheckpoint = signature;
  try {
    await fetch('/api/continuity/checkpoint', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ turns, reason }),
    });
  } catch {
    // Retention is opt-in and the checkpoint is best-effort. A failure is not a
    // reason to interrupt the show.
  }
}

async function markContinuityHandoff(reason) {
  try {
    await fetch('/api/continuity/handoff', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reason }),
    });
  } catch {
    // The handoff marker is advisory; the checkpoint itself is the durable part.
  }
}

function startRolloverPolling() {
  if (rolloverTimer !== null) return;
  rolloverTimer = setInterval(() => void pollRollover(), 1500);
}

function stopRolloverPolling() {
  if (rolloverTimer !== null) {
    clearInterval(rolloverTimer);
    rolloverTimer = null;
  }
}

async function pollRollover() {
  try {
    const response = await fetch('/api/continuity/rollover');
    if (!response.ok) return;
    const body = await response.json();
    rolloverStatus = body?.rollover ?? null;
    if (rolloverStatus?.handoffDue && rolloverStatus?.autoReconnectAllowed) void maybeRollover();
  } catch {
    // A local status read failure must not interrupt the show. The next tick retries.
  }
}

async function notifyRolloverSession(id) {
  try {
    await fetch('/api/continuity/rollover/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: id }),
    });
  } catch {
    // Advisory: continuity still works without rollover.
  }
}

async function notifyRolloverTurn() {
  try {
    await fetch('/api/continuity/rollover/turn', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ completed: true }),
    });
  } catch {
    // Advisory.
  }
}

async function reportRolloverFailure(reason) {
  try {
    await fetch('/api/continuity/rollover/fail', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reason }),
    });
  } catch {
    // Advisory.
  }
}

async function closeProviderKeepMic() {
  const id = sessionId;
  sessionId = null;
  try { channel?.close(); } catch {}
  try { peer?.close(); } catch {}
  peer = null;
  channel = null;
  openingContext = null;
  continuityOpening = null;
  player.srcObject = null;
  if (!id) return;
  try {
    await fetch('/api/sessions/close', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id }),
    });
  } catch {
    log('err', 'error', 'Could not confirm the old session closed; the server reaper still bounds it.');
  }
}

async function maybeRollover() {
  if (rolloverInFlight || manualDisconnect) return;
  if (!rolloverStatus?.handoffDue || !rolloverStatus?.autoReconnectAllowed) return;
  const live = micStream && micStream.getAudioTracks().some((track) => track.readyState === 'live');
  if (!live) {
    log('err', 'error', 'Planned rollover stopped: the microphone is not live. Press Connect to resume explicitly.');
    await reportRolloverFailure('microphone is no longer open');
    stopRolloverPolling();
    return;
  }
  const id = sessionId ?? lastSessionId;
  if (!id) {
    log('err', 'error', 'Planned rollover stopped: there is no active session to hand off.');
    await reportRolloverFailure('no active session');
    return;
  }
  rolloverInFlight = true;
  log('sys', 'info', `Planned provider rollover for session ${id.slice(0, 8)}…`);
  try {
    const response = await fetch('/api/continuity/rollover/handoff', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: id }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || body?.ok !== true) {
      log('err', 'error', `Rollover refused: ${body?.error ?? `HTTP ${response.status}`}. Press Connect to resume explicitly.`);
      await reportRolloverFailure(body?.error ?? `handoff refused (${response.status})`);
      return;
    }
    await closeProviderKeepMic();
    lastSessionId = null;
    await connect(true);
    log('sys', 'info', 'Provider session rolled over.');
  } catch (error) {
    log('err', 'error', `Rollover failed: ${error?.message ?? 'network error'}. Press Connect to resume explicitly.`);
    await reportRolloverFailure(error?.message ?? 'rollover failed');
  } finally {
    rolloverInFlight = false;
  }
}

function scheduleContinuityCheckpoint(reason) {
  if (continuityCheckpointTimer !== null) clearTimeout(continuityCheckpointTimer);
  continuityCheckpointTimer = setTimeout(() => {
    continuityCheckpointTimer = null;
    void checkpointContinuity(reason);
  }, 400);
}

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

function liveResponseKey(envelope, inner, callIdFallback) {
  const responseObject = inner?.response && typeof inner.response === 'object' ? inner.response : null;
  if (typeof inner?.response_id === 'string' && inner.response_id) return inner.response_id;
  if (responseObject && typeof responseObject.id === 'string' && responseObject.id) return responseObject.id;
  const delegationId = typeof envelope?.delegation_id === 'string' && envelope.delegation_id ? envelope.delegation_id : '';
  if (delegationId && liveResponseIdByDelegation.has(delegationId)) return liveResponseIdByDelegation.get(delegationId);
  if (lastLiveResponseId) return lastLiveResponseId;
  if (delegationId) return `delegation:${delegationId}`;
  return `call:${callIdFallback ?? 'unknown'}`;
}

function liveToolBatch(responseKey) {
  let batch = liveToolBatches.get(responseKey);
  if (!batch) {
    batch = { responseKey, calls: [], pending: 0, completed: false, flushed: false };
    liveToolBatches.set(responseKey, batch);
    if (liveToolBatches.size > 100) {
      const oldest = liveToolBatches.keys().next().value;
      if (typeof oldest === 'string') liveToolBatches.delete(oldest);
    }
  }
  return batch;
}

function sendLiveFrame(payload, callId) {
  if (channel && channel.readyState === 'open') channel.send(JSON.stringify(payload));
  else log('err', 'error', `Cannot return tool result for ${callId}: data channel is not open.`);
}

function maybeFlushLiveBatch(batch) {
  if (!batch || batch.flushed || !batch.completed || batch.pending > 0) return;
  batch.flushed = true;
  if (batch.calls.length === 0) {
    liveToolBatches.delete(batch.responseKey);
    return;
  }
  for (const entry of batch.calls) {
    sendLiveFrame({
      type: 'response.item.create',
      event_id: `tool_result_${entry.callId}`,
      item: {
        type: 'function_call_output',
        call_id: entry.callId,
        output: entry.output,
      },
    }, entry.callId);
  }
  if (!liveResponsesContinued.has(batch.responseKey)) {
    liveResponsesContinued.add(batch.responseKey);
    liveToolCallSequence += 1;
    const continuationCallId = batch.calls[0]?.callId ?? batch.responseKey;
    sendLiveFrame({ type: 'response.create', event_id: `continue_${batch.responseKey}_${liveToolCallSequence}` }, continuationCallId);
  }
  liveToolBatches.delete(batch.responseKey);
}

function handleLiveResponseCreated(envelope, inner) {
  if (liveToolSessionExpired) return;
  const responseObject = inner?.response && typeof inner.response === 'object' ? inner.response : null;
  const responseId = typeof inner?.response_id === 'string' && inner.response_id
    ? inner.response_id
    : responseObject && typeof responseObject.id === 'string' && responseObject.id
      ? responseObject.id
      : '';
  if (!responseId) return;
  lastLiveResponseId = responseId;
  const delegationId = typeof envelope?.delegation_id === 'string' && envelope.delegation_id ? envelope.delegation_id : '';
  if (delegationId) liveResponseIdByDelegation.set(delegationId, responseId);
  liveToolBatch(responseId);
}

function ingestLiveFunctionCall(envelope, inner) {
  if (liveToolSessionExpired) {
    log('sys', 'info', 'Ignoring delayed Live function call from an expired session.');
    return;
  }
  const item = inner && typeof inner === 'object' ? inner.item : null;
  if (!item || typeof item !== 'object' || item.type !== 'function_call') return;
  const callId = typeof item.call_id === 'string' ? item.call_id : '';
  const name = typeof item.name === 'string' ? item.name : '';
  if (!callId || !name) {
    log('err', 'error', 'Live function call was missing call_id or name.');
    return;
  }
  const itemId = typeof item.id === 'string' ? item.id : '';
  if (liveToolCallsSeen.has(callId) || (itemId && liveToolItemsSeen.has(itemId))) {
    log('sys', 'info', `Ignoring duplicate Live function call ${callId}.`);
    return;
  }
  liveToolCallsSeen.add(callId);
  if (itemId) liveToolItemsSeen.add(itemId);
  if (liveToolCallsSeen.size > 300) {
    const first = liveToolCallsSeen.values().next().value;
    if (typeof first === 'string') liveToolCallsSeen.delete(first);
  }
  if (liveToolItemsSeen.size > 300) {
    const first = liveToolItemsSeen.values().next().value;
    if (typeof first === 'string') liveToolItemsSeen.delete(first);
  }
  const rawArguments = typeof item.arguments === 'string'
    ? item.arguments
    : JSON.stringify(item.arguments ?? {});
  const responseKey = liveResponseKey(envelope, inner, callId);
  const batch = liveToolBatch(responseKey);
  const entry = { callId, name, output: '', done: false };
  batch.calls.push(entry);
  batch.pending += 1;
  const generation = liveToolGeneration;
  const grantId = sessionToolGrantId;
  void (async () => {
    let resultBody;
    try {
      const response = await fetch('/api/show/tools', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          tool: name,
          arguments: rawArguments,
          callId,
          ...(grantId ? { grantId } : {}),
        }),
      });
      resultBody = await response.json().catch(() => ({
        ok: false,
        tool: name,
        callId,
        status: 'error',
        error: 'Tool dispatch returned an unreadable response.',
        code: 'dispatch.unreadable',
      }));
    } catch (error) {
      resultBody = {
        ok: false,
        tool: name,
        callId,
        status: 'error',
        error: `Tool dispatch failed: ${error?.message ?? 'network error'}`,
        code: 'dispatch.failed',
      };
    }
    if (generation !== liveToolGeneration || liveToolSessionExpired) {
      log('sys', 'info', `Ignoring delayed tool result for ${callId} from an expired session.`);
      return;
    }
    entry.output = JSON.stringify(resultBody);
    entry.done = true;
    batch.pending -= 1;
    log('sys', 'info', `Show tool ${name} (${callId}) ${resultBody?.ok === true ? 'accepted' : 'refused'}: ${resultBody?.refused ?? resultBody?.error ?? resultBody?.code ?? 'ok'}.`);
    maybeFlushLiveBatch(batch);
  })();
}

function handleLiveResponseCompleted(envelope, inner) {
  if (liveToolSessionExpired) {
    log('sys', 'info', 'Ignoring delayed response.completed from an expired session.');
    return;
  }
  const responseKey = liveResponseKey(envelope, inner, 'completed');
  const responseObject = inner?.response && typeof inner.response === 'object' ? inner.response : null;
  const output = Array.isArray(responseObject?.output)
    ? responseObject.output
    : Array.isArray(inner?.output)
      ? inner.output
      : [];
  for (const item of output.slice(0, 40)) {
    ingestLiveFunctionCall(envelope, { response_id: responseKey, item });
  }
  const batch = liveToolBatch(responseKey);
  batch.completed = true;
  maybeFlushLiveBatch(batch);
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
      // Send the opening presentation briefing exactly once, after the session is
      // live (an append before session.started would be discarded).
      if (openingContext && channel && channel.readyState === 'open') {
        channel.send(JSON.stringify({ type: 'session.instructions.append', content: openingContext }));
        openingContext = null;
      }
      if (continuityOpening && channel && channel.readyState === 'open') {
        const briefing = typeof continuityOpening.briefing === 'string' ? continuityOpening.briefing : '';
        if (briefing) channel.send(JSON.stringify({ type: 'session.instructions.append', content: briefing }));
        const injectionId = typeof continuityOpening.injectionId === 'string' ? continuityOpening.injectionId : '';
        continuityOpening = null;
        if (injectionId) {
          void fetch('/api/continuity/ack', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ injectionId }),
          }).catch(() => undefined);
        }
      }
      break;
    case 'session.input_transcript.delta':
      renderTurn(applyTranscriptDelta(transcriptState, 'user', 'you', event));
      break;
    case 'session.output_transcript.delta':
      renderTurn(applyTranscriptDelta(transcriptState, 'agent', 'stagemind', event));
      break;
    case 'session.input_transcript.done':
      closeTranscriptTurn(transcriptState, 'user');
      scheduleContinuityCheckpoint('turn_done');
      void notifyRolloverTurn();
      break;
    case 'session.output_transcript.done':
      closeTranscriptTurn(transcriptState, 'agent');
      scheduleContinuityCheckpoint('turn_done');
      void notifyRolloverTurn();
      break;
    case 'session.output_transcript.interrupted':
    case 'session.interruption':
      renderTurn(markInterrupted(transcriptState, 'agent'));
      scheduleContinuityCheckpoint('interrupted');
      break;
    case 'session.delegation.created':
      log('sys', 'info', `Delegation ${event.delegation?.id ?? '?'} created (target ${event.delegation?.target ?? '?'}).`);
      if (event.delegation?.target === 'responses' || typeof event.delegation?.response_id === 'string') break;
      void answerDelegation(event.delegation);
      break;
    case 'response.event': {
      const inner = event.event && typeof event.event === 'object' ? event.event : null;
      if (liveToolSessionExpired) {
        log('sys', 'info', 'Ignoring delayed Live response event from an expired session.');
        break;
      }
      log('sys', 'info', `Live response event ${inner?.type ?? '?'}.`);
      if (!inner) break;
      if (inner.type === 'response.created') handleLiveResponseCreated(event, inner);
      else if (inner.type === 'response.output_item.done') ingestLiveFunctionCall(event, inner);
      else if (inner.type === 'response.completed') handleLiveResponseCompleted(event, inner);
      break;
    }
    case 'session.closed':
      log('sys', 'info', 'session.closed from the server. Disconnecting.');
      void disconnect('Session closed from the server.', { keepMic: rolloverStatus?.armed === true });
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
stopButton.addEventListener('click', () => void disconnect('Disconnected by user.', { manual: true }));

// Best-effort only. This beacon does NOT bound billing: a closed lid, a killed
// browser or a dropped VPN never reaches this handler. The real cap is the
// server-side reaper, which hangs up at the same deadline regardless of what
// happens in this tab.
window.addEventListener('pagehide', () => {
  const turns = continuityTurns();
  if (turns.length > 0) navigator.sendBeacon?.(
    '/api/continuity/checkpoint',
    new Blob([JSON.stringify({ turns, reason: 'pagehide' })], { type: 'application/json' }),
  );
  navigator.sendBeacon?.(
    '/api/continuity/handoff',
    new Blob([JSON.stringify({ reason: 'pagehide' })], { type: 'application/json' }),
  );
  navigator.sendBeacon?.(
    '/api/continuity/rollover/disarm',
    new Blob([JSON.stringify({ reason: 'page closed' })], { type: 'application/json' }),
  );
  stopRolloverPolling();
  if (sessionId) navigator.sendBeacon?.(
    '/api/sessions/close',
    new Blob([JSON.stringify({ id: sessionId })], { type: 'application/json' }),
  );
  teardown();
});

void loadConfig();
void loadContextAvailability();
