# StageMind roadmap

Current baseline is v0.1.8 on `main`. The [README](README.md) covers setup and operation.

## Available on main

- **Local rehearsal.** Audience stage, Director, sample deck, speaker notes, manual navigation, scripted narration, looping music with ducking, and latched STOP.
- **Pocket Remote.** Browser pairing over a trusted LAN or laptop hotspot. Discuss, Explore, Break and Private modes, music playback and volume feedback. Android shell source and a debug APK build workflow are also available. [Modes](https://github.com/meistro57/StageMind/pull/13) · [Hotspot](https://github.com/meistro57/StageMind/pull/18) · [Volume](https://github.com/meistro57/StageMind/pull/19) · [Android](android/README.md)
- **Ambient music.** A reproducible generator creates the optional stereo bed on the operator's machine. [Music generator](tools/make-bed.py)
- **Experimental voice bench.** An owner-run laptop test verified a live connection, microphone and playback, bidirectional transcripts, and disconnect. Private mode can read the active plan and optionally retrieve read-only project memory. [Verification note](docs/LIVE-VOICE-VERIFICATION.md)
- **Production and visual foundations.** The manifest loader validates scenes, cues and asset references. The visual schema, SVG renderer and canvas state are in place. [Manifest preflight](https://github.com/meistro57/StageMind/pull/14) · [Visual schema](https://github.com/meistro57/StageMind/pull/15) · [Canvas state](https://github.com/meistro57/StageMind/pull/20)

## In review

| Work | Scope |
| --- | --- |
| [Conversation checkpoint core](https://github.com/meistro57/StageMind/pull/22) | Provider-independent checkpoint, bounded context assembly and opt-in local storage. Live session save and restore are a separate integration milestone. |
| [Silent audio unlock](https://github.com/meistro57/StageMind/pull/23) | Arm the stage browser without playing the opening narration or starting queued music. |
| [Test harness fixes](https://github.com/meistro57/StageMind/pull/24) | Bound updater lock tests and remove their recursive suite invocation. [LAN test portability](https://github.com/meistro57/StageMind/pull/26) is tracked separately. |

## Planned milestones

| Milestone | Work and acceptance |
| --- | --- |
| **Projector-ready rehearsal** | Put audio setup and status in Director, verify browser activation on the audience display, and offer a kiosk launch path. Finish and rehearse the remaining remote controls, including Eli takeover, Demo and Pause. Confirm unpair revokes the device's existing event stream. Check the full flow on a laptop, projector or TV, and Android phone. [Audience display](https://github.com/meistro57/StageMind/issues/27) · [Remote controls](https://github.com/meistro57/StageMind/issues/7) · [Remote revocation](https://github.com/meistro57/StageMind/issues/29) |
| **Production cartridges** | Let Director import, preflight, preview, select and activate a local folder or portable `.stagemind` archive. Bundle a versioned manifest, slides and stable scene IDs, per-slide narration, swappable music, an AI briefing such as `agent.md`, private presenter notes, cues and remote layout. Keep media and notes scoped to the active production. Verify that switching productions updates the stage and paired remote. [Production packages](https://github.com/meistro57/StageMind/issues/5) |
| **Rehearsal workflow** | Add rehearsal mode with live rehearsal notes and a **Reassemble** action to build an updated cartridge from approved edits. Verify that rehearsal can run offline and that the director sees what changed before activating it. |
| **Conversation continuity** | Connect checkpoint save and restore to live sessions. Resume a long presentation across provider session limits or reconnects, with bounded context, the current live cue and retained decisions. Verify scoped opt-in retention, deliberate clearing and that resuming never replays stage commands. [Context Manager](https://github.com/meistro57/StageMind/issues/21) |
| **Live cues and visuals** | Render validated visual documents on the audience canvas and synchronise reveals with named cues. Give the director, paired phone and explicitly enabled AI access to permitted cues through the same stage controls. Exercise live conversation and audience Q&A with manual takeover and STOP on physical hardware. [Visual engine](https://github.com/meistro57/StageMind/issues/6) · [Production tools](https://github.com/meistro57/StageMind/issues/5) |
| **Meeting notes and attendee follow-ups** | Keep opt-in meeting notes in a dedicated collection for the event. Use approved notes to create personalised attendee summaries or printouts when requested. Keep private presenter notes outside attendee output. |
| **Production recording and export** | Explore recording and exporting a complete show after the core rehearsal and production workflow are verified. [Recording proposal](https://github.com/meistro57/StageMind/issues/4) |

## Verification

| Evidence | Result and scope |
| --- | --- |
| [Ambient music merge](https://github.com/meistro57/StageMind/pull/28) | Reports 443 tests, 438 passed, 0 failed and 5 skipped, with a clean typecheck. This is the result reported for that change. See the open [lock](https://github.com/meistro57/StageMind/pull/24) and [LAN](https://github.com/meistro57/StageMind/pull/26) harness issues for runs on other setups. |
| [Android build on main](https://github.com/meistro57/StageMind/actions/runs/48707849398) | Debug APK workflow passed. Full hardware rehearsal of the native app remains open. |
| [Live voice hardware test](docs/LIVE-VOICE-VERIFICATION.md) | Basic voice and transcripts were exercised on an owner laptop. AI-driven slide control, provider billing at the session deadline and cross-session conversation recovery still need end-to-end verification. |
