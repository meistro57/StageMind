# Director quickstart — task-based workspaces

The Director console keeps one authoritative show state and one set of control
IDs. Navigation switches workspaces in the already-loaded page; it does not
reload, restart a session, clear a draft or send a show/provider/audio command.

Screenshots below were captured from the shipped Director in headless Chromium
against the offline test fixture, via `scripts/director-browser-check.ts`.

## 1. Setup

Open <http://127.0.0.1:3000/director>. The default landing workspace is **Show**.
The compact header shows the provider state as one of four distinct labels:
**Provider not configured**, **Provider unchecked**, **Metadata verified** or
**Live connected** (plus **Live connecting** while a typed session is starting).
Click that label to jump straight to **Setup** → Provider settings.

The first-run checklist on **Show** links directly to each prerequisite:

- Configure/test API key (optional for offline rehearsal).
- Load or use the default production.
- Prepare audience audio by clicking once in the audience `/stage` document.
- Connect the typed conversation only when deliberately needed.

In **Setup**:

1. **Provider / API settings** — test the current key or a session-only
   replacement. Testing reads model metadata only; it never opens a microphone,
   creates a live session or starts generation.
2. **Audience audio** — reports what the audience document observed
   (`locked` / `armed` / `playing` / `blocked`). A click in Director cannot grant
   playback to the stage.
3. **Audience seat** — admit the laptop plugged into the PA.
4. **Pair a phone** — mint a one-time code for the Pocket Remote.

![Director Setup workspace](assets/director-ux/02-setup.png)

## 2. Productions

Open **Productions** to select, preflight and activate a validated production.
Activation replaces the deck, stable scene ids, visual and remote layout; STOP
must be cleared first. Use the same workspace for `.stagemind` cartridge
preview/import/export. Install never activates the show.

![Director Productions workspace](assets/director-ux/03-productions.png)

## 3. Conversation

Open **Conversation** for the production typed GPT-Live canvas:

- Persistent composer at the bottom of the chat; unsent text, chat history,
  connection state, session generation and output owner survive resizing,
  expanding and workspace switches.
- **Allow AI show actions** is directly in this workspace (typed, allowlisted;
  STOP still wins) and controls drawing tool calls.
- Visible Connect/Disconnect/End session/Interrupt controls and explicit speech
  output owner (Off / Director browser / Audience stage).
- Adjacent live canvas pending preview, exact-revision approval, reject, undo,
  clear and export, plus visual memory, continuity and continuous-voice controls.
- **Live sketch mode** (opt-in inside Direct authoring): Start live sketch,
  Pause, Resume, drawing speed (0.5×/1×/2×/4×), Finish instantly and Exit live
  sketch. Committed Direct patches then animate on the audience stage while
  Preview remains the default. STOP, blackout/Private and production/mode
  changes cancel animation and never auto-restart it on clear.
- Approval never starts playback. Pending edits stay director-only until approved.

### Canvas workspace

- The entire drawing auto-scales to fit the available canvas in both dimensions
  while preserving its aspect ratio. Fit mode never requires horizontal or
  vertical scrolling.
- Drag the vertical divider between the conversation and canvas panels to
  resize them; the divider is also a focusable separator with arrow-key, Home
  and End adjustments. Both panels and the composer stay usable.
- **Expand canvas** enlarges the canvas workspace while keeping the conversation
  composer, history and draft on screen. **Fit** resets to whole-drawing fit,
  **Zoom In** / **Zoom Out** scale for inspection, and **Restore** returns to the
  fitted conversation layout. Escape also restores.
- Visual-memory thumbnails scale into their card boxes while preserving aspect
  ratio. The existing renderer produces the SVG; canonical drawing coordinates
  and the audience projection are unchanged.
- Pending and approved drawings remain separate: only exact approval publishes.

![Director Conversation workspace](assets/director-ux/04-conversation.png)

![Large drawing fitted in the canvas workspace](assets/director-ux/07-canvas-fit.png)

![Expanded canvas workspace with composer and history visible](assets/director-ux/08-canvas-expanded.png)

The separate experimental microphone voice bench is linked at
`/` and is **not** integrated live microphone support in this workspace.

## 4. Show

**Show** is the default landing workspace: current slide preview and body,
speaker notes, show modes, narration, ambient score and an audience-stage link.
The persistent show-control strip stays visible in every workspace and carries
current production/scene, connection status, Previous/Next, Blackout, Mute,
a prominent **Emergency stop** and deliberate **Clear stop**.

Keyboard shortcuts remain active: `→` next, `←` previous, `B` blank, `K`
blackout, `M` mute, `S` emergency stop. Navigation buttons also support arrow
keys, Home/End and visible focus outlines.

![Director Show workspace](assets/director-ux/01-show.png)

## 5. Rehearsal Studio

Open **Rehearsal Studio** to start a production/revision draft, add private
notes and corrections, upload replacement narration audio, capture the approved
live canvas, review the accepted-only diff and **Reassemble** into a new staged
revision with backup. Reassemble never activates the show, moves a slide or
clears STOP.

![Director Rehearsal Studio workspace](assets/director-ux/05-rehearsal.png)

## Responsive and deep-link behavior

Workspace URLs are safe hash links such as `/director#setup` or
`/director#conversation` (panel ids such as `/director#provider` also open their
owning workspace). No credential ever enters a URL. At 1366×768, 1024×768 and
760×720 the navigation collapses to a compact wrapping bar and essential
controls remain on screen without horizontal scrolling.

![Director narrow viewport](assets/director-ux/06-narrow.png)

## Offline browser verification

The shipped Chromium audit covers all six workspaces, unique ids, persistent
STOP/mute/blackout in every workspace, draft persistence, keyboard/deep links,
no automatic provider/audio calls, narrow layouts, canvas auto-fit/zoom/divider/
expanded workspace with dense and tall drawings, scaled visual-memory
thumbnails, and the existing setup, production, conversation, rehearsal, cutoff
and private-content flows:

```sh
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/director-browser-check.ts
```

It writes evidence under `.stagemind/mission-010/` (gitignored runtime
evidence). `npm run check` covers the offline typecheck and regression suite.
Mark's physical laptop/laptop-display rehearsal remains the owner-run check.
