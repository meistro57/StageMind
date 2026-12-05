# Ambient background music — deferred follow-up

Hive event `1796514283741-0`. Claimed by Ohm at 1796514535.

## Status: DEFERRED BY DESIGN, NOT YET BUILT

The task text itself gives the instruction that governs this decision:

> Keep this scoped; if current release already underway, separate small follow-up
> rather than racing it.

A release **is** underway. `feat/scripted-narration` is at `c6985e2` awaiting
independent re-review, and `main` has not been moved. Starting a second audio
feature on the same working tree now would change files the reviewer is reading
and put two unreviewed audio paths in one merge. That is exactly the race the
task says to avoid.

So: this document is the design, the constraint set, and the test plan. **No code
is written until the narration release is merged or abandoned.**

## Hard constraints carried over from the narration work

These are not negotiable and the music feature must not weaken them:

| Constraint | Source | Must hold because |
|---|---|---|
| Single audio owner: audience laptop only | narration task | Two devices playing = echo/comb filter in the room |
| No autoplay before operator consent | this task | Browser blocks it anyway; and it is a consent requirement |
| STOP silences audibly immediately | both | Stop must be instant, not "at the end of the clip" |
| No automatic restart after clear | both | Already fixed once in narration; music must not reintroduce it |
| Mute and blackout silence both streams | narration | Mute that lets music continue is not mute |
| Pause affects narration; music ducks | this task | Pause is a narration control, music is ambience |

## Design sketch (not implemented)

### Why a separate module, not a second player

A naive implementation adds a second `<audio>` element and a second set of
guards. That duplicates the exact sound-permission rule that already had a race
bug (a `play()` resolving after a cancel). The narration fix extracted that rule
into `client/narration-rules.js` as a pure function.

**Music should reuse that rule, not parallel it.** `mayPlayNarration()` becomes
`mayMakeSound(state)` with the same shape: allowed AND owning the output. One
rule, two callers. If music gets its own copy, the next race fix lands in one
place and silently misses the other — which is how the original Stop race
survived review in the first place.

### Two streams, one gate

```
        director command
               |
               v
      +------------------+
      |  sound permission |  <-- one pure function, both streams consult it
      |      gate         |
      +--------+---------+
               |
      +--------+--------+
      |                 |
      v                 v
 narration clip     music loop
 (per-slide, once)  (continuous, looped)
      |                 |
      +--------+--------+
               |
               v
        audience laptop speakers
```

STOP, mute, and blackout close the gate. Both streams stop in the same code
path, so it is not possible to stop one and forget the other.

### Ducking

Music sits at ~10-15% by default (operator-adjustable). When a narration clip
starts, music drops further, then recovers after `ended`. This must be driven by
*actual playback events*, not by the slide index, or a missing clip would duck
the music and never unduck it.

Missing narration clip → no duck. That is the failure mode to test.

### Fades

Short volume ramps on music only (narration should cut clean, since a fade on
narration is an audible defect mid-sentence). STOP: music fades quickly enough to
read as instant, narration cuts. The requirement is "silence immediately", so the
fade must be short enough not to be perceived as ignoring the button — target
well under 150 ms, and the gate closes at command time regardless of the ramp.

### Missing music asset

Exactly as narration: absence is not an error. The panel shows the music controls
disabled with a clear reason; slides and narration work unchanged. A missing music
file must never stop the deck from working.

## Test plan (to be written with the code)

1. Gate is shared: a pure-function test that STOP/mute/blackout deny **both**
   streams — asserted per stream, not once.
2. Ducking stops when a narration clip is **missing** — the unduck path must fire
   even though no `ended` event ever arrives.
3. Missing music asset: controls disabled, deck still advances, narration still
   plays.
4. STOP with music playing and a narration clip playing: both silent, and neither
   restarts when STOP is cleared.
5. A `play()` promise resolving after STOP is not audible — the same race as
   narration, tested for music too.
6. Loop seam: the file loops without a gap and without re-triggering the gate.

## Assets

Music must be **original or cleared**, from Grommet. Nothing copyrighted, nothing
private, and nothing committed to the repo — the same gitignore posture as the
narration clips. No paid generation calls without explicit operator approval.

## Next step

Waiting on the narration re-review. Once that release is merged or abandoned, this
becomes a small separate branch off the then-current `main`.
