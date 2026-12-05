# Controller decision — superseded and current

This file exists so a change of direction is recorded rather than silently
rewritten. Design documents are history; they are not edited to look like they
always agreed with today's decision.

## Current decision (2026-12-05)

The **StageMind Pocket Remote**, a first-party authenticated web app served by
StageMind at `/remote`, is the **primary handheld controller**. Android is the
primary target.

- No third-party controller software is required, supported, or documented as a
  dependency. Elgato Stream Deck Mobile and comparable apps are **out of scope**
  for the MVP.
- The desktop director console at `/director` remains supported as a **fallback**
  and is the client used to mint pairing codes.
- Other devices (iPad via Safari, a second laptop browser window) work because
  the remote is an ordinary web app. They are a consequence, not a design goal.
- Future hardware controller integrations (physical Stream Deck, MIDI, etc.) are
  **out of scope** for the MVP and are not implied by anything in the README.

## Superseded assumptions

Earlier planning treated the iPad, or Elgato Stream Deck Mobile, as the likely
handheld route. That is no longer the assumption. The README previously
described the iPad as "the second screen" and mentioned driving the stage with a
Stream Deck; both phrasings have been removed because they read as requirements.

Nothing about the underlying protocol changed with this decision. The remote and
the desktop console send the **same commands** through the **same transition
table** in `server/stage.ts`. Choosing a controller selects a transport, not a
capability set.

## What this decision does NOT claim

- It does not claim the phone path is proven end to end. It is verified in
  `tests/remote.test.ts` (19 tests) but **not yet on physical Android hardware**.
  Mark's own phone test is pending.
- It does not claim PWA installation works over plain-HTTP LAN. A secure context
  (HTTPS, or `localhost`) is required for installation; the plain web page works
  without it.
