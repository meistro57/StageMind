# Narrated rehearsal — operator setup

Tested SHA: the branch tip at the time of writing. Run `git rev-parse HEAD` and
compare it to the test count below rather than trusting a pinned SHA — a pin
rots the moment the branch moves, and a clean clone will not check it out.
(branch `feat/scripted-narration`). Verified in a clean clone: 139/139 tests,
typecheck clean.

## On the laptop

```bash
git clone --branch feat/scripted-narration https://github.com/meistro57/StageMind.git stagemind-narr
cd stagemind-narr
npm ci
```

Copy the clip pack in (it is deliberately **not** in the repo — private voice):

```bash
mkdir -p narration/pack
cp /path/to/eli-narration/audio/s*.wav narration/pack/
```

Then write `narration/narration.json`, mapping slide index to file:

```json
{
  "slides": {
    "0": { "file": "pack/s1_stagemind.wav", "label": "StageMind" },
    "1": { "file": "pack/s2_the-problem-with-slides.wav", "label": "The problem with slides" },
    "2": { "file": "pack/s3_what-if-the-deck-could-hear-you.wav", "label": "What if the deck could hear you?" },
    "3": { "file": "pack/s4_two-views-one-truth.wav", "label": "Two views, one truth" },
    "4": { "file": "pack/s5_nothing-is-unrehearsable.wav", "label": "Nothing is unrehearsable" },
    "5": { "file": "pack/s6_the-stop-button-wins.wav", "label": "The stop button wins" },
    "6": { "file": "pack/s7_what-we-did-not-verify.wav", "label": "What we did not verify" },
    "7": { "file": "pack/s8_thank-you.wav", "label": "Thank you" }
  }
}
```

## Run it

```bash
npm run stage          # audience display  -> http://127.0.0.1:3000/stage
npm run stage:lan      # phone remote + LAN exposure
```

Open `http://127.0.0.1:3000/director` on the laptop. Loopback is trusted, so no
token is needed there.

## Using narration

1. The panel reads **"8 narrated slides"** when the pack is installed.
2. Press **Enable narration**.
3. Press **Play** — audio comes out of the **audience laptop only**, never the
   director console. **A slide change on its own makes no sound**; narration is
   operator-driven.
4. While a clip is playing, Next / Previous / Continue cancel it, so two clips
   never overlap.
5. **Pause** stops audio where it is; **Play** resumes mid-sentence.
   **Stop audio** abandons the clip and rewinds, so the next Play starts that
   slide from the beginning.
6. **STOP / mute / blackout** silence audio immediately. Play is refused while
   any of those is active (HTTP 409). Clearing them does **not** resume; press
   Play again.

## If it does not work

| Symptom | Cause | Fix |
|---|---|---|
| Panel says "No narration clips installed" | `narration.json` missing or `NARRATION_DIR` wrong | check the file exists next to the app; or `export NARRATION_DIR=/abs/path` |
| Panel says "N problems" | a manifest entry points at a missing/refused file | read the problem text — it names the slide and reason |
| Play button greyed out | stopped, muted, or in blackout mode | clear the state first |
| Panel says "8 narrated slides" but no sound on the audience laptop | the audience page never received its clip map on the stage stream | confirm the audience page is served by the same host and the stream connects; reload it. The map arrives on `/api/stage/events`, NOT `/api/stage/narration` (that route is director-only and returns 401 to a remote laptop by design) |
| Play returns 409 | same as above | that is the guard working, not a bug |
| No sound, panel looks fine | laptop volume / output device | check the OS output device on the audience laptop |

## What to check before trusting it

- `curl -s -H "Authorization: Bearer $DIRECTOR_TOKEN" http://127.0.0.1:3000/api/stage/narration`
  should show `"enabled": true` and 8 entries.
- Stop mid-clip: audio must die instantly, not fade or continue.
- Change slides rapidly: never two voices at once.
