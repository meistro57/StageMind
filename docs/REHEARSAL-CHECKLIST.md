# Rehearsal checklist

Offline evidence is separate from physical hardware and live-provider evidence.
Do not mark a live step verified until it has actually been run.

## Offline

```sh
STAGEMIND_TEST_LAN_IP=<your-lan-ip> npm run check
```

Confirm typecheck is clean and the suite reports the expected pass/skip counts.
The tests cover the reducer, remote revocation, continuity/rollover policy,
production preflight/runtime, dynamic layout, visual validation/rendering,
audio reporting, Director workspace navigation and the kiosk argument guard.

The real-browser Director audit covers all six task-based workspaces, persistent
show controls, draft/session persistence, deep links, narrow viewports and the
setup/production/conversation/rehearsal flows using mocked or offline services
only:

```sh
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/director-browser-check.ts
```

Confirm all scenarios pass, evidence is written under `.stagemind/mission-010/`,
and no paid provider call was made. The audit includes an 80-element dense
drawing and a portrait drawing at 1366×768, 1024×768 and 760×720: whole-drawing
auto-fit without scrolling, Zoom In/Out/Fit/Restore, draggable and keyboard
divider resize, expanded workspace with composer/history/draft/session preserved,
scaled visual-memory thumbnails, Conversation `Allow AI show actions`, and
pending-versus-approved isolation. Repeat the quickstart on the physical laptop:
Show is the default landing workspace, navigation never reloads, STOP/mute/
blackout stay visible in every workspace, the canvas fits without scrolling,
and unsent conversation text survives resizing, expanding and workspace
switches. See [Director quickstart](DIRECTOR-QUICKSTART.md).

## Physical laptop + TV/projector

1. Copy the example productions:
   `cp -R examples/productions/showcase examples/productions/workshop ~/.stagemind/productions/`
2. Start the stage on loopback: `npm run stage`.
3. Open `/director` and `/stage` on the laptop and move the stage window to the
   TV/projector.
4. In the audience document, click once on the pre-show audio prompt. Confirm the
   director's **Setup** workspace **Audience audio** panel changes from locked to
   armed/playing.
5. Optional kiosk: `scripts/stage-kiosk.sh --window-position 1920,0`. Exit with
   Alt+F4. Normal browser mode must still work.
6. In the director, preflight and activate `showcase`. Confirm the stage scene,
   canvas visual and remote cue list change together.
7. Activate `workshop`, then return to `showcase`. Confirm the remote layout
   changes and no stale cue is applied.
8. Use every production cue: Data, Network, Timeline, Reveal, Clear visual,
   Discuss, Demo, Q&A.
9. Press STOP. Confirm blackout + silence, all controls refused except clear, and
   that no production cue or AI action can override it.
10. Clear STOP. Confirm the stage returns to a visible slide at the same index
    and audio does not restart by itself.

## Provider credential preflight (before live voice)

1. Open the **Setup** workspace **Provider / API settings** panel on the laptop. Confirm it
   reports configured or not configured, the effective credential source and
   "live readiness: unverified"; this panel must not contact the provider on load.
2. Press **Test current key**. Confirm a metadata-only result appears with time,
   latency, authentication and model visibility. Confirm no live session, SDP or
   microphone activity occurred.
3. Paste a deliberately invalid replacement key and press **Test replacement
   key**. Confirm the candidate is rejected, the input is cleared, no part of the
   key is echoed, and the existing key still connects.
4. Open `/director` from a paired phone or another LAN device. Confirm the panel
   refuses secret submission and still refuses it with a director token.
5. Apply a known-good replacement on loopback only. Confirm later sessions use it,
   the panel says session-only, and restarting restores `OPENAI_API_KEY` from the
   environment. Do not claim persistence.
6. Arrange an active live session (or arm continuous voice) and confirm **Apply
   replacement** is refused until the session is disconnected or rollover is
   disarmed.

## Android remote on trusted LAN

1. Start with a token: `DIRECTOR_TOKEN=$(openssl rand -hex 24) npm run stage:lan`.
2. Pair the phone from the director console.
3. Confirm the fixed fifteen controls and the production cue panel both render.
4. Press every fixed control and confirm the stage effect and director sync.
5. Press production cues, then switch productions from the director. Confirm the
   phone refreshes its layout and refuses a stale cue.
6. Unpair. Confirm the phone's open event stream closes, not just its cookie.
7. Drop Wi-Fi and reconnect. Confirm the phone re-syncs state and does not replay
   the last command.

## Portable cartridge round trip

1. Export `showcase` from the laptop, with private content excluded, and confirm
   the download is a `.stagemind` ZIP.
2. Import it into a fresh temp installation or a second user profile. Preview
   must show the title, ID, revision, scenes, media/references, visuals and no
   private-material warning.
3. Install as a new ID. Confirm it is not active, the live show has not moved and
   STOP is unchanged.
4. Activate the imported clone. Confirm scene IDs, remote layout, briefing and
   visual cues behave as the original.
5. Activate production A, retain an approved fact, switch to B, then import and
   activate a clone of A. Confirm the clone has no A checkpoint and B cannot read
   A's context.
6. Replace an inactive production with a newer revision. Confirm the old
   directory backup exists, stale remote cues are refused and the new revision's
   context scope is empty.
7. Try an interrupted upload, a path-traversal archive, a symlink, a nested
   archive and an oversized entry. Confirm nothing is installed and no partial
   directory remains.
8. Confirm export never contains `.stagemind/` checkpoints, transcripts, logs,
   `.env`, credentials or caches.

Physical confirmation of the Director upload progress and download prompt remains
Mark's test; the offline suite only proves the server and DOM contract.

## Full-duplex conversation (Mission 028)

Offline first: `npm run check` and `npm run audio:full-duplex-check`. Then on the
presentation laptop with an approved key:

1. Activate **Freedom to Chat** and open Director Conversation.
2. Connect GPT-Live deliberately, choose the output owner and confirm session
   time remaining is visible.
3. Press **Enable microphone** explicitly, grant permission, choose the device
   and confirm the waveform and input meter move.
4. Speak a question about the current scene/briefing; confirm the answer matches
   the active production and never claims to see the screen.
5. Request a scene change and a live-canvas drawing; confirm the scene changes,
   the canvas stays pending until exact approval and the microphone stays live.
6. Interrupt while the assistant speaks; confirm output stops immediately, no
   stale speech replays and the interrupted indicator appears.
7. Enable ambient music and converse; confirm ducking during conversation and
   smooth recovery.
8. Press STOP while speaking; confirm output and microphone stop immediately.
   Clear STOP and confirm capture does not restart without Enable microphone.
9. Exercise mute, push-to-talk, device disconnect and session expiry, then check
   Voice Lab for microphone sample rate/channels, RMS/peak/clipping, packet
   timing, VAD/interruption events, input-to-output latency, transport/ownership,
   echo-cancellation configuration and delegation counters with no credentials.

The complete checklist and offline coverage are in
[full-duplex conversation](FULL-DUPLEX.md).

## Live AI-authored canvas

Offline first: run the live canvas, sketch renderer, patch, continuity and HTTP
tests. Then, without a paid provider:

1. In the director, activate a production and switch to Discuss or Explore.
2. Enable authoring. Submit a pattern via the mock tool route or the director
   patch hook and confirm it is **pending only**: the audience `/stage` and
   `/api/stage/visual/live-sketch` must not show it.
3. Approve that exact revision. Confirm the projection shows the approved sketch,
   the revision increments and the remote layout has no pending content.
4. Submit a second patch with an old generation/revision. Confirm it is refused
   and the published canvas is unchanged.
5. Switch Direct mode on, add a component, then press STOP. Confirm Direct resets,
   patches/approve/undo are refused, Clear still works and STOP remains latched.
6. Switch productions. Confirm pending/live state is gone, the stage canvas is
   cleared and returning to the old production does not resurrect the sketch.
7. Force a voice disconnect/rollover. Confirm the approved canvas/revision is
   unchanged, the new session briefing names the revision and retained intent,
   and a delayed old-generation patch is refused.
8. Export the approved visual. Confirm it is illustrative-labelled, contains no
   private notes/transcripts/credentials and is not automatically installed into
   a cartridge.

### Live Sketch progressive audience check

Offline first: `npm run check` and
`PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/live-sketch-browser-check.ts`
cover intermediate audience frames, pause/resume, speed, finish instantly, exit,
STOP cancellation, clear-without-replay, reduced motion, large-patch fallback,
pending isolation, projector fit and Director draft/session persistence.

1. Open Director **Conversation** and `/stage` on the projector in Discuss or
   Explore. Enable authoring and Direct mode. Confirm **Preview mode** is shown
   and Start live sketch is disabled until Direct mode is on.
2. Click **Start live sketch**. Request or submit two small successive Direct
   patches (for example a rectangle + label, then a line + circle + label).
   Confirm the audience sees the outlines and fills draw progressively, labels
   appear after their shapes, and unchanged artwork does not replay.
3. Use **Pause** mid-stroke: confirm the audience frame holds without blanking.
   **Resume**, change drawing speed, and confirm pacing changes. Use **Finish
   instantly** on another patch and confirm the audience settles to the full
   canonical drawing immediately. Use **Exit live sketch** and confirm Direct
   mode remains usable without animation.
4. Submit a large single patch and confirm a bounded batched reveal (no long
   backlog). Enable OS/browser reduced motion and confirm the canonical final
   frame appears instantly without intermediate strokes.
5. Start a slow multi-shape patch and press **STOP** mid-draw. Confirm animation
   cancels and the canvas hides immediately. Clear STOP and confirm the stage
   shows the canonical approved drawing without replaying strokes and starts no
   audio or narration.
6. During a reveal, change mode or switch production. Confirm pending animation
   is cancelled/resynced and old-scope events do not draw. Export/download a
   cartridge and confirm no animation queue, runtime snapshot or private context
   is included.
7. Run an A→B→C typed provider renewal with an unfinished drawing and saved
   intent. Confirm B/C inspect the current approved state, extend only unfinished
   elements with new ids, and late A tool calls cannot mutate or animate.

Physical projector drawing/latency and live GPT-Live tool execution remain
Mark's separate verification. Do not claim them from mocks.

## Production conversational canvas and speech ownership (Mission 014)

Offline first: `npm run check`, `node scripts/mission-014-portability-check.ts`
and the Director/Studio browser checks cover the shipped contract. Then verify
on the physical laptop with the server-side key configured in `.env`:

1. Enable **Allow AI show actions**, **Authoring** and **Authorize draft
   inspection**, open **Conversational canvas (typed GPT-Live)** in Director and
   connect. Confirm no microphone prompt is requested and status/generation use
   shows honestly.
2. Ask GPT-Live to draw in Explore/Discuss. Confirm the pending revision stays
   director-only: `/stage` and `/api/stage/visual/live-sketch` must not show it.
3. Approve the exact pending revision. Confirm `/stage` renders the SVG and the
   approved revision matches Director.
4. Set speech output owner to **Director browser**, request a spoken answer and
   confirm audio plays only there (no duplicate on stage). Switch to **Audience
   stage**, arm stage audio preparation and confirm speech plays only on the
   stage, not in Director.
5. While speech is playing, press **Interrupt speech** and then **STOP**. Confirm
   speech cuts immediately, STOP latches blackout/mute, canvas hides/clears and
   nothing delayed resumes after clearing.
6. Save the approved drawing in **Visual memory**, clear the live canvas, return
   to a slide, then restore from memory. Confirm restore is pending only and
   requires approval; confirm `VISUAL_MEMORY_ENABLED=1` local files are used and
   no remote service is required.
7. Create a pending draft, terminate GPT-Live cleanly, reconnect, and confirm
   approved artwork/revision survives while pending draft is dropped.
8. With explicit approval only, run one bounded microphone WebRTC session and
   continuous-voice A-to-B rollover; record audio gap and provider cost. Do not
   claim microphone or A-to-B verification from the typed rehearsal.

## GPT-Live 1.2 audio migration (Mission 019A)

Offline first: `env -u OPENAI_API_KEY -u TEXT_PROVIDER_API_KEY npm run check`
and the Mission 013/conversation/Director/Live Sketch/stage-audio browser checks
cover the offline contract (`docs/GPT-LIVE-1.2-AUDIO.md`). Do not make a paid
call until Mark authorizes it.

1. Start with `OPENAI_LIVE_MODEL` unset or `gpt-live-1.2` and confirm `/api/config`
   reports `gpt-live-1.2`, no camera/microphone permission is requested by typed
   Director/Studio sessions, and `speech_eagerness` is absent or one of
   `low`/`medium`/`high`.
2. With explicit approval only, open one bounded typed Director session against
   the live provider and confirm model access, typed tool approval, speech output
   routing, interrupt and STOP behavior. Record whether the account has 1.2
   access; do not claim live verification from mocks.
3. Roll back with `OPENAI_LIVE_MODEL=gpt-live-1.1` and confirm `/api/config` and
   session creation omit `speech_eagerness` while backend model/tools are
   unchanged. Restore the intended setting afterwards.
4. Physical microphone WebRTC audio, rollover timing and any future Slice B
   camera/video consent behavior remain separate owner-run checks and are not
   verified by this audio-only slice.

## Continuous voice (live provider gate)

Do not run the paid steps without Mark's explicit approval. Until then, record the
rollover evidence from `tests/rollover*.test.ts` as offline-only.

1. Arm continuous voice in the director with the consent checkbox, a bounded
   session count and a visible cost explanation.
2. Start a live session. Confirm the director shows the countdown, session count
   and handoff reason.
3. Let a provider deadline approach. Confirm one planned handoff, one active
   provider generation, one rehydration briefing and no duplicate reconnect.
4. Press STOP, mute or change mode during an armed policy. Confirm it disarms and
   returns to explicit Resume + Connect.
5. Manually disconnect. Confirm no background reconnect, no microphone reopening
   and no spend.
6. Record the observed audio gap, actual cost and any provider refusal. Live
   A-to-B continuity remains unverified until this is run and written down.

## Rehearsal studio and reassemble

Offline first: the rehearsal service, HTTP routes and reassemble diff are covered
by `tests/rehearsal*.test.ts`, including a service restart that re-reads the
draft. Then, without a paid provider:

1. Export/keep a source production, then start a rehearsal from the director.
2. Add notes and corrections (scene title/body/notes, briefing, cue, layout,
   narration script). Add a voice suggestion with the consent checkbox; confirm it
   stays **proposed** and is not applied.
3. Accept some items and reject others. Preview the diff and confirm only accepted
   items appear, the target revision increments, and the source is unchanged.
4. Change a narration script and confirm the preview flags that scene's audio
   `stale` (or `missing`). Upload replacement audio, accept the correction and
   confirm the flag becomes `current`.
5. Activate the source production. Confirm reassemble refuses without a new ID
   (`source.active`) and that preview marks a new ID as required.
6. Reassemble to a new ID and confirm the new directory and revision exist, a
   backup was written when replacing, the source production is untouched, the
   live show did not move, STOP is unchanged and nothing was auto-activated.
7. Stop and restart the server mid-rehearsal. Confirm the open draft (notes,
   corrections, assets) is still there. That is the offline "survives provider
   renewal/restart" evidence; do not claim live-provider persistence from it.
8. Discard a draft and confirm its file and uploaded assets are removed.

Preflighting, backup, no-activation and restart persistence are proven offline.
The physical laptop rehearsal and any live-provider run remain Mark's separate
verification.

## Live Web Stage (Slice 7 / #51)

Offline first: `npm run check` and the sixteen offline Chromium suites
(Director, Live Sketch regression, Mission 013 conversational Studio,
conversation, visual memory, context reconciliation, stage audio, spatial,
animation, and Web Stage slices 1–7; see `docs/WEB-STAGE-ARCHITECTURE.md` §12)
cover the integrated Awakening Minds lifecycle, preview/approval/reject/undo,
embedded Live Sketch and local Three.js 3D in-place updates, full-screen focus,
blackout/STOP/clear, repeated generation rollover, offline plus audience reload
recovery, zero external requests, and 25 mount/unmount page transitions with
WebGL disposal and DOM/heap/listener measurements. Evidence lives under `.stagemind/web-stage-slice7/`
(and each slice directory). Expected offline suite result: typecheck clean,
783 passing tests, 5 named expected skips, 0 failures. These are offline mock
results; no paid provider call is required or permitted.

Then verify on the physical laptop with the projector/TV, phone and room audio:

1. Launch with `WEB_STAGE_ENABLED=1 PRODUCTIONS_DIR=examples/web-stage npm run stage`
   (or copy `awakening-minds` into your usual productions directory and point
   `PRODUCTIONS_DIR` there). Keep custom executable components disabled (do not
   set `WEB_STAGE_CUSTOM_CODE_ENABLED` unless explicitly rehearsing the sandbox).
2. In Director **Productions**, preflight and activate `awakening-minds`. Confirm
   the unified **Web Stage** panel appears in Director, lists the five pages, and
   stays hidden when the flag is off or a legacy production is active.
3. On the projected `/stage` at both 1280×720 and 1920×1080, confirm the polished
   landing page is legible and fits without horizontal scrolling. Navigate via
   Director through editorial, scientific, multimedia (local WebM video) and
   spatial pages; confirm page identity, focus controls and safety strip agree.
4. With a mocked/offline tool or conversational draft, confirm a Preview edit is
   pending-only in Director (never shown on `/stage` or the Pocket Remote), then
   approve the exact revision and confirm the projection updates. Reject a draft
   and undo an approved change; confirm the audience matches the new revision.
5. On the spatial page, confirm three local Three.js scenes animate without any
   CDN request, pause/resume/reset and focus/exit preserve the WebGL canvases,
   and the embedded Live Sketch draws progressively in Discuss/Explore with
   pause/resume/speed/finish/exit. Confirm STOP cancels drawing/3D immediately
   and clearing STOP does not auto-resume animation, music or narration.
6. Simulate network loss/reconnect and reload the audience browser while on the
   spatial page; confirm the approved 3D patches and Live Sketch recover from
   server state with no unintended playback. Confirm the Pocket Remote cannot
   approve, navigate Web Stage governance routes, or see notes/pending drafts.
7. Run the 25-transition stress cycle while watching laptop GPU/memory in normal
   browser tools; confirm no orphaned WebGL canvases remain after leaving the
   spatial page and no visible memory growth. Record observed frame pacing/GPU
   behaviour; headless SwiftShader numbers are not a physical GPU benchmark.
8. Physically confirm speaker audio, projector contrast/latency and phone remote
   behaviour. With explicit owner approval only, run one bounded real GPT-Live
   voice/WebRTC session and record audio gap, cost and any provider refusal; do
   not claim live voice, microphone rollover or paid inference from mocks.
9. Confirm rollback: deactivate Web Stage or activate a legacy production (e.g.
   `showcase`); the audience returns cleanly to classic slides/SVG/Live Sketch.
   Restarting without `WEB_STAGE_ENABLED` preserves legacy operation.

## Voice Diagnostics Lab (Mission 024 physical gate)

Run `npm run audio:integrity` first and confirm the offline evidence is written.
Then on the projector laptop with Chrome/PipeWire/HDMI:

1. Open Director `#voice-lab`. Confirm all unsupported values read
   `(unavailable)` and no fabricated numbers appear before a test.
2. Start the local 60-second sine test tone. Confirm audio is continuous, watch
   occupancy/underrun/overrun/peak/RMS/waveform, and confirm `AudioContext` state
   and sample rate match the device.
3. Start the synthetic PCM streaming test with jitter 0, then 120 ms, then 280 ms
   and adjust prebuffer. Record underruns, drift, chunk intervals, jitter and
   interruption reason/component.
4. Start the rendering stress test and repeat the PCM test with Effects Lab or a
   Living Worlds scene active. Record FPS, frame time, event-loop lag, long tasks
   and frame-time/underrun correlation.
5. Run the prerecorded narration fixture and confirm no `media-waiting` or
   `media-stalled` interruption is recorded; press Stop and confirm the counted
   reason/component.
6. Confirm STOP, mute and blackout/Private still cancel live speech and tests
   immediately, and clearing STOP does not auto-resume audio.
7. Optional microphone loopback: confirm explicit click opens the USB microphone,
   input level appears, and Stop releases the track.
8. Export the Voice Lab JSON report and store it with the physical rehearsal
   evidence. With Mark's explicit approval only, run the opt-in live GPT-Live
   test and record the observed stream; do not run it from automated tests.

## Remaining limitations

- Live GPT-Live tool use and session rollover are not verified offline.
- Physical projector contrast/latency and Android hardware behaviour require the
  owner's drill.
- A recording/export editor remains a separate milestone; rehearsal reassemble
  installs a validated revision but does not record or edit audio timelines.
- Live Web Stage is opt-in (`WEB_STAGE_ENABLED`, default off); custom executable
  components remain disabled by default. The Director Web Stage panel polls
  Director-private state once per second only while visible so pending AI drafts
  surface without audience SSE exposure. Web Stage browser evidence is headless
  Chromium/SwiftShader offline observation, not a physical laptop/projector GPU
  or real-provider verification.
