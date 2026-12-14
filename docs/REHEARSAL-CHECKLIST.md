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
audio reporting and the kiosk argument guard.

## Physical laptop + TV/projector

1. Copy the example productions:
   `cp -R examples/productions/showcase examples/productions/workshop ~/.stagemind/productions/`
2. Start the stage on loopback: `npm run stage`.
3. Open `/director` and `/stage` on the laptop and move the stage window to the
   TV/projector.
4. In the audience document, click once on the pre-show audio prompt. Confirm the
   director's **Audience audio** panel changes from locked to armed/playing.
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

## Remaining limitations

- Live GPT-Live tool use and session rollover are not verified offline.
- Physical projector contrast/latency and Android hardware behaviour require the
  owner's drill.
- `.stagemind` portable archives and recording/export are not implemented.
