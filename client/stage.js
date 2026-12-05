// Audience display. Renders the stage state it is told and nothing else.
//
// No buttons, no keyboard handlers that change state, no direct writes. If the
// server is unreachable it says so rather than showing a stale slide that looks
// live. The revision is tracked so a late or out-of-order render is ignored.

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
}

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
