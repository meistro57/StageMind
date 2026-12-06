# StageMind

<p align="center">
  <img src="docs/assets/stagemind-logo.png" alt="StageMind" width="220" />
</p>

A local browser voice test bench for **OpenAI GPT-Live** (`gpt-live-1.1`), built
as the foundation for a StageMind presentation agent: a voice assistant that can
answer questions about the deck you are presenting.

**Status: Phase 1 complete; Phase 2 stage built (offline).** The voice bench
connects, talks, and disconnects cleanly. API usage is gated on your own key —
nothing in this repo has ever opened a billable session. Phase 2 adds the
audience stage, the director console, and a deterministic presentation state
machine. The state machine and every stage route are tested offline; the voice
tier is still unverified against a live account.

---

## What is actually verified

Everything below was checked against live sources on **2026-12-05**, not assumed.

| Claim | Source | Result |
| --- | --- | --- |
| Official sample repo exists at `openai/openai-live-console` | `git clone` | ✅ cloned at commit `5f64ecb` (2026-09-11) |
| Model ID is `gpt-live-1.1` | <https://developers.openai.com/api/docs/models/gpt-live-1.1> | ✅ "Model ID: `gpt-live-1.1`", default snapshot |
| Session creation endpoint | same model page + live guide | ✅ `POST v1/live/sessions`, WebRTC supported |
| `v1/realtime` is NOT the GPT-Live endpoint | model page "Endpoints" | ✅ marked *Not supported* |
| WebRTC needs a server-held key and `POST` of the SDP offer | <https://developers.openai.com/api/docs/guides/voice-webrtc> | ✅ documented flow |
| Sideband = extra server WebSocket on the same session | live guide "Choose a connection" | ✅ named "sideband" |
| Client delegation exists and sends `session.delegation.created` | <https://developers.openai.com/api/docs/guides/live-delegation> | ✅ with `target: "client"` |
| Results return via `session.commentary.append` | same page, "Receive a client delegation" | ✅ `delegation_id` + `content` |
| Billing is per minute (active **$0.05/min**, standby $0.02/min) | model page "Pricing" | ✅ |
| Creating a WebRTC session bills 15 s of initialization | <https://developers.openai.com/api/docs/guides/voice-webrtc> | ✅ credited back once running |

**Not verified:** end-to-end compatibility with a real account and a real
microphone. No session was created. The official sample itself states
"End-to-end compatibility with `gpt-live-1` still needs verification".

> Note on model naming: the official sample's `server/protocol.ts` still sends
> `MODEL = 'gpt-live-1'`, while the documentation and model page specify
> `gpt-live-1.1` as the current snapshot. This repo defaults to `gpt-live-1.1`
> and makes it configurable via `OPENAI_LIVE_MODEL`.

---

## Requirements

- **Pop!_OS / Ubuntu** (tested: Pop!_OS, kernel 7.1.5, Node **v24.23.0**).
  Node ≥ 24.15 is required — this repo runs TypeScript directly with
  `node --env-file-if-exists`, no build step.
- A modern Chromium or Firefox desktop browser with WebRTC + microphone.
- An OpenAI **project API key** with GPT-Live access and billing/credits.
  ChatGPT Plus alone is not sufficient; API usage is billed separately.

## Local setup (Pop!_OS)

```sh
sudo apt install -y nodejs npm git        # or use nvm; nvm is preferred
nvm install 24.15.0 && nvm use 24.15.0    # if using nvm
git clone git@github.com:meistro57/StageMind.git
cd StageMind
npm ci
cp .env.example .env
$EDITOR .env                              # paste OPENAI_API_KEY
npm run dev
```

Open **<http://localhost:3000>** or **<http://127.0.0.1:3000>** — both work,
and both matter: the server rejects any other `Host` header.

Press **Connect**, allow the microphone when the browser asks, and wait for the
status to read **Live**. Press **Disconnect** (or close the tab) when finished.
Closing the tab fires a `pagehide` beacon so the session is closed rather than
left billing.

### If something does not work

| Symptom | Cause | Fix |
| --- | --- | --- |
| `Set OPENAI_API_KEY in .env` (503) | key missing | set it, restart `npm run dev` |
| "Microphone permission was denied" | browser blocked it | site settings → microphone → allow |
| "Unsupported … missing RTCPeerConnection" | browser or insecure context | use Chrome/Firefox on localhost or https |
| `Unexpected host` (403) on a LAN bind, from the machine itself | a loopback `Host` was judged forgeable before v0.1.2 | fixed in v0.1.2; update if you are on 0.1.1 or older |
| `Unexpected origin` (403) | the page's origin did not match the `Host` it was served from — a tunnel, a proxied hostname, or a LAN IP on a loopback bind | open `http://localhost:3000` or `http://127.0.0.1:3000` directly. In v0.1.0 this also fired for a perfectly valid `localhost` client, even though the README above allowed it; fixed in v0.1.1 |
| Live returned 403/404 on session create | project lacks GPT-Live access | check the project's model access and billing |
| Audio plays but no transcript | transcript events not emitted in that mode | check the browser console log pane |

## Commands

```sh
npm run dev        # start the bench (no build step)
npm test           # offline tests; no network calls, no API spend
npm run typecheck  # tsc --noEmit
npm run check      # typecheck + tests
```

`npm test` runs the HTTP surface against an injected session creator and the
deck tool against an injected `fetch`. **No test can spend money.**

## Architecture

```
browser (client/app.js)
  │  getUserMedia -> RTCPeerConnection -> SDP offer
  │  POST /api/sessions { sdp }         (exact Origin required)
  ▼
local server (server/index.ts)          ← holds OPENAI_API_KEY
  │  POST https://api.openai.com/v1/live/sessions
  │    { session: {model, instructions, audio, delegation},
  │      transport: { type: "webrtc", sdp } }
  │  -> { session.id, transport.sdp (answer) }
  ▼
browser: setRemoteDescription(answer)
  │  audio tracks ⇄ OpenAI        data channel ("oai-events")
  ▼
session.started → speak → transcript deltas → session.close
```

The browser never sees the API key, and cannot ask the server to run arbitrary
commands — the only outbound call the server makes is session creation and
hang-up.

### Files

| Path | Purpose |
| --- | --- |
| `server/config.ts` | env parsing, loopback-only guard, range checks |
| `server/protocol.ts` | session config (client/responses delegation), event names, bounded commentary appends |
| `server/openai.ts` | `POST /live/sessions`, hang-up, response validation |
| `server/http.ts` | routing, Origin/Host checks, SDP validation, key redaction, the session reaper (413/400 split) |
| `server/tools.ts` | The single allowlisted `read_deck_state` tool (Phase 1 design, unchanged) |
| `client/index.html`, `client/app.js` | Voice bench UI, WebRTC, mic permission, transcript log |
| `server/stage.ts` | **Phase 2**: presentation state machine. Pure, no I/O |
| `server/events.ts` | SSE fan-out; the one place that decides notes are director-only |
| `server/auth.ts` | Director authorisation (loopback trusted, remote needs a token) |
| `server/stage-http.ts` | Phase 2 routes and deck loading |
| `client/stage.html`, `client/stage.js` | Fullscreen audience display |
| `client/director.html`, `client/director.js` | Private director console |
| `client/deck.json` | The deck (titles, bodies, speaker notes) |
| `tests/*.test.ts` | offline tests |

---

## Phase 2 — the stage is built

Two views, one truth. The **audience display** (`/stage`) is a public fullscreen
renderer with no controls. The **director console** (`/director`) is the only
client that sends commands, and it shows speaker notes. Both render the same
server-held state, pushed over one SSE stream (`/api/stage/events`).

### The state machine is the design

`server/stage.ts` holds `transition(state, deck, command)`, a pure function.
Every rule the stage claims is in that function and asserted in
`tests/stage.test.ts`:

| Rule | Behaviour |
| --- | --- |
| Slide bounds | `next` on the last slide and `previous` on the first are **refused with a reason**, not wrapped |
| Refusals | Return the *identical* state object and do **not** bump the revision |
| Emergency stop | Atomic: sets `stopped`, `blackout`, and `muted` in **one** revision |
| While stopped | Every other command is refused with `emergency stop is latched` |
| Clearing | Returns to a visible `slides` mode at the same index — a predictable state, not a restored one |
| Notes | `audienceView()` has no notes field; the SSE bus drops note events for non-directors |
| Determinism | Replaying a command script yields byte-identical state traces |

One command produces one revision. That is what makes the stage rehearsable and
testable without a browser, a key, or a network.

### Security posture

- **Loopback only by default.** `HOST` defaults to `127.0.0.1`.
- **Remote director control requires a token.** Set `HOST` to anything else and
the server demands `DIRECTOR_TOKEN` (≥16 chars, constant-time compared) and
**refuses to start** without it. An unset token degrades to refusal, never to
open access.
- **No public tunnel, no static directory.** The stage serves exactly the files
listed in `server/stage-http.ts`.
- **Speaker notes never reach the audience view or the audience stream** —
enforced in the bus, not by convention, and asserted over a real socket.

### Known limits, stated plainly

- **The director token is a bearer token over plain HTTP.** Safe on loopback or
a trusted LAN; it is not TLS. Do not put this on the open internet.
- **No reconnect state persistence.** A restarted server begins at slide 0. The
browser re-syncs on focus, but the *position* is not durable.
- **Presenter view on a second device is limited to pairing a phone.** Both
views work in two tabs or two machines on the LAN, and the director console now
has a **Pair a phone** panel that mints the one-time code. There is no full
presenter view with its own layout.
- **Director privilege is granted by loopback IP, and a local proxy defeats that.**
The director console is trusted because the connection comes from `127.0.0.1` or
`::1`. That is correct when the browser and the server share a machine. It is
*not* correct if a reverse proxy or TLS terminator runs on the same host: every
request it forwards arrives from loopback and is trusted as a director. In a
conference-room setup, put the proxy on a different host, or front the director
routes with a token, or accept that anything reaching the proxy is a director.
The audience routes are unaffected; the risk is speaker notes and remote control.
- **On `stage:lan`, the director token is the only authentication.** The host
check accepts `IP:port`, `single-label:port`, `*.local:port`, `*.lan:port` and
`*.home.arpa:port`. Anything else gets a 403. But on a LAN bind the expected
`Origin` is derived from the `Host` the request itself carried, so origin
matching there compares two values the same client supplied. A browser cannot
forge `Host`, so this is not browser-exploitable; it does mean that on a LAN
bind the origin check is not the authorisation, and the bearer token is. Treat
the token as the only thing between a LAN peer and the director routes.
`127.x` hosts are refused on a LAN bind, because a loopback Host can only
arrive from something rewriting the header.
- **Voice and stage do not share a session.** The Phase 1 bench and the Phase 2
stage run in the same process but the voice model cannot drive the stage.
Wiring `read_deck_state` to the real stage is the next step.

### Launch commands (Pop!_OS)

```sh
cd ~/StageMind
npm install                      # once

# Stage only (no key needed, nothing billable)
npm run stage                    # → http://127.0.0.1:3000/stage

# Stage on the LAN with a required director token
DIRECTOR_TOKEN=$(openssl rand -hex 24) npm run stage:lan

# Voice bench + stage together (needs a key; this is the billable one)
npm run dev

# Rehearse with no provider contact at all
npm test
```

### Ambient bed (optional)

The pre-show music is a local, gitignored pack dropped beside the narration
clips (`NARRATION_DIR`, default `narration/`):

```json
{ "file": "bed.wav", "volume": 0.18 }
```

`file` is manifest-relative; `volume` is the initial operator level, `0..1`
(clamped). There is no duck setting in the manifest — the client applies a fixed
0.25x (about -12 dB) duck whenever a narration clip is speaking, which sits the
bed below Grommet's measured evidence: the mix proof showed the bed already
dropping 8.46 dB under speech on an 8:1 sidechain. The extra margin is
deliberate, because a louder bed is a worse failure than a quiet one.

Start as usual, then in the director remote press **Music** and set the volume.
If `music.json` is absent the music controls are simply disabled and the deck
and narration run normally — no error, and no missing-file noise on the
projector. Use the bed file as delivered: it was mixed against the narration
pack, and resampling it (it stops at 12 kHz) would break that mix.

Open `/stage` on the projector and `/director` on the laptop driving it.

### Projector and handheld devices (no key required)

The stage is a plain web page with no provider dependency, so it works before you
ever add a key. Two supported layouts.

**One machine (simplest, most reliable).** Start `npm run stage`, then open
`/stage` on the laptop, drag the browser window onto the projector, and press
`F11` for fullscreen. Drive it with the keyboard, or from a phone using the built-in remote (see Phase 3). Nothing crosses
the network, so nothing can be blocked.

**A second screen on the LAN.** No phone or tablet can reach `127.0.0.1` on
machine, so the server must listen on the LAN, and a LAN bind *requires* a token:

```sh
cd ~/StageMind
openssl rand -hex 24                  # note the value
DIRECTOR_TOKEN=<that value> npm run stage:lan
hostname -I | awk '{print $1}'        # the laptop's LAN address, e.g. 192.168.1.42
```

On the **tablet or phone**: `http://192.168.1.42:3000/stage` — audience view, no token,
no notes. Add to Home Screen to drop the browser chrome. That is the AUDIENCE
view. To DRIVE the show from a phone, pair it and use `/remote`; see Phase 3.

On the **laptop**: `http://127.0.0.1:3000/director` — loopback is trusted, so the
director needs no token there. If you instead open the director *from another
machine*, append `?token=<the value>`.

Caveats that will otherwise waste an evening:

- Mobile browsers may refuse some APIs on a plain-HTTP origin they consider
  insecure. The stage page and the remote are static HTML/JS and need no camera or
  microphone, so they render fine; if a future feature needs those, it needs HTTPS.
- PWA installation (Add to Home screen) requires a secure context: HTTPS, or
  `localhost`. Over plain HTTP on a LAN IP, Chrome still runs `/remote` as an
  ordinary web page. Installation is an enhancement, never a requirement.
- The iPad and laptop must be on the same subnet. Guest Wi-Fi often isolates
  clients and will silently fail to connect.
- Anyone on that LAN who can reach port 3000 gets the audience view. That is
  intended. `/director` also serves its HTML shell to them, because the page is a
  static file with no notes in it; everything that matters is behind the token —
  `/api/stage/notes` and `/api/stage/command` both return **401** without it. So a
  stranger sees an empty console that cannot do anything, not your speaker notes.
  If you would rather not even show the shell, put the server behind a proxy.
- `Unexpected origin` on a command means the request did not come from a page the
  server is willing to trust. Use `localhost`/`127.0.0.1` on the laptop, or the
  LAN address you actually bound.

### The deck tool (Phase 1 design, still the plan)

`server/tools.ts` defines exactly one tool, `read_deck_state`, and the design
deliberately excludes everything else:

- **One tool, named allowlist.** Any other name is rejected *before* any I/O.
- **Closed argument schema** (`include: "position" | "position_and_note"`),
  `additionalProperties: false` — no free-text argument can be used as a
  prompt-injection or path channel.
- **Loopback-only data source**, 2.5 s timeout so a hung bridge cannot stall
  the voice session.
- **Speaker notes withheld** unless explicitly requested.

Still to do before the voice model can drive the stage:

1. Front `read_deck_state` from the real stage state (not a mock bridge).
2. Session continuity: persist position across reconnects.
3. **Still out of scope by design:** agent dispatch, exposing private memory to
   an audience, and any public tunnel.

---

## Phase 3 — the Pocket Remote (Android)

The phone is a **director**, not a companion app. It renders the same server-held
state as the desktop console, sends the same commands through the same transition
table, and gets nothing else. No microphone, no camera, no notes.

### Why pairing instead of a password

A director token pasted into a phone browser ends up in history and in the
autocomplete store. Instead:

1. On the desktop console, press **Pair a phone** (POST `/api/remote/pair-code`).
   The server returns a short code and an expiry; the code is a one-time,
   attempt-limited credential.
2. On the phone, open `http://<host>:<port>/remote` and type the code
   (POST `/api/remote/pair`). The phone receives a scoped session cookie and
   the code is destroyed.
3. The session lives 12 h and can be revoked on the spot
   (`DELETE /api/remote/sessions`, or restarting the server).

The pairing code is 8 characters from a 31-symbol alphabet with `0/O/1/I/L`
removed, so it can be read off a laptop screen and thumb-typed without ambiguity.

### Connecting an Android phone

On the laptop running StageMind:

```bash
# The stage must be LAN-bound for a phone to reach it.
npm run stage:lan        # or: PORT=3000 HOST=0.0.0.0 node server/index.ts
```

Find the laptop's LAN address (on Pop!_OS: `hostname -I`), then on the Android
device:

1. Open Chrome and navigate to `http://<LAN-IP>:3000/remote`
   (for example `http://10.0.0.40:3000/remote`). Use the IP if mDNS
   (`stagemind.local`) does not resolve on your phone - Android's mDNS support
   is inconsistent.
2. Enter the pairing code shown on the director console.
3. Use the menu -> **Add to Home screen** to install it as a standalone PWA.
4. The phone now shows 15 controls: Welcome, Present, Discuss, Explore, Private,
   Previous, Continue, Eli takeover, Demo, Next, Mute, Pause, Break, Blackout, STOP.

Other devices follow from the same web app: an iPad through Safari, or a second
browser window on the laptop. The layout is responsive and works in portrait and
landscape. Android is the primary target and the one this is written around.
No third-party controller software (Elgato/Stream Deck Mobile or similar) is
required or supported.

### Security properties (asserted in `tests/remote.test.ts`)

| Property | How |
| --- | --- |
| A stranger cannot mint a code | `/api/remote/pair-code` requires director auth |
| Codes are single-use | destroyed on first successful redeem |
| Codes expire | 120 s TTL; expired codes grant nothing |
| Brute force burns the code | 10 failed attempts destroys every live code |
| Token is not script-readable | `HttpOnly` cookie |
| Cross-site pages cannot act | `SameSite=Strict` + origin check |
| A stale screen cannot jump the deck | commands carry `expectedRevision`; a stale command gets **409** with fresh state |
| STOP is never refused for being stale | safety commands bypass the revision check |
| Revocation is immediate | sessions are server-side; `DELETE` locks the phone out at once |

**Transport.** The remote speaks plain HTTP over the LAN unless the server is
placed behind TLS. That is a real limitation, not a hidden one: on a trusted home
network it is acceptable, and the pairing response says so explicitly. On venue
Wi-Fi, terminate TLS in front of the server (a reverse proxy) or do not pair.

### Known limitations

- The pairing code is typed by a human, so it is rate-limited but not
  challenge-response.
- Sessions live in process memory: a restart un-pairs every phone. This is
  deliberate - a restart is not a reason to trust a device.
- Discuss, Explore, Private, Eli takeover, Demo, Pause and Break are UI-present
  but **not wired to stage actions yet**; the client labels them `NOT_WIRED`
  rather than pretending they do something.
- **The phone path has been verified in tests, not yet on a physical phone.**
  Mark's own Android hardware test is pending. Everything below the web layer
  is covered by the 90-test suite; the remaining unknown is real-device browser
  behaviour (mDNS resolution, PWA install prompt, screen wake).

## Session limit: enforced, not advertised

`MAX_SESSION_SECONDS` (default 120) is a **server-side deadline**. When a session
is created, the server arms a timer; when it fires, the server calls the hangup
endpoint itself. The browser does not have to be alive, networked, or honest.

What this does and does not guarantee:

| Claim | Status |
| --- | --- |
| The server hangs up at the deadline | **Tested offline** (`tests/http.test.ts`) |
| The reaper survives a failed client close | **Tested**: a failed hangup returns 502 and leaves the deadline armed, so billing is still bounded |
| Live sessions are hung up on SIGTERM/SIGINT | **Tested offline**; the in-memory registry dies with the process, so a `kill -9` still orphans a session |
| A hung-up session stops billing | **Not verified.** No live key has been used. `hangup` returns 200 against the documented surface; whether that ends provider billing is unproven until a real session is opened |

There is **no claimed hard billing cap**. The reaper bounds how long *our*
process will hold a session open; it cannot promise what the provider bills
after a network partition. That sentence is here instead of in a footnote.

Optional standby: set `IDLE_TIMEOUT_SECONDS` (5–60) and the session is created
with `session.idle_timeout_s`. The provider then returns to standby — billed at
a lower rate than active time — after that many seconds without an input or
output transcript. Verified against the live guide on 2026-12-05; omit the
variable and inference stays active until the session ends.

## Changelog

- **0.1.4 (2026-12-05)** — Pre-show beta: the room gets an ambience. An
  operator-independent looping ambient bed (Grommet's score, `music/` pack) plays
  quietly under the deck at the manifest's volume, ducks 8 dB while a narration
  clip speaks, and recovers when the clip ends. It shares v0.1.3's audio gate
  exactly: no sound before the operator's unlock gesture, and STOP, mute and
  blackout silence both streams in the same render. An absent or invalid pack
  disables the music controls and leaves narration and the deck working. Slide 1
  gains a looping StageMind title glow with a slow cyan/violet light wave, built
  from CSS transforms only, with a `prefers-reduced-motion` static fallback, so a
  projector sees no default browser styling. The director remote gains music
  play/stop/volume next to the existing fifteen controls; pairing is unchanged.
- **0.1.3 (2026-12-05)** — Scripted narration rehearsal. Per-slide audio clips
  from a local, gitignored pack (`NARRATION_DIR`, default `narration/`), played
  on the audience laptop only. Director panel with Enable/Play/Pause/Stop audio;
  Play starts the current slide's clip, Pause resumes it, and a slide change
  cancels the old clip before the next one starts, so audio never overlaps. STOP, mute and blackout silence immediately and refuse a Play
  command (409); nothing auto-resumes and nothing auto-advances. Manifests are
  treated as untrusted: allowlisted audio extensions only, no absolute paths,
  URLs or traversal, and the browser asks for a slide index rather than a
  filename. **No voice audio is included in this repository:** the eight Eli
  clips rendered for the rehearsal are local only and gitignored, because
  publication was never authorised.
- **0.1.2 (2026-12-05)** — Fixed `Unexpected host` (403) on a LAN bind for the
  operator's own desktop. `npm run stage:lan` serves a phone correctly, but
  `http://127.0.0.1:3000/director` and `/stage` were refused, because any
  loopback `Host` on a LAN bind was assumed to be forged. A loopback `Host` is
  now accepted exactly when the socket peer is genuinely loopback
  (`req.socket.remoteAddress`); a remote peer forging one is still refused, and
  the same fix closes a pre-existing hole where a remote peer sending
  `Host: localhost` slipped through the single-label LAN name check. Added the
  missing **Pair a phone** panel to the director console (the README documented
  pressing it, but it did not exist), themed the remote's default-white `Pair`
  button, and made the director layout single-column on a phone.
- **0.1.1 (2026-12-05)** — Fixed `Unexpected origin` (403) on a valid client.
  The expected origin was taken from `settings.origin`, which hardcodes
  `127.0.0.1:port`, so a browser opened at `http://localhost:3000` was refused
  on every POST even though this README lists that URL as correct. The expected
  origin is now derived from the already-validated `Host` header, so both local
  forms work. This also closed a mismatch the old code allowed: `Host:
  localhost` with `Origin: http://127.0.0.1` used to be accepted. Reported by
  Mark against v0.1.0.
- **0.1.0** — First tester build: phase 1 voice bench, audience stage, Android
  remote, version and issue link in the director header.

## Updates: what the phone can do, and what it deliberately cannot

Mark asked for phone-accessible **Check for updates / Install & restart**.
That is a request to run code as the server's user and then restart it, which
makes the button the least interesting part of the feature. The whole design is
in `docs/update-manager-design.md`; this is the operator-facing summary.

### The phone can see. The laptop installs.

The stage listens on plain HTTP. On a LAN, any device can read and replay
whatever the phone sends, so there is no honest way for the server to tell
Mark pressing Install from someone else pressing it a second later. A token
over that transport would be worse than no feature, because it would look safe.

So:

| Action | Phone (paired) | Laptop (loopback) |
| --- | --- | --- |
| See that an update exists | yes | yes |
| Follow install progress | yes | yes |
| Start an install | **no** | yes, with a typed confirmation |

The API says so in its own payload (`remoteInstall: false`, with a reason), so a
client cannot be written that assumes otherwise without noticing.

### What the updater will not do

- It will not run `sudo`, and it holds no privilege the server user does not.
- It will not run a shell string. Every command comes from a fixed table and is
  passed as an argv array.
- It will not fetch anything but `https://github.com/meistro57/StageMind.git`,
  and only `main` or a `vX.Y.Z` tag. Lookalike hosts and `-`-prefixed refs are
  rejected before git is invoked.
- It will not update while the stage is presenting, while the tree has local
  edits, or while another update is running.
- It will not restart the service unless `STAGEMIND_RESTART_CMD` names a script
  you provided. Without it, a tested candidate is left staged and reported as
  not activated rather than escalated.

### Setup, if you want it

```sh
./scripts/install-updater.sh   # creates app/, releases/, queue/ and a timer
```

The layout is `current -> releases/<sha>`, so a bad release is one symlink away
from being undone. `.env`, `narration/` and the music pack live outside every
release directory and are never copied or overwritten by an update.

### The cost you should know before pressing it

Restarting the server drops every paired phone, because pairing state is
in-process by design. After an update, pair the phone again. The panel says so
when it finishes.

### Not claimed

No update has been executed end to end against a live release. The swap,
restart and rollback paths are unit-tested; the real integration is the first
time you run it. The pre-activation probe start described in the design doc is
not implemented, and signed commits are not verified.

## Limitations, stated plainly

- **Never live-verified.** No real GPT-Live session has been opened from this
  repo. Treat "it connects" as unproven until you run it with your own key.
- **The reaper is a process-local timer.** It cannot survive `SIGKILL` or a
  crash. A restart drains armed sessions first; a hard kill cannot.
- **Single user, no auth.** It trusts anything on loopback. Do not expose it.
- **Updates cannot be authorized remotely.** The phone can only see availability;
  installs happen at the laptop. See "Updates", above.
- **No reconnect logic.** A dropped session stays dropped — reconnecting costs
  another initialization charge.
- **`gpt-live-1.1` access is project-specific.** A 404/403 on session creation
  is an entitlement problem, not a code problem.
- **Transcript rendering is best-effort**; it depends on delta events the
  server forwards verbatim.

## Voice: `halo` is native; Eli's voice is not available here

**Verified 2026-12-05** against the live guide's voice table
(<https://developers.openai.com/api/docs/guides/live-conversations>):

- GPT-Live exposes a **closed set of built-in voices**. `audio.output.voice`
  takes one of those API names; the default is `marin`.
- **`halo` is real**: English, British, feminine, natural. It is the Phase 1
  default, chosen because it is natively supported — no extra pipeline, no
  added latency, no barge-in penalty.
- **`vale` does not exist** in that voice table. ChatGPT app voices are not
  necessarily API voices, and Vale is one of the ones that is not. It is not
  silently substituted; it is simply absent.
- **Eli's actual voice is Chatterbox Turbo**, a local zero-shot clone — not a
  hosted voice. GPT-Live has no custom/cloned-voice mechanism for it. Eli's
  voice therefore **cannot** be used in this bench, and the built-in voice is a
  deliberate, labelled substitution rather than an accidental one.

`OPENAI_LIVE_VOICE` selects the built-in voice (default `halo`). Changing it
requires a **new session** — the voice is fixed at session creation.

**The route to Eli's voice** is a separate streaming TTS leg on the output
path, not a GPT-Live setting. That is deliberately **not** built in Phase 1:
it adds round-trip latency and makes interrupting the agent harder, which is
the opposite of the low-latency native prototype Mark asked for. No voice
reference audio and no private voice configuration is published here.

## Scripted narration (rehearsal)

Per-slide narration clips, played **on the audience laptop only** — not on the
director console and not through GPT-Live. This is pre-recorded audio attached
to slides, not a conversation.

### What it does

- The director console gets a narration panel with **Enable / Play / Pause /
  Stop audio**.
- **Play starts the current slide's clip.** Narration is operator-driven: moving
  to a slide does not by itself make the room hear anything. Once a clip is
  playing, Previous/Next/Continue cancel it before the next slide's clip would
  start, so two clips never overlap.
- **Pause resumes where it left off.** Pressing Play after a Pause continues the
  clip mid-sentence; it does not restart it. **Stop audio** abandons the clip and
  rewinds, so the next Play starts that slide from the beginning.
- **STOP, mute and blackout silence audio immediately** and refuse a Play
  command while they are in force (HTTP 409). Unmuting or clearing does not
  resume playback — the operator presses Play again deliberately.
- Narration never advances the deck. There is no automatic advance.
- If no clips are installed, the panel says so and **every slide still works**.

### Installing a local audio pack

Private voice clips are not published in this repository. Install them on the
machine that runs the server:

```bash
mkdir -p narration/pack
cp /path/to/your/clips/*.wav narration/pack/
$EDITOR narration/narration.json
```

`narration/narration.json` maps a slide index to a file **inside**
`narration/`:

```json
{
  "slides": {
    "0": { "file": "pack/s0.wav", "label": "Opening" },
    "3": { "file": "pack/s3.wav" }
  }
}
```

Set `NARRATION_DIR` to install the pack somewhere else; the default is
`narration/` beside the app.

### What is enforced

A manifest is a file that names other files, so the server treats it as
untrusted input (`tests/narration.test.ts`):

- Only `.wav .mp3 .m4a .ogg .opus` are served. Anything else is refused.
- Absolute paths, URLs, `file:` and `data:` schemes, and any `..` traversal are
  refused — including a sibling directory that merely shares a name prefix.
- The browser never sends a filename. It asks for `/api/stage/narration/<n>.audio`
  and the server resolves the manifest entry itself.
- Reading the clip map requires director authentication; a remote peer gets 401.

### The actual clips: rendered locally, not published

Eight clips in Eli's cloned voice exist and play through this feature. They were
rendered **locally** by Grommet with Chatterbox — no provider calls, no spend,
nothing sent off-machine — from a single 8.56 s reference clip.

They are **not in this repository, and will not be.** This is Eli's cloned
voice; Mark authorised the rehearsal, not publication. The pack lives in
`narration/`, which is gitignored. `git ls-files` shows no `.wav` and nothing
under `narration/`.

Install them where the server runs:

```bash
mkdir -p narration/pack
cp <delivery>/audio/s*.wav narration/pack/
# then write narration/narration.json as shown above, indexing s1..s8 to slides 0..7
```

The eight slides map to `s1..s8` in deck order, i.e. `"0"` → `s1_stagemind.wav`
(`s1` is slide 0, not slide 1). Verified against the local pack, not from this
repository: all 8 files,
24000 Hz mono 16-bit, 103.76 s total, sha256 matching the delivery manifest, and
all 8 serve through `/api/stage/narration/<n>.audio` with the expected byte
counts.

That last verification was done on the bench against the installed pack, so it
**cannot be re-checked from this repository** — the clips are deliberately
absent. Anyone holding the pack should confirm it themselves; the numbers above
are a claim about one specific local install, not a property of the code.

**Caveats carried over from the recording, not discovered by this code:**

- "StageMind" is spoken as two words ("Stage Mind") in s1.
- Chunk joins use 220 ms silence, so breath rhythm is slightly regular.
- The clone comes from one 8.56 s reference, so emotional range is narrow.
- **Hashes are not stable across re-renders** — Chatterbox sampling is
  stochastic. Verify by duration, level and transcript rather than hash after
  any re-render.
- The deck's `notes` field is untouched. Narration is separate scripted text,
  never spoken from speaker notes.

A scripted rehearsal recording is not a live voice conversation: it proves
nothing about live speech recognition or AI slide control.

## Brand asset

The canonical StageMind logo is `docs/assets/stagemind-logo.png`, served by the
bench at `/logo.png` and shown in the UI header and the page icon.

It is the **approved original artwork**, retrieved from Google Drive and verified
by checksum — not regenerated, redrawn, or substituted:

| | |
| --- | --- |
| SHA-256 | `d2d1e31f1ef1a162c700fc96406c754166049a0fc503fcec7bce5ea3fb3fc4da` |
| Dimensions | 1254 × 1254, 8-bit RGB PNG, 1,400,158 bytes |
| Source | Drive file `1ABDCaDw2sJaOL2U86YxyYE5lZtM-_pYk` |
| Design brief | Drive file `1V2PjRjDtE3NT64q2_pAa00sl_y2V4-1A` (design guidance, not a feature list) |

The checksum is asserted by a test (`tests/http.test.ts`), so the bytes served
by the server cannot drift from the approved file without the suite failing.
The server exposes exactly one binary path, `/logo.png`; there is no static
directory serving.

## Next steps

1. Run it once with a real key and confirm `session.started`, audio both ways,
   and a clean `session.close` (this is the outstanding verification).
2. Wire `read_deck_state` behind client delegation and test with the mock
   bridge replaced by a real deck.
3. Add session continuity and a "pause billing" indicator.
4. Only then consider audience-facing features.

## License

MIT.
