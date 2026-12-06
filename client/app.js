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
      throw new Error(body.error ?? `Server returned ${response.status}.`);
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

const transcripts = new Map();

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
      appendTranscript('user', 'you', event);
      break;
    case 'session.output_transcript.delta':
      appendTranscript('agent', 'stagemind', event);
      break;
    case 'session.delegation.created':
      log('sys', 'info', `Delegation ${event.delegation?.id ?? '?'} created (target ${event.delegation?.target ?? '?'}).`);
      break;
    case 'session.closed':
      log('sys', 'info', 'session.closed from the server. Disconnecting.');
      void disconnect();
      break;
    case 'error':
      log('err', 'error', event.error?.message ?? 'Live reported an error.');
      break;
    default:
      break;
  }
}

function appendTranscript(kind, who, event) {
  const delta = typeof event.delta === 'string' ? event.delta : '';
  if (!delta) return;
  const key = event.item_id ?? event.response_id ?? `${kind}-current`;
  let entry = transcripts.get(key);
  if (!entry) {
    entry = document.createElement('div');
    entry.className = `line ${kind}`;
    const label = document.createElement('span');
    label.className = `who ${who}`;
    label.textContent = `${who}: `;
    entry.append(label, document.createTextNode(''));
    logEl.append(entry);
    transcripts.set(key, entry);
  }
  entry.lastChild.textContent += delta;
  logEl.scrollTop = logEl.scrollHeight;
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
