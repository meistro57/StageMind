// Audience display. Renders the stage state it is told and nothing else.
//
// No buttons, no keyboard handlers that change state, no direct writes. If the
// server is unreachable it says so rather than showing a stale slide that looks
// live. The revision is tracked so a late or out-of-order render is ignored.

import { mayPlayNarration, onPlayResolved } from './narration-rules.js';

const body = document.body;
const titleEl = document.getElementById('title');
const bodyEl = document.getElementById('body');
const slideNo = document.getElementById('slide-no');
const badge = document.getElementById('badge');

let lastRevision = -1;

function render(state) {
  if (typeof state.revision === 'number') {
    if (state.revision < lastRevision) return; // stale render, ignore
    lastRevision = state.revision;
  }
  titleEl.textContent = state.title ?? '';
  bodyEl.textContent = state.body ?? '';
  slideNo.textContent = `${(state.slide ?? 0) + 1} / ${state.total ?? 1}`;
  body.dataset.mode = state.mode ?? 'slides';
  body.dataset.muted = String(Boolean(state.muted));
  body.dataset.stopped = String(Boolean(state.stopped));
  badge.textContent = state.stopped ? 'Stopped' : state.muted ? 'Muted' : '';

  applyNarrationState(state);
}

// Narration reacts to the authoritative state, it does not keep its own idea of
// it. Every render re-derives: if the state says mute, audio is cut now.
function applyNarrationState(state) {
  const wasSlide = narration.slide;
  narration.muted = Boolean(state.muted);
  narration.stopped = Boolean(state.stopped);
  narration.mode = state.mode ?? 'slides';
  narration.slide = typeof state.slide === 'number' ? state.slide : -1;

  // STOP, blackout and mute cut sound immediately and unconditionally.
  if (!mayPlay()) {
    if (narration.playingSlide !== -1) cancelClip();
    return;
  }

  // The slide changed: the old clip must not continue under a new slide.
  if (narration.slide !== wasSlide) {
    cancelClip();
    if (narration.enabled && narration.unlocked) playSlide(narration.slide);
    return;
  }

  // Same slide, narration just became allowed (unmute does NOT reach here --
  // mayPlay() is false while muted, and clearing mute only re-enables the
  // ABILITY to play; we do not start a clip that was cancelled by a mute).
}

// --- scripted narration playback ------------------------------------------
//
// This laptop is the ONE playback owner. Paired phones drive the deck but never
// play audio: two devices playing the same clip is a round, not a presentation.
//
// The rules this enforces, in the order they matter:
//   - one <audio> element, ever. Starting a clip cancels the previous one, so
//     overlap is structurally impossible rather than merely discouraged.
//   - narration NEVER advances a slide. It plays and stops. The director moves
//     the deck; a runaway or corrupted clip must not be able to hijack a talk.
//   - stop/blackout/mute silence immediately, and unmute or clear does NOT
//     resume: audio coming back on its own during a recovery is worse than
//     silence, because the room hears it before the operator does.
//   - playback starts only after the operator explicitly unlocks audio, since
//     browsers refuse to play without a gesture anyway.

const AUDIO = document.createElement('audio');
AUDIO.preload = 'none';

const narration = {
  enabled: false,
  unlocked: false,
  muted: false,
  stopped: false,
  mode: 'slides',
  slide: -1,
  playingSlide: -1,
  clips: {},      // slide index (string) -> { url, label? }
  problem: '',
};

function cancelClip() {
  if (!AUDIO.paused) AUDIO.pause();
  // Rewind so a re-play of the same slide starts at the beginning rather than
  // resuming mid-sentence, which reads as a glitch to the room.
  try {
    AUDIO.currentTime = 0;
  } catch {
    // Some browsers refuse to seek before metadata; harmless.
  }
  AUDIO.removeAttribute('src');
  AUDIO.load();
  narration.playingSlide = -1;
  body.dataset.narrating = 'false';
}

function clipFor(slide) {
  return narration.clips[String(slide)];
}

// Whether audio is ALLOWED right now. The rule itself lives in
// narration-rules.js so it can be tested without a browser; this is just the
// binding to current state.
function mayPlay() {
  return mayPlayNarration(narration);
}

function playSlide(slide) {
  if (!mayPlay()) {
    cancelClip();
    return;
  }
  const clip = clipFor(slide);
  if (!clip) {
    cancelClip();
    // Absence is reported, not silently ignored: a slide that is supposed to
    // have narration and does not is a defect the operator wants to know about.
    reportNarration('missing', slide);
    return;
  }
  if (narration.playingSlide === slide && !AUDIO.paused) return; // already playing this one

  cancelClip(); // one owner: kill anything else before starting
  AUDIO.src = clip.url;
  narration.playingSlide = slide;
  body.dataset.narrating = 'true';

  // play() is asynchronous, so a STOP can land between calling it and the
  // browser actually starting. Re-check on BOTH outcomes: a resolve that
  // arrives after cancelClip() must not be treated as "audio is running", and
  // if it somehow is running, cut it. The catch alone left that window open.
  const started = AUDIO.play();
  if (started && typeof started.then === 'function') {
    started.then(
      () => {
        // A resolve arriving after a cancel is not permission to be audible.
        const verdict = onPlayResolved({ allowed: mayPlay(), playingSlide: narration.playingSlide, slide });
        if (verdict === 'silence') cancelClip();
      },
      () => {
        // Autoplay was refused: the operator never unlocked, or the gesture was
        // too far back. Report it rather than looping attempts that will also fail.
        narration.playingSlide = -1;
        body.dataset.narrating = 'false';
        reportNarration('blocked', slide);
      },
    );
  }
  // Stops at the end of the clip. It does not ask for the next slide.
  AUDIO.onended = () => {
    narration.playingSlide = -1;
    body.dataset.narrating = 'false';
    reportNarration('ended', slide);
  };
}

function reportNarration(kind, slide) {
  body.dataset.narrationEvent = kind;
  body.dataset.narrationSlide = String(slide);
}

// --- the unlock control ---------------------------------------------------
//
// A browser will not play audio without a user gesture, so the operator presses
// this once on the audience machine. It is the only way audio ever starts.

function ensureUnlockButton() {
  let btn = document.getElementById('unlock-audio');
  if (!btn) {
    btn = document.createElement('button');
    btn.id = 'unlock-audio';
    btn.type = 'button';
    btn.textContent = 'Enable narration audio';
    Object.assign(btn.style, {
      position: 'fixed', left: '50%', bottom: '2rem', transform: 'translateX(-50%)',
      padding: '.7rem 1.2rem', font: '600 16px/1 ui-sans-serif, system-ui, sans-serif',
      color: '#08101f', background: '#5b8cff', border: '0', borderRadius: '.5rem',
      cursor: 'pointer', zIndex: '10',
    });
    btn.addEventListener('click', () => {
      narration.unlocked = true;
      btn.remove();
      playSlide(narration.slide);
    });
    document.body.appendChild(btn);
  }
}

function applyNarrationInfo(detail) {
  const info = detail ?? {};
  if (typeof info.enabled === 'boolean') narration.enabled = info.enabled;
  // The manifest calls this `slides`, and that is the name on the wire
  // (server/narration.ts, and the narration-available frame in
  // server/stage-http.ts). This function also accepts `clips` for the in-page
  // API that used it first; `slides` wins when both are present.
  //
  // HISTORY, because an earlier version of this comment was wrong and shipped:
  // this was once described as a fix for "the client read `clips` while the
  // server writes `slides`". No such defect existed. At 5c56891 and 04c4870
  // this function already read info.slides; it was simply never called from
  // the stage event stream, because no narration-available listener existed.
  // That missing listener -- F12 -- was the entire live defect, and it is the
  // line inside connect() that actually made narration work. The rewrite in
  // this function was a refactor with no behavioural change. Full retraction:
  // tests/stage-client.test.ts, above "the real 8-slide frame" test.
  const map = info.slides ?? info.clips;
  if (map && typeof map === 'object') narration.clips = map;
  if (typeof info.problem === 'string') narration.problem = info.problem;
  if (info.enabled && !narration.unlocked) ensureUnlockButton();
  if (!info.enabled) cancelClip();
}

window.addEventListener('stagemind:narration', (event) => {
  applyNarrationInfo(event.detail);
});

// The clip map arrives on the stage event stream, as a narration-available
// event sent to each subscriber when it connects. It is NOT fetched over HTTP:
// /api/stage/narration is director-only, so a real audience laptop on the LAN
// would get 401 and narration would be permanently silent -- which is exactly
// what happened when this page tried to fetch it. The stream is open to the
// room, so the map reaches the room.

// Expose the engine for the director console when it shares this page. The
// director usually talks over the event stream instead; this is the same state.
window.__narration = { state: narration, cancel: cancelClip, play: playSlide };

function connect() {
  const source = new EventSource('/api/stage/events');
  source.addEventListener('open', () => {
    body.dataset.link = 'live';
  });
  source.addEventListener('state', (event) => {
    try {
      const parsed = JSON.parse(event.data);
      render(parsed.payload ?? {});
    } catch {
      // A malformed frame is ignored; the next one will fix the screen.
    }
  });
  // The clip map arrives here, pushed by the server to every subscriber on
  // connect. Without this listener the map never reaches narration.clips, and
  // however correct the server is, nothing can play. This listener IS the fix
  // for the seam that failed twice -- F1 (map never delivered) and F12 (map
  // delivered, nothing subscribed). A third failure was once claimed here
  // against applyNarrationInfo's key handling; that defect did not exist. See
  // the HISTORY note in applyNarrationInfo.
  source.addEventListener('narration-available', (event) => {
    try {
      applyNarrationInfo(JSON.parse(event.data)?.payload ?? {});
    } catch {
      // A malformed frame is not worth breaking the stage over; the next
      // connect will resend the map.
    }
  });

  source.addEventListener('narration-command', (event) => {
    try {
      const action = JSON.parse(event.data)?.payload?.action;
      // Maybe: play is still gated by mayPlay() inside playSlide(), so a stale
      // or hostile play command during a stop cannot make sound.
      if (action === 'play') {
        // Resume the paused clip if it is still this slide's; pause keeps
        // playingSlide set precisely so that play() continues mid-sentence
        // instead of restarting from the top, which reads as a fault.
        if (narration.playingSlide === narration.slide && AUDIO.src) {
          const resumed = AUDIO.play();
          if (resumed && typeof resumed.catch === 'function') resumed.catch(() => {});
          body.dataset.narrating = 'true';
        } else {
          playSlide(narration.slide);
        }
      } else if (action === 'pause') {
        if (!AUDIO.paused) AUDIO.pause();
        // Keep playingSlide: this clip is paused, not abandoned. Clearing it
        // would make the next Play start the slide again from the beginning.
        body.dataset.narrating = 'false';
      } else if (action === 'stop') cancelClip();
    } catch {
      // A malformed frame is ignored; state frames keep the stage correct.
    }
  });
  source.addEventListener('error', () => {
    // EventSource retries on its own. We only report the gap honestly.
    body.dataset.link = 'lost';
  });
  return source;
}

const source = connect();

// Ask for a fresh state on focus: a screen that has been asleep may have missed
// revisions while its connection silently died.
window.addEventListener('focus', () => {
  void fetch('/api/stage/state')
    .then((r) => (r.ok ? r.json() : null))
    .then((state) => {
      if (state) {
        render(state);
        body.dataset.link = 'live';
      }
    })
    .catch(() => {
      body.dataset.link = 'lost';
    });
});

// Best-effort cleanup on unload. The server drops a subscriber whose socket
// closes, so a missed call here leaks nothing.
window.addEventListener('pagehide', () => source.close());
